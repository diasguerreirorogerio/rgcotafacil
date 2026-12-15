'use strict';

// Confere a nota fiscal do fornecedor com o pedido que a loja mandou: preço, quantidade e itens a mais ou a menos.

const { itemKey } = require('./history');
const { words, nameScore } = require('./names');
const { lineTotal } = require('./money');

const near = (a, b) => Math.abs(a - b) < 0.0005;

/**
 * Liga cada linha da nota a uma linha do pedido.
 * orderLines: [{ id, name, qty, unit, price_cents }]
 * noteItems:  [{ name, qty, unit, unitCents, totalCents?, ean? }]
 * eanKeys: Map(código de barras -> item_key do produto da loja), para ligar pelo código mesmo com nome diferente.
 * Devolve [[índice da nota, índice do pedido], ...].
 */
function matchLines(orderLines, noteItems, eanKeys = new Map()) {
  const keys = orderLines.map((l) => itemKey(l.name, l.unit));
  const ow = orderLines.map((l) => words(l.name));
  const pairs = [];
  noteItems.forEach((n, i) => {
    const nw = words(n.name);
    const byCode = n.ean && eanKeys.get(n.ean);
    orderLines.forEach((l, j) => {
      let score = nameScore(nw, ow[j]);
      if (byCode && byCode === keys[j]) score = 2;
      else if (itemKey(n.name, l.unit) === keys[j]) score = Math.max(score, 1.5);
      if (score >= 0.6) pairs.push({ i, j, score });
    });
  });
  pairs.sort((a, b) => b.score - a.score);
  const usedN = new Set();
  const usedO = new Set();
  const out = [];
  for (const p of pairs) {
    if (usedN.has(p.i) || usedO.has(p.j)) continue;
    usedN.add(p.i); usedO.add(p.j);
    out.push([p.i, p.j]);
  }
  return out;
}

/**
 * Compara a nota com o pedido.
 * Devolve { rows, extra, missing, noteTotal, orderTotal, chargedMore, ok }:
 *  rows: linhas ligadas, cada uma com kind:
 *    'ok' (preço e quantidade iguais), 'preco_maior', 'preco_menor', 'qtd_maior', 'qtd_menor',
 *    'embalagem' (quantidade e preço diferentes, mas o total da linha confere: a nota usou outra unidade)
 *    ou 'diferente' (quantidade e total diferentes).
 *  extra: linhas da nota que não estavam no pedido. missing: linhas do pedido que não vieram na nota.
 *  chargedMore: quanto a nota cobra a mais nas linhas do pedido (preço acima e quantidade a mais), em centavos.
 */
function checkInvoice(orderLines, noteItems, { eanKeys = new Map(), tolerancePct = 0.5 } = {}) {
  const pairs = matchLines(orderLines, noteItems, eanKeys);
  const linked = new Map(pairs.map(([i, j]) => [i, j]));
  const usedO = new Set(pairs.map(([, j]) => j));
  const rows = [];
  let chargedMore = 0;
  const tol = (price) => Math.max(1, Math.round(price * tolerancePct / 100));
  noteItems.forEach((n, i) => {
    if (!linked.has(i)) return;
    const l = orderLines[linked.get(i)];
    const noteLine = n.totalCents != null ? n.totalCents : lineTotal(n.unitCents, n.qty);
    const orderLine = lineTotal(l.price_cents, l.qty);
    const priceDiff = n.unitCents - l.price_cents;
    let kind = 'ok';
    let over = 0;
    if (near(n.qty, l.qty)) {
      if (priceDiff > tol(l.price_cents)) { kind = 'preco_maior'; over = lineTotal(priceDiff, n.qty); } else if (priceDiff < -tol(l.price_cents)) kind = 'preco_menor';
    } else if (Math.abs(noteLine - orderLine) <= Math.max(2, Math.round(orderLine * 0.02))) {
      kind = 'embalagem';
    } else if (Math.abs(priceDiff) <= tol(l.price_cents)) {
      kind = n.qty > l.qty ? 'qtd_maior' : 'qtd_menor';
      if (n.qty > l.qty) over = noteLine - orderLine;
    } else {
      kind = 'diferente';
      if (noteLine > orderLine) over = noteLine - orderLine;
    }
    chargedMore += over;
    rows.push({ note: n, line: l, kind, noteLine, orderLine, priceDiff, over });
  });
  const extra = noteItems.filter((_, i) => !linked.has(i));
  const missing = orderLines.filter((_, j) => !usedO.has(j));
  const noteTotal = noteItems.reduce((a, n) => a + (n.totalCents != null ? n.totalCents : lineTotal(n.unitCents, n.qty)), 0);
  const orderTotal = orderLines.reduce((a, l) => a + lineTotal(l.price_cents, l.qty), 0);
  const ok = rows.every((r) => r.kind === 'ok' || r.kind === 'preco_menor' || r.kind === 'embalagem') && !extra.length && !missing.length;
  return { rows, extra, missing, noteTotal, orderTotal, chargedMore, ok, matched: rows.length };
}

/**
 * Escolhe o pedido que mais combina com a nota: o que liga mais linhas; no empate, o enviado mais perto da data da nota.
 * candidates: [{ id, sent_at, lines }]. issuedAt: "AAAA-MM-DD HH:MM:SS".
 */
function bestOrder(candidates, noteItems, issuedAt, eanKeys = new Map()) {
  let best = null;
  for (const c of candidates) {
    const n = matchLines(c.lines, noteItems, eanKeys).length;
    if (!n) continue;
    const dist = Math.abs(new Date(`${String(issuedAt).replace(' ', 'T')}Z`) - new Date(`${String(c.sent_at).replace(' ', 'T')}Z`));
    if (!best || n > best.n || (n === best.n && dist < best.dist)) best = { order: c, n, dist };
  }
  return best ? best.order : null;
}

module.exports = { matchLines, checkInvoice, bestOrder };
