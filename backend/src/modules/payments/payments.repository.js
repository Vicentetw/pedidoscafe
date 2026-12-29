const { ulid } = require('ulid');
const pool = require('../../db');

// Repo de payments / allocations / transactions / refunds / webhook events.
// tenantId primero; todo WHERE lo lleva.

const PAYMENT_COLS = `id, public_id, tenant_id, branch_id, session_id, order_id, kind, provider,
  method_detail, amount, tip_amount, currency, status, status_detail, external_reference,
  provider_ref, cash_session_id, participant_id, created_by, created_at, updated_at`;

async function createPayment(tenantId, d, conn = pool) {
  const publicId = ulid();
  const externalReference = `pay_${publicId}`;
  const [r] = await conn.query(
    `INSERT INTO payments (public_id, tenant_id, branch_id, session_id, order_id, kind, provider,
        amount, tip_amount, currency, status, external_reference, cash_session_id, participant_id, created_by)
     VALUES (:publicId, :tenantId, :branchId, :sessionId, :orderId, :kind, :provider,
        :amount, :tipAmount, :currency, :status, :externalReference, :cashSessionId, :participantId, :createdBy)`,
    {
      publicId, tenantId, branchId: d.branchId, sessionId: d.sessionId ?? null, orderId: d.orderId ?? null,
      kind: d.kind, provider: d.provider, amount: d.amount, tipAmount: d.tipAmount ?? 0, currency: d.currency ?? 'ARS',
      status: d.status ?? 'CREATED', externalReference, cashSessionId: d.cashSessionId ?? null,
      participantId: d.participantId ?? null, createdBy: d.createdBy ?? null,
    }
  );
  return { id: r.insertId, publicId, externalReference };
}
async function findPayment(tenantId, id, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id });
  return row || null;
}
async function findPaymentByExternalRef(externalReference, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE external_reference = :externalReference`, { externalReference });
  return row || null;
}
async function findPaymentByProviderRef(providerRef, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE provider_ref = :providerRef`, { providerRef });
  return row || null;
}
// Pagos de MercadoPago todavía en curso (CREATED/PENDING) creados hace más
// de `minMinutes`, de TODAS las empresas (lo usa el job de vencimiento; cada
// fila lleva su tenant y sucursal, y el plazo real se mira por sucursal).
async function listStaleMpPayments(minMinutes, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, tenant_id, branch_id, status, external_reference,
            TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS age_minutes
       FROM payments
      WHERE provider = 'MERCADOPAGO' AND status IN ('CREATED','PENDING')
        AND created_at < NOW() - INTERVAL :minMinutes MINUTE
      ORDER BY id
      LIMIT 500`,
    { minMinutes }
  );
  return rows;
}
// Todos los links de MP de la mesa que no figuran pagados, del más viejo al más
// nuevo: los que están en curso y los resueltos cuyo link pudo seguir vivo.
async function listSessionMpLinks(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT ${PAYMENT_COLS}, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_seconds FROM payments
      WHERE tenant_id = :tenantId AND session_id = :sessionId AND provider = 'MERCADOPAGO'
        AND (status IN ('CREATED','PENDING') OR (status IN ('REJECTED','EXPIRED','CANCELLED') AND provider_ref IS NOT NULL))
      ORDER BY id`,
    { tenantId, sessionId }
  );
  return rows;
}
async function lockPayment(tenantId, id, conn) {
  const [[row]] = await conn.query(`SELECT ${PAYMENT_COLS} FROM payments WHERE tenant_id = :tenantId AND id = :id FOR UPDATE`, { tenantId, id });
  return row || null;
}
// `from`/`to` filtran por created_at (fecha o datetime, inclusive de los
// dos extremos) — con esto alcanza para "los pagos de hoy" o de un rango.
// `limit`/`offset` paginan: con cientos de pagos por día, un LIMIT fijo sin
// offset se quedaba corto y sin forma de ver el resto (encontrado en la
// ronda de aceptación real con el usuario).
function paymentsWhere({ sessionId, orderId, branchId, status, from, to }) {
  const where = ['tenant_id = :tenantId'];
  const p = {};
  if (sessionId) { where.push('session_id = :sessionId'); p.sessionId = sessionId; }
  if (orderId) { where.push('order_id = :orderId'); p.orderId = orderId; }
  if (branchId) { where.push('branch_id = :branchId'); p.branchId = branchId; }
  if (status) { where.push('status = :status'); p.status = status; }
  if (from) { where.push('created_at >= :from'); p.from = from; }
  if (to) { where.push('created_at <= :to'); p.to = to; }
  return { where, p };
}
async function listPayments(tenantId, filters = {}, conn = pool) {
  const { limit = 50, offset = 0 } = filters;
  const { where, p } = paymentsWhere(filters);
  p.tenantId = tenantId;
  p.limit = Number(limit);
  p.offset = Number(offset);
  const [rows] = await conn.query(
    // created_by_name (2026-12-07, "¿queda registrado quién cobró?"): nombre
    // de quien cobró, o el principio de su correo; null si pagó el comensal online.
    `SELECT ${PAYMENT_COLS},
            (SELECT COALESCE(NULLIF(u.display_name, ''), SUBSTRING_INDEX(u.email, '@', 1)) FROM app_users u WHERE u.id = payments.created_by) AS created_by_name
       FROM payments WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT :limit OFFSET :offset`,
    p
  );
  return rows;
}
async function countPayments(tenantId, filters = {}, conn = pool) {
  const { where, p } = paymentsWhere(filters);
  p.tenantId = tenantId;
  const [[row]] = await conn.query(`SELECT COUNT(*) AS n FROM payments WHERE ${where.join(' AND ')}`, p);
  return row.n;
}
// Links de MP que no figuran pagados, de todas las empresas (los mira el
// servidor solo): los pendientes del último día y los rechazados, vencidos o
// cancelados hace menos de una hora, porque el link pudo seguir vivo. Tope por
// empresa: una con mucho movimiento no tapa a las demás.
async function listRecentMpLinks(heldPrefix, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, tenant_id, status_detail, external_reference, age_seconds FROM (
       SELECT id, tenant_id, status_detail, external_reference, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_seconds,
              ROW_NUMBER() OVER (PARTITION BY tenant_id ORDER BY id DESC) AS n
         FROM payments
        WHERE provider = 'MERCADOPAGO' AND provider_ref IS NOT NULL
          AND created_at > NOW() - INTERVAL 1 DAY
          AND (status = 'PENDING' OR (status IN ('REJECTED','EXPIRED','CANCELLED') AND updated_at > NOW() - INTERVAL 1 HOUR
               AND COALESCE(status_detail, '') NOT LIKE CONCAT(:heldPrefix, '%')))
     ) x WHERE n <= 200`,
    { heldPrefix }
  );
  return rows;
}
// Los links de MP de un pedido de mostrador (como listSessionMpLinks, por pedido).
async function listOrderMpLinks(tenantId, orderId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT ${PAYMENT_COLS}, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_seconds FROM payments
      WHERE tenant_id = :tenantId AND order_id = :orderId AND provider = 'MERCADOPAGO'
        AND (status IN ('CREATED','PENDING') OR (status IN ('REJECTED','EXPIRED','CANCELLED') AND provider_ref IS NOT NULL))
      ORDER BY id`,
    { tenantId, orderId }
  );
  return rows;
}

