'use strict';

// Contas da décima sexta rodada, sem banco: temperatura das geladeiras, etiquetas de fracionados, checklist de abertura e
// fechamento, escala da equipe, taxas das maquininhas, consumo interno, empréstimos, meta de vendas, retiradas do dono e
// rateio de despesas entre lojas.

const { addDays } = require('./payterms');

const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const two = (n) => String(n).padStart(2, '0');
const daysInMonth = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
/** Dia da semana de "AAAA-MM-DD": 0 é domingo. */
const weekDay = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
/** Segunda-feira da semana do dia. */
const mondayOf = (day) => addDays(day, -((weekDay(day) + 6) % 7));

/** Soma meses a um dia; se o mês não tem esse dia (31 em fevereiro), fica no último dia do mês. */
function addMonthsDay(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const ym = `${first.getUTCFullYear()}-${two(first.getUTCMonth() + 1)}`;
  return `${ym}-${two(Math.min(d, daysInMonth(ym)))}`;
}

/** Lê uma porcentagem como "2,99" ou "3%". null quando vazio, NaN quando não dá para ler ou passa de max. */
function parsePct(input, max = 30) {
  const s = String(input ?? '').trim().replace('%', '').replace(',', '.').trim();
  if (!s) return null;
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(s)) return NaN;
  const n = Number(s);
  return n > max ? NaN : n;
}

// ---------- 1. Temperatura das geladeiras e freezers ----------

const COLD_KINDS = {
  geladeira: { label: 'Geladeira', min: 0, max: 5 },
  freezer: { label: 'Freezer', min: -25, max: -18 },
  balcao: { label: 'Balcão refrigerado', min: 0, max: 5 },
  camara: { label: 'Câmara fria', min: 0, max: 5 },
  outro: { label: 'Outro', min: null, max: null },
};
const PERIODS = { manha: 'Manhã', tarde: 'Tarde', noite: 'Noite' };

/** Lê uma temperatura escrita como "4", "4,5" ou "-18". null quando vazio, NaN quando não dá para ler ou fica fora de -40 a 40. */
function parseTemp(input) {
  const t = String(input ?? '').trim().replace(',', '.').replace(/\s*°?\s*c?$/i, '').replace('−', '-');
  if (!t) return null;
  if (!/^-?\d{1,2}(\.\d)?$/.test(t)) return NaN;
  const n = Number(t);
  return n < -40 || n > 40 ? NaN : n;
}

/** 'ok', 'alta' ou 'baixa' para a faixa do equipamento. */
function tempStatus(unit, temp) {
  if (temp == null) return null;
  if (unit.max_temp != null && temp > unit.max_temp) return 'alta';
  if (unit.min_temp != null && temp < unit.min_temp) return 'baixa';
  return 'ok';
}

/**
 * Planilha do mês de um equipamento: uma linha por dia com as leituras de cada período, e o resumo
 * (quantas leituras, quantas fora da faixa, dias sem nenhuma leitura até hoje).
 */
function coldMonth(unit, readings, month, today) {
  const days = [];
  const n = daysInMonth(month);
  let total = 0; let out = 0; let missing = 0;
  for (let d = 1; d <= n; d++) {
    const day = `${month}-${two(d)}`;
    const mine = readings.filter((r) => r.unit_id === unit.id && r.day === day);
    const cells = {};
    for (const p of Object.keys(PERIODS)) {
      const r = mine.find((x) => x.period === p);
      cells[p] = r ? { ...r, status: tempStatus(unit, r.temp) } : null;
    }
    total += mine.length;
    out += mine.filter((r) => tempStatus(unit, r.temp) !== 'ok').length;
    const past = day <= today && day >= String(unit.created_at || '').slice(0, 10);
    if (past && !mine.length) missing++;
    days.push({ day, cells, future: day > today });
  }
  return { days, total, out, missing };
}

// ---------- 2. Etiquetas de fracionados ----------

const KEEP = {
  refrigerado: 'Refrigerado (0 a 5 °C)',
  congelado: 'Congelado (−18 °C ou menos)',
  ambiente: 'Temperatura ambiente, local seco e arejado',
};

/** Validade de um fracionado manipulado no dia: o dia mais os dias de validade depois de aberto. */
const fractionExpiry = (madeOn, shelfDays) => addDays(madeOn, shelfDays);

