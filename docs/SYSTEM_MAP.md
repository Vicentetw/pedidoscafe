# Mapa completo del sistema

> **Punto de entrada para cualquier agente o programador.** Describe cómo está armado el sistema **hoy**, verificado completo contra el código el 2026-12-08 (commit `6202e8c`) y actualizado con cada cambio hasta el 2026-12-22, sin otra relectura completa. Qué falta hoy: `AGENT_HANDOFF.md` §4. El análisis de §15 es una foto del 2026-12-08.
> El estado del trabajo en curso está en `AGENT_HANDOFF.md`; los bugs conocidos, en `KNOWN_ISSUES.md`.
> **Regla:** quien cambie una ruta, tabla, setting, job, evento, permiso o pantalla actualiza la sección correspondiente de este archivo **en el mismo commit**. Ver §14.

---

## 1. Qué es

**pedidoscofee** (nombre visible: "Restia Pedidos") es un SaaS multiempresa para cafés, bares y restaurantes. Cubre todo el circuito del local:

- el cliente escanea el QR de la mesa y pide desde su celular, sin instalar nada;
- cocina y barra ven los tickets en una pantalla (KDS);
- el mozo maneja las mesas;
- caja cobra en efectivo o con MercadoPago;
- además hay stock, caja diaria, facturación, clientes, puntos, promociones y reportes.

```
                       ┌──────────────────────────────┐
  Cliente (celular) ──►│  Frontend Angular 20          │◄── Staff / Admin (navegador
  /t/:token  (QR)      │  Firebase Hosting             │    o app Android Capacitor)
  /m/:slug/:sucursal   │  restiapedidos.web.app        │
  /pedido/:publicId    └──────────────┬───────────────┘
                                      │ HTTPS JSON + SSE (EventSource)
                       ┌──────────────▼───────────────┐      ┌──────────────────┐
                       │  Backend Express 5 (Node 20)  │─────►│ Firebase Auth     │ valida ID tokens
                       │  Render (free, autodeploy     │      │ (Admin SDK)       │ y crea usuarios
                       │  de main) pedidoscafe.        │      └──────────────────┘
                       │  onrender.com                 │      ┌──────────────────┐
                       │  + 4 jobs en el mismo proceso │◄────►│ MercadoPago API   │ checkout + webhook
                       └──────────────┬───────────────┘      └──────────────────┘
                                      │ mysql2 pool (3 conexiones en prod)
                       ┌──────────────▼───────────────┐
                       │  MySQL 8 — Clever Cloud       │  plan free: 10 MB, 5 conexiones
                       └──────────────────────────────┘
```

### Límites duros de la infraestructura actual

Estos cuatro condicionan todo el diseño:

| Límite | Consecuencia |
|---|---|
| Clever Cloud free: **10 MB** | El esquema vacío ya ocupa 4,23 MB y unos 900 pedidos llenan el resto (ver memoria `db-10mb-sizing`). Purgar `domain_events` ayuda. **No guardar imágenes ni blobs en MySQL.** |
| Clever Cloud free: **5 conexiones** | En Render, `DB_CONNECTION_LIMIT=3`. **Nunca pedir una segunda conexión dentro de una transacción**: con un pool chico se cuelga. El detector es correr la suite con `DB_CONNECTION_LIMIT=1`. |
| Render free **duerme a los 15 min** | La primera request tarda unos segundos. Los jobs corren dentro del proceso: si duerme, no corren. |
| **Una sola instancia** | SSE y rate-limit viven en memoria; con 2 instancias se romperían. |

---

## 2. Repositorio

```
pedidoscofee/
├── backend/                 API Express (CommonJS, sin ORM — "Camino C")
│   ├── server.js            arranque: chequea DB → Firebase Admin → app → jobs → apagado ordenado
│   ├── src/
│   │   ├── app.js           orden de middlewares (§4)
│   │   ├── config.js        TODAS las variables de entorno (§11); lee el .env de la RAÍZ
│   │   ├── db.js            pool mysql2 único (named placeholders, dateStrings)
│   │   ├── withTransaction.js  única forma de abrir transacción: withTransaction(async conn => …)
│   │   ├── errors.js        DomainError + Validation(422)/NotFound(404)/Forbidden(403)/Unauthorized(401)/Conflict(409)
│   │   ├── logger.js        log JSON con request_id
│   │   ├── routerRegistry.js   monta los módulos bajo /api (§5)
│   │   ├── auth/            firebase.js · appUserMiddleware.js · sessionToken.js (JWT del comensal)
│   │   ├── http/            security.js · sse.js · errorHandler.js · countryFirewall.js · turnstile.js · asyncHandler.js
│   │   ├── events/          outbox.js (domain_events) · bus.js (EventEmitter SIN suscriptores)
│   │   ├── audit/audit.js   writeAudit({req, tenantId, entityType, entityId, action, before, after}, conn?)
│   │   ├── jobs/            releaseExpiredReservations · purgeDomainEvents · tableHousekeeping
│   │   ├── repositories/appUserRepository.js   usuario + permisos efectivos
│   │   └── modules/<m>/     <m>.routes.js → <m>.service.js → <m>.repository.js (+ <m>.schema.js zod)
│   ├── migrations/          0001…0017 .sql + run-sql.js (checksum; NUNCA editar una ya aplicada)
│   ├── seeds/               dev-seed.js (empresa/superadmin) · demo-content.js (demo; no corre en production)
│   ├── scripts/test-local.sh   ÚNICA forma segura de correr tests (§12)
│   └── test/                99 archivos node:test, 646 tests (2026-12-22); helpers/ y support/fake-firebase.js
├── frontend/                Angular 20 standalone + signals; Capacitor 8 (android/)
│   └── src/app/
│       ├── app.routes.ts    3 superficies (§8)
│       ├── core/            api, auth (Firebase Web SDK), auth-interceptor, guards, shell, table-session (comensal)
│       └── features/{client,staff,admin,platform,shared}
├── shared/permissions.js    catálogo ÚNICO de permisos "modulo:accion" (§9)
├── render.yaml              blueprint del backend en Render
├── firebase.json / .firebaserc   hosting del frontend (proyecto restiapedidos)
├── .env.example             plantilla del .env de la raíz (el .env real NO se commitea)
├── DEPLOY.md                tutorial de despliegue y réplica desde cero
├── docs/                    documentación viva (este archivo + handoff, issues, etc.)
└── ARQUITECTURA_V1.md, FASE*.md   actas históricas de diseño: NO describen el estado actual
```

---

## 3. Multiempresa y las cuatro identidades

Toda tabla de negocio lleva `tenant_id`, y cada consulta del repositorio filtra por él. **El `tenant_id` nunca sale del body.** Lo fija:

- **para el staff:** `resolveTenantId(req)` a partir de `app_users.tenant_id`. El superadmin no tiene empresa propia y opera pasando `?tenantId=`, que el interceptor del frontend agrega solo;
- **para el comensal:** los claims firmados del JWT de mesa.

| Superficie | Rutas | Cómo se identifica | Dónde se valida |
|---|---|---|---|
| Staff / admin | `/api/*` (salvo las públicas) | 1) `x-api-key` (opcional; hoy vacío) 2) Firebase ID token (`Authorization: Bearer`) 3) fila en `app_users`, con roles y overrides | `http/security.js` → `auth/firebase.js` → `auth/appUserMiddleware.js`; en cada ruta, `requireTenantId` + `requirePermission('x:y')` |
| Comensal | `/api/session/*` | JWT `table_session_token` (claims: sid, spid, tid, bid, tbl, pid; TTL `SESSION_TOKEN_TTL_HOURS`, default 6 h). En SSE va como `?access_token=` | `auth/sessionToken.js tableSessionMiddleware`: **se revalida contra la base en cada request**. A un participante quitado se le corta todo (401); con la mesa terminal sólo se puede leer; sin movimiento `tables.guest_idle_minutes` (45) no puede pedir ni tocar la mesa (409 `GUEST_IDLE`), sí leer y pagar |
| Público | `/api/public/*` | QR opaco (`qr_tokens`), slug de empresa + código de sucursal, o `public_id` (ULID) del pedido | Firewall por país (`COUNTRY_ALLOWLIST`, geoip) y Turnstile opcional al crear la sesión |
| Webhook | `/webhooks/mercadopago` | Firma opcional (`MP_WEBHOOK_SECRET`) **y además se vuelve a consultar el pago a la API de MP** | `payments/webhook.routes.js` (body crudo) |

`isPublicPath` exige que después del prefijo venga `/`: así `/api/publicidad` no se toma por público.

Si Firebase no está configurado (`FIREBASE_SERVICE_ACCOUNT*` vacías), el backend deja pasar sin identidad y corta en `requirePermission` con 401. Los tests usan esto, o el preload `fake-firebase.js`.

---

## 4. Ciclo de una request (backend)

Orden de montaje en `app.js` (no cambiarlo):

1. `/webhooks` con body **crudo**, antes de `express.json`, porque la firma de MP lo necesita.
2. `express.json` (límite 1 MB) y `httpLogger`.
3. `/health` (público): `GET /health` responde `{ok}` y `GET /health/db` pinga la base.
4. `applySecurity`: helmet → CORS (orígenes exactos de `CORS_ORIGINS`; localhost sólo si la lista incluye alguno) → API key → Firebase → app_users. Los tres últimos se saltean en las rutas públicas. Límites por minuto (tras CORS): 1500 por conexión y 300 por persona (comensal por su pase firmado; personal por su cuenta, después de Firebase; sin identificar, por conexión). La conexión es `clientIp`: en Render, `CF-Connecting-IP`.
5. `/api` → `routerRegistry`.
6. `notFound` y `errorHandler`. Todo error de dominio sale como `{error, code, details}`, con un mensaje humano en castellano y sin stack.

Patrón de servicio:

```js
const r = await withTransaction(async (conn) => {
  const s = await tablesRepo.lockSession(tenantId, id, conn);   // locks: SESIÓN → PEDIDO → STOCK
  …repos con conn…
  await enqueue(conn, { tenantId, branchId, type: 'X', payload });  // outbox en la misma transacción
  return …;
});
await writeAudit({...});                                          // después del commit (o con conn)
publish({ tenantId, branchId, topic, event, data });              // SSE después del commit
```

