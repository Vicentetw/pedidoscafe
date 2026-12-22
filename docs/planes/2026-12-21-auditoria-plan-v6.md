> Informe del auditor independiente sobre el plan v6 (commit `b37837a`). Resolución: **RECHAZADO, alcance acotado**. Copia textual; no editar.

## Auditoría independiente del Plan v6: Mercado Pago por empresa y pago anticipado

**Commit auditado:** `b37837a355a3df832bfdc33879b999a41770208d`, rama `feat/ola1-ux`.
- El árbol de trabajo solo tiene cambios en docs, en `order-panel.ts` y en el archivo nuevo `pay-sheet.ts`. Ninguno toca `backend/src`.
- Documento auditado: `C:\Users\EURO\AppData\Local\Temp\claude\s\845291989329\scratchpad\plan-v6-mp-por-empresa-y-pago-anticipado.md`
- Trabajé solo en lectura. No corrí la suite, así que la línea base de 629 pruebas no la confirmé yo.
- No tuve herramienta web: todas las citas de Mercado Pago de §18 quedan **[NV]**, y no cuento ninguna como falla por sí sola.
- Lo marcado HECHO está comprobado en el código. HIPÓTESIS es lo que depende del comportamiento de Mercado Pago o de cómo se programe.

---

## Hallazgos nuevos que bloquean el diseño

### N-A · El diseño rompe pruebas existentes, y el dueño exige no modificarlas · ALTA · HECHO
1. **P2 (pago HELD por monto, moneda o cobrador) contra los simulacros actuales.**
   - Las pruebas simulan aprobados sin `amount`, sin `currency` y sin cobrador: `mp-webhook-transitions.test.js:88,109,118` y `payments-mp-expire.test.js:109,151`. Ninguna prueba trae cobrador, y `mercadopago.provider.js:73-80,103-110` tampoco devuelve `collector_id`.
   - Con P2 tal como está escrito, esos aprobados quedan HELD, y fallan las pruebas que esperan APPROVED y `paid_amount` acreditado.
2. **§2.3 «efectivo con Mercado Pago en curso: primero se consulta» contradice la prueba A5.**
   - `payments-flow.test.js:251-261`: con Mercado Pago PENDING (el simulacro dice aprobado), `chargeOrder CASH` debe dar APPROVED y la devolución PENDING tiene que aparecer después, en `checkPendingMpPayment`.
   - Con §2.3, el aprobado se aplica antes y no se cobra efectivo, así que la prueba falla.
3. **P20 usa una función nueva, `findPaymentsByExternalReference`.**
   - Las pruebas simulan la vieja, `findPaymentByExternalReference` (`payments-mp-expire.test.js:59,109`, `mp-webhook-transitions.test.js:120`, `payments-flow.test.js:245`).
   - Si `checkPendingMpPayment` y `expireStaleMpPayments` pasan a la nueva, el simulacro queda salteado y se llama a la red con `TEST-token`.
4. **R2 no clasifica `MP_NOT_CONFIGURED` al crear el cobro.** `payments-flow.test.js:287` exige CANCELLED. Si se toma como «desconocido», la prueba falla.
- **Recomendación:** que §18.7 diga, caso por caso, cómo se mantienen estas pruebas sin tocarlas:
  - P2: qué pasa cuando falta un campo, decidido por el dueño;
  - A5: excepción explícita o decisión del dueño;
  - P20: la función nueva entra por la misma función que las pruebas simulan;
  - `MP_NOT_CONFIGURED`: es un rechazo seguro, así que va a CANCELLED.
  
  Si alguna no se puede mantener, hay que presentarla como conflicto con la restricción del dueño y no como «sin cambios».

