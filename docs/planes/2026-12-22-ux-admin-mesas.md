> Propuesta del diseñador UX (2026-12-22) para `/admin/mesas`. Leída del código, sin ejecutar la app. **Falta el «sí» del dueño.** Resumen del informe.

# Mesas: simplificar el control

**Pedido del dueño:** no se entiende qué se pagó y qué está pendiente; pensarlo para una mesa de 15 personas y 25 mesas llenas.

## Propuesta
Dos pestañas: **Mesas ahora** (el mismo Salón, reutilizado) y **Mesas y QR** (configuración). El detalle por persona se mejora una sola vez, en `shared/session-order-detail.ts`, y lo reciben Salón, Mesas y Pedidos de hoy.

**25 mesas:** «Falta cobrar en total $ X, en 14 mesas»; filtros con número (Todas, Necesitan algo, Falta cobrar, Falta entregar, Pagadas); tarjetas con «Falta $ X» o «TODO PAGADO»; las que necesitan algo, primero.

**Una mesa de 15:**
```
  FALTA COBRAR  $12.000        Total $48.000 · Pagado $36.000
  2 en cocina · 1 listo para llevar
  [ Cobrar en Caja ]  [ + Nuevo pedido ]
DEBEN (4)      Vicente  Debe $4.500  en cocina  ▸ …
PAGADOS (10)                                    ▸
TODAVÍA NO PIDIERON (1)                         ▸
⋯ Más opciones
```
Al tocar a una persona se ve lo que pidió, con [Corregir] y [Quitar de la mesa].

## Cómo mostrar quién debe sin engañar
`balance.byParticipant` **no sirve** (KNOWN_ISSUES 5.38). Usar `orders.payment_status`, controlado contra el saldo. `falta` = total − pagado; `sinPagar` = pedidos que cuentan en el total y no están PAID.

| Caso | Se muestra |
|---|---|
| `falta` = 0 y total > 0 | «Todo pagado» |
| `sinPagar` = `falta` | «Debe $ X» por persona |
| `sinPagar` > `falta` | «Hay $ X pagados sin nombre»; las personas dicen «Consumió», no «debe» |
| `sinPagar` < `falta` | «Hay $ X de diferencia por un cambio o una devolución. Miralo en Caja» |
| Llegaron 100 pedidos (tope de la API) | Sólo el total de la mesa |

Decir «Pagado», no «Pagó»: puede haberlo pagado otro. Si alguien pagó toda la mesa, el sistema no guarda quién fue.

## Problemas principales (evidencia)
- No se ve quién pagó: `payment_status` llega y no se muestra (`session-order-detail.ts:13,92-96`). La plata va en una línea chica (`:52-67`).
- «Rotar» no pide confirmación y deja sin servir el QR impreso (`tables-page.ts:61,253`).
- «Cerrar» no avisa si queda algo en cocina o sin mandar (`tables-page.ts:284`); el Salón sí.
- La lista no se actualiza con una mesa abierta (`tables-page.ts:211`).
- «Sin ítems»: el pedido se crea antes de agregarle el producto (`client/order-panel.ts:641-655`). Ocultar sólo `DRAFT` con 0 ítems; **no borrarlos solos** (el celular lo reutiliza). «Borrar» queda en Más opciones.
- «Cierre forzado» acepta el motivo vacío (`tables-page.ts:295-296`).

## Ninguna acción se pierde
- QR, copiar link, imprimir, «Cambiar QR», lugares y alta de mesa → Mesas y QR.
- Modo de la cuenta y minutos abierta → detalle de la mesa (el Salón hoy no los muestra ahí; agregarlos).
- Quitar o agregar ítem, cancelar y quitar persona → al abrir la persona.
- Cierre forzado → Más opciones. Mantener el enlace a `/admin/caja`.

## Orden (cada paso, publicable solo; sin backend ni migraciones)
1. Protecciones: confirmar «Cambiar QR», avisar pendientes al cerrar, motivo obligatorio.
2. Pedidos vacíos.
3. Quién pagó y quién debe (cálculo puro en `shared/session-people.ts`, con sus casos de prueba).
4. Salón: «Falta $» en la tarjeta, total, filtros, detalle al costado o a pantalla completa.
5. Pestañas.
6. Mesas y QR: tarjetas en celular, etiquetas, zona.
7. Nombres del menú.

En cada paso, tutoriales (`admin-mesas`, `staff-mesas`, `admin-pedidos`) y documentación.
