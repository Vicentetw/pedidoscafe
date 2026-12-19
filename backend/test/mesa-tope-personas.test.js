// Tope de personas por mesa (KNOWN_ISSUES 5.31 #1, pedido del dueño
// 2026-12-18). Por QR entran como mucho los «Lugares» de la mesa, o lo que
// el mozo habilitó para hoy (table_sessions.max_people). El que llega con la
// mesa llena espera: al mozo le suena «Mesa X llena: alguien quiere sumarse»
// y con «+ Sumar 1 lugar» lo deja entrar. El mozo siempre puede anotar gente.
require('../src/config');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const schema = require('../src/modules/tables/tables.schema');
const waiterCalls = require('../src/modules/tables/waiterCalls');

const T = 998317;
const ctx = {};
let n = 0;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Tope', 'tope-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
});
beforeEach(() => { tablesSvc._resetKnocksForTests(); waiterCalls._resetForTests(); });
after(async () => { await resetTenant(T); await db.end().catch(() => {}); });

async function mesa(seats) {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code, seats) VALUES (?, ?, ?, ?)', [T, ctx.branchId, `P${n}`, seats]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  return { qr, tableId: t.insertId };
}
const entra = (m, name) => tablesSvc.startSession(m.qr, { displayName: name }, {});
const llena = (e) => { assert.equal(e.code, 'TABLE_FULL'); return true; };
async function sesionDe(m) {
  const [[s]] = await db.query("SELECT id, max_people, last_activity_at FROM table_sessions WHERE table_id = ? AND status NOT IN ('CLOSED','ABANDONED','FORCE_CLOSED')", [m.tableId]);
  return s;
}
const enSalon = async (id) => (await tablesSvc.listOpenSessions(T, ctx.branchId)).find((x) => x.id === id);

test('mesa de 2: el tercero por QR espera y al mozo le llega el aviso', async () => {
  const m = await mesa(2);
  await entra(m, 'Ana');
  await entra(m, 'Beto');
  await assert.rejects(() => entra(m, 'Caro'), llena);
  const s = await sesionDe(m);
  const v = await enSalon(s.id);
  assert.equal(v.participant_count, 2);
  assert.equal(v.people_max, 2);
  assert.ok(v.waiter_call?.full, 'el mozo ve «alguien quiere sumarse»');
  assert.equal(v.waiter_call.newGuest, false, 'no es el aviso de cuenta vieja');
  // Reintentar no suma gente ni cambia nada.
  await assert.rejects(() => entra(m, 'Caro'), llena);
  assert.equal((await enSalon(s.id)).participant_count, 2);
});

test('«+ Sumar 1 lugar»: entra el que esperaba y se apaga el aviso', async () => {
  const m = await mesa(2);
  await entra(m, 'Ana'); await entra(m, 'Beto');
  await assert.rejects(() => entra(m, 'Caro'), llena);
  const s = await sesionDe(m);
  await tablesSvc.setSessionPeople(T, s.id, { maxPeople: 3 }, {});
  assert.equal((await enSalon(s.id)).waiter_call, null, 'el aviso se apaga');
  await entra(m, 'Caro');
  await assert.rejects(() => entra(m, 'Dani'), llena);
});

test('el mozo habilita la mesa para 15 hoy; al liberarla vuelve a sus lugares', async () => {
  const m = await mesa(4);
  await entra(m, 'P1');
  const s = await sesionDe(m);
  await tablesSvc.setSessionPeople(T, s.id, { maxPeople: 15 }, {});
  const after = await sesionDe(m);
  assert.equal(after.max_people, 15);
  assert.equal(String(after.last_activity_at), String(s.last_activity_at), 'cambiar el tope no cuenta como actividad');
  for (let i = 2; i <= 15; i += 1) await entra(m, `P${i}`);
  await assert.rejects(() => entra(m, 'P16'), llena);
  await tablesSvc.closeSession(T, s.id, { actorId: null, req: {} });
  await entra(m, 'Nuevo');
  assert.equal((await sesionDe(m)).max_people, null, 'la cuenta nueva usa los lugares de la mesa');
  assert.equal((await enSalon((await sesionDe(m)).id)).people_max, 4);
});

