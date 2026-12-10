const pool = require('../../db');

// created_at es TIMESTAMP: MySQL lo devuelve y lo compara en la zona de la
// SESIÓN. Para no depender de que el servidor esté en UTC, los bordes UTC se
// pasan a la zona de la sesión sumando SZ (minutos que la sesión está
// adelantada respecto de UTC), y para la hora local se suma :off - SZ.
const SZ = 'TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())';

// Repo analítica: todo lee de tablas de otros módulos (orders, order_items,
// refunds/payments) — este módulo no escribe en ellas, sólo en su propio
// rollup. tenantId primero; todo WHERE lo lleva. `range` lo arma el
// service (localRange): {from, to} son días LOCALES de la sucursal
// ('YYYY-MM-DD', `to` inclusive), {fromUtc, toUtc} sus bordes en UTC
// (toUtc exclusivo) y `off` los minutos a sumar a una hora UTC para
// obtener la local — así un pedido de las 22 h argentinas cuenta para ese
// día y no para el siguiente.
// Venta = pedido pagado y NO cancelado: un pedido cobrado y después
// cancelado no es venta (queda para revisar en Conciliación, falla 7).

async function salesSummary(tenantId, branchId, range, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT COUNT(*) AS orders_count, COALESCE(SUM(subtotal),0) AS gross, COALESCE(SUM(discount_total),0) AS discounts,
            COALESCE(SUM(total),0) AS net, COALESCE(SUM(tip_total),0) AS tips,
            COUNT(DISTINCT customer_id) AS customers,
            AVG(CASE WHEN accepted_at IS NOT NULL AND ready_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, accepted_at, ready_at) END) AS avg_prep_minutes
       FROM orders
      WHERE tenant_id = :tenantId AND branch_id = :branchId AND payment_status = 'PAID' AND status <> 'CANCELLED'
        AND created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)`,
    { tenantId, branchId, ...range }
  );
  return row;
}

async function refundsTotal(tenantId, branchId, range, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT COALESCE(SUM(r.amount),0) AS refunds
       FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND r.status = 'APPROVED'
        AND r.created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND r.created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)`,
    { tenantId, branchId, ...range }
  );
  return row.refunds;
}

// Cuántos clientes identificados compraron más de una vez en el período —
// base de "repeat rate". Devuelve {distinctCustomers, repeatCustomers}.
async function repeatCustomers(tenantId, branchId, range, conn = pool) {
  const [rows] = await conn.query(
    `SELECT customer_id, COUNT(*) AS n
       FROM orders
      WHERE tenant_id = :tenantId AND branch_id = :branchId AND payment_status = 'PAID' AND status <> 'CANCELLED' AND customer_id IS NOT NULL
        AND created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)
      GROUP BY customer_id`,
    { tenantId, branchId, ...range }
  );
  return { distinctCustomers: rows.length, repeatCustomers: rows.filter((r) => r.n > 1).length };
}

async function topProducts(tenantId, branchId, range, { limit = 10 } = {}, conn = pool) {
  const [rows] = await conn.query(
    `SELECT oi.product_id, ANY_VALUE(oi.name_snapshot) AS name, SUM(oi.qty) AS qty, SUM(oi.line_total) AS gross
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.payment_status = 'PAID' AND o.status <> 'CANCELLED'
        AND o.created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND o.created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)
      GROUP BY oi.product_id
      ORDER BY gross DESC LIMIT :limit`,
    { tenantId, branchId, ...range, limit: Number(limit) }
  );
  return rows;
}

async function dailySeries(tenantId, branchId, range, conn = pool) {
  const [rows] = await conn.query(
    `SELECT DATE(DATE_ADD(created_at, INTERVAL (:off - ${SZ}) MINUTE)) AS date, COUNT(*) AS orders_count, COALESCE(SUM(subtotal),0) AS gross,
            COALESCE(SUM(discount_total),0) AS discounts, COALESCE(SUM(total),0) AS net, COALESCE(SUM(tip_total),0) AS tips
       FROM orders
      WHERE tenant_id = :tenantId AND branch_id = :branchId AND payment_status = 'PAID' AND status <> 'CANCELLED'
        AND created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)
      GROUP BY date ORDER BY date`,
    { tenantId, branchId, ...range }
  );
  return rows;
}

