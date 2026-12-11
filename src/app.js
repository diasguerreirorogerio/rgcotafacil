'use strict';

const path = require('node:path');
const express = require('express');
const { hashPassword, verifyPassword, newToken, sessionStore, loginLimiter } = require('./auth');
const { quoteRepo } = require('./repo');
const { compare } = require('./core/comparison');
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
  };
  const app = express();
  const sessions = sessionStore(db, { days: cfg.sessionDays, secure: cfg.cookieSecure });
  const limiter = loginLimiter();
  const repo = quoteRepo(db);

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

  const send = (res, opts, status = 200) => res.status(status).type('html').send(String(page(opts)));
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
  const today = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const needLogin = (req, res, next) => (req.user ? next() : res.redirect('/entrar'));
  const notFound = (req, res) => send(res, { title: 'Não encontrado', user: req.user, body: v.notFound() }, 404);

  app.get('/saude', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.redirect(req.user ? '/cotacoes' : '/entrar'));

  // ---------- Conta ----------

  app.get('/entrar', (req, res) => {
    if (req.user) return res.redirect('/cotacoes');
    send(res, { title: 'Entrar', body: v.authPage({ mode: 'entrar', allowSignup: cfg.allowSignup }) });
  });

  app.post('/entrar', (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    const fail = (msg, status) => send(res, {
      title: 'Entrar', body: v.authPage({ mode: 'entrar', error: msg, values: { email }, allowSignup: cfg.allowSignup }),
    }, status);
    if (limiter.blocked(req.ip, email)) return fail('Muitas tentativas. Espere alguns minutos e tente de novo.', 429);
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      limiter.fail(req.ip, email);
      return fail('E-mail ou senha não conferem.', 401);
    }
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
      FROM quotes q WHERE q.user_id = ? ORDER BY q.id DESC`).all(req.user.id);
    send(res, { title: 'Cotações', user: req.user, body: v.quotesList({ quotes }) });
  });

  app.post('/cotacoes', needLogin, (req, res) => {
    const title = clean(req.body.title, 100) || 'Cotação sem nome';
    const r = db.prepare('INSERT INTO quotes (user_id, title) VALUES (?, ?)').run(req.user.id, title);
    res.redirect(`/cotacoes/${r.lastInsertRowid}`);
  });

  // Carrega a cotação do usuário logado em req.data (ou 404).
  const loadQuote = (req, res, next) => {
    const id = Number(req.params.id);
    const data = Number.isInteger(id) ? repo.load(id, req.user.id) : null;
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
    const book = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY name').all(req.user.id);
    quotePage(req, res, 'lista', () => v.quoteEdit(req.data, { baseUrl: baseUrl(req), book, shop: req.user.shop_name }));
  });

  app.post('/cotacoes/:id/titulo', needLogin, loadQuote, (req, res) => {
    const title = clean(req.body.title, 100);
    if (title) db.prepare('UPDATE quotes SET title = ? WHERE id = ?').run(title, req.data.quote.id);
    back(req, res);
  });

  app.post('/cotacoes/:id/status', needLogin, loadQuote, (req, res) => {
    const status = req.body.status === 'encerrada' ? 'encerrada' : 'aberta';
    db.prepare('UPDATE quotes SET status = ? WHERE id = ?').run(status, req.data.quote.id);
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
      const s = db.prepare('SELECT id FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), req.user.id);
      supplierId = s ? s.id : null;
    } else {
      const name = clean(req.body.name, 80);
      if (name) {
        supplierId = db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)')
          .run(req.user.id, name, clean(req.body.phone, 30)).lastInsertRowid;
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
    quotePage(req, res, 'comparacao', (cmp) => v.comparison(req.data, cmp));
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
      FROM suppliers s WHERE s.user_id = ? ORDER BY s.name`).all(req.user.id);
    send(res, { title: 'Fornecedores', user: req.user, body: v.suppliersBook({ suppliers }) });
  });

  app.post('/fornecedores', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name) db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(req.user.id, name, clean(req.body.phone, 30));
    res.redirect('/fornecedores');
  });

  app.post('/fornecedores/:sid', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name) {
      db.prepare('UPDATE suppliers SET name = ?, phone = ? WHERE id = ? AND user_id = ?')
        .run(name, clean(req.body.phone, 30), Number(req.params.sid), req.user.id);
    }
    res.redirect('/fornecedores');
  });

  app.post('/fornecedores/:sid/excluir', needLogin, (req, res) => {
    // Só apaga quem não está em nenhuma cotação, para não sumir com respostas.
    db.prepare(`DELETE FROM suppliers WHERE id = ? AND user_id = ?
      AND NOT EXISTS (SELECT 1 FROM invites WHERE supplier_id = suppliers.id)`).run(Number(req.params.sid), req.user.id);
    res.redirect('/fornecedores');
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
