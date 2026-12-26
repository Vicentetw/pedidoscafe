const { config } = require('../../config');
const { ConflictError } = require('../../errors');
const settingsRepo = require('../platform/settings.repository');

// Hay UNA sola cuenta de Mercado Pago para todo el sistema (MP_ACCESS_TOKEN):
// lo que cobre una empresa entra ahí. Hasta que cada una conecte la suya, sólo
// cobra online la que el superadmin habilitó (Empresas). Sin fila = NO.
// La clave no está en KEYS de settings.routes.js a propósito: un dueño no se
// la puede prender solo. Es por empresa: una fila de sucursal no cuenta.
const KEY = 'payments.mp_platform_account';

async function isEnabled(tenantId) {
  return (await settingsRepo.get(tenantId, KEY)) === true;
}
/** ¿Se le ofrece pagar online al cliente? (habilitada y con credencial en el servidor) */
async function isAvailable(tenantId) {
  return Boolean(config.mercadopago.accessToken) && isEnabled(tenantId);
}
/** Antes de ABRIR un cobro. Los ya empezados se siguen acreditando siempre. */
async function assertCanOpen(tenantId) {
  if (!config.mercadopago.accessToken) return; // sin credencial responde MP_NOT_CONFIGURED, como siempre
  if (await isEnabled(tenantId)) return;
  throw new ConflictError('Este local no cobra online. Se paga en la caja o con el mozo.', { code: 'ONLINE_PAYMENT_DISABLED' });
}
async function setEnabled(tenantId, enabled, updatedBy) {
  await settingsRepo.set(tenantId, KEY, enabled, { updatedBy });
}

module.exports = { KEY, isEnabled, isAvailable, assertCanOpen, setEnabled };
