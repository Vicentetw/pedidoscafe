const { ulid } = require('ulid');
const pool = require('../../db');

// Repo de orders / order_items / order_item_modifiers / order_events.
// tenantId primero; todo WHERE lo lleva.

const ORDER_COLS = `id, public_id, tenant_id, branch_id, session_id, participant_id, customer_id, channel,
  status, payment_status, priority, subtotal, discount_total, tax_total, tip_total, total, currency,
  note, created_by_kind, created_by, ordered_at, ready_at, delivered_at, completed_at, cancelled_at, cancel_reason, created_at, held_at`;

async function createOrder(tenantId, d, conn = pool) {
  const publicId = ulid();
  const [r] = await conn.query(
    `INSERT INTO orders (public_id, tenant_id, branch_id, session_id, participant_id, customer_id, channel, status,
        currency, note, created_by_kind, created_by)
     VALUES (:publicId, :tenantId, :branchId, :sessionId, :participantId, :customerId, :channel, 'DRAFT',
        :currency, :note, :createdByKind, :createdBy)`,
    {
      publicId, tenantId, branchId: d.branchId, sessionId: d.sessionId ?? null,
      participantId: d.participantId ?? null, customerId: d.customerId ?? null, channel: d.channel, currency: d.currency ?? 'ARS',
      note: d.note ?? null, createdByKind: d.createdByKind, createdBy: d.createdBy ?? null,
    }
  );
  return { id: r.insertId, publicId };
}

// Topes del comensal (5.31 #1). Se cuentan con la mesa bloqueada.
// Cuenta lo que nunca llegó a la cocina (accepted_at vacío) y todo lo cancelado,
// también lo que se mandó y se canceló.
// `table` cuenta a toda la mesa, también a quienes ya se fueron.
async function countUnsentItems(tenantId, sessionId, participantId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT COUNT(*) AS inTable,
            COALESCE(SUM(o.participant_id = :participantId AND o.status IN ('DRAFT','REJECTED_STOCK')), 0) AS mine,
            COALESCE(SUM(o.participant_id = :participantId AND o.status IN ('DRAFT','REJECTED_STOCK') AND o.held_at IS NOT NULL), 0) AS held,
            COALESCE(SUM(o.participant_id = :participantId AND o.status = 'REJECTED_STOCK' AND o.held_at IS NULL), 0) AS rejected
       FROM orders o JOIN order_items i ON i.order_id = o.id
      WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId AND (o.accepted_at IS NULL OR o.status = 'CANCELLED')`,
    { tenantId, sessionId, participantId }
  );
  return { table: Number(row.inTable), mine: Number(row.mine), held: Number(row.held), rejected: Number(row.rejected) };
}
async function countUnsentOrders(tenantId, sessionId, participantId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT COUNT(*) AS inTable, COALESCE(SUM(participant_id = :participantId), 0) AS mine
       FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId AND (accepted_at IS NULL OR status = 'CANCELLED')`,
    { tenantId, sessionId, participantId }
  );
  return { table: Number(row.inTable), mine: Number(row.mine) };
}

