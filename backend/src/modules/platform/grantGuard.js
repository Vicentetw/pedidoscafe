const { ForbiddenError } = require('../../errors');

// Nadie da más permisos de los que tiene (falla de seguridad encontrada el
// 2026-12-03 al preparar la pantalla de Usuarios). Lo usan el alta/edición
// de personal (users.service) y la creación/edición de roles propios
// (roles.routes). El superadmin de plataforma queda libre.
// Sin req.appUser (llamadas internas, seeds) no hay actor que limitar:
// las rutas siempre lo tienen, porque requirePermission corta antes.

const PLATFORM_ROLE_CODES = new Set(['platform_superadmin']);

function missingPermissions(req, permissions) {
  const actor = req && req.appUser;
  if (!actor || actor.isSuperadmin) return [];
  return [...new Set(permissions)].filter((p) => !actor.permissions.has(p));
}

function assertCanGrantPermissions(req, permissions) {
  const missing = missingPermissions(req, permissions);
  if (missing.length) {
    throw new ForbiddenError('No podés dar permisos que vos no tenés.', { missing });
  }
}

// `role` = fila de roles (code, is_system); `permissions` = los del rol.
function assertCanGrantRole(req, role, permissions) {
  if (role.is_system && PLATFORM_ROLE_CODES.has(role.code)) {
    throw new ForbiddenError('Ese rol es sólo del operador de la plataforma; no se asigna desde una empresa.');
  }
  assertCanGrantPermissions(req, permissions);
}

module.exports = { missingPermissions, assertCanGrantPermissions, assertCanGrantRole };
