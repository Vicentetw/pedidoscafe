const pool = require('../../db');
const { config } = require('../../config');
const repo = require('./payments.repository');
const tablesRepo = require('../tables/tables.repository');
const ordersRepo = require('../orders/orders.repository');
const sessionSM = require('../tables/tableSession.stateMachine');
const { assertTransition: assertPaymentTransition, canTransition: canPaymentTransition, SETTLED_LIKE } = require('./payment.stateMachine');
const { toCents, fromCents } = require('../catalog/pricing');
const { withTransaction } = require('../../withTransaction');
const { publish } = require('../../http/sse');
const { enqueue } = require('../../events/outbox');
const { writeAudit } = require('../../audit/audit');
const { NotFoundError, ConflictError, ValidationError } = require('../../errors');
const mpProvider = require('./providers/mercadopago.provider');
const onlinePayments = require('./onlinePayments');
const cashService = require('../cash/cash.service');
const cashRepo = require('../cash/cash.repository');
const loyaltyService = require('../loyalty/loyalty.service');
// El adapter de efectivo no tiene estado propio que consultar: liquida en
// el momento dentro de settleCashPayment(). Se deja documentado acá el
// contrato que comparte con mpProvider (createCheckout) por si el ajuste
// de cuenta pasa a necesitarlo (p. ej. imprimir un comprobante).
require('./providers/cash.provider');

// ============================================================ helpers
function assertPayable(session) {
  if (['CLOSED', 'FORCE_CLOSED'].includes(session.status)) {
    throw new ConflictError('Esta mesa ya está cerrada.');
  }
}

// Sube table_sessions hacia BILL_REQUESTED / PARTIALLY_PAID / PAID según el
// saldo. Corre DENTRO de la transacción que ya tiene la fila lockeada.
async function syncSessionStatus(tenantId, sessionId, conn) {
  const session = await tablesRepo.findSessionById(tenantId, sessionId, conn);
  let cur = session.status;
  const paid = toCents(session.paid_amount);
  const total = toCents(session.total_amount);
  // Devolvieron todo y sigue debiendo: que no quede como «pagada».
  const owesAgain = cur === 'PAID' && paid < total;
  const target = total > 0 && paid >= total ? 'PAID' : paid > 0 || owesAgain ? 'PARTIALLY_PAID' : null;
  // BILL_REQUESTED es sólo el paso de la máquina de estados para llegar a
  // un estado de pago. Antes se marcaba siempre, también al cambiar o
  // cancelar un pedido sin ningún pago, y el Salón mostraba "Pide la
  // cuenta" sin que nadie la pidiera (R12/T4). Ahora sólo si hay pago.
  if (target && ['OPEN', 'ORDERING', 'SERVING', 'ABANDONED'].includes(cur) && sessionSM.canTransition(cur, 'BILL_REQUESTED')) {
    await tablesRepo.setSessionStatus(tenantId, sessionId, 'BILL_REQUESTED', {}, conn);
    cur = 'BILL_REQUESTED';
  }
  if (target && target !== cur && sessionSM.canTransition(cur, target)) {
    await tablesRepo.setSessionStatus(tenantId, sessionId, target, {}, conn);
    cur = target;
  }
  return cur;
}

// Aplica un monto ya aprobado al saldo de la mesa. Recalcula el saldo
// FRESCO dentro de la transacción (la fila ya está lockeada por el
// llamador) — así dos pagos concurrentes nunca hacen que paid_amount
// supere total_amount (caso obligatorio 2). Si el monto igual se pasa
// (p. ej. dos aprobaciones de MercadoPago para el mismo saldo), el
// excedente NO se acredita — queda marcado para devolución.
async function applyApprovedAmount(tenantId, sessionId, amountCents, conn) {
  // FOR UPDATE también para LEER: una lectura común dentro de la transacción
  // puede ver la mesa como estaba antes de esperar el bloqueo, y el pago que
  // entró en ese momento se pisaba (5.42).
  const session = await tablesRepo.lockSession(tenantId, sessionId, conn);
  const total = toCents(session.total_amount);
  const before = toCents(session.paid_amount);
  let overpayCents = 0;
  let toApply = amountCents;
  if (before + amountCents > total) {
    overpayCents = before + amountCents - total;
    toApply = amountCents - overpayCents;
  }
  await tablesRepo.setSessionAmounts(tenantId, sessionId, fromCents(before + toApply), conn);
  const status = await syncSessionStatus(tenantId, sessionId, conn);
  return { appliedCents: toApply, overpayCents, sessionStatus: status };
}

async function settleCashPayment(tenantId, sessionId, paymentId, amountCents, conn, { cashSessionId, actorId } = {}) {
  await repo.setPaymentStatus(tenantId, paymentId, 'APPROVED', {}, conn);
  await repo.addTransaction(tenantId, paymentId, { type: 'CAPTURE', amount: fromCents(amountCents), status: 'approved' }, conn);
  if (cashSessionId) {
    await cashService.recordCashMovementForPayment(tenantId, cashSessionId, {
      type: 'SALE', amount: fromCents(amountCents), paymentId, actorUserId: actorId ?? null,
    }, conn);
  }
  const applied = await applyApprovedAmount(tenantId, sessionId, amountCents, conn);
  if (applied.overpayCents > 0) {
    await repo.createRefund(tenantId, paymentId, {
      amount: fromCents(applied.overpayCents), status: 'PENDING',
      reason: 'Excedente detectado al aplicar el pago (la mesa ya estaba saldada).',
    }, conn);
  }
  return applied;
}

// GROUP/INDIVIDUAL siempre cobran el saldo COMPLETO (de la mesa o de ese
// participante, según corresponda) — nunca un monto parcial — así que un
// cobro exitoso implica que esos pedidos quedaron totalmente cubiertos.
// Antes esto sólo actualizaba `table_sessions.paid_amount`/`status`, nunca
// el `payment_status` de cada pedido individual — quedaba en UNPAID para
// siempre aunque la mesa estuviera saldada (bug real reportado en la
// aceptación: "debería... marcar el pedido pagado"; de paso afectaba
// cualquier reporte que filtre por `orders.payment_status = 'PAID'`).
// SPLIT queda afuera a propósito: un monto arbitrario en partes iguales
// no se puede atribuir a pedidos puntuales sin inventar una asignación.
async function markSessionOrdersPaid(tenantId, sessionId, participantId, conn) {
  const orders = await ordersRepo.listOrders(tenantId, { sessionId, participantId: participantId ?? undefined }, conn);
  for (const o of orders) {
    if (o.payment_status !== 'PAID' && !['DRAFT', 'CANCELLED', 'REJECTED_STOCK'].includes(o.status)) {
      await ordersRepo.setOrderPaymentStatus(tenantId, o.id, 'PAID', conn);
    }
  }
}

// SPLIT no se atribuye a pedidos sueltos, pero cuando el pago deja la mesa
// SALDADA, todos sus pedidos quedaron cubiertos: se marcan pagados. Sin
// esto una mesa cobrada con cuenta dividida nunca contaba como venta en
// los reportes (falla 7).
async function markOrdersIfSessionSettled(tenantId, sessionId, sessionStatus, conn) {
  if (sessionStatus === 'PAID') await markSessionOrdersPaid(tenantId, sessionId, null, conn);
}

// Un pago de MP se aprueba un rato después de abrir el link, y en el medio la
// mesa pudo pedir más. Si no quedó saldada, se marcan sólo los pedidos que ya
// estaban cuando se abrió, y hasta donde alcanza la plata.
async function markOrdersCoveredByMp(tenantId, payment, sessionStatus, conn) {
  if (sessionStatus === 'PAID') { await markSessionOrdersPaid(tenantId, payment.session_id, null, conn); return; }
  if (payment.kind === 'SESSION_SPLIT') return;
  let left = toCents(payment.amount);
  for (const o of await ordersRepo.listUnpaidUntil(tenantId, payment.session_id, payment.participant_id, payment.created_at, conn)) {
    left -= toCents(o.total);
    if (left < 0) break;
    await ordersRepo.setOrderPaymentStatus(tenantId, o.id, 'PAID', conn);
  }
}

// «Usar para lo que falta»: suma a la cuenta plata que ya había entrado y
// sobraba. Corre en la transacción del llamador, con el pago ya bloqueado. Si no
// alcanza para todo, se marcan los pedidos hasta donde llega, primero los de quien pagó.
async function applyExcessToSession(tenantId, payment, cents, conn) {
  const applied = await applyApprovedAmount(tenantId, payment.session_id, cents, conn);
  if (applied.sessionStatus === 'PAID') {
    await markSessionOrdersPaid(tenantId, payment.session_id, null, conn);
    return applied;
  }
  const unpaid = await ordersRepo.listUnpaidUntil(tenantId, payment.session_id, null, '2037-01-01 00:00:00', conn);
  const own = payment.participant_id
    ? await ordersRepo.listUnpaidUntil(tenantId, payment.session_id, payment.participant_id, '2037-01-01 00:00:00', conn) : [];
  const ownIds = new Set(own.map((o) => o.id));
  let left = cents;
  for (const o of [...own, ...unpaid.filter((x) => !ownIds.has(x.id))]) {
    left -= toCents(o.total);
    if (left < 0) break;
    await ordersRepo.setOrderPaymentStatus(tenantId, o.id, 'PAID', conn);
  }
  return applied;
}

