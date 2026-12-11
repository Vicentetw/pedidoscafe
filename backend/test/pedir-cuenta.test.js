// «🧾 Pedir la cuenta» (Fase 1 del análisis docs/analisis-mejoras-pedidos-mesa.md,
// autorizada por el dueño 2026-12-10). Es un AVISO al personal, como
// "Llamar al mozo", pero propio e independiente:
//  - no cobra, no crea pagos, no cambia el estado ni los montos de la mesa
//    (nunca BILL_REQUESTED, que es del motor de pagos);
//  - tocar varias veces no repite el aviso; después de pedir, atender o
//    cancelar hay 60 s de espera (no se puede hacer sonar el Salón a voluntad);
//  - el comensal que la pidió puede decir "Ya no, gracias";
//  - el personal la marca "atendida" (no se borra) con tables:open_session
//    o payments:charge — tables:view sola no alcanza;
//  - el llamado al mozo y la cuenta no se pisan;
//  - con el acceso vencido por inactividad igual se puede pedir.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const billRequests = require('../src/modules/tables/billRequests');
const { verifyTableSessionToken } = require('../src/auth/sessionToken');

const { ok: STAFF, skip: SKIP_STAFF } = integrationEnv();
const T = 998450;
const T2 = 998451;
const UIDS = { ver: 'test-cuenta-ver', mozo: 'test-cuenta-mozo', caja: 'test-cuenta-caja', otra: 'test-cuenta-otra' };
const H = {};
const ctx = {};
let srv;
let n = 0;
let now = Date.now();

before(async () => {
  srv = await startTestServer();
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cuenta', 'pedir-cuenta-test']);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Otra', 'pedir-cuenta-otra']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  billRequests._setClock(() => now);
  if (STAFF) {
    H.ver = await getTestAuthHeaders(UIDS.ver, { isSuperadmin: false, tenantId: T, permissions: ['tables:view'] });
    H.mozo = await getTestAuthHeaders(UIDS.mozo, { isSuperadmin: false, tenantId: T, permissions: ['tables:view', 'tables:open_session'] });
    H.caja = await getTestAuthHeaders(UIDS.caja, { isSuperadmin: false, tenantId: T, permissions: ['payments:charge'] });
    H.otra = await getTestAuthHeaders(UIDS.otra, { isSuperadmin: false, tenantId: T2, permissions: ['tables:view', 'tables:open_session'] });
  }
});

beforeEach(() => { now += 10 * 60 * 1000; billRequests._resetForTests(); });

after(async () => {
  billRequests._setClock(null);
  if (STAFF) for (const u of Object.values(UIDS)) await deleteTestUser(u).catch(() => {});
  for (const t of [T, T2]) await resetTenant(t);
  await srv.close();
  await db.end().catch(() => {});
});

async function sentados(...names) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `K${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const out = [];
  for (const name of names) {
    const s = await tablesSvc.startSession(qr, { displayName: name }, {});
    out.push({ token: s.token, scope: verifyTableSessionToken(s.token) });
  }
  return out;
}
const g = (token, method, path) => fetch(`${srv.baseUrl}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
const pedir = (token) => g(token, 'POST', '/api/session/request-bill');
const yaNo = (token) => g(token, 'DELETE', '/api/session/request-bill');
const estado = async (token) => (await g(token, 'GET', '/api/session')).json();
const enSalon = async (sessionId) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === sessionId);
const atender = (headers, sessionId) => fetch(`${srv.baseUrl}/api/tables/sessions/${sessionId}/bill-request/ack`, { method: 'POST', headers });
function aged(token, min) {
  const p = jwt.decode(token);
  const sec = Math.floor(Date.now() / 1000);
  return jwt.sign({ sid: p.sid, spid: p.spid, tid: p.tid, bid: p.bid, tbl: p.tbl, pid: p.pid, iat: sec - min * 60 },
    config.sessionToken.secret, { issuer: p.iss, audience: p.aud, expiresIn: '6h' });
}

test('pedir la cuenta: el comensal la ve pedida y Salón la ve con su nombre', async () => {
  const [ana] = await sentados('Ana');
  const r = await pedir(ana.token);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.already, false);
  assert.equal(j.billRequest.by, 'Ana');
  assert.equal((await estado(ana.token)).billRequest.by, 'Ana');
  const fila = await enSalon(ana.scope.sessionId);
  assert.equal(fila.bill_request.by, 'Ana');
  assert.equal(fila.bill_request.ackAt, null);
});

test('tocar 10 veces no repite el aviso', async () => {
  const [ana] = await sentados('Ana');
  const res = [];
  for (let i = 0; i < 10; i++) res.push(await (await pedir(ana.token)).json());
  assert.equal(res.filter((x) => x.already === false).length, 1);
});

test('no toca la plata ni el estado de la mesa', async () => {
  const [ana] = await sentados('Ana');
  const before = (await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [ana.scope.sessionId]))[0][0];
  await pedir(ana.token);
  const after = (await db.query('SELECT status, total_amount, paid_amount FROM table_sessions WHERE id = ?', [ana.scope.sessionId]))[0][0];
  assert.deepEqual(after, before);
  const [[p]] = await db.query('SELECT COUNT(*) n FROM payments WHERE session_id = ?', [ana.scope.sessionId]);
  assert.equal(p.n, 0);
});

