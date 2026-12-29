# Auditoría independiente: diseño «pagar antes o al final» (v8)

**Dictamen: etapas 1 a 4 APROBADAS CON CONDICIONES. Etapa 5 RECHAZADA hasta rediseño y nueva auditoría.**

- Código revisado: commit `cbb5723`, rama feat/ola1-ux, árbol limpio.
- Diseño: `C:\Users\EURO\AppData\Local\Temp\claude\s\845291989329\scratchpad\diseno-pagar-antes-v8.md`, sin guardar en git.
- Método: solo lectura de código. **No corrí pruebas ni reproduje nada**, aunque Docker está abierto. «HECHO» significa que se ve en el código, no que lo vi ocurrir. Los números de línea con «~» son aproximados.

Rutas base:
- `[P]` = `c:\angular\pedidoscofee\backend\src\modules\payments\`
- `[O]` = `c:\angular\pedidoscofee\backend\src\modules\orders\`
- `[T]` = `c:\angular\pedidoscofee\backend\src\modules\tables\`

## Hallazgos de severidad ALTA

**1. Cancelar un pedido ya pagado usa la plata de Ana para pagar lo de Beto.** Etapas 2 y 3. HECHO. El mecanismo ya existe; el diseño lo vuelve habitual y contradice sus Reglas 5 y 6.
- **Ejemplo:** Beto debe $2.000 y Ana prepagó $3.000 (mesa: total 5.000, pagado 3.000).
  - Se cancela el pedido de Ana: total 2.000, pagado 3.000, y la mesa queda PAID.
  - A Beto ya no se le puede cobrar. Conciliación muestra solo $1.000 a devolver y Ana pierde $2.000.
  - El pedido de Beto queda UNPAID y fuera de los reportes de ventas.
- **Evidencia:** `[O]orders.service.js:432-444, 739-749`; `[P]payments.service.js:162-186, 1025-1037`; `[P]reconciliation.service.js:93, 102, 355, 390`.
- **Corrección:** al cancelar, en la misma transacción, restar X de lo pagado y dejar una devolución PENDING por X sobre ese pago (mesa 2.000/0, a devolver 3.000). Prohibir también quitar o bajar productos de un pedido prepago: la Regla 8 solo habla de agregar. Toca dinero y requiere autorización expresa del dueño.
- **Prueba:** ese ejemplo exacto, cancelando y también quitando un producto.

**2. Un pago tardío marca «pagado» un pedido que después creció.** Etapa 5, T4, fila «Ya salió sin cobrar y debe». HECHO del diseño.
- **Ejemplo:** link de $3.000, «Mandar sin cobrar», el mozo agrega $1.000 y entra el pago. El pedido queda PAID. En mostrador esos $1.000 ya no se pueden cobrar, porque responde ALREADY_PAID (`[P]payments.service.js:616`).
- **Corrección:** marcar PAID solo si el pago cubre el total, y definir cómo se cobra el resto en mostrador. Si el pago salda la mesa, marcar todos sus pedidos (`:122`).

**3. «Mandar con lo que ya pagó» no verifica que la plata siga en Mercado Pago.** Etapa 5. HECHO del diseño.
- **Ejemplo:** el dueño devolvió $3.000 desde el panel de Mercado Pago y el aviso no llegó. La comida sale gratis.
- **Corrección:** repetir los controles que ya tiene «Usar para lo que falta»: `assertStillInMp`, devolución por fuera y link repetido o retenido (`[P]reconciliation.service.js:134, 455-470, 485`). Usar también su mismo permiso, `payments:refund` (`[P]payments.routes.js:~49`).

**4. Se puede cobrar en efectivo algo que Mercado Pago ya cobró.** Etapa 5. La falla de base ya existe; T4 la vuelve más probable.
- **Ejemplo:** Mercado Pago dice «aprobado», pero falla guardarlo por un choque en la base. `creditMpBeforeCash` atrapa cualquier error y sigue (`[P]payments.service.js:299-301`). Ana paga $3.000 dos veces. Un pago `in_process` tampoco frena (`:294`).
- **Contradicción del diseño:** §4 dice que el efectivo sigue si Mercado Pago no contesta. T2 paso 3 exige que no haya stock apartado por un pago vivo.
- **Corrección:**
  - Reintentar T4 ante choques; hoy no reintentan ni el aviso (`:791`), ni la búsqueda (`:854`), ni la tarea automática (`:975`).
  - «Aprobado sin guardar» e `in_process` deben frenar el efectivo.
  - Si Mercado Pago no responde, pedir confirmación explícita y dejar rastro.

**5. Volver al código anterior después de la etapa 5 no es seguro.** HECHO.
- **Ejemplo:** con el código viejo, un `SESSION_PREPAY` tardío de Ana ($3.000) entra como pago de mesa. Paga los $2.000 de Beto, deja $1.000 a devolver y su pedido no sale (`[P]payments.service.js:751-761`). Un `ORDER_PREPAY` marca pagado un borrador sin mandarlo a cocina (`:762-777`).
- Esperar a que no haya pagos en curso no alcanza: los rechazados y vencidos también pueden aprobarse después (`:730`).
- **Corrección:** la vuelta atrás es apagar la opción, no revertir el código. Si no, hace falta una versión puente que retenga esos pagos.

## Hallazgos de severidad MEDIA

**Etapa 5: pagos y stock**

**6. Plazos y soltado de stock mal cerrados.**
- La tarea automática solo ve pagos CREATED y PENDING (`[P]payments.repository.js:43-55`), así que un rechazado nunca se suelta por plazo. En cambio, el barrido lo soltaría enseguida: se contradicen.
- Usa `mp_pending_expire_minutes` (30 minutos), no los 15 del diseño.
- Al vencer no cierra el link en Mercado Pago (`[P]payments.service.js:984-989`): se puede pagar sin stock apartado.
- `in_process` no tiene plazo (`:982`) y puede retener stock por días.

**7. No se guarda cuánto stock simple se apartó.**
- `[O]orders.service.js:55-61` mira si el producto controla stock ahora, no cuando se apartó. Si alguien cambia esa opción en el medio, aparecen o se pierden unidades.
- Cancelar un borrador no repone (`:745`), y `[T]tables.service.js:1000-1005, 1020-1024` cancela borradores directo.
- Corrección: guardar lo descontado y pasar todas las cancelaciones por T5.

**8. Posible doble liberación de ingredientes. HIPÓTESIS.**
- Las reservas se leen sin bloqueo y la tarea automática no bloquea el pedido. Contra T4 o T5 podría restar dos veces.
- `orders.reservation_ttl_minutes` admite 1 minuto, menos que el apartado.
- Corrección: leer con bloqueo y exigir un vencimiento igual o mayor al plazo del apartado.

**9. T4 sin stock debe conservar el pago y deshacer lo parcial.** Hoy el envío deja REJECTED_STOCK y reservas a medias (`[O]orders.service.js:557-566`). Exigir un SAVEPOINT o equivalente.

**10. «Pagó y no salió» cuenta como ya pagado por Ana** (`[P]payments.repository.js:164-175`). Si después debe $3.000 y la mesa pagó en partes, «mi parte» le da $0. Corrección: restar lo pendiente de aplicar.

**12. La exclusión de los tipos de pago nuevos está incompleta.** Además de `chargeSession`, afecta a `splitEqual` (`[P]payments.service.js:571`) y `useCase` (`[P]reconciliation.service.js:421-423`). Darían «ya se pagó online» por el link de otra persona. Corrección: un filtro único.

**13. La versión del pedido se compara por segundo.** Cambiar café por té del mismo precio en el mismo segundo pasa inadvertido. Corrección: guardar la marca exacta en el pago. La columna `payments.method_detail` existe y no encontré código que la escriba.

**17. Se puede apartar stock gratis.** Con confirmación en «Libre», alguien con el QR aparta todo por 15 minutos y repite. Corrección: poner un tope por persona y por mesa.

**18. Hay textos que empujan a devolver y mandar a la vez.**
- `c:\angular\pedidoscofee\frontend\src\app\features\admin\reconciliation-tasks.ts:471, 486` («Pagaron dos veces», «Devolvele esa plata») y `payment-alerts.ts` se aplicarían a «Pagó y no salió».
- El primero falta en la lista §6 del diseño.
- Tampoco está definido qué pasa al archivar ese caso.

**Etapas 2 a 4**

**11. «Pedir la cuenta» no se ve si la mesa está PAID** (`[T]tables.service.js:120, 699`, y la campanita en `notices.service.js`). Después del primer prepago, el segundo pedido que quiere pagar en la mesa queda invisible. El diseño depende de ese aviso.

**14. Un comensal con envío de «toda la mesa» manda también borradores del mozo** (`[O]orders.session.routes.js:~67`, `[O]orders.service.js:864`). Falta definir qué pasa con lo que no está pagado.

**15. «Todo filtrado por empresa y sucursal» es falso hoy.** Las rutas filtran solo por empresa y `?branchId=` lo elige quien llama (KNOWN_ISSUES 5.31 #4). Ya existía. Las rutas nuevas deben validar la sucursal.

**16. Privacidad.** Un comensal ya puede ver el pedido completo de otro (`[O]orders.session.routes.js:~40`) y cuánto debe cada uno (`[P]payments.session.routes.js:15`). Ya existía. No sumar ahí el estado de pago ni `prepay_payment_id`.

**19. Entre las etapas 2 y 5 el cliente puede pagar lo equivocado.** Mercado Pago seguirá ofreciendo el saldo de la mesa y puede creer que paga el pedido en espera. En mostrador, `chargeOrder` responde «Primero confirmá el pedido» (`[P]payments.service.js:621`), que es circular. Corrección: aclararlo en pantalla y cambiar ese mensaje.

**20. Solo efectivo, con empresas nuevas activadas de fábrica.** El cajero cargará tarjeta y transferencia como efectivo. Un cobro de $10.000 con tarjeta dará un faltante falso de $10.000 en caja.

**21. Comprobante con la mesa abierta.** Un texto de advertencia no alcanza. Debe impedirlo el servidor en sucursales con prepago.

## Hallazgos de severidad BAJA

- El orden de bloqueos «coincide» es inexacto: `chargeSession` bloquea la caja (`[P]payments.service.js:85`) antes que los pedidos (`:478`). No encontré un cruce práctico.
- «Mandar sin cobrar» debe guardar el motivo en `order_events`, dentro de la transacción. La auditoría general se escribe después y puede fallar.
- Los pedidos que esperan pago suman al tope de «sin mandar», con el mensaje «Mandalos a la cocina».
- Un REJECTED_STOCK que pasa a esperar pago debe volver a DRAFT, porque varias consultas miran solo DRAFT.
- La nueva revisión al cancelar debe usar la fila recién leída (`fresh.prepay_at`).
- En la migración 0024, separar la columna y el índice en dos sentencias.
- Falta «volver a heredar de la empresa» en la configuración por sucursal.
- T4 no menciona los puntos de fidelización en mostrador.

## Qué comprobé y está bien

- `settings:manage` es solo del dueño y el administrador general. La configuración no se duplica por sucursal: hay clave única con sucursal vacía incluida.
- Sumar X al total y a lo pagado da exacto, incluso con la mesa debiendo o cobrada de más, y no altera links grupales en curso.
- T2 cabe en una transacción con una sola conexión, si la configuración se lee con esa misma conexión.
- La lista de caminos que envían a cocina está completa.
- Mover o juntar mesas no afecta el prepago, porque el pedido cuelga de la sesión.
- Apagar la opción en la etapa 2 es seguro: quedan borradores.
- H1 a H5 confirmados por lectura; H6 es coherente con las consultas.

## Qué no pude comprobar

- Mercado Pago en modo de prueba: vencimiento de links, `binary_mode` y medios excluidos.
- Carreras y choques reales en la base, y la suite completa.
- Tiempos de Render y pantallas funcionando.

## Evaluación por etapa

| Etapa | ¿Puede empezar? | Condiciones |
|---|---|---|
| 1 | Sí, con el «sí» del dueño | Migración antes que el código, extracción sin cambio de comportamiento, suite idéntica |
| 2 | Con condiciones | Hallazgos 1, 11, 14, 15, 16, 19 y 21; revisión al cancelar con la fila fresca; motivo dentro de la transacción |
| 3 | Con condiciones | Hallazgo 1 en mostrador; mensaje de `chargeOrder`; promociones que dejan total $0 |
| 4 | Después de publicar 2 y 3 | Tarjeta y transferencia antes (hallazgo 20); la puesta en marcha debe guiar a crear y abrir caja |
| 5 | **No** | Resolver 2 a 10, 12, 13, 17 y 18; probar en el modo de prueba de Mercado Pago; volver a auditar |

## Pruebas que faltan

**Etapas 2 a 4**
1. Cancelar y quitar un producto de un pedido prepago con otro comensal debiendo.
2. «Pedir la cuenta» en una mesa PAID.
3. Envío de «toda la mesa» con un borrador del mozo.
4. Que un comensal no vea el estado de pago ajeno, y acceso desde otra sucursal.
5. Todo lo nuevo con `DB_CONNECTION_LIMIT=1`.

**Etapa 5**

6. Pago tardío cuando el total cambió después de «Mandar sin cobrar».
7. «Mandar con lo que ya pagó» con la plata ya devuelta en Mercado Pago.
8. Aprobado en Mercado Pago más falla de base antes del efectivo, e `in_process` antes del efectivo.
9. Aprobado tardío procesado por el código anterior.
10. Rechazo, plazo y barrido combinados.
11. Cambiar «controlar stock» con un apartado vivo, y la tarea de reservas contra T5.
12. `splitEqual` y `useCase` con un link prepago ajeno.
13. Cambio de producto del mismo precio en el mismo segundo.
14. T4 sin stock: conserva el pago y no deja reservas.

## Las 11 decisiones

| # | Postura |
|---|---|
| 1 | De acuerdo, si antes están las etapas 2 y 3 y tarjeta/transferencia |
| 2 | De acuerdo; falta definir el envío por un comensal (hallazgo 14) |
| 3 | De acuerdo, y obligatoria antes de la etapa 4 |
| 4 | De acuerdo |
| 5 | De acuerdo con la idea; los plazos no cierran (hallazgo 6) |
| 6 | De acuerdo; hoy se incumple al cancelar (hallazgo 1) |
| 7 | De acuerdo |
| 8 | De acuerdo |
| 9 | De acuerdo, impidiéndolo en el servidor |
| 10 | De acuerdo, y obligatoria antes de la etapa 5 |
| 11 | De acuerdo con ir por etapas: la 1 ahora, la 2 al incorporar las condiciones, la 5 todavía no |

## Dictamen

**APROBADO CON CONDICIONES para las etapas 1 a 4:**
1. Cancelar o achicar un pedido prepago nunca usa esa plata para la deuda de otro (hallazgo 1), con autorización expresa del dueño.
2. Resolver 11, 14, 15, 16, 19 y 21 dentro de la etapa 2.
3. Tarjeta y transferencia disponibles antes de activar pagar antes en empresas nuevas (hallazgo 20).
4. Con la opción apagada, la suite completa pasa igual y sin tocar pruebas existentes.
5. Auditar el código de cada etapa antes de publicarla.

**RECHAZADO para la etapa 5** hasta rediseñarla y volver a auditarla.

Este dictamen es técnico: **no autoriza programar, migrar ni publicar**. Eso lo decide solo el dueño. Las devoluciones por Mercado Pago siguen congeladas. No modifiqué ningún archivo.