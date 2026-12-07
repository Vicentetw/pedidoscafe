// "🙋 Llamar al mozo" (pedido del dueño 2026-12-07, pensando en personas
// mayores): el comensal toca un botón y en Salón aparece "Mesa 5 te llama"
// con sonido, hasta que el mozo toca "Ya voy".
//
// Se guarda EN MEMORIA, sin tabla nueva (no hay migraciones): un llamado es
// algo del momento. Si el servidor se reinicia (deploy), los llamados
// pendientes se pierden; el comensal ve que ya no figura y puede volver a
// llamar. Va por sesión (no por mesa): si el mozo cambia la cuenta de mesa,
// el llamado la sigue. Un llamado de hace más de MAX_AGE_MS se descarta.
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const calls = new Map(); // `${tenantId}:${sessionId}` -> { at: Date, by: string|null }

const key = (tenantId, sessionId) => `${tenantId}:${sessionId}`;

function get(tenantId, sessionId) {
  const c = calls.get(key(tenantId, sessionId));
  if (!c) return null;
  if (Date.now() - c.at.getTime() > MAX_AGE_MS) { calls.delete(key(tenantId, sessionId)); return null; }
  return c;
}

/** Anota el llamado. Si ya había uno pendiente, lo deja (no se repite). Devuelve { call, isNew }. */
function call(tenantId, sessionId, by) {
  const cur = get(tenantId, sessionId);
  if (cur) return { call: cur, isNew: false };
  const c = { at: new Date(), by: by || null };
  calls.set(key(tenantId, sessionId), c);
  return { call: c, isNew: true };
}

/** El mozo lo atendió (o la mesa se cerró). Devuelve true si había uno. */
function clear(tenantId, sessionId) {
  return calls.delete(key(tenantId, sessionId));
}

const view = (c) => (c ? { at: c.at.toISOString(), by: c.by } : null);

function _resetForTests() { calls.clear(); }

module.exports = { get, call, clear, view, _resetForTests };
