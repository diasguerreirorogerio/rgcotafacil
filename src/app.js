'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { hashPassword, verifyPassword, newToken, sessionStore, loginLimiter } = require('./auth');
const { quoteRepo } = require('./repo');
const { compare } = require('./core/comparison');
const { priceAlerts, productSummary, supplierStats } = require('./core/history');
const { recordQuoteHistory, clearQuoteHistory, lastPaidFor, historyRows } = require('./history');
const {
  defaultPlans, monthKey, canCreateQuote, seatAllowed, shouldRenew, daysLeft, fromSql,
} = require('./core/plans');
const { billingService, BillingUnavailable } = require('./billing/service');
const { settingsStore } = require('./settings');
const { keyFor } = require('./core/secret');
const { parseMoney, parseQty, UNITS } = require('./core/money');
const { mailer, messages } = require('./mail');
const { isEmail } = require('./mail/smtp');
const { rememberProducts, listProducts } = require('./products');
const { itemKey } = require('./core/history');
const { parsePastedList } = require('./core/import');
const { toCsv, csvMoney, csvNumber, fileName } = require('./core/csv');
const { savingsSummary } = require('./core/savings');
const {
  spLocalToDate, toSqlUtc, sqlToDate, sqlToSpInput, spDeadlineText, spMonth, shiftMonth, spMonthRange, spDay, isMonth,
} = require('./core/dates');
const { page } = require('./views/layout');
const v = require('./views/pages');

const clean = (s, max) => String(s ?? '').trim().slice(0, max);

