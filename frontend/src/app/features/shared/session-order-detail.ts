import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { CurrentUserService } from '../../core/current-user';
import { LiveEvents, debounced } from '../../core/live-events';
import { PesosPipe, pesos, FechaPipe } from '../../core/labels';

interface Participant { id: number; public_id: string; display_name: string; nickname: string | null; left_at: string | null; }
interface OrderItem { id: number; qty: number; name_snapshot: string; variant_snapshot: string | null; line_total: string; }
interface Product { code: string; name: string; base_price: string; currency: string; is_active: boolean; }
interface Order {
  id: number; public_id: string; participant_id: number | null; status: string;
  payment_status?: string; currency: string; total: string; items: OrderItem[];
}
interface Balance {
  currency: string; total: string; paid: string; remaining: string;
  byParticipant: { participantId: string; name: string; remaining: string }[];
}

const STATUS_BADGE: Record<string, string> = {
  DRAFT: 'badge', CONFIRMED: 'badge-info', QUEUED: 'badge-info', VALIDATING_STOCK: 'badge-info',
  PREPARING: 'badge-warning', READY: 'badge-success', DELIVERED: 'badge-success',
  COMPLETED: 'badge', CANCEL_REQUESTED: 'badge-warning', CANCELLED: 'badge-danger', REJECTED_STOCK: 'badge-danger',
};
const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Sin confirmar', CONFIRMED: 'Confirmado', QUEUED: 'En cola', VALIDATING_STOCK: 'Validando stock',
  PREPARING: 'Preparando', READY: 'Listo', DELIVERED: 'Entregado', COMPLETED: 'Cerrado',
  CANCEL_REQUESTED: 'Cancelando…', CANCELLED: 'Cancelado', REJECTED_STOCK: 'Sin stock',
};
const NOT_CANCELLABLE = new Set(['READY', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'CANCEL_REQUESTED']);
// Ventana en la que un pedido ya confirmado todavía se puede tocar (ver
// STAFF_AMENDABLE_STATUSES en orders.service.js — misma frontera).
const AMENDABLE = new Set(['CONFIRMED', 'QUEUED']);

