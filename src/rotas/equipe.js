'use strict';

// Equipe: convites, papéis e aceite do convite.

const { hashPassword, newToken } = require('../auth');
const { ROLE_LABEL, roleOf } = require('../core/roles');
const { logActivity } = require('../activity');
const { passwordProblem } = require('../core/passwords');

function registerEquipe(app, ctx) {
  const { db, cfg, sessions, ps, accountInfo, send, ownerOnly, baseUrl, needLogin, notFound, v, clean } = ctx;

  // ---------- Equipe (acessos extras) ----------

  const teamPage = (req, res, extra = {}, status = 200) => {
    const members = db.prepare('SELECT id, name, email, role, store_id, created_at, totp_enabled_at FROM users WHERE owner_id = ? ORDER BY id').all(req.user.account_id);
    const invites = db.prepare('SELECT * FROM team_invites WHERE account_id = ? AND expires_at > ? ORDER BY id')
      .all(req.user.account_id, Date.now());
    send(res, {
      title: 'Equipe', user: req.user,
      body: v.teamPage({
        account: accountInfo(req.user.account_id), members, invites, baseUrl: baseUrl(req), shop: req.user.shop_name,
        stores: req.user.allStores, saved: req.query.ok === 'desconectado' ? 'Pronto: a pessoa foi desconectada de todos os aparelhos.' : req.query.ok ? 'Acesso alterado.' : null, ...extra,
      }),
    }, status);
  };

  app.get('/equipe', needLogin, ownerOnly, (req, res) => teamPage(req, res));

  app.post('/equipe/convites', needLogin, ownerOnly, (req, res) => {
    const name = clean(req.body.name, 80);
    const email = clean(req.body.email, 120).toLowerCase();
    const acc = accountInfo(req.user.account_id);
    const pending = db.prepare('SELECT COUNT(*) AS c FROM team_invites WHERE account_id = ? AND expires_at > ?').get(req.user.account_id, Date.now()).c;
    let error = null;
    if (acc.members + pending + 1 >= acc.limits.users) error = acc.limits.users > 1
      ? `O plano ${acc.limits.label} permite até ${acc.limits.users} acessos, contando o seu.`
      : `O plano ${acc.limits.label} tem só o seu acesso. Assine o ${ps().plans.pro.label} para chamar mais pessoas.`;
    else if (!name) error = 'Preencha o nome.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) error = 'Confira o e-mail.';
    else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return teamPage(req, res, { error, values: { name, email } }, 400);
    const role = roleOf(req.body.role);
    const storeId = teamStore(req, req.body.store_id);
    db.prepare('DELETE FROM team_invites WHERE account_id = ? AND email = ?').run(req.user.account_id, email);
    db.prepare('INSERT INTO team_invites (account_id, name, email, token, expires_at, role, store_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.account_id, name, email, newToken(24), Date.now() + cfg.inviteDays * 86400000, role, storeId);
    logActivity(db, { user: req.user, storeId, action: 'equipe_convite', detail: `${name} (${ROLE_LABEL[role]})` });
    res.redirect('/equipe');
  });

  // Loja à qual o acesso fica preso: vazio = todas as lojas.
  const teamStore = (req, raw) => {
    const id = Number(raw);
    return req.user.allStores.some((st) => st.id === id) ? id : null;
  };

  app.post('/equipe/:uid/papel', needLogin, ownerOnly, (req, res) => {
    const m = db.prepare('SELECT id, name, role, store_id FROM users WHERE id = ? AND owner_id = ?').get(Number(req.params.uid), req.user.account_id);
    if (!m) return notFound(req, res);
    const role = roleOf(req.body.role, m.role);
    const storeId = teamStore(req, req.body.store_id);
    db.prepare('UPDATE users SET role = ?, store_id = ? WHERE id = ?').run(role, storeId, m.id);
    if (role !== m.role || storeId !== m.store_id) {
      const where = storeId ? req.user.allStores.find((st) => st.id === storeId).name : 'todas as lojas';
      logActivity(db, { user: req.user, storeId, action: 'equipe_papel', detail: `${m.name}: ${ROLE_LABEL[role]}, ${where}` });
    }
    res.redirect(303, '/equipe?ok=1');
  });

  app.post('/equipe/convites/:iid/cancelar', needLogin, ownerOnly, (req, res) => {
    db.prepare('DELETE FROM team_invites WHERE id = ? AND account_id = ?').run(Number(req.params.iid), req.user.account_id);
    res.redirect('/equipe');
  });

  app.post('/equipe/:uid/remover', needLogin, ownerOnly, (req, res) => {
    const m = db.prepare('SELECT id, name FROM users WHERE id = ? AND owner_id = ?').get(Number(req.params.uid), req.user.account_id);
    if (m) {
      db.prepare('DELETE FROM users WHERE id = ?').run(m.id);
      logActivity(db, { user: req.user, storeId: null, action: 'equipe_removido', detail: m.name });
    }
    res.redirect('/equipe');
  });

  // Quem recebeu o convite cria a própria senha. Sem login.
  const inviteByToken = (token) => db.prepare(`SELECT t.*, o.shop_name FROM team_invites t JOIN users o ON o.id = t.account_id
    WHERE t.token = ? AND t.expires_at > ?`).get(String(token || ''), Date.now());

  app.get('/convite/:token', (req, res) => {
    const inv = inviteByToken(req.params.token);
    if (!inv) return notFound(req, res);
    send(res, { title: 'Entrar na equipe', body: v.joinPage({ invite: inv }) });
  });

  app.post('/convite/:token', (req, res) => {
    const inv = inviteByToken(req.params.token);
    if (!inv) return notFound(req, res);
    const name = clean(req.body.name, 80) || inv.name;
    const password = String(req.body.password || '');
    const acc = accountInfo(inv.account_id);
    let error = passwordProblem(password, [inv.email, name, inv.shop_name]);
    if (!error) {
      if (acc.members + 1 >= acc.limits.users) error = 'A loja não tem mais acessos livres no plano atual. Fale com quem mandou o convite.';
      else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(inv.email)) error = 'Já existe uma conta com esse e-mail.';
    }
    if (error) return send(res, { title: 'Entrar na equipe', body: v.joinPage({ invite: inv, error, name }) }, 400);
    const uid = db.transaction(() => {
      // O dono da loja mandou o convite para este e-mail: conta como confirmado.
      const r = db.prepare(`INSERT INTO users (name, shop_name, email, password_hash, owner_id, email_confirmed_at, role, store_id)
        VALUES (?, ?, ?, ?, ?, datetime('now'), ?, ?)`).run(name, inv.shop_name, inv.email, hashPassword(password), inv.account_id,
        roleOf(inv.role), inv.store_id || null);
      db.prepare('DELETE FROM team_invites WHERE id = ?').run(inv.id);
      return r.lastInsertRowid;
    })();
    sessions.login(res, uid, req);
    res.redirect('/cotacoes');
  });
}

module.exports = { registerEquipe };
