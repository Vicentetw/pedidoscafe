// Adapter MercadoPago para el cobro al COMENSAL (distinto del preapproval
// de la suscripción SaaS del dueño — ver INSTRUCCIONES.md §3.4). La firma
// del webhook (`verifyWebhookSignature`) es la MISMA fórmula que ya usa y
// tiene probada el sistema de asistencia
// (motor-laboral/services/mercadopagoService.js) — reusada tal cual.
//
// Elección de implementación: se usa la API de **Preferences / Checkout
// Pro** (`POST /checkout/preferences`), no la Orders API todavía. Es la
// integración de pagos online más estable y documentada de MercadoPago, y
// la que se puede validar estructuralmente sin credenciales reales en este
// entorno. Migrar a Orders API / QR dinámico (Point) es un cambio de
// adapter, no del resto del sistema — `payments.service.js` sólo conoce
// esta interfaz (`createCheckout` / `fetchPaymentStatus` / `refund` /
// `verifyWebhookSignature`).
//
// Todas las llamadas de red reciben `fetchImpl` inyectable (default: fetch
// global) para poder testear sin pegarle a MercadoPago de verdad — mismo
// patrón que mercadopagoService.js.
const crypto = require('crypto');
const { config } = require('../../../config');
const { DomainError } = require('../../../errors');
const { logger } = require('../../../logger');

const MP_API_BASE = 'https://api.mercadopago.com';
const MP_TIMEOUT_MS = 10000; // consultas (no la devolución: cortarla dejaría dudas sobre si se hizo)
const MP_CURRENCY = 'ARS'; // en la que se piden todos los cobros
const MP_IN_COURSE = new Set(['pending', 'in_process', 'authorized']);

function assertConfigured() {
  if (!config.mercadopago.accessToken) {
    throw new DomainError('MercadoPago no está configurado en el backend.', {
      status: 503, code: 'MP_NOT_CONFIGURED',
    });
  }
}

// Pedido a MP con límite de espera y un error que se entiende. Si se corta al
// crear el cobro, el link no le llegó a nadie: no se puede pagar.
async function callMp(fetchImpl, url, opts) {
  try {
    const res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(MP_TIMEOUT_MS) });
    return { res, json: await res.json() };
  } catch (err) {
    logger.warn('mp_unavailable', { name: err.name, message: err.message });
    throw new DomainError('Mercado Pago no responde. Probá de nuevo en un minuto.', { status: 503, code: 'MP_UNAVAILABLE' });
  }
}

/**
 * @param {{ externalReference:string, amount:string, description:string,
 *           notificationUrl?:string, fetchImpl?:Function }} args
 * @returns {Promise<{ providerRef:string, initPoint:string }>}
 */
async function createCheckout({ externalReference, amount, description, notificationUrl, fetchImpl = fetch }) {
  assertConfigured();
  const body = {
    external_reference: externalReference,
    notification_url: notificationUrl || undefined,
    items: [
      {
        title: (description || 'Consumo').slice(0, 250),
        quantity: 1,
        unit_price: Number(amount),
        currency_id: MP_CURRENCY,
      },
    ],
  };
  const { res, json } = await callMp(fetchImpl, `${MP_API_BASE}/checkout/preferences`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new DomainError('MercadoPago rechazó la solicitud de cobro. Probá de nuevo en un momento.', {
      status: 502, code: 'MP_CHECKOUT_FAILED', details: { mpResponse: json },
    });
  }
  return { providerRef: json.id, initPoint: json.init_point };
}

