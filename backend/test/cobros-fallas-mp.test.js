// Fallas de cobro corregidas el 2026-12-22 (KNOWN_ISSUES 5.36 a/b, 5.37, 5.38):
//  1. un pago de MP rechazado (o cancelado) que después se aprueba se acredita;
//  2. «Pagar mi parte» nunca cobra más de lo que falta ni lo ya pagado por
//     otro (mesa entera / partes iguales);
//  3. no se abren dos cobros de MP por lo mismo: antes se verifica el anterior;
//     un segundo pago en el mismo link queda registrado para devolver.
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

const T = 998395;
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
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cobros MP', 'cobros-mp-test']);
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

// ---------------------------------------------------------------- falla 1
test('rechazado y después aprobado en el mismo link: se acredita', async () => {
  const s = await mesa(); const o = await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'cf-1a', 'rejected');
  assert.equal((await pago(p.id)).status, 'REJECTED');
  const r = await aviso(p.id, 'cf-1b', 'approved');
  assert.equal(r.mapped, 'APPROVED');
  assert.equal((await pago(p.id)).status, 'APPROVED');
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.equal((await db.query('SELECT payment_status x FROM orders WHERE id = ?', [o]))[0][0].x, 'PAID');
  await aviso(p.id, 'cf-1b', 'approved'); // repetido
  assert.equal((await saldo(s)).paid_amount, '1000.00', 'el aviso repetido no suma de nuevo');
});

test('cancelado y después aprobado: también se acredita', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await db.query("UPDATE payments SET status = 'CANCELLED' WHERE id = ?", [p.id]);
  await aviso(p.id, 'cf-2', 'approved');
  assert.equal((await saldo(s)).status, 'PAID');
});

test('aprobado tardío cuando la mesa ya se pagó en efectivo: no suma dos veces, queda para devolver', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'cf-3a', 'rejected');
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  await aviso(p.id, 'cf-3b', 'approved');
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.deepEqual((await devoluciones(p.id)).map((x) => [x.amount, x.status]), [['1000.00', 'PENDING']]);
});

test('aprobado tardío con la mesa más grande que el link: no marca pagado lo que no cubre', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'cf-4a', 'rejected');
  const nuevo = await pide(s, s.gente[0]);
  await aviso(p.id, 'cf-4b', 'approved');
  const x = await saldo(s);
  assert.equal(x.paid_amount, '1000.00'); assert.equal(x.status, 'PARTIALLY_PAID');
  assert.notEqual((await db.query('SELECT payment_status x FROM orders WHERE id = ?', [nuevo]))[0][0].x, 'PAID');
});

test('«Verificar pago» también encuentra uno rechazado o vencido que se aprobó sin que llegara el aviso', async () => {
  for (const st of ['REJECTED', 'EXPIRED', 'CANCELLED']) {
    const s = await mesa(); await pide(s, s.gente[0]);
    const p = await conMp(s);
    await db.query('UPDATE payments SET status = ? WHERE id = ?', [st, p.id]);
    const ref = (await pago(p.id)).external_reference;
    inMp.set(ref, { id: `cf-v-${st}`, status: 'approved', statusDetail: 'accredited', externalReference: ref });
    await paySvc.checkPendingMpPayment(T, p.id, staff);
    assert.equal((await pago(p.id)).status, 'APPROVED', st);
    assert.equal((await saldo(s)).status, 'PAID', st);
  }
});

test('la búsqueda en MP: un rechazo más nuevo no tapa un aprobado, ni uno en proceso', async () => {
  const con = (results) => orig.findPaymentByExternalReference('ref', { fetchImpl: async () => ({ ok: true, json: async () => ({ results }) }) });
  const r = (id, status) => ({ id, status, transaction_amount: 10 });
  assert.equal((await con([r(3, 'rejected'), r(2, 'approved'), r(1, 'rejected')])).id, '2');
  assert.equal((await con([r(3, 'rejected'), r(2, 'in_process')])).id, '2');
  assert.equal((await con([r(3, 'rejected'), r(2, 'cancelled')])).id, '3');
  assert.deepEqual((await con([r(3, 'approved'), r(2, 'approved')])).otherApproved.map((x) => x.id), ['2']);
  assert.equal(await con([]), null);
});

