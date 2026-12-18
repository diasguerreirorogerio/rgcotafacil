'use strict';

// Décima primeira rodada, só as contas (sem banco nem tela): ofertas da loja, caderneta de fiado, tabelas de preço do
// fornecedor, fornecedor contra fornecedor, produtos sem cotar, previsão de gasto, marcas não aceitas, juros e multas pagos e
// tarefas da equipe. Valores em centavos e dias no formato "AAAA-MM-DD".

const { formatBRL, parseMoney } = require('./money');
const { itemKey } = require('./history');
const { words, nameScore } = require('./names');
const { normalizeUnit, splitLine } = require('./sheet');
const { daysBetween } = require('./stock');
const { addDays } = require('./payterms');
const { averageConsumption } = require('./consumption');
const { marginPct, unitCost } = require('./pricing');
const { cleanCategory } = require('./categories');

const dayOf = (sql) => String(sql || '').slice(0, 10);
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const pct1 = (n) => Math.round(n * 10) / 10;

// ---------- 1. Ofertas da loja ----------

/** Situação de uma oferta no dia: agendada (ainda não começou), andamento ou encerrada. */
function promoStatus(promo, today) {
  if (promo.starts_on > today) return 'agendada';
  if (promo.ends_on < today) return 'encerrada';
  return 'andamento';
}

/**
 * Linhas da tela de ofertas. promos: [{ id, product_id, promo_cents, starts_on, ends_on }]. products: Map(id -> produto).
 * lastPaid: Map(item_key -> { price_cents }). Devolve a oferta com o preço normal, o desconto, o custo e a margem na oferta.
 */
function promoRows(promos, products, lastPaid, today) {
  const out = [];
  for (const promo of promos) {
    const product = products.get(promo.product_id);
    if (!product) continue;
    const normal = product.sale_cents ?? null;
    const cost = unitCost(product, (lastPaid.get(product.item_key) || {}).price_cents ?? null);
    out.push({
      promo, product, normal, cost, status: promoStatus(promo, today),
      discountPct: normal > 0 && normal > promo.promo_cents ? pct1(((normal - promo.promo_cents) / normal) * 100) : null,
      margin: marginPct(cost, promo.promo_cents),
      belowCost: cost != null && promo.promo_cents < cost,
      notLower: normal != null && promo.promo_cents >= normal,
      daysLeft: daysBetween(today, promo.ends_on),
    });
  }
  return out.sort((a, b) => a.promo.ends_on.localeCompare(b.promo.ends_on) || a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

// ---------- 2. Caderneta de fiado ----------

/**
 * Resumo de um cliente do fiado. entries: [{ kind: 'compra' | 'pagamento', amount_cents, day }].
 * Devolve o saldo (o que o cliente deve), o último pagamento, há quantos dias está sem pagar (só com saldo) e se passou do limite.
 */
function creditSummary(customer, entries, today) {
  let balance = 0;
  let lastPayment = null;
  let firstOpen = null;
  for (const e of [...entries].sort((a, b) => a.day.localeCompare(b.day) || (a.id || 0) - (b.id || 0))) {
    if (e.kind === 'pagamento') {
      balance -= e.amount_cents;
      lastPayment = e.day;
      if (balance <= 0) firstOpen = null;
    } else {
      if (balance <= 0) firstOpen = e.day;
      balance += e.amount_cents;
    }
  }
  const since = balance > 0 ? (lastPayment && firstOpen && lastPayment > firstOpen ? lastPayment : firstOpen) : null;
  return {
    balance, lastPayment, since,
    daysOpen: since ? daysBetween(since, today) : null,
    overLimit: customer.limit_cents > 0 && balance > customer.limit_cents,
  };
}

/** Texto para lembrar o cliente do que está na caderneta (quem manda é a loja). */
function creditReminderText({ shop, customer, balance }) {
  const name = firstName(customer.name);
  return `Olá${name ? `, ${name}` : ''}! Aqui é do ${shop}. Passando para lembrar que na sua caderneta está ${formatBRL(balance)}. `
    + 'Quando puder, passe aqui para acertar. Obrigado!';
}

// ---------- 3. Tabelas de preço do fornecedor ----------

const MAX_LIST_ROWS = 500;
// Preço no fim da linha: "Café 500 g R$ 15,90", "Café 500 g 15.90", "Arroz 5kg 23".
const TRAILING_PRICE = /^(.*?)[\s:;|-]*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+,\d{1,2}|\d+[.,]\d{1,2}|\d+)\s*$/i;
const HEADER = /^(produto|descri|nome|item)/i;

/**
 * Lê a tabela de preços colada (da planilha, do WhatsApp ou do PDF copiado), uma linha por produto.
 * Aceita colunas separadas por tabulação ou ponto e vírgula (produto, unidade opcional, preço) ou o preço no fim da linha.
 * Devolve { rows: [{ line, name, unit, price_cents }], errors: [{ line, text }] }. unit fica '' quando não foi dita.
 */
function parsePriceList(text, { max = MAX_LIST_ROWS } = {}) {
  const rows = [];
  const errors = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line || rows.length >= max) return;
    const n = idx + 1;
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : null;
    let name = '';
    let unit = '';
    let price = null;
    if (sep) {
      const cells = splitLine(line, sep).filter((c) => c !== '');
      if (cells.length >= 2) {
        price = parseMoney(cells[cells.length - 1]);
        name = cells[0];
        if (cells.length >= 3) { const u = normalizeUnit(cells[1]); unit = u || ''; if (!u) name = `${cells[0]} ${cells[1]}`; }
      }
    }
    if (price == null) {
      const m = TRAILING_PRICE.exec(line);
      if (m && m[1].trim()) { name = m[1].trim(); price = parseMoney(m[2]); unit = ''; }
    }
    name = name.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name || price == null || !(price > 0)) {
      if (!(rows.length === 0 && errors.length === 0 && HEADER.test(line))) errors.push({ line: n, text: line.slice(0, 120) });
      return;
    }
    rows.push({ line: n, name, unit, price_cents: price });
  });
  return { rows, errors };
}

