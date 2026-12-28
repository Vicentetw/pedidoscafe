// Verificación automática de pagos de Mercado Pago (KNOWN_ISSUES 5.51): si el
// aviso no llega, el servidor pregunta solo y Caja y el mozo se enteran sin
// tocar «Verificar pago».
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const sse = require('../src/http/sse');
const job = require('../src/jobs/checkMpPayments');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const mp = require('../src/modules/payments/providers/mercadopago.provider');

const T = 998403;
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
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Auto MP', 'cobros-auto-test']);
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


// La tarea mira los cobros de todas las empresas: acá, sólo los de ésta (en la
// misma base quedan cobros de otras pruebas).
const repo = require('../src/modules/payments/payments.repository');
const T2 = 998404; // otra empresa
const listar = repo.listRecentMpLinks;
repo.listRecentMpLinks = async (...a) => (await listar(...a)).filter((r) => [T, T2].includes(Number(r.tenant_id)));
let preguntas;
let reloj = Date.now();
const vuelta = (segundos = 0) => { reloj += segundos * 1000; return job.runOnce(reloj); };
beforeEach(async () => {
  await db.query("UPDATE payments SET created_at = NOW() - INTERVAL 1 DAY WHERE provider = 'MERCADOPAGO' AND tenant_id = ?", [T]);
  job.stop();
  reloj += 10 * 60 * 1000;
  preguntas = [];
  mp.findPaymentByExternalReference = async (ref) => { preguntas.push(ref); return inMp.get(ref) ?? null; };
});
async function pagoEnMp(p, id, extra = {}) {
  const { external_reference: ref } = await pago(p.id);
  inMp.set(ref, { id, status: 'approved', externalReference: ref, amount: 1000, currency: 'ARS', ...extra });
  return ref;
}
async function conEventos(fn) {
  const got = [];
  const off = sse._tap((m) => { if (m.tenantId === T) got.push(m.event); });
  try { await fn(); } finally { off(); }
  return got;
}

test('pagaron y el aviso de MP no llegó: se acredita solo y avisa una vez', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await vuelta();
  assert.equal((await pago(p.id)).status, 'PENDING', 'todavía no pagó: sigue igual');
  await pagoEnMp(p, 'au-1');
  const evs = await conEventos(async () => { await vuelta(10); await vuelta(10); });
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.equal(evs.filter((e) => e === 'payment_approved').length, 1);
});

test('el aviso de MP y la tarea a la vez: se acredita una sola vez', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await pagoEnMp(p, 'au-2');
  await Promise.all([aviso(p.id, 'au-2', 'approved', 1000), vuelta(10)]);
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.equal((await devoluciones(p.id)).length, 0);
});

test('pago por otro monto: queda para revisar, no se acredita', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await pagoEnMp(p, 'au-3', { amount: 900 });
  const evs = await conEventos(() => vuelta(10));
  assert.equal((await saldo(s)).paid_amount, '0.00');
  assert.ok(evs.includes('payment_review'));
});

test('un rechazo no cierra el cobro: puede reintentar en el mismo link y se acredita', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await pagoEnMp(p, 'au-4', { status: 'rejected' });
  await vuelta(10);
  assert.equal((await pago(p.id)).status, 'PENDING');
  await pagoEnMp(p, 'au-4b');
  await vuelta(10);
  assert.equal((await saldo(s)).status, 'PAID');
});

test('pregunta seguido al principio y menos después; pasado el día, no', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const edad = (min) => db.query('UPDATE payments SET created_at = NOW() - INTERVAL ? MINUTE WHERE id = ?', [min, p.id]);
  await vuelta(10); await vuelta(10);
  assert.equal(preguntas.length, 2);
  await edad(7); preguntas = [];
  await vuelta(10); await vuelta(10); await vuelta(10);
  assert.equal(preguntas.length, 1);
  await edad(20); preguntas = [];
  for (let i = 0; i < 6; i++) await vuelta(10);
  assert.equal(preguntas.length, 1);
  await edad(90); preguntas = [];
  for (let i = 0; i < 30; i++) await vuelta(10);
  assert.equal(preguntas.length, 1, 'sigue pendiente: cada 5 minutos');
  await edad(25 * 60); preguntas = [];
  await vuelta(600);
  assert.equal(preguntas.length, 0);
});

