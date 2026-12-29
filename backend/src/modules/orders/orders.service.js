const pool = require('../../db');
const repo = require('./orders.repository');
const kitchenRepo = require('./kitchen.repository');
const { priceLine, toCents, fromCents } = require('../catalog/pricing');
const { assertTransition, TERMINAL, GUEST_CANCELLABLE } = require('./order.stateMachine');
const { withTransaction, retryOnDeadlock } = require('../../withTransaction');
const { enqueue } = require('../../events/outbox');
const { publish } = require('../../http/sse');
const { writeAudit } = require('../../audit/audit');
const { NotFoundError, ConflictError, ValidationError, ForbiddenError, DomainError } = require('../../errors');

// ---------------------------------------------------------------------------
// STOCK — reserva pesimista (Fase 5). Corre DENTRO de la transacción del
// submit; `SELECT ... FOR UPDATE` sobre las filas de `stock`.
const stockService = require('../inventory/stock.service');
const catalogRepo = require('../catalog/catalog.repository');
const crmRepo = require('../crm/crm.repository');
const promotionsService = require('../promotions/promotions.service');
const tablesRepo = require('../tables/tables.repository');
const settingsRepo = require('../platform/settings.repository');
const branchRepo = require('../platform/branches.repository');
const { TERMINAL: SESSION_TERMINAL } = require('../tables/tableSession.stateMachine');
async function validateAndReserveStock(tenantId, branchId, items, conn, orderId) {
  return stockService.reserveForOrder(tenantId, branchId, orderId, items, conn);
}
async function releaseStockFor(tenantId, orderId, conn) {
  return stockService.releaseForOrder(tenantId, orderId, conn);
}

// Stock SIMPLE por producto (pedido en la aceptación, alternativa liviana
// al de ingredientes/recetas de arriba — un producto usa uno u otro).
// decrementStock ya es atómico por fila (UPDATE ... WHERE stock_qty >=
// :qty); si un ítem de la lista falla, se compensa (restoreStock) lo que
// ya se había descontado de los ítems anteriores, para no dejar la mesa
// a mitad de camino cuando el pedido entero se rechaza.
async function validateAndDecrementSimpleStock(tenantId, items, conn) {
  const applied = [];
  const unavailable = [];
  const lowStock = [];
  for (const it of items) {
    const info = await catalogRepo.findStockInfo(tenantId, it.product_id, conn);
    if (!info || !info.track_stock) continue;
    const ok = await catalogRepo.decrementStock(tenantId, it.product_id, it.qty, conn);
    if (!ok) { unavailable.push({ name: info.name }); break; }
    const remaining = (info.stock_qty ?? 0) - it.qty;
    applied.push({ productId: it.product_id, qty: it.qty });
    if (info.stock_min != null && remaining <= info.stock_min) lowStock.push({ productId: it.product_id, name: info.name, remaining });
  }
  if (unavailable.length) {
    for (const a of applied) await catalogRepo.restoreStock(tenantId, a.productId, a.qty, conn);
    return { ok: false, unavailable };
  }
  return { ok: true, lowStock };
}
async function restoreSimpleStockFor(tenantId, orderId, conn) {
  const items = await repo.listItems(tenantId, orderId, conn);
  for (const it of items) {
    const info = await catalogRepo.findStockInfo(tenantId, it.product_id, conn);
    if (info && info.track_stock) await catalogRepo.restoreStock(tenantId, it.product_id, it.qty, conn);
  }
}
// require diferido (evita el ciclo con payments.service.js, que ya
// importa orders.repository.js a nivel de archivo). Bug real de la
// aceptación: agregar/sacar un ítem de un pedido confirmado, o
// cancelarlo, mueve total_amount pero nunca re-sincronizaba el status de
// la mesa contra el saldo real — una mesa que quedaba saldada de nuevo
// (a veces en $0 y $0) podía quedar "atascada" en SERVING/PARTIALLY_PAID,
// un status sin camino directo a CLOSED (ver tableSession.stateMachine.js).
async function resyncSessionStatus(tenantId, sessionId, conn) {
  const paymentsService = require('../payments/payments.service');
  await paymentsService.syncSessionStatus(tenantId, sessionId, conn);
}
// ---------------------------------------------------------------------------

// Una mesa terminada no acepta más pedidos: quedarían sin cobrar, con la mesa
// ya libre para otra gente. La superficie del comensal ya corta antes
// (tableSessionMiddleware); esto cubre además a staff y a la carrera con el
// cierre, por eso lockea la sesión dentro de la transacción de la escritura.
function assertSessionOpen(session) {
  if (session && SESSION_TERMINAL.has(session.status)) {
    throw new ConflictError('Esta mesa ya se cerró; no se pueden cargar más pedidos.', { code: 'SESSION_CLOSED' });
  }
}
async function lockOpenSession(tenantId, sessionId, conn) {
  if (sessionId) assertSessionOpen(await tablesRepo.lockSession(tenantId, sessionId, conn));
}

// 5.13 (2026-12-10): agregar/cambiar/sacar validaba el estado del pedido
// ANTES de la transacción; si en el medio el mozo (o "Ya pedimos todo") lo
// mandaba a cocina, el cambio caía en un pedido ya enviado: producto
// cobrado sin llegar a cocina, o borrado de cocina sin aviso. Ahora se
// vuelve a mirar con la mesa y el pedido BLOQUEADOS (mesa → pedido, el
// mismo orden que submitOrder y el cobro). Si el pedido se mandó recién,
// el comensal recibe el 409 de siempre.
async function lockEditableOrder(tenantId, order, actor, staffAmend, conn) {
  await lockOpenSession(tenantId, order.session_id, conn);
  const fresh = await repo.lockOrder(tenantId, order.id, conn);
  if (!fresh) throw new NotFoundError('Ese pedido no existe.');
  const freshAmend = !['DRAFT', 'REJECTED_STOCK'].includes(fresh.status);
  if (freshAmend !== staffAmend) {
    if (fresh.status === 'CANCELLED') {
      throw new ConflictError('Este pedido se canceló recién; no se puede editar.', { code: 'ORDER_NOT_EDITABLE' });
    }
    // El comensal recibe el mensaje de siempre ("Pedile al mozo…").
    if (actor.kind !== 'staff') assertEditable(fresh, actor);
    throw new ConflictError('Este pedido se acaba de enviar a cocina; no se puede editar así. Mirá cómo quedó y probá de nuevo.', { code: 'ORDER_NOT_EDITABLE' });
  }
  assertEditable(fresh, actor);
  return fresh;
}

// Pedido ya pagado que se achica o se cancela: si otra persona debe, esa plata
// no le paga lo suyo; queda para devolver (5.63, ver payments/paidOrderMoney.js).
const paidMoney = require('../payments/paidOrderMoney');
function toReturnAudit(cents) { return cents > 0 ? { toReturn: fromCents(cents) } : {}; }
function notifyToReturn(tenantId, cents) {
  if (cents > 0) require('../payments/reconciliation.service').changedCases(tenantId);
}

