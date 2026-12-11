// Horas en pantalla (2026-12-11): la base guarda UTC; /me le dice a la pantalla
// en qué zona mostrar (la de la sucursal del usuario o la primera de la empresa).
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { skip: SKIP } = integrationEnv();
const T = 998460;
const UID_A = 'test-tz-a';
const UID_B = 'test-tz-b';
let srv;
const H = {};

before(async () => {
  if (SKIP) return;
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'TZ', 'zona-horaria-test']);
  await db.query("INSERT INTO branches (tenant_id, code, name, timezone) VALUES (?, 'ba', 'BA', 'America/Argentina/Buenos_Aires')", [T]);
  const [m] = await db.query("INSERT INTO branches (tenant_id, code, name, timezone) VALUES (?, 'mad', 'Madrid', 'Europe/Madrid')", [T]);
  H.a = await getTestAuthHeaders(UID_A, { isSuperadmin: false, tenantId: T, permissions: ['tables:view'] });
  H.b = await getTestAuthHeaders(UID_B, { isSuperadmin: false, tenantId: T, permissions: ['tables:view'] });
  await db.query('UPDATE app_users SET default_branch_id = ? WHERE firebase_uid = ?', [m.insertId, UID_B]);
});

after(async () => {
  if (SKIP) return;
  for (const u of [UID_A, UID_B]) await deleteTestUser(u).catch(() => {});
  await resetTenant(T);
  await srv.close();
  await db.end().catch(() => {});
});

const me = async (h) => (await fetch(`${srv.baseUrl}/api/platform/users/me`, { headers: h })).json();

test('sin sucursal asignada: la zona de la primera sucursal de la empresa', { skip: SKIP }, async () => {
  assert.equal((await me(H.a)).timeZone, 'America/Argentina/Buenos_Aires');
});

test('con sucursal asignada: la zona de SU sucursal', { skip: SKIP }, async () => {
  assert.equal((await me(H.b)).timeZone, 'Europe/Madrid');
});
