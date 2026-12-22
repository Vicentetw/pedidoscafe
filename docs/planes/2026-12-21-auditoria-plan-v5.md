> Informe del auditor independiente sobre el plan v5 (commit `b37837a`). Resolución: **RECHAZADO, alcance acotado**. Copia textual; no editar.

## Auditoría independiente del Plan v5 (Mercado Pago por empresa y pago anticipado)

**Commit auditado:** `b37837a` (rama `feat/ola1-ux`). `git diff main...HEAD` solo trae `docs/manual/*` y documentación (7 archivos, ningún archivo de `backend/src`); `git diff` solo `docs/KNOWN_ISSUES.md`. No hay código nuevo que auditar, así que la auditoría es del diseño contra el código de `b37837a`.
**Documento:** `C:\Users\EURO\AppData\Local\Temp\claude\s\845291989329\scratchpad\plan-v5-mp-por-empresa-y-pago-anticipado.md`
**Fuentes:** solo lectura. No tenía herramienta web, así que **ninguna afirmación sobre la documentación de Mercado Pago quedó verificada [NV]**. Todo lo marcado HECHO lo comprobé en el código.

---

## Restricción nueva: devoluciones por Mercado Pago deshabilitadas

**R-0 · Hoy las devoluciones por Mercado Pago están activas y el plan no las apaga · ALTA · HECHO**
- La ruta existe: `backend/src/modules/payments/payments.routes.js:33` (`POST /:id/refund`, permiso `payments:refund`).
- El rol cajero del sistema tiene el permiso: `backend/migrations/0002_seed_system_roles.sql:161`. También lo tienen owner (:50), admin_general (:79), admin_sucursal (:108) y encargado (:137).
- La pantalla muestra el botón: `frontend/src/app/features/admin/payments-page.ts:173` («Devolver» en APPROVED/SETTLED) y `:453`.
- La llamada real a Mercado Pago se hace dentro de la transacción: `payments.service.js:574-575`, `mercadopago.provider.js:112-124`.
- No existe ningún interruptor (grep de `MP_REFUND`/`refunds_enabled`: nada).
- **Contradicciones del v5 con la restricción:**
  - D4 recomienda F0-R, que diseña la devolución automática con idempotencia.
  - V6 exige que F0-R ejecute la devolución PENDING de los RESOLVED_REFUND.
  - §2.2 cambia la base devolvible de `refundPayment` como si se fuera a seguir usando.
  - «Devolver» (`resolveHeldPayment 'refund'`) deja una devolución PENDING sin ningún paso para cerrarla. Lo mismo pasa con los excedentes (`payments.service.js:84-89,393-398,405-408`) y con el cierre forzado.
- **Corrección mínima:**
  - Un paso F0-pre: interruptor de servidor `MP_REFUNDS_ENABLED`, por defecto false. `refundPayment` con `provider='MERCADOPAGO'` responde 409 `MP_REFUNDS_DISABLED` antes de abrir la transacción, y el botón se oculta.
  - F0-R pasa a «diferida, fuera de alcance».
  - «Devolver» queda como «marcar devuelto manualmente fuera del sistema»: quién, cuándo, número de operación de Mercado Pago, en el libro como `REFUND_MANUAL`. Sin llamada a Mercado Pago y sin tocar `paid_amount`.
  - Quitar `payments:refund` al cajero es una migración de datos: queda para D4, con autorización.
- **Pruebas:**
  - una devolución de Mercado Pago con el interruptor apagado da 409, `fetch` no se llama y saldo, pedido y caja no cambian;
  - la devolución en efectivo sigue igual (prueba espejo);
  - un RESOLVED_REFUND se cierra como manual sin llamar a Mercado Pago.

---

## Los 8 puntos

