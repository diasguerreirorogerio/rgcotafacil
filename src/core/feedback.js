'use strict';

// Retorno para os fornecedores que não ganharam (ou ganharam só parte) de uma cotação: em quais itens outro foi mais barato
// e por quanto, em porcentagem. Não diz quem ganhou nem o preço do concorrente.

/**
 * offers: compare() offers; perItem: compare().perItem. Devolve, por fornecedor que respondeu e perdeu algum item:
 * [{ offer, won: n, lost: [{ item, price, best, pct }], all }] (all: não ganhou nenhum item).
 */
function lostByOffer(offers, perItem) {
  const out = [];
  for (const offer of offers) {
    let won = 0;
    const lost = [];
    for (const row of perItem) {
      const mine = row.prices[offer.id];
      if (mine == null || !row.choice) continue;
      if (row.choice.offerId === offer.id) { won++; continue; }
      const best = row.choice.price;
      lost.push({ item: row.item, price: mine, best, pct: best > 0 ? Math.round(((mine - best) / best) * 100) : null });
    }
    if (lost.length) out.push({ offer, won, lost, all: won === 0 });
  }
  return out;
}

/** Texto para o WhatsApp. withPct: diz quanto, em %, o preço ficou acima nos itens perdidos. */
function feedbackText({ shop, title, supplierName, won, lost, withPct = true }) {
  const head = `Olá, ${supplierName}! Aqui é do ${shop}. Obrigado por responder a cotação “${title}”.`;
  const above = lost.filter((l) => l.pct != null && l.pct > 0);
  const same = lost.filter((l) => !(l.pct > 0));
  const lines = above.map((l) => `• ${l.item.name}${withPct ? `: seu preço ficou ${l.pct}% acima` : ''}`);
  if (same.length) lines.push(...same.map((l) => `• ${l.item.name}: preço igual, fechamos com quem respondeu antes ou com outra condição`));
  const intro = won ? `Fechamos ${won === 1 ? '1 item' : `${won} itens`} com vocês. Nestes, outro fornecedor teve preço melhor:`
    : 'Desta vez fechamos com outro fornecedor. Nestes itens, o preço de vocês ficou acima:';
  return `${head}\n${intro}\n${lines.join('\n')}\n\nSe puderem melhorar nesses itens, contem com a gente na próxima cotação.`;
}

module.exports = { lostByOffer, feedbackText };
