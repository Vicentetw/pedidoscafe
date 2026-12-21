// R12/T4: "Pide la cuenta" falso. Cambiar o cancelar un pedido NO marca la
// mesa como "Pide la cuenta" (BILL_REQUESTED): nadie la pidió. Los pagos
// siguen moviendo el estado igual que antes (Pago parcial / Saldada).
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

const T = 998989;
const guest = { kind: 'guest', actorId: null };
const encargado = { kind: 'staff', actorId: null, canAmendPaid: true, canCancelAfterPrep: true, req: {} };
const staff = { actorId: null, req: {} };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Sin cuenta falsa', 'sin-cuenta-falsa-test']);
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

async function newSession() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `F${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  return { sessionId: sess.id, participantId: part.id };
}
async function order(s) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const status = async (id) => (await db.query('SELECT status FROM table_sessions WHERE id = ?', [id]))[0][0].status;

test('el personal suma algo a un pedido ya mandado: la mesa sigue "Sirviendo"', async () => {
  const s = await newSession();
  const id = await order(s);
  assert.equal(await status(s.sessionId), 'SERVING');
  await orderSvc.addItem(T, id, { productCode: 'cafe', qty: 1 }, encargado);
  assert.equal(await status(s.sessionId), 'SERVING');
});

test('cancelar uno de los pedidos: la mesa sigue "Sirviendo"', async () => {
  const s = await newSession();
  await order(s);
  const second = await order(s);
  await orderSvc.cancelOrder(T, second, { reason: 'prueba' }, encargado);
  assert.equal(await status(s.sessionId), 'SERVING');
});

test('los pagos mueven el estado como siempre: parcial y saldada', async () => {
  const s = await newSession();
  await order(s);
  await order(s);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'SPLIT', provider: 'CASH', amount: '1000.00' }, staff);
  assert.equal(await status(s.sessionId), 'PARTIALLY_PAID');
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  assert.equal(await status(s.sessionId), 'PAID');
});
