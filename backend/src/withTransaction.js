const pool = require('./db');

// Único lugar que abre transacciones. Los repositories aceptan un `conn`
// opcional (default: el pool) para poder participar de la transacción del
// service que los llama, o correr sueltos.
//
//   await withTransaction(async (conn) => {
//     await stockRepo.reserve(tenantId, ..., conn);
//     await orderRepo.setStatus(tenantId, orderId, 'CONFIRMED', conn);
//   });
//
// Si el callback tira, se hace ROLLBACK y se re-lanza el error tal cual.
async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* la conexión ya puede estar rota; el release de abajo la descarta */
    }
    throw err;
  } finally {
    conn.release();
  }
}

// Reintenta UNA vez si MySQL cortó la transacción por "Deadlock" (1213): la
// transacción ya se deshizo entera, así que repetir es seguro siempre que
// `fn` vuelva a leer y validar todo (KNOWN_ISSUES 5.9: cancelar vs. avanzar
// en cocina). Sólo para operaciones que cumplen eso; no es un default.
const isDeadlock = (err) => err && (err.code === 'ER_LOCK_DEADLOCK' || err.errno === 1213);
async function retryOnDeadlock(fn, tries = 2) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isDeadlock(err) || i >= tries) throw err;
    }
  }
}

module.exports = { withTransaction, retryOnDeadlock };
