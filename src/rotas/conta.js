'use strict';

// Entrar, criar conta, confirmar e trocar o e-mail, senha e Meus dados.
// O que é registrado depois deste arquivo só existe na hora do pedido: por isso aparece como ctx.nome.

const { hashPassword, verifyPassword, verifyLogin, newToken } = require('../auth');
const { messages } = require('../mail');
const { logActivity } = require('../activity');
const { itemKey } = require('../core/history');
const { passwordProblem } = require('../core/passwords');

function registerConta(app, ctx) {
  const {
    db, cfg, HOUR, sessions, limiter, mail, resetLimiter, signupLimiter, wrap, seatOk, send, SEAT_MSG, baseUrl, mustConfirm, needUser,
    needLogin, hashToken, tokens, sendConfirmation, validEmail, v, clean,
  } = ctx;

  // ---------- Conta ----------

  // Tela de entrar. Com o envio de e-mail ligado, o normal é receber um código por e-mail (como no RG Notas);
  // a senha continua valendo em "Entrar com senha", para ninguém ficar sem entrar se o e-mail falhar.
  const loginBody = ({ password = false, ...extra } = {}) => v.authPage({
    mode: 'entrar', allowSignup: cfg.allowSignup, mailOn: mail.enabled(), emailCode: !password && mail.enabled(), ...extra,
  });

  app.get('/entrar', (req, res) => {
    if (req.user) return res.redirect('/cotacoes');
    send(res, {
      title: 'Entrar',
      flash: req.query.ok === 'senha' ? 'Senha nova salva. Entre com ela e com o código do aplicativo autenticador.' : null,
      body: loginBody({ password: req.query.senha === '1' || req.query.ok === 'senha', error: req.seatBlocked ? SEAT_MSG : null }),
    });
  });

  app.post('/entrar', (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    const fail = (msg, status) => send(res, {
      title: 'Entrar', body: loginBody({ password: true, error: msg, values: { email } }),
    }, status);
    if (limiter.blocked(req.ip, email)) return fail('Muitas tentativas. Espere alguns minutos e tente de novo.', 429);
    const user = db.prepare('SELECT id, email, owner_id, password_hash, totp_enabled_at FROM users WHERE email = ?').get(email);
    if (!verifyLogin(password, user && user.password_hash)) {
      limiter.fail(req.ip, email);
      return fail('E-mail ou senha não conferem.', 401);
    }
    if (!seatOk(user)) return fail(SEAT_MSG, 403);
    limiter.reset(req.ip, email);
    // Com a verificação em duas etapas ligada (ou obrigatória para quem administra), a senha certa ainda não entra:
    // falta o código do aplicativo.
    if (user.totp_enabled_at || ctx.extras.needsSetup(user)) return ctx.extras.startChallenge(req, res, user);
    sessions.login(res, user.id, req);
    res.redirect('/cotacoes');
  });

  app.get('/cadastro', (req, res) => {
    if (!cfg.allowSignup) return res.redirect('/entrar');
    send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', legal: ctx.privacy.published() }) });
  });

  app.post('/cadastro', wrap(async (req, res) => {
    if (!cfg.allowSignup) return res.redirect('/entrar');
    const values = {
      name: clean(req.body.name, 80), shop_name: clean(req.body.shop_name, 80), email: clean(req.body.email, 120).toLowerCase(),
    };
    const password = String(req.body.password || '');
    let error = null;
    if (!values.name || !values.shop_name) error = 'Preencha seu nome e o nome da loja.';
    else if (!validEmail(values.email)) error = 'Confira o e-mail.';
    else error = passwordProblem(password, [values.email, values.name, values.shop_name]);
    if (!error && db.prepare('SELECT 1 FROM users WHERE email = ?').get(values.email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error, values, legal: ctx.privacy.published() }) }, 400);
    if (signupLimiter.blocked(req.ip, values.email)) {
      return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error: 'Muitas contas criadas deste lugar. Espere uma hora e tente de novo.', values }) }, 429);
    }
    signupLimiter.fail(req.ip, values.email);
    const r = db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)')
      .run(values.name, values.shop_name, values.email, hashPassword(password));
    if (ctx.privacy.published()) db.prepare('INSERT INTO terms_acceptances (user_id) VALUES (?)').run(r.lastInsertRowid);
    sessions.login(res, r.lastInsertRowid, req);
    if (!mail.enabled()) return res.redirect('/cotacoes');
    try {
      await sendConfirmation(req, { id: r.lastInsertRowid, ...values });
      res.redirect('/confirmar-email');
    } catch (err) {
      console.error(err);
      res.redirect('/confirmar-email?falhou=1');
    }
  }));

  // ---------- Confirmação de e-mail ----------

  const confirmPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Confirme seu e-mail', user: req.user, bare: true,
    body: v.confirmEmailPage({ email: req.user.email, ...extra }),
  }, status);
  const CONFIRM_MSG = {
    enviado: 'Mandamos um link novo. Confira a caixa de entrada e o spam.',
    trocado: 'E-mail trocado. Mandamos o link para o endereço novo.',
  };

  app.get('/confirmar-email', needUser, (req, res) => {
    if (!mustConfirm(req.user)) return res.redirect('/cotacoes');
    confirmPage(req, res, {
      sent: CONFIRM_MSG[req.query.ok] || null,
      error: req.query.falhou ? 'Não deu para mandar o e-mail agora. Tente mandar de novo em alguns minutos.' : null,
    });
  });

  app.post('/confirmar-email/reenviar', needUser, wrap(async (req, res) => {
    if (!mustConfirm(req.user)) return res.redirect('/cotacoes');
    const wait = 60 * 1000 - (cfg.now().getTime() - tokens.lastSent(req.user.id, 'confirmar'));
    if (wait > 0) return confirmPage(req, res, { error: `Acabamos de mandar. Espere ${Math.ceil(wait / 1000)} segundos para pedir outro.` }, 429);
    try {
      await sendConfirmation(req, req.user);
      res.redirect(303, '/confirmar-email?ok=enviado');
    } catch (err) {
      console.error(err);
      res.redirect(303, '/confirmar-email?falhou=1');
    }
  }));

  // Quem digitou o e-mail errado no cadastro corrige aqui.
  app.post('/confirmar-email/trocar', needUser, wrap(async (req, res) => {
    if (!mustConfirm(req.user)) return res.redirect('/cotacoes');
    const email = clean(req.body.email, 120).toLowerCase();
    let error = null;
    if (!validEmail(email)) error = 'Confira o e-mail.';
    else if (email !== req.user.email.toLowerCase() && db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return confirmPage(req, res, { error, newEmail: email }, 400);
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, req.user.id);
    try {
      await sendConfirmation(req, { ...req.user, email });
      res.redirect(303, '/confirmar-email?ok=trocado');
    } catch (err) {
      console.error(err);
      res.redirect(303, '/confirmar-email?falhou=1');
    }
  }));

  // O link do e-mail. Funciona mesmo sem estar logado (pode abrir no celular).
  app.get('/email/confirmar/:token', (req, res) => {
    const row = tokens.find(req.params.token, 'confirmar');
    const user = row && db.prepare('SELECT id, email FROM users WHERE id = ?').get(row.user_id);
    const ok = !!user && user.email.toLowerCase() === row.email.toLowerCase();
    if (ok) {
      db.prepare(`UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, datetime('now')) WHERE id = ?`).run(user.id);
      db.prepare(`DELETE FROM email_tokens WHERE user_id = ? AND kind = 'confirmar'`).run(user.id);
    }
    send(res, { title: ok ? 'E-mail confirmado' : 'Link vencido', bare: true, body: v.confirmDonePage({ ok, loggedIn: !!req.user }) }, ok ? 200 : 410);
  });

  // ---------- Esqueci minha senha ----------

  const forgotPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Esqueci minha senha', body: v.forgotPage({ mailOn: mail.enabled(), ...extra }),
  }, status);

  app.get('/esqueci-senha', (req, res) => forgotPage(req, res));

  app.post('/esqueci-senha', wrap(async (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    if (!mail.enabled()) return forgotPage(req, res, { email }, 503);
    if (!validEmail(email)) return forgotPage(req, res, { email, error: 'Confira o e-mail.' }, 400);
    if (resetLimiter.blocked(req.ip, email)) return forgotPage(req, res, { email, error: 'Muitos pedidos. Espere alguns minutos e tente de novo.' }, 429);
    resetLimiter.fail(req.ip, email);
    const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
    if (user) {
      const token = tokens.create(user.id, 'senha', user.email, HOUR);
      const link = `${baseUrl(req)}/nova-senha/${token}`;
      try {
        await mail.send({ to: user.email, ...messages.reset({ name: user.name, email: user.email, link }) });
      } catch (err) {
        console.error(err);
        return forgotPage(req, res, { email, error: 'Não deu para mandar o e-mail agora. Tente de novo em alguns minutos.' }, 502);
      }
    }
    // A resposta é a mesma com ou sem conta, para ninguém descobrir quais e-mails estão cadastrados.
    forgotPage(req, res, { sent: email });
  }));

  const resetRow = (token) => {
    const row = tokens.find(token, 'senha');
    const user = row && db.prepare('SELECT id, name, email, owner_id, totp_enabled_at FROM users WHERE id = ?').get(row.user_id);
    return user ? { row, user } : null;
  };

  app.get('/nova-senha/:token', (req, res) => {
    const r = resetRow(req.params.token);
    send(res, { title: 'Nova senha', body: v.resetPage({ valid: !!r, email: r && r.user.email }) }, r ? 200 : 410);
  });

  app.post('/nova-senha/:token', (req, res) => {
    const r = resetRow(req.params.token);
    if (!r) return send(res, { title: 'Nova senha', body: v.resetPage({ valid: false }) }, 410);
    const password = String(req.body.password || '');
    let error = passwordProblem(password, [r.user.email, r.user.name, r.user.shop_name]);
    if (!error && password !== String(req.body.password2 || '')) error = 'As duas senhas não são iguais.';
    if (error) return send(res, { title: 'Nova senha', body: v.resetPage({ valid: true, email: r.user.email, error }) }, 400);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), r.user.id);
      // Link que chegou por e-mail também prova que o e-mail é dela.
      if (r.row.email && r.row.email.toLowerCase() === r.user.email.toLowerCase()) {
        db.prepare(`UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, datetime('now')) WHERE id = ?`).run(r.user.id);
      }
      // Sai de todos os aparelhos onde a senha antiga estava logada.
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.user.id);
      db.prepare(`DELETE FROM email_tokens WHERE user_id = ? AND kind = 'senha'`).run(r.user.id);
    })();
    resetLimiter.reset(req.ip, r.user.email);
    limiter.reset(req.ip, r.user.email);
    if (!seatOk(r.user)) return res.redirect('/entrar');
    // O link de nova senha não pula a verificação em duas etapas.
    if (r.user.totp_enabled_at || ctx.extras.needsSetup(r.user)) return res.redirect('/entrar?ok=senha');
    sessions.login(res, r.user.id, req);
    res.redirect('/cotacoes?ok=senha');
  });

  // Trocar a senha estando logado. Desconecta os outros aparelhos e avisa por e-mail.
  const passwordPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Trocar senha', user: req.user, body: v.passwordPage({ mailOn: mail.enabled(), ...extra }),
  }, status);

  app.get('/conta/seguranca/senha', needLogin, (req, res) => passwordPage(req, res));

  app.post('/conta/seguranca/senha', needLogin, (req, res) => {
    const key = `senha:${req.user.id}`;
    if (limiter.blocked(req.ip, key)) return passwordPage(req, res, { error: 'Muitas tentativas. Espere alguns minutos e tente de novo.' }, 429);
    const password = String(req.body.password || '');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!verifyPassword(String(req.body.current || ''), row.password_hash)) {
      limiter.fail(req.ip, key);
      return passwordPage(req, res, { error: 'A senha atual não confere.' }, 400);
    }
    let error = passwordProblem(password, [req.user.email, req.user.name, req.user.shop_name], { nova: true });
    if (!error) {
      if (password !== String(req.body.password2 || '')) error = 'As duas senhas novas não são iguais.';
      else if (password === String(req.body.current)) error = 'A senha nova precisa ser diferente da atual.';
    }
    if (error) return passwordPage(req, res, { error }, 400);
    limiter.reset(req.ip, key);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), req.user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.sessionId);
      // Um link de nova senha pedido antes não vale mais.
      db.prepare("DELETE FROM email_tokens WHERE user_id = ? AND kind = 'senha'").run(req.user.id);
    })();
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'senha_trocada' });
    if (mail.enabled()) {
      mail.send({ to: req.user.email, ...messages.passwordChanged({ name: req.user.name }) })
        .catch((err) => console.error('Aviso de senha trocada não enviado:', err.message));
    }
    res.redirect(303, '/conta?ok=senha');
  });

  // ---------- Meus dados: nome, nome da loja e e-mail ----------

  /** Confere a senha de quem está logado, com o limite de tentativas. Devolve { error, status } ou null se está certa. */
  const checkPassword = (req) => {
    const key = `senha:${req.user.id}`;
    if (limiter.blocked(req.ip, key)) return { error: 'Muitas tentativas. Espere alguns minutos e tente de novo.', status: 429 };
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (verifyPassword(String(req.body.current || ''), row.password_hash)) return null;
    limiter.fail(req.ip, key);
    return { error: 'A senha não confere.', status: 400 };
  };

  const profilePage = (req, res, extra = {}, status = 200) => {
    const waiting = db.prepare('SELECT email FROM email_changes WHERE user_id = ? AND expires_at > ?').get(req.user.id, cfg.now().getTime());
    send(res, { title: 'Meus dados', user: req.user, body: v.profilePage({ user: req.user, mailOn: mail.enabled(), waiting: waiting ? waiting.email : null, ...extra }) }, status);
  };
  const PROFILE_OK = {
    dados: 'Dados salvos.', email: 'E-mail trocado. Use o novo para entrar.',
    ficou: 'A exclusão foi cancelada. Sua conta continua como antes.',
    enviado: 'Mandamos um link para o e-mail novo. A troca vale depois que você abrir o link.',
  };
  const emailTaken = (email) => !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
  const applyEmail = (user, email, confirmed) => {
    db.transaction(() => {
      db.prepare(`UPDATE users SET email = ?, email_confirmed_at = ${confirmed ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(email, user.id);
      // Códigos e links mandados para o e-mail antigo deixam de valer.
      for (const t of ['email_changes', 'email_tokens', 'login_codes']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(user.id);
    })();
    logActivity(db, { user, accountId: user.owner_id || user.id, storeId: null, action: 'email_trocado' });
    if (mail.enabled()) {
      mail.send({ to: user.email, ...messages.emailChanged({ name: user.name, email }) })
        .catch((err) => console.error('Aviso de e-mail trocado não enviado:', err.message));
    }
  };

  app.get('/conta/dados', needLogin, (req, res) => profilePage(req, res, { saved: PROFILE_OK[req.query.ok] || null }));

  app.post('/conta/dados', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    const shop = req.user.owner_id ? null : clean(req.body.shop_name, 80);
    if (!name || shop === '') return profilePage(req, res, { error: 'Preencha o nome.' }, 400);
    // Alguns registros mostram e conferem o nome de quem anotou: duas pessoas da mesma conta não podem ter o mesmo.
    const twin = db.prepare('SELECT name FROM users WHERE COALESCE(owner_id, id) = ? AND id != ?').all(req.user.account_id, req.user.id)
      .some((u) => itemKey(u.name, '') === itemKey(name, ''));
    if (twin) return profilePage(req, res, { error: 'Já existe outra pessoa com esse nome na equipe. Use o sobrenome para diferenciar.' }, 400);
    if (shop) db.prepare('UPDATE users SET name = ?, shop_name = ? WHERE id = ?').run(name, shop, req.user.id);
    else db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
    logActivity(db, { user: { ...req.user, name }, accountId: req.user.account_id, storeId: null, action: 'dados_pessoais' });
    res.redirect(303, '/conta/dados?ok=dados');
  });

  app.post('/conta/dados/email', needLogin, wrap(async (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const fail = (error, status = 400) => profilePage(req, res, { error, newEmail: email }, status);
    const bad = checkPassword(req);
    if (bad) return fail(bad.error, bad.status);
    if (!validEmail(email)) return fail('Confira o e-mail novo.');
    if (email === req.user.email.toLowerCase()) return fail('Esse já é o seu e-mail.');
    if (emailTaken(email)) return fail('Já existe uma conta com esse e-mail.');
    // Quem administra pelo e-mail perderia a tela Admin sem perceber.
    if (cfg.adminEmails.includes(req.user.email.toLowerCase()) && !cfg.adminEmails.includes(email)) {
      return fail('Este e-mail dá acesso à administração. Antes, ponha o e-mail novo em ADMIN_EMAILS no servidor.');
    }
    if (!mail.enabled()) {
      // Sem envio de e-mail não dá para provar de quem é o endereço, então ele não pode dar acesso à administração.
      if (cfg.adminEmails.includes(email)) return fail('Esse e-mail é de quem administra o sistema.', 403);
      applyEmail(req.user, email, false);
      return res.redirect(303, '/conta/dados?ok=email');
    }
    if (resetLimiter.blocked(req.ip, `trocar:${req.user.id}`)) return fail('Muitos pedidos. Espere alguns minutos e tente de novo.', 429);
    resetLimiter.fail(req.ip, `trocar:${req.user.id}`);
    const token = newToken(24);
    db.prepare('INSERT OR REPLACE INTO email_changes (user_id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)')
      .run(req.user.id, email, hashToken(token), cfg.now().getTime() + 24 * HOUR);
    try {
      await mail.send({ to: email, ...messages.changeEmail({ name: req.user.name, link: `${baseUrl(req)}/email/trocar/${token}` }) });
    } catch (err) {
      console.error('Troca de e-mail:', err.message);
      db.prepare('DELETE FROM email_changes WHERE user_id = ?').run(req.user.id);
      return fail('Não deu para mandar o e-mail agora. Tente de novo em alguns minutos.', 502);
    }
    res.redirect(303, '/conta/dados?ok=enviado');
  }));

  app.get('/email/trocar/:token', (req, res) => {
    const change = db.prepare('SELECT * FROM email_changes WHERE token_hash = ? AND expires_at > ?').get(hashToken(req.params.token), cfg.now().getTime());
    const user = change && db.prepare('SELECT id, name, email, owner_id FROM users WHERE id = ?').get(change.user_id);
    const ok = !!user && !emailTaken(change.email);
    if (ok) applyEmail(user, change.email, true);
    send(res, { title: ok ? 'E-mail trocado' : 'Link vencido', bare: true, body: v.confirmDonePage({ ok, loggedIn: !!req.user }) }, ok ? 200 : 410);
  });

  app.post('/sair', (req, res) => {
    sessions.logout(req, res);
    res.redirect('/entrar');
  });

  return { loginBody, checkPassword };
}

module.exports = { registerConta };