/** Produto da loja mais parecido com o nome da tabela (nota 0,6 ou mais), ou null. A mesma unidade, quando dita, desempata. */
function matchProduct(name, unit, products) {
  const w = words(name);
  let best = null;
  let bestScore = 0;
  for (const p of products) {
    let s = nameScore(w, p._words || words(p.name));
    if (unit && p.unit === unit) s += 0.05;
    if (s > bestScore) { best = p; bestScore = s; }
  }
  return bestScore >= 0.6 ? best : null;
}

/**
 * Melhor preço de cada produto nas tabelas que ainda valem. items: [{ item_key, name, unit, price_cents, supplier_id, supplier,
 * received_on, valid_until, list_id }] (só os ligados a um produto). Fica a tabela mais nova de cada fornecedor.
 * lastPaid: Map(item_key -> { price_cents }). Devolve [{ item_key, name, unit, offers: [...], best, lastPaid, diffPct }].
 */
function bestListPrices(items, lastPaid, today) {
  const by = new Map();
  for (const it of items) {
    if (!it.item_key || (it.valid_until && it.valid_until < today)) continue;
    if (!by.has(it.item_key)) by.set(it.item_key, { item_key: it.item_key, name: it.name, unit: it.unit, perSupplier: new Map() });
    const g = by.get(it.item_key);
    const cur = g.perSupplier.get(it.supplier_id);
    if (!cur || it.received_on > cur.received_on || (it.received_on === cur.received_on && it.list_id > cur.list_id)) g.perSupplier.set(it.supplier_id, it);
  }
  const out = [];
  for (const g of by.values()) {
    const offers = [...g.perSupplier.values()].sort((a, b) => a.price_cents - b.price_cents);
    const best = offers[0];
    const last = (lastPaid.get(g.item_key) || {}).price_cents ?? null;
    out.push({
      item_key: g.item_key, name: g.name, unit: g.unit, offers, best, lastPaid: last,
      diffPct: last > 0 ? pct1(((best.price_cents - last) / last) * 100) : null,
    });
  }
  return out.sort((a, b) => (a.diffPct ?? 999) - (b.diffPct ?? 999) || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- 4. Fornecedor contra fornecedor ----------

/**
 * Compara dois fornecedores nas cotações em que os dois deram preço para o mesmo produto.
 * rows: linhas do histórico das cotações ({ quote_id, item_key, item_name, unit, qty, supplier_id, price_cents, recorded_at }).
 * Devolve { count, aWins, bWins, ties, avgPct, aTotal, bTotal, products }. avgPct: quanto B cobra a mais (+) ou a menos (-)
 * que A, em média. aTotal e bTotal: o que custariam todos esses itens, nas quantidades cotadas, com um ou com o outro.
 */
function headToHead(rows, aId, bId) {
  const by = new Map();
  for (const r of rows) {
    if (r.quote_id == null || (r.supplier_id !== aId && r.supplier_id !== bId) || !(r.price_cents > 0)) continue;
    const k = `${r.quote_id}|${r.item_key}`;
    if (!by.has(k)) by.set(k, { r, a: null, b: null });
    const g = by.get(k);
    if (r.supplier_id === aId) g.a = r.price_cents; else g.b = r.price_cents;
  }
  let aWins = 0; let bWins = 0; let ties = 0; let sumPct = 0; let aTotal = 0; let bTotal = 0;
  const products = new Map();
  const pairs = [...by.values()].filter((g) => g.a != null && g.b != null)
    .sort((x, y) => String(x.r.recorded_at).localeCompare(String(y.r.recorded_at)));
  for (const g of pairs) {
    if (g.a < g.b) aWins++; else if (g.b < g.a) bWins++; else ties++;
    sumPct += ((g.b - g.a) / g.a) * 100;
    const qty = Number(g.r.qty) || 1;
    aTotal += Math.round(g.a * qty);
    bTotal += Math.round(g.b * qty);
    const p = products.get(g.r.item_key) || { item_key: g.r.item_key, name: g.r.item_name, unit: g.r.unit, count: 0, aWins: 0, bWins: 0 };
    p.count++;
    if (g.a < g.b) p.aWins++; else if (g.b < g.a) p.bWins++;
    Object.assign(p, { a: g.a, b: g.b, day: dayOf(g.r.recorded_at), name: g.r.item_name });
    products.set(g.r.item_key, p);
  }
  return {
    count: pairs.length, aWins, bWins, ties, avgPct: pairs.length ? pct1(sumPct / pairs.length) : null, aTotal, bTotal,
    products: [...products.values()].sort((x, y) => y.count - x.count || x.name.localeCompare(y.name, 'pt-BR')),
  };
}

// ---------- 5. Produtos sem cotar ----------

/**
 * Produtos comprados nos últimos `window` dias cuja última cotação de verdade (com 2 ou mais preços) tem mais de `days` dias,
 * ou que nunca foram cotados assim. rows: histórico ({ quote_id, item_key, supplier_id, supplier_name, price_cents, qty, bought,
 * recorded_at }). products: Map(item_key -> produto). Devolve [{ product, lastQuoted, daysSince, purchases, spent, lastSupplier }].
 */
function staleQuotes(rows, products, today, { days = 90, window = 180 } = {}) {
  const quoted = new Map(); // item_key -> último dia com 2+ preços na mesma cotação
  const perQuote = new Map();
  for (const r of rows) {
    if (r.quote_id == null) continue;
    const k = `${r.quote_id}|${r.item_key}`;
    if (!perQuote.has(k)) perQuote.set(k, { key: r.item_key, day: dayOf(r.recorded_at), suppliers: new Set() });
    perQuote.get(k).suppliers.add(r.supplier_id ?? r.supplier_name);
  }
  for (const q of perQuote.values()) {
    if (q.suppliers.size < 2) continue;
    if (!quoted.has(q.key) || q.day > quoted.get(q.key)) quoted.set(q.key, q.day);
  }
  const from = addDays(today, -window);
  const bought = new Map();
  for (const r of rows) {
    if (!r.bought) continue;
    const d = dayOf(r.recorded_at);
    if (d < from) continue;
    if (!bought.has(r.item_key)) bought.set(r.item_key, []);
    bought.get(r.item_key).push({ ...r, day: d });
  }
  const out = [];
  for (const [key, list] of bought) {
    const product = products.get(key);
    if (!product) continue;
    const lastQuoted = quoted.get(key) || null;
    const daysSince = lastQuoted ? daysBetween(lastQuoted, today) : null;
    if (lastQuoted && daysSince <= days) continue;
    const since = list.filter((r) => !lastQuoted || r.day > lastQuoted);
    if (!since.length) continue;
    const sorted = since.sort((a, b) => a.day.localeCompare(b.day));
    out.push({
      product, lastQuoted, daysSince, purchases: new Set(sorted.map((r) => r.day)).size,
      spent: sorted.reduce((s, r) => s + Math.round(r.price_cents * (Number(r.qty) || 0)), 0),
      lastSupplier: sorted[sorted.length - 1].supplier_name || '', lastDay: sorted[sorted.length - 1].day,
    });
  }
  return out.sort((a, b) => b.spent - a.spent || a.product.name.localeCompare(b.product.name, 'pt-BR'));
}

// ---------- 6. Previsão de gasto ----------

/**
 * Quanto a loja deve gastar nos próximos `days` dias, produto a produto, pelo consumo médio das compras e o último preço pago.
 * products: produtos ativos. bought: Map(item_key -> [{ qty, price_cents, recorded_at }]) em ordem de data.
 * Devolve { categories: [{ name, total, items }], total, items, noData }. Produto com menos de 2 compras fica em noData.
 */
function spendForecast(products, bought, today, { days = 30 } = {}) {
  const items = [];
  let noData = 0;
  for (const p of products) {
    const rows = bought.get(p.item_key);
    if (!rows || !rows.length) continue;
    const avg = averageConsumption(rows, today);
    const price = rows[rows.length - 1].price_cents;
    if (!avg || !(price > 0)) { noData++; continue; }
    const qty = avg.perDay * days;
    items.push({ product: p, perWeek: avg.perWeek, qty, price, total: Math.round(qty * price), category: cleanCategory(p.category) || 'Sem categoria' });
  }
  const cats = new Map();
  for (const it of items) {
    if (!cats.has(it.category)) cats.set(it.category, { name: it.category, total: 0, items: [] });
    const c = cats.get(it.category);
    c.total += it.total;
    c.items.push(it);
  }
  for (const c of cats.values()) c.items.sort((a, b) => b.total - a.total);
  const categories = [...cats.values()].sort((a, b) => b.total - a.total);
  return { categories, total: items.reduce((s, it) => s + it.total, 0), items: items.length, noData };
}

// ---------- 7. Marcas não aceitas ----------

/** Lista de marcas escrita pela loja ("Marca A, Marca B"). Até 10 marcas de até 40 letras, sem repetir. */
function parseBrands(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text || '').split(/[,;\n]/)) {
    const b = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    const k = plain(b);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(b);
    if (out.length >= 10) break;
  }
  return out;
}

