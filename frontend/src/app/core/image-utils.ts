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

/** URL de una versión cuadrada chica (para listas). size en px CSS; pide el doble para pantallas retina. */
export function thumbUrl(url: string | null | undefined, size: number): string | null {
  if (!url) return null;
  const marker = '/image/upload/';
  const i = url.indexOf(marker);
  if (url.startsWith('https://res.cloudinary.com/') && i > 0) {
    const px = Math.round(size * 2);
    return url.slice(0, i + marker.length) + `f_auto,q_auto,c_fill,w_${px},h_${px}/` + url.slice(i + marker.length);
  }
  return url;
}
