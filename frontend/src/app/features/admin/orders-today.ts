import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { LiveEvents, debounced } from '../../core/live-events';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { PesosPipe, parseServerDate } from '../../core/labels';
import { SessionOrderDetail } from '../shared/session-order-detail';

interface Branch { id: number; name: string; }
interface Row {
  id: number; public_id: string; channel: string; status: string; payment_status: string; total: string; session_id: number | null;
  created_at: string; ordered_at: string | null; ready_at: string | null; table_code: string | null; waiter_user_id: number | null;
  waiter_name: string | null; guest_name: string | null; items: { name: string; qty: number }[];
}
interface Staff { id: number; name: string; }
type Tab = 'now' | 'unpaid' | 'done';
const TABS: { key: Tab; label: string }[] = [
  { key: 'now', label: 'Ahora' },
  { key: 'unpaid', label: 'Falta cobrar' },
  { key: 'done', label: 'Terminados' },
];
// «Ahora» = lo que está en marcha (armando, en cocina, listo); «Falta cobrar»
// = entregado y sin cobrar; «Terminados» = entregado y cobrado, o cancelado.
// Manda el estado de la operación: algo cobrado que sigue en cocina está en
// «Ahora» con la marca «✓ Cobrado».
function tabOf(r: Row): Tab {
  if (['CANCELLED', 'REJECTED_STOCK'].includes(r.status)) return 'done';
  if (r.status === 'CANCEL_REQUESTED') return 'now'; // pedido de cancelación pendiente: todavía hay que resolverlo
  if (r.status === 'DELIVERED' || r.status === 'COMPLETED') return r.payment_status === 'PAID' ? 'done' : 'unpaid';
  return 'now';
}
function stateOf(r: Row): { icon: string; label: string } {
  switch (r.status) {
    case 'DRAFT': return { icon: '✏️', label: 'Sin mandar' };
    case 'PREPARING': return { icon: '🍳', label: 'Preparando' };
    case 'READY': return { icon: '🍽️', label: 'Listo, falta llevar' };
    case 'DELIVERED': case 'COMPLETED': return { icon: '✅', label: 'Entregado' };
    case 'CANCEL_REQUESTED': return { icon: '⏳', label: 'Pidieron cancelar' };
    case 'CANCELLED': return { icon: '✖', label: 'Cancelado' };
    case 'REJECTED_STOCK': return { icon: '⚠', label: 'Sin stock' };
    default: return { icon: '🕒', label: 'En cola' };
  }
}
const minutesSince = (now: number, s: string | null) => (s ? Math.max(0, Math.floor((now - parseServerDate(s).getTime()) / 60000)) : 0);

interface Group {
  key: string; sessionId: number | null; title: string; orders: Row[]; total: number;
  names: string; waiter: string | null; since: number; urgency: 0 | 1 | 2; wait: string | null; paid: boolean; voided: boolean;
}

