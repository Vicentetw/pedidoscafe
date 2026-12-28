# Traspaso para el próximo agente

**Última actualización: 2026-12-28** (pasos 1 a 4 del plan y verificación automática de pagos de MP, publicados; suite 757/757). Base verificada contra el código el 2026-12-22 (rama `feat/ola1-ux`, código en `f37858c`). Suite 646/646, compilación del frontend sin errores, producción respondiendo.

> Antes de proponer o programar algo, buscalo acá (§3 y §4) **y en el código**. El dueño lo pidió expresamente: no rehacer lo que ya está hecho. Si un documento viejo contradice a este, vale este; si este contradice al código, vale el código.

## 1. Qué hay publicado y qué no

| | Estado |
|---|---|
| Producción (backend Render + frontend Firebase) | `main` = `feat/ola1-ux`, publicado el **2026-12-28** para que el dueño pruebe (antes: `6ef4d07`) |
| Migraciones en Clever | 0001 a 0022 corridas (la 0022, informado por el dueño el 2026-12-28) |
| En la rama, sin publicar | Nada. Lo último publicado: números de lo pendiente en el menú (5.61, paso 2; suite 824/824, auditado; falta verlo en un celular real). Pedidos nuevos del dueño sin empezar: KNOWN_ISSUES 5.50 y 5.53 a 5.58 |
| Uso real | Todavía sin clientes reales |

**Conciliación como lista de tareas, etapa 1 (2026-12-28, con autorización para publicar):** ver `docs/planes/2026-12-28-conciliacion-lista-de-tareas.md`. **La migración 0022 ya la corrió el dueño (lo informó el 2026-12-28)** (DEPLOY.md §3.2); hasta entonces la lista se ve pero no archiva. **Etapa 2 («Ya devolví la plata») publicada el 2026-12-28 con autorización del dueño**, junto con el paso 1 de «pantallas iguales» (5.61: aviso de mostrador listo y plata de 📋 Pedidos; suite 812/812, auditado dos veces, APROBADO CON CONDICIONES corregidas). Falta verlo en un celular real. Auditada dos veces (APROBADO CON CONDICIONES, corregidas); suite 803/803. Próximo, sin autorizar: etapa 3 «Usar para lo que falta» y los avisos en el menú (`docs/planes/2026-12-28-avisos-menu-y-pantallas-iguales.md`, KNOWN_ISSUES 5.61).

**Publicado el 2026-12-28 (sin migraciones):** «Imprimir QR» seguro, bloqueo de MP por empresa (**el superadmin tiene que tocar Empresas → Cobro online → Habilitar**), topes y límite por persona, control de montos y esperas de MP, verificación de MP antes del efectivo en mesas y verificación automática de pagos. Por comprobar con el dueño: pago de prueba que se acredite solo. Lo próximo: resolver casos en Conciliación (5.54 + 5.58), quién pagó (5.57), y después Mesas y Cocina.

**Publicado el 2026-12-23 (sin migraciones):** «Pagar» en un solo lugar, devoluciones por MP apagadas, fallas de cobro (5.36 a 5.38, 5.42), traba del servidor (5.41), envíos simultáneos (5.44), avisos de pago (5.39 b) y detalle de Conciliación (5.47).

**Se publicó sin comprobar (hacerlo en la prueba):**
- que Mercado Pago acepte vencer un link (cuenta de prueba);
- si `PUBLIC_BACKEND_URL` y `MP_WEBHOOK_SECRET` tienen valor en Render: sin eso los pagos se registran tarde (5.37);
- nada de esto se vio en un celular real; el detalle de Conciliación no pasó por el auditor.

**Volver atrás:** `git revert` de los commits posteriores a `6ef4d07` (lo del 2026-12-28) o a `b651b83` (también lo del 23) en `main` y publicar el frontend de esa versión. No hay cambios de base que deshacer. El PDF del manual quedó viejo: con el PDF cerrado, `node docs/manual/generar-manual.mjs`.

## 2. Próximo paso (orden recomendado; cada punto espera autorización)
**Plan aprobado por el dueño el 2026-12-26** (auditoría sobre `6ef4d07`; un paso por vez, cada uno espera su «sí» para guardar y publicar):
0. Dueño: pago de prueba `APRO` y ver si llega el aviso de MP. 1. «Imprimir QR» seguro (**hecho en la rama**). 2. Bloquear MP a empresas no habilitadas (dinero) (**hecho en la rama**: `payments/onlinePayments.js`; **al publicar, el superadmin tiene que tocar «Habilitar» en Empresas para la suya o deja de cobrar online**). 3. Tope de 30 productos sin mandar por comensal y límite por minuto por persona (**hecho en la rama**: `orders.service.js`, `http/security.js`). 4. Comparar el monto de MP con el esperado y tiempo límite en `createCheckout` y `fetchPaymentStatus` (dinero). 5. Sucursales, empresa suspendida (hoy `tenants.status` no corta el acceso) e invitaciones. 6. Librerías y CI. Comprobado el 2026-12-26 en todas las ramas: MP por empresa no existe; lo único previo es el permiso `payments:manage_mp_credentials`, a reutilizar. 7. Dueño: base y servidor pagos con copias. 8. Piloto; después 🔔, Mesas, MP por empresa y pagar antes.

Orden anterior:
1. Probar con el dueño lo publicado el 2026-12-23 (lista de arriba).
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
| ~~S1~~ | «Imprimir QR» ejecutaba código escondido en el nombre de la mesa: **corregido en la rama el 2026-12-26, sin publicar** (falta una CSP en `firebase.json`) | `admin/qr-print.ts` |
| S2 MEDIA | Invitar un email que ya tiene cuenta en Firebase la reutiliza sin verificar | `platform/users.service.js` `inviteUser` |
| S3 ALTA | Sin tope de productos sin mandar por mesa: se puede llenar la base de 10 MB | no se encontró ningún límite en `backend/src` |
| S4 MEDIA | `/health/db` consulta la base antes del límite de pedidos por minuto | `app.js:31`, antes de `applySecurity` |
| S5 MEDIA | Un usuario puede operar otra sucursal de su misma empresa | KNOWN_ISSUES 5.31 #4 (anotado el 2026-12-18, no re-probado) |
| S6 | El cajero y otros roles tienen `payments:refund` | `0002_seed_system_roles.sql`; cambiarlo es migración |

**Cobros (motor de dinero: requiere autorización expresa)**
| # | Qué | Evidencia |
|---|---|---|
| **P0 URGENTE** | Los pagos de MP del dueño figuran Aprobados, pero parece que tarde: sospecha de que el aviso de MP no llega (ver Render). Pagar varias veces lo mismo: corregido y publicado el 2026-12-23 | KNOWN_ISSUES 5.37 |
| ~~P0c~~ | `submitOrder` pedía una segunda conexión y colgaba el servidor: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.41 |
| ~~P0e~~ | Envíos a cocina simultáneos que fallaban por deadlock: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.44 |
| ~~P0d~~ | Dos avisos de MP simultáneos perdían un pago: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.42 |
| ~~P0b~~ | «Pagar mi parte» cobraba de más: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.38 |
| ~~P1~~ | Rechazado y después aprobado: **corregido y publicado el 2026-12-23**. `TRANSITIONS` no se toca (`payment-state.test.js:26`) | `applyMpPaymentUpdate`, `cobros-fallas-mp.test.js` |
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
| C3 | Sin contador 🔔 en el menú ni bandeja de avisos; el aviso cuando entra un pago está **hecho y publicado el 2026-12-23** (5.39); Cocina no separa «Por empezar / Preparando» | ídem |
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
