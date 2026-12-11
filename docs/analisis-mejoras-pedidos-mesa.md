# Análisis: mejoras de pedidos de mesa (protocolo multiagente de 10 rondas)

Fecha: 2026-12-10 · Rama `feat/ola1-ux`, commit `eccfb6d` · **Sólo análisis: no se modificó código, no hubo migraciones, ni cambios de base, ni publicación.** Este archivo es el único creado en el repo.

## 0. Cómo se hizo

### Agentes realmente usados
| Rol | Agente | Tipo |
|---|---|---|
| Arquitectura | `arquitecto` | especializado del proyecto (.claude/agents) |
| UX/UI | `ux-ui` | especializado del proyecto |
| QA | `qa` | especializado del proyecto (en este protocolo no corrió pruebas) |
| Seguridad | `seguridad` | especializado del proyecto |
| Auditoría | `auditor` | especializado del proyecto; entró recién en la ronda 8, sin leer el debate |
| Backend | `general-purpose` con rol asignado | **no existe agente especializado**; agente general real |
| Frontend | `general-purpose` con rol asignado | ídem |
| Cocina y comandas | `general-purpose` con rol asignado | ídem |
| Bases de datos | `general-purpose` con rol asignado | ídem; no se conectó a ninguna base |
| Pagos | `general-purpose` con rol asignado | ídem |

Todos los agentes fueron ejecuciones reales que leyeron el código del repo; ningún debate fue simulado. Cada agente leyó los informes de rondas anteriores y respondió por escrito; los informes intermedios quedaron en el scratchpad de la sesión (fuera del repo). Las rondas 7 a 9 se interrumpieron una vez por el límite de uso y se retomaron con los mismos agentes. A pedido del dueño, las rondas 9 y 10 se hicieron con menos agentes para ahorrar uso.

Restricciones cumplidas: solo lectura del repo; sin correr la suite (usa Docker compartido); sin migraciones, dependencias, bases, configuración ni deploy.

### Las diez rondas
| # | Ronda | Participantes | Qué pasó |
|---|---|---|---|
| 1 | Inspección independiente | Arquitectura, Backend, Frontend, UX/UI, Cocina, BD, Pagos, QA, Seguridad | Cada rol mapeó el código de su área. Surgieron dos contradicciones: Backend dijo que ningún botón usa el "mandar todo" del mozo y Frontend dijo que sí; Backend y Arquitectura discreparon sobre si el ítem que entra en carrera suma al total. |
| 2 | Verificación cruzada | Los 9 | Backend **se retractó**: el botón "📣 Cerrar pedidos pendientes y avisar a cocina" existe (session-order-detail.ts:58-61, :219). Se confirmó la carrera agregar/enviar en dos escenarios (Backend, Arquitectura, BD y Pagos). Seguridad resolvió su hipótesis: un QR fotografiado permite entrar de lejos a una mesa ocupada, y con `claim` se hereda un comensal por su nombre (ALTA). Pagos confirmó R-SA1 y que el autocierre deja borradores huérfanos. |
| 3 | Propuestas | Arquitectura (A), Backend (B), UX/UI (C) | Tres propuestas independientes. A y B: ruta nueva `request-bill`. C: reutilizar `/call-waiter` con `reason` y sacar caminos del comensal. |
| 4 | Objeciones | Pagos, Cocina, BD, Seguridad, Frontend, QA | Seguridad y QA: fusionar la cuenta con el llamado hace que "Ya voy" borre la cuenta, y el DELETE de C deja que cualquiera cancele lo de otro. Seguridad: `tables:view` no alcanza para atender (lo tiene el rol auditor y asigna mozo). Pagos: B tocaba `submitOrder` en una fase "sin dinero"; R-SA1 por reloj no alcanza. QA: `ValidationError` no cambia el `code`; el orden de C promovía el botón del mozo antes de cerrar la carrera. Cocina: la ruta `/api/kitchen/board` no existe; "Tanda N" se renumera; "Después" no debe descartar. BD: leer `session_id` con `lockOrder` invierte el orden de bloqueos. Frontend: C era un rediseño de 500-700 líneas. |
| 5 | Respuesta y revisión | A, B, C | Los tres aceptaron la mayoría de las objeciones. C retiró `reason`, el DELETE abierto, "Cobrando" y D4/D5, y adoptó `request-bill`. B retiró el cambio en `submitOrder`, el 404 y `public_id`. A aceptó el orden de bloqueos de BD y R-SA1 por saldo. |
| 6 | Propuesta unificada v1 | Arquitectura | Fusión de A', B' y C' con 6 desacuerdos vivos (V1–V6). |
| 7 | Revisión de la unificada | Backend, Frontend, UX/UI, Cocina, BD, Pagos, QA, Seguridad | Cada rol fijó su posición sobre V1–V6 y pidió correcciones, entre ellas: una espera también después de cancelar (spam de sonido), nada de auditoría escrita por el comensal (base de 10 MB), `max(0,…)`, el aviso de pago en curso que no traba el cobro, los tests T0.15–T0.19, `lockSession` en cancelar y el candado de `ensureDraft`. |
| 8 | Unificada v2 y auditoría independiente | Arquitectura, y después el Auditor | El auditor verificó 25 afirmaciones contra el código (24 correctas, 1 cita imprecisa). No encontró hallazgos críticos ni altos. Encontró 4 medios: H1 inactividad, H2 insignia antes de la Fase 2, H3 cierre de la mesa sin limpiar los avisos, H4 sucursal. |
| 9 | Respuesta a la auditoría | UX/UI, Seguridad | Aceptaron H1 (pasa a decisión del dueño, con la variante del "pase sólo en memoria"), H2 (la insignia pasa a la 3b), H4 (no bloqueante: KNOWN_ISSUES más test) y H9 (sólo booleano). Texto neutro: "Ya vienen con la cuenta". |
| 10 | Cierre | Arquitectura | Versión final con todos los hallazgos resueltos (abajo). |

