> ⏳ **ESTADO (2026-12-22): etapa A APROBADA CON CONDICIONES (12 puntos a incorporar acá antes de programar); etapa B RECHAZADA como conjunto.** Ver `2026-12-22-auditoria-plan-v7.md`. **NO PROGRAMAR la A** sin incorporar las condiciones y sin el «sí» del dueño. De la B, el dueño autorizó aparte tres fallas de cobro (KNOWN_ISSUES 5.36 a/b, 5.37, 5.38), que cubren B1, B2, B3 y la verificación B-4.

# Plan v7: pagar antes de la cocina, por etapas

**Fecha:** 2026-12-22 · **Base de código:** `f37858c` (rama `feat/ola1-ux`) · **[H]** comprobado en el código · **[Hip]** hipótesis · **[NV]** no verificado · **[$]** toca el motor de dinero

## 0. Qué cambia respecto del v6

El v6 resolvía todo junto (Mercado Pago por empresa, libro contable, pago anticipado) y fue rechazado. El v7 lo parte en cuatro etapas que se aprueban, programan, auditan y publican por separado.

| Etapa | Qué da | Depende de | Este documento pide aprobar |
|---|---|---|---|
| **A** | Pagar antes, **cobrando en Caja** | nada | **Sí, diseño completo (§2)** |
| **B** | Que ningún pago aprobado de Mercado Pago se pierda | nada | **Sí, diseño completo (§3)** |
| **C** | Mercado Pago con la cuenta de cada empresa | B | No: solo alcance (§4). Lleva su propio diseño y auditoría |
| **D** | Pagar antes **desde el celular** | A, B, C | No: solo alcance (§5). Ídem |

**Idea central de la etapa A.** En Caja, «cobrar» y «mandar a la cocina» ocurren en **una sola transacción**. Si no hay stock, no se cobra. Si el cobro falla, no sale nada. Por eso la etapa A **no necesita** reservar stock por adelantado, congelar precios, vencimientos, estados `HELD`/`ORPHAN`/`REVIEW` ni jobs nuevos. Esas piezas del v6 existían por la espera de Mercado Pago y solo se discuten en la etapa D.

**Fuera de alcance, sin decidir:** el libro contable (F1 del v6), la conciliación contra Mercado Pago (F4) y la reversión automática de devoluciones.

## 1. Decisiones del dueño que se respetan

1. No romper nada. Ninguna prueba existente se modifica (646 al 2026-12-22).
2. Empresas nuevas: pagar antes **prendido**, y el dueño puede elegir «al final» en la puesta en marcha. Empresas existentes: siguen pagando al final hasta que lo activen.
3. Lo cambian el administrador de la empresa o el superadmin. La sucursal puede pisar a la empresa.
4. Pagar no reemplaza la confirmación del mozo.
5. Devoluciones por Mercado Pago apagadas.

## 2. Etapa A: pagar antes, cobrando en Caja [$]

### 2.1 Cómo lo ve cada uno
- **Cliente (QR):** elige y toca «Mandar». Ve «💵 Pagá en Caja $ X y sale a la cocina», con el número de mesa. Puede tocar «Cambiar mi pedido» mientras no se cobró.
- **Mozo:** si corresponde confirmar la mesa o la persona, confirma igual que hoy. El pedido pasa a «Esperando pago», no a la cocina.
- **Cajero:** en Caja aparece «Esperando pago» (Mesa 5 · Ana · 2 cafés · $ X) con un botón **«Cobrar y mandar»**.
- **Mostrador:** el botón pasa a ser «Cobrar y mandar a cocina», en ese orden.
- **Pedido que carga el mozo:** como hoy, va directo. El mozo está en la mesa y se hace cargo.

### 2.2 Configuración
- `payments.prepay_qr` y `payments.prepay_counter` (booleanos), en la lista `KEYS` de `settings.routes.js`. Sin fila guardada valen **false**: así ninguna empresa existente cambia.
- **Empresa nueva:** `createTenant` (`tenants.service.js:25-36`) acepta `prepay` opcional. Si viene `true`, guarda las dos claves en `true` a nivel empresa, en la misma transacción que el alta. Si no viene, no guarda nada (contrato actual de la API). La pantalla «Nueva empresa» lo muestra como pregunta, «¿Cuándo pagan tus clientes?», con «Antes de la cocina» **ya marcada**.
- **Cuándo se activa ese valor marcado:** decisión A1 (§7).

