// Fase 0 del análisis docs/analisis-mejoras-pedidos-mesa.md (2026-12-10):
// pruebas de DIAGNÓSTICO de dos riesgos de seguridad del comensal.
//
//  1. QR fotografiado: el código de la mesa es fijo hasta que alguien lo
//     rota. Quien tenga una foto entra a la mesa OCUPADA desde cualquier
//     lado (no hay nada que lo ate al local), y desde ahí puede llamar al
//     mozo, mandar a cocina lo que otros están armando y sacar gente.
//  2. Suplantación: con `claim: true` y el nombre de otro comensal se
//     recibía el pase de ESA persona. ARREGLADO 2026-12-10 (5.15): sólo
//     desde el mismo celular; desde otro se entra como "Ana 2".
//
// Sólo pruebas, sin tocar código. Las marcadas "RIESGO CONFIRMADO"
// describen lo que HOY pasa (si pasan, el riesgo existe); cuando el dueño
// decida el arreglo, cambian a la conducta nueva. Las de "control"
// fijan protecciones que ya funcionan. Turnstile (anti-robots) está
// apagado en pruebas; en producción depende de TURNSTILE_SECRET.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const { startTestServer } = require('./helpers/server');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const settingsRepo = require('../src/modules/platform/settings.repository');

const T = 998440;
let srv;
const ctx = {};
let tableN = 0;

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'QR', 'qr-suplantacion-test']);
  // La confirmación del mozo del primer pedido por QR (5.31 #3) se prueba en mesa-confirmar-primer-pedido.test.js.
  await db.query("INSERT INTO settings (tenant_id, branch_id, `key`, value) VALUES (?, NULL, 'tables.confirm_first_qr_order', 'false')", [T]);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, b.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
});

after(async () => {
  await resetTenant(T);
  await srv.close();
  await db.end().catch(() => {});
});

const api = (token, method, path, body) => fetch(`${srv.baseUrl}${path}`, {
  method,
  headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
async function newTable() {
  tableN += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, 8)' /* 8 lugares: el tope por QR (5.31 #1) no es lo que se prueba acá */, [T, ctx.branchId, `Q${tableN}`]);
  return tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
}
// Entrar a la mesa con el QR, como hace el celular (sin login).
async function entrar(qr, body = {}) {
  const res = await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, ...body });
  const j = await res.json();
  return { status: res.status, token: j.token, sessionPublicId: j.session?.id, participantPublicId: j.participant?.id, code: j.code };
}
async function borradorCon1Cafe(token) {
  const o = await (await api(token, 'POST', '/api/session/orders', {})).json();
  assert.equal((await api(token, 'POST', `/api/session/orders/${o.id}/items`, { productCode: 'cafe', qty: 1 })).status, 201);
  return o.id;
}
const estado = async (orderId) => (await db.query('SELECT status FROM orders WHERE id = ?', [orderId]))[0][0].status;

// ------------------------------------------------------------ 1. QR fotografiado
test('RIESGO CONFIRMADO (QR fotografiado): con el mismo código, alguien de afuera entra a la mesa ocupada sin aprobación', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  assert.equal(ana.status, 201);
  // Más tarde, desde otro lugar, alguien usa la foto del QR:
  const intruso = await entrar(qr, { displayName: 'Desconocido' });
  assert.equal(intruso.status, 201, 'entra sin que nadie lo apruebe');
  assert.equal(intruso.sessionPublicId, ana.sessionPublicId, 'queda en la MISMA cuenta que Ana');
});

// Desde 2026-12-11 (envío individual por defecto) "Ya pedimos todo" manda
// sólo lo propio: el de afuera ya no manda lo que Ana está armando.
test('QR fotografiado: el de afuera puede llamar al mozo, pero ya NO manda a cocina el pedido que Ana está armando', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const intruso = await entrar(qr, { displayName: 'Desconocido' });
  assert.equal((await api(intruso.token, 'POST', '/api/session/call-waiter')).status, 200, 'hace sonar el aviso del mozo');
  const r = await api(intruso.token, 'POST', '/api/session/orders/close-all');
  assert.equal(r.status, 200);
  assert.equal(await estado(pedidoAna), 'DRAFT', 'el pedido de Ana sigue siendo de Ana, sin mandar');
});

