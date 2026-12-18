'use strict';

// Contas da décima terceira rodada: compra pela produção, equipamentos da loja, ponto de equilíbrio, calculadora de preço,
// amostras, procura sem estoque, compras por loja, perdas por fornecedor, reajuste por fornecedor e produtos substitutos.
// Só funções puras: recebem linhas do banco e devolvem números para as telas.

const { MEASURES } = require('./counter');
const { lineTotal } = require('./money');
const { addDays } = require('./payterms');
const { daysBetween } = require('./stock');
const { itemKey } = require('./history');
const { roundUp10 } = require('./pricing');

const pct1 = (n) => Math.round(n * 10) / 10;
const dayOf = (sql) => String(sql || '').slice(0, 10);
const monthOf = (day) => String(day || '').slice(0, 7);
// Unidades que se compram inteiras (não dá para comprar 2,3 caixas).
const CONTINUOUS = new Set(['kg', 'litro', 'metro']);

// ---------- 1. Compra pela produção ----------

/**
 * Quanto de um produto (na unidade em que ele é comprado) uma linha da ficha técnica gasta.
 * item: { qty, qty_unit } ('' = a unidade do próprio produto). Devolve null quando a unidade não combina com o conteúdo.
 */
function purchaseQty(item, product) {
  const qty = Number(item.qty);
  if (!(qty > 0)) return 0;
  if (!item.qty_unit) return qty;
  const want = MEASURES[item.qty_unit];
  const has = MEASURES[product.content_unit];
  const content = Number(product.content_qty);
  if (!want || !has || want.dim !== has.dim || !(content > 0)) return null;
  const pack = Number(product.pack_qty) > 1 ? Number(product.pack_qty) : 1;
  return (qty * want.base) / (content * has.base * pack);
}

/** Arredonda para cima o que vai para a cotação: inteiro nas unidades que se compram inteiras, 3 casas no resto. */
function roundBuy(qty, unit) {
  if (!(qty > 0)) return 0;
  return CONTINUOUS.has(unit) ? Math.ceil(qty * 1000 - 1e-6) / 1000 : Math.ceil(qty - 1e-6);
}

/**
 * Ingredientes de uma produção planejada.
 * plans: [{ recipe, items, make }] (make: quanto vai produzir, na unidade do rendimento da ficha).
 * products: Map(id -> produto, com stock_qty, pack_qty, content_qty, content_unit). useStock: tira o estoque atual.
 * Devolve { rows: [{ product, need, stock, toBuy, recipes }], problems: [{ recipe, product }] }.
 */
function productionNeeds(plans, products, { useStock = true } = {}) {
  const map = new Map();
  const problems = [];
  for (const { recipe, items, make } of plans) {
    const yieldQty = Number(recipe.yield_qty) > 0 ? Number(recipe.yield_qty) : 1;
    const factor = Number(make) / yieldQty;
    if (!(factor > 0)) continue;
    for (const it of items) {
      const product = products.get(it.product_id);
      if (!product) continue;
      const per = purchaseQty(it, product);
      if (per == null) { problems.push({ recipe, product }); continue; }
      if (!map.has(product.id)) map.set(product.id, { product, need: 0, recipes: [] });
      const row = map.get(product.id);
      row.need += per * factor;
      if (!row.recipes.includes(recipe.name)) row.recipes.push(recipe.name);
    }
  }
  const rows = [...map.values()].map((r) => {
    const stock = useStock && r.product.stock_qty != null ? Math.max(Number(r.product.stock_qty), 0) : null;
    const missing = stock == null ? r.need : Math.max(r.need - stock, 0);
    return { ...r, need: Math.round(r.need * 1000) / 1000, stock, toBuy: roundBuy(missing, r.product.unit) };
  });
  rows.sort((a, b) => (b.toBuy > 0) - (a.toBuy > 0) || a.product.name.localeCompare(b.product.name, 'pt-BR'));
  return { rows, problems };
}

// ---------- 2. Equipamentos da loja ----------

