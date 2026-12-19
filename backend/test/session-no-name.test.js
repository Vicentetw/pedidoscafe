// Entrar a la mesa sin escribir el nombre (pedido del dueño 2026-12-07: una
// señora de 84 años no quería escribir). Se le pone "Persona N" y puede
// pedir igual; varios sin nombre no chocan entre sí.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');

const T = 998970;
const ctx = {};
let srv;
let n = 0;

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Sin nombre', 'sin-nombre-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
});

after(async () => {
  await resetTenant(T);
  await srv.close();
  await db.end().catch(() => {});
});

async function newQr() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)' /* 8 lugares: el tope por QR (5.31 #1) no es lo que se prueba acá */, [T, ctx.branchId, `N${n}`]);
  return tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
}
const join = (body) => fetch(`${srv.baseUrl}/api/public/table-sessions`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('sin nombre entra como "Persona 1" y puede pedir', async () => {
  const qr = await newQr();
  const r = await join({ qrToken: qr });
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(body.participant.displayName, 'Persona 1');
  const o = await fetch(`${srv.baseUrl}/api/session/orders`, { method: 'POST', headers: { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(o.status, 201);
});

test('varios sin nombre en la misma mesa no chocan (antes: "Ya hay alguien anotado como Invitado")', async () => {
  const qr = await newQr();
  await tablesSvc.startSession(qr, { displayName: 'Marta' }, {});
  const a = await tablesSvc.startSession(qr, {}, {});
  const b = await tablesSvc.startSession(qr, { displayName: '   ' }, {});
  assert.equal(a.participant.displayName, 'Persona 2');
  assert.equal(b.participant.displayName, 'Persona 3');
  assert.notEqual(a.participant.id, b.participant.id);
});

test('si alguien ya se llama "Persona 2", el siguiente sin nombre toma otro número', async () => {
  const qr = await newQr();
  await tablesSvc.startSession(qr, { displayName: 'Persona 2' }, {});
  const a = await tablesSvc.startSession(qr, {}, {});
  assert.equal(a.participant.displayName, 'Persona 3');
});

test('volver a entrar como "Persona 1" (sí, soy yo) recupera a la misma persona', async () => {
  const qr = await newQr();
  const a = await tablesSvc.startSession(qr, {}, {});
  const again = await tablesSvc.startSession(qr, { displayName: 'Persona 1', claim: true, claimKey: a.claimKey }, {}); // mismo celular (5.15)
  assert.equal(again.participant.id, a.participant.id);
});