### Hechos comprobados que cambiaron el enfoque
- El "mandar todo" del mozo **ya existe**: endpoint `POST /api/orders/sessions/:id/submit-all` y su botón. El objetivo 2 no requiere un camino nuevo, sino volver seguro el que existe.
- **Carrera real** entre agregar o cambiar un ítem y enviar el pedido (orders.service.js:254-262, 398-429). Puede dejar un ítem en un pedido ya en cocina sin ticket ni stock, cobrado en "mi parte". O al revés: un ítem fuera del total, que el local regala. Hoy ya puede pasar con "Ya pedimos todo", y promover el botón del mozo lo haría más frecuente. Arreglarlo es **motor de dinero**.
- `BILL_REQUESTED` es del motor de pagos (payments.service.js:43) y no puede volver a ORDERING (tableSession.stateMachine.js:24). Usarlo para "Pedir la cuenta" trabaría la mesa.
- "Ya pedimos todo" del comensal manda también los borradores de los demás (orders.service.js:670-683).

---

# Propuesta final (resultado de la ronda 10)

- Repo `c:\angular\pedidoscofee`, rama feat/ola1-ux, commit eccfb6d. Sólo se leyó el código: nada se modificó.
- Rutas relativas a `backend/src/` o `frontend/src/app/`.
- HECHO = verificado en el código (un auditor independiente verificó 25 afirmaciones: 24 correctas, 1 imprecisa, ya corregida). El resto es diseño hasta que lo prueben los tests.

## 1. Resumen ejecutivo
- **O1** (pedidos y pagos por comensal) y **O3** (tandas) **ya existen**. Sólo llevan tests y dos destrabes de pantalla.
- **O2** (el mozo manda todo en un toque) **ya existe**: `POST /api/orders/sessions/:id/submit-all` y su botón en shared/session-order-detail.ts:58-61. Tiene una **carrera real**: agregar un ítem mientras se manda deja ítems sin cocina o cobrados de más (orders.service.js:254-262, 398-429). Hay que cerrarla, con autorización por ser motor de dinero, antes de promover el botón.
- **O4** ("Pedir la cuenta") **no existe**. Se hace con el mismo patrón en memoria de "Llamar al mozo": sin escribir en la base, sin tocar el estado de la mesa ni BILL_REQUESTED.
- **Sin migraciones.** Contratos sólo aditivos. No se tocan cobros, caja, propinas, reembolsos ni stock, salvo en la Fase 2 y en D3, ambas con autorización.
- La auditoría no encontró hallazgos CRÍTICOS ni ALTOS. Los 4 MEDIOS (H1–H4) quedan resueltos abajo.

## 2. Solución por objetivo

