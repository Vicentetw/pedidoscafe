// R5 / A1 (reproducido 2026-12-04): un pedido con dos tickets (agregado del
// mozo, o varias estaciones) figura con el estado del ticket MENOS avanzado.
// Con un ticket ya ENTREGADO y otro en cola, el comensal cancelaba todo:
// 200 y la mesa en $0. Ahora (2026-12-09), para cancelar se mira el ticket
// MÁS avanzado, con las mismas reglas que ya existían para el pedido entero.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');

const T = 998985;
const guest = { kind: 'guest', actorId: null };
const mozo = { kind: 'staff', actorId: null, canAmendPaid: false, canCancelAfterPrep: false, req: {} };
const encargado = { kind: 'staff', actorId: null, canAmendPaid: true, canCancelAfterPrep: true, req: {} };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cancelar servido', 'cancelar-servido-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await db.end().catch(() => {});
});

// Pedido del comensal + agregado del mozo = dos tickets.
async function orderWithTwoTickets() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `S${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, encargado);
  const [tickets] = await db.query('SELECT id FROM kitchen_tickets WHERE order_id = ? ORDER BY id', [o.id]);
  assert.equal(tickets.length, 2, 'el agregado genera un segundo ticket');
  return { orderId: o.id, sessionId: sess.id, tickets: tickets.map((x) => x.id) };
}
const setTicket = (id, status) => db.query('UPDATE kitchen_tickets SET status = ? WHERE id = ?', [status, id]);
const orderStatus = async (id) => (await db.query('SELECT status FROM orders WHERE id = ?', [id]))[0][0].status;

test('una parte ENTREGADA: nadie cancela el pedido entero (ni el comensal, ni el encargado)', async () => {
  const o = await orderWithTwoTickets();
  await setTicket(o.tickets[0], 'DELIVERED');
  await assert.rejects(() => orderSvc.cancelOrder(T, o.orderId, {}, guest), (e) => { assert.equal(e.code, 'ORDER_PARTLY_SERVED'); return true; });
  await assert.rejects(() => orderSvc.cancelOrder(T, o.orderId, { reason: 'probando' }, encargado), (e) => { assert.equal(e.code, 'ORDER_PARTLY_SERVED'); return true; });
  assert.notEqual(await orderStatus(o.orderId), 'CANCELLED');
  const [[s]] = await db.query('SELECT total_amount FROM table_sessions WHERE id = ?', [o.sessionId]);
  assert.equal(Number(s.total_amount), 2000, 'la mesa no queda en $0');
});

test('una parte LISTA: tampoco', async () => {
  const o = await orderWithTwoTickets();
  await setTicket(o.tickets[1], 'READY');
  await assert.rejects(() => orderSvc.cancelOrder(T, o.orderId, {}, guest), (e) => { assert.equal(e.code, 'ORDER_PARTLY_SERVED'); return true; });
});

test('una parte EN PREPARACIÓN: el comensal no; el mozo sin permiso no; el encargado sí', async () => {
  const o = await orderWithTwoTickets();
  await setTicket(o.tickets[0], 'PREPARING');
  await assert.rejects(() => orderSvc.cancelOrder(T, o.orderId, {}, guest), (e) => { assert.equal(e.status, 403); return true; });
  await assert.rejects(() => orderSvc.cancelOrder(T, o.orderId, {}, mozo), (e) => { assert.equal(e.status, 403); return true; });
  await orderSvc.cancelOrder(T, o.orderId, { reason: 'se equivocaron' }, encargado);
  assert.equal(await orderStatus(o.orderId), 'CANCELLED');
});

test('todo en cola: el comensal sigue pudiendo cancelar (como siempre)', async () => {
  const o = await orderWithTwoTickets();
  await orderSvc.cancelOrder(T, o.orderId, {}, guest);
  assert.equal(await orderStatus(o.orderId), 'CANCELLED');
});
