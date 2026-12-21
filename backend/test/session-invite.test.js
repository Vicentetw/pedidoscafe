// Link de "📤 Invitar" sólo para la mesa de hoy (pedido del dueño 2026-12-06):
// antes se compartía el QR fijo de la mesa, así que quien lo recibía por
// WhatsApp podía entrar a esa mesa cualquier otro día, con otra gente.
//  - la invitación entra a la MISMA cuenta de la que se invitó;
//  - vence a los `tables.invite_minutes` (default 60) o al cerrarse la mesa;
//  - no sirve para la cuenta siguiente de la misma mesa ni para otra empresa;
//  - nunca devuelve el token del QR.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const paySvc = require('../src/modules/payments/payments.service');
const settingsRepo = require('../src/modules/platform/settings.repository');
const { verifyTableSessionToken, issueInviteToken } = require('../src/auth/sessionToken');

const T = 998955;
const T2 = 998956;
const guest = { kind: 'guest', actorId: null };
const staff = { actorId: null, req: {} };
const ctx = {};
let n = 0;

async function tenant(id, slug) {
  await resetTenant(id);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [id, slug, slug]);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [id]);
  // Estas pruebas cubren "cerrar al instante" (tables.close_when_paid = true; de fábrica, desde 2026-12-09, la mesa paga sigue abierta).
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.close_when_paid', 'true')", [id]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [id, 'centro', 'Centro']);
  return b.insertId;
}

before(async () => {
  ctx.branchId = await tenant(T, 'invitar-test');
  ctx.branch2 = await tenant(T2, 'invitar-test-2');
  await openCash(T, ctx.branchId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await resetTenant(T2);
  await db.end().catch(() => {});
});

async function newSession(tenantId = T, branchId = ctx.branchId) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [tenantId, branchId, `I${n}`]);
  const qr = await tablesRepo.createQrToken(tenantId, branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: 'Ana' }, {});
  const scope = verifyTableSessionToken(started.token);
  return { qr, scope, tableId: t.insertId, started };
}

test('la invitación entra a la misma cuenta y no expone el QR', async () => {
  const s = await newSession();
  const inv = await tablesSvc.createInvite(s.scope);
  assert.equal(inv.minutes, 60, 'default 60 minutos');
  assert.ok(!inv.token.includes(s.qr));

  const place = await tablesSvc.resolveInvite(inv.token);
  assert.equal(place.branch.name, 'Centro');
  assert.ok(!JSON.stringify(place).includes(s.qr), 'el QR fijo nunca sale');

  const joined = await tablesSvc.startSessionByInvite(inv.token, { displayName: 'Beto' }, {});
  assert.equal(joined.session.id, s.started.session.id, 'misma cuenta');
  assert.ok(!JSON.stringify(joined).includes(s.qr));
});

test('la duración sale de la configuración de la sucursal', async () => {
  await settingsRepo.set(T, 'tables.invite_minutes', 15, { branchId: ctx.branchId });
  const s = await newSession();
  const inv = await tablesSvc.createInvite(s.scope);
  assert.equal(inv.minutes, 15);
  const { exp, iat } = jwt.decode(inv.token);
  assert.equal(exp - iat, 15 * 60);
  await db.query('DELETE FROM settings WHERE tenant_id = ?', [T]);
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]); // 5.31 #3: se prueba aparte
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.close_when_paid', 'true')", [T]);
});

test('una invitación vencida no deja entrar', async () => {
  const s = await newSession();
  const old = jwt.sign({ tid: T, tbl: s.tableId, sid: s.scope.sessionId }, config.sessionToken.secret,
    { issuer: 'pedidoscofee', audience: 'table-invite', expiresIn: -10 });
  await assert.rejects(() => tablesSvc.resolveInvite(old), (e) => { assert.equal(e.code, 'INVITE_EXPIRED'); return true; });
  await assert.rejects(() => tablesSvc.startSessionByInvite(old, { displayName: 'X' }, {}), (e) => { assert.equal(e.code, 'INVITE_EXPIRED'); return true; });
});

test('al cerrarse la mesa la invitación deja de servir, también para la cuenta siguiente', async () => {
  const s = await newSession();
  const inv = await tablesSvc.createInvite(s.scope);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: s.scope.sessionId, participantId: s.scope.participantId, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  await orderSvc.submitOrder(T, o.id, guest);
  await paySvc.chargeSession(T, s.scope.sessionId, { mode: 'GROUP', provider: 'CASH' }, staff); // se cierra sola

  await assert.rejects(() => tablesSvc.resolveInvite(inv.token), (e) => { assert.equal(e.code, 'INVITE_CLOSED'); return true; });
  await assert.rejects(() => tablesSvc.startSessionByInvite(inv.token, { displayName: 'Tarde' }, {}), (e) => { assert.equal(e.code, 'INVITE_CLOSED'); return true; });

  // Otro grupo se sienta y escanea: la invitación vieja sigue sin servir.
  await tablesSvc.startSession(s.qr, { displayName: 'Nuevo' }, {});
  await assert.rejects(() => tablesSvc.startSessionByInvite(inv.token, { displayName: 'Tarde' }, {}), (e) => { assert.equal(e.code, 'INVITE_CLOSED'); return true; });
});

test('una invitación no sirve para otra empresa ni se puede falsificar', async () => {
  const a = await newSession();
  const b = await newSession(T2, ctx.branch2);
  // Firmada con la mesa de A pero la cuenta de B: no coincide → no entra.
  const mixed = issueInviteToken({ tenantId: T, tableId: a.tableId, sessionId: b.scope.sessionId }, 60);
  await assert.rejects(() => tablesSvc.startSessionByInvite(mixed, { displayName: 'X' }, {}), (e) => { assert.equal(e.code, 'INVITE_CLOSED'); return true; });
  const forged = jwt.sign({ tid: T, tbl: a.tableId, sid: a.scope.sessionId }, 'otro-secreto', { issuer: 'pedidoscofee', audience: 'table-invite', expiresIn: 600 });
  await assert.rejects(() => tablesSvc.resolveInvite(forged), (e) => { assert.equal(e.code, 'INVITE_INVALID'); return true; });
  // El pase de la mesa (otro audience) no sirve como invitación.
  await assert.rejects(() => tablesSvc.resolveInvite(a.started.token), (e) => { assert.equal(e.code, 'INVITE_INVALID'); return true; });
});

test('por HTTP: crear invitación, resolverla y entrar', async () => {
  const { startTestServer } = require('./helpers/server');
  const srv = await startTestServer();
  try {
    const s = await newSession();
    const r1 = await fetch(`${srv.baseUrl}/api/session/invite`, { method: 'POST', headers: { Authorization: `Bearer ${s.started.token}` } });
    assert.equal(r1.status, 201);
    const inv = await r1.json();
    const r2 = await fetch(`${srv.baseUrl}/api/public/invite/${inv.token}/resolve`);
    assert.equal(r2.status, 200);
    const r3 = await fetch(`${srv.baseUrl}/api/public/table-sessions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteToken: inv.token, displayName: 'Ceci' }),
    });
    assert.equal(r3.status, 201);
    assert.equal((await r3.json()).session.id, s.started.session.id);
    const r4 = await fetch(`${srv.baseUrl}/api/public/table-sessions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'Sin código' }),
    });
    assert.equal(r4.status, 422);
  } finally {
    await srv.close();
  }
});
