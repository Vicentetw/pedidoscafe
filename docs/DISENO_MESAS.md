# Diseño: distribución de las mesas (Salón y «Mesas y QR»)

Propuesta del 2026-12-17, pedida por el dueño: «algo gráfico, intuitivo, también vistas de lista». **Sin implementar.** Revisión del agente ux-ui sobre el código de esa fecha.

## Datos que ya existen

- **Tabla `tables`** (migración 0004). Tiene `code`, `name`, `seats`, `status`, `current_session_id`, `qr_token` y **ya tiene `zone`** (VARCHAR 40).
  - `PATCH /api/tables/:id` acepta `name`, `seats` y `zone`.
  - Ninguna pantalla permite cargar la zona.
- **`GET /api/tables`**: todas las mesas, con el permiso `tables:view`.
- **`GET /api/tables/sessions/open`**: por cada mesa abierta trae:
  - `status`, `total_amount`, `paid_amount`;
  - `waiter_name`, `participant_count`;
  - `ready_count`, `idle_minutes`;
  - `stale`, `waiter_call` (con `newGuest`) y `bill_request` (con `ackAt`).
- **Falta, sin migración:** cuántos borradores hay por mesa, para mostrar el estado «✏️ Pidiendo». Es una subconsulta en `listOpenSessions`.
- **Falta, con migración:** la posición en el plano.
- El color de «pide la cuenta» sale de `bill_request`, no de `status`, porque `BILL_REQUESTED` puede aparecer sin pedido real (T4).

## Dónde guardar el plano

- **Opción A (recomendada).** Una migración con columnas chicas en `tables`:
  - `layout_x` y `layout_y`: celda de la grilla, SMALLINT;
  - `layout_w` y `layout_h`: TINYINT;
  - `shape`: TINYINT (cuadrada, redonda, larga o banqueta);
  - `rotation`: TINYINT.

  Ocupan unos 8 bytes por mesa y viajan con `GET /api/tables`. **Necesita la autorización del dueño.**
- **Opción B (sin migración).** Guardar `tables.layout` en JSON en los ajustes. Tiene tres problemas:
  - el mozo no tiene `settings:view`;
  - cada guardado escribe el plano entero en la auditoría;
  - quedan restos de las mesas borradas.
- **Cuidar la base de 10 MB:**
  - guardar solo con «💾 Guardar plano», nunca mientras se arrastra;
  - sin foto del local de fondo: las mesas se dibujan con CSS o SVG.

## Estados

Cada mesa muestra **un color**, el del estado más urgente que tenga. Los demás estados aparecen como íconos. Nunca se usa solo el color: siempre va ícono y palabra.

| # | Estado | Ícono y palabra | Color |
|---|---|---|---|
| 1 | Te llama, o hay un cliente nuevo esperando | 🙋 Te llama | Naranja que late suave |
| 2 | Cuenta colgada | ⚠ Colgada | Rojo |
| 3 | Pide la cuenta (sin atender) | 🧾 Cuenta | Violeta |
| 4 | Listo para llevar | 🍽️ 2 listos | Verde intenso |
| 5 | Pidiendo (borradores) | ✏️ Pidiendo | Celeste |
| 6 | En cocina o comiendo | 🍳 | Ámbar suave |
| 7 | Pagada, falta liberar | ✅ Pagada | Verde apagado |
| 8 | Ocupada sin pedidos | 👥 3 | Gris cálido |
| 9 | Reservada | R | Gris con rayas |
| 10 | Libre | (nada) | Contorno punteado |

La leyenda va plegada al pie: «¿Qué significan los colores? ▾».

## Tres vistas

Se cambia de vista con un selector arriba: `▦ Tarjetas │ 🗺 Plano │ ☰ Lista`. Cada dispositivo recuerda la última elegida.

### Tarjetas (la que ve el mozo por defecto; no necesita migración)

```
┌──────────────────────────────────────┐
│ Salón          ▦ Tarjetas│🗺│☰   (?) │
│ [Adentro] [Vereda] [Barra] [Todas]   │
├──────────────────────────────────────┤
│ NECESITAN ALGO                       │
│ ┏━━━━━━━━━━┓┏━━━━━━━━━━┓┏━━━━━━━━━━┓ │
│ ┃ 4        ┃┃ 7        ┃┃ 12       ┃ │
│ ┃🙋 Te llama┃┃🍽️ 2 listos┃┃🧾 Cuenta  ┃ │
│ ┗━━━━━━━━━━┛┗━━━━━━━━━━┛┗━━━━━━━━━━┛ │
│ ADENTRO                              │
│ ┌──────────┐┌──────────┐┌ ─ ─ ─ ─ ─┐ │
│ │ 1  🍳    ││ 2 ✅Pagada││ 3  libre │ │
│ │ 👥3 Juan ││ Liberar ›││ + Abrir  │ │
│ └──────────┘└──────────┘└ ─ ─ ─ ─ ─┘ │
└──────────────────────────────────────┘
```

