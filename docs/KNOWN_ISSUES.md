# Problemas conocidos

Qué falta para salir a la venta (primer cliente y varios clientes): `LANZAMIENTO.md` (2026-12-09).
Resumen priorizado de todo lo abierto (riesgos R1–R16 y orden recomendado): `SYSTEM_MAP.md` §15 (2026-12-08).

Numeración = orden del plan de corrección. "Reproducido" = probado por HTTP el 2026-10-30; "Código" = visto al leer, no reproducido.

## Lista única de mejoras a hacer (2026-12-09)
Todo lo pendiente en un solo lugar, con la solución propuesta (tomada de cómo lo resuelven otros sistemas: Toast, Square, Lightspeed, Fudo, Bistrosoft) y si va configurable. Detalle y evidencia: `SYSTEM_MAP.md` §15 y las secciones de abajo. Se hace un punto por vez, con autorización.

**1. Infraestructura (decisión y costo del dueño, no código)**
- 1.1 Base de 10 MB (~900 pedidos) → plan pago de la base. (R1)
- 1.2 Render free se duerme → plan pago (USD 7–25/mes, como el abono de cualquier sistema). (R2)
- 1.3 Pase del comensal: Render tiene 2 h, el código 6 h → revisar en Render; el corte real lo da la inactividad (`tables.guest_idle_minutes`), así que el límite puede ser largo. (R6)

**2. Dinero que traba mesas**
- 2.1 ~~Pago de MP a medias nunca vence (T2)~~ **Hecho 2026-12-09** (job `expireMpPayments`, setting `payments.mp_pending_expire_minutes`; red de seguridad EXPIRED→APPROVED). Falta: poner vencimiento también al link en MP (`expiration_date_to` en la preferencia), **probarlo antes en el sandbox de MP**. Detalle original: vence solo pasado un tiempo: se consulta a MP y, si no se pagó, se anula. **Configurable por sucursal** (minutos, default 30). MP permite poner vencimiento al link. (R3)
- 2.2 ~~Mesa cobrada de más no cierra (T1)~~ **Hecho 2026-12-09** (se cierra; Conciliación "Mesas cobradas de más") → se cierra igual; lo de más queda como devolución pendiente en Caja. Regla fija. (R4)
- 2.3 ~~Se puede cancelar lo ya entregado (A1)~~ **Hecho 2026-12-09 para cancelar el pedido entero** (409 `ORDER_PARTLY_SERVED`). **Falta:** quitar o cambiar ítems de un ticket ya en preparación o servido (hoy se puede; definir con el dueño si lo servido se "anula" con permiso del encargado y motivo) → no se cancela; el encargado lo **anula** con motivo y queda en un reporte de anulaciones. Regla fija. (R5)
- 2.4 Dos pagos de MP de toda la mesa a la vez (A2), reserva no liberada (A3), reservas liberadas de pedidos entregados. (R15)

**3. Permisos y configuración**
- 3.1 ~~`/api/stream` sin permiso~~ **Hecho 2026-12-09**: cada tema según permiso; con sucursal asignada, sólo la suya. (R7)
- 3.2 ~~Recalcular Analítica con permiso de lectura~~ **Hecho 2026-12-09**: pide además `settings:manage`. (R8)
- 3.3 ~~`settingsRepo.get` al revés~~ **Hecho 2026-12-09**: gana la sucursal (4 claves, más la reserva de stock por sucursal). (R9)
- 3.4 "Pagar mi parte" sin mirar la configuración. (R14)
- 3.5 Seguridad del comensal: quitar a otros, "soy yo", volver tras ser quitado. (R10) · locks faltantes. (R11)

**4. Flujo del salón**
- 4.1 ~~"Pide la cuenta" falso (T4)~~ **Hecho 2026-12-09** (sólo se marca de paso al entrar un pago). **Falta:** el botón real → lo marca sólo el cliente con un botón, o el mozo. (R12)
- 4.2 ~~Aviso de "listo" al mozo (M1)~~ **Hecho 2026-12-09** (cartel "🍽️ Mesa N: listo para llevar" con sonido; sólo al mozo asignado si hay) → cocina toca "Listo" y al mozo le suena/vibra. (R16)
- 4.3 Mesas por urgencia (M2), cobrar dentro de la mesa (M3), una sola forma de agregar (M4), "Cobrar" al cerrar con saldo (M5), aclaraciones y extras al cargar.
- 4.4 Pedido duplicado por toques rápidos del comensal. (R13)

**5. Pantallas de administración**
- 5.1 ~~**Códigos que no se aceptan sin aviso**~~ **Hecho 2026-12-09** (más editar nombre/precio y eliminar producto, A1) → no pedir código: se arma solo del nombre ("Cafetería" → `cafeteria`); si se muestra, que se corrija solo y el error salga al lado del campo.
- 5.2 Errores lejos del botón (G6) y ventanas del navegador `prompt/confirm/alert` (G5).
- 5.3 G4 (dos pantallas "Mesas"), A1 cambiar precio y nombre desde la pantalla, A2 "agotado por hoy", A3 primeros pasos en Inicio, A5 condiciones de promo en formato técnico.