async function resolvePricedItem(tenantId, branchId, input, conn = pool) {
  const [[product]] = await conn.query(
    `SELECT id, category_id, name, base_price, currency, requires_age_verification
       FROM products WHERE tenant_id = :tenantId AND code = :code AND is_active = 1 AND deleted_at IS NULL`,
    { tenantId, code: input.productCode }
  );
  if (!product) throw new ValidationError(`El producto "${input.productCode}" no está disponible.`);

  const [[override]] = await conn.query(
    `SELECT price, is_available FROM product_branch_overrides WHERE product_id = :pid AND branch_id = :bid`,
    { pid: product.id, bid: branchId }
  );
  if (override && override.is_available === 0) {
    throw new ConflictError(`"${product.name}" no está disponible en esta sucursal.`, { code: 'ITEM_UNAVAILABLE' });
  }

  let variant = null;
  let variantSnapshot = null;
  if (input.variantCode) {
    const [[v]] = await conn.query(
      `SELECT id, name, price_delta FROM product_variants
        WHERE tenant_id = :tenantId AND product_id = :pid AND code = :code AND is_active = 1`,
      { tenantId, pid: product.id, code: input.variantCode }
    );
    if (!v) throw new ValidationError('Esa variante no existe.');
    variant = v;
    variantSnapshot = v.name;
  }

  const modifiers = [];
  if (input.modifierCodes && input.modifierCodes.length) {
    const [rows] = await conn.query(
      `SELECT m.id, m.code, m.name, m.price_delta FROM modifiers m
         JOIN product_modifier_groups pmg ON pmg.group_id = m.group_id AND pmg.product_id = :pid
        WHERE m.tenant_id = :tenantId AND m.is_active = 1`,
      { tenantId, pid: product.id }
    );
    const allowed = new Map(rows.map((r) => [r.code, r]));
    for (const c of input.modifierCodes) {
      const m = allowed.get(c);
      if (!m) throw new ValidationError(`El extra "${c}" no aplica a este producto.`);
      modifiers.push({ modifierId: m.id, nameSnapshot: m.name, priceDelta: fromCents(toCents(m.price_delta)) });
    }
  }

  const priced = priceLine({
    product,
    branchOverridePrice: override ? override.price : null,
    variant,
    modifiers: modifiers.map((m) => ({ price_delta: m.priceDelta })),
    qty: input.qty,
  });

  return {
    productId: product.id,
    categoryId: product.category_id,
    variantId: variant ? variant.id : null,
    nameSnapshot: product.name,
    variantSnapshot,
    unitPrice: priced.unitPrice,
    modifiersTotal: priced.modifiersTotal,
    lineTotal: priced.lineTotal,
    qty: Math.max(1, Math.trunc(input.qty)),
    modifiers,
    requiresAge: !!product.requires_age_verification,
    currency: product.currency,
  };
}

function sumTotals(items) {
  const subtotalCents = items.reduce((a, i) => a + toCents(i.line_total ?? i.lineTotal), 0);
  return { subtotal: fromCents(subtotalCents), discount: '0.00', tax: '0.00', tip: '0.00', total: fromCents(subtotalCents) };
}

// ============================================================ crear / editar
// Topes del comensal (5.31 #1): con el QR de una mesa no se puede llenar la
// base, que comparten todas las empresas. Protegen al sistema, por eso son
// fijos y no una opción del local. Al personal no se le aplican.
const GUEST_MAX_UNSENT_ITEMS = 30;
const GUEST_MAX_UNSENT_ORDERS = 30; // incluye los cancelados: crear y cancelar también ocupa lugar
// Por mesa, con lo cancelado y lo de quienes se fueron: si no, cancelar o
// salir y volver a entrar estrenaba los topes de cada persona.
const TABLE_MAX_UNSENT_ITEMS = 300;
const TABLE_MAX_UNSENT_ORDERS = 150;
async function assertItemRoom(tenantId, order, conn) {
  const n = await repo.countUnsentItems(tenantId, order.session_id, order.participant_id, conn);
  if (n.mine < GUEST_MAX_UNSENT_ITEMS && n.table < TABLE_MAX_UNSENT_ITEMS) return;
  let msg = `Ya tenés ${GUEST_MAX_UNSENT_ITEMS} productos sin mandar. Mandalos a la cocina, o sacá alguno, para agregar más.`;
  if (n.mine < GUEST_MAX_UNSENT_ITEMS) msg = 'En esta mesa se cargaron demasiados productos sin mandar. Pedile ayuda al mozo.';
  else if (n.held) msg = `Ya tenés ${n.mine} productos sin mandar a la cocina, y hay un pedido tuyo esperando al mozo. Cuando lo confirme vas a poder agregar más.`;
  else if (n.rejected) msg = `Ya tenés ${n.mine} productos sin mandar, y uno de tus pedidos quedó sin stock. Pedile ayuda al mozo.`;
  throw new ConflictError(msg, { code: 'TOO_MANY_ITEMS' });
}
async function createOrder(tenantId, { branchId, sessionId = null, participantId = null, customerId = null, channel, note }, createdBy) {
  // branchId / sessionId / customerId llegan del body del staff: tienen que
  // ser de su empresa (y la mesa, de esa sucursal), o el pedido termina
  // colgado de datos ajenos e inflando la cuenta de otra empresa.
  if (!(await branchRepo.findById(tenantId, branchId))) throw new ValidationError('Esa sucursal no existe en tu empresa.');
  if (sessionId) {
    const session = await tablesRepo.findSessionById(tenantId, sessionId);
    if (!session || session.branch_id !== branchId) throw new ValidationError('Esa mesa no existe en esa sucursal.');
    assertSessionOpen(session);
  }
  if (customerId && !(await crmRepo.findCustomer(tenantId, customerId))) throw new ValidationError('Ese cliente no existe.');
  const data = {
    branchId, sessionId, participantId, customerId, channel, note,
    createdByKind: createdBy.kind, createdBy: createdBy.actorId ?? null,
  };
  const { id } = createdBy.kind === 'guest' && sessionId && participantId
    ? await retryOnDeadlock(() => withTransaction(async (conn) => {
      await lockOpenSession(tenantId, sessionId, conn);
      const n = await repo.countUnsentOrders(tenantId, sessionId, participantId, conn);
      if (n.mine >= GUEST_MAX_UNSENT_ORDERS || n.table >= TABLE_MAX_UNSENT_ORDERS) {
        throw new ConflictError('Empezaste muchos pedidos sin mandarlos. Pedile ayuda al mozo.', { code: 'TOO_MANY_ORDERS' });
      }
      return repo.createOrder(tenantId, data, conn);
    }))
    : await repo.createOrder(tenantId, data);
  await repo.recordEvent(tenantId, id, null, 'DRAFT', { actorKind: createdBy.kind, actorId: createdBy.actorId });
  // El personal que carga un pedido de mesa queda como su mozo si no tenía.
  if (sessionId && createdBy.kind === 'staff') await tablesRepo.claimWaiterIfEmpty(tenantId, sessionId, createdBy.actorId ?? null);
  // CRM (Fase 9) — sólo si el pedido ya nace con un cliente identificado
  // (típicamente mostrador; en mesa se linkea después vía el participante).
  if (customerId) await crmRepo.touchLastOrder(tenantId, customerId).catch(() => {});
  return getOrder(tenantId, id);
}

