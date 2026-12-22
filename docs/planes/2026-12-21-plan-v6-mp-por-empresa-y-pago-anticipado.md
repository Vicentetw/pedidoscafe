> ⛔ **ESTADO: RECHAZADO por el auditor (alcance acotado). NO PROGRAMAR.** Nada de este plan está en el código, salvo F0-pre (devoluciones por MP apagadas). La próxima versión es la v7: corregir lo que dice `2026-12-21-auditoria-plan-v6.md`. Ver `README.md` de esta carpeta.

# Plan v6: Mercado Pago por empresa y pago anticipado

**Fecha:** 2026-12-21 · **Base:** commit `b37837a` · **Etapa:** diseño. No se modificó código, documentación, configuración ni base.

Reemplaza al v5, cuya auditoría final fue **RECHAZADO con alcance acotado** (R-0 y puntos 1 a 8). **La sección 18 resuelve esa auditoría y prevalece sobre cualquier texto anterior que la contradiga.** El v5, a su vez, reemplazó al v4. La sección 14 resuelve los hallazgos del v2 (F1–F4, H1–H17), la 15 los del v3 (N1–N10) y la 16 los del v4 (R1–R6).

**Convenciones.** **[H]** = comprobado (código, documentación oficial o pruebas). **[Hip]** = hipótesis o estimación. **[NV]** = no verificado: se verifica antes de programar esa parte.

**Línea base [H]:** 629 pruebas, 629 pasan (2026-12-21, `b37837a`, MySQL descartable).

**Regla general.** Toda pieza de este plan que toca el **motor de dinero** necesita la autorización expresa del dueño, además de la aprobación del diseño. Eso incluye: orden de bloqueos del webhook, `credit_state`, `paidByParticipant`, `applyMpPaymentUpdate` y devoluciones. Esas piezas están marcadas **[$]**.

---

## 0. Qué existe hoy (verificado)

| Pieza | Estado | Evidencia |
|---|---|---|
| Cuenta de Mercado Pago por empresa | No existe; hay un token global | `mercadopago.provider.js:26,54,70,95,116` [H, confirmado por el auditor] |
| `payments:manage_mp_credentials` | El permiso existe pero ningún código lo usa | `shared/permissions.js:67` [H] |
| Pago anticipado | No existe. El mostrador lo prohíbe con `ORDER_NOT_CONFIRMED` | `payments.service.js:322-324` [H] |
| Cobrar un solo pedido de una mesa | No existe. `chargeSession INDIVIDUAL` cobra el saldo completo de la persona y marca pagados todos sus pedidos | `payments.service.js:103-110,123-127`; `orders.repository.js:78-88` [H] |
| Promociones | Se **recalculan con los canjes guardados** al enviar (`recomputeDiscountForOrder`, `promotions.service.js:190-213`). `applyPromotion`/`removePromotion` se pueden usar mientras el pedido no esté pagado y **no pasan** por `assertEditable` (`:114-182`). `submitOrder` reescribe los totales con descuento 0 antes de recalcular (`orders.service.js:539`) | [H, corregido según F3] |
| Lo que ve el comensal de los demás | **Pantalla:** los nombres de quienes están en la mesa (`tableStatus`) y un resumen sin nombre (`othersSummary`: cantidad de pedidos y total). **API (corregido en v6):** `GET /api/session/payments/balance` devuelve **nombre, adeudado, pagado, saldo y `public_id` de cada persona** de la mesa; la pantalla solo usa la fila propia (`order-panel.ts:381-384`) | `orders.service.js:768-790`; `payments.session.routes.js:15-17`; `payments.service.js:153-163` [H] |
| Libro inalterable | No existe | `0007_payments.sql:57,75,104` (cascadas) [H] |
| Conciliación contra Mercado Pago | No existe | `getReconciliation` [H] |
| Reservas de ingredientes con vencimiento | Existen. El stock simple no tiene reserva | `stock_reservations`, `orders.service.js:36-54` [H] |
| Confirmación del mozo del primer pedido por QR | Existe, con tres niveles | `mustHold`, `decideQrOpening`, `releaseHeldOrders` [H] |
| Cierre automático al saldar | Existe: `notifySession` → `autoFinishSession({settledNow:true})` si la mesa queda PAID | `payments.service.js:264-273`; `tables.housekeeping.js:78-82` [H] |
| Copias de la base | Sin copias automáticas (Clever DEV) | `INFRAESTRUCTURA.md` §1, §4 [H] |
| Devoluciones por Mercado Pago | **Activas.** Ruta `POST /api/payments/:id/refund` con `payments:refund`, que tienen owner, admin_general, admin_sucursal, encargado y **cajero**; botón «Devolver»; la llamada a Mercado Pago se hace dentro de la transacción. No hay interruptor | `payments.routes.js:33`; `0002_seed_system_roles.sql:50,79,108,137,161`; `payments-page.ts:173,453`; `payments.service.js:574-575` [H] |

---

## 1. Fallas preexistentes (cada una en un commit aparte, con su prueba que falla primero)

| # | Hallazgo | Sev. | Evidencia | Fase |
|---|---|---|---|---|
| P1 | Devolución con la llamada a Mercado Pago dentro de la transacción, sin idempotencia ni tiempo límite | ALTA | `payments.service.js:563-575` [H] | **F0-pre: se apaga** (§18.0). La corrección de fondo (ex F0-R) queda **diferida, fuera de alcance** |
| P2 | Se acredita `payment.amount` sin comparar el monto real, la moneda ni el cobrador | ALTA | `applyMpPaymentUpdate:375-416`; `provider:81` [H] | F0 [$] |
| P3 | Se puede abrir un segundo cobro de Mercado Pago con otro en curso | MEDIA-ALTA | `chargeSession:182-238` [H] | F0 [$] |
| P4 | Llamadas a Mercado Pago sin tiempo límite | MEDIA | `provider` [H] | F0 |
| P5 | La preferencia no vence | MEDIA | `createCheckout:38-51` [H] | F0 |
| P6 | Webhook sin firma si falta el secreto | MEDIA | `webhook.routes.js:30-38` [H]; Render [NV] | Dueño |
| P7 | No hay libro inalterable | MEDIA | [H] | F1 |
| P8 | SPLIT en efectivo: doble toque | B-M | [Hip] | F0 (prueba primero) |
| P9 | Orden de urgentes en Cocina | MEDIA | `kitchen.repository.js:152` [Hip] | F0 (prueba primero) |
| P11 | INDIVIDUAL después de GROUP vuelve a cobrar (el GROUP no se asigna a nadie) | MEDIA | `payments.repository.js:121-132` [H]; efecto [Hip] | F0 (prueba primero) [$] |
| P12 | «Liberar mesa» no mira los pagos en curso | MEDIA | `closeSession` [H] | F0 (D12) |
| P13 | Liberar y consumir reservas sin bloquearlas ni marcarlas con condición | MEDIA | `stock.service.js:69-107`, `inventory.repository.js:207-218` [H]; carrera [Hip] | F0 |
| P14 | El job libera reservas de pedidos todavía en la cocina | MEDIA | `releaseExpiredReservations.js` [H] | F0 |
| P15 | **Orden de bloqueos no uniforme**: el webhook, «Verificar pago», el vencimiento y la devolución bloquean **primero el pago**; el cobro y el envío bloquean primero la mesa. Hoy no se comprobó ningún ciclo [Hip]; F3 lo crearía | ALTA (para F3) | `payments.service.js:454,388,400,482,534,565,598` [H, F1 del auditor] | F0 [$] |
| P16 | El cierre forzado no bloquea la mesa | MEDIA | `forceCloseSession` `tables.service.js:397-405` [H, H5] | F0 |
| P17 | Rechazo por stock simple: la reserva de ingredientes ya tomada queda ACTIVE (la función devuelve `rejected` sin lanzar y la transacción confirma) (KNOWN_ISSUES A3) | MEDIA | `orders.service.js:521-526` [H] | F0 (prueba primero) |
| P18 | Una mesa pagada sin movimiento se cierra sola a los 30 min, aunque siga gente sentada | BAJA | `tables.paid_autoclose_minutes` [H] | Solo se documenta (es comportamiento actual) |
| P19 | **Un aprobado que llega después de un rechazo se pierde sin aviso.** `rejected`→REJECTED, estado sin salidas, y el retorno temprano descarta lo que llegue después. Si el comensal reintenta en la misma preferencia y el segundo intento se aprueba, la plata entra y no se registra | ALTA | `payments.service.js:364-369,378-379`; `payment.stateMachine.js:14` [H]; reintento en la misma preferencia [Hip: la doc dice «el usuario puede intentar pagar nuevamente», sin detallar] | F0 [$] (§18.3) |
| P20 | La verificación por `external_reference` lee **solo el primer resultado** (el más nuevo): un rechazo más nuevo tapa un aprobado | ALTA | `mercadopago.provider.js:100` [H] | F0 [$] (§18.3) |
| P21 | Sin token (`MP_NOT_CONFIGURED`), el job **vence los pendientes sin consultar** | MEDIA-ALTA | `payments.service.js:530` [H] | F0 [$] (§18.5) |
| P22 | **Inversión de bloqueos existente:** `startSession`, `moveSession`, `joinTable`, `addGuestParticipant` y `setSessionPeople` bloquean `tables` → `table_sessions`; `closeSession` y `autoFinishSession` bloquean la sesión y después hacen `UPDATE tables` | MEDIA | `tables.service.js:85,169,184,274,292,317-318,356-357,513-520,720,754,900`; `tables.repository.js:81` [H]; ciclo real [Hip, no reproducido] | F0 (prueba primero) (§18.4) |
| P23 | Stock simple: `UPDATE products` en el orden de los ítems, no por id. Dos pedidos [A,B] y [B,A] pueden cruzarse | MEDIA | `orders.service.js:36-54` [H]; ciclo [Hip] | F0 (prueba primero) (§18.4) |
| P24 | La API de saldo del comensal entrega nombre y montos de **todas** las personas de la mesa | MEDIA | `payments.session.routes.js:15-17`; `payments.service.js:153-163` [H] | F0 (§18.8) |
| P25 | `setReservationStatus` actualiza por id sin `tenant_id` | BAJA | `inventory.repository.js:215-217` [H] | F0, junto con P13 |
| P26 | Las preferencias creadas hasta hoy no vencen nunca (sin `expires`) | MEDIA | `mercadopago.provider.js:40-51` [H] | F0 (§18.3) |

---

## 2. Reglas transversales

### 2.1 Un único orden de bloqueos (F1 del auditor) [$]
**Orden global (completo en v6, §18.4): mesa física (`tables`, ids ordenados) → sesión (`table_sessions`) → pedidos (`orders`, por id) → comandas (`kitchen_tickets`) → pago (`payments`) → caja (`cash_sessions`, hoy desde `recordCashMovementForPayment`, `cash.repository.js:70`) → fidelización (`loyalty_accounts`, `loyalty.repository.js:20`) → `stock` y `products` (por id) → `mp_accounts` → cabecera del libro** (N8). El anexo A de §18.4 lista cada función con su secuencia.

Los caminos que hoy empiezan por el pago (webhook, «Verificar pago», `expireStaleMpPayments`, `refundPayment`) pasan a funcionar así:
1. leer el pago **sin bloqueo**: `session_id` y `order_id` nunca cambian [H: ningún UPDATE los modifica];
2. bloquear mesa → pedido → pago;
3. volver a leer el estado y seguir solo si sigue igual.

Los jobs y el webhook se envuelven en `retryOnDeadlock`. Es la corrección P15, en F0, con su prueba de concurrencia (webhook contra cobro, y webhook contra envío, a la vez).

### 2.2 Estado de acreditación del pago, no un estado nuevo (F2 y H3 del auditor) [$]
- La máquina de estados de `payments.status` **no cambia** (no existe `REVIEW`).
- Columna nueva `payments.credit_state`:
  - `NULL` = como hoy (acreditado según la lógica actual);
  - `HELD` = cobrado pero **no acreditado**, porque no coinciden el monto, la moneda o el cobrador;
  - `ORPHAN` = aprobado para un pedido vencido o cancelado;
  - `RESOLVED_CREDIT` / `RESOLVED_REFUND` = resolución elegida.
- **Un pago con `credit_state` HELD u ORPHAN no suma a nada:**
  - no llama a `applyApprovedAmount` ni a `markSessionOrdersPaid`;
  - `paidByParticipant` lo excluye: `AND (p.credit_state IS NULL OR p.credit_state='RESOLVED_CREDIT')`;
  - en `getReconciliation` (`:623`, `:645`) se muestra aparte. La analítica de ventas sale de `orders.payment_status`; `analytics.repository.js:37,100` suma **devoluciones** APPROVED [H]. Un HELD u ORPHAN nunca cambia `orders.payment_status` (prueba). Si se resuelve con «Devolver», esa devolución entra en devoluciones como cualquier otra.