- Al tocar una mesa **libre** aparece «¿Abrir Mesa 3?» y de ahí se pasa a cargar el pedido.
- Al tocar una mesa **ocupada** se abre una hoja desde abajo:

```
┌──────────────────────────────────────┐
│ Mesa 7 · Adentro · mozo Juan     ✕   │
│ 🍽️ 2 platos listos para llevar       │
│ [      👍 Ya los llevo         ]     │  ← lo que toca hacer
│ Falta cobrar   $ 14.500              │
│ ▸ Qué pidió cada uno (3 personas)    │
│ [+ Nuevo pedido]  [💳 Cobrar]        │
│ Más ▾  (QR · Cambiar de mesa · …)    │
└──────────────────────────────────────┘
```

### Lista (para locales con muchas mesas, lectores de pantalla y el dueño en la compu)

```
│ ●  Mesa 4   🙋 Te llama (2 min)    3 pers.  Juan   $ 8.400  › │
│ ●  Mesa 7   🍽️ 2 listos            2 pers.  Juan   $ 6.100  › │
│ ●  Mesa 12  🧾 Pide la cuenta      4 pers.  Marta  $14.500  › │
│ ○  Mesa 2   ✅ Pagada – liberar     2 pers.  Marta  $     0  › │
│ ▸ 12 mesas libres                                             │
```

- Ordenada por urgencia.
- Las mesas libres van plegadas al final.
- En el celular cada fila ocupa dos renglones.

### Plano (necesita la migración de la opción A)

```
┌ Salón ──────────── ▦ │ 🗺 Plano │ ☰ ──── [✏️ Editar plano] ┐
│ [Adentro] [Vereda] [Barra]                                 │
│  ┏━━━━┓    ┌────┐    ╭────╮          ┏━━━━━━━━━━━━┓        │
│  ┃ 1  ┃    │ 2  │    │ 3  │          ┃    12      ┃        │
│  ┃🍳  ┃    │✅  │    ╰────╯ libre    ┃ 🧾 Cuenta  ┃        │
│  ┗━━━━┛    └────┘                    ┗━━━━━━━━━━━━┛        │
│  ╭────╮    ┏━━━━┓                                           │
│  │ 5  │    ┃ 7  ┃ ←(late)                                   │
│  ╰────╯    ┃🍽️2 ┃                                           │
└─────────────────────────────────────────────────────────────┘
```

- **Formas:** cuadrada, redonda, larga (6 lugares o más) y banqueta para la barra.
- **Grilla de celdas** (por ejemplo, 12 columnas por zona), así el plano se ve igual en el celular y en la compu.
- **Zonas:** cada zona es una pestaña.
- **Celular:** si una mesa quedara de menos de 48 px, esa zona se muestra en tarjetas y se avisa al usuario. Nunca hay desplazamiento horizontal.

#### Cómo se arma el plano (en «Mesas y QR»)

1. La primera vez las mesas aparecen acomodadas solas, por zona y por código: el plano nunca está vacío.
2. **En la compu:** se arrastran las mesas y quedan pegadas a la grilla.
3. **En el celular:** se toca la mesa, después la celda donde va, y se ajusta con las flechas ◀ ▲ ▼ ▶.
4. Al tocar una mesa se abre un panel con:
   - forma;
   - tamaño;
   - zona («+ Nueva zona»);
   - girar 90°;
   - lugares.
5. Abajo quedan tres botones: «Deshacer», «Volver a como estaba» y «💾 Guardar plano».
6. Una mesa nueva queda en «Sin ubicar» hasta que la ponen en el plano.

## Vista por defecto

| Quién | Vista |
|---|---|
| Mozo, celular | Tarjetas, con «Necesitan algo» arriba |
| Mozo, tablet | Plano, si está armado; si no, Tarjetas |
| Dueño, compu | Plano, si está armado; si no, Tarjetas |
| Dueño, celular | Tarjetas |
| Más de 40 mesas o lector de pantalla | Lista |

## Orden de construcción

1. **Tarjetas y lista mejorada en Salón** (sin migración ni backend):
   - se cruzan `GET /api/tables` y `sessions/open` en la pantalla;
   - se agregan el campo **Zona** y la edición de la mesa en «Mesas y QR»;
   - los nombres quedan unificados: «Salón» para trabajar y «Mesas y QR» para configurar.
2. **«✏️ Pidiendo»:** subconsulta de borradores en el backend, con su prueba.
3. **Plano:** con la migración autorizada, primero solo para ver y después el editor.
