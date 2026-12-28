// Campanita 🔔 (KNOWN_ISSUES 5.61, paso 3): qué hay que hacer, un renglón por
// mesa o pedido de mostrador, lo demorado primero, cada uno según sus permisos.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const waiterCalls = require('../src/modules/tables/waiterCalls');
const billRequests = require('../src/modules/tables/billRequests');
const orderSvc = require('../src/modules/orders/orders.service');
const kitchen = require('../src/modules/orders/kitchen.service');
const notices = require('../src/modules/notices/notices.service');

const { skip: SKIP } = integrationEnv();
const T = 998963;
const OTHER = 998964;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null };
const ctx = {};
let n = 0;

before(async () => {
  if (SKIP) return;
  for (const t of [T, OTHER]) {
    await resetTenant(t);
    await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [t, 'Campanita', `campanita-${t}`]);
  }
  const branch = async (t, code) => (await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [t, code, code]))[0].insertId;
  ctx.b = await branch(T, 'centro');
  ctx.b2 = await branch(T, 'norte');
  ctx.other = await branch(OTHER, 'ajena');
  const [u] = await db.query("INSERT INTO app_users (tenant_id, firebase_uid, email, display_name) VALUES (?, 'campanita-mozo', 'mozo@campanita.invalid', 'Marta')", [T]);
  ctx.waiter = u.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
beforeEach(async () => {
  if (SKIP) return;
  waiterCalls._resetForTests(); billRequests._resetForTests();
  await db.query("UPDATE kitchen_tickets SET status = 'DELIVERED' WHERE tenant_id = ?", [T]);
  await db.query("UPDATE orders SET status = 'CANCELLED', held_at = NULL WHERE tenant_id = ?", [T]);
  await db.query("UPDATE table_sessions SET status = 'CLOSED' WHERE tenant_id = ?", [T]);
});
after(async () => {
  if (!SKIP) { await resetTenant(T); await resetTenant(OTHER); }
  await db.end().catch(() => {});
});

const ALL = ['tables:view', 'kitchen:view', 'orders:view', 'payments:view'];
const ver = async (perms = ALL, { branchId = ctx.b, t = T, id = 0 } = {}) =>
  (await notices.list(t, branchId, { id, isSuperadmin: false, defaultBranchId: null, permissions: new Set(perms) })).data;
