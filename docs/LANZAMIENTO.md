# Qué falta para salir a la venta — informe 2026-12-09

Para: el dueño del proyecto. Se basa en el código al commit `34327ff`, en el análisis de `SYSTEM_MAP.md` §15 y en la lista de mejoras de `KNOWN_ISSUES.md`.
Decisión tomada: **el servidor pago se contrata para el primer cliente.**

## Veredicto

El sistema hace todo el recorrido completo:
- el cliente pide desde la mesa;
- cocina recibe el pedido;
- el mozo atiende la mesa;
- se cobra en efectivo o con Mercado Pago;
- hay caja, stock y reportes.

Tiene 646 pruebas automáticas del servidor, todas en verde (2026-12-22). Lista vigente de lo que falta: `AGENT_HANDOFF.md` §4.

**Está listo para un piloto con un primer cliente** si antes se hace la parte A. **No está listo para vender a varios locales** hasta hacer la parte B: hoy los cobros por Mercado Pago de todas las empresas irían a una sola cuenta.

---

## A. Antes del primer cliente (obligatorio)

| # | Qué | Por qué | Quién |
|---|---|---|---|
| A1 | **Servidor pago en Render** (plan Starter o superior) | El plan gratis se duerme a los 15 minutos: el primer pedido tarda y las tareas automáticas no corren (cerrar mesas, liberar reservas). Al reiniciarse se pierden los llamados al mozo pendientes | Dueño (contratar) |
| A2 | **Base de datos paga**, con backups automáticos | La gratis tiene 10 MB, que alcanzan para unos 900 pedidos. Cuando se llena, no entran pedidos nuevos | Dueño (contratar) + Claude (pasar los datos y probar) |
| A3 | **Probar que un backup se puede restaurar** | Un backup que nunca se probó no sirve el día que hace falta | Claude + dueño |
| A4 | **Pase del comensal: revisar las 2 horas** (`SESSION_TOKEN_TTL_HOURS` en Render) | Lo que lo frena de verdad es la inactividad (45 minutos); con 2 horas, un grupo que se queda más tiempo tiene que volver a entrar | Dueño (cambiar el valor en Render) |
| A5 | **Mercado Pago del cliente:** cargar su token y la clave del webhook en Render, y hacer un pago real de prueba | Hoy hay una sola cuenta para todo el sistema. Con un solo cliente sirve si es la de él | Dueño + cliente |
| A6 | ~~**Plata que traba mesas** (R3, R4, R5 del mapa)~~ **Hecho 2026-12-09**; quedan las fallas de Mercado Pago de `KNOWN_ISSUES.md` 5.36 | Pagos de Mercado Pago a medias que nunca vencen, mesa cobrada de más que no cierra y anular lo ya entregado | Claude |
| A7 | ~~**Permisos** (R7, R8, R9)~~ **Hecho 2026-12-09** | Avisos en vivo según permiso y sucursal; recalcular Analítica pide permiso de gestión; la configuración de sucursal gana sobre la de empresa | Claude |
| A8 | **Entorno de pruebas (staging)** | Hoy cada publicación va directo a producción. Con un cliente usándolo, cada cambio tiene que probarse antes en una copia: otro servicio de Render y un canal de vista previa de Firebase | Claude + dueño (costo chico) |
| A9 | **Facturación:** el sistema emite tickets **no fiscales**; AFIP no está hecho | El local sigue facturando con lo que usa hoy. Dejarlo **acordado por escrito** con el cliente | Dueño |
| A10 | **Papeles:** términos de uso, política de privacidad (Ley 25.326: se guardan nombres de comensales y del personal) y acuerdo con el cliente (precio, soporte, qué pasa si se cae) | Venta formal | Dueño (con un abogado o contador) |
| A11 | **Soporte:** canal (por ejemplo WhatsApp), horario, quién atiende y qué hacer si se cae | El local trabaja de noche y los fines de semana | Dueño |
| A12 | **Aviso si se cae:** monitoreo cada 5 minutos con alerta al celular (UptimeRobot o similar, gratis) | Enterarse antes que el cliente | Claude (configurar) |
| A13 | **Carga del local:** borrar la demo, cargar el menú real con fotos, personal y roles, mesas e imprimir los QR | Arranque limpio | Dueño + cliente (Claude ayuda) |
| A14 | **Piloto acompañado:** 1 o 2 días con poco movimiento, alguien presente y una lista de lo que falla | Lo que falla en el local real no aparece en las pruebas | Dueño |
| A15 | ~~**Manual corto por rol** (mozo, cocina, caja, dueño)~~ **Hecho 2026-12-21** (`docs/manual/`, faltan capturas) | Capacitación en 10 minutos | Claude (a partir de los tutoriales) |

