// En qué pestaña va cada pedido de «📋 Pedidos» y qué se dice de la plata.
// Sin Angular a propósito: se prueba en backend/test/pantallas-iguales.test.js.
export interface TodayRow {
  id: number; status: string; payment_status: string; session_id: number | null;
  session_total: string | null; session_paid: string | null; session_status: string | null; held: number;
}
export type Tab = 'now' | 'unpaid' | 'done';

const NOT_ON_BILL = ['DRAFT', 'REJECTED_STOCK', 'CANCELLED', 'CANCEL_REQUESTED'];
const isDelivered = (r: TodayRow) => r.status === 'DELIVERED' || r.status === 'COMPLETED';
const cents = (v: string | null) => Math.round(Number(v ?? 0) * 100);
/** Ya no se le puede cobrar ni mandar nada: lo que quedó sin cobrar está en Conciliación. */
export const tableClosed = (r: TodayRow) => ['CLOSED', 'FORCE_CLOSED', 'ABANDONED'].includes(r.session_status ?? '');

/** Lo que falta de la cuenta entera de la mesa (pagos en partes incluidos); null en mostrador. */
export function owed(r: TodayRow): number | null {
  return r.session_id && r.session_total != null ? Math.max(0, cents(r.session_total) - cents(r.session_paid)) / 100 : null;
}

/** Mesas que deben aunque todos sus pedidos figuren pagos: le agregaron algo a un pedido ya cobrado. */
export function indebtedSessions(rows: TodayRow[]): Set<number> {
  const out = new Set<number>();
  const settled = new Map<number, boolean>();
  for (const r of rows) {
    if (!r.session_id || NOT_ON_BILL.includes(r.status)) continue;
    settled.set(r.session_id, (settled.get(r.session_id) ?? true) && r.payment_status === 'PAID');
    if ((owed(r) ?? 0) > 0) out.add(r.session_id);
  }
  for (const id of [...out]) if (!settled.get(id)) out.delete(id);
  return out;
}

export function isPaid(r: TodayRow, indebted: Set<number>): boolean {
  // Sin mandar o por confirmar no está en la cuenta: que la mesa no deba nada no lo paga.
  if (NOT_ON_BILL.includes(r.status)) return r.payment_status === 'PAID';
  if (r.session_id && indebted.has(r.session_id)) return false;
  return r.payment_status === 'PAID' || (owed(r) === 0 && cents(r.session_paid) > 0);
}

// «Ahora» = lo que está en marcha; «Falta cobrar» = entregado y sin cobrar;
// «Terminados» = entregado y cobrado, o cancelado. Manda la operación: algo
// cobrado que sigue en cocina está en «Ahora» con la marca «✓ Cobrado».
export function tabOf(r: TodayRow, indebted: Set<number>): Tab {
  if (['CANCELLED', 'REJECTED_STOCK'].includes(r.status)) return 'done';
  if (tableClosed(r) && (r.status === 'DRAFT' || isDelivered(r))) return 'done';
  if (r.status === 'CANCEL_REQUESTED') return 'now'; // todavía hay que resolverlo
  if (isDelivered(r)) return isPaid(r, indebted) || owed(r) === 0 ? 'done' : 'unpaid';
  return 'now';
}

export function stateOf(r: TodayRow): { icon: string; label: string } {
  switch (r.status) {
    case 'DRAFT':
      if (tableClosed(r)) return { icon: '✖', label: 'No se mandó (mesa cerrada)' };
      return r.held ? { icon: '⏳', label: 'Espera que el mozo confirme' } : { icon: '✏️', label: 'Sin mandar' };
    case 'PREPARING': return { icon: '🍳', label: 'Preparando' };
    case 'READY': return { icon: '🍽️', label: 'Listo, falta llevar' };
    case 'DELIVERED': case 'COMPLETED': return { icon: '✅', label: 'Entregado' };
    case 'CANCEL_REQUESTED': return { icon: '⏳', label: 'Pidieron cancelar' };
    case 'CANCELLED': return { icon: '✖', label: 'Cancelado' };
    case 'REJECTED_STOCK': return { icon: '⚠', label: 'Sin stock' };
    default: return { icon: '🕒', label: 'En cola' };
  }
}