- **Una sola resolución, elegida en Conciliación** con compare-and-set desde HELD/ORPHAN:
  - **«Aplicar a la cuenta»**: solo con la mesa abierta, usa la aplicación normal → `RESOLVED_CREDIT`;
  - **«Devolver»**: devolución PENDING → `RESOLVED_REFUND`. Hoy queda manual, porque las devoluciones están congeladas.

  Nunca las dos.

- **Reglas de «Aplicar a la cuenta» (N2):**
  - **prohibido** si el cobrador o la moneda no coinciden: esa plata no está en la cuenta del local. Solo queda «Devolver» y seguimiento manual con Mercado Pago;
  - se acredita el **monto real** (`transaction_amount`), guardado al aprobar en la columna nueva `payments.provider_amount`. Nunca `payment.amount`;
  - se aplica con `applyApprovedAmount(real)` a la mesa (solo si está abierta) o al pedido de mostrador;
  - **no** se llama a `markSessionOrdersPaid`, salvo que el monto real cubra **exactamente** el saldo de esa persona o ese pedido. En mostrador, `PAID` solo si el monto real es igual al total; si no, `PARTIALLY_PAID`.
- **Devoluciones sobre HELD u ORPHAN (N1) [$]:**
  - `refundPayment` **rechaza** los pagos con `credit_state` en `HELD`, `ORPHAN` o `RESOLVED_REFUND` (`HELD_REQUIRES_RESOLUTION`). Ningún camino resta `paid_amount` ni cambia el pedido por un dinero que nunca se acreditó;
  - **la única forma de devolver un HELD u ORPHAN es `resolveHeldPayment(paymentId, 'refund')`**. Con el pago bloqueado hace un compare-and-set `UPDATE payments SET credit_state='RESOLVED_REFUND' WHERE id=:id AND credit_state IN ('HELD','ORPHAN')` y, si `affectedRows=1`, crea la devolución PENDING en la misma transacción;
  - **base devolvible:** `provider_amount` si existe (lo que de verdad cobró Mercado Pago); si no, `amount`. Esto vale también en `refundPayment` para pagos normales con `provider_amount` cargado;
  - **«Aplicar a la cuenta»** (`resolveHeldPayment(paymentId, 'credit')`): compare-and-set `... SET credit_state='RESOLVED_CREDIT' WHERE id=:id AND credit_state IN ('HELD','ORPHAN')`, y además exige que **no exista ninguna fila en `refunds`** para ese pago (`sumRefunded = 0`, leído con el pago bloqueado);
  - el compare-and-set desde HELD u ORPHAN hace que **solo una de las dos resoluciones pueda ocurrir** (R1);
  - solo un pago con `credit_state` NULL o `RESOLVED_CREDIT` sigue el camino actual de `refundPayment`;
  - hoy `SETTLED_LIKE` incluye APPROVED y la devolución restaría `paid_amount` (`payments.service.js:567,595-606`) [H]. Va en F0, con su prueba de reproducción.

### 2.3 Pago en curso: verificar antes de volver a cobrar (requisito 12, F4 y H11 del auditor) [$]
- **Sin índice único nuevo.** Se busca por **estado**: `status IN ('CREATED','PENDING')`, con la mesa o el pedido **bloqueados**, porque esos bloqueos ya serializan los cobros [H: `chargeSession` bloquea la mesa y `chargeOrder` el pedido]. Así también quedan cubiertos los pagos en curso que ya existen hoy.
- **Política** (D15):
  - GROUP: bloqueado si hay **cualquier** cobro en curso en la mesa.
  - INDIVIDUAL de la persona X: bloqueado si hay un GROUP en curso o un INDIVIDUAL de X en curso.
  - **SPLIT: como hoy** (en paralelo permitido). Es contrato vigente; cambiarlo sería D15-b.
  - **PREPAY_ORDER**: uno solo por pedido (2.5).
  - **Efectivo en Caja** de algo con un cobro de Mercado Pago en curso: primero se consulta Mercado Pago (fuera de la transacción).
    - Si está aprobado, se aplica y no se cobra efectivo.
    - Si está pendiente, se bloquea con «Hay un pago de Mercado Pago en curso».
    - Si Mercado Pago no responde, se bloquea con «No pudimos verificar el pago anterior».
- **«Anular cobro de Mercado Pago»** (encargado):
  1. se vence la preferencia en Mercado Pago (`PUT /checkout/preferences/{id}` con `expiration_date_to` = ahora; la ruta PUT está documentada [H], su efecto sobre un pago en curso es [NV]);
  2. se consulta: si no hay pago, **EXPIRED** (nunca CANCELLED, ver la regla siguiente); si apareció, se aplica;
  3. si después llega un aprobado, entra como **ORPHAN** (nunca se acredita dos veces).
- **«Desconocido»** = tiempo límite, error 5xx o red. Nunca cambia un estado.
- **Un pago de Mercado Pago que pudo tener link nunca termina en CANCELLED (R2).** CANCELLED no tiene salidas en la máquina de estados (`payment.stateMachine.js:19`) y una aprobación posterior se perdería en silencio (`applyMpPaymentUpdate:378-379`). Por eso:
  - todo pago de Mercado Pago que tuvo link, o cuyo resultado de creación es desconocido, termina en **EXPIRED** (que sí admite EXPIRED → APPROVED);
  - CANCELLED queda solo para (a) efectivo y (b) Mercado Pago cuando la creación de la preferencia fue **rechazada con certeza** (respuesta 4xx). Hoy `finishMercadoPagoCheckout` pone CANCELLED ante **cualquier** error, incluido un tiempo límite: con P4 se corrige y el tiempo límite deja el pago en CREATED (desconocido);
  - **red de seguridad:** si igual llega un aprobado sobre un pago CANCELLED, `applyMpPaymentUpdate` no lo descarta: deja `status` igual, pone `credit_state='ORPHAN'`, guarda `provider_amount`, escribe `ORPHAN_ON_CANCELLED` en el libro y lo muestra en Conciliación.
- **Pago CREATED sin link** (cuando falló la creación de la preferencia): se consulta por `external_reference`. Si no hay nada y pasaron más de 2 minutos, **EXPIRED** (H17, R2).

### 2.4 Preferencias de Mercado Pago
- `expires: true` y `expiration_date_to` [H doc].
- `binary_mode: true` y exclusión de medios en efectivo (`ticket`, `atm`) **[NV: se verifican en la documentación antes de F0; si no existen, D16]**.
- `X-Idempotency-Key` en las POST **[NV para preferencias y devoluciones]**.
- Tiempo límite de 10 segundos.

---

## 3. Mercado Pago por empresa (F2)

### 3.1 Credenciales (verificado en la documentación oficial)
- La clave secreta de los webhooks es **por aplicación** y no caduca [H, resumen de la página oficial].
- El `notification_url` de la preferencia tiene prioridad [H].
- OAuth: el código de autorización dura 10 minutos y es de un solo uso; el token, 180 días; el `refresh_token` se renueva con cada uso; hace falta `offline_access` [H].
- **No verificado:** firma en las notificaciones de preferencia, clave por vendedor, vencimiento de las credenciales propias.

**Diseño:**
1. **OAuth con una aplicación nuestra.**
2. **La integridad no depende de la firma:**
   - webhook en `/webhooks/mercadopago/a/:accountPublicId`;
   - nueva consulta con el token de esa cuenta;
   - `external_reference` tiene que ser un pago nuestro **con ese `mp_account_id`**;
   - `collector_id` tiene que ser igual al `mp_user_id` de la cuenta;
   - el monto y la moneda tienen que coincidir.

   Si coincide la firma de nuestra aplicación, se registra **además**.
