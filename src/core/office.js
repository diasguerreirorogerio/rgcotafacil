'use strict';

// Contas da décima oitava rodada, sem banco: doações, verbas de fornecedor, rendimento de carnes e hortifrúti,
// transferências entre lojas, faturamento e Simples Nacional, provisão de 13º e férias, banco de horas, leitura do
// relógio de luz, seguros da loja e chaves da loja.

const { addDays } = require('./payterms');

const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const round1 = (n) => Math.round(n * 10) / 10;
const lineCents = (qty, unitCents) => (unitCents == null ? 0 : Math.round(Number(qty) * unitCents));
const shiftMonth = (month, k) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const groupSum = (rows, keyOf, valueOf) => {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const g = map.get(k) || { name: k, total: 0, count: 0 };
    g.total += valueOf(r); g.count += 1;
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'pt-BR'));
};

// ---------- 1. Doações ----------

const DONATION_REASONS = { vencimento: 'Perto do vencimento', sobra: 'Sobra do dia', avaria: 'Embalagem avariada', outro: 'Outro motivo' };

/** Resumo das doações: total pelo custo, por instituição e por motivo. Item sem valor conta zero e é contado à parte. */
function donationReport(rows) {
  const value = (r) => lineCents(r.qty, r.unit_cents);
  return {
    total: rows.reduce((t, r) => t + value(r), 0),
    count: rows.length,
    noValue: rows.filter((r) => r.unit_cents == null).length,
    byInstitution: groupSum(rows, (r) => r.institution, value),
    byReason: groupSum(rows, (r) => DONATION_REASONS[r.reason] || DONATION_REASONS.outro, value),
  };
}

// ---------- 2. Verbas de fornecedor ----------

const FUND_KINDS = {
  aniversario: 'Aniversário da loja', inauguracao: 'Inauguração ou reforma', enxoval: 'Enxoval (produto novo)', marketing: 'Encarte e propaganda',
  ponta: 'Ponta de gôndola', meta: 'Prêmio por meta', outro: 'Outra verba',
};
const FUND_FORMS = { desconto: 'Desconto em boleto', bonificacao: 'Mercadoria bonificada', deposito: 'Depósito na conta', credito: 'Crédito para a próxima compra' };

/** Situação de uma verba: quanto falta receber e se já passou do dia combinado. */
function fundStatus(fund, receivedCents, today) {
  const left = Math.max(0, fund.promised_cents - receivedCents);
  if (fund.canceled_at) return { left: 0, received: receivedCents, state: 'cancelada' };
  if (left === 0) return { left, received: receivedCents, state: 'recebida' };
  const late = !!fund.due_on && fund.due_on < today;
  return { left, received: receivedCents, state: late ? 'atrasada' : receivedCents > 0 ? 'parcial' : 'aberta', lateDays: late ? daysBetween(fund.due_on, today) : 0 };
}

// ---------- 3. Rendimento de carnes e hortifrúti ----------

/**
 * Um teste de rendimento: comprou bought_qty por bought_cents, sobrou usable_qty para vender, e o que saiu (osso, sebo,
 * aparas) pode ter rendido byproduct_cents. O custo de verdade é o que pagou menos o que recuperou, dividido pelo que vende.
 */
function yieldCalc({ bought_qty, bought_cents, usable_qty, byproduct_cents = 0 }) {
  const pct = round1((usable_qty / bought_qty) * 100);
  const nominal = Math.round(bought_cents / bought_qty);
  const real = Math.round((bought_cents - (byproduct_cents || 0)) / usable_qty);
  return { pct, loss: round1(100 - pct), nominal, real, extraPct: nominal ? round1(((real - nominal) / nominal) * 100) : 0 };
}

