# Handoff para el próximo agente

Última actualización: 2026-12-09 · **Stock: tarjeta Productos + código de ingrediente automático** (402/402; sin publicar, junto con la mesa paga abierta). Antes: **Mesa paga sigue abierta de fábrica** (`tables.close_when_paid`, "✅ Liberar mesa"; 398/398; sin publicar). Sigue: Stock con lista de Productos + código automático de ingredientes (aprobado). Antes: Menú publicado (main 2786f2e + Firebase). Antes: **Menú: códigos automáticos + errores al lado + editar nombre/precio + eliminar producto** (393/393; sin publicar). Antes: **Lista única de mejoras en `KNOWN_ISSUES.md`** (incluye el código de categoría con mayúsculas que se rechaza sin aviso, R17). Próximo propuesto: 2.1 vencimiento de pagos MP (configurable). Antes: 2026-12-08 · **Análisis completo del sistema en `SYSTEM_MAP.md` §15** (riesgos R1–R16 y orden recomendado; leerlo antes de elegir la próxima tarea). Cambiar nombre publicado (main 6202e8c + Firebase). Antes: Cambiar nombre del personal (Personal; control de rango en `updateUser`; 387/387). "Cobró" publicado (main 1bb6a8e + Firebase). Antes: Columna "Cobró" en Caja (`created_by_name` en `GET /api/payments`; 385/385). Qué mozo atendió publicado (main 5c598e1 + Firebase). Antes: Qué mozo atendió la mesa (`claimWaiterIfEmpty`, "Mozo: X" en Salón; 384/384). Propuesto y pendiente de autorización: resumen por persona en Analítica, pedidos de mesas en Mostrador. Letra "Aa" publicada (main ef8dcf4 + Firebase). Antes: Letra extra grande "Aa" del comensal (`html.big-text`). Llamar al mozo publicado (main ee61fa1 + Firebase). Antes: 🙋 Llamar al mozo (`tables/waiterCalls.js` en memoria, cartel en el shell y en Mesas; 379/379). Mandar el pedido en un paso publicado (main 0262650 + Firebase). Siguen de la propuesta para personas mayores: 1 letra extra grande "Aa", 5 botón Agregar grande, 4 lo más pedido, 7 confirmación clara (hecha junto con la 6). Antes: entrar sin nombre publicado (main b6c127f + Firebase). Antes: Entrar a la mesa sin nombre ("👉 Empezar a pedir", el servidor pone "Persona N"; 372/372; sin publicar). Pedido del dueño: mejorar el diseño del comensal para personas mayores (propuesta en KNOWN_ISSUES pendientes de producto 6, esperando autorización). Antes: ayuda como ícono publicado (main 3d06cce + Firebase). Antes: Ayuda como ícono "?" sin texto (sin publicar). Antes: cambiar de mesa publicado (main 839dab2 + Firebase). Antes: **Cambiar de mesa** (`POST /api/tables/sessions/:id/move`, botón 🔀 en Salón, aviso al comensal; 368/368; sin publicar). Orden acordado con el dueño: (1) cambiar de mesa, (2) el mozo habilita la mesa (opción por sucursal: el QR no deja pedir hasta que el mozo la abre), (3) plano de mesas dibujado; después reconocimiento del celular. Antes: acceso por inactividad publicado (main 476d604 + Firebase). Antes: Acceso del comensal vence por inactividad (`tables.guest_idle_minutes`, 409 GUEST_IDLE; 363/363; sin publicar). Siguen: reconocer el celular y que la mesa acepte a quien vuelve o llega. Antes: Link de 📤 Invitar sólo para la mesa de hoy (`/i/<token>`, `tables.invite_minutes`; 357/357; sin publicar). Siguen: acceso del comensal que vence por inactividad y la mesa acepta a quien llega. Antes: Salón: acciones del pedido como botones (sin publicar). Antes: **La mesa se cierra al quedar paga** (servidor + pantalla "¡Mesa pagada, gracias!" en el comensal; 351/351; ver CHANGELOG). Ideas siguientes aprobadas en orden por el dueño: (2) link de 📤 Invitar válido sólo para la mesa de hoy, (3) acceso del comensal que vence por inactividad, (4) la mesa acepta a quien llega. Nuevo pendiente de producto 5 en KNOWN_ISSUES: clientes, cupones y premios. Antes (publicado en main 204f2ee): aviso al comensal que entra a una mesa con gente** (quiénes están, qué pidieron, que todo va a la cuenta de la mesa y cómo se paga) + línea "Los demás pidieron…" en Mis pedidos. Vistos y anotados en KNOWN_ISSUES (comensal 2026-12-06): pedido duplicado por toques rápidos, cartel de la pantalla de nombre que nunca se ve, "Pagar mi parte" sin mirar la configuración. Antes: **Ola 1 en curso en `feat/ola1-ux`; publicado en main 7f03a17 + Firebase el 2026-12-05**: hecho G1/K1/A4 (entrada por rol, `core/home-route.ts`) , G2 (`core/branch-default.ts`) y G3/X5 (`core/labels.ts`); adelantado por pedido del dueño: comensal con menú primero, barra fija y letra más grande (C1/C2), y ayuda como botón "? Ayuda" junto al título + letra 12 % más grande en celulares. Sigue G4 ("Salón" para el mozo y "Mesas y QR" para configuración). **Pendiente pedido por el dueño: manual de uso** (KNOWN_ISSUES, pendientes de producto 4), después de las Olas 1 y 2, un punto por vez con autorización. Antes: publicado en main (ae9128d) + Firebase: cobro en Mostrador, A4, A5, tutoriales. **Auditoría de uso en `docs/AUDITORIA_UX_2026-12-05.md`**: plan en 4 olas, esperando autorización para la Ola 1. Antes: cobro en Mostrador + A4 + A5 + tutorial en todas las pantallas en `feat/cobro-mostrador` (347/347, falta merge con permiso). Regla nueva: toda pantalla lleva tutorial (`core/help/tutorials.ts`). Antes: el mozo carga pedido de mesa + todo en vivo publicado (main f76b005, Firebase desplegado; 345/345, incluye test de aislamiento del canal en vivo entre empresas y mesas). Sigue la lista de trabas de KNOWN_ISSUES "Recorrido del pedido" (orden acordado: cobro de mostrador, mesa cobrada de más que no cierra, pago MP pendiente que no vence, 'Pide la cuenta' falso, cierre forzado y cocina, cancelar lo ya entregado). Antes: avisos de pedidos + menú de trabajo en `feat/avisos-pedidos` (falta merge). Sigue: el mozo carga pedido de mesa (KNOWN_ISSUES pendiente 3). Antes: UX de Cocina/Mesas publicada (main 280618d, Firebase desplegado). Próximo pedido del dueño: ver KNOWN_ISSUES "Pendientes de producto" (avisos de pedidos, menú de trabajo, mozo carga pedido de mesa). Antes: revisión UX de Cocina y Mesas en `feat/ux-personal` (341/341, falta merge). Pendiente de revisión UX: caja, mostrador, panel de administración. Antes: arreglo de pedido vacío en `fix/pedido-vacio` (sobre `feat/detalle-producto`; 340/340). Antes: detalle del producto + botones grandes del comensal en rama `feat/detalle-producto` (falta merge con permiso). Antes: editor de recorte de fotos + arreglo del Bearer del comensal (falla 8) publicados en `main`; Cloudinary configurado y subiendo fotos en producción. Antes, mismo día: fotos del menú en rama `feat/imagenes-menu` (338/338, falta merge con permiso; el dueño configura Cloudinary en Render). La subida real a Cloudinary/Firebase NO se probó contra el servicio: sólo con proveedor falso y la firma con el ejemplo oficial de Cloudinary; probar una foto real tras publicar. Antes: 2026-12-03 · alta de personal (publicada en `main` 61b8b2a) + arreglo de escalada de permisos en rama `feat/alta-personal` (328/328, falta merge con permiso) · mapa completo en `SYSTEM_MAP.md` y tutorial de despliegue en `DEPLOY.md` (rama `docs/mapa-y-deploy`). Antes: 2026-11-20 · falla 8 parte 2A probada (rama `wip/mesas-autocierre`, falta mergear con permiso).

