> ✅ **ESTADO: PROGRAMADO en la rama `feat/ola1-ux`, commit `f37858c`, sin publicar**. El interruptor final es por empresa/sucursal (`payments.mp_refunds_enabled`), no una variable de Render: donde este diseño diga otra cosa, manda el código.

# F0-pre: devoluciones por Mercado Pago apagadas (diseño para auditar por separado)

**Fecha:** 2026-12-22 · **Base:** commit `b37837a` · **Etapa:** diseño. No se modificó código, configuración ni base.
**Origen:** restricción del dueño: «Las devoluciones por MercadoPago que estén deshabilitado por ahora por seguridad». La auditoría del v6 dijo que F0-pre, tomado solo, no tiene bloqueantes, salvo definir cómo cuenta una devolución hecha a mano. Este documento lo define y deja F0-pre autocontenido. **Toca el motor de dinero [$]:** necesita la autorización expresa del dueño.

## 1. Hoy (comprobado)
- `refundPayment` (`payments.service.js:563-610`), con permiso `payments:refund` (`payments.routes.js:33`). Ese permiso lo tienen owner, admin_general, admin_sucursal, encargado y cajero (`0002_seed_system_roles.sql:50,79,108,137,161`).
- Con `provider='MERCADOPAGO'` y `provider_ref`, llama a `mpProvider.refund` **dentro** de la transacción (`:574-575`). Después, igual que en efectivo:
  - inserta `refunds` APPROVED (`createRefund`);
  - agrega una `payment_transactions` REFUND negativa;
  - pasa el pago a REFUNDED o PARTIALLY_REFUNDED;
  - descuenta `paid_amount` de la mesa abierta, o marca el pedido;
  - escribe `audit_log` action `refund`.
- Un pago de Mercado Pago **sin** `provider_ref` hoy ya se devuelve **sin llamar a Mercado Pago**: la condición `&& payment.provider_ref` en `:574`.
- Lo que cuenta cada parte del sistema:
  - Analítica suma `refunds` APPROVED (`analytics.repository.js:34-41,99-101`);
  - Conciliación lista `refunds` PENDING (`payments.service.js:643-648`);
  - el tope por pago es `sumRefunded`, que suma solo las APPROVED (`payments.repository.js:178`).
- Pantalla: el botón «Devolver» aparece en los pagos APPROVED o SETTLED de cualquier proveedor (`payments-page.ts:173`), y `refund()` hace el POST (`:442-453`).
- No hay ninguna prueba de devolución por Mercado Pago. Todas son en efectivo (`payments-admin.test.js:84`, `cash-flow.test.js:88`, `analytics-flow.test.js:91`, `payments-flow.test.js:191`), según la auditoría del v6 [verificar en la auditoría].

