'use strict';

// Décima segunda rodada, só as contas (sem banco nem tela): cheques emitidos, comodato de equipamentos, datas comerciais,
// ficha técnica, unidades por embalagem, preço por quilo ou litro, cobertura do estoque, estoque mínimo sugerido, tabela de
// preços para clientes e margem por categoria. Valores em centavos e dias no formato "AAAA-MM-DD".

const { formatBRL } = require('./money');
const { daysBetween } = require('./stock');
const { addDays } = require('./payterms');
const { easter } = require('./businessdays');
const { averageConsumption } = require('./consumption');
const { marginPct, unitCost } = require('./pricing');

const dayOf = (sql) => String(sql || '').slice(0, 10);
const two = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
const pct1 = (n) => Math.round(n * 10) / 10;
const roundQty = (n) => (n >= 10 ? Math.ceil(n) : Math.ceil(n * 10) / 10);
const shortDay = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

// ---------- 1. Cheques emitidos ----------

const CHEQUE_STATUS = { aberto: 'A compensar', compensado: 'Compensado', devolvido: 'Devolvido', cancelado: 'Cancelado' };

/**
 * Resumo dos cheques. cheques: [{ amount_cents, good_for, status }]. today: "AAAA-MM-DD".
 * open: os que ainda não compensaram, do mais próximo para o mais longe. soon: os que compensam até amanhã
 * (os de data já passada contam: podem ter compensado e falta marcar). weeks: o que sai em cada uma das próximas 4 semanas.
 */
function chequeSummary(cheques, today) {
  const open = cheques.filter((c) => c.status === 'aberto')
    .sort((a, b) => a.good_for.localeCompare(b.good_for) || (a.id || 0) - (b.id || 0));
  const tomorrow = addDays(today, 1);
  const weeks = [0, 1, 2, 3].map((i) => {
    const from = addDays(today, i * 7);
    const to = addDays(today, i * 7 + 6);
    const list = open.filter((c) => (i === 0 ? c.good_for <= to : c.good_for >= from && c.good_for <= to));
    return { from, to, total: list.reduce((s, c) => s + c.amount_cents, 0), count: list.length };
  });
  return {
    open,
    soon: open.filter((c) => c.good_for <= tomorrow),
    past: open.filter((c) => c.good_for < today),
    totalOpen: open.reduce((s, c) => s + c.amount_cents, 0),
    later: open.filter((c) => c.good_for > addDays(today, 27)).reduce((s, c) => s + c.amount_cents, 0),
    weeks,
  };
}

/** Número do cheque: só dígitos, até 12. Devolve '' quando não há número. */
const chequeNumber = (raw) => String(raw ?? '').replace(/\D/g, '').slice(0, 12);

// ---------- 2. Comodato de equipamentos ----------

/**
 * Situação de um equipamento em comodato. loan: { started_on, ends_on, returned_on }.
 * devolvido, vencido (o contrato acabou e o equipamento continua na loja), vence (acaba em até 30 dias) ou ativo.
 */
function loanStatus(loan, today) {
  if (loan.returned_on) return { status: 'devolvido', daysLeft: null };
  if (!loan.ends_on) return { status: 'ativo', daysLeft: null };
  const daysLeft = daysBetween(today, loan.ends_on);
  if (daysLeft < 0) return { status: 'vencido', daysLeft };
  return { status: daysLeft <= 30 ? 'vence' : 'ativo', daysLeft };
}

function loanRows(loans, today) {
  const rank = { vencido: 0, vence: 1, ativo: 2, devolvido: 3 };
  return loans.map((l) => ({ loan: l, ...loanStatus(l, today) }))
    .sort((a, b) => rank[a.status] - rank[b.status] || String(a.loan.ends_on || '9999').localeCompare(String(b.loan.ends_on || '9999'))
      || a.loan.name.localeCompare(b.loan.name, 'pt-BR'));
}

// ---------- 3. Datas comerciais ----------

