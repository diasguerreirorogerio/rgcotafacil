'use strict';

// Quanto vale hoje um pagamento feito daqui a alguns dias: pagar 30 dias depois é mais barato que pagar à vista,
// porque o dinheiro fica no caixa (ou deixa de pagar juros) nesse tempo. A taxa é a do mês, informada pela loja.

const { parseTerms, splitAmount } = require('./payterms');

/**
 * Valor de hoje (centavos) de um total pago conforme a condição escrita. rateBp: taxa ao mês em centésimos de por cento
 * (150 = 1,5% ao mês). Devolve { value, days, known }: days são os prazos das parcelas.
 */
function presentValue(totalCents, termsText, rateBp) {
  const { days, known } = parseTerms(termsText);
  const r = Math.max(0, Number(rateBp) || 0) / 10000;
  const parts = splitAmount(totalCents, days.length);
  const value = Math.round(parts.reduce((sum, amount, i) => sum + amount / Math.pow(1 + r, days[i] / 30), 0));
  return { value, days, known };
}

/** Prazo médio (dias) das parcelas iguais. */
const averageDays = (days) => (days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : 0);

/** "1,5%" a partir de 150. */
const rateLabel = (bp) => `${(Number(bp) / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;

/** Lê "1,5", "1.5" ou "1,5%" em centésimos de por cento; null se vazio, NaN se inválido ou fora de 0 a 20%. */
function parseRate(input) {
  const t = String(input ?? '').trim().replace('%', '').replace(',', '.');
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  const n = Number(t);
  if (!Number.isFinite(n) || n > 20) return NaN;
  return Math.round(n * 100);
}

module.exports = { presentValue, averageDays, rateLabel, parseRate };
