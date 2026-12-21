// Confirmación del mozo para el primer pedido de una mesa abierta por QR
// (KNOWN_ISSUES 5.31 #3, opción 1 elegida por el dueño 2026-12-19). Con el QR
// fijo, alguien desde la casa podía abrir una mesa libre y mandar pedidos a
// la cocina. Ahora el primer pedido de una cuenta abierta por QR queda
// «esperando al mozo» (sigue siendo un borrador: no va a cocina, no reserva
// stock y no entra en el cobro) hasta que el mozo confirma que están sentados.
// Confirmado: se manda por el camino de siempre y lo que sigue va directo.
// Rechazado: se cancela y la mesa se cierra (los pases dejan de servir).
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const settingsRepo = require('../src/modules/platform/settings.repository');

const { ok: STAFF, skip: SKIP_STAFF } = integrationEnv();
const T = 998321;
const T2 = 998322;
const UIDS = { mozo: 'test-confirma-mozo', ver: 'test-confirma-ver', otra: 'test-confirma-otra' };
const H = {};
const guest = { kind: 'guest', actorId: null };
const ctx = {};
let srv;
let n = 0;

before(async () => {
  srv = await startTestServer();
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Confirma', 'confirma-test']);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Otra', 'confirma-otra']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  await db.query("DELETE FROM app_users WHERE firebase_uid = 'test-confirma-mozo-db'");
  const [u] = await db.query("INSERT INTO app_users (firebase_uid, email, display_name, tenant_id) VALUES ('test-confirma-mozo-db', 'mozo-db@confirma.invalid', 'Mozo Uno', ?)", [T]);
  ctx.someUser = u.insertId;
  if (STAFF) {
    H.mozo = await getTestAuthHeaders(UIDS.mozo, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:open_session'] });
    H.ver = await getTestAuthHeaders(UIDS.ver, { isSuperadmin: false, tenantId: T, permissions: ['tables:view'] });
    H.otra = await getTestAuthHeaders(UIDS.otra, { isSuperadmin: false, tenantId: T2, permissions: ['tables:view', 'tables:open_session'] });
  }
});
beforeEach(async () => { await settingsRepo.set(T, 'tables.confirm_first_qr_order', true); });
after(async () => {
  if (STAFF) for (const u of Object.values(UIDS)) await deleteTestUser(u).catch(() => {});
  for (const t of [T, T2]) await resetTenant(t);
  await srv.close();
  await db.end().catch(() => {});
});

async function mesaQr() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)', [T, ctx.branchId, `C${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  return { qr, tableId: t.insertId, sessionId: sess.id, participantId: part.id, token: started.token };
}
async function borrador(s, actor = guest) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, actor);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, actor);
  return o.id;
}
const pedido = async (id) => (await db.query('SELECT status, held_at, payment_status FROM orders WHERE id = ?', [id]))[0][0];
const tickets = async (id) => Number((await db.query('SELECT COUNT(*) AS c FROM kitchen_tickets WHERE order_id = ?', [id]))[0][0].c);
const sesion = async (id) => (await db.query('SELECT status, total_amount, confirmed_at, confirmed_by, close_reason FROM table_sessions WHERE id = ?', [id]))[0][0];
const enSalon = async (id) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === id);
const auditoria = async (id, action) => (await db.query(
  "SELECT actor_user_id, action, created_at FROM audit_log WHERE tenant_id = ? AND entity_type = 'table_session' AND entity_id = ? AND action = ?", [T, id, action]))[0];
const mozoReq = (id = null) => ({ appUser: id ? { id } : null });

test('el primer pedido por QR queda esperando al mozo: no va a cocina ni entra en la cuenta', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  const r = await orderSvc.submitOrder(T, o, guest);
  assert.equal(r.held, true);
  const p = await pedido(o);
  assert.equal(p.status, 'DRAFT', 'sigue como borrador');
  assert.ok(p.held_at, 'marcado «esperando al mozo»');
  assert.equal(await tickets(o), 0, 'la cocina no lo ve');
  assert.equal((await sesion(s.sessionId)).total_amount, '0.00', 'no entra en el cobro');
  const v = await enSalon(s.sessionId);
  assert.equal(v.held_count, 1, 'el mozo ve «primer pedido por QR»');
  assert.equal(v.draft_count, 0, 'no se cuenta como «sin mandar»');
  const mine = (await orderSvc.listGuestOrders({ tenantId: T, branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId })).mine;
  assert.equal(mine.find((x) => x.id === o).held, true, 'el cliente ve «esperando al mozo»');
});

