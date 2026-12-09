const paymentsService = require('../modules/payments/payments.service');
const { logger } = require('../logger');

// Vencimiento de pagos de MercadoPago que quedaron a medias (R3 / T2,
// 2026-12-09; reglas en payments.service expireStaleMpPayments). Cada 5 min:
// los plazos configurables son de minutos.
let timer = null;

async function runOnce() {
  const res = await paymentsService.expireStaleMpPayments();
  if (res.expired || res.resolved) logger.info('mp_expire', res);
  return res;
}

function start({ intervalMs = 5 * 60 * 1000 } = {}) {
  if (timer) return;
  timer = setInterval(() => {
    runOnce().catch((err) => logger.error('mp_expire_error', { message: err.message }));
  }, intervalMs);
  timer.unref?.();
  logger.info('mp_expire_started', { intervalMs });
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, runOnce };
