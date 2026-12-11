// Fase 0 del análisis docs/analisis-mejoras-pedidos-mesa.md (2026-12-10):
// pruebas de DIAGNÓSTICO de la carrera "un comensal agrega (o saca) un
// producto mientras el mozo manda los pedidos de la mesa a cocina".
//
// Primero entraron como `todo` (fallaban: carrera reproducida). Con el
// arreglo de la Fase 2 (5.13, autorizado por el dueño 2026-12-10) pasan a
// ser pruebas normales: tienen que pasar siempre.
//
// La carrera se fuerza sin azar reemplazando un momento `repo.findOrder`
// (mismo patrón que payments-mp-expire.test.js con el proveedor de MP):
//  - Escenario 1: el comensal lee "borrador" justo ANTES de que el mozo
//    mande todo; el envío termina y recién después se guarda el producto.
//  - Escenario 2: el envío ya empezó (leyó el pedido) y el comensal
//    guarda el producto en el medio. Necesita 2 conexiones a la base.
require('../src/config');
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { config } = require('../src/config');
const { resetTenant } = require('./helpers/db');
const { openCash } = require('./helpers/cash');
const tablesRepo = require('../src/modules/tables/tables.repository');
const tablesSvc = require('../src/modules/tables/tables.service');
const orderSvc = require('../src/modules/orders/orders.service');
const ordersRepo = require('../src/modules/orders/orders.repository');

const T = 998430;
const guest = { kind: 'guest', actorId: null };
const staff = { kind: 'staff', actorId: null, canAmendPaid: false, canCancelAfterPrep: false };
const ctx = {};
let n = 0;
const realFindOrder = ordersRepo.findOrder;
const TWO_CONNS = config.db.connectionLimit >= 2;

before(async () => {
  await resetTenant(T);
  await db.query('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)', [T, 'Carrera', 'carrera-envio-test']);
  const [b] = await db.query('INSERT INTO branches (tenant_id, code, name) VALUES (?, ?, ?)', [T, 'centro', 'Centro']);
  ctx.branchId = b.insertId;
  await openCash(T, b.insertId);
  const [m] = await db.query('INSERT INTO menus (tenant_id, branch_id, code, name) VALUES (?, NULL, ?, ?)', [T, 'p', 'P']);
  const [c] = await db.query('INSERT INTO menu_categories (tenant_id, menu_id, code, name) VALUES (?, ?, ?, ?)', [T, m.insertId, 'g', 'G']);
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price) VALUES (?, ?, ?, ?, ?)', [T, c.insertId, 'cafe', 'Café', '1000.00']);
  // La medialuna controla stock: así se ve si el agregado en carrera lo descuenta.
  await db.query('INSERT INTO products (tenant_id, category_id, code, name, base_price, track_stock, stock_qty) VALUES (?, ?, ?, ?, ?, 1, 50)', [T, c.insertId, 'medialuna', 'Medialuna', '500.00']);
});

afterEach(() => { ordersRepo.findOrder = realFindOrder; });

after(async () => {
  ordersRepo.findOrder = realFindOrder;
  await resetTenant(T);
  await db.end().catch(() => {});
});

// Mesa con un comensal y un borrador con 1 café.
async function mesaConBorrador() {
  n += 1;
  const [t] = await db.query('INSERT INTO tables (tenant_id, branch_id, code) VALUES (?, ?, ?)', [T, ctx.branchId, `C${n}`]);
  const qr = await tablesRepo.createQrToken(T, ctx.branchId, t.insertId);
  const started = await tablesSvc.startSession(qr, { displayName: `Cli${n}` }, {});
  const [[part]] = await db.query('SELECT id FROM session_participants WHERE public_id = ?', [started.participant.id]);
  const [[sess]] = await db.query('SELECT id FROM table_sessions WHERE public_id = ?', [started.session.id]);
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, sessionId: sess.id, participantId: part.id, channel: 'TABLE' }, guest);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 1 }, guest);
  return { sessionId: sess.id, participantId: part.id, orderId: o.id };
}

