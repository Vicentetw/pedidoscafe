// R7: los avisos en vivo del personal (/api/stream) respetan permisos y
// sucursal. Cada tema (pagos, mesas, cocina, ...) llega sólo a quien tiene
// un permiso que lo justifica, y quien tiene sucursal asignada escucha sólo
// la suya (la sucursal sale del usuario, no de la URL).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { publish } = require('../src/http/sse');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998986;
const UID_COCINA = 'test-stream-cocina';
const UID_NADA = 'test-stream-nada';
const UID_SUC = 'test-stream-suc';
const UID_ENC = 'test-stream-enc';
const UID_MOZO = 'test-stream-mozo';
let srv;
const H = {};
const ctx = { streams: [] };

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Stream', 'stream-perm-test']);
  const [a] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'a', 'A']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'b', 'B']);
  ctx.a = a.insertId;
  ctx.b = b.insertId;
  H.cocina = await getTestAuthHeaders(UID_COCINA, { isSuperadmin: false, tenantId: T, permissions: ['kitchen:view', 'kitchen:advance_ticket'] });
  H.nada = await getTestAuthHeaders(UID_NADA, { isSuperadmin: false, tenantId: T, permissions: ['crm:view'] });
  H.suc = await getTestAuthHeaders(UID_SUC, { isSuperadmin: false, tenantId: T, roleCodes: ['encargado'] });
  await db.query('UPDATE app_users SET default_branch_id = ? WHERE firebase_uid = ?', [ctx.a, UID_SUC]);
  H.enc = await getTestAuthHeaders(UID_ENC, { isSuperadmin: false, tenantId: T, roleCodes: ['encargado'] });
  H.mozo = await getTestAuthHeaders(UID_MOZO, { isSuperadmin: false, tenantId: T, roleCodes: ['mozo'] });
});

after(async () => {
  if (!RUN) return;
  for (const s of ctx.streams) s.close();
  for (const u of [UID_COCINA, UID_NADA, UID_SUC, UID_ENC, UID_MOZO]) await deleteTestUser(u).catch(() => {});
  await resetTenant(T);
  if (srv) await srv.close();
  await closeDb();
});

async function listen(path, headers) {
  const ac = new AbortController();
  const res = await fetch(`${srv.baseUrl}${path}`, { headers, signal: ac.signal });
  assert.equal(res.status, 200, `stream ${path}`);
  const events = [];
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1];
          if (ev) events.push(ev);
        }
      }
    } catch { /* abortado */ }
  })();
  const s = { events, close: () => ac.abort() };
  ctx.streams.push(s);
  await new Promise((r) => setTimeout(r, 50));
  return s;
}

const settle = () => new Promise((r) => setTimeout(r, 150));

// Un evento de cada tema, en la sucursal indicada.
function publishAll(branchId) {
  publish({ tenantId: T, branchId, topic: 'payments', event: 'payment_approved', data: { paymentId: 1 } });
  publish({ tenantId: T, branchId, topic: 'tables', event: 'session_opened', data: { tableId: 1 } });
  publish({ tenantId: T, branchId, topic: 'kitchen', event: 'ticket_new', data: { orderId: 1 } });
  publish({ tenantId: T, branchId, topic: 'orders', event: 'order_confirmed', data: { orderId: 1 } });
}

test('la cocina recibe cocina y pedidos, pero no pagos ni mesas', { skip: SKIP }, async () => {
  const s = await listen('/api/stream', H.cocina);
  publishAll(ctx.a);
  await settle();
  assert.ok(s.events.includes('ticket_new'));
  assert.ok(s.events.includes('order_confirmed'));
  assert.ok(!s.events.includes('payment_approved'), 'la cocina no ve pagos');
  assert.ok(!s.events.includes('session_opened'), 'la cocina no ve mesas');
});

test('pedir un tema sin permiso por la URL no lo habilita', { skip: SKIP }, async () => {
  const s = await listen('/api/stream?topics=payments,kitchen', H.cocina);
  publishAll(ctx.a);
  await settle();
  assert.deepEqual(s.events, ['ticket_new']);
});

test('sin ningún permiso de avisos: 403 claro', { skip: SKIP }, async () => {
  const r = await fetch(`${srv.baseUrl}/api/stream`, { headers: H.nada });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'FORBIDDEN');
});

test('con sucursal asignada escucha sólo la suya, aunque pida otra', { skip: SKIP }, async () => {
  const s = await listen(`/api/stream?branchId=${ctx.b}`, H.suc);
  publishAll(ctx.b);
  await settle();
  assert.deepEqual(s.events, [], 'no recibe nada de la otra sucursal');
  publishAll(ctx.a);
  await settle();
  assert.ok(s.events.includes('payment_approved'));
  assert.ok(s.events.includes('ticket_new'));
});

test('sin cambios para quien tiene permisos: encargado y mozo siguen recibiendo lo de siempre', { skip: SKIP }, async () => {
  const enc = await listen('/api/stream', H.enc);
  const encB = await listen(`/api/stream?branchId=${ctx.b}`, H.enc);
  const mozo = await listen('/api/stream', H.mozo);
  publishAll(ctx.b);
  await settle();
  for (const e of ['payment_approved', 'session_opened', 'ticket_new', 'order_confirmed']) {
    assert.ok(enc.events.includes(e), `encargado: ${e}`);
    assert.ok(encB.events.includes(e), `encargado eligiendo sucursal: ${e}`);
    // el Salón del mozo se refresca con pagos (saldo de la mesa) y mesas
    assert.ok(mozo.events.includes(e), `mozo: ${e}`);
  }
});