// «📋 Pedidos» (2026-12-17, pedido del dueño: "como administrador no me es
// fácil encontrar y ver los pedidos"). Todo lo de HOY de la sucursal, de
// mesas y de mostrador. Rediseño del mismo día (revisión ux-ui): una tarjeta
// por mesa (antes una por pedido: la misma mesa con varios montos), 3
// pestañas, filtros plegados, lo más viejo arriba con color por demora y el
// detalle sólo para mirar (corregir va plegado).
@Component({
  selector: 'app-orders-today',
  imports: [FormsModule, ScreenHelp, PesosPipe, SessionOrderDetail],
  template: `
    <div class="wrap">
    <div class="page-head"><h1>📋 Pedidos de hoy</h1><app-screen-help id="admin-pedidos" /></div>

    @if (branches().length > 1) {
      <label class="branch">Sucursal
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </label>
    }

    <div class="tabs" role="tablist" aria-label="Qué pedidos ver">
      @for (t of tabs; track t.key) {
        <button role="tab" [attr.aria-selected]="tab() === t.key" [class.on]="tab() === t.key" (click)="pickTab(t.key)">
          {{ t.label }} <span class="count">{{ counts()[t.key] }}</span>
        </button>
      }
    </div>

    <div class="filter-bar">
      <button class="filter-toggle" [class.active]="filterActive()" [attr.aria-expanded]="filtersOpen()" (click)="filtersOpen.set(!filtersOpen())">
        🔎 Ver: <strong>{{ filterLabel() }}</strong> {{ filtersOpen() ? '▲' : '▼' }}
      </button>
      @if (filterActive()) { <button class="link" (click)="clearFilters()">Ver todo</button> }
    </div>
    @if (filtersOpen()) {
      <div class="filters" role="group" aria-label="Qué mostrar">
        <button [class.on]="kind() === 'all'" [attr.aria-pressed]="kind() === 'all'" (click)="kind.set('all')">Todo</button>
        <button [class.on]="kind() === 'tables'" [attr.aria-pressed]="kind() === 'tables'" (click)="kind.set('tables')">Sólo mesas</button>
        <button [class.on]="kind() === 'counter'" [attr.aria-pressed]="kind() === 'counter'" (click)="kind.set('counter')">Sólo mostrador</button>
        <select [ngModel]="waiter()" (ngModelChange)="waiter.set($event)" aria-label="Ver un mozo">
          <option [ngValue]="null">Todos los mozos</option>
          @for (s of staff(); track s.id) { <option [ngValue]="s.id">{{ s.name }}</option> }
        </select>
      </div>
    }

    @if (error()) { <p class="err" role="alert">{{ error() }} <button class="link" (click)="load()">Probar de nuevo</button></p> }

    <p class="hint">{{ hintText() }}</p>

    <div>
    @for (g of shown(); track g.key) {
      <div class="ocard" [class.open]="open() === g.key" [class.warn]="g.urgency === 1" [class.late]="g.urgency === 2">
        <button class="card-head" (click)="open.set(open() === g.key ? null : g.key)" [attr.aria-expanded]="open() === g.key">
          <span class="l1"><strong class="where">{{ g.title }}</strong>
            @if (g.orders.length > 1) { <span class="muted"> · {{ g.orders.length }} pedidos</span> }
            <strong class="amount" [class.void]="g.voided">{{ g.total | pesos }}</strong></span>
          <span class="l2 muted">{{ g.names }}@if (g.waiter) { · mozo {{ g.waiter }} } · {{ agoLabel(g.since) }}</span>
          <span class="l3">
            @for (st of statesOf(g); track st.label) {
              <span class="chip">{{ st.icon }} {{ st.label }}@if (st.n > 1) { <strong> ×{{ st.n }}</strong> }</span>
            }
            @if (g.wait) { <span class="chip wait">⏱ {{ g.wait }}</span> }
            @if (g.paid && tab() !== 'done') { <span class="chip ok">✓ Cobrado</span> }
          </span>
          <span class="l4 muted">{{ itemsLabel(g) }}</span>
          <span class="more" aria-hidden="true">{{ open() === g.key ? 'Cerrar ▲' : 'Ver detalle ▼' }}</span>
        </button>
        @if (open() === g.key) {
          <div class="detail">
            @if (g.sessionId) {
              <app-session-order-detail [sessionId]="g.sessionId" [readOnly]="true" (changed)="load()" />
            } @else {
              @for (o of g.orders; track o.id) {
                <ul>@for (it of o.items; track $index) { <li>{{ it.qty }}× {{ it.name }}</li> }</ul>
              }
              <p class="muted">Pedido de mostrador: se cobra y se entrega desde <strong>Mostrador</strong>.</p>
            }
          </div>
        }
      </div>
    } @empty {
      <p class="empty">{{ loading() ? 'Cargando…' : emptyText() }}</p>
    }
    </div>
    </div>
  `,
  styles: [`
    .wrap { max-width: 860px; }
    .branch { display: block; margin-bottom: 10px; }
    .branch select { max-width: 280px; }
    .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 10px; }
    .tabs button { min-height: 52px; padding: 0 6px; border-radius: var(--radius-pill); font-size: 1.1rem; font-weight: 600; }
    .tabs button.on { background: var(--primary); color: var(--primary-contrast); border-color: var(--primary); }
    .count { display: inline-block; min-width: 1.6em; padding: 0 6px; margin-left: 2px; border-radius: 999px; background: rgba(0,0,0,.18); font-weight: 700; }
    .filter-bar { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
    .filter-toggle { min-height: 44px; font-size: 1rem; border-radius: var(--radius-pill); padding: 0 14px; }
    .filter-toggle.active { border-color: var(--primary); }
    .filters { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 10px; }
    .filters button { min-height: 44px; padding: 0 14px; border-radius: var(--radius-pill); font-size: 1rem; }
    .filters button.on { background: var(--surface-2); border-color: var(--primary); font-weight: 700; }
    .filters select { min-height: 44px; font-size: 1rem; max-width: 260px; }
    .hint { margin: 4px 0 10px; color: var(--muted); font-size: 1rem; }
    .ocard { border: 1px solid var(--border); border-left: 6px solid var(--border); border-radius: var(--radius-sm); margin-bottom: 10px; background: var(--surface); }
    .ocard.warn { border-left-color: var(--warning, #d9a400); }
    .ocard.late { border-left-color: var(--danger); }
    .card-head { width: 100%; text-align: left; display: flex; flex-direction: column; gap: 4px; padding: 12px; background: none; border: 0; font-size: 1.05rem; }
    .l1 { display: flex; align-items: baseline; gap: 4px; flex-wrap: wrap; }
    .where { font-size: 1.3rem; }
    .amount { margin-left: auto; font-size: 1.25rem; }
    .amount.void { text-decoration: line-through; color: var(--muted); }
    .l3 { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { display: inline-block; padding: 2px 10px; border-radius: 999px; background: var(--surface-2); font-size: .98rem; }
    .chip.wait { font-weight: 700; }
    .ocard.warn .chip.wait { color: var(--warning, #d9a400); }
    .ocard.late .chip.wait { color: var(--danger); }
    .chip.ok { color: var(--success); font-weight: 700; }
    .more { color: var(--primary); font-size: .98rem; }
    .detail { padding: 0 12px 12px; }
    .empty { font-size: 1.15rem; padding: 24px 0; }
  `],
})
export class OrdersToday implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly cu = inject(CurrentUserService);
  private readonly live = inject(LiveEvents);
  readonly tabs = TABS;

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly rows = signal<Row[]>([]);
  readonly staff = signal<Staff[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly tab = signal<Tab>('now');
  readonly kind = signal<'all' | 'tables' | 'counter'>('all');
  readonly waiter = signal<number | null>(null);
  readonly filtersOpen = signal(false);
  readonly open = signal<string | null>(null);
  readonly now = signal(Date.now());
  private tabChosen = false;

  readonly filtered = computed(() => {
    const k = this.kind();
    const w = this.waiter();
    return this.rows().filter((r) => {
      if (k === 'tables' && !r.session_id) return false;
      if (k === 'counter' && r.session_id) return false;
      if (w != null && r.waiter_user_id !== w) return false;
      return true;
    });
  });
  // Una tarjeta por mesa (o por pedido de mostrador) dentro de cada pestaña.
  readonly groupsByTab = computed(() => {
    const now = this.now();
    const out: Record<Tab, Group[]> = { now: [], unpaid: [], done: [] };
    const maps: Record<Tab, Map<string, Row[]>> = { now: new Map(), unpaid: new Map(), done: new Map() };
    for (const r of this.filtered()) {
      const key = r.session_id ? `s${r.session_id}` : `o${r.id}`;
      const m = maps[tabOf(r)];
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(r);
    }
    for (const t of ['now', 'unpaid', 'done'] as Tab[]) {
      for (const [key, orders] of maps[t]) {
        orders.sort((a, b) => a.id - b.id);
        const first = orders[0];
        const since = Math.max(...orders.map((o) => minutesSince(now, o.ordered_at || o.created_at)));
        let urgency: 0 | 1 | 2 = 0;
        let wait: string | null = null;
        if (t === 'now') {
          // Sin fecha no se inventa una espera («listo hace un momento» engañoso).
          const ready = orders.filter((o) => o.status === 'READY' && (o.ready_at || o.ordered_at)).map((o) => minutesSince(now, o.ready_at || o.ordered_at));
          const cooking = orders.filter((o) => !['DRAFT', 'READY'].includes(o.status)).map((o) => minutesSince(now, o.ordered_at || o.created_at));
          if (ready.length) {
            const m = Math.max(...ready);
            urgency = m >= 7 ? 2 : m >= 3 ? 1 : 0;
            wait = `listo hace ${m < 1 ? 'un momento' : m + ' min'}`;
          } else if (cooking.length) {
            const m = Math.max(...cooking);
            urgency = m >= 20 ? 2 : m >= 10 ? 1 : 0;
            if (urgency) wait = `esperando hace ${m} min`;
          }
        }
        const names = first.session_id ? [...new Set(orders.map((o) => o.guest_name || 'Cargado por el personal'))].join(', ') : 'En el mostrador';
        // Lo cancelado no suma; si todo está cancelado, se muestra tachado.
        const live = orders.filter((o) => !['CANCELLED', 'REJECTED_STOCK'].includes(o.status));
        const voided = live.length === 0;
        out[t].push({
          key, sessionId: first.session_id, orders, names, since, urgency, wait, voided,
          title: first.table_code ? `Mesa ${first.table_code}` : `Mostrador #${(first.public_id || String(first.id)).slice(-5)}`,
          total: (voided ? orders : live).reduce((s, o) => s + Number(o.total || 0), 0),
          waiter: first.waiter_name, paid: orders.every((o) => o.payment_status === 'PAID'),
        });
      }
      // En marcha y por cobrar: lo que más espera arriba. Terminados: lo último arriba.
      out[t].sort((a, b) => (t === 'done' ? a.since - b.since : (b.urgency - a.urgency) || (b.since - a.since)));
      // La misma mesa con dos cuentas en el día (p. ej. una colgada que se cerró).
      const seen = new Map<string, number>();
      for (const g of [...out[t]].sort((a, b) => b.since - a.since)) {
        const n = (seen.get(g.title) ?? 0) + 1;
        seen.set(g.title, n);
        if (n > 1) g.title = `${g.title} (otra cuenta)`;
      }
    }
    return out;
  });
  readonly counts = computed(() => {
    const g = this.groupsByTab();
    return { now: g.now.length, unpaid: g.unpaid.length, done: g.done.length };
  });
  readonly shown = computed(() => this.groupsByTab()[this.tab()]);
  readonly filterActive = computed(() => this.kind() !== 'all' || this.waiter() != null);
  filterLabel() {
    const parts: string[] = [];
    if (this.kind() === 'tables') parts.push('Sólo mesas');
    if (this.kind() === 'counter') parts.push('Sólo mostrador');
    const w = this.waiter();
    if (w != null) parts.push(this.staff().find((s) => s.id === w)?.name ?? 'Un mozo');
    return parts.length ? parts.join(' · ') : 'Todo';
  }
  clearFilters() { this.kind.set('all'); this.waiter.set(null); }
  hintText() {
    return {
      now: 'Lo que se está pidiendo, preparando o está listo para llevar. Lo que más espera, arriba.',
      unpaid: 'Ya lo entregaron y todavía no lo cobraron. El monto es lo que suman los pedidos: si pagaron una parte, al abrir la mesa ves cuánto falta.',
      done: 'Entregado y cobrado, o cancelado.',
    }[this.tab()];
  }
  emptyText() {
    return { now: '✅ No hay nada en marcha ahora.', unpaid: '✅ No falta cobrar nada entregado.', done: 'Todavía no terminó ningún pedido hoy.' }[this.tab()];
  }
  pickTab(t: Tab) { this.tabChosen = true; this.tab.set(t); this.open.set(null); }

  private poll: ReturnType<typeof setInterval> | null = null;
  private readonly reloadSoon = debounced(() => this.load());
  // Sólo eventos de pedidos/cocina/mesas recargan la lista.
  private readonly offLive = this.live.on((e) => { if (/^(order|ticket|session|payment)/.test(e.event)) this.reloadSoon(); });

  ngOnInit() {
    this.api.get<{ data: Branch[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.cu); if (id) this.pickBranch(id); else this.loading.set(false); },
      error: () => { this.loading.set(false); this.error.set('No se pudieron cargar las sucursales.'); },
    });
    this.api.get<{ data: Staff[] }>('/api/tables/staff').subscribe({ next: (r) => this.staff.set(r.data), error: () => {} });
    this.poll = setInterval(() => { this.now.set(Date.now()); this.load(); }, 30000);
  }
  ngOnDestroy() { if (this.poll) clearInterval(this.poll); this.offLive(); }

  pickBranch(id: number) { this.branchId.set(id); rememberBranch(this.cu, id); this.open.set(null); this.load(); }
  load() {
    const b = this.branchId();
    if (!b) return;
    this.api.get<{ data: Row[] }>(`/api/orders/today?branchId=${b}`).subscribe({
      next: (r) => {
        if (this.branchId() !== b) return;
        this.now.set(Date.now());
        this.rows.set(r.data ?? []);
        this.loading.set(false);
        this.error.set('');
        // La primera vez abre donde hay algo: en marcha, si no, por cobrar.
        if (!this.tabChosen) {
          const c = this.counts();
          this.tab.set(c.now ? 'now' : c.unpaid ? 'unpaid' : 'now');
          this.tabChosen = true; // una sola vez: después no se mueve sola
        }
      },
      error: () => { this.loading.set(false); this.error.set('No se pudieron cargar los pedidos.'); },
    });
  }
  // Los estados de la mesa sin repetir: «🍳 Preparando ×2».
  statesOf(g: Group) {
    const m = new Map<string, { icon: string; label: string; n: number }>();
    for (const o of g.orders) { const st = stateOf(o); const cur = m.get(st.label); if (cur) cur.n += 1; else m.set(st.label, { ...st, n: 1 }); }
    return [...m.values()];
  }
  agoLabel(m: number) { return m < 1 ? 'recién' : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim(); }
  itemsLabel(g: Group) {
    const p = g.orders.flatMap((o) => o.items.map((i) => `${i.qty}× ${i.name}`));
    return p.length > 4 ? `${p.slice(0, 4).join(', ')} +${p.length - 4} más` : p.join(', ');
  }
}
