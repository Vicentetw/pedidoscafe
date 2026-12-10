// Catálogo — back-office por HTTP. Verifica el circuito menú→categoría→
// producto→variante→precio y el gating de permisos (catalog:manage /
// catalog:update_price). Necesita Firebase (usa ID token real).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 999980;
const UID_ADMIN = 'test-catalog-admin';
const UID_MOZO = 'test-catalog-mozo';

let srv;
let adminH;
let mozoH;

async function cleanup() {
  await db.query('DELETE FROM audit_log WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM product_variants WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM products WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM menu_categories WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM menus WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM user_roles WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM user_permissions WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM app_users WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM branches WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM tenants WHERE id = ?', [T]);
}

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await cleanup();
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Catálogo admin', 'catalogo-admin-test']);
  adminH = await getTestAuthHeaders(UID_ADMIN, { isSuperadmin: false, tenantId: T, roleCodes: ['admin_general'] });
  mozoH = await getTestAuthHeaders(UID_MOZO, { isSuperadmin: false, tenantId: T, roleCodes: ['mozo'] });
});

after(async () => {
  if (!RUN) return;
  await deleteTestUser(UID_ADMIN).catch(() => {});
  await deleteTestUser(UID_MOZO).catch(() => {});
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

test('admin crea menú → categoría → producto → variante', { skip: SKIP }, async () => {
  const m = await (await req('POST', '/api/catalog/menus', adminH, { code: 'principal', name: 'Principal' })).json();
  assert.ok(m.id);
  const c = await (await req('POST', '/api/catalog/categories', adminH, { menuId: m.id, code: 'cafe', name: 'Cafetería' })).json();
  assert.ok(c.id);
  const pRes = await req('POST', '/api/catalog/products', adminH, {
    categoryId: c.id, code: 'latte', name: 'Latte', basePrice: 4500,
  });
  assert.equal(pRes.status, 201);
  const p = await pRes.json();
  assert.equal(p.base_price, '4500.00');
  const vRes = await req('POST', `/api/catalog/products/${p.id}/variants`, adminH, { code: 'grande', name: 'Grande', priceDelta: 800 });
  assert.equal(vRes.status, 201);
});

test('un mozo NO puede crear un producto -> 403', { skip: SKIP }, async () => {
  const [[cat]] = await db.query('SELECT id FROM menu_categories WHERE tenant_id = ? LIMIT 1', [T]);
  const res = await req('POST', '/api/catalog/products', mozoH, { categoryId: cat.id, code: 'x', name: 'X', basePrice: 1 });
  assert.equal(res.status, 403);
});

test('cambiar precio va por su propio endpoint y exige catalog:update_price', { skip: SKIP }, async () => {
  const [[p]] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND code = ?', [T, 'latte']);
  // admin_general tiene catalog:update_price
  const ok = await req('PUT', `/api/catalog/products/${p.id}/price`, adminH, { basePrice: 4900 });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).base_price, '4900.00');
  // el PATCH general NO debe aceptar basePrice (lo ignora el schema)
  const patched = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { name: 'Latte grande', basePrice: 1 });
  assert.equal(patched.status, 200);
  const [[after]] = await db.query('SELECT base_price, name FROM products WHERE id = ?', [p.id]);
  assert.equal(after.base_price, '4900.00'); // NO cambió por el PATCH
  assert.equal(after.name, 'Latte grande');
  // queda auditado como update_price
  const [[a]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'update_price'", [T]);
  assert.ok(a.n >= 1);
});

test('descripción opcional: se edita por PATCH, vacía queda en NULL, el mozo recibe 403 y no toca el precio', { skip: SKIP }, async () => {
  const [[p]] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND code = ?', [T, 'latte']);
  assert.equal((await req('PATCH', `/api/catalog/products/${p.id}`, mozoH, { description: 'x' })).status, 403);
  const set = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { description: '  Con leche espumada  ' });
  assert.equal(set.status, 200);
  assert.equal((await set.json()).description, 'Con leche espumada');
  assert.equal((await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { description: 'x'.repeat(1001) })).status, 422);
  const clear = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { description: '' });
  assert.equal(clear.status, 200);
  const [[a]] = await db.query('SELECT description, base_price FROM products WHERE id = ?', [p.id]);
  assert.equal(a.description, null);
  assert.equal((await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { description: null })).status, 200);
  const [[b]] = await db.query('SELECT description, base_price FROM products WHERE id = ?', [p.id]);
  assert.equal(b.description, null);
  assert.equal(b.base_price, a.base_price); // no toca el precio
});

test('un mozo NO puede cambiar precios -> 403', { skip: SKIP }, async () => {
  const [[p]] = await db.query('SELECT id FROM products WHERE tenant_id = ? AND code = ?', [T, 'latte']);
  const res = await req('PUT', `/api/catalog/products/${p.id}/price`, mozoH, { basePrice: 1 });
  assert.equal(res.status, 403);
});

test('mover de categoría por HTTP: el mozo recibe 403; a una archivada, 422 con el motivo; a una activa del mismo menú, 200', { skip: SKIP }, async () => {
  const [[p]] = await db.query('SELECT id, category_id FROM products WHERE tenant_id = ? AND code = ?', [T, 'latte']);
  const [[cur]] = await db.query('SELECT menu_id FROM menu_categories WHERE id = ?', [p.category_id]);
  const [arch] = await db.query("INSERT INTO menu_categories (tenant_id, menu_id, code, name, status) VALUES (?, ?, 'archi', 'Archivada', 'archived')", [T, cur.menu_id]);
  const [act] = await db.query("INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, 'otra', 'Otra')", [T, cur.menu_id]);

  const mozo = await req('PATCH', `/api/catalog/products/${p.id}`, mozoH, { categoryId: act.insertId });
  assert.equal(mozo.status, 403);
  const bad = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { categoryId: arch.insertId });
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /archivada/);
  const [om] = await db.query("INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, 'otro', 'Otro')", [T]);
  const [oc] = await db.query("INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, 'om', 'De otro menú')", [T, om.insertId]);
  const other = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { categoryId: oc.insertId });
  assert.equal(other.status, 422);
  assert.match((await other.json()).error, /otro menú/);
  assert.equal((await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { categoryId: 99999999 })).status, 422);
  assert.equal((await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { categoryId: 'abc' })).status, 422);
  assert.equal((await req('PATCH', `/api/catalog/products/99999999`, adminH, { categoryId: act.insertId })).status, 404);
  const ok = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { categoryId: act.insertId });
  assert.equal(ok.status, 200);
  assert.equal(Number((await ok.json()).category_id), act.insertId);
  const [[a]] = await db.query("SELECT actor_user_id FROM audit_log WHERE tenant_id = ? AND action = 'change_category' AND entity_id = ?", [T, p.id]);
  assert.ok(a && a.actor_user_id);
});