/** Re-consulta el estado REAL de un pago — nunca se confía en el payload del webhook a secas. */
async function fetchPaymentStatus(mpPaymentId, { fetchImpl = fetch } = {}) {
  assertConfigured();
  const { res, json } = await callMp(fetchImpl, `${MP_API_BASE}/v1/payments/${mpPaymentId}`, {
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}` },
  });
  if (!res.ok) {
    throw new DomainError('No se pudo confirmar el pago con MercadoPago.', { status: 502, code: 'MP_FETCH_FAILED', details: { httpStatus: res.status } });
  }
  return {
    id: String(json.id),
    status: json.status, // approved | pending | rejected | cancelled | refunded | in_process
    statusDetail: json.status_detail,
    externalReference: json.external_reference,
    amount: json.transaction_amount,
    currency: json.currency_id,
  };
}

// Búsqueda por external_reference (el que generamos nosotros) — a
// diferencia de fetchPaymentStatus, que necesita el ID de pago de
// MercadoPago (algo que sólo nos llega por webhook). Sirve para poder
// confirmar un cobro SIN depender de que el webhook nos haya alcanzado
// (típico en desarrollo local, sin URL pública) — ver
// payments.service.checkPendingMpPayment.
async function findPaymentByExternalReference(externalReference, { fetchImpl = fetch, timeoutMs = MP_TIMEOUT_MS } = {}) {
  assertConfigured();
  const url = `${MP_API_BASE}/v1/payments/search?external_reference=${encodeURIComponent(externalReference)}&sort=date_created&criteria=desc`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}` }, signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new DomainError('No se pudo consultar el pago con MercadoPago.', { status: 502, code: 'MP_FETCH_FAILED', details: { httpStatus: res.status } });
  }
  // Un mismo link puede tener varios intentos. Antes se miraba sólo el más
  // nuevo y un rechazo tapaba un aprobado (5.36): manda el aprobado, después
  // el que está en curso y recién después el más nuevo.
  const results = json.results || [];
  const approved = results.filter((r) => r.status === 'approved');
  const found = approved[0] || results.find((r) => MP_IN_COURSE.has(r.status)) || results[0];
  if (!found) return null;
  const shape = (r) => ({
    id: String(r.id),
    status: r.status,
    statusDetail: r.status_detail,
    externalReference: r.external_reference,
    amount: r.transaction_amount,
    currency: r.currency_id,
    createdAt: r.date_created,
  });
  // Otros aprobados del mismo link (pagado más de una vez): sólo si los hay.
  return approved.length > 1 ? { ...shape(found), otherApproved: approved.slice(1).map(shape) } : shape(found);
}

/** Link de un checkout ya creado (para volver a usarlo en vez de abrir otro cobro). */
async function getCheckout(preferenceId, { fetchImpl = fetch } = {}) {
  assertConfigured();
  const res = await fetchImpl(`${MP_API_BASE}/checkout/preferences/${encodeURIComponent(preferenceId)}`, {
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}` }, signal: AbortSignal.timeout(MP_TIMEOUT_MS),
  });
  const json = await res.json();
  if (!res.ok || !json.init_point) {
    throw new DomainError('No se pudo recuperar el link de pago.', { status: 502, code: 'MP_FETCH_FAILED' });
  }
  return { initPoint: json.init_point };
}

/** Vence un link para que no se pueda (volver a) pagar. */
async function expireCheckout(preferenceId, { fetchImpl = fetch } = {}) {
  assertConfigured();
  const res = await fetchImpl(`${MP_API_BASE}/checkout/preferences/${encodeURIComponent(preferenceId)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expires: true, expiration_date_to: new Date().toISOString() }),
    signal: AbortSignal.timeout(MP_TIMEOUT_MS),
  });
  if (!res.ok) throw new DomainError('No se pudo vencer el link de pago.', { status: 502, code: 'MP_EXPIRE_FAILED' });
}

async function refund(mpPaymentId, amount, { fetchImpl = fetch } = {}) {
  assertConfigured();
  const res = await fetchImpl(`${MP_API_BASE}/v1/payments/${mpPaymentId}/refunds`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(amount != null ? { amount: Number(amount) } : {}),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new DomainError('MercadoPago rechazó la devolución.', { status: 502, code: 'MP_REFUND_FAILED', details: { mpResponse: json } });
  }
  return { providerRef: String(json.id), status: json.status };
}

// Fórmula verificada contra la documentación oficial de MercadoPago (y ya
// probada en producción por el sistema de asistencia):
//   manifest = "id:{dataId};request-id:{xRequestId};ts:{ts};"
//   HMAC-SHA256 hex del manifest con el webhook secret, comparado en
//   tiempo constante contra el v1 del header x-signature.
function verifyWebhookSignature({ xSignature, xRequestId, dataId, secret }) {
  if (!xSignature || !xRequestId || !dataId || !secret) return false;
  const parts = Object.fromEntries(
    xSignature.split(',').map((p) => {
      const [k, v] = p.split('=');
      return [k?.trim(), v?.trim()];
    })
  );
  const { ts, v1 } = parts;
  if (!ts || !v1) return false;

  const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(v1, 'hex');
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

module.exports = { createCheckout, getCheckout, expireCheckout, fetchPaymentStatus, findPaymentByExternalReference, refund, verifyWebhookSignature, MP_CURRENCY, PROVIDER: 'MERCADOPAGO' };
