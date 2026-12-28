const pool = require('../../db');
const { ConflictError, NotFoundError } = require('../../errors');
const { writeAudit } = require('../../audit/audit');
const { toCents, fromCents } = require('../catalog/pricing');
const repo = require('./payments.repository');
const tablesRepo = require('../tables/tables.repository');
const ordersRepo = require('../orders/orders.repository');
const cashRepo = require('../cash/cash.repository');
const { SETTLED_LIKE } = require('./payment.stateMachine');
const { retryOnDeadlock } = require('../../withTransaction');
const { publish } = require('../../http/sse');

// Conciliación como lista de tareas (KNOWN_ISSUES 5.58). Lee los mismos casos
// que `getReconciliation` y permite:
//  - ARCHIVARLOS con quién y cuándo (no mueve plata);
//  - anotar que YA SE DEVOLVIÓ la plata (`returnCase`): única función de acá que
//    toca devoluciones y caja. Nunca llama a Mercado Pago.
//
// entity_id: EXCESS → refunds.id · UNPAID_ORDER y CANCELLED → orders.id ·
// FORCED y OVERPAID → table_sessions.id.
const MAX_PER_TYPE = 200;
const HELD = 'Monto distinto en Mercado Pago'; // = MP_HELD_MARK de payments.service

// Lo ya archivado no se trae. Clave: tipo + id + monto (si el monto cambia, vuelve).
const pending = (type, id, amount, hasTable) => (!hasTable ? '' : `AND NOT EXISTS (
  SELECT 1 FROM reconciliation_resolutions rr
   WHERE rr.tenant_id = :tenantId AND rr.case_type = '${type}' AND rr.entity_id = ${id} AND rr.amount = ${amount})`);

// Lo que entró y sigue contando en la cuenta (ver creditOf en payments.repository).
const creditSql = (cond) => `(SELECT COALESCE(SUM(GREATEST(p2.amount, COALESCE((SELECT SUM(tx.amount) FROM payment_transactions tx WHERE tx.payment_id = p2.id AND tx.type = 'CAPTURE'), 0))
      - COALESCE((SELECT SUM(r2.amount) FROM refunds r2 WHERE r2.payment_id = p2.id AND r2.status IN ('APPROVED','PENDING')), 0)), 0)
    FROM payments p2 WHERE p2.tenant_id = :tenantId AND ${cond} AND p2.status IN ('APPROVED','SETTLED','PARTIALLY_REFUNDED','REFUNDED'))`;
const providersSql = (cond) => `(SELECT GROUP_CONCAT(DISTINCT p3.provider) FROM payments p3 WHERE p3.tenant_id = :tenantId AND ${cond}
    AND p3.status IN ('APPROVED','SETTLED','PARTIALLY_REFUNDED','REFUNDED'))`;
const returnedSql = (cond) => `(SELECT COALESCE(SUM(r4.amount), 0) FROM refunds r4 JOIN payments p4 ON p4.id = r4.payment_id
   WHERE p4.tenant_id = :tenantId AND ${cond} AND r4.status = 'APPROVED')`;
// Mercado Pago avisó que devolvió algo que acá todavía no se anotó.
const mpBackSql = (cond) => `EXISTS (SELECT 1 FROM payments p5 WHERE p5.tenant_id = :tenantId AND ${cond} AND p5.provider = 'MERCADOPAGO'
    AND GREATEST(IF(p5.status = 'REFUNDED', p5.amount, 0),
          COALESCE((SELECT -SUM(t5.amount) FROM payment_transactions t5 WHERE t5.payment_id = p5.id AND t5.status = 'mp_money_back'), 0))
      > COALESCE((SELECT SUM(r5.amount) FROM refunds r5 WHERE r5.payment_id = p5.id AND r5.status = 'APPROVED'), 0))`;
// Pedido de mostrador: lo que queda por devolver de lo que se cobró.
const CANCELLED_AMOUNT = `(CASE WHEN o.session_id IS NULL AND ${creditSql('p2.order_id = o.id')} > 0
  THEN LEAST(o.total, ${creditSql('p2.order_id = o.id')}) ELSE o.total END)`;

