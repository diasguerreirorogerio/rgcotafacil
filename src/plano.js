'use strict';
// Muda o plano de uma loja na mão, sem pagamento (cortesia, teste ou acerto).
// Uso:
//   npm run plano -- email@loja.com pro 30     dá 30 dias de Pro (soma ao que já tiver)
//   npm run plano -- email@loja.com pro        Pro sem vencimento
//   npm run plano -- email@loja.com gratis     volta para o Grátis
//   npm run plano -- email@loja.com            mostra o plano atual

const { openDb } = require('./db');
const { billingService } = require('./billing/service');
const { plansFromEnv } = require('./config');
const { extendPeriod } = require('./core/plans');

const [email, plan, daysArg] = process.argv.slice(2);
if (!email) { console.log('Uso: npm run plano -- email [pro [dias] | gratis]'); process.exit(1); }
const db = openDb(process.env.DATABASE_PATH || 'data/cotafacil.db');
const user = db.prepare('SELECT id, owner_id, shop_name FROM users WHERE email = ?').get(email);
if (!user) { console.log(`Nenhuma conta com o e-mail ${email}.`); process.exit(1); }
const accountId = user.owner_id || user.id;
const billing = billingService(db, { plans: plansFromEnv(process.env) });

if (plan === 'gratis') {
  billing.setManual(accountId, 'gratis', null);
} else if (plan === 'pro') {
  const days = Number(daysArg);
  if (daysArg && !(Number.isInteger(days) && days > 0)) { console.log('Dias precisa ser um número inteiro.'); process.exit(1); }
  if (days) {
    const sub = billing.subOf(accountId);
    const end = extendPeriod(sub && sub.plan === 'pro' ? sub.current_period_end : null, new Date(), days);
    db.prepare(`INSERT INTO subscriptions (account_id, plan, current_period_end, source) VALUES (?, 'pro', ?, 'manual')
      ON CONFLICT(account_id) DO UPDATE SET plan = 'pro', current_period_end = excluded.current_period_end, source = 'manual', updated_at = datetime('now')`)
      .run(accountId, end);
  } else {
    billing.setManual(accountId, 'pro', null);
  }
} else if (plan) {
  console.log('Plano precisa ser "pro" ou "gratis".'); process.exit(1);
}
const sub = billing.subOf(accountId);
console.log(`${user.shop_name}: plano ${billing.planOf(accountId)}${sub && sub.current_period_end ? `, vence em ${sub.current_period_end} (UTC)` : ''}.`);
