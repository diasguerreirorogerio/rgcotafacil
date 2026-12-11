'use strict';

// Lista de produtos da loja: tudo o que já entrou numa cotação, para escolher de novo sem digitar.

const { itemKey } = require('./core/history');

/** Guarda (ou atualiza) os produtos dados. items: [{ name, qty, unit }]. */
function rememberProducts(db, accountId, items) {
  const up = db.prepare(`INSERT INTO products (account_id, item_key, name, unit, qty, used_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(account_id, item_key) DO UPDATE SET name = excluded.name, qty = excluded.qty, used_at = excluded.used_at`);
  db.transaction(() => {
    for (const it of items) {
      const name = String(it.name || '').trim();
      if (!name || !(it.qty > 0)) continue;
      up.run(accountId, itemKey(name, it.unit), name, it.unit, it.qty);
    }
  })();
}

/** Produtos da loja, os usados mais recentemente primeiro. */
function listProducts(db, accountId, limit = 500) {
  return db.prepare('SELECT * FROM products WHERE account_id = ? ORDER BY used_at DESC, id DESC LIMIT ?').all(accountId, limit);
}

module.exports = { rememberProducts, listProducts };