- 5.4 ~~**Código escrito a mano**~~ **Hecho 2026-12-09** (pedido 2026-12-09): el código se arma solo, pero una empresa que ya tiene sus códigos (de su sistema anterior, de su lista de precios) tiene que poder escribirlo al crear y cambiarlo al editar. El servidor ya acepta `code` al crear (en minúsculas); falta en pantalla un campo plegado "Código (opcional)" en menú, categoría, producto e ingrediente, y **editar el código** del producto (hoy `updateProduct` lo omite a propósito). **Antes de hacerlo, revisar:** los pedidos guardan `product_id` y el nombre (no se rompen), pero el comensal agrega por **código** (`orders.service addItem` busca por `productCode`): quien tenga el menú abierto con el código viejo recibe "no está disponible" hasta recargar. Hay que avisarle al celular (evento de menú) o aceptar el código viejo por un rato. Además, el código es único en la empresa (incluye borrados) y hay que buscar si lo usan promociones, fiscal o la analítica.
- 5.5 ~~**Menú: al agregar una categoría queda elegida otra**~~ **Hecho 2026-12-09** (reporte 2026-12-09: "los productos no tienen categoría, agrego categoría y están ahí porque sí"). Causa vista en el código, sin reproducir en producción: después de crear la categoría, `catalog-page.ts addCat` recarga el menú y **elige la primera categoría** (`pickMenu` → `r.data[0]`), no la nueva. Abajo siguen los productos de la primera, y la categoría elegida sólo se distingue en negrita, así que parece que la nueva ya tiene productos. El servidor filtra bien (`listProducts` por `category_id`). Arreglo propuesto: elegir la categoría recién creada, mostrar la elegida como botón marcado (no sólo negrita) y "Todavía no hay productos en «Bebidas»". **Confirmar con el dueño** que es esto (captura) antes de cambiar.
- 5.7 ~~**Producto y categoría al crear y editar**~~ **Hecho 2026-12-10** (sin publicar): selector de categoría al editar; el servidor exige destino activo y del mismo menú y audita `change_category`. **Queda:** (a) un borrador sin enviar toma la estación nueva al enviarse; (b) la auditoría no corta la operación si falla (`writeAudit` best-effort; `products.updated_by` sí queda); (c) ~~Analítica por categoría muestra las ventas viejas~~ **resuelto con las migraciones 0016/0017 (publicadas 2026-12-10)**; las ventas anteriores a la migración quedan con la categoría que su producto tenía ese día. Decisión: Analítica usa la categoría al **agregar** el ítem; cocina y promos, la del momento de **enviar** (un borrador que cruza un cambio de categoría puede diferir; promos es motor de dinero, no se toca): Analítica por categoría mostraba las ventas viejas en la categoría actual (`order_items` no guarda la categoría; guardarla requiere una migración, a decidir por el dueño). Tampoco se limita por sucursal quién edita el catálogo (`catalog:manage` es por empresa; ver 8b REST). Antes: (pedido del dueño 2026-12-09: "al editar y crear un producto no están asociados a una categoría"). Lo que se sabe del código: en la base todo producto tiene categoría obligatoria (`products.category_id NOT NULL`; el servidor la exige al crear) y el panel "Nuevo producto" trae un selector de categoría con la elegida por defecto. Pero **al editar no hay forma de ver ni cambiar la categoría** (sólo nombre, código y precio): un producto cargado en la categoría equivocada no se puede mover. Actualización 2026-12-09: el dueño confirma que las categorías ahora cargan; sigue faltando ver y cambiar la categoría al editar. Revisar a fondo con el dueño qué ve (captura) y hacerlo como otros sistemas: la categoría visible y editable en crear y en editar, y mover un producto de categoría sin perder su historial (pedidos y analítica usan `product_id`).
- 5.8 **Revisión del agente `ux-ui` (2026-12-10)**, las 5 mejoras en orden: (1) ~~montos con "$ 4.500" en todas las pantallas~~ **hecho 2026-12-10**; (2) ~~Cocina sin trabas~~ **hecho 2026-12-10** (botón bloqueado + `from`, "Ya lo llevo" entrega, estación recordada); (3) Comensal con un solo camino para mandar (C3: hoy 5 textos distintos), error junto a la barra, "Probar de nuevo" (C5), botón real de "Pedir la cuenta"; (4) Salón: "Mesas"→"Salón" (G4), "Falta $ X" grande, una sola confirmación al cobrar en efectivo (`payments-page.ts` panel + `confirm()`), "Cerrar mesa" con saldo ofrece "Cobrar" (M5); (5) cambiar `prompt/confirm/alert` (18) por paneles propios (G5). Otros: "Caja"/"Cajas físicas" y "Personal"/"Usuarios y roles" con nombres distintos; Analítica con 9 indicadores del mismo tamaño; jerga en Menú ("sucursal 3 · global") y letra 0,8–0,88rem; Inicio muestra "N permisos"; error de Cocina que queda pegado; botón de vista del comensal de 34 px; ajuste negativo en Cajas pide "-" con teclado numérico (iPhone sin signo); link "Ver el menú completo" en la mesa lleva a un menú donde no se puede pedir.
- 5.9 ~~**Deadlock cancelar vs. avanzar en cocina**~~ **arreglado 2026-12-10 (reintento único ante 1213; sin publicar)**. Quedan, baja: un tercer choque simultáneo sigue pudiendo dar 500; y ya existía que la transacción de cancelar no revalida permisos con el pedido bloqueado (si cocina lo pasa a Preparando entre la validación y el bloqueo, se cancela igual). Detalle original: (falla vieja, encontrada 2026-12-10): `cancelOrder` bloquea pedido → borra tickets; `advanceTicket` bloquea ticket → pedido. Si coinciden en el mismo pedido, MySQL corta una con "Deadlock found" y esa pantalla recibe 500 (no queda nada a medias; se reintenta tocando de nuevo). Reproducido en `kitchen-deliver.test.js` (test `todo`), también con el código anterior. Propuesta: reintentar una vez ante error 1213 en ambos, o bloquear el ticket antes en cancelar. Tocaba cancelar (motor de dinero): autorizado por el dueño 2026-12-10. Relacionado: cambiar cantidad (`updateItem`) bloquea ítems de ticket → pedido. Además: "Ya lo llevo" y /advance no se limitan por sucursal (igual que el resto del sistema).
- 5.10 ~~**Buscador del Menú (edición) no funciona**~~ **arreglado y publicado 2026-12-10**: el texto no era una señal y la lista nunca se recalculaba; ahora busca en todo el menú mientras se escribe. (reportado por el dueño 2026-12-10): "el buscador en edición de menú no funciona ni auto completado ni nada". Pendiente de reproducir y corregir (pantalla `admin/catalog-page.ts`, campo "Buscar por nombre o código…").
- 5.11 **Descripción del producto** (pedido del dueño 2026-12-10): hecho y publicado. Editable en Menú → editar; vacía → NULL; la foto usa la descripción (o el nombre) como texto alternativo. Productos viejos con descripción `''` (texto vacío) se comportan igual que sin descripción; no se tocaron datos. Desde 2026-12-10 también en la tarjeta del panel de la mesa (2 renglones), publicado.
- 5.12 (baja, anotado por el auditor 2026-12-10) — buscador arreglado y publicado; lo de las variantes no ocurre (los chips de la tarjeta no se muestran nunca, ver CHANGELOG): en la cuadrícula del comensal, si un producto tiene muchas variantes desplegadas (o letra grande "Aa"), los botones de variantes pueden tapar precio y descripción (ya pasaba con el precio). El buscador del comensal busca sólo por nombre, no por descripción.
- 5.13 ~~**Carrera agregar/sacar vs. enviar a cocina**~~ **arreglada y publicada 2026-12-10**: estado revalidado con mesa y pedido bloqueados, envío con lectura al día, cancelar mesa→pedido, reintento ante deadlock. Pruebas en `mesa-carrera-envio.test.js`. Queda (MEDIA, HECHO por lectura, no reproducido): el personal que cambia cantidad/quita un producto (mesa→pedido→ítems de cocina) puede chocar con cocina avanzando el mismo ticket (ticket→ítems→pedido); los dos lados reintentan una vez, un doble choque daría 500.
- 5.16 (MEDIA, ya existía, HIPÓTESIS no reproducida) — el personal con `orders:amend_paid` mira sólo el estado del pedido, que sigue al ticket MENOS avanzado: en un pedido con dos estaciones podría cambiar/sacar un producto de un ticket que ya está en preparación. Cancelar ya usa `furthestTicketRank`; evaluar lo mismo para modificar, como falla aparte.
- 5.17 (BAJA) — `kitchen.repository.js setTicketItemQty` actualiza sin `tenant_id` en el WHERE; hoy no se explota (el ítem se valida antes por empresa). Agregarlo como cambio aparte.
- 5.18 «Pedir la cuenta» (hecho y publicado 2026-12-10) — límites conocidos: el aviso vive en memoria (se pierde en un deploy; el comensal puede volver a pedirla); atender la cuenta filtra por empresa y no por sucursal (como el resto: los usuarios son por empresa); un usuario con `tables:view` pero sin `orders:view` no recibe el aviso en vivo (sólo ve la marca en Mesas al recargar) — decisión D7 del análisis, pendiente; la pantalla de acceso vencido todavía no muestra el botón (decisión D1, pendiente). El botón «Ya no, gracias» existe en el servidor pero no en la pantalla. Además (auditor): "Después" vuelve a mostrar el aviso a los 90 s sin reconsultar (si se perdió el aviso de resuelto en vivo, reaparece uno viejo; inofensivo); el shell no se desuscribe al pasar de /admin a /staff (sonido doble, ya pasaba con el llamado); con varias instancias del servidor los avisos en memoria no se comparten.
- 5.19 Aviso «Se sumó X» / «No lo conozco» (hecho y publicado 2026-12-11) — límites: el aviso al personal vive en memoria (un deploy lo borra; si el personal no tenía la pantalla abierta, se pierde aunque el comensal vea «Listo, le avisamos»); tope de 3 avisos por mesa y por persona que avisa en 2 h; un aviso nuevo en el celular reemplaza al anterior; «No lo conozco» con el acceso vencido por inactividad pide volver a escanear; `tables.join_notice` todavía no está en la pantalla de Configuración (paso 5) y sólo oculta el cartel (el botón de avisar sigue funcionando por la API).
- 5.20 Envío individual (hecho y publicado 2026-12-11) — con 'own', el borrador de alguien que se fue de la mesa ya no lo manda otro comensal: lo ve y lo manda el mozo («Cerrar pedidos pendientes»). En modo grupal, «Mandar todo» manda también lo que los demás están armando (como antes; el texto ahora lo dice). La lista «cómo va la mesa» se ve en Mis pedidos cuando hay algo pedido o alguien eligiendo.
- 5.22 «Para entregar» (publicado 2026-12-11) — límites: la escalada a los 3 min usa la sucursal por defecto del usuario (sin sucursal por defecto no escala; la lista sí se ve); `GET /api/tables/staff` lista a todo el personal activo de la empresa (no sólo mozos); `kitchen.counter_deliver_staff` se lee con la sucursal del usuario; faltan: franja en Cocina, marca «🍽️ N listos» en Salón, interruptores en Configuración y avisos guardados en la base (paso 2).
- 5.23 Quién entregó (2026-12-11) — se guarda en `audit_log` (una fila por entrega, sin purga; con la base de 10 MB conviene una retención o una columna `delivered_by` en la migración futura de avisos). `/delivered` recorre los tickets de la sucursal (sin índice por `delivered_at`).
- 5.24 «📋 Pedidos de hoy» (2026-12-17) — `orders` no tiene índice por `created_at` (la consulta recorre la sucursal; migración futura con autorización); corta en 500 pedidos sin avisar; el corte de medianoche usa el desfase de "ahora" (zonas con cambio de horario, no Argentina).
- 5.25 Mesa colgada con cliente nuevo (2026-12-17) — el aviso «alguien quiere entrar» vive en memoria (se pierde en un deploy; vence a las 2 h): sin él, la entrada vuelve a depender sólo de que la cuenta siga colgada. Si alguien del grupo VIEJO toca «Llamar al mozo», su llamado reemplaza el aviso y el cliente nuevo deja de estar frenado (si la cuenta ya no está colgada, entra a la vieja). El celular deja de reintentar solo a los 15 min. Cada reintento (cada 10 s) abre una transacción breve con bloqueo de la mesa, sin escribir. La pantalla de administración «Mesas y QR» conserva el botón viejo «Sigue ocupada» sin la elección guiada.
- 5.26 Huecos de prueba del recorrido del pedido (agente qa, 2026-12-17; 564/564 en verde) — sin prueba: propinas (`tipAmount`); `reactivate` por HTTP (permiso, otra empresa, cerrada); producto no disponible en la sucursal o inactivo al agregar; nota y variante/modificadores en un pedido real hasta el ticket; canal para llevar (`TAKEAWAY`); crear el cobro de Mercado Pago con token (sólo se prueba sin configurar); `CANCEL_REQUESTED` (ningún flujo llega); el grupo viejo que vuelve a escanear una mesa colgada (hoy también queda frenado); frontend sin pruebas automáticas. No existe «deshacer» en Cocina.
- 5.27 «📋 Pedidos» rediseñada (2026-12-17) — el monto de cada tarjeta es la suma de sus pedidos en esa pestaña, no el saldo (el saldo real está en el detalle; con pago parcial difieren); una mesa pagada de más muestra «✅ Todo pagado» sin avisar el saldo a favor (reembolsos congelados); «✏️ Corregir» aparece aunque no quede nada corregible; las pestañas no tienen `tabpanel` ni navegación con flechas; sin pruebas de frontend.
- 5.21 Horas en pantalla (2026-12-11) — se muestran en la zona de la sucursal del USUARIO (o la primera de la empresa), no la de la sucursal que está mirando: un dueño con sucursales en distintas zonas ve todo en la suya. La zona de la sucursal no se valida al guardarla (si es inválida, la pantalla usa la del equipo). Analítica: los botones «Hoy/Ayer» usan la fecha del equipo.
- 5.14 **QR fotografiado (ALTA, confirmado 2026-12-10)** — con el código fijo de la mesa se entra a la mesa ocupada desde cualquier lado y sin aprobación (tables.service.js:371-386); el intruso puede llamar al mozo, mandar lo que otros arman ("Ya pedimos todo") y sacar a otros. Turnstile es opcional (config.js:60). Mitigación actual: rotar el QR. Opciones para el dueño: que el mozo apruebe entradas a una mesa ocupada, rotar el QR al cerrar la mesa, limitar "Ya pedimos todo" a lo propio. Prueba: `mesa-acceso-qr-suplantacion.test.js`.
- 5.15 ~~**Suplantación de comensal por nombre**~~ **arreglada y publicada 2026-12-11**: «soy yo» sólo con la llave del mismo celular; desde otro se entra como «Ana 2». Queda: quien borra los datos del navegador, usa otro navegador (p. ej. el de WhatsApp) o cambia de celular no recupera a su persona (entra como nueva; sus pedidos siguen en la anterior y el mozo los cobra igual); quienes entraron antes de publicar esto no tienen llave. Del QR fotografiado (5.14) sigue: entrar como persona nueva, sumar pedidos, sacar sólo a quien todavía no pidió (desde 2026-12-11), llamar al mozo y pedir la cuenta. Homoglifos ("А" cirílica) no se detectan. El interruptor `tables.claim_same_device` todavía no está en la pantalla de Configuración (paso 5).

