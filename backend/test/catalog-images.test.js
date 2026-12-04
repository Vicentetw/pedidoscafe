// Fotos del menú: subida por el backend a Cloudinary / Firebase Storage.
// Con un proveedor FALSO (no toca ningún servicio real). Verifica:
// permisos, aislamiento entre empresas, tipo real por magic bytes, tope de
// 2 MB, reemplazo/borrado de la foto vieja SÓLO si es nuestra y de esa
// empresa, y que el menú público la muestre.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const { resetTenant } = require('./helpers/db');
const images = require('../src/modules/catalog/imageStorage');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998957;
const T2 = 998958;
const UID_ADMIN = 'test-img-admin';
const UID_MOZO = 'test-img-mozo';
const UID_OTHER = 'test-img-other';

let srv, adminH, mozoH, otherH;
const ids = {};
const stored = new Map(); // key -> bytes
const removed = [];

const fake = {
  name: 'fake',
  async put(key, buf, type) { stored.set(key, buf.length); return `https://img.test/${key}.${type.ext}`; },
  keyFromUrl(url) { const m = /^https:\/\/img\.test\/(.+)\.[a-z]+$/.exec(url || ''); return m ? m[1] : null; },
  async remove(key) { removed.push(key); stored.delete(key); },
};

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);

async function cleanup() {
  for (const t of [T, T2]) {
    await db.query('DELETE FROM audit_log WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM products WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM menu_categories WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM menus WHERE tenant_id = ?', [t]);
    await db.query('DELETE FROM user_roles WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [t]);
    await db.query('DELETE FROM user_permissions WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [t]);
    await db.query('DELETE FROM app_users WHERE tenant_id = ?', [t]);
    await resetTenant(t);
  }
}

async function seedProduct(t, code, imageUrl = null) {
  const [m] = await db.query('INSERT INTO menus (tenant_id, code, name) VALUES (?, ?, ?)', [t, `m-${code}`, 'Menú']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [t, m.insertId, `c-${code}`, 'Cafés']);
  const [p] = await db.query(
    'INSERT INTO products (tenant_id, category_id, code, name, base_price, image_url) VALUES (?, ?, ?, ?, 1000, ?)',
    [t, c.insertId, code, 'Café', imageUrl]
  );
  return p.insertId;
}

before(async () => {
  if (!RUN) return;
  images.__setDriverForTests(fake);
  srv = await startTestServer();
  await cleanup();
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?), (?, ?, ?)',
    [T, 'Fotos', 'fotos-test', T2, 'Fotos otra', 'fotos-otra-test']);
  adminH = await getTestAuthHeaders(UID_ADMIN, { isSuperadmin: false, tenantId: T, roleCodes: ['admin_general'] });
  mozoH = await getTestAuthHeaders(UID_MOZO, { isSuperadmin: false, tenantId: T, roleCodes: ['mozo'] });
  otherH = await getTestAuthHeaders(UID_OTHER, { isSuperadmin: false, tenantId: T2, roleCodes: ['admin_general'] });
  ids.p = await seedProduct(T, 'cafe');
  ids.foreign = await seedProduct(T, 'ajena', `https://img.test/${images.prefixFor(T2)}p1-zzz.webp`);
  ids.other = await seedProduct(T2, 'cafe2');
});

after(async () => {
  if (!RUN) return;
  images.__setDriverForTests(null);
  for (const u of [UID_ADMIN, UID_MOZO, UID_OTHER]) await deleteTestUser(u).catch(() => {});
  await cleanup();
  await srv.close();
  await closeDb();
});

const put = (id, headers, buf, type = 'image/webp') =>
  fetch(`${srv.baseUrl}/api/catalog/products/${id}/image`, { method: 'PUT', headers: { ...headers, 'Content-Type': type }, body: buf });
const del = (id, headers) => fetch(`${srv.baseUrl}/api/catalog/products/${id}/image`, { method: 'DELETE', headers });
const imageOf = async (id) => (await db.query('SELECT image_url FROM products WHERE id = ?', [id]))[0][0].image_url;

