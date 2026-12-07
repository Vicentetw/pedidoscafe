// "🙋 Llamar al mozo" (pedido del dueño 2026-12-07, personas mayores).
//  - el comensal llama; Salón lo ve en la mesa con el nombre de quien llamó;
//  - tocar varias veces no repite el llamado;
//  - el mozo toca "Ya voy" y se apaga para todos;
//  - si la cuenta se cambia de mesa, el llamado la sigue;
//  - una mesa cerrada no puede llamar.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const { verifyTableSessionToken } = require('../src/auth/sessionToken');

const T = 998975;
const ctx = {};
let srv;
let n = 0;

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Llamar', 'llamar-mozo-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
});

after(async () => {
  await resetTenant(T);
  await srv.close();
  await db.end().catch(() => {});
});

async function newTable() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `L${n}`]);
  return { id: t.insertId, code: `L${n}`, qr: await tablesRepo.createQrToken(T, ctx.branchId, t.insertId) };
}
async function seated(name) {
  const table = await newTable();
  const started = await tablesSvc.startSession(table.qr, { displayName: name }, {});
  return { table, token: started.token, scope: verifyTableSessionToken(started.token) };
}
const callWaiter = (token) => fetch(`${srv.baseUrl}/api/session/call-waiter`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
const guestState = async (token) => (await fetch(`${srv.baseUrl}/api/session`, { headers: { Authorization: `Bearer ${token}` } })).json();
const inSalon = async (sessionId) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === sessionId);

test('el comensal llama y Salón lo ve en su mesa, con su nombre', async () => {
  const a = await seated('Marta');
  assert.equal((await inSalon(a.scope.sessionId)).waiter_call, null, 'antes de llamar no hay aviso');
  assert.equal((await guestState(a.token)).waiterCall, null);

  const r = await callWaiter(a.token);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.already, false);

  const row = await inSalon(a.scope.sessionId);
  assert.equal(row.waiter_call.by, 'Marta');
  assert.ok(row.waiter_call.at);
  assert.ok((await guestState(a.token)).waiterCall, 'el celular ve "ya llamaste al mozo"');
});

test('tocar varias veces no repite el llamado; "Ya voy" lo apaga para todos', async () => {
  const a = await seated('Beto');
  const first = await (await callWaiter(a.token)).json();
  const again = await (await callWaiter(a.token)).json();
  assert.equal(again.already, true);
  assert.equal(again.waiterCall.at, first.waiterCall.at, 'sigue siendo el mismo llamado');

  await tablesSvc.clearWaiterCall(T, a.scope.sessionId);
  assert.equal((await inSalon(a.scope.sessionId)).waiter_call, null);
  assert.equal((await guestState(a.token)).waiterCall, null);
  // Atender de nuevo cuando no hay llamado no falla.
  await tablesSvc.clearWaiterCall(T, a.scope.sessionId);
  // Y se puede volver a llamar.
  assert.equal((await (await callWaiter(a.token)).json()).already, false);
});

test('una mesa no ve ni apaga el llamado de otra', async () => {
  const a = await seated('Ana');
  const b = await seated('Otro');
  await callWaiter(a.token);
  assert.equal((await inSalon(b.scope.sessionId)).waiter_call, null);
  assert.equal((await guestState(b.token)).waiterCall, null);
  await tablesSvc.clearWaiterCall(T, b.scope.sessionId);
  assert.ok((await inSalon(a.scope.sessionId)).waiter_call, 'apagar la otra mesa no toca esta');
});

test('si la cuenta se cambia de mesa, el llamado la sigue', async () => {
  const a = await seated('Ceci');
  await callWaiter(a.token);
  const to = await newTable();
  await tablesSvc.moveSession(T, a.scope.sessionId, to.id, {});
  const row = await inSalon(a.scope.sessionId);
  assert.equal(row.table_code, to.code);
  assert.equal(row.waiter_call.by, 'Ceci');
});

test('una mesa cerrada no puede llamar', async () => {
  const a = await seated('Dani');
  await tablesSvc.closeSession(T, a.scope.sessionId, {});
  await assert.rejects(() => tablesSvc.callWaiter(a.scope), (e) => { assert.equal(e.code, 'SESSION_CLOSED'); return true; });
});

test('el mozo no puede apagar el llamado de otra empresa', async () => {
  const a = await seated('Eli');
  await callWaiter(a.token);
  await assert.rejects(() => tablesSvc.clearWaiterCall(T + 1, a.scope.sessionId), (e) => e.status === 404);
  assert.ok((await inSalon(a.scope.sessionId)).waiter_call);
});