const queries = (has) => ({
  STALE: `SELECT p.id, p.amount, p.created_at AS at, p.provider, NULL AS reason, t.code AS table_code, o.public_id AS order_public_id
      FROM payments p
      LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
      LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
      LEFT JOIN orders o ON o.id = p.order_id AND o.tenant_id = p.tenant_id
     WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND p.status = 'PENDING'
       AND p.created_at < DATE_SUB(NOW(), INTERVAL 30 MINUTE)
     ORDER BY p.id DESC LIMIT :max`,
  UNPAID_ORDER: `SELECT o.id, o.total AS amount, o.delivered_at AS at, NULL AS reason, NULL AS table_code, o.public_id AS order_public_id
      FROM orders o
     WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.session_id IS NULL
       AND o.payment_status = 'UNPAID' AND o.status IN ('DELIVERED','COMPLETED')
       ${pending('UNPAID_ORDER', 'o.id', 'o.total', has)}
     ORDER BY o.id DESC LIMIT :max`,
  FORCED: `SELECT s.id, s.total_amount - s.paid_amount AS amount, s.closed_at AS at, s.close_reason AS reason, t.code AS table_code, NULL AS order_public_id
      FROM table_sessions s LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
     WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId AND s.status = 'FORCE_CLOSED' AND s.paid_amount < s.total_amount
       ${pending('FORCED', 's.id', '(s.total_amount - s.paid_amount)', has)}
     ORDER BY s.id DESC LIMIT :max`,
  EXCESS: `SELECT r.id, r.amount, r.created_at AS at, r.reason, t.code AS table_code, o.public_id AS order_public_id,
           s.status AS session_status, p.provider AS paid_with, r.amount AS credit, ${returnedSql('p4.id = p.id')} AS returned, ${mpBackSql('p5.id = p.id')} AS mp_returned,
           (p.status = 'CANCELLED' AND COALESCE(p.status_detail, '') LIKE '${HELD}%') AS held
      FROM refunds r JOIN payments p ON p.id = r.payment_id
      LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
      LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
      LEFT JOIN orders o ON o.id = p.order_id AND o.tenant_id = p.tenant_id
     WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND r.status = 'PENDING'
       ${pending('EXCESS', 'r.id', 'r.amount', has)}
     ORDER BY r.id DESC LIMIT :max`,
  // Si la mesa quedó cobrada de más, es la misma plata: se muestra una vez (OVERPAID).
  CANCELLED: `SELECT o.id, ${CANCELLED_AMOUNT} AS amount, o.cancelled_at AS at, o.cancel_reason AS reason, t.code AS table_code, o.public_id AS order_public_id,
           o.payment_status = 'PARTIALLY_PAID' AS partial, o.session_id, s.status AS session_status,
           IF(o.session_id IS NULL, ${creditSql('p2.order_id = o.id')}, ${creditSql('p2.session_id = o.session_id')}) AS credit,
           IF(o.session_id IS NULL, ${providersSql('p3.order_id = o.id')}, ${providersSql('p3.session_id = o.session_id')}) AS paid_with,
           IF(o.session_id IS NULL, 0, ${returnedSql('p4.session_id = o.session_id')}) AS returned,
           IF(o.session_id IS NULL, ${mpBackSql('p5.order_id = o.id')}, ${mpBackSql('p5.session_id = o.session_id')}) AS mp_returned
      FROM orders o
      LEFT JOIN table_sessions s ON s.id = o.session_id AND s.tenant_id = o.tenant_id
      LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
     WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.status = 'CANCELLED'
       AND o.payment_status IN ('PAID','PARTIALLY_PAID')
       AND (s.id IS NULL OR s.paid_amount <= s.total_amount)
       ${pending('CANCELLED', 'o.id', CANCELLED_AMOUNT, has)}
     ORDER BY o.id DESC LIMIT :max`,
  OVERPAID: `SELECT s.id, s.paid_amount - s.total_amount AS amount, COALESCE(s.closed_at, s.opened_at) AS at,
           (SELECT o.cancel_reason FROM orders o WHERE o.tenant_id = s.tenant_id AND o.session_id = s.id
              AND o.status = 'CANCELLED' AND o.payment_status IN ('PAID','PARTIALLY_PAID') ORDER BY o.id DESC LIMIT 1) AS reason,
           t.code AS table_code, NULL AS order_public_id, s.status AS session_status,
           ${creditSql('p2.session_id = s.id')} AS credit, ${providersSql('p3.session_id = s.id')} AS paid_with, ${returnedSql('p4.session_id = s.id')} AS returned, ${mpBackSql('p5.session_id = s.id')} AS mp_returned
      FROM table_sessions s JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
     WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId AND s.paid_amount > s.total_amount
       ${pending('OVERPAID', 's.id', '(s.paid_amount - s.total_amount)', has)}
     ORDER BY s.id DESC LIMIT :max`,
});

