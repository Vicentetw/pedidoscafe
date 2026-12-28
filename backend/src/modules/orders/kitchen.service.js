const pool = require('../../db');
const kitchenRepo = require('./kitchen.repository');
const orderRepo = require('./orders.repository');
const branchRepo = require('../platform/branches.repository');
const { withTransaction, retryOnDeadlock } = require('../../withTransaction');
const { enqueue } = require('../../events/outbox');
const { publish } = require('../../http/sse');
const { writeAudit } = require('../../audit/audit');
const { NotFoundError, ConflictError, ValidationError } = require('../../errors');
const stockService = require('../inventory/stock.service');
const devicesService = require('../devices/devices.service');

// -------- estaciones / ruteo (setup, permiso tables:manage)
async function listStations(tenantId, branchId) {
  return kitchenRepo.listStations(tenantId, branchId);
}
async function createStation(tenantId, input, req) {
  if (!(await branchRepo.findById(tenantId, input.branchId))) throw new ValidationError('Esa sucursal no existe en tu empresa.');
  if (await kitchenRepo.findStationByCode(tenantId, input.branchId, input.code)) {
    throw new ConflictError('Ya existe una estación con ese código en esa sucursal.');
  }
  const id = await kitchenRepo.createStation(tenantId, input);
  await writeAudit({ req, tenantId, branchId: input.branchId, entityType: 'kitchen_station', entityId: id, action: 'create', after: input });
  return kitchenRepo.findStation(tenantId, id);
}
async function deleteStation(tenantId, id, req) {
  const st = await kitchenRepo.findStation(tenantId, id);
  if (!st) throw new NotFoundError('Esa estación no existe.');
  await kitchenRepo.deleteStation(tenantId, id);
  await writeAudit({ req, tenantId, branchId: st.branch_id, entityType: 'kitchen_station', entityId: id, action: 'delete', before: st });
}
async function listRouting(tenantId, branchId) {
  return kitchenRepo.listRouting(tenantId, branchId);
}
async function setRouting(tenantId, branchId, input, req) {
  if ((input.productId == null) === (input.categoryId == null)) {
    throw new ValidationError('Indicá exactamente uno: productId o categoryId.');
  }
  const st = await kitchenRepo.findStation(tenantId, input.stationId);
  if (!st || st.branch_id !== branchId) throw new ValidationError('Esa estación no pertenece a esa sucursal.');
  await kitchenRepo.upsertRouting(tenantId, branchId, input);
  await writeAudit({ req, tenantId, branchId, entityType: 'station_routing', entityId: String(input.productId ?? 'c' + input.categoryId), action: 'set', after: input });
  return kitchenRepo.listRouting(tenantId, branchId);
}
async function deleteRouting(tenantId, id, req) {
  await kitchenRepo.deleteRouting(tenantId, id);
  await writeAudit({ req, tenantId, entityType: 'station_routing', entityId: id, action: 'delete' });
}

// -------- tablero (KDS)
async function board(tenantId, branchId, filters) {
  return kitchenRepo.listBoard(tenantId, branchId, filters);
}

const FLOW = ['QUEUED', 'PREPARING', 'READY', 'DELIVERED'];
const TICKET_NEXT = { QUEUED: 'PREPARING', PREPARING: 'READY', READY: 'DELIVERED' };
const rank = (s) => FLOW.indexOf(s);
const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();
const stampFor = (s) => (s === 'PREPARING' ? { started_at: 'now' } : s === 'READY' ? { ready_at: 'now' } : s === 'DELIVERED' ? { delivered_at: 'now' } : {});