- 5.6 ~~**Agregar producto con foto en un paso**~~ **Hecho 2026-12-09** (pedido 2026-12-09): hoy "Agregar producto" pide sólo nombre y precio, y la foto se sube después desde editar. Propuesta: un panel (modal) "Nuevo producto" con nombre, precio, categoría, descripción, foto (con el mismo recorte) y "Controlar stock"; se crea el producto y después se sube la foto (son dos llamadas: si falla la foto, el producto queda creado y se avisa).

**6. Comensal (personas mayores)**
- 6.1 Botón "Agregar" grande; lo más pedido primero; fotos grandes y menos texto; nunca pedir escribir.
- 6.2 C3 (dos botones para mandar), C5 (reintentar al unirse).

**7. Mesas**
- 7.0 ~~Mesa paga que sigue ocupada~~ **Hecho 2026-12-09**: `tables.close_when_paid` (de fábrica queda abierta; "Liberar mesa").
- 7.1 El mozo habilita la mesa (configurable por sucursal) · plano de mesas · Juntar mesas · reconocer el celular que vuelve.

**8. Mostrador, caja y cocina**
- 8.0 ~~Stock de productos invisible en la pantalla Stock~~ **Hecho 2026-12-09** (tarjeta Productos; código de ingrediente automático).
- 8.1 X1 menú con categorías y buscador · X3 tarjeta y transferencia · pedidos de mesa visibles en Mostrador.
- 8.2 K2 recordar la estación · K3 deshacer.
- 8.3 **Revisar `/admin/cajas` a fondo** (pedido del dueño 2026-12-09): que sea funcional e intuitiva para alguien que no es técnico, y mejor que la competencia. **Revisión hecha 2026-12-09 (sin cambios todavía, esperando que el dueño elija):**
  - Hoy (`admin/cash-page.ts`): abrir pide el monto con un `prompt()` del navegador; para ver una caja abierta hay que tocar un link chico "abierta desde…"; montos sin $ ni separador de miles; "Sesión de caja #12"; crear caja pide código a mano; al cerrar se ve el saldo esperado antes de contar; sin confirmación; **una caja cerrada no se puede volver a ver** (no hay historial ni endpoint de cajas cerradas); no dice quién abrió, quién cerró ni quién hizo cada retiro; sólo efectivo (no muestra lo cobrado con MP u otros medios en ese turno); diferencia sin explicar (sobra/falta); "Ajuste" ambiguo y motivo opcional; letra y botones chicos.
  - Cómo lo hacen otros (Fudo, Maxirest, Square, Toast, Loyverse): abrir turno con un panel y teclado numérico grande; ingresos y retiros con motivo **obligatorio** y quién lo hizo; cierre con **conteo por billetes** (opcional) y, en varios, **cierre a ciegas** (el cajero cuenta sin ver lo esperado); **informe de cierre** con ventas por medio de pago (efectivo, MP, tarjeta, transferencia), propinas, devoluciones, retiros, esperado vs contado, sobrante/faltante en color; **historial de turnos** por fecha y cajero, para imprimir o mandar por WhatsApp; alerta de caja abierta de hace muchas horas.
  - **Paso 1 hecho y publicado 2026-12-09** (ver CHANGELOG). Pasos 2 y 3 pendientes.
  - Propuesta en 3 pasos: (1) **pantalla clara**: tarjetas grandes por caja (Abierta/Cerrada, desde cuándo, quién, saldo), paneles en vez de `prompt`, montos con $, código automático, motivo obligatorio, confirmación al cerrar con "Sobran $X" / "Faltan $X" en color; (2) **cierre completo**: informe del turno por medio de pago y quién hizo cada movimiento, cierre a ciegas configurable, contador de billetes opcional, compartir/imprimir; (3) **historial** de cajas cerradas con filtro por fecha (endpoint nuevo de sólo lectura, sin migración).

