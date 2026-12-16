'use strict';

// Desempenho dos fornecedores nas cotações: quantas vezes foram chamados e responderam, quantos itens cotaram,
// em quantos tiveram o menor preço e quanto ficaram, em média, acima do menor preço.

/**
 * items: [{ id, quote_id }]. invites: [{ id, quote_id, supplier_id, name, responded }].
 * prices: [{ invite_id, item_id, price_cents }]. bought: Map(supplier_id -> { orders, total }).
 * Só contam para "menor preço" e "acima do menor" os itens com pelo menos dois preços.
 * Devolve a lista por fornecedor, do que mais teve o menor preço para o que menos teve.
 */
function supplierPerformance({ items, invites, prices, bought = new Map() }) {
  const itemsOfQuote = new Map();
  for (const it of items) itemsOfQuote.set(it.quote_id, (itemsOfQuote.get(it.quote_id) || 0) + 1);
  const inviteById = new Map(invites.map((i) => [i.id, i]));
  const byItem = new Map();
  for (const p of prices) {
    const inv = inviteById.get(p.invite_id);
    if (!inv || !inv.responded || !(p.price_cents > 0)) continue;
    if (!byItem.has(p.item_id)) byItem.set(p.item_id, []);
    byItem.get(p.item_id).push({ supplier: inv.supplier_id, price: p.price_cents });
  }
  const stats = new Map();
  const get = (inv) => {
    if (!stats.has(inv.supplier_id)) {
      stats.set(inv.supplier_id, {
        supplier_id: inv.supplier_id, name: inv.name, invited: 0, responded: 0, asked: 0, quoted: 0, compared: 0, wins: 0, gapSum: 0, gapCount: 0,
      });
    }
    return stats.get(inv.supplier_id);
  };
  for (const inv of invites) {
    const s = get(inv);
    s.invited++;
    if (inv.responded) { s.responded++; s.asked += itemsOfQuote.get(inv.quote_id) || 0; }
  }
  for (const list of byItem.values()) {
    for (const x of list) stats.get(x.supplier).quoted++;
    if (list.length < 2) continue;
    const min = Math.min(...list.map((x) => x.price));
    for (const x of list) {
      const s = stats.get(x.supplier);
      s.compared++;
      if (x.price === min) s.wins++;
      else { s.gapSum += (x.price - min) / min; s.gapCount++; }
    }
  }
  return [...stats.values()].map((s) => {
    const b = bought.get(s.supplier_id) || { orders: 0, total: 0 };
    return {
      ...s,
      responseRate: s.invited ? s.responded / s.invited : null,
      coverage: s.asked ? s.quoted / s.asked : null,
      winRate: s.compared ? s.wins / s.compared : null,
      avgGap: s.gapCount ? s.gapSum / s.gapCount : null,
      orders: b.orders, bought: b.total,
    };
  }).sort((a, b) => (b.wins - a.wins) || ((b.winRate ?? -1) - (a.winRate ?? -1)) || (b.responded - a.responded) || a.name.localeCompare(b.name, 'pt-BR'));
}

module.exports = { supplierPerformance };