async function getOrder(tenantId, id) {
  const o = await repo.findOrder(tenantId, id);
  if (!o) throw new NotFoundError('Ese pedido no existe.');
  const items = await repo.listItems(tenantId, id);
  return { ...o, items };
}

function assertDraft(order) {
  if (!['DRAFT', 'REJECTED_STOCK'].includes(order.status)) {
    throw new ConflictError('Este pedido ya fue enviado; no se puede editar.', { code: 'ORDER_NOT_EDITABLE' });
  }
}

// Ventana en la que un pedido YA confirmado todavía se puede tocar sin
// pisarle el trabajo a cocina: CONFIRMED/QUEUED, antes de que cualquiera
// de sus tickets pase a PREPARING (kitchen_ticket_items nunca se
// actualiza ítem por ítem — sólo el ticket entero — así que ésta es la
// única frontera segura con la granularidad que hay hoy). Pasado ese
// punto, la única vía es cancelar el pedido completo (ya existe,
// orders:cancel[_after_prep]) y cargar uno nuevo.
const STAFF_AMENDABLE_STATUSES = new Set(['CONFIRMED', 'QUEUED']);

// Pedido explícito de la aceptación: "quién puede modificar la orden [ya
// confirmada/pagada] y cargar la modificación para que paguen la
// diferencia". Antes de esto, CUALQUIER pedido no-DRAFT era intocable —
// ni para agregar ni para sacar un ítem, así que un error de carga o un
// "no hay stock" después de confirmar no tenía arreglo salvo cancelar
// todo. Ahora, con el permiso orders:amend_paid, staff puede seguir
// editando mientras nada se empezó a preparar todavía.
const HELD_MSG = 'Ya lo mandaste: esperá que el mozo confirme la mesa. Si querés algo más, agregalo en un pedido nuevo.';
function assertEditable(order, actor) {
  // 5.31 #3: lo que el mozo va a confirmar no cambia por detrás.
  if (actor.kind !== 'staff' && order.held_at && ['DRAFT', 'REJECTED_STOCK'].includes(order.status)) {
    throw new ConflictError(HELD_MSG, { code: 'ORDER_HELD' });
  }
  if (['DRAFT', 'REJECTED_STOCK'].includes(order.status)) return;
  if (STAFF_AMENDABLE_STATUSES.has(order.status)) {
    if (actor.kind === 'staff' && actor.canAmendPaid) return;
    if (actor.kind === 'staff') {
      throw new ForbiddenError('Modificar un pedido ya confirmado requiere el permiso "orders:amend_paid".', { details: { permission: 'orders:amend_paid' } });
    }
    // El comensal nunca edita un pedido ya enviado, tenga o no el local
    // habilitado orders:amend_paid para su staff — mismo código/mensaje
    // que antes de esta función existir, para no romper ese contrato.
    throw new ConflictError('Este pedido ya se envió a cocina; no se puede editar. Pedile al mozo si hace falta cambiar algo.', { code: 'ORDER_NOT_EDITABLE' });
  }
  throw new ConflictError(
    'Este pedido ya está en preparación (o más adelante); no se puede editar. Cancelalo y cargá uno nuevo si hace falta.',
    { code: 'ORDER_NOT_EDITABLE' }
  );
}

// Compartido entre submitOrder (ruteo inicial) y el agregado post-confirmación
// (ruteo del ítem nuevo) — arma un ticket por estación con los items dados.
async function routeItemsToKitchen(tenantId, branchId, orderId, items, conn) {
  const byStation = new Map();
  for (const it of items) {
    const stationId = await kitchenRepo.resolveStationFor(tenantId, branchId, it.product_id, null, conn);
    await repo.setItemStation(tenantId, it.id, stationId, conn);
    const key = stationId ?? 0;
    if (!byStation.has(key)) byStation.set(key, { stationId, items: [] });
    byStation.get(key).items.push(it);
  }
  const ticketIds = [];
  for (const grp of byStation.values()) {
    const no = await kitchenRepo.nextTicketNo(tenantId, branchId, conn);
    const tid = await kitchenRepo.createTicket(tenantId, branchId, orderId, grp.stationId, no, grp.items, conn);
    ticketIds.push({ id: tid, stationId: grp.stationId, no });
  }
  return ticketIds;
}

async function addItem(tenantId, orderId, input, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  assertEditable(order, actor);
  if (actor.kind === 'guest' && new Set(input.modifierCodes ?? []).size < (input.modifierCodes ?? []).length) {
    throw new ValidationError('Hay un extra repetido en ese producto.');
  }
  const staffAmend = !['DRAFT', 'REJECTED_STOCK'].includes(order.status);
  const priced = await resolvePricedItem(tenantId, order.branch_id, input, pool);

  await retryOnDeadlock(() => withTransaction(async (conn) => {
    await lockEditableOrder(tenantId, order, actor, staffAmend, conn);
    if (actor.kind === 'guest' && order.session_id && order.participant_id) await assertItemRoom(tenantId, order, conn);
    const itemId = await repo.addItem(tenantId, orderId, {
      ...priced,
      participantId: order.participant_id,
      note: input.note ?? null,
    }, conn);
    const items = await repo.listItems(tenantId, orderId, conn);
    if (staffAmend) {
      // Stock simple (liviano, atómico) SÍ se descuenta acá — a
      // diferencia del de ingredientes/recetas (Fase 5, ver nota abajo
      // en removeItem), no exige una reserva de dos fases.
      const newItem = items.find((i) => i.id === itemId);
      const stockCheck = await validateAndDecrementSimpleStock(tenantId, [newItem], conn);
      if (!stockCheck.ok) {
        throw new DomainError(`No hay stock de "${stockCheck.unavailable[0].name}" para agregarlo ahora.`, { status: 409, code: 'ITEM_UNAVAILABLE' });
      }
    }
    await repo.setOrderTotals(tenantId, orderId, sumTotals(items), conn);
    await promotionsService.recomputeDiscountForOrder(tenantId, orderId, items, conn); // no-op si no hay promo aplicada
    if (staffAmend && order.session_id) {
      await repo.recomputeSessionTotal(tenantId, order.session_id, conn);
      await resyncSessionStatus(tenantId, order.session_id, conn);
    }
    if (staffAmend) {
      // Ticket de seguimiento SÓLO con el ítem nuevo — el original ya
      // salió, esto es lo único que cocina todavía no vio. No reserva
      // stock de INGREDIENTES (ver nota en removeItem): un agregado
      // post-confirmación no pasa por la reserva pesimista de la Fase 5.
      const newItem = items.find((i) => i.id === itemId);
      await routeItemsToKitchen(tenantId, order.branch_id, orderId, [newItem], conn);
      await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'OrderAmended', payload: { orderId, itemId, kind: 'add' } });
    }
    return itemId;
  }));

  if (staffAmend) {
    await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order', entityId: orderId, action: 'amend_add', after: { productCode: input.productCode, qty: input.qty ?? 1 } });
    publish({ tenantId, branchId: order.branch_id, topic: 'kitchen', event: 'ticket_new', data: { orderId } });
    await publishGuestOrderChange(order, 'order_updated');
  } else if (order.session_id) {
    publish({ tenantId, branchId: order.branch_id, topic: 'session', event: 'someone_ordering',
      data: { sessionId: await sessionPublicId(order.session_id), participantId: order.participant_id } });
  }
  return getOrder(tenantId, orderId);
}

