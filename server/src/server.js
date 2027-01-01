'use strict';

const { loadConfig } = require('./env');
const { openDatabase } = require('./db');
const { createApp } = require('./app');

const config = loadConfig();
const db = openDatabase(config.databasePath);
const app = createApp(db, config);

const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`Ostowanti secure server listening on http://${config.HOST}:${config.PORT} (${config.NODE_ENV})`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
