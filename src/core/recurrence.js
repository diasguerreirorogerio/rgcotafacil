'use strict';

// Cotação recorrente: a mesma lista repetida toda semana ou todo mês, sempre às 7h de São Paulo.

const { spParts, spLocalToDate } = require('./dates');

const HOUR = 7;
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const two = (n) => String(n).padStart(2, '0');

/** Confere a regra. semanal: day 0 (domingo) a 6; mensal: day 1 a 28 (existe em todo mês). */
function validRule(frequency, day) {
  if (frequency === 'semanal') return Number.isInteger(day) && day >= 0 && day <= 6;
  if (frequency === 'mensal') return Number.isInteger(day) && day >= 1 && day <= 28;
  return false;
}

/** Próxima vez, depois de `after`, que a regra cai (às 7h de São Paulo). */
function nextRun({ frequency, day }, after = new Date()) {
  if (!validRule(frequency, day)) return null;
  const p = spParts(after);
  for (let i = 0; i <= 62; i++) {
    const d = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    const hit = frequency === 'semanal' ? d.getUTCDay() === day : d.getUTCDate() === day;
    if (!hit) continue;
    const when = spLocalToDate(`${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(HOUR)}:00`);
    if (when > after) return when;
  }
  return null;
}

/** "toda segunda, às 7h" ou "todo dia 5, às 7h". */
function describeRule({ frequency, day }) {
  if (frequency === 'semanal') return `toda ${WEEKDAYS[day]}${day === 0 || day === 6 ? '' : '-feira'}, às ${HOUR}h`.replace('toda domingo', 'todo domingo').replace('toda sábado', 'todo sábado');
  return `todo dia ${day} do mês, às ${HOUR}h`;
}

module.exports = { validRule, nextRun, describeRule, WEEKDAYS };