const CLOSED = new Set(['CLOSED', 'FORCE_CLOSED', 'ABANDONED']);
const isOpen = (c) => !!c.session_status && !CLOSED.has(c.session_status);
// Cómo se puede archivar cada caso. Vacío = sale solo al hacer lo que falta.
// `RETURNED_BEFORE`: ya había una devolución anotada por el camino viejo.
function archiveOptions(type, c) {
  const o = baseOptions(type, c);
  return Number(c.returned ?? 0) > 0 && o.length ? ['RETURNED_BEFORE', ...o] : o;
}
function baseOptions(type, c) {
  if (type === 'UNPAID_ORDER' || type === 'FORCED') return ['LOSS', 'TEST'];
  if (type === 'CANCELLED') return ['EXCHANGED', 'TEST'];
  if (type === 'OVERPAID') return isOpen(c) ? [] : ['EXCHANGED', 'NOT_CLAIMED', 'TEST'];
  if (type === 'EXCESS') return Number(c.held) || isOpen(c) ? ['TEST'] : ['NOT_CLAIMED', 'TEST'];
  return [];
}
// Para anotar una devolución tiene que haber plata cobrada que la respalde. De un
// pedido de mesa con una parte ya devuelta no se sabe cuánto falta: a mano.
function canReturn(type, c) {
  if (!['EXCESS', 'CANCELLED', 'OVERPAID'].includes(type)) return false;
  if (type === 'CANCELLED' && c.session_id && Number(c.partial)) return false;
  return toCents(c.credit ?? 0) >= toCents(c.amount);
}
function labelOf(c) {
  if (c.table_code) return `Mesa ${c.table_code}`.slice(0, 60);
  return c.order_public_id ? `Pedido #${c.order_public_id.slice(-5)}` : 'Sin mesa';
}

async function readCases(tenantId, branchId, has, conn) {
  const cases = [];
  let truncated = false;
  // De a una: el servidor tiene pocas conexiones y esto no apura.
  for (const [type, sql] of Object.entries(queries(has))) {
    const [rows] = await conn.query(sql, { tenantId, branchId, max: MAX_PER_TYPE + 1 });
    if (rows.length > MAX_PER_TYPE) { truncated = true; rows.pop(); }
    for (const c of rows) {
      cases.push({
        type, id: c.id, amount: c.amount, at: c.at, label: labelOf(c), reason: c.reason ?? null,
        held: !!Number(c.held ?? 0), partial: !!Number(c.partial ?? 0), tableOpen: isOpen(c), canCheck: type === 'STALE' && c.provider === 'MERCADOPAGO',
        options: archiveOptions(type, c),
        canReturn: canReturn(type, c),
        paidWith: c.paid_with ? String(c.paid_with).split(',') : [],
        returned: Number(c.returned ?? 0) > 0 ? Number(c.returned).toFixed(2) : null,
        mpReturned: !!Number(c.mp_returned ?? 0),
        // Cancelado en una mesa donde no sobra nada: esa plata cuenta para otros
        // pedidos. Puede no debérsele a nadie, o a quien pagó lo suyo: a mano.
        covered: type === 'CANCELLED' && !!c.session_id,
        leavesDebt: type === 'CANCELLED' && isOpen(c),
      });
    }
  }
  return { cases, truncated };
}
const noTable = (e) => e?.code === 'ER_NO_SUCH_TABLE';
// Sin la migración 0022 la lista se ve igual; lo que no se puede es archivar.
async function loadCases(tenantId, branchId, conn = pool) {
  try {
    return { ...(await readCases(tenantId, branchId, true, conn)), archiveReady: true };
  } catch (e) {
    if (!noTable(e)) throw e;
    return { ...(await readCases(tenantId, branchId, false, conn)), archiveReady: false };
  }
}

