'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { hashPassword, verifyPassword, verifyLogin, newToken, sessionStore, loginLimiter } = require('./auth');
const { securityHeaders, sameSiteOnly, compress, assets, errorHandler } = require('./plataforma');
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
const { parseMoney, parseQty, UNITS, formatBRL: R } = require('./core/money');
const { mailer, messages } = require('./mail');
const { isEmail } = require('./mail/smtp');
const { mergeProducts, currentNames } = require('./juntar');
const { registerCadastros } = require('./cadastros');
const { registerPrivacidade } = require('./privacidade');
const { HELP } = require('./core/help');
const { helpPage } = require('./views/ajuda');
const { rememberProducts, listProducts, categoryMap, usedCategories } = require('./products');
const { perms, INVITE_ROLES, ROLE_LABEL, roleOf } = require('./core/roles');
const { storesOf, storeLimit, storeAllowed } = require('./stores');
const { logActivity, listActivity, countActivity } = require('./activity');
const { groupByCategory } = require('./core/categories');
const { pageOf, searchText, matches, href } = require('./core/paging');
const { describeAgent } = require('./core/devices');
const { ordersOfQuote, sendOrder, saveCheck, ratingsFor } = require('./orders');
const { splitPlan, freightFor } = require('./core/split');
const { registerExtras } = require('./extras');
const { registerAcesso } = require('./acesso');
const { registerGestao } = require('./gestao');
const { registerLoja } = require('./loja');
const { registerCompras } = require('./compras');
const { registerOperacao } = require('./operacao');
const { registerRotina } = require('./rotina');
const { registerNegocio } = require('./negocio');
const { registerControle } = require('./controle');
const { registerPlanejamento } = require('./planejamento');
const { registerVarejo } = require('./varejo');
const { registerBalcao } = require('./balcao');
const { registerRetaguarda } = require('./retaguarda');
const { registerAlmoxarifado } = require('./almoxarifado');
const { registerAtendimento } = require('./atendimento');
const { registerBastidores } = require('./bastidores');
const { registerExpediente } = require('./expediente');
const { registerEscritorio } = require('./escritorio');
const { registerCentral } = require('./central');
const { registerGerencia } = require('./gerencia');
const { registerPessoal } = require('./pessoal');
const { parseBonus } = require('./core/bonus');
const opViews = require('./views/operacao');
const { html } = require('./views/html');
const { parseNfe, NfeError } = require('./core/nfe');
const nfeImport = require('./nfe-import');
const { nextRun, validRule, describeRule } = require('./core/recurrence');
const { cleanCategory, categoryChoices } = require('./core/categories');
const reports = require('./core/reports');
const { lineTotal } = require('./core/money');
const { itemKey } = require('./core/history');
const { parsePastedList } = require('./core/import');
const { toCsv, csvMoney, csvNumber, fileName } = require('./core/csv');
const { savingsSummary } = require('./core/savings');
const { isDay } = require('./core/payterms');
const {
  spLocalToDate, toSqlUtc, sqlToDate, sqlToSpInput, spDeadlineText, spMonth, shiftMonth, spMonthRange, spDay, isMonth,
} = require('./core/dates');
const { page, assetVersion } = require('./views/layout');
const v = { ...require('./views/pages'), ...require('./views/advanced') };

const clean = (s, max) => String(s ?? '').trim().slice(0, max);