// ---------- 3. Checklist de abertura e fechamento ----------

const MOMENTS = { abertura: 'Abertura', fechamento: 'Fechamento' };
const CHECKLIST_SUGGESTIONS = {
  abertura: ['Conferir a temperatura das geladeiras e freezers', 'Ligar luzes, balanças e equipamentos', 'Conferir o troco do caixa',
    'Repor pão, frios e hortifrúti', 'Conferir a validade do que está exposto'],
  fechamento: ['Fechar o caixa', 'Fechar bem as portas das geladeiras e freezers', 'Desligar o que não fica ligado à noite',
    'Recolher o lixo', 'Trancar as portas e ligar o alarme'],
};

/** Situação de um dia: para cada momento, os itens, quais foram marcados, por quem e quantos faltam. */
function checklistDay(items, marks) {
  const out = {};
  for (const m of Object.keys(MOMENTS)) {
    const list = items.filter((i) => i.moment === m).map((i) => {
      const mark = marks.find((k) => k.item_id === i.id);
      return { ...i, done: !!mark, doneBy: mark ? mark.done_by : '', doneAt: mark ? mark.created_at : null };
    });
    out[m] = { items: list, done: list.filter((i) => i.done).length, total: list.length };
  }
  return out;
}

/** Últimos dias: quantos itens de cada momento foram marcados, mais antigo por último. Itens criados depois do dia não contam. */
function checklistHistory(items, marks, today, days = 14) {
  const rows = [];
  for (let k = 0; k < days; k++) {
    const day = addDays(today, -k);
    const alive = items.filter((i) => String(i.created_at || '').slice(0, 10) <= day && (!i.archived_at || String(i.archived_at).slice(0, 10) > day));
    const dayMarks = marks.filter((x) => x.day === day);
    const row = { day };
    for (const m of Object.keys(MOMENTS)) {
      const list = alive.filter((i) => i.moment === m);
      const done = list.filter((i) => dayMarks.some((x) => x.item_id === i.id));
      row[m] = { done: done.length, total: list.length, missing: list.filter((i) => !done.includes(i)).map((i) => i.text) };
    }
    rows.push(row);
  }
  return rows;
}

// ---------- 4. Escala da equipe ----------

/** "8", "8:00", "08h30", "8h" viram "08:00"/"08:30". null quando vazio, '' quando não dá para ler. */
function parseTime(input) {
  const s = String(input ?? '').trim().toLowerCase().replace('h', ':').replace(/:$/, '');
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return '';
  const h = Number(m[1]); const min = Number(m[2] || 0);
  return h > 23 || min > 59 ? '' : `${two(h)}:${two(min)}`;
}
const minutesOf = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** Horas de um turno; quando termina antes de começar, passou da meia-noite. */
function shiftHours(starts, ends) {
  let diff = minutesOf(ends) - minutesOf(starts);
  if (diff <= 0) diff += 24 * 60;
  return round2(diff / 60);
}

const WEEK_LIMIT = 44;
const DAY_LIMIT = 10;
const REST_HOURS = 11;
const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/**
 * A semana que começa na segunda: os turnos de cada dia, as horas de cada pessoa e os avisos (mais de 44 horas na semana,
 * turno de mais de 10 horas, menos de 11 horas de descanso entre um turno e o seguinte, mais de 6 dias sem folga).
 */
