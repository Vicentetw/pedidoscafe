import { CurrentUserService } from './current-user';

// Con qué sucursal arranca cada pantalla (auditoría G2). Orden:
//   1. la última que esta persona eligió en este dispositivo (si sigue existiendo),
//   2. la sucursal por defecto de su usuario,
//   3. la primera de la lista.
// Se guarda por usuario para que una tablet compartida no mezcle elecciones.
const key = (cu: CurrentUserService) => `pc.branch:${cu.profile()?.id ?? 'x'}`;

export function defaultBranchId(list: { id: number }[], cu: CurrentUserService): number | null {
  if (!list.length) return null;
  const ok = (id: number | null | undefined) => id != null && list.some((b) => b.id === id);
  let saved: number | null = null;
  try { const raw = localStorage.getItem(key(cu)); saved = raw ? Number(raw) : null; } catch { /* sin storage */ }
  if (ok(saved)) return saved!;
  const own = cu.profile()?.defaultBranchId;
  if (ok(own)) return own!;
  return list[0].id;
}

export function rememberBranch(cu: CurrentUserService, id: number | null) {
  if (id == null) return;
  try { localStorage.setItem(key(cu), String(id)); } catch { /* noop */ }
}
