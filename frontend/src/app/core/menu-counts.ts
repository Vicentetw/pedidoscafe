import { timeout } from 'rxjs';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Api } from './api';
import { branchPicked, savedBranchId } from './branch-default';
import { CurrentUserService } from './current-user';
import { LiveEvents } from './live-events';

export interface MenuCount { count: number; late: boolean; }
export interface Summary {
  branchId: number | null; total: number; late: boolean;
  salon: MenuCount | null; deliver: MenuCount | null; kitchen: MenuCount | null; orders: MenuCount | null;
  caja: (MenuCount & { bills: number; cases: number }) | null;
}
const PERMS = ['tables:view', 'kitchen:view', 'orders:view', 'payments:view'];
const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;

// Números de lo pendiente en el menú y en el ☰ (5.61, paso 2). Los cuenta el
// servidor (`GET /api/notices/summary`), así todos ven lo mismo aunque recién
// abran la página; bajan solos cuando alguien lo resuelve. Son de la sucursal
// que se está mirando. Si no se pudo contar, no se muestra ningún número: uno
// viejo haría creer que no hay nada (o que sí).
@Injectable({ providedIn: 'root' })
export class MenuCounts {
  private readonly api = inject(Api);
  private readonly cu = inject(CurrentUserService);
  private readonly data = signal<Summary | null>(null);
  /** Lo último que contó el servidor (la campanita se relee cuando cambia). */
  readonly summary = this.data.asReadonly();
  readonly total = computed(() => this.data()?.total ?? 0);
  readonly late = computed(() => !!this.data()?.late);

  private turn = 0; // cambia con la sucursal, la empresa o el usuario: descarta lo anterior
  private busy = false; // una consulta a la vez; si llega un aviso mientras tanto, se repite al terminar
  private again = false;
  private at = 0; // cuándo llegó el último dato
  private soon: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Otra empresa, otro usuario u otra sucursal: lo anterior ya no vale.
    effect(() => {
      this.cu.profile(); this.cu.selectedTenant()?.id; branchPicked();
      untracked(() => { this.turn += 1; this.busy = false; this.again = false; this.data.set(null); this.load(); });
    });
    inject(LiveEvents).on((e) => {
      if (/^(order|ticket|session|payment|balance|counter|waiter|bill|qr|recon)/.test(e.event)) this.refreshSoon();
    });
    setInterval(() => { if (document.visibilityState === 'visible') this.load(); }, 60_000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.load(); });
  }

  /** Ráfagas de avisos: una sola lectura cada 1,5 a 2,5 s (al azar, para que no pregunten todos juntos). */
  private refreshSoon() {
    if (this.soon || document.visibilityState !== 'visible') return;
    this.soon = setTimeout(() => { this.soon = null; this.load(); }, 1500 + Math.random() * 1000);
  }

  private load() {
    if (this.data() && Date.now() - this.at > 90_000) this.data.set(null); // viejo: celular bloqueado o sin red
    const p = this.cu.profile();
    if (!p || (p.isSuperadmin && !this.cu.selectedTenant()) || !PERMS.some((x) => this.cu.hasPermission(x))) return;
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    const turn = this.turn;
    const end = () => { this.busy = false; if (this.again) { this.again = false; this.refreshSoon(); } };
    const b = savedBranchId(this.cu);
    this.api.get<Summary>(`/api/notices/summary${b ? `?branchId=${b}` : ''}`).pipe(timeout(15_000)).subscribe({
      next: (r) => { if (turn !== this.turn) return; this.at = Date.now(); this.data.set(r); end(); },
      error: () => { if (turn === this.turn) end(); }, // el número viejo se borra solo a los 90 s
    });
  }

  /** El número de un renglón del menú; null si no lleva o no hay nada. */
  of(link: string): (MenuCount & { text: string }) | null {
    const d = this.data();
    if (!d) return null;
    const pick = (c: MenuCount | null, text: string) => (c?.count ? { count: c.count, late: c.late, text: text + (c.late ? ', hay demoras' : '') } : null);
    switch (link) {
      case '/staff/mesas': return pick(d.salon, n(d.salon?.count ?? 0, 'mesa te necesita', 'mesas te necesitan'));
      case '/staff/entregar': return pick(d.deliver, n(d.deliver?.count ?? 0, 'listo para llevar', 'listos para llevar'));
      case '/staff/cocina': return pick(d.kitchen, `${d.kitchen?.count ?? 0} sin empezar en todas las estaciones`);
      case '/staff/caja': case '/admin/caja':
        return pick(d.caja, [d.caja?.bills ? n(d.caja.bills, 'mesa pide la cuenta', 'mesas piden la cuenta') : '',
          d.caja?.cases ? `${d.caja.cases} para resolver en Conciliación` : ''].filter(Boolean).join(' y '));
      case '/admin/pedidos': return pick(d.orders, n(d.orders?.count ?? 0, 'pedido demorado', 'pedidos demorados'));
      default: return null;
    }
  }
}

export const shortCount = (x: number) => (x > 99 ? '99+' : String(x));