// ---------------------------------------------------------------- falla 2
for (const modo of ['mesa entera', 'partes iguales']) {
  test(`«mi parte» después de pagar ${modo}: sólo lo nuevo, y a quien no debe nada no se le cobra`, async () => {
    const s = await mesa(2); const [ana, vicente] = s.gente;
    await pide(s, ana); await pide(s, vicente);
    if (modo === 'mesa entera') await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
    else await paySvc.splitEqual(T, s.id, 2, staff, ctx.cash);
    await pide(s, vicente);
    assert.equal(await parte(s, vicente), 1000);
    assert.equal(await parte(s, ana), 0);
    await assert.rejects(() => cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: ana.public_id }), (e) => e.code === 'ALREADY_PAID');
    const p = await cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: vicente.public_id });
    assert.equal(p.amount, '1000.00');
    assert.equal((await saldo(s)).paid_amount, '3000.00');
    assert.equal((await devoluciones(p.id)).length, 0, 'nada cobrado de más');
  });
}

test('«mi parte» con un pago suelto a cuenta: nunca más que lo que falta en la mesa', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  await pide(s, ana); await pide(s, vicente, 3); // mesa 4000
  await cobrar(s, { mode: 'SPLIT', amount: '3000.00', provider: 'CASH' });
  assert.equal(await parte(s, vicente), 1000);
  const p = await cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: vicente.public_id });
  assert.equal(p.amount, '1000.00');
  assert.equal((await devoluciones(p.id)).length, 0);
});

test('sin pagos previos «mi parte» sigue igual, y cada uno paga lo suyo', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  await pide(s, ana); await pide(s, vicente, 2);
  assert.equal(await parte(s, ana), 1000); assert.equal(await parte(s, vicente), 2000);
  await cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: vicente.public_id });
  assert.equal(await parte(s, ana), 1000); assert.equal(await parte(s, vicente), 0);
});

// ---------------------------------------------------------------- falla 3
test('volver y tocar «Pagar» otra vez: se usa el mismo link, no se abre otro cobro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  const b = await conMp(s);
  assert.equal(b.id, a.id); assert.equal(b.checkoutUrl, a.checkoutUrl);
  assert.equal(created.length, 1);
});

test('ya pagó pero el aviso de MP no llegó: al tocar «Pagar» de nuevo se registra y no se cobra otra vez', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  const ref = (await pago(a.id)).external_reference;
  inMp.set(ref, { id: 'cf-5', status: 'approved', statusDetail: 'accredited', externalReference: ref });
  await assert.rejects(() => conMp(s), (e) => e.code === 'ALREADY_PAID');
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal(created.length, 1);
  assert.deepEqual(expired, [a.provider_ref], 'el link pagado se vence para que no se pague de nuevo');
});

test('el pago anterior está en proceso, o MP no responde: no se abre otro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  const ref = (await pago(a.id)).external_reference;
  inMp.set(ref, { id: 'cf-6', status: 'in_process', externalReference: ref });
  await assert.rejects(() => conMp(s), (e) => e.code === 'PAYMENT_IN_PROGRESS');
  mp.findPaymentByExternalReference = async () => { throw new Error('caído'); };
  await assert.rejects(() => conMp(s), (e) => e.code === 'PAYMENT_UNVERIFIED');
  assert.equal(created.length, 1);
});

test('cambió el monto o se elige otra opción: vence el link anterior y se abre uno nuevo', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  await pide(s, s.gente[0]);
  const b = await conMp(s);
  assert.notEqual(b.id, a.id); assert.equal(b.amount, '2000.00');
  assert.equal((await pago(a.id)).status, 'EXPIRED');
  assert.deepEqual(expired, [a.provider_ref]);
  await conMp(s, 'INDIVIDUAL', s.gente[0]);
  assert.equal((await pago(b.id)).status, 'EXPIRED');
});

test('dos personas pagan cada una su parte a la vez: no se molestan', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  await pide(s, ana); await pide(s, vicente);
  const a = await conMp(s, 'INDIVIDUAL', ana);
  const b = await conMp(s, 'INDIVIDUAL', vicente);
  assert.equal((await pago(a.id)).status, 'PENDING'); assert.equal((await pago(b.id)).status, 'PENDING');
  assert.equal(expired.length, 0);
});

test('dos toques a la vez: queda un solo cobro abierto', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const r = await Promise.allSettled([conMp(s), conMp(s)]);
  assert.ok(r.some((x) => x.status === 'fulfilled'));
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.code, 'PAYMENT_IN_PROGRESS');
  const [[{ c }]] = await db.query("SELECT COUNT(*) c FROM payments WHERE session_id = ? AND status IN ('CREATED','PENDING')", [s.id]);
  assert.equal(c, 1);
});

