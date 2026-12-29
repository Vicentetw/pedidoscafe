import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { FechaPipe, PesosPipe, fecha, pesos } from '../../core/labels';

type CaseType = 'EXCESS' | 'UNPAID_ORDER' | 'FORCED' | 'CANCELLED' | 'OVERPAID' | 'STALE' | 'STALE_TABLE';
type Resolution = 'TEST' | 'LOSS' | 'NOT_CLAIMED' | 'EXCHANGED' | 'RETURNED_BEFORE';
type Method = 'CASH' | 'MERCADOPAGO' | 'TRANSFER';
interface CashBox { id: number; register_name: string; }
export interface ReconCase {
  type: CaseType; id: number; amount: string; at: string | null; label: string; reason: string | null;
  /** Sobró porque se canceló o achicó un pedido ya pago: es de quien lo pagó. */
  fromOrder?: boolean;
  held: boolean; partial: boolean; tableOpen: boolean; canCheck: boolean; options: Resolution[];
  canReturn: boolean; useAmount?: string | null; owes?: string | null; sessionId?: number | null; paidWith: string[]; returned: string | null; mpReturned: boolean; covered: boolean; leavesDebt: boolean;
}
export interface ReconData { cases: ReconCase[]; truncated: boolean; archiveReady: boolean; }
interface Resolved { id: number; amount: string; resolution: Resolution | 'RETURNED' | 'USED'; detail: string | null; label: string; case_at: string | null; resolved_at: string; resolved_by_name: string | null; }

const GROUP: Record<CaseType, 'dev' | 'cob' | 'rev'> = {
  EXCESS: 'dev', CANCELLED: 'dev', OVERPAID: 'dev', UNPAID_ORDER: 'cob', FORCED: 'cob', STALE_TABLE: 'cob', STALE: 'rev',
};
const GROUP_LABEL = { dev: 'Para devolver', cob: 'Falta cobrar', rev: 'Para verificar' };
const ACTION: Record<Resolution, { button: string; ask: string; done: string }> = {
  LOSS: { button: 'No se pudo cobrar', ask: 'Queda anotado como no cobrado. No cambia la caja ni las ventas.', done: 'No se pudo cobrar' },
  NOT_CLAIMED: { button: 'El cliente no lo reclamó', ask: 'La plata queda en el local y el caso sale de la lista.', done: 'No lo reclamaron' },
  EXCHANGED: { button: 'Se lo cambiamos por otra cosa', ask: 'No se devuelve plata. Queda anotado y el caso sale de la lista.', done: 'Cambiado por otra cosa' },
  RETURNED_BEFORE: { button: 'Es la misma: ya estaba anotada', ask: 'No se anota otra devolución ni cambia la caja. El caso sale de la lista.', done: 'Ya estaba devuelto' },
  TEST: { button: 'Era una prueba', ask: 'Sale de esta lista. Los reportes de ventas no cambian.', done: 'Era una prueba' },
};
const METHOD: Record<Method, string> = { CASH: 'En efectivo, de la caja', MERCADOPAGO: 'Desde Mercado Pago', TRANSFER: 'Por transferencia' };
const PAGE = 30; // con cientos de casos no se dibujan todos de una