async function listCases(tenantId, branchId) {
  const turn = countTurn;
  const r = await loadCases(tenantId, branchId);
  const stale = await require('../tables/tables.service').listStaleSessions(tenantId, branchId);
  for (const s of stale) {
    r.cases.push({
      type: 'STALE_TABLE', id: s.id, amount: (Number(s.total_amount) - Number(s.paid_amount)).toFixed(2),
      at: s.opened_at ?? null, label: `Mesa ${s.table_code}`, reason: null, held: false, partial: false, tableOpen: true, canCheck: false, options: [], canReturn: false, paidWith: [], returned: null, mpReturned: false, covered: false, leavesDebt: false,
    });
  }
  r.cases.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  if (turn === countTurn) counted.set(`${tenantId}:${branchId}`, { at: Date.now(), n: r.cases.length });
  return r;
}

// Cuántos casos hay, para el número de «Caja» en el menú. Son varias consultas y
// lo piden todos los celulares: como mucho una vez por minuto por sucursal. Abrir
// Conciliación lo actualiza; archivar, devolver o reabrir lo invalida.
const COUNT_TTL_MS = 60_000;
const counted = new Map(); // `${tenantId}:${branchId}` -> { at, n } | { at, wait }
let countTurn = 0; // una lectura empezada antes de resolver algo no pisa la cuenta
async function countCases(tenantId, branchId) {
  const k = `${tenantId}:${branchId}`;
  const hit = counted.get(k);
  if (hit && Date.now() - hit.at < COUNT_TTL_MS) return hit.wait ?? hit.n;
  const wait = listCases(tenantId, branchId).then((r) => r.cases.length);
  counted.set(k, { at: Date.now(), wait });
  try { return await wait; } catch (e) { if (counted.get(k)?.wait === wait) counted.delete(k); throw e; }
}
function changedCases(tenantId) {
  countTurn += 1;
  for (const k of counted.keys()) if (k.startsWith(`${tenantId}:`)) counted.delete(k);
  publish({ tenantId, topic: 'payments', event: 'recon_changed', data: {} }); // que baje el número en todos
}
function _resetCountCache() { countTurn += 1; counted.clear(); }

const notReady = () => new ConflictError('Todavía no se puede archivar: falta actualizar la base de datos.', { code: 'MIGRATION_PENDING' });
const keyOf = (c) => `${c.type}:${c.id}:${c.amount}`;

// Archivar, devolver y volver a la lista van de a uno por empresa: así nadie
// archiva un caso mientras otro lo está anotando como devuelto. Se toma antes que
// cualquier fila, por eso no se traba con los cobros.
async function withReconLock(tenantId, fn) {
  const conn = await pool.getConnection();
  const name = `recon:${tenantId}`;
  let got = false;
  try {
    const [[l]] = await conn.query('SELECT GET_LOCK(?, 1) AS ok', [name]);
    got = l.ok === 1;
    if (!got) throw new ConflictError('Otra persona está usando Conciliación en este momento. Probá de nuevo.', { code: 'RECON_BUSY' });
    const out = await fn(conn);
    changedCases(tenantId);
    return out;
  } finally {
    try {
      if (got) await conn.query('SELECT RELEASE_LOCK(?)', [name]);
      conn.release();
    } catch { conn.destroy(); } // soltar la conexión también suelta el turno
  }
}

