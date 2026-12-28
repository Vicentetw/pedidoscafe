const repo = require('./tables.repository');
const branchRepo = require('../platform/branches.repository');
const settingsRepo = require('../platform/settings.repository');
const pool = require('../../db');
const { assertTransition, canTransition, TERMINAL } = require('./tableSession.stateMachine');
const housekeeping = require('./tables.housekeeping');
const { logger } = require('../../logger');
const { withTransaction, retryOnDeadlock } = require('../../withTransaction');
const { issueTableSessionToken, issueInviteToken, verifyInviteToken, issueClaimKey, claimKeyPerson } = require('../../auth/sessionToken');
const { enqueue } = require('../../events/outbox');
const { publish } = require('../../http/sse');
const { writeAudit } = require('../../audit/audit');
const { NotFoundError, ConflictError, ValidationError, ForbiddenError, DomainError } = require('../../errors');

const waiterCalls = require('./waiterCalls');
const billRequests = require('./billRequests');

const actorOf = (req) => req?.appUser?.id ?? null;

// El comensal escucha sólo el topic 'session' filtrado por el public_id de
// SU mesa (http/sse.js). Sin esto, cuando el mozo cerraba la mesa el
// celular seguía mostrándola abierta hasta que alguien tocara algo.
function publishGuestClosed(tenantId, session) {
  publish({ tenantId, branchId: session.branch_id, topic: 'session', event: 'session_closed', data: { sessionId: session.public_id } });
}

// ============================================================ MESAS (staff)
async function listTables(tenantId, branchId) {
  return repo.listTables(tenantId, branchId || null);
}
async function getTable(tenantId, id) {
  const t = await repo.findTable(tenantId, id);
  if (!t) throw new NotFoundError('Esa mesa no existe.');
  return t;
}
async function createTable(tenantId, input, req) {
  if (!(await branchRepo.findById(tenantId, input.branchId))) {
    throw new ValidationError('Esa sucursal no existe en tu empresa.');
  }
  if (await repo.findTableByCode(tenantId, input.branchId, input.code)) {
    throw new ConflictError('Ya existe una mesa con ese código en esa sucursal.');
  }
  const { id, token } = await withTransaction(async (conn) => {
    const tableId = await repo.createTable(tenantId, input, actorOf(req), conn);
    const qr = await repo.createQrToken(tenantId, input.branchId, tableId, conn);
    return { id: tableId, token: qr };
  });
  await writeAudit({ req, tenantId, branchId: input.branchId, entityType: 'table', entityId: id, action: 'create', after: input });
  return { ...(await repo.findTable(tenantId, id)), qr_token: token };
}
async function updateTable(tenantId, id, patch, req) {
  const before = await repo.findTable(tenantId, id);
  if (!before) throw new NotFoundError('Esa mesa no existe.');
  await repo.updateTable(tenantId, id, patch, actorOf(req));
  const after = await repo.findTable(tenantId, id);
  await writeAudit({ req, tenantId, entityType: 'table', entityId: id, action: 'update', before, after });
  return after;
}
async function deleteTable(tenantId, id, req) {
  const before = await repo.findTable(tenantId, id);
  if (!before) throw new NotFoundError('Esa mesa no existe.');
  if (before.current_session_id) throw new ConflictError('La mesa tiene una sesión abierta. Cerrala antes de eliminarla.');
  await withTransaction(async (conn) => {
    await repo.revokeQrTokens(tenantId, id, conn);
    await repo.softDeleteTable(tenantId, id, conn);
  });
  await writeAudit({ req, tenantId, entityType: 'table', entityId: id, action: 'delete', before });
}
async function rotateQr(tenantId, tableId, req) {
  const table = await repo.findTable(tenantId, tableId);
  if (!table) throw new NotFoundError('Esa mesa no existe.');
  const token = await withTransaction((conn) => repo.rotateQrToken(tenantId, tableId, conn));
  await writeAudit({ req, tenantId, branchId: table.branch_id, entityType: 'qr_token', entityId: tableId, action: 'rotate' });
  return { tableId, qr_token: token };
}

// ============================================ SESIONES desde el salón (staff)
async function openSessionFromSalon(tenantId, { tableId, assignSelfAsWaiter }, req) {
  const table = await repo.findTable(tenantId, tableId);
  if (!table) throw new NotFoundError('Esa mesa no existe.');
  if (table.current_session_id) throw new ConflictError('Esa mesa ya tiene una sesión abierta.');

  const waiterId = assignSelfAsWaiter ? actorOf(req) : null;
  const session = await withTransaction(async (conn) => {
    await repo.lockTableRow(tenantId, tableId, conn);
    const existing = await repo.findActiveSessionByTable(tenantId, tableId, conn);
    if (existing) throw new ConflictError('Esa mesa ya tiene una sesión abierta.');
    if (await repo.findJoinedSession(tenantId, tableId, conn)) {
      throw new ConflictError(`La mesa ${table.code} está junta con otra mesa. Separala primero.`, { code: 'TABLE_JOINED' });
    }
    await repo.clearStaleJoin(tenantId, tableId, conn);
    const created = await repo.createSession(tenantId, { branchId: table.branch_id, tableId, openedByKind: 'staff', waiterUserId: waiterId }, conn);
    await repo.setTableStatus(tenantId, tableId, 'OCCUPIED', created.id, conn);
    await enqueue(conn, { tenantId, branchId: table.branch_id, type: 'TableSessionOpened', payload: { sessionId: created.id, tableId, by: 'staff' } });
    return created;
  });
  publish({ tenantId, branchId: table.branch_id, topic: 'tables', event: 'session_opened', data: { tableId, sessionPublicId: session.publicId } });
  await writeAudit({ req, tenantId, branchId: table.branch_id, entityType: 'table_session', entityId: session.id, action: 'open', after: { tableId } });
  return staffSessionView(tenantId, session.id);
}

async function listOpenSessions(tenantId, branchId) {
  const rows = await repo.listOpenSessions(tenantId, branchId || null);
  const out = await attachStale(tenantId, rows);
  for (const r of out) {
    // «Mesa 3 + 4»: mesas juntadas (JSON_ARRAYAGG llega como texto u objeto).
    const j = typeof r.joined_json === 'string' ? JSON.parse(r.joined_json) : r.joined_json;
    r.joined_tables = Array.isArray(j) ? j.sort((a, b) => String(a.code).localeCompare(String(b.code), 'es', { numeric: true })) : [];
    delete r.joined_json;
    if (Number(r.held_count) > 0) { const h = await heldSummary(tenantId, r.id); r.held = h.people; r.held_kind = h.kind; }
  }
  // "🙋 Llamar al mozo": campo nuevo, null si nadie llamó (ver waiterCalls.js).
  return out.map((r) => ({
    ...r,
    // newGuest: es el aviso «alguien nuevo escaneó el QR de una mesa colgada».
    // full: «la mesa está llena y alguien quiere sumarse» (5.31 #1).
    waiter_call: (() => { const c = waiterCalls.get(tenantId, r.id); return c ? { ...waiterCalls.view(c), newGuest: isKnock(c), full: isFullKnock(c) } : null; })(),
    // «🧾 Pedir la cuenta»: null si nadie la pidió (ver billRequests.js).
    // Mesa ya paga: el pedido de cuenta quedó resuelto, no se muestra.
    bill_request: r.status === 'PAID' ? null : billRequests.view(billRequests.get(tenantId, r.id)),
  }));
}

// Agrega `idleMinutes` y `stale` ("mesa colgada", ver tables.housekeeping.js)
// a cada sesión. Campos nuevos: los que ya existían no cambian.
async function attachStale(tenantId, rows) {
  const policies = new Map();
  const tzs = new Map();
  const now = new Date();
  for (const r of rows) {
    if (!policies.has(r.branch_id)) {
      policies.set(r.branch_id, await housekeeping.getPolicy(tenantId, r.branch_id));
      tzs.set(r.branch_id, (await branchRepo.findById(tenantId, r.branch_id))?.timezone);
    }
    const idle = Number(r.idle_minutes ?? 0);
    r.idleMinutes = idle;
    r.stale = housekeeping.isStale(r, idle, policies.get(r.branch_id), tzs.get(r.branch_id), now);
    delete r.idle_minutes;
  }
  return rows;
}

// Mesas con saldo y sin actividad — para Conciliación.
async function listStaleSessions(tenantId, branchId) {
  return (await listOpenSessions(tenantId, branchId)).filter((s) => s.stale);
}

// "Reactivar": el mozo confirma que la mesa sigue ocupada. Deja de estar
// colgada y vuelve a aceptar gente nueva por QR.
async function reactivateSession(tenantId, sessionId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (TERMINAL.has(s.status)) throw new ConflictError('Esa mesa ya está cerrada.');
  await repo.touchSession(tenantId, sessionId);
  await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'reactivate' });
  publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId } });
  // El mozo eligió «son los mismos»: el aviso del QR queda resuelto.
  if (isKnock(waiterCalls.get(tenantId, sessionId)) && waiterCalls.clear(tenantId, sessionId)) {
    publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'waiter_call_cleared', data: { sessionId } });
  }
  return staffSessionView(tenantId, sessionId);
}

