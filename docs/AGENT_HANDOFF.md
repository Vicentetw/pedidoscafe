# Traspaso para el próximo agente

**Verificado contra el código el 2026-12-22** (rama `feat/ola1-ux`, código en `f37858c`). Suite 646/646, compilación del frontend sin errores, producción respondiendo.

> Antes de proponer o programar algo, buscalo acá (§3 y §4) **y en el código**. El dueño lo pidió expresamente: no rehacer lo que ya está hecho. Si un documento viejo contradice a este, vale este; si este contradice al código, vale el código.

## 1. Qué hay publicado y qué no

| | Estado |
|---|---|
| Producción (backend Render + frontend Firebase) | `main` = `b651b83`, publicado el 2026-12-21 |
| Migraciones en Clever | 0001 a 0021, todas corridas. No hay ninguna pendiente |
| **Con commit en la rama, sin publicar** | `b37837a` (manual en PDF), `8400e46` («Pagar»), `f37858c` (devoluciones MP) y el commit de documentación siguiente |
| Uso real | Todavía sin clientes reales |

**Guardado en la rama y sin publicar (falta el «sí» del dueño para publicar):**
1. **Devoluciones por Mercado Pago apagadas (F0-pre):** `payments.{service,schema,routes}.js`, `settings.routes.js`, `test/refunds-mp-disabled.test.js`, `payments-page.ts`, `settings-page.ts`. Auditoría del código: APROBADO CON CONDICIONES, ya corregidas (sin una segunda auditoría después de corregir). Diseño en `planes/`.
2. **«Pagar» en un solo lugar (cliente):** `client/pay-sheet.ts` (nuevo) y `client/order-panel.ts`. Compila; **no se probó en pantalla** con una mesa real.
3. **Documentación:** esta actualización, `planes/`, `historial/`, `manual/`. `tutorials.ts` tiene textos de 1 y 2.

Al publicar: ninguna migración. El PDF del manual quedó viejo: con el PDF cerrado, `node docs/manual/generar-manual.mjs`.

## 2. Próximo paso (orden recomendado; cada punto espera autorización)
1. Publicar lo que está en la rama (con «sí» del dueño).
2. Seguridad chica y grave: escapar el nombre de la mesa en «Imprimir QR» (§4 S1), invitaciones (S2), topes contra el llenado de la base (S3).
3. **Antes que todo lo demás:** fallas de cobro que ya existen (P0, P0b, P1 a P4). Tocan el motor de dinero.
4. Plan v7 por etapas (`planes/README.md`): A pagar antes en Caja, B pagos de MP que se pierden, C MP por empresa, D pagar antes desde el celular. **Bloquea tener un segundo cliente.**
5. Cocina y avisos (C1 a C4), después el resto de §4.
6. Piloto en un local real, con servidor y base pagos (`LANZAMIENTO.md`).

## 3. Ya está hecho: no volver a programarlo

| Tema | Dónde |
|---|---|
| Cliente: QR sin instalar nada, entrar sin escribir el nombre, menú con fotos y descripción, buscador, aclaración por producto, letra grande «Aa», estado en vivo | `features/client/` |
| Llamar al mozo, pedir la cuenta, invitar por link que vence | `features/client/`, `core/table-session.ts` |
| Cobrar mi parte, toda la mesa o partes iguales | `payments.service.js` `chargeSession`, `splitEqual` |
| Envío individual por defecto (cada uno manda lo suyo) | setting `orders.guest_send_scope` |
| El mozo confirma el primer pedido por QR; tres niveles por sucursal; el aviso muestra qué pidió cada uno | `tables.confirm_first_qr_order`, `tables.qr_confirm_each_person`; `mesa-confirmar-primer-pedido.test.js` |
| Tope de personas por mesa, «Personas para hoy», «+ Sumar 1 lugar», lugares editables | `TABLE_FULL`, `table_sessions.max_people` |
| Juntar y separar mesas; cambiar de mesa | `/sessions/:id/join`, `/unjoin`, `moveSession`; `mesa-juntar.test.js` |
| Cierre automático de mesas, cuenta colgada, «Liberar mesa» con aviso; un pedido sin mandar no deja que la mesa se libere sola | `tables.housekeeping.js` |
| Salón en tarjetas con lo urgente primero; «Pagado · en cocina / sin mandar» | `staff/staff-tables.ts` |
| El mozo carga pedidos en la mesa | `staff/table-order-composer.ts` |
| Aviso «listo para llevar», «Para entregar», quién entregó | `core/shell/shell.ts`, `staff/to-deliver.ts` |
| Cocina recuerda la estación | `staff/staff-kds.ts` |
| «📋 Pedidos de hoy» para el dueño | `/admin/pedidos` |
| Caja paso 1 (pantalla clara) y cobro en Mostrador | `admin/cash-page.ts`, `staff/counter-charge.ts` |
| Pago de MP a medias vence solo; si vence y después se aprueba, se acredita | `expireMpPayments`; transición EXPIRED→APPROVED |
| Reportes con Excel y PDF; cada venta guarda su categoría | `admin/analytics-page.ts`, migraciones 0016 y 0017 |
| Fotos de productos con recorte | `admin/photo-cropper.ts`, variable `IMAGE_STORAGE` |
| Cartel «sin conexión, reintentar» | `core/shell/shell.ts` |
| Ayuda «?» en cada pantalla y manual en PDF | `core/help/tutorials.ts`, `docs/manual/` |

