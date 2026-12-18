'use strict';

// Contas da décima quarta rodada, sem banco nem tela: despesas do caixa, rebaixa por vencimento, endereço dos produtos,
// cestas e kits, contas repetidas, fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato para o
// fornecedor e fornecedores parados. Valores em centavos.

const { addDays } = require('./payterms');
const { daysLeft } = require('./lots');
const { unitCost, suggestedSale, marginPct } = require('./pricing');
const { lastMonths, roundBuy } = require('./workshop');
const { formatBRL: R, formatQty } = require('./money');

const dayOf = (sql) => String(sql || '').slice(0, 10);
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const between = (a, b) => daysLeft(b, a);
const round1 = (n) => Math.round(n * 10) / 10;
const nameKey = (name) => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// ---------- 1. Despesas do caixa ----------

const EXPENSE_CATEGORIES = ['Gelo e gás', 'Limpeza', 'Embalagens', 'Manutenção', 'Transporte e frete', 'Lanche e refeição', 'Escritório', 'Outros'];
const EXPENSE_METHODS = { dinheiro: 'Dinheiro do caixa', pix: 'Pix', cartao: 'Cartão' };

/**
 * Resumo das despesas pequenas pagas no dia a dia. rows: [{ spent_on, category, amount_cents, method }].
 * Devolve os últimos `months` meses (o atual primeiro), cada um com total, quantidade e total por categoria,
 * as categorias que aparecem e a média por mês dos meses que já fecharam.
 */
function expenseSummary(rows, today, months = 3) {
  const list = lastMonths(today, months).reverse();
  const by = new Map(list.map((m) => [m, { month: m, total: 0, count: 0, byCat: {}, byMethod: {} }]));
  for (const r of rows) {
    const b = by.get(String(r.spent_on || '').slice(0, 7));
    if (!b) continue;
    b.total += r.amount_cents;
    b.count++;
    b.byCat[r.category] = (b.byCat[r.category] || 0) + r.amount_cents;
    b.byMethod[r.method] = (b.byMethod[r.method] || 0) + r.amount_cents;
  }
  const seen = new Set(rows.filter((r) => by.has(String(r.spent_on || '').slice(0, 7))).map((r) => r.category));
  const cats = [...EXPENSE_CATEGORIES.filter((c) => seen.has(c)), ...[...seen].filter((c) => !EXPENSE_CATEGORIES.includes(c)).sort()];
  const closed = list.slice(1).map((m) => by.get(m));
  const avg = closed.length && closed.some((b) => b.count) ? Math.round(closed.reduce((t, b) => t + b.total, 0) / closed.length) : null;
  return { months: list.map((m) => by.get(m)), cats, avg };
}

// ---------- 2. Rebaixa por vencimento ----------

/** Quanto baixar o preço pelos dias que faltam para vencer. Fora da janela (mais de 15 dias ou vencido), null. */
function markdownPct(left) {
  if (left == null || left < 0) return null;
  if (left <= 2) return 50;
  if (left <= 5) return 30;
  if (left <= 10) return 20;
  if (left <= 15) return 10;
  return null;
}

/**
 * Preço de rebaixa: o preço de venda menos a porcentagem, arredondado para baixo de 10 em 10 centavos.
 * Com mais de 2 dias, o preço não desce abaixo do custo (arredondado para cima). Com 2 dias ou menos, vender abaixo
 * do custo ainda perde menos do que jogar fora. Devolve null quando não há preço de venda ou não sobra o que baixar.
 */
function markdownPrice({ sale, cost = null, left }) {
  const pct = markdownPct(left);
  if (!pct || !(sale > 0)) return null;
  let price = Math.floor((sale * (100 - pct)) / 100 / 10) * 10;
  let floored = false;
  if (cost > 0 && left > 2 && price < cost) { price = Math.ceil(cost / 10) * 10; floored = true; }
  if (price <= 0 || price >= sale) return null;
  return { pct, price, floored, realPct: round1(((sale - price) / sale) * 100), belowCost: cost > 0 && price < cost };
}

/**
 * Lotes que vencem em até `horizon` dias, com o preço sugerido. lots: lotes abertos (product_lots).
 * productOf(lot) -> produto ou null. costOf(produto) -> custo de cada unidade vendida ou null.
 * A quantidade do lote é na unidade de compra; com unidades por embalagem, vira unidades de venda.
 */