### O1 — Individual (sin código)
Tests de caracterización:
- cada pedido lleva el participant_id del token;
- nadie edita lo ajeno (orders.session.routes.js:18-26);
- "Pagar mi parte" cobra lo propio (payments.service.js:122-127), también después de un submit-all del mozo (T0.15).

### O2 — El mozo consolida y manda
**Fase 2 [MOTOR DE DINERO]**, en orders.service.js:
- **addItem, updateItem y removeItem**: dentro de la transacción, `lockOpenSession` → `lockOrder` → `assertEditable` y `staffAmend` con el estado fresco. Mismos mensajes y el mismo 409 ORDER_NOT_EDITABLE.
- **submitOrder**:
  - `session_id` se lee con el pool antes de la transacción;
  - comentario de guarda sobre REPEATABLE READ;
  - el atajo "ya confirmado" (:402) sigue antes del control de mesa cerrada (:406).
- **cancelOrderOnce**:
  - `if (session_id) tablesRepo.lockSession` antes de lockOrder;
  - sin `lockOpenSession`, para que cancelar en una mesa cerrada siga funcionando;
  - así desaparecen los ciclos cancelar↔enviar y cancelar↔cobrar sin tocar chargeSession.
- **retryOnDeadlock** en submitOrder y en los tres amend. Reintenta sólo el código 1213; los efectos posteriores al commit corren una sola vez, como en cancelOrder (:521-523).
- Orden de bloqueos final: sesión → pedido, o pago → sesión → pedido. Sólo quedan ciclos con cocina, y los dos lados reintentan.

**Fase 3a** (sin dinero, sin promover el envío):
- submitAllDraftsInSession (sólo el catch y la auditoría; no cambia stock ni tickets):
  - `skipped[].code` aditivo: EMPTY_ORDER si no tiene ítems y el error es VALIDATION; RETRY si el código es 1213 o 1205 (el 1205 no se reintenta, sólo se rotula); si no, err.code;
  - writeAudit `submit_all`;
  - guestActor con participantId.
  - `{submitted, skipped}` no cambia.
- listOpenSessions: `draft_orders` (borradores con ítems), `payments_in_flight` y `payments_in_flight_since` (minutos).
- Front:
  - session-order-detail: un error ya no borra el detalle; hasDrafts sólo con ítems; EMPTY_ORDER oculto;
  - order-panel: ante ORDER_NOT_EDITABLE en add(), borrador nuevo y un reintento; candado en ensureDraft (dos "+" rápidos = un solo borrador);
  - confirm() de "Ya pedimos todo" con los nombres de quiénes se manda;
  - aviso del mozo "⏳ pago online iniciado hace N min: preguntá si pagó; si no, cobrá igual" (avisa, no traba).

**Fase 3b** (después de la 2): insignia "🕒 N sin mandar" en el Salón (**H2**) y bloque "Sin mandar" con lista por persona. Confirmación en el bloque: "¿Mandar 4 cosas de 3 personas? Marta todavía está eligiendo". Lo que no salió se muestra por nombre con "Probar de nuevo".

### O3 — Tandas (ya funciona)
- Destrabado en la 3a.
- Fase 4: el comensal ve "1.er pedido · 21:10", ordenado por `ordered_at` y `id`, con los cancelados tachados y el borrador sin número.

### O4 — Pedir la cuenta (Fase 1, sin dinero, sin escrituras en la base)
**Backend:**
- waiterCalls.js:
  - la API actual queda igual;
  - funciones nuevas getBill, callBill, ackBill (marca atendido, no borra), cancelBill (sólo quien la pidió) y clearBill;
  - espera de 60 s después de pedir, atender o cancelar; vence a las 2 h.
- Rutas:
  - `POST /api/session/request-bill`, sin body → `{billRequest, already, cooldown}`;
  - opcional `DELETE /api/session/request-bill`, que sólo deja rastro en el logger;
  - `POST /api/tables/sessions/:id/bill-request/ack` con `tables:open_session` **o** `payments:charge` (middleware local "cualquiera de"), sin claimWaiterIfEmpty.