**8b. Reportes (hecho 2026-12-09, sin publicar)** — límites conocidos, anotados por los revisores:
- Propinas por mozo: **en espera por decisión del dueño (2026-12-10)** hasta definir cómo se cobran: hoy ninguna pantalla carga `payments.tip_amount`, la propina no entra a MP ni a la caja y `orders.tip_total` siempre vale 0; la columna saldría en $ 0. Plan del arquitecto: consulta aparte desde `payments` (sin unir con pedidos de la sesión, para no contar dos veces).
- Mozo y mesa salen del estado actual de la sesión: si cambió de mesa o de mozo, todo va al último. La categoría es la actual del producto (si se mueve de categoría, la historia se reclasifica; ver 5.7).
- Zonas con horario de verano: un solo desfase por consulta; un período que cruza el cambio queda corrido una hora (Argentina no tiene).
- La zona horaria de la sucursal no se valida al cargarla; si es inválida, Analítica usa la de Argentina y deja un aviso en el log.
- Totales y filas del reporte son dos consultas: si entra un cobro justo en el medio pueden diferir por ese pedido.
- La API REST no limita a un usuario a su sucursal asignada (`default_branch_id` sólo se respeta en el canal en vivo): preexistente, para todas las rutas. Decisión aparte.
- `assignWaiter` acepta un usuario de otra empresa (preexistente; el reporte ya no muestra su nombre, Salón sí).
- No hay índice `orders(tenant_id, branch_id, created_at)`: con el volumen actual no importa; si crece, migración.
- El frontend no tiene corredor de pruebas: CSV y atajos de fecha se verificaron en el navegador de prueba. Para probarlos con `node --test` habría que pasarlos a un archivo sin Angular.
- Que `window.Capacitor` exista dentro de la app de Android no se probó en el teléfono.

