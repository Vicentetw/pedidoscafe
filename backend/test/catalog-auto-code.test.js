// Menú: el código se arma solo desde el nombre (o se pasa a minúsculas si
// alguien lo escribe), y editar/borrar un producto desde la pantalla.
// Reporte del dueño 2026-12-09: "puse mayúscula y no me lo tomó, sin aviso".
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998977;
const UID_ADMIN = 'test-autocode-admin';
const UID_MOZO = 'test-autocode-mozo';

let srv;
let adminH;
let mozoH;

async function cleanup() {
  await db.query('DELETE FROM audit_log WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM products WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM menu_categories WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM menus WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM user_roles WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM user_permissions WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM app_users WHERE tenant_id = ?', [T]);
  await db.query('DELETE FROM tenants WHERE id = ?', [T]);
}

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await cleanup();
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Código automático', 'codigo-auto-test']);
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

let menuId;
let catId;

test('menú sin código: se arma solo desde el nombre', { skip: SKIP }, async () => {
  const r = await req('POST', '/api/catalog/menus', adminH, { name: 'Menú Principal' });
  assert.equal(r.status, 201);
  const m = await r.json();
  assert.equal(m.code, 'menu-principal');
  menuId = m.id;
});

test('categoría con mayúsculas en el código: se acepta en minúsculas', { skip: SKIP }, async () => {
  const r = await req('POST', '/api/catalog/categories', adminH, { menuId, code: 'Bebidas', name: 'Bebidas' });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).code, 'bebidas');
});

test('categoría sin código: sin tildes ni espacios, y no choca con otra igual', { skip: SKIP }, async () => {
  const a = await req('POST', '/api/catalog/categories', adminH, { menuId, name: 'Cafetería Especial' });
  assert.equal(a.status, 201);
  const ca = await a.json();
  assert.equal(ca.code, 'cafeteria-especial');
  catId = ca.id;
  const b = await req('POST', '/api/catalog/categories', adminH, { menuId, name: 'Cafetería  especial!' });
  assert.equal(b.status, 201);
  assert.equal((await b.json()).code, 'cafeteria-especial-2');
});

test('código escrito con símbolos: 422 que dice qué corregir', { skip: SKIP }, async () => {
  const r = await req('POST', '/api/catalog/categories', adminH, { menuId, code: 'café!', name: 'Otra' });
  assert.equal(r.status, 422);
  const body = await r.json();
  assert.match(body.details.map((d) => d.message).join(' '), /minúsculas/);
});

test('producto sin código; borrado y vuelto a crear con el mismo nombre reusa el código (como otros sistemas, 2026-12-09)', { skip: SKIP }, async () => {
  const a = await req('POST', '/api/catalog/products', adminH, { categoryId: catId, name: 'Café con Leche', basePrice: 1500 });
  assert.equal(a.status, 201);
  const p = await a.json();
  assert.equal(p.code, 'cafe-con-leche');
  assert.equal((await req('DELETE', `/api/catalog/products/${p.id}`, adminH)).status, 204);
  const b = await req('POST', '/api/catalog/products', adminH, { categoryId: catId, name: 'Café con Leche', basePrice: 1600 });
  assert.equal(b.status, 201);
  const nb = await b.json();
  assert.equal(nb.code, 'cafe-con-leche', 'el código del borrado queda libre');
  // el borrado sigue en la base (borrado lógico), con el código liberado
  const [[old]] = await db.query('SELECT code, deleted_at FROM products WHERE id = ?', [p.id]);
  assert.ok(old.deleted_at);
  assert.notEqual(old.code, 'cafe-con-leche');
});

test('editar producto: nombre y precio; borrarlo lo saca de la lista; el mozo no puede', { skip: SKIP }, async () => {
  const p = await (await req('POST', '/api/catalog/products', adminH, { categoryId: catId, name: 'Medialuna', basePrice: 800 })).json();
  const n = await req('PATCH', `/api/catalog/products/${p.id}`, adminH, { name: 'Medialuna de manteca' });
  assert.equal(n.status, 200);
  assert.equal((await n.json()).name, 'Medialuna de manteca');
  const pr = await req('PUT', `/api/catalog/products/${p.id}/price`, adminH, { basePrice: 950 });
  assert.equal(pr.status, 200);
  assert.equal(Number((await pr.json()).base_price), 950);
  assert.equal((await req('DELETE', `/api/catalog/products/${p.id}`, mozoH)).status, 403);
  assert.equal((await req('DELETE', `/api/catalog/products/${p.id}`, adminH)).status, 204);
  const list = await (await req('GET', `/api/catalog/products?categoryId=${catId}`, adminH)).json();
  assert.ok(!list.data.some((x) => x.id === p.id));
});

// 5.4 (2026-12-09): el código también se puede escribir y cambiar a mano
// (empresas que ya tienen sus códigos).
test('editar el código del producto: en minúsculas, único entre los activos; el de uno borrado se puede reusar', { skip: SKIP }, async () => {
  const a = await (await req('POST', '/api/catalog/products', adminH, { categoryId: catId, code: 'A-100', name: 'Alfajor', basePrice: 700 })).json();
  assert.equal(a.code, 'a-100');
  const b = await (await req('POST', '/api/catalog/products', adminH, { categoryId: catId, name: 'Budín', basePrice: 900 })).json();
  const ok = await req('PATCH', `/api/catalog/products/${b.id}`, adminH, { code: 'B-200' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).code, 'b-200');
  // el mismo código que otro producto: 409
  assert.equal((await req('PATCH', `/api/catalog/products/${b.id}`, adminH, { code: 'a-100' })).status, 409);
  // borrado el que lo tenía, el código queda libre
  assert.equal((await req('DELETE', `/api/catalog/products/${a.id}`, adminH)).status, 204);
  const reuse = await req('PATCH', `/api/catalog/products/${b.id}`, adminH, { code: 'a-100' });
  assert.equal(reuse.status, 200);
  assert.equal((await reuse.json()).code, 'a-100');
  // poner el mismo que ya tiene no es error
  assert.equal((await req('PATCH', `/api/catalog/products/${b.id}`, adminH, { code: 'a-100' })).status, 200);
  // símbolos: 422 que dice qué corregir
  const bad = await req('PATCH', `/api/catalog/products/${b.id}`, adminH, { code: 'b 200!' });
  assert.equal(bad.status, 422);
  // el mozo no puede
  assert.equal((await req('PATCH', `/api/catalog/products/${b.id}`, mozoH, { code: 'zz' })).status, 403);
});

test('categoría borrada: su código se puede volver a usar; un código de menú de más de 40 letras da 422 claro', { skip: SKIP }, async () => {
  const c1 = await (await req('POST', '/api/catalog/categories', adminH, { menuId, code: 'postres', name: 'Postres' })).json();
  assert.equal((await req('DELETE', `/api/catalog/categories/${c1.id}`, adminH)).status, 204);
  const c2 = await req('POST', '/api/catalog/categories', adminH, { menuId, code: 'postres', name: 'Postres nuevos' });
  assert.equal(c2.status, 201);
  assert.equal((await c2.json()).code, 'postres');
  const long = await req('POST', '/api/catalog/menus', adminH, { code: 'a'.repeat(45), name: 'Largo' });
  assert.equal(long.status, 422);
});