// Desde 2026-12-11 sólo se puede sacar a quien todavía no pidió (ver pruebas de abajo).
test('RIESGO QUE QUEDA (QR fotografiado): el de afuera puede sacar a quien todavía NO pidió nada', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const intruso = await entrar(qr, { displayName: 'Desconocido' });
  const r = await api(intruso.token, 'DELETE', `/api/session/participants/${ana.participantPublicId}`);
  assert.equal(r.status, 200);
  assert.equal((await api(ana.token, 'GET', '/api/session')).status, 401, 'Ana quedó afuera de su propia mesa');
});

test('control: el código de una mesa no sirve para tocar los pedidos de OTRA mesa', async () => {
  const ana = await entrar(await newTable(), { displayName: 'Ana' });
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const otro = await entrar(await newTable(), { displayName: 'Beto' });
  assert.equal((await api(otro.token, 'GET', `/api/session/orders/${pedidoAna}`)).status, 404);
  assert.equal((await api(otro.token, 'POST', `/api/session/orders/${pedidoAna}/submit`)).status, 404);
  assert.equal(await estado(pedidoAna), 'DRAFT');
});

test('control: el QR de la mesa deja de servir apenas se rota', async () => {
  const qr = await newTable();
  const [[row]] = await db.query('SELECT table_id FROM qr_tokens WHERE token = ?', [qr]);
  const nuevo = await tablesSvc.rotateQr(T, row.table_id, {});
  const viejo = await entrar(qr, { displayName: 'Tarde' });
  assert.notEqual(viejo.status, 201, 'la foto del QR viejo ya no abre la mesa');
  assert.equal((await entrar(nuevo.qr_token, { displayName: 'Nuevo' })).status, 201, 'el QR nuevo sí');
});

// ------------------------------------------------------------ 2. Suplantación
test('control: con el nombre de otro y SIN "soy yo", no entra (409 NAME_TAKEN)', async () => {
  const qr = await newTable();
  await entrar(qr, { displayName: 'Ana' });
  const r = await entrar(qr, { displayName: 'Ana' });
  assert.equal(r.status, 409);
  assert.equal(r.code, 'NAME_TAKEN');
});

// 5.15 arreglado (2026-12-10): "soy yo" sólo vale desde el MISMO celular
// (llave que el celular guarda al entrar). Sin registro.
test('suplantación cerrada: con el nombre de Ana y "soy yo" desde OTRO celular se entra como "Ana 2" y no se toca lo de Ana', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const r = await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana', claim: true });
  assert.equal(r.status, 201);
  const otro = await r.json();
  assert.notEqual(otro.participant.id, ana.participantPublicId, 'es OTRA persona');
  assert.equal(otro.participant.displayName, 'Ana 2');
  assert.equal(otro.renamed, true);
  assert.equal((await api(otro.token, 'POST', `/api/session/orders/${pedidoAna}/items`, { productCode: 'cafe', qty: 3 })).status, 403);
  assert.equal((await api(otro.token, 'POST', `/api/session/orders/${pedidoAna}/submit`)).status, 403);
  assert.equal(await estado(pedidoAna), 'DRAFT');
});

test('mismo celular: con su llave, "soy yo" recupera a Ana y su pedido', async () => {
  const qr = await newTable();
  const r1 = await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana' });
  const ana = await r1.json();
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const r2 = await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana', claim: true, claimKey: ana.claimKey });
  const otraVez = await r2.json();
  assert.equal(otraVez.participant.id, ana.participant.id);
  assert.equal(otraVez.renamed, false);
  assert.equal((await api(otraVez.token, 'POST', `/api/session/orders/${pedidoAna}/submit`)).status, 200);
});

test('la llave de una persona no sirve para hacerse pasar por otra de la misma mesa', async () => {
  const qr = await newTable();
  const beto = await (await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Beto' })).json();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const r = await (await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana', claim: true, claimKey: beto.claimKey })).json();
  assert.notEqual(r.participant.id, ana.participantPublicId);
});

test('los nombres automáticos ("Persona 1") ya no sirven para suplantar', async () => {
  const qr = await newTable();
  const sinNombre = await entrar(qr, {});
  const impostor = await entrar(qr, { displayName: 'Persona 1', claim: true });
  assert.equal(impostor.status, 201);
  assert.notEqual(impostor.participantPublicId, sinNombre.participantPublicId);
});

