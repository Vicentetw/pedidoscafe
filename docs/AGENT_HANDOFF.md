# Traspaso para el próximo agente

**Última actualización: 2026-12-28**, contra el código. ¿Primera vez acá? Leé `GUIA_PARA_AGENTES.md`: qué pieza hace qué, dónde está y qué no romper.

> Antes de proponer o programar algo, buscalo acá (§3 y §4) **y en el código**. El dueño lo pidió expresamente: no rehacer lo que ya está hecho. Si un documento viejo contradice a este, vale este; si este contradice al código, vale el código.

## 1. Qué hay publicado y qué no

| | Estado |
|---|---|
| Producción (backend Render + frontend Firebase) | `main` = `feat/ola1-ux`, publicado el **2026-12-28**; lo último, Conciliación etapa 3, «Usar para lo que falta», `22e7975` (antes: `7dcab40`). Desde acá no se ve qué commit corre Render: lo mira el dueño en Render → Events |
| Migraciones en Clever | 0001 a 0022 corridas (la 0022, informado por el dueño el 2026-12-28) |
| En la rama, sin publicar | Arreglo 5.63 (cancelar un pedido ya pagado en mesa compartida; sin migración) y plan v8 (comprobar con `git log origin/main..feat/ola1-ux`) |
| Uso real | Todavía sin clientes reales |

**Publicado el 2026-12-28**, en orden: «Imprimir QR» seguro; Mercado Pago sólo para empresas habilitadas (**el superadmin tiene que tocar Empresas → Cobro online → Habilitar**); topes y límite por persona; control de monto, moneda y esperas de MP; verificación de MP antes del efectivo en mesas; verificación automática de pagos; Conciliación como lista de tareas y «Ya devolví la plata» (0022); aviso de mostrador listo y plata de 📋 Pedidos; números de lo pendiente en el menú; campanita 🔔 y tiras en vez de ventanas.

**Publicado el 2026-12-23:** «Pagar» en un solo lugar, devoluciones por MP apagadas, fallas de cobro (5.36 a 5.38, 5.42), traba del servidor (5.41), envíos simultáneos (5.44), avisos de pago (5.39 b).

**Sin comprobar todavía:** nada de esto se vio en un celular real; que un pago de prueba se acredite solo; por qué no llega el aviso inmediato de MP (5.51; el dueño dijo que `PUBLIC_BACKEND_URL` y `MP_WEBHOOK_SECRET` tienen valor).

**Volver atrás:** `git revert` en `main` y publicar el frontend de esa versión. La tabla de la 0022 puede quedar: el código anterior no la usa. El PDF del manual quedó viejo: con el PDF cerrado, `node docs/manual/generar-manual.mjs`.

## 2. Próximo paso (cada punto espera autorización del dueño)
1. Probar con el dueño, en un celular real, lo publicado el 28.
2. Conciliación, etapa 4: quién pagó (5.54, 5.57; dinero). `planes/2026-12-28-conciliacion-lista-de-tareas.md`.
3. 📋 Pedidos como tablero con botones que llevan a resolver (paso 4 de `planes/2026-12-28-avisos-menu-y-pantallas-iguales.md`).
4. Cocina en columnas y Mesas más simple (5.32-4, 5.40, `planes/2026-12-22-ux-admin-mesas.md`).
5. Pagar antes o al final, a elección de cada empresa (5.33, 5.50). Diseño vigente: `planes/2026-12-28-plan-v8-pagar-antes-o-al-final.md` con su auditoría; etapas 1 a 4 con condiciones, la 5 (Mercado Pago) rechazada. Prendido de fábrica sólo en empresas nuevas.
6. Sucursales (S5), empresa suspendida (S7) e invitaciones (S2).
7. Mercado Pago con la cuenta de cada empresa: **bloquea cobrar online para un segundo cliente.**
8. Librerías con avisos de seguridad y CI.
9. Dueño: servidor y base pagos con copias (`LANZAMIENTO.md`). Después, piloto en un local.

## 3. Ya está hecho: no volver a programarlo

| Tema | Dónde |
|---|---|
| Avisos: números en el menú y ☰, campanita 🔔, tiras y ventanas | `modules/notices/`, `core/menu-counts.ts`, `core/notices.logic.ts`, `core/shell/`; `menu-pendientes.test.js`, `campanita.test.js` |
| Aviso con sonido cuando entra un pago, o cuando un pedido de mostrador está listo | `core/payment-alerts.ts`, `core/counter-ready.ts` |
| Conciliación como lista de tareas: archivar, reabrir, «Ya devolví la plata» | `payments/reconciliation.service.js`, `admin/reconciliation-tasks.ts`; `devolver-lo-que-sobro.test.js` |
| MP: sólo empresas habilitadas, control de monto y moneda, tiempos límite, un cobro a la vez, verificación automática cada 10 s y antes del efectivo en mesas | `payments/onlinePayments.js`, `payments.service.js`; `mp-monto-y-esperas.test.js`, `cobros-fallas-mp.test.js` |
| Devoluciones por MP apagadas de fábrica | setting `payments.mp_refunds_enabled` |
| Topes de productos y pedidos sin mandar, límite por persona | `orders.service.js` `GUEST_MAX_*`, `http/security.js`; `topes-comensal.test.js` |
| Elegir si la mesa paga queda abierta o se libera al instante | setting `tables.close_when_paid` |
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

