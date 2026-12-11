'use strict';

// Lê as opções de planos e cobrança das variáveis de ambiente.

const { defaultPlans } = require('./core/plans');
const { parseMoney } = require('./core/money');
const { providerFromEnv } = require('./billing');

const int = (v, def) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isInteger(n) && n >= 0 ? n : def;
};

function plansFromEnv(env) {
  const p = defaultPlans();
  p.gratis.quotesPerMonth = int(env.FREE_QUOTES_PER_MONTH, p.gratis.quotesPerMonth);
  p.gratis.users = Math.max(1, int(env.FREE_USERS, p.gratis.users));
  p.pro.users = Math.max(1, int(env.PRO_USERS, p.pro.users));
  p.pro.days = Math.max(1, int(env.PRO_DAYS, p.pro.days));
  p.gratis.stores = Math.max(1, int(env.FREE_STORES, p.gratis.stores));
  p.pro.stores = Math.max(1, int(env.PRO_STORES, p.pro.stores));
  const price = parseMoney(env.PRO_PRICE);
  if (price) p.pro.priceCents = price;
  return p;
}

function billingConfigFromEnv(env) {
  return {
    plansEnabled: env.PLANS_ENABLED !== 'false',
    plans: plansFromEnv(env),
    billingProvider: providerFromEnv(env),
    chargeMinutes: Math.max(5, int(env.PIX_EXPIRES_MINUTES, 60)),
    renewWindowDays: int(env.RENEW_WARNING_DAYS, 5),
  };
}

module.exports = { plansFromEnv, billingConfigFromEnv };