### N-B · P19: el aprobado que llega después de un rechazo queda ORPHAN y no se puede acreditar nunca · ALTA · HECHO en el texto del diseño
- §18.3 deja el pago local en REJECTED con `credit_state='ORPHAN'`.
- C2 (§17) solo permite «Aplicar a la cuenta» si el estado es APPROVED, SETTLED o PARTIALLY_REFUNDED.
- Con las devoluciones apagadas, el caso más común (la tarjeta rechaza, el cliente reintenta en el mismo link y se aprueba) termina así: el cliente pagó, la mesa sigue debiendo y lo único posible es devolverle la plata a mano.
- Además, REJECTED no cuenta como cobro en curso para §2.3, así que se puede abrir otro cobro mientras el link viejo sigue vivo. Hay riesgo de doble cobro.
- **Recomendación** (elegir una):
  - no pasar el pago local a REJECTED mientras la preferencia esté vigente;
  - o agregar la transición `REJECTED → APPROVED`, de forma aditiva como C1, y aplicar como hoy.
  
  En cualquier caso, ante un `rejected` hay que vencer la preferencia antes de permitir un cobro nuevo.
- **Prueba:** rechazado y después aprobado en el mismo link → la mesa queda acreditada, sin ORPHAN.

### N-C · El índice único nuevo de `payment_transactions` rompe los contracargos y las devoluciones hechas desde Mercado Pago · ALTA · HECHO
- `payments.service.js:383` guarda el tipo `AUTHORIZE` para todo lo que no sea APPROVED, incluidos `refunded` y `charged_back`. Una secuencia pending → approved → charged_back del mismo pago de Mercado Pago escribe dos veces `(X, AUTHORIZE)`.
- Con el índice único `(tenant_id, provider_txn_id, type)` de §18.3, el aviso del contracargo da `ER_DUP_ENTRY`. El webhook responde con error, Mercado Pago reintenta indefinidamente y el contracargo no se registra nunca.
- **Recomendación:** no usar ese índice. Deduplicar por `(provider_txn_id, estado real)`, o definir tipos correctos de forma aditiva.
- **Prueba:** pending → approved → charged_back del mismo id.

### N-D · Mover la deduplicación del webhook a una transacción propia puede perder aprobaciones · ALTA · HECHO (código actual) / HIPÓTESIS (efecto)
- El anexo A de §18.4 dice «deduplicación antes de cualquier bloqueo, en su propia transacción corta».
- Hoy `findWebhookEvent` toma como duplicado cualquier fila que exista, sin mirar `processed_at` (`payments.repository.js:151-154`). Además, la inserción y el procesamiento son atómicos (`payments.service.js:426-457`).
- Si la deduplicación se confirma sola y después el procesamiento falla, el reintento de Mercado Pago se descarta como duplicado. Hoy eso no pasa: la prueba `mp-webhook-transitions.test.js:102-113` lo cubre para el caso de falla antes de la transacción.
- **Recomendación:** dejar la deduplicación dentro de la misma transacción (hoy no participa de ningún ciclo de bloqueos), o tomar como duplicado solo lo que tenga `processed_at` cargado.

### N-E · Un segundo aprobado sobre un pago que ya está APPROVED se descarta sin aviso (falla preexistente, fuera del plan) · ALTA · HECHO en el código, que se dé en Mercado Pago es HIPÓTESIS
- En `payments.service.js:378`, si `mapped === payment.status` la función vuelve sin hacer nada.
- Un segundo pago aprobado de Mercado Pago, con otro id y la misma `external_reference` (el link pagado dos veces), no queda registrado. P19 solo cubre REJECTED, CANCELLED y EXPIRED. La regla de P20 «se aplica ese» no dice qué pasa si hay dos aprobados.
- Un solo `credit_state` por fila de pago no alcanza para representar varios pagos de Mercado Pago sobre el mismo cobro.
- **Recomendación:** registrar cada id aprobado de Mercado Pago que no sea el `provider_ref` del pago como un registro huérfano propio, visible en Conciliación.

---

## Los puntos de la auditoría anterior