function createApp(db, config = {}) {
  const cfg = {
    allowSignup: config.allowSignup ?? true,
    publicUrl: (config.publicUrl || '').replace(/\/+$/, ''),
    cookieSecure: config.cookieSecure ?? false,
    sessionDays: config.sessionDays ?? 30,
    trustProxy: config.trustProxy ?? false,
    now: config.now || (() => new Date()),
    // Só os testes trocam: o número do sorteio (de 0 a n - 1).
    randomInt: config.randomInt || null,
    inviteDays: config.inviteDays ?? 7,
    // Quem entra na área de administração. Vazio: o primeiro dono de conta cadastrado.
    adminEmails: (config.adminEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean),
    // Intervalo mínimo entre consultas à Efí feitas pela tela do Pix.
    pixCheckMs: config.pixCheckMs ?? 10000,
    // Quem administra precisa da verificação em duas etapas para entrar (no servidor vem ligado; ADMIN_2FA_REQUIRED=false desliga).
    adminTwoFactorRequired: config.adminTwoFactorRequired ?? false,
    // Envio dos avisos no celular (nos testes, um falso no lugar da internet).
    pushTransport: config.pushTransport || null,
    // Situação das cópias de segurança, para a tela de administração (quem faz as cópias é o server.js).
    backupStatus: config.backupStatus || null,
  };
  const HOUR = 60 * 60 * 1000;
  const app = express();
  // Entrou num tipo de aparelho que a pessoa nunca usou: avisa por e-mail. O primeiro de todos entra na lista sem aviso.
  const onLogin = ({ userId, userAgent, sessionId }) => {
    const label = describeAgent(userAgent);
    const known = db.prepare('SELECT COUNT(*) AS c FROM known_devices WHERE user_id = ?').get(userId).c;
    const add = db.prepare('INSERT OR IGNORE INTO known_devices (user_id, label) VALUES (?, ?)');
    // Quem já usava o sistema antes deste aviso: os aparelhos com login aberto contam como conhecidos.
    const others = known ? [] : db.prepare("SELECT user_agent FROM sessions WHERE user_id = ? AND id != ? AND user_agent != ''").all(userId, sessionId);
    for (const o of others) add.run(userId, describeAgent(o.user_agent));
    const isNew = add.run(userId, label).changes > 0;
    if (!isNew || (!known && !others.length) || !mail.enabled()) return;
    const u = db.prepare('SELECT name, email FROM users WHERE id = ?').get(userId);
    const when = cfg.now().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
    mail.send({ to: u.email, ...messages.newDevice({ name: u.name, device: label, when }) })
      .catch((err) => console.error('Aviso de aparelho novo não enviado:', err.message));
  };
  const sessions = sessionStore(db, { days: cfg.sessionDays, secure: cfg.cookieSecure, onLogin });
  const limiter = loginLimiter();
  const repo = quoteRepo(db);
  // Planos e cobrança: o que foi salvo na área de administração vale mais que o .env.
  // Chave dos segredos guardados no banco (credenciais da Efí e chaves da verificação em duas etapas).
  const secretKey = config.secretKey || keyFor({});
  const settings = settingsStore(db, {
    key: secretKey,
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
  const resetLimiter = loginLimiter({ max: 5, ipMax: 30, windowMs: 15 * 60 * 1000 });
  // Contas novas: até 10 por hora do mesmo IP.
  const signupLimiter = loginLimiter({ max: 10, ipMax: 10, windowMs: 60 * 60 * 1000 });
  const ps = () => settings.planSettings();
  const billing = billingService(db, {
    provider: () => settings.provider(), plans: () => ps().plans, now: cfg.now, chargeMinutes: () => ps().chargeMinutes,
    checkGapMs: cfg.pixCheckMs,
  });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // Situação do plano da loja de quem está logado.
  const UNLIMITED = { id: 'livre', label: 'Sem limites', quotesPerMonth: null, users: Infinity, stores: null, priceCents: 0 };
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
  app.use(securityHeaders({ https: cfg.cookieSecure }));
  app.use(compress());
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

  app.use('/static', assets({ version: assetVersion() }), express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  // A nota fiscal (XML) vem num formulário maior; o resto fica no limite pequeno.
  const smallBody = express.urlencoded({ extended: true, limit: '200kb', parameterLimit: 5000 });
  const bigBody = express.urlencoded({ extended: true, limit: '4mb', parameterLimit: 50 });
  // A foto ou o PDF de Fotos e comprovantes também vem no formulário maior. A API e a assinatura dos avisos no celular vêm em JSON.
  const jsonBody = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/v1/') || req.path === '/conta/celular/assinar') return jsonBody(req, res, next);
    return (req.path === '/notas' || req.path === '/fotos' ? bigBody : smallBody)(req, res, next);
  });

  // Bloqueia envio de formulário vindo de outro site.
  app.use(sameSiteOnly);
  app.use(sessions.middleware);
  // Telas de quem está logado não ficam guardadas: num computador compartilhado, o botão Voltar depois de sair não mostra nada.
  app.use((req, res, next) => {
    if (req.user) res.set('Cache-Control', 'no-store');
    next();
  });
  // Acesso extra de uma loja que voltou ao plano Grátis fica bloqueado até a loja assinar de novo.
  app.use((req, res, next) => {
    if (req.user && !seatOk(req.user)) { req.user = null; req.seatBlocked = true; }
    if (req.user) {
      const u = req.user;
      u.isAdmin = isAdmin(u);
      u.perms = perms(u.owner_id ? u.role : 'dono');
      u.allStores = storesOf(db, u.account_id);
      const mine = u.restrict_store_id ? u.allStores.filter((st) => st.id === u.restrict_store_id) : [];
      u.stores = mine.length ? mine : u.allStores;
      u.store = u.stores.find((st) => st.id === u.current_store_id) || u.stores[0] || null;
      u.storeIds = u.stores.map((st) => st.id);
      // Para filtrar o histórico: só quem está preso a uma loja vê menos.
      u.storeFilter = u.stores.length < u.allStores.length ? u.storeIds : null;
    }
    next();
  });

  // Quem tem acesso só de leitura não muda nada: só sai, troca de loja e liga ou desliga os próprios avisos.
  const READ_ONLY_OK = ['/sair', '/loja', '/conta/avisos', '/conta/resumo', '/conta/contas-aviso', '/conta/dados', '/conta/dados/email'];
  app.use((req, res, next) => {
    if (req.method !== 'POST' || !req.user || !req.user.perms.readOnly) return next();
    if (READ_ONLY_OK.includes(req.path) || req.path.startsWith('/conta/seguranca') || req.path.startsWith('/conta/celular') || req.path.startsWith('/c/')
      || req.path === '/conta/menu' || req.path === '/primeiros-passos/esconder' || req.path.startsWith('/v/')
      || req.path.startsWith('/f/') || req.path.startsWith('/convite/') || req.path.startsWith('/avalie/') || /^\/mural\/\d+\/li$/.test(req.path)
      || req.path === '/ideias' || /^\/ideias\/\d+\/voto$/.test(req.path) || /^\/procedimentos\/\d+\/li$/.test(req.path)) return next();
    forbidden(req, res, 'Seu acesso é só de leitura. Peça para o dono da conta mudar seu papel na equipe se precisar alterar algo.');
  });

  function isAdmin(user) {
    if (!user || user.owner_id) return false;
    if (cfg.adminEmails.length) return cfg.adminEmails.includes(String(user.email).toLowerCase());
    const first = db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id LIMIT 1').get();
    return !!first && first.id === user.id;
  }

  // Respostas de fornecedores que ninguém da loja viu ainda (nas lojas que a pessoa vê).
  const unseenCount = (user) => {
    if (!user.storeIds || !user.storeIds.length) return 0;
    return db.prepare(`SELECT COUNT(*) AS c FROM invites i JOIN quotes q ON q.id = i.quote_id
      WHERE q.user_id = ? AND q.store_id IN (${user.storeIds.map(() => '?').join(',')})
        AND i.responded_at IS NOT NULL AND (i.seen_at IS NULL OR i.seen_at < i.responded_at)`).get(user.account_id, ...user.storeIds).c;
  };
  // Política de privacidade e exclusão da conta: preenchido mais abaixo, junto com a administração.
  let privacy = null;
  const send = (res, opts, status = 200) => {
    const user = opts.user && opts.user.perms && !opts.bare ? {
      ...opts.user, unseen: unseenCount(opts.user), bills: loja.billsCount(opts.user), menu: hooks.menuOf ? hooks.menuOf(opts.user) : null,
    } : opts.user;
    // Conta com exclusão marcada: o aviso aparece em todas as telas da loja.
    const deleteOn = opts.user && opts.user.account_id && !opts.bare ? privacy.deletionOf(opts.user.account_id) : null;
    res.status(status).type('html').send(String(page({ path: res.req.originalUrl, legal: privacy.published(), deleteOn, ...opts, user })));
  };
  function forbidden(req, res, msg) {
    send(res, { title: 'Sem permissão', user: req.user, body: v.forbiddenPage(msg) }, 403);
  }
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode fazer isso. Use “Pedir aprovação” nos pedidos.'));
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needLog = (req, res, next) => (req.user.perms.seeLog ? next() : forbidden(req, res, 'Só o dono da conta e quem aprova compras veem o registro de atividade.'));
  const log = (req, action, { quoteId, storeId, detail = '' } = {}) => logActivity(db, {
    user: req.user, accountId: req.user.account_id, storeId: storeId === undefined ? (req.data ? req.data.quote.store_id : req.user.store && req.user.store.id) : storeId,
    quoteId: quoteId === undefined ? (req.data ? req.data.quote.id : null) : quoteId, action, detail,
  });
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

  // Para o Docker e monitores: só responde bem se o banco também responde.
  app.get('/saude', (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      db.prepare('SELECT 1 FROM users LIMIT 1').get();
      res.json({ ok: true });
    } catch (err) {
      console.error('Saúde:', err.message);
      res.status(503).json({ ok: false });
    }
  });
  app.get('/', (req, res) => res.redirect(req.user ? '/cotacoes' : '/entrar'));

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
    if (user.totp_enabled_at || extras.needsSetup(user)) return extras.startChallenge(req, res, user);
    sessions.login(res, user.id, req);
    res.redirect('/cotacoes');
  });

  app.get('/cadastro', (req, res) => {
    if (!cfg.allowSignup) return res.redirect('/entrar');
    send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', legal: privacy.published() }) });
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
    if (error) return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error, values, legal: privacy.published() }) }, 400);
    if (signupLimiter.blocked(req.ip, values.email)) {
      return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error: 'Muitas contas criadas deste lugar. Espere uma hora e tente de novo.', values }) }, 429);
    }
    signupLimiter.fail(req.ip, values.email);
    const r = db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)')
      .run(values.name, values.shop_name, values.email, hashPassword(password));
    if (privacy.published()) db.prepare('INSERT INTO terms_acceptances (user_id) VALUES (?)').run(r.lastInsertRowid);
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
    // O link de nova senha não pula a verificação em duas etapas.
    if (r.user.totp_enabled_at || extras.needsSetup(r.user)) return res.redirect('/entrar?ok=senha');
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
    let error = null;
    if (password.length < 8) error = 'A senha nova precisa ter pelo menos 8 caracteres.';
    else if (password !== String(req.body.password2 || '')) error = 'As duas senhas novas não são iguais.';
    else if (password === String(req.body.current)) error = 'A senha nova precisa ser diferente da atual.';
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

  // ---------- Cotações ----------

  app.get('/cotacoes', needLogin, (req, res) => {
    runRecurrences({ accountId: req.user.account_id });
    const store = req.user.store;
    const archived = req.query.arquivadas === '1';
    const q = searchText(req.query.q);
    const status = { abertas: 'aberta', encerradas: 'encerrada' }[req.query.situacao] || '';
    const found = store ? db.prepare('SELECT id, title, status FROM quotes WHERE user_id = ? AND store_id = ? AND (archived_at IS NULL) = ? ORDER BY id DESC')
      .all(req.user.account_id, store.id, archived ? 0 : 1).filter((x) => (!status || x.status === status) && matches(x.title, q)) : [];
    const pager = pageOf(req.query.pagina, found.length, 50);
    const ids = found.slice(pager.offset, pager.offset + pager.size).map((x) => x.id);
    const quotes = ids.length ? db.prepare(`SELECT q.*,
        (SELECT COUNT(*) FROM items i WHERE i.quote_id = q.id) AS item_count,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id) AS invited,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL) AS responded,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.declined_at IS NOT NULL) AS declined,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL
          AND (i.seen_at IS NULL OR i.seen_at < i.responded_at)) AS unseen,
        (SELECT COUNT(*) FROM orders o WHERE o.quote_id = q.id AND o.status != 'conferido') AS open_orders
      FROM quotes q WHERE q.id IN (${ids.map(() => '?').join(',')}) ORDER BY q.id DESC`).all(...ids) : [];
    const account = accountInfo(req.user.account_id);
    const n = Number(req.query.n) || 0;
    const ok = {
      senha: 'Senha nova salva.', loja: store ? `Agora você está na loja ${store.name}.` : null,
      arquivada: 'Cotação arquivada. Ela continua no histórico e nos relatórios.', desarquivada: 'Cotação de volta à lista.',
      arquivadas: n ? `${n === 1 ? '1 cotação arquivada' : `${n} cotações arquivadas`}. Elas continuam no histórico e nos relatórios.` : 'Nenhuma cotação para arquivar.',
    }[req.query.ok] || null;
    // Alerta de preço também na lista: quantos preços das cotações abertas subiram além do limite.
    const pct = req.user.price_alert_pct;
    const open = quotes.filter((q) => q.status === 'aberta' && q.responded);
    if (pct > 0 && open.length) {
      const lastPaid = lastPaidFor(db, req.user.account_id);
      for (const q of open) {
        const data = repo.load(q.id, req.user.account_id);
        q.alerts = priceAlerts(data.items, data.offers, lastPaid, pct).length;
      }
    }
    send(res, {
      title: archived ? 'Cotações arquivadas' : 'Cotações', user: req.user, flash: ok,
      body: v.quotesList({
        pager, q, situacao: status ? req.query.situacao : '', archived, archivedCount: hooks.archivedCount(req.user), oldClosed: hooks.oldClosedCount(req.user),
        expiring: hooks.expiringCount(req.user), ordersToday: hooks.todayOrderCount(req.user),
        quotes, account, user: req.user, storeBlocked: !storeOk(req.user, store),
        restock: extras.restockCount(req.user), approvals: req.user.perms.approve ? extras.approvalCount(req.user) : 0,
        deliveries: gestao.deliveryCount(req.user), shortlist: loja.shortListCount(req.user), issues: loja.openIssuesCount(req.user),
      }),
    });
  });

  // A loja pode criar cotações no plano atual? (Lojas além do limite do plano ficam só para consulta.)
  const storeIndex = (accountId, storeId) => storesOf(db, accountId).findIndex((st) => st.id === storeId);
  const storeOk = (user, store) => !!store && storeAllowed(accountInfo(user.account_id).limits, storeIndex(user.account_id, store.id));

  // Conta e cria na mesma transação, para duas abas não passarem do limite juntas.
  // fill(id) roda dentro da transação, para copiar itens e fornecedores.
  // Devolve { id }, ou { error: 'limite' } (cotações do mês) ou { error: 'loja' } (loja fora do plano).
  const createQuote = (accountId, storeId, title, fill, extra = {}) => db.transaction(() => {
    const info = accountInfo(accountId);
    if (!storeAllowed(info.limits, storeIndex(accountId, storeId))) return { error: 'loja' };
    if (!info.canCreate) return { error: 'limite' };
    const r = db.prepare('INSERT INTO quotes (user_id, store_id, title, recurrence_id) VALUES (?, ?, ?, ?)')
      .run(accountId, storeId, title, extra.recurrenceId ?? null);
    db.prepare(`INSERT INTO usage (account_id, month, quotes_created) VALUES (?, ?, 1)
      ON CONFLICT(account_id, month) DO UPDATE SET quotes_created = quotes_created + 1`).run(accountId, monthKey(cfg.now()));
    if (fill) fill(r.lastInsertRowid);
    return { id: r.lastInsertRowid };
  })();
  const limitRedirect = (res, r) => res.redirect(r.error === 'loja' ? '/planos?motivo=lojas' : '/planos?motivo=limite');

  app.post('/cotacoes', needLogin, (req, res) => {
    if (!req.user.store) return res.redirect('/cotacoes');
    const title = clean(req.body.title, 100) || 'Cotação sem nome';
    const r = createQuote(req.user.account_id, req.user.store.id, title);
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: req.user.store.id, quoteId: r.id, action: 'cotacao_criada' });
    res.redirect(`/cotacoes/${r.id}`);
  });

  // Carrega a cotação do usuário logado em req.data (ou 404). Só de lojas que a pessoa vê.
  // Abrir a cotação marca as respostas como vistas (o aviso do menu some).
  const loadQuote = (req, res, next) => {
    const id = Number(req.params.id);
    const data = Number.isInteger(id) ? repo.load(id, req.user.account_id) : null;
    if (!data || !req.user.storeIds.includes(data.quote.store_id)) return notFound(req, res);
    req.data = data;
    if (req.method === 'GET') {
      db.prepare(`UPDATE invites SET seen_at = datetime('now') WHERE quote_id = ? AND responded_at IS NOT NULL
        AND (seen_at IS NULL OR seen_at < responded_at)`).run(id);
    }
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
    desconto: 'Pedido de desconto anotado. Copie o texto ou abra o WhatsApp para mandar ao fornecedor.',
    aprovacao: 'Pedido de aprovação anotado. Quem aprova compras vê o aviso nos pedidos desta cotação.',
    enviado: 'Pedido marcado como enviado.',
    entregue: 'Pedido marcado como entregue. Confira os itens quando puder.',
    conferido: 'Conferência salva. A avaliação do fornecedor já foi atualizada.',
    abatido: 'Conferência salva. O valor do que faltou foi descontado das parcelas em aberto deste pedido.',
    comentario: 'Recado salvo. A equipe vê na conversa desta cotação.',
    comentario_apagado: 'Recado apagado.',
    desfeito: 'Envio desfeito. O pedido voltou a ser só um rascunho.',
    frete: 'Frete e pedido mínimo salvos.',
    divisao: 'Pronto: a escolha agora é a divisão mais barata com o frete.',
    codigo: 'Produto adicionado pelo código de barras.',
    bonificacao: 'Pronto: a escolha agora segue o menor preço por unidade contando a bonificação.',
    preferidos: 'Pronto: os itens agora são comprados dos fornecedores preferidos, onde eles deram preço.',
    direto: 'Pedido direto criado, com os preços anotados. Confira e marque como enviado quando mandar ao fornecedor.',
    recorrencia: 'Repetição automática ligada. A cotação nova aparece na lista no dia marcado, pronta para você mandar.',
    recorrencia_off: 'Repetição automática desligada.',
    faltas: (n) => `Cotação criada com ${n === 1 ? '1 item' : `${n} itens`} da lista de faltas. Confira as quantidades e chame os fornecedores.`,
    oferta: 'Oferta posta na cotação, com o preço desse fornecedor.',
    oferta_off: 'Oferta dispensada.',
    problema: 'Problema na entrega registrado. Copie o pedido de troca ou abra o WhatsApp para mandar ao fornecedor.',
    obs: 'Observações salvas. Elas aparecem no link de cada fornecedor e no pedido.',
    modelo: 'Lista salva como modelo. Ela fica em Cotações > Modelos de lista.',
    modelo_usado: 'Cotação criada com o modelo. Confira as quantidades e chame os fornecedores.',
    arquivada: 'Cotação arquivada: ela saiu da lista de cotações, mas continua no histórico, nos relatórios e na busca.',
    desarquivada: 'Cotação de volta à lista.',
    grupo: (n) => (n ? `${n === 1 ? '1 fornecedor do grupo foi chamado' : `${n} fornecedores do grupo foram chamados`}. Mande o link de cada um pelo WhatsApp.` : 'Todos os fornecedores desse grupo já estavam nesta cotação.'),
    agenda: 'Cotação criada com os produtos que você costuma comprar desse fornecedor, e ele já está chamado. Confira as quantidades e mande o link.',
    faltou: (n) => `Cotação criada com ${n === 1 ? 'o produto que faltou' : `os ${n} produtos que faltaram`}, chamando quem respondeu a cotação original. Confira e mande os links.`,
    validade: 'Validades salvas. Elas aparecem em Validades.',
    receber: 'Data para receber salva. Ela aparece no convite, no link de cada fornecedor e no pedido.',
    receber_off: 'Data para receber tirada.',
    anotada: 'Resposta anotada. Ela já entra na comparação, marcada como anotada por você.',
    taxa: 'Taxa salva. A comparação mostra quanto vale hoje cada proposta, pelo prazo de pagamento.',
    recebimento: 'Recebimento anotado. Ele aparece em Recebimento de mercadorias.',
  };
  const QUOTE_ERR = {
    prazo: 'Confira a data e a hora do prazo. Ela precisa ser no futuro.',
    lista: 'Não achamos nenhum produto no texto colado. Ponha um produto por linha.',
    nada: 'Marque pelo menos um produto da lista.',
    recorrencia: 'Escolha a frequência e o dia da repetição.',
    desconto: 'Escreva o que você quer pedir ao fornecedor, ou o total que você espera.',
    desconto_dobrado: 'Já existe um pedido de desconto esperando resposta deste fornecedor.',
    codigo: 'Confira o código de barras: use só os números, de 8 a 14 dígitos.',
    limite: 'Este pedido passa do limite de valor que você pode aprovar. Peça aprovação.',
    propostas: 'Esta cotação ainda não tem o mínimo de propostas que a conta pede. Espere mais respostas ou peça para quem aprova compras mandar o pedido.',
    motivo: 'Escreva o motivo da compra antes de mandar o pedido. A regra de compra da conta pede isso.',
    problema: 'Para registrar o problema, escolha o produto, o que houve e uma quantidade maior que zero.',
    modelo: 'A lista está vazia: ponha produtos antes de salvar como modelo.',
    modelos: 'Você chegou ao limite de 50 modelos. Apague um que não usa mais em Modelos de lista.',
    arquivar: 'Só dá para arquivar uma cotação encerrada.',
    grupo: 'Escolha um grupo de fornecedores.',
    recebimento: 'Só dá para anotar o recebimento depois de marcar o pedido como entregue.',
    temperatura: 'Confira as temperaturas: números de -40 a 40, como 4 ou -18.',
    validade: 'Confira as validades: use uma data e, se preencher, uma quantidade maior que zero.',
    receber: 'Confira a data para receber: ela não pode ser antes de hoje.',
    taxa: 'Confira a taxa: use um número de 0 a 20, como 1,5 para 1,5% ao mês.',
  };
  const quotePage = (req, res, tab, body) => {
    const cmp = cmpOf(req.data);
    const okMsg = QUOTE_OK[req.query.ok];
    const flash = typeof okMsg === 'function' ? okMsg(Number(req.query.n) || 0) : okMsg || null;
    const error = QUOTE_ERR[req.query.erro] || null;
    send(res, {
      title: req.data.quote.title, user: req.user, flash,
      body: [v.quoteHeader(req.data, cmp, tab, { now: cfg.now(), store: req.user.allStores.length > 1 ? storeName(req.data.quote.store_id) : null }),
        error ? v.errorBox(error) : '', body(cmp)],
    });
  };
  // Prazos de um toque só: hoje, amanhã e daqui a 2 dias, sem os que já passaram.
  const quickDeadlines = (now) => [['hoje18', 'Hoje às 18h', 0, 18], ['amanha12', 'Amanhã ao meio-dia', 1, 12], ['amanha18', 'Amanhã às 18h', 1, 18], ['dias2', 'Em 2 dias, às 18h', 2, 18]]
    .map(([id, label, days, hour]) => ({ id, label, when: spLocalToDate(`${spDay(new Date(now.getTime() + days * 24 * HOUR))}T${hour}:00`) }))
    .filter((d) => d.when && d.when > now);
  const deadlinePassed = (quote) => !!quote.deadline_at && sqlToDate(quote.deadline_at) <= cfg.now();
  const storeName = (id) => (db.prepare('SELECT name FROM stores WHERE id = ?').get(id) || {}).name || '';
  const recurrenceOf = (quote) => db.prepare(`SELECT * FROM recurrences WHERE active = 1 AND (source_quote_id = ? OR id = ?)
    ORDER BY id DESC LIMIT 1`).get(quote.id, quote.recurrence_id ?? -1) || null;

  app.get('/cotacoes/:id', needLogin, loadQuote, (req, res) => {
    const book = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(req.user.account_id);
    const inQuote = new Set(req.data.items.map((it) => itemKey(it.name, it.unit)));
    const products = listProducts(db, req.user.account_id).filter((p) => !inQuote.has(p.item_key) && !p.inactive_at);
    quotePage(req, res, 'lista', () => v.quoteEdit(req.data, {
      baseUrl: baseUrl(req), book, shop: shopName(req.user, req.data.quote), products,
      categories: categoryChoices(usedCategories(db, req.user.account_id)), perms: req.user.perms,
      recurrence: recurrenceOf(req.data.quote),
      scanCode: /^\d{8,14}$/.test(String(req.query.novo_codigo || '')) ? req.query.novo_codigo : null,
      activity: req.user.perms.seeLog ? listActivity(db, req.user.account_id, { quoteId: req.data.quote.id, limit: 20 }) : null,
      deadline: { input: sqlToSpInput(req.data.quote.deadline_at), text: spDeadlineText(req.data.quote.deadline_at), passed: deadlinePassed(req.data.quote), quick: quickDeadlines(cfg.now()) },
      suggestions: req.data.quote.status === 'aberta' && req.user.perms.edit ? gestao.suggestionsFor(req.user, req.data) : [],
      ratings: ratingsFor(db, req.user.account_id), comments: gestao.commentsOf(req.data.quote.id), me: req.user,
      extraBox: hooks.quoteGroupBox(req), statusExtra: opViews.archiveForm(req.data.quote, !!req.user.perms.edit),
      afterDeadline: hooks.needByBox(req), inviteExtra: hooks.inviteExtra(req),
    }));
  });

  // Prazo para os fornecedores responderem. Depois dele, o link para de aceitar respostas.
  app.post('/cotacoes/:id/prazo', needLogin, loadQuote, (req, res) => {
    if (req.body.acao === 'tirar') {
      db.prepare('UPDATE quotes SET deadline_at = NULL WHERE id = ?').run(req.data.quote.id);
      log(req, 'prazo_alterado', { detail: 'sem prazo' });
      return back(req, res, '?ok=semprazo');
    }
    const quick = quickDeadlines(cfg.now()).find((d) => d.id === req.body.atalho);
    const when = quick ? quick.when : spLocalToDate(req.body.deadline);
    if (!when || when <= cfg.now()) return back(req, res, '?erro=prazo#prazo');
    db.prepare('UPDATE quotes SET deadline_at = ? WHERE id = ?').run(toSqlUtc(when), req.data.quote.id);
    log(req, 'prazo_alterado', { detail: spDeadlineText(toSqlUtc(when)) });
    back(req, res, '?ok=prazo');
  });

  // Cotação nova com a mesma lista (e, se marcado, os mesmos fornecedores, com links novos).
  app.post('/cotacoes/:id/repetir', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const withSuppliers = req.body.fornecedores === 'on';
    const title = clean(`${quote.title} (nova)`, 100);
    const r = createQuote(req.user.account_id, quote.store_id, title, (newId) => {
      copyItems(newId, items);
      if (withSuppliers) copySuppliers(newId, invites.map((i) => i.supplier_id));
    });
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: quote.store_id, quoteId: r.id, action: 'cotacao_repetida', detail: quote.title });
    res.redirect(`/cotacoes/${r.id}?ok=repetida`);
  });

  const copyItems = (quoteId, items) => {
    const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, category, note, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
    items.forEach((it, i) => ins.run(quoteId, it.name, it.qty, it.unit, cleanCategory(it.category), clean(it.note, 120), i + 1));
  };
  const copySuppliers = (quoteId, supplierIds) => {
    const inv = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)');
    for (const sid of supplierIds) inv.run(quoteId, sid, newToken());
  };
  // Nome que vai nos textos para o fornecedor: o da conta, ou o da filial quando há mais de uma loja.
  const shopName = (user, quote) => (user.allStores.length > 1 ? storeName(quote.store_id) || user.shop_name : user.shop_name);

  const addItems = (quoteId, accountId, typed) => {
    // Nome de produto que já foi juntado a outro vira o nome que ficou.
    const list = currentNames(db, accountId, typed);
    const cats = categoryMap(db, accountId);
    const withCat = list.map((it) => ({ ...it, category: cleanCategory(it.category) || cats.get(itemKey(it.name, it.unit)) || '' }));
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM items WHERE quote_id = ?').get(quoteId).p;
    const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, category, note, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
    db.transaction(() => { withCat.forEach((it, i) => ins.run(quoteId, it.name, it.qty, it.unit, it.category, clean(it.note, 120), pos + i + 1)); })();
    rememberProducts(db, accountId, withCat);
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
      if (p) list.push({ name: p.name, unit: p.unit, qty: parseQty(qtys[`p${pid}`]) ?? p.qty, category: p.category });
    }
    if (!list.length) return back(req, res, '?erro=nada');
    addItems(req.data.quote.id, req.user.account_id, list);
    back(req, res, `?ok=adicionados&n=${list.length}`);
  });

  app.post('/cotacoes/:id/titulo', needLogin, loadQuote, (req, res) => {
    const title = clean(req.body.title, 100);
    if (title && title !== req.data.quote.title) {
      db.prepare('UPDATE quotes SET title = ? WHERE id = ?').run(title, req.data.quote.id);
      log(req, 'cotacao_renomeada', { detail: `${req.data.quote.title} → ${title}` });
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/status', needLogin, loadQuote, needApprove, (req, res) => {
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
    if (status !== req.data.quote.status) log(req, status === 'encerrada' ? 'cotacao_encerrada' : 'cotacao_reaberta');
    back(req, res);
  });

  app.post('/cotacoes/:id/excluir', needLogin, loadQuote, needApprove, (req, res) => {
    db.prepare('DELETE FROM quotes WHERE id = ?').run(req.data.quote.id);
    log(req, 'cotacao_excluida', { quoteId: null, detail: req.data.quote.title });
    res.redirect('/cotacoes');
  });

  app.post('/cotacoes/:id/itens/novo', needLogin, loadQuote, (req, res) => {
    const name = clean(req.body.name, 120);
    const qty = parseQty(req.body.qty) ?? 1;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) addItems(req.data.quote.id, req.user.account_id, [{ name, qty, unit, category: req.body.category }]);
    back(req, res);
  });

  app.post('/cotacoes/:id/itens', needLogin, loadQuote, (req, res) => {
    // Os campos usam chaves como "i12" para o parser não transformar em lista.
    const input = req.body.items && typeof req.body.items === 'object' ? req.body.items : {};
    const update = db.prepare('UPDATE items SET name = ?, qty = ?, unit = ?, category = ? WHERE id = ? AND quote_id = ?');
    const changed = [];
    db.transaction(() => {
      for (const it of req.data.items) {
        const row = input[`i${it.id}`];
        if (!row || typeof row !== 'object') continue;
        const name = clean(row.name, 120) || it.name;
        const qty = parseQty(row.qty) ?? it.qty;
        const unit = UNITS.includes(row.unit) ? row.unit : it.unit;
        const category = row.category === undefined ? it.category : cleanCategory(row.category);
        update.run(name, qty, unit, category, it.id, req.data.quote.id);
        if (name !== it.name || qty !== it.qty || unit !== it.unit || category !== it.category) changed.push({ name, qty, unit, category });
      }
    })();
    rememberProducts(db, req.user.account_id, changed);
    if (changed.length) log(req, 'itens_alterados', { detail: `${changed.length} ${changed.length === 1 ? 'item' : 'itens'}` });
    back(req, res);
  });

  app.post('/cotacoes/:id/itens/:itemId/remover', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM items WHERE id = ? AND quote_id = ?').run(Number(req.params.itemId), req.data.quote.id);
    back(req, res);
  });

  // Fornecedor com o mesmo nome (sem contar acento, maiúscula e pontuação) não é cadastrado de novo: usa o que já existe.
  const addSupplier = (accountId, name, phone) => {
    const key = itemKey(name, '');
    const old = db.prepare('SELECT id, name, phone FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY id').all(accountId)
      .find((s) => itemKey(s.name, '') === key);
    if (old) {
      if (!old.phone && phone) db.prepare('UPDATE suppliers SET phone = ? WHERE id = ?').run(phone, old.id);
      return { id: old.id, repeated: true };
    }
    return { id: db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(accountId, name, phone).lastInsertRowid, repeated: false };
  };

  app.post('/cotacoes/:id/convites', needLogin, loadQuote, (req, res) => {
    let supplierId = null;
    if (req.body.supplier_id) {
      const s = db.prepare('SELECT id FROM suppliers WHERE id = ? AND user_id = ? AND archived_at IS NULL').get(Number(req.body.supplier_id), req.user.account_id);
      supplierId = s ? s.id : null;
    } else {
      const name = clean(req.body.name, 80);
      if (name) {
        supplierId = addSupplier(req.user.account_id, name, clean(req.body.phone, 30)).id;
      }
    }
    if (supplierId) {
      const r = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)')
        .run(req.data.quote.id, supplierId, newToken());
      if (r.changes) log(req, 'fornecedor_chamado', { detail: db.prepare('SELECT name FROM suppliers WHERE id = ?').get(supplierId).name });
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/convites/:inviteId/remover', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((i) => i.id === Number(req.params.inviteId));
    if (inv) {
      db.prepare('DELETE FROM invites WHERE id = ? AND quote_id = ?').run(inv.id, req.data.quote.id);
      log(req, 'fornecedor_removido', { detail: inv.name });
    }
    back(req, res);
  });

  // Quadros a mais da comparação: preço-alvo e ofertas extras (loja) e preços mudados pelo fornecedor (compras).
  const comparisonExtras = (req, cmp) => {
    const ex = loja.comparisonExtras(req, cmp);
    return { ...ex, after: [ex.after, compras.priceChangesCard(req.data.quote.id), hooks.comparisonCards(req, cmp)] };
  };

  app.get('/cotacoes/:id/comparacao', needLogin, loadQuote, (req, res) => {
    const { quote, items, offers } = req.data;
    const pct = req.user.price_alert_pct;
    const lastPaid = lastPaidFor(db, req.user.account_id, { excludeQuoteId: quote.id, until: quote.closed_at });
    const alerts = priceAlerts(items, offers, lastPaid, pct);
    quotePage(req, res, 'comparacao', (cmp) => v.comparison(req.data, cmp, {
      alerts, pct, ratings: ratingsFor(db, req.user.account_id), counters: countersOf(quote.id),
      baseUrl: baseUrl(req), shop: shopName(req.user, quote), canAsk: quote.status === 'aberta',
      plan: splitPlan(items, offers, cmp.perItem), canEdit: req.user.perms.edit && quote.status === 'aberta',
      today: spDay(cfg.now()), budget: gestao.budgetForQuote(req.user, req.data, cmp), ...comparisonExtras(req, cmp),
    }));
  });

  // Frete, pedido mínimo e frete grátis de um fornecedor numa cotação (em branco: não informado).
  const moneyOrNull = (v) => (String(v ?? '').trim() === '' ? null : parseMoney(v));
  const saveTerms = (inviteId, body) => {
    if (!('freight' in body) && !('min_order' in body) && !('free_freight' in body)) return;
    db.prepare('UPDATE invites SET freight_cents = ?, min_order_cents = ?, free_freight_cents = ? WHERE id = ?')
      .run(moneyOrNull(body.freight), moneyOrNull(body.min_order), moneyOrNull(body.free_freight), inviteId);
  };

  app.post('/cotacoes/:id/convites/:inviteId/frete', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((i) => i.id === Number(req.params.inviteId));
    if (inv) {
      saveTerms(inv.id, req.body);
      log(req, 'frete_alterado', { detail: inv.name });
    }
    back(req, res, '/comparacao?ok=frete#frete');
  });

  // Usa a divisão mais barata contando frete e pedido mínimo: vira a escolha da comparação.
  app.post('/cotacoes/:id/divisao', needLogin, loadQuote, (req, res) => {
    const { items, offers } = req.data;
    const cmp = compare(items, offers, {});
    const plan = splitPlan(items, offers, cmp.perItem);
    if (plan.best && !plan.same) {
      const bestOf = new Map(cmp.perItem.filter((r) => r.best).map((r) => [r.item.id, r.best.offerId]));
      db.transaction(() => {
        db.prepare('DELETE FROM picks WHERE quote_id = ?').run(req.data.quote.id);
        const ins = db.prepare('INSERT INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)');
        for (const [itemId, offerId] of plan.best.assign) {
          if (bestOf.get(itemId) !== offerId) ins.run(req.data.quote.id, itemId, offerId);
        }
      })();
      log(req, 'escolha_alterada', { detail: `melhor divisão com frete, ${R(plan.best.total)}` });
    }
    back(req, res, '/comparacao?ok=divisao');
  });

  // ---------- Contraproposta (pedir desconto) ----------

  // Último pedido de desconto de cada fornecedor da cotação: Map(invite_id -> pedido).
  const countersOf = (quoteId) => {
    const map = new Map();
    for (const c of db.prepare(`SELECT c.* FROM counteroffers c JOIN invites i ON i.id = c.invite_id WHERE i.quote_id = ? ORDER BY c.id`).all(quoteId)) {
      map.set(c.invite_id, c);
    }
    return map;
  };
  const pendingCounter = (inviteId) => db.prepare('SELECT * FROM counteroffers WHERE invite_id = ? AND answer IS NULL ORDER BY id DESC LIMIT 1').get(inviteId) || null;
  const offerTotal = (items, prices) => items.reduce((a, it) => a + (prices[it.id] != null ? lineTotal(prices[it.id], it.qty) : 0), 0);

  app.post('/cotacoes/:id/convites/:inviteId/desconto', needLogin, loadQuote, (req, res) => {
    const inv = req.data.offers.find((o) => o.id === Number(req.params.inviteId));
    if (!inv || req.data.quote.status !== 'aberta') return back(req, res, '/comparacao');
    const message = clean(req.body.message, 300);
    const target = parseMoney(req.body.target);
    if (!message && !target) return back(req, res, `/comparacao?erro=desconto#desconto-${inv.id}`);
    if (pendingCounter(inv.id)) return back(req, res, `/comparacao?erro=desconto_dobrado#desconto-${inv.id}`);
    db.prepare(`INSERT INTO counteroffers (invite_id, message, target_cents, prev_total_cents, created_by) VALUES (?, ?, ?, ?, ?)`)
      .run(inv.id, message, target, offerTotal(req.data.items, inv.prices), req.user.name);
    log(req, 'desconto_pedido', { detail: inv.name });
    back(req, res, `/comparacao?ok=desconto#desconto-${inv.id}`);
  });

  app.post('/cotacoes/:id/convites/:inviteId/desconto/cancelar', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((o) => o.id === Number(req.params.inviteId));
    if (inv) db.prepare('DELETE FROM counteroffers WHERE invite_id = ? AND answer IS NULL').run(inv.id);
    back(req, res, '/comparacao');
  });

  // ---------- Repetição automática ----------

  app.post('/cotacoes/:id/recorrencia', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const current = recurrenceOf(quote);
    if (req.body.acao === 'desligar') {
      if (current) {
        db.prepare('UPDATE recurrences SET active = 0 WHERE id = ?').run(current.id);
        log(req, 'recorrencia_pausada', { detail: current.title });
      }
      return back(req, res, '?ok=recorrencia_off');
    }
    const frequency = req.body.frequencia === 'mensal' ? 'mensal' : req.body.frequencia === 'semanal' ? 'semanal' : '';
    const day = Number(frequency === 'mensal' ? req.body.dia_mes : req.body.dia_semana);
    if (!validRule(frequency, day) || !items.length) return back(req, res, '?erro=recorrencia#repetir');
    const rule = { frequency, day };
    const next = toSqlUtc(nextRun(rule, cfg.now()));
    const withSuppliers = req.body.fornecedores === 'on' ? 1 : 0;
    const snap = JSON.stringify(items.map((it) => ({ name: it.name, qty: it.qty, unit: it.unit, category: it.category, note: it.note || '' })));
    const sups = JSON.stringify(invites.map((i) => i.supplier_id));
    const title = quote.title.replace(/ \(\d{2}\/\d{2}\)$/, '').replace(/ \(nova\)$/, '');
    if (current) {
      db.prepare(`UPDATE recurrences SET frequency = ?, day = ?, with_suppliers = ?, next_run_at = ?, items_json = ?, suppliers_json = ?, last_error = ''
        WHERE id = ?`).run(frequency, day, withSuppliers, next, snap, sups, current.id);
    } else {
      db.prepare(`INSERT INTO recurrences (account_id, store_id, source_quote_id, title, frequency, day, with_suppliers, items_json, suppliers_json,
        next_run_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(req.user.account_id, quote.store_id, quote.id, title, frequency, day, withSuppliers, snap, sups, next, req.user.name);
    }
    log(req, 'recorrencia_criada', { detail: describeRule(rule) });
    back(req, res, '?ok=recorrencia');
  });

  // Cria as cotações recorrentes que chegaram no dia. Nada é mandado para os fornecedores: a cotação fica pronta na lista.
  function runRecurrences({ accountId = null } = {}) {
    const now = cfg.now();
    const nowSql = toSqlUtc(now);
    const due = accountId
      ? db.prepare('SELECT * FROM recurrences WHERE active = 1 AND next_run_at <= ? AND account_id = ?').all(nowSql, accountId)
      : db.prepare('SELECT * FROM recurrences WHERE active = 1 AND next_run_at <= ?').all(nowSql);
    let made = 0;
    for (const rec of due) {
      const next = nextRun({ frequency: rec.frequency, day: rec.day }, now);
      // Marca a próxima data antes de criar, para duas execuções juntas não criarem duas cotações.
      const claim = db.prepare('UPDATE recurrences SET next_run_at = ?, last_run_at = ? WHERE id = ? AND next_run_at = ? AND active = 1')
        .run(next ? toSqlUtc(next) : '9999-12-31 00:00:00', nowSql, rec.id, rec.next_run_at);
      if (!claim.changes) continue;
      const base = [rec.last_quote_id, rec.source_quote_id].map((id) => id && db.prepare('SELECT id FROM quotes WHERE id = ?').get(id)).find(Boolean);
      let items; let suppliers;
      if (base) {
        items = db.prepare('SELECT name, qty, unit, category, note FROM items WHERE quote_id = ? ORDER BY position, id').all(base.id);
        suppliers = db.prepare('SELECT supplier_id FROM invites WHERE quote_id = ? ORDER BY id').all(base.id).map((r) => r.supplier_id);
      } else {
        try { items = JSON.parse(rec.items_json); } catch { items = []; }
        try { suppliers = JSON.parse(rec.suppliers_json); } catch { suppliers = []; }
        suppliers = suppliers.filter((sid) => db.prepare('SELECT 1 FROM suppliers WHERE id = ? AND user_id = ?').get(sid, rec.account_id));
      }
      if (!items.length) {
        db.prepare('UPDATE recurrences SET last_error = ? WHERE id = ?').run('A lista de origem ficou vazia.', rec.id);
        continue;
      }
      const day = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
      const r = createQuote(rec.account_id, rec.store_id, clean(`${rec.title} (${day})`, 100), (id) => {
        copyItems(id, items);
        if (rec.with_suppliers) copySuppliers(id, suppliers);
      }, { recurrenceId: rec.id });
      if (r.error) {
        const msg = r.error === 'loja' ? 'Esta loja passou do limite de lojas do plano.' : 'As cotações do mês do plano acabaram.';
        db.prepare('UPDATE recurrences SET last_error = ? WHERE id = ?').run(msg, rec.id);
        continue;
      }
      db.prepare("UPDATE recurrences SET last_quote_id = ?, last_error = '' WHERE id = ?").run(r.id, rec.id);
      logActivity(db, { accountId: rec.account_id, storeId: rec.store_id, quoteId: r.id, action: 'cotacao_recorrente', detail: rec.title });
      made++;
    }
    return made;
  }
  app.runRecurrences = () => runRecurrences();

  const loadRecurrence = (req, res, next) => {
    const rec = db.prepare('SELECT * FROM recurrences WHERE id = ? AND account_id = ?').get(Number(req.params.rid), req.user.account_id);
    if (!rec || !req.user.storeIds.includes(rec.store_id)) return notFound(req, res);
    req.rec = rec;
    next();
  };

  app.get('/recorrencias', needLogin, (req, res) => {
    runRecurrences({ accountId: req.user.account_id });
    const list = db.prepare(`SELECT r.*, s.name AS store_name, q.title AS last_title FROM recurrences r
      LEFT JOIN stores s ON s.id = r.store_id LEFT JOIN quotes q ON q.id = r.last_quote_id
      WHERE r.account_id = ? ORDER BY r.active DESC, r.next_run_at`).all(req.user.account_id)
      .filter((r) => req.user.storeIds.includes(r.store_id));
    const ok = { pausada: 'Repetição pausada.', retomada: 'Repetição retomada.', apagada: 'Repetição apagada.' }[req.query.ok] || null;
    send(res, { title: 'Cotações recorrentes', user: req.user, flash: ok, body: v.recurrencesPage({ list, multiStore: req.user.allStores.length > 1 }) });
  });

  app.post('/recorrencias/:rid/:acao', needLogin, loadRecurrence, (req, res) => {
    const { rec } = req;
    const action = req.params.acao;
    if (action === 'pausar') {
      db.prepare('UPDATE recurrences SET active = 0 WHERE id = ?').run(rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_pausada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=pausada');
    }
    if (action === 'retomar') {
      const next = nextRun({ frequency: rec.frequency, day: rec.day }, cfg.now());
      db.prepare("UPDATE recurrences SET active = 1, next_run_at = ?, last_error = '' WHERE id = ?").run(toSqlUtc(next), rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_retomada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=retomada');
    }
    if (action === 'apagar') {
      db.prepare('DELETE FROM recurrences WHERE id = ?').run(rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_apagada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=apagada');
    }
    notFound(req, res);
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
    quotePage(req, res, 'pedidos', (cmp) => v.orders(req.data, cmp, {
      shop: shopName(req.user, req.data.quote), today: today(), saved: ordersOfQuote(db, req.data.quote.id), perms: req.user.perms,
      canSend: (total) => canSend(req.user, total), limit: req.user.approval_limit_cents, day: spDay(cfg.now()),
      store: loja.storeInfo(req.data.quote.store_id), extraFor: bothExtras(loja.issuesExtra(req), hooks.orderExtra(req)),
      gateFor: hooks.gateFor ? hooks.gateFor(req, cmp) : null,
    }));
  });

  // ---------- Situação dos pedidos ----------

  // Quem compra pede; quem aprova marca o pedido como enviado (é a aprovação).
  app.post('/cotacoes/:id/aprovacao', needLogin, loadQuote, (req, res) => {
    const already = !!req.data.quote.approval_requested_at;
    db.prepare(`UPDATE quotes SET approval_requested_at = datetime('now'), approval_requested_by = ? WHERE id = ?`).run(req.user.name, req.data.quote.id);
    log(req, 'aprovacao_pedida');
    if (!already) extras.notifyApprovers(req, req.data.quote, cmpOf(req.data));
    back(req, res, '/pedidos?ok=aprovacao');
  });

  // Aprovação por valor: quem aprova pode tudo; quem compra marca como enviado pedidos até o limite do dono.
  const canSend = (user, total) => user.perms.approve
    || (user.perms.edit && user.approval_limit_cents != null && total <= user.approval_limit_cents);

  app.post('/cotacoes/:id/pedidos/:inviteId/enviar', needLogin, loadQuote, (req, res) => {
    const cmp = cmpOf(req.data);
    const g = cmp.orders.find((o) => o.offer.id === Number(req.params.inviteId));
    if (!g) return back(req, res, '/pedidos');
    const full = g.total + freightFor(g.offer, g.total);
    if (!canSend(req.user, full)) {
      if (req.user.perms.edit && req.user.approval_limit_cents != null) return back(req, res, `/pedidos?erro=limite#pedido-${g.offer.id}`);
      return needApprove(req, res);
    }
    // Regras de compra da conta: mínimo de propostas e motivo quando não leva o menor preço.
    const gate = hooks.sendGate ? hooks.sendGate(req, g, cmp) : null;
    const motivo = clean(req.body.motivo, 300);
    if (gate && gate.block) return back(req, res, `/pedidos?erro=propostas#pedido-${g.offer.id}`);
    if (gate && gate.needNote && !motivo) return back(req, res, `/pedidos?erro=motivo#pedido-${g.offer.id}`);
    const id = sendOrder(db, req.data.quote.id, { ...g, quoteTitle: req.data.quote.title }, {
      by: req.user.name, now: cfg.now(), approvedBy: req.user.perms.approve ? req.user.name : '',
      accountId: req.user.account_id, storeId: req.data.quote.store_id,
    });
    if (id) {
      log(req, req.user.perms.approve ? 'pedido_enviado' : 'pedido_enviado_limite', { detail: `${g.offer.name}, ${R(full)}` });
      if (gate && motivo) {
        db.prepare('UPDATE orders SET rule_note = ? WHERE id = ?').run(motivo, id);
        log(req, 'compra_com_motivo', { detail: `${g.offer.name}: ${motivo}` });
      }
      const sent = new Set(db.prepare('SELECT invite_id FROM orders WHERE quote_id = ?').all(req.data.quote.id).map((o) => o.invite_id));
      if (cmp.orders.every((o) => sent.has(o.offer.id))) {
        db.prepare(`UPDATE quotes SET approval_requested_at = NULL, approval_requested_by = '' WHERE id = ?`).run(req.data.quote.id);
      }
    }
    back(req, res, `/pedidos?ok=enviado#pedido-${g.offer.id}`);
  });

  const loadOrder = (req, res, next) => {
    const order = ordersOfQuote(db, req.data.quote.id).find((o) => o.id === Number(req.params.orderId));
    if (!order) return notFound(req, res);
    req.order = order;
    next();
  };
  const supplierOf = (order) => (db.prepare('SELECT name FROM suppliers WHERE id = ?').get(order.supplier_id) || {}).name || '';

  app.post('/cotacoes/:id/pedidos/:orderId/entregue', needLogin, loadQuote, loadOrder, (req, res) => {
    if (req.order.status === 'enviado') {
      db.prepare(`UPDATE orders SET status = 'entregue', delivered_at = ? WHERE id = ?`).run(toSqlUtc(cfg.now()), req.order.id);
      log(req, 'pedido_entregue', { detail: supplierOf(req.order) });
    }
    back(req, res, `/pedidos?ok=entregue#pedido-${req.order.invite_id}`);
  });

  app.post('/cotacoes/:id/pedidos/:orderId/conferir', needLogin, loadQuote, loadOrder, (req, res) => {
    const input = req.body.l && typeof req.body.l === 'object' ? req.body.l : {};
    const received = {};
    for (const l of req.order.lines) {
      const row = input[`l${l.id}`];
      if (!row || typeof row !== 'object') continue;
      const q = String(row.qty ?? '').trim() === '' ? null : parseQty(row.qty) ?? (String(row.qty).trim() === '0' ? 0 : null);
      received[l.id] = { qty: q, note: clean(row.note, 200) };
    }
    const score = Number(req.body.score);
    saveCheck(db, req.order, {
      received, score: Number.isInteger(score) && score >= 1 && score <= 5 ? score : null,
      note: clean(req.body.note, 500), by: req.user.name, now: cfg.now(), accountId: req.user.account_id,
    });
    const missing = db.prepare('SELECT COUNT(*) AS c FROM order_lines WHERE order_id = ? AND qty_received < qty').get(req.order.id).c;
    log(req, 'pedido_conferido', { detail: `${supplierOf(req.order)}${missing ? `, ${missing} ${missing === 1 ? 'item faltando' : 'itens faltando'}` : ', tudo certo'}` });
    const after = db.prepare('SELECT abated_cents FROM orders WHERE id = ?').get(req.order.id);
    const abatedNow = after.abated_cents > req.order.abated_cents;
    if (abatedNow) log(req, 'falta_abatida', { detail: `${supplierOf(req.order)}, ${R(after.abated_cents)}` });
    back(req, res, `/pedidos?ok=${abatedNow ? 'abatido' : 'conferido'}#pedido-${req.order.invite_id}`);
  });

  app.post('/cotacoes/:id/pedidos/:orderId/desfazer', needLogin, loadQuote, needApprove, loadOrder, (req, res) => {
    if (req.order.status === 'enviado') {
      db.prepare('DELETE FROM orders WHERE id = ?').run(req.order.id);
      log(req, 'pedido_desfeito', { detail: supplierOf(req.order) });
    }
    back(req, res, '/pedidos?ok=desfeito');
  });

  app.get('/cotacoes/:id/pedidos/:inviteId/imprimir', needLogin, loadQuote, (req, res) => {
    const g = cmpOf(req.data).orders.find((o) => o.offer.id === Number(req.params.inviteId));
    if (!g) return notFound(req, res);
    send(res, {
      title: `Pedido ${g.offer.name}`, user: req.user, bare: true,
      body: v.printOrder(req.data, g, { shop: shopName(req.user, req.data.quote), today: today(), store: loja.storeInfo(req.data.quote.store_id) }),
    });
  });

  // ---------- Fornecedores cadastrados ----------

  app.get('/fornecedores', needLogin, (req, res) => {
    const suppliers = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM invites i WHERE i.supplier_id = s.id) AS uses
      FROM suppliers s WHERE s.user_id = ? ORDER BY s.name`).all(req.user.account_id);
    send(res, {
      title: 'Fornecedores', user: req.user,
      flash: { portal: 'Link do portal pronto. Copie e mande ao fornecedor.', portal_off: 'Portal desligado. O link antigo não abre mais.', repetido: 'Esse fornecedor já estava na lista, então não foi cadastrado de novo.' }[req.query.ok] || null,
      body: v.suppliersBook({
        suppliers, ratings: ratingsFor(db, req.user.account_id), baseUrl: baseUrl(req), shop: req.user.shop_name, canEdit: req.user.perms.edit,
      }),
    });
  });

  app.post('/fornecedores', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    const r = name ? addSupplier(req.user.account_id, name, clean(req.body.phone, 30)) : null;
    res.redirect(r && r.repeated ? `/fornecedores?ok=repetido#fornecedor-${r.id}` : '/fornecedores');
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
    const all = productSummary(historyRows(db, req.user.account_id, null, req.user.storeFilter));
    const q = searchText(req.query.q);
    const found = all.filter((p) => matches(`${p.name} ${p.last ? p.last.supplier_name : ''}`, q));
    const pager = pageOf(req.query.pagina, found.length, 100);
    send(res, {
      title: 'Histórico de preços', user: req.user,
      body: v.historyIndex({ products: found.slice(pager.offset, pager.offset + pager.size), total: all.length, q, pager }),
    });
  });

  app.get('/historico.csv', needLogin, (req, res) => {
    const rows = [['Data', 'Cotação', 'Produto', 'Unidade', 'Quantidade', 'Fornecedor', 'Preço', 'Comprado']];
    for (const r of historyRows(db, req.user.account_id, null, req.user.storeFilter)) {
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
    // Notas fiscais não entram: a economia compara preços cotados, e a nota tem um preço só.
    const rows = historyRows(db, req.user.account_id, null, req.user.storeFilter)
      .filter((r) => r.source !== 'nfe' && r.recorded_at >= from && r.recorded_at < to);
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

  const productsPage = (req, res, extra = {}, status = 200) => {
    const all = listProducts(db, req.user.account_id, 5000);
    const active = all.filter((p) => !p.inactive_at);
    const q = searchText(req.query.q);
    const low = req.query.so === 'acabando';
    const isLow = (p) => p.stock_qty != null && p.min_qty != null && p.stock_qty <= p.min_qty;
    // Já na ordem das categorias, para um grupo não se repetir em páginas diferentes sem motivo.
    const found = groupByCategory(active.filter((p) => (!low || isLow(p)) && matches(`${p.name} ${p.category || ''} ${p.barcode || ''}`, q))).flatMap((g) => g.rows);
    const pager = pageOf(req.query.pagina, found.length, 50);
    send(res, {
      title: 'Produtos', user: req.user,
      body: v.productsPage({
        q, low, pager, total: active.length, lowCount: active.filter(isLow).length,
        products: found.slice(pager.offset, pager.offset + pager.size), inactive: all.filter((p) => p.inactive_at),
        categories: categoryChoices(usedCategories(db, req.user.account_id)), ...extra,
      }),
    }, status);
  };

  // Volta para a mesma busca e página de onde a pessoa salvou o produto.
  const productsBack = (req) => {
    const p = new URLSearchParams(typeof req.body.volta === 'string' ? req.body.volta.slice(0, 300) : '');
    return href('/produtos', { q: searchText(p.get('q')), so: p.get('so') === 'acabando' ? 'acabando' : '', pagina: /^\d{1,5}$/.test(p.get('pagina') || '') ? p.get('pagina') : '' });
  };
  const PRODUCT_OK = {
    fora: 'Produto marcado como fora de linha. Ele saiu das sugestões e da lista para pôr na cotação.',
    volta: 'Produto de volta à lista de compras.',
    juntos: 'Já havia um produto com esse nome. Os dois viraram um só, com o estoque somado.',
    existe: 'Já existe outro produto com esse nome e essa unidade, então o nome e a unidade não mudaram: peça ao dono ou a quem aprova para juntar os dois. As outras mudanças foram salvas.',
  };
  app.get('/produtos', needLogin, (req, res) => productsPage(req, res, { saved: PRODUCT_OK[req.query.ok] || null }));

  app.post('/produtos', needLogin, (req, res) => {
    const name = clean(req.body.name, 120);
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) rememberProducts(db, req.user.account_id, currentNames(db, req.user.account_id, [{ name, unit, qty: parseQty(req.body.qty) ?? 1, category: req.body.category }]));
    res.redirect('/produtos');
  });

  app.post('/produtos/:pid(\\d+)', needLogin, (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.params.pid), req.user.account_id);
    if (!p) return res.redirect(productsBack(req));
    const name = clean(req.body.name, 120) || p.name;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : p.unit;
    const qty = parseQty(req.body.qty) ?? p.qty;
    const category = req.body.category === undefined ? p.category : cleanCategory(req.body.category);
    const key = itemKey(name, unit);
    // Código de barras, estoque e mínimo: em branco, deixa de controlar.
    const code = String(req.body.barcode ?? p.barcode).replace(/\D/g, '');
    const barcode = /^\d{8,14}$/.test(code) ? code : '';
    const qtyOrNull = (v, old) => (v === undefined ? old : String(v).trim() === '' ? null : (parseQty(v) ?? (String(v).trim() === '0' ? 0 : old)));
    const stock = qtyOrNull(req.body.stock_qty, p.stock_qty);
    const min = qtyOrNull(req.body.min_qty, p.min_qty);
    // Preço-alvo de compra e preço de venda: em branco, tira; valor que não dá para ler, mantém o que estava.
    const centsOrNull = (v, old) => (v === undefined ? old : String(v).trim() === '' ? null : (parseMoney(v) ?? old));
    const target = centsOrNull(req.body.target, p.target_cents);
    const sale = centsOrNull(req.body.sale, p.sale_cents);
    // O nome novo já é de outro produto: os dois viram um só, sem perder o histórico nem o estoque.
    // Sem permissão para juntar, o nome fica como estava.
    const twin = key !== p.item_key ? db.prepare('SELECT id FROM products WHERE account_id = ? AND item_key = ?').get(req.user.account_id, key) : null;
    const join = !!twin && req.user.perms.approve;
    const kept = twin && !join ? { name: p.name, unit: p.unit, key: p.item_key } : { name, unit, key };
    db.transaction(() => {
      if (barcode) db.prepare(`UPDATE products SET barcode = '' WHERE account_id = ? AND barcode = ? AND id != ?`).run(req.user.account_id, barcode, p.id);
      db.prepare(`UPDATE products SET barcode = ?, min_qty = ?, stock_qty = ?,
        stock_updated_at = CASE WHEN COALESCE(stock_qty, -1) != COALESCE(?, -1) THEN datetime('now') ELSE stock_updated_at END WHERE id = ?`)
        .run(barcode, min, stock, stock, p.id);
      db.prepare(`UPDATE products SET target_cents = ?, sale_cents = ?,
        sale_updated_at = CASE WHEN COALESCE(sale_cents, -1) != COALESCE(?, -1) THEN datetime('now') ELSE sale_updated_at END WHERE id = ?`)
        .run(target, sale, sale, p.id);
      if (join) {
        const r = mergeProducts(db, req.user.account_id, p.id, twin.id, { renaming: true });
        logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'produtos_juntados', detail: `${r.keep.name} → ${r.drop.name}` });
      }
      db.prepare('UPDATE products SET name = ?, unit = ?, qty = ?, item_key = ?, category = ? WHERE id = ?').run(kept.name, kept.unit, qty, kept.key, category, p.id);
      // Itens de cotações abertas com o mesmo produto ganham a categoria também.
      if (category !== p.category) {
        db.prepare(`UPDATE items SET category = ? WHERE quote_id IN (SELECT id FROM quotes WHERE user_id = ? AND status = 'aberta')
          AND lower(name) = lower(?) AND unit = ?`).run(category, req.user.account_id, kept.name, kept.unit);
      }
    })();
    res.redirect(twin ? `/produtos?ok=${join ? 'juntos' : 'existe'}&q=${encodeURIComponent(kept.name)}` : productsBack(req));
  });

  app.post('/produtos/:pid(\\d+)/excluir', needLogin, (req, res) => {
    db.prepare('DELETE FROM products WHERE id = ? AND account_id = ?').run(Number(req.params.pid), req.user.account_id);
    res.redirect(productsBack(req));
  });

  app.get('/historico/produto', needLogin, (req, res) => {
    const key = String(req.query.k || '').slice(0, 300);
    const rows = historyRows(db, req.user.account_id, key, req.user.storeFilter);
    if (!rows.length) return notFound(req, res);
    send(res, { title: rows[rows.length - 1].item_name, user: req.user, body: v.historyItem({ rows, stats: supplierStats(rows) }) });
  });

  // ---------- Conta: alerta de preço ----------

  app.get('/conta', needLogin, (req, res) => {
    send(res, {
      title: 'Conta', user: req.user,
      body: v.accountPage({
        user: req.user, account: accountInfo(req.user.account_id), saved: req.query.ok === 'senha' ? 'Senha trocada. Os outros aparelhos foram desconectados.' : req.query.ok ? 'Alterações salvas.' : null, mailOn: mail.enabled(),
        error: req.query.erro === 'limite' ? 'Confira o valor do limite de aprovação (por exemplo 500,00) ou deixe em branco.' : null,
      }),
    });
  });

  // Aviso por e-mail quando um fornecedor responde (cada pessoa liga ou desliga o seu).
  app.post('/conta/avisos', needLogin, (req, res) => {
    db.prepare('UPDATE users SET notify_email = ? WHERE id = ?').run(req.body.notify === 'on' ? 1 : 0, req.user.id);
    res.redirect('/conta?ok=1');
  });

  // ---------- Relatórios de gasto ----------

  app.get('/relatorios', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const span = req.query.meses === '12' ? 12 : 6;
    const months = [];
    for (let i = span - 1; i >= 0; i--) months.push(shiftMonth(current, -i));
    const [from] = spMonthRange(months[0]);
    const [, to] = spMonthRange(current);
    const storeId = Number(req.query.loja);
    const store = req.user.stores.find((st) => st.id === storeId) || null;
    const ids = store ? [store.id] : req.user.storeFilter;
    const rows = historyRows(db, req.user.account_id, null, ids).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
    const cats = categoryMap(db, req.user.account_id);
    send(res, {
      title: 'Relatórios', user: req.user,
      body: v.reportsPage({
        span, store, stores: req.user.stores, months: reports.byMonth(rows, months),
        suppliers: reports.bySupplier(rows), products: reports.byProduct(rows).slice(0, 30),
        categories: reports.byCategory(rows, (k) => cats.get(k)), total: rows.reduce((a, r) => a + lineTotal(r.price_cents, r.qty), 0),
      }),
    });
  });

  app.get('/relatorios.csv', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const span = req.query.meses === '12' ? 12 : 6;
    const [from] = spMonthRange(shiftMonth(current, -(span - 1)));
    const [, to] = spMonthRange(current);
    const rows = historyRows(db, req.user.account_id, null, req.user.storeFilter).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
    const storeNames = new Map(req.user.allStores.map((st) => [st.id, st.name]));
    const cats = categoryMap(db, req.user.account_id);
    const out = [['Data', 'Loja', 'Origem', 'Produto', 'Categoria', 'Unidade', 'Quantidade', 'Fornecedor', 'Preço', 'Total']];
    for (const r of rows) {
      const d = sqlToDate(r.recorded_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      out.push([d, storeNames.get(r.store_id) || '', r.quote_title, r.item_name, cats.get(r.item_key) || '', r.unit, csvNumber(r.qty), r.supplier_name,
        csvMoney(r.price_cents), csvMoney(lineTotal(r.price_cents, r.qty))]);
    }
    sendCsv(res, `gastos-${span}-meses.csv`, out);
  });

  // ---------- Lojas (filiais) ----------

  app.post('/loja', needLogin, (req, res) => {
    const st = req.user.stores.find((x) => x.id === Number(req.body.store_id));
    if (st) db.prepare('UPDATE users SET current_store_id = ? WHERE id = ?').run(st.id, req.user.id);
    res.redirect(303, '/cotacoes?ok=loja');
  });

  const storesPage = (req, res, extra = {}, status = 200) => {
    const account = accountInfo(req.user.account_id);
    const list = storesOf(db, req.user.account_id).map((st, i) => ({
      ...st, allowed: storeAllowed(account.limits, i),
      quotes: db.prepare('SELECT COUNT(*) AS c FROM quotes WHERE store_id = ?').get(st.id).c,
      members: db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ? AND store_id = ?').get(req.user.account_id, st.id).c,
    }));
    const ok = {
      criada: 'Loja criada. Troque de loja no alto da tela para montar as cotações dela.', salva: 'Nome salvo.', excluida: 'Loja excluída.',
      entrega: 'Dados de entrega salvos. Eles já aparecem no link do fornecedor e nos pedidos desta loja.',
    }[req.query.ok] || null;
    send(res, {
      title: 'Lojas', user: req.user, flash: ok,
      body: v.storesPage({ stores: list, account, limit: storeLimit(account.limits), proLabel: ps().plans.pro.label, ...extra }),
    }, status);
  };

  app.get('/lojas', needLogin, ownerOnly, (req, res) => storesPage(req, res));

  app.post('/lojas', needLogin, ownerOnly, (req, res) => {
    const name = clean(req.body.name, 80);
    const account = accountInfo(req.user.account_id);
    const limit = storeLimit(account.limits);
    const count = storesOf(db, req.user.account_id).length;
    let error = null;
    if (!name) error = 'Dê um nome à loja.';
    else if (limit != null && count >= limit) {
      error = limit === 1 ? `O plano ${account.limits.label} tem uma loja só. Assine o ${ps().plans.pro.label} para cadastrar filiais.`
        : `O plano ${account.limits.label} permite até ${limit} lojas.`;
    }
    if (error) return storesPage(req, res, { error, value: name }, 400);
    const id = db.prepare('INSERT INTO stores (account_id, name) VALUES (?, ?)').run(req.user.account_id, name).lastInsertRowid;
    logActivity(db, { user: req.user, storeId: id, action: 'loja_criada', detail: name });
    res.redirect(303, '/lojas?ok=criada');
  });

  const loadStore = (req, res, next) => {
    const st = db.prepare('SELECT * FROM stores WHERE id = ? AND account_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!st) return notFound(req, res);
    req.store = st;
    next();
  };

  app.post('/lojas/:sid', needLogin, ownerOnly, loadStore, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name && name !== req.store.name) {
      db.prepare('UPDATE stores SET name = ? WHERE id = ?').run(name, req.store.id);
      logActivity(db, { user: req.user, storeId: req.store.id, action: 'loja_renomeada', detail: `${req.store.name} → ${name}` });
    }
    res.redirect(303, '/lojas?ok=salva');
  });

  // Endereço, horário de recebimento e recado para a entrega: vão no link do fornecedor e no pedido.
  app.post('/lojas/:sid/entrega', needLogin, ownerOnly, loadStore, (req, res) => {
    const doc = String(req.body.doc ?? '').replace(/\D/g, '');
    if (doc && doc.length !== 11 && doc.length !== 14) {
      return storesPage(req, res, { error: 'O CNPJ precisa ter 14 números (ou o CPF, 11). Deixe em branco se não quiser informar.', errorStore: req.store.id }, 400);
    }
    db.prepare('UPDATE stores SET doc = ?, phone = ?, address = ?, hours = ?, delivery_note = ? WHERE id = ?').run(
      doc, clean(req.body.phone, 30), clean(req.body.address, 200), clean(req.body.hours, 120), clean(req.body.delivery_note, 200), req.store.id,
    );
    logActivity(db, { user: req.user, storeId: req.store.id, action: 'loja_entrega', detail: req.store.name });
    res.redirect(303, '/lojas?ok=entrega');
  });

  app.post('/lojas/:sid/excluir', needLogin, ownerOnly, loadStore, (req, res) => {
    const all = storesOf(db, req.user.account_id);
    const hasQuotes = db.prepare('SELECT 1 FROM quotes WHERE store_id = ? LIMIT 1').get(req.store.id);
    if (all[0].id === req.store.id) return storesPage(req, res, { error: 'A loja principal não pode ser excluída.' }, 400);
    if (hasQuotes) return storesPage(req, res, { error: `A loja ${req.store.name} tem cotações. Exclua as cotações dela antes.` }, 400);
    const members = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ? AND store_id = ?').get(req.user.account_id, req.store.id).c;
    if (members) return storesPage(req, res, { error: `Há pessoas da equipe só na loja ${req.store.name}. Mude a loja delas em Equipe antes de excluir.` }, 400);
    db.transaction(() => {
      db.prepare('DELETE FROM team_invites WHERE store_id = ?').run(req.store.id);
      db.prepare('DELETE FROM stores WHERE id = ?').run(req.store.id);
    })();
    logActivity(db, { user: req.user, storeId: null, action: 'loja_excluida', detail: req.store.name });
    res.redirect(303, '/lojas?ok=excluida');
  });

  // ---------- Registro de atividade ----------

  app.get('/atividade', needLogin, needLog, (req, res) => {
    const people = db.prepare('SELECT id, name FROM users WHERE id = ? OR owner_id = ? ORDER BY name').all(req.user.account_id, req.user.account_id);
    const who = people.find((p) => p.id === Number(req.query.pessoa)) || null;
    const filter = { storeIds: req.user.storeFilter, userId: who ? who.id : null };
    const pager = pageOf(req.query.pagina, countActivity(db, req.user.account_id, filter), 100);
    const list = listActivity(db, req.user.account_id, { ...filter, limit: pager.size, offset: pager.offset });
    send(res, { title: 'Atividade', user: req.user, body: v.activityPage({ list, people, who, pager, multiStore: req.user.allStores.length > 1 }) });
  });

  // ---------- Notas fiscais de compra (XML da NF-e) ----------

  const notesPage = (req, res, extra = {}, status = 200) => {
    const list = db.prepare(`SELECT n.*, s.name AS store_name, (SELECT COUNT(*) FROM price_history h WHERE h.nfe_id = n.id) AS lines
      FROM nfe_imports n LEFT JOIN stores s ON s.id = n.store_id WHERE n.account_id = ? AND n.status = 'importada' ORDER BY n.id DESC LIMIT 100`)
      .all(req.user.account_id).filter((n) => !req.user.storeFilter || req.user.storeFilter.includes(n.store_id));
    const ok = { importada: (n) => `Nota importada: ${n === 1 ? '1 preço entrou' : `${n} preços entraram`} no histórico.`, desfeita: () => 'Importação desfeita. Os preços da nota saíram do histórico.' }[req.query.ok];
    send(res, {
      title: 'Notas fiscais', user: req.user, flash: ok ? ok(Number(req.query.n) || 0) : null,
      body: v.notesPage({ list, multiStore: req.user.allStores.length > 1, pendingCount: compras.pendingInvoiceCount(req.user), ...extra }),
    }, status);
  };

  app.get('/notas', needLogin, (req, res) => notesPage(req, res));

  app.post('/notas', needLogin, (req, res) => {
    let xml = String(req.body.xml || '');
    if (!xml.trim() && req.body.xml_b64) {
      try { xml = Buffer.from(String(req.body.xml_b64), 'base64').toString('utf8'); } catch { xml = ''; }
    }
    if (!xml.trim()) return notesPage(req, res, { error: 'Escolha o arquivo XML da nota ou cole o conteúdo dele.' }, 400);
    let parsed;
    try {
      parsed = parseNfe(xml);
    } catch (err) {
      if (!(err instanceof NfeError)) console.error(err);
      return notesPage(req, res, { error: err instanceof NfeError ? err.message : 'Não deu para ler este arquivo como nota fiscal (NF-e).' }, 400);
    }
    if (!req.user.store) return res.redirect('/notas');
    const r = nfeImport.savePreview(db, { accountId: req.user.account_id, storeId: req.user.store.id, parsed, by: req.user.name });
    if (r.duplicate) return notesPage(req, res, { error: `Esta nota (número ${r.duplicate.number}) já foi importada em ${r.duplicate.imported_at ? sqlToDate(r.duplicate.imported_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'outra vez'}.` }, 409);
    res.redirect(303, `/notas/${r.id}`);
  });

  const loadNote = (req, res, next) => {
    const imp = nfeImport.loadImport(db, Number(req.params.nid), req.user.account_id);
    if (!imp || (req.user.storeFilter && !req.user.storeFilter.includes(imp.store_id))) return notFound(req, res);
    req.note = imp;
    next();
  };

  app.get('/notas/:nid', needLogin, loadNote, (req, res) => {
    const imp = req.note;
    if (imp.status === 'importada') {
      const rows = db.prepare('SELECT * FROM price_history WHERE nfe_id = ? ORDER BY id').all(imp.id);
      return send(res, { title: `Nota ${imp.number}`, user: req.user, body: [v.noteDone({ imp, rows }), hooks.noteExtra(req, imp), loja.noteCheck(req, imp)] });
    }
    const products = listProducts(db, req.user.account_id, 2000);
    const suppliers = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY name').all(req.user.account_id);
    // Com ?custo=real o preço já vem com IPI, ICMS-ST, frete e outras despesas da nota rateados em cada item.
    const real = req.query.custo === 'real';
    const lines = imp.items.map((line) => ({
      ...line, suggestion: nfeImport.suggestProduct(products, line), priceCents: real && line.realUnitCents != null ? line.realUnitCents : line.unitCents,
    }));
    send(res, {
      title: `Conferir nota ${imp.number}`, user: req.user,
      body: [hooks.noteExtra(req, imp), v.notePreview({
        imp, lines, products, suppliers, supplierMatch: nfeImport.suggestSupplier(suppliers, imp.supplier_name),
        categories: categoryChoices(usedCategories(db, req.user.account_id)),
      }), loja.noteCheck(req, imp)],
    });
  });

  app.post('/notas/:nid/importar', needLogin, loadNote, (req, res) => {
    const imp = req.note;
    if (imp.status !== 'rascunho') return res.redirect(303, `/notas/${imp.id}`);
    const input = req.body.l && typeof req.body.l === 'object' ? req.body.l : {};
    const choices = imp.items.map((line, i) => {
      const row = input[`l${i}`] && typeof input[`l${i}`] === 'object' ? input[`l${i}`] : {};
      const action = row.acao === 'ignorar' || row.acao === 'novo' ? row.acao : Number.isInteger(Number(row.acao)) && row.acao !== '' ? Number(row.acao) : 'novo';
      return {
        action, unitCents: parseMoney(row.preco) ?? undefined, name: clean(row.nome, 120),
        unit: UNITS.includes(row.unidade) ? row.unidade : line.unit, category: row.categoria,
      };
    });
    const sid = Number(req.body.supplier_id);
    const supplier = Number.isInteger(sid) && sid > 0 ? { id: sid } : { name: clean(req.body.supplier_name, 80) };
    const n = nfeImport.confirmImport(db, imp, { choices, supplier, by: req.user.name });
    logActivity(db, { user: req.user, storeId: imp.store_id, action: 'nota_importada', detail: `nº ${imp.number}, ${imp.supplier_name}` });
    res.redirect(303, `/notas?ok=importada&n=${n}`);
  });

  app.post('/notas/:nid/excluir', needLogin, loadNote, (req, res) => {
    nfeImport.deleteImport(db, req.note);
    res.redirect(303, req.note.status === 'importada' ? '/notas?ok=desfeita' : '/notas');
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
        payments: billing.recentPayments(req.user.account_id), limitHit: req.query.motivo === 'limite', storesHit: req.query.motivo === 'lojas',
        stores: storesOf(db, req.user.account_id).length, ...extra,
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
    let error = null;
    if (password.length < 8) error = 'A senha precisa ter pelo menos 8 caracteres.';
    else if (acc.members + 1 >= acc.limits.users) error = 'A loja não tem mais acessos livres no plano atual. Fale com quem mandou o convite.';
    else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(inv.email)) error = 'Já existe uma conta com esse e-mail.';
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

  // ---------- Administração (só para quem administra o sistema) ----------

  // Para os outros, a área nem aparece: responde como página que não existe.
  const adminOnly = (req, res, next) => (req.user && req.user.isAdmin ? next() : notFound(req, res));
  privacy = registerPrivacidade(app, {
    db, cfg, send, needUser, needLogin, adminOnly, notFound, forbidden, clean, logActivity, mail, messages, checkPassword, isAdmin,
  });
  const ADMIN_OK = {
    planos: 'Planos salvos. Já valem para todas as lojas.',
    padrao: 'Planos voltaram aos valores do arquivo .env do servidor.',
    pix: 'Cobrança salva.',
    ambiente: 'Cobrança salva. Como o ambiente mudou, envie o Client ID, o Client Secret e o certificado deste ambiente.',
    apagado: 'Cobrança apagada da tela. Agora vale o que estiver no arquivo .env do servidor.',
    loja: 'Plano da loja alterado.',
    duas_etapas: 'Verificação em duas etapas desligada para essa loja. O dono entra só com a senha e pode ligar de novo em Conta.',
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
        days, proShops, pixPaid, allPaid, unconfirmed, backup: cfg.backupStatus ? cfg.backupStatus() : null,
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
    const q = searchText(req.query.q);
    const all = db.prepare(`SELECT u.id, u.name, u.shop_name, u.email, u.created_at, u.email_confirmed_at, u.totp_enabled_at, (SELECT delete_on FROM account_deletions d WHERE d.account_id = u.id) AS delete_on,
        (SELECT COUNT(*) FROM users m WHERE m.owner_id = u.id) AS members,
        (SELECT quotes_created FROM usage g WHERE g.account_id = u.id AND g.month = ?) AS quotes
      FROM users u WHERE u.owner_id IS NULL ORDER BY u.id`).all(month).filter((s) => matches(`${s.shop_name} ${s.name} ${s.email}`, q));
    const pager = pageOf(req.query.pagina, all.length, 50);
    const shops = all.slice(pager.offset, pager.offset + pager.size)
      .map((s) => ({ ...s, planId: billing.planOf(s.id), sub: billing.subOf(s.id) }));
    send(res, {
      title: 'Lojas', user: req.user,
      body: v.adminShops({ shops, q, pager, plans: ps().plans, saved: ADMIN_OK[req.query.ok] || null, mailOn: mail.enabled(), ...extra }),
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
  // Um pedido de desconto esperando resposta deixa o fornecedor responder mesmo depois do prazo.
  const closedReason = (invite) => {
    if (invite.status !== 'aberta') return 'encerrada';
    if (deadlinePassed(invite) && !pendingCounter(invite.id)) return 'prazo';
    return null;
  };
  const supplierPage = (req, res, data, extra = {}, status = 200) => {
    const multi = db.prepare('SELECT COUNT(*) AS c FROM stores WHERE account_id = ?').get(data.invite.user_id).c > 1;
    const shop = multi ? storeName(data.invite.store_id) || data.invite.shop_name : data.invite.shop_name;
    send(res, {
      title: `Cotação de ${shop}`, bare: true,
      body: v.supplierForm({ ...data, invite: { ...data.invite, shop_name: shop } }, {
        closed: closedReason(data.invite), deadline: spDeadlineText(data.invite.deadline_at),
        counter: pendingCounter(data.invite.id), store: loja.storeInfo(data.invite.store_id), offers: loja.pendingOffers(data.invite.id), ...extra,
        minShelf: hooks.withMinShelf ? (items) => hooks.withMinShelf(data.invite.user_id, items) : null,
      }),
    }, status);
  };
  const SUPPLIER_OK = {
    1: 'Cotação enviada. O lojista já vê seus preços.',
    mantido: 'Resposta enviada: você manteve os preços. O lojista já sabe.',
    recusado: 'Aviso enviado: a loja já sabe que você não vai cotar desta vez.',
  };
  const LINK_PREVIEW = /^$|bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|curl|wget/i;

  app.get('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    // Guarda quando o fornecedor abriu o link. Não conta a própria loja nem o WhatsApp montando a prévia do link.
    if (!data.invite.opened_at && !req.user && req.method === 'GET' && !LINK_PREVIEW.test(req.get('user-agent') || '')) {
      db.prepare("UPDATE invites SET opened_at = datetime('now') WHERE id = ? AND opened_at IS NULL").run(data.invite.id);
    }
    supplierPage(req, res, data, { saved: SUPPLIER_OK[req.query.ok] || null });
  });

  // Aviso para a loja quando um fornecedor responde: e-mail para quem deixou ligado (no máximo um a cada 30 minutos por fornecedor).
  const notifyReply = (req, invite, { kept = false } = {}) => {
    // Aviso no celular de quem ligou (décima nona rodada), mesmo sem e-mail configurado.
    if (hooks.pushReply) { try { hooks.pushReply(invite); } catch (err) { console.error('Aviso no celular:', err.message); } }
    if (!mail.enabled()) return;
    const claim = db.prepare(`UPDATE invites SET notified_at = datetime('now') WHERE id = ?
      AND (notified_at IS NULL OR notified_at < datetime('now', '-30 minutes'))`).run(invite.id);
    if (!claim.changes) return;
    const people = db.prepare(`SELECT name, email FROM users WHERE COALESCE(owner_id, id) = ? AND notify_email = 1
      AND (store_id IS NULL OR store_id = ?)`).all(invite.user_id, invite.store_id);
    const link = `${baseUrl(req)}/cotacoes/${invite.quote_id}/comparacao`;
    // Preços desta resposta que vieram bem acima da última compra (o mesmo alerta da comparação).
    let alerts = [];
    const owner = db.prepare('SELECT price_alert_pct FROM users WHERE id = ?').get(invite.user_id);
    if (!kept && owner && owner.price_alert_pct > 0) {
      const data = repo.load(invite.quote_id, invite.user_id);
      const mine = data ? data.offers.filter((o) => o.id === invite.id) : [];
      if (mine.length) {
        alerts = priceAlerts(data.items, mine, lastPaidFor(db, invite.user_id, { excludeQuoteId: invite.quote_id }), owner.price_alert_pct)
          .map((a) => ({ name: a.item.name, price: R(a.price), last: R(a.last.price_cents), change: a.change }));
      }
    }
    for (const p of people) {
      const msg = messages.supplierReplied({ name: p.name, supplier: invite.name, title: invite.title, link, kept, alerts });
      mail.send({ to: p.email, ...msg }).catch((err) => console.error('Aviso de resposta não enviado:', err.message));
    }
  };

  // O fornecedor avisa que não vai cotar desta vez. Se mudar de ideia, é só mandar os preços.
  app.post('/c/:token/recusar', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const { invite } = data;
    if (closedReason(invite)) return supplierPage(req, res, data, {}, 409);
    if (invite.responded_at) return res.redirect(303, `/c/${encodeURIComponent(req.params.token)}`);
    const reason = clean(req.body.reason, 120);
    const r = db.prepare("UPDATE invites SET declined_at = datetime('now'), decline_reason = ? WHERE id = ?").run(reason, invite.id);
    if (r.changes && !invite.declined_at) {
      logActivity(db, { accountId: invite.user_id, storeId: invite.store_id, quoteId: invite.quote_id, action: 'fornecedor_recusou', detail: `${invite.name}${reason ? `: ${reason}` : ''}` });
    }
    res.redirect(303, `/c/${encodeURIComponent(req.params.token)}?ok=recusado`);
  });

  // O fornecedor responde ao pedido de desconto sem mudar os preços.
  app.post('/c/:token/manter', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const counter = pendingCounter(data.invite.id);
    if (!counter || data.invite.status !== 'aberta') return res.redirect(303, `/c/${encodeURIComponent(req.params.token)}`);
    db.transaction(() => {
      db.prepare(`UPDATE counteroffers SET answer = 'mantido', answered_at = datetime('now'), new_total_cents = prev_total_cents, answer_note = ?
        WHERE id = ?`).run(clean(req.body.note, 300), counter.id);
      db.prepare(`UPDATE invites SET responded_at = datetime('now'), entered_by = '' WHERE id = ?`).run(data.invite.id);
    })();
    notifyReply(req, data.invite, { kept: true });
    res.redirect(303, `/c/${encodeURIComponent(req.params.token)}?ok=mantido`);
  });

  // Grava a resposta de um fornecedor: a que ele mesmo manda pelo link, ou a que alguém da loja anota (enteredBy: o nome de quem anotou).
  // Devolve { error, prices } quando falta preço; senão { ok: true }.
  const saveAnswer = (data, body, { enteredBy = '' } = {}) => {
    const { invite, items } = data;
    const input = body.price && typeof body.price === 'object' ? body.price : {};
    const prices = {};
    for (const it of items) {
      const p = parseMoney(input[`i${it.id}`]);
      if (p != null) prices[it.id] = p;
    }
    if (!Object.keys(prices).length) {
      return { error: 'Preencha ao menos um preço antes de enviar.', prices };
    }
    // Marca ou observação de cada item (opcional) e até quando os preços valem.
    const obs = body.obs && typeof body.obs === 'object' ? body.obs : {};
    // Unidades grátis de cada item (bonificação), opcional.
    const bonus = body.bonus && typeof body.bonus === 'object' ? body.bonus : {};
    const validRaw = String(body.valid_until ?? '').trim();
    const validUntil = isDay(validRaw) ? validRaw : null;
    // Preços de antes, para guardar o que mudou quando o fornecedor altera uma resposta já dada.
    const before = new Map(db.prepare('SELECT item_id, price_cents FROM prices WHERE invite_id = ?').all(invite.id).map((r) => [r.item_id, r.price_cents]));
    db.transaction(() => {
      db.prepare('DELETE FROM prices WHERE invite_id = ?').run(invite.id);
      const ins = db.prepare('INSERT INTO prices (invite_id, item_id, price_cents, note, bonus_qty) VALUES (?, ?, ?, ?, ?)');
      for (const [itemId, cents] of Object.entries(prices)) ins.run(invite.id, Number(itemId), cents, clean(obs[`i${itemId}`], 80), parseBonus(bonus[`i${itemId}`]));
      db.prepare(`UPDATE invites SET delivery = ?, payment = ?, note = ?, entered_by = ?, responded_at = datetime('now'),
        declined_at = NULL, decline_reason = '' WHERE id = ?`)
        .run(clean(body.delivery, 60), clean(body.payment, 60), clean(body.note, 500), enteredBy, invite.id);
      if ('valid_until' in body) db.prepare('UPDATE invites SET valid_until = ? WHERE id = ?').run(validUntil, invite.id);
      saveTerms(invite.id, body);
      // Escolhas manuais que apontavam para itens que este fornecedor tirou deixam de valer.
      db.prepare(`DELETE FROM picks WHERE invite_id = ? AND item_id NOT IN (SELECT item_id FROM prices WHERE invite_id = ?)`)
        .run(invite.id, invite.id);
      // Responder com preços novos também responde ao pedido de desconto.
      const counter = pendingCounter(invite.id);
      if (counter) {
        db.prepare(`UPDATE counteroffers SET answer = 'novo_preco', answered_at = datetime('now'), new_total_cents = ?, answer_note = ? WHERE id = ?`)
          .run(offerTotal(items, prices), clean(body.note, 300), counter.id);
      }
    })();
    if (invite.responded_at) compras.recordPriceChanges(invite.id, before, prices);
    // Produtos que o fornecedor ofereceu fora da lista (opcional).
    if ('extra' in body) loja.saveSupplierOffers(invite.id, body.extra);
    return { ok: true };
  };

  app.post('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const { invite } = data;
    if (closedReason(invite)) return supplierPage(req, res, data, {}, 409);
    const r = saveAnswer(data, req.body);
    if (r.error) return supplierPage(req, res, { ...data, prices: r.prices }, { error: r.error }, 400);
    notifyReply(req, invite);
    res.redirect(`/c/${encodeURIComponent(req.params.token)}?ok=1`);
  });

  // Reposição, aprovações, contas a pagar, portal do fornecedor, código de barras, app no celular,
  // resumo semanal e verificação em duas etapas.
  // Funções da sexta rodada (operacao.js), registrada por último, usadas pelas telas que vêm antes.
  const hooks = {};
  const bothExtras = (a, b) => (o, g) => html`${a(o, g)}${b(o, g)}`;
  const extras = registerExtras(app, {
    hooks, db, cfg, send, v, repo, needLogin, needApprove, ownerOnly, adminOnly, loadQuote, notFound, forbidden, log, back, baseUrl, clean,
    mail, messages, sessions, limiter, accountInfo, createQuote, limitRedirect, addItems, seatOk, secretKey, logActivity, SEAT_MSG,
    isAdmin, loginBody,
  });
  app.sendWeeklyDigests = (opts) => extras.sendWeeklyDigests(opts);

  // Entrar com código de 6 números mandado por e-mail (vale 5 minutos), como no RG Notas.
  registerAcesso(app, {
    db, cfg, send, clean, validEmail, mail, messages, sessions, limiter, seatOk, SEAT_MSG, loginBody,
    startChallenge: (req, res, user) => extras.startChallenge(req, res, user),
    needsSetup: (user) => extras.needsSetup(user),
  });

  // Ficha do fornecedor, agenda de entregas, orçamento por categoria, conversa da equipe, busca e exportar os dados.
  const gestao = registerGestao(app, {
    hooks, db, cfg, send, needLogin, needApprove, loadQuote, notFound, forbidden, log, back, clean, logActivity,
  });

  // Preço-alvo e de venda, etiquetas, faltas, ofertas extras, nota x pedido, aparelhos, problemas na entrega e aviso de contas.
  const loja = registerLoja(app, {
    db, cfg, send, needLogin, ownerOnly, loadQuote, notFound, forbidden, log, back, clean, logActivity, mail, messages,
    createQuote, limitRedirect, addItems, shopName, seatOk,
  });
  // As contas fixas entram em A pagar antes do aviso de contas, para o aviso já contar com elas.
  // E o aviso no celular do dia (contas e entregas atrasadas), para quem ligou.
  app.sendBillAlerts = (opts) => {
    hooks.runFixedBills();
    const daily = hooks.pushDaily ? hooks.pushDaily(opts).catch((err) => { console.error('Aviso no celular:', err.message); return 0; }) : Promise.resolve(0);
    return Promise.all([loja.sendBillAlerts(opts), daily]).then(([n]) => n);
  };

  // Modelos de lista, observação do item, saldo por fornecedor, perdas, contagem de estoque, inflação, curva ABC,
  // pedidos sem nota, mudanças de preço do fornecedor e vencimento em dia útil.
  const compras = registerCompras(app, {
    db, cfg, send, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, createQuote, limitRedirect, addItems,
  });

  // Cotações arquivadas, contas fixas, dia e forma do pagamento, validades, limite de crédito e dia de pedido do fornecedor,
  // grupos de fornecedores, agenda de pedidos, cotar o que faltou, desempenho dos fornecedores e importar produtos.
  Object.assign(hooks, registerOperacao(app, {
    db, cfg, send, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, createQuote, limitRedirect, addItems,
  }));

  // Sétima rodada: código do boleto, Pix do fornecedor, prazo de pagamento na comparação, feriados da loja, resposta anotada,
  // folha para imprimir, produto fora de linha, quanto comprar, data para receber e a tela Hoje.
  Object.assign(hooks, registerRotina(app, {
    db, cfg, send, v, repo, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, hooks, saveAnswer,
    storeInfo: (id) => loja.storeInfo(id), shopName, counters: () => ({ extras, gestao, loja }),
  }));

  // Oitava rodada: bonificação, fornecedor preferido, retorno para quem não ganhou, pedido direto, duplicatas e custo com
  // impostos da NF-e, créditos com fornecedores, conferir o extrato do banco, indicadores e vasilhames.
  const negocio = registerNegocio(app, {
    db, cfg, send, repo, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, hooks, saveAnswer,
    createQuote, limitRedirect, addItems, shopName,
  });
  Object.assign(hooks, { payablesMore: negocio.payablesMore, supplierExtra: negocio.supplierExtra });
  const earlierCards = hooks.comparisonCards;
  hooks.comparisonCards = (req, cmp) => html`${earlierCards ? earlierCards(req, cmp) : ''}${negocio.comparisonCards(req, cmp)}`;
  hooks.noteExtra = negocio.noteExtra;

  // Nona rodada: regras de compra, compras acima do menor preço, preço combinado, validade mínima no recebimento,
  // preço da concorrência, vendas do dia, fluxo de caixa, compras sobre vendas e documentos do fornecedor.
  const controle = registerControle(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, shopName,
  });
  Object.assign(hooks, {
    sendGate: controle.sendGate, gateFor: controle.gateFor, agreedPrices: controle.agreedPrices, withMinShelf: controle.withMinShelf,
    supplierExtra: controle.supplierExtra, todayLinks: controle.todayLinks,
  });
  const earlierOrderExtra = hooks.orderExtra;
  hooks.orderExtra = (req) => bothExtras(earlierOrderExtra(req), controle.orderExtra(req));
  const cardsBefore = hooks.comparisonCards;
  hooks.comparisonCards = (req, cmp) => html`${cardsBefore(req, cmp)}${controle.agreementCard(req, cmp)}`;

  // Décima rodada: encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com fornecedor, tempo de
  // resposta, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar antes e compras por pessoa.
  const planejamento = registerPlanejamento(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, shopName, createQuote, limitRedirect, addItems,
  });
  Object.assign(hooks, { supplierExtra: planejamento.supplierExtra, todayLinks: planejamento.todayLinks, payablesMore: planejamento.payablesMore });
  const orderExtraBefore = hooks.orderExtra;
  hooks.orderExtra = (req) => bothExtras(orderExtraBefore(req), planejamento.orderExtra(req));

  // Décima primeira rodada: ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, fornecedor x fornecedor,
  // produtos sem cotar, previsão de gasto, contatos do fornecedor, marcas não aceitas, juros e multas pagos e tarefas da equipe.
  const varejo = registerVarejo(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, shopName, createQuote, limitRedirect, addItems,
  });
  Object.assign(hooks, {
    supplierExtra: varejo.supplierExtra, todayLinks: varejo.todayLinks, payablesMore: varejo.payablesMore, withMinShelf: varejo.withMinShelf,
  });
  const cardsBeforeVarejo = hooks.comparisonCards;
  hooks.comparisonCards = (req, cmp) => html`${cardsBeforeVarejo(req, cmp)}${varejo.brandCard(req, cmp)}`;

  // Décima segunda rodada: cheques emitidos, comodato de equipamentos, datas comerciais, ficha técnica, embalagem e medida,
  // cobertura do estoque, estoque mínimo sugerido, tabela de preços para clientes e margem por categoria.
  const balcao = registerBalcao(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  });
  Object.assign(hooks, { supplierExtra: balcao.supplierExtra, todayLinks: balcao.todayLinks, payablesMore: balcao.payablesMore });

  // Décima terceira rodada: compra pela produção, equipamentos da loja, ponto de equilíbrio, calculadora de preço, amostras,
  // procura sem estoque, compras por loja, perdas por fornecedor, reajuste por fornecedor e produtos substitutos.
  const retaguarda = registerRetaguarda(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  });
  Object.assign(hooks, { todayLinks: retaguarda.todayLinks });
  const cardsBeforeRetaguarda = hooks.comparisonCards;
  hooks.comparisonCards = (req, cmp) => html`${cardsBeforeRetaguarda(req, cmp)}${retaguarda.substituteCard(req, cmp)}`;

  // Décima quarta rodada: despesas do caixa, rebaixa por vencimento, endereço dos produtos, cestas e kits, contas repetidas,
  // fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato para o fornecedor e fornecedores parados.
  const almoxarifado = registerAlmoxarifado(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  });
  Object.assign(hooks, { supplierExtra: almoxarifado.supplierExtra, todayLinks: almoxarifado.todayLinks, inviteExtra: almoxarifado.inviteExtra });

  // Décima quinta rodada: trocas com fornecedor, mercadoria consignada, reclamações de clientes, vale-presente,
  // conferência de preço na gôndola, documentos da loja, contas de consumo, orçamentos de serviço, reajuste em lote
  // e fechamento do caixa.
  const atendimento = registerAtendimento(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: atendimento.todayLinks });

  // Décima sexta rodada: temperatura das geladeiras, etiquetas de fracionados, checklist de abertura e fechamento,
  // escala da equipe, taxas das maquininhas, consumo interno, empréstimos, meta de vendas, retiradas do dono e
  // rateio de despesas entre lojas.
  const bastidores = registerBastidores(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: bastidores.todayLinks });

  // Décima sétima rodada: cartão fidelidade, adiantamentos da equipe, comissão dos vendedores, férias da equipe, veículo da
  // loja, entregas para clientes, orçamentos para clientes, divisão das gorjetas, uniformes e EPIs e pagamento da equipe.
  const expediente = registerExpediente(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: expediente.todayLinks });

  // Décima oitava rodada: doações, verbas de fornecedor, rendimento de carnes e hortifrúti, transferências entre lojas,
  // faturamento e Simples Nacional, provisão de 13º e férias, banco de horas, leitura do relógio de luz, seguros e chaves.
  const escritorio = registerEscritorio(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: escritorio.todayLinks });

  // Décima nona rodada: conciliação das maquininhas, fotos e comprovantes, avisos no celular, catálogo para clientes, lote e
  // recall, reciclagem e descarte, cheques recebidos, resultado do mês, conexão com o sistema da loja (API) e menu sob medida.
  const central = registerCentral(app, {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, secretKey, pushTransport: cfg.pushTransport,
  });
  Object.assign(hooks, { todayLinks: central.todayLinks, pushReply: central.pushReply, pushDaily: central.pushDaily, menuOf: central.menuOf });

  // Vigésima rodada: convênios com empresas, cartão de crédito da loja, contratos, obras e reformas, treinamentos,
  // faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos de pagamento e agenda de impostos e obrigações.
  const gerencia = registerGerencia(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: gerencia.todayLinks });

  // Vigésima primeira rodada: achados e perdidos, sorteios, reuniões, vagas e candidatos, caixa de ideias, procedimentos,
  // vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e reembolsos à equipe.
  const pessoal = registerPessoal(app, { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks });
  Object.assign(hooks, { todayLinks: pessoal.todayLinks });

  // Vigésima quarta rodada: cadastros repetidos, privacidade e exclusão da conta (registrada mais acima) e página de ajuda.
  registerCadastros(app, { db, send, needLogin, forbidden, logActivity });
  app.get('/ajuda', needLogin, (req, res) => {
    const q = searchText(req.query.q);
    const groups = HELP.map((g) => ({ ...g, items: g.items.filter((i) => matches(`${g.group} ${i.q} ${i.a}`, q)) })).filter((g) => g.items.length);
    send(res, { title: 'Ajuda', user: req.user, body: helpPage({ groups, q, total: groups.reduce((n, g) => n + g.items.length, 0) }) });
  });

  app.use(notFound);
  app.use(errorHandler({
    render: (req, res, info) => send(res, { title: info.title, user: req.user, bare: !req.user, body: v.errorPage(info) }, info.status),
  }));

  return app;
}

module.exports = { createApp };