**9. Quién hizo qué**
- 9.1 Resumen por persona en Analítica (ventas, propinas, cobros) · quién cambió cada pedido.

**10. Más adelante**
- 10.1 Push al celular (FCM) · clientes, cupones y premios (pendiente 5) · manual de uso (pendiente 4) · propinas en pantalla y en MP · AFIP · buzzers.
- 10.2 Tests automáticos de pantallas (los flujos del comensal primero). Deuda: ruteo a cocina duplicado, outbox sin lectores, configuraciones que nadie lee.

## Menú: código de categoría con mayúsculas no se acepta y no avisa (2026-12-09) — corregido el mismo día
- Ver CHANGELOG 2026-12-09. Sigue igual: el código de un producto no se puede cambiar (no hace falta: se arma solo y no se muestra en el celular); variantes, extras y etiquetas siguen pidiendo código (en minúsculas automáticas).
- Reporte del dueño: al agregar una categoría con mayúscula en el código no se creó y no vio ningún aviso.
- Causa: el servidor exige `^[a-z0-9][a-z0-9_-]*$` (`catalog.schema.js:8`, "Sólo minúsculas, números, guión y guión bajo") y responde 422 "Revisá los datos del formulario." con el detalle en `details`. La pantalla (`admin/catalog-page.ts` `fail`) muestra sólo ese texto general, **arriba de todo** (lejos del formulario), sin decir qué campo ni por qué; el campo dice sólo "código", sin ejemplo.
- Igual en menú y producto (mismo esquema de código).
- Propuesta: el código se arma solo desde el nombre (sin tildes, minúsculas, guiones) y no se pide escribirlo; si alguien lo escribe, se pasa a minúsculas solo; los errores salen al lado del formulario y dicen qué corregir.

