'use strict';

// Contas da décima quinta rodada, sem banco: trocas com fornecedor, mercadoria consignada, reclamações de clientes,
// vale-presente, conferência de preço na gôndola, documentos da loja, contas de consumo, orçamentos de serviço,
// reajuste em lote do preço de venda e fechamento do caixa.

const crypto = require('crypto');
const { addDays } = require('./payterms');
const { marginPct } = require('./pricing');
const { shiftMonth } = require('./dates');

const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const round2 = (n) => Math.round(n * 100) / 100;
const EPS = 0.0005;

// ---------- 1. Trocas com fornecedor ----------

const RETURN_REASONS = { vencido: 'Vencido', avariado: 'Avariado', defeito: 'Com defeito', errado: 'Veio errado', outro: 'Outro' };
const RETURN_STATUS = { aguardando: 'Aguardando o fornecedor', trocado: 'Trocado por mercadoria', creditado: 'Virou crédito', recusado: 'Fornecedor recusou' };

const returnValue = (r) => (r.unit_cents == null ? null : Math.round(r.qty * r.unit_cents));

/** Trocas em aberto: total em jogo e a conta de cada fornecedor, o mais antigo primeiro. */
function returnsSummary(rows, today) {
  const pending = rows.filter((r) => r.status === 'aguardando');
  const bySupplier = new Map();
  for (const r of pending) {
    const key = r.supplier_id ? `id:${r.supplier_id}` : `n:${String(r.supplier_name).toLowerCase()}`;
    const s = bySupplier.get(key) || { supplier_id: r.supplier_id || null, name: r.supplier_name, count: 0, cents: 0, noPrice: 0, oldest: r.separated_on };
    s.count++;
    const v = returnValue(r);
    if (v == null) s.noPrice++; else s.cents += v;
    if (r.separated_on < s.oldest) s.oldest = r.separated_on;
    bySupplier.set(key, s);
  }
  const suppliers = [...bySupplier.values()].map((s) => ({ ...s, waitingDays: daysBetween(s.oldest, today) }))
    .sort((a, b) => a.oldest.localeCompare(b.oldest) || b.cents - a.cents);
  return {
    pending: pending.length,
    cents: suppliers.reduce((t, s) => t + s.cents, 0),
    old: pending.filter((r) => daysBetween(r.separated_on, today) > 30).length,
    suppliers,
  };
}

// ---------- 2. Mercadoria consignada ----------

/** Situação de um lote consignado: o que ainda está na loja, o que a loja deve e se o acerto passou do dia. */
function consignmentStatus(c, today) {
  const onHand = round2(Math.max(0, c.received_qty - c.sold_qty - c.returned_qty));
  const owed = Math.round(c.sold_qty * c.unit_cents);
  const settled = !!c.settled_on;
  const late = !settled && !!c.settle_on && c.settle_on < today;
  const dueIn = !settled && c.settle_on ? daysBetween(today, c.settle_on) : null;
  const margin = c.sale_cents ? marginPct(c.unit_cents, c.sale_cents) : null;
  return { onHand, owed, settled, late, dueIn, margin, stockCents: Math.round(onHand * c.unit_cents) };
}

/** Cabe mais esta venda ou devolução no que ainda está na loja? */
function consignmentFits(c, addSold, addReturned) {
  return addSold >= 0 && addReturned >= 0 && c.sold_qty + c.returned_qty + addSold + addReturned <= c.received_qty + EPS;
}

function consignmentTotals(list, today) {
  const open = list.filter((c) => !c.settled_on).map((c) => ({ c, s: consignmentStatus(c, today) }));
  return {
    open: open.length,
    owed: open.reduce((t, x) => t + x.s.owed, 0),
    stock: open.reduce((t, x) => t + x.s.stockCents, 0),
    late: open.filter((x) => x.s.late).length,
  };
}

// ---------- 3. Reclamações de clientes ----------

const COMPLAINT_KINDS = {
  estragado: 'Estragado ou mofado', vencido: 'Vendido vencido', sabor: 'Sabor ou cheiro estranho', embalagem: 'Embalagem furada ou estufada',
  corpo: 'Corpo estranho', peso: 'Peso ou quantidade menor', outro: 'Outro',
};

