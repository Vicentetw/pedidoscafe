const crypto = require('crypto');
const { ulid } = require('ulid');
const pool = require('../../db');

// Repo de mesas / QR / sesiones / participantes. tenantId primero; todo
// WHERE lo lleva (salvo la resolución de un qr_token, que ES la que
// descubre el tenant — pero devuelve la fila completa para que el service
// valide el resto server-side).

function newToken() {
  return crypto.randomBytes(32).toString('base64url'); // 43 chars, opaco
}

// -------------------------------------------------------------- mesas
async function listTables(tenantId, branchId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT t.id, t.tenant_id, t.branch_id, t.code, t.name, t.seats, t.zone, t.status, t.current_session_id,
            q.token AS qr_token
       FROM tables t
       LEFT JOIN qr_tokens q ON q.table_id = t.id AND q.status = 'ACTIVE'
      WHERE t.tenant_id = :tenantId ${branchId ? 'AND t.branch_id = :branchId' : ''} AND t.deleted_at IS NULL
      ORDER BY t.zone, t.code`,
    { tenantId, branchId }
  );
  return rows;
}
async function findActiveQrTokenForTable(tenantId, tableId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT token FROM qr_tokens WHERE tenant_id = :tenantId AND table_id = :tableId AND status = 'ACTIVE' LIMIT 1`,
    { tenantId, tableId }
  );
  return row ? row.token : null;
}
async function findTable(tenantId, id, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id, tenant_id, branch_id, code, name, seats, zone, status, current_session_id
       FROM tables WHERE tenant_id = :tenantId AND id = :id AND deleted_at IS NULL`,
    { tenantId, id }
  );
  return row || null;
}
// Toma un lock pesimista sobre la fila de la mesa (SELECT ... FOR UPDATE).
// Serializa los escaneos concurrentes del mismo QR: el 2º espera, y cuando
// entra ya ve la sesión que creó el 1º (ARQUITECTURA_V1 §8/§12). Debe
// correr DENTRO de una transacción.
async function lockTableRow(tenantId, tableId, conn) {
  const [[row]] = await conn.query(
    `SELECT id, branch_id, current_session_id FROM tables
      WHERE tenant_id = :tenantId AND id = :tableId AND deleted_at IS NULL
      FOR UPDATE`,
    { tenantId, tableId }
  );
  return row || null;
}

async function findTableByCode(tenantId, branchId, code, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id FROM tables WHERE tenant_id = :tenantId AND branch_id = :branchId AND code = :code AND deleted_at IS NULL`,
    { tenantId, branchId, code }
  );
  return row || null;
}
async function createTable(tenantId, d, actor, conn = pool) {
  const [r] = await conn.query(
    `INSERT INTO tables (tenant_id, branch_id, code, name, seats, zone, created_by, updated_by)
     VALUES (:tenantId, :branchId, :code, :name, :seats, :zone, :actor, :actor)`,
    { tenantId, branchId: d.branchId, code: d.code, name: d.name ?? null, seats: d.seats ?? 2, zone: d.zone ?? null, actor: actor ?? null }
  );
  return r.insertId;
}
async function updateTable(tenantId, id, patch, actor, conn = pool) {
  const f = ['updated_by = :actor'];
  const p = { tenantId, id, actor: actor ?? null };
  for (const [k, col] of Object.entries({ name: 'name', seats: 'seats', zone: 'zone', status: 'status' })) {
    if (patch[k] !== undefined) { f.push(`${col} = :${k}`); p[k] = patch[k]; }
  }
  await conn.query(`UPDATE tables SET ${f.join(', ')} WHERE tenant_id = :tenantId AND id = :id`, p);
}
async function setTableStatus(tenantId, id, status, sessionId, conn = pool) {
  await conn.query(
    `UPDATE tables SET status = :status, current_session_id = :sessionId WHERE tenant_id = :tenantId AND id = :id`,
    { tenantId, id, status, sessionId: sessionId ?? null }
  );
}
async function softDeleteTable(tenantId, id, conn = pool) {
  await conn.query(`UPDATE tables SET deleted_at = CURRENT_TIMESTAMP WHERE tenant_id = :tenantId AND id = :id AND deleted_at IS NULL`, { tenantId, id });
}