test('el mismo link pagado 3 veces: se acredita una y las otras dos quedan para devolver', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  await aviso(p.id, 'cf-7a', 'approved', 1000);
  await aviso(p.id, 'cf-7b', 'approved', 1000);
  await aviso(p.id, 'cf-7c', 'approved', 1000);
  const ref = (await pago(p.id)).external_reference;
  await db.query('DELETE FROM mp_webhook_events WHERE resource_id = ?', ['cf-7b']);
  await aviso(p.id, 'cf-7b', 'approved', 1000); // reprocesado
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.deepEqual((await devoluciones(p.id)).map((x) => [x.amount, x.status]), [['1000.00', 'PENDING'], ['1000.00', 'PENDING']]);
  // Se devuelve uno de los repetidos desde el panel de MP: el pago bueno no cambia.
  await aviso(p.id, 'cf-7b', 'refunded', 1000);
  const q = await pago(p.id);
  assert.equal(q.status, 'APPROVED'); assert.equal(q.provider_ref, 'cf-7a'); assert.equal(q.external_reference, ref);
});

test('dos aprobados descubiertos al verificar: uno se acredita y el otro queda para devolver', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const p = await conMp(s);
  const ref = (await pago(p.id)).external_reference;
  inMp.set(ref, { id: 'cf-8a', status: 'approved', externalReference: ref, amount: 1000,
    otherApproved: [{ id: 'cf-8b', status: 'approved', externalReference: ref, amount: 1000 }] });
  await paySvc.checkPendingMpPayment(T, p.id, staff);
  assert.equal((await saldo(s)).paid_amount, '1000.00');
  assert.equal((await devoluciones(p.id)).length, 1);
});

test('si MP no deja vencer el link, el cobro sigue andando', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  await conMp(s);
  await pide(s, s.gente[0]);
  mp.expireCheckout = async () => { throw new Error('no se pudo'); };
  const b = await conMp(s);
  assert.ok(b.checkoutUrl);
  await aviso(b.id, 'cf-9', 'approved');
  assert.equal((await saldo(s)).status, 'PAID');
});

test('cobrar en efectivo con un link de MP abierto sigue permitido', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  await conMp(s);
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  assert.equal((await saldo(s)).status, 'PAID');
});

// ---------------------------------------------------------------- huecos que marcó la auditoría
const refDe = async (p) => (await pago(p.id)).external_reference;
const marca = async (id) => (await db.query('SELECT payment_status x FROM orders WHERE id = ?', [id]))[0][0].x;
const enMp = async (p, id, status, extra = {}) => { const ref = await refDe(p); inMp.set(ref, { id, status, statusDetail: status, externalReference: ref, ...extra }); };

test('link rechazado: se vence al abrir otro y se vuelve a mirar antes de cobrar de nuevo', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  await enMp(a, 'cf-10a', 'rejected');
  const b = await conMp(s);
  assert.notEqual(b.id, a.id);
  assert.ok(expired.includes(a.provider_ref), 'el link rechazado queda vencido');
  await enMp(a, 'cf-10b', 'approved'); // igual llegó a pagar en el viejo y no hubo aviso
  await assert.rejects(() => conMp(s), (e) => e.code === 'ALREADY_PAID');
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal(created.length, 2, 'no se abrió un tercero');
});

test('rechazado por aviso de MP: el link se conserva para vencerlo cuando se abra otro', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  await aviso(a.id, 'cf-11', 'rejected');
  assert.equal(expired.length, 0, 'todavía puede probar con otra tarjeta en el mismo link');
  await conMp(s);
  assert.deepEqual(expired, [a.provider_ref]);
});

test('vencido o rechazado con otro intento en proceso: no se abre otro cobro', async () => {
  for (const st of ['REJECTED', 'EXPIRED']) {
    const s = await mesa(); await pide(s, s.gente[0]);
    const a = await conMp(s);
    await db.query('UPDATE payments SET status = ? WHERE id = ?', [st, a.id]);
    await enMp(a, `cf-12-${st}`, 'in_process');
    await assert.rejects(() => conMp(s), (e) => e.code === 'PAYMENT_IN_PROGRESS', st);
  }
});

test('un pago en proceso no traba la mesa para siempre; uno devuelto no traba nunca', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  const a = await conMp(s);
  await enMp(a, 'cf-13', 'in_process', { createdAt: new Date(Date.now() - 60 * 60000).toISOString() });
  const b = await conMp(s);
  assert.notEqual(b.id, a.id);
  await enMp(a, 'cf-13', 'approved'); // al final entró: se acredita y no se cobra de nuevo
  await assert.rejects(() => conMp(s), (e) => e.code === 'ALREADY_PAID');

  const s2 = await mesa(); await pide(s2, s2.gente[0]);
  const c = await conMp(s2);
  await enMp(c, 'cf-14', 'refunded');
  assert.ok((await conMp(s2)).checkoutUrl);
});