// Cierre automático de UNA mesa (lo llama runHousekeeping). Todo se
// re-verifica con la fila lockeada: si algo cambió (entró un pedido, un
// pago), no se cierra. Devuelve 'released' | 'closed' | null.
async function autoFinishSession(tenantId, sessionId, opts = {}) {
  const done = await withTransaction(async (conn) => {
    const cur = await repo.lockSession(tenantId, sessionId, conn);
    if (!cur || TERMINAL.has(cur.status)) return null;
    const branch = await branchRepo.findById(tenantId, cur.branch_id, conn);
    const policy = await housekeeping.getPolicy(tenantId, cur.branch_id, conn);
    const facts = await repo.housekeepingFacts(tenantId, sessionId, conn);
    const decision = housekeeping.decideAutoFinish(cur, facts, policy, branch?.timezone, new Date(), opts);
    if (!decision) return null;
    let target = decision.kind === 'release' && canTransition(cur.status, 'ABANDONED') ? 'ABANDONED' : 'CLOSED';
    if (target === 'CLOSED' && cur.status !== 'PAID' && !canTransition(cur.status, 'CLOSED')) return null;
    const reason = decision.kind === 'release'
      ? `Automático: sin consumo y sin actividad (${facts.idleMinutes} min)`
      : decision.kind === 'settled'
        ? 'Automático: cuenta saldada'
        : `Automático: cuenta saldada y sin actividad (${facts.idleMinutes} min)`;
    await repo.setSessionStatus(tenantId, sessionId, target, { closeReason: reason, closed: true }, conn);
    await repo.setTableStatus(tenantId, cur.table_id, 'FREE', null, conn);
    await enqueue(conn, { tenantId, branchId: cur.branch_id, type: 'TableSessionClosed', payload: { sessionId, reason: target === 'ABANDONED' ? 'auto_released' : 'auto_closed' } });
    return { cur, target, reason };
  });
  if (!done) return null;
  await writeAudit({ req: null, tenantId, branchId: done.cur.branch_id, entityType: 'table_session', entityId: sessionId, action: done.target === 'ABANDONED' ? 'auto_release' : 'auto_close', before: { status: done.cur.status }, reason: done.reason });
  publish({ tenantId, branchId: done.cur.branch_id, topic: 'tables', event: 'session_closed', data: { sessionId, tableId: done.cur.table_id, auto: true } });
  publishGuestClosed(tenantId, done.cur);
  return done.target === 'ABANDONED' ? 'released' : 'closed';
}

// Recorre las mesas abiertas sin saldo y cierra las que corresponda.
// Las mesas con saldo no se tocan (sólo se marcan al listarlas).
async function runHousekeeping() {
  const rows = await repo.listHousekeepingCandidates();
  const out = { released: 0, closed: 0 };
  for (const r of rows) {
    if (housekeeping.hasBalance(r)) continue;
    try {
      const res = await autoFinishSession(r.tenant_id, r.id);
      if (res) out[res] += 1;
    } catch (err) {
      logger.error('table_housekeeping_failed', { sessionId: r.id, message: err.message });
    }
  }
  return out;
}

async function staffSessionView(tenantId, sessionId) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  const participants = await repo.listParticipants(tenantId, sessionId);
  return { ...s, participants };
}

async function assignWaiter(tenantId, sessionId, waiterUserId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (TERMINAL.has(s.status)) throw new ConflictError('Esa sesión ya está cerrada.');
  // El mozo tiene que ser un usuario activo de ESTA empresa (antes no se validaba).
  if (waiterUserId != null) {
    const [[u]] = await pool.query(`SELECT id FROM app_users WHERE id = :id AND tenant_id = :tenantId AND status = 'active'`, { id: waiterUserId, tenantId });
    if (!u) throw new ValidationError('Ese mozo no existe en tu empresa.');
  }
  await repo.assignWaiter(tenantId, sessionId, waiterUserId);
  await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'assign_waiter', before: { waiter_user_id: s.waiter_user_id }, after: { waiter_user_id: waiterUserId } });
  publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, waiterUserId } });
  return staffSessionView(tenantId, sessionId);
}

// «Tomo yo» (2026-12-11): el que atiende se pone como mozo de la mesa. Si ya
// tiene otro mozo, sólo si el local permite que los mozos se pasen mesas
// (tables.waiters_can_reassign); si no, lo cambia el encargado.
async function claimSession(tenantId, sessionId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (TERMINAL.has(s.status)) throw new ConflictError('Esa sesión ya está cerrada.');
  const me = actorOf(req);
  if (!me) throw new ValidationError('No se pudo identificar tu usuario.');
  if (s.waiter_user_id && s.waiter_user_id !== me) {
    const canReassign = (await settingsRepo.get(tenantId, 'tables.waiters_can_reassign', s.branch_id)) === true
      || req?.appUser?.isSuperadmin || req?.appUser?.permissions?.has('tables:assign_waiter');
    if (!canReassign) throw new ConflictError('Esa mesa ya tiene mozo. Pedile al encargado que la cambie.', { code: 'WAITER_TAKEN' });
    return assignWaiter(tenantId, sessionId, me, req);
  }
  // Mesa sin mozo: atómico (si dos tocan «Tomo yo» a la vez, gana uno solo).
  if (!s.waiter_user_id) {
    const took = await repo.claimWaiterIfEmpty(tenantId, sessionId, me);
    if (!took) throw new ConflictError('Otro mozo la tomó recién.', { code: 'WAITER_TAKEN' });
    await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'assign_waiter', before: { waiter_user_id: null }, after: { waiter_user_id: me } });
    publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, waiterUserId: me } });
  }
  return staffSessionView(tenantId, sessionId);
}

// Personal de la empresa para elegir mozo (filtro y "Cambiar mozo").
async function listStaff(tenantId) {
  const [rows] = await pool.query(
    `SELECT id, COALESCE(NULLIF(display_name, ''), CONCAT('Usuario ', id)) AS name
       FROM app_users WHERE tenant_id = :tenantId AND status = 'active' ORDER BY name`,
    { tenantId }
  );
  return rows;
}

async function closeSession(tenantId, sessionId, req) {
  // El saldo se valida con la fila lockeada: un pedido confirmándose en ese
  // mismo momento (submitOrder lockea la misma fila) o entra antes y se ve
  // acá como saldo, o espera y se encuentra con la mesa ya cerrada.
  const s = await withTransaction(async (conn) => {
    const cur = await repo.lockSession(tenantId, sessionId, conn);
    if (!cur) throw new NotFoundError('Esa sesión no existe.');
    if (TERMINAL.has(cur.status)) return null;
    // Sólo traba lo que FALTA cobrar. Lo cobrado de más (cancelaron o quitaron
    // algo ya pagado, R4/T1 2026-12-09) no traba la mesa: queda en Conciliación.
    if (Number(cur.paid_amount) < Number(cur.total_amount)) {
      throw new DomainError('No se puede cerrar la mesa: queda un saldo pendiente. Usá "cierre forzado" si corresponde.', {
        status: 409, code: 'SESSION_HAS_BALANCE',
        details: { total: cur.total_amount, paid: cur.paid_amount },
      });
    }
    // La ruta operativa "normal" pasa por BILL_REQUESTED -> PAID -> CLOSED; en
    // la Fase 3 (sin pagos) se permite OPEN -> CLOSED si el total es 0.
    if (cur.status !== 'PAID') assertTransition(cur.status, 'CLOSED');
    await repo.setSessionStatus(tenantId, sessionId, 'CLOSED', { closed: true }, conn);
    await repo.setTableStatus(tenantId, cur.table_id, 'FREE', null, conn);
    await enqueue(conn, { tenantId, branchId: cur.branch_id, type: 'TableSessionClosed', payload: { sessionId, reason: 'closed' } });
    return cur;
  });
  if (!s) return staffSessionView(tenantId, sessionId);
  await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'close' });
  publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_closed', data: { sessionId, tableId: s.table_id } });
  publishGuestClosed(tenantId, s);
  return staffSessionView(tenantId, sessionId);
}