// Conciliación como lista de tareas (KNOWN_ISSUES 5.58): qué pasó,
// qué conviene hacer y botones para resolverlo. Archivar no mueve plata; «Ya
// devolví la plata» anota una devolución hecha y, si fue en efectivo, la caja.
@Component({
  selector: 'app-reconciliation-tasks',
  imports: [FormsModule, FechaPipe, PesosPipe],
  template: `
    <h3>Para resolver</h3>
    <p class="sum">{{ summary() }}</p>
    @if (data().truncated) { <p class="muted">Hay más casos de los que entran acá. Resolvé estos y van a aparecer los que siguen.</p> }

    <div class="row" role="group" aria-label="Filtrar casos">
      @for (f of filters; track f.key) {
        <button class="chip" [attr.aria-pressed]="filter() === f.key" (click)="setFilter(f.key)">
          {{ f.label }}@if (f.key !== 'res') { ({{ count(f.key) }}) }
        </button>
      }
    </div>

    @if (message()) { <p class="ok" role="status">{{ message() }}</p> }
    @if (error()) { <p class="err" role="alert">{{ error() }}</p> }

    @if (filter() === 'res') {
      @for (r of resolved(); track r.id) {
        <article>
          <div class="top"><strong>{{ r.label }} · {{ r.amount | pesos }}</strong><span class="badge badge-success">{{ r.resolution === 'RETURNED' ? 'Devuelto' : r.resolution === 'USED' ? 'Usado en la mesa' : action[r.resolution].done }}</span></div>
          @if (r.detail) { <p>{{ r.detail }}</p> }
          <p class="muted">Lo anotó {{ r.resolved_by_name || 'el sistema' }}, {{ r.resolved_at | fecha }}@if (r.case_at) { · el caso era de {{ r.case_at | fecha }} }</p>
          @if (canArchive() && r.resolution !== 'RETURNED' && r.resolution !== 'USED') { <button class="quiet" [disabled]="busy()" (click)="reopen(r)">Volver a la lista</button> }
        </article>
      } @empty { @if (!loadingResolved()) { <p class="empty">Todavía no se resolvió ningún caso.</p> } }
      @if (resolved().length < resolvedTotal()) { <button [disabled]="loadingResolved()" (click)="loadResolved(true)">Ver más</button> }
    } @else {
      @if (data().cases.length > 5) {
        <input type="search" aria-label="Buscar" placeholder="Buscar mesa, pedido o monto" [ngModel]="search()" (ngModelChange)="search.set($event); shown.set(${PAGE})" />
      }
      @if (canArchive() && testable().length > 1) {
        <div class="row">
          <button (click)="togglePicking()">{{ picking() ? 'Dejar de elegir' : 'Elegir varios' }}</button>
          @if (picking()) { <button (click)="pickAll()">Elegir todos ({{ pickable().length }})</button> }
        </div>
      }
      @for (d of days(); track d.day) {
        <h4>{{ d.day }}</h4>
        @for (c of d.cases; track key(c)) {
          <article>
            @if (picking() && c.options.includes('TEST')) {
              <label class="pick"><input type="checkbox" [checked]="picked().has(key(c))" (change)="togglePick(c)" /> Elegir</label>
            }
            <div class="top">
              <strong>{{ c.label }} · {{ lead(c) }} {{ c.amount | pesos }}</strong>
              <span class="badge" [class.badge-danger]="group(c) === 'dev'" [class.badge-warning]="group(c) === 'cob'">{{ groupLabel(c) }}</span>
            </div>
            <p class="muted">{{ c.at | fecha }}@if (c.reason && (c.type === 'CANCELLED' || c.type === 'OVERPAID' || c.type === 'FORCED')) { · Motivo: {{ c.reason }} }</p>
            <p>{{ why(c) }}</p>
            <p class="do">{{ todo(c) }}</p>
            @if (c.returned) {
              <p class="warn">⚠ Acá ya se anotó una devolución de {{ c.returned | pesos }}. Fijate si es ésta misma antes de devolver de nuevo.</p>
            }
            @if (c.mpReturned) {
              <p class="warn">⚠ Mercado Pago avisó que <strong>ya devolvió plata de este pago</strong>. No la des de nuevo: anotala con «Desde Mercado Pago».</p>
            }
            @if (using() === key(c) && c.useAmount) {
              <div class="ask">
                <p class="big">¿Usar {{ c.useAmount | pesos }} de lo que sobró para lo que debe la {{ c.label }}?</p>
                <div class="recap" role="status">
                  <strong>Qué va a pasar:</strong>
                  <ul>
                    <li>La mesa debe {{ c.owes ?? '0' | pesos }} y {{ stillOwes(c) === '0.00' ? '' : 'pasa a deber ' }}<strong>{{ stillOwes(c) === '0.00' ? 'queda toda pagada' : (stillOwes(c) | pesos) }}</strong>.</li>
                    <li>No se cobra nada más y la caja no cambia: esa plata ya había entrado.</li>
                    @if (stillLeft(c) !== '0.00') { <li>Siguen sobrando <strong>{{ stillLeft(c) | pesos }}</strong>: queda en esta lista para devolver.</li> }
                    <li>No se puede deshacer.</li>
                  </ul>
                </div>
                <label class="opt"><input type="checkbox" [checked]="agreed()" (change)="agreed.set(!agreed())" /> Esta plata no se la devolvimos, y {{ c.fromOrder ? 'quien la pagó' : 'el cliente' }} está de acuerdo en usarla así</label>
                <div class="row">
                  <button class="primary" [disabled]="busy() || !agreed()" (click)="saveUse(c)">{{ busy() ? 'Guardando…' : 'Sí, usar ' + usable(c) }}</button>
                  <button [disabled]="busy()" (click)="using.set(null)">Volver</button>
                </div>
              </div>
            } @else if (returning() === key(c)) {
              <div class="ask">
                <p class="big">¿Ya le devolviste {{ c.amount | pesos }} al cliente?</p>
                <p><strong>Este botón no devuelve la plata.</strong> Anotalo recién cuando ya se la diste.</p>
                <fieldset>
                  <legend>1. ¿Cómo se la devolviste?</legend>
                  @for (m of methods(c); track m) {
                    <label class="opt"><input type="radio" [name]="'m' + key(c)" [checked]="method() === m" (change)="method.set(m)" /> {{ methodLabel[m] }}</label>
                  }
                </fieldset>
                @if (method() === 'CASH') {
                  @if (cashState() === 'loading') {
                    <p>Buscando las cajas abiertas…</p>
                  } @else if (cashState() === 'error') {
                    <p class="warn">No se pudieron cargar las cajas, así que todavía no se puede anotar en efectivo. <button (click)="loadBoxes()">Probar de nuevo</button></p>
                  } @else if (!cashBoxes().length) {
                    <p class="warn">No hay ninguna caja abierta en esta sucursal. Abrí una para anotar una devolución en efectivo.</p>
                  } @else if (cashBoxes().length === 1) {
                    <p>Sale de la caja <strong>{{ cashBoxes()[0].register_name }}</strong>.</p>
                  } @else {
                    <label class="field">¿De qué caja salió?
                      <select [ngModel]="cashId()" (ngModelChange)="cashId.set($event)">
                        <option [ngValue]="null" disabled>Elegí una caja…</option>
                        @for (b of cashBoxes(); track b.id) { <option [ngValue]="b.id">{{ b.register_name }}</option> }
                      </select>
                    </label>
                  }
                }
                @if (method() && method() !== 'MERCADOPAGO' && c.paidWith.includes('MERCADOPAGO')) {
                  <p class="warn">Esto se pagó con Mercado Pago. Fijate en tu cuenta que <strong>no esté ya devuelto</strong>.</p>
                }
                @if (method() === 'MERCADOPAGO' || method() === 'TRANSFER') {
                  <label class="field">Número de operación (si lo tenés: sirve ante un reclamo)
                    <input maxlength="40" [ngModel]="operation()" (ngModelChange)="operation.set($event)" />
                  </label>
                }
                @if (method()) {
                  <label class="field">2. ¿A quién? (opcional)
                    <input maxlength="60" placeholder="Nombre del cliente" [ngModel]="receiver()" (ngModelChange)="receiver.set($event)" />
                  </label>
                  @if (needsOther(c)) {
                    <label class="opt"><input type="checkbox" [checked]="isOther()" (change)="isOther.set(!isOther())" /> Es otra devolución, distinta de la que ya se hizo</label>
                  }
                  @if (c.covered) {
                    <label class="opt"><input type="checkbox" [checked]="paidExtra()" (change)="paidExtra.set(!paidExtra())" /> Lo revisé: le correspondía y le devolví esta plata</label>
                  }
                  @if (returnReady(c)) {
                    <div class="recap" role="status">
                      <strong>Vas a anotar:</strong>
                      <ul>
                        <li>{{ c.label }}: se devolvieron <strong>{{ c.amount | pesos }}</strong>{{ receiver().trim() ? ' a ' + receiver().trim() : '' }}, {{ methodLabel[method()!].toLowerCase() }}{{ method() === 'CASH' ? ' ' + cashName() : '' }}.</li>
                        <li>{{ method() === 'CASH' ? 'El sistema descuenta ' + money(c) + ' de esa caja.' : 'La caja no cambia.' }}</li>
                        @if (c.leavesDebt) { <li><strong>La mesa va a quedar debiendo {{ c.amount | pesos }}</strong>, porque esa plata cubrió otros pedidos.</li> }
                        <li>No se puede deshacer.</li>
                      </ul>
                    </div>
                  }
                }
                <div class="row">
                  <button class="primary" [disabled]="busy() || !returnReady(c)" (click)="saveReturn(c)">{{ busy() ? 'Guardando…' : 'Sí, ya devolví ' + money(c) }}</button>
                  <button [disabled]="busy()" (click)="returning.set(null)">Todavía no</button>
                </div>
              </div>
            } @else if (asking()?.key === key(c)) {
              <div class="ask">
                <p>{{ action[asking()!.resolution].ask }}</p>
                <div class="row">
                  <button class="primary" [disabled]="busy()" (click)="archive([c], asking()!.resolution)">{{ busy() ? 'Guardando…' : 'Sí, confirmar' }}</button>
                  <button [disabled]="busy()" (click)="asking.set(null)">Volver</button>
                </div>
              </div>
            } @else if (!picking()) {
              <div class="row">
                @if (c.type === 'STALE' && c.canCheck && canCharge()) {
                  <button class="primary" [disabled]="busy()" (click)="check(c)">{{ busy() ? 'Verificando…' : 'Verificar ahora' }}</button>
                }
                @if (canUse(c)) { <button [class.primary]="!c.fromOrder" (click)="startUse(c)">Usar para lo que falta</button> }
                @if (c.canReturn && canRefund() && data().archiveReady) { <button [class.primary]="!c.covered && (c.fromOrder || !canUse(c))" (click)="startReturn(c)">Ya devolví la plata</button> }
                @if (c.tableOpen && (c.type === 'OVERPAID' || c.type === 'STALE_TABLE')) { <button [class.primary]="c.type === 'STALE_TABLE'" (click)="openTable.emit(c)">Ver la mesa</button> }
                @if (canArchive()) {
                  @for (r of c.options; track r) {
                    <button [class.quiet]="r === 'TEST'" (click)="ask(c, r)">{{ c.covered && r === 'EXCHANGED' ? 'Está bien: se usó para otra cosa' : action[r].button }}</button>
                  }
                }
              </div>
            }
          </article>
        }
      } @empty {
        <p class="empty">{{ data().cases.length ? 'No hay casos con ese filtro.' : 'Todo resuelto. No hay nada para revisar.' }}</p>
      }
      @if (visible().length > shown()) { <button (click)="shown.set(shown() + ${PAGE})">Ver más ({{ visible().length - shown() }})</button> }
      @if (data().cases.length && !canArchive()) {
        <p class="muted">{{ data().archiveReady ? 'Para sacar un caso de la lista, pedíselo al encargado o al dueño.' : 'Todavía no se pueden archivar casos: falta actualizar la base de datos.' }}</p>
      }
      @if (picking() && picked().size) {
        <div class="bulk">
          <strong>{{ picked().size }} {{ picked().size === 1 ? 'elegido' : 'elegidos' }}</strong>
          @if (confirmBulk()) {
            <span>{{ action.TEST.ask }}</span>
            <button class="primary" [disabled]="busy()" (click)="archivePicked()">{{ busy() ? 'Guardando…' : 'Sí, archivar' }}</button>
            <button [disabled]="busy()" (click)="confirmBulk.set(false)">Volver</button>
          } @else {
            <button class="primary" (click)="confirmBulk.set(true)">Eran pruebas: archivar</button>
          }
        </div>
      }
    }
  `,
  styles: [`
    :host { display: block; max-width: 820px; font-size: 1.05rem; }
    p { margin: 0; }
    .sum { margin: 2px 0 12px; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; margin: 10px 0; }
    button { min-height: var(--tap); }
    .chip[aria-pressed='true'] { background: var(--text); color: var(--bg); border-color: var(--text); font-weight: 600; }
    input[type='search'] { width: 100%; min-height: var(--tap); }
    h4 { margin: 20px 0 8px; color: var(--muted); }
    article { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; margin: 0 0 12px; }
    .top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .top strong { font-size: 1.25rem; line-height: 1.25; }
    .warn { background: var(--warning-soft); border-radius: var(--radius-sm); padding: 10px 12px; margin: 10px 0; }
    .big { font-size: 1.25rem; font-weight: 600; margin-bottom: 4px; }
    fieldset { border: none; padding: 0; margin: 14px 0 6px; }
    legend { font-weight: 600; padding: 0; margin-bottom: 4px; }
    .opt { display: flex; align-items: center; gap: 10px; min-height: var(--tap); cursor: pointer; }
    .opt input { width: 24px; height: 24px; flex: none; }
    .field { display: flex; flex-direction: column; gap: 4px; margin: 10px 0; font-weight: 600; }
    .field input, .field select { min-height: var(--tap); width: 100%; }
    .recap { border: 2px solid var(--border-strong); border-radius: var(--radius-sm); padding: 12px; margin: 12px 0; }
    .recap ul { margin: 4px 0 0; padding-left: 1.2rem; }
    .do { font-weight: 600; margin-top: 4px; }
    .ask { background: var(--surface-2); border-radius: var(--radius-sm); padding: 12px; margin-top: 10px; }
    .quiet { background: none; border-color: transparent; color: var(--muted); text-decoration: underline; }
    .pick { display: flex; align-items: center; gap: 10px; min-height: var(--tap); cursor: pointer; }
    .pick input { width: 24px; height: 24px; }
    .bulk { position: sticky; bottom: 12px; background: var(--surface-2); border: 1px solid var(--border-strong); border-radius: var(--radius); box-shadow: var(--shadow-2); padding: 12px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
    .empty { text-align: center; padding: 32px 12px; background: var(--success-soft); border-radius: var(--radius); }
    .ok { color: var(--success); font-weight: 600; margin: 8px 0; }
    .err { color: var(--danger); margin: 8px 0; }
    @media (max-width: 560px) { article .row button:not(.quiet) { width: 100%; } }
  `],
})
export class ReconciliationTasks {
  private readonly api = inject(Api);
  private readonly user = inject(CurrentUserService);