async function findOrder(tenantId, id, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${ORDER_COLS} FROM orders WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id });
  return row || null;
}
async function findOrderByPublicId(tenantId, publicId, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${ORDER_COLS} FROM orders WHERE tenant_id = :tenantId AND public_id = :publicId`, { tenantId, publicId });
  return row || null;
}
// Sólo para rutas públicas de seguimiento (sin sesión de staff todavía
// resuelta): el public_id (ULID) ES la credencial, igual que un token de QR
// — se busca sin tenantId porque el tenant recién se conoce a partir de acá.
async function findByPublicIdAny(publicId, conn = pool) {
  const [[row]] = await conn.query(`SELECT ${ORDER_COLS} FROM orders WHERE public_id = :publicId`, { publicId });
  return row || null;
}
async function lockOrder(tenantId, id, conn) {
  const [[row]] = await conn.query(`SELECT ${ORDER_COLS} FROM orders WHERE tenant_id = :tenantId AND id = :id FOR UPDATE`, { tenantId, id });
  return row || null;
}

async function listOrders(tenantId, { branchId, sessionId, status, participantId, limit = 100 } = {}, conn = pool) {
  const where = ['o.tenant_id = :tenantId'];
  const p = { tenantId, limit: Number(limit) };
  if (branchId) { where.push('o.branch_id = :branchId'); p.branchId = branchId; }
  if (sessionId) { where.push('o.session_id = :sessionId'); p.sessionId = sessionId; }
  if (participantId) { where.push('o.participant_id = :participantId'); p.participantId = participantId; }
  if (status) { where.push('o.status = :status'); p.status = status; }
  const [rows] = await conn.query(
    `SELECT o.${ORDER_COLS.replace(/\s+/g, ' ')} FROM orders o WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT :limit`,
    p
  );
  return rows;
}

async function updateOrderStatus(tenantId, id, toStatus, stamps = {}, conn = pool) {
  const set = ['status = :toStatus'];
  const p = { tenantId, id, toStatus };
  for (const col of ['ordered_at', 'accepted_at', 'started_at', 'ready_at', 'delivered_at', 'completed_at', 'cancelled_at']) {
    if (stamps[col] === 'now') set.push(`${col} = CURRENT_TIMESTAMP`);
  }
  if (stamps.cancel_reason !== undefined) { set.push('cancel_reason = :cancelReason'); p.cancelReason = stamps.cancel_reason; }
  await conn.query(`UPDATE orders SET ${set.join(', ')} WHERE tenant_id = :tenantId AND id = :id`, p);
}
async function updateOrderPriority(tenantId, id, priority, conn = pool) {
  await conn.query(`UPDATE orders SET priority = :priority WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id, priority });
}
async function setOrderPaymentStatus(tenantId, id, paymentStatus, conn = pool) {
  await conn.query(`UPDATE orders SET payment_status = :paymentStatus WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id, paymentStatus });
}
// Total pedido (en operación) por participante de una sesión — para el
// saldo individual (ARQUITECTURA_V1 §10).
async function totalsByParticipant(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT participant_id, SUM(total) AS total FROM orders
      WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED')
        AND participant_id IS NOT NULL
      GROUP BY participant_id`,
    { tenantId, sessionId }
  );
  return new Map(rows.map((r) => [r.participant_id, Number(r.total)]));
}
// Lo que falta pagar según la marca de cada pedido, por persona (la clave
// null es lo que cargó el personal). Mismos estados que totalsByParticipant.
async function unpaidByParticipant(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT participant_id, SUM(total) AS total FROM orders
      WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED')
        AND payment_status <> 'PAID'
      GROUP BY participant_id`,
    { tenantId, sessionId }
  );
  return new Map(rows.map((r) => [r.participant_id, Number(r.total)]));
}
// Pedidos sin pagar confirmados hasta `until`, en orden (de una persona, o de toda la mesa).
async function listUnpaidUntil(tenantId, sessionId, participantId, until, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, total FROM orders
      WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND (:participantId IS NULL OR participant_id = :participantId)
        AND status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED')
        AND payment_status <> 'PAID'
        AND COALESCE(accepted_at, ordered_at, created_at) <= :until
      ORDER BY COALESCE(accepted_at, ordered_at, created_at), id`,
    { tenantId, sessionId, participantId: participantId ?? null, until }
  );
  return rows;
}
async function setOrderTotals(tenantId, id, t, conn = pool) {
  await conn.query(
    `UPDATE orders SET subtotal = :subtotal, discount_total = :discount, tax_total = :tax,
        tip_total = :tip, total = :total WHERE tenant_id = :tenantId AND id = :id`,
    { tenantId, id, subtotal: t.subtotal, discount: t.discount ?? 0, tax: t.tax ?? 0, tip: t.tip ?? 0, total: t.total }
  );
}
async function recomputeSessionTotal(tenantId, sessionId, conn = pool) {
  // total de la mesa = suma de totales de sus orders "en operación" o pagables.
  // FORCE INDEX: dentro de un UPDATE, MySQL bloquea cada pedido que recorre. Por
  // el índice de estado recorría pedidos de otras mesas y dos envíos simultáneos
  // chocaban (deadlock, 5.44). Por el de la mesa toca solo los suyos; suma lo mismo.
  await conn.query(
    `UPDATE table_sessions s
        SET s.total_amount = COALESCE((
          SELECT SUM(o.total) FROM orders o FORCE INDEX (idx_orders_session)
           WHERE o.session_id = s.id AND o.tenant_id = s.tenant_id
             AND o.status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED')
        ), 0)
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId`,
    { tenantId, sessionId }
  );
}

