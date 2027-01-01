'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { loadConfig } = require('../src/env');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { hashPassword, newId } = require('../src/crypto');

let db;
let server;
let baseUrl;

const superPass = 'SuperAdmin#2027!';
const s1AdminPass = 'Station1Adm#2027!';
const s1CashierPass = 'Station1Csh#2027!';
const s2AdminPass = 'Station2Adm#2027!';

async function req(method, path, { body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && !('X-Ostowanti-Client' in h)) {
    h['X-Ostowanti-Client'] = '1';
  }
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
  }
  if (cookie) {
    h.Cookie = cookie;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const setCookie = res.headers.get('set-cookie');
  return {
    status: res.status,
    headers: res.headers,
    json,
    text,
    cookie: setCookie ? setCookie.split(';')[0] : null,
  };
}

before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: crypto.randomBytes(48).toString('base64url'),
    COOKIE_SECURE: 'false',
    DATABASE_PATH: ':memory:',
  });
  db = openDatabase(':memory:');

  // Seed super_admin directly for isolated test suite
  db.prepare(`
    INSERT INTO users (id, station_id, username, full_name, role, password_hash)
    VALUES (?, NULL, 'super_test', 'Super Admin', 'super_admin', ?)
  `).run(newId('usr'), await hashPassword(superPass));

  const app = createApp(db, config);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(() => {
  server?.close();
  db?.close();
});

test('security headers are set on responses and x-powered-by is disabled', async () => {
  const res = await req('GET', '/');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
});

test('env validation rejects weak or placeholder SESSION_SECRET in production', () => {
  assert.throws(() =>
    loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'short' })
  );
  assert.throws(() =>
    loadConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'REPLACE_WITH_AT_LEAST_32_RANDOM_CHARACTERS_HERE',
    })
  );
});

test('unauthenticated requests to protected API routes return 401', async () => {
  for (const path of ['/api/bootstrap', '/api/auth/me', '/api/admin/stations', '/api/station/users']) {
    const res = await req('GET', path);
    assert.equal(res.status, 401, `expected 401 on ${path}`);
  }
});

test('sensitive server files cannot be downloaded via static server', async () => {
  for (const path of ['/server/src/env.js', '/server/package.json', '/supabase/schema_rls.sql', '/.gitignore']) {
    const res = await req('GET', path);
    assert.equal(res.status, 404, `expected 404 on ${path}`);
  }
});