  readonly branchId = input.required<number>();
  readonly data = input.required<ReconData>();
  /** Algo se resolvió o se verificó: hay que volver a leer la lista. */
  readonly changed = output<void>();
  readonly openTable = output<ReconCase>();

  readonly action = ACTION;
  readonly filters = [
    { key: 'todos', label: 'Todos' }, { key: 'dev', label: GROUP_LABEL.dev }, { key: 'cob', label: GROUP_LABEL.cob },
    { key: 'rev', label: GROUP_LABEL.rev }, { key: 'res', label: 'Resueltos' },
  ];
  readonly filter = signal('todos');
  readonly search = signal('');
  readonly shown = signal(PAGE);
  readonly asking = signal<{ key: string; resolution: Resolution } | null>(null);
  // -------- «Ya devolví la plata»
  readonly methodLabel = METHOD;
  readonly returning = signal<string | null>(null);
  // -------- «Usar para lo que falta»
  readonly using = signal<string | null>(null);
  private usingSeen = ''; // lo que decía al marcar la casilla
  readonly agreed = signal(false);
  readonly method = signal<Method | null>(null);
  readonly cashBoxes = signal<CashBox[]>([]);
  readonly cashId = signal<number | null>(null);
  readonly operation = signal('');
  readonly receiver = signal('');
  readonly isOther = signal(false);
  readonly paidExtra = signal(false);
  readonly cashState = signal<'loading' | 'ok' | 'error'>('loading');
  readonly picking = signal(false);
  readonly picked = signal<Set<string>>(new Set());
  readonly confirmBulk = signal(false);
  readonly busy = signal(false);
  readonly message = signal('');
  readonly error = signal('');
  readonly resolved = signal<Resolved[]>([]);
  readonly resolvedTotal = signal(0);
  readonly loadingResolved = signal(false);