// ----------------------------------------------------------- qr_tokens
async function createQrToken(tenantId, branchId, tableId, conn = pool) {
  const token = newToken();
  await conn.query(
    `INSERT INTO qr_tokens (tenant_id, branch_id, table_id, token, status) VALUES (:tenantId, :branchId, :tableId, :token, 'ACTIVE')`,
    { tenantId, branchId, tableId, token }
  );
  return token;
}
async function rotateQrToken(tenantId, tableId, conn = pool) {
  const [[t]] = await conn.query(`SELECT id, branch_id FROM tables WHERE tenant_id = :tenantId AND id = :tableId AND deleted_at IS NULL`, { tenantId, tableId });
  if (!t) return null;
  await conn.query(
    `UPDATE qr_tokens SET status = 'ROTATED', rotated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = :tenantId AND table_id = :tableId AND status = 'ACTIVE'`,
    { tenantId, tableId }
  );
  return createQrToken(tenantId, t.branch_id, tableId, conn);
}
async function revokeQrTokens(tenantId, tableId, conn = pool) {
  await conn.query(
    `UPDATE qr_tokens SET status = 'REVOKED', rotated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = :tenantId AND table_id = :tableId AND status = 'ACTIVE'`,
    { tenantId, tableId }
  );
}
// Resuelve un token OPACO -> tenant/branch/table (server-side). Sólo ACTIVE.
async function resolveActiveToken(token, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT q.token, q.status, q.tenant_id, q.branch_id, q.table_id,
            t.code AS table_code, t.name AS table_name, t.deleted_at AS table_deleted,
            b.code AS branch_code, b.name AS branch_name, b.status AS branch_status,
            tn.slug AS tenant_slug, tn.name AS tenant_name, tn.status AS tenant_status
       FROM qr_tokens q
       JOIN tables t   ON t.id = q.table_id
       JOIN branches b ON b.id = q.branch_id
       JOIN tenants tn ON tn.id = q.tenant_id
      WHERE q.token = :token`,
    { token }
  );
  return row || null;
}

// ------------------------------------------------------- table_sessions
const SESSION_COLS = `id, public_id, tenant_id, branch_id, table_id, status, order_mode,
  total_amount, paid_amount, currency, waiter_user_id, opened_by_kind, opened_at, closed_at, confirmed_at, confirmed_by`;

async function findActiveSessionByTable(tenantId, tableId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT ${SESSION_COLS} FROM table_sessions
      WHERE tenant_id = :tenantId AND active_table_id = :tableId`,
    { tenantId, tableId }
  );
  return row || null;
}
async function findSessionById(tenantId, id, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT ${SESSION_COLS} FROM table_sessions WHERE tenant_id = :tenantId AND id = :id`,
    { tenantId, id }
  );
  return row || null;
}
// Lock pesimista sobre la sesión — lo usa payments.service al aplicar un
// pago, para que dos pagos concurrentes sobre la misma mesa se serialicen
// (ARQUITECTURA_V1 §10-12, caso obligatorio 2).
async function lockSession(tenantId, id, conn) {
  const [[row]] = await conn.query(
    `SELECT ${SESSION_COLS} FROM table_sessions WHERE tenant_id = :tenantId AND id = :id FOR UPDATE`,
    { tenantId, id }
  );
  return row || null;
}
// "Cambiar de mesa": la cuenta pasa entera a otra mesa (pedidos, pagos y
// personas cuelgan de la sesión, no de la mesa).
async function moveSessionToTable(tenantId, id, tableId, conn) {
  await conn.query(`UPDATE table_sessions SET table_id = :tableId WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id, tableId });
}
async function setSessionAmounts(tenantId, id, paidAmount, conn = pool) {
  await conn.query(`UPDATE table_sessions SET paid_amount = :paidAmount WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id, paidAmount });
}
async function findSessionByPublicId(publicId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT ${SESSION_COLS} FROM table_sessions WHERE public_id = :publicId`,
    { publicId }
  );
  return row || null;
}
async function createSession(tenantId, { branchId, tableId, openedByKind, waiterUserId = null }, conn = pool) {
  const publicId = ulid();
  // GROUP por defecto (un solo pedido/cuenta para la mesa) — es lo que
  // espera la mayoría de los comercios, y no exige que cada persona entre
  // con su propio celular. INDIVIDUAL ("cada uno lo suyo") sigue
  // disponible, lo elige el comensal desde la mesa (PUT /session/order-mode).
  const [r] = await conn.query(
    `INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status, order_mode, opened_by_kind, waiter_user_id)
     VALUES (:publicId, :tenantId, :branchId, :tableId, 'OPEN', 'GROUP', :openedByKind, :waiterUserId)`,
    { publicId, tenantId, branchId, tableId, openedByKind, waiterUserId }
  );
  return { id: r.insertId, publicId };
}
async function setSessionStatus(tenantId, id, status, { closeReason = null, closed = false } = {}, conn = pool) {
  await conn.query(
    `UPDATE table_sessions
        SET status = :status,
            close_reason = COALESCE(:closeReason, close_reason),
            closed_at = CASE WHEN :closed = 1 THEN CURRENT_TIMESTAMP ELSE closed_at END
      WHERE tenant_id = :tenantId AND id = :id`,
    { tenantId, id, status, closeReason, closed: closed ? 1 : 0 }
  );
}
// "Qué mozo atendió" (2026-12-07): si la mesa todavía no tiene mozo, queda
// anotado el primero del personal que la atiende (carga un pedido, toca
// "Ya voy" o la cambia de mesa). Nunca pisa uno ya asignado.
async function claimWaiterIfEmpty(tenantId, id, userId, conn = pool) {
  if (!userId) return false;
  const [r] = await conn.query(
    // Anotar el mozo no es actividad de la mesa: sin el last_activity_at
    // explícito, el ON UPDATE de la columna lo movía y una cuenta colgada
    // dejaba entrar a un cliente nuevo sin que el mozo eligiera (2026-12-17).
    `UPDATE table_sessions SET waiter_user_id = :userId, last_activity_at = last_activity_at
      WHERE tenant_id = :tenantId AND id = :id AND waiter_user_id IS NULL`,
    { tenantId, id, userId }
  );
  return r.affectedRows > 0;
}

