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
  id: number; channel: string; status: string; payment_status: string; total: string; session_id: number | null;
  created_at: string; ordered_at: string | null; table_code: string | null; waiter_user_id: number | null;
  waiter_name: string | null; guest_name: string | null; items: { name: string; qty: number }[];
}
interface Staff { id: number; name: string; }
type Tab = 'draft' | 'kitchen' | 'ready' | 'delivered' | 'paid' | 'cancelled';
const TABS: { key: Tab; label: string }[] = [
  { key: 'draft', label: 'Sin mandar' },
  { key: 'kitchen', label: 'En cocina' },
  { key: 'ready', label: 'Listos' },
  { key: 'delivered', label: 'Entregados' },
  { key: 'paid', label: 'Pagados' },
  { key: 'cancelled', label: 'Cancelados' },
];
// Manda el estado de la operación: un pedido cobrado que sigue en cocina o
// está listo se ve ahí (con la marca «Cobrado»); «Pagados» es lo ya entregado
// y cobrado.
function tabOf(r: Row): Tab {
  if (['CANCELLED', 'REJECTED_STOCK', 'CANCEL_REQUESTED'].includes(r.status)) return 'cancelled';
  if (r.status === 'DRAFT') return 'draft';
  if (r.status === 'READY') return 'ready';
  if (r.status === 'DELIVERED' || r.status === 'COMPLETED') return r.payment_status === 'PAID' ? 'paid' : 'delivered';
  return 'kitchen';
}

