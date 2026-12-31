'use strict';

// Rotas de reposição, aprovação por valor, contas a pagar, portal do fornecedor, código de barras,
// app no celular (PWA), resumo semanal e verificação em duas etapas.

const crypto = require('node:crypto');
const { newToken } = require('./auth');
const { compare } = require('./core/comparison');
const { listProducts } = require('./products');
const { historyRows } = require('./history');
const { restockSuggestions } = require('./core/stock');
const { freightFor } = require('./core/split');
const { addDays, isDay } = require('./core/payterms');
const { parseMoney, parseQty, formatBRL: R, UNITS } = require('./core/money');
const { itemKey } = require('./core/history');
const { toCsv, csvMoney } = require('./core/csv');
const { spDay, spMonth, shiftMonth, isMonth, toSqlUtc, spDeadlineText, sqlToDate } = require('./core/dates');
const { seal, open } = require('./core/secret');
const totp = require('./core/totp');
const { weekKey, isDigestTime, weeklyData, digestLines } = require('./digest');
const { assetVersion } = require('./views/layout');
const views = require('./views/extras');
const comprasViews = require('./views/compras');
const { PAY_METHODS } = require('./views/operacao');
const { nextBusinessDay } = require('./core/businessdays');
const { averageConsumption, qtyForCover } = require('./core/consumption');
const { holidaysOf } = require('./holidays');

const { searchText, matches } = require('./core/paging');

const HOUR = 60 * 60 * 1000;
const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const brDay = views.brDay;