function markdownRows(lots, productOf, costOf, today, horizon = 15) {
  const rows = [];
  for (const lot of lots) {
    if (lot.closed_at) continue;
    const left = daysLeft(lot.expires_on, today);
    if (left < 0 || left > horizon) continue;
    const product = productOf(lot);
    const pack = product && Number(product.pack_qty) > 1 ? Number(product.pack_qty) : 1;
    const saleQty = lot.qty * pack;
    const sale = product ? product.sale_cents || null : null;
    const cost = product ? costOf(product) : null;
    const md = markdownPrice({ sale, cost, left });
    rows.push({
      lot, product, left, saleQty, sale, cost, md,
      atRisk: cost != null ? Math.round(cost * saleQty) : null,
      recover: md ? Math.round(md.price * saleQty) : null,
    });
  }
  return rows.sort((a, b) => a.left - b.left || (b.atRisk || 0) - (a.atRisk || 0) || a.lot.id - b.lot.id);
}

// ---------- 3. Endereço dos produtos ----------

/** Produtos em ordem de endereço (corredor 2 antes do 10), os sem endereço no fim, e agrupados por endereço. */
function byLocation(products) {
  const opts = { numeric: true, sensitivity: 'base' };
  const sorted = [...products].sort((a, b) => (a.location ? 0 : 1) - (b.location ? 0 : 1)
    || String(a.location || '').localeCompare(String(b.location || ''), 'pt-BR', opts) || a.name.localeCompare(b.name, 'pt-BR', opts));
  const groups = [];
  for (const p of sorted) {
    const loc = p.location || '';
    const last = groups[groups.length - 1];
    if (last && nameKey(last.location) === nameKey(loc)) last.products.push(p);
    else groups.push({ location: loc, products: [p] });
  }
  return groups;
}

// ---------- 4. Cestas e kits ----------

/**
 * Custo de uma cesta pelo último preço pago de cada item. items: [{ product_id, qty }] (qty em unidades de venda:
 * com unidades por embalagem, cada unidade; sem, a unidade de compra). products: Map(id -> produto).
 * lastPaid: Map(item_key -> { price_cents }). Devolve { rows, cost, missing, saleSum, saleMissing }.
 */
function kitCost(items, products, lastPaid) {
  const rows = [];
  for (const it of items) {
    const p = products.get(it.product_id);
    if (!p) continue;
    const last = lastPaid.get(p.item_key) || null;
    const unit = last ? unitCost(p, last.price_cents) : null;
    rows.push({
      item: it, product: p, unit, cost: unit != null ? Math.round(unit * it.qty) : null,
      sale: p.sale_cents ? Math.round(p.sale_cents * it.qty) : null,
    });
  }
  const missing = rows.filter((r) => r.cost == null).length;
  const saleMissing = rows.filter((r) => r.sale == null).length;
  return {
    rows, missing, saleMissing,
    cost: rows.reduce((t, r) => t + (r.cost || 0), 0),
    saleSum: rows.reduce((t, r) => t + (r.sale || 0), 0),
  };
}

/** Preço da cesta: sugerido pelo acréscimo, a margem do preço escolhido e quanto o cliente economiza contra os itens avulsos. */
function kitPrice({ cost, saleSum, markupPct, sale = null }) {
  const suggested = cost > 0 ? suggestedSale(cost, markupPct) : null;
  const price = sale || suggested;
  return {
    suggested, price,
    margin: price && cost > 0 ? marginPct(cost, price) : null,
    belowCost: price != null && cost > 0 && price < cost,
    customerSaves: price && saleSum > price ? saleSum - price : 0,
  };
}

/** O que comprar para montar `n` cestas, na unidade de compra de cada produto, arredondado para cima. */
function kitPurchase(items, products, n) {
  const by = new Map();
  for (const it of items) {
    const p = products.get(it.product_id);
    if (!p || !(n > 0)) continue;
    const pack = Number(p.pack_qty) > 1 ? Number(p.pack_qty) : 1;
    by.set(p.id, { product: p, need: (by.get(p.id)?.need || 0) + (it.qty * n) / pack });
  }
  return [...by.values()].map((r) => ({ ...r, qty: roundBuy(r.need, r.product.unit) }))
    .sort((a, b) => a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

// ---------- 5. Contas repetidas ----------

const digits = (s) => String(s || '').replace(/\D/g, '');

/**
 * Contas em aberto que parecem lançadas duas vezes: o mesmo código de boleto, ou o mesmo fornecedor com o mesmo valor
 * vencendo com até `days` dias de diferença. Parcelas do mesmo pedido não contam. ignored: Set("menorId-maiorId").
 */
function duplicatePayables(rows, ignored = new Set(), { days = 7 } = {}) {
  const open = rows.filter((p) => !p.paid_at);
  const pairs = [];
  const seen = new Set();
  const add = (a, b, kind) => {
    const [x, y] = a.id < b.id ? [a, b] : [b, a];
    const key = `${x.id}-${y.id}`;
    if (seen.has(key) || ignored.has(key)) return;
    if (x.order_id && x.order_id === y.order_id) return;
    seen.add(key);
    pairs.push({ key, a: x, b: y, kind });
  };
  const groups = (keyOf) => {
    const m = new Map();
    for (const p of open) {
      const k = keyOf(p);
      if (!k) continue;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(p);
    }
    return [...m.values()].filter((g) => g.length > 1);
  };
  for (const g of groups((p) => (digits(p.boleto).length >= 20 ? digits(p.boleto) : null))) {
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) add(g[i], g[j], 'boleto');
  }
  for (const g of groups((p) => (nameKey(p.supplier_name) && p.amount_cents > 0 ? `${nameKey(p.supplier_name)}|${p.amount_cents}` : null))) {
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) if (Math.abs(between(g[i].due_on, g[j].due_on)) <= days) add(g[i], g[j], 'valor');
    }
  }
  return pairs.sort((p, q) => (p.kind === 'boleto' ? 0 : 1) - (q.kind === 'boleto' ? 0 : 1) || p.a.due_on.localeCompare(q.a.due_on) || p.a.id - q.a.id);
}