// Avanza un ticket un paso y recalcula el estado del pedido: sigue al
// ticket MENOS avanzado, moviéndose un estado por vez (las transiciones
// QUEUED→PREPARING→READY→DELIVERED son válidas consecutivas). DELIVERED
// del pedido queda bloqueado si hay verificación de edad pendiente (§28).
//
// `from` (opcional): el estado que la pantalla vio. Si el ticket ya cambió
// (doble toque, o dos tablets sobre el mismo ticket) → 409 STALE_TICKET en vez
// de avanzar otro paso. Sin `from` se comporta como siempre.
// `alreadyOk`: si el ticket ya está en ese estado, devuelve sin hacer nada
// (lo usa "Ya lo llevo" del mozo: si cocina ya lo entregó, no es un error).
async function advanceTicket(tenantId, ticketId, req, actorId, { from, alreadyOk, by = 'kitchen' } = {}) {
  // 5.9: si choca con una cancelación del mismo pedido ("Deadlock"), se repite
  // una vez; la transacción vuelve a leer el ticket con bloqueo.
  const out = await retryOnDeadlock(() => withTransaction(async (conn) => {
    // Lectura CON bloqueo: dos avances del mismo ticket quedan en fila y el
    // segundo ve el estado que dejó el primero. Orden: ticket → ítems de
    // cocina → pedido. Desde 5.13 el personal que cambia cantidad/quita un
    // producto bloquea mesa → pedido → ítems de cocina: si coinciden en el
    // mismo instante MySQL corta uno ("Deadlock") y los dos lados se repiten
    // una vez (retryOnDeadlock). Ver KNOWN_ISSUES 5.13.
    const ticket = await kitchenRepo.findTicket(tenantId, ticketId, conn, { forUpdate: true });
    if (!ticket) throw new NotFoundError('Ese ticket no existe.');
    if (alreadyOk && ticket.status === alreadyOk) {
      const o = await orderRepo.findOrder(tenantId, ticket.order_id, conn);
      return { ticketStatus: ticket.status, orderId: ticket.order_id, orderStatus: o?.status, branchId: ticket.branch_id, sessionId: o?.session_id, justBecameReady: false, unchanged: true };
    }
    if (from && ticket.status !== from) {
      throw new ConflictError('Ese pedido ya cambió en otra pantalla. Se actualiza solo.', { code: 'STALE_TICKET', details: { status: ticket.status } });
    }
    const ticketTo = TICKET_NEXT[ticket.status];
    if (!ticketTo) throw new ConflictError('Ese ticket ya está entregado.');
    await kitchenRepo.setTicketStatus(tenantId, ticketId, ticketTo, ticketTo === 'PREPARING' ? 'started' : ticketTo === 'READY' ? 'ready' : 'delivered', conn);

    const order = await orderRepo.lockOrder(tenantId, ticket.order_id, conn);
    let orderStatus = order.status;
    if (['QUEUED', 'PREPARING', 'READY'].includes(order.status)) {
      const tickets = await kitchenRepo.ticketsForOrder(tenantId, ticket.order_id, conn);
      let targetRank = Math.min(...tickets.map((t) => rank(t.status)));
      let target = FLOW[targetRank];
      if (target === 'DELIVERED') {
        const pendingAge = await orderRepo.countUnresolvedAgeChecks(tenantId, ticket.order_id, conn);
        if (pendingAge > 0) target = 'READY';
      }
      let cur = order.status;
      while (rank(cur) < rank(target)) {
        const next = FLOW[rank(cur) + 1];
        await orderRepo.recordEvent(tenantId, ticket.order_id, cur, next, { actorKind: 'staff', actorId }, conn);
        await orderRepo.updateOrderStatus(tenantId, ticket.order_id, next, stampFor(next), conn);
        cur = next;
      }
      let justBecameReady = false;
      if (cur !== order.status) {
        await orderRepo.setItemKitchenStatus(tenantId, ticket.order_id, cur, conn);
        // Al ENTREGAR: consumir el stock reservado (baja on_hand + reserved).
        if (cur === 'DELIVERED') {
          await stockService.consumeForOrder(tenantId, ticket.order_id, conn);
        }
        await enqueue(conn, { tenantId, branchId: ticket.branch_id, type: `Order${cap(cur)}`, payload: { orderId: ticket.order_id } });
        orderStatus = cur;
        justBecameReady = cur === 'READY';
      }
      return { ticketStatus: ticketTo, orderId: ticket.order_id, orderStatus, branchId: ticket.branch_id, sessionId: order.session_id, justBecameReady };
    }
    return { ticketStatus: ticketTo, orderId: ticket.order_id, orderStatus, branchId: ticket.branch_id, sessionId: order.session_id, justBecameReady: false };
  }));

  if (out.unchanged) return out;
  // Quién entregó (2026-12-11): queda en la auditoría venga de donde venga
  // (Cocina, «Ya lo llevo» del mozo o la lista «Para entregar»).
  if (out.ticketStatus === 'DELIVERED') {
    await writeAudit({ req, tenantId, branchId: out.branchId, entityType: 'kitchen_ticket', entityId: ticketId, action: 'deliver', after: { orderId: out.orderId, by } });
  }
  publish({ tenantId, branchId: out.branchId, topic: 'kitchen', event: 'ticket_advanced', data: { ticketId, status: out.ticketStatus } });
  publish({ tenantId, branchId: out.branchId, topic: 'orders', event: 'order_status', data: { orderId: out.orderId, status: out.orderStatus } });
  if (out.sessionId) {
    const [[s]] = await pool.query(`SELECT public_id FROM table_sessions WHERE id = :id`, { id: out.sessionId });
    const [[o]] = await pool.query(`SELECT public_id FROM orders WHERE id = :id`, { id: out.orderId });
    publish({ tenantId, branchId: out.branchId, topic: 'session', event: 'order_status',
      data: { sessionId: s?.public_id, orderPublicId: o?.public_id, status: out.orderStatus } });
    // Aviso al mozo (R16): un ticket de una mesa quedó LISTO para llevar.
    // Por ticket (no por pedido): lo de la barra sale aunque la cocina siga.
    // Al entregarlo, el aviso se saca solo de las otras pantallas.
    if (out.ticketStatus === 'READY' || out.ticketStatus === 'DELIVERED') {
      const [[t]] = await pool.query(
        `SELECT tb.code AS table_code, ts.waiter_user_id, ks.name AS station
           FROM table_sessions ts
           JOIN tables tb ON tb.id = ts.table_id
           LEFT JOIN kitchen_tickets kt ON kt.id = :ticketId
           LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
          WHERE ts.tenant_id = :tenantId AND ts.id = :sid`,
        { tenantId, sid: out.sessionId, ticketId }
      );
      publish({ tenantId, branchId: out.branchId, topic: 'tables',
        event: out.ticketStatus === 'READY' ? 'ticket_ready' : 'ticket_ready_cleared',
        data: { ticketId, orderId: out.orderId, sessionId: out.sessionId, tableCode: t?.table_code ?? null,
          station: t?.station ?? null, waiterUserId: t?.waiter_user_id ?? null, branchId: out.branchId } });
    }
  } else if (out.ticketStatus === 'READY' || out.ticketStatus === 'DELIVERED') {
    // Mostrador listo (5.61): antes no se enteraba nadie. Va por el tema
    // `orders`; la pantalla decide a quién le suena (quien atiende el mostrador).
    const [[t]] = await pool.query(
      `SELECT o.public_id, ks.name AS station,
              IF((SELECT COUNT(*) FROM branches x WHERE x.tenant_id = o.tenant_id) > 1, b.name, NULL) AS branch_name,
              NOT EXISTS (SELECT 1 FROM kitchen_tickets k2 WHERE k2.order_id = o.id AND k2.status IN ('QUEUED','PREPARING')) AS complete,
              EXISTS (SELECT 1 FROM kitchen_tickets k3 WHERE k3.order_id = o.id AND k3.status = 'READY') AS pending
         FROM orders o LEFT JOIN branches b ON b.id = o.branch_id AND b.tenant_id = o.tenant_id
         LEFT JOIN kitchen_tickets kt ON kt.id = :ticketId AND kt.tenant_id = o.tenant_id
         LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
        WHERE o.tenant_id = :tenantId AND o.id = :orderId`,
      { tenantId, orderId: out.orderId, ticketId }
    );
    publish({ tenantId, branchId: out.branchId, topic: 'orders',
      event: out.ticketStatus === 'READY' ? 'counter_ready' : 'counter_ready_cleared',
      data: { ticketId, orderId: out.orderId, code: t?.public_id?.slice(-5) ?? null, station: t?.station ?? null,
        complete: !!t?.complete, pending: !!t?.pending, branchId: out.branchId, branchName: t?.branch_name ?? null } }); // complete: no falta preparar nada; pending: queda algo listo sin entregar
  }
  // Aviso (buzzer + digital, Fase 13) — DESPUÉS de que la transacción
  // confirmó; notifyOrderReady lee con su propia conexión y necesita ver el
  // status ya commiteado. Nunca tira (ver el try/catch adentro).
  if (out.justBecameReady) await devicesService.notifyOrderReady(tenantId, out.orderId);
  return out;
}

