// R8: recalcular el rollup de Analítica escribe en la base; ver reportes no
// alcanza, hace falta además settings:manage. Ver sigue igual.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998987;
const UID_VE = 'test-rollup-ve';
const UID_ADM = 'test-rollup-adm';
let srv;
let veH;
let admH;
let branchId;
// Día LOCAL argentino: Analítica corta los días a la hora de la sucursal.
const arDay = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 10);
const today = arDay(Date.now());

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Rollup', 'rollup-perm-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'c', 'Centro']);
  branchId = b.insertId;
  veH = await getTestAuthHeaders(UID_VE, { isSuperadmin: false, tenantId: T, permissions: ['reports:view_sales'] });
  admH = await getTestAuthHeaders(UID_ADM, { isSuperadmin: false, tenantId: T, permissions: ['reports:view_sales', 'settings:manage'] });
});

after(async () => {
  if (!RUN) return;
  for (const u of [UID_VE, UID_ADM]) await deleteTestUser(u).catch(() => {});
  await resetTenant(T);
  if (srv) await srv.close();
  await closeDb();
});

const post = (h) => fetch(`${srv.baseUrl}/api/analytics/rollup/recompute`, {
  method: 'POST', headers: { ...h, 'Content-Type': 'application/json' },
  body: JSON.stringify({ branchId, from: today, to: today }),
});

test('quien sólo ve reportes no puede recalcular (403), pero sí ver', { skip: SKIP }, async () => {
  const r = await post(veH);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).details.permission, 'settings:manage');
  const v = await fetch(`${srv.baseUrl}/api/analytics/daily?branchId=${branchId}&from=${today}&to=${today}`, { headers: veH });
  assert.equal(v.status, 200);
});

test('con settings:manage recalcula como siempre', { skip: SKIP }, async () => {
  const r = await post(admH);
  assert.equal(r.status, 200);
  assert.equal(typeof (await r.json()).daysRecomputed, 'number');
});
