'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const {
  SIZES,
  roundMoney,
  initStationPrices,
  getMerchantBalance,
  withTransaction,
} = require('./db');
const {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashSessionToken,
  newId,
} = require('./crypto');
const { logAudit } = require('./audit');
const {
  loginSchema,
  changePasswordSchema,
  createStationSchema,
  updateStationStatusSchema,
  createUserSchema,
  updateUserStatusSchema,
  updatePricesSchema,
  createMerchantSchema,
  updateMerchantPricesSchema,
  createSaleSchema,
  createPaymentSchema,
  createExpenseSchema,
  createTankReadingSchema,
} = require('./schemas');
const {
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
} = require('./middleware');

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function getStationPricesMap(db, stationId) {
  const rows = db
    .prepare('SELECT size_name, retail_price, wholesale_price FROM station_prices WHERE station_id = ?')
    .all(stationId);
  const map = new Map();
  rows.forEach((r) => map.set(r.size_name, r));
  return map;
}

function getStationBootstrap(db, stationId) {
  const priceMap = getStationPricesMap(db, stationId);
  const retail = SIZES.map((s) => String(roundMoney(priceMap.get(s)?.retail_price ?? 0)));
  const wholesale = SIZES.map((s) => String(roundMoney(priceMap.get(s)?.wholesale_price ?? 0)));

  const merchantsRows = db
    .prepare('SELECT id, name, phone, created_at FROM merchants WHERE station_id = ? ORDER BY created_at DESC')
    .all(stationId);

  const mpRows = db
    .prepare('SELECT merchant_id, size_name, price FROM merchant_prices WHERE station_id = ?')
    .all(stationId);
  const mpByMerchant = new Map();
  mpRows.forEach((r) => {
    if (!mpByMerchant.has(r.merchant_id)) mpByMerchant.set(r.merchant_id, new Map());
    mpByMerchant.get(r.merchant_id).set(r.size_name, r.price);
  });

  const merchants = merchantsRows.map((m) => {
    const custom = mpByMerchant.get(m.id) || new Map();
    return {
      id: m.id,
      name: m.name,
      phone: m.phone,
      prices: SIZES.map((s, i) =>
        String(roundMoney(custom.has(s) ? custom.get(s) : Number(wholesale[i])))
      ),
    };
  });

  const salesRows = db
    .prepare(`
      SELECT id, invoice_no, sale_type, merchant_id, merchant_name, total, cash_paid, visa_paid, paid_now, day, created_at
      FROM sales
      WHERE station_id = ?
      ORDER BY invoice_no DESC
      LIMIT 500
    `)
    .all(stationId);

  const itemsRows = db
    .prepare(`
      SELECT sale_id, size_name, qty, unit_price, line_total
      FROM sale_items
      WHERE station_id = ?
    `)
    .all(stationId);
  const itemsBySale = new Map();
  itemsRows.forEach((it) => {
    if (!itemsBySale.has(it.sale_id)) itemsBySale.set(it.sale_id, []);
    itemsBySale.get(it.sale_id).push({
      name: it.size_name,
      qty: it.qty,
      price: roundMoney(it.unit_price),
      total: roundMoney(it.line_total),
    });
  });

  const sales = salesRows.map((s) => ({
    id: s.id,
    invoiceNo: s.invoice_no,
    type: s.sale_type,
    merchantId: s.merchant_id,
    merchantName: s.merchant_name,
    items: itemsBySale.get(s.id) || [],
    total: roundMoney(s.total),
    cashPaid: roundMoney(s.cash_paid),
    visaPaid: roundMoney(s.visa_paid),
    paidNow: roundMoney(s.paid_now),
    date: s.created_at,
    day: s.day,
  }));

  const payments = db
    .prepare(`
      SELECT id, merchant_id, cash_amount, visa_amount, amount, day, created_at
      FROM payments
      WHERE station_id = ?
      ORDER BY created_at DESC
      LIMIT 500
    `)
    .all(stationId)
    .map((p) => ({
      id: p.id,
      merchantId: p.merchant_id,
      cashAmount: roundMoney(p.cash_amount),
      visaAmount: roundMoney(p.visa_amount),
      amount: roundMoney(p.amount),
      day: p.day,
      date: p.created_at,
    }));

  const expenses = db
    .prepare(`
      SELECT id, name, amount, method, day, created_at
      FROM expenses
      WHERE station_id = ?
      ORDER BY created_at DESC
      LIMIT 500
    `)
    .all(stationId)
    .map((e) => ({
      id: e.id,
      name: e.name,
      amount: roundMoney(e.amount),
      method: e.method,
      day: e.day,
      date: e.created_at,
    }));

  const tankReadings = db
    .prepare(`
      SELECT id, amount, day, created_at
      FROM tank_readings
      WHERE station_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 200
    `)
    .all(stationId)
    .map((r) => ({
      id: r.id,
      amount: roundMoney(r.amount),
      day: r.day,
      date: r.created_at,
    }));

  const tank = tankReadings.length > 0 ? String(tankReadings[0].amount) : '0';

  return { sales, merchants, payments, expenses, tank, tankReadings, retail, wholesale };
}