// Productos de pedidos ya enviados que NO tienen ninguna línea en cocina.
async function sinCocina(sessionId) {
  const [rows] = await db.query(
    `SELECT oi.id, oi.name_snapshot, o.status, oi.kitchen_status FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
      WHERE o.tenant_id = ? AND o.session_id = ? AND o.status NOT IN ('DRAFT','REJECTED_STOCK','CANCELLED')
        AND NOT EXISTS (SELECT 1 FROM kitchen_ticket_items kti WHERE kti.order_item_id = oi.id)`,
    [T, sessionId]
  );
  return rows;
}
// Lo que se le cobraría al comensal con "Pagar mi parte" (misma consulta que usa el cobro).
async function miParte(sessionId, participantId) {
  return (await ordersRepo.totalsByParticipant(T, sessionId)).get(participantId) ?? 0;
}
// Suma de los productos que SÍ llegaron a cocina.
async function enCocina(sessionId, participantId) {
  const [[r]] = await db.query(
    `SELECT COALESCE(SUM(oi.line_total),0) s FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.tenant_id = ? AND o.session_id = ? AND o.participant_id = ?
        AND EXISTS (SELECT 1 FROM kitchen_ticket_items kti WHERE kti.order_item_id = oi.id)`,
    [T, sessionId, participantId]
  );
  return Number(r.s);
}
const stockMedialuna = async () => (await db.query("SELECT stock_qty FROM products WHERE tenant_id = ? AND code = 'medialuna'", [T]))[0][0].stock_qty;
const pedido = async (id) => (await db.query('SELECT status, total FROM orders WHERE id = ?', [id]))[0][0];
const itemsDe = async (id) => (await db.query('SELECT name_snapshot, line_total, kitchen_status FROM order_items WHERE order_id = ? ORDER BY id', [id]))[0];

// Hace que la PRÓXIMA lectura del pedido `orderId` (sin conexión de
// transacción = la del comensal, o con conexión = la del envío) dispare
// `mientras` antes de devolver lo que leyó.
function enElMedio(orderId, { dentroDeTransaccion }, mientras) {
  let armed = true;
  ordersRepo.findOrder = async (tenantId, id, conn) => {
    const row = await realFindOrder(tenantId, id, conn);
    if (armed && Number(id) === Number(orderId) && (dentroDeTransaccion == null || !!conn === dentroDeTransaccion)) {
      armed = false;
      await mientras();
    }
    return row;
  };
}

// ------------------------------------------------------------ controles (deben pasar)
test('control: sin carrera, mandar todo deja cada producto con su línea en cocina', async () => {
  const m = await mesaConBorrador();
  await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest);
  const r = await orderSvc.submitAllDraftsInSession(T, m.sessionId, staff);
  assert.deepEqual(r.submitted, [m.orderId]);
  assert.equal((await pedido(m.orderId)).status, 'QUEUED');
  assert.deepEqual(await sinCocina(m.sessionId), []);
  assert.equal(await miParte(m.sessionId, m.participantId), await enCocina(m.sessionId, m.participantId));
});

test('control: después de mandado, el comensal ya no puede agregar (409 ORDER_NOT_EDITABLE)', async () => {
  const m = await mesaConBorrador();
  await orderSvc.submitAllDraftsInSession(T, m.sessionId, staff);
  await assert.rejects(
    orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest),
    (e) => e.code === 'ORDER_NOT_EDITABLE'
  );
  assert.deepEqual(await sinCocina(m.sessionId), []);
});

// ------------------------------------------------------------ escenario 1
// El comensal toca "+" y, entre que su celular ve el pedido como borrador
// y se guarda el producto, el mozo manda todo a cocina.
test('escenario 1: el comensal agrega mientras el mozo manda todo — el producto NO debe quedar cobrado sin llegar a cocina', async () => {
  const m = await mesaConBorrador();
  const stockAntes = await stockMedialuna();
  let envio;
  enElMedio(m.orderId, { dentroDeTransaccion: false }, async () => {
    envio = await orderSvc.submitAllDraftsInSession(T, m.sessionId, staff);
  });
  let agregado = null;
  try { await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest); agregado = 'ok'; } catch (e) { agregado = e.code || e.message; }

  assert.deepEqual(envio.submitted, [m.orderId], 'el mozo mandó el pedido');
  const huerfanos = await sinCocina(m.sessionId);
  const parte = await miParte(m.sessionId, m.participantId);
  const cocina = await enCocina(m.sessionId, m.participantId);
  const diag = `agregado=${agregado} | pedido=${JSON.stringify(await pedido(m.orderId))} | items=${JSON.stringify(await itemsDe(m.orderId))} | sinCocina=${JSON.stringify(huerfanos)} | miParte=${parte} enCocina=${cocina} | stock medialuna ${stockAntes}→${await stockMedialuna()}`;
  // Lo correcto: o el agregado se rechaza (409), o el producto llega a cocina.
  assert.deepEqual(huerfanos, [], `hay productos en un pedido enviado sin línea en cocina. ${diag}`);
  assert.equal(parte, cocina, `"mi parte" cobra algo que cocina no recibió. ${diag}`);
});