test('si MP no contesta, espera un minuto y después sigue', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  await conMp(s);
  const bien = mp.findPaymentByExternalReference;
  mp.findPaymentByExternalReference = async () => { throw new Error('caído'); };
  assert.equal((await vuelta(10)).unreachable, true);
  mp.findPaymentByExternalReference = bien;
  assert.equal(await vuelta(10), null);
  assert.equal((await vuelta(60)).checked, 1);
});

test('muchos cobros a la vez: hasta 20 por vuelta, cinco juntos, y no queda ninguno sin mirar', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  for (let i = 0; i < 25; i++) await db.query("INSERT INTO payments (public_id, tenant_id, branch_id, session_id, kind, provider, amount, currency, status, external_reference, provider_ref) VALUES (?, ?, ?, ?, 'SESSION_SPLIT', 'MERCADOPAGO', '10.00', 'ARS', 'PENDING', ?, ?)", [`auto-${i}`, T, ctx.branchId, s.id, `auto-${i}`, `lk-${i}`]);
  let juntos = 0; let max = 0;
  mp.findPaymentByExternalReference = async (ref) => {
    preguntas.push(ref); juntos += 1; max = Math.max(max, juntos);
    await new Promise((r) => setTimeout(r, 5)); juntos -= 1; return null;
  };
  assert.equal((await vuelta(10)).checked, 20);
  await vuelta(10);
  assert.equal(new Set(preguntas).size, 25);
  assert.equal(max, 5);
});

test('sin Mercado Pago configurado no hace nada', async () => {
  const t = config.mercadopago.accessToken;
  config.mercadopago.accessToken = null;
  try { assert.equal(await vuelta(10), null); } finally { config.mercadopago.accessToken = t; }
});

const links = async (tenant, branchId, cuantos, pref) => {
  for (let i = 0; i < cuantos; i++) await db.query("INSERT INTO payments (public_id, tenant_id, branch_id, kind, provider, amount, currency, status, external_reference, provider_ref) VALUES (?, ?, ?, 'ORDER', 'MERCADOPAGO', '10.00', 'ARS', 'PENDING', ?, ?)", [`${pref}-${i}`, tenant, branchId, `${pref}-${i}`, `lk-${pref}-${i}`]);
};
test('una empresa con muchos cobros no deja esperando a otra', async () => {
  await resetTenant(T2);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Chica', 'cobros-auto-chica']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T2, 'c', 'C']);
  try {
    await links(T2, b.insertId, 1, 'chica');
    await links(T, ctx.branchId, 230, 'grande');
    await vuelta(10);
    assert.equal(preguntas.length, 20);
    assert.ok(preguntas.includes('chica-0'));
  } finally { await resetTenant(T2); }
});

test('un link reusado vuelve a mirarse seguido', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await db.query('UPDATE payments SET created_at = NOW() - INTERVAL 28 MINUTE WHERE id = ?', [p.id]);
  assert.equal((await conMp(s)).id, p.id, 'es el mismo cobro');
  reloj = Date.now(); preguntas = [];
  for (let i = 0; i < 3; i++) await vuelta(10);
  assert.equal(preguntas.length, 3);
});

test('vencido o cancelado y pagado después: se acredita solo; los retenidos no se vuelven a mirar', async () => {
  for (const st of ['EXPIRED', 'CANCELLED', 'REJECTED']) {
    const s = await mesa(); await pide(s, s.gente[0]);
    const p = await conMp(s);
    await db.query('UPDATE payments SET status = ?, created_at = NOW() - INTERVAL 2 HOUR WHERE id = ?', [st, p.id]);
    await pagoEnMp(p, `au-${st}`);
    await vuelta(300);
    assert.equal((await saldo(s)).status, 'PAID', st);
  }
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const ref = await pagoEnMp(p, 'au-ret', { amount: 900 });
  await vuelta(300);
  preguntas = [];
  await vuelta(300);
  assert.ok(!preguntas.includes(ref));
});

test('una consulta que falla sola no frena al resto; si MP pide bajar el ritmo, se espera', async () => {
  await links(T, ctx.branchId, 6, 'falla');
  let primera = true;
  mp.findPaymentByExternalReference = async (ref) => { preguntas.push(ref); if (ref === preguntas[5]) throw new Error('una'); return null; };
  assert.equal((await vuelta(10)).unreachable, false);
  mp.findPaymentByExternalReference = async () => {
    if (primera) { primera = false; throw Object.assign(new Error('429'), { details: { httpStatus: 429 } }); }
    return null;
  };
  assert.equal((await vuelta(10)).unreachable, true);
  assert.equal(await vuelta(10), null);
});
