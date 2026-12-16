'use strict';

// Contas fixas do mês (aluguel, luz, internet): em que dia cada mês a conta vence e quais meses ainda faltam lançar.

const { shiftMonth, isMonth } = require('./dates');
const { addDays } = require('./payterms');

/** Dia do vencimento no mês: o dia escolhido, ou o último dia do mês quando ele é mais curto (31 em fevereiro vira 28 ou 29). */
function dueDayIn(month, day) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(Math.max(1, day), last)).padStart(2, '0')}`;
}

/**
 * Meses que ainda faltam lançar de uma conta fixa, em ordem. Vai do mês seguinte ao último lançado (ou do mês de início)
 * até o mês do vencimento que cai nos próximos `ahead` dias, sem passar do mês final.
 * bill: { day, start_month, end_month, last_month, active }. today: 'AAAA-MM-DD'.
 */
function monthsToPost(bill, today, ahead = 30) {
  if (!bill || !bill.active || !isMonth(bill.start_month)) return [];
  const limitDay = addDays(today, ahead);
  let m = bill.last_month && isMonth(bill.last_month) ? shiftMonth(bill.last_month, 1) : bill.start_month;
  if (m < bill.start_month) m = bill.start_month;
  const out = [];
  for (let i = 0; i < 36; i++) {
    if (bill.end_month && isMonth(bill.end_month) && m > bill.end_month) break;
    if (dueDayIn(m, bill.day) > limitDay) break;
    out.push(m);
    m = shiftMonth(m, 1);
  }
  return out;
}

module.exports = { dueDayIn, monthsToPost };
