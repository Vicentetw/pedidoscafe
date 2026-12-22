> Informe del auditor independiente sobre el plan v7 (código `f37858c`). **A: APROBADO CON CONDICIONES. B: RECHAZADO como conjunto.** Copia textual; no editar.

# Auditoría independiente del plan v7

**Base:** código en `f37858c`. Verifiqué que `f37858c..afa71a9` no toca `backend/` ni `frontend/`. El documento auditado está sin commitear.
**Método:** solo lectura. No corrí la suite, así que la cifra de 646 pruebas no la confirmo. HECHO significa leído en el código o en el texto del diseño; ninguna carrera fue reproducida.
**Rutas:** los archivos citados sin carpeta están en `c:\angular\pedidoscofee\backend\src\modules\{orders,payments,tables,fiscal,platform}\`. Las pruebas están en `c:\angular\pedidoscofee\backend\test\` y las pantallas en `c:\angular\pedidoscofee\frontend\src\app\`.

| Etapa | Dictamen |
|---|---|
| **A** | **APROBADO CON CONDICIONES** (12, al final) |
| **B** | **RECHAZADO** como conjunto. B1, B3, B4 y B5 son viables con ajustes; B2 y B6 no |

---

## ETAPA A: lo que bloquea

**A-1 · Cancelar mientras Caja cobra anula un pedido ya pagado · ALTA · HECHO (código) / HIPÓTESIS (carrera, sin reproducir)**
- `cancelOrderOnce` decide si está pagado y si el comensal puede cancelar **antes** de la transacción (`orders.service.js:666-681`).
- Con el pedido bloqueado solo vuelve a mirar si está terminado y cuánto avanzó la cocina (`:688-691`).
- Secuencia: el comensal cancela su borrador, `chargeAndSend` confirma primero, y la cancelación encuentra un pedido `QUEUED` y `PAID`. Lo cancela igual: sin motivo y auditado como `cancel` en vez de `cancel_paid`.
- La prueba «contra cancelar» de §2.8 lo detectaría, pero el diseño no trae la corrección.
- **Corrección:** repetir con `fresh` los controles de pagado, comensal y motivo.
- **Prueba:** dos conexiones, cancelación del comensal contra `chargeAndSend`. Tiene que dar 403 y el pedido seguir vivo.

**A-2 · La regla de §2.4 deja al mostrador afuera · ALTA · HECHO (contradicción interna)**
- El punto 2 exige `created_by_kind='guest'`, pero los pedidos de mostrador los crea el personal (`orders.routes.js:52-57`). `prepay_counter` nunca se aplicaría.
- La tabla dice «como hoy» para lo cargado por el personal, y el punto «Mostrador» dice 409.
- Falta definir:
  - `TAKEAWAY` y `DELIVERY`, que también van sin mesa (`orders.schema.js`);
  - el pedido de total 0: `submit` daría 409 y `chargeOrder` rechaza montos ≤ 0 (`payments.service.js:328`), así que quedaría trabado.
- **Corrección:** dos reglas separadas. Mesa: opción QR + comensal + total > 0. Sin mesa: opción mostrador + total > 0.
- **Prueba:** una por canal, y mostrador con 100 % de descuento.

**A-3 · Un pedido ya enviado puede devolver éxito sin cobrar · ALTA · HECHO**
- `submitOrder` retorna `alreadyConfirmed` si está `CONFIRMED` o `QUEUED` (`orders.service.js:488`), antes de llegar a `onConfirmed`. En `PREPARING` o más da `ORDER_NOT_SUBMITTABLE`.
- §2.5 paso 2 pide `ALREADY_PAID` o `ALREADY_SENT`, pero también promete «código actual» hasta el último paso.
- **Corrección:** decir que, con `onConfirmed`, ese control va antes de la línea 488 y cubre todos los estados.
- **Prueba:** cobrar y mandar un pedido en `QUEUED`, `PREPARING` y `DELIVERED`. Siempre 409 y cero pagos.

**A-4 · Caminos a la cocina que el documento no contempla · ALTA/MEDIA · HECHO**
1. **«Ya pedimos todo» con alcance «toda la mesa»:** el comensal manda también los borradores del personal (`orders.service.js:825-832`). La tabla pone «—», pero por la regla del punto 2 salen directo, sin pagar y sin que el mozo los mande.
2. **Agregar o subir cantidad a un pedido ya prepago:** crea comanda directa sin pasar por `submitOrder` (`addItem`, `updateItem`).
   - En mesa queda como saldo.
   - En mostrador el pedido sigue `PAID`, y cobrar la diferencia da `ALREADY_PAID` (`payments.service.js:321`). Es preexistente, pero con prepago pasa a ser lo habitual.
- Fuera de eso, el inventario de llamadas de la tabla (rutas y las tres de `releaseHeldOrders`) está completo.
- **Corrección:** completar la celda «—». Declarar el agregado como excepción en mesa y, en mostrador prepago, mandarlo a un pedido nuevo.
- **Prueba:** una por camino.

**A-5 · Confirmación del mozo: el diseño no cierra con el código · ALTA · HECHO**
- Para el personal, `submitOrder` **confirma la mesa** (`:500-502`); no pasa por `mustHold`. De ahí salen cuatro problemas:
  1. `POST /submit` con 409: si el error se lanza adentro, se deshace la confirmación. Si se devuelve, la mesa queda confirmada y hay que liberar a los demás (`:595-601`). No está dicho cuál.
  2. `submit`, `submit-all` y `releaseHeldOrders` llegan con el mismo actor `staff`, pero la tabla les pide resultados distintos. Falta el parámetro que los distinga.
  3. En `chargeAndSend`, `mustHold` también daría 409 a un pedido **del personal** en una mesa abierta por QR. Contradice la celda «Se cobra y sale».
  4. **Traba:** si la confirmación se prende con pedidos ya esperando pago, Caja recibe `WAITER_CONFIRM_REQUIRED`. Pero `held_at` está vacío y al mozo no le aparece nada (`tables.repository.js:283-284`).
- **Corrección:** parámetro interno de origen, `mustHold` solo para pedidos de comensal y, ante ese 409, marcar `held_at` aparte y avisar al mozo.
- **Prueba:** las cuatro situaciones.

**A-6 · Cobrar un pedido que el cliente está cambiando · MEDIA · HECHO (omisión)**
- `chargeAndSend` no exige `prepay_at`. Si el cliente tocó «Cambiar mi pedido», una Caja desactualizada puede cobrarlo y mandarlo a medio editar.
- `expectedTotal` no lo detecta si cambió productos por el mismo importe.
- **Corrección:** para pedidos de comensal, exigir `prepay_at` con la fila bloqueada y comparar una marca de versión, no solo el total.
- **Prueba:** reabrir, y cambiar café por té del mismo precio.

**A-7 · `close_when_paid`: no llamar a `autoFinishSession` no alcanza · MEDIA · HECHO**
- Cualquier `notifySession` posterior cierra una mesa `PAID` (`payments.service.js:264-271`). La llaman el cobro de otro comensal, el webhook, «Verificar pago», la devolución y **el vencimiento de un pago de Mercado Pago** (`:554`).
- Además, con cada prepago la mesa pasa a «Pagado» y Salón ofrece «Liberar mesa» como botón principal, con la comida en cocina.
- `closeSession` no mira la cocina, y «Para entregar» excluye mesas cerradas (`listToDeliver`, `kitchen.repository.js`).
- **Corrección:** con prepago activo en la sucursal, no aplicar el cierre inmediato desde ningún camino, y no destacar «Liberar mesa» si queda algo en cocina o esperando pago.
- **Prueba:** prepago más vencimiento de un pago de MP. La mesa sigue abierta.

**A-8 · «Lo frena el cierre automático» es falso para el primer pedido · MEDIA · HECHO**
- `decideAutoFinish` libera una mesa sin consumo (`tables.housekeeping.js:89-92`) **antes** de mirar `draftsPending` (`:97`).
- A los 60 minutos, o al pasar el cierre del día, la mesa se libera con el pedido esperando pago. No hay plata perdida, pero el texto está mal.
- **Corrección:** contar los que esperan pago como freno, con el tope de `staleHours`, o declararlo.
- **Prueba:** primer pedido esperando pago, 61 minutos.

**A-9 · Ciclo de bloqueos: el [Hip] de §2.5 es falso · MEDIA · HECHO (orden) / HIPÓTESIS (choque, sin reproducir)**
- `refundPayment` en efectivo bloquea pago → **caja** (`:609`) → **mesa** (`:630`). `chargeAndSend` bloquea mesa → … → **caja**. Es el orden inverso.
- Ya existe con `chargeSession`. La devolución no tiene reintento, así que puede fallar con un error crudo.
- Además, `mustHold` lee la configuración con otra conexión y filas bloqueadas (`orders.service.js:461,466`). Eso contradice «se lee antes de abrir la transacción» y, con un pool chico, puede colgarlo.
- El reintento es seguro si `onConfirmed` solo escribe en la base y lo que guarda afuera (`paymentId`) se reinicia en cada vuelta, como `confirmedNow`.
- **Corrección:** declarar el ciclo y pasar las opciones ya leídas a `mustHold`. Invertir el orden en `refundPayment` exige autorización aparte (reembolsos congelados).
- **Prueba:** devolución en efectivo contra `chargeAndSend`; deadlock forzado en el último paso con un solo pago; suite con `DB_CONNECTION_LIMIT=1`.

**A-10 · Fiscal: el segundo prepago queda sin comprobante · MEDIA · HECHO**
- `issueForSession` devuelve el comprobante existente (`fiscal.service.js:119-120`) y `issueForOrder` rechaza pedidos de mesa (`:104`).
- Con prepago la mesa está saldada después de cada pedido. Si se emite tras el primero, los siguientes no se facturan.
- Es preexistente, pero deja de ser raro.
- **Corrección:** limitación visible («emitir recién al cerrar la mesa») o permitir comprobante por pedido `SESSION_ORDER`. Decide el dueño.
- **Prueba:** prepago, emitir, segundo prepago, emitir.

**A-11 · Consumidores que faltan en §2.9 · MEDIA · HECHO**
- `tables.service.js` (`decideQrOpening:1032-1049`) no está en la lista. `releaseHeldOrders` cuenta como `submitted` todo lo que no falla (`orders.service.js:442-443`), así que diría y auditaría que salió a cocina.
- `submitAllDraftsInSession` solo separa `held` (`:833`). Lo que espera pago caería en `submitted`, también para el comensal.
- `draft_count` cuenta todo borrador con `held_at` vacío (`tables.repository.js:299-301`). Saldría como «sin mandar» y a la vez «esperando pago».
- `listGuestOrders` lo mostraría como «eligiendo» (`:787-802`).
- `order-panel.ts:704,744-748` anunciaría «se mandó a la cocina». También hay que revisar `core/table-session.ts:213`, `session-order-detail.ts:293` y `shell.ts`.
- Caja no escucha avisos en vivo (KNOWN_ISSUES 5.39): el cajero no se enteraría.
- **Prueba:** cada respuesta y contador con un pedido esperando pago. Sin romper `mesa-confirmar-primer-pedido.test.js:113,392,481` ni `payments-flow.test.js:367`, que comparan `submitted` exacto.

**A-12 · `prepay_at` queda pegado si se apaga la opción o se manda sin cobrar · MEDIA · HECHO (omisión)**
- Si `submitOrder` lo ignora y el pedido termina `REJECTED_STOCK`, sigue con `prepay_at` cargado. `assertEditable` bloquea al cliente y Caja lo muestra esperando.
- Contradice «nada queda trabado».
- **Corrección:** limpiar `prepay_at` en la misma transacción siempre que se siga el camino de hoy.
- **Prueba:** apagar la opción, mandar sin stock y editar.

**A-13 · Permiso, migración y alta de empresa · MEDIA · HECHO**
- Un permiso nuevo para A3 obligaría a sembrar roles por SQL, contra «una migración, una sentencia». `orders:cancel_after_prep` ya lo tienen exactamente dueño, administradores y encargado (`0002_seed_system_roles.sql`).
- `ORDER_COLS` nombra las columnas: publicar el código sin la migración rompe **todas** las consultas de pedidos. Hay que escribir «migración primero» y usar `ALGORITHM=INSTANT`, como en `0019`.
- `createTenant` hoy no usa transacción (`tenants.service.js:25-36`): hay que decirlo.
- §1.2 y §2.2 dicen «ya marcada»; A1 recomienda no marcarla. Es una contradicción con lo que pidió el dueño y tiene que resolverla él.

**Menores**
- **BAJA/MEDIA · HECHO:** «Cobrar y mandar» solo acepta `CASH` y no lleva propina. Hoy el mostrador cobra con Mercado Pago (`counter-charge.ts:163`) y la API acepta `tipAmount`. Con `prepay_counter` se pierden las dos cosas, y `chargeOrder` respondería «Primero confirmá el pedido» (`payments.service.js:325-327`), mensaje circular con el nuevo 409. Hay que declararlo.
- **MEDIA · HECHO:** en una mesa cobrada de más, hoy el pedido siguiente se compensa con ese saldo a favor. Con prepago el cliente paga de nuevo. El importe es exacto, pero es una decisión del dueño que falta en §7.
- **BAJA · HECHO:** devolver un `SESSION_ORDER` deja el pedido en `PAID`, porque la rama de mesa va primero (`payments.service.js:626-637`). Como el pago ahora es atribuible, conviene documentarlo.
- **BAJA · HECHO:** `labels.ts:25` no tiene `SESSION_ORDER` y mostraría el código crudo, sin fallar.

**Comprobado y correcto**
- El cálculo de §2.5 paso 7: total + X y pagado + X. Es exacto y no agrava 5.38.
- No usar `applyApprovedAmount` ni `markSessionOrdersPaid`.
- Analítica no usa `kind`; Conciliación solo lo muestra. El [Hip] de §2.7 queda confirmado.
- Fidelización: las mesas no suman puntos, igual que hoy.
- La caja se vuelve a verificar abierta con bloqueo, y se valida que sea de la sucursal.
- No encontré ninguna prueba existente que A rompa con la opción apagada.

---

## ETAPA B: lo que bloquea

**B-1 · Devolver el pago duplicado daña el pago bueno · ALTA · HECHO (código) / HIPÓTESIS (secuencia en Mercado Pago)**
- B2 registra el segundo id y lo deja pendiente de devolver. Con las devoluciones apagadas, el dueño lo devuelve desde el panel de Mercado Pago.
- Llega `refunded` de ese segundo id con la misma referencia. `applyMpPaymentUpdate` no compara ids (`:378-382`), `APPROVED → REFUNDED` está permitido y **el pago original queda `REFUNDED`**, con el `provider_ref` pisado.
- `paidByParticipant` deja de contarlo, así que a esa persona se le puede volver a cobrar.
- **Corrección:** en un pago ya cobrado, un aviso con id distinto de `provider_ref` nunca cambia estado ni `provider_ref`. No choca con `refunds-mp-disabled.test.js:198-212`, que usa el mismo id.
- **Prueba:** aprobado X1, aprobado X2, devuelto X2. El original sigue `APPROVED`.

**B-2 · La «devolución pendiente» no tiene salida, y la única que hay descuenta plata que nunca se acreditó · ALTA · HECHO**
- Nada en el código actualiza `refunds.status`. Está anotado como pendiente en KNOWN_ISSUES 5.35 a.
- «Registrar devolución hecha por fuera» sobre ese pago lo marca `REFUNDED` y **resta** `paid_amount` (`:628-634`), aunque el duplicado nunca se sumó. La mesa vuelve a deber: riesgo de doble cobro.
- B1 y B2 apoyan su seguridad en esa devolución pendiente y la harán más frecuente.
- **Corrección:** diseñar cómo resolver un `PENDING` sin tocar `paid_amount` ni el estado del pago. Toca reembolsos congelados: necesita decisión expresa del dueño.
- **Prueba:** excedente pendiente, resolverlo, saldo de la mesa igual.

**B-3 · B6 repite registros y deja el pago en curso para siempre · ALTA · HECHO**
- El pago sigue `PENDING`. El job corre cada 5 minutos, vuelve a encontrar el aprobado y, según el texto, guarda la transacción `raw` otra vez en cada vuelta. Con una base de 10 MB, eso la llena.
- Un `PENDING` frena el cierre automático sin plazo, y no hay forma de resolverlo.
- Tampoco dice qué pasa si el pago está `REJECTED`, ni en qué orden se evalúan B1, B2 y B6.
- **Corrección:** deduplicar por (pago, id, estado), fijar el orden de evaluación y definir la salida.
- **Prueba:** correr el job tres veces. Una sola transacción.

**B-4 · B1 depende solo del webhook · MEDIA · HECHO**
- Una vez `REJECTED`, `CANCELLED` o `EXPIRED`, el job no lo mira (`payments.repository.js:52-62`) y «Verificar pago» solo consulta `PENDING` (`:479`).
- Si el aviso no llega (hipótesis principal del incidente 5.37), el pago se pierde igual. El título de la etapa promete más de lo que da.
- **Corrección:** permitir «Verificar pago» en esos tres estados. `payments-flow.test.js:313` solo exige que no se consulte uno `APPROVED`.
- **Prueba:** rechazado, sin webhook, verificar, acreditado.

**B-5 · Un aprobado tardío marca pagados pedidos que no cubre · MEDIA · HECHO (preexistente con `EXPIRED`)**
- Para pagos que no son `SPLIT`, `markSessionOrdersPaid` marca **todos** los pedidos (`:391`), aunque la mesa haya crecido después de crear el link. B1 lo hace más frecuente y la etapa A agrega pedidos en el medio.
- **Corrección:** en el camino tardío de B1, marcar solo si la mesa quedó saldada.
- **Prueba:** link por 1000, rechazado, pedido nuevo de 500, aprobado. Queda saldo 500 y no todo figura pagado.

**B-6 · B2 no cubre pagos ya devueltos · MEDIA · HECHO**
- Si el pago está `REFUNDED` o `PARTIALLY_REFUNDED`, el segundo aprobado se descarta por `!canPaymentTransition`, no por igualdad de estado.
- **Corrección:** enumerar los estados: `APPROVED`, `SETTLED`, `PARTIALLY_REFUNDED`, `REFUNDED`.

**B-7 · B3 pierde datos · MEDIA · HECHO en el texto**
- Con dos aprobados devuelve uno solo; el otro queda invisible sin webhook.
- «Si no hay aprobado, el más nuevo» puede pasar a `REJECTED` un pago con otro intento en proceso.
- **Corrección:** prioridad aprobado → en proceso → más nuevo, y un campo adicional con los otros aprobados. La forma actual no cambia.

**B-8 · B5 no puede incluir `refund` · MEDIA · HECHO**
- Esa llamada va dentro de la transacción (`:603`) y sin clave de idempotencia. Un corte deshace lo local cuando Mercado Pago pudo haber devuelto: reintentar devuelve dos veces.
- **Corrección:** limitar B5 a crear, consultar y buscar, y convertir el corte en `DomainError` (hoy saldría 500).

**Comprobado y correcto**
- No tocar `TRANSITIONS`: `payment-state.test.js:26` lo exige.
- B4: ninguna prueba depende de vencer sin token; `payments-mp-expire.test.js:59` simula la búsqueda.
- B6 tolera las simulaciones actuales: las que traen monto coinciden con lo esperado (`payments-flow.test.js:245`, `payments-webhook.test.js:87,119`).
- La deduplicación del webhook dentro de su transacción resuelve N-D del v6.

---

## Dictamen (código `f37858c`)

### Etapa A: APROBADO CON CONDICIONES
La idea central (cobrar y mandar en una sola transacción) es correcta. Antes de escribir código, el documento tiene que incorporar:
1. A-1: controles de pago repetidos con el pedido bloqueado al cancelar.
2. A-2: reglas separadas para mesa y sin mesa, con canales y total 0.
3. A-3: control de «ya enviado o pagado» antes del retorno temprano.
4. A-4: la celda «—» y los agregados a un pedido prepago.
5. A-5: origen de la llamada, confirmación de mesa y salida de la traba.
6. A-6: exigir `prepay_at` y versión del pedido.
7. A-7 y A-8: cierre inmediato y liberación automática.
8. A-9: ciclo declarado y probado, sin segunda conexión.
9. A-11: todos los consumidores, incluido `tables.service.js`.
10. A-12: limpiar `prepay_at`.
11. A-13: permiso existente, orden migración → código y transacción del alta.
12. Decisiones del dueño agregadas a §7: valor marcado de fábrica (A1), comprobante fiscal (A-10), saldo a favor, y pérdida de Mercado Pago y propina en mostrador prepago.

### Etapa B: RECHAZADO como conjunto
- B-1, B-2 y B-3 pueden producir importes incorrectos o un doble cobro. B-2 además necesita una decisión del dueño sobre reembolsos congelados: no es un ajuste de texto.
- **Salida rápida:** presentar aparte B1, B3, B4 y B5 con B-4, B-5, B-7 y B-8 incorporados. B1 puede generar excedentes pendientes: hasta resolver B-2, hay que advertir que no se anoten con «devolución hecha por fuera».
- B2 y B6 vuelven a auditoría cuando exista la forma de resolver un `PENDING`.

### Etapas C y D
Solo alcance. No se aprueban.

**Este dictamen no autoriza programar, migrar, commitear ni publicar.** Cada etapa necesita el «sí» expreso del dueño y una auditoría del código con su commit exacto.
