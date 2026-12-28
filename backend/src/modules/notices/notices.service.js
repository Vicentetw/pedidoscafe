const pool = require('../../db');
const { ForbiddenError } = require('../../errors');
const { logger } = require('../../logger');
const branchesRepo = require('../platform/branches.repository');
const waiterCalls = require('../tables/waiterCalls');
const billRequests = require('../tables/billRequests');
const recon = require('../payments/reconciliation.service');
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

async function summary(tenantId, askedBranchId, appUser) {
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

module.exports = { summary, LATE };
