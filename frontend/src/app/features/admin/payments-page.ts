import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { LiveEvents, debounced } from '../../core/live-events';
import { EsPipe, FechaPipe, PesosPipe, pesos } from '../../core/labels';

interface Branch { id: number; name: string; }
interface OpenSession { id: number; public_id: string; table_code: string; status: string; participant_count: number; kitchen_count?: number; draft_count?: number; }
interface Balance {
  status: string; currency: string; total: string; paid: string; remaining: string;
  byParticipant: { participantId: string; name: string; owed: string; paid: string; remaining: string }[];
}
interface CashSession { id: number; register_code: string; register_name: string; }
interface Payment { id: number; public_id: string; kind: string; provider: string; amount: string; status: string; status_detail?: string | null; created_at: string; created_by_name?: string | null; }

const STATUS_LABEL: Record<string, string> = {
  CREATED: 'Iniciado', PENDING: 'Pendiente', APPROVED: 'Aprobado', SETTLED: 'Acreditado',
  REJECTED: 'Rechazado', EXPIRED: 'Vencido', CANCELLED: 'Cancelado',
  REFUNDED: 'Devuelto', PARTIALLY_REFUNDED: 'Devuelto parcial',
};

// Avisos en vivo que cambian algo de lo que muestra Caja. Los de cocina que
// sólo mueven platos quedan para el refresco de cada 30 s.
const LIVE_REFRESH = new Set(['payment_approved', 'payment_review', 'balance_updated', 'payment_status', 'order_confirmed', 'order_cancelled', 'order_held', 'session_opened', 'session_updated', 'session_closed']);

