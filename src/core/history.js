'use strict';

// Regras do histórico de preços, sem banco nem tela.

/**
 * Chave que liga o mesmo produto em cotações diferentes: nome sem acento, maiúsculas,
 * pontuação nem espaços repetidos, mais a unidade. "Café 500 g" e "cafe  500g" são diferentes
 * (o número e a letra ficam separados num e juntos no outro), mas "Café 500 g" e "CAFÉ 500 G" são o mesmo.
 */
function itemKey(name, unit) {
  const n = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${n}|${unit || ''}`;
}

/** Variação em % de price sobre ref, arredondada ao inteiro. null se ref for zero ou faltar. */
function pctChange(price, ref) {
  if (!ref || price == null) return null;
  return Math.round(((price - ref) / ref) * 100);
}

/** Último preço pago por produto. rows precisa vir em ordem de data (mais antigo primeiro). */
function lastPaidByKey(rows) {
  const out = new Map();
  for (const r of rows) if (r.bought) out.set(r.item_key, r);
  return out;
}

/**
 * Preços cotados que passam do último preço pago mais o limite.
 * items: [{ id, name, unit }], offers: [{ id, name, prices: { [itemId]: centavos } }]
 * lastPaid: Map(itemKey -> { price_cents, supplier_name, recorded_at })
 * pct: limite em %; 0 ou menos desliga o alerta.
 * Devolve [{ item, offer, price, last, change }] na ordem da lista.
 */
function priceAlerts(items, offers, lastPaid, pct) {
  if (!(pct > 0)) return [];
  const out = [];
  for (const item of items) {
    const last = lastPaid.get(itemKey(item.name, item.unit));
    if (!last || !(last.price_cents > 0)) continue;
    for (const offer of offers) {
      const price = offer.prices ? offer.prices[item.id] : null;
      if (!Number.isInteger(price)) continue;
      // Inteiros para não errar na borda: price > last * (1 + pct/100)
      if (price * 100 > last.price_cents * (100 + pct)) {
        out.push({ item, offer, price, last, change: pctChange(price, last.price_cents) });
      }
    }
  }
  return out;
}

/** Resumo por produto para a lista do histórico. rows em ordem de data. */
function productSummary(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.item_key)) map.set(r.item_key, { key: r.item_key, name: r.item_name, unit: r.unit, paid: [], quoted: 0 });
    const p = map.get(r.item_key);
    p.name = r.item_name; // fica o nome usado por último
    p.quoted++;
    if (r.bought) p.paid.push(r);
  }
  return [...map.values()].map((p) => {
    const last = p.paid[p.paid.length - 1] || null;
    const prev = p.paid[p.paid.length - 2] || null;
    return {
      key: p.key, name: p.name, unit: p.unit, last, prev, purchases: p.paid.length, quoted: p.quoted,
      change: last && prev ? pctChange(last.price_cents, prev.price_cents) : null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** Por fornecedor, para um produto: último preço cotado, menor, maior e quantas vezes foi comprado. */
function supplierStats(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = r.supplier_name;
    if (!map.has(k)) map.set(k, { supplier: k, last: null, min: Infinity, max: -Infinity, quotes: 0, bought: 0 });
    const s = map.get(k);
    s.last = r;
    s.min = Math.min(s.min, r.price_cents);
    s.max = Math.max(s.max, r.price_cents);
    s.quotes++;
    if (r.bought) s.bought++;
  }
  return [...map.values()].sort((a, b) => a.last.price_cents - b.last.price_cents);
}

module.exports = { itemKey, pctChange, lastPaidByKey, priceAlerts, productSummary, supplierStats };