// "Cambiar de mesa" (pedido del dueño 2026-12-06: les da el sol, hace frío
// afuera). La cuenta pasa ENTERA a otra mesa libre de la misma sucursal:
// pedidos, pagos, personas y lo que está en cocina cuelgan de la sesión, así
// que no se copia ni se toca nada de eso. Los celulares de la mesa siguen
// con su mismo pase. La mesa de origen queda libre.
async function moveSession(tenantId, sessionId, toTableId, req) {
  const s0 = await repo.findSessionById(tenantId, sessionId);
  if (!s0) throw new NotFoundError('Esa sesión no existe.');
  const to = await repo.findTable(tenantId, toTableId);
  if (!to) throw new NotFoundError('Esa mesa no existe.');
  if (to.branch_id !== s0.branch_id) throw new ValidationError('Sólo se puede pasar a una mesa de la misma sucursal.');
  if (s0.table_id === toTableId) throw new ValidationError('La cuenta ya está en esa mesa.');
  const from = await repo.findTable(tenantId, s0.table_id);

  const done = await withTransaction(async (conn) => {
    // Mismo orden de locks que startSession (mesa → sesión), y las dos mesas
    // por id, para no trabarse con un escaneo simultáneo.
    for (const id of [s0.table_id, toTableId].sort((a, b) => a - b)) await repo.lockTableRow(tenantId, id, conn);
    const cur = await repo.lockSession(tenantId, sessionId, conn);
    if (!cur || TERMINAL.has(cur.status)) throw new ConflictError('Esa mesa ya está cerrada.', { code: 'SESSION_CLOSED' });
    if (cur.table_id !== s0.table_id) throw new ConflictError('La mesa cambió recién. Actualizá y probá de nuevo.');
    if (await repo.findActiveSessionByTable(tenantId, toTableId, conn)) {
      throw new ConflictError(`La mesa ${to.code} está ocupada. Elegí una mesa libre.`, { code: 'TABLE_OCCUPIED' });
    }
    const jt = await repo.findJoinedSession(tenantId, toTableId, conn);
    if (jt) {
      throw new ConflictError(jt.id === sessionId
        ? `La mesa ${to.code} ya está junta con esta cuenta. Separala primero si querés pasar la cuenta ahí.`
        : `La mesa ${to.code} está junta con otra mesa. Separala primero.`, { code: 'TABLE_JOINED' });
    }
    await repo.clearStaleJoin(tenantId, toTableId, conn);
    await repo.moveSessionToTable(tenantId, sessionId, toTableId, conn);
    await repo.claimWaiterIfEmpty(tenantId, sessionId, actorOf(req), conn); // quien la cambia queda como su mozo si no tenía
    await repo.setTableStatus(tenantId, toTableId, from?.status && from.status !== 'FREE' ? from.status : 'OCCUPIED', sessionId, conn);
    await repo.setTableStatus(tenantId, s0.table_id, 'FREE', null, conn);
    await enqueue(conn, { tenantId, branchId: cur.branch_id, type: 'TableSessionMoved', payload: { sessionId, fromTableId: s0.table_id, toTableId } });
    return cur;
  });
  await writeAudit({ req, tenantId, branchId: done.branch_id, entityType: 'table_session', entityId: sessionId, action: 'move', before: { tableId: s0.table_id, table: from?.code }, after: { tableId: toTableId, table: to.code } });
  publish({ tenantId, branchId: done.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, fromTableId: s0.table_id, tableId: toTableId } });
  publish({ tenantId, branchId: done.branch_id, topic: 'session', event: 'table_moved', data: { sessionId: done.public_id, table: { code: to.code, name: to.name } } });
  return staffSessionView(tenantId, sessionId);
}

// «🔗 Juntar con mesa…» (pedido del dueño 2026-12-18). La mesa libre queda
// apuntando a esta cuenta: su QR entra acá y sus lugares se suman. Mismo
// orden de bloqueos que startSession y moveSession (mesas por id → cuenta).
async function joinTable(tenantId, sessionId, { tableId }, req) {
  const s0 = await repo.findSessionById(tenantId, sessionId);
  if (!s0) throw new NotFoundError('Esa mesa abierta no existe.');
  const to = await repo.findTable(tenantId, tableId);
  if (!to) throw new NotFoundError('Esa mesa no existe.');
  if (to.branch_id !== s0.branch_id) throw new ValidationError('Sólo se puede juntar con una mesa de la misma sucursal.');
  if (to.id === s0.table_id) throw new ValidationError('Es la misma mesa.');
  if (to.status === 'RESERVED') throw new ConflictError(`La mesa ${to.code} está reservada.`, { code: 'TABLE_RESERVED' });
  const done = await withTransaction(async (conn) => {
    for (const id of [s0.table_id, to.id].sort((a, b) => a - b)) await repo.lockTableRow(tenantId, id, conn);
    const cur = await repo.lockSession(tenantId, sessionId, conn);
    if (!cur || TERMINAL.has(cur.status)) throw new ConflictError('Esa mesa ya está cerrada.', { code: 'SESSION_CLOSED' });
    if (cur.table_id !== s0.table_id) throw new ConflictError('La mesa cambió recién. Actualizá y probá de nuevo.');
    if (await repo.findActiveSessionByTable(tenantId, to.id, conn)) {
      throw new ConflictError(`La mesa ${to.code} está ocupada. Elegí una mesa libre.`, { code: 'TABLE_OCCUPIED' });
    }
    const j = await repo.findJoinedSession(tenantId, to.id, conn);
    if (j && j.id === sessionId) return { cur, already: true };
    if (j) throw new ConflictError(`La mesa ${to.code} ya está junta con otra mesa.`, { code: 'TABLE_JOINED' });
    await repo.setJoined(tenantId, to.id, sessionId, conn);
    // Si el mozo ya había fijado «personas para hoy», se suman los lugares de la otra mesa.
    const [[mp]] = await conn.query('SELECT max_people FROM table_sessions WHERE tenant_id = :tenantId AND id = :sessionId', { tenantId, sessionId });
    if (mp?.max_people != null) await repo.setSessionMaxPeople(tenantId, sessionId, Math.min(99, Number(mp.max_people) + Number(to.seats || 0)), conn);
    return { cur };
  });
  if (!done.already) {
    await writeAudit({ req, tenantId, branchId: done.cur.branch_id, entityType: 'table_session', entityId: sessionId, action: 'join_table', after: { tableId: to.id, table: to.code } });
    publish({ tenantId, branchId: done.cur.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, joinedTableId: to.id } });
  }
  return staffSessionView(tenantId, sessionId);
}

// «Separar»: la mesa vuelve a ser independiente (su QR abre una cuenta nueva).
// Las personas que entraron por ella siguen en esta cuenta.
async function unjoinTable(tenantId, sessionId, { tableId }, req) {
  const s0 = await repo.findSessionById(tenantId, sessionId);
  if (!s0) throw new NotFoundError('Esa mesa abierta no existe.');
  const to = await repo.findTable(tenantId, tableId);
  if (!to) throw new NotFoundError('Esa mesa no existe.');
  await withTransaction(async (conn) => {
    await repo.lockTableRow(tenantId, to.id, conn);
    const j = await repo.findJoinedSession(tenantId, to.id, conn);
    if (!j || j.id !== sessionId) throw new ConflictError(`La mesa ${to.code} no está junta con esta.`, { code: 'NOT_JOINED' });
    await repo.setJoined(tenantId, to.id, null, conn);
  });
  await writeAudit({ req, tenantId, branchId: s0.branch_id, entityType: 'table_session', entityId: sessionId, action: 'unjoin_table', before: { tableId: to.id, table: to.code } });
  publish({ tenantId, branchId: s0.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, unjoinedTableId: to.id } });
  return staffSessionView(tenantId, sessionId);
}

async function forceCloseSession(tenantId, sessionId, reason, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (TERMINAL.has(s.status)) return staffSessionView(tenantId, sessionId);
  await withTransaction(async (conn) => {
    await repo.setSessionStatus(tenantId, sessionId, 'FORCE_CLOSED', { closeReason: reason || 'Cierre forzado', closed: true }, conn);
    await repo.setTableStatus(tenantId, s.table_id, 'FREE', null, conn);
    await enqueue(conn, { tenantId, branchId: s.branch_id, type: 'TableSessionClosed', payload: { sessionId, reason: 'force_closed' } });
  });
  await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'force_close', before: { status: s.status, paid: s.paid_amount, total: s.total_amount }, reason });
  publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_closed', data: { sessionId, tableId: s.table_id, forced: true } });
  publishGuestClosed(tenantId, s);
  return staffSessionView(tenantId, sessionId);
}

// ==================================================== SUPERFICIE COMENSAL
function assertResolvable(row) {
  // Un solo mensaje para cualquier falla — no se le dice al atacante qué
  // parte del QR estaba mal (§26).
  if (
    !row ||
    row.status !== 'ACTIVE' ||
    row.table_deleted != null ||
    row.branch_status !== 'active' ||
    row.tenant_status !== 'active'
  ) {
    throw new NotFoundError('Este código no es válido. Pedile al personal un código actualizado.');
  }
}

async function resolveQr(token) {
  const row = await repo.resolveActiveToken(token);
  assertResolvable(row);
  const needsCaptcha = !!require('../../config').config.publicSurface.turnstileSecret;
  return {
    tenant: { slug: row.tenant_slug, name: row.tenant_name },
    branch: { code: row.branch_code, name: row.branch_name },
    table: { code: row.table_code, name: row.table_name },
    needsCaptcha,
  };
}

function publicSessionView(s) {
  return {
    id: s.public_id,
    status: s.status,
    orderMode: s.order_mode,
    total: s.total_amount,
    paid: s.paid_amount,
    currency: s.currency,
    openedAt: s.opened_at,
  };
}

// ---- invitación a la mesa (link de 📤 Invitar) ----
const INVITE_CLOSED_MSG = 'Esta invitación venció: la mesa ya se cerró. Si estás en el local, escaneá el código QR de la mesa.';
const INVITE_DEFAULT_MINUTES = 60;

async function inviteMinutes(tenantId, branchId) {
  const v = await settingsRepo.get(tenantId, 'tables.invite_minutes', branchId);
  return Number.isInteger(v) && v > 0 ? v : INVITE_DEFAULT_MINUTES;
}