async function assignWaiter(tenantId, id, waiterUserId, conn = pool) {
  // Cambiar de mozo tampoco es actividad de la mesa (ver claimWaiterIfEmpty).
  await conn.query(`UPDATE table_sessions SET waiter_user_id = :waiterUserId, last_activity_at = last_activity_at WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id, waiterUserId });
}
async function touchSession(tenantId, id, conn = pool) {
  await conn.query(`UPDATE table_sessions SET last_activity_at = CURRENT_TIMESTAMP WHERE tenant_id = :tenantId AND id = :id`, { tenantId, id });
}
// Mantenimiento de mesas (tables.housekeeping.js). Actividad = lo último
// que se movió: la fila de la mesa o cualquiera de sus pedidos. Los minutos
// se calculan en SQL contra CURRENT_TIMESTAMP: inmune a la zona horaria.
const ACTIVITY_SQL = `GREATEST(s.last_activity_at,
  COALESCE((SELECT MAX(o.updated_at) FROM orders o WHERE o.session_id = s.id), s.last_activity_at))`;

async function listHousekeepingCandidates(limit = 500, conn = pool) {
  const [rows] = await conn.query(
    `SELECT s.id, s.tenant_id, s.branch_id, s.table_id, s.status, s.total_amount, s.paid_amount,
            b.timezone,
            TIMESTAMPDIFF(MINUTE, ${ACTIVITY_SQL}, CURRENT_TIMESTAMP) AS idle_minutes
       FROM table_sessions s JOIN branches b ON b.id = s.branch_id
      WHERE s.status IN ('OPEN','ORDERING','SERVING','BILL_REQUESTED','PARTIALLY_PAID','PAID')
      ORDER BY s.id
      LIMIT :limit`,
    { limit: Number(limit) }
  );
  return rows;
}

// Lo que se re-verifica con la mesa YA lockeada antes de cerrarla sola.
async function housekeepingFacts(tenantId, sessionId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT
       (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId
           AND o.status IN ('CONFIRMED','QUEUED','PREPARING','READY','DELIVERED','COMPLETED','CANCEL_REQUESTED')) AS consumed_orders,
       (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId
           AND o.status IN ('SUBMITTED','VALIDATING_STOCK','CONFIRMED','QUEUED','PREPARING','READY','CANCEL_REQUESTED')) AS kitchen_pending,
       (SELECT COUNT(*) FROM payments p WHERE p.tenant_id = :tenantId AND p.session_id = :sessionId
           AND p.status IN ('CREATED','PENDING')) AS payments_in_flight,
       -- Pedidos sin mandar con algo cargado (2026-12-18): no se cobran; si la
       -- mesa se cierra sola, se pierden. Frenan el cierre automático.
       (SELECT COUNT(*) FROM orders o WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId
           AND o.status IN ('DRAFT','REJECTED_STOCK') AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id)) AS drafts_pending,
       (SELECT TIMESTAMPDIFF(MINUTE, ${ACTIVITY_SQL}, CURRENT_TIMESTAMP) FROM table_sessions s
         WHERE s.tenant_id = :tenantId AND s.id = :sessionId) AS idle_minutes`,
    { tenantId, sessionId }
  );
  return {
    consumedOrders: Number(row.consumed_orders), kitchenPending: Number(row.kitchen_pending),
    paymentsInFlight: Number(row.payments_in_flight), draftsPending: Number(row.drafts_pending), idleMinutes: Number(row.idle_minutes),
  };
}