- `sessionToken.js:122`: Set exacto `{call-waiter, request-bill}`.
- Campos nuevos: `bill_request` (listOpenSessions) y `billRequest` (getGuestSession).
- SSE nuevos: `tables/bill_requested`, `bill_request_acked`, `bill_request_cancelled` y `session/bill_request`.
- **H3:** cerrar la mesa NO limpia los avisos en memoria. Se conserva el comportamiento de hoy, no se toca el cierre ni la cola del cobro (payments.service.js:269), y no aparece nada: las mesas cerradas no se listan, getGuestSession da SESSION_CLOSED y el shell limpia con `session_closed`.

**Front:**
- Botón "🧾 Pedir la cuenta" junto a "🙋 Llamar al mozo".
- Carteles: "🧾 **Ya pediste la cuenta.** En un momento te atienden." → "🧾 **Ya vienen con la cuenta.**" (el mozo de fábrica no cobra) → "✅ Ya está todo pagado".
- `already` y `cooldown` nunca se muestran como error. Si falla: "No pudimos pedir la cuenta. [Probar de nuevo]".
- `bill_request` va en la lista del EventSource (core/table-session.ts:226-228).
- Shell: cola `bills` propia, con [Voy a cobrar] (charge+view, abre Caja), [Ya voy] o sólo [Después] (pospone 90 s).
- Salón: insignia "🧾 Pide la cuenta · hace N", que pasa a "en camino · Juan" después del ack.
- Tutoriales cliente-mesa y staff-mesas.
- El "Falta $ X" sólo con payments:view es una regla de pantalla. **H5:** GET /sessions/open ya entrega montos a tables:view; no expone nada nuevo.

**Transversal (Fase 1):** "Después" en el aviso de plato listo (shell.ts:105-116). Pospone 90 s, nunca descarta.

### Cocina (Fase 4)
- listBoard: + session_id, participant_id, ordered_at y display_name (JOIN con tenant).
- `ticket_ready` con el nombre del comensal.
- KDS: bloques por (mesa, tanda), con la tanda definida por una ventana **anclada** de 90 s desde el primer pedido; reloj por bloque; hora del pedido y nombre del comensal; avance por ticket, igual que hoy.

## 3. Fases
Todas con `scripts/test-local.sh` (nunca el .env real), con el límite normal y con `DB_CONNECTION_LIMIT=1`. El front se verifica con capturas a 360 px y en escritorio, con y sin "Aa", y con dos navegadores. Backend (Render) antes que frontend (Firebase): el front tolera un 404. Una falla por vez. Sin commit ni publicación sin el "sí".

| Fase | Qué | Aceptación | Autorización |
|---|---|---|---|
| 0 | Tests T0.1–T0.19 | Caracterización en verde. Carreras (T0.3–T0.5), R-SA1 (T0.7) y reintento inyectado (T0.17) en **rojo**. T0.14 (amend↔cocina) corre antes del cambio para medir el estado de hoy (**H7**). Ningún test existente cambia | Commit |
| 1 | O4 + "Después" del plato listo | T1.x en verde (abajo); el estado, total y paid de la mesa idénticos; 0 pagos nuevos; curl pedir → atender → cancelar → espera; capturas de cuenta y llamado en la misma mesa | Publicar |
| 1b | Pantalla de inactividad con Llamar / Cuenta / Pagar | Ver D1 | **Decisión del dueño** |
| 2 | Carrera, orden de bloqueos y reintentos | T0.3–T0.5 y T0.17 en verde; regresiones T0.18 en verde; T0.8, T0.14 y T0.16 sin 5xx en 15 vueltas; mismos mensajes | **Sí: motor de dinero** |
| 3a | Destrabes y señales sin promover | `{submitted, skipped}` igual; EMPTY_ORDER; una fila de audit_log; capturas | Publicar |
| 3b | Insignia y bloque "Sin mandar" | Requiere la 2 publicada, y D3 decidido antes o junto (**auditor**). Dos navegadores: nunca un ítem huérfano | Publicar |
| 4 | Cocina en bloques y ordinales | listBoard aditivo, con NULL de mozo y de mostrador; capturas con 4 comensales y 2 estaciones | Publicar |

**T1.x:**
- 10 pedidos de cuenta seguidos → 1 solo evento;
- el llamado y la cuenta no se pisan;
- espera de 60 s después de pedir, atender o cancelar, con reloj inyectable;
- atender: 403 con sólo tables:view; 200 con open_session; 200 con charge; 200 superadmin;
- DELETE sólo de quien la pidió;
- con el pase vencido: request-bill 200, crear pedido 409 GUEST_IDLE;
- mesa cerrada 409; otra empresa → 404;
- **H4:** atender la cuenta de otra sucursal de la misma empresa → 200 hoy (fija el contrato actual);
- /call-waiter intacto (waiter-call.test.js:79).