## Plan de corrección
| # | Problema | Evidencia | Estado |
|---|---|---|---|
| 1 | Pedidos con mesa cerrada o participante quitado | Reproducido | Corregido `74e1513` |
| 2 | `createOrder` no valida sucursal/mesa/cliente del tenant; `recomputeSessionTotal` suma pedidos sin filtrar tenant | Reproducido | Corregido `7be7f81` |
| 3 | Webhook MP: idempotencia por `topic:data.id` pierde `in_process→approved`; responde 200 si falla | Reproducido | Corregido (falla 3) |
| 3b | Webhook sin lock del pago vs. "Verificar pago" con lock → posible doble crédito | Reproducido | Corregido (falla 3) |
| 3c | Llamadas a MP dentro de transacciones: re-consultas corregidas (falla 3); **refund pendiente → falla 5** (registrar devolución PENDING antes de llamar a MP, `X-Idempotency-Key`, probar en sandbox) | Código | Parcial |
| 4 | La UI nunca manda `cashSessionId`: ventas fuera de la caja física; el backend aceptaba una caja de otra sucursal | Reproducido | Corregido (falla 4) |
| 5 | Cancelar un pedido pagado no devuelve ni avisa; las devoluciones no revierten puntos | Reproducido / Código | Aviso + motivo + auditoría + conciliación (publicado). **Devolución y reversa de puntos: congeladas** |
| 5b | `updateItem` en pedido confirmado no ajusta stock ni avisa a cocina; enmiendas `amend_paid` sin auditoría | Reproducido | Corregido (falla 5). Stock de ingredientes/recetas sigue sin ajustarse por ítem (limitación previa) |
| 6 | Sin stock responde HTTP 200 con error; el frontend lo toma como éxito | Reproducido | Corregido: 409 con el mismo mensaje y code; "Enviar todos" avisa los no enviados |
| 7 | Analítica: SPLIT no cuenta como venta, cancelados pagados sí | Reproducido | Corregido (falla 7). Pagos SPLIT viejos y `daily_sales_rollup` ya calculado no se corrigen solos: recalcular el rollup |
| 7b | `/payments/reconciliation` tapada por `/:id` (500) y la UI oculta el error | Reproducido | Corregido: ruta (falla 5) y la tarjeta muestra el error (falla 7) |
| 8 | Validaciones y seguridad (abajo) | Código | Abierto |

## Fotos del menú (2026-12-04)
- La subida real a Cloudinary / Firebase Storage no se probó contra el servicio (tests con proveedor falso; la firma de Cloudinary coincide con su ejemplo oficial). Probar una foto real después de configurar `IMAGE_STORAGE` en Render.
- Contrato previo, sin cambios: quien tiene `catalog:manage` puede poner cualquier URL en `imageUrl` por `PATCH /products/:id`. El borrado de la foto vieja ignora URLs ajenas.
- La pantalla de pedido del mozo (`staff/order-entry.ts`) no muestra fotos (a propósito: lista compacta).

## Comensal: pedido vacío — corregido 2026-12-04 (`fix/pedido-vacio`)
- Agregar y quitar un producto dejaba un borrador vacío visible y "Ya pedimos todo" activo. Nunca se envió nada (submit rechaza vacíos con 422; close-all los saltea).

## Pendientes de producto anotados por el dueño (2026-12-04, sin hacer)
1. ~~**Avisos de pedidos nuevos.**~~ **Hecho 2026-12-04** (`feat/avisos-pedidos`, `core/order-alerts.ts`): toda la empresa si no hay sucursal, sonido, vibración, título y notificación del navegador. Falta: push al celular (FCM) con la app cerrada. Detalle original: Hoy sólo existe un modal "hay pedidos nuevos" en el shell (`core/shell/shell.ts startOrderWatch`): sondea cada 20 s los pedidos QUEUED de **`defaultBranchId`** y requiere `orders:view`. Quien no tiene sucursal por defecto (superadmin, dueño "todas las sucursales") **nunca** lo ve. Sin sonido, sin notificación del navegador/celular, sólo si la app está abierta. Cocina ve los tickets (refresco cada 8 s) y Mesas la lista, pero sin marca de "nuevo". El dueño pidió por superadmin con empresa elegida un café y no se enteró hasta entrar a Mesas.
   Propuesta: (a) el aviso usa la sucursal elegida o todas las del usuario; (b) sonido + vibración + título de pestaña "(1) Nuevo pedido"; (c) Notificación del navegador (Notification API) con permiso; (d) más adelante push al celular (FCM, Firebase ya está) para la app Android.
2. ~~**Menú/acceso al personal.**~~ **Hecho 2026-12-04**: sección "Trabajo" en el menú admin y "Administración" en el del personal. Detalle original: Desde el panel admin no hay un acceso claro a las pantallas de trabajo (Cocina, Mostrador, Mesas del mozo en `/staff/*`); el superadmin/dueño no "ve" el salón sin ir a Mesas. Propuesta: en el menú lateral, una sección "Trabajo" con Cocina, Mostrador y Salón, según permisos.
3. ~~**El mozo no puede cargar un pedido para una mesa.**~~ **Hecho 2026-12-04** (`feat/mozo-pedido-mesa`): "+ Abrir mesa" y "+ Nuevo pedido para esta mesa" en Salón (`staff/table-order-composer.ts`). Sin aclaraciones por ítem ni extras (modificadores) todavía. Detalle original: El backend lo permite (`POST /api/tables/sessions` abre la mesa desde el salón con `tables:open_session`; `POST /api/orders` con `sessionId` y `channel: 'TABLE'`), pero la UI sólo tiene Mostrador (`staff/order-entry.ts`, `channel: 'COUNTER'`) y "+ agregar ítem" a pedidos YA existentes. Falta: en Mesas, "Abrir mesa" (elegir mesa libre) y "Nuevo pedido" para una mesa abierta, para clientes que no quieren usar el celular.
4. **Manual de uso** (pedido 2026-12-05). Un manual completo para leer o imprimir, además de los tutoriales de cada pantalla: qué hace cada rol en su día (comensal, mozo, cocina, mostrador/caja, encargado/dueño, superadmin), primeros pasos para abrir un local, y qué hacer ante los problemas frecuentes. Hacerlo **al terminar la Ola 1 y la Ola 2** de la auditoría, porque cambian nombres y pantallas; tomar los textos de `frontend/src/app/core/help/tutorials.ts` para que no se contradigan. Formato y destino a decidir con el dueño. Al cambiar una pantalla después, actualizar también el manual.