async function dailyProductSeries(tenantId, branchId, range, conn = pool) {
  const [rows] = await conn.query(
    `SELECT DATE(DATE_ADD(o.created_at, INTERVAL (:off - ${SZ}) MINUTE)) AS date, oi.product_id, SUM(oi.qty) AS qty, SUM(oi.line_total) AS gross
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.payment_status = 'PAID' AND o.status <> 'CANCELLED'
        AND o.created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND o.created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)
      GROUP BY date, oi.product_id`,
    { tenantId, branchId, ...range }
  );
  return rows;
}

async function dailyRefunds(tenantId, branchId, range, conn = pool) {
  const [rows] = await conn.query(
    `SELECT DATE(DATE_ADD(r.created_at, INTERVAL (:off - ${SZ}) MINUTE)) AS date, COALESCE(SUM(r.amount),0) AS refunds
       FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND r.status = 'APPROVED'
        AND r.created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND r.created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)
      GROUP BY date`,
    { tenantId, branchId, ...range }
  );
  return rows;
}

// -------- reporte agrupado (GET /report): sólo lectura, una consulta.
// Misma definición de venta y mismo corte de días que el resumen, así la
// suma de las filas por pedido (mozo/mesa/horario/día) da igual que el
// neto del resumen. Por producto/categoría se suma el importe de las
// líneas (bruto): el descuento es del pedido entero y no se reparte.
const SALE = `o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.payment_status = 'PAID' AND o.status <> 'CANCELLED'
        AND o.created_at >= DATE_ADD(:fromUtc, INTERVAL ${SZ} MINUTE) AND o.created_at < DATE_ADD(:toUtc, INTERVAL ${SZ} MINUTE)`;
const LOCAL = `DATE_ADD(o.created_at, INTERVAL (:off - ${SZ}) MINUTE)`;
const USER_NAME = "COALESCE(NULLIF(u.display_name,''), SUBSTRING_INDEX(u.email,'@',1))";
// Pedidos sin mesa: según el canal.
const CHANNEL = "CASE o.channel WHEN 'TAKEAWAY' THEN 'Para llevar' WHEN 'DELIVERY' THEN 'Delivery' ELSE 'Mostrador' END";

const ORDER_LEVEL = {
  waiter: {
    joins: `LEFT JOIN table_sessions ts ON ts.id = o.session_id AND ts.tenant_id = o.tenant_id
            LEFT JOIN app_users u ON u.id = ts.waiter_user_id`,
    key: `CASE WHEN o.session_id IS NULL THEN CONCAT('ch-', o.channel) WHEN ts.waiter_user_id IS NULL THEN 'none'
               WHEN u.tenant_id = o.tenant_id THEN CONCAT('u', ts.waiter_user_id) ELSE 'other' END`,
    // Sólo se muestra el nombre de un usuario de la MISMA empresa (un mozo
    // asignado de otra empresa, o el soporte, sale como "Otro usuario").
    label: `CASE WHEN o.session_id IS NULL THEN ${CHANNEL} WHEN ts.waiter_user_id IS NULL THEN 'Sin mozo'
                 WHEN u.tenant_id = o.tenant_id THEN ${USER_NAME} ELSE 'Otro usuario' END`,
    order: 'net DESC',
  },
  table: {
    joins: `LEFT JOIN table_sessions ts ON ts.id = o.session_id AND ts.tenant_id = o.tenant_id
            LEFT JOIN tables t ON t.id = ts.table_id AND t.tenant_id = o.tenant_id`,
    key: "CASE WHEN o.session_id IS NULL THEN CONCAT('ch-', o.channel) ELSE CONCAT('t', COALESCE(ts.table_id, 0)) END",
    label: `CASE WHEN o.session_id IS NULL THEN ${CHANNEL} WHEN t.id IS NULL THEN 'Mesa borrada' ELSE COALESCE(NULLIF(t.name,''), CONCAT('Mesa ', t.code)) END`,
    order: 'net DESC',
  },
  hour: { joins: '', key: `HOUR(${LOCAL})`, label: `HOUR(${LOCAL})`, order: 'x.k' },
  weekday: { joins: '', key: `WEEKDAY(${LOCAL})`, label: `WEEKDAY(${LOCAL})`, order: 'x.k' },
  day: { joins: '', key: `DATE(${LOCAL})`, label: `DATE(${LOCAL})`, order: 'x.k' },
};

const LINE_LEVEL = {
  product: { joins: '', key: 'oi.product_id', label: 'oi.name_snapshot' },
  category: {
    joins: `LEFT JOIN products p ON p.id = oi.product_id AND p.tenant_id = o.tenant_id
            LEFT JOIN menu_categories c ON c.id = COALESCE(oi.category_id, p.category_id) AND c.tenant_id = o.tenant_id`,
    key: "COALESCE(c.id, 0)",
    label: "COALESCE(c.name, 'Sin categoría')",
  },
};