// Detalle de una mesa/sesión para STAFF: qué pidió cada uno (con nombre
// real, no sólo el total de la mesa) y una forma de arreglar un error de
// carga (cancelar un pedido ya confirmado) sin depender de que el
// comensal pueda hacerlo — una vez que el pedido salió de "sin confirmar"
// el comensal ya no puede tocarlo (cocina ya lo tiene), así que ESTE es
// el único lugar donde alguien puede corregirlo. Usado desde /staff/mesas
// y /admin/mesas — antes ninguna de las dos mostraba esto (bug real de la
// aceptación: "no he podido ver el pedido" desde administración).
@Component({
  selector: 'app-session-order-detail',
  imports: [FormsModule, PesosPipe, FechaPipe],
  template: `
    @if (loading()) { <p class="muted small">Cargando…</p> }
    @if (error()) { <p class="err">{{ error() }}</p> }

    @if (!loading() && !error()) {
      @if (balance(); as bal) {
        @if (readOnly) {
          <!-- Pedidos del dueño (2026-12-17): lo que importa, grande. -->
          <div class="money">
            @if (+bal.remaining > 0) {
              <p class="money-main">Falta cobrar <strong>{{ bal.remaining | pesos }}</strong></p>
            } @else {
              <p class="money-main ok">✅ Todo pagado</p>
            }
            <p class="money-sub">Toda la mesa: {{ bal.total | pesos }} · Pagado {{ bal.paid | pesos }}</p>
          </div>
        } @else {
          <p class="muted small totals">
            Total {{ bal.total | pesos }} · Pagado {{ bal.paid | pesos }}
            · <strong>Falta {{ bal.remaining | pesos }}</strong>
          </p>
        }
      }

      @if (edit() && canSubmitAll() && hasDrafts()) {
        <button class="block submit-all-btn" [disabled]="submittingAll()" (click)="submitAll()">
          {{ submittingAll() ? 'Enviando…' : '📣 Cerrar pedidos pendientes y avisar a cocina' }}
        </button>
        @if (submitAllMsg()) { <p class="ok small">{{ submitAllMsg() }}</p> }
      }

      @if (edit() && canRemovePerson() && withoutOrders().length) {
        <p class="muted small">En la mesa, sin pedir todavía:
          @for (p of withoutOrders(); track p.id) {
            <span class="nowrap">{{ p.nickname || p.display_name }} <button type="button" class="link small-link" [disabled]="removingPerson()" (click)="removePerson(p.public_id, p.nickname || p.display_name)">quitar de la mesa</button></span>
          }
        </p>
      }
      @for (g of groups(); track g.participantId) {
        <div class="pgroup">
          <h4>{{ g.name }}
            @if (edit() && canRemovePerson() && personPublicId(g.participantId); as pub) {
              <button type="button" class="link small-link" [disabled]="removingPerson()" (click)="removePerson(pub, g.name)">quitar de la mesa</button>
            }
          </h4>
          @for (o of g.orders; track o.id) {
            <div class="ord">
              <div class="ord-head">
                <span class="badge" [class]="badgeClass(o.status)">{{ statusLabel(o.status) }}</span>
                <span class="ord-total">{{ o.total | pesos }}</span>
              </div>
              @for (d of deliveredFor(o.id); track d.id) {
                <p class="delivered small">✅ Entregado {{ d.delivered_at | fecha }}@if (d.delivered_by) { · {{ d.delivered_by }} }@if (d.station_name) { <span class="muted">({{ d.station_name }})</span> }</p>
              }
              <ul>
                @for (it of o.items; track it.id) {
                  <li>{{ it.qty }}× {{ it.name_snapshot }}{{ it.variant_snapshot ? ' (' + it.variant_snapshot + ')' : '' }}
                    <span class="line-right muted">
                      {{ it.line_total | pesos }}
                      @if (edit() && canAmend() && isAmendable(o.status)) {
                        <button class="link x" [disabled]="amending() === o.id" (click)="removeItem(o, it)">quitar</button>
                      }
                    </span>
                  </li>
                } @empty { <li class="muted">Sin ítems.</li> }
              </ul>
              @if (edit() && ((allowCompose && o.status === 'DRAFT' && o.participant_id == null) || (canCancel() && !notCancellable(o.status)))) {
                <!-- Acciones como botones de verdad, en su propia fila (antes eran
                     textos sueltos al lado del total y se encimaban en el celular). -->
                <div class="ord-actions">
                  @if (allowCompose && o.status === 'DRAFT' && o.participant_id == null) {
                    <button class="primary" (click)="continueDraft.emit(o.id)">✏️ Seguir cargando</button>
                  }
                  @if (canCancel() && !notCancellable(o.status)) {
                    <button class="danger" [disabled]="cancelling() === o.id" (click)="cancel(o)">
                      {{ cancelling() === o.id ? 'Cancelando…' : 'Cancelar pedido' }}
                    </button>
                  }
                </div>
              }
              @if (edit() && canAmend() && isAmendable(o.status)) {
                <div class="amend-row">
                  @if (addingTo() === o.id) {
                    <select [(ngModel)]="pickCode">
                      <option value="">Elegí un producto…</option>
                      @for (p of products(); track p.code) { <option [value]="p.code">{{ p.name }} — {{ p.base_price | pesos }}</option> }
                    </select>
                    <input type="number" min="1" [(ngModel)]="pickQty" style="width:56px" />
                    <button class="primary" [disabled]="!pickCode || amending() === o.id" (click)="addItem(o)">Agregar</button>
                    <button (click)="addingTo.set(null)">Cancelar</button>
                  } @else {
                    <button (click)="openAdd(o)">+ Agregar ítem</button>
                  }
                </div>
              }
              @if (amendMsg() && amendMsgFor() === o.id) { <p class="ok small">{{ amendMsg() }}</p> }
            </div>
          }
        </div>
      } @empty { <p class="muted small">Todavía no pidieron nada.</p> }

      @if (readOnly && canFixSomething()) {
        <!-- Para mirar; corregir (cancelar, quitar, agregar) va plegado. -->
        <button type="button" class="fix-toggle" [attr.aria-expanded]="editing()" (click)="editing.set(!editing())">
          {{ editing() ? 'Listo, dejar de corregir' : '✏️ Corregir algo de esta mesa' }}
        </button>
      }
    }
  `,
  styles: [`
    .small-link { font-size: .95rem; margin-left: 8px; min-height: 44px; padding: 0 8px; }
    .delivered { margin: 2px 0 4px; color: var(--success); }
    .nowrap { white-space: nowrap; margin-right: 8px; }
    .totals { margin: 0 0 var(--space-2); }
    .pgroup { margin-bottom: var(--space-3); }
    .pgroup h4 { margin: 0 0 6px; font-size: .95rem; }
    .ord { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 8px 10px; margin-bottom: 6px; background: var(--surface-2); }
    .ord-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ord-total { font-weight: 600; margin-left: auto; font-size: 1.05rem; }
    .ord-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
    .ord-actions button { flex: 1 1 140px; min-height: 44px; font-size: 1rem; }
    .amend-row button { min-height: 44px; font-size: 1rem; }
    ul { margin: 6px 0 0; padding: 0; list-style: none; font-size: 1rem; display: flex; flex-direction: column; gap: 3px; }
    ul li { display: flex; justify-content: space-between; gap: 8px; }
    .line-right { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
    .x { font-size: .9rem; color: var(--danger); }
    .amend-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
    .amend-row select { max-width: 220px; }
    .err { color: var(--danger); }
    .ok { color: var(--success); }
    .small { font-size: .9rem; }
    .submit-all-btn { margin-bottom: var(--space-3); }
    .money { background: var(--surface-2); border-radius: var(--radius-sm); padding: 10px 12px; margin: 0 0 var(--space-3); }
    .money-main { margin: 0; font-size: 1.3rem; }
    .money-main strong { font-size: 1.4rem; }
    .money-main.ok { color: var(--success); font-weight: 700; }
    .money-sub { margin: 4px 0 0; font-size: 1rem; color: var(--muted); }
    .fix-toggle { margin-top: var(--space-2); min-height: 44px; font-size: 1rem; }
  `],
})
export class SessionOrderDetail implements OnChanges, OnDestroy {
  @Input({ required: true }) sessionId!: number;
  /** Muestra "Seguir cargando" en los borradores del personal (Salón del mozo). */
  @Input() allowCompose = false;
  /** Sólo para mirar (Pedidos del dueño): las acciones van detrás de «✏️ Corregir». */
  @Input() readOnly = false;
  readonly editing = signal(false);
  edit() { return !this.readOnly || this.editing(); }
  canFixSomething() { return this.canCancel() || this.canAmend() || this.canRemovePerson() || this.canSubmitAll(); }
  @Output() changed = new EventEmitter<void>();
  @Output() continueDraft = new EventEmitter<number>();