function computeGroupAmountCents(session) {
  return toCents(session.total_amount) - toCents(session.paid_amount);
}
// Cuánto le falta pagar a cada persona. «Consumido − pagado a su nombre» solo
// no alcanza: un pago de toda la mesa o en partes iguales no queda a nombre
// de nadie, y al que pedía algo después se le cobraba todo de nuevo (5.38).
//  - Si lo que figura sin pagar pedido por pedido suma justo lo que falta en
//    la mesa, manda eso: es exacto.
//  - Si falta más que eso (agregaron algo a un pedido ya pagado), al que
//    tiene pedidos sin pagar se le cobran sólo ésos.
//  - Si no (pago suelto a cuenta),
//    consumido − pagado, pero nunca más que lo que falta en la mesa.
async function remainingByParticipantCents(tenantId, session, conn) {
  const totals = await ordersRepo.totalsByParticipant(tenantId, session.id, conn);
  const paid = await repo.paidByParticipant(tenantId, session.id, conn);
  const unpaid = await ordersRepo.unpaidByParticipant(tenantId, session.id, conn);
  const remaining = Math.max(0, computeGroupAmountCents(session));
  const unpaidSum = [...unpaid.values()].reduce((s, v) => s + toCents(v), 0);
  return (participantId) => {
    const mine = toCents(unpaid.get(participantId) || 0);
    if (unpaidSum === remaining || (unpaidSum < remaining && mine > 0)) return mine;
    const own = toCents(totals.get(participantId) || 0) - toCents(paid.get(participantId) || 0);
    return Math.min(Math.max(0, own), remaining);
  };
}

async function getPayment(tenantId, id) {
  const p = await repo.findPayment(tenantId, id);
  if (!p) throw new NotFoundError('Ese pago no existe.');
  const [allocations, transactions] = await Promise.all([repo.listAllocations(tenantId, id), repo.listTransactions(tenantId, id)]);
  return { ...p, allocations, transactions };
}
// Con `branchId` (sin sessionId/orderId) es el registro general de pagos —
// paginado (`limit`/`offset`) porque un local real puede tener cientos de
// pagos por día. `total` es aparte del `data` para que el frontend arme
// "mostrando X-Y de N" sin tener que traer todas las filas.
async function listPayments(tenantId, filters) {
  const [data, total] = await Promise.all([repo.listPayments(tenantId, filters), repo.countPayments(tenantId, filters)]);
  return { data, total };
}

// ============================================================ saldo de la mesa
async function getSessionBalance(tenantId, sessionId) {
  const session = await tablesRepo.findSessionById(tenantId, sessionId);
  if (!session) throw new NotFoundError('Esa mesa no existe.');
  const [totals, paid, participants, remainingOf] = await Promise.all([
    ordersRepo.totalsByParticipant(tenantId, sessionId),
    repo.paidByParticipant(tenantId, sessionId),
    tablesRepo.listParticipants(tenantId, sessionId),
    remainingByParticipantCents(tenantId, session),
  ]);
  const byParticipant = participants
    .filter((p) => !p.left_at)
    .map((p) => {
      const owedC = toCents(totals.get(p.id) || 0);
      const paidC = toCents(paid.get(p.id) || 0);
      return {
        participantId: p.public_id,
        name: p.nickname || p.display_name,
        owed: fromCents(owedC),
        paid: fromCents(paidC),
        remaining: fromCents(remainingOf(p.id)),
      };
    });
  return {
    status: session.status,
    currency: session.currency,
    total: session.total_amount,
    paid: session.paid_amount,
    remaining: fromCents(Math.max(0, computeGroupAmountCents(session))),
    orderMode: session.order_mode,
    byParticipant,
  };
}