test('mandarlo dos veces no duplica nada', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await orderSvc.submitOrder(T, o, guest);
  await orderSvc.submitAllDraftsInSession(T, s.sessionId, guest);
  assert.equal(await tickets(o), 0);
  assert.equal((await enSalon(s.sessionId)).held_count, 1);
});

test('el mozo confirma: el pedido va a cocina, queda registrado quién y cuándo, y lo que sigue va directo', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  const r = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq(ctx.someUser));
  assert.deepEqual(r.submitted, [o]);
  assert.equal((await pedido(o)).status, 'QUEUED');
  assert.equal(await tickets(o), 1);
  const ses = await sesion(s.sessionId);
  assert.ok(ses.confirmed_at, 'cuándo');
  assert.equal(ses.confirmed_by, ctx.someUser, 'quién');
  assert.equal(ses.total_amount, '1000.00', 'ahora sí entra en la cuenta');
  const a = await auditoria(s.sessionId, 'qr_opening_accept');
  assert.equal(a.length, 1, 'decisión auditada');
  assert.equal(a[0].actor_user_id, ctx.someUser);
  const o2 = await borrador(s);
  const r2 = await orderSvc.submitOrder(T, o2, guest);
  assert.ok(!r2.held, 'el segundo pedido va directo');
  assert.equal((await pedido(o2)).status, 'QUEUED');
  assert.equal((await enSalon(s.sessionId)).held_count, 0);
});

test('confirmar dos veces (o dos mozos a la vez) no duplica tickets', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  const rs = await Promise.all([
    tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()),
    tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()),
  ]);
  assert.equal(rs.filter((x) => x.already).length, 1, 'uno decide, el otro ve que ya estaba');
  assert.equal(await tickets(o), 1);
  const again = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
  assert.equal(again.already, true);
  assert.equal(await tickets(o), 1);
  assert.equal((await auditoria(s.sessionId, 'qr_opening_accept')).length, 1, 'se audita una sola vez');
});

test('el mozo rechaza: no va a cocina, la mesa se cierra y el pase deja de servir', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject' }, mozoReq(ctx.someUser));
  assert.equal((await pedido(o)).status, 'CANCELLED');
  assert.equal(await tickets(o), 0);
  const ses = await sesion(s.sessionId);
  assert.equal(ses.status, 'ABANDONED');
  assert.match(ses.close_reason, /mozo/i);
  assert.equal((await db.query('SELECT status FROM tables WHERE id = ?', [s.tableId]))[0][0].status, 'FREE');
  assert.equal((await auditoria(s.sessionId, 'qr_opening_reject')).length, 1);
  await assert.rejects(() => tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject' }, mozoReq()), (e) => e.status === 409);
  await assert.rejects(() => tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()), (e) => e.status === 409);
  await assert.rejects(() => orderSvc.submitOrder(T, o, guest), (e) => e.status === 409);
  const res = await fetch(`${srv.baseUrl}/api/session/`, { headers: { Authorization: `Bearer ${s.token}` } });
  assert.notEqual(res.status, 200, 'el pase de una mesa rechazada no ve nada');
});

test('confirmar y rechazar a la vez: gana uno solo y queda coherente', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  const rs = await Promise.allSettled([
    tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()),
    tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject' }, mozoReq()),
  ]);
  assert.equal(rs.filter((x) => x.status === 'fulfilled').length, 1, 'el segundo recibe 409');
  const st = (await pedido(o)).status;
  const ses = await sesion(s.sessionId);
  if (st === 'QUEUED') { assert.equal(await tickets(o), 1); assert.ok(ses.confirmed_at); assert.notEqual(ses.status, 'ABANDONED'); }
  else { assert.equal(st, 'CANCELLED'); assert.equal(await tickets(o), 0); assert.equal(ses.status, 'ABANDONED'); }
});

