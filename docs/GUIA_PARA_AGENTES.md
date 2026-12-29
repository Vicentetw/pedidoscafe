# Guía rápida para el próximo agente

Escrita el 2026-12-28 (sobre `dcf2ab2` más el paso 3 de avisos). Sirve para saber **qué pieza hace qué, dónde está y qué no romper** sin recorrer todo el código. No repite el detalle:

- qué está hecho, qué falta y qué se publicó → `AGENT_HANDOFF.md`
- rutas, tablas, estados, settings, variables, eventos → `SYSTEM_MAP.md`
- fallas y pedidos abiertos → `KNOWN_ISSUES.md` · historia por fecha → `CHANGELOG.md`

Si algo de acá no coincide con el código, manda el código: corregí la guía en el mismo cambio.

## 1. El sistema en un minuto

Un cliente escanea el QR de la mesa (`/t/:token`) y pide. El primer pedido espera que el mozo confirme que hay gente. Después va a **Cocina** (un ticket por estación), que lo marca listo; el mozo lo lleva desde **Para entregar** o **Salón**; **Caja** cobra en efectivo o el cliente paga con Mercado Pago. Los pedidos de **Mostrador** no tienen mesa. Todo es por empresa (`tenant_id`) y sucursal (`branch_id`).

- Backend: Express + MySQL sin ORM. Cada módulo tiene `*.routes.js` (permisos y validación zod), `*.service.js` (reglas) y `*.repository.js` (SQL). Las rutas se montan en `src/routerRegistry.js`.
- Frontend: Angular con signals, un archivo por pantalla con su plantilla adentro.
- Tiempo real: `backend/src/http/sse.js` → `frontend/src/app/core/live-events.ts` (un canal por pestaña).

## 2. ¿Dónde toco para…?

| Quiero cambiar | Backend (`backend/src/`) | Pantalla (`frontend/src/app/`) |
|---|---|---|
| Entrar por QR, personas, juntar mesas, llamados, cuenta | `modules/tables/tables.service.js`, `waiterCalls.js`, `billRequests.js` | `features/client/table-session.ts`, `core/table-session.ts` |
| Que una mesa se libere sola | `modules/tables/tables.housekeeping.js` | `features/admin/settings-page.ts` |
| Pedir, enviar, cancelar, topes | `modules/orders/orders.service.js` (`submitOrder`) | `features/client/order-panel.ts`, `send-sheet.ts` |
| Cocina, listo, entregar | `modules/orders/kitchen.service.js` (`advanceTicket`) | `features/staff/staff-kds.ts`, `to-deliver.ts` |
| Salón | `modules/tables/` | `features/staff/staff-tables.ts`, `features/shared/session-order-detail.ts` |
| Mostrador | `orders.service.js`, `payments.service.js` `chargeOrder` | `features/staff/order-entry.ts`, `counter-charge.ts` |
| 📋 Pedidos de hoy | `orders.repository.js` `listTodaySummary`, `orders/today.js` | `features/admin/orders-today.ts` y `orders-today.logic.ts` |
| Cobrar una mesa | `modules/payments/payments.service.js` `chargeSession` | `features/admin/payments-page.ts`, `features/client/pay-sheet.ts` |
| Mercado Pago | `payments.service.js` (`settleInflightMp`, `applyMpPaymentUpdate`, `checkMpPayments`), `providers/mercadopago.provider.js`, `onlinePayments.js` | `features/platform/tenants-page.ts` (Habilitar) |
| Conciliación | `modules/payments/reconciliation.service.js` | `features/admin/reconciliation-tasks.ts` |
| Pedido pagado que se cancela o achica | `modules/payments/paidOrderMoney.js` (lo llama `orders.service.js`) | Conciliación, caso «Para devolver» |
| Caja diaria (abrir, cerrar) | `modules/cash/` | `features/admin/cash-page.ts` |
| Números del menú y 🔔 | `modules/notices/notices.service.js` | `core/menu-counts.ts`, `core/notices.logic.ts`, `core/shell/notices-panel.ts` |
| Tiras y ventanas de aviso | los eventos los publica cada módulo | `core/shell/shell.ts` (`strips`, `question`) |
| Quién ve qué | `auth/`, `shared/permissions.js`, roles en migraciones | `core/current-user.ts`, `core/permission-guard.ts` |
| Una opción por empresa | `modules/platform/settings.routes.js` `KEYS` | `features/admin/settings-page.ts` |
| Textos de ayuda «?» | — | `core/help/tutorials.ts` |

`/staff/caja` y `/admin/caja` son la misma pantalla; con qué se abre según la dirección está en `features/admin/cash-entry.logic.ts` (`?aviso` = aviso de pago, `?abrir` = campanita). `/staff/mesas` (Salón) y `/admin/mesas` (Mesas y QR) son distintas.

## 3. Cómo funcionan los avisos

Hay dos cosas distintas, y conviene no mezclarlas:

1. **Lo pendiente** se lee siempre del servidor. Es la verdad y baja cuando alguien lo resuelve.
   - `GET /api/notices/summary` → números del menú, ☰ y 🔔 (`core/menu-counts.ts`: relee con los eventos en vivo, agrupado, y cada 60 s; un número de más de 90 s no se muestra).
   - `GET /api/notices/list` → renglones de la campanita, uno por mesa o pedido de mostrador. Se pide **sólo con el panel abierto** y se relee cuando cambia el resumen.
   - Las dos usan los mismos límites de demora (`LATE`). Si cambia el criterio de una pantalla, hay que cambiarlo en `notices.service.js`.
