# pedidoscofee — instrucciones para agentes

Antes de cualquier cambio leé, en este orden:
0. `docs/SYSTEM_MAP.md` (mapa completo del sistema: módulos, rutas, tablas, flujos, settings, env, jobs)
1. `docs/AGENT_HANDOFF.md` (estado actual, qué ya está hecho, qué falta y próxima tarea; los planes, en `docs/planes/`)
2. `docs/KNOWN_ISSUES.md`
3. `docs/CRITICAL_FUNCTIONS.md`
4. Lo demás de `docs/` según lo que vayas a tocar.

Contrastá la documentación con el código y `git status`/`git log` antes de confiar en ella.

## Reglas
- `main` se despliega solo en Render (producción). No hacer commit/push a `main` sin pedido explícito.
- No tocar producción ni datos reales. No correr tests con el `.env` real: crean usuarios en Firebase `restiapedidos` (producción). Ver `docs/TESTING_STRATEGY.md`.
- Una falla por vez: reproducir con test que falle → causa raíz → propuesta → cambio mínimo → suite completa → informe. Esperar autorización entre fallas.
- Sin refactors no pedidos. Todo comportamiento existente es contrato.
- Toda pantalla lleva tutorial: al crear o cambiar una, actualizá su texto en `frontend/src/app/core/help/tutorials.ts` en el mismo cambio.
- Al terminar: actualizar `docs/CHANGELOG.md`, `docs/KNOWN_ISSUES.md`, `docs/AGENT_HANDOFF.md` y la sección que corresponda de `docs/SYSTEM_MAP.md` (ver su §14). Si cambia algo del despliegue, también `DEPLOY.md`.

## Reglas permanentes
- No tocar el motor de dinero (totales, cobros, propinas, caja, reembolsos, stock) sin autorización expresa. Reembolsos congelados.
- Sin migraciones ni cambios en datos reales sin autorización.
- Sin commit, publicación ni despliegue sin el "sí" expreso del dueño.
- Nunca borrar ni desactivar pruebas para que un cambio pase.
- Antes de cada cambio: listar archivos, APIs, tablas y módulos afectados.
- Separar hechos comprobados de hipótesis.
- Toda auditoría informa: hallazgo, severidad, evidencia y recomendación.

## Agentes (.claude/agents/)
- arquitecto (antes de cambiar), auditor y seguridad (después de cambiar), qa (pruebas).
- Solo cuando el dueño los pide: arquitecto-negocio (diseña lógica de negocio y transacciones) y auditor-pagos (audita cobros, caja y devoluciones). Si pide los dos: primero el arquitecto, después el auditor.
- Auditor y seguridad son independientes de quien programa: se les pasa solo el cambio, no las conclusiones.
- Ningún agente auditor modifica archivos.
