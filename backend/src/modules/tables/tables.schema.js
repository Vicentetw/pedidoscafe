const { z } = require('zod');

const tableCode = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Sólo letras, números, guión y guión bajo.');

const createTable = z.object({
  branchId: z.coerce.number().int().positive(),
  code: tableCode,
  name: z.string().trim().max(80).optional(),
  seats: z.coerce.number().int().min(1).max(50).default(2),
  zone: z.string().trim().max(40).optional(),
});

const updateTable = z.object({
  name: z.string().trim().max(80).optional(),
  seats: z.coerce.number().int().min(1).max(50).optional(),
  zone: z.string().trim().max(40).optional(),
  status: z.enum(['FREE', 'RESERVED', 'OCCUPIED', 'BILL_REQUESTED', 'CLOSING']).optional(),
});

// Staff abre una sesión desde el salón.
const openSession = z.object({
  tableId: z.coerce.number().int().positive(),
  assignSelfAsWaiter: z.boolean().default(false),
});

const assignWaiter = z.object({
  waiterUserId: z.coerce.number().int().positive().nullable(),
});

const moveSession = z.object({
  tableId: z.coerce.number().int().positive(),
});

const closeSession = z.object({
  reason: z.string().trim().max(300).optional(),
});

// -------- superficie del comensal (pública / JWT) --------

// Nunca acepta tenant/branch/table/price — sólo el token del QR y un nombre.
// Nombre de persona en la mesa: sin caracteres invisibles ni de control
// (que "Ana" con un espacio invisible no pase por otra "Ana"), normalizado.
const personName = z.string()
  .transform((v) => v.normalize('NFKC').replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1).max(60));

// El comensal se cambia el nombre (p. ej. entró como "Ana 2").
const renameSelf = z.object({ displayName: personName });

const startSessionPublic = z.object({
  // Uno de los dos: el QR de la mesa, o una invitación de la mesa de hoy.
  qrToken: z.string().trim().min(20).max(64).optional(),
  inviteToken: z.string().trim().min(20).max(1024).optional(),
  displayName: personName.optional(),
  // (5.15) ya no se acepta "nickname" al entrar: permitía mostrarse con el
  // nombre de otro. Se ignora si llega.
  seatNo: z.coerce.number().int().min(1).max(50).optional(),
  turnstileToken: z.string().trim().max(4096).optional(),
  // true = "sí, ya estaba anotado con este nombre, soy yo" — confirmado
  // por la persona después de ver el aviso de nombre repetido (ver
  // NAME_TAKEN en tables.service.js). Sin esto, un nombre repetido en la
  // misma mesa rechaza en vez de sumar un duplicado silencioso.
  claim: z.boolean().optional(),
  // Llaves de "soy yo" que guardó este celular (ver sessionToken.issueClaimKey).
  claimKey: z.string().max(2000).optional(),
  claimKeys: z.array(z.string().max(2000)).max(10).optional(),
}).refine((v) => !!(v.qrToken || v.inviteToken), { message: 'Falta el código de la mesa.' });

// Un comensal ya en la sesión suma a otra persona (mismo dispositivo, p. ej.).
const addParticipant = z.object({
  displayName: personName,
  seatNo: z.coerce.number().int().min(1).max(50).optional(),
});

// «👥 Personas para hoy» (5.31 #1): tope por QR sólo para esta cuenta.
// { maxPeople: 15 } fija el número; { add: 1 } suma un lugar sobre el tope
// actual («+ Sumar 1 lugar»: un aviso viejo no baja lo que subió otro mozo).
const setSessionPeople = z.object({
  maxPeople: z.coerce.number().int().min(1).max(99).optional(),
  add: z.literal(1).optional(),
}).refine((v) => (v.maxPeople != null) !== (v.add != null), { message: 'Indicá la cantidad de personas.' });

// «Primer pedido por QR» (5.31 #3): el mozo confirma que están sentados o no.
const qrOpening = z.object({
  decision: z.enum(['accept', 'reject']),
  // Nivel «Confirmar cada persona nueva»: a quién saca «No es de la mesa».
  participant: z.string().trim().min(1).max(40).optional(),
  // «Son de la mesa»: las personas que el mozo tenía en pantalla.
  participants: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
});

// «🔗 Juntar con mesa…» / «Separar»: la otra mesa.
const joinTable = z.object({
  tableId: z.coerce.number().int().positive(),
});

const setOrderMode = z.object({
  orderMode: z.enum(['INDIVIDUAL', 'GROUP']),
});

module.exports = {
  createTable, updateTable, openSession, assignWaiter, closeSession, moveSession,
  startSessionPublic, addParticipant, setOrderMode, renameSelf, setSessionPeople, qrOpening, joinTable,
};
