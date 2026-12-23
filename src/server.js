'use strict';

const { openDb } = require('./db');
const { createApp } = require('./app');
const { billingConfigFromEnv } = require('./config');
const { keyFor } = require('./core/secret');
const { mailFromEnv } = require('./settings');
const { backupService, cleanup, backupConfigFromEnv } = require('./manutencao');
const { offsiteConfigFromEnv, offsiteService } = require('./copia-fora');

const env = process.env;
const dbPath = env.DATABASE_PATH || 'data/cotafacil.db';
const db = openDb(dbPath);
const backupConf = backupConfigFromEnv(env, dbPath);
const backup = backupService(db, backupConf);
// Cópia fora do servidor (BACKUP_S3_*). null quando não está configurada.
const offsite = offsiteService({ config: offsiteConfigFromEnv(env), dir: backupConf.dir });
const app = createApp(db, {
  backupStatus: () => ({ ...backup.status(), offsite: offsite ? offsite.status() : null }),
  // Chave dos segredos salvos na área de administração (CONFIG_SECRET, ou arquivo ao lado do banco).
  secretKey: keyFor({ secret: env.CONFIG_SECRET, dbPath }),
  adminEmails: String(env.ADMIN_EMAILS || '').split(','),
  allowSignup: env.ALLOW_SIGNUP !== 'false',
  publicUrl: env.PUBLIC_URL || '',
  cookieSecure: env.COOKIE_SECURE === 'true',
  sessionDays: Number(env.SESSION_DAYS) || 30,
  trustProxy: env.TRUST_PROXY === 'true' ? 1 : false,
  // Quem administra precisa da verificação em duas etapas para entrar, como no RG Notas. ADMIN_2FA_REQUIRED=false desliga.
  adminTwoFactorRequired: env.ADMIN_2FA_REQUIRED !== 'false',
  // E-mail para nova senha e confirmação (SMTP_*). A tela de administração vale mais que o .env.
  mail: mailFromEnv(env),
  ...billingConfigFromEnv(env),
});

const port = Number(env.PORT) || 3000;
// HOST=127.0.0.1 deixa o app acessível só pela própria máquina (por exemplo, atrás de um proxy).
const host = env.HOST || undefined;
const server = app.listen(port, host, () => console.log(`Cota Fácil rodando em ${host || 'todas as interfaces'}, porta ${port}`));

// A cada 2 minutos confere na Efí as cobranças pendentes, caso um aviso de pagamento se perca.
const reconcile = setInterval(() => { app.reconcilePayments().catch((err) => console.error(err)); }, 2 * 60 * 1000);
reconcile.unref();

// A cada 10 minutos cria as cotações recorrentes do dia. Elas só ficam prontas na lista: nada é mandado aos fornecedores.
const recurring = setInterval(() => {
  try { app.runRecurrences(); } catch (err) { console.error('Cotações recorrentes:', err); }
}, 10 * 60 * 1000);
recurring.unref();

// A cada hora vê se é hora do resumo semanal (segunda de manhã). Só manda com o e-mail configurado em Admin.
const weekly = setInterval(() => {
  app.sendWeeklyDigests().catch((err) => console.error('Resumo semanal:', err));
  // E o aviso diário de contas atrasadas ou a vencer (a partir das 8h, uma vez por dia por pessoa).
  app.sendBillAlerts().catch((err) => console.error('Aviso de contas:', err));
}, 60 * 60 * 1000);
weekly.unref();

// Cópia de segurança uma vez por dia (confere de hora em hora) e limpeza dos logins e códigos vencidos.
const care = () => {
  try { cleanup(db); } catch (err) { console.error('Limpeza do banco:', err.message); }
  // Contas cujo prazo de exclusão terminou.
  try { app.purgeAccounts(); } catch (err) { console.error('Exclusão de contas:', err.message); }
  backup.runIfDue().then((file) => { if (file) console.log(`Cópia de segurança pronta: ${file}`); })
    .catch((err) => console.error('Cópia de segurança:', err.message))
    // Manda a mais nova para fora. Se a internet falhar, tenta de novo na próxima hora.
    .then(() => (offsite ? offsite.sendLatest(backup.latest()) : null))
    .then((name) => { if (name) console.log(`Cópia enviada para fora do servidor: ${name}`); })
    .catch((err) => console.error('Cópia fora do servidor:', err.message));
};
const firstCare = setTimeout(care, 60 * 1000);
firstCare.unref();
const caring = setInterval(care, 60 * 60 * 1000);
caring.unref();

// Ao desligar, termina o que está em andamento. Uma conexão presa não segura o desligamento por mais de 8 segundos
// (o Docker mata o processo em 10).
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const t of [reconcile, recurring, weekly, caring]) clearInterval(t);
  clearTimeout(firstCare);
  const finish = () => { db.close(); process.exit(0); };
  server.close(finish);
  server.closeIdleConnections();
  setTimeout(finish, 8000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
