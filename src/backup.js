'use strict';
// Faz uma cópia de segurança do banco agora, mesmo com o sistema no ar.
// Uso: npm run backup

const fs = require('node:fs');
const Database = require('better-sqlite3');
const { backupService, backupConfigFromEnv } = require('./manutencao');

const dbPath = process.env.DATABASE_PATH || 'data/cotafacil.db';
if (!fs.existsSync(dbPath)) { console.error(`Não achei o banco em ${dbPath}.`); process.exit(1); }
const db = new Database(dbPath);
backupService(db, backupConfigFromEnv(process.env, dbPath)).run()
  .then((file) => { console.log(`Cópia pronta: ${file}`); })
  .catch((err) => { console.error(`A cópia falhou: ${err.message}`); process.exitCode = 1; })
  .finally(() => db.close());