const HOW = { CASH: 'en efectivo', MERCADOPAGO: 'por Mercado Pago', TRANSFER: 'por transferencia' };
const changed = () => new ConflictError('Ese caso ya se resolvió o cambió el monto. No devuelvas nada más sin mirar la lista de nuevo.', { code: 'CASE_CHANGED' });

// «Ya devolví la plata»: anota una devolución que YA se hizo. No le manda nada a
// Mercado Pago. En efectivo, descuenta de la caja elegida. Todo o nada, una vez.
async function returnCase(tenantId, input, actor) {
  const done = await retryOnDeadlock(() => withReconLock(tenantId, async (conn) => {
    const { cases, archiveReady } = await loadCases(tenantId, input.branchId, conn);
    if (!archiveReady) throw notReady();
    const c = cases.find((x) => keyOf(x) === keyOf(input));
    if (!c) throw changed();
    if (!c.canReturn) throw new ConflictError('Los pagos anotados no alcanzan para esa devolución. Revisalo en Historial de pagos.', { code: 'RETURN_NOT_ALLOWED' });
    if (c.covered && !input.confirmCovered) {
      throw new ConflictError('En esa mesa no sobra plata. Devolvela sólo si revisaste que le corresponde al cliente, y confirmalo.', { code: 'RETURN_COVERED' });
    }
    if (c.mpReturned && input.method !== 'MERCADOPAGO' && !input.confirmRepeat) {
      throw new ConflictError('Mercado Pago avisó que esa plata ya se devolvió. No la devuelvas de nuevo: anotala como devuelta desde Mercado Pago.', { code: 'RETURN_REPEATED' });
    }
    if (c.returned && !input.confirmRepeat) {
      throw new ConflictError(`Ojo: acá ya se anotó una devolución de $ ${c.returned}. Confirmá que ésta es otra.`, { code: 'RETURN_REPEATED' });
    }
    if (input.method === 'MERCADOPAGO') {
      if (!c.paidWith.includes('MERCADOPAGO')) throw new ConflictError('Eso no se pagó con Mercado Pago. Elegí cómo devolviste la plata.', { code: 'RETURN_METHOD' });
    }
    if (input.operationId) {
      const [[used]] = await conn.query('SELECT id FROM refunds WHERE tenant_id = :tenantId AND provider_ref = :ref LIMIT 1', { tenantId, ref: input.operationId });
      if (used) throw new ConflictError('Ese número de operación ya está anotado en otra devolución.', { code: 'OPERATION_USED' });
    }
    try {
      const r = await recordReturn(tenantId, c, input, actor, conn);
      await conn.commit();
      return { ...r, case: c };
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    }
  }));
  await writeAudit({
    req: actor.req, tenantId, branchId: input.branchId, entityType: 'reconciliation', entityId: input.branchId, action: 'return',
    after: {
      case: keyOf(input), method: input.method, refundIds: done.refundIds, cashSessionId: done.cashSessionId,
      operationId: input.operationId ?? null, receivedBy: input.receivedBy ?? null, repeated: !!input.confirmRepeat, covered: !!input.confirmCovered,
    },
  });
  if (done.sessionId) await require('./payments.service').notifySession(tenantId, done.sessionId, input.branchId);
  return { ok: true, amount: input.amount, detail: done.detail };
}