/** N-ésimo dia da semana (0 = domingo) do mês (1 a 12), como "AAAA-MM-DD". */
function nthWeekday(year, month, weekday, n) {
  const first = new Date(Date.UTC(year, month - 1, 1, 12));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return isoOf(new Date(Date.UTC(year, month - 1, 1 + offset + (n - 1) * 7, 12)));
}

/** As datas de venda forte do comércio no ano, em ordem. */
function commercialDates(year) {
  const e = easter(year);
  const shift = (days) => isoOf(new Date(e.getTime() + days * 86400000));
  // Black Friday: a sexta depois da quarta quinta-feira de novembro.
  const blackFriday = addDays(nthWeekday(year, 11, 4, 4), 1);
  return [
    { key: 'carnaval', name: 'Carnaval', day: shift(-47) },
    { key: 'pascoa', name: 'Páscoa', day: shift(0) },
    { key: 'maes', name: 'Dia das Mães', day: nthWeekday(year, 5, 0, 2) },
    { key: 'namorados', name: 'Dia dos Namorados', day: `${year}-06-12` },
    { key: 'juninas', name: 'Festas juninas (São João)', day: `${year}-06-24` },
    { key: 'pais', name: 'Dia dos Pais', day: nthWeekday(year, 8, 0, 2) },
    { key: 'criancas', name: 'Dia das Crianças', day: `${year}-10-12` },
    { key: 'blackfriday', name: 'Black Friday', day: blackFriday },
    { key: 'natal', name: 'Natal', day: `${year}-12-25` },
    { key: 'anonovo', name: 'Ano Novo', day: `${year}-12-31` },
  ].sort((a, b) => a.day.localeCompare(b.day));
}

/** As próximas datas comerciais a partir de hoje (o próprio dia conta), até horizon dias, com a data do ano anterior. */
function upcomingDates(today, horizon = 180) {
  const year = Number(today.slice(0, 4));
  const all = [...commercialDates(year), ...commercialDates(year + 1)];
  return all.filter((d) => d.day >= today && daysBetween(today, d.day) <= horizon).map((d) => {
    const last = commercialDates(Number(d.day.slice(0, 4)) - 1).find((x) => x.key === d.key);
    return { ...d, daysLeft: daysBetween(today, d.day), lastYear: last.day };
  });
}

/**
 * O que a loja comprou nos windowDays dias antes da data do ano passado (a própria data conta), produto a produto,
 * comparado com o normal: a média por janela de mesmo tamanho nos 90 dias antes dela.
 * bought: compras ({ item_key, item_name, unit, qty, price_cents, recorded_at }). Devolve as linhas da maior quantidade para a menor.
 * extraPct: quanto a mais que o normal (null quando não havia compra antes para comparar).
 */
