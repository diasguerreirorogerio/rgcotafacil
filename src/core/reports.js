'use strict';

// Relatórios de gasto: o que foi comprado (bought = 1 no histórico), por mês, por fornecedor e por produto.

const { lineTotal } = require('./money');
const { spMonth } = require('./dates');

const sqlDate = (s) => new Date(`${String(s).replace(' ', 'T')}Z`);
const spend = (r) => lineTotal(r.price_cents, r.qty);

/** months: ["AAAA-MM", ...] em ordem. Devolve [{ month, total, lines }]. */
function byMonth(rows, months) {
  const map = new Map(months.map((m) => [m, { month: m, total: 0, lines: 0 }]));
  for (const r of rows) {
    if (!r.bought) continue;
    const m = map.get(spMonth(sqlDate(r.recorded_at)));
    if (!m) continue;
    m.total += spend(r);
    m.lines++;
  }
  return [...map.values()];
}

/** Gasto por fornecedor, do maior para o menor, com a parte de cada um no total. */
function bySupplier(rows) {
  const map = new Map();
  let all = 0;
  for (const r of rows) {
    if (!r.bought) continue;
    const k = r.supplier_name;
    if (!map.has(k)) map.set(k, { name: k, total: 0, lines: 0, quotes: new Set() });
    const s = map.get(k);
    const v = spend(r);
    s.total += v; s.lines++; s.quotes.add(r.quote_id ? `q${r.quote_id}` : r.nfe_id ? `n${r.nfe_id}` : r.quote_title);
    all += v;
  }
  return [...map.values()]
    .map((s) => ({ name: s.name, total: s.total, lines: s.lines, purchases: s.quotes.size, share: all ? Math.round((s.total / all) * 1000) / 10 : 0 }))
    .sort((a, b) => b.total - a.total);
}

/** Gasto por produto (mesmo nome e unidade), do maior para o menor. */
function byProduct(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!r.bought) continue;
    if (!map.has(r.item_key)) map.set(r.item_key, { key: r.item_key, name: r.item_name, unit: r.unit, total: 0, qty: 0, lines: 0 });
    const p = map.get(r.item_key);
    p.name = r.item_name;
    p.total += spend(r); p.qty += r.qty; p.lines++;
  }
  return [...map.values()]
    .map((p) => ({ ...p, qty: Math.round(p.qty * 1000) / 1000, avg: p.qty ? Math.round(p.total / p.qty) : 0 }))
    .sort((a, b) => b.total - a.total);
}

/** Gasto por categoria (o nome da categoria vem de fora, pela chave do produto). */
function byCategory(rows, categoryOf) {
  const map = new Map();
  let all = 0;
  for (const r of rows) {
    if (!r.bought) continue;
    const c = categoryOf(r.item_key) || 'Sem categoria';
    const v = spend(r);
    map.set(c, (map.get(c) || 0) + v);
    all += v;
  }
  return [...map.entries()].map(([name, total]) => ({ name, total, share: all ? Math.round((total / all) * 1000) / 10 : 0 }))
    .sort((a, b) => b.total - a.total);
}

module.exports = { byMonth, bySupplier, byProduct, byCategory };
