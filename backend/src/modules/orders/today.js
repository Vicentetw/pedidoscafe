// Desde cuándo es «hoy» en la hora de la sucursal, en UTC para la base. Lo usan
// «📋 Pedidos» y los números del menú: tienen que cortar igual.
function todaySinceUtc(timezone, now = new Date()) {
  const off = require('../analytics/analytics.service')._tzOffsetMinutes(timezone, now); // minutos a sumar a UTC
  const local = new Date(now.getTime() + off * 60000);
  const midnightLocalAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - off * 60000;
  return new Date(midnightLocalAsUtc).toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { todaySinceUtc };