// ============================================================ un cobro de MP a la vez (5.37)
// Antes, volver atrás y tocar «Pagar» abría otro cobro por lo mismo aunque el
// anterior ya estuviera pagado (o pagándose). Toda la mesa choca con cualquier
// cobro de la mesa; «mi parte», con el de toda la mesa y con otro mío. Dos
// personas pagando cada una lo suyo no se molestan. SPLIT queda como estaba.
const MP_OPENING_SECONDS = 120; // CREATED más nuevo que esto: se está armando el link
const MP_REPLACED = 'Reemplazado por otro cobro';
const mpReusedAt = new Map(); // pago → cuándo se volvió a abrir su link (lo usa la verificación automática)
const MP_FINISHED = new Set(['approved', 'rejected', 'cancelled', 'refunded', 'charged_back']);
const PAY_REVIEW_MSG = 'Entró un pago de Mercado Pago con otro monto y hay que revisarlo en Caja → Conciliación. No hay que pagar de nuevo: si sos cliente, avisale al mozo.';
const PAY_WAIT_MSG = 'Hay un pago de Mercado Pago en curso. Esperá un momento y volvé a mirar.';
function clashesWith(p, mode, participantDbId) {
  if (p.kind === 'SESSION_SPLIT') return false;
  if (mode === 'GROUP' || p.kind === 'SESSION_GROUP') return true;
  return p.participant_id === participantDbId;
}
// El link pagado o reemplazado se vence en MP. Si MP no deja, se sigue igual:
// un pago que entre por ahí no se pierde (queda registrado para devolver).
async function closeMpLink(preferenceId) {
  if (!preferenceId || /^\d+$/.test(preferenceId)) return; // sólo números: es un id de pago (rechazados de antes), no un link
  try {
    await mpProvider.expireCheckout(preferenceId);
  } catch (err) {
    require('../../logger').logger.warn('mp_expire_link_failed', { message: err.message });
  }
}
// Corre ANTES de la transacción del cobro (habla con MP). Devuelve un cobro
// para reusar, o null si se puede abrir uno nuevo. No bloquea la mesa: sólo
// cada pago por separado, para no invertir el orden de bloqueos del webhook.
// También mira los rechazados, vencidos y cancelados: su link pudo seguir vivo
// y haberse pagado sin que llegara el aviso.
const MP_RECHECK_MAX = 10;
// Retenido por monto distinto: la marca queda en el pago. `cleared` junta los
// que MP confirmó devueltos o anulados, que ya no traban.
const MP_HELD_MARK = 'Monto distinto en Mercado Pago';
const isHeldMp = (p) => p.status === 'CANCELLED' && String(p.status_detail ?? '').startsWith(MP_HELD_MARK);
const MP_MONEY_BACK = new Set(['refunded', 'cancelled', 'charged_back']);
// Por el número de la operación retenida: la búsqueda del link puede mostrar
// otro intento. Ante la duda, sigue para revisar.
async function heldMoneyIsBack(p) {
  if (await repo.heldRefundSettled(p.tenant_id, p.id)) return true; // se anotó en Conciliación
  const op = /operación (.+): revisar$/.exec(p.status_detail)?.[1];
  try {
    return MP_MONEY_BACK.has((await mpProvider.fetchPaymentStatus(op)).status);
  } catch { return false; }
}
// Antes de recibir efectivo: si el cliente ya pagó online y el aviso no llegó,
// se acredita eso y se frena el cobro, para no cobrar dos veces lo mismo (5.54).
// Si MP no contesta o nadie pagó, el efectivo sigue como siempre.
const MP_BEFORE_CASH_MS = 3000; // el cajero está esperando
async function creditMpBeforeCash(tenantId, links, touches, actor) {
  const pending = links.filter((p) => p.provider_ref && !isHeldMp(p)).slice(-MP_RECHECK_MAX);
  let paidOnline = false;
  let review = false;
  await Promise.all(pending.map(async (p) => {
    try {
      const real = await mpProvider.findPaymentByExternalReference(p.external_reference, { timeoutMs: MP_BEFORE_CASH_MS });
      if (real?.status !== 'approved') return;
      const { held } = await applyFoundMpPayment(tenantId, p.id, real, actor);
      if (!touches(p)) return;
      // Sin `held` está acreditado: ahora mismo, o recién por el aviso de MP.
      if (held === 'new') review = true; else if (!held) paidOnline = true;
    } catch (err) {
      require('../../logger').logger.warn('mp_before_cash_failed', { paymentId: p.id, message: err.message });
    }
  }));
  if (review) {
    throw new ConflictError('Entró un pago de Mercado Pago por otro monto y no se sumó a la cuenta: miralo en Conciliación. Si igual vas a cobrar en efectivo, confirmá de nuevo.', { code: 'PAYMENT_REVIEW' });
  }
  if (paidOnline) {
    throw new ConflictError('Recién se confirmó un pago de Mercado Pago de esta cuenta. No recibas la plata todavía: mirá cuánto falta ahora.', { code: 'PAID_ONLINE' });
  }
}
// Con la mesa (o el pedido) bloqueada, antes de abrir el cobro.
function assertNoOpenMp(links, cleared) {
  if (links.some((p) => isHeldMp(p) && !cleared.has(p.id))) throw new ConflictError(PAY_REVIEW_MSG, { code: 'PAYMENT_REVIEW' });
  if (links.some((p) => ['CREATED', 'PENDING'].includes(p.status))) throw new ConflictError(PAY_WAIT_MSG, { code: 'PAYMENT_IN_PROGRESS' });
}
async function settleInflightMp(tenantId, sessionId, input, actor, cleared) {
  const links = await repo.listSessionMpLinks(tenantId, sessionId);
  if (!links.length) return null;
  let participantDbId = null;
  if (input.mode === 'INDIVIDUAL') {
    participantDbId = (await tablesRepo.findParticipantByPublicId(tenantId, sessionId, input.participantId))?.id ?? null;
  }
  const clash = links.filter((x) => clashesWith(x, input.mode, participantDbId));
  return settleMpLinks(tenantId, clash, actor, cleared, async () => {
    const session = await tablesRepo.findSessionById(tenantId, sessionId);
    if (['CLOSED', 'FORCE_CLOSED'].includes(session.status)) return () => false;
    const amountCents = input.mode === 'GROUP'
      ? computeGroupAmountCents(session)
      : (await remainingByParticipantCents(tenantId, session))(participantDbId);
    const kind = input.mode === 'GROUP' ? 'SESSION_GROUP' : 'SESSION_INDIVIDUAL';
    return (p) => p.kind === kind && (p.participant_id ?? null) === participantDbId && toCents(p.amount) === amountCents
      && toCents(p.tip_amount) === toCents(input.tipAmount ?? 0);
  });
}
async function settleInflightOrderMp(tenantId, orderId, input, actor, cleared) {
  const links = await repo.listOrderMpLinks(tenantId, orderId);
  return settleMpLinks(tenantId, links, actor, cleared, async () => {
    const order = await ordersRepo.findOrder(tenantId, orderId);
    if (!order || order.payment_status === 'PAID' || order.status === 'CANCELLED') return () => false;
    return (p) => toCents(p.amount) === toCents(order.total) && toCents(p.tip_amount) === toCents(input.tipAmount ?? 0);
  });
}
// `sameAs` arma, recién si hace falta, la comparación «es exactamente por lo mismo».
async function settleMpLinks(tenantId, clash, actor, cleared, sameAs) {
  if (!clash.length) return null;
  const opening = clash.filter((p) => p.status === 'CREATED');
  if (opening.some((p) => Number(p.age_seconds) < MP_OPENING_SECONDS)) throw new ConflictError(PAY_WAIT_MSG, { code: 'PAYMENT_IN_PROGRESS' });
  const toCheck = [
    ...clash.filter((p) => p.status === 'PENDING'),
    ...clash.filter(isHeldMp),
    ...clash.filter((p) => !['CREATED', 'PENDING'].includes(p.status) && !isHeldMp(p)).slice(-MP_RECHECK_MAX),
  ];
  let answers;
  try {
    answers = await Promise.all(toCheck.map((p) => mpProvider.findPaymentByExternalReference(p.external_reference)));
  } catch (err) {
    if (err.code === 'MP_NOT_CONFIGURED') throw err;
    throw new ConflictError('No pudimos verificar el pago anterior con Mercado Pago. Probá de nuevo en un minuto.', { code: 'PAYMENT_UNVERIFIED' });
  }

  const open = [...opening]; // en curso acá, sin nada en MP
  const toClose = []; // ya resueltos acá, con el link quizá vivo
  let waiting = false;
  for (const [i, p] of toCheck.entries()) {
    const real = answers[i];
    if (isHeldMp(p) && await heldMoneyIsBack(p)) cleared.add(p.id);
    // Retenido por el aviso y la búsqueda todavía no lo muestra: igual hay plata.
    else if (isHeldMp(p) && real?.status !== 'approved') throw new ConflictError(PAY_REVIEW_MSG, { code: 'PAYMENT_REVIEW' });
    if (real && !MP_FINISHED.has(real.status)) {
      // Hay un pago andando. Se espera, pero no para siempre: pasado el mismo
      // plazo con que vencen los pagos a medias se deja pagar. Si después
      // entra, se acredita o queda para devolver.
      const since = Date.parse(real.createdAt ?? '');
      const minutes = Number.isNaN(since) ? Number(p.age_seconds) / 60 : (Date.now() - since) / 60000;
      if (minutes < await mpExpireMinutes(tenantId, p.branch_id, new Map())) { waiting = true; continue; }
    } else if (real && (real.status === 'approved' || p.status === 'PENDING')) {
      const { mapped, held } = await applyFoundMpPayment(tenantId, p.id, real, actor);
      // Ya entró plata por esto, con otro monto: que lo vea una persona antes
      // de cobrar de nuevo online. En efectivo se puede cobrar igual.
      // Salvo que sea lo mismo de antes y ya se haya anotado que se devolvió por
      // otro medio: para MP sigue aprobado, pero ya no traba.
      const settled = held === 'known' && cleared.has(p.id) && await repo.heldRefundSettled(tenantId, p.id);
      if (held && !settled) throw new ConflictError(PAY_REVIEW_MSG, { code: 'PAYMENT_REVIEW' });
      if (settled) continue;
      if (mapped === 'APPROVED') continue; // acreditado: el saldo se recalcula al cobrar
      if (mapped) { toClose.push(p); continue; }
    }
    (p.status === 'PENDING' ? open : toClose).push({ ...p, usable: !real });
  }
  if (waiting) throw new ConflictError(PAY_WAIT_MSG, { code: 'PAYMENT_IN_PROGRESS' });
  if (!open.length && !toClose.length) return null;

  // Nadie pagó esos links. Si uno es exactamente por lo mismo, se vuelve a usar.
  const isSame = await sameAs();
  const same = open.find((p) => p.usable && p.provider_ref && isSame(p));
  if (same) {
    try {
      const { initPoint } = await mpProvider.getCheckout(same.provider_ref);
      mpReusedAt.set(same.id, Date.now());
      return { ...(await getPayment(tenantId, same.id)), checkoutUrl: initPoint };
    } catch { /* no se pudo recuperar: se vence y se abre otro */ }
  }
  for (const p of open) {
    const done = await withTransaction(async (conn) => {
      const fresh = await repo.lockPayment(tenantId, p.id, conn);
      if (fresh.status !== p.status) return false; // cambió recién (webhook): el cobro lo vuelve a mirar
      // EXPIRED y CANCELLED se acreditan igual si MP avisa después que se pagó.
      await repo.setPaymentStatus(tenantId, p.id, p.status === 'PENDING' ? 'EXPIRED' : 'CANCELLED', { statusDetail: MP_REPLACED }, conn);
      return true;
    });
    if (done) toClose.push(p);
  }
  await Promise.all(toClose.filter((p) => p.status_detail !== MP_REPLACED).map((p) => closeMpLink(p.provider_ref)));
  return null;
}

// ============================================================ cobrar la mesa
/**
 * @param {{ mode:'GROUP'|'INDIVIDUAL'|'SPLIT', participantId?:number, amount?:string,
 *           provider:'CASH'|'MERCADOPAGO', tipAmount?:string }} input
 */
async function chargeSession(tenantId, sessionId, input, actor) {
  const { mode, provider } = input;
  if (provider === 'MERCADOPAGO') await onlinePayments.assertCanOpen(tenantId);
  const oneAtATime = provider === 'MERCADOPAGO' && ['GROUP', 'INDIVIDUAL'].includes(mode);
  const cleared = new Set();
  if (oneAtATime) {
    const reuse = await settleInflightMp(tenantId, sessionId, input, actor, cleared);
    if (reuse) return reuse;
  }
  if (provider === 'CASH') {
    const links = await repo.listSessionMpLinks(tenantId, sessionId);
    const who = links.length && mode === 'INDIVIDUAL' ? (await tablesRepo.findParticipantByPublicId(tenantId, sessionId, input.participantId))?.id ?? null : null;
    await creditMpBeforeCash(tenantId, links, (p) => mode === 'SPLIT' || p.kind === 'SESSION_SPLIT' || clashesWith(p, mode, who), actor);
  }
  const step1 = await withTransaction(async (conn) => {
    const session = await tablesRepo.lockSession(tenantId, sessionId, conn);
    if (!session) throw new NotFoundError('Esa mesa no existe.');
    assertPayable(session);

    let amountCents;
    let participantDbId = null;
    if (mode === 'GROUP') {
      amountCents = computeGroupAmountCents(session);
    } else if (mode === 'INDIVIDUAL') {
      const p = await tablesRepo.findParticipantByPublicId(tenantId, sessionId, input.participantId, conn);
      if (!p) throw new ValidationError('Ese participante no existe en esta mesa.');
      participantDbId = p.id;
      amountCents = (await remainingByParticipantCents(tenantId, session, conn))(p.id);
    } else if (mode === 'SPLIT') {
      if (!input.amount) throw new ValidationError('Falta el monto.');
      amountCents = toCents(input.amount);
      if (amountCents > computeGroupAmountCents(session)) throw new ValidationError('Ese monto es mayor que el saldo de la mesa.');
    } else {
      throw new ValidationError('Modo de pago inválido.');
    }

    if (amountCents <= 0) {
      throw new ConflictError(mode === 'INDIVIDUAL' ? 'Ya pagaste tu parte.' : 'La mesa ya está saldada.', { code: 'ALREADY_PAID' });
    }

    // Con la mesa bloqueada: si otro toque abrió un cobro en el medio, no se abre otro.
    if (oneAtATime) {
      assertNoOpenMp((await repo.listSessionMpLinks(tenantId, sessionId, conn)).filter((p) => clashesWith(p, mode, participantDbId)), cleared);
    }

    const kind = mode === 'GROUP' ? 'SESSION_GROUP' : mode === 'INDIVIDUAL' ? 'SESSION_INDIVIDUAL' : 'SESSION_SPLIT';
    const cashSessionId = provider === 'CASH' ? await cashService.resolveSessionForCashPayment(tenantId, session.branch_id, input.cashSessionId, conn) : null;
    const { id: paymentId, externalReference } = await repo.createPayment(tenantId, {
      branchId: session.branch_id, sessionId, kind, provider,
      amount: fromCents(amountCents), tipAmount: input.tipAmount ?? 0, currency: session.currency,
      cashSessionId,
      participantId: participantDbId, createdBy: actor.actorId ?? null,
    }, conn);
    await repo.addAllocation(tenantId, paymentId, { participantId: participantDbId, amount: fromCents(amountCents) }, conn);

    if (provider === 'CASH') {
      const applied = await settleCashPayment(tenantId, sessionId, paymentId, amountCents, conn, { cashSessionId, actorId: actor.actorId });
      if (mode !== 'SPLIT') await markSessionOrdersPaid(tenantId, sessionId, participantDbId, conn);
      await markOrdersIfSessionSettled(tenantId, sessionId, applied.sessionStatus, conn);
      await enqueue(conn, { tenantId, branchId: session.branch_id, type: 'PaymentApproved', payload: { paymentId, sessionId } });
      return { done: true, paymentId, branchId: session.branch_id };
    }
    return { done: false, paymentId, externalReference, amountCents, branchId: session.branch_id, currency: session.currency };
  });

  if (step1.done) {
    await writeAudit({ req: actor.req, tenantId, branchId: step1.branchId, entityType: 'payment', entityId: step1.paymentId, action: 'charge_cash', after: { mode } });
    await notifySession(tenantId, sessionId, step1.branchId);
    return getPayment(tenantId, step1.paymentId);
  }
  return finishMercadoPagoCheckout(tenantId, step1, mode === 'GROUP' ? 'Cuenta de la mesa' : 'Tu parte de la cuenta');
}

