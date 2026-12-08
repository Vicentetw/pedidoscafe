// Alta y edición de personal: nadie puede dar más permisos de los que tiene.
// Bug (2026-12-03, encontrado antes de hacer la pantalla de Usuarios):
// `validateRoles` aceptaba CUALQUIER rol de sistema. Un "Administrador
// general" (staff:manage, sin payments:manage_mp_credentials) podía
// asignarse "Dueño" o dar "Superadmin de plataforma"; y cualquiera podía
// sacarse sus propios roles y quedar afuera.
require('../src/config');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { resetTenant } = require('./helpers/db');
const usersSvc = require('../src/modules/platform/users.service');

const T = 998955;
const ids = {};
const roleId = async (code) => (await db.query('SELECT id FROM roles WHERE tenant_id IS NULL AND code = ?', [code]))[0][0].id;
const permsOf = async (code) => new Set((await db.query(
  'SELECT rp.permission FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.tenant_id IS NULL AND r.code = ?', [code]
))[0].map((r) => r.permission));
// req mínimo como lo deja appUserMiddleware.
const reqAs = async (userId, roleCode) => ({ appUser: { id: userId, tenantId: T, isSuperadmin: false, permissions: await permsOf(roleCode) } });
const rolesOf = async (userId) => (await db.query(
  'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.app_user_id = ? ORDER BY r.code', [userId]
))[0].map((r) => r.code);

async function cleanup() {
  await db.query('DELETE FROM user_roles WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM user_permissions WHERE app_user_id IN (SELECT id FROM app_users WHERE tenant_id = ?)', [T]);
  await db.query('DELETE FROM app_users WHERE tenant_id = ?', [T]);
  await resetTenant(T);
}

before(async () => {
  await cleanup();
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Personal', 'personal-escalada-test']);
  for (const [key, role] of [['owner', 'owner'], ['admin', 'admin_general'], ['mozo', 'mozo']]) {
    const [u] = await db.query(
      "INSERT INTO app_users (firebase_uid, email, tenant_id, status) VALUES (?, ?, ?, 'active')",
      [`esc-${key}`, `${key}@escalada.test`, T]
    );
    ids[key] = u.insertId;
    await db.query('INSERT INTO user_roles (app_user_id, role_id, branch_id) VALUES (?, ?, NULL)', [u.insertId, await roleId(role)]);
  }
});

after(async () => {
  await cleanup();
  await db.end().catch(() => {});
});

const forbidden = (e) => { assert.equal(e.status, 403); return true; };

test('un administrador general no puede dar el rol Dueño (tiene permisos que él no tiene)', async () => {
  const req = await reqAs(ids.admin, 'admin_general');
  await assert.rejects(
    async () => usersSvc.updateUser(T, ids.mozo, { roles: [{ roleId: await roleId('owner') }] }, req),
    forbidden
  );
  assert.deepEqual(await rolesOf(ids.mozo), ['mozo'], 'no cambió nada');
});

test('el rol de superadmin de plataforma no se asigna desde una empresa, ni siquiera el dueño', async () => {
  const req = await reqAs(ids.owner, 'owner');
  await assert.rejects(
    async () => usersSvc.updateUser(T, ids.mozo, { roles: [{ roleId: await roleId('platform_superadmin') }] }, req),
    forbidden
  );
});

test('nadie se cambia sus propios roles ni se da de baja a sí mismo', async () => {
  const req = await reqAs(ids.admin, 'admin_general');
  await assert.rejects(async () => usersSvc.updateUser(T, ids.admin, { roles: [{ roleId: await roleId('owner') }] }, req), forbidden);
  await assert.rejects(async () => usersSvc.updateUser(T, ids.admin, { status: 'disabled' }, req), forbidden);
  assert.deepEqual(await rolesOf(ids.admin), ['admin_general']);
});

