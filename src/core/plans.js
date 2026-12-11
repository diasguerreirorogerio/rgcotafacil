'use strict';

// Regras dos planos, sem banco nem tela. Datas no banco ficam em UTC, no formato "AAAA-MM-DD HH:MM:SS".

const DAY = 24 * 60 * 60 * 1000;

function defaultPlans() {
  return {
    gratis: { id: 'gratis', label: 'Grátis', quotesPerMonth: 5, users: 1, stores: 1, priceCents: 0 },
    pro: { id: 'pro', label: 'Pro', quotesPerMonth: null, users: 5, stores: 3, priceCents: 3990, days: 30 },
  };
}

const toSql = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const fromSql = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}Z`) : null);

/** Mês corrente no fuso de São Paulo, "AAAA-MM", para contar as cotações do mês. */
function monthKey(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7);
}

/** 'pro' enquanto a assinatura não venceu; depois volta sozinho para 'gratis'. Sem data de fim, não vence. */
function effectivePlan(sub, now = new Date()) {
  if (!sub || sub.plan !== 'pro') return 'gratis';
  if (!sub.current_period_end) return 'pro';
  return fromSql(sub.current_period_end) > now ? 'pro' : 'gratis';
}

/** Dias inteiros até vencer (arredonda para cima). null sem data. */
function daysLeft(sub, now = new Date()) {
  if (!sub || !sub.current_period_end) return null;
  return Math.ceil((fromSql(sub.current_period_end) - now) / DAY);
}

/** Pagou de novo: soma os dias a partir do vencimento atual, ou de agora se já venceu. */
function extendPeriod(currentEnd, now, days) {
  const end = fromSql(currentEnd);
  const base = end && end > now ? end : now;
  return toSql(base.getTime() + days * DAY);
}

/** Pode criar mais uma cotação neste mês? */
function canCreateQuote(limits, usedThisMonth) {
  return limits.quotesPerMonth == null || usedThisMonth < limits.quotesPerMonth;
}

/**
 * Um acesso extra (que não é o dono) pode entrar? memberIndex é a posição dele entre os
 * acessos extras da loja, em ordem de criação, começando em 0.
 */
function seatAllowed(limits, memberIndex) {
  return memberIndex < limits.users - 1;
}

/** Mostra o aviso de renovação quando faltam windowDays dias ou menos. */
function shouldRenew(sub, now = new Date(), windowDays = 5) {
  if (effectivePlan(sub, now) !== 'pro') return false;
  const left = daysLeft(sub, now);
  return left != null && left <= windowDays;
}

module.exports = {
  defaultPlans, toSql, fromSql, monthKey, effectivePlan, daysLeft, extendPeriod, canCreateQuote, seatAllowed, shouldRenew,
};