/** Reclamações dos últimos `days` dias, contadas por produto e por fornecedor. Três ou mais do mesmo produto acendem o aviso. */
function complaintReport(rows, today, days = 90) {
  const from = addDays(today, -days);
  const recent = rows.filter((r) => r.heard_on >= from && r.heard_on <= today);
  const count = (keyOf, labelOf) => {
    const m = new Map();
    for (const r of recent) {
      const k = keyOf(r);
      if (!k) continue;
      const e = m.get(k) || { label: labelOf(r), count: 0, open: 0, kinds: {} };
      e.count++;
      if (!r.resolved_on) e.open++;
      e.kinds[r.kind] = (e.kinds[r.kind] || 0) + 1;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'pt-BR'));
  };
  const products = count((r) => (r.product_id ? `p${r.product_id}` : `n${String(r.name).toLowerCase()}`), (r) => r.name);
  const suppliers = count((r) => (r.supplier_id ? `s${r.supplier_id}` : r.supplier_name ? `n${r.supplier_name.toLowerCase()}` : null), (r) => r.supplier_name);
  return {
    total: recent.length, open: recent.filter((r) => !r.resolved_on).length,
    products, suppliers, repeated: products.filter((p) => p.count >= 3),
  };
}

// ---------- 4. Vale-presente e vale-troca ----------

