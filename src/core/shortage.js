'use strict';

// Falta na entrega: quanto vale o que não chegou e como abater das parcelas que ainda não foram pagas.

const { lineTotal } = require('./money');

/** Valor (em centavos) do que faltou nas linhas conferidas: o que foi pedido menos o que chegou, pelo preço do pedido. */
function shortageValue(lines) {
  let total = 0;
  for (const l of lines) {
    if (l.qty_received == null || !(l.qty_received < l.qty)) continue;
    total += lineTotal(l.price_cents, l.qty) - lineTotal(l.price_cents, Math.max(0, l.qty_received));
  }
  return total;
}

/**
 * Muda as parcelas em aberto para abater `delta` centavos (delta negativo devolve o que foi abatido a mais).
 * open: parcelas ainda não pagas [{ id, amount_cents, installment }]. Abate da última para a primeira, sem passar de zero;
 * devolve na última. Devolve { changes: [{ id, amount_cents }], applied } (applied pode ser menor que delta quando
 * não há parcela em aberto suficiente: o resto já foi pago).
 */
function planAbatement(open, delta) {
  const list = [...open].sort((a, b) => b.installment - a.installment || b.id - a.id);
  const changes = [];
  if (!delta || !list.length) return { changes, applied: 0 };
  if (delta < 0) {
    const last = list[0];
    changes.push({ id: last.id, amount_cents: last.amount_cents - delta });
    return { changes, applied: delta };
  }
  let left = delta;
  for (const p of list) {
    if (left <= 0) break;
    const take = Math.min(p.amount_cents, left);
    if (!take) continue;
    changes.push({ id: p.id, amount_cents: p.amount_cents - take });
    left -= take;
  }
  return { changes, applied: delta - left };
}

/** Junta a observação de abatimento à observação da parcela, sem repetir a de antes. */
function abatementNote(note, text) {
  const base = String(note || '').replace(/\s*Falta na entrega:[^.]*\./g, '').trim();
  return [base, text].filter(Boolean).join(' ').slice(0, 200);
}

module.exports = { shortageValue, planAbatement, abatementNote };
