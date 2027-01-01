'use strict';

const { loadConfig } = require('./env');
const { openDatabase, initStationPrices } = require('./db');
const { hashPassword, newId, generateStrongPassword } = require('./crypto');
const { logAudit } = require('./audit');

async function seed() {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);

  const superAdminUsername = process.env.SEED_SUPER_ADMIN_USER || 'superadmin';
  const superAdminPassword = process.env.SEED_SUPER_ADMIN_PASSWORD || generateStrongPassword();

  const existingSuper = db
    .prepare('SELECT id FROM users WHERE username = ?')
    .get(superAdminUsername);

  if (!existingSuper) {
    const id = newId('usr');
    const hash = await hashPassword(superAdminPassword);
    db.prepare(`
      INSERT INTO users (id, station_id, username, full_name, role, password_hash)
      VALUES (?, NULL, ?, ?, 'super_admin', ?)
    `).run(id, superAdminUsername, 'مدير النظام العام', hash);

    logAudit(db, {
      userId: id,
      username: superAdminUsername,
      action: 'seed_super_admin_created',
      severity: 'info',
    });

    console.log('Created super_admin:');
    console.log(`  username: ${superAdminUsername}`);
    if (!process.env.SEED_SUPER_ADMIN_PASSWORD) {
      console.log(`  password: ${superAdminPassword}`);
    }
  } else {
    console.log(`super_admin "${superAdminUsername}" already exists — skipped.`);
  }

  // Optional demo station (only if SEED_DEMO_STATION=true)
  if (process.env.SEED_DEMO_STATION === 'true') {
    const slug = 'station-1';
    let station = db.prepare('SELECT id FROM stations WHERE slug = ?').get(slug);
    if (!station) {
      const stationId = newId('st');
      db.prepare('INSERT INTO stations (id, name, slug, status) VALUES (?, ?, ?, ?)')
        .run(stationId, 'محطة أسطوانتي الرئيسية', slug, 'active');
      initStationPrices(db, stationId);
      station = { id: stationId };

      const adminUser = 'admin1';
      const adminPass = generateStrongPassword();
      db.prepare(`
        INSERT INTO users (id, station_id, username, full_name, role, password_hash)
        VALUES (?, ?, ?, ?, 'station_admin', ?)
      `).run(newId('usr'), stationId, adminUser, 'مدير المحطة 1', await hashPassword(adminPass));

      const cashierUser = 'cashier1';
      const cashierPass = generateStrongPassword();
      db.prepare(`
        INSERT INTO users (id, station_id, username, full_name, role, password_hash)
        VALUES (?, ?, ?, ?, 'cashier', ?)
      `).run(newId('usr'), stationId, cashierUser, 'موظف التعبئة 1', await hashPassword(cashierPass));

      console.log('Created demo station "محطة أسطوانتي الرئيسية":');
      console.log(`  station_admin -> username: ${adminUser} | password: ${adminPass}`);
      console.log(`  cashier       -> username: ${cashierUser} | password: ${cashierPass}`);
    }
  }

  console.log('Seed completed cleanly.');
  db.close();
}

seed().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