### R-0 · Devoluciones por Mercado Pago apagadas: **RESUELTO**, con detalles abiertos
- Verifiqué que la única llamada a la devolución de Mercado Pago es `payments.service.js:575`. Cortarla antes de la transacción, por `provider`, es correcto.
- Todas las pruebas de devolución existentes son en efectivo (`payments-admin.test.js:84`, `cash-flow.test.js:88`, `analytics-flow.test.js:91`, `payments-flow.test.js:191`), así que el interruptor apagado no rompe ninguna.
- **MEDIA · HECHO** — falta definir cómo cuenta una devolución registrada a mano:
  - §18.0 punto 4 dice que es solo un registro (`audit_log`, sin fila en `refunds`);
  - el punto 5 dice que una devolución PENDING «se marca resuelta», sin decir a qué estado;
  - la analítica suma solo `refunds` APPROVED (`analytics.repository.js:36-38,99-101`). Una devolución normal hecha por fuera no baja las ventas netas.
  - Hay que definir la fila en `refunds` (estado, tope por pago, que no se pueda registrar dos veces) y quién puede hacerlo.
- **BAJA · HECHO** — inexactitudes del texto:
  - `refunded_amount` no existe como columna;
  - el cierre forzado no crea devoluciones PENDING (`tables.service.js:397-411`). El error viene de la auditoría v5;
  - «las pruebas existentes cubren el interruptor encendido» es falso: no hay ninguna prueba de devolución por Mercado Pago.

### 1 · Pago HELD de un PREPAY_ORDER: **PARCIALMENTE RESUELTO** · ALTA · HECHO en el texto
- **«Devolver por fuera» no libera el stock.** Llama a `endPrepay(CANCELLED)`, pero `endPrepay` hace su compare-and-set con `prepay_status='AWAITING'` (§4.6 punto 1 y §4.3) y con 0 filas no hace nada (punto 5). Desde REVIEW, las reservas quedarían retenidas para siempre.
- **«Mandar igual» ignora el cobrador y la moneda.** Exige solo monto ≥ snapshot. Contradice §2.2 N2: acreditaría plata que entró en otra cuenta.
- Tampoco define:
  - el orden de la acreditación respecto de 4.8 (falta `recomputeSessionTotal`);
  - qué pasa con lo cobrado de más.
- **REVIEW no está en los caminos de cancelación y cierre** (`cancelOrderOnce`, `decideQrOpening`, cierre forzado, `closeSession`, cierre automático):
  - hoy el personal puede cancelar un DRAFT retenido (`orders.service.js:663-665` solo frena al comensal);
  - esa cancelación libera los ingredientes, pero no el stock simple: `restoreSimpleStockFor` corre solo si `wasConfirmed` (`orders.service.js:704`);
  - además deja un HELD apuntando a un pedido cancelado.
- **Recomendación:**
  - que `endPrepay` acepte `prepay_status IN ('AWAITING','REVIEW')`;
  - «Mandar igual» solo con el mismo cobrador y la misma moneda;
  - agregar REVIEW a cada camino de cancelación y cierre.
- **Pruebas:** que el personal cancele un pedido en REVIEW, cierre forzado con REVIEW, y «Mandar igual» con otro cobrador → rechazado.

### 2 · OAuth: **RESUELTO en el diseño**, con la documentación [NV]
- PKCE S256 obligatorio, verifier cifrado y ligado al nonce, reclamo por compare-and-set sin bloqueo durante la red, guardado atómico, `invalid_grant` distinto de una falla de red, y rotación de `MP_CREDENTIALS_KEY`: todo correcto en el diseño.
- **MEDIA · HIPÓTESIS** — la recuperación supone que el access token viejo sigue valiendo después de la renovación [NV]. Hay que verificarlo en el sandbox o declararlo como limitación.
- **MEDIA** — sin salida cuando la cuenta queda muerta:
  - con el token vencido, los pendientes quedan «desconocidos» para siempre (§18.5);
  - mientras tanto bloquean el cambio de cuenta (§3.1 punto 5), «Liberar mesa» (D12) y el cierre automático (`payments_in_flight`, `tables.repository.js:250-251`).
  - Falta una salida para el encargado: «Dar por vencido sin verificar», auditada y como ORPHAN si después aparece un aprobado.