### 1. Pago HELD asociado a PREPAY_ORDER: **SIN RESOLVER** · ALTA · HECHO (falta en el diseño)
- El v5 define HELD en general (§2.2) y HELD por snapshot distinto (§4.5), pero **no dice qué pasa con el pedido prepagado** en ninguno de los dos casos:
  - **Pedido:** en §4.5, `releasePrepaid` corre después del compare-and-set AWAITING→PAID (§4.6). Si el SHA no coincide, el pedido queda `prepay_status='PAID'` sin enviarse. No se dice si `applyPrepaidAmount`, `recomputeSessionTotal` y `payment_status='PAID'` (pasos de §4.8) se hacen o se cortan. Para un HELD por monto, moneda o cobrador (P2) no se sabe si el pedido sigue AWAITING o vuelve a NULL.
  - **Stock:** las reservas son `expires_at=NULL` y el job genérico no las toca (comprobado en `inventory.repository.js:218-226`). El job de prepago solo mira AWAITING. Un pedido en PAID+HELD o con HELD por monto deja el **stock retenido sin plazo**. Además el pedido «con prepago PAID» no figura en ningún caso de §4.4 (envío del mozo), así que podría volver a reservarse.
  - **Saldo:** «Aplicar a la cuenta» (§2.2 N2) acredita en la mesa con `applyApprovedAmount`. Pero un pedido prepagado que no se envió **no está en `total_amount`** (§4.8: el total sube recién al enviar). El resultado es un excedente y una devolución PENDING espuria (`payments.service.js:60-73`), justo lo que §4.8 quiso evitar con `applyPrepaidAmount`.
  - **Volver a pagar:** `startPrepay` exige `verified_unpaid_at` en el último PREPAY_ORDER (§4.3 R5). Un HELD está cobrado, así que **ese pedido no se puede volver a pagar nunca**, tampoco después de RESOLVED_REFUND. «Mandar igual» (D19) solo existe para el HELD por snapshot.
- **Corrección mínima:** una tabla de resolución de PREPAY_ORDER con HELD, con su estado de pedido, stock, saldo y posibilidad de reintento:
  - `prepay_status='REVIEW'` o equivalente;
  - stock retenido con aviso en Conciliación;
  - acreditación por `applyPrepaidAmount` solo junto con «Mandar igual»;
  - «Devolver» (manual) hace `endPrepay(CANCELLED)` y habilita el reintento solo con el reembolso manual registrado.
- **Pruebas:** HELD por monto, por cobrador y por SHA en un prepago. Para cada uno se verifica `prepay_status`, que las reservas sigan ACTIVE y se liberen una sola vez al resolver, que `paid_amount` y el excedente no cambien, el reintento bloqueado o permitido según la resolución, y que no haya doble reserva si el mozo intenta enviarlo.

### 2. OAuth: **SIN RESOLVER** · MEDIA-ALTA · HECHO (falta en el diseño)
- **PKCE:** §3.1.4 dice «PKCE si Mercado Pago lo admite [NV]». Es condicional, no obligatorio, y no exige S256. El `code_verifier` no tiene dónde guardarse (debería ir en `mp_oauth_states`, cifrado y ligado al nonce). La documentación de Mercado Pago no la verifiqué.
- **Rotación del refresh_token:** se afirma «se renueva con cada uso» [NV]. No se define:
  - **persistencia atómica:** un solo `UPDATE mp_accounts SET access_enc, refresh_enc, expires_at, token_version=token_version+1 WHERE id=? AND token_version=?`;
  - **una sola renovación a la vez** (con 2 instancias, o el job más un pedido manual, una renovación invalida a la otra). Hace falta una marca de «renovación en curso» con compare-and-set, sin bloqueo de fila durante la llamada de red, por la misma regla que P1;
  - **recuperación** si Mercado Pago rotó y no llegamos a guardar: el access token sigue valiendo (se renueva con menos de 30 días por delante), así que corresponde avisar y pedir reconexión, no deshabilitar.
