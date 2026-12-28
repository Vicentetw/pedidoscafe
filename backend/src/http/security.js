const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const net = require('node:net');
const cors = require('cors');
const { config } = require('../config');
const { firebaseAuthMiddleware } = require('../auth/firebase');
const { appUserMiddleware } = require('../auth/appUserMiddleware');
const { guestRateKey } = require('../auth/sessionToken');

// Portado del sistema de asistencia (security.js), generalizado a este
// proyecto. Tres capas para las rutas del back-office / staff:
//   1. API_KEY (x-api-key)  — filtro anti-bots, NO identifica usuarios.
//   2. Firebase ID token    — identifica a la persona.
//   3. app_users            — a qué empresa pertenece y qué puede hacer.
// Las rutas bajo `publicPaths` (superficie del comensal, webhooks, health)
// pasan helmet + rate-limit + CORS pero SALTAN las 3 capas de identidad:
// por definición las llama alguien que todavía no tiene cuenta.

// Límite por minuto. Todo el local (clientes y personal) sale a internet por
// el mismo Wi-Fi, así que contar sólo por IP frenaba a todos juntos:
//   - por PERSONA: el comensal con su pase FIRMADO, el personal con su cuenta;
//   - quien no se identifica (o manda un token inventado) cuenta por conexión;
//   - y un techo por conexión para todo junto.
// En Render la conexión llega por Cloudflare: req.ip es un servidor intermedio
// que comparten clientes de cualquier local (comprobado el 2026-12-26). La del
// cliente viene en CF-Connecting-IP; Cloudflare rechaza con 403 a quien lo
// manda inventado. Fuera de Render ese encabezado no se cree.
function clientIp(req, onRender = !!process.env.RENDER) {
  const cf = onRender ? String(req.headers['cf-connecting-ip'] ?? '').trim() : '';
  const ip = (net.isIP(cf) ? cf : String(req.ip ?? '')).replace(/^::ffff:(?=\d+\.)/i, '');
  if (net.isIP(ip) !== 6) return ip;
  // IPv6: cada casa recibe una red /64 entera; contar cada dirección regalaría cupos.
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':')}::/64`;
}
const PER_MINUTE = 300;
const PER_MINUTE_CONNECTION = 1500;
const limiter = (limit, opts = {}) => rateLimit({
  windowMs: 60 * 1000,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${clientIp(req)}`,
  message: { error: 'Demasiadas solicitudes, probá de nuevo en un momento.', code: 'RATE_LIMITED' },
  ...opts,
});

function isLocalhostOrigin(origin) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

// Firma `(origin, callback)` del paquete `cors` cuando se pasa como
// opción `origin`. `origin` es el string del header Origin (o undefined
// para curl / server-to-server, que se dejan pasar). OJO: el sistema de
// asistencia pasaba acá una función `(req, callback)`, que `cors` invoca
// con el string de origen — `req.headers` daba undefined y terminaba
// permitiendo TODO. Acá se corrige.
function corsOriginCheck(origin, callback) {
  if (!origin) return callback(null, true);
  const allowLocal =
    isLocalhostOrigin(origin) && config.corsOrigins.some((o) => /localhost|127\.0\.0\.1/.test(o));
  if (config.corsOrigins.includes(origin) || allowLocal) return callback(null, true);
  return callback(new Error(`CORS: origen no permitido (${origin})`));
}

function apiKeyMiddleware(req, res, next) {
  if (!config.apiKey) return next(); // sin API_KEY configurada, no se exige (dev)
  const headerKey = req.headers['x-api-key'];
  const bearer = req.headers['authorization'];
  if (headerKey === config.apiKey || bearer === `Bearer ${config.apiKey}`) return next();
  return res.status(401).json({ error: 'No autorizado.', code: 'UNAUTHORIZED' });
}

// Bug real del sistema de asistencia: un startsWith ingenuo hacía que
// '/api/publicidad' matcheara el prefijo público '/api/public'. Se exige
// que después del prefijo venga '/' o termine ahí.
function isPublicPath(req, publicPaths) {
  return publicPaths.some((p) => req.path === p || req.path.startsWith(p + '/'));
}

function applySecurity(app, { publicPaths = [] } = {}) {
  const isPublic = (req) => isPublicPath(req, publicPaths);
  app.disable('x-powered-by');
  // Detrás de UN proxy (Render/Railway/Fly ponen exactamente uno). No usar
  // 'true': permitiría falsificar X-Forwarded-For y saltear el rate-limit.
  app.set('trust proxy', 1);

  app.use(helmet());
  // CORS antes del límite: las consultas previas del navegador (OPTIONS) no
  // gastan cupo, y la pantalla puede leer el aviso de «demasiadas solicitudes».
  app.use(cors({ origin: corsOriginCheck, optionsSuccessStatus: 200 }));
  app.use(limiter(PER_MINUTE_CONNECTION, { standardHeaders: false }));
  app.use(limiter(PER_MINUTE, {
    skip: (req) => !isPublic(req), // el personal, más abajo: recién ahí se sabe quién es
    keyGenerator: (req) => guestRateKey(req) ?? `ip:${clientIp(req)}`,
  }));

  const gate = (mw) => (req, res, next) => (isPublic(req) ? next() : mw(req, res, next));
  app.use(gate(apiKeyMiddleware));
  app.use(gate(firebaseAuthMiddleware));
  app.use(gate(limiter(PER_MINUTE, { keyGenerator: (req) => (req.user?.uid ? `staff:${req.user.uid}` : `ip:${clientIp(req)}`) })));
  app.use(gate(appUserMiddleware));
}

module.exports = { clientIp, applySecurity, corsOriginCheck, isPublicPath, apiKeyMiddleware };
