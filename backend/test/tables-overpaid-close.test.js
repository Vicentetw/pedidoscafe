// R4 / T1 (reproducido 2026-12-04): cancelar un pedido ya cobrado, o
// quitarle un ítem, deja `paid > total`. "Cerrar mesa" respondía "queda un
// saldo pendiente", la mesa no se cerraba sola y a las 3 h quedaba
// "colgada": sólo salía con cierre forzado.
// Ahora (2026-12-09): lo cobrado de MÁS no traba la mesa (se cierra a mano o
// sola), y Conciliación lista "mesas cobradas de más" para decidir qué hacer
// con la diferencia (las devoluciones siguen congeladas: nada se devuelve solo).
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

const T = 998984;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null, canAmendPaid: true, req: {} };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cobrada de más', 'cobrada-de-mas-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, b.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function paidTable(qty = 2) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `O${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  const item = await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await paySvc.chargeSession(T, sess.id, { mode: 'GROUP', provider: 'CASH' }, { actorId: null, req: {} });
  return { sessionId: sess.id, orderId: o.id, tableId: t.insertId, qr };
}
const row = async (id) => (await db.query('SELECT status, paid_amount, total_amount FROM table_sessions WHERE id = ?', [id]))[0][0];

test('cancelan un pedido ya cobrado: "Cerrar mesa" funciona y la mesa queda libre', async () => {
  const s = await paidTable();
  await orderSvc.cancelOrder(T, s.orderId, { reason: 'se fueron sin comer' }, staff);
  const r = await row(s.sessionId);
  assert.ok(Number(r.paid_amount) > Number(r.total_amount), 'reproduce: cobrado de más');
  await tablesSvc.closeSession(T, s.sessionId, { appUser: null });
  assert.equal((await row(s.sessionId)).status, 'CLOSED');
  const [[t]] = await db.query('SELECT status FROM tables WHERE id = ?', [s.tableId]);
  assert.equal(t.status, 'FREE');
});

test('cobrada de más y sin movimiento: se cierra sola, no queda "colgada"', async () => {
  const s = await paidTable();
  await orderSvc.cancelOrder(T, s.orderId, { reason: 'error' }, staff);
  const open = await tablesSvc.listOpenSessions(T, ctx.branchId);
  assert.equal(open.find((x) => x.id === s.sessionId).stale, false);
  await db.query('UPDATE table_sessions SET last_activity_at = NOW() - INTERVAL 61 MINUTE WHERE id = ?', [s.sessionId]);
  await db.query('UPDATE orders SET updated_at = NOW() - INTERVAL 61 MINUTE WHERE session_id = ?', [s.sessionId]);
  await tablesSvc.runHousekeeping();
  assert.ok(['CLOSED', 'ABANDONED'].includes((await row(s.sessionId)).status));
});

test('con saldo a FAVOR del local (falta cobrar) sigue sin poder cerrarse', async () => {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `O${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: 'Debe' }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await assert.rejects(() => tablesSvc.closeSession(T, sess.id, { appUser: null }), (e) => { assert.equal(e.code, 'SESSION_HAS_BALANCE'); return true; });
});

test('Conciliación lista las mesas cobradas de más (también si ya se cerraron)', async () => {
  const s = await paidTable(3);
  const [[it]] = await db.query('SELECT id FROM order_items WHERE order_id = ? LIMIT 1', [s.orderId]);
  await orderSvc.updateItem(T, s.orderId, it.id, { qty: 1 }, staff); // le bajan 2 cafés a un pedido ya cobrado
  await tablesSvc.closeSession(T, s.sessionId, { appUser: null });
  const rec = await paySvc.getReconciliation(T, ctx.branchId);
  const o = rec.overpaidSessions.find((x) => x.id === s.sessionId);
  assert.ok(o, 'aparece');
  assert.equal(Number(o.paid_amount) - Number(o.total_amount), 2000);
});
