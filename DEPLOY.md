# Poner el sistema en línea (y replicarlo desde cero)

Este tutorial sirve para dos cosas:
- **mantener la instalación actual**: base en Clever Cloud, backend en Render y frontend en Firebase;
- **armar una instalación nueva desde cero**, con cuentas propias.

Revisado contra el código el 2026-12-03. El mapa técnico completo está en [docs/SYSTEM_MAP.md](docs/SYSTEM_MAP.md).

> **Antes de replicar: ¿hace falta?** El sistema es **multiempresa**. Para sumar otro local o cliente **no** hace falta otra instalación: el superadmin crea una empresa nueva en *Admin → Empresas* y cada empresa ve sólo lo suyo.
> Montá una instalación aparte sólo si querés **datos y costos totalmente separados**, por ejemplo para un cliente grande que paga su propia base.

---

## Mapa de lo que vamos a armar

| Pieza | Proveedor | Plan | Qué guarda o sirve |
|---|---|---|---|
| Código | GitHub | gratis | El repositorio. Render publica desde acá |
| Base de datos | Clever Cloud (MySQL 8) | DEV gratis: **10 MB, 5 conexiones** | Todos los datos |
| Backend (API) | Render | Free (se duerme a los 15 min) | La carpeta `backend/`. Si no despierta (503 con `x-render-routing: hibernate-wake-error`, ej. falla de Render 2026-12-18), en el panel: Manual Deploy → Restart service; la página muestra «📡 No hay conexión» con «Reintentar» |
| Frontend (web) | Firebase Hosting | Spark gratis | La carpeta `frontend/` ya compilada |
| Login del personal | Firebase Authentication | Spark gratis | Usuarios y contraseñas del staff |
| Cobros online | MercadoPago | comisión por venta | Checkout y webhook |

Hay que seguir este orden, porque cada paso usa datos del anterior: **Firebase → Clever → Render → primer usuario → frontend → CORS → MercadoPago**.

Programas necesarios en la PC:
- Node.js 20 o más nuevo;
- Git;
- una terminal. En Windows sirve **Git Bash**, y los comandos de abajo están escritos para ella. En PowerShell las variables se ponen con `$env:NOMBRE="valor"; comando`.

---

## 1. Código en GitHub

- **Instalación existente:** ya está en GitHub y Render publica la rama `main` sola. **Nada que hacer.**
- **Instalación nueva:**
  1. Creá un repositorio vacío y privado en github.com/new, sin README.
  2. Desde la carpeta del proyecto:
     ```bash
     git remote set-url origin https://github.com/TU-USUARIO/TU-REPO.git   # o "git remote add origin …"
     git push -u origin main
     ```
  3. Instalá las dependencias una vez:
     ```bash
     npm run install:all
     ```

---

## 2. Firebase: login del personal y hosting

Se salta si usás el proyecto existente `restiapedidos`.

1. Entrá a console.firebase.google.com, tocá **Agregar proyecto**, ponele un nombre (por ejemplo `mi-local-pedidos`) y no hace falta activar Analytics.
2. En **Authentication → Comenzar → Método de acceso**, habilitá **Correo electrónico/contraseña**. Si querés, también **Google**.
3. En **Authentication → Configuración → Dominios autorizados**, agregá más adelante el dominio del hosting (paso 6). `localhost` ya viene incluido.
4. En **Configuración del proyecto (⚙) → General → Tus apps → Web (`</>`)**, registrá la app. Firebase te muestra un bloque `firebaseConfig`.
   - Copialo en los **tres** archivos de `frontend/src/environments/`: `environment.ts`, `environment.development.ts` y `environment.mobile.ts`.
   - Este bloque **no es secreto**: va al navegador.
5. En **Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada**, se descarga un JSON.
   - **Esto sí es secreto.** No lo subas a Git ni lo mandes por chat.
   - Guardalo como `backend/serviceAccountKey.json` para uso local; Git ya lo ignora.
   - En el paso 4 lo vas a pegar en Render.
6. En el archivo `.firebaserc` de la raíz, poné el id de tu proyecto en lugar de `restiapedidos`.

> El backend y el frontend **tienen que usar el mismo proyecto de Firebase**. Si no coinciden, todo el personal recibe 401 aunque la contraseña sea correcta.

---

## 3. Base de datos: Clever Cloud

### 3.1 Crear la base

Se salta si ya existe.