// -------- items
async function addItem(tenantId, orderId, d, conn = pool) {
  const [r] = await conn.query(
    `INSERT INTO order_items (tenant_id, order_id, product_id, category_id, variant_id, participant_id,
        name_snapshot, variant_snapshot, unit_price, qty, modifiers_total, line_total, age_check, note)
     VALUES (:tenantId, :orderId, :productId, :categoryId, :variantId, :participantId,
        :nameSnapshot, :variantSnapshot, :unitPrice, :qty, :modifiersTotal, :lineTotal, :ageCheck, :note)`,
    {
      // categoryId: la categoría del producto al agregarlo (5.7, migración 0016).
      tenantId, orderId, productId: d.productId, categoryId: d.categoryId ?? null, variantId: d.variantId ?? null, participantId: d.participantId ?? null,
      nameSnapshot: d.nameSnapshot, variantSnapshot: d.variantSnapshot ?? null, unitPrice: d.unitPrice, qty: d.qty,
      modifiersTotal: d.modifiersTotal, lineTotal: d.lineTotal,
      ageCheck: d.requiresAge ? 'REQUIRED' : 'NONE', note: d.note ?? null,
    }
  );
  if (d.modifiers && d.modifiers.length) {
    await conn.query(
      `INSERT INTO order_item_modifiers (tenant_id, order_item_id, modifier_id, name_snapshot, price_delta) VALUES ?`,
      [d.modifiers.map((m) => [tenantId, r.insertId, m.modifierId ?? null, m.nameSnapshot, m.priceDelta])]
    );
  }
  return r.insertId;
}
async function findItem(tenantId, orderId, itemId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id, order_id, product_id, variant_id, participant_id, name_snapshot, variant_snapshot,
            unit_price, qty, modifiers_total, line_total, station_id, kitchen_status, age_check, note
       FROM order_items WHERE tenant_id = :tenantId AND order_id = :orderId AND id = :itemId`,
    { tenantId, orderId, itemId }
  );
  return row || null;
}
async function listItems(tenantId, orderId, conn = pool) {
  const [items] = await conn.query(
    `SELECT id, order_id, product_id, variant_id, participant_id, name_snapshot, variant_snapshot,
            unit_price, qty, modifiers_total, line_total, station_id, kitchen_status, age_check, note
       FROM order_items WHERE tenant_id = :tenantId AND order_id = :orderId ORDER BY id`,
    { tenantId, orderId }
  );
  if (!items.length) return [];
  const [mods] = await conn.query(
    `SELECT oim.order_item_id, oim.modifier_id, oim.name_snapshot, oim.price_delta
       FROM order_item_modifiers oim
       JOIN order_items oi ON oi.id = oim.order_item_id
      WHERE oi.tenant_id = :tenantId AND oi.order_id = :orderId`,
    { tenantId, orderId }
  );
  const byItem = new Map();
  for (const m of mods) {
    if (!byItem.has(m.order_item_id)) byItem.set(m.order_item_id, []);
    byItem.get(m.order_item_id).push({ modifierId: m.modifier_id, name: m.name_snapshot, priceDelta: m.price_delta });
  }
  return items.map((i) => ({ ...i, modifiers: byItem.get(i.id) || [] }));
}
async function updateItemQty(tenantId, orderId, itemId, qty, unitPrice, modifiersTotal, lineTotal, conn = pool) {
  await conn.query(
    `UPDATE order_items SET qty = :qty, line_total = :lineTotal
      WHERE tenant_id = :tenantId AND order_id = :orderId AND id = :itemId`,
    { tenantId, orderId, itemId, qty, lineTotal }
  );
}
async function deleteItem(tenantId, orderId, itemId, conn = pool) {
  await conn.query(`DELETE FROM order_items WHERE tenant_id = :tenantId AND order_id = :orderId AND id = :itemId`, { tenantId, orderId, itemId });
}
async function setItemStation(tenantId, itemId, stationId, conn = pool) {
  await conn.query(`UPDATE order_items SET station_id = :stationId WHERE tenant_id = :tenantId AND id = :itemId`, { tenantId, itemId, stationId: stationId ?? null });
}
async function setItemKitchenStatus(tenantId, orderId, status, conn = pool) {
  await conn.query(`UPDATE order_items SET kitchen_status = :status WHERE tenant_id = :tenantId AND order_id = :orderId`, { tenantId, orderId, status });
}
async function setItemAgeCheck(tenantId, itemId, result, conn = pool) {
  await conn.query(`UPDATE order_items SET age_check = :result WHERE tenant_id = :tenantId AND id = :itemId`, { tenantId, itemId, result });
}
async function countUnresolvedAgeChecks(tenantId, orderId, conn = pool) {
  const [[{ n }]] = await conn.query(
    `SELECT COUNT(*) n FROM order_items WHERE tenant_id = :tenantId AND order_id = :orderId AND age_check = 'REQUIRED'`,
    { tenantId, orderId }
  );
  return n;
}

// -------- eventos de la máquina de estados
async function recordEvent(tenantId, orderId, fromStatus, toStatus, { actorKind = 'system', actorId = null, reason = null } = {}, conn = pool) {
  await conn.query(
    `INSERT INTO order_events (tenant_id, order_id, from_status, to_status, actor_kind, actor_id, reason)
     VALUES (:tenantId, :orderId, :fromStatus, :toStatus, :actorKind, :actorId, :reason)`,
    { tenantId, orderId, fromStatus, toStatus, actorKind, actorId, reason }
  );
}
async function listEvents(tenantId, orderId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT from_status, to_status, actor_kind, actor_id, reason, created_at
       FROM order_events WHERE tenant_id = :tenantId AND order_id = :orderId ORDER BY created_at`,
    { tenantId, orderId }
  );
  return rows;
}

