// «Para entregar» (2026-12-11): lista de lo que cocina marcó LISTO y no se
// entregó (mesas y mostrador), con el mozo a cargo; «Tomo yo» y «Cambiar mozo».
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const settingsRepo = require('../src/modules/platform/settings.repository');

const { skip: SKIP } = integrationEnv();
const T = 998472;
const T2 = 998473;
const U = { dueno: 'test-pe-dueno', mozo: 'test-pe-mozo', mozo2: 'test-pe-mozo2', enc: 'test-pe-enc', nada: 'test-pe-nada', otra: 'test-pe-otra' };
const H = {};
const ID = {};
const ctx = {};
let srv;
let n = 0;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null };

before(async () => {
  if (SKIP) return;
  srv = await startTestServer();
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'PE', 'para-entregar-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Otra', 'para-entregar-otra']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T2]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, b.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  H.mozo = await getTestAuthHeaders(U.mozo, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:open_session', 'orders:amend'] });
  H.mozo2 = await getTestAuthHeaders(U.mozo2, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:open_session', 'orders:amend'] });
  H.enc = await getTestAuthHeaders(U.enc, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:assign_waiter'] });
  H.dueno = await getTestAuthHeaders(U.dueno, { isSuperadmin: false, tenantId: T, permissions: ['orders:view', 'tables:view'] });
  H.nada = await getTestAuthHeaders(U.nada, { isSuperadmin: false, tenantId: T, permissions: ['crm:view'] });
  H.otra = await getTestAuthHeaders(U.otra, { isSuperadmin: false, tenantId: T2, permissions: ['tables:view'] });
  for (const k of Object.keys(U)) ID[k] = (await db.query('SELECT id FROM app_users WHERE firebase_uid = ?', [U[k]]))[0][0].id;
  await db.query("UPDATE app_users SET display_name = 'Juan' WHERE id = ?", [ID.mozo]);
});

after(async () => {
  if (SKIP) return;
  for (const u of Object.values(U)) await deleteTestUser(u).catch(() => {});
  for (const t of [T, T2]) await resetTenant(t);
  await srv.close();
  await db.end().catch(() => {});
});

// Mesa con un pedido ya en cocina, marcado LISTO.
async function mesaLista() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `E${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const st = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [st.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [st.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 2 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await db.query("UPDATE kitchen_tickets SET status = 'READY', ready_at = NOW() WHERE order_id = ?", [o.id]);
  return { sessionId: sess.id, orderId: o.id, tableCode: `E${n}` };
}
const lista = async (h) => fetch(`${srv.baseUrl}/api/kitchen/to-deliver?branchId=${ctx.branchId}`, { headers: h });
const claim = (h, sid) => fetch(`${srv.baseUrl}/api/tables/sessions/${sid}/claim`, { method: 'POST', headers: h });
const cambiar = (h, sid, waiterUserId) => fetch(`${srv.baseUrl}/api/tables/sessions/${sid}/waiter`, {
  method: 'PUT', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ waiterUserId }) });

test('la lista trae lo LISTO de mesas y de mostrador, con mesa, qué es y mozo; no lo que sigue en cocina', { skip: SKIP }, async () => {
  const a = await mesaLista();
  await tablesSvc.assignWaiter(T, a.sessionId, ID.mozo, {});
  const mostrador = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, mostrador.id, { productCode: 'cafe', qty: 1 }, staff);
  await orderSvc.submitOrder(T, mostrador.id, staff);
  await db.query("UPDATE kitchen_tickets SET status = 'READY', ready_at = NOW() WHERE order_id = ?", [mostrador.id]);
  const enCocina = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, enCocina.id, { productCode: 'cafe', qty: 1 }, staff);
  await orderSvc.submitOrder(T, enCocina.id, staff);
  const r = await lista(H.mozo);
  assert.equal(r.status, 200);
  const data = (await r.json()).data;
  const mesa = data.find((x) => x.order_id === a.orderId);
  assert.equal(mesa.table_code, a.tableCode);
  assert.equal(mesa.waiter_name, 'Juan');
  assert.equal(mesa.items[0].qty, 2);
  assert.ok(data.find((x) => x.order_id === mostrador.id && x.channel === 'COUNTER'));
  assert.ok(!data.find((x) => x.order_id === enCocina.id), 'lo que sigue en cocina no aparece');
});

test('la lista: 403 sin permisos de salón/cocina; otra empresa no ve nada de esta', { skip: SKIP }, async () => {
  await mesaLista();
  assert.equal((await lista(H.nada)).status, 403);
  const r = await fetch(`${srv.baseUrl}/api/kitchen/to-deliver?branchId=${ctx.branchId}`, { headers: H.otra });
  assert.deepEqual((await r.json()).data ?? [], []);
});

test('«Tomo yo»: sin mozo me la quedo; con otro mozo 409, salvo que el local permita pasarse mesas', { skip: SKIP }, async () => {
  const a = await mesaLista();
  assert.equal((await claim(H.mozo, a.sessionId)).status, 200);
  assert.equal((await db.query('SELECT waiter_user_id w FROM table_sessions WHERE id = ?', [a.sessionId]))[0][0].w, ID.mozo);
  const r = await claim(H.mozo2, a.sessionId);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'WAITER_TAKEN');
  await settingsRepo.set(T, 'tables.waiters_can_reassign', true, {});
  try {
    assert.equal((await claim(H.mozo2, a.sessionId)).status, 200);
  } finally { await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.waiters_can_reassign'", [T]); }
});

test('«Cambiar mozo»: el encargado sí; el mozo no (salvo el setting); no se puede poner a alguien de otra empresa', { skip: SKIP }, async () => {
  const a = await mesaLista();
  assert.equal((await cambiar(H.mozo, a.sessionId, ID.mozo2)).status, 403);
  assert.equal((await cambiar(H.enc, a.sessionId, ID.mozo2)).status, 200);
  assert.equal((await cambiar(H.enc, a.sessionId, ID.otra)).status, 422, 'usuario de otra empresa');
  await settingsRepo.set(T, 'tables.waiters_can_reassign', true, {});
  try {
    assert.equal((await cambiar(H.mozo, a.sessionId, ID.mozo)).status, 200);
  } finally { await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.waiters_can_reassign'", [T]); }
});

test('lista del personal para elegir mozo: sólo los de la empresa', { skip: SKIP }, async () => {
  const r = await (await fetch(`${srv.baseUrl}/api/tables/staff`, { headers: H.mozo })).json();
  const ids = r.data.map((x) => x.id);
  assert.ok(ids.includes(ID.mozo) && ids.includes(ID.enc));
  assert.ok(!ids.includes(ID.otra));
});

const entregar = (h, ticketId) => fetch(`${srv.baseUrl}/api/kitchen/tickets/${ticketId}/deliver`, { method: 'POST', headers: h });
const entregarMostrador = (h, ticketId) => fetch(`${srv.baseUrl}/api/kitchen/tickets/${ticketId}/deliver-counter`, { method: 'POST', headers: h });
const ticketDe = async (orderId) => (await db.query('SELECT id, status FROM kitchen_tickets WHERE order_id = ?', [orderId]))[0][0];

test('mesa de otro mozo: antes de 3 min no; pasados 3 min cualquier mozo lo marca entregado (y queda auditado)', { skip: SKIP }, async () => {
  const a = await mesaLista();
  await tablesSvc.assignWaiter(T, a.sessionId, ID.mozo, {});
  const tk = await ticketDe(a.orderId);
  const r = await entregar(H.mozo2, tk.id);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'OTHER_WAITER');
  await db.query('UPDATE kitchen_tickets SET ready_at = NOW() - INTERVAL 4 MINUTE WHERE id = ?', [tk.id]);
  assert.equal((await entregar(H.mozo2, tk.id)).status, 200);
  assert.equal((await ticketDe(a.orderId)).status, 'DELIVERED');
  const [[au]] = await db.query("SELECT actor_user_id FROM audit_log WHERE tenant_id = ? AND action = 'deliver' AND entity_id = ?", [T, String(tk.id)]);
  assert.equal(au.actor_user_id, ID.mozo2, 'queda quién lo llevó');
});

test('mostrador: por defecto lo marca un mozo; si el local lo limita, sólo quien avanza tickets', { skip: SKIP }, async () => {
  const nuevo = async () => {
    const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
    await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, staff);
    await orderSvc.submitOrder(T, o.id, staff);
    await db.query("UPDATE kitchen_tickets SET status = 'READY', ready_at = NOW() WHERE order_id = ?", [o.id]);
    return ticketDe(o.id);
  };
  const t1 = await nuevo();
  assert.equal((await entregarMostrador(H.nada, t1.id)).status, 403);
  assert.equal((await entregarMostrador(H.mozo, t1.id)).status, 200);
  const t2 = await nuevo();
  await settingsRepo.set(T, 'kitchen.counter_deliver_staff', false, {});
  try {
    assert.equal((await entregarMostrador(H.mozo, t2.id)).status, 403);
  } finally { await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'kitchen.counter_deliver_staff'", [T]); }
  const a = await mesaLista();
  const tm = await ticketDe(a.orderId);
  assert.equal((await entregarMostrador(H.mozo, tm.id)).status, 409, 'una mesa no se entrega por la ruta de mostrador');
});

test('la lista no trae lo de mesas ya cerradas', { skip: SKIP }, async () => {
  const a = await mesaLista();
  await db.query("UPDATE table_sessions SET status = 'CLOSED' WHERE id = ?", [a.sessionId]);
  const data = (await (await lista(H.mozo)).json()).data;
  assert.ok(!data.find((x) => x.order_id === a.orderId));
});

test('entregados: la lista dice quién lo entregó (también si lo marcó Cocina) y sirve por mesa', { skip: SKIP }, async () => {
  const a = await mesaLista();
  await tablesSvc.assignWaiter(T, a.sessionId, ID.mozo, {});
  const tk = await ticketDe(a.orderId);
  assert.equal((await entregar(H.mozo, tk.id)).status, 200);
  const b = await mesaLista();
  const tk2 = await ticketDe(b.orderId);
  const kitchenSvc = require('../src/modules/orders/kitchen.service');
  await kitchenSvc.advanceTicket(T, tk2.id, { appUser: { id: ID.enc } }, ID.enc, { from: 'READY' });
  const r = await (await fetch(`${srv.baseUrl}/api/kitchen/delivered?branchId=${ctx.branchId}`, { headers: H.mozo })).json();
  const x = r.data.find((d) => d.id === tk.id);
  assert.equal(x.delivered_by, 'Juan');
  assert.equal(x.table_code, a.tableCode);
  assert.ok(r.data.find((d) => d.id === tk2.id), 'lo marcado por Cocina también aparece');
  const porMesa = await (await fetch(`${srv.baseUrl}/api/kitchen/delivered?branchId=${ctx.branchId}&sessionId=${a.sessionId}`, { headers: H.mozo })).json();
  assert.deepEqual(porMesa.data.map((d) => d.id), [tk.id]);
});

test('Salón: cada mesa trae cuántos platos listos tiene sin entregar', { skip: SKIP }, async () => {
  const a = await mesaLista();
  const fila = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((s) => s.id === a.sessionId);
  assert.equal(Number(fila.ready_count), 1);
});

test('QR de la mesa: el mozo lo ve; sólo lo cambia si el local eligió que lo muestra el mozo', { skip: SKIP }, async () => {
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, 'QRM']);
  const token = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const ver = await (await fetch(`${srv.baseUrl}/api/tables/${t.insertId}/qr`, { headers: H.mozo })).json();
  assert.equal(ver.qr_token, token);
  assert.equal(ver.mode, 'print');
  const rotar = (h) => fetch(`${srv.baseUrl}/api/tables/${t.insertId}/qr/rotate`, { method: 'POST', headers: h });
  assert.equal((await rotar(H.mozo)).status, 403, 'QR impreso: el mozo no lo cambia');
  await settingsRepo.set(T, 'tables.qr_mode', 'show', {});
  try {
    assert.equal((await rotar(H.mozo)).status, 200);
    const nuevo = await (await fetch(`${srv.baseUrl}/api/tables/${t.insertId}/qr`, { headers: H.mozo })).json();
    assert.notEqual(nuevo.qr_token, token);
    assert.equal(nuevo.mode, 'show');
    assert.equal((await fetch(`${srv.baseUrl}/api/tables/${t.insertId}/qr`, { headers: H.otra })).status, 404, 'otra empresa');
  } finally { await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.qr_mode'", [T]); }
});

test('«📋 Pedidos» de hoy: trae mesas y mostrador con mesa, mozo y productos; 403 sin orders:view', { skip: SKIP }, async () => {
  const a = await mesaLista();
  await tablesSvc.assignWaiter(T, a.sessionId, ID.mozo, {});
  const m = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, m.id, { productCode: 'cafe', qty: 1 }, staff);
  const vacio = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  const r = await fetch(`${srv.baseUrl}/api/orders/today?branchId=${ctx.branchId}`, { headers: H.dueno });
  assert.equal(r.status, 200);
  const data = (await r.json()).data;
  const mesa = data.find((o) => o.id === a.orderId);
  assert.equal(mesa.table_code, a.tableCode);
  assert.equal(mesa.waiter_name, 'Juan');
  assert.equal(mesa.items[0].qty, 2);
  assert.ok(data.find((o) => o.id === m.id && o.channel === 'COUNTER'));
  assert.ok(!data.find((o) => o.id === vacio.id), 'un borrador vacío no aparece');
  assert.equal((await fetch(`${srv.baseUrl}/api/orders/today?branchId=${ctx.branchId}`, { headers: H.nada })).status, 403);
  const H2 = await getTestAuthHeaders('test-pe-otra-dueno', { isSuperadmin: false, tenantId: T2, permissions: ['orders:view'] });
  try {
    assert.equal((await fetch(`${srv.baseUrl}/api/orders/today?branchId=${ctx.branchId}`, { headers: H2 })).status, 404, 'otra empresa no ve la sucursal');
  } finally { await deleteTestUser('test-pe-otra-dueno').catch(() => {}); }
});