function weekPlan(shifts, monday) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const inWeek = shifts.filter((s) => s.day >= days[0] && s.day <= days[6]);
  const people = new Map();
  for (const s of inWeek) {
    const key = s.person.trim().toLowerCase();
    const p = people.get(key) || { person: s.person.trim(), hours: 0, workDays: 0, offDays: 0, warnings: [] };
    if (s.off) p.offDays++;
    else {
      const h = shiftHours(s.starts, s.ends);
      p.hours = round2(p.hours + h);
      p.workDays++;
      if (h > DAY_LIMIT) p.warnings.push(`turno de ${String(h).replace('.', ',')} horas em ${WEEKDAYS[weekDay(s.day)].toLowerCase()}`);
    }
    people.set(key, p);
  }
  for (const [key, p] of people) {
    if (p.hours > WEEK_LIMIT) p.warnings.unshift(`${String(p.hours).replace('.', ',')} horas na semana, mais que ${WEEK_LIMIT}`);
    if (p.workDays >= 7) p.warnings.push('trabalha os 7 dias, sem folga');
    // Descanso entre turnos, olhando um depois do outro na ordem do começo.
    const mine = inWeek.filter((s) => !s.off && s.person.trim().toLowerCase() === key)
      .map((s) => { const start = dayNum(s.day) * 1440 + minutesOf(s.starts); return { s, start, end: start + shiftHours(s.starts, s.ends) * 60 }; })
      .sort((a, b) => a.start - b.start);
    for (let i = 1; i < mine.length; i++) {
      const rest = (mine[i].start - mine[i - 1].end) / 60;
      if (rest < 0) p.warnings.push(`turnos que se sobrepõem em ${WEEKDAYS[weekDay(mine[i].s.day)].toLowerCase()}`);
      else if (rest < REST_HOURS) p.warnings.push(`só ${String(round1(rest)).replace('.', ',')} horas de descanso antes de ${WEEKDAYS[weekDay(mine[i].s.day)].toLowerCase()}`);
    }
  }
  return {
    days: days.map((day) => ({
      day, name: WEEKDAYS[weekDay(day)],
      shifts: inWeek.filter((s) => s.day === day).sort((a, b) => (a.off - b.off) || String(a.starts).localeCompare(String(b.starts)) || a.person.localeCompare(b.person, 'pt-BR')),
    })),
    people: [...people.values()].sort((a, b) => a.person.localeCompare(b.person, 'pt-BR')),
  };
}

// ---------- 5. Taxas das maquininhas ----------

const CARD_TYPES = { debit: 'Débito', credit: 'Crédito à vista', installment: 'Crédito parcelado', pix: 'Pix' };

/** Custo de um mês numa maquininha: as taxas sobre o que passou em cada tipo, mais o aluguel. volumes em centavos. */
function machineCost(m, volumes) {
  const lines = Object.keys(CARD_TYPES).map((k) => {
    const pct = m[`${k}_pct`];
    const vol = volumes[k] || 0;
    return { type: k, pct, volume: vol, fee: pct == null || !vol ? 0 : Math.round((vol * pct) / 100), missing: pct == null && vol > 0 };
  });
  const fees = lines.reduce((t, l) => t + l.fee, 0);
  const rent = m.monthly_cents || 0;
  const sales = lines.reduce((t, l) => t + l.volume, 0);
  const total = fees + rent;
  return { lines, fees, rent, total, sales, net: sales - total, pct: sales ? round2((total / sales) * 100) : null, missing: lines.some((l) => l.missing) };
}

/** Maquininhas da mais barata para a mais cara no volume dado; a que não tem taxa para um tipo usado vai para o fim. */
function rankMachines(machines, volumes) {
  const rows = machines.map((m) => ({ m, ...machineCost(m, volumes) }))
    .sort((a, b) => (a.missing - b.missing) || a.total - b.total || a.m.name.localeCompare(b.m.name, 'pt-BR'));
  const best = rows.find((r) => !r.missing);
  return rows.map((r) => ({ ...r, best: r === best, extra: best && !r.missing ? r.total - best.total : null }));
}

/** Quanto cai na conta de uma venda: valor menos a taxa do tipo. */
const saleNet = (cents, pct) => (pct == null ? null : cents - Math.round((cents * pct) / 100));

// ---------- 6. Consumo interno ----------

const USE_REASONS = { limpeza: 'Limpeza', embalagem: 'Sacolas e embalagens', copa: 'Café e lanche da equipe', escritorio: 'Escritório', manutencao: 'Manutenção', outro: 'Outro' };

const useValue = (u) => (u.unit_cents == null ? null : Math.round(u.qty * u.unit_cents));

