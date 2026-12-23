// Hub de Server-Sent Events. El backend empuja a las conexiones filtrando
// por tenant/branch y por topic (orders, kitchen, stock, session, menu).
// Alcanza para lo que la arquitectura v1 necesita en tiempo real (todo
// server→cliente). WebSocket recién si aparece algo bidireccional.
//
// Aislado a propósito en un solo archivo: si a futuro esto escala mal
// (miles de conexiones), se reemplaza por WS + Redis pub/sub sin tocar
// los services — que solo llaman a publish().
const { logger } = require('../logger');
const { resolveTenantId } = require('../auth/appUserMiddleware');

/** @type {Set<{ res: import('http').ServerResponse, tenantId: number, branchId: number|null, topics: Set<string>, sessionPublicId?: string, orderPublicId?: string }>} */
const clients = new Set();

// Tema del stream del personal → permisos que lo habilitan (alcanza uno).
// 'payments' incluye tables:view porque el Salón refresca el saldo de la
// mesa con esos avisos. payment_approved lleva mesa, monto y saldo (lo mismo
// que ya ve el Salón), nunca datos del pagador ni de la tarjeta (5.39).
const TOPIC_PERMISSIONS = {
  orders: ['orders:view', 'kitchen:view', 'tables:view'],
  kitchen: ['kitchen:view', 'orders:view'],
  tables: ['tables:view'],
  session: ['tables:view', 'orders:view'],
  payments: ['payments:view', 'payments:charge', 'cash:view', 'tables:view'],
  menu: ['catalog:view', 'orders:view', 'orders:create'],
  stock: ['inventory:view'],
  order_tracking: ['orders:view', 'devices:view'],
};

function allowedTopics(appUser) {
  const out = new Set();
  for (const [topic, perms] of Object.entries(TOPIC_PERMISSIONS)) {
    if (appUser.isSuperadmin || perms.some((p) => appUser.permissions?.has(p))) out.add(topic);
  }
  return out;
}

function handleStream(req, res) {
  // Scope obligatorio: un staff sólo escucha su tenant (y opcionalmente su
  // branch). El comensal escuchará su sesión (se suma en la Fase 3).
  // El superadmin no tiene empresa propia: escucha la que eligió
  // (?tenantId=, igual que el resto de las rutas). Antes quedaba con
  // tenantId null y no le llegaba ningún evento.
  const tenantId = resolveTenantId(req);
  if (tenantId == null) {
    return res.status(req.appUser ? 400 : 401).json(req.appUser
      ? { error: 'Primero elegí con qué empresa trabajar (menú → Empresas).', code: 'TENANT_REQUIRED' }
      : { error: 'Necesitás iniciar sesión.', code: 'UNAUTHORIZED' });
  }
  // R7: cada tema llega sólo a quien tiene un permiso que lo justifica. Lo
  // pedido por ?topics= se recorta a lo permitido (nunca lo amplía).
  const allowed = allowedTopics(req.appUser);
  if (!allowed.size) {
    return res.status(403).json({ error: 'Tu usuario no tiene permiso para recibir avisos en vivo.', code: 'FORBIDDEN' });
  }
  const asked = String(req.query.topics || '').split(',').map((s) => s.trim()).filter(Boolean);
  const topics = new Set(asked.length ? asked.filter((t) => allowed.has(t)) : allowed);
  if (!topics.size) {
    return res.status(403).json({ error: 'No tenés permiso para esos avisos.', code: 'FORBIDDEN' });
  }
  // Quien tiene sucursal asignada escucha sólo la suya (igual que lo que ya
  // pide la app); el que no tiene, elige por la query como antes.
  const own = req.appUser.isSuperadmin ? null : req.appUser.defaultBranchId ?? null;
  const branchId = own != null ? Number(own) : req.query.branchId ? Number(req.query.branchId) : null;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  const client = { res, tenantId, branchId, topics };
  clients.add(client);
  req.log?.info('sse_connect', { tenantId, branchId, topics: [...topics], total: clients.size });

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(keepAlive);
    clients.delete(client);
  });
}

// Conexión SSE de un COMENSAL — acotada a su sesión de mesa. El scope sale
// del table_session_token (req.tableSession), nunca de la query.
function handleGuestStream(req, res) {
  const ts = req.tableSession;
  if (!ts) return res.status(401).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const client = {
    res,
    tenantId: ts.tenantId,
    branchId: ts.branchId,
    topics: new Set(['session']),
    sessionPublicId: ts.sessionPublicId,
  };
  clients.add(client);
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(keepAlive);
    clients.delete(client);
  });
}

// Conexión SSE de seguimiento de UN pedido — sin login (Fase 13, modo
// mostrador). El scope sale del public_id del pedido, resuelto por la ruta
// pública ANTES de llegar acá (req.orderTracking), nunca de la query.
function handleOrderTrackingStream(req, res) {
  const t = req.orderTracking;
  if (!t) return res.status(401).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const client = { res, tenantId: t.tenantId, branchId: null, topics: new Set(['order_tracking']), orderPublicId: t.orderPublicId };
  clients.add(client);
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(keepAlive);
    clients.delete(client);
  });
}

/**
 * Empuja un evento a las conexiones que correspondan.
 * @param {{ tenantId: number, branchId?: number|null, topic: string, event: string, data: any }} msg
 */
// Sólo para pruebas: ver qué se publicó sin abrir conexiones.
const taps = new Set();
function _tap(fn) { taps.add(fn); return () => taps.delete(fn); }

function publish({ tenantId, branchId = null, topic, event, data }) {
  for (const t of taps) { try { t({ tenantId, branchId, topic, event, data }); } catch { /* prueba */ } }
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  let sent = 0;
  for (const c of clients) {
    if (c.tenantId !== tenantId) continue;
    if (c.branchId != null && branchId != null && c.branchId !== branchId) continue;
    if (c.topics.size && !c.topics.has(topic)) continue;
    // Un comensal sólo recibe eventos de SU sesión.
    if (c.sessionPublicId && (topic !== 'session' || data?.sessionId !== c.sessionPublicId)) continue;
    // Igual, pero para el seguimiento público de UN pedido (Fase 13).
    if (c.orderPublicId && (topic !== 'order_tracking' || data?.orderPublicId !== c.orderPublicId)) continue;
    try {
      c.res.write(payload);
      sent++;
    } catch {
      clients.delete(c);
    }
  }
  return sent;
}

function connectionCount() {
  return clients.size;
}

// Cierra todo (tests / shutdown ordenado).
function closeAll() {
  for (const c of clients) {
    try {
      c.res.end();
    } catch {
      /* noop */
    }
  }
  clients.clear();
  logger.info('sse_closed_all');
}

module.exports = { handleStream, handleGuestStream, handleOrderTrackingStream, publish, connectionCount, closeAll, _tap };
