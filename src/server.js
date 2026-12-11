'use strict';

const { openDb } = require('./db');
const { createApp } = require('./app');
const { billingConfigFromEnv } = require('./config');

const env = process.env;
const db = openDb(env.DATABASE_PATH || 'data/cotafacil.db');
const app = createApp(db, {
  allowSignup: env.ALLOW_SIGNUP !== 'false',
  publicUrl: env.PUBLIC_URL || '',
  cookieSecure: env.COOKIE_SECURE === 'true',
  sessionDays: Number(env.SESSION_DAYS) || 30,
  trustProxy: env.TRUST_PROXY === 'true' ? 1 : false,
  ...billingConfigFromEnv(env),
});

const port = Number(env.PORT) || 3000;
// HOST=127.0.0.1 deixa o app acessível só pela própria máquina (por exemplo, atrás de um proxy).
const host = env.HOST || undefined;
const server = app.listen(port, host, () => console.log(`Cota Fácil rodando em ${host || 'todas as interfaces'}, porta ${port}`));

const stop = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