/** Junta os testes do mesmo produto: rendimento médio pesado pela quantidade comprada e o custo do teste mais novo. */
function yieldSummary(tests) {
  const map = new Map();
  for (const t of tests) {
    const k = t.product_id ? `p${t.product_id}` : `n${t.name.toLocaleLowerCase('pt-BR')}`;
    const g = map.get(k) || { name: t.name, unit: t.unit, product_id: t.product_id, bought: 0, usable: 0, tests: [] };
    g.bought += t.bought_qty; g.usable += t.usable_qty; g.tests.push(t);
    map.set(k, g);
  }
  return [...map.values()].map((g) => {
    const latest = [...g.tests].sort((a, b) => (b.tested_on.localeCompare(a.tested_on)) || b.id - a.id)[0];
    const pcts = g.tests.map((t) => yieldCalc(t).pct);
    return {
      ...g, latest, calc: yieldCalc(latest), avgPct: round1((g.usable / g.bought) * 100),
      spread: g.tests.length > 1 ? round1(Math.max(...pcts) - Math.min(...pcts)) : 0,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** Preço de venda pela margem sobre o custo (markup), arredondado para cima nos 10 centavos. */
function priceFromCost(costCents, markupPct) {
  return Math.ceil((costCents * (1 + markupPct / 100)) / 10) * 10;
}

/** Margem sobre o preço de venda (quanto do preço sobra depois do custo). */
function marginOnSale(costCents, saleCents) {
  return saleCents > 0 ? round1(((saleCents - costCents) / saleCents) * 100) : null;
}

// ---------- 4. Transferências entre lojas ----------

const TRANSFER_STATUS = { enviada: 'A caminho', recebida: 'Recebida', cancelada: 'Cancelada' };

/** Valor de uma transferência pelo custo e as diferenças de quantidade no recebimento. */
function transferTotals(items) {
  const sent = items.reduce((t, i) => t + lineCents(i.qty, i.unit_cents), 0);
  const got = items.filter((i) => i.received_qty != null);
  return {
    sent,
    received: got.length ? got.reduce((t, i) => t + lineCents(i.received_qty, i.unit_cents), 0) : null,
    diffs: got.filter((i) => Math.abs(i.received_qty - i.qty) > 0.0005).map((i) => ({ name: i.name, unit: i.unit, sent: i.qty, got: i.received_qty })),
  };
}

/** Quanto cada loja mandou e recebeu (só as recebidas contam). */
function transferBalance(transfers, storeName) {
  const map = new Map();
  const of = (id) => map.get(id) || { id, name: storeName(id), sent: 0, received: 0 };
  for (const t of transfers) {
    if (t.status !== 'recebida') continue;
    const value = t.total_received ?? t.total_sent;
    const from = of(t.from_store_id); from.sent += value; map.set(from.id, from);
    const to = of(t.to_store_id); to.received += value; map.set(to.id, to);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- 5. Faturamento e Simples Nacional ----------

// Tabelas da Lei Complementar 123/2006 (com a LC 155/2016, valendo desde 2018). upTo e deduct em centavos.
const SIMPLES_TABLES = {
  I: {
    label: 'Anexo I (comércio)',
    bands: [
      { upTo: 18000000, nominal: 4, deduct: 0 }, { upTo: 36000000, nominal: 7.3, deduct: 594000 },
      { upTo: 72000000, nominal: 9.5, deduct: 1386000 }, { upTo: 180000000, nominal: 10.7, deduct: 2250000 },
      { upTo: 360000000, nominal: 14.3, deduct: 8730000 }, { upTo: 480000000, nominal: 19, deduct: 37800000 },
    ],
  },
  II: {
    label: 'Anexo II (indústria, como a produção própria)',
    bands: [
      { upTo: 18000000, nominal: 4.5, deduct: 0 }, { upTo: 36000000, nominal: 7.8, deduct: 594000 },
      { upTo: 72000000, nominal: 10, deduct: 1386000 }, { upTo: 180000000, nominal: 11.2, deduct: 2250000 },
      { upTo: 360000000, nominal: 14.7, deduct: 8550000 }, { upTo: 480000000, nominal: 30, deduct: 72000000 },
    ],
  },
};
const SIMPLES_LIMIT = 480000000;
const SIMPLES_SUBLIMIT = 360000000;
const MEI_LIMIT = 8100000;

/** Alíquota efetiva do Simples: (receita dos últimos 12 meses × alíquota nominal − parcela a deduzir) ÷ receita dos 12 meses. */
function simplesRate(rbt12, anexo = 'I') {
  const table = SIMPLES_TABLES[anexo] || SIMPLES_TABLES.I;
  if (rbt12 > SIMPLES_LIMIT) return { band: null, nominal: null, effective: null, over: true };
  const i = table.bands.findIndex((b) => rbt12 <= b.upTo);
  const b = table.bands[i];
  const effective = rbt12 > 0 ? ((rbt12 * b.nominal) / 100 - b.deduct) / rbt12 * 100 : b.nominal;
  return { band: i + 1, nominal: b.nominal, effective: Math.round(effective * 100) / 100, over: false };
}

/**
 * Receita bruta dos 12 meses antes de `month` (é a que define a alíquota do mês). Se a empresa tem menos de 12 meses,
 * a lei manda usar a média dos meses que tem vezes 12; no primeiro mês, a receita do próprio mês vezes 12.
 * `revenue` é um Map mês → centavos. `opened` é o mês de abertura, se souber.
 */
function rbt12For(revenue, month, opened = null) {
  const months = Array.from({ length: 12 }, (_, k) => shiftMonth(month, -(12 - k)));
  const own = opened ? months.filter((m) => m >= opened) : months;
  const filled = own.filter((m) => revenue.has(m));
  const sum = filled.reduce((t, m) => t + revenue.get(m), 0);
  if (opened && opened === month) return { total: (revenue.get(month) || 0) * 12, rule: 'primeiro', filled: 0, missing: 0 };
  if (opened && own.length < 12) {
    return { total: own.length ? Math.round((sum / own.length) * 12) : 0, rule: 'proporcional', filled: filled.length, missing: own.length - filled.length };
  }
  return { total: sum, rule: 'normal', filled: filled.length, missing: 12 - filled.length };
}

/** O mês no Simples: receita, receita dos 12 meses, alíquota efetiva e o DAS estimado. */
function simplesMonth(revenue, month, anexo = 'I', opened = null) {
  const r = rbt12For(revenue, month, opened);
  const rate = simplesRate(r.total, anexo);
  const amount = revenue.has(month) ? revenue.get(month) : null;
  return { month, amount, rbt12: r, rate, das: amount != null && rate.effective != null ? Math.round((amount * rate.effective) / 100) : null };
}

/** Receita do ano até o mês, para o MEI e para o limite anual do Simples. */
function yearToDate(revenue, month) {
  const year = month.slice(0, 4);
  let total = 0;
  for (const [m, v] of revenue) if (m.startsWith(year) && m <= month) total += v;
  return total;
}

// ---------- 6. Provisão de 13º e férias ----------

/**
 * O que separar todo mês para cada pessoa: 1/12 do salário para o 13º, 1/12 mais o terço para as férias e o FGTS (8%)
 * sobre os dois. Não entra INSS da empresa: no Simples (Anexos I e II) ele já vem dentro do DAS.
 */
function monthlyProvision(salaryCents, fgtsPct = 8) {
  const thirteenth = Math.round(salaryCents / 12);
  const vacation = Math.round(salaryCents / 12) + Math.round(salaryCents / 36);
  const fgts = Math.round(((thirteenth + vacation) * fgtsPct) / 100);
  return { thirteenth, vacation, fgts, total: thirteenth + vacation + fgts };
}

/**
 * Meses que contam no ano até `month`: conta o mês em que trabalhou 15 dias ou mais (contratado até o dia 16 conta o mês).
 * Sem data de contratação, conta desde janeiro.
 */
function monthsInYear(hiredOn, month) {
  const year = month.slice(0, 4);
  let first = `${year}-01`;
  if (hiredOn) {
    const hiredMonth = Number(hiredOn.slice(8, 10)) <= 16 ? hiredOn.slice(0, 7) : shiftMonth(hiredOn.slice(0, 7), 1);
    if (hiredMonth > month) return 0;
    if (hiredMonth > first) first = hiredMonth;
  }
  const [fy, fm] = first.split('-').map(Number);
  const [my, mm] = month.split('-').map(Number);
  return (my - fy) * 12 + (mm - fm) + 1;
}

/** Meses de férias juntados desde o último aniversário de contratação (de 1 a 12). Sem data, conta desde janeiro. */
function vacationMonths(hiredOn, month) {
  if (!hiredOn) return monthsInYear(null, month);
  const start = Number(hiredOn.slice(8, 10)) <= 16 ? hiredOn.slice(0, 7) : shiftMonth(hiredOn.slice(0, 7), 1);
  if (start > month) return 0;
  const [sy, sm] = start.split('-').map(Number);
  const [my, mm] = month.split('-').map(Number);
  const total = (my - sy) * 12 + (mm - sm) + 1;
  return ((total - 1) % 12) + 1;
}

// ---------- 7. Banco de horas ----------

const HOUR_KINDS = { extra: 'Hora a mais', folga: 'Folga de compensação', falta: 'Saída cedo ou falta', ajuste: 'Ajuste' };
const HOUR_SIGN = { extra: 1, folga: -1, falta: -1 };
const BANK_DAYS = 180;

/** Lê uma duração: "2:30", "2h30", "2h", "1,5" (horas) ou "45min". Devolve minutos (sempre positivo) ou null. */
function parseDuration(input) {
  const s = String(input ?? '').trim().toLowerCase().replace(/\s/g, '');
  if (!s) return null;
  let m = s.match(/^(\d{1,3})(?::|h)(\d{2})?(?:min)?$/);
  if (m) { const min = Number(m[2] || 0); return min > 59 ? null : Number(m[1]) * 60 + min; }
  m = s.match(/^(\d{1,3})min$/);
  if (m) return Number(m[1]);
  m = s.match(/^(\d{1,3})(?:[.,](\d{1,2}))?h?$/);
  if (m) return Math.round(Number(`${m[1]}.${m[2] || 0}`) * 60);
  return null;
}

const minutesText = (minutes) => {
  const sign = minutes < 0 ? '−' : '';
  const a = Math.abs(minutes);
  const h = Math.floor(a / 60); const m = a % 60;
  return `${sign}${h}h${m ? String(m).padStart(2, '0') : ''}`;
};

/**
 * Saldo de uma pessoa. As horas a mais são usadas na ordem em que foram feitas (as mais antigas primeiro). O que sobrar de
 * hora a mais com mais de 180 dias passou do prazo de compensação do acordo individual (CLT, art. 59, § 5º).
 */
function hourBank(entries, today, days = BANK_DAYS) {
  const sorted = [...entries].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  const credits = [];
  let debt = 0;
  for (const e of sorted) {
    if (e.minutes > 0) {
      let left = e.minutes;
      const use = Math.min(left, debt); left -= use; debt -= use;
      if (left > 0) credits.push({ day: e.day, left });
    } else {
      let need = -e.minutes;
      while (need > 0 && credits.length) {
        const c = credits[0]; const use = Math.min(c.left, need);
        c.left -= use; need -= use;
        if (c.left === 0) credits.shift();
      }
      debt += need;
    }
  }
  const balance = credits.reduce((t, c) => t + c.left, 0) - debt;
  const expired = credits.filter((c) => daysBetween(c.day, today) > days).reduce((t, c) => t + c.left, 0);
  const soonList = credits.filter((c) => { const age = daysBetween(c.day, today); return age <= days && age > days - 30; });
  return {
    balance, expired, soon: soonList.reduce((t, c) => t + c.left, 0),
    soonDay: soonList.length ? addDays(soonList[0].day, days) : null,
  };
}

// ---------- 8. Leitura do relógio de luz ----------

/** Intervalos entre as leituras, o gasto por dia de cada um, o aviso de gasto alto e a conta do mês estimada. */
function energyStats(readings, tariffReais = null, alertPct = 25) {
  const sorted = [...readings].sort((a, b) => a.day.localeCompare(b.day));
  const intervals = [];
  for (let i = 1; i < sorted.length; i++) {
    const days = daysBetween(sorted[i - 1].day, sorted[i].day);
    const kwh = Math.round((sorted[i].reading - sorted[i - 1].reading) * 10) / 10;
    if (days > 0) intervals.push({ from: sorted[i - 1].day, to: sorted[i].day, days, kwh, perDay: round1(kwh / days) });
  }
  const last = intervals[intervals.length - 1] || null;
  const before = intervals.slice(-5, -1);
  const usual = before.length >= 2 ? round1(before.reduce((t, x) => t + x.kwh, 0) / before.reduce((t, x) => t + x.days, 0)) : null;
  const high = !!(last && usual && last.perDay > usual * (1 + alertPct / 100));
  const recent = intervals.slice(-4);
  const perDay = recent.length ? round1(recent.reduce((t, x) => t + x.kwh, 0) / recent.reduce((t, x) => t + x.days, 0)) : null;
  const monthKwh = perDay != null ? Math.round(perDay * 30) : null;
  return {
    intervals: intervals.reverse(), last, usual, high, upPct: high ? Math.round(((last.perDay - usual) / usual) * 100) : 0,
    perDay, monthKwh, monthCents: monthKwh != null && tariffReais ? Math.round(monthKwh * tariffReais * 100) : null,
  };
}

/** Tarifa em reais por kWh, com até 5 casas ("0,95432"). */
function parseTariff(input) {
  const s = String(input ?? '').trim().replace(/R\$|\s/g, '').replace(',', '.');
  if (!s) return null;
  if (!/^\d{1,2}(\.\d{1,5})?$/.test(s)) return NaN;
  const n = Number(s);
  return n > 0 && n < 20 ? n : NaN;
}

/** Leitura do relógio: número com até uma casa ("12345" ou "12345,6"). */
function parseReading(input) {
  const s = String(input ?? '').trim().replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d)?$/.test(s)) return null;
  return Number(s);
}

// ---------- 9. Seguros da loja ----------

const POLICY_KINDS = {
  empresarial: 'Seguro empresarial (loja)', incendio: 'Incêndio', roubo: 'Roubo e furto', equipamentos: 'Equipamentos e mercadoria',
  responsabilidade: 'Responsabilidade civil', vida: 'Vida da equipe', veiculo: 'Veículo', outro: 'Outro',
};
const CLAIM_STATUS = { aberto: 'Em análise', pago: 'Pago', negado: 'Negado' };

function policyStatus(policy, today, warnDays = 45) {
  if (policy.starts_on > today) return { left: daysBetween(today, policy.ends_on), state: 'futuro' };
  const left = daysBetween(today, policy.ends_on);
  return { left, state: left < 0 ? 'vencido' : left <= warnDays ? 'vence' : 'ok' };
}

/** Mesmo dia um ano depois (29/02 vira 28/02). */
function sameDayNextYear(day) {
  const y = Number(day.slice(0, 4)) + 1;
  const md = day.slice(5) === '02-29' ? '02-28' : day.slice(5);
  return `${y}-${md}`;
}

// ---------- 10. Chaves da loja ----------

/** Quem está com cada chave agora e quantas cópias deveriam estar na loja. */
function keyStatus(key, holders) {
  const now = holders.filter((h) => !h.returned_on);
  return { holders: now, out: now.length, inShop: key.copies - now.length, missing: now.length > key.copies };
}

/** Chaves por pessoa: quando alguém sai da equipe, mostra o que devolver. */
function keysByPerson(keys, holders, personKey) {
  const byId = new Map(keys.map((k) => [k.id, k]));
  const map = new Map();
  for (const h of holders) {
    if (h.returned_on || !byId.has(h.key_id)) continue;
    const k = personKey(h.person);
    const g = map.get(k) || { person: h.person, keys: [] };
    g.keys.push({ label: byId.get(h.key_id).label, since: h.given_on });
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

module.exports = {
  daysBetween, lineCents, shiftMonth,
  DONATION_REASONS, donationReport,
  FUND_KINDS, FUND_FORMS, fundStatus,
  yieldCalc, yieldSummary, priceFromCost, marginOnSale,
  TRANSFER_STATUS, transferTotals, transferBalance,
  SIMPLES_TABLES, SIMPLES_LIMIT, SIMPLES_SUBLIMIT, MEI_LIMIT, simplesRate, rbt12For, simplesMonth, yearToDate,
  monthlyProvision, monthsInYear, vacationMonths,
  HOUR_KINDS, HOUR_SIGN, BANK_DAYS, parseDuration, minutesText, hourBank,
  energyStats, parseTariff, parseReading,
  POLICY_KINDS, CLAIM_STATUS, policyStatus, sameDayNextYear,
  keyStatus, keysByPerson,
};
