const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../../db');
const { clientIp } = require('../../http/security');

// /health — público, sin login. Sonda de "¿el servidor ya despertó?" (mismo
// uso que en el sistema de asistencia con Render/Clever cold starts) y
// chequeo de conectividad a la base.
const router = express.Router();

router.get('/', (req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// Usa una de las pocas conexiones a la base y es pública: con límite propio.
const dbLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `ip:${clientIp(req)}`, message: { ok: false, code: 'RATE_LIMITED' } });

router.get('/db', dbLimiter, async (req, res) => {
  try {
    const [[row]] = await pool.query('SELECT 1 AS ok');
    res.json({ ok: row.ok === 1 });
  } catch (err) {
    req.log?.error('health_db_failed', { message: err.message });
    res.status(503).json({ ok: false, error: 'Sin conexión a la base.' });
  }
});

module.exports = router;
