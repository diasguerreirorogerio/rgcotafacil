'use strict';

// Quanto a loja economizou escolhendo os preços, a partir do histórico (cotações encerradas).

/**
 * rows: linhas do histórico de preços (uma por preço cotado), de qualquer período.
 * Para cada item comprado que teve pelo menos duas ofertas:
 *   economia = (média dos preços cotados - preço pago) x quantidade
 *   sobre o mais caro = (maior preço cotado - preço pago) x quantidade
 * Devolve { quotes: [{ id, title, closedAt, paid, saved, vsMax, items }], paid, saved, vsMax, items }.
 */
function savingsSummary(rows) {
  const groups = new Map();
  for (const r of rows) {
    const qk = r.quote_id != null ? `q${r.quote_id}` : `t${r.quote_title}|${r.recorded_at}`;
    if (!groups.has(qk)) groups.set(qk, { id: r.quote_id, title: r.quote_title, closedAt: r.recorded_at, items: new Map() });
    const g = groups.get(qk);
    if (!g.items.has(r.item_key)) g.items.set(r.item_key, { prices: [], paid: null, qty: r.qty });
    const it = g.items.get(r.item_key);
    it.prices.push(r.price_cents);
    if (r.bought) { it.paid = r.price_cents; it.qty = r.qty; }
  }
  const quotes = [];
  for (const g of groups.values()) {
    const q = { id: g.id, title: g.title, closedAt: g.closedAt, paid: 0, saved: 0, vsMax: 0, items: 0 };
    for (const it of g.items.values()) {
      if (it.paid == null) continue;
      q.paid += Math.round(it.paid * it.qty);
      if (it.prices.length < 2) continue;
      const avg = it.prices.reduce((a, b) => a + b, 0) / it.prices.length;
      q.saved += Math.round((avg - it.paid) * it.qty);
      q.vsMax += Math.round((Math.max(...it.prices) - it.paid) * it.qty);
      q.items++;
    }
    if (q.paid > 0) quotes.push(q);
  }
  quotes.sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));
  const sum = (k) => quotes.reduce((a, q) => a + q[k], 0);
  return { quotes, paid: sum('paid'), saved: sum('saved'), vsMax: sum('vsMax'), items: sum('items') };
}

module.exports = { savingsSummary };
