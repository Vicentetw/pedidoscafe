import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { CurrentUserService } from './current-user';
import { LiveEvents } from './live-events';
import { OrderAlerts } from './order-alerts';

interface ReadyOrder { orderId: number; code: string; branchId: number | null; branchName: string | null; }

// «🍽️ Mostrador #A1B2C: listo» (5.61): cocina o barra terminó un pedido de
// mostrador. Le llega a quien atiende el mostrador (orders:create: caja, mozo,
// encargado, dueño), no a la cocina, y recién cuando está TODO el pedido (si
// falta la cocina no suena por la bebida). Es UNA sola tira aunque haya muchos, no
// tapa la pantalla y baja sola cuando alguien lo entrega.
// Servicio global: pasar de /admin a /staff no pierde ni repite el aviso.
@Injectable({ providedIn: 'root' })
export class CounterReady {
  private readonly currentUser = inject(CurrentUserService);
  private readonly alerts = inject(OrderAlerts);
  private readonly all = signal<ReadyOrder[]>([]);
  readonly count = computed(() => this.all().length);
  readonly title = computed(() => {
    const l = this.all();
    if (l.length !== 1) return `Mostrador: ${l.length} listos para entregar`;
    return `${l[0].branchName ? `${l[0].branchName} · ` : ''}Mostrador #${l[0].code}: listo para entregar`;
  });
  readonly detail = computed(() => {
    const l = this.all();
    return l.length === 1 ? '' : l.slice(0, 4).map((x) => `#${x.code}`).join(', ') + (l.length > 4 ? ` y ${l.length - 4} más` : '');
  });

  /** Sucursal del que más espera: ahí lleva «Ver». */
  readonly branchId = computed(() => this.all()[0]?.branchId ?? null);
  readonly manyBranches = computed(() => this.all().some((x) => x.branchName));

  constructor() {
    // Superadmin que cambia de empresa: los avisos de la anterior no van más.
    effect(() => { this.currentUser.selectedTenant()?.id; this.all.set([]); });
    inject(LiveEvents).on((e) => {
      const d = e.data ?? {};
      if (e.event === 'counter_ready') {
        if (!d.complete || !this.currentUser.hasPermission('orders:create') || this.all().some((x) => x.orderId === d.orderId)) return;
        this.all.update((l) => [...l, { orderId: d.orderId, code: d.code ?? '?', branchId: d.branchId ?? null, branchName: d.branchName ?? null }]);
        this.alerts.ring(`Mostrador #${d.code ?? '?'}: listo para entregar`, 'Tocá para ver qué hay para entregar.', 'mostrador-listo');
      } else if ((e.event === 'counter_ready_cleared' && !d.pending) || e.event === 'order_cancelled') {
        this.all.update((l) => l.filter((x) => x.orderId !== d.orderId));
      }
    });
  }
  /** Cierra la tira; los pedidos siguen en «Para entregar». */
  dismiss() { this.all.set([]); }
}
