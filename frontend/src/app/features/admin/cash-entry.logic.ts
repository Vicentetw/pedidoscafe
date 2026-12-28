// Con qué se abre Caja según la dirección. Sin Angular: se prueba en
// backend/test/campanita.test.js con los mismos enlaces que arma la campanita.
//   ?aviso=…            «Ver» de un aviso de PAGO (con ?demas=1 si pagaron de más)
//   ?abrir=…            campanita 🔔: una mesa (?sessionId) o Conciliación (?ver=conciliacion)
//   ?sessionId solo     enlace común a una mesa
// `aviso` y `abrir` llevan un valor distinto cada vez para que el enlace ande
// aunque ya se esté en Caja (`again`).
export interface CashEntry {
  branchId: number | null; sessionId: number | null;
  tasks: boolean; pay: { warn: boolean } | null; bell: boolean; again: boolean;
}
export function cashEntry(get: (key: string) => string | null): CashEntry {
  const tasks = get('ver') === 'conciliacion';
  const bell = !!get('abrir');
  const pay = !tasks && get('aviso') ? { warn: get('demas') === '1' } : null;
  return { branchId: Number(get('branchId')) || null, sessionId: Number(get('sessionId')) || null, tasks, pay, bell, again: bell || !!pay };
}
