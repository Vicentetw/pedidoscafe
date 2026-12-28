const pool = require('../../db');
const { ConflictError, NotFoundError } = require('../../errors');
const { writeAudit } = require('../../audit/audit');

// Conciliación como lista de tareas (KNOWN_ISSUES 5.58, etapa 1). Lee los
// mismos casos que `getReconciliation` y permite ARCHIVARLOS con quién y
// cuándo. No mueve plata: no toca pagos, devoluciones, cajas ni pedidos.
//
// entity_id: EXCESS → refunds.id · UNPAID_ORDER y CANCELLED → orders.id ·
// FORCED y OVERPAID → table_sessions.id.
const MAX_PER_TYPE = 200;
const HELD = 'Monto distinto en Mercado Pago'; // = MP_HELD_MARK de payments.service

// Lo ya archivado no se trae. Clave: tipo + id + monto (si el monto cambia, vuelve).
const pending = (type, id, amount, hasTable) => (!hasTable ? '' : `AND NOT EXISTS (
  SELECT 1 FROM reconciliation_resolutions rr
   WHERE rr.tenant_id = :tenantId AND rr.case_type = '${type}' AND rr.entity_id = ${id} AND rr.amount = ${amount})`);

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
           s.status AS session_status, (p.status = 'CANCELLED' AND COALESCE(p.status_detail, '') LIKE '${HELD}%') AS held
      FROM refunds r JOIN payments p ON p.id = r.payment_id
      LEFT JOIN table_sessions s ON s.id = p.session_id AND s.tenant_id = p.tenant_id
      LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
      LEFT JOIN orders o ON o.id = p.order_id AND o.tenant_id = p.tenant_id
     WHERE p.tenant_id = :tenantId AND p.branch_id = :branchId AND r.status = 'PENDING'
       ${pending('EXCESS', 'r.id', 'r.amount', has)}
     ORDER BY r.id DESC LIMIT :max`,
  // Si la mesa quedó cobrada de más, es la misma plata: se muestra una vez (OVERPAID).
  CANCELLED: `SELECT o.id, o.total AS amount, o.cancelled_at AS at, o.cancel_reason AS reason, t.code AS table_code, o.public_id AS order_public_id,
           o.payment_status = 'PARTIALLY_PAID' AS partial
      FROM orders o
      LEFT JOIN table_sessions s ON s.id = o.session_id AND s.tenant_id = o.tenant_id
      LEFT JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
     WHERE o.tenant_id = :tenantId AND o.branch_id = :branchId AND o.status = 'CANCELLED'
       AND o.payment_status IN ('PAID','PARTIALLY_PAID')
       AND (s.id IS NULL OR s.paid_amount <= s.total_amount)
       ${pending('CANCELLED', 'o.id', 'o.total', has)}
     ORDER BY o.id DESC LIMIT :max`,
  OVERPAID: `SELECT s.id, s.paid_amount - s.total_amount AS amount, COALESCE(s.closed_at, s.opened_at) AS at,
           (SELECT o.cancel_reason FROM orders o WHERE o.tenant_id = s.tenant_id AND o.session_id = s.id
              AND o.status = 'CANCELLED' AND o.payment_status IN ('PAID','PARTIALLY_PAID') ORDER BY o.id DESC LIMIT 1) AS reason,
           t.code AS table_code, NULL AS order_public_id, s.status AS session_status
      FROM table_sessions s JOIN tables t ON t.id = s.table_id AND t.tenant_id = s.tenant_id
     WHERE s.tenant_id = :tenantId AND s.branch_id = :branchId AND s.paid_amount > s.total_amount
       ${pending('OVERPAID', 's.id', '(s.paid_amount - s.total_amount)', has)}
     ORDER BY s.id DESC LIMIT :max`,
});

const CLOSED = new Set(['CLOSED', 'FORCE_CLOSED', 'ABANDONED']);
const isOpen = (c) => !!c.session_status && !CLOSED.has(c.session_status);
// Cómo se puede archivar cada caso. Vacío = sale solo al hacer lo que falta.
function archiveOptions(type, c) {
  if (type === 'UNPAID_ORDER' || type === 'FORCED') return ['LOSS', 'TEST'];
  if (type === 'CANCELLED') return ['EXCHANGED', 'TEST'];
  if (type === 'OVERPAID') return isOpen(c) ? [] : ['EXCHANGED', 'NOT_CLAIMED', 'TEST'];
  if (type === 'EXCESS') return Number(c.held) || isOpen(c) ? ['TEST'] : ['NOT_CLAIMED', 'TEST'];
  return [];
}
function labelOf(c) {
  if (c.table_code) return `Mesa ${c.table_code}`.slice(0, 60);
  return c.order_public_id ? `Pedido #${c.order_public_id.slice(-5)}` : 'Sin mesa';
}

