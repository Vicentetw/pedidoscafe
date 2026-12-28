import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { CurrentUserService } from './current-user';
import { pesos } from './labels';
import { LiveEvents } from './live-events';
import { OrderAlerts } from './order-alerts';

export interface PaymentNotice {
  paymentId: number; sessionId: number | null; branchId: number | null;
  title: string; detail: string; warn: boolean; review?: boolean;
}

// «💳 Mesa 5: pagaron $ 100» (5.39): entró un pago online. Le llega a quien
// maneja una caja y a quien atiende el salón; si la mesa tiene mozo asignado,
// de los mozos sólo a ese (también donde los mozos pueden cobrar). Es una tira que no tapa la pantalla ni obliga a tocar
// nada, y queda hasta que la cierran: nadie se pierde un pago por no mirar.
//
// Es un servicio global y no parte del shell: pasar de /admin a /staff crea
// otro shell y el aviso sonaría dos veces o se perdería.
@Injectable({ providedIn: 'root' })
export class PaymentAlerts {
  private readonly currentUser = inject(CurrentUserService);
  private readonly alerts = inject(OrderAlerts);

  private readonly all = signal<PaymentNotice[]>([]);
  /** Los más nuevos primero; se muestran tres y el resto se cuenta. */
  readonly shown = computed(() => this.all().slice(0, 3));
  readonly more = computed(() => Math.max(0, this.all().length - 3));

  constructor() {
    // Superadmin que cambia de empresa: los avisos de la anterior no van más.
    effect(() => { this.currentUser.selectedTenant()?.id; this.all.set([]); });
    inject(LiveEvents).on((e) => {
      if (!['payment_approved', 'payment_review'].includes(e.event) || !e.data?.paymentId) return;
      const d = e.data;
      if (!this.concerns(d) || this.all().some((x) => x.paymentId === d.paymentId && !!x.review === (e.event === 'payment_review'))) return;
      const n = e.event === 'payment_review' ? this.describeReview(d) : this.describe(d);
      this.all.update((l) => [n, ...l.filter((x) => x.paymentId !== n.paymentId)].slice(0, 30));
      this.alerts.ring(n.title, n.detail || 'Entró un pago.', `pago-${n.paymentId}`);
    });
  }

  dismiss(paymentId: number) { this.all.update((l) => l.filter((x) => x.paymentId !== paymentId)); }
  clear() { this.all.set([]); }

  // cash:open separa a caja y encargados del mozo que además puede cobrar
  // (setting staff.mozo_can_charge le da payments:charge, no la caja).
  private concerns(d: { waiterUserId?: number | null; sessionId?: number | null }) {
    const can = (p: string) => this.currentUser.hasPermission(p);
    if (can('cash:open')) return true;
    if (!can('tables:open_session')) return can('payments:charge');
    if (!d.sessionId) return can('payments:charge'); // mostrador
    return !d.waiterUserId || d.waiterUserId === this.currentUser.profile()?.id;
  }

  // Mercado Pago informó otro monto: no se sumó a la cuenta.
  private describeReview(d: any): PaymentNotice {
    const place = d.tableCode ? `Mesa ${d.tableCode}` : 'Mostrador';
    return {
      paymentId: d.paymentId, sessionId: d.sessionId ?? null, branchId: d.branchId ?? null, warn: true, review: true,
      title: `${d.branchName ? `${d.branchName} · ` : ''}${place}: pago para revisar`,
      detail: 'Entró un pago con otro monto y no se sumó a la cuenta. Miralo en Caja → Conciliación.',
    };
  }

  private describe(d: any): PaymentNotice {
    const place = d.tableCode ? `Mesa ${d.tableCode}` : 'Mostrador';
    const who = d.branchName ? `${d.branchName} · ${place}` : place; // sólo si hay más de una sucursal
    const warn = Number(d.excess ?? 0) > 0;
    const title = d.amount == null ? 'Entró un pago' : `${who}: pagaron ${pesos(d.amount)}`;
    const detail = warn ? `Pagaron ${pesos(d.excess)} de más. Miralo en Caja → Conciliación.`
      : d.remaining == null ? ''
      : Number(d.remaining) > 0 ? `Falta cobrar ${pesos(d.remaining)}.` : 'Todo pagado.';
    return { paymentId: d.paymentId, sessionId: d.sessionId ?? null, branchId: d.branchId ?? null, title, detail, warn };
  }
}
