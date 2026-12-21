// El mozo abre una mesa y carga el pedido (para quien no usa el celular), y
// todos los que participan del circuito ven los cambios en vivo (pedido del
// dueño, 2026-12-04): el comensal se entera cuando el personal cancela,
// modifica o cierra; el superadmin con empresa elegida recibe los eventos.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { startTestServer } = require('./helpers/server');
const { getTestAuthHeaders, deleteTestUser, closeDb } = require('./helpers/firebaseTestAuth');
const { integrationEnv } = require('./helpers/env');
const tablesRepo = require('../src/modules/tables/tables.repository');

const { ok: RUN, skip: SKIP } = integrationEnv();
const T = 998955;
const T_OTRA = 998954; // otra empresa: no debe enterarse de nada de T
const UID_MOZO = 'test-vivo-mozo';
const UID_ENC = 'test-vivo-enc';
const UID_SUPER = 'test-vivo-super';
const UID_OTRA = 'test-vivo-otra';
let srv;
let mozoH;
let encH;
let superH;
let otraH;
const ctx = {};

before(async () => {
  if (!RUN) return;
  srv = await startTestServer();
  await resetTenant(T);
  await resetTenant(T_OTRA);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'En vivo', 'en-vivo-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T_OTRA, 'Otra', 'en-vivo-otra-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T_OTRA]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'ppal', 'Principal']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'cafe', 'Café']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'latte', 'Latte', '4500.00']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'medialuna', 'Medialuna', '1200.00']);
  const [t1] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, 'V1']);
  const [t2] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, 'V2']);
  ctx.table1 = t1.insertId;
  ctx.qr1 = await tablesRepo.createQrToken(T, ctx.branchId, t1.insertId);
  ctx.qr2 = await tablesRepo.createQrToken(T, ctx.branchId, t2.insertId);
  const [t3] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, 'V3']);
  ctx.qr3 = await tablesRepo.createQrToken(T, ctx.branchId, t3.insertId);
  mozoH = await getTestAuthHeaders(UID_MOZO, { isSuperadmin: false, tenantId: T, roleCodes: ['mozo'] });
  encH = await getTestAuthHeaders(UID_ENC, { isSuperadmin: false, tenantId: T, roleCodes: ['encargado'] });
  superH = await getTestAuthHeaders(UID_SUPER, { isSuperadmin: true });
  otraH = await getTestAuthHeaders(UID_OTRA, { isSuperadmin: false, tenantId: T_OTRA, roleCodes: ['encargado'] });
});

after(async () => {
  if (!RUN) return;
  for (const s of ctx.streams ?? []) s.close();
  for (const u of [UID_MOZO, UID_ENC, UID_SUPER, UID_OTRA]) await deleteTestUser(u).catch(() => {});
  await resetTenant(T);
  await resetTenant(T_OTRA);
  if (srv) await srv.close();
  await closeDb();
});

const staff = (h, method, path, body) => fetch(`${srv.baseUrl}${path}`, {
  method, headers: { ...h, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
});
const guest = (tok, method, path, body) => fetch(`${srv.baseUrl}${path}`, {
  method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
});
async function scan(qr, name) {
  const r = await fetch(`${srv.baseUrl}/api/public/table-sessions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qrToken: qr, displayName: name }),
  });
  return r.json();
}

// Abre un stream SSE y junta los eventos que van llegando.
async function listen(path, headers = {}) {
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
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (ev) events.push({ event: ev, data: data ? JSON.parse(data) : null });
        }
      }
    } catch { /* abortado */ }
  })();
  const s = {
    events,
    close: () => ac.abort(),
    async waitFor(event, ms = 3000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const hit = events.find((e) => e.event === event);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no llegó "${event}"; llegaron: ${events.map((e) => e.event).join(', ')}`);
    },
  };
  (ctx.streams ??= []).push(s);
  await new Promise((r) => setTimeout(r, 50)); // que el servidor registre la conexión
  return s;
}

