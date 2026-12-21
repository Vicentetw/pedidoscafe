// R16/M1: el mozo se entera cuando la comida está lista. Cuando un ticket
// de una mesa queda LISTO, sale un aviso en vivo (tema 'tables',
// 'ticket_ready') con la mesa, la estación y el mozo asignado; al
// entregarlo, 'ticket_ready_cleared' para sacar el aviso de las pantallas.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const db = require('../src/db');
const { handleStream, closeAll } = require('../src/http/sse');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const kitchenSvc = require('../src/modules/orders/kitchen.service');
const kitchenRepo = require('../src/modules/orders/kitchen.repository');

const T = 998990;
const guest = { kind: 'guest', actorId: null };
const ctx = {};

// Conexión SSE en el mismo proceso, sin login: un "usuario" con el permiso
// de mesas (lo que tiene el mozo).
function listen(permissions) {
  const events = [];
  const req = new EventEmitter();
  req.query = {};
  req.appUser = { isSuperadmin: false, tenantId: T, defaultBranchId: null, permissions: new Set(permissions) };
  const res = {
    writeHead() {}, status() { return this; }, json(b) { this.body = b; return this; },
    write(chunk) {
      const ev = /^event: (.*)$/m.exec(chunk)?.[1];
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (ev) events.push({ event: ev, data: data ? JSON.parse(data) : null });
    },
    end() {},
  };
  handleStream(req, res);
  return { events, close: () => req.emit('close') };
}

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Listo', 'aviso-listo-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  await kitchenRepo.createStation(T, { branchId: ctx.branchId, code: 'barra', name: 'Barra', type: 'BAR', isDefault: true });
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, '7']);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  ctx.sessionId = sess.id;
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  ctx.orderId = o.id;
  const [[tk]] = await db.query('SELECT id FROM kitchen_tickets WHERE tenant_id = ? AND order_id = ?', [T, o.id]);
  ctx.ticketId = tk.id;
});

after(async () => {
  closeAll();
  await resetTenant(T);
  await db.end().catch(() => {});
});

test('al quedar listo, el mozo recibe "ticket_ready" con la mesa y la estación; al entregarlo, se limpia', async () => {
  const mozo = listen(['tables:view']);
  const cocina = listen(['kitchen:view']);
  await kitchenSvc.advanceTicket(T, ctx.ticketId, {}, null); // en preparación: sin aviso
  assert.ok(!mozo.events.some((e) => e.event === 'ticket_ready'));

  await kitchenSvc.advanceTicket(T, ctx.ticketId, {}, null); // listo
  const ready = mozo.events.find((e) => e.event === 'ticket_ready');
  assert.ok(ready, 'llega el aviso de listo');
  assert.deepEqual(
    { ticketId: ready.data.ticketId, orderId: ready.data.orderId, sessionId: ready.data.sessionId, tableCode: ready.data.tableCode, station: ready.data.station, waiterUserId: ready.data.waiterUserId },
    { ticketId: ctx.ticketId, orderId: ctx.orderId, sessionId: ctx.sessionId, tableCode: '7', station: 'Barra', waiterUserId: null }
  );
  assert.ok(!cocina.events.some((e) => e.event === 'ticket_ready'), 'la cocina (sin mesas) no recibe el aviso del mozo');

  await kitchenSvc.advanceTicket(T, ctx.ticketId, {}, null); // entregado
  const cleared = mozo.events.find((e) => e.event === 'ticket_ready_cleared');
  assert.equal(cleared?.data.ticketId, ctx.ticketId);
  mozo.close();
  cocina.close();
});