- **Contradicción interna:** §3.1.3 dice «Si falla, `NEEDS_RECONNECT` y Mercado Pago queda deshabilitado». Una falla de red no debería cambiar estados, por la misma regla de §2.3 («Desconocido nunca cambia un estado»). Solo `invalid_grant` o un 401 deberían llevar a NEEDS_RECONNECT, y aun así sin cortar el cobro mientras el access token siga vigente.
- Tampoco se define cómo rotar `MP_CREDENTIALS_KEY`.
- **Pruebas:**
  - el callback sin `code_verifier` o con `plain` se rechaza;
  - dos renovaciones a la vez dan una sola llamada a Mercado Pago;
  - una caída simulada entre la respuesta de Mercado Pago y el UPDATE deja la cuenta ACTIVE con aviso, sin pérdida del token vigente;
  - un 5xx o un tiempo límite no cambian el estado;
  - `invalid_grant` lleva a NEEDS_RECONNECT.

### 3. Anular preferencias y pagos tardíos: **PARCIALMENTE RESUELTO** · ALTA · HECHO en el código, efecto en Mercado Pago HIPÓTESIS
- **Pagos que llegan después de un rechazo se pierden sin aviso.** `mapMpStatus` lleva `rejected` y `cancelled` a REJECTED/CANCELLED (`payments.service.js:364-369`). REJECTED no tiene salidas (`payment.stateMachine.js:14`), y el retorno temprano (`payments.service.js:378-379`) descarta todo lo que llegue después.
  - En Checkout Pro, la misma preferencia admite reintentar con otra tarjeta [HIPÓTESIS: no verifiqué la documentación]. Un primer intento rechazado seguido de uno aprobado deja la **plata cobrada y no registrada**.
  - El v5 (R2 y V6) cubre solo CANCELLED, no REJECTED.
  - Coincide con el reporte del dueño: no pudo pagar con la cuenta de prueba y al volver no tenía el botón habilitado.
- **«Verificado sin cobro» con un solo resultado.** `findPaymentByExternalReference` mira solo el primer resultado (`mercadopago.provider.js:100`, orden por fecha descendente). Si hay varios pagos de Mercado Pago para la misma referencia, un rechazo más nuevo tapa un aprobado. `verified_unpaid_at` (R5) se basaría en esa lectura.
- **Doble cobro real.** V5 acepta como limitación que un pago puede tardar en aparecer en la búsqueda. Pero R5 permite reintentar en cuanto se escribe `verified_unpaid_at`: el comensal paga dos veces y el primero queda ORPHAN. Con devoluciones deshabilitadas, eso solo se resuelve a mano.
- **Preferencias anteriores a F0** no vencen nunca (`createCheckout` sin `expires`, `mercadopago.provider.js:40-51`). El plan no las vence en forma retroactiva.
- **Lo que sí está bien:** EXPIRED en lugar de CANCELLED, la red de seguridad para CANCELLED y el job que no vence si Mercado Pago no responde.
- **Corrección mínima:**
  - tratar el aprobado sobre REJECTED (y sobre el `cancelled` de Mercado Pago) igual que sobre CANCELLED: ORPHAN, o aplicar si el intento sigue vigente;
  - o no pasar el pago local a un estado terminal mientras la preferencia siga viva;
  - la verificación revisa **todos** los resultados (ninguno approved/authorized/in_process/pending);
  - un período de espera de N minutos entre `verified_unpaid_at` y un intento nuevo;
  - un paso para vencer las preferencias viejas antes de activar el prepago.
- **Pruebas:**
  - rejected y después approved con otro id de pago de Mercado Pago: queda registrado, como ORPHAN o aplicado, nunca descartado;
  - búsqueda con [rejected, approved]: no cuenta como verificado sin cobro;
  - reintento dentro del período de espera: bloqueado;
  - aprobado que aparece después de la verificación: ORPHAN visible.