test('el cliente manda otro pedido justo mientras el mozo confirma: no queda ninguno trabado', async () => {
  const s = await mesaQr();
  const o1 = await borrador(s);
  await orderSvc.submitOrder(T, o1, guest);
  const o2 = await borrador(s);
  await Promise.all([
    orderSvc.submitOrder(T, o2, guest),
    tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()),
  ]);
  // Si el envío llegó antes del commit de la confirmación quedó retenido y la
  // confirmación (que lista después de su commit) lo mandó; si llegó después, fue directo.
  for (const o of [o1, o2]) {
    assert.equal((await pedido(o)).status, 'QUEUED');
    assert.equal(await tickets(o), 1);
  }
  assert.equal((await enSalon(s.sessionId)).held_count, 0);
});

test('mesa abierta por el mozo, o pedido cargado por el mozo: va directo', async () => {
  // Abierta desde Salón.
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)', [T, ctx.branchId, `C${n}`]);
  const opened = await tablesSvc.openSessionFromSalon(T, { branchId: ctx.branchId, tableId: t.insertId }, mozoReq());
  const sid = opened.id;
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sid, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  assert.ok(!(await orderSvc.submitOrder(T, o.id, guest)).held);
  // Abierta por QR, pero el pedido lo manda el mozo (está en la mesa): confirma.
  const s = await mesaQr();
  const o2 = await borrador(s);
  const staffKind = { kind: 'staff', actorId: ctx.someUser };
  assert.ok(!(await orderSvc.submitOrder(T, o2, staffKind)).held);
  assert.equal((await pedido(o2)).status, 'QUEUED');
  assert.ok((await sesion(s.sessionId)).confirmed_at, 'la mesa queda confirmada');
});

test('el mozo manda el pedido retenido desde la mesa: también confirma', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await orderSvc.submitOrder(T, o, { kind: 'staff', actorId: null });
  assert.equal((await pedido(o)).status, 'QUEUED');
  assert.equal((await enSalon(s.sessionId)).held_count, 0);
});

test('mesas que ya tenían consumo antes de esto, o el local que lo apaga: van directo', async () => {
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', false);
  const s = await mesaQr();
  const o = await borrador(s);
  assert.ok(!(await orderSvc.submitOrder(T, o, guest)).held, 'apagado: directo');
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', true);
  const o2 = await borrador(s);
  assert.ok(!(await orderSvc.submitOrder(T, o2, guest)).held, 'ya tenía consumo: directo');
});

test('mientras espera, el cobro no lo toca y después se cobra completo', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  const paySvc = require('../src/modules/payments/payments.service');
  assert.equal(Number((await paySvc.getSessionBalance(T, s.sessionId)).remaining), 0);
  await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
  assert.equal(Number((await paySvc.getSessionBalance(T, s.sessionId)).remaining), 1000);
  assert.equal((await pedido(o)).payment_status, 'UNPAID');
});

test('decisión: sólo «accept» o «reject»', () => {
  const schema = require('../src/modules/tables/tables.schema');
  assert.equal(schema.qrOpening.parse({ decision: 'accept' }).decision, 'accept');
  for (const bad of [{}, { decision: 'ok' }, { decision: '' }]) assert.throws(() => schema.qrOpening.parse(bad));
});

