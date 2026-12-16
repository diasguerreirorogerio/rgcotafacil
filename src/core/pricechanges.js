'use strict';

// Mudanças de preço que o fornecedor faz depois de já ter respondido a cotação.

/**
 * before e after: { [itemId]: centavos }. Devolve [{ itemId, old, new }] para os preços que mudaram ou saíram
 * (new = null). Item que não tinha preço e ganhou um não é mudança: é a resposta sendo completada.
 */
function diffPrices(before, after) {
  const out = [];
  for (const [id, old] of Object.entries(before || {})) {
    if (old == null) continue;
    const now = after && after[id] != null ? after[id] : null;
    if (now !== old) out.push({ itemId: Number(id), old, new: now });
  }
  return out;
}

module.exports = { diffPrices };
