'use strict';

// Sugestão de reposição: o que está acabando, pelo estoque informado ou pelo ritmo das compras.

const DAY = 24 * 60 * 60 * 1000;
const dayOf = (sql) => String(sql || '').slice(0, 10);
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / DAY);

/**
 * products: produtos da conta ({ item_key, name, unit, qty, stock_qty, min_qty, category }).
 * bought: linhas do histórico com bought = 1 ({ item_key, qty, recorded_at }).
 * today: "AAAA-MM-DD". aheadDays: avisa este tanto de dias antes da data esperada.
 *
 * Devolve [{ product, reason: 'estoque' | 'ritmo', qty, lastDay, everyDays, dueInDays }], os mais urgentes primeiro.
 * - estoque: tem estoque mínimo e o estoque atual chegou nele.
 * - ritmo: comprado em pelo menos 3 dias diferentes e já passou (ou está perto) o intervalo de costume.
 */
function restockSuggestions(products, bought, today, { aheadDays = 2 } = {}) {
  const byKey = new Map();
  for (const r of bought) {
    if (!byKey.has(r.item_key)) byKey.set(r.item_key, new Map());
    const days = byKey.get(r.item_key);
    const d = dayOf(r.recorded_at);
    days.set(d, (days.get(d) || 0) + Number(r.qty || 0));
  }
  const out = [];
  for (const p of products) {
    const days = byKey.get(p.item_key);
    const sorted = days ? [...days.keys()].sort() : [];
    const lastDay = sorted.length ? sorted[sorted.length - 1] : null;
    const avgQty = sorted.length ? [...days.values()].reduce((a, b) => a + b, 0) / sorted.length : null;
    const tracked = p.min_qty != null && p.stock_qty != null;
    if (tracked && p.stock_qty <= p.min_qty) {
      // Repõe até o dobro do mínimo, ou a quantidade de costume se for maior.
      const need = Math.max(p.min_qty * 2 - p.stock_qty, p.qty || 0, 1);
      out.push({ product: p, reason: 'estoque', qty: round(need), lastDay, everyDays: null, dueInDays: -1 });
      continue;
    }
    // Quem controla estoque e ainda tem acima do mínimo não precisa da estimativa.
    if (tracked || sorted.length < 3) continue;
    const gaps = [];
    for (let i = 1; i < sorted.length; i++) gaps.push(daysBetween(sorted[i - 1], sorted[i]));
    // Mediana dos intervalos: uma compra fora do comum não muda tanto.
    const g = [...gaps].sort((a, b) => a - b);
    const everyDays = g.length % 2 ? g[(g.length - 1) / 2] : Math.round((g[g.length / 2 - 1] + g[g.length / 2]) / 2);
    if (everyDays < 1) continue;
    const dueInDays = everyDays - daysBetween(lastDay, today);
    if (dueInDays > aheadDays) continue;
    out.push({ product: p, reason: 'ritmo', qty: round(avgQty || p.qty || 1), lastDay, everyDays, dueInDays });
  }
  return out.sort((a, b) => a.dueInDays - b.dueInDays || a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

const round = (n) => Math.round(n * 1000) / 1000;

module.exports = { restockSuggestions, daysBetween };
