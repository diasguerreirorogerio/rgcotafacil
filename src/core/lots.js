'use strict';

// Validade dos produtos recebidos: separa os lotes em vencidos, vencendo em 7 dias, em 30 dias e depois.

const { addDays } = require('./payterms');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Dias de hoje até a validade (negativo: já venceu). */
function daysLeft(expiresOn, today) {
  return Math.round((Date.parse(`${expiresOn}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / DAY_MS);
}

/** lots: [{ expires_on }]. Devolve { expired, week, month, later } (só lotes em aberto, em ordem de validade). */
function groupLots(lots, today) {
  const week = addDays(today, 7);
  const month = addDays(today, 30);
  const g = { expired: [], week: [], month: [], later: [] };
  for (const l of [...lots].sort((a, b) => (a.expires_on < b.expires_on ? -1 : a.expires_on > b.expires_on ? 1 : a.id - b.id))) {
    if (l.expires_on < today) g.expired.push(l);
    else if (l.expires_on <= week) g.week.push(l);
    else if (l.expires_on <= month) g.month.push(l);
    else g.later.push(l);
  }
  return g;
}

module.exports = { daysLeft, groupLots };
