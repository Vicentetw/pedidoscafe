import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { EsPipe, FechaPipe } from '../../core/labels';

interface Branch { id: number; name: string; }
interface Register { id: number; code: string; name: string; }
interface OpenSession {
  id: number; register_id: number; register_code: string; register_name: string; opening_amount: string; opened_at: string;
  opened_by_name?: string | null; current_balance?: string | number;
}
interface Movement { type: string; amount: string; reason: string | null; created_at: string; actor_name?: string | null; }
interface SessionDetail {
  id: number; status: string; opening_amount: string; currentBalance: string; register_name?: string;
  opened_at: string; opened_by_name?: string | null; closed_at: string | null; closed_by_name?: string | null;
  closing_amount: string | null; expected_amount: string | null; difference: string | null;
  movements: Movement[];
}
type Panel = { kind: 'new' } | { kind: 'open'; reg: Register } | { kind: 'move'; type: 'DEPOSIT' | 'PAYOUT' | 'ADJUST' } | { kind: 'close'; step: 'count' | 'confirm' } | null;

const PESOS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 2 });
/** "$ 12.300" — los montos de la caja, siempre con signo de pesos y puntos de miles. */
export function pesos(v: string | number | null | undefined): string {
  const n = Number(v ?? 0);
  return PESOS.format(Number.isFinite(n) ? n : 0);
}

const REASONS: Record<'DEPOSIT' | 'PAYOUT' | 'ADJUST', string[]> = {
  PAYOUT: ['Pago a proveedor', 'Retiro del dueño', 'Gastos del local', 'Depósito en el banco'],
  DEPOSIT: ['Cambio', 'Fondo extra', 'Devolución de un adelanto'],
  ADJUST: ['Error de carga', 'Corrección del arqueo'],
};