### 3 · Anular preferencias, pagos tardíos y aprobado después de un rechazo: **PARCIALMENTE RESUELTO** · ALTA
- Verificar con todos los resultados, la espera previa y el vencimiento de las preferencias viejas: bien encaminado.
- Quedan N-B, N-C y N-E.
- **MEDIA-ALTA · HECHO (contradicción interna del v6):**
  - §18.3 (D22) exige esperar 5 minutos después de `verified_unpaid_at` para el «reintento de cobro (2.3)»;
  - §18.7 dice que el comensal obtiene un link nuevo «al instante», y lo exige con una prueba;
  - además, `verified_unpaid_at` es una columna de F3 (migración `k`), pero D22 se aplica en F0.
- **MEDIA · HECHO** — hay dos EXPIRED que se tratan distinto:
  - el que vence el job se aplica si después llega un aprobado (prueba `payments-mp-expire.test.js:139-158`);
  - el de «Anular cobro» se vuelve ORPHAN (§2.3).
  - Ambos quedan como `status='EXPIRED'` y el diseño no dice cómo distinguirlos: falta un marcador.

### 4 · Orden global de bloqueos: **PARCIALMENTE RESUELTO** · MEDIA · HECHO
El anexo A no está completo ni es exacto:
- `decideQrOpening` (rechazo) hace sesión → pedidos → `UPDATE tables` (`tables.service.js:954,1006,1013`). Es la misma inversión que P22 y no está en el anexo.
- `submitOrder` toma el stock **antes** de `kitchen_ticket_counters` y `kitchen_tickets` (`orders.service.js:521-551`). El orden global pone las comandas antes que el stock. Además, `kitchen_ticket_counters` (fila compartida por sucursal, `kitchen.repository.js:108-114`) no figura.
- `chargeSession` no bloquea los pedidos antes del pago: los actualiza después de la caja (`payments.service.js:212-222`). La fila «[H] sesión → pedido → pago → caja» es inexacta. Hoy no hay ciclo porque la mesa serializa todo, pero el anexo pretende ser verificable.
- `cash` (ingreso o retiro), «Hoy: caja [H]», es falso: `cash.service.js:54-70` inserta sin transacción y sin bloqueo. Eso también afecta §18.6, que pide `CASH_IN`/`CASH_OUT` «en la misma transacción».
- Sumar N-D.
- **Recomendación:** rehacer el anexo con grep de cada `FOR UPDATE`, `UPDATE` e `INSERT` sobre filas compartidas, y agregar la prueba `moveSession` contra el rechazo de `decideQrOpening`.

### 5 · Cuenta de cada pago y transición de F2: **RESUELTO**, con un detalle
- La cuenta sale de `payment.mp_account_id` (NULL = cuenta global); «desconocido» en vez de «vacío»; corrige P21 (`payments.service.js:530`, verificado); control previo a STRICT; el webhook global solo acepta NULL. Correcto.
- **BAJA** — exigir `MP_STRICT_ACCOUNTS=true`, o cuenta propia, para activar el prepago. Así se cumple «la cuenta global solo para legacy» antes de F3.
- **BAJA** — falta una prueba de que no se puede conectar una cuenta para la sucursal de otra empresa.

### 6 · Libro: **MAYORMENTE RESUELTO** · MEDIA
- Buffer en `withTransaction`, descarte en ROLLBACK, hash canónico, recuperación declarada: correcto.
- **MEDIA:** «`flush` dentro del callback» depende de que cada función se acuerde de llamarlo. Los retornos tempranos (por ejemplo `payments.service.js:483-484,535-537`) perderían movimientos sin aviso, porque `finally` borra el buffer.
- **Recomendación:** que `withTransaction` haga el `flush` solo, al terminar el callback y antes del COMMIT, o que falle si el buffer no está vacío.