test('"Ana 2" se puede cambiar el nombre, pero no a uno que ya está en la mesa', async () => {
  const qr = await newTable();
  await entrar(qr, { displayName: 'Ana' });
  const otro = await entrar(qr, { displayName: 'Ana', claim: true });
  const mal = await api(otro.token, 'PATCH', '/api/session/me', { displayName: 'ana' });
  assert.equal(mal.status, 409);
  assert.equal((await mal.json()).code, 'NAME_TAKEN');
  assert.equal((await api(otro.token, 'PATCH', '/api/session/me', { displayName: 'Anita' })).status, 200);
  const [[p]] = await db.query('SELECT display_name FROM session_participants WHERE public_id = ?', [otro.participantPublicId]);
  assert.equal(p.display_name, 'Anita');
});

test('si el local apaga "mismo celular", "soy yo" vuelve a funcionar como antes', async () => {
  await settingsRepo.set(T, 'tables.claim_same_device', false, { branchId: ctx.branchId });
  try {
    const qr = await newTable();
    const ana = await entrar(qr, { displayName: 'Ana' });
    const otro = await entrar(qr, { displayName: 'Ana', claim: true });
    assert.equal(otro.participantPublicId, ana.participantPublicId);
  } finally {
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.claim_same_device'", [T]);
  }
});

test('control: suplantar a alguien de OTRA mesa no funciona (el nombre sólo vale dentro de la misma mesa)', async () => {
  const ana = await entrar(await newTable(), { displayName: 'Ana' });
  const otra = await entrar(await newTable(), { displayName: 'Ana', claim: true });
  assert.equal(otra.status, 201);
  assert.notEqual(otra.participantPublicId, ana.participantPublicId);
});

// ------------------------------------------------------------ ajustes de la revisión (5.15)
const entrarJson = async (body) => {
  const r = await api(null, 'POST', '/api/public/table-sessions', body);
  return { status: r.status, ...(await r.json()) };
};

test('mismo celular por otro camino: entra por QR y vuelve por la invitación (o al revés) → sigue siendo la misma persona, sin preguntar', async () => {
  const qr = await newTable();
  const ana = await entrarJson({ qrToken: qr, displayName: 'Ana' });
  const inv = await (await api(ana.token, 'POST', '/api/session/invite')).json();
  const porInvitacion = await entrarJson({ inviteToken: inv.token, displayName: 'Ana', claimKeys: [ana.claimKey] });
  assert.equal(porInvitacion.status, 201);
  assert.equal(porInvitacion.participant.id, ana.participant.id);
  assert.equal(porInvitacion.renamed, false);
});

test('mismo celular que se cambió el nombre: vuelve con su llave aunque escriba otro nombre', async () => {
  const qr = await newTable();
  await entrar(qr, { displayName: 'Ana' });
  const dos = await entrarJson({ qrToken: qr, displayName: 'Ana', claim: true });
  assert.equal(dos.participant.displayName, 'Ana 2');
  assert.equal((await api(dos.token, 'PATCH', '/api/session/me', { displayName: 'Anita' })).status, 200);
  const vuelve = await entrarJson({ qrToken: qr, displayName: 'Ana', claim: true, claimKeys: [dos.claimKey] });
  assert.equal(vuelve.participant.id, dos.participant.id);
  assert.equal(vuelve.participant.displayName, 'Anita');
});

test('nombre largo (60 letras): el "2" entra igual', async () => {
  const qr = await newTable();
  const largo = 'A'.repeat(60);
  await entrar(qr, { displayName: largo });
  const otro = await entrarJson({ qrToken: qr, displayName: largo, claim: true });
  assert.equal(otro.status, 201);
  assert.ok(otro.participant.displayName.length <= 60);
  assert.ok(otro.participant.displayName.endsWith(' 2'));
});

test('un espacio invisible no sirve para hacerse pasar por "Ana"', async () => {
  const qr = await newTable();
  await entrar(qr, { displayName: 'Ana' });
  const r = await entrar(qr, { displayName: 'Ana​' });
  assert.equal(r.status, 409);
  assert.equal(r.code, 'NAME_TAKEN');
});

test('el apodo ya no se acepta al entrar (no sirve para mostrarse como otro)', async () => {
  const qr = await newTable();
  const j = await entrar(qr, { displayName: 'Zz', nickname: 'Ana' });
  const [[p]] = await db.query('SELECT nickname FROM session_participants WHERE public_id = ?', [j.participantPublicId]);
  assert.equal(p.nickname, null);
});

test('anotar a alguien sin celular con el nombre de otro de la mesa: 409', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const r = await api(ana.token, 'POST', '/api/session/participants', { displayName: 'ana' });
  assert.equal(r.status, 409);
});