1. Entrá a console.clever-cloud.com y elegí **Create → an add-on → MySQL**.
2. Elegí el plan **DEV**, que es gratis. Cualquier región sirve.
3. En la pestaña **Information** del add-on aparecen Host, Port, Database, User y Password (este último con el botón *reveal*). Anotalos: son `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` y `DB_PASSWORD`.

> **Límites del plan gratis:**
> - **10 MB:** alcanzan para unos 900 pedidos. Antes de vender, pasá a un plan pago.
> - **5 conexiones en total**, contando el backend, tus migraciones y cualquier cliente MySQL abierto. Por eso el backend usa 3.

### 3.2 Crear las tablas (migraciones)

Las migraciones se corren **desde tu PC** apuntando a Clever. **No edites el `.env`**: pasá los datos en la misma línea del comando. Así no queda tu PC apuntando a producción por accidente.

```bash
cd backend
DB_HOST=xxxx-mysql.services.clever-cloud.com DB_PORT=3306 \
DB_USER=uxxxx DB_PASSWORD='la-clave' DB_NAME=bxxxx DB_CONNECTION_LIMIT=1 \
npm run migrate:status        # muestra lo que falta aplicar

DB_HOST=… DB_PORT=3306 DB_USER=… DB_PASSWORD='…' DB_NAME=… DB_CONNECTION_LIMIT=1 \
npm run migrate               # aplica lo pendiente, en orden
```

- Al final tiene que decir `N migración(es) aplicada(s)`. Si lo corrés de nuevo, dice que no hay nada pendiente.
- Si dice que **cambió el checksum** de una migración ya aplicada, **frená**: alguien editó un archivo viejo. Nunca se edita una migración aplicada; se crea una nueva.

> Las variables de la línea de comando tienen prioridad sobre el `.env`, porque `dotenv` no pisa lo que ya está definido.
> **Nunca corras `npm test` contra Clever ni con tu `.env`.** Los tests sólo se corren con `bash backend/scripts/test-local.sh`; ver `docs/TESTING_STRATEGY.md`.

---

## 4. Backend: Render

1. En dashboard.render.com, elegí **New → Blueprint** y conectá tu GitHub.
   - Elegí el repositorio. Render lee `render.yaml` y propone el servicio con:
     - carpeta raíz `backend`;
     - `npm install` / `npm start`;
     - health check `/health`;
     - autodeploy de `main`.
   - Si lo hacés a mano (**New → Web Service**), cargá esos mismos valores y elegí el plan **Free**.
2. En **Environment**, completá las variables:

   | Variable | Valor |
   |---|---|
   | `NODE_ENV` | `production` (ya viene en el blueprint) |
   | `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | los de Clever (paso 3.1) |
   | `DB_CONNECTION_LIMIT` | **`3`** (no más: Clever permite 5) |
   | `FIREBASE_SERVICE_ACCOUNT` | **el contenido completo** del JSON del paso 2.5, pegado tal cual. No uses `FIREBASE_SERVICE_ACCOUNT_PATH` en Render |
   | `SESSION_TOKEN_SECRET` | Render lo genera solo. Si no, un texto largo al azar |
   | `SESSION_TOKEN_TTL_HOURS` | `6` (cuánto dura el pase del cliente en la mesa; `render.yaml` trae 2) |
   | `COUNTRY_ALLOWLIST` | `AR` (sólo IPs argentinas en el QR y el menú público; vacío = sin filtro) |
   | `PUBLIC_BACKEND_URL` | vacío por ahora; se completa en el paso 4.4 |
   | `CORS_ORIGINS` | vacío por ahora; se completa en el paso 7 |
   | `API_KEY`, `TURNSTILE_SECRET` | vacíos (son opcionales) |
   | `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | vacíos hasta el paso 8 |
   | `IMAGE_STORAGE` + `CLOUDINARY_*` | opcional, fotos del menú: ver paso 8b |

3. Confirmá. Render instala, arranca y prueba `/health`. Te da una URL del estilo `https://tu-servicio.onrender.com`; la actual es `https://pedidoscafe.onrender.com`.
4. Volvé a **Environment** y cargá `PUBLIC_BACKEND_URL=https://tu-servicio.onrender.com`. Guardar hace un redeploy automático.
5. Para verificar, abrí en el navegador:
   - `https://tu-servicio.onrender.com/health`: tiene que responder `{"ok":true,…}`;
   - `https://tu-servicio.onrender.com/health/db`: tiene que responder `{"ok":true}`.

   Si `/health/db` falla, el problema está en los datos `DB_*`. El log de Render muestra `db_unreachable`.