// «📋 Pedidos» (2026-12-17, pedido del dueño: "como administrador no me es
// fácil encontrar y ver los pedidos"). Todo lo de HOY de la sucursal, de mesas
// y de mostrador, por estado; tocar una fila abre el detalle.
@Component({
  selector: 'app-orders-today',
  imports: [FormsModule, ScreenHelp, PesosPipe, SessionOrderDetail],
  template: `
    <div class="page-head"><h1>📋 Pedidos de hoy</h1><app-screen-help id="admin-pedidos" /></div>

    @if (branches().length > 1) {
      <label class="branch">Sucursal
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      </label>
    }

    <div class="tabs" role="tablist" aria-label="Estado del pedido">
      @for (t of tabs; track t.key) {
        <button role="tab" [attr.aria-selected]="tab() === t.key" [class.on]="tab() === t.key" (click)="tab.set(t.key); open.set(null)">
          {{ t.label }} <span class="count">{{ counts()[t.key] }}</span>
        </button>
      }
    </div>
    <div class="filters" role="group" aria-label="Qué mostrar">
      <button [class.on]="kind() === 'all'" (click)="kind.set('all')">Todo</button>
      <button [class.on]="kind() === 'tables'" (click)="kind.set('tables')">Mesas</button>
      <button [class.on]="kind() === 'counter'" (click)="kind.set('counter')">Mostrador</button>
      <select [ngModel]="waiter()" (ngModelChange)="waiter.set($event)" aria-label="Ver un mozo">
        <option [ngValue]="null">Todos los mozos</option>
        @for (s of staff(); track s.id) { <option [ngValue]="s.id">{{ s.name }}</option> }
      </select>
    </div>

    @if (error()) { <p class="err" role="alert">{{ error() }} <button class="link" (click)="load()">Probar de nuevo</button></p> }

    @for (r of shown(); track r.id) {
      <div class="row" [class.open]="open() === r.id">
        <button class="row-head" (click)="open.set(open() === r.id ? null : r.id)" [attr.aria-expanded]="open() === r.id">
          <span class="where"><strong>{{ r.table_code ? 'Mesa ' + r.table_code : 'Mostrador' }}</strong>
            @if (r.waiter_name) { <span class="muted"> · {{ r.waiter_name }}</span> }
            @if (r.guest_name) { <span class="muted"> · pidió {{ r.guest_name }}</span> }</span>
          <span class="right"><span class="muted">{{ ago(r) }}</span> <strong>{{ r.total | pesos }}</strong> {{ open() === r.id ? '▲' : '▼' }}</span>
          @if (r.payment_status === 'PAID' && tab() !== 'paid') { <span class="paid">✓ Cobrado</span> }
          @if (r.status === 'REJECTED_STOCK') { <span class="bad">Sin stock: el cliente tiene que cambiarlo</span> }
          <span class="what">{{ itemsLabel(r) }}</span>
        </button>
        @if (open() === r.id) {
          <div class="detail">
            @if (r.session_id) {
              <p class="muted small">Toda la mesa {{ r.table_code }}:</p>
              <app-session-order-detail [sessionId]="r.session_id" (changed)="load()" />
            } @else {
              <ul>@for (it of r.items; track $index) { <li>{{ it.qty }}× {{ it.name }}</li> }</ul>
              <p class="muted">Pedido de mostrador. Se cobra y se entrega desde Mostrador.</p>
            }
          </div>
        }
      </div>
    } @empty {
      <p class="empty">{{ loading() ? 'Cargando…' : emptyText() }}</p>
    }
  `,
  styles: [`
    .branch { display: block; margin-bottom: 10px; }
    .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .tabs button { min-height: 48px; padding: 0 14px; border-radius: var(--radius-pill); font-size: 1.05rem; white-space: nowrap; }
    .tabs button.on { background: var(--primary); color: var(--primary-contrast); border-color: var(--primary); }
    .count { display: inline-block; min-width: 1.6em; padding: 0 6px; margin-left: 4px; border-radius: 999px; background: rgba(0,0,0,.18); font-weight: 700; }
    .filters { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
    .filters button { min-height: 44px; padding: 0 14px; border-radius: var(--radius-pill); font-size: 1rem; }
    .filters button.on { background: var(--surface-2); border-color: var(--primary); font-weight: 700; }
    .filters select { min-height: 44px; font-size: 1rem; }
    .row { border: 1px solid var(--border); border-radius: var(--radius-sm); margin-bottom: 8px; background: var(--surface); }
    .row-head { width: 100%; text-align: left; display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; padding: 12px; background: none; border: 0; min-height: 56px; font-size: 1.05rem; }
    .where strong { font-size: 1.2rem; }
    .right { text-align: right; white-space: nowrap; display: flex; gap: 8px; align-items: baseline; }
    .what { grid-column: 1 / -1; color: var(--muted); }
    .detail { padding: 0 12px 12px; }
    .paid { grid-column: 1 / -1; color: var(--success); font-weight: 700; }
    .bad { grid-column: 1 / -1; color: var(--danger); font-weight: 700; }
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
  readonly tab = signal<Tab>('kitchen');
  readonly kind = signal<'all' | 'tables' | 'counter'>('all');
  readonly waiter = signal<number | null>(null);
  readonly open = signal<number | null>(null);
  readonly now = signal(Date.now());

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
  readonly counts = computed(() => {
    const c: Record<Tab, number> = { draft: 0, kitchen: 0, ready: 0, delivered: 0, paid: 0, cancelled: 0 };
    for (const r of this.filtered()) c[tabOf(r)] += 1;
    return c;
  });
  readonly shown = computed(() => this.filtered().filter((r) => tabOf(r) === this.tab()));
  emptyText() {
    return { draft: 'Nadie está armando un pedido ahora.', kitchen: '✅ No hay nada en cocina.', ready: '✅ Nada listo esperando.', delivered: 'Nada entregado sin cobrar.', paid: 'Todavía no se cobró nada entregado hoy.', cancelled: 'No hay pedidos cancelados ni sin stock hoy.' }[this.tab()];
  }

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

  pickBranch(id: number) { this.branchId.set(id); rememberBranch(this.cu, id); this.load(); }
  load() {
    const b = this.branchId();
    if (!b) return;
    this.api.get<{ data: Row[] }>(`/api/orders/today?branchId=${b}`).subscribe({
      next: (r) => { if (this.branchId() !== b) return; this.rows.set(r.data ?? []); this.loading.set(false); this.error.set(''); },
      error: () => { this.loading.set(false); this.error.set('No se pudieron cargar los pedidos.'); },
    });
  }
  ago(r: Row) {
    const m = Math.max(0, Math.floor((this.now() - parseServerDate(r.ordered_at || r.created_at).getTime()) / 60000));
    return m < 1 ? 'recién' : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h`;
  }
  itemsLabel(r: Row) {
    const p = r.items.map((i) => `${i.qty}× ${i.name}`);
    return p.length > 3 ? `${p.slice(0, 3).join(', ')} +${p.length - 3} más` : p.join(', ');
  }
}
