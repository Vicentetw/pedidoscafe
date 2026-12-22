// KNOWN_ISSUES 5.41: mandar un pedido tiene que usar UNA sola conexión a la
// base. Si con la mesa bloqueada pide otra, varios pedidos mandados a la vez
// agotan las conexiones (Render: 3) y se esperan entre sí para siempre: el
// servidor queda trabado entero hasta reiniciarlo.
process.env.DB_CONNECTION_LIMIT = '3'; // como en producción
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const settingsRepo = require('../src/modules/platform/settings.repository');

const T = 998341;
const guest = { kind: 'guest', actorId: null };
const ctx = {};
let n = 0;
let trabado = false;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Simultaneos', 'simultaneos-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
after(async () => {
  // Con el pool trabado no se puede limpiar ni cerrar: se sale igual (la
  // prueba ya falló) para no dejar colgada la suite.
  if (trabado) { setTimeout(() => process.exit(1), 200); return; }
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function mesaConPedido() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)', [T, ctx.branchId, `S${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  return { orderId: o.id, sessionId: sess.id };
}

async function mandarJuntos(cantidad, preparar = async () => {}) {
  const mesas = [];
  for (let i = 0; i < cantidad; i += 1) mesas.push(await mesaConPedido());
  for (const m of mesas) await preparar(m);
  let timer;
  const limite = new Promise((resolve) => { timer = setTimeout(() => resolve('TRABADO'), 15000); });
  const r = await Promise.race([Promise.allSettled(mesas.map((m) => orderSvc.submitOrder(T, m.orderId, guest))), limite]);
  clearTimeout(timer);
  if (r === 'TRABADO') trabado = true;
  assert.notEqual(r, 'TRABADO', 'los pedidos quedaron esperando una conexión que nunca se libera');
  assert.deepEqual(r.filter((x) => x.status === 'rejected').map((x) => x.reason.message), []);
  const [rows] = await db.query('SELECT status, held_at FROM orders WHERE id IN (?)', [mesas.map((m) => m.orderId)]);
  return rows;
}

test('muchas mesas mandan su primer pedido por QR a la vez: ninguna se traba y todas esperan al mozo', async () => {
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', true);
  const rows = await mandarJuntos(9);
  assert.equal(rows.length, 9);
  assert.ok(rows.every((r) => r.status === 'DRAFT' && r.held_at), 'todas quedan esperando al mozo');
});

test('con «confirmar cada persona nueva» y mesas ya confirmadas tampoco se traba', async () => {
  assert.equal(trabado, false, 'el servidor ya quedó trabado en la prueba anterior');
  await settingsRepo.set(T, 'tables.qr_confirm_each_person', true);
  const rows = await mandarJuntos(9, (m) => db.query('UPDATE table_sessions SET confirmed_at = NOW() WHERE id = ?', [m.sessionId]));
  assert.equal(rows.length, 9);
  assert.ok(rows.every((r) => r.status === 'DRAFT' && r.held_at), 'cada persona nueva espera al mozo');
});

// KNOWN_ISSUES 5.44: al recalcular el total de una mesa se bloqueaban pedidos
// de OTRAS mesas y MySQL cancelaba envíos por deadlock (fallaban 4 de 9).
test('en nivel «Libre» llegan todos a la cocina, cada mesa con su total y sin números de ticket repetidos', async () => {
  assert.equal(trabado, false, 'el servidor ya quedó trabado en la prueba anterior');
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', false);
  for (let vuelta = 0; vuelta < 3; vuelta += 1) {
    const rows = await mandarJuntos(9);
    assert.equal(rows.length, 9);
    assert.ok(rows.every((r) => r.status === 'QUEUED' && !r.held_at));
  }
  const [mal] = await db.query(
    `SELECT s.id FROM table_sessions s JOIN orders o ON o.session_id = s.id AND o.status = 'QUEUED'
      WHERE s.tenant_id = ? GROUP BY s.id, s.total_amount HAVING s.total_amount <> SUM(o.total)`, [T]);
  assert.deepEqual(mal, []);
  const [[t]] = await db.query('SELECT COUNT(*) AS c, COUNT(DISTINCT sequence_no) AS d FROM kitchen_tickets WHERE tenant_id = ?', [T]);
  assert.equal(Number(t.c), 27);
  assert.equal(Number(t.d), 27);
});