async function updateItem(tenantId, orderId, itemId, { qty }, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  assertEditable(order, actor);
  const staffAmend = !['DRAFT', 'REJECTED_STOCK'].includes(order.status);
  const before = await repo.findItem(tenantId, orderId, itemId);
  if (!before) throw new NotFoundError('Ese ítem no existe en el pedido.');
  const q = Math.max(1, Math.trunc(qty));
  let item = before;
  let delta = q - before.qty;
  const payIds = await paidMoney.findPayments(tenantId, order);
  let toReturn = 0;
  await retryOnDeadlock(() => withTransaction(async (conn) => {
    const payments = await paidMoney.lockPayments(tenantId, payIds, conn);
    paidMoney.assertSamePayment(order, await lockEditableOrder(tenantId, order, actor, staffAmend, conn));
    const loose = payIds ? await paidMoney.loose(tenantId, order, payments, conn) : null;
    // Con el pedido bloqueado: la cantidad de ahora (otro pudo cambiarla recién).
    item = await repo.findItem(tenantId, orderId, itemId, conn);
    if (!item) throw new NotFoundError('Ese ítem no existe en el pedido.');
    delta = q - item.qty;
    const unitCents = toCents(item.unit_price) + toCents(item.modifiers_total);
    if (staffAmend && delta !== 0) {
      // Pedido ya confirmado: el stock simple ya se descontó por la
      // cantidad vieja — se ajusta sólo la diferencia (igual que
      // addItem/removeItem), y cocina ve la cantidad nueva.
      if (delta > 0) {
        const stockCheck = await validateAndDecrementSimpleStock(tenantId, [{ product_id: item.product_id, qty: delta }], conn);
        if (!stockCheck.ok) {
          throw new DomainError(`No hay stock de "${stockCheck.unavailable[0].name}" para agregarlo ahora.`, { status: 409, code: 'ITEM_UNAVAILABLE' });
        }
      } else {
        const info = await catalogRepo.findStockInfo(tenantId, item.product_id, conn);
        if (info && info.track_stock) await catalogRepo.restoreStock(tenantId, item.product_id, -delta, conn);
      }
      await kitchenRepo.setTicketItemQty(itemId, q, conn);
      await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'OrderAmended', payload: { orderId, itemId, kind: 'qty', from: item.qty, to: q } });
    }
    await repo.updateItemQty(tenantId, orderId, itemId, q, item.unit_price, item.modifiers_total, fromCents(unitCents * q), conn);
    const items = await repo.listItems(tenantId, orderId, conn);
    await repo.setOrderTotals(tenantId, orderId, sumTotals(items), conn);
    await promotionsService.recomputeDiscountForOrder(tenantId, orderId, items, conn);
    if (staffAmend && order.session_id) {
      await repo.recomputeSessionTotal(tenantId, order.session_id, conn);
      if (payIds) toReturn = await paidMoney.release(tenantId, order, payments, loose, { cancelled: false, actorId: actor.actorId }, conn);
      await resyncSessionStatus(tenantId, order.session_id, conn);
    }
  }));
  if (staffAmend && delta !== 0) {
    await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order', entityId: orderId, action: 'amend_qty', before: { itemId, qty: item.qty }, after: { itemId, qty: q, ...toReturnAudit(toReturn) } });
    notifyToReturn(tenantId, toReturn);
    publish({ tenantId, branchId: order.branch_id, topic: 'kitchen', event: 'ticket_new', data: { orderId } });
    await publishGuestOrderChange(order, 'order_updated');
  }
  return getOrder(tenantId, orderId);
}

async function removeItem(tenantId, orderId, itemId, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  assertEditable(order, actor);
  const staffAmend = !['DRAFT', 'REJECTED_STOCK'].includes(order.status);
  let removedItem = null;
  const payIds = await paidMoney.findPayments(tenantId, order);
  let toReturn = 0;
  await retryOnDeadlock(() => withTransaction(async (conn) => {
    const payments = await paidMoney.lockPayments(tenantId, payIds, conn);
    paidMoney.assertSamePayment(order, await lockEditableOrder(tenantId, order, actor, staffAmend, conn));
    const loose = payIds ? await paidMoney.loose(tenantId, order, payments, conn) : null;
    removedItem = staffAmend ? await repo.findItem(tenantId, orderId, itemId, conn) : null;
    // ON DELETE CASCADE se lleva puesto el kitchen_ticket_item si ya
    // había uno (sólo pasa en staffAmend) — seguro porque assertEditable
    // sólo deja tocar CONFIRMED/QUEUED, nunca algo ya en PREPARING.
    await repo.deleteItem(tenantId, orderId, itemId, conn);
    // Stock simple: SÍ se devuelve acá (a diferencia del de
    // ingredientes/recetas — ver nota más abajo — restaurar uno solo es
    // una resta directa, no hace falta deshacer ningún cálculo de receta).
    if (staffAmend && removedItem) {
      const info = await catalogRepo.findStockInfo(tenantId, removedItem.product_id, conn);
      if (info && info.track_stock) await catalogRepo.restoreStock(tenantId, removedItem.product_id, removedItem.qty, conn);
    }
    const items = await repo.listItems(tenantId, orderId, conn);
    await repo.setOrderTotals(tenantId, orderId, sumTotals(items), conn);
    await promotionsService.recomputeDiscountForOrder(tenantId, orderId, items, conn);
    if (staffAmend && order.session_id) {
      await repo.recomputeSessionTotal(tenantId, order.session_id, conn);
      if (payIds) toReturn = await paidMoney.release(tenantId, order, payments, loose, { cancelled: false, actorId: actor.actorId }, conn);
      await resyncSessionStatus(tenantId, order.session_id, conn);
    }
    // Nota honesta: esto NO libera la reserva de stock de ingredientes de
    // ese ítem (Fase 5) — reconciliar eso a nivel de un solo ítem no
    // existe hoy (las reservas se trackean por PEDIDO, no por ítem). Si
    // el pedido se cancela entero más tarde, ahí sí se libera todo.
    if (staffAmend) {
      await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'OrderAmended', payload: { orderId, itemId, kind: 'remove' } });
    }
  }));
  if (staffAmend && removedItem) {
    await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order', entityId: orderId, action: 'amend_remove', before: { itemId, productId: removedItem.product_id, qty: removedItem.qty }, ...(toReturn > 0 ? { after: toReturnAudit(toReturn) } : {}) });
    notifyToReturn(tenantId, toReturn);
    publish({ tenantId, branchId: order.branch_id, topic: 'kitchen', event: 'ticket_updated', data: { orderId } });
    await publishGuestOrderChange(order, 'order_updated');
  }
  return getOrder(tenantId, orderId);
}

