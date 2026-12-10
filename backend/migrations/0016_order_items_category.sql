-- Categoría del producto AL MOMENTO de la venta (KNOWN_ISSUES 5.7, aprobado
-- por el dueño 2026-12-10). Antes Analítica por categoría unía con la
-- categoría ACTUAL del producto: si se movía de categoría, las ventas viejas
-- se reclasificaban. Ahora cada ítem guarda la suya al agregarse al pedido
-- (mismo criterio que name_snapshot / unit_price).
--
-- Compatible con el código viejo: la columna admite NULL y el código viejo
-- simplemente no la escribe; Analítica usa COALESCE(oi.category_id,
-- p.category_id). Sin FK ni índice a propósito (las categorías se borran
-- lógicamente; la base es chica y Analítica ya filtra por pedido).
--
-- El relleno de los ítems existentes va aparte (0017), así si se corta a
-- mitad se puede volver a correr sin arreglos a mano.
-- ALGORITHM=INSTANT y al final de la tabla (sin AFTER): no copia la tabla
-- (la base es de 10 MB); si el servidor no lo soporta, falla enseguida sin
-- tocar nada en vez de reconstruirla.
ALTER TABLE order_items
  ADD COLUMN category_id BIGINT UNSIGNED NULL, ALGORITHM=INSTANT;
