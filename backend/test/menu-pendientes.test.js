// Números de lo pendiente en el menú (KNOWN_ISSUES 5.61, paso 2): cuentan
// trabajo sin hacer, lo mismo que muestra cada pantalla, y bajan al resolverlo.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const waiterCalls = require('../src/modules/tables/waiterCalls');
const billRequests = require('../src/modules/tables/billRequests');
const orderSvc = require('../src/modules/orders/orders.service');
const kitchen = require('../src/modules/orders/kitchen.service');
const kitchenRepo = require('../src/modules/orders/kitchen.repository');
const recon = require('../src/modules/payments/reconciliation.service');
const notices = require('../src/modules/notices/notices.service');

const { skip: SKIP } = integrationEnv();
const T = 998961;
const OTHER = 998962;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null };
const ctx = {};
let n = 0;

before(async () => {
  if (SKIP) return;
  for (const t of [T, OTHER]) {
    await resetTenant(t);
    await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [t, 'Pendientes', `pendientes-${t}`]);
  }
  const branch = async (t, code) => (await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [t, code, code]))[0].insertId;
  ctx.b = await branch(T, 'centro');
  ctx.b2 = await branch(T, 'norte');
  ctx.other = await branch(OTHER, 'ajena');
  await openCash(T, ctx.b);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
// Cada prueba arranca sin nada pendiente.
beforeEach(async () => {
  if (SKIP) return;
  waiterCalls._resetForTests(); billRequests._resetForTests(); recon._resetCountCache();
  await db.query("UPDATE kitchen_tickets SET status = 'DELIVERED' WHERE tenant_id = ?", [T]);
  await db.query("UPDATE orders SET status = 'CANCELLED', held_at = NULL WHERE tenant_id = ?", [T]);
  await db.query("UPDATE table_sessions SET status = 'CLOSED' WHERE tenant_id = ?", [T]);
});
after(async () => {
  if (!SKIP) { await resetTenant(T); await resetTenant(OTHER); }
  await db.end().catch(() => {});
});

const user = (...perms) => ({ id: 1, isSuperadmin: false, defaultBranchId: null, permissions: new Set(perms) });
const ALL = ['tables:view', 'kitchen:view', 'orders:view', 'payments:view'];
const ver = (perms = ALL, branchId = ctx.b, t = T) => notices.summary(t, branchId, user(...perms));
const confirmQr = (on) => db.query(
  "REPLACE INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'tables.confirm_first_qr_order', ?)", [T, ctx.b, on ? 'true' : 'false']);
