'use strict';

// Política de privacidade, termos de uso e exclusão da conta com prazo para desistir.

const { PRIVACY, TERMS, fillLegal } = require('./core/legal');
const { isEmail } = require('./mail/smtp');
const { itemKey } = require('./core/history');
const { spDay, toSqlUtc, sqlToDate } = require('./core/dates');
const views = require('./views/privacidade');

const WAIT_DAYS = 15;
const KEY = 'privacidade';
const day = (d) => spDay(d).split('-').reverse().join('/');

function registerPrivacidade(app, {
  db, cfg, send, needUser, needLogin, adminOnly, notFound, forbidden, clean, logActivity, mail, messages, checkPassword, isAdmin,
}) {
  const read = () => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  };
  /** Já publicada? As páginas e os links só aparecem depois disso. */
  const published = () => { const l = read(); return !!(l && l.published); };

  for (const [path, field, title] of [['/privacidade', 'privacy', 'Política de privacidade'], ['/termos', 'terms', 'Termos de uso']]) {
    app.get(path, (req, res) => {
      const l = read();
      const draft = !(l && l.published);
      if (draft && !(req.user && req.user.isAdmin)) return notFound(req, res);
      const text = l ? l[field] : { privacy: PRIVACY, terms: TERMS }[field];
      send(res, { title, user: req.user, bare: !req.user, body: views.legalPage({ title, text: fillLegal(text, l || {}), draft }) });
    });
  }

  // ---------- Administração ----------

  const adminPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Privacidade e termos', user: req.user,
    body: views.legalAdmin({ values: { privacy: PRIVACY, terms: TERMS, keepDays: 30, ...(read() || {}) }, published: published(), saved: null, ...extra }),
  }, status);
  const OK = { rascunho: 'Rascunho salvo. As páginas ainda não aparecem para ninguém além de você.', publicado: 'Publicado. Os links já aparecem no rodapé e na tela de criar conta.' };
  app.get('/admin/privacidade', needLogin, adminOnly, (req, res) => adminPage(req, res, { saved: OK[req.query.ok] || null }));
  app.post('/admin/privacidade', needLogin, adminOnly, (req, res) => {
    const b = req.body;
    const publish = b.publicar === 'on';
    const values = {
      company: clean(b.company, 120), doc: clean(b.doc, 40), address: clean(b.address, 200), email: clean(b.email, 120).toLowerCase(),
      keepDays: Number(b.keepDays), privacy: clean(b.privacy, 40000) || PRIVACY, terms: clean(b.terms, 40000) || TERMS,
    };
    let error = null;
    if (!Number.isInteger(values.keepDays) || values.keepDays < 1 || values.keepDays > 3650) error = 'Prazo das cópias: use um número de dias, de 1 a 3650.';
    else if (values.email && !isEmail(values.email)) error = 'Confira o e-mail de contato.';
    else if (publish && !(values.company && values.doc && values.email)) error = 'Para publicar, preencha o responsável, o CNPJ ou CPF e o e-mail de contato.';
    if (error) return adminPage(req, res, { values, error, publish }, 400);
    values.published = publish;
    values.date = day(cfg.now());
    db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(values));
    res.redirect(303, `/admin/privacidade?ok=${publish ? 'publicado' : 'rascunho'}`);
  });

  // ---------- Excluir a conta ----------

  const deletionOf = (accountId) => {
    const r = db.prepare('SELECT delete_on FROM account_deletions WHERE account_id = ?').get(accountId);
    return r && r.delete_on ? day(sqlToDate(r.delete_on)) : null;
  };
  const warn = (user, message) => {
    if (!mail.enabled()) return;
    mail.send({ to: user.email, ...message }).catch((err) => console.error('Aviso de exclusão não enviado:', err.message));
  };
  const deletePage = (req, res, extra = {}, status = 200) => {
    if (req.user.owner_id) return forbidden(req, res, 'Só o dono exclui a conta da loja. Para tirar só o seu acesso, peça a ele em Equipe.');
    const team = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ?').get(req.user.id).c;
    send(res, {
      title: 'Excluir a conta', user: req.user,
      body: views.deletePage({ user: req.user, days: WAIT_DAYS, on: deletionOf(req.user.id), team, admin: req.user.isAdmin, ...extra }),
    }, status);
  };
  app.get('/conta/excluir', needUser, (req, res) => deletePage(req, res));
  app.post('/conta/excluir', needUser, (req, res) => {
    const u = req.user;
    if (u.owner_id || u.isAdmin) return deletePage(req, res, {}, 403);
    if (deletionOf(u.id)) return res.redirect(303, '/conta/excluir');
    if (itemKey(req.body.shop, '') !== itemKey(u.shop_name, '')) return deletePage(req, res, { error: 'O nome da loja não confere.' }, 400);
    const bad = checkPassword(req);
    if (bad) return deletePage(req, res, { error: bad.error }, bad.status);
    const at = new Date(cfg.now().getTime() + WAIT_DAYS * 86400000);
    db.prepare('INSERT INTO account_deletions (account_id, delete_on) VALUES (?, ?)').run(u.id, toSqlUtc(at));
    logActivity(db, { user: u, accountId: u.id, storeId: null, action: 'exclusao_pedida', detail: `para ${day(at)}` });
    warn(u, messages.deletionAsked({ name: u.name, shop: u.shop_name, day: day(at) }));
    res.redirect(303, '/conta/excluir');
  });
  app.post('/conta/excluir/desistir', needUser, (req, res) => {
    const u = req.user;
    if (u.owner_id) return deletePage(req, res, {}, 403);
    const r = db.prepare('DELETE FROM account_deletions WHERE account_id = ?').run(u.id);
    if (r.changes) {
      logActivity(db, { user: u, accountId: u.id, storeId: null, action: 'exclusao_cancelada' });
      warn(u, messages.deletionCanceled({ name: u.name, shop: u.shop_name }));
    }
    res.redirect(303, '/conta/dados?ok=ficou');
  });

  /** Apaga as contas cujo prazo terminou, com tudo o que é delas. Devolve quantas. */
  app.purgeAccounts = () => {
    const due = db.prepare(`SELECT u.id, u.name, u.email, u.shop_name, u.owner_id FROM account_deletions d JOIN users u ON u.id = d.account_id
      WHERE u.owner_id IS NULL AND d.delete_on <= ?`)
      .all(toSqlUtc(cfg.now())).filter((u) => !isAdmin(u));
    if (!due.length) return 0;
    // Apaga de verdade no arquivo, em vez de só marcar o espaço como livre.
    const before = db.pragma('secure_delete', { simple: true });
    db.pragma('secure_delete = ON');
    try {
      for (const u of due) {
        db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
        console.log(`Conta ${u.id} excluída a pedido do dono.`);
        warn(u, messages.deletionDone({ name: u.name, shop: u.shop_name }));
      }
      // O arquivo -wal ainda teria as páginas antigas.
      db.pragma('wal_checkpoint(TRUNCATE)');
    } finally { db.pragma(`secure_delete = ${before}`); }
    return due.length;
  };

  return { published, deletionOf };
}

module.exports = { registerPrivacidade };