## 4. Decisiones del dueño (con recomendación)
1. **D1 — Inactividad (H1).** Hoy, cuando vence el acceso, se borra el pase (core/table-session.ts:51, 77-80; decisión del 2026-12-06).
   - Variante de UX: el pase se borra del celular pero queda **sólo en la memoria** de esa pestaña. La pantalla de inactividad muestra [Sigo en la mesa], [🙋 Llamar], [🧾 Pedir la cuenta] y [Pagar] (svc.balance/pay, core/table-session.ts:207-212), sin menú ni "+". Al recargar, vuelve a la entrada.
   - Condiciones de Seguridad: ese pase sólo usa rutas exentas y lecturas; un test fija que crear un pedido sigue dando GUEST_IDLE.
   - **Recomiendo: sí.** Cumple "mirar y pagar no se frenan" sin devolver el "+". Mientras no se decida, el tutorial no lo promete.
2. **D2 — Ver el pago online en curso desde el comensal (H9).** Del lado del mozo es imprescindible y no se consulta. Del lado del comensal, **recomiendo: sí, sólo booleano**: "⏳ Hay un pago online en curso en la mesa. Esperá un momento antes de pagar de nuevo." Sin nombre ni monto.
3. **D3 — R-SA1 [dinero].** Hoy, si se aprueba un pago de MP, se marcan PAID pedidos confirmados después del checkout. Decidir antes o junto con la 3b.
   - Mínima: INDIVIDUAL marca sólo si la parte del comensal quedó en 0; GROUP sólo si la mesa quedó PAID; y `markOrdersIfSessionSettled` después de cada aprobación.
   - Completa: además, si queda saldo, marcar de más viejo a más nuevo los pedidos cubiertos.
   - **Recomiendo la mínima.**
4. **D4 — "Ya pedimos todo" del comensal.** Hoy manda también lo ajeno.
   - **Recomiendo** "cada uno manda lo suyo": parámetro opcional en el servidor, sólo para la ruta del comensal, y quitar el botón. Sin setting.
   - Si no se decide, no cambia nada, salvo que el confirm() nombra a quiénes se manda.
5. **D5 — No autocerrar la mesa al pagar si hay borradores con ítems recientes** (tables.housekeeping.js:78-81, con close_when_paid). Es una regla de cierre, no de dinero. **Recomiendo: sí.**
6. **D6 — Orden de los avisos del mozo.** **Recomiendo:** llamado > plato listo > cuenta > pedidos nuevos (Cocina; Arquitectura de acuerdo). UX y Frontend ponen la cuenta antes que el plato listo.
7. **D7 — Abrir el aviso en vivo también con tables:view** (shell.ts:362). Afecta sólo a roles personalizados sin orders:view. **Recomiendo: sí, junto con la Fase 1.**
8. **D8 — Ver qué pidieron los demás de la mesa** (othersSummary). Opcional; **recomiendo después**.
9. **D9 — waiter-call/clear con tables:view asigna mozo** (lo tiene el auditor). **Recomiendo** exigir tables:open_session, en una falla aparte.

## 5. Acuerdos (todos los roles)
- La consolidación es de la operación y no de los datos: nada fusiona pedidos ni tickets.
- No usar BILL_REQUESTED. La cuenta va en memoria, en una clave propia, y es independiente del llamado.
- El envío del mozo no se promueve antes de la Fase 2.
- `{submitted, skipped}` y /call-waiter quedan intactos.
- Reintento con test determinista.
- En cocina, bloque por mesa y tanda con hora, nunca ordinal. En el comensal, ordinal por ordered_at.
- Sin migraciones.

## 6. Desacuerdos que quedan
| Tema | Posiciones |
|---|---|
| D6 orden de avisos | Cocina y Arquitectura: plato listo antes que la cuenta. UX y Frontend: la cuenta antes. Los demás neutrales |
| D3 variante | Mínima: BD, QA, Seguridad, Arquitectura (como primer paso). Completa: Pagos y Backend (por la analítica intermedia) |
| "Después" del plato listo en la Fase 1 | UX, Frontend, Cocina y Arquitectura: Fase 1. Backend y QA lo aceptan aunque preferían la Fase 4. Sin oposición |