El detalle, por fecha, está en `CHANGELOG.md`.

## 4. Lo que falta de verdad (comprobado en el código el 2026-12-22, salvo donde se aclara)

**Seguridad**
| # | Qué | Evidencia |
|---|---|---|
| S1 ALTA | «Imprimir QR» escribe el nombre de la mesa sin escapar: puede robar la sesión de quien imprime | `admin/tables-page.ts:272` (`document.write` con `t.name`); `firebase.json` sin CSP |
| S2 MEDIA | Invitar un email que ya tiene cuenta en Firebase la reutiliza sin verificar | `platform/users.service.js` `inviteUser` |
| S3 ALTA | Sin tope de productos sin mandar por mesa: se puede llenar la base de 10 MB | no se encontró ningún límite en `backend/src` |
| S4 MEDIA | `/health/db` consulta la base antes del límite de pedidos por minuto | `app.js:31`, antes de `applySecurity` |
| S5 MEDIA | Un usuario puede operar otra sucursal de su misma empresa | KNOWN_ISSUES 5.31 #4 (anotado el 2026-12-18, no re-probado) |
| S6 | El cajero y otros roles tienen `payments:refund` | `0002_seed_system_roles.sql`; cambiarlo es migración |

**Cobros (motor de dinero: requiere autorización expresa)**
| # | Qué | Evidencia |
|---|---|---|
| **P0 URGENTE** | Los pagos de MP del dueño figuran Aprobados, pero parece que tarde: sospecha de que el aviso de MP no llega (ver Render). Pagar varias veces lo mismo: corregido en la rama, sin publicar | KNOWN_ISSUES 5.37 |
| ~~P0c~~ | `submitOrder` pedía una segunda conexión y colgaba el servidor: **corregido en la rama, sin publicar** | KNOWN_ISSUES 5.41 |
| ~~P0e~~ | Envíos a cocina simultáneos que fallaban por deadlock: **corregido en la rama, sin publicar** | KNOWN_ISSUES 5.44 |
| ~~P0d~~ | Dos avisos de MP simultáneos perdían un pago: **corregido en la rama, sin publicar** | KNOWN_ISSUES 5.42 |
| ~~P0b~~ | «Pagar mi parte» cobraba de más: **corregido en la rama, sin publicar** | KNOWN_ISSUES 5.38 |
| ~~P1~~ | Rechazado y después aprobado: **corregido en la rama, sin publicar**. `TRANSITIONS` no se toca (`payment-state.test.js:26`) | `applyMpPaymentUpdate`, `cobros-fallas-mp.test.js` |
| ~~P2~~ | Segundo pago en el mismo link: **corregido en la rama**, queda para devolver en Conciliación | `recordRepeatedMpPayment` |
| P3 | No se compara lo cobrado por MP con lo esperado; la llamada a MP no tiene tiempo límite; el link no vence en MP; no hay `back_urls` | `payments/providers/mercadopago.provider.js` |
| P4 | El celular de cada cliente recibe cuánto debe y pagó cada uno | `GET /api/session/payments/balance` |
| P5 | **Una sola cuenta de MP para todas las empresas** | `config.js:77` |
| P6 | «Pagar mi parte» no mira la configuración `orders.allow_individual_payment` | `payments.session.routes.js` |