test('escenario 1 (sacar): el comensal saca un producto mientras el mozo manda todo — no debe borrarse de un pedido ya en cocina', async () => {
  const m = await mesaConBorrador();
  await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest);
  const [[med]] = await db.query("SELECT id FROM order_items WHERE order_id = ? AND name_snapshot = 'Medialuna'", [m.orderId]);
  const stockAntes = await stockMedialuna();
  enElMedio(m.orderId, { dentroDeTransaccion: false }, async () => {
    await orderSvc.submitAllDraftsInSession(T, m.sessionId, staff);
  });
  let sacado = null;
  try { await orderSvc.removeItem(T, m.orderId, med.id, guest); sacado = 'ok'; } catch (e) { sacado = e.code || e.message; }
  const [[kti]] = await db.query('SELECT COUNT(*) n FROM kitchen_ticket_items kti JOIN kitchen_tickets kt ON kt.id = kti.ticket_id WHERE kt.order_id = ?', [m.orderId]);
  const diag = `sacado=${sacado} | pedido=${JSON.stringify(await pedido(m.orderId))} | items=${JSON.stringify(await itemsDe(m.orderId))} | líneas en cocina=${kti.n} | stock medialuna ${stockAntes}→${await stockMedialuna()}`;
  // Lo correcto: el pedido ya está en cocina → el comensal recibe 409 y cocina conserva las 2 líneas.
  assert.equal(sacado, 'ORDER_NOT_EDITABLE', `se borró un producto de un pedido ya enviado. ${diag}`);
  assert.equal(kti.n, 2, `cocina perdió una línea sin aviso. ${diag}`);
});

// ------------------------------------------------------------ escenario 2
// El envío ya leyó el pedido y, antes de tomar los bloqueos, el comensal
// guarda un producto (otra conexión). Con 1 sola conexión esto se colgaría.
// Guardia: con la lectura de la cuenta FUERA de la transacción, un agregado
// en ese instante entra antes del envío y llega a cocina. Si alguien vuelve
// a leer el pedido adentro antes de los bloqueos, esta prueba vuelve a fallar.
test('escenario 2: el comensal agrega mientras el envío ya empezó — todo producto del pedido enviado debe llegar a cocina y estar en el total', { skip: !TWO_CONNS && 'necesita DB_CONNECTION_LIMIT >= 2' }, async () => {
  const m = await mesaConBorrador();
  let agregado = null;
  // Se dispara en la PRIMERA lectura que haga el envío (dentro o fuera de su transacción).
  enElMedio(m.orderId, { dentroDeTransaccion: null }, async () => {
    try { await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest); agregado = 'ok'; } catch (e) { agregado = e.code || e.message; }
  });
  await orderSvc.submitOrder(T, m.orderId, staff);

  const p = await pedido(m.orderId);
  const items = await itemsDe(m.orderId);
  const suma = items.reduce((a, i) => a + Number(i.line_total), 0);
  const huerfanos = await sinCocina(m.sessionId);
  const diag = `agregado=${agregado} | pedido=${JSON.stringify(p)} | items=${JSON.stringify(items)} | sinCocina=${JSON.stringify(huerfanos)}`;
  assert.deepEqual(huerfanos, [], `hay productos marcados para cocina sin línea en cocina. ${diag}`);
  assert.equal(Number(p.total), suma, `el total del pedido no incluye todo lo que tiene. ${diag}`);
});

// ------------------------------------------------------------ choque (deadlock)
// MySQL corta una de dos transacciones que se bloquean mutuamente (error
// 1213). Se simula una vez y se espera que la operación se repita sola en
// vez de devolverle un error 500 al mozo o al comensal.
function chocaUnaVez(nombre) {
  const real = ordersRepo[nombre];
  let veces = 0;
  ordersRepo[nombre] = async (...a) => {
    if (veces++ === 0) { const e = new Error('Deadlock found when trying to get lock'); e.errno = 1213; e.code = 'ER_LOCK_DEADLOCK'; throw e; }
    return real(...a);
  };
  return () => { ordersRepo[nombre] = real; };
}

