// Códigos automáticos de menú, categoría y producto (2026-12-09).
// "Cafetería Especial" → "cafeteria-especial"; si ya existe (aunque esté
// borrado: el UNIQUE de la base lo cuenta), "cafeteria-especial-2", etc.
function slugify(name, fallback) {
  const s = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return s || fallback;
}

function firstFree(base, taken) {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const c = `${base}-${i}`;
    if (!taken.has(c)) return c;
  }
}

module.exports = { slugify, firstFree };
