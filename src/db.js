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
  // 7: lojas (filiais), papéis na equipe, registro de atividade, pedidos com status e conferência,
  // contraproposta, aviso de resposta, categorias, cotação recorrente e notas fiscais de compra.
  // Tudo o que já existe fica na loja principal de cada conta, e quem já era da equipe vira aprovador
  // (continua podendo fazer tudo o que fazia).
  `
  CREATE TABLE stores (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_stores_account ON stores(account_id, id);
  INSERT INTO stores (account_id, name, created_at) SELECT id, shop_name, created_at FROM users WHERE owner_id IS NULL ORDER BY id;

  ALTER TABLE quotes ADD COLUMN store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE;
  UPDATE quotes SET store_id = (SELECT MIN(s.id) FROM stores s WHERE s.account_id = quotes.user_id);
  CREATE INDEX idx_quotes_store ON quotes(store_id);
  ALTER TABLE quotes ADD COLUMN approval_requested_at TEXT;
  ALTER TABLE quotes ADD COLUMN approval_requested_by TEXT NOT NULL DEFAULT '';

  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'dono';
  UPDATE users SET role = 'aprovador' WHERE owner_id IS NOT NULL;
  ALTER TABLE users ADD COLUMN store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL;
  ALTER TABLE users ADD COLUMN current_store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL;
  ALTER TABLE users ADD COLUMN notify_email INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE team_invites ADD COLUMN role TEXT NOT NULL DEFAULT 'comprador';
  ALTER TABLE team_invites ADD COLUMN store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE;

  CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL DEFAULT '',
    quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_activity_account ON activity(account_id, id);
  CREATE INDEX idx_activity_quote ON activity(quote_id, id);

  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'enviado' CHECK (status IN ('enviado', 'entregue', 'conferido')),
    delivery TEXT NOT NULL DEFAULT '',
    due_on TEXT,
    total_cents INTEGER NOT NULL DEFAULT 0,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_by TEXT NOT NULL DEFAULT '',
    delivered_at TEXT,
    checked_at TEXT,
    checked_by TEXT NOT NULL DEFAULT '',
    score INTEGER CHECK (score BETWEEN 1 AND 5),
    note TEXT NOT NULL DEFAULT '',
    UNIQUE (quote_id, invite_id)
  );
  CREATE INDEX idx_orders_supplier ON orders(supplier_id);
  CREATE TABLE order_lines (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    qty REAL NOT NULL,
    unit TEXT NOT NULL,
    price_cents INTEGER NOT NULL,
    qty_received REAL,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_order_lines_order ON order_lines(order_id);

  CREATE TABLE counteroffers (
    id INTEGER PRIMARY KEY,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    message TEXT NOT NULL DEFAULT '',
    target_cents INTEGER,
    prev_total_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT NOT NULL DEFAULT '',
    answer TEXT CHECK (answer IN ('novo_preco', 'mantido')),
    answered_at TEXT,
    new_total_cents INTEGER,
    answer_note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_counteroffers_invite ON counteroffers(invite_id, id);

  ALTER TABLE invites ADD COLUMN seen_at TEXT;
  UPDATE invites SET seen_at = responded_at;
  ALTER TABLE invites ADD COLUMN notified_at TEXT;

  ALTER TABLE items ADD COLUMN category TEXT NOT NULL DEFAULT '';
  ALTER TABLE products ADD COLUMN category TEXT NOT NULL DEFAULT '';

  CREATE TABLE recurrences (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    source_quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    frequency TEXT NOT NULL CHECK (frequency IN ('semanal', 'mensal')),
    day INTEGER NOT NULL,
    with_suppliers INTEGER NOT NULL DEFAULT 1,
    items_json TEXT NOT NULL DEFAULT '[]',
    suppliers_json TEXT NOT NULL DEFAULT '[]',
    next_run_at TEXT NOT NULL,
    last_run_at TEXT,
    last_quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    last_error TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_recurrences_due ON recurrences(active, next_run_at);
  ALTER TABLE quotes ADD COLUMN recurrence_id INTEGER REFERENCES recurrences(id) ON DELETE SET NULL;

  CREATE TABLE nfe_imports (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    access_key TEXT NOT NULL DEFAULT '',
    number TEXT NOT NULL DEFAULT '',
    supplier_name TEXT NOT NULL DEFAULT '',
    supplier_doc TEXT NOT NULL DEFAULT '',
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    issued_at TEXT NOT NULL,
    total_cents INTEGER NOT NULL DEFAULT 0,
    items_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'importada')),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    imported_at TEXT
  );
  CREATE INDEX idx_nfe_account ON nfe_imports(account_id, id);

  ALTER TABLE price_history ADD COLUMN store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL;
  UPDATE price_history SET store_id = (SELECT q.store_id FROM quotes q WHERE q.id = price_history.quote_id);
  UPDATE price_history SET store_id = (SELECT MIN(s.id) FROM stores s WHERE s.account_id = price_history.account_id) WHERE store_id IS NULL;
  ALTER TABLE price_history ADD COLUMN source TEXT NOT NULL DEFAULT 'cotacao';
  ALTER TABLE price_history ADD COLUMN nfe_id INTEGER REFERENCES nfe_imports(id) ON DELETE CASCADE;
  `,
  // 8: frete e pedido mínimo, estoque e código de barras, aprovação por valor, contas a pagar,
  // portal do fornecedor, resumo semanal e verificação em duas etapas. Só acrescenta colunas e tabelas:
  // nada do que já existe muda de valor.
  `
  ALTER TABLE invites ADD COLUMN freight_cents INTEGER CHECK (freight_cents >= 0);
  ALTER TABLE invites ADD COLUMN min_order_cents INTEGER CHECK (min_order_cents >= 0);
  ALTER TABLE invites ADD COLUMN free_freight_cents INTEGER CHECK (free_freight_cents >= 0);

  ALTER TABLE orders ADD COLUMN freight_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orders ADD COLUMN payment TEXT NOT NULL DEFAULT '';
  ALTER TABLE orders ADD COLUMN approved_by TEXT NOT NULL DEFAULT '';
  ALTER TABLE orders ADD COLUMN supplier_seen_at TEXT;
  ALTER TABLE orders ADD COLUMN supplier_confirmed_at TEXT;

  ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT '';
  ALTER TABLE products ADD COLUMN stock_qty REAL;
  ALTER TABLE products ADD COLUMN min_qty REAL;
  ALTER TABLE products ADD COLUMN stock_updated_at TEXT;
  CREATE INDEX idx_products_barcode ON products(account_id, barcode);

  ALTER TABLE suppliers ADD COLUMN portal_token TEXT;
  CREATE UNIQUE INDEX idx_suppliers_portal ON suppliers(portal_token) WHERE portal_token IS NOT NULL;

  ALTER TABLE users ADD COLUMN approval_limit_cents INTEGER;
  ALTER TABLE users ADD COLUMN weekly_email INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT '';
  ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE recovery_codes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX idx_recovery_user ON recovery_codes(user_id);

  CREATE TABLE login_challenges (
    id INTEGER PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE payables (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
    supplier_name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    due_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    installment INTEGER NOT NULL DEFAULT 1,
    installments INTEGER NOT NULL DEFAULT 1,
    paid_at TEXT,
    paid_by TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_payables_due ON payables(account_id, due_on);
  CREATE INDEX idx_payables_order ON payables(order_id);

  CREATE TABLE weekly_digests (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, week)
  );
  `,
  // 9: marca por item e validade da proposta, ficha do fornecedor, abatimento de falta na entrega,
  // orçamento por categoria e conversa da equipe na cotação. Só acrescenta colunas e tabelas:
  // nada do que já existe muda de valor.
  `
  ALTER TABLE prices ADD COLUMN note TEXT NOT NULL DEFAULT '';
  ALTER TABLE order_lines ADD COLUMN supplier_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE invites ADD COLUMN valid_until TEXT;

  ALTER TABLE suppliers ADD COLUMN doc TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN email TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN contact TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN schedule TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN notes TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN archived_at TEXT;

  ALTER TABLE orders ADD COLUMN shortage_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orders ADD COLUMN abated_cents INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE budgets (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (account_id, category)
  );

  CREATE TABLE quote_comments (
    id INTEGER PRIMARY KEY,
    quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_comments_quote ON quote_comments(quote_id, id);
  `,
  // 10: preço-alvo e preço de venda dos produtos, margem por categoria, lista de faltas, ofertas extras do fornecedor,
  // nota fiscal ligada ao pedido, dados de entrega da loja, aparelhos conectados, problemas na entrega e aviso de
  // contas a vencer. Só acrescenta colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE products ADD COLUMN target_cents INTEGER;
  ALTER TABLE products ADD COLUMN sale_cents INTEGER;
  ALTER TABLE products ADD COLUMN sale_updated_at TEXT;
  ALTER TABLE users ADD COLUMN markup_pct INTEGER NOT NULL DEFAULT 30;
  CREATE TABLE category_markups (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    pct INTEGER NOT NULL CHECK (pct >= 0),
    PRIMARY KEY (account_id, category)
  );

  CREATE TABLE shopping_notes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    qty REAL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    note TEXT NOT NULL DEFAULT '',
    added_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    used_at TEXT
  );
  CREATE INDEX idx_shopping_notes_store ON shopping_notes(account_id, store_id, used_at);

  CREATE TABLE supplier_offers (
    id INTEGER PRIMARY KEY,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    note TEXT NOT NULL DEFAULT '',
    item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
    dismissed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_offers_invite ON supplier_offers(invite_id);

  ALTER TABLE nfe_imports ADD COLUMN order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL;
  ALTER TABLE nfe_imports ADD COLUMN order_checked INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE stores ADD COLUMN doc TEXT NOT NULL DEFAULT '';
  ALTER TABLE stores ADD COLUMN phone TEXT NOT NULL DEFAULT '';
  ALTER TABLE stores ADD COLUMN address TEXT NOT NULL DEFAULT '';
  ALTER TABLE stores ADD COLUMN hours TEXT NOT NULL DEFAULT '';
  ALTER TABLE stores ADD COLUMN delivery_note TEXT NOT NULL DEFAULT '';

  ALTER TABLE sessions ADD COLUMN created_at INTEGER;
  ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
  ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN ip TEXT NOT NULL DEFAULT '';

  CREATE TABLE delivery_issues (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    line_id INTEGER REFERENCES order_lines(id) ON DELETE SET NULL,
    item_name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    qty REAL NOT NULL CHECK (qty > 0),
    kind TEXT NOT NULL CHECK (kind IN ('avariado', 'vencido', 'errado', 'qualidade', 'outro')),
    note TEXT NOT NULL DEFAULT '',
    value_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'trocado', 'creditado', 'sem_solucao')),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT,
    resolved_by TEXT NOT NULL DEFAULT '',
    resolution_note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_delivery_issues_order ON delivery_issues(order_id);
  CREATE INDEX idx_delivery_issues_account ON delivery_issues(account_id, status);

  ALTER TABLE users ADD COLUMN bills_email INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE bill_alerts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, day)
  );
  `,
  // 11: modelos de lista, observação do item para o fornecedor, perdas e quebras, contagem de estoque, mudanças de preço
  // do fornecedor, pedido dispensado de nota fiscal e vencimento em dia útil. Só acrescenta colunas e tabelas: nada do que
  // já existe muda de valor (o vencimento em dia útil começa desligado).
  `
  ALTER TABLE items ADD COLUMN note TEXT NOT NULL DEFAULT '';
  ALTER TABLE order_lines ADD COLUMN item_note TEXT NOT NULL DEFAULT '';

  CREATE TABLE list_templates (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    used_at TEXT
  );
  CREATE INDEX idx_templates_account ON list_templates(account_id);
  CREATE TABLE list_template_items (
    id INTEGER PRIMARY KEY,
    template_id INTEGER NOT NULL REFERENCES list_templates(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    unit TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_template_items ON list_template_items(template_id);

  CREATE TABLE losses (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    reason TEXT NOT NULL,
    unit_cost_cents INTEGER,
    value_cents INTEGER NOT NULL DEFAULT 0,
    stock_applied REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_by_id INTEGER,
    lost_on TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_losses_account ON losses(account_id, lost_on);

  CREATE TABLE stock_counts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    counted_by TEXT NOT NULL DEFAULT '',
    lines INTEGER NOT NULL DEFAULT 0,
    diffs INTEGER NOT NULL DEFAULT 0,
    diff_value_cents INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_stock_counts_account ON stock_counts(account_id, id);
  CREATE TABLE stock_count_lines (
    id INTEGER PRIMARY KEY,
    count_id INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    before_qty REAL,
    counted_qty REAL NOT NULL,
    unit_cost_cents INTEGER
  );
  CREATE INDEX idx_stock_count_lines ON stock_count_lines(count_id);

  CREATE TABLE price_changes (
    id INTEGER PRIMARY KEY,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    old_cents INTEGER NOT NULL,
    new_cents INTEGER,
    changed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_price_changes_invite ON price_changes(invite_id);

  ALTER TABLE orders ADD COLUMN invoice_waived_at TEXT;
  ALTER TABLE orders ADD COLUMN invoice_waived_by TEXT NOT NULL DEFAULT '';

  ALTER TABLE users ADD COLUMN business_days INTEGER NOT NULL DEFAULT 0;
  `,
  // 12: cotação arquivada, contas fixas do mês, dia e forma do pagamento, validade dos produtos recebidos, limite de crédito e
  // dia de pedido do fornecedor, grupos de fornecedores e cotação do que faltou na entrega. Só acrescenta colunas e tabelas:
  // nada do que já existe muda de valor.
  `
  ALTER TABLE quotes ADD COLUMN archived_at TEXT;

  CREATE TABLE fixed_bills (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
    start_month TEXT NOT NULL,
    end_month TEXT,
    last_month TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_fixed_bills_account ON fixed_bills(account_id);
  ALTER TABLE payables ADD COLUMN fixed_id INTEGER REFERENCES fixed_bills(id) ON DELETE SET NULL;
  ALTER TABLE payables ADD COLUMN paid_on TEXT;
  ALTER TABLE payables ADD COLUMN paid_method TEXT NOT NULL DEFAULT '';

  CREATE TABLE product_lots (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    expires_on TEXT NOT NULL,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    line_id INTEGER,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at TEXT,
    closed_reason TEXT CHECK (closed_reason IN ('acabou', 'perda')),
    closed_by TEXT NOT NULL DEFAULT '',
    loss_id INTEGER REFERENCES losses(id) ON DELETE SET NULL
  );
  CREATE INDEX idx_lots_account ON product_lots(account_id, closed_at, expires_on);
  CREATE INDEX idx_lots_order ON product_lots(order_id);

  ALTER TABLE suppliers ADD COLUMN credit_limit_cents INTEGER CHECK (credit_limit_cents > 0);
  ALTER TABLE suppliers ADD COLUMN order_days TEXT NOT NULL DEFAULT '';

  CREATE TABLE supplier_groups (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_groups_account ON supplier_groups(account_id);
  CREATE TABLE supplier_group_members (
    group_id INTEGER NOT NULL REFERENCES supplier_groups(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, supplier_id)
  );

  ALTER TABLE orders ADD COLUMN requote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL;
  `,
  // 13: código do boleto nas contas, chave Pix do fornecedor, taxa do dinheiro para comparar prazos, feriados da loja,
  // resposta anotada pela equipe, produto fora de linha e data em que a loja precisa receber a cotação. Só acrescenta
  // colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE payables ADD COLUMN boleto TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN pix_key TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN pix_city TEXT NOT NULL DEFAULT '';
  ALTER TABLE users ADD COLUMN money_rate_bp INTEGER;
  ALTER TABLE invites ADD COLUMN entered_by TEXT NOT NULL DEFAULT '';
  ALTER TABLE products ADD COLUMN inactive_at TEXT;
  ALTER TABLE quotes ADD COLUMN need_by TEXT;

  CREATE TABLE holidays (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    name TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, day)
  );
  `,
  // 14: bonificação na resposta do fornecedor, fornecedor preferido do produto, pedido direto, duplicatas da NF-e em A pagar,
  // créditos com fornecedores e vasilhames emprestados. Só acrescenta colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE prices ADD COLUMN bonus_qty REAL;
  ALTER TABLE products ADD COLUMN preferred_supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;
  ALTER TABLE quotes ADD COLUMN direct INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE nfe_imports ADD COLUMN dups_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE payables ADD COLUMN nfe_id INTEGER REFERENCES nfe_imports(id) ON DELETE SET NULL;

  CREATE TABLE supplier_credits (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    reason TEXT NOT NULL DEFAULT '',
    issue_id INTEGER REFERENCES delivery_issues(id) ON DELETE SET NULL,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    used_at TEXT,
    used_by TEXT NOT NULL DEFAULT '',
    payable_id INTEGER REFERENCES payables(id) ON DELETE SET NULL
  );
  CREATE INDEX idx_supplier_credits_account ON supplier_credits(account_id, used_at);

  CREATE TABLE container_moves (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty != 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    day TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_container_moves_account ON container_moves(account_id, supplier_id);
  `,
  // 15: regras de compra (mínimo de propostas e motivo fora do menor preço), preço combinado com fornecedor, validade mínima,
  // pesquisa de preço da concorrência, vendas do dia, saldo para o fluxo de caixa e documentos do fornecedor.
  // Só acrescenta colunas e tabelas: nada do que já existe muda de valor, e as regras começam desligadas.
  `
  ALTER TABLE users ADD COLUMN min_offers INTEGER;
  ALTER TABLE users ADD COLUMN reason_above_lowest INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN cash_balance_cents INTEGER;
  ALTER TABLE users ADD COLUMN cash_balance_on TEXT;
  ALTER TABLE orders ADD COLUMN rule_note TEXT NOT NULL DEFAULT '';
  ALTER TABLE products ADD COLUMN min_shelf_days INTEGER;

  CREATE TABLE price_agreements (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    valid_until TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, supplier_id, item_key)
  );

  CREATE TABLE competitor_prices (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    competitor TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    day TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_competitor_prices_account ON competitor_prices(account_id, day);

  CREATE TABLE daily_sales (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (store_id, day)
  );
  CREATE INDEX idx_daily_sales_account ON daily_sales(account_id, day);

  CREATE TABLE supplier_docs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    valid_until TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_docs_account ON supplier_docs(account_id, valid_until);
  `,
  // 16: encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com fornecedor e desconto por pagar antes.
  // Só acrescenta colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE users ADD COLUMN cold_max REAL NOT NULL DEFAULT 7;
  ALTER TABLE users ADD COLUMN frozen_max REAL NOT NULL DEFAULT -12;
  ALTER TABLE payables ADD COLUMN early_discount_cents INTEGER CHECK (early_discount_cents > 0);
  ALTER TABLE payables ADD COLUMN early_until TEXT;
  ALTER TABLE payables ADD COLUMN early_used_cents INTEGER;

  CREATE TABLE customer_orders (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    unit TEXT NOT NULL DEFAULT 'unidade',
    price_cents INTEGER CHECK (price_cents >= 0),
    deposit_cents INTEGER NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
    needed_by TEXT,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'pedida', 'chegou', 'entregue', 'cancelada')),
    note_id INTEGER REFERENCES shopping_notes(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    arrived_at TEXT,
    closed_at TEXT
  );
  CREATE INDEX idx_customer_orders_account ON customer_orders(account_id, status);

  CREATE TABLE order_receipts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    cold_temp REAL,
    frozen_temp REAL,
    vehicle_ok INTEGER CHECK (vehicle_ok IN (0, 1)),
    packaging_ok INTEGER CHECK (packaging_ok IN (0, 1)),
    driver TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    problems TEXT NOT NULL DEFAULT '',
    received_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_order_receipts_account ON order_receipts(account_id, created_at);

  CREATE TABLE supplier_visits (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    next_on TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_visits_account ON supplier_visits(account_id, supplier_id, day);

  CREATE TABLE supplier_targets (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    target_cents INTEGER NOT NULL CHECK (target_cents > 0),
    reward TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_targets_account ON supplier_targets(account_id, ends_on);
  `,
  // 17: ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, contatos do fornecedor, marcas não aceitas,
  // juros e multas pagos e tarefas da equipe. Só acrescenta colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE products ADD COLUMN rejected_brands TEXT NOT NULL DEFAULT '';
  ALTER TABLE payables ADD COLUMN late_fee_cents INTEGER CHECK (late_fee_cents > 0);

  CREATE TABLE store_promos (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    promo_cents INTEGER NOT NULL CHECK (promo_cents > 0),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_promos_account ON store_promos(account_id, ends_on);

  CREATE TABLE credit_customers (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    limit_cents INTEGER CHECK (limit_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_credit_customers_account ON credit_customers(account_id, store_id);

  CREATE TABLE credit_entries (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    customer_id INTEGER NOT NULL REFERENCES credit_customers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('compra', 'pagamento')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    day TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_credit_entries_customer ON credit_entries(customer_id, day);

  CREATE TABLE price_lists (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    received_on TEXT NOT NULL,
    valid_until TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_price_lists_account ON price_lists(account_id, supplier_id, received_on);

  CREATE TABLE price_list_items (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    item_key TEXT
  );
  CREATE INDEX idx_price_list_items_list ON price_list_items(list_id);
  CREATE INDEX idx_price_list_items_key ON price_list_items(item_key);

  CREATE TABLE supplier_contacts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_contacts_supplier ON supplier_contacts(account_id, supplier_id);

  CREATE TABLE team_tasks (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_on TEXT,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    done_at TEXT,
    done_by TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_team_tasks_account ON team_tasks(account_id, done_at, due_on);
  `,
  // 18: cheques emitidos, comodato de equipamentos, ficha técnica, unidades por embalagem e conteúdo do produto (preço por
  // quilo ou litro). Só acrescenta colunas e tabelas: nada do que já existe muda de valor.
  `
  ALTER TABLE products ADD COLUMN pack_qty REAL CHECK (pack_qty > 0);
  ALTER TABLE products ADD COLUMN content_qty REAL CHECK (content_qty > 0);
  ALTER TABLE products ADD COLUMN content_unit TEXT NOT NULL DEFAULT '';

  CREATE TABLE cheques (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    payee TEXT NOT NULL,
    number TEXT NOT NULL DEFAULT '',
    bank TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    issued_on TEXT NOT NULL,
    good_for TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'compensado', 'devolvido', 'cancelado')),
    status_on TEXT,
    payable_id INTEGER REFERENCES payables(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_cheques_account ON cheques(account_id, status, good_for);

  CREATE TABLE equipment_loans (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '',
    started_on TEXT NOT NULL,
    ends_on TEXT,
    terms TEXT NOT NULL DEFAULT '',
    returned_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_equipment_loans_account ON equipment_loans(account_id, supplier_id);

  CREATE TABLE recipes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    yield_qty REAL NOT NULL DEFAULT 1 CHECK (yield_qty > 0),
    yield_unit TEXT NOT NULL DEFAULT 'unidade',
    other_cents INTEGER NOT NULL DEFAULT 0 CHECK (other_cents >= 0),
    markup_pct REAL CHECK (markup_pct >= 0),
    sale_cents INTEGER CHECK (sale_cents > 0),
    saved_cost_cents INTEGER,
    saved_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_recipes_account ON recipes(account_id, name);

  CREATE TABLE recipe_items (
    id INTEGER PRIMARY KEY,
    recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    qty REAL NOT NULL CHECK (qty > 0),
    qty_unit TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_recipe_items_recipe ON recipe_items(recipe_id);
  `,
  // 19: equipamentos da loja e manutenções, custos fixos extras do ponto de equilíbrio, porcentagens da calculadora de preço,
  // amostras de produtos, procura sem estoque e produtos substitutos. Só acrescenta colunas e tabelas.
  `
  ALTER TABLE users ADD COLUMN sale_tax_pct REAL CHECK (sale_tax_pct >= 0 AND sale_tax_pct < 100);
  ALTER TABLE users ADD COLUMN card_fee_pct REAL CHECK (card_fee_pct >= 0 AND card_fee_pct < 100);
  ALTER TABLE users ADD COLUMN other_fee_pct REAL CHECK (other_fee_pct >= 0 AND other_fee_pct < 100);
  ALTER TABLE users ADD COLUMN net_margin_pct REAL CHECK (net_margin_pct >= 0 AND net_margin_pct < 100);
  ALTER TABLE users ADD COLUMN break_even_margin_pct REAL CHECK (break_even_margin_pct > 0 AND break_even_margin_pct < 100);

  CREATE TABLE store_assets (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    serial TEXT NOT NULL DEFAULT '',
    bought_on TEXT,
    cost_cents INTEGER CHECK (cost_cents >= 0),
    seller TEXT NOT NULL DEFAULT '',
    warranty_until TEXT,
    service_every_days INTEGER CHECK (service_every_days > 0),
    retired_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_assets_account ON store_assets(account_id, retired_on);

  CREATE TABLE asset_services (
    id INTEGER PRIMARY KEY,
    asset_id INTEGER NOT NULL REFERENCES store_assets(id) ON DELETE CASCADE,
    done_on TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'preventiva' CHECK (kind IN ('preventiva', 'conserto')),
    cost_cents INTEGER CHECK (cost_cents >= 0),
    provider TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_asset_services_asset ON asset_services(asset_id, done_on);

  CREATE TABLE break_even_costs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_break_even_costs_account ON break_even_costs(account_id);

  CREATE TABLE product_samples (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    offered_cents INTEGER CHECK (offered_cents > 0),
    received_on TEXT NOT NULL,
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    decision TEXT NOT NULL DEFAULT 'pendente' CHECK (decision IN ('pendente', 'aprovada', 'recusada')),
    decided_on TEXT,
    decided_by TEXT NOT NULL DEFAULT '',
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_product_samples_account ON product_samples(account_id, decision);

  CREATE TABLE lost_demand (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL CHECK (qty > 0),
    asked_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    noted_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_lost_demand_account ON lost_demand(account_id, asked_on);

  CREATE TABLE product_substitutes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    substitute_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (product_id, substitute_id),
    CHECK (product_id != substitute_id)
  );
  CREATE INDEX idx_product_substitutes_account ON product_substitutes(account_id, product_id);
  `,
  // 20: despesas do caixa, endereço dos produtos, cestas e kits, contas que não são repetidas, fornecedor suspenso e
  // de quantos em quantos dias contar cada categoria. Nada do que já existe muda.
  `
  CREATE TABLE cash_expenses (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    spent_on TEXT NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Outros',
    method TEXT NOT NULL DEFAULT 'dinheiro' CHECK (method IN ('dinheiro', 'pix', 'cartao')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_cash_expenses_account ON cash_expenses(account_id, spent_on);

  ALTER TABLE products ADD COLUMN location TEXT NOT NULL DEFAULT '';

  CREATE TABLE kits (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    markup_pct REAL CHECK (markup_pct >= 0 AND markup_pct <= 1000),
    sale_cents INTEGER CHECK (sale_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_kits_account ON kits(account_id);
  CREATE TABLE kit_items (
    id INTEGER PRIMARY KEY,
    kit_id INTEGER NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    qty REAL NOT NULL CHECK (qty > 0),
    UNIQUE (kit_id, product_id)
  );
  CREATE INDEX idx_kit_items_kit ON kit_items(kit_id);

  CREATE TABLE payable_not_duplicates (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    first_id INTEGER NOT NULL REFERENCES payables(id) ON DELETE CASCADE,
    second_id INTEGER NOT NULL REFERENCES payables(id) ON DELETE CASCADE,
    marked_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (first_id, second_id),
    CHECK (first_id < second_id)
  );
  CREATE INDEX idx_payable_not_duplicates_account ON payable_not_duplicates(account_id);

  ALTER TABLE suppliers ADD COLUMN suspended_on TEXT;
  ALTER TABLE suppliers ADD COLUMN suspended_until TEXT;
  ALTER TABLE suppliers ADD COLUMN suspended_reason TEXT NOT NULL DEFAULT '';
  ALTER TABLE suppliers ADD COLUMN suspended_by TEXT NOT NULL DEFAULT '';

  ALTER TABLE users ADD COLUMN count_every_days INTEGER NOT NULL DEFAULT 30 CHECK (count_every_days BETWEEN 1 AND 365);
  `,
  // 21: trocas com fornecedor, mercadoria consignada, reclamações de clientes, vale-presente, conferência de preço na gôndola,
  // documentos da loja, contas de consumo, orçamentos de serviço, reajustes de preço em lote e fechamento do caixa.
  // Só tabelas novas: nada do que já existe muda.
  `
  CREATE TABLE supplier_returns (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    reason TEXT NOT NULL DEFAULT 'vencido' CHECK (reason IN ('vencido', 'avariado', 'defeito', 'errado', 'outro')),
    note TEXT NOT NULL DEFAULT '',
    separated_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'aguardando' CHECK (status IN ('aguardando', 'trocado', 'creditado', 'recusado')),
    closed_on TEXT,
    closed_by TEXT NOT NULL DEFAULT '',
    credit_id INTEGER REFERENCES supplier_credits(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_returns_account ON supplier_returns(account_id, status);

  CREATE TABLE consignments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    received_qty REAL NOT NULL CHECK (received_qty > 0),
    unit_cents INTEGER NOT NULL CHECK (unit_cents > 0),
    sale_cents INTEGER CHECK (sale_cents > 0),
    received_on TEXT NOT NULL,
    settle_on TEXT,
    sold_qty REAL NOT NULL DEFAULT 0 CHECK (sold_qty >= 0),
    returned_qty REAL NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
    settled_on TEXT,
    settled_cents INTEGER,
    settled_by TEXT NOT NULL DEFAULT '',
    payable_id INTEGER REFERENCES payables(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_consignments_account ON consignments(account_id, settled_on);

  CREATE TABLE customer_complaints (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'outro',
    heard_on TEXT NOT NULL,
    customer TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT '',
    resolved_on TEXT,
    resolved_by TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_customer_complaints_account ON customer_complaints(account_id, heard_on);

  CREATE TABLE gift_vouchers (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    code TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'presente' CHECK (kind IN ('presente', 'troca')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    customer TEXT NOT NULL DEFAULT '',
    issued_on TEXT NOT NULL,
    expires_on TEXT,
    cancelled_on TEXT,
    cancelled_by TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, code)
  );
  CREATE TABLE gift_voucher_uses (
    id INTEGER PRIMARY KEY,
    voucher_id INTEGER NOT NULL REFERENCES gift_vouchers(id) ON DELETE CASCADE,
    used_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    used_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_gift_voucher_uses_voucher ON gift_voucher_uses(voucher_id);

  CREATE TABLE shelf_price_checks (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    checked_on TEXT NOT NULL,
    shelf_cents INTEGER NOT NULL CHECK (shelf_cents > 0),
    expected_cents INTEGER,
    promo INTEGER NOT NULL DEFAULT 0,
    fixed_on TEXT,
    fixed_by TEXT NOT NULL DEFAULT '',
    checked_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_shelf_price_checks_account ON shelf_price_checks(account_id, checked_on);

  CREATE TABLE store_docs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'outro',
    name TEXT NOT NULL,
    number TEXT NOT NULL DEFAULT '',
    expires_on TEXT NOT NULL,
    renewed_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_docs_account ON store_docs(account_id, expires_on);

  CREATE TABLE utility_bills (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('luz', 'agua', 'gas', 'internet', 'telefone')),
    month TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    usage REAL CHECK (usage > 0),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (store_id, kind, month)
  );
  CREATE INDEX idx_utility_bills_account ON utility_bills(account_id, month);

  CREATE TABLE service_jobs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    chosen_bid_id INTEGER,
    chosen_on TEXT,
    chosen_by TEXT NOT NULL DEFAULT '',
    payable_id INTEGER REFERENCES payables(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_service_jobs_account ON service_jobs(account_id);
  CREATE TABLE service_bids (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES service_jobs(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    days INTEGER CHECK (days >= 0),
    warranty_months INTEGER CHECK (warranty_months >= 0),
    payment TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_service_bids_job ON service_bids(job_id);

  CREATE TABLE price_adjustments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT '',
    pct REAL NOT NULL,
    rounding TEXT NOT NULL DEFAULT 'nenhum',
    changes TEXT NOT NULL DEFAULT '[]',
    undone_at TEXT,
    undone_by TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_price_adjustments_account ON price_adjustments(account_id);

  CREATE TABLE cash_closings (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    opening_cents INTEGER NOT NULL DEFAULT 0 CHECK (opening_cents >= 0),
    cash_sales_cents INTEGER NOT NULL DEFAULT 0 CHECK (cash_sales_cents >= 0),
    withdrawals_cents INTEGER NOT NULL DEFAULT 0 CHECK (withdrawals_cents >= 0),
    expenses_cents INTEGER NOT NULL DEFAULT 0 CHECK (expenses_cents >= 0),
    counted_cents INTEGER NOT NULL CHECK (counted_cents >= 0),
    note TEXT NOT NULL DEFAULT '',
    closed_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (store_id, day)
  );
  CREATE INDEX idx_cash_closings_account ON cash_closings(account_id, day);
  `,
  // 22: temperatura das geladeiras, etiquetas de fracionados, checklist de abertura e fechamento, escala da equipe, taxas das
  // maquininhas, consumo interno, empréstimos, meta de vendas, retiradas do dono e rateio de despesas entre lojas.
  // Só tabelas novas: nada do que já existe muda.
  `
  CREATE TABLE cold_units (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'geladeira' CHECK (kind IN ('geladeira', 'freezer', 'balcao', 'camara', 'outro')),
    min_temp REAL,
    max_temp REAL,
    retired_on TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_cold_units_account ON cold_units(account_id, store_id);
  CREATE TABLE cold_readings (
    id INTEGER PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES cold_units(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    period TEXT NOT NULL CHECK (period IN ('manha', 'tarde', 'noite')),
    temp REAL NOT NULL,
    action TEXT NOT NULL DEFAULT '',
    read_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (unit_id, day, period)
  );

  CREATE TABLE fraction_items (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    keep TEXT NOT NULL DEFAULT 'refrigerado' CHECK (keep IN ('refrigerado', 'congelado', 'ambiente')),
    shelf_days INTEGER NOT NULL CHECK (shelf_days BETWEEN 1 AND 365),
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_fraction_items_account ON fraction_items(account_id);
  CREATE TABLE fraction_labels (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    item_id INTEGER REFERENCES fraction_items(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    keep TEXT NOT NULL,
    made_on TEXT NOT NULL,
    expires_on TEXT NOT NULL,
    copies INTEGER NOT NULL CHECK (copies BETWEEN 1 AND 60),
    made_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_fraction_labels_account ON fraction_labels(account_id, made_on);

  CREATE TABLE checklist_items (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    moment TEXT NOT NULL CHECK (moment IN ('abertura', 'fechamento')),
    text TEXT NOT NULL,
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_checklist_items_account ON checklist_items(account_id);
  CREATE TABLE checklist_marks (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES checklist_items(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    done_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (item_id, store_id, day)
  );
  CREATE INDEX idx_checklist_marks_store ON checklist_marks(store_id, day);

  CREATE TABLE staff_shifts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    person TEXT NOT NULL,
    day TEXT NOT NULL,
    starts TEXT,
    ends TEXT,
    off INTEGER NOT NULL DEFAULT 0 CHECK (off IN (0, 1)),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (off = 1 OR (starts IS NOT NULL AND ends IS NOT NULL))
  );
  CREATE INDEX idx_staff_shifts_store ON staff_shifts(store_id, day);

  CREATE TABLE card_machines (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    debit_pct REAL CHECK (debit_pct >= 0),
    credit_pct REAL CHECK (credit_pct >= 0),
    installment_pct REAL CHECK (installment_pct >= 0),
    pix_pct REAL CHECK (pix_pct >= 0),
    monthly_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_cents >= 0),
    credit_days INTEGER CHECK (credit_days >= 0),
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_card_machines_account ON card_machines(account_id);

  CREATE TABLE internal_uses (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    reason TEXT NOT NULL DEFAULT 'outro' CHECK (reason IN ('limpeza', 'embalagem', 'copa', 'escritorio', 'manutencao', 'outro')),
    used_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_internal_uses_account ON internal_uses(account_id, used_on);

  CREATE TABLE loans (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    lender TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'emprestimo' CHECK (kind IN ('emprestimo', 'financiamento', 'capital', 'cartao', 'outro')),
    principal_cents INTEGER NOT NULL CHECK (principal_cents > 0),
    installment_cents INTEGER NOT NULL CHECK (installment_cents > 0),
    installments INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 480),
    first_due TEXT NOT NULL,
    paid_count INTEGER NOT NULL DEFAULT 0 CHECK (paid_count >= 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_loans_account ON loans(account_id);

  CREATE TABLE sales_goals (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    goal_cents INTEGER NOT NULL CHECK (goal_cents > 0),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (store_id, month)
  );

  CREATE TABLE owner_draws (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'retirada' CHECK (kind IN ('prolabore', 'retirada', 'lucro', 'pessoal')),
    drawn_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_owner_draws_account ON owner_draws(account_id, drawn_on);
  CREATE TABLE owner_draw_limits (
    account_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    limit_cents INTEGER NOT NULL CHECK (limit_cents > 0)
  );

  CREATE TABLE split_shares (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    pct REAL NOT NULL CHECK (pct >= 0 AND pct <= 100),
    PRIMARY KEY (account_id, store_id)
  );
  CREATE TABLE shared_expenses (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    spent_on TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('percentual', 'vendas', 'igual')),
    shares TEXT NOT NULL DEFAULT '[]',
    launched INTEGER NOT NULL DEFAULT 0 CHECK (launched IN (0, 1)),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_shared_expenses_account ON shared_expenses(account_id, spent_on);
  `,
  // 23: cartão fidelidade, adiantamentos da equipe, comissão dos vendedores, férias da equipe, veículo da loja, entregas para
  // clientes, orçamentos para clientes, divisão das gorjetas, uniformes e EPIs e pagamento da equipe.
  // Só tabelas novas: nada do que já existe muda.
  `
  CREATE TABLE loyalty_settings (
    account_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    cents_per_point INTEGER NOT NULL CHECK (cents_per_point > 0),
    points_goal INTEGER NOT NULL CHECK (points_goal > 0),
    reward TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE loyalty_customers (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    birthday TEXT,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_loyalty_customers_account ON loyalty_customers(account_id);
  CREATE TABLE loyalty_entries (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES loyalty_customers(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('compra', 'resgate', 'ajuste')),
    points INTEGER NOT NULL,
    amount_cents INTEGER CHECK (amount_cents >= 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_loyalty_entries_customer ON loyalty_entries(customer_id);

  CREATE TABLE staff_pay_closings (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    month TEXT NOT NULL,
    person_key TEXT NOT NULL,
    person TEXT NOT NULL,
    salary_cents INTEGER NOT NULL DEFAULT 0,
    commission_cents INTEGER NOT NULL DEFAULT 0,
    tips_cents INTEGER NOT NULL DEFAULT 0,
    advances_cents INTEGER NOT NULL DEFAULT 0,
    extra_cents INTEGER NOT NULL DEFAULT 0,
    net_cents INTEGER NOT NULL,
    extra_note TEXT NOT NULL DEFAULT '',
    launched INTEGER NOT NULL DEFAULT 0 CHECK (launched IN (0, 1)),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, month, person_key)
  );
  CREATE TABLE staff_salaries (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_key TEXT NOT NULL,
    person TEXT NOT NULL,
    salary_cents INTEGER NOT NULL CHECK (salary_cents >= 0),
    PRIMARY KEY (account_id, person_key)
  );
  CREATE TABLE staff_advances (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    given_on TEXT NOT NULL,
    settled_on TEXT,
    closing_id INTEGER REFERENCES staff_pay_closings(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_staff_advances_account ON staff_advances(account_id, given_on);

  CREATE TABLE commission_rates (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_key TEXT NOT NULL,
    person TEXT NOT NULL,
    pct REAL NOT NULL CHECK (pct >= 0 AND pct <= 100),
    PRIMARY KEY (account_id, person_key)
  );
  CREATE TABLE commission_sales (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    sold_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    pct REAL NOT NULL CHECK (pct >= 0 AND pct <= 100),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_commission_sales_account ON commission_sales(account_id, sold_on);

  CREATE TABLE staff_vacations (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (ends_on >= starts_on)
  );
  CREATE INDEX idx_staff_vacations_account ON staff_vacations(account_id, starts_on);

  CREATE TABLE vehicles (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    plate TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_vehicles_account ON vehicles(account_id);
  CREATE TABLE vehicle_logs (
    id INTEGER PRIMARY KEY,
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('abastecimento', 'manutencao', 'documento', 'multa', 'outro')),
    day TEXT NOT NULL,
    odometer INTEGER CHECK (odometer >= 0),
    liters REAL CHECK (liters > 0),
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    full_tank INTEGER NOT NULL DEFAULT 0 CHECK (full_tank IN (0, 1)),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_vehicle_logs_vehicle ON vehicle_logs(vehicle_id, day);

  CREATE TABLE customer_deliveries (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '',
    order_cents INTEGER NOT NULL DEFAULT 0 CHECK (order_cents >= 0),
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    payment TEXT NOT NULL DEFAULT 'pago' CHECK (payment IN ('pago', 'dinheiro', 'cartao', 'pix', 'fiado')),
    change_for_cents INTEGER CHECK (change_for_cents >= 0),
    courier TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'separando' CHECK (status IN ('separando', 'saiu', 'entregue', 'cancelada')),
    due_on TEXT NOT NULL,
    due_time TEXT,
    note TEXT NOT NULL DEFAULT '',
    out_at TEXT,
    done_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_customer_deliveries_store ON customer_deliveries(store_id, due_on);

  CREATE TABLE customer_quotes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    number INTEGER NOT NULL,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    valid_until TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'aceito', 'recusado')),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    note TEXT NOT NULL DEFAULT '',
    decided_at TEXT,
    decided_by TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, number)
  );
  CREATE TABLE customer_quote_items (
    id INTEGER PRIMARY KEY,
    quote_id INTEGER NOT NULL REFERENCES customer_quotes(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER NOT NULL CHECK (unit_cents >= 0)
  );
  CREATE INDEX idx_customer_quote_items_quote ON customer_quote_items(quote_id);

  CREATE TABLE tip_pools (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    day TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    method TEXT NOT NULL CHECK (method IN ('igual', 'horas')),
    shares TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_tip_pools_account ON tip_pools(account_id, day);

  CREATE TABLE gear_deliveries (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'uniforme' CHECK (kind IN ('uniforme', 'epi', 'outro')),
    item TEXT NOT NULL,
    size TEXT NOT NULL DEFAULT '',
    qty INTEGER NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 99),
    given_on TEXT NOT NULL,
    replace_days INTEGER CHECK (replace_days BETWEEN 1 AND 1095),
    returned_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_gear_deliveries_account ON gear_deliveries(account_id, given_on);
  `,
  // 24: entrar com código mandado por e-mail e configurar a verificação em duas etapas no próprio login.
  `
  CREATE TABLE login_codes (
    id INTEGER PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_login_codes_user ON login_codes(user_id);
  ALTER TABLE login_challenges ADD COLUMN setup_secret TEXT;
  `,
  // 25: doações, verbas de fornecedor, rendimento de carnes e hortifrúti, transferências entre lojas, faturamento e Simples
  // Nacional, provisão de 13º e férias, banco de horas, leitura do relógio de luz, seguros da loja e chaves da loja.
  // Só tabelas novas: nada do que já existe muda.
  `
  CREATE TABLE donations (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    institution TEXT NOT NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    reason TEXT NOT NULL DEFAULT 'outro' CHECK (reason IN ('vencimento', 'sobra', 'avaria', 'outro')),
    donated_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_donations_account ON donations(account_id, donated_on);

  CREATE TABLE supplier_funds (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'outro' CHECK (kind IN ('aniversario', 'inauguracao', 'enxoval', 'marketing', 'ponta', 'meta', 'outro')),
    form TEXT NOT NULL DEFAULT 'desconto' CHECK (form IN ('desconto', 'bonificacao', 'deposito', 'credito')),
    promised_cents INTEGER NOT NULL CHECK (promised_cents > 0),
    agreed_on TEXT NOT NULL,
    due_on TEXT,
    contact TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    canceled_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_funds_account ON supplier_funds(account_id, agreed_on);
  CREATE TABLE supplier_fund_receipts (
    id INTEGER PRIMARY KEY,
    fund_id INTEGER NOT NULL REFERENCES supplier_funds(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    received_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_supplier_fund_receipts_fund ON supplier_fund_receipts(fund_id);

  CREATE TABLE yield_tests (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'kg',
    bought_qty REAL NOT NULL CHECK (bought_qty > 0),
    bought_cents INTEGER NOT NULL CHECK (bought_cents > 0),
    usable_qty REAL NOT NULL CHECK (usable_qty > 0),
    byproduct_cents INTEGER NOT NULL DEFAULT 0 CHECK (byproduct_cents >= 0),
    tested_on TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (usable_qty <= bought_qty)
  );
  CREATE INDEX idx_yield_tests_account ON yield_tests(account_id, tested_on);

  CREATE TABLE store_transfers (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    to_store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'enviada' CHECK (status IN ('enviada', 'recebida', 'cancelada')),
    sent_on TEXT NOT NULL,
    received_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    received_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (from_store_id <> to_store_id)
  );
  CREATE INDEX idx_store_transfers_account ON store_transfers(account_id, sent_on);
  CREATE TABLE store_transfer_items (
    id INTEGER PRIMARY KEY,
    transfer_id INTEGER NOT NULL REFERENCES store_transfers(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'unidade',
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    received_qty REAL CHECK (received_qty >= 0)
  );
  CREATE INDEX idx_store_transfer_items_transfer ON store_transfer_items(transfer_id);

  CREATE TABLE simples_settings (
    account_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    regime TEXT NOT NULL DEFAULT 'simples' CHECK (regime IN ('simples', 'mei')),
    anexo TEXT NOT NULL DEFAULT 'I' CHECK (anexo IN ('I', 'II')),
    opened_month TEXT
  );
  CREATE TABLE revenue_months (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (account_id, month)
  );

  CREATE TABLE staff_hires (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_key TEXT NOT NULL,
    person TEXT NOT NULL,
    hired_on TEXT NOT NULL,
    PRIMARY KEY (account_id, person_key)
  );
  CREATE TABLE provision_deposits (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    deposited_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_provision_deposits_account ON provision_deposits(account_id, deposited_on);

  CREATE TABLE hour_bank (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('extra', 'folga', 'falta', 'ajuste')),
    minutes INTEGER NOT NULL CHECK (minutes <> 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_hour_bank_account ON hour_bank(account_id, day);

  CREATE TABLE energy_meters (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    tariff REAL CHECK (tariff > 0),
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_energy_meters_account ON energy_meters(account_id);
  CREATE TABLE energy_readings (
    id INTEGER PRIMARY KEY,
    meter_id INTEGER NOT NULL REFERENCES energy_meters(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    reading REAL NOT NULL CHECK (reading >= 0),
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (meter_id, day)
  );

  CREATE TABLE insurance_policies (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    insurer TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'empresarial' CHECK (kind IN ('empresarial', 'incendio', 'roubo', 'equipamentos', 'responsabilidade', 'vida', 'veiculo', 'outro')),
    policy_number TEXT NOT NULL DEFAULT '',
    coverage_cents INTEGER CHECK (coverage_cents >= 0),
    premium_cents INTEGER CHECK (premium_cents >= 0),
    installments INTEGER NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 12),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    broker TEXT NOT NULL DEFAULT '',
    broker_phone TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    renewed_from INTEGER REFERENCES insurance_policies(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (ends_on > starts_on)
  );
  CREATE INDEX idx_insurance_policies_account ON insurance_policies(account_id, ends_on);
  CREATE TABLE insurance_claims (
    id INTEGER PRIMARY KEY,
    policy_id INTEGER NOT NULL REFERENCES insurance_policies(id) ON DELETE CASCADE,
    happened_on TEXT NOT NULL,
    description TEXT NOT NULL,
    claimed_cents INTEGER CHECK (claimed_cents >= 0),
    status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'pago', 'negado')),
    paid_cents INTEGER CHECK (paid_cents >= 0),
    closed_on TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_insurance_claims_policy ON insurance_claims(policy_id);

  CREATE TABLE store_keys (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    label TEXT NOT NULL,
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 50),
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_keys_account ON store_keys(account_id);
  CREATE TABLE key_holders (
    id INTEGER PRIMARY KEY,
    key_id INTEGER NOT NULL REFERENCES store_keys(id) ON DELETE CASCADE,
    person TEXT NOT NULL,
    given_on TEXT NOT NULL,
    returned_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    returned_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_key_holders_key ON key_holders(key_id);
  `,
  // 26: conciliação das maquininhas, fotos e comprovantes, avisos no celular, catálogo para clientes, lote e recall,
  // reciclagem e descarte, cheques recebidos de clientes, conexão com o sistema da loja (API) e menu sob medida.
  // Só tabelas novas e colunas novas com valor padrão: nada do que já existe muda.
  `
  ALTER TABLE card_machines ADD COLUMN debit_days INTEGER CHECK (debit_days >= 0);
  ALTER TABLE card_machines ADD COLUMN pix_days INTEGER CHECK (pix_days >= 0);
  CREATE TABLE card_sales (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    machine_id INTEGER REFERENCES card_machines(id) ON DELETE SET NULL,
    machine_name TEXT NOT NULL,
    sold_on TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('debito', 'credito', 'parcelado', 'pix')),
    gross_cents INTEGER NOT NULL CHECK (gross_cents > 0),
    installments INTEGER NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 18),
    fee_pct REAL NOT NULL DEFAULT 0 CHECK (fee_pct >= 0),
    days INTEGER NOT NULL DEFAULT 0 CHECK (days >= 0),
    net_cents INTEGER NOT NULL,
    last_on TEXT NOT NULL,
    received_cents INTEGER CHECK (received_cents >= 0),
    received_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    received_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_card_sales_account ON card_sales(account_id, sold_on);

  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('conta', 'problema', 'reclamacao', 'documento', 'recebimento', 'outro')),
    ref_id INTEGER,
    caption TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
    size INTEGER NOT NULL CHECK (size > 0),
    data BLOB NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_attachments_ref ON attachments(account_id, kind, ref_id);

  CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    kinds TEXT NOT NULL DEFAULT 'resposta,contas,entregas',
    device TEXT NOT NULL DEFAULT '',
    fail_count INTEGER NOT NULL DEFAULT 0,
    last_ok_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_push_user ON push_subscriptions(user_id);
  CREATE TABLE push_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, kind, ref)
  );

  CREATE TABLE catalogs (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    token TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    whatsapp TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    take_orders INTEGER NOT NULL DEFAULT 1 CHECK (take_orders IN (0, 1)),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE catalog_items (
    catalog_id INTEGER NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    PRIMARY KEY (catalog_id, product_id)
  );
  CREATE TABLE catalog_orders (
    id INTEGER PRIMARY KEY,
    catalog_id INTEGER NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    total_cents INTEGER NOT NULL DEFAULT 0,
    lines INTEGER NOT NULL DEFAULT 0,
    ip_hash TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_catalog_orders ON catalog_orders(catalog_id, created_at);

  ALTER TABLE product_lots ADD COLUMN lot_code TEXT NOT NULL DEFAULT '';
  CREATE TABLE recalls (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL DEFAULT '',
    lot_code TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'fornecedor' CHECK (source IN ('fornecedor', 'fabricante', 'anvisa', 'mapa', 'outro')),
    announced_on TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    closed_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_recalls_account ON recalls(account_id);
  CREATE TABLE recall_actions (
    id INTEGER PRIMARY KEY,
    recall_id INTEGER NOT NULL REFERENCES recalls(id) ON DELETE CASCADE,
    lot_id INTEGER REFERENCES product_lots(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('retirado', 'trocado', 'descartado', 'vendido')),
    qty REAL CHECK (qty >= 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE recycling (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    sold_on TEXT NOT NULL,
    material TEXT NOT NULL CHECK (material IN ('papelao', 'plastico', 'oleo', 'metal', 'vidro', 'organico', 'outro')),
    qty REAL NOT NULL CHECK (qty > 0),
    unit_cents INTEGER CHECK (unit_cents >= 0),
    total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
    buyer TEXT NOT NULL DEFAULT '',
    document TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_recycling_account ON recycling(account_id, sold_on);

  CREATE TABLE received_cheques (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    bank TEXT NOT NULL DEFAULT '',
    number TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    received_on TEXT NOT NULL,
    good_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'carteira' CHECK (status IN ('carteira', 'depositado', 'compensado', 'devolvido', 'repassado')),
    status_on TEXT,
    return_reason TEXT NOT NULL DEFAULT '',
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    passed_to TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_received_cheques_account ON received_cheques(account_id, status, good_on);

  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    scopes TEXT NOT NULL DEFAULT '',
    calls INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    revoked_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_api_keys_account ON api_keys(account_id);

  CREATE TABLE user_menus (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    shortcuts TEXT NOT NULL DEFAULT '[]',
    hidden TEXT NOT NULL DEFAULT '[]',
    guide_hidden_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 27: vigésima rodada. Só tabelas novas: convênios com empresas, cartão de crédito da loja, contratos, obras e reformas,
  // treinamentos, faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos e agenda de impostos e obrigações.
  `
  CREATE TABLE company_accounts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    doc TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    due_days INTEGER NOT NULL DEFAULT 10,
    discount_pct REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_company_accounts_account ON company_accounts(account_id);
  CREATE TABLE company_members (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES company_accounts(id) ON DELETE CASCADE,
    person TEXT NOT NULL,
    badge TEXT NOT NULL DEFAULT '',
    limit_cents INTEGER CHECK (limit_cents IS NULL OR limit_cents >= 0),
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_company_members_company ON company_members(company_id);
  CREATE TABLE company_closings (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES company_accounts(id) ON DELETE CASCADE,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    total_cents INTEGER NOT NULL DEFAULT 0,
    discount_cents INTEGER NOT NULL DEFAULT 0,
    due_on TEXT,
    paid_on TEXT,
    paid_cents INTEGER,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_company_closings_company ON company_closings(company_id);
  CREATE TABLE company_purchases (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES company_accounts(id) ON DELETE CASCADE,
    member_id INTEGER REFERENCES company_members(id) ON DELETE SET NULL,
    closing_id INTEGER REFERENCES company_closings(id) ON DELETE SET NULL,
    bought_on TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_company_purchases_company ON company_purchases(company_id, closing_id);

  CREATE TABLE store_cards (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    last4 TEXT NOT NULL DEFAULT '',
    closing_day INTEGER NOT NULL CHECK (closing_day BETWEEN 1 AND 31),
    due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
    limit_cents INTEGER CHECK (limit_cents IS NULL OR limit_cents >= 0),
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_cards_account ON store_cards(account_id);
  CREATE TABLE store_card_purchases (
    id INTEGER PRIMARY KEY,
    card_id INTEGER NOT NULL REFERENCES store_cards(id) ON DELETE CASCADE,
    bought_on TEXT NOT NULL,
    description TEXT NOT NULL,
    supplier_name TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    installments INTEGER NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 24),
    category TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_card_purchases_card ON store_card_purchases(card_id, bought_on);
  CREATE TABLE store_card_invoices (
    card_id INTEGER NOT NULL REFERENCES store_cards(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    payable_id INTEGER REFERENCES payables(id) ON DELETE SET NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    launched_by TEXT NOT NULL DEFAULT '',
    launched_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (card_id, month)
  );

  CREATE TABLE store_contracts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    party TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'outro',
    monthly_cents INTEGER CHECK (monthly_cents IS NULL OR monthly_cents >= 0),
    starts_on TEXT NOT NULL,
    ends_on TEXT,
    auto_renew INTEGER NOT NULL DEFAULT 0,
    notice_days INTEGER NOT NULL DEFAULT 0,
    adjust_month INTEGER CHECK (adjust_month IS NULL OR adjust_month BETWEEN 1 AND 12),
    adjust_index TEXT NOT NULL DEFAULT 'nenhum',
    penalty TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_contracts_account ON store_contracts(account_id);
  CREATE TABLE contract_events (
    id INTEGER PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES store_contracts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    day TEXT NOT NULL,
    old_cents INTEGER,
    new_cents INTEGER,
    old_end TEXT,
    new_end TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_contract_events_contract ON contract_events(contract_id);

  CREATE TABLE store_projects (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    budget_cents INTEGER CHECK (budget_cents IS NULL OR budget_cents >= 0),
    starts_on TEXT,
    target_on TEXT,
    done_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_store_projects_account ON store_projects(account_id);
  CREATE TABLE project_budgets (
    project_id INTEGER NOT NULL REFERENCES store_projects(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    budget_cents INTEGER NOT NULL CHECK (budget_cents >= 0),
    PRIMARY KEY (project_id, stage)
  );
  CREATE TABLE project_costs (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES store_projects(id) ON DELETE CASCADE,
    stage TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    supplier_name TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    spent_on TEXT NOT NULL,
    paid INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_project_costs_project ON project_costs(project_id);

  CREATE TABLE trainings (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    course TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    done_on TEXT NOT NULL,
    valid_months INTEGER,
    expires_on TEXT,
    hours REAL,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_trainings_account ON trainings(account_id, expires_on);

  CREATE TABLE staff_absences (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    minutes INTEGER,
    justified TEXT NOT NULL DEFAULT 'nao',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_staff_absences_account ON staff_absences(account_id, day);

  CREATE TABLE notices (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    expires_on TEXT,
    archived_at TEXT,
    created_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_notices_account ON notices(account_id);
  CREATE TABLE notice_reads (
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (notice_id, user_id)
  );

  CREATE TABLE surveys (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    token TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE survey_answers (
    id INTEGER PRIMARY KEY,
    survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
    score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
    comment TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    ip_hash TEXT NOT NULL DEFAULT '',
    answered_on TEXT NOT NULL,
    hidden_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_survey_answers_survey ON survey_answers(survey_id, answered_on);

  CREATE TABLE payment_receipts (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    number INTEGER NOT NULL,
    payee TEXT NOT NULL,
    payee_doc TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    description TEXT NOT NULL,
    paid_on TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT 'dinheiro',
    city TEXT NOT NULL DEFAULT '',
    canceled_at TEXT,
    canceled_by TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, number)
  );

  CREATE TABLE obligations (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'outro',
    frequency TEXT NOT NULL DEFAULT 'mensal',
    due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
    due_month INTEGER CHECK (due_month IS NULL OR due_month BETWEEN 1 AND 12),
    shift TEXT NOT NULL DEFAULT 'manter',
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_obligations_account ON obligations(account_id);
  CREATE TABLE obligation_done (
    id INTEGER PRIMARY KEY,
    obligation_id INTEGER NOT NULL REFERENCES obligations(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    done_on TEXT NOT NULL,
    amount_cents INTEGER,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (obligation_id, period)
  );
  `,
  // 28: vigésima primeira rodada. Só tabelas novas: achados e perdidos, sorteios, reuniões, vagas e candidatos, caixa de
  // ideias, procedimentos da loja, vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e reembolsos.
  `
  CREATE TABLE lost_items (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    found_on TEXT NOT NULL,
    description TEXT NOT NULL,
    place TEXT NOT NULL DEFAULT '',
    found_by TEXT NOT NULL DEFAULT '',
    kept_where TEXT NOT NULL DEFAULT '',
    returned_on TEXT,
    returned_to TEXT NOT NULL DEFAULT '',
    outcome TEXT,
    outcome_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_lost_items_account ON lost_items(account_id);
  CREATE TABLE raffles (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    prize TEXT NOT NULL,
    rules TEXT NOT NULL DEFAULT '',
    per_coupon_cents INTEGER CHECK (per_coupon_cents IS NULL OR per_coupon_cents > 0),
    starts_on TEXT NOT NULL,
    draw_on TEXT NOT NULL,
    finished_at TEXT,
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_raffles_account ON raffles(account_id);
  CREATE TABLE raffle_entries (
    id INTEGER PRIMARY KEY,
    raffle_id INTEGER NOT NULL REFERENCES raffles(id) ON DELETE CASCADE,
    customer TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    purchase_cents INTEGER NOT NULL DEFAULT 0,
    coupons INTEGER NOT NULL CHECK (coupons >= 0),
    entered_on TEXT NOT NULL,
    canceled_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_raffle_entries_raffle ON raffle_entries(raffle_id);
  CREATE TABLE raffle_draws (
    id INTEGER PRIMARY KEY,
    raffle_id INTEGER NOT NULL REFERENCES raffles(id) ON DELETE CASCADE,
    entry_id INTEGER NOT NULL REFERENCES raffle_entries(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    total INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ganhou',
    drawn_by TEXT NOT NULL DEFAULT '',
    drawn_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_raffle_draws_raffle ON raffle_draws(raffle_id);
  CREATE TABLE meetings (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    held_on TEXT NOT NULL,
    attendees TEXT NOT NULL DEFAULT '',
    agenda TEXT NOT NULL DEFAULT '',
    minutes TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_meetings_account ON meetings(account_id);
  CREATE TABLE meeting_tasks (
    id INTEGER PRIMARY KEY,
    meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    what TEXT NOT NULL,
    who TEXT NOT NULL DEFAULT '',
    due_on TEXT,
    done_on TEXT,
    done_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_meeting_tasks_meeting ON meeting_tasks(meeting_id);
  CREATE TABLE job_openings (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'clt',
    salary_cents INTEGER,
    hours TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    opened_on TEXT NOT NULL,
    closed_on TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_job_openings_account ON job_openings(account_id);
  CREATE TABLE candidates (
    id INTEGER PRIMARY KEY,
    opening_id INTEGER NOT NULL REFERENCES job_openings(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'outro',
    stage TEXT NOT NULL DEFAULT 'recebido',
    interview_on TEXT,
    rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_candidates_opening ON candidates(opening_id);
  CREATE TABLE ideas (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    author_id INTEGER,
    author_name TEXT NOT NULL DEFAULT '',
    anonymous INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'nova',
    answer TEXT NOT NULL DEFAULT '',
    answered_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_ideas_account ON ideas(account_id);
  CREATE TABLE idea_votes (
    idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (idea_id, user_id)
  );
  CREATE TABLE procedures (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    area TEXT NOT NULL DEFAULT '',
    steps TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_procedures_account ON procedures(account_id);
  CREATE TABLE procedure_reads (
    procedure_id INTEGER NOT NULL REFERENCES procedures(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    version INTEGER NOT NULL,
    read_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (procedure_id, user_id)
  );
  CREATE TABLE staff_benefits (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    salary_cents INTEGER NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
    fare_cents INTEGER NOT NULL DEFAULT 0 CHECK (fare_cents >= 0),
    trips_per_day INTEGER NOT NULL DEFAULT 0 CHECK (trips_per_day BETWEEN 0 AND 8),
    vt_opt_out INTEGER NOT NULL DEFAULT 0,
    meal_day_cents INTEGER NOT NULL DEFAULT 0 CHECK (meal_day_cents >= 0),
    meal_discount_pct REAL NOT NULL DEFAULT 0,
    saturdays INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_staff_benefits_account ON staff_benefits(account_id);
  CREATE TABLE staff_notes (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    days INTEGER CHECK (days IS NULL OR days BETWEEN 1 AND 30),
    reason TEXT NOT NULL,
    witness TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_staff_notes_account ON staff_notes(account_id);
  CREATE TABLE health_exams (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    kind TEXT NOT NULL,
    done_on TEXT NOT NULL,
    valid_months INTEGER,
    expires_on TEXT,
    result TEXT NOT NULL DEFAULT 'apto',
    clinic TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_health_exams_account ON health_exams(account_id);
  CREATE TABLE reimbursements (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
    person TEXT NOT NULL,
    spent_on TEXT NOT NULL,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    status TEXT NOT NULL DEFAULT 'pedido',
    decided_by TEXT NOT NULL DEFAULT '',
    decided_at TEXT,
    refuse_reason TEXT NOT NULL DEFAULT '',
    paid_on TEXT,
    paid_method TEXT NOT NULL DEFAULT '',
    created_by_id INTEGER,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_reimbursements_account ON reimbursements(account_id);
  `,
  // Índices que faltavam nas consultas de todo dia e ao apagar itens, convites e logins. Nenhum dado muda.
  `
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_prices_item ON prices(item_id);
  CREATE INDEX IF NOT EXISTS idx_picks_item ON picks(item_id);
  CREATE INDEX IF NOT EXISTS idx_picks_invite ON picks(invite_id);
  CREATE INDEX IF NOT EXISTS idx_invites_supplier ON invites(supplier_id);
  CREATE INDEX IF NOT EXISTS idx_orders_invite ON orders(invite_id);
  CREATE INDEX IF NOT EXISTS idx_order_lines_item ON order_lines(item_id);
  CREATE INDEX IF NOT EXISTS idx_price_changes_item ON price_changes(item_id);
  CREATE INDEX IF NOT EXISTS idx_history_nfe ON price_history(nfe_id);
  CREATE INDEX IF NOT EXISTS idx_nfe_imports_order ON nfe_imports(order_id);
  CREATE INDEX IF NOT EXISTS idx_payables_nfe ON payables(nfe_id);
  CREATE INDEX IF NOT EXISTS idx_payables_fixed ON payables(fixed_id);
  CREATE INDEX IF NOT EXISTS idx_quotes_store_archived ON quotes(store_id, archived_at, id);
  `,
  // Vigésima terceira rodada: quando o fornecedor abriu o link, quem avisou que não vai cotar, troca de e-mail e aparelhos conhecidos.
  `
  ALTER TABLE invites ADD COLUMN opened_at TEXT;
  ALTER TABLE invites ADD COLUMN declined_at TEXT;
  ALTER TABLE invites ADD COLUMN decline_reason TEXT NOT NULL DEFAULT '';
  CREATE TABLE email_changes (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE known_devices (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    PRIMARY KEY (user_id, label)
  ) WITHOUT ROWID;
  `,
  // Vigésima quarta rodada: nomes de produtos que foram juntados a outro, exclusão da conta com prazo e aceite dos termos.
  `
  CREATE TABLE product_aliases (
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    name TEXT NOT NULL,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    PRIMARY KEY (account_id, item_key)
  );
  CREATE INDEX idx_aliases_product ON product_aliases(product_id);
  CREATE TABLE account_deletions (
    account_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    delete_on TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE terms_acceptances (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    accepted_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // Vigésima quinta rodada: quando cada fornecedor foi lembrado de responder.
  `
  CREATE TABLE invite_reminders (
    id INTEGER PRIMARY KEY,
    invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    user_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_reminders_invite ON invite_reminders(invite_id);
  `,
  // Vigésima sexta rodada: recado da cotação para os fornecedores.
  `
  CREATE TABLE quote_messages (
    quote_id INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
    body TEXT NOT NULL
  );
  `,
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

module.exports = { openDb, MIGRATIONS };
