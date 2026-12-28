const jwt = require('jsonwebtoken');
const { config } = require('../config');
const { UnauthorizedError, NotFoundError, ConflictError } = require('../errors');
const tablesRepo = require('../modules/tables/tables.repository');
const { TERMINAL } = require('../modules/tables/tableSession.stateMachine');

// table_session_token — el "pase" del comensal. Lo EMITE el backend tras
// validar el QR (Fase 3). El comensal no tiene app_user: su scope
// (tenant / branch / mesa / participante) sale de los claims firmados de
// ESTE token, nunca del body ni de la query (seguridad QR, ARQUITECTURA_V1 §15).
//
// Este módulo ya queda listo para la Fase 3; en la Fase 1 sólo se usa en
// tests unitarios de firmado/verificación.

const ISSUER = 'pedidoscofee';
const AUDIENCE = 'table-session';

// Escrituras que el comensal puede hacer aunque su acceso haya vencido por
// inactividad: pedir ayuda y pedir la cuenta. Comparación EXACTA (nunca
// startsWith): una ruta parecida no queda exceptuada.
const IDLE_EXEMPT = new Set(['/api/session/call-waiter', '/api/session/request-bill']);

/**
 * @param {{ sessionId:number, sessionPublicId:string, tenantId:number, branchId:number, tableId:number, participantId:number }} claims
 */
function issueTableSessionToken(claims) {
  return jwt.sign(
    {
      sid: claims.sessionId,
      spid: claims.sessionPublicId,
      tid: claims.tenantId,
      bid: claims.branchId,
      tbl: claims.tableId,
      pid: claims.participantId,
    },
    config.sessionToken.secret,
    {
      issuer: ISSUER,
      audience: AUDIENCE,
      expiresIn: `${config.sessionToken.ttlHours}h`,
    }
  );
}

// Invitación a la mesa (pedido del dueño 2026-12-06): el link de "📤 Invitar"
// ya no es el QR fijo de la mesa sino un pase que sirve SÓLO para la cuenta
// de hoy (sid) y vence a los `minutes` minutos o cuando la mesa se cierra,
// lo que pase primero. No lleva el token del QR: quien lo recibe no puede
// volver a entrar a la mesa otro día.
const INVITE_AUDIENCE = 'table-invite';
function issueInviteToken({ tenantId, tableId, sessionId }, minutes) {
  return jwt.sign({ tid: tenantId, tbl: tableId, sid: sessionId }, config.sessionToken.secret, {
    issuer: ISSUER, audience: INVITE_AUDIENCE, expiresIn: Math.round(minutes * 60),
  });
}
/** Devuelve { tenantId, tableId, sessionId } o tira ConflictError (INVITE_EXPIRED / INVITE_INVALID). */
function verifyInviteToken(token) {
  try {
    const p = jwt.verify(token, config.sessionToken.secret, { issuer: ISSUER, audience: INVITE_AUDIENCE });
    return { tenantId: p.tid, tableId: p.tbl, sessionId: p.sid };
  } catch (err) {
    if (err && err.name === 'TokenExpiredError') {
      throw new ConflictError('Esta invitación venció. Pedile a alguien de la mesa un link nuevo, o escaneá el código QR de la mesa.', { code: 'INVITE_EXPIRED' });
    }
    throw new ConflictError('Esta invitación no es válida. Pedile a alguien de la mesa un link nuevo.', { code: 'INVITE_INVALID' });
  }
}

// Llave de "soy yo" (5.15, 2026-12-10): se le da a cada celular al entrar a
// la mesa y la guarda ese celular. Volver a entrar con el mismo nombre
// recupera a esa persona SÓLO si se presenta esta llave (mismo celular):
// sin registro, sin tabla nueva. Desde otro celular entra como "Ana 2".
const CLAIM_AUDIENCE = 'table-claim';
function issueClaimKey({ tenantId, sessionId, participantId }) {
  return jwt.sign({ tid: tenantId, sid: sessionId, pid: participantId }, config.sessionToken.secret, {
    issuer: ISSUER, audience: CLAIM_AUDIENCE, expiresIn: `${Math.max(12, config.sessionToken.ttlHours)}h`,
  });
}
/** De qué persona de ESA mesa y empresa es la llave (id), o null. */
function claimKeyPerson(key, { tenantId, sessionId }) {
  if (!key) return null;
  try {
    const p = jwt.verify(key, config.sessionToken.secret, { issuer: ISSUER, audience: CLAIM_AUDIENCE });
    return Number(p.tid) === Number(tenantId) && Number(p.sid) === Number(sessionId) ? Number(p.pid) : null;
  } catch { return null; }
}