test('choque: si MySQL corta el envío por deadlock, se repite solo y el pedido llega a cocina', async () => {
  const m = await mesaConBorrador();
  const restore = chocaUnaVez('lockOrder');
  try { await orderSvc.submitOrder(T, m.orderId, staff); } finally { restore(); }
  assert.equal((await pedido(m.orderId)).status, 'QUEUED');
  assert.deepEqual(await sinCocina(m.sessionId), []);
});

test('choque: si MySQL corta un agregado por deadlock, se repite solo', async () => {
  const m = await mesaConBorrador();
  const restore = chocaUnaVez('addItem');
  try { await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest); } finally { restore(); }
  assert.equal((await itemsDe(m.orderId)).length, 2);
});

// Carrera real: el envío ya tiene la mesa bloqueada y el comensal toca "+".
// El agregado tiene que esperar y, como el pedido ya salió, recibir 409.
test('escenario 3: el envío tiene la mesa bloqueada y el comensal agrega — espera y recibe 409, nada queda sin cocina', { skip: !TWO_CONNS && 'necesita DB_CONNECTION_LIMIT >= 2' }, async () => {
  const m = await mesaConBorrador();
  const realLockOrder = ordersRepo.lockOrder;
  let agregado = null;
  let pendiente = null;
  ordersRepo.lockOrder = async (...a) => {
    if (!pendiente) {
      pendiente = orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, guest)
        .then(() => { agregado = 'ok'; }, (e) => { agregado = e.code || e.message; });
      await new Promise((r) => setTimeout(r, 200)); // el agregado queda esperando el bloqueo de la mesa
    }
    return realLockOrder(...a);
  };
  try { await orderSvc.submitOrder(T, m.orderId, staff); } finally { ordersRepo.lockOrder = realLockOrder; }
  await pendiente;
  assert.equal(agregado, 'ORDER_NOT_EDITABLE');
  assert.deepEqual(await sinCocina(m.sessionId), []);
  assert.equal((await itemsDe(m.orderId)).length, 1);
});

test('choque: cambiar cantidad y sacar también se repiten solos', async () => {
  const m = await mesaConBorrador();
  const [[it]] = await db.query('SELECT id FROM order_items WHERE order_id = ?', [m.orderId]);
  let restore = chocaUnaVez('updateItemQty');
  try { await orderSvc.updateItem(T, m.orderId, it.id, { qty: 3 }, guest); } finally { restore(); }
  assert.equal((await db.query('SELECT qty FROM order_items WHERE id = ?', [it.id]))[0][0].qty, 3);
  restore = chocaUnaVez('deleteItem');
  try { await orderSvc.removeItem(T, m.orderId, it.id, guest); } finally { restore(); }
  assert.equal((await itemsDe(m.orderId)).length, 0);
});

test('choque: un agregado del personal a un pedido ya en cocina se repite sin duplicar ticket, stock ni auditoría', async () => {
  const m = await mesaConBorrador();
  await orderSvc.submitOrder(T, m.orderId, staff);
  const stockAntes = await stockMedialuna();
  const encargado = { kind: 'staff', actorId: null, canAmendPaid: true, canCancelAfterPrep: false };
  const restore = chocaUnaVez('addItem');
  try { await orderSvc.addItem(T, m.orderId, { productCode: 'medialuna', qty: 1 }, encargado); } finally { restore(); }
  assert.deepEqual(await sinCocina(m.sessionId), []);
  assert.equal(await stockMedialuna(), stockAntes - 1, 'el stock baja una sola vez');
  const [[tk]] = await db.query('SELECT COUNT(*) n FROM kitchen_tickets WHERE order_id = ?', [m.orderId]);
  assert.equal(tk.n, 2, 'el ticket original y uno solo por el agregado');
  const [[au]] = await db.query("SELECT COUNT(*) n FROM audit_log WHERE tenant_id = ? AND action = 'amend_add' AND entity_id = ?", [T, String(m.orderId)]);
  assert.equal(au.n, 1, 'una sola auditoría');
});

test('mostrador (sin mesa): agregar y mandar siguen funcionando', async () => {
  const o = await orderSvc.createOrder(T, { branchId: ctx.branchId, channel: 'COUNTER' }, staff);
  await orderSvc.addItem(T, o.id, { productCode: 'cafe', qty: 2 }, staff);
  await orderSvc.submitOrder(T, o.id, staff);
  const p = await pedido(o.id);
  assert.equal(p.status, 'QUEUED');
  assert.equal(p.total, '2000.00');
});