// ---------- 6. Fornecedor suspenso ----------

/** A suspensão que vale hoje, ou null (sem suspensão ou já passou do "até"). */
function suspensionOf(s, today) {
  if (!s || !s.suspended_on) return null;
  if (s.suspended_until && s.suspended_until < today) return null;
  return { since: s.suspended_on, reason: s.suspended_reason || '', until: s.suspended_until || null };
}

// ---------- 7. Contagem rotativa ----------

/**
 * Cada categoria com o dia da última contagem e quando contar de novo. products: produtos ativos.
 * lastCounted: Map(product_id -> "AAAA-MM-DD"). everyDays: de quantos em quantos dias contar cada categoria.
 * status: 'nunca', 'atrasada' (passou do prazo), 'perto' (vence em até 3 dias) ou 'em_dia'.
 */
function rotationRows(products, lastCounted, today, everyDays = 30) {
  const by = new Map();
  for (const p of products) {
    const cat = p.category || '';
    if (!by.has(cat)) by.set(cat, { category: cat, products: 0, counted: 0, last: null });
    const g = by.get(cat);
    g.products++;
    const d = lastCounted.get(p.id) || null;
    if (d && (!g.last || d > g.last)) g.last = d;
    if (d && between(d, today) <= everyDays) g.counted++;
  }
  const rank = { nunca: 0, atrasada: 1, perto: 2, em_dia: 3 };
  return [...by.values()].map((g) => {
    if (!g.last) return { ...g, due: null, daysAgo: null, status: 'nunca' };
    const due = addDays(g.last, everyDays);
    const daysAgo = between(g.last, today);
    const left = between(today, due);
    return { ...g, due, daysAgo, status: left < 0 ? 'atrasada' : left <= 3 ? 'perto' : 'em_dia' };
  }).sort((a, b) => rank[a.status] - rank[b.status] || (a.due || '').localeCompare(b.due || '') || b.products - a.products
    || a.category.localeCompare(b.category, 'pt-BR'));
}

// ---------- 8. Desconto por quantidade ----------

/**
 * Vale a pena comprar mais pelo preço menor? normal: preço de sempre; offer: preço na quantidade maior; qty: quanto comprar
 * (na unidade de compra); stock: o que já tem; perWeek: consumo por semana; rateBp: quanto o dinheiro custa ao mês em
 * centésimos de por cento (150 = 1,5%); shelfDays: quantos dias o produto dura na prateleira (validade).
 * O dinheiro fica parado, em média, o tempo de gastar o estoque que já tem mais metade do tempo de gastar a compra nova.
 * O que passaria da validade conta como perda pelo preço pago.
 */
function volumeDeal({ normal, offer, qty, stock = 0, perWeek = null, rateBp = null, shelfDays = null }) {
  if (!(normal > 0) || !(offer > 0) || !(qty > 0)) return { error: 'dados' };
  if (offer >= normal) return { error: 'preco' };
  const have = stock > 0 ? stock : 0;
  const saving = Math.round((normal - offer) * qty);
  const out = {
    saving, pct: round1(((normal - offer) / normal) * 100), paid: Math.round(offer * qty),
    coverDays: null, holdDays: null, moneyCost: 0, usable: null, excess: 0, lossRisk: 0, bestQty: null,
  };
  if (perWeek > 0) {
    const perDay = perWeek / 7;
    out.coverDays = Math.round((have + qty) / perDay);
    out.holdDays = Math.round(have / perDay + qty / perDay / 2);
    if (rateBp > 0) out.moneyCost = Math.round(out.paid * (rateBp / 10000) * (out.holdDays / 30));
    if (shelfDays > 0) {
      out.usable = Math.max(0, Math.floor((perDay * shelfDays - have) * 1000) / 1000);
      if (qty > out.usable) {
        out.excess = Math.round((qty - out.usable) * 1000) / 1000;
        out.lossRisk = Math.round(out.excess * offer);
      }
      out.bestQty = Math.min(qty, out.usable);
    }
  }
  out.net = out.saving - out.moneyCost - out.lossRisk;
  out.worth = out.net > 0;
  return out;
}