/** Resumo de um mês: total, por motivo e os produtos que mais saíram (pelo valor), comparado com o mês anterior. */
function useReport(rows, month, prevRows = []) {
  const sum = (list) => list.reduce((t, u) => t + (useValue(u) || 0), 0);
  const byReason = Object.keys(USE_REASONS).map((k) => {
    const list = rows.filter((u) => u.reason === k);
    return { reason: k, label: USE_REASONS[k], count: list.length, cents: sum(list) };
  }).filter((r) => r.count).sort((a, b) => b.cents - a.cents);
  const byProduct = new Map();
  for (const u of rows) {
    const key = u.product_id ? `p:${u.product_id}` : `n:${u.name.toLowerCase()}|${u.unit}`;
    const p = byProduct.get(key) || { name: u.name, unit: u.unit, qty: 0, cents: 0, noPrice: 0 };
    p.qty = Math.round((p.qty + u.qty) * 1000) / 1000;
    const v = useValue(u);
    if (v == null) p.noPrice++; else p.cents += v;
    byProduct.set(key, p);
  }
  const total = sum(rows);
  const prev = sum(prevRows);
  return {
    month, total, prev, change: prev ? round1(((total - prev) / prev) * 100) : null, count: rows.length,
    noPrice: rows.filter((u) => useValue(u) == null).length, byReason,
    top: [...byProduct.values()].sort((a, b) => b.cents - a.cents || b.qty - a.qty).slice(0, 10),
  };
}

// ---------- 7. Empréstimos e financiamentos ----------

const LOAN_KINDS = { emprestimo: 'Empréstimo', financiamento: 'Financiamento', capital: 'Capital de giro', cartao: 'Parcelamento de cartão', outro: 'Outro' };

/** Valor presente de n parcelas iguais a uma taxa mensal. */
const presentValue = (pmt, n, rate) => (rate === 0 ? pmt * n : (pmt * (1 - (1 + rate) ** -n)) / rate);