// Un comensal ya en la mesa pide un link para invitar (la mesa tiene que
// estar abierta: el middleware rechaza escrituras en una mesa terminal).
async function createInvite(scope) {
  const minutes = await inviteMinutes(scope.tenantId, scope.branchId);
  // La mesa ACTUAL de la cuenta (el pase guarda la de cuando entró, y la
  // cuenta se pudo cambiar de mesa después).
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  const token = issueInviteToken({ tenantId: scope.tenantId, tableId: s?.table_id ?? scope.tableId, sessionId: scope.sessionId }, minutes);
  return { token, minutes, expiresAt: new Date(Date.now() + minutes * 60000).toISOString() };
}

// Valida la invitación y devuelve la mesa + el QR (interno, nunca sale al cliente).
async function checkInvite(inviteToken) {
  const inv = verifyInviteToken(inviteToken);
  const session = await repo.findSessionById(inv.tenantId, inv.sessionId);
  if (!session || TERMINAL.has(session.status)) {
    throw new ConflictError(INVITE_CLOSED_MSG, { code: 'INVITE_CLOSED' });
  }
  // Se entra por la mesa donde está HOY la cuenta: si el mozo la cambió de
  // mesa después de invitar, la invitación sigue llevando al mismo grupo.
  const qr = await repo.findActiveQrTokenForTable(inv.tenantId, session.table_id);
  if (!qr) throw new ConflictError(INVITE_CLOSED_MSG, { code: 'INVITE_CLOSED' });
  return { inv, qr };
}

async function resolveInvite(inviteToken) {
  const { qr } = await checkInvite(inviteToken);
  return resolveQr(qr);
}

async function startSessionByInvite(inviteToken, input, req) {
  const { inv, qr } = await checkInvite(inviteToken);
  return startSession(qr, input, req, { inviteSessionId: inv.sessionId });
}

// Escaneo del QR -> crea o recupera la sesión de esa mesa + suma participante.
async function startSession(token, input, req, { inviteSessionId = null } = {}) {
  const row = await repo.resolveActiveToken(token);
  assertResolvable(row);
  const { tenant_id: tenantId, branch_id: branchId, table_id: tableId } = row;

  // Sin nombre se puede entrar igual (pedido del dueño 2026-12-07: una
  // señora de 84 años no quería escribir): se le pone "Persona N" adentro.
  const typedName = (input.displayName || '').trim();
  let displayName = typedName || 'Invitado';
  // 5.15: "soy yo" sólo desde el mismo celular (default sí; el local lo puede apagar).
  const sameDevice = (await settingsRepo.get(tenantId, 'tables.claim_same_device', branchId)) !== false;
  let renamed = false;

  const result = await withTransaction(async (conn) => {
    // Lock pesimista de la fila de la mesa: dos escaneos simultáneos del
    // mismo QR quedan serializados. El 2º entra cuando el 1º ya commiteó
    // y ve su sesión (ARQUITECTURA_V1 §8/§12).
    await repo.lockTableRow(tenantId, tableId, conn);
    let session = await repo.findActiveSessionByTable(tenantId, tableId, conn);
    // Mesa juntada a otra cuenta (juntar mesas): su QR entra a esa cuenta.
    if (!session) {
      const joined = await repo.findJoinedSession(tenantId, tableId, conn);
      // Con la cuenta bloqueada (mesa → cuenta, el orden de siempre): si se
      // está cerrando en este instante, se ve cerrada y no se anota a nadie.
      if (joined) session = await repo.lockSession(tenantId, joined.id, conn);
      else await repo.clearStaleJoin(tenantId, tableId, conn);
    }
    // Entrando por invitación: sólo a la cuenta de la que se invitó. Si esa
    // mesa ya se cerró (aunque haya otra abierta en la misma mesa), no.
    if (inviteSessionId != null && (!session || session.id !== inviteSessionId)) {
      throw new ConflictError(INVITE_CLOSED_MSG, { code: 'INVITE_CLOSED' });
    }
    let isNew = false;
    if (!session) {
      const created = await repo.createSession(tenantId, { branchId, tableId, openedByKind: 'guest' }, conn);
      session = await repo.findSessionById(tenantId, created.id, conn);
      isNew = true;
    }
    if (TERMINAL.has(session.status)) {
      throw new ConflictError('Esta mesa se cerró recién. Volvé a escanear el código.');
    }
    // Mesa "colgada" (saldo sin cobrar y sin actividad): alguien nuevo no
    // entra a la cuenta vieja — antes el próximo cliente veía (y podía
    // pagar) lo del grupo anterior. El mozo la cobra, la cierra o la
    // reactiva si la mesa sigue ocupada.
    if (!isNew) {
      const policy = await housekeeping.getPolicy(tenantId, branchId, conn);
      const idle = await repo.sessionIdleMinutes(tenantId, session.id, conn);
      const branch = await branchRepo.findById(tenantId, branchId, conn);
      // Si ya hay alguien esperando (aviso del QR), sigue esperando aunque la
      // cuenta haya dejado de estar colgada (se cobró, se cargó un pedido…):
      // entra recién cuando el mozo elige «Los mismos» o cierra la cuenta vieja.
      if (isKnock(waiterCalls.get(tenantId, session.id))
          || housekeeping.isStale(session, idle, policy, branch?.timezone)) {
        await knockStale(tenantId, session, conn);
        throw new ConflictError('Esta mesa quedó con una cuenta anterior sin cerrar. Llamá al mozo para que la revise.', { code: 'SESSION_STALE' });
      }
    }

    // Nombre repetido en la misma mesa: no sumar un duplicado silencioso
    // (bug real reportado — "Vicente"/"Vicente"/"Vicente" cargando pedidos
    // por separado, ilegible para el mozo). Si la persona ya confirmó
    // "soy yo" (`claim: true`), reusa ese participante existente en vez de
    // crear uno nuevo — mismo criterio de confianza que ya tiene el QR
    // compartido (cualquiera con el link puede anotar cualquier nombre).
    // 5.15: si este celular trae la llave de alguien que sigue en ESTA mesa,
    // es esa persona (aunque haya vuelto por otro link o se haya cambiado el
    // nombre): se la recupera sin preguntar.
    let mine = null;
    for (const k of [input.claimKey, ...(input.claimKeys ?? [])]) {
      const pid = claimKeyPerson(k, { tenantId, sessionId: session.id });
      const p = pid ? await repo.findParticipant(tenantId, session.id, pid, conn) : null;
      if (p && !p.left_at) { mine = p; break; }
    }
    if (mine) displayName = mine.display_name;
    if (!mine && !typedName) {
      const people = await repo.listParticipants(tenantId, session.id, conn);
      let k = people.filter((p) => !p.left_at).length + 1;
      while (await repo.findActiveParticipantByName(tenantId, session.id, `Persona ${k}`, conn)) k += 1;
      displayName = `Persona ${k}`;
    }
    const existing = mine ?? await repo.findActiveParticipantByName(tenantId, session.id, displayName, conn);
    if (existing && !mine && !input.claim) {
      throw new ConflictError(`Ya hay alguien anotado como "${displayName}" en esta mesa.`, {
        code: 'NAME_TAKEN', details: { displayName },
      });
    }
    let reuse = !!mine || (existing && input.claim);
    if (reuse && !mine && sameDevice) {
      // Otro celular con un nombre que ya está: entra como persona nueva
      // ("Ana 2") y no ve ni toca lo de Ana. Puede cambiarse el nombre.
      reuse = false;
      renamed = true;
      const auto = /^Persona \d+$/.test(displayName);
      let k = 2;
      if (auto) {
        const people = await repo.listParticipants(tenantId, session.id, conn);
        k = people.filter((p) => !p.left_at).length + 1;
      }
      const base = displayName.slice(0, 56); // con " 99" sigue entrando en 60
      const nameFor = (i) => (auto ? `Persona ${i}` : `${base} ${i}`);
      while (await repo.findActiveParticipantByName(tenantId, session.id, nameFor(k), conn)) k += 1;
      displayName = nameFor(k);
    }
    // Tope de personas por QR (5.31 #1): el que llega con la mesa llena
    // espera; al mozo le suena «alguien quiere sumarse». Quien vuelve con su
    // llave o confirma «soy yo» no ocupa un lugar nuevo.
    if (!reuse && !isNew) {
      const cap = await repo.peopleCap(tenantId, session.id, conn);
      assertNotChurning(cap);
      if (cap && cap.present >= cap.max) {
        await knockFull(tenantId, session, cap.max, conn);
        throw new ConflictError('La mesa está completa. Ya le avisamos al mozo para que te sume.', {
          code: 'TABLE_FULL', details: { present: cap.present, max: cap.max },
        });
      }
    }
    const participant = reuse
      ? { id: existing.id, publicId: existing.public_id }
      : await repo.addParticipant(tenantId, session.id, {
          displayName,
          nickname: null,
          seatNo: input.seatNo ?? null,
        }, conn);

    if (isNew) {
      await repo.setTableStatus(tenantId, tableId, 'OCCUPIED', session.id, conn);
      await enqueue(conn, { tenantId, branchId, type: 'TableSessionOpened', payload: { sessionId: session.id, tableId, by: 'guest' } });
    }
    await repo.touchSession(tenantId, session.id, conn);
    if (!reuse) {
      await enqueue(conn, {
        tenantId, branchId, type: 'SessionParticipantJoined',
        payload: { sessionId: session.id, participantId: participant.id, displayName },
      });
    }
    return { session, participant, isNew, reused: !!reuse };
  });

  const participants = await repo.listParticipants(tenantId, result.session.id);
  // 5.14: aviso «Se sumó Juan» a los de la mesa (sólo si es una persona nueva,
  // no quien vuelve con su llave). El local lo puede apagar (tables.join_notice).
  const notice = !result.reused && (await settingsRepo.get(tenantId, 'tables.join_notice', branchId).catch(() => true)) !== false;
  publish({
    tenantId, branchId, topic: 'session',
    event: 'participant_joined',
    data: { sessionId: result.session.public_id, participantCount: participants.filter((p) => !p.left_at).length, displayName,
      participantPublicId: result.participant.publicId, notice },
  });

  const jwt = issueTableSessionToken({
    sessionId: result.session.id,
    sessionPublicId: result.session.public_id,
    tenantId,
    branchId,
    tableId,
    participantId: result.participant.id,
  });

  return {
    token: jwt,
    session: publicSessionView(result.session),
    participant: { id: result.participant.publicId, displayName },
    // Llave de "soy yo" para este celular, y aviso si entró como "Ana 2".
    claimKey: issueClaimKey({ tenantId, sessionId: result.session.id, participantId: result.participant.id }),
    renamed,
    table: { code: row.table_code, name: row.table_name },
    branch: { code: row.branch_code, name: row.branch_name },
    othersPresent: participants.filter((p) => !p.left_at && p.id !== result.participant.id).length,
  };
}

