import { Component, EventEmitter, Input, OnInit, Output, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Api } from '../../core/api';
import { PesosPipe } from '../../core/labels';

interface Variant { code: string; name: string; price: string; }
interface MenuProduct { code: string; name: string; price: string; currency: string; available: boolean; variants: Variant[]; }
interface MenuCat { code: string; name: string; products: MenuProduct[]; }
interface Line { key: string; productCode: string; variantCode: string | null; name: string; variantName: string | null; price: string; currency: string; available: boolean; }
interface OrderItem { id: number; qty: number; name_snapshot: string; variant_snapshot: string | null; line_total: string; }
interface Order { id: number; status: string; currency: string; total: string; items: OrderItem[]; }

// El mozo carga el pedido de una mesa (para quien no usa el celular).
// Pensado para usar parado, con una mano: buscador, +/− grandes, total y
// "Enviar a cocina" siempre a la vista. Cada toque se guarda en el servidor
// como borrador: si se cierra sin enviar, queda "Sin confirmar" en la mesa
// y se puede seguir después ("Seguir cargando") o enviar con el botón de
// la mesa. Los pedidos del mozo quedan a nombre de la mesa (sin persona).
@Component({
  selector: 'app-table-order-composer',
  imports: [FormsModule, PesosPipe],
  template: `
    <div class="backdrop" (click)="close.emit()"></div>
    <section class="sheet" role="dialog" aria-modal="true" [attr.aria-label]="'Pedido para Mesa ' + tableCode">
      <header>
        <h3>Pedido · Mesa {{ tableCode }}</h3>
        <button type="button" class="x" (click)="close.emit()" aria-label="Cerrar">✕</button>
      </header>
      <input type="search" class="search" placeholder="Buscar producto…" [(ngModel)]="q" aria-label="Buscar producto" />
      @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
      <div class="list">
        @if (loading()) { <p class="muted">Cargando menú…</p> }
        @for (c of filtered(); track c.code) {
          <h4>{{ c.name }}</h4>
          @for (l of c.lines; track l.key) {
            <div class="row" [class.off]="!l.available">
              <div class="info">
                <span>{{ l.name }}@if (l.variantName) { <span class="muted"> · {{ l.variantName }}</span> }</span>
                <span class="muted small">{{ l.available ? (l.price | pesos) : 'No disponible' }}</span>
              </div>
              @if (qtyOf(l); as n) {
                <div class="qty" role="group" [attr.aria-label]="'Cantidad de ' + l.name">
                  <button type="button" [class.trash]="n === 1" [disabled]="busy()" (click)="change(l, n - 1)" [attr.aria-label]="n === 1 ? 'Quitar ' + l.name : 'Uno menos de ' + l.name">{{ n === 1 ? '🗑' : '−' }}</button>
                  <span class="qty-n" aria-live="polite">{{ n }}</span>
                  <button type="button" [disabled]="busy() || n >= 99" (click)="change(l, n + 1)" [attr.aria-label]="'Uno más de ' + l.name">+</button>
                </div>
              } @else {
                <button type="button" class="add" [disabled]="busy() || !l.available" (click)="change(l, 1)">+ Agregar</button>
              }
            </div>
          }
        } @empty { @if (!loading()) { <p class="muted">No hay productos{{ q ? ' con "' + q + '"' : '' }}.</p> } }
      </div>
      <footer>
        <span><strong>{{ count() }}</strong> producto(s)@if (order(); as o) { · <strong>{{ o.total | pesos }}</strong> }</span>
        <button type="button" class="primary send" [disabled]="busy() || !count()" (click)="send()">{{ sending() ? 'Enviando…' : 'Enviar a cocina' }}</button>
      </footer>
    </section>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 1000; }
    .sheet {
      position: fixed; z-index: 1001; left: 50%; bottom: 0; transform: translateX(-50%);
      width: min(560px, 100vw); height: min(92dvh, 760px); display: flex; flex-direction: column;
      background: var(--surface); border-radius: 16px 16px 0 0; box-shadow: 0 -8px 30px rgba(0,0,0,.25);
    }
    header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 4px; }
    h3 { margin: 0; }
    .x { width: 44px; height: 44px; padding: 0; border-radius: 50%; font-size: 1.1rem; color: var(--text); }
    .search { margin: 6px 16px; width: auto; }
    .list { flex: 1; overflow: auto; padding: 0 16px 8px; }
    h4 { margin: 14px 0 4px; font-size: .9rem; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
    .row { display: flex; align-items: center; gap: 10px; min-height: 56px; border-bottom: 1px solid var(--border); }
    .row.off { opacity: .55; }
    .info { flex: 1; display: flex; flex-direction: column; min-width: 0; font-size: 1rem; }
    .small { font-size: .88rem; }
    .add { min-height: 44px; padding: 0 14px; font-weight: 600; }
    footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid var(--border); }
    .send { min-height: 52px; padding: 0 20px; font-size: 1.05rem; white-space: nowrap; flex-shrink: 0; }
    .err { color: var(--danger); margin: 4px 16px; }
  `],
})
export class TableOrderComposer implements OnInit {
  @Input({ required: true }) sessionId!: number;
  @Input({ required: true }) branchId!: number;
  @Input() tableCode = '';
  /** Borrador del mozo a retomar ("Seguir cargando"); null = se crea al primer producto. */
  @Input() draftId: number | null = null;
  @Output() sent = new EventEmitter<void>();
  @Output() close = new EventEmitter<void>();

