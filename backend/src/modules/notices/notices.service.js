const pool = require('../../db');
const { ForbiddenError } = require('../../errors');
const { logger } = require('../../logger');
const branchesRepo = require('../platform/branches.repository');
const waiterCalls = require('../tables/waiterCalls');
const billRequests = require('../tables/billRequests');
const recon = require('../payments/reconciliation.service');
const { isKnock, isFullKnock } = require('../tables/tables.service');
const { todaySinceUtc } = require('../orders/today');

// Cuánto TRABAJO SIN HACER hay en una sucursal, para los números del menú
// (5.61, paso 2). No cuenta avisos que sonaron: baja solo cuando alguien lo
// resuelve, desde cualquier celular. Cada número usa el mismo criterio que la
// pantalla a la que lleva; si cambia una consulta, cambiar la otra:
//   salon   → mesas que llaman, piden la cuenta o esperan confirmación (1 por mesa)
//   deliver → kitchen.repository.listToDeliver
//   kitchen → tickets QUEUED de listBoard
//   caja    → mesas que piden la cuenta y siguen sin pagar + casos de Conciliación
//   orders  → tarjetas en rojo de «📋 Pedidos» (orders-today.ts)
// Minutos para marcar rojo: los de cada pantalla (Salón no tenía: 3).
const LATE = { salon: 3, deliver: 7, kitchen: 20, orderReady: 7, orderCooking: 20 };

const age = (iso) => (Date.now() - new Date(iso).getTime()) / 60000;

// Una sola consulta: producción tiene pocas conexiones.
async function readCounts(tenantId, branchId, sinceUtc) {
  const [[row]] = await pool.query(
    `SELECT
       (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', s.id, 'status', s.status,
                 'held', (SELECT MAX(TIMESTAMPDIFF(MINUTE, oh.held_at, CURRENT_TIMESTAMP)) FROM orders oh
                           WHERE oh.tenant_id = s.tenant_id AND oh.session_id = s.id
                             AND oh.status IN ('DRAFT','REJECTED_STOCK') AND oh.held_at IS NOT NULL)))
          FROM table_sessions s
         WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId
           AND s.status IN ('OPEN','ORDERING','SERVING','BILL_REQUESTED','PARTIALLY_PAID','PAID')) AS tables_json,
       k.queued, k.queued_min, d.ready, d.ready_min, o.delayed_count, o.delayed_queued, o.delayed_cooking
     FROM (SELECT COUNT(*) AS queued, MAX(TIMESTAMPDIFF(MINUTE, t.created_at, CURRENT_TIMESTAMP)) AS queued_min
             FROM kitchen_tickets t
            WHERE t.tenant_id = :tenantId AND t.branch_id = :branchId AND t.status = 'QUEUED') k
     CROSS JOIN (
           SELECT COUNT(*) AS ready, MAX(TIMESTAMPDIFF(MINUTE, COALESCE(t.ready_at, t.created_at), CURRENT_TIMESTAMP)) AS ready_min
             FROM kitchen_tickets t
             JOIN orders o ON o.id = t.order_id AND o.tenant_id = t.tenant_id
             LEFT JOIN table_sessions ts ON ts.id = o.session_id AND ts.tenant_id = o.tenant_id
            WHERE t.tenant_id = :tenantId AND t.branch_id = :branchId AND t.status = 'READY' AND o.status <> 'CANCELLED'
              AND (o.session_id IS NULL OR ts.status NOT IN ('CLOSED','ABANDONED','FORCE_CLOSED'))
              AND COALESCE(t.ready_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL 12 HOUR) d
     CROSS JOIN (
           -- de los demorados en cocina: con algo sin empezar (ya está en «Cocina») o todo empezado
           SELECT COUNT(*) AS delayed_count, COALESCE(SUM(g.r IS NULL AND g.q), 0) AS delayed_queued,
                  COALESCE(SUM(g.r IS NULL AND NOT g.q), 0) AS delayed_cooking FROM (
             SELECT MAX(IF(status = 'READY', TIMESTAMPDIFF(MINUTE, COALESCE(ready_at, ordered_at), CURRENT_TIMESTAMP), NULL)) AS r,
                    MAX(IF(status <> 'READY', TIMESTAMPDIFF(MINUTE, COALESCE(ordered_at, created_at), CURRENT_TIMESTAMP), NULL)) AS c,
                    MAX(EXISTS (SELECT 1 FROM kitchen_tickets kt WHERE kt.order_id = orders.id AND kt.status = 'QUEUED')) AS q
               FROM orders
              WHERE tenant_id = :tenantId AND branch_id = :branchId AND created_at >= :sinceUtc
                AND status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED','DELIVERED','COMPLETED')
              GROUP BY COALESCE(CONCAT('s', session_id), CONCAT('o', id))) g
            WHERE IF(g.r IS NOT NULL, g.r >= :lateReady, g.c >= :lateCooking)) o`,
    { tenantId, branchId, sinceUtc, lateReady: LATE.orderReady, lateCooking: LATE.orderCooking }
  );
  const j = typeof row.tables_json === 'string' ? JSON.parse(row.tables_json) : row.tables_json;
  return { ...row, tables: Array.isArray(j) ? j : [] };
}