test('desde afuera: sin pase ni permiso no se ve ni se decide nada', { skip: SKIP_STAFF }, async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  const url = `${srv.baseUrl}/api/tables/sessions/${s.sessionId}/qr-opening`;
  const post = (h, body = { decision: 'accept' }) => fetch(url, { method: 'POST', headers: { ...(h || {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(null)).status, 401, 'sin sesión de personal');
  assert.equal((await fetch(`${srv.baseUrl}/api/session/`)).status, 401, 'sin pase de mesa');
  assert.equal((await fetch(`${srv.baseUrl}/api/tables/sessions/open?branchId=${ctx.branchId}`)).status, 401);
  assert.equal((await fetch(`${srv.baseUrl}/api/session/orders`, { headers: { Authorization: 'Bearer basura' } })).status, 401);
  assert.equal((await post(H.ver)).status, 403, 'mirar el salón no alcanza para decidir');
  assert.equal((await post(H.otra)).status, 404, 'otra empresa no la encuentra');
  assert.equal((await post(H.mozo, { decision: 'x' })).status, 422, 'dato inválido');
  assert.equal(await tickets(o), 0, 'nada de eso la mandó a cocina');
  const ok = await post(H.mozo);
  assert.equal(ok.status, 200);
  assert.equal(await tickets(o), 1);
  // Otra mesa (otro pase) no ve los pedidos de ésta.
  const otra = await mesaQr();
  const res = await fetch(`${srv.baseUrl}/api/session/orders`, { headers: { Authorization: `Bearer ${otra.token}` } });
  const body = await res.json();
  assert.ok(!JSON.stringify(body).includes(`"id":${o},`), 'un pase de otra mesa no ve este pedido');
});

// ---- Arreglos de las revisiones independientes (auditor y seguridad, 2026-12-21)
test('«No hay nadie» no sirve para cerrar una mesa con consumo o sin pedido retenido', async () => {
  // Mesa abierta por QR con el local apagado: consume y queda sin confirmar.
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', false);
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', true);
  await assert.rejects(() => tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject' }, mozoReq()), (e) => e.status === 409);
  assert.equal((await pedido(o)).status, 'QUEUED', 'el pedido sigue en cocina');
  assert.notEqual((await sesion(s.sessionId)).status, 'ABANDONED', 'la mesa con saldo no se cierra');
  // Mesa recién abierta sin nada retenido: tampoco.
  const s2 = await mesaQr();
  await assert.rejects(() => tablesSvc.decideQrOpening(T, s2.sessionId, { decision: 'reject' }, mozoReq()), (e) => e.status === 409);
});

test('si al confirmar se agotó algo, el pedido no queda «esperando al mozo» para siempre', async () => {
  const [[cat]] = await db.query('SELECT category_id FROM products WHERE tenant_id = ? AND code = ?', [T, 'cafe']);
  await db.query("INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty) VALUES (?, ?, 'medialuna', 'Medialuna', '500.00', 1, 1)", [T, cat.category_id]);
  const s = await mesaQr();
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'medialuna', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await db.query("UPDATE products SET stock_qty = 0 WHERE tenant_id = ? AND code = 'medialuna'", [T]);
  const r = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
  assert.equal(r.skipped.length, 1);
  assert.equal((await enSalon(s.sessionId)).held_count, 0, 'el salón no sigue preguntando');
  const mine = (await orderSvc.listGuestOrders({ tenantId: T, branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId })).mine;
  assert.equal(mine.find((x) => x.id === o.id).held, false, 'el cliente ve el pedido para corregir, no «esperando»');
  // Con stock de nuevo, lo vuelve a mandar y va directo.
  await db.query("UPDATE products SET stock_qty = 5 WHERE tenant_id = ? AND code = 'medialuna'", [T]);
  assert.ok(!(await orderSvc.submitOrder(T, o.id, guest)).held);
});

test('el mozo carga otro pedido en una mesa con dos retenidos: salen los tres y queda auditado', async () => {
  const s = await mesaQr();
  const a = await borrador(s);
  await orderSvc.submitOrder(T, a, guest);
  const b = await tablesSvc.startSession(s.qr, { displayName: 'Beto' }, {});
  const [[pb]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [b.participant.id]);
  const ob = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: pb.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, ob.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, ob.id, guest);
  assert.equal((await enSalon(s.sessionId)).held_count, 2);
  const staffKind = { kind: 'staff', actorId: ctx.someUser, req: mozoReq(ctx.someUser) };
  const om = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, channel: 'TABLE' }, staffKind);
  await orderSvc.addItem(T, om.id, { productCode: 'cafe', qty: 1 }, staffKind);
  await orderSvc.submitOrder(T, om.id, staffKind);
  for (const id of [a, ob.id, om.id]) assert.equal((await pedido(id)).status, 'QUEUED');
  assert.equal((await enSalon(s.sessionId)).held_count, 0);
  const au = await auditoria(s.sessionId, 'qr_opening_accept');
  assert.equal(au.length, 1, 'la confirmación por cargar un pedido también queda registrada');
  assert.equal(au[0].actor_user_id, ctx.someUser);
});

test('el cliente no puede cambiar ni cancelar lo que ya mandó mientras espera al mozo', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await assert.rejects(() => orderSvc.addItem(T, o, { productCode: 'cafe', qty: 1 }, guest), (e) => e.code === 'ORDER_HELD');
  await assert.rejects(() => orderSvc.cancelOrder(T, o, {}, guest), (e) => e.code === 'ORDER_HELD');
  assert.equal((await pedido(o)).status, 'DRAFT');
});