async function readCases(tenantId, branchId, has) {
  const cases = [];
  let truncated = false;
  // De a una: el servidor tiene pocas conexiones y esto no apura.
  for (const [type, sql] of Object.entries(queries(has))) {
    const [rows] = await pool.query(sql, { tenantId, branchId, max: MAX_PER_TYPE + 1 });
    if (rows.length > MAX_PER_TYPE) { truncated = true; rows.pop(); }
    for (const c of rows) {
      cases.push({
        type, id: c.id, amount: c.amount, at: c.at, label: labelOf(c), reason: c.reason ?? null,
        held: !!Number(c.held ?? 0), partial: !!Number(c.partial ?? 0), tableOpen: isOpen(c), canCheck: type === 'STALE' && c.provider === 'MERCADOPAGO',
        options: archiveOptions(type, c),
      });
    }
  }
  return { cases, truncated };
}
const noTable = (e) => e?.code === 'ER_NO_SUCH_TABLE';
// Sin la migración 0022 la lista se ve igual; lo que no se puede es archivar.
async function loadCases(tenantId, branchId) {
  try {
    return { ...(await readCases(tenantId, branchId, true)), archiveReady: true };
  } catch (e) {
    if (!noTable(e)) throw e;
    return { ...(await readCases(tenantId, branchId, false)), archiveReady: false };
  }
}

async function listCases(tenantId, branchId) {
  const r = await loadCases(tenantId, branchId);
  const stale = await require('../tables/tables.service').listStaleSessions(tenantId, branchId);
  for (const s of stale) {
    r.cases.push({
      type: 'STALE_TABLE', id: s.id, amount: (Number(s.total_amount) - Number(s.paid_amount)).toFixed(2),
      at: s.opened_at ?? null, label: `Mesa ${s.table_code}`, reason: null, held: false, partial: false, tableOpen: true, canCheck: false, options: [],
    });
  }
  r.cases.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  return r;
}

const notReady = () => new ConflictError('Todavía no se puede archivar: falta actualizar la base de datos.', { code: 'MIGRATION_PENDING' });
const keyOf = (c) => `${c.type}:${c.id}:${c.amount}`;

// Archiva los casos elegidos. Se vuelven a leer: si otro ya lo resolvió o
// cambió el monto, ese caso se saltea y se avisa cuántos fueron.
async function resolveCases(tenantId, { branchId, resolution, cases }, actor) {
  const { cases: current, archiveReady } = await loadCases(tenantId, branchId);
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
    const [r] = await pool.query(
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
    });
  }
  return { resolved, skipped: keys.length - resolved };
}

async function listResolved(tenantId, branchId, { limit = 50, offset = 0 } = {}) {
  try {
    const [data] = await pool.query(
      `SELECT rr.id, rr.case_type AS type, rr.amount, rr.resolution, rr.label, rr.case_at, rr.resolved_at,
              COALESCE(NULLIF(u.display_name, ''), SUBSTRING_INDEX(u.email, '@', 1)) AS resolved_by_name
         FROM reconciliation_resolutions rr LEFT JOIN app_users u ON u.id = rr.resolved_by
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
async function reopenCase(tenantId, id, actor) {
  let row;
  let deleted = 0;
  try {
    [[row]] = await pool.query('SELECT * FROM reconciliation_resolutions WHERE tenant_id = :tenantId AND id = :id', { tenantId, id });
    if (row) {
      const [r] = await pool.query('DELETE FROM reconciliation_resolutions WHERE tenant_id = :tenantId AND id = :id', { tenantId, id });
      deleted = r.affectedRows;
    }
  } catch (e) {
    throw noTable(e) ? notReady() : e;
  }
  if (!deleted) throw new NotFoundError('Ese caso ya no está archivado.');
  await writeAudit({
    req: actor.req, tenantId, branchId: row.branch_id, entityType: 'reconciliation', entityId: row.branch_id, action: 'reopen',
    before: {
      type: row.case_type, entityId: row.entity_id, amount: row.amount, resolution: row.resolution,
      resolvedBy: row.resolved_by, resolvedAt: row.resolved_at,
    },
  });
  return { ok: true };
}

module.exports = { listCases, resolveCases, listResolved, reopenCase, MAX_PER_TYPE };
