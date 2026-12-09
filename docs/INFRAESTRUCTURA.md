# Infraestructura: hoy y para producción

Para: el dueño y quien haga la migración a planes pagos. Escrito el 2026-12-09.

**Decisión del dueño (2026-12-09):** hasta que el sistema esté terminado y listo para vender, se sigue con los planes gratis actuales. No se contrata nada ni se migra la base sin su autorización. Mientras tanto, el sistema se mantiene preparado para que pasar a planes pagos sea un cambio de configuración, no de código.

---

## 1. Qué hay hoy (desarrollo y pruebas)

| Pieza | Servicio | Plan | Límites que importan |
|---|---|---|---|
| Servidor (backend) | Render | Gratis (`render.yaml`: `plan: free`) | Se duerme a los 15 min sin uso; una sola instancia |
| Base | Clever Cloud MySQL 8 | DEV gratis | 10 MB, 5 conexiones, **sin backups automáticos** |
| Pantallas | Firebase Hosting | Gratis | Alcanza |
| Login del personal | Firebase Auth | Gratis | Alcanza |
| Fotos | Cloudinary | Gratis | Alcanza para pocos locales |

---

## 2. Requisitos para producción (cuando se comercialice)

| Pieza | Mínimo para el primer cliente | Para 10 a 50 locales |
|---|---|---|
| Servidor | Render Starter (0,5 CPU, 512 MB), sin dormir | Render Standard (1 CPU, 2 GB) |
| Base | MySQL **8.x administrado** con backups diarios automáticos, 10 GB de disco, ≥ 10 conexiones | 25–50 GB; ver tamaño abajo |
| Entorno de prueba (staging) | Recomendado: copia del servidor y base chica | Obligatorio |
| Monitoreo | Un chequeo de `GET /health/db` cada 5 min con aviso | Ídem |

Tamaño medido (2026-11): unos 6 KB por pedido (con cocina y cobro). Un local con 100 pedidos por día ocupa ~18 MB por mes; con 300, ~54 MB. 10 locales: 2–6 GB por año; 50: 11–32 GB; 100: 22–65 GB. Las fotos no van a la base.

Precios orientativos (fines de 2026, verificar al contratar): Render Starter ~USD 7, Standard ~USD 25; MySQL administrado desde ~USD 15 (DigitalOcean 1 GB) o desde ~€ 5 (Clever Cloud pago). Piloto: ~USD 20–35 por mes.

**Ojo con la versión de MySQL:** varios proveedores pasan de 8.0 a 8.4 desde fines de octubre de 2026. Antes de elegir, correr la suite contra MySQL 8.4 (cambiar la imagen en `backend/scripts/test-local.sh` en una prueba aparte).

---

## 3. Configuración: separada por entorno y por variables

Verificado el 2026-12-09:

- **Backend:** toda conexión y credencial sale de variables de entorno (`backend/src/config.js`): base (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_CONNECTION_LIMIT`), Firebase, Mercado Pago, Cloudinary, secreto del pase del comensal. No hay hosts ni claves escritos en el código. Lista completa y defaults: `SYSTEM_MAP.md` §11.
- En local se leen del `.env` de la raíz (no se commitea: `.gitignore` excluye `.env`, `.env.*` y `serviceAccountKey.json`); en producción, del panel de Render (`render.yaml` declara cuáles).
- **Pruebas:** `backend/scripts/test-local.sh` arma su propia base descartable en Docker y se corta si detecta otra base. Nunca usa el `.env` real.
- **Frontend:** `frontend/src/environments/` tiene `environment.ts` (producción), `environment.development.ts` (local) y `environment.mobile.ts` (APK). La URL del backend se elige al compilar.

**Para cambiar de base o de servidor alcanza con cambiar variables:** las `DB_*` en Render (y `PUBLIC_BACKEND_URL` / `CORS_ORIGINS` si cambia el dominio). No hay que tocar código.

### Puntos a corregir antes de comercializar (anotados, no cambiados)

1. **Desarrollo y producción comparten el proyecto de Firebase `restiapedidos`** (`environment.development.ts` apunta al mismo): un login de prueba en local es un usuario real de producción. Propuesta: un proyecto Firebase aparte para desarrollo (gratis). Es configuración, no arquitectura.
2. **`SESSION_TOKEN_SECRET` tiene un valor por defecto inseguro** (`config.js`) y el arranque no lo exige en producción. En Render se genera solo (`generateValue: true`), así que hoy no hay problema; propuesta: que el servidor no arranque en `production` sin ese valor.
3. **`SESSION_TOKEN_TTL_HOURS = 2` en `render.yaml`** contra 6 del código (R6). Revisar en el panel de Render.
4. **`DB_CONNECTION_LIMIT = 3`** está pensado para el tope de 5 del plan gratis. Con una base paga, subirlo (por ejemplo a 10). Sólo es una variable.

### Lo que depende del plan gratis (y cómo se resuelve sin reescribir)

| Dependencia | Dónde | Al pasar a pago |
|---|---|---|
| Tope de 5 conexiones | `DB_CONNECTION_LIMIT=3` en `render.yaml` | Cambiar la variable |
| 10 MB de base | Purga de `domain_events` a los 7 días (`jobs/purgeDomainEvents.js`) | Se mantiene igual; además conviene purgar `audit_log` y `order_events` viejos (LANZAMIENTO B4) |
| Servidor que se duerme | Las tareas automáticas corren dentro del proceso | Con plan pago no duerme; nada que cambiar |
| Una sola instancia | Avisos en vivo, límite por minuto y llamados al mozo en memoria | Alcanza hasta unos 50 locales con una máquina más grande. Para dos o más instancias: pasarlos a la base o a Redis (LANZAMIENTO B5) |

Ninguna parte del código está escrita para el plan gratis en sí: los límites se manejan con variables.

---

## 4. Copias de seguridad y restauración

El plan gratis de Clever Cloud **no tiene backups automáticos**. Mientras se siga en él, la copia se hace a mano. La base actual pesa menos de 10 MB: tarda segundos.

### Hacer una copia (sin cortar el servicio)

Con los datos de la base (Clever → la base → *Information*; nunca pegarlos en el chat ni en el repositorio):

```bash
mysqldump --single-transaction --routines --triggers --no-tablespaces \
  -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" \
  > backup-$(date +%Y%m%d-%H%M).sql
```

`--single-transaction` toma una foto consistente sin bloquear los pedidos. Guardar el archivo fuera del repositorio (tiene datos de clientes).

### Probar que la copia se puede restaurar (en local, nunca sobre producción)

```bash
docker run -d --name restore-test -e MYSQL_ROOT_PASSWORD=x -e MYSQL_DATABASE=restore -p 127.0.0.1:33999:3306 mysql:8
# esperar unos segundos a que arranque
mysql -h 127.0.0.1 -P 33999 -u root -px restore < backup-AAAAMMDD-HHMM.sql
mysql -h 127.0.0.1 -P 33999 -u root -px restore -e "SELECT filename FROM schema_migrations ORDER BY filename; SELECT COUNT(*) FROM orders; SELECT COUNT(*) FROM payments;"
docker rm -f restore-test
```

Una copia que nunca se restauró no cuenta como copia.

### Frecuencia recomendada mientras no haya clientes

Antes de cada migración nueva (`DEPLOY.md` §11) y una vez por semana. Con clientes reales: backups automáticos diarios del proveedor pago y una restauración de prueba por mes.

---

## 5. Migración futura a planes pagos (procedimiento, no ejecutar sin autorización)

1. Contratar la base nueva (MySQL 8.x) y el plan del servidor.
2. Correr la suite completa contra esa versión de MySQL en local.
3. Copia de la base actual (sección 4) y restaurarla en la nueva; comparar cantidad de filas por tabla y `schema_migrations`.
4. Probar con un servidor de staging apuntando a la base nueva: pedido, cocina, cobro en efectivo, Mercado Pago (sandbox) y cierre de caja.
5. En un horario sin uso: copia final, restaurar, cambiar las `DB_*` (y `DB_CONNECTION_LIMIT`) en Render, prueba rápida.
6. Dejar la base vieja dos semanas sin borrar. **Volver atrás = poner las variables viejas.**
7. Activar los backups automáticos del proveedor y hacer una restauración de prueba.

---

## 6. Antes de cualquier publicación (regla del dueño, 2026-12-09)

1. `git status` y lista de todos los cambios pendientes.
2. Suite completa con `test-local.sh` y otra vez con `DB_CONNECTION_LIMIT=1`.
3. Capturas de las pantallas tocadas (celular y computadora) y de las que comparten datos con ellas.
4. Verificar pedidos, comandas, cobros y cierre de caja (tests de esas zonas + prueba manual).
5. Plan para volver atrás: revertir el commit en `main` (Render vuelve a publicar solo) y volver a la versión anterior en Firebase Hosting; si hubo migración, tener la copia de la base del paso 4.
6. Confirmar que no se tocó la base de producción.
7. Publicar **sólo con la autorización expresa del dueño**.
