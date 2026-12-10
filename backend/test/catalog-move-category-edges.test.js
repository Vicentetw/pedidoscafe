// Mover de categoría (5.7) — casos borde propuestos por QA: borrador enviado
// después de mover, ruteo por producto, promo ya puesta, stock, rechazo que no
// aplica otros campos, menú público. Sin Firebase.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const catalogSvc = require('../src/modules/catalog/catalog.service');
const catalogRepo = require('../src/modules/catalog/catalog.repository');
const orderSvc = require('../src/modules/orders/orders.service');
const promoSvc = require('../src/modules/promotions/promotions.service');

const T = 998998;
const staff = { kind: 'staff', actorId: null, req: {} };
const ctx = {};
const move = (pid, categoryId, extra = {}) => catalogSvc.updateProduct(T, pid, { categoryId, ...extra }, { appUser: { id: null } });
const draftWith = async (code) => {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, o.id, { productCode: code, qty: 1 }, staff);
  return o.id;
};
const stationOf = async (orderId) => Number((await db.query('SELECT station_id FROM order_items WHERE order_id = ?', [orderId]))[0][0].station_id);
const prod = async (id) => (await db.query('SELECT * FROM products WHERE id = ?', [id]))[0][0];
const auditCount = async (pid) => (await db.query(
  "SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND entity_type = 'product' AND entity_id = ? AND action IN ('update','change_category')", [T, pid]))[0][0].n;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Mover bordes', 'mover-bordes-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, ctx.branchId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'Principal']);
  const cat = async (code, name) => (await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, code, name]))[0].insertId;
  ctx.catA = await cat('comidas', 'Comidas');
  ctx.catB = await cat('cafeteria', 'Cafetería');
  const product = async (code, name) => (await db.query(
    'INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty) VALUES (?, ?, ?, ?, ?, 1, 10)',
    [T, ctx.catA, code, name, '1000.00']))[0].insertId;
  ctx.p1 = await product('p1', 'Uno'); ctx.p2 = await product('p2', 'Dos'); ctx.p3 = await product('p3', 'Tres'); ctx.p4 = await product('p4', 'Cuatro');
  const st = async (code) => (await db.query('INSERT INTO kitchen_stations (tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?)', [T, ctx.branchId, code, code]))[0].insertId;
  ctx.cocina = await st('cocina'); ctx.barra = await st('barra'); ctx.parrilla = await st('parrilla');
  const route = (col, id, sid) => db.query(`INSERT INTO product_station_routing (tenant_id, branch_id, ${col}, station_id) VALUES (?, ?, ?, ?)`, [T, ctx.branchId, id, sid]);
  await route('category_id', ctx.catA, ctx.cocina);
  await route('category_id', ctx.catB, ctx.barra);
  await route('product_id', ctx.p2, ctx.parrilla);
  const promo = await promoSvc.createPromotion(T, { code: 'comidas10', name: '10% Comidas', type: 'PERCENT', value: 10 }, {});
  await promoSvc.addRule(T, promo.id, { conditionType: 'CATEGORY', value: { categoryId: ctx.catA } }, {});
});
after(async () => { await resetTenant(T); await db.end().catch(() => {}); });

test('5.7(a) contrato: un borrador armado antes de mover toma la estación nueva al enviarse', async () => {
  const o = await draftWith('p1');
  await move(ctx.p1, ctx.catB);
  await orderSvc.submitOrder(T, o, staff);
  assert.equal(await stationOf(o), ctx.barra);
});

test('el ruteo por producto gana sobre la categoría y se mantiene después de mover', async () => {
  await move(ctx.p2, ctx.catB);
  const o = await draftWith('p2');
  await orderSvc.submitOrder(T, o, staff);
  assert.equal(await stationOf(o), ctx.parrilla);
});

test('contrato actual: la promo de la categoría vieja ya puesta en un borrador se conserva al enviarlo', async () => {
  const o = await draftWith('p3');
  await promoSvc.applyPromotion(T, o, 'comidas10', staff);
  await move(ctx.p3, ctx.catB);
  await orderSvc.submitOrder(T, o, staff);
  const [[r]] = await db.query('SELECT discount_total, total FROM orders WHERE id = ?', [o]);
  assert.equal(r.discount_total, '100.00');
  assert.equal(r.total, '900.00');
});

test('el stock sigue descontando del mismo contador antes y después de mover', async () => {
  const a = await draftWith('p4'); await orderSvc.submitOrder(T, a, staff);
  assert.equal((await prod(ctx.p4)).stock_qty, 9);
  await move(ctx.p4, ctx.catB);
  assert.equal((await prod(ctx.p4)).stock_qty, 9);
  const b = await draftWith('p4'); await orderSvc.submitOrder(T, b, staff);
  assert.equal((await prod(ctx.p4)).stock_qty, 8);
});

test('un rechazo no aplica los otros campos del mismo pedido ni deja auditoría', async () => {
  const before = await prod(ctx.p1);
  const n0 = await auditCount(ctx.p1);
  await assert.rejects(() => move(ctx.p1, 99999999, { name: 'No debe quedar' }), /no existe/);
  await assert.rejects(() => move(ctx.p1, ctx.catA, { name: 'No debe quedar' }).then(() => move(ctx.p1, 99999999, { name: 'Tampoco' })), /no existe/);
  const p = await prod(ctx.p1);
  assert.equal(p.name, 'No debe quedar'); // el segundo move válido sí guardó; el rechazado no
  assert.equal(Number(p.category_id), ctx.catA);
  assert.equal(await auditCount(ctx.p1), n0 + 2); // sólo el move válido: update + change_category
  assert.notEqual(before.name, p.name);
});

test('el menú público muestra el producto en la categoría nueva y no en la vieja', async () => {
  await move(ctx.p3, ctx.catB);
  const tree = await catalogRepo.buildPublicMenu(T, ctx.branchId);
  const cats = tree.flatMap((m) => m.categories);
  const has = (catId, pid) => (cats.find((c) => Number(c.id) === catId)?.products || []).some((p) => Number(p.id) === pid);
  assert.ok(has(ctx.catB, ctx.p3));
  assert.ok(!has(ctx.catA, ctx.p3));
});