async function mesa() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.b, `P${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.b, t.insertId);
  const st = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const [[s]] = await db.query('SELECT s.id, p.id AS pid FROM table_sessions s JOIN session_participants p ON p.session_id = s.id WHERE s.public_id = ?', [st.session.id]);
  return s;
}
async function pide(s, by) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.b, sessionId: s?.id, participantId: s?.pid, channel: s ? 'TABLE' : 'COUNTER' }, by);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, by);
  await orderSvc.submitOrder(T, o.id, by);
  return o.id;
}
const ticket = async (orderId) => (await db.query('SELECT id FROM kitchen_tickets WHERE order_id = ?', [orderId]))[0][0].id;

test('sin nada pendiente, todo en cero', { skip: SKIP }, async () => {
  const r = await ver();
  assert.deepEqual([r.branchId, r.salon.count, r.deliver.count, r.kitchen.count, r.caja.count, r.orders.count, r.total], [ctx.b, 0, 0, 0, 0, 0, 0]);
});

test('Salón: una mesa que llama y además pide la cuenta cuenta una sola vez', { skip: SKIP }, async () => {
  const a = await mesa(); const b = await mesa();
  waiterCalls.call(T, a.id, 'Ana');
  billRequests.request(T, a.id, { by: 'Ana', participantId: a.pid });
  assert.equal((await ver()).salon.count, 1);
  waiterCalls.call(T, b.id, 'Ana');
  assert.equal((await ver()).salon.count, 2);
  waiterCalls.clear(T, b.id);
  billRequests.ack(T, a.id);
  waiterCalls.clear(T, a.id);
  const r = await ver();
  assert.equal(r.salon.count, 0, 'ya van con la cuenta');
  assert.equal(r.caja.bills, 1, 'para Caja sigue faltando cobrarla');
  assert.equal(r.total, 1);
  await db.query("UPDATE table_sessions SET status = 'PAID' WHERE id = ?", [a.id]);
  assert.equal((await ver()).caja.bills, 0, 'paga: resuelto');
});

test('Salón: el primer pedido por QR sin confirmar cuenta, y no está en Cocina', { skip: SKIP }, async () => {
  await confirmQr(true);
  const s = await mesa();
  await pide(s, guest);
  await confirmQr(false);
  const r = await ver();
  assert.deepEqual([r.salon.count, r.kitchen.count, r.total], [1, 0, 1]);
});

test('Cocina y Para entregar: el número sigue al pedido y coincide con cada pantalla', { skip: SKIP }, async () => {
  const s = await mesa();
  const t = await ticket(await pide(s, staff));
  await pide(null, staff);
  const same = async (q, d) => {
    const r = await ver();
    assert.deepEqual([r.kitchen.count, r.deliver.count], [q, d]);
    assert.equal((await kitchenRepo.listBoard(T, ctx.b, { status: 'QUEUED' })).length, q);
    assert.equal((await kitchenRepo.listToDeliver(T, ctx.b)).length, d);
  };
  await same(2, 0);
  await kitchen.advanceTicket(T, t, {}, null);
  await same(1, 0);
  await kitchen.advanceTicket(T, t, {}, null);
  await same(1, 1);
  await kitchen.advanceTicket(T, t, {}, null);
  await same(1, 0);
});

test('Demorados: rojo donde corresponde, y una mesa con dos pedidos cuenta una vez en Pedidos', { skip: SKIP }, async () => {
  const s = await mesa();
  const a = await pide(s, staff); const b = await pide(s, staff);
  let r = await ver();
  assert.deepEqual([r.orders.count, r.kitchen.late], [0, false]);
  await db.query('UPDATE orders SET ordered_at = CURRENT_TIMESTAMP - INTERVAL 25 MINUTE WHERE id IN (?, ?)', [a, b]);
  await db.query('UPDATE kitchen_tickets SET created_at = CURRENT_TIMESTAMP - INTERVAL 25 MINUTE WHERE order_id IN (?, ?)', [a, b]);
  r = await ver();
  assert.deepEqual([r.orders.count, r.kitchen.late, r.late], [1, true, true]);
  assert.equal(r.total, 2, 'Pedidos no suma: son los mismos dos de Cocina');
});

test('el total cuenta lo demorado que no está en otro número: preparándose hace mucho, o si no ve Cocina', { skip: SKIP }, async () => {
  const id = await pide(await mesa(), staff);
  await db.query('UPDATE orders SET ordered_at = CURRENT_TIMESTAMP - INTERVAL 25 MINUTE WHERE id = ?', [id]);
  assert.equal((await ver()).total, 1, 'sin empezar: ya está en Cocina');
  assert.equal((await ver(['orders:view'])).total, 1, 'no ve Cocina: lo cuenta por Pedidos');
  await kitchen.advanceTicket(T, await ticket(id), {}, null);
  const r = await ver();
  assert.deepEqual([r.kitchen.count, r.orders.count, r.total, r.late], [0, 1, 1, true]);
});

test('muchos celulares a la vez: pocas lecturas, y nadie recibe un dato anterior a su pedido', { skip: SKIP }, async () => {
  await ver(); // Conciliación ya contada
  const real = db.query;
  let reads = 0; let now = 0; let most = 0;
  db.query = async function q(sql, ...a) {
    if (!String(sql).includes('tables_json')) return real.call(this, sql, ...a);
    reads += 1; now += 1; most = Math.max(most, now);
    try { return await real.call(this, sql, ...a); } finally { now -= 1; }
  };
  try {
    const first = Promise.all(Array.from({ length: 10 }, () => ver()));
    await pide(null, staff);
    const later = await Promise.all(Array.from({ length: 10 }, () => ver()));
    await first;
    assert.ok(later.every((r) => r.kitchen.count === 1), 'los que preguntan después ven el pedido');
    assert.equal(most, 1, 'una lectura a la vez');
    assert.ok(reads < 10, `20 pedidos, lecturas: ${reads}`);
  } finally { db.query = real; }
});

test('si Conciliación falla, los demás números siguen', { skip: SKIP }, async () => {
  await pide(null, staff);
  const real = recon.countCases;
  recon.countCases = async () => { throw new Error('caída'); };
  try {
    const r = await ver();
    assert.deepEqual([r.caja, r.kitchen.count, r.total], [null, 1, 1]);
  } finally { recon.countCases = real; }
});

test('Caja: suma los casos de Conciliación y baja apenas se archivan', { skip: SKIP }, async () => {
  const s = await mesa();
  await db.query("UPDATE table_sessions SET status = 'FORCE_CLOSED', total_amount = 500, paid_amount = 0, closed_at = CURRENT_TIMESTAMP WHERE id = ?", [s.id]);
  const { cases } = await recon.listCases(T, ctx.b);
  const c = cases.find((x) => x.type === 'FORCED');
  assert.ok(c);
  assert.equal((await ver()).caja.count, cases.length);
  await recon.resolveCases(T, { branchId: ctx.b, resolution: 'TEST', cases: [{ type: c.type, id: c.id, amount: c.amount }] }, { actorId: null, req: {} });
  assert.equal((await ver()).caja.count, cases.length - 1);
});

test('cada uno ve lo suyo según sus permisos; el total no incluye lo que no ve', { skip: SKIP }, async () => {
  const s = await mesa();
  waiterCalls.call(T, s.id, 'Ana');
  billRequests.request(T, s.id, { by: 'Ana', participantId: s.pid });
  await pide(null, staff);
  const cook = await ver(['kitchen:view']);
  assert.deepEqual([cook.salon, cook.caja, cook.orders, cook.kitchen.count, cook.total], [null, null, null, 1, 1]);
  const waiter = await ver(['tables:view']);
  assert.deepEqual([waiter.salon.count, waiter.kitchen, waiter.caja, waiter.total], [1, null, null, 1]);
  assert.equal((await ver(['payments:view'])).caja.bills, 1);
  await assert.rejects(ver(['catalog:view']), (e) => e.status === 403);
});

test('otra sucursal y otra empresa no se mezclan', { skip: SKIP }, async () => {
  const s = await mesa();
  waiterCalls.call(T, s.id, 'Ana');
  await pide(null, staff);
  const r2 = await ver(ALL, ctx.b2);
  assert.deepEqual([r2.branchId, r2.total], [ctx.b2, 0]);
  const foreign = await ver(ALL, ctx.b, OTHER); // pide una sucursal que no es suya
  assert.deepEqual([foreign.branchId, foreign.total], [ctx.other, 0]);
});

test('sin sucursal elegida: la del usuario y, si no tiene, la primera de la lista', { skip: SKIP }, async () => {
  assert.equal((await ver(ALL, null)).branchId, ctx.b);
  assert.equal((await notices.summary(T, null, { ...user(...ALL), defaultBranchId: ctx.b2 })).branchId, ctx.b2);
});
