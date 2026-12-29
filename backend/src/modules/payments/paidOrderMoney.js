const pool = require('../../db');
const { ConflictError } = require('../../errors');
const { toCents, fromCents } = require('../catalog/pricing');
const repo = require('./payments.repository');
const tablesRepo = require('../tables/tables.repository');
const ordersRepo = require('../orders/orders.repository');
const { SETTLED_LIKE } = require('./payment.stateMachine');

// Pedido de mesa YA PAGADO que se cancela o se achica (KNOWN_ISSUES 5.63). La
// cuenta de la mesa es una sola: al bajar el total, esa plata pasaba a cubrir lo
// que debía otra persona. Si alguien más debe, sale de la cuenta y queda entera
// como devolución pendiente en Conciliación; nada se devuelve solo. Si nadie
// debe, no se toca nada: la mesa figura «cobrada de más», como siempre.
//
// Orden de bloqueo: pagos → mesa → pedido, el mismo de los cobros. Por eso el
// que llama usa `lockPayments` ANTES de bloquear la mesa.

const applies = (order) => !!order.session_id && order.payment_status === 'PAID';

// Los pagos que pudieron cubrir ese pedido. Se leen antes de la transacción.
async function findPayments(tenantId, order) {
  if (!applies(order)) return null;
  const [rows] = await pool.query(
    'SELECT id FROM payments WHERE tenant_id = :tenantId AND session_id = :sessionId ORDER BY id',
    { tenantId, sessionId: order.session_id }
  );
  return rows.map((r) => r.id);
}
async function lockPayments(tenantId, ids, conn) {
  const locked = [];
  for (const id of ids ?? []) locked.push(await repo.lockPayment(tenantId, id, conn));
  return locked;
}

// Lo cobraron (o lo devolvieron) mientras se tocaba el botón: lo que la persona
// vio ya no vale, y sin el motivo quedaría cancelado y pagado sin rastro.
function assertSamePayment(before, fresh) {
  if (before.payment_status !== fresh.payment_status) {
    throw new ConflictError('Recién cambió el pago de este pedido. Mirá cómo quedó y probá de nuevo.', { code: 'ORDER_CHANGED' });
  }
}

// REFUNDED: Mercado Pago avisó que lo devolvió pero acá no se anotó; esa plata
// sigue sumada en la cuenta y tampoco puede pagar lo de otro.
const usable = (p) => SETTLED_LIKE.has(p.status) || p.status === 'REFUNDED';
const isOwn = (p, order) => p.kind === 'SESSION_INDIVIDUAL' && !!order.participant_id && p.participant_id === order.participant_id;
async function freeCents(tenantId, p, conn) {
  const cr = await repo.creditOf(tenantId, p.id, conn);
  return Math.max(0, toCents(cr.captured) - toCents(cr.refunded) - toCents(cr.pending));
}

// Cuánta plata no corresponde a ningún pedido marcado pagado: en toda la mesa, y
// de lo que esa persona pagó por su cuenta (`own`). Lo segundo hace falta cuando
// a un pedido pagado de otro le agregaron algo: en la mesa parece que no sobra.
async function loose(tenantId, order, payments, conn) {
  const [[r]] = await conn.query(
    `SELECT s.paid_amount AS paid, COALESCE(SUM(o.total), 0) AS covered,
            COALESCE(SUM(IF(o.participant_id = :participantId, o.total, 0)), 0) AS mine
       FROM table_sessions s LEFT JOIN orders o ON o.tenant_id = s.tenant_id AND o.session_id = s.id AND o.payment_status = 'PAID'
            AND o.status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED')
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId GROUP BY s.id, s.paid_amount`,
    { tenantId, sessionId: order.session_id, participantId: order.participant_id ?? null }
  );
  let ownPaid = 0;
  for (const p of payments) if (usable(p) && isOwn(p, order)) ownPaid += await freeCents(tenantId, p, conn);
  return { table: Math.max(0, toCents(r.paid) - toCents(r.covered)), own: Math.max(0, ownPaid - toCents(r.mine)) };
}

const FROM_ORDER = /^Se (canceló un pedido|sacó algo de un pedido)/;
const isFromOrder = (reason) => FROM_ORDER.test(reason ?? '');
async function describe(tenantId, order, { cancelled, reason }, conn) {
  const [[p]] = order.participant_id
    ? await conn.query('SELECT display_name AS name FROM session_participants WHERE tenant_id = :tenantId AND id = :id', { tenantId, id: order.participant_id })
    : [[]];
  const what = `${cancelled ? 'Se canceló un pedido' : 'Se sacó algo de un pedido'}${p?.name ? ` de ${p.name}` : ''} que ya estaba pago.`;
  // El que pidió no siempre es el que pagó.
  return (own) => `${what}${own ? '' : ' Lo pagó otra persona o se pagó la mesa junta: confirmá a quién.'}${reason ? ` Motivo: ${reason}` : ''}`.slice(0, 300);
}

