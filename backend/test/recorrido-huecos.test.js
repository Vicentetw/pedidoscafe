// Huecos del recorrido del pedido (matriz del agente qa, 2026-12-17,
// KNOWN_ISSUES 5.26). Sólo pruebas: no cambian el comportamiento. Si alguna
// destapa una falla de dinero se anota y se espera autorización.
//  - propina: se guarda en el pago y no cambia el saldo de la mesa;
//  - para llevar (TAKEAWAY): cocina, entrega por mostrador, cobro;
//  - nota y variante llegan al ticket de cocina; extras con su precio;
//  - producto no disponible en la sucursal o inactivo: rechazo claro;
//  - «Los mismos» (reactivate) por HTTP: permiso, otra empresa, cerrada.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const kitchenSvc = require('../src/modules/orders/kitchen.service');
const kitchenRepo = require('../src/modules/orders/kitchen.repository');
const paySvc = require('../src/modules/payments/payments.service');
const paySchema = require('../src/modules/payments/payments.schema');

const { ok: STAFF, skip: SKIP_STAFF } = integrationEnv();
const T = 998301;
const T2 = 998302;
const UIDS = { mozo: 'test-huecos-mozo', ver: 'test-huecos-ver', otra: 'test-huecos-otra' };
const H = {};
const guest = { kind: 'guest', actorId: null };
const staffKind = { kind: 'staff', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
let srv;
let n = 0;

before(async () => {
  srv = await startTestServer();
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Huecos', 'huecos-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Otra', 'huecos-otra']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T2]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  const prod = async (code, name, price, active = 1) => (await db.query(
    'INSERT INTO products (tenant_id, category_id, code, name, base_price, is_active) VALUES (?, ?, ?, ?, ?, ?)',
    [T, c.insertId, code, name, price, active]))[0].insertId;
  ctx.cafe = await prod('cafe', 'Café', '1000.00');
  ctx.tostado = await prod('tostado', 'Tostado', '3000.00');
  ctx.flan = await prod('flan', 'Flan', '2000.00');
  ctx.viejo = await prod('viejo', 'Producto viejo', '500.00', 0);
  const [v] = await db.query('INSERT INTO product_variants (tenant_id, product_id, code, name, price_delta) VALUES (?, ?, ?, ?, ?)', [T, ctx.cafe, 'grande', 'Grande', '300.00']);
  ctx.grande = v.insertId;
  const [g] = await db.query('INSERT INTO modifier_groups (tenant_id, code, name, max_select) VALUES (?, ?, ?, ?)', [T, 'extras', 'Extras', 3]);
  await db.query('INSERT INTO modifiers (tenant_id, group_id, code, name, price_delta) VALUES (?, ?, ?, ?, ?)', [T, g.insertId, 'queso', 'Extra queso', '400.00']);
  await db.query('INSERT INTO product_modifier_groups (product_id, group_id, tenant_id) VALUES (?, ?, ?)', [ctx.tostado, g.insertId, T]);
  // El flan no está disponible en esta sucursal.
  await db.query('INSERT INTO product_branch_overrides (product_id, branch_id, tenant_id, is_available) VALUES (?, ?, ?, 0)', [ctx.flan, ctx.branchId, T]);
  ctx.cash = (await openCash(T, ctx.branchId)).id;
  if (STAFF) {
    H.mozo = await getTestAuthHeaders(UIDS.mozo, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:open_session'] });
    H.ver = await getTestAuthHeaders(UIDS.ver, { isSuperadmin: false, tenantId: T, permissions: ['tables:view'] });
    H.otra = await getTestAuthHeaders(UIDS.otra, { isSuperadmin: false, tenantId: T2, permissions: ['tables:view', 'tables:open_session'] });
  }
});

after(async () => {
  if (STAFF) for (const u of Object.values(UIDS)) await deleteTestUser(u).catch(() => {});
  for (const t of [T, T2]) await resetTenant(t);
  await srv.close();
  await db.end().catch(() => {});
});

