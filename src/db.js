'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

// Cada item da lista é uma migração. Nunca altere uma que já rodou: acrescente outra no fim.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    shop_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE suppliers (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE quotes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'encerrada')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    unit TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE invites (
    id INTEGER PRIMARY KEY,
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    responded_at TEXT,
    delivery TEXT NOT NULL DEFAULT '',
    payment TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    UNIQUE (quote_id, supplier_id)
  );
  CREATE TABLE prices (
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    PRIMARY KEY (invite_id, item_id)
  );
  CREATE TABLE picks (
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    PRIMARY KEY (quote_id, item_id)
  );
  CREATE INDEX idx_quotes_user ON quotes(user_id);
  CREATE INDEX idx_items_quote ON items(quote_id);
  CREATE INDEX idx_invites_quote ON invites(quote_id);
  CREATE INDEX idx_suppliers_user ON suppliers(user_id);
  `,
  // 2: histórico de preços, alerta de aumento, planos, equipe e pagamentos.
  `
  ALTER TABLE users ADD COLUMN owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
  ALTER TABLE users ADD COLUMN price_alert_pct INTEGER NOT NULL DEFAULT 10;
  ALTER TABLE quotes ADD COLUMN closed_at TEXT;
  UPDATE quotes SET closed_at = datetime('now') WHERE status = 'encerrada';
  CREATE TABLE price_history (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    quote_title TEXT NOT NULL,
    item_key TEXT NOT NULL,
    item_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    qty REAL NOT NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    bought INTEGER NOT NULL DEFAULT 0,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_history_item ON price_history(account_id, item_key, recorded_at);
  CREATE INDEX idx_history_quote ON price_history(quote_id);
  CREATE TABLE usage (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    quotes_created INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, month)
  );
  CREATE TABLE subscriptions (
    account_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    current_period_end TEXT,
    source TEXT NOT NULL DEFAULT 'pix',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE payments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    txid TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL,
    days INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'paga', 'expirada')),
    copia_e_cola TEXT NOT NULL DEFAULT '',
    qr_image TEXT NOT NULL DEFAULT '',
    end_to_end_id TEXT,
    expires_at TEXT NOT NULL,
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_payments_account ON payments(account_id, id);
  CREATE TABLE team_invites (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    token TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_users_owner ON users(owner_id);
  `,
  // 3: cotações que já estavam encerradas entram no histórico.
  (db) => {
    const { recordQuoteHistory } = require('./history');
    const closed = db.prepare("SELECT id, user_id FROM quotes WHERE status = 'encerrada'").all();
    for (const q of closed) recordQuoteHistory(db, q.id, q.user_id);
  },
  // 4: configurações feitas na área de administração (planos e cobrança).
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 5: confirmação de e-mail, nova senha, prazo das cotações e lista de produtos.
  `
  ALTER TABLE users ADD COLUMN email_confirmed_at TEXT;
  UPDATE users SET email_confirmed_at = created_at;
  CREATE TABLE email_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('senha', 'confirmar')),
    token_hash TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_email_tokens_user ON email_tokens(user_id, kind);
  ALTER TABLE quotes ADD COLUMN deadline_at TEXT;
  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    used_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, item_key)
  );
  `,
  // 6: os produtos das cotações que já existem entram na lista de produtos.
  (db) => {
    const { rememberProducts } = require('./products');
    const rows = db.prepare(`SELECT q.user_id AS account_id, i.name, i.qty, i.unit FROM items i
      JOIN quotes q ON q.id = i.quote_id ORDER BY i.id`).all();
    const byAccount = new Map();
    for (const r of rows) {
      if (!byAccount.has(r.account_id)) byAccount.set(r.account_id, []);
      byAccount.get(r.account_id).push(r);
    }
    for (const [accountId, items] of byAccount) rememberProducts(db, accountId, items);
  },
];

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db) {
  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(db); else db.exec(m);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

module.exports = { openDb };
