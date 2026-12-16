'use strict';

// Décima rodada, só as contas (sem banco): encomendas de clientes, recebimento com temperatura, visitas de vendedores,
// metas com fornecedor, tempo de resposta, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar
// antes e compras por pessoa da equipe.

const { formatBRL: R, formatQty, lineTotal } = require('./money');
const { daysBetween } = require('./stock');

const round1 = (n) => Math.round(n * 10) / 10;
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');

// ---------- 1. Encomendas de clientes ----------

const CUSTOMER_STATUS = ['aberta', 'pedida', 'chegou', 'entregue', 'cancelada'];
const CUSTOMER_STATUS_LABEL = {
  aberta: 'Anotada', pedida: 'Pedida ao fornecedor', chegou: 'Chegou na loja', entregue: 'Entregue ao cliente', cancelada: 'Cancelada',
};

/** Quanto o cliente ainda paga: valor combinado menos o sinal. null quando não há valor combinado. */
function toPay(order) {
  if (order.price_cents == null) return null;
  return Math.max(0, order.price_cents - (order.deposit_cents || 0));
}

/** Texto para avisar o cliente de que a encomenda chegou. Quem manda é a loja. */
function customerReadyText({ shop, order }) {
  const first = String(order.customer || '').trim().split(/\s+/)[0] || '';
  const rest = toPay(order);
  return [
    `Olá${first ? `, ${first}` : ''}! Aqui é do ${shop}.`,
    `Sua encomenda chegou: ${order.name} (${formatQty(order.qty, order.unit)}).`,
    rest ? `Falta pagar ${R(rest)}.` : (order.price_cents != null ? 'Já está paga.' : ''),
    'Pode passar para buscar quando quiser.',
  ].filter(Boolean).join('\n');
}

// ---------- 2. Recebimento com temperatura ----------

/**
 * Confere o registro do recebimento. r: { cold_temp, frozen_temp, vehicle_ok, packaging_ok } (null = não anotado).
 * limits: { coldMax, frozenMax } em °C. Devolve a lista de problemas, em frases curtas; vazia quando está tudo certo.
 */
function receiptProblems(r, limits) {
  const out = [];
  const num = (n) => String(n).replace('.', ',');
  if (r.cold_temp != null && limits.coldMax != null && r.cold_temp > limits.coldMax) {
    out.push(`refrigerados a ${num(r.cold_temp)} °C (limite ${num(limits.coldMax)} °C)`);
  }
  if (r.frozen_temp != null && limits.frozenMax != null && r.frozen_temp > limits.frozenMax) {
    out.push(`congelados a ${num(r.frozen_temp)} °C (limite ${num(limits.frozenMax)} °C)`);
  }
  if (r.vehicle_ok === 0) out.push('veículo sem condição de higiene');
  if (r.packaging_ok === 0) out.push('embalagens danificadas ou abertas');
  return out;
}

/** Lê uma temperatura escrita como "4", "4,5" ou "-18". null quando vazio, NaN quando não dá para ler ou está fora de -40 a 40. */
function parseTemp(input) {
  const t = String(input ?? '').trim().replace(',', '.').replace(/\s*°?\s*c?$/i, '');
  if (!t) return null;
  if (!/^-?\d{1,2}(\.\d)?$/.test(t)) return NaN;
  const n = Number(t);
  return n < -40 || n > 40 ? NaN : n;
}

// ---------- 3. Visitas de vendedores ----------

/**
 * visits: [{ supplier_id, supplier, day, next_on, ... }]. A última visita de cada fornecedor diz quando ele volta.
 * Devolve { upcoming: [...], late: [...] }: upcoming são as visitas marcadas de hoje em diante (as de hoje primeiro),
 * late as que já passaram do dia marcado sem uma visita nova anotada.
 */
function visitAgenda(visits, today) {
  const last = new Map();
  for (const v of visits) {
    const cur = last.get(v.supplier_id);
    if (!cur || v.day > cur.day || (v.day === cur.day && v.id > cur.id)) last.set(v.supplier_id, v);
  }
  const upcoming = []; const late = [];
  for (const v of last.values()) {
    if (!v.next_on) continue;
    if (v.next_on >= today) upcoming.push({ ...v, inDays: daysBetween(today, v.next_on) });
    else late.push({ ...v, lateDays: daysBetween(v.next_on, today) });
  }
  upcoming.sort((a, b) => a.next_on.localeCompare(b.next_on) || a.supplier.localeCompare(b.supplier, 'pt-BR'));
  late.sort((a, b) => a.next_on.localeCompare(b.next_on));
  return { upcoming, late };
}

