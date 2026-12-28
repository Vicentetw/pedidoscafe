// Paso 3 del plan del 2026-12-26 (KNOWN_ISSUES 5.31 #1): nadie puede llenar la
// base con el QR de una mesa, y el límite por minuto es por persona y no por el
// Wi-Fi del local (que comparten todos los clientes y el personal).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');

const T = 998943;
const guest = { kind: 'guest' };
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Topes', 'topes-test']);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});
after(async () => {
  await resetTenant(T);
  await db.end().catch(() => {});
});

async function mesa(personas = 1) {
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 10)', [T, ctx.branchId, `K${++n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const gente = [];
  for (let i = 0; i < personas; i++) {
    const j = await tablesSvc.startSession(qr, { displayName: `P${i}` }, {});
    const [[p]] = await db.query('SELECT id, session_id FROM session_participants WHERE public_id = ?', [j.participant.id]);
    gente.push({ id: p.id, sessionId: p.session_id, token: j.token });
  }
  return gente;
}
const nuevo = (p) => orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: p.sessionId, participantId: p.id, channel: 'TABLE' }, guest);
const agrega = (o, actor = guest, qty = 1) => orderSvc.addItem(T, o.id, { productCode: 'cafe', qty }, actor);
const items = async (p) => Number((await db.query(
  'SELECT COUNT(*) n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.participant_id = ?', [p.id]))[0][0].n);
const pedidos = async (p) => Number((await db.query('SELECT COUNT(*) n FROM orders WHERE participant_id = ?', [p.id]))[0][0].n);
const lleno = (e) => e.code === 'TOO_MANY_ITEMS' && e.status === 409;

test('30 productos sin mandar por persona: el 31 no entra; sacar uno o mandarlos deja seguir', async () => {
  const [ana, beto] = await mesa(2);
  const o = await nuevo(ana);
  for (let i = 0; i < 30; i++) await agrega(o);
  await assert.rejects(agrega(o), lleno);
  // Tampoco repartiéndolos en otro pedido suyo.
  await assert.rejects(agrega(await nuevo(ana)), lleno);
  assert.equal(await items(ana), 30);
  // El tope de Ana no molesta a Beto.
  await agrega(await nuevo(beto));
  // Sacar uno deja agregar otro.
  const [[it]] = await db.query('SELECT id FROM order_items WHERE order_id = ? LIMIT 1', [o.id]);
  await orderSvc.removeItem(T, o.id, it.id, guest);
  await agrega(o);
  await orderSvc.submitOrder(T, o.id, guest);
  await agrega(await nuevo(ana));
  assert.equal(await items(ana), 31);
});

test('muchos toques a la vez en el mismo pedido no pasan el tope', async () => {
  const [ana] = await mesa();
  const o = await nuevo(ana);
  for (let i = 0; i < 25; i++) await agrega(o);
  const r = await Promise.allSettled(Array.from({ length: 12 }, () => agrega(o)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 5);
  assert.ok(r.filter((x) => x.status === 'rejected').every((x) => lleno(x.reason)));
  assert.equal(await items(ana), 30);
});

test('el mozo puede seguir cargando en ese pedido', async () => {
  const [ana] = await mesa();
  const o = await nuevo(ana);
  for (let i = 0; i < 30; i++) await agrega(o);
  await agrega(o, { kind: 'staff', actorId: null });
  assert.equal(await items(ana), 31);
});

test('crear y cancelar pedidos sin fin tiene tope, también todos a la vez; los mandados no cuentan', async () => {
  const [ana, beto] = await mesa(2);
  const o = await nuevo(ana);
  await agrega(o);
  await orderSvc.submitOrder(T, o.id, guest); // mandado: no cuenta
  for (let i = 0; i < 10; i++) await orderSvc.cancelOrder(T, (await nuevo(ana)).id, {}, guest);
  const r = await Promise.allSettled(Array.from({ length: 30 }, () => nuevo(ana)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 20);
  assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason.code === 'TOO_MANY_ORDERS'));
  assert.equal(await pedidos(ana), 31);
  await nuevo(beto);
});

test('límite por persona: quien se pasa no frena a los demás del mismo Wi-Fi', async () => {
  const srv = await startTestServer();
  try {
    const [ana, beto] = await mesa(2);
    const pide = (token, extra = {}) => fetch(`${srv.baseUrl}/api/session`, { headers: { ...(token && { Authorization: `Bearer ${token}` }), ...extra } });
    const codes = [];
    for (let i = 0; i < 31; i++) codes.push(...(await Promise.all(Array.from({ length: 10 }, async () => {
      const r = await pide(ana.token); await r.arrayBuffer(); return r.status;
    }))));
    assert.equal(codes.filter((c) => c === 200).length, 300);
    assert.equal(codes.filter((c) => c === 429).length, 10);
    const otro = await pide(beto.token);
    assert.equal(otro.status, 200, 'Beto está en el mismo Wi-Fi');
    // Un token inventado no estrena un cupo propio: cae en el de la conexión.
    const a = await pide('inventado-1'); const b = await pide('inventado-2');
    assert.equal(Number(b.headers.get('ratelimit-remaining')), Number(a.headers.get('ratelimit-remaining')) - 1);
    // El navegador tiene que poder leer el «probá en un momento».
    const origin = config.corsOrigins[0];
    const frenado = await pide(ana.token, { Origin: origin });
    assert.equal(frenado.status, 429);
    assert.equal(frenado.headers.get('access-control-allow-origin'), origin);
    assert.equal((await frenado.json()).code, 'RATE_LIMITED');
  } finally { await srv.close(); }
});

test('las consultas previas del navegador no gastan el cupo', async () => {
  const srv = await startTestServer();
  try {
    const url = `${srv.baseUrl}/api/public/qr/no-existe/resolve`;
    const resto = async () => { const r = await fetch(url); await r.arrayBuffer(); return Number(r.headers.get('ratelimit-remaining')); };
    const antes = await resto();
    for (let i = 0; i < 20; i++) {
      await fetch(url, { method: 'OPTIONS', headers: { Origin: config.corsOrigins[0], 'Access-Control-Request-Method': 'GET' } });
    }
    assert.equal(await resto(), antes - 1);
  } finally { await srv.close(); }
});

test('techo por conexión: muchas personas juntas no pasan de 1500 por minuto', async () => {
  const srv = await startTestServer();
  try {
    const gente = await mesa(6);
    let ok = 0; let frenados = 0;
    for (let i = 0; i < 52; i++) {
      await Promise.all(gente.flatMap((p) => Array.from({ length: 5 }, async () => {
        const r = await fetch(`${srv.baseUrl}/api/session/no-existe`, { headers: { Authorization: `Bearer ${p.token}` } });
        await r.arrayBuffer();
        if (r.status === 429) frenados += 1; else ok += 1;
      })));
    }
    assert.equal(ok, 1500);
    assert.equal(frenados, 60);
  } finally { await srv.close(); }
});

test('/health/db también tiene límite y /health sigue libre', async () => {
  const srv = await startTestServer();
  try {
    const codes = [];
    for (let i = 0; i < 35; i++) codes.push((await fetch(`${srv.baseUrl}/health/db`)).status);
    assert.equal(codes.filter((c) => c === 200).length, 30);
    assert.equal(codes.at(-1), 429);
    assert.equal((await fetch(`${srv.baseUrl}/health`)).status, 200);
  } finally { await srv.close(); }
});

// ---- Formas de saltarse los topes (revisión de seguridad del 2026-12-26)
const llenar = async (p, cuantos) => { const o = await nuevo(p); for (let i = 0; i < cuantos; i++) await agrega(o); return o; };

test('cancelar y volver a cargar no deja llenar la base: la mesa tiene un total', async () => {
  const [ana] = await mesa();
  let frenado = null;
  for (let v = 0; v < 12 && !frenado; v++) {
    try { await orderSvc.cancelOrder(T, (await llenar(ana, 30)).id, {}, guest); } catch (e) { frenado = e; }
  }
  assert.equal(frenado?.code, 'TOO_MANY_ITEMS');
  assert.equal(await items(ana), 300);
});

test('sacar a la persona y volver a sumarla no estrena los topes de la mesa', async () => {
  const [ana, beto] = await mesa(2);
  for (let v = 0; v < 10; v++) await orderSvc.cancelOrder(T, (await llenar(beto, 30)).id, {}, guest);
  assert.equal(await tablesRepo.removeParticipant(T, beto.sessionId, beto.id, undefined, { onlyWithoutOrders: true }), true);
  await assert.rejects(llenar(ana, 1), lleno);
});

test('la mesa tiene un total de pedidos sin mandar, y los mandados no cuentan', async () => {
  const gente = await mesa(6);
  const o = await llenar(gente[0], 1);
  await orderSvc.submitOrder(T, o.id, guest);
  for (const p of gente.slice(0, 5)) for (let i = 0; i < 30; i++) await nuevo(p);
  await assert.rejects(nuevo(gente[5]), (e) => e.code === 'TOO_MANY_ORDERS');
});

test('sumar y sacar personas sin fin tiene tope, por QR y anotando nombres', async () => {
  const [ana] = await mesa();
  const [[s]] = await db.query('SELECT table_id FROM table_sessions WHERE id = ?', [ana.sessionId]);
  for (let i = 0; i < 199; i++) {
    const p = await tablesRepo.addParticipant(T, ana.sessionId, { displayName: `Fue ${i}` });
    await tablesRepo.removeParticipant(T, ana.sessionId, p.id);
  }
  const tope = (e) => e.code === 'TOO_MANY_PEOPLE' && e.status === 409;
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, s.table_id);
  await assert.rejects(tablesSvc.startSession(qr, { displayName: 'Uno más' }, {}), tope);
  await assert.rejects(tablesSvc.addGuestParticipant(
    { tenantId: T, branchId: ctx.branchId, sessionId: ana.sessionId, participantId: ana.id }, { displayName: 'Otro' }), tope);
});

