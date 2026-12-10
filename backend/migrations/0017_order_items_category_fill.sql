-- Relleno de order_items.category_id (columna de la 0016): los ítems
-- existentes toman la categoría que su producto tiene HOY (no hay forma de
-- saber la anterior). Idempotente: sólo toca los que siguen en NULL. No toca
-- importes ni nada más. Se corre DESPUÉS de publicar el backend que escribe
-- la columna, así también quedan bien los ítems cargados mientras se publicaba.
UPDATE order_items oi
  JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
   SET oi.category_id = p.category_id
 WHERE oi.category_id IS NULL;