// Fuera de la transacción: pedirle el checkout a MercadoPago (no se debe
// tener un lock de fila abierto mientras se espera una llamada de red).
async function finishMercadoPagoCheckout(tenantId, step1, description) {
  try {
    const checkout = await mpProvider.createCheckout({
      externalReference: step1.externalReference,
      amount: fromCents(step1.amountCents),
      description,
      notificationUrl: config.publicBackendUrl ? `${config.publicBackendUrl}/webhooks/mercadopago` : undefined,
    });
    const opened = await withTransaction(async (conn) => {
      if ((await repo.lockPayment(tenantId, step1.paymentId, conn)).status !== 'CREATED') return false;
      await repo.setPaymentStatus(tenantId, step1.paymentId, 'PENDING', { providerRef: checkout.providerRef }, conn);
      return true;
    });
    if (!opened) { // MP tardó tanto que otro toque ya lo canceló: no revive
      await closeMpLink(checkout.providerRef);
      throw new ConflictError(PAY_WAIT_MSG, { code: 'PAYMENT_IN_PROGRESS' });
    }
    const payment = await getPayment(tenantId, step1.paymentId);
    return { ...payment, checkoutUrl: checkout.initPoint };
  } catch (err) {
    if (err.code === 'PAYMENT_IN_PROGRESS') throw err;
    await repo.setPaymentStatus(tenantId, step1.paymentId, 'CANCELLED', { statusDetail: err.message });
    throw err;
  }
}

// Entró un pago online: avisa a Caja y al mozo qué mesa pagó y cuánto (5.39).
// Se llama después de guardar el pago; si no se puede armar el detalle, el
// aviso sale igual sólo con el id. Nunca hace fallar un cobro ya acreditado.
async function announceApproved(tenantId, branchId, paymentId) {
  let detail = null;
  try {
    detail = await repo.approvedNotice(tenantId, paymentId);
  } catch (err) {
    require('../../logger').logger.warn('payment_notice_failed', { paymentId, message: err.message });
  }
  publish({ tenantId, branchId, topic: 'payments', event: 'payment_approved', data: { ...detail, paymentId } });
}

// Entró plata que no coincide con lo pedido: no se acreditó y hay que mirarla.
async function announceReview(tenantId, branchId, paymentId) {
  let detail = null;
  try {
    detail = await repo.approvedNotice(tenantId, paymentId);
  } catch (err) {
    require('../../logger').logger.warn('payment_notice_failed', { paymentId, message: err.message });
  }
  require('../../logger').logger.warn('mp_amount_mismatch', { paymentId, tenantId });
  publish({ tenantId, branchId, topic: 'payments', event: 'payment_review', data: { ...detail, paymentId } });
}

async function notifySession(tenantId, sessionId, branchId) {
  const session = await tablesRepo.findSessionById(tenantId, sessionId);
  publish({
    tenantId, branchId, topic: 'session', event: 'balance_updated',
    data: { sessionId: session?.public_id, paid: session?.paid_amount, total: session?.total_amount, status: session?.status },
  });
  publish({ tenantId, branchId, topic: 'payments', event: 'balance_updated', data: { sessionId } });
  // Cuenta saldada → la mesa se cierra en el momento y queda libre; los
  // accesos de esa mesa ya no pueden pedir (ver tables.housekeeping
  // decideAutoFinish, `settledNow`). Nunca hace fallar el cobro ya hecho.
  if (session?.status === 'PAID') {
    try {
      await require('../tables/tables.service').autoFinishSession(tenantId, sessionId, { settledNow: true });
    } catch (err) {
      require('../../logger').logger.error('close_on_paid_failed', { sessionId, message: err.message });
    }
  }
}

// Dividir en partes iguales — sólo efectivo (liquida en el momento). Para
// MercadoPago, cada persona paga su parte con `mode: INDIVIDUAL`.
async function splitEqual(tenantId, sessionId, parts, actor, requestedCashSessionId = null) {
  const n = Number(parts);
  if (!Number.isInteger(n) || n < 2 || n > 20) throw new ValidationError('Elegí entre 2 y 20 partes.');
  await creditMpBeforeCash(tenantId, await repo.listSessionMpLinks(tenantId, sessionId), () => true, actor);
  const paymentIds = await withTransaction(async (conn) => {
    const session = await tablesRepo.lockSession(tenantId, sessionId, conn);
    if (!session) throw new NotFoundError('Esa mesa no existe.');
    assertPayable(session);
    const remaining = computeGroupAmountCents(session);
    if (remaining <= 0) throw new ConflictError('La mesa ya está saldada.', { code: 'ALREADY_PAID' });
    const cashSessionId = await cashService.resolveSessionForCashPayment(tenantId, session.branch_id, requestedCashSessionId, conn);

    const share = Math.floor(remaining / n);
    const ids = [];
    let appliedSoFar = 0;
    for (let i = 0; i < n; i++) {
      const isLast = i === n - 1;
      const amountCents = isLast ? remaining - appliedSoFar : share;
      appliedSoFar += amountCents;
      const { id: paymentId } = await repo.createPayment(tenantId, {
        branchId: session.branch_id, sessionId, kind: 'SESSION_SPLIT', provider: 'CASH',
        amount: fromCents(amountCents), currency: session.currency, cashSessionId, createdBy: actor.actorId ?? null,
      }, conn);
      await repo.addAllocation(tenantId, paymentId, { amount: fromCents(amountCents) }, conn);
      const applied = await settleCashPayment(tenantId, sessionId, paymentId, amountCents, conn, { cashSessionId, actorId: actor.actorId });
      if (isLast) await markOrdersIfSessionSettled(tenantId, sessionId, applied.sessionStatus, conn);
      ids.push(paymentId);
    }
    await enqueue(conn, { tenantId, branchId: session.branch_id, type: 'PaymentApproved', payload: { sessionId, split: n } });
    return ids;
  });
  await notifySession(tenantId, sessionId, (await tablesRepo.findSessionById(tenantId, sessionId)).branch_id);
  return Promise.all(paymentIds.map((id) => getPayment(tenantId, id)));
}