**Invariantes globales:**
- El dinero se maneja en centavos enteros (`catalog/pricing.js toCents/fromCents`).
- El precio lo calcula siempre el backend a partir de los códigos de producto y variante.
- Los ciclos entre módulos se resuelven con `require` dentro de las funciones. No moverlos al tope del archivo.

---

## 5. Módulos del backend y endpoints

Formato: `MÉTODO ruta [permiso]`. Sin permiso indicado significa:
- en las rutas de staff, el permiso del grupo (`view`/`manage` del módulo, constantes en el archivo de rutas);
- en las de comensal o públicas, el gate de esa superficie.

### platform — `/api/platform` (empresas, sucursales, usuarios, roles, settings)
- `tenants`: GET/POST `/tenants`, GET/PATCH `/tenants/:id` — **sólo superadmin** (`requireSuperadmin`).
- `branches`: GET `/branches`, GET `/branches/:id` [branches:view]; POST, PATCH, DELETE [branches:manage]. Cada sucursal tiene `code` y `timezone` (default `America/Argentina/Buenos_Aires`).
- `users`:
  - GET `/users/me`: el usuario actual con sus permisos efectivos (lo usa el frontend para pintar el menú);
  - GET `/users` [staff:view];
  - POST `/users` [staff:manage]: crea el usuario en Firebase con contraseña aleatoria y devuelve un link para que elija la suya;
  - PATCH `/users/:id` [staff:manage].
    Con `displayName`: botón "Cambiar nombre" (desde 2026-12-08). El propio, siempre; el de otro, sólo si uno tiene todos sus permisos (`assertOutranksUser`). Es el nombre que sale en "Cobró" y "Mozo".
  - **Reglas anti-escalada** (`platform/grantGuard.js`, desde 2026-12-03): sólo se asigna un rol si quien lo asigna tiene todos sus permisos (el superadmin queda libre); `platform_superadmin` nunca se asigna desde una empresa; nadie cambia sus propios roles ni se da de baja; no se modifica (roles o alta/baja) a alguien con permisos que uno no tiene; los roles propios no se crean ni editan con permisos que uno no tiene.
- `roles`: GET `/roles/permissions`, GET `/roles` [staff:view]; POST, PATCH, DELETE `/roles` [staff:manage].
- `settings`: GET `/settings?branchId=` [settings:view]; PUT `/settings/:key?branchId=` [settings:manage], sólo con las claves de §10.

### catalog — `/api/catalog` [catalog:view / catalog:manage] y `/api/public/menu`
- Menús, categorías y productos (CRUD). Desde 2026-12-09 el `code` se pasa a minúsculas y en menú, categoría y producto es opcional: si falta, se arma desde el nombre sin tildes y, si ya existe (también borrado), con `-2`, `-3`… (`catalog/codes.js`, `repo.takenCodes`). El `code` es único entre los **activos**: el de uno borrado (borrado lógico) se reusa y la fila borrada pasa a `código~id` (`freeDeletedCode`, desde 2026-12-09). Pantalla Menú: código opcional en "Más opciones" (y editable en el producto: `PATCH` acepta `code`, 409 `CODE_TAKEN`); "+ Agregar producto" abre `admin/product-new-sheet.ts` (con foto); editar producto = nombre, **descripción** (opcional; vacía → NULL, desde 2026-12-10), **categoría** (desde 2026-12-10: sólo activa y del mismo menú, si no 422; audita `change_category`), precio (`PUT …/price`, `catalog:update_price`), visible, stock, foto y 🗑 Eliminar (`DELETE /products/:id`, borrado lógico).
- `PUT /products/:id/price` [catalog:update_price].
- `PUT /products/:id/branch-override`: precio o disponibilidad por sucursal.
- `PUT /products/:id/image` [catalog:manage]: cuerpo = la foto cruda (JPG/PNG/WebP por magic bytes, máx. 2 MB → 413/415/422). Se guarda en el proveedor de `IMAGE_STORAGE` bajo `pedidoscofee/t<tenantId>/` y sólo la URL va a `products.image_url`; la foto anterior se borra sólo si es nuestra y de esa empresa. `DELETE /products/:id/image` la quita. Sin proveedor configurado → 503 `IMAGE_STORAGE_OFF`. Código: `catalog/imageStorage.js` (Cloudinary por REST firmada, Firebase Storage por firebase-admin; sin SDKs nuevos).
- Variantes, grupos de modificadores, etiquetas.
- Públicas:
  - `GET /api/public/menu/:tenantSlug/:branchCode`: el menú con precio por sucursal, disponibilidad por stock y categorías activas según la hora local;
  - `POST …/price`: vista previa del precio de una línea.
- El producto trae `description`, `imageUrl`, `tags`, `prepMinutes` y `modifierGroups`. El comensal ve la foto (`imageUrl`) y la descripción en el panel de la mesa (en la tarjeta, 2 renglones; completa en la ficha) y en el menú público; el texto alternativo de la foto es la descripción o, si no hay, el nombre. El resto todavía no.
- Fotos en el frontend: `core/image-utils.ts` — `shrinkImage` achica en el navegador a 1200 px WebP 80% (sin GPS/EXIF) antes de subir; `thumbUrl` pide a Cloudinary una miniatura cuadrada `f_auto,q_auto` (con Firebase devuelve la misma URL). Todas las `<img>` del menú usan `loading="lazy"`: se descargan sólo al entrar en pantalla. Carga, ajuste (editor de recorte 4:3 `features/admin/photo-cropper.ts`) y quita: Menú → producto → editar. Todas las miniaturas son 4:3. El editor permite achicar hasta ver la foto entera con fondo blanco/negro/difuminado (`drawFramed`/`framedToBlob`).
- `pricing.js` es la base de todo cálculo de dinero.

### tables — `/api/tables` [tables:view/manage/open_session], `/api/public`, `/api/session`
- **Staff:**
  - CRUD de mesas y `POST /:id/qr/rotate`;
  - sesiones: GET `/sessions/open` (trae `idleMinutes`, `stale`, `ready_count`, y desde 2026-12-17 `kitchen_count` —pedidos mandados sin terminar— y `draft_count` —borradores con algo cargado, que no entran en el cobro—; lo usan Salón y Caja), GET `/sessions/:id`, POST `/sessions` (abrir desde el salón);
  - PUT `/sessions/:id/waiter` [tables:assign_waiter];
  - POST `/sessions/:id/close` (sólo saldada) y POST `/sessions/:id/force-close` [tables:force_close] (con motivo, auditado);
  - POST `/sessions/:id/reactivate`: "Sigue ocupada".
  - POST `/sessions/:id/join` y `/sessions/:id/unjoin` `{tableId}` [tables:open_session] (2026-12-21): juntar mesas. El QR de la mesa juntada entra a la cuenta; lugares sumados; `GET /sessions/open` trae `joined_tables`. Mesa juntada: no se abre aparte ni se pasa una cuenta ahí (`TABLE_JOINED`).
  - POST `/sessions/:id/qr-opening` `{decision: accept|reject}` [tables:open_session] (2026-12-21): primer pedido de una cuenta abierta por QR. accept: `confirmed_at/by` y manda los retenidos; reject: los cancela, cuenta ABANDONED, mesa libre. Con la mesa bloqueada; auditado. Con `participant` sobre una mesa confirmada: saca sólo a esa persona (nivel «Confirmar cada persona nueva», `tables.qr_confirm_each_person`). `GET /sessions/open` trae `held_count`, `held` (qué pidió cada uno) y `held_kind`; GET `/sessions/:id/held` [tables:view].
  - PUT `/sessions/:id/people` `{maxPeople 1..99}` [tables:open_session] (2026-12-18): tope de personas por QR sólo para esa cuenta («+ Sumar 1 lugar», «Personas para hoy…»); no baja de los presentes (`PEOPLE_BELOW_PRESENT`), no cuenta como actividad, apaga el aviso de mesa llena. `GET /sessions/open` trae `people_max` (= `max_people` o `seats`).
  - Mozo de la mesa (`waiter_user_id`): lo pone abrir desde Salón o `PUT /sessions/:id/waiter`; desde 2026-12-07, si está vacío lo toma el primero del personal que carga un pedido de la mesa, toca "Ya voy" o la cambia de mesa. `GET /sessions/open` trae `waiter_name`.
  - POST `/sessions/:id/waiter-call/clear` [tables:view] (desde 2026-12-07): "Ya voy", apaga el llamado 🙋 de esa mesa. `GET /sessions/open` trae `waiter_call` (`{at, by}` o null) en cada mesa.
  - POST `/sessions/:id/claim` [tables:open_session] («Tomo yo»), GET `/staff` [tables:view] (personal de la empresa), PUT `/sessions/:id/waiter` (tables:assign_waiter, o tables:open_session si `tables.waiters_can_reassign`; valida que el mozo sea de la empresa) — desde 2026-12-11. «Para entregar»: GET `/api/kitchen/to-deliver?branchId=` (tickets READY de mesas y mostrador con mozo a cargo), pantalla `features/staff/to-deliver.ts` en `/staff/entregar`.
  - POST `/sessions/:id/participants/:publicId/remove` [tables:open_session] (desde 2026-12-11): el personal saca a alguien de la mesa (auditado). El comensal (`DELETE /api/session/participants/:publicId`) sólo puede con quien todavía no pidió (409 `HAS_ORDERS`; setting `tables.guest_remove_only_without_orders`, default true).
  - POST `/sessions/:id/bill-request/ack` [tables:open_session o payments:charge] (desde 2026-12-10): atiende «🧾 Pedir la cuenta» (queda atendida, no asigna mozo). `GET /sessions/open` trae `bill_request` (`{at, by, ackAt}` o null).
  - POST `/sessions/:id/move` `{tableId}` [tables:open_session]: "Cambiar de mesa". La cuenta entera pasa a una mesa **libre de la misma sucursal** (`table_sessions.table_id`; pedidos, pagos y personas cuelgan de la sesión y no se tocan). La mesa vieja queda FREE y su QR abre una cuenta nueva. Ocupada → 409 `TABLE_OCCUPIED`; cerrada → 409 `SESSION_CLOSED`. Auditado (`move`), evento `TableSessionMoved`. Los pases de los comensales siguen sirviendo; `GET /api/session/` devuelve `table` (mesa actual) y las invitaciones entran por la mesa actual de la cuenta.