async function setPaymentStatus(tenantId, id, status, { statusDetail, providerRef } = {}, conn = pool) {
  const f = ['status = :status'];
  const p = { tenantId, id, status };
  if (statusDetail !== undefined) { f.push('status_detail = :statusDetail'); p.statusDetail = statusDetail; }
  if (providerRef !== undefined) { f.push('provider_ref = :providerRef'); p.providerRef = providerRef; }
  await conn.query(`UPDATE payments SET ${f.join(', ')} WHERE tenant_id = :tenantId AND id = :id`, p);
}

async function addAllocation(tenantId, paymentId, d, conn = pool) {
  await conn.query(
    `INSERT INTO payment_allocations (tenant_id, payment_id, order_id, order_item_id, participant_id, amount)
     VALUES (:tenantId, :paymentId, :orderId, :orderItemId, :participantId, :amount)`,
    { tenantId, paymentId, orderId: d.orderId ?? null, orderItemId: d.orderItemId ?? null, participantId: d.participantId ?? null, amount: d.amount }
  );
}
async function listAllocations(tenantId, paymentId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT order_id, order_item_id, participant_id, amount FROM payment_allocations WHERE tenant_id = :tenantId AND payment_id = :paymentId`,
    { tenantId, paymentId }
  );
  return rows;
}
// Suma pagada por participante (sólo pagos APPROVED/SETTLED/PARTIALLY_REFUNDED),
// sin lo que de ese pago ya se devolvió o espera devolución: esa plata no está en
// la cuenta y, si se contara, no se le podría cobrar lo que pida después (5.63).
async function paidByParticipant(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT pa.participant_id, SUM(LEAST(pa.amount, GREATEST(0,
              GREATEST(p.amount, COALESCE((SELECT SUM(tx.amount) FROM payment_transactions tx WHERE tx.payment_id = p.id AND tx.type = 'CAPTURE'), 0))
              - COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.payment_id = p.id AND r.status IN ('APPROVED','PENDING')), 0)))) AS paid
       FROM payment_allocations pa
       JOIN payments p ON p.id = pa.payment_id
      WHERE p.tenant_id = :tenantId AND p.session_id = :sessionId
        AND p.status IN ('APPROVED','SETTLED','PARTIALLY_REFUNDED') AND pa.participant_id IS NOT NULL
      GROUP BY pa.participant_id`,
    { tenantId, sessionId }
  );
  return new Map(rows.map((r) => [r.participant_id, Number(r.paid)]));
}