/**
 * Situação de cada equipamento. assets: linhas de store_assets. services: linhas de asset_services.
 * Garantia: 'vencida', 'acaba' (até 30 dias) ou 'ok'. Manutenção: a próxima é a última feita (ou a compra) mais o intervalo;
 * 'atrasada' se já passou, 'perto' em até 7 dias. spent12: o gasto com manutenção e conserto nos últimos 12 meses.
 */
function assetRows(assets, services, today) {
  const byAsset = new Map();
  for (const s of services) {
    if (!byAsset.has(s.asset_id)) byAsset.set(s.asset_id, []);
    byAsset.get(s.asset_id).push(s);
  }
  const from = addDays(today, -365);
  return assets.map((a) => {
    const list = (byAsset.get(a.id) || []).slice().sort((x, y) => y.done_on.localeCompare(x.done_on) || y.id - x.id);
    const lastPreventive = list.find((s) => s.kind === 'preventiva') || null;
    const base = lastPreventive ? lastPreventive.done_on : a.bought_on;
    const nextService = a.service_every_days > 0 && base ? addDays(base, a.service_every_days) : null;
    const serviceStatus = a.retired_on || !nextService ? null : nextService < today ? 'atrasada' : daysBetween(today, nextService) <= 7 ? 'perto' : 'ok';
    const warranty = a.retired_on || !a.warranty_until ? null : a.warranty_until < today ? 'vencida' : daysBetween(today, a.warranty_until) <= 30 ? 'acaba' : 'ok';
    return {
      asset: a, services: list, nextService, serviceStatus, warranty,
      spent12: list.filter((s) => s.done_on >= from).reduce((t, s) => t + (s.cost_cents || 0), 0),
      spentAll: list.reduce((t, s) => t + (s.cost_cents || 0), 0),
      repairs12: list.filter((s) => s.done_on >= from && s.kind === 'conserto').length,
    };
  }).sort((x, y) => (!!x.asset.retired_on) - (!!y.asset.retired_on) || String(x.nextService || '9').localeCompare(String(y.nextService || '9'))
    || x.asset.name.localeCompare(y.asset.name, 'pt-BR'));
}

// ---------- 3. Ponto de equilíbrio ----------

/** Contas fixas que caem no mês (ativas, já começadas e não terminadas). */
function fixedForMonth(bills, month) {
  return bills.filter((b) => b.active && b.start_month <= month && (!b.end_month || b.end_month >= month));
}

/** Margem média dos preços de venda: (venda − custo) somados sobre as vendas somadas, dos produtos com os dois. */
function averageMargin(pricing) {
  let sale = 0;
  let cost = 0;
  let count = 0;
  for (const r of pricing) {
    if (r.sale > 0 && r.cost != null) { sale += r.sale; cost += r.cost; count++; }
  }
  return count && sale > 0 ? { pct: pct1(((sale - cost) / sale) * 100), count } : { pct: null, count: 0 };
}

/**
 * Quanto a loja precisa vender no mês para pagar os custos fixos.
 * fixed: soma dos custos fixos do mês. marginPct: margem bruta média sobre a venda. feesPct: impostos, taxa do cartão e
 * outras porcentagens que saem de cada venda. sold: vendido no mês até hoje. Devolve null na margem de contribuição sem sobra.
 */
function breakEven({ fixed, marginPct, feesPct = 0, sold = 0, today }) {
  const contribution = marginPct == null ? null : pct1(marginPct - feesPct);
  const [y, m, d] = today.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daysLeft = daysInMonth - d + 1;
  const base = { contribution, daysInMonth, daysLeft, dayOfMonth: d, sold, fixed };
  if (contribution == null || !(contribution > 0)) return { ...base, needed: null };
  const needed = Math.ceil(fixed / (contribution / 100));
  const missing = Math.max(needed - sold, 0);
  const pace = d > 1 ? Math.round((sold / (d - 1)) * daysInMonth) : null;
  return {
    ...base, needed, missing,
    perDay: Math.ceil(needed / daysInMonth),
    perDayLeft: daysLeft > 0 ? Math.ceil(missing / daysLeft) : missing,
    soldPct: needed > 0 ? pct1((sold / needed) * 100) : null,
    pace, reached: sold >= needed,
    profitSoFar: Math.round(sold * (contribution / 100)) - fixed,
  };
}

