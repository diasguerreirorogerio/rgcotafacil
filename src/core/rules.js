'use strict';

// Regras de compra da conta: mínimo de propostas antes de comprar e motivo quando o pedido não leva o menor preço.
// E o relatório do que foi pago acima do menor preço cotado.

const { lineTotal } = require('./money');

/** Mínimo de propostas: null quando a regra está desligada ou foi cumprida; senão { have, need }. */
function minOffersCheck(have, min) {
  const need = Number(min) || 0;
  if (need < 2 || have >= need) return null;
  return { have, need };
}

/**
 * Itens do pedido de um fornecedor que estão acima do menor preço cotado na cotação.
 * group: um item de compare().orders; perItem: compare().perItem; offers: as propostas (para o nome de quem tinha o menor).
 * Devolve [{ item, price, best, bestName, extra }], com extra = quanto o item custa a mais no pedido.
 */
function aboveLowestLines(group, perItem, offers = []) {
  const names = new Map(offers.map((o) => [o.id, o.name]));
  const out = [];
  for (const l of group.lines) {
    const row = perItem.find((r) => r.item.id === l.item.id);
    if (!row || !row.best || row.best.offerId === group.offer.id || row.best.price >= l.price) continue;
    out.push({
      item: l.item, price: l.price, best: row.best.price, bestName: names.get(row.best.offerId) || '',
      extra: lineTotal(l.price, l.item.qty) - lineTotal(row.best.price, l.item.qty),
    });
  }
  return out;
}

/**
 * Relatório: pedidos enviados com itens acima do menor preço cotado.
 * orders: [{ id, ..., lines: [{ name, unit, qty, price_cents, min_cents }] }] (min_cents: menor preço do item na cotação, ou null).
 * Devolve { rows: [{ order, lines: [{ ..., extra }], extra }], total, bought, withReason }.
 */
function aboveLowestReport(orders) {
  let total = 0; let bought = 0; let withReason = 0;
  const rows = [];
  for (const o of orders) {
    let extra = 0;
    const lines = [];
    for (const l of o.lines) {
      bought += lineTotal(l.price_cents, l.qty);
      if (l.min_cents == null || l.min_cents >= l.price_cents) continue;
      const e = lineTotal(l.price_cents, l.qty) - lineTotal(l.min_cents, l.qty);
      if (e <= 0) continue;
      extra += e;
      lines.push({ ...l, extra: e });
    }
    if (!lines.length) continue;
    total += extra;
    if (o.rule_note) withReason++;
    rows.push({ order: o, lines, extra });
  }
  rows.sort((a, b) => b.extra - a.extra);
  return { rows, total, bought, withReason, pct: bought ? Math.round((total / bought) * 1000) / 10 : null };
}

module.exports = { minOffersCheck, aboveLowestLines, aboveLowestReport };
