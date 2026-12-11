'use strict';

// Lista de produtos da loja: tudo o que já entrou numa cotação, para escolher de novo sem digitar.

const { itemKey } = require('./core/history');
const { cleanCategory } = require('./core/categories');

/**
 * Guarda (ou atualiza) os produtos dados. items: [{ name, qty, unit, category? }].
 * Sem categoria (undefined ou vazia), mantém a que o produto já tinha.
 */
function rememberProducts(db, accountId, items) {
  const up = db.prepare(`INSERT INTO products (account_id, item_key, name, unit, qty, category, used_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(account_id, item_key) DO UPDATE SET name = excluded.name, qty = excluded.qty, used_at = excluded.used_at,
      category = CASE WHEN excluded.category != '' THEN excluded.category ELSE products.category END`);
  db.transaction(() => {
    for (const it of items) {
      const name = String(it.name || '').trim();
      if (!name || !(it.qty > 0)) continue;
      up.run(accountId, itemKey(name, it.unit), name, it.unit, it.qty, cleanCategory(it.category));
    }
  })();
}

/** Categoria guardada para cada produto da loja: Map(item_key -> categoria). */
function categoryMap(db, accountId) {
  return new Map(db.prepare("SELECT item_key, category FROM products WHERE account_id = ? AND category != ''").all(accountId)
    .map((r) => [r.item_key, r.category]));
}

/** Categorias que a loja já usa. */
function usedCategories(db, accountId) {
  return db.prepare("SELECT DISTINCT category FROM products WHERE account_id = ? AND category != '' ORDER BY category").all(accountId).map((r) => r.category);
}

/** Produtos da loja, os usados mais recentemente primeiro. */
function listProducts(db, accountId, limit = 500) {
  return db.prepare('SELECT * FROM products WHERE account_id = ? ORDER BY used_at DESC, id DESC LIMIT ?').all(accountId, limit);
}

module.exports = { rememberProducts, listProducts, categoryMap, usedCategories };