// Todos los celulares preguntan después del mismo aviso: por sucursal hay UNA
// lectura a la vez, y los que llegan mientras tanto comparten la SIGUIENTE
// (nunca la que ya empezó, que podría no tener el cambio).
const reading = new Map(); // `${tenantId}:${branchId}` -> { now, next }
function sharedCounts(tenantId, branchId, sinceUtc) {
  const k = `${tenantId}:${branchId}`;
  const cur = reading.get(k);
  if (cur) {
    cur.next ??= cur.now.catch(() => {}).then(() => start());
    return cur.next;
  }
  return start();
  function start() {
    const slot = { now: readCounts(tenantId, branchId, sinceUtc), next: null };
    reading.set(k, slot);
    const done = () => { if (reading.get(k) === slot && !slot.next) reading.delete(k); };
    slot.now.then(done, done);
    return slot.now;
  }
}

// Qué puede ver esta persona y de qué sucursal. `branch` null: empresa sin sucursales.
async function scopeOf(tenantId, askedBranchId, appUser) {
  const can = (p) => appUser.isSuperadmin || appUser.permissions.has(p);
  const see = {
    salon: can('tables:view'), kitchen: can('kitchen:view'), caja: can('payments:view'), orders: can('orders:view'),
    deliver: ['tables:view', 'kitchen:view', 'orders:view'].some(can),
  };
  if (!Object.values(see).some(Boolean)) throw new ForbiddenError('Tu usuario no tiene pantallas con pendientes.');

  // La misma regla que la página (core/branch-default.ts): la elegida si
  // existe, la del usuario, la primera de la lista.
  const branches = await branchesRepo.list(tenantId);
  const find = (id) => branches.find((b) => Number(b.id) === Number(id));
  const branch = find(askedBranchId) ?? find(appUser.defaultBranchId) ?? branches[0];
  return { see, branch: branch ?? null };
}

