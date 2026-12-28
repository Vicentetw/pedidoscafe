// Qué dice cada renglón de la campanita y a dónde lleva (5.61, paso 3).
// Sin Angular a propósito: se prueba en backend/test/campanita.test.js.
export type Kind = 'call' | 'knock' | 'full' | 'held' | 'bill' | 'ready' | 'delayed';
export interface Thing { kind: Kind; n: number; min: number; late: boolean; by?: string | null; }
export interface NoticeRow {
  key: string; sessionId: number | null; tableCode?: string; code?: string;
  waiterUserId: number | null; waiterName: string | null;
  things: Thing[]; minutes: number; late: boolean;
}
export interface Go { label: string; path: string; query: Record<string, string | number | null>; }
type Can = (permission: string) => boolean;

export const titleOf = (r: NoticeRow) => (r.tableCode ? `Mesa ${r.tableCode}` : `Mostrador #${r.code}`);

export function thingText(t: Thing): string {
  switch (t.kind) {
    case 'call': return '🙋 llama';
    case 'knock': return '🙋 alguien quiere entrar';
    case 'full': return '🙋 está completa y alguien quiere sumarse';
    case 'held': return '🙋 pidió por QR, falta confirmar';
    case 'bill': return '🧾 pide la cuenta';
    case 'ready': return t.n === 1 ? '🍽️ 1 listo para llevar' : `🍽️ ${t.n} listos para llevar`;
    case 'delayed': return '⏱ demorado en cocina';
  }
}

export const agoText = (min: number) => (min < 1 ? 'recién' : min < 60 ? `hace ${min} min` : `hace ${Math.floor(min / 60)} h ${min % 60} min`);

/** Conciliación, desde la campanita. */
export const tasksGo = (branchId: number | null, admin: boolean): Go =>
  ({ label: 'Ver', path: admin ? '/admin/caja' : '/staff/caja', query: { branchId, ver: 'conciliacion', abrir: 1 } });

/** Un solo botón por renglón: a donde se resuelve lo más urgente que esa persona puede ver. */
export function goOf(r: NoticeRow, can: Can, branchId: number | null, admin: boolean): Go | null {
  const has = (...k: Kind[]) => r.things.some((t) => k.includes(t.kind));
  const table = can('tables:view') && r.sessionId;
  if (table && has('held', 'knock', 'full', 'call')) return { label: 'Ver mesa', path: '/staff/mesas', query: { sesion: r.sessionId, sucursal: branchId } };
  if (has('ready')) return { label: 'Entregar', path: '/staff/entregar', query: { sucursal: branchId } };
  if (has('bill') && can('payments:charge') && can('payments:view')) return { label: 'Cobrar', path: admin ? '/admin/caja' : '/staff/caja', query: { branchId, sessionId: r.sessionId, abrir: 1 } };
  if (table) return { label: 'Ver mesa', path: '/staff/mesas', query: { sesion: r.sessionId, sucursal: branchId } };
  if (has('bill') && can('payments:view')) return { label: 'Ver', path: admin ? '/admin/caja' : '/staff/caja', query: { branchId, sessionId: r.sessionId, abrir: 1 } };
  if (can('kitchen:view')) return { label: 'Ver cocina', path: '/staff/cocina', query: {} };
  return can('orders:view') ? { label: 'Ver', path: '/admin/pedidos', query: {} } : null;
}