// Oculto por defecto (Fase post-roadmap, pedido en la aceptación): sin fila
// de config (o en false), la mesa sólo ofrece un pedido único. El dueño la
// prende por sucursal (o para toda la empresa dejando branchId null) desde
// Configuración.
async function allowsIndividualPayment(tenantId, branchId) {
  return (await settingsRepo.get(tenantId, 'orders.allow_individual_payment', branchId)) === true;
}

// ---- endpoints con table_session_token (req.tableSession) ----
async function getGuestSession(scope) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s) throw new NotFoundError('Tu sesión de mesa ya no existe.');
  // Bug real reportado: force-close en el panel de staff dejaba la mesa
  // "libre" ahí, pero el comensal que refrescaba seguía viendo la sesión
  // vieja tal cual (esta función nunca miraba el status) — el token seguía
  // siendo válido, así que no había forma de que se enterara. Con esto, el
  // refresh() del frontend recibe un error claro y limpia el token guardado
  // (mismo camino que un 401/404: ver core/table-session.ts).
  if (TERMINAL.has(s.status)) {
    throw new ConflictError('Esta mesa ya se cerró. Si volviste a la mesa, escaneá el código de nuevo.', { code: 'SESSION_CLOSED' });
  }
  const participants = await repo.listParticipants(scope.tenantId, scope.sessionId);
  const table = await repo.findTable(scope.tenantId, s.table_id);
  return {
    session: publicSessionView(s),
    // Mesa actual de la cuenta (el mozo la puede cambiar de mesa).
    table: table ? { code: table.code, name: table.name } : null,
    // "🙋 Llamar al mozo": si hay un llamado pendiente de esta mesa (lo vea
    // quien lo haya hecho), para mostrar "Ya llamaste al mozo".
    waiterCall: (() => { const c = waiterCalls.get(scope.tenantId, scope.sessionId); return isKnock(c) || isFullKnock(c) ? null : waiterCalls.view(c); })(),
    // «🧾 Pedir la cuenta»: "Ya pediste la cuenta" / "Ya vienen con la cuenta".
    billRequest: s.status === 'PAID' ? null : billRequests.view(billRequests.get(scope.tenantId, scope.sessionId)),
    you: scope.participantId,
    allowIndividualPayment: await allowsIndividualPayment(scope.tenantId, scope.branchId),
    // ¿Se puede pagar desde el celular? Si no, la pantalla sólo ofrece pedir la cuenta.
    onlinePayment: await require('../payments/onlinePayments').isAvailable(scope.tenantId),
    participants: participants
      .filter((p) => !p.left_at)
      .map((p) => ({
        id: p.public_id,
        name: p.nickname || p.display_name,
        isYou: p.id === scope.participantId,
        seatNo: p.seat_no,
      })),
  };
}

// Sumar y sacar personas sin fin crea filas nuevas en la base compartida
// (5.31 #1): tope por cuenta de mesa, contando a las que se fueron.
const TABLE_MAX_PEOPLE_EVER = 200;
function assertNotChurning(cap) {
  if (cap && cap.ever >= TABLE_MAX_PEOPLE_EVER) {
    throw new ConflictError('En esta mesa ya se anotaron demasiadas personas. Pedile ayuda al mozo.', { code: 'TOO_MANY_PEOPLE' });
  }
}

async function addGuestParticipant(scope, input) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s || TERMINAL.has(s.status)) throw new ConflictError('La sesión de la mesa ya está cerrada.');
  // 5.15: no se puede anotar a alguien con el nombre de otro que ya está.
  if (await repo.findActiveParticipantByName(scope.tenantId, scope.sessionId, input.displayName)) {
    throw new ConflictError(`Ya hay alguien anotado como "${input.displayName}" en esta mesa. Probá con otro nombre.`, { code: 'NAME_TAKEN', details: { displayName: input.displayName } });
  }
  // Tope de personas (5.31 #1), con la mesa bloqueada como al entrar por QR.
  let full = null;
  const p = await withTransaction(async (conn) => {
    await repo.lockTableRow(scope.tenantId, s.table_id, conn);
    const cap = await repo.peopleCap(scope.tenantId, scope.sessionId, conn);
    assertNotChurning(cap);
    if (cap && cap.present >= cap.max) { full = cap; return null; }
    return repo.addParticipant(scope.tenantId, scope.sessionId, {
      displayName: input.displayName.trim(),
      nickname: null,
      seatNo: input.seatNo ?? null,
    }, conn);
  });
  if (full) {
    await knockFull(scope.tenantId, s, full.max);
    throw new ConflictError('La mesa está completa. Pedile al mozo que sume un lugar.', {
      code: 'TABLE_FULL', details: { present: full.present, max: full.max },
    });
  }
  await repo.touchSession(scope.tenantId, scope.sessionId);
  const participants = await repo.listParticipants(scope.tenantId, scope.sessionId);
  publish({
    tenantId: scope.tenantId, branchId: scope.branchId, topic: 'session',
    event: 'participant_joined',
    data: { sessionId: s.public_id, participantCount: participants.filter((x) => !x.left_at).length, displayName: input.displayName },
  });
  return { id: p.publicId, name: input.displayName };
}

// El comensal se cambia el nombre (5.15: quien entró como "Ana 2" desde
// otro celular). No puede tomar el nombre de otro activo de la mesa.
async function renameSelf(scope, displayName) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s || TERMINAL.has(s.status)) {
    throw new ConflictError('Esta mesa ya se cerró. Si volviste a la mesa, escaneá el código de nuevo.', { code: 'SESSION_CLOSED' });
  }
  // Con la mesa bloqueada (como al entrar): dos personas no quedan con el mismo nombre.
  await withTransaction(async (conn) => {
    await repo.lockTableRow(scope.tenantId, s.table_id, conn);
    const other = await repo.findActiveParticipantByName(scope.tenantId, scope.sessionId, displayName, conn);
    if (other && other.id !== scope.participantId) {
      throw new ConflictError(`Ya hay alguien anotado como "${displayName}" en esta mesa. Probá con otro.`, { code: 'NAME_TAKEN', details: { displayName } });
    }
    await repo.renameParticipant(scope.tenantId, scope.sessionId, scope.participantId, displayName, conn);
  });
  logger.info('guest_renamed', { tenantId: scope.tenantId, sessionId: s.id, participantId: scope.participantId });
  publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'session', event: 'participant_renamed',
    data: { sessionId: s.public_id } });
  return { displayName };
}

// Sacar a alguien de la mesa (agregado de más por error, se fue, etc.) —
// cualquiera de los presentes lo puede hacer, no hay "admin" entre
// comensales. Baja lógica: sus pedidos ya cargados quedan intactos.
// El personal saca a alguien de la mesa (5.14): lo que el comensal ya no
// puede hacer con quien ya pidió. Sus pedidos quedan (baja lógica). Auditado.
async function staffRemoveParticipant(tenantId, sessionId, participantPublicId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (TERMINAL.has(s.status)) throw new ConflictError('Esta mesa ya se cerró.', { code: 'SESSION_CLOSED' });
  const p = await repo.findParticipantByPublicId(tenantId, s.id, participantPublicId);
  if (!p) throw new NotFoundError('Esa persona no está en la mesa.');
  const removed = await repo.removeParticipant(tenantId, s.id, p.id);
  if (removed) {
    await repo.touchSession(tenantId, s.id);
    await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: s.id, action: 'remove_participant', before: { participant: p.display_name } });
    const participants = await repo.listParticipants(tenantId, s.id);
    publish({ tenantId, branchId: s.branch_id, topic: 'session', event: 'participant_left',
      data: { sessionId: s.public_id, participantCount: participants.filter((x) => !x.left_at).length } });
  }
  return { removed };
}