async function sessionIdleMinutes(tenantId, sessionId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT TIMESTAMPDIFF(MINUTE, ${ACTIVITY_SQL}, CURRENT_TIMESTAMP) AS idle FROM table_sessions s
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId`,
    { tenantId, sessionId }
  );
  return row ? Number(row.idle) : 0;
}

async function listOpenSessions(tenantId, branchId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT s.id, s.public_id, s.tenant_id, s.branch_id, s.table_id, s.status, s.order_mode,
            s.total_amount, s.paid_amount, s.currency, s.waiter_user_id, s.opened_at,
            t.code AS table_code,
            COALESCE(NULLIF(u.display_name, ''), SUBSTRING_INDEX(u.email, '@', 1)) AS waiter_name,
            (SELECT COUNT(*) FROM session_participants p WHERE p.session_id = s.id AND p.left_at IS NULL) AS participant_count,
            -- «Primer pedido por QR»: mandado, esperando que el mozo confirme (5.31 #3)
            (SELECT COUNT(*) FROM orders oh WHERE oh.tenant_id = s.tenant_id AND oh.session_id = s.id
                AND oh.status IN ('DRAFT','REJECTED_STOCK') AND oh.held_at IS NOT NULL) AS held_count,
            s.confirmed_at, s.opened_by_kind,
            -- «👥 3 de 4»: tope por QR (lo habilitado hoy o los lugares de la mesa)
            CAST(COALESCE(s.max_people, t.seats + COALESCE((SELECT SUM(tj.seats) FROM tables tj WHERE tj.tenant_id = s.tenant_id AND tj.joined_to_session_id = s.id AND tj.deleted_at IS NULL), 0)) AS UNSIGNED) AS people_max, s.max_people, t.seats,
            -- Mesas juntadas a esta cuenta («Mesa 3 + 4»)
            (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', tj.id, 'code', tj.code)) FROM tables tj
              WHERE tj.tenant_id = s.tenant_id AND tj.joined_to_session_id = s.id AND tj.deleted_at IS NULL) AS joined_json,
            -- «🍽️ N listos»: tickets listos y sin entregar de esta mesa
            (SELECT COUNT(*) FROM kitchen_tickets kt JOIN orders ko ON ko.id = kt.order_id
              WHERE ko.tenant_id = s.tenant_id AND ko.session_id = s.id AND kt.status = 'READY'
                AND ko.status <> 'CANCELLED' AND COALESCE(kt.ready_at, kt.created_at) > CURRENT_TIMESTAMP - INTERVAL 12 HOUR) AS ready_count,
            -- «🍳 N en cocina»: pedidos mandados que todavía no están listos
            (SELECT COUNT(*) FROM orders ok WHERE ok.tenant_id = s.tenant_id AND ok.session_id = s.id
                AND ok.status IN ('SUBMITTED','VALIDATING_STOCK','CONFIRMED','QUEUED','PREPARING','CANCEL_REQUESTED')) AS kitchen_count,
            -- «✏️ N sin mandar»: borradores con algo cargado (no entran en el cobro)
            (SELECT COUNT(*) FROM orders od WHERE od.tenant_id = s.tenant_id AND od.session_id = s.id
                AND od.status IN ('DRAFT','REJECTED_STOCK') AND od.held_at IS NULL
                AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = od.id)) AS draft_count,
            TIMESTAMPDIFF(MINUTE, ${ACTIVITY_SQL}, CURRENT_TIMESTAMP) AS idle_minutes
       FROM table_sessions s JOIN tables t ON t.id = s.table_id
       LEFT JOIN app_users u ON u.id = s.waiter_user_id
      WHERE s.tenant_id = :tenantId ${branchId ? 'AND s.branch_id = :branchId' : ''}
        AND s.status IN ('OPEN','ORDERING','SERVING','BILL_REQUESTED','PARTIALLY_PAID','PAID')
      ORDER BY s.opened_at DESC`,
    { tenantId, branchId }
  );
  return rows;
}

