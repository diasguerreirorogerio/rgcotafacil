'use strict';

// Grava e lê o histórico de preços no banco.

const { quoteRepo } = require('./repo');
const { compare } = require('./core/comparison');
const { itemKey, lastPaidByKey } = require('./core/history');

/**
 * Guarda os preços de uma cotação encerrada: cada preço cotado vira uma linha, e o
 * preço escolhido de cada item fica marcado como comprado. Regravar a mesma cotação
 * substitui o que havia.
 */
function recordQuoteHistory(db, quoteId, accountId) {
  const data = quoteRepo(db).load(quoteId, accountId);
  if (!data) return 0;
  const cmp = compare(data.items, data.offers, data.picks);
  const ins = db.prepare(`INSERT INTO price_history
    (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`);
  let n = 0;
  db.transaction(() => {
    clearQuoteHistory(db, quoteId);
    for (const row of cmp.perItem) {
      for (const offer of data.offers) {
        const p = row.prices[offer.id];
        if (p == null) continue;
        const bought = row.choice && row.choice.offerId === offer.id ? 1 : 0;
        ins.run(accountId, data.quote.store_id ?? null, quoteId, data.quote.title, itemKey(row.item.name, row.item.unit), row.item.name, row.item.unit,
          row.item.qty, offer.supplier_id, offer.name, p, bought, data.quote.closed_at);
        n++;
      }
    }
  })();
  return n;
}

function clearQuoteHistory(db, quoteId) {
  db.prepare('DELETE FROM price_history WHERE quote_id = ?').run(quoteId);
}

/** Último preço pago de cada produto, sem contar a própria cotação e só até a data dada. */
function lastPaidFor(db, accountId, { excludeQuoteId = null, until = null } = {}) {
  const rows = db.prepare(`SELECT * FROM price_history
    WHERE account_id = ? AND bought = 1 AND (quote_id IS NULL OR quote_id != ?)
      AND recorded_at <= COALESCE(?, datetime('now'))
    ORDER BY recorded_at, id`).all(accountId, excludeQuoteId ?? -1, until);
  return lastPaidByKey(rows);
}

/** Linhas do histórico da conta (de um produto, se key for dado). storeIds limita às lojas dadas. */
function historyRows(db, accountId, key = null, storeIds = null) {
  const where = ['account_id = ?'];
  const args = [accountId];
  if (key != null) { where.push('item_key = ?'); args.push(key); }
  if (storeIds) { where.push(`store_id IN (${storeIds.map(() => '?').join(',') || 'NULL'})`); args.push(...storeIds); }
  return db.prepare(`SELECT * FROM price_history WHERE ${where.join(' AND ')} ORDER BY recorded_at, id`).all(...args);
}

module.exports = { recordQuoteHistory, clearQuoteHistory, lastPaidFor, historyRows };