## Estado
- Producción arriba: backend `https://pedidoscafe.onrender.com`, frontend `restiapedidos.web.app`. El dueño aún no lo usa con clientes reales.
- Suite backend: 341 tests, 341/341 con `backend/scripts/test-local.sh` (también con `DB_CONNECTION_LIMIT=1`).
- Falla 2 y `docs/` publicados en `main`.
- Auditoría completa de solo lectura hecha el 2026-11-03; hallazgos en `KNOWN_ISSUES.md`.

## Plan de corrección (orden fijado por el dueño)
| # | Tema | Estado |
|---|---|---|
| 1 | Pedidos con mesa cerrada / participante quitado | Hecho y publicado (`74e1513`) |
| 2 | Aislamiento multiempresa en pedidos | Hecho y publicado (`7be7f81`) |
| 3 | Webhook y transiciones de MercadoPago | Hecho y publicado (refund de MP pasa a la 5) |
| 4 | Efectivo y movimientos de caja | Hecho y publicado (frontend: deploy manual a Firebase) |
| 5 | Cancelaciones, devoluciones y saldos. **Devoluciones congeladas por decisión del dueño (2026-11-06)**: no tocar `refundPayment` ni el refund de MP hasta que lo pida | Hecho y publicado sin devoluciones (+ ruta 7b) |
| 6 | Respuestas HTTP y falta de stock | Hecho y publicado (sin stock ahora es 409) |
| 7 | Analítica y conciliación | Hecho y publicado |
| 8 | Validaciones adicionales y seguridad | **En curso**. Parte 1 (purga, outbox 10 s, conexión anidada) hecha. Siguen: mesas y login configurables, seguridad del comensal, sesiones mezcladas, `/api/stream`, permisos/locks |