const kinds = (r) => r.things.map((x) => x.kind);
async function mesa() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.b, `C${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.b, t.insertId);
  const st = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const [[s]] = await db.query('SELECT s.id, p.id AS pid FROM table_sessions s JOIN session_participants p ON p.session_id = s.id WHERE s.public_id = ?', [st.session.id]);
  return { ...s, code: `C${n}` };
}
async function pide(s, by = staff) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.b, sessionId: s?.id, participantId: s?.pid, channel: s ? 'TABLE' : 'COUNTER' }, by);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, by);
  await orderSvc.submitOrder(T, o.id, by);
  const [[t]] = await db.query('SELECT id FROM kitchen_tickets WHERE order_id = ?', [o.id]);
  return { id: o.id, ticket: t?.id, code: o.public_id?.slice(-5) };
}
const listo = async (o) => { await kitchen.advanceTicket(T, o.ticket, {}, null); await kitchen.advanceTicket(T, o.ticket, {}, null); };

test('una mesa que llama, pide la cuenta y tiene dos platos listos es UN renglón', { skip: SKIP }, async () => {
  const s = await mesa();
  await listo(await pide(s)); await listo(await pide(s));
  waiterCalls.call(T, s.id, 'Ana');
  billRequests.request(T, s.id, { by: 'Ana', participantId: s.pid });
  const rows = await ver();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tableCode, s.code);
  assert.deepEqual(kinds(rows[0]), ['call', 'bill', 'ready']);
  assert.equal(rows[0].things[2].n, 2);
});

test('lo que se resuelve sale: «Ya voy», entregar y pagar', { skip: SKIP }, async () => {
  const s = await mesa();
  const o = await pide(s); await listo(o);
  waiterCalls.call(T, s.id, 'Ana');
  billRequests.request(T, s.id, { by: 'Ana', participantId: s.pid });
  await tablesSvc.clearWaiterCall(T, s.id, {});
  await kitchen.advanceTicket(T, o.ticket, {}, null);
  billRequests.ack(T, s.id);
  assert.deepEqual((await ver()).map(kinds), [['bill']], 'para Caja falta cobrarla');
  assert.deepEqual(await ver(['tables:view']), [], 'para el mozo ya está atendida');
  await db.query("UPDATE table_sessions SET status = 'PAID' WHERE id = ?", [s.id]);
  assert.deepEqual(await ver(), []);
});

test('primer pedido por QR, mostrador listo y demorado en cocina', { skip: SKIP }, async () => {
  const cfg = (on) => db.query("REPLACE INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'tables.confirm_first_qr_order', ?)", [T, ctx.b, on ? 'true' : 'false']);
  await cfg(true);
  await pide(await mesa(), guest);
  await cfg(false);
  const ready = await pide(null); await listo(ready);
  const slow = await pide(null);
  await pide(null); // recién pedido: no es un aviso
  await db.query('UPDATE orders SET ordered_at = CURRENT_TIMESTAMP - INTERVAL 25 MINUTE WHERE id = ?', [slow.id]);
  const rows = await ver();
  assert.deepEqual(new Set(rows.flatMap(kinds)), new Set(['delayed', 'held', 'ready']));
  assert.deepEqual([rows.length, kinds(rows[0])[0], rows[0].late], [3, 'delayed', true]);
});

test('orden: lo demorado, después las mesas propias, después lo que más espera', { skip: SKIP }, async () => {
  const [late, mine, other] = [await mesa(), await mesa(), await mesa()];
  await db.query('UPDATE table_sessions SET waiter_user_id = ? WHERE id = ?', [ctx.waiter, mine.id]);
  for (const s of [late, mine, other]) waiterCalls.call(T, s.id, 'Ana');
  waiterCalls.get(T, late.id).at = new Date(Date.now() - 5 * 60000);
  waiterCalls.get(T, other.id).at = new Date(Date.now() - 2 * 60000);
  assert.deepEqual((await ver(ALL, { id: ctx.waiter })).map((r) => r.tableCode), [late.code, mine.code, other.code]);
  assert.deepEqual((await ver(ALL, { id: 0 })).map((r) => r.tableCode), [late.code, other.code, mine.code]);
  assert.equal((await ver()).find((r) => r.tableCode === mine.code).waiterName, 'Marta');
});

test('cada uno ve lo suyo; otra sucursal y otra empresa, nada', { skip: SKIP }, async () => {
  const s = await mesa();
  await listo(await pide(s));
  waiterCalls.call(T, s.id, 'Ana');
  billRequests.request(T, s.id, { by: 'Ana', participantId: s.pid });
  assert.deepEqual((await ver(['kitchen:view'])).map(kinds), [['ready']]);
  assert.deepEqual((await ver(['payments:view'])).map(kinds), [['bill']]);
  assert.deepEqual(await ver(ALL, { branchId: ctx.b2 }), []);
  assert.deepEqual(await ver(ALL, { t: OTHER }), []);
  await assert.rejects(ver(['catalog:view']), (e) => e.status === 403);
});

test('la campanita y los números del menú dicen lo mismo', { skip: SKIP }, async () => {
  const [a, b] = [await mesa(), await mesa()];
  await listo(await pide(a)); await listo(await pide(null));
  waiterCalls.call(T, a.id, 'Ana'); waiterCalls.call(T, b.id, 'Ana');
  const rows = await ver();
  const c = await notices.summary(T, ctx.b, { id: 1, isSuperadmin: true, defaultBranchId: null, permissions: new Set() });
  assert.equal(rows.filter((r) => kinds(r).includes('call')).length, c.salon.count);
  assert.equal(rows.flatMap((r) => r.things).filter((x) => x.kind === 'ready').reduce((t, x) => t + x.n, 0), c.deliver.count);
});

// ---- a dónde lleva el botón (la misma función que usa la pantalla)
test('el botón lleva a donde esa persona puede resolverlo', async () => {
  const { goOf, titleOf } = await import('../../frontend/src/app/core/notices.logic.ts');
  const row = (...ks) => ({ key: 's5', sessionId: 5, tableCode: '5', waiterUserId: null, waiterName: null, minutes: 0, late: false, things: ks.map((kind) => ({ kind, n: 1, min: 0, late: false })) });
  const go = (r, perms, admin = false) => { const g = goOf(r, (p) => perms.includes(p), 2, admin); return g && [g.label, g.path]; };
  const waiter = ['tables:view', 'orders:view'];
  const cashier = ['tables:view', 'payments:view', 'payments:charge'];
  assert.deepEqual(go(row('call', 'ready'), waiter), ['Ver mesa', '/staff/mesas']);
  assert.deepEqual(go(row('ready', 'bill'), cashier), ['Entregar', '/staff/entregar']);
  assert.deepEqual(go(row('bill'), cashier, true), ['Cobrar', '/admin/caja']);
  assert.deepEqual(go(row('bill'), waiter), ['Ver mesa', '/staff/mesas']);
  assert.deepEqual(go(row('delayed'), ['kitchen:view']), ['Ver cocina', '/staff/cocina']);
  const counter = { ...row('ready'), sessionId: null, tableCode: undefined, code: 'A1B2C' };
  assert.deepEqual([titleOf(counter), go(counter, ['kitchen:view'])], ['Mostrador #A1B2C', ['Entregar', '/staff/entregar']]);
});

// ---- que el botón abra lo que dice (auditoría del paso 3)
test('Caja entiende los enlaces de la campanita: la mesa y Conciliación, también si ya está abierta', async () => {
  const { goOf, tasksGo } = await import('../../frontend/src/app/core/notices.logic.ts');
  const { cashEntry } = await import('../../frontend/src/app/features/admin/cash-entry.logic.ts');
  const entry = (q) => cashEntry((k) => (q[k] == null ? null : String(q[k])));
  const bill = { key: 's5', sessionId: 5, tableCode: '5', waiterUserId: null, waiterName: null, minutes: 0, late: false, things: [{ kind: 'bill', n: 1, min: 0, late: false }] };
  for (const perms of [['payments:view', 'payments:charge'], ['payments:view']]) {
    const g = goOf(bill, (p) => perms.includes(p), 2, true);
    assert.deepEqual(entry(g.query), { branchId: 2, sessionId: 5, tasks: false, pay: null, bell: true, again: true });
  }
  const t = entry(tasksGo(2, false).query);
  assert.deepEqual([t.tasks, t.pay, t.again], [true, null, true], 'no se confunde con un aviso de pago');
  // Los enlaces de antes siguen igual.
  assert.deepEqual(entry({ branchId: 2, sessionId: 5, aviso: 9, demas: 1 }), { branchId: 2, sessionId: 5, tasks: false, pay: { warn: true }, bell: false, again: true });
  assert.deepEqual(entry({ sessionId: 5 }), { branchId: null, sessionId: 5, tasks: false, pay: null, bell: false, again: false });
});

test('mesa colgada o completa con alguien esperando: lo dice cada una', { skip: SKIP }, async () => {
  const a = await mesa(); const b = await mesa();
  waiterCalls.call(T, a.id, 'Cliente nuevo por QR: la cuenta anterior sigue abierta');
  waiterCalls.call(T, b.id, 'Mesa completa: alguien quiere sumarse');
  const l = await ver();
  assert.deepEqual(kinds(l.find((r) => r.sessionId === a.id)), ['knock']);
  assert.deepEqual(kinds(l.find((r) => r.sessionId === b.id)), ['full']);
});

test('«listo» de una mesa dice de qué sucursal es', { skip: SKIP }, async () => {
  const got = [];
  const stop = require('../src/http/sse')._tap((e) => got.push(e));
  const s = await mesa();
  await listo(await pide(s));
  if (typeof stop === 'function') stop();
  assert.equal(got.find((e) => e.event === 'ticket_ready')?.data.branchId, ctx.b);
});