// ============================================================ cobrar un pedido de mostrador
async function chargeOrder(tenantId, orderId, input, actor) {
  const { provider } = input;
  const cleared = new Set();
  if (provider === 'MERCADOPAGO') {
    await onlinePayments.assertCanOpen(tenantId);
    const reuse = await settleInflightOrderMp(tenantId, orderId, input, actor, cleared);
    if (reuse) return reuse;
  }
  const step1 = await withTransaction(async (conn) => {
    const order = await ordersRepo.lockOrder(tenantId, orderId, conn);
    if (!order) throw new NotFoundError('Ese pedido no existe.');
    if (order.session_id) throw new ValidationError('Ese pedido pertenece a una mesa; cobralo desde ahí.');
    if (order.payment_status === 'PAID') throw new ConflictError('Ese pedido ya está pagado.', { code: 'ALREADY_PAID' });
    // A4: un DRAFT se puede seguir editando después de pagado; uno cancelado
    // no se cobra. El mensaje dice qué hacer.
    if (order.status === 'CANCELLED') throw new ConflictError('Ese pedido está cancelado; no se cobra.', { code: 'ORDER_CANCELLED' });
    if (['DRAFT', 'SUBMITTED', 'VALIDATING_STOCK', 'REJECTED_STOCK'].includes(order.status)) {
      throw new ConflictError('Primero confirmá el pedido (Enviar a cocina) y después cobralo.', { code: 'ORDER_NOT_CONFIRMED' });
    }

    const amountCents = toCents(order.total);
    if (amountCents <= 0) throw new ValidationError('El pedido no tiene ítems.');
    if (provider === 'MERCADOPAGO') assertNoOpenMp(await repo.listOrderMpLinks(tenantId, orderId, conn), cleared);
    const cashSessionId = provider === 'CASH' ? await cashService.resolveSessionForCashPayment(tenantId, order.branch_id, input.cashSessionId, conn) : null;
    const { id: paymentId, externalReference } = await repo.createPayment(tenantId, {
      branchId: order.branch_id, orderId, kind: 'ORDER', provider,
      amount: order.total, tipAmount: input.tipAmount ?? 0, currency: order.currency,
      cashSessionId, createdBy: actor.actorId ?? null,
    }, conn);
    await repo.addAllocation(tenantId, paymentId, { orderId, amount: order.total }, conn);

    if (provider === 'CASH') {
      await repo.setPaymentStatus(tenantId, paymentId, 'APPROVED', {}, conn);
      await repo.addTransaction(tenantId, paymentId, { type: 'CAPTURE', amount: order.total, status: 'approved' }, conn);
      await cashService.recordCashMovementForPayment(tenantId, cashSessionId, {
        type: 'SALE', amount: order.total, paymentId, actorUserId: actor.actorId ?? null,
      }, conn);
      await ordersRepo.setOrderPaymentStatus(tenantId, orderId, 'PAID', conn);
      // Fidelización (Fase 10) — sólo si el pedido ya tenía un cliente
      // identificado (Fase 9); sin regla activa es un no-op silencioso.
      await loyaltyService.earnForOrderPayment(tenantId, { customerId: order.customer_id, amountCents, orderId }, conn);
      return { done: true, paymentId, branchId: order.branch_id };
    }
    return { done: false, paymentId, externalReference, amountCents, branchId: order.branch_id };
  });

  if (step1.done) {
    await writeAudit({ req: actor.req, tenantId, branchId: step1.branchId, entityType: 'payment', entityId: step1.paymentId, action: 'charge_cash', after: { orderId } });
    publish({ tenantId, branchId: step1.branchId, topic: 'orders', event: 'payment_status', data: { orderId, paymentStatus: 'PAID' } });
    return getPayment(tenantId, step1.paymentId);
  }
  return finishMercadoPagoCheckout(tenantId, step1, `Pedido #${orderId}`);
}

// ============================================================ webhook (idempotente)
// Clave de idempotencia: no todos los tópicos de MercadoPago traen un id
// de notificación único y estable — se arma con `topic:data.id`, que
// identifica la MISMA operación aunque MercadoPago reintente el envío.
function mapMpStatus(mpStatus) {
  return {
    approved: 'APPROVED', pending: 'PENDING', in_process: 'PENDING',
    rejected: 'REJECTED', cancelled: 'CANCELLED', refunded: 'REFUNDED', charged_back: 'REFUNDED',
  }[mpStatus] || null;
}

// Aplica un estado YA RE-CONSULTADO a la API de MP (nunca el payload crudo
// de un webhook) sobre un pago propio. Compartido por el webhook y por el
// chequeo manual (checkPendingMpPayment) — misma lógica, dos formas de
// enterarse de que MercadoPago aprobó algo.
const MP_ALREADY_PAID = new Set([...SETTLED_LIKE, 'REFUNDED']);
// Otro pago aprobado del MISMO link (volvió atrás y pagó de nuevo): la plata
// entró, así que se anota para devolver. No suma a la cuenta. Una sola vez
// por id de MP (el pago está bloqueado por el llamador).
async function recordRepeatedMpPayment(tenantId, payment, real, conn) {
  if (await repo.hasProviderTxn(tenantId, payment.id, String(real.id), conn)) return;
  const amount = real.amount != null ? fromCents(toCents(real.amount)) : payment.amount;
  await repo.addTransaction(tenantId, payment.id, { type: 'CAPTURE', providerTxnId: String(real.id), amount, status: 'approved_repeated', raw: real }, conn);
  await repo.createRefund(tenantId, payment.id, {
    amount, status: 'PENDING', reason: `Pagaron otra vez el mismo link (operación ${real.id} de Mercado Pago).`,
  }, conn);
}
// Lo que MP dice que se pagó contra lo que se pidió. Sin monto o moneda en la
// respuesta no hay con qué comparar (MP siempre los manda).
function mpAmountMatches(payment, real) {
  if (real.currency != null && real.currency !== mpProvider.MP_CURRENCY) return false;
  return real.amount == null || toCents(real.amount) === toCents(payment.amount);
}
// Aprobado por otro monto o en otra moneda: no se acredita solo. El pago queda
// CANCELLED (no suma a la cuenta) y la plata que entró, en Conciliación para
// que alguien decida. Una sola vez por id de MP (el llamador bloqueó el pago).
async function holdMismatchedMpPayment(tenantId, payment, real, conn) {
  // status_detail viene de la fila bloqueada (al día); hasProviderTxn puede leer
  // una foto vieja si dos avisos entran juntos.
  const mark = `${MP_HELD_MARK}, operación ${real.id}: revisar`;
  if (payment.status_detail === mark || await repo.hasProviderTxn(tenantId, payment.id, String(real.id), conn, { onlyCapture: true })) return false;
  const amount = real.amount != null ? fromCents(toCents(real.amount)) : payment.amount;
  await repo.setPaymentStatus(tenantId, payment.id, 'CANCELLED', {
    statusDetail: mark, providerRef: payment.provider_ref ? undefined : String(real.id),
  }, conn);
  await repo.addTransaction(tenantId, payment.id, { type: 'CAPTURE', providerTxnId: String(real.id), amount, status: 'amount_mismatch', raw: real }, conn);
  await repo.createRefund(tenantId, payment.id, {
    amount, status: 'PENDING',
    reason: `Mercado Pago informó ${amount} ${real.currency ?? mpProvider.MP_CURRENCY} y se habían pedido ${payment.amount} ${mpProvider.MP_CURRENCY}: no se sumó a la cuenta (operación ${real.id}).`.slice(0, 300),
  }, conn);
  return true;
}
async function applyMpPaymentUpdate(tenantId, payment, real, conn) {
  const mapped = mapMpStatus(real.status);
  let sessionStatus = null;
  if (real.id && MP_MONEY_BACK.has(real.status)) await repo.noteMpMoneyBack(tenantId, payment.id, real.id, conn);
  // Aviso de OTRO pago del mismo link cuando éste ya está cobrado: nunca le
  // cambia el estado (devolver el repetido no es devolver el bueno).
  if (MP_ALREADY_PAID.has(payment.status) && payment.provider_ref && real.id && String(real.id) !== String(payment.provider_ref)) {
    if (mapped === 'APPROVED') await recordRepeatedMpPayment(tenantId, payment, real, conn);
    return { mapped: null, sessionStatus };
  }
  // Varios aprobados en el mismo link: el que coincide con lo pedido es el
  // bueno; los demás quedan para devolver.
  if (mapped === 'APPROVED' && real.otherApproved?.length && !mpAmountMatches(payment, real)) {
    const { otherApproved, ...first } = real;
    const good = otherApproved.find((r) => mpAmountMatches(payment, r));
    if (good) real = { ...good, otherApproved: [first, ...otherApproved.filter((r) => r !== good)] };
  }
  // Rechazado o cancelado y después aprobado (reintentó en el mismo link): la
  // plata entró, se acredita (5.36). Es una excepción sólo para esto; la
  // máquina de estados no cambia.
  const rescued = mapped === 'APPROVED' && ['REJECTED', 'CANCELLED'].includes(payment.status);
  if (!rescued && (!mapped || mapped === payment.status || !canPaymentTransition(payment.status, mapped))) {
    return { mapped: null, sessionStatus };
  }
  // Mientras no se pagó, provider_ref es el link: al aprobarse hay que vencerlo.
  // Rechazado o cancelado lo conserva: el cliente puede reintentar ahí, y hace
  // falta para vencerlo si se abre otro cobro.
  const paidLink = mapped === 'APPROVED' ? payment.provider_ref : null;
  if (mapped === 'APPROVED' && !mpAmountMatches(payment, real)) {
    const isNew = await holdMismatchedMpPayment(tenantId, payment, real, conn);
    for (const other of real.otherApproved || []) await recordRepeatedMpPayment(tenantId, payment, other, conn);
    return { mapped: null, sessionStatus, held: isNew ? 'new' : 'known', paidLink: isNew ? paidLink : null };
  }
  await repo.setPaymentStatus(tenantId, payment.id, mapped, {
    statusDetail: real.statusDetail, providerRef: ['REJECTED', 'CANCELLED'].includes(mapped) ? undefined : real.id,
  }, conn);
  await repo.addTransaction(tenantId, payment.id, {
    type: mapped === 'APPROVED' ? 'CAPTURE' : 'AUTHORIZE', providerTxnId: real.id, amount: payment.amount, status: real.status, raw: real,
  }, conn);

  if (mapped === 'APPROVED') {
    if (payment.session_id) {
      await tablesRepo.lockSession(tenantId, payment.session_id, conn);
      const applied = await applyApprovedAmount(tenantId, payment.session_id, toCents(payment.amount), conn);
      sessionStatus = applied.sessionStatus;
      await markOrdersCoveredByMp(tenantId, payment, applied.sessionStatus, conn);
      if (applied.overpayCents > 0) {
        await repo.createRefund(tenantId, payment.id, {
          amount: fromCents(applied.overpayCents), status: 'PENDING',
          reason: 'Pago duplicado o llegó cuando la mesa ya estaba saldada.',
        }, conn);
      }
    } else if (payment.order_id) {
      const order = await ordersRepo.lockOrder(tenantId, payment.order_id, conn);
      // A5: ya lo habían cobrado por otro lado (p. ej. efectivo después de
      // generar el QR). No se devuelve solo: queda a la vista como devolución
      // pendiente, igual que el excedente de una mesa.
      if (order.payment_status === 'PAID') {
        await repo.createRefund(tenantId, payment.id, {
          amount: payment.amount, status: 'PENDING',
          reason: 'Pago duplicado: el pedido ya estaba cobrado por otro medio.',
        }, conn);
        for (const other of real.otherApproved || []) await recordRepeatedMpPayment(tenantId, payment, other, conn);
        return { mapped, sessionStatus, paidLink };
      }
      await ordersRepo.setOrderPaymentStatus(tenantId, payment.order_id, 'PAID', conn);
      await loyaltyService.earnForOrderPayment(tenantId, { customerId: order.customer_id, amountCents: toCents(payment.amount), orderId: payment.order_id }, conn);
    }
    for (const other of real.otherApproved || []) await recordRepeatedMpPayment(tenantId, payment, other, conn);
  }
  return { mapped, sessionStatus, paidLink };
}