test('cambiarse el nombre con la mesa cerrada: 409', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const [[s]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [ana.sessionPublicId]);
  await tablesSvc.closeSession(T, s.id, {});
  assert.equal((await api(ana.token, 'PATCH', '/api/session/me', { displayName: 'Anita' })).status, 409);
});

// ------------------------------------------------------------ quitar sólo a quien no pidió (5.14, paso 2)
test('quitar: a quien entró y todavía no pidió nada, sí; a quien ya pidió, no (lo resuelve el mozo)', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  const caro = await entrar(qr, { displayName: 'Caro' });
  await borradorCon1Cafe(beto.token); // Beto ya está pidiendo
  const r = await api(ana.token, 'DELETE', `/api/session/participants/${beto.participantPublicId}`);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'HAS_ORDERS');
  assert.equal((await api(beto.token, 'GET', '/api/session')).status, 200, 'Beto sigue en la mesa');
  assert.equal((await api(ana.token, 'DELETE', `/api/session/participants/${caro.participantPublicId}`)).status, 200, 'a Caro (sin pedidos) sí');
});

test('quitar: un borrador vacío no cuenta como pedido', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  await api(beto.token, 'POST', '/api/session/orders', {}); // abrió el pedido pero no eligió nada
  assert.equal((await api(ana.token, 'DELETE', `/api/session/participants/${beto.participantPublicId}`)).status, 200);
});

test('quitar: si el local apaga la regla, se puede sacar a cualquiera como antes', async () => {
  await settingsRepo.set(T, 'tables.guest_remove_only_without_orders', false, { branchId: ctx.branchId });
  try {
    const qr = await newTable();
    const ana = await entrar(qr, { displayName: 'Ana' });
    const beto = await entrar(qr, { displayName: 'Beto' });
    await borradorCon1Cafe(beto.token);
    assert.equal((await api(ana.token, 'DELETE', `/api/session/participants/${beto.participantPublicId}`)).status, 200);
  } finally {
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.guest_remove_only_without_orders'", [T]);
  }
});

test('el personal sí puede sacar a quien ya pidió; sus pedidos quedan y queda auditado', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  const pedidoBeto = await borradorCon1Cafe(beto.token);
  const [[s]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [ana.sessionPublicId]);
  const r = await tablesSvc.staffRemoveParticipant(T, s.id, beto.participantPublicId, {});
  assert.equal(r.removed, true);
  assert.equal((await api(beto.token, 'GET', '/api/session')).status, 401);
  assert.equal(await estado(pedidoBeto), 'DRAFT', 'el pedido queda');
  const [[a]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'remove_participant'", [T]);
  assert.ok(a.n >= 1);
});

test('quitar: quien canceló todo lo suyo vuelve a poder ser sacado por otro comensal', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  const p = await borradorCon1Cafe(beto.token);
  assert.equal((await api(beto.token, 'POST', `/api/session/orders/${p}/cancel`, {})).status, 200);
  assert.equal((await api(ana.token, 'DELETE', `/api/session/participants/${beto.participantPublicId}`)).status, 200);
});

// ------------------------------------------------------------ aviso «Se sumó X» y «No lo conozco» (5.14, paso 3)
const sse = require('../src/http/sse');
function escuchar() {
  const got = [];
  const stop = sse._tap((ev) => { if (ev.tenantId === T) got.push(ev); });
  return { got, stop };
}

test('se suma alguien nuevo: la mesa recibe el aviso con su nombre; quien vuelve con su llave no dispara aviso', async () => {
  const qr = await newTable();
  const ana = await (await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana' })).json();
  const e = escuchar();
  try {
    await entrar(qr, { displayName: 'Juan' });
    await api(null, 'POST', '/api/public/table-sessions', { qrToken: qr, displayName: 'Ana', claim: true, claimKeys: [ana.claimKey] });
  } finally { e.stop(); }
  const joins = e.got.filter((x) => x.event === 'participant_joined');
  assert.equal(joins.length, 2);
  assert.equal(joins[0].data.displayName, 'Juan');
  assert.equal(joins[0].data.notice, true);
  assert.equal(joins[1].data.notice, false, 'Ana volviendo no es "alguien nuevo"');
});

test('«No lo conozco»: le llega al personal (con mesa y nombre), una sola vez por persona', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const juan = await entrar(qr, { displayName: 'Juan' });
  const e = escuchar();
  let r1, r2;
  try {
    r1 = await (await api(ana.token, 'POST', `/api/session/participants/${juan.participantPublicId}/report`)).json();
    r2 = await (await api(ana.token, 'POST', `/api/session/participants/${juan.participantPublicId}/report`)).json();
  } finally { e.stop(); }
  assert.equal(r1.already, false);
  assert.equal(r2.already, true);
  const avisos = e.got.filter((x) => x.event === 'unknown_guest');
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].topic, 'tables', 'sólo al personal');
  assert.equal(avisos[0].data.name, 'Juan');
  assert.equal(avisos[0].data.by, 'Ana');
});