// ---- Nivel «Confirmar cada persona nueva» y «qué pidió cada uno» en el aviso (dueño, 2026-12-21)
async function sumarPersona(s, name) {
  const r = await tablesSvc.startSession(s.qr, { displayName: name }, {});
  const [[p]] = await db.query('SELECT id, public_id FROM session_participants WHERE public_id = ?', [r.participant.id]);
  return { ...s, participantId: p.id, publicId: p.public_id, token: r.token };
}
async function mesaConfirmada() {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.submitOrder(T, o, guest);
  await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
  return s;
}

test('el aviso dice qué pidió cada uno', async () => {
  const s = await mesaQr();
  const o = await borrador(s);
  await orderSvc.addItem(T, o, { productCode: 'cafe', qty: 2 }, guest);
  await orderSvc.submitOrder(T, o, guest);
  const v = await enSalon(s.sessionId);
  assert.equal(v.held_kind, 'open');
  assert.equal(v.held.length, 1);
  assert.match(v.held[0].name, /^Cli/);
  assert.deepEqual(v.held[0].items.map((i) => `${i.qty}× ${i.name}`), ['1× Café', '2× Café'], 'cada renglón como lo cargó');
  assert.deepEqual(await tablesSvc.heldSummary(T, s.sessionId), { kind: 'open', people: v.held });
});

test('cada persona nueva: con el nivel apagado (de fábrica) el que se suma pide directo', async () => {
  const s = await mesaConfirmada();
  const nuevo = await sumarPersona(s, 'Nuevo');
  const o = await borrador(nuevo);
  assert.ok(!(await orderSvc.submitOrder(T, o, guest)).held);
});

test('cada persona nueva: el que se suma después espera al mozo; los que estaban, no', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaQr();
    const ana = await sumarPersona(s, 'Ana'); // estaba antes de confirmar la mesa
    const o0 = await borrador(s);
    await orderSvc.submitOrder(T, o0, guest);
    await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
    const oa = await borrador(ana);
    assert.ok(!(await orderSvc.submitOrder(T, oa, guest)).held, 'Ana estaba cuando se confirmó: directo');
    const beto = await sumarPersona(s, 'Beto');
    const ob = await borrador(beto);
    assert.equal((await orderSvc.submitOrder(T, ob, guest)).held, true, 'Beto se sumó después: espera');
    assert.equal(await tickets(ob), 0);
    const v = await enSalon(s.sessionId);
    assert.equal(v.held_kind, 'person');
    assert.deepEqual(v.held.map((h) => h.name), ['Beto']);
    const r = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq(ctx.someUser));
    assert.deepEqual(r.submitted, [ob]);
    assert.equal((await pedido(ob)).status, 'QUEUED');
    assert.equal((await auditoria(s.sessionId, 'qr_person_accept')).length, 1, 'queda registrado');
    const ob2 = await borrador(beto);
    assert.ok(!(await orderSvc.submitOrder(T, ob2, guest)).held, 'el segundo de Beto va directo');
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: «No es de la mesa» saca sólo a esa persona y cancela lo suyo', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const intruso = await sumarPersona(s, 'Intruso');
    const oi = await borrador(intruso);
    await orderSvc.submitOrder(T, oi, guest);
    await assert.rejects(() => tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject' }, mozoReq()), (e) => e.status === 409, 'sin decir quién, no cierra la mesa');
    await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject', participant: intruso.publicId }, mozoReq(ctx.someUser));
    assert.equal((await pedido(oi)).status, 'CANCELLED');
    assert.equal(await tickets(oi), 0);
    const ses = await sesion(s.sessionId);
    assert.notEqual(ses.status, 'ABANDONED', 'la mesa sigue');
    assert.equal(ses.total_amount, '1000.00', 'lo de los demás no se toca');
    assert.equal((await auditoria(s.sessionId, 'qr_person_reject')).length, 1);
    const res = await fetch(`${srv.baseUrl}/api/session/orders`, { headers: { Authorization: `Bearer ${intruso.token}` } });
    assert.equal(res.status, 401, 'su pase ya no ve la mesa');
    assert.equal((await enSalon(s.sessionId)).held_count, 0);
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: no se puede sacar así a quien ya consumió', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const [[p]] = await db.query('SELECT public_id FROM session_participants WHERE id = ?', [s.participantId]);
    await assert.rejects(() => tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject', participant: p.public_id }, mozoReq()), (e) => e.status === 409);
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: en una mesa abierta por el mozo, el primer pedido por QR de cada uno espera', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    n += 1;
    const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)', [T, ctx.branchId, `C${n}`]);
    const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
    const opened = await tablesSvc.openSessionFromSalon(T, { branchId: ctx.branchId, tableId: t.insertId }, mozoReq());
    const g = await sumarPersona({ qr, sessionId: opened.id }, 'Gus');
    const o = await borrador(g);
    assert.equal((await orderSvc.submitOrder(T, o, guest)).held, true);
    assert.equal((await enSalon(opened.id)).held_kind, 'person');
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: confirmar y sacar a la persona a la vez, gana uno', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const x = await sumarPersona(s, 'Xavi');
    const ox = await borrador(x);
    await orderSvc.submitOrder(T, ox, guest);
    await Promise.allSettled([
      tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq()),
      tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject', participant: x.publicId }, mozoReq()),
    ]);
    const st = (await pedido(ox)).status;
    assert.ok(['QUEUED', 'CANCELLED'].includes(st));
    assert.equal(await tickets(ox), st === 'QUEUED' ? 1 : 0);
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('la decisión por persona valida el formato', () => {
  const schema = require('../src/modules/tables/tables.schema');
  assert.equal(schema.qrOpening.parse({ decision: 'reject', participant: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }).participant, '01HZZZZZZZZZZZZZZZZZZZZZZZ');
  assert.throws(() => schema.qrOpening.parse({ decision: 'reject', participant: 'x'.repeat(200) }));
});

