# Conciliación como lista de tareas (diseño, 2026-12-28)

**Estado: etapa 1 autorizada por el dueño (2026-12-28), programada y aprobada con condiciones por el auditor (corregidas). Etapa 2 autorizada por el dueño (2026-12-28, «tiene que ser inequívoco») y publicada el 2026-12-28. Etapas 3 y 4 sin autorizar.** Resuelve KNOWN_ISSUES 5.58 y lo que falta de 5.35 a, 5.53, 5.54 y 5.57. No pasó por el agente ux-ui.

## Hechos comprobados en el código
- `getReconciliation` (payments.service.js) devuelve 7 listas de sólo lectura. No existe ninguna acción ni marca de «resuelto».
- Seis de las listas salen de consultas propias; cinco tienen `LIMIT 100`: con más casos, la cantidad que muestra la pantalla queda corta sin avisar.
- **Falla preexistente (ALTA, reproducida y corregida en la etapa 2):** el excedente nunca se sumó a `paid_amount` (`applyApprovedAmount`), pero `refundPayment` lo resta igual si la mesa está abierta. Registrar la devolución de un excedente hace que la mesa deba de más, y la fila `PENDING` no se cierra porque se crea otra.
- `refunds` no tiene quién ni cuándo se resolvió. `writeAudit` no hace fallar la operación si no puede escribir: sirve como historial, no como estado.
- Un pedido cancelado ya pago puede aparecer dos veces: en «cancelados ya cobrados» y en «mesas cobradas de más». Es la misma plata.
- Una mesa abierta cobrada de más ya usa sola la diferencia con lo próximo que piden (`total - paid`). El que no se puede usar es el excedente guardado en `refunds`.
- Los reportes sólo suman `refunds` en `APPROVED`, por `created_at`.
- El cajero de fábrica tiene `payments:refund` y no tiene `tables:force_close`; los roles que tienen `tables:force_close` también tienen `payments:refund`.

## Casos y botones
| Caso | Botones |
|---|---|
| Sobró plata, mesa abierta que debe | Usar para lo que falta · Ya lo devolví · Era una prueba |
| Sobró plata, mesa cerrada | Ya lo devolví · No lo reclamó · Era una prueba |
| Entró otro monto (retenido) | Ya lo devolví · Era una prueba |
| Pedido cancelado ya cobrado / mesa cobrada de más (una sola línea) | Ya lo devolví · Se lo cambiamos · Era una prueba |
| Mostrador entregado sin cobrar | Cobrar · No se pudo cobrar · Era una prueba |
| Mesa cerrada por la fuerza con saldo | No se pudo cobrar · Era una prueba |
| Pago online en duda | Verificar ahora (ya existe) |
| Cuenta colgada | Ir a la mesa (sale sola al cobrar o liberar) |

Filtros: Todos, Para devolver, Falta cobrar, Para verificar, Resueltos. Buscador, agrupado por día, elegir varios sólo para «Era una prueba».

## Migración necesaria: 0022 (sólo agrega)
Tabla `reconciliation_resolutions`: `tenant_id`, `branch_id`, `case_type`, `entity_id`, `amount`, `resolution`, `note`, `resolved_by`, `resolved_at`; única por (`tenant_id`, `case_type`, `entity_id`, `amount`). Si después cambia el monto, el caso vuelve a aparecer. No modifica tablas ni datos existentes. Reversa: volver el código; la tabla puede quedar.

## Reglas
- Toda acción bloquea en el orden pago → mesa, re-lee la fila bloqueada y es idempotente: dos toques o dos cajeros resuelven una vez.
- **Usar:** suma a `paid_amount` hasta lo que falta, sólo en la misma mesa abierta (nunca en otra cuenta de esa mesa). Si sobra una parte, queda pendiente. Fila de `refunds`: `APPLIED`, valor nuevo que hoy ningún código lee.
- **Ya lo devolví:** cierra la misma fila `PENDING`, sin restar `paid_amount` porque nunca se sumó. En efectivo pide caja abierta y anota el egreso; por MP sólo se anota. Nunca llama a Mercado Pago. Decidir en la prueba con qué fecha la toman los reportes (`created_at` es la del excedente).
- **Era una prueba / No se pudo cobrar / No lo reclamó:** sólo archivan. No cambian ventas, caja ni reportes.
- Todo filtrado por empresa y sucursal, con validación en el servidor.
- Permisos: usar y devolver, `payments:refund`; archivar, `tables:force_close` (encargado y dueño). Cada empresa lo ajusta en sus roles.

## Etapas (cada una: autorización, prueba que falle, cambio, suite, auditor)
1. **Lista y archivo.** Migración 0022, rutas de listado y archivo, pantalla nueva. No toca plata.
2. **Ya lo devolví.** Toca caja y devoluciones (congeladas): requiere permiso expreso. Corrige la falla del excedente.
3. **Usar para lo que falta.** Toca el saldo de la mesa. Publicada el 2026-12-28.
4. **Quién pagó.** Nombre en la mesa (ya guardado en «mi parte»), guardar quién tocó «toda la mesa» y ver qué manda MP del pagador.

Afecta: `payments.service/repository/routes/schema.js`, `payments-page.ts`, `tutorials.ts`; tablas `refunds`, `payments`, `table_sessions`, `cash_movements`. La respuesta actual de `/api/payments/reconciliation` se conserva: seis archivos de prueba usan sus nombres.

## Pruebas nuevas mínimas
Dos cajeros a la vez; excedente mayor y menor que lo que falta; mesa cerrada en el medio; otra empresa y otra sucursal; cajero sin permiso de archivar; caja cerrada; más de 100 casos; caso que reaparece si cambia el monto; el recorrido de los dos cafés completo.

## Decisiones del dueño
1. ¿Se aprueba la migración 0022?
2. ¿Archivar sólo dueño y encargado? (recomendado: evita que se tape un faltante)
3. ¿Aceptar un pago retenido por otro monto y sumarlo a la cuenta? Queda afuera por ahora.