// ============================================================ submit
// 5.31 #3: la cuenta ya está confirmada; manda los pedidos retenidos por el
// camino de siempre (atómico e idempotente). El que no puede salir (sin
// stock, sin ítems) deja de estar retenido: el cliente lo ve y lo corrige.
async function releaseHeldOrders(tenantId, sessionId, actor, { participantIds = null } = {}) {
  const submitted = [];
  const skipped = [];
  const ids = participantIds
    ? (await Promise.all(participantIds.map((p) => repo.listHeldOrdersOf(tenantId, sessionId, p)))).flat().sort((a, b) => a - b)
    : await repo.listHeldOrders(tenantId, sessionId);
  for (const id of ids) {
    try {
      await submitOrder(tenantId, id, { kind: 'staff', actorId: actor?.actorId ?? null, req: actor?.req });
      submitted.push(id);
    } catch (err) {
      await repo.clearHeld(tenantId, id);
      skipped.push({ orderId: id, reason: err.message });
    }
  }
  return { submitted, skipped };
}

// 5.31 #3: ¿hay que esperar al mozo? Tres niveles por sucursal:
//  - «Libre» (tables.confirm_first_qr_order = false): nunca.
//  - «Confirmar al abrir la mesa» (de fábrica): el primer pedido de una cuenta
//    abierta por QR, sin confirmar y sin nada mandado (las cuentas que ya
//    consumieron siguen directo).
//  - «Confirmar cada persona nueva» (además tables.qr_confirm_each_person):
//    también el primer pedido de cada persona que se suma después de que el
//    mozo confirmó la mesa (o a una mesa que abrió el mozo).
// Todo se lee con la conexión de la transacción (conn): pedir otra con la mesa
// bloqueada traba el servidor cuando se mandan varios pedidos juntos (5.41).
async function mustHold(tenantId, session, order, conn) {
  const on = (await settingsRepo.get(tenantId, 'tables.confirm_first_qr_order', session.branch_id, conn)) !== false;
  if (!on) return false;
  if (session.opened_by_kind === 'guest' && !session.confirmed_at) {
    return !(await repo.hasConsumedOrders(tenantId, session.id, conn));
  }
  const each = (await settingsRepo.get(tenantId, 'tables.qr_confirm_each_person', session.branch_id, conn)) === true;
  if (!each || !order.participant_id) return false;
  return !(await repo.personApproved(tenantId, session.id, order.participant_id, conn));
}