## Diseño aprobado 2026-11-10: mesas y login (falla 8, partes 2A y 2B)
Dueño: "todo con avisos y configurable sin romper nada". Todo por sucursal vía `settings` (con default si no hay fila).

**2A — Mesas** (job periódico + regla al escanear QR):
1. Sin consumo (ningún pedido confirmado, saldo 0) e inactiva `tables.auto_release_minutes` (60) → `ABANDONED`, mesa libre.
2. Pagada (saldo 0 con pedidos) e inactiva `tables.paid_autoclose_minutes` (30) → `CLOSED`.
3. Con saldo: NUNCA se cierra sola. Inactiva `tables.stale_hours` (3) → "mesa colgada": se ve en Mesas y en Conciliación; un QR nuevo NO entra a esa sesión ("pendiente de cierre, llamá al mozo").
4. `tables.day_close_hour` (4): a esa hora se aplican 1 y 2 sin esperar inactividad; las con saldo quedan marcadas.
Bug encontrado y NO corregido: el próximo cliente que escanea una mesa abierta entra a la sesión vieja (lo resuelve 2A.3).


### Estado de 2A: publicada en `main` (b885faf) el 2026-11-20
Probada: 6/6 y suite 322/322 (también con `DB_CONNECTION_LIMIT=1`). Backend en Render. **Frontend sin subir a Firebase**: la CLI estaba logueada con `tupctw@gmail.com`, sin acceso a `restiapedidos`; el dueño tiene que hacer `firebase login:add` con la cuenta del proyecto o subirlo él (`DEPLOY.md` §6). Pendiente de decisión del dueño: imágenes del menú (¿plan Blaze de Firebase?) o 2B primero.
- Backend: `tables/tables.housekeeping.js` (reglas puras + política por sucursal con `settingsRepo.getAll`), `tables.repository.js` (`listHousekeepingCandidates`, `housekeepingFacts`, `sessionIdleMinutes`, `idle_minutes` en `listOpenSessions`), `tables.service.js` (`autoFinishSession`, `runHousekeeping`, `reactivateSession`, `listStaleSessions`, `stale`/`idleMinutes` en mesas abiertas, `SESSION_STALE` en `startSession`), `jobs/tableHousekeeping.js` (cada 5 min, arrancado en `server.js`), ruta `POST /api/tables/sessions/:id/reactivate`, `staleSessions` en Conciliación, claves nuevas en `settings.routes.js`.
- Actividad = `GREATEST(table_sessions.last_activity_at, MAX(orders.updated_at))`, en minutos calculados en SQL (inmune a zona horaria). Hora de cierre en la zona de `branches.timezone`.
- Frontend: tarjeta "Mesas: cierre automático" en Configuración; marca "Cuenta colgada" + ayuda + botón "Sigue ocupada" en Mesas (staff y admin); línea en Conciliación. Compila.
- NO se tocó el aviso existente "mesa abierta hace mucho" (`orders.abandon_timeout_minutes`, por tiempo desde que se abrió): es otro contrato.
- Test: `test/tables-housekeeping.test.js` (tenant 998915, 6 tests).
- Herramientas nuevas: `backend/scripts/test-local.sh` (MySQL descartable + Firebase simulado, aborta si la base no es la descartable) y `backend/test/support/fake-firebase.js`.