// ---- Arreglos de la revisión (2026-12-21): sólo pasa a quien el mozo vio
test('cada persona nueva: «Son de la mesa» deja pasar sólo a los que el mozo tenía en pantalla', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const beto = await sumarPersona(s, 'Beto');
    const ob = await borrador(beto);
    await orderSvc.submitOrder(T, ob, guest);
    // El mozo abre el aviso (ve a Beto) y, antes de tocar, se suma otro.
    const visto = (await tablesSvc.heldSummary(T, s.sessionId)).people.map((p) => p.participant);
    const otro = await sumarPersona(s, 'Otro');
    const oo = await borrador(otro);
    await orderSvc.submitOrder(T, oo, guest);
    const r = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept', participants: visto }, mozoReq());
    assert.deepEqual(r.submitted, [ob]);
    assert.equal((await pedido(ob)).status, 'QUEUED');
    assert.equal((await pedido(oo)).status, 'DRAFT', 'el que no vio sigue esperando');
    assert.deepEqual((await enSalon(s.sessionId)).held.map((h) => h.name), ['Otro']);
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: al sacar a alguien se cancela también lo que tenía a medio armar', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const x = await sumarPersona(s, 'Xime');
    const o1 = await borrador(x);
    await orderSvc.submitOrder(T, o1, guest);
    const o2 = await borrador(x); // empezó otro mientras esperaba
    await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'reject', participant: x.publicId }, mozoReq());
    assert.equal((await pedido(o1)).status, 'CANCELLED');
    assert.equal((await pedido(o2)).status, 'CANCELLED', 'no queda un borrador colgado que frene la mesa');
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('cada persona nueva: aprobada por el mozo, aunque su pedido no salga por stock, lo siguiente va directo', async () => {
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  try {
    const s = await mesaConfirmada();
    const y = await sumarPersona(s, 'Yami');
    const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: y.participantId, channel: 'TABLE' }, guest);
    await orderSvc.addItem(T, o.id, { productCode: 'medialuna', qty: 1 }, guest);
    await orderSvc.submitOrder(T, o.id, guest);
    await db.query("UPDATE products SET stock_qty = 0 WHERE tenant_id = ? AND code = 'medialuna'", [T]);
    const r = await tablesSvc.decideQrOpening(T, s.sessionId, { decision: 'accept' }, mozoReq());
    assert.equal(r.skipped.length, 1);
    const o2 = await borrador(y);
    assert.ok(!(await orderSvc.submitOrder(T, o2, guest)).held, 'ya la aprobó: no vuelve a esperar');
  } finally { await settingsRepo.set(T, 'tables.qr_confirm_each_person', false); }
});

test('«Son de la mesa» con una lista: valida el formato', () => {
  const schema = require('../src/modules/tables/tables.schema');
  assert.deepEqual(schema.qrOpening.parse({ decision: 'accept', participants: ['A1'] }).participants, ['A1']);
  assert.throws(() => schema.qrOpening.parse({ decision: 'accept', participants: Array(60).fill('A') }));
});
