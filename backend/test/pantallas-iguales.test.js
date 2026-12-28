// Que todas las pantallas muestren lo mismo (KNOWN_ISSUES 5.61, paso 1):
// aviso de pedido de MOSTRADOR listo, y en «📋 Pedidos» lo que falta cobrar de
// la mesa y los pedidos que esperan que el mozo confirme.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const sse = require('../src/http/sse');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const orderRepo = require('../src/modules/orders/orders.repository');
const kitchen = require('../src/modules/orders/kitchen.service');
const paySvc = require('../src/modules/payments/payments.service');

const { skip: SKIP } = integrationEnv();
const T = 998936;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null };
const ctx = {};
let n = 0;

before(async () => {
  if (SKIP) return;
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Iguales', 'pantallas-iguales-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  ctx.cash = (await openCash(T, ctx.branchId)).id;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
after(async () => {
  if (!SKIP) await resetTenant(T);
  await db.end().catch(() => {});
});

const confirmQr = (on) => db.query(
  "REPLACE INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'tables.confirm_first_qr_order', ?)", [T, ctx.branchId, on ? 'true' : 'false']);
async function mesa(people = 1) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `I${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const st = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const [[s]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [st.session.id]);
  for (let i = 1; i < people; i += 1) {
    await db.query("INSERT INTO session_participants (tenant_id, session_id, public_id, display_name) VALUES (?, ?, LEFT(REPLACE(UUID(), '-', ''), 20), 'Beto')", [T, s.id]);
  }
  const [who] = await db.query('SELECT id, public_id FROM session_participants WHERE session_id = ? ORDER BY id', [s.id]);
  return { id: s.id, who };
}
async function pide({ sessionId, participantId }, by) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId, participantId, channel: sessionId ? 'TABLE' : 'COUNTER' }, by);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, by);
  await orderSvc.submitOrder(T, o.id, by);
  return o.id;
}
const tickets = async (orderId) => (await db.query('SELECT id FROM kitchen_tickets WHERE order_id = ? ORDER BY id', [orderId]))[0].map((t) => t.id);
const avanza = (id) => kitchen.advanceTicket(T, id, null, null);
async function eventos(fn) {
  const got = [];
  const off = sse._tap((m) => { if (m.tenantId === T) got.push(m); });
  try { await fn(); } finally { off(); }
  return got;
}
const hoy = async (orderId) => (await orderRepo.listTodaySummary(T, ctx.branchId, '2000-01-01 00:00:00')).find((o) => o.id === orderId);

test('mostrador listo: sale un aviso con el pedido, y otro para sacarlo al entregarlo', { skip: SKIP }, async () => {
  const id = await pide({}, staff);
  const [t] = await tickets(id);
  assert.equal((await eventos(() => avanza(t))).filter((e) => /^counter_ready/.test(e.event)).length, 0, 'empezar a preparar no avisa');
  const evs = await eventos(() => avanza(t));
  const [r, ...more] = evs.filter((e) => e.event === 'counter_ready');
  assert.equal(more.length, 0);
  assert.equal(r.topic, 'orders');
  assert.equal(r.branchId, ctx.branchId);
  const [[o]] = await db.query('SELECT public_id FROM orders WHERE id = ?', [id]);
  assert.deepEqual([r.data.ticketId, r.data.orderId, r.data.code, r.data.complete, r.data.branchId, r.data.branchName], [t, id, o.public_id.slice(-5), true, ctx.branchId, null]);
  assert.equal(evs.filter((e) => e.event === 'ticket_ready').length, 0, 'no es de una mesa');
  const done = await eventos(() => kitchen.deliverCounterTicket(T, t, null, null));
  assert.deepEqual(done.filter((e) => e.event === 'counter_ready_cleared').map((e) => e.data.ticketId), [t]);
});

test('lo de una mesa sigue avisando como siempre, sin el aviso de mostrador', { skip: SKIP }, async () => {
  await confirmQr(false);
  const s = await mesa();
  const id = await pide({ sessionId: s.id, participantId: s.who[0].id }, guest);
  const [t] = await tickets(id);
  await avanza(t);
  const evs = await eventos(() => avanza(t));
  assert.equal(evs.filter((e) => e.event === 'ticket_ready').length, 1);
  assert.equal(evs.filter((e) => /^counter_ready/.test(e.event)).length, 0);
});

test('Pedidos trae lo que falta cobrar de la mesa, no la suma de los pedidos', { skip: SKIP }, async () => {
  await confirmQr(false);
  const s = await mesa(2);
  const a = await pide({ sessionId: s.id, participantId: s.who[0].id }, guest);
  const b = await pide({ sessionId: s.id, participantId: s.who[1].id }, guest);
  assert.deepEqual([(await hoy(a)).session_total, (await hoy(a)).session_paid], ['2000.00', '0.00']);
  await paySvc.chargeSession(T, s.id, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: s.who[0].public_id, cashSessionId: ctx.cash }, { actorId: null, req: {} });
  for (const id of [a, b]) assert.deepEqual([(await hoy(id)).session_total, (await hoy(id)).session_paid], ['2000.00', '1000.00']);
  const m = await hoy(await pide({}, staff));
  assert.deepEqual([m.session_total, m.session_paid, m.held], [null, null, 0]);
});

test('Pedidos distingue el que espera que el mozo confirme del que todavía no se mandó', { skip: SKIP }, async () => {
  await confirmQr(true);
  const s = await mesa();
  const id = await pide({ sessionId: s.id, participantId: s.who[0].id }, guest);
  const o = await hoy(id);
  assert.deepEqual([o.status, o.held], ['DRAFT', 1]);
  const s2 = await mesa();
  const d = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s2.id, participantId: s2.who[0].id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, d.id, { productCode: 'cafe', qty: 1 }, guest);
  assert.equal((await hoy(d.id)).held, 0);
});

test('mostrador con cocina y barra: avisa que está completo recién con el último', { skip: SKIP }, async () => {
  const id = await pide({}, staff);
  const [t] = await tickets(id);
  const [r] = await db.query("INSERT INTO kitchen_tickets (tenant_id, branch_id, order_id, status, sequence_no) VALUES (?, ?, ?, 'PREPARING', 99)", [T, ctx.branchId, id]);
  await avanza(t);
  const first = (await eventos(() => avanza(t))).filter((e) => e.event === 'counter_ready');
  assert.deepEqual(first.map((e) => e.data.complete), [false]);
  const last = (await eventos(() => avanza(r.insertId))).filter((e) => e.event === 'counter_ready');
  assert.deepEqual(last.map((e) => e.data.complete), [true]);
  // Entregar la bebida no saca el aviso de la comida que sigue esperando.
  const out = async (k) => (await eventos(() => kitchen.deliverCounterTicket(T, k, null, null))).filter((e) => e.event === 'counter_ready_cleared').map((e) => e.data.pending);
  assert.deepEqual(await out(t), [true]);
  assert.deepEqual(await out(r.insertId), [false]);
});

// ---- qué dice «📋 Pedidos» de la plata (la misma función que usa la pantalla)
const logic = import('../../frontend/src/app/features/admin/orders-today.logic.ts');
const fila = (x) => ({ id: 1, status: 'DELIVERED', payment_status: 'UNPAID', session_id: 5, session_total: '1000.00', session_paid: '0.00', session_status: 'SERVING', held: 0, ...x });
async function ve(rows) {
  const l = await logic;
  const debt = l.indebtedSessions(rows);
  return rows.map((r) => [l.tabOf(r, debt), l.isPaid(r, debt), l.stateOf(r).label]);
}

test('Pedidos: la mesa pagó y después piden algo por QR: ese pedido NO figura cobrado', async () => {
  const paid = { session_paid: '1000.00', session_status: 'PAID' };
  assert.deepEqual(await ve([
    fila({ ...paid, payment_status: 'PAID' }),
    fila({ ...paid, id: 2, status: 'DRAFT', held: 1 }),
    fila({ ...paid, id: 3, status: 'DRAFT' }),
  ]), [['done', true, 'Entregado'], ['now', false, 'Espera que el mozo confirme'], ['now', false, 'Sin mandar']]);
});

test('Pedidos: pago en partes, mesa sin cargo y mostrador', async () => {
  assert.deepEqual((await ve([fila({ session_paid: '400.00' })]))[0].slice(0, 2), ['unpaid', false]);
  assert.deepEqual((await ve([fila({ session_paid: '1000.00' })]))[0].slice(0, 2), ['done', true]);
  assert.deepEqual((await ve([fila({ session_total: '0.00' })]))[0].slice(0, 2), ['done', false]);
  const counter = { session_id: null, session_total: null, session_paid: null, session_status: null };
  assert.deepEqual((await ve([fila(counter)]))[0].slice(0, 2), ['unpaid', false]);
  assert.deepEqual((await ve([fila({ ...counter, payment_status: 'PAID' })]))[0].slice(0, 2), ['done', true]);
  assert.equal((await logic).owed(fila({ session_paid: '400.00' })), 600);
});

test('Pedidos: le agregaron algo a un pedido ya cobrado: vuelve a «Falta cobrar»; quien pagó lo suyo no pasa a deudor', async () => {
  const s = { session_total: '1500.00', session_paid: '1000.00' };
  assert.deepEqual((await ve([fila({ ...s, payment_status: 'PAID' })]))[0].slice(0, 2), ['unpaid', false]);
  assert.deepEqual((await ve([fila({ ...s, payment_status: 'PAID' }), fila({ ...s, id: 2 })])).map((x) => x.slice(0, 2)), [['done', true], ['unpaid', false]]);
});

test('Pedidos: mesa cerrada por la fuerza: nada queda esperando una acción imposible', async () => {
  // Se liberó sola a los 60 min con un pedido por QR sin confirmar
  assert.deepEqual(await ve([fila({ session_status: 'ABANDONED', status: 'DRAFT', held: 1 })]), [['done', false, 'No se mandó (mesa cerrada)']]);
  const c = { session_status: 'FORCE_CLOSED' };
  assert.deepEqual(await ve([fila(c), fila({ ...c, id: 2, status: 'DRAFT', held: 1 }), fila({ ...c, id: 3, status: 'PREPARING' })]),
    [['done', false, 'Entregado'], ['done', false, 'No se mandó (mesa cerrada)'], ['now', false, 'Preparando']]);
});