### 4. Orden global de bloqueos: **PARCIALMENTE RESUELTO** · MEDIA · HECHO por lectura, ciclo no reproducido
- El orden de §2.1 (mesa → pedido → pago → caja → fidelización → stock → cabecera del libro) **deja afuera tablas que hoy se bloquean**, así que no demuestra que no haya ciclos:
  - **`tables` (la fila de la mesa física).** `startSession`, `moveSession`, `joinTable`, `addGuestParticipant` y `setSessionPeople` bloquean `tables` y después `table_sessions` (`tables.service.js:85,317-318,356-357,513-520,720,754,900`). En cambio `closeSession` y `autoFinishSession` bloquean la sesión y después hacen `UPDATE tables` (`tables.service.js:169,184` y `:274,292` vía `tables.repository.js:81`). **Inversión existente.** El v5 la hereda y la amplía: P16 agrega el bloqueo de la sesión en `forceCloseSession` (`:397-405`), y además `endPrepay` termina en `UPDATE tables`.
  - **`kitchen_tickets`.** Cancelar va mesa → pedido → `DELETE kitchen_tickets` (`orders.service.js:687-700`). Cocina va ticket → pedido → stock (`kitchen.service.js:81,94,117`). Es una inversión conocida (KNOWN_ISSUES 5.13) que se tapa con un solo reintento. `releasePrepaid` y `endPrepay` entran en ese cruce.
  - **Stock simple:** `UPDATE products` en el orden de los ítems, no por id (`orders.service.js:36-54`). Dos pedidos con [A,B] y [B,A] se cruzan. Lo usarían `startPrepay` y `restoreSimpleStock`.
  - **`mp_accounts` (renovación) y `mp_webhook_events`** no están en el orden.
- **Lo que sí está bien:** el webhook, «Verificar pago», el vencimiento y la devolución hoy bloquean primero el pago (`payments.service.js:454,482,534,565` → `388/400/598`). Pasarlos a mesa → pedido → pago es correcto. `session_id` y `order_id` nunca cambian (único UPDATE: `payments.repository.js:98-104`).
- **Corrección mínima:**
  - orden completo: `tables` (ids ordenados) → `table_sessions` → `orders` (por id) → `kitchen_tickets` → `payments` → `cash_sessions` → `loyalty_accounts` → `stock` y `products` (por id) → `mp_accounts` → cabecera del libro;
  - `closeSession`, `autoFinishSession` y `forceCloseSession` leen la sesión sin bloqueo, bloquean `tables` y después la sesión, y vuelven a validar;
  - el stock simple se ordena por `product_id`;
  - una tabla «función → secuencia de bloqueos» que cubra **todas** las funciones (existentes y nuevas) como anexo verificable.
- **Pruebas:**
  - `moveSession` contra `closeSession`/`forceCloseSession` sobre la misma mesa, con dos conexiones y barrera;
  - cocina avanzando contra `endPrepay`;
  - dos `startPrepay` con productos cruzados;
  - en todos: sin error 1213 o con reintento exitoso.

### 5. Transición F2 y pagos pendientes de empresas legacy: **PARCIALMENTE RESUELTO** · ALTA · HECHO en el código, alcance de la búsqueda de Mercado Pago HIPÓTESIS
- §3.2 define qué cuenta se usa **para crear** cobros, pero no dice que **verificar, vencer, recibir el webhook y anular** usan siempre la cuenta guardada en `payments.mp_account_id`, ni que NULL significa el token global sin importar `mp_legacy_global` ni `MP_STRICT_ACCOUNTS`.
- **Riesgo grave:** si se busca por `external_reference` con el token de otra cuenta, la respuesta es 200 con la lista vacía [HIPÓTESIS: la búsqueda solo ve los pagos del cobrador]. El código lo toma como «no hay pago»:
  - `expireStaleMpPayments` lo pasa a EXPIRED (`payments.service.js:536-543`);
  - en F3 escribiría `verified_unpaid_at`, liberaría el stock y habilitaría un segundo cobro.