// Orden de bloqueo: pagos → mesa → pedido → caja (el mismo de los cobros). Todo
// se vuelve a comprobar con las filas bloqueadas.
async function recordReturn(tenantId, c, input, actor, conn) {
  const cents = toCents(input.amount);
  const p = { tenantId, id: c.id };
  const isExcess = c.type === 'EXCESS';
  let sessionId = null;
  let paymentIds;
  let mainPayment = null; // el que se nombra en el movimiento de caja
  if (isExcess) {
    const [rows] = await conn.query('SELECT payment_id FROM refunds WHERE tenant_id = :tenantId AND id = :id', p);
    paymentIds = rows.map((r) => r.payment_id);
  } else {
    if (c.type === 'OVERPAID') sessionId = c.id;
    else [[{ session_id: sessionId }]] = await conn.query('SELECT session_id FROM orders WHERE tenant_id = :tenantId AND id = :id', p);
    const [rows] = await conn.query(
      `SELECT id FROM payments WHERE tenant_id = :tenantId AND ${sessionId ? 'session_id = :sessionId' : 'order_id = :id'} ORDER BY id`,
      { ...p, sessionId }
    );
    paymentIds = rows.map((r) => r.id);
  }
  // La transacción empieza recién acá y lo primero que hace es bloquear: así, lo
  // que se lee después está al día.
  await conn.beginTransaction();
  const payments = [];
  for (const id of paymentIds) payments.push(await repo.lockPayment(tenantId, id, conn));
  const session = sessionId ? await tablesRepo.lockSession(tenantId, sessionId, conn) : null;
  const order = c.type === 'CANCELLED' ? await ordersRepo.lockOrder(tenantId, c.id, conn) : null;

  let cash = null;
  if (input.method === 'CASH') {
    cash = await cashRepo.lockSession(tenantId, input.cashSessionId, conn);
    if (!cash || cash.branch_id !== input.branchId) throw new NotFoundError('Esa caja no existe en esta sucursal.');
    if (cash.status !== 'OPEN') throw new ConflictError('Esa caja ya está cerrada. Elegí una caja abierta.', { code: 'CASH_CLOSED' });
  }
  const detail = [
    `Devuelto ${HOW[input.method]}`, input.receivedBy ? ` a ${input.receivedBy}` : '',
    input.operationId ? ` (operación ${input.operationId})` : '', '.', c.reason ? ` Motivo: ${c.reason}` : '',
  ].join('').slice(0, 300);
  const ref = input.operationId || null;
  const refundIds = [];
  const setStatus = async (pay) => {
    if (!SETTLED_LIKE.has(pay.status)) return; // retenido (CANCELLED) o ya REFUNDED por Mercado Pago
    const cr = await repo.creditOf(tenantId, pay.id, conn);
    await repo.setPaymentStatus(tenantId, pay.id, toCents(cr.refunded) >= toCents(cr.captured) ? 'REFUNDED' : 'PARTIALLY_REFUNDED', {}, conn);
  };
  const addTx = (pay, amountCents) => repo.addTransaction(tenantId, pay.id, {
    type: 'REFUND', amount: fromCents(-amountCents), status: `returned_${input.method.toLowerCase()}`,
  }, conn);

  if (isExcess) {
    // Nunca se sumó a la cuenta: se cierra esa misma línea y la mesa no cambia.
    // La fecha pasa a ser la de la devolución: es la que usan los reportes.
    const [u] = await conn.query(
      `UPDATE refunds SET status = 'APPROVED', reason = :detail, provider_ref = :ref, created_by = :by, created_at = NOW()
        WHERE tenant_id = :tenantId AND id = :id AND status = 'PENDING' AND amount = :amount`,
      { ...p, detail, ref, by: actor.actorId ?? null, amount: input.amount }
    );
    if (u.affectedRows !== 1) throw changed();
    refundIds.push(c.id);
    mainPayment = payments[0].id;
    await addTx(payments[0], cents);
    await setStatus(payments[0]);
  } else {
    const surplus = session ? toCents(session.paid_amount) - toCents(session.total_amount) : 0;
    if (c.type === 'OVERPAID' && surplus !== cents) throw changed();
    if (order && (order.status !== 'CANCELLED' || !['PAID', 'PARTIALLY_PAID'].includes(order.payment_status) || surplus > 0)) throw changed();
    // Primero los pagos del mismo medio con que se devolvió; del más nuevo al más viejo.
    const usable = payments.filter((x) => SETTLED_LIKE.has(x.status) || x.status === 'REFUNDED');
    usable.sort((a, b) => (b.provider === input.method) - (a.provider === input.method) || b.id - a.id);
    let left = cents;
    let orderCredit = 0;
    for (const pay of usable) {
      const cr = await repo.creditOf(tenantId, pay.id, conn);
      const free = toCents(cr.captured) - toCents(cr.refunded) - toCents(cr.pending);
      if (free <= 0) continue;
      orderCredit += free;
      if (input.method === 'MERCADOPAGO' && pay.provider !== 'MERCADOPAGO') continue;
      const take = Math.min(free, left);
      if (take <= 0) continue;
      refundIds.push(await repo.createRefund(tenantId, pay.id, { amount: fromCents(take), reason: detail, createdBy: actor.actorId ?? null, providerRef: ref }, conn));
      mainPayment ??= pay.id;
      await addTx(pay, take);
      await setStatus(pay);
      left -= take;
    }
    // Mostrador: si otro devolvió una parte recién, el monto ya no es éste.
    if (order && !session && Math.min(orderCredit, toCents(order.total)) !== cents) throw changed();
    if (left > 0) {
      throw new ConflictError(input.method === 'MERCADOPAGO'
        ? 'Con Mercado Pago se pagó menos que eso. Revisá cómo devolviste la plata.'
        : 'Los pagos anotados no alcanzan para esa devolución. Revisalo en Historial de pagos.', { code: 'RETURN_NOT_ALLOWED' });
    }
    const closed = session && CLOSED.has(session.status);
    if (session && (c.type === 'OVERPAID' || !closed)) {
      await tablesRepo.setSessionAmounts(tenantId, sessionId, fromCents(Math.max(0, toCents(session.paid_amount) - cents)), conn);
      if (!closed) await require('./payments.service').syncSessionStatus(tenantId, sessionId, conn);
    }
    if (order) await ordersRepo.setOrderPaymentStatus(tenantId, order.id, 'REFUNDED', conn);
    else await require('./payments.service').markCancelledOrdersRefunded(tenantId, sessionId, cents, true, conn);
  }
  if (cash) {
    await cashRepo.addMovement(tenantId, cash.branch_id, cash.id, {
      type: 'REFUND', amount: fromCents(-cents), paymentId: mainPayment,
      reason: `${c.label}: devolución${input.receivedBy ? ` a ${input.receivedBy}` : ''} (Conciliación)`, actorUserId: actor.actorId ?? null,
    }, conn);
  }
  await conn.query(
    `INSERT INTO reconciliation_resolutions (tenant_id, branch_id, case_type, entity_id, amount, resolution, label, case_at, resolved_by)
     VALUES (:tenantId, :branchId, 'RETURNED', :refundId, :amount, 'RETURNED', :label, :at, :by)`,
    { tenantId, branchId: input.branchId, refundId: refundIds[0], amount: input.amount, label: c.label, at: c.at, by: actor.actorId ?? null }
  );
  return { refundIds, detail, cashSessionId: cash?.id ?? null, sessionId: session && !CLOSED.has(session.status) ? sessionId : null };
}