async function submitOrder(tenantId, orderId, actor) {
  // 5.13: la cuenta del pedido (session_id) se lee ANTES de la transacción:
  // un pedido nunca cambia de cuenta (cambiar de mesa mueve la cuenta entera).
  // Leerla adentro sin bloqueo fijaba la "foto" de la transacción antes de
  // los bloqueos, y un producto agregado en ese instante quedaba "en cola"
  // sin llegar a cocina y fuera del total. Ahora la primera lectura común
  // (listItems) ocurre con mesa y pedido ya bloqueados.
  const current = await repo.findOrder(tenantId, orderId);
  let confirmedNow = false; // 5.31 #3: este envío del personal confirmó la cuenta
  // Si MySQL corta por deadlock, se repite entera una vez (lo de después
  // del commit corre una sola vez).
  const result = await retryOnDeadlock(() => withTransaction(async (conn) => {
    confirmedNow = false;
    // Sesión antes que pedido: el mismo orden de locks que chargeSession.
    const session = current?.session_id ? await tablesRepo.lockSession(tenantId, current.session_id, conn) : null;
    const order = await repo.lockOrder(tenantId, orderId, conn);
    if (!order) throw new NotFoundError('Ese pedido no existe.');
    if (order.status === 'CONFIRMED' || order.status === 'QUEUED') return { order, alreadyConfirmed: true };
    if (!['DRAFT', 'REJECTED_STOCK'].includes(order.status)) {
      throw new ConflictError('Este pedido ya no se puede enviar.', { code: 'ORDER_NOT_SUBMITTABLE' });
    }
    assertSessionOpen(session);
    const items = await repo.listItems(tenantId, orderId, conn);
    if (!items.length) throw new ValidationError('El pedido no tiene ningún ítem.');

    // 5.31 #3: el primer pedido de una cuenta abierta por QR espera que el
    // mozo confirme que están sentados. Se decide con la mesa bloqueada (el
    // mismo bloqueo que toma la confirmación): o queda retenido y la
    // confirmación lo manda, o ve la cuenta ya confirmada y sigue directo.
    if (session && actor.kind === 'staff' && session.opened_by_kind === 'guest' && !session.confirmed_at) {
      // El mozo manda el pedido desde la mesa: está ahí, eso confirma.
      confirmedNow = await tablesRepo.confirmSession(tenantId, session.id, actor.actorId ?? null, conn);
    } else if (session && actor.kind !== 'staff') {
      if (await mustHold(tenantId, session, order, conn)) {
        // Suena con el primer retenido de la mesa y con cada persona nueva que queda esperando.
        const first = !(await repo.listHeldOrders(tenantId, session.id, conn)).length
          || (order.participant_id && !(await repo.listHeldOrdersOf(tenantId, session.id, order.participant_id, conn)).length);
        if (await repo.markHeld(tenantId, orderId, conn)) {
          await repo.recordEvent(tenantId, orderId, order.status, order.status, { actorKind: actor.kind, actorId: actor.actorId, reason: 'held_for_waiter' }, conn);
        }
        return { order, held: true, ring: first };
      }
    }

    const from = order.status;
    // Un pedido que ya estaba sin stock y vuelve a fallar no deja historial
    // nuevo: reenviarlo sin fin llenaba la base (5.31 #1).
    const again = from === 'REJECTED_STOCK';
    const recordStart = async () => {
      await repo.recordEvent(tenantId, orderId, from, 'SUBMITTED', { actorKind: actor.kind, actorId: actor.actorId }, conn);
      await repo.recordEvent(tenantId, orderId, 'SUBMITTED', 'VALIDATING_STOCK', { actorKind: 'system' }, conn);
    };
    if (!again) await recordStart();
    await repo.updateOrderStatus(tenantId, orderId, 'SUBMITTED', { ordered_at: 'now' }, conn);
    await repo.updateOrderStatus(tenantId, orderId, 'VALIDATING_STOCK', {}, conn);

    const stock = await validateAndReserveStock(tenantId, order.branch_id, items, conn, orderId);
    const simpleStock = stock.ok ? await validateAndDecrementSimpleStock(tenantId, items, conn) : { ok: true };
    if (!stock.ok || !simpleStock.ok) {
      if (!again) await repo.recordEvent(tenantId, orderId, 'VALIDATING_STOCK', 'REJECTED_STOCK', { actorKind: 'system', reason: 'stock' }, conn);
      await repo.updateOrderStatus(tenantId, orderId, 'REJECTED_STOCK', {}, conn);
      return { order, rejected: [...(stock.unavailable || []), ...(simpleStock.unavailable || [])] };
    }
    if (again) await recordStart();
    if (simpleStock.lowStock?.length) {
      for (const low of simpleStock.lowStock) {
        await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'StockLow', payload: low });
      }
    }

    await repo.setOrderTotals(tenantId, orderId, sumTotals(items), conn);
    await promotionsService.recomputeDiscountForOrder(tenantId, orderId, items, conn);
    await repo.recordEvent(tenantId, orderId, 'VALIDATING_STOCK', 'CONFIRMED', { actorKind: 'system' }, conn);
    await repo.updateOrderStatus(tenantId, orderId, 'CONFIRMED', { accepted_at: 'now' }, conn);

    // Ruteo a estaciones -> tickets de cocina.
    const byStation = new Map();
    for (const it of items) {
      const stationId = await kitchenRepo.resolveStationFor(tenantId, order.branch_id, it.product_id, null, conn);
      await repo.setItemStation(tenantId, it.id, stationId, conn);
      const key = stationId ?? 0;
      if (!byStation.has(key)) byStation.set(key, { stationId, items: [] });
      byStation.get(key).items.push(it);
    }
    const ticketIds = [];
    for (const grp of byStation.values()) {
      const no = await kitchenRepo.nextTicketNo(tenantId, order.branch_id, conn);
      const tid = await kitchenRepo.createTicket(tenantId, order.branch_id, orderId, grp.stationId, no, grp.items, conn);
      ticketIds.push({ id: tid, stationId: grp.stationId, no });
    }
    await repo.setItemKitchenStatus(tenantId, orderId, 'QUEUED', conn);
    await repo.recordEvent(tenantId, orderId, 'CONFIRMED', 'QUEUED', { actorKind: 'system' }, conn);
    await repo.updateOrderStatus(tenantId, orderId, 'QUEUED', {}, conn);

    if (order.session_id) {
      await repo.recomputeSessionTotal(tenantId, order.session_id, conn);
      await conn.query(
        `UPDATE table_sessions SET status = 'SERVING' WHERE tenant_id = :tenantId AND id = :sid AND status IN ('OPEN','ORDERING')`,
        { tenantId, sid: order.session_id }
      );
      // Una mesa ya PAID puede seguir pidiendo (ej. un postre después de
      // pagar) — recomputeSessionTotal recién subió total_amount, así que
      // si eso reabrió un saldo, el estado tiene que dejar de decir "ya
      // está saldada" (PAID -> PARTIALLY_PAID es una transición válida de
      // la máquina de estados, pensada justo para este caso). Sin esto la
      // mesa queda con un saldo real pero mostrando "saldada" para siempre.
      await conn.query(
        `UPDATE table_sessions SET status = 'PARTIALLY_PAID'
          WHERE tenant_id = :tenantId AND id = :sid AND status = 'PAID' AND paid_amount < total_amount`,
        { tenantId, sid: order.session_id }
      );
    }
    await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'OrderConfirmed', payload: { orderId, publicId: order.public_id } });
    for (const t of ticketIds) {
      await enqueue(conn, { tenantId, branchId: order.branch_id, type: 'KitchenTicketQueued', payload: { orderId, ticketId: t.id, stationId: t.stationId } });
    }
    return { order: await repo.findOrder(tenantId, orderId, conn), ticketIds };
  }));

  if (result.held) {
    // 5.31 #3: suena en el salón («Mesa 5: primer pedido por QR») y la mesa
    // se refresca para mostrar «Esperando al mozo».
    const sess = await tablesRepo.findSessionById(tenantId, result.order.session_id);
    if (result.ring && sess) {
      const table = await tablesRepo.findTable(tenantId, sess.table_id);
      publish({ tenantId, branchId: result.order.branch_id, topic: 'tables', event: 'qr_first_order',
        data: { sessionId: sess.id, tableId: sess.table_id, tableCode: table?.code ?? null, branchId: sess.branch_id } });
    }
    if (sess) publish({ tenantId, branchId: result.order.branch_id, topic: 'session', event: 'order_held', data: { sessionId: sess.public_id } });
    return { ...(await getOrder(tenantId, orderId)), held: true };
  }
  if (confirmedNow && current?.session_id) {
    // El mozo cargó o mandó un pedido en una mesa abierta por QR: está en la
    // mesa. Queda registrado y salen también los retenidos de los demás.
    await writeAudit({ req: actor.req, tenantId, branchId: result.order.branch_id, entityType: 'table_session', entityId: current.session_id,
      action: 'qr_opening_accept', after: { confirmed_by: actor.actorId ?? null, implicit: true, orderId } });
    publish({ tenantId, branchId: result.order.branch_id, topic: 'tables', event: 'session_updated', data: { sessionId: current.session_id, confirmed: true } });
    await releaseHeldOrders(tenantId, current.session_id, actor);
  }
  if (result.rejected) {
    // avisar a las pantallas que la disponibilidad cambió (caso obligatorio 8)
    publish({ tenantId, branchId: result.order.branch_id, topic: 'menu', event: 'availability_changed', data: { items: result.rejected } });
    if (result.order.session_id) {
      publish({ tenantId, branchId: result.order.branch_id, topic: 'session', event: 'menu_availability_changed',
        data: { sessionId: await sessionPublicId(result.order.session_id), items: result.rejected } });
    }
    // lenguaje humano, NUNCA un "409 Conflict" crudo en el texto (§59). El
    // status SÍ es 409: con 200 el frontend lo tomaba como éxito (falla 6).
    throw new DomainError(
      result.rejected.length === 1
        ? `Justo se agotó: ${result.rejected[0].name}. Sacalo del pedido y probá de nuevo.`
        : 'Algunos productos se quedaron sin stock. Revisá el pedido y probá de nuevo.',
      { status: 409, code: 'ITEM_UNAVAILABLE', details: { items: result.rejected } }
    );
  }
  if (!result.alreadyConfirmed) {
    publish({ tenantId, branchId: result.order.branch_id, topic: 'orders', event: 'order_confirmed', data: { orderId, publicId: result.order.public_id } });
    publish({ tenantId, branchId: result.order.branch_id, topic: 'kitchen', event: 'ticket_new', data: { orderId } });
    if (result.order.session_id) {
      publish({ tenantId, branchId: result.order.branch_id, topic: 'session', event: 'order_confirmed',
        data: { sessionId: await sessionPublicId(result.order.session_id), orderPublicId: result.order.public_id } });
    }
  }
  return getOrder(tenantId, orderId);
}

// ============================================================ cancelar
const TICKET_RANK = { QUEUED: 0, PREPARING: 1, READY: 2, DELIVERED: 3 };
// El ticket más avanzado del pedido (-1 si no tiene tickets).
async function furthestTicketRank(tenantId, orderId, conn = pool) {
  const [rows] = await conn.query('SELECT status FROM kitchen_tickets WHERE tenant_id = :tenantId AND order_id = :orderId', { tenantId, orderId });
  return rows.reduce((m, r) => Math.max(m, TICKET_RANK[r.status] ?? -1), -1);
}
function assertNotPartlyServed(rank) {
  if (rank >= TICKET_RANK.READY) {
    throw new ConflictError('Una parte de este pedido ya está lista o entregada, así que no se puede cancelar entero. Si algo no se sirvió, quitá sólo eso.', { code: 'ORDER_PARTLY_SERVED' });
  }
}