## 2. Diseño
1. **Interruptor de servidor `MP_REFUNDS_ENABLED`** (en `config.js`). Si falta o no vale exactamente `true`, queda apagado. No es un setting de empresa: lo decide la plataforma.
2. **`refundPayment` con el interruptor apagado y `provider='MERCADOPAGO'`:**
   - **sin `input.manual === true`:** responde `409 MP_REFUNDS_DISABLED` antes de abrir la transacción («Las devoluciones por Mercado Pago están apagadas. Hacela desde tu cuenta de Mercado Pago y registrala acá.»). No toca nada;
   - **con `input.manual === true`:** es **«registrar devolución hecha por fuera»**. Corre **exactamente el camino actual** (mismos bloqueos, mismo tope `sumRefunded`, misma fila `refunds` APPROVED, misma transacción REFUND, mismo cambio de estado del pago, mismo descuento de `paid_amount`) **salvo la llamada a `mpProvider.refund`, que no se hace**. Así:
     - Analítica la cuenta como devolución, igual que hoy (responde a la observación de la auditoría v6 sobre las ventas netas);
     - no se puede registrar por más de lo devolvible, porque el tope lo da `sumRefunded`, bajo el bloqueo del pago. Dos registros a la vez se serializan por `lockPayment`;
     - el tope impide registrar dos veces el total. Dos registros parciales legítimos se permiten, como hoy en efectivo.
   - **Datos que pide:** `reason`, que ya es obligatorio para todos (`min(2)`, `payments.schema.js:33`), y `mpOperationId` opcional.
   - **Validación estricta (C3):** `manual: z.literal(true).optional()` (nunca `coerce`, que convierte `"false"` en `true`) y `mpOperationId: z.string().trim().max(40).optional()`.
   - **Devolución que Mercado Pago ya avisó (C1).** Si el dueño devuelve desde su panel, puede llegar antes el aviso `refunded`. Hoy `applyMpPaymentUpdate` pasa el pago a REFUNDED **sin** fila en `refunds`, sin descontar `paid_amount` y sin marcar el pedido (`payments.service.js:367,375-385`). Por eso, con `manual:true`, también se acepta un pago de Mercado Pago **en REFUNDED** si `sumRefunded < amount`:
     - el tope es `amount − sumRefunded`;
     - se hace la misma contabilidad (fila `refunds` APPROVED, transacción `refunded_manual`, descuento de `paid_amount` en la mesa abierta, marca del pedido);
     - **sin cambio de estado del pago**, que ya está REFUNDED.

     En el orden inverso (primero se anota y después llega el aviso), el pago ya está REFUNDED, el aviso da `mapped === status` y no hace nada (`:378`), así que no se cuenta dos veces. Si se anotó una parte (PARTIALLY_REFUNDED) y después llega el aviso del total, el pago pasa a REFUNDED como hoy y el resto se puede anotar con la misma regla.
   - **Marcas, sin migración:**
     - `refunds.provider_ref = mpOperationId` (la columna existe y hoy queda NULL);
     - la `payment_transactions` REFUND con `status='refunded_manual'` (`VARCHAR(20)`) en vez de `'refunded'`;
     - `audit_log` con action `refund_manual` y `after: { amount, mpOperationId }`.
3. **Con el interruptor encendido:** sin `manual`, el código es idéntico al actual. `manual:true` también se acepta, por si el dueño ya la devolvió por fuera. **La pantalla siempre manda `manual:true`** (C2): con el interruptor encendido, la devolución automática solo queda disponible por la API, no desde la pantalla. Es aceptable porque la decisión del dueño es tenerla apagada; ofrecerla en pantalla queda para cuando se retome la ex F0-R.
4. **Efectivo:** sin ningún cambio. `manual` se ignora para `provider='CASH'`.
5. **Pantalla (`payments-page.ts`):**
   - en un pago de Mercado Pago, el botón dice **«Registrar devolución hecha por fuera»**;
   - abre una confirmación: «Primero devolvé la plata desde tu cuenta de Mercado Pago. Esto solo la anota acá», con monto, motivo (obligatorio) y número de operación (opcional);
   - el botón también aparece en los pagos de Mercado Pago REFUNDED a los que les falta anotar (C1);
   - **aviso (C5):** «Si esta devolución corresponde a un excedente que figura en Conciliación, esa línea va a seguir apareciendo: no la devuelvas dos veces». Lo mismo va en la ayuda. Se anota en KNOWN_ISSUES como falla preexistente: los excedentes PENDING no tienen cómo resolverse, y devolverlos descuenta `paid_amount` que nunca se acreditó.
   - envía `manual:true`.

   La pantalla no necesita saber cómo está el interruptor: con `manual:true` funciona igual en los dos casos. El efectivo sigue con «Devolver».
6. **Ayuda:** se actualiza el tutorial de Cobros (`tutorials.ts`) en el mismo cambio. El manual se regenera.
7. **Fuera de alcance, sin cambios:**
   - las devoluciones PENDING por excedente (`payments.service.js:84-89`, etc.) siguen creándose y listándose en Conciliación igual que hoy. Hoy no tienen camino de resolución (falla preexistente, aparte);
   - sacarle `payments:refund` al cajero es una migración de datos sobre roles compartidos: va aparte (D4). Con F0-pre, el cajero ya no puede mover plata de Mercado Pago, solo **anotar** una devolución hecha por fuera;
   - la devolución automática idempotente (ex F0-R) queda diferida.

