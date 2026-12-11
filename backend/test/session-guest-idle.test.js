// El acceso del comensal vence por inactividad (pedido del dueño 2026-12-06:
// "que los que se fueron no puedan seguir pidiendo en la mesa que dejaron").
//  - sin movimiento `tables.guest_idle_minutes` (default 45) → no puede
//    pedir ni tocar la mesa (409 GUEST_IDLE); mirar y PAGAR sí;
//  - "movimiento" = cuándo entró o volvió a escanear (iat del pase) o el
//    último cambio de SUS pedidos;
//  - volviendo a escanear ("sí, soy yo") recibe un pase nuevo y sigue.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const settingsRepo = require('../src/modules/platform/settings.repository');
const { verifyTableSessionToken } = require('../src/auth/sessionToken');

const T = 998960;
const ctx = {};
let srv;
let n = 0;

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Inactividad', 'inactividad-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await srv.close();
  await db.end().catch(() => {});
});

async function newGuest(name = 'Laura') {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `Z${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: name }, {});
  return { qr, token: started.token, claimKey: started.claimKey, scope: verifyTableSessionToken(started.token) };
}
// El mismo pase, pero emitido hace `min` minutos.
function agedToken(token, min) {
  const p = jwt.decode(token);
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ sid: p.sid, spid: p.spid, tid: p.tid, bid: p.bid, tbl: p.tbl, pid: p.pid, iat: now - min * 60 },
    config.sessionToken.secret, { issuer: p.iss, audience: p.aud, expiresIn: '6h' });
}
const call = (method, path, token, body) => fetch(`${srv.baseUrl}${path}`, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});

test('recién entrado puede pedir', async () => {
  const g = await newGuest();
  const r = await call('POST', '/api/session/orders', g.token, {});
  assert.equal(r.status, 201);
});

test('50 min sin movimiento: no puede pedir ni invitar, pero sí mirar', async () => {
  const g = await newGuest();
  const old = agedToken(g.token, 50);
  const r = await call('POST', '/api/session/orders', old, {});
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'GUEST_IDLE');
  assert.equal((await call('POST', '/api/session/invite', old)).status, 409);
  assert.equal((await call('GET', '/api/session', old)).status, 200, 'mirar la mesa sí');
  assert.equal((await call('GET', '/api/session/orders', old)).status, 200);
});

test('pagar no se frena por inactividad', async () => {
  const g = await newGuest();
  const old = agedToken(g.token, 50);
  const r = await call('POST', '/api/session/payments', old, { mode: 'GROUP' });
  const body = await r.json();
  assert.notEqual(body.code, 'GUEST_IDLE');
});

test('si sus pedidos se movieron hace poco, sigue pudiendo pedir', async () => {
  const g = await newGuest();
  const r1 = await call('POST', '/api/session/orders', g.token, {});
  assert.equal(r1.status, 201);
  const old = agedToken(g.token, 50); // entró hace 50 min, pero su pedido es de recién
  assert.equal((await call('POST', '/api/session/orders', old, {})).status, 201);

  // Y si su último pedido también es viejo, se frena.
  await db.query('UPDATE orders SET updated_at = CURRENT_TIMESTAMP - INTERVAL 50 MINUTE WHERE session_id = ?', [g.scope.sessionId]);
  const r3 = await call('POST', '/api/session/orders', old, {});
  assert.equal(r3.status, 409);
});

test('los minutos se configuran por sucursal', async () => {
  await settingsRepo.set(T, 'tables.guest_idle_minutes', 120, { branchId: ctx.branchId });
  try {
    const g = await newGuest();
    assert.equal((await call('POST', '/api/session/orders', agedToken(g.token, 50), {})).status, 201);
    const h = await newGuest(); // otra persona, sin pedidos recientes
    assert.equal((await call('POST', '/api/session/orders', agedToken(h.token, 130), {})).status, 409);
  } finally {
    await db.query('DELETE FROM settings WHERE tenant_id = ?', [T]);
  }
});

test('volviendo a escanear ("sí, soy yo") sigue pidiendo con un pase nuevo', async () => {
  const g = await newGuest('Pepa');
  assert.equal((await call('POST', '/api/session/orders', agedToken(g.token, 50), {})).status, 409);
  // Mismo celular: presenta la llave de "soy yo" que guardó al entrar (5.15).
  const again = await tablesSvc.startSession(g.qr, { displayName: 'Pepa', claim: true, claimKey: g.claimKey }, {});
  assert.equal(verifyTableSessionToken(again.token).participantId, g.scope.participantId, 'la misma persona');
  assert.equal((await call('POST', '/api/session/orders', again.token, {})).status, 201);
});

test('50 min sin movimiento: igual puede llamar al mozo', async () => {
  const g = await newGuest('Abuela');
  const old = agedToken(g.token, 50);
  const r = await call('POST', '/api/session/call-waiter', old);
  assert.equal(r.status, 200);
});