test('no se puede bajar el tope por debajo de los que ya están', async () => {
  const m = await mesa(4);
  await entra(m, 'A'); await entra(m, 'B'); await entra(m, 'C');
  const s = await sesionDe(m);
  await assert.rejects(() => tablesSvc.setSessionPeople(T, s.id, { maxPeople: 2 }, {}), (e) => e.code === 'PEOPLE_BELOW_PRESENT');
});

test('desde el celular tampoco se anota a alguien más con la mesa llena', async () => {
  const m = await mesa(1);
  const r = await entra(m, 'Solo');
  const s = await sesionDe(m);
  const [[p]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [r.participant.id]);
  const scope = { tenantId: T, branchId: ctx.branchId, sessionId: s.id, participantId: p.id };
  await assert.rejects(() => tablesSvc.addGuestParticipant(scope, { displayName: 'Amigo' }), llena);
});

test('quien se fue libera su lugar', async () => {
  const m = await mesa(1);
  const r = await entra(m, 'Uno');
  await db.query('UPDATE session_participants SET left_at = CURRENT_TIMESTAMP WHERE public_id = ?', [r.participant.id]);
  await entra(m, 'Dos');
});

test('el tope que manda el mozo: entre 1 y 99', () => {
  assert.equal(schema.setSessionPeople.parse({ maxPeople: '15' }).maxPeople, 15);
  for (const bad of [0, 100, -1, 'x', null]) assert.throws(() => schema.setSessionPeople.parse({ maxPeople: bad }));
});

// ---- Arreglos de la revisión independiente (2026-12-18)
async function scopeDe(m, r) {
  const s = await sesionDe(m);
  const [[p]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [r.participant.id]);
  return { tenantId: T, branchId: ctx.branchId, sessionId: s.id, participantId: p.id };
}

test('los de la mesa no ven el aviso de mesa llena como si hubieran llamado; su llamado real lo reemplaza', async () => {
  const m = await mesa(1);
  const r = await entra(m, 'Ana');
  await assert.rejects(() => entra(m, 'Beto'), llena);
  const scope = await scopeDe(m, r);
  assert.equal((await tablesSvc.getGuestSession(scope)).waiterCall, null);
  const c = await tablesSvc.callWaiter(scope);
  assert.equal(c.already, false, 'el llamado de Ana suena');
  const v = await enSalon(scope.sessionId);
  assert.equal(v.waiter_call.full, false);
  assert.equal(v.waiter_call.by, 'Ana');
});

test('«Ya voy» sobre el aviso de mesa llena: el próximo intento vuelve a avisar', async () => {
  const m = await mesa(1);
  await entra(m, 'Ana');
  await assert.rejects(() => entra(m, 'Beto'), llena);
  const s = await sesionDe(m);
  await tablesSvc.clearWaiterCall(T, s.id, { appUser: null });
  await assert.rejects(() => entra(m, 'Beto'), llena);
  assert.ok((await enSalon(s.id)).waiter_call?.full, 'vuelve a sonar');
});

test('«+ Sumar 1 lugar» suma sobre el tope actual (un aviso viejo no baja el tope)', async () => {
  const m = await mesa(2);
  await entra(m, 'A');
  const s = await sesionDe(m);
  await tablesSvc.setSessionPeople(T, s.id, { maxPeople: 15 }, {});
  const r = await tablesSvc.setSessionPeople(T, s.id, { add: 1 }, {});
  assert.equal(r.maxPeople, 16);
  assert.equal(schema.setSessionPeople.parse({ add: 1 }).add, 1);
  assert.throws(() => schema.setSessionPeople.parse({}));
  assert.throws(() => schema.setSessionPeople.parse({ add: 5 }));
});

test('quien vuelve con su llave entra aunque la mesa esté llena', async () => {
  const m = await mesa(1);
  const r = await entra(m, 'Ana');
  const again = await tablesSvc.startSession(m.qr, { displayName: '', claimKey: r.claimKey }, {});
  assert.equal(again.participant.id, r.participant.id);
});

test('otra empresa no puede cambiar el tope', async () => {
  const m = await mesa(2);
  await entra(m, 'A');
  const s = await sesionDe(m);
  await assert.rejects(() => tablesSvc.setSessionPeople(T + 1, s.id, { maxPeople: 9 }, {}), (e) => e.status === 404 || e.code === 'NOT_FOUND');
});