  readonly visible = computed(() => {
    const f = this.filter();
    const clean = (s: string) => s.toLowerCase().replace(/[.$\s]/g, '');
    const q = clean(this.search());
    return this.data().cases.filter((c) => (f === 'todos' || this.group(c) === f)
      && (!q || clean(`${c.label}|${pesos(c.amount)}|${c.reason ?? ''}`).includes(q)));
  });
  readonly days = computed(() => {
    const out: { day: string; cases: ReconCase[] }[] = [];
    for (const c of this.visible().slice(0, this.shown())) {
      const day = c.at ? fecha(c.at).replace(/\s+\d{1,2}:\d{2}.*$/, '') : 'Sin fecha';
      const name = day.charAt(0).toUpperCase() + day.slice(1);
      const last = out[out.length - 1];
      if (last?.day === name) last.cases.push(c); else out.push({ day: name, cases: [c] });
    }
    return out;
  });
  readonly testable = computed(() => this.data().cases.filter((c) => c.options.includes('TEST')));
  readonly pickable = computed(() => this.visible().filter((c) => c.options.includes('TEST')));
  readonly summary = computed(() => {
    const cs = this.data().cases;
    if (!cs.length) return 'No hay nada pendiente.';
    const sum = (g: string) => cs.filter((c) => this.group(c) === g).reduce((s, c) => s + Math.round(Number(c.amount) * 100), 0) / 100;
    return `${cs.length} ${cs.length === 1 ? 'caso' : 'casos'} · ${pesos(sum('dev').toFixed(2))} para devolver · ${pesos(sum('cob').toFixed(2))} sin cobrar`;
  });

