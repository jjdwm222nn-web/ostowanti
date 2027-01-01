'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SIZES = ['12 كيلو', '5 كيلو', '2.5 كيلو', '1.5 كيلو'];
const DEFAULT_RETAIL = [90, 45, 25, 18];
const DEFAULT_WHOLESALE = [85, 40, 22, 15];

function roundMoney(n) {
  const r = Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  return Math.abs(r) < 0.005 ? 0 : r;
}

function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      // Best effort on platforms that do not support POSIX modes
    }
  }
  db.exec('PRAGMA busy_timeout = 5000;');

  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      station_id TEXT REFERENCES stations(id) ON DELETE RESTRICT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('super_admin', 'station_admin', 'cashier')),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_login_at TEXT,
      last_login_ip TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (
        (role = 'super_admin' AND station_id IS NULL) OR
        (role IN ('station_admin', 'cashier') AND station_id IS NOT NULL)
      )
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      ip TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS station_prices (
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      size_name TEXT NOT NULL,
      retail_price REAL NOT NULL CHECK (retail_price >= 0),
      wholesale_price REAL NOT NULL CHECK (wholesale_price >= 0),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (station_id, size_name)
    );

    CREATE TABLE IF NOT EXISTS merchants (
      id TEXT PRIMARY KEY,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (station_id, name)
    );

    CREATE TABLE IF NOT EXISTS merchant_prices (
      merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      size_name TEXT NOT NULL,
      price REAL NOT NULL CHECK (price >= 0),
      PRIMARY KEY (merchant_id, size_name)
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      invoice_no INTEGER NOT NULL,
      sale_type TEXT NOT NULL CHECK (sale_type IN ('مفرق', 'تاجر')),
      merchant_id TEXT REFERENCES merchants(id) ON DELETE RESTRICT,
      merchant_name TEXT,
      total REAL NOT NULL CHECK (total >= 0),
      cash_paid REAL NOT NULL CHECK (cash_paid >= 0),
      visa_paid REAL NOT NULL CHECK (visa_paid >= 0),
      paid_now REAL NOT NULL CHECK (paid_now >= 0),
      day TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (station_id, invoice_no)
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id TEXT PRIMARY KEY,
      sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      size_name TEXT NOT NULL,
      qty INTEGER NOT NULL CHECK (qty > 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      line_total REAL NOT NULL CHECK (line_total >= 0)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE RESTRICT,
      cash_amount REAL NOT NULL CHECK (cash_amount >= 0),
      visa_amount REAL NOT NULL CHECK (visa_amount >= 0),
      amount REAL NOT NULL CHECK (amount > 0),
      day TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      method TEXT NOT NULL CHECK (method IN ('نقد', 'فيزا')),
      day TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tank_readings (
      id TEXT PRIMARY KEY,
      station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
      amount REAL NOT NULL CHECK (amount >= 0),
      day TEXT NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Append-only immutable audit log
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id TEXT,
      user_id TEXT,
      username TEXT,
      action TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
      ip TEXT,
      user_agent TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TRIGGER IF NOT EXISTS audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only');
    END;

    CREATE TRIGGER IF NOT EXISTS audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only');
    END;

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_sales_station_day ON sales(station_id, day);
    CREATE INDEX IF NOT EXISTS idx_sales_merchant ON sales(station_id, merchant_id);
    CREATE INDEX IF NOT EXISTS idx_payments_station_merchant ON payments(station_id, merchant_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_station_day ON expenses(station_id, day);
    CREATE INDEX IF NOT EXISTS idx_tank_station ON tank_readings(station_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_station_time ON audit_logs(station_id, id DESC);
  `);
}

function initStationPrices(db, stationId) {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO station_prices (station_id, size_name, retail_price, wholesale_price)
    VALUES (?, ?, ?, ?)
  `);
  SIZES.forEach((size, i) => {
    stmt.run(stationId, size, DEFAULT_RETAIL[i], DEFAULT_WHOLESALE[i]);
  });
}

function getMerchantBalance(db, stationId, merchantId) {
  const invRow = db
    .prepare(
      'SELECT COALESCE(SUM(total - paid_now), 0) AS owed FROM sales WHERE station_id = ? AND merchant_id = ?'
    )
    .get(stationId, merchantId);
  const payRow = db
    .prepare(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE station_id = ? AND merchant_id = ?'
    )
    .get(stationId, merchantId);
  return roundMoney(Number(invRow.owed) - Number(payRow.paid));
}

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if connection already closed
    }
    throw err;
  }
}

module.exports = {
  SIZES,
  DEFAULT_RETAIL,
  DEFAULT_WHOLESALE,
  roundMoney,
  openDatabase,
  initStationPrices,
  getMerchantBalance,
  withTransaction,
};
