> Archivo histórico: traspaso anterior al 2026-12-22. **No es el estado actual** (ver `../AGENT_HANDOFF.md`). Se conserva por los diseños 2A y 2B y la revisión UX del 2026-11-20.

# Handoff para el próximo agente

Última actualización: 2026-12-21 · **Publicado 2026-12-21 (migraciones 0018–0021 corridas en Clever): tope de personas por mesa, confirmación del mozo del primer pedido por QR (tres niveles por sucursal, «qué pidió cada uno»), juntar mesas. Suite 629/629. Manual de uso en PDF: `docs/manual/` (regenerar con `node docs/manual/generar-manual.mjs` al cambiar tutoriales). Pendientes: resto del 5.31 #1 (tope de ítems sin mandar, rate limit del QR, Turnstile, /health/db), XSS de «Imprimir QR» (5.31 #2), sucursales (5.31 #4), invitaciones (5.31 #5); «3 + 4» en cocina/Para entregar/Caja; campo Zona en Mesas y QR; «Ahora en el local»; avisos en la base; plano.**

## Estado
- **2026-12-22 (rama `feat/ola1-ux`, sin commit ni publicación):** F0-pre programada (devoluciones por MP apagadas por empresa, «Registrar devolución hecha por fuera»), 646/646, auditoría del código APROBADA CON CONDICIONES (H1 corregido: el interruptor solo se guarda si cambia); falta el «sí» del dueño para guardar/publicar. También sin guardar: el panel «Pagar» del cliente (`pay-sheet.ts`). Plan grande MP por empresa + pago anticipado: v6 RECHAZADO acotado; falta el v7 (scratchpad `plan-v6-…`, informe del auditor en la conversación).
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