### 7 · Compatibilidad con todo apagado: **SIN RESOLVER** · ALTA
- La lista de §18.7 está completa en contenido, pero la afirmación «629 sin modificar» es falsa con el diseño actual (N-A).
- Además está la contradicción entre D22 y §18.7 (punto 3).

### 8 · Privacidad: **MAYORMENTE RESUELTO** · MEDIA/BAJA · HECHO
- Verifiqué que P24 no rompe ninguna pantalla:
  - la pantalla del comensal usa solo `remaining` y la fila propia (`order-panel.ts:383`, `pay-sheet.ts:23,29`);
  - el personal usa `/api/payments/sessions/:id/balance` (`session-order-detail.ts:280`, `payments-page.ts:400`);
  - la ruta del comensal solo cobra lo propio o la mesa (`payments.session.routes.js:19-31`).
- **MEDIA:** D7 dice que «los montos de otros nunca salen por la API del comensal», pero `othersSummary` es **por persona** (`orders.service.js:775-781,815`). Con dos personas en la mesa y los nombres visibles, el total de la otra persona queda identificado.
- **BAJA:** el interruptor de nombres apunta al campo equivocado. Los nombres con `id` están en `getGuestSession.participants` (`tables.service.js:698-705`), no en `tableStatus` (que no tiene `id`). Tampoco cubre:
  - `someoneElseOrdering` (`orders.service.js:819`);
  - el aviso de bienvenida (`table-session.ts:638`).

---

## Otras contradicciones del texto (cubiertas por la precedencia de §18, pero conviene limpiarlas)
- §6 y §7 todavía listan F0-R y la migración `b`.
- §2.2 dice que «Devolver» crea una devolución PENDING.
- §4.3 lista los estados de `prepay_status` sin REVIEW.
- §8 dice «PKCE [NV]».

---

## Dictamen: **RECHAZADO**

Sobre el diseño del Plan v6, base `b37837a`. Los defectos se corrigen en el texto, sin rediseñar. Bloquean comenzar F0:
1. **N-A:** contradice la restricción del dueño de conservar las 629 pruebas sin modificar (P2, A5, P20, `MP_NOT_CONFIGURED`).
2. **N-B:** P19 deja sin acreditar pagos legítimos.
3. **N-C, N-D y N-E:** posible pérdida de contracargos o aprobaciones.
4. **Punto 1:** «Devolver» desde REVIEW no libera el stock, y «Mandar igual» ignora el cobrador.
5. **D22 contra §18.7:** contradicción interna.

Además, el v7 debe corregir los hallazgos MEDIA de los puntos 4, 6, 8 y R-0.

**Nota:** F0-pre (§18.0), tomado solo, no tiene hallazgos bloqueantes, aparte de definir cómo cuenta la devolución hecha a mano. Si el dueño quiere separarlo, puede auditarse aparte. Esto **no** es una aprobación.

Esta auditoría **no autoriza** modificaciones, migraciones, commits, publicaciones ni despliegues, ni ninguna fase posterior. El v7, y después cada fase, necesitan una auditoría nueva, el «sí» expreso del dueño y la autorización aparte de todo lo que toca el motor de dinero [$].

---

**Archivos relevantes:**
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.repository.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payment.stateMachine.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\providers\mercadopago.provider.js`
- `c:\angular\pedidoscofee\backend\src\modules\tables\tables.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\orders\orders.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\orders\kitchen.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\cash\cash.service.js`
- `c:\angular\pedidoscofee\backend\src\withTransaction.js`
- `c:\angular\pedidoscofee\backend\migrations\0007_payments.sql`
- `c:\angular\pedidoscofee\backend\test\payments-flow.test.js`
- `c:\angular\pedidoscofee\backend\test\payments-mp-expire.test.js`
- `c:\angular\pedidoscofee\backend\test\mp-webhook-transitions.test.js`
- `c:\angular\pedidoscofee\backend\test\payments-webhook.test.js`
- `c:\angular\pedidoscofee\frontend\src\app\features\client\table-session.ts`
