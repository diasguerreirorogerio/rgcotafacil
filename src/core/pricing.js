'use strict';

// Preço-alvo de compra e preço de venda com margem. Valores em centavos.

const { lineTotal } = require('./money');

/** Arredonda para cima até o próximo múltiplo de 10 centavos (12,34 -> 12,40). */
const roundUp10 = (cents) => Math.ceil(cents / 10) * 10;

/** Preço de venda sugerido: custo mais o acréscimo (markup) em %, arredondado para cima de 10 em 10 centavos. */
function suggestedSale(cost, pct) {
  if (!(cost > 0) || !(pct >= 0)) return null;
  return roundUp10(Math.round(cost * (1 + pct / 100)));
}

/** Margem sobre a venda, em %: quanto da venda sobra depois do custo. */
function marginPct(cost, sale) {
  if (!(sale > 0) || cost == null) return null;
  return Math.round(((sale - cost) / sale) * 1000) / 10;
}

/** Acréscimo sobre o custo (markup), em %. */
function markupPct(cost, sale) {
  if (!(cost > 0) || sale == null) return null;
  return Math.round(((sale - cost) / cost) * 1000) / 10;
}

/**
 * Custo por unidade de venda: o preço pago pela embalagem de compra dividido pelas unidades que vêm nela
 * (caixa com 12: o custo de cada unidade é o preço da caixa dividido por 12). Sem unidades por embalagem, é o próprio preço.
 */
function unitCost(product, cost) {
  if (cost == null) return null;
  const pack = Number(product && product.pack_qty);
  return pack > 1 ? Math.round(cost / pack) : cost;
}

/**
 * Linhas da tela de preços de venda.
 * products: linhas da tabela products. lastPaid: Map(item_key -> { price_cents, recorded_at, supplier_name }).
 * defaultPct: acréscimo padrão da conta. categoryPcts: Map(categoria -> %).
 * Só entram produtos com custo conhecido ou com preço de venda.
 * low: o preço de venda ficou abaixo do custo mais o acréscimo desejado.
 * costChanged: o custo mudou depois da última vez que o preço de venda foi salvo.
 */
function pricingRows(products, lastPaid, { defaultPct = 30, categoryPcts = new Map() } = {}) {
  const rows = [];
  for (const p of products) {
    const last = lastPaid.get(p.item_key) || null;
    // Com unidades por embalagem, o custo é o de cada unidade vendida.
    const cost = last ? unitCost(p, last.price_cents) : null;
    if (cost == null && p.sale_cents == null) continue;
    const pct = categoryPcts.has(p.category) ? categoryPcts.get(p.category) : defaultPct;
    const sale = p.sale_cents;
    const minimum = cost != null ? Math.round(cost * (1 + pct / 100)) : null;
    rows.push({
      product: p, cost, packCost: last ? last.price_cents : null, costAt: last ? last.recorded_at : null, supplier: last ? last.supplier_name : '', pct,
      suggested: suggestedSale(cost, pct), sale, margin: marginPct(cost, sale), markup: markupPct(cost, sale),
      low: sale != null && minimum != null && sale < minimum,
      belowCost: sale != null && cost != null && sale < cost,
      costChanged: sale != null && !!last && !!p.sale_updated_at && last.recorded_at > p.sale_updated_at,
    });
  }
  const rank = (r) => (r.belowCost ? 0 : r.low ? 1 : r.costChanged ? 2 : r.sale == null ? 3 : 4);
  return rows.sort((a, b) => rank(a) - rank(b) || a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

/**
 * Itens da comparação cujo preço escolhido passou do preço-alvo.
 * perItem: cmp.perItem. targets: Map(itemId -> centavos).
 * Devolve { rows: [{ item, target, price, over }], over } (over: quanto passa, já vezes a quantidade).
 */
function targetCheck(perItem, targets) {
  const rows = [];
  for (const r of perItem) {
    const target = targets.get(r.item.id);
    if (target == null || !r.choice || r.choice.price <= target) continue;
    rows.push({ item: r.item, target, price: r.choice.price, over: lineTotal(r.choice.price - target, r.item.qty) });
  }
  return { rows, over: rows.reduce((a, r) => a + r.over, 0) };
}

module.exports = { unitCost, roundUp10, suggestedSale, marginPct, markupPct, pricingRows, targetCheck };