// -------- primer pedido por QR esperando al mozo (5.31 #3)
async function markHeld(tenantId, orderId, conn = pool) {
  const [r] = await conn.query(
    'UPDATE orders SET held_at = CURRENT_TIMESTAMP WHERE tenant_id = :tenantId AND id = :orderId AND held_at IS NULL',
    { tenantId, orderId }
  );
  return r.affectedRows > 0;
}
async function listHeldOrders(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND status IN ('DRAFT','REJECTED_STOCK') AND held_at IS NOT NULL ORDER BY id`,
    { tenantId, sessionId }
  );
  return rows.map((r) => r.id);
}
// Un retenido que no pudo salir al confirmar (sin stock, sin ítems) vuelve a
// ser un borrador común: el cliente lo corrige y lo manda (ya va directo).
async function clearHeld(tenantId, orderId, conn = pool) {
  await conn.query('UPDATE orders SET held_at = NULL WHERE tenant_id = :tenantId AND id = :orderId', { tenantId, orderId });
}
// Nivel «Confirmar cada persona nueva»: ¿esta persona ya está aprobada? Sí si
// estaba en la mesa cuando el mozo la confirmó (approved_at, migración 0020)
// o si ya tiene algo mandado.
async function personApproved(tenantId, sessionId, participantId, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT (p.approved_at IS NOT NULL) AS was_there,
            EXISTS (SELECT 1 FROM orders o WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId
                      AND o.participant_id = :participantId AND o.status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED')) AS consumed
       FROM table_sessions s JOIN session_participants p ON p.session_id = s.id AND p.id = :participantId
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId`,
    { tenantId, sessionId, participantId }
  );
  // Persona que no está en esta mesa: ante la duda, se retiene.
  return !!r && (!!Number(r.was_there) || !!Number(r.consumed));
}
// Qué espera al mozo, por persona (para el aviso «qué pidió cada uno»).
async function heldDetail(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT o.id AS order_id, o.participant_id, p.public_id, COALESCE(p.nickname, p.display_name) AS name,
            oi.qty, oi.name_snapshot, oi.variant_snapshot
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN session_participants p ON p.id = o.participant_id
      WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId
        AND o.status IN ('DRAFT','REJECTED_STOCK') AND o.held_at IS NOT NULL
      ORDER BY o.id, oi.id`,
    { tenantId, sessionId }
  );
  return rows;
}
// Todo lo que la persona tiene sin mandar (retenido o a medio armar): al
// sacarla de la mesa se cancela entero, así no queda un borrador colgado.
async function listOpenDraftsOf(tenantId, sessionId, participantId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId AND participant_id = :participantId
        AND status IN ('DRAFT','REJECTED_STOCK') ORDER BY id`,
    { tenantId, sessionId, participantId }
  );
  return rows.map((r) => r.id);
}
// «Son de la mesa»: quedan aprobados (aunque su pedido no salga por stock).
// ids = null: todas las personas con algo retenido.
async function approveHeldPeople(tenantId, sessionId, ids, conn = pool) {
  if (Array.isArray(ids) && !ids.length) return;
  await conn.query(
    `UPDATE session_participants SET approved_at = CURRENT_TIMESTAMP
      WHERE tenant_id = :tenantId AND session_id = :sessionId AND approved_at IS NULL
        ${Array.isArray(ids) ? 'AND id IN (:ids)' : `AND id IN (SELECT o.participant_id FROM orders o WHERE o.tenant_id = :tenantId
              AND o.session_id = :sessionId AND o.status IN ('DRAFT','REJECTED_STOCK') AND o.held_at IS NOT NULL AND o.participant_id IS NOT NULL)`}`,
    { tenantId, sessionId, ids }
  );
}
async function listHeldOrdersOf(tenantId, sessionId, participantId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId AND participant_id = :participantId
        AND status IN ('DRAFT','REJECTED_STOCK') AND held_at IS NOT NULL ORDER BY id`,
    { tenantId, sessionId, participantId }
  );
  return rows.map((r) => r.id);
}
// ¿La cuenta ya tiene algo mandado a la operación? (las cuentas abiertas antes
// de este cambio no se retienen).
async function hasConsumedOrders(tenantId, sessionId, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT EXISTS (SELECT 1 FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED')) AS x`,
    { tenantId, sessionId }
  );
  return !!Number(r.x);
}

