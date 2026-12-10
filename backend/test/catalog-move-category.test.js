// Mover un producto de categoría (KNOWN_ISSUES 5.7). El producto conserva su
// identidad (mismo id, sin duplicarse); los pedidos ya hechos conservan su
// estación, precio y total; los nuevos van a la estación de la categoría
// nueva y las promos por categoría se evalúan con la nueva. Sólo se puede
// mover a una categoría activa del mismo menú. Queda auditado quién y cuándo.
// Sin Firebase (services directos).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const catalogSvc = require('../src/modules/catalog/catalog.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const promoSvc = require('../src/modules/promotions/promotions.service');
const analytics = require('../src/modules/analytics/analytics.service');

const T = 998996;
const T_OTHER = 998997;
const UID = 'test-move-cat-admin';
const staff = { kind: 'staff', actorId: null, req: {} };
const ctx = {};
const arDay = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 10);

const prod = async () => (await db.query('SELECT * FROM products WHERE id = ?', [ctx.pid]))[0][0];
const itemOf = async (orderId) => (await db.query('SELECT * FROM order_items WHERE order_id = ?', [orderId]))[0];
const ticketStations = async (orderId) =>
  (await db.query('SELECT station_id FROM kitchen_tickets WHERE order_id = ? ORDER BY id', [orderId]))[0].map((r) => r.station_id);
async function counterOrder({ promo } = {}) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, staff);
  if (promo) await promoSvc.applyPromotion(T, o.id, promo, staff);
  return o.id;
}
const move = (categoryId) => catalogSvc.updateProduct(T, ctx.pid, { categoryId }, { appUser: { id: ctx.userId } });

before(async () => {
  await resetTenant(T);
  await resetTenant(T_OTHER);
  await db.query('DELETE FROM app_users WHERE firebase_uid = ?', [UID]).catch(() => {});
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Mover categoría', 'mover-cat-test']);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T_OTHER, 'Otra', 'mover-cat-otra']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, ctx.branchId);
  const [u] = await db.query(
    "INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, status) VALUES (?, 'mover-cat@test.local', 'Dueño', ?, 'active')", [UID, T]);
  ctx.userId = u.insertId;

  const [m1] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'Principal']);
  const [m2] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'n', 'Noche']);
  const cat = async (menuId, code, name, extra = '') => {
    const [r] = await db.query(`INSERT INTO menu_categories (tenant_id, menu_id, code, name${extra ? ', status' : ''}) VALUES (?, ?, ?, ?${extra ? ', ?' : ''})`,
      extra ? [T, menuId, code, name, extra] : [T, menuId, code, name]);
    return r.insertId;
  };
  ctx.catA = await cat(m1.insertId, 'comidas', 'Comidas');
  ctx.catB = await cat(m1.insertId, 'cafeteria', 'Cafetería');
  ctx.catArchived = await cat(m1.insertId, 'vieja', 'Vieja', 'archived');
  ctx.catDeleted = await cat(m1.insertId, 'borrada', 'Borrada');
  await db.query('UPDATE menu_categories SET deleted_at = NOW() WHERE id = ?', [ctx.catDeleted]);
  ctx.catOtherMenu = await cat(m2.insertId, 'tragos', 'Tragos');
  const [om] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T_OTHER, 'p', 'P']);
  const [oc] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T_OTHER, om.insertId, 'x', 'Ajena']);
  ctx.catOtherTenant = oc.insertId;

  const [p] = await db.query(
    'INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty) VALUES (?, ?, ?, ?, ?, 1, 10)',
    [T, ctx.catA, 'cafe', 'Café', '1000.00']);
  ctx.pid = p.insertId;

  const station = async (code, name) => {
    const [r] = await db.query('INSERT INTO kitchen_stations (tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?)', [T, ctx.branchId, code, name]);
    return r.insertId;
  };
  ctx.cocina = await station('cocina', 'Cocina');
  ctx.barra = await station('barra', 'Barra');
  await db.query('INSERT INTO product_station_routing (tenant_id, branch_id, category_id, station_id) VALUES (?, ?, ?, ?)', [T, ctx.branchId, ctx.catA, ctx.cocina]);
  await db.query('INSERT INTO product_station_routing (tenant_id, branch_id, category_id, station_id) VALUES (?, ?, ?, ?)', [T, ctx.branchId, ctx.catB, ctx.barra]);

  const promo = await promoSvc.createPromotion(T, { code: 'cafeteria10', name: '10% Cafetería', type: 'PERCENT', value: 10 }, {});
  await promoSvc.addRule(T, promo.id, { conditionType: 'CATEGORY', value: { categoryId: ctx.catB } }, {});
});