// Archiva los casos elegidos. Se vuelven a leer: si otro ya lo resolvió o
// cambió el monto, ese caso se saltea y se avisa cuántos fueron.
function resolveCases(tenantId, input, actor) {
  return withReconLock(tenantId, (conn) => resolveLocked(tenantId, input, actor, conn));
}
async function resolveLocked(tenantId, { branchId, resolution, cases }, actor, conn) {
  const { cases: current, archiveReady } = await loadCases(tenantId, branchId, conn);
  if (!archiveReady) throw notReady();
  const byKey = new Map(current.map((c) => [keyOf(c), c]));
  const keys = [...new Set(cases.map(keyOf))];
  const found = keys.map((k) => byKey.get(k)).filter(Boolean);
  if (found.some((c) => !c.options.includes(resolution))) {
    throw new ConflictError('Ese caso no se puede archivar así.', { code: 'RESOLUTION_NOT_ALLOWED' });
  }
  let resolved = 0;
  if (found.length) {
    // Repetido (dos personas a la vez): la clave única lo deja una sola vez.
    const [r] = await conn.query(
      `INSERT IGNORE INTO reconciliation_resolutions
         (tenant_id, branch_id, case_type, entity_id, amount, resolution, label, case_at, resolved_by) VALUES ?`,
      [found.map((c) => [tenantId, branchId, c.type, c.id, c.amount, resolution, c.label, c.at, actor.actorId ?? null])]
    );
    resolved = r.affectedRows;
  }
  if (resolved) {
    await writeAudit({
      req: actor.req, tenantId, branchId, entityType: 'reconciliation', entityId: branchId, action: 'archive',
      after: { resolution, resolved, skipped: keys.length - resolved, cases: found.map(keyOf) },
    }, conn);
  }
  return { resolved, skipped: keys.length - resolved };
}