**Cocina y avisos**
| # | Qué | Evidencia |
|---|---|---|
| C1 | El orden de urgencia está al revés (NORMAL sale primero). Hoy no se nota: **ninguna pantalla** permite marcar un pedido como urgente | `kitchen.repository.js:152`, `FIELD(...) DESC`; leído, sin prueba |
| C2 | Los avisos del salón tapan la pantalla de Cocina al dueño o encargado | KNOWN_ISSUES 5.32 |
| C3 | Sin contador 🔔 en el menú ni bandeja de avisos; el aviso cuando entra un pago está **hecho en la rama, sin publicar** (5.39); Cocina no separa «Por empezar / Preparando» | ídem |
| C4 | Los avisos viven en memoria: se pierden al publicar o reiniciar | KNOWN_ISSUES 5.18, 5.19, 5.25 |

**Producto**
- Factura electrónica (ARCA/AFIP): `afip.provider.js` es un esqueleto sin implementar.
- Cobrar con tarjeta o transferencia: solo existen `CASH` y `MERCADOPAGO`.
- Imprimir comanda y ticket: no existe (solo se imprimen reportes y QR).
- Propinas: el servidor las acepta; ninguna pantalla las pide.
- Extras: el servidor los soporta; ninguna pantalla los ofrece. El mozo tampoco puede cargar aclaraciones.
- «Agotado por hoy» con un toque: no existe (solo por stock en cero).
- Promociones: el cliente no las ve en el menú.
- Caja pasos 2 y 3: informe por medio de pago, conteo de billetes, historial de cajas cerradas.
- Mostrador: menú sin categorías ni buscador.
- Pagar antes de la cocina, opcional por empresa (5.33). Clientes, cupones y premios desde el celular. Aviso push con la app cerrada.
- Zona de la mesa: la API la acepta, falta el campo en «Mesas y QR». Plano del salón: no existe.
- «Mesa 3 + 4» no se ve en Cocina, Para entregar ni Caja. Los dispositivos no se pueden borrar (5.34).
- Vencimiento de la sesión del personal: no existe (diseño «2B» en `historial/`).
- Pantallas sin pruebas automáticas y sin CI. Quedan unas 36 ventanas del navegador (`prompt`, `confirm`, `alert`).
- La API acepta configuraciones que no están en la pantalla: `tables.join_notice`, `tables.qr_mode`, `tables.claim_same_device`, `tables.guest_remove_only_without_orders`, `tables.waiters_can_reassign`, `orders.guest_send_scope`, `orders.reservation_ttl_minutes`, `kitchen.counter_deliver_staff`. Y nadie lee `tips.*`, `loyalty.points_*`, `alcohol.min_age`, `cancellation.free_window_minutes` ni `currency`.

La lista larga, con detalle, sigue en `KNOWN_ISSUES.md`.

## 5. Pendientes del dueño (el agente no tiene acceso)
- Render → Environment: decir solo si `MP_WEBHOOK_SECRET` y `TURNSTILE_SECRET` tienen valor, y cuánto vale `SESSION_TOKEN_TTL_HOURS` (`render.yaml` dice 2; el código, 6).
- Firebase → Authentication: si cualquiera puede crearse una cuenta, y si quedaron usuarios `test-*`.
- Render: agregar `https://localhost` a `CORS_ORIGINS` para la app Android y regenerar el APK.
- Revisar los «Lugares» de cada mesa.

## 6. Cómo trabajar acá
- **Pruebas:** `bash backend/scripts/test-local.sh [archivo]`, con Docker Desktop abierto. Nunca con el `.env` real: apunta al MySQL de otro proyecto y los tests crean usuarios en el Firebase de producción.
- **Dinero:** `refundPayment` y todo el motor de cobros, solo con autorización expresa y auditor independiente.
- **Multiempresa siempre:** toda función nueva se configura por empresa, con la sucursal pudiendo pisarla, y lleva prueba de aislamiento.
- **Publicar:** `main` se despliega solo en Render. El frontend se sube a mano a Firebase (`DEPLOY.md` §6); la cuenta activa de la CLI puede no tener acceso al proyecto.
- **Render gratis:** se duerme a los 15 minutos. Si no despierta (pasó el 2026-12-18 por una falla de Render), Manual Deploy → Restart service.
- **Migraciones:** las corre el dueño, desde Git Bash con `export DB_*` (`DEPLOY.md` §3.2).
- **Respuestas al dueño:** cortas, en castellano simple, lo principal primero.
