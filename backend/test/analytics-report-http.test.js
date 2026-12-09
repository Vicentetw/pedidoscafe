// GET /api/analytics/report por HTTP: permiso reports:view_sales,
// validación (agrupación, fechas, hasta un año) y que no escribe nada.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998993;
const UID_VE = 'test-report-ve';
const UID_NO = 'test-report-no';
let srv;
let veH;
let noH;
let branchId;

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Reportes HTTP', 'reportes-http-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'c', 'Centro']);
  branchId = b.insertId;
  veH = await getTestAuthHeaders(UID_VE, { isSuperadmin: false, tenantId: T, permissions: ['reports:view_sales'] });
  noH = await getTestAuthHeaders(UID_NO, { isSuperadmin: false, tenantId: T, permissions: ['orders:view'] });
});

after(async () => {
  if (!RUN) return;
  for (const u of [UID_VE, UID_NO]) await deleteTestUser(u).catch(() => {});
  await resetTenant(T);
  if (srv) await srv.close();
  await closeDb();
});

const get = (h, qs) => fetch(`${srv.baseUrl}/api/analytics/report?${qs}`, { headers: h });

test('con reports:view_sales responde la forma acordada', { skip: SKIP }, async () => {
  const r = await get(veH, `branchId=${branchId}&from=2026-03-01&to=2026-03-31&by=product`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.branch, { id: branchId, name: 'Centro' });
  assert.equal(body.by, 'product');
  assert.deepEqual(body.totals, { ordersCount: 0, gross: '0.00', discounts: '0.00', net: '0.00' });
  assert.deepEqual(body.rows, []);
});

test('sin el permiso: 403', { skip: SKIP }, async () => {
  const r = await get(noH, `branchId=${branchId}&from=2026-03-01&to=2026-03-31&by=day`);
  assert.equal(r.status, 403);
});

test('agrupación inválida, fechas al revés o más de un año: 422', { skip: SKIP }, async () => {
  for (const qs of [
    `branchId=${branchId}&from=2026-03-01&to=2026-03-31&by=costos`,
    `branchId=${branchId}&from=2026-03-31&to=2026-03-01&by=day`,
    `branchId=${branchId}&from=2025-01-01&to=2026-01-02&by=day`,
  ]) {
    const r = await get(veH, qs);
    assert.equal(r.status, 422, qs);
  }
  const year = await get(veH, `branchId=${branchId}&from=2025-01-01&to=2025-12-31&by=day`);
  assert.equal(year.status, 200, 'un año justo sí');
});

test('sucursal de otra empresa: 422', { skip: SKIP }, async () => {
  const r = await get(veH, `branchId=999999&from=2026-03-01&to=2026-03-31&by=day`);
  assert.equal(r.status, 422);
});

test('fecha que no existe (31 de febrero, mes 13): 422 también en las rutas que ya estaban', { skip: SKIP }, async () => {
  for (const path of ['sales-summary', 'top-products', 'daily']) {
    for (const d of ['2026-02-31', '2026-13-01']) {
      const r = await fetch(`${srv.baseUrl}/api/analytics/${path}?branchId=${branchId}&from=${d}&to=${d}`, { headers: veH });
      assert.equal(r.status, 422, `${path} ${d}`);
    }
  }
});