async function listResolved(tenantId, branchId, { limit = 50, offset = 0 } = {}) {
  try {
    const [data] = await pool.query(
      `SELECT rr.id, rr.case_type AS type, rr.amount, rr.resolution, rr.label, rr.case_at, rr.resolved_at, rf.reason AS detail,
              COALESCE(NULLIF(u.display_name, ''), SUBSTRING_INDEX(u.email, '@', 1)) AS resolved_by_name
         FROM reconciliation_resolutions rr LEFT JOIN app_users u ON u.id = rr.resolved_by
              LEFT JOIN refunds rf ON rr.case_type = 'RETURNED' AND rf.id = rr.entity_id AND rf.tenant_id = rr.tenant_id
        WHERE rr.tenant_id = :tenantId AND rr.branch_id = :branchId
        ORDER BY rr.id DESC LIMIT :limit OFFSET :offset`,
      { tenantId, branchId, limit, offset }
    );
    const [[{ total }]] = await pool.query(
      'SELECT COUNT(*) AS total FROM reconciliation_resolutions WHERE tenant_id = :tenantId AND branch_id = :branchId',
      { tenantId, branchId }
    );
    return { data, total };
  } catch (e) {
    if (noTable(e)) return { data: [], total: 0 };
    throw e;
  }
}

// Archivado por error: vuelve a la lista. Queda en auditoría.
function reopenCase(tenantId, id, actor) {
  return withReconLock(tenantId, (conn) => reopenLocked(tenantId, id, actor, conn));
}
async function reopenLocked(tenantId, id, actor, conn) {
  let row;
  let deleted = 0;
  try {
    [[row]] = await conn.query('SELECT * FROM reconciliation_resolutions WHERE tenant_id = :tenantId AND id = :id', { tenantId, id });
    if (row && row.case_type !== 'RETURNED') {
      const [r] = await conn.query('DELETE FROM reconciliation_resolutions WHERE tenant_id = :tenantId AND id = :id', { tenantId, id });
      deleted = r.affectedRows;
    }
  } catch (e) {
    throw noTable(e) ? notReady() : e;
  }
  if (row?.case_type === 'RETURNED') {
    throw new ConflictError('Esa devolución ya quedó anotada en los pagos y en la caja: no se puede deshacer desde acá.', { code: 'RETURN_FINAL' });
  }
  if (!deleted) throw new NotFoundError('Ese caso ya no está archivado.');
  await writeAudit({
    req: actor.req, tenantId, branchId: row.branch_id, entityType: 'reconciliation', entityId: row.branch_id, action: 'reopen',
    before: {
      type: row.case_type, entityId: row.entity_id, amount: row.amount, resolution: row.resolution,
      resolvedBy: row.resolved_by, resolvedAt: row.resolved_at,
    },
  }, conn);
  return { ok: true };
}

module.exports = { listCases, resolveCases, returnCase, listResolved, reopenCase, countCases, _resetCountCache, MAX_PER_TYPE };