// ---------- 4. Calculadora de preço ----------

/** Lê uma porcentagem de 0 a 99,9 com vírgula ou ponto. Vazio é 0; inválido é null. */
function readPct(raw, max = 99.9) {
  const s = String(raw ?? '').trim().replace('%', '').replace(',', '.');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= max ? pct1(n) : null;
}

/**
 * Preço pela margem líquida desejada: o que sobra depois do custo, dos impostos, da taxa do cartão e das outras porcentagens.
 * preço = custo ÷ (1 − (impostos + cartão + outras + margem) ÷ 100). Devolve { error } quando as porcentagens somam 100 ou mais.
 */
function priceFor({ cost, taxPct = 0, cardPct = 0, otherPct = 0, marginPct = 0 }) {
  const sum = taxPct + cardPct + otherPct + marginPct;
  if (!(cost > 0)) return { error: 'custo' };
  if (sum >= 100) return { error: 'soma' };
  const exact = Math.round(cost / (1 - sum / 100));
  const price = roundUp10(exact);
  return { exact, price, ...splitPrice({ cost, price, taxPct, cardPct, otherPct }) };
}

/** Para onde vai cada real de um preço: custo, impostos, cartão, outras e o lucro líquido que sobra. */
function splitPrice({ cost, price, taxPct = 0, cardPct = 0, otherPct = 0 }) {
  const tax = Math.round((price * taxPct) / 100);
  const card = Math.round((price * cardPct) / 100);
  const other = Math.round((price * otherPct) / 100);
  const profit = price - cost - tax - card - other;
  return {
    tax, card, other, profit,
    netPct: price > 0 ? pct1((profit / price) * 100) : null,
    grossPct: price > 0 ? pct1(((price - cost) / price) * 100) : null,
    markupPct: cost > 0 ? pct1(((price - cost) / cost) * 100) : null,
  };
}

// ---------- 5. Amostras ----------

const SAMPLE_DECISIONS = { pendente: 'Em teste', aprovada: 'Aprovada', recusada: 'Recusada' };

// ---------- 6. Procura sem estoque ----------

/**
 * Ranking do que os clientes procuraram e a loja não tinha, nos últimos `days` dias.
 * rows: linhas de lost_demand. Junta pelo nome (sem acento e maiúscula). Devolve [{ key, name, unit, times, qty, last, product_id, noted }].
 */