### Arreglos de pantalla que conviene hacer antes del piloto
De la lista de mejoras (`KNOWN_ISSUES.md`), los que más se van a notar el primer día:
- **5.5 (hecho):** en el Menú, al agregar una categoría queda elegida otra, y los productos parecen estar en la nueva.
- **5.6 (hecho):** cargar un producto con foto de una sola vez.
- **4.1 (hecho):** "Pide la cuenta" aparece aunque nadie la pidió.
- **4.2 (hecho):** aviso de "listo" al mozo.
- **8.1:** cobrar con tarjeta o transferencia (hoy sólo efectivo y Mercado Pago).

---

## B. Antes del segundo cliente (para vender a varios)

| # | Qué | Por qué |
|---|---|---|
| B1 | **Mercado Pago por empresa:** cada local conecta su propia cuenta (credenciales por empresa o conexión con Mercado Pago) | **Bloqueante:** hoy `MP_ACCESS_TOKEN` es uno solo para todo el sistema, así que los cobros de todos los locales irían a la misma cuenta |
| B2 | **Alta de un local nuevo guiada:** empresa, sucursal, menú, mesas, QR y personal | Hoy la hace el superadmin a mano |
| B3 | **Cobro del abono a cada local** (suscripción) y qué pasa si no paga | Negocio |
| B4 | **Tamaño de la base por cliente:** medir cuánto ocupa cada local por mes y purgar lo viejo (`audit_log`, `order_events`) | La base crece sin límite |
| B5 | **Más de un servidor:** los avisos en vivo, el límite de pedidos por minuto y los llamados al mozo viven en la memoria de un solo servidor | Con dos servidores se rompen. Antes de escalar hay que pasarlos a la base o a Redis |
| B6 | **Pruebas automáticas de pantallas** (pedir, mandar, cobrar) | Más clientes significa que un error le pega a más gente |
| B7 | **Dominio propio y correos con la marca** | Imagen de producto |
| B8 | **Facturación electrónica (AFIP)** | Muchos locales la van a pedir. Hace falta CUIT, certificado y pruebas en el entorno de prueba de AFIP |

---

Requisitos, copias de seguridad y procedimiento de migración: `INFRAESTRUCTURA.md`. **Decisión 2026-12-09:** se contrata recién cuando el sistema esté listo para vender.

## C. Costos mensuales a considerar (verificar precios al contratar)

- **Render (servidor):** plan Starter, alrededor de USD 7 por mes. El plan de arriba, si hace falta más memoria.
- **Base MySQL paga con backups:** Clever Cloud u otro proveedor. El precio depende del tamaño; pedir cotización.
- **Firebase (pantallas y login):** el plan gratis alcanza para empezar.
- **Cloudinary (fotos):** el plan gratis alcanza para un local.
- **Monitoreo:** gratis.
- **Dominio:** unos USD 10 a 15 por año.

---

## D. Checklist del día de salida

1. Pasan todas las pruebas del servidor y se probó en staging.
2. El backup de la noche anterior está hecho.
3. El pago real de prueba con Mercado Pago, y su devolución manual, funcionan.
4. Los QR impresos abren la mesa correcta.
5. Cada rol entra con su usuario a su pantalla.
6. El monitoreo y las alertas están activos.
7. El cliente tiene el contacto de soporte y el manual.
8. Durante la primera semana no se publica nada sin probarlo en staging.

---

Mantener este archivo al día: al cerrar un punto, tacharlo y anotar la fecha.