### 2.3 Modelo de datos
Una migración, una sentencia: `ALTER TABLE orders ADD COLUMN prepay_at TIMESTAMP NULL`.
- `prepay_at` con valor y `status` en `DRAFT`/`REJECTED_STOCK` = «esperando pago». Es el mismo patrón que `held_at` [H: `orders.repository.js:208-229`].
- No es un estado de pago. El pedido sigue siendo un borrador: sin stock, sin cocina, fuera del total de la mesa y de los saldos [H: `totalsByParticipant` y `recomputeSessionTotal` cuentan solo pedidos confirmados].
- `payments.kind` es `VARCHAR(20)` [H: `0007_payments.sql:20`]: se agrega el valor `SESSION_ORDER` sin migración.

### 2.4 Envío (`submitOrder`)
Con la mesa y el pedido ya bloqueados, después de las comprobaciones actuales y en este orden:
1. **Confirmación del mozo** (`mustHold`), igual que hoy. Si corresponde, queda retenido y termina ahí.
2. **Pago antes.** Si se cumplen las tres: el canal tiene la opción prendida, el pedido lo creó un comensal (`created_by_kind='guest'`) y el total es mayor que cero → se guarda `prepay_at`, y responde `awaitingPayment: true`. No se toca stock, totales ni cocina.
3. Si no, el camino de hoy sin cambios.

Quién manda y qué pasa con la opción prendida:

| Quién llama | Pedido de comensal | Pedido cargado por el personal |
|---|---|---|
| Comensal (uno o «Ya pedimos todo») | Queda esperando pago | — |
| Confirmación del mozo (`releaseHeldOrders`, tres llamadas) | Limpia `held_at` y queda esperando pago | Como hoy |
| Personal: `POST /:id/submit` | `409 ORDER_AWAITING_PAYMENT`, salvo `withoutCharge: true` | Como hoy |
| Personal: `submit-all` | Queda esperando pago; se informa en una lista `awaiting` | Como hoy |
| Caja: «Cobrar y mandar» | Se cobra y sale | Se cobra y sale |

- **«Mandar sin cobrar»** (`withoutCharge`): para no trabar el local si la caja no puede cobrar. Pide un permiso (decisión A3) y queda en `audit_log` como `prepay_skipped`. El pedido se cobra después desde la mesa, como hoy.
- **Mostrador** (sin mesa) con `prepay_counter`: `submit` responde `409 ORDER_AWAITING_PAYMENT`; se usa «Cobrar y mandar».
- La configuración se lee **antes** de abrir la transacción, para no pedir una segunda conexión con filas bloqueadas (el pool es de 3).
- **Edición:** `assertEditable` rechaza al comensal con `prepay_at` cargado. «Cambiar mi pedido» lo limpia (`POST /api/session/orders/:id/edit-again`, solo su propio pedido). El personal puede editar: el control de 2.5 paso 4 impide cobrar un monto viejo.

### 2.5 «Cobrar y mandar» (`chargeAndSend`)
`POST /api/payments/orders/:orderId/charge-and-send`, permiso `payments:charge`. Cuerpo: `provider: 'CASH'`, `expectedTotal`, `cashSessionId` opcional.

`submitOrder` recibe un parámetro interno opcional, `onConfirmed(conn, order)`, que **no** se puede mandar por HTTP. Se ejecuta como último paso **dentro de su transacción**. Sin ese parámetro, `submitOrder` hace exactamente lo de hoy.