// -------- "otra persona pidiendo" (§9): borradores abiertos en una sesión
async function draftOrdersInSession(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT o.id, o.participant_id, p.display_name,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o LEFT JOIN session_participants p ON p.id = o.participant_id
      WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId AND o.status = 'DRAFT'`,
    { tenantId, sessionId }
  );
  return rows;
}

// «📋 Pedidos» del día (2026-12-17): resumen de todos los pedidos de la
// sucursal desde `sinceUtc` (medianoche local), con mesa, mozo y quién pidió.
// Sin cancelados vacíos; los borradores sólo si tienen algo.
async function listTodaySummary(tenantId, branchId, sinceUtc, conn = pool) {
  const [rows] = await conn.query(
    `SELECT o.id, o.public_id, o.channel, o.status, o.payment_status, o.total, o.session_id,
            o.created_at, o.ordered_at, o.ready_at, o.delivered_at,
            tb.code AS table_code, ts.waiter_user_id,
            -- La cuenta entera de la mesa: lo que falta es total − pagado (null en mostrador)
            ts.total_amount AS session_total, ts.paid_amount AS session_paid, ts.status AS session_status,
            -- Mandado por QR y esperando que el mozo confirme (5.31 #3)
            (o.status = 'DRAFT' AND o.held_at IS NOT NULL) AS held,
            COALESCE(NULLIF(u.display_name, ''), IF(u.id IS NULL, NULL, CONCAT('Usuario ', u.id))) AS waiter_name,
            COALESCE(NULLIF(sp.nickname, ''), sp.display_name) AS guest_name,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o
       LEFT JOIN table_sessions ts ON ts.id = o.session_id AND ts.tenant_id = o.tenant_id
       LEFT JOIN tables tb ON tb.id = ts.table_id AND tb.tenant_id = o.tenant_id
       LEFT JOIN app_users u ON u.id = ts.waiter_user_id AND u.tenant_id = o.tenant_id
       LEFT JOIN session_participants sp ON sp.id = o.participant_id AND sp.tenant_id = o.tenant_id
      WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.created_at >= :sinceUtc
      HAVING NOT (o.status = 'DRAFT' AND item_count = 0)
      ORDER BY o.created_at DESC
      LIMIT 500`,
    { tenantId, branchId, sinceUtc }
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [items] = await conn.query(
    `SELECT order_id, name_snapshot, qty FROM order_items WHERE tenant_id = ? AND order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    [tenantId, ...ids]
  );
  const by = new Map();
  for (const it of items) { if (!by.has(it.order_id)) by.set(it.order_id, []); by.get(it.order_id).push({ name: it.name_snapshot, qty: it.qty }); }
  return rows.map((r) => ({ ...r, items: by.get(r.id) || [] }));
}

module.exports = { countUnsentItems, countUnsentOrders,
  listTodaySummary,
  createOrder, findOrder, findOrderByPublicId, findByPublicIdAny, lockOrder, listOrders,
  updateOrderStatus, updateOrderPriority, setOrderPaymentStatus, totalsByParticipant, unpaidByParticipant, listUnpaidUntil, setOrderTotals, recomputeSessionTotal,
  addItem, findItem, listItems, updateItemQty, deleteItem,
  setItemStation, setItemKitchenStatus, setItemAgeCheck, countUnresolvedAgeChecks,
  recordEvent, listEvents, draftOrdersInSession, markHeld, listHeldOrders, hasConsumedOrders, clearHeld, personApproved, heldDetail, listHeldOrdersOf, listOpenDraftsOf, approveHeldPeople,
};