// "👍 Ya lo llevo" del mozo (aviso de R16): entrega un ticket que cocina ya
// marcó LISTO. Sólo READY → DELIVERED y sólo tickets de una mesa; si ya
// estaba entregado, no es error. Mismo camino que "Entregar" de cocina
// (consumo de stock incluido, sin cambios en el cálculo).
// Si la mesa tiene mozo asignado, sólo él la entrega (el aviso también le
// llega sólo a él); encargado y cocina pueden siempre.
const canDeliverAny = (req) => {
  const u = req?.appUser;
  return !!u && (u.isSuperadmin || u.permissions?.has('kitchen:advance_ticket') || u.permissions?.has('orders:cancel'));
};
const LATE_MINUTES = 3;
// Mostrador (2026-12-11): marcar entregado un pedido de mostrador LISTO. Quién
// puede lo decide la ruta (setting kitchen.counter_deliver_staff).
async function deliverCounterTicket(tenantId, ticketId, req, actorId) {
  const t = await kitchenRepo.findTicket(tenantId, ticketId);
  if (!t) throw new NotFoundError('Ese ticket no existe.');
  const order = await orderRepo.findOrder(tenantId, t.order_id);
  if (!order || order.session_id) throw new ConflictError('Ese pedido es de una mesa.', { code: 'NOT_COUNTER_ORDER' });
  if (t.status !== 'READY' && t.status !== 'DELIVERED') {
    throw new ConflictError('Cocina todavía no lo marcó como listo.', { code: 'TICKET_NOT_READY' });
  }
  return advanceTicket(tenantId, ticketId, req, actorId, { from: 'READY', alreadyOk: 'DELIVERED', by: 'counter_list' });
}

