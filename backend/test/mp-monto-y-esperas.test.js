// Paso 4 del plan (2026-12-28): lo que Mercado Pago dice que se pagó se compara
// con lo que se pidió. Si no coincide (monto o moneda) no se acredita solo:
// queda en Conciliación, avisa al personal y no se abre otro cobro online por
// lo mismo. Y ninguna consulta a Mercado Pago espera para siempre.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const sse = require('../src/http/sse');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const mp = require('../src/modules/payments/providers/mercadopago.provider');

const T = 998397;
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
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Monto MP', 'cobros-monto-test']);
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
async function aviso(paymentId, dataId, status, amount, currency = 'ARS') {
  const { external_reference: ref } = await pago(paymentId);
  WEBHOOK_IDS.push(dataId);
  mp.fetchPaymentStatus = async (id) => ({ id, status, statusDetail: status, externalReference: ref, amount, currency });
  return paySvc.processMpWebhookNotification({ dataId, topic: 'payment', signatureOk: true });
}


const motivo = async (id) => (await db.query('SELECT amount, status, reason FROM refunds WHERE payment_id = ?', [id]))[0];
async function conEventos(fn) {
  const got = [];
  const off = sse._tap((m) => { if (m.tenantId === T) got.push(m); });
  try { await fn(); } finally { off(); }
  return got;
}

for (const [caso, monto, moneda] of [['de menos', 900, 'ARS'], ['de más', 1100, 'ARS'], ['en otra moneda', 1000, 'USD']]) {
  test(`pago ${caso}: no se acredita, queda para revisar y avisa`, async () => {
    const s = await mesa(); const o = await pide(s, s.gente[0]);
    const p = await conMp(s);
    const evs = await conEventos(() => aviso(p.id, `mm-${monto}-${moneda}`, 'approved', monto, moneda));
    assert.equal((await saldo(s)).paid_amount, '0.00');
    assert.notEqual((await saldo(s)).status, 'PAID');
    assert.equal((await db.query('SELECT payment_status x FROM orders WHERE id = ?', [o]))[0][0].x, 'UNPAID');
    assert.equal((await pago(p.id)).status, 'CANCELLED');
    const r = await motivo(p.id);
    assert.equal(r.length, 1);
    assert.equal(r[0].amount, `${monto}.00`);
    assert.equal(r[0].status, 'PENDING');
    assert.match(r[0].reason, /no se sumó/i);
    assert.equal(evs.filter((e) => e.event === 'payment_approved').length, 0);
    const [a] = evs.filter((e) => e.event === 'payment_review');
    assert.equal(a.data.paymentId, p.id);
    assert.equal(a.data.amount, '1000.00');
    const rec = await paySvc.getReconciliation(T, ctx.branchId);
    assert.ok(rec.pendingRefunds.some((x) => x.payment_id === p.id));
  });
}

test('avisos repetidos, «Verificar pago» y dos a la vez: se anota una sola vez', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'mm-rep', status: 'approved', externalReference: ref, amount: 900, currency: 'ARS' });
  await Promise.all([aviso(p.id, 'mm-rep', 'approved', 900), paySvc.checkPendingMpPayment(T, p.id, staff)]);
  const v = await paySvc.checkPendingMpPayment(T, p.id, staff);
  assert.equal(v.needsReview, true);
  assert.equal((await motivo(p.id)).length, 1);
  assert.equal((await saldo(s)).paid_amount, '0.00');
});

test('el control automático tampoco lo acredita, y avisa', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  await db.query('UPDATE payments SET created_at = NOW() - INTERVAL 2 HOUR WHERE id = ?', [p.id]);
  inMp.set(ref, { id: 'mm-auto', status: 'approved', externalReference: ref, amount: 900, currency: 'ARS' });
  const evs = await conEventos(() => paySvc.expireStaleMpPayments());
  assert.equal(evs.filter((e) => e.event === 'payment_review' && e.data.paymentId === p.id).length, 1);
  assert.equal((await saldo(s)).paid_amount, '0.00');
});