## Comensal, vistos el 2026-12-06 (sin corregir)
- **Pedido duplicado por toques rápidos:** el primer producto crea el pedido del comensal (`ensureDraft` en `order-panel.ts`); mientras tanto los botones **+** y de tamaño siguen activos, y el servidor (`POST /api/session/orders`) crea un borrador nuevo cada vez, sin reusar el abierto de esa persona. Dos toques seguidos con mala señal dejan dos pedidos "Sin confirmar". No se reprodujo con test.
- El cartel "👋 Ya hay N persona(s) en esta mesa" de la pantalla de nombre nunca se ve: `othersPresent` se carga recién después de unirse. Lo cubre el aviso nuevo de adentro de la mesa.
- Cambiar de mesa: un comensal que abre el link viejo (`/t/<qr mesa vieja>`) en otra pestaña sin pase guardado entra a la mesa vieja, no a la nueva (el aviso 🔀 sólo lo ve quien ya tenía el pase). "Juntar mesas" todavía no existe.
- Quién hizo qué: se guarda (pagos `created_by`, `order_events`, caja, `audit_log`) pero sólo Caja muestra quién cobró (columna Cobró, 2026-12-07); quién cambió cada pedido no se ve en ninguna pantalla, ni hay resumen por persona. Mostrador sólo lista pedidos de mostrador (a propósito): los de mesa se ven en Mesas, Cocina y Caja.
- 🙋 Llamar al mozo: los llamados se guardan en memoria del servidor; un deploy o reinicio de Render borra los pendientes (el comensal vuelve a ver el botón y puede llamar de nuevo). Si algún día hay más de una instancia del backend, hay que pasarlo a la base.
- "Pagar mi parte" aparece y funciona aunque `orders.allow_individual_payment` esté apagado (el servidor no lo mira al pagar). El aviso nuevo sí respeta la configuración.
6. **Pedir fácil para personas mayores** (pedido 2026-12-07, tras probarlo con una persona de 84 años). Hecho: entrar sin escribir el nombre; mandar el pedido en un paso con aviso "ya está en la cocina"; 🙋 Llamar al mozo; letra extra grande "Aa". Siguen: botón Agregar grande, lo más pedido primero, fotos grandes y menos texto por producto, y nunca pedir escribir.
5. **Registro y seguimiento de clientes, cupones y premios** (pedido 2026-12-06). Que el local conozca a sus clientes y los haga volver:
   - registro del cliente (nombre, teléfono o mail; desde la mesa, el mostrador o el login) y su historial de visitas y consumos;
   - **cupones de descuento para la próxima visita** (p. ej. al pagar: "10 % en tu próxima visita", con vencimiento y uso único);
   - **premios acumulativos** (puntos o sellos: "el 10.º café gratis");
   - **todo configurable** por empresa y sucursal (si está prendido, cuánto, cuándo vence, qué productos) y **aislado por empresa** (con test de aislamiento, como el resto).
   Ya existe la base: `crm` (clientes, historial, vincular participante), `loyalty` (cuentas, puntos, niveles, reglas) y `promotions` (códigos con condiciones), con pantallas de Clientes y Promociones. Falta: que el comensal se registre o se identifique, cupones personales emitidos al pagar, canje desde el celular, y las claves `loyalty.points_per_amount` y `loyalty.points_expire_days`, que hoy se guardan pero nadie las lee (SYSTEM_MAP §settings). Hacer después de las Olas 1 y 2, con diseño aprobado por el dueño.

## Recorrido del pedido: trabas y agujeros (análisis 2026-12-04, sin corregir)
Criterio del dueño: que fluya — el personal se concentra en el cliente; ninguna pantalla debe dejar a alguien sin salida.
"Reproducido" = test descartable contra la base local (`test-local.sh`), borrado después.

**Trabas (el personal se queda sin salida):**
- T1 (reproducido) Cancelar un pedido ya cobrado, o quitarle un ítem, deja `paid > total` (p. ej. 4500 contra 0, estado PARTIALLY_PAID). "Cerrar mesa" responde "queda un saldo pendiente" (`closeSession` exige `paid == total`), la mesa no se cierra sola (`hasBalance` usa `!==`) y a las 3 h queda colgada y rechaza QR nuevos. Sólo sale con cierre forzado.
- T2 (código) Un pago de MercadoPago PENDING nunca vence; `payments_in_flight` impide para siempre el cierre automático de esa mesa, aunque la paguen en efectivo.
- T3 (código) El cierre forzado no cancela ni saca de cocina los pedidos de la mesa: siguen en el tablero hasta entregarlos.
- T4 (código) Cancelar o modificar cualquier pedido pone la mesa en "Pide la cuenta" (`syncSessionStatus` empuja OPEN/SERVING → BILL_REQUESTED) aunque nadie la pidió. El comensal no tiene botón de pedir la cuenta.
- Ya anotados que traban: ~~sin pantalla de cobro de mostrador~~ (hecha 2026-12-05); token del comensal de 2 h en Render. (Resueltos el 2026-12-04: el mozo carga pedido de mesa; todos ven los cambios en vivo.)

Auditoría de uso completa (2026-12-05), con hallazgos por actor y plan por olas: `AUDITORIA_UX_2026-12-05.md`. Hechos: G1/K1/A4 (cada rol entra a su pantalla; Inicio filtra por permiso) y G2 (sucursal por defecto, selector oculto con una sola) y G3/X5 (códigos y fechas en castellano, `core/labels.ts`). Adelantado por pedido del dueño: C1 y C2 (menú primero y barra fija del pedido en el comensal) y ayuda como botón "? Ayuda" en todas las pantallas, con letra más grande en celulares. Falta C3 (dos botones para mandar a cocina). Menor, previo: un usuario de cocina que abre `/staff` a mano cae en acceso denegado (`/staff` redirige a mesas).