// Caja — cobrar mesas abiertas, dividir la cuenta, ver pagos y hacer
// devoluciones. /admin/caja, permiso payments:charge para cobrar.
@Component({
  selector: 'app-payments-page',
  imports: [EsPipe, FechaPipe, ScreenHelp, FormsModule, RouterLink, PesosPipe],
  template: `
    <div class="page-head"><h1>Caja</h1>@if (live.connected()) { <span class="live" title="Se actualiza sola">● en vivo</span> }<app-screen-help id="admin-caja" /></div>
    @if (error()) { <p style="color:var(--danger)">{{ error() }}</p> }
    @if (changedNotice()) { <p class="notice" role="alert">{{ changedNotice() }}</p> }

    @if (branches().length > 1) {
      <div class="card">
        <label>Sucursal</label>
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </div>
    }

    <div class="tabs">
      <button [class.active]="mode() === 'mesas'" (click)="showTables()">Mesas abiertas</button>
      <button [class.active]="mode() === 'historial'" (click)="showHistory()">Historial de pagos</button>
    </div>

    @if (mode() === 'mesas') {
      @if (reconciliation(); as rec) {
        <div class="card">
          <h3>Conciliación</h3>
          <p class="muted small">Lo que conviene revisar, según lo que registró el sistema.</p>
          <ul>
            <li>Pagos pendientes hace rato: {{ rec.stalePending.length }}
              @if (rec.stalePending?.length) {
                <details [open]="rec.stalePending.length <= 5"><summary>Ver detalle</summary>
                  <ul class="det">@for (x of rec.stalePending; track x.id) { <li><strong>{{ caseRef(x) }} · {{ x.amount | pesos }}</strong> · {{ x.created_at | fecha }}</li> }</ul>
                </details>
              }
            </li>
            <li>Pedidos de mostrador entregados sin cobrar: {{ rec.unpaidCounterOrders.length }}
              @if (rec.unpaidCounterOrders?.length) {
                <details [open]="rec.unpaidCounterOrders.length <= 5"><summary>Ver detalle</summary>
                  <ul class="det">@for (x of rec.unpaidCounterOrders; track x.id) { <li><strong>Pedido #{{ x.public_id.slice(-5) }} · {{ x.total | pesos }}</strong> · {{ x.delivered_at | fecha }}</li> }</ul>
                </details>
              }
            </li>
            <li>Mesas cerradas por la fuerza con saldo: {{ rec.forceClosedWithBalance.length }}
              @if (rec.forceClosedWithBalance?.length) {
                <details [open]="rec.forceClosedWithBalance.length <= 5"><summary>Ver detalle</summary>
                  <ul class="det">@for (x of rec.forceClosedWithBalance; track x.id) { <li><strong>{{ caseRef(x) }} · faltó cobrar {{ owed(x) | pesos }}</strong> · {{ x.closed_at | fecha }}</li> }</ul>
                </details>
              }
            </li>
            <li>Devoluciones pendientes: {{ rec.pendingRefunds.length }}
              @if (rec.pendingRefunds?.length) {
                <details [open]="rec.pendingRefunds.length <= 5"><summary>Ver detalle</summary>
                  <ul class="det">@for (x of rec.pendingRefunds; track x.id) { <li><strong>{{ caseRef(x) }} · {{ x.amount | pesos }}</strong> · {{ x.created_at | fecha }}@if (x.reason) { · {{ x.reason }} }</li> }</ul>
                </details>
              }
            </li>
            <li title="Se cancelaron después de cobrarlos: el dinero sigue cobrado. Revisá cada caso con el cliente.">Pedidos cancelados ya cobrados (revisar): {{ rec.cancelledPaidOrders?.length ?? 0 }}
              @if (rec.cancelledPaidOrders?.length) {
                <details [open]="rec.cancelledPaidOrders.length <= 5"><summary>Ver detalle</summary>
                  <ul class="det">@for (x of rec.cancelledPaidOrders; track x.id) { <li><strong>{{ caseRef(x) }} · {{ x.total | pesos }}</strong> · {{ x.cancelled_at | fecha }}@if (x.cancel_reason) { · {{ x.cancel_reason }} }</li> }</ul>
                </details>
              }
            </li>
            <li title="Se cobró más de lo que quedó en la cuenta (cancelaron o quitaron algo ya pagado). La mesa se puede cerrar; revisá con el cliente si hay que devolver la diferencia.">Mesas cobradas de más (revisar): {{ rec.overpaidSessions?.length ?? 0 }}
              @for (m of rec.overpaidSessions ?? []; track m.id) { <span class="badge badge-warning">Mesa {{ m.table_code }} · {{ overpaid(m) | pesos }} de más</span> }
            </li>
            <li title="Mesas con saldo sin cobrar y sin movimiento hace rato. No se cierran solas: cobralas, cerralas o marcalas como ocupadas desde Mesas.">Mesas con cuenta colgada: {{ rec.staleSessions?.length ?? 0 }}
              @for (m of rec.staleSessions ?? []; track m.id) { <span class="badge badge-danger">Mesa {{ m.table_code }}</span> }
            </li>
          </ul>
        </div>
      } @else if (reconciliationError()) {
        <div class="card">
          <h3>Conciliación</h3>
          <p class="err small">{{ reconciliationError() }}</p>
        </div>
      }

      <div class="cols">
        <div class="card">
          <h3>Mesas abiertas</h3>
          <ul>
            @for (s of sessions(); track s.id) {
              <li>
                <button class="link" [class.sel]="s.id === selected()?.id" (click)="select(s)">
                  Mesa {{ s.table_code }} — {{ s.status | es:'session' }} ({{ s.participant_count }})
                </button>
              </li>
            } @empty { <li class="muted">Ninguna mesa abierta.</li> }
          </ul>
        </div>

        @if (selected() && balance(); as bal) {
          <div class="card">
            <h3>Mesa {{ selected()!.table_code }}</h3>
            <p>Total: {{ bal.total | pesos }} · Pagado: {{ bal.paid | pesos }} · <strong>Falta: {{ bal.remaining | pesos }}</strong></p>
            <!-- Lo que el cobro NO muestra (2026-12-17): pedidos sin mandar no entran; los de cocina sí. -->
            @if (+(selected()!.draft_count ?? 0) > 0) {
              <div class="notice" role="status">
                ✏️ <strong>Hay {{ selected()!.draft_count }} {{ +selected()!.draft_count! === 1 ? 'pedido' : 'pedidos' }} sin mandar a la cocina: no {{ +selected()!.draft_count! === 1 ? 'entra' : 'entran' }} en este cobro.</strong>
                Si lo quieren, mandalo primero desde <strong>Salón</strong> y después cobrá. Si cobrás ahora y lo mandan después, la mesa vuelve a «falta pagar».
              </div>
            }
            @if (+(selected()!.kitchen_count ?? 0) > 0) {
              <p class="muted">🍳 {{ selected()!.kitchen_count }} {{ +selected()!.kitchen_count! === 1 ? 'pedido está' : 'pedidos están' }} en la cocina: ya {{ +selected()!.kitchen_count! === 1 ? 'está' : 'están' }} en el total, falta entregarlo.</p>
            }

            @if (+bal.remaining > 0) {
              @if (cashSessions(); as cs) {
                @if (cs.length === 0) {
                  <div class="notice">
                    <strong>No hay ninguna caja abierta en esta sucursal.</strong>
                    Para cobrar en efectivo, primero hay que abrir una (al empezar el turno, con el cambio inicial).
                    @if (canOpenCash()) { <a routerLink="/admin/cajas">Abrir una caja</a> } @else { Pedile al encargado que la abra. }
                    <button class="link-inline" (click)="loadCash()">Ya la abrí, actualizar</button>
                  </div>
                } @else if (cs.length === 1) {
                  <p class="muted small">💵 El efectivo entra en la caja <strong>{{ cs[0].register_name }}</strong>.</p>
                } @else {
                  <label class="flabel">¿En qué caja entra este efectivo?
                    <select [(ngModel)]="cashSessionId">
                      <option [ngValue]="null" disabled>Elegí una caja…</option>
                      @for (c of cs; track c.id) { <option [ngValue]="c.id">{{ c.register_name }}</option> }
                    </select>
                  </label>
                }
              }
              @if (cashPrompt(); as cp) {
                <div class="card cash-modal">
                  <h4>Cobrar en efectivo — {{ cp.label }}</h4>
                  <p>Monto a cobrar: <strong>{{ cp.amountDue.toFixed(2) | pesos }}</strong></p>
                  <label>Monto que entrega el cliente (opcional — dejalo vacío si entrega justo)
                    <input type="number" min="0" step="0.01" [(ngModel)]="tendered" [placeholder]="cp.amountDue.toFixed(2)" />
                  </label>
                  @if (changeAmount(cp) > 0) {
                    <p class="ok">Vuelto a entregar: <strong>{{ changeAmount(cp).toFixed(2) | pesos }}</strong></p>
                  }
                  @if (tenderedShort(cp)) {
                    <p class="err">Lo que entrega es menos de lo que falta cobrar — pedile el resto o cancelá.</p>
                  }
                  <div class="row">
                    <button class="primary" [disabled]="busy() || tenderedShort(cp) || !cashReady()" (click)="confirmCash(cp)">
                      {{ busy() ? 'Cobrando…' : 'Confirmar cobro' }}
                    </button>
                    <button [disabled]="busy()" (click)="cashPrompt.set(null)">Cancelar</button>
                  </div>
                </div>
              } @else {
                <div class="row">
                  <button class="primary" [disabled]="busy() || !cashReady()" (click)="openCash('GROUP', 'Toda la mesa', +bal.remaining)">Cobrar todo (efectivo)</button>
                  <input type="number" min="2" max="20" placeholder="partes" title="En cuántas partes iguales (2 a 20)" [(ngModel)]="parts" style="max-width:90px" />
                  <button [disabled]="busy() || !cashReady()" title="Cobra la cuenta en partes iguales, todas en efectivo" (click)="splitEqual()">Dividir en partes iguales</button>
                </div>
                <h4>Por persona</h4>
                <ul>
                  @for (p of bal.byParticipant; track p.participantId) {
                    <li>
                      {{ p.name }}: debe {{ p.remaining | pesos }}
                      @if (+p.remaining > 0) {
                        <button [disabled]="!cashReady()" (click)="openCash('INDIVIDUAL', p.name, +p.remaining, p.participantId)">Cobrar (efectivo)</button>
                      }
                    </li>
                  }
                </ul>
              }
            } @else {
              <p class="muted">Saldada.</p>
            }

            <h4>Pagos</h4>
            <table style="width:100%; border-collapse:collapse;">
              <thead><tr><th>Cuándo</th><th>Modo</th><th>Medio</th><th>Monto</th><th>Estado</th><th>Cobró</th><th></th></tr></thead>
              <tbody>
                @for (p of payments(); track p.id) {
                  <tr>
                    <td>{{ p.created_at | fecha }}</td><td>{{ p.kind | es:'payKind' }}</td><td>{{ p.provider | es:'provider' }}</td><td>{{ p.amount | pesos }}</td><td>{{ payStatus(p) }}</td><td>{{ whoCharged(p) }}</td>
                    <td>
                      @if (p.provider !== 'MERCADOPAGO' && (p.status === 'APPROVED' || p.status === 'SETTLED')) { <button (click)="refund(p)">Devolver</button> }
                      @if (p.provider === 'MERCADOPAGO' && (p.status === 'APPROVED' || p.status === 'SETTLED' || p.status === 'PARTIALLY_REFUNDED' || p.status === 'REFUNDED')) {
                        <button (click)="refund(p, true)" title="Devolvé la plata desde tu cuenta de Mercado Pago y anotala acá">Registrar devolución hecha por fuera</button>
                        @if (mpRefundsEnabled() && p.status !== 'REFUNDED') { <button (click)="refund(p)">Devolver por Mercado Pago</button> }
                      }
                      @if (p.provider === 'MERCADOPAGO' && ['PENDING', 'REJECTED', 'EXPIRED', 'CANCELLED'].includes(p.status)) {
                        <button [disabled]="checking() === p.id" (click)="checkMpStatus(p)">{{ checking() === p.id ? 'Verificando…' : 'Verificar pago' }}</button>
                      }
                    </td>
                  </tr>
                } @empty { <tr><td colspan="7" class="muted">Sin pagos todavía.</td></tr> }
              </tbody>
            </table>
          </div>
        }
      </div>
    } @else {
      <div class="card">
        <h3>Historial de pagos</h3>
        <p class="muted small">Todos los pagos de la sucursal, más allá de qué mesa quedó abierta — pensado para revisar el día (pueden ser cientos).</p>
        <div class="row filters">
          <label class="flabel">Desde <input type="date" [(ngModel)]="historyFrom" (change)="loadHistory()" /></label>
          <label class="flabel">Hasta <input type="date" [(ngModel)]="historyTo" (change)="loadHistory()" /></label>
          <select [(ngModel)]="historyStatus" (ngModelChange)="loadHistory()">
            <option [ngValue]="''">Todos los estados</option>
            @for (st of statusOptions; track st) { <option [ngValue]="st">{{ statusLabel(st) }}</option> }
          </select>
        </div>
        <table style="width:100%; border-collapse:collapse;">
          <thead><tr><th>Cuándo</th><th>Modo</th><th>Medio</th><th>Monto</th><th>Estado</th><th>Cobró</th></tr></thead>
          <tbody>
            @for (p of historyPayments(); track p.id) {
              <tr>
                <td>{{ p.created_at | fecha }}</td><td>{{ p.kind | es:'payKind' }}</td><td>{{ p.provider | es:'provider' }}</td><td>{{ p.amount | pesos }}</td><td>{{ payStatus(p) }}</td><td>{{ whoCharged(p) }}</td>
              </tr>
            } @empty { <tr><td colspan="6" class="muted">Sin pagos en este rango.</td></tr> }
          </tbody>
        </table>
        <div class="row pager">
          <button [disabled]="historyOffset === 0" (click)="historyPrev()">‹ Anteriores</button>
          <span class="muted small">{{ historyRangeLabel() }}</span>
          <button [disabled]="!historyHasMore()" (click)="historyNext()">Siguientes ›</button>
        </div>
      </div>
    }
  `,
  styles: [`
    .live { color: var(--success); font-size: .85rem; }
    .det { margin: 4px 0 8px; padding-left: 12px; border-left: 3px solid var(--border); }
    details summary { cursor: pointer; }
    .cols { display:grid; grid-template-columns: 260px 1fr; gap:16px; }
    @media (max-width: 720px) { .cols { grid-template-columns: 1fr; } }
    ul { list-style:none; padding:0; margin:0; display:flex; flex-direction:column; gap:4px; }
    button.link { border:none; background:none; text-align:left; padding:6px; color:var(--text); width:100%; border-radius:8px; }
    button.link.sel, button.link:hover { background: var(--border); }
    .row { display:flex; gap:8px; flex-wrap:wrap; margin: 10px 0; align-items:center; }
    h4 { margin: 14px 0 4px; }
    .tabs { display:flex; gap:6px; margin-bottom: var(--space-4); }
    .tabs button { border-radius: var(--radius-pill); padding: 0.5rem 1rem; background: var(--surface-2); border-color: transparent; }
    .tabs button.active { background: var(--primary); color: var(--primary-contrast); }
    .filters { align-items: flex-end; }
    .flabel { display: flex; flex-direction: column; gap: 4px; font-size: .85rem; color: var(--muted); }
    .flabel input { width: auto; }
    .pager { justify-content: space-between; }
    .err { color: var(--danger); }
    .ok { color: var(--success); }
    .help { margin-bottom: var(--space-4); font-size: .9rem; color: var(--muted); }
    .help summary { cursor: pointer; color: var(--text); }
    .help ol { margin: 6px 0 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 4px; }
    .notice { background: var(--surface-2); border-left: 4px solid var(--danger); padding: 10px 12px; border-radius: 8px; margin: 10px 0; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
    .link-inline { border: none; background: none; padding: 0; color: var(--primary); text-decoration: underline; }
    .small { font-size: .85rem; }
    .cash-modal { background: var(--surface-2); gap: var(--space-2); display: flex; flex-direction: column; }
    .cash-modal label { display: flex; flex-direction: column; gap: 4px; font-size: .85rem; color: var(--muted); }
  `],
})
export class PaymentsPage implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly route = inject(ActivatedRoute);
  private readonly currentUser = inject(CurrentUserService);
  // Llegada directa desde "💳 Cobrar en Caja" en Mesas (?branchId=&sessionId=)
  private pendingSessionId: number | null = null;
  // «Ver» de un aviso de pago (?aviso=ID; demas=1 si pagaron de más).
  private pendingPayment: { warn: boolean } | null = null;

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly sessions = signal<OpenSession[]>([]);
  readonly selected = signal<OpenSession | null>(null);
  readonly balance = signal<Balance | null>(null);
  readonly payments = signal<Payment[]>([]);
  readonly reconciliation = signal<any>(null);
  readonly reconciliationError = signal('');
  readonly busy = signal(false);
  readonly checking = signal<number | null>(null);
  // Devolver por Mercado Pago desde el sistema: apagado de fábrica; lo
  // habilita la empresa o la sucursal en Configuración (F0-pre).
  readonly mpRefundsEnabled = signal(false);
  readonly error = signal('');
  parts = 2;

  // -------- caja en la que entra el efectivo (falla 4). null = no se pudo
  // consultar (p. ej. un mozo sin cash:view): el backend usa la única caja
  // abierta de la sucursal y, si no hay, devuelve un mensaje claro.
  readonly cashSessions = signal<CashSession[] | null>(null);
  cashSessionId: number | null = null;
  canOpenCash() { return this.currentUser.hasPermission('cash:open'); }
  cashReady() {
    const cs = this.cashSessions();
    if (cs == null) return true;
    return cs.length === 1 || (cs.length > 1 && this.cashSessionId != null);
  }
  loadCash() {
    const id = this.branchId();
    if (!id) return;
    this.api.get<{ data: CashSession[] }>(`/api/cash/sessions/open?branchId=${id}`).subscribe({
      next: (r) => {
        this.cashSessions.set(r.data);
        if (!r.data.some((c) => c.id === this.cashSessionId)) this.cashSessionId = null;
      },
      error: () => this.cashSessions.set(null),
    });
  }
  private withCash(body: any) {
    if (this.cashSessionId != null) body.cashSessionId = this.cashSessionId;
    return body;
  }

  // -------- historial de pagos de la sucursal (no sólo la mesa seleccionada)
  readonly mode = signal<'mesas' | 'historial'>('mesas');
  readonly historyPayments = signal<Payment[]>([]);
  readonly historyTotal = signal(0);
  readonly historyLimit = 50;
  historyOffset = 0;
  historyFrom = '';
  historyTo = '';
  historyStatus = '';
  readonly statusOptions = Object.keys(STATUS_LABEL);

  statusLabel(s: string) { return STATUS_LABEL[s] ?? s; }
  /** Entró plata por otro monto y no se sumó: no es un cancelado cualquiera. */
  payStatus(p: Payment) {
    return p.status === 'CANCELLED' && p.status_detail?.startsWith('Monto distinto') ? '⚠ Para revisar: entró otro monto' : this.statusLabel(p.status);
  }
  /** Quién cobró: la persona del personal, o "el cliente" si pagó online desde su celular. */
  owed(m: { paid_amount: string; total_amount: string }) { return (Number(m.total_amount) - Number(m.paid_amount)).toFixed(2); }
  /** De qué es cada caso de Conciliación: la mesa o, si no hay, el pedido. */
  caseRef(x: { table_code?: string | null; order_public_id?: string | null; public_id?: string }) {
    if (x.table_code) return `Mesa ${x.table_code}`;
    const id = x.order_public_id ?? x.public_id;
    return id ? `Pedido #${id.slice(-5)}` : 'Sin mesa';
  }
  overpaid(m: { paid_amount: string; total_amount: string }) { return (Number(m.paid_amount) - Number(m.total_amount)).toFixed(2); }
  whoCharged(p: Payment) { return p.created_by_name || (p.provider === 'MERCADOPAGO' ? 'El cliente (online)' : '—'); }

  showTables() {
    this.changedNotice.set('');
    this.mode.set('mesas');
    this.refreshLive();
  }
  showHistory() {
    this.mode.set('historial');
    this.historyOffset = 0;
    this.loadHistory();
  }
  loadHistory() {
    if (!this.branchId()) return;
    this.historyOffset = 0;
    this.fetchHistory();
  }
  private historyAsked = ''; // descarta respuestas de otra página, filtro o sucursal
  private fetchHistory(silent = false) {
    const params = new URLSearchParams({
      branchId: String(this.branchId()),
      limit: String(this.historyLimit),
      offset: String(this.historyOffset),
    });
    if (this.historyFrom) params.set('from', this.historyFrom);
    if (this.historyTo) params.set('to', this.historyTo + ' 23:59:59');
    if (this.historyStatus) params.set('status', this.historyStatus);
    const asked = params.toString();
    this.historyAsked = asked;
    this.api.get<{ data: Payment[]; total: number }>(`/api/payments?${params}`).subscribe({
      next: (r) => { if (this.historyAsked !== asked) return; this.historyPayments.set(r.data); this.historyTotal.set(r.total); },
      error: (e) => { if (!silent) this.fail(e, 'No se pudo cargar el historial.'); },
    });
  }
  historyHasMore() { return this.historyOffset + this.historyLimit < this.historyTotal(); }
  historyNext() { this.historyOffset += this.historyLimit; this.fetchHistory(); }
  historyPrev() { this.historyOffset = Math.max(0, this.historyOffset - this.historyLimit); this.fetchHistory(); }
  historyRangeLabel() {
    const total = this.historyTotal();
    if (!total) return 'Sin pagos';
    const from = this.historyOffset + 1;
    const to = Math.min(this.historyOffset + this.historyLimit, total);
    return `${from}–${to} de ${total}`;
  }

  ngOnInit() {
    const qp = this.route.snapshot.queryParamMap;
    const qBranch = qp.get('branchId') ? +qp.get('branchId')! : null;
    this.pendingSessionId = qp.get('sessionId') ? +qp.get('sessionId')! : null;
    this.pendingPayment = qp.get('aviso') ? { warn: qp.get('demas') === '1' } : null;

    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => {
        this.branches.set(r.data);
        const target = qBranch && r.data.some((b) => b.id === qBranch) ? qBranch : defaultBranchId(r.data, this.currentUser);
        if (target) this.pickBranch(target);
      },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
    // «Ver» desde un aviso de pago estando ya en Caja: cambia sólo la URL.
    this.offParams = this.route.queryParamMap.subscribe((m) => {
      const sid = Number(m.get('sessionId'));
      const bid = Number(m.get('branchId')) || this.branchId();
      if (!this.branchId() || !m.get('aviso')) return; // recién entra: lo hace la carga de arriba
      if (!this.branches().some((b) => b.id === bid)) return;
      this.mode.set('mesas');
      if (sid && this.selected()?.id === sid) return;
      this.pendingSessionId = sid || null;
      this.pendingPayment = { warn: m.get('demas') === '1' };
      this.pickBranch(bid!);
    });
    this.poll = setInterval(() => this.refreshLive(), 30000); // respaldo si el canal en vivo se corta
  }
  ngOnDestroy() { clearInterval(this.poll); this.offLive(); this.offParams?.unsubscribe(); }

  // -------- Caja se actualiza sola (5.39)
  readonly live = inject(LiveEvents);
  readonly changedNotice = signal('');
  private poll?: ReturnType<typeof setInterval>;
  private offParams?: { unsubscribe(): void };
  private readonly refreshSoon = debounced(() => this.refreshLive(), 600);
  private readonly offLive = this.live.on((e) => {
    if (['payment_approved', 'payment_review', 'session_closed'].includes(e.event)) this.reconciliationAt = 0;
    if (LIVE_REFRESH.has(e.event)) this.refreshSoon();
  });
  // Conciliación son 7 consultas y el servidor tiene pocas conexiones: sola se
  // relee con un pago o un cierre, y si no como mucho una vez por minuto.
  private reconciliationAt = 0;

  /** Vuelve a leer lo que está en pantalla sin mover al cajero de donde está. */
  private refreshLive() {
    const bid = this.branchId();
    if (!bid || this.busy()) return;
    if (this.selected()) this.reload(true); else this.loadSessions(bid);
    if (this.mode() === 'historial') this.fetchHistory(true);
    else if (Date.now() - this.reconciliationAt > 60_000) this.loadReconciliation(bid, true);
  }
  private loadSessions(bid: number) {
    this.api.get<{ data: OpenSession[] }>(`/api/tables/sessions/open?branchId=${bid}`).subscribe({
      next: (r) => { if (this.branchId() === bid) this.sessions.set(r.data); },
      error: () => {},
    });
  }
  private loadReconciliation(bid: number, silent = false) {
    this.reconciliationAt = Date.now();
    this.api.get<any>(`/api/payments/reconciliation?branchId=${bid}`).subscribe({
      next: (r) => { if (this.branchId() === bid) { this.reconciliation.set(r); this.reconciliationError.set(''); } },
      error: (e) => {
        if (silent || this.branchId() !== bid) return;
        this.reconciliation.set(null);
        this.reconciliationError.set(e?.error?.error ?? 'No se pudo cargar la conciliación. Probá de nuevo en un momento.');
      },
    });
  }
  // El cajero está cobrando en efectivo y la cuenta cambió (pagaron por
  // Mercado Pago o pidieron algo más): el monto y el vuelto ya no valen.
  private checkCashPrompt(b: Balance) {
    const cp = this.cashPrompt();
    if (!cp || this.busy()) return;
    const due = cp.kind === 'GROUP' ? b.remaining : b.byParticipant.find((p) => p.participantId === cp.participantId)?.remaining ?? '0';
    if (Math.abs(Number(due) - cp.amountDue) < 0.005) return;
    this.cashPrompt.set(null);
    this.changedNotice.set(`⚠ La cuenta cambió mientras cobrabas. ${cp.label}: ahora falta ${pesos(due)}. Revisalo antes de recibir la plata.`);
  }
  private fail = (e: any, m: string) => this.error.set(e?.error?.error ?? m);

  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.selected.set(null);
    this.balance.set(null);
    this.changedNotice.set('');
    this.mpRefundsEnabled.set(false);
    this.api.get<{ mpRefundsEnabled: boolean }>(`/api/payments/refund-options?branchId=${id}`).subscribe({
      next: (r) => { if (this.branchId() === id) this.mpRefundsEnabled.set(!!r.mpRefundsEnabled); },
      error: () => {},
    });
    this.api.get<{ data: OpenSession[] }>(`/api/tables/sessions/open?branchId=${id}`).subscribe({
      next: (r) => {
        if (this.branchId() !== id) return; // respuesta de la sucursal anterior
        this.sessions.set(r.data);
        const pay = this.pendingPayment;
        const match = this.pendingSessionId ? r.data.find((s) => s.id === this.pendingSessionId) : undefined;
        const wanted = this.pendingSessionId;
        this.pendingSessionId = null;
        this.pendingPayment = null;
        if (match) this.select(match);
        else if (pay) {
          // La mesa ya se cerró, o el pago es de mostrador: se muestra dónde está.
          const why = wanted ? 'Esa mesa ya se cerró.' : 'Ese pago no es de una mesa abierta.';
          if (!pay.warn) {
            this.historyFrom = this.historyTo = this.historyStatus = ''; // un filtro puesto lo escondería
            this.showHistory();
          }
          this.changedNotice.set(pay.warn ? `⚠ ${why} Pagaron de más: revisalo en Conciliación, acá abajo.` : `${why} El pago está en esta lista.`);
        }
      },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
    // Si falla, se avisa en vez de esconder la tarjeta (antes desaparecía sin decir nada).
    this.reconciliationError.set('');
    this.loadReconciliation(id);
    if (this.mode() === 'historial') this.loadHistory();
    this.loadCash(); // al cambiar de sucursal, loadCash descarta la caja elegida de la otra
  }
  select(s: OpenSession) {
    this.selected.set(s);
    this.cashPrompt.set(null);
    this.changedNotice.set('');
    this.reload();
  }
  private reload(silent = false) {
    const id = this.selected()!.id;
    // Los contadores de «sin mandar» / «en cocina» cambian: se vuelven a leer con la lista.
    const bid = this.branchId();
    if (bid) this.api.get<{ data: OpenSession[] }>(`/api/tables/sessions/open?branchId=${bid}`).subscribe({
      next: (r) => {
        if (this.branchId() !== bid) return;
        this.sessions.set(r.data);
        const cur = this.selected();
        const fresh = cur && r.data.find((x) => x.id === cur.id);
        if (fresh && cur && cur.id === id) this.selected.set(fresh);
      },
      error: () => {},
    });
    this.api.get<Balance>(`/api/payments/sessions/${id}/balance`).subscribe({
      next: (b) => { if (this.selected()?.id === id) { this.balance.set(b); this.checkCashPrompt(b); } },
      error: (e) => { if (!silent) this.fail(e, 'No se pudo cargar el saldo.'); },
    });
    this.api.get<{ data: Payment[] }>(`/api/payments?sessionId=${id}`).subscribe({ next: (r) => { if (this.selected()?.id === id) this.payments.set(r.data); }, error: () => {} });
  }

  // -------- cobro en efectivo: monto que entrega el cliente + vuelto ----
  // El backend siempre cobra el saldo EXACTO (nunca de más ni de menos) —
  // "lo que entrega" es sólo para calcularle el vuelto al cajero, no cambia
  // el monto que se registra como pagado.
  readonly cashPrompt = signal<{ kind: 'GROUP' | 'INDIVIDUAL'; label: string; amountDue: number; participantId?: string } | null>(null);
  tendered = '';

  openCash(kind: 'GROUP' | 'INDIVIDUAL', label: string, amountDue: number, participantId?: string) {
    this.error.set('');
    this.changedNotice.set('');
    this.tendered = '';
    this.cashPrompt.set({ kind, label, amountDue, participantId });
  }
  changeAmount(cp: { amountDue: number }): number {
    const t = Number(this.tendered);
    return t > cp.amountDue ? t - cp.amountDue : 0;
  }
  tenderedShort(cp: { amountDue: number }): boolean {
    const t = Number(this.tendered);
    return this.tendered.trim() !== '' && t > 0 && t < cp.amountDue;
  }
  confirmCash(cp: { kind: 'GROUP' | 'INDIVIDUAL'; label: string; amountDue: number; participantId?: string }) {
    if (this.tenderedShort(cp)) return;
    const change = this.changeAmount(cp);
    const changeMsg = change > 0 ? ` Vuelto: ${pesos(change)}.` : '';
    if (!confirm(`¿Confirmás el cobro en efectivo de ${pesos(cp.amountDue)} — ${cp.label}?${changeMsg}`)) return;
    const body: any = { mode: cp.kind, provider: 'CASH' };
    if (cp.kind === 'INDIVIDUAL') body.participantId = cp.participantId;
    this.error.set('');
    this.busy.set(true);
    this.api.post(`/api/payments/sessions/${this.selected()!.id}/charges`, this.withCash(body)).subscribe({
      next: () => { this.busy.set(false); this.cashPrompt.set(null); this.reload(); this.pickBranch(this.branchId()!); },
      error: (e) => {
        this.busy.set(false);
        this.fail(e, 'No se pudo completar el cobro.');
        // Ya habían pagado online: se cierra el cobro y se muestra lo que falta ahora.
        if (e?.error?.code === 'PAID_ONLINE') { this.cashPrompt.set(null); this.reload(); }
        this.loadCash();
      },
    });
  }
  splitEqual() {
    if (!confirm(`¿Confirmás dividir la cuenta en ${this.parts} partes iguales y cobrarlas en efectivo?`)) return;
    this.run(this.api.post(`/api/payments/sessions/${this.selected()!.id}/split-equal`, this.withCash({ parts: this.parts })));
  }
  refund(p: Payment, manual = false) {
    // manual = «Registrar devolución hecha por fuera» (Mercado Pago): la
    // plata se devuelve desde la cuenta de Mercado Pago y acá sólo se anota.
    if (manual && !confirm(
      'Primero devolvé la plata desde tu cuenta de Mercado Pago. Esto solo la anota acá.\n\n' +
      'Si corresponde a un excedente que figura en Conciliación, esa línea va a seguir apareciendo: no la devuelvas dos veces.'
    )) return;
    // Devolución parcial — pedido explícito de la aceptación (ej. un
    // pedido sin stock: se devuelve sólo la diferencia, no todo el pago).
    // Vacío o igual al monto pagado = devolución total, como antes.
    const amountStr = prompt(`¿Cuánto ${manual ? 'devolviste' : 'devolver'}? (dejalo vacío para el total: ${p.amount})`, p.amount);
    if (amountStr == null) return;
    const reason = prompt('Motivo de la devolución:');
    if (reason == null) return;
    const body: any = { reason };
    const trimmed = amountStr.trim();
    if (trimmed && trimmed !== p.amount) body.amount = trimmed;
    if (manual) {
      body.manual = true;
      const op = prompt('Número de operación de Mercado Pago (opcional):');
      if (op == null) return;
      if (op.trim()) body.mpOperationId = op.trim().slice(0, 40);
    }
    this.run(this.api.post(`/api/payments/${p.id}/refund`, body));
  }
  checkMpStatus(p: Payment) {
    this.error.set('');
    this.checking.set(p.id);
    this.api.post<{ foundUpdate: boolean; needsReview?: boolean; status: string }>(`/api/payments/${p.id}/check-mp-status`, {}).subscribe({
      next: (r) => {
        this.checking.set(null);
        if (r.needsReview) this.error.set('Entró un pago con otro monto y no se sumó a la cuenta. Miralo en Conciliación.');
        else if (!r.foundUpdate) this.error.set('MercadoPago todavía no tiene registrado este pago. Probá de nuevo en un momento.');
        this.reload();
        this.pickBranch(this.branchId()!);
      },
      error: (e) => { this.checking.set(null); this.fail(e, 'No se pudo verificar el pago.'); },
    });
  }

  private run(obs: import('rxjs').Observable<any>) {
    this.error.set('');
    this.busy.set(true);
    obs.subscribe({
      next: () => { this.busy.set(false); this.reload(); this.pickBranch(this.branchId()!); },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo completar la operación.'); if (e?.error?.code === 'PAID_ONLINE') this.reload(); },
    });
  }
}