async function processMpWebhookNotification({ dataId, topic, signatureOk }) {
  // Nunca se confía en el payload del webhook a secas: se re-consulta el
  // estado real del pago a la API de MercadoPago — FUERA de la transacción
  // (no se espera a la red con filas tomadas). El estado real entra en la
  // clave de idempotencia: in_process y después approved del MISMO pago
  // son dos notificaciones distintas; la misma approved repetida, no.
  const real = signatureOk ? await mpProvider.fetchPaymentStatus(dataId) : null;
  const notificationId = `${topic || 'payment'}:${dataId}${real ? `:${real.status}` : ''}`;
  return withTransaction(async (conn) => {
    if (await repo.findWebhookEvent(notificationId, conn)) {
      return { duplicate: true };
    }
    let eventRowId;
    try {
      eventRowId = await repo.insertWebhookEvent(notificationId, { topic, resourceId: dataId, signatureOk }, conn);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return { duplicate: true }; // llegaron dos en simultáneo
      throw err;
    }

    if (!signatureOk) {
      await repo.markWebhookProcessed(eventRowId, conn);
      return { duplicate: false, ignored: true, reason: 'bad_signature' };
    }

    const found =
      (await repo.findPaymentByExternalRef(real.externalReference, conn)) ||
      (await repo.findPaymentByProviderRef(dataId, conn));
    if (!found) {
      await repo.markWebhookProcessed(eventRowId, conn);
      return { duplicate: false, unmatched: true };
    }

    // Se bloquea y relee el pago (igual que "Verificar pago"): si el otro
    // camino ya lo aprobó, applyMpPaymentUpdate no acredita dos veces.
    const tenantId = found.tenant_id;
    const payment = await repo.lockPayment(tenantId, found.id, conn);
    const { mapped, sessionStatus, paidLink, held } = await applyMpPaymentUpdate(tenantId, payment, real, conn);
    await repo.markWebhookProcessed(eventRowId, conn);
    return { held, paidLink, duplicate: false, paymentId: payment.id, tenantId, branchId: payment.branch_id, sessionId: payment.session_id, mapped, sessionStatus };
  }).then(async ({ paidLink, ...result }) => {
    if (!result.duplicate && !result.ignored && !result.unmatched && result.mapped === 'APPROVED') {
      await announceApproved(result.tenantId, result.branchId, result.paymentId);
      if (result.sessionId) await notifySession(result.tenantId, result.sessionId, result.branchId);
    }
    if (result.held === 'new') await announceReview(result.tenantId, result.branchId, result.paymentId);
    if (paidLink) await closeMpLink(paidLink);
    return result;
  });
}

// Chequeo MANUAL de un pago MERCADOPAGO todavía PENDING — para cuando el
// webhook no llegó (típico en desarrollo local: MercadoPago no puede
// pegarle a un backend en localhost sin un túnel público) o tardó. Busca
// por external_reference (lo generamos nosotros, no depende de que MP nos
// haya avisado nada) y aplica el mismo camino que el webhook si encuentra
// algo. Lo dispara el staff a pedido ("Verificar pago"), no un cron.
async function checkPendingMpPayment(tenantId, paymentId, actor) {
  // La consulta a MercadoPago va FUERA de la transacción; adentro se
  // bloquea el pago y se vuelve a mirar que siga PENDING.
  const pre = await repo.findPayment(tenantId, paymentId);
  if (!pre) throw new NotFoundError('Ese pago no existe.');
  if (pre.provider !== 'MERCADOPAGO') throw new ValidationError('Este pago no es de MercadoPago.');
  const real = MP_CHECKABLE.includes(pre.status) ? await mpProvider.findPaymentByExternalReference(pre.external_reference) : null;
  const outcome = await applyFoundMpPayment(tenantId, paymentId, real, actor);
  return { ...(await getPayment(tenantId, paymentId)), checked: outcome.checked, foundUpdate: !!outcome.found, needsReview: !!outcome.held };
}
// También los que quedaron rechazados, vencidos o cancelados: si el aviso de
// MP no llegó, es la única forma de enterarse de que al final se pagó.
const MP_CHECKABLE = ['PENDING', 'REJECTED', 'EXPIRED', 'CANCELLED'];
async function applyFoundMpPayment(tenantId, paymentId, real, actor) {
  const outcome = await withTransaction(async (conn) => {
    const payment = await repo.lockPayment(tenantId, paymentId, conn);
    if (!MP_CHECKABLE.includes(payment.status)) return { checked: false }; // ya se resolvió antes (webhook, u otro chequeo)
    if (!real) return { checked: true, found: false }; // MercadoPago todavía no tiene nada con esta referencia

    const { mapped, sessionStatus, paidLink, held } = await applyMpPaymentUpdate(tenantId, payment, real, conn);
    return { checked: true, found: true, held, mapped, sessionStatus, paidLink, branchId: payment.branch_id, sessionId: payment.session_id };
  });
  if (outcome.mapped === 'APPROVED') {
    await announceApproved(tenantId, outcome.branchId, paymentId);
    if (outcome.sessionId) await notifySession(tenantId, outcome.sessionId, outcome.branchId);
    await writeAudit({ req: actor.req, tenantId, branchId: outcome.branchId, entityType: 'payment', entityId: paymentId, action: 'check_mp_status', after: { mapped: outcome.mapped } });
  }
  if (outcome.held === 'new') await announceReview(tenantId, outcome.branchId, paymentId);
  if (outcome.paidLink) await closeMpLink(outcome.paidLink);
  return outcome;
}

// ============================================================ verificación automática (5.51)
// El aviso de MP puede no llegar: el servidor pregunta solo por los cobros sin
// pagar. Al principio seguido (el cliente está pagando) y después cada vez
// menos. Sólo actúa si ya se pagó; lo demás sigue con el vencimiento.
const MP_CHECK_BATCH = 20; // por vuelta
const MP_CHECK_PARALLEL = 5;
const MP_CHECK_TIMEOUT_MS = 5000;
const mpCheckedAt = new Map(); // pago → última vez que se preguntó
function mpCheckEveryMs(r, now) {
  if (r.status_detail === MP_REPLACED) return 5 * 60 * 1000; // su link ya se venció en MP
  const reused = mpReusedAt.get(r.id); // volvió a abrir el mismo link: cuenta desde ahí
  const age = reused == null ? Number(r.age_seconds) : Math.min(Number(r.age_seconds), (now - reused) / 1000);
  return (age < 5 * 60 ? 10 : age < 15 * 60 ? 30 : age < 60 * 60 ? 60 : 300) * 1000;
}
// Una por empresa y vuelta a empezar, hasta llenar la tanda.
function takeByTurns(rows, max) {
  const byTenant = new Map();
  for (const r of rows) byTenant.set(r.tenant_id, [...(byTenant.get(r.tenant_id) ?? []), r]);
  const queues = [...byTenant.values()];
  const out = [];
  for (let i = 0; out.length < Math.min(max, rows.length); i++) {
    for (const q of queues) if (q[i] && out.length < max) out.push(q[i]);
  }
  return out;
}
async function checkRecentMpPayments(now = Date.now()) {
  const { logger } = require('../../logger');
  const out = { checked: 0, approved: 0, review: 0, unreachable: false };
  const rows = await repo.listRecentMpLinks(MP_HELD_MARK);
  const alive = new Set(rows.map((r) => r.id));
  for (const m of [mpCheckedAt, mpReusedAt]) for (const id of m.keys()) if (!alive.has(id)) m.delete(id);
  // Medio segundo de margen: el reloj de la tarea no es exacto.
  const last = (r) => mpCheckedAt.get(r.id) ?? 0;
  const due = takeByTurns(
    rows.filter((r) => now - last(r) >= mpCheckEveryMs(r, now) - 500)
      .sort((a, b) => last(a) - last(b) || b.id - a.id), // el que más espera y, si no, el más nuevo
    MP_CHECK_BATCH
  );
  let answered = 0;
  for (let i = 0; i < due.length; i += MP_CHECK_PARALLEL) {
    const group = due.slice(i, i + MP_CHECK_PARALLEL);
    const answers = await Promise.allSettled(group.map((r) => {
      mpCheckedAt.set(r.id, now);
      return mpProvider.findPaymentByExternalReference(r.external_reference, { timeoutMs: MP_CHECK_TIMEOUT_MS });
    }));
    out.checked += group.length;
    answered += answers.filter((a) => a.status === 'fulfilled').length;
    // Nadie contestó, o MP pide bajar el ritmo (429): se corta y se espera.
    const slowDown = answers.some((a) => a.reason?.details?.httpStatus === 429);
    if (slowDown || answered === 0) out.unreachable = true;
    // De a uno: la base tiene pocas conexiones.
    for (const [j, a] of answers.entries()) {
      if (a.status !== 'fulfilled' || a.value?.status !== 'approved') continue;
      const r = group[j];
      try {
        const { mapped, held } = await applyFoundMpPayment(r.tenant_id, r.id, a.value, { actorId: null, req: null });
        if (mapped === 'APPROVED') out.approved += 1;
        else if (held === 'new') out.review += 1;
      } catch (err) {
        logger.error('mp_check_failed', { paymentId: r.id, message: err.message });
      }
    }
    if (out.unreachable) return out;
  }
  return out;
}

