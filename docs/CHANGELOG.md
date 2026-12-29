# Registro de cambios

Historial anterior: `git log` y `FASE*.md`.

## 2026-12-28 — Cancelar un pedido ya pagado no le paga la cuenta a otro (publicado el 2026-12-29; sin migración)
- Falla (5.63): Ana pagó $3.000 y Beto debía $2.000; al cancelar lo de Ana, la mesa quedaba pagada y sobraban sólo $1.000. Igual al quitar o bajar un producto.
- Ahora, si otra persona debe, lo que pagó Ana sale de `paid_amount` y queda como devolución `PENDING` sobre su pago (`payments/paidOrderMoney.js`). No se devuelve nada solo ni cambia la caja. El pedido cancelado pasa a `UNPAID` para no figurar dos veces.
- Si nadie más debe (o debe sólo la misma persona), no cambia nada. Mostrador, salvo el 409 de abajo, tampoco.
- «Lo que pagó cada uno» (`paidByParticipant`) descuenta lo devuelto o por devolver de ese pago: así se le puede cobrar lo que pida después. **Vale para todas las mesas:** si a alguien se le devolvió una parte, esa parte vuelve a figurar como que le falta (antes decía «Ya pagaste tu parte» y no se podía cobrar).
- Si el pago del pedido cambia mientras se lo cancela o corrige: `409 ORDER_CHANGED`.
- Conciliación y Caja dicen de quién es esa plata (`fromOrder`) y proponen devolverla antes que usarla.
- Prueba nueva: `cancelar-pagado-mesa-compartida.test.js` (35). Cuatro auditorías, APROBADO CON CONDICIONES: corregido todo salvo los límites anotados en 5.63. Lo que otra persona pagó por su cuenta no se aparta, salvo la parte ya usada con «Usar para lo que falta». Ayuda de Caja actualizada.

## 2026-12-28 — Conciliación, etapa 3: «Usar para lo que falta» (publicado el mismo día; sin migración)
- `POST /api/payments/reconciliation/use` (permiso `payments:refund`): si de un pago sobró plata y **la misma mesa, abierta, todavía debe**, se descuenta de lo que debe. No crea otro pago ni toca la caja: esa plata ya había entrado. Si sobra más de lo que falta, el resto sigue para devolver; si no alcanza, la mesa queda debiendo la diferencia.
- La línea usada queda en `refunds` con estado nuevo `APPLIED` (no cuenta como devolución ni como pendiente) y en Resueltos como «Usado en la mesa». No se deshace.
- La pantalla manda el monto que mostró: si cambió la mesa o el caso, no se hace nada. Antes de usarla le pregunta a Mercado Pago si entró otro pago, igual que el cobro en efectivo.
- Caja avisa «⚠ Antes de cobrar» si a la mesa elegida le sobró plata utilizable.
- Auditoría (APROBADO CON CONDICIONES), corregido: confirma con Mercado Pago que esa plata siga ahí; no se ofrece con el mismo link pagado dos veces (5.62); Caja relee los sobrantes al abrir la mesa; si cambia el monto hay que confirmar de nuevo.
- Prueba nueva: `usar-lo-que-sobro.test.js`. Ayuda de Caja actualizada.

## 2026-12-28 — Campanita 🔔 y avisos que no tapan la pantalla, paso 3 (publicado el mismo día; sin migración)
- **🔔 en el celular (arriba) y en el menú de la PC:** todo lo que falta hacer, un renglón por mesa o pedido de mostrador, lo demorado primero, con un botón que lleva a resolverlo. Suma lo sin empezar de Cocina y los casos de Conciliación. Lee del servidor (`GET /api/notices/list`, sólo con el panel abierto): sirve aunque recién se entre o se haya cerrado el aviso.
- **Tiras en vez de ventanas** para «te llama», «listo para llevar», «pide la cuenta», «no lo conozco» y «pedido nuevo». Varias listas se juntan en una. Hasta 3 (2 en el celular, 1 en Cocina).
- **Ventana sólo para lo que hay que contestar** (alguien quiere entrar, mesa completa, primer pedido por QR), y sólo a quien tiene `tables:open_session`. En Cocina llega como tira con «Responder».
- Caja entiende los enlaces de la campanita (`?abrir`): una mesa o Conciliación (`cash-entry.logic.ts`).
- Auditoría (APROBADO CON CONDICIONES), corregido: «Conciliación → Ver» terminaba en Historial y «Cobrar» no hacía nada estando en Caja; «no conocen a Juan» se perdía al pasar de Administración a Salón (`core/unknown-guests.ts`) y ahora figura en la 🔔; en «Para entregar» se ven los avisos de otra sucursal (`ticket_ready` y `unknown_guest` traen `branchId`); foco y Escape en el panel; un error de un plato no aparece en otro; la lista se lee de a una vez.
- Documentos: `GUIA_PARA_AGENTES.md` nueva; `AGENT_HANDOFF.md` corregido contra el código.
- Prueba nueva: `campanita.test.js`. No cambia cobros, stock ni tablas.

## 2026-12-28 — Números de lo pendiente en el menú y en el ☰, paso 2 (publicado el mismo día; sin migración)
- `GET /api/notices/summary?branchId=` (módulo nuevo `notices`, sólo lectura): Salón, Para entregar, Cocina, Caja y Pedidos, cada uno con el permiso y el criterio de su pantalla. Cuenta trabajo sin hacer, no avisos: baja solo al resolverlo. Rojo si algo está demorado.
- El ☰ (celular, y PC con el menú plegado) muestra el total sin contar dos veces la misma mesa.
- Caja marca y pone primero las mesas que piden la cuenta.
- Auditoría (APROBADO CON CONDICIONES), corregido: el ☰ cuenta también lo que se prepara hace mucho; una sola lectura a la vez por sucursal en el servidor y por celular en la página; si falla Conciliación siguen los demás números; un número de más de 90 s no se muestra.
- La página lo relee con los avisos en vivo y cada 60 s. Conciliación se cuenta como mucho una vez por minuto por sucursal; archivar, devolver o reabrir la refresca (evento `recon_changed`).
- `orders/today.js`: el corte de «hoy» salió de la ruta de Pedidos para usar el mismo.
- Prueba nueva: `menu-pendientes.test.js`. No cambia cobros, stock ni tablas.

## 2026-12-28 — Que todas las pantallas muestren lo mismo, paso 1 (publicado el mismo día; sin migración)
- **Pedido de mostrador listo:** antes no se enteraba nadie. `kitchen.service` emite `counter_ready` / `counter_ready_cleared` (tema `orders`) y a quien atiende el mostrador (`orders:create`) le suena y ve una tira que no tapa la pantalla; si hay varios, es una sola con la cantidad (`core/counter-ready.ts`). «Para entregar» se actualiza en el momento.
- **📋 Pedidos:** «Falta cobrar» muestra lo que falta de la cuenta de la mesa y no la suma de los pedidos; avisa si la mesa ya pagó una parte; distingue «⏳ Espera que el mozo confirme» de «Sin mandar»; un cobro en efectivo se ve en el momento (`balance_updated`). `GET /api/orders/today` suma `session_total`, `session_paid` y `held` (no se sacó ningún campo).
- **Auditoría (APROBADO CON CONDICIONES), corregido:** lo pedido después de pagar ya no puede figurar «✓ Cobrado»; el aviso de mostrador es por pedido completo, con el mismo número en «Para entregar» y en Mostrador, y abre la sucursal del pedido; un pedido cobrado al que le agregaron algo vuelve a «Falta cobrar»; lo de una mesa cerrada sin cobrar pasa a «Terminados» y manda a Conciliación. La clasificación está en `orders-today.logic.ts`, con pruebas.
- **2ª auditoría, corregido:** «Para entregar» ya no puede mostrar la lista de otra sucursal; una mesa liberada sola (`ABANDONED`) cuenta como cerrada; entregar la bebida no saca el aviso de la comida (`pending`); lo no mandado de una mesa cerrada no suma.
- Prueba nueva: `pantallas-iguales.test.js`. No cambia cobros, stock ni tablas.

## 2026-12-28 — Conciliación, etapa 2: «Ya devolví la plata» (publicado el mismo día; usa la 0022)
- **Falla corregida (dinero):** devolver desde el pago la plata que había **sobrado** bajaba lo pagado de la mesa, que quedaba debiendo de más, y el caso seguía en la lista. Ahora desde el pago sólo se devuelve lo que cuenta en la cuenta; lo que sobró se anota en Conciliación (`EXCESS_PENDING`).
- **«Ya devolví la plata»** (`POST /api/payments/reconciliation/return`, permiso `payments:refund`): anota una devolución ya hecha, por el monto exacto, en efectivo (descuenta de la caja abierta que se elija), por Mercado Pago o por transferencia. Nunca llama a Mercado Pago. Muestra un resumen antes de guardar, no se puede deshacer y queda en Resueltos con cómo, a quién y quién lo anotó.
- Una sola vez aunque toquen varios a la vez; archivar y devolver el mismo caso se excluyen. Si ya había una devolución anotada por el camino viejo, avisa y pide confirmar que es otra (o archivar como «Ya estaba devuelto»).
- Devolver desde el pago en una mesa cobrada de más también saca el caso de la lista. En una mesa cerrada sólo se descuenta lo que tenía de más.
- Un pago retenido por otro monto deja de trabar el cobro online cuando se anota su devolución (5.53).
- Prueba nueva: `devolver-lo-que-sobro.test.js` (21).
- **Correcciones de la auditoría** (cada una reproducida antes con una prueba):
  - Un cancelado cuya plata ya cubrió otros pedidos de la mesa pasa a «Para verificar», pide revisar si le corresponde al cliente y exige confirmar (`confirmCovered`, 409 `RETURN_COVERED`).
  - Si Mercado Pago avisa que devolvió una operación, queda anotado (`payment_transactions.status = 'mp_money_back'`, sin cambiar montos) y Conciliación avisa que no se dé de nuevo.
  - Un pago retenido devuelto en efectivo o por transferencia deja de trabar el cobro online; un pago nuevo en ese link vuelve a frenar.
  - Ya no quedan casos fantasma al devolver lo que sobraba, ni pedidos de mostrador «pagados en parte» cuando se devolvió todo lo suyo.
  - Una mesa a la que se le devolvió todo y sigue debiendo deja de figurar «pagada».
  - Textos: cajas que no cargan, error del servidor («no sabemos si quedó anotada») y excedente ya archivado.

## 2026-12-28 — Conciliación como lista de tareas, etapa 1 (migración 0022)
- Caja → **Conciliación (N)**: botón propio con la cantidad de casos. Cada caso dice qué pasó y qué conviene hacer; filtros, buscador, agrupado por día y «Elegir varios».
- Archivar con motivo (no se pudo cobrar, no lo reclamó, se lo cambiamos, era una prueba): pasa a **Resueltos** con quién y cuándo, y se puede volver a la lista. **No mueve plata ni cambia ventas.** Pide `tables:force_close`; el cajero ve la lista pero no archiva.
- Un pedido cancelado que dejó la mesa cobrada de más se muestra una sola vez. Hasta 200 casos por tipo, con aviso (antes 100 sin aviso).
- Rutas nuevas: `GET /api/payments/reconciliation/cases` y `/resolved`, `POST …/resolve` y `…/resolved/:id/reopen`. La ruta anterior no cambia.
- Sin la migración 0022 la lista se ve igual, pero no se puede archivar (`MIGRATION_PENDING`).
- Prueba nueva: `conciliacion-lista-tareas.test.js` (16).

## 2026-12-28 — Los pagos de Mercado Pago se verifican solos (publicado el 2026-12-28, sin migración)
- Tarea nueva `checkMpPayments` (cada 10 s): pregunta a MP por los cobros que no figuran pagados. Cada cobro: cada 10 s los primeros 5 minutos, cada 30 s hasta los 15, cada minuto hasta la hora y cada 5 minutos hasta el día. También los rechazados, vencidos o cancelados hace menos de una hora. Si ya se pagó, se acredita y suena el aviso de siempre; si no, no toca nada (el vencimiento sigue igual).
- Hasta 20 cobros por vuelta, de a cinco, por turnos entre empresas. Si MP no contesta o pide bajar el ritmo, espera un minuto.
- El aviso de MP sigue funcionando; si llegan los dos, se acredita una sola vez.
- Prueba nueva: `mp-verificacion-automatica.test.js` (12).

## 2026-12-28 — Mercado Pago: se comparan los montos y ninguna consulta espera para siempre (publicado el 2026-12-28, sin migración)
- Un pago aprobado por **otro monto o en otra moneda** ya no se acredita: el pago queda `CANCELLED`, la plata que entró queda en Conciliación (devolución pendiente con el motivo) y sale el aviso **«pago para revisar»** (evento `payment_review`). Vale para el aviso de MP, «Verificar pago» y el control automático.
- Con un pago para revisar no se abre otro cobro online por lo mismo (`PAYMENT_REVIEW`), aunque la búsqueda de MP venga vacía; se destraba cuando MP lo informa devuelto. En efectivo sí se puede cobrar.
- **Mostrador:** antes de abrir otro cobro online del mismo pedido se verifica el anterior con MP (antes no se miraba). Si nadie pagó, se vuelve a usar el mismo link.
- Dos aprobados en el mismo link: se acredita el que coincide con lo pedido y el otro queda para devolver.
- Caja muestra esos pagos como «⚠ Para revisar: entró otro monto», no como «Cancelado».
- Crear el cobro y confirmar un pago se cortan a los 10 segundos con un mensaje claro (`MP_UNAVAILABLE`, 503).
- **Efectivo y Mercado Pago cruzados** (caso del dueño, 5.54): antes de recibir efectivo se le pregunta a MP por los cobros en curso de esa cuenta. Si ya estaba pago, se acredita y el efectivo se frena (`PAID_ONLINE`, 409) mostrando lo que falta. Si MP no contesta o nadie pagó, el efectivo sigue igual. Vale para mesa, por persona y partes iguales. **Mostrador en efectivo queda como estaba** (KNOWN_ISSUES 5.56).
- Pruebas nuevas: `mp-monto-y-esperas.test.js` (18) y `efectivo-y-mp-cruzados.test.js` (10).

## 2026-12-26 — Topes para que nadie llene la base (publicado el 2026-12-28, sin migración)
- Cada comensal: hasta **30 productos sin mandar** (`TOO_MANY_ITEMS`) y 30 pedidos que nunca se mandaron, contando los cancelados (`TOO_MANY_ORDERS`). Con la mesa bloqueada, así que no se pasan tocando muchas veces a la vez. Al personal no se le aplica. Son fijos: protegen la base que comparten todas las empresas.
- **Límite por minuto por persona** (300), no por el Wi-Fi del local: el comensal se identifica con su pase firmado y el personal con su cuenta. Sin identificar o con token inventado, 300 por conexión. Techo de 1500 por conexión.
- CORS va antes del límite: los OPTIONS no gastan cupo y la pantalla puede leer el 429. `/health/db`: 30 por minuto.
- **Por mesa**, contando lo cancelado y a quienes se fueron: 300 productos y 150 pedidos sin mandar o cancelados, y 200 personas anotadas (`TOO_MANY_PEOPLE`). Sin esto, cancelar o salir y volver a entrar estrenaba los topes.
- Reenviar un pedido que sigue sin stock ya no suma historial; volver con la llave propia no suma un evento; el comensal no puede repetir el mismo extra en un producto.
- **La conexión se cuenta por la IP real del cliente** (`clientIp` en `http/security.js`). En Render `req.ip` era un servidor de Cloudflare compartido por clientes de cualquier local (comprobado contra producción). IPv6 se agrupa por /64.
- Prueba nueva: `topes-comensal.test.js` (18).

## 2026-12-26 — Sólo cobra online la empresa habilitada (publicado el 2026-12-28, sin migración)
- Hay una sola cuenta de Mercado Pago para todo el sistema: una empresa nueva ya no puede cobrar en ella. De fábrica, **ninguna** cobra online; el superadmin la habilita en **Empresas** (`PUT /api/platform/tenants/:id/online-payments`, auditado). Error nuevo: `ONLINE_PAYMENT_DISABLED` (409).
- Se guarda en `settings` (`payments.mp_platform_account`, por empresa). No está en las claves de `settings.routes.js` a propósito: el dueño no puede prenderla solo.
- Los pagos ya empezados se acreditan igual (webhook, «Verificar pago» y vencimiento no cambian). El efectivo no cambia.
- `GET /api/session` y `/users/me` informan `onlinePayment`: sin habilitar, el cliente ve «se paga en la caja o con el mozo» y Mostrador no muestra Mercado Pago.
- **Al publicar:** habilitar la empresa del dueño, o deja de cobrar online (DEPLOY.md §8).
- Auditoría independiente: APROBADO CON CONDICIONES; corregidas (tutoriales, DEPLOY.md, textos), sin una segunda auditoría. Con la empresa apagada, tocar «Pagar» ya no recupera un pago anterior: queda para el webhook, «Verificar pago» y el vencimiento.
- Prueba nueva: `mp-solo-habilitadas.test.js` (6). Tres archivos de prueba que cobran con MP habilitan su empresa en la preparación; no cambió lo que verifican. Suite: 699 de 699.

