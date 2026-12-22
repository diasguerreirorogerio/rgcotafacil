'use strict';

// Entrar com um código de 6 números mandado por e-mail, como no RG Notas.
// O código vale 5 minutos, aceita 5 tentativas e só sai outro depois de 1 minuto. No banco fica só o hash.
// Depois do código certo, quem usa a verificação em duas etapas ainda digita o código do aplicativo.
// Só funciona com o envio de e-mail configurado; a senha continua valendo como outro jeito de entrar.

const crypto = require('node:crypto');
const { newToken, loginLimiter } = require('./auth');
const views = require('./views/extras');

const CODE_MINUTES = 5;
const MAX_ATTEMPTS = 5;
const RESEND_MS = 60 * 1000;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// O hash junta o código ao token da tela, que só o navegador de quem pediu conhece.
const codeHash = (token, code) => sha(`${token}:${code}`);
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function registerAcesso(app, ctx) {
  const {
    db, cfg, send, clean, validEmail, mail, messages, sessions, limiter, seatOk, SEAT_MSG, loginBody, startChallenge, needsSetup,
  } = ctx;
  // Pedidos de código: até 5 a cada 15 minutos por IP e e-mail.
  const askLimiter = loginLimiter({ max: 5, ipMax: 30, windowMs: 15 * 60 * 1000 });
  // Último pedido por e-mail (com ou sem conta, para a resposta não mostrar quais e-mails existem).
  const lastAsk = new Map();

  const now = () => cfg.now().getTime();
  const loginPage = (res, extra, status) => send(res, { title: 'Entrar', body: loginBody(extra) }, status);
  const codePage = (res, opts, status = 200) => {
    res.set('Cache-Control', 'no-store');
    send(res, { title: 'Código do e-mail', body: views.emailCodePage(opts) }, status);
  };

  app.post('/entrar/email', async (req, res, next) => {
    try {
      const email = clean(req.body.email, 120).toLowerCase();
      if (!mail.enabled()) return res.redirect(303, '/entrar?senha=1');
      if (!validEmail(email)) return loginPage(res, { error: 'Confira o e-mail.', values: { email } }, 400);
      // "Mandar outro código" volta com o token da tela; ele continua valendo para mostrar a mesma tela.
      const oldToken = String(req.body.token || '').slice(0, 100);
      const sinceLast = now() - (lastAsk.get(email) || 0);
      if (sinceLast < RESEND_MS) {
        const error = `Acabamos de mandar um código para esse e-mail. Espere ${Math.ceil((RESEND_MS - sinceLast) / 1000)} segundos para pedir outro.`;
        return oldToken ? codePage(res, { token: oldToken, email, error }, 429) : loginPage(res, { error, values: { email } }, 429);
      }
      if (askLimiter.blocked(req.ip, email)) {
        return loginPage(res, { error: 'Muitos pedidos de código. Espere alguns minutos ou entre com a senha.', values: { email } }, 429);
      }
      askLimiter.fail(req.ip, email);
      lastAsk.set(email, now());
      if (lastAsk.size > 5000) lastAsk.clear();
      const token = newToken(24);
      const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
      if (user) {
        const code = newCode();
        db.prepare('DELETE FROM login_codes WHERE user_id = ? OR expires_at < ?').run(user.id, now());
        const row = db.prepare(`INSERT INTO login_codes (token_hash, user_id, email, code_hash, expires_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(sha(token), user.id, email, codeHash(token, code), now() + CODE_MINUTES * 60 * 1000, now());
        try {
          await mail.send({ to: user.email, ...messages.loginCode({ name: user.name, code, minutes: CODE_MINUTES }) });
        } catch (err) {
          console.error('Código de acesso não enviado:', err.message);
          db.prepare('DELETE FROM login_codes WHERE id = ?').run(row.lastInsertRowid);
          lastAsk.delete(email);
          return loginPage(res, {
            error: 'Não deu para mandar o e-mail agora. Tente de novo em alguns minutos ou entre com a senha.', values: { email },
          }, 502);
        }
      }
      codePage(res, { token, email, sent: oldToken ? 'Mandamos um código novo. Use o último que chegar.' : null });
    } catch (err) { next(err); }
  });

  app.post('/entrar/email/codigo', (req, res) => {
    const token = String(req.body.token || '').slice(0, 100);
    const email = clean(req.body.email, 120).toLowerCase();
    const code = String(req.body.code || '').replace(/\D/g, '');
    const row = token ? db.prepare('SELECT * FROM login_codes WHERE token_hash = ?').get(sha(token)) : null;
    // A mesma resposta para código errado, vencido ou de e-mail sem conta.
    const wrong = (status = 401) => codePage(res, {
      token, email, error: 'O código não confere ou já venceu. Confira o último e-mail que chegou ou peça um código novo.',
    }, status);
    const key = `email:${row ? row.user_id : token}`;
    if (limiter.blocked(req.ip, key)) {
      if (row) db.prepare('DELETE FROM login_codes WHERE id = ?').run(row.id);
      return loginPage(res, { error: 'Muitas tentativas. Espere alguns minutos e peça um código novo.', values: { email } }, 429);
    }
    if (!row || row.expires_at <= now() || code.length !== 6) {
      limiter.fail(req.ip, key);
      if (row && row.expires_at <= now()) db.prepare('DELETE FROM login_codes WHERE id = ?').run(row.id);
      return wrong();
    }
    if (!sameHash(codeHash(token, code), row.code_hash)) {
      limiter.fail(req.ip, key);
      const attempts = row.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        db.prepare('DELETE FROM login_codes WHERE id = ?').run(row.id);
        return loginPage(res, { error: 'Muitas tentativas com o código errado. Peça um código novo.', values: { email } }, 429);
      }
      db.prepare('UPDATE login_codes SET attempts = ? WHERE id = ?').run(attempts, row.id);
      return wrong();
    }
    // Código certo: vale uma vez só.
    db.prepare('DELETE FROM login_codes WHERE user_id = ?').run(row.user_id);
    const user = db.prepare('SELECT id, email, owner_id, totp_enabled_at FROM users WHERE id = ?').get(row.user_id);
    if (!user) return res.redirect(303, '/entrar');
    // O código chegou no e-mail da conta: isso também confirma o e-mail.
    if (user.email.toLowerCase() === row.email.toLowerCase()) {
      db.prepare(`UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, datetime('now')) WHERE id = ?`).run(user.id);
    }
    if (!seatOk(user)) return loginPage(res, { error: SEAT_MSG }, 403);
    limiter.reset(req.ip, key);
    if (user.totp_enabled_at || needsSetup(user)) return startChallenge(req, res, user);
    sessions.login(res, user.id, req);
    res.redirect(303, '/cotacoes');
  });
}

module.exports = { registerAcesso, CODE_MINUTES };