test('CSRF protection blocks mutating requests missing header or bad Origin', async () => {
  const noHdr = await req('POST', '/api/auth/login', {
    body: { username: 'super_test', password: superPass },
    headers: { 'X-Ostowanti-Client': '' },
  });
  assert.equal(noHdr.status, 403);

  const badOrigin = await req('POST', '/api/auth/login', {
    body: { username: 'super_test', password: superPass },
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(badOrigin.status, 403);
});

test('full multi-tenant isolation, RBAC, server-side pricing, lockout & immutable audit log', async () => {
  // 1. Login super_admin (HttpOnly cookie)
  const superLogin = await req('POST', '/api/auth/login', {
    body: { username: 'super_test', password: superPass },
  });
  assert.equal(superLogin.status, 200);
  assert.ok(superLogin.cookie);
  assert.equal(superLogin.json.user.password_hash, undefined);
  const superCookie = superLogin.cookie;

  // 2. Create two completely separate stations
  const st1 = await req('POST', '/api/admin/stations', {
    cookie: superCookie,
    body: {
      name: 'Station One',
      slug: 'station-one',
      adminUsername: 'admin_s1',
      adminFullName: 'Admin One',
      adminPassword: s1AdminPass,
    },
  });
  assert.equal(st1.status, 201);

  const st2 = await req('POST', '/api/admin/stations', {
    cookie: superCookie,
    body: {
      name: 'Station Two',
      slug: 'station-two',
      adminUsername: 'admin_s2',
      adminFullName: 'Admin Two',
      adminPassword: s2AdminPass,
    },
  });
  assert.equal(st2.status, 201);

  // 3. Login Station 1 Admin & create Cashier
  const a1Login = await req('POST', '/api/auth/login', {
    body: { username: 'admin_s1', password: s1AdminPass },
  });
  assert.equal(a1Login.status, 200);
  const a1Cookie = a1Login.cookie;

  const cashUser = await req('POST', '/api/station/users', {
    cookie: a1Cookie,
    body: {
      username: 'cashier_s1',
      fullName: 'Cashier One',
      role: 'cashier',
      password: s1CashierPass,
    },
  });
  assert.equal(cashUser.status, 201);

  // 4. Cashier login & RBAC enforcement (cannot access admin routes!)
  const c1Login = await req('POST', '/api/auth/login', {
    body: { username: 'cashier_s1', password: s1CashierPass },
  });
  assert.equal(c1Login.status, 200);
  const c1Cookie = c1Login.cookie;

  assert.equal((await req('GET', '/api/station/users', { cookie: c1Cookie })).status, 403);
  assert.equal((await req('GET', '/api/admin/stations', { cookie: c1Cookie })).status, 403);
  assert.equal((await req('GET', '/api/station/audit-logs', { cookie: c1Cookie })).status, 403);
  assert.equal(
    (
      await req('PUT', '/api/prices', {
        cookie: c1Cookie,
        body: {
          prices: [
            { size: '12 كيلو', retailPrice: 1, wholesalePrice: 1 },
            { size: '5 كيلو', retailPrice: 1, wholesalePrice: 1 },
            { size: '2.5 كيلو', retailPrice: 1, wholesalePrice: 1 },
            { size: '1.5 كيلو', retailPrice: 1, wholesalePrice: 1 },
          ],
        },
      })
    ).status,
    403
  );

  // 5. Server rejects unexpected injected fields (e.g. client trying to tamper total or stationId)
  const tampered = await req('POST', '/api/sales', {
    cookie: c1Cookie,
    body: {
      type: 'مفرق',
      items: [{ size: '12 كيلو', qty: 2 }],
      cashPaid: 1,
      visaPaid: 0,
      total: 1, // forbidden extra field!
    },
  });
  assert.equal(tampered.status, 400);

  // 6. Server computes retail total authoritatively (2 x 90 = 180) and rejects underpayment
  const underpay = await req('POST', '/api/sales', {
    cookie: c1Cookie,
    body: {
      type: 'مفرق',
      items: [{ size: '12 كيلو', qty: 2 }],
      cashPaid: 100,
      visaPaid: 0,
    },
  });
  assert.equal(underpay.status, 400);

  const validSale = await req('POST', '/api/sales', {
    cookie: c1Cookie,
    body: {
      type: 'مفرق',
      items: [{ size: '12 كيلو', qty: 2 }],
      cashPaid: 180,
      visaPaid: 0,
    },
  });
  assert.equal(validSale.status, 201);
  assert.equal(validSale.json.total, 180);

  // Cashier cannot delete invoice
  assert.equal(
    (await req('DELETE', `/api/sales/${validSale.json.id}`, { cookie: c1Cookie })).status,
    403
  );

  // 7. Create merchant in Station 1
  const m1 = await req('POST', '/api/merchants', {
    cookie: a1Cookie,
    body: { name: 'Merchant S1', phone: '0590000001' },
  });
  assert.equal(m1.status, 201);

  // 8. Login Station 2 Admin and verify strict cross-tenant isolation
  const a2Login = await req('POST', '/api/auth/login', {
    body: { username: 'admin_s2', password: s2AdminPass },
  });
  assert.equal(a2Login.status, 200);
  const a2Cookie = a2Login.cookie;

  const s2Boot = await req('GET', '/api/bootstrap', { cookie: a2Cookie });
  assert.equal(s2Boot.status, 200);
  assert.equal(s2Boot.json.sales.length, 0);
  assert.equal(s2Boot.json.merchants.length, 0);

  // Station 2 trying to delete Station 1 invoice or charge Station 1 merchant -> 404 + audit log!
  const crossDel = await req('DELETE', `/api/sales/${validSale.json.id}`, { cookie: a2Cookie });
  assert.equal(crossDel.status, 404);
  const crossPay = await req('POST', '/api/payments', {
    cookie: a2Cookie,
    body: { merchantId: m1.json.id, cashAmount: 10, visaAmount: 0 },
  });
  assert.equal(crossPay.status, 404);

  // 9. Bruteforce lockout after 5 wrong passwords on cashier_s1
  for (let i = 0; i < 4; i++) {
    const fail = await req('POST', '/api/auth/login', {
      body: { username: 'cashier_s1', password: 'WrongPassword1!' },
    });
    assert.equal(fail.status, 401);
  }
  const locked = await req('POST', '/api/auth/login', {
    body: { username: 'cashier_s1', password: 'WrongPassword1!' },
  });
  assert.equal(locked.status, 423);

  // Even the correct password is blocked while locked!
  const blockedCorrect = await req('POST', '/api/auth/login', {
    body: { username: 'cashier_s1', password: s1CashierPass },
  });
  assert.equal(blockedCorrect.status, 423);

  // 10. Verify audit logs recorded suspicious events AND are append-only (cannot UPDATE/DELETE)
  const logs = await req('GET', '/api/admin/audit-logs', { cookie: superCookie });
  assert.equal(logs.status, 200);
  const actions = logs.json.logs.map((l) => l.action);
  assert.ok(actions.includes('forbidden_access'));
  assert.ok(actions.includes('cross_tenant_attempt'));
  assert.ok(actions.includes('login_locked'));
  assert.ok(actions.includes('csrf_blocked'));
  assert.ok(actions.includes('suspicious_input'));

  assert.throws(() => db.prepare('DELETE FROM audit_logs').run());
  assert.throws(() => db.prepare("UPDATE audit_logs SET action = 'tampered'").run());

  // 11. Password hash is never stored in plain text
  const rawUser = db.prepare("SELECT password_hash FROM users WHERE username = 'admin_s1'").get();
  assert.ok(rawUser.password_hash.startsWith('scrypt$'));
  assert.ok(!rawUser.password_hash.includes(s1AdminPass));
});