after(async () => {
  await resetTenant(T);
  await resetTenant(T_OTHER);
  await db.query('DELETE FROM app_users WHERE firebase_uid = ?', [UID]).catch(() => {});
  await db.end().catch(() => {});
});

test('antes de mover: el pedido va a la estación de su categoría y la promo de otra categoría no aplica', async () => {
  ctx.oldOrder = await counterOrder();
  await orderSvc.submitOrder(T, ctx.oldOrder, staff);
  await paySvc.chargeOrder(T, ctx.oldOrder, { provider: 'CASH' }, staff);
  const [it] = await itemOf(ctx.oldOrder);
  assert.equal(Number(it.station_id), ctx.cocina);
  assert.deepEqual((await ticketStations(ctx.oldOrder)).map(Number), [ctx.cocina]);
  const draft = await counterOrder();
  await assert.rejects(() => promoSvc.applyPromotion(T, draft, 'cafeteria10', staff), /categoría/);

  ctx.oldOrderRow = (await db.query('SELECT subtotal, discount_total, total, status, payment_status FROM orders WHERE id = ?', [ctx.oldOrder]))[0][0];
  ctx.oldItem = it;
  ctx.oldPayments = (await db.query('SELECT id, amount, status FROM payments WHERE order_id = ? ORDER BY id', [ctx.oldOrder]))[0];
  ctx.before = await prod();
  const day = arDay(Date.now());
  ctx.range = { from: day, to: day };
  ctx.reportBefore = await analytics.salesReport(T, { branchId: ctx.branchId, ...ctx.range, by: 'product' });
  ctx.catReportBefore = await analytics.salesReport(T, { branchId: ctx.branchId, ...ctx.range, by: 'category' });
});

