// R9: un valor de configuración de la SUCURSAL gana sobre el de la EMPRESA
// también en settingsRepo.get (antes ganaba la empresa: invitación, "Pagar
// mi parte", el mozo cobra, minutos sin uso del comensal). Y la reserva de
// stock lee su vencimiento con la sucursal del pedido.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const settingsRepo = require('../src/modules/platform/settings.repository');
const stockService = require('../src/modules/inventory/stock.service');
const { withTransaction } = require('../src/withTransaction');
const { resetTenant } = require('./helpers/db');
const { closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998988;
const ctx = {};

before(async () => {
  if (!RUN) return;
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Settings', 'settings-branch-test']);
  const [a] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'a', 'A']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'b', 'B']);
  ctx.a = a.insertId;
  ctx.b = b.insertId;
});

after(async () => {
  if (!RUN) return;
  await resetTenant(T);
  await closeDb();
});

test('la sucursal gana sobre la empresa; sin valor propio, vale el de la empresa', { skip: SKIP }, async () => {
  const keys = [
    ['tables.invite_minutes', 10, 45],
    ['orders.allow_individual_payment', false, true],
    ['staff.mozo_can_charge', false, true],
    ['tables.guest_idle_minutes', 30, 90],
  ];
  for (const [key, empresa, sucursal] of keys) {
    await settingsRepo.set(T, key, empresa);
    await settingsRepo.set(T, key, sucursal, { branchId: ctx.a });
    assert.deepEqual(await settingsRepo.get(T, key, ctx.a), sucursal, `${key}: sucursal A`);
    assert.deepEqual(await settingsRepo.get(T, key, ctx.b), empresa, `${key}: sucursal B usa la de empresa`);
    assert.deepEqual(await settingsRepo.get(T, key), empresa, `${key}: sin sucursal`);
    // get coincide con getAll (la pantalla de Configuración usa getAll)
    assert.deepEqual((await settingsRepo.getAll(T, ctx.a))[key], await settingsRepo.get(T, key, ctx.a));
  }
  assert.equal(await settingsRepo.get(T, 'no.existe', ctx.a), undefined);
});

test('la reserva de stock vence según la configuración de la sucursal del pedido', { skip: SKIP }, async () => {
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'm', 'M']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'c', 'C']);
  const [p] = await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'p', 'P', '100.00']);
  const [ing] = await db.query('INSERT INTO ingredients (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'leche', 'Leche']);
  const [r] = await db.query('INSERT INTO recipes (tenant_id, product_id) VALUES (?, ?)', [T, p.insertId]);
  await db.query('INSERT INTO recipe_items (tenant_id, recipe_id, ingredient_id, qty) VALUES (?, ?, ?, 1)', [T, r.insertId, ing.insertId]);
  await db.query('INSERT INTO stock (tenant_id, branch_id, ingredient_id, qty_on_hand) VALUES (?, ?, ?, 10)', [T, ctx.a, ing.insertId]);
  const [o] = await db.query(
    "INSERT INTO orders (public_id, tenant_id, branch_id, channel) VALUES ('01TESTRESERVATIONBRANCH001', ?, ?, 'COUNTER')", [T, ctx.a]
  );
  await settingsRepo.set(T, 'orders.reservation_ttl_minutes', 200);
  await settingsRepo.set(T, 'orders.reservation_ttl_minutes', 5, { branchId: ctx.a });

  const out = await withTransaction((conn) =>
    stockService.reserveForOrder(T, ctx.a, o.insertId, [{ product_id: p.insertId, qty: 1, name_snapshot: 'P' }], conn));
  assert.equal(out.ok, true);
  const [[row]] = await db.query(
    'SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), expires_at) AS mins FROM stock_reservations WHERE tenant_id = ? AND order_id = ?', [T, o.insertId]
  );
  assert.ok(row.mins <= 5, `vence a los 5 min de la sucursal, no a los 200 de la empresa (quedan ${row.mins})`);
});