## 4. Lo que falta de verdad (seguridad, cobros y avisos, revisados en el código el 2026-12-28; «Producto», el 2026-12-22)

**Seguridad**
| # | Qué | Evidencia |
|---|---|---|
| ~~S1~~ | «Imprimir QR» ejecutaba código escondido en el nombre de la mesa: **corregido y publicado el 2026-12-28**. Queda: falta una CSP en `firebase.json` | `admin/qr-print.ts` |
| S2 MEDIA | Invitar un email que ya tiene cuenta en Firebase la reutiliza sin verificar | `platform/users.service.js` `inviteUser` |
| ~~S3~~ | Topes contra el llenado de la base: **hecho y publicado el 2026-12-28**. Queda: los topes empiezan de cero con cada cuenta nueva y no hay limpieza de pedidos viejos sin mandar | `orders.service.js` |
| S4 MEDIA | `/health/db` consulta la base antes del límite de pedidos por minuto | `app.js:31`, antes de `applySecurity` |
| S5 MEDIA | Un usuario puede operar otra sucursal de su misma empresa | KNOWN_ISSUES 5.31 #4 (anotado el 2026-12-18, no re-probado) |
| S6 | El cajero y otros roles tienen `payments:refund` | `0002_seed_system_roles.sql`; cambiarlo es migración |
| S7 MEDIA | Una empresa suspendida sólo deja de aceptar QR nuevos: el personal sigue entrando | `tables.service.js` mira `tenant_status`; `auth/` no |

**Cobros (motor de dinero: requiere autorización expresa)**
| # | Qué | Evidencia |
|---|---|---|
| P0 | El aviso inmediato de MP no llega (causa desconocida). Ya no traba: el servidor consulta solo cada 10 s | KNOWN_ISSUES 5.51 |
| ~~P0c~~ | `submitOrder` pedía una segunda conexión y colgaba el servidor: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.41 |
| ~~P0e~~ | Envíos a cocina simultáneos que fallaban por deadlock: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.44 |
| ~~P0d~~ | Dos avisos de MP simultáneos perdían un pago: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.42 |
| ~~P0b~~ | «Pagar mi parte» cobraba de más: **corregido y publicado el 2026-12-23** | KNOWN_ISSUES 5.38 |
| ~~P1~~ | Rechazado y después aprobado: **corregido y publicado el 2026-12-23**. `TRANSITIONS` no se toca (`payment-state.test.js:26`) | `applyMpPaymentUpdate`, `cobros-fallas-mp.test.js` |
| ~~P2~~ | Segundo pago en el mismo link: **corregido y publicado**, queda para devolver en Conciliación | `recordRepeatedMpPayment` |
| P3 | Monto y tiempos: **hecho y publicado el 2026-12-28**. Queda: no hay `back_urls` (el cliente vuelve de MP con «atrás») | `payments/providers/mercadopago.provider.js` |
| P4 | El celular de cada cliente recibe cuánto debe y pagó cada uno | `GET /api/session/payments/balance` |
| P5 | **Una sola cuenta de MP para todas las empresas** | `config.js:77` |
| P6 | «Pagar mi parte» no mira la configuración `orders.allow_individual_payment` | `payments.session.routes.js` |
| P7 | Mostrador en efectivo no verifica antes si ya pagaron por MP | `chargeOrder`; KNOWN_ISSUES 5.56 |
| P8 | Un pago retenido por otro monto no se puede aceptar; lo que sobra no se puede usar para lo que falta | KNOWN_ISSUES 5.53, 5.54 |
| P9 | Sospecha sin reproducir: una devolución puede pisar un pago simultáneo | KNOWN_ISSUES 5.45 |

**Cocina y avisos**
| # | Qué | Evidencia |
|---|---|---|
| C1 | El orden de urgencia está al revés (NORMAL sale primero). Hoy no se nota: **ninguna pantalla** permite marcar un pedido como urgente | `kitchen.repository.js:152`, `FIELD(...) DESC`; leído, sin prueba |
| ~~C2~~ | Los avisos tapaban Cocina: **corregido en el paso 3** | `core/shell/shell.ts` |
| C3 | Cocina no separa «Por empezar / Preparando» (el contador y la 🔔 ya están) | KNOWN_ISSUES 5.32-4 |
| C4 | Los llamados y las cuentas pedidas viven en la memoria del servidor: se pierden al publicar o reiniciar. Lo demás de la 🔔 sale de la base | KNOWN_ISSUES 5.18, 5.19, 5.25 |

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
