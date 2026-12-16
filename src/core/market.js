'use strict';

// Preço combinado com fornecedor, pesquisa de preço da concorrência, validade mínima no recebimento e documentos do fornecedor.

const { addDays } = require('./payterms');
const { formatBRL: money } = require('./money');

/** Acordo de preço valendo no dia (sem data final, vale até ser apagado). */
const agreementValid = (a, today) => !a.valid_until || a.valid_until >= today;

/**
 * Itens da cotação com preço combinado: o fornecedor do acordo foi chamado e cotou acima do combinado, não cotou,
 * ou cotou certo mas não é quem foi escolhido.
 * agreements: [{ item_key, supplier_id, supplier_name, price_cents }] (só os válidos); keyOf(item) -> item_key.
 * Devolve [{ item, agreement, offer, quoted, status: 'acima' | 'sem_preco' | 'nao_escolhido', diff }].
 */
function agreementRows(perItem, offers, agreements, keyOf) {
  const out = [];
  for (const row of perItem) {
    const list = agreements.filter((a) => a.item_key === keyOf(row.item));
    for (const a of list) {
      const offer = offers.find((o) => o.supplier_id === a.supplier_id);
      if (!offer) continue;
      const quoted = row.prices[offer.id];
      if (quoted == null) { out.push({ item: row.item, agreement: a, offer, quoted: null, status: 'sem_preco', diff: null }); continue; }
      if (quoted > a.price_cents) { out.push({ item: row.item, agreement: a, offer, quoted, status: 'acima', diff: quoted - a.price_cents }); continue; }
      if (row.choice && row.choice.offerId !== offer.id) out.push({ item: row.item, agreement: a, offer, quoted, status: 'nao_escolhido', diff: null });
    }
  }
  return out;
}

/** Texto para cobrar o preço combinado de um fornecedor (quem manda é o lojista). */
function agreementText({ shop, supplierName, rows }) {
  const lines = rows.map((r) => `- ${r.item.name}: cotado ${money(r.quoted)}, combinado ${money(r.agreement.price_cents)}`);
  return `Olá, ${supplierName}! Aqui é do ${shop}. Na cotação, ${rows.length === 1 ? 'este item veio' : 'estes itens vieram'} acima do preço que combinamos:\n${lines.join('\n')}\nVocê consegue manter o preço combinado?`;
}

/**
 * Pesquisa de preço da concorrência, por produto: o último preço de cada concorrente nos últimos `days` dias.
 * entries: [{ item_key, name, unit, competitor, price_cents, day }]; products: Map(item_key -> { sale_cents }).
 * Devolve [{ item_key, name, unit, competitors: [{ competitor, price_cents, day }], lowest, sale, diffPct }], do maior para o menor diffPct.
 */
function competitorSummary(entries, products, today, days = 90) {
  const from = addDays(today, -days);
  const by = new Map();
  for (const e of [...entries].sort((a, b) => a.day.localeCompare(b.day) || (a.id || 0) - (b.id || 0))) {
    if (e.day < from) continue;
    if (!by.has(e.item_key)) by.set(e.item_key, { item_key: e.item_key, name: e.name, unit: e.unit, map: new Map() });
    by.get(e.item_key).map.set(e.competitor.toLocaleLowerCase('pt-BR'), { competitor: e.competitor, price_cents: e.price_cents, day: e.day });
  }
  const rows = [...by.values()].map((r) => {
    const competitors = [...r.map.values()].sort((a, b) => a.price_cents - b.price_cents);
    const lowest = competitors[0].price_cents;
    const p = products.get(r.item_key);
    const sale = p && p.sale_cents ? p.sale_cents : null;
    return {
      item_key: r.item_key, name: r.name, unit: r.unit, competitors, lowest, sale,
      diffPct: sale ? Math.round(((sale - lowest) / lowest) * 1000) / 10 : null,
    };
  });
  return rows.sort((a, b) => (b.diffPct ?? -Infinity) - (a.diffPct ?? -Infinity) || a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Lotes recebidos com validade menor que a pedida. lots: [{ item_key, name, expires_on, received_on }];
 * minDays: Map(item_key -> dias). Devolve [{ ...lot, min, days, needed }] (days: quantos dias de validade o lote tinha ao chegar).
 */
function shortShelfLots(lots, minDays) {
  const out = [];
  for (const l of lots) {
    const min = minDays.get(l.item_key);
    if (!min) continue;
    const needed = addDays(l.received_on, min);
    if (l.expires_on >= needed) continue;
    out.push({ ...l, min, needed, days: daysBetween(l.received_on, l.expires_on) });
  }
  return out;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Texto para avisar o fornecedor da validade curta (quem manda é o lojista). */
function shelfText({ shop, supplierName, lots }) {
  const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const lines = lots.map((l) => `- ${l.name}: validade ${br(l.expires_on)} (pedimos pelo menos ${l.min} dias)`);
  return `Olá, ${supplierName}! Aqui é do ${shop}. Na entrega, ${lots.length === 1 ? 'este produto chegou' : 'estes produtos chegaram'} com validade menor que a combinada:\n${lines.join('\n')}\nPodemos trocar?`;
}

/** Situação de um documento do fornecedor no dia: 'vencido', 'vence' (até `ahead` dias), 'ok' ou 'sem_data'. */
function docStatus(doc, today, ahead = 30) {
  if (!doc.valid_until) return 'sem_data';
  if (doc.valid_until < today) return 'vencido';
  if (doc.valid_until <= addDays(today, ahead)) return 'vence';
  return 'ok';
}

module.exports = { agreementValid, agreementRows, agreementText, competitorSummary, shortShelfLots, shelfText, docStatus, daysBetween };
