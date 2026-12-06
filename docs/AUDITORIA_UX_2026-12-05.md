# Auditoría de uso — 2026-12-05

Objetivo: que el trabajo fluya, que nada se trabe y que cada persona entienda qué hacer sin capacitación. Se recorrió el código de cada pantalla, actor por actor: comensal, mozo, cocina, mostrador/caja, encargado/dueño y superadmin.

Cómo leer las prioridades:
- **P1**: traba el trabajo de todos los días o confunde a todos.
- **P2**: molesta seguido.
- **P3**: mejora.

Las fallas de dinero ya registradas (T1–T3, A1–A3 de `KNOWN_ISSUES.md`) siguen pendientes y también traban el flujo. No se repiten acá.

---

## 1. Problemas que afectan a todos

| # | Qué pasa | Por qué traba | Prioridad |
|---|---|---|---|
| G1 | Todos entran a **Inicio de Administración** al iniciar sesión, incluso cocina y mozos. | La cocina tiene que buscar "Cocina" en el menú cada vez. Inicio muestra accesos (Mesas, Caja, Analítica, Clientes) que esos roles no pueden abrir, y terminan en "acceso denegado". | P1 |
| G2 | **13 pantallas arrancan en la primera sucursal**, no en la del usuario, y muestran el selector aunque haya una sola. | En un local con dos sucursales, el mozo de la segunda ve las mesas de la primera hasta que cambia la sucursal. Con una sola, es un control que no sirve. | P1 |
| G3 | **Códigos internos a la vista**: QUEUED, BILL_REQUESTED, CASH, ORDER, PERCENT, MIN_AMOUNT, fechas como `2026-12-05T13:02:11.000Z`. Pasa en Mostrador, Caja, Mesas (admin), Cajas, Clientes, Stock, Dispositivos, Promociones y Empresas. | La gente no sabe qué significa. | P1 |
| G4 | **"Mesas" son dos pantallas distintas**: la del mozo (operar el salón) y la de configuración (QR, alta de mesas). El mozo ve "Mesas" y su tutorial dice "Salón". | Confunde a quién va a cada lado. | P1 |
| G5 | **22 ventanas del navegador** (`prompt`/`confirm`/`alert`) para pedir motivos, montos y confirmaciones: abrir caja, devoluciones, cierre forzado, cancelar pedido y otras. | En el celular y en la app Android se ven como avisos del sistema, chicos y fáciles de tocar mal. No se puede corregir lo escrito ni ver el contexto. | P2 |
| G6 | **Errores lejos de donde se tocó**: por ejemplo, el del menú del comensal aparece al final de la página. | Parece que el botón no hizo nada. | P2 |

## 2. Comensal (celular, QR de la mesa)

| # | Qué pasa | Propuesta | Prioridad |
|---|---|---|---|
| C1 | Al entrar, el **menú queda debajo** de "Invitá al resto", "En la mesa", "Modo de pedido", el tutorial, "Mis pedidos" y "Pagar". Lo que vino a hacer, pedir, es lo último. | Menú primero. Mesa, compartir y personas en una barra compacta arriba. | P1 |
| C2 | **No hay resumen fijo del pedido.** Agrega productos abajo y "Revisar y confirmar" queda arriba, fuera de la vista. | Barra fija abajo: "3 productos · $ 7.300 · Revisar y confirmar". | P1 |
| C3 | **Dos botones para mandar a cocina**: "Revisar y confirmar" en cada pedido y "Ya pedimos todo — avisar a cocina". | Uno solo. | P2 |
| C4 | **No puede llamar al mozo ni pedir la cuenta.** El tutorial le dice "pedile la cuenta al personal". Además, la mesa ya aparece como "Pide la cuenta" sin que nadie la pidió (T4). | Botones "Llamar al mozo" y "Pedir la cuenta" que avisen en Salón. Arreglar T4. | P1 |
| C5 | Si falla al unirse a la mesa (red, error), queda un mensaje **sin botón para reintentar**. | Botón "Probar de nuevo". | P2 |
| C6 | Para pagar en efectivo o con tarjeta no tiene ninguna opción; sólo Mercado Pago. | Se resuelve con C4 y X3. | P2 |