## 2026-12-26 — «Imprimir QR» seguro (publicado el 2026-12-28, sin migración)
- El nombre de la mesa se escribe como texto y ya no puede ejecutar código (KNOWN_ISSUES 5.31 #2). La hoja se ve igual; se imprime cuando el QR terminó de dibujarse. Archivos: `admin/qr-print.ts` (nuevo), `admin/tables-page.ts`.

## 2026-12-23 — Detalle en Conciliación y publicación
- Caja → Conciliación muestra una línea por caso: mesa o pedido, monto, hora y motivo. `getReconciliation` suma `table_code` y `order_public_id`; sólo lectura, no cambia importes ni quita campos.
- Prueba nueva: `conciliacion-detalle.test.js` (3). Suite: 693 de 693.
- Publicado todo lo de la rama (página y servidor), sin migraciones.

## 2026-12-22 — Avisos de pago y pantallas que se actualizan solas (publicado 2026-12-23, sin migración)
- El aviso en vivo `payment_approved` ahora lleva mesa, monto, saldo, excedente y mozo (antes sólo el id): `announceApproved` en `payments.service.js`, `approvedNotice` en `payments.repository.js`. No cambia cómo se acredita un pago; si falla el detalle, sale igual con el id.
- `core/payment-alerts.ts` (nuevo) y `shell.ts`: tira «💳 Mesa 5: pagaron $ X» con sonido, que no tapa la pantalla. Llega a caja y encargados (`cash:open`) y a los mozos (si la mesa tiene uno asignado, sólo a ese, aunque el local deje cobrar a los mozos).
- Caja (`payments-page.ts`) y `/admin/mesas` (`tables-page.ts`) escuchan los avisos en vivo, también con una mesa abierta. Si la cuenta cambia mientras se cobra en efectivo, Caja lo dice y pide revisar el monto.
- Tutoriales de Salón, Caja y Mesas. Prueba nueva: `pagos-avisos.test.js` (9).

## 2026-12-22 — El servidor ya no se traba con pedidos simultáneos (publicado 2026-12-23, sin migración)
- `orders.service.js` (`mustHold`): lee la configuración con la conexión de la transacción en vez de pedir otra. No cambia ninguna regla ni ningún importe. Detalle: KNOWN_ISSUES 5.41.
- `orders.repository.js` (`recomputeSessionTotal`): el total de la mesa se lee por el índice de la mesa y ya no bloquea pedidos de otras; los envíos simultáneos dejan de fallar. Mismo total. Detalle: KNOWN_ISSUES 5.44.
- Prueba nueva: `pedidos-simultaneos-conexiones.test.js` (3).

## 2026-12-22 — Tres fallas de cobro corregidas (publicado 2026-12-23, sin migración)
- **Rechazado y después aprobado** (Mercado Pago): se acredita. «Verificar pago» también sirve para rechazados, vencidos y cancelados. La búsqueda en MP ya no deja que un rechazo nuevo tape un aprobado.
- **«Pagar mi parte» no cobra de más** después de pagar la mesa entera o en partes iguales, y nunca más que lo que falta en la mesa. Cambia el valor de `byParticipant[].remaining`; la forma de la respuesta es la misma.
- **Un cobro de Mercado Pago a la vez** por lo mismo: antes de abrir otro se verifica el anterior; si nadie lo pagó se usa el mismo link o se vence. Códigos nuevos: `PAYMENT_IN_PROGRESS` y `PAYMENT_UNVERIFIED` (409). Un segundo pago en el mismo link queda en Conciliación para devolver. También se revisan los links rechazados, vencidos y cancelados; un pago «en proceso» se espera hasta `payments.mp_pending_expire_minutes` (30) y después deja pagar.
- **Pedidos marcados como pagados:** si la mesa queda saldada se marcan todos (antes podían quedar sin pagar y faltar en los reportes). Un pago de MP de toda la mesa ya no marca lo que se pidió después de abrir el link.
- Un pago rechazado o cancelado conserva el link en `provider_ref` (antes se pisaba con el id del pago).
- Archivos: `payments.service.js`, `payments.repository.js`, `mercadopago.provider.js`, `orders.repository.js` (`unpaidByParticipant`, `listUnpaidUntil`), `payments-page.ts`, `tutorials.ts`; pruebas nuevas `cobros-fallas-mp.test.js` (32).
- **Dos pagos de Mercado Pago de la misma mesa en el mismo instante** se suman los dos (antes uno podía pisar al otro): `applyApprovedAmount` lee la mesa con bloqueo.

## 2026-12-22 — Documentación puesta al día (sin cambios de código)
- `AGENT_HANDOFF.md` rehecho contra el código: qué está publicado, qué está sin publicar, qué ya está hecho y qué falta, con evidencia. El anterior queda en `historial/`.
- Carpeta nueva `planes/`: plan v6 de Mercado Pago por empresa (rechazado), informes del auditor y diseño de F0-pre, que estaban fuera del proyecto.
- `KNOWN_ISSUES.md`: marcado lo que figuraba abierto y ya estaba hecho; nuevo 5.36. Cifras al día en `SYSTEM_MAP.md`, `PROJECT_MAP.md`, `TESTING_STRATEGY.md` y `LANZAMIENTO.md`.

## 2026-12-22 — Devoluciones por Mercado Pago apagadas (F0-pre; publicado 2026-12-23)
- Por decisión del dueño, **devolver por Mercado Pago desde el sistema queda apagado de fábrica**, por empresa (la sucursal puede pisarlo) con la configuración `payments.mp_refunds_enabled` (Configuración → «Permitir devolver por Mercado Pago»). La cambia quien tenga `settings:manage` (dueño, administrador general) o el superadmin.
- Apagado: `POST /api/payments/:id/refund` de un pago de MP responde 409 `MP_REFUNDS_DISABLED`. Con `manual: true` («Registrar devolución hecha por fuera») corre la **misma contabilidad de siempre** (fila `refunds` APPROVED con el número de operación en `provider_ref`, transacción `refunded_manual`, estado del pago, `paid_amount`, Analítica) **sin llamar a Mercado Pago**; auditoría `refund_manual`.
- Un pago de MP que Mercado Pago ya avisó como devuelto (REFUNDED sin fila en `refunds`) se puede anotar hasta su monto; el aviso posterior no cuenta dos veces.
- Ruta nueva `GET /api/payments/refund-options?branchId=` [payments:refund] para que Cobros sepa si mostrar «Devolver por Mercado Pago».
- Efectivo sin cambios. Cambio de contrato aceptado: un pago de MP sin `provider_ref` ahora también pide `manual`.
- Pruebas: `backend/test/refunds-mp-disabled.test.js` (17, nuevas). Suite 646/646; ninguna prueba existente modificada. Sin migraciones.

## 2026-12-21 — «Pagar» en un solo lugar (cliente; publicado 2026-12-23)
- Reporte del dueño: el «Pagar» de la barra de abajo sólo bajaba la pantalla y los que pagaban estaban en una tarjeta más arriba; parecía que no andaba. Ahora todo «Pagar» (barra y tarjeta «Falta pagar») abre `features/client/pay-sheet.ts`: «Pagar mi parte», «Pagar toda la mesa» (Mercado Pago, mismo cobro INDIVIDUAL/GROUP de siempre) y «Pedir la cuenta al mozo». Mientras abre dice «Abriendo Mercado Pago…»; los errores salen en el mismo panel. Al volver con «atrás» (`pageshow` persistido) se actualiza y avisa que puede intentar de nuevo. Sin cambios en el servidor ni en pruebas. Tutorial `cliente-mesa` actualizado.
- `docs/manual/generar-manual.mjs`: imprime en una carpeta temporal y copia; avisa si el PDF está abierto en otro programa (antes no se regeneraba y no avisaba).

## 2026-12-21 — Manual de uso en PDF
- `docs/manual/generar-manual.mjs` arma `manual.html` y `Manual_de_uso_Restia_Pedidos.pdf` (21 páginas, letra grande) con los textos de `tutorials.ts`, ordenados por puesto, más «Problemas frecuentes». Una pantalla nueva sin capítulo sale igual en «Otras pantallas». Sin cambios en la app.

## 2026-12-21 — Publicación
- Migraciones 0018 (corrida antes, a mano desde PHPMyAdmin con su registro en `schema_migrations`), 0019, 0020 y 0021 aplicadas en Clever por el dueño (`npm run migrate`: 3 aplicadas). Publicados el frontend (Firebase) y después el backend (Render): tope de personas, confirmación del mozo del primer pedido por QR con tres niveles y «qué pidió cada uno», juntar mesas.

## 2026-12-21 — Juntar mesas (paso 2 del pedido del 2026-12-18; publicado 2026-12-21)
- Migración `0021_tables_joined.sql` (sin correr en producción): `tables.joined_to_session_id` (NULL, `ALGORITHM=INSTANT`).
- `POST /api/tables/sessions/:id/join` y `/unjoin` `{tableId}` [tables:open_session]: la mesa libre (misma sucursal y empresa) queda apuntando a la cuenta abierta; bloquea las dos mesas por id y después la cuenta (mismo orden que cambiar de mesa). Auditado (`join_table` / `unjoin_table`).
- El QR de la mesa juntada entra a esa cuenta (`startSession`); los lugares se suman en el tope de personas; `GET /sessions/open` trae `joined_tables`. La unión vale sólo mientras la cuenta está abierta: al cerrarse (liberar, cierre forzado, automático, rechazo del primer pedido) la mesa queda libre sin limpiar nada, y la unión vieja se borra cuando la mesa se vuelve a usar. Abrir desde Salón o pasar una cuenta a una mesa juntada: 409 `TABLE_JOINED`. Separar: los que ya estaban siguen en la cuenta.
- Salón: «Mesa 3 + 4», la juntada dice «🔗 con la 3» y abre la cuenta de la 3; en ⋯ Más opciones «🔗 Juntar con mesa…» y «✂️ Separar la 4». Las listas de mesas libres no muestran las juntadas. Tutorial `staff-mesas`.
- Pruebas: `mesa-juntar.test.js` (10): misma cuenta y lugares sumados, sólo mesa libre de la misma sucursal y empresa, mesa ya juntada, cerrar libera, separar, juntar y escanear a la vez, cambiar de mesa la principal, primer pedido por QR, tope de personas, validación.
- Revisado por el auditor. Corregido: escanear la mesa juntada justo mientras se cierra la cuenta podía anotar a alguien en una cuenta cerrada (ahora la cuenta se bloquea y se revisa); si el mozo ya había fijado «personas para hoy», juntar suma los lugares de la otra mesa; no se junta una mesa reservada (`TABLE_RESERVED`); mensaje claro al querer pasar la cuenta a una mesa ya juntada con ella; en Salón no quedan abiertos a la vez «Cambiar» y «Juntar». 2 pruebas nuevas (12). Suite 629/629.
- Queda: cocina, «Para entregar», Caja y los avisos muestran el código de la mesa principal (el cliente que escanea la juntada ve el suyo); «Mesas y QR» muestra la juntada como libre; separar no resta lugares de «personas para hoy»; juntar y cerrar a la vez pueden chocar en la base (MySQL corta uno y el mozo ve un error: el mismo cruce que ya existía con cambiar de mesa); sin índice en `joined_to_session_id` (pocas mesas: no importa por ahora).

## 2026-12-21 — Pedidos por QR: qué pidió cada uno en el aviso y tres niveles de control (publicado 2026-12-21)
- Pedido del dueño tras la recomendación de UX (B siempre + A opcional, una sola opción con tres niveles por sucursal).
- **Qué pidió cada uno**: `heldSummary` / `GET /api/tables/sessions/:id/held` [tables:view]; `GET /sessions/open` trae `held` (por persona: nombre e ítems) y `held_kind` (`open` = primer pedido de la mesa, `person` = alguien que se sumó después). Salón y el aviso global lo muestran.
- **Tres niveles** en Configuración (por sucursal, dos settings): **Libre** (`tables.confirm_first_qr_order = false`), **Confirmar al abrir la mesa** (de fábrica, lo del cambio anterior) y **Confirmar cada persona nueva** (`tables.qr_confirm_each_person = true`).
- **Cada persona nueva**: migración `0020_participants_approved.sql` (`session_participants.approved_at`, NULL, `ALGORITHM=INSTANT`; sin correr en producción). Al confirmar la mesa (mozo o pedido del personal) quedan aprobados los presentes, en la misma transacción. Después, el primer pedido de una persona no aprobada y sin consumo queda retenido (también en mesas abiertas por el mozo). «✅ Son de la mesa» libera todo lo retenido (auditado `qr_person_accept`); «❌ No es de la mesa» (`{decision:'reject', participant}`) cancela lo suyo y la saca de la mesa (su pase deja de servir), sin cerrar la mesa; nunca a quien ya consumió (409). Auditado `qr_person_reject`.
- Revisado por el auditor. Corregido (4 pruebas que fallaban): «Son de la mesa» dejaba pasar también a quien se sumó después de abrir el aviso (ahora manda la lista de personas que el mozo tenía en pantalla y sólo pasan ésas; el aviso vuelve a sonar con cada persona nueva retenida); al sacar a alguien se cancela también lo que tenía a medio armar (no queda un borrador que frene la mesa); «Son de la mesa» deja a la persona aprobada aunque su pedido no salga por stock; ante la duda (persona que no está en la mesa) se retiene.
- Queda (anotado en KNOWN_ISSUES 5.31 #3): quien se suma a la mesa antes de que el mozo la confirme queda aprobado con la confirmación; con `tables.claim_same_device` apagado, «soy yo» desde otro celular toma la aprobación de esa persona; `/held` y la decisión no validan sucursal (deuda general del módulo); `GET /sessions/open` hace dos consultas más por cada mesa que espera.
- Pruebas: 12 nuevas en `mesa-confirmar-primer-pedido.test.js` (29 en total). Suite 617/617.

## 2026-12-21 — El mozo confirma el primer pedido de una mesa abierta por QR (KNOWN_ISSUES 5.31 #3 / 5.14; publicado 2026-12-21)
- Visto por el dueño: con un link de la mesa de días anteriores pudo entrar y pedir. El QR de una mesa no cambia. Opción 1 elegida: el primer pedido de una cuenta abierta por QR lo confirma el mozo.
- Migración `0019_qr_first_order_confirm.sql` (sin correr en producción): `orders.held_at`, `table_sessions.confirmed_at` y `confirmed_by`. Todas NULL, `ALGORITHM=INSTANT`, compatibles con el código viejo; el código nuevo las necesita.
- `submitOrder`: con la mesa bloqueada, si la cuenta la abrió el cliente (`opened_by_kind='guest'`), no está confirmada, no tiene nada ya en operación y el local no lo apagó (`tables.confirm_first_qr_order`, por defecto sí), el pedido del comensal **queda como borrador** con `held_at` (no va a cocina, no reserva stock, no entra en el cobro: el motor de dinero no se tocó) y suena `qr_first_order` en el salón. Si el pedido lo manda el personal, eso confirma la cuenta. Cuentas abiertas antes de este cambio con consumo: siguen directo.
- `POST /api/tables/sessions/:id/qr-opening {decision: accept|reject}` [tables:open_session] (`decideQrOpening`), con la mesa bloqueada: **accept** anota `confirmed_at`/`confirmed_by` y, después del commit, manda los retenidos por `submitOrder` (atómico e idempotente); **reject** cancela los retenidos, cierra la cuenta (ABANDONED, motivo «Rechazada por el mozo») y libera la mesa: los pases dejan de servir. Dos mozos a la vez, o confirmar y rechazar a la vez: gana uno, el otro ve «ya estaba» o 409. Ambas decisiones quedan en `audit_log` (`qr_opening_accept` / `qr_opening_reject`, con el usuario y la hora).
- `GET /sessions/open` trae `held_count`, `confirmed_at`, `opened_by_kind`; `draft_count` ya no cuenta los retenidos. «Ya pedimos todo» devuelve `held`.
- Pantallas: el cliente ve «⏳ Esperando al mozo» / «Le avisamos al mozo» (el servicio del comensal muestra el retenido como `HELD`, nunca como carrito). Salón: tarjeta «🙋 ¿Están sentados?» primero y aviso con «✅ Sí, están» / «❌ No hay nadie» (pregunta antes de rechazar). Aviso global en cualquier pantalla del personal. Configuración: «Primer pedido de una mesa abierta con el QR». Tutoriales `staff-mesas`, `admin-configuracion`, `cliente-mesa`.
- Revisado por auditor y seguridad. Corregido (4 pruebas nuevas que fallaban): **«No hay nadie» podía cerrar una mesa con consumo o saldo** salteando `SESSION_HAS_BALANCE` y el permiso de cierre forzado (ahora sólo con un primer pedido retenido, sin consumo y sin nada cobrado: si no, 409 `NOTHING_TO_REJECT`); un retenido que se agotaba al confirmar quedaba «esperando al mozo» para siempre (ahora deja de estar retenido y el cliente lo corrige; aceptar sobre una mesa ya confirmada reenvía lo que haya quedado); si el mozo mandaba otro pedido, los retenidos de los demás quedaban trabados (ahora salen todos, queda en `audit_log` con `implicit: true` y se apaga el aviso en los demás celulares); el comensal ya no puede cambiar ni cancelar lo retenido (409 `ORDER_HELD`); el rechazo reintenta si MySQL corta por deadlock; «Liberar mesa» avisa si hay un primer pedido esperando.
- Pruebas: `mesa-confirmar-primer-pedido.test.js` (17; antes 13): retenido sin cocina ni cobro; mandar dos veces no duplica; confirmar (quién y cuándo, auditado, lo siguiente directo); dos confirmaciones a la vez; rechazo (cancelado, mesa cerrada, pase inútil, 409 después); confirmar y rechazar a la vez; el cliente manda mientras el mozo confirma; abierta por el mozo / pedido del mozo; el mozo manda el retenido; cuentas con consumo y local que lo apaga; el cobro no lo toca; validación; desde afuera (sin pase 401, sin permiso 403, otra empresa 404, otra mesa no ve los pedidos). En 27 archivos de pruebas viejas, sus empresas de prueba tienen la confirmación apagada (no es lo que prueban); no se borró ni debilitó ninguna aserción. Suite 605/605.

## 2026-12-18 — Tope de personas por mesa (KNOWN_ISSUES 5.31 #1, paso 1; publicado 2026-12-21)
- Pedido y aprobado por el dueño (con la migración): cada mesa tiene un tope de personas que entran por QR, para que nadie de afuera llene la mesa ni la base.
- Migración `0018_table_sessions_max_people.sql`: `table_sessions.max_people` TINYINT NULL (`ALGORITHM=INSTANT`, compatible con el código viejo). Tope = `max_people` o, si es NULL, `tables.seats` («Lugares»).
- `startSession` (QR) y `addGuestParticipant` responden 409 `TABLE_FULL` con la mesa llena (cuenta a los activos, `left_at IS NULL`). No bloquea al que vuelve con su llave ni a quien confirma «soy yo», ni a la primera persona, ni al personal. Deja el aviso `waiter_called` con `full: true` y `max` (en memoria, como los llamados; suena como mucho cada 10 min por cuenta).
- `PUT /api/tables/sessions/:id/people {maxPeople 1..99}` [tables:open_session]: «+ Sumar 1 lugar» / «Personas para hoy…». Vale sólo para esa cuenta (la próxima vuelve a los lugares), no baja de los presentes (409 `PEOPLE_BELOW_PRESENT`), no cuenta como actividad y apaga el aviso de mesa llena. `GET /sessions/open` trae `people_max`, `max_people` y `seats`.
- Comensal: con la mesa llena ve «Ya le avisamos al mozo · La mesa está completa» y el celular reintenta solo cada 10 s (la misma espera de la cuenta colgada). Salón: «👥 3 de 4» en tarjeta y detalle, «+ Sumar 1 lugar», «Personas para hoy…», aviso «Mesa X completa: alguien quiere sumarse» (banner y ventana con «+ Sumar 1 lugar»). Mesas y QR: «Lugares» editable. Tutoriales `staff-mesas` y `admin-mesas`.
- Pruebas: `mesa-tope-personas.test.js` (7). Seis archivos de pruebas viejas sentaban 3 o más personas en mesas de 2 lugares (por defecto): sus mesas ahora tienen 8 lugares; no se borró ni desactivó ninguna. Suite 583/583 (588/588 con los arreglos de la revisión).
- Revisado por el auditor. Corregido (5 pruebas nuevas, 12 en total): los de la mesa ya no ven el aviso de mesa llena como «Ya llamaste al mozo» y su llamado real lo reemplaza; «Ya voy» sobre ese aviso no deja al que espera 10 min sin volver a sonar; «+ Sumar 1 lugar» manda `{add: 1}` (suma sobre el tope actual; un aviso viejo no baja lo que subió otro mozo) y apaga el aviso en todos los celulares (`waiter_call_cleared`); el aviso de cuenta colgada reemplaza al de mesa llena; el alta desde el celular y el cambio de tope bloquean la mesa como la entrada por QR; el cambio de tope queda auditado (`set_people`). Comprobado: quien vuelve con su llave entra con la mesa llena; otra empresa no puede cambiar el tope.
- Queda así (anotado): al cambiar de mesa, si el mozo no fijó «personas para hoy», el tope pasa a ser los lugares de la mesa nueva; quien perdió su llave y entra desde otro celular ocupa un lugar nuevo («Ana 2») y puede tener que esperar al mozo. Publicar el frontend antes que el backend (DEPLOY.md).
- **Ojo al publicar:** las mesas cargadas sin lugares quedaron con 2 (el valor por defecto). Revisar «Lugares» en Mesas y QR antes de abrir, o el tercero de cada mesa va a tener que esperar al mozo.
- Pendiente del 5.31 #1: tope de ítems por pedido sin mandar, límite de pedidos más estricto para el QR, Turnstile, `/health/db`. Paso 2 aprobado: juntar mesas en una sola cuenta.
- Caída del 2026-12-18 (los dos backends del dueño en Render, pedidoscofee y asistencia, quedaron colgados hasta reiniciarlos): falla de Render «Free services not spinning up and delayed deploys for new free services» (status.render.com, Free Tier en todas las regiones, abierta desde 17:31 UTC). No fue nuestro código: el arranque de los logs es normal.

## 2026-12-18 — Librerías: arreglo seguro de vulnerabilidades (rama `feat/ola1-ux`)
- Render avisaba «21 vulnerabilities» en `npm install`. `npm audit fix` (sin --force): sólo `backend/package-lock.json`, versiones compatibles. Quedan 13 (0 críticas, 2 altas, 11 moderadas); se fueron proxy-addr y websocket-driver (críticas), body-parser, @grpc/grpc-js y brace-expansion (altas), qs, semver, fast-xml-parser. Suite 576/576.
- Pendientes (actualizaciones mayores, ver KNOWN_ISSUES 5.30): zod 3→4, geoip-lite 1→2, firebase-admin 13→14.

## 2026-12-18 — Un pedido sin mandar ya no se pierde al cerrarse la mesa sola; cartel «sin conexión» (rama `feat/ola1-ux`)
- Hallado al revisar el recorrido de cobro (prueba que fallaba): mesa paga con un pedido SIN MANDAR → a los 30 min sin movimiento (o al instante con `tables.close_when_paid`) se cerraba sola y ese pedido quedaba perdido. Ahora `housekeepingFacts` trae `draftsPending` (borradores con algo cargado) y `decideAutoFinish` no cierra: ni al saldar ni por inactividad; sí pasado el cierre del día o, sin cierre del día, a las `stale_hours` (un borrador olvidado no traba la mesa para siempre). Sólo para mesas con consumo: un carrito abandonado sin consumo se libera a los 60 min como siempre. Cuenta también REJECTED_STOCK (editable como borrador), igual que `draft_count`. No toca cobros.
- Revisado por el auditor. Corregido además: la tarjeta «sin conexión» sigue visible mientras reintenta; `permissionGuard` deja pasar si el servidor no responde (antes decía «Te falta el permiso»); al reconectar desde Inicio va a la pantalla de trabajo de cada uno.
- Visto por el dueño: con Render sin despertar (falla del plan gratis de Render, 2026-12-18), /admin quedaba vacío («Hola, .» sin menú). El shell muestra «📡 No hay conexión con el servidor» con «🔄 Reintentar» cuando no se pudo cargar el perfil. Tutorial `admin-inicio` actualizado.

## 2026-12-17 — «Pagada» ya no esconde lo que falta (rama `feat/ola1-ux`)
- Visto por el dueño: cobró en Caja con un pedido en cocina y la mesa decía sólo «Pagada» aunque quedaba un café. Comprobado con 2 pruebas (`recorrido-huecos.test.js`): la plata está bien (lo que está en cocina entra en el cobro; lo **sin mandar** —borrador— no entra y, al mandarlo, la mesa vuelve a PARTIALLY_PAID). El problema era de pantalla.
- `GET /api/tables/sessions/open` suma `kitchen_count` (pedidos mandados sin terminar: SUBMITTED, VALIDATING_STOCK, CONFIRMED, QUEUED, PREPARING, CANCEL_REQUESTED) y `draft_count` (borradores con algo cargado). Sólo lectura; campos nuevos, los demás no cambian. Sin migración ni motor de dinero.
- Salón: la tarjeta y la lista dicen «✅ Pagado · 🍳 1 en cocina / ✏️ 1 sin mandar». Detalle de la mesa simplificado: arriba «Falta cobrar $ X» grande (o «✅ Todo pagado») y lo que falta entregar; después los botones principales (+ Nuevo pedido, 💳 Cobrar en Caja si debe, ✅ Liberar mesa); «📋 Qué pidió cada uno» y «⋯ Más opciones» (QR, cambiar de mesa, cerrar, cierre forzado) plegados. Si hay algo sin mandar, aviso y el detalle por persona se abre solo.
- Caja: aviso «Hay N pedidos sin mandar: no entran en este cobro» y nota de lo que está en cocina; al cobrar se relee la lista para que el aviso esté al día.
- Tutoriales `staff-mesas` y `admin-caja` actualizados.
- Revisado por el auditor. Corregido: un pedido recién mandado (QUEUED, la cocina todavía no lo tocó) no contaba como «en cocina» (prueba que fallaba, ahora pasa); con la mesa paga sigue el atajo «💳 Ver pagos en Caja» en Más opciones; «Qué pidió cada uno» ya no se cierra solo al mandar el borrador.
- «✅ Liberar mesa» (y «Cerrar mesa») pregunta antes si queda algo en cocina, listo sin entregar o sin mandar (el servidor sólo frenaba por saldo). Pruebas nuevas: café mandado con la cocina sin ningún clic (QUEUED) se cobra, se ve «en cocina» y la mesa no se libera sola; mesa paga con café SIN MANDAR y sin movimiento se libera sola y el café queda perdido (comportamiento actual, anotado en KNOWN_ISSUES 5.29).

## 2026-12-17 — Salón en tarjetas (rama `feat/ola1-ux`)
- Paso 1 de `docs/DISENO_MESAS.md`, recomendado por ux-ui y arquitecto. Sólo frontend (`staff/staff-tables.ts`), sin backend ni migración: suma `GET /api/tables` a lo que ya pedía.
- Vista **▦ Tarjetas** (por defecto; se recuerda en el celular, `pc.salon.view`) y **☰ Lista** (la de siempre). Tarjetas: todas las mesas, también las libres; «Necesitan algo» arriba (🙋 te llama / quiere entrar, ⚠ colgada, 🧾 pide la cuenta, 🍽️ N listos), el resto por zona (`tables.zone`), ordenado por código. Un color por mesa con ícono y palabra; la que te llama late suave (salvo «reducir movimiento»). Tocar una ocupada abre el detalle de siempre en un panel; una libre pregunta «¿Abrir esta mesa?» y abre y pasa a cargar. Leyenda plegada. Título «Salón». Tutorial staff-mesas.
- Revisado por el auditor. Corregido: ocupada/libre sale sólo de las cuentas abiertas (`table_id`), así una mesa recién cambiada no aparece dos veces; se descartan respuestas de la sucursal anterior; la lista de mesas se pide al entrar, al cambiar de sucursal o de vista y al abrir una mesa (no con cada evento en vivo); selector con `aria-pressed`; error de carga distinto de «no hay mesas». La prueba de «Los mismos» por HTTP ahora verifica que renueve la actividad.

## 2026-12-17 — Pruebas de los caminos que faltaban (rama `feat/ola1-ux`)
- Orden del arquitecto, aprobado por el dueño: primero la red de pruebas. `backend/test/recorrido-huecos.test.js` (5): propina en mesa (se guarda en el pago, no cambia saldo ni pagado; negativa rechazada), para llevar (cocina → listo → entregado por mostrador → cobrado con propina), nota y variante hasta el ticket de cocina y extras con su precio (y extra que no corresponde rechazado), producto no disponible en la sucursal (409) o inactivo (422) sin tocar el pedido, «Los mismos» por HTTP (403 sin permiso, 404 otra empresa, 409 cerrada). Sin cambios de código. 569/569.

## 2026-12-17 — «📋 Pedidos» rediseñada (rama `feat/ola1-ux`)
- Pedido del dueño («mejorar el ux ui de pedidos»), según la revisión ux-ui (P1–P9, P11, P12). Sólo frontend.
- Una tarjeta **por mesa** (antes una por pedido: la misma mesa con varios montos), con «N pedidos», lo que suma, quiénes pidieron, el mozo, los estados sin repetir («🍳 Preparando ×2») y los productos. Mostrador: «Mostrador #xxxxx».
- 3 pestañas grandes: **Ahora** (armando, en cocina, listo), **Falta cobrar** (entregado sin cobrar), **Terminados** (cobrado o cancelado). Abre en la que tiene algo. Filtros plegados en «🔎 Ver: Todo ▼» (con «Ver todo» si hay uno activo).
- Lo que más espera arriba, con borde y aviso amarillo/rojo: listo hace 3/7 min, en cocina hace 10/20 min (usa `ready_at`, que ya venía).
- El detalle de la mesa se abre **para mirar** (`SessionOrderDetail` con `readOnly`): «Falta cobrar $ X» grande (o «✅ Todo pagado»); cancelar, quitar, agregar y sacar personas van detrás de «✏️ Corregir algo de esta mesa». Salón no cambia.
- Ancho máximo en la compu, `aria-pressed` en los filtros. Tutorial `admin-pedidos` reescrito.
- Revisado por el auditor. Corregido: la pestaña se elige sola sólo al entrar (no salta con cada recarga); lo cancelado no suma (si todo está cancelado, el monto va tachado); «Pidieron cancelar» queda en «Ahora»; la misma mesa con dos cuentas en el día dice «(otra cuenta)»; sin fecha no muestra espera; se sacó el `aria-live` de toda la lista. Queda en KNOWN_ISSUES 5.27.

## 2026-12-17 — Anotar o cambiar el mozo ya no cuenta como actividad de la mesa (rama `feat/ola1-ux`)
- Encontrado por el agente qa al recorrer el pedido de principio a fin y reproducido con una prueba: en una mesa colgada sin mozo, si alguien del grupo viejo tocaba «Llamar al mozo» y el mozo «Ya voy», `claimWaiterIfEmpty` movía `last_activity_at` (ON UPDATE de la columna) y el cliente nuevo que esperaba entraba a la cuenta vieja sin que el mozo eligiera. `claimWaiterIfEmpty` y `assignWaiter` ahora dejan `last_activity_at` como estaba.
- Pruebas nuevas en `tables-housekeeping.test.js` (3): el caso de arriba; «Gente nueva» con cierre forzado → cuenta nueva y limpia; cobrada sin liberar → el que espera no entra, al liberar → cuenta nueva.
- Análisis sin implementar: matriz completa del recorrido del pedido (huecos de prueba en KNOWN_ISSUES 5.26) y diseño de la distribución de mesas en `docs/DISENO_MESAS.md`.

## 2026-12-17 — Mesa colgada: el mozo elige primero «los mismos» o «gente nueva» (rama `feat/ola1-ux`)
- Visto por el dueño: con el aviso del QR, «Ya voy» dejaba entrar al cliente nuevo a la cuenta vieja. Causa: «Ya voy» anota al mozo de la mesa y `table_sessions.last_activity_at` tiene `ON UPDATE CURRENT_TIMESTAMP`, así que contaba como movimiento y la cuenta dejaba de estar colgada. Ahora, si el llamado es el aviso del QR, «Ya voy» no anota mozo. Prueba que lo reproducía en `tables-housekeeping.test.js`.
- El aviso ya no ofrece «Ya voy»: dice «Mesa N: alguien quiere entrar» con «👉 Ver la mesa», que abre Salón con esa mesa (`/staff/mesas?sesion=ID`). En la mesa: «¿Quién está sentado ahora?» → «👥 Los mismos, siguen consumiendo» (reactiva y apaga el aviso) o «🆕 Gente nueva» (indica cobrar en Caja y liberar, o Cierre forzado). `waiter_call.newGuest` en `/sessions/open` y en el evento `waiter_called`. Tutorial de Salón actualizado.
- Revisado por el auditor. Corregido: mientras haya alguien esperando (aviso del QR), `startSession` lo sigue frenando aunque la cuenta deje de estar colgada (se cobró completa, se cargó un pedido, un pago parcial): entra recién con «Los mismos» o cuando se libera/cierra la cuenta vieja; «Ya voy» no apaga ese aviso (sólo la elección); «Ver la mesa» cambia de sucursal si hace falta y limpia la URL; la elección se muestra también si la mesa ya no figura colgada.

## 2026-12-17 — Mesa colgada: el cliente no queda trabado y el mozo se entera (rama `feat/ola1-ux`)
- Pedido del dueño: al escanear una mesa con «cuenta anterior sin cerrar» el cliente quedaba con el cartel y sin poder hacer nada, y nadie se enteraba. Ahora `startSession` (SESSION_STALE) deja un «Mesa N te llama · Cliente nuevo por QR: la cuenta anterior sigue abierta» en Salón (mismo aviso y sonido que «Llamar al mozo», en memoria; suena como mucho una vez cada 10 min por cuenta). El celular muestra «🙋 Ya le avisamos al mozo», botón «🔄 Probar de nuevo» y reintenta solo cada 10 s (hasta 15 min): entra apenas el mozo toca «Sigue ocupada» (misma gente) o cobra/cierra la cuenta vieja (gente nueva). Sin cambios de base ni de dinero.
- Prueba ampliada en `tables-housekeeping.test.js`. Tutorial de Salón (staff-mesas) explica qué hacer.
- Revisado por el auditor. Corregido: un corte de red o error del servidor no saca al cliente de la espera; a los 15 min el texto pasa a «tocá Probar de nuevo»; el aviso es sólo para el personal (el grupo viejo no lo ve y su «Llamar al mozo» lo reemplaza y suena); si falla armar el aviso, el cliente igual recibe la espera.

## 2026-12-17 — El cartel «ya está en la cocina» se cierra solo (rama `feat/ola1-ux`; publicado 2026-12-17)
- Pedido del dueño: el cartel quedaba fijo aunque la cocina ya lo preparaba. Ahora se cierra solo a los 4 s (o tocando afuera, o «Entendido»); si en ese tiempo el pedido pasa a preparación/listo, cambia a «👨‍🍳 Ya lo están preparando» y se cierra 3 s después. Después guía la barra de abajo. Sólo frontend (`send-sheet.ts`, `order-panel.ts`). Tutorial del comensal actualizado.

## 2026-12-17 — «📋 Pedidos de hoy» para el dueño (rama `feat/ola1-ux`; publicado 2026-12-17)
- Pedido del dueño: «como administrador no me es fácil encontrar y ver los pedidos» (no había una vista única). Pantalla nueva `/admin/pedidos` (primera de «Trabajo» en el menú y acceso en Inicio): todo lo de HOY (medianoche en la hora de la sucursal), de mesas y mostrador, por pestañas con cantidad: Sin mandar · En cocina · Listos · Entregados · Pagados; filtros Todo/Mesas/Mostrador y por mozo; cada fila «Mesa 4 · Juan · pidió Ana · hace 12 min · $ 8.400» y los productos; tocarla abre el detalle de la mesa (pagos, quién entregó).
- `GET /api/orders/today?branchId=` [orders:view] (resumen sin borradores vacíos, máx. 500, con productos en una sola consulta). El aviso «Ver pedidos» lleva a esta pantalla a quien entra a Administración.
- Pruebas: 1 en `para-entregar.test.js`. Tutorial `admin-pedidos`.
- Revisado por el auditor. Corregido: manda el estado de la operación (un pedido cobrado que sigue en cocina o listo se ve ahí con «✓ Cobrado»; «Pagados» = entregado y cobrado); pestaña «Cancelados» (incluye sin stock); recarga sólo con eventos de pedidos/cocina/mesas/pagos; no se pisa al cambiar de sucursal; el detalle aclara «Toda la mesa»; sucursal borrada = 404; prueba de otra empresa. Queda (KNOWN_ISSUES): sin índice por fecha (migración futura), corte a 500 sin aviso.

## 2026-12-17 — Comensal guiado de la mano (rama `feat/ola1-ux`; publicado 2026-12-17)
- Pedido del dueño («como un guía de turismo, discreto pero inequívoco»), según el recorrido del agente ux-ui:
- **Aviso «🍽️ Tu pedido está listo, ya te lo traen»** (4 s, vibración y sonido si está en 🔔) cuando un pedido propio pasa a Listo; antes la app lo prometía y no avisaba.
- **La barra de abajo guía**: «Tocá + en lo que quieras» → «🛒 2 · $ … Mandar pedido» → «👨‍🍳 Preparando tu pedido» → «🍽️ ¡Listo! Ya te lo traen» → «🧾 Falta pagar $ …» (ya no pide pagar apenas se manda).
- «🧾 Pedir la cuenta» aparece recién cuando hay algo pedido. Estados en palabras simples (Sin mandar, Recibido, 👨‍🍳 Preparando, 🍽️ Listo ya te lo traen, ✅ En tu mesa) y sin el número interno del pedido.
- Errores donde se mira: aviso rojo abajo si no se pudo agregar o quitar («… Probá de nuevo»); antes quitar fallaba sin avisar.
- Sólo pantalla. Tutorial del comensal.

## 2026-12-17 — Respuesta al agregar y al mandar (rama `feat/ola1-ux`; publicado 2026-12-17)
- Ajuste (el dueño no veía la animación): aviso verde «✓ Agregaste …» arriba de la barra durante 1,6 s en todo agregado (también desde la ficha del producto o con «reducir movimiento»); salto de la barra más notorio.
- Pedido del dueño: al agregar un producto, el «+» se vuelve ✓ verde con un saltito, la barra del pedido salta y el celular vibra corto (Android). Al mandar el pedido: vibración doble y el 👍 aparece con animación. Sonido suave sólo si el cliente lo prende con 🔕/🔔 arriba (apagado por defecto; se recuerda en el celular). Sin archivos de audio (Web Audio). Respeta «reducir movimiento». El lector de pantalla dice «Agregaste …» / «Tu pedido se mandó a la cocina».
- `core/guest-feedback.ts` nuevo; `order-panel.ts`, `send-sheet.ts`, `table-session.ts` (botón 🔕 y encabezado que pasa a dos renglones en celulares angostos). Tutorial del comensal. Sólo pantalla.

## 2026-12-11 — El mozo muestra el QR de la mesa (rama `feat/ola1-ux`; publicado 2026-12-12)
- Salón: al tocar una mesa, «📱 Mostrar QR de la mesa» (QR grande para que el cliente lo escanee del celular del mozo). `GET /api/tables/:id/qr` [tables:view] → `{ qr_token, mode }`.
- Setting `tables.qr_mode`: 'print' (por defecto: QR impreso fijo, el mozo sólo lo muestra) | 'show' (lo muestra el mozo: también puede «Cambiar QR»; `POST /:id/qr/rotate` acepta tables:open_session en ese modo, si no sigue pidiendo tables:manage).
- Pruebas: 1 en `para-entregar.test.js`. Tutorial staff-mesas.

## 2026-12-11 — «Para entregar» paso 2: quién entregó, Salón y Cocina (rama `feat/ola1-ux`; publicado 2026-12-11)
- Quién entregó: toda entrega (Cocina, «Ya lo llevo», lista, mostrador) queda en la auditoría con quién y desde dónde (`advanceTicket` escribe `deliver` con `by`; antes Cocina no dejaba registro). `GET /api/kitchen/delivered?branchId=|sessionId=` (últimas 24 h, con `delivered_by`).
- «Para entregar» suma **Entregados hoy** (plegado): hora · mesa o mostrador · qué · «llevó Juan»; respeta las vistas y el mozo elegido.
- Detalle de la mesa (Salón y Mesas): «✅ Entregado 21:40 · Juan» en cada pedido.
- Salón: cada mesa con algo listo muestra «🍽️ N listos» (lleva a la lista); `listOpenSessions` suma `ready_count`.
- Cocina: franja «Listo, esperando mozo (N)»: Mesa 4 · 8 min · Juan / SIN MOZO (rojo a los 7 min).
- Pruebas: 2 más en `para-entregar.test.js`. Tutorial staff-entregar.

- Revisado por el auditor (sin graves); corregido: «marcó Cocina (Ana)» cuando lo marcó Cocina (no «llevó»); «N listos» usa los mismos filtros que la lista; el badge ya no es un link dentro de un botón; `?sessionId=` inválido da 422; «Entregados hoy» se recarga sólo al abrirla o cuando algo se entrega; tutoriales de Cocina, Salón y Mesas.
## 2026-12-11 — «🍽️ Para entregar»: lista de lo listo con el mozo a cargo (rama `feat/ola1-ux`; publicado 2026-12-11)
- Pedido del dueño: un pedido listo se perdía si se tocaba «Después» (el aviso vivía sólo en el celular). Ahora hay una pantalla **Para entregar** (`/staff/entregar`, menú del personal y de administración) que sale siempre del servidor: todo lo LISTO y no entregado, de mesas y de mostrador, con mesa, qué es, estación, hace cuánto (verde / amarillo 3 min / rojo 7 min), mozo a cargo («Sin mozo» en rojo) y quién pidió. Vistas: Todo, Mesas, Mostrador, Mías y un mozo en particular (o «Sin mozo»).
- Acciones: «👍 Ya lo llevo» (mesa: entrega del mozo; mostrador: quien puede avanzar tickets), «Tomo yo» (`POST /api/tables/sessions/:id/claim` [tables:open_session]; si la mesa ya tiene otro mozo, 409 salvo el setting `tables.waiters_can_reassign`) y «Cambiar mozo» (`PUT /sessions/:id/waiter`: encargado/dueño con tables:assign_waiter, o mozos si el setting lo permite; ahora valida que el mozo sea un usuario activo de la empresa).
- `GET /api/kitchen/to-deliver` [kitchen:view, tables:view u orders:view]; `GET /api/tables/staff` [tables:view] (personal para elegir mozo).
- Aviso con sonido: primero al mozo de la mesa; a los 3 min sin entregar le suena a todos los del salón (el shell revisa cada minuto contra el servidor). El cartel suma «Ver lista». «Después» ya no pierde nada: el pedido sigue en la lista.
- Cocina: el botón de avanzar sólo aparece a quien tiene `kitchen:advance_ticket` (el mozo veía «Entregar» y el servidor se lo rechazaba).
- Pruebas: `para-entregar.test.js` (5). Tutorial nuevo `staff-entregar`.

- Revisado por auditor y seguridad. Decisiones del dueño aplicadas: (1) pasados 3 min de listo, cualquier mozo lo marca entregado (`deliverReadyTicket`, queda auditado quién); antes de eso, 409 OTHER_WAITER; (2) mostrador: `POST /api/kitchen/tickets/:id/deliver-counter` — por defecto mozos, caja y cocina; con `kitchen.counter_deliver_staff = false`, sólo quien avanza tickets. Además: si «Ya lo llevo» falla, el aviso vuelve con el motivo (antes se perdía en silencio); la lista sólo trae mesas abiertas y lo de las últimas 12 h; «Tomo yo» atómico y sólo en mesas sin mozo; el setting de pasarse mesas se lee en la sucursal de la mesa; sin prefijo del email como nombre («Usuario N»); la ruta acepta tables:view, kitchen:view u orders:view (guard con `anyPermission`); el shell limpia su intervalo. 3 pruebas más.
## 2026-12-11 — Horas en pantalla en la zona de la sucursal (rama `feat/ola1-ux`; publicado 2026-12-11)
- Reportado por el dueño: Caja mostraba la actividad 3 h adelantada. Causa (HECHO): la base guarda en UTC y manda 'YYYY-MM-DD HH:MM:SS' sin zona; la pantalla lo leía como hora local. Afectaba todas las fechas con `| fecha` (Caja, Pagos, Stock, Clientes, Fiscal) y los minutos transcurridos (Cocina siempre marcaba 0 min y nunca se ponía en rojo; mesas abiertas; «hace X min»).
- Arreglo sólo de pantalla: `labels.ts parseServerDate` lee esas fechas como UTC y `fecha` las muestra en la zona de la sucursal del usuario (`/api/platform/users/me` suma `timeZone`: la de su sucursal o la primera de la empresa; sin zona válida, la del equipo). Sirve para locales en otros países (cada sucursal tiene su `timezone`).
- Pruebas: `zona-horaria-me.test.js` (2); conversión verificada con script (UTC 18:38 → AR 15:38, Madrid 19:38).

- Revisado por el auditor (sin críticos ni altos). Para no depender de la configuración del servidor MySQL, cada conexión del pool hace `SET time_zone = '+00:00'` (`backend/src/db.js`; con producción ya en UTC no cambia nada). El superadmin recarga su perfil al elegir empresa (zona de esa empresa).
## 2026-12-11 — Envío individual por defecto y estado de la mesa (rama `feat/ola1-ux`; publicado 2026-12-11)
- Pedido del dueño: por defecto «Ya pedimos todo» manda sólo lo de quien lo toca (botón «✅ Confirmar y enviar mi pedido»); lo de toda la mesa lo cierra el mozo con su botón. Setting `orders.guest_send_scope` ('own' por defecto | 'table' = como antes, manda lo de todos).
- En modo grupal, si alguien todavía está eligiendo, en vez del aviso del navegador aparece «Todavía están eligiendo: Marta. ¿Qué hacemos?» con «Mandar lo que ya está», «Esperar» y «Que lo cierre el mozo» (llama al mozo). Si algún pedido no salió, se muestra a quién.
- «Mis pedidos» muestra cómo va la mesa: «✅ Ana · ya pidió», «⏳ Marta · está eligiendo», «Beto · todavía nada» (`GET /api/session/orders` suma `sendScope` y `tableStatus`).
- Seguridad: con el envío individual, alguien de afuera (foto del QR) ya no manda lo que otros arman. La prueba de ese riesgo pasa a verificar la protección.
- Pruebas: 3 nuevas + 1 invertida en `mesa-acceso-qr-suplantacion.test.js`. Tutorial del comensal.
- Nota: un corte de la sesión dejó vacío `order-panel.ts` (todo en ceros); se restauró del último commit y se reaplicaron los cambios.

## 2026-12-11 — Seguridad 5.14 (paso 3): aviso «Se sumó Juan» con «No lo conozco» (rama `feat/ola1-ux`; publicado 2026-12-11)
- Cuando entra alguien nuevo a la mesa (no quien vuelve con su llave), los demás ven «👋 Se sumó Juan a la mesa.» con «Ok» y «No lo conozco». «No lo conozco» (`POST /api/session/participants/:publicId/report`) avisa al personal con sonido: «🚨 Mesa 5: no conocen a Juan · Avisó Ana», y el mozo lo saca con «quitar de la mesa» si no es del grupo. Un aviso por persona (en memoria). No funciona sobre otra mesa ni sobre uno mismo.
- Evento `participant_joined` suma `participantPublicId` y `notice`; evento nuevo `unknown_guest` (tema tables). Setting `tables.join_notice` (default true). `http/sse.js` suma `_tap` sólo para pruebas.
- Pruebas: 4 nuevas en `mesa-acceso-qr-suplantacion.test.js`. Tutoriales cliente-mesa y staff-mesas.
- Revisado por auditor y seguridad (sin críticos ni altos). Corregido: tope de 3 avisos por mesa y por persona que avisa (2 h) y tope de memoria; el aviso se marca recién después de enviarlo; el cartel del personal no se repite y se borra al cerrarse la mesa; en el celular, el aviso se va si esa persona ya no está; si el setting no se puede leer, se avisa igual.

## 2026-12-11 — Seguridad 5.14 (paso 2): quitar de la mesa sólo a quien no pidió (rama `feat/ola1-ux`; publicado 2026-12-11)
- Un comensal sólo puede sacar de la mesa a quien todavía no pidió nada (un borrador vacío no cuenta). Si ya pidió: 409 `HAS_ORDERS` «Ana ya pidió. Si hay que sacarla de la mesa, pedile al mozo.» Así alguien de afuera (foto del QR) no saca a quien está comiendo. Setting `tables.guest_remove_only_without_orders` (default true). `tables.repository.participantHasOrders`.
- La regla va en el mismo UPDATE (no se cuela un primer producto entre el chequeo y la baja); quien ya se había ido devuelve `{removed:false}` como antes.
- Personal: nuevo `POST /api/tables/sessions/:id/participants/:publicId/remove` [tables:open_session], auditado (`remove_participant`); en el detalle de la mesa (Salón y Mesas) aparece «quitar de la mesa» al lado de cada cliente, también de quien entró y todavía no pidió («En la mesa, sin pedir todavía»). Lo que pidió queda en la cuenta. Con la mesa cerrada: 409. Revisado por auditor y seguridad (sin críticos ni altos); prueba HTTP de permisos (403 sólo con ver el salón, 404 otra empresa). Tutoriales staff-mesas, admin-mesas y cliente-mesa.
- Arreglo de paso: «Anotar a alguien sin celular» ya no se traga el error (con un nombre repetido ahora avisa).
- Contrato: `session-closed-guard.test.js` («quitado de la mesa…») ahora saca a Beto (que ya pidió) por el personal; la prueba sigue verificando que su pase deja de servir.
- Pruebas: 3 nuevas en `mesa-acceso-qr-suplantacion.test.js`. Tutorial del comensal.

## 2026-12-11 — Seguridad 5.15: «soy yo» sólo desde el mismo celular (rama `feat/ola1-ux`; publicado 2026-12-11)
- Pedido del dueño: sin registro ni pasos que traben pedir. Al entrar a la mesa el servidor le da al celular una llave firmada (`issueClaimKey`, JWT `table-claim`, vence a las 12 h o el ttl del pase) que el celular guarda (`pc.claim.<qr>`, no se borra al vencer el acceso por inactividad). «Sí, soy yo» recupera a la persona sólo con esa llave. Desde otro celular, con un nombre que ya está, se entra como persona nueva («Ana 2»; con nombres automáticos, la siguiente «Persona N») y no se ve ni toca lo de la otra.
- Aviso al comensal: «Ya había alguien con ese nombre… entraste como Ana 2», con cambio de nombre en el momento (`PATCH /api/session/me`, no deja tomar un nombre activo).
- Setting `tables.claim_same_device` (default true) para apagarlo por local. Sin migraciones.
- Pruebas: `mesa-acceso-qr-suplantacion.test.js` (los «RIESGO CONFIRMADO» de suplantación pasan a probar la protección: 6 pruebas nuevas). Contrato cambiado a pedido del dueño: 3 pruebas existentes de «soy yo» (`session-guest-idle`, `session-no-name`, `tables-qr`) ahora presentan la llave del mismo celular.
- Tutorial del comensal actualizado.
- Revisado por auditor y seguridad (sin críticos ni altos). Corregido: el celular guarda sus llaves en una lista (`pc.claims`, las 10 últimas) y las manda siempre → vuelve a ser la misma persona aunque entre por el QR o por la invitación, o se haya cambiado el nombre (sin preguntar); nombres normalizados (sin caracteres invisibles); ya no se acepta `nickname` al entrar; anotar a alguien sin celular con un nombre que ya está da 409; cambiarse el nombre bloquea la mesa (no quedan dos iguales), borra el apodo y deja rastro en el log; "Ana 2" con nombres largos entra en 60 letras; mesa cerrada al cambiar el nombre lleva a la pantalla de mesa cerrada. 7 pruebas más. Suite 533/533 (con 1 conexión 531 + 2 salteadas).

## 2026-12-10 — «🧾 Pedir la cuenta» (Fase 1 del análisis; rama `feat/ola1-ux`; publicado 2026-12-10)
- Comensal: botón «🧾 Pedir la cuenta» debajo de «🙋 Llamar al mozo» (no aparece si la mesa ya está paga). Después: «Ya pediste la cuenta. En un momento te atienden.» y, cuando el personal la atiende, «Ya vienen con la cuenta.». Si falla: «No pudimos pedir la cuenta. Probá de nuevo…». Funciona aunque el acceso haya vencido por inactividad.
- Personal: aviso con sonido «🧾 Mesa X pide la cuenta» (después de llamados y platos listos), con «Voy a cobrar» (si puede cobrar: la marca atendida y abre Caja), «Ya voy» (mozo) y «Después» (vuelve en 90 s). En Mesas: «🧾 Pide la cuenta» / «🧾 Cuenta en camino».
- Aviso «listo para llevar»: suma «Después» (vuelve en 90 s; antes sólo se cerraba con «Ya lo llevo»).
- Backend: `tables/billRequests.js` (en memoria, separado de waiterCalls), `POST/DELETE /api/session/request-bill`, `POST /api/tables/sessions/:id/bill-request/ack` [tables:open_session o payments:charge; no asigna mozo]; campos `billRequest` (GET /api/session) y `bill_request` (mesas abiertas); eventos `bill_requested`, `bill_request_acked`, `bill_request_cancelled` (tables) y `bill_request` (session). Excepción de inactividad con lista exacta (`IDLE_EXEMPT`). No cobra, no crea pagos, no cambia estado ni montos de la mesa (nunca BILL_REQUESTED).
- Revisado por auditor y seguridad (sin críticos ni altos). Corregido: con la mesa paga el pedido de cuenta deja de mostrarse; atendida hace más de 5 min vuelve el botón (el servidor la acepta pasado 1 min); el aviso suena sólo a quien puede atenderla (tables:open_session o payments:charge); limpieza de memoria; queda en el log quién la atendió (sólo id).
- Pruebas: `pedir-cuenta.test.js` (11). Tutoriales cliente-mesa y staff-mesas.

## 2026-12-10 — Falla 5.13 arreglada: agregar/sacar mientras se manda a cocina (rama `feat/ola1-ux`; publicado 2026-12-10; motor de dinero, autorizado por el dueño)
- `orders.service.js`: nueva `lockEditableOrder` — `addItem`, `updateItem` y `removeItem` vuelven a mirar el estado con la mesa y el pedido BLOQUEADOS (mesa → pedido). Si el pedido se mandó recién: el comensal recibe el 409 de siempre; el personal "se acaba de enviar a cocina… probá de nuevo"; si se canceló, "se canceló recién". `updateItem` relee la cantidad adentro.
- `submitOrder`: la cuenta (`session_id`) se lee antes de la transacción; la primera lectura común ocurre con mesa y pedido ya bloqueados, así el envío ve los productos al día.
- `cancelOrder`: bloquea mesa → pedido (antes al revés): se van los ciclos cancelar↔enviar y cancelar↔cobrar. `lockSession` sin exigir mesa abierta (cancelar en mesa cerrada sigue).
- Reintento único ante deadlock (`retryOnDeadlock`) en enviar, agregar, cambiar y sacar; auditoría y avisos corren una sola vez, después del intento que se guardó.
- Pruebas: `mesa-carrera-envio.test.js` pasa de 2+3 `todo` a 11 normales (escenarios 1, 1b, 2, 3 con carrera real, choques en enviar/agregar/cambiar/sacar, personal sin duplicar ticket/stock/auditoría, mostrador). Suite 507/507 y con 1 conexión 506 + 1 salteada.
- Revisado por auditor y seguridad (independientes): sin críticos/altos/medios de seguridad; corregido lo marcado (mensajes por estado/actor, prueba de carrera real, cobertura de reintentos, comentario de kitchen.service.js).

## 2026-12-10 — Fase 0 de pedidos de mesa: pruebas de diagnóstico (rama `feat/ola1-ux`; sin publicar, sólo pruebas)
- Autorizado por el dueño: sólo pruebas, sin tocar código de producción. Análisis previo en `docs/analisis-mejoras-pedidos-mesa.md` (10 rondas).
- `backend/test/mesa-carrera-envio.test.js` (T 998430): 2 controles (pasan) y 3 pruebas de la carrera agregar/sacar vs. enviar, marcadas `todo` porque hoy FALLAN (reproducidas sin azar): (1) el comensal agrega mientras el mozo manda todo → el producto queda en un pedido ya en cocina SIN línea de cocina, sin descontar stock, y "mi parte" lo cobra (1500 vs 1000 en cocina); (1b) el comensal saca un producto mientras se manda → se borra de un pedido ya en cocina, cocina pierde la línea sin aviso y el stock queda descontado; (2) el envío ya empezó y el comensal agrega → el producto queda "en cola" sin línea en cocina y FUERA del total (se regala). El escenario 2 necesita 2 conexiones (se salta con DB_CONNECTION_LIMIT=1).
- `backend/test/mesa-acceso-qr-suplantacion.test.js` (T 998440): 5 "RIESGO CONFIRMADO" (pasan = el riesgo existe hoy) y 4 controles: con la foto del QR se entra a la mesa ocupada sin aprobación, se llama al mozo, se manda a cocina el pedido a medio armar de otro y se saca a otro comensal (pierde el acceso); con el nombre de otro + "soy yo" (`claim`) se recibe su pase y se le carga y manda su pedido; "Persona 1" se adivina. Controles: el QR no sirve para otra mesa, el QR rotado deja de servir, sin "soy yo" da NAME_TAKEN, el nombre no sirve en otra mesa.

## 2026-12-10 — Buscador del comensal busca también en la descripción (rama `feat/ola1-ux`; publicado 2026-12-10)
- Pedido del dueño (5.12): "nueces" encuentra la torta que lo tiene en la descripción. Sin importar mayúsculas ni tildes ("cafe" → "Café"). `order-panel.ts visibleCats()`.
- 5.12 variantes tapando la descripción: HECHO que no ocurre: `toggle()` nunca se llama desde la plantilla, así que los chips de variantes en la tarjeta no se muestran; un producto con tamaños muestra "Elegir" (abre la ficha). Verificado con captura en letra grande. Sin cambio.
- Tutorial del comensal: cómo buscar.

## 2026-12-10 — Descripción en la tarjeta del producto del comensal (rama `feat/ola1-ux`; publicado 2026-12-10)
- Pedido del dueño, con recomendación del agente ux-ui: la descripción (ej. "Chocolate, crema, nueces…") se ve debajo del nombre en la tarjeta (cuadrícula y lista) del panel de la mesa, cortada a 2 renglones con "…"; tocando el producto se lee completa (ficha, como antes). No va sobre la foto (la tapa y el contraste depende de cada foto).
- HECHO previo: en el panel de la mesa la descripción sólo se veía al abrir la ficha, aunque el tutorial decía "debajo del nombre".
- Letra 1rem en color de texto común; `aria-describedby` para que el lector de pantalla lea la descripción completa. Menú público: descripción a 1rem.
- Tutoriales `admin-menu` y del comensal actualizados. Sólo frontend.

## 2026-12-10 — Descripción del producto editable y texto de la foto (rama `feat/ola1-ux`; publicado 2026-12-10)
- Pedido del dueño: descripción opcional en los productos y texto alternativo si no tiene. HECHO previo: la columna `products.description` ya existía (0003) y se podía cargar sólo al crear; el comensal ya la veía. Sin migración.
- Pantalla Menú → editar: campo "Descripción (opcional)" (máx. 1000). Se manda sólo si cambió; vacía → `null`.
- Servidor: `catalog.schema.js` acepta `description: null` y convierte `''` en `null` (antes quedaba texto vacío). Prueba nueva en `catalog-admin.test.js` (403 mozo, recorte, 1001 → 422, vacía y null → NULL, precio intacto).
- Foto del producto (menú público, panel de la mesa y ficha): el texto alternativo es la descripción y, si no hay, el nombre.
- Alta de producto: el campo descripción también limita a 1000 letras (antes recién avisaba al guardar). Revisado por el auditor: sin regresiones; anotado que el lector de pantalla lee la descripción dos veces (foto y texto), como pidió el dueño.
- Tutorial `admin-menu` actualizado.

## 2026-12-10 — Buscador del Menú arreglado (5.10) (rama `feat/ola1-ux`; publicado 2026-12-10)
- Reportado por el dueño: "no funciona ni autocompletado ni nada". Causa (HECHO): en `catalog-page.ts` el texto del buscador era un campo común (`search = ''`) leído dentro de un `computed`; en Angular sin zone el `computed` sólo se recalcula cuando cambia una señal, así que la lista nunca se filtraba al escribir.
- Ahora `search` es una señal y la lista se filtra mientras se escribe, en **todo el menú elegido** (no sólo la categoría abierta; trae `GET /api/catalog/products` una vez al empezar a buscar), sin importar mayúsculas ni tildes, por nombre o código. Muestra la categoría de cada resultado y el título "Buscando «x» en todo el menú". El buscador se ve siempre (antes sólo si la categoría tenía productos). Elegir otra categoría borra la búsqueda; guardar/mover/borrar vuelve a traer los datos.
- Revisado por el auditor (sin fuga entre empresas ni menús) y corregido lo que marcó: una sola carga a la vez y se descartan respuestas viejas; si falla, "No se pudo buscar. Revisá la conexión." con "Probar de nuevo" (no reintenta en cada tecla); al guardar no parpadea (queda la lista anterior hasta que llega la nueva); al editar un resultado de otra categoría, el selector muestra su categoría; "N productos encontrados" con `role="status"`. Queda (baja): trae todos los productos de la empresa sin tope (a futuro, filtrar por menú en el servidor).
- Los otros buscadores (comensal, mozo, Clientes) usan métodos y no tenían este error. Tutorial del Menú actualizado. Capturas: "cafe" encuentra "Café con leche · Comidas"; "CORT" encuentra "Cortado · Cafetería" estando en Comidas.

## 2026-12-10 — Falla 5.9: cancelar mientras cocina avanza ya no da error (publicado: main bd50a99)
- `retryOnDeadlock` en `withTransaction.js`: si MySQL corta con "Deadlock" (1213), se repite UNA vez. Sólo en `cancelOrder` (ahora envuelve `cancelOrderOnce` entero, que vuelve a leer y validar todo) y en la transacción de `advanceTicket`. Repetir es seguro: antes de la transacción sólo hay lecturas y lo de después (auditoría, avisos) corre sólo si se guardó. Ningún cálculo cambia; en el caso normal nada cambia.
- Test de carrera (8 vueltas) sin `todo`: nunca 500, y si se canceló, stock simple restaurado una sola vez, total de la mesa en 0 y un solo `OrderCancelled`; si ganó cocina, ticket en Preparando, stock descontado y total intacto. Antes fallaba siempre. Revisado por el auditor (sin hallazgos medios o mayores). Suite 490/490 (también con `DB_CONNECTION_LIMIT=1`).

## 2026-12-10 — Cocina sin trabas (publicado: main d257390)
- Mejora 2 de la revisión `ux-ui` (KNOWN_ISSUES 5.8). Aprobado por el dueño, incluido que el mozo marque la entrega (descuenta stock como siempre; el cálculo no cambia).
- `POST /api/kitchen/tickets/:id/advance` acepta `{ from }` opcional (estado que vio la pantalla): si el ticket ya cambió → 409 `STALE_TICKET` en vez de avanzar otro paso; `from` inválido → 422; id no numérico → 404. `advanceTicket` lee el ticket con `FOR UPDATE` (mismo orden de bloqueos que antes: ticket → pedido). Sin `from`, igual que siempre.
- Nuevo `POST /api/kitchen/tickets/:id/deliver` [orders:amend] para "👍 Ya lo llevo": sólo READY → DELIVERED, sólo pedidos de mesa activos (`NOT_TABLE_ORDER`, `ORDER_NOT_ACTIVE`, `TICKET_NOT_READY`); si la mesa tiene mozo asignado, sólo él (o quien tenga `kitchen:advance_ticket` u `orders:cancel`) → si no, 409 `OTHER_WAITER`; si ya estaba entregado, 200 sin cambios ni eventos. Audita `kitchen_ticket`/`deliver` con el actor. El mozo sigue sin `kitchen:advance_ticket` (403 en /advance). También lo puede usar el cajero (tiene `orders:amend`).
- Pantalla Cocina: cada botón se bloquea ("…") hasta que responde el servidor y manda `from`; si otra tablet ya lo avanzó, recarga sin error. Recuerda la estación elegida por persona y sucursal (K2, `localStorage pc.station:<user>:<branch>`). El error de arriba se borra al recargar bien. Shell: "Ya lo llevo" llama a /deliver (si falla, el ticket queda en Listo en Cocina, como antes). Tutoriales de Cocina y Salón actualizados.
- Efecto esperado: al entregar el mozo, el pedido pasa a Entregado antes (stock consumido y la mesa se puede autocerrar antes); los tiempos de cocina miden hasta que el mozo lo lleva.
- Tests: `kitchen-deliver.test.js` (11 + 1 `todo`) y `orders-admin.test.js` (422, 409 STALE, mozo en /deliver ≠ 403). Revisado por auditor y seguridad; sus hallazgos corregidos (mozo asignado, auditoría, pedido cancelado, id inválido, orden de bloqueos, bloqueo por tarjeta).
- **Falla vieja encontrada** (5.9): cancelar un pedido justo cuando cocina lo avanza puede dar "Deadlock" (500); pasaba igual antes. Test `todo`.

## 2026-12-10 — Montos con "$ 4.500" en todas las pantallas (rama `feat/ola1-ux`; sin publicar)
- Primera mejora de la revisión del agente nuevo `ux-ui` (`.claude/agents/ux-ui.md`; informe en la conversación, resumen en KNOWN_ISSUES 5.8). Antes 38 lugares mostraban "ARS 4500.00" (comensal, Salón, Caja, Mostrador, Menú, Promos, CRM, Fiscal); ahora todos usan `pesos()` / pipe `| pesos` de `core/labels.ts`, igual que Cajas y Analítica.
- `pesos()`: sin decimales si el monto es entero ("$ 4.500") y con dos si tiene centavos ("$ 4.500,50"; antes "$ 4.500,5"). Sólo formatea: no cambia cálculos, inputs ni lo que se manda al servidor. El CSV de Analítica mantiene su formato. El texto del reembolso (`prompt`) no se tocó (reembolsos congelados).
- El sistema muestra todo como pesos: ninguna pantalla manejaba otra moneda (la columna `currency` existe pero siempre es ARS).
- Revisado por el auditor (sin hallazgos graves). Suite 478/478; build OK; capturas de Menú, carrito del comensal y cobro de mostrador.

## 2026-12-10 — Cada venta guarda su categoría (migraciones 0016 y 0017) (publicado: main a615f48; migraciones aplicadas en producción con backup previo)
- `.gitattributes`: `backend/migrations/*.sql` siempre con LF. Con `core.autocrlf=true` Git las reescribía en CRLF al cambiar de rama y `migrate` decía "cambió el checksum" de una ya aplicada.
- 0016: `order_items.category_id` (NULL permitido, sin FK ni índice, `ALGORITHM=INSTANT` al final de la tabla para no copiarla en una base de 10 MB). Se escribe al agregar el ítem con la categoría que el producto tiene en ese momento. 0017 (aparte, idempotente): los ítems existentes toman la categoría actual de su producto.
- Analítica por categoría usa `COALESCE(oi.category_id, p.category_id)`: mover un producto ya no pasa sus ventas viejas a la categoría nueva. El test que era `todo` pasó a ser normal, y otro comprueba que la venta vieja sigue en la categoría de antes y la nueva en la nueva.
- Compatible con el código viejo (la columna admite NULL), pero el código nuevo **necesita** la columna. **Orden de publicación (DEPLOY.md §11):** 0016 → backend → 0017. Revisado por auditor y seguridad (sin hallazgos graves; de ahí salieron INSTANT, la separación en dos migraciones y el orden). Probado en una base con datos viejos: relleno correcto, importes sin cambios. Suite 478/478 (también con `DB_CONNECTION_LIMIT=1`).

## 2026-12-10 — Mover un producto de categoría (5.7) (publicado en main bed33db)
- Pedido del dueño (opción 2, con validación en el servidor). Pantalla Menú → editar producto: selector **Categoría** con las categorías activas del menú elegido; aviso de qué pasa al mover; al guardar se muestra la categoría nueva con "✓ movido a X".
- Servidor, `PATCH /api/catalog/products/:id` con `categoryId` distinto del actual: la categoría destino tiene que estar **activa** (422 "Esa categoría está archivada…") y ser **del mismo menú** que la actual (422 "Esa categoría es de otro menú…"; también si la actual ya no existe en ningún menú). Inexistente, borrada o de otra empresa: 422 "no existe en tu empresa" (igual que antes). La destino se bloquea (`FOR UPDATE`) mientras se guarda. Mismo `categoryId` que el actual: sin cambios de comportamiento.
- Queda en `audit_log` una entrada `change_category` (quién, cuándo, categoría de antes y de después, con nombres), además de la `update` de siempre. `products.updated_by` = quien movió.
- El producto conserva su id, código, precio y stock. Pedidos ya hechos conservan estación, tickets, precios, totales y pagos (`order_items.station_id` y snapshots). Pedidos nuevos van a la estación de la categoría nueva y las promos por categoría se evalúan con la nueva (las ya aplicadas no cambian: se recalculan con snapshot).
- La estación se elige al **enviar** el pedido: un borrador armado antes de mover y enviado después va a la estación nueva (lo ya enviado no cambia).
- Límite conocido: Analítica por **categoría** usa la categoría actual del producto, así que las ventas viejas se ven en la categoría nueva (KNOWN_ISSUES 5.7). Por producto, mozo, mesa, etc. no cambia nada.
- Tests nuevos: `catalog-move-category.test.js` (8 + 1 `todo` que documenta el límite de Analítica por categoría; pasa a test normal si se aprueba la migración), `catalog-move-category-edges.test.js` (6, propuestos por QA: borrador, ruteo por producto, promo ya puesta, stock, rechazo, menú público) y uno HTTP en `catalog-admin.test.js` (403 mozo, 422 archivada, 200 y auditoría). Tutorial del Menú: paso nuevo.
- Decisión del dueño 2026-12-10: las **propinas por mozo** quedan para cuando se decida cómo cobrarlas (hoy ninguna pantalla las carga y saldrían en $ 0).

## 2026-12-09 — Reportes de ventas con Excel y PDF + días a la hora del local (rama `feat/ola1-ux`; sin publicar)
- Pedido del dueño: reportes y estadísticas con exportación, sólo lectura. Primer trabajo revisado por los agentes `arquitecto`, `auditor`, `qa` y `seguridad` (`.claude/agents/`).
- Servidor: `GET /api/analytics/report?branchId&from&to&by=product|category|waiter|table|hour|weekday|day` [reports:view_sales]. Devuelve `{branch, from, to, by, totals:{ordersCount,gross,discounts,net}, rows:[{key,label,ordersCount,qty?,gross,discounts?,net?,share}]}`. Hasta un año por consulta. Una consulta para los totales y otra para las filas; no escribe nada. Venta = pedido cobrado y no cancelado (igual que el resumen). Por producto y categoría se suma el importe de las líneas (sin descontar promociones; el total sí las resta). Sin mesa: "Mostrador", "Para llevar" o "Delivery" según el canal. Mozo de otra empresa (o el soporte): "Otro usuario", sin su nombre.
- **Corrección de los días (aprobada por el dueño):** Analítica cortaba los días en hora UTC: lo vendido después de las 21 h argentinas caía en el día siguiente. Ahora sales-summary, top-products, daily, el rollup y el reporte nuevo cortan en la hora de la sucursal (`branches.timezone`, por defecto Argentina). Cambian los números de esos días, no la forma de las respuestas. No depende de la zona horaria de la sesión MySQL (se corrige con `TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW())`).
- Fechas que no existen (31/02, mes 13) dan 422 en todas las rutas de Analítica (antes, con el cambio, habrían sido 500). Recalcular el rollup borra antes el rango, para que no queden días viejos cortados en UTC.
- Pantalla `/admin/analitica`: botones de período (Hoy, Ayer, Esta semana —desde el lunes, nuevo período por defecto en vez de "últimos 7 días"—, Este mes, Mes pasado, Elegir fechas); montos con $ y puntos de miles; "Reporte de ventas" con botones Productos, Categorías, Mozos, Mesas, Horarios, Días de la semana, Cada día; tabla con % y total; "📥 Bajar para Excel" (CSV con ;, coma decimal y acentos; las celdas que empiezan con = + - @ llevan un apóstrofo para que Excel no las tome como fórmula) e "🖨️ Imprimir / Guardar PDF" (hoja limpia en blanco y negro). En la app de Android se avisa que eso se hace desde la computadora. En el celular la tabla muestra menos columnas para que entre. Propinas: no se muestran (en los pedidos siempre valen 0; las reales están en los cobros, segundo paso).
- `pesos()` pasó de `cash-page.ts` a `core/labels.ts` (Cajas lo sigue exportando). Estilos de impresión globales en `styles.css`.
- Tests nuevos: `analytics-report.test.js` (10), `analytics-report-http.test.js` (5), `analytics-localcut.test.js` (11). Los 4 tests viejos de Analítica calculan "hoy" en hora argentina (sin cambiar ninguna aserción). Tutorial de Analítica.

## 2026-12-09 — Cajas paso 1: pantalla clara (rama `feat/ola1-ux`; publicado con autorización del dueño)
- Pedido del dueño (8.3): `/admin/cajas` funcional e intuitiva. Paso 1 de 3.
- Pantalla (`admin/cash-page.ts`, rehecha): una tarjeta grande por caja (🟢 Abierta / Cerrada, plata en la caja ahora, desde cuándo y quién la abrió, "Ver caja"); abrir con un panel ("¿Con cuánto cambio arranca?") en vez del `prompt()` del navegador; montos con $ y puntos de miles; "➕ Entra plata" / "➖ Sale plata" con motivos para tocar (motivo obligatorio, como ya exigía el servidor); "Corregir el saldo (ajuste)" en "Más opciones"; cerrar en dos pasos (contar → "✅ Está justo" / "⚠️ Sobran $X" / "❌ Faltan $X" en color → "Sí, cerrar la caja"); cada movimiento dice quién lo hizo; crear caja sólo con el nombre; errores al lado del formulario.
- Servidor (sólo lectura y un campo opcional; **sin migración, sin cambio de cálculos**): `GET /api/cash/sessions/open` suma `opened_by_name` y `current_balance`; `GET /api/cash/sessions/:id` (y las respuestas de abrir, mover y cerrar) suma `register_name`, `opened_by_name`, `closed_by_name` y `actor_name` por movimiento; `POST /api/cash/registers`: `code` opcional (se arma del nombre, sin repetir) y se pasa a minúsculas. Esperado, diferencia y cierre: mismo código que antes.
- Mostrador y Caja leen el mismo listado de cajas abiertas: sólo usan `id`, `register_code` y `register_name` (sin cambios); verificado con captura del cobro con dos cajas abiertas.
- Test nuevo `cash-page-data.test.js` (2). Suite 436/436 y con `DB_CONNECTION_LIMIT=1`. Capturas: celular (lista, abrir, error, nueva caja, detalle, sale plata, confirmar cierre, cerrada) y computadora (detalle, confirmar, cerrada). Tutorial de Cajas.
- Siguen: paso 2 (informe del turno por medio de pago, cierre a ciegas configurable) y paso 3 (historial de cajas cerradas).

## 2026-12-09 — R16/M1: aviso de "listo" al mozo (rama `feat/ola1-ux`)
- Antes: cuando cocina o barra marcaba "Listo", el mozo no se enteraba (ningún aviso en Salón ni en el shell).
- Backend: `kitchen.service advanceTicket`, después de confirmar, publica en el tema `tables` `ticket_ready` (ticket de una mesa que pasó a LISTO; con mesa, estación y mozo asignado) y `ticket_ready_cleared` (al entregarlo). Por ticket: lo de la barra avisa aunque la cocina siga. Pedidos de mostrador, sin cambio (ya tienen su aviso).
- Shell: cartel "🍽️ Mesa 7: listo para llevar · Lo preparó Barra · Hay N más esperando" con el mismo sonido y vibración que el llamado; un solo botón grande "👍 Ya lo llevo". Le llega a quien tiene `tables:view`; si la mesa tiene mozo asignado, sólo a ese mozo. Se saca solo si otro lo entrega o la mesa se cierra. El llamado del comensal tiene prioridad sobre este cartel.
- Test nuevo `ticket-ready-alert.test.js` (fallaba antes). Suite 434/434. Captura del cartel en celular. Tutorial del Salón.

## 2026-12-09 — R12/T4: no más "Pide la cuenta" falso (rama `feat/ola1-ux`)
- Antes: cambiar o cancelar un pedido de una mesa (sin ningún pago) la pasaba a `BILL_REQUESTED` y el Salón mostraba "Pide la cuenta" sin que nadie la pidiera.
- `payments.service syncSessionStatus`: el paso por `BILL_REQUESTED` (que la máquina de estados necesita para llegar a Pago parcial / Saldada) se hace sólo cuando hay un pago. Sin pago, la mesa queda como estaba ("Sirviendo"). Pagos, sin cambios.
- Las mesas que hoy ya dicen "Pide la cuenta" quedan así hasta su próximo pago o cierre. Falta (aparte): un botón real "Pedir la cuenta" del comensal o del mozo.
- Test nuevo `session-no-false-bill.test.js` (3; 2 fallaban antes). Suite 433/433. Tutorial del Salón.

## 2026-12-09 — permisos R7, R8 y R9 (rama `feat/ola1-ux`)
- **R7 — avisos en vivo (`/api/stream`):** cada tema llega sólo a quien tiene un permiso que lo justifica (`http/sse.js` `TOPIC_PERMISSIONS`: pagos → `payments:view`/`payments:charge`/`cash:view`/`tables:view`; mesas → `tables:view`; cocina → `kitchen:view`/`orders:view`; etc.). `?topics=` sólo recorta, nunca amplía. Sin ningún permiso de avisos → 403. Quien tiene **sucursal asignada** (`default_branch_id`) escucha sólo la suya aunque la URL pida otra; sin sucursal asignada, como antes. El superadmin, sin cambios. Para la app no cambia nada: ya mandaba la sucursal del usuario y sólo abre el canal con `orders:view`. Cocina deja de recibir avisos de pagos y mesas (no los usa).
- **R8 — `POST /api/analytics/rollup/recompute`:** además de `reports:view_sales` pide `settings:manage` (escribe en la base). Ver reportes, sin cambios. Ninguna pantalla lo usa.
- **R9 — `settingsRepo.get`:** ahora gana la sucursal sobre la empresa, igual que `getAll` (lo que ya mostraba Configuración). Afecta `tables.invite_minutes`, `orders.allow_individual_payment`, `staff.mozo_can_charge` y también `tables.guest_idle_minutes` (no estaba anotada). La reserva de stock lee `orders.reservation_ttl_minutes` con la sucursal del pedido.
- Tests nuevos: `stream-permissions.test.js` (5), `analytics-recompute-perm.test.js` (2), `settings-branch-wins.test.js` (2); los tres fallaban antes del cambio. Suite 430/430. Sin cambios de pantalla.

## 2026-12-09 — códigos: únicos entre los activos; el de un borrado se puede reusar (rama `feat/ola1-ux`)
- Pedido del dueño: "como lo hacen otros sistemas". El borrado sigue siendo **lógico** (`deleted_at`, la fila y su historial quedan), pero el código de un menú, categoría o producto borrado se puede volver a usar.
- `catalog.repository`: `takenCodes` mira sólo activos; `freeDeletedCode` pasa el código de la fila borrada a `código~id` (`~` nunca es válido en un código) justo antes de crear o cambiar a ese código, así el UNIQUE de la base no choca. Sin migración: también libera los borrados que ya existen en producción, la primera vez que alguien reusa su código. Pedidos, promociones y analítica usan `product_id`, no el código.
- Arreglo previo encontrado: `menus.code` es VARCHAR(40) pero el esquema aceptaba 48 → un código de menú de 41–48 letras daba error de base. Ahora 422 claro, y el código automático de menú se corta a 36 (deja lugar a "-2").
- Ingredientes sin cambio (no hay forma de borrarlos todavía). Tutorial del Menú. Tests en `catalog-auto-code.test.js` (2 ajustados a la regla nueva, 1 nuevo). Suite 421/421.

## 2026-12-09 — R5/A1: no se cancela entero un pedido con una parte ya servida (rama `feat/ola1-ux`)
- Antes: el estado del pedido es el de su ticket MENOS avanzado; con un ticket ENTREGADO y otro en cola, el comensal cancelaba todo (200, mesa en $0).
- `orders.service cancelOrder`: mira además el ticket MÁS avanzado (`furthestTicketRank`). Una parte lista o entregada → 409 `ORDER_PARTLY_SERVED` para todos ("quitá sólo lo que no se sirvió"), igual que ya pasaba con un pedido entero listo o entregado. Una parte en preparación → el comensal no puede y el personal necesita `orders:cancel_after_prep`, igual que con un pedido entero en preparación. Se vuelve a chequear con el pedido bloqueado.
- Sin cambios: cancelar con todo en cola. Queda pendiente la otra mitad de A1: quitar o cambiar ítems de un ticket ya en preparación (anotado).
- Test nuevo `order-cancel-partly-served.test.js` (4). Suite 420/420. Sin cambios de pantalla (el personal ya muestra el mensaje del servidor; el comensal no tiene botón de cancelar).

## 2026-12-09 — R4/T1: la mesa cobrada de más se puede cerrar (rama `feat/ola1-ux`)
- Antes: cancelar o achicar un pedido ya cobrado dejaba `paid > total`; "Cerrar mesa" decía "queda un saldo pendiente", el cierre automático la salteaba y a las 3 h quedaba "colgada" (sólo salía con cierre forzado).
- Ahora sólo traba lo que **falta** cobrar: `tables.service closeSession` (`paid < total` → 409 `SESSION_HAS_BALANCE`, igual que antes) y `tables.housekeeping hasBalance` (`paid < total`; antes `!==`). Lo cobrado de más no traba ni deja colgada la mesa.
- Conciliación (`GET /api/payments/reconciliation`) suma `overpaidSessions` (mesas con `paid > total`, abiertas o cerradas, con su mesa). Caja → Conciliación: "Mesas cobradas de más (revisar)" con "Mesa N · $ X de más". **Nada se devuelve solo** (devoluciones congeladas).
- Test nuevo `tables-overpaid-close.test.js` (4, reproduce T1). Suite 416/416. Caja sólo compilada (sin captura). Tutorial de Caja.

## 2026-12-09 — R3/T2: el pago de Mercado Pago a medias vence (rama `feat/ola1-ux`)
- Antes: un pago de MP en PENDING (el cliente abrió el link y no pagó) no vencía nunca, y su mesa no se cerraba sola (`payments_in_flight`).
- Job nuevo `jobs/expireMpPayments.js` (cada 5 min, arrancado en `server.js`) → `payments.service expireStaleMpPayments`: pasado `payments.mp_pending_expire_minutes` (setting nuevo por sucursal, **default 30**, 5–1440) consulta a MP **fuera de la transacción** (`findPaymentByExternalReference`): aprobado o rechazado → se aplica igual que el webhook (`applyMpPaymentUpdate`); en proceso → se deja; nada → `EXPIRED` (CREATED → `CANCELLED`), auditado `auto_expire`; MP no responde → se reintenta. Después, `notifySession`.
- **Red de seguridad:** `EXPIRED → APPROVED` en `payment.stateMachine.js`. Si un pago vencido igual se completa en MP, el webhook lo registra (suma a la cuenta, o devolución PENDING si ya estaba paga). Hasta hoy nada ponía EXPIRED, así que no cambia nada existente.
- **No** se tocó la preferencia de MP (vencimiento del link en MP): no se puede probar sin sandbox; anotado en KNOWN_ISSUES.
- Configuración → Mesas: "Un pago de Mercado Pago… vence a los N min". Tutorial de Configuración.
- Test nuevo `payments-mp-expire.test.js` (8). Suite 412/412.

## 2026-12-09 — Menú: categoría nueva elegida, producto nuevo con foto y código a mano (rama `feat/ola1-ux`)
- **5.5** `admin/catalog-page.ts`: al crear una categoría queda elegida la NUEVA (antes volvía a la primera y parecía tener sus productos); al crear un menú, queda elegido el nuevo. Categorías como botones grandes con la elegida pintada (`aria-pressed`); "Todavía no hay productos en «X»" fuera de la tabla. Respuestas tardías de otro menú se descartan.
- **5.6** nuevo `admin/product-new-sheet.ts`: panel "Nuevo producto" (nombre, precio, categoría, descripción, foto con el mismo recorte, controlar stock con cantidad, código en "Más opciones"). Crea el producto y después sube la foto; si la foto falla, el producto queda y se avisa. Reemplaza los campos sueltos de "Agregar producto".
- **5.4** código a mano: "Más opciones → Código (opcional)" al crear menú, categoría e ingrediente; **editar el código del producto** (`PATCH /products/:id` acepta `code`, en minúsculas; 409 `CODE_TAKEN` si lo usa otro producto, también uno borrado). Al cambiarlo, la pantalla avisa que conviene hacerlo con el local cerrado: el comensal y el Salón agregan por código, y quien tenga el menú abierto tiene que recargar (los pedidos guardan `product_id` y el nombre, no se rompen; las promociones usan `product_id`). Al crear con código a mano se revisan también los borrados (antes, error genérico de la base).
- Arreglos de pantalla vistos en las capturas: textos que no bajaban de renglón y casilleros deformados en el celular.
- Tests: `catalog-auto-code.test.js` +1 (editar código), `inventory-product-stock.test.js` +1 (código repetido). Suite 404/404. Capturas: categoría nueva, panel con stock, creado, aviso de código (celular y computadora). Tutoriales de Menú y Stock.

## 2026-12-09 — informe de lanzamiento y arreglos anotados (sólo documentación)
- `docs/LANZAMIENTO.md` nuevo: qué falta para el primer cliente (A1–A15, servidor pago), para vender a varios (B1–B8), costos y checklist del día de salida.
- Hallazgo: R18 (una sola cuenta de Mercado Pago para todo el sistema), bloqueante para el segundo cliente.
- Anotados en la lista de mejoras: 5.4 código escrito a mano (con riesgos), 5.5 categoría recién creada que no queda elegida (causa probable, a confirmar), 5.6 producto nuevo con foto en un paso.

## 2026-12-09 — Stock: lista de Productos y código automático de ingredientes (rama `feat/ola1-ux`)
- Reporte del dueño: "tampoco el stock". La pantalla Stock mostraba sólo ingredientes; los productos con "Controlar stock" no aparecían (el tutorial decía lo contrario) y sólo se cambiaban en Menú → editar, con `catalog:manage` (el encargado no podía).
- **Servidor** (inventory): `GET /api/inventory/products-stock` [inventory:view] (productos con `track_stock`, con categoría) y `PUT /api/inventory/products-stock/:id` `{qty}` [inventory:adjust] (nuevo total, entero ≥ 0; 409 `STOCK_NOT_TRACKED` si el producto no controla stock; auditado `stock_set`). El stock simple es de toda la empresa (`products.stock_qty`), no por sucursal. Código de ingrediente: en minúsculas automáticas y opcional al crear (se arma desde el nombre, `catalog/codes.js`).
- **Pantalla Stock:** tarjeta **Productos** arriba (Quedan N, Agotado / Queda poco, "Cantidad nueva" + Guardar con "✓ Guardado"); si ninguno controla stock, explica cómo activarlo. Ingredientes sin campo de código y unidades en castellano; errores al lado de cada formulario. Tutorial de Stock reescrito.
- Test nuevo `inventory-product-stock.test.js` (4; empresas 998979/998981; la 998980 ya era de `fiscal-flow`). Suite 402/402. Capturas: lista, guardado, error, ingrediente, sin productos.

## 2026-12-09 — mesa paga que sigue ocupada: "Dejarla abierta" o "Cerrarla al instante" (rama `feat/ola1-ux`)
- Pregunta del dueño: si pagan apenas piden y se quedan comiendo, la mesa se cerraba al instante, Salón la mostraba libre y para un postre había que escanear de nuevo.
- Setting nuevo por sucursal **`tables.close_when_paid`** (default **false**): de fábrica la mesa paga **sigue abierta** (PAID, ocupada) y pueden pedir algo más (vuelve a tener saldo); se libera con **✅ Liberar mesa** (el `POST /sessions/:id/close` de siempre) o sola a los `tables.paid_autoclose_minutes` sin movimiento (nunca con algo en cocina). `true` = lo de 2026-12-06 (se cierra al instante). **Cambia el comportamiento de fábrica, aprobado por el dueño.**
- Código: `tables.housekeeping.js` (`closeWhenPaid` en la política; `decideAutoFinish` con `settledNow` no cierra si está apagado), `settings.routes.js` (clave nueva).
- Pantallas: Configuración → Mesas, elección "Cuando la mesa queda paga" (radio grande); Salón: marca **✅ Pagada**, explicación y botón **✅ Liberar mesa**; comensal: "✅ Ya está todo pagado. Si quieren algo más, pídanlo acá". Tutoriales de Salón, Configuración y comensal.
- Tests: nuevo `tables-paid-keep-open.test.js` (5). Las pruebas del cierre al instante (`session-close-on-paid`, `payments-flow`, `session-invite`, `tables-housekeeping`) ahora activan `tables.close_when_paid=true` para su empresa y siguen probando lo mismo. Suite 398/398. Capturas: Configuración y comensal; Salón sólo compilado.

## 2026-12-09 — Menú: códigos automáticos, errores claros, editar nombre/precio y eliminar (rama `feat/ola1-ux`)
- Reporte del dueño: una categoría con mayúscula en el código no se creaba y no había aviso; editar un producto no dejaba cambiar nombre ni precio, ni eliminarlo.
- **Servidor** (`catalog.schema.js`, nuevo `catalog/codes.js`, `catalog.repository.js takenCodes`, `catalog.service.js autoCode`): el código se pasa solo a minúsculas (todos los códigos del catálogo); en menú, categoría y producto es **opcional**: si no viene se arma desde el nombre ("Cafetería Especial" → `cafeteria-especial`; si existe, `-2`, `-3`…, contando también los borrados, que antes hacían chocar al volver a crear un producto con el mismo código). Mensaje del 422 más claro.
- **Pantalla Menú** (`admin/catalog-page.ts`): no pide código; los errores salen debajo del formulario que se usó y dicen qué corregir (`details`); al editar un producto, **Nombre** y **Precio** (el precio sólo con `catalog:update_price`, por su ruta de siempre) y **🗑 Eliminar producto** con confirmación en la misma pantalla (borrado lógico de siempre); tocar el nombre del producto abre la edición; en el celular se ocultan las columnas Código y Stock y el formulario entra en pantalla. El código no se edita: ya no hace falta verlo.
- Tutorial del Menú actualizado. Test nuevo `catalog-auto-code.test.js` (6). Suite 393/393. Pantalla verificada con capturas (categoría, error al lado, guardar nombre+precio, eliminar).

## 2026-12-09 — lista única de mejoras (sólo documentación)
- `KNOWN_ISSUES.md`: "Lista única de mejoras a hacer" (10 grupos, con solución propuesta según otros sistemas y qué va configurable: vencimiento de pagos MP sí, mesa cobrada de más y anular lo entregado no).
- Anotado reporte del dueño: código de categoría con mayúsculas se rechaza sin aviso útil (causa verificada; R17 en `SYSTEM_MAP.md` §15).

## 2026-12-08 — análisis completo del sistema (sólo documentación)
- `SYSTEM_MAP.md` §15 nuevo: tamaño, qué está sólido, riesgos por gravedad (R1–R16, cada uno con cómo se verificó), deuda técnica, lo que falta de producto y orden recomendado. §14 suma mantener §15.
- Mapa corregido: encabezado al commit `6202e8c`, cifras de tests (71 archivos, 387) y tablas (~70); las líneas de "Cambiar nombre" y "Cobró" pasan de la sección de mesas a las de usuarios y pagos.
- Hallazgo nuevo (sin corregir): `settingsRepo.get` (precedencia invertida) lo usan 3 claves en producción (`tables.invite_minutes`, `orders.allow_individual_payment`, `staff.mozo_can_charge`), y `orders.reservation_ttl_minutes` ignora el valor de sucursal. Suite 387/387 (sin cambios de código). "Cambiar nombre" publicado (main 6202e8c + Firebase).

## 2026-12-08 — cambiar el nombre del personal (rama `feat/ola1-ux`)
- Personal (Usuarios y roles): botón **Cambiar nombre** en cada persona (el nombre sale en "Cobró" y "Mozo"). Usa el `PATCH /api/platform/users/:id` que ya existía con `displayName`.
- **Servidor:** cambiarle el nombre a OTRO ahora exige no tener menos permisos que esa persona (mismo control que roles y baja); el propio, siempre. Antes el servidor lo permitía sin ese control (ninguna pantalla lo usaba). Tests en `users-role-escalation.test.js` (2). Suite 387/387.

## 2026-12-07 — quién cobró, en Caja (rama `feat/ola1-ux`)
- `GET /api/payments` trae `created_by_name` (nombre de quien cobró o el principio de su correo; null si pagó el comensal online). Caja (pagos de la mesa e Historial) suma la columna **Cobró** ("El cliente (online)" para Mercado Pago sin persona). Devoluciones sin tocar. Tutorial de Caja actualizado. Test en `waiter-assign.test.js`. Suite 385/385.

## 2026-12-07 — qué mozo atendió la mesa (rama `feat/ola1-ux`)
- Pregunta del dueño: ¿queda registrado quién cobró, qué mozo atendió? Se guardaba casi todo (pagos `created_by`, `order_events` con actor, caja, auditoría) pero no se ve en ninguna pantalla, y el mozo de la mesa (`table_sessions.waiter_user_id`) quedaba vacío si la abría el comensal por QR.
- **Servidor:** si la mesa no tiene mozo, queda anotado el primero del personal que la atiende: carga un pedido de esa mesa (`orders.createOrder` con actor staff), toca "Ya voy" o la cambia de mesa (`tablesRepo.claimWaiterIfEmpty`; nunca pisa uno anotado). `GET /api/tables/sessions/open` trae `waiter_name` (nombre o, si no tiene, el principio del correo). Sin migración.
- **Salón:** cada mesa dice "Mozo: Juan" o "sin mozo". Tutorial actualizado.
- Test `waiter-assign.test.js` (5). Suite 384/384.
- Pendiente propuesto: mostrar "Cobró: Ana · 21:40" en Caja y en el detalle de la mesa, y un resumen por persona en Analítica; lista de pedidos de mesas en Mostrador (hoy sólo muestra los suyos a propósito).

## 2026-12-07 — letra extra grande "Aa" (rama `feat/ola1-ux`)
- Pedido del dueño: personas mayores (idea 1 de la propuesta). Botón **Aa** junto al "?" en la mesa del comensal: agranda la base de rem de toda la página (18 → 22 px en celular, 16 → 20 en computadora; `html.big-text` en `styles.css`). Se guarda en el celular (`localStorage` `pc.big-text`) y se quita al salir de la pantalla de la mesa.
- Con letra grande, los botones de arriba pasan bajo el número de mesa y el total de la barra de abajo va en dos renglones en vez de cortarse. Sólo frontend. Capturas a 390 px (normal, grande, panel "Tu pedido" grande). Tutorial actualizado.

## 2026-12-07 — 🙋 Llamar al mozo (rama `feat/ola1-ux`)
- Pedido del dueño: que pedir sea fácil para personas mayores (idea 9 de la propuesta).
- **Comensal:** botón grande **🙋 Llamar al mozo** debajo del número de mesa. Al tocarlo cambia por "🙋 Ya llamaste al mozo. Viene enseguida" (lo ven todos en la mesa). Funciona aunque el acceso haya vencido por inactividad (como pagar).
- **Mozo:** suena el ding-dong (y notificación si la pestaña está atrás); cartel "🙋 Mesa 5 te llama" con **Ya voy** / **Después** para quien tiene `tables:view`. En Mesas, las mesas que llaman van arriba con **Ya voy** y la fila lleva "🙋 Te llama". "Ya voy" apaga el aviso para todos.
- **Servidor:** `POST /api/session/call-waiter` (comensal) y `POST /api/tables/sessions/:id/waiter-call/clear` (`tables:view`); eventos `tables/waiter_called`, `tables/waiter_call_cleared`, `session/waiter_call`. `GET /api/session` devuelve `waiterCall` y `GET /api/tables/sessions/open` devuelve `waiter_call`. Se guarda **en memoria** (`tables/waiterCalls.js`, sin migración): un reinicio del servidor borra los llamados pendientes. Tocar varias veces no repite el llamado. Si la cuenta se cambia de mesa, el llamado la sigue.
- **Arreglo de paso:** el celular del comensal no escuchaba `table_moved`; ahora sí (el aviso 🔀 aparece al instante).
- Tests `waiter-call.test.js` (6) + 1 en `session-guest-idle.test.js`. Suite 379/379. Capturas del comensal a 390 px; la pantalla del mozo sólo se compiló.

## 2026-12-07 — mandar el pedido en un paso (rama `feat/ola1-ux`)
- Pedido del dueño: que pedir sea fácil para personas mayores (idea 6 de la propuesta). Antes eran 3 pasos: "Ver pedido" (bajaba a Mis pedidos) → "Revisar y confirmar" → "Sí, confirmar pedido".
- **Comensal:** con algo sin mandar, la barra de abajo dice "🛒 3 · ARS 5900.00 · **Mandar pedido ›**" y abre un panel desde abajo (`features/client/send-sheet.ts`, nuevo) con el pedido en letra grande, + y − de 48 px, el total y dos botones de 60 px: **✅ Sí, mandar a la cocina** y **Seguir eligiendo**. Al mandarlo, el mismo panel dice "👍 Tu pedido ya está en la cocina" con **Entendido**. "Revisar y confirmar" en Mis pedidos sigue igual. Sin cambios de backend (usa el mismo `submitOrder`).
- **Arreglo de paso (cambiar de mesa):** el aviso "Pasaron tu mesa a…" dependía de que llegara un refresco después de leer el QR; ahora la mesa del link es una señal y se recalcula siempre.
- Verificado con capturas a 390 px (panel, pedido enviado, mesa cambiada, inactividad con mesa cambiada). Tutorial del comensal actualizado.

## 2026-12-07 — entrar a la mesa sin escribir el nombre (rama `feat/ola1-ux`)
- Pedido del dueño: lo probó con una persona de 84 años que ya no escribe y no quería poner su nombre. Antes el botón "Unirme a la mesa" no se habilitaba sin nombre, y el teclado se abría solo.
- **Comensal:** arriba un botón grande **👉 Empezar a pedir** (64 px, letra 1,3 rem) que entra sin escribir nada; abajo, opcional, "Tu nombre (si querés, no hace falta)". El teclado ya no se abre solo.
- **Servidor:** sin nombre (o en blanco) anota "Persona N", con N libre en esa mesa (antes ponía "Invitado" y el segundo sin nombre chocaba con "Ya hay alguien anotado como Invitado"). Volver a entrar como esa persona ("sí, soy yo") funciona igual. Test `session-no-name.test.js` (4). Suite 372/372.
- Tutorial del comensal actualizado.

## 2026-12-06 — ayuda como ícono (rama `feat/ola1-ux`)
- Pedido del dueño: "los tutoriales en íconos, que no ocupen lugar". El botón "? Ayuda" pasa a ser sólo el círculo "?" al lado del título, en las 21 pantallas y en el comensal (`core/help/screen-help.ts`). Sigue teniendo 44 px para tocar y el nombre del tutorial para lectores de pantalla. El panel de pasos no cambia.

## 2026-12-06 — cambiar de mesa (rama `feat/ola1-ux`)
- Pedido del dueño: "si pidieron o no pero quieren cambiarse de mesa (están al sol, hace frío afuera), ¿cómo se haría?". Antes no se podía: había que cerrar y abrir otra cuenta.
- **Servidor:** `POST /api/tables/sessions/:id/move` `{tableId}` (permiso `tables:open_session`, el del mozo). La cuenta pasa **entera** a una mesa libre de la misma sucursal cambiando sólo `table_sessions.table_id`: pedidos, pagos, personas y lo que está en cocina no se copian ni se tocan (cocina ya mostraba la mesa por la sesión). La mesa vieja queda libre y su QR abre una cuenta nueva; el QR de la nueva entra al grupo. Mesa ocupada → 409 `TABLE_OCCUPIED`; misma mesa u otra sucursal → 422; otra empresa → 404; cuenta cerrada → 409 `SESSION_CLOSED`. Locks en el mismo orden que el escaneo (mesas por id → sesión). Auditado, evento `TableSessionMoved`, aviso en vivo `table_moved` al comensal. Sin migración.
- **Arreglo de paso:** el link de 📤 Invitar ahora toma la mesa actual de la cuenta (antes, la del pase): una invitación hecha antes de mover sigue llevando al mismo grupo. `GET /api/session/` devuelve además `table` (campo nuevo).
- **Salón:** al tocar una mesa, botón **🔀 Cambiar de mesa** → mesas libres → confirmación ("Se pasa todo: pedidos, pagos y personas") → "✓ La Mesa 5 ahora es la Mesa 12".
- **Comensal:** su celular muestra el número nuevo y "🔀 Pasaron tu mesa a la Mesa 12. Seguís con la misma cuenta". Si tiene que volver a entrar (inactividad o mesa cerrada), se le pide escanear el QR de la mesa nueva en vez del botón de un toque (con el link viejo caería en la mesa de otro grupo).
- Test `session-move.test.js` (5). Suite 368/368. Tutoriales de Salón y del comensal actualizados. No se pudo verificar con captura: Chrome y Edge sin ventana no arrancaron en esta máquina; se compiló sin errores.

## 2026-12-06 — el acceso del comensal vence por inactividad (rama `feat/ola1-ux`)
- Pedido del dueño: "que los que se fueron no puedan seguir pidiendo en la mesa que dejaron". Antes el pase del comensal duraba 6 h fijas desde que entró, aunque se hubiera ido y sus amigos siguieran en la mesa.
- **Servidor** (`auth/sessionToken.js tableSessionMiddleware`): si pasaron `tables.guest_idle_minutes` (nueva clave, default 45, 10–360, por sucursal) sin movimiento, las acciones que suman a la cuenta o cambian la mesa (pedidos, ítems, confirmar, personas, modo, invitar) responden 409 `GUEST_IDLE`. **Mirar y pagar no se frenan.** Movimiento = cuándo entró o volvió a entrar (`iat` del pase) o el último cambio de **sus** pedidos (`orders.updated_at`, incluye avances de cocina). Sin migración. Test `session-guest-idle.test.js` (6). Suite 363/363.
- **Comensal:** "⏱️ Pasó un rato sin que uses la mesa" con **Sigo en la mesa: volver a entrar** (un toque: vuelve a entrar como la misma persona, pase nuevo). Si había entrado por invitación, se le pide escanear el QR.
- **Configuración:** campo "Un cliente que no usa la mesa durante N min tiene que volver a entrar". Tutoriales del comensal y de Configuración actualizados.
- **Límite honesto:** quien entró escaneando el QR conserva el link de la mesa en el celular y puede volver a entrar con un toque desde cualquier lado mientras la mesa esté abierta. Esto frena el pedido "olvidado" y las invitaciones, no a alguien decidido. Lo cierra el paso siguiente acordado: reconocer el celular y que la mesa (o el mozo) acepte a quien vuelve o llega.

## 2026-12-06 — link de invitación sólo para la mesa de hoy (rama `feat/ola1-ux`)
- Pedido del dueño: "el link de invitación debería ser personalizado en el tiempo y sólo para la mesa de hoy; que los que se fueron no puedan seguir pidiendo en la mesa que dejaron". Antes **📤 Invitar** compartía el QR fijo de la mesa (`/t/<qr>`): quien lo recibía por WhatsApp podía entrar a esa mesa cualquier otro día.
- **Servidor:** `POST /api/session/invite` (comensal en la mesa) emite un pase firmado (JWT, audience `table-invite`, mismo secreto que el de la mesa) con empresa, mesa y **cuenta de hoy**; vence a los `tables.invite_minutes` minutos (nueva clave, default 60, 10–1440, por sucursal). `GET /api/public/invite/:token/resolve` y `POST /api/public/table-sessions` con `inviteToken` (en vez de `qrToken`) entran **sólo a esa cuenta**: si venció → `INVITE_EXPIRED`; si esa mesa ya se cerró, aunque haya otra cuenta abierta en la misma mesa → `INVITE_CLOSED`; firma ajena u otro tipo de pase → `INVITE_INVALID`. La invitación nunca contiene ni devuelve el token del QR. Test `session-invite.test.js` (6). Suite 357/357.
- **Comensal:** 📤 Invitar comparte `/i/<token>` con el texto "vale hasta las HH:MM o hasta que se cierre la mesa". Abrir una invitación vencida muestra "⌛ Esta invitación ya no sirve" con el motivo. Quien entró por invitación y ve la mesa cerrada recibe "escaneá el código QR de la mesa" (el link ya no abre cuentas nuevas).
- **Configuración:** en "Mesas: cierre automático", campo "El link de 📤 Invitar dura N min". Se corrigió el texto de "mesa ya cobrada" (ahora se cierra apenas queda paga). Tutoriales del comensal y de Configuración actualizados.
- Sigue abierto: el QR impreso es fijo, así que quien le sacó una foto puede entrar mientras la mesa está abierta, y un acceso ya dado dura 6 h aunque la persona se haya ido (mientras la mesa siga abierta). Próximos pasos acordados: vencimiento por inactividad y que la mesa acepte a quien llega.

## 2026-12-06 — Salón: acciones del pedido como botones (rama `feat/ola1-ux`)
- Reporte del dueño: en el detalle de la mesa, "Seguir cargando" y "Cancelar pedido" eran textos sueltos al lado del total y se encimaban en el celular. Ahora son botones de 44 px en su propia fila, debajo de los productos ("✏️ Seguir cargando" y "Cancelar pedido" en rojo); "+ Agregar ítem" también es botón. Letra de los productos a 1 rem. `features/shared/session-order-detail.ts` (lo usan Salón y Mesas de administración). Verificado con captura a 390 px.

## 2026-12-06 — la mesa se cierra al quedar paga (rama `feat/ola1-ux`)
- Pedido del dueño: "una vez que se paga o se cierra la mesa, que esos links sean inválidos y avise; se debe renovar la mesa". Antes, una mesa saldada quedaba abierta hasta 30 min sin actividad: los que ya se habían ido seguían pudiendo pedir a esa cuenta, y el grupo siguiente que escaneaba el QR caía en la cuenta vieja.
- **Servidor:** al quedar el saldo en 0 (efectivo, partes iguales, cada uno su parte, Mercado Pago por webhook o "Verificar pago"), la mesa pasa a CLOSED en el momento y queda libre (`notifySession` → `autoFinishSession(..., { settledNow: true })`; regla en `tables.housekeeping decideAutoFinish`). No se cierra si hay un pago de Mercado Pago en curso (lo cierra después el job de siempre). Lo que está en cocina no se toca: se prepara y entrega igual. Escanear de nuevo abre una cuenta nueva.
- **Comensal:** cada celular de esa mesa pasa en vivo a "✅ ¡Mesa pagada, gracias! Este link ya no sirve para pedir", con el estado de sus pedidos ("Preparando", "Entregado"…) y el botón **Pedir de nuevo en esta mesa** (cuenta nueva). Lo mismo si la cerró el personal ("Esta mesa se cerró"), si vuelve después (p. ej. desde Mercado Pago) o si lo quitaron de la mesa ("Ya no estás en esta mesa").
- **Contrato que cambia (decisión del dueño):** "pagó y después pide un postre a la misma cuenta" ya no existe: es una cuenta nueva. Una devolución sobre una mesa ya cerrada queda en el pago y no reabre la mesa (regla que ya tenía `refundPayment`, sin tocar). Tests ajustados en `payments-flow` y `tables-housekeeping`; test nuevo `session-close-on-paid.test.js` (4). Suite 351/351.
- Tutoriales de Salón y del comensal actualizados.

## 2026-12-06 — comensal: aviso al entrar a una mesa con gente (rama `feat/ola1-ux`)
- Pedido del dueño tras una prueba: quien entró después vio el total de la mesa con un pedido que no era suyo y no sabía que otro ya había pedido. Ahora, al entrar a una mesa donde ya hay otras personas, aparece un panel con letra grande: quiénes están, cuántos pedidos hicieron y por cuánto ("son de ellos: en Mis pedidos ves sólo lo tuyo"), que piden juntos y todo suma a la cuenta de la mesa, y cómo se paga (su parte o la mesa entera si `orders.allow_individual_payment` está prendido; si no, la mesa entera). Se muestra una vez por persona (`localStorage pc.mesa-aviso:<sesión>:<participante>`). En Mis pedidos se agrega la línea "Los demás de la mesa pidieron N pedido(s) · $X" sobre el total. Usa `othersSummary`, que el servidor ya devolvía. Tutorial del comensal actualizado. Sin cambios de backend. Verificado con capturas a 390 px.

## 2026-12-05 — Ola 1 de la auditoría de uso (rama `feat/ola1-ux`)
- **Ayuda como botón y letra más grande en el celular** (pedido del dueño: "un botón o ícono de ayuda, pero aprovechen el espacio para el menú; agrandá los textos, me cuesta leer en el móvil"). El tutorial pasa a ser un botón "? Ayuda" al lado del título de cada pantalla (21 pantallas) que abre los pasos en un panel desde abajo con letra de 1,1 rem; ya no ocupa lugar. En el comensal está en el encabezado junto a 📤 Invitar. En celulares (hasta 640 px) toda la letra es 12 % más grande (`html` 18 px). Barra del comensal más corta ("🛒 3 · ARS 5900.00 · Ver pedido ›"). Verificado con capturas a 390 px.
- **Comensal: el menú primero y letra más grande** (pedido del dueño: "al ingresar hay texto muy largo, la letra es chica, debería aparecer directo el menú"). Arriba sólo la mesa y **📤 Invitar**; después el menú, Mis pedidos y Pagar; quién está en la mesa, anotar a alguien y el modo de pedido pasan a un bloque plegado al final ("👥 La mesa"). Barra fija abajo con el pedido en curso ("🛒 3 productos · ARS 5900.00 · Ver pedido ›", o lo que falta pagar) que lleva a Mis pedidos (auditoría C1 y C2). Letra del comensal de ~0,85 a ~1 rem, botones de 44 px. Tutorial del comensal actualizado. Verificado en Chrome headless a 390 px con datos simulados.
- **Ayuda plegada en todas las pantallas:** el tutorial ya no se abre solo la primera vez; queda como "❓ ¿Cómo se usa…?" y se abre al tocarlo. Letra de la ayuda más grande.
- **G1 / K1 / A4, cada uno entra a su pantalla:** al iniciar sesión, el mozo va directo al Salón, la cocina y la barra a Cocina, el cajero al Mostrador. Dueño, encargado y administración siguen entrando a Inicio. Se decide por permisos (`core/home-route.ts`), así funciona también con roles a medida. Los accesos rápidos de Inicio muestran sólo lo que la persona puede abrir; se agregaron Salón, Mostrador, Cocina y Menú. Tutorial de Inicio actualizado. Sin cambios de backend.
- **G2, la sucursal correcta:** las 10 pantallas con selector de sucursal arrancan en la última que esa persona eligió en ese dispositivo, o en la suya, o en la primera (antes, siempre la primera). Con una sola sucursal el selector ya no aparece. Nuevo `core/branch-default.ts`. Tutoriales de Inicio, Mesas, Stock y Analítica ajustados. Verificado en Chrome headless con API simulada (1 y 2 sucursales, sucursal propia, elección guardada y guardada inexistente). Suite 347/347, sin cambios de backend.
- **G3 / X5, todo en castellano:** nuevo `core/labels.ts` con el diccionario de códigos y el formato de fecha ("hoy 13:02", "ayer…", "05/12 13:02"). Aplicado en Caja (pagos e historial: modo, medio, fecha; estado de la mesa), Cajas (estado, movimientos, fechas), Stock (movimientos, unidades), Mesas (estado y modo de la mesa), Clientes (canal, estado, cobro, puntos, fechas), Dispositivos, Promociones (estado y condiciones), Comprobantes (tipo, ambiente, fecha), Sucursales, Empresas y Mostrador. Verificado en Chrome headless con API simulada: ningún código ni fecha ISO a la vista en Stock, Dispositivos, Caja, Mesas, Sucursales y Promociones.

## 2026-12-05 — cobro en Mostrador + tutorial en todas las pantallas (rama `feat/cobro-mostrador`)
- **Tutoriales:** pedido del dueño, "todo debe tener tutorial". Nuevo `core/help/` (`tutorials.ts` con los textos, `screen-help.ts` el componente). 21 pantallas con su paso a paso (personal, administración, plataforma y comensal); se abre solo la primera vez y queda plegado tras "Entendido". Reemplaza la ayuda suelta de Caja. Regla nueva en `CLAUDE.md` y `SYSTEM_MAP.md` §14.
- **A5 corregido:** si Mercado Pago aprueba un pedido de mostrador que ya estaba cobrado (p. ej. en efectivo después de generar el QR), el pago queda registrado y además una devolución PENDING por el total, visible en Caja → Conciliación. No se devuelve nada automáticamente ni se suman puntos dos veces. Test en `payments-flow.test.js`. Suite 347/347.
- **Mostrador:** al enviar a cocina aparece "Cobrar" con dos botones grandes: 💵 Efectivo (campo "Paga con" y vuelto; elige caja si hay varias) y 📱 Mercado Pago (QR del link de pago para que el cliente escanee, "Abrir link de pago" y "Ya pagó, verificar"; se marca solo cuando llega la aprobación por el canal en vivo). Lista "Por cobrar" de la sucursal (pedidos de mostrador confirmados sin cobrar), en vivo, para retomar uno. Sin caja abierta: el error ofrece "Abrir una caja" o "Pedile al encargado" + "Ya la abrí". Nuevo `staff/counter-charge.ts`.
- **A4 corregido:** `chargeOrder` rechaza un pedido sin confirmar (`ORDER_NOT_CONFIRMED`: DRAFT, SUBMITTED, VALIDATING_STOCK, REJECTED_STOCK) y uno cancelado (`ORDER_CANCELLED`). Test en `payments-flow.test.js`. Suite 346/346. Pantalla verificada en Chrome headless a 390 px con API simulada.

## 2026-12-04 — el mozo carga pedidos de mesa + todo en vivo (rama `feat/mozo-pedido-mesa`)
- **Salón:** "+ Abrir mesa" (grilla de mesas libres; abre y pasa directo a cargar) y "+ Nuevo pedido para esta mesa". Nuevo `staff/table-order-composer.ts`: buscador, +/− de 44 px, total y "Enviar a cocina" fijos abajo. Cada toque se guarda como borrador; si se cierra sin enviar, queda "Sin confirmar" con "Seguir cargando". Sin stock: el error aparece ahí mismo para corregir. Los pedidos del mozo quedan a nombre de la mesa ("Cargado por el personal"); si después alguien escanea el QR entra a esa misma mesa. Usa endpoints que ya existían.
- **En vivo para todos:** nuevo `core/live-events.ts` (un canal SSE por pestaña con el token de Firebase vía `fetch`, reconexión con espera creciente). Mesas, el detalle de la mesa, Cocina y los avisos se actualizan al instante; el sondeo queda como respaldo cada 30 s (antes 8 s, y Mesas no se refrescaba con una mesa abierta). El comensal recarga pedidos y saldo con cada evento de su mesa.
- Backend: el comensal recibe `order_updated`, `order_cancelled` y `session_closed` (antes no se enteraba de cambios del personal ni del cierre); `/api/stream` del superadmin usa la empresa elegida (antes no recibía nada); `GET /platform/users/me` devuelve `tenantSlug` de la empresa elegida al superadmin (para cargar el menú; también arregla Mostrador para el superadmin). Al quitar un ítem de un pedido confirmado se publica `ticket_updated` para cocina.
- Test nuevo `mozo-mesa-y-vivo.test.js` (tenant 998955, 4 tests). Pantallas verificadas en Chrome headless a 390 px con API simulada. Suite 345/345.

## 2026-12-04 — avisos de pedidos nuevos y menú de trabajo (rama `feat/avisos-pedidos`)
- Nuevo `core/order-alerts.ts` reemplaza el sondeo del shell: si el usuario no tiene sucursal por defecto vigila **toda la empresa** (antes superadmin y dueño nunca recibían aviso), compara por id, cada 15 s. Aviso con sonido (WebAudio, sin archivos), vibración, "(n) 🔔" en la pestaña y notificación del navegador con pestaña oculta (botón "🔔 Activar avisos de pedidos" en el menú). La vigilancia sigue al pasar de /admin a /staff.
- Menú lateral con secciones: en /admin "Trabajo" (Salón, Cocina, Mostrador) y "Administración"; en /staff, enlace a "Administración" para quien tenga permisos de gestión. "Ver pedidos" del aviso lleva a Cocina, o al Salón si no tiene cocina.
- Verificado en Chrome headless con el shell real y API simulada: superadmin con empresa elegida → consulta `status=QUEUED` sin sucursal, primera vuelta sin aviso, pedido nuevo → `pending=1` y título "(1) 🔔 Café Demo · Restia Pedidos"; menú con secciones. Sin cambios de backend.

## 2026-12-04 — revisión UX del personal: Cocina y Mesas (rama `feat/ux-personal`)
- **Cocina:** cada ticket dice **dónde va** ("Mesa 4", o Mostrador / Para llevar / Delivery) y **hace cuántos minutos** llegó (amarillo ≥10, rojo ≥20; se recalcula cada 30 s sin pedir al servidor). Estados y prioridad en castellano; la etiqueta "NORMAL" ya no aparece (antes `[hidden]` no funcionaba contra `.badge {display:inline-flex}`). Productos a 1.1rem, aclaración del pedido y de cada ítem resaltadas, botón de avanzar de 52 px. Se limpia el intervalo de refresco al salir (antes quedaba corriendo).
- Backend: `kitchen.repository.listBoard` agrega `table_code` (LEFT JOIN `table_sessions`/`tables`, mismo tenant). Test nuevo en `orders-flow.test.js`.
- **Global (`styles.css`):** `button.link` ("quitar", "Cancelar pedido", "editar"…) con área táctil de 44 px y letra mínima .9rem; etiquetas de estado .8rem; encabezados de tabla .82rem.
- **Mesas (mozo):** letra del detalle más grande; los avisos ("Cuenta colgada") ya no se salen de la pantalla.
- Verificado con capturas en Chrome headless a 390 px (componentes reales, API simulada). Suite 341/341.

## 2026-12-04 — pedido vacío del comensal (rama `fix/pedido-vacio`)
- Backend: `draftOrdersInSession` trae `item_count`; `someoneElseOrdering` sólo cuenta borradores con ítems (antes un borrador vacío decía "Hay otra persona armando un pedido"). `submitAllDraftsInSession` sin cambios.
- Frontend (`order-panel.ts`): no muestra borradores vacíos (`visibleMine`) y "Ya pedimos todo" aparece sólo si hay algo sin confirmar con productos (`hasSomethingToSend`).
- Test nuevo `orders-empty-draft.test.js` (tenant 998959, 2 tests; el primero fallaba antes). Pantalla verificada en Chrome headless en 3 casos (sólo vacío / enviado + vacío / otra persona con ítems). Suite 340/340.

## 2026-12-04 — detalle del producto y botones grandes para el comensal (rama `feat/detalle-producto`)
- Tocar un producto abre su detalle (`client/product-sheet.ts`, estilo apps de delivery): foto grande, descripción, opciones (variantes), aclaración para cocina, cantidad − n + y "Agregar n · total". Hoja desde abajo en celular, diálogo en pantallas grandes. "Elegir" (productos con variantes) también lo abre.
- Pedido sin confirmar: el "quitar" chiquito pasa a − n + con botones de 44 px; con 1 unidad, el − es 🗑 (quitar). Usa el PATCH de cantidad que ya existía (`core/table-session.ts updateOrderItem`).
- Más grande para tocar: chips de variantes (44 px) y "quitar" persona en la mesa.
- Verificado con capturas en Chrome headless a 390 px (componentes reales con datos simulados): detalle con variante + cantidad 3 emite `{variantCode, qty: 3}` y muestra "Agregar 3 · ARS 9600.00". Sin cambios de backend.

## 2026-12-04 — editor de fotos: achicar y fondo (rama `feat/fotos-achicar`)
- El zoom baja hasta ver la foto entera (y 20% más de margen); botones "Ver entera" y "Llenar marco". El espacio libre se rellena con fondo Blanco, Negro o Difuminado (la misma foto desenfocada). Pedido del dueño: "el café en el menú se ve recortado".
- `image-utils.ts`: `drawFramed` (vista previa y foto final usan el mismo dibujo) y `framedToBlob` (no inventa resolución). Verificado en Chrome headless: tamaño, foto centrada, los tres fondos y el caso sin fondo.

## 2026-12-04 — falla 8: Bearer del comensal pisado por el de Firebase (rama `fix/bearer-comensal`)
- Con el personal logueado en el mismo navegador, `auth-interceptor.ts` reemplazaba el token de la mesa por el de Firebase → "Tu sesión de mesa venció o no es válida". Ahora no pisa un `Authorization` que la request ya trae.
- Reproducido con el interceptor real (Angular DI + HttpRequest, harness fuera del repo): antes `guest=Bearer FIREBASE_TOKEN`, después `guest=Bearer MESA_TOKEN` y el personal sigue con Firebase. Sin cambios de backend.

## 2026-12-04 — recorte de fotos (rama `feat/recorte-fotos`)
- Al elegir una foto se abre un editor (`features/admin/photo-cropper.ts`): marco 4:3, arrastrar para ubicar, zoom (barra, rueda o pellizco), girar 90°. Lo que queda en el marco es lo que se ve en el menú. "Ajustar foto" re-encuadra la foto ya subida (baja la original; con Firebase Storage puede requerir CORS del bucket).
- Todas las miniaturas pasan a 4:3 (Cloudinary `c_fill` con ancho y alto). `image-utils.ts`: `loadOriented`, `rotate90`, `cropToBlob` (no agranda fotos chicas). Verificado en Chrome headless: recorte, giro y salida WebP correctos. Sin cambios de backend.

## 2026-12-04 — superadmin sin empresa elegida (rama `fix/elegir-empresa`)
- En vez del error "indicá la empresa con ?tenantId=", el shell muestra "Elegí una empresa" con botón a Empresas en toda pantalla salvo Inicio y Empresas (`core/shell/shell.ts`, `needsTenant`). El mensaje del backend (`TENANT_REQUIRED`, mismo código y status) pasa a "Primero elegí con qué empresa trabajar (menú → Empresas)."

## 2026-12-04 — fotos del menú (rama `feat/imagenes-menu`)
- Backend: `PUT/DELETE /api/catalog/products/:id/image` [catalog:manage]. La foto pasa por el backend (tipo real por magic bytes, máx. 2 MB) y se guarda en **Cloudinary o Firebase Storage** según `IMAGE_STORAGE`; en la base sólo la URL (`products.image_url`, ya existía: sin migraciones). Foto anterior borrada sólo si es nuestra y de esa empresa. Auditoría `set_image` / `remove_image`. Sin dependencias nuevas.
- Frontend: Menú → editar producto → Agregar / Cambiar / Quitar foto; se achica en el navegador (1200 px, WebP 80%, sin GPS). Fotos en el panel de la mesa (cuadrícula y lista) y en el menú público, con `loading="lazy"` (sólo se descarga lo que se ve) y miniaturas de Cloudinary.
- Login: botón **Ver / Ocultar** para mostrar la contraseña escrita (`core/login/login.ts`).
- Variables nuevas: `IMAGE_STORAGE`, `CLOUDINARY_*`, `FIREBASE_STORAGE_BUCKET` (`render.yaml`, `DEPLOY.md` §8b).
- Test nuevo `catalog-images.test.js` (tenants 998957/998958, 10 tests, proveedor falso). Suite 338/338, también con `DB_CONNECTION_LIMIT=1`. Frontend compila.

## 2026-12-03 — alta de personal y escalada de permisos (rama `feat/alta-personal`)
**Seguridad:** al asignar roles el backend sólo verificaba que el rol existiera. Un "Administrador general" podía darse "Dueño" (y con eso las credenciales de MercadoPago), asignar "Superadmin de plataforma", sacarse sus roles o darse de baja, dar de baja al dueño, y crear/editar roles propios con permisos que no tenía.
- Nuevo `platform/grantGuard.js`; `users.service` (`validateRoles`, `assertOutranksUser`, sin auto-edición de roles/estado) y `roles.routes` (crear/editar rol) lo usan. Superadmin sin límite. El dueño sigue pudiendo asignar todos los roles de sistema (verificado: cubre todos sus permisos).
- `roles.repository.permissionsOfRole`.
- Pantalla *Usuarios* → "Personal": invitar (email, nombre, rol, sucursal) con link de contraseña para copiar o mandar por WhatsApp; cambiar roles (varios, por sucursal); dar de baja / reactivar. Sólo ofrece lo que el backend permite.
- Test nuevo `users-role-escalation.test.js` (tenant 998955, 6 tests; 3 fallaban antes). Suite 328/328, también con `DB_CONNECTION_LIMIT=1`. Frontend compila. Sin migraciones.

## 2026-12-03 — mapa del sistema y tutorial de despliegue (rama `docs/mapa-y-deploy`, sólo documentación)
- Nuevo `docs/SYSTEM_MAP.md`: mapa completo verificado contra el código (infraestructura y límites, identidades, ciclo de request, todos los endpoints con permiso, tablas, flujos de mesa/pedido/pago/stock/cierre automático, pantallas → endpoints, permisos, settings con su consumidor, variables de entorno, SSE, outbox, jobs, tests) y regla de mantenimiento (§14).
- `DEPLOY.md` reescrito como tutorial para mantener o replicar: Firebase → Clever → Render → primer superadmin → frontend → CORS → MercadoPago → APK, checklist, actualizaciones, rollback, problemas frecuentes, secretos. Las migraciones se corren con variables en la línea de comando, sin editar el `.env`.
- `CLAUDE.md`: leer `SYSTEM_MAP.md` primero y mantenerlo. `PROJECT_MAP.md` apunta al mapa nuevo.
- Hallazgos anotados en KNOWN_ISSUES: alta de personal sin pantalla, settings que nadie lee, TTL del comensal 2 h en `render.yaml` contra 6 h en el código.

## 2026-11-20 — falla 8, parte 2A: mesas que se cierran solas (rama `wip/mesas-autocierre`, sin publicar)
- Sin consumo e inactiva 60 min → se libera (`ABANDONED`). Saldada e inactiva 30 min → `CLOSED`, nunca con cocina pendiente ni pago de MP en curso.
- Con saldo nunca se cierra sola: a las 3 h sin movimiento queda "Cuenta colgada" en Mesas y Conciliación, con botón "Sigue ocupada"; un QR nuevo recibe `SESSION_STALE` ("Llamá al mozo") en vez de entrar a la cuenta vieja.
- Hora de cierre del día (4, hora de la sucursal; null = sin cierre). Todo configurable por sucursal en Configuración → "Mesas: cierre automático".
- Job `jobs/tableHousekeeping.js` cada 5 min. Ruta `POST /api/tables/sessions/:id/reactivate`. Sin migraciones.
- Test nuevo `tables-housekeeping.test.js` (tenant 998915, 6 tests). Suite 322/322, también con pool de 1 conexión. Frontend compila.
- Herramienta: `backend/scripts/test-local.sh` (MySQL descartable + Firebase simulado; aborta si la base no es la descartable).

## 2026-11-10 — app Android apunta a producción (publicado)
- `environment.mobile.ts`: `backendUrl` pasa de la IP local `http://172.155.0.252:3001` a `https://pedidoscafe.onrender.com`.
- Requiere en Render `CORS_ORIGINS` con `https://localhost` (origen del WebView de Capacitor). Pendiente del dueño.
- Hay que regenerar el APK (`FASE_APP_MOVIL.md`, con JDK 21).

## 2026-11-10 — falla 8, parte 1: base de 10 MB y conexiones (publicado)
Medido: el esquema vacío ocupa 4,23 MB y ~900 pedidos llenan los 10 MB (~6 KB por pedido); `domain_events` era la tabla más grande y nadie la lee.
- `events/outbox.js` `purgeDispatched`: borra eventos ya despachados con más de 7 días, de a lotes; nunca los no despachados.
- `jobs/purgeDomainEvents.js`: la corre 1 min después de arrancar y cada 6 h (Render puede dormir el servicio).
- `server.js`: el despacho del outbox pasa de cada 1 s a cada 10 s (sin consumidores; libera la conexión).
- `inventory.service.js` `adjustStock`: la auditoría usa la conexión de la transacción. Antes pedía una 2ª conexión: con 3 ajustes simultáneos (límite 3) el backend se colgaba. Encontrado corriendo la suite con `DB_CONNECTION_LIMIT=1`: fue el único caso.
- Test nuevo `domain-events-purge.test.js` (tenant 998925, 2 tests). Suite 315/315. Sin migraciones. Sin cambios de frontend.

## 2026-11-08 — falla 7 (publicado)
Reportes de ventas.
- `payments.service.js`: un pago SPLIT (montos sueltos, "partes iguales" o MP) que deja la mesa saldada marca todos sus pedidos como pagados (`markOrdersIfSessionSettled`). Antes esas ventas no aparecían en ningún reporte. Un SPLIT parcial sigue sin atribuirse a pedidos.
- `analytics.repository.js`: venta = pagado y no cancelado (resumen, clientes repetidos, ranking y series diarias).
- `payments-page.ts`: si Conciliación falla, la tarjeta muestra el error en vez de desaparecer (7b).
- Test nuevo `analytics-sales-accuracy.test.js` (tenant 998945, 3 tests). Suite 313/313. Frontend compila. Sin migraciones.
- Datos existentes: los pedidos de mesas ya cobradas con SPLIT siguen UNPAID y `daily_sales_rollup` guarda lo ya calculado; recalcular el rollup tras el deploy.

## 2026-11-07 — falla 6 (publicado)
Sin stock respondía HTTP 200 con `{ error, code }`; Angular lo tomaba como éxito (el comensal veía el pedido como confirmado; la pantalla del mozo quedaba rota).
- `orders.service.js`: `ITEM_UNAVAILABLE` (confirmar, agregar y subir cantidad) pasa de status 200 a 409. Mismo mensaje humano, mismo `code` y `details`.
- `session-order-detail.ts`: "Enviar todos a cocina" ahora muestra los pedidos que no se enviaron y por qué (antes los callaba).
- Test nuevo `stock-http-status.test.js` (HTTP, tenant 998975, 2 tests); `stock-menu.test.js` y `stock-reservation.test.js` ajustados de 200 a 409. Suite 310/310. Frontend compila. Sin migraciones.

## 2026-11-06 — falla 5 sin devoluciones + 7b (publicado)
Devoluciones congeladas por el dueño: nada de esto mueve dinero.
- `orders.service.js` `cancelOrder`: pedido ya cobrado → motivo obligatorio (422 sin motivo), el comensal no puede (403), auditoría `cancel_paid`.
- `payments.service.js` `getReconciliation`: nueva lista `cancelledPaidOrders`.
- `updateItem` en pedido confirmado: ajusta el stock simple por la diferencia (sin stock → `ITEM_UNAVAILABLE`), actualiza la cantidad en el ticket de cocina, evento `OrderAmended`.
- Auditoría `amend_add` / `amend_qty` / `amend_remove` en pedidos confirmados.
- Frontend: aviso y motivo obligatorio al cancelar un pedido cobrado; línea nueva en Conciliación.
- 7b: `payments.routes.js` declara `/reconciliation` antes de `/:id` (respondía 500); test `payments-reconciliation-route.test.js`.
- 8 tests nuevos (`order-amend-cancel.test.js` y el de 7b). Suite 308/308. Frontend compila. Sin migraciones.
- `mp-webhook-transitions.test.js` pasa al tenant 998935 (998930 estaba repetido).

## 2026-11-06 — falla 4 (publicado)
Efectivo y caja. Decisión del dueño: sin caja abierta no se cobra en efectivo (como los POS de restaurante).
- `cash.service.js` `resolveSessionForCashPayment`: sin caja abierta en la sucursal → 409 `CASH_SESSION_REQUIRED`; sin `cashSessionId` usa la única abierta; varias → 409 `CASH_SESSION_AMBIGUOUS`; caja de otra sucursal → 422.
- `payments.service.js`: `chargeSession` (CASH), `splitEqual` y `chargeOrder` (CASH) la usan; toda venta en efectivo queda como movimiento SALE de esa caja.
- `payments-page.ts`: ayuda "¿Cómo se cobra?", aviso si no hay caja (con link a Cajas si tiene `cash:open`), selector si hay varias, manda `cashSessionId`.
- 4 tests nuevos (`cash-required.test.js`); `helpers/cash.js` abre una caja en 9 archivos de test que cobran en efectivo. Suite 300/300. Frontend compila. Sin migraciones.
- MercadoPago no pasa por la caja (sin cambios).

## 2026-11-05 — falla 3 (publicado)
Webhook y "Verificar pago" de MercadoPago.
- `payments.service.js` `processMpWebhookNotification`: re-consulta a MP fuera de la transacción; clave de idempotencia `topic:data.id:estado` (antes se perdía in_process→approved); bloquea y relee el pago antes de aplicar (antes podía acreditar dos veces junto a "Verificar pago").
- `checkPendingMpPayment`: consulta a MP fuera de la transacción; adentro bloquea y revalida PENDING.
- `webhook.routes.js`: error transitorio → 500 (MP reintenta); antes 200 y se perdía. Avisos que no son de pagos (`merchant_order`) y pagos que MP no conoce (404) siguen en 200.
- `mercadopago.provider.js`: el error de re-consulta incluye el código HTTP de MP.
- 5 tests nuevos (`mp-webhook-transitions.test.js`); `payments-webhook.test.js` ajustado al nuevo formato de clave. Suite 295/295. Sin migraciones.
- Queda para la falla 5: la devolución sigue llamando a MP dentro de la transacción.

## 2026-11-03 — `7be7f81` falla 2 (publicado)
Aislamiento multiempresa al crear pedidos.
- `orders.service.js` `createOrder`: 422 si la sucursal, la mesa o el cliente no son de la empresa, o si la mesa es de otra sucursal.
- `orders.repository.js` `recomputeSessionTotal`: sólo suma pedidos de la empresa de la mesa.
- 7 tests nuevos (`orders-tenant-refs.test.js`). Suite 290/290. Sin migraciones.

## 2026-11-03
- Documentación de continuidad en `docs/` + `CLAUDE.md`. Sin cambios de código.
- Auditoría de solo lectura completa; hallazgos en `KNOWN_ISSUES.md`.

## 2026-10-30 — `74e1513` (publicado)
Falla 1: pedidos con mesa cerrada o participante quitado.
- `sessionToken.js`: el middleware revalida contra la DB; participante quitado → 401; mesa terminal → 409 `SESSION_CLOSED` en escrituras.
- `orders.service.js`: crear/editar/enviar rechaza mesas terminales, con lock sesión → pedido.
- `tables.service.js`: `closeSession` valida saldo con la fila bloqueada.
- `tables.repository.js`: `findGuestAccess`.
- 14 tests nuevos (`session-closed-guard.test.js`). Sin migraciones.
- Decisión: staff puede seguir cancelando en mesa cerrada.

## 2026-10-30 — auditoría
8 bloqueos reproducidos sobre `f78c321`. Incidente: la corrida de tests usó el `.env` real y creó/borró usuarios temporales en Firebase de producción.