function createApp(db, config = {}) {
  const cfg = {
    allowSignup: config.allowSignup ?? true,
    publicUrl: (config.publicUrl || '').replace(/\/+$/, ''),
    cookieSecure: config.cookieSecure ?? false,
    sessionDays: config.sessionDays ?? 30,
    trustProxy: config.trustProxy ?? false,
    now: config.now || (() => new Date()),
    inviteDays: config.inviteDays ?? 7,
    // Quem entra na área de administração. Vazio: o primeiro dono de conta cadastrado.
    adminEmails: (config.adminEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean),
    // Intervalo mínimo entre consultas à Efí feitas pela tela do Pix.
    pixCheckMs: config.pixCheckMs ?? 10000,
  };
  const HOUR = 60 * 60 * 1000;
  const app = express();
  const sessions = sessionStore(db, { days: cfg.sessionDays, secure: cfg.cookieSecure });
  const limiter = loginLimiter();
  const repo = quoteRepo(db);
  // Planos e cobrança: o que foi salvo na área de administração vale mais que o .env.
  const settings = settingsStore(db, {
    key: config.secretKey || keyFor({}),
    defaults: {
      plans: config.plans || defaultPlans(),
      plansEnabled: config.plansEnabled ?? true,
      renewWindowDays: config.renewWindowDays ?? 5,
      chargeMinutes: config.chargeMinutes ?? 60,
    },
    envProvider: config.billingProvider || null,
    efiTransport: config.efiTransport,
    envMail: config.mail || null,
  });
  // E-mails do sistema (nova senha e confirmação de e-mail). Sem configuração, ficam desligados.
  const mail = mailer({ config: () => settings.mailConfig(), transport: config.mailTransport || null });
  const resetLimiter = loginLimiter({ max: 5, windowMs: 15 * 60 * 1000 });
  const ps = () => settings.planSettings();
  const billing = billingService(db, {
    provider: () => settings.provider(), plans: () => ps().plans, now: cfg.now, chargeMinutes: () => ps().chargeMinutes,
    checkGapMs: cfg.pixCheckMs,
  });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // Situação do plano da loja de quem está logado.
  const UNLIMITED = { id: 'livre', label: 'Sem limites', quotesPerMonth: null, users: Infinity, priceCents: 0 };
  const accountInfo = (accountId) => {
    const conf = ps();
    const sub = billing.subOf(accountId);
    const planId = billing.planOf(accountId);
    const limits = conf.plansEnabled ? conf.plans[planId] : UNLIMITED;
    const used = (db.prepare('SELECT quotes_created FROM usage WHERE account_id = ? AND month = ?')
      .get(accountId, monthKey(cfg.now())) || {}).quotes_created || 0;
    const members = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ?').get(accountId).c;
    return {
      planId, limits, sub, used, members, plansEnabled: conf.plansEnabled, proLabel: conf.plans.pro.label,
      daysLeft: daysLeft(sub, cfg.now()),
      renew: conf.plansEnabled && shouldRenew(sub, cfg.now(), conf.renewWindowDays),
      canCreate: canCreateQuote(limits, used),
    };
  };
  const memberIndex = (user) => db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ? AND id < ?').get(user.owner_id, user.id).c;
  const seatOk = (user) => !user.owner_id || seatAllowed(accountInfo(user.owner_id).limits, memberIndex(user));

  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });
  // Aviso de Pix pago, enviado pela Efí. Fica antes da checagem de origem porque vem de fora.
  // A URL cadastrada na Efí leva ?hmac=...&ignorar= ; a rota /pix cobre o caso de cadastrar sem o ignorar.
  const webhook = wrap(async (req, res) => {
    const provider = billing.provider;
    if (!provider || typeof provider.verifyWebhook !== 'function') return res.status(404).send('');
    if (!provider.verifyWebhook({ query: req.query, ip: req.ip, headers: req.headers })) return res.status(403).send('');
    await billing.handleWebhook(provider.parseWebhook(req.body));
    res.status(200).send('200');
  });
  app.post(['/cobranca/efi', '/cobranca/efi/pix'], express.json({ limit: '100kb' }), webhook);

  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: true, limit: '200kb', parameterLimit: 5000 }));

  // Bloqueia envio de formulário vindo de outro site.
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const origin = req.get('origin');
    if (origin && origin !== 'null') {
      try {
        if (new URL(origin).host !== req.get('host')) return res.status(403).send('Origem não permitida.');
      } catch { return res.status(403).send('Origem não permitida.'); }
    }
    next();
  });
  app.use(sessions.middleware);
  // Acesso extra de uma loja que voltou ao plano Grátis fica bloqueado até a loja assinar de novo.
  app.use((req, res, next) => {
    if (req.user && !seatOk(req.user)) { req.user = null; req.seatBlocked = true; }
    if (req.user) req.user.isAdmin = isAdmin(req.user);
    next();
  });

  function isAdmin(user) {
    if (!user || user.owner_id) return false;
    if (cfg.adminEmails.length) return cfg.adminEmails.includes(String(user.email).toLowerCase());
    const first = db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id LIMIT 1').get();
    return !!first && first.id === user.id;
  }

  const send = (res, opts, status = 200) => res.status(status).type('html').send(String(page({ path: res.req.originalUrl, ...opts })));
  const ownerOnly = (req, res, next) => (req.user.owner_id ? res.redirect('/planos') : next());
  const SEAT_MSG = 'O plano da loja não inclui mais este acesso. Peça para o dono da conta assinar um plano com mais acessos.';
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
  const today = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  // Com o e-mail ligado, conta nova só usa o sistema depois de confirmar o e-mail. Quem administra não fica preso.
  const mustConfirm = (user) => !!user && !user.email_confirmed_at && !user.isAdmin && mail.enabled();
  const needUser = (req, res, next) => (req.user ? next() : res.redirect('/entrar'));
  const needLogin = (req, res, next) => {
    if (!req.user) return res.redirect('/entrar');
    if (mustConfirm(req.user)) return res.redirect('/confirmar-email');
    next();
  };

  // Links de uso único mandados por e-mail (ou gerados pelo admin). No banco fica só o hash.
  const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  const tokens = {
    create(userId, kind, email, ttlMs) {
      const now = cfg.now().getTime();
      db.prepare('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?').run(userId, kind);
      const token = newToken(24);
      db.prepare('INSERT INTO email_tokens (user_id, kind, token_hash, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, kind, hashToken(token), email || '', now + ttlMs, now);
      return token;
    },
    find(token, kind) {
      return db.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND kind = ? AND expires_at > ?')
        .get(hashToken(token), kind, cfg.now().getTime()) || null;
    },
    lastSent(userId, kind) {
      const r = db.prepare('SELECT MAX(created_at) AS t FROM email_tokens WHERE user_id = ? AND kind = ?').get(userId, kind);
      return r && r.t ? r.t : 0;
    },
  };
  const sendConfirmation = async (req, user) => {
    const token = tokens.create(user.id, 'confirmar', user.email, 3 * 24 * HOUR);
    const link = `${baseUrl(req)}/email/confirmar/${token}`;
    await mail.send({ to: user.email, ...messages.confirm({ name: user.name, shop: user.shop_name, link }) });
  };
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && isEmail(e);
  const notFound = (req, res) => send(res, { title: 'Não encontrado', user: req.user, body: v.notFound() }, 404);

  app.get('/saude', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.redirect(req.user ? '/cotacoes' : '/entrar'));

  // ---------- Conta ----------

  app.get('/entrar', (req, res) => {
    if (req.user) return res.redirect('/cotacoes');
    send(res, {
      title: 'Entrar',
      body: v.authPage({ mode: 'entrar', allowSignup: cfg.allowSignup, error: req.seatBlocked ? SEAT_MSG : null }),
    });
  });

  app.post('/entrar', (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    const fail = (msg, status) => send(res, {
      title: 'Entrar', body: v.authPage({ mode: 'entrar', error: msg, values: { email }, allowSignup: cfg.allowSignup }),
    }, status);
    if (limiter.blocked(req.ip, email)) return fail('Muitas tentativas. Espere alguns minutos e tente de novo.', 429);
    const user = db.prepare('SELECT id, owner_id, password_hash FROM users WHERE email = ?').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      limiter.fail(req.ip, email);
      return fail('E-mail ou senha não conferem.', 401);
    }
    if (!seatOk(user)) return fail(SEAT_MSG, 403);
    limiter.reset(req.ip, email);
    sessions.login(res, user.id);
    res.redirect('/cotacoes');
  });

  app.get('/cadastro', (req, res) => {
    if (!cfg.allowSignup) return res.redirect('/entrar');
    send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro' }) });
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
    else if (password.length < 8) error = 'A senha precisa ter pelo menos 8 caracteres.';
    else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(values.email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error, values }) }, 400);
    const r = db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)')
      .run(values.name, values.shop_name, values.email, hashPassword(password));
    sessions.login(res, r.lastInsertRowid);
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
    const user = row && db.prepare('SELECT id, name, email, owner_id FROM users WHERE id = ?').get(row.user_id);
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
    let error = null;
    if (password.length < 8) error = 'A senha precisa ter pelo menos 8 caracteres.';
    else if (password !== String(req.body.password2 || '')) error = 'As duas senhas não são iguais.';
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
    sessions.login(res, r.user.id);
    res.redirect('/cotacoes?ok=senha');
  });

  app.post('/sair', (req, res) => {
    sessions.logout(req, res);
    res.redirect('/entrar');
  });

  // ---------- Cotações ----------

  app.get('/cotacoes', needLogin, (req, res) => {
    const quotes = db.prepare(`SELECT q.*,
        (SELECT COUNT(*) FROM items i WHERE i.quote_id = q.id) AS item_count,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id) AS invited,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL) AS responded
      FROM quotes q WHERE q.user_id = ? ORDER BY q.id DESC`).all(req.user.account_id);
    send(res, {
      title: 'Cotações', user: req.user, flash: req.query.ok === 'senha' ? 'Senha nova salva.' : null,
      body: v.quotesList({ quotes, account: accountInfo(req.user.account_id) }),
    });
  });

  // Conta e cria na mesma transação, para duas abas não passarem do limite juntas.
  // fill(id) roda dentro da transação, para copiar itens e fornecedores. Devolve o id, ou null no limite do plano.
  const createQuote = (accountId, title, fill) => db.transaction(() => {
    if (!accountInfo(accountId).canCreate) return null;
    const r = db.prepare('INSERT INTO quotes (user_id, title) VALUES (?, ?)').run(accountId, title);
    db.prepare(`INSERT INTO usage (account_id, month, quotes_created) VALUES (?, ?, 1)
      ON CONFLICT(account_id, month) DO UPDATE SET quotes_created = quotes_created + 1`).run(accountId, monthKey(cfg.now()));
    if (fill) fill(r.lastInsertRowid);
    return r.lastInsertRowid;
  })();

  app.post('/cotacoes', needLogin, (req, res) => {
    const id = createQuote(req.user.account_id, clean(req.body.title, 100) || 'Cotação sem nome');
    if (!id) return res.redirect('/planos?motivo=limite');
    res.redirect(`/cotacoes/${id}`);
  });

  // Carrega a cotação do usuário logado em req.data (ou 404).
  const loadQuote = (req, res, next) => {
    const id = Number(req.params.id);
    const data = Number.isInteger(id) ? repo.load(id, req.user.account_id) : null;
    if (!data) return notFound(req, res);
    req.data = data;
    next();
  };
  const back = (req, res, suffix = '') => res.redirect(`/cotacoes/${req.data.quote.id}${suffix}`);
  const cmpOf = (data) => compare(data.items, data.offers, data.picks);
  // Avisos que voltam para a tela da cotação depois de uma ação (?ok=... ou ?erro=...).
  const QUOTE_OK = {
    repetida: 'Cotação nova criada com a mesma lista. Confira e mande os convites.',
    importados: (n) => (n === 1 ? '1 item adicionado da lista colada.' : `${n} itens adicionados da lista colada.`),
    adicionados: (n) => (n === 1 ? '1 produto adicionado da sua lista.' : `${n} produtos adicionados da sua lista.`),
    prazo: 'Prazo salvo. Ele aparece no convite e no link de cada fornecedor.',
    semprazo: 'Prazo tirado. Os links aceitam respostas enquanto a cotação estiver aberta.',
  };
  const QUOTE_ERR = {
    prazo: 'Confira a data e a hora do prazo. Ela precisa ser no futuro.',
    lista: 'Não achamos nenhum produto no texto colado. Ponha um produto por linha.',
    nada: 'Marque pelo menos um produto da lista.',
  };
  const quotePage = (req, res, tab, body) => {
    const cmp = cmpOf(req.data);
    const okMsg = QUOTE_OK[req.query.ok];
    const flash = typeof okMsg === 'function' ? okMsg(Number(req.query.n) || 0) : okMsg || null;
    const error = QUOTE_ERR[req.query.erro] || null;
    send(res, {
      title: req.data.quote.title, user: req.user, flash,
      body: [v.quoteHeader(req.data, cmp, tab, { now: cfg.now() }), error ? v.errorBox(error) : '', body(cmp)],
    });
  };
  const deadlinePassed = (quote) => !!quote.deadline_at && sqlToDate(quote.deadline_at) <= cfg.now();

  app.get('/cotacoes/:id', needLogin, loadQuote, (req, res) => {
    const book = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY name').all(req.user.account_id);
    const inQuote = new Set(req.data.items.map((it) => itemKey(it.name, it.unit)));
    const products = listProducts(db, req.user.account_id).filter((p) => !inQuote.has(p.item_key));
    quotePage(req, res, 'lista', () => v.quoteEdit(req.data, {
      baseUrl: baseUrl(req), book, shop: req.user.shop_name, products,
      deadline: { input: sqlToSpInput(req.data.quote.deadline_at), text: spDeadlineText(req.data.quote.deadline_at), passed: deadlinePassed(req.data.quote) },
    }));
  });

  // Prazo para os fornecedores responderem. Depois dele, o link para de aceitar respostas.
  app.post('/cotacoes/:id/prazo', needLogin, loadQuote, (req, res) => {
    if (req.body.acao === 'tirar') {
      db.prepare('UPDATE quotes SET deadline_at = NULL WHERE id = ?').run(req.data.quote.id);
      return back(req, res, '?ok=semprazo');
    }
    const when = spLocalToDate(req.body.deadline);
    if (!when || when <= cfg.now()) return back(req, res, '?erro=prazo#prazo');
    db.prepare('UPDATE quotes SET deadline_at = ? WHERE id = ?').run(toSqlUtc(when), req.data.quote.id);
    back(req, res, '?ok=prazo');
  });

  // Cotação nova com a mesma lista (e, se marcado, os mesmos fornecedores, com links novos).
  app.post('/cotacoes/:id/repetir', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const withSuppliers = req.body.fornecedores === 'on';
    const title = clean(`${quote.title} (nova)`, 100);
    const id = createQuote(req.user.account_id, title, (newId) => {
      const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, position) VALUES (?, ?, ?, ?, ?)');
      items.forEach((it, i) => ins.run(newId, it.name, it.qty, it.unit, i + 1));
      if (withSuppliers) {
        const inv = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)');
        for (const i of invites) inv.run(newId, i.supplier_id, newToken());
      }
    });
    if (!id) return res.redirect('/planos?motivo=limite');
    res.redirect(`/cotacoes/${id}?ok=repetida`);
  });

  const addItems = (quoteId, accountId, list) => {
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM items WHERE quote_id = ?').get(quoteId).p;
    const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, position) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => { list.forEach((it, i) => ins.run(quoteId, it.name, it.qty, it.unit, pos + i + 1)); })();
    rememberProducts(db, accountId, list);
  };

  // Lista colada do bloco de notas, do WhatsApp ou de uma planilha.
  app.post('/cotacoes/:id/itens/colar', needLogin, loadQuote, (req, res) => {
    const { items } = parsePastedList(String(req.body.lista || '').slice(0, 50000));
    if (!items.length) return back(req, res, '?erro=lista');
    addItems(req.data.quote.id, req.user.account_id, items);
    back(req, res, `?ok=importados&n=${items.length}`);
  });

  // Produtos marcados na lista de produtos da loja.
  app.post('/cotacoes/:id/itens/da-lista', needLogin, loadQuote, (req, res) => {
    const picked = [].concat(req.body.pick || []).map(Number).filter(Number.isInteger).slice(0, 500);
    const qtys = req.body.qty && typeof req.body.qty === 'object' ? req.body.qty : {};
    const get = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?');
    const list = [];
    for (const pid of new Set(picked)) {
      const p = get.get(pid, req.user.account_id);
      if (p) list.push({ name: p.name, unit: p.unit, qty: parseQty(qtys[`p${pid}`]) ?? p.qty });
    }
    if (!list.length) return back(req, res, '?erro=nada');
    addItems(req.data.quote.id, req.user.account_id, list);
    back(req, res, `?ok=adicionados&n=${list.length}`);
  });

  app.post('/cotacoes/:id/titulo', needLogin, loadQuote, (req, res) => {
    const title = clean(req.body.title, 100);
    if (title) db.prepare('UPDATE quotes SET title = ? WHERE id = ?').run(title, req.data.quote.id);
    back(req, res);
  });

  app.post('/cotacoes/:id/status', needLogin, loadQuote, (req, res) => {
    const status = req.body.status === 'encerrada' ? 'encerrada' : 'aberta';
    const id = req.data.quote.id;
    db.transaction(() => {
      if (status === 'encerrada') {
        db.prepare(`UPDATE quotes SET status = 'encerrada', closed_at = COALESCE(closed_at, datetime('now')) WHERE id = ?`).run(id);
        // Os preços escolhidos entram no histórico como comprados.
        recordQuoteHistory(db, id, req.user.account_id);
      } else {
        db.prepare(`UPDATE quotes SET status = 'aberta', closed_at = NULL WHERE id = ?`).run(id);
        clearQuoteHistory(db, id);
      }
    })();
    back(req, res);
  });

  app.post('/cotacoes/:id/excluir', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM quotes WHERE id = ?').run(req.data.quote.id);
    res.redirect('/cotacoes');
  });

  app.post('/cotacoes/:id/itens/novo', needLogin, loadQuote, (req, res) => {
    const name = clean(req.body.name, 120);
    const qty = parseQty(req.body.qty) ?? 1;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) {
      const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM items WHERE quote_id = ?').get(req.data.quote.id).p;
      db.prepare('INSERT INTO items (quote_id, name, qty, unit, position) VALUES (?, ?, ?, ?, ?)')
        .run(req.data.quote.id, name, qty, unit, pos);
      rememberProducts(db, req.user.account_id, [{ name, qty, unit }]);
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/itens', needLogin, loadQuote, (req, res) => {
    // Os campos usam chaves como "i12" para o parser não transformar em lista.
    const input = req.body.items && typeof req.body.items === 'object' ? req.body.items : {};
    const update = db.prepare('UPDATE items SET name = ?, qty = ?, unit = ? WHERE id = ? AND quote_id = ?');
    const changed = [];
    db.transaction(() => {
      for (const it of req.data.items) {
        const row = input[`i${it.id}`];
        if (!row || typeof row !== 'object') continue;
        const name = clean(row.name, 120) || it.name;
        const qty = parseQty(row.qty) ?? it.qty;
        const unit = UNITS.includes(row.unit) ? row.unit : it.unit;
        update.run(name, qty, unit, it.id, req.data.quote.id);
        if (name !== it.name || qty !== it.qty || unit !== it.unit) changed.push({ name, qty, unit });
      }
    })();
    rememberProducts(db, req.user.account_id, changed);
    back(req, res);
  });

  app.post('/cotacoes/:id/itens/:itemId/remover', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM items WHERE id = ? AND quote_id = ?').run(Number(req.params.itemId), req.data.quote.id);
    back(req, res);
  });

  app.post('/cotacoes/:id/convites', needLogin, loadQuote, (req, res) => {
    let supplierId = null;
    if (req.body.supplier_id) {
      const s = db.prepare('SELECT id FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), req.user.account_id);
      supplierId = s ? s.id : null;
    } else {
      const name = clean(req.body.name, 80);
      if (name) {
        supplierId = db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)')
          .run(req.user.account_id, name, clean(req.body.phone, 30)).lastInsertRowid;
      }
    }
    if (supplierId) {
      db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)')
        .run(req.data.quote.id, supplierId, newToken());
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/convites/:inviteId/remover', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM invites WHERE id = ? AND quote_id = ?').run(Number(req.params.inviteId), req.data.quote.id);
    back(req, res);
  });

  app.get('/cotacoes/:id/comparacao', needLogin, loadQuote, (req, res) => {
    const { quote, items, offers } = req.data;
    const pct = req.user.price_alert_pct;
    const lastPaid = lastPaidFor(db, req.user.account_id, { excludeQuoteId: quote.id, until: quote.closed_at });
    const alerts = priceAlerts(items, offers, lastPaid, pct);
    quotePage(req, res, 'comparacao', (cmp) => v.comparison(req.data, cmp, { alerts, pct }));
  });

  const sendCsv = (res, name, rows) => {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
    res.send(toCsv(rows));
  };

  // Comparação em planilha: um preço por fornecedor e o escolhido de cada item.
  app.get('/cotacoes/:id/comparacao.csv', needLogin, loadQuote, (req, res) => {
    const { quote, offers, items } = req.data;
    const cmp = cmpOf(req.data);
    const byId = new Map(offers.map((o) => [o.id, o]));
    const rows = [['Produto', 'Quantidade', 'Unidade', ...offers.map((o) => `Preço ${o.name}`), 'Comprar de', 'Preço escolhido', 'Subtotal']];
    for (const row of cmp.perItem) {
      const ch = row.choice;
      rows.push([
        row.item.name, csvNumber(row.item.qty), row.item.unit, ...offers.map((o) => csvMoney(row.prices[o.id])),
        ch ? byId.get(ch.offerId).name : '', ch ? csvMoney(ch.price) : '', ch ? csvMoney(Math.round(ch.price * row.item.qty)) : '',
      ]);
    }
    rows.push(['Total cotado', '', '', ...cmp.perSupplier.map((sp) => csvMoney(sp.total)), '', '', csvMoney(cmp.split)]);
    if (offers.length) {
      rows.push([]);
      rows.push(['Fornecedor', 'Prazo de entrega', 'Pagamento', 'Observação']);
      for (const o of offers) rows.push([o.name, o.delivery, o.payment, o.note]);
    }
    if (!items.length) rows.push(['A lista está vazia.']);
    sendCsv(res, fileName(`cotacao-${quote.title}`), rows);
  });

  // Escolhe de qual fornecedor comprar um item. Escolher o menor preço volta ao automático.
  app.post('/cotacoes/:id/escolha', needLogin, loadQuote, (req, res) => {
    const itemId = Number(req.body.item_id);
    const inviteId = Number(req.body.invite_id);
    const row = compare(req.data.items, req.data.offers, {}).perItem.find((r) => r.item.id === itemId);
    if (row && row.prices[inviteId] != null) {
      if (row.best && row.best.offerId === inviteId) {
        db.prepare('DELETE FROM picks WHERE quote_id = ? AND item_id = ?').run(req.data.quote.id, itemId);
      } else {
        db.prepare('INSERT OR REPLACE INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)').run(req.data.quote.id, itemId, inviteId);
      }
    }
    back(req, res, '/comparacao');
  });

  app.post('/cotacoes/:id/escolha/limpar', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM picks WHERE quote_id = ?').run(req.data.quote.id);
    back(req, res, '/comparacao');
  });

  app.get('/cotacoes/:id/pedidos', needLogin, loadQuote, (req, res) => {
    quotePage(req, res, 'pedidos', (cmp) => v.orders(req.data, cmp, { shop: req.user.shop_name, today: today() }));
  });

  app.get('/cotacoes/:id/pedidos/:inviteId/imprimir', needLogin, loadQuote, (req, res) => {
    const g = cmpOf(req.data).orders.find((o) => o.offer.id === Number(req.params.inviteId));
    if (!g) return notFound(req, res);
    send(res, {
      title: `Pedido ${g.offer.name}`, user: req.user, bare: true,
      body: v.printOrder(req.data, g, { shop: req.user.shop_name, today: today() }),
    });
  });

  // ---------- Fornecedores cadastrados ----------

  app.get('/fornecedores', needLogin, (req, res) => {
    const suppliers = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM invites i WHERE i.supplier_id = s.id) AS uses
      FROM suppliers s WHERE s.user_id = ? ORDER BY s.name`).all(req.user.account_id);
    send(res, { title: 'Fornecedores', user: req.user, body: v.suppliersBook({ suppliers }) });
  });

  app.post('/fornecedores', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name) db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(req.user.account_id, name, clean(req.body.phone, 30));
    res.redirect('/fornecedores');
  });

  app.post('/fornecedores/:sid', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name) {
      db.prepare('UPDATE suppliers SET name = ?, phone = ? WHERE id = ? AND user_id = ?')
        .run(name, clean(req.body.phone, 30), Number(req.params.sid), req.user.account_id);
    }
    res.redirect('/fornecedores');
  });

  app.post('/fornecedores/:sid/excluir', needLogin, (req, res) => {
    // Só apaga quem não está em nenhuma cotação, para não sumir com respostas.
    db.prepare(`DELETE FROM suppliers WHERE id = ? AND user_id = ?
      AND NOT EXISTS (SELECT 1 FROM invites WHERE supplier_id = suppliers.id)`).run(Number(req.params.sid), req.user.account_id);
    res.redirect('/fornecedores');
  });

  // ---------- Histórico de preços ----------

  app.get('/historico', needLogin, (req, res) => {
    const products = productSummary(historyRows(db, req.user.account_id));
    send(res, { title: 'Histórico de preços', user: req.user, body: v.historyIndex({ products }) });
  });

  app.get('/historico.csv', needLogin, (req, res) => {
    const rows = [['Data', 'Cotação', 'Produto', 'Unidade', 'Quantidade', 'Fornecedor', 'Preço', 'Comprado']];
    for (const r of historyRows(db, req.user.account_id)) {
      const d = sqlToDate(r.recorded_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      rows.push([d, r.quote_title, r.item_name, r.unit, csvNumber(r.qty), r.supplier_name, csvMoney(r.price_cents), r.bought ? 'sim' : 'não']);
    }
    sendCsv(res, 'historico-de-precos.csv', rows);
  });

  // ---------- Economia ----------

  app.get('/economia', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    const first = shiftMonth(month, -5);
    const [from] = spMonthRange(first);
    const [, to] = spMonthRange(month);
    const rows = db.prepare('SELECT * FROM price_history WHERE account_id = ? AND recorded_at >= ? AND recorded_at < ? ORDER BY recorded_at, id')
      .all(req.user.account_id, from, to);
    const byMonth = new Map();
    for (const r of rows) {
      const m = spMonth(sqlToDate(r.recorded_at));
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push(r);
    }
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const m = shiftMonth(month, -i);
      months.push({ month: m, ...savingsSummary(byMonth.get(m) || []) });
    }
    send(res, {
      title: 'Economia', user: req.user,
      body: v.savingsPage({ month, current, summary: months[months.length - 1], months }),
    });
  });

  // ---------- Lista de produtos ----------

  const productsPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Produtos', user: req.user, body: v.productsPage({ products: listProducts(db, req.user.account_id), ...extra }),
  }, status);

  app.get('/produtos', needLogin, (req, res) => productsPage(req, res));

  app.post('/produtos', needLogin, (req, res) => {
    const name = clean(req.body.name, 120);
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) rememberProducts(db, req.user.account_id, [{ name, unit, qty: parseQty(req.body.qty) ?? 1 }]);
    res.redirect('/produtos');
  });

  app.post('/produtos/:pid', needLogin, (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.params.pid), req.user.account_id);
    if (!p) return res.redirect('/produtos');
    const name = clean(req.body.name, 120) || p.name;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : p.unit;
    const qty = parseQty(req.body.qty) ?? p.qty;
    const key = itemKey(name, unit);
    db.transaction(() => {
      // Se o nome novo já existe na lista, os dois viram um só.
      db.prepare('DELETE FROM products WHERE account_id = ? AND item_key = ? AND id != ?').run(req.user.account_id, key, p.id);
      db.prepare('UPDATE products SET name = ?, unit = ?, qty = ?, item_key = ? WHERE id = ?').run(name, unit, qty, key, p.id);
    })();
    res.redirect('/produtos');
  });

  app.post('/produtos/:pid/excluir', needLogin, (req, res) => {
    db.prepare('DELETE FROM products WHERE id = ? AND account_id = ?').run(Number(req.params.pid), req.user.account_id);
    res.redirect('/produtos');
  });

  app.get('/historico/produto', needLogin, (req, res) => {
    const key = String(req.query.k || '').slice(0, 300);
    const rows = historyRows(db, req.user.account_id, key);
    if (!rows.length) return notFound(req, res);
    send(res, { title: rows[rows.length - 1].item_name, user: req.user, body: v.historyItem({ rows, stats: supplierStats(rows) }) });
  });

  // ---------- Conta: alerta de preço ----------

  app.get('/conta', needLogin, (req, res) => {
    send(res, {
      title: 'Conta', user: req.user,
      body: v.accountPage({ user: req.user, account: accountInfo(req.user.account_id), saved: req.query.ok ? 'Alterações salvas.' : null }),
    });
  });

  app.post('/conta/alerta', needLogin, (req, res) => {
    const n = Math.round(Number(String(req.body.pct ?? '').replace(',', '.')));
    if (Number.isFinite(n) && n >= 0 && n <= 100) {
      db.prepare('UPDATE users SET price_alert_pct = ? WHERE id = ?').run(n, req.user.account_id);
    }
    res.redirect('/conta?ok=1');
  });

  // ---------- Planos e pagamento ----------

  const plansPage = (req, res, extra = {}, status = 200) => {
    const account = accountInfo(req.user.account_id);
    send(res, {
      title: 'Planos', user: req.user,
      body: v.plansPage({
        account, plans: ps().plans, isOwner: !req.user.owner_id, billing: billing.provider ? billing.provider.label : null,
        payments: billing.recentPayments(req.user.account_id), limitHit: req.query.motivo === 'limite', ...extra,
      }),
    }, status);
  };

  app.get('/planos', needLogin, (req, res) => plansPage(req, res));

  app.post('/planos/assinar', needLogin, ownerOnly, wrap(async (req, res) => {
    if (!ps().plansEnabled) return res.redirect('/planos');
    try {
      const p = await billing.startCharge(req.user.account_id, 'pro');
      res.redirect(303, `/planos/pagamento/${p.id}`);
    } catch (err) {
      if (!(err instanceof BillingUnavailable)) console.error(err);
      const msg = err instanceof BillingUnavailable
        ? 'A assinatura ainda não está disponível: o pagamento por Pix não foi configurado neste servidor.'
        : 'Não deu para gerar o Pix agora. Tente de novo em alguns minutos.';
      plansPage(req, res, { error: msg }, err instanceof BillingUnavailable ? 503 : 502);
    }
  }));

  const loadPayment = (req, res, next) => {
    const p = billing.payment(Number(req.params.pid), req.user.account_id);
    if (!p) return notFound(req, res);
    req.payment = p;
    next();
  };

  const secondsLeft = (p) => Math.max(0, Math.floor((fromSql(p.expires_at).getTime() - cfg.now().getTime()) / 1000));

  // Abrir a tela também confere na Efí, então quem está sem JavaScript vê o pagamento ao recarregar.
  app.get('/planos/pagamento/:pid', needLogin, loadPayment, wrap(async (req, res) => {
    const payment = await billing.check(req.payment);
    send(res, {
      title: 'Pagar com Pix', user: req.user,
      body: v.paymentPage({ payment, plan: ps().plans[payment.plan], account: accountInfo(req.user.account_id), secondsLeft: secondsLeft(payment) }),
    });
  }));

  // A tela do Pix pergunta aqui a cada poucos segundos e se atualiza sozinha quando o pagamento chega.
  app.get('/planos/pagamento/:pid/situacao', needLogin, loadPayment, wrap(async (req, res) => {
    const p = await billing.check(req.payment);
    res.set('Cache-Control', 'no-store');
    res.json({ status: p.status, segundos: p.status === 'pendente' ? secondsLeft(p) : 0 });
  }));

  app.reconcilePayments = () => billing.reconcile();

  // ---------- Equipe (acessos extras) ----------

  const teamPage = (req, res, extra = {}, status = 200) => {
    const members = db.prepare('SELECT id, name, email, created_at FROM users WHERE owner_id = ? ORDER BY id').all(req.user.account_id);
    const invites = db.prepare('SELECT * FROM team_invites WHERE account_id = ? AND expires_at > ? ORDER BY id')
      .all(req.user.account_id, Date.now());
    send(res, {
      title: 'Equipe', user: req.user,
      body: v.teamPage({ account: accountInfo(req.user.account_id), members, invites, baseUrl: baseUrl(req), shop: req.user.shop_name, ...extra }),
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
    db.prepare('DELETE FROM team_invites WHERE account_id = ? AND email = ?').run(req.user.account_id, email);
    db.prepare('INSERT INTO team_invites (account_id, name, email, token, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.account_id, name, email, newToken(24), Date.now() + cfg.inviteDays * 86400000);
    res.redirect('/equipe');
  });

  app.post('/equipe/convites/:iid/cancelar', needLogin, ownerOnly, (req, res) => {
    db.prepare('DELETE FROM team_invites WHERE id = ? AND account_id = ?').run(Number(req.params.iid), req.user.account_id);
    res.redirect('/equipe');
  });

  app.post('/equipe/:uid/remover', needLogin, ownerOnly, (req, res) => {
    db.prepare('DELETE FROM users WHERE id = ? AND owner_id = ?').run(Number(req.params.uid), req.user.account_id);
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
    let error = null;
    if (password.length < 8) error = 'A senha precisa ter pelo menos 8 caracteres.';
    else if (acc.members + 1 >= acc.limits.users) error = 'A loja não tem mais acessos livres no plano atual. Fale com quem mandou o convite.';
    else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(inv.email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return send(res, { title: 'Entrar na equipe', body: v.joinPage({ invite: inv, error, name }) }, 400);
    const uid = db.transaction(() => {
      // O dono da loja mandou o convite para este e-mail: conta como confirmado.
      const r = db.prepare(`INSERT INTO users (name, shop_name, email, password_hash, owner_id, email_confirmed_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))`).run(name, inv.shop_name, inv.email, hashPassword(password), inv.account_id);
      db.prepare('DELETE FROM team_invites WHERE id = ?').run(inv.id);
      return r.lastInsertRowid;
    })();
    sessions.login(res, uid);
    res.redirect('/cotacoes');
  });

  // ---------- Administração (só para quem administra o sistema) ----------

  // Para os outros, a área nem aparece: responde como página que não existe.
  const adminOnly = (req, res, next) => (req.user && req.user.isAdmin ? next() : notFound(req, res));
  const ADMIN_OK = {
    planos: 'Planos salvos. Já valem para todas as lojas.',
    padrao: 'Planos voltaram aos valores do arquivo .env do servidor.',
    pix: 'Cobrança salva.',
    ambiente: 'Cobrança salva. Como o ambiente mudou, envie o Client ID, o Client Secret e o certificado deste ambiente.',
    apagado: 'Cobrança apagada da tela. Agora vale o que estiver no arquivo .env do servidor.',
    loja: 'Plano da loja alterado.',
    email: 'E-mail salvo.',
    email_apagado: 'E-mail apagado da tela. Agora vale o que estiver no arquivo .env do servidor.',
    confirmado: 'E-mail da loja marcado como confirmado.',
  };
  const webhookBase = (req) => `${baseUrl(req)}/cobranca/efi`;

  app.get('/admin', needLogin, adminOnly, (req, res) => {
    const conf = ps();
    const owners = db.prepare('SELECT id FROM users WHERE owner_id IS NULL').all();
    const pro = owners.filter((o) => billing.planOf(o.id) === 'pro').length;
    const month = monthKey(cfg.now());
    const quotes = (db.prepare('SELECT SUM(quotes_created) AS n FROM usage WHERE month = ?').get(month) || {}).n || 0;
    const paid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payments
      WHERE status = 'paga' AND paid_at >= ?`).get(spMonthRange(month)[0]);
    // Contas novas por dia nos últimos 30 dias (dia de São Paulo).
    const now = cfg.now();
    const days = [];
    for (let i = 29; i >= 0; i--) days.push({ day: spDay(new Date(now.getTime() - i * 24 * HOUR)), n: 0 });
    const index = new Map(days.map((d, i) => [d.day, i]));
    const recent = db.prepare('SELECT created_at FROM users WHERE owner_id IS NULL AND created_at >= ?')
      .all(toSqlUtc(new Date(now.getTime() - 31 * 24 * HOUR)));
    for (const u of recent) {
      const i = index.get(spDay(sqlToDate(u.created_at)));
      if (i != null) days[i].n++;
    }
    const proShops = db.prepare(`SELECT u.id, u.shop_name, u.email, s.current_period_end FROM users u JOIN subscriptions s ON s.account_id = u.id
      WHERE u.owner_id IS NULL AND s.plan = 'pro' ORDER BY s.current_period_end IS NOT NULL, s.current_period_end`).all()
      .filter((sh) => billing.planOf(sh.id) === 'pro');
    const pixPaid = db.prepare(`SELECT p.amount_cents, p.paid_at, p.days, u.shop_name FROM payments p JOIN users u ON u.id = p.account_id
      WHERE p.status = 'paga' ORDER BY p.paid_at DESC, p.id DESC LIMIT 20`).all();
    const allPaid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE status = 'paga'`).get();
    const unconfirmed = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id IS NULL AND email_confirmed_at IS NULL').get().c;
    send(res, {
      title: 'Administração', user: req.user,
      body: v.adminHome({
        conf, shops: owners.length, pro, quotes, paid, efi: settings.efiView(), mail: settings.mailView(),
        days, proShops, pixPaid, allPaid, unconfirmed,
      }),
    });
  });

  const settingsPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Configurações', user: req.user,
    body: v.adminSettings({
      conf: ps(), efi: settings.efiView(), mail: settings.mailView(), adminEmail: req.user.email,
      webhookUrl: webhookBase(req), saved: ADMIN_OK[req.query.ok] || null, ...extra,
    }),
  }, status);

  // E-mail que manda os links de nova senha e de confirmação.
  app.post('/admin/configuracoes/email', needLogin, adminOnly, (req, res) => {
    const r = settings.saveMail(req.body);
    if (r.error) return settingsPage(req, res, { mailError: r.error, mailValues: req.body }, 400);
    res.redirect(303, '/admin/configuracoes?ok=email#email');
  });

  app.post('/admin/configuracoes/email/apagar', needLogin, adminOnly, (req, res) => {
    settings.clearMail();
    res.redirect(303, '/admin/configuracoes?ok=email_apagado#email');
  });

  app.post('/admin/configuracoes/email/testar', needLogin, adminOnly, wrap(async (req, res) => {
    if (!settings.mailConfig()) {
      return settingsPage(req, res, { mailError: 'O envio de e-mail não está ligado. Preencha e salve os dados antes de testar.' }, 409);
    }
    try {
      await mail.send({ to: req.user.email, ...messages.test() });
    } catch (err) {
      return settingsPage(req, res, { mailError: `Não deu para mandar: ${err.message}` }, 502);
    }
    settingsPage(req, res, { mailResult: `E-mail de teste enviado para ${req.user.email}. Confira a caixa de entrada e o spam.` });
  }));

  app.get('/admin/configuracoes', needLogin, adminOnly, (req, res) => settingsPage(req, res));

  app.post('/admin/configuracoes/planos', needLogin, adminOnly, (req, res) => {
    const r = settings.savePlans(req.body);
    if (r.error) return settingsPage(req, res, { planError: r.error, planValues: req.body }, 400);
    res.redirect(303, '/admin/configuracoes?ok=planos');
  });

  app.post('/admin/configuracoes/planos/padrao', needLogin, adminOnly, (req, res) => {
    settings.resetPlans();
    res.redirect(303, '/admin/configuracoes?ok=padrao');
  });

  app.post('/admin/configuracoes/pix', needLogin, adminOnly, (req, res) => {
    const r = settings.saveEfi(req.body);
    // Os segredos digitados não voltam para a tela, nem quando dá erro.
    if (r.error) return settingsPage(req, res, { pixError: r.error }, 400);
    res.redirect(303, `/admin/configuracoes?ok=${r.switched ? 'ambiente' : 'pix'}#cobranca`);
  });

  app.post('/admin/configuracoes/pix/apagar', needLogin, adminOnly, (req, res) => {
    settings.clearEfi();
    res.redirect(303, '/admin/configuracoes?ok=apagado#cobranca');
  });

  // Confere as credenciais na Efí e cadastra o endereço do aviso de pagamento.
  app.post('/admin/configuracoes/pix/testar', needLogin, adminOnly, wrap(async (req, res) => {
    const t = settings.webhookTarget();
    if (!t.provider || typeof t.provider.check !== 'function') {
      return settingsPage(req, res, { pixError: 'A cobrança pela Efí não está ligada. Preencha e salve os dados antes de testar.' }, 409);
    }
    try {
      await t.provider.check();
    } catch (err) {
      return settingsPage(req, res, { pixError: `A Efí não aceitou: ${err.message.replace(/^Efí: /, '')}` }, 502);
    }
    const base = webhookBase(req);
    if (t.source !== 'tela' || !t.hmac) {
      return settingsPage(req, res, { pixResult: 'As credenciais funcionam. O aviso de pagamento destas credenciais do .env se cadastra com npm run efi:webhook.' });
    }
    if (!base.startsWith('https://')) {
      return settingsPage(req, res, { pixResult: 'As credenciais funcionam. O aviso de pagamento só pode ser cadastrado com o sistema em https (preencha PUBLIC_URL).' });
    }
    try {
      await t.provider.registerWebhook(`${base}?hmac=${encodeURIComponent(t.hmac)}&ignorar=`);
    } catch (err) {
      return settingsPage(req, res, { pixError: `As credenciais funcionam, mas a Efí não cadastrou o aviso de pagamento: ${err.message.replace(/^Efí: /, '')}` }, 502);
    }
    settingsPage(req, res, { pixResult: 'Tudo certo: a Efí aceitou as credenciais e o aviso de pagamento foi cadastrado.' });
  }));

  const shopsPage = (req, res, extra = {}) => {
    const month = monthKey(cfg.now());
    const shops = db.prepare(`SELECT u.id, u.name, u.shop_name, u.email, u.created_at, u.email_confirmed_at,
        (SELECT COUNT(*) FROM users m WHERE m.owner_id = u.id) AS members,
        (SELECT quotes_created FROM usage g WHERE g.account_id = u.id AND g.month = ?) AS quotes
      FROM users u WHERE u.owner_id IS NULL ORDER BY u.id`).all(month)
      .map((s) => ({ ...s, planId: billing.planOf(s.id), sub: billing.subOf(s.id) }));
    send(res, {
      title: 'Lojas', user: req.user,
      body: v.adminShops({ shops, plans: ps().plans, saved: ADMIN_OK[req.query.ok] || null, mailOn: mail.enabled(), ...extra }),
    });
  };

  app.get('/admin/lojas', needLogin, adminOnly, (req, res) => shopsPage(req, res));

  // Link de nova senha para o admin mandar pelo WhatsApp (serve mesmo sem e-mail configurado).
  app.post('/admin/lojas/:id/senha', needLogin, adminOnly, (req, res) => {
    const shop = db.prepare('SELECT id, name, shop_name FROM users WHERE id = ? AND owner_id IS NULL').get(Number(req.params.id));
    if (!shop) return notFound(req, res);
    const token = tokens.create(shop.id, 'senha', '', 24 * HOUR);
    shopsPage(req, res, { resetLink: { shop, link: `${baseUrl(req)}/nova-senha/${token}` } });
  });

  app.post('/admin/lojas/:id/confirmar-email', needLogin, adminOnly, (req, res) => {
    db.prepare(`UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, datetime('now')) WHERE id = ? AND owner_id IS NULL`)
      .run(Number(req.params.id));
    res.redirect(303, '/admin/lojas?ok=confirmado');
  });

  app.post('/admin/lojas/:id/plano', needLogin, adminOnly, (req, res) => {
    const shop = db.prepare('SELECT id FROM users WHERE id = ? AND owner_id IS NULL').get(Number(req.params.id));
    if (!shop) return notFound(req, res);
    const action = String(req.body.acao || '');
    if (action === 'gratis') billing.setManual(shop.id, 'gratis', null);
    else if (action === 'pro_sem_fim') billing.setManual(shop.id, 'pro', null);
    else if (action === 'pro_dias') {
      const days = Number(req.body.dias);
      if (!(Number.isInteger(days) && days > 0 && days <= 3660)) return res.redirect(303, '/admin/lojas');
      billing.addDays(shop.id, 'pro', days);
    }
    res.redirect(303, '/admin/lojas?ok=loja');
  });

  // ---------- Link do fornecedor (sem login) ----------

  // Por que o link não aceita mais resposta: 'encerrada', 'prazo' ou null (aceita).
  const closedReason = (invite) => {
    if (invite.status !== 'aberta') return 'encerrada';
    if (deadlinePassed(invite)) return 'prazo';
    return null;
  };
  const supplierPage = (req, res, data, extra = {}, status = 200) => send(res, {
    title: `Cotação de ${data.invite.shop_name}`, bare: true,
    body: v.supplierForm(data, { closed: closedReason(data.invite), deadline: spDeadlineText(data.invite.deadline_at), ...extra }),
  }, status);

  app.get('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    supplierPage(req, res, data, { saved: req.query.ok ? 'Cotação enviada. O lojista já vê seus preços.' : null });
  });

  app.post('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const { invite, items } = data;
    if (closedReason(invite)) return supplierPage(req, res, data, {}, 409);
    const input = req.body.price && typeof req.body.price === 'object' ? req.body.price : {};
    const prices = {};
    for (const it of items) {
      const p = parseMoney(input[`i${it.id}`]);
      if (p != null) prices[it.id] = p;
    }
    if (!Object.keys(prices).length) {
      return supplierPage(req, res, { ...data, prices }, { error: 'Preencha ao menos um preço antes de enviar.' }, 400);
    }
    db.transaction(() => {
      db.prepare('DELETE FROM prices WHERE invite_id = ?').run(invite.id);
      const ins = db.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, ?)');
      for (const [itemId, cents] of Object.entries(prices)) ins.run(invite.id, Number(itemId), cents);
      db.prepare(`UPDATE invites SET delivery = ?, payment = ?, note = ?, responded_at = datetime('now') WHERE id = ?`)
        .run(clean(req.body.delivery, 60), clean(req.body.payment, 60), clean(req.body.note, 500), invite.id);
      // Escolhas manuais que apontavam para itens que este fornecedor tirou deixam de valer.
      db.prepare(`DELETE FROM picks WHERE invite_id = ? AND item_id NOT IN (SELECT item_id FROM prices WHERE invite_id = ?)`)
        .run(invite.id, invite.id);
    })();
    res.redirect(`/c/${encodeURIComponent(req.params.token)}?ok=1`);
  });

  app.use(notFound);
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).type('text').send('Algo deu errado. Tente de novo.');
  });

  return app;
}

module.exports = { createApp };