// ============================================================ vencimiento de pagos MP (R3 / T2, 2026-12-09)
// Un pago de MercadoPago que quedó a medias (el cliente abrió el link y no
// pagó) nunca vencía, y su mesa no se cerraba sola nunca (payments_in_flight).
// Pasado `payments.mp_pending_expire_minutes` (30 por defecto, por sucursal)
// se le pregunta a MercadoPago (fuera de la transacción):
//  - aprobado/rechazado → se aplica igual que el webhook;
//  - en proceso → se deja (hay un pago real andando);
//  - nada → EXPIRED (CREATED → CANCELLED);
//  - MP no responde → se reintenta en la próxima vuelta.
// Si después igual llega aprobado, EXPIRED → APPROVED lo registra.
const MP_EXPIRE_DEFAULT_MINUTES = 30;
async function mpExpireMinutes(tenantId, branchId, cache) {
  const key = `${tenantId}:${branchId}`;
  if (!cache.has(key)) {
    const all = await require('../platform/settings.repository').getAll(tenantId, branchId); // sucursal pisa empresa
    const v = all['payments.mp_pending_expire_minutes'];
    cache.set(key, typeof v === 'number' ? v : MP_EXPIRE_DEFAULT_MINUTES);
  }
  return cache.get(key);
}
async function expireStaleMpPayments() {
  const { logger } = require('../../logger');
  const out = { expired: 0, resolved: 0 };
  const cache = new Map();
  for (const r of await repo.listStaleMpPayments(5)) {
    try {
      const minutes = await mpExpireMinutes(r.tenant_id, r.branch_id, cache);
      if (Number(r.age_minutes) < minutes) continue;
      let real = null;
      if (r.status === 'PENDING') {
        try {
          real = await mpProvider.findPaymentByExternalReference(r.external_reference);
        } catch (err) {
          if (err.code !== 'MP_NOT_CONFIGURED') { logger.warn('mp_expire_check_failed', { paymentId: r.id, message: err.message }); continue; }
        }
      }
      const res = await withTransaction(async (conn) => {
        const p = await repo.lockPayment(r.tenant_id, r.id, conn);
        if (!p || !['CREATED', 'PENDING'].includes(p.status)) return null; // ya se resolvió por otro camino
        if (real) {
          if (p.status !== 'PENDING') return null;
          const upd = await applyMpPaymentUpdate(r.tenant_id, p, real, conn);
          if (upd.held) return { kind: 'held', isNew: upd.held === 'new', paidLink: upd.paidLink, p };
          return upd.mapped ? { kind: 'resolved', mapped: upd.mapped, paidLink: upd.paidLink, p } : null; // en proceso: se deja
        }
        const target = p.status === 'PENDING' ? 'EXPIRED' : 'CANCELLED';
        await repo.setPaymentStatus(r.tenant_id, p.id, target, { statusDetail: `Vencido: sin pago en Mercado Pago tras ${minutes} min` }, conn);
        return { kind: 'expired', target, p };
      });
      if (!res) continue;
      if (res.paidLink) await closeMpLink(res.paidLink);
      const { p } = res;
      if (res.kind === 'held') {
        if (res.isNew) await announceReview(p.tenant_id, p.branch_id, p.id);
        continue;
      }
      if (res.kind === 'expired') {
        out.expired += 1;
        await writeAudit({ req: null, tenantId: p.tenant_id, branchId: p.branch_id, entityType: 'payment', entityId: p.id, action: 'auto_expire', before: { status: p.status }, after: { status: res.target } });
      } else {
        out.resolved += 1;
        if (res.mapped === 'APPROVED') await announceApproved(p.tenant_id, p.branch_id, p.id);
      }
      if (p.session_id) await notifySession(p.tenant_id, p.session_id, p.branch_id);
    } catch (err) {
      logger.error('mp_expire_failed', { paymentId: r.id, message: err.message });
    }
  }
  return out;
}

// ============================================================ devoluciones
// Devoluciones por MercadoPago (F0-pre, 2026-12-22, decisión del dueño):
// APAGADAS de fábrica, por empresa (la sucursal puede pisarlo) con
// `payments.mp_refunds_enabled`. Apagadas, un pago de MP sólo se puede
// ANOTAR como «devolución hecha por fuera» (`manual: true`): mismo camino
// contable que siempre, sin llamar a MercadoPago. El efectivo no cambia.
const MP_REFUNDS_KEY = 'payments.mp_refunds_enabled';
async function mpRefundsEnabled(tenantId, branchId) {
  const all = await require('../platform/settings.repository').getAll(tenantId, branchId ?? null); // sucursal pisa empresa
  return all[MP_REFUNDS_KEY] === true;
}

// Al devolver lo que una mesa tenía de más, los pedidos cancelados que ya
// estaban pagos quedan devueltos: si no, volverían a figurar para devolver.
// `settled`: ya no sobra nada en la mesa, así que no se debe ninguno.
async function markCancelledOrdersRefunded(tenantId, sessionId, cents, settled, conn) {
  const [orders] = await conn.query(
    `SELECT id, total FROM orders WHERE tenant_id = :tenantId AND session_id = :sessionId
        AND status = 'CANCELLED' AND payment_status IN ('PAID','PARTIALLY_PAID') ORDER BY id FOR UPDATE`,
    { tenantId, sessionId }
  );
  let left = cents;
  for (const o of orders) {
    const total = toCents(o.total);
    if (!settled && total > left) break;
    await ordersRepo.setOrderPaymentStatus(tenantId, o.id, 'REFUNDED', conn);
    left -= total;
  }
}

