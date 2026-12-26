// R3 / T2 (2026-12-09): un pago de MercadoPago que queda a medias (PENDING)
// nunca vencía, y esa mesa no se cerraba sola nunca. Ahora:
//  - pasados `payments.mp_pending_expire_minutes` (30, por sucursal) se
//    consulta a MP: aprobado → se acredita; en proceso → se deja; nada → EXPIRED;
//    MP no responde → se reintenta en la próxima vuelta;
//  - red de seguridad: si un pago vencido igual se aprueba después, se
//    registra (suma a la cuenta, o devolución pendiente si ya estaba paga).
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const mpProvider = require('../src/modules/payments/providers/mercadopago.provider');
const settingsRepo = require('../src/modules/platform/settings.repository');

const T = 998982;
const guest = { kind: 'guest', actorId: null };
const ctx = {};
let n = 0;
const orig = {};

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'MP vence', 'mp-vence-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await require('./helpers/cash').openCash(T, b.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  orig.token = config.mercadopago.accessToken;
  orig.createCheckout = mpProvider.createCheckout;
  orig.find = mpProvider.findPaymentByExternalReference;
  orig.fetch = mpProvider.fetchPaymentStatus;
  config.mercadopago.accessToken = 'TEST-token';
  mpProvider.createCheckout = async () => ({ providerRef: `pref-${Date.now()}-${Math.random()}`, initPoint: 'https://mp.test/checkout' });
});

after(async () => {
  config.mercadopago.accessToken = orig.token;
  mpProvider.createCheckout = orig.createCheckout;
  mpProvider.findPaymentByExternalReference = orig.find;
  mpProvider.fetchPaymentStatus = orig.fetch;
  await resetTenant(T);
  await db.end().catch(() => {});
});

beforeEach(async () => {
  await db.query('DELETE FROM settings WHERE tenant_id = ?', [T]);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]); // 5.31 #3: se prueba aparte
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'payments.mp_platform_account', 'true')", [T]); // empresa habilitada para cobrar online
  mpProvider.findPaymentByExternalReference = async () => null;
});

async function sessionWithMpPayment() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `V${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  const pay = await paySvc.chargeSession(T, sess.id, { mode: 'GROUP', provider: 'MERCADOPAGO' }, { actorId: null, req: {} });
  return { sessionId: sess.id, paymentId: pay.id, externalReference: pay.external_reference };
}
const ageMinutes = (paymentId, min) => db.query('UPDATE payments SET created_at = NOW() - INTERVAL ? MINUTE WHERE id = ?', [min, paymentId]);
const payStatus = async (id) => (await db.query('SELECT status FROM payments WHERE id = ?', [id]))[0][0].status;
const sessionRow = async (id) => (await db.query('SELECT status, paid_amount FROM table_sessions WHERE id = ?', [id]))[0][0];

test('pendiente hace 31 min y MP no tiene nada: vence (EXPIRED)', async () => {
  const s = await sessionWithMpPayment();
  assert.equal(await payStatus(s.paymentId), 'PENDING');
  await ageMinutes(s.paymentId, 31);
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'EXPIRED');
  const [[a]] = await db.query("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'payment' AND entity_id = ? AND action = 'auto_expire'", [T, String(s.paymentId)]);
  assert.ok(a, 'queda auditado');
});

test('todavía no pasó el tiempo: no se toca', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 10);
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'PENDING');
});

test('el tiempo se configura por sucursal', async () => {
  await settingsRepo.set(T, 'payments.mp_pending_expire_minutes', 120, { branchId: ctx.branchId });
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 61);
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'PENDING');
  await ageMinutes(s.paymentId, 121);
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'EXPIRED');
});

test('MP dice aprobado: se acredita en vez de vencer', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 31);
  mpProvider.findPaymentByExternalReference = async (ref) => ({ id: 'mp-1', status: 'approved', statusDetail: 'accredited', externalReference: ref });
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'APPROVED');
  assert.equal(Number((await sessionRow(s.sessionId)).paid_amount), 1000);
});

test('MP dice "en proceso": no se vence (hay un pago real en curso)', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 31);
  mpProvider.findPaymentByExternalReference = async (ref) => ({ id: 'mp-2', status: 'in_process', statusDetail: 'pending_review', externalReference: ref });
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'PENDING');
});

test('MP no responde: no se vence (se reintenta la próxima vuelta)', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 31);
  mpProvider.findPaymentByExternalReference = async () => { throw new Error('MP caído'); };
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'PENDING');
});

test('vencido el pago, la mesa paga en efectivo y se puede cerrar sola (ya no hay pago "en curso")', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 31);
  await paySvc.expireStaleMpPayments();
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, { actorId: null, req: {} });
  assert.equal((await sessionRow(s.sessionId)).status, 'PAID');
  await db.query('UPDATE table_sessions SET last_activity_at = NOW() - INTERVAL 31 MINUTE WHERE id = ?', [s.sessionId]);
  await db.query("UPDATE orders SET status = 'DELIVERED', updated_at = NOW() - INTERVAL 31 MINUTE WHERE session_id = ?", [s.sessionId]);
  await tablesSvc.runHousekeeping();
  assert.equal((await sessionRow(s.sessionId)).status, 'CLOSED');
});

test('red de seguridad: un pago vencido que MP aprueba después igual se registra (devolución pendiente si ya estaba paga)', async () => {
  const s = await sessionWithMpPayment();
  await ageMinutes(s.paymentId, 31);
  await paySvc.expireStaleMpPayments();
  assert.equal(await payStatus(s.paymentId), 'EXPIRED');
  // la mesa se paga en efectivo...
  await paySvc.chargeSession(T, s.sessionId, { mode: 'GROUP', provider: 'CASH' }, { actorId: null, req: {} });
  // ...y el cliente igual completó el pago de MP: llega el webhook.
  mpProvider.fetchPaymentStatus = async (id) => ({ id, status: 'approved', statusDetail: 'accredited', externalReference: s.externalReference });
  const r = await paySvc.processMpWebhookNotification({ dataId: `late-${s.paymentId}`, topic: 'payment', signatureOk: true });
  assert.equal(r.mapped, 'APPROVED');
  assert.equal(await payStatus(s.paymentId), 'APPROVED');
  const [[refund]] = await db.query('SELECT status, amount FROM refunds WHERE payment_id = ?', [s.paymentId]);
  assert.equal(refund.status, 'PENDING');
  assert.equal(Number(refund.amount), 1000);
  assert.equal(Number((await sessionRow(s.sessionId)).paid_amount), 1000, 'no se cobra dos veces');
});