2. **El aviso del momento** (sonido y tira) vive en la pestaña. Si estaba cerrada o sin señal, se pierde; lo pendiente sigue en 🔔.

| Evento en vivo | Qué se ve | A quién |
|---|---|---|
| `waiter_called` | tira «te llama» | `tables:view` |
| `waiter_called` con `newGuest` o `full`; `qr_first_order` | **ventana** para contestar (en Cocina, tira con «Responder») | `tables:open_session` |
| `unknown_guest` | tira roja «no conocen a Juan», y primera en la 🔔 | `tables:view` (`core/unknown-guests.ts`) |
| `ticket_ready` | tira «listo para llevar»; varias se juntan en una | el mozo de la mesa; sin mozo, o a los 3 min, todos los de salón |
| `bill_requested` | tira «pide la cuenta» | quien puede atenderla (`tables:open_session` o `payments:charge`) |
| `counter_ready` | tira de mostrador, una sola | `orders:create` (`core/counter-ready.ts`) |
| `payment_approved`, `payment_review` | tira de pago | quien cobra y el mozo (`core/payment-alerts.ts`) |
| `order_confirmed` | tira «pedido nuevo» (no en Cocina ni en Pedidos) | `orders:view` (`core/order-alerts.ts`) |

Se ven hasta 3 tiras (2 en el celular, 1 en Cocina) y después «Hay N avisos más». Al cerrar «listo» o «cuenta» vuelven a los 90 s si nadie los resolvió. **Un aviso nuevo va como tira en `strips`; ventana sólo si alguien está esperando una respuesta.**

Límites aceptados: llamados y cuentas pedidas están en la memoria del servidor y se pierden al reiniciarlo (publicar con el local cerrado); «no lo conozco» lo manda el servidor una sola vez y vive en la pestaña: si estaba cerrada, no figura en 🔔. Los avisos de pago no están en 🔔 (no son algo por hacer); se ven en Caja.

## 4. Reglas de la plata que no se ven a simple vista

- `paid_amount` de la mesa lo cambia sólo `payments.service`, y `total_amount` lo recalcula `orders.repository`: no escribirlos desde otro módulo.
- **Una mesa paga no es una mesa libre:** la libera el mozo, o sola según `tables.close_when_paid` y `paid_autoclose_minutes`.
- Los bloqueos van **mesa → pedido**; cocina va ticket → ítems → pedido y reintenta ante deadlock. Dentro de una transacción, toda lectura que decide plata va con bloqueo (`FOR UPDATE`): una lectura común usa una foto vieja.
- Producción tiene **3 conexiones**. Dentro de una transacción usá siempre `conn`; pedir otra conexión colgó el servidor entero (5.41).
- De Mercado Pago no se cree el aviso: se consulta. Se acredita sólo si coinciden monto y moneda; si no, queda para revisar.
- Antes de cobrar una mesa se verifica si había un cobro de MP en curso (`settleInflightMp`). Mostrador en efectivo todavía no (5.56).
- Lo que sobra es una devolución `PENDING` y **no** está sumado en lo pagado. «Ya devolví la plata» sólo anota. «Usar para lo que falta» lo suma a la cuenta de la misma mesa y deja la línea `APPLIED` (ni devolución ni pendiente).
- Devolver por MP desde el sistema está apagado de fábrica (`payments.mp_refunds_enabled`).
- MP usa **una sola cuenta para toda la plataforma**: por eso sólo cobra online la empresa que habilita el superadmin.

## 5. Trabajar sin romper nada

1. Buscá primero si ya existe (`AGENT_HANDOFF.md` §3 y el código).
2. Prueba que falle → cambio mínimo → suite completa → auditor → informe → «sí» del dueño. Uno para guardar en git y otro para publicar, salvo que diga las dos cosas.
3. Pruebas: `bash backend/scripts/test-local.sh [archivo]` con Docker abierto. Cada archivo usa su propia empresa de prueba (998xxx): buscá una libre con `grep -rn "9989" backend/test`. Nunca dos corridas a la vez sobre la misma base; si se cortó una, `docker rm -f pc-test-local`.
4. La lógica de pantalla que se pueda equivocar va en un `*.logic.ts` sin Angular y se prueba desde el backend con `import()` (necesita Node 22.18 o más).
5. Compilar: `npm --prefix frontend run build`.
6. Guardá con `git add` de archivos concretos. Nunca leas `.env` ni `serviceAccountKey.json`.

**Publicar** (sólo con el «sí»; mejor con el local cerrado):
1. Si hay migración, primero la corre el dueño (`DEPLOY.md` §3.2).
2. Servidor: `main` avanza sin mezclas hasta `feat/ola1-ux`, `git push`, volver a la rama. Esperar unos 5 minutos y mirar `/health` y `/health/db`.
3. Página: compilar y `firebase deploy --only hosting --project restiapedidos` con la cuenta que tiene acceso. Comparar el `main-*.js` online con el de `frontend/dist`.
4. Desde afuera no se ve qué commit corre Render: que el dueño mire Render → Events.

## 6. Trampas conocidas

- `req.ip` en Render es de Cloudflare: usar `clientIp`.
- El servidor corre en UTC; «hoy» depende de la sucursal: usar `orders/today.js`.
- El superadmin no tiene empresa: elige una y viaja como `?tenantId=`. El dueño puede no tener sucursal: las rutas reciben `?branchId=`.
- El orden por urgencia de Cocina parece invertido (`kitchen.repository.js`, `FIELD(...) DESC`), pero ninguna pantalla marca urgentes.