async function removeGuestParticipant(scope, participantPublicId) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s) throw new NotFoundError('Tu sesión de mesa ya no existe.');
  const p = await repo.findParticipantByPublicId(scope.tenantId, scope.sessionId, participantPublicId);
  if (!p) throw new NotFoundError('Ese participante no existe.');
  // Nadie se saca a sí mismo: tu propio table_session_token sigue firmado y
  // válido igual (no se revoca al "quitarte"), así que quedarías actuando
  // como un "fantasma" — tu nombre desaparece de la lista y tu pedido pasa
  // a verse como "Invitado" para el mozo/admin, aunque vos sigas pudiendo
  // pedir desde tu celular sin problema. Si te querés ir de la mesa,
  // simplemente cerrá la página — tu token vence solo.
  if (p.id === scope.participantId) {
    throw new ConflictError('No podés quitarte a vos mismo de la mesa. "Quitar" es para sacar a otra persona.');
  }
  // 5.14 (2026-12-11): un comensal sólo saca a quien entró por error y todavía
  // no pidió nada. Si ya pidió (aunque sea un borrador con algo), lo resuelve
  // el mozo. Así nadie de afuera (p. ej. con una foto del QR) saca a quien está
  // comiendo. El local lo puede apagar (tables.guest_remove_only_without_orders).
  if (p.left_at) return { removed: false }; // ya se había ido
  const onlyWithout = (await settingsRepo.get(scope.tenantId, 'tables.guest_remove_only_without_orders', s.branch_id)) !== false;
  const hasOrdersMsg = () => new ConflictError(`${p.nickname || p.display_name} ya pidió algo. Si hay que sacar a esa persona de la mesa, pedile al mozo.`, { code: 'HAS_ORDERS' });
  if (onlyWithout && await repo.participantHasOrders(scope.tenantId, scope.sessionId, p.id)) throw hasOrdersMsg();
  const removed = await repo.removeParticipant(scope.tenantId, scope.sessionId, p.id, undefined, { onlyWithoutOrders: onlyWithout });
  if (!removed && onlyWithout && await repo.participantHasOrders(scope.tenantId, scope.sessionId, p.id)) throw hasOrdersMsg();
  if (removed) {
    await repo.touchSession(scope.tenantId, scope.sessionId);
    const participants = await repo.listParticipants(scope.tenantId, scope.sessionId);
    publish({
      tenantId: scope.tenantId, branchId: scope.branchId, topic: 'session',
      event: 'participant_left',
      data: { sessionId: s.public_id, participantCount: participants.filter((x) => !x.left_at).length },
    });
  }
  return { removed };
}

async function setOrderMode(scope, mode) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s) throw new NotFoundError('Tu sesión de mesa ya no existe.');
  if (!['OPEN', 'ORDERING'].includes(s.status)) {
    throw new ConflictError('Ya no se puede cambiar el modo de pedido en esta mesa.');
  }
  // Server-side: nunca confiar en que el frontend haya ocultado el botón.
  if (mode === 'INDIVIDUAL' && !(await allowsIndividualPayment(scope.tenantId, scope.branchId))) {
    throw new ForbiddenError('Este local no tiene habilitado el pago individual por mesa.');
  }
  await require('../../db').query(
    `UPDATE table_sessions SET order_mode = :mode WHERE tenant_id = :tenantId AND id = :id`,
    { mode, tenantId: scope.tenantId, id: scope.sessionId }
  );
  publish({ tenantId: scope.tenantId, branchId: scope.branchId, topic: 'session', event: 'order_mode_changed', data: { sessionId: s.public_id, orderMode: mode } });
  return { orderMode: mode };
}

// Mesa colgada y alguien nuevo escanea el QR (pedido del dueño 2026-12-17:
// el cliente quedaba trabado y el mozo no se enteraba). Se avisa como un
// «Mesa N te llama» en Salón, con sonido. Como el celular del cliente vuelve
// a probar solo, el aviso suena una vez cada KNOCK_MS por cuenta (en memoria,
// igual que los llamados). Es sólo para el personal: los celulares de la
// cuenta vieja no lo ven, y si alguno de ellos llama al mozo, su llamado lo
// reemplaza y suena. Nunca cambia la respuesta al comensal (best-effort).
const KNOCK_MS = 10 * 60 * 1000;
const STALE_BY = 'Cliente nuevo por QR: la cuenta anterior sigue abierta';
const staleKnocks = new Map(); // `${tenantId}:${sessionId}` -> ms
let knockNow = () => Date.now();
const isKnock = (c) => !!c && c.by === STALE_BY;
async function knockStale(tenantId, session, conn) {
  try {
    const k = `${tenantId}:${session.id}`;
    const now = knockNow();
    if (now - (staleKnocks.get(k) ?? 0) < KNOCK_MS) return;
    for (const [kk, t] of staleKnocks) if (now - t > KNOCK_MS) staleKnocks.delete(kk);
    if (isFullKnock(waiterCalls.get(tenantId, session.id))) waiterCalls.clear(tenantId, session.id); // la cuenta colgada es lo que hay que resolver
    if (waiterCalls.get(tenantId, session.id)) { staleKnocks.set(k, now); return; } // ya hay un llamado sonando
    const table = await repo.findTable(tenantId, session.table_id, conn);
    waiterCalls.call(tenantId, session.id, STALE_BY);
    staleKnocks.set(k, now);
    publish({ tenantId, branchId: session.branch_id, topic: 'tables', event: 'waiter_called',
      data: { sessionId: session.id, tableId: session.table_id, branchId: session.branch_id, tableCode: table?.code ?? null, by: STALE_BY, newGuest: true } });
  } catch (e) {
    logger.warn('stale_knock_failed', { tenantId, sessionId: session.id, err: e?.message });
  }
}
// Mesa llena (5.31 #1): aviso en Salón con «+ Sumar 1 lugar». Como el
// celular vuelve a probar solo, suena una vez cada KNOCK_MS por cuenta; si
// ya hay un llamado sonando no lo pisa (el mozo igual va a la mesa).
const FULL_BY = 'Mesa completa: alguien quiere sumarse';
const isFullKnock = (c) => !!c && c.by === FULL_BY;
async function knockFull(tenantId, session, max, conn) {
  try {
    const k = `full:${tenantId}:${session.id}`;
    const now = knockNow();
    if (now - (staleKnocks.get(k) ?? 0) < KNOCK_MS) return;
    if (waiterCalls.get(tenantId, session.id)) return; // ya suena algo: el mozo igual va a la mesa
    const table = await repo.findTable(tenantId, session.table_id, conn);
    waiterCalls.call(tenantId, session.id, FULL_BY);
    staleKnocks.set(k, now);
    publish({ tenantId, branchId: session.branch_id, topic: 'tables', event: 'waiter_called',
      data: { sessionId: session.id, tableId: session.table_id, branchId: session.branch_id, tableCode: table?.code ?? null, by: FULL_BY, full: true, max } });
  } catch (e) {
    logger.warn('full_knock_failed', { tenantId, sessionId: session.id, err: e?.message });
  }
}

// «👥 Personas para hoy» / «+ Sumar 1 lugar» (5.31 #1). Vale sólo para esta
// cuenta; no baja de los que ya están. Apaga el aviso de mesa llena.
async function setSessionPeople(tenantId, sessionId, input, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Mesa abierta no encontrada.');
  // Con la mesa bloqueada, igual que al entrar por QR: nadie entra mientras se cambia.
  const r = await withTransaction(async (conn) => {
    await repo.lockTableRow(tenantId, s.table_id, conn);
    const cur = await repo.findSessionById(tenantId, sessionId, conn);
    if (!cur || TERMINAL.has(cur.status)) throw new ConflictError('La mesa ya está cerrada.');
    const cap = await repo.peopleCap(tenantId, sessionId, conn);
    const maxPeople = input.add ? Math.min(99, Math.max(cap.max, cap.present) + input.add) : input.maxPeople;
    if (maxPeople < cap.present) {
      throw new ConflictError(`Ya hay ${cap.present} personas anotadas: no se puede poner menos.`, {
        code: 'PEOPLE_BELOW_PRESENT', details: { present: cap.present },
      });
    }
    await repo.setSessionMaxPeople(tenantId, sessionId, maxPeople, conn);
    return { before: cap.max, maxPeople, present: cap.present };
  });
  await writeAudit({ req, tenantId, branchId: s.branch_id, entityType: 'table_session', entityId: sessionId, action: 'set_people',
    before: { people_max: r.before }, after: { max_people: r.maxPeople } }).catch(() => {});
  staleKnocks.delete(`full:${tenantId}:${sessionId}`);
  if (isFullKnock(waiterCalls.get(tenantId, sessionId))) {
    waiterCalls.clear(tenantId, sessionId);
    publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'waiter_call_cleared', data: { sessionId } });
  }
  publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'session_people',
    data: { sessionId, maxPeople: r.maxPeople } });
  return { sessionId, maxPeople: r.maxPeople, present: r.present };
}