// Si coincide con cocina avanzando el mismo pedido, MySQL puede cortar una
// de las dos ("Deadlock"): se repite entera una vez (5.9). Es seguro: antes de
// la transacción sólo lee/valida y lo de después corre sólo si se guardó.
function cancelOrder(tenantId, orderId, opts = {}, actor) {
  return retryOnDeadlock(() => cancelOrderOnce(tenantId, orderId, opts, actor));
}
async function cancelOrderOnce(tenantId, orderId, { reason } = {}, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  if (TERMINAL.has(order.status)) return getOrder(tenantId, orderId);
  if (['READY', 'DELIVERED'].includes(order.status)) {
    throw new ConflictError('El pedido ya está listo o entregado; no se puede cancelar.');
  }
  // R5/A1 (2026-12-09): el estado del pedido es el de su ticket MENOS
  // avanzado, así que un pedido con una parte ya servida figuraba "en cola".
  // Para cancelar se mira el ticket MÁS avanzado (mismas reglas de siempre).
  const furthest = await furthestTicketRank(tenantId, orderId);
  assertNotPartlyServed(furthest);
  const effPreparing = order.status === 'PREPARING' || furthest >= TICKET_RANK.PREPARING;

  if (actor.kind !== 'staff' && order.held_at && ['DRAFT', 'REJECTED_STOCK'].includes(order.status)) {
    throw new ConflictError(HELD_MSG, { code: 'ORDER_HELD' });
  }
  if (actor.kind === 'guest' && (!GUEST_CANCELLABLE.has(order.status) || effPreparing)) {
    throw new ForbiddenError('El pedido ya está en preparación. Pedile al personal que lo cancele.');
  }
  if (actor.kind === 'staff' && effPreparing && !actor.canCancelAfterPrep) {
    throw new ForbiddenError('Cancelar un pedido en preparación requiere el permiso "orders:cancel_after_prep".', { details: { permission: 'orders:cancel_after_prep' } });
  }
  // Pedido ya cobrado (falla 5): cancelarlo NO devuelve dinero (las
  // devoluciones están congeladas por decisión del dueño). Se exige motivo,
  // queda auditado como cancel_paid y aparece en conciliación para revisar.
  const wasPaid = ['PAID', 'PARTIALLY_PAID'].includes(order.payment_status);
  if (wasPaid && actor.kind === 'guest') {
    throw new ForbiddenError('Este pedido ya está cobrado. Pedile al personal que lo cancele.');
  }
  if (wasPaid && !(reason && reason.trim().length >= 3)) {
    throw new ValidationError('Este pedido ya está cobrado: escribí el motivo de la cancelación. El dinero no se devuelve solo; queda anotado para revisar.');
  }

  const payIds = await paidMoney.findPayments(tenantId, order);
  let toReturn = 0;
  await withTransaction(async (conn) => {
    const payments = await paidMoney.lockPayments(tenantId, payIds, conn);
    // 5.13: mesa antes que pedido, como el envío y el cobro (antes era al
    // revés y podía trabarse con ellos). lockSession no exige mesa abierta:
    // cancelar en una mesa cerrada sigue funcionando.
    if (order.session_id) await tablesRepo.lockSession(tenantId, order.session_id, conn);
    const fresh = await repo.lockOrder(tenantId, orderId, conn);
    if (TERMINAL.has(fresh.status)) return;
    paidMoney.assertSamePayment(order, fresh);
    const loose = payIds ? await paidMoney.loose(tenantId, order, payments, conn) : null;
    // Re-chequeo con el pedido bloqueado: cocina pudo avanzar un ticket recién.
    assertNotPartlyServed(await furthestTicketRank(tenantId, orderId, conn));
    const wasConfirmed = ['CONFIRMED', 'QUEUED', 'PREPARING'].includes(fresh.status);
    if (wasConfirmed) {
      await repo.recordEvent(tenantId, orderId, fresh.status, 'CANCEL_REQUESTED', { actorKind: actor.kind, actorId: actor.actorId, reason }, conn);
      await repo.updateOrderStatus(tenantId, orderId, 'CANCEL_REQUESTED', {}, conn);
    }
    await repo.recordEvent(tenantId, orderId, 'CANCEL_REQUESTED', 'CANCELLED', { actorKind: actor.kind, actorId: actor.actorId, reason }, conn);
    await repo.updateOrderStatus(tenantId, orderId, 'CANCELLED', { cancelled_at: 'now', cancel_reason: reason ?? null }, conn);
    await conn.query(`DELETE FROM kitchen_tickets WHERE tenant_id = :tenantId AND order_id = :orderId`, { tenantId, orderId });
    await releaseStockFor(tenantId, orderId, conn);
    // Stock simple: sólo se descontó si el pedido llegó a confirmarse
    // (submitOrder / staff-amend) — restaurarlo para un DRAFT nunca
    // decrementado inflaría el stock de la nada.
    if (wasConfirmed) await restoreSimpleStockFor(tenantId, orderId, conn);
    if (fresh.session_id) {
      await repo.recomputeSessionTotal(tenantId, fresh.session_id, conn);
      if (payIds) toReturn = await paidMoney.release(tenantId, order, payments, loose, { cancelled: true, reason, actorId: actor.actorId }, conn);
      await resyncSessionStatus(tenantId, fresh.session_id, conn);
    }
    await enqueue(conn, { tenantId, branchId: fresh.branch_id, type: 'OrderCancelled', payload: { orderId, reason } });
  });
  await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order', entityId: orderId, action: wasPaid ? 'cancel_paid' : 'cancel', before: { status: order.status, paymentStatus: order.payment_status }, ...(toReturn > 0 ? { after: toReturnAudit(toReturn) } : {}), reason });
  notifyToReturn(tenantId, toReturn);
  publish({ tenantId, branchId: order.branch_id, topic: 'orders', event: 'order_cancelled', data: { orderId } });
  publish({ tenantId, branchId: order.branch_id, topic: 'kitchen', event: 'ticket_removed', data: { orderId } });
  await publishGuestOrderChange(order, 'order_cancelled');
  return getOrder(tenantId, orderId);
}

async function setPriority(tenantId, orderId, priority, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  await repo.updateOrderPriority(tenantId, orderId, priority, pool);
  await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order', entityId: orderId, action: 'set_priority', before: { priority: order.priority }, after: { priority } });
  publish({ tenantId, branchId: order.branch_id, topic: 'kitchen', event: 'ticket_updated', data: { orderId, priority } });
  return getOrder(tenantId, orderId);
}