- **Público:**
  - `GET /api/public/qr/:token/resolve`;
  - `POST /api/public/table-sessions`: crea la sesión o se une a la existente y devuelve el JWT. Sin `displayName` (o en blanco) anota "Persona N" (N libre en esa mesa; desde 2026-12-07). Responde `NAME_TAKEN` (salvo con `claim`) `TABLE_FULL` si ya hay `people_max` personas activas (desde 2026-12-18; no frena al que vuelve con su llave ni a «soy yo»; deja `waiter_called` con `full: true` y `max`; el celular espera y reintenta como con la cuenta colgada) y `SESSION_STALE` si la mesa quedó colgada (además deja un `waiter_called` con `newGuest` al personal, máx. 1 cada 10 min por cuenta; mientras ese aviso exista, la entrada sigue frenada aunque la cuenta deje de estar colgada; se apaga con `reactivate` («Los mismos») o al cerrar la cuenta, no con «Ya voy»; el celular reintenta solo cada 10 s, hasta 15 min).
- **Comensal:** GET `/api/session/`, POST y DELETE `/participants`, PUT `/order-mode`, POST `/invite` (link de invitación de la cuenta de hoy, vence a `tables.invite_minutes` o al cerrarse la mesa), GET `/stream` (SSE). Público: GET `/api/public/invite/:token/resolve`; `POST /api/public/table-sessions` acepta `qrToken` o `inviteToken`.
- `tables.housekeeping.js`: reglas puras del cierre automático (§7.5).

### orders — `/api/orders`, `/api/session/orders`, `/api/kitchen`, `/api/public/orders`
- **Staff:**
  - GET `/`, `/:id`, `/:id/events` [orders:view];
  - GET `/today?branchId=` [orders:view] (desde 2026-12-17): pedidos de HOY de la sucursal (medianoche local), sin borradores vacíos, máx. 500, con productos; antes de `/:id`. Lo usa `admin/orders-today.ts`.
  - POST `/`, `/:id/items`, `/:id/submit`, `/sessions/:sid/submit-all` [orders:create];
  - PATCH y DELETE de ítems, promos, `age-check` y `complete` [orders:amend];
  - `cancel` [orders:cancel], `priority` [orders:set_priority];
  - `device` [devices:assign]: asignar un buzzer.
- **Comensal:** GET y POST `/orders`, CRUD de ítems, `submit`, `close-all` ("Ya pedimos todo"), `cancel`.
- **Cocina:**
  - `stations` y `routing` [tables:manage];
  - GET `/tickets` [kitchen:view] y POST `/tickets/:id/advance` [kitchen:advance_ticket] (body opcional `{from}`: 409 `STALE_TICKET` si ya cambió; desde 2026-12-10). POST `/tickets/:id/deliver` [orders:amend]: "Ya lo llevo" del mozo, sólo READY→DELIVERED de mesa, respeta mozo asignado, audita `kitchen_ticket/deliver`. Cada ticket trae `table_code` (NULL = mostrador/retiro) y `created_at`; la pantalla muestra "Mesa N" y los minutos de espera.
  - El estado del pedido es el mínimo entre sus tickets.
- **Seguimiento sin login:** GET `/api/public/orders/:publicId/status` y `/stream`.

### inventory — `/api/inventory`
- Desde 2026-12-09: `GET /products-stock` [inventory:view] y `PUT /products-stock/:id` `{qty}` [inventory:adjust]: stock simple de productos (toda la empresa) desde la pantalla Stock. El código de ingrediente es opcional al crear (se arma desde el nombre).
- Ingredientes, recetas, stock, movimientos, ajustes [inventory:adjust], punto de pedido, compras y proveedores [inventory:purchase].
- `stock.service.js`:
  - `reserveForOrder` (lock `FOR UPDATE` en orden de `ingredient_id`), `releaseForOrder`, `consumeForOrder`;
  - `availabilityForProducts`, que alimenta el menú público.

### payments — `/api/payments`, `/api/session/payments`, `/webhooks/mercadopago`
- **Staff:**
  - GET `/`, `/:id`; la lista trae `created_by_name` (desde 2026-12-07; columna "Cobró" en Caja);
  - abrir un cobro de MP exige la empresa habilitada por el superadmin (`onlinePayments.js`, setting `payments.mp_platform_account`);
  - GET `/reconciliation` [payments:view]: conciliación (cada caso con mesa o pedido) y mesas colgadas;
  - GET `/reconciliation/cases` y `/reconciliation/resolved` [payments:view]; POST `/reconciliation/resolve` y `/reconciliation/resolved/:id/reopen` [+ tables:force_close]: Conciliación como lista de tareas (`reconciliation.service.js`; archiva, no mueve plata);
  - POST `/reconciliation/return` [+ payments:refund]: anota una devolución ya hecha (efectivo de una caja, Mercado Pago o transferencia). Todo o nada, de a uno por empresa (`GET_LOCK`); no llama a MP;
  - POST `/reconciliation/use` [+ payments:refund]: «Usar para lo que falta»: lo que sobró (refund `PENDING`) cubre lo que debe la misma mesa abierta; la línea pasa a `APPLIED`. No toca la caja;
  - GET `/sessions/:sid/balance`;
  - POST `/sessions/:sid/charges` (modos GROUP, INDIVIDUAL y SPLIT; proveedor CASH o MERCADOPAGO);
  - POST `/sessions/:sid/split-equal`;
  - POST `/orders/:oid/charge` (mostrador; lo usa `staff/counter-charge.ts` desde Mostrador; sólo pedidos confirmados y no cancelados);
  - POST `/:id/check-mp-status`: PENDING y, desde 2026-12-22 (rama), también REJECTED, EXPIRED y CANCELLED;
  - POST `/:id/refund` [payments:refund]: un pago de MP sólo con `payments.mp_refunds_enabled` (apagado de fábrica) o con `manual: true` (anotar la devolución hecha por fuera, sin llamar a MP; F0-pre 2026-12-22). Efectivo igual que siempre.
  - GET `/refund-options?branchId=` [payments:refund]: `{ mpRefundsEnabled }`.
- **Comensal:** GET `/balance` y POST `/`, que paga con MP y devuelve `checkoutUrl`.
- **Webhook:** POST `/webhooks/mercadopago`. Nunca confía en el payload, siempre vuelve a consultar a MP, y es idempotente (`mp_webhook_events`).
- `providers/`: `cash.provider.js` y `mercadopago.provider.js` (checkout preference con `notification_url = PUBLIC_BACKEND_URL/webhooks/mercadopago`).

### cash — `/api/cash`
- Cajas físicas (`registers`), abrir [cash:open], movimientos [cash:movement] y cerrar con arqueo [cash:close].
- Desde 2026-12-09 (Cajas paso 1): `POST /registers` con `code` opcional (se arma del nombre); `GET /sessions/open` trae `opened_by_name` y `current_balance`; `GET /sessions/:id` trae `register_name`, `opened_by_name`, `closed_by_name` y `actor_name` en cada movimiento. Pantalla `admin/cash-page.ts`: tarjetas por caja, paneles para abrir, mover y cerrar (cierre en dos pasos con sobrante/faltante).
- Un cobro en efectivo exige una caja abierta (`resolveSessionForCashPayment`).

### fiscal — `/api/fiscal`
- Configuración y alícuotas [settings:*]; documentos [payments:view]; emitir por pedido o por mesa [payments:charge].
- Proveedores: `ticketNoFiscal` (activo) y `afip` (**no implementado a propósito**: falta CUIT y certificado reales; el archivo documenta los pasos).

### crm, loyalty, promotions
- `/api/crm`: clientes, preferencias, historial y vincular un participante.
- `/api/loyalty`:
  - cuentas, transacciones, earn/redeem/adjust [loyalty:adjust], tiers y reglas [settings:manage];
  - los puntos sólo se suman en cobros de mostrador.
- `/api/promotions`:
  - CRUD, reglas y estado;
  - se aplican desde el staff (`/orders/:id/promotions/:code/apply`) y se recalculan en el submit (`recomputeDiscountForOrder`).

### analytics, devices, health
- `/api/analytics`:
  - sales-summary, top-products, daily y rollup/daily [reports:view_sales];
  - `GET /report?by=product|category|waiter|table|hour|weekday|day` [reports:view_sales]: reporte agrupado de la pantalla, hasta un año; CSV y PDF se arman en el navegador;
  - `POST /rollup/recompute` pide `reports:view_sales` y `settings:manage` (escribe; borra el rango antes de recalcular);
  - venta = pagado y no cancelado;
  - días cortados a la hora de la sucursal (`branches.timezone`; `analytics.service localRange`), sin depender de la zona de la sesión MySQL. Mozo y mesa son los de la sesión al momento de consultar (si cambió de mesa, va a la última); la categoría es la actual del producto.
- `/api/notices/summary?branchId=` (5.61, paso 2): números de lo pendiente para el menú; cada parte según permiso (tables:view, kitchen:view, orders:view, payments:view), 403 sin ninguno. Los muestra `core/menu-counts.ts` en el shell. Si cambia el criterio de una pantalla, cambiar `notices.service.js`.
- `/api/notices/list?branchId=` (5.61, paso 3): los renglones de la campanita 🔔, uno por mesa (`s<id>`) o pedido de mostrador (`o<id>`), con `things` (`call`, `knock`, `full`, `held`, `bill`, `ready`, `delayed`), minutos y `late`; mismos permisos. Primero lo demorado, después las mesas propias, después lo que más espera. Lo sin empezar de Cocina y los casos de Conciliación los agrega la página desde `summary`.
- `/api/devices`: buzzers, impresoras y pantallas [devices:*]. Proveedor `buzzerRadio`: **no implementado**; tira un error claro y documenta qué falta para integrarlo.
- `/health`, `/health/db`.

---

## 6. Base de datos

MySQL 8, InnoDB, utf8mb4, fechas en UTC devueltas como string. Cada conexión fija `time_zone = '+00:00'` (db.js). La pantalla lee esas fechas como UTC (`labels.ts parseServerDate`) y las muestra en la zona que manda `/api/platform/users/me` (`timeZone`, la de la sucursal del usuario). Son 17 migraciones y unas 70 tablas; el detalle está en `DATABASE_SCHEMA.md`.

