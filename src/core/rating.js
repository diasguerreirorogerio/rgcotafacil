'use strict';

// Avaliação dos fornecedores a partir dos pedidos: nota dada na conferência, entrega no prazo e itens faltando.

const { spParts } = require('./dates');

const two = (n) => String(n).padStart(2, '0');

/**
 * Dias de entrega prometidos, lidos do texto que o fornecedor escreveu.
 * "Mesmo dia" e "hoje" = 0, "amanhã" = 1, "2 dias" = 2, "48 h" = 2. null quando não dá para saber.
 */
function promisedDays(text) {
  const t = String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (!t.trim()) return null;
  if (/mesmo dia|\bhoje\b|imediat/.test(t)) return 0;
  if (/amanha/.test(t)) return 1;
  let m = /(\d{1,3})\s*(dias?|d\b|dias? uteis)/.exec(t);
  if (m) return Number(m[1]);
  m = /(\d{1,3})\s*(h\b|hs\b|horas?)/.exec(t);
  if (m) return Math.ceil(Number(m[1]) / 24);
  m = /^\s*(\d{1,2})\s*$/.exec(t);
  return m ? Number(m[1]) : null;
}

/** Dia (AAAA-MM-DD, São Paulo) em que a entrega deveria chegar: dia do envio + dias prometidos. */
function dueDay(sentAt, days) {
  if (days == null || !sentAt) return null;
  const p = spParts(sentAt);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
}

/** Dia de São Paulo de uma data. */
const spDayOf = (date) => { const p = spParts(date); return `${p.y}-${two(p.m)}-${two(p.d)}`; };

/**
 * Junta os pedidos de cada fornecedor.
 * orders: [{ id, supplier_id, status, due_on, delivered_at (Date|null), score }]
 * lines: [{ order_id, qty, qty_received }]
 * Devolve Map(supplier_id -> { orders, delivered, onTime, withDue, checked, missingItems, scored, avgScore })
 */
function supplierRatings(orders, lines = []) {
  const byOrder = new Map();
  for (const l of lines) {
    if (!byOrder.has(l.order_id)) byOrder.set(l.order_id, []);
    byOrder.get(l.order_id).push(l);
  }
  const out = new Map();
  for (const o of orders) {
    if (o.supplier_id == null) continue;
    if (!out.has(o.supplier_id)) out.set(o.supplier_id, { orders: 0, delivered: 0, onTime: 0, withDue: 0, checked: 0, missingItems: 0, scored: 0, scoreSum: 0 });
    const s = out.get(o.supplier_id);
    s.orders++;
    if (o.delivered_at) {
      s.delivered++;
      if (o.due_on) {
        s.withDue++;
        if (spDayOf(o.delivered_at) <= o.due_on) s.onTime++;
      }
    }
    if (o.status === 'conferido') {
      s.checked++;
      for (const l of byOrder.get(o.id) || []) if (l.qty_received != null && l.qty_received < l.qty) s.missingItems++;
    }
    if (o.score) { s.scored++; s.scoreSum += o.score; }
  }
  for (const s of out.values()) {
    s.avgScore = s.scored ? Math.round((s.scoreSum / s.scored) * 10) / 10 : null;
    s.onTimePct = s.withDue ? Math.round((s.onTime / s.withDue) * 100) : null;
    delete s.scoreSum;
  }
  return out;
}

module.exports = { promisedDays, dueDay, spDayOf, supplierRatings };