/** A marca não aceita que aparece na observação do fornecedor ("Pilão 500 g"), comparando palavras inteiras sem acento. */
function rejectedBrand(note, brands) {
  const n = ` ${plain(note)} `;
  if (n.trim() === '') return null;
  return brands.find((b) => { const k = plain(b); return k && n.includes(` ${k} `); }) || null;
}

/**
 * Preços da comparação com marca que a loja não aceita. perItem: cmp.perItem. offers: propostas com notes (marca por item).
 * brands: Map(item_key -> [marcas]). Devolve [{ item, offer, brand, note, price, chosen }].
 */
function rejectedRows(perItem, offers, brands, keyOf) {
  const out = [];
  for (const row of perItem) {
    const list = brands.get(keyOf(row.item));
    if (!list || !list.length) continue;
    for (const offer of offers) {
      const note = (offer.notes || {})[row.item.id];
      const price = row.prices[offer.id];
      if (price == null || !note) continue;
      const brand = rejectedBrand(note, list);
      if (brand) out.push({ item: row.item, offer, brand, note, price, chosen: !!row.choice && row.choice.offerId === offer.id });
    }
  }
  return out;
}

// ---------- 8. Juros e multas pagos ----------

/**
 * Resumo dos juros e multas pagos. paid: contas pagas com late_fee_cents ({ supplier_name, due_on, paid_on, amount_cents,
 * late_fee_cents }). Devolve { total, count, months: [{ month, total, count }], suppliers: [{ name, total, count, avgDays }] }.
 */