async function refundPayment(tenantId, paymentId, input, actor) {
  const manual = input.manual === true;
  const peek = await repo.findPayment(tenantId, paymentId);
  if (!peek) throw new NotFoundError('Ese pago no existe.');
  const isMp = peek.provider === 'MERCADOPAGO';
  if (isMp && !manual && !(await mpRefundsEnabled(tenantId, peek.branch_id))) {
    throw new ConflictError(
      'Las devoluciones por Mercado Pago están apagadas. Hacela desde tu cuenta de Mercado Pago y después registrala acá con «Registrar devolución hecha por fuera».',
      { code: 'MP_REFUNDS_DISABLED' }
    );
  }
  const manualMp = isMp && manual;

  const result = await withTransaction(async (conn) => {
    const payment = await repo.lockPayment(tenantId, paymentId, conn);
    if (!payment) throw new NotFoundError('Ese pago no existe.');
    // Un pago de MP que MercadoPago ya avisó como devuelto (REFUNDED por el
    // webhook, sin fila en refunds) se puede ANOTAR hasta su monto: es el
    // caso normal si el dueño devuelve desde el panel de MercadoPago.
    const alreadyRefundedByMp = manualMp && payment.status === 'REFUNDED';
    if (!SETTLED_LIKE.has(payment.status) && !alreadyRefundedByMp) throw new ConflictError('Ese pago no se puede devolver en su estado actual.');

    // Lo que sobró (devolución pendiente) nunca se sumó a la cuenta: acá sólo se
    // devuelve lo que sí cuenta. Mezclarlos dejaba la mesa debiendo de más.
    const credit = await repo.creditOf(tenantId, paymentId, conn);
    const alreadyRefunded = credit.refunded;
    const pendingCents = toCents(credit.pending);
    const refundableCents = toCents(credit.captured) - toCents(alreadyRefunded) - pendingCents;
    if (pendingCents > 0 && (input.amount == null || toCents(input.amount) > refundableCents)) {
      throw new ConflictError(
        `De este pago sobraron $ ${fromCents(pendingCents)}: esa devolución se anota en Caja → Conciliación, con «Ya devolví la plata». Si no está en la lista, buscala en Resueltos y pedile al encargado que la vuelva a la lista.`
        + (refundableCents > 0 ? ` Desde acá se pueden devolver hasta $ ${fromCents(refundableCents)}: escribí ese monto o uno menor.` : ''),
        { code: 'EXCESS_PENDING' }
      );
    }
    const amountCents = input.amount != null ? toCents(input.amount) : refundableCents;
    if (amountCents <= 0 || amountCents > refundableCents) throw new ValidationError('El monto de la devolución no es válido.');

    if (payment.provider === 'MERCADOPAGO' && payment.provider_ref && !manualMp) {
      await mpProvider.refund(payment.provider_ref, fromCents(amountCents)); // tira DomainError humano si falla
    }
    if (payment.provider === 'CASH' && payment.cash_session_id) {
      // sólo se refleja en la caja si todavía está abierta — una caja
      // cerrada no se vuelve a tocar (queda como ajuste contable aparte).
      const cashSession = await cashRepo.findSession(tenantId, payment.cash_session_id, conn);
      if (cashSession && cashSession.status === 'OPEN') {
        await cashService.recordCashMovementForPayment(tenantId, payment.cash_session_id, {
          type: 'REFUND', amount: fromCents(-amountCents), paymentId, actorUserId: actor.actorId ?? null,
        }, conn);
      }
    }
    await repo.createRefund(tenantId, paymentId, {
      amount: fromCents(amountCents), reason: input.reason, createdBy: actor.actorId ?? null,
      providerRef: manualMp ? input.mpOperationId ?? null : null,
    }, conn);
    await repo.addTransaction(tenantId, paymentId, { type: 'REFUND', amount: fromCents(-amountCents), status: manualMp ? 'refunded_manual' : 'refunded' }, conn);

    const fullyRefunded = toCents(alreadyRefunded) + amountCents >= toCents(credit.captured);
    if (!alreadyRefundedByMp) { // ya está REFUNDED: el estado no cambia
      const newStatus = fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      assertPaymentTransition(payment.status, newStatus);
      await repo.setPaymentStatus(tenantId, paymentId, newStatus, {}, conn);
    }

    if (payment.session_id) {
      const fresh = await tablesRepo.lockSession(tenantId, payment.session_id, conn);
      const paid = toCents(fresh.paid_amount);
      const surplus = Math.max(0, paid - toCents(fresh.total_amount));
      const closed = ['CLOSED', 'FORCE_CLOSED', 'ABANDONED'].includes(fresh.status);
      // Mesa cerrada: sólo se descuenta lo que tenía de más (así deja de figurar
      // para devolver); nunca queda debiendo después de cerrada.
      const lower = closed ? Math.min(surplus, amountCents) : amountCents;
      if (lower > 0) {
        await tablesRepo.setSessionAmounts(tenantId, payment.session_id, fromCents(Math.max(0, paid - lower)), conn);
        if (!closed) await syncSessionStatus(tenantId, payment.session_id, conn);
      }
      if (surplus > 0) await markCancelledOrdersRefunded(tenantId, payment.session_id, Math.min(surplus, amountCents), amountCents >= surplus, conn);
    } else if (payment.order_id) {
      // Lo que sobró no era del pedido: alcanza con devolver todo lo que contaba.
      await ordersRepo.setOrderPaymentStatus(tenantId, payment.order_id, amountCents === refundableCents ? 'REFUNDED' : 'PARTIALLY_PAID', conn);
    }
    return { branchId: payment.branch_id, sessionId: payment.session_id };
  });
  await writeAudit({
    req: actor.req, tenantId, branchId: result.branchId, entityType: 'payment', entityId: paymentId,
    action: manualMp ? 'refund_manual' : 'refund', reason: input.reason,
    after: manualMp ? { amount: input.amount ?? null, mpOperationId: input.mpOperationId ?? null } : { amount: input.amount ?? null },
  });
  if (result.sessionId) await notifySession(tenantId, result.sessionId, result.branchId);
  return getPayment(tenantId, paymentId);
}

// Conciliación (prompt.txt §34) — construida a partir de NUESTRO propio
// ledger, no de un reporte externo de MercadoPago (no hay cuenta real en
// este entorno para cruzar contra ella — ver FASE7.md). Igual detecta las
// categorías de discrepancia que puede ver el propio sistema: pagos que
// quedaron PENDING sin resolver, pedidos de mostrador entregados sin
// cobrar, mesas cerradas por la fuerza con saldo, y excedentes sin devolver.
async function getReconciliation(tenantId, branchId, { staleMinutes = 30 } = {}) {
  const [staleRes, unpaidRes, forceClosedRes, refundsRes, cancelledPaidRes, overpaidRes] = await Promise.all([
    pool.query(
      `SELECT p.id, p.public_id, p.kind, p.amount, p.currency, p.created_at,
              t.code AS table_code, o.public_id AS order_public_id
         FROM payments p
         LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
         LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
         LEFT JOIN orders o ON o.id = p.order_id AND o.tenant_id = p.tenant_id
        WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND p.status = 'PENDING'
          AND p.created_at < DATE_SUB(NOW(), INTERVAL :staleMinutes MINUTE)
        ORDER BY p.created_at`,
      { tenantId, branchId, staleMinutes }
    ),
    pool.query(
      `SELECT id, public_id, total, currency, channel, status, delivered_at FROM orders
        WHERE tenant_id = :tenantId AND branch_id = :branchId AND session_id IS NULL
          AND payment_status = 'UNPAID' AND status IN ('DELIVERED','COMPLETED')
        ORDER BY delivered_at DESC LIMIT 100`,
      { tenantId, branchId }
    ),
    pool.query(
      `SELECT s.id, s.public_id, s.total_amount, s.paid_amount, s.currency, s.closed_at, t.code AS table_code
         FROM table_sessions s LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
        WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId AND s.status = 'FORCE_CLOSED'
          AND s.paid_amount < s.total_amount
        ORDER BY s.closed_at DESC LIMIT 100`,
      { tenantId, branchId }
    ),
    pool.query(
      `SELECT r.id, r.payment_id, r.amount, r.reason, r.created_at, p.public_id AS payment_public_id,
              t.code AS table_code, o.public_id AS order_public_id
         FROM refunds r JOIN payments p ON p.id = r.payment_id
         LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
         LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
         LEFT JOIN orders o ON o.id = p.order_id AND o.tenant_id = p.tenant_id
        WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND r.status = 'PENDING'
        ORDER BY r.created_at DESC LIMIT 100`,
      { tenantId, branchId }
    ),
    // pedidos cancelados que ya estaban cobrados: el dinero sigue cobrado,
    // alguien tiene que decidir qué hacer (falla 5, sin devolución automática)
    pool.query(
      `SELECT o.id, o.public_id, o.session_id, o.total, o.currency, o.payment_status, o.cancel_reason, o.cancelled_at,
              t.code AS table_code
         FROM orders o
         LEFT JOIN table_sessions s ON s.id = o.session_id AND s.tenant_id = o.tenant_id
         LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
        WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.status = 'CANCELLED'
          AND o.payment_status IN ('PAID','PARTIALLY_PAID')
        ORDER BY o.cancelled_at DESC LIMIT 100`,
      { tenantId, branchId }
    ),
    // Mesas cobradas de MÁS (cancelaron o quitaron algo ya pagado; R4/T1,
    // 2026-12-09): la mesa se puede cerrar, pero la diferencia queda acá.
    pool.query(
      `SELECT s.id, s.public_id, s.status, s.total_amount, s.paid_amount, s.currency, s.closed_at, s.opened_at, t.code AS table_code
         FROM table_sessions s JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
        WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId AND s.paid_amount > s.total_amount
        ORDER BY COALESCE(s.closed_at, s.opened_at) DESC LIMIT 100`,
      { tenantId, branchId }
    ),
  ]);
  return {
    stalePending: staleRes[0],
    unpaidCounterOrders: unpaidRes[0],
    forceClosedWithBalance: forceClosedRes[0],
    pendingRefunds: refundsRes[0],
    cancelledPaidOrders: cancelledPaidRes[0],
    overpaidSessions: overpaidRes[0],
    // Mesas con saldo y sin actividad ("colgadas", falla 8 parte 2A).
    staleSessions: await require('../tables/tables.service').listStaleSessions(tenantId, branchId),
  };
}

module.exports = {
  mpRefundsEnabled, markCancelledOrdersRefunded, notifySession, applyExcessToSession, creditMpBeforeCash,
  getSessionBalance, chargeSession, splitEqual, chargeOrder,
  processMpWebhookNotification, checkPendingMpPayment, refundPayment, expireStaleMpPayments, checkRecentMpPayments,
  getPayment, listPayments, getReconciliation,
  // Re-sincroniza el status de la mesa contra su saldo real — lo usa
  // orders.service.js (require diferido, evita el ciclo con
  // payments.service.js) después de que un agregado/quitado de ítem
  // post-confirmación mueve total_amount, para que un saldo que quedó en
  // $0 no deje la mesa "atascada" en un status que no puede ir a CLOSED
  // directo (bug real de la aceptación).
  syncSessionStatus,
  // exportado para tests
  _mapMpStatus: mapMpStatus,
};
