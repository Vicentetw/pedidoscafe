// Cajas paso 1 (2026-12-09): lo que necesita la pantalla nueva.
//  - crear una caja sólo con el nombre (código automático, sin repetir);
//  - el listado de cajas abiertas trae quién la abrió y cuánto hay;
//  - el detalle trae el nombre de la caja, quién abrió y cerró, y quién
//    hizo cada movimiento.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const cash = require('../src/modules/cash/cash.service');
const schema = require('../src/modules/cash/cash.schema');

const T = 998991;
const ctx = {};

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Cajas pantalla', 'cajas-pantalla-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [u] = await db.query(
    "INSERT INTO app_users (firebase_uid, email, display_name, tenant_id, status) VALUES ('test-cajas-ana', 'ana@test.local', 'Ana', ?, 'active')", [T]);
  ctx.req = { appUser: { id: u.insertId, isSuperadmin: false } };
});

after(async () => {
  await resetTenant(T); // primero lo que apunta al usuario (movimientos, auditoría)
  await db.query("DELETE FROM app_users WHERE firebase_uid = 'test-cajas-ana'").catch(() => {});
  await db.end().catch(() => {});
});

test('crear una caja sólo con el nombre arma el código; con el mismo nombre no se repite', async () => {
  const input = schema.createRegister.parse({ name: 'Caja Principal' });
  const a = await cash.createRegister(T, ctx.branchId, input, ctx.req);
  assert.equal(a.code, 'caja-principal');
  const b = await cash.createRegister(T, ctx.branchId, schema.createRegister.parse({ name: 'Caja Principal' }), ctx.req);
  assert.equal(b.code, 'caja-principal-2');
  // un código escrito a mano se sigue aceptando (en minúsculas)
  const c = await cash.createRegister(T, ctx.branchId, schema.createRegister.parse({ name: 'Barra', code: 'BARRA1' }), ctx.req);
  assert.equal(c.code, 'barra1');
  assert.throws(() => schema.createRegister.parse({ name: 'X', code: 'con espacio' }));
  ctx.registerId = a.id;
});

test('el listado de abiertas trae quién abrió y el saldo; el detalle trae los nombres', async () => {
  const opened = await cash.openRegister(T, ctx.registerId, 1000, ctx.req);
  await cash.addMovement(T, opened.id, { type: 'PAYOUT', amount: 300, reason: 'Pago a proveedor' }, ctx.req);
  await cash.addMovement(T, opened.id, { type: 'DEPOSIT', amount: 50.5, reason: 'Cambio' }, ctx.req);

  const [row] = await cash.listOpenSessions(T, ctx.branchId);
  assert.equal(row.opened_by_name, 'Ana');
  assert.equal(Number(row.current_balance), 750.5);
  assert.equal(row.register_name, 'Caja Principal');

  const d = await cash.getSession(T, opened.id);
  assert.equal(d.register_name, 'Caja Principal');
  assert.equal(d.opened_by_name, 'Ana');
  assert.equal(d.currentBalance, '750.50');
  assert.deepEqual(d.movements.map((m) => [m.type, m.amount, m.actor_name]), [['PAYOUT', '-300.00', 'Ana'], ['DEPOSIT', '50.50', 'Ana']]);

  const closed = await cash.closeRegisterSession(T, opened.id, 700, ctx.req);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.closed_by_name, 'Ana');
  assert.equal(closed.difference, '-50.50');
});