test('con un pago para revisar no se abre otro cobro online; en efectivo sí se puede', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'mm-otro', status: 'approved', externalReference: ref, amount: 900, currency: 'ARS' });
  for (let i = 0; i < 2; i++) await assert.rejects(conMp(s), (e) => e.code === 'PAYMENT_REVIEW');
  assert.equal(created.length, 1);
  assert.equal((await motivo(p.id)).length, 1);
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.equal((await saldo(s)).paid_amount, '1000.00');
});

test('si después se devuelve en Mercado Pago, se puede volver a cobrar online', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  await aviso(p.id, 'mm-dev', 'approved', 900);
  // MP muestra primero un intento rechazado más nuevo, y hay más de 10 links cerrados después.
  inMp.set(ref, { id: 'mm-otro-intento', status: 'rejected', externalReference: ref, amount: 1000, currency: 'ARS' });
  for (let i = 0; i < 12; i++) await db.query("INSERT INTO payments (public_id, tenant_id, branch_id, session_id, kind, provider, amount, currency, status, external_reference, provider_ref) VALUES (?, ?, ?, ?, 'SESSION_GROUP', 'MERCADOPAGO', '1000.00', 'ARS', 'EXPIRED', ?, ?)", [`dev-${s.id}-${i}`, T, ctx.branchId, s.id, `dev-${s.id}-${i}`, `link-${i}`]);
  await assert.rejects(conMp(s), (e) => e.code === 'PAYMENT_REVIEW');
  mp.fetchPaymentStatus = async (id) => ({ id, status: 'refunded', externalReference: ref, amount: 900, currency: 'ARS' });
  assert.ok((await conMp(s)).checkoutUrl);
});

test('pedido de mostrador con otro monto: no queda pagado', async () => {
  const quien = { kind: 'staff', actorId: null };
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, quien);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, quien);
  await orderSvc.submitOrder(T, o.id, quien);
  const p = await paySvc.chargeOrder(T, o.id, { provider: 'MERCADOPAGO' }, staff);
  await aviso(p.id, 'mm-most', 'approved', 900);
  assert.equal((await db.query('SELECT payment_status x FROM orders WHERE id = ?', [o.id]))[0][0].x, 'UNPAID');
  assert.equal((await motivo(p.id)).length, 1);
});

test('monto igual (número o texto): se acredita como siempre', async () => {
  for (const [i, m] of [1000, '1000.00'].entries()) {
    const s = await mesa(); await pide(s, s.gente[0]);
    const p = await conMp(s);
    await aviso(p.id, `mm-ok-${i}`, 'approved', m);
    assert.equal((await saldo(s)).paid_amount, '1000.00');
    assert.equal((await motivo(p.id)).length, 0);
  }
});

const noResponde = async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
test('crear el cobro y confirmar un pago tienen límite de espera y un error claro', async () => {
  for (const call of [
    (f) => orig.createCheckout({ externalReference: 'x', amount: '10.00', fetchImpl: f }),
    (f) => orig.fetchPaymentStatus('1', { fetchImpl: f }),
  ]) {
    let signal;
    await assert.rejects(call((url, opts) => { signal = opts?.signal; return noResponde(); }), (e) => e.code === 'MP_UNAVAILABLE' && e.status === 503);
    assert.ok(signal instanceof AbortSignal);
  }
});

test('si Mercado Pago no responde al crear el cobro, no queda nada en curso y se puede reintentar', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const ok = mp.createCheckout;
  mp.createCheckout = (a) => orig.createCheckout({ ...a, fetchImpl: noResponde });
  await assert.rejects(conMp(s), (e) => e.code === 'MP_UNAVAILABLE');
  mp.createCheckout = ok;
  assert.ok((await conMp(s)).checkoutUrl);
});

