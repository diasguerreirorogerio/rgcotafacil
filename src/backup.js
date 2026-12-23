'use strict';
// Faz uma cópia de segurança do banco agora, mesmo com o sistema no ar, e manda para fora do servidor se estiver configurado.
// Uso: npm run backup

const fs = require('node:fs');
const Database = require('better-sqlite3');
const { backupService, backupConfigFromEnv } = require('./manutencao');
const { offsiteConfigFromEnv, offsiteService } = require('./copia-fora');

const dbPath = process.env.DATABASE_PATH || 'data/cotafacil.db';
if (!fs.existsSync(dbPath)) { console.error(`Não achei o banco em ${dbPath}.`); process.exit(1); }
const db = new Database(dbPath);
const conf = backupConfigFromEnv(process.env, dbPath);
const offsite = offsiteService({ config: offsiteConfigFromEnv(process.env), dir: conf.dir });

(async () => {
  const file = await backupService(db, conf).run();
  console.log(`Cópia pronta: ${file}`);
  if (!offsite) return;
  if (offsite.error) throw new Error(offsite.error);
  await offsite.sendLatest(file);
  console.log('Cópia cifrada enviada para fora do servidor.');
})().catch((err) => { console.error(`A cópia falhou: ${err.message}`); process.exitCode = 1; }).finally(() => db.close());