// ---------- 9. Extrato para o fornecedor ----------

/**
 * Totais do extrato. orders: pedidos enviados no período ({ total_cents, freight_cents }). payables: contas do fornecedor
 * que vencem no período. credits: créditos com o fornecedor anotados no período.
 */
function statementTotals({ orders, payables, credits }, today) {
  const open = payables.filter((p) => !p.paid_at);
  return {
    bought: orders.reduce((t, o) => t + o.total_cents + (o.freight_cents || 0), 0),
    paid: payables.filter((p) => p.paid_at).reduce((t, p) => t + p.amount_cents, 0),
    open: open.reduce((t, p) => t + p.amount_cents, 0),
    overdue: open.filter((p) => p.due_on < today).reduce((t, p) => t + p.amount_cents, 0),
    creditsOpen: credits.filter((c) => !c.used_at).reduce((t, c) => t + c.amount_cents, 0),
    creditsUsed: credits.filter((c) => c.used_at).reduce((t, c) => t + c.amount_cents, 0),
  };
}

/** Texto para a loja mandar ao fornecedor (pelo WhatsApp) e conferir se o controle dos dois bate. */
function statementText({ shop, supplier, from, to, orders, payables, credits, totals }) {
  const lines = [`Olá, ${supplier}! Aqui é da ${shop}.`, `Para conferir nossas contas de ${brDay(from)} a ${brDay(to)}:`];
  if (orders.length) {
    lines.push('', '*Pedidos*');
    for (const o of orders) lines.push(`- ${shortDay(dayOf(o.sent_at))} ${o.title}: ${R(o.total_cents + (o.freight_cents || 0))}`);
    lines.push(`Total: ${R(totals.bought)}`);
  }
  const paid = payables.filter((p) => p.paid_at);
  if (paid.length) {
    lines.push('', '*Pagos*');
    for (const p of paid) lines.push(`- ${shortDay(p.paid_on || dayOf(p.paid_at))}: ${R(p.amount_cents)}${p.description ? ` (${p.description})` : ''}`);
  }
  const open = payables.filter((p) => !p.paid_at);
  if (open.length) {
    lines.push('', '*Em aberto*');
    for (const p of open) lines.push(`- vence ${shortDay(p.due_on)}: ${R(p.amount_cents)}${p.description ? ` (${p.description})` : ''}`);
  }
  const unused = credits.filter((c) => !c.used_at);
  if (unused.length) lines.push('', `*Créditos a nosso favor:* ${R(totals.creditsOpen)}`);
  if (!orders.length && !payables.length && !unused.length) lines.push('', 'Não encontramos pedidos nem contas neste período.');
  lines.push('', 'Pode conferir se bate com o seu controle? Obrigado!');
  return lines.join('\n');
}

// ---------- 10. Fornecedores parados ----------

/**
 * Fornecedores sem compra há `days` dias ou mais, e os que nunca venderam. purchases: [{ supplier_id, day, cents }].
 * Para os parados: última compra, dias sem comprar e quanto a loja comprou dele nos 12 meses antes da última compra.
 */
function idleSuppliers(suppliers, purchases, today, days = 90) {
  const by = new Map();
  for (const p of purchases) {
    if (!p.supplier_id) continue;
    if (!by.has(p.supplier_id)) by.set(p.supplier_id, []);
    by.get(p.supplier_id).push(p);
  }
  const idle = [];
  const never = [];
  for (const s of suppliers) {
    const list = by.get(s.id);
    if (!list) { never.push(s); continue; }
    const last = list.reduce((m, p) => (p.day > m ? p.day : m), '');
    const since = between(last, today);
    if (since < days) continue;
    const yearBefore = addDays(last, -365);
    const inYear = list.filter((p) => p.day > yearBefore);
    idle.push({ supplier: s, last, since, total: inYear.reduce((t, p) => t + p.cents, 0), buys: new Set(inYear.map((p) => p.day)).size });
  }
  idle.sort((a, b) => b.total - a.total || b.since - a.since || a.supplier.name.localeCompare(b.supplier.name, 'pt-BR'));
  never.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return { idle, never };
}

const qtyText = (n, unit) => formatQty(n, unit);

module.exports = {
  EXPENSE_CATEGORIES, EXPENSE_METHODS, expenseSummary, markdownPct, markdownPrice, markdownRows, byLocation, kitCost, kitPrice, kitPurchase,
  duplicatePayables, suspensionOf, rotationRows, volumeDeal, statementTotals, statementText, idleSuppliers, nameKey, qtyText,
};