## 3. Archivos
- `backend/src/config.js`: `mercadopago.refundsEnabled`;
- `backend/src/modules/payments/payments.service.js`: `refundPayment`, la guarda y el salteo de la llamada;
- `payments.schema.js`: `manual`, `mpOperationId` y `reason` obligatorio con `manual`;
- `payments.repository.js`: sin cambios (`createRefund` ya acepta `providerRef` y `addTransaction` ya acepta `status`, `payments.repository.js:134-140,168-175`);
- `frontend/src/app/features/admin/payments-page.ts` y `frontend/src/app/core/help/tutorials.ts`;
- documentación: CHANGELOG, KNOWN_ISSUES, AGENT_HANDOFF, SYSTEM_MAP y DEPLOY.md (variable nueva, apagada si falta).

**Ninguna migración. Ninguna ruta nueva. Ninguna prueba existente se modifica.**

## 4. Pruebas nuevas (archivo nuevo `test/refunds-mp-disabled.test.js`)
1. Pago de Mercado Pago APPROVED con `provider_ref`, interruptor apagado, sin `manual`: 409 `MP_REFUNDS_DISABLED`; `fetch` no llamado; `refunds`, `payment_transactions`, `payments.status` y `paid_amount` sin cambios.
2. El mismo pago con `manual:true`, motivo y número de operación: 200 (la ruta responde con `res.json`, `payments-admin.test.js:84-85`); `fetch` no llamado; `refunds` APPROVED con `provider_ref`; transacción `refunded_manual`; pago REFUNDED; `paid_amount` descontado; `audit_log` `refund_manual`.
3. Manual por más de lo devolvible: 400, sin cambios.
4. Dos registros manuales del total a la vez (dos conexiones): uno solo gana.
5. Manual sin motivo: 400.
6. Analítica: la devolución manual cuenta en `refunds` del período.
7. Interruptor encendido sin `manual`: llama a `mpProvider.refund`, simulado, como hoy (cubre el camino actual, que hoy no tiene prueba).
8. Efectivo con el interruptor apagado: igual que hoy (espejo).
9. **C1:** aviso `refunded` simulado primero y registro manual después: se acepta y la fila `refunds`, `paid_amount` y Analítica quedan bien. Orden inverso: el aviso no cuenta dos veces. Parcial manual y después aviso del total: el resto se puede anotar y nunca se supera `amount`.
10. **C3:** efectivo con `manual:true`: mueve la caja igual que sin la marca. `manual:"false"` o `manual:"true"` (texto): 400.
11. **Pago de Mercado Pago sin `provider_ref`:** sin `manual`, 409 (cambio de contrato aceptado, ver §5); con `manual`, se anota.
12. Suite completa: las 629 originales, sin modificar, más las nuevas. `git diff --stat b37837a..HEAD -- backend/test` muestra solo archivos agregados.

## 5. Riesgos
- **Se anota una devolución que nunca se hizo en Mercado Pago:** queda el autor en `audit_log`. Es el mismo riesgo que hoy con el efectivo.
- **Publicar sin la variable:** apaga las devoluciones (comportamiento seguro). `MP_REFUNDS_ENABLED=true` en Render vuelve a habilitar la devolución automática **por la API**. Desde la pantalla, solo volviendo a la versión anterior del código (C2).
- **Cambio de contrato aceptado:** un pago de Mercado Pago sin `provider_ref`, que hoy se devuelve sin llamar a Mercado Pago (`:574`), pasa a pedir `manual:true`. En la práctica no ocurre: un pago aprobado por aviso siempre tiene `providerRef` (`:381`).
- **Fuera de alcance (anotado aparte):** la devolución no controla la sucursal, solo la empresa (`payments.routes.js:33-34`). [Hip, auditarlo aparte.]
- **Reversión:** revertir el commit. No hay migración ni datos que deshacer. Las filas `refunded_manual` quedan válidas para el código anterior.

## 6. Decisión del dueño
- **E1:** que el cajero pueda **anotar** devoluciones hechas por fuera (como hoy puede devolver efectivo), o solo encargado para arriba. Lo segundo necesita la migración de roles (D4). **Recomendación:** por ahora como está; la migración de roles, aparte.
