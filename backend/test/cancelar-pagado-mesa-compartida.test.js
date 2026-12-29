// KNOWN_ISSUES 5.63: cancelar un pedido ya pagado (o achicarlo) no puede usar
// esa plata para lo que debe otra persona de la misma mesa. Queda entera para
// devolver en Conciliación y el otro sigue debiendo lo suyo.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const orderSvc = require('../src/modules/orders/orders.service');
const pay = require('../src/modules/payments/payments.service');
const recon = require('../src/modules/payments/reconciliation.service');

const T = 998974;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null, canAmendPaid: true, canCancelAfterPrep: true, req: {} };
let b; let n = 0;
const pid = () => `01CP${String(++n).padStart(22, '0')}`;

before(async () => {
  await db.query('DELETE FROM reconciliation_resolutions WHERE tenant_id = ?', [T]);
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Ana y Beto', 'ana-y-beto-test']);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  [{ insertId: b }] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  await openCash(T, b);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
after(async () => {
  await db.query('DELETE FROM reconciliation_resolutions WHERE tenant_id = ?', [T]);
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function mesa() {
  const code = `C${++n}`;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, b, code]);
  const [s] = await db.query("INSERT INTO table_sessions (public_id, tenant_id, branch_id, table_id, status) VALUES (?, ?, ?, ?, 'OPEN')", [pid(), T, b, t.insertId]);
  const persona = async (name) => (await db.query('INSERT INTO session_participants (public_id, tenant_id, session_id, display_name) VALUES (?, ?, ?, ?)', [pid(), T, s.insertId, name]))[0].insertId;
  return { id: s.insertId, label: `Mesa ${code}`, ana: await persona('Ana'), beto: await persona('Beto') };
}
async function pide(m, quien, qty) {
  const o = await orderSvc.createOrder(T, { branchId: b, sessionId: m.id, participantId: quien, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  const [[it]] = await db.query('SELECT id FROM order_items WHERE order_id = ?', [o.id]);
  return { id: o.id, item: it.id };
}
const cobra = (m, input) => pay.chargeSession(T, m.id, { provider: 'CASH', ...input }, { actorId: null, req: {} });
const paga = async (m, quien) => {
  const [[p]] = await db.query('SELECT public_id FROM session_participants WHERE id = ?', [quien]);
  return cobra(m, { mode: 'INDIVIDUAL', participantId: p.public_id });
};
const pagaTodo = (m) => cobra(m, { mode: 'GROUP' });
const cancela = (o, reason = 'se arrepintió') => orderSvc.cancelOrder(T, o.id, { reason }, staff);
const saldo = async (m) => {
  const [[s]] = await db.query('SELECT total_amount, paid_amount FROM table_sessions WHERE id = ?', [m.id]);
  return [Number(s.total_amount), Number(s.paid_amount)];
};
const casos = async (m) => (await recon.listCases(T, b)).cases.filter((c) => c.label === m.label);
const resumen = async (m) => (await casos(m)).map((c) => [c.type, c.amount]);
const cajaDe = async () => Number((await db.query('SELECT COALESCE(SUM(amount), 0) x FROM cash_movements WHERE tenant_id = ?', [T]))[0][0].x);

// Ana pide y paga $3.000; Beto debe $2.000.
async function anaYBeto() {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  const be = await pide(m, m.beto, 2);
  await paga(m, m.ana);
  assert.deepEqual(await saldo(m), [5000, 3000]);
  return { m, a, be };
}

test('cancelan lo de Ana: sus $3.000 quedan para devolver y Beto sigue debiendo $2.000', async () => {
  const { m, a, be } = await anaYBeto();
  const caja = await cajaDe();
  await cancela(a);
  assert.deepEqual(await saldo(m), [2000, 0]);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']], 'un solo caso, por todo lo de Ana');
  assert.equal(await cajaDe(), caja, 'la caja no cambia hasta que se devuelve');
  await paga(m, m.beto);
  assert.deepEqual(await saldo(m), [2000, 2000]);
  const [[o]] = await db.query('SELECT payment_status FROM orders WHERE id = ?', [be.id]);
  assert.equal(o.payment_status, 'PAID', 'lo de Beto cuenta como venta');
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('el caso dice de quién es la plata y por qué, y se devuelve una sola vez sin tocar lo de Beto', async () => {
  const { m, a } = await anaYBeto();
  await cancela(a, 'llegó frío');
  const [c] = await casos(m);
  assert.equal(c.fromOrder, true);
  assert.match(c.reason, /Ana/);
  assert.match(c.reason, /llegó frío/);
  assert.equal(c.canReturn, true);
  const [[box]] = await db.query("SELECT id FROM cash_sessions WHERE tenant_id = ? AND status = 'OPEN'", [T]);
  const caja = await cajaDe();
  const input = { branchId: b, type: c.type, id: c.id, amount: c.amount, method: 'CASH', cashSessionId: box.id };
  await recon.returnCase(T, input, {});
  assert.equal(await cajaDe(), caja - 3000);
  assert.deepEqual(await saldo(m), [2000, 0]);
  assert.deepEqual(await resumen(m), []);
  await assert.rejects(() => recon.returnCase(T, input, {}), (e) => e.code === 'CASE_CHANGED');
});

test('le bajan la cantidad o le sacan un producto a lo de Ana: se devuelve sólo esa parte', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  await paga(m, m.ana); // paga también lo agregado
  assert.deepEqual(await saldo(m), [6000, 4000]);
  await orderSvc.updateItem(T, a.id, a.item, { qty: 2 }, staff);
  assert.deepEqual(await saldo(m), [5000, 3000]);
  assert.deepEqual(await resumen(m), [['EXCESS', '1000.00']]);
  await orderSvc.removeItem(T, a.id, a.item, staff);
  assert.deepEqual(await saldo(m), [3000, 1000]);
  assert.deepEqual((await resumen(m)).sort(), [['EXCESS', '1000.00'], ['EXCESS', '2000.00']]);
});

test('pagaron toda la mesa y después Beto pidió más: cancelar lo de Ana no le paga lo nuevo', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await pide(m, m.beto, 1);
  await pagaTodo(m);
  await pide(m, m.beto, 2);
  await cancela(a);
  assert.deepEqual(await saldo(m), [3000, 1000]);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('si a lo de Ana le habían agregado algo sin pagar, se devuelve sólo lo que pagó', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  assert.deepEqual(await saldo(m), [6000, 3000]);
  await cancela(a);
  assert.deepEqual(await saldo(m), [2000, 0]);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('sacan justo lo agregado que nadie pagó: no hay nada para devolver', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  const [[extra]] = await db.query('SELECT MAX(id) id FROM order_items WHERE order_id = ?', [a.id]);
  await orderSvc.removeItem(T, a.id, extra.id, staff);
  assert.deepEqual(await saldo(m), [5000, 3000]);
  assert.deepEqual(await resumen(m), []);
});

test('plata puesta a cuenta de la mesa, sin pedido, se queda en la cuenta', async () => {
  const { m, a } = await anaYBeto();
  await db.query('UPDATE table_sessions SET paid_amount = paid_amount + 500 WHERE id = ?', [m.id]);
  await cancela(a);
  assert.deepEqual(await saldo(m), [2000, 500]);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('cancelan lo de Beto, que no pagó: no cambia nada de lo de Ana', async () => {
  const { m, be } = await anaYBeto();
  await cancela(be);
  assert.deepEqual(await saldo(m), [3000, 3000]);
  assert.deepEqual(await resumen(m), []);
});

test('si nadie más debe, sigue como siempre: la mesa figura cobrada de más, una sola vez', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await paga(m, m.ana);
  await cancela(a);
  assert.deepEqual(await saldo(m), [0, 3000]);
  assert.deepEqual(await resumen(m), [['OVERPAID', '3000.00']]);
});

test('la plata sale del pago de Ana, no del de otro', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await pide(m, m.beto, 4);
  await paga(m, m.ana);
  await paga(m, m.beto);
  await pide(m, m.beto, 1);
  await cancela(a);
  const [rows] = await db.query('SELECT p.participant_id, r.amount FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.session_id = ?', [m.id]);
  assert.deepEqual(rows.map((r) => [r.participant_id, r.amount]), [[m.ana, '3000.00']]);
});

// --- Lo que encontró la auditoría del arreglo ---
test('a lo pagado de Beto le agregaron algo: la plata de Ana tampoco paga eso', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  const be = await pide(m, m.beto, 3);
  await paga(m, m.ana);
  await paga(m, m.beto);
  await orderSvc.addItem(T, be.id, { productCode: 'cafe', qty: 1 }, staff);
  await cancela(a);
  assert.deepEqual(await saldo(m), [4000, 3000]);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('Mercado Pago ya se la había devuelto a Ana: igual no le paga a Beto, y el caso lo avisa', async () => {
  const { m, a } = await anaYBeto();
  await db.query("UPDATE payments SET provider = 'MERCADOPAGO', status = 'REFUNDED' WHERE session_id = ?", [m.id]);
  await cancela(a);
  assert.deepEqual(await saldo(m), [2000, 0]);
  const cs = await casos(m);
  assert.deepEqual(cs.map((c) => [c.type, c.amount, c.mpReturned]), [['EXCESS', '3000.00', true]]);
});

test('le cambian un producto a Ana: la diferencia figura a su nombre y la puede pagar', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.updateItem(T, a.id, a.item, { qty: 2 }, staff);
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  assert.deepEqual(await saldo(m), [5000, 2000]);
  await paga(m, m.beto);
  assert.deepEqual(await saldo(m), [5000, 4000]);
  await paga(m, m.ana);
  assert.deepEqual(await saldo(m), [5000, 5000]);
  assert.deepEqual(await resumen(m), [['EXCESS', '1000.00']]);
});

test('después de cancelar y devolverle, Ana pide otra cosa y se le cobra a ella', async () => {
  const { m, a } = await anaYBeto();
  await db.query('UPDATE table_sessions SET paid_amount = paid_amount + 500 WHERE id = ?', [m.id]);
  await cancela(a);
  await pide(m, m.ana, 1);
  await paga(m, m.ana);
  assert.deepEqual(await saldo(m), [3000, 1500]);
});

test('si la única que debe es la misma persona, se le descuenta de lo suyo, como siempre', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await paga(m, m.ana);
  await pide(m, m.ana, 1);
  await cancela(a);
  assert.deepEqual(await saldo(m), [1000, 3000]);
  assert.deepEqual(await resumen(m), [['OVERPAID', '2000.00']]);
});

test('sale del pago con que se cobró ese pedido, no de otro anterior de la misma persona', async () => {
  const m = await mesa();
  await pide(m, m.ana, 1);
  await paga(m, m.ana);
  await db.query('UPDATE payments SET created_at = NOW() - INTERVAL 10 MINUTE WHERE session_id = ?', [m.id]);
  const segundo = await pide(m, m.ana, 3);
  await paga(m, m.ana);
  await pide(m, m.beto, 2);
  await cancela(segundo);
  assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
});

test('si pagaron la mesa junta, el caso avisa que hay que confirmar a quién devolverle', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await pagaTodo(m);
  await pide(m, m.beto, 2);
  await cancela(a);
  const [c] = await casos(m);
  assert.match(c.reason, /confirmá a quién/);
  assert.match(c.reason, /se arrepintió/);
});

test('quitar un producto pagado queda en la auditoría y actualiza el número de Caja', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  await paga(m, m.ana);
  const antes = await recon.countCases(T, b);
  await orderSvc.removeItem(T, a.id, a.item, staff);
  assert.equal(await recon.countCases(T, b), antes + 1);
  const [[x]] = await db.query("SELECT CAST(after_json AS CHAR) j FROM audit_log WHERE tenant_id = ? AND entity_id = ? AND action = 'amend_remove' ORDER BY id DESC LIMIT 1", [T, String(a.id)]);
  assert.match(x.j, /"toReturn": ?"3000\.00"/);
});

test('«Usar para lo que falta» con lo de Ana: paga lo de Beto sólo cuando alguien lo decide', async () => {
  const { m, a } = await anaYBeto();
  await cancela(a);
  const [c] = await casos(m);
  assert.equal(c.useAmount, '2000.00');
  await recon.useCase(T, { branchId: b, type: 'EXCESS', id: c.id, amount: c.amount, use: c.useAmount }, {});
  assert.deepEqual(await saldo(m), [2000, 2000]);
  const [resto] = await casos(m);
  assert.deepEqual([resto.amount, resto.fromOrder], ['1000.00', true]);
});

// --- Segunda revisión: nunca se aparta plata de otra persona ---
const persona = async (m, name) => (await db.query('INSERT INTO session_participants (public_id, tenant_id, session_id, display_name) VALUES (?, ?, ?, ?)', [pid(), T, m.id, name]))[0].insertId;
const deQuien = async (m) => (await db.query("SELECT p.participant_id AS quien, r.amount FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.session_id = ? AND r.status = 'PENDING' ORDER BY r.id", [m.id]))[0].map((r) => [r.quien, r.amount]);

test('ya sobraba plata de Carla: al cancelar lo de Ana se aparta sólo lo de Ana', async () => {
  const m = await mesa();
  const carla = await persona(m, 'Carla');
  const a = await pide(m, m.ana, 3);
  const c = await pide(m, carla, 1);
  await paga(m, m.ana);
  await paga(m, carla);
  await cancela(c);
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  await pide(m, m.beto, 2);
  await cancela(a);
  assert.deepEqual(await deQuien(m), [[m.ana, '3000.00']]);
  assert.deepEqual((await resumen(m)).sort(), [['CANCELLED', '1000.00'], ['EXCESS', '3000.00']], 'los $1.000 de Carla figuran una sola vez');
});

test('a Ana ya le devolvieron: cancelar después no ofrece otros $3.000 del pago de Carla', async () => {
  const m = await mesa();
  const carla = await persona(m, 'Carla');
  const a = await pide(m, m.ana, 3);
  await pide(m, carla, 4);
  await pide(m, m.beto, 2);
  await paga(m, m.ana);
  await paga(m, carla);
  const [[p]] = await db.query('SELECT id FROM payments WHERE session_id = ? AND participant_id = ?', [m.id, m.ana]);
  await require('../src/modules/tables/tables.service').forceCloseSession(T, m.id, 'prueba', {});
  await pay.refundPayment(T, p.id, { reason: 'se fue' }, { actorId: null, req: {} });
  await cancela(a);
  assert.deepEqual(await deQuien(m), []);
});

// Los pagos y pedidos de antes quedan 10 minutos atrás (las fechas van al segundo).
const pasaElTiempo = async (m) => {
  await db.query('UPDATE payments SET created_at = created_at - INTERVAL 10 MINUTE WHERE session_id = ?', [m.id]);
  await db.query('UPDATE orders SET ordered_at = ordered_at - INTERVAL 10 MINUTE WHERE session_id = ?', [m.id]);
};

test('a Carla la cobraron con «toda la mesa»: su plata tampoco se aparta como de Ana', async () => {
  const m = await mesa();
  const carla = await persona(m, 'Carla');
  const c = await pide(m, carla, 1);
  await pagaTodo(m);
  await pasaElTiempo(m);
  const a = await pide(m, m.ana, 3);
  await paga(m, m.beto).catch(() => {}); // Beto no debe nada: no cambia
  await paga(m, m.ana);
  await cancela(c);
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  await pide(m, m.beto, 2);
  await cancela(a);
  assert.deepEqual((await resumen(m)).sort(), [['CANCELLED', '1000.00'], ['EXCESS', '3000.00']]);
});

test('a Ana ya le devolvieron y a Carla la cobraron con «toda la mesa»: no se ofrecen otros $3.000', async () => {
  const m = await mesa();
  const carla = await persona(m, 'Carla');
  await pide(m, carla, 4);
  await pagaTodo(m);
  await pasaElTiempo(m);
  const a = await pide(m, m.ana, 3);
  await paga(m, m.ana);
  await pide(m, m.beto, 2);
  const [[p]] = await db.query('SELECT id FROM payments WHERE session_id = ? AND participant_id = ?', [m.id, m.ana]);
  await require('../src/modules/tables/tables.service').forceCloseSession(T, m.id, 'prueba', {});
  await pay.refundPayment(T, p.id, { reason: 'se fue' }, { actorId: null, req: {} });
  await cancela(a);
  assert.deepEqual(await deQuien(m), []);
});

test('lo de Ana se pagó en partes y después ella pagó otra cosa: igual se aparta entero', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await pay.splitEqual(T, m.id, 3, { actorId: null, req: {} });
  await pasaElTiempo(m);
  await pide(m, m.ana, 1);
  await paga(m, m.ana);
  await pide(m, m.beto, 2);
  await cancela(a);
  assert.deepEqual(await saldo(m), [3000, 1000]);
  assert.equal((await deQuien(m)).reduce((s, r) => s + Number(r[1]), 0), 3000);
});

for (const [como, cobrar] of [['toda la mesa', pagaTodo], ['partes iguales', (m) => pay.splitEqual(T, m.id, 2, { actorId: null, req: {} })]]) {
  for (const otro of [3, 1]) {
    test(`Ana pagó lo suyo y su segundo pedido ($${otro}.000) se cobró con ${como}: al cancelar el primero se apartan sus $3.000`, async () => {
      const m = await mesa();
      const a = await pide(m, m.ana, 3);
      await paga(m, m.ana);
      await pasaElTiempo(m);
      await pide(m, m.beto, 1);
      await pide(m, m.ana, otro);
      await cobrar(m);
      await pasaElTiempo(m);
      await pide(m, m.beto, 3);
      await cancela(a);
      assert.deepEqual(await saldo(m), [4 * 1000 + otro * 1000, 1000 + otro * 1000]);
      assert.deepEqual(await deQuien(m), [[m.ana, '3000.00']]);
      assert.deepEqual(await resumen(m), [['EXCESS', '3000.00']]);
    });
  }
}

test('de lo de Carla se usó una parte en la mesa: nunca se aparta más que esa parte', async () => {
  const m = await mesa();
  const carla = await persona(m, 'Carla');
  const a = await pide(m, m.ana, 3);
  await pide(m, carla, 4);
  await pide(m, m.beto, 2);
  await paga(m, m.ana);
  await paga(m, carla);
  const [[pa]] = await db.query('SELECT id FROM payments WHERE session_id = ? AND participant_id = ?', [m.id, m.ana]);
  const [[pc]] = await db.query('SELECT id FROM payments WHERE session_id = ? AND participant_id = ?', [m.id, carla]);
  await db.query("INSERT INTO refunds (tenant_id, payment_id, amount, status) VALUES (?, ?, 1000, 'APPLIED')", [T, pc.id]);
  await require('../src/modules/tables/tables.service').forceCloseSession(T, m.id, 'prueba', {});
  await pay.refundPayment(T, pa.id, { reason: 'se fue' }, { actorId: null, req: {} });
  await cancela(a);
  assert.ok((await deQuien(m)).reduce((s, r) => s + Number(r[1]), 0) <= 1000);
});

test('lo que otro puso en partes no se aparta si Ana pagó lo suyo', async () => {
  const { m, a } = await anaYBeto();
  await orderSvc.addItem(T, a.id, { productCode: 'cafe', qty: 1 }, staff);
  const suelto = await require('../src/modules/payments/payments.repository').createPayment(T, { branchId: b, sessionId: m.id, kind: 'SESSION_SPLIT', provider: 'CASH', amount: '500.00' });
  await db.query("UPDATE payments SET status = 'APPROVED' WHERE id = ?", [suelto.id]);
  await db.query('UPDATE table_sessions SET paid_amount = paid_amount + 500 WHERE id = ?', [m.id]);
  await cancela(a);
  assert.deepEqual(await deQuien(m), [[m.ana, '3000.00']]);
  assert.deepEqual(await saldo(m), [2000, 500]);
});

test('dividieron la cuenta en partes: lo de Ana se aparta de esas partes y avisa que hay que confirmar', async () => {
  const m = await mesa();
  const a = await pide(m, m.ana, 3);
  await pide(m, m.beto, 1);
  await pay.splitEqual(T, m.id, 2, { actorId: null, req: {} });
  await pide(m, m.beto, 2);
  await cancela(a);
  assert.deepEqual(await saldo(m), [3000, 1000]);
  const cs = await casos(m);
  assert.equal(cs.reduce((s, c) => s + Number(c.amount), 0), 3000);
  for (const c of cs) assert.match(c.reason, /confirmá a quién/);
});

test('mesa cargada por el personal, sin personas: es una sola cuenta y se descuenta como siempre', async () => {
  const m = await mesa();
  const a = await pide(m, null, 3);
  await pagaTodo(m);
  await pide(m, null, 1);
  await cancela(a);
  assert.deepEqual(await saldo(m), [1000, 3000]);
  assert.deepEqual(await resumen(m), [['OVERPAID', '2000.00']]);
});

test('devolución parcial a Ana: lo que le devolvieron vuelve a figurar a su nombre', async () => {
  const { m } = await anaYBeto();
  const [[p]] = await db.query('SELECT id FROM payments WHERE session_id = ?', [m.id]);
  await pay.refundPayment(T, p.id, { amount: '1000.00', reason: 'descuento' }, { actorId: null, req: {} });
  await paga(m, m.ana);
  assert.deepEqual(await saldo(m), [5000, 3000]);
});

test('a la vez: cancelan dos veces lo de Ana mientras Beto paga; toda la plata queda explicada', async () => {
  for (let i = 0; i < 6; i++) {
    const { m, a } = await anaYBeto();
    const r = await Promise.allSettled([cancela(a), paga(m, m.beto), cancela(a)]);
    for (const x of r) assert.ok(x.status === 'fulfilled' || x.reason.status === 409, x.reason?.message);
    const [total, pagado] = await saldo(m);
    const [[d]] = await db.query("SELECT COALESCE(SUM(r.amount), 0) x FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.session_id = ? AND r.status = 'PENDING'", [m.id]);
    const [[e]] = await db.query("SELECT COALESCE(SUM(amount), 0) x FROM payments WHERE session_id = ? AND status = 'APPROVED'", [m.id]);
    assert.equal(total, 2000);
    assert.equal(pagado + Number(d.x), Number(e.x), 'lo que entró está en la cuenta o para devolver');
    assert.deepEqual((await resumen(m)).map((c) => c[1]), ['3000.00'], 'a Ana le corresponden $3.000, haya llegado antes quien haya llegado');
  }
});

test('cobran lo de Ana justo cuando lo cancelan sin motivo: nunca queda pagado y cancelado sin rastro', async () => {
  for (let i = 0; i < 6; i++) {
    const m = await mesa();
    const a = await pide(m, m.ana, 3);
    await pide(m, m.beto, 2);
    const r = await Promise.allSettled([orderSvc.cancelOrder(T, a.id, {}, staff), paga(m, m.ana)]);
    for (const x of r) assert.ok(x.status === 'fulfilled' || [409, 422].includes(x.reason.status), x.reason?.message);
    const [total, pagado] = await saldo(m);
    const [[o]] = await db.query('SELECT status, payment_status FROM orders WHERE id = ?', [a.id]);
    if (o.status === 'CANCELLED') assert.deepEqual([total, pagado], [2000, 0]);
    else assert.deepEqual([total, pagado, o.payment_status], [5000, 3000, 'PAID']);
  }
});
