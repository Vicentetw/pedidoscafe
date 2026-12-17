import * as QRCode from 'qrcode';
import { parseServerDate } from '../../core/labels';
import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { SessionOrderDetail } from '../shared/session-order-detail';
import { LiveEvents, debounced } from '../../core/live-events';
import { TableOrderComposer } from './table-order-composer';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';

interface Branch { id: number; name: string; }
interface Table { id: number; code: string; name: string | null; zone: string | null; current_session_id: number | null; }
interface OpenSession {
  id: number; public_id: string; table_code: string; status: string;
  order_mode: string; participant_count: number; opened_at: string;
  stale?: boolean; idleMinutes?: number; // "mesa colgada" (backend: tables.housekeeping.js)
  waiter_call?: { at: string; by: string | null; newGuest?: boolean } | null; // "🙋 Llamar al mozo" (backend: waiterCalls.js)
  bill_request?: { at: string; by: string | null; ackAt: string | null } | null; // «🧾 Pedir la cuenta» (backend: billRequests.js)
  ready_count?: number; // «🍽️ N listos» sin entregar
  table_id?: number;
  waiter_name?: string | null; // mozo de la mesa: el que la abrió o el primero que la atendió
}

const STATUS_LABEL: Record<string, string> = { OPEN: 'Abierta', ORDERING: 'Pidiendo', SERVING: 'Sirviendo', BILL_REQUESTED: 'Pide la cuenta', PARTIALLY_PAID: 'Pago parcial', PAID: 'Saldada' };