| Migración | Tablas |
|---|---|
| 0001 | tenants, app_users, branches, roles, role_permissions, user_roles, user_permissions, audit_log, domain_events, settings |
| 0002 | seed de los 14 roles de sistema (tenant_id NULL): platform_superadmin, owner, admin_general, admin_sucursal, encargado, cajero, mozo, cocina, barra, stock, compras, contabilidad, auditor, soporte |
| 0003 | menus, menu_categories, products, product_branch_overrides, product_variants, modifier_groups, modifiers, product_modifier_groups, product_tags, product_tag_map |
| 0004 | tables, qr_tokens, table_sessions, session_participants |
| 0005 | orders, order_items, order_item_modifiers, order_events, kitchen_stations, product_station_routing, kitchen_tickets, kitchen_ticket_items, kitchen_ticket_counters |
| 0006 | ingredients, recipes, recipe_items, stock, stock_movements, stock_reservations, suppliers, purchases, purchase_items |
| 0007 | payments, payment_allocations, payment_transactions, mp_webhook_events, refunds |
| 0008 | cash_registers, cash_sessions, cash_movements |
| 0009 | fiscal_config, tax_rates, afip_tokens, fiscal_documents, fiscal_document_items, fiscal_document_counters |
| 0010 | customers, customer_preferences |
| 0011 | loyalty_tiers, loyalty_accounts, loyalty_transactions, loyalty_rules |
| 0012 | promotions, promotion_rules, promotion_redemptions |
| 0013 | daily_sales_rollup, product_sales_rollup |
| 0014 | devices, device_assignments, notifications |
| 0015 | products.track_stock / stock_qty / stock_min (stock simple por producto) |
| 0016 | order_items.category_id: categoría del producto al agregar el ítem (Analítica por categoría no reclasifica al mover un producto; sin FK, `ALGORITHM=INSTANT`) |
| 0017 | relleno de `order_items.category_id` con la categoría actual del producto (idempotente; se corre después de publicar el backend) |
| 0021 | `tables.joined_to_session_id`: juntar mesas (vale sólo mientras esa cuenta está abierta; `ALGORITHM=INSTANT`, antes del backend) |
| 0022 | `reconciliation_resolutions`: casos de Conciliación archivados (quién, cuándo, motivo). Tabla nueva; el backend funciona sin ella, pero no deja archivar |
| 0020 | `session_participants.approved_at`: presentes al confirmar la mesa (nivel «Confirmar cada persona nueva»; `ALGORITHM=INSTANT`, antes del backend) |
| 0019 | `orders.held_at` (pedido mandado esperando que el mozo confirme la mesa: sigue DRAFT), `table_sessions.confirmed_at` / `confirmed_by` (`ALGORITHM=INSTANT`; correr antes de publicar el backend) |
| 0018 | `table_sessions.max_people` (NULL = usa `tables.seats`): tope de personas por QR para esa cuenta (`ALGORITHM=INSTANT`, compatible con el código viejo; se corre antes de publicar el backend) |

**Columnas con comportamiento especial:**
- `table_sessions.active_table_id` es generada: vale el id de la mesa mientras la sesión está activa y NULL si no. Con un UNIQUE garantiza una sola sesión activa por mesa.
- `orders.updated_at` y `table_sessions.last_activity_at` tienen `ON UPDATE CURRENT_TIMESTAMP`. Las usa el cierre automático para medir inactividad.
- `orders.public_id` y `table_sessions.public_id` son ULID: lo único que ve el exterior.
- `schema_migrations` la crea `run-sql.js` y guarda nombre y checksum de cada migración aplicada.

**Tablas que crecen sin purga:** `audit_log`, `order_events`, `stock_movements` y `mp_webhook_events`. `domain_events` se purga a los 7 días.

**Migraciones nuevas:** archivo `0016_…sql` y siguientes. Tienen que ser idempotentes y no se edita una ya aplicada. Hay que correrlas a mano contra Clever: ver `DEPLOY.md` §6.

---

## 7. Flujos de negocio de punta a punta

### 7.1 Mesa (table_sessions)

```
OPEN ─► ORDERING ─► SERVING ─► BILL_REQUESTED ─► PARTIALLY_PAID ─► PAID ─► CLOSED
  │        │                                                       ▲
  └────────┴─► ABANDONED (sólo desde OPEN/ORDERING; vuelve a BILL_REQUESTED si aparece un pago)
cualquiera activa ─► FORCE_CLOSED (permiso, motivo, auditado)
```

Pasos:
1. El cliente escanea el QR: `/t/:token` → `resolve` → pone su nombre → `startSession`. Esto toma un lock de la fila de la mesa, crea la sesión o se une a la existente y emite el JWT.
2. Un nombre repetido responde `NAME_TAKEN`, salvo que confirme "Sí, soy yo" (`claim`).
3. Si la mesa quedó colgada, responde `SESSION_STALE`.
4. Si la mesa está llena (tope = `max_people` o `seats`), responde `TABLE_FULL` y avisa al mozo; el mozo suma un lugar y el celular entra solo.
5. El primer pedido de una cuenta abierta por QR queda retenido (DRAFT + `orders.held_at`) hasta que el mozo confirma (`qr-opening`); setting `tables.confirm_first_qr_order` (por defecto sí). Si lo manda el personal, la cuenta queda confirmada.

Reglas:
- Una mesa sólo se cierra si no falta cobrar (`paid >= total`, con la fila bloqueada; desde 2026-12-09 lo cobrado de más no traba y aparece en Conciliación); si falta, hay que cobrar o forzar el cierre.
- Cancelar o achicar un pedido de mesa ya pagado no paga lo que debe otra persona (5.63, con las excepciones anotadas ahí): si otro debe, esa plata sale de `paid_amount` y queda en `refunds` `PENDING` (`payments/paidOrderMoney.js`). Bloquea pagos → mesa → pedido.
- Una mesa terminal rechaza escrituras de pedidos.

### 7.2 Pedido (orders)

```
DRAFT ─► SUBMITTED ─► VALIDATING_STOCK ─► CONFIRMED ─► QUEUED ─► PREPARING ─► READY ─► DELIVERED ─► COMPLETED
                             └─► REJECTED_STOCK ─► DRAFT        CONFIRMED/QUEUED/PREPARING ─► CANCEL_REQUESTED ─► CANCELLED | PREPARING
DRAFT/SUBMITTED/VALIDATING_STOCK ─► CANCELLED
```

`submitOrder` (`orders.service.js`) hace todo en una sola transacción (desde 2026-12-10 lee la cuenta del pedido ANTES de la transacción y la repite una vez ante deadlock):
1. Lock de la sesión, después del pedido.
2. `validateAndReserveStock`, que reserva las recetas.
3. `validateAndDecrementSimpleStock`.
4. Si falta algo, el pedido pasa a `REJECTED_STOCK` y la respuesta es **409** con `ITEM_UNAVAILABLE`.
5. Recalcula totales y promociones.
6. Pasa a CONFIRMED.
7. Rutea cada ítem a su estación y crea un ticket por estación.
8. Pasa a QUEUED.
9. Recalcula el total de la mesa y la pasa a SERVING. Si estaba PAID y aparece saldo nuevo, vuelve a PARTIALLY_PAID.

**Orden de bloqueos (5.13, 2026-12-10):** agregar/cambiar/sacar (`lockEditableOrder`), enviar, cancelar y cobrar bloquean **mesa → pedido**; agregar/cambiar/sacar revalidan el estado con el pedido bloqueado (si se mandó recién: 409 `ORDER_NOT_EDITABLE`). Cocina (`advanceTicket`) va ticket → ítems de cocina → pedido; los cruces con cocina se resuelven con un reintento (`retryOnDeadlock`) de cada lado.
10. Encola `OrderConfirmed` y `KitchenTicketQueued`.

Después del commit, el SSE publica `ticket_new`, `order_confirmed` y `session_updated`.

Reglas:
- **Edición:** libre en DRAFT. El staff con `orders:amend_paid` puede editar en CONFIRMED o QUEUED. El comensal nunca, una vez enviado.
- **Cocina:** `advanceTicket` mueve el pedido al estado mínimo de sus tickets. En DELIVERED se consume la reserva de stock.
- **Cancelación:** el comensal sólo antes de que empiece la preparación (`GUEST_CANCELLABLE`). En PREPARING, sólo el staff con `orders:cancel_after_prep`. Desde 2026-12-09 se mira también el ticket **más** avanzado: con una parte lista o entregada nadie cancela el pedido entero (409 `ORDER_PARTLY_SERVED`); con una parte en preparación rigen las reglas de PREPARING.

### 7.3 Pago (payments)

```
CREATED ─► PENDING ─► APPROVED ─► SETTLED ─► (PARTIALLY_)REFUNDED
   └──────────────► APPROVED          PENDING ─► REJECTED | EXPIRED | CANCELLED     EXPIRED ─► APPROVED (pago tardío, 2026-12-09)
```
**Excepción (2026-12-22, rama):** REJECTED o CANCELLED → APPROVED sólo dentro de `applyMpPaymentUpdate`, cuando MP confirma que se pagó. No está en `TRANSITIONS` a propósito (`payment-state.test.js`).

**Modos:**
- `GROUP`: el saldo de toda la mesa.
- `INDIVIDUAL`: lo que ese participante todavía debe, nunca más que lo que falta en la mesa (`remainingByParticipantCents`, 2026-12-22, rama).
- `SPLIT`: un monto suelto, o partes iguales con `split-equal`.

**Efectivo:**
1. `chargeSession` con lock de la mesa.
2. Crea el pago y su asignación.
3. `settleCashPayment` aplica el monto (`applyApprovedAmount` + `syncSessionStatus`) y registra el movimiento de caja.
4. Marca los pedidos como PAID: GROUP e INDIVIDUAL siempre; SPLIT sólo si la mesa quedó saldada (`markOrdersIfSessionSettled`).

**MercadoPago:**
0. GROUP e INDIVIDUAL (2026-12-22, rama): `settleInflightMp` verifica antes los cobros de MP de la mesa (en curso, rechazados, vencidos y cancelados); los acredita, reusa el link o lo vence. Uno «en proceso» se espera hasta `payments.mp_pending_expire_minutes`. Puede responder 409 `PAYMENT_IN_PROGRESS` o `PAYMENT_UNVERIFIED`. No cubre SPLIT ni mostrador.
1. Crea el pago en PENDING.
2. `finishMercadoPagoCheckout` arma la preferencia en MP, ya fuera de la transacción.
3. El cliente paga en MP.
4. Llega el webhook, o alguien toca "Verificar pago" (`check-mp-status`).
5. `applyMpPaymentUpdate` vuelve a consultar el pago en MP y aplica la transición correspondiente.

**Mostrador (pedido sin mesa, `chargeOrder`):**
1. Sólo pedidos confirmados (no DRAFT/SUBMITTED/VALIDATING_STOCK/REJECTED_STOCK → `ORDER_NOT_CONFIRMED`) y no cancelados (`ORDER_CANCELLED`); uno ya PAID → `ALREADY_PAID`.
2. Efectivo: aprobado en el acto, movimiento de caja, pedido PAID, puntos de fidelización.
3. MP: PENDING + link de pago (la pantalla lo muestra como QR). Si al aprobarse el pedido ya estaba PAID por otro medio, el pago queda registrado y se crea una devolución `PENDING` por el total (A5), sin puntos.

**Invariante:** lo pagado nunca supera el total. Un excedente queda como devolución `PENDING`.

`getReconciliation` reúne pagos pendientes, diferencias, caja y mesas colgadas.

### 7.4 Stock

Cada producto usa uno de dos sistemas, nunca los dos:
- **Recetas e ingredientes:** reserva al confirmar, con TTL `orders.reservation_ttl_minutes` (240 por defecto); consumo en DELIVERED; liberación al cancelar o rechazar. Lo que vence lo libera el job `releaseExpiredReservations` (cada 60 s).
- **Stock simple por producto** (0015): descuento atómico al confirmar, con compensación si falla, y `StockLow` cuando baja de `stock_min`.

### 7.5 Cierre automático de mesas (falla 8, parte 2A)

Lo corre el job `tableHousekeeping` cada 5 minutos. Las reglas están en `tables.housekeeping.js` y se configuran por sucursal (§10).

| Situación | Qué pasa |
|---|---|
| Sin consumo y saldo 0, inactiva `auto_release_minutes` (60) | Pasa a `ABANDONED` y la mesa queda libre |
| **Recién saldada, sólo con `tables.close_when_paid = true`** (desde 2026-12-09; de fábrica queda abierta y se aplica la fila siguiente) (desde 2026-12-06, no lo corre el job: lo dispara cada pago aprobado en `payments.service notifySession`) | Pasa a `CLOSED` **en el momento** y la mesa queda libre, aunque cocina tenga algo (se entrega igual). No si hay un pago en curso. Los celulares de esa mesa ven "¡Mesa pagada, gracias!" y ya no pueden pedir (sí leer); escanear de nuevo abre una cuenta nueva |
| Saldada, inactiva `paid_autoclose_minutes` (30) | Pasa a `CLOSED`. **Nunca** si cocina tiene algo pendiente o hay un pago en curso (CREATED/PENDING). De fábrica (`close_when_paid` false) es la forma normal de liberar una mesa paga si el mozo no toca **✅ Liberar mesa** |
| Con consumo y un pedido SIN MANDAR o REJECTED_STOCK con algo cargado (desde 2026-12-18, `draftsPending`) | No se cierra sola: ni al saldar (`close_when_paid`) ni por inactividad, hasta pasar la `day_close_hour` (o `stale_hours` si no hay cierre del día); así ese pedido no se pierde. Sin consumo, la liberación a los `auto_release_minutes` no cambia |
| Con saldo | **Nunca** se cierra sola. Pasadas `stale_hours` (3) queda "colgada": la mesa la muestra, Conciliación la lista y un QR nuevo recibe `SESSION_STALE`. El mozo puede tocar "Sigue ocupada" (`reactivate`) |
| Pasada la `day_close_hour` (4, hora local de la sucursal; null = sin cierre) | Lo que no se movió desde esa hora se trata como inactivo |

La inactividad es `GREATEST(last_activity_at, MAX(orders.updated_at))`, calculada en SQL. Antes de actuar, siempre se vuelve a bloquear y releer la mesa. Todo queda auditado como `auto_release` / `auto_close`.

---

## 8. Frontend

`frontend/src/app/app.routes.ts` define tres superficies. Todas las pantallas son standalone y se cargan con lazy loading.

**Comensal (sin login):**

