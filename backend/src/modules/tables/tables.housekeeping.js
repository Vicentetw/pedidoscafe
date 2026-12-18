const settingsRepo = require('../platform/settings.repository');

// Mantenimiento automático de mesas (falla 8, parte 2A). Diseño aprobado por
// el dueño el 2026-11-10 — ver docs/AGENT_HANDOFF.md:
//  1. Sin consumo, saldo 0, sin actividad `auto_release_minutes` → ABANDONED.
//  2. Saldada (con consumo), sin actividad `paid_autoclose_minutes` → CLOSED.
//     Nunca si cocina tiene algo pendiente o hay un pago en curso.
//  3. Con saldo: NUNCA se cierra sola. Sin actividad `stale_hours` → "colgada":
//     se marca en Mesas/Conciliación y un QR nuevo no entra a esa cuenta.
//  4. `day_close_hour` (hora local de la sucursal): pasada esa hora, lo que
//     no tuvo actividad desde entonces se trata como inactivo (1 y 2 sin
//     esperar los minutos; 3 se marca).
// Todo por sucursal con fallback a empresa y a estos defaults.

const DEFAULTS = {
  enabled: true,
  autoReleaseMinutes: 60,
  paidAutocloseMinutes: 30,
  staleHours: 3,
  dayCloseHour: 4,
  // 2026-12-09: de fábrica la mesa paga SIGUE ABIERTA (pueden quedarse
  // comiendo y pedir más); true = se cierra apenas queda paga.
  closeWhenPaid: false,
};

async function getPolicy(tenantId, branchId, conn) {
  const all = await settingsRepo.getAll(tenantId, branchId, conn); // sucursal pisa empresa
  const num = (k, d) => (typeof all[k] === 'number' ? all[k] : d);
  return {
    enabled: typeof all['tables.housekeeping_enabled'] === 'boolean' ? all['tables.housekeeping_enabled'] : DEFAULTS.enabled,
    autoReleaseMinutes: num('tables.auto_release_minutes', DEFAULTS.autoReleaseMinutes),
    paidAutocloseMinutes: num('tables.paid_autoclose_minutes', DEFAULTS.paidAutocloseMinutes),
    staleHours: num('tables.stale_hours', DEFAULTS.staleHours),
    // null guardado = sin cierre del día; sin fila = default.
    dayCloseHour: all['tables.day_close_hour'] === null ? null : num('tables.day_close_hour', DEFAULTS.dayCloseHour),
    closeWhenPaid: typeof all['tables.close_when_paid'] === 'boolean' ? all['tables.close_when_paid'] : DEFAULTS.closeWhenPaid,
  };
}

// Minutos transcurridos desde la última vez que fue `hour`:00 en `tz`.
// Infinity si no hay cierre del día. (Argentina no tiene horario de verano;
// en zonas con DST el error es de a lo sumo una hora el día del cambio.)
function minutesSinceDayClose(tz, hour, now = new Date()) {
  if (hour == null) return Infinity;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz || 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(now).map((p) => [p.type, p.value])
  );
  const h = Number(parts.hour) % 24; // algunos runtimes devuelven "24" a medianoche
  return ((h - hour + 24) % 24) * 60 + Number(parts.minute);
}

// ¿La última actividad fue antes del último cierre del día?
function inactiveSinceDayClose(idleMinutes, policy, tz, now) {
  return idleMinutes > minutesSinceDayClose(tz, policy.dayCloseHour, now);
}

// "Con saldo" = falta cobrar. Lo cobrado de MÁS (paid > total: cancelaron o
// quitaron algo ya pagado) no traba la mesa ni la deja colgada (R4/T1,
// 2026-12-09); la diferencia se ve en Conciliación ("mesas cobradas de más").
function hasBalance(s) {
  return Number(s.paid_amount) < Number(s.total_amount);
}

// "Colgada": tiene saldo y nadie la tocó en `staleHours` (o desde el cierre del día).
function isStale(s, idleMinutes, policy, tz, now = new Date()) {
  if (!hasBalance(s)) return false;
  return idleMinutes >= policy.staleHours * 60 || inactiveSinceDayClose(idleMinutes, policy, tz, now);
}

// Con la mesa YA lockeada y los hechos re-leídos: qué hacer. null = nada.
// `settledNow`: se acaba de saldar la cuenta (pedido del dueño 2026-12-06:
// "una vez que se paga, la mesa se cierra y se debe renovar"). Se cierra
// en el momento, sin esperar inactividad ni a cocina (lo pagado se sigue
// preparando y entregando igual), salvo un pago de MP todavía en curso.
function decideAutoFinish(s, facts, policy, tz, now = new Date(), { settledNow = false } = {}) {
  if (settledNow) {
    if (!policy.closeWhenPaid) return null; // queda abierta: la libera el mozo o la inactividad
    if (hasBalance(s) || facts.paymentsInFlight > 0 || facts.consumedOrders === 0) return null;
    if (facts.draftsPending > 0) return null;      // algo sin mandar: se perdería
    return { kind: 'settled' };
  }
  if (!policy.enabled) return null;
  if (hasBalance(s)) return null;                  // regla 3: con saldo nunca
  if (facts.paymentsInFlight > 0) return null;     // un pago de MP en curso
  if (facts.kitchenPending > 0) return null;       // cocina todavía tiene algo
  const pastClose = inactiveSinceDayClose(facts.idleMinutes, policy, tz, now);
  if (facts.consumedOrders === 0) {
    if (facts.idleMinutes >= policy.autoReleaseMinutes || pastClose) return { kind: 'release' };
    return null;
  }
  // Mesa paga con algo cargado sin mandar (2026-12-18): no se cierra sola por
  // inactividad (se perdería). Sí al pasar el cierre del día o, si la sucursal
  // no tiene cierre del día, a las `staleHours`: un borrador olvidado no traba
  // la mesa para siempre. (Sin consumo, la liberación de arriba sigue igual.)
  if (facts.draftsPending > 0 && !pastClose && facts.idleMinutes < policy.staleHours * 60) return null;
  if (facts.idleMinutes >= policy.paidAutocloseMinutes || pastClose) return { kind: 'paid' };
  return null;
}

module.exports = { DEFAULTS, getPolicy, minutesSinceDayClose, isStale, hasBalance, decideAutoFinish };
