-- Confirmación del mozo para el primer pedido de una mesa abierta por QR
-- (KNOWN_ISSUES 5.31 #3, opción 1 elegida por el dueño 2026-12-19).
--
-- orders.held_at: el comensal mandó el pedido, pero la cuenta todavía no la
--   confirmó el mozo. El pedido sigue como borrador (status DRAFT): no va a
--   cocina, no reserva stock y no entra en el cobro. NULL = no retenido.
-- table_sessions.confirmed_at / confirmed_by: cuándo y quién confirmó que
--   los clientes están en la mesa (el rechazo cierra la cuenta y queda en
--   audit_log y close_reason).
--
-- Compatible con el código viejo: columnas nuevas con NULL que el código
-- viejo no lee ni escribe. ALGORITHM=INSTANT y al final de cada tabla: no
-- copia las tablas; si el servidor no lo soporta, falla enseguida.
ALTER TABLE orders
  ADD COLUMN held_at TIMESTAMP NULL, ALGORITHM=INSTANT;
ALTER TABLE table_sessions
  ADD COLUMN confirmed_at TIMESTAMP NULL,
  ADD COLUMN confirmed_by BIGINT UNSIGNED NULL, ALGORITHM=INSTANT;
