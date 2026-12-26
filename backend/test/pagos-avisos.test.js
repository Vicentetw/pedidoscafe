// Aviso al personal cuando entra un pago online (KNOWN_ISSUES 5.39): qué mesa
// pagó, cuánto y cuánto falta. Antes sólo llevaba el id y ninguna pantalla
// avisaba. No cambia nada de cómo se acredita el pago.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const mp = require('../src/modules/payments/providers/mercadopago.provider');

const T = 998396;
const guest = { kind: 'guest', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
const orig = {};
let n = 0;
let mpSeq = 0;
let created; // links creados
let expired; // links vencidos en MP
let inMp; // referencia → lo que MP responde al buscar
const WEBHOOK_IDS = [];

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Avisos pago', 'avisos-pago-test']);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  ctx.cash = (await openCash(T, ctx.branchId)).id;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  orig.token = config.mercadopago.accessToken;
  for (const k of ['createCheckout', 'findPaymentByExternalReference', 'fetchPaymentStatus', 'getCheckout', 'expireCheckout']) orig[k] = mp[k];
  config.mercadopago.accessToken = 'TEST-token';
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'payments.mp_platform_account', 'true')", [T]); // empresa habilitada para cobrar online
});
beforeEach(() => {
  created = []; expired = []; inMp = new Map();
  mp.createCheckout = async ({ amount }) => {
    const id = `pref-${++mpSeq}`; created.push({ id, amount });
    return { providerRef: id, initPoint: `https://mp.test/${id}` };
  };
  mp.getCheckout = async (id) => ({ initPoint: `https://mp.test/${id}` });
  mp.expireCheckout = async (id) => { expired.push(id); };
  mp.findPaymentByExternalReference = async (ref) => inMp.get(ref) ?? null;
});
after(async () => {
  config.mercadopago.accessToken = orig.token;
  for (const k of Object.keys(orig)) if (k !== 'token') mp[k] = orig[k];
  if (WEBHOOK_IDS.length) await db.query('DELETE FROM mp_webhook_events WHERE resource_id IN (?)', [WEBHOOK_IDS]);
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function mesa(personas = 1) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `C${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const [[p1]] = await db.query('SELECT id, public_id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const gente = [p1];
  for (let i = 1; i < personas; i++) {
    const [r] = await db.query("INSERT INTO session_participants (tenant_id, session_id, public_id, display_name) VALUES (?, ?, LEFT(REPLACE(UUID(), '-', ''), 20), ?)", [T, sess.id, `P${i}`]);
    gente.push((await db.query('SELECT id, public_id FROM session_participants WHERE id = ?', [r.insertId]))[0][0]);
  }
  return { id: sess.id, gente };
}
async function pide(s, persona, qty = 1) {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.id, participantId: persona.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  return o.id;
}
const cobrar = (s, input) => paySvc.chargeSession(T, s.id, { cashSessionId: input.provider === 'CASH' ? ctx.cash : undefined, ...input }, staff);
const conMp = (s, mode = 'GROUP', persona) => cobrar(s, { mode, provider: 'MERCADOPAGO', participantId: persona?.public_id });
const saldo = async (s) => (await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [s.id]))[0][0];
const pago = async (id) => (await db.query('SELECT status, provider_ref, external_reference FROM payments WHERE id = ?', [id]))[0][0];
const devoluciones = async (id) => (await db.query('SELECT amount, status FROM refunds WHERE payment_id = ?', [id]))[0];
const parte = async (s, persona) => Number((await paySvc.getSessionBalance(T, s.id)).byParticipant.find((x) => x.participantId === persona.public_id).remaining);
async function aviso(paymentId, dataId, status, amount) {
  const { external_reference: ref } = await pago(paymentId);
  WEBHOOK_IDS.push(dataId);
  mp.fetchPaymentStatus = async (id) => ({ id, status, statusDetail: status, externalReference: ref, amount });
  return paySvc.processMpWebhookNotification({ dataId, topic: 'payment', signatureOk: true });
}

const { _tap } = require('../src/http/sse');
const paymentsRepo = require('../src/modules/payments/payments.repository');
async function conAvisos(fn) {
  const got = [];
  const off = _tap((m) => { if (m.tenantId === T) got.push(m); });
  try { await fn(); } finally { off(); }
  return got.filter((m) => m.event === 'payment_approved');
}

test('pagan toda la mesa: el aviso dice mesa, monto y que no falta nada', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const [a, ...otros] = await conAvisos(() => aviso(p.id, 'av-1', 'approved'));
  assert.equal(otros.length, 0);
  assert.equal(a.topic, 'payments');
  assert.equal(a.branchId, ctx.branchId);
  const [[t]] = await db.query('SELECT t.code FROM tables t JOIN table_sessions s ON s.table_id = t.id WHERE s.id = ?', [s.id]);
  assert.deepEqual(a.data, { paymentId: p.id, amount: '1000.00', sessionId: s.id, orderId: null, branchId: ctx.branchId,
    tableCode: t.code, waiterUserId: null, branchName: null, remaining: '0.00', excess: '0.00' });
});

test('paga una persona: dice cuánto falta en la mesa', async () => {
  const s = await mesa(2); await pide(s, s.gente[0]); await pide(s, s.gente[1], 2);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  const [a] = await conAvisos(() => aviso(p.id, 'av-2', 'approved'));
  assert.equal(a.data.amount, '1000.00');
  assert.equal(a.data.remaining, '2000.00');
});

test('pagan algo que ya estaba pago: avisa que hay plata de más', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'av-3a', 'rejected');
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  const [a] = await conAvisos(() => aviso(p.id, 'av-3b', 'approved'));
  assert.equal(a.data.excess, '1000.00');
});

test('rechazado o repetido: no avisa', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  assert.equal((await conAvisos(() => aviso(p.id, 'av-4a', 'rejected'))).length, 0);
  assert.equal((await conAvisos(() => aviso(p.id, 'av-4b', 'approved'))).length, 1);
  assert.equal((await conAvisos(() => aviso(p.id, 'av-4b', 'approved'))).length, 0);
});

test('con «Verificar pago» también avisa', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'av-5', status: 'approved', statusDetail: 'ok', externalReference: ref, amount: 1000 });
  const [a] = await conAvisos(() => paySvc.checkPendingMpPayment(T, p.id, staff));
  assert.equal(a.data.amount, '1000.00');
});

test('si lo encuentra el control automático (el aviso de MP no llegó), también avisa', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  await db.query('UPDATE payments SET created_at = NOW() - INTERVAL 2 HOUR WHERE id = ?', [p.id]);
  inMp.set(ref, { id: 'av-7', status: 'approved', statusDetail: 'ok', externalReference: ref, amount: 1000 });
  const got = await conAvisos(() => paySvc.expireStaleMpPayments());
  assert.deepEqual(got.map((x) => [x.data.paymentId, x.data.amount, x.data.remaining]), [[p.id, '1000.00', '0.00']]);
});

test('con más de una sucursal, el aviso dice cuál', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const [b2] = await db.query("INSERT INTO branches (tenant_id, code, name) VALUES (?, 'norte', 'Norte')", [T]);
  try {
    const [a] = await conAvisos(() => aviso(p.id, 'av-8', 'approved'));
    assert.equal(a.data.branchName, 'Centro');
  } finally { await db.query('DELETE FROM branches WHERE id = ?', [b2.insertId]); }
});

test('si no se puede armar el detalle, el pago se acredita igual y el aviso sale con el id', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const real = paymentsRepo.approvedNotice;
  paymentsRepo.approvedNotice = async () => { throw new Error('base ocupada'); };
  let got;
  try { got = await conAvisos(() => aviso(p.id, 'av-6', 'approved')); } finally { paymentsRepo.approvedNotice = real; }
  assert.deepEqual(got.map((x) => x.data), [{ paymentId: p.id }]);
  assert.equal((await saldo(s)).paid_amount, '1000.00');
});

test('otra empresa no puede leer el detalle de un pago ajeno', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  assert.equal(await paymentsRepo.approvedNotice(T + 1, p.id), null);
});