> **Render Free se duerme** a los 15 minutos sin uso. La primera visita tarda entre 30 y 50 segundos en despertarlo, y mientras duerme no corren los procesos automáticos: liberar stock vencido, cerrar mesas, purgar eventos. Para usarlo con clientes reales conviene el plan **Starter**, que no duerme.

---

## 5. Primer usuario: el superadmin

La pantalla de login necesita un usuario que exista **en Firebase y en la base**.

1. En Firebase, entrá a **Authentication → Users → Agregar usuario**, cargá tu email y una contraseña, y copiá el **UID** que aparece en la lista.
2. Desde tu PC, apuntando a Clever igual que en el paso 3.2 y **sin** `NODE_ENV=production`:
   ```bash
   cd backend
   DB_HOST=… DB_PORT=3306 DB_USER=… DB_PASSWORD='…' DB_NAME=… DB_CONNECTION_LIMIT=1 \
   npm run seed -- --superadmin-uid EL_UID --superadmin-email tu@email.com
   ```
   Tiene que decir `superadmin listo`.
3. **Primera empresa con su dueño**, opcional. Primero creá el usuario del dueño en Firebase, como en el punto 1, y después:
   ```bash
   … npm run seed -- --tenant "Café Centro" --branch "Centro" --owner-uid UID_DUENO --owner-email dueno@email.com
   ```
   También podés crear la empresa desde *Admin → Empresas* y la sucursal desde *Sucursales*, ya entrando como superadmin.

> **Resto del personal** (mozos, cocina, caja): ya entrando como dueño, en *Admin → Usuarios* → "Invitar a una persona". El sistema crea la cuenta y te da un link para que esa persona elija su contraseña (copiar o mandar por WhatsApp).

---

## 6. Frontend: Firebase Hosting

1. En `frontend/src/environments/environment.ts`, poné en `backendUrl` la URL de Render (paso 4.3), sin barra al final. Hacé lo mismo en `environment.mobile.ts` si vas a usar la app Android.
2. Instalá la herramienta de Firebase y entrá con la **cuenta dueña del proyecto**:
   ```bash
   npx firebase-tools login            # o "login:add" si ya hay otra cuenta
   npx firebase-tools projects:list    # tu proyecto tiene que aparecer en la lista
   ```
   Si al publicar aparece `Failed to get Firebase project … permission`, la terminal está con **otra cuenta**. Solución: `npx firebase-tools login:use tu@email.com`.
3. Compilá y publicá desde la raíz del repositorio:
   ```bash
   npm --prefix frontend run build
   npx firebase-tools deploy --only hosting --project TU-PROYECTO
   ```
   `firebase.json` ya apunta a `frontend/dist/pedidoscofee/browser` y redirige todas las rutas a `index.html`.
4. Al terminar te muestra la URL: `https://TU-PROYECTO.web.app`. La actual es `https://restiapedidos.web.app`.
5. Agregá ese dominio en **Firebase → Authentication → Dominios autorizados**, para que funcione el login con Google.

---

## 7. Conectar frontend y backend (CORS)

En Render → **Environment**:

```
CORS_ORIGINS=https://TU-PROYECTO.web.app,https://TU-PROYECTO.firebaseapp.com,https://localhost
```

- Van separados por coma y sin espacios.
- `https://localhost` es el origen de la **app Android**. Si no usás la app, sacalo.
- Si falta este paso, la consola del navegador muestra `CORS: origen no permitido` y nada carga.

---

## 8. MercadoPago (cobro online)

1. En mercadopago.com.ar/developers, entrá a **Tus integraciones → Crear aplicación** (producto: *Checkout Pro*).
2. Copiá el **Access Token** a `MP_ACCESS_TOKEN` en Render:
   - **Credenciales de prueba** primero, para probar con tarjetas de test;
   - las **productivas**, recién para cobrar de verdad.
3. En **Webhooks → Configurar notificaciones**:
   - URL: `https://tu-servicio.onrender.com/webhooks/mercadopago`;
   - evento: **Pagos**;
   - guardá y copiá la **clave secreta** a `MP_WEBHOOK_SECRET` en Render.
4. Cada cobro manda además su propia dirección de aviso, armada con `PUBLIC_BACKEND_URL`. Sin esa variable los pagos **sólo** se confirman tocando "Verificar pago" en Caja.