// Salón: mesas abiertas + qué pidió cada uno. Antes esta pantalla era un
// placeholder literal de la Fase 3 ("se implementa en la Fase 3") — el
// mozo no tenía ninguna forma real de ver el salón ni lo que se pidió en
// cada mesa (bug real encontrado en la aceptación).
@Component({
  selector: 'app-staff-tables',
  imports: [ScreenHelp, FormsModule, RouterLink, SessionOrderDetail, TableOrderComposer],
  template: `
    <div class="head">
      <h1>Mesas</h1>
      @if (live.connected()) { <span class="live" title="Se actualiza sola">● en vivo</span> }
      <app-screen-help id="staff-mesas" />
    </div>
    @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
    @if (okMsg()) { <p class="ok" role="status">{{ okMsg() }}</p> }

    @if (branches().length > 1) {
      <div class="card">
        <label>Sucursal</label>
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </div>
    }

    <div class="card">
      <div class="head">
        <h3>Mesas abiertas</h3>
        @if (canOpen()) { <button class="primary" (click)="togglePicker()">{{ picking() ? 'Cancelar' : '+ Abrir mesa' }}</button> }
      </div>
      @if (picking()) {
        <div class="picker">
          <p class="muted small">Elegí la mesa. Queda abierta y podés cargar el pedido enseguida.</p>
          <div class="free">
            @for (t of freeTables(); track t.id) {
              <button [disabled]="busy()" (click)="openTable(t)">{{ t.code }}</button>
            } @empty { <p class="muted small">No hay mesas libres.</p> }
          </div>
        </div>
      }
      @for (s of calling(); track s.id) {
        <div class="calling" role="alert">
          @if (s.waiter_call?.newGuest) {
            <span>🙋 <strong>Mesa {{ s.table_code }}: alguien nuevo quiere entrar</strong> · la cuenta anterior sigue abierta · hace {{ callMinutes(s) }}</span>
            <button class="primary" (click)="openFromCall(s)">👉 Ver la mesa</button>
          } @else {
            <span>🙋 <strong>Mesa {{ s.table_code }} te llama</strong>@if (s.waiter_call?.by) { · {{ s.waiter_call?.by }} } · hace {{ callMinutes(s) }}</span>
            <button class="primary" (click)="attendCall(s)">Ya voy</button>
          }
        </div>
      }
      <ul class="sessions">
        @for (s of sessions(); track s.id) {
          <li [id]="'mesa-' + s.id">
            <button class="srow" [class.sel]="selected()?.id === s.id" (click)="select(s)">
              <span>@if (s.ready_count) { <span class="badge badge-success">🍽️ {{ s.ready_count }} {{ +s.ready_count === 1 ? 'listo' : 'listos' }}</span> }@if (s.waiter_call) { <span class="badge badge-warning">🙋 Te llama</span> }@if (s.bill_request; as br) { <span class="badge" [class.badge-warning]="!br.ackAt">{{ br.ackAt ? '🧾 Cuenta en camino' : '🧾 Pide la cuenta' }}</span> }<strong>Mesa {{ s.table_code }}</strong> · {{ statusLabel(s.status) }} · {{ s.participant_count }} persona(s) · {{ s.waiter_name ? 'Mozo: ' + s.waiter_name : 'sin mozo' }}
                @if (s.status === 'PAID') { <span class="badge badge-success">✅ Pagada</span> }
                @if (isStale(s)) { <span class="badge badge-warning">⏱ hace {{ openMinutes(s) }} min</span> }
                @if (s.stale) { <span class="badge badge-danger" title="Tiene saldo sin cobrar y nadie la movió hace rato. Nadie nuevo puede sumarse por QR hasta que la revises.">⚠ Cuenta colgada · sin movimiento hace {{ idleLabel(s) }}</span> }
              </span>
              <span class="chev">{{ selected()?.id === s.id ? '▲' : '▼' }}</span>
            </button>
            @if (selected()?.id === s.id) {
              <div class="detail">
                @if (s.status === 'PAID') {
                  <p class="paid-help">✅ <span><strong>Ya está todo pagado.</strong> Si siguen sentados, pueden pedir algo más (se suma a la cuenta). Cuando se vayan, tocá <strong>Liberar mesa</strong>.</span></p>
                }
                @if (s.stale || s.waiter_call?.newGuest) {
                  <!-- Cuenta colgada (2026-12-17): el mozo elige primero quién está sentado. -->
                  <div class="stale-help">
                    @if (s.stale) {
                      <p>⚠ Esta mesa tiene saldo sin cobrar y no tuvo movimiento hace {{ idleLabel(s) }}.
                        Mientras siga así, si alguien escanea el QR <strong>no entra</strong> a esta cuenta.</p>
                    }
                    @if (s.waiter_call?.newGuest) { <p><strong>🙋 Alguien está esperando para entrar por QR.</strong> No entra hasta que elijas.</p> }
                    <p><strong>¿Quién está sentado ahora?</strong></p>
                    <div class="stale-choice">
                      <button class="primary" (click)="reactivate(s)">👥 Los mismos, siguen consumiendo</button>
                      <button (click)="staleNew.set(staleNew() === s.id ? null : s.id)">🆕 Gente nueva (o no hay nadie)</button>
                    </div>
                    @if (staleNew() === s.id) {
                      <p class="stale-next">Primero cerrá la cuenta anterior, así los nuevos empiezan una cuenta limpia:</p>
                      <ul class="stale-next">
                        <li><strong>Si la pagaron:</strong> cargá el pago en <strong>💳 Cobrar en Caja</strong> y después tocá <strong>✅ Liberar mesa</strong>.</li>
                        <li><strong>Si se fueron sin pagar o era una prueba:</strong> {{ canForceClose() ? 'tocá Cierre forzado (abajo).' : 'pedile al encargado el Cierre forzado.' }}</li>
                      </ul>
                      <p class="stale-next">Cuando la liberás o la cerrás, el celular del cliente nuevo entra solo a una cuenta nueva.</p>
                    }
                  </div>
                }
                @if (canOrder()) {
                  <button class="primary block new-order" (click)="compose(s, null)">+ Nuevo pedido para esta mesa</button>
                }
                <button class="block" (click)="showQr(s)">📱 Mostrar QR de la mesa</button>
                @if (qr(); as q) {
                  @if (q.sessionId === s.id) {
                    <div class="qr-show">
                      @if (q.img) { <img [src]="q.img" [attr.alt]="'QR de la mesa ' + q.code" width="280" height="280" /> }
                      <p>Mesa {{ q.code }} · que el cliente lo escanee</p>
                      @if (q.mode === 'show') { <button (click)="rotateQr(s)" [disabled]="q.busy">Cambiar QR</button> }
                      <button (click)="qr.set(null)">Cerrar</button>
                      @if (q.error) { <p class="err">{{ q.error }}</p> }
                    </div>
                  }
                }
                <app-session-order-detail [sessionId]="s.id" [allowCompose]="canOrder()" (continueDraft)="compose(s, $event)" (changed)="loadSessions()" />
                <div class="row">
                  @if (canCharge()) {
                    <a class="cash-link" [routerLink]="['/staff/caja']" [queryParams]="{ branchId: branchId(), sessionId: s.id }">💳 Cobrar en Caja</a>
                  }
                  @if (canMove()) { <button (click)="toggleMove(s)">{{ moving() === s.id ? 'No cambiar' : '🔀 Cambiar de mesa' }}</button> }
                  @if (s.status === 'PAID') {
                    <button class="primary" (click)="close(s)">✅ Liberar mesa</button>
                  } @else {
                    <button (click)="close(s)">Cerrar mesa</button>
                  }
                  @if (canForceClose()) { <button class="danger" (click)="forceClose(s)">Cierre forzado</button> }
                </div>
                @if (moving() === s.id) {
                  <div class="picker move">
                    <p class="small">¿A qué mesa se pasan? Se lleva <strong>todo</strong>: lo que pidieron, lo que pagaron y las personas. Los celulares siguen andando y la Mesa {{ s.table_code }} queda libre.</p>
                    <div class="free">
                      @for (t of freeTables(); track t.id) {
                        <button [disabled]="busy()" (click)="moveTo(s, t)">{{ t.code }}</button>
                      } @empty { <p class="muted small">No hay mesas libres.</p> }
                    </div>
                  </div>
                }
              </div>
            }
          </li>
        } @empty { <li class="muted">Ninguna mesa abierta.</li> }
      </ul>
    </div>

    @if (composing(); as c) {
      <app-table-order-composer [sessionId]="c.sessionId" [branchId]="branchId()!" [tableCode]="c.tableCode" [draftId]="c.draftId"
        (sent)="composed(c.tableCode)" (close)="composing.set(null)" />
    }
  `,
  styles: [`
    .qr-show { text-align: center; padding: 12px; margin: 8px 0; background: #fff; color: #111; border-radius: var(--radius-sm); }
    .qr-show img { width: min(280px, 80vw); height: auto; }
    .qr-show p { font-size: 1.1rem; font-weight: 700; }
    .qr-show button { margin: 4px; min-height: 48px; }
    .card { margin-bottom: var(--space-4); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .live { color: var(--success); font-size: .85rem; font-weight: 600; }
    .ok { color: var(--success); font-weight: 600; }
    .calling { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 0 0 8px; padding: 10px 12px; border-radius: var(--radius-sm); background: var(--warning-soft, var(--surface-2)); border: 2px solid var(--warning, var(--primary)); font-size: 1.05rem; }
    .paid-help { display: flex; gap: 8px; align-items: flex-start; background: var(--success-soft, var(--surface-2)); padding: 10px 12px; border-radius: var(--radius-sm); margin: 0 0 10px; }
    .calling button { min-height: 48px; min-width: 110px; font-size: 1.05rem; }
    .free { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; margin: 8px 0; }
    .free button { min-height: 56px; font-size: 1.1rem; font-weight: 700; }
    .move { margin-top: var(--space-2); padding: 10px; border-radius: var(--radius-sm); background: var(--surface-2); }
    .move p { margin: 0 0 4px; font-size: .95rem; }
    .new-order { min-height: 52px; margin-bottom: var(--space-3); font-size: 1.05rem; }
    .err { color: var(--danger); }
    .stale-help { background: var(--danger-soft); color: var(--danger); padding: 8px 10px; border-radius: var(--radius-2, 8px); font-size: .95rem; margin: 0 0 8px; }
    .stale-help p { margin: 0 0 6px; }
    .stale-choice { display: flex; flex-direction: column; gap: 8px; margin: 6px 0; }
    .stale-choice button { min-height: 48px; font-size: 1rem; font-weight: 600; }
    .stale-next { color: var(--text); margin: 6px 0 0; padding-left: 18px; }
    p.stale-next { padding-left: 0; }
    .sessions { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .srow {
      width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 8px;
      padding: 10px 12px; border-radius: var(--radius-sm); background: var(--surface-2); border: 1px solid transparent;
      text-align: left; font-size: .92rem;
    }
    .srow.sel { border-color: var(--primary); }
    .srow > span:first-child { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
    .srow .badge { white-space: normal; text-align: left; }
    .chev { color: var(--muted); font-size: .75rem; }
    .detail { padding: var(--space-3) 8px 4px; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: var(--space-2); }
    .cash-link {
      display: inline-flex; align-items: center; gap: 4px; text-decoration: none;
      background: var(--primary); color: var(--primary-contrast); font-weight: 600;
      border-radius: var(--radius-sm); padding: 0.6rem 1.1rem; box-shadow: var(--shadow-1);
    }
    .cash-link:hover { background: var(--primary-hover); }
  `],
})
export class StaffTables implements OnInit, OnDestroy {
  // «📱 Mostrar QR» (2026-12-11): el mozo muestra el QR de la mesa en su celular.
  // Si el local eligió que lo muestra el mozo (tables.qr_mode = 'show'), puede cambiarlo.
  readonly qr = signal<{ sessionId: number; code: string; img: string | null; mode: string; busy?: boolean; error?: string } | null>(null);
  showQr(s: OpenSession) {
    if (!s.table_id) return;
    this.api.get<{ code: string; qr_token: string | null; mode: string }>(`/api/tables/${s.table_id}/qr`).subscribe({
      next: (r) => {
        this.qr.set({ sessionId: s.id, code: r.code, img: null, mode: r.mode });
        if (r.qr_token) QRCode.toDataURL(`${location.origin}/t/${r.qr_token}`, { width: 560, margin: 1 }).then((img: string) => { const c = this.qr(); if (c?.sessionId === s.id) this.qr.set({ ...c, img }); });
      },
      error: () => this.qr.set({ sessionId: s.id, code: s.table_code, img: null, mode: 'print', error: 'No se pudo cargar el QR.' }),
    });
  }
  rotateQr(s: OpenSession) {
    if (!s.table_id || !confirm('¿Cambiar el QR? El anterior deja de servir (también uno impreso).')) return;
    const c = this.qr(); if (c) this.qr.set({ ...c, busy: true });
    this.api.post(`/api/tables/${s.table_id}/qr/rotate`, {}).subscribe({
      next: () => this.showQr(s),
      error: (e) => { const x = this.qr(); if (x) this.qr.set({ ...x, busy: false, error: e?.error?.error ?? 'No se pudo cambiar.' }); },
    });
  }

  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly sessions = signal<OpenSession[]>([]);
  readonly selected = signal<OpenSession | null>(null);
  readonly error = signal('');

