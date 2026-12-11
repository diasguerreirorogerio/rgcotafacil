'use strict';

// Datas no fuso de São Paulo. O banco guarda tudo em UTC ("AAAA-MM-DD HH:MM:SS").

const TZ = 'America/Sao_Paulo';
const two = (n) => String(n).padStart(2, '0');

/** Partes da data/hora em São Paulo. */
function spParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}

/**
 * "2026-12-12T18:00" (hora de São Paulo, como vem do campo datetime-local) -> Date.
 * Devolve null se o texto não for uma data e hora válidas.
 */
function spLocalToDate(input) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(input || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Acha o deslocamento do fuso naquele instante (duas passadas cobrem mudança de horário).
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const p = spParts(new Date(t));
    t += wall - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  }
  const back = spParts(new Date(t));
  if (back.y !== y || back.m !== mo || back.d !== d) return null; // 31/02 e afins
  return new Date(t);
}

/** Date -> "AAAA-MM-DD HH:MM:SS" em UTC, o formato do banco. */
function toSqlUtc(date) {
  return new Date(date).toISOString().slice(0, 19).replace('T', ' ');
}

/** "AAAA-MM-DD HH:MM:SS" (UTC) -> Date. */
function sqlToDate(sql) {
  return sql ? new Date(`${String(sql).replace(' ', 'T')}Z`) : null;
}

/** Valor para o campo datetime-local, na hora de São Paulo. */
function sqlToSpInput(sql) {
  const d = sqlToDate(sql);
  if (!d) return '';
  const p = spParts(d);
  return `${p.y}-${two(p.m)}-${two(p.d)}T${two(p.h)}:${two(p.mi)}`;
}

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/** "sexta, 12/12 às 18:00" (hora de São Paulo). */
function spDeadlineText(sql) {
  const d = sqlToDate(sql);
  if (!d) return '';
  const p = spParts(d);
  const wd = WEEKDAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
  return `${wd}, ${two(p.d)}/${two(p.m)} às ${two(p.h)}:${two(p.mi)}`;
}

/** "AAAA-MM" do instante em São Paulo. */
function spMonth(date) {
  const p = spParts(date);
  return `${p.y}-${two(p.m)}`;
}

/** Mês anterior ou seguinte de "AAAA-MM". */
function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}`;
}

/** Começo e fim (exclusivo) de um mês de São Paulo, em UTC no formato do banco. */
function spMonthRange(month) {
  return [toSqlUtc(spLocalToDate(`${month}-01T00:00`)), toSqlUtc(spLocalToDate(`${shiftMonth(month, 1)}-01T00:00`))];
}

/** "AAAA-MM-DD" do dia em São Paulo. */
function spDay(date) {
  const p = spParts(date);
  return `${p.y}-${two(p.m)}-${two(p.d)}`;
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** "dezembro de 2026". */
function monthName(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS[m - 1]} de ${y}`;
}

const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

module.exports = {
  spParts, spLocalToDate, toSqlUtc, sqlToDate, sqlToSpInput, spDeadlineText, spMonth, shiftMonth, spMonthRange, spDay, monthName, isMonth,
};