- **Agravante (HECHO):** con `MP_NOT_CONFIGURED`, el job **vence sin verificar** (`payments.service.js:530`). Si la cuenta de una empresa cae o se borra el token global, los pendientes vencen sin consultar.
- §8 reconoce el problema solo para el caso de revertir F2.
- **Corrección mínima:**
  - regla explícita: la cuenta de cada operación posterior sale de `payment.mp_account_id`, y NULL usa el token global siempre;
  - si esa cuenta no tiene token, el resultado es «desconocido» (no vence y no escribe `verified_unpaid_at`), y eso incluye `MP_NOT_CONFIGURED` desde F0;
  - antes de `STRICT=true`, cero pagos de Mercado Pago CREATED/PENDING con `mp_account_id` NULL en empresas no legacy, o resolverlos;
  - la ruta global solo acepta pagos con `mp_account_id` NULL.
- **Pruebas:**
  - pendiente anterior a la migración en una empresa no legacy con `STRICT=true`: se verifica con el token global;
  - cuenta propia en NEEDS_RECONNECT: el pendiente no vence;
  - token incorrecto con lista vacía: no se toma como sin pago;
  - aviso global de un pago con `mp_account_id`: se ignora.

### 6. Libro (ledger): **PARCIALMENTE RESUELTO** · MEDIA · HECHO (falta en el diseño)
- **Bien:** juntar y escribir al final dentro de la misma transacción, con la cabecera al último. Si la transacción se deshace, el libro se deshace con ella.
- **Falta:**
  - **Buffer y reintentos.** El buffer va atado a `conn`, pero `retryOnDeadlock` repite todo con otra conexión que puede ser la misma (`withTransaction.js:13-30,40-48`). Si el buffer no se descarta en el ROLLBACK, se duplican movimientos. Hay que crearlo y descartarlo dentro de `withTransaction`.
  - **Escrituras fuera de la transacción principal.** Si el proceso se cae entre crear la preferencia y la transacción corta de `CHECKOUT_PENDING`, queda un pago CREATED sin movimiento intermedio. Hay que declararlo y definir que la recuperación de §2.3 (CREATED sin link) escriba su movimiento.
  - **Movimientos sin escribir.** `cash.service` (CASH_IN/OUT) y la devolución manual (R-0) no tienen su escritura definida.
  - **Hash.** No se define la serialización canónica (montos como texto, orden de campos).
  - **F1 antes que F2/F3.** Los caminos de F3 escriben movimientos en el libro, pero F1 se audita sin ellos. La prueba de «cada camino tiene su fila» debe repetirse en cada fase.
- **Pruebas:**
  - deadlock forzado en un camino con 2 movimientos: exactamente 2 filas, `seq` continuo;
  - caída simulada después de `createCheckout`: el CREATED se resuelve con su movimiento;
  - `verifyChain` con montos como `10.5` y `10.50`.

### 7. Compatibilidad con todo apagado: **PARCIALMENTE RESUELTO** · MEDIA · HECHO
- §12 dice que el sistema queda «igual al actual salvo P12, P14, P15 y 2.3». Pero F0 también cambia, con todo apagado:
  - P2: los HELD dejan de acreditar;
  - C1: los CREATED terminan en EXPIRED y no en CANCELLED (`payments.service.js:541`);
  - un tiempo límite deja el pago en CREATED en lugar de CANCELLED (`:251-253`);
  - P5: el link vence;
  - `binary_mode` y las exclusiones dejan sin Rapipago ni Pago Fácil;
  - `refundPayment` rechaza HELD.
- **Caso que reporta el dueño:** con 2.3, «mismo link» puede devolver un link **vencido** (P5) mientras el pago sigue PENDING hasta el job (30 minutos por defecto, `payments.service.js:507`). El comensal no puede pagar ni generar un cobro nuevo.
- **Corrección mínima:**
  - §12 con la lista completa;
  - `expiration_date_to` igual a `created_at` + `payments.mp_pending_expire_minutes`;
  - si el link a reutilizar venció, se corre «Anular cobro» y se crea uno nuevo en el mismo pedido.
- **Pruebas:**
  - espejos de `payments-flow` con F0 y todo apagado;
  - INDIVIDUAL con un link vencido y un PENDING local: el comensal obtiene un link nuevo válido sin esperar al job.

