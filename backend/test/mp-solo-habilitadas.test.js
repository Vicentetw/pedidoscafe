// Paso 2 del plan del 2026-12-26: hay UNA cuenta de Mercado Pago para todo el
// sistema, así que sólo cobra online la empresa que el superadmin habilitó.
// Las demás no abren ningún cobro (su plata entraría en una cuenta ajena).
// Lo que ya estaba empezado se sigue acreditando.
require('../src/config');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const paySvc = require('../src/modules/payments/payments.service');
const mp = require('../src/modules/payments/providers/mercadopago.provider');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998944;
const T2 = 998945;
const staff = { actorId: null, req: {} };
const guest = { kind: 'guest' };
const NAMES = ['createCheckout', 'findPaymentByExternalReference', 'expireCheckout', 'getCheckout'];
const orig = {};
const ctx = {};
let created; let inMp; let srv; let superH; let duenoH; let n = 0;

async function mk(id) {
  await resetTenant(id);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [id, 'Solo MP ' + id, 'solo-mp-' + id]);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [id]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [id, 'centro', 'Centro']);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [id, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [id, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [id, c.insertId, 'cafe', 'Café', '1000.00']);
  return { branchId: b.insertId, cash: (await openCash(id, b.insertId)).id };
}
async function mesa(id) {
  const { branchId } = ctx[id];
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [id, branchId, `S${++n}`]);
  const started = await tablesSvc.startSession(await tablesRepo.createQrToken(id, branchId, t.insertId), { displayName: 'Ana' }, {});
  const [[s]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const [[p]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const o = await orderSvc.createOrder(id, { branchId, sessionId: s.id, participantId: p.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(id, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(id, o.id, guest);
  return { id: s.id, token: started.token };
}
const call = async (method, path, headers, body) => {
  const r = await fetch(`${srv.baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const habilitar = (id, enabled) => call('PUT', `/api/platform/tenants/${id}/online-payments`, superH, { enabled });
const nPagos = async (id) => Number((await db.query('SELECT COUNT(*) n FROM payments WHERE tenant_id = ?', [id]))[0][0].n);
const bloqueado = (e) => e.code === 'ONLINE_PAYMENT_DISABLED';

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  ctx[T] = await mk(T); ctx[T2] = await mk(T2);
  superH = await getTestAuthHeaders('test-solomp-super');
  duenoH = await getTestAuthHeaders('test-solomp-dueno', { isSuperadmin: false, tenantId: T });
  orig.token = config.mercadopago.accessToken;
  for (const k of NAMES) orig[k] = mp[k];
  config.mercadopago.accessToken = 'TEST-token';
});
beforeEach(async () => {
  if (!RUN) return;
  created = 0; inMp = new Map();
  mp.createCheckout = async () => { created += 1; return { providerRef: `pref-s${++n}`, initPoint: 'https://mp.test/x' }; };
  mp.getCheckout = async () => ({ initPoint: 'https://mp.test/x' });
  mp.expireCheckout = async () => {};
  mp.findPaymentByExternalReference = async (ref) => inMp.get(ref) ?? null;
  await db.query("DELETE FROM settings WHERE tenant_id IN (?, ?) AND `key` = 'payments.mp_platform_account'", [T, T2]);
});
after(async () => {
  if (RUN) {
    config.mercadopago.accessToken = orig.token;
    for (const k of NAMES) mp[k] = orig[k];
    await deleteTestUser('test-solomp-super');
    await deleteTestUser('test-solomp-dueno');
    await resetTenant(T);
    await resetTenant(T2);
    await srv.close();
  }
  await closeDb();
});

test('sin habilitar: el cliente no abre ningún cobro online y no queda un pago a medias', { skip: SKIP }, async () => {
  const s = await mesa(T);
  const auth = { Authorization: `Bearer ${s.token}` };
  const antes = await nPagos(T);
  for (const mode of ['GROUP', 'INDIVIDUAL']) {
    const r = await call('POST', '/api/session/payments', auth, { mode });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ONLINE_PAYMENT_DISABLED');
  }
  assert.equal(created, 0);
  assert.equal(await nPagos(T), antes);
  assert.equal((await call('GET', '/api/session', auth)).body.onlinePayment, false);
});

test('sin habilitar: Mostrador tampoco cobra con Mercado Pago, y el efectivo sigue igual', { skip: SKIP }, async () => {
  const o = await orderSvc.createOrder(T, { branchId: ctx[T].branchId, channel: 'COUNTER' }, { kind: 'staff' });
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, { kind: 'staff' });
  await orderSvc.submitOrder(T, o.id, { kind: 'staff' });
  await assert.rejects(paySvc.chargeOrder(T, o.id, { provider: 'MERCADOPAGO' }, staff), bloqueado);
  assert.equal(created, 0);
  assert.equal((await paySvc.chargeOrder(T, o.id, { provider: 'CASH', cashSessionId: ctx[T].cash }, staff)).status, 'APPROVED');
  const s = await mesa(T);
  assert.equal((await paySvc.chargeSession(T, s.id, { mode: 'GROUP', provider: 'CASH', cashSessionId: ctx[T].cash }, staff)).status, 'APPROVED');
});

test('habilitar una empresa la deja cobrar sólo a ella, y queda auditado', { skip: SKIP }, async () => {
  assert.equal((await habilitar(T, true)).status, 200);
  const s = await mesa(T);
  const auth = { Authorization: `Bearer ${s.token}` };
  const r = await call('POST', '/api/session/payments', auth, { mode: 'GROUP' });
  assert.equal(r.status, 201);
  assert.ok(r.body.checkoutUrl);
  assert.equal((await call('GET', '/api/session', auth)).body.onlinePayment, true);
  const otra = await mesa(T2);
  await assert.rejects(paySvc.chargeSession(T2, otra.id, { mode: 'GROUP', provider: 'MERCADOPAGO' }, staff), bloqueado);
  const lista = (await call('GET', '/api/platform/tenants', superH)).body.data;
  assert.deepEqual([T, T2].map((id) => lista.find((t) => t.id === id).online_payments), [true, false]);
  const [[a]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'online_payments'", [T]);
  assert.equal(Number(a.n), 1);
});

test('el dueño con todos los permisos no se puede habilitar solo, por ningún camino', { skip: SKIP }, async () => {
  assert.equal((await call('PUT', `/api/platform/tenants/${T}/online-payments`, duenoH, { enabled: true })).status, 403);
  assert.equal((await call('PUT', '/api/platform/settings/payments.mp_platform_account', duenoH, { value: true })).status, 422);
  const s = await mesa(T);
  const cobrar = () => paySvc.chargeSession(T, s.id, { mode: 'GROUP', provider: 'MERCADOPAGO' }, staff);
  await assert.rejects(cobrar(), bloqueado);
  // Una fila de sucursal tampoco alcanza: es por empresa.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, ?, 'payments.mp_platform_account', 'true')", [T, ctx[T].branchId]);
  await assert.rejects(cobrar(), bloqueado);
});

test('al deshabilitarla, un pago ya empezado se acredita igual', { skip: SKIP }, async () => {
  await habilitar(T, true);
  const s = await mesa(T);
  const pago = await paySvc.chargeSession(T, s.id, { mode: 'GROUP', provider: 'MERCADOPAGO' }, staff);
  await habilitar(T, false);
  const [[p]] = await db.query('SELECT external_reference FROM payments WHERE id = ?', [pago.id]);
  inMp.set(p.external_reference, { id: '777001', status: 'approved', externalReference: p.external_reference, amount: 1000 });
  assert.equal((await paySvc.checkPendingMpPayment(T, pago.id, staff)).status, 'APPROVED');
  const [[ses]] = await db.query('SELECT paid_amount FROM table_sessions WHERE id = ?', [s.id]);
  assert.equal(ses.paid_amount, '1000.00');
});

test('empresa inexistente o dato inválido: error claro; el perfil del personal informa si se cobra online', { skip: SKIP }, async () => {
  assert.equal((await habilitar(99999999, true)).status, 404);
  assert.equal((await habilitar(T, 'si')).status, 422);
  const me = async () => (await call('GET', '/api/platform/users/me', duenoH)).body.onlinePayment;
  assert.equal(await me(), false);
  await habilitar(T, true);
  assert.equal(await me(), true);
});