  private readonly api = inject(Api);
  private readonly currentUser = inject(CurrentUserService);

  readonly loading = signal(true);
  readonly error = signal('');
  readonly participants = signal<Participant[]>([]);
  readonly orders = signal<Order[]>([]);
  readonly delivered = signal<{ id: number; order_id: number; delivered_at: string; delivered_by: string | null; station_name: string | null }[]>([]);
  deliveredFor(orderId: number) { return this.delivered().filter((d) => d.order_id === orderId); }
  readonly balance = signal<Balance | null>(null);
  readonly cancelling = signal<number | null>(null);
  readonly submittingAll = signal(false);
  readonly submitAllMsg = signal('');

  // "Quién puede modificar la orden [ya confirmada] y cargar la
  // modificación para que paguen la diferencia" (pedido en la
  // aceptación). El total de la mesa se recalcula solo al agregar/sacar
  // — el saldo nuevo ya lo cobra/devuelve el circuito de pagos existente
  // (Caja), no hace falta nada especial acá para la plata en sí.
  readonly products = signal<Product[]>([]);
  readonly addingTo = signal<number | null>(null);
  readonly amending = signal<number | null>(null);
  readonly amendMsg = signal('');
  readonly amendMsgFor = signal<number | null>(null);
  pickCode = '';
  pickQty = 1;

