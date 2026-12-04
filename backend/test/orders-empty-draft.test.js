// Pedido vacío del comensal (anotado por el dueño, 2026-12-04): si alguien
// agrega un producto y lo quita, queda un borrador vacío. No se envía nada
// (submitOrder lo rechaza y close-all lo saltea), pero el resto de la mesa
// veía "Hay otra persona armando un pedido" y el botón "Ya pedimos todo"
// seguía activo. `someoneElseOrdering` sólo debe contar borradores CON ítems.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { startTestServer } = require('./helpers/server');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');

const T = 998959;
let srv;
const ctx = {};

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Pedido vacío', 'pedido-vacio-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'ppal', 'Principal']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'cafe', 'Café']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'latte', 'Latte', '4500.00']);
  const [tb] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, b.insertId, 'V1']);
  ctx.qr = await tablesRepo.createQrToken(T, b.insertId, tb.insertId);
});

after(async () => {
  await resetTenant(T).catch(() => {});
  if (srv) await srv.close();
  await db.end().catch(() => {});
});

async function scan(name) {
  const r = await fetch(`${srv.baseUrl}/api/public/table-sessions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qrToken: ctx.qr, displayName: name }),
  });
  return (await r.json()).token;
}
const g = (tok, m, p, body) =>
  fetch(`${srv.baseUrl}${p}`, { method: m, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('un borrador vacío de otra persona no cuenta como "alguien está pidiendo"', async () => {
  const juan = await scan('Juan');
  const maria = await scan('María');

  // María agrega un latte y lo quita: queda su borrador vacío.
  const o = await (await g(maria, 'POST', '/api/session/orders', {})).json();
  const withItem = await (await g(maria, 'POST', `/api/session/orders/${o.id}/items`, { productCode: 'latte', qty: 1 })).json();
  assert.equal((await g(maria, 'DELETE', `/api/session/orders/${o.id}/items/${withItem.items[0].id}`)).status < 300, true);

  let r = await (await g(juan, 'GET', '/api/session/orders')).json();
  assert.deepEqual(r.someoneElseOrdering, [], 'el borrador vacío de María no cuenta');

  // Con un ítem, sí cuenta.
  await g(maria, 'POST', `/api/session/orders/${o.id}/items`, { productCode: 'latte', qty: 1 });
  r = await (await g(juan, 'GET', '/api/session/orders')).json();
  assert.deepEqual(r.someoneElseOrdering, [{ name: 'María' }]);
  ctx.juan = juan;
});

test('un pedido vacío nunca se envía a cocina (contrato que ya existía)', async () => {
  const o = await (await g(ctx.juan, 'POST', '/api/session/orders', {})).json();
  const res = await g(ctx.juan, 'POST', `/api/session/orders/${o.id}/submit`);
  assert.equal(res.status, 422);
  const [[{ n }]] = await db.query('SELECT COUNT(*) n FROM kitchen_tickets WHERE tenant_id = ? AND order_id = ?', [T, o.id]);
  assert.equal(n, 0);
});