// ---------------------------------------------------------------- hallazgos de la auditoría
const quien = { kind: 'staff', actorId: null };
async function pedidoMostrador() {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, quien);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, quien);
  await orderSvc.submitOrder(T, o.id, quien);
  return o.id;
}
const cobraMp = (id) => paySvc.chargeOrder(T, id, { provider: 'MERCADOPAGO' }, staff);
const estadoPedido = async (id) => (await db.query('SELECT payment_status x FROM orders WHERE id = ?', [id]))[0][0].x;

test('mostrador: si el cobro anterior ya se pagó, se acredita y no se abre otro', async () => {
  const id = await pedidoMostrador();
  const p = await cobraMp(id);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'mo-1', status: 'approved', externalReference: ref, amount: 1000, currency: 'ARS' });
  await assert.rejects(cobraMp(id), (e) => e.code === 'ALREADY_PAID');
  assert.equal(created.length, 1);
  assert.equal(await estadoPedido(id), 'PAID');
});

test('mostrador: con un pago para revisar o en curso, o si MP no contesta, no se abre otro', async () => {
  const id = await pedidoMostrador();
  const p = await cobraMp(id);
  const { external_reference: ref } = await pago(p.id);
  const buscar = mp.findPaymentByExternalReference;
  mp.findPaymentByExternalReference = async () => { throw new Error('caído'); };
  await assert.rejects(cobraMp(id), (e) => e.code === 'PAYMENT_UNVERIFIED');
  mp.findPaymentByExternalReference = buscar;
  inMp.set(ref, { id: 'mo-2', status: 'in_process', externalReference: ref, amount: 1000, currency: 'ARS', createdAt: new Date().toISOString() });
  await assert.rejects(cobraMp(id), (e) => e.code === 'PAYMENT_IN_PROGRESS');
  inMp.set(ref, { id: 'mo-2', status: 'approved', externalReference: ref, amount: 900, currency: 'ARS' });
  await assert.rejects(cobraMp(id), (e) => e.code === 'PAYMENT_REVIEW');
  assert.equal(created.length, 1);
  assert.equal(await estadoPedido(id), 'UNPAID');
});

test('mostrador: si nadie pagó, se vuelve a usar el mismo link; dos toques a la vez no abren dos', async () => {
  const id = await pedidoMostrador();
  const a = await cobraMp(id);
  const b = await cobraMp(id);
  assert.equal(b.id, a.id);
  assert.ok(b.checkoutUrl);
  const otro = await pedidoMostrador();
  created = [];
  await Promise.allSettled([cobraMp(otro), cobraMp(otro)]);
  assert.equal(created.length, 1);
});

test('retenido por el aviso: aunque la búsqueda de MP venga vacía, no se abre otro cobro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'mm-vacia', 'approved', 900);
  await assert.rejects(conMp(s), (e) => e.code === 'PAYMENT_REVIEW');
  assert.equal(created.length, 1);
});

test('retenido justo después de preguntarle a MP: tampoco se abre otro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await db.query("UPDATE payments SET status = 'EXPIRED' WHERE id = ?", [p.id]);
  mp.expireCheckout = async () => { await aviso(p.id, 'mm-carrera', 'approved', 900); };
  await assert.rejects(conMp(s), (e) => e.code === 'PAYMENT_REVIEW');
  assert.equal(created.length, 1);
});

test('dos aprobados en el mismo link, uno mal y uno bien: se acredita el bueno y se anota sólo el otro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  const base = { status: 'approved', externalReference: ref, currency: 'ARS' };
  inMp.set(ref, { ...base, id: 'dm-1', amount: 900, otherApproved: [{ ...base, id: 'dm-2', amount: 1000 }] });
  await paySvc.checkPendingMpPayment(T, p.id, staff);
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.deepEqual((await motivo(p.id)).map((x) => x.amount), ['900.00']);
});

test('retenido y después entra el pago correcto por el mismo link: se acredita', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'mb-1', 'approved', 900);
  await aviso(p.id, 'mb-2', 'approved', 1000);
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.deepEqual((await motivo(p.id)).map((x) => x.amount), ['900.00']);
});