test('reenviar un pedido sin stock no suma registros; cuando hay stock sale con su historial', async () => {
  const [[c]] = await db.query('SELECT id FROM menu_categories WHERE tenant_id = ?', [T]);
  const [p] = await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty) VALUES (?, ?, ?, ?, ?, 1, 1)', [T, c.id, 'torta', 'Torta', '1000.00']);
  const [ana] = await mesa();
  const o = await nuevo(ana);
  await orderSvc.addItem(T, o.id, { productCode: 'torta', qty: 5 }, guest);
  const manda = () => orderSvc.submitOrder(T, o.id, guest);
  const pasos = async () => (await db.query('SELECT to_status FROM order_events WHERE order_id = ? ORDER BY id', [o.id]))[0].map((r) => r.to_status);
  await assert.rejects(manda(), (e) => e.code === 'ITEM_UNAVAILABLE');
  const uno = await pasos();
  assert.deepEqual(uno, ['DRAFT', 'SUBMITTED', 'VALIDATING_STOCK', 'REJECTED_STOCK']);
  for (let i = 0; i < 5; i++) await assert.rejects(manda(), (e) => e.code === 'ITEM_UNAVAILABLE');
  assert.deepEqual(await pasos(), uno);
  await db.query('UPDATE products SET stock_qty = 10 WHERE id = ?', [p.insertId]);
  assert.equal((await manda()).status, 'QUEUED');
  assert.deepEqual(await pasos(), [...uno, 'SUBMITTED', 'VALIDATING_STOCK', 'CONFIRMED', 'QUEUED']);
});

test('el mismo extra repetido en un producto no entra', async () => {
  const [ana] = await mesa();
  const o = await nuevo(ana);
  await assert.rejects(orderSvc.addItem(T, o.id, { productCode: 'cafe', modifierCodes: ['queso', 'queso'], qty: 1 }, guest),
    (e) => /repetido/.test(e.message));
});

test('quien vuelve con su llave no deja un registro nuevo cada vez', async () => {
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 10)', [T, ctx.branchId, `K${++n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const eventos = async () => Number((await db.query("SELECT COUNT(*) n FROM domain_events WHERE tenant_id = ? AND type = 'SessionParticipantJoined'", [T]))[0][0].n);
  const j = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const antes = await eventos();
  assert.ok(antes > 0);
  for (let i = 0; i < 3; i++) await tablesSvc.startSession(qr, { claimKey: j.claimKey }, {});
  assert.equal(await eventos(), antes);
});

test('si los 30 están esperando al mozo, el mensaje dice eso y no «mandalos»', async () => {
  const [ana] = await mesa();
  const o = await llenar(ana, 30);
  await db.query('UPDATE orders SET held_at = NOW() WHERE id = ?', [o.id]);
  await assert.rejects(llenar(ana, 1), (e) => lleno(e) && /mozo/.test(e.message) && !/Mandalos/.test(e.message));
});

test('detrás de Render se cuenta al cliente y no al servidor intermedio; IPv6 por red', () => {
  const { clientIp } = require('../src/http/security');
  const req = (h, ip = '172.71.0.9') => ({ headers: h, ip });
  assert.equal(clientIp(req({ 'cf-connecting-ip': '190.1.2.3' }), true), '190.1.2.3');
  assert.equal(clientIp(req({ 'cf-connecting-ip': '190.1.2.3' }), false), '172.71.0.9', 'fuera de Render el encabezado se puede inventar');
  assert.equal(clientIp(req({ 'cf-connecting-ip': 'cualquiera' }), true), '172.71.0.9');
  assert.equal(clientIp(req({}, '2800:810:1:2:aaaa::1'), false), clientIp(req({}, '2800:0810:1:2:bbbb::9'), false));
  assert.notEqual(clientIp(req({}, '2800:810:1:2::1'), false), clientIp(req({}, '2800:810:1:3::1'), false));
  assert.equal(clientIp(req({}, '::ffff:10.0.0.1'), false), '10.0.0.1');
});

test('mandar y cancelar sin fin también tiene tope', async () => {
  const [ana] = await mesa();
  let frenado = null; let vueltas = 0;
  while (!frenado && vueltas < 40) {
    try {
      const o = await llenar(ana, 1);
      await orderSvc.submitOrder(T, o.id, guest);
      await orderSvc.cancelOrder(T, o.id, {}, guest);
      vueltas += 1;
    } catch (e) { frenado = e; }
  }
  assert.equal(frenado?.code, 'TOO_MANY_ORDERS');
  assert.equal(vueltas, 30);
});
