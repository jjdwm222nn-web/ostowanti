'use strict';

require('dotenv').config();
const path = require('node:path');
const { z } = require('zod');

const boolString = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  ALLOWED_ORIGINS: z.string().default(''),
  COOKIE_SECURE: boolString.optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_HOURS: z.coerce.number().min(1).max(168).default(12),
  DATABASE_PATH: z.string().min(1).default('./data/ostowanti.db'),
  EXTERNAL_API_KEY: z.string().optional().default(''),
  EXTERNAL_API_BASE_URL: z.string().optional().default(''),
});

function loadConfig(overrides = {}) {
  const raw = { ...process.env, ...overrides };
  const parsed = envSchema.safeParse(raw);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  const cfg = parsed.data;

  if (
    cfg.NODE_ENV === 'production' &&
    /REPLACE_WITH|changeme|secret123|example/i.test(cfg.SESSION_SECRET)
  ) {
    throw new Error('SESSION_SECRET appears to be a placeholder. Refusing to start in production.');
  }

  if (cfg.EXTERNAL_API_BASE_URL) {
    const u = new URL(cfg.EXTERNAL_API_BASE_URL);
    if (cfg.NODE_ENV === 'production' && u.protocol !== 'https:') {
      throw new Error('EXTERNAL_API_BASE_URL must use HTTPS in production.');
    }
  }

  const allowedOrigins = cfg.ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const cookieSecure =
    cfg.COOKIE_SECURE !== undefined ? cfg.COOKIE_SECURE : cfg.NODE_ENV === 'production';

  const databasePath =
    cfg.DATABASE_PATH === ':memory:'
      ? ':memory:'
      : path.resolve(process.cwd(), cfg.DATABASE_PATH);

  return Object.freeze({
    ...cfg,
    allowedOrigins,
    cookieSecure,
    databasePath,
  });
}

module.exports = { loadConfig };
