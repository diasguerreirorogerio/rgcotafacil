'use strict';

// Dias úteis para vencimento de boleto: sábado, domingo e feriados nacionais (com os móveis que fecham os bancos:
// segunda e terça de Carnaval, Sexta-feira Santa e Corpus Christi) passam para o próximo dia útil.
// Feriados estaduais e municipais variam de cidade para cidade: cada conta cadastra os seus (extra), que valem junto.
// extra: Map de "AAAA-MM-DD" (só naquele ano) ou "MM-DD" (todo ano) para o nome do feriado.

const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;

/** Domingo de Páscoa do ano (calendário gregoriano), como Date em UTC ao meio-dia. */
function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day, 12));
}

const FIXED = {
  '01-01': 'Confraternização Universal',
  '04-21': 'Tiradentes',
  '05-01': 'Dia do Trabalho',
  '09-07': 'Independência',
  '10-12': 'Nossa Senhora Aparecida',
  '11-02': 'Finados',
  '11-15': 'Proclamação da República',
  '11-20': 'Dia da Consciência Negra',
  '12-25': 'Natal',
};

const cache = new Map();
/** Map("AAAA-MM-DD" -> nome) dos feriados nacionais do ano. */
function holidays(year) {
  if (cache.has(year)) return cache.get(year);
  const out = new Map();
  for (const [md, name] of Object.entries(FIXED)) out.set(`${year}-${md}`, name);
  const e = easter(year);
  const shift = (n) => { const d = new Date(e); d.setUTCDate(d.getUTCDate() + n); return dayOf(d); };
  out.set(shift(-48), 'Carnaval');
  out.set(shift(-47), 'Carnaval');
  out.set(shift(-2), 'Sexta-feira Santa');
  out.set(shift(60), 'Corpus Christi');
  cache.set(year, out);
  return out;
}

/** Nome do motivo para "AAAA-MM-DD" não ser dia útil (sábado, domingo ou o feriado), ou null se for dia útil. */
function notBusinessReason(day, extra = null) {
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const wd = d.getUTCDay();
  if (wd === 6) return 'sábado';
  if (wd === 0) return 'domingo';
  const national = holidays(d.getUTCFullYear()).get(day);
  if (national) return national;
  if (extra && extra.size) return extra.get(day) || extra.get(day.slice(5)) || null;
  return null;
}

/** O próprio dia, se for útil, ou o próximo dia útil. */
function nextBusinessDay(day, extra = null) {
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  for (let i = 0; i < 15; i++) {
    const s = dayOf(d);
    if (!notBusinessReason(s, extra)) return s;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dayOf(d);
}

module.exports = { easter, holidays, notBusinessReason, nextBusinessDay };