const VOUCHER_KINDS = { presente: 'Vale-presente', troca: 'Vale-troca' };
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Código do vale sem letras que confundem (O e 0, I e 1): "VP-7KQ2-MX4D". */
function voucherCode(randomBytes = crypto.randomBytes) {
  const b = randomBytes(8);
  const chars = [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  return `VP-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

/** O que a pessoa digita vira o código: sem espaços, maiúsculo, com o "VP-" se faltar. */
function normalizeCode(input) {
  const s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return '';
  const body = s.startsWith('VP') ? s.slice(2) : s;
  if (body.length !== 8) return '';
  return `VP-${body.slice(0, 4)}-${body.slice(4)}`;
}

function voucherState(v, uses, today) {
  const used = uses.reduce((t, u) => t + u.amount_cents, 0);
  const balance = Math.max(0, v.amount_cents - used);
  const status = v.cancelled_on ? 'cancelado' : balance === 0 ? 'usado' : v.expires_on && v.expires_on < today ? 'vencido' : 'ativo';
  const expiresIn = v.expires_on ? daysBetween(today, v.expires_on) : null;
  return { used, balance, status, expiresIn };
}

/** Quanto a loja ainda deve em vales ativos, e quanto venceu sem uso (saldo que ficou com a loja). */
function voucherTotals(items) {
  const sum = (st) => items.filter((x) => x.state.status === st).reduce((t, x) => t + x.state.balance, 0);
  return { active: sum('ativo'), expired: sum('vencido'), activeCount: items.filter((x) => x.state.status === 'ativo').length };
}

// ---------- 5. Conferência de preço na gôndola ----------

/** O preço que deveria estar na gôndola: a oferta ativa da loja, se houver, senão o preço de venda. */
function expectedPrice(product, promos, today, storeId = null) {
  const promo = promos.filter((o) => o.product_id === product.id && o.starts_on <= today && o.ends_on >= today
    && (o.store_id == null || storeId == null || o.store_id === storeId))
    .sort((a, b) => a.promo_cents - b.promo_cents)[0];
  if (promo) return { cents: promo.promo_cents, promo: true };
  return { cents: product.sale_cents ?? null, promo: false };
}

function priceCheck(shelf, expected) {
  if (expected == null) return { result: 'sem_preco', diff: null };
  const diff = shelf - expected;
  return { result: diff === 0 ? 'ok' : diff > 0 ? 'acima' : 'abaixo', diff };
}

// ---------- 6. Documentos e licenças da loja ----------

const DOC_KINDS = {
  alvara: { label: 'Alvará de funcionamento', months: 12 },
  sanitaria: { label: 'Licença sanitária', months: 12 },
  bombeiros: { label: 'Bombeiros (AVCB ou CLCB)', months: 36 },
  dedetizacao: { label: 'Dedetização', months: 6 },
  caixa_agua: { label: "Limpeza da caixa d'água", months: 6 },
  extintores: { label: 'Recarga dos extintores', months: 12 },
  certificado: { label: 'Certificado digital', months: 12 },
  balanca: { label: 'Aferição da balança (Inmetro)', months: 12 },
  outro: { label: 'Outro', months: 12 },
};

function docStatus(doc, today, warnDays = 30) {
  const left = daysBetween(today, doc.expires_on);
  return { left, status: left < 0 ? 'vencido' : left <= warnDays ? 'vence' : 'ok' };
}

/** Próxima validade sugerida a partir de um dia, pelos meses de costume do tipo de documento. */
function nextExpiry(kind, fromDay) {
  const months = (DOC_KINDS[kind] || DOC_KINDS.outro).months;
  const [y, m, d] = fromDay.split('-').map(Number);
  const target = shiftMonth(`${y}-${String(m).padStart(2, '0')}`, months);
  const last = new Date(Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)), 0)).getUTCDate();
  return `${target}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// ---------- 7. Contas de consumo ----------

const UTILITIES = {
  luz: { label: 'Energia (luz)', unit: 'kWh' },
  agua: { label: 'Água', unit: 'm³' },
  gas: { label: 'Gás', unit: 'kg' },
  internet: { label: 'Internet', unit: null },
  telefone: { label: 'Telefone', unit: null },
};

/**
 * Para cada tipo de conta, o último mês anotado comparado com a média dos 3 meses antes dele e com o mesmo mês do ano
 * anterior. Subir mais de 20% sobre a média acende o aviso. Também dá o preço por kWh, m³ ou kg quando o consumo foi anotado.
 */
function utilityRows(bills) {
  const out = [];
  for (const [kind, def] of Object.entries(UTILITIES)) {
    const mine = bills.filter((b) => b.kind === kind).sort((a, b) => a.month.localeCompare(b.month));
    if (!mine.length) continue;
    const last = mine[mine.length - 1];
    const byMonth = new Map(mine.map((b) => [b.month, b]));
    const prev = [1, 2, 3].map((n) => byMonth.get(shiftMonth(last.month, -n))).filter(Boolean);
    const avg = prev.length ? Math.round(prev.reduce((t, b) => t + b.amount_cents, 0) / prev.length) : null;
    const changePct = avg ? Math.round(((last.amount_cents - avg) / avg) * 1000) / 10 : null;
    const yearAgo = byMonth.get(shiftMonth(last.month, -12)) || null;
    const yearPct = yearAgo ? Math.round(((last.amount_cents - yearAgo.amount_cents) / yearAgo.amount_cents) * 1000) / 10 : null;
    const perUnit = def.unit && last.usage > 0 ? Math.round(last.amount_cents / last.usage) : null;
    const usageAvg = prev.filter((b) => b.usage > 0);
    const usagePct = def.unit && last.usage > 0 && usageAvg.length
      ? Math.round(((last.usage - usageAvg.reduce((t, b) => t + b.usage, 0) / usageAvg.length) / (usageAvg.reduce((t, b) => t + b.usage, 0) / usageAvg.length)) * 1000) / 10 : null;
    out.push({ kind, ...def, last, avg, changePct, yearAgo, yearPct, perUnit, usagePct, alert: changePct != null && changePct > 20, history: mine.slice(-12).reverse() });
  }
  return out;
}

// ---------- 8. Orçamentos de serviço ----------

/** Compara as propostas: a mais barata, a mais rápida e a de garantia mais longa, e quanto cada uma custa a mais. */
function compareBids(bids) {
  if (!bids.length) return { rows: [], cheapest: null, fastest: null, longest: null };
  const min = Math.min(...bids.map((b) => b.amount_cents));
  const withDays = bids.filter((b) => b.days != null);
  const withWarranty = bids.filter((b) => b.warranty_months > 0);
  const fastest = withDays.length ? withDays.reduce((a, b) => (b.days < a.days || (b.days === a.days && b.amount_cents < a.amount_cents) ? b : a)) : null;
  const longest = withWarranty.length ? withWarranty.reduce((a, b) => (b.warranty_months > a.warranty_months
    || (b.warranty_months === a.warranty_months && b.amount_cents < a.amount_cents) ? b : a)) : null;
  const cheapest = bids.reduce((a, b) => (b.amount_cents < a.amount_cents ? b : a));
  const rows = bids.map((b) => ({
    bid: b,
    over: b.amount_cents - min,
    overPct: min > 0 ? Math.round(((b.amount_cents - min) / min) * 1000) / 10 : null,
    perWarrantyMonth: b.warranty_months > 0 ? Math.round(b.amount_cents / b.warranty_months) : null,
    tags: [b === cheapest ? 'mais barata' : null, fastest && b === fastest ? 'mais rápida' : null, longest && b === longest ? 'mais garantia' : null].filter(Boolean),
  })).sort((a, b) => a.bid.amount_cents - b.bid.amount_cents || a.bid.id - b.bid.id);
  return { rows, cheapest, fastest, longest };
}

// ---------- 9. Reajuste em lote do preço de venda ----------

const ROUNDINGS = { nenhum: 'Sem arredondar', '90': 'Terminar em ,90', '99': 'Terminar em ,99' };

/** Arredonda para terminar em ,90 ou ,99: para cima quando o preço sobe, para baixo quando desce. */
function roundPrice(cents, mode, up = true) {
  const end = mode === '99' ? 99 : mode === '90' ? 90 : null;
  if (end == null || cents < 100) return cents;
  let target = Math.floor(cents / 100) * 100 + end;
  if (up && target < cents) target += 100;
  if (!up && target > cents) target -= 100;
  return target > 0 ? target : cents;
}

/**
 * Prévia do reajuste: preço novo de cada produto com preço de venda, a margem antes e depois (pelo último custo) e o aviso
 * de quando o preço novo fica abaixo do custo. pct vai de −50 a 100.
 */
function adjustPreview(products, pct, mode, costOf) {
  return products.filter((p) => p.sale_cents > 0).map((p) => {
    const raw = Math.round(p.sale_cents * (1 + pct / 100));
    const next = Math.max(1, roundPrice(raw, mode, pct >= 0));
    const cost = costOf(p);
    return {
      product: p, old: p.sale_cents, next, changed: next !== p.sale_cents, cost,
      marginOld: marginPct(cost, p.sale_cents), marginNew: marginPct(cost, next), belowCost: cost != null && next < cost,
    };
  });
}

/** Desfazer só volta o preço de quem ainda está com o preço que o reajuste pôs: quem foi mudado depois fica como está. */
function undoPlan(changes, currentById) {
  const back = []; const kept = [];
  for (const c of changes) {
    const now = currentById.get(c.id);
    if (now === undefined) continue;
    if (now === c.next) back.push(c); else kept.push(c);
  }
  return { back, kept };
}

// ---------- 10. Fechamento do caixa ----------

/** Quanto devia ter na gaveta e a diferença do que foi contado. */
function closingResult({ opening = 0, cashSales = 0, withdrawals = 0, expenses = 0, counted = 0 }) {
  const expected = opening + cashSales - withdrawals - expenses;
  const diff = counted - expected;
  return { expected, diff, status: diff === 0 ? 'certo' : diff > 0 ? 'sobra' : 'falta' };
}

/** Os fechamentos de um mês: quantos dias bateram, quanto faltou e sobrou ao todo. */
function closingMonth(rows) {
  const results = rows.map((r) => ({ row: r, ...closingResult({
    opening: r.opening_cents, cashSales: r.cash_sales_cents, withdrawals: r.withdrawals_cents, expenses: r.expenses_cents, counted: r.counted_cents,
  }) }));
  return {
    days: results.length,
    right: results.filter((r) => r.status === 'certo').length,
    short: results.filter((r) => r.diff < 0).reduce((t, r) => t + r.diff, 0),
    over: results.filter((r) => r.diff > 0).reduce((t, r) => t + r.diff, 0),
    results,
  };
}

module.exports = {
  daysBetween,
  RETURN_REASONS, RETURN_STATUS, returnValue, returnsSummary,
  consignmentStatus, consignmentFits, consignmentTotals,
  COMPLAINT_KINDS, complaintReport,
  VOUCHER_KINDS, voucherCode, normalizeCode, voucherState, voucherTotals,
  expectedPrice, priceCheck,
  DOC_KINDS, docStatus, nextExpiry,
  UTILITIES, utilityRows,
  compareBids,
  ROUNDINGS, roundPrice, adjustPreview, undoPlan,
  closingResult, closingMonth,
};
