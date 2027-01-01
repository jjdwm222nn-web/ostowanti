'use strict';

const rateLimit = require('express-rate-limit');
const { hashSessionToken } = require('./crypto');
const { logAudit } = require('./audit');

const SESSION_COOKIE = 'ostowanti_sid';

function clientMeta(req) {
  return {
    ip: req.ip || req.socket?.remoteAddress || null,
    userAgent: req.get('user-agent') || null,
  };
}

function getCookieOptions(config, maxAgeMs) {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

function createAuthRateLimiter(db) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      logAudit(db, {
        action: 'rate_limited',
        severity: 'warning',
        ...clientMeta(req),
        details: { path: req.path },
      });
      res.status(429).json({ error: 'محاولات كثيرة جداً. حاول لاحقاً.' });
    },
  });
}

function createApiRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'تم تجاوز حد الطلبات. انتظر لحظة وحاول مجدداً.' },
  });
}

function csrfProtect(db, config) {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
  return (req, res, next) => {
    if (safeMethods.has(req.method)) return next();

    // Custom header prevents simple cross-site form submissions
    if (req.get('X-Ostowanti-Client') !== '1') {
      logAudit(db, {
        stationId: req.user?.station_id || null,
        userId: req.user?.id || null,
        username: req.user?.username || null,
        action: 'csrf_blocked',
        severity: 'warning',
        ...clientMeta(req),
        details: { reason: 'missing_client_header', path: req.path },
      });
      return res.status(403).json({ error: 'طلب غير موثّق (CSRF).' });
    }

    const origin = req.get('origin');
    if (origin) {
      const normalized = origin.replace(/\/+$/, '');
      const host = req.get('host');
      const expectedSameOrigin = `${req.protocol}://${host}`;
      const allowed =
        normalized === expectedSameOrigin || config.allowedOrigins.includes(normalized);
      if (!allowed) {
        logAudit(db, {
          stationId: req.user?.station_id || null,
          userId: req.user?.id || null,
          username: req.user?.username || null,
          action: 'csrf_blocked',
          severity: 'critical',
          ...clientMeta(req),
          details: { reason: 'invalid_origin', origin: normalized, path: req.path },
        });
        return res.status(403).json({ error: 'المصدر غير مسموح به.' });
      }
    }

    return next();
  };
}

function requireAuth(db, config) {
  return (req, res, next) => {
    const rawToken = req.cookies?.[SESSION_COOKIE];
    if (!rawToken || typeof rawToken !== 'string') {
      return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً.' });
    }

    const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
    const row = db
      .prepare(`
        SELECT
          s.id AS session_id,
          s.expires_at,
          u.id,
          u.station_id,
          u.username,
          u.full_name,
          u.role,
          u.is_active,
          st.name AS station_name,
          st.slug AS station_slug,
          st.status AS station_status
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        LEFT JOIN stations st ON st.id = u.station_id
        WHERE s.token_hash = ?
      `)
      .get(tokenHash);

    if (!row) {
      res.clearCookie(SESSION_COOKIE, getCookieOptions(config, 0));
      return res.status(401).json({ error: 'الجلسة غير صالحة. سجّل الدخول مجدداً.' });
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
      res.clearCookie(SESSION_COOKIE, getCookieOptions(config, 0));
      return res.status(401).json({ error: 'انتهت صلاحية الجلسة. سجّل الدخول مجدداً.' });
    }

    if (row.is_active !== 1) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
      res.clearCookie(SESSION_COOKIE, getCookieOptions(config, 0));
      return res.status(403).json({ error: 'هذا الحساب موقوف.' });
    }

    if (row.role !== 'super_admin' && row.station_status !== 'active') {
      return res.status(403).json({ error: 'هذه المحطة موقوفة حالياً.' });
    }

    req.user = {
      id: row.id,
      sessionId: row.session_id,
      stationId: row.station_id,
      stationName: row.station_name || null,
      stationSlug: row.station_slug || null,
      username: row.username,
      fullName: row.full_name,
      role: row.role,
    };

    return next();
  };
}

function requireRole(db, ...roles) {
  const allowed = new Set(roles);
  return (req, res, next) => {
    if (!req.user || !allowed.has(req.user.role)) {
      logAudit(db, {
        stationId: req.user?.stationId || null,
        userId: req.user?.id || null,
        username: req.user?.username || null,
        action: 'forbidden_access',
        severity: 'warning',
        ...clientMeta(req),
        details: { method: req.method, path: req.originalUrl, role: req.user?.role || 'none' },
      });
      return res.status(403).json({ error: 'ليس لديك صلاحية لتنفيذ هذا الإجراء.' });
    }
    return next();
  };
}

function requireStationContext(req, res, next) {
  // Always read stationId strictly from authenticated session (never client input)
  if (!req.user || !req.user.stationId) {
    return res.status(403).json({ error: 'هذا الإجراء يتطلب حساب محطة.' });
  }
  return next();
}

function validateBody(schema, db) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      if (result.error.issues.some((i) => i.code === 'unrecognized_keys')) {
        logAudit(db, {
          stationId: req.user?.stationId || null,
          userId: req.user?.id || null,
          username: req.user?.username || null,
          action: 'suspicious_input',
          severity: 'warning',
          ...clientMeta(req),
          details: { path: req.originalUrl, reason: 'unexpected_fields' },
        });
      }
      return res.status(400).json({
        error: firstIssue ? firstIssue.message : 'بيانات النموذج غير صالحة.',
      });
    }
    req.validated = result.data;
    return next();
  };
}

module.exports = {
  SESSION_COOKIE,
  clientMeta,
  getCookieOptions,
  createAuthRateLimiter,
  createApiRateLimiter,
  csrfProtect,
  requireAuth,
  requireRole,
  requireStationContext,
  validateBody,
};