async function groupedReport(tenantId, branchId, range, by, conn = pool) {
  if (!Object.hasOwn(ORDER_LEVEL, by) && !Object.hasOwn(LINE_LEVEL, by)) throw new Error(`groupedReport: agrupación desconocida ${by}`);
  const params = { tenantId, branchId, ...range };
  if (ORDER_LEVEL[by]) {
    const g = ORDER_LEVEL[by];
    const [rows] = await conn.query(
      `SELECT x.k AS k, ANY_VALUE(x.label) AS label, COUNT(*) AS orders_count,
              COALESCE(SUM(x.subtotal),0) AS gross, COALESCE(SUM(x.discount_total),0) AS discounts, COALESCE(SUM(x.total),0) AS net
         FROM (SELECT ${g.key} AS k, ${g.label} AS label, o.subtotal, o.discount_total, o.total
                 FROM orders o ${g.joins}
                WHERE ${SALE}) x
        GROUP BY x.k ORDER BY ${g.order}`,
      params
    );
    return rows;
  }
  const g = LINE_LEVEL[by];
  const [rows] = await conn.query(
    `SELECT x.k AS k, ANY_VALUE(x.label) AS label, COUNT(DISTINCT x.order_id) AS orders_count,
            COALESCE(SUM(x.qty),0) AS qty, COALESCE(SUM(x.line_total),0) AS gross
       FROM (SELECT ${g.key} AS k, ${g.label} AS label, o.id AS order_id, oi.qty, oi.line_total
               FROM orders o JOIN order_items oi ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id ${g.joins}
              WHERE ${SALE}) x
      GROUP BY x.k ORDER BY gross DESC`,
    params
  );
  return rows;
}

// -------- rollup (persistido; ver nota en la migración)
// Recalcular borra primero el rango: así no quedan filas viejas (p. ej. de
// cuando los días se cortaban en UTC) de días o productos sin ventas.
async function clearRollupRange(tenantId, branchId, { from, to }, conn) {
  const params = { tenantId, branchId, from, to };
  await conn.query('DELETE FROM daily_sales_rollup WHERE tenant_id = :tenantId AND branch_id = :branchId AND date BETWEEN :from AND :to', params);
  await conn.query('DELETE FROM product_sales_rollup WHERE tenant_id = :tenantId AND branch_id = :branchId AND date BETWEEN :from AND :to', params);
}
async function upsertDailyRollup(tenantId, branchId, row, conn) {
  await conn.query(
    `INSERT INTO daily_sales_rollup (tenant_id, branch_id, date, orders_count, gross, discounts, net, tips, refunds, avg_ticket)
     VALUES (:tenantId, :branchId, :date, :ordersCount, :gross, :discounts, :net, :tips, :refunds, :avgTicket)
     ON DUPLICATE KEY UPDATE orders_count = VALUES(orders_count), gross = VALUES(gross), discounts = VALUES(discounts),
       net = VALUES(net), tips = VALUES(tips), refunds = VALUES(refunds), avg_ticket = VALUES(avg_ticket)`,
    { tenantId, branchId, ...row }
  );
}
async function upsertProductRollup(tenantId, branchId, row, conn) {
  await conn.query(
    `INSERT INTO product_sales_rollup (tenant_id, branch_id, date, product_id, qty, gross)
     VALUES (:tenantId, :branchId, :date, :productId, :qty, :gross)
     ON DUPLICATE KEY UPDATE qty = VALUES(qty), gross = VALUES(gross)`,
    { tenantId, branchId, ...row }
  );
}
async function listDailyRollup(tenantId, branchId, range, conn = pool) {
  const [rows] = await conn.query(
    `SELECT date, orders_count, gross, discounts, net, tips, refunds, avg_ticket, computed_at
       FROM daily_sales_rollup WHERE tenant_id = :tenantId AND branch_id = :branchId AND date BETWEEN :from AND :to
      ORDER BY date`,
    { tenantId, branchId, ...range }
  );
  return rows;
}

module.exports = {
  salesSummary, refundsTotal, repeatCustomers, topProducts, dailySeries, dailyProductSeries, dailyRefunds,
  upsertDailyRollup, upsertProductRollup, listDailyRollup, groupedReport, clearRollupRange,
};