3. **Renovación** cuando faltan menos de 30 días, con las reglas de §18.2 (una sola a la vez, guardado atómico, `invalid_grant` ≠ falla de red). **Nunca** se pasa a la cuenta global.
4. **OAuth `state` (H8):**
   - HMAC con un **secreto propio `MP_OAUTH_STATE_SECRET`** (N6: no se reutiliza `SESSION_TOKEN_SECRET`, que cae a un valor de fábrica si falta, `config.js:47`; F2 **no habilita** OAuth si falta o vale el de fábrica, y la pantalla dice «Mercado Pago no está configurado en el servidor") de `{nonce, tenantId, userId, exp: 10 min}`;
   - el nonce se guarda en `mp_oauth_states` y se marca usado (de un solo uso);
   - a la vuelta se exige el mismo usuario logueado con `payments:manage_mp_credentials` en esa empresa;
   - **PKCE obligatorio con S256** [H doc, §18.2]: se habilita en la aplicación de Mercado Pago («requerir como obligatorios» `code_challenge` y el método); nunca `plain`.
5. **Cambio de cuenta** (otro `mp_user_id`): se bloquea si hay pagos CREATED o PENDING de la cuenta actual. Queda en `audit_log` y hay un aviso visible al superadmin.
6. **Token manual**, solo para el superadmin (D2).

### 3.2 Cuál cuenta se usa (H9)
- Única por `(tenant_id, branch_key)`, con `branch_key` como columna generada `COALESCE(branch_id, 0)`. Así hay una sola cuenta por empresa y una por sucursal.
- **Resolución** (D17):
  1. cuenta de la sucursal ACTIVE;
  2. si no hay, cuenta de la empresa ACTIVE;
  3. si no hay, **global solo si la empresa es legacy**;
  4. si no, `MP_ACCOUNT_REQUIRED`.

  Una cuenta de sucursal en `NEEDS_RECONNECT` **no** pasa a la de la empresa: se bloquea, para que no se cobre en otra cuenta sin que el dueño lo sepa.

### 3.3 Cuenta global legacy (H10)
- **Columna `tenants.mp_legacy_global`** TINYINT NOT NULL DEFAULT 0. **No va en `settings`.**
- Solo la cambia el superadmin, por una ruta de plataforma, y queda auditado.
- Hay una prueba que confirma que la clave no está en `KEYS` de `settings.routes.js`.
- **Transición:**
  1. se publica con `MP_STRICT_ACCOUNTS=false` (idéntico a hoy);
  2. el superadmin marca las empresas legacy (D3);
  3. se pasa a `true`.
- `mp_user_id` de la cuenta global: se obtiene al arrancar (`GET /users/me` con el token global) y se guarda en memoria (H17).

---

## 4. Pago anticipado (F3)

### 4.1 Configuración y canales (sin cambios para quien no lo active)
- `payments.prepay_qr`, `payments.prepay_counter`: false de fábrica.
- `payments.prepay_minutes`: 15.
- El **mozo** queda siempre fuera.
- **Validación cruzada (H7, N9):** el servidor rechaza cualquier escritura, de empresa o de sucursal y en cualquiera de las dos claves, que deje en alguna sucursal el **valor efectivo** (empresa → sucursal) `prepay_qr=true` junto con `close_when_paid=true`. Si ya existe `close_when_paid=true`, no se puede activar `prepay_qr` hasta apagarlo (la pantalla lo explica). Además, **la acreditación de un prepago nunca dispara el cierre por saldada**: `notifySession(..., {fromPrepay:true})` no llama a `autoFinishSession`. El cierre por inactividad (P18) queda como hoy.

### 4.2 Matriz con la confirmación del mozo (obs. 2 del dueño)
| `confirm_first_qr_order` | `prepay_qr` | Primer pedido por QR |
|---|---|---|
| on | off | Igual que hoy |
| off | off | Igual que hoy |
| on | **on** | El cliente toca «Mandar» → queda retenido (`held_at`, como hoy) → el mozo confirma → **el pedido queda «listo para pagar» y NO va a la cocina** → el cliente paga → cocina |
| off | on | El cliente toca «Pagar y mandar» → paga → cocina |

Igual para «cada persona nueva». Si el mozo rechaza, no se cobró nada.

### 4.3 Estado del prepago (D5)
- `orders.prepay_status`: NULL | `AWAITING` | `PAID`. Las salidas (vencido o cancelado) se registran en el libro y en el pago, y el pedido vuelve a NULL (§4.6 punto 4, N5).
- `orders.prepay_payment_id`: el **único** pago vigente de ese intento.
- **Todo compare-and-set incluye el pago (H2):** `UPDATE orders SET ... WHERE id=:id AND prepay_status='AWAITING' AND prepay_payment_id <=> :expectedPaymentId` (comparación que acepta NULL). La transición vale solo si `affectedRows = 1`.
- **Cómo nace el intento según el medio (R4):**
  - **«Pagar con Mercado Pago»:** `startPrepay` crea el pago de Mercado Pago y deja `prepay_payment_id` con ese id;
  - **«Pagar en caja»:** `startPrepay` deja el intento AWAITING con `prepay_payment_id = NULL` (todavía no hay pago). En Caja, `chargePrepaidOrder` crea el pago en efectivo y, en la misma transacción, hace el compare-and-set con `expectedPaymentId = NULL` → PAID;
  - **Mostrador** («Cobrar y mandar»): `startPrepay` y `chargePrepaidOrder` corren en **la misma transacción** (no hay intento previo que verificar).
- **Cambiar de medio dentro del mismo intento (R4)** (por ejemplo, el cliente empezó con Mercado Pago y termina pagando en efectivo):
  1. fuera de la transacción, la secuencia «Anular cobro de Mercado Pago» (2.3): vencer la preferencia y consultar. Si está aprobado, se aplica y **no** se cobra efectivo. Si está pendiente o Mercado Pago no responde, se bloquea;
  2. si no hay pago: con mesa → pedido → pago bloqueados, el pago viejo pasa a EXPIRED, se crea el pago nuevo y se hace `UPDATE orders SET prepay_payment_id=:nuevo WHERE id=:id AND prepay_status='AWAITING' AND prepay_payment_id=:viejo`;
  3. después se aplica como en 4.8. Un aprobado tardío del pago viejo entra como ORPHAN (R2), nunca como PAID.
- **Volver a pagar después de un intento terminado** (lo comprueba `startPrepay`, R5): con el pedido bloqueado, `startPrepay` busca el **último pago `PREPAY_ORDER` de ese pedido** por `payments.order_id` (`SELECT ... FOR UPDATE ORDER BY id DESC LIMIT 1`). Si es de Mercado Pago, exige `payments.verified_unpaid_at IS NOT NULL`. Esa columna nueva (F3) la escribe la consulta que confirma que Mercado Pago no tiene cobro y que la preferencia venció (`endPrepay`, el job de vencimiento, «Anular cobro»). Si no está verificado, primero se verifica, fuera de la transacción. Está permitido solo si el pago anterior está **verificado sin cobro**. Entonces se arma un intento nuevo, con reserva y snapshot nuevos y otro `prepay_payment_id`. Si el pago viejo aparece aprobado más tarde, va a **ORPHAN** (2.2): no se acredita y se resuelve una sola vez.

### 4.4 Ningún camino manda a la cocina un pedido en espera de pago (H1)
- `submitOrder`, con el pedido bloqueado: si `prepay_status` = `AWAITING` (con N5 no quedan pedidos vencidos ni cancelados), responde `ORDER_AWAITING_PAYMENT`, **salvo** que lo llame `releasePrepaid` con un parámetro interno que no se puede enviar por HTTP.
- **Orden fijo de comprobaciones con `prepay_qr` activo (N3)**, en `submitOrder` con la mesa y el pedido bloqueados:
  1. `mustHold` (confirmación del mozo, como hoy). Si corresponde, el pedido queda retenido (`held_at`) y termina ahí.
  2. Si no hay que esperar al mozo → `PREPAY_REQUIRED`, y la pantalla ofrece «Pagar y mandar».
- **Condiciones previas de `startPrepay` (N3)**, con la mesa y el pedido bloqueados:
  - pedido DRAFT del propio comensal, no retenido (`held_at IS NULL`);
  - **`mustHold(session, order)` tiene que dar falso**. Si la cuenta no está confirmada (`confirm_first_qr_order`) o la persona no está aprobada (`qr_confirm_each_person` → `personApproved`), responde `WAITER_CONFIRM_REQUIRED` y **no crea ningún pago**;
  - prepago habilitado para ese canal;
  - ningún otro intento AWAITING;
  - intento anterior verificado sin cobro (4.3).

  Así nunca se cobra antes de que el mozo confirme la presencia.
- `submitAllDraftsInSession` y `releaseHeldOrders` **saltean** los pedidos con prepago. Con prepago activo, `releaseHeldOrders` solo limpia `held_at` (queda «listo para pagar»).
- **Envío implícito del mozo** (`orders.service.js:500-502`): el mozo puede seguir enviando **borradores sin prepago** (contrato actual). Un pedido `AWAITING` no lo envía nadie; para mandarlo sin cobrar, el mozo primero **cancela el prepago** (`cancelPrepay`, que libera el stock) y después lo envía como pedido de mozo (D18).

### 4.5 Precios congelados (obs. 7 y H4)
1. **Al iniciar el pago** («Pagar y mandar» o «Cobrar y mandar»), en una transacción con mesa → pedido bloqueados:
   - se calculan los totales con la lógica actual (`sumTotals` + `recomputeDiscountForOrder` con los canjes guardados);
   - se guardan `prepay_amount`, `prepay_snapshot` (ítems, cantidades, precios unitarios, modificadores y sus `price_delta`, totales por línea, canjes y descuento, total) y `prepay_snapshot_sha`.
2. **Con el pedido en `AWAITING` todo queda bloqueado** con `ORDER_AWAITING_PAYMENT`: `addItem`, `updateItem`, `removeItem`, `applyPromotion`, `removePromotion`, `verifyAge` (si cambia ítems) y el cambio de nota. Solo se permite cancelar.
3. **`releasePrepaid`:**
   - **no** llama a `setOrderTotals` ni a `recomputeDiscountForOrder`;
   - vuelve a armar el snapshot desde la base y compara el SHA;
   - si coincide, envía con **esas** filas (tickets por estación como hoy);
   - si **no** coincide (solo posible por un error o una edición manual en la base), el pago queda `credit_state=HELD` y el pedido no se envía.

   **Resolución de HELD por snapshot** (D19), en Conciliación:
   - «Mandar a cocina igual», con los ítems del snapshot: el encargado lo confirma y queda auditado;
   - o «Aplicar a la cuenta» / «Devolver» (2.2).

   El cliente ve «Tu pago está en revisión, ya avisamos al encargado».

### 4.6 Stock: atómico e idempotente (obs. 3, H1 y H5)
- **Al iniciar:**
  - ingredientes: `reserveForOrder` con `expires_at = NULL` (el job genérico no las toca, [H] `inventory.repository.js:222`);
  - stock simple: se descuenta con la condición de hoy y `orders.prepay_stock='HELD'`.
- **Única función de salida: `endPrepay(orderId, paymentId, reason, conn)`**, con `reason` = `EXPIRED` (vencimiento) o `CANCELLED` (cancelación o cierre forzado). Es el **motivo** que va al libro y al pago; el pedido vuelve a NULL (R6).
- **Condición previa cuando el pago de Mercado Pago está PENDING (R3):** `cancelPrepay` y `cancelOrderOnce` **no llaman a `endPrepay` directamente**. Primero, fuera de la transacción, hacen la secuencia «Anular cobro de Mercado Pago» (2.3): vencer la preferencia, consultar y marcar `verified_unpaid_at`.
  - **aprobado:** se aplica como PAID (el pedido sale a la cocina), la cancelación **no se hace** y la pantalla lo explica («El cliente ya pagó»);
  - **pendiente o en proceso:** se bloquea («El cliente está pagando ahora»);
  - **Mercado Pago no responde:** se bloquea («No pudimos verificar el pago»);
  - **sin pago:** recién entonces `endPrepay(CANCELLED)`.

  El job de vencimiento ya consulta antes (4.6, H6). **Solo el cierre forzado** puede seguir sin verificar: deja el pago en EXPIRED (así un aprobado tardío entra como ORPHAN, R2), escribe `FORCE_CLOSE_UNVERIFIED` en el libro y lo muestra en Conciliación como riesgo auditado. El camino de D18 (el mozo manda el pedido para cobrarlo en la mesa) **solo** existe después de una cancelación verificada.
  1. compare-and-set del prepago (4.3);
  2. si `affectedRows = 1`:
     - `releaseForOrder` con reservas `FOR UPDATE` y `UPDATE ... AND status='ACTIVE'` (P13);
     - `restoreSimpleStock` solo si `UPDATE orders SET prepay_stock='RELEASED' WHERE prepay_stock='HELD'` afecta 1 fila;
  3. **el pago del intento se termina en la misma transacción (N4, R2):** CREATED o PENDING de Mercado Pago → **`EXPIRED`** (nunca CANCELLED); con `verified_unpaid_at` si la verificación previa lo confirmó; EXPIRED → APPROVED ya existe: un aprobado tardío entra como ORPHAN. Se invalida `checkout_url`. La preferencia ya se venció en la verificación previa (R3); en el cierre forzado, se vence después del commit. Así «Liberar mesa» y el cierre automático ya no lo cuentan como pago en curso;
  4. **el pedido vuelve a ser un borrador normal (N5):** el intento queda en el libro (`PREPAY_ENDED`: monto, SHA del snapshot, pago y motivo) y se ponen en NULL `prepay_status`, `prepay_payment_id`, `prepay_stock` y `prepay_snapshot`. El borrador se puede volver a pagar (intento nuevo), lo puede mandar el mozo (D18), borrar o mandar con el prepago apagado, y no traba el cierre automático más que cualquier borrador de hoy;
  5. si `affectedRows = 0`, no hace nada.

  Una segunda llamada es inocua.
- **Todos los caminos de cancelación y cierre pasan por `endPrepay`** cuando el pedido tiene prepago `AWAITING`:
  - `cancelOrderOnce` (cliente o personal);
  - `decideQrOpening` al rechazar la mesa o la persona (hoy hacen UPDATE directo, `tables.service.js:985-990,1005-1009`);
  - `forceCloseSession` (que además pasa a bloquear la mesa, P16);
  - `closeSession` (bloqueado con prepago en curso, 4.7);
  - el cierre automático (no cierra si hay prepago en curso: se agrega a `housekeepingFacts`);
  - el job de vencimiento.
- **Aprobación a tiempo:** compare-and-set `AWAITING → PAID` con el mismo `paymentId` → `releasePrepaid`. Las reservas **siguen ACTIVE** y no se vuelven a reservar ni descontar (`releasePrepaid` no llama a `validateAndReserveStock` ni a `validateAndDecrementSimpleStock`). `prepay_stock='SENT'`.
- **Aprobación tardía** (el compare-and-set falla): `credit_state=ORPHAN`. No se envía, no se vuelve a reservar y no se descuenta.
- **Vencimiento (H6):** el job **primero consulta a Mercado Pago** (fuera de la transacción), igual que `expireStaleMpPayments:525-532`.
  - **Aprobado:** se aplica como el webhook. Cuenta «a tiempo» si `date_approved ≤ prepay_expires_at`, comparados en **UTC** (N10), aunque el aviso haya llegado tarde.
  - **En proceso o pendiente:** se espera.
  - **Mercado Pago no responde:** **no vence** y se reintenta en la próxima vuelta. El stock queda reservado mientras tanto; es el costo de no cobrar dos veces.
  - **Nada y la preferencia vencida:** `endPrepay(EXPIRED)`.
- **Alineación de tiempos:**
  - `expiration_date_to` de la preferencia = `prepay_expires_at`;
  - el job genérico `expireStaleMpPayments` **excluye** `kind='PREPAY_ORDER'` (lo vence solo el job de prepago, así no hay dos tiempos distintos).

### 4.7 Mesa, movimientos y notificaciones tardías (obs. 8)
- **[H]** Un pedido no cambia de cuenta; cambiar de mesa conserva `table_sessions.id`; juntar conserva la cuenta principal.
- **El pago guarda y nunca actualiza:** `order_id`, `session_id`, `branch_id`, `participant_id`, `mp_account_id`.
- **Liberar mesa** con prepago AWAITING o un pago CREATED/PENDING: bloqueado (P12, D12).
- **Cierre forzado:** bloquea la mesa (P16) y aplica `endPrepay(CANCELLED)` a cada pedido AWAITING **sin verificación previa**: queda el pago en EXPIRED y `FORCE_CLOSE_UNVERIFIED` en el libro y en Conciliación (R3).
- **Separar mesas:** sin efecto sobre los pagos.
- **Notificación tardía** (pedido vencido o cancelado, o mesa cerrada): ORPHAN. **Nunca** se envía nada a la cocina; se registra en el libro y aparece en Conciliación.

### 4.8 Cobrar un pedido sin tocar a los demás (obs. 4 y H12) [$]
`chargePrepaidOrder(orderId, provider, actor)` para Caja y Mostrador, y la misma aplicación para la aprobación de Mercado Pago. En una transacción, mesa → pedido → pago:
1. en Caja: verifica `AWAITING`, que no venció, que no hay otro cobro en curso (2.3) y el `prepay_payment_id` esperado (NULL para «Pagar en caja», o el pago verificado del cambio de medio, R4). En Mostrador, el intento se crea en esta misma transacción (`startPrepay` + paso 2);
2. crea el pago `PREPAY_ORDER` con `order_id`, `session_id`, `participant_id` del pedido y `amount = prepay_amount`; la asignación lleva `order_id` y `participant_id`;
3. **aplica** (efectivo al instante; Mercado Pago al aprobar):
   - compare-and-set a `PAID`;
   - `releasePrepaid`;
   - `recomputeSessionTotal` (T sube X);
   - **`applyPrepaidAmount(X)`**: suma **exactamente X** a `paid_amount`, **sin la lógica de excedente** de `applyApprovedAmount`. Esa lógica, con una mesa ya pagada de más (H12), convertiría parte del prepago en una devolución espuria;
   - `syncSessionStatus`;
   - `payment_status='PAID'` **solo de ese pedido**;
   - **no** se llama a `markSessionOrdersPaid`.

**Invariantes, con prueba para cada una (no solo con el razonamiento):**
- saldo de la mesa (T − P): sin cambios;
- saldo de la persona: +X en lo pedido, +X en lo pagado, sin cambios;
- saldo y pedidos de las demás personas: sin cambios;
- excedente previo de la mesa: sin cambios;
- con la mesa en PAID: pasa a PARTIALLY_PAID al enviar y vuelve a PAID al acreditar, sin disparar el cierre (4.1).

### 4.9 Mostrador
`payments.prepay_counter=true`: «Cobrar y mandar» llama a `chargePrepaidOrder`, que inicia y aplica en el mismo momento en efectivo, o deja el pago en espera con Mercado Pago. Con la opción apagada, `chargeOrder` sigue igual que hoy, con `ORDER_NOT_CONFIRMED`.

---

## 5. Libro financiero (F1, obs. 5, H13 y H14)

**Tablas `payment_ledger` y `payment_ledger_heads`, SIN ninguna clave foránea** (H14). Así `resetTenant` sigue funcionando sin tocar el helper de pruebas. La integridad referencial se controla con pruebas.

**Concurrencia:**
- cabecera por empresa con `FOR UPDATE`, `seq = last_seq + 1` y único `(tenant_id, seq)`;
- **los movimientos se juntan durante la transacción y se escriben al final** (helper `ledger.collect(conn, entry)` + `ledger.flush(conn)` antes del commit). Así el bloqueo de la cabecera es siempre el último, también en `splitEqual` y otros flujos con varias escrituras.

**Cobertura completa de escrituras:**
- `CHARGE_CREATED`;
- `CHECKOUT_PENDING` y `CHECKOUT_FAILED`, en una transacción corta propia, porque `finishMercadoPagoCheckout` está fuera de la principal;
- `APPROVED` y `REJECTED`;
- `EXPIRED` y `CANCELLED`;
- `CREDIT_HELD`, `ORPHAN`, `RESOLVED_CREDIT` y `RESOLVED_REFUND`;
- `REFUND_PENDING_AUTO` (excedentes);
- `REFUND_REQUESTED` y `REFUNDED`;
- `CANCEL_PAID`;
- `CASH_SALE`, `CASH_IN` y `CASH_OUT` (movimientos manuales de caja);
- `PREPAY_STARTED`, `PREPAY_METHOD_CHANGED`, `PREPAY_ENDED` (con motivo), `VERIFIED_UNPAID`, `ORPHAN_ON_CANCELLED` y `FORCE_CLOSE_UNVERIFIED` (R2, R3, R4, R5, R6).

Una prueba recorre cada camino y exige su fila.

**Protección, en capas:**
1. **Código:** el repositorio solo inserta. Una prueba estática confirma que no hay `UPDATE` ni `DELETE` de `payment_ledger` en `src/`.
2. **Triggers** BEFORE UPDATE/DELETE con `SIGNAL`, en un archivo de migración **separado**, solo si Clever lo permite. Se prueba en una base de prueba de Clever; si no se puede, queda como limitación declarada [Hip/NV].
3. **Usuario de base sin permiso de UPDATE ni DELETE** sobre el libro: requiere un plan que permita crear usuarios (D9).
4. **Cadena SHA-256:** detecta cambios, **no los impide**.
5. **Ancla externa:** `last_seq` y `last_hash` por empresa en **Firestore** (plan Spark gratis, usando el `firebase-admin` que ya está; cuotas [NV]). **No en Firebase Storage**, porque exige Blaze (H16).
   - Cada ancla es un documento **nuevo** creado con `create()`, que falla si ya existe. Nunca `set` ni `update`.
   - **Limitación declarada (N7):** la misma credencial del servidor podría borrar o crear anclas. Por eso, además, se **exporta** una vez por día el resumen de anclas fuera del sistema (descarga del superadmin, D20).
   - En las pruebas el job es **inyectable y queda apagado**: la suite nunca escribe en el Firestore real (`fake-firebase.js` no simula Firestore).
   - Frecuencia: al arrancar y cada 6 horas.
   - **Ventana sin detección declarada:** hasta 6 horas, más el tiempo dormido de Render.
6. **Conciliación contra Mercado Pago** (F4): es la verdad externa.

---

## 6. Modelo de datos y migraciones (una por fase; cada archivo con una sola sentencia DDL)

Cada archivo tiene **una sola** sentencia de estructura. MySQL 8 la aplica de forma atómica, así que no puede quedar aplicada a medias (H15). Las tablas nuevas no llevan claves foráneas.

| Fase | Archivo (número al implementar) | Sentencia |
|---|---|---|
| F0 | `a_payments_checkout_credit.sql` | `ALTER TABLE payments ADD COLUMN checkout_url VARCHAR(500) NULL, ADD COLUMN credit_state VARCHAR(16) NULL, ADD COLUMN provider_amount DECIMAL(12,2) NULL` |
| F0-R | `b_refunds_idempotency.sql` | `ALTER TABLE refunds ADD COLUMN idempotency_key VARCHAR(64) NULL, ADD UNIQUE KEY uq_refunds_idem (idempotency_key)` |
| F1 | `c_payment_ledger.sql` | `CREATE TABLE payment_ledger (...)` |
| F1 | `d_payment_ledger_heads.sql` | `CREATE TABLE payment_ledger_heads (...)` |
| F1 (opc.) | `e1_ledger_no_update.sql` y `e2_ledger_no_delete.sql` (un `CREATE TRIGGER` por archivo) | Triggers (si se aprueban y Clever lo permite) |
| F2 | `f_mp_accounts.sql` | `CREATE TABLE mp_accounts (..., branch_key BIGINT AS (COALESCE(branch_id,0)) STORED, UNIQUE (tenant_id, branch_key))` |
| F2 | `g_mp_oauth_states.sql` | `CREATE TABLE mp_oauth_states (...)` |
| F2 | `h_payments_account.sql` | `ALTER TABLE payments ADD COLUMN mp_account_id BIGINT UNSIGNED NULL` |
| F2 | `i_tenants_mp_legacy.sql` | `ALTER TABLE tenants ADD COLUMN mp_legacy_global TINYINT(1) NOT NULL DEFAULT 0` |
| F3 | `k_payments_verified_unpaid.sql` | `ALTER TABLE payments ADD COLUMN verified_unpaid_at TIMESTAMP NULL` (R5) |
| F3 | `j_orders_prepay.sql` | `ALTER TABLE orders ADD COLUMN prepay_status ..., prepay_payment_id ..., prepay_amount ..., prepay_expires_at ..., prepay_snapshot JSON NULL, prepay_snapshot_sha CHAR(64) NULL, prepay_stock VARCHAR(12) NULL, ADD KEY idx_orders_prepay (tenant_id, prepay_status, prepay_expires_at)` |

**Si una falla:**
- el runner no la registra y la sentencia no quedó aplicada (es atómica), así que se corrige y se vuelve a correr;
- cada archivo trae, comentada, una consulta de verificación (`information_schema`) para comprobar el estado antes de reintentar.

**Configuración** (`settings`): `payments.prepay_qr`, `payments.prepay_counter`, `payments.prepay_minutes`.

**Variables de Render:** `MP_STRICT_ACCOUNTS`, `MP_CREDENTIALS_KEY`, `MP_OAUTH_CLIENT_ID`, `MP_OAUTH_CLIENT_SECRET` y `MP_OAUTH_STATE_SECRET`.

**Dependencias entre fases:**
- F0 → F1;
- F0-R es opcional y requiere autorización;
- F1 → F2 → F3;
- F1 + F2 → F4.

---

## 7. Archivos y funciones a modificar

**F0 [$]:**
- `providers/mercadopago.provider.js`: tiempo límite, vencimiento, `binary_mode` y exclusiones [NV], `GET /users/me` y `expirePreference` (PUT).
- `payments.service.js`:
  - orden de bloqueos en `processMpWebhookNotification`, `checkPendingMpPayment`, `expireStaleMpPayments` y `refundPayment` (P15);
  - pagos en curso en `chargeSession` y `chargeOrder` (2.3);
  - en `applyMpPaymentUpdate`, la validación de monto, moneda y cobrador → `credit_state=HELD` (P2);
  - `cancelMpCharge` (nuevo).
- `payments.repository.js`:
  - `paidByParticipant` excluye HELD y ORPHAN;
  - `findInflight` (nuevo).
- `refundPayment`: con `credit_state` HELD/ORPHAN/RESOLVED_REFUND no toca mesa ni pedido (N1); `resolveHeldPayment` (nuevo: «Aplicar a la cuenta» / «Devolver» con las reglas de N2).
- `getReconciliation` y `analytics.repository.js:37,100`: excluir o mostrar `credit_state`.
- `tables.service.js`: `closeSession` (P12) y `forceCloseSession` con bloqueo (P16).
- `inventory/stock.service.js` e `inventory.repository.js` (P13).
- `jobs/releaseExpiredReservations.js` (P14).
- P8, P9, P11 y P17: solo si las pruebas los reproducen.

**F0-R [$]:** `refundPayment` en dos fases y `refund()` con clave de idempotencia [NV].

**F1:**
- `payments/ledger.repository.js` y `ledger.service.js` (nuevos);
- `collect`/`flush` en cada camino de la sección 5;
- `jobs/anchorLedger.js`, que usa Firestore.

**F2:**
- `payments/mpAccounts.{repository,service,routes}.js`, `src/secretBox.js` (AES-256-GCM, `crypto` nativo), OAuth con `state`/PKCE;
- proveedor con parámetro `account`;
- `webhook.routes.js`: ruta nueva, la actual sin cambios;
- `jobs/refreshMpTokens.js`;
- ruta de plataforma para `mp_legacy_global`;
- frontend: Configuración → Mercado Pago, y Empresas.

**F3:**
- `orders.service.js`:
  - `submitOrder`, con el control de 4.4;
  - `submitAllDraftsInSession` y `releaseHeldOrders` (saltear);
  - `startPrepay` con sus condiciones previas (N3), `releasePrepaid`, `endPrepay` (también termina el pago y vuelve el pedido a NULL, N4/N5) y `cancelPrepay` (nuevas);
  - `assertEditable`/`lockEditableOrder`;
  - `mustHold` (matriz 4.2);
  - `cancelOrderOnce`.
- `promotions.service.js`: `applyPromotion`/`removePromotion` bloqueados con AWAITING.
- `tables.service.js`: `decideQrOpening` (aceptar sin enviar con prepago; rechazar con `endPrepay`), `forceCloseSession` y `closeSession`.
- `tables.repository.js`: `housekeepingFacts` cuenta los prepagos en curso.
- `payments.service.js`:
  - `chargePrepaidOrder`, `applyPrepaidAmount`;
  - la rama `PREPAY_ORDER` en `applyMpPaymentUpdate`;
  - `notifySession` con `fromPrepay`;
  - `expireStaleMpPayments` excluye `PREPAY_ORDER`.
- `jobs/expirePrepaidOrders.js`.
- `platform/settings.routes.js`: claves nuevas y validación cruzada con `close_when_paid`.
- Frontend:
  - comensal: «Pagar y mandar», esperando pago, en revisión;
  - Caja: «Esperando cobro para mandar» y «Anular cobro MP»;
  - Mostrador;
  - Configuración y Conciliación (HELD/ORPHAN con sus dos resoluciones);
  - tutoriales y manual.

**F4:** `reconcileWithMp` (solo lectura) y la pantalla.

---

## 8. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Cambiar el orden de bloqueos del webhook (P15) | Va primero, solo, con pruebas de concurrencia. Las 629 tienen que pasar. Requiere autorización [$]. |
| `paidByParticipant` con `credit_state` | Con `credit_state` NULL en todas las filas existentes, el resultado es idéntico. Prueba que lo demuestra. |
| Bloquear «Liberar mesa» con un pago en curso (D12) | Mensaje claro, «Verificar pago» y «Anular cobro de Mercado Pago». El cierre forzado sigue. |
| Stock reservado mientras Mercado Pago no responde | Se prefiere no cobrar dos veces. Reporte de prepagos con más de N minutos. |
| `releasePrepaid` y `submitOrder` | Se extrae el bloque de tickets **sin cambiar su comportamiento**, después de confirmar que las pruebas existentes cubren ese camino. Si no, primero se agregan pruebas. |
| OAuth | `state` firmado de un solo uso, PKCE [NV], bloqueo del cambio de cuenta con pagos en curso, auditoría. |
| Render dormido | El vencimiento consulta Mercado Pago y decide por `date_approved`. D1. |
| **Revertir F3** con pagos `PREPAY_ORDER` vencidos, pendientes o huérfanos (H15): el código anterior los trataría por la rama de mesa y marcaría pagados todos los pedidos de la persona | **No se revierte el código de F3: se apaga con la configuración.** Revertir el código solo cuando no haya `PREPAY_ORDER` en CREATED o PENDING, ni con `credit_state` sin resolver, y hayan pasado 30 días desde el último. |
| **Revertir F2** (H15): `expireStaleMpPayments` con el token global marcaría vencidos los pagos de cuentas propias | **Se apaga con `MP_STRICT_ACCOUNTS=false`** y desactivando cuentas, sin revertir el código. Revertir el código solo cuando no haya pagos de cuentas propias en CREATED o PENDING y esté hecha la conciliación de los últimos 30 días. |
| Firestore: cuotas | [NV]. Si no alcanzan, D8. |

---

## 9. Pruebas

**Regresión:** las 629 **sin modificar**. En cada fase se entrega como evidencia `git diff --stat <base>..HEAD -- backend/test`, que tiene que mostrar **solo archivos nuevos**. Si una prueba existente falla, se frena y se informa.

**Reproducción de hallazgos** (cada una tiene que fallar antes de la corrección):
- P2, P3, P8, P9, P11, P12, P13, P14, P15, P16 y P17;
- y de la auditoría: H1 (un borrador AWAITING enviado por «Ya pedimos todo», al confirmar el mozo y por el envío del mozo), H2, H3, H4, H5, H6, H7, H8 y H12, cuando exista el código de cada fase.

**Por fase:**
- **F0:**
  - N1: la devolución de un pago HELD u ORPHAN no cambia `paid_amount` ni el pedido;
  - R1: `refundPayment` sobre HELD/ORPHAN rechazado; «Devolver» y después «Aplicar» (y al revés, y los dos a la vez con dos conexiones) → solo una resolución; la base devolvible es `provider_amount`;
  - R2: anular el cobro → llega un aprobado → ORPHAN visible en Conciliación (no se pierde); un aprobado sobre un pago CANCELLED → ORPHAN; tiempo límite al crear la preferencia → CREATED y no CANCELLED;
  - N2: «Aplicar» prohibido con cobrador o moneda distintos; acredita el monto real; sin `markSessionOrdersPaid` si no cubre exacto;
  - un ORPHAN no cambia `orders.payment_status`;
  - concurrencia webhook contra cobro y contra envío (sin ciclo);
  - monto o cobrador distinto → HELD, sin acreditar, en Conciliación;
  - `paidByParticipant` idéntico con `credit_state` NULL;
  - pago en curso: mismo link, Mercado Pago caído → bloqueado;
  - efectivo con Mercado Pago en curso → verifica primero;
  - anular el cobro de Mercado Pago y que después llegue aprobado → ORPHAN.
- **F1:**
  - una fila por cada camino de la sección 5;
  - 20 escrituras concurrentes de una empresa → `seq` continuo;
  - las empresas no se bloquean entre sí;
  - `verifyChain` detecta una alteración;
  - prueba estática sin UPDATE ni DELETE;
  - `resetTenant` sigue limpiando (sin claves foráneas).
- **F2:**
  - token nunca en respuestas ni logs;
  - `MP_ACCOUNT_REQUIRED`; legacy solo con la columna;
  - `mp_legacy_global` fuera de `KEYS`;
  - `STRICT=false` idéntico a hoy;
  - aviso de la cuenta A con un pago de B → rechazado; `collector` distinto → HELD;
  - OAuth: `state` vencido, reutilizado, de otra empresa o de otro usuario → rechazado;
  - cambio de cuenta con pagos en curso → bloqueado;
  - renovación con rotación y `NEEDS_RECONNECT`;
  - cuenta de sucursal en `NEEDS_RECONNECT` no pasa a la de la empresa.
- **F3:**
  - N3: `startPrepay` sin confirmación del mozo → `WAITER_CONFIRM_REQUIRED` y ningún pago creado, en las cuatro celdas de 4.2 y con «cada persona nueva»; `mustHold` se evalúa antes que `PREPAY_REQUIRED`;
  - N4: después de `endPrepay` el pago queda EXPIRED y «Liberar mesa» no lo cuenta;
  - R3: cancelar con un pago PENDING → primero verifica; aprobado → PAID y no se cancela; pendiente o Mercado Pago caído → bloqueado; cierre forzado → EXPIRED + `FORCE_CLOSE_UNVERIFIED`;
  - R4: Mercado Pago pendiente → anular → efectivo en Caja → PAID con un solo ticket; «Pagar en caja» desde el inicio → PAID; un aprobado tardío del pago viejo → ORPHAN;
  - R5: volver a pagar sin `verified_unpaid_at` → primero verifica; con verificación → intento nuevo;
  - N5: un borrador con un intento terminado se puede volver a pagar, mandar por el mozo, borrar y mandar con el prepago apagado;
  - N10: `date_approved` en otra zona horaria se compara bien;
  - prepago apagado → idéntico (pruebas espejo de `orders-flow` y `payments-flow`);
  - matriz 4.2 completa, también por persona;
  - H1: los cuatro caminos de envío no mandan un pedido AWAITING;
  - H2: aprobado tardío del intento 1 después de abrir el intento 2 → ORPHAN, no PAID;
  - H3: un ORPHAN no cambia `paid_amount` ni `paidByParticipant`; resolución única;
  - H4: promociones y ediciones bloqueadas con AWAITING; el descuento congelado llega intacto al envío;
  - H5: cada camino de cancelación y cierre libera el stock exactamente una vez;
  - H6: aprobado a tiempo con el aviso tarde y el job antes que el aviso → PAID (por `date_approved`); Mercado Pago caído → no vence;
  - H7: con prepago, la mesa no se cierra al acreditar; `close_when_paid` rechazado con `prepay_qr`;
  - H12: mesa ya pagada de más + prepago → el excedente previo sin cambios;
  - **mesa compartida:** A prepaga mientras B tiene saldo, más GROUP, SPLIT e INDIVIDUAL de B antes y después → todos los saldos según 4.8;
  - **cocina:** exactamente un ticket, idéntico al snapshot;
  - **stock:** vencimiento contra aprobación a la vez (dos conexiones) → un solo ganador, liberación única;
  - **concurrencia:** webhook, verificación y job a la vez → una sola acreditación y un solo ticket;
  - **movimientos:** cambiar, juntar y separar mesas con un pago en curso;
  - **seguridad:** el comensal no ve ni inicia el prepago de otro; empresa, sucursal y cuenta siempre del servidor;
  - **recuperación:** proceso caído después del commit → la cocina lo ve por la consulta de 30 s; Mercado Pago con tiempo límite al crear la preferencia → CREATED sin link resuelto por 2.3.
- **F4:** Mercado Pago simulado, con los cuatro tipos de diferencia por empresa y sucursal.

---

## 10. Costos y capacidad

| Recurso | Hecho | Impacto estimado |
|---|---|---|
| Conexiones MySQL | Clever DEV, 5 conexiones; `DB_CONNECTION_LIMIT=3` [H doc] | Ninguna fase retiene conexiones durante llamadas de red (P1 lo corrige). Jobs nuevos cortos: vencimiento de prepagos 1/min, tokens 1/día, ancla 4/día. La cabecera del libro serializa por empresa [Hip: impacto bajo]. Riesgo de saturación en hora pico con 3 conexiones [Hip]: medir en el piloto. |
| Almacenamiento | ~6 KB por pedido; base de 10 MB [H] | Libro: +1–1,5 KB por pedido pagado. Snapshot: 0,5–2 KB por prepago. `mp_oauth_states` se purga. **Con 10 MB y prepago, la base se llena en semanas** [Hip] → D9. |
| Copias | Sin copias automáticas [H] | Copia manual antes de cada migración (sección 11). La base paga trae copias diarias [H doc, precio orientativo ~€5 o más]. |
| Render | Gratis, se duerme a los 15 min [H] | Arranque de 30–60 s [Hip]. Starter ~USD 7 [H doc, orientativo] → D1. |
| Firestore (ancla) | `firebase-admin` ya está [H] | Plan Spark gratis; cuotas [NV]. |
| Mercado Pago | Token de 180 días [H] | Comisiones a cargo de cada empresa [NV: tasas]. Aplicación OAuth [NV: costo y aprobación]. |
| Desarrollo | — | F0 4–5, F0-R 1, F1 3, F2 5–6, F3 7–8, F4 2 ≈ **22–25 jornadas** [Hip] |

---

## 11. Copia, restauración y reversión

1. **Copia** con `mysqldump --single-transaction --routines --triggers`, con las variables solo en la terminal. La hace el dueño (`INFRAESTRUCTURA.md` §4).
2. **Restauración de prueba** en MySQL local de Docker, después `migrate:status` y `migrate` **contra esa copia**, más una consulta de verificación de cada columna o tabla. Si falla, no se migra producción.
3. **Migración en producción:** un archivo por vez, con verificación después de cada uno.
4. **Corrección hacia adelante (N10):** en F2/F3, cuya reversión de código está limitada (§8), ante un defecto se apaga la opción (`prepay_*`=false o `MP_STRICT_ACCOUNTS=false`), se corrige con un commit nuevo auditado y se vuelve a encender; los datos ya escritos se conservan. Si se revierte F1, F4 marca en Conciliación el **hueco del libro** (período sin filas) para que no se lea como «sin movimientos».
5. **Reversión:**
   - F0 y F1: revertir el código (las columnas y tablas nuevas quedan sin usar).
   - F2 y F3: **con la configuración**, no con el código (sección 8).
   - Restauración total desde la copia: último recurso, con el local cerrado y autorización, perdiendo lo posterior.
   - **Revertir el código no revierte los datos.**

---

## 12. Compatibilidad

Con F0 publicado y todo lo demás apagado, el comportamiento es igual al actual, **salvo las correcciones de F0**. La lista completa y sus efectos visibles está en §18.7; cada una se aprueba por separado.

Rutas, respuestas y columnas existentes no cambian. Solo se agregan campos.

---

## 13. Decisiones del dueño

| # | Decisión | Recomendación |
|---|---|---|
| D1 | Render pago antes del prepago en un local real | Sí |
| D2 | OAuth, más token manual solo para el superadmin | Sí |
| D3 | Qué empresas quedan como legacy de la cuenta global | Las que hoy cobran con Mercado Pago, con nombre |
| D4 | **Devoluciones por Mercado Pago apagadas** (F0-pre, `MP_REFUNDS_ENABLED=false`); «Devolver» = registro manual. La devolución automática (ex F0-R) queda diferida. Sacarle `payments:refund` al cajero es una migración de datos aparte | Sí (decidido por el dueño: apagadas); la migración del cajero, aparte |
| D5 | Estado del prepago en una columna propia | Sí |
| D6 | Con confirmación y prepago: confirmar antes de pagar | Sí |
| D7 | Privacidad en la mesa: **decidido por el dueño**: los nombres de la mesa se siguen viendo (ayudan a detectar infiltrados), con un interruptor para ocultarlos. Los montos de otros nunca salen por la API del comensal. Detalle campo por campo en §18.8 | Decidido |
| D8 | Ancla en Firestore (gratis) | Sí |
| D9 | Base paga antes del piloto con prepago | Sí |
| D10 | Pago huérfano: resolución en Conciliación («Aplicar a la cuenta» o «Devolver», una sola) | Sí |
| D11 | (eliminada: ya no hay índice único) | — |
| D12 | «Liberar mesa» bloqueado con un pago en curso | Sí |
| D13 | Orden F0-pre → F0 → F1 → F2 → F3 → F4, cada fase con autorización (F0-R diferida) | Sí |
| D14 | Aprobación técnica por un auditor en cada fase | Sí |
| D15 | Política de cobros en curso de 2.3 (SPLIT en paralelo como hoy). D15-b: bloquear también SPLIT | 2.3 sin D15-b |
| D16 | Si `binary_mode` o las exclusiones no existen en la API: ¿aceptar medios en efectivo con vencimiento corto, o solo tarjeta y dinero en cuenta? | Solo tarjeta y dinero en cuenta |
| D17 | Cuenta de sucursal caída: no pasar a la de la empresa | Sí |
| D18 | El mozo no envía un pedido AWAITING: primero cancela el prepago | Sí |
| D19 | Pago HELD por snapshot distinto: «Mandar igual» (encargado), «Aplicar» o «Devolver» | Sí |
| D20 | Export diario del resumen de anclas fuera del sistema (descarga del superadmin), como complemento de Firestore | Sí |
| D21 | Cierre forzado con un cobro de Mercado Pago sin verificar: se permite, queda auditado y visible en Conciliación (R3) | Sí |
| D22 | Espera antes de un cobro nuevo cuando el anterior quedó «verificado sin cobro» (§18.3) | 5 minutos |
| D23 | Pago anticipado en revisión (HELD): el stock queda retenido hasta que el encargado resuelva, con aviso en Conciliación (§18.1) | Sí |
| D24 | Vencer en lote las preferencias viejas (anteriores a F0) antes de activar el prepago (§18.3) | Sí |
| D25 | Interruptor de nombres: `tables.guest_see_names`, por empresa y sucursal, de fábrica **sí** (§18.8) | Sí |

---

## 14. Resolución de la auditoría del v2

| Hallazgo | Resolución en el v3 |
|---|---|
| F1 orden de bloqueos | 2.1 + P15 en F0 [$] |
| F2 `REVIEW` | 2.2: `credit_state`, la máquina de estados no cambia |
| F3 imprecisiones | Sección 0 corregida (promociones y P10) |
| F4 `inflight_key` | Eliminado; búsqueda por estado bajo bloqueo (2.3) |
| H1 | 4.4 |
| H2 | 4.3 (compare-and-set con `prepay_payment_id`) + 2.4 + volver a pagar solo con el anterior verificado |
| H3 | 2.2 (HELD/ORPHAN no acreditan; resolución única) |
| H4 | 4.5 |
| H5 | 4.6 (`endPrepay` en todos los caminos) + P16 |
| H6 | 4.6 (consulta a Mercado Pago, `date_approved`, tiempos alineados, exclusión del job genérico) |
| H7 | 4.1 |
| H8 | 3.1 punto 4 y punto 5 |
| H9 | 3.2 |
| H10 | 3.3 |
| H11 | 2.3 + D15 |
| H12 | 4.8 (`applyPrepaidAmount`) |
| H13 | 5 (cobertura y `collect`/`flush`, ventana declarada) |
| H14 | 5 (sin claves foráneas) |
| H15 | 6 (una sentencia por archivo) + 8 (reversión con la configuración y sus condiciones) |
| H16 | Firestore en lugar de Storage |
| H17 | 3.3 (`mp_user_id` global), 2.3 (CREATED sin link), P17, P18 |

---

## 15. Resolución de la auditoría del v3

| Hallazgo | Resolución en el v4 |
|---|---|
| Imprecisión analítica | §2.2 cita corregida + prueba de que un ORPHAN no cambia `orders.payment_status` |
| Imprecisión P17 | §1: comprobado en `orders.service.js:521-526` |
| Archivo de triggers | §6: dos archivos, una sentencia cada uno |
| N1 | §2.2 «Devoluciones sobre HELD/ORPHAN» + §7 + prueba F0 |
| N2 | §2.2 «Reglas de Aplicar a la cuenta» + `payments.provider_amount` (§6, F0) + prueba F0 |
| N3 | §4.4 orden fijo de comprobaciones y precondiciones de `startPrepay` + pruebas F3 |
| N4 | §4.6 `endPrepay` punto 3 |
| N5 | §4.6 `endPrepay` punto 4 (vuelta a NULL) + §4.3 |
| N6 | §3.1 punto 4: `MP_OAUTH_STATE_SECRET` propio |
| N7 | §5 capa 5: `create()`, limitación declarada, export (D20), job inyectable y apagado en pruebas |
| N8 | §2.1: orden con caja y fidelización |
| N9 | §4.1: validación sobre el valor efectivo, en ambas direcciones |
| N10 | §4.6 UTC; §11 corrección hacia adelante y hueco del libro |

---

## 16. Resolución de la auditoría del v4

| Hallazgo | Resolución en el v5 |
|---|---|
| R1 | 2.2: `refundPayment` rechaza HELD/ORPHAN; única vía `resolveHeldPayment` con compare-and-set y sin devoluciones previas; base `provider_amount` |
| R2 | 2.3: los pagos de Mercado Pago terminan en EXPIRED, no en CANCELLED; tiempo límite → CREATED; red de seguridad aprobado sobre CANCELLED → ORPHAN |
| R3 | 4.6: verificación previa obligatoria antes de cancelar con un pago PENDING; solo el cierre forzado sin verificar, auditado (D21) |
| R4 | 4.3: cómo nace el intento según el medio, compare-and-set que acepta NULL, cambio de medio verificado; 4.8 paso 1 |
| R5 | 4.3: búsqueda del último `PREPAY_ORDER` por `order_id` + `payments.verified_unpaid_at` (migración `k`, F3) |
| R6 | 4.6: `reason` en lugar de `to`; libro con `PREPAY_*`, `VERIFIED_UNPAID`, `ORPHAN_ON_CANCELLED`, `FORCE_CLOSE_UNVERIFIED`; 4.8 paso 1; D19 antes que D20 |

---

## 17. Condiciones de la aprobación técnica (auditoría del v5: APROBADO CON CONDICIONES)

Estas condiciones forman parte del diseño y **prevalecen** sobre cualquier texto anterior que las contradiga.

- **C1 (V1) · máquina de estados [$]:** se **agrega** la transición `CREATED → EXPIRED` en `payment.stateMachine.js`. Es un cambio aditivo, declarado aquí y aplicado en F0, porque un pago CREATED cuya creación de preferencia tuvo resultado desconocido pudo haber generado un link en Mercado Pago. Con esto:
  - «la máquina de estados no cambia» (2.2) pasa a decir: **solo se agrega `CREATED → EXPIRED`**;
  - `expireStaleMpPayments` (`payments.service.js:541`) pasa a llevar los CREATED de Mercado Pago a **EXPIRED**, no a CANCELLED;
  - los cambios de estado nuevos pasan por `assertTransition`, aunque `setPaymentStatus` no lo valida hoy (`payments.repository.js:98-104`);
  - se lista en la sección 7 de F0.
- **C2 (V2) · «Aplicar a la cuenta» solo sobre pagos con estado de cobrado:** `resolveHeldPayment(..., 'credit')` exige `status IN ('APPROVED','SETTLED','PARTIALLY_REFUNDED')`. Un ORPHAN que sigue en CANCELLED (red de seguridad) **solo** admite «Devolver». Lleva su prueba.
- **C3 (V3) · devoluciones previas:** la comprobación de «ninguna devolución» usa `COUNT(*)` de `refunds` de **cualquier** estado para ese pago, no `sumRefunded` (que solo suma las APPROVED, `payments.repository.js:178`).
- **V4 · cambio de medio:** el paso 2 del cambio de medio (4.3) usa `prepay_payment_id <=> :viejo`, así que también funciona para un intento «Pagar en caja» (NULL) que se pasa a Mercado Pago.
- **V5 · limitación declarada:** entre vencer la preferencia y consultar, un pago recién aprobado puede todavía no aparecer en la búsqueda de Mercado Pago. Termina como ORPHAN (sin pérdida, con resolución manual). Prueba: aprobado que aparece después de la consulta → ORPHAN visible.
- **V6 · alcance:**
  - F0 incluye en la sección 7 el cambio del retorno temprano de `applyMpPaymentUpdate` (`:378-379`), por la red de seguridad del aprobado sobre CANCELLED;
  - ~~F0-R define cómo se ejecuta la devolución PENDING de un pago RESOLVED_REFUND~~ **Reemplazado en v6 (§18.0):** con las devoluciones por Mercado Pago apagadas, «Devolver» registra una devolución **manual** (`REFUND_MANUAL`), sin llamar a Mercado Pago y sin tocar `paid_amount` ni el pedido.
- **Antes de programar cada parte:** se verifican y documentan los [NV] de la API de Mercado Pago: `binary_mode` y exclusiones (D16), `X-Idempotency-Key`, el efecto del PUT de la preferencia, PKCE y la firma de las notificaciones de preferencia.
- **Evidencia por fase:**
  - el commit exacto;
  - la suite completa (las 629 originales más las nuevas, con nombre);
  - `git diff --stat <base>..HEAD -- backend/test`, que muestre solo archivos agregados;
  - la prueba de reproducción de cada hallazgo, fallando antes y pasando después.
- **Migraciones:** se prueban sobre una copia restaurada, con verificación por `information_schema`, antes de producción.

**Limitaciones pendientes aceptadas:**
- cierre forzado sin verificar (D21);
- stock reservado mientras Mercado Pago no responde;
- triggers según lo que permita Clever;
- ancla en Firestore (misma credencial, ventana de 6 horas más el tiempo que Render está dormido, cuotas sin verificar);
- 3 conexiones [Hip];
- base de 10 MB (D9);
- reversión de F2 y F3 solo con la configuración;
- P18.

**La aprobación técnica no autoriza implementar, migrar, publicar ni tocar producción.** Cada fase necesita el «sí» expreso del dueño, la autorización de lo marcado [$] y su propia auditoría.


---

## 18. Resolución de la auditoría final del v5 (RECHAZADO acotado) — prevalece sobre todo texto anterior

**Base:** `b37837a`. Cada subsección dice: estado del punto, evidencia, contradicción del v5 que corrige, corrección y pruebas. **[H]** comprobado en el código o la documentación oficial, con la URL; **[Hip]** hipótesis; **[NV]** se verifica en el sandbox de Mercado Pago antes de programar esa parte.

**Documentación oficial de Mercado Pago leída el 2026-12-21:**
- OAuth: https://www.mercadopago.com.ar/developers/es/docs/security/oauth/creation
- Renovación: https://www.mercadopago.com.ar/developers/es/docs/security/oauth/renewal
- Token: https://www.mercadopago.com.ar/developers/es/reference/oauth/_oauth_token/post
- Webhooks: https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks
- Búsqueda de pagos: https://www.mercadopago.com.ar/developers/es/reference/payments/_payments_search/get

### 18.0 R-0 · Devoluciones por Mercado Pago deshabilitadas (decisión del dueño)
**Estado: resuelto en el diseño.** Evidencia de que hoy están activas: §0, la fila «Devoluciones por Mercado Pago» [H].

**Fase nueva F0-pre**, la primera, chica y separada:
1. **Interruptor `MP_REFUNDS_ENABLED`**, variable de servidor. Si falta, vale `false`.
2. En `refundPayment`, **antes de abrir la transacción**: si el pago es `provider='MERCADOPAGO'` y el interruptor está apagado, responde `409 MP_REFUNDS_DISABLED`. No llama a Mercado Pago y no toca pago, saldo, pedido ni caja.
3. **La devolución en efectivo no cambia.** Es contrato vigente.
4. **Pantalla:**
   - en Cobros (`payments-page.ts:173,453`), el botón «Devolver» de un pago de Mercado Pago se cambia por **«Registrar devolución hecha por fuera»**;
   - pide número de operación de Mercado Pago (opcional), motivo y confirmación;
   - queda en `audit_log` con quién y cuándo. Desde F1 queda también en el libro, como `REFUND_MANUAL`;
   - **no** llama a Mercado Pago y **no** modifica `paid_amount`, `refunded_amount` ni el pedido. Es un registro, no un movimiento de saldo.
5. Los excedentes (`payments.service.js:60-73,84-89,393-398,405-408`) y el cierre forzado que hoy dejan una devolución PENDING de Mercado Pago **siguen creando el registro PENDING igual que hoy**: no se cambia el contrato. Con el interruptor apagado, nadie la ejecuta contra Mercado Pago. Aparece en Conciliación como **«Devolución pendiente: hacerla por fuera y registrarla»**, y al registrarla se marca resuelta a mano.
6. **F0-R queda diferida, fuera de alcance.** Ninguna fase del plan llama a la API de devoluciones de Mercado Pago.
7. «Devolver» en `resolveHeldPayment` (§2.2, D10, D19) pasa a ser **«Devolver por fuera»**: `credit_state='RESOLVED_REFUND'` más el registro manual. No crea una devolución automática.
8. Sacarle `payments:refund` al rol cajero **es una migración de datos sobre roles compartidos**: va aparte, con su autorización (D4). Con el interruptor apagado, el cajero solo puede devolver efectivo, igual que hoy.

**Pruebas:**
- devolución de Mercado Pago con el interruptor apagado: 409, `fetch` sin llamar, y saldo, pedido, caja y `refunds` sin cambios;
- devolución en efectivo: igual que hoy (prueba espejo de la existente, sin modificarla);
- registro manual: `audit_log` escrito y `paid_amount` sin cambiar;
- HELD con «Devolver por fuera»: RESOLVED_REFUND, sin llamada a Mercado Pago;
- con el interruptor encendido, el comportamiento actual intacto. Lo cubren las pruebas existentes de devolución, que no se modifican.

### 18.1 Punto 1 · Pago HELD de un PREPAY_ORDER
**Estado: resuelto en el diseño.** Agrega un estado de prepago y una tabla de resolución.

- **Estado nuevo `orders.prepay_status = 'REVIEW'`** (la migración `j` de F3 la define como `VARCHAR(12) NULL`, sin ENUM). Valores: NULL | AWAITING | PAID | **REVIEW**.
- **Cuándo entra a REVIEW** (siempre con mesa → pedido → pago bloqueados y compare-and-set `prepay_status='AWAITING' AND prepay_payment_id <=> :pid`):
  - aprobado con **monto, moneda o cobrador distinto** (P2 → `credit_state='HELD'`);
  - aprobado con **snapshot distinto** (§4.5): **ya no pasa por PAID**. El compare-and-set va de AWAITING directo a REVIEW. Se elimina el caso «PAID sin enviar».
- **Qué pasa con cada cosa:**

| | En REVIEW |
|---|---|
| Pedido | `status` sin cambio (DRAFT retenido), **no va a la cocina**. `submitOrder` responde `ORDER_IN_REVIEW` a cualquiera, incluido el mozo (§4.4 suma el caso) |
| Stock | Reservas ACTIVE con `expires_at=NULL`. El job de prepago no las toca porque solo mira AWAITING. **Retenido hasta la resolución** (D23), con aviso en Conciliación «Pedido pagado en revisión: retiene stock» |
| Saldo | **No se acredita nada:** ni `applyPrepaidAmount`, ni `recomputeSessionTotal`, ni `payment_status='PAID'`. `paid_amount` y `total_amount` de la mesa no cambian, así que no hay excedente espurio |
| Volver a pagar | **Bloqueado** (`startPrepay` → `ORDER_IN_REVIEW`) |

- **Resolución, una sola vez** (`resolveHeldPayment` con compare-and-set sobre `credit_state='HELD'` y sobre `prepay_status='REVIEW'`, en la misma transacción):
  - **«Mandar igual»** (encargado; solo si `status='APPROVED'` y el monto cobrado es ≥ el snapshot): `credit_state='RESOLVED_CREDIT'`. Después, en este orden: `applyPrepaidAmount`, `prepay_status='PAID'` y `releasePrepaid`, que consume las reservas una sola vez y manda a la cocina;
  - **«Devolver por fuera»** (§18.0): `credit_state='RESOLVED_REFUND'` y `endPrepay(CANCELLED)`, que libera las reservas una sola vez con P13. El pedido vuelve a NULL como borrador editable y **se puede volver a pagar**, porque el intento anterior está resuelto. `startPrepay` acepta como anterior un pago con `verified_unpaid_at` **o** con `credit_state='RESOLVED_REFUND'`;
  - **«Aplicar a la cuenta»** sobre un PREPAY_ORDER: **no se ofrece**, porque el pedido no está en `total_amount`. Corrige el cruce que señaló el auditor con §2.2 N2.
- **Idempotencia:** resolver dos veces, o resolver mientras vence el job, da `affectedRows=0` en el segundo y no hace nada.

**Pruebas** (para cada uno de los tres casos: HELD por monto, por cobrador y por snapshot en un prepago):
- `prepay_status='REVIEW'`, reservas ACTIVE, `paid_amount` y `total_amount` sin cambiar, ni comanda ni ticket de cocina;
- el mozo intenta enviar: `ORDER_IN_REVIEW`, sin doble reserva;
- «Mandar igual»: se acredita una vez, se consumen las reservas una vez y aparece un ticket;
- «Devolver por fuera»: se liberan las reservas una vez y el reintento queda permitido;
- dos resoluciones a la vez con dos conexiones: una sola gana;
- el job de vencimiento sobre REVIEW: no hace nada.

### 18.2 Punto 2 · OAuth
**Estado: resuelto en el diseño, con la documentación oficial verificada.**

- **PKCE obligatorio con S256 [H doc]:** Mercado Pago lo admite y se puede **exigir en la aplicación**: «habilita el uso del flujo de código de autorización con PKCE», y entonces «comenzará a requerir como obligatorios los campos `code_challenge` y `code_method`».
  - Nosotros: `code_verifier` aleatorio de 64 caracteres; `code_challenge = BASE64URL(SHA256(verifier))`; método **S256 siempre, nunca `plain`**.
  - El verifier se guarda **cifrado** (`secretBox`) en `mp_oauth_states.code_verifier_enc`, ligado al nonce de un solo uso. Va en la migración de F2, una sola sentencia.
  - Se envía en `POST /oauth/token` como `code_verifier`.
  - [NV]: la doc usa `code_method` en un lugar y `code_challenge_method` en la URL. Se confirma el nombre real en el sandbox antes de programar.
  - F2 **no habilita** OAuth si la aplicación no tiene PKCE exigido. Es un paso del checklist de F2: el superadmin lo confirma en el panel de Mercado Pago.
- **Rotación [H doc]:** «cada vez que renueves el `access_token`, también se renovará el `refresh_token`» y «El refresh_token puede ser usado una vez… Después de que un refresh_token es usado, se vuelve inválido». El access token dura 180 días.
- **Una sola renovación a la vez:**
  1. compare-and-set de reclamo, **sin bloquear la fila durante la llamada de red**: `UPDATE mp_accounts SET refresh_claimed_at=NOW(), refresh_claim_id=:uuid WHERE id=? AND token_version=? AND (refresh_claimed_at IS NULL OR refresh_claimed_at < NOW() - INTERVAL 5 MINUTE)`. Si `affectedRows=0`, otro proceso ya está renovando y este sale;
  2. llamada a Mercado Pago, fuera de la transacción, con tiempo límite de 10 s;
  3. **guardado atómico del par:** `UPDATE mp_accounts SET access_enc=?, refresh_enc=?, expires_at=?, token_version=token_version+1, refresh_claimed_at=NULL, refresh_claim_id=NULL, last_refresh_ok_at=NOW() WHERE id=? AND refresh_claim_id=:uuid`.
- **Qué pasa ante una falla:**
  - **red, tiempo límite o 5xx:** no cambia el estado. Se libera el reclamo y se reintenta en la próxima vuelta (corrige la contradicción con §2.3);
  - **`invalid_grant` [H doc: «han expirado, han sido revocados»]:** `NEEDS_RECONNECT` y aviso al dueño. **El cobro sigue** mientras `expires_at` del access token esté en el futuro. Recién cuando vence, Mercado Pago queda deshabilitado para esa cuenta;
  - **caída entre la respuesta de Mercado Pago y el UPDATE:** el refresh viejo ya no sirve, pero el access token guardado sigue valiendo (la renovación empieza con 30 días por delante). La próxima renovación recibe `invalid_grant` → `NEEDS_RECONNECT` con aviso «Reconectá Mercado Pago», y el cobro sigue hasta que vence el access token. **Sin pérdida de plata; lo peor que pasa es pedirle al dueño que reconecte.**
- **`MP_CREDENTIALS_KEY` con rotación:**
  - cada valor cifrado lleva un prefijo de versión de clave (`k1:`);
  - se admiten `MP_CREDENTIALS_KEY` (actual) y `MP_CREDENTIALS_KEY_PREV` (solo para leer);
  - un comando de mantenimiento vuelve a cifrar todo con la actual. Se documenta en DEPLOY.md.
- **Secreto de webhooks [H doc, resumen]:** «clave secreta exclusiva para la aplicación». Es uno por aplicación, no por vendedor, así que se mantiene §3.1 punto 2: la integridad no depende de la firma.

**Pruebas:**
- callback sin `code_verifier`, o con el nonce usado o vencido: rechazado;
- el código nunca genera `plain` (prueba unitaria del generador);
- dos renovaciones a la vez: una sola llamada a Mercado Pago (`fetch` contado);
- caída simulada entre la respuesta y el UPDATE: la cuenta sigue ACTIVE, `access_enc` sin cambiar, y la próxima renovación da `invalid_grant` → NEEDS_RECONNECT con el cobro activo;
- 5xx o tiempo límite: estado sin cambios;
- `invalid_grant` con el access token vigente: NEEDS_RECONNECT y el cobro sigue;
- access token vencido: `MP_ACCOUNT_REQUIRED`;
- datos cifrados con la clave anterior: se leen con `_PREV`.

### 18.3 Punto 3 · Anular preferencias, pagos tardíos y aprobado después de un rechazo
**Estado: resuelto en el diseño.** P19, P20 y P26 entran en F0.

- **P19, un aprobado posterior a un REJECTED o un CANCELLED** (`payments.service.js:378-379`):
  - el retorno temprano se reemplaza por esta regla: si `real.status='approved'` y el pago local está en `REJECTED`, `CANCELLED` o `EXPIRED`, **nunca se descarta**;
  - si el intento sigue vigente (EXPIRED → APPROVED ya está permitido), se aplica como hoy;
  - en REJECTED o CANCELLED (estados sin salida), el `status` no cambia y se pone `credit_state='ORPHAN'`, con `provider_amount` y movimiento `ORPHAN_ON_TERMINAL`, visible en Conciliación. **La máquina de estados no cambia**, salvo C1;
  - **el webhook busca por el id del pago de Mercado Pago**, no por el estado: cada pago de Mercado Pago (id distinto) se registra una vez en `payment_transactions`. Hoy la columna `provider_txn_id` **no tiene índice único** [H: `0007_payments.sql:62-73`]: F0 agrega `UNIQUE (tenant_id, provider_txn_id, type)` en una migración de una sola sentencia. **Antes de correrla**, una consulta de control busca duplicados en producción; si hay, se informa y no se corre sin autorización.
- **P20, verificación con todos los resultados:**
  - `findPaymentsByExternalReference` (función nueva; la vieja se mantiene para sus consumidores) devuelve **todos** los resultados, con paginación hasta 3 páginas;
  - **«verificado sin cobro»** = la respuesta fue 200 **y** ningún resultado está en `approved`, `authorized`, `in_process` o `pending`;
  - si hay un aprobado, se aplica ese, aunque haya rechazos más nuevos.
- **Espera antes de un cobro nuevo (D22):** `startPrepay` y el reintento de cobro (2.3) exigen `verified_unpaid_at < NOW() - INTERVAL 5 MINUTE`. Mientras tanto el comensal ve «Estamos confirmando tu pago anterior… probá en unos minutos». Si después aparece un aprobado, es ORPHAN visible, y como el stock sigue reservado, no hay doble venta. **Limitación declarada (V5):** con devoluciones apagadas, un ORPHAN real se devuelve por fuera.
- **P26, preferencias viejas:** antes de activar el prepago (D24), un comando de mantenimiento recorre los pagos de Mercado Pago CREATED/PENDING anteriores a F0. Para cada uno hace `PUT /checkout/preferences/{id}` con `expiration_date_to` = ahora y después verifica con la regla de P20. [NV: efecto del PUT sobre un pago en curso.] Es idempotente: se puede correr de nuevo.
- **La preferencia nueva vence con el pago** (punto 7): `expiration_date_to = created_at + payments.mp_pending_expire_minutes`.

**Pruebas:**
- rejected y después approved, con otro id de Mercado Pago, sobre el mismo `external_reference`: registrado (ORPHAN o aplicado), nunca descartado, y el webhook repetido no lo duplica;
- búsqueda con [rejected (más nuevo), approved]: no cuenta como verificado sin cobro y se aplica el aprobado;
- reintento dentro de los 5 minutos: bloqueado con mensaje;
- aprobado que aparece después de la verificación: ORPHAN visible;
- comando de preferencias viejas corrido dos veces: el mismo resultado.

### 18.4 Punto 4 · Orden global de bloqueos
**Estado: resuelto en el diseño. El ciclo de P22 no está reproducido [Hip]: en F0 primero se escribe la prueba que lo provoque.**

**Orden completo:** `tables` (ids ascendentes) → `table_sessions` → `orders` (id ascendente) → `kitchen_tickets` → `payments` → `cash_sessions` → `loyalty_accounts` → `stock` y `products` (id ascendente) → `mp_accounts` → `payment_ledger_heads`.

**Regla para entrar por la mitad:** una función que conoce primero un recurso de más abajo (el webhook conoce el pago; Cocina, el ticket):
1. lo lee **sin bloquear**;
2. bloquea en el orden global desde arriba;
3. vuelve a leer y valida el estado antes de escribir.

**Anexo A · función → secuencia de bloqueos** (verificable con grep en F0; columna «hoy» con las citas de la auditoría):

| Función | Hoy | Con el plan |
|---|---|---|
| `startSession`, `moveSession`, `joinTable`, `addGuestParticipant`, `setSessionPeople` | tables → sesión [H] | igual |
| `closeSession`, `autoFinishSession` | sesión → UPDATE tables [H, P22] | lectura sin bloqueo → tables → sesión → revalidar |
| `forceCloseSession` | sin bloqueo de la mesa [H, P16] | tables → sesión → pedidos → pagos |
| `submitOrder` / `releaseHeldOrders` | sesión → pedido → stock [H] | sesión → pedido → stock por id (P23) |
| `cancelOrder` | sesión → pedido → DELETE kitchen_tickets [H] | igual (ya respeta el orden) |
| Cocina (`advanceTicket`) | ticket → pedido → stock [H, KNOWN_ISSUES 5.13] | lectura del ticket sin bloqueo → sesión → pedido → ticket → stock |
| `chargeSession`, `chargeOrder`, `splitEqual` | sesión → pedido → pago → caja → fidelización [H] | igual + cabecera del libro al final |
| webhook, `checkPendingMpPayment`, `expireStaleMpPayments`, `refundPayment` | pago primero [H, P15] | lectura sin bloqueo → sesión → pedido → pago |
| `startPrepay`, `endPrepay`, `releasePrepaid`, `resolveHeldPayment` (nuevas) | — | sesión → pedido → ticket (si hay) → pago → stock por id → libro. **`endPrepay` no hace UPDATE tables**: si la mesa tiene que liberarse, lo hace `autoFinishSession` después, en su propia transacción |
| `cash` (ingreso o retiro) | caja [H] | caja → libro |
| Renovación OAuth | — | `mp_accounts` sola (compare-and-set, sin otras tablas) |
| Webhook: deduplicación en `mp_webhook_events` | inserción única, sin bloqueo de lectura [H] | antes de cualquier bloqueo, en su propia transacción corta |

**Pruebas** (dos conexiones con barrera; criterio: sin error 1213, o con un reintento exitoso y el estado final correcto):
- `moveSession` contra `closeSession`, y contra `forceCloseSession`, sobre la misma mesa;
- Cocina avanzando contra `endPrepay` del mismo pedido;
- dos `startPrepay` con productos cruzados [A,B] y [B,A];
- webhook contra `chargeSession` de la misma mesa.

### 18.5 Punto 5 · Cuenta de cada pago y pagos pendientes anteriores (transición F2)
**Estado: resuelto en el diseño.** La búsqueda entre cobradores queda [NV]: la documentación no dice si un token ve pagos de otro cobrador, así que se asume lo peor.

- **Regla:** toda operación posterior a la creación (verificar, vencer, webhook, anular la preferencia, el comando de P26) usa la cuenta de **`payment.mp_account_id`**. Si es NULL, usa **siempre el token global**, sin importar `mp_legacy_global` ni `MP_STRICT_ACCOUNTS`. §3.2 aplica **solo a crear** cobros.
- **«Desconocido» en vez de «vacío»:** si esa cuenta no tiene token usable (sin configurar, NEEDS_RECONNECT con el access token vencido, o borrada), el resultado es **desconocido**: no vence, no escribe `verified_unpaid_at` y no libera stock. **Esto corrige P21 en F0:** `MP_NOT_CONFIGURED` deja de vencer sin consultar y el pago sigue pendiente, con aviso en Conciliación «No se puede verificar: falta la cuenta».
- **Lista vacía con un token posiblemente equivocado:** solo cuenta como «sin cobro» si el token usado es el de `payment.mp_account_id` (o el global para NULL) y la cuenta está ACTIVE.
- **Antes de pasar `MP_STRICT_ACCOUNTS=true`:** una consulta de control debe dar **cero** pagos de Mercado Pago CREATED/PENDING con `mp_account_id` NULL en empresas no legacy. Si hay alguno, se resuelve primero con el comando de P26. Es un paso del checklist de F2.
- **Webhook global** (`/webhooks/mercadopago`): solo acepta pagos con `mp_account_id` NULL. Un aviso global de un pago de cuenta propia se ignora y se registra.

**Pruebas:**
- pendiente de antes de la migración, en una empresa no legacy con STRICT=true: se verifica con el token global;
- cuenta propia en NEEDS_RECONNECT con el token vencido: el pendiente no vence y queda el aviso;
- sin token global (`MP_NOT_CONFIGURED`): no vence (corrige P21);
- token de otra cuenta con lista vacía: no cuenta como sin cobro;
- aviso global de un pago con `mp_account_id`: se ignora.

### 18.6 Punto 6 · Libro: integridad con reintentos y caídas
**Estado: resuelto en el diseño.**

- **El buffer vive en `withTransaction`** (`withTransaction.js:13-30`):
  - se crea vacío al pedir la conexión y viaja como `conn.ledgerBuffer`;
  - `ledger.flush(conn)` corre **dentro** del callback, justo antes del COMMIT, como última escritura;
  - en ROLLBACK se descarta, y en `finally` se borra **siempre** antes de `conn.release()`;
  - `retryOnDeadlock` llama de nuevo a `withTransaction`, que crea un buffer nuevo: nunca se arrastran movimientos de un intento fallido.
- **Escrituras fuera de la transacción principal:**
  - entre `createCheckout` (red) y la transacción corta de `CHECKOUT_PENDING` puede haber una caída. Queda un pago CREATED sin link guardado y sin movimiento intermedio;
  - **recuperación declarada:** el camino «Pago CREATED sin link» (§2.3) consulta por `external_reference` y escribe en su propia transacción el movimiento que corresponda: `CHECKOUT_RECOVERED_PENDING`, `APPROVED` o `EXPIRED`. Así toda la historia queda en el libro, con la marca de recuperación.
- **Movimientos que faltaban:**
  - `cash.service` (ingreso o retiro): `CASH_IN` y `CASH_OUT`, en la misma transacción;
  - registro de devolución manual (§18.0): `REFUND_MANUAL`;
  - preferencia vencida a mano (P26): `PREFERENCE_EXPIRED`.
- **Hash canónico:**
  - `sha256` sobre un JSON con **claves en orden fijo** (lista explícita en el código, no `Object.keys`);
  - montos como texto con **2 decimales exactos** (`toCents` → string), así `10.5` y `10.50` dan lo mismo;
  - fechas en ISO UTC con milisegundos;
  - NULL como `null`;
  - incluye `prev_hash`, `tenant_id` y `seq`.
- **Cada fase repite la prueba de cobertura** «cada camino que escribe dinero tiene su fila en el libro». F1 la escribe con los caminos de hoy; F2 y F3 agregan los suyos a la misma prueba, sin modificar los casos anteriores.

**Pruebas:**
- deadlock forzado en un camino con 2 movimientos, con reintento: exactamente 2 filas y `seq` continuo;
- ROLLBACK por error de negocio: 0 filas y la cabecera sin cambiar;
- caída simulada después de `createCheckout`: el CREATED se recupera con su movimiento;
- `verifyChain` con `10.5` y `10.50`: el mismo hash;
- prueba de cobertura por fase.

### 18.7 Punto 7 · Compatibilidad con todo apagado (lista completa)
**Estado: resuelto en el diseño.** Con F0 publicado y F2/F3 apagados, **esto es lo único que cambia**. Cada punto se aprueba por separado y lleva su prueba espejo, sin modificar las pruebas existentes:

| Cambio | Qué nota el local |
|---|---|
| F0-pre: devoluciones de Mercado Pago apagadas | «Devolver» en Mercado Pago pasa a «Registrar devolución hecha por fuera» |
| P2: monto, moneda o cobrador distinto → HELD | ese pago no se acredita solo; aparece en Conciliación |
| C1: un CREATED vencido termina en EXPIRED, no en CANCELLED | en Cobros dice «Vencido» en lugar de «Cancelado» |
| P4: tiempo límite → CREATED (desconocido), no CANCELLED | el pago queda «verificando» hasta que el job lo resuelva |
| P5: el link vence a los `mp_pending_expire_minutes` (30 por defecto) | el link viejo deja de servir; el comensal toca «Pagar» y obtiene uno nuevo |
| `binary_mode` y exclusiones (D16) | sin Rapipago ni Pago Fácil en el link |
| `refundPayment` rechaza HELD | solo se resuelve desde Conciliación |
| 2.3: un cobro a la vez (D15) | «Hay un pago de Mercado Pago en curso» |
| P12: «Liberar mesa» con un pago en curso (D12) | pide verificar primero |
| P14, P13, P25: reservas | ninguno visible |
| P15, P16, P22, P23: orden de bloqueos | ninguno visible |
| P19, P20: aprobado después de un rechazo | el pago que antes se perdía aparece |
| P21: sin token no vence | los pendientes esperan en lugar de vencer |
| P24: saldo del comensal | ninguno visible (la pantalla ya usaba solo lo propio) |

- **El caso del dueño, un link vencido reutilizado:** si «mismo link» (2.3) encuentra un pago PENDING con la preferencia vencida, **no devuelve ese link**. Hace en el momento la secuencia «Anular cobro» (vencer y verificar con P20):
  - sin cobro: EXPIRED y un cobro nuevo en el mismo pedido o la misma persona;
  - aprobado: se aplica;
  - desconocido: «No pudimos verificar el pago anterior, probá en un minuto».

  El comensal nunca queda trabado esperando al job.

**Pruebas:**
- espejos de `payments-flow` con F0 y todo apagado (archivo nuevo);
- INDIVIDUAL con un link vencido y un PENDING local: el comensal obtiene un link nuevo válido al instante;
- las mismas condiciones, con un aprobado real: se aplica y no se crea un cobro nuevo.

### 18.8 Punto 8 · Privacidad en la mesa (D7 decidido por el dueño)
**Estado: resuelto en el diseño.** §0 está corregido.

**Decisión del dueño (2026-12-21):** los nombres de quienes están en la mesa **se siguen viendo**, porque ayudan a detectar a alguien que se metió en la mesa. Esa función se puede **desactivar** en Configuración.

**Qué ve cada uno, campo por campo:**

| Dato | Comensal (interruptor encendido, de fábrica) | Comensal (interruptor apagado) | Personal |
|---|---|---|---|
| Nombres de la mesa (`tableStatus.participants`, bienvenida «Están: …») | Sí, como hoy | Solo «Hay N personas más» | Sí |
| Resumen de los demás (`othersSummary`: cantidad de pedidos y total, sin nombre) | Sí, como hoy | Sí | Sí |
| Saldo propio (`balance.byParticipant`, fila propia) | Sí | Sí | — |
| **Saldo, pagado y adeudado de cada otra persona** | **No (cambia en F0: P24)** | No | Sí (Caja, sin cambios) |
| Total de la mesa y lo que falta pagar | Sí | Sí | Sí |
| Si otro prepagó su pedido (F3) | No | No | Sí |
| Eventos en vivo al comensal | Solo los de su mesa y sin montos de otros (se revisa cada evento en F0 con la misma prueba) | Igual, sin nombres | Sin cambios |

- **P24 (F0):** `GET /api/session/payments/balance` para el comensal devuelve `byParticipant` **solo con su propia fila**, con la misma forma, más `total`, `paid` y `remaining` de la mesa. La pantalla ya usaba solo la fila propia (`order-panel.ts:381-384`) y el modo GROUP usa `remaining` de la mesa [H], así que no cambia nada visible. **La ruta del personal** (`/api/payments/sessions/:id/balance`, `payments-page.ts:400`) **no cambia**.
- **Interruptor `tables.guest_see_names`** (D25): por empresa, con la sucursal pisando, igual que las demás. **De fábrica: sí.** Con el interruptor apagado, `tableStatus` devuelve los demás como `{ id, name: null }` y la pantalla dice «Hay N personas más». La confirmación del mozo (niveles por QR) sigue mostrando los nombres **al mozo** siempre.

**Pruebas:**
- con el token del comensal A, la respuesta de `balance` no contiene el nombre, el `public_id` ni los montos de B, y contiene la fila de A y los totales de la mesa;
- espejo con el personal: la respuesta sin cambios;
- con el interruptor apagado, `tableStatus` sin nombres de otros; encendido, igual que hoy;
- el aviso del mozo con los nombres, con el interruptor apagado: sigue con nombres.

### 18.9 Menores
- **P25:** `setReservationStatus` agrega `AND tenant_id = ?` junto con P13 (F0).
- **Migraciones nuevas del v6, una sentencia por archivo:**
  - F0: `UNIQUE (tenant_id, provider_txn_id, type)` en `payment_transactions`, con la consulta previa de duplicados;
  - F2: `mp_oauth_states.code_verifier_enc`; `mp_accounts.token_version`, `refresh_claimed_at`, `refresh_claim_id`, `last_refresh_ok_at`;
  - F3: `orders.prepay_status` se define `VARCHAR(12) NULL` en la migración `j` (antes decía `...`), así que REVIEW no necesita otra migración.

  Las migraciones de F0-R (`b_refunds_idempotency.sql`) **se retiran del plan**.
- **Estimación ajustada [Hip]:** F0-pre 0,5 · F0 6–7 · F1 3–4 · F2 6–7 · F3 8–9 · F4 2 ≈ **26–30 jornadas**. Se sacan la jornada de F0-R y se suman las correcciones de §18.

### 18.10 Contradicciones del v5 que quedan anuladas
- D4 y V6 (devolución automática de RESOLVED_REFUND) → §18.0.
- §2.2: «base devolvible» y «devolución PENDING» de «Devolver» → solo registro manual mientras `MP_REFUNDS_ENABLED=false`.
- §3.1 punto 3 («si falla, NEEDS_RECONNECT y deshabilitado») → §18.2.
- §3.1 punto 4 («PKCE si lo admite») → §18.2.
- §4.5 («PAID sin enviar» por snapshot distinto) → §18.1 (REVIEW).
- §2.1 (orden incompleto) → §18.4.
- §12 (compatibilidad incompleta) → §18.7.
- §0 («totales sin nombre») → corregido y §18.8.
- D13 (F0-R en el orden) → F0-pre y F0-R diferida.
