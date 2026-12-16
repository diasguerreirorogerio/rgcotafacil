'use strict';

// Dia de pedido do fornecedor: em que dias da semana o vendedor passa ou aceita pedido.

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Dia da semana (0 = domingo) de um dia 'AAAA-MM-DD'. */
const weekdayOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** Texto guardado ("1,4") a partir do que veio do formulário (lista de números de 0 a 6). Repetidos e inválidos saem. */
function cleanDays(input) {
  const list = [].concat(input ?? []).flatMap((x) => String(x).split(','))
    .map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  return [...new Set(list)].sort((a, b) => a - b).join(',');
}

/** Números dos dias guardados ("1,4" -> [1, 4]). */
const daysOf = (text) => (text ? cleanDays(String(text).split(',')).split(',').filter(Boolean).map(Number) : []);

/** "segunda e quinta". */
function describeDays(text) {
  const names = daysOf(text).map((d) => WEEKDAYS[d]);
  if (!names.length) return '';
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

/** Os 7 dias a partir de hoje com os fornecedores de cada um: [{ day, weekday, suppliers }]. */
function weekPlan(suppliers, today, addDays) {
  const out = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(today, i);
    const wd = weekdayOf(day);
    out.push({ day, weekday: wd, suppliers: suppliers.filter((s) => daysOf(s.order_days).includes(wd)) });
  }
  return out;
}

module.exports = { WEEKDAYS, SHORT, weekdayOf, cleanDays, daysOf, describeDays, weekPlan };