test('mover a una categoría archivada, de otro menú, borrada o de otra empresa se rechaza y no cambia nada', async () => {
  await assert.rejects(() => move(ctx.catArchived), /archivada/);
  await assert.rejects(() => move(ctx.catOtherMenu), /otro menú/);
  await assert.rejects(() => move(ctx.catDeleted), /no existe/);
  await assert.rejects(() => move(ctx.catOtherTenant), /no existe/);
  const p = await prod();
  assert.equal(Number(p.category_id), ctx.catA);
  const [[n]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'change_category'", [T]);
  assert.equal(n.n, 0);
});

test('mover a una categoría activa del mismo menú: mismo producto, sin duplicar, sin tocar precio ni stock, y queda auditado', async () => {
  const res = await move(ctx.catB);
  assert.equal(Number(res.id), ctx.pid);
  assert.equal(Number(res.category_id), ctx.catB);
  const p = await prod();
  assert.equal(p.base_price, ctx.before.base_price);
  assert.equal(p.stock_qty, ctx.before.stock_qty);
  assert.equal(p.track_stock, ctx.before.track_stock);
  assert.equal(p.code, 'cafe');
  assert.equal(Number(p.updated_by), ctx.userId);
  const [[cnt]] = await db.query("SELECT COUNT(*) n FROM products WHERE tenant_id = ? AND code = 'cafe'", [T]);
  assert.equal(cnt.n, 1);

  const [rows] = await db.query(
    "SELECT actor_user_id, before_json, after_json, created_at FROM audit_log WHERE tenant_id = ? AND entity_type = 'product' AND entity_id = ? AND action = 'change_category'",
    [T, ctx.pid]);
  assert.equal(rows.length, 1);
  const a = rows[0];
  assert.equal(Number(a.actor_user_id), ctx.userId);
  assert.ok(a.created_at);
  const bj = typeof a.before_json === 'string' ? JSON.parse(a.before_json) : a.before_json;
  const aj = typeof a.after_json === 'string' ? JSON.parse(a.after_json) : a.after_json;
  assert.equal(Number(bj.category_id), ctx.catA);
  assert.equal(bj.category_name, 'Comidas');
  assert.equal(Number(aj.category_id), ctx.catB);
  assert.equal(aj.category_name, 'Cafetería');
});

test('el pedido ya hecho conserva su estación, precio, total y pago', async () => {
  const [it] = await itemOf(ctx.oldOrder);
  assert.equal(Number(it.station_id), ctx.cocina);
  assert.equal(it.unit_price, ctx.oldItem.unit_price);
  assert.equal(it.line_total, ctx.oldItem.line_total);
  assert.equal(it.name_snapshot, ctx.oldItem.name_snapshot);
  assert.equal(Number(it.product_id), ctx.pid);
  assert.deepEqual((await ticketStations(ctx.oldOrder)).map(Number), [ctx.cocina]);
  const [[o]] = await db.query('SELECT subtotal, discount_total, total, status, payment_status FROM orders WHERE id = ?', [ctx.oldOrder]);
  assert.deepEqual(o, ctx.oldOrderRow);
  const [pays] = await db.query('SELECT id, amount, status FROM payments WHERE order_id = ? ORDER BY id', [ctx.oldOrder]);
  assert.deepEqual(pays, ctx.oldPayments);
});

test('las ventas del producto no cambian al moverlo (mismo producto, cantidad e importes)', async () => {
  const after = await analytics.salesReport(T, { branchId: ctx.branchId, ...ctx.range, by: 'product' });
  assert.deepEqual(after.totals, ctx.reportBefore.totals);
  assert.deepEqual(after.rows, ctx.reportBefore.rows);
});

// order_items.category_id (migración 0016) guarda la categoría al agregar el
// ítem: el reporte por categoría deja lo vendido antes en la de antes.
test('el reporte por categoría mantiene las ventas viejas en la categoría de antes', async () => {
  const [it] = await itemOf(ctx.oldOrder);
  assert.equal(Number(it.category_id), ctx.catA);
  const after = await analytics.salesReport(T, { branchId: ctx.branchId, ...ctx.range, by: 'category' });
  assert.deepEqual(after.rows, ctx.catReportBefore.rows);
});

test('un pedido nuevo va a la estación de la categoría nueva y toma la promo de esa categoría', async () => {
  const o = await counterOrder({ promo: 'cafeteria10' });
  const order = await orderSvc.submitOrder(T, o, staff);
  const [it] = await itemOf(o);
  assert.equal(Number(it.station_id), ctx.barra);
  assert.deepEqual((await ticketStations(o)).map(Number), [ctx.barra]);
  const [[row]] = await db.query('SELECT subtotal, discount_total, total FROM orders WHERE id = ?', [o]);
  assert.equal(row.subtotal, '1000.00');
  assert.equal(row.discount_total, '100.00');
  assert.equal(row.total, '900.00');
  assert.ok(order);
  await paySvc.chargeOrder(T, o, { provider: 'CASH' }, staff);
  const rep = await analytics.salesReport(T, { branchId: ctx.branchId, ...ctx.range, by: 'category' });
  const byLabel = Object.fromEntries(rep.rows.map((r) => [r.label, r]));
  assert.equal(byLabel['Comidas'].gross, '1000.00'); // la venta de antes de mover
  assert.equal(byLabel['Cafetería'].gross, '1000.00'); // la nueva
  const [newItem] = await itemOf(o);
  assert.equal(Number(newItem.category_id), ctx.catB);
  assert.equal(rep.totals.ordersCount, 2);
});

test('editar otros datos sin cambiar la categoría no registra un movimiento', async () => {
  await catalogSvc.updateProduct(T, ctx.pid, { categoryId: ctx.catB, name: 'Café de especialidad' }, { appUser: { id: ctx.userId } });
  const [[n]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'change_category'", [T]);
  assert.equal(n.n, 1);
  const p = await prod();
  assert.equal(p.name, 'Café de especialidad');
  assert.equal(Number(p.category_id), ctx.catB);
});

test('un producto cuya categoría actual se archivó igual se puede mover a una activa del mismo menú', async () => {
  await db.query("UPDATE menu_categories SET status = 'archived' WHERE id = ?", [ctx.catB]);
  try {
    const res = await move(ctx.catA);
    assert.equal(Number(res.category_id), ctx.catA);
  } finally {
    await db.query("UPDATE menu_categories SET status = 'active' WHERE id = ?", [ctx.catB]);
  }
});
