// Pedido del dueño (2026-12-06): "una vez que se paga, la mesa se cierra y
// se debe renovar". Antes, una mesa saldada quedaba abierta 30 min: los que
// ya se habían ido podían seguir pidiendo a esa cuenta y el grupo siguiente
// que escaneaba el QR caía en la cuenta vieja.
//  - saldo en 0 con consumo → CLOSED en el momento, mesa libre;
//  - los accesos de esa mesa ya no pueden pedir (SESSION_CLOSED), sí leer;
//  - escanear de nuevo abre una cuenta nueva;
//  - pago parcial o un pago de MercadoPago en curso → sigue abierta;
//  - lo que estaba en cocina se sigue preparando.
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
const paymentsRepo = require('../src/modules/payments/payments.repository');

const T = 998950;
const guest = { kind: 'guest', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cierre al pagar', 'cierre-al-pagar-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  // Estas pruebas cubren "cerrar al instante" (tables.close_when_paid = true; de fábrica, desde 2026-12-09, la mesa paga sigue abierta).
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.close_when_paid', 'true')", [T]);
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
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `C${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  return { qr, sessionId: sess.id, participantId: part.id, tableId: t.insertId };
}
async function order(s, qty = 1) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const row = async (id) => (await db.query('SELECT status, closed_at FROM table_sessions WHERE id = ?', [id]))[0][0];
const tableStatus = async (id) => (await db.query('SELECT status FROM tables WHERE id = ?', [id]))[0][0].status;

test('pagar todo en efectivo cierra la mesa en el momento y la deja libre', async () => {
  const s = await newSession();
  const orderId = await order(s, 2);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);

  const r = await row(s.sessionId);
  assert.equal(r.status, 'CLOSED');
  assert.ok(r.closed_at, 'queda registrada la hora de cierre');
  assert.equal(await tableStatus(s.tableId), 'FREE');

  // Lo que estaba en cocina no se toca: se sigue preparando y entregando.
  const [[o]] = await db.query('SELECT status FROM orders WHERE id = ?', [orderId]);
  assert.notEqual(o.status, 'CANCELLED');

  // El que ya estaba en la mesa no puede seguir pidiendo a esa cuenta.
  await assert.rejects(
    () => orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest),
    (err) => { assert.equal(err.code, 'SESSION_CLOSED'); return true; }
  );

  // Escanear de nuevo abre una cuenta nueva, en $0.
  const again = await tablesSvc.startSession(s.qr, { displayName: 'Otro' }, {});
  const [[fresh]] = await db.query('SELECT id, total_amount FROM table_sessions WHERE public_id = ?', [again.session.id]);
  assert.notEqual(fresh.id, s.sessionId);
  assert.equal(fresh.total_amount, '0.00');
});

test('cuando cada uno paga su parte, se cierra recién con el último pago', async () => {
  const s = await newSession();
  await order(s, 1);
  const two = await tablesSvc.startSession(s.qr, { displayName: 'Segunda' }, {});
  const [[p2]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [two.participant.id]);
  await order({ ...s, participantId: p2.id }, 1);
  const [[p1]] = await db.query('SELECT public_id FROM session_participants WHERE id = ?', [s.participantId]);

  await paySvc.chargeSession(T, s.sessionId, { mode: 'INDIVIDUAL', participantId: p1.public_id, provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'PARTIALLY_PAID', 'con saldo pendiente sigue abierta');

  await paySvc.chargeSession(T, s.sessionId, { mode: 'INDIVIDUAL', participantId: two.participant.id, provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'CLOSED');
});

test('dividir en partes iguales también cierra la mesa', async () => {
  const s = await newSession();
  await order(s, 3);
  await paySvc.splitEqual(T, s.sessionId, 3, staff);
  assert.equal((await row(s.sessionId)).status, 'CLOSED');
});

test('con un pago de MercadoPago en curso no se cierra (espera a que se resuelva)', async () => {
  const s = await newSession();
  await order(s, 1);
  // Un QR de MP generado y sin resolver, más el efectivo que salda la mesa.
  await paymentsRepo.createPayment(T, {
    branchId: ctx.branchId, sessionId: s.sessionId, kind: 'SESSION_GROUP', provider: 'MERCADOPAGO',
    amount: '1000.00', currency: 'ARS', createdBy: null,
  });
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff);
  assert.equal((await row(s.sessionId)).status, 'PAID');
});