**Agujeros de dinero/stock:**
- A1 (reproducido) Un pedido con dos tickets (agregado del mozo, o varias estaciones) queda en QUEUED mientras uno siga en cola (`advanceTicket` usa el ticket menos avanzado). Con el primer ticket ya ENTREGADO, el comensal canceló todo: 200, mesa en $0. Por la misma razón el mozo puede quitar/cambiar ítems de un ticket ya en preparación.
- A2 (código) Dos comensales pueden iniciar a la vez "pagar toda la mesa" por MP (no se mira si hay otro PENDING); si pagan los dos, el excedente queda como devolución pendiente (congeladas).
- A3 (código) Si en un submit la receta reserva bien y falla el stock simple, el pedido pasa a REJECTED_STOCK sin liberar la reserva de ingredientes; al reenviar reserva de nuevo.
- ~~A4 `chargeOrder` cobraba un DRAFT o un CANCELLED~~ Corregido 2026-12-05 (`feat/cobro-mostrador`). Sigue: un agregado del mozo a un pedido de mostrador ya pagado no se puede cobrar ("ya está pagado").
- ~~A5~~ Corregido 2026-12-05: queda como devolución pendiente. Detalle original: Si se genera el QR de MP de un pedido de mostrador y después se cobra en efectivo ("Cobrar de otra forma"), y el cliente igual paga el QR, el webhook aprueba sin mirar que el pedido ya estaba PAID: queda cobrado dos veces sin aviso. En mesas el excedente se registra como devolución pendiente; en mostrador no.

## Para el punto 8
- ~~Interceptor del frontend pisa el Bearer del comensal con el de Firebase~~ Corregido 2026-12-04 (`fix/bearer-comensal`).
- `render.yaml` fija `SESSION_TOKEN_TTL_HOURS=2`; el código dice que 2 h causaba participantes duplicados (default 6). Verificar el valor real en Render.
- `API_KEY` vacía en el frontend: capa 1 desactivada; si se carga en Render, el staff recibe 401.
- `/api/stream` sin permiso: cualquier usuario del tenant ve eventos de pagos y de todas las sucursales.
- `POST /analytics/rollup/recompute` escribe con permiso de lectura.
- Job de reservas vencidas libera sin mirar el estado: un pedido entregado pasados 240 min no consume stock.
- ~~`domain_events` sin purga~~ corregido (purga diaria). **El plan de 10 MB alcanza para ~900 pedidos**: subir de plan antes de vender.
- Pendiente: mesas abiertas indefinidamente (`orders.abandon_timeout_minutes` existe pero nada lo usa) y login del personal sin vencimiento. Dueño pidió tiempo y horario configurables.
- Refund de MP (congelado) llama a la red con la conexión de la transacción abierta.
- Propinas: backend sí, UI no; el checkout de MP no incluye la propina.
- Puntos de fidelización sólo en cobros de mostrador, no en mesas.
- Sin lock: `forceCloseSession`, `completeOrder`, `cash.addMovement`, `advanceTicket`.
- Comensal puede quitar a otros, agregar participantes sin límite y tomar otra identidad con "soy yo".
- Quitar a alguien no lo veta (puede re-escanear el QR); SSE ya abierta no se corta. (`session_closed` ya llega al comensal desde 2026-12-04.)
- Firma del webhook opcional (mitigado por la re-consulta a MP).
- Settings aceptadas pero que ningún código lee: `tips.*`, `loyalty.points_*`, `alcohol.min_age`, `cancellation.free_window_minutes`, `currency`.
- `render.yaml` trae `SESSION_TOKEN_TTL_HOURS=2`; el default del código es 6 (verificar el valor real en Render).
- ~~Comensal: el estado del pedido (Preparando/Listo) no se actualiza solo~~ Corregido 2026-12-04 (`feat/mozo-pedido-mesa`): escucha todos los eventos de su mesa, incluido el cierre. Resto de la revisión UX en `AGENT_HANDOFF.md`.
- Mesas (2A, rama `wip/mesas-autocierre`): resuelto que el próximo cliente entre a una cuenta vieja con saldo; una mesa abierta SIN saldo y con actividad reciente sigue aceptando a quien escanee (contrato de mesa compartida).

## Vistos durante la falla 4 (no corregidos)
- ~~No hay pantalla para cobrar pedidos de mostrador~~ Hecha 2026-12-05 (`staff/counter-charge.ts`).
- Un mozo con `staff.mozo_can_charge` no tiene `cash:view`: no ve las cajas; con una sola abierta funciona, con varias no puede elegir.

## Vistos durante la falla 8 (no corregidos)
- ~~Corregido 2026-12-09 (R9).~~ `settings.repository.get()` devolvía el valor de EMPRESA aunque la sucursal tenga uno propio (orden invertido). `getAll()` está bien. **Verificado 2026-12-08: lo siguen usando `tables.invite_minutes`, `orders.allow_individual_payment` y `staff.mozo_can_charge`** (un valor de sucursal no pisa al de empresa), y `orders.reservation_ttl_minutes` se lee sin sucursal. Riesgo R9 de `SYSTEM_MAP.md` §15.
- 2026-11-10: con Docker apagado y el archivo de entorno de prueba borrado, una corrida de test arrancó con el `.env` real (MySQL local de 3307) y se cortó; pudo dejar filas del tenant de prueba 998915 en esa base local. Por eso existe `scripts/test-local.sh`.

## No cambiar sin decisión explícita
- Sin caja abierta no se cobra en efectivo (decidido 2026-11-05).
- Staff puede cancelar pedidos en mesa cerrada.
- El comensal puede consultar lo consumido con la mesa cerrada (GET).
- Lógica duplicada de ruteo a cocina (`submitOrder` y `routeItemsToKitchen`): corregir ambas copias.
