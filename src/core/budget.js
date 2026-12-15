'use strict';

// Orçamento mensal por categoria: quanto a loja quer gastar em cada categoria e quanto já gastou no mês.

const { cleanCategory } = require('./categories');

const NO_CATEGORY = 'Sem categoria';
const catKey = (c) => (cleanCategory(c) || NO_CATEGORY).toLocaleLowerCase('pt-BR');

/** Soma por categoria. list: [{ category, total }]. Devolve Map(chave -> { name, total }). */
function sumByCategory(list) {
  const map = new Map();
  for (const x of list) {
    const name = cleanCategory(x.category) || NO_CATEGORY;
    const k = catKey(name);
    if (!map.has(k)) map.set(k, { name, total: 0 });
    map.get(k).total += x.total;
  }
  return map;
}

/**
 * budgets: [{ category, amount_cents }]. spent e extra: Map vindo de sumByCategory (extra é a compra que ainda vai entrar).
 * Devolve uma linha por orçamento, com o gasto, a parte usada e o nível: ok, perto (80% ou mais) ou passou.
 */
function budgetStatus(budgets, spent, extra = new Map()) {
  return budgets.map((b) => {
    const k = catKey(b.category);
    const s = (spent.get(k) || {}).total || 0;
    const e = (extra.get(k) || {}).total || 0;
    const total = s + e;
    const pct = b.amount_cents ? Math.round((total / b.amount_cents) * 100) : 0;
    return {
      category: b.category, amount: b.amount_cents, spent: s, extra: e, total, pct, left: b.amount_cents - total,
      level: total > b.amount_cents ? 'passou' : pct >= 80 ? 'perto' : 'ok',
    };
  }).sort((a, b) => a.category.localeCompare(b.category, 'pt-BR'));
}

module.exports = { NO_CATEGORY, catKey, sumByCategory, budgetStatus };