test('el admin sube una foto: queda guardada bajo su empresa y en el producto', { skip: SKIP }, async () => {
  const r = await put(ids.p, adminH, WEBP);
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.match(body.image_url, new RegExp(`^https://img\\.test/pedidoscofee/t${T}/p${ids.p}-.+\\.webp$`));
  assert.equal(await imageOf(ids.p), body.image_url);
  const [[a]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'set_image'", [T]);
  assert.equal(a.n, 1);
});

test('reemplazar la foto borra la vieja', { skip: SKIP }, async () => {
  const old = await imageOf(ids.p);
  const r = await put(ids.p, adminH, JPEG, 'image/jpeg');
  assert.equal(r.status, 200);
  assert.match(await imageOf(ids.p), /\.jpg$/);
  assert.ok(removed.includes(fake.keyFromUrl(old)), 'se borró la foto anterior');
});

test('un mozo (sin catalog:manage) no puede subir ni quitar fotos', { skip: SKIP }, async () => {
  const before = await imageOf(ids.p);
  assert.equal((await put(ids.p, mozoH, WEBP)).status, 403);
  assert.equal((await del(ids.p, mozoH)).status, 403);
  assert.equal(await imageOf(ids.p), before);
});

test('otra empresa no puede tocar la foto de un producto ajeno', { skip: SKIP }, async () => {
  const before = await imageOf(ids.p);
  assert.equal((await put(ids.p, otherH, WEBP)).status, 404);
  assert.equal((await del(ids.p, otherH)).status, 404);
  assert.equal(await imageOf(ids.p), before);
});

test('rechaza lo que no es una foto aunque diga image/png, y lo vacío', { skip: SKIP }, async () => {
  const r = await put(ids.p, adminH, Buffer.from('<script>alert(1)</script> no soy una imagen'), 'image/png');
  assert.equal(r.status, 415);
  assert.equal((await put(ids.p, adminH, Buffer.alloc(0))).status, 422);
});

test('rechaza fotos de más de 2 MB con un mensaje claro (413)', { skip: SKIP }, async () => {
  const big = Buffer.concat([WEBP, Buffer.alloc(images.MAX_BYTES + 10)]);
  const r = await put(ids.p, adminH, big);
  assert.equal(r.status, 413);
  assert.match((await r.json()).error, /2 MB/);
});

test('el listado del catálogo devuelve la URL de la foto', { skip: SKIP }, async () => {
  const [[row]] = await db.query('SELECT image_url FROM products WHERE id = ?', [ids.p]);
  const prods = await require('../src/modules/catalog/catalog.service').listProducts(T, {});
  assert.equal(prods.find((p) => p.id === ids.p).image_url, row.image_url);
});

test('quitar la foto la borra; una URL de OTRA empresa nunca se borra del proveedor', { skip: SKIP }, async () => {
  const old = await imageOf(ids.p);
  const r = await del(ids.p, adminH);
  assert.equal(r.status, 200);
  assert.equal(await imageOf(ids.p), null);
  assert.ok(removed.includes(fake.keyFromUrl(old)));

  const n = removed.length;
  assert.equal((await put(ids.foreign, adminH, WEBP)).status, 200);
  assert.equal(removed.length, n, 'no borró la foto de la otra empresa');
});

test('sin proveedor configurado responde 503 y no toca el producto', { skip: SKIP }, async () => {
  images.__setDriverForTests(null);
  try {
    const before = await imageOf(ids.p);
    const r = await put(ids.p, adminH, WEBP);
    assert.equal(r.status, 503);
    assert.equal(await imageOf(ids.p), before);
  } finally {
    images.__setDriverForTests(fake);
  }
});

test('firma de Cloudinary: parámetros ordenados + secret, SHA-1 (ejemplo de su documentación)', () => {
  // https://cloudinary.com/documentation/authentication_signatures
  assert.equal(
    images.cloudinarySign({ timestamp: 1315060510, public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' }, 'abcd'),
    'bfd09f95f331f558cbd1320e67aa8d488770583e'
  );
});