function dateWindowPurchases(bought, lastYearDay, { windowDays = 30 } = {}) {
  const from = addDays(lastYearDay, -(windowDays - 1));
  const baseFrom = addDays(from, -90);
  const map = new Map();
  for (const r of bought) {
    const d = dayOf(r.recorded_at);
    if (d < baseFrom || d > lastYearDay) continue;
    if (!map.has(r.item_key)) map.set(r.item_key, { key: r.item_key, name: r.item_name, unit: r.unit, qty: 0, base: 0, spent: 0, price: null });
    const row = map.get(r.item_key);
    const q = Number(r.qty || 0);
    if (d >= from) { row.qty += q; row.spent += Math.round(q * r.price_cents); row.price = r.price_cents; row.name = r.item_name; } else row.base += q;
  }
  return [...map.values()].filter((r) => r.qty > 0).map((r) => {
    const normal = r.base > 0 ? (r.base / 90) * windowDays : null;
    return { ...r, normal, extraPct: normal ? pct1(((r.qty - normal) / normal) * 100) : null };
  }).sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- 5 e 6. Unidades por embalagem e preço por quilo ou litro ----------

// Unidade do conteúdo -> grandeza, quanto vale na unidade base e a unidade do preço por medida.
const MEASURES = {
  g: { dim: 'massa', base: 1, per: 'kg', perBase: 1000 },
  kg: { dim: 'massa', base: 1000, per: 'kg', perBase: 1000 },
  ml: { dim: 'volume', base: 1, per: 'litro', perBase: 1000 },
  litro: { dim: 'volume', base: 1000, per: 'litro', perBase: 1000 },
  m: { dim: 'comprimento', base: 1, per: 'metro', perBase: 1 },
  un: { dim: 'unidade', base: 1, per: 'unidade', perBase: 1 },
};
const CONTENT_UNITS = ['g', 'kg', 'ml', 'litro', 'm', 'un'];

/** Conteúdo de uma unidade de venda: "500 g", "2 litro". */
const contentText = (p) => (p && p.content_qty > 0 && MEASURES[p.content_unit]
  ? `${String(p.content_qty).replace('.', ',')} ${p.content_unit}` : '');

/**
 * Preço por quilo, litro, metro ou unidade de um preço (por unidade de venda) com o conteúdo do produto.
 * Devolve { cents, per } ou null sem conteúdo.
 */
function perMeasure(product, cents) {
  const m = product && MEASURES[product.content_unit];
  const qty = Number(product && product.content_qty);
  if (!m || !(qty > 0) || !(cents > 0)) return null;
  const baseQty = qty * m.base;
  return { cents: Math.round((cents * m.perBase) / baseQty), per: m.per };
}

const perMeasureText = (product, cents) => {
  const p = perMeasure(product, cents);
  return p ? `${formatBRL(p.cents)}/${p.per}` : '';
};

/** Lê uma quantidade positiva com vírgula ou ponto. Vazio ou inválido devolve null. */
function readPositive(raw, max = 100000) {
  let s = String(raw ?? '').trim().replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n <= max ? Math.round(n * 1000) / 1000 : null;
}

// ---------- 4. Ficha técnica ----------

/**
 * Custo de uma ingrediente na ficha. item: { qty, qty_unit } ('' = a unidade do produto, como foi comprado).
 * product: produto com pack_qty, content_qty e content_unit. price: último preço pago pela unidade de compra.
 * Com qty_unit em g, kg, ml, litro, m ou un, usa o conteúdo do produto (embalagem com 5 kg: 200 g custam 4% do preço).
 * Devolve { cost, missing: sem preço, incompatible: unidade que não combina com o conteúdo }.
 */
function ingredientCost(item, product, price) {
  if (price == null) return { cost: null, missing: true, incompatible: false };
  const qty = Number(item.qty);
  if (!item.qty_unit) return { cost: Math.round(price * qty), missing: false, incompatible: false };
  const want = MEASURES[item.qty_unit];
  const has = MEASURES[product.content_unit];
  const content = Number(product.content_qty);
  if (!want || !has || want.dim !== has.dim || !(content > 0)) return { cost: null, missing: false, incompatible: true };
  const pack = Number(product.pack_qty) > 1 ? Number(product.pack_qty) : 1;
  const basePerPurchase = content * has.base * pack;
  return { cost: Math.round((price * qty * want.base) / basePerPurchase), missing: false, incompatible: false };
}

/**
 * Custo da ficha técnica. recipe: { yield_qty, other_cents, markup_pct, sale_cents, saved_cost_cents }.
 * items: [{ id, product_id, qty, qty_unit }]. products: Map(id -> produto). lastPaid: Map(item_key -> { price_cents }).
 * defaultPct: acréscimo da conta, usado quando a ficha não tem o seu.
 */
function recipeCost(recipe, items, products, lastPaid, { defaultPct = 30 } = {}) {
  const lines = items.map((it) => {
    const product = products.get(it.product_id) || null;
    const price = product ? (lastPaid.get(product.item_key) || {}).price_cents ?? null : null;
    const c = product ? ingredientCost(it, product, price) : { cost: null, missing: true, incompatible: false };
    return { item: it, product, price, ...c };
  });
  const ingredients = lines.reduce((s, l) => s + (l.cost || 0), 0);
  const total = ingredients + (recipe.other_cents || 0);
  const yieldQty = Number(recipe.yield_qty) > 0 ? Number(recipe.yield_qty) : 1;
  const perUnit = Math.round(total / yieldQty);
  const pct = recipe.markup_pct != null ? recipe.markup_pct : defaultPct;
  const suggested = perUnit > 0 ? Math.ceil(Math.round(perUnit * (1 + pct / 100)) / 10) * 10 : null;
  const problems = lines.filter((l) => l.missing || l.incompatible).length;
  const saved = recipe.saved_cost_cents;
  return {
    lines, ingredients, total, perUnit, pct, suggested, problems,
    margin: marginPct(perUnit, recipe.sale_cents),
    belowCost: recipe.sale_cents != null && perUnit > 0 && recipe.sale_cents < perUnit,
    changePct: saved > 0 && perUnit > 0 && perUnit !== saved ? pct1(((perUnit - saved) / saved) * 100) : null,
  };
}

// ---------- 7. Cobertura do estoque ----------

/**
 * Por quantos dias o estoque de cada produto dura pelo consumo médio das compras.
 * products: com stock_qty. bought: Map(item_key -> compras). lastPaid: Map(item_key -> { price_cents }).
 * Grupos: acaba (até 7 dias), excesso (mais que excessDays) e normal. excessValue: o que passa de excessDays dias,
 * pelo último preço pago (dinheiro parado). noData: produtos com estoque e sem compras para medir o consumo.
 */
function coverageRows(products, bought, lastPaid, today, { excessDays = 60 } = {}) {
  const rows = [];
  let noData = 0;
  for (const p of products) {
    if (p.stock_qty == null || p.inactive_at) continue;
    const avg = averageConsumption(bought.get(p.item_key) || [], today);
    if (!avg) { if (p.stock_qty > 0) noData++; continue; }
    const stock = Math.max(Number(p.stock_qty), 0);
    const days = Math.floor(stock / avg.perDay);
    const price = (lastPaid.get(p.item_key) || {}).price_cents ?? null;
    const extra = Math.max(stock - avg.perDay * excessDays, 0);
    const group = days <= 7 ? 'acaba' : days > excessDays ? 'excesso' : 'normal';
    rows.push({
      product: p, stock, perWeek: avg.perWeek, days, group, price,
      endsOn: addDays(today, days),
      excessQty: group === 'excesso' ? extra : 0,
      excessValue: group === 'excesso' && price != null ? Math.round(extra * price) : 0,
    });
  }
  rows.sort((a, b) => a.days - b.days || a.product.name.localeCompare(b.product.name, 'pt-BR'));
  return {
    rows, noData,
    ends: rows.filter((r) => r.group === 'acaba'),
    excess: rows.filter((r) => r.group === 'excesso').sort((a, b) => b.excessValue - a.excessValue || b.days - a.days),
    normal: rows.filter((r) => r.group === 'normal'),
    excessValue: rows.reduce((s, r) => s + r.excessValue, 0),
  };
}

// ---------- 8. Estoque mínimo sugerido ----------

/** Mínimo sugerido: o consumo dos dias até a mercadoria chegar, mais a folga em %. Arredonda para cima. */
function suggestedMin(avg, leadDays, safetyPct = 50) {
  if (!avg || !(leadDays > 0)) return null;
  const n = avg.perDay * leadDays * (1 + safetyPct / 100);
  return n > 0 ? roundQty(n) : null;
}

/** Linhas da tela: produtos com consumo medido, o mínimo de hoje e o sugerido. changed: sugerido diferente do atual. */
function minRows(products, bought, today, { leadDays = 7, safetyPct = 50 } = {}) {
  const rows = [];
  for (const p of products) {
    if (p.inactive_at) continue;
    const avg = averageConsumption(bought.get(p.item_key) || [], today);
    const suggested = suggestedMin(avg, leadDays, safetyPct);
    if (suggested == null) continue;
    const current = p.min_qty ?? null;
    rows.push({ product: p, perWeek: avg.perWeek, current, suggested, changed: current == null || Math.abs(current - suggested) > 1e-9 });
  }
  const rank = (r) => (r.current == null ? 0 : r.changed ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b) || a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

// ---------- 9. Tabela de preços para clientes ----------

/**
 * Linhas da tabela: produtos com preço de venda, com a oferta que vale hoje (promos: Map(product_id -> oferta)).
 * Agrupa por categoria, em ordem de nome.
 */
function customerPriceRows(products, promos) {
  const rows = products.filter((p) => p.sale_cents > 0 && !p.inactive_at).map((p) => {
    const promo = promos.get(p.id) || null;
    const price = promo && promo.promo_cents < p.sale_cents ? promo.promo_cents : p.sale_cents;
    return { product: p, price, normal: p.sale_cents, promo: price < p.sale_cents ? promo : null, measure: perMeasureText(p, price) };
  });
  const groups = new Map();
  for (const r of rows.sort((a, b) => a.product.name.localeCompare(b.product.name, 'pt-BR'))) {
    const cat = r.product.category || 'Outros';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(r);
  }
  return [...groups.entries()].sort((a, b) => (a[0] === 'Outros') - (b[0] === 'Outros') || a[0].localeCompare(b[0], 'pt-BR'))
    .map(([name, list]) => ({ name, rows: list }));
}

/** Texto para mandar aos clientes pelo WhatsApp. Quem manda é a loja. */
function customerPriceText({ shop, groups, today, note = '' }) {
  const lines = [`*${shop}* · preços de ${shortDay(today)}`];
  if (note) lines.push(note);
  for (const g of groups) {
    lines.push('', `*${g.name}*`);
    for (const r of g.rows) {
      const unit = r.product.unit ? ` (${r.product.unit})` : '';
      lines.push(r.promo
        ? `• ${r.product.name}${unit}: de ${formatBRL(r.normal)} por *${formatBRL(r.price)}* até ${shortDay(r.promo.ends_on)}`
        : `• ${r.product.name}${unit}: ${formatBRL(r.price)}`);
    }
  }
  lines.push('', 'Preços sujeitos a alteração e enquanto durar o estoque.');
  return lines.join('\n');
}

// ---------- 10. Margem por categoria ----------

/**
 * Margem por categoria a partir das linhas de preços de venda (pricingRows).
 * Para cada categoria: produtos com custo e preço, a margem média, a menor, quantos abaixo do custo, abaixo do acréscimo
 * desejado e sem preço de venda.
 */
function categoryMargins(rows) {
  const map = new Map();
  for (const r of rows) {
    const cat = r.product.category || 'Sem categoria';
    if (!map.has(cat)) map.set(cat, { name: cat, pct: r.pct, priced: [], belowCost: 0, low: 0, noSale: 0, noCost: 0 });
    const g = map.get(cat);
    if (r.sale == null) { g.noSale++; continue; }
    if (r.cost == null) { g.noCost++; continue; }
    g.priced.push(r);
    if (r.belowCost) g.belowCost++;
    else if (r.low) g.low++;
  }
  const out = [...map.values()].map((g) => {
    const margins = g.priced.map((r) => r.margin).filter((m) => m != null);
    const worst = g.priced.slice().sort((a, b) => a.margin - b.margin)[0] || null;
    return {
      ...g, count: g.priced.length, worst,
      avg: margins.length ? pct1(margins.reduce((s, m) => s + m, 0) / margins.length) : null,
      wantMargin: pct1((g.pct / (100 + g.pct)) * 100),
    };
  });
  return out.sort((a, b) => (a.avg == null) - (b.avg == null) || (a.avg ?? 0) - (b.avg ?? 0) || a.name.localeCompare(b.name, 'pt-BR'));
}

module.exports = {
  CHEQUE_STATUS, chequeSummary, chequeNumber, loanStatus, loanRows, nthWeekday, commercialDates, upcomingDates, dateWindowPurchases,
  unitCost, MEASURES, CONTENT_UNITS, contentText, perMeasure, perMeasureText, readPositive, ingredientCost, recipeCost,
  coverageRows, suggestedMin, minRows, customerPriceRows, customerPriceText, categoryMargins,
};