// -------------------------------------------------- mesas juntas
// La cuenta abierta a la que está juntada esta mesa (null si no está juntada
// o si esa cuenta ya se cerró).
async function findJoinedSession(tenantId, tableId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT ${SESSION_COLS.split(',').map((c) => 's.' + c.trim()).join(', ')}
       FROM tables t JOIN table_sessions s ON s.id = t.joined_to_session_id AND s.tenant_id = t.tenant_id
      WHERE t.tenant_id = :tenantId AND t.id = :tableId
        AND s.status NOT IN ('CLOSED','ABANDONED','FORCE_CLOSED')`,
    { tenantId, tableId }
  );
  return row || null;
}
async function setJoined(tenantId, tableId, sessionId, conn = pool) {
  await conn.query('UPDATE tables SET joined_to_session_id = :sessionId WHERE tenant_id = :tenantId AND id = :tableId',
    { tenantId, tableId, sessionId });
}
// Unión vieja (la cuenta se cerró): se limpia cuando la mesa se vuelve a usar.
async function clearStaleJoin(tenantId, tableId, conn = pool) {
  await conn.query('UPDATE tables SET joined_to_session_id = NULL WHERE tenant_id = :tenantId AND id = :tableId AND joined_to_session_id IS NOT NULL',
    { tenantId, tableId });
}

// -------------------------------------------------- tope de personas (5.31 #1)
// Cuántos hay anotados (sin contar a los que se fueron) y el tope por QR:
// lo que el mozo habilitó para esta cuenta o, si no tocó nada, los «Lugares».
async function peopleCap(tenantId, sessionId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT COALESCE(s.max_people, t.seats + COALESCE((SELECT SUM(tj.seats) FROM tables tj WHERE tj.tenant_id = s.tenant_id AND tj.joined_to_session_id = s.id AND tj.deleted_at IS NULL), 0)) AS max,
            (SELECT COUNT(*) FROM session_participants p WHERE p.session_id = s.id AND p.left_at IS NULL) AS present,
            (SELECT COUNT(*) FROM session_participants p WHERE p.session_id = s.id) AS ever
       FROM table_sessions s JOIN tables t ON t.id = s.table_id
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId`,
    { tenantId, sessionId }
  );
  return row ? { max: Number(row.max), present: Number(row.present), ever: Number(row.ever) } : null;
}
// El mozo confirmó que los clientes están en la mesa (5.31 #3). Sólo la
// primera vez: devuelve false si ya estaba confirmada.
async function confirmSession(tenantId, sessionId, userId, conn = pool) {
  const [r] = await conn.query(
    `UPDATE table_sessions SET confirmed_at = CURRENT_TIMESTAMP, confirmed_by = :userId
      WHERE tenant_id = :tenantId AND id = :sessionId AND confirmed_at IS NULL`,
    { tenantId, sessionId, userId }
  );
  if (!r.affectedRows) return false;
  // Los que están ahora quedan aprobados (nivel «Confirmar cada persona nueva»).
  await conn.query(
    `UPDATE session_participants SET approved_at = CURRENT_TIMESTAMP
      WHERE tenant_id = :tenantId AND session_id = :sessionId AND left_at IS NULL AND approved_at IS NULL`,
    { tenantId, sessionId }
  );
  return true;
}
// No cuenta como actividad (igual que anotar el mozo).
async function setSessionMaxPeople(tenantId, sessionId, maxPeople, conn = pool) {
  await conn.query(
    `UPDATE table_sessions SET max_people = :maxPeople, last_activity_at = last_activity_at
      WHERE tenant_id = :tenantId AND id = :sessionId`,
    { tenantId, sessionId, maxPeople }
  );
}

