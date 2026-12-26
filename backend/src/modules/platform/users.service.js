const admin = require('firebase-admin');
const pool = require('../../db');
const repo = require('./users.repository');
const roleRepo = require('./roles.repository');
const branchRepo = require('./branches.repository');
const { withTransaction } = require('../../withTransaction');
const { NotFoundError, ConflictError, DomainError, ValidationError } = require('../../errors');
const { initFirebaseAdmin, isFirebaseReady } = require('../../auth/firebase');
const { writeAudit } = require('../../audit/audit');
const { assertCanGrantRole, missingPermissions } = require('./grantGuard');
const { resolveTenantId } = require('../../auth/appUserMiddleware');

// Perfil del usuario actual — lo consume el frontend (current-user.ts) para
// saber qué mostrar. Permisos ya resueltos (roles UNION overrides).
async function getMe(req) {
  if (!req.appUser) throw new NotFoundError('No hay un perfil asociado a tu sesión.');
  let tenantSlug = null;
  let tenantName = null;
  if (req.appUser.tenantId) {
    const [[t]] = await pool.query(`SELECT slug, name FROM tenants WHERE id = :id`, { id: req.appUser.tenantId });
    tenantSlug = t ? t.slug : null;
    tenantName = t ? t.name : null;
  } else if (req.appUser.isSuperadmin && resolveTenantId(req) != null) {
    // Superadmin con empresa elegida (?tenantId=): sólo el slug, para que las
    // pantallas que cargan el menú (Mostrador, pedido del mozo) funcionen.
    // tenantId/tenantName siguen en null: el superadmin no tiene empresa propia.
    const [[t]] = await pool.query(`SELECT slug FROM tenants WHERE id = :id`, { id: resolveTenantId(req) });
    tenantSlug = t ? t.slug : null;
  }
  // Zona horaria para mostrar horas: la de su sucursal (o la primera de la
  // empresa). La base guarda en UTC; la pantalla convierte (2026-12-11).
  let timeZone = 'America/Argentina/Buenos_Aires';
  const tz = req.appUser.tenantId ?? resolveTenantId(req);
  if (tz) {
    const [[b]] = await pool.query(
      `SELECT timezone FROM branches WHERE tenant_id = :tid AND deleted_at IS NULL
        ORDER BY (id = :bid) DESC, id LIMIT 1`,
      { tid: tz, bid: req.appUser.defaultBranchId ?? 0 }
    );
    if (b?.timezone) timeZone = b.timezone;
  }
  return {
    id: req.appUser.id,
    timeZone,
    email: req.appUser.email,
    displayName: req.appUser.displayName,
    tenantId: req.appUser.tenantId,
    tenantSlug,
    tenantName,
    defaultBranchId: req.appUser.defaultBranchId,
    isSuperadmin: req.appUser.isSuperadmin,
    onlinePayment: tz ? await require('../payments/onlinePayments').isAvailable(tz) : false,
    permissions: [...req.appUser.permissions].sort(),
  };
}

async function listUsers(tenantId) {
  return repo.listByTenant(tenantId);
}

async function ensureFirebase() {
  if (isFirebaseReady()) return;
  initFirebaseAdmin();
  if (!isFirebaseReady()) {
    throw new DomainError('Falta configurar Firebase Admin en el backend para gestionar usuarios.', {
      status: 503,
      code: 'FIREBASE_NOT_CONFIGURED',
    });
  }
}

async function validateRoles(tenantId, roles, req) {
  for (const r of roles) {
    const role = await roleRepo.findAssignable(tenantId, r.roleId);
    if (!role) throw new ValidationError(`El rol ${r.roleId} no existe o no se puede asignar en tu empresa.`);
    assertCanGrantRole(req, role, await roleRepo.permissionsOfRole(role.id));
    if (r.branchId != null && !(await branchRepo.findById(tenantId, r.branchId))) {
      throw new ValidationError(`La sucursal ${r.branchId} no existe en tu empresa.`);
    }
  }
}

async function assertOutranksUser(tenantId, id, req) {
  const current = (await repo.listByTenant(tenantId)).find((u) => u.id === id);
  const perms = [];
  for (const r of current?.roles || []) perms.push(...(await roleRepo.permissionsOfRole(r.roleId)));
  if (missingPermissions(req, perms).length) {
    throw new DomainError('Esta persona tiene permisos que vos no tenés: sólo la puede modificar alguien con más permisos.', { status: 403, code: 'FORBIDDEN' });
  }
}