### 8. Privacidad de los comensales y D7: **SIN RESOLVER** · MEDIA · HECHO
- **El punto de partida del v5 es falso.** §0 dice que el comensal ve «totales sin nombre». En realidad `GET /api/session/payments/balance` (`payments.session.routes.js:15-17`) devuelve `getSessionBalance` con **nombre, adeudado, pagado y saldo de cada persona**, y el `public_id` de cada una (`payments.service.js:153-163`).
- La pantalla filtra y muestra solo lo propio (`frontend/src/app/features/client/order-panel.ts:383`), pero la API lo entrega todo.
- D7 no dice qué cubre: ese endpoint, `tableStatus`, `othersSummary`, si se ve que otro prepagó, ni los eventos en vivo. Con (b), que es la recomendada, la fuga sigue como está.
- **Corrección mínima:**
  - corregir §0;
  - para el comensal, `balance` devuelve solo lo propio más el total de la mesa, con independencia de D7, porque la pantalla ya no usa el resto (comprobar antes que el modo GROUP no lo necesite);
  - D7 define campo por campo qué ve cada uno, y el prepago no expone el estado de pago de otros.
- **Pruebas:** con el token del comensal A, la respuesta de `balance` no contiene el nombre ni los montos de B; espejo con el personal: sin cambios.

---

## Otros puntos menores
- **BAJA · HECHO:** `setReservationStatus` actualiza por id sin `tenant_id` (`inventory.repository.js:215-217`). P13 la va a tocar: conviene agregarlo ahí.
- **Verificado, sin hallazgo:**
  - `SESSION_TOKEN_SECRET` cae a un valor de fábrica (`config.js:47`), como dice N6;
  - `payments:manage_mp_credentials` no se usa en `backend/src`;
  - las citas P1, P3, P15 y P16 son correctas.

---

## Dictamen: **RECHAZADO** (con alcance acotado)

Sobre el diseño del Plan v5, base `b37837a`. Los defectos se corrigen en el texto, no hace falta rediseñar. Impiden comenzar F0:
1. **R-0:** el plan contradice la restricción del dueño (devoluciones por Mercado Pago deshabilitadas). Hoy siguen activas para el cajero y se ejecutan dentro de la transacción.
2. **Punto 3:** un aprobado posterior a un REJECTED se pierde sin aviso, y la verificación mira un solo resultado. Los dos afectan F0 (`applyMpPaymentUpdate`, `cancelMpCharge`, 2.3).
3. **Punto 4:** el orden global de bloqueos está incompleto (`tables`, `kitchen_tickets`, `products`) y P16 amplía una inversión existente.
4. **Punto 7:** la compatibilidad declarada es incompleta y el link vencido reutilizado traba el cobro (el caso que reporta el dueño).

Además, el v6 debe:
- definir los puntos 1 (HELD de prepago), 2 (OAuth con PKCE S256 obligatorio, renovación atómica y en una sola ejecución), 5 (cuenta por pago y «desconocido» en lugar de «vacío»), 6 (buffer del libro con reintentos) y 8 (privacidad);
- incluir las pruebas indicadas en cada punto.

Esta auditoría **no autoriza modificaciones, migraciones, commits, publicaciones ni despliegues**, ni ninguna fase posterior. El v6, y después cada fase (F0, F1, F2, F3, F4), necesitan una auditoría nueva, el «sí» expreso del dueño y la autorización aparte de lo que toca el motor de dinero [$].

Archivos relevantes:
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payment.stateMachine.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\providers\mercadopago.provider.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.routes.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.session.routes.js`
- `c:\angular\pedidoscofee\backend\src\modules\payments\payments.repository.js`
- `c:\angular\pedidoscofee\backend\src\modules\tables\tables.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\orders\orders.service.js`
- `c:\angular\pedidoscofee\backend\src\modules\orders\kitchen.service.js`
- `c:\angular\pedidoscofee\backend\src\withTransaction.js`
- `c:\angular\pedidoscofee\backend\migrations\0002_seed_system_roles.sql`
- `c:\angular\pedidoscofee\frontend\src\app\features\admin\payments-page.ts`