// -------------------------------------------------- session_participants
async function addParticipant(tenantId, sessionId, { displayName, nickname = null, seatNo = null }, conn = pool) {
  const publicId = ulid();
  const [r] = await conn.query(
    `INSERT INTO session_participants (public_id, tenant_id, session_id, display_name, nickname, seat_no, kind)
     VALUES (:publicId, :tenantId, :sessionId, :displayName, :nickname, :seatNo, 'GUEST')`,
    { publicId, tenantId, sessionId, displayName, nickname, seatNo }
  );
  return { id: r.insertId, publicId };
}
// Para el aviso de "ya hay alguien anotado con ese nombre" (evita
// duplicados como "Vicente"/"Vicente"/"vicente " en la misma mesa) —
// comparación case/espacios-insensible, sólo entre participantes activos
// (uno que ya se fue no "ocupa" el nombre).
async function findActiveParticipantByName(tenantId, sessionId, displayName, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id, public_id, display_name FROM session_participants
      WHERE tenant_id = :tenantId AND session_id = :sessionId AND left_at IS NULL
        AND LOWER(TRIM(display_name)) = LOWER(TRIM(:displayName))
      LIMIT 1`,
    { tenantId, sessionId, displayName }
  );
  return row || null;
}
async function listParticipants(tenantId, sessionId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, public_id, display_name, nickname, seat_no, kind, joined_at, left_at
       FROM session_participants
      WHERE tenant_id = :tenantId AND session_id = :sessionId
      ORDER BY joined_at`,
    { tenantId, sessionId }
  );
  return rows;
}
async function findParticipant(tenantId, sessionId, id, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id, public_id, display_name, nickname, seat_no, session_id, left_at
       FROM session_participants WHERE tenant_id = :tenantId AND session_id = :sessionId AND id = :id`,
    { tenantId, sessionId, id }
  );
  return row || null;
}
async function findParticipantByPublicId(tenantId, sessionId, publicId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT id, public_id, display_name, nickname, seat_no, session_id, left_at
       FROM session_participants WHERE tenant_id = :tenantId AND session_id = :sessionId AND public_id = :publicId`,
    { tenantId, sessionId, publicId }
  );
  return row || null;
}
// ¿Pidió algo? (pedido no cancelado con al menos un producto; un borrador vacío no cuenta).
async function participantHasOrders(tenantId, sessionId, participantId, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT 1 AS x FROM orders o
      WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId AND o.participant_id = :participantId
        AND o.status NOT IN ('CANCELLED')
        AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id)
      LIMIT 1`,
    { tenantId, sessionId, participantId }
  );
  return !!r;
}
// Cambio de nombre del comensal (5.15). Borra el apodo para que se vea el nombre nuevo.
async function renameParticipant(tenantId, sessionId, id, displayName, conn = pool) {
  await conn.query(
    `UPDATE session_participants SET display_name = :displayName, nickname = NULL
      WHERE tenant_id = :tenantId AND session_id = :sessionId AND id = :id AND left_at IS NULL`,
    { tenantId, sessionId, id, displayName }
  );
}
// Baja lógica (left_at) — la fila y sus pedidos quedan intactos, sólo deja
// de listarse como alguien presente en la mesa. Idempotente: si ya se había
// ido, no vuelve a tocar la fila.
async function removeParticipant(tenantId, sessionId, id, conn = pool, { onlyWithoutOrders = false } = {}) {
  // onlyWithoutOrders (5.14): la regla "sólo si no pidió" va en el mismo
  // UPDATE, así no se cuela un primer producto entre el chequeo y la baja.
  const [r] = await conn.query(
    `UPDATE session_participants sp SET sp.left_at = NOW()
      WHERE sp.tenant_id = :tenantId AND sp.session_id = :sessionId AND sp.id = :id AND sp.left_at IS NULL
        ${onlyWithoutOrders ? `AND NOT EXISTS (
          SELECT 1 FROM orders o WHERE o.tenant_id = :tenantId AND o.session_id = :sessionId AND o.participant_id = :id
             AND o.status NOT IN ('CANCELLED') AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id))` : ''}`,
    { tenantId, sessionId, id }
  );
  return r.affectedRows > 0;
}
// Estado vigente que un table_session_token no puede saber por sí solo: el
// JWT sigue firmado aunque la mesa se haya cerrado o hayan sacado a la persona.
// null = la sesión no existe. participantActive = false si no está o ya se fue.
async function findGuestAccess(tenantId, sessionId, participantId, conn = pool) {
  const [[row]] = await conn.query(
    `SELECT s.status, (p.id IS NOT NULL AND p.left_at IS NULL) AS participant_active,
            (SELECT TIMESTAMPDIFF(SECOND, MAX(o.updated_at), CURRENT_TIMESTAMP) FROM orders o
              WHERE o.tenant_id = s.tenant_id AND o.session_id = s.id AND o.participant_id = :participantId) AS since_order_sec
       FROM table_sessions s
       LEFT JOIN session_participants p
         ON p.tenant_id = s.tenant_id AND p.session_id = s.id AND p.id = :participantId
      WHERE s.tenant_id = :tenantId AND s.id = :sessionId`,
    { tenantId, sessionId, participantId }
  );
  // since_order_sec: segundos desde el último movimiento de SUS pedidos (null = no pidió).
  return row ? {
    status: row.status, participantActive: !!row.participant_active,
    sinceOrderSec: row.since_order_sec == null ? null : Number(row.since_order_sec),
  } : null;
}

module.exports = {
  peopleCap, setSessionMaxPeople, confirmSession, findJoinedSession, setJoined, clearStaleJoin,
  newToken, lockTableRow,
  listTables, findTable, findTableByCode, createTable, updateTable, setTableStatus, softDeleteTable,
  createQrToken, rotateQrToken, revokeQrTokens, resolveActiveToken, findActiveQrTokenForTable,
  findActiveSessionByTable, findSessionById, lockSession, moveSessionToTable, setSessionAmounts, findSessionByPublicId, createSession, setSessionStatus,
  assignWaiter, claimWaiterIfEmpty, touchSession, listOpenSessions, listHousekeepingCandidates, housekeepingFacts, sessionIdleMinutes,
  addParticipant, listParticipants, findParticipant, findParticipantByPublicId, removeParticipant, renameParticipant, participantHasOrders,
  findActiveParticipantByName, findGuestAccess,
};
