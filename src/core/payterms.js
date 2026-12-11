'use strict';

// Lê a condição de pagamento escrita pelo fornecedor ("Boleto 28/56 dias", "À vista no Pix", "30 dias")
// e calcula os vencimentos de cada parcela.

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Devolve { days: [dias depois da compra para cada parcela], known }.
 * known = false quando não deu para entender: vale como pagamento no dia, para alguém conferir.
 */
function parseTerms(text) {
  const t = plain(text).trim();
  if (!t) return { days: [0], known: false };
  // "3x no boleto": parcelas a cada 30 dias. "Cartão 3x" é pago no cartão, na hora.
  const card = /cart[a]o|credito|debito/.test(t);
  if (/\b(a vista|avista|pix|dinheiro|antecipado|na entrega|contra entrega)\b/.test(t) || (card && !/\d+\s*dias?/.test(t))) {
    return { days: [0], known: true };
  }
  const times = t.match(/\b(\d{1,2})\s*x\b/);
  if (times && !/\d+\s*\/\s*\d+/.test(t)) {
    const n = Math.min(Number(times[1]), 24);
    if (n >= 1) return { days: Array.from({ length: n }, (_, i) => 30 * (i + 1)), known: true };
  }
  const nums = (t.match(/\d{1,3}/g) || []).map(Number).filter((d) => d >= 0 && d <= 365);
  if (nums.length) {
    const days = [...new Set(nums)].sort((a, b) => a - b).slice(0, 24);
    return { days, known: true };
  }
  return { days: [0], known: false };
}

/** Divide o valor em n parcelas de centavos inteiros; a diferença dos centavos fica na primeira. */
function splitAmount(total, n) {
  const k = Math.max(1, n);
  const base = Math.floor(total / k);
  const out = Array(k).fill(base);
  out[0] += total - base * k;
  return out;
}

/** Soma dias a uma data "AAAA-MM-DD" (sem fuso: é só o dia). */
function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Parcelas de uma compra: [{ installment, installments, due_on, amount_cents }]. */
function installmentsFor(text, totalCents, baseDay) {
  const { days, known } = parseTerms(text);
  const amounts = splitAmount(totalCents, days.length);
  return {
    known,
    parts: days.map((d, i) => ({ installment: i + 1, installments: days.length, due_on: addDays(baseDay, d), amount_cents: amounts[i] })),
  };
}

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(new Date(`${s}T12:00:00Z`).getTime());

module.exports = { parseTerms, splitAmount, addDays, installmentsFor, isDay };
