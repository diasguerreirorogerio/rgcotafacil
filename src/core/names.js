'use strict';

// Parecença entre nomes de produtos (nota fiscal, pedido, lista da loja).

const { itemKey } = require('./history');

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'para', 'em']);

/** Palavras do nome, sem acento; "500 g" e "500G" viram a mesma palavra "500g". */
const words = (s) => new Set(itemKey(s, '').replace(/\|$/, '')
  .replace(/(\d+(?:[.,]\d+)?)\s*(kg|g|mg|ml|l|lt|un|m|cm)\b/g, '$1$2').replace(/\blt\b/g, 'l')
  .split(' ').filter((w) => w.length > 1 && !STOP.has(w)));

/**
 * Nota de 0 a 1 para dois nomes. A nota fiscal costuma ter nomes mais longos que a lista da loja,
 * então pesa mais o que o nome menor tem em comum.
 */
function nameScore(a, b) {
  const wa = a instanceof Set ? a : words(a);
  const wb = b instanceof Set ? b : words(b);
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  if (!common) return 0;
  return 0.7 * (common / Math.min(wa.size, wb.size)) + 0.3 * (common / Math.max(wa.size, wb.size));
}

module.exports = { words, nameScore };
