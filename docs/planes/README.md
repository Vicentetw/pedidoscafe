# Planes y auditorías

| Archivo | Estado |
|---|---|
| `2026-12-28-plan-v8-pagar-antes-o-al-final.md` | ⏳ **Diseño vigente**; reemplaza al v7. Etapas 1 a 4 aprobadas con condiciones **sin incorporar todavía**; etapa 5 (Mercado Pago) rechazada. Falta el «sí» del dueño: no programar |
| `2026-12-28-auditoria-plan-v8.md` | Dictamen del v8: 21 hallazgos y pruebas que faltan |
| `2026-12-28-avisos-menu-y-pantallas-iguales.md` | Pasos 1 a 3 publicados; 4 y 5 sin autorizar |
| `2026-12-28-conciliacion-lista-de-tareas.md` | Etapas 1 a 3 publicadas; 4 sin autorizar |
| `2026-12-22-f0pre-devoluciones-mp-apagadas.md` | ✅ Publicado el 2026-12-23 (`f37858c`) |
| `2026-12-22-plan-v7-pagar-antes-por-etapas.md` | Superado por el v8. No programar |
| `2026-12-22-auditoria-plan-v7.md` | Dictamen del v7: qué hay que incorporar |
| `2026-12-22-ux-admin-mesas.md` | Propuesta del diseñador para Mesas. Falta el «sí» del dueño |
| `2026-12-21-plan-v6-mp-por-empresa-y-pago-anticipado.md` | ⛔ **RECHAZADO** (acotado). No programar. Base para la v7 |
| `2026-12-21-auditoria-plan-v6.md` | Qué hay que corregir en la v7 (N-A a N-E, puntos 1 y 7) |
| `2026-12-21-auditoria-plan-v5.md` | Informe anterior; la v6 respondió a esto |

Mercado Pago por empresa y pago anticipado **no existen en el código**. Las fases del plan no están autorizadas: el dueño aprueba primero el diseño y después cada fase por separado, y cada fase pasa por un auditor independiente.

## Decisiones del dueño que la v7 tiene que respetar
- No romper nada. Las 629 pruebas originales no se tocan (son 646 con las de F0-pre).
- Todo es multiempresa: se configura por empresa y la sucursal puede pisarlo. Lo nuevo, apagado de fábrica.
- Pago anticipado (decisión del dueño, 2026-12-22): **prendido de fábrica en las empresas nuevas**; en la puesta en marcha el dueño puede elegir «pagar al final». Lo cambian el administrador de la empresa o el superadmin. Es la excepción a «lo nuevo, apagado de fábrica». Confirmado por el dueño: las empresas que ya existen siguen pagando al final hasta que lo activen. Hoy no hay pantalla de puesta en marcha: `createTenant` sólo da de alta la empresa.
- Sobre el pago anticipado: pagar **no** reemplaza la confirmación del mozo; tiene que poder exigirse igual.
- Los nombres de la mesa se siguen viendo de fábrica (ayudan a detectar infiltrados), con un interruptor para ocultarlos.
- Devoluciones por Mercado Pago apagadas por seguridad; se habilitan por empresa.
- La cuenta global de Mercado Pago no se usa sola para empresas nuevas.
