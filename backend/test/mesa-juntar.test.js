// Juntar mesas (pedido del dueño 2026-12-18, paso 2; aprobado 2026-12-21).
// Un grupo grande ocupa la 3 y la 4: el mozo junta la 4 con la cuenta de la
// 3. El QR de la 4 entra a esa misma cuenta, los lugares se suman y, al
// cerrar la cuenta, las dos quedan libres solas (la unión sólo vale mientras
// la cuenta está abierta: ningún camino de cierre la tiene que limpiar).
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const settingsRepo = require('../src/modules/platform/settings.repository');

const T = 998331;
const T2 = 998332;
const ctx = {};
let n = 0;
const mozo = { appUser: null };

before(async () => {
  for (const t of [T, T2]) await resetTenant(t);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Juntar', 'juntar-test']);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T2, 'Otra', 'juntar-otra']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  const [b2] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'norte', 'Norte']);
  ctx.branch2 = b2.insertId;
  const [b3] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T2, 'otra', 'Otra']);
  ctx.otherTenantBranch = b3.insertId;
});
beforeEach(() => tablesSvc._resetKnocksForTests());
after(async () => { for (const t of [T, T2]) await resetTenant(t); await db.end().catch(() => {}); });

async function mesa(seats = 2, { tenant = T, branchId = ctx.branchId } = {}) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, ?)', [tenant, branchId, `J${n}`, seats]);
  const qr = await tablesRepo.createQrToken(tenant, branchId, t.insertId);
  return { tableId: t.insertId, qr, code: `J${n}` };
}
const entra = (m, name) => tablesSvc.startSession(m.qr, { displayName: name }, {});
const sesionId = async (r) => (await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [r.session.id]))[0][0].id;
const enSalon = async (id) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === id);

test('el QR de la mesa juntada entra a la misma cuenta y los lugares se suman', async () => {
  const a = await mesa(2); const b = await mesa(3);
  const sid = await sesionId(await entra(a, 'Ana'));
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  const rb = await entra(b, 'Beto');
  assert.equal(await sesionId(rb), sid, 'misma cuenta');
  const v = await enSalon(sid);
  assert.deepEqual(v.joined_tables.map((x) => x.code), [b.code]);
  assert.equal(v.people_max, 5, '2 + 3 lugares');
  assert.equal(v.participant_count, 2);
  const [[au]] = await db.query("SELECT COUNT(*) AS c FROM audit_log WHERE tenant_id = ? AND entity_id = ? AND action = 'join_table'", [T, String(sid)]);
  assert.equal(Number(au.c), 1, 'queda registrado');
});

test('sólo se junta una mesa libre de la misma sucursal y empresa', async () => {
  const a = await mesa(); const ocupada = await mesa(); const otraSuc = await mesa(2, { branchId: ctx.branch2 });
  const otraEmp = await mesa(2, { tenant: T2, branchId: ctx.otherTenantBranch });
  const sid = await sesionId(await entra(a, 'A'));
  await entra(ocupada, 'O');
  await assert.rejects(() => tablesSvc.joinTable(T, sid, { tableId: ocupada.tableId }, mozo), (e) => e.code === 'TABLE_OCCUPIED');
  await assert.rejects(() => tablesSvc.joinTable(T, sid, { tableId: otraSuc.tableId }, mozo), (e) => e.status === 422);
  await assert.rejects(() => tablesSvc.joinTable(T, sid, { tableId: otraEmp.tableId }, mozo), (e) => e.status === 404);
  await assert.rejects(() => tablesSvc.joinTable(T, sid, { tableId: a.tableId }, mozo), (e) => e.status === 422, 'consigo misma no');
  await assert.rejects(() => tablesSvc.joinTable(T2, sid, { tableId: otraEmp.tableId }, mozo), (e) => e.status === 404, 'otra empresa no ve la cuenta');
});

test('una mesa ya juntada a otra cuenta no se junta de nuevo ni se abre aparte', async () => {
  const a = await mesa(); const b = await mesa(); const c = await mesa();
  const sa = await sesionId(await entra(a, 'A'));
  const sc = await sesionId(await entra(c, 'C'));
  await tablesSvc.joinTable(T, sa, { tableId: b.tableId }, mozo);
  await assert.rejects(() => tablesSvc.joinTable(T, sc, { tableId: b.tableId }, mozo), (e) => e.code === 'TABLE_JOINED');
  await assert.rejects(() => tablesSvc.openSessionFromSalon(T, { tableId: b.tableId }, mozo), (e) => e.status === 409);
  await assert.rejects(() => tablesSvc.moveSession(T, sc, b.tableId, mozo), (e) => e.status === 409, 'no se pasa una cuenta a una mesa juntada');
});