function registerExtras(app, ctx) {
  const {
    db, cfg, send, needLogin, needApprove, ownerOnly, adminOnly, loadQuote, notFound, forbidden, log, back, baseUrl, clean,
    mail, messages, sessions, limiter, createQuote, limitRedirect, addItems, seatOk, secretKey, logActivity, SEAT_MSG,
    isAdmin, loginBody,
  } = ctx;
  const today = () => spDay(cfg.now());
  const storeNames = (user) => new Map(user.allStores.map((st) => [st.id, st.name]));
  const multi = (user) => user.allStores.length > 1;

  // ---------- Reposição ----------

  // Produto marcado como fora de linha não entra na sugestão. Cada sugestão leva o consumo médio das compras recentes
  // e, com cover (dias), a quantidade para cobrir esse tempo.
  const restockFor = (user, cover = null) => {
    const products = listProducts(db, user.account_id, 2000).filter((p) => !p.inactive_at);
    const bought = historyRows(db, user.account_id, null, user.storeFilter).filter((r) => r.bought);
    const byKey = new Map();
    for (const r of bought) { if (!byKey.has(r.item_key)) byKey.set(r.item_key, []); byKey.get(r.item_key).push(r); }
    return restockSuggestions(products, bought, today()).map((sug) => {
      const avg = averageConsumption(byKey.get(sug.product.item_key) || [], today());
      const forCover = cover ? qtyForCover(avg, cover, sug.product.stock_qty) : null;
      return { ...sug, avg, qty: forCover > 0 ? forCover : sug.qty, covered: forCover > 0 ? cover : null };
    });
  };
  const COVER_DAYS = [7, 14, 30];
  const coverOf = (q) => (COVER_DAYS.includes(Number(q)) ? Number(q) : null);

  app.get('/reposicao', needLogin, (req, res) => {
    const cover = coverOf(req.query.dias);
    send(res, {
      title: 'Reposição', user: req.user,
      body: views.restockPage({
        suggestions: restockFor(req.user, cover), canEdit: req.user.perms.edit && !!req.user.store, cover, coverDays: COVER_DAYS,
        storeName: multi(req.user) && req.user.store ? req.user.store.name : null,
      }),
    });
  });

  app.post('/reposicao', needLogin, (req, res) => {
    if (!req.user.perms.edit || !req.user.store) return forbidden(req, res, 'Seu acesso é só de leitura.');
    const picked = new Set([].concat(req.body.sel || []).map(Number).filter(Number.isInteger).slice(0, 500));
    const qtys = req.body.qty && typeof req.body.qty === 'object' ? req.body.qty : {};
    const get = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?');
    const list = [];
    for (const pid of picked) {
      const p = get.get(pid, req.user.account_id);
      if (p) list.push({ name: p.name, unit: p.unit, qty: parseQty(qtys[`p${pid}`]) ?? p.qty, category: p.category });
    }
    if (!list.length) {
      return send(res, {
        title: 'Reposição', user: req.user,
        body: views.restockPage({ suggestions: restockFor(req.user), canEdit: true, error: 'Marque pelo menos um produto.' }),
      }, 400);
    }
    const title = clean(req.body.title, 100) || `Reposição ${brDay(today()).slice(0, 5)}`;
    const r = createQuote(req.user.account_id, req.user.store.id, title, (id) => addItems(id, req.user.account_id, list));
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: req.user.store.id, quoteId: r.id, action: 'cotacao_criada', detail: 'reposição' });
    res.redirect(`/cotacoes/${r.id}?ok=adicionados&n=${list.length}`);
  });

  // ---------- Aprovação ----------

  const approvalRows = (user) => {
    if (!user.storeIds.length) return [];
    return db.prepare(`SELECT * FROM quotes WHERE user_id = ? AND approval_requested_at IS NOT NULL
      AND store_id IN (${inList(user.storeIds)}) ORDER BY approval_requested_at`).all(user.account_id, ...user.storeIds);
  };

  app.get('/aprovacoes', needLogin, needApprove, (req, res) => {
    const names = storeNames(req.user);
    const quotes = approvalRows(req.user).map((q) => {
      const data = ctx.repo.load(q.id, req.user.account_id);
      const sent = new Set(db.prepare('SELECT invite_id FROM orders WHERE quote_id = ?').all(q.id).map((o) => o.invite_id));
      const pending = data ? compare(data.items, data.offers, data.picks).orders.filter((o) => !sent.has(o.offer.id)) : [];
      return {
        ...q, pending: pending.length, storeName: multi(req.user) ? names.get(q.store_id) : null,
        total: pending.reduce((a, o) => a + o.total + freightFor(o.offer, o.total), 0),
      };
    });
    send(res, { title: 'Compras para aprovar', user: req.user, body: views.approvalsPage({ quotes }) });
  });

  // Avisa por e-mail quem aprova compras (dono e aprovadores da loja), quando o e-mail está configurado.
  const notifyApprovers = (req, quote, cmp) => {
    if (!mail.enabled()) return;
    const people = db.prepare(`SELECT id, name, email FROM users WHERE COALESCE(owner_id, id) = ? AND notify_email = 1
      AND (owner_id IS NULL OR role = 'aprovador') AND (store_id IS NULL OR store_id = ?) AND id != ?`)
      .all(req.user.account_id, quote.store_id, req.user.id);
    const freight = cmp.orders.reduce((a, o) => a + freightFor(o.offer, o.total), 0);
    const link = `${baseUrl(req)}/cotacoes/${quote.id}/pedidos`;
    for (const p of people) {
      const msg = messages.approvalRequested({ name: p.name, who: req.user.name, title: quote.title, total: cmp.split ? R(cmp.split + freight) : '', link });
      mail.send({ to: p.email, ...msg }).catch((err) => console.error('Aviso de aprovação não enviado:', err.message));
    }
  };

  app.post('/conta/aprovacao', needLogin, ownerOnly, (req, res) => {
    const raw = String(req.body.limit ?? '').trim();
    const limit = raw === '' ? null : parseMoney(raw);
    if (raw !== '' && limit == null) return res.redirect('/conta?erro=limite#aprovacao');
    db.prepare('UPDATE users SET approval_limit_cents = ? WHERE id = ?').run(limit, req.user.account_id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'limite_aprovacao', detail: limit == null ? 'sem limite' : R(limit) });
    res.redirect('/conta?ok=aprovacao#aprovacao');
  });

  // ---------- Contas a pagar ----------

  const payWhere = (user) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(user.storeIds)}))`;
  const payArgs = (user) => [user.account_id, ...user.storeIds];
  const PAY_SELECT = `SELECT p.*, o.quote_id, o.invite_id FROM payables p LEFT JOIN orders o ON o.id = p.order_id`;
  const loadPayable = (req, res, next) => {
    const p = db.prepare(`${PAY_SELECT} WHERE p.id = ? AND ${payWhere(req.user)}`).get(Number(req.params.pid), ...payArgs(req.user));
    if (!p) return notFound(req, res);
    req.payable = p;
    next();
  };
  const PAY_OK = {
    lancada: 'Conta lançada.', paga: 'Conta marcada como paga.', desfeita: 'Pagamento desfeito.', salva: 'Conta alterada.', apagada: 'Conta apagada.',
    dia_util: 'Vencimento em dia útil ligado. As parcelas novas que cairiam em fim de semana ou feriado passam para o próximo dia útil.',
    dia_util_off: 'Vencimento em dia útil desligado.',
  };
  const businessDaysOn = (accountId) => {
    const row = db.prepare('SELECT business_days FROM users WHERE id = ?').get(accountId);
    return !!(row && row.business_days);
  };

  const payablesPage = (req, res, { error = null, values = {}, status = 200 } = {}) => {
    // Contas fixas do mês (aluguel, luz, internet): os vencimentos dos próximos 30 dias entram antes de montar a lista.
    if (ctx.hooks && ctx.hooks.runFixedBills) ctx.hooks.runFixedBills(req.user.account_id);
    const now = today();
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) ? req.query.mes : current;
    const q = searchText(req.query.q);
    const all = db.prepare(`${PAY_SELECT} WHERE ${payWhere(req.user)} ORDER BY p.due_on, p.id`).all(...payArgs(req.user))
      .filter((p) => matches(`${p.supplier_name} ${p.description} ${p.note}`, q));
    const open = all.filter((p) => !p.paid_at);
    const week = addDays(now, 7);
    const paidFrom = toSqlUtc(new Date(cfg.now().getTime() - 30 * 24 * HOUR));
    let order = null;
    let items = [];
    const orderId = Number(req.query.pedido);
    if (Number.isInteger(orderId) && orderId > 0) {
      const o = db.prepare(`SELECT o.id, o.quote_id, s.name AS supplier FROM orders o JOIN quotes q ON q.id = o.quote_id
        LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = ? AND q.user_id = ? AND q.store_id IN (${inList(req.user.storeIds)})`)
        .get(orderId, req.user.account_id, ...req.user.storeIds);
      if (o) { order = { ...o, supplier: o.supplier || 'o fornecedor' }; items = all.filter((p) => p.order_id === o.id); }
    }
    // Código do boleto, Pix do fornecedor, feriados da loja e lançar pelo código (sétima rodada).
    const more = ctx.hooks && ctx.hooks.payablesMore ? ctx.hooks.payablesMore(req) : { rowExtra: null, box: '', saved: null, error: null };
    send(res, {
      title: 'Contas a pagar', user: req.user,
      body: views.payablesPage({
        rowExtra: more.rowExtra, q,
        month, prev: shiftMonth(month, -1), next: shiftMonth(month, 1), today: now, order, items,
        monthItems: all.filter((p) => p.due_on.startsWith(month)),
        overdue: open.filter((p) => p.due_on < now),
        week: open.filter((p) => p.due_on >= now && p.due_on <= week),
        later: open.filter((p) => p.due_on > week),
        paid: all.filter((p) => p.paid_at && p.paid_at >= paidFrom).reverse(),
        canEdit: req.user.perms.edit, canDelete: req.user.perms.approve,
        saved: PAY_OK[req.query.ok] || (req.query.ok === 'varias' ? `${Number(req.query.n) === 1 ? '1 conta marcada como paga' : `${Number(req.query.n) || 0} contas marcadas como pagas`}.` : null) || more.saved || (req.query.ok === 'dia_util_n' ? `Vencimento em dia útil ligado. ${Number(req.query.n) === 1 ? '1 conta em aberto mudou' : `${Number(req.query.n) || 0} contas em aberto mudaram`} de data.` : null),
        error: error || more.error || (req.query.erro === 'pagamento' ? 'Confira o dia do pagamento: ele não pode ser no futuro.' : req.query.erro === 'nenhuma' ? 'Marque pelo menos uma conta em aberto.' : null), values,
        extraBox: [comprasViews.businessDaysForm({ on: businessDaysOn(req.user.account_id), canEdit: req.user.perms.approve }), more.box],
      }),
    }, status);
  };

  app.get('/contas', needLogin, (req, res) => payablesPage(req, res));

  app.post('/contas', needLogin, (req, res) => {
    const values = {
      supplier_name: clean(req.body.supplier_name, 80), description: clean(req.body.description, 120),
      due_on: clean(req.body.due_on, 10), amount: clean(req.body.amount, 20), installments: clean(req.body.installments, 2),
    };
    const amount = parseMoney(values.amount);
    const n = Number(values.installments || 1);
    let error = null;
    if (!values.supplier_name) error = 'Diga de qual fornecedor é a conta.';
    else if (!isDay(values.due_on)) error = 'Confira a data do vencimento.';
    else if (!(amount > 0)) error = 'Confira o valor.';
    else if (!Number.isInteger(n) || n < 1 || n > 24) error = 'As parcelas vão de 1 a 24.';
    if (error) return payablesPage(req, res, { error, values, status: 400 });
    const each = Math.floor(amount / n);
    // O primeiro vencimento é o que a pessoa digitou; os seguintes seguem o vencimento em dia útil, se estiver ligado.
    const extraDays = holidaysOf(db, req.user.account_id);
    const shift = businessDaysOn(req.user.account_id) ? (d) => nextBusinessDay(d, extraDays) : (d) => d;
    const ins = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, installment, installments)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    db.transaction(() => {
      for (let i = 0; i < n; i++) {
        // O que sobra da divisão fica na primeira parcela.
        const part = i === 0 ? amount - each * (n - 1) : each;
        ins.run(req.user.account_id, req.user.store ? req.user.store.id : null, values.supplier_name, values.description,
          i === 0 ? values.due_on : shift(addDays(values.due_on, 30 * i)), part, i + 1, n);
      }
    })();
    log(req, 'conta_lancada', { detail: `${values.supplier_name}, ${R(amount)}` });
    res.redirect('/contas?ok=lancada');
  });

  const backToPay = (res, p, ok) => res.redirect(`/contas?ok=${ok}#conta-${p.id}`);

  // Dia e forma do pagamento: sem dia, vale hoje. O dia não pode ser no futuro.
  app.post('/contas/:pid(\\d+)/pagar', needLogin, loadPayable, (req, res) => {
    if (!req.payable.paid_at) {
      const day = clean(req.body.paid_on, 10) || today();
      if (!isDay(day) || day > today()) return res.redirect(`/contas?erro=pagamento#conta-${req.payable.id}`);
      const method = PAY_METHODS.includes(req.body.method) ? req.body.method : '';
      db.prepare('UPDATE payables SET paid_at = ?, paid_by = ?, paid_on = ?, paid_method = ? WHERE id = ?')
        .run(toSqlUtc(cfg.now()), req.user.name, day, method, req.payable.id);
      log(req, 'conta_paga', { storeId: req.payable.store_id, detail: `${req.payable.supplier_name}, ${R(req.payable.amount_cents)}${method ? `, ${method}` : ''}` });
    }
    backToPay(res, req.payable, 'paga');
  });

  app.post('/contas/:pid(\\d+)/desfazer', needLogin, loadPayable, (req, res) => {
    db.prepare("UPDATE payables SET paid_at = NULL, paid_by = '', paid_on = NULL, paid_method = '' WHERE id = ?").run(req.payable.id);
    log(req, 'conta_reaberta', { storeId: req.payable.store_id, detail: req.payable.supplier_name });
    backToPay(res, req.payable, 'desfeita');
  });

  app.post('/contas/:pid(\\d+)', needLogin, loadPayable, (req, res) => {
    const due = clean(req.body.due_on, 10);
    const amount = parseMoney(req.body.amount);
    if (!isDay(due) || amount == null) return payablesPage(req, res, { error: 'Confira a data e o valor da conta.', status: 400 });
    db.prepare('UPDATE payables SET due_on = ?, amount_cents = ?, note = ? WHERE id = ?').run(due, amount, clean(req.body.note, 200), req.payable.id);
    log(req, 'conta_alterada', { storeId: req.payable.store_id, detail: `${req.payable.supplier_name}, vence ${brDay(due)}, ${R(amount)}` });
    backToPay(res, req.payable, 'salva');
  });

  app.post('/contas/:pid(\\d+)/excluir', needLogin, needApprove, loadPayable, (req, res) => {
    db.prepare('DELETE FROM payables WHERE id = ?').run(req.payable.id);
    log(req, 'conta_apagada', { storeId: req.payable.store_id, detail: `${req.payable.supplier_name}, ${R(req.payable.amount_cents)}` });
    res.redirect('/contas?ok=apagada');
  });

  app.get('/contas.csv', needLogin, (req, res) => {
    const names = storeNames(req.user);
    const rows = [['Vencimento', 'Fornecedor', 'Descrição', 'Parcela', 'Valor', 'Pago em', 'Forma de pagamento', 'Loja', 'Observação']];
    for (const p of db.prepare(`${PAY_SELECT} WHERE ${payWhere(req.user)} ORDER BY p.due_on, p.id`).all(...payArgs(req.user))) {
      rows.push([
        brDay(p.due_on), p.supplier_name, p.description, `${p.installment}/${p.installments}`, csvMoney(p.amount_cents),
        p.paid_on ? brDay(p.paid_on) : p.paid_at ? sqlToDate(p.paid_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '',
        p.paid_at ? p.paid_method : '', p.store_id ? names.get(p.store_id) || '' : '', p.note,
      ]);
    }
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="contas-a-pagar.csv"', 'Cache-Control': 'no-store' });
    res.send(toCsv(rows));
  });

  // ---------- Portal do fornecedor ----------

  const ownSupplier = (req, res, next) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!s) return notFound(req, res);
    req.supplier = s;
    next();
  };

  app.post('/fornecedores/:sid/portal', needLogin, ownSupplier, (req, res) => {
    if (!req.user.perms.edit) return forbidden(req, res, 'Seu acesso é só de leitura.');
    if (!req.supplier.portal_token || req.body.acao === 'novo') {
      db.prepare('UPDATE suppliers SET portal_token = ? WHERE id = ?').run(newToken(24), req.supplier.id);
      log(req, req.supplier.portal_token ? 'portal_novo_link' : 'portal_ligado', { storeId: null, detail: req.supplier.name });
    }
    res.redirect(`/fornecedores?ok=portal#fornecedor-${req.supplier.id}`);
  });

  app.post('/fornecedores/:sid/portal/desligar', needLogin, ownSupplier, (req, res) => {
    if (!req.user.perms.edit) return forbidden(req, res, 'Seu acesso é só de leitura.');
    db.prepare('UPDATE suppliers SET portal_token = NULL WHERE id = ?').run(req.supplier.id);
    log(req, 'portal_desligado', { storeId: null, detail: req.supplier.name });
    res.redirect(`/fornecedores?ok=portal_off#fornecedor-${req.supplier.id}`);
  });

  const portalSupplier = (token) => (/^[A-Za-z0-9_-]{16,64}$/.test(String(token || ''))
    ? db.prepare('SELECT s.*, u.shop_name FROM suppliers s JOIN users u ON u.id = s.user_id WHERE s.portal_token = ?').get(token) : null);

  app.get('/f/:token', (req, res) => {
    const s = portalSupplier(req.params.token);
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
    if (!s) return notFound(req, res);
    const stores = new Map(db.prepare('SELECT id, name FROM stores WHERE account_id = ?').all(s.user_id).map((st) => [st.id, st.name]));
    const now = cfg.now();
    const invites = db.prepare(`SELECT i.token, i.responded_at, i.declined_at, q.title, q.status, q.deadline_at, q.store_id FROM invites i
      JOIN quotes q ON q.id = i.quote_id WHERE i.supplier_id = ? AND q.user_id = ? ORDER BY q.id DESC LIMIT 100`).all(s.id, s.user_id)
      .map((i) => ({ ...i, storeName: stores.get(i.store_id), deadlineText: i.deadline_at ? spDeadlineText(i.deadline_at, now) : '' }));
    const orders = db.prepare(`SELECT o.*, q.title, q.store_id FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE o.supplier_id = ? AND q.user_id = ? ORDER BY o.id DESC LIMIT 100`).all(s.id, s.user_id);
    const lines = orders.length ? db.prepare(`SELECT * FROM order_lines WHERE order_id IN (${inList(orders)}) ORDER BY id`).all(...orders.map((o) => o.id)) : [];
    db.prepare(`UPDATE orders SET supplier_seen_at = ? WHERE supplier_id = ? AND supplier_seen_at IS NULL`).run(toSqlUtc(now), s.id);
    send(res, {
      title: `Pedidos para ${s.name}`, bare: true,
      body: views.portalPage({
        supplier: s, shop: s.shop_name, invites, multi: stores.size > 1, saved: req.query.ok ? 'Pedido confirmado. A loja já vê a confirmação.' : null,
        orders: orders.map((o) => ({ ...o, storeName: stores.get(o.store_id), lines: lines.filter((l) => l.order_id === o.id) })),
      }),
    });
  });

  app.post('/f/:token/pedidos/:oid/confirmar', (req, res) => {
    const s = portalSupplier(req.params.token);
    if (!s) return notFound(req, res);
    const o = db.prepare(`SELECT o.id, o.quote_id, o.supplier_confirmed_at, q.store_id FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE o.id = ? AND o.supplier_id = ? AND q.user_id = ?`).get(Number(req.params.oid), s.id, s.user_id);
    if (!o) return notFound(req, res);
    if (!o.supplier_confirmed_at) {
      db.prepare('UPDATE orders SET supplier_confirmed_at = ? WHERE id = ?').run(toSqlUtc(cfg.now()), o.id);
      logActivity(db, { user: null, accountId: s.user_id, storeId: o.store_id, quoteId: o.quote_id, action: 'pedido_confirmado', detail: s.name });
    }
    res.redirect(`/f/${encodeURIComponent(req.params.token)}?ok=1#pedido-${o.id}`);
  });

  // ---------- Código de barras ----------

  app.post('/cotacoes/:id/itens/codigo', needLogin, loadQuote, (req, res) => {
    const code = String(req.body.code || '').replace(/\D/g, '');
    if (!/^\d{8,14}$/.test(code)) return back(req, res, '?erro=codigo#codigo');
    const qty = parseQty(req.body.qty);
    const accountId = req.user.account_id;
    const p = db.prepare("SELECT * FROM products WHERE account_id = ? AND barcode = ? AND barcode != ''").get(accountId, code);
    const quoteId = req.data.quote.id;
    if (p) {
      const want = qty ?? p.qty;
      const same = req.data.items.find((it) => itemKey(it.name, it.unit) === p.item_key);
      if (same) db.prepare('UPDATE items SET qty = qty + ? WHERE id = ?').run(want, same.id);
      else addItems(quoteId, accountId, [{ name: p.name, unit: p.unit, qty: want, category: p.category }]);
      return back(req, res, `?ok=codigo&n=1#codigo`);
    }
    const name = clean(req.body.name, 120);
    if (!name) return back(req, res, `?novo_codigo=${code}#codigo`);
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    addItems(quoteId, accountId, [{ name, unit, qty: qty ?? 1, category: clean(req.body.category, 40) }]);
    const key = itemKey(name, unit);
    db.prepare("UPDATE products SET barcode = '' WHERE account_id = ? AND barcode = ?").run(accountId, code);
    db.prepare('UPDATE products SET barcode = ? WHERE account_id = ? AND item_key = ?').run(code, accountId, key);
    back(req, res, '?ok=codigo#codigo');
  });

  // ---------- App no celular (PWA) ----------

  app.get('/manifest.webmanifest', (req, res) => {
    res.type('application/manifest+json').set('Cache-Control', 'public, max-age=3600').send(JSON.stringify({
      name: 'RG Cota Fácil', short_name: 'Cota Fácil', lang: 'pt-BR', description: 'Cotação de compras com vários fornecedores',
      start_url: '/cotacoes', scope: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#1f6feb',
      icons: [
        { src: '/static/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/static/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    }));
  });

  // O app guarda só os arquivos fixos (estilo, script e ícones) e a página "sem internet".
  // As telas com dados da loja sempre vêm do servidor e nunca ficam guardadas no celular.
  app.get('/sw.js', (req, res) => {
    const v = assetVersion();
    res.type('application/javascript').set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }).send(`'use strict';
const CACHE = 'cotafacil-${v}';
const FILES = ['/offline', '/static/style.css?v=${v}', '/static/app.js?v=${v}', '/static/icon.svg', '/static/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline')));
    return;
  }
  if (url.pathname.startsWith('/static/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
  }
});
// Avisos no celular: o servidor manda só título, texto e a tela para abrir (sempre deste site).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  const url = typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/hoje';
  e.waitUntil(self.registration.showNotification(d.title || 'Cota Fácil', { body: d.body || '', icon: '/static/icon-192.png', badge: '/static/icon-192.png', data: { url } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/hoje', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(self.location.origin) && 'focus' in c) { c.navigate(url.href); return c.focus(); }
    return self.clients.openWindow(url.href);
  }));
});
`);
  });

  app.get('/offline', (req, res) => send(res, { title: 'Sem internet', bare: true, body: views.offlinePage() }));

  // ---------- Resumo semanal ----------

  const digestStores = (user) => {
    if (!user.restrict_store_id) return db.prepare('SELECT id FROM stores WHERE account_id = ?').all(user.account_id).map((s) => s.id);
    return [user.restrict_store_id];
  };

  app.get('/conta/resumo', needLogin, (req, res) => {
    const d = weeklyData(db, { accountId: req.user.account_id, storeIds: req.user.storeIds, now: cfg.now() });
    send(res, {
      title: 'Resumo semanal', user: req.user,
      body: views.digestPreview({ lines: digestLines(d), period: d.period, user: req.user, mailOn: mail.enabled(), saved: req.query.ok ? 'Preferência salva.' : null }),
    });
  });

  app.post('/conta/resumo', needLogin, (req, res) => {
    db.prepare('UPDATE users SET weekly_email = ? WHERE id = ?').run(req.body.weekly ? 1 : 0, req.user.id);
    res.redirect(req.body.from === 'conta' ? '/conta?ok=resumo' : '/conta/resumo?ok=1');
  });

  /**
   * Manda o resumo da semana para dono e aprovadores que deixaram ligado. Só com o e-mail configurado,
   * na segunda de manhã (ou force), uma vez por semana por pessoa, e só quando há algo para contar.
   * Devolve quantos foram mandados.
   */
  const sendWeeklyDigests = async ({ now = cfg.now(), force = false } = {}) => {
    if (!mail.enabled() || (!force && !isDigestTime(now))) return 0;
    const week = weekKey(now);
    const people = db.prepare(`SELECT u.id, u.name, u.email, u.owner_id, u.store_id AS restrict_store_id, u.role,
        COALESCE(u.owner_id, u.id) AS account_id, a.shop_name
      FROM users u JOIN users a ON a.id = COALESCE(u.owner_id, u.id)
      WHERE u.weekly_email = 1 AND (u.owner_id IS NULL OR u.role = 'aprovador')
        AND NOT EXISTS (SELECT 1 FROM weekly_digests w WHERE w.user_id = u.id AND w.week = ?)`).all(week);
    let sent = 0;
    for (const p of people) {
      if (!seatOk(p)) continue;
      const storeIds = digestStores(p);
      const d = weeklyData(db, { accountId: p.account_id, storeIds, now });
      const lines = digestLines(d);
      if (!lines.length) continue;
      const claim = db.prepare('INSERT OR IGNORE INTO weekly_digests (user_id, week) VALUES (?, ?)').run(p.id, week);
      if (!claim.changes) continue;
      const shop = p.restrict_store_id ? (db.prepare('SELECT name FROM stores WHERE id = ?').get(p.restrict_store_id) || {}).name || p.shop_name : p.shop_name;
      try {
        await mail.send({ to: p.email, ...messages.weekly({ name: p.name, shop, period: d.period, lines, link: cfg.publicUrl ? `${cfg.publicUrl}/cotacoes` : '' }) });
        sent++;
      } catch (err) {
        db.prepare('DELETE FROM weekly_digests WHERE user_id = ? AND week = ?').run(p.id, week);
        console.error('Resumo semanal não enviado:', err.message);
      }
    }
    return sent;
  };

  // ---------- Verificação em duas etapas ----------

  const secretOf = (sealed) => {
    try { return open(sealed, secretKey).s || null; } catch { return null; }
  };
  const securityRow = (id) => db.prepare('SELECT id, name, email, owner_id, totp_secret, totp_enabled_at, totp_last_step FROM users WHERE id = ?').get(id);
  const codesLeft = (id) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(id).c;
  // Quem administra precisa usar a verificação (ADMIN_2FA_REQUIRED, ligado por padrão no servidor), como no RG Notas.
  const required = (user) => !!cfg.adminTwoFactorRequired && !!user && isAdmin(user);
  // Entrou com o e-mail ou a senha certos, mas ainda não tem o aplicativo e precisa cadastrar agora.
  const needsSetup = (user) => !user.totp_enabled_at && required(user);
  const newRecoveryCodes = (userId) => {
    const codes = totp.recoveryCodes(8);
    const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
    db.transaction(() => {
      db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
      for (const c of codes) ins.run(userId, sha(totp.normalizeRecovery(c)));
    })();
    return codes;
  };
  // Aviso por e-mail de cada mudança na verificação. Sem e-mail configurado, não manda; uma falha não atrapalha a mudança.
  const notify2fa = (userId, change, left = null) => {
    if (!mail.enabled()) return Promise.resolve();
    const u = db.prepare('SELECT name, email FROM users WHERE id = ?').get(userId);
    if (!u) return Promise.resolve();
    const link = cfg.publicUrl ? `${cfg.publicUrl}/conta/seguranca` : '';
    return mail.send({ to: u.email, ...messages.twoFactor({ name: u.name, change, link, left }) })
      .catch((err) => console.error('Aviso da verificação em duas etapas não enviado:', err.message));
  };
  // Confere o código do aplicativo (sem repetir um já usado) ou, se allowRecovery, um código de recuperação.
  // Devolve 'totp', 'recuperacao' ou null.
  const checkSecond = (row, code, { allowRecovery = false } = {}) => {
    const secret = secretOf(row.totp_secret);
    if (secret) {
      const step = totp.verify(secret, code, { now: cfg.now(), lastStep: row.totp_last_step });
      if (step != null) {
        db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, row.id);
        return 'totp';
      }
    }
    if (!allowRecovery) return null;
    const norm = totp.normalizeRecovery(code);
    if (norm.length !== 10) return null;
    const used = db.prepare("UPDATE recovery_codes SET used_at = datetime('now') WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .run(row.id, sha(norm));
    if (!used.changes) return null;
    notify2fa(row.id, 'recuperacao', codesLeft(row.id));
    return 'recuperacao';
  };
  const disable2fa = (userId) => db.transaction(() => {
    db.prepare("UPDATE users SET totp_secret = '', totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?").run(userId);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM login_challenges WHERE user_id = ?').run(userId);
  })();
  const SEC_OK = {
    ligada: 'Verificação em duas etapas ligada.', desligada: 'Verificação em duas etapas desligada.',
    recuperacao: 'Você entrou com um código de recuperação. Ele não vale mais. Se perdeu o celular, desligue e ligue de novo com o celular novo.',
  };

  const securityPage = (req, res, extra = {}, status = 200) => {
    const row = securityRow(req.user.id);
    let pending = null;
    if (!row.totp_enabled_at && row.totp_secret) {
      const secret = secretOf(row.totp_secret);
      if (secret) pending = { secret, key: totp.groupKey(secret), url: totp.otpauthUrl({ secret, account: row.email }) };
    }
    res.set('Cache-Control', 'no-store');
    send(res, {
      title: 'Verificação em duas etapas', user: req.user,
      body: views.securityPage({
        user: { ...req.user, totp_enabled_at: row.totp_enabled_at }, pending, left: row.totp_enabled_at ? codesLeft(row.id) : null,
        saved: SEC_OK[req.query.ok] || null, required: required(req.user), ...extra,
      }),
    }, status);
  };

  app.get('/conta/seguranca', needLogin, (req, res) => securityPage(req, res));

  app.post('/conta/seguranca/iniciar', needLogin, (req, res) => {
    const row = securityRow(req.user.id);
    if (!row.totp_enabled_at) {
      db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(seal({ s: totp.newSecret() }, secretKey), row.id);
    }
    res.redirect('/conta/seguranca');
  });

  app.post('/conta/seguranca/cancelar', needLogin, (req, res) => {
    db.prepare("UPDATE users SET totp_secret = '' WHERE id = ? AND totp_enabled_at IS NULL").run(req.user.id);
    res.redirect('/conta/seguranca');
  });

  app.post('/conta/seguranca/ativar', needLogin, (req, res) => {
    const row = securityRow(req.user.id);
    if (row.totp_enabled_at) return res.redirect('/conta/seguranca');
    if (!row.totp_secret) return res.redirect('/conta/seguranca');
    if (!checkSecond(row, req.body.code)) {
      return securityPage(req, res, { error: 'O código não confere. Confira se o relógio do celular está certo e digite o código que aparece agora.' }, 400);
    }
    db.prepare('UPDATE users SET totp_enabled_at = ? WHERE id = ?').run(toSqlUtc(cfg.now()), row.id);
    const codes = newRecoveryCodes(row.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'duas_etapas_ligada' });
    notify2fa(row.id, 'ligada');
    securityPage(req, res, { codes, saved: SEC_OK.ligada });
  });

  app.post('/conta/seguranca/codigos', needLogin, (req, res) => {
    const row = securityRow(req.user.id);
    if (!row.totp_enabled_at) return res.redirect('/conta/seguranca');
    if (checkSecond(row, req.body.code) !== 'totp') return securityPage(req, res, { error: 'O código do aplicativo não confere.' }, 400);
    const codes = newRecoveryCodes(row.id);
    notify2fa(row.id, 'codigos');
    securityPage(req, res, { codes, saved: 'Códigos novos gerados. Os antigos não valem mais.' });
  });

  // Desligar pede o código do aplicativo (ou um de recuperação), como no RG Notas. Quem administra não desliga.
  app.post('/conta/seguranca/desligar', needLogin, (req, res) => {
    const row = securityRow(req.user.id);
    if (!row.totp_enabled_at) return res.redirect('/conta/seguranca');
    if (required(req.user)) return securityPage(req, res, { error: 'Quem administra o Cota Fácil precisa manter a verificação em duas etapas ligada.' }, 403);
    if (!checkSecond(row, req.body.code, { allowRecovery: true })) return securityPage(req, res, { error: 'O código não confere.' }, 400);
    disable2fa(row.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'duas_etapas_desligada' });
    notify2fa(row.id, 'desligada');
    res.redirect('/conta/seguranca?ok=desligada');
  });

  // Depois do código do e-mail (ou da senha) certo: guarda um desafio de 10 minutos e pede o código do aplicativo.
  // Quem precisa ligar a verificação e ainda não ligou cadastra o aplicativo nesta mesma tela.
  const setupView = (sealed, email) => {
    const secret = sealed && secretOf(sealed);
    return secret ? { secret, key: totp.groupKey(secret), url: totp.otpauthUrl({ secret, account: email }) } : null;
  };
  const startChallenge = (req, res, user) => {
    const token = newToken(24);
    const now = cfg.now().getTime();
    const sealed = user.totp_enabled_at ? null : seal({ s: totp.newSecret() }, secretKey);
    db.prepare('DELETE FROM login_challenges WHERE expires_at < ? OR user_id = ?').run(now, user.id);
    db.prepare('INSERT INTO login_challenges (token_hash, user_id, expires_at, setup_secret) VALUES (?, ?, ?, ?)')
      .run(sha(token), user.id, now + 10 * 60 * 1000, sealed);
    res.set('Cache-Control', 'no-store');
    const email = user.email || (db.prepare('SELECT email FROM users WHERE id = ?').get(user.id) || {}).email;
    send(res, { title: 'Código de verificação', body: views.codePage({ token, setup: setupView(sealed, email) }) });
  };

  app.post('/entrar/codigo', (req, res) => {
    const token = String(req.body.token || '').slice(0, 100);
    const ch = token ? db.prepare('SELECT * FROM login_challenges WHERE token_hash = ? AND expires_at > ?').get(sha(token), cfg.now().getTime()) : null;
    const login = (error, status) => send(res, { title: 'Entrar', body: loginBody({ error }) }, status);
    if (!ch) return login('O tempo para digitar o código acabou. Entre de novo.', 400);
    const row = db.prepare('SELECT id, name, email, owner_id, totp_secret, totp_enabled_at, totp_last_step FROM users WHERE id = ?').get(ch.user_id);
    const setup = row && !row.totp_enabled_at ? setupView(ch.setup_secret, row.email) : null;
    const again = (msg, status) => {
      res.set('Cache-Control', 'no-store');
      send(res, { title: 'Código de verificação', body: views.codePage({ token, error: msg, setup }) }, status);
    };
    const key = `codigo:${ch.user_id}`;
    if (limiter.blocked(req.ip, key) || ch.attempts >= 5) {
      db.prepare('DELETE FROM login_challenges WHERE id = ?').run(ch.id);
      return login('Muitas tentativas. Espere alguns minutos e entre de novo.', 429);
    }
    if (!row || (!row.totp_enabled_at && !(setup && needsSetup(row)))) {
      db.prepare('DELETE FROM login_challenges WHERE id = ?').run(ch.id);
      return res.redirect('/entrar');
    }
    const wrong = (msg) => {
      db.prepare('UPDATE login_challenges SET attempts = attempts + 1 WHERE id = ?').run(ch.id);
      limiter.fail(req.ip, key);
      return again(msg, 401);
    };
    let how;
    let codes = null;
    if (row.totp_enabled_at) {
      how = checkSecond(row, req.body.code, { allowRecovery: true });
      if (!how) return wrong('O código não confere. Digite o código que aparece agora no aplicativo.');
    } else {
      // Cadastro do aplicativo no próprio login: o primeiro código certo liga a verificação.
      const step = totp.verify(setup.secret, req.body.code, { now: cfg.now(), lastStep: 0 });
      if (step == null) return wrong('O código não confere. Confira se o relógio do celular está certo e digite o código que aparece agora.');
      db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = ?, totp_last_step = ? WHERE id = ?')
        .run(ch.setup_secret, toSqlUtc(cfg.now()), step, row.id);
      codes = newRecoveryCodes(row.id);
      how = 'totp';
    }
    db.prepare('DELETE FROM login_challenges WHERE id = ?').run(ch.id);
    if (!seatOk(row)) return login(SEAT_MSG, 403);
    limiter.reset(req.ip, key);
    sessions.login(res, row.id, req);
    if (codes) {
      logActivity(db, { user: row, accountId: row.owner_id || row.id, storeId: null, action: 'duas_etapas_ligada' });
      notify2fa(row.id, 'ligada');
      res.set('Cache-Control', 'no-store');
      return send(res, { title: 'Códigos de recuperação', body: views.loginCodesPage({ codes }) });
    }
    res.redirect(how === 'recuperacao' ? '/conta/seguranca?ok=recuperacao' : '/cotacoes');
  });

  // Quem perdeu o celular: o dono desliga para alguém da equipe, e quem administra desliga para o dono de uma loja.
  // Quem administra e perdeu tudo desliga a própria no servidor: npm run duas-etapas -- email.
  app.post('/equipe/:uid/duas-etapas', needLogin, ownerOnly, (req, res) => {
    const m = db.prepare('SELECT id, name FROM users WHERE id = ? AND owner_id = ?').get(Number(req.params.uid), req.user.id);
    if (!m) return notFound(req, res);
    disable2fa(m.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'duas_etapas_desligada', detail: m.name });
    notify2fa(m.id, 'zerada');
    res.redirect('/equipe?ok=1');
  });

  app.post('/admin/lojas/:id/duas-etapas', needLogin, adminOnly, (req, res) => {
    const u = db.prepare('SELECT id FROM users WHERE id = ? AND owner_id IS NULL').get(Number(req.params.id));
    if (!u) return notFound(req, res);
    disable2fa(u.id);
    notify2fa(u.id, 'zerada');
    res.redirect('/admin/lojas?ok=duas_etapas');
  });

  return {
    restockCount: (user) => restockFor(user).length,
    approvalCount: (user) => approvalRows(user).length,
    notifyApprovers, startChallenge, needsSetup, sendWeeklyDigests,
  };
}

module.exports = { registerExtras };
