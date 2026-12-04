// Almacenamiento de fotos de productos. Dos proveedores intercambiables,
// elegidos por IMAGE_STORAGE (cloudinary | firebase). Sin SDKs extra:
// Cloudinary va por su API REST firmada (fetch + FormData de Node 20) y
// Firebase Storage por firebase-admin, que ya está.
//
// La foto PASA POR EL BACKEND (no se sube directo desde el navegador) para
// que el servidor controle tamaño y tipo, y para que el API Secret de
// Cloudinary nunca salga del servidor. Llega ya achicada por el navegador
// (~100 KB), así que el costo de pasar por Render es despreciable.
//
// Todo archivo se guarda bajo  pedidoscofee/t<tenantId>/  — así, al borrar
// la foto vieja, sólo se borra algo que sea NUESTRO y de ESA empresa
// (si alguien puso a mano una URL ajena en imageUrl, no se toca).
const crypto = require('crypto');
const { config } = require('../../config');
const { DomainError } = require('../../errors');
const { logger } = require('../../logger');

const ROOT = 'pedidoscofee';
const MAX_BYTES = 2 * 1024 * 1024;
const prefixFor = (tenantId) => `${ROOT}/t${tenantId}/`;

// Tipo real por "magic bytes" — no confiamos en el Content-Type.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

// ---------------------------------------------------------------- Cloudinary
function cloudinarySign(params, secret) {
  const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  return crypto.createHash('sha1').update(toSign + secret).digest('hex');
}

const cloudinaryDriver = {
  name: 'cloudinary',
  ready() {
    const c = config.images.cloudinary;
    return !!(c.cloudName && c.apiKey && c.apiSecret);
  },
  async put(key, buf, type) {
    const c = config.images.cloudinary;
    const params = { public_id: key, timestamp: Math.floor(Date.now() / 1000) };
    const form = new FormData();
    form.append('file', new Blob([buf], { type: type.mime }), `foto.${type.ext}`);
    form.append('api_key', c.apiKey);
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('signature', cloudinarySign(params, c.apiSecret));
    const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(c.cloudName)}/image/upload`, { method: 'POST', body: form });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.secure_url) {
      logger.error('cloudinary_upload_failed', { status: res.status, msg: body?.error?.message });
      throw new DomainError('No se pudo guardar la foto. Probá de nuevo en un momento.', { status: 502, code: 'IMAGE_UPLOAD_FAILED' });
    }
    return body.secure_url;
  },
  // https://res.cloudinary.com/<cloud>/image/upload/v123/pedidoscofee/t1/p2-x.webp → pedidoscofee/t1/p2-x
  keyFromUrl(url) {
    const c = config.images.cloudinary;
    const m = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/image\/upload\/(?:[^/]*\/)*?(?:v\d+\/)?(pedidoscofee\/.+)\.[a-z0-9]+$/i.exec(url || '');
    return m && m[1] === c.cloudName ? m[2] : null;
  },
  async remove(key) {
    const c = config.images.cloudinary;
    const params = { public_id: key, timestamp: Math.floor(Date.now() / 1000) };
    const form = new FormData();
    form.append('api_key', c.apiKey);
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('signature', cloudinarySign(params, c.apiSecret));
    await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(c.cloudName)}/image/destroy`, { method: 'POST', body: form });
  },
};

// ------------------------------------------------------------ Firebase Storage
// Requiere plan Blaze. URL pública con token de descarga (la misma que da
// getDownloadURL del SDK web), así no dependemos de reglas de Storage.
function firebaseBucket() {
  const { initFirebaseAdmin, isFirebaseReady } = require('../../auth/firebase');
  initFirebaseAdmin();
  if (!isFirebaseReady()) return null;
  return require('firebase-admin').storage().bucket(config.images.firebaseBucket);
}

const firebaseDriver = {
  name: 'firebase',
  ready() {
    return !!config.images.firebaseBucket;
  },
  async put(key, buf, type) {
    const bucket = firebaseBucket();
    if (!bucket) throw new DomainError('La subida de fotos no está configurada.', { status: 503, code: 'IMAGE_STORAGE_OFF' });
    const path = `${key}.${type.ext}`;
    const token = crypto.randomUUID();
    try {
      await bucket.file(path).save(buf, {
        resumable: false,
        contentType: type.mime,
        metadata: { cacheControl: 'public, max-age=31536000, immutable', metadata: { firebaseStorageDownloadTokens: token } },
      });
    } catch (err) {
      logger.error('firebase_upload_failed', { msg: err.message });
      throw new DomainError('No se pudo guardar la foto. Probá de nuevo en un momento.', { status: 502, code: 'IMAGE_UPLOAD_FAILED' });
    }
    return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  },
  keyFromUrl(url) {
    const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?]+)/.exec(url || '');
    if (!m || m[1] !== config.images.firebaseBucket) return null;
    return decodeURIComponent(m[2]);
  },
  async remove(key) {
    const bucket = firebaseBucket();
    if (bucket) await bucket.file(key).delete({ ignoreNotFound: true });
  },
};

const drivers = { cloudinary: cloudinaryDriver, firebase: firebaseDriver };
let testDriver = null;

function activeDriver() {
  if (testDriver) return testDriver;
  const d = drivers[config.images.storage];
  if (!d || !d.ready()) {
    throw new DomainError('La subida de fotos todavía no está configurada en el servidor.', { status: 503, code: 'IMAGE_STORAGE_OFF' });
  }
  return d;
}

/** Valida y guarda la foto. Devuelve la URL pública. */
async function storeProductImage(tenantId, productId, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) {
    throw new DomainError('No llegó ninguna foto.', { status: 422, code: 'IMAGE_EMPTY' });
  }
  if (buf.length > MAX_BYTES) {
    throw new DomainError('La foto es muy pesada (máximo 2 MB).', { status: 413, code: 'IMAGE_TOO_LARGE' });
  }
  const type = sniffImage(buf);
  if (!type) throw new DomainError('Ese archivo no es una foto (JPG, PNG o WebP).', { status: 415, code: 'IMAGE_TYPE' });
  const driver = activeDriver();
  const key = `${prefixFor(tenantId)}p${productId}-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  return driver.put(key, buf, type);
}

/** Borra (best-effort) la foto vieja, sólo si es nuestra y de esa empresa. */
async function removeProductImage(tenantId, url) {
  if (!url) return;
  let driver;
  try { driver = activeDriver(); } catch { return; }
  const key = driver.keyFromUrl(url);
  if (!key || !key.startsWith(prefixFor(tenantId))) return;
  try {
    await driver.remove(key);
  } catch (err) {
    logger.warn('image_remove_failed', { msg: err.message });
  }
}

module.exports = {
  MAX_BYTES,
  sniffImage,
  cloudinarySign,
  storeProductImage,
  removeProductImage,
  prefixFor,
  drivers,
  __setDriverForTests(d) { testDriver = d; },
};
