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

async function mandarJuntos(cantidad, preparar = async () => {}, { toleraChoque = false } = {}) {
  const mesas = [];
  for (let i = 0; i < cantidad; i += 1) mesas.push(await mesaConPedido());
  for (const m of mesas) await preparar(m);
  let timer;
  const limite = new Promise((resolve) => { timer = setTimeout(() => resolve('TRABADO'), 15000); });
  const r = await Promise.race([Promise.allSettled(mesas.map((m) => orderSvc.submitOrder(T, m.orderId, guest))), limite]);
  clearTimeout(timer);
  if (r === 'TRABADO') trabado = true;
  assert.notEqual(r, 'TRABADO', 'los pedidos quedaron esperando una conexión que nunca se libera');
  const errores = r.filter((x) => x.status === 'rejected').map((x) => x.reason)
    .filter((e) => !(toleraChoque && e.code === 'ER_LOCK_DEADLOCK'));
  assert.deepEqual(errores.map((e) => e.message), []);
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
});

// Acá se mide SOLO que el servidor no se trabe. En este nivel MySQL todavía
// puede cancelar algún envío por deadlock: es otra falla, anotada como
// KNOWN_ISSUES 5.44; al corregirla, sacar `toleraChoque` y exigir que lleguen los 9.
test('en nivel «Libre» tampoco se traba, y ningún pedido queda a medias', async () => {
  assert.equal(trabado, false, 'el servidor ya quedó trabado en la prueba anterior');
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', false);
  const rows = await mandarJuntos(9, undefined, { toleraChoque: true });
  assert.equal(rows.length, 9);
  assert.ok(rows.every((r) => !r.held_at && ['QUEUED', 'DRAFT'].includes(r.status)), 'cada pedido entró a cocina o sigue como borrador');
  assert.ok(rows.some((r) => r.status === 'QUEUED'));
});
