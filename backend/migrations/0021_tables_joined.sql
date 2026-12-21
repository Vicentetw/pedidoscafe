-- Juntar mesas (pedido del dueño 2026-12-18, aprobado 2026-12-21): la mesa
-- juntada apunta a la cuenta de la mesa principal; su QR entra a esa cuenta y
-- sus lugares se suman. La unión sólo vale mientras esa cuenta está abierta:
-- al cerrarse, la mesa queda libre sin que ningún camino de cierre tenga que
-- limpiarla (se limpia sola la próxima vez que se usa).
--
-- Compatible con el código viejo: columna nueva con NULL. ALGORITHM=INSTANT.
ALTER TABLE tables
  ADD COLUMN joined_to_session_id BIGINT UNSIGNED NULL, ALGORITHM=INSTANT;