async function firebaseUidOf(id) {
  const [[row]] = await pool.query(`SELECT firebase_uid FROM app_users WHERE id = :id`, { id });
  return row ? row.firebase_uid : null;
}

async function inviteUser(tenantId, input, req) {
  await ensureFirebase();
  if (await repo.findByEmailAnyTenant(input.email)) {
    throw new ConflictError('Ese email ya tiene una cuenta en el sistema.');
  }
  await validateRoles(tenantId, input.roles, req);

  let fbUser;
  try {
    fbUser = await admin.auth().getUserByEmail(input.email);
  } catch (err) {
    if (err.code !== 'auth/user-not-found') throw err;
    fbUser = await admin.auth().createUser({
      email: input.email,
      password: Math.random().toString(36).slice(-12) + 'A1!',
    });
  }

  const id = await withTransaction(async (conn) => {
    const newId = await repo.insert(
      {
        firebaseUid: fbUser.uid,
        email: input.email,
        displayName: input.displayName,
        tenantId,
        defaultBranchId: input.defaultBranchId,
      },
      conn
    );
    await repo.setRoles(newId, input.roles, conn);
    return newId;
  });

  // Sin infraestructura de mail propia: el link se le muestra a quien invita.
  let resetLink = null;
  try {
    resetLink = await admin.auth().generatePasswordResetLink(input.email);
  } catch {
    /* null no es fatal */
  }

  await writeAudit({
    req,
    tenantId,
    entityType: 'app_user',
    entityId: id,
    action: 'invite',
    after: { email: input.email, roles: input.roles },
  });
  const created = await repo.findInTenant(tenantId, id);
  return { ...created, resetLink };
}

async function updateUser(tenantId, id, patch, req) {
  const before = await repo.findInTenant(tenantId, id);
  if (!before) throw new NotFoundError('Ese usuario no existe en tu empresa.');
  if (before.is_superadmin) {
    throw new DomainError('No se puede editar al operador de la plataforma desde acá.', { status: 403, code: 'FORBIDDEN' });
  }
  // Nadie se cambia sus propios roles ni se da de baja a sí mismo (podría
  // subirse permisos o quedar afuera). El nombre propio sí.
  if (req?.appUser?.id === id && (patch.roles || patch.status)) {
    throw new DomainError('No podés cambiar tus propios roles ni darte de baja. Pedíselo a otro administrador.', { status: 403, code: 'FORBIDDEN' });
  }
  // Tampoco se toca (roles ni alta/baja) a alguien con más permisos que uno:
  // un administrador no da de baja al dueño ni le cambia el rol.
  if (patch.roles || patch.status) await assertOutranksUser(tenantId, id, req);
  // "Cambiar nombre" (2026-12-07): el nombre sale en "Cobró" y "Mozo", así que
  // tampoco se le cambia a alguien con más permisos (el propio, siempre).
  else if (patch.displayName !== undefined && req?.appUser?.id !== id) await assertOutranksUser(tenantId, id, req);
  if (patch.roles) await validateRoles(tenantId, patch.roles, req);
  if (patch.defaultBranchId != null && !(await branchRepo.findById(tenantId, patch.defaultBranchId))) {
    throw new ValidationError('Esa sucursal no existe en tu empresa.');
  }

  await withTransaction(async (conn) => {
    await repo.update(tenantId, id, patch, conn);
    if (patch.roles) await repo.setRoles(id, patch.roles, conn);
  });

  // Reflejar el alta/baja en Firebase (habilita/deshabilita el login).
  if (patch.status === 'disabled' || patch.status === 'active') {
    try {
      const uid = await firebaseUidOf(id);
      if (uid && isFirebaseReady()) {
        await admin.auth().updateUser(uid, { disabled: patch.status === 'disabled' });
      }
    } catch {
      /* Firebase puede no estar configurado en dev; el status local ya se guardó */
    }
  }

  await writeAudit({ req, tenantId, entityType: 'app_user', entityId: id, action: 'update', before, after: patch });
  return repo.findInTenant(tenantId, id);
}

module.exports = { getMe, listUsers, inviteUser, updateUser };