test('al cerrar la cuenta, la mesa juntada queda libre y su QR abre una cuenta nueva', async () => {
  const a = await mesa(); const b = await mesa();
  const sid = await sesionId(await entra(a, 'A'));
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  await tablesSvc.closeSession(T, sid, mozo);
  const nueva = await sesionId(await entra(b, 'Nuevo'));
  assert.notEqual(nueva, sid);
  const [[t]] = await db.query('SELECT joined_to_session_id FROM tables WHERE id = ?', [b.tableId]);
  assert.equal(t.joined_to_session_id, null, 'la unión vieja se limpia al usarla');
});

test('separar: la mesa vuelve a ser independiente y los que estaban siguen en la cuenta', async () => {
  const a = await mesa(); const b = await mesa();
  const sid = await sesionId(await entra(a, 'A'));
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  await entra(b, 'B');
  await tablesSvc.unjoinTable(T, sid, { tableId: b.tableId }, mozo);
  assert.equal((await enSalon(sid)).participant_count, 2);
  assert.deepEqual((await enSalon(sid)).joined_tables, []);
  const otra = await sesionId(await entra(b, 'Otro grupo'));
  assert.notEqual(otra, sid);
  await assert.rejects(() => tablesSvc.unjoinTable(T, sid, { tableId: b.tableId }, mozo), (e) => e.status === 409, 'ya no estaba junta');
});

test('juntar y escanear la mesa a la vez: o queda junta o queda con su propia cuenta, nunca las dos', async () => {
  const a = await mesa(); const b = await mesa();
  const sid = await sesionId(await entra(a, 'A'));
  const [j, s] = await Promise.allSettled([
    tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo),
    entra(b, 'Rápido'),
  ]);
  assert.equal(s.status, 'fulfilled');
  const sb = await sesionId(s.value);
  if (j.status === 'fulfilled') assert.equal(sb, sid, 'quedó junta: el escaneo entró a la cuenta');
  else { assert.equal(j.reason.code, 'TABLE_OCCUPIED'); assert.notEqual(sb, sid); }
});

test('cambiar de mesa la cuenta principal: la juntada sigue junta', async () => {
  const a = await mesa(); const b = await mesa(); const c = await mesa();
  const sid = await sesionId(await entra(a, 'A'));
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  await tablesSvc.moveSession(T, sid, c.tableId, mozo);
  assert.equal(await sesionId(await entra(b, 'B')), sid);
});

test('mesa juntada con el primer pedido por QR: la confirmación es de toda la cuenta', async () => {
  await settingsRepo.set(T, 'tables.confirm_first_qr_order', true);
  const a = await mesa(); const b = await mesa();
  const sid = await sesionId(await entra(a, 'A'));
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  const v = await enSalon(sid);
  assert.equal(v.opened_by_kind, 'guest');
  // Juntar no confirma la cuenta (no es lo mismo que ver gente sentada).
  assert.equal(v.confirmed_at, null);
});

test('el tope de personas cuenta los lugares de las dos mesas', async () => {
  const a = await mesa(1); const b = await mesa(1);
  const sid = await sesionId(await entra(a, 'A'));
  await assert.rejects(() => entra(a, 'B'), (e) => e.code === 'TABLE_FULL');
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  await entra(b, 'B');
  await assert.rejects(() => entra(a, 'C'), (e) => e.code === 'TABLE_FULL');
});

test('juntar: valida el pedido', () => {
  const schema = require('../src/modules/tables/tables.schema');
  assert.equal(schema.joinTable.parse({ tableId: '7' }).tableId, 7);
  for (const bad of [{}, { tableId: 0 }, { tableId: 'x' }]) assert.throws(() => schema.joinTable.parse(bad));
});

// ---- Arreglos de la revisión (2026-12-21)
test('si el mozo ya había fijado las personas para hoy, juntar suma los lugares de la otra mesa', async () => {
  const a = await mesa(2); const b = await mesa(4);
  const sid = await sesionId(await entra(a, 'A'));
  await tablesSvc.setSessionPeople(T, sid, { maxPeople: 3 }, mozo);
  await tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo);
  assert.equal((await enSalon(sid)).people_max, 7, '3 + 4');
});

test('no se junta una mesa reservada', async () => {
  const a = await mesa(); const b = await mesa();
  await db.query("UPDATE tables SET status = 'RESERVED' WHERE id = ?", [b.tableId]);
  const sid = await sesionId(await entra(a, 'A'));
  await assert.rejects(() => tablesSvc.joinTable(T, sid, { tableId: b.tableId }, mozo), (e) => e.code === 'TABLE_RESERVED');
});