Secuencia, en una sola transacción:
1. bloquear mesa y pedido (código actual);
2. si el pedido ya salió: `409 ALREADY_PAID` si está pago, o `409 ALREADY_SENT` («Ya está en la cocina: cobralo desde la mesa»). **Un doble toque nunca cobra dos veces**;
3. si `mustHold` da verdadero: `409 WAITER_CONFIRM_REQUIRED`. Cobrar **no** cuenta como confirmación del mozo: no llama a `confirmSession` ni libera a los demás;
4. validar stock, calcular totales y promociones y crear las comandas (código actual). Si el total no es igual a `expectedTotal`: `409 TOTAL_CHANGED` y **se deshace todo**. El cajero ve el total nuevo;
5. sin stock: hoy la transacción **confirma** con `REJECTED_STOCK` [H]. Con `onConfirmed` se lanza el error y **se deshace todo**. Después, aparte, se limpia `prepay_at` para que el cliente corrija. No se cobró nada;
6. crear el pago (`SESSION_ORDER` con `session_id`, `order_id` y `participant_id`; u `ORDER` en mostrador), la asignación, la transacción `CAPTURE` y el movimiento de caja, con las funciones actuales;
7. aplicar **solo a ese pedido:**
   - `payment_status='PAID'` de ese pedido y de ninguno más. **No** se llama a `markSessionOrdersPaid`;
   - con mesa: `paid_amount + X`, exacto, y `syncSessionStatus`. **No** se usa `applyApprovedAmount`: con una mesa cobrada de más, tomaría parte de X como excedente;
   - en mostrador: la fidelización, igual que `chargeOrder`.

**Orden de bloqueos:** mesa → pedido → stock → comandas → pago → caja. Es el orden de `submitOrder` seguido del de `chargeSession`. Ninguno de los dos se cambia. Que no exista un ciclo con el resto es [Hip]: lo prueba 2.8.

**Por qué no altera a los demás:** al salir el pedido, el total de la mesa sube X; al cobrarlo, lo pagado sube X. El saldo de la mesa y el de cada persona quedan igual.

### 2.6 Mesa, cierre y abandono
- **Nada que vencer:** un pedido esperando pago no retiene stock ni plata. Caja muestra hace cuánto espera. Se cancela como cualquier borrador.
- **Cierre automático:** cuenta como `draftsPending`, así que lo frena igual que un pedido sin mandar [H: `tables.repository.js:242-243`, `tables.housekeeping.js:83,97`].
- **`close_when_paid`:** con esa opción, una mesa que prepaga quedaría saldada en cada pedido y se cerraría en el acto, porque el cierre inmediato no mira la cocina [H: `decideAutoFinish` con `settledNow`]. Por eso `chargeAndSend` avisa el saldo a las pantallas, pero **no** llama a `autoFinishSession`. La mesa se libera a mano o por inactividad.
- **Cambiar, juntar y separar mesas:** el pedido no cambia de cuenta. Sin efecto.
- **Rechazo del mozo, quitar a una persona, cierre forzado:** tratan al pedido como el borrador que es. No hay plata para devolver.
- **Cancelar un pedido ya prepago:** camino actual `cancel_paid` (motivo obligatorio, aparece en Conciliación).

### 2.7 Apagar la opción o volver atrás
- **Apagar en Configuración** con pedidos esperando: `submitOrder` ignora `prepay_at` y el pedido sale al tocar «Mandar». Nada queda trabado.
- **Volver al código anterior:** los pedidos esperando se ven como borradores comunes. Los pagos `SESSION_ORDER` ya hechos suman bien, porque los saldos se calculan por asignación y estado, no por `kind` [H: `paidByParticipant`]. Que ninguna pantalla ni reporte falle ante un `kind` desconocido es [Hip] y se comprueba antes.

### 2.8 Pruebas nuevas (archivo nuevo; ninguna existente se toca)
- **Apagado:** el flujo por QR, el del mozo y el del mostrador dan lo mismo que hoy.
- **La tabla de 2.4 completa**, una prueba por celda, y las combinaciones con los tres niveles de confirmación del mozo.
- **Cobrar y mandar:** una sola comanda, un solo pago y un solo movimiento de caja.
- **Doble toque y dos cajeros a la vez** (dos conexiones): un solo cobro.
- **Sin stock** (simple y por ingredientes): cero pagos, caja igual, reservas sin quedar activas y el pedido editable.
- **Sin caja abierta:** no sale a la cocina.
- **`TOTAL_CHANGED`:** el personal edita entre que Caja lo mostró y lo cobró.
- **Mesa compartida:** A prepaga y B paga al final; después GROUP, INDIVIDUAL y SPLIT. Los saldos de cada uno, exactos.
- **Mesa cobrada de más** y después un prepago: el excedente anterior no cambia y no se crea una devolución.
- **`close_when_paid` prendido:** la mesa sigue abierta después de prepagar.
- **Concurrencia:** cobrar y mandar contra cobrar la mesa, contra cancelar, contra cambiar de mesa y contra otro pedido con los mismos productos en otro orden.
- **Multiempresa:** la empresa B no puede cobrar ni ver el pedido de A. La sucursal pisa a la empresa.
- **Alta de empresa:** con `prepay: true` guarda las claves; sin el campo, no guarda nada.
- **Seguridad:** el comensal no puede llamar a `chargeAndSend`, usar `withoutCharge` ni reabrir un pedido ajeno.

