import { Injectable, effect, inject, signal } from '@angular/core';
import { CurrentUserService } from './current-user';
import { LiveEvents } from './live-events';
import { OrderAlerts } from './order-alerts';

export interface UnknownGuest { sessionId: number; tableCode: string; name: string; by: string | null; branchId: number | null; }

// «No lo conozco»: un cliente avisa que alguien que se sumó a su mesa no es del
// grupo. El servidor lo manda UNA vez y no lo guarda, así que es un servicio
// global: pasar de /admin a /staff no lo pierde. Sigue hasta que alguien abre la
// mesa, lo cierra, o la mesa se libera; mientras tanto figura también en la 🔔.
@Injectable({ providedIn: 'root' })
export class UnknownGuests {
  private readonly currentUser = inject(CurrentUserService);
  private readonly alerts = inject(OrderAlerts);
  private readonly list = signal<UnknownGuest[]>([]);
  readonly all = this.list.asReadonly();

  constructor() {
    // Superadmin que cambia de empresa: los de la anterior no van más.
    effect(() => { this.currentUser.selectedTenant()?.id; this.list.set([]); });
    inject(LiveEvents).on((e) => {
      const d = e.data ?? {};
      if (e.event === 'unknown_guest' && this.currentUser.hasPermission('tables:view')) {
        const u: UnknownGuest = { sessionId: d.sessionId, tableCode: d.tableCode ?? '?', name: d.name ?? 'alguien', by: d.by ?? null, branchId: d.branchId ?? null };
        this.dismiss(u);
        this.list.update((l) => [...l, u]);
        this.alerts.ring(`Mesa ${u.tableCode}: no conocen a ${u.name}`);
      } else if (e.event === 'session_closed') {
        this.list.update((l) => l.filter((x) => x.sessionId !== d.sessionId));
      }
    });
  }
  dismiss(u: { sessionId: number; name: string }) { this.list.update((l) => l.filter((x) => !(x.sessionId === u.sessionId && x.name === u.name))); }
}