async function mesa() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `R${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  return { qr, sessionId: sess.id, participantId: part.id };
}
async function pedidoMesa(s, items) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  for (const it of items) await orderSvc.addItem(T, o.id, it, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}

test('propina: se guarda en el pago y no cambia el saldo ni lo cobrado de la mesa', async () => {
  const s = await mesa();
  await pedidoMesa(s, [{ productCode: 'tostado', qty: 1 }]);
  const p = await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', tipAmount: 500, cashSessionId: ctx.cash }, staff);
  const [[pay]] = await db.query('SELECT amount, tip_amount FROM payments WHERE id = ?', [p.id]);
  assert.equal(pay.amount, '3000.00', 'el pago es por lo consumido');
  assert.equal(pay.tip_amount, '500.00', 'la propina queda anotada aparte');
  const [[sess]] = await db.query('SELECT total_amount, paid_amount FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.total_amount, '3000.00');
  assert.equal(sess.paid_amount, '3000.00', 'la propina no se suma como pagado de más');
  const bal = await paySvc.getSessionBalance(T, s.sessionId);
  assert.equal(Number(bal.remaining), 0);
  // Propina negativa: el formulario la rechaza.
  assert.equal(paySchema.chargeSessionStaff.safeParse({ mode: 'GROUP', provider: 'CASH', tipAmount: -1 }).success, false);
  assert.equal(paySchema.chargeOrder.safeParse({ provider: 'CASH', tipAmount: -1 }).success, false);
});

test('para llevar (TAKEAWAY): va a cocina, se entrega por mostrador y se cobra con propina', async () => {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'TAKEAWAY' }, staffKind);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 2 }, staffKind);
  await orderSvc.submitOrder(T, o.id, staffKind);
  const [[tk]] = await db.query('SELECT id, status FROM kitchen_tickets WHERE tenant_id = ? AND order_id = ?', [T, o.id]);
  assert.ok(tk, 'llega a cocina');
  const board = await kitchenRepo.listBoard(T, ctx.branchId);
  const onBoard = board.find((x) => x.id === tk.id);
  assert.equal(onBoard.channel, 'TAKEAWAY');
  assert.equal(onBoard.table_code, null, 'no es de una mesa');
  await kitchenSvc.advanceTicket(T, tk.id, {}, null); // → PREPARING
  await kitchenSvc.advanceTicket(T, tk.id, {}, null); // → READY
  await kitchenSvc.deliverCounterTicket(T, tk.id, {}, null);
  const [[after]] = await db.query('SELECT status FROM kitchen_tickets WHERE id = ?', [tk.id]);
  assert.equal(after.status, 'DELIVERED');
  const p = await paySvc.chargeOrder(T, o.id, { provider: 'CASH', tipAmount: 200, cashSessionId: ctx.cash }, staff);
  assert.equal(p.status, 'APPROVED');
  const [[ord]] = await db.query('SELECT payment_status, total FROM orders WHERE id = ?', [o.id]);
  assert.equal(ord.payment_status, 'PAID');
  assert.equal(ord.total, '2000.00');
  const [[pay]] = await db.query('SELECT amount, tip_amount FROM payments WHERE id = ?', [p.id]);
  assert.equal(pay.amount, '2000.00');
  assert.equal(pay.tip_amount, '200.00');
});

test('nota y variante llegan al ticket de cocina; los extras suman su precio', async () => {
  const s = await mesa();
  const id = await pedidoMesa(s, [
    { productCode: 'cafe', variantCode: 'grande', qty: 1, note: 'sin azúcar' },
    { productCode: 'tostado', modifierCodes: ['queso'], qty: 2 },
  ]);
  const [[ord]] = await db.query('SELECT total FROM orders WHERE id = ?', [id]);
  assert.equal(ord.total, '8100.00', 'café grande 1300 + 2 tostados con queso 2×3400');
  const [mods] = await db.query(
    'SELECT oim.name_snapshot, oim.price_delta FROM order_item_modifiers oim JOIN order_items oi ON oi.id = oim.order_item_id WHERE oi.order_id = ?', [id]);
  assert.deepEqual(mods.map((x) => [x.name_snapshot, x.price_delta]), [['Extra queso', '400.00']]);
  const [[tk]] = await db.query('SELECT id FROM kitchen_tickets WHERE tenant_id = ? AND order_id = ?', [T, id]);
  const board = await kitchenRepo.listBoard(T, ctx.branchId);
  const items = board.find((x) => x.id === tk.id).items;
  const cafe = items.find((i) => i.name === 'Café');
  assert.equal(cafe.variant, 'Grande');
  assert.equal(cafe.note, 'sin azúcar');
  // Un extra que no corresponde al producto se rechaza.
  const o2 = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await assert.rejects(() => orderSvc.addItem(T, o2.id, { productCode: 'cafe', modifierCodes: ['queso'], qty: 1 }, guest), /no aplica/);
});

test('producto no disponible en la sucursal o inactivo: rechazo claro y el pedido no cambia', async () => {
  const s = await mesa();
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await assert.rejects(() => orderSvc.addItem(T, o.id, { productCode: 'flan', qty: 1 }, guest),
    (e) => { assert.equal(e.code, 'ITEM_UNAVAILABLE'); assert.equal(e.status, 409); return true; });
  await assert.rejects(() => orderSvc.addItem(T, o.id, { productCode: 'viejo', qty: 1 }, guest),
    (e) => { assert.equal(e.status, 422); assert.match(e.message, /no está disponible/); return true; });
  const [[c]] = await db.query('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', [o.id]);
  assert.equal(Number(c.n), 0);
});

test('«Los mismos» (reactivate) por HTTP: hace falta tables:open_session; otra empresa no la ve; cerrada da 409', { skip: SKIP_STAFF }, async () => {
  const s = await mesa();
  const url = `${srv.baseUrl}/api/tables/sessions/${s.sessionId}/reactivate`;
  const post = (h) => fetch(url, { method: 'POST', headers: h });
  assert.equal((await post(H.ver)).status, 403, 'sólo ver mesas no alcanza');
  assert.equal((await post(H.otra)).status, 404, 'otra empresa no la encuentra');
  await db.query('UPDATE table_sessions SET last_activity_at = CURRENT_TIMESTAMP - INTERVAL 300 MINUTE WHERE id = ?', [s.sessionId]);
  assert.equal((await post(H.mozo)).status, 200);
  const [[act]] = await db.query('SELECT TIMESTAMPDIFF(MINUTE, last_activity_at, CURRENT_TIMESTAMP) AS idle FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.ok(Number(act.idle) < 2, '«Los mismos» renueva la actividad de la mesa');
  await tablesSvc.forceCloseSession(T, s.sessionId, 'prueba', {});
  assert.equal((await post(H.mozo)).status, 409, 'una mesa cerrada no se reactiva');
});

// Visto por el dueño 2026-12-17: «cobré en Caja con un pedido preparando; la
// mesa quedó "Pagada" pero había un café pendiente». Se fijan los dos casos.
test('cobrar con un pedido en cocina: queda Pagada y el pedido sigue en cocina (cobrado)', async () => {
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.close_when_paid', 'false') ON DUPLICATE KEY UPDATE value = 'false'", [T]);
  const s = await mesa();
  const id = await pedidoMesa(s, [{ productCode: 'cafe', qty: 1 }]);
  // Recién mandado (la cocina no lo tocó: QUEUED) ya cuenta como «en cocina».
  const queued = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(queued.kitchen_count), 1, 'recién mandado = 🍳 en cocina');
  const [[tk]] = await db.query('SELECT id FROM kitchen_tickets WHERE order_id = ?', [id]);
  await kitchenSvc.advanceTicket(T, tk.id, {}, null); // → PREPARING
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
  const [[sess]] = await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.status, 'PAID');
  const [[o]] = await db.query('SELECT status, payment_status FROM orders WHERE id = ?', [id]);
  assert.equal(o.status, 'PREPARING', 'cobrar no cambia la cocina');
  assert.equal(o.payment_status, 'PAID');
  // Salón: la mesa paga no esconde lo que sigue en la cocina.
  const row = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(row.kitchen_count), 1, '«🍳 1 en cocina»');
  assert.equal(Number(row.draft_count), 0);
});

test('cobrar con un café SIN MANDAR: no entra en el cobro; al mandarlo, la mesa deja de decir Pagada y debe el café', async () => {
  const s = await mesa();
  await pedidoMesa(s, [{ productCode: 'tostado', qty: 1 }]);
  const draft = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, draft.id, { productCode: 'cafe', qty: 1 }, guest);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
  let [[sess]] = await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.status, 'PAID', 'lo mandado quedó pagado');
  assert.equal(sess.paid_amount, '3000.00', 'el café sin mandar no se cobró');
  let row = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(row.draft_count), 1, '«✏️ 1 sin mandar» se ve en Salón y Caja');
  // Un borrador vacío (carrito abierto sin nada) no cuenta.
  await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  row = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(row.draft_count), 1, 'el borrador vacío no suma');
  await orderSvc.submitOrder(T, draft.id, guest);
  [[sess]] = await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.total_amount, '4000.00');
  assert.equal(sess.status, 'PARTIALLY_PAID', 'ya no dice Pagada: falta el café');
  row = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(row.draft_count), 0, 'mandado: ya no está sin mandar');
  assert.equal(Number(row.kitchen_count), 2, 'mandado: en cocina el tostado y el café');
});

// ------------------------------------------------ mesa paga con algo pendiente
const idle = (id, min) => Promise.all([
  db.query('UPDATE table_sessions SET last_activity_at = NOW() - INTERVAL ? MINUTE WHERE id = ?', [min, id]),
  db.query('UPDATE orders SET updated_at = NOW() - INTERVAL ? MINUTE WHERE session_id = ?', [min, id]),
]);

test('café mandado y la cocina sin ningún clic: se cobra, se ve «en cocina» y la mesa no se libera sola', async () => {
  const s = await mesa();
  const id = await pedidoMesa(s, [{ productCode: 'cafe', qty: 1 }]);
  const [[o0]] = await db.query('SELECT status FROM orders WHERE id = ?', [id]);
  assert.equal(o0.status, 'QUEUED', 'mandado, la cocina no lo tocó');
  const [[tk]] = await db.query('SELECT status FROM kitchen_tickets WHERE order_id = ?', [id]);
  assert.notEqual(tk.status, 'PREPARING');
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
  const [[sess]] = await db.query('SELECT status, paid_amount FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.status, 'PAID');
  assert.equal(sess.paid_amount, '1000.00', 'el café en cola se cobró');
  const row = (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === s.sessionId);
  assert.equal(Number(row.kitchen_count), 1, 'Salón: «✅ Pagado · 🍳 1 en cocina»');
  await idle(s.sessionId, 120);
  await tablesSvc.runHousekeeping();
  const [[after]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(after.status, 'PAID', 'con algo en cocina no se libera sola');
});

test('mesa paga con un café SIN MANDAR y sin movimiento: NO se libera sola (el café no se pierde)', async () => {
  const s = await mesa();
  await pedidoMesa(s, [{ productCode: 'tostado', qty: 1 }]);
  await db.query("UPDATE orders SET status = 'DELIVERED' WHERE session_id = ? AND status <> 'DRAFT'", [s.sessionId]);
  const draft = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, draft.id, { productCode: 'cafe', qty: 1 }, guest);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
  await idle(s.sessionId, 31);
  await tablesSvc.runHousekeeping();
  const [[after]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(after.status, 'PAID', 'un pedido sin mandar frena la liberación automática');
  await orderSvc.submitOrder(T, draft.id, guest);
  const [[sess]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.equal(sess.status, 'PARTIALLY_PAID', 'se puede mandar y la mesa debe el café');
});

test('«cerrar al instante al pagar» con un café SIN MANDAR: la mesa queda abierta', async () => {
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.close_when_paid', 'true') ON DUPLICATE KEY UPDATE value = 'true'", [T]);
  try {
    const s = await mesa();
    await pedidoMesa(s, [{ productCode: 'tostado', qty: 1 }]);
    const draft = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
    await orderSvc.addItem(T, draft.id, { productCode: 'cafe', qty: 1 }, guest);
    await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
    const [[sess]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
    assert.equal(sess.status, 'PAID', 'pagada pero abierta: falta mandar el café');
    // Sin el borrador, la misma sucursal sí la cierra al instante (contrato de siempre).
    const s2 = await mesa();
    await pedidoMesa(s2, [{ productCode: 'tostado', qty: 1 }]);
    await paySvc.chargeSession(T, s2.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
    const [[sess2]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s2.sessionId]);
    assert.equal(sess2.status, 'CLOSED');
  } finally {
    await db.query("UPDATE settings SET value = 'false' WHERE tenant_id = ? AND `key` = 'tables.close_when_paid'", [T]);
  }
});

test('sin consumo, sólo un carrito sin mandar: la mesa se libera como siempre (no queda trabada)', async () => {
  const s = await mesa();
  const draft = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, draft.id, { productCode: 'cafe', qty: 1 }, guest);
  await idle(s.sessionId, 61);
  await tablesSvc.runHousekeeping();
  const [[after]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
  assert.notEqual(after.status, 'OPEN', 'se liberó a los 60 min, como antes');
  assert.ok(['ABANDONED', 'CLOSED'].includes(after.status), after.status);
});

test('mesa paga con un borrador olvidado: a las horas de «colgada» se cierra igual (tope si no hay cierre del día)', async () => {
  const s = await mesa();
  await pedidoMesa(s, [{ productCode: 'tostado', qty: 1 }]);
  await db.query("UPDATE orders SET status = 'DELIVERED' WHERE session_id = ? AND status <> 'DRAFT'", [s.sessionId]);
  const draft = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.sessionId, participantId: s.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, draft.id, { productCode: 'cafe', qty: 1 }, guest);
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx.cash }, staff);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.day_close_hour', 'null') ON DUPLICATE KEY UPDATE value = 'null'", [T]);
  try {
    await idle(s.sessionId, 3 * 60 + 1);
    await tablesSvc.runHousekeeping();
    const [[after]] = await db.query('SELECT status FROM table_sessions WHERE id = ?', [s.sessionId]);
    assert.equal(after.status, 'CLOSED');
  } finally {
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.day_close_hour'", [T]);
  }
});