## 3. Mozo (Salón)

| # | Qué pasa | Propuesta | Prioridad |
|---|---|---|---|
| M1 | **No se entera cuando la comida está lista.** Cocina marca "Listo" y el salón no recibe aviso. Además "Entregar" está en Cocina, no en el salón. | Aviso "Mesa 4: listo para llevar" en Salón (sonido, igual que los pedidos nuevos) y botón "Entregado" en la mesa. Definir quién marca la entrega. | P1 |
| M2 | Salón es una lista plana: no muestra **qué mesa necesita algo**. | Ordenar por urgencia (listo para llevar, pide la cuenta, sin confirmar, cuenta colgada) y, opcional, una grilla con todas las mesas libres y ocupadas. | P1 |
| M3 | **Para cobrar lo mandan a otra pantalla** (Caja), y ahí sólo hay efectivo. | Cobrar dentro de la mesa con el mismo panel de Mostrador (efectivo con vuelto, QR de Mercado Pago, y tarjeta con X3). | P1 |
| M4 | **Dos formas de agregar productos**: "+ Nuevo pedido" (pantalla nueva con buscador y +/−) y "+ agregar ítem" (lista desplegable sin tamaños ni buscador). | Usar siempre la pantalla nueva. | P2 |
| M5 | "Cerrar mesa" con saldo responde "No se pudo cerrar (¿saldo pendiente?)" y **no ofrece cobrar**. | Mensaje con el saldo y botón "Cobrar". | P2 |
| M6 | Al cargar, no se pueden poner aclaraciones ("sin azúcar") ni extras. | Ya anotado. | P2 |

## 4. Cocina / barra

| # | Qué pasa | Propuesta | Prioridad |
|---|---|---|---|
| K1 | Entra a Inicio de Administración (G1). | Entrar directo a Cocina. | P1 |
| K2 | **La estación no se recuerda**: la barra tiene que elegir "Barra" cada vez que abre. | Recordarla en ese dispositivo. | P2 |
| K3 | **Un toque de más no se puede deshacer** (Empezar, Marcar listo, Entregar). | "Deshacer" durante unos segundos. | P2 |
| K4 | "Entregar" vive en Cocina (ver M1). | Si entrega el mozo, la cocina termina en "Listo". | P2 |

## 5. Mostrador y caja

| # | Qué pasa | Propuesta | Prioridad |
|---|---|---|---|
| X1 | El **menú de Mostrador** es una lista plana, sin categorías, buscador, tamaños ni +/−. Cada toque suma 1 y para sacar hay una "x" chica. | Usar la misma pantalla de carga que el mozo. | P1 |
| X2 | Los campos de promo y buzzer están siempre a la vista y ocupan lugar. | Plegarlos ("¿Tiene promo o buzzer?"). | P3 |
| X3 | **No hay "Tarjeta (posnet)" ni "Transferencia"**: sólo efectivo y Mercado Pago. | Medio de cobro manual "Tarjeta / Transferencia" que registra el cobro sin tocar la caja de efectivo. | P1 |
| X4 | La conciliación de Caja **sólo cuenta casos** ("Devoluciones pendientes: 2") y no lleva a cada uno. | Cada número abre su lista con la acción. | P2 |
| X5 | El historial de Caja muestra códigos y fechas crudas (G3). | — | P1 |
| X6 | Abrir caja pide el monto en una ventana del navegador (G5). | — | P2 |

## 6. Encargado / dueño (Administración)