/** Taxa de juros ao mês de um empréstimo de parcelas iguais (a primeira um mês depois). null quando não dá para achar. */
function loanRate(principal, pmt, n) {
  if (!(principal > 0) || !(pmt > 0) || !(n > 0)) return null;
  if (pmt * n < principal) return null;
  if (pmt * n === principal) return 0;
  let lo = 0; let hi = 1;
  if (presentValue(pmt, n, hi) > principal) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (presentValue(pmt, n, mid) > principal) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Situação de um empréstimo hoje: total a pagar, juros, taxa ao mês e ao ano, parcelas que faltam, quanto falta pagar,
 * quanto custaria quitar hoje (as parcelas que faltam trazidas pela taxa) e a próxima parcela.
 */
function loanStatus(l, today) {
  const n = l.installments;
  const paid = Math.min(l.paid_count, n);
  const rate = loanRate(l.principal_cents, l.installment_cents, n);
  const left = n - paid;
  const nextDue = left > 0 ? addMonthsDay(l.first_due, paid) : null;
  const total = l.installment_cents * n;
  let overdue = 0;
  for (let k = paid; k < n; k++) { if (addMonthsDay(l.first_due, k) < today) overdue++; else break; }
  return {
    total, interest: total - l.principal_cents, rate: rate == null ? null : round2(rate * 100),
    yearRate: rate == null ? null : round2(((1 + rate) ** 12 - 1) * 100),
    paid, left, remaining: left * l.installment_cents,
    payoff: rate == null || !left ? null : Math.round(presentValue(l.installment_cents, left, rate)),
    nextDue, dueIn: nextDue ? daysBetween(today, nextDue) : null, overdue, lastDue: addMonthsDay(l.first_due, n - 1), done: left === 0,
  };
}

// ---------- 8. Meta de vendas ----------

/**
 * Como vai a meta do mês: vendido até agora, quanto falta, quanto vender por dia nos dias que sobram (contando hoje
 * quando hoje ainda não tem venda anotada) e a previsão pela média dos dias anotados.
 */
function goalProgress({ goal, sales, month, today }) {
  const inMonth = sales.filter((s) => s.day.slice(0, 7) === month);
  const sold = inMonth.reduce((t, s) => t + s.amount_cents, 0);
  const total = daysInMonth(month);
  const current = today.slice(0, 7);
  const past = month < current;
  const future = month > current;
  const todayNoted = inMonth.some((s) => s.day === today);
  const lastDay = `${month}-${two(total)}`;
  const daysLeft = past ? 0 : future ? total : daysBetween(today, lastDay) + (todayNoted ? 0 : 1);
  const noted = inMonth.filter((s) => s.amount_cents > 0).length;
  const avg = noted ? Math.round(sold / noted) : null;
  const forecast = past ? sold : avg == null ? null : sold + avg * daysLeft;
  const missing = goal ? Math.max(0, goal - sold) : null;
  return {
    goal, sold, missing, pct: goal ? round1((sold / goal) * 100) : null, daysLeft, noted, avg,
    perDay: goal && daysLeft > 0 && missing > 0 ? Math.ceil(missing / daysLeft) : null,
    forecast, forecastPct: goal && forecast != null ? round1((forecast / goal) * 100) : null, reached: !!goal && sold >= goal, past, future,
  };
}

// ---------- 9. Retiradas do dono ----------

const DRAW_KINDS = { prolabore: 'Pró-labore', retirada: 'Retirada', lucro: 'Distribuição de lucro', pessoal: 'Conta pessoal paga pela loja' };

/** Total de cada um dos últimos meses (o atual primeiro) e quanto foi de cada tipo. */
function drawMonths(rows, month, count = 12) {
  const out = [];
  for (let k = 0; k < count; k++) {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 - k, 1));
    const key = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}`;
    const list = rows.filter((r) => r.drawn_on.slice(0, 7) === key);
    out.push({ month: key, cents: list.reduce((t, r) => t + r.amount_cents, 0), count: list.length });
  }
  return out;
}

// ---------- 10. Rateio de despesas entre lojas ----------

const SPLIT_METHODS = { percentual: 'Pelas porcentagens combinadas', vendas: 'Pelas vendas do mês anterior', igual: 'Partes iguais' };

/** Divide um valor pelos pesos, sem perder centavo: o que sobra do arredondamento vai para as maiores frações. */
function splitByWeights(amount, weights) {
  const total = weights.reduce((t, w) => t + w.weight, 0);
  if (!(total > 0)) return null;
  const raw = weights.map((w) => ({ ...w, exact: (amount * w.weight) / total }));
  const parts = raw.map((w) => ({ ...w, cents: Math.floor(w.exact) }));
  let left = amount - parts.reduce((t, p) => t + p.cents, 0);
  const order = parts.map((p, i) => ({ i, frac: p.exact - p.cents })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) { if (left <= 0) break; parts[o.i].cents++; left--; }
  return parts.map((p) => ({ store_id: p.store_id, name: p.name, weight: p.weight, pct: round2((p.weight / total) * 100), cents: p.cents }));
}

/** Os pesos de cada loja pelo jeito escolhido. null quando o jeito não tem dados (sem porcentagens ou sem vendas). */
function splitWeights(method, stores, pctByStore, salesByStore) {
  if (method === 'igual') return stores.map((s) => ({ store_id: s.id, name: s.name, weight: 1 }));
  const src = method === 'vendas' ? salesByStore : pctByStore;
  const list = stores.map((s) => ({ store_id: s.id, name: s.name, weight: Number(src.get(s.id)) || 0 }));
  return list.some((w) => w.weight > 0) ? list : null;
}

/** Quanto cada loja levou de despesas rateadas no período. */
function splitTotals(expenses, stores) {
  const by = new Map(stores.map((s) => [s.id, { store_id: s.id, name: s.name, cents: 0 }]));
  for (const e of expenses) {
    for (const p of JSON.parse(e.shares || '[]')) {
      const row = by.get(p.store_id) || { store_id: p.store_id, name: p.name, cents: 0 };
      row.cents += p.cents;
      by.set(p.store_id, row);
    }
  }
  return [...by.values()];
}

module.exports = {
  daysBetween, daysInMonth, mondayOf, weekDay, addMonthsDay, parsePct,
  COLD_KINDS, PERIODS, parseTemp, tempStatus, coldMonth,
  KEEP, fractionExpiry,
  MOMENTS, CHECKLIST_SUGGESTIONS, checklistDay, checklistHistory,
  parseTime, shiftHours, weekPlan, WEEKDAYS, WEEK_LIMIT,
  CARD_TYPES, machineCost, rankMachines, saleNet,
  USE_REASONS, useValue, useReport,
  LOAN_KINDS, loanRate, loanStatus, presentValue,
  goalProgress,
  DRAW_KINDS, drawMonths,
  SPLIT_METHODS, splitByWeights, splitWeights, splitTotals,
};