/** Devuelve el scope o tira UnauthorizedError. */
function verifyTableSessionToken(token) {
  try {
    const p = jwt.verify(token, config.sessionToken.secret, { issuer: ISSUER, audience: AUDIENCE });
    return {
      sessionId: p.sid,
      sessionPublicId: p.spid,
      tenantId: p.tid,
      branchId: p.bid,
      tableId: p.tbl,
      participantId: p.pid,
      issuedAt: p.iat, // segundos epoch: cuándo entró (o volvió a escanear)
    };
  } catch {
    throw new UnauthorizedError('Tu sesión de mesa venció o no es válida. Escaneá el código otra vez.');
  }
}

function requestToken(req) {
  const header = req.headers.authorization || '';
  return (header.startsWith('Bearer ') ? header.slice(7).trim() : null) ||
    (typeof req.query.access_token === 'string' ? req.query.access_token : null);
}

/** Quién es, para el límite por minuto: sólo si el pase está bien firmado. */
function guestRateKey(req) {
  const token = requestToken(req);
  if (!token) return null;
  try {
    const { tenantId, participantId } = verifyTableSessionToken(token);
    return `guest:${tenantId}:${participantId}`;
  } catch { return null; }
}

// Minutos sin movimiento tras los que el comensal tiene que volver a
// escanear para seguir pidiendo (`tables.guest_idle_minutes`, default 45).
const GUEST_IDLE_DEFAULT = 45;
async function guestIdleMinutes(tenantId, branchId) {
  const v = await require('../modules/platform/settings.repository').get(tenantId, 'tables.guest_idle_minutes', branchId);
  return Number.isInteger(v) && v > 0 ? v : GUEST_IDLE_DEFAULT;
}

// Middleware para la superficie del comensal. El token viene por
// `Authorization: Bearer`; se acepta además `?access_token=` SÓLO porque
// EventSource (SSE) no permite mandar headers.
//
// Un JWT válido no alcanza: se revalida contra la base, porque el token no se
// revoca al cerrar la mesa ni al sacar a alguien. A quien ya no está en la mesa
// se le corta todo (401: el frontend limpia el token y vuelve a pedir el
// nombre). Con la mesa terminada se corta sólo lo que escribe: lo consumido se
// puede seguir consultando.
async function tableSessionMiddleware(req, res, next) {
  // /api/session/* pasa por varios routers gateados: se valida una sola vez.
  if (req.tableSession) return next();
  const token = requestToken(req);
  if (!token) return next(new UnauthorizedError('Escaneá el código de la mesa para empezar.'));
  try {
    const scope = verifyTableSessionToken(token);
    const access = await tablesRepo.findGuestAccess(scope.tenantId, scope.sessionId, scope.participantId);
    if (!access) throw new NotFoundError('Tu sesión de mesa ya no existe.');
    if (!access.participantActive) throw new UnauthorizedError('Ya no estás en esta mesa. Escaneá el código para volver a sumarte.');
    const isWrite = !['GET', 'HEAD'].includes(req.method);
    if (TERMINAL.has(access.status) && isWrite) {
      throw new ConflictError('Esta mesa ya se cerró. Si volviste a la mesa, escaneá el código de nuevo.', { code: 'SESSION_CLOSED' });
    }
    // Acceso vencido por inactividad (pedido del dueño 2026-12-06: que el que
    // se fue no siga pidiendo a la mesa que dejó). Sólo frena lo que suma a
    // la cuenta o cambia la mesa; mirar y PAGAR siempre se puede. Llamar al
    // mozo también (2026-12-07): quien se quedó un rato con el café tiene
    // que poder pedir ayuda sin volver a escanear.
    const path = `${req.baseUrl}${req.path}`;
    if (isWrite && !path.startsWith('/api/session/payments') && !IDLE_EXEMPT.has(path)) {
      const limitMin = await guestIdleMinutes(scope.tenantId, scope.branchId);
      const sinceJoinSec = Math.max(0, Math.floor(Date.now() / 1000) - Number(scope.issuedAt || 0));
      const idleSec = access.sinceOrderSec == null ? sinceJoinSec : Math.min(sinceJoinSec, access.sinceOrderSec);
      if (limitMin && idleSec >= limitMin * 60) {
        throw new ConflictError('Pasó un rato sin que uses la mesa. Para seguir pidiendo, volvé a escanear el código QR de la mesa.', { code: 'GUEST_IDLE' });
      }
    }
    req.tableSession = scope;
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { guestRateKey, issueTableSessionToken, verifyTableSessionToken, tableSessionMiddleware, issueInviteToken, verifyInviteToken, issueClaimKey, claimKeyPerson };