async function summary(tenantId, askedBranchId, appUser) {
  const { see, branch } = await scopeOf(tenantId, askedBranchId, appUser);
  if (!branch) return { branchId: null, salon: null, deliver: null, kitchen: null, caja: null, orders: null, total: 0, late: false };

  const r = await sharedCounts(tenantId, branch.id, todaySinceUtc(branch.timezone));
  let salon = 0; let salonLate = false;
  let bills = 0; let billsLate = false; let billsNotInSalon = 0;
  for (const t of r.tables) {
    const call = waiterCalls.view(waiterCalls.get(tenantId, t.id));
    const bill = t.status === 'PAID' ? null : billRequests.view(billRequests.get(tenantId, t.id));
    const waits = [];
    if (call) waits.push(age(call.at));
    if (bill && !bill.ackAt) waits.push(age(bill.at));
    if (t.held != null) waits.push(Number(t.held));
    if (waits.length) { salon += 1; if (Math.max(...waits) >= LATE.salon) salonLate = true; }
    if (bill) {
      bills += 1;
      if (age(bill.at) >= LATE.salon) billsLate = true;
      if (!waits.length) billsNotInSalon += 1;
    }
  }
  // Si Conciliación falla, se pierde sólo el número de Caja.
  let cases = 0;
  if (see.caja) {
    try { cases = await recon.countCases(tenantId, branch.id); } catch (e) {
      logger.warn('notices_cases_failed', { tenantId, branchId: branch.id, error: e?.message });
      see.caja = false;
    }
  }

  const out = {
    branchId: Number(branch.id),
    salon: see.salon ? { count: salon, late: salonLate } : null,
    deliver: see.deliver ? { count: Number(r.ready), late: Number(r.ready_min ?? 0) >= LATE.deliver } : null,
    kitchen: see.kitchen ? { count: Number(r.queued), late: Number(r.queued_min ?? 0) >= LATE.kitchen } : null,
    caja: see.caja ? { count: bills + cases, bills, cases, late: billsLate } : null,
    orders: see.orders ? { count: Number(r.delayed_count), late: Number(r.delayed_count) > 0 } : null,
  };
  // El total del ☰ no repite: una cuenta pedida que ya suma en Salón no suma otra
  // vez en Caja, y de lo demorado de Pedidos suma sólo lo que no está en Cocina
  // (sin empezar) ni en Para entregar (listo).
  const delayedExtra = Number(r.delayed_cooking) + (see.kitchen ? 0 : Number(r.delayed_queued));
  out.total = (out.salon?.count ?? 0) + (out.deliver?.count ?? 0) + (out.kitchen?.count ?? 0)
    + (see.caja ? cases + (see.salon ? billsNotInSalon : bills) : 0) + (see.orders ? delayedExtra : 0);
  out.late = [out.salon, out.deliver, out.kitchen, out.caja, out.orders].some((x) => !!x?.late);
  return out;
}