function lateFeeSummary(paid) {
  const months = new Map();
  const suppliers = new Map();
  let total = 0;
  const list = paid.filter((p) => p.late_fee_cents > 0);
  for (const p of list) {
    const day = p.paid_on || p.due_on;
    const m = day.slice(0, 7);
    const late = Math.max(0, daysBetween(p.due_on, day));
    total += p.late_fee_cents;
    const mm = months.get(m) || { month: m, total: 0, count: 0 };
    mm.total += p.late_fee_cents; mm.count++;
    months.set(m, mm);
    const name = p.supplier_name || 'Sem fornecedor';
    const s = suppliers.get(name) || { name, total: 0, count: 0, days: 0 };
    s.total += p.late_fee_cents; s.count++; s.days += late;
    suppliers.set(name, s);
  }
  return {
    total, count: list.length,
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    suppliers: [...suppliers.values()].map((s) => ({ name: s.name, total: s.total, count: s.count, avgDays: Math.round(s.days / s.count) }))
      .sort((a, b) => b.total - a.total),
  };
}

/** Juros e multa em % sobre a conta e por mês de atraso (para comparar com a taxa do dinheiro). */
function lateFeeRate(amount, fee, daysLate) {
  if (!(amount > 0) || !(fee > 0)) return null;
  const pct = (fee / amount) * 100;
  return { pct: pct1(pct), monthly: daysLate > 0 ? pct1(pct * (30 / daysLate)) : null };
}

// ---------- 9. Tarefas da equipe ----------

/** Separa as tarefas abertas em atrasadas, de hoje, próximas e sem data, cada grupo pela data. */
function taskGroups(tasks, today) {
  const open = tasks.filter((t) => !t.done_at);
  const byDue = (a, b) => (a.due_on || '').localeCompare(b.due_on || '') || a.id - b.id;
  return {
    late: open.filter((t) => t.due_on && t.due_on < today).sort(byDue),
    today: open.filter((t) => t.due_on === today).sort(byDue),
    next: open.filter((t) => t.due_on && t.due_on > today).sort(byDue),
    noDate: open.filter((t) => !t.due_on).sort((a, b) => a.id - b.id),
  };
}

module.exports = {
  promoStatus, promoRows, creditSummary, creditReminderText, parsePriceList, matchProduct, bestListPrices, headToHead,
  staleQuotes, spendForecast, parseBrands, rejectedBrand, rejectedRows, lateFeeSummary, lateFeeRate, taskGroups, MAX_LIST_ROWS,
  itemKey,
};
