import { signal } from '@angular/core';
import { CurrentUserService } from './current-user';

// Con qué sucursal arranca cada pantalla (auditoría G2). Orden:
//   1. la última que esta persona eligió en este dispositivo (si sigue existiendo),
//   2. la sucursal por defecto de su usuario,
//   3. la primera de la lista.
// Se guarda por usuario para que una tablet compartida no mezcle elecciones.
const key = (cu: CurrentUserService) => `pc.branch:${cu.profile()?.id ?? 'x'}`;

/** Cambia cada vez que se elige OTRA sucursal (los números del menú la siguen). */
export const branchPicked = signal(0);

/** La última elegida en este dispositivo; puede no existir más. */
export function savedBranchId(cu: CurrentUserService): number | null {
  try { const raw = localStorage.getItem(key(cu)); return raw ? Number(raw) : null; } catch { return null; /* sin storage */ }
}

export function defaultBranchId(list: { id: number }[], cu: CurrentUserService): number | null {
  if (!list.length) return null;
  const ok = (id: number | null | undefined) => id != null && list.some((b) => b.id === id);
  const saved = savedBranchId(cu);
  if (ok(saved)) return saved!;
  const own = cu.profile()?.defaultBranchId;
  if (ok(own)) return own!;
  return list[0].id;
}

export function rememberBranch(cu: CurrentUserService, id: number | null) {
  if (id == null) return;
  const changed = savedBranchId(cu) !== id;
  try { localStorage.setItem(key(cu), String(id)); } catch { /* noop */ }
  if (changed) branchPicked.update((x) => x + 1);
}
