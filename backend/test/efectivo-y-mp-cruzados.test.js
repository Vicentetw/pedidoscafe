// Caso real del dueño (2026-12-28): dos cafés en la mesa; uno se pagó por Mercado
// Pago pero acá figuraba pendiente, y en Caja se cobró en efectivo. Terminó
// «pagado de más» y, a la vez, con un café sin pagar. Antes de recibir efectivo
// se le pregunta a Mercado Pago por los cobros en curso de esa cuenta.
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

const T = 998401;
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
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cruce MP', 'cobros-cruce-test']);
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


const deMas = async (s) => Number((await db.query("SELECT COALESCE(SUM(r.amount),0) x FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.session_id = ?", [s.id]))[0][0].x);
async function pagoEnMp(p, id, status = 'approved') {
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id, status, externalReference: ref, amount: 1000, currency: 'ARS', createdAt: new Date().toISOString() });
}
const yaPago = (e) => e.code === 'PAID_ONLINE';

test('el caso del dueño: no se cobra en efectivo lo ya pagado por MP, y el segundo café se cobra bien', async () => {
  const s = await mesa(2);
  await pide(s, s.gente[0]);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  await pagoEnMp(p, 'cr-a');
  await assert.rejects(cobrar(s, { mode: 'GROUP', provider: 'CASH' }), yaPago);
  assert.equal((await pago(p.id)).status, 'APPROVED');
  await pide(s, s.gente[1]);
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  const x = await saldo(s);
  assert.deepEqual([x.total_amount, x.paid_amount, x.status], ['2000.00', '2000.00', 'PAID']);
  assert.equal(await deMas(s), 0);
});

test('los dos cafés mandados: tampoco cobra de más; al reintentar cobra sólo lo que falta', async () => {
  const s = await mesa(2);
  await pide(s, s.gente[0]); await pide(s, s.gente[1]);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  await pagoEnMp(p, 'cr-b');
  await assert.rejects(cobrar(s, { mode: 'GROUP', provider: 'CASH' }), yaPago);
  const c = await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.equal(c.amount, '1000.00');
  assert.equal(await deMas(s), 0);
});

test('cobrar la parte de otra persona no se frena, y el pago online queda acreditado', async () => {
  const s = await mesa(2);
  await pide(s, s.gente[0]); await pide(s, s.gente[1]);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  await pagoEnMp(p, 'cr-c');
  await cobrar(s, { mode: 'INDIVIDUAL', participantId: s.gente[1].public_id, provider: 'CASH' });
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal(await deMas(s), 0);
});

test('dividir en partes iguales también verifica', async () => {
  const s = await mesa(2);
  await pide(s, s.gente[0]); await pide(s, s.gente[1]);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  await pagoEnMp(p, 'cr-d');
  await assert.rejects(paySvc.splitEqual(T, s.id, 2, staff, ctx.cash), yaPago);
  await paySvc.splitEqual(T, s.id, 2, staff, ctx.cash);
  assert.equal((await saldo(s)).paid_amount, '2000.00');
  assert.equal(await deMas(s), 0);
});

test('si MP no contesta o nadie pagó, el efectivo se cobra igual', async () => {
  for (const caso of ['nadie', 'caído']) {
    const s = await mesa(); await pide(s, s.gente[0]);
    await conMp(s);
    if (caso === 'caído') mp.findPaymentByExternalReference = async () => { throw new Error('caído'); };
    await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
    assert.equal((await saldo(s)).status, 'PAID', caso);
  }
});

test('tal cual pasó: MP pagó «mesa completa» y se cobra en efectivo a otra persona', async () => {
  const s = await mesa(2);
  const [vicente, vicente2] = s.gente;
  await pide(s, vicente2);
  const p = await conMp(s);
  await pagoEnMp(p, 'cr-real');
  const efectivo = () => cobrar(s, { mode: 'INDIVIDUAL', participantId: vicente2.public_id, provider: 'CASH' });
  await assert.rejects(efectivo(), yaPago);
  await assert.rejects(efectivo(), (e) => e.code === 'ALREADY_PAID');
  await pide(s, vicente);
  await cobrar(s, { mode: 'INDIVIDUAL', participantId: vicente.public_id, provider: 'CASH' });
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal(await deMas(s), 0);
});

test('si el aviso de MP entra justo en el medio, el efectivo igual se frena', async () => {
  const s = await mesa(2);
  await pide(s, s.gente[0]); await pide(s, s.gente[1]);
  const p = await conMp(s, 'INDIVIDUAL', s.gente[0]);
  await pagoEnMp(p, 'cr-medio');
  mp.findPaymentByExternalReference = async (ref) => { await aviso(p.id, 'cr-medio', 'approved', 1000); return inMp.get(ref); };
  await assert.rejects(cobrar(s, { mode: 'GROUP', provider: 'CASH' }), yaPago);
});

test('si aparece un pago por otro monto, avisa una vez antes de recibir el efectivo', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'cr-otro', status: 'approved', externalReference: ref, amount: 900, currency: 'ARS' });
  await assert.rejects(cobrar(s, { mode: 'GROUP', provider: 'CASH' }), (e) => e.code === 'PAYMENT_REVIEW');
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.equal((await saldo(s)).status, 'PAID');
});

test('si falla al acreditar lo de MP, el efectivo no queda trabado', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id: 'cr-falla', status: 'approved', externalReference: ref, get amount() { throw new Error('respuesta rota'); } });
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.equal((await saldo(s)).status, 'PAID');
});

test('la consulta previa al efectivo espera poco', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  await conMp(s);
  let opts;
  mp.findPaymentByExternalReference = async (ref, o) => { opts = o; return null; };
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.ok(opts?.timeoutMs <= 3000);
});
