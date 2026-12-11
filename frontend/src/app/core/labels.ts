import { Pipe, PipeTransform } from '@angular/core';

const PESOS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const PESOS_CENTS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "$ 12.300" (o "$ 12.300,50" si hay centavos): montos con signo de pesos y
 *  puntos de miles, iguales en todas las pantallas. Sólo formatea: no redondea
 *  ni cambia ningún cálculo. */
export function pesos(v: string | number | null | undefined): string {
  const n = Number(v ?? 0);
  const x = Number.isFinite(n) ? n : 0;
  return Math.round(x * 100) % 100 === 0 ? PESOS.format(x) : PESOS_CENTS.format(x);
}

// Textos en castellano para los códigos internos del sistema (auditoría G3).
// Un solo lugar: si el backend suma un código nuevo, se agrega acá. Lo que
// no está en el diccionario se muestra tal cual, para no esconder datos.
const LABELS = {
  order: {
    DRAFT: 'Sin confirmar', SUBMITTED: 'Recibido', VALIDATING_STOCK: 'Validando stock', CONFIRMED: 'Confirmado',
    QUEUED: 'En cola', PREPARING: 'Preparando', READY: 'Listo', DELIVERED: 'Entregado', COMPLETED: 'Cerrado',
    CANCEL_REQUESTED: 'Cancelando…', CANCELLED: 'Cancelado', REJECTED_STOCK: 'Sin stock',
  },
  payStatus: { UNPAID: 'Sin cobrar', PARTIALLY_PAID: 'Pago parcial', PAID: 'Cobrado', REFUNDED: 'Devuelto' },
  channel: { TABLE: 'Mesa', COUNTER: 'Mostrador', TAKEAWAY: 'Para llevar', DELIVERY: 'Delivery' },
  payKind: { ORDER: 'Pedido', SESSION_SPLIT: 'Parte de una mesa', SESSION_GROUP: 'Mesa completa' },
  provider: { CASH: 'Efectivo', MERCADOPAGO: 'Mercado Pago' },
  session: {
    OPEN: 'Abierta', ORDERING: 'Pidiendo', SERVING: 'Sirviendo', BILL_REQUESTED: 'Pide la cuenta',
    PARTIALLY_PAID: 'Pago parcial', PAID: 'Saldada', CLOSED: 'Cerrada', FORCE_CLOSED: 'Cerrada a la fuerza', ABANDONED: 'Abandonada',
  },
  orderMode: { GROUP: 'Un pedido para la mesa', INDIVIDUAL: 'Cada uno lo suyo', SPLIT: 'Cuenta dividida' },
  cashSession: { OPEN: 'Abierta', CLOSED: 'Cerrada' },
  cashMove: { SALE: 'Venta', REFUND: 'Devolución', PAYOUT: 'Retiro', DEPOSIT: 'Ingreso', ADJUST: 'Ajuste', OPENING: 'Apertura' },
  stockMove: {
    PURCHASE: 'Compra', WASTE: 'Merma', ADJUST: 'Ajuste', RESERVE: 'Reservado', RELEASE: 'Liberado', RELEASED: 'Liberado',
    CONSUME: 'Usado', CONSUMED: 'Usado',
  },
  loyalty: { EARN: 'Sumó', REDEEM: 'Canjeó', ADJUST: 'Ajuste' },
  promoStatus: { ACTIVE: 'Activa', INACTIVE: 'Pausada' },
  promoCondition: {
    BRANCH: 'Sucursal', CATEGORY: 'Categoría', PRODUCT: 'Producto', TIME: 'Horario', DAY: 'Días',
    MIN_QTY: 'Cantidad mínima', CUSTOMER_TIER: 'Nivel del cliente', MIN_AMOUNT: 'Monto mínimo',
  },
  deviceKind: { BUZZER: 'Llamador (buzzer)', PRINTER: 'Impresora', KDS_SCREEN: 'Pantalla de cocina' },
  deviceStatus: { AVAILABLE: 'Disponible', ASSIGNED: 'En uso', OFFLINE: 'Desconectado' },
  status: { active: 'Activa', disabled: 'Deshabilitada', suspended: 'Suspendida', closed: 'Cerrada', archived: 'Archivada' },
  docType: { TICKET: 'Ticket', A: 'Factura A', B: 'Factura B', C: 'Factura C' },
  fiscalEnv: { HOMOLOGACION: 'Modo prueba (homologación)', PRODUCCION: 'Producción' },
  unit: { unit: 'unidades' },
} satisfies Record<string, Record<string, string>>;

export type LabelDomain = keyof typeof LABELS;

export function label(domain: LabelDomain, code: string | null | undefined): string {
  if (code == null || code === '') return '—';
  return (LABELS[domain] as Record<string, string>)[code] ?? code;
}

const pad = (n: number) => String(n).padStart(2, '0');

// Horas (2026-12-11): la base guarda en UTC y manda 'YYYY-MM-DD HH:MM:SS' sin
// zona. Antes se leían como hora local y todo se veía 3 h adelantado (y en
// Cocina los minutos daban 0). Ahora se leen como UTC y se muestran en la zona
// de la sucursal del usuario (la manda /me; si no hay, la del celular).
let displayTz: string | undefined;
export function setDisplayTimeZone(tz: string | null | undefined) {
  try { if (tz) { new Intl.DateTimeFormat('es-AR', { timeZone: tz }); displayTz = tz; return; } } catch { /* zona inválida */ }
  displayTz = undefined;
}
/** Fecha que viene del servidor: sin zona = UTC. */
export function parseServerDate(value: string | Date | null | undefined): Date {
  if (value instanceof Date) return value;
  const s = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return new Date(s.replace(' ', 'T') + 'Z');
  return new Date(s);
}
function partsIn(d: Date) {
  const p = new Intl.DateTimeFormat('es-AR', { timeZone: displayTz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).reduce((a, x) => { a[x.type] = x.value; return a; }, {} as Record<string, string>);
  return { y: Number(p['year']), m: Number(p['month']), d: Number(p['day']), hm: `${p['hour']}:${p['minute']}` };
}

/** "hoy 13:02", "ayer 09:15", "05/12 13:02" o "05/12/2025 13:02" (hora de la sucursal). */
export function fecha(value: string | Date | null | undefined): string {
  if (value == null || value === '') return '—';
  const d = parseServerDate(value);
  if (isNaN(d.getTime())) return String(value);
  const a = partsIn(d);
  const n = partsIn(new Date());
  const diff = Math.round((Date.UTC(n.y, n.m - 1, n.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
  if (diff === 0) return `hoy ${a.hm}`;
  if (diff === 1) return `ayer ${a.hm}`;
  const dm = `${pad(a.d)}/${pad(a.m)}`;
  return a.y === n.y ? `${dm} ${a.hm}` : `${dm}/${a.y} ${a.hm}`;
}

/** {{ o.status | es:'order' }} */
@Pipe({ name: 'es' })
export class EsPipe implements PipeTransform {
  transform(code: string | null | undefined, domain: LabelDomain): string { return label(domain, code); }
}

/** {{ o.total | pesos }} → "$ 4.500" (mismo formato en todas las pantallas). */
@Pipe({ name: 'pesos' })
export class PesosPipe implements PipeTransform {
  transform(value: string | number | null | undefined): string { return pesos(value); }
}

/** {{ p.created_at | fecha }} */
@Pipe({ name: 'fecha' })
export class FechaPipe implements PipeTransform {
  transform(value: string | Date | null | undefined): string { return fecha(value); }
}
