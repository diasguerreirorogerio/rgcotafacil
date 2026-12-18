'use strict';

// Décima quarta rodada: despesas do caixa, rebaixa por vencimento, endereço dos produtos, cestas e kits, contas repetidas,
// fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato para o fornecedor e fornecedores parados.
// Nada aqui manda mensagem a ninguém: o extrato abre o WhatsApp com o texto pronto e quem manda é a loja, e a cotação
// das cestas nasce sem fornecedor chamado.

const {
  EXPENSE_CATEGORIES, EXPENSE_METHODS, expenseSummary, markdownRows, byLocation, kitCost, kitPrice, kitPurchase, duplicatePayables,
  suspensionOf, rotationRows, volumeDeal, statementTotals, statementText, idleSuppliers, nameKey,
} = require('./core/stockroom');
const { readPct } = require('./core/workshop');
const { averageConsumption } = require('./core/consumption');
const { unitCost } = require('./core/pricing');
const { daysLeft } = require('./core/lots');
const { historyRows, lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, sqlToDate } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const views = require('./views/almoxarifado');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const brDay = (day) => String(day || '').split('-').reverse().join('/');
const EVERY = [7, 15, 30, 60, 90];

function registerAlmoxarifado(app, ctx) {
  const {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const sqlDay = (sql) => (sql ? spDay(sqlToDate(sql)) : null);
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras muda isso.'));
  const activity = (req, action, detail, storeId = null, quoteId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId, action, detail });
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId);
  const productsById = (accountId) => new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.id, p]));
  const storeRows = (u, table, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND ${where}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const markupOf = (accountId) => (db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(accountId) || {}).markup_pct ?? 30;
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);

  // ---------- 1. Despesas do caixa ----------

  app.get('/despesas', needLogin, (req, res) => {
    const u = req.user;
    const from = addDays(today(), -100);
    const rows = storeRows(u, 'cash_expenses', 'spent_on >= ?', [from]);
    const month = today().slice(0, 7);
    const list = rows.filter((r) => r.spent_on.startsWith(month)).sort((a, b) => b.spent_on.localeCompare(a.spent_on) || b.id - a.id);
    send(res, {
      title: 'Despesas do caixa', user: u,
      body: views.expensesPage({
        summary: expenseSummary(rows, today(), 3), list, today: today(), canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store,
        saved: { salva: 'Despesa anotada.', apagada: 'Despesa apagada.' }[req.query.ok] || null,
        error: req.query.erro ? 'Confira a despesa: escreva o que foi, um valor maior que zero e um dia que não seja depois de hoje.' : null,
      }),
    });
  });

  app.post('/despesas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/despesas');
    const description = clean(req.body.description, 80);
    const amount = parseMoney(req.body.amount);
    const day = String(req.body.spent_on || '').trim() || today();
    const category = EXPENSE_CATEGORIES.includes(req.body.category) ? req.body.category : 'Outros';
    const method = Object.keys(EXPENSE_METHODS).includes(req.body.method) ? req.body.method : 'dinheiro';
    if (!description || !(amount > 0) || amount > 100000000 || !isDay(day) || day > today() || day < addDays(today(), -365)
      || storeRows(u, 'cash_expenses', 'spent_on = ?', [day]).length >= 300) return res.redirect(303, '/despesas?erro=1');
    db.prepare('INSERT INTO cash_expenses (account_id, store_id, spent_on, description, category, method, amount_cents, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, day, description, category, method, amount, u.name);
    activity(req, 'despesa_anotada', `${description}: ${R(amount)}`, u.store.id);
    res.redirect(303, '/despesas?ok=salva');
  });

  app.post('/despesas/:eid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const e = storeRow(req.user, 'cash_expenses', req.params.eid);
    if (!e) return notFound(req, res);
    db.prepare('DELETE FROM cash_expenses WHERE id = ?').run(e.id);
    activity(req, 'despesa_apagada', `${e.description}: ${R(e.amount_cents)}`, e.store_id);
    res.redirect(303, '/despesas?ok=apagada');
  });

  // ---------- 2. Rebaixa por vencimento ----------

  const markdownOf = (u, horizon = 15) => {
    const products = productsById(u.account_id);
    const byKey = new Map([...products.values()].map((p) => [p.item_key, p]));
    const last = lastPaidFor(db, u.account_id);
    const lots = storeRows(u, 'product_lots', 'closed_at IS NULL AND expires_on <= ?', [addDays(today(), horizon)]);
    return markdownRows(lots, (l) => products.get(l.product_id) || byKey.get(l.item_key) || null,
      (p) => { const l = last.get(p.item_key); return l ? unitCost(p, l.price_cents) : null; }, today(), horizon);
  };

  app.get('/rebaixa', needLogin, (req, res) => {
    const u = req.user;
    const promos = new Set(storeRows(u, 'store_promos', 'ends_on >= ?', [today()]).map((o) => o.product_id));
    send(res, {
      title: 'Rebaixa por vencimento', user: u,
      body: views.markdownPage({
        rows: markdownOf(u), promos, canPromo: !!u.perms.edit && !!u.store,
        saved: req.query.ok === 'oferta' ? 'Oferta criada até o dia em que o lote vence. Ela já aparece em Ofertas da loja, nas etiquetas e na tabela para clientes.' : null,
        error: req.query.erro ? 'Confira o preço da oferta: maior que zero e menor que o preço de venda, e o lote ainda não pode ter vencido.' : null,
      }),
    });
  });

  app.post('/rebaixa/oferta', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/rebaixa');
    const lot = storeRow(u, 'product_lots', req.body.lot_id);
    const p = lot ? (lot.product_id ? productOf(u.account_id, lot.product_id)
      : db.prepare('SELECT * FROM products WHERE account_id = ? AND item_key = ?').get(u.account_id, lot.item_key)) : null;
    const price = parseMoney(req.body.price);
    if (!lot || lot.closed_at || !p || !(price > 0) || (p.sale_cents && price >= p.sale_cents) || lot.expires_on < today()
      || daysLeft(lot.expires_on, today()) > 90) return res.redirect(303, '/rebaixa?erro=1');
    db.prepare('INSERT INTO store_promos (account_id, store_id, product_id, promo_cents, starts_on, ends_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, p.id, price, today(), lot.expires_on, `Rebaixa: vence em ${brDay(lot.expires_on)}`, u.name);
    activity(req, 'rebaixa_oferta', `${p.name}: ${R(price)} até ${brDay(lot.expires_on)}`, u.store.id);
    res.redirect(303, '/rebaixa?ok=oferta');
  });

  // ---------- 3. Endereço dos produtos ----------

  app.get('/produtos/enderecos', needLogin, (req, res) => {
    const u = req.user;
    const products = activeProducts(u.account_id);
    const print = req.query.imprimir === '1';
    const categories = [...new Set(products.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const category = categories.includes(req.query.categoria) ? req.query.categoria : '';
    const list = category ? products.filter((p) => p.category === category) : products;
    send(res, {
      title: print ? 'Roteiro da loja' : 'Endereço dos produtos', user: u, bare: print,
      body: print ? views.locationSheet({ groups: byLocation(list), shop: shopOf(u), today: today(), category })
        : views.locationsPage({
          groups: byLocation(list), categories, category, canEdit: !!u.perms.edit, total: products.length,
          withLocation: products.filter((p) => p.location).length,
          saved: req.query.ok === 'salvo' ? (() => { const n = Number(req.query.n) || 0; return n ? `${n === 1 ? '1 endereço salvo' : `${n} endereços salvos`}.` : 'Nada mudou.'; })() : null,
        }),
    });
  });

  app.post('/produtos/enderecos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const input = req.body.loc && typeof req.body.loc === 'object' ? req.body.loc : {};
    const products = productsById(u.account_id);
    const upd = db.prepare('UPDATE products SET location = ? WHERE id = ?');
    let n = 0;
    db.transaction(() => {
      for (const [k, v] of Object.entries(input).slice(0, 5000)) {
        const p = products.get(Number(String(k).replace(/^p/, '')));
        if (!p) continue;
        const loc = clean(v, 40);
        if (loc === (p.location || '')) continue;
        upd.run(loc, p.id);
        n++;
      }
    })();
    if (n) activity(req, 'enderecos_salvos', `${n} ${n === 1 ? 'produto' : 'produtos'}`);
    const cat = clean(req.body.categoria, 60);
    res.redirect(303, `/produtos/enderecos?ok=salvo&n=${n}${cat ? `&categoria=${encodeURIComponent(cat)}` : ''}`);
  });

  // ---------- 4. Cestas e kits ----------

  const kitOf = (u, id) => db.prepare('SELECT * FROM kits WHERE id = ? AND account_id = ?').get(Number(id), u.account_id);
  const kitItems = (id) => db.prepare('SELECT * FROM kit_items WHERE kit_id = ? ORDER BY id').all(id);
  const kitSummary = (u, kit, products, last) => {
    const c = kitCost(kitItems(kit.id), products, last);
    return { kit, ...c, price: kitPrice({ cost: c.cost, saleSum: c.saleSum, markupPct: kit.markup_pct ?? markupOf(u.account_id), sale: kit.sale_cents }) };
  };
  const KIT_OK = { criada: 'Cesta criada. Agora ponha os produtos.', item: 'Produto posto na cesta.', item_tirado: 'Produto tirado da cesta.', preco: 'Preço da cesta salvo.', apagada: 'Cesta apagada.' };

  app.get('/kits', needLogin, (req, res) => {
    const u = req.user;
    const products = productsById(u.account_id);
    const last = lastPaidFor(db, u.account_id);
    const kits = db.prepare('SELECT * FROM kits WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(u.account_id).map((k) => kitSummary(u, k, products, last));
    send(res, {
      title: 'Cestas e kits', user: u,
      body: views.kitsPage({ kits, canEdit: !!u.perms.edit, saved: KIT_OK[req.query.ok] || null, error: req.query.erro ? 'Escreva o nome da cesta.' : null }),
    });
  });

  app.post('/kits', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    if (!name || db.prepare('SELECT COUNT(*) AS c FROM kits WHERE account_id = ?').get(u.account_id).c >= 200) return res.redirect(303, '/kits?erro=1');
    const r = db.prepare('INSERT INTO kits (account_id, name, note, created_by) VALUES (?, ?, ?, ?)').run(u.account_id, name, clean(req.body.note, 200), u.name);
    activity(req, 'cesta_criada', name);
    res.redirect(303, `/kits/${r.lastInsertRowid}?ok=criada`);
  });

  app.get('/kits/:kid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const kit = kitOf(u, req.params.kid);
    if (!kit) return notFound(req, res);
    const products = productsById(u.account_id);
    const n = Number(req.query.cestas);
    const make = Number.isInteger(n) && n > 0 && n <= 10000 ? n : null;
    const items = kitItems(kit.id);
    send(res, {
      title: kit.name, user: u,
      body: views.kitPage({
        ...kitSummary(u, kit, products, lastPaidFor(db, u.account_id)), defaultPct: markupOf(u.account_id), products: activeProducts(u.account_id),
        make, purchase: make ? kitPurchase(items, products, make) : null, canEdit: !!u.perms.edit, canQuote: !!u.perms.edit && !!u.store,
        saved: KIT_OK[req.query.ok] || null,
        error: {
          item: 'Escolha um produto e uma quantidade maior que zero.', preco: 'O acréscimo vai de 0 a 1000% e o preço, se tiver, é maior que zero.',
          cestas: 'Escreva quantas cestas vai montar (de 1 a 10.000).', vazia: 'Ponha pelo menos um produto na cesta antes de cotar.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/kits/:kid(\\d+)/itens', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const kit = kitOf(u, req.params.kid);
    if (!kit) return notFound(req, res);
    const p = productOf(u.account_id, req.body.product_id);
    const qty = parseQty(req.body.qty);
    if (!p || !(qty > 0) || qty > 100000 || kitItems(kit.id).length >= 100) return res.redirect(303, `/kits/${kit.id}?erro=item`);
    db.prepare('INSERT INTO kit_items (kit_id, product_id, qty) VALUES (?, ?, ?) ON CONFLICT (kit_id, product_id) DO UPDATE SET qty = excluded.qty')
      .run(kit.id, p.id, qty);
    res.redirect(303, `/kits/${kit.id}?ok=item`);
  });

  app.post('/kits/:kid(\\d+)/itens/:iid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const kit = kitOf(req.user, req.params.kid);
    if (!kit) return notFound(req, res);
    db.prepare('DELETE FROM kit_items WHERE id = ? AND kit_id = ?').run(Number(req.params.iid), kit.id);
    res.redirect(303, `/kits/${kit.id}?ok=item_tirado`);
  });

  app.post('/kits/:kid(\\d+)/preco', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const kit = kitOf(u, req.params.kid);
    if (!kit) return notFound(req, res);
    const pctRaw = String(req.body.markup || '').trim();
    const pct = pctRaw ? readPct(pctRaw, 1000) : null;
    const saleRaw = String(req.body.sale || '').trim();
    const sale = saleRaw ? parseMoney(saleRaw) : null;
    if ((pctRaw && pct == null) || (saleRaw && !(sale > 0 && sale <= 100000000))) return res.redirect(303, `/kits/${kit.id}?erro=preco`);
    db.prepare('UPDATE kits SET markup_pct = ?, sale_cents = ?, name = ?, note = ? WHERE id = ?')
      .run(pct, sale, clean(req.body.name, 80) || kit.name, clean(req.body.note, 200), kit.id);
    if (sale && sale !== kit.sale_cents) activity(req, 'cesta_preco', `${kit.name}: ${R(sale)}`);
    res.redirect(303, `/kits/${kit.id}?ok=preco`);
  });

  app.post('/kits/:kid(\\d+)/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const kit = kitOf(u, req.params.kid);
    if (!kit) return notFound(req, res);
    if (!u.store) return res.redirect(303, `/kits/${kit.id}`);
    const n = Number(req.body.cestas);
    if (!(Number.isInteger(n) && n > 0 && n <= 10000)) return res.redirect(303, `/kits/${kit.id}?erro=cestas`);
    const items = kitPurchase(kitItems(kit.id), productsById(u.account_id), n).filter((r) => r.qty > 0)
      .map((r) => ({ name: r.product.name, unit: r.product.unit, qty: r.qty, category: r.product.category }));
    if (!items.length) return res.redirect(303, `/kits/${kit.id}?erro=vazia`);
    const r = createQuote(u.account_id, u.store.id, clean(`${n} ${kit.name}`, 80), (id) => addItems(id, u.account_id, items));
    if (r.error) return limitRedirect(res, r);
    activity(req, 'cotacao_cestas', `${n} × ${kit.name}`, u.store.id, r.id);
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  app.post('/kits/:kid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const kit = kitOf(req.user, req.params.kid);
    if (!kit) return notFound(req, res);
    db.prepare('DELETE FROM kits WHERE id = ?').run(kit.id);
    activity(req, 'cesta_apagada', kit.name);
    res.redirect(303, '/kits?ok=apagada');
  });

  // ---------- 5. Contas repetidas ----------

  const openPayables = (u) => (u.storeIds.length ? db.prepare(`SELECT * FROM payables WHERE account_id = ? AND paid_at IS NULL
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) ORDER BY due_on, id LIMIT 3000`).all(u.account_id, ...u.storeIds) : []);
  const ignoredPairs = (accountId) => new Set(db.prepare('SELECT first_id, second_id FROM payable_not_duplicates WHERE account_id = ?').all(accountId)
    .map((r) => `${r.first_id}-${r.second_id}`));
  const duplicatesOf = (u) => duplicatePayables(openPayables(u), ignoredPairs(u.account_id));

  app.get('/contas/repetidas', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Contas repetidas', user: u,
      body: views.duplicatesPage({
        pairs: duplicatesOf(u), canMark: !!u.perms.edit, canDelete: !!u.perms.approve,
        saved: { nao: 'Marcado: essas duas contas não aparecem mais aqui.', apagada: 'Conta apagada.' }[req.query.ok] || null,
      }),
    });
  });

  app.post('/contas/repetidas/nao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const [a, b] = [Number(req.body.a), Number(req.body.b)].sort((x, y) => x - y);
    const both = [a, b].every((id) => storeRow(u, 'payables', id));
    if (both && a !== b) db.prepare('INSERT OR IGNORE INTO payable_not_duplicates (account_id, first_id, second_id, marked_by) VALUES (?, ?, ?, ?)').run(u.account_id, a, b, u.name);
    res.redirect(303, '/contas/repetidas?ok=nao');
  });

  app.post('/contas/repetidas/:pid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const p = storeRow(req.user, 'payables', req.params.pid);
    if (!p) return notFound(req, res);
    if (p.paid_at) return res.redirect(303, '/contas/repetidas');
    db.prepare('DELETE FROM payables WHERE id = ?').run(p.id);
    activity(req, 'conta_apagada', `${p.supplier_name}, ${R(p.amount_cents)} (repetida)`, p.store_id);
    res.redirect(303, '/contas/repetidas?ok=apagada');
  });

  // ---------- 6. Fornecedor suspenso ----------

  const suspendedOf = (accountId) => db.prepare('SELECT * FROM suppliers WHERE user_id = ? AND suspended_on IS NOT NULL ORDER BY name COLLATE NOCASE').all(accountId)
    .map((s) => ({ supplier: s, susp: suspensionOf(s, today()) })).filter((r) => r.susp);

  app.get('/fornecedores-suspensos', needLogin, (req, res) => {
    const u = req.user;
    send(res, { title: 'Fornecedores suspensos', user: u, body: views.suspendedPage({ rows: suspendedOf(u.account_id), today: today() }) });
  });

  app.post('/fornecedores/:sid(\\d+)/suspender', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), u.account_id);
    if (!s) return notFound(req, res);
    if (req.body.voltar === '1') {
      db.prepare("UPDATE suppliers SET suspended_on = NULL, suspended_until = NULL, suspended_reason = '', suspended_by = '' WHERE id = ?").run(s.id);
      activity(req, 'fornecedor_reativado', s.name);
      return res.redirect(303, `/fornecedores/${s.id}?ok=suspensao#suspensao`);
    }
    const reason = clean(req.body.reason, 200);
    const until = String(req.body.until || '').trim();
    if (!reason || (until && (!isDay(until) || until <= today()))) return res.redirect(303, `/fornecedores/${s.id}?erro=suspender#suspensao`);
    db.prepare('UPDATE suppliers SET suspended_on = ?, suspended_until = ?, suspended_reason = ?, suspended_by = ? WHERE id = ?')
      .run(today(), until || null, reason, u.name, s.id);
    activity(req, 'fornecedor_suspenso', `${s.name}: ${reason}${until ? ` (até ${brDay(until)})` : ''}`);
    res.redirect(303, `/fornecedores/${s.id}?ok=suspensao#suspensao`);
  });

  // ---------- 7. Contagem rotativa ----------

  const everyOf = (accountId) => (db.prepare('SELECT count_every_days FROM users WHERE id = ?').get(accountId) || {}).count_every_days || 30;
  const lastCountedOf = (u) => {
    const m = new Map();
    if (!u.storeIds.length) return m;
    const rows = db.prepare(`SELECT l.product_id, MAX(c.created_at) AS at FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id
      WHERE c.account_id = ? AND (c.store_id IS NULL OR c.store_id IN (${inList(u.storeIds)})) AND l.product_id IS NOT NULL GROUP BY l.product_id`)
      .all(u.account_id, ...u.storeIds);
    for (const r of rows) m.set(r.product_id, sqlDay(r.at));
    return m;
  };
  const rotationOf = (u) => rotationRows(activeProducts(u.account_id), lastCountedOf(u), today(), everyOf(u.account_id));

  app.get('/contagem-rotativa', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Contagem rotativa', user: u,
      body: views.rotationPage({
        rows: rotationOf(u), every: everyOf(u.account_id), options: EVERY, canSet: !!u.perms.approve, today: today(),
        saved: req.query.ok === 'prazo' ? 'Prazo salvo.' : null,
      }),
    });
  });

  app.post('/contagem-rotativa/prazo', needLogin, needApprove, (req, res) => {
    const n = Number(req.body.every);
    if (EVERY.includes(n)) db.prepare('UPDATE users SET count_every_days = ? WHERE id = ?').run(n, req.user.account_id);
    res.redirect(303, '/contagem-rotativa?ok=prazo');
  });

  // ---------- 8. Desconto por quantidade ----------

  const rateOf = (accountId) => (db.prepare('SELECT money_rate_bp FROM users WHERE id = ?').get(accountId) || {}).money_rate_bp ?? null;

  app.get('/desconto-quantidade', needLogin, (req, res) => {
    const u = req.user;
    const q = req.query;
    const product = q.produto ? productOf(u.account_id, q.produto) : null;
    const last = product ? lastPaidFor(db, u.account_id).get(product.item_key) || null : null;
    const avg = product ? averageConsumption(historyRows(db, u.account_id, product.item_key, u.storeFilter).filter((r) => r.bought), today()) : null;
    const raw = (k) => String(q[k] ?? '').trim();
    const money = (k, fallback) => (raw(k) ? parseMoney(raw(k)) : fallback);
    const qtyOf = (k, fallback) => (raw(k) ? parseQty(raw(k)) : fallback);
    const rateRaw = raw('taxa');
    const input = {
      product, last, avg,
      normal: money('normal', last ? last.price_cents : null), offer: money('oferta', null), qty: qtyOf('qtd', null),
      stock: qtyOf('estoque', product && product.stock_qty > 0 ? product.stock_qty : 0),
      perWeek: qtyOf('consumo', avg ? Math.round(avg.perWeek * 100) / 100 : null),
      rateBp: rateRaw ? (readPct(rateRaw, 20) != null ? Math.round(readPct(rateRaw, 20) * 100) : undefined) : rateOf(u.account_id),
      shelfDays: raw('validade') ? Number(raw('validade')) : null,
      raw: { normal: raw('normal'), oferta: raw('oferta'), qtd: raw('qtd'), estoque: raw('estoque'), consumo: raw('consumo'), taxa: rateRaw, validade: raw('validade') },
    };
    const asked = raw('oferta') !== '' || raw('qtd') !== '';
    const badShelf = input.shelfDays != null && !(Number.isInteger(input.shelfDays) && input.shelfDays > 0 && input.shelfDays <= 3650);
    const result = asked && input.rateBp !== undefined && !badShelf ? volumeDeal({ ...input, shelfDays: badShelf ? null : input.shelfDays }) : null;
    send(res, {
      title: 'Desconto por quantidade', user: u,
      body: views.volumePage({
        ...input, result, products: activeProducts(u.account_id),
        error: !asked ? null : input.rateBp === undefined ? 'A taxa do dinheiro é uma porcentagem ao mês, como 1,5.'
          : badShelf ? 'A validade é um número de dias, como 90.'
            : result && result.error === 'dados' ? 'Escreva o preço de sempre, o preço com desconto e a quantidade, todos maiores que zero.'
              : result && result.error === 'preco' ? 'O preço com desconto precisa ser menor que o preço de sempre.' : null,
      }),
    });
  });

  // ---------- 9. Extrato para o fornecedor ----------

  app.get('/fornecedores/:sid(\\d+)/extrato', needLogin, (req, res) => {
    const u = req.user;
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), u.account_id);
    if (!s) return notFound(req, res);
    const to = isDay(req.query.ate) && req.query.ate <= today() ? req.query.ate : today();
    const defFrom = addDays(to, -30);
    const from = isDay(req.query.de) && req.query.de <= to && req.query.de >= addDays(to, -366) ? req.query.de : defFrom;
    const orders = db.prepare(`SELECT o.*, q.title, q.store_id FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE o.supplier_id = ? AND q.user_id = ? ORDER BY o.sent_at, o.id`).all(s.id, u.account_id)
      .filter((o) => u.storeIds.includes(o.store_id)).filter((o) => { const d = sqlDay(o.sent_at); return d >= from && d <= to; });
    const orderIds = new Set(db.prepare(`SELECT o.id FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE o.supplier_id = ? AND q.user_id = ?`)
      .all(s.id, u.account_id).map((o) => o.id));
    const key = nameKey(s.name);
    const payables = storeRows(u, 'payables', 'due_on >= ? AND due_on <= ?', [from, to])
      .filter((p) => (p.order_id ? orderIds.has(p.order_id) : nameKey(p.supplier_name) === key))
      .sort((a, b) => a.due_on.localeCompare(b.due_on) || a.id - b.id);
    const credits = storeRows(u, 'supplier_credits', 'supplier_id = ?', [s.id])
      .filter((c) => { const d = sqlDay(c.created_at); return d >= from && d <= to; });
    const totals = statementTotals({ orders, payables, credits }, today());
    const text = statementText({ shop: shopOf(u), supplier: s.name, from, to, orders, payables, credits, totals });
    const print = req.query.imprimir === '1';
    send(res, {
      title: `Extrato de ${s.name}`, user: u, bare: print,
      body: views.statementPage({ supplier: s, from, to, orders, payables, credits, totals, text, print, today: today(), shop: shopOf(u), day: sqlDay }),
    });
  });

  // ---------- 10. Fornecedores parados ----------

  app.get('/fornecedores-parados', needLogin, (req, res) => {
    const u = req.user;
    const days = [60, 90, 180].includes(Number(req.query.dias)) ? Number(req.query.dias) : 90;
    const suppliers = db.prepare('SELECT * FROM suppliers WHERE user_id = ? AND archived_at IS NULL').all(u.account_id);
    const orders = db.prepare(`SELECT o.supplier_id, o.sent_at, o.total_cents, o.freight_cents, q.store_id FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE q.user_id = ? AND o.supplier_id IS NOT NULL`).all(u.account_id).filter((o) => u.storeIds.includes(o.store_id))
      .map((o) => ({ supplier_id: o.supplier_id, day: sqlDay(o.sent_at), cents: o.total_cents + (o.freight_cents || 0) }));
    const notes = historyRows(db, u.account_id, null, u.storeFilter).filter((r) => r.bought && r.quote_id == null && r.supplier_id)
      .map((r) => ({ supplier_id: r.supplier_id, day: String(r.recorded_at).slice(0, 10), cents: Math.round(r.price_cents * r.qty) }));
    const answered = new Map(db.prepare(`SELECT i.supplier_id, COUNT(*) AS n FROM invites i JOIN quotes q ON q.id = i.quote_id
      WHERE q.user_id = ? AND i.responded_at IS NOT NULL GROUP BY i.supplier_id`).all(u.account_id).map((r) => [r.supplier_id, r.n]));
    send(res, {
      title: 'Fornecedores parados', user: u,
      body: views.idlePage({ data: idleSuppliers(suppliers, [...orders, ...notes], today(), days), days, answered, today: today() }),
    });
  });

  // ---------- Ligações com as outras telas ----------

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
    views.supplierSuspension({
      supplier: s, susp: suspensionOf(s, today()), canSet: !!req.user.perms.approve, today: today(),
      error: req.query.erro === 'suspender' ? 'Escreva o motivo. A data “até”, se tiver, é depois de hoje.' : null, saved: req.query.ok === 'suspensao',
    })];

  const earlierInviteExtra = hooks.inviteExtra;
  const inviteExtra = (req) => {
    const before = earlierInviteExtra ? earlierInviteExtra(req) : null;
    const suspended = new Map(suspendedOf(req.user.account_id).map((r) => [r.supplier.id, r.susp]));
    return (inv) => [before ? before(inv) : '', suspended.has(inv.supplier_id) ? views.suspendedBadge(suspended.get(inv.supplier_id)) : ''];
  };

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => [
    ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
    { label: 'Contas em aberto que parecem lançadas duas vezes', href: '/contas/repetidas', n: duplicatesOf(u).length },
    { label: 'Produtos para rebaixar: vencem em até 5 dias', href: '/rebaixa', n: markdownOf(u, 5).filter((r) => r.md).length },
    { label: 'Categorias com a contagem atrasada', href: '/contagem-rotativa', n: rotationOf(u).filter((r) => r.status === 'atrasada').length },
  ];

  return { supplierExtra, inviteExtra, todayLinks };
}

module.exports = { registerAlmoxarifado };
