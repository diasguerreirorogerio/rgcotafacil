'use strict';

// Vendas do dia, fluxo de caixa das próximas semanas e compras sobre vendas.

const { addDays } = require('./payterms');

/**
 * Média de vendas por dia nos últimos `days` dias (sem contar hoje).
 * sales: [{ day, amount_cents }] (um dia pode aparecer mais de uma vez, uma por loja).
 * Só calcula com pelo menos `minDays` dias anotados: com poucos dias a média engana.
 * Devolve { avg (centavos por dia, ou null), recorded (dias anotados), total }.
 */
function dailyAverage(sales, today, { days = 28, minDays = 7 } = {}) {
  const from = addDays(today, -days);
  const byDay = new Map();
  for (const s of sales) {
    if (s.day < from || s.day >= today) continue;
    byDay.set(s.day, (byDay.get(s.day) || 0) + s.amount_cents);
  }
  const total = [...byDay.values()].reduce((a, b) => a + b, 0);
  const recorded = byDay.size;
  return { avg: recorded >= minDays ? Math.round(total / recorded) : null, recorded, total };
}

/**
 * Fluxo de caixa das próximas `weeks` semanas, começando hoje.
 * dailyAvg: entrada prevista por dia (null: sem previsão de entrada).
 * bills: [{ due_on, amount_cents }] contas em aberto e contas fixas que ainda vão entrar. O que já venceu cai na primeira semana.
 * balance: saldo de hoje (null: o saldo começa em zero e mostra só o acumulado).
 * Devolve { rows: [{ from, to, in, out, net, balance }], negative (primeira semana com saldo negativo ou null), start, overdue }.
 */
function cashFlowWeeks({ today, weeks = 8, dailyAvg = null, bills = [], balance = null }) {
  const rows = [];
  let running = balance == null ? 0 : balance;
  let overdue = 0;
  for (let w = 0; w < weeks; w++) {
    const from = addDays(today, w * 7);
    const to = addDays(from, 6);
    let out = 0;
    for (const b of bills) {
      if (b.amount_cents <= 0) continue;
      if ((w === 0 && b.due_on < from) || (b.due_on >= from && b.due_on <= to)) out += b.amount_cents;
      if (w === 0 && b.due_on < from) overdue += b.amount_cents;
    }
    const inflow = dailyAvg == null ? 0 : dailyAvg * 7;
    const net = inflow - out;
    running += net;
    rows.push({ from, to, in: inflow, out, net, balance: running });
  }
  const neg = rows.find((r) => r.balance < 0) || null;
  return { rows, negative: neg, start: balance, overdue };
}

/**
 * Compras sobre vendas, mês a mês.
 * months: ["AAAA-MM"]; purchases: Map(mês -> centavos); sales: [{ day, amount_cents }].
 * Devolve [{ month, purchases, sales, days, pct }], com pct = compras / vendas em % (null sem vendas).
 */
function purchasesVsSales(months, purchases, sales) {
  const sum = new Map(months.map((m) => [m, { total: 0, days: new Set() }]));
  for (const s of sales) {
    const m = sum.get(String(s.day).slice(0, 7));
    if (!m) continue;
    m.total += s.amount_cents;
    m.days.add(s.day);
  }
  return months.map((month) => {
    const p = purchases.get(month) || 0;
    const s = sum.get(month);
    return { month, purchases: p, sales: s.total, days: s.days.size, pct: s.total > 0 ? Math.round((p / s.total) * 1000) / 10 : null };
  });
}

module.exports = { dailyAverage, cashFlowWeeks, purchasesVsSales };
