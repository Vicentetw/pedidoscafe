// Fotos del menú — utilidades del lado del navegador.
//
// shrinkImage: la foto de un celular pesa 4-12 MB. Acá se redibuja en un
// canvas a 1200 px de lado mayor y se exporta a WebP 80% (~80-200 KB).
// Efectos colaterales buscados: respeta la orientación de la cámara y
// descarta los metadatos (GPS, modelo de cámara), porque el canvas no los
// copia. Si el navegador no sabe exportar WebP (Safari viejo), cae a JPEG.
//
// thumbUrl: para listas. Con Cloudinary pide una versión chica y en el
// formato que mejor acepte cada celular (f_auto,q_auto). Con Firebase
// devuelve la misma URL (la foto ya viene liviana desde el celular).

export const MAX_SIDE = 1200;

export async function shrinkImage(file: File, maxSide = MAX_SIDE, quality = 0.8): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Ese archivo no es una foto.');
  const src = await loadBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Este navegador no puede procesar la foto.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src as CanvasImageSource, 0, 0, w, h);
  if ('close' in src && typeof src.close === 'function') src.close();

  const webp = await toBlob(canvas, 'image/webp', quality);
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(canvas, 'image/jpeg', quality);
  if (!jpeg) throw new Error('No se pudo procesar la foto.');
  return jpeg;
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* cae al <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('No se pudo leer la foto. Probá con otra (JPG o PNG).');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

/** Proporción de las fotos del menú: lo que se recorta es lo que se ve en todos lados. */
export const PHOTO_ASPECT = 4 / 3;

/**
 * URL de una versión chica (para listas). w/h en px CSS; pide el doble para
 * pantallas retina. Con Firebase devuelve la misma URL.
 */
export function thumbUrl(url: string | null | undefined, w: number, h = Math.round(w / PHOTO_ASPECT)): string | null {
  if (!url) return null;
  const marker = '/image/upload/';
  const i = url.indexOf(marker);
  if (url.startsWith('https://res.cloudinary.com/') && i > 0) {
    const tw = Math.round(w * 2), th = Math.round(h * 2);
    return url.slice(0, i + marker.length) + `f_auto,q_auto,c_fill,w_${tw},h_${th}/` + url.slice(i + marker.length);
  }
  return url;
}

/** Lee la foto respetando la orientación de la cámara, achicada a maxSide (para editar sin gastar memoria). */
export async function loadOriented(file: File, maxSide = 2400): Promise<HTMLCanvasElement> {
  if (!file.type.startsWith('image/')) throw new Error('Ese archivo no es una foto.');
  const src = await loadBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * scale));
  c.height = Math.max(1, Math.round(src.height * scale));
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Este navegador no puede procesar la foto.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src as CanvasImageSource, 0, 0, c.width, c.height);
  if ('close' in src && typeof src.close === 'function') src.close();
  return c;
}

/** Gira 90° a la derecha. */
export function rotate90(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.height; c.height = src.width;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return c;
}

/** Recorta (sx,sy,sw,sh del original) a outW×outH y exporta WebP 80% (o JPEG si el navegador no sabe WebP). */
export async function cropToBlob(
  src: HTMLCanvasElement, sx: number, sy: number, sw: number, sh: number,
  outW = 1200, outH = Math.round(outW / PHOTO_ASPECT), quality = 0.8,
): Promise<Blob> {
  const k = Math.min(1, sw / outW); // no agrandar fotos chicas
  const w = Math.max(1, Math.round(outW * (k < 1 ? k : 1)));
  const h = Math.max(1, Math.round(outH * (k < 1 ? k : 1)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Este navegador no puede procesar la foto.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const webp = await toBlob(c, 'image/webp', quality);
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(c, 'image/jpeg', quality);
  if (!jpeg) throw new Error('No se pudo procesar la foto.');
  return jpeg;
}

/** Fondo para cuando la foto achicada no llena el marco. */
export type PhotoBackground = 'white' | 'black' | 'blur';

/**
 * Dibuja la foto en un marco W×H (px lógicos): esquina en (x,y) y escala s.
 * Si la foto no cubre el marco, rellena con el fondo elegido. Lo usan la
 * vista previa del editor y la foto final, así lo que se ve es lo que sale.
 */
export function drawFramed(
  ctx: CanvasRenderingContext2D, src: HTMLCanvasElement,
  x: number, y: number, s: number, W: number, H: number, bg: PhotoBackground,
) {
  const iw = src.width * s, ih = src.height * s;
  const covers = x <= 0.5 && y <= 0.5 && x + iw >= W - 0.5 && y + ih >= H - 0.5;
  if (!covers) {
    if (bg === 'blur') {
      // la misma foto, llenando el marco y desenfocada (Safari viejo sin
      // ctx.filter: queda sin desenfocar, pero oscurecida)
      const cs = Math.max(W / src.width, H / src.height) * 1.1;
      const cw = src.width * cs, ch = src.height * cs;
      ctx.save();
      ctx.filter = `blur(${Math.round(Math.max(W, H) / 40)}px)`;
      ctx.drawImage(src, (W - cw) / 2, (H - ch) / 2, cw, ch);
      ctx.restore();
      ctx.fillStyle = 'rgba(0,0,0,.18)';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = bg === 'black' ? '#000' : '#fff';
      ctx.fillRect(0, 0, W, H);
    }
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, x, y, iw, ih);
}

/** Exporta lo que se ve en el marco a outW×(outW/aspecto), WebP 80% (o JPEG). No agranda fotos chicas. */
export async function framedToBlob(
  src: HTMLCanvasElement, x: number, y: number, s: number, W: number, H: number, bg: PhotoBackground,
  outW = 1200, quality = 0.8,
): Promise<Blob> {
  // resolución útil: la de la foto dentro del marco (no inventar píxeles)
  const native = W / s;
  const w = Math.max(1, Math.round(Math.min(outW, native)));
  const h = Math.max(1, Math.round(w * (H / W)));
  const k = w / W;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Este navegador no puede procesar la foto.');
  drawFramed(ctx, src, x * k, y * k, s * k, w, h, bg);
  const webp = await toBlob(c, 'image/webp', quality);
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(c, 'image/jpeg', quality);
  if (!jpeg) throw new Error('No se pudo procesar la foto.');
  return jpeg;
}
