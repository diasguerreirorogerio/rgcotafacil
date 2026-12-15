'use strict';

// Resumo semanal por e-mail: gasto, economia, cotações abertas, entregas e contas a pagar.

const { lineTotal, formatBRL: R } = require('./core/money');
const { savingsSummary } = require('./core/savings');
const { spParts, spDay, toSqlUtc } = require('./core/dates');
const { addDays } = require('./core/payterms');

const DAY = 24 * 60 * 60 * 1000;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const brDay = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

/** Segunda-feira (dia de São Paulo) da semana da data: é a chave para mandar uma vez por semana. */
function weekKey(now) {
  const day = spDay(now);
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((wd + 6) % 7));
}

/** Hora de mandar: segunda a partir das 8h (ou terça, se o servidor estava parado na segunda). */
function isDigestTime(now) {
  const p = spParts(now);
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  return (wd === 1 && p.h >= 8) || wd === 2;
}

/** Dados dos últimos 7 dias da conta (nas lojas dadas). */
function weeklyData(db, { accountId, storeIds, now }) {
  const from = toSqlUtc(new Date(now.getTime() - 7 * DAY));
  const to = toSqlUtc(now);
  const st = inList(storeIds);
  const rows = db.prepare(`SELECT * FROM price_history WHERE account_id = ? AND store_id IN (${st})
    AND recorded_at >= ? AND recorded_at < ? ORDER BY recorded_at, id`).all(accountId, ...storeIds, from, to);
  const bought = rows.filter((r) => r.bought);
  const spent = bought.reduce((a, r) => a + lineTotal(r.price_cents, r.qty), 0);
  const saved = savingsSummary(rows.filter((r) => r.source === 'cotacao')).saved;
  const open = db.prepare(`SELECT q.id, q.title,
      (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id) AS invited,
      (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL) AS responded
    FROM quotes q WHERE q.user_id = ? AND q.status = 'aberta' AND q.store_id IN (${st}) ORDER BY q.id DESC`).all(accountId, ...storeIds);
  const waiting = db.prepare(`SELECT COUNT(*) AS c FROM orders o JOIN quotes q ON q.id = o.quote_id
    WHERE q.user_id = ? AND q.store_id IN (${st}) AND o.status = 'enviado'`).get(accountId, ...storeIds).c;
  const today = spDay(now);
  const unpaid = db.prepare(`SELECT due_on, amount_cents FROM payables WHERE account_id = ? AND paid_at IS NULL
    AND (store_id IS NULL OR store_id IN (${st}))`).all(accountId, ...storeIds);
  const overdue = unpaid.filter((p) => p.due_on < today);
  const soon = unpaid.filter((p) => p.due_on >= today && p.due_on <= addDays(today, 7));
  const sum = (list) => list.reduce((a, p) => a + p.amount_cents, 0);
  return {
    period: `${brDay(spDay(new Date(now.getTime() - 7 * DAY)))} a ${brDay(today)}`,
    spent, boughtItems: bought.length, saved, open, waiting,
    overdue: { n: overdue.length, total: sum(overdue) }, soon: { n: soon.length, total: sum(soon) },
  };
}

/** Linhas de texto do resumo. Vazio quando a semana não teve nada para contar. */
function digestLines(d) {
  const lines = [];
  if (d.spent) lines.push(`- Compras registradas: ${R(d.spent)} (${plural(d.boughtItems, 'item', 'itens')}).`);
  if (d.saved > 0) lines.push(`- Economia nas cotações encerradas: ${R(d.saved)}, comparando com a média dos preços cotados.`);
  if (d.open.length) {
    lines.push(`- ${plural(d.open.length, 'cotação aberta', 'cotações abertas')}:`);
    for (const q of d.open.slice(0, 8)) {
      lines.push(`    ${q.title}: ${q.invited ? `${q.responded} de ${plural(q.invited, 'fornecedor respondeu', 'fornecedores responderam')}` : 'nenhum fornecedor chamado ainda'}`);
    }
    if (d.open.length > 8) lines.push(`    e mais ${d.open.length - 8}.`);
  }
  if (d.waiting) lines.push(`- ${plural(d.waiting, 'pedido esperando entrega', 'pedidos esperando entrega')}.`);
  if (d.overdue.n) lines.push(`- ${plural(d.overdue.n, 'conta vencida', 'contas vencidas')}, ${R(d.overdue.total)}.`);
  if (d.soon.n) lines.push(`- ${plural(d.soon.n, 'conta vence', 'contas vencem')} nos próximos 7 dias, ${R(d.soon.total)}.`);
  return lines;
}

module.exports = { weekKey, isDigestTime, weeklyData, digestLines };