  constructor() {
    // Otra sucursal: nada de lo elegido o abierto vale.
    effect(() => {
      this.branchId();
      untracked(() => { this.setFilter('todos'); this.search.set(''); });
    });
    // La lista se actualiza sola: lo que ya no está deja de estar elegido.
    effect(() => {
      const keys = new Set(this.data().cases.map((c) => this.key(c)));
      untracked(() => {
        const left = [...this.picked()].filter((k) => keys.has(k));
        if (left.length !== this.picked().size) this.picked.set(new Set(left));
        if (this.asking() && !keys.has(this.asking()!.key)) this.asking.set(null);
        const now = this.data().cases.find((c) => this.key(c) === this.using());
        const seen = now ? `${now.useAmount}|${now.owes}` : '';
        if (this.using() && seen !== this.usingSeen) { this.usingSeen = seen; this.agreed.set(false); } // cambió el monto: se confirma de nuevo
        if (this.using() && !this.busy() && !this.data().cases.some((c) => this.key(c) === this.using() && c.useAmount)) {
          this.using.set(null);
          this.error.set('Cambió lo que sobra o lo que debe la mesa. No se usó nada: mirá la lista de nuevo.');
        }
        if (this.returning() && !this.busy() && !keys.has(this.returning()!)) {
          this.returning.set(null);
          this.error.set('Ese caso ya se resolvió o cambió el monto. No devuelvas nada sin mirar la lista de nuevo.');
        }
      });
    });
  }

