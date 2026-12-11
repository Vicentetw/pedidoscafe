// Fase 0 del análisis docs/analisis-mejoras-pedidos-mesa.md (2026-12-10):
// pruebas de DIAGNÓSTICO de dos riesgos de seguridad del comensal.
//
//  1. QR fotografiado: el código de la mesa es fijo hasta que alguien lo
//     rota. Quien tenga una foto entra a la mesa OCUPADA desde cualquier
//     lado (no hay nada que lo ate al local), y desde ahí puede llamar al
//     mozo, mandar a cocina lo que otros están armando y sacar gente.
//  2. Suplantación: con `claim: true` y el nombre de otro comensal se
//     recibe el pase de ESA persona (sus pedidos, su "mi parte").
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

const T = 998440;
let srv;
const ctx = {};
let tableN = 0;

before(async () => {
  srv = await startTestServer();
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'QR', 'qr-suplantacion-test']);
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
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `Q${tableN}`]);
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

test('RIESGO CONFIRMADO (QR fotografiado): el de afuera puede llamar al mozo y mandar a cocina el pedido que Ana todavía está armando', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const intruso = await entrar(qr, { displayName: 'Desconocido' });
  assert.equal((await api(intruso.token, 'POST', '/api/session/call-waiter')).status, 200, 'hace sonar el aviso del mozo');
  const r = await api(intruso.token, 'POST', '/api/session/orders/close-all');
  assert.equal(r.status, 200);
  assert.equal(await estado(pedidoAna), 'QUEUED', 'el pedido a medio armar de Ana se fue a cocina (y se le cobra)');
});

test('RIESGO CONFIRMADO (QR fotografiado): el de afuera puede sacar a Ana de la mesa y Ana pierde el acceso', async () => {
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

test('RIESGO CONFIRMADO (suplantación): con el nombre de Ana y "soy yo" se recibe el pase de Ana y se manda su pedido', async () => {
  const qr = await newTable();
  const ana = await entrar(qr, { displayName: 'Ana' });
  const pedidoAna = await borradorCon1Cafe(ana.token);
  const impostor = await entrar(qr, { displayName: 'Ana', claim: true });
  assert.equal(impostor.status, 201);
  assert.equal(impostor.participantPublicId, ana.participantPublicId, 'es la MISMA persona para el sistema');
  // Con ese pase puede hacer lo que sólo Ana podía: agregar a su pedido y mandarlo.
  assert.equal((await api(impostor.token, 'POST', `/api/session/orders/${pedidoAna}/items`, { productCode: 'cafe', qty: 3 })).status, 201);
  assert.equal((await api(impostor.token, 'POST', `/api/session/orders/${pedidoAna}/submit`)).status, 200);
  assert.equal(await estado(pedidoAna), 'QUEUED');
  const [[t]] = await db.query('SELECT total FROM orders WHERE id = ?', [pedidoAna]);
  assert.equal(t.total, '4000.00', 'Ana debe 4 cafés que pidió otro');
});

test('RIESGO CONFIRMADO (suplantación): los nombres automáticos ("Persona 1") se adivinan', async () => {
  const qr = await newTable();
  const sinNombre = await entrar(qr, {});
  assert.equal(sinNombre.status, 201);
  const [[p]] = await db.query('SELECT display_name FROM session_participants WHERE public_id = ?', [sinNombre.participantPublicId]);
  assert.equal(p.display_name, 'Persona 1');
  const impostor = await entrar(qr, { displayName: 'Persona 1', claim: true });
  assert.equal(impostor.participantPublicId, sinNombre.participantPublicId);
});

test('control: suplantar a alguien de OTRA mesa no funciona (el nombre sólo vale dentro de la misma mesa)', async () => {
  const ana = await entrar(await newTable(), { displayName: 'Ana' });
  const otra = await entrar(await newTable(), { displayName: 'Ana', claim: true });
  assert.equal(otra.status, 201);
  assert.notEqual(otra.participantPublicId, ana.participantPublicId);
});