// «Mesa 5: primer pedido por QR. ¿Están sentados?» (5.31 #3, opción 1 del
// dueño 2026-12-19). La decisión se toma con la mesa bloqueada (el mismo
// bloqueo que submitOrder): dos mozos a la vez, o confirmar y rechazar a la
// vez, no se pisan; el segundo ve lo que decidió el primero.
//  - accept: queda anotado quién y cuándo; los pedidos retenidos se mandan
//    por el camino de siempre (submitOrder, atómico e idempotente). Se listan
//    DESPUÉS del commit: lo que el comensal retuvo justo antes también sale.
//  - reject: los retenidos se cancelan (son borradores: sin stock, sin
//    cocina, sin cobro) y la cuenta se cierra; los pases dejan de servir.
// Qué espera al mozo, por persona: «Ana: 2× Café, 1× Tostado». kind: 'open'
// (primer pedido de la mesa) o 'person' (alguien que se sumó después).
async function heldSummary(tenantId, sessionId) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa mesa no existe.');
  const rows = await require('../orders/orders.repository').heldDetail(tenantId, sessionId);
  const byPerson = new Map();
  for (const r of rows) {
    const k = r.participant_id ?? 0;
    if (!byPerson.has(k)) byPerson.set(k, { participant: r.public_id ?? null, name: r.name ?? 'Sin nombre', items: [] });
    byPerson.get(k).items.push({ qty: Number(r.qty), name: r.variant_snapshot ? `${r.name_snapshot} (${r.variant_snapshot})` : r.name_snapshot });
  }
  const kind = s.opened_by_kind === 'guest' && !s.confirmed_at ? 'open' : 'person';
  return { kind, people: [...byPerson.values()] };
}

async function decideQrOpening(tenantId, sessionId, { decision, participant = null, participants = null }, req) {
  const userId = actorOf(req);
  const ordersRepo = require('../orders/orders.repository');
  const done = await retryOnDeadlock(() => withTransaction(async (conn) => {
    const cur = await repo.lockSession(tenantId, sessionId, conn);
    if (!cur) throw new NotFoundError('Esa mesa no existe.');
    if (TERMINAL.has(cur.status)) {
      throw new ConflictError('Esta mesa ya se cerró (quizás otro mozo la rechazó).', { code: 'SESSION_CLOSED' });
    }
    if (cur.confirmed_at || cur.opened_by_kind !== 'guest') {
      if (decision === 'accept') {
        // Sólo pasan las personas que el mozo tenía en pantalla (si mandó la
        // lista): quien se sumó después sigue esperando y vuelve a sonar.
        let only = null;
        if (Array.isArray(participants)) {
          only = [];
          for (const pub of participants) {
            const p = await repo.findParticipantByPublicId(tenantId, sessionId, pub, conn);
            if (p && !p.left_at) only.push(p.id);
          }
        }
        await ordersRepo.approveHeldPeople(tenantId, sessionId, only, conn);
        return { cur, already: true, only };
      }
      // Mesa confirmada: «No es de la mesa» saca sólo a esa persona (nivel
      // «Confirmar cada persona nueva»). Nunca a quien ya consumió.
      if (!participant) {
        throw new ConflictError('Esta mesa ya está confirmada: no se puede rechazar. Si no hay nadie, usá «Cerrar mesa».', { code: 'ALREADY_CONFIRMED' });
      }
      const p = await repo.findParticipantByPublicId(tenantId, sessionId, participant, conn);
      if (!p || p.left_at) throw new NotFoundError('Esa persona ya no está en la mesa.');
      const held = await ordersRepo.listHeldOrdersOf(tenantId, sessionId, p.id, conn);
      if (!held.length || await ordersRepo.personApproved(tenantId, sessionId, p.id, conn)) {
        throw new ConflictError('Esa persona no tiene un pedido esperando: no se puede sacar así. Usá «quitar de la mesa».', { code: 'NOTHING_TO_REJECT' });
      }
      const theirs = await ordersRepo.listOpenDraftsOf(tenantId, sessionId, p.id, conn);
      for (const id of theirs) {
        const o = await ordersRepo.lockOrder(tenantId, id, conn);
        await ordersRepo.recordEvent(tenantId, id, o.status, 'CANCELLED', { actorKind: 'staff', actorId: userId, reason: 'qr_person_rejected' }, conn);
        await ordersRepo.updateOrderStatus(tenantId, id, 'CANCELLED', { cancelled_at: 'now' }, conn);
      }
      await repo.removeParticipant(tenantId, sessionId, p.id, conn);
      return { cur, person: { id: p.id, name: p.display_name }, cancelled: theirs };
    }
    if (decision === 'accept') {
      await repo.confirmSession(tenantId, sessionId, userId, conn);
      return { cur };
    }
    // «No hay nadie» es sólo para un primer pedido retenido: nunca cierra una
    // mesa con consumo o con algo pagado (eso es Cerrar mesa / Cierre forzado).
    const held = await ordersRepo.listHeldOrders(tenantId, sessionId, conn);
    if (!held.length || Number(cur.paid_amount) > 0 || Number(cur.total_amount) > 0
        || await ordersRepo.hasConsumedOrders(tenantId, sessionId, conn)) {
      throw new ConflictError('Esta mesa no tiene un primer pedido esperando: no se puede rechazar. Si no hay nadie, usá «Cerrar mesa» o el cierre forzado.', { code: 'NOTHING_TO_REJECT' });
    }
    for (const id of held) {
      const o = await ordersRepo.lockOrder(tenantId, id, conn);
      await ordersRepo.recordEvent(tenantId, id, o.status, 'CANCELLED', { actorKind: 'staff', actorId: userId, reason: 'qr_opening_rejected' }, conn);
      await ordersRepo.updateOrderStatus(tenantId, id, 'CANCELLED', { cancelled_at: 'now' }, conn);
    }
    const reason = 'Rechazada por el mozo: no había nadie en la mesa';
    const target = canTransition(cur.status, 'ABANDONED') ? 'ABANDONED' : 'FORCE_CLOSED';
    await repo.setSessionStatus(tenantId, sessionId, target, { closeReason: reason, closed: true }, conn);
    await repo.setTableStatus(tenantId, cur.table_id, 'FREE', null, conn);
    await enqueue(conn, { tenantId, branchId: cur.branch_id, type: 'TableSessionClosed', payload: { sessionId, reason: 'qr_opening_rejected' } });
    return { cur, cancelled: held, reason };
  }));
  const { cur } = done;
  const ordersSvc = require('../orders/orders.service');
  const actor = { kind: 'staff', actorId: userId, req };
  if (done.person) {
    await writeAudit({ req, tenantId, branchId: cur.branch_id, entityType: 'table_session', entityId: sessionId, action: 'qr_person_reject',
      before: { participant: done.person.name }, after: { cancelled_orders: done.cancelled } });
    const participants = await repo.listParticipants(tenantId, sessionId);
    publish({ tenantId, branchId: cur.branch_id, topic: 'session', event: 'participant_left',
      data: { sessionId: cur.public_id, participantCount: participants.filter((x) => !x.left_at).length } });
    publish({ tenantId, branchId: cur.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, confirmed: true } });
    return { decision, already: false, person: done.person.name, cancelled: done.cancelled, submitted: [], skipped: [] };
  }
  // Ya confirmada: se manda lo que esté retenido (personas nuevas, o lo que
  // haya quedado) y, si salió algo, queda registrado quién lo aprobó.
  if (done.already) {
    const r = await ordersSvc.releaseHeldOrders(tenantId, sessionId, actor, { participantIds: done.only });
    if (r.submitted.length) {
      await writeAudit({ req, tenantId, branchId: cur.branch_id, entityType: 'table_session', entityId: sessionId, action: 'qr_person_accept',
        after: { confirmed_by: userId, orders: r.submitted } });
      publish({ tenantId, branchId: cur.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, confirmed: true } });
    }
    return { decision, already: true, ...r };
  }
  await writeAudit({ req, tenantId, branchId: cur.branch_id, entityType: 'table_session', entityId: sessionId,
    action: decision === 'accept' ? 'qr_opening_accept' : 'qr_opening_reject',
    after: decision === 'accept' ? { confirmed_by: userId } : { cancelled_orders: done.cancelled }, reason: done.reason ?? null });
  if (decision === 'reject') {
    waiterCalls.clear(tenantId, sessionId);
    publish({ tenantId, branchId: cur.branch_id, topic: 'tables', event: 'session_closed', data: { sessionId, tableId: cur.table_id } });
    publishGuestClosed(tenantId, cur);
    return { decision, already: false, cancelled: done.cancelled, submitted: [], skipped: [] };
  }
  const { submitted, skipped } = await ordersSvc.releaseHeldOrders(tenantId, sessionId, actor);
  publish({ tenantId, branchId: cur.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId, confirmed: true } });
  return { decision, already: false, submitted, skipped };
}

function _resetKnocksForTests(clock) { staleKnocks.clear(); knockNow = clock || (() => Date.now()); }

