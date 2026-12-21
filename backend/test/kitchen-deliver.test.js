// Cocina sin trabas (revisión ux-ui, 2026-12-10):
// - advance con `from`: un doble toque (o dos tablets) no avanza dos pasos;
// - "👍 Ya lo llevo" del mozo entrega un ticket LISTO de una mesa (READY →
//   DELIVERED), sin error si ya estaba entregado, y con los mismos efectos que
//   "Entregar" de cocina (un solo OrderDelivered).
// Sin Firebase (services directos).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const kitchenSvc = require('../src/modules/orders/kitchen.service');

const T = 998999;
const T_OTHER = 999000;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null, req: {} };
const ctx = {};
let n = 0;

async function tableOrder(items) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `K${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  for (const code of items) await orderSvc.addItem(T, o.id, { productCode: code, qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const tickets = async (orderId) => (await db.query('SELECT id, station_id, status FROM kitchen_tickets WHERE order_id = ? ORDER BY id', [orderId]))[0];
const ticketStatus = async (id) => (await db.query('SELECT status FROM kitchen_tickets WHERE id = ?', [id]))[0][0].status;
const orderStatus = async (id) => (await db.query('SELECT status FROM orders WHERE id = ?', [id]))[0][0].status;
const deliveredEvents = async (orderId) => (await db.query(
  "SELECT COUNT(*) n FROM domain_events WHERE tenant_id = ? AND type = 'OrderDelivered' AND JSON_EXTRACT(payload, '$.orderId') = ?", [T, orderId]))[0][0].n;
const adv = (id, opts) => kitchenSvc.advanceTicket(T, id, {}, null, opts);
async function toReady(id) { await adv(id, { from: 'QUEUED' }); await adv(id, { from: 'PREPARING' }); }

before(async () => {
  await resetTenant(T);
  await resetTenant(T_OTHER);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cocina', 'cocina-deliver-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T_OTHER, 'Otra', 'cocina-deliver-otra']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T_OTHER]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, ctx.branchId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const cat = async (code) => (await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, code, code]))[0].insertId;
  const cBeb = await cat('bebidas'); const cCom = await cat('comidas');
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, cBeb, 'cafe', 'Café', '1000.00']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, cCom, 'tostado', 'Tostado', '3000.00']);
  const st = async (code) => (await db.query('INSERT INTO kitchen_stations (tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?)', [T, ctx.branchId, code, code]))[0].insertId;
  ctx.barra = await st('barra'); ctx.cocina = await st('cocina');
  await db.query('INSERT INTO product_station_routing (tenant_id, branch_id, category_id, station_id) VALUES (?, ?, ?, ?)', [T, ctx.branchId, cBeb, ctx.barra]);
  await db.query('INSERT INTO product_station_routing (tenant_id, branch_id, category_id, station_id) VALUES (?, ?, ?, ?)', [T, ctx.branchId, cCom, ctx.cocina]);
});

after(async () => {
  await db.query("DELETE FROM audit_log WHERE tenant_id = ?", [T]).catch(() => {});
  await db.query("UPDATE table_sessions SET waiter_user_id = NULL WHERE tenant_id = ?", [T]).catch(() => {});
  await db.query("DELETE FROM app_users WHERE firebase_uid IN ('test-kd-m1','test-kd-m2')").catch(() => {});
  await resetTenant(T);
  await resetTenant(T_OTHER);
  await db.end().catch(() => {});
});

test('advance con `from` distinto del estado actual da 409 STALE_TICKET y no avanza', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  await assert.rejects(() => adv(tk.id, { from: 'PREPARING' }), (e) => e.code === 'STALE_TICKET' && e.status === 409);
  assert.equal(await ticketStatus(tk.id), 'QUEUED');
});

test('doble toque: dos avances a la vez con el mismo `from` dan UN solo paso', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  const r = await Promise.allSettled([adv(tk.id, { from: 'QUEUED' }), adv(tk.id, { from: 'QUEUED' })]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'STALE_TICKET');
  assert.equal(await ticketStatus(tk.id), 'PREPARING');
});

test('advance sin `from` sigue funcionando como siempre (un paso por llamada)', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  assert.equal((await adv(tk.id)).ticketStatus, 'PREPARING');
  assert.equal((await adv(tk.id)).ticketStatus, 'READY');
});

test('Ya lo llevo: un ticket que cocina no marcó listo no se entrega', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T, tk.id, {}, null), (e) => e.code === 'TICKET_NOT_READY');
  await adv(tk.id, { from: 'QUEUED' });
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T, tk.id, {}, null), (e) => e.code === 'TICKET_NOT_READY');
  assert.equal(await ticketStatus(tk.id), 'PREPARING');
});

test('Ya lo llevo: un ticket LISTO queda entregado, el pedido también, y repetirlo no hace nada', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  await toReady(tk.id);
  const r = await kitchenSvc.deliverReadyTicket(T, tk.id, {}, null);
  assert.equal(r.ticketStatus, 'DELIVERED');
  assert.equal(await ticketStatus(tk.id), 'DELIVERED');
  assert.equal(await orderStatus(o), 'DELIVERED');
  assert.equal(await deliveredEvents(o), 1);
  const again = await kitchenSvc.deliverReadyTicket(T, tk.id, {}, null);
  assert.equal(again.unchanged, true);
  assert.equal(await deliveredEvents(o), 1);
  // y cocina, si después toca "Entregar" con la pantalla vieja, no avanza nada
  await assert.rejects(() => adv(tk.id, { from: 'READY' }), (e) => e.code === 'STALE_TICKET');
});

test('Ya lo llevo con dos estaciones: el pedido queda Listo hasta entregar lo de las dos', async () => {
  const o = await tableOrder(['cafe', 'tostado']);
  const tks = await tickets(o);
  assert.equal(tks.length, 2);
  for (const t of tks) await toReady(t.id);
  await kitchenSvc.deliverReadyTicket(T, tks[0].id, {}, null);
  assert.equal(await orderStatus(o), 'READY');
  await kitchenSvc.deliverReadyTicket(T, tks[1].id, {}, null);
  assert.equal(await orderStatus(o), 'DELIVERED');
  assert.equal(await deliveredEvents(o), 1);
});

test('Ya lo llevo: un pedido de mostrador no se entrega por esta vía', async () => {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, staff);
  await orderSvc.submitOrder(T, o.id, staff);
  const [tk] = await tickets(o.id);
  await toReady(tk.id);
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T, tk.id, {}, null), (e) => e.code === 'NOT_TABLE_ORDER');
  assert.equal(await ticketStatus(tk.id), 'READY');
});

test('Ya lo llevo: un ticket de otra empresa no existe', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  await toReady(tk.id);
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T_OTHER, tk.id, {}, null), (e) => e.status === 404);
  assert.equal(await ticketStatus(tk.id), 'READY');
});

// ---- revisión de seguridad: mozo asignado, pedido cancelado, auditoría
async function users() {
  if (ctx.u1) return;
  await db.query("DELETE FROM app_users WHERE firebase_uid IN ('test-kd-m1','test-kd-m2')");
  const mk = async (uid, mail) => (await db.query(
    "INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, status) VALUES (?, ?, ?, ?, 'active')", [uid, mail, uid, T]))[0].insertId;
  ctx.u1 = await mk('test-kd-m1', 'kd-m1@test.local');
  ctx.u2 = await mk('test-kd-m2', 'kd-m2@test.local');
}
const asUser = (id, perms = ['orders:amend']) => ({ appUser: { id, isSuperadmin: false, permissions: new Set(perms) } });
async function readyWithWaiter(waiterId) {
  const o = await tableOrder(['cafe']);
  const [[ord]] = await db.query('SELECT session_id FROM orders WHERE id = ?', [o]);
  await db.query('UPDATE table_sessions SET waiter_user_id = ? WHERE id = ?', [waiterId, ord.session_id]);
  const [tk] = await tickets(o);
  await toReady(tk.id);
  return { o, tk };
}

test('Ya lo llevo: si la mesa tiene otro mozo asignado, no se entrega; el asignado sí', async () => {
  await users();
  const { tk } = await readyWithWaiter(ctx.u1);
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T, tk.id, asUser(ctx.u2), ctx.u2), (e) => e.code === 'OTHER_WAITER');
  assert.equal(await ticketStatus(tk.id), 'READY');
  await kitchenSvc.deliverReadyTicket(T, tk.id, asUser(ctx.u1), ctx.u1);
  assert.equal(await ticketStatus(tk.id), 'DELIVERED');
  const [[a]] = await db.query("SELECT actor_user_id FROM audit_log WHERE tenant_id = ? AND entity_type = 'kitchen_ticket' AND entity_id = ? AND action = 'deliver'", [T, tk.id]);
  assert.equal(Number(a.actor_user_id), ctx.u1);
});

test('Ya lo llevo: el encargado puede entregar aunque la mesa tenga otro mozo', async () => {
  await users();
  const { tk } = await readyWithWaiter(ctx.u1);
  await kitchenSvc.deliverReadyTicket(T, tk.id, asUser(ctx.u2, ['orders:amend', 'orders:cancel']), ctx.u2);
  assert.equal(await ticketStatus(tk.id), 'DELIVERED');
});

test('Ya lo llevo: un pedido cancelado no se marca entregado', async () => {
  const o = await tableOrder(['cafe']);
  const [tk] = await tickets(o);
  await toReady(tk.id);
  await db.query("UPDATE orders SET status = 'CANCELLED' WHERE id = ?", [o]);
  await assert.rejects(() => kitchenSvc.deliverReadyTicket(T, tk.id, {}, null), (e) => e.code === 'ORDER_NOT_ACTIVE');
  assert.equal(await ticketStatus(tk.id), 'READY');
});

// Falla vieja 5.9 (arreglada 2026-12-10 con autorización del dueño):
// cancelOrder bloquea pedido → tickets y advanceTicket ticket → pedido; si
// coinciden, MySQL corta una con "Deadlock". Ahora ambas se repiten una vez.
test('cancelar el pedido mientras cocina toca Empezar: nunca un error 500 ni datos a medias', async () => {
  // el café controla stock simple: se descuenta al enviar y vuelve al cancelar
  await db.query("UPDATE products SET track_stock = 1, stock_qty = 100 WHERE tenant_id = ? AND code = 'cafe'", [T]);
  const stock = async () => (await db.query("SELECT stock_qty FROM products WHERE tenant_id = ? AND code = 'cafe'", [T]))[0][0].stock_qty;
  try {
    for (let i = 0; i < 8; i++) {
      const before = await stock();
      const o = await tableOrder(['cafe']);
      const [tk] = await tickets(o);
      const [a, c] = await Promise.allSettled([adv(tk.id, { from: 'QUEUED' }), orderSvc.cancelOrder(T, o, { reason: 'se fue' }, staff)]);
      for (const r of [a, c]) if (r.status === 'rejected') assert.ok(r.reason.status >= 400 && r.reason.status < 500, `error inesperado: ${r.reason.message}`);
      const [[ord]] = await db.query('SELECT status, session_id FROM orders WHERE id = ?', [o]);
      const [[ses]] = await db.query('SELECT total_amount FROM table_sessions WHERE id = ?', [ord.session_id]);
      const left = await tickets(o);
      const [[cev]] = await db.query("SELECT COUNT(*) n FROM domain_events WHERE tenant_id = ? AND type = 'OrderCancelled' AND JSON_EXTRACT(payload, '$.orderId') = ?", [T, o]);
      if (ord.status === 'CANCELLED') {
        assert.equal(left.length, 0);
        assert.equal(await stock(), before, 'el stock vuelve una sola vez');
        assert.equal(ses.total_amount, '0.00');
        assert.equal(cev.n, 1);
      } else {
        assert.equal(left[0].status, 'PREPARING');
        assert.equal(await stock(), before - 1);
        assert.equal(ses.total_amount, '1000.00');
        assert.equal(cev.n, 0);
      }
    }
  } finally {
    await db.query("UPDATE products SET track_stock = 0, stock_qty = NULL WHERE tenant_id = ? AND code = 'cafe'", [T]);
  }
});