### 2.9 Archivos
- **Backend:** `orders.service.js` (`submitOrder`, `releaseHeldOrders`, `submitAllDraftsInSession`, `assertEditable`, `listGuestOrders`), `orders.repository.js`, `orders.routes.js`, `orders.session.routes.js`, `payments.service.js` (`chargeAndSend`), `payments.routes.js`, `payments.schema.js`, `settings.routes.js`, `tenants.service.js`, `tenants.schema.js`, `tables.repository.js` (contador «esperando pago» en las mesas abiertas), una migración.
- **Pantallas:** pedido del cliente, Caja, Mostrador, Salón (aviso «💵 1 esperando pago»), Configuración, Nueva empresa y los tutoriales de cada una.

## 3. Etapa B: ningún pago aprobado de Mercado Pago se pierde [$]

Independiente de la A. Son fallas que **ya existen**. Cada una va en su commit, con su prueba que falla primero.

| # | Falla [H en el código] | Corrección mínima | Pruebas existentes que la condicionan |
|---|---|---|---|
| B1 | Un aprobado que llega sobre un pago `REJECTED` o `CANCELLED` se descarta (`applyMpPaymentUpdate`, primer `if`) | Excepción explícita en `applyMpPaymentUpdate`: si Mercado Pago dice `approved` y el pago está en uno de esos dos estados, se acredita **por el camino normal**. Si la mesa ya estaba paga, el excedente queda como devolución pendiente, como hoy | `payment-state.test.js:26,33,38` exige que la máquina **no** permita `REJECTED → APPROVED`. Por eso **no se toca `TRANSITIONS`**. La recomendación de la auditoría v6 de agregar esa transición rompería esa prueba |
| B2 | Un segundo pago aprobado en el mismo link, con otro id, se descarta (`mapped === payment.status`) | Si el pago ya está cobrado y `real.id` es distinto de `provider_ref`: se guarda la transacción y una devolución `PENDING` por `real.amount` («Pago duplicado en el mismo link»), visible en Conciliación. No se acredita. Se deduplica buscando ese `provider_txn_id` con el pago bloqueado, **sin índice único** | Ninguna conocida |
| B3 | La búsqueda por referencia mira solo el resultado más nuevo: un rechazo tapa un aprobado (`mercadopago.provider.js`, `results[0]`) | **La misma función**, con el mismo nombre y forma de respuesta: devuelve el primer aprobado; si no hay, el más nuevo | Las pruebas que simulan `findPaymentByExternalReference` siguen valiendo |
| B4 | Sin token, el job vence los pagos sin consultar | Con `MP_NOT_CONFIGURED`, un `PENDING` no se vence. **Efecto a decidir (B-1):** esa mesa no se cierra sola mientras tanto | `payments-mp-expire.test.js`: confirmar que ninguna prueba dependa de vencer sin token |
| B5 | Las llamadas a Mercado Pago no tienen tiempo límite | `AbortSignal.timeout(10000)`. Al crear el cobro, un corte sigue dejando `CANCELLED` como hoy. Si el link llegó a existir y alguien lo paga, B1 lo acredita | `payments-flow.test.js:287` exige `CANCELLED` ante `MP_NOT_CONFIGURED`: se mantiene |
| B6 | No se compara el monto cobrado con el esperado | Si Mercado Pago informa monto o moneda **y son distintos**: no se acredita; se registra la transacción y aparece en Conciliación. Si el dato **falta**, se procede como hoy | Las pruebas simulan aprobados sin monto ni moneda: siguen pasando |

**B6 necesita** un lugar donde dejar «cobrado sin acreditar». Propuesta: el pago **no cambia de estado** y se guarda `status_detail='AMOUNT_MISMATCH'`, con la transacción `raw`. Conciliación lo lista. Sin migración.