// ---------- 4. Metas com fornecedor ----------

/**
 * Andamento de uma meta de compras com um fornecedor (bônus por volume).
 * target: { starts_on, ends_on, target_cents }. done: quanto já foi comprado no período (centavos). today: "AAAA-MM-DD".
 * Devolve { pct, missing, totalDays, elapsed, left, projected, status, perWeek }.
 * status: 'batida' | 'no-ritmo' | 'abaixo' | 'nao-comecou' | 'perdida'.
 */
function targetProgress(target, done, today) {
  const totalDays = daysBetween(target.starts_on, target.ends_on) + 1;
  const missing = Math.max(0, target.target_cents - done);
  const pct = target.target_cents > 0 ? Math.min(999, Math.round((done / target.target_cents) * 100)) : 0;
  let elapsed; let left;
  if (today < target.starts_on) { elapsed = 0; left = totalDays; } else if (today > target.ends_on) { elapsed = totalDays; left = 0; } else {
    elapsed = daysBetween(target.starts_on, today) + 1;
    left = totalDays - elapsed;
  }
  const projected = elapsed > 0 ? Math.round((done / elapsed) * totalDays) : null;
  let status;
  if (done >= target.target_cents) status = 'batida';
  else if (today > target.ends_on) status = 'perdida';
  else if (today < target.starts_on) status = 'nao-comecou';
  else status = projected >= target.target_cents ? 'no-ritmo' : 'abaixo';
  // Quanto comprar por semana, do que falta, para bater no prazo (contando hoje).
  const daysToGo = today > target.ends_on ? 0 : (today < target.starts_on ? totalDays : left + 1);
  const perWeek = missing > 0 && daysToGo > 0 ? Math.round((missing / daysToGo) * 7) : null;
  return { pct, missing, totalDays, elapsed, left, projected, status, perWeek };
}

// ---------- 5. Tempo de resposta dos fornecedores ----------

const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * rows: um por convite ({ supplier_id, supplier, asked_at: Date, responded_at: Date | null, entered_by }).
 * Resposta anotada pela equipe (entered_by) conta como respondida, mas fica fora do tempo, que mede o próprio fornecedor.
 * Devolve por fornecedor { supplier_id, supplier, invited, answered, own, medianHours, within24, rate }, quem responde mais
 * rápido primeiro (quem nunca respondeu por último).
 */
function responseStats(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.supplier_id)) by.set(r.supplier_id, { supplier_id: r.supplier_id, supplier: r.supplier, invited: 0, answered: 0, hours: [] });
    const s = by.get(r.supplier_id);
    s.invited++;
    if (!r.responded_at) continue;
    s.answered++;
    if (r.entered_by) continue;
    s.hours.push(Math.max(0, (r.responded_at - r.asked_at) / 3600000));
  }
  return [...by.values()].map((s) => {
    const med = median(s.hours);
    return {
      supplier_id: s.supplier_id, supplier: s.supplier, invited: s.invited, answered: s.answered, own: s.hours.length,
      medianHours: med == null ? null : round1(med),
      within24: s.hours.length ? Math.round((s.hours.filter((h) => h <= 24).length / s.hours.length) * 100) : null,
      rate: Math.round((s.answered / s.invited) * 100),
    };
  }).sort((a, b) => (a.medianHours == null) - (b.medianHours == null) || (a.medianHours ?? 0) - (b.medianHours ?? 0)
    || b.rate - a.rate || a.supplier.localeCompare(b.supplier, 'pt-BR'));
}

/** "3 horas", "1 dia e 4 horas", "menos de 1 hora". */
function hoursText(h) {
  if (h == null) return '—';
  if (h < 1) return 'menos de 1 hora';
  if (h < 24) { const n = Math.round(h); return `${n} ${n === 1 ? 'hora' : 'horas'}`; }
  const d = Math.floor(h / 24); const rest = Math.round(h - d * 24);
  return `${d} ${d === 1 ? 'dia' : 'dias'}${rest ? ` e ${rest} ${rest === 1 ? 'hora' : 'horas'}` : ''}`;
}