**2B — Login del personal** (no empezado):
1. Inactividad por tipo: admin/caja `auth.idle_minutes_admin` (30), mozo `auth.idle_minutes_waiter` (240), cocina sin cierre.
2. Hora de cierre del local: el backend rechaza tokens con `auth_time` anterior al último cierre (no se saltea desde el front).
3. Aviso 1 min antes con botón "Sigo acá".

## Revisión UX del comensal (2026-11-20, sin implementar)
Pantalla del comensal (`client/table-session.ts`, `client/order-panel.ts`), en orden de impacto:
1. El menú queda al fondo, debajo de "Invitá", personas y modo. Poner el menú primero.
2. Al tocar "+" no hay respuesta visible (el carrito está arriba) y el error sale al final. Barra de carrito fija abajo, cantidad +/−.
3. No muestra descripción, etiquetas, tiempo de preparación ni modificadores (el backend los manda en el menú público).
4. "Revisar y confirmar" y "Ya pedimos todo — avisar a cocina" se contradicen. Un solo "Enviar a cocina".
5. **Bug:** el estado del pedido no se actualiza solo. `openStream` (core/table-session.ts) sólo escucha `participant_joined`, `order_mode_changed` y `session_closed`.
6. Falta "Llamar al mozo", "Pedir la cuenta" y pagar en efectivo/tarjeta; la propina (`tips.mode`) no aparece.
7. Precios "ARS 1000.00" (formato es-AR), ids "#a3F9k", `confirm()` nativo.
Recomendación dada al dueño: 1, 2, 4, 5 y 7 primero (sólo frontend), después imágenes.

## Agenda de funciones nuevas (pedidas 2026-11-06, después del plan)
1. **Imágenes de productos.** La DB ya tiene `products.image_url` y el backend lo acepta, pero no hay subida ni se muestra en ninguna pantalla. No guardar imágenes en MySQL (límite 10 MB) ni en disco de Render (se borra). Propuesta: Firebase Storage, con subida autorizada por el backend (permiso de catálogo vive en MySQL, no en Firebase) a `tenants/{id}/products/`. Verificar si el bucket `restiapedidos.firebasestorage.app` exige plan Blaze. Tampoco hay campo de foto ni descripción en `admin/catalog-page.ts`.
2. **Imágenes livianas automáticas.** Achicar en el navegador antes de subir (WebP, ~800 px y miniatura ~300 px, ~50-100 KB), carga diferida (`loading="lazy"`) y tamaño fijo en la grilla. Así la web y la app no se ponen pesadas.
3. **Carrusel "Ofertas del día"** arriba del menú del comensal.
4. **Promociones visibles** para el comensal. El módulo `promotions` ya existe (admin + aplicación por el staff); falta mostrarlas en el menú.

Regla: una por vez, con test que falle antes, suite completa e informe; no empezar la siguiente sin visto bueno.

## Entorno local (cuidado)
- `.env` de la raíz apunta a `127.0.0.1:3307`, ocupado por `mysql_local` (otro proyecto: no tocar).
- Probar con un MySQL descartable en otro puerto y `DB_*` por variable de entorno (dotenv no las pisa).
- Firebase: dejar `FIREBASE_SERVICE_ACCOUNT*` vacías o usar un preload que simule `firebase-admin`.
- Pendiente del dueño: agregar `https://localhost` a `CORS_ORIGINS` en Render (app Android) y regenerar el APK.
- Pendiente del dueño: revisar en la consola de Firebase si quedaron usuarios `test-*` de la corrida del 2026-10-30.