  readonly live = inject(LiveEvents);
  readonly okMsg = signal('');
  readonly busy = signal(false);
  readonly picking = signal(false);
  readonly freeTables = signal<Table[]>([]);
  /** Mesa (sesión) que se está por cambiar de lugar: muestra las mesas libres. */
  readonly moving = signal<number | null>(null);
  readonly composing = signal<{ sessionId: number; tableCode: string; draftId: number | null } | null>(null);

  canOpen() { return this.currentUser.hasPermission('tables:open_session') && this.currentUser.hasPermission('orders:create'); }
  canOrder() { return this.currentUser.hasPermission('orders:create'); }
  canMove() { return this.currentUser.hasPermission('tables:open_session'); }
  canForceClose() { return this.currentUser.hasPermission('tables:force_close'); }
  canCharge() { return this.currentUser.hasPermission('payments:charge'); }
  statusLabel(s: string) { return STATUS_LABEL[s] ?? s; }
  private staleMinutes = 120;
  isStale(s: OpenSession) { return this.openMinutes(s) >= this.staleMinutes; }
  idleLabel(s: OpenSession) {
    const m = s.idleMinutes ?? 0;
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  }
  reactivate(s: OpenSession) {
    this.api.post(`/api/tables/sessions/${s.id}/reactivate`, {}).subscribe({
      next: () => this.loadSessions(),
      error: (e) => this.fail(e, 'No se pudo reactivar la mesa.'),
    });
  }
  // "🙋 Llamar al mozo": las mesas que llaman van arriba de todo, con "Ya voy".
  calling() { return this.sessions().filter((s) => !!s.waiter_call); }
  callMinutes(s: OpenSession) {
    const m = Math.max(0, Math.floor((Date.now() - new Date(s.waiter_call!.at).getTime()) / 60000));
    return m < 1 ? 'un momento' : `${m} min`;
  }
  readonly staleNew = signal<number | null>(null);
  openFromCall(s: OpenSession) {
    this.selected.set(s);
    setTimeout(() => document.getElementById('mesa-' + s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  attendCall(s: OpenSession) {
    this.api.post(`/api/tables/sessions/${s.id}/waiter-call/clear`, {}).subscribe({
      next: () => this.loadSessions(),
      error: (e) => this.fail(e, 'No se pudo marcar el llamado como atendido.'),
    });
  }
  openMinutes(s: OpenSession) { return Math.floor((Date.now() - parseServerDate(s.opened_at).getTime()) / 60000); }

  private poll?: ReturnType<typeof setInterval>;
  // En vivo: cualquier cambio de mesas, pedidos o pagos refresca la lista
  // (y el detalle abierto se refresca solo, ver session-order-detail).
  private readonly reloadSoon = debounced(() => this.loadSessions());
  private readonly offLive = this.live.on(() => this.reloadSoon());

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private openOnLoad: number | null = null;
  ngOnInit() {
    // Llegó desde el aviso «alguien quiere entrar» (?sesion=ID), aunque ya estuviera en Salón.
    // Si la mesa es de otra sucursal, cambia a esa. Después se limpia la URL
    // (si no, un segundo aviso de la misma mesa no la volvía a abrir).
    this.route.queryParamMap.subscribe((m) => {
      const id = Number(m.get('sesion'));
      if (!id) return;
      const br = Number(m.get('sucursal'));
      this.router.navigate([], { relativeTo: this.route, queryParams: { sesion: null, sucursal: null }, queryParamsHandling: 'merge', replaceUrl: true });
      const hit = this.sessions().find((x) => x.id === id);
      if (hit) { this.openFromCall(hit); return; }
      this.openOnLoad = id;
      if (br && br !== this.branchId()) this.pickBranch(br); else this.loadSessions();
    });
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
    this.poll = setInterval(() => { if (this.branchId()) this.loadSessions(); }, 30000); // respaldo si el canal en vivo se corta
  }
  ngOnDestroy() { clearInterval(this.poll); this.offLive(); }
  private fail(e: any, m: string) { this.error.set(e?.error?.error ?? m); }

  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.selected.set(null);
    this.staleNew.set(null);
    this.loadSessions();
    this.api.get<{ data: Record<string, unknown> }>(`/api/platform/settings?branchId=${id}`).subscribe({
      next: (r) => { const v = r.data['orders.abandon_timeout_minutes']; this.staleMinutes = typeof v === 'number' ? v : 120; },
      error: () => { this.staleMinutes = 120; }, // el mozo puede no tener settings:view — degrada a default, no rompe
    });
  }

  loadSessions() {
    if (!this.branchId()) return;
    this.api.get<{ data: OpenSession[] }>(`/api/tables/sessions/open?branchId=${this.branchId()}`).subscribe({
      next: (r) => {
        this.sessions.set(r.data);
        // la mesa abierta en pantalla sigue abierta (si todavía existe)
        const sel = this.selected();
        if (sel) this.selected.set(r.data.find((x) => x.id === sel.id) ?? null);
        // Llegó desde el aviso «alguien quiere entrar» (?sesion=ID): abre esa mesa.
        if (this.openOnLoad != null) {
          const hit = r.data.find((x) => x.id === this.openOnLoad);
          this.openOnLoad = null;
          if (hit) this.openFromCall(hit);
        }
      },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }

  togglePicker() {
    if (this.picking()) { this.picking.set(false); return; }
    this.error.set('');
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${this.branchId()}`).subscribe({
      next: (r) => { this.freeTables.set(r.data.filter((t) => !t.current_session_id)); this.picking.set(true); },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }

  // Abrir la mesa y pasar directo a cargar el pedido: un solo paso para el mozo.
  openTable(t: Table) {
    this.busy.set(true);
    this.error.set('');
    this.api.post<{ id: number }>('/api/tables/sessions', { tableId: t.id, assignSelfAsWaiter: true }).subscribe({
      next: (s) => {
        this.busy.set(false);
        this.picking.set(false);
        this.loadSessions();
        this.composing.set({ sessionId: s.id, tableCode: t.code, draftId: null });
      },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo abrir la mesa.'); },
    });
  }

  // "Cambiar de mesa" (les da el sol, hace frío afuera): la cuenta entera
  // pasa a una mesa libre. Pide confirmación antes.
  toggleMove(s: OpenSession) {
    if (this.moving() === s.id) { this.moving.set(null); return; }
    this.error.set('');
    this.api.get<{ data: Table[] }>(`/api/tables?branchId=${this.branchId()}`).subscribe({
      next: (r) => { this.freeTables.set(r.data.filter((t) => !t.current_session_id)); this.moving.set(s.id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las mesas.'),
    });
  }
  moveTo(s: OpenSession, t: Table) {
    if (!confirm(`¿Pasar la Mesa ${s.table_code} a la Mesa ${t.code}?

Se pasa todo: pedidos, pagos y personas. La Mesa ${s.table_code} queda libre.`)) return;
    this.busy.set(true);
    this.error.set('');
    this.api.post(`/api/tables/sessions/${s.id}/move`, { tableId: t.id }).subscribe({
      next: () => {
        this.busy.set(false);
        this.moving.set(null);
        this.okMsg.set(`✓ La Mesa ${s.table_code} ahora es la Mesa ${t.code}.`);
        setTimeout(() => this.okMsg.set(''), 5000);
        this.loadSessions();
      },
      error: (e) => { this.busy.set(false); this.fail(e, 'No se pudo cambiar de mesa.'); },
    });
  }

  compose(s: OpenSession, draftId: number | null) {
    this.error.set('');
    this.composing.set({ sessionId: s.id, tableCode: s.table_code, draftId });
  }

  composed(tableCode: string) {
    this.composing.set(null);
    this.okMsg.set(`✓ Pedido de la Mesa ${tableCode} enviado a cocina.`);
    setTimeout(() => this.okMsg.set(''), 4000);
    this.loadSessions();
  }

  select(s: OpenSession) {
    this.moving.set(null);
    this.staleNew.set(null);
    this.selected.set(this.selected()?.id === s.id ? null : s);
  }

  close(s: OpenSession) {
    this.api.post(`/api/tables/sessions/${s.id}/close`, {}).subscribe({
      next: () => { this.loadSessions(); this.selected.set(null); },
      error: (e) => {
        const msg = e?.error?.error ?? 'No se pudo cerrar (¿saldo pendiente?).';
        this.fail(e, msg);
        alert(msg); // este aviso no se puede pasar por alto — se ve como modal
      },
    });
  }
  forceClose(s: OpenSession) {
    const reason = prompt('Motivo del cierre forzado:');
    if (reason == null) return;
    this.api.post(`/api/tables/sessions/${s.id}/force-close`, { reason }).subscribe({
      next: () => { this.loadSessions(); this.selected.set(null); },
      error: (e) => this.fail(e, 'No se pudo forzar el cierre.'),
    });
  }
}
