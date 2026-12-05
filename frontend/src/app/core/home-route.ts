import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth';
import { CurrentUserService } from './current-user';

// A dónde entra cada persona al abrir la app (auditoría G1/K1): el que
// administra va a Inicio; el resto, directo a su pantalla de trabajo.
// Se decide por permisos (no por nombre de rol) para respetar los roles a
// medida de cada empresa. Gana la primera regla que cumpla.
export function homeUrlFor(cu: CurrentUserService): string {
  const p = cu.profile();
  if (!p || p.isSuperadmin) return '/admin/inicio';
  const has = (x: string) => cu.hasPermission(x);
  if (has('settings:view') || has('staff:view') || has('reports:view_sales')) return '/admin/inicio';
  if (has('cash:open') && has('orders:create')) return '/staff/mostrador'; // cajero
  if (has('tables:open_session')) return '/staff/mesas';                   // mozo
  if (has('kitchen:advance_ticket')) return '/staff/cocina';               // cocina / barra
  if (has('tables:view')) return '/staff/mesas';
  if (has('orders:create')) return '/staff/mostrador';
  if (has('kitchen:view')) return '/staff/cocina';
  return '/admin/inicio';
}

// Para la ruta raíz: espera sesión y perfil, y redirige.
export const homeGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const cu = inject(CurrentUserService);
  const router = inject(Router);
  await auth.ready();
  if (!auth.user()) return router.createUrlTree(['/login']);
  await cu.load();
  return router.parseUrl(homeUrlFor(cu));
};