function createApp(db, config) {
  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY > 0) {
    app.set('trust proxy', config.TRUST_PROXY);
  }

  // Strict security HTTP headers
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          manifestSrc: ["'self'"],
          workerSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin' },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      frameguard: { action: 'deny' },
      hsts:
        config.NODE_ENV === 'production'
          ? { maxAge: 31536000, includeSubDomains: true, preload: true }
          : false,
    })
  );

  // Additional Permissions-Policy header
  app.use((req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    );
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Prevent caching of any API data
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  const apiLimiter = createApiRateLimiter();
  const authLimiter = createAuthRateLimiter(db);
  const csrf = csrfProtect(db, config);
  const auth = requireAuth(db, config);

  app.use('/api', apiLimiter);

  // Public health check (used by PWA to auto-detect server mode)
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, mode: 'server', authRequired: true });
  });

  // ---- Authentication ----
  app.post('/api/auth/login', authLimiter, csrf, validateBody(loginSchema, db), async (req, res) => {
    const { username, password } = req.validated;
    const meta = clientMeta(req);

    const user = db
      .prepare(`
        SELECT u.*, st.name AS station_name, st.slug AS station_slug, st.status AS station_status
        FROM users u
        LEFT JOIN stations st ON st.id = u.station_id
        WHERE u.username = ?
      `)
      .get(username);

    if (!user) {
      await verifyPassword(password, null); // constant-time dummy work
      logAudit(db, {
        username,
        action: 'login_failed',
        severity: 'warning',
        ...meta,
        details: { reason: 'unknown_user' },
      });
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة.' });
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      logAudit(db, {
        stationId: user.station_id,
        userId: user.id,
        username: user.username,
        action: 'login_blocked_locked',
        severity: 'warning',
        ...meta,
      });
      return res.status(423).json({
        error: 'تم قفل الحساب مؤقتاً بسبب محاولات خاطئة متكررة. حاول بعد 15 دقيقة.',
      });
    }

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      const nextAttempts = (user.failed_attempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_LOGINS;
      const lockUntil = shouldLock
        ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString()
        : null;

      db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(
        shouldLock ? 0 : nextAttempts,
        lockUntil,
        user.id
      );

      logAudit(db, {
        stationId: user.station_id,
        userId: user.id,
        username: user.username,
        action: shouldLock ? 'login_locked' : 'login_failed',
        severity: shouldLock ? 'critical' : 'warning',
        ...meta,
        details: { attempts: nextAttempts },
      });

      return res.status(shouldLock ? 423 : 401).json({
        error: shouldLock
          ? 'تم قفل الحساب مؤقتاً لمدة 15 دقيقة بعد محاولات خاطئة متكررة.'
          : 'بيانات الدخول غير صحيحة.',
      });
    }

    if (user.is_active !== 1) {
      return res.status(403).json({ error: 'هذا الحساب موقوف.' });
    }

    if (user.role !== 'super_admin' && user.station_status !== 'active') {
      return res.status(403).json({ error: 'هذه المحطة موقوفة حالياً.' });
    }

    const ipChanged = user.last_login_ip && meta.ip && user.last_login_ip !== meta.ip;

    db.prepare(`
      UPDATE users
      SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now'), last_login_ip = ?
      WHERE id = ?
    `).run(meta.ip, user.id);

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
    const maxAgeMs = config.SESSION_TTL_HOURS * 60 * 60 * 1000;
    const expiresAt = new Date(Date.now() + maxAgeMs).toISOString();

    db.prepare(`
      INSERT INTO sessions (id, user_id, token_hash, ip, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(newId('ses'), user.id, tokenHash, meta.ip, meta.userAgent, expiresAt);

    logAudit(db, {
      stationId: user.station_id,
      userId: user.id,
      username: user.username,
      action: ipChanged ? 'login_new_ip' : 'login_success',
      severity: ipChanged ? 'warning' : 'info',
      ...meta,
      details: ipChanged ? { previousIp: user.last_login_ip } : null,
    });

    res.cookie(SESSION_COOKIE, rawToken, getCookieOptions(config, maxAgeMs));
    return res.json({
      user: {
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        role: user.role,
        stationId: user.station_id,
        stationName: user.station_name || null,
        stationSlug: user.station_slug || null,
      },
    });
  });

  app.post('/api/auth/logout', csrf, auth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(req.user.sessionId);
    logAudit(db, {
      stationId: req.user.stationId,
      userId: req.user.id,
      username: req.user.username,
      action: 'logout',
      severity: 'info',
      ...clientMeta(req),
    });
    res.clearCookie(SESSION_COOKIE, getCookieOptions(config, 0));
    res.json({ ok: true });
  });

  app.get('/api/auth/me', auth, (req, res) => {
    res.json({
      user: {
        id: req.user.id,
        username: req.user.username,
        fullName: req.user.fullName,
        role: req.user.role,
        stationId: req.user.stationId,
        stationName: req.user.stationName,
        stationSlug: req.user.stationSlug,
      },
    });
  });

  app.post(
    '/api/auth/change-password',
    csrf,
    auth,
    validateBody(changePasswordSchema, db),
    async (req, res) => {
      const { currentPassword, newPassword } = req.validated;
      const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
      const valid = await verifyPassword(currentPassword, user?.password_hash);
      if (!valid) {
        logAudit(db, {
          stationId: req.user.stationId,
          userId: req.user.id,
          username: req.user.username,
          action: 'password_change_failed',
          severity: 'warning',
          ...clientMeta(req),
        });
        return res.status(400).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
      }

      const nextHash = await hashPassword(newPassword);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, req.user.id);
      // Revoke all other sessions on password change
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
        req.user.id,
        req.user.sessionId
      );

      logAudit(db, {
        stationId: req.user.stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'password_changed',
        severity: 'info',
        ...clientMeta(req),
      });

      res.json({ ok: true });
    }
  );

  // Server-only API key pattern (never reveals secret values)
  app.get('/api/integrations/status', auth, requireRole(db, 'super_admin', 'station_admin'), (req, res) => {
    res.json({
      externalApiConfigured: Boolean(config.EXTERNAL_API_KEY && config.EXTERNAL_API_BASE_URL),
    });
  });

  // ---- Station Data (strictly isolated by req.user.stationId) ----
  app.get('/api/bootstrap', auth, requireStationContext, (req, res) => {
    res.json(getStationBootstrap(db, req.user.stationId));
  });

  app.put(
    '/api/prices',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    validateBody(updatePricesSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      withTransaction(db, () => {
        const stmt = db.prepare(`
          INSERT INTO station_prices (station_id, size_name, retail_price, wholesale_price, updated_at)
          VALUES (?, ?, ?, ?, datetime('now'))
          ON CONFLICT(station_id, size_name) DO UPDATE SET
            retail_price = excluded.retail_price,
            wholesale_price = excluded.wholesale_price,
            updated_at = datetime('now')
        `);
        req.validated.prices.forEach((p) => {
          stmt.run(stationId, p.size, roundMoney(p.retailPrice), roundMoney(p.wholesalePrice));
        });
      });

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'prices_updated',
        severity: 'info',
        ...clientMeta(req),
      });

      res.json(getStationBootstrap(db, stationId));
    }
  );

  app.post(
    '/api/merchants',
    csrf,
    auth,
    requireStationContext,
    validateBody(createMerchantSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const { name, phone } = req.validated;

      const exists = db
        .prepare('SELECT id FROM merchants WHERE station_id = ? AND lower(name) = lower(?)')
        .get(stationId, name);
      if (exists) {
        return res.status(409).json({ error: 'يوجد تاجر مسجل بنفس الاسم في هذه المحطة.' });
      }

      const merchantId = newId('mer');
      withTransaction(db, () => {
        db.prepare('INSERT INTO merchants (id, station_id, name, phone) VALUES (?, ?, ?, ?)').run(
          merchantId,
          stationId,
          name,
          phone
        );
        const priceMap = getStationPricesMap(db, stationId);
        const insertPrice = db.prepare(
          'INSERT INTO merchant_prices (merchant_id, station_id, size_name, price) VALUES (?, ?, ?, ?)'
        );
        SIZES.forEach((s) => {
          insertPrice.run(merchantId, stationId, s, roundMoney(priceMap.get(s)?.wholesale_price ?? 0));
        });
      });

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'merchant_created',
        severity: 'info',
        ...clientMeta(req),
        details: { merchantId, name },
      });

      res.status(201).json({ id: merchantId });
    }
  );

  app.put(
    '/api/merchants/:id/prices',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    validateBody(updateMerchantPricesSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const merchant = db
        .prepare('SELECT id FROM merchants WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);

      if (!merchant) {
        logAudit(db, {
          stationId,
          userId: req.user.id,
          username: req.user.username,
          action: 'cross_tenant_attempt',
          severity: 'critical',
          ...clientMeta(req),
          details: { resource: 'merchant_prices', targetId: req.params.id },
        });
        return res.status(404).json({ error: 'التاجر غير موجود.' });
      }

      withTransaction(db, () => {
        const stmt = db.prepare(`
          INSERT INTO merchant_prices (merchant_id, station_id, size_name, price)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(merchant_id, size_name) DO UPDATE SET price = excluded.price
        `);
        req.validated.prices.forEach((p) => {
          stmt.run(merchant.id, stationId, p.size, roundMoney(p.price));
        });
      });

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'merchant_prices_updated',
        severity: 'info',
        ...clientMeta(req),
        details: { merchantId: merchant.id },
      });

      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/merchants/:id',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const stationId = req.user.stationId;
      const merchant = db
        .prepare('SELECT id, name FROM merchants WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!merchant) {
        return res.status(404).json({ error: 'التاجر غير موجود.' });
      }

      const linkedSales = db
        .prepare('SELECT COUNT(*) AS c FROM sales WHERE station_id = ? AND merchant_id = ?')
        .get(stationId, merchant.id).c;
      const linkedPays = db
        .prepare('SELECT COUNT(*) AS c FROM payments WHERE station_id = ? AND merchant_id = ?')
        .get(stationId, merchant.id).c;
      if (linkedSales > 0 || linkedPays > 0) {
        return res.status(409).json({
          error: 'لا يمكن حذف تاجر مرتبط بفواتير أو دفعات مسجلة.',
        });
      }

      db.prepare('DELETE FROM merchants WHERE id = ? AND station_id = ?').run(
        merchant.id,
        stationId
      );
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'merchant_deleted',
        severity: 'warning',
        ...clientMeta(req),
        details: { merchantId: merchant.id, name: merchant.name },
      });
      res.json({ ok: true });
    }
  );

  // Server-authoritative sale creation (ignores any client-submitted total or price!)
  app.post(
    '/api/sales',
    csrf,
    auth,
    requireStationContext,
    validateBody(createSaleSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const { type, merchantId, items, cashPaid, visaPaid } = req.validated;

      let merchant = null;
      if (type === 'تاجر') {
        if (!merchantId) {
          return res.status(400).json({ error: 'اختر التاجر أولاً.' });
        }
        merchant = db
          .prepare('SELECT id, name FROM merchants WHERE id = ? AND station_id = ?')
          .get(merchantId, stationId);
        if (!merchant) {
          logAudit(db, {
            stationId,
            userId: req.user.id,
            username: req.user.username,
            action: 'cross_tenant_attempt',
            severity: 'critical',
            ...clientMeta(req),
            details: { resource: 'sales_merchant', targetId: merchantId },
          });
          return res.status(404).json({ error: 'التاجر غير موجود في هذه المحطة.' });
        }
      }

      // Compute prices and totals strictly on the server from DB
      const stationPrices = getStationPricesMap(db, stationId);
      const customPrices = new Map();
      if (merchant) {
        db.prepare('SELECT size_name, price FROM merchant_prices WHERE merchant_id = ? AND station_id = ?')
          .all(merchant.id, stationId)
          .forEach((r) => customPrices.set(r.size_name, r.price));
      }

      const dedup = new Map();
      items.forEach((it) => {
        dedup.set(it.size, (dedup.get(it.size) || 0) + it.qty);
      });

      const computedItems = [];
      let serverTotal = 0;
      for (const [size, qty] of dedup.entries()) {
        const unitPrice =
          type === 'مفرق'
            ? roundMoney(stationPrices.get(size)?.retail_price ?? 0)
            : roundMoney(
                customPrices.has(size)
                  ? customPrices.get(size)
                  : stationPrices.get(size)?.wholesale_price ?? 0
              );
        const lineTotal = roundMoney(qty * unitPrice);
        serverTotal = roundMoney(serverTotal + lineTotal);
        computedItems.push({ size, qty, unitPrice, lineTotal });
      }

      const cash = roundMoney(cashPaid);
      const visa = roundMoney(visaPaid);
      const paidNow = roundMoney(cash + visa);

      if (type === 'مفرق' && Math.abs(paidNow - serverTotal) > 0.009) {
        return res.status(400).json({
          error: 'زبون المفرق لا يُسجل عليه دين. يجب أن يساوي الدفع قيمة الفاتورة المحتسبة على السيرفر.',
        });
      }
      if (type === 'تاجر' && paidNow - serverTotal > 0.009) {
        return res.status(400).json({ error: 'المبلغ المدفوع أكبر من قيمة الفاتورة.' });
      }

      const saleId = newId('sal');
      const day = todayKey();

      const invoiceNo = withTransaction(db, () => {
        const maxRow = db
          .prepare('SELECT COALESCE(MAX(invoice_no), 0) AS mx FROM sales WHERE station_id = ?')
          .get(stationId);
        const nextNo = Number(maxRow.mx) + 1;

        db.prepare(`
          INSERT INTO sales (id, station_id, invoice_no, sale_type, merchant_id, merchant_name, total, cash_paid, visa_paid, paid_now, day, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          saleId,
          stationId,
          nextNo,
          type,
          merchant ? merchant.id : null,
          merchant ? merchant.name : null,
          serverTotal,
          cash,
          visa,
          paidNow,
          day,
          req.user.id
        );

        const itemStmt = db.prepare(`
          INSERT INTO sale_items (id, sale_id, station_id, size_name, qty, unit_price, line_total)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        computedItems.forEach((it) => {
          itemStmt.run(newId('it'), saleId, stationId, it.size, it.qty, it.unitPrice, it.lineTotal);
        });

        return nextNo;
      });

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'invoice_created',
        severity: 'info',
        ...clientMeta(req),
        details: { saleId, invoiceNo, total: serverTotal },
      });

      res.status(201).json({ id: saleId, invoiceNo, total: serverTotal, paidNow });
    }
  );

  app.delete(
    '/api/sales/:id',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const stationId = req.user.stationId;
      const sale = db
        .prepare('SELECT id, invoice_no, total FROM sales WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!sale) {
        logAudit(db, {
          stationId,
          userId: req.user.id,
          username: req.user.username,
          action: 'cross_tenant_attempt',
          severity: 'critical',
          ...clientMeta(req),
          details: { resource: 'sales_delete', targetId: req.params.id },
        });
        return res.status(404).json({ error: 'الفاتورة غير موجودة.' });
      }
      db.prepare('DELETE FROM sales WHERE id = ? AND station_id = ?').run(sale.id, stationId);
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'invoice_deleted',
        severity: 'warning',
        ...clientMeta(req),
        details: { saleId: sale.id, invoiceNo: sale.invoice_no, total: sale.total },
      });
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/payments',
    csrf,
    auth,
    requireStationContext,
    validateBody(createPaymentSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const { merchantId, cashAmount, visaAmount } = req.validated;

      const merchant = db
        .prepare('SELECT id FROM merchants WHERE id = ? AND station_id = ?')
        .get(merchantId, stationId);
      if (!merchant) {
        logAudit(db, {
          stationId,
          userId: req.user.id,
          username: req.user.username,
          action: 'cross_tenant_attempt',
          severity: 'critical',
          ...clientMeta(req),
          details: { resource: 'payments_merchant', targetId: merchantId },
        });
        return res.status(404).json({ error: 'التاجر غير موجود في هذه المحطة.' });
      }

      const cash = roundMoney(cashAmount);
      const visa = roundMoney(visaAmount);
      const amount = roundMoney(cash + visa);
      if (amount <= 0) {
        return res.status(400).json({ error: 'أدخل مبلغاً أكبر من صفر.' });
      }

      const balance = getMerchantBalance(db, stationId, merchant.id);
      if (amount - balance > 0.009) {
        return res.status(400).json({ error: 'المبلغ أكبر من الدين المستحق.' });
      }

      const id = newId('pay');
      db.prepare(`
        INSERT INTO payments (id, station_id, merchant_id, cash_amount, visa_amount, amount, day, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, stationId, merchant.id, cash, visa, amount, todayKey(), req.user.id);

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'payment_created',
        severity: 'info',
        ...clientMeta(req),
        details: { paymentId: id, merchantId: merchant.id, amount },
      });

      res.status(201).json({ id, amount });
    }
  );

  app.delete(
    '/api/payments/:id',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const stationId = req.user.stationId;
      const p = db
        .prepare('SELECT id, amount FROM payments WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!p) return res.status(404).json({ error: 'الدفعة غير موجودة.' });
      db.prepare('DELETE FROM payments WHERE id = ? AND station_id = ?').run(p.id, stationId);
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'payment_deleted',
        severity: 'warning',
        ...clientMeta(req),
        details: { paymentId: p.id, amount: p.amount },
      });
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/expenses',
    csrf,
    auth,
    requireStationContext,
    validateBody(createExpenseSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const { name, amount, method } = req.validated;
      const id = newId('exp');
      db.prepare(`
        INSERT INTO expenses (id, station_id, name, amount, method, day, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, stationId, name, roundMoney(amount), method, todayKey(), req.user.id);

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'expense_created',
        severity: 'info',
        ...clientMeta(req),
        details: { expenseId: id, amount: roundMoney(amount), method },
      });
      res.status(201).json({ id });
    }
  );

  app.delete(
    '/api/expenses/:id',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const stationId = req.user.stationId;
      const exp = db
        .prepare('SELECT id, name, amount FROM expenses WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!exp) return res.status(404).json({ error: 'المصروف غير موجود.' });
      db.prepare('DELETE FROM expenses WHERE id = ? AND station_id = ?').run(exp.id, stationId);
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'expense_deleted',
        severity: 'warning',
        ...clientMeta(req),
        details: { expenseId: exp.id, name: exp.name, amount: exp.amount },
      });
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/tank-readings',
    csrf,
    auth,
    requireStationContext,
    validateBody(createTankReadingSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const id = newId('tnk');
      const amt = roundMoney(req.validated.amount);
      db.prepare(`
        INSERT INTO tank_readings (id, station_id, amount, day, created_by)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, stationId, amt, todayKey(), req.user.id);
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'tank_reading_created',
        severity: 'info',
        ...clientMeta(req),
        details: { amount: amt },
      });
      res.status(201).json({ id, amount: amt });
    }
  );

  app.delete(
    '/api/tank-readings/:id',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const stationId = req.user.stationId;
      const row = db
        .prepare('SELECT id, amount FROM tank_readings WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!row) return res.status(404).json({ error: 'القراءة غير موجودة.' });
      db.prepare('DELETE FROM tank_readings WHERE id = ? AND station_id = ?').run(row.id, stationId);
      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'tank_reading_deleted',
        severity: 'warning',
        ...clientMeta(req),
        details: { readingId: row.id, amount: row.amount },
      });
      res.json({ ok: true });
    }
  );

  // ---- Station Admin: Users & Station Audit Logs ----
  app.get(
    '/api/station/users',
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const users = db
        .prepare(`
          SELECT id, username, full_name, role, is_active, last_login_at, created_at
          FROM users
          WHERE station_id = ?
          ORDER BY created_at DESC
        `)
        .all(req.user.stationId);
      res.json({ users });
    }
  );

  app.post(
    '/api/station/users',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    validateBody(createUserSchema, db),
    async (req, res) => {
      const stationId = req.user.stationId;
      const { username, fullName, role, password } = req.validated;

      const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      if (exists) {
        return res.status(409).json({ error: 'اسم المستخدم مستخدم بالفعل.' });
      }

      const id = newId('usr');
      const passwordHash = await hashPassword(password);
      db.prepare(`
        INSERT INTO users (id, station_id, username, full_name, role, password_hash)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, stationId, username, fullName, role, passwordHash);

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'user_created',
        severity: 'info',
        ...clientMeta(req),
        details: { targetUser: username, role },
      });

      res.status(201).json({ id, username, fullName, role, is_active: 1 });
    }
  );

  app.patch(
    '/api/station/users/:id/status',
    csrf,
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    validateBody(updateUserStatusSchema, db),
    (req, res) => {
      const stationId = req.user.stationId;
      const target = db
        .prepare('SELECT id, username FROM users WHERE id = ? AND station_id = ?')
        .get(req.params.id, stationId);
      if (!target) return res.status(404).json({ error: 'المستخدم غير موجود.' });
      if (target.id === req.user.id && !req.validated.isActive) {
        return res.status(400).json({ error: 'لا يمكنك إيقاف حسابك الحالي.' });
      }

      db.prepare('UPDATE users SET is_active = ? WHERE id = ? AND station_id = ?').run(
        req.validated.isActive ? 1 : 0,
        target.id,
        stationId
      );
      if (!req.validated.isActive) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      }

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: req.validated.isActive ? 'user_enabled' : 'user_disabled',
        severity: 'warning',
        ...clientMeta(req),
        details: { targetUser: target.username },
      });

      res.json({ ok: true });
    }
  );

  app.get(
    '/api/station/audit-logs',
    auth,
    requireStationContext,
    requireRole(db, 'station_admin'),
    (req, res) => {
      const logs = db
        .prepare(`
          SELECT id, username, action, severity, ip, details, created_at
          FROM audit_logs
          WHERE station_id = ?
          ORDER BY id DESC
          LIMIT 200
        `)
        .all(req.user.stationId);
      res.json({ logs });
    }
  );

  // ---- Super Admin: Multi-Station Management ----
  app.get('/api/admin/stations', auth, requireRole(db, 'super_admin'), (req, res) => {
    const stations = db
      .prepare(`
        SELECT
          st.id,
          st.name,
          st.slug,
          st.status,
          st.created_at,
          (SELECT COUNT(*) FROM users u WHERE u.station_id = st.id) AS user_count,
          (SELECT COUNT(*) FROM sales s WHERE s.station_id = st.id) AS sale_count
        FROM stations st
        ORDER BY st.created_at DESC
      `)
      .all();
    res.json({ stations });
  });

  app.post(
    '/api/admin/stations',
    csrf,
    auth,
    requireRole(db, 'super_admin'),
    validateBody(createStationSchema, db),
    async (req, res) => {
      const { name, slug, adminUsername, adminFullName, adminPassword } = req.validated;

      if (db.prepare('SELECT id FROM stations WHERE slug = ?').get(slug)) {
        return res.status(409).json({ error: 'رمز المحطة مستخدم بالفعل.' });
      }
      if (db.prepare('SELECT id FROM users WHERE username = ?').get(adminUsername)) {
        return res.status(409).json({ error: 'اسم مستخدم مدير المحطة مستخدم بالفعل.' });
      }

      const stationId = newId('st');
      const adminId = newId('usr');
      const hash = await hashPassword(adminPassword);

      withTransaction(db, () => {
        db.prepare('INSERT INTO stations (id, name, slug, status) VALUES (?, ?, ?, ?)').run(
          stationId,
          name,
          slug,
          'active'
        );
        initStationPrices(db, stationId);
        db.prepare(`
          INSERT INTO users (id, station_id, username, full_name, role, password_hash)
          VALUES (?, ?, ?, ?, 'station_admin', ?)
        `).run(adminId, stationId, adminUsername, adminFullName, hash);
      });

      logAudit(db, {
        stationId,
        userId: req.user.id,
        username: req.user.username,
        action: 'station_created',
        severity: 'info',
        ...clientMeta(req),
        details: { stationSlug: slug, adminUsername },
      });

      res.status(201).json({ id: stationId, name, slug, status: 'active' });
    }
  );

  app.patch(
    '/api/admin/stations/:id/status',
    csrf,
    auth,
    requireRole(db, 'super_admin'),
    validateBody(updateStationStatusSchema, db),
    (req, res) => {
      const st = db.prepare('SELECT id, slug FROM stations WHERE id = ?').get(req.params.id);
      if (!st) return res.status(404).json({ error: 'المحطة غير موجودة.' });

      db.prepare('UPDATE stations SET status = ? WHERE id = ?').run(req.validated.status, st.id);
      if (req.validated.status === 'suspended') {
        db.prepare(`
          DELETE FROM sessions
          WHERE user_id IN (SELECT id FROM users WHERE station_id = ?)
        `).run(st.id);
      }

      logAudit(db, {
        stationId: st.id,
        userId: req.user.id,
        username: req.user.username,
        action: 'station_status_changed',
        severity: 'warning',
        ...clientMeta(req),
        details: { slug: st.slug, status: req.validated.status },
      });

      res.json({ ok: true });
    }
  );

  app.get('/api/admin/audit-logs', auth, requireRole(db, 'super_admin'), (req, res) => {
    const logs = db
      .prepare(`
        SELECT id, station_id, username, action, severity, ip, details, created_at
        FROM audit_logs
        ORDER BY id DESC
        LIMIT 300
      `)
      .all();
    res.json({ logs });
  });

  // Unknown API route
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });

  // Serve only explicitly allowed public PWA assets (never expose /server, /.env, /.git, /supabase)
  const publicRoot = path.resolve(__dirname, '../..');
  const publicFiles = new Set([
    '/index.html',
    '/app.js',
    '/manifest.json',
    '/sw.js',
  ]);

  app.get('/', (req, res) => {
    res.sendFile(path.join(publicRoot, 'index.html'));
  });

  app.use('/icons', express.static(path.join(publicRoot, 'icons'), { dotfiles: 'ignore' }));

  app.use((req, res, next) => {
    if (req.method === 'GET' && publicFiles.has(req.path)) {
      return res.sendFile(path.join(publicRoot, req.path.slice(1)));
    }
    return next();
  });

  // Safe error handler (no stack traces leaked in production)
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'صيغة JSON غير صالحة.' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'حجم الطلب أكبر من الحد المسموح.' });
    }
    if (config.NODE_ENV !== 'production') {
      console.error('Server error:', err);
    }
    return res.status(500).json({ error: 'حدث خطأ داخلي في السيرفر.' });
  });

  return app;
}

module.exports = { createApp };
