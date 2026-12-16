'use strict';

// Indicadores de compras de um período, a partir dos pedidos enviados e das parcelas que eles geraram.

const daysBetween = (later, earlier) => Math.round((Date.parse(`${later}T12:00:00Z`) - Date.parse(`${earlier}T12:00:00Z`)) / 86400000);
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/**
 * orders: [{ id, supplier_id, supplier, total_cents, freight_cents, sent_day, delivered_day, due_on, shortage_cents, responses, direct }]
 *   sent_day / delivered_day: "AAAA-MM-DD" em São Paulo; due_on: entrega prometida; responses: respostas na cotação do pedido.
 * payables: [{ order_id, amount_cents, due_on }] das parcelas desses pedidos.
 */
function computeIndicators(orders, payables) {
  const total = orders.reduce((a, o) => a + o.total_cents + (o.freight_cents || 0), 0);
  const count = orders.length;
  const sentOf = new Map(orders.map((o) => [o.id, o.sent_day]));

  // Prazo médio de pagamento: dias entre o envio do pedido e o vencimento de cada parcela, pesado pelo valor.
  let pw = 0; let pv = 0;
  for (const p of payables) {
    const sent = sentOf.get(p.order_id);
    if (!sent || !(p.amount_cents > 0)) continue;
    pw += Math.max(daysBetween(p.due_on, sent), 0) * p.amount_cents;
    pv += p.amount_cents;
  }

  // Entrega: dias entre o envio e a chegada; no prazo quando chegou até o dia prometido.
  const delivered = orders.filter((o) => o.delivered_day);
  const deliveryDays = delivered.length
    ? Math.round((delivered.reduce((a, o) => a + Math.max(daysBetween(o.delivered_day, o.sent_day), 0), 0) / delivered.length) * 10) / 10 : null;
  const withPromise = delivered.filter((o) => o.due_on);
  const onTime = withPromise.filter((o) => o.delivered_day <= o.due_on).length;

  // Compras cotadas: pedidos de cotações com resposta de dois ou mais fornecedores (o pedido direto fica de fora da conta).
  const quoted = orders.filter((o) => !o.direct);
  const competitive = quoted.filter((o) => o.responses >= 2).length;

  // Concentração: quanto do gasto foi para o maior fornecedor e para os três maiores.
  const bySupplier = new Map();
  for (const o of orders) {
    const k = o.supplier_id != null ? `id${o.supplier_id}` : `n${o.supplier}`;
    const s = bySupplier.get(k) || { name: o.supplier || 'Fornecedor apagado', total: 0, orders: 0 };
    s.total += o.total_cents + (o.freight_cents || 0);
    s.orders++;
    bySupplier.set(k, s);
  }
  const ranking = [...bySupplier.values()].sort((a, b) => b.total - a.total).map((s) => ({ ...s, share: pct(s.total, total) }));
  const top3 = ranking.slice(0, 3).reduce((a, s) => a + s.total, 0);
  const shortage = orders.reduce((a, o) => a + (o.shortage_cents || 0), 0);

  return {
    count,
    total,
    ticket: count ? Math.round(total / count) : null,
    payDays: pv ? Math.round((pw / pv) * 10) / 10 : null,
    deliveryDays,
    onTimePct: pct(onTime, withPromise.length),
    onTimeBase: withPromise.length,
    competitivePct: pct(competitive, quoted.length),
    quotedBase: quoted.length,
    directCount: orders.length - quoted.length,
    suppliers: ranking.length,
    topShare: ranking.length ? ranking[0].share : null,
    top3Share: pct(top3, total),
    ranking: ranking.slice(0, 10),
    shortage,
    shortagePct: pct(shortage, total),
  };
}

module.exports = { computeIndicators };
