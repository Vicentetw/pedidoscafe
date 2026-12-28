const { config } = require('../config');
const paymentsService = require('../modules/payments/payments.service');
const { logger } = require('../logger');

// Le pregunta a Mercado Pago por los cobros recientes sin esperar su aviso
// (KNOWN_ISSUES 5.51: el aviso no llegaba y nadie se enteraba del pago).
// Cada 10 s mira qué cobros tocan; cuánto se insiste con cada uno, en
// payments.service checkRecentMpPayments.
let timer = null;
let running = false;
let pausedUntil = 0;
const PAUSE_MS = 60 * 1000; // Mercado Pago no contesta: se espera antes de insistir

async function runOnce(now = Date.now()) {
  if (running || now < pausedUntil || !config.mercadopago.accessToken) return null;
  running = true;
  try {
    const res = await paymentsService.checkRecentMpPayments(now);
    if (res.unreachable) {
      pausedUntil = now + PAUSE_MS;
      logger.warn('mp_check_paused', { seconds: PAUSE_MS / 1000 });
    }
    if (res.approved || res.review) logger.info('mp_check', res);
    return res;
  } finally {
    running = false;
  }
}

function start({ intervalMs = 10 * 1000 } = {}) {
  if (timer) return;
  timer = setInterval(() => {
    runOnce().catch((err) => logger.error('mp_check_error', { message: err.message }));
  }, intervalMs);
  timer.unref?.();
  logger.info('mp_check_started', { intervalMs });
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  pausedUntil = 0;
}

module.exports = { start, stop, runOnce };
