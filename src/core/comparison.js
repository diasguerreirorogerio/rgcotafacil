'use strict';

const { lineTotal } = require('./money');

/**
 * Compara as respostas dos fornecedores para uma lista de compras.
 *
 * items:  [{ id, name, qty, unit }]
 * offers: [{ id, name, prices: { [itemId]: centavos | null } , ... }]  (só fornecedores que responderam)
 * picks:  { [itemId]: offerId }  escolhas manuais do lojista; sem escolha vale o menor preço
 * options.minSavingsCents: economia mínima para valer a pena dividir o pedido (padrão R$ 20,00)
 *
 * Empates de preço ficam com o fornecedor que aparece primeiro em offers.
 */
function compare(items, offers, picks = {}, options = {}) {
  const minSavingsCents = options.minSavingsCents ?? 2000;
  const priceOf = (offer, item) => {
    const p = offer.prices ? offer.prices[item.id] : null;
    return Number.isInteger(p) && p >= 0 ? p : null;
  };

  const perItem = items.map((item) => {
    let best = null;
    const prices = {};
    for (const offer of offers) {
      const p = priceOf(offer, item);
      prices[offer.id] = p;
      if (p != null && (best == null || p < best.price)) best = { offerId: offer.id, price: p };
    }
    let choice = best;
    const picked = picks[item.id];
    if (picked != null && prices[picked] != null) choice = { offerId: picked, price: prices[picked] };
    return {
      item,
      prices,
      best,
      choice,
      manual: Boolean(choice && best && choice.offerId !== best.offerId),
      subtotal: choice ? lineTotal(choice.price, item.qty) : null,
    };
  });

  const perSupplier = offers.map((offer) => {
    let total = 0;
    let count = 0;
    for (const item of items) {
      const p = priceOf(offer, item);
      if (p != null) { total += lineTotal(p, item.qty); count++; }
    }
    return { offer, total, count, full: items.length > 0 && count === items.length };
  });

  const groups = new Map();
  let split = 0;
  let missing = 0;
  for (const row of perItem) {
    if (!row.choice) { missing++; continue; }
    split += row.subtotal;
    if (!groups.has(row.choice.offerId)) groups.set(row.choice.offerId, { total: 0, lines: [] });
    const g = groups.get(row.choice.offerId);
    g.total += row.subtotal;
    g.lines.push({ item: row.item, price: row.choice.price, subtotal: row.subtotal });
  }
  // Mantém a ordem dos fornecedores.
  const orders = offers
    .filter((o) => groups.has(o.id))
    .map((offer) => ({ offer, ...groups.get(offer.id) }));

  const fulls = perSupplier.filter((s) => s.full).sort((a, b) => a.total - b.total);
  const single = fulls[0] || null;
  const savings = single ? single.total - split : null;

  return {
    perItem,
    perSupplier,
    orders,
    split,
    missing,
    single,
    savings,
    suggestion: suggest({ offers, items, orders, single, savings, missing, minSavingsCents }),
  };
}

function suggest({ offers, items, orders, single, savings, minSavingsCents }) {
  if (!offers.length) return { kind: 'sem_respostas' };
  if (!items.length) return { kind: 'lista_vazia' };
  if (!single) return { kind: 'dividir_obrigatorio' };
  if (orders.length <= 1) return { kind: 'um_fornecedor', offerId: orders[0] ? orders[0].offer.id : single.offer.id };
  if (savings >= minSavingsCents) return { kind: 'dividir', savings };
  return { kind: 'dividir_nao_compensa', savings: Math.max(savings, 0), offerId: single.offer.id };
}

module.exports = { compare };