5. **Habilitá tu empresa:** como superadmin, en **Empresas → Cobro online → Habilitar**. De fábrica ninguna cobra online, porque todo entra en la única cuenta de `MP_ACCESS_TOKEN`: habilitá solo la tuya. **Al publicar por primera vez este control (versión del 2026-12-26), hacelo apenas suba el backend**: hasta entonces nadie puede pagar desde el celular.

Sin `MP_ACCESS_TOKEN`, pagar online responde "MercadoPago no está configurado". El efectivo funciona igual.

> Las devoluciones están **congeladas** por decisión del dueño: no se usan ni se modifican.

---

## 8b. Fotos del menú (opcional)

Sin esto el menú funciona igual, sin fotos. Elegí UNO de los dos proveedores (se cambia cuando quieras con una variable; las fotos ya subidas siguen viéndose porque se guarda la URL completa).

**Cloudinary (gratis, sin tarjeta)**
1. Registrate en cloudinary.com (plan Free).
2. En *Settings → API Keys* copiá **Cloud name**, **API Key** y **API Secret**.
3. En Render → Environment:
   `IMAGE_STORAGE=cloudinary`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
   No hace falta crear "upload presets": el backend firma cada subida.

**Firebase Storage (requiere plan Blaze, con tarjeta)**
1. Firebase Console → pasá el proyecto a Blaze y poné una alerta de presupuesto (ej. 1 USD).
2. *Storage → Comenzar* (crea el bucket, ej. `restiapedidos.firebasestorage.app`).
3. En Render: `IMAGE_STORAGE=firebase`, `FIREBASE_STORAGE_BUCKET=<el bucket>`. Usa la misma cuenta de servicio del paso 2.5.

**Probar:** Menú → un producto → editar → *Agregar foto*. Si dice "La subida de fotos todavía no está configurada", falta alguna variable.

## 9. App Android (opcional, para el personal)

El cliente **no** necesita app: entra por el QR. La app es para mozos y encargados.

```bash
cd frontend
npm run android                 # build "mobile" + copia al proyecto Android
cd android && ./gradlew assembleDebug    # requiere Android SDK y JDK 21
```

- El APK queda en `frontend/android/app/build/outputs/apk/debug/app-debug.apk`. Se instala pasándolo al celular, sin pasar por Play Store.
- Requiere `https://localhost` en `CORS_ORIGINS` (paso 7).
- El detalle está en `FASE_APP_MOVIL.md`.

---

## 10. Prueba de punta a punta (checklist)

- [ ] `/health` y `/health/db` responden bien.
- [ ] Entrás a `https://TU-PROYECTO.web.app` con el superadmin.
- [ ] *Empresas*: existe la empresa. *Sucursales*: existe una sucursal.
- [ ] *Menú*: creás un menú, una categoría y dos productos con precio.
- [ ] *Mesas*: creás una mesa y abrís su QR.
- [ ] Desde un celular **con datos móviles**, escaneás el QR, ponés un nombre, pedís y confirmás.
- [ ] *Staff → Cocina*: aparece el ticket; lo avanzás hasta Entregado.
- [ ] *Cajas*: abrís una caja. *Caja*: cobrás la mesa en efectivo y la mesa queda saldada.
- [ ] Con credenciales de prueba de MP: pagás desde el celular y el pago se aprueba solo.
- [ ] *Analítica*: aparece la venta.

---

## 11. Día a día: actualizar sin romper

