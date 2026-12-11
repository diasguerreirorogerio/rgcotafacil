'use strict';

// Lojas (filiais) de uma conta. Toda conta tem pelo menos a loja principal, criada com o nome da conta.

/** Lojas da conta, a principal primeiro. Cria a principal se ainda não existir. */
function storesOf(db, accountId) {
  let list = db.prepare('SELECT * FROM stores WHERE account_id = ? ORDER BY id').all(accountId);
  if (!list.length) {
    const owner = db.prepare('SELECT shop_name FROM users WHERE id = ?').get(accountId);
    if (!owner) return [];
    db.transaction(() => {
      const id = db.prepare('INSERT INTO stores (account_id, name) VALUES (?, ?)').run(accountId, owner.shop_name).lastInsertRowid;
      db.prepare('UPDATE quotes SET store_id = ? WHERE user_id = ? AND store_id IS NULL').run(id, accountId);
      db.prepare('UPDATE price_history SET store_id = ? WHERE account_id = ? AND store_id IS NULL').run(id, accountId);
    })();
    list = db.prepare('SELECT * FROM stores WHERE account_id = ? ORDER BY id').all(accountId);
  }
  return list;
}

/** Quantas lojas o plano permite. null = sem limite. Plano antigo, sem o campo, fica com 1. */
const storeLimit = (limits) => (limits.stores === undefined ? 1 : limits.stores);

/** A loja na posição `index` (0 = principal) pode criar cotações no plano atual? */
function storeAllowed(limits, index) {
  const n = storeLimit(limits);
  return n == null || index < n;
}

module.exports = { storesOf, storeLimit, storeAllowed };