test('«mi parte» rescatada y después el resto en efectivo: todos los pedidos quedan pagados', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  const oa = await pide(s, ana); const ov = await pide(s, vicente);
  const p = await conMp(s, 'INDIVIDUAL', ana);
  await aviso(p.id, 'cf-15a', 'rejected'); await aviso(p.id, 'cf-15b', 'approved');
  assert.equal(await parte(s, ana), 0); assert.equal(await parte(s, vicente), 1000);
  await cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: vicente.public_id });
  assert.equal((await saldo(s)).status, 'PAID');
  assert.deepEqual([await marca(oa), await marca(ov)], ['PAID', 'PAID']);
});

test('pago suelto y después «mi parte» que salda la mesa: no queda ningún pedido sin pagar', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  const oa = await pide(s, ana); await pide(s, vicente);
  await cobrar(s, { mode: 'SPLIT', amount: '1000.00', provider: 'CASH' });
  await cobrar(s, { mode: 'INDIVIDUAL', provider: 'CASH', participantId: vicente.public_id });
  assert.equal((await saldo(s)).status, 'PAID');
  assert.equal(await marca(oa), 'PAID');
});

for (const st of ['PENDING', 'EXPIRED', 'REJECTED']) {
  test(`pagan toda la mesa por MP mientras alguien pide (${st}): lo nuevo lo debe quien lo pidió`, async () => {
    const s = await mesa(2); const [ana, vicente] = s.gente;
    const oa = await pide(s, ana); const ov = await pide(s, vicente);
    const p = await conMp(s);
    const nuevo = await pide(s, vicente);
    await db.query('UPDATE payments SET status = ? WHERE id = ?', [st, p.id]);
    await aviso(p.id, `cf-16-${st}`, 'approved');
    assert.deepEqual([await marca(oa), await marca(ov)], ['PAID', 'PAID']);
    assert.notEqual(await marca(nuevo), 'PAID');
    assert.equal(await parte(s, ana), 0); assert.equal(await parte(s, vicente), 1000);
  });
}

test('agregan algo a un pedido ya pagado: al que pidió otra cosa se le cobra sólo lo suyo', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  const oa = await pide(s, ana); await pide(s, vicente);
  await cobrar(s, { mode: 'GROUP', provider: 'CASH' });
  await pide(s, vicente);
  await db.query('UPDATE orders SET total = total + 500 WHERE id = ?', [oa]);
  await db.query('UPDATE table_sessions SET total_amount = total_amount + 500 WHERE id = ?', [s.id]);
  assert.equal(await parte(s, vicente), 1000);
});

test('el link tardó y otro toque ya canceló ese cobro: no revive', async () => {
  const s = await mesa(); await pide(s, s.gente[0]);
  mp.createCheckout = async () => {
    await db.query("UPDATE payments SET status = 'CANCELLED' WHERE session_id = ?", [s.id]);
    return { providerRef: 'pref-lento', initPoint: 'https://mp.test/lento' };
  };
  await assert.rejects(() => conMp(s), (e) => e.code === 'PAYMENT_IN_PROGRESS');
  assert.deepEqual(expired, ['pref-lento']);
  const [[x]] = await db.query('SELECT status FROM payments WHERE session_id = ?', [s.id]);
  assert.equal(x.status, 'CANCELLED');
});

// ---------------------------------------------------------------- dos avisos a la vez (5.42)
test('dos personas pagan por MP en el mismo instante: se suman los dos pagos', async () => {
  const s = await mesa(2); const [ana, vicente] = s.gente;
  await pide(s, ana); await pide(s, vicente);
  const a = await conMp(s, 'INDIVIDUAL', ana); const b = await conMp(s, 'INDIVIDUAL', vicente);
  const refs = { 'cf-20a': await refDe(a), 'cf-20b': await refDe(b) };
  WEBHOOK_IDS.push('cf-20a', 'cf-20b');
  mp.fetchPaymentStatus = async (id) => ({ id, status: 'approved', statusDetail: 'accredited', externalReference: refs[id], amount: 1000 });
  // Otra conexión retiene la mesa: los dos avisos arrancan y quedan esperándola.
  const conn = await db.getConnection();
  let avisos;
  try {
    await conn.beginTransaction();
    await conn.query('SELECT id FROM table_sessions WHERE id = ? FOR UPDATE', [s.id]);
    avisos = Object.keys(refs).map((dataId) => paySvc.processMpWebhookNotification({ dataId, topic: 'payment', signatureOk: true }));
    await new Promise((r) => { setTimeout(r, 500); });
    await conn.commit();
  } finally { conn.release(); }
  await Promise.all(avisos);
  const x = await saldo(s);
  assert.equal(x.paid_amount, '2000.00'); assert.equal(x.status, 'PAID');
});