  private readonly api = inject(Api);

  readonly cats = signal<{ code: string; name: string; lines: Line[] }[]>([]);
  readonly order = signal<Order | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly sending = signal(false);
  readonly error = signal('');
  q = '';

  readonly count = computed(() => (this.order()?.items ?? []).reduce((a, i) => a + i.qty, 0));

  filtered() {
    const q = this.q.trim().toLowerCase();
    if (!q) return this.cats();
    return this.cats()
      .map((c) => ({ ...c, lines: c.lines.filter((l) => `${l.name} ${l.variantName ?? ''}`.toLowerCase().includes(q)) }))
      .filter((c) => c.lines.length);
  }

  async ngOnInit() {
    try {
      const [me, branches] = await Promise.all([
        firstValueFrom(this.api.get<{ tenantSlug: string | null }>('/api/platform/users/me')),
        firstValueFrom(this.api.get<{ data: { id: number; code: string }[] }>('/api/platform/branches')),
      ]);
      const code = branches.data.find((b) => b.id === this.branchId)?.code;
      if (!me.tenantSlug || !code) throw new Error();
      const menu = await firstValueFrom(this.api.get<{ menus: { categories: MenuCat[] }[] }>(`/api/public/menu/${me.tenantSlug}/${code}`));
      this.cats.set((menu.menus ?? []).flatMap((m) => m.categories).map((c) => ({
        code: c.code, name: c.name,
        lines: c.products.flatMap((p): Line[] => p.variants?.length
          ? p.variants.map((v) => ({ key: `${p.code}|${v.code}`, productCode: p.code, variantCode: v.code, name: p.name, variantName: v.name, price: v.price, currency: p.currency, available: p.available }))
          : [{ key: p.code, productCode: p.code, variantCode: null, name: p.name, variantName: null, price: p.price, currency: p.currency, available: p.available }]),
      })).filter((c) => c.lines.length));
      if (this.draftId) this.order.set(await firstValueFrom(this.api.get<Order>(`/api/orders/${this.draftId}`)));
    } catch {
      this.error.set('No se pudo cargar el menú. Revisá la conexión y volvé a abrir.');
    } finally {
      this.loading.set(false);
    }
  }

  private itemOf(l: Line) {
    return this.order()?.items.find((i) => i.name_snapshot === l.name && (i.variant_snapshot ?? null) === l.variantName);
  }
  qtyOf(l: Line) { return this.itemOf(l)?.qty ?? 0; }

  async change(l: Line, n: number) {
    this.error.set('');
    this.busy.set(true);
    try {
      const it = this.itemOf(l);
      if (!this.order()) {
        const o = await firstValueFrom(this.api.post<Order>('/api/orders', { branchId: this.branchId, sessionId: this.sessionId, channel: 'TABLE' }));
        this.order.set(o);
      }
      const id = this.order()!.id;
      if (!it) {
        this.order.set(await firstValueFrom(this.api.post<Order>(`/api/orders/${id}/items`, { productCode: l.productCode, variantCode: l.variantCode, qty: n })));
      } else if (n <= 0) {
        await firstValueFrom(this.api.delete(`/api/orders/${id}/items/${it.id}`));
        this.order.set(await firstValueFrom(this.api.get<Order>(`/api/orders/${id}`)));
      } else {
        this.order.set(await firstValueFrom(this.api.patch<Order>(`/api/orders/${id}/items/${it.id}`, { qty: n })));
      }
    } catch (e: any) {
      this.error.set(e?.error?.error ?? 'No se pudo actualizar el pedido. Probá de nuevo.');
    } finally {
      this.busy.set(false);
    }
  }

  async send() {
    const o = this.order();
    if (!o) return;
    this.error.set('');
    this.busy.set(true);
    this.sending.set(true);
    try {
      await firstValueFrom(this.api.post(`/api/orders/${o.id}/submit`, {}));
      this.sent.emit();
    } catch (e: any) {
      // p. ej. "Justo se agotó X": el pedido sigue abierto para corregirlo acá mismo.
      this.error.set(e?.error?.error ?? 'No se pudo enviar. Probá de nuevo.');
      this.order.set(await firstValueFrom(this.api.get<Order>(`/api/orders/${o.id}`)).catch(() => o));
    } finally {
      this.busy.set(false);
      this.sending.set(false);
    }
  }
}
