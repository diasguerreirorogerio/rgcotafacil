'use strict';

// Inflação da loja: quanto os mesmos produtos ficaram mais caros (ou mais baratos) no mês, comparando com o preço
// médio pago nos meses de referência. O índice pesa cada produto pelo quanto a loja comprou dele no mês.

/** Preço médio pago (ponderado pela quantidade) por produto. rows: [{ item_key, item_name, unit, qty, price_cents }]. */
function avgByKey(rows) {
  const out = new Map();
  for (const r of rows) {
    if (!(r.qty > 0)) continue;
    let x = out.get(r.item_key);
    if (!x) { x = { key: r.item_key, name: r.item_name, unit: r.unit, qty: 0, value: 0 }; out.set(r.item_key, x); }
    x.qty += r.qty;
    x.value += r.price_cents * r.qty;
    x.name = r.item_name;
  }
  for (const x of out.values()) x.avg = x.value / x.qty;
  return out;
}

/**
 * current: compras do mês; reference: compras dos meses anteriores de comparação.
 * Devolve { index, compared, onlyNow, items: [{ key, name, unit, qty, now, before, change, impact }] }.
 * index: variação em fração (0,05 = 5% mais caro), null se nenhum produto aparece nos dois períodos.
 * impact: quanto a diferença de preço pesou no mês, em centavos (positivo: pagou a mais).
 */
function storeInflation(current, reference) {
  const now = avgByKey(current);
  const before = avgByKey(reference);
  const items = [];
  let paidNow = 0;
  let paidAtOld = 0;
  let onlyNow = 0;
  for (const x of now.values()) {
    const b = before.get(x.key);
    if (!b || !(b.avg > 0)) { onlyNow++; continue; }
    const change = x.avg / b.avg - 1;
    paidNow += x.value;
    paidAtOld += b.avg * x.qty;
    items.push({
      key: x.key, name: x.name, unit: x.unit, qty: Math.round(x.qty * 1000) / 1000,
      now: Math.round(x.avg), before: Math.round(b.avg), change, impact: Math.round((x.avg - b.avg) * x.qty),
    });
  }
  items.sort((a, b) => b.change - a.change || a.name.localeCompare(b.name, 'pt-BR'));
  return { index: paidAtOld > 0 ? paidNow / paidAtOld - 1 : null, compared: items.length, onlyNow, items, impact: Math.round(paidNow - paidAtOld) };
}

module.exports = { storeInflation, avgByKey };