test('llamar al mozo y pedir la cuenta no se pisan', async () => {
  const [ana] = await sentados('Ana');
  assert.equal((await g(ana.token, 'POST', '/api/session/call-waiter')).status, 200);
  await pedir(ana.token);
  let s = await estado(ana.token);
  assert.ok(s.waiterCall && s.billRequest, 'los dos avisos a la vez');
  await tablesSvc.clearWaiterCall(T, ana.scope.sessionId, {});
  s = await estado(ana.token);
  assert.equal(s.waiterCall, null);
  assert.ok(s.billRequest, '"Ya voy" del llamado no borra la cuenta');
});

test('"Ya no, gracias": sólo quien la pidió; después hay 60 s de espera', async () => {
  const [ana, beto] = await sentados('Ana', 'Beto');
  await pedir(ana.token);
  assert.equal((await yaNo(beto.token)).status, 403, 'Beto no cancela lo de Ana');
  assert.equal((await yaNo(ana.token)).status, 200);
  assert.equal((await estado(ana.token)).billRequest, null);
  const again = await (await pedir(ana.token)).json();
  assert.equal(again.cooldown, true, 'enseguida no vuelve a sonar');
  assert.equal(again.billRequest, null);
  now += 61 * 1000;
  assert.equal((await (await pedir(ana.token)).json()).already, false, 'pasado un minuto, sí');
});

test('mesa cerrada: no se puede pedir la cuenta', async () => {
  const [ana] = await sentados('Ana');
  await tablesSvc.closeSession(T, ana.scope.sessionId, {});
  assert.equal((await pedir(ana.token)).status, 409);
});

test('con el acceso vencido por inactividad igual se puede pedir la cuenta (pero no pedir comida)', async () => {
  const [ana] = await sentados('Ana');
  const viejo = aged(ana.token, 50);
  assert.equal((await pedir(viejo)).status, 200);
  const r = await fetch(`${srv.baseUrl}/api/session/orders`, { method: 'POST', headers: { Authorization: `Bearer ${viejo}`, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'GUEST_IDLE');
  // Una ruta parecida no queda exceptuada (la excepción es exacta).
  const x = await g(viejo, 'POST', '/api/session/request-bill-x');
  assert.equal(x.status, 409);
  assert.equal((await x.json()).code, 'GUEST_IDLE');
});

test('personal: atender exige tables:open_session o payments:charge; queda "atendida" sin borrarse', { skip: SKIP_STAFF }, async () => {
  const [ana] = await sentados('Ana');
  await pedir(ana.token);
  assert.equal((await atender(H.ver, ana.scope.sessionId)).status, 403, 'sólo ver el salón no alcanza');
  assert.equal((await atender(H.mozo, ana.scope.sessionId)).status, 200);
  const fila = await enSalon(ana.scope.sessionId);
  assert.ok(fila.bill_request.ackAt, 'queda marcada atendida');
  assert.ok((await estado(ana.token)).billRequest.ackAt, 'el comensal ve "ya vienen"');
  assert.equal((await yaNo(ana.token)).status, 409, 'ya atendida: no se cancela');
  const [beto] = await sentados('Beto');
  await pedir(beto.token);
  assert.equal((await atender(H.caja, beto.scope.sessionId)).status, 200, 'la caja también puede');
  const [[w]] = await db.query('SELECT waiter_user_id FROM table_sessions WHERE id = ?', [beto.scope.sessionId]);
  assert.equal(w.waiter_user_id, null, 'atender la cuenta no asigna mozo');
});

test('personal: no puede atender la cuenta de una mesa de otra empresa (404)', { skip: SKIP_STAFF }, async () => {
  const [ana] = await sentados('Ana');
  await pedir(ana.token);
  assert.equal((await atender(H.otra, ana.scope.sessionId)).status, 404);
  assert.equal((await enSalon(ana.scope.sessionId)).bill_request.ackAt, null);
});

test('mesa ya paga: el pedido de cuenta deja de mostrarse (al comensal y en Salón)', async () => {
  const [ana] = await sentados('Ana');
  await pedir(ana.token);
  await db.query("UPDATE table_sessions SET status = 'PAID' WHERE id = ?", [ana.scope.sessionId]);
  assert.equal((await estado(ana.token)).billRequest, null);
  assert.equal((await enSalon(ana.scope.sessionId)).bill_request, null);
});

test('después de atendida, pasado un minuto, se puede volver a pedir (vuelve a sonar)', { skip: SKIP_STAFF }, async () => {
  const [ana] = await sentados('Ana');
  await pedir(ana.token);
  await atender(H.mozo, ana.scope.sessionId);
  assert.equal((await (await pedir(ana.token)).json()).cooldown, true);
  now += 61 * 1000;
  const r = await (await pedir(ana.token)).json();
  assert.equal(r.already, false);
  assert.equal(r.billRequest.ackAt, null);
});

test('personal: sacar a alguien de la mesa exige tables:open_session (403 sólo con ver el salón)', { skip: SKIP_STAFF }, async () => {
  const [ana, beto] = await sentados('Ana', 'Beto');
  const [[p]] = await db.query('SELECT public_id FROM session_participants WHERE id = ?', [beto.scope.participantId]);
  const url = `${srv.baseUrl}/api/tables/sessions/${ana.scope.sessionId}/participants/${p.public_id}/remove`;
  assert.equal((await fetch(url, { method: 'POST', headers: H.ver })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', headers: H.mozo })).status, 200);
  assert.equal((await fetch(url, { method: 'POST', headers: H.otra })).status, 404, 'otra empresa');
});
