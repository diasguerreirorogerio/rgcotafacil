'use strict';

const path = require('node:path');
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
  });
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

  const send = (res, opts, status = 200) => res.status(status).type('html').send(String(page(opts)));
  const ownerOnly = (req, res, next) => (req.user.owner_id ? res.redirect('/planos') : next());
  const SEAT_MSG = 'O plano da loja não inclui mais este acesso. Peça para o dono da conta assinar um plano com mais acessos.';
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
  const today = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const needLogin = (req, res, next) => (req.user ? next() : res.redirect('/entrar'));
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

  app.post('/cadastro', (req, res) => {
    if (!cfg.allowSignup) return res.redirect('/entrar');
    const values = {
      name: clean(req.body.name, 80), shop_name: clean(req.body.shop_name, 80), email: clean(req.body.email, 120).toLowerCase(),
    };
    const password = String(req.body.password || '');
    let error = null;
    if (!values.name || !values.shop_name) error = 'Preencha seu nome e o nome da loja.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) error = 'Confira o e-mail.';
    else if (password.length < 8) error = 'A senha precisa ter pelo menos 8 caracteres.';
    else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(values.email)) error = 'Já existe uma conta com esse e-mail.';
    if (error) return send(res, { title: 'Criar conta', body: v.authPage({ mode: 'cadastro', error, values }) }, 400);
    const r = db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)')
      .run(values.name, values.shop_name, values.email, hashPassword(password));
    sessions.login(res, r.lastInsertRowid);
    res.redirect('/cotacoes');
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
    send(res, { title: 'Cotações', user: req.user, body: v.quotesList({ quotes, account: accountInfo(req.user.account_id) }) });
  });

  app.post('/cotacoes', needLogin, (req, res) => {
    const title = clean(req.body.title, 100) || 'Cotação sem nome';
    const accountId = req.user.account_id;
    // Conta e cria na mesma transação, para duas abas não passarem do limite juntas.
    const id = db.transaction(() => {
      if (!accountInfo(accountId).canCreate) return null;
      const r = db.prepare('INSERT INTO quotes (user_id, title) VALUES (?, ?)').run(accountId, title);
      db.prepare(`INSERT INTO usage (account_id, month, quotes_created) VALUES (?, ?, 1)
        ON CONFLICT(account_id, month) DO UPDATE SET quotes_created = quotes_created + 1`).run(accountId, monthKey(cfg.now()));
      return r.lastInsertRowid;
    })();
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
  const quotePage = (req, res, tab, body) => {
    const cmp = cmpOf(req.data);
    send(res, { title: req.data.quote.title, user: req.user, body: [v.quoteHeader(req.data, cmp, tab), body(cmp)] });
  };

  app.get('/cotacoes/:id', needLogin, loadQuote, (req, res) => {
    const book = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY name').all(req.user.account_id);
    quotePage(req, res, 'lista', () => v.quoteEdit(req.data, { baseUrl: baseUrl(req), book, shop: req.user.shop_name }));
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
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/itens', needLogin, loadQuote, (req, res) => {
    // Os campos usam chaves como "i12" para o parser não transformar em lista.
    const input = req.body.items && typeof req.body.items === 'object' ? req.body.items : {};
    const update = db.prepare('UPDATE items SET name = ?, qty = ?, unit = ? WHERE id = ? AND quote_id = ?');
    db.transaction(() => {
      for (const it of req.data.items) {
        const row = input[`i${it.id}`];
        if (!row || typeof row !== 'object') continue;
        const name = clean(row.name, 120) || it.name;
        const qty = parseQty(row.qty) ?? it.qty;
        const unit = UNITS.includes(row.unit) ? row.unit : it.unit;
        update.run(name, qty, unit, it.id, req.data.quote.id);
      }
    })();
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
      const r = db.prepare('INSERT INTO users (name, shop_name, email, password_hash, owner_id) VALUES (?, ?, ?, ?, ?)')
        .run(name, inv.shop_name, inv.email, hashPassword(password), inv.account_id);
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
  };
  const webhookBase = (req) => `${baseUrl(req)}/cobranca/efi`;

  app.get('/admin', needLogin, adminOnly, (req, res) => {
    const conf = ps();
    const owners = db.prepare('SELECT id FROM users WHERE owner_id IS NULL').all();
    const pro = owners.filter((o) => billing.planOf(o.id) === 'pro').length;
    const month = monthKey(cfg.now());
    const quotes = (db.prepare('SELECT SUM(quotes_created) AS n FROM usage WHERE month = ?').get(month) || {}).n || 0;
    const paid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payments
      WHERE status = 'paga' AND paid_at >= ?`).get(`${month}-01 03:00:00`);
    send(res, {
      title: 'Administração', user: req.user,
      body: v.adminHome({ conf, shops: owners.length, pro, quotes, paid, efi: settings.efiView() }),
    });
  });

  const settingsPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Configurações', user: req.user,
    body: v.adminSettings({
      conf: ps(), efi: settings.efiView(), webhookUrl: webhookBase(req), saved: ADMIN_OK[req.query.ok] || null, ...extra,
    }),
  }, status);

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

  app.get('/admin/lojas', needLogin, adminOnly, (req, res) => {
    const month = monthKey(cfg.now());
    const shops = db.prepare(`SELECT u.id, u.name, u.shop_name, u.email, u.created_at,
        (SELECT COUNT(*) FROM users m WHERE m.owner_id = u.id) AS members,
        (SELECT quotes_created FROM usage g WHERE g.account_id = u.id AND g.month = ?) AS quotes
      FROM users u WHERE u.owner_id IS NULL ORDER BY u.id`).all(month)
      .map((s) => ({ ...s, planId: billing.planOf(s.id), sub: billing.subOf(s.id) }));
    send(res, {
      title: 'Lojas', user: req.user,
      body: v.adminShops({ shops, plans: ps().plans, saved: ADMIN_OK[req.query.ok] || null }),
    });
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

  const supplierPage = (req, res, data, extra = {}, status = 200) => send(res, {
    title: `Cotação de ${data.invite.shop_name}`, bare: true, body: v.supplierForm(data, extra),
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
    if (invite.status !== 'aberta') return supplierPage(req, res, data, {}, 409);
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
