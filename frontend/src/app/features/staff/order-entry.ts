import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { LiveEvents, debounced } from '../../core/live-events';
import { CounterCharge } from './counter-charge';
import { ScreenHelp } from '../../core/help/screen-help';
import { defaultBranchId, rememberBranch } from '../../core/branch-default';
import { EsPipe } from '../../core/labels';

interface Branch { id: number; name: string; }
interface Pending { id: number; public_id: string; status: string; total: string; currency: string; created_at: string; }
interface MenuProduct { code: string; name: string; price: string; currency: string; available: boolean; }

// Carga de pedidos de mostrador para el staff (channel COUNTER) y su cobro:
// al enviar a cocina aparece "Cobrar" (efectivo o Mercado Pago). Los que
// quedan sin cobrar se listan en "Por cobrar" (en vivo) para retomarlos.
@Component({
  selector: 'app-order-entry',
  imports: [EsPipe, ScreenHelp, FormsModule, CounterCharge],
  template: `
    <div class="page-head"><h1>Mostrador</h1><app-screen-help id="staff-mostrador" /></div>
    @if (error()) { <p style="color:var(--danger)">{{ error() }}</p> }

    <div class="bar">
      @if (branches().length > 1) {
        <select [ngModel]="branchId()" (ngModelChange)="pickBranch($event)">
          @for (b of branches(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
        </select>
      }
      @if (!order()) { <button class="primary" (click)="startOrder()">Nuevo pedido</button> }
    </div>

    @if (canCharge() && pending().length) {
      <div class="card pending">
        <h3>Por cobrar ({{ pending().length }})</h3>
        @for (p of pending(); track p.id) {
          <button type="button" class="pend" [class.sel]="order()?.id === p.id" (click)="openOrder(p.id)">
            <span>#{{ p.public_id.slice(-5) }} · {{ ago(p.created_at) }}</span>
            <strong>{{ p.currency }} {{ p.total }}</strong>
          </button>
        }
      </div>
    }

    @if (order(); as o) {
      <div class="cols">
        <div class="card">
          <h3>Menú</h3>
          @for (p of products(); track p.code) {
            <div class="mi">
              <span>{{ p.name }} <span class="muted">{{ p.currency }} {{ p.price }}</span></span>
              <button (click)="add(p.code)" [disabled]="!p.available || busy()">Agregar</button>
            </div>
          } @empty { <p class="muted">Sin productos en esta sucursal.</p> }
        </div>
        <div class="card">
          <h3>Pedido #{{ o.public_id.slice(-5) }} — {{ o.status | es:'order' }}</h3>
          <ul>
            @for (it of o.items; track it.id) {
              <li>{{ it.qty }}× {{ it.name_snapshot }} — {{ o.currency }} {{ it.line_total }}
                @if (o.status === 'DRAFT') { <button class="x" (click)="remove(it.id)">x</button> }
              </li>
            } @empty { <li class="muted">Vacío.</li> }
          </ul>
          @if (+o.discount_total > 0) {
            <p class="muted">Subtotal: {{ o.currency }} {{ o.subtotal }} · Descuento: -{{ o.currency }} {{ o.discount_total }}</p>
          }
          <p><strong>Total: {{ o.currency }} {{ o.total }}</strong></p>
          @if (o.payment_status === 'UNPAID') {
            <div class="row">
              <input placeholder="código de promo" [(ngModel)]="promoCode" style="max-width:140px" />
              <button (click)="applyPromo()" [disabled]="!promoCode.trim() || busy()">Aplicar</button>
            </div>
          }
          @if (assignedDevice(); as dc) {
            <p>Dispositivo entregado: <strong>{{ dc }}</strong> <button class="link" (click)="releaseDevice()">liberar</button></p>
          } @else {
            <div class="row">
              <input placeholder="código de buzzer" [(ngModel)]="deviceCode" style="max-width:120px" />
              <button (click)="assignDevice()" [disabled]="!deviceCode.trim() || busy()">Entregar dispositivo</button>
            </div>
          }
          @if (o.status === 'DRAFT') {
            <button class="primary" [disabled]="!o.items.length || busy()" (click)="submit()">Confirmar y enviar a cocina</button>
          } @else {
            @if (o.payment_status === 'PAID') {
              <p class="paid">✓ Cobrado</p>
            } @else if (o.status === 'CANCELLED') {
              <p class="muted">Pedido cancelado: no se cobra.</p>
            } @else if (canCharge()) {
              <app-counter-charge [orderId]="o.id" [branchId]="o.branch_id" [total]="o.total" [currency]="o.currency" (paid)="onPaid()" />
            }
            <button class="next" [class.primary]="o.payment_status === 'PAID' || !canCharge()" (click)="order.set(null)">Nuevo pedido</button>
          }
        </div>
      </div>
    }
  `,
  styles: [`
    .bar { display: flex; gap: 8px; margin-bottom: 12px; }
    .bar select { width: auto; }
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 720px) { .cols { grid-template-columns: 1fr; } }
    .mi { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--border); }
    ul { padding-left: 16px; }
    .x { border: none; background: none; color: var(--danger); }
    .row { display:flex; gap:8px; margin: 10px 0; align-items:center; }
    .pending h3 { margin: 0 0 6px; }
    .pend { display: flex; justify-content: space-between; width: 100%; min-height: 48px; margin: 4px 0; text-align: left; }
    .pend.sel { outline: 2px solid var(--primary); }
    .paid { color: var(--success, #2e7d32); font-size: 1.2rem; font-weight: 700; margin: 10px 0; }
    .next { min-height: 48px; margin-top: 8px; width: 100%; }
    button.link { border:none; background:none; color:var(--primary); text-decoration:underline; padding:0; }
  `],
})
export class OrderEntry implements OnInit, OnDestroy {
  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);
  private readonly live = inject(LiveEvents);
  private off?: () => void;
  private poll?: ReturnType<typeof setInterval>;
  readonly pending = signal<Pending[]>([]);
  canCharge() { return this.currentUser.hasPermission('payments:charge'); }

  readonly branches = signal<Branch[]>([]);
  readonly branchId = signal<number | null>(null);
  readonly products = signal<MenuProduct[]>([]);
  readonly order = signal<any>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  private tenantSlug = '';
  promoCode = '';
  deviceCode = '';
  readonly assignedDevice = signal<string | null>(null);

  ngOnInit() {
    // "Por cobrar" se actualiza en vivo (otro puesto cobró, MP aprobó, se canceló).
    const refresh = debounced(() => { this.loadPending(); this.refreshOpen(); }, 400);
    this.off = this.live.on((e) => {
      if (['order_confirmed', 'order_cancelled', 'payment_status', 'payment_approved', 'order_updated'].includes(e.event)) refresh();
    });
    this.poll = setInterval(() => this.loadPending(), 30000);
    this.api.get<{ tenantSlug: string | null }>('/api/platform/users/me').subscribe((me) => {
      this.tenantSlug = me.tenantSlug ?? '';
      this.loadMenu();
    });
    this.api.get<{ data: (Branch & { code: string })[] }>('/api/platform/branches').subscribe({
      next: (r) => { this.branches.set(r.data); const id = defaultBranchId(r.data, this.currentUser); if (id) this.pickBranch(id); },
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudieron cargar las sucursales.'),
    });
  }

  ngOnDestroy() { this.off?.(); clearInterval(this.poll); }

  private branchCode = '';
  pickBranch(id: number) {
    rememberBranch(this.currentUser, id);
    this.branchId.set(id);
    const b = this.branches().find((x) => x.id === id) as any;
    this.branchCode = b?.code ?? '';
    this.loadMenu();
    this.loadPending();
  }

  /** Pedidos de mostrador de la sucursal ya enviados a cocina y sin cobrar. */
  loadPending() {
    const id = this.branchId();
    if (!id || !this.canCharge()) { this.pending.set([]); return; }
    this.api.get<{ data: (Pending & { channel: string; payment_status: string })[] }>(`/api/orders?branchId=${id}`).subscribe({
      next: (r) => this.pending.set(r.data.filter((o) => o.channel === 'COUNTER' && o.payment_status !== 'PAID'
        && !['DRAFT', 'CANCELLED', 'SUBMITTED', 'VALIDATING_STOCK', 'REJECTED_STOCK'].includes(o.status) && +o.total > 0)),
      error: () => {},
    });
  }
  openOrder(id: number) {
    this.error.set('');
    this.assignedDevice.set(null);
    this.api.get<any>(`/api/orders/${id}`).subscribe({
      next: (o) => this.order.set(o),
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo abrir ese pedido.'),
    });
  }
  private refreshOpen() {
    const o = this.order();
    if (o && o.status !== 'DRAFT') this.reload();
  }
  onPaid() { this.reload(); this.loadPending(); }
  ago(iso: string) {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 1 ? 'recién' : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h`;
  }

  private loadMenu() {
    if (!this.tenantSlug || !this.branchCode) { this.products.set([]); return; }
    this.api.get<any>(`/api/public/menu/${this.tenantSlug}/${this.branchCode}`).subscribe({
      next: (m) => this.products.set((m.menus ?? []).flatMap((mm: any) => mm.categories).flatMap((c: any) => c.products)),
      error: () => this.products.set([]),
    });
  }

  startOrder() {
    this.assignedDevice.set(null);
    this.api.post<any>('/api/orders', { branchId: this.branchId(), channel: 'COUNTER' }).subscribe({
      next: (o) => this.order.set(o),
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo crear el pedido.'),
    });
  }
  add(productCode: string) {
    this.busy.set(true);
    this.api.post<any>(`/api/orders/${this.order().id}/items`, { productCode, qty: 1 }).subscribe({
      next: (o) => { this.order.set(o); this.busy.set(false); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo agregar.'); this.busy.set(false); },
    });
  }
  remove(itemId: number) {
    this.api.delete(`/api/orders/${this.order().id}/items/${itemId}`).subscribe({ next: () => this.reload(), error: () => {} });
  }
  private reload() {
    this.api.get<any>(`/api/orders/${this.order().id}`).subscribe((o) => this.order.set(o));
  }
  applyPromo() {
    this.error.set('');
    this.api.post<any>(`/api/orders/${this.order().id}/promotions/${encodeURIComponent(this.promoCode.trim())}/apply`, {}).subscribe({
      next: (o) => { this.order.set(o); this.promoCode = ''; },
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo aplicar ese código.'),
    });
  }
  assignDevice() {
    this.error.set('');
    this.api.post<{ deviceCode: string }>(`/api/orders/${this.order().id}/device`, { deviceCode: this.deviceCode.trim() }).subscribe({
      next: (r) => { this.assignedDevice.set(r.deviceCode); this.deviceCode = ''; },
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo entregar ese dispositivo.'),
    });
  }
  releaseDevice() {
    this.error.set('');
    this.api.delete(`/api/orders/${this.order().id}/device`).subscribe({
      next: () => this.assignedDevice.set(null),
      error: (e) => this.error.set(e?.error?.error ?? 'No se pudo liberar el dispositivo.'),
    });
  }
  submit() {
    this.busy.set(true);
    this.api.post<any>(`/api/orders/${this.order().id}/submit`, {}).subscribe({
      next: (o) => { this.order.set(o); this.busy.set(false); this.loadPending(); },
      error: (e) => { this.error.set(e?.error?.error ?? 'No se pudo confirmar.'); this.busy.set(false); },
    });
  }
}
