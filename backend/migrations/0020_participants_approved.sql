-- Nivel «Confirmar cada persona nueva» (5.31 #3, pedido del dueño
-- 2026-12-21): quién estaba en la mesa cuando el mozo la confirmó. Esas
-- personas piden directo; las que se suman después esperan al mozo con su
-- primer pedido. Se marca en la misma transacción que la confirmación (la
-- hora sola no alcanza: tiene precisión de segundos).
--
-- Compatible con el código viejo: columna nueva con NULL. ALGORITHM=INSTANT.
ALTER TABLE session_participants
  ADD COLUMN approved_at TIMESTAMP NULL, ALGORITHM=INSTANT;
