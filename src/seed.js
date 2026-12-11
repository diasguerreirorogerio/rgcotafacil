'use strict';
// Cria uma conta de exemplo com a mesma cotação do protótipo, para testar sem digitar tudo.
// Uso: npm run exemplo   (a senha gerada aparece no terminal)

const { openDb } = require('./db');
const { hashPassword, newToken } = require('./auth');

const db = openDb(process.env.DATABASE_PATH || 'data/cotafacil.db');
const email = process.env.SEED_EMAIL || 'exemplo@cotafacil.local';
if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
  console.log(`A conta ${email} já existe. Nada foi alterado.`);
  process.exit(0);
}
const password = newToken(9);

db.transaction(() => {
  const userId = db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)')
    .run('Exemplo', 'Mercadinho São Jorge', email, hashPassword(password)).lastInsertRowid;
  const quoteId = db.prepare('INSERT INTO quotes (user_id, title) VALUES (?, ?)').run(userId, 'Reposição da semana').lastInsertRowid;
  const items = [
    ['Arroz tipo 1, 5 kg', 20, 'pacote'], ['Feijão carioca, 1 kg', 30, 'pacote'],
    ['Óleo de soja 900 ml, caixa com 20', 4, 'caixa'], ['Açúcar cristal, 5 kg', 15, 'pacote'],
    ['Café torrado e moído, 500 g', 24, 'pacote'], ['Leite UHT integral 1 L, caixa com 12', 10, 'caixa'],
    ['Farinha de trigo 1 kg, fardo com 10', 5, 'fardo'], ['Macarrão espaguete 500 g, fardo com 20', 6, 'fardo'],
  ].map(([name, qty, unit], i) => db.prepare('INSERT INTO items (quote_id, name, qty, unit, position) VALUES (?, ?, ?, ?, ?)')
    .run(quoteId, name, qty, unit, i + 1).lastInsertRowid);
  const sups = [
    ['Distribuidora Santa Rita', '(11) 5555-0142', '2 dias', 'Boleto 28 dias', [2490, 789, 12900, 1990, 1690, 5880, 4200, 5900]],
    ['Atacado Boa Vista', '(11) 5555-0187', '1 dia', 'À vista no Pix', [2350, 820, 12480, 2100, 1570, 6120, 3990, 5640]],
    ['Comercial Ponte Nova', '(11) 5555-0119', '', '', null],
  ];
  for (const [name, phone, delivery, payment, prices] of sups) {
    const sid = db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(userId, name, phone).lastInsertRowid;
    const inv = db.prepare(`INSERT INTO invites (quote_id, supplier_id, token, delivery, payment, responded_at)
      VALUES (?, ?, ?, ?, ?, ${prices ? "datetime('now')" : 'NULL'})`).run(quoteId, sid, newToken(), delivery, payment).lastInsertRowid;
    if (prices) prices.forEach((p, i) => db.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, ?)').run(inv, items[i], p));
  }
})();

console.log(`Conta de exemplo criada.\nE-mail: ${email}\nSenha: ${password}`);