// ---------- 6. Sazonalidade ----------

/**
 * O que a loja comprou num mês no ano passado e quanto já comprou do mesmo produto no mesmo mês deste ano.
 * bought: compras do histórico ({ item_key, item_name, unit, qty, price_cents, day: "AAAA-MM-DD" }). month: "AAAA-MM" (deste ano).
 * Devolve [{ item_key, name, unit, lastQty, lastSpend, lastTimes, nowQty }], do maior gasto para o menor.
 */
function seasonalRows(bought, month) {
  const [y, m] = month.split('-');
  const lastMonth = `${Number(y) - 1}-${m}`;
  const by = new Map();
  for (const r of bought) {
    const mm = r.day.slice(0, 7);
    if (mm !== lastMonth && mm !== month) continue;
    if (!by.has(r.item_key)) by.set(r.item_key, { item_key: r.item_key, name: r.item_name, unit: r.unit, lastQty: 0, lastSpend: 0, lastDays: new Set(), nowQty: 0 });
    const g = by.get(r.item_key);
    if (mm === lastMonth) {
      g.lastQty += Number(r.qty) || 0;
      g.lastSpend += lineTotal(r.price_cents, r.qty);
      g.lastDays.add(r.day);
      g.name = r.item_name;
    } else g.nowQty += Number(r.qty) || 0;
  }
  return [...by.values()].filter((g) => g.lastQty > 0)
    .map(({ lastDays, ...g }) => ({ ...g, lastQty: Math.round(g.lastQty * 1000) / 1000, nowQty: Math.round(g.nowQty * 1000) / 1000, lastTimes: lastDays.size }))
    .sort((a, b) => b.lastSpend - a.lastSpend || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- 7. Valor do estoque ----------

/**
 * products: produtos ativos com estoque ({ item_key, name, unit, category, stock_qty }).
 * lastPaid: Map(item_key -> { price_cents, day }). today: "AAAA-MM-DD". idleDays: sem compra há mais que isso conta como parado.
 * Devolve { total, count, categories: [{ name, total, items }], noPrice: [...], idle: [...] }.
 */
function stockValue(products, lastPaid, today, { idleDays = 60 } = {}) {
  const cats = new Map(); const noPrice = []; const idle = [];
  let total = 0; let count = 0;
  for (const p of products) {
    if (!(p.stock_qty > 0)) continue;
    const last = lastPaid.get(p.item_key);
    if (!last) { noPrice.push(p); continue; }
    const value = lineTotal(last.price_cents, p.stock_qty);
    const row = { ...p, price_cents: last.price_cents, last_day: last.day, value, idle: daysBetween(last.day, today) };
    const cat = p.category || 'Sem categoria';
    if (!cats.has(cat)) cats.set(cat, { name: cat, total: 0, items: [] });
    cats.get(cat).items.push(row);
    cats.get(cat).total += value;
    total += value; count++;
    if (row.idle > idleDays) idle.push(row);
  }
  const categories = [...cats.values()].sort((a, b) => b.total - a.total);
  for (const c of categories) c.items.sort((a, b) => b.value - a.value);
  idle.sort((a, b) => b.value - a.value);
  return { total, count, categories, noPrice: noPrice.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')), idle };
}

// ---------- 8. Comprar antes do aumento ----------

/**
 * Quanto vale comprar antes de um aumento de preço anunciado.
 * price: preço de hoje (centavos por unidade). pct: aumento em %. perDay: consumo por dia. stock: estoque de hoje.
 * daysUntil: dias até o aumento. rateBp: quanto o dinheiro custa ou rende ao mês (150 = 1,5%), ou null. covers: dias depois do aumento.
 * Para cada cobertura: { cover, qty (comprar agora), after (parte que seria comprada já com aumento), saving, cost, net }.
 * cost é o custo do dinheiro parado: a parte comprada antes fica, em média, daysUntil + cover/2 dias na prateleira.
 */
function aheadPlan({ price, pct, perDay, stock = 0, daysUntil, rateBp = null, covers = [14, 30, 60, 90] }) {
  const r = Math.max(0, Number(rateBp) || 0) / 10000;
  const leftAtIncrease = Math.max(0, (stock || 0) - perDay * daysUntil);
  return covers.map((cover) => {
    const need = perDay * (daysUntil + cover) - Math.max(0, stock || 0);
    const qty = need <= 0 ? 0 : (need >= 10 ? Math.ceil(need) : Math.ceil(need * 10) / 10);
    // Do que se compra agora, o que seria consumido depois do aumento (o estoque de hoje é gasto primeiro).
    const after = Math.max(0, Math.min(qty, perDay * cover - leftAtIncrease));
    const saving = Math.round(after * price * (pct / 100));
    const cost = Math.round(after * price * r * ((daysUntil + cover / 2) / 30));
    return { cover, qty, after: Math.round(after * 10) / 10, saving, cost, net: saving - cost, money: lineTotal(price, qty) };
  });
}

// ---------- 9. Desconto por pagar antes ----------

/**
 * Desconto oferecido para pagar uma conta antes do vencimento. p: { amount_cents, due_on, early_discount_cents, early_until }.
 * payOn: dia em que a loja pagaria (o limite do desconto). rateBp: quanto o dinheiro custa ou rende ao mês, ou null.
 * Devolve { pct, days, monthly, worth } ou null sem desconto. monthly é o rendimento ao mês de pagar antes (%),
 * worth diz se passa da taxa da loja (null sem taxa).
 */
function earlyPayment(p, payOn, rateBp = null) {
  const disc = p.early_discount_cents;
  if (!(disc > 0) || !(p.amount_cents > disc)) return null;
  const days = Math.max(0, daysBetween(payOn, p.due_on));
  const pct = round1((disc / p.amount_cents) * 100);
  const monthly = days > 0 ? Math.round(((disc / (p.amount_cents - disc)) / (days / 30)) * 1000) / 10 : null;
  // Pagar no próprio vencimento com desconto é só ganho; antes disso, compara com a taxa da loja (sem taxa, não dá para dizer).
  let worth;
  if (monthly == null) worth = true;
  else if (rateBp == null) worth = null;
  else worth = monthly * 100 > rateBp;
  return { pct, days, monthly, worth };
}

// ---------- 10. Compras por pessoa da equipe ----------

/**
 * orders: pedidos enviados ({ id, sent_by, approved_by, total_cents, freight_cents, direct, offers }), em que offers é quantas
 * propostas a cotação tinha. above: Set dos pedidos com item acima do menor preço. quotes: Map(nome -> cotações criadas).
 * Devolve uma linha por pessoa: { name, orders, total, avg, approved, direct, single, above, quotes }, quem comprou mais primeiro.
 */
function teamPurchases(orders, above = new Set(), quotes = new Map()) {
  const by = new Map();
  const row = (name) => {
    if (!by.has(name)) by.set(name, { name, orders: 0, total: 0, approved: 0, direct: 0, single: 0, above: 0, quotes: quotes.get(name) || 0 });
    return by.get(name);
  };
  for (const o of orders) {
    const r = row(o.sent_by || 'Sem nome');
    r.orders++;
    r.total += (o.total_cents || 0) + (o.freight_cents || 0);
    if (o.direct) r.direct++;
    else if ((o.offers || 0) < 2) r.single++;
    if (above.has(o.id)) r.above++;
    if (o.approved_by) row(o.approved_by).approved++;
  }
  for (const [name, n] of quotes) if (!by.has(name) && n) row(name);
  return [...by.values()].map((r) => ({ ...r, avg: r.orders ? Math.round(r.total / r.orders) : 0 }))
    .sort((a, b) => b.total - a.total || b.quotes - a.quotes || a.name.localeCompare(b.name, 'pt-BR'));
}

module.exports = {
  CUSTOMER_STATUS, CUSTOMER_STATUS_LABEL, toPay, customerReadyText, receiptProblems, parseTemp, visitAgenda, targetProgress,
  median, responseStats, hoursText, seasonalRows, stockValue, aheadPlan, earlyPayment, teamPurchases, brDay,
};
