'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { newToken, sessionStore, loginLimiter } = require('./auth');
const { securityHeaders, sameSiteOnly, compress, assets, errorHandler } = require('./plataforma');
const { quoteRepo } = require('./repo');
const { defaultPlans, monthKey, canCreateQuote, seatAllowed, shouldRenew, daysLeft } = require('./core/plans');
const { billingService } = require('./billing/service');
const { settingsStore } = require('./settings');
const { keyFor } = require('./core/secret');
const { mailer, messages } = require('./mail');
const { isEmail } = require('./mail/smtp');
const { registerCadastros } = require('./cadastros');
const { registerPraticidade, letterOf } = require('./praticidade');
const { registerLembretes } = require('./lembretes');
const { HELP } = require('./core/help');
const { helpPage } = require('./views/ajuda');
const { perms } = require('./core/roles');
const { storesOf } = require('./stores');
const { logActivity } = require('./activity');
const { searchText, matches } = require('./core/paging');
const { describeAgent } = require('./core/devices');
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
const { html } = require('./views/html');
const { page, assetVersion } = require('./views/layout');
const { registerConta } = require('./rotas/conta');
const { registerCotacoes } = require('./rotas/cotacoes');
const { registerRecorrencias } = require('./rotas/recorrencias');
const { registerPedidos } = require('./rotas/pedidos');
const { registerConsultas } = require('./rotas/consultas');
const { registerLojas } = require('./rotas/lojas');
const { registerNotas } = require('./rotas/notas');
const { registerPlanos } = require('./rotas/planos');
const { registerEquipe } = require('./rotas/equipe');
const { registerAdministracao } = require('./rotas/administracao');
const { registerResposta } = require('./rotas/resposta');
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
    // Só os testes trocam: o espaço livre no disco do servidor.
    diskStatus: config.diskStatus || null,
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
  const READ_ONLY_OK = ['/sair', '/loja', '/conta/avisos', '/conta/resumo', '/conta/contas-aviso', '/conta/dados', '/conta/dados/email', '/conta/letra'];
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
  // Funções que cada rodada acrescenta e que as telas usam na hora de montar a página.
  const hooks = {};
  const bothExtras = (a, b) => (o, g) => html`${a(o, g)}${b(o, g)}`;
  const send = (res, opts, status = 200) => {
    const user = opts.user && opts.user.perms && !opts.bare ? {
      ...opts.user, unseen: unseenCount(opts.user), bills: ctx.loja.billsCount(opts.user), menu: hooks.menuOf ? hooks.menuOf(opts.user) : null,
    } : opts.user;
    // Conta com exclusão marcada: o aviso aparece em todas as telas da loja.
    const deleteOn = opts.user && opts.user.account_id && !opts.bare ? ctx.privacy.deletionOf(opts.user.account_id) : null;
    res.status(status).type('html').send(String(page({ path: res.req.originalUrl, legal: ctx.privacy.published(), deleteOn, letter: letterOf(res.req), notice: user && !opts.bare ? hooks.systemNotice() : null, ...opts, user })));
  };
  function forbidden(req, res, msg) {
    send(res, { title: 'Sem permissão', user: req.user, body: v.forbiddenPage(msg) }, 403);
  }
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode fazer isso. Use “Pedir aprovação” nos pedidos.'));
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

  // O que as telas de src/rotas usam em comum. Cada arquivo acrescenta aqui o que os outros precisam dele.
  const ctx = {
    db, cfg, HOUR, sessions, limiter, repo, settings, mail, resetLimiter, signupLimiter, ps, billing, wrap, accountInfo, seatOk, isAdmin,
    hooks, bothExtras, send, forbidden, needApprove, needLog, log, ownerOnly, SEAT_MSG, baseUrl, today, mustConfirm, needUser, needLogin,
    hashToken, tokens, sendConfirmation, validEmail, notFound, v, clean,
  };
  // A ordem importa: a primeira rota que combina com o endereço é a que responde.
  for (const register of [
    registerConta, registerCotacoes, registerRecorrencias, registerPedidos, registerConsultas, registerLojas, registerNotas,
    registerPlanos, registerEquipe, registerAdministracao, registerResposta,
  ]) Object.assign(ctx, register(app, ctx));
  const { loginBody, createQuote, limitRedirect, loadQuote, back, shopName, addItems, adminOnly, saveAnswer } = ctx;

  // Reposição, aprovações, contas a pagar, portal do fornecedor, código de barras, app no celular,
  // resumo semanal e verificação em duas etapas.
  const extras = registerExtras(app, {
    hooks, db, cfg, send, v, repo, needLogin, needApprove, ownerOnly, adminOnly, loadQuote, notFound, forbidden, log, back, baseUrl, clean,
    mail, messages, sessions, limiter, accountInfo, createQuote, limitRedirect, addItems, seatOk, secretKey, logActivity, SEAT_MSG,
    isAdmin, loginBody,
  });
  ctx.extras = extras;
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
  ctx.gestao = gestao;

  // Preço-alvo e de venda, etiquetas, faltas, ofertas extras, nota x pedido, aparelhos, problemas na entrega e aviso de contas.
  const loja = registerLoja(app, {
    db, cfg, send, needLogin, ownerOnly, loadQuote, notFound, forbidden, log, back, clean, logActivity, mail, messages,
    createQuote, limitRedirect, addItems, shopName, seatOk,
  });
  ctx.loja = loja;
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
  ctx.compras = compras;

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

  // Vigésima quinta rodada: lembretes do dia.
  Object.assign(hooks, registerLembretes(app, { db, cfg, send, needLogin, notFound, baseUrl, shopName, hooks }));

  // Vigésima sexta rodada: preços da última vez, recado da cotação, itens repetidos, entrega conferida com um toque,
  // pagar várias contas, planilhas, importar fornecedores, tamanho da letra e aviso para todas as lojas.
  Object.assign(hooks, registerPraticidade(app, {
    db, cfg, send, needLogin, needLog, adminOnly, forbidden, loadQuote, back, log, clean, settings, logActivity,
    addSupplier: ctx.addSupplier, sendCsv: ctx.sendCsv,
  }));

  app.use(notFound);
  app.use(errorHandler({
    render: (req, res, info) => send(res, { title: info.title, user: req.user, bare: !req.user, body: v.errorPage(info) }, info.status),
  }));

  return app;
}

module.exports = { createApp };
