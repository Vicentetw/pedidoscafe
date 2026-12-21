// Mesa ya cobrada que sigue ocupada (pedido del dueño 2026-12-09: "¿qué pasa
// si pagan apenas piden y se quedan comiendo?"). Configuración por sucursal
// `tables.close_when_paid`:
//  - false (de fábrica): al quedar paga la mesa SIGUE ABIERTA (PAID, ocupada);
//    pueden pedir algo más (vuelve a tener saldo); se libera cuando el mozo
//    toca "Liberar mesa" o sola a los `paid_autoclose_minutes` sin movimiento
//    (nunca con algo en cocina).
//  - true: se cierra en el momento (lo de 2026-12-06; ver session-close-on-paid).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');

const T = 998978;
const guest = { kind: 'guest', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Pagada y ocupada', 'pagada-ocupada-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [b2] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  ctx.branch2 = b2.insertId;
  await openCash(T, b.insertId);
  await openCash(T, b2.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  // La sucursal Norte eligió "cerrar al instante".
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'tables.close_when_paid', 'true')", [T, b2.insertId]);
});

after(async () => {
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function newSession(branchId = ctx.branchId) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, branchId, `K${n}`]);
  const qr = await tablesRepo.createQrToken(T, branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  return { qr, sessionId: sess.id, participantId: part.id, tableId: t.insertId, branchId };
}
async function order(s, qty = 1) {
  const o = await orderSvc.createOrder(T, { branchId: s.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const row = async (id) => (await db.query('SELECT status, paid_amount, total_amount FROM table_sessions WHERE id = ?', [id]))[0][0];
const tableStatus = async (id) => (await db.query('SELECT status FROM tables WHERE id = ?', [id]))[0][0].status;
const idle = (id, min) => Promise.all([
  db.query('UPDATE table_sessions SET last_activity_at = NOW() - INTERVAL ? MINUTE WHERE id = ?', [min, id]),
  db.query('UPDATE orders SET updated_at = NOW() - INTERVAL ? MINUTE WHERE session_id = ?', [min, id]),
]);

test('de fábrica: pagan apenas piden y la mesa sigue abierta y ocupada (Salón la ve "Pagada")', async () => {
  const s = await newSession();
  await order(s);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'PAID');
  assert.notEqual(await tableStatus(s.tableId), 'FREE');
  const open = await tablesSvc.listOpenSessions(T, ctx.branchId);
  assert.ok(open.some((x) => x.id === s.sessionId && x.status === 'PAID'));
});

test('pagada y abierta: piden el postre, vuelve a tener saldo y lo pagan', async () => {
  const s = await newSession();
  await order(s);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await order(s);
  const r = await row(s.sessionId);
  assert.equal(Number(r.total_amount), 2000);
  assert.equal(Number(r.paid_amount), 1000);
  assert.notEqual(r.status, 'PAID');
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'PAID');
});

test('el mozo toca "Liberar mesa": se cierra y queda libre', async () => {
  const s = await newSession();
  await order(s);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await tablesSvc.closeSession(T, s.sessionId, { appUser: null });
  assert.equal((await row(s.sessionId)).status, 'CLOSED');
  assert.equal(await tableStatus(s.tableId), 'FREE');
});

test('sin movimiento 30 min se libera sola, pero no si cocina tiene algo', async () => {
  const done = await newSession();
  const o = await order(done);
  await db.query("UPDATE orders SET status = 'DELIVERED' WHERE id = ?", [o]);
  await paySvc.chargeSession(T, done.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  const cooking = await newSession();
  await order(cooking); // queda en cocina
  await paySvc.chargeSession(T, cooking.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  await idle(done.sessionId, 31);
  await idle(cooking.sessionId, 31);
  await tablesSvc.runHousekeeping();
  assert.equal((await row(done.sessionId)).status, 'CLOSED');
  assert.equal(await tableStatus(done.tableId), 'FREE');
  assert.equal((await row(cooking.sessionId)).status, 'PAID');
});

test('una sucursal con "cerrar al instante" la cierra apenas queda paga', async () => {
  const s = await newSession(ctx.branch2);
  await order(s);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'CLOSED');
  assert.equal(await tableStatus(s.tableId), 'FREE');
});
