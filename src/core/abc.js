'use strict';

// Curva ABC das compras: os poucos produtos que somam a maior parte do gasto (A), os do meio (B) e o resto (C).

const { lineTotal } = require('./money');

const LIMITS = { A: 0.8, B: 0.95 };

/**
 * rows: linhas compradas do histórico [{ item_key, item_name, unit, qty, price_cents, recorded_at }].
 * Devolve { total, items: [{ key, name, unit, qty, total, share, cum, cls, buys }], classes: { A, B, C: { count, total, share } } }.
 * Um produto é A enquanto o acumulado antes dele está abaixo de 80% do gasto, B até 95% e C depois.
 */
function abcCurve(rows) {
  const by = new Map();
  for (const r of rows) {
    const v = lineTotal(r.price_cents, r.qty);
    let x = by.get(r.item_key);
    if (!x) { x = { key: r.item_key, name: r.item_name, unit: r.unit, qty: 0, total: 0, buys: 0, last: '' }; by.set(r.item_key, x); }
    x.qty += r.qty;
    x.total += v;
    x.buys++;
    // O nome que aparece é o da compra mais recente.
    if (!x.last || r.recorded_at >= x.last) { x.last = r.recorded_at; x.name = r.item_name; }
  }
  const items = [...by.values()].filter((x) => x.total > 0).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'pt-BR'));
  const total = items.reduce((a, x) => a + x.total, 0);
  const classes = { A: { count: 0, total: 0, share: 0 }, B: { count: 0, total: 0, share: 0 }, C: { count: 0, total: 0, share: 0 } };
  let acc = 0;
  for (const x of items) {
    const before = total ? acc / total : 0;
    x.cls = before < LIMITS.A ? 'A' : before < LIMITS.B ? 'B' : 'C';
    acc += x.total;
    x.share = total ? x.total / total : 0;
    x.cum = total ? acc / total : 0;
    x.qty = Math.round(x.qty * 1000) / 1000;
    classes[x.cls].count++;
    classes[x.cls].total += x.total;
    delete x.last;
  }
  for (const c of Object.values(classes)) c.share = total ? c.total / total : 0;
  return { total, items, classes };
}

module.exports = { abcCurve, LIMITS };
