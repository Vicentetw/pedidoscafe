-- Tope de personas por QR para la mesa abierta (KNOWN_ISSUES 5.31 #1,
-- aprobado por el dueño 2026-12-18). NULL = usa tables.seats («Lugares»).
-- El mozo lo cambia sólo para esta cuenta («Personas para hoy: 15»); al
-- liberar la mesa, la cuenta nueva vuelve a NULL.
--
-- Compatible con el código viejo: admite NULL y el código viejo no la lee
-- ni la escribe. ALGORITHM=INSTANT y al final de la tabla: no copia la tabla;
-- si el servidor no lo soporta, falla enseguida sin tocar nada.
ALTER TABLE table_sessions
  ADD COLUMN max_people TINYINT UNSIGNED NULL, ALGORITHM=INSTANT;