async function addTransaction(tenantId, paymentId, d, conn = pool) {
  await conn.query(
    `INSERT INTO payment_transactions (tenant_id, payment_id, type, provider_txn_id, amount, status, raw_json)
     VALUES (:tenantId, :paymentId, :type, :providerTxnId, :amount, :status, CAST(:raw AS JSON))`,
    { tenantId, paymentId, type: d.type, providerTxnId: d.providerTxnId ?? null, amount: d.amount, status: d.status ?? null, raw: JSON.stringify(d.raw ?? null) }
  );
}
async function listTransactions(tenantId, paymentId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT type, provider_txn_id, amount, status, created_at FROM payment_transactions
      WHERE tenant_id = :tenantId AND payment_id = :paymentId ORDER BY created_at`,
    { tenantId, paymentId }
  );
  return rows;
}

async function hasProviderTxn(tenantId, paymentId, providerTxnId, conn = pool, { onlyCapture = false } = {}) {
  const [[row]] = await conn.query(
    `SELECT 1 AS x FROM payment_transactions WHERE tenant_id = :tenantId AND payment_id = :paymentId AND provider_txn_id = :providerTxnId
      ${onlyCapture ? "AND type = 'CAPTURE'" : ''} LIMIT 1`,
    { tenantId, paymentId, providerTxnId }
  );
  return !!row;
}

// -------- webhook idempotency
async function findWebhookEvent(mpNotificationId, conn = pool) {
  const [[row]] = await conn.query(`SELECT id, processed_at FROM mp_webhook_events WHERE mp_notification_id = :id`, { id: mpNotificationId });
  return row || null;
}
async function insertWebhookEvent(mpNotificationId, { topic, resourceId, signatureOk, payload }, conn = pool) {
  const [r] = await conn.query(
    `INSERT INTO mp_webhook_events (mp_notification_id, topic, resource_id, signature_ok, payload_json)
     VALUES (:id, :topic, :resourceId, :signatureOk, CAST(:payload AS JSON))`,
    { id: mpNotificationId, topic: topic ?? null, resourceId: resourceId ?? null, signatureOk: signatureOk ? 1 : 0, payload: JSON.stringify(payload ?? null) }
  );
  return r.insertId;
}
async function markWebhookProcessed(id, conn = pool) {
  await conn.query(`UPDATE mp_webhook_events SET processed_at = CURRENT_TIMESTAMP(3) WHERE id = :id`, { id });
}

// -------- refunds
async function createRefund(tenantId, paymentId, d, conn = pool) {
  const [r] = await conn.query(
    `INSERT INTO refunds (tenant_id, payment_id, amount, reason, status, provider_ref, created_by)
     VALUES (:tenantId, :paymentId, :amount, :reason, :status, :providerRef, :createdBy)`,
    { tenantId, paymentId, amount: d.amount, reason: d.reason ?? null, status: d.status ?? 'APPROVED', providerRef: d.providerRef ?? null, createdBy: d.createdBy ?? null }
  );
  return r.insertId;
}
async function sumRefunded(tenantId, paymentId, conn = pool) {
  const [[{ s }]] = await conn.query(
    `SELECT COALESCE(SUM(amount),0) s FROM refunds WHERE tenant_id = :tenantId AND payment_id = :paymentId AND status = 'APPROVED'`,
    { tenantId, paymentId }
  );
  return Number(s);
}

// Plata que entró por un pago y sigue contando en la cuenta: lo capturado
// (puede haber dos cobros en el mismo link) menos lo ya devuelto y menos lo que
// sobró y espera devolución, que nunca se sumó a la cuenta.
async function creditOf(tenantId, paymentId, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT GREATEST(p.amount, COALESCE((SELECT SUM(tx.amount) FROM payment_transactions tx WHERE tx.payment_id = p.id AND tx.type = 'CAPTURE'), 0)) AS captured,
            COALESCE((SELECT SUM(x.amount) FROM refunds x WHERE x.payment_id = p.id AND x.status = 'APPROVED'), 0) AS refunded,
            COALESCE((SELECT SUM(x.amount) FROM refunds x WHERE x.payment_id = p.id AND x.status = 'PENDING'), 0) AS pending
       FROM payments p WHERE p.tenant_id = :tenantId AND p.id = :paymentId`,
    { tenantId, paymentId }
  );
  return r;
}
// Mercado Pago avisó que devolvió una operación que ya había entrado: queda el
// dato (una vez por operación) para avisar en Conciliación. No cambia montos.
async function noteMpMoneyBack(tenantId, paymentId, providerTxnId, conn) {
  await conn.query(
    `INSERT INTO payment_transactions (tenant_id, payment_id, type, provider_txn_id, amount, status)
     SELECT t.tenant_id, t.payment_id, 'REFUND', t.provider_txn_id, -t.amount, 'mp_money_back'
       FROM payment_transactions t
      WHERE t.tenant_id = :tenantId AND t.payment_id = :paymentId AND t.provider_txn_id = :providerTxnId AND t.type = 'CAPTURE'
        AND NOT EXISTS (SELECT 1 FROM payment_transactions x WHERE x.payment_id = t.payment_id
              AND x.provider_txn_id = t.provider_txn_id AND x.status = 'mp_money_back')
      ORDER BY t.id LIMIT 1`,
    { tenantId, paymentId, providerTxnId: String(providerTxnId) }
  );
}
// Un pago retenido por otro monto: ¿ya se anotó su devolución en Conciliación?
async function heldRefundSettled(tenantId, paymentId, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT SUM(status = 'APPROVED') AS done, SUM(status = 'PENDING') AS pending FROM refunds WHERE tenant_id = :tenantId AND payment_id = :paymentId`,
    { tenantId, paymentId }
  );
  return Number(r.done) > 0 && Number(r.pending) === 0;
}

// Lo que dice el aviso «💳 Mesa 5: pagaron $ X» del personal (5.39). Sólo lectura.
async function approvedNotice(tenantId, paymentId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT p.amount, p.session_id AS sessionId, p.order_id AS orderId, p.branch_id AS branchId,
            t.code AS tableCode, s.waiter_user_id AS waiterUserId,
            IF((SELECT COUNT(*) FROM branches x WHERE x.tenant_id = p.tenant_id) > 1, b.name, NULL) AS branchName,
            CASE WHEN s.id IS NULL THEN NULL ELSE GREATEST(s.total_amount - s.paid_amount, 0) END AS remaining,
            (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r
              WHERE r.tenant_id = p.tenant_id AND r.payment_id = p.id AND r.status = 'PENDING') AS excess
       FROM payments p
       LEFT JOIN branches b ON b.id = p.branch_id AND b.tenant_id = p.tenant_id
       LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
       LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = p.tenant_id
      WHERE p.tenant_id = :tenantId AND p.id = :paymentId`,
    { tenantId, paymentId }
  );
  return row || null;
}

module.exports = {
  creditOf, noteMpMoneyBack, heldRefundSettled,
  listStaleMpPayments, listSessionMpLinks, listOrderMpLinks, listRecentMpLinks, hasProviderTxn,
  createPayment, findPayment, findPaymentByExternalRef, findPaymentByProviderRef, lockPayment, listPayments, countPayments, setPaymentStatus,
  addAllocation, listAllocations, paidByParticipant,
  addTransaction, listTransactions,
  findWebhookEvent, insertWebhookEvent, markWebhookProcessed,
  createRefund, sumRefunded, approvedNotice,
};
