'use strict';

// Bonificação: unidades que o fornecedor manda de graça junto com a quantidade pedida ("leve 12, pague 10").
// O preço por unidade "de verdade" é o que a loja paga dividido por tudo o que chega.

const { formatQtyNumber } = require('./money');

const MAX_BONUS = 100000;

/** "2" ou "1,5" -> número de unidades grátis; vazio, zero ou inválido -> null. */
function parseBonus(input) {
  let s = String(input ?? '').trim().replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s) * 1000) / 1000;
  return n > 0 && n <= MAX_BONUS ? n : null;
}

/** Preço por unidade contando a bonificação: preço × quantidade ÷ (quantidade + grátis), em centavos. */
function effectiveCents(priceCents, qty, bonus) {
  if (!(bonus > 0) || !(qty > 0) || !Number.isInteger(priceCents)) return priceCents;
  return Math.round((priceCents * qty) / (qty + bonus));
}

/** Texto curto para mostrar junto da marca: "+2 grátis (bonificação)". */
const bonusLabel = (bonus) => `+${formatQtyNumber(bonus)} grátis (bonificação)`;

/**
 * Itens em que algum fornecedor deu bonificação, com o preço por unidade de cada proposta contando as unidades grátis.
 * items: [{ id, name, qty, unit }]; offers: [{ id, name, prices, bonus: { [itemId]: n } }]; perItem: compare().perItem.
 * Devolve [{ item, options: [{ offerId, name, price, bonus, eff }], best, choiceId, choiceEff, changes }].
 * best é a proposta de menor preço por unidade (empate: a que vem primeiro); changes: a escolha atual não é a melhor.
 */
function bonusRows(items, offers, perItem) {
  const rows = [];
  for (const item of items) {
    const withBonus = offers.some((o) => o.bonus && o.bonus[item.id] > 0 && o.prices && Number.isInteger(o.prices[item.id]));
    if (!withBonus) continue;
    const options = offers
      .filter((o) => o.prices && Number.isInteger(o.prices[item.id]))
      .map((o) => {
        const bonus = (o.bonus && o.bonus[item.id]) || 0;
        return { offerId: o.id, name: o.name, price: o.prices[item.id], bonus, eff: effectiveCents(o.prices[item.id], item.qty, bonus) };
      });
    let best = null;
    for (const op of options) if (!best || op.eff < best.eff) best = op;
    const row = perItem.find((r) => r.item.id === item.id);
    const choiceId = row && row.choice ? row.choice.offerId : null;
    const chosen = options.find((op) => op.offerId === choiceId) || null;
    rows.push({ item, options, best, choiceId, choiceEff: chosen ? chosen.eff : null, changes: !!(best && chosen && best.eff < chosen.eff) });
  }
  return rows;
}

module.exports = { parseBonus, effectiveCents, bonusLabel, bonusRows, MAX_BONUS };
