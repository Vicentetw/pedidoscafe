# Avisos en el menú, pantalla Pedidos y que todos vean lo mismo

**Estado: paso 1 autorizado y programado y publicado (2026-12-28) (corrige P1 a P4 y el aviso de mostrador). Paso 2 publicado el 2026-12-28 (Caja cuenta todos los casos de Conciliación, igual que su pestaña). Paso 3 publicado el 2026-12-28. Pasos 4 y 5 sin autorizar.** Las tablas de abajo describen lo que había antes del paso 1. Pedido del dueño del 2026-12-28. Junta KNOWN_ISSUES 5.32, 5.39 (a), 5.55 y 5.61. No se probó en pantalla.

## 1. `/admin/pedidos` hoy (HECHOS)

- **Qué es:** la vista de control de los pedidos de hoy de una sucursal (`orders-today.ts`, `GET /api/orders/today`). Una tarjeta por mesa o por pedido de mostrador, en «Ahora», «Falta cobrar» y «Terminados», con color por demora.
- **Quién:** permiso `orders:view` (dueño, administradores, encargado, cajero, mozo, cocina, barra). El enlace está sólo en el menú de Administración, así que en la práctica la usan dueño y encargado. Los demás tienen Salón, Cocina, Mostrador y Caja.
- **Qué permite hacer:** mirar y, plegado, corregir una mesa. No cobra, no entrega ni manda a cocina, y no tiene botones que lleven a donde se hace.

Fallas:

| # | Falla | Evidencia |
|---|---|---|
| P1 | «Falta cobrar» muestra la suma de los pedidos, no lo que falta | `orders-today.ts` `hintText()`: lo admite el propio texto |
| P2 | Una mesa cobrada en partes, sin terminar, no muestra lo que ya entró | `/today` trae `payment_status` del pedido, no el saldo de la mesa |
| P3 | Un pedido que espera que el mozo confirme dice «✏️ Sin mandar» | `listTodaySummary` no trae `held_at` |
| P4 | Un cobro en efectivo de una mesa que sigue abierta tarda hasta 30 s en verse | escucha `/^(order\|ticket\|session\|payment)/`; el efectivo emite `balance_updated` |
| P5 | Una mesa que sigue abierta después de medianoche: sus pedidos de ayer desaparecen | filtro `created_at >= medianoche` |
| P6 | Un pedido de mostrador es sólo texto: hay que ir a buscarlo a Mostrador | plantilla de `orders-today.ts` |

Qué debería ser: **el tablero del encargado**. Contesta «¿qué está trabado ahora?» y con un toque lleva a resolverlo (Cobrar → Caja con esa mesa, Llevar → Para entregar, Confirmar → Salón). No duplica el trabajo de las otras pantallas.

## 2. Quién se entera de qué (HECHOS)

| Pasa esto | Mozo | Cocina | Caja | Pedidos (encargado) | Problema |
|---|---|---|---|---|---|
| Pedido nuevo | Aviso | Aviso y tablero | Aviso | Aviso y lista | Un aviso de «pedido nuevo» también le suena a quien no tiene que hacer nada |
| Primer pedido por QR | Ventana | — | Ventana (tiene `tables:view`, pero no puede confirmar) | «Sin mandar» | P3; ventana sin botón útil para Caja |
| Listo, de mesa | Ventana al mozo de la mesa; si no hay, a todos los de salón | Tablero | Ventana si la mesa no tiene mozo | Lista | Tapa la pantalla (5.32-1) |
| **Listo, de mostrador** | **Nadie recibe aviso** | Tablero | **Nadie** | Lista | `ticket_ready` sólo se emite con mesa; «Para entregar» no escucha el evento y tarda hasta 30 s |
| Pago online | Tira (mozo de la mesa) | — | Tira | Se actualiza | Bien |
| Cobro en efectivo | Salón se actualiza, sin aviso | — | Se actualiza | Hasta 30 s | P4 |
| Llaman / piden la cuenta | Ventana | — | Piden la cuenta: sí | No figura | Se guardan en la memoria del servidor: si se reinicia, se pierden |
| Pago para revisar / plata que sobró | Tira | — | Tira y número en Conciliación | No figura | Si estaba cerrada la pestaña, sólo queda en Caja |

Causa de fondo: los avisos viven en cada pestaña. Quien entra tarde, recarga o tenía el celular bloqueado no ve los que ya pasaron. Lo pendiente sí está en el servidor: hay que **contarlo desde ahí**.

## 3. Propuesta: números de lo pendiente, no de lo que sonó

Un número es **trabajo sin hacer** y baja solo cuando alguien lo resuelve, desde cualquier celular. Así no se juntan decenas de avisos viejos y todos ven lo mismo.

| Menú | Cuenta | Lo ve |
|---|---|---|
| Salón | mesas que llaman, piden la cuenta o esperan confirmación (una mesa cuenta una vez) | quien atiende mesas; con mozo asignado, primero las suyas |
| Para entregar | platos listos sin llevar | salón, mostrador, cocina |
| Cocina | tickets sin empezar | cocina |
| Caja | mesas que piden la cuenta + casos de Conciliación para devolver o verificar | quien cobra |
| Pedidos | demorados (rojo) | dueño, encargado |

- **Celular:** el ☰ lleva el total de lo que le toca a esa persona; al abrir, cada renglón tiene el suyo. Más de 99: «99+». Rojo sólo si algo está demorado; si no, color neutro.
- **Campanita 🔔:** una lista ordenada por urgencia y **agrupada por mesa** («Mesa 5: llama · 2 platos listos»), con un botón por renglón. Primero lo demorado; muestra 10 y «Ver más».
- **Ventanas que tapan:** sólo «alguien quiere entrar» y «primer pedido por QR», y sólo a quien puede confirmarlo. Lo demás, tira y número.
- **Poco personal:** una sola persona ve todos los números en un menú. **Mucho personal:** cada uno ve lo suyo, según sus permisos y sus mesas. No hace falta un «modo».

Cómo: un `GET /api/notices/summary?branchId=` de sólo lectura, con las consultas que ya existen (`listOpenSessions`, `to-deliver`, tickets, casos). Se relee con los eventos en vivo, agrupado, y cada 60 s de respaldo. Sin migración. Cuidado con las 3 conexiones de producción: una sola consulta por vuelta y Conciliación como mucho una vez por minuto.

## 4. Orden sugerido (cada paso con pruebas, auditoría y autorización)

1. **Que todos vean lo mismo:** aviso de mostrador listo, «Para entregar» en vivo, y P1 a P4 en Pedidos. No toca plata ni base.
2. **Números en el menú y en el ☰.**
3. **Campanita agrupada y menos ventanas.**
4. **Pedidos como tablero**, con botones que llevan a resolver (P5 y P6).
5. Cocina en columnas y Mesas más simple (5.32-4, 5.40).

Pendiente aparte: guardar los llamados en la base para que no se pierdan al reiniciar el servidor (necesita migración).
