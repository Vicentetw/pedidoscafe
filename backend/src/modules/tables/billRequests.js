// «🧾 Pedir la cuenta» (Fase 1 del análisis docs/analisis-mejoras-pedidos-mesa.md,
// autorizada por el dueño 2026-12-10). Un AVISO al personal, propio y
// separado del "Llamar al mozo" (waiterCalls.js), así uno no pisa al otro.
//
// No toca dinero ni el estado de la mesa (nunca BILL_REQUESTED: eso es del
// motor de pagos). Se guarda EN MEMORIA, como el llamado: si el servidor se
// reinicia se pierde y el comensal puede volver a pedirla.
//  - Tocar varias veces no repite el aviso.
//  - Atender ("Voy a cobrar"/"Ya voy") la deja ATENDIDA (no se borra): el
//    comensal ve "Ya vienen con la cuenta" y el Salón "en camino".
//  - "Ya no, gracias": sólo quien la pidió y antes de que la atiendan.
//  - Después de pedir, atender o cancelar hay COOLDOWN_MS de espera antes
//    de que un pedido nuevo vuelva a sonar (que nadie haga sonar el Salón
//    a voluntad pidiendo y cancelando).
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const COOLDOWN_MS = 60 * 1000;
const bills = new Map(); // `${tenantId}:${sessionId}` -> { at, by, participantId, ackAt }
const lastChange = new Map(); // misma clave -> ms del último pedido/atención/cancelación
let clock = () => Date.now();

const key = (tenantId, sessionId) => `${tenantId}:${sessionId}`;

function get(tenantId, sessionId) {
  const k = key(tenantId, sessionId);
  const b = bills.get(k);
  if (!b) return null;
  if (clock() - b.at > MAX_AGE_MS) { bills.delete(k); return null; }
  return b;
}
const inCooldown = (k) => lastChange.has(k) && clock() - lastChange.get(k) < COOLDOWN_MS;
// Limpieza: lo vencido no queda en memoria para siempre (mesas cerradas,
// esperas ya cumplidas). Barato: corre a lo sumo una vez por minuto.
let lastSweep = 0;
function sweep() {
  const t = clock();
  if (t - lastSweep < 60 * 1000) return;
  lastSweep = t;
  for (const [k, b] of bills) if (t - b.at > MAX_AGE_MS) bills.delete(k);
  for (const [k, at] of lastChange) if (t - at >= COOLDOWN_MS) lastChange.delete(k);
}

/** Devuelve { bill, isNew, cooldown }. */
function request(tenantId, sessionId, { by, participantId }) {
  sweep();
  const k = key(tenantId, sessionId);
  const cur = get(tenantId, sessionId);
  if (cur && !cur.ackAt) return { bill: cur, isNew: false, cooldown: false };
  if (inCooldown(k)) return { bill: cur, isNew: false, cooldown: true };
  const b = { at: clock(), by: by || null, participantId: participantId ?? null, ackAt: null };
  bills.set(k, b);
  lastChange.set(k, b.at);
  return { bill: b, isNew: true, cooldown: false };
}

/** El personal la atendió. Devuelve true si había una pendiente. */
function ack(tenantId, sessionId) {
  const cur = get(tenantId, sessionId);
  if (!cur || cur.ackAt) return false;
  cur.ackAt = clock();
  lastChange.set(key(tenantId, sessionId), cur.ackAt);
  return true;
}

/** "Ya no, gracias". Devuelve 'ok' | 'none' | 'not_mine' | 'acked'. */
function cancel(tenantId, sessionId, participantId) {
  const k = key(tenantId, sessionId);
  const cur = get(tenantId, sessionId);
  if (!cur) return 'none';
  if (cur.ackAt) return 'acked';
  if (cur.participantId !== participantId) return 'not_mine';
  bills.delete(k);
  lastChange.set(k, clock());
  return 'ok';
}

const view = (b) => (b ? { at: new Date(b.at).toISOString(), by: b.by, ackAt: b.ackAt ? new Date(b.ackAt).toISOString() : null } : null);

function _resetForTests() { bills.clear(); lastChange.clear(); lastSweep = 0; }
function _setClock(fn) { clock = fn || (() => Date.now()); }

module.exports = { get, request, ack, cancel, view, COOLDOWN_MS, _resetForTests, _setClock };