## 7. Alternativas descartadas
| Alternativa | Propuso | Motivo |
|---|---|---|
| BILL_REQUESTED para la cuenta | evaluada por todos | Es del motor de pagos (payments.service.js:43); no vuelve a ORDERING (stateMachine:24) |
| Cuenta por /call-waiter con `reason`; DELETE abierto | UX | Se pisan con el llamado; cualquiera cancela lo de otro |
| Fusionar pedidos o un ticket por mesa | Arquitectura, Cocina | Rompe el pago individual; migración |
| Estado "retenido" o `guest_ready_at`; `batch_no`; tabla de avisos | BD, Cocina, Seguridad, Backend | Migración o máquina de estados; no hace falta |
| submit-all en una sola transacción | Arquitectura | Bloqueos largos; pierde `skipped` |
| session_id con lockOrder; R-SA1 por reloj | Arquitectura | Invierte el orden de bloqueos; TIMESTAMP sin fracción de segundo |
| Cambios dentro de submitOrder en la 3a; 404; alreadySent; FOR SHARE; setting de alcance | Backend | Tocan una función crítica o un contrato sin beneficio |
| "Tanda N" en el KDS; bloque por pedido; ventana encadenada | Arquitectura, UX | Se renumera; no muestra la consolidación; bloques de 6 min |
| Limpiar los avisos al cerrar la mesa (H3) | Backend | Cambia el comportamiento y la cola del cobro sin beneficio visible |
| writeAudit en el DELETE de la cuenta | Backend | Escrituras a voluntad del comensal en una base de 10 MB |
| "Cobrando"; ocultar "Pagar mi parte"; campo `remaining` | UX | Contrato visible; no se cumple en el servidor; dato que ya existe |

## 8. Riesgos y KNOWN_ISSUES nuevos
**Riesgos:**
- La Fase 2 cambia el orden de bloqueos del camino caliente; la mitigan T0.14, T0.16, T0.17 y T0.18.
- Los avisos en memoria se pierden en cada deploy.
- El Salón recarga con el pool de 5 conexiones.
- La ventana de 90 s puede partir un lote (es sólo visual).
- El pago en curso puede ser un falso positivo hasta 30 min (payments.service.js:507-516).

**Documentados (auditor):**
- **H6:** la 3a toca submitAllDraftsInSession sólo en el catch y la auditoría, no en stock ni tickets. Ningún cambio corre en la cola del cobro (el ack no, y H3 queda afuera).
- **H8:** el 1205 sólo se rotula RETRY y no se reintenta.
- **H10:** `skipped[].code` es compatible con payments-flow.test.js:364-367 y session-closed-guard.test.js:224-228.

**KNOWN_ISSUES:**
- **ALTA** — QR fotografiado (tables.service.js:371-386).
- **ALTA** — Claim por nombre (tables.service.js:418-438).
- **MEDIA** — submit-all, `/:id/submit`, listOpenSessions, clearWaiterCall y el ack nuevo sólo filtran por empresa y no por sucursal. Los usuarios son por empresa (**H4**; orders.routes.js:69-75, tables.routes.js:31-32, 51-53).
- **BAJA-MEDIA** — waiter-call/clear con tables:view asigna mozo (D9).
- **BAJA** — Roles personalizados sin orders:view no reciben el vivo (D7).
- **BAJA** — moveSession bloquea mesa → sesión; forceClose escribe sin bloquear.
- **BAJA** — Un pedido ya PAID con un ítem agregado sigue PAID.
- **BAJA** — "Falta $X" es una regla de pantalla; la API ya da los montos a tables:view (H5).
- **INFO** — Los pedidos del mozo no entran en "mi parte".
- **INFO** — Los avisos en memoria se pierden en un deploy y no se comparten entre instancias.

---

## 9. Estado
Análisis terminado. **No se implementó nada.** Para empezar hace falta la autorización del dueño: primero la Fase 0 (tests), y para la Fase 2 la autorización expresa por tocar el motor de dinero. Las decisiones D1–D9 quedan pendientes. Este informe no actualiza CHANGELOG, KNOWN_ISSUES, AGENT_HANDOFF ni SYSTEM_MAP: se pidió crear sólo este archivo. Los KNOWN_ISSUES nuevos del §8 se cargarán cuando el dueño lo autorice.