| Ruta | Componente | Endpoints |
|---|---|---|
| `/i/:invite` | `client/table-session.ts` (mismo componente; entra con la invitación, sólo a la cuenta de hoy; vencida → "⌛ Esta invitación ya no sirve") | `core/table-session.ts` `resolveQr('i:…')`, `startSession('i:…')`, `createInvite()` |
| `/t/:token` | `client/table-session.ts` + `client/order-panel.ts` (orden: título de la mesa + 📤 Invitar, menú, Mis pedidos, Pagar y, plegado al final, "👥 La mesa" con personas y modo de pedido; barra fija abajo con el pedido en curso → "Ver pedido"; si la mesa se cierra o lo quitan, pantalla "¡Mesa pagada, gracias!" / "Esta mesa se cerró" / "Ya no estás en esta mesa" con sus pedidos y "Pedir de nuevo en esta mesa"; al entrar a una mesa con otras personas, panel "👥 Ya hay gente en esta mesa" una vez por persona, y en Mis pedidos la línea con lo que pidieron los demás) | `core/table-session.ts`: resolve, table-sessions, /api/session/*, órdenes, pagos y SSE `/api/session/stream` |
| (dentro de `/t/:token`) | `client/product-sheet.ts` | Detalle del producto al tocar la tarjeta: foto grande, descripción, variante, aclaración (`note`), cantidad − n + y "Agregar" (POST ítem con `qty` y `note`). Las líneas del borrador tienen − n + / 🗑 de 44 px (PATCH ítem `qty`, DELETE ítem). Estilos compartidos `.qty` / `.dline` en `styles.css` |
| `/m/:tenantSlug/:branchCode` | `client/menu-public-page.ts` | `/api/public/menu/…` (vidriera, sólo lectura) |
| `/pedido/:publicId` | `client/order-tracking.ts` | `/api/public/orders/:id/status` y su stream |

**Staff** (`/staff`, protegido por `sessionGuard` y `permissionGuard`; usa el `Shell`):

| Ruta | Componente | Permiso |
|---|---|---|
| `mesas` | `staff/staff-tables.ts` (+ `shared/session-order-detail.ts`): «Salón», vista Tarjetas (todas las mesas, `GET /api/tables` + `sessions/open`, por urgencia y zona) o Lista; ver `docs/DISENO_MESAS.md` | tables:view |
| `mostrador` | `staff/order-entry.ts` (+ `counter-charge.ts`: cobro efectivo/MP y lista "Por cobrar", con payments:charge) | orders:create |
| `cocina` | `staff/staff-kds.ts` | kitchen:view |
| `caja` | `admin/payments-page.ts` | payments:view (el mozo lo ve con `staff.mozo_can_charge`) |

**Admin** (`/admin`):
- inicio: accesos rápidos filtrados por permiso (Salón, Mostrador, Cocina, Caja, Menú, Analítica, Clientes);
- pedidos (orders:view, desde 2026-12-17): `admin/orders-today.ts` — los pedidos de HOY, una tarjeta por mesa, pestañas Ahora / Falta cobrar / Terminados; el detalle usa `shared/session-order-detail.ts` con `readOnly` (corregir va plegado);
- sucursales (branches:view);
- menu (catalog:view);
- mesas (tables:view);
- stock (inventory:view);
- caja (payments:view): cobros y conciliación;
- cajas (cash:view);
- fiscal (settings:view);
- clientes (crm:view);
- promociones (promotions:view);
- analitica (reports:view_sales);
- dispositivos (devices:view);
- usuarios (staff:view): "Personal". Invitar (email, nombre, rol, sucursal → link de contraseña para copiar o mandar por WhatsApp), cambiar roles y dar de baja o reactivar, según `staff:manage`;
- empresas (superadmin);
- configuracion (settings:view).

**Entrada (`/`):** `core/home-route.ts` (`homeGuard` + `homeUrlFor`) manda a cada uno a su pantalla según permisos, gana la primera regla: superadmin o quien tenga settings:view / staff:view / reports:view_sales → `/admin/inicio`; cash:open + orders:create (cajero) → `/staff/mostrador`; tables:open_session (mozo) → `/staff/mesas`; kitchen:advance_ticket (cocina, barra) → `/staff/cocina`; si no, tables:view → mesas, orders:create → mostrador, kitchen:view → cocina, y por último Inicio. El login navega a `/` y las rutas desconocidas (`**`) también.

Además están `/login` (email y contraseña, o Google; recuperar contraseña) y `/acceso-denegado`.

**Piezas centrales de `core/`:**
- `auth.ts`: Firebase Web SDK.
- `auth-interceptor.ts`: agrega el Bearer de Firebase y el `?tenantId` del superadmin a toda llamada al backend. No pisa un `Authorization` que la request ya trae (el pase de la mesa del comensal; corregido 2026-12-04).
- `order-alerts.ts` (servicio global): avisos de pedidos nuevos. Se dispara al instante con `order_confirmed` del canal en vivo (`live-events.ts`) y, de respaldo, sondea cada 30 s `GET /api/orders?status=QUEUED` de la sucursal por defecto o de toda la empresa si no hay (superadmin con empresa elegida, dueño). Compara por id; la primera vuelta no avisa. Aviso: tira en el shell (no en Cocina ni en Pedidos), sonido generado (WebAudio, se habilita con el primer toque), vibración, "(n) 🔔" en el título y Notification del navegador si la pestaña está oculta y el usuario tocó "Activar avisos de pedidos". Requiere `orders:view` (mozo, cocina y barra lo tienen). Sin push al celular todavía.
- `menu-counts.ts` (números del menú, ☰ y 🔔), `notices.logic.ts` (texto y destino de cada renglón, sin Angular) y `shell/notices-panel.ts` (panel de la 🔔, pide la lista sólo abierto). En `shell/shell.ts`, `strips` son las tiras (3; 2 en el celular; 1 en Cocina) y `question` la única ventana: lo que hay que contestar, sólo con `tables:open_session`. Cómo encaja todo: `GUIA_PARA_AGENTES.md` §3.
- `shell/shell.ts`: menú lateral con secciones (`section`): en /admin, "Trabajo" (Salón, Cocina, Mostrador → /staff/*, por permiso) y "Administración"; en /staff, "Administración" (→ /admin/inicio) si tiene algún permiso de gestión (`anyPermission`).
- `help/tutorials.ts` + `help/screen-help.ts`: tutorial de cada pantalla. `<app-screen-help id="…">` es un ícono redondo "?" al lado del título (sin texto desde 2026-12-06; 44 px de área táctil, `aria-label` y `title` con el nombre del tutorial) (clase global `.page-head` en `styles.css`; en el comensal, en el encabezado junto a 📤 Invitar) que abre los pasos en un panel desde abajo, con letra grande. No ocupa lugar en la pantalla. Todos los textos en `TUTORIALS`. Las piezas internas (composer del mozo, cobro de mostrador, ficha del producto, recorte de foto) usan el tutorial de su pantalla.
- `current-user.ts`: llama a `/users/me` y trae los permisos.
- `labels.ts`: textos en castellano de los códigos internos por dominio (`label(dominio, código)`; pipes `| es:'order'`, `'payStatus'`, `'channel'`, `'payKind'`, `'provider'`, `'session'`, `'orderMode'`, `'cashSession'`, `'cashMove'`, `'stockMove'`, `'loyalty'`, `'promoStatus'`, `'promoCondition'`, `'deviceKind'`, `'deviceStatus'`, `'status'`, `'docType'`, `'fiscalEnv'`, `'unit'`) y fechas legibles (`| fecha`: "hoy 13:02", "ayer 09:15", "05/12 13:02"). Un código que no está en el diccionario se muestra tal cual. Si el backend suma un código, agregarlo acá. Montos: `pesos()` y pipe `| pesos` ("$ 4.500", "$ 4.500,50"), usados en **todas** las pantallas desde 2026-12-10; no mostrar `currency` + número crudo.
- `branch-default.ts`: sucursal con la que arranca cada pantalla con selector (Salón, Cocina, Mostrador, Caja, Cajas, Stock, Mesas, Comprobantes, Analítica, Dispositivos): la última elegida por ese usuario en ese dispositivo (`localStorage pc.branch:<userId>`), si no su `defaultBranchId`, si no la primera. Con una sola sucursal el selector no se muestra. En Caja, `?branchId=` de la URL gana.
- `permission-guard.ts`.
- Letra extra grande (desde 2026-12-07): botón **Aa** en `features/client/table-session.ts`; pone `html.big-text` (`styles.css`) y lo guarda en `localStorage` `pc.big-text`.
- 🙋 Llamar al mozo (desde 2026-12-07): botón en `features/client/table-session.ts` → `POST /api/session/call-waiter` (no lo frena GUEST_IDLE). Se guarda en memoria en `backend/src/modules/tables/waiterCalls.js` (vence a las 2 h; un reinicio lo borra). `GET /api/session` trae `waiterCall`. El mozo lo ve en el shell (cartel + sonido, `OrderAlerts.ring`) y arriba en Mesas.
- Envío del comensal (desde 2026-12-11): `POST /api/session/orders/close-all` manda sólo lo propio si `orders.guest_send_scope` = 'own' (default) o lo de toda la mesa si = 'table'. `GET /api/session/orders` trae `sendScope` y `tableStatus` [{name, isYou, state: sent|choosing|nothing}].
- «Se sumó Juan» / «No lo conozco» (desde 2026-12-11, 5.14): `participant_joined` trae `participantPublicId` y `notice` (setting `tables.join_notice`, default true; no avisa cuando alguien vuelve con su llave). `POST /api/session/participants/:publicId/report` → evento `unknown_guest` (tema tables) → cartel en el shell del personal. Un aviso por persona, en memoria.
- «Soy yo» sólo desde el mismo celular (desde 2026-12-11, 5.15): `POST /api/public/table-sessions` devuelve `claimKey` (JWT `table-claim`, `auth/sessionToken.js issueClaimKey/claimKeyMatches`) y `renamed`; con `claim:true` se reusa a la persona sólo si llega su `claimKey`; si no, entra como «Ana 2». `PATCH /api/session/me {displayName}` para cambiarse el nombre. Setting `tables.claim_same_device` (default true). El celular guarda la llave en `pc.claim.<qr>`.
- 🧾 Pedir la cuenta (desde 2026-12-10): botón en `features/client/table-session.ts` → `POST /api/session/request-bill` (`DELETE` = "Ya no, gracias", sólo quien la pidió). En memoria en `backend/src/modules/tables/billRequests.js`, separado del llamado: no repite, 60 s de espera tras pedir/atender/cancelar, vence a las 2 h. No toca dinero ni el estado de la mesa. Excepción de inactividad por lista exacta (`IDLE_EXEMPT` en `auth/sessionToken.js`). `GET /api/session` trae `billRequest`. Shell: cola `bills` (después de llamados y platos listos) con «Voy a cobrar»/«Ya voy»/«Después» (90 s); «listo para llevar» también tiene «Después».
- `features/client/pay-sheet.ts` (2026-12-21): panel «¿Qué querés pagar?» que abre todo botón «Pagar» del comensal (barra y tarjeta): mi parte (INDIVIDUAL), toda la mesa (GROUP) y pedir la cuenta; `order-panel.ts` lo actualiza al volver de Mercado Pago (`pageshow`).
- `features/client/send-sheet.ts` (desde 2026-12-07): panel "Tu pedido" que abre la barra de abajo; manda el borrador con `submitOrder` en un paso y muestra "👍 Tu pedido ya está en la cocina".
- `table-session.ts`: guarda el JWT del comensal en localStorage por mesa. Su SSE escucha todos los eventos de la mesa (participantes, modo, `order_*`, `balance_updated`, `session_closed`, disponibilidad del menú) y sube `liveTick`; `order-panel.ts` recarga pedidos y saldo con cada cambio (desde 2026-12-04).

**Tamaño de letra:** `styles.css` usa `html { font-size: 18px }` en pantallas de hasta 640 px (16 px en escritorio); todo lo que está en rem crece junto. Pedido del dueño: le cuesta leer en el celular.

**Builds** (`environment.*.ts`):
- `environment.ts`, producción: `backendUrl` = `https://pedidoscafe.onrender.com`.
- `environment.development.ts`: el backend local.
- `environment.mobile.ts`: el APK, apuntando a producción.

El `firebaseConfig` es público y no es un secreto. Para el APK: `npm run android` (build mobile + `cap sync`) y después Android Studio o Gradle con JDK 21. Ver `FASE_APP_MOVIL.md`.

---

## 9. Permisos y roles

- El catálogo completo de permisos `modulo:accion` está en `shared/permissions.js`. Los módulos son catalog, inventory, tables, orders, kitchen, payments, cash, reports, crm, loyalty, promotions, staff, devices, branches y settings.
- Hay 14 roles de sistema, que siembra la migración 0002. Cada empresa puede tener roles propios, y cada usuario overrides de permisos (`user_permissions` ALLOW/DENY). Un rol puede limitarse a una sucursal (`user_roles.branch_id`).
- `appUserRepository.findByFirebaseUid` calcula los permisos efectivos y, si la empresa activó `staff.mozo_can_charge`, suma `payments:view` y `payments:charge` al rol mozo.
- `is_superadmin`: ve todas las empresas. El primero se crea con `seeds/dev-seed.js --superadmin-uid …` (ver `DEPLOY.md`).
- **Permiso nuevo:** agregarlo en `shared/permissions.js` y asignarlo a roles con una migración nueva. La 0002 no se edita.

---

## 10. Settings (configuración por empresa y sucursal)

- La tabla es `settings` (tenant, branch nullable, key, value JSON).
- La API es `PUT /api/platform/settings/:key?branchId=`. Sólo acepta las claves de `settings.routes.js KEYS`; cualquier otra recibe 422.
- **Lectura:** usar `settingsRepo.getAll(tenant, branch)`, donde la sucursal pisa a la empresa. `settingsRepo.get()` hace lo mismo para una sola clave (la precedencia invertida, R9, ya está corregida).

| Clave | Default | Quién la consume |
|---|---|---|
| `orders.reservation_ttl_minutes` | 240 | `stock.service.reserveForOrder` |
| `orders.abandon_timeout_minutes` | — | Sólo el frontend: aviso "mesa abierta hace mucho" |
| `orders.allow_individual_payment` | false | `tables.service`: modo "cada uno lo suyo" |
| `staff.mozo_can_charge` | false | `appUserRepository`: el mozo puede cobrar |
| `tables.housekeeping_enabled` | true | `tables.housekeeping` |
| `tables.auto_release_minutes` | 60 | idem |
| `tables.paid_autoclose_minutes` | 30 | idem |
| `payments.mp_refunds_enabled` | false | `payments.service refundPayment` y `GET /api/payments/refund-options`: devolver por MP desde el sistema (F0-pre, 2026-12-22) |
| `payments.mp_pending_expire_minutes` | 30 | `payments.service expireStaleMpPayments` (job `expireMpPayments`, cada 5 min): pago de MP a medias → EXPIRED (desde 2026-12-09) |
| `tables.close_when_paid` | false | idem (desde 2026-12-09). false = la mesa paga sigue abierta (✅ Pagada en Salón, se puede pedir más) hasta "Liberar mesa" o `paid_autoclose_minutes`; true = se cierra al instante |
| `tables.guest_idle_minutes` | 45 | sin movimiento (entrada o cambio de sus pedidos) → el comensal no puede pedir ni tocar la mesa (409 `GUEST_IDLE`); mirar y pagar sí. Lo lee `auth/sessionToken.js` |
| `tables.invite_minutes` | 60 | cuánto dura el link de 📤 Invitar (10–1440); igual vence al cerrarse la mesa. Lo lee `tables.service createInvite` |
| `tables.stale_hours` | 3 | idem |
| `tables.day_close_hour` | 4 (null = sin cierre) | idem |
| `tips.mode`, `tips.percent_options`, `loyalty.points_per_amount`, `loyalty.points_expire_days`, `alcohol.min_age`, `cancellation.free_window_minutes`, `currency` | — | **Se validan y se guardan, pero ningún código las lee** (verificado 2026-12-03) |

---

## 11. Variables de entorno (backend)

Las lee `backend/src/config.js` desde el `.env` de la **raíz** en local, o desde el panel de Render en producción.

| Variable | Default | Uso |
|---|---|---|
| `NODE_ENV` | development | `production` en Render. Bloquea `demo-content.js` |
| `PORT` | 3001 | Render lo define solo |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | localhost:3306 | MySQL. Sin user o sin name, el arranque falla con un mensaje claro |
| `DB_CONNECTION_LIMIT` | 10 | **3 en producción** (Clever free permite 5) |
| `PUBLIC_BACKEND_URL` | null | URL pública del backend. Sin ella, MP no tiene a dónde mandar el webhook |
| `API_KEY` | null | Filtro anti-bots opcional (header `x-api-key`) |
| `CORS_ORIGINS` | localhost:4200 | Orígenes exactos separados por coma. Producción: `https://restiapedidos.web.app,https://restiapedidos.firebaseapp.com,https://localhost` (el último es para el APK) |
| `FIREBASE_SERVICE_ACCOUNT` o `FIREBASE_SERVICE_ACCOUNT_PATH` | — | Credenciales del Admin SDK. En Render va el JSON completo |
| `SESSION_TOKEN_SECRET` | inseguro | Firma del JWT del comensal. Render lo genera |
| `SESSION_TOKEN_TTL_HOURS` | 6 | Duración del pase del comensal. `render.yaml` dice 2: revisar |
| `TURNSTILE_SECRET` | null | Anti-bots al abrir mesa. Vacío = desactivado |
| `COUNTRY_ALLOWLIST` | vacío | `AR`: sólo IPs argentinas en las rutas públicas |
| `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | null | MercadoPago. Sin token, pagar con MP responde 503 `MP_NOT_CONFIGURED` |
| `IMAGE_STORAGE` | null | Fotos del menú: `cloudinary` o `firebase`. Vacío = subida apagada (503), el menú se ve sin fotos |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | null | Si `IMAGE_STORAGE=cloudinary`. El secret nunca sale del backend |
| `FIREBASE_STORAGE_BUCKET` | null | Si `IMAGE_STORAGE=firebase` (requiere plan Blaze), ej. `restiapedidos.firebasestorage.app` |

---

## 12. Tiempo real, eventos, jobs, auditoría

**SSE (`http/sse.js`, en memoria):**
- `/api/stream?branchId&topics=`: staff. Los topics son orders, kitchen, tables, session, payments, menu, stock y order_tracking; cada uno llega sólo con un permiso que lo habilite (`sse.js` `TOPIC_PERMISSIONS`; `?topics=` recorta, no amplía; sin ninguno, 403). Con `default_branch_id`, sólo esa sucursal (la query se ignora). El superadmin escucha la empresa elegida (`?tenantId=`); sin empresa, 400 `TENANT_REQUIRED`.
- Frontend del personal: **un solo canal por pestaña**, `core/live-events.ts` (lee el stream con `fetch` para mandar el token; reconecta solo). Lo arranca el shell junto con los avisos. Lo usan Mesas, el detalle de la mesa, Caja, `/admin/mesas`, Cocina, Mostrador ("Por cobrar" y el cobro por MP) y `order-alerts.ts`; todos mantienen un refresco de respaldo cada 30 s.
- Frontend del comensal: `core/table-session.ts openStream` sube `liveTick` con cada evento de su mesa; `order-panel.ts` recarga pedidos y saldo.
- `/api/session/stream`: comensal, sólo su mesa.
- `/api/public/orders/:id/stream`: seguimiento de un pedido.
- `/api/stream` filtra por permiso y sucursal asignada (R7, 2026-12-09).
- Mostrador listo (5.61): `advanceTicket` publica `counter_ready` / `counter_ready_cleared` (tema `orders`: `ticketId, orderId, code, station, complete, pending, branchId, branchName`; suena recién con `complete`); lo muestra `core/counter-ready.ts` a quien tiene `orders:create`.
- Aviso de "listo" (R16): `kitchen.service advanceTicket` publica `ticket_ready` (ticket de mesa → READY: `ticketId, orderId, sessionId, tableCode, station, waiterUserId, branchId`) y `ticket_ready_cleared` (→ DELIVERED) en el tema `tables`. El shell muestra la tira "🍽️ Mesa N: listo para llevar" (varias se juntan en una) con sonido a quien tiene `tables:view`; si la mesa tiene mozo asignado, sólo a ese. Se saca con "👍 Ya lo llevo", al entregarse o al cerrarse la mesa.

**Eventos publicados:**
- **tables:** session_opened, session_updated, session_closed, y desde 2026-12-07 waiter_called (`{sessionId, tableId, tableCode, by}`; el shell hace sonar y muestra "Mesa N te llama") y waiter_call_cleared.
- **kitchen:** ticket_new, ticket_advanced, ticket_updated, ticket_removed.
- **orders:** order_confirmed, order_status, order_cancelled, payment_status.
- **payments:** payment_review (2026-12-28, monto o moneda distintos en MP: no se acreditó; mismos datos) · recon_changed (se archivó, devolvió o reabrió un caso: el menú recuenta) · payment_approved (desde 2026-12-22 `{paymentId, amount, sessionId, orderId, branchId, tableCode, waiterUserId, branchName (sólo con más de una sucursal), remaining, excess}`; `core/payment-alerts.ts` lo muestra y lo hace sonar), balance_updated.
- **session:** waiter_call (desde 2026-12-07, `{pending}`), table_moved (desde 2026-12-06, "Cambiar de mesa"), participant_joined, participant_left, order_mode_changed, order_confirmed, order_status, balance_updated, someone_ordering, menu_availability_changed, y desde 2026-12-04 order_updated (modificación del personal), order_cancelled y session_closed (cierre normal, forzado o automático).
- **menu:** availability_changed.
- **order_tracking:** order_ready.

**Outbox (`domain_events`):**
- Se escribe en la misma transacción y un worker lo despacha cada 10 s a `bus.js`, que **no tiene suscriptores**.
- Tipos: TableSessionOpened/Closed, SessionParticipantJoined, OrderConfirmed/Amended/Cancelled, KitchenTicketQueued, PaymentApproved, StockLow.

**Jobs (dentro del proceso del backend, arrancados en `server.js`):**

| Job | Frecuencia | Qué hace |
|---|---|---|
| outbox worker | 10 s | Despacha domain_events |
| releaseExpiredReservations | 60 s | Libera reservas de stock vencidas |
| purgeDomainEvents | 60 s después de arrancar, luego cada 6 h | Borra eventos despachados de más de 7 días, por lotes |
| tableHousekeeping | 5 min | Cierre automático y mesas colgadas (§7.5) |
| checkMpPayments | 10 s | Cobros de MP sin pagar (seguido al principio, cada vez menos hasta el día): consulta a MP y acredita los aprobados (desde 2026-12-28) |
| expireMpPayments | 5 min | Pagos de MP a medias: consulta a MP y vence los que no existen (desde 2026-12-09) |

**Auditoría:** `audit_log` registra quién, qué entidad, la acción y el antes y después. Las acciones del sistema llevan `req: null`.

---

## 13. Tests y entorno local

- Framework: `node:test`. Son 114 archivos y 850 tests, todos verdes al 2026-12-28. Las convenciones están en `TESTING_STRATEGY.md`.
- **Única forma segura de correrlos:** `bash backend/scripts/test-local.sh [archivos…]`. Levanta un MySQL descartable en Docker (127.0.0.1:33179, base `pc_fix`), simula Firebase, bloquea la red externa y **aborta si la base no es la descartable**.
- **Nunca correr con el `.env` real:**
  - apunta a `127.0.0.1:3307`, que es el MySQL de **otro proyecto**;
  - los tests de usuarios crean cuentas en Firebase `restiapedidos`, que es **producción**.
- Cada archivo de test usa su propio tenant id (998xxx), y `resetTenant` limpia antes y después.
- Para detectar conexiones anidadas: `DB_CONNECTION_LIMIT=1 bash backend/scripts/test-local.sh`.
- Desarrollo local:
  - `npm run install:all`;
  - `npm run dev` (backend en :3001 y frontend en :4200);
  - `npm run migrate`;
  - `npm --prefix backend run seed -- --tenant "Café Demo" …`.

---

## 14. Cómo mantener este mapa

Al terminar cualquier cambio, en el mismo commit:

1. **Ruta nueva o cambiada:** §5, y §8 si una pantalla la usa.
2. **Migración nueva:** §6 y `DATABASE_SCHEMA.md`.
3. **Setting nueva:** `settings.routes.js KEYS` y §10, con el default y quién la consume.
4. **Variable de entorno nueva:** `config.js`, `.env.example`, `render.yaml`, §11 y `DEPLOY.md`.
5. **Job, evento SSE o domain event nuevo:** §12.
6. **Pantalla nueva o cambiada:** §8 y su tutorial en `frontend/src/app/core/help/tutorials.ts` (toda pantalla lleva tutorial). Después, `node docs/manual/generar-manual.mjs` para rehacer el manual en PDF (`docs/manual/`). **Permiso nuevo:** §9 y `shared/permissions.js`.
7. **Cambio de flujo o de máquina de estados:** §7 y `BUSINESS_LOGIC.md`.
8. Actualizar la línea "verificado contra el código" del encabezado con la fecha y el commit.
9. Además, como siempre: `CHANGELOG.md`, `KNOWN_ISSUES.md` y `AGENT_HANDOFF.md`.
10. **§15 (análisis):** si el cambio corrige o crea un riesgo de §15.3, marcarlo o agregarlo ahí. Rehacer el análisis completo cada tanto, cifras de §15.1 incluidas.

Si algo de este mapa no coincide con el código, **manda el código**: corregí el mapa y dejalo anotado en el CHANGELOG.

---

## 15. Análisis del sistema (2026-12-08, commit `6202e8c`)

> **Foto vieja (2026-12-08).** Lo vigente está en `AGENT_HANDOFF.md` §3 y §4. Desde entonces se hicieron, entre otros: M1, M2, K2, juntar mesas, confirmación del mozo y manual de uso.

Foto del estado del sistema: qué tamaño tiene, qué está sólido, qué riesgos quedan y en qué orden conviene atacarlos. Cada riesgo dice cómo se verificó:
- **verificado** = mirado en el código ese día;
- **reproducido** = probado con un test;
- **anotado** = viene de `KNOWN_ISSUES.md` y no se volvió a probar.

El detalle de cada punto está en `KNOWN_ISSUES.md` y en `AUDITORIA_UX_2026-12-05.md`.

### 15.1 Tamaño

| Qué | Cuánto |
|---|---|
| Backend (`backend/src`) | ~12 900 líneas JS; 14 módulos; ~200 rutas (2026-12-22) |
| Frontend (`frontend/src/app`) | ~11 900 líneas TS (2026-12-22); 21 pantallas con ruta, todas con tutorial |
| Base | 21 migraciones, ~70 tablas |
| Tests | 99 archivos, **646/646** con `test-local.sh` (2026-12-22). Frontend: **0 tests automáticos** |
| Dependencias backend | 11 directas (express, mysql2, zod, firebase-admin, jsonwebtoken, helmet, cors, express-rate-limit, geoip-lite, ulid, dotenv) |
| Archivos más grandes | `orders.service.js` 678, `tables.service.js` 628, `payments.service.js` 615, `client/table-session.ts` 592, `client/order-panel.ts` 560 |
| Historia | 82 commits en `main`; producción en Render + Firebase, **todavía sin clientes reales** |

### 15.2 Qué está sólido

- **Aislamiento multiempresa:** `tenant_id` sale siempre de la identidad (staff) o del JWT firmado (comensal), nunca del body, y hay tests de aislamiento entre empresas y entre mesas (también del canal en vivo).
- **Dinero:**
  - todo en centavos;
  - el precio lo calcula el servidor;
  - transacciones con orden de locks fijo (sesión → pedido → stock);
  - el webhook de MP es idempotente y vuelve a consultar el pago;
  - lo pagado nunca supera el total, y el excedente queda como devolución pendiente.
- **Máquinas de estado explícitas** para mesa, pedido y pago (`*.stateMachine.js`).
- **Permisos** con un catálogo único y reglas anti-escalada (`grantGuard.js`), probadas.
- **Tests seguros:** `test-local.sh` aborta si la base no es la descartable y bloquea la red.
- **Tiempo real:** un solo canal SSE por pestaña, con refresco de respaldo cada 30 s.
- **Uso:**
  - cada rol entra a su pantalla;
  - los textos están en castellano;
  - toda pantalla tiene tutorial;
  - el comensal pide sin escribir, manda el pedido en un paso, llama al mozo y puede agrandar la letra.
- **Trazabilidad:** quién cobró y qué mozo atendió se ven en pantalla. El resto (eventos de pedido, caja, `audit_log`) queda guardado.

### 15.3 Riesgos, por gravedad

**A. Antes de usarlo con clientes reales**

| # | Riesgo | Estado |
|---|---|---|
| R1 | **Base de 10 MB:** alcanza para unos 900 pedidos. Cuando se llena, no se pueden crear pedidos | anotado (medido 2026-11) |
| R2 | **Render free se duerme a los 15 min:** el primer cliente espera varios segundos; mientras duerme no corren los jobs (cierre de mesas, reservas vencidas); cada reinicio borra los llamados al mozo pendientes | anotado; verificado (`waiterCalls.js` en memoria) |
| R3 | ~~**T2 — un pago de MP pendiente nunca vence:**~~ **corregido 2026-12-09** (job `expireMpPayments`). no hay job que lo pase a EXPIRED, y esa mesa no se cierra sola nunca | verificado (ningún código pone EXPIRED) |
| R4 | ~~**T1 — mesa cobrada de más no cierra:**~~ **corregido 2026-12-09** (sólo traba lo que falta cobrar; Conciliación `overpaidSessions`). cancelar un pedido ya cobrado deja `paid > total`; sólo sale con cierre forzado | reproducido 2026-12-04 |
| R5 | ~~**A1 — un pedido con dos tickets se puede cancelar**~~ **corregido 2026-12-09** para el pedido entero (falta: ítems de un ticket avanzado). aunque uno ya se entregó | reproducido 2026-12-04 |
| R6 | **`SESSION_TOKEN_TTL_HOURS=2` en `render.yaml`** contra 6 h del código: el pase del comensal vence a las 2 h, y el código anota que 2 h causaba personas duplicadas. Verificar el valor real en Render | verificado (`render.yaml` dice "2") |

**B. Seguridad y permisos**

| # | Riesgo | Estado |
|---|---|---|
| R7 | ~~`/api/stream` no pide un permiso puntual~~ **corregido 2026-12-09**: temas según permiso (`sse.js` `TOPIC_PERMISSIONS`), con sucursal asignada sólo la suya | corregido |
| R8 | ~~`POST /analytics/rollup/recompute` escribe con un permiso de lectura~~ **corregido 2026-12-09**: pide además `settings:manage` | corregido |
| R9 | ~~**`settingsRepo.get` lee al revés**~~ **corregido 2026-12-09** (también `tables.guest_idle_minutes`). (gana la empresa sobre la sucursal). Lo usan **3 claves**: `tables.invite_minutes`, `orders.allow_individual_payment` y `staff.mozo_can_charge`. Con un valor propio de sucursal y otro de empresa, manda el de empresa. Además, `orders.reservation_ttl_minutes` se lee sin sucursal: un valor de sucursal se ignora | verificado; **la extensión a 4 claves es nueva** |
| R10 | Un comensal puede quitar a otros, agregar personas sin límite y tomar otra identidad con "Sí, soy yo". Quitar a alguien no lo veta: puede volver a escanear | anotado |
| R11 | Sin lock: `forceCloseSession`, `completeOrder`, `cash.addMovement`, `advanceTicket` | anotado |

**C. Fallas de flujo (molestan, no pierden plata)**

| # | Riesgo | Estado |
|---|---|---|
| R12 | ~~**T4 — "Pide la cuenta" falso:**~~ **corregido 2026-12-09** (falta el botón real de pedir la cuenta). cualquier cambio de pago o pedido sube la mesa a BILL_REQUESTED | verificado (`payments.service.js` `syncSessionStatus`) |
| R13 | Pedido duplicado por toques rápidos del comensal (dos borradores) | anotado, no reproducido |
| R14 | "Pagar mi parte" funciona aunque `orders.allow_individual_payment` esté apagado | anotado |
| R15 | A2 (dos pagos de MP de toda la mesa a la vez), A3 (reserva de receta no liberada si falla el stock simple), y que se liberen reservas de pedidos ya entregados | anotado |
| R16 | ~~El mozo no se entera cuando la comida está lista (M1)~~ **corregido 2026-12-09**: evento `ticket_ready` / `ticket_ready_cleared` (tema `tables`) y cartel en el shell. | verificado (ningún aviso de "listo" en Salón ni en el shell) |
| R18 | **Mercado Pago es uno solo para todo el sistema** (`MP_ACCESS_TOKEN`): con dos empresas, los cobros online de ambas van a la misma cuenta | verificado 2026-12-09 (`mercadopago.provider.js`, `config.js`) |
| R17 | ~~Menú: un código con mayúsculas se rechaza sin decir qué corregir~~ | **corregido 2026-12-09** (código automático, errores al lado del formulario) |

**D. Deuda técnica**

- **Frontend sin tests:** hoy se prueba sólo compilando y con capturas a mano. Es lo más frágil cuando se cambia una pantalla.
- **Servicios grandes:** `orders`, `tables` y `payments` rondan las 650 líneas cada uno. Funcionan y tienen tests; no partirlos sin pedido.
- **Lógica duplicada:** el ruteo a cocina está en `submitOrder` y en `routeItemsToKitchen`; hay que corregir las dos copias.
- **Outbox sin lectores:** `domain_events` se escribe y nadie lo lee (`bus.js` no tiene suscriptores). Es la tabla que más crece (R1).
- **Configuraciones que se guardan y nadie lee:** `tips.*`, `loyalty.points_*`, `alcohol.min_age`, `cancellation.free_window_minutes`, `currency`.
- **23 ventanas del navegador** (`prompt`/`confirm`/`alert`): problema G5 de la auditoría.
- **Proveedores sin implementar a propósito:** AFIP (falta CUIT y certificado) y buzzers por radio.
- **Devoluciones congeladas** por decisión del dueño: el refund de MP llama a la red con la transacción abierta.

### 15.4 Lo que falta de producto

Lista única y numerada de todo lo pendiente, con la solución propuesta y si va configurable: `KNOWN_ISSUES.md` → "Lista única de mejoras a hacer".

| Tema | Qué falta |
|---|---|
| Personas mayores (comensal) | Botón "Agregar" grande; lo más pedido primero; fotos grandes y menos texto |
| Salón / mozo | M1 aviso de "listo"; M2 mesas por urgencia; M3 cobrar dentro de la mesa; M4 una sola forma de agregar; M5 "Cobrar" al cerrar con saldo; aclaraciones y extras al cargar |
| Mesas | El mozo habilita la mesa; plano de mesas; Juntar mesas; reconocer el celular que vuelve |
| Mostrador y caja | X1 menú con categorías y buscador; X3 tarjeta/transferencia; pedidos de mesa a la vista (hoy sólo en Mesas, Cocina y Caja) |
| Cocina | K2 recordar la estación; K3 deshacer |
| Quién hizo qué | Resumen por persona en Analítica; quién cambió cada pedido |
| Avisos | Push al celular (FCM) con la app cerrada |
| Clientes | Registro del comensal, cupones al pagar, premios por visitas (la base `crm`/`loyalty`/`promotions` ya existe) |
| General | G4 (dos "Mesas"), G5 (ventanas del navegador), G6 (errores lejos del botón), C3 (dos botones para mandar), C5 (reintentar al unirse); manual de uso |

### 15.5 Orden recomendado

Infraestructura de producción, copias de seguridad y migración futura: `INFRAESTRUCTURA.md` (2026-12-09; se sigue en planes gratis hasta comercializar). Para salir a la venta, ver `LANZAMIENTO.md` (2026-12-09): primer cliente (parte A) y varios clientes (parte B; bloqueante: **una sola cuenta de Mercado Pago para todo el sistema**, `config.mercadopago.accessToken`).

1. **Infraestructura antes de abrir al público (R1, R2, R6):** subir de plan la base y Render, y revisar el TTL en Render. No es código: es decisión y costo del dueño.
2. **Dinero que traba (R3, R4, R5):** vencer los pagos de MP pendientes, cerrar la mesa cobrada de más y bloquear la cancelación de lo ya entregado. Uno por vez, con un test que falle primero.
3. ~~**Permisos (R7, R8, R9)**~~ hechos 2026-12-09: cortos y con poco riesgo de romper algo; R9 afecta configuraciones que ya están en uso.
4. **Flujo del salón (R12, R16, M3):** el "Pide la cuenta" falso y el aviso de "listo".
5. **Producto en el orden del dueño:** personas mayores → mesas → reconocer el celular → resto de la Ola 1 → manual → clientes y cupones.
6. **Tests de frontend:** sumar al menos pruebas de los flujos del comensal (entrar, pedir, mandar, pagar) antes de seguir cambiando esas pantallas.