// "🙋 Llamar al mozo" (pedido del dueño 2026-12-07, personas mayores). El
// comensal toca el botón; en Salón aparece "Mesa 5 te llama" con sonido
// hasta que el mozo toca "Ya voy". Si ya había un llamado pendiente no se
// repite (tocar varias veces no hace sonar de nuevo). Sin tabla nueva: ver
// waiterCalls.js.
async function callWaiter(scope) {
  const s = await repo.findSessionById(scope.tenantId, scope.sessionId);
  if (!s || TERMINAL.has(s.status)) {
    throw new ConflictError('Esta mesa ya se cerró. Si volviste a la mesa, escaneá el código de nuevo.', { code: 'SESSION_CLOSED' });
  }
  const p = await repo.findParticipant(scope.tenantId, scope.sessionId, scope.participantId);
  const by = p ? (p.nickname || p.display_name) : null;
  { const cur = waiterCalls.get(scope.tenantId, s.id); if (isKnock(cur) || isFullKnock(cur)) waiterCalls.clear(scope.tenantId, s.id); } // su llamado reemplaza el aviso del QR
  const { call, isNew } = waiterCalls.call(scope.tenantId, s.id, by);
  if (isNew) {
    const table = await repo.findTable(scope.tenantId, s.table_id);
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'tables', event: 'waiter_called',
      data: { sessionId: s.id, tableId: s.table_id, tableCode: table?.code ?? null, by } });
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'session', event: 'waiter_call',
      data: { sessionId: s.public_id, pending: true } });
  }
  return { waiterCall: waiterCalls.view(call), already: !isNew };
}

/** El mozo atendió el llamado ("Ya voy"). Si no había, no pasa nada. */
async function clearWaiterCall(tenantId, sessionId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  // Quien va a la mesa queda como su mozo si no tenía. Salvo con el aviso del
  // QR en una mesa colgada: anotar el mozo cuenta como movimiento (la columna
  // last_activity_at se actualiza sola) y dejaba entrar al cliente nuevo a la
  // cuenta vieja antes de que el mozo eligiera (visto por el dueño 2026-12-17).
  // El aviso del QR tampoco se apaga con «Ya voy»: el mozo tiene que elegir
  // («Los mismos» = reactivar) o cerrar la cuenta vieja.
  if (isKnock(waiterCalls.get(tenantId, s.id))) return { waiterCall: waiterCalls.view(waiterCalls.get(tenantId, s.id)) };
  if (!TERMINAL.has(s.status)) await repo.claimWaiterIfEmpty(tenantId, s.id, actorOf(req));
  staleKnocks.delete(`full:${tenantId}:${s.id}`); // si sigue llena, el próximo intento vuelve a avisar
  if (waiterCalls.clear(tenantId, s.id)) {
    publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'waiter_call_cleared', data: { sessionId: s.id } });
    publish({ tenantId, branchId: s.branch_id, topic: 'session', event: 'waiter_call', data: { sessionId: s.public_id, pending: false } });
  }
  return { waiterCall: null };
}

// «🧾 Pedir la cuenta» (Fase 1, autorizada 2026-12-10). Aviso al personal,
// separado del llamado: no cobra ni cambia la mesa. Ver billRequests.js.
async function openSessionOr409(tenantId, sessionId) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s || TERMINAL.has(s.status)) {
    throw new ConflictError('Esta mesa ya se cerró. Si volviste a la mesa, escaneá el código de nuevo.', { code: 'SESSION_CLOSED' });
  }
  return s;
}
// «No lo conozco» (5.14): un comensal avisa al personal que alguien que se
// sumó a su mesa no es del grupo (p. ej. entró con una foto del QR). Sólo
// avisa: lo resuelve el mozo ("quitar de la mesa"). Un aviso por persona.
const reported = new Map(); // `${tenantId}:${sessionId}:${participantId}` -> ms
async function reportUnknownGuest(scope, participantPublicId) {
  const s = await openSessionOr409(scope.tenantId, scope.sessionId);
  const p = await repo.findParticipantByPublicId(scope.tenantId, s.id, participantPublicId);
  if (!p || p.left_at) throw new NotFoundError('Esa persona ya no está en la mesa.');
  if (p.id === scope.participantId) throw new ConflictError('No podés avisar sobre vos mismo.');
  const k = `${scope.tenantId}:${s.id}:${p.id}`;
  const now = Date.now();
  for (const [kk, v] of reported) if (now - v.at > 2 * 60 * 60 * 1000) reported.delete(kk); // limpieza
  if (reported.size > 5000) reported.clear(); // tope de memoria
  if (reported.has(k)) return { already: true };
  // Tope: hasta 3 avisos por mesa y por persona que avisa en 2 h (que nadie
  // haga sonar al personal sin parar sumando y denunciando gente).
  let perTable = 0; let perReporter = 0;
  for (const v of reported.values()) {
    if (v.table === `${scope.tenantId}:${s.id}`) perTable += 1;
    if (v.by === `${scope.tenantId}:${s.id}:${scope.participantId}`) perReporter += 1;
  }
  if (perTable >= 3 || perReporter >= 3) return { already: true };
  const me = await repo.findParticipant(scope.tenantId, s.id, scope.participantId);
  const table = await repo.findTable(scope.tenantId, s.table_id);
  publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'tables', event: 'unknown_guest',
    data: { sessionId: s.id, tableCode: table?.code ?? null, name: p.nickname || p.display_name, by: me ? (me.nickname || me.display_name) : null, branchId: s.branch_id } });
  reported.set(k, { at: now, table: `${scope.tenantId}:${s.id}`, by: `${scope.tenantId}:${s.id}:${scope.participantId}` });
  logger.info('unknown_guest_reported', { tenantId: scope.tenantId, sessionId: s.id, participantId: p.id });
  return { already: false };
}

async function requestBill(scope) {
  const s = await openSessionOr409(scope.tenantId, scope.sessionId);
  const p = await repo.findParticipant(scope.tenantId, scope.sessionId, scope.participantId);
  const by = p ? (p.nickname || p.display_name) : null;
  const { bill, isNew, cooldown } = billRequests.request(scope.tenantId, s.id, { by, participantId: scope.participantId });
  if (isNew) {
    const table = await repo.findTable(scope.tenantId, s.table_id);
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'tables', event: 'bill_requested',
      data: { sessionId: s.id, tableId: s.table_id, tableCode: table?.code ?? null, by } });
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'session', event: 'bill_request',
      data: { sessionId: s.public_id, pending: true } });
  }
  return { billRequest: billRequests.view(bill), already: !isNew && !cooldown, cooldown };
}
/** "Ya no, gracias": sólo quien la pidió y antes de que la atiendan. */
async function cancelBillRequest(scope) {
  const s = await openSessionOr409(scope.tenantId, scope.sessionId);
  const r = billRequests.cancel(scope.tenantId, s.id, scope.participantId);
  if (r === 'not_mine') throw new ForbiddenError('La cuenta la pidió otra persona de la mesa.');
  if (r === 'acked') throw new ConflictError('Ya vienen con la cuenta.', { code: 'BILL_ACKED' });
  if (r === 'ok') {
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'tables', event: 'bill_request_cancelled', data: { sessionId: s.id } });
    publish({ tenantId: scope.tenantId, branchId: s.branch_id, topic: 'session', event: 'bill_request', data: { sessionId: s.public_id, pending: false } });
  }
  return { billRequest: null };
}
/** El personal la atiende: queda "atendida" (no se borra). No asigna mozo. */
async function ackBillRequest(tenantId, sessionId, req) {
  const s = await repo.findSessionById(tenantId, sessionId);
  if (!s) throw new NotFoundError('Esa sesión no existe.');
  if (billRequests.ack(tenantId, s.id)) {
    // Rastro de quién la atendió (sólo el id de usuario, sin escribir en la base).
    logger.info('bill_request_acked', { tenantId, sessionId: s.id, userId: actorOf(req) });
    publish({ tenantId, branchId: s.branch_id, topic: 'tables', event: 'bill_request_acked', data: { sessionId: s.id } });
    publish({ tenantId, branchId: s.branch_id, topic: 'session', event: 'bill_request', data: { sessionId: s.public_id, pending: false, acked: true } });
  }
  return { billRequest: billRequests.view(billRequests.get(tenantId, s.id)) };
}

module.exports = {
  claimSession, listStaff,
  renameSelf, staffRemoveParticipant, reportUnknownGuest,
  requestBill, cancelBillRequest, ackBillRequest,
  callWaiter, clearWaiterCall, _resetKnocksForTests,
  listTables, getTable, createTable, updateTable, deleteTable, rotateQr,
  openSessionFromSalon, listOpenSessions, listStaleSessions, reactivateSession, autoFinishSession, runHousekeeping,
  staffSessionView, assignWaiter, setSessionPeople, joinTable, unjoinTable, decideQrOpening, heldSummary, closeSession, forceCloseSession, moveSession,
  resolveQr, startSession, getGuestSession, createInvite, resolveInvite, startSessionByInvite, addGuestParticipant, removeGuestParticipant, setOrderMode,
  publicSessionView,
  // Qué clase de llamado es (los usa la campanita, modules/notices)
  isKnock, isFullKnock,
};