  canArchive() { return this.data().archiveReady && this.user.hasPermission('tables:force_close'); }
  canCharge() { return this.user.hasPermission('payments:charge'); }
  canUse(c: ReconCase) { return !!c.useAmount && this.data().archiveReady && this.canRefund(); }
  usable(c: ReconCase) { return pesos(c.useAmount ?? '0'); }
  private minus(a: string | null | undefined, b: string | null | undefined) { return (Math.max(0, Math.round(Number(a ?? 0) * 100) - Math.round(Number(b ?? 0) * 100)) / 100).toFixed(2); }
  /** Lo que la mesa seguiría debiendo, y lo que seguiría sobrando. */
  stillOwes(c: ReconCase) { return this.minus(c.owes, c.useAmount); }
  stillLeft(c: ReconCase) { return this.minus(c.amount, c.useAmount); }
  startUse(c: ReconCase) {
    this.message.set('');
    this.error.set('');
    this.asking.set(null);
    this.returning.set(null);
    this.agreed.set(false);
    this.usingSeen = `${c.useAmount}|${c.owes}`;
    this.using.set(this.key(c));
  }
  saveUse(c: ReconCase) {
    if (this.busy() || !this.agreed() || !c.useAmount) return;
    this.begin();
    this.api.post<{ used: string; left: string; remaining: string }>('/api/payments/reconciliation/use', {
      branchId: this.branchId(), type: c.type, id: c.id, amount: c.amount, use: c.useAmount,
    }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.using.set(null);
        this.message.set(`${c.label}: se usaron ${pesos(r.used)}. ` + (Number(r.remaining) > 0 ? `Todavía falta cobrar ${pesos(r.remaining)}.` : 'Quedó toda pagada.')
          + (Number(r.left) > 0 ? ` Siguen sobrando ${pesos(r.left)} para devolver.` : ''));
        this.changed.emit();
      },
      error: (e) => {
        const unknown = !e?.status || e.status >= 500;
        this.using.set(null);
        this.fail(unknown ? null : e, 'No sabemos si quedó hecho. Antes de cobrar o devolver, mirá en Resueltos y fijate cuánto debe la mesa.');
        this.changed.emit();
      },
    });
  }
  canRefund() { return this.user.hasPermission('payments:refund'); }
  money(c: ReconCase) { return pesos(c.amount); }
  /** Mercado Pago sólo si esa plata entró por ahí. */
  methods(c: ReconCase): Method[] { return c.paidWith.includes('MERCADOPAGO') ? ['CASH', 'MERCADOPAGO', 'TRANSFER'] : ['CASH', 'TRANSFER']; }
  cashName() { return this.cashBoxes().find((b) => b.id === this.cashId())?.register_name ?? ''; }
  returnReady(c: ReconCase) {
    return !!this.method() && (this.method() !== 'CASH' || !!this.cashName())
      && (!this.needsOther(c) || this.isOther()) && (!c.covered || this.paidExtra());
  }
  needsOther(c: ReconCase) { return !!c.returned || (c.mpReturned && this.method() !== 'MERCADOPAGO'); }
  startReturn(c: ReconCase) {
    this.message.set('');
    this.error.set('');
    this.asking.set(null);
    this.using.set(null);
    this.method.set(null);
    this.operation.set('');
    this.receiver.set('');
    this.isOther.set(false);
    this.paidExtra.set(false);
    this.returning.set(this.key(c));
    this.loadBoxes();
  }
  loadBoxes() {
    this.cashId.set(null);
    this.cashBoxes.set([]);
    this.cashState.set('loading');
    const branch = this.branchId();
    this.api.get<{ data: CashBox[] }>(`/api/cash/sessions/open?branchId=${branch}`).subscribe({
      next: (r) => {
        if (this.branchId() !== branch) return;
        this.cashBoxes.set(r.data);
        this.cashState.set('ok');
        if (r.data.length === 1) this.cashId.set(r.data[0].id);
      },
      error: () => { if (this.branchId() === branch) this.cashState.set('error'); },
    });
  }
  saveReturn(c: ReconCase) {
    if (this.busy() || !this.returnReady(c)) return;
    const method = this.method()!;
    const body: any = { branchId: this.branchId(), type: c.type, id: c.id, amount: c.amount, method };
    if (method === 'CASH') body.cashSessionId = this.cashId();
    else if (this.operation().trim()) body.operationId = this.operation().trim();
    if (this.receiver().trim()) body.receivedBy = this.receiver().trim();
    if (this.needsOther(c)) body.confirmRepeat = true;
    if (c.covered) body.confirmCovered = true;
    this.begin();
    this.api.post<{ detail: string }>('/api/payments/reconciliation/return', body).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.returning.set(null);
        this.message.set(`${c.label}: quedó anotada la devolución de ${this.money(c)}. ${r.detail} La encontrás en Resueltos.`);
        this.changed.emit();
      },
      error: (e) => {
        // Sin respuesta no se sabe si quedó: se relee la lista antes de insistir.
        const unknown = !e?.status || e.status >= 500;
        this.fail(unknown ? null : e, 'No sabemos si quedó anotada. No le des la plata otra vez al cliente. Mirá en Resueltos: si no está, volvé a anotarla.');
        this.changed.emit();
      },
    });
  }
  key(c: ReconCase) { return `${c.type}:${c.id}:${c.amount}`; }
  /** Si la plata ya cubrió otros pedidos no se le debe a nadie: se verifica, no se devuelve. */
  group(c: ReconCase) { return c.covered ? 'rev' : GROUP[c.type]; }
  groupLabel(c: ReconCase) { return GROUP_LABEL[this.group(c)]; }
  count(f: string) { return f === 'todos' ? this.data().cases.length : this.data().cases.filter((c) => this.group(c) === f).length; }

  lead(c: ReconCase) {
    if (c.type === 'EXCESS') return c.held ? 'entraron' : 'sobraron';
    if (c.type === 'OVERPAID') return 'sobraron';
    if (c.type === 'CANCELLED') return 'se cobraron';
    if (c.type === 'FORCED') return 'faltó cobrar';
    if (c.type === 'STALE') return 'en duda';
    return 'falta cobrar';
  }
  why(c: ReconCase) {
    switch (c.type) {
      case 'EXCESS': return c.fromOrder ? (c.reason ?? '') : c.held ? 'Mercado Pago recibió un monto distinto del pedido y no se sumó a la cuenta.' : 'Pagaron dos veces, o el pago llegó cuando ya estaba saldado.';
      case 'OVERPAID': return c.reason ? 'Se canceló un pedido que ya estaba pago.' : 'Se sacó algo de la cuenta después de cobrarla.';
      case 'CANCELLED': return c.covered ? 'Se canceló un pedido que ya estaba pago, pero en la mesa no sobra plata.' : c.partial ? 'Se canceló un pedido que ya estaba pago, y ya se devolvió una parte.' : 'Se canceló un pedido que ya estaba pago.';
      case 'UNPAID_ORDER': return 'Se entregó un pedido de mostrador y nadie registró el cobro.';
      case 'FORCED': return 'La mesa se cerró por la fuerza con plata sin cobrar.';
      case 'STALE': return 'Se abrió un cobro y no sabemos si se terminó de pagar.';
      case 'STALE_TABLE': return 'La mesa debe plata y hace rato que no tiene movimiento.';
    }
  }
  todo(c: ReconCase) {
    // Con un aviso de que ya se devolvió, nunca decir «devolvele».
    if (c.mpReturned) return 'No le des esa plata de nuevo al cliente. Sólo falta anotarla acá.';
    if (c.returned && !c.covered && GROUP[c.type] === 'dev') return 'Antes de dar plata, mirá el aviso de abajo.';
    switch (c.type) {
      case 'EXCESS': if (c.fromOrder) return `Devolvésela a quien pagó ese pedido y anotalo acá.${c.useAmount ? ' Usala para lo que debe la mesa sólo si esa persona está de acuerdo.' : ''}`;
        if (c.useAmount) return `La mesa todavía debe ${pesos(c.owes ?? '0')}: usá lo que sobró para eso, sin cobrar de nuevo. Si el cliente la quiere de vuelta, devolvésela y anotalo acá.`;
        return c.held ? 'Devolvelo desde tu cuenta de Mercado Pago, anotalo acá y cobrá de nuevo.' : 'Devolvele esa plata al cliente y anotalo acá.';
      case 'OVERPAID': return c.tableOpen ? 'Si piden algo más, se descuenta solo. Si no, devolvele la diferencia y anotalo acá.' : 'Devolvele la diferencia al cliente y anotalo acá, o anotá qué arreglaste.';
      case 'CANCELLED': return c.covered ? 'Revisá antes de dar plata: si se usó para otros pedidos, no se devuelve. Si cada uno pagó lo suyo, puede que le debas a quien pagó éste.' : c.partial ? (c.canReturn ? 'Devolvele lo que falta y anotalo acá.' : 'Mirá en Historial de pagos cuánto falta devolver.') : 'Devolvele la plata al cliente y anotalo acá, o anotá qué arreglaste.';
      case 'UNPAID_ORDER': return 'Cobralo desde Mostrador (los muy viejos pueden no figurar ahí) o anotá que no se pudo.';
      case 'FORCED': return 'Anotá qué pasó para sacarla de la lista.';
      case 'STALE': return 'Verificalo antes de cobrar de nuevo.';
      case 'STALE_TABLE': return 'Fijate si siguen sentados: cobrala o liberala.';
    }
  }

  setFilter(f: string) {
    this.filter.set(f);
    this.shown.set(PAGE);
    this.stopPicking();
    this.asking.set(null);
    this.returning.set(null);
    this.using.set(null);
    this.message.set('');
    this.error.set('');
    if (f === 'res') this.loadResolved();
  }
  ask(c: ReconCase, resolution: Resolution) {
    this.returning.set(null);
    this.using.set(null);
    this.message.set('');
    this.error.set('');
    this.asking.set({ key: this.key(c), resolution });
  }
  private stopPicking() { this.picking.set(false); this.picked.set(new Set()); this.confirmBulk.set(false); }
  togglePicking() {
    const on = !this.picking();
    this.stopPicking();
    this.asking.set(null);
    this.returning.set(null);
    this.using.set(null);
    this.picking.set(on);
  }
  togglePick(c: ReconCase) {
    const s = new Set(this.picked());
    if (!s.delete(this.key(c))) s.add(this.key(c));
    this.picked.set(s);
    this.confirmBulk.set(false);
  }
  pickAll() { this.picked.set(new Set(this.pickable().map((c) => this.key(c)))); this.confirmBulk.set(false); }
  archivePicked() { this.archive(this.data().cases.filter((c) => this.picked().has(this.key(c))), 'TEST'); }

  archive(cases: ReconCase[], resolution: Resolution) {
    const now = cases.slice(0, 200); // tope del servidor por vez
    if (!now.length || this.busy()) return;
    this.begin();
    this.api.post<{ resolved: number; skipped: number }>('/api/payments/reconciliation/resolve', {
      branchId: this.branchId(), resolution, cases: now.map((c) => ({ type: c.type, id: c.id, amount: c.amount })),
    }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.asking.set(null);
        this.stopPicking();
        const rest = cases.length - now.length;
        this.message.set((r.resolved === 1 ? 'Listo: 1 caso pasó a Resueltos.' : `Listo: ${r.resolved} casos pasaron a Resueltos.`)
          + (r.skipped ? ` ${r.skipped} ya no estaban o cambiaron: revisalos.` : '') + (rest ? ` Quedan ${rest} por archivar.` : ''));
        this.changed.emit();
      },
      error: (e) => this.fail(e, 'No se pudo guardar. Probá de nuevo.'),
    });
  }
  reopen(r: Resolved) {
    this.begin();
    this.api.post(`/api/payments/reconciliation/resolved/${r.id}/reopen`, {}).subscribe({
      next: () => { this.busy.set(false); this.message.set(`${r.label}: volvió a la lista.`); this.loadResolved(); this.changed.emit(); },
      error: (e) => { this.fail(e, 'No se pudo volver a la lista.'); this.loadResolved(); },
    });
  }
  check(c: ReconCase) {
    this.begin();
    this.api.post<{ foundUpdate: boolean; needsReview?: boolean }>(`/api/payments/${c.id}/check-mp-status`, {}).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.message.set(r.needsReview ? 'Entró un pago con otro monto: quedó en esta lista para devolver.'
          : r.foundUpdate ? `${c.label}: verificado, el pago quedó actualizado.` : 'Mercado Pago todavía no tiene registrado este pago. Probá de nuevo en un momento.');
        this.changed.emit();
      },
      error: (e) => this.fail(e, 'No se pudo verificar el pago.'),
    });
  }
  loadResolved(more = false) {
    const branch = this.branchId();
    const offset = more ? this.resolved().length : 0;
    this.loadingResolved.set(true);
    if (!more) { this.resolved.set([]); this.resolvedTotal.set(0); }
    this.api.get<{ data: Resolved[]; total: number }>(`/api/payments/reconciliation/resolved?branchId=${branch}&offset=${offset}`).subscribe({
      next: (r) => {
        this.loadingResolved.set(false);
        if (this.branchId() !== branch) return;
        const had = new Set(more ? this.resolved().map((x) => x.id) : []);
        this.resolved.set([...(more ? this.resolved() : []), ...r.data.filter((x) => !had.has(x.id))]);
        this.resolvedTotal.set(r.total);
      },
      error: (e) => { this.loadingResolved.set(false); this.fail(e, 'No se pudieron cargar los casos resueltos.'); },
    });
  }
  private begin() { this.busy.set(true); this.message.set(''); this.error.set(''); }
  private fail(e: any, m: string) { this.busy.set(false); this.error.set(e?.error?.error ?? m); }
}