// Primero el pago propio de esa persona, después los de toda la mesa y recién al
// final los de otro. Dentro de cada grupo, el primero posterior al pedido.
function byOwner(order) {
  const rank = (p) => (isOwn(p, order) ? 0 : p.kind !== 'SESSION_INDIVIDUAL' ? 1 : 2);
  const older = (p) => (order.ordered_at && p.created_at < order.ordered_at ? 1 : 0);
  return (a, b) => rank(a) - rank(b) || older(a) - older(b) || a.id - b.id;
}

// De qué pagos pudo salir la plata de ese pedido, con el tope de cada uno.
//  - Los suyos.
//  - Los de toda la mesa o en partes, sólo si el primer cobro posterior al pedido
//    fue de ésos y no uno suyo: si lo pagó él, esa otra plata es de los demás.
//  - Lo que otro pagó por su cuenta no se toca, salvo la parte que alguien ya
//    decidió usar en la mesa («Usar para lo que falta»).
async function sources(tenantId, order, payments, conn) {
  const [rows] = await conn.query(
    `SELECT r.payment_id AS id, SUM(r.amount) AS used FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE p.tenant_id = :tenantId AND p.session_id = :sessionId AND r.status = 'APPLIED' GROUP BY r.payment_id`,
    { tenantId, sessionId: order.session_id }
  );
  const used = new Map(rows.map((r) => [r.id, toCents(r.used)]));
  const others = (p) => p.kind === 'SESSION_INDIVIDUAL' && !isOwn(p, order);
  const first = payments.find((p) => usable(p) && !others(p) && !(order.ordered_at && p.created_at < order.ordered_at));
  const paidIt = !!first && isOwn(first, order);
  return payments.filter(usable).sort(byOwner(order)).map((p) => {
    const own = isOwn(p, order);
    if (own || (!others(p) && !paidIt)) return { p, own, max: Infinity, first: paidIt && p === first };
    return { p, own, max: used.get(p.id) ?? 0 };
  }).filter((x) => x.max > 0);
}

// Corre con el total de la mesa YA recalculado y antes de actualizar su estado.
// `before` es `loose` de antes del cambio. Devuelve los centavos que quedaron
// para devolver.
async function release(tenantId, order, payments, before, info, conn) {
  const sessionId = order.session_id;
  const session = await tablesRepo.lockSession(tenantId, sessionId, conn);
  const paid = toCents(session.paid_amount);
  const now = await loose(tenantId, order, payments, conn);
  const ownFreed = Math.max(0, now.own - before.own);
  const freed = Math.min(paid, Math.max(now.table - before.table, ownFreed));
  if (freed <= 0) return 0;
  // De sus propios pagos, sólo lo que quedó suelto: el resto cubre otros pedidos
  // suyos. Pero si ese pedido lo pagó él, ese pago lo cubrió seguro, aunque otro
  // pedido suyo se haya cobrado después con «toda la mesa» o en partes.
  const from = await sources(tenantId, order, payments, conn);
  const paidBy = from.find((x) => x.first);
  const takes = [];
  let left = freed;
  let ownLeft = Math.max(ownFreed, paidBy ? Math.min(freed, await freeCents(tenantId, paidBy.p, conn)) : 0);
  for (const { p, own, max } of from) {
    const take = Math.min(left, own ? ownLeft : max, await freeCents(tenantId, p, conn));
    if (take <= 0) continue;
    takes.push({ id: p.id, own, take });
    left -= take;
    if (own) ownLeft -= take;
  }
  const released = freed - left;
  if (released <= 0) return 0;
  // Si el único que debe es él mismo (o es todo una cuenta cargada por el
  // personal, sin personas), se le descuenta de lo suyo, como siempre.
  const unpaid = await ordersRepo.unpaidByParticipant(tenantId, sessionId, conn);
  const mine = toCents(unpaid.get(order.participant_id ?? null) || 0);
  if (toCents(session.total_amount) - (paid - released) - mine <= 0) return 0;
  const reason = await describe(tenantId, order, info, conn);
  for (const t of takes) {
    await repo.createRefund(tenantId, t.id, { amount: fromCents(t.take), status: 'PENDING', reason: reason(t.own), createdBy: info.actorId ?? null }, conn);
  }
  await tablesRepo.setSessionAmounts(tenantId, sessionId, fromCents(paid - released), conn);
  // Ya no hay plata puesta en ese pedido: si siguiera «pagado», figuraría dos
  // veces para devolver.
  if (info.cancelled) await ordersRepo.setOrderPaymentStatus(tenantId, order.id, 'UNPAID', conn);
  return released;
}

module.exports = { findPayments, lockPayments, assertSamePayment, loose, release, isFromOrder };