| # | Qué pasa | Propuesta | Prioridad |
|---|---|---|---|
| A1 | **No se puede cambiar el precio ni el nombre de un producto** desde la pantalla, aunque el servidor lo permite. Tampoco hay tamaños (variantes) ni extras (modificadores). Es lo que más hace un dueño. | Agregar al "editar" del producto: nombre, descripción, precio, tamaños y extras. | P1 |
| A2 | **No hay "agotado por hoy"** para el personal. Hoy hay que entrar a Administración → Menú → editar. | Interruptor rápido en Mostrador o Cocina. | P1 |
| A3 | La primera vez, Inicio sólo trae el tutorial. | Lista de pasos con su estado: sucursal ✓, menú ✗, mesas ✗, personal ✗, caja ✗. | P2 |
| A4 | Inicio muestra accesos sin mirar los permisos (G1). | — | P1 |
| A5 | Las **condiciones de una promoción** se escriben en formato técnico ("0,1,2,3,4", el número interno de la sucursal). | Elegir días, horario y sucursal con botones. | P2 |
| A6 | En el login falta "¿Olvidaste tu contraseña?". | Ya anotado. | P2 |

## 7. Superadmin

Funciona. Sólo aparecen códigos crudos (G3) y hay que elegir empresa antes de cada tarea, que es lo esperado.

---

## 8. Plan propuesto, por olas

Cada punto sigue la regla del proyecto: uno por vez, con test cuando toca el servidor o el dinero, y autorización antes de seguir.

**Ola 1 — rápidos, mucho impacto, sin tocar dinero**
- G1 / K1 / A4: cada rol entra a su pantalla, y Inicio muestra sólo lo que puede abrir.
- G2: arrancar en la sucursal del usuario; ocultar el selector si hay una sola.
- G3 / X5: todo en castellano, con fechas legibles.
- G4: renombrar a "Salón" (mozo) y "Mesas y QR" (configuración).
- G6 / C5: errores junto al botón y "Probar de nuevo".
- K2: recordar la estación de Cocina.

**Ola 2 — que el pedido fluya**
- M1 / K4: aviso de "listo para llevar" al salón y "Entregado" en la mesa.
- C1 / C2 / C3: menú primero, barra fija del pedido y un solo botón para mandar.
- M2: Salón ordenado por urgencia.
- M4 / X1: una sola pantalla de carga para mesa y mostrador.
- M5: "Cerrar mesa" ofrece cobrar.

**Ola 3 — dinero y negocio (con test, uno por vez)**
- X3: cobro con tarjeta o transferencia.
- M3: cobrar dentro de la mesa.
- C4 + T4: "Llamar al mozo" y "Pedir la cuenta" de verdad.
- A1: editar precio, nombre, tamaños y extras.
- A2: "agotado por hoy".
- Pendientes de dinero ya anotados: T1, T2, T3, A1, A2, A3.

**Después de la Ola 2 — manual de uso** (pedido del dueño): manual completo por rol, con primeros pasos y problemas frecuentes, basado en los tutoriales. Ver `KNOWN_ISSUES.md`, pendientes de producto, punto 4.

**Ola 4 — pulido**
- G5: reemplazar las ventanas del navegador por diálogos propios.
- K3: deshacer en Cocina.
- A3: lista de primeros pasos.
- A5: promociones legibles.
- X4: conciliación con acciones.
- M6: aclaraciones y extras al cargar.

## 9. Dónde está cada cosa (para quien lo programe)

- **G1:** `app.routes.ts`, donde `''` lleva a `admin`. `login.ts` navega a `/`. `admin-home.ts` tiene los accesos rápidos fijos.
- **G2:** las pantallas eligen `data[0]` (13 lugares). `CurrentUserService.profile().defaultBranchId` existe, pero sólo lo usan el shell y Personal.
- **G5:** buscar `prompt(`, `confirm(` y `alert(` en `features/`.
- **M1:** `kitchen.service.js` publica `ticket_advanced` y `order_status`. `order-alerts.ts` sólo escucha `order_confirmed`.
- **M4:** `session-order-detail.ts`, "+ agregar ítem".
- **X1:** `order-entry.ts`. **X3:** `payments.schema.js` acepta sólo `CASH | MERCADOPAGO`.
- **A1:** el servidor tiene `PATCH /catalog/products/:id`, `PUT /products/:id/price`, `/variants` y `/modifier-groups`. `catalog-page.ts` no los usa para precio, nombre, tamaños ni extras.