test('«No lo conozco»: no sirve sobre alguien de otra mesa ni sobre uno mismo', async () => {
  const ana = await entrar(await newTable(), { displayName: 'Ana' });
  const otro = await entrar(await newTable(), { displayName: 'Beto' });
  assert.equal((await api(ana.token, 'POST', `/api/session/participants/${otro.participantPublicId}/report`)).status, 404);
  assert.equal((await api(ana.token, 'POST', `/api/session/participants/${ana.participantPublicId}/report`)).status, 409);
});

test('si el local apaga el aviso de ingreso, no se avisa a la mesa', async () => {
  await settingsRepo.set(T, 'tables.join_notice', false, { branchId: ctx.branchId });
  const e = escuchar();
  try {
    const qr = await newTable();
    await entrar(qr, { displayName: 'Ana' });
    await entrar(qr, { displayName: 'Juan' });
  } finally {
    e.stop();
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'tables.join_notice'", [T]);
  }
  assert.ok(e.got.filter((x) => x.event === 'participant_joined').every((x) => x.data.notice === false));
});

test('«No lo conozco»: tope de 3 avisos por mesa (que no se pueda hacer sonar al personal sin parar)', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const otros = [];
  for (const n of ['B1', 'B2', 'B3', 'B4']) otros.push(await entrar(qr, { displayName: n }));
  const e = escuchar();
  try {
    for (const o of otros) await api(ana.token, 'POST', `/api/session/participants/${o.participantPublicId}/report`);
  } finally { e.stop(); }
  assert.equal(e.got.filter((x) => x.event === 'unknown_guest').length, 3);
});

// ------------------------------------------------------------ envío individual (paso del dueño 2026-12-11)
test('envío individual (por defecto): "Ya pedimos todo" manda sólo lo mío', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  const pa = await borradorCon1Cafe(ana.token);
  const pb = await borradorCon1Cafe(beto.token);
  const r = await (await api(ana.token, 'POST', '/api/session/orders/close-all')).json();
  assert.deepEqual(r.submitted, [pa]);
  assert.equal(await estado(pa), 'QUEUED');
  assert.equal(await estado(pb), 'DRAFT');
});

test('envío grupal (si el local lo elige): "Ya pedimos todo" manda lo de toda la mesa, como antes', async () => {
  await settingsRepo.set(T, 'orders.guest_send_scope', 'table', { branchId: ctx.branchId });
  try {
    const qr = await newTable();
    const ana = await entrar(qr, { displayName: 'Ana' });
    const beto = await entrar(qr, { displayName: 'Beto' });
    const pa = await borradorCon1Cafe(ana.token);
    const pb = await borradorCon1Cafe(beto.token);
    await api(ana.token, 'POST', '/api/session/orders/close-all');
    assert.equal(await estado(pa), 'QUEUED');
    assert.equal(await estado(pb), 'QUEUED');
  } finally {
    await db.query("DELETE FROM settings WHERE tenant_id = ? AND `key` = 'orders.guest_send_scope'", [T]);
  }
});

test('la mesa muestra quién ya pidió, quién está eligiendo y quién todavía nada', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const beto = await entrar(qr, { displayName: 'Beto' });
  await entrar(qr, { displayName: 'Caro' });
  const pa = await borradorCon1Cafe(ana.token);
  await api(ana.token, 'POST', `/api/session/orders/${pa}/submit`);
  await borradorCon1Cafe(beto.token);
  const j = await (await api(ana.token, 'GET', '/api/session/orders')).json();
  assert.equal(j.sendScope, 'own');
  const st = Object.fromEntries(j.tableStatus.map((x) => [x.name, x.state]));
  assert.deepEqual(st, { Ana: 'sent', Beto: 'choosing', Caro: 'nothing' });
  assert.equal(j.tableStatus.find((x) => x.name === 'Ana').isYou, true);
});
