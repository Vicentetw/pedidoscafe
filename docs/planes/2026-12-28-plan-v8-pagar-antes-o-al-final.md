# Diseño: «pagar antes o al final», a elección de cada empresa

**Base:** código de `feat/ola1-ux` en `cbb5723`, leído el 2026-12-28. Solo lectura: no corrí pruebas ni reproduje carreras.
**Raíz:** `c:\angular\pedidoscofee\`.
- Backend: `c:\angular\pedidoscofee\backend\src\modules\` (abajo se cita desde ahí).
- Pantallas: `c:\angular\pedidoscofee\frontend\src\app\`.

**Marcas:** [H] = leído en el código. [HIP] = hipótesis. [$] = toca el motor de dinero y necesita tu autorización expresa.

## Resumen para el dueño
1. Cada empresa elige: **al final** (como hoy) o **antes** (el pedido sale a la cocina recién cuando está pago). La sucursal puede cambiarlo.
2. Funciona **sin Mercado Pago**: el cliente pide con el QR, paga en Caja y el cajero toca «Cobrar y mandar». Se cobra y sale a la vez, o no pasa ninguna de las dos cosas.
3. El mozo sigue confirmando que hay gente **antes** de que se pida plata.
4. Con Mercado Pago, lo pedido se **aparta** unos minutos mientras el cliente paga. Si no paga, se suelta solo.
5. Queda un caso raro: alguien paga tarde y ya no hay producto. El sistema no manda ni devuelve nada solo: avisa fuerte y una persona decide.

---

## 1. Qué existe y qué quedó viejo del v7

**No existe** el pago anticipado: no hay settings `prepay`, columnas ni rutas [H]. Mostrador incluso obliga al revés: `chargeOrder` rechaza un pedido sin mandar (`payments\payments.service.js:604-622`).

### Se reutiliza
| Pieza | Dónde |
|---|---|
| Pedido mandado que espera sin ir a cocina (`held_at`) | `orders\orders.service.js:494-545`, `orders\orders.repository.js:264-285` |
| Envío a cocina en una transacción, con reintento ante deadlock | `submitOrder`, `orders\orders.service.js:505` |
| Reserva de ingredientes y descuento de stock simple | `inventory\stock.service.js` (`reserveForOrder`, `releaseForOrder`), `orders\orders.service.js:36-62` |
| Precio, variante y extras congelados al agregar; promo aplicada, también | `order_items.unit_price`; `promotions\promotions.service.js` (`recomputeDiscountForOrder`) |
| Efectivo exige caja abierta | `cash\cash.service.js` (`resolveSessionForCashPayment`) |
| Un cobro de MP a la vez; se verifica, se reusa el link o se vence | `payments\payments.service.js:334-411` |
| Verificar MP antes de recibir efectivo | `creditMpBeforeCash`, `:287` |
| Control de monto y moneda; pago repetido queda para devolver | `:677-709` |
| Rechazado o vencido y después aprobado se acredita | `:710-781` |
| El servidor consulta a MP solo, cada 10 s | `checkRecentMpPayments`, `:897` |
| Vencimiento de pagos a medias | `expireStaleMpPayments`, `:959` |
| Lo que sobra: «Ya devolví la plata» y «Usar para lo que falta» | `payments\reconciliation.service.js:248`, `:410` |
| Números del menú y campanita | `notices\notices.service.js` |
| Empresa → sucursal | `platform\settings.repository.js` |

**Permisos que alcanzan sin migración [H, `0002_seed_system_roles.sql`]:**
- `settings:manage` lo tienen solo dueño y administrador general, más el superadmin. Es justo lo pedido.
- `orders:cancel_after_prep` lo tienen dueño, los dos administradores y encargado.

### Desactualizado o superado del v7
- **Etapa B:** ya está casi toda publicada. El rechazo de su auditoría quedó resuelto por otros caminos: aviso con otro número de operación, devoluciones pendientes con salida, monto distinto, tiempos límite.
- **Etapa C (MP por empresa):** ya no bloquea a una empresa habilitada por el superadmin (`payments\onlinePayments.js`). Sigue bloqueando para un segundo cliente real.
- **`onConfirmed` dentro de `submitOrder`:** lo reemplazo por extraer el tramo «reservar, confirmar y crear comandas» a una función interna. Así `submitOrder` queda igual y el cobro tiene sus propios controles. Elimina las condiciones A-3 y A-5 de la auditoría.
- **«409 si el personal manda un pedido sin pagar»:** lo reemplazo por una regla única (§2, regla 3).
- **Etapa D sin diseñar:** acá va completa.

### Documentos que no coinciden con el código
- `docs\planes\README.md` dice que la etapa 3 de Conciliación no está autorizada. Está publicada (`22e7975`).
- KNOWN_ISSUES 5.54 dice que falta usar lo pagado de más. Ya existe.

---

## 2. Reglas de negocio

**Regla 1. Por canal**
| Canal | Con «pagar antes» |
|---|---|
| **QR** (lo pidió el cliente) | Espera el pago |
| **Mozo** (lo cargó el personal en una mesa) | Sale directo y se paga al final, como hoy |
| **Mostrador y para llevar** | Espera el pago |
| **Delivery** | Como hoy |
| Total $0 (100 % de descuento) | Sale directo |

**Regla 2. Primero el mozo, después la plata.** Si toca confirmar, el pedido queda «esperando al mozo». Al confirmar pasa a «esperando pago». Nunca se cobra algo que nadie verificó.

**Regla 3. Una sola puerta.** Un pedido de cliente con la opción prendida pasa a «esperando pago», **lo mande quien lo mande**: cliente, mozo, «Ya pedimos todo» o la confirmación. De ahí a la cocina solo se llega por:
- el pago aprobado;
- «Mandar sin cobrar», con permiso y auditado;
- «Mandar con lo que ya pagó» (caso raro, §4).

**Regla 4. Lo que se cobra es lo que se cocina.**
- Un pedido esperando pago **no lo edita nadie**, tampoco el personal, y no se le aplican ni sacan promos.
- Para cambiarlo se toca «Cambiar pedido». Eso lo reabre, y al mandarlo de nuevo recibe una marca nueva.
- El servidor calcula el importe. Quien cobra manda el total y la marca que vio; si no coinciden, no se cobra.

**Regla 5. Cada pago es de un pedido.** Ejemplo, mesa 5:
- Ana prepaga $3.000. Beto tiene $2.000 sin pagar, cargados por el mozo.
- La mesa pasa de total $2.000 / pagado $0 a **total $5.000 / pagado $3.000**. Beto sigue debiendo $2.000; Ana, $0.

**Regla 6. Un saldo a favor no se usa solo.** A la mesa le sobran $500 y Ana pide por $800: paga $800 y los $500 siguen a la vista en Conciliación.

**Regla 7. Pagó no es libre.** Con pagar antes en QR, la mesa **nunca se cierra al instante**, aunque esté elegido «Cerrarla al instante». La libera el mozo, o sola a los 30 minutos sin movimiento y sin nada en cocina.

**Regla 8. Agregar después de pagar.**
- El cliente hace un pedido nuevo, que se paga aparte.
- Si el mozo agrega algo a un pedido de mesa ya pago, queda como saldo, como hoy.
- En mostrador, un pedido prepago no se modifica: se cancela o se hace otro.

**Regla 9. Cambiar la opción no toca lo que está en curso.** Un pedido que ya esperaba pago termina con la regla con la que empezó. Nada queda trabado: se puede cobrar, reabrir, cancelar o mandar sin cobrar.

**Regla 10. Un pago tardío sale solo únicamente si todavía tiene sentido:** misma versión del pedido, mesa abierta, hay stock y pasaron menos de 60 minutos desde que se abrió el link. Si no, decide una persona.

---

## 3. Estados, transacciones y bloqueos

### 3.1 Cuatro cosas separadas
| Qué | Dónde vive | Valores |
|---|---|---|
| **Pedido y cocina** | `orders.status` (sin estados nuevos) | `DRAFT` / `REJECTED_STOCK` → `QUEUED` → … |
| **Espera de pago** | `orders.prepay_at TIMESTAMP(3) NULL` (nueva) | Con valor y pedido sin mandar = esperando pago. Es también la **marca de versión** |
| **Stock apartado** | `orders.prepay_payment_id BIGINT UNSIGNED NULL` (nueva, solo etapa 5) | Con valor = hay stock apartado para ese pago |
| **Pago** | `payments.status` (sin cambios) | Tipos nuevos en `kind`: `SESSION_PREPAY`, `ORDER_PREPAY`. Entra en `VARCHAR(20)`, sin migración |
| **Mesa** | `table_sessions.status` (sin cambios) | «Pagó, en cocina» se calcula |

«Pagó y no salió» **no necesita columna**: es un pago con `order_id` y una devolución `PENDING`, sobre un pedido sin mandar.

### 3.2 Transiciones
| De | A | Quién |
|---|---|---|
| Armando | Esperando al mozo | Cliente, si corresponde confirmar |
| Esperando al mozo | Esperando pago | Mozo confirma |
| Armando | Esperando pago | Cliente, mozo o mostrador |
| Esperando pago | Esperando pago + stock apartado | Se abre el link de MP |
| Stock apartado | Esperando pago | Vence, se reemplaza o se reabre |
| Esperando pago | **En cocina y pagado** | Caja cobra, o MP aprueba |
| Esperando pago | En cocina y sin pagar | «Mandar sin cobrar» |
| Esperando pago | Armando | «Cambiar pedido» (si no hay pago en curso) |
| Esperando pago | Cancelado | Cliente o personal (ídem) |

**Prohibido:**
- editar o aplicar promos mientras espera;
- salir a cocina por `submit`;
- cobrar de nuevo un pedido con un pago sin resolver;
- que el comensal cancele algo pagado (ya es así hoy).

### 3.3 Transacciones [$]
**Orden único: pago (si ya existe) → mesa → pedido → stock → comandas → caja.** Coincide con `applyMpPaymentUpdate`, `submitOrder`, `chargeSession` y `recordReturn` [H].

**T1. Poner en espera** (dentro de `submitOrder`, después de `mustHold` y antes de reservar):
- Recalcula totales y promo, guarda `prepay_at` y limpia `held_at`.
- Responde `awaitingPayment: true`. Sin stock ni comandas.
- El setting se lee con `conn` (precedente 5.41).
- Si ya estaba esperando, responde lo mismo.
- Si lo manda el personal, la mesa se confirma y se liberan los demás, como hoy. Además marca aprobada a esa persona: si no, en el nivel «cada persona nueva» su próximo pedido volvería a retenerse.

**T2. «Cobrar y mandar» en efectivo.** Antes de abrirla, si hay links de ese pedido: se consulta a MP y se vencen. Después, todo junto:
1. bloquear mesa y pedido;
2. si ya salió o está pago: `409 ALREADY_SENT` / `ALREADY_PAID`;
3. exigir `prepay_at` igual a la marca, total igual al que vio el cajero, mesa abierta, sin stock apartado por un pago vivo y sin pago por resolver;
4. reservar stock, confirmar y crear comandas (función extraída). **Sin stock: error y se deshace todo**;
5. pago `APPROVED`, asignación con `order_id` y `participant_id`, captura y movimiento de caja;
6. ese pedido `PAID`, y nada más; `paid_amount += X`; `syncSessionStatus`.
   - **No** se llama a `applyApprovedAmount` ni a `markSessionOrdersPaid`.
   - En mostrador: la fidelización, como hoy.

Se envuelve en `retryOnDeadlock`. Los avisos y la auditoría salen después de confirmar.

**T3. Abrir el link** (etapa 5):
1. Fuera de transacción: `assertCanOpen` y `settleInflightOrderMp`.
2. Transacción: mesa → pedido → **reservar stock** → pago `CREATED` → `prepay_payment_id`. Sin stock, no se abre.
3. Fuera: se crea el link.
4. Transacción: pago `PENDING`. Si MP falla: `CANCELLED` y se suelta el stock, juntos.

**T4. MP aprueba.** Rama nueva en `applyMpPaymentUpdate`, solo para los dos `kind` nuevos. Con el pago bloqueado, bloquea mesa y pedido, y:

| Cómo está el pedido | Qué hace |
|---|---|
| Esperando, misma versión, total igual, mesa abierta, menos de 60 min | Suelta lo apartado y reserva **en la misma transacción** (nadie se mete en el medio), confirma, crea comandas, `PAID`, `paid += X` |
| Ya salió sin cobrar y debe | Acredita a la mesa con el tope actual y marca ese pedido pagado |
| Cualquier otro (ya pago, cancelado, reabierto, sin stock, mesa cerrada, muy tarde) | Pago `APPROVED` + devolución `PENDING` por X. **No suma a la mesa ni sale a cocina.** Avisa |

- «Misma versión» = el pago se creó después de `prepay_at`, comparando al segundo.
- Si lo que falló fue el stock, hay que liberar las reservas de ingredientes que hayan quedado (ver §8, H1).

**T5. Soltar el stock.** Con pago → mesa → pedido bloqueados, solo si `prepay_payment_id` es **ese** pago: devuelve stock y pone `NULL`, todo junto. Repetirlo no hace nada.
- Se llama donde un pago se vence, reemplaza, cancela o retiene por monto.
- Un **rechazo no lo suelta** (el cliente suele reintentar con otra tarjeta): lo suelta el plazo.
- Barrido de seguridad en el job de 5 minutos: todo pedido con `prepay_payment_id` y su pago ya terminado o vencido, o con el pedido cancelado o la mesa cerrada.

### 3.4 Invariantes
| Siempre cierto | Garantía |
|---|---|
| Un pago anticipado sube total y pagado en el mismo monto | T2 y T4 |
| Un pedido en cocina no salió por un pago sin confirmar | Regla 3 |
| Hay stock apartado solo con `prepay_payment_id` | T3 y T5 |
| Un pedido tiene como máximo un pago aplicado | Pedido bloqueado y `payment_status` |
| Plata aprobada no aplicada = devolución `PENDING` visible | T4 |
| Todo filtrado por empresa y sucursal en el servidor | Repos y rutas actuales |

### 3.5 Ajustes obligatorios en lo existente (inertes con la opción apagada)
1. `clashesWith` (`payments\payments.service.js:248`) ignora los `kind` nuevos, como ya hace con `SESSION_SPLIT`. **Sin esto, «Pagar toda la mesa» vencería el link de otra persona.**
2. `creditMpBeforeCash`, en los cobros de mesa, los excluye: mira solo los últimos 10 links y podrían tapar a los que importan.
3. `decideAutoFinish` (`tables\tables.housekeeping.js`): con `prepay_qr`, `settledNow` devuelve `null`. Un solo lugar cubre todos los caminos.
4. `cancelOrderOnce` (`orders\orders.service.js:690`): decide «está pagado» **antes** de bloquear. Hay que repetirlo con el pedido bloqueado; si cambió, `409 ORDER_CHANGED`. Vale solo para pedidos con `prepay_at`.
5. `assertEditable`, `applyPromotion` y `removePromotion`: rechazar si espera pago.
6. `closeSession`: con un pago anticipado en curso, `409 PREPAY_IN_PROGRESS`.
7. `draftOrdersInSession`, `draft_count`, `listGuestOrders`, `submitAllDraftsInSession`, `releaseHeldOrders` y `decideQrOpening`: separar «esperando pago» de «sin mandar» y de «mandado». Responden una lista nueva, `awaiting`; `submitted` no cambia de significado.

---

## 4. Casos difíciles

| Caso | Qué pasa |
|---|---|
| Doble toque en «Cobrar», o dos cajeros | El segundo espera el bloqueo y recibe «Ya estaba cobrado». Un solo cobro |
| Se corta internet al cobrar | O se guardó todo o nada. Repetir da «Ya estaba cobrado» o cobra |
| Se agota en Caja | No se cobra. «Se agotó la medialuna: que cambie el pedido» |
| Caja no abierta | No se cobra ni sale. Botón para abrirla, o «Mandar sin cobrar» |
| El cliente cambia el pedido mientras Caja lo tiene abierto | `409 ORDER_CHANGED`, aunque valga igual (café por té) |
| Paga en efectivo con un link abierto | Se consulta a MP. Si ya pagó, el pedido sale y Caja ve «Ya pagó online, no recibas plata». Si no, se vence el link y se cobra. Si MP no contesta, el efectivo sigue, como hoy |
| Pagó en efectivo y después entra el link | Queda para devolver, a la vista |
| Aviso de MP duplicado | Se ignora (pago bloqueado y ya `APPROVED`) |
| Aviso que no llega | Consulta automática cada 10 s |
| Servidor dormido | Al despertar consulta. Con más de 60 min no lo manda solo |
| Rechazado y después aprobado | Sigue apartado; sale |
| Vencido y después aprobado | Si hay stock y sigue vigente, sale. Si no, «Pagó y no salió» |
| Monto distinto | Retenido, como hoy. El pedido no sale |
| Dos pagos del mismo link | El segundo queda para devolver |
| Abandona | Sin link no hay stock tomado. Con link, se suelta a los 15 min; por la frecuencia del job, hasta 20 |
| Se arrepiente **antes** de pagar | «Cambiar» o «Cancelar»: se consulta a MP y se vence el link. Si MP no responde: «probá en un minuto» |
| Se arrepiente **después** de pagar | Lo cancela el personal con motivo, como hoy. Efectivo: «Ya devolví la plata». MP: se devuelve desde el panel de MP y se anota |
| Mover, juntar o separar la mesa pagando | Sin efecto: el pedido cuelga de la cuenta, no de la mesa. La comanda sale con la mesa nueva |
| Liberar la mesa pagando | «Ana está pagando $3.000. Esperá un minuto o cancelá ese pedido» |
| Cierre forzado pagando | Se permite. Si después paga, la plata queda en Conciliación |
| Se saca a la persona | El pedido queda y se puede cobrar o cancelar, como hoy |
| Primer pedido esperando pago, 60 min sin movimiento | La mesa se libera sola. No hay plata tomada. Con un pago en curso, no |
| Uno quiere pagar por todos | En Caja: «Cobrar los 3» cobra uno por uno y dice cuánto recibir y cuáles salieron. Por MP: cada uno lo suyo, o uno carga todo |

**«Pagó y no salió»: opciones de la persona**
- **«Mandar con lo que ya pagó»** (`payments:charge`): si hay stock y el total no cambió. Una sola transacción: comandas, `paid += X` y la devolución pendiente pasa a `APPLIED`, solo si seguía `PENDING`. Usa el turno por empresa de Conciliación (`withReconLock`) y queda en su historial.
- **Cambió el pedido, en mesa:** «Mandar sin cobrar» y después «Usar para lo que falta», que ya existe.
- **«Ya devolví la plata»**, que ya existe. No depende de devolver por MP desde el sistema.

**Cómo se achica ese caso [HIP, verificar en el entorno de prueba de MP]:** solo para estos links, vencimiento propio en MP, `binary_mode` (aprueba o rechaza en el momento) y excluir pagos en efectivo tipo Rapipago, que se aprueban días después. Hoy ningún link lleva esas opciones [H, `payments\providers\mercadopago.provider.js`].

---

## 5. Qué ve cada persona

| Momento | Cliente | Mozo (Salón) | Caja | Cocina |
|---|---|---|---|---|
| Esperando al mozo | «Le avisamos al mozo. Después pagás y sale» | Ventana actual «¿Están sentados?» | Gris: «falta que confirme el mozo» | Nada |
| Esperando pago | «**Falta pagar $3.000 para que salga.**» Botones: Pagar con Mercado Pago (si hay), Pagar en Caja: mesa 5, Llamar al mozo, Cambiar | «💵 1 esperando pago · 4 min», sin urgencia | Renglón «Mesa 5 · Ana · 2 cafés · $3.000 · 4 min» → **Cobrar y mandar** | Nada |
| Pagando online | «Estamos confirmando tu pago. No pagues de nuevo» | «📱 Pagando» | «Pagando online» | Nada |
| Pagó | «✅ Pagado. Ya está en la cocina» | «✅ Pagó · 🍳 en cocina» | Sale de la lista | Comanda normal, con su sonido |
| Venció | «No llegó tu pago y el pedido no salió» → Pagar de nuevo o Cambiar | — | Sigue cobrable | Nada |
| **Pagó y no salió** | «Recibimos tu pago, pero hubo un problema. El personal ya está avisado. **No pagues de nuevo**» | Rojo, primero | Rojo, con las opciones de §4 | Nada |

- **Mozo:** «Liberar mesa» deja de ser el botón principal si queda algo en cocina, listo o esperando pago. Si el local activó «el mozo puede cobrar», tiene «Cobrar y mandar» en la mesa: clave con poco personal.
- **Dueño, en 📋 Pedidos:** estado «Esperando pago», separado de «sin mandar» y de lo demorado. En Configuración: «¿Cuándo pagan tus clientes?», con mesa por QR y mostrador por separado.
- **Mostrador:** el botón pasa a ser «Cobrar y mandar».

**Avisos**
| Qué | Suena | Queda en 🔔 y en el menú |
|---|---|---|
| Entró un pedido a esperar pago | No (el cliente va a la caja) | Suma en Caja; rojo a los 5 min |
| Cliente pide que le cobren en la mesa | Sí, con «Pedir la cuenta», que ya existe | Sí |
| Pago anticipado aprobado | No en Caja: ya suena el pedido nuevo en Cocina | — |
| **Pagó y no salió** | **Sí, a Caja y Salón** | Sí, primero y en rojo. Sale de la base, sobrevive a un reinicio |

**Con 70 pedidos:** la lista de Caja va por más antiguo, con buscador por mesa o nombre y agrupada por mesa. Cocina no ve nada sin pagar.

---

## 6. Qué se toca

**Settings** (en `platform\settings.routes.js`, `KEYS`)
| Clave | Sin fila |
|---|---|
| `payments.prepay_qr` | apagado |
| `payments.prepay_counter` | apagado |
| `payments.prepay_hold_minutes` (5 a 60, etapa 5) | 15 |

**Migraciones** (aditivas; van **antes** del código, porque `ORDER_COLS` nombra las columnas)
- **0023** (etapa 1): `ALTER TABLE orders ADD COLUMN prepay_at TIMESTAMP(3) NULL, ALGORITHM=INSTANT`
- **0024** (etapa 5): `prepay_payment_id BIGINT UNSIGNED NULL` y un índice sobre esa columna.

**API nueva**
| Ruta | Permiso | Etapa |
|---|---|---|
| `GET /api/payments/prepay?branchId=` | `payments:view` | 2 |
| `POST /api/payments/orders/:id/charge-and-send` `{expectedTotal, version, cashSessionId?}` | `payments:charge` | 2 |
| `POST /api/orders/:id/send-unpaid` `{reason}` | `orders:cancel_after_prep` | 2 |
| `POST /api/orders/:id/reopen` | `orders:amend` | 2 |
| `POST /api/session/orders/:id/reopen` | comensal, solo lo suyo | 2 |
| `POST /api/session/payments/orders/:id` (link) | comensal, solo lo suyo | 5 |
| `POST /api/payments/orders/:id/prepay-link` (mostrador) | `payments:charge` | 5 |
| `POST /api/payments/:id/send-paid` | `payments:charge` | 5 |

La del comensal va bajo `/api/session/payments` porque pagar está exento del corte por inactividad [H, `auth\sessionToken.js`].

**Archivos**
- **Nuevo:** `c:\angular\pedidoscofee\backend\src\modules\payments\prepay.service.js`.
- **Backend:**
  - `orders\`: `orders.service.js`, `orders.repository.js`, `orders.routes.js`, `orders.session.routes.js`, `orderTracking.routes.js`
  - `payments\`: `payments.service.js`, `payments.repository.js`, `payments.routes.js`, `payments.session.routes.js`, `payments.schema.js`, `reconciliation.service.js`, `providers\mercadopago.provider.js`
  - `tables\`: `tables.housekeeping.js`, `tables.repository.js`, `tables.service.js`
  - `promotions\promotions.service.js`, `notices\notices.service.js`, `fiscal\fiscal.service.js`
  - `platform\`: `settings.routes.js`, `tenants.service.js`, `tenants.schema.js`
- **Job:** `c:\angular\pedidoscofee\backend\src\jobs\expireMpPayments.js` (barrido).
- **Pantallas:**
  - `features\client\`: `order-panel.ts`, `send-sheet.ts`, `pay-sheet.ts`; y `core\table-session.ts`
  - `features\admin\`: `payments-page.ts`, `settings-page.ts`, `orders-today.ts`
  - `features\staff\`: `staff-tables.ts`, `order-entry.ts`, `counter-charge.ts`
  - `features\shared\session-order-detail.ts`, `features\platform\tenants-page.ts`
  - `core\`: `labels.ts`, `payment-alerts.ts`, `notices.logic.ts`, `shell\shell.ts`, `help\tutorials.ts`

**Empresa nueva:** `createTenant` acepta `payTiming: 'before' | 'after'` opcional. La pantalla lo manda con «Antes» ya marcado. Si no viene, no guarda nada, para no romper el contrato ni las pruebas. Alta y settings van en una transacción (hoy no usa ninguna [H]).

---

## 7. Etapas
Cada una: tu «sí» → pruebas que fallan → código → suite completa sin tocar pruebas viejas → auditoría → tu «sí» para publicar. Orden: migración, backend, página.

**1. Cimientos [$].** Migración 0023 y extraer la función de `submitOrder`. Nada visible.
- *Pruebas:* la suite actual entera, igual.
- *Volver atrás:* `git revert`; la columna queda sin uso.

**2. QR pagando en Caja [$].** Opción apagada, todas las pantallas de §5 y los ajustes 3 a 7 de §3.5.
- *Pruebas:*
  - apagado = idéntico; los tres niveles de confirmación del mozo;
  - cada camino que manda un pedido; sin stock simple y por ingredientes: cero pagos, caja igual, sin reservas activas;
  - mesa compartida, y después toda la mesa, mi parte y partes iguales; mesa cobrada de más;
  - `close_when_paid` prendido: la mesa sigue abierta; aislamiento entre empresas; sucursal pisa empresa; el comensal no accede a lo ajeno.
- *Simultáneas:* dos cajeros; cobrar contra cancelar, reabrir, liberar y cobrar la mesa; 9 envíos con 3 conexiones y con 1.
- *Apagar:* el interruptor. Lo pendiente se termina de cobrar.

**3. Mostrador en efectivo [$].**
- *Pruebas:* doble toque, total $0, para llevar, promo mientras espera, pedido prepago no editable.
- *Límite:* con esta opción prendida, mostrador no ofrece MP hasta la etapa 5.

**4. Empresas nuevas.** La pregunta en el alta, ya marcada.
- *Pruebas:* con «antes», con «al final», sin el campo; las existentes no cambian.
- *Volver atrás:* desmarcarla.

**5. Mercado Pago desde el celular y QR en mostrador [$].** Migración 0024, T3 a T5, «Pagó y no salió» y los ajustes 1 y 2 de §3.5. Solo empresas con cobro online habilitado.
- *Pruebas:*
  - aprobado normal y repetido; rechazado y después aprobado; vencido y después aprobado, con y sin stock; más de 60 min;
  - monto distinto; segundo pago del link; MP caído al abrir, reabrir y cobrar;
  - link de Ana mientras Beto paga la mesa: ninguno afecta al otro;
  - soltar stock dos veces: vuelve una sola.
- *Simultáneas:* aviso contra vencimiento; aviso contra cobro en efectivo; aviso contra cancelar; dos clientes por la última unidad; «Mandar con lo que ya pagó» contra «Ya devolví la plata».
- *Volver atrás:* apagar la opción, esperar que no queden pagos en curso y recién ahí revertir. El código viejo no sabe soltar el stock simple apartado.

---

## 8. Hechos, hipótesis y riesgos

**Hechos en el código (sin reproducir)**
| # | Sev. | Hallazgo | Evidencia |
|---|---|---|---|
| H1 | MEDIA | **Falla preexistente:** un pedido con ingredientes y stock simple reserva los ingredientes, falla el stock simple y se guarda sin liberarlos. Reintentar reserva otra vez. Se sueltan solas a las 4 h | `orders\orders.service.js:561-566` |
| H2 | MEDIA | Cancelar decide si está pago antes de bloquear | `orders\orders.service.js:690-730` |
| H3 | MEDIA | `forceCloseSession` no bloquea la mesa antes de decidir | `tables\tables.service.js:397` |
| H4 | MEDIA | `refundPayment` bloquea caja → mesa; los cobros, mesa → caja. Puede dar deadlock sin reintento. No se toca (congelado) | `payments\payments.service.js:1040-1105` |
| H5 | MEDIA | El comprobante de mesa es uno solo: emitido tras el primer prepago, los siguientes no entran | `fiscal\fiscal.service.js` (`issueForSession`) |
| H6 | BAJA | Quitar un producto de un pedido de mostrador ya pago no aparece en Conciliación | `payments\reconciliation.service.js`, consultas |

**Hipótesis a comprobar**
- Que MP respete vencimiento, `binary_mode` y medios excluidos.
- Que el plan gratis de Render no demore de más la confirmación.
- Que ninguna prueba compare la lista exacta de columnas de un pedido.

**Riesgos del diseño**
| Sev. | Riesgo | Cómo se achica |
|---|---|---|
| ALTA | Cobrar por MP algo que no se puede entregar | Stock apartado, link que vence, aviso fuerte. **No llega a cero** |
| ALTA | Se toca `submitOrder` | Etapa 1 sin cambios visibles y suite completa |
| ALTA | Una sola cuenta de MP: la plata de todas entra en la tuya | Etapa 5 solo para habilitadas |
| MEDIA | Fila en la caja en hora pico | Mozo que cobra, «Mandar sin cobrar», prender por sucursal |
| MEDIA | Tarjeta y transferencia no se registran (solo efectivo y MP) | Decisión 3 |
| MEDIA | Publicar código sin la migración rompe todos los pedidos | Migración primero |
| BAJA | Base de 10 MB: soltar y volver a reservar duplica movimientos de ingredientes. Solo pago por MP con recetas | Aceptable; medir en la etapa 5 |

---

## 9. Decisiones del dueño
| # | Pregunta | Recomiendo |
|---|---|---|
| 1 | En empresas nuevas, ¿«Antes» marcado ya desde la etapa 4, cuando solo se paga en Caja? | **Sí**, es lo que pediste. La pantalla debe decir «tus clientes pagan en la caja» |
| 2 | El pedido que carga el mozo, ¿sale sin pagar? | **Sí** |
| 3 | ¿Agregar «Tarjeta» y «Transferencia» para que el cajero las registre? | **Sí**, como cambio aparte, antes de usarlo en un local real |
| 4 | ¿Quién puede «Mandar sin cobrar»? | Dueño, administradores y encargado, con motivo |
| 5 | ¿Cuánto se aparta lo pedido mientras pagan online? | **15 minutos** |
| 6 | Si a la mesa le sobra plata, ¿se descuenta sola del próximo pedido? | **No.** Puede ser de otra persona |
| 7 | Un pago que llega más de una hora después, ¿sale solo? | **No**, que decida una persona |
| 8 | ¿Ignorar «Cerrar la mesa al instante» con pagar antes? | **Sí** |
| 9 | ¿Comprobante recién al liberar la mesa? | **Sí**, hasta que haya factura electrónica |
| 10 | ¿Corregir antes la falla H1 del stock? | **Sí**, aparte y con su prueba |
| 11 | ¿Autorizás tocar el motor de cobros, etapa por etapa? | Empezar solo por la 1 y la 2 |

Este diseño **no autoriza** a programar, migrar ni publicar.

---

## Para que verifique `auditor-pagos`
1. T2: todo dentro de una transacción, y qué queda si falla cada paso.
2. `paid_amount += X` sin el tope de `applyApprovedAmount`: mesa al día, debiendo y cobrada de más.
3. `remainingByParticipantCents` y `paidByParticipant` con prepagos, pagos al final y pagos «no salió» mezclados.
4. Orden de bloqueos de T2 a T5 contra `refundPayment`, `recordReturn`, `recordUse`, `advanceTicket` y `closeSession`.
5. T4: que la tabla cubra todas las combinaciones de estado de pago, pedido y mesa.
6. T5: que el stock vuelva exactamente una vez, incluido un producto al que le cambian «controlar stock» en el medio.
7. Exclusión de los `kind` nuevos en `clashesWith`, `assertNoOpenMp` y `creditMpBeforeCash`.
8. `prepay_at` como versión: precisión, zona horaria y comparación con `payments.created_at`.
9. «Mandar con lo que ya pagó»: paso de `PENDING` a `APPLIED` y su efecto en `creditOf` y en una devolución posterior.
10. Caminos a cocina que no pasen por las tres salidas de la regla 3.
11. Volver al código anterior con pagos `SESSION_PREPAY` y `ORDER_PREPAY` pendientes.
12. H1 a H6.