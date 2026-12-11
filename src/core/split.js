'use strict';

// Melhor divisão da compra entre fornecedores, contando o frete e o pedido mínimo de cada um.

const { lineTotal } = require('./money');

const num = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/** O fornecedor informou frete, pedido mínimo ou frete grátis? */
const hasTerms = (offer) => num(offer.freight_cents) != null || num(offer.min_order_cents) != null || num(offer.free_freight_cents) != null;

/** Frete de um pedido com este subtotal (sem frete informado, conta como zero). */
function freightFor(offer, subtotal) {
  const f = num(offer.freight_cents);
  if (f == null || subtotal <= 0) return 0;
  const free = num(offer.free_freight_cents);
  if (free != null && subtotal >= free) return 0;
  return f;
}

/** Quanto falta para o pedido mínimo (0 se já passou ou se não há mínimo). */
function missingForMin(offer, subtotal) {
  const m = num(offer.min_order_cents);
  return m != null && subtotal < m ? m - subtotal : 0;
}

/**
 * Soma uma divisão já feita: assign é Map(itemId -> offerId).
 * Devolve { groups: [{ offer, lines, subtotal, freight, total, short }], goods, freight, total, short }.
 * short: quanto falta para o pedido mínimo (por fornecedor e no total de fornecedores abaixo do mínimo).
 */
function evaluate(items, offers, assign) {
  const byId = new Map(offers.map((o) => [o.id, o]));
  const groups = new Map();
  for (const it of items) {
    const oid = assign.get(it.id);
    const offer = oid != null ? byId.get(oid) : null;
    const p = offer && offer.prices ? num(offer.prices[it.id]) : null;
    if (p == null) continue;
    if (!groups.has(oid)) groups.set(oid, { offer, lines: [], subtotal: 0 });
    const g = groups.get(oid);
    const sub = lineTotal(p, it.qty);
    g.lines.push({ item: it, price: p, subtotal: sub });
    g.subtotal += sub;
  }
  const list = offers.filter((o) => groups.has(o.id)).map((o) => {
    const g = groups.get(o.id);
    const freight = freightFor(o, g.subtotal);
    return { ...g, freight, total: g.subtotal + freight, short: missingForMin(o, g.subtotal) };
  });
  const sum = (k) => list.reduce((a, g) => a + g[k], 0);
  return { groups: list, goods: sum('subtotal'), freight: sum('freight'), total: sum('total'), short: list.filter((g) => g.short > 0) };
}

/**
 * Procura a divisão mais barata (preço + frete) que respeite o pedido mínimo de todos.
 * Testa cada combinação de fornecedores (até maxOffers fornecedores; acima disso, usa os mais baratos).
 * Itens que ninguém cotou ficam de fora, como na comparação.
 * Devolve { assign: Map, ...evaluate() } ou null se nenhuma combinação atende os mínimos.
 */
function bestSplit(items, offers, { maxOffers = 12 } = {}) {
  if (!items.length || !offers.length) return null;
  let pool = offers;
  if (pool.length > maxOffers) {
    const total = (o) => items.reduce((a, it) => a + (num(o.prices[it.id]) != null ? lineTotal(o.prices[it.id], it.qty) : 0), 0);
    const count = (o) => items.filter((it) => num(o.prices[it.id]) != null).length;
    pool = [...offers].sort((a, b) => count(b) - count(a) || total(a) - total(b)).slice(0, maxOffers);
  }
  const priced = items.filter((it) => offers.some((o) => num(o.prices[it.id]) != null));
  const coverable = priced.filter((it) => pool.some((o) => num(o.prices[it.id]) != null));
  let best = null;
  const n = pool.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    const set = pool.filter((_, i) => mask & (1 << i));
    const assign = new Map();
    let ok = true;
    for (const it of coverable) {
      let pick = null;
      for (const o of set) {
        const p = num(o.prices[it.id]);
        if (p != null && (pick == null || p < pick.p)) pick = { id: o.id, p };
      }
      if (!pick) { ok = false; break; }
      assign.set(it.id, pick.id);
    }
    if (!ok) continue;
    // Todo fornecedor da combinação precisa ficar com algum item (senão é outra combinação).
    const used = new Set(assign.values());
    if (used.size !== set.length) continue;
    if (!fixMinimums(coverable, set, assign)) continue;
    const r = evaluate(coverable, set, assign);
    if (r.short.length) continue;
    if (!best || r.total < best.total || (r.total === best.total && r.groups.length < best.groups.length)) best = { assign, ...r };
  }
  return best;
}

// Move itens para quem ficou abaixo do pedido mínimo, sempre pela menor diferença de preço.
function fixMinimums(items, set, assign) {
  const subtotal = (oid) => items.reduce((a, it) => {
    if (assign.get(it.id) !== oid) return a;
    const o = set.find((x) => x.id === oid);
    return a + lineTotal(o.prices[it.id], it.qty);
  }, 0);
  for (let guard = 0; guard < items.length * set.length + 5; guard++) {
    const low = set.find((o) => missingForMin(o, subtotal(o.id)) > 0);
    if (!low) return true;
    const moves = items
      .filter((it) => assign.get(it.id) !== low.id && num(low.prices[it.id]) != null)
      .map((it) => {
        const from = set.find((o) => o.id === assign.get(it.id));
        return { it, from, delta: lineTotal(low.prices[it.id], it.qty) - lineTotal(from.prices[it.id], it.qty) };
      })
      // Não tira item de quem ficaria abaixo do próprio mínimo.
      .filter((m) => missingForMin(m.from, subtotal(m.from.id) - lineTotal(m.from.prices[m.it.id], m.it.qty)) === 0)
      .sort((a, b) => a.delta - b.delta);
    if (!moves.length) return false;
    assign.set(moves[0].it.id, low.id);
    // Quem ficou sem nenhum item sai da combinação: ela vira outra, que já é testada à parte.
    if (![...assign.values()].includes(moves[0].from.id)) return false;
  }
  return false;
}

/** A divisão escolhida na comparação (compare().perItem) como Map(itemId -> offerId). */
function currentAssign(perItem) {
  return new Map(perItem.filter((r) => r.choice).map((r) => [r.item.id, r.choice.offerId]));
}

/**
 * Resumo para a tela: a divisão atual com frete, a melhor divisão e quanto ela economiza.
 * Só faz sentido quando algum fornecedor informou frete ou pedido mínimo (terms = true).
 */
function splitPlan(items, offers, perItem) {
  const terms = offers.some(hasTerms);
  const current = evaluate(items, offers, currentAssign(perItem));
  const best = terms ? bestSplit(items, offers) : null;
  const same = !!best && [...best.assign].every(([k, val]) => current.groups.some((g) => g.offer.id === val && g.lines.some((l) => l.item.id === k)))
    && best.assign.size === current.groups.reduce((a, g) => a + g.lines.length, 0);
  return { terms, current, best, same, savings: best ? current.total - best.total : 0 };
}

module.exports = { hasTerms, freightFor, missingForMin, evaluate, bestSplit, splitPlan, currentAssign };