async function verifyAge(tenantId, orderId, itemId, result, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  const item = await repo.findItem(tenantId, orderId, itemId);
  if (!item) throw new NotFoundError('Ese ítem no existe.');
  if (item.age_check === 'NONE') throw new ValidationError('Ese ítem no requiere verificación de edad.');
  await repo.setItemAgeCheck(tenantId, itemId, result, pool);
  await writeAudit({ req: actor.req, tenantId, branchId: order.branch_id, entityType: 'order_item', entityId: itemId, action: 'age_check', after: { result } });
  return getOrder(tenantId, orderId);
}

async function completeOrder(tenantId, orderId, actor) {
  const order = await repo.findOrder(tenantId, orderId);
  if (!order) throw new NotFoundError('Ese pedido no existe.');
  if (order.status === 'COMPLETED') return getOrder(tenantId, orderId);
  assertTransition(order.status, 'COMPLETED');
  await repo.recordEvent(tenantId, orderId, order.status, 'COMPLETED', { actorKind: actor.kind, actorId: actor.actorId });
  await repo.updateOrderStatus(tenantId, orderId, 'COMPLETED', { completed_at: 'now' });
  return getOrder(tenantId, orderId);
}

// ============================================================ listados
async function listOrders(tenantId, filters) {
  const orders = await repo.listOrders(tenantId, filters);
  return Promise.all(orders.map(async (o) => ({ ...o, items: await repo.listItems(tenantId, o.id) })));
}

async function getOrderEvents(tenantId, orderId) {
  const o = await repo.findOrder(tenantId, orderId);
  if (!o) throw new NotFoundError('Ese pedido no existe.');
  return repo.listEvents(tenantId, orderId);
}

// -------- vista del comensal
// Envío del comensal: 'own' (por defecto: "Ya pedimos todo" manda sólo lo
// propio; lo de toda la mesa lo cierra el mozo) o 'table' (manda lo de todos).
async function guestSendScope(tenantId, branchId) {
  const v = await settingsRepo.get(tenantId, 'orders.guest_send_scope', branchId).catch(() => null);
  return v === 'table' ? 'table' : 'own';
}

async function listGuestOrders(scope) {
  const { tenantId, sessionId, participantId } = scope;
  const all = await repo.listOrders(tenantId, { sessionId });
  const mine = [];
  const othersByParticipant = new Map();
  for (const o of all) {
    if (o.participant_id === participantId) {
      mine.push({ ...o, held: !!o.held_at && ['DRAFT', 'REJECTED_STOCK'].includes(o.status), items: await repo.listItems(tenantId, o.id) });
    } else if (o.status !== 'DRAFT' && o.status !== 'CANCELLED') {
      const k = o.participant_id;
      if (!othersByParticipant.has(k)) othersByParticipant.set(k, { orderCount: 0, total: 0 });
      const agg = othersByParticipant.get(k);
      agg.orderCount++;
      agg.total = fromCents(toCents(String(agg.total)) + toCents(o.total));
    }
  }
  const drafts = await repo.draftOrdersInSession(tenantId, sessionId);
  // Sólo borradores CON ítems: uno vacío (agregó y quitó) no es "alguien
  // está pidiendo" y dejaba activo "Ya pedimos todo" sin nada que avisar.
  // Un pedido retenido esperando al mozo (5.31 #3) ya se mandó: no es «eligiendo».
  const heldNow = new Set(all.filter((o) => o.held_at && o.status === 'DRAFT').map((o) => o.id));
  const someoneElseOrdering = drafts.filter((d) => d.participant_id !== participantId && Number(d.item_count) > 0 && !heldNow.has(d.id));

  const [[session]] = await pool.query(
    `SELECT total_amount, currency, order_mode, status, branch_id FROM table_sessions WHERE tenant_id = :tenantId AND id = :sessionId`,
    { tenantId, sessionId }
  );
  // Quién ya pidió, quién está eligiendo y quién todavía nada (envío individual).
  const sent = new Set(all.filter((o) => !['DRAFT', 'CANCELLED', 'REJECTED_STOCK'].includes(o.status)).map((o) => o.participant_id));
  const choosing = new Set(drafts.filter((d) => Number(d.item_count) > 0 && !heldNow.has(d.id)).map((d) => d.participant_id));
  const people = (await tablesRepo.listParticipants(tenantId, sessionId)).filter((p) => !p.left_at);
  const tableStatus = people.map((p) => ({
    name: p.nickname || p.display_name,
    isYou: p.id === participantId,
    state: choosing.has(p.id) ? 'choosing' : sent.has(p.id) ? 'sent' : 'nothing',
  }));
  const sendScope = await guestSendScope(tenantId, scope.branchId ?? session?.branch_id ?? null); // misma fuente que close-all
  return {
    sendScope,
    tableStatus,
    mine,
    tableTotal: session ? session.total_amount : '0.00',
    currency: session ? session.currency : 'ARS',
    orderMode: session ? session.order_mode : 'INDIVIDUAL',
    othersSummary: [...othersByParticipant.values()],
    someoneElseOrdering: someoneElseOrdering.map((d) => ({ name: d.display_name || 'Alguien' })),
  };
}

// "Ya terminamos de pedir": confirma de una vez todos los pedidos SIN
// CONFIRMAR de la mesa (no sólo los del que aprieta el botón) — pedido
// explícito de la aceptación, para que quede claro para cocina/mozo que ya
// pueden servir en vez de esperar a que cada persona confirme por separado.
// Un borrador vacío (alguien abrió "agregar" y no llegó a sumar nada) se
// salta en vez de romper todo el lote.
async function submitAllDraftsInSession(tenantId, sessionId, actor, { participantId = null } = {}) {
  // participantId: sólo los borradores de esa persona (envío individual del comensal).
  const drafts = (await repo.draftOrdersInSession(tenantId, sessionId))
    .filter((d) => participantId == null || d.participant_id === participantId);
  const submitted = [];
  const skipped = [];
  const held = []; // 5.31 #3: retenidos esperando al mozo (no fueron a cocina)
  for (const d of drafts) {
    try {
      const r = await submitOrder(tenantId, d.id, actor);
      (r?.held ? held : submitted).push(d.id);
    } catch (err) {
      skipped.push({ orderId: d.id, participant: d.display_name, reason: err.message });
    }
  }
  return { submitted, skipped, held };
}

// Aviso a la mesa (topic 'session') de un cambio que hizo el personal en un
// pedido: así el celular del comensal muestra lo mismo que ven mozo y cocina.
async function publishGuestOrderChange(order, event) {
  if (!order.session_id) return;
  publish({ tenantId: order.tenant_id, branchId: order.branch_id, topic: 'session', event,
    data: { sessionId: await sessionPublicId(order.session_id), orderPublicId: order.public_id } });
}

async function sessionPublicId(sessionId) {
  const [[row]] = await pool.query(`SELECT public_id FROM table_sessions WHERE id = :id`, { id: sessionId });
  return row ? row.public_id : null;
}

module.exports = {
  releaseHeldOrders,
  createOrder, getOrder, addItem, updateItem, removeItem, submitOrder, submitAllDraftsInSession, guestSendScope,
  cancelOrder, setPriority, verifyAge, completeOrder,
  listOrders, getOrderEvents, listGuestOrders,
  // seams para la Fase 5
  _validateAndReserveStock: validateAndReserveStock,
};