function demandRanking(rows, today, days = 30) {
  const from = addDays(today, -(days - 1));
  const map = new Map();
  for (const r of rows) {
    if (r.asked_on < from || r.asked_on > today) continue;
    const key = itemKey(r.name, '');
    if (!map.has(key)) map.set(key, { key, name: r.name, unit: r.unit, times: 0, qty: 0, last: r.asked_on, product_id: r.product_id || null, ids: [], open: 0 });
    const g = map.get(key);
    g.times++;
    g.qty += Number(r.qty) > 0 ? Number(r.qty) : 0;
    if (r.asked_on >= g.last) { g.last = r.asked_on; g.name = r.name; g.unit = r.unit; }
    if (r.product_id) g.product_id = r.product_id;
    g.ids.push(r.id);
    if (!r.noted_at) g.open++;
  }
  return [...map.values()].map((g) => ({ ...g, qty: Math.round(g.qty * 1000) / 1000 }))
    .sort((a, b) => b.times - a.times || b.qty - a.qty || b.last.localeCompare(a.last) || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- 7. Compras por loja ----------

/** Os últimos `count` meses, do mais antigo para o atual ("2026-07" ... "2026-12"). */
function lastMonths(today, count) {
  const [y, m] = today.split('-').map(Number);
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/**
 * Gasto por loja, mês a mês. stores: [{ id, name }]. rows: compras do histórico (bought = 1) com store_id.
 * categories: Map(item_key -> categoria). Devolve { months, stores: [{ store, byMonth, total, buys, avgMonth, topCategory, share }], total }.
 */
function storeSpend(stores, rows, today, { months = 6, categories = new Map() } = {}) {
  const list = lastMonths(today, months);
  const first = `${list[0]}-01`;
  const out = stores.map((store) => ({ store, byMonth: new Map(list.map((m) => [m, 0])), total: 0, buys: new Set(), cats: new Map() }));
  const byId = new Map(out.map((s) => [s.store.id, s]));
  for (const r of rows) {
    if (!r.bought) continue;
    const day = dayOf(r.recorded_at);
    if (day < first || day > today) continue;
    const s = byId.get(r.store_id);
    if (!s) continue;
    const value = lineTotal(r.price_cents, r.qty);
    s.byMonth.set(monthOf(day), (s.byMonth.get(monthOf(day)) || 0) + value);
    s.total += value;
    s.buys.add(r.quote_id ? `q${r.quote_id}` : r.nfe_id ? `n${r.nfe_id}` : `${day}|${r.supplier_name}`);
    const cat = categories.get(r.item_key) || 'Sem categoria';
    s.cats.set(cat, (s.cats.get(cat) || 0) + value);
  }
  const total = out.reduce((t, s) => t + s.total, 0);
  return {
    months: list, total,
    stores: out.map((s) => {
      const top = [...s.cats.entries()].sort((a, b) => b[1] - a[1])[0] || null;
      return {
        store: s.store, byMonth: list.map((m) => ({ month: m, cents: s.byMonth.get(m) })), total: s.total, buys: s.buys.size,
        avgMonth: Math.round(s.total / list.length), avgBuy: s.buys.size ? Math.round(s.total / s.buys.size) : null,
        topCategory: top ? { name: top[0], cents: top[1] } : null, share: total > 0 ? pct1((s.total / total) * 100) : null,
      };
    }).sort((a, b) => b.total - a.total || a.store.name.localeCompare(b.store.name, 'pt-BR')),
  };
}

// ---------- 8. Perdas por fornecedor ----------

/**
 * Cada perda vai para o último fornecedor que vendeu o produto até o dia da perda. losses: linhas de losses (com valor).
 * bought: compras do histórico (bought = 1), em ordem de data. Devolve { rows: [{ supplier, lost, count, bought, pct, products }], unknown }.
 */
function lossesBySupplier(losses, bought, { from, to }) {
  const byKey = new Map();
  for (const r of bought) {
    if (!r.bought) continue;
    if (!byKey.has(r.item_key)) byKey.set(r.item_key, []);
    byKey.get(r.item_key).push(r);
  }
  const map = new Map();
  const get = (name) => {
    if (!map.has(name)) map.set(name, { supplier: name, lost: 0, count: 0, bought: 0, products: new Map() });
    return map.get(name);
  };
  const unknown = { lost: 0, count: 0 };
  for (const l of losses) {
    if (l.lost_on < from || l.lost_on > to) continue;
    const list = byKey.get(l.item_key) || [];
    let last = null;
    for (const r of list) if (dayOf(r.recorded_at) <= l.lost_on) last = r;
    if (!last) { unknown.lost += l.value_cents || 0; unknown.count++; continue; }
    const g = get(last.supplier_name);
    g.lost += l.value_cents || 0;
    g.count++;
    g.products.set(l.name, (g.products.get(l.name) || 0) + (l.value_cents || 0));
  }
  for (const r of bought) {
    if (!r.bought) continue;
    const day = dayOf(r.recorded_at);
    if (day < from || day > to || !map.has(r.supplier_name)) continue;
    map.get(r.supplier_name).bought += lineTotal(r.price_cents, r.qty);
  }
  const rows = [...map.values()].map((g) => ({
    ...g, pct: g.bought > 0 ? pct1((g.lost / g.bought) * 100) : null,
    products: [...g.products.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, cents]) => ({ name, cents })),
  })).sort((a, b) => b.lost - a.lost || a.supplier.localeCompare(b.supplier, 'pt-BR'));
  return { rows, unknown, total: rows.reduce((t, r) => t + r.lost, 0) + unknown.lost };
}

// ---------- 9. Reajuste por fornecedor ----------

/**
 * Quanto cada fornecedor subiu (ou baixou) os preços no período: para cada produto comprado dele pelo menos duas vezes em
 * dias diferentes, compara o primeiro preço com o último. O reajuste do fornecedor é a média pesada pelo que a loja gastou
 * em cada produto com ele. bought: compras do histórico (bought = 1).
 * Devolve [{ supplier, pct, products: [{ name, unit, first, last, firstOn, lastOn, pct, spent }], spent, extra }].
 */
function supplierIncreases(bought, { from, to }) {
  const map = new Map();
  for (const r of bought) {
    if (!r.bought) continue;
    const day = dayOf(r.recorded_at);
    if (day < from || day > to) continue;
    const key = `${r.supplier_name}\u0000${r.item_key}`;
    if (!map.has(key)) map.set(key, { supplier: r.supplier_name, name: r.item_name, unit: r.unit, rows: [] });
    map.get(key).rows.push({ ...r, day });
  }
  const bySupplier = new Map();
  for (const g of map.values()) {
    const list = g.rows.sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
    const first = list[0];
    const last = list[list.length - 1];
    if (first.day === last.day || !(first.price_cents > 0)) continue;
    const spent = list.reduce((t, r) => t + lineTotal(r.price_cents, r.qty), 0);
    const pct = pct1(((last.price_cents - first.price_cents) / first.price_cents) * 100);
    // Quanto a mais a loja pagou na última compra por causa do reajuste.
    const extra = Math.round((last.price_cents - first.price_cents) * Number(last.qty));
    if (!bySupplier.has(g.supplier)) bySupplier.set(g.supplier, { supplier: g.supplier, products: [] });
    bySupplier.get(g.supplier).products.push({
      name: last.item_name, unit: g.unit, first: first.price_cents, last: last.price_cents, firstOn: first.day, lastOn: last.day, pct, spent, extra,
    });
  }
  return [...bySupplier.values()].map((s) => {
    const spent = s.products.reduce((t, p) => t + p.spent, 0);
    const weighted = spent > 0 ? s.products.reduce((t, p) => t + p.pct * p.spent, 0) / spent : 0;
    return {
      ...s, spent, pct: pct1(weighted), extra: s.products.reduce((t, p) => t + p.extra, 0),
      up: s.products.filter((p) => p.pct > 0).length, down: s.products.filter((p) => p.pct < 0).length,
      products: s.products.sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name, 'pt-BR')),
    };
  }).sort((a, b) => b.pct - a.pct || a.supplier.localeCompare(b.supplier, 'pt-BR'));
}

// ---------- 10. Produtos substitutos ----------

/**
 * Na comparação: itens que nenhum fornecedor cotou e que têm produto substituto anotado.
 * perItem: linhas da comparação. products: Map(item_key -> produto). subs: Map(product_id -> [produto substituto]).
 * inQuote: Set(item_key) do que já está na cotação (o substituto que já está lá não aparece de novo).
 */
function substituteRows(perItem, products, subs, inQuote) {
  const out = [];
  for (const line of perItem) {
    if (line.best) continue;
    const p = products.get(itemKey(line.item.name, line.item.unit));
    if (!p) continue;
    const options = (subs.get(p.id) || []).filter((s) => !s.inactive_at && !inQuote.has(s.item_key));
    if (options.length) out.push({ item: line.item, product: p, options });
  }
  return out;
}

module.exports = {
  purchaseQty, roundBuy, productionNeeds, assetRows, fixedForMonth, averageMargin, breakEven, readPct, priceFor, splitPrice,
  SAMPLE_DECISIONS, demandRanking, lastMonths, storeSpend, lossesBySupplier, supplierIncreases, substituteRows,
};