async function deliverReadyTicket(tenantId, ticketId, req, actorId) {
  const t = await kitchenRepo.findTicket(tenantId, ticketId);
  if (!t) throw new NotFoundError('Ese ticket no existe.');
  const order = await orderRepo.findOrder(tenantId, t.order_id);
  if (!order || !order.session_id) throw new ConflictError('Ese pedido no es de una mesa.', { code: 'NOT_TABLE_ORDER' });
  if (!['QUEUED', 'PREPARING', 'READY', 'DELIVERED'].includes(order.status)) {
    throw new ConflictError('Ese pedido ya no está en cocina.', { code: 'ORDER_NOT_ACTIVE' });
  }
  if (t.status !== 'READY' && t.status !== 'DELIVERED') {
    throw new ConflictError('Cocina todavía no lo marcó como listo.', { code: 'TICKET_NOT_READY' });
  }
  const [[s]] = await pool.query('SELECT waiter_user_id FROM table_sessions WHERE tenant_id = :tenantId AND id = :id', { tenantId, id: order.session_id });
  // Pasados LATE_MINUTES de listo (el aviso ya le sonó a todos), cualquier mozo
  // lo puede llevar y marcar (decisión del dueño 2026-12-11). Queda auditado quién.
  const [[age]] = await pool.query('SELECT TIMESTAMPDIFF(MINUTE, COALESCE(ready_at, created_at), CURRENT_TIMESTAMP) AS m FROM kitchen_tickets WHERE tenant_id = :tenantId AND id = :id', { tenantId, id: ticketId });
  const late = Number(age?.m ?? 0) >= LATE_MINUTES;
  if (s?.waiter_user_id && Number(s.waiter_user_id) !== Number(actorId) && !canDeliverAny(req) && !late) {
    throw new ConflictError('Esa mesa la atiende otro mozo. Si en 3 minutos no lo lleva, lo podés llevar vos.', { code: 'OTHER_WAITER' });
  }
  return advanceTicket(tenantId, ticketId, req, actorId, { from: 'READY', alreadyOk: 'DELIVERED', by: 'waiter_ready_notice' });
}

module.exports = {
  deliverReadyTicket, deliverCounterTicket,
  listStations, createStation, deleteStation,
  listRouting, setRouting, deleteRouting,
  board, advanceTicket,
};