// Cajas físicas (cajones de efectivo): abrir el turno, registrar lo que
// entra o sale fuera de una venta, y cerrar contando la plata. Distinto de
// "Caja" (/admin/caja), que cobra mesas. /admin/cajas.
//
// Rediseño 2026-12-09 (paso 1, pedido del dueño): tarjetas grandes, paneles
// en vez de ventanitas del navegador, montos con $, motivos para tocar,
// confirmación al cerrar con "Sobran / Faltan" en color, quién hizo qué.
@Component({
  selector: 'app-cash-page',
  imports: [EsPipe, FechaPipe, ScreenHelp, FormsModule],
  template: `
    <div class="page-head"><h1>Cajas físicas</h1><app-screen-help id="admin-cajas" /></div>
    @if (error() && !panel()) { <p class="err" role="alert">{{ error() }}</p> }

    @if (branches().length > 1) {
      <div class="card">
        <label>Sucursal</label>
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </div>
    }

    <div class="regs">
      @for (r of registers(); track r.id) {
        @let os = openSessionFor(r.id);
        <div class="card reg" [class.is-open]="!!os" [class.sel]="detail()?.id === os?.id && !!os">
          <div class="reg-head">
            <h3>{{ r.name }}</h3>
            @if (os) { <span class="badge badge-success">🟢 Abierta</span> } @else { <span class="badge">Cerrada</span> }
          </div>
          @if (os) {
            <p class="bal">{{ pesos(os.current_balance ?? os.opening_amount) }}</p>
            <p class="muted">En la caja ahora · abierta {{ os.opened_at | fecha }}@if (os.opened_by_name) { por {{ os.opened_by_name }} }</p>
            <button class="primary big" (click)="selectOpen(os)">Ver caja</button>
          } @else if (canOpen()) {
            @if (panel()?.kind === 'open' && openReg()?.id === r.id) {
              <div class="panel">
                <label for="open-amt">¿Con cuánto cambio arranca?</label>
                <input id="open-amt" class="money" type="number" inputmode="decimal" min="0" [(ngModel)]="openAmount" placeholder="0" />
                @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
                <div class="actions">
                  <button class="primary big" [disabled]="busy()" (click)="open(r)">Abrir caja</button>
                  <button class="big" (click)="closePanel()">Cancelar</button>
                </div>
              </div>
            } @else {
              <button class="primary big" (click)="startOpen(r)">Abrir caja</button>
            }
          }
        </div>
      } @empty {
        <div class="card"><p class="muted">Todavía no hay cajas. Creá una por cada cajón de efectivo.</p></div>
      }
    </div>

    @if (canManage()) {
      @if (panel()?.kind === 'new') {
        <div class="card panel">
          <label for="new-name">Nombre de la caja</label>
          <input id="new-name" [(ngModel)]="newName" placeholder="Ej.: Caja principal" />
          <details class="more">
            <summary>Más opciones</summary>
            <label for="new-code">Código (opcional)</label>
            <input id="new-code" [(ngModel)]="newCode" placeholder="Se arma solo con el nombre" />
          </details>
          @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
          <div class="actions">
            <button class="primary big" [disabled]="busy() || newName.trim().length < 2" (click)="createRegister()">Crear caja</button>
            <button class="big" (click)="closePanel()">Cancelar</button>
          </div>
        </div>
      } @else {
        <button class="add" (click)="startNew()">+ Nueva caja</button>
      }
    }

    @if (detail(); as d) {
      <div class="card detail">
        <div class="reg-head">
          <h2>{{ d.register_name ?? 'Caja' }}</h2>
          @if (d.status === 'OPEN') { <span class="badge badge-success">🟢 Abierta</span> } @else { <span class="badge">Cerrada</span> }
        </div>
        <p class="muted">Abierta {{ d.opened_at | fecha }}@if (d.opened_by_name) { por {{ d.opened_by_name }} } con {{ pesos(d.opening_amount) }} de cambio.
          @if (d.closed_at) { Cerrada {{ d.closed_at | fecha }}@if (d.closed_by_name) {<span> por {{ d.closed_by_name }}</span>}. }</p>

        @if (d.status === 'OPEN') {
          <div class="now"><span>En la caja ahora</span><strong>{{ pesos(d.currentBalance) }}</strong></div>
        } @else {
          <div class="result" [class.ok]="diff(d) === 0" [class.over]="diff(d) > 0" [class.short]="diff(d) < 0">
            <p>Se contaron <strong>{{ pesos(d.closing_amount) }}</strong>; tenía que haber {{ pesos(d.expected_amount) }}.</p>
            <p class="verdict">{{ verdict(diff(d)) }}</p>
          </div>
        }

        @if (d.status === 'OPEN') {
          @if (panel()?.kind === 'move') {
            <div class="panel">
              <h3>{{ moveTitle() }}</h3>
              <label for="mv-amt">Monto</label>
              <input id="mv-amt" class="money" type="number" inputmode="decimal" [(ngModel)]="movAmount" placeholder="0" />
              @if (moveType() === 'ADJUST') { <p class="muted small">Para restar, poné el monto con un menos adelante (ej. -500).</p> }
              <label>¿Por qué?</label>
              <div class="chips">
                @for (r of reasons(); track r) {
                  <button type="button" class="chip" [class.on]="movReason === r" [attr.aria-pressed]="movReason === r" (click)="movReason = r">{{ r }}</button>
                }
              </div>
              <input [(ngModel)]="movReason" placeholder="O escribí el motivo" aria-label="Motivo" />
              @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
              <div class="actions">
                <button class="primary big" [disabled]="busy() || !movAmount || movReason.trim().length < 2" (click)="addMovement()">Guardar</button>
                <button class="big" (click)="closePanel()">Cancelar</button>
              </div>
            </div>
          } @else if (panel()?.kind === 'close') {
            <div class="panel">
              @if (closeStep() === 'count') {
                <h3>Cerrar la caja</h3>
                <label for="close-amt">Contá el efectivo del cajón. ¿Cuánto hay?</label>
                <input id="close-amt" class="money" type="number" inputmode="decimal" min="0" [(ngModel)]="closeAmount" placeholder="0" />
                @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
                <div class="actions">
                  <button class="primary big" [disabled]="closeAmount == null || closeAmount < 0" (click)="reviewClose()">Seguir</button>
                  <button class="big" (click)="closePanel()">Cancelar</button>
                </div>
              } @else {
                @let dd = closeDiff();
                <div class="result" [class.ok]="dd === 0" [class.over]="dd > 0" [class.short]="dd < 0">
                  <p>Contaste <strong>{{ pesos(closeAmount) }}</strong>; tendría que haber {{ pesos(d.currentBalance) }}.</p>
                  <p class="verdict">{{ verdict(dd) }}</p>
                </div>
                @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
                <div class="actions">
                  <button class="primary big" [disabled]="busy()" (click)="close()">Sí, cerrar la caja</button>
                  <button class="big" (click)="closeStepSet('count')">Volver a contar</button>
                </div>
              }
            </div>
          } @else {
            <div class="actions">
              @if (canMovement()) {
                <button class="big" (click)="startMove('DEPOSIT')">➕ Entra plata</button>
                <button class="big" (click)="startMove('PAYOUT')">➖ Sale plata</button>
              }
              @if (canClose()) { <button class="primary big" (click)="startClose()">Cerrar caja</button> }
            </div>
            @if (canMovement()) {
              <details class="more"><summary>Más opciones</summary>
                <button class="big" (click)="startMove('ADJUST')">Corregir el saldo (ajuste)</button>
              </details>
            }
          }
        }

        <h3 class="mv-title">Movimientos</h3>
        <ul class="mvs">
          @for (m of d.movements; track $index) {
            <li>
              <span class="mv-when">{{ m.created_at | fecha }}</span>
              <span class="mv-what">{{ m.type | es:'cashMove' }}@if (m.reason) { · {{ m.reason }} }@if (m.actor_name) { <span class="muted"> · {{ m.actor_name }}</span> }</span>
              <span class="mv-amt" [class.neg]="+m.amount < 0">{{ pesos(m.amount) }}</span>
            </li>
          } @empty { <li class="muted">Todavía no hubo movimientos.</li> }
        </ul>
        <button class="link" (click)="detail.set(null); closePanel()">Cerrar este detalle</button>
      </div>
    }
  `,
  styles: [`
    .err { color: var(--danger); font-weight: 600; }
    .regs { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
    .reg { display: flex; flex-direction: column; gap: 6px; }
    .reg.is-open { border-left: 4px solid var(--success, #3c9a5f); }
    .reg.sel { outline: 2px solid var(--primary); }
    .reg-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .reg-head h3, .reg-head h2 { margin: 0; }
    .bal { font-size: 1.8rem; font-weight: 700; margin: 4px 0 0; }
    button.big { min-height: 48px; font-size: 1.05rem; padding: 0 16px; }
    .add { min-height: 48px; font-size: 1.05rem; margin: 12px 0; }
    .panel { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .panel h3 { margin: 4px 0; }
    input.money { font-size: 1.6rem; max-width: 220px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { min-height: 44px; border-radius: 22px; padding: 0 14px; }
    .chip.on { background: var(--primary); color: var(--on-primary, #1a1410); font-weight: 600; }
    .detail { margin-top: 16px; }
    .now { display: flex; justify-content: space-between; align-items: baseline; font-size: 1.1rem; margin: 8px 0; }
    .now strong { font-size: 2rem; }
    .result { border-radius: var(--radius); padding: 12px 14px; margin: 8px 0; background: var(--surface-2, rgba(255,255,255,0.05)); }
    .result p { margin: 4px 0; }
    .result .verdict { font-size: 1.3rem; font-weight: 700; }
    .result.ok .verdict { color: var(--success, #3c9a5f); }
    .result.over .verdict { color: var(--warning, #c98a1b); }
    .result.short .verdict { color: var(--danger); }
    .mv-title { margin-top: 16px; }
    .mvs { list-style: none; padding: 0; margin: 0; }
    .mvs li { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--border); align-items: baseline; }
    .mv-when { color: var(--muted); white-space: nowrap; }
    .mv-amt { font-weight: 600; white-space: nowrap; }
    .mv-amt.neg { color: var(--danger); }
    .more { margin-top: 8px; }
    .more summary { cursor: pointer; min-height: 40px; display: flex; align-items: center; }
    .small { font-size: 0.9rem; margin: 0; }
    button.link { border: none; background: none; color: var(--primary); margin-top: 10px; padding: 0; min-height: 40px; }
    @media (max-width: 600px) {
      .mvs li { grid-template-columns: 1fr auto; }
      .mv-when { grid-column: 1 / -1; font-size: 0.9rem; }
    }
  `],
})
export class CashPage implements OnInit {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);
  readonly pesos = pesos;

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly registers = signal<Register[]>([]);
  readonly openSessions = signal<OpenSession[]>([]);
  readonly detail = signal<SessionDetail | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly panel = signal<Panel>(null);

  readonly openReg = computed(() => { const p = this.panel(); return p?.kind === 'open' ? p.reg : null; });
  readonly moveType = computed(() => { const p = this.panel(); return p?.kind === 'move' ? p.type : 'DEPOSIT'; });
  readonly closeStep = computed(() => { const p = this.panel(); return p?.kind === 'close' ? p.step : 'count'; });
  readonly reasons = computed(() => REASONS[this.moveType()]);
  readonly moveTitle = computed(() => ({ DEPOSIT: '➕ Entra plata a la caja', PAYOUT: '➖ Sale plata de la caja', ADJUST: 'Corregir el saldo' })[this.moveType()]);

  newCode = ''; newName = '';
  openAmount: number | null = null;
  movAmount: number | null = null; movReason = '';
  closeAmount: number | null = null;

  canManage() { return this.currentUser.hasPermission('cash:manage'); }
  canOpen() { return this.currentUser.hasPermission('cash:open'); }
  canClose() { return this.currentUser.hasPermission('cash:close'); }
  canMovement() { return this.currentUser.hasPermission('cash:movement'); }

  openSessionFor(registerId: number) {
    return this.openSessions().find((s) => s.register_id === registerId) ?? null;
  }

  /** Diferencia del arqueo en pesos (positivo: sobra; negativo: falta). */
  diff(d: SessionDetail) { return Math.round(Number(d.difference ?? 0) * 100) / 100; }
  closeDiff() { return Math.round(((this.closeAmount ?? 0) - Number(this.detail()?.currentBalance ?? 0)) * 100) / 100; }
  verdict(n: number) {
    if (n === 0) return '✅ Está justo';
    return n > 0 ? `⚠️ Sobran ${pesos(n)}` : `❌ Faltan ${pesos(-n)}`;
  }

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.fail(e, 'No se pudieron cargar las sucursales.'),
    });
  }
  private fail = (e: any, m: string) => { this.busy.set(false); this.error.set(e?.error?.error ?? m); };

  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    this.detail.set(null);
    this.closePanel();
    this.load();
  }
  private load() {
    this.api.get<{ data: Register[] }>(`/api/cash/registers?branchId=${this.branchId()}`).subscribe({ next: (r) => this.registers.set(r.data), error: (e) => this.fail(e, 'No se pudieron cargar las cajas.') });
    this.api.get<{ data: OpenSession[] }>(`/api/cash/sessions/open?branchId=${this.branchId()}`).subscribe({ next: (r) => this.openSessions.set(r.data), error: () => {} });
  }

  closePanel() { this.panel.set(null); this.error.set(''); }
  startNew() { this.newName = ''; this.newCode = ''; this.error.set(''); this.panel.set({ kind: 'new' }); }
  startOpen(r: Register) { this.openAmount = null; this.error.set(''); this.panel.set({ kind: 'open', reg: r }); }
  startMove(type: 'DEPOSIT' | 'PAYOUT' | 'ADJUST') { this.movAmount = null; this.movReason = ''; this.error.set(''); this.panel.set({ kind: 'move', type }); }
  startClose() { this.closeAmount = null; this.error.set(''); this.panel.set({ kind: 'close', step: 'count' }); }
  closeStepSet(step: 'count' | 'confirm') { this.error.set(''); this.panel.set({ kind: 'close', step }); }
  reviewClose() { if (this.closeAmount != null && this.closeAmount >= 0) this.closeStepSet('confirm'); }

  createRegister() {
    this.error.set(''); this.busy.set(true);
    const body: { name: string; code?: string } = { name: this.newName.trim() };
    if (this.newCode.trim()) body.code = this.newCode.trim();
    this.api.post('/api/cash/registers?branchId=' + this.branchId(), body).subscribe({
      next: () => { this.busy.set(false); this.closePanel(); this.load(); },
      error: (e) => this.fail(e, 'No se pudo crear la caja.'),
    });
  }
  open(r: Register) {
    this.error.set(''); this.busy.set(true);
    this.api.post<SessionDetail>(`/api/cash/registers/${r.id}/open`, { openingAmount: Number(this.openAmount ?? 0) }).subscribe({
      next: (d) => { this.busy.set(false); this.closePanel(); this.detail.set(d); this.load(); },
      error: (e) => this.fail(e, 'No se pudo abrir la caja.'),
    });
  }
  selectOpen(s: { id: number }) {
    this.closePanel();
    this.api.get<SessionDetail>(`/api/cash/sessions/${s.id}`).subscribe({ next: (d) => this.detail.set(d), error: (e) => this.fail(e, 'No se pudo cargar la caja.') });
  }
  addMovement() {
    this.error.set(''); this.busy.set(true);
    this.api.post<SessionDetail>(`/api/cash/sessions/${this.detail()!.id}/movement`, { type: this.moveType(), amount: this.movAmount, reason: this.movReason.trim() }).subscribe({
      next: (d) => { this.busy.set(false); this.closePanel(); this.detail.set(d); this.load(); },
      error: (e) => this.fail(e, 'No se pudo guardar el movimiento.'),
    });
  }
  close() {
    this.error.set(''); this.busy.set(true);
    this.api.post<SessionDetail>(`/api/cash/sessions/${this.detail()!.id}/close`, { closingAmount: this.closeAmount }).subscribe({
      next: (d) => { this.busy.set(false); this.closePanel(); this.detail.set(d); this.load(); },
      error: (e) => this.fail(e, 'No se pudo cerrar la caja.'),
    });
  }
}