test('se sigue pudiendo lo normal: el dueño cambia el rol de un mozo y el admin general da roles menores', async () => {
  const owner = await reqAs(ids.owner, 'owner');
  await usersSvc.updateUser(T, ids.mozo, { roles: [{ roleId: await roleId('cajero') }] }, owner);
  assert.deepEqual(await rolesOf(ids.mozo), ['cajero']);
  const admin = await reqAs(ids.admin, 'admin_general');
  await usersSvc.updateUser(T, ids.mozo, { roles: [{ roleId: await roleId('mozo') }], displayName: 'Juan' }, admin);
  assert.deepEqual(await rolesOf(ids.mozo), ['mozo']);
  // Editar el nombre propio sí se puede.
  await usersSvc.updateUser(T, ids.admin, { displayName: 'Admin' }, admin);
});

test('roles propios: no se crean ni editan con permisos que uno no tiene', async () => {
  const { assertCanGrantPermissions, missingPermissions } = require('../src/modules/platform/grantGuard');
  const admin = await reqAs(ids.admin, 'admin_general');
  assert.throws(() => assertCanGrantPermissions(admin, ['orders:view', 'payments:manage_mp_credentials']), forbidden);
  assert.deepEqual(missingPermissions(admin, ['orders:view', 'payments:manage_mp_credentials']), ['payments:manage_mp_credentials']);
  assert.doesNotThrow(() => assertCanGrantPermissions(admin, ['orders:view', 'kitchen:view']));
  // El superadmin de plataforma no tiene límite.
  assert.doesNotThrow(() => assertCanGrantPermissions({ appUser: { isSuperadmin: true, permissions: new Set() } }, ['payments:manage_mp_credentials']));
});

test('un administrador general no da de baja al dueño ni le cambia el rol', async () => {
  const admin = await reqAs(ids.admin, 'admin_general');
  await assert.rejects(async () => usersSvc.updateUser(T, ids.owner, { status: 'disabled' }, admin), forbidden);
  await assert.rejects(async () => usersSvc.updateUser(T, ids.owner, { roles: [{ roleId: await roleId('mozo') }] }, admin), forbidden);
  const [[o]] = await db.query('SELECT status FROM app_users WHERE id = ?', [ids.owner]);
  assert.equal(o.status, 'active');
  assert.deepEqual(await rolesOf(ids.owner), ['owner']);
  // Al revés sí: el dueño puede dar de baja y reactivar al administrador.
  const owner = await reqAs(ids.owner, 'owner');
  await usersSvc.updateUser(T, ids.admin, { status: 'disabled' }, owner);
  await usersSvc.updateUser(T, ids.admin, { status: 'active' }, owner);
});

// "Cambiar nombre" (2026-12-07): el nombre sale en "Cobró" (Caja) y "Mozo" (Salón).
const nameOf = async (id) => (await db.query('SELECT display_name FROM app_users WHERE id = ?', [id]))[0][0].display_name;

test('cambiar nombre: el dueño le pone nombre a un mozo y cada uno se cambia el suyo', async () => {
  await usersSvc.updateUser(T, ids.mozo, { displayName: 'Juan' }, await reqAs(ids.owner, 'owner'));
  assert.equal(await nameOf(ids.mozo), 'Juan');
  await usersSvc.updateUser(T, ids.mozo, { displayName: 'Juancito' }, await reqAs(ids.mozo, 'mozo'));
  assert.equal(await nameOf(ids.mozo), 'Juancito');
  assert.deepEqual(await rolesOf(ids.mozo), ['mozo'], 'cambiar el nombre no toca los roles');
});

test('cambiar nombre: un administrador general no le cambia el nombre al dueño', async () => {
  const before = await nameOf(ids.owner);
  await assert.rejects(async () => usersSvc.updateUser(T, ids.owner, { displayName: 'Otro' }, await reqAs(ids.admin, 'admin_general')), forbidden);
  assert.equal(await nameOf(ids.owner), before);
});