// Campanita (5.61, paso 3): lo mismo que cuentan los números, un renglón por mesa
// o pedido de mostrador. Se pide sólo con el panel abierto. Lo sin empezar de
// Cocina y los casos de Conciliación van en un renglón cada uno, que arma la
// página con `summary` (con 70 pedidos taparían lo urgente).
// things[].kind: call | knock | full | held | bill | ready | delayed; min = minutos.
async function list(tenantId, askedBranchId, appUser) {
  const { see, branch } = await scopeOf(tenantId, askedBranchId, appUser);
  if (!branch) return { branchId: null, data: [] };
  const p = { tenantId, branchId: branch.id, sinceUtc: todaySinceUtc(branch.timezone) };
  const [tables] = await pool.query(
    `SELECT s.id, s.status, t.code, s.waiter_user_id,
            COALESCE(NULLIF(u.display_name, ''), SUBSTRING_INDEX(u.email, '@', 1)) AS waiter_name,
            (SELECT MAX(TIMESTAMPDIFF(MINUTE, oh.held_at, CURRENT_TIMESTAMP)) FROM orders oh
              WHERE oh.tenant_id = s.tenant_id AND oh.session_id = s.id
                AND oh.status IN ('DRAFT','REJECTED_STOCK') AND oh.held_at IS NOT NULL) AS held_min,
            r.n AS ready_n, r.min AS ready_min, c.min AS cooking_min
       FROM table_sessions s JOIN tables t ON t.id = s.table_id
       LEFT JOIN app_users u ON u.id = s.waiter_user_id AND u.tenant_id = s.tenant_id
       LEFT JOIN (SELECT o.session_id, COUNT(*) AS n, MAX(TIMESTAMPDIFF(MINUTE, COALESCE(k.ready_at, k.created_at), CURRENT_TIMESTAMP)) AS min
                    FROM kitchen_tickets k JOIN orders o ON o.id = k.order_id AND o.tenant_id = k.tenant_id
                   WHERE k.tenant_id = :tenantId AND k.branch_id = :branchId AND k.status = 'READY' AND o.status <> 'CANCELLED'
                     AND o.session_id IS NOT NULL AND COALESCE(k.ready_at, k.created_at) > CURRENT_TIMESTAMP - INTERVAL 12 HOUR
                   GROUP BY o.session_id) r ON r.session_id = s.id
       LEFT JOIN (SELECT session_id, MAX(TIMESTAMPDIFF(MINUTE, COALESCE(ordered_at, created_at), CURRENT_TIMESTAMP)) AS min
                    FROM orders
                   WHERE tenant_id = :tenantId AND branch_id = :branchId AND created_at >= :sinceUtc AND session_id IS NOT NULL
                     AND status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED','READY','DELIVERED','COMPLETED')
                   GROUP BY session_id) c ON c.session_id = s.id
      WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId
        AND s.status IN ('OPEN','ORDERING','SERVING','BILL_REQUESTED','PARTIALLY_PAID','PAID')`, p);
  const [counter] = await pool.query(
    `SELECT o.id, o.public_id,
            SUM(k.status = 'READY' AND COALESCE(k.ready_at, k.created_at) > CURRENT_TIMESTAMP - INTERVAL 12 HOUR) AS ready_n,
            MAX(IF(k.status = 'READY', TIMESTAMPDIFF(MINUTE, COALESCE(k.ready_at, k.created_at), CURRENT_TIMESTAMP), NULL)) AS ready_min,
            IF(o.status <> 'READY' AND o.created_at >= :sinceUtc, TIMESTAMPDIFF(MINUTE, COALESCE(o.ordered_at, o.created_at), CURRENT_TIMESTAMP), NULL) AS cooking_min
       FROM orders o JOIN kitchen_tickets k ON k.order_id = o.id AND k.tenant_id = o.tenant_id
      WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.session_id IS NULL
        AND o.status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED','DELIVERED','COMPLETED')
      GROUP BY o.id
     HAVING ready_n > 0 OR cooking_min >= ${LATE.orderCooking}`, p);

  const row = (base, things) => ({
    ...base, things, minutes: Math.floor(Math.max(...things.map((x) => x.min))), late: things.some((x) => x.late),
  });
  const work = (r) => {
    const out = [];
    if (see.deliver && Number(r.ready_n) > 0) out.push({ kind: 'ready', n: Number(r.ready_n), min: Number(r.ready_min), late: Number(r.ready_min) >= LATE.deliver });
    // Como «📋 Pedidos»: si hay algo listo, la demora que vale es la de llevarlo.
    if (see.orders && !Number(r.ready_n) && r.cooking_min != null && Number(r.cooking_min) >= LATE.orderCooking) {
      out.push({ kind: 'delayed', n: 1, min: Number(r.cooking_min), late: true });
    }
    return out;
  };
  const data = [];
  for (const t of tables) {
    const things = [];
    const add = (kind, min, by = null) => things.push({ kind, n: 1, min: Math.max(0, Math.floor(min)), late: min >= LATE.salon, by });
    const rawCall = waiterCalls.get(tenantId, t.id);
    const bill = t.status === 'PAID' ? null : billRequests.view(billRequests.get(tenantId, t.id));
    if (see.salon && rawCall) {
      const kind = isKnock(rawCall) ? 'knock' : isFullKnock(rawCall) ? 'full' : 'call';
      add(kind, age(rawCall.at), kind === 'call' ? rawCall.by : null);
    }
    if (see.salon && t.held_min != null) add('held', Number(t.held_min));
    // Atendida («Ya voy»): para Salón está resuelta; para Caja sigue faltando cobrarla.
    if (bill && ((see.salon && !bill.ackAt) || see.caja)) add('bill', age(bill.at), bill.by);
    things.push(...work(t));
    if (things.length) data.push(row({ key: `s${t.id}`, sessionId: Number(t.id), tableCode: t.code, waiterUserId: t.waiter_user_id, waiterName: t.waiter_name }, things));
  }
  for (const o of counter) {
    const things = work(o);
    if (things.length) data.push(row({ key: `o${o.id}`, sessionId: null, code: o.public_id.slice(-5), waiterUserId: null, waiterName: null }, things));
  }
  // Primero lo demorado, después lo de las mesas propias, después lo que más espera.
  const mine = (x) => Number(x.waiterUserId != null && Number(x.waiterUserId) === Number(appUser.id));
  data.sort((a, b) => Number(b.late) - Number(a.late) || mine(b) - mine(a) || b.minutes - a.minutes);
  return { branchId: Number(branch.id), data };
}

module.exports = { summary, list, LATE };