  canCancel() { return this.currentUser.hasPermission('orders:cancel'); }
  canSubmitAll() { return this.currentUser.hasPermission('orders:create'); }
  canAmend() { return this.currentUser.hasPermission('orders:amend_paid'); }
  // Sacar a alguien de la mesa (5.14): los comensales ya no pueden con quien ya pidió.
  canRemovePerson() { return this.currentUser.hasPermission('tables:open_session'); }
  personPublicId(key: string) {
    const p = this.participants().find((x) => String(x.id) === key);
    return p && !p.left_at ? p.public_id : null;
  }
  // Quien entró a la mesa y no pidió nada no aparece en los grupos de pedidos.
  withoutOrders() {
    const withOrders = new Set(this.orders().map((o) => String(o.participant_id)));
    return this.participants().filter((p) => !p.left_at && !withOrders.has(String(p.id)));
  }
  readonly removingPerson = signal(false);
  removePerson(publicId: string, name: string) {
    if (!confirm(`¿Sacar a ${name} de la mesa? Lo que pidió queda en la cuenta.`)) return;
    this.removingPerson.set(true);
    this.api.post(`/api/tables/sessions/${this.sessionId}/participants/${publicId}/remove`, {}).subscribe({
      next: () => { this.removingPerson.set(false); this.load(); },
      error: () => { this.removingPerson.set(false); alert('No se pudo sacar de la mesa. Probá de nuevo.'); },
    });
  }
  isAmendable(status: string) { return AMENDABLE.has(status); }
  hasDrafts() { return this.orders().some((o) => o.status === 'DRAFT'); }
  badgeClass(s: string) { return STATUS_BADGE[s] ?? 'badge'; }
  statusLabel(s: string) { return STATUS_LABEL[s] ?? s; }
  notCancellable(s: string) { return NOT_CANCELLABLE.has(s); }

  ngOnChanges() { this.editing.set(false); this.load(); }

  // En vivo: lo que hagan el comensal, cocina, caja u otro mozo se ve acá
  // sin tocar nada (recarga silenciosa, sin el "Cargando…").
  private readonly reloadSoon = debounced(() => this.load(true));
  private readonly offLive = inject(LiveEvents).on(() => this.reloadSoon());
  ngOnDestroy() { this.offLive(); }

  load(silent = false) {
    if (!this.sessionId) return;
    if (!silent) this.loading.set(true);
    this.error.set('');
    this.api.get<{ participants: Participant[] }>(`/api/tables/sessions/${this.sessionId}`).subscribe({
      next: (s) => { this.participants.set(s.participants ?? []); this.loading.set(false); },
      error: (e) => { if (!silent) this.error.set(e?.error?.error ?? 'No se pudo cargar la mesa.'); this.loading.set(false); },
    });
    this.api.get<{ data: Order[] }>(`/api/orders?sessionId=${this.sessionId}`).subscribe({
      next: (r) => this.orders.set(r.data),
      error: () => this.orders.set([]),
    });
    // Quién entregó cada parte del pedido (2026-12-11).
    this.api.get<{ data: { id: number; order_id: number; delivered_at: string; delivered_by: string | null; station_name: string | null }[] }>(`/api/kitchen/delivered?sessionId=${this.sessionId}`).subscribe({
      next: (r) => this.delivered.set(r.data ?? []),
      error: () => this.delivered.set([]),
    });
    if (this.currentUser.hasPermission('payments:view')) {
      this.api.get<Balance>(`/api/payments/sessions/${this.sessionId}/balance`).subscribe({
        next: (b) => this.balance.set(b),
        error: () => this.balance.set(null),
      });
    }
  }

  // Confirmación pedida explícitamente: cerrar los pedidos de una mesa
  // entera no es una acción trivial para deshacer (ya salió hacia cocina).
  submitAll() {
    if (!confirm('¿Confirmar y enviar a cocina TODOS los pedidos sin confirmar de esta mesa?')) return;
    this.submitAllMsg.set('');
    this.submittingAll.set(true);
    this.api.post<{ submitted: number[]; skipped: any[] }>(`/api/orders/sessions/${this.sessionId}/submit-all`, {}).subscribe({
      next: (r) => {
        this.submittingAll.set(false);
        const sent = r.submitted.length ? `Listo — ${r.submitted.length} pedido(s) enviados a cocina.` : (r.skipped?.length ? '' : 'No había nada pendiente.');
        // Los que no se pudieron enviar (p. ej. sin stock) se avisan: antes quedaban callados.
        const notSent = (r.skipped ?? []).map((s: any) => `${s.participant || 'Personal'}: ${s.reason}`).join(' · ');
        this.submitAllMsg.set([sent, notSent ? `No se enviaron — ${notSent}` : ''].filter(Boolean).join(' '));
        this.load();
        this.changed.emit();
      },
      error: (e) => { this.submittingAll.set(false); this.error.set(e?.error?.error ?? 'No se pudo enviar.'); },
    });
  }

