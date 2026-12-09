// Stock de productos en la pantalla Stock (pedido del dueño 2026-12-09:
// "tampoco el stock"). Antes sólo se veía y cambiaba en Menú → editar, con
// catalog:manage; el encargado (inventory:adjust) no podía. Además el código
// del ingrediente se arma solo, como en el Menú.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998979;
const T2 = 998981;
const UIDS = { enc: 'test-pstock-encargado', mozo: 'test-pstock-mozo', admin: 'test-pstock-admin', other: 'test-pstock-otra' };

let srv;
const H = {};
const ctx = {};

async function cleanup() {
  for (const t of [T, T2]) {
    await db.query('DELETE FROM audit_log WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM ingredients WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM products WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM menu_categories WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM menus WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM user_roles WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [t]);
    await db.query('DELETE FROM user_permissions WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [t]);
    await db.query('DELETE FROM app_users WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM tenants WHERE id = ?', [t]);
  }
}

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await cleanup();
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?), (?, ?, ?)', [T, 'Stock productos', 'stock-productos-test', T2, 'Otra', 'stock-productos-otra']);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'pan', 'Panadería']);
  const [a] = await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty, stock_min) VALUES (?, ?, ?, ?, ?, 1, 0, 5)', [T, c.insertId, 'medialuna', 'Medialuna', '800.00']);
  const [b] = await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'pan', 'Pan', '500.00']);
  ctx.tracked = a.insertId;
  ctx.untracked = b.insertId;
  H.enc = await getTestAuthHeaders(UIDS.enc, { isSuperadmin: false, tenantId: T, roleCodes: ['encargado'] });
  H.mozo = await getTestAuthHeaders(UIDS.mozo, { isSuperadmin: false, tenantId: T, roleCodes: ['mozo'] });
  H.admin = await getTestAuthHeaders(UIDS.admin, { isSuperadmin: false, tenantId: T, roleCodes: ['admin_general'] });
  H.other = await getTestAuthHeaders(UIDS.other, { isSuperadmin: false, tenantId: T2, roleCodes: ['admin_general'] });
});

after(async () => {
  if (!RUN) return;
  for (const u of Object.values(UIDS)) await deleteTestUser(u).catch(() => {});
  await cleanup();
  await srv.close();
  await closeDb();
});

const req = (method, path, headers, body) =>
  fetch(`${srv.baseUrl}${path}`, {
    method,
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

test('Stock lista los productos con stock controlado (no los demás)', { skip: SKIP }, async () => {
  const r = await req('GET', '/api/inventory/products-stock', H.enc);
  assert.equal(r.status, 200);
  const { data } = await r.json();
  assert.deepEqual(data.map((p) => p.name), ['Medialuna']);
  assert.equal(data[0].stock_qty, 0);
  assert.equal(data[0].stock_min, 5);
  assert.equal(data[0].category_name, 'Panadería');
});

test('el encargado carga "llegaron 30" sin permiso de editar el menú; queda auditado', { skip: SKIP }, async () => {
  const r = await req('PUT', `/api/inventory/products-stock/${ctx.tracked}`, H.enc, { qty: 30 });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).stock_qty, 30);
  const [[p]] = await db.query('SELECT stock_qty FROM products WHERE id = ?', [ctx.tracked]);
  assert.equal(p.stock_qty, 30);
  const [[a]] = await db.query("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'product' AND entity_id = ? AND action = 'stock_set'", [T, String(ctx.tracked)]);
  assert.ok(a);
});

test('no se puede: sin permiso (mozo), negativo, producto sin control de stock, otra empresa', { skip: SKIP }, async () => {
  assert.equal((await req('PUT', `/api/inventory/products-stock/${ctx.tracked}`, H.mozo, { qty: 3 })).status, 403);
  assert.equal((await req('PUT', `/api/inventory/products-stock/${ctx.tracked}`, H.enc, { qty: -1 })).status, 422);
  assert.equal((await req('PUT', `/api/inventory/products-stock/${ctx.untracked}`, H.enc, { qty: 3 })).status, 409);
  assert.equal((await req('PUT', `/api/inventory/products-stock/${ctx.tracked}`, H.other, { qty: 3 })).status, 404);
  const other = await (await req('GET', '/api/inventory/products-stock', H.other)).json();
  assert.equal(other.data.length, 0);
});

test('ingrediente sin código: se arma solo; con mayúsculas se acepta en minúsculas', { skip: SKIP }, async () => {
  const a = await req('POST', '/api/inventory/ingredients', H.admin, { name: 'Leche Entera', unit: 'l' });
  assert.equal(a.status, 201);
  assert.equal((await a.json()).code, 'leche-entera');
  const b = await req('POST', '/api/inventory/ingredients', H.admin, { name: 'Leche entera', unit: 'l' });
  assert.equal((await b.json()).code, 'leche-entera-2');
  const c = await req('POST', '/api/inventory/ingredients', H.admin, { code: 'Harina', name: 'Harina', unit: 'kg' });
  assert.equal(c.status, 201);
  assert.equal((await c.json()).code, 'harina');
});

test('ingrediente con código a mano repetido: 409 claro', { skip: SKIP }, async () => {
  const r = await req('POST', '/api/inventory/ingredients', H.admin, { code: 'harina', name: 'Otra harina', unit: 'kg' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'CODE_TAKEN');
});
