'use strict';
// Desliga a verificação em duas etapas de uma conta, direto no servidor. Para quem perdeu o celular e os códigos de
// recuperação e não tem quem desligue pela tela (por exemplo, quem administra o Cota Fácil).
// Uso:
//   npm run duas-etapas -- email@loja.com            mostra se está ligada
//   npm run duas-etapas -- email@loja.com desligar   desliga (no próximo login, quem administra cadastra o celular de novo)

const { openDb } = require('./db');

const [email, action] = process.argv.slice(2);
if (!email || (action && action !== 'desligar')) {
  console.log('Uso: npm run duas-etapas -- email [desligar]');
  process.exit(1);
}
const db = openDb(process.env.DATABASE_PATH || 'data/cotafacil.db');
const user = db.prepare('SELECT id, name, totp_enabled_at FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
if (!user) { console.log(`Nenhuma conta com o e-mail ${email}.`); process.exit(1); }

if (action === 'desligar') {
  db.transaction(() => {
    db.prepare("UPDATE users SET totp_secret = '', totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?").run(user.id);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM login_challenges WHERE user_id = ?').run(user.id);
  })();
  console.log(`${user.name} (${email}): verificação em duas etapas desligada.`);
} else {
  console.log(`${user.name} (${email}): verificação em duas etapas ${user.totp_enabled_at ? `ligada desde ${user.totp_enabled_at} (UTC)` : 'desligada'}.`);
}
db.close();