  private participantName(pid: number | null): string {
    if (pid == null) return 'Cargado por el personal';
    const p = this.participants().find((x) => x.id === pid);
    return p ? (p.nickname || p.display_name) : 'Invitado';
  }

  groups() {
    const byId = new Map<string, { participantId: string; name: string; orders: Order[] }>();
    for (const o of this.orders()) {
      const key = String(o.participant_id ?? 'counter');
      if (!byId.has(key)) byId.set(key, { participantId: key, name: this.participantName(o.participant_id), orders: [] });
      byId.get(key)!.orders.push(o);
    }
    return [...byId.values()];
  }

  openAdd(o: Order) {
    this.pickCode = '';
    this.pickQty = 1;
    this.addingTo.set(o.id);
    if (!this.products().length) {
      this.api.get<{ data: Product[] }>('/api/catalog/products').subscribe({
        next: (r) => this.products.set(r.data.filter((p) => p.is_active)),
        error: () => this.products.set([]),
      });
    }
  }

  addItem(o: Order) {
    if (!this.pickCode) return;
    this.error.set('');
    this.amending.set(o.id);
    this.api.post(`/api/orders/${o.id}/items`, { productCode: this.pickCode, qty: this.pickQty || 1 }).subscribe({
      next: () => {
        this.amending.set(null);
        this.addingTo.set(null);
        this.amendMsg.set('Agregado — el saldo de la mesa ya lo refleja.');
        this.amendMsgFor.set(o.id);
        this.load();
        this.changed.emit();
      },
      error: (e) => { this.amending.set(null); this.error.set(e?.error?.error ?? 'No se pudo agregar el ítem.'); },
    });
  }

  removeItem(o: Order, it: OrderItem) {
    if (!confirm(`¿Sacar "${it.name_snapshot}" de este pedido?`)) return;
    this.error.set('');
    this.amending.set(o.id);
    this.api.delete(`/api/orders/${o.id}/items/${it.id}`).subscribe({
      next: () => {
        this.amending.set(null);
        this.amendMsg.set('Sacado — el saldo de la mesa ya lo refleja.');
        this.amendMsgFor.set(o.id);
        this.load();
        this.changed.emit();
      },
      error: (e) => { this.amending.set(null); this.error.set(e?.error?.error ?? 'No se pudo sacar el ítem.'); },
    });
  }

  cancel(o: Order) {
    // Pedido ya cobrado: cancelarlo NO devuelve el dinero (devoluciones
    // automáticas desactivadas). Se avisa antes y el motivo es obligatorio.
    const paid = o.payment_status === 'PAID' || o.payment_status === 'PARTIALLY_PAID';
    if (paid && !confirm(
      `Este pedido ya está cobrado (${pesos(o.total)}).\n\n` +
      'Cancelarlo NO devuelve el dinero al cliente: queda anotado en Caja → Conciliación para que el encargado decida qué hacer.\n\n¿Querés cancelarlo igual?'
    )) return;
    const reason = prompt(paid ? 'Motivo de la cancelación (obligatorio, mínimo 3 letras):' : 'Motivo de la cancelación:');
    if (reason == null) return;
    if (paid && reason.trim().length < 3) { this.error.set('Para cancelar un pedido ya cobrado tenés que escribir el motivo.'); return; }
    this.error.set('');
    this.cancelling.set(o.id);
    this.api.post(`/api/orders/${o.id}/cancel`, { reason }).subscribe({
      next: () => { this.cancelling.set(null); this.load(); this.changed.emit(); },
      error: (e) => { this.cancelling.set(null); this.error.set(e?.error?.error ?? 'No se pudo cancelar el pedido.'); },
    });
  }
}
