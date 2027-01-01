'use strict';

function sanitizeDetails(details) {
  if (!details || typeof details !== 'object') return null;
  const redactKeys = /password|token|secret|authorization|cookie|api.?key/i;
  const clean = {};
  for (const [k, v] of Object.entries(details)) {
    clean[k] = redactKeys.test(k) ? '[REDACTED]' : String(v).slice(0, 240);
  }
  return JSON.stringify(clean);
}

function logAudit(db, entry) {
  try {
    db.prepare(`
      INSERT INTO audit_logs (station_id, user_id, username, action, severity, ip, user_agent, details)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.stationId || null,
      entry.userId || null,
      entry.username ? String(entry.username).slice(0, 80) : null,
      String(entry.action || 'unknown').slice(0, 80),
      ['info', 'warning', 'critical'].includes(entry.severity) ? entry.severity : 'info',
      entry.ip ? String(entry.ip).slice(0, 64) : null,
      entry.userAgent ? String(entry.userAgent).slice(0, 240) : null,
      sanitizeDetails(entry.details)
    );
  } catch {
    // Logging must never crash request handling
  }
}

module.exports = { logAudit };