test('el mozo abre una mesa libre, carga un pedido y lo manda a cocina', { skip: SKIP }, async () => {
  const opened = await staff(mozoH, 'POST', '/api/tables/sessions', { tableId: ctx.table1 });
  assert.equal(opened.status, 201);
  const session = await opened.json();
  ctx.sessionId = session.id;

  const o = await (await staff(mozoH, 'POST', '/api/orders', { branchId: ctx.branchId, sessionId: session.id, channel: 'TABLE' })).json();
  assert.equal(o.status, 'DRAFT');
  await staff(mozoH, 'POST', `/api/orders/${o.id}/items`, { productCode: 'latte', qty: 2 });
  const withTwo = await (await staff(mozoH, 'POST', `/api/orders/${o.id}/items`, { productCode: 'medialuna', qty: 1 })).json();
  // el mozo corrige la cantidad antes de mandar (−/+)
  const latte = withTwo.items.find((i) => i.name_snapshot === 'Latte');
  assert.equal((await staff(mozoH, 'PATCH', `/api/orders/${o.id}/items/${latte.id}`, { qty: 1 })).status, 200);

  const sent = await staff(mozoH, 'POST', `/api/orders/${o.id}/submit`);
  assert.equal(sent.status, 200);
  assert.equal((await sent.json()).status, 'QUEUED');

  const [[s]] = await db.query('SELECT status, total_amount FROM table_sessions WHERE id = ?', [session.id]);
  assert.equal(s.status, 'SERVING');
  assert.equal(s.total_amount, '5700.00');
  const [[{ n }]] = await db.query('SELECT COUNT(*) n FROM kitchen_tickets WHERE tenant_id = ? AND order_id = ?', [T, o.id]);
  assert.equal(n, 1);

  // si después alguien escanea el QR, entra a la MISMA mesa y ve el total
  const joined = await scan(ctx.qr1, 'Carla');
  assert.equal(joined.session.total, '5700.00');
  ctx.carla = joined.token;
});

test('el comensal se entera en vivo de lo que hace el personal y del cierre', { skip: SKIP }, async () => {
  const live = await listen(`/api/session/stream?access_token=${encodeURIComponent(ctx.carla)}`);

  // el mozo carga otro pedido para la mesa: al confirmarlo, el celular lo ve
  const o = await (await staff(mozoH, 'POST', '/api/orders', { branchId: ctx.branchId, sessionId: ctx.sessionId, channel: 'TABLE' })).json();
  await staff(mozoH, 'POST', `/api/orders/${o.id}/items`, { productCode: 'latte', qty: 1 });
  await staff(mozoH, 'POST', `/api/orders/${o.id}/submit`);
  await live.waitFor('order_confirmed');

  // alguien con orders:amend_paid le agrega algo a un pedido confirmado
  const amended = await staff(superH, 'POST', `/api/orders/${o.id}/items?tenantId=${T}`, { productCode: 'medialuna', qty: 1 });
  assert.equal(amended.status, 201);
  await live.waitFor('order_updated');

  // y lo cancela
  await staff(encH, 'POST', `/api/orders/${o.id}/cancel`, { reason: 'error de carga' });
  await live.waitFor('order_cancelled');

  // cierre forzado: el celular se entera sin tener que tocar nada
  await staff(encH, 'POST', `/api/tables/sessions/${ctx.sessionId}/force-close`, { reason: 'prueba' });
  const closed = await live.waitFor('session_closed');
  assert.ok(closed.data.sessionId, 'trae el id público de la mesa');
});

test('el superadmin con empresa elegida recibe los eventos en vivo; otra empresa no se entera de nada', { skip: SKIP }, async () => {
  const live = await listen(`/api/stream?tenantId=${T}`, superH);
  // personal de OTRA empresa que intenta escuchar a T por la query: se ignora,
  // escucha sólo la suya (sale del login, no de la URL)
  const otra = await listen(`/api/stream?tenantId=${T}&branchId=${ctx.branchId}`, otraH);
  const otraPlain = await listen('/api/stream', otraH);
  // un comensal de OTRA mesa de T tampoco recibe lo de esta mesa
  const vecinoTok = (await scan(ctx.qr3, 'Eli')).token;
  const vecino = await listen(`/api/session/stream?access_token=${encodeURIComponent(vecinoTok)}`);
  const tok = (await scan(ctx.qr2, 'Dani')).token;
  const o = await (await guest(tok, 'POST', '/api/session/orders', {})).json();
  await guest(tok, 'POST', `/api/session/orders/${o.id}/items`, { productCode: 'latte', qty: 1 });
  await guest(tok, 'POST', `/api/session/orders/${o.id}/submit`);
  await live.waitFor('order_confirmed');
  await live.waitFor('ticket_new');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(otra.events, [], 'otra empresa no recibe eventos de T');
  assert.deepEqual(otraPlain.events, [], 'otra empresa no recibe eventos de T');
  assert.ok(!vecino.events.some((e) => e.event === 'order_confirmed'), 'el comensal de otra mesa no ve el pedido');

  // sin empresa elegida, un aviso claro en vez de un stream mudo
  const none = await fetch(`${srv.baseUrl}/api/stream`, { headers: superH });
  assert.equal(none.status, 400);
  assert.equal((await none.json()).code, 'TENANT_REQUIRED');
});

test('el superadmin con empresa elegida recibe el slug para cargar el menú (Mostrador / pedido del mozo)', { skip: SKIP }, async () => {
  const withTenant = await (await staff(superH, 'GET', `/api/platform/users/me?tenantId=${T}`)).json();
  assert.equal(withTenant.tenantSlug, 'en-vivo-test');
  assert.equal(withTenant.tenantId, null, 'sigue sin empresa propia');
  const without = await (await staff(superH, 'GET', '/api/platform/users/me')).json();
  assert.equal(without.tenantSlug, null);
});