**Lo que B no cambia:** la deduplicación del webhook sigue dentro de su transacción; los contracargos siguen como hoy; cobrar efectivo con un Mercado Pago pendiente sigue permitido (prueba A5), con el duplicado a la vista en Conciliación.

**Hipótesis a verificar en el entorno de prueba de Mercado Pago:** que se pueda reintentar en el mismo link después de un rechazo (B1) y pagar dos veces el mismo link (B2). Las correcciones son inocuas si no ocurre.

**Pruebas nuevas:** rechazado → aprobado; cancelado → aprobado; aprobado repetido (mismo id) no duplica; segundo id → una sola devolución pendiente aunque el aviso llegue tres veces; rechazo nuevo con aprobado viejo; monto distinto; monto ausente; sin token; tiempo límite.

## 4. Etapa C: Mercado Pago por empresa (solo alcance)
Hoy hay un solo token para todas [H: `mercadopago.provider.js`]. El diseño parte de §3, §18.2 y §18.5 del v6, que la auditoría dio por resueltos, con estos pendientes: salida para una cuenta caída con pagos en curso, prueba de no conectar una cuenta a la sucursal de otra empresa, y confirmar en el entorno de prueba lo marcado [NV]. **Regla fija:** la cuenta global queda solo para las empresas que el superadmin marque; nunca para una nueva.

## 5. Etapa D: pagar antes desde el celular (solo alcance)
Se suma «Pagar con Mercado Pago» a un pedido que ya está «esperando pago» (etapa A). Lo que hay que diseñar ahí, y no antes: qué pasa con el stock y el precio entre que el cliente abre el link y Mercado Pago aprueba. Punto de partida: §4.5, §4.6 y §18.1 del v6 con las correcciones del punto 1 de su auditoría. Con las devoluciones apagadas, ese diseño tiene que evitar cobrar algo que no se puede entregar.

## 6. Riesgos

| Riesgo | Etapa | Mitigación |
|---|---|---|
| Se toca `submitOrder`, el corazón del envío | A | Un parámetro opcional y un `if` con la opción apagada por defecto. Las 646 pruebas tienen que pasar sin cambios |
| Fila en la caja en hora pico | A | «Mandar sin cobrar» con permiso. La opción se prende por sucursal |
| En Caja solo se registra efectivo [H: `provider` es `MERCADOPAGO` o `CASH`] | A | Decisión A2: quien paga con tarjeta o transferencia no tiene cómo figurar hoy |
| Dos cobros por el mismo consumo | A | Una sola transacción, con el pedido bloqueado, y `ALREADY_PAID`/`ALREADY_SENT` |
| La migración | A | Una columna nueva y vacía. Copia antes (`INFRAESTRUCTURA.md`), y la corre el dueño |
| B1 acredita algo que ya se cobró de otra forma | B | El tope del saldo de la mesa ya existe: el excedente queda como devolución pendiente, a la vista |

**Costo:** ninguna etapa de este documento agrega servicios pagos ni conexiones fijas. Una columna `TIMESTAMP` por pedido: insignificante frente a los ~6 KB que ya ocupa.

## 7. Decisiones del dueño

| # | Decisión | Recomendación |
|---|---|---|
| A1 | ¿Desde cuándo «Antes de la cocina» viene marcada en una empresa nueva? | Desde la etapa D. Con la A sola, todos tendrían que pasar por la caja: que se pueda elegir, pero sin venir marcada |
| A2 | ¿Agregar «Tarjeta» y «Transferencia» como medios que el cajero registra a mano? | Sí, como cambio aparte y antes de usar la etapa A en un local real |
| A3 | ¿Quién puede «Mandar sin cobrar»? | Dueño, administradores y encargado |
| A4 | ¿El pedido que carga el mozo sale sin pagar aunque la opción esté prendida? | Sí |
| B-1 | Sin token de Mercado Pago, ¿dejar los pagos pendientes en vez de vencerlos? | Sí |
| B-2 | Orden de las etapas | A y B en cualquier orden; después C y D |

## 8. Proceso
Cada etapa: «sí» del dueño → pruebas que fallan → código → suite completa → auditoría independiente con commit exacto → correcciones → «sí» para publicar. La aprobación técnica no autoriza programar, migrar ni publicar.