| Cambio | Cómo se publica |
|---|---|
| Backend | Merge a `main`, y Render publica solo en 2 a 4 minutos. Mirá el log del deploy y después `/health` |
| Frontend | `npm --prefix frontend run build` + `npx firebase-tools deploy --only hosting` (no es automático) |
| Migración nueva (`backend/migrations/0016_….sql`) | **Primero** correrla contra Clever (paso 3.2), **después** publicar el backend que la usa. La migración tiene que funcionar con el código viejo todavía corriendo |
| Migraciones 0016 y 0017 (categoría de cada venta, 2026-12-10) | 1) Backup y `SELECT VERSION();` (la 0016 usa `ALGORITHM=INSTANT`: si la versión no lo soporta falla enseguida sin tocar nada). 2) Correr **sólo la 0016** (columna nueva; el código viejo sigue andando). 3) Publicar el backend (el código nuevo **necesita** la columna: si se publica antes, no se pueden agregar ítems). 4) Correr la 0017 (relleno idempotente; también arregla lo cargado durante el deploy). Sin servicio y sin otros clientes MySQL abiertos (usa 1 de las 5 conexiones). Si la 0017 se corta, se vuelve a correr |
| Migración 0022 (archivar casos de Conciliación; **corrida el 2026-12-28, informado por el dueño**) | Tabla nueva, no toca datos. La etapa 1 (publicada) anda sin ella, sólo que no deja archivar. **La etapa 2 («Ya devolví la plata») la necesita: correrla ANTES de publicarla**; si no, no hay dónde anotar lo que sobró. Acá va **primero el backend y después la página** (la página usa una ruta nueva) |
| Migraciones 0019, 0020 y 0021 (el mozo confirma el primer pedido por QR; cada persona nueva; juntar mesas, 2026-12-21; **corridas 2026-12-21**) | Igual que la 0018 y en el mismo paso: correr de la 0018 a la 0021 contra Clever **antes** de publicar el backend (el código nuevo lee `orders.held_at` en todas las consultas de pedidos: sin la columna no anda nada de pedidos). Publicar primero el frontend. Probar: abrir una mesa con el QR, mandar un pedido, ver «¿Están sentados?» en Salón, confirmar y que llegue a cocina |
| Migración 0018 (tope de personas por mesa, 2026-12-18; **corrida 2026-12-21**) | 1) Backup y `SELECT VERSION();` (usa `ALGORITHM=INSTANT`). 2) Correr la 0018 contra Clever (columna nueva con NULL; el código viejo sigue andando). 3) Revisar «Lugares» de cada mesa en Mesas y QR. 4) Publicar **primero el frontend** (con el servidor viejo sólo muestra «de ?» en las personas; si el servidor sale antes, el comensal de una mesa llena ve un error y el mozo no tiene «+ Sumar 1 lugar»). 5) Publicar el backend (necesita la columna). 6) Probar: una mesa de 1 lugar, dos celulares |
| Variable nueva | Cargarla en Render antes de publicar el código que la lee |

**Volver atrás:**
- **Render:** en *Events* o *Deploys* hay un botón **Rollback** al deploy anterior.
- **Firebase:** en *Hosting → Historial de versiones* se restaura una versión anterior.
- **Base:** las migraciones no se deshacen solas. Hacé un backup antes de una migración riesgosa: en Clever, *Backups*, o con `mysqldump` usando los datos del paso 3.1.

**Antes de publicar cualquier cosa:** que pase la suite completa con `bash backend/scripts/test-local.sh` (necesita Docker Desktop) y que compile el frontend con `npm --prefix frontend run build`.

---

## 12. Problemas frecuentes

| Síntoma | Causa probable y solución |
|---|---|
| Todo da 401 al personal | El JSON de `FIREBASE_SERVICE_ACCOUNT` es de otro proyecto que el `firebaseConfig` del frontend, o el usuario no existe en `app_users` (paso 5) |
| "No tenés permiso" / pantalla de acceso denegado | El usuario no tiene rol en esa empresa |
| `CORS: origen no permitido` | Falta el dominio en `CORS_ORIGINS` (paso 7), o tiene espacios o una barra final |
| `Too many connections` | Hay más de 5 conexiones contando todo: bajá `DB_CONNECTION_LIMIT` y cerrá clientes MySQL abiertos |
| La primera carga tarda unos 40 s | Render Free se estaba despertando. Es normal en ese plan |
| El pago de MP no se aprueba solo | Falta `PUBLIC_BACKEND_URL` o el webhook (paso 8). Mientras tanto, "Verificar pago" en Caja |
| Errores al guardar / `The table is full` | La base de 10 MB se llenó: pasá a un plan pago de Clever |
| `Failed to get Firebase project` al publicar | La terminal está logueada con otra cuenta (paso 6.2) |
| El QR dice "Llamá al mozo" | La mesa quedó con una cuenta vieja sin cobrar: el mozo la cobra, la cierra o toca "Sigue ocupada" |

---

## 13. Secretos: dónde va cada cosa

| Secreto | Dónde vive | Nunca en |
|---|---|---|
| Datos de Clever (`DB_*`) | Render y tu gestor de contraseñas | Git, chats |
| JSON de cuenta de servicio de Firebase | Render (`FIREBASE_SERVICE_ACCOUNT`) y `backend/serviceAccountKey.json` local (ignorado por Git) | Git, chats |
| `SESSION_TOKEN_SECRET` | Render | Git |
| `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | Render | Git, frontend |
| `CLOUDINARY_API_SECRET` | Render | Git, frontend, chats |
| `firebaseConfig` web | `frontend/src/environments/*.ts` | — (es público, no es secreto) |

`.env` y `serviceAccountKey.json` están en `.gitignore`: **no los saques de ahí**.
