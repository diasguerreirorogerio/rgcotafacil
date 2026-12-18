'use strict';

// Décima segunda rodada: cheques emitidos, comodato de equipamentos, datas comerciais, ficha técnica, embalagem e medida dos
// produtos, cobertura do estoque, estoque mínimo sugerido, tabela de preços para clientes e margem por categoria.
// Nada aqui manda mensagem a ninguém nem fala com banco: os textos abrem no WhatsApp e quem manda é a loja.

const {
  chequeSummary, chequeNumber, loanRows, upcomingDates, dateWindowPurchases, unitCost, readPositive, recipeCost, coverageRows,
  minRows, customerPriceRows, customerPriceText, categoryMargins, CONTENT_UNITS, CHEQUE_STATUS,
} = require('./core/counter');
const { pricingRows } = require('./core/pricing');
const { historyRows, lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay, toSqlUtc } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { daysBetween } = require('./core/stock');
const views = require('./views/balcao');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const ids = (raw, max = 500) => [...new Set([].concat(raw || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, max);

function registerBalcao(app, ctx) {
  const {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, action, detail });
  const activeSuppliers = (accountId) => db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(accountId);
  const supplierOf = (accountId, id) => db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(id), accountId);
  const supplierMap = (accountId) => new Map(db.prepare('SELECT id, name FROM suppliers WHERE user_id = ?').all(accountId).map((s) => [s.id, s]));
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at);
  const productOf = (accountId, id) => db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId);
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);
  const storeRows = (u, table, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND ${where}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const markupOf = (accountId) => (db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(accountId) || {}).markup_pct ?? 30;
  const categoryPctsOf = (accountId) => new Map(db.prepare('SELECT category, pct FROM category_markups WHERE account_id = ?').all(accountId).map((r) => [r.category, r.pct]));
  // Compras por produto (histórico das lojas que o usuário vê).
  const boughtOf = (u) => {
    const map = new Map();
    for (const r of historyRows(db, u.account_id, null, u.storeIds)) {
      if (!r.bought) continue;
      if (!map.has(r.item_key)) map.set(r.item_key, []);
      map.get(r.item_key).push(r);
    }
    return map;
  };

  // ---------- 1. Cheques emitidos ----------

  const CHEQUE_OK = {
    salvo: 'Cheque anotado.', compensado: 'Cheque marcado como compensado.', devolvido: 'Cheque marcado como devolvido.',
    cancelado: 'Cheque cancelado.', aberto: 'Cheque de volta para a compensar.', apagado: 'Cheque apagado.',
  };

  app.get('/cheques', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const all = storeRows(u, 'cheques');
    const closed = all.filter((c) => c.status !== 'aberto').sort((a, b) => String(b.status_on || '').localeCompare(String(a.status_on || '')) || b.id - a.id).slice(0, 20);
    send(res, {
      title: 'Cheques emitidos', user: u,
      body: views.chequesPage({
        summary: chequeSummary(all, day), closed, suppliers: supplierMap(u.account_id), supplierList: activeSuppliers(u.account_id), today: day,
        canEdit: !!u.perms.edit && !!u.store, canDelete: !!u.perms.approve, storeName: u.allStores.length > 1 && u.store ? u.store.name : null,
        saved: CHEQUE_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira o cheque: para quem (um fornecedor ou um nome), um valor maior que zero e as datas (bom para no dia da emissão ou depois).' : null,
      }),
    });
  });

  app.post('/cheques', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/cheques');
    const s = req.body.supplier_id ? supplierOf(u.account_id, req.body.supplier_id) : null;
    const payee = s ? s.name : clean(req.body.payee, 80);
    const amount = parseMoney(req.body.amount);
    const issued = String(req.body.issued_on || '').trim() || today();
    const good = String(req.body.good_for || '').trim();
    if (!payee || !(amount > 0) || !isDay(issued) || issued > today() || !isDay(good) || good < issued || daysBetween(issued, good) > 400) {
      return res.redirect(303, '/cheques?erro=1');
    }
    if (db.prepare("SELECT COUNT(*) AS c FROM cheques WHERE account_id = ? AND status = 'aberto'").get(u.account_id).c >= 1000) return res.redirect(303, '/cheques?erro=1');
    db.prepare(`INSERT INTO cheques (account_id, store_id, supplier_id, payee, number, bank, amount_cents, issued_on, good_for, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, s ? s.id : null, payee, chequeNumber(req.body.number),
      clean(req.body.bank, 40), amount, issued, good, clean(req.body.note, 120), u.name);
    activity(req, 'cheque_anotado', `${payee}, ${R(amount)}, bom para ${good.split('-').reverse().join('/')}`, u.store.id);
    res.redirect(303, '/cheques?ok=salvo');
  });

  app.post('/cheques/:cid(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'cheques', req.params.cid);
    if (!c) return notFound(req, res);
    const status = Object.keys(CHEQUE_STATUS).includes(req.body.status) ? req.body.status : null;
    if (!status) return res.redirect(303, '/cheques?erro=1');
    db.prepare('UPDATE cheques SET status = ?, status_on = ? WHERE id = ?').run(status, status === 'aberto' ? null : today(), c.id);
    activity(req, 'cheque_situacao', `${c.payee}, ${R(c.amount_cents)}: ${CHEQUE_STATUS[status].toLocaleLowerCase('pt-BR')}`, c.store_id);
    res.redirect(303, `/cheques?ok=${status}#cheque-${c.id}`);
  });

  app.post('/cheques/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'cheques', req.params.cid);
    if (!c) return notFound(req, res);
    if (!req.user.perms.approve) return forbidden(req, res, 'Só o dono da conta ou quem aprova compras apaga um cheque.');
    db.prepare('DELETE FROM cheques WHERE id = ?').run(c.id);
    res.redirect(303, '/cheques?ok=apagado');
  });

  // Pagar uma conta de A pagar com cheque: a conta fica paga (forma Cheque) e o cheque entra na lista.
  const payWhere = (u) => `account_id = ? AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`;
  app.post('/contas/:pid(\\d+)/cheque', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = u.storeIds.length ? db.prepare(`SELECT * FROM payables WHERE id = ? AND ${payWhere(u)}`).get(Number(req.params.pid), u.account_id, ...u.storeIds) : null;
    if (!p) return notFound(req, res);
    const good = String(req.body.good_for || '').trim();
    if (p.paid_at || !isDay(good) || good < today() || daysBetween(today(), good) > 400) return res.redirect(303, `/contas?erro=cheque#conta-${p.id}`);
    const supplier = db.prepare('SELECT id FROM suppliers WHERE user_id = ? AND name = ? ORDER BY archived_at IS NOT NULL, id LIMIT 1').get(u.account_id, p.supplier_name);
    db.transaction(() => {
      db.prepare(`INSERT INTO cheques (account_id, store_id, supplier_id, payee, number, bank, amount_cents, issued_on, good_for, payable_id, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, p.store_id ?? (u.store ? u.store.id : null), supplier ? supplier.id : null,
        p.supplier_name || 'Conta a pagar', chequeNumber(req.body.number), clean(req.body.bank, 40), p.amount_cents, today(), good, p.id,
        clean(p.description, 120), u.name);
      db.prepare("UPDATE payables SET paid_at = ?, paid_by = ?, paid_on = ?, paid_method = 'Cheque' WHERE id = ?").run(toSqlUtc(cfg.now()), u.name, today(), p.id);
    })();
    activity(req, 'conta_paga_cheque', `${p.supplier_name}, ${R(p.amount_cents)}, bom para ${good.split('-').reverse().join('/')}`, p.store_id);
    res.redirect(303, `/contas?ok=cheque#conta-${p.id}`);
  });

  const chequesDue = (u) => storeRows(u, 'cheques', "status = 'aberto' AND good_for <= ?", [addDays(today(), 1)]).length;

  // ---------- 2. Comodato de equipamentos ----------

  const loansOf = (u, where = '1', args = []) => loanRows(storeRows(u, 'equipment_loans', where, args), today());
  const LOAN_OK = { salvo: 'Equipamento anotado.', devolvido: 'Equipamento marcado como devolvido.', apagado: 'Equipamento apagado da lista.' };

  app.get('/comodato', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Equipamentos em comodato', user: u,
      body: views.loansPage({
        rows: loansOf(u), suppliers: supplierMap(u.account_id), supplierList: activeSuppliers(u.account_id), today: today(), canEdit: !!u.perms.edit,
        saved: LOAN_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o fornecedor e escreva o nome do equipamento. A chegada não pode ser depois de hoje, e o fim do contrato vem depois da chegada.' : null,
      }),
    });
  });

  app.post('/comodato', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const s = supplierOf(u.account_id, req.body.supplier_id);
    const fromCard = req.body.volta === 'ficha' && s;
    const name = clean(req.body.name, 80);
    const start = String(req.body.started_on || '').trim() || today();
    const end = String(req.body.ends_on || '').trim();
    if (!s || !name || !isDay(start) || start > today() || (end && (!isDay(end) || end < start))) {
      return res.redirect(303, fromCard ? `/fornecedores/${s.id}?erro=comodato#comodato` : '/comodato?erro=1');
    }
    if (db.prepare('SELECT COUNT(*) AS c FROM equipment_loans WHERE account_id = ?').get(u.account_id).c >= 500) return res.redirect(303, '/comodato?erro=1');
    db.prepare(`INSERT INTO equipment_loans (account_id, store_id, supplier_id, name, tag, started_on, ends_on, terms, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store ? u.store.id : null, s.id, name, clean(req.body.tag, 40), start, end || null,
      clean(req.body.terms, 160), clean(req.body.note, 120), u.name);
    activity(req, 'comodato_anotado', `${name} (${s.name})`, u.store ? u.store.id : null);
    res.redirect(303, fromCard ? `/fornecedores/${s.id}#comodato` : '/comodato?ok=salvo');
  });

  app.post('/comodato/:lid(\\d+)/devolver', needLogin, needEdit, (req, res) => {
    const l = storeRow(req.user, 'equipment_loans', req.params.lid);
    if (!l) return notFound(req, res);
    if (!l.returned_on) {
      db.prepare('UPDATE equipment_loans SET returned_on = ? WHERE id = ?').run(today(), l.id);
      activity(req, 'comodato_devolvido', l.name, l.store_id);
    }
    res.redirect(303, '/comodato?ok=devolvido');
  });

  app.post('/comodato/:lid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const l = storeRow(req.user, 'equipment_loans', req.params.lid);
    if (!l) return notFound(req, res);
    db.prepare('DELETE FROM equipment_loans WHERE id = ?').run(l.id);
    res.redirect(303, '/comodato?ok=apagado');
  });

  const loansEnding = (u) => loansOf(u, 'returned_on IS NULL AND ends_on IS NOT NULL AND ends_on <= ?', [addDays(today(), 30)]).length;

  // ---------- 3. Datas comerciais ----------

  const WINDOW = 30;
  app.get('/datas-comerciais', needLogin, (req, res) => {
    const u = req.user;
    const dates = upcomingDates(today(), 200);
    const current = dates.find((d) => d.key === req.query.data) || dates[0] || null;
    let rows = [];
    if (current) {
      const all = [];
      for (const list of boughtOf(u).values()) all.push(...list);
      const products = new Map(activeProducts(u.account_id).map((p) => [p.item_key, p]));
      rows = dateWindowPurchases(all, current.lastYear, { windowDays: WINDOW }).map((r) => ({ ...r, product: products.get(r.key) || null }));
    }
    send(res, {
      title: 'Datas comerciais', user: u,
      body: views.datesPage({ dates, current, rows, windowDays: WINDOW, canQuote: !!u.perms.edit && !!u.store, error: req.query.erro ? 'Marque pelo menos um produto.' : null }),
    });
  });

  app.post('/datas-comerciais/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/datas-comerciais');
    const date = upcomingDates(today(), 200).find((d) => d.key === req.body.data);
    const chosen = ids(req.body.sel, 200);
    const products = chosen.length ? db.prepare(`SELECT * FROM products WHERE account_id = ? AND id IN (${inList(chosen)}) ORDER BY name`).all(u.account_id, ...chosen) : [];
    if (!date || !products.length) return res.redirect(303, `/datas-comerciais?erro=1${date ? `&data=${date.key}` : ''}`);
    const all = [];
    for (const list of boughtOf(u).values()) all.push(...list);
    const qty = new Map(dateWindowPurchases(all, date.lastYear, { windowDays: WINDOW }).map((r) => [r.key, r.qty]));
    const items = products.map((p) => ({ name: p.name, unit: p.unit, qty: Math.round((qty.get(p.item_key) || (p.qty > 0 ? p.qty : 1)) * 1000) / 1000, category: p.category }));
    const r = createQuote(u.account_id, u.store.id, `${date.name} ${date.day.slice(0, 4)}`, (id) => addItems(id, u.account_id, items));
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_data_comercial', detail: `${date.name}, ${items.length} ${items.length === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  // ---------- 4. Ficha técnica ----------

  const recipeOf = (accountId, id) => db.prepare('SELECT * FROM recipes WHERE id = ? AND account_id = ?').get(Number(id), accountId);
  const recipeItems = (id) => db.prepare('SELECT * FROM recipe_items WHERE recipe_id = ? ORDER BY id').all(id);
  const costOf = (accountId, recipe, products, lastPaid) => recipeCost(recipe, recipeItems(recipe.id), products, lastPaid, { defaultPct: markupOf(accountId) });
  const productsById = (accountId) => new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.id, p]));
  const RECIPE_OK = { salva: 'Ficha salva.', item: 'Ingrediente posto.', tirado: 'Ingrediente tirado.', custo: 'Custo de hoje guardado. Quando os ingredientes mudarem de preço, a diferença aparece aqui.', apagada: 'Ficha apagada.' };

  app.get('/fichas', needLogin, (req, res) => {
    const u = req.user;
    const products = productsById(u.account_id);
    const lastPaid = lastPaidFor(db, u.account_id);
    const recipes = db.prepare('SELECT * FROM recipes WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(u.account_id)
      .map((recipe) => ({ recipe, cost: costOf(u.account_id, recipe, products, lastPaid) }));
    send(res, {
      title: 'Fichas técnicas', user: u,
      body: views.recipesPage({ recipes, canEdit: !!u.perms.edit, saved: RECIPE_OK[req.query.ok] || null, error: req.query.erro ? 'Escreva o nome e quanto a receita rende (maior que zero).' : null }),
    });
  });

  app.post('/fichas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    const yieldQty = readPositive(req.body.yield_qty, 100000);
    if (!name || !yieldQty) return res.redirect(303, '/fichas?erro=1');
    if (db.prepare('SELECT COUNT(*) AS c FROM recipes WHERE account_id = ?').get(u.account_id).c >= 300) return res.redirect(303, '/fichas?erro=1');
    const r = db.prepare('INSERT INTO recipes (account_id, name, yield_qty, yield_unit, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(u.account_id, name, yieldQty, clean(req.body.yield_unit, 20) || 'unidade', u.name);
    activity(req, 'ficha_tecnica', name);
    res.redirect(303, `/fichas/${r.lastInsertRowid}`);
  });

  const recipeView = (req, res, recipe, extra = {}, status = 200) => {
    const u = req.user;
    send(res, {
      title: recipe.name, user: u,
      body: views.recipePage({
        recipe, cost: costOf(u.account_id, recipe, productsById(u.account_id), lastPaidFor(db, u.account_id)),
        products: activeProducts(u.account_id).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')), canEdit: !!u.perms.edit,
        saved: RECIPE_OK[req.query.ok] || null, error: null, ...extra,
      }),
    }, status);
  };

  app.get('/fichas/:rid(\\d+)', needLogin, (req, res) => {
    const recipe = recipeOf(req.user.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    recipeView(req, res, recipe, {
      error: { item: 'Escolha o produto e uma quantidade maior que zero.', dados: 'Confira os dados: nome, rendimento maior que zero e valores em reais como 12,50.' }[req.query.erro] || null,
    });
  });

  app.post('/fichas/:rid(\\d+)', needLogin, needEdit, (req, res) => {
    const recipe = recipeOf(req.user.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    const name = clean(req.body.name, 80);
    const yieldQty = readPositive(req.body.yield_qty, 100000);
    const money = (raw) => { const s = String(raw || '').trim(); if (!s) return { ok: true, v: null }; const v = parseMoney(s); return { ok: v != null && v >= 0, v }; };
    const other = money(req.body.other);
    const sale = money(req.body.sale);
    const markupRaw = String(req.body.markup || '').trim();
    const markup = markupRaw ? Number(markupRaw.replace(',', '.')) : null;
    if (!name || !yieldQty || !other.ok || !sale.ok || (sale.v === 0) || (markup != null && !(Number.isFinite(markup) && markup >= 0 && markup <= 1000))) {
      return res.redirect(303, `/fichas/${recipe.id}?erro=dados`);
    }
    db.prepare('UPDATE recipes SET name = ?, yield_qty = ?, yield_unit = ?, other_cents = ?, markup_pct = ?, sale_cents = ?, note = ? WHERE id = ?')
      .run(name, yieldQty, clean(req.body.yield_unit, 20) || 'unidade', other.v || 0, markup, sale.v, clean(req.body.note, 1000), recipe.id);
    res.redirect(303, `/fichas/${recipe.id}?ok=salva`);
  });

  app.post('/fichas/:rid(\\d+)/itens', needLogin, needEdit, (req, res) => {
    const recipe = recipeOf(req.user.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    const p = productOf(req.user.account_id, req.body.product_id);
    const qty = readPositive(req.body.qty, 100000);
    const unit = CONTENT_UNITS.includes(req.body.qty_unit) ? req.body.qty_unit : '';
    if (!p || !qty || db.prepare('SELECT COUNT(*) AS c FROM recipe_items WHERE recipe_id = ?').get(recipe.id).c >= 60) return res.redirect(303, `/fichas/${recipe.id}?erro=item`);
    db.prepare('INSERT INTO recipe_items (recipe_id, product_id, qty, qty_unit) VALUES (?, ?, ?, ?)').run(recipe.id, p.id, qty, unit);
    res.redirect(303, `/fichas/${recipe.id}?ok=item`);
  });

  app.post('/fichas/:rid(\\d+)/itens/:iid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const recipe = recipeOf(req.user.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    db.prepare('DELETE FROM recipe_items WHERE id = ? AND recipe_id = ?').run(Number(req.params.iid), recipe.id);
    res.redirect(303, `/fichas/${recipe.id}?ok=tirado`);
  });

  app.post('/fichas/:rid(\\d+)/custo', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const recipe = recipeOf(u.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    const cost = costOf(u.account_id, recipe, productsById(u.account_id), lastPaidFor(db, u.account_id));
    if (cost.perUnit > 0) db.prepare('UPDATE recipes SET saved_cost_cents = ?, saved_at = ? WHERE id = ?').run(cost.perUnit, toSqlUtc(cfg.now()), recipe.id);
    res.redirect(303, `/fichas/${recipe.id}?ok=custo`);
  });

  app.post('/fichas/:rid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const recipe = recipeOf(req.user.account_id, req.params.rid);
    if (!recipe) return notFound(req, res);
    db.prepare('DELETE FROM recipes WHERE id = ?').run(recipe.id);
    res.redirect(303, '/fichas?ok=apagada');
  });

  // ---------- 5 e 6. Embalagem e medida ----------

  app.get('/produtos/embalagem', needLogin, (req, res) => {
    const u = req.user;
    const q = clean(req.query.q, 60);
    const needle = q.toLocaleLowerCase('pt-BR');
    const lastPaid = lastPaidFor(db, u.account_id);
    const rows = activeProducts(u.account_id).filter((p) => !needle || p.name.toLocaleLowerCase('pt-BR').includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).slice(0, 300).map((p) => {
        const cost = (lastPaid.get(p.item_key) || {}).price_cents ?? null;
        return { product: p, cost, unitCost: unitCost(p, cost) };
      });
    send(res, {
      title: 'Embalagem e medida', user: u,
      body: views.packPage({
        rows, canEdit: !!u.perms.edit, query: q, saved: req.query.ok ? 'Embalagem e medida salvas.' : null,
        error: req.query.erro ? 'Confira os números: maiores que zero, como 12 ou 0,5. Conteúdo precisa do número e da unidade juntos.' : null,
      }),
    });
  });

  app.post('/produtos/embalagem', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const list = ids(req.body.ids, 300);
    const products = list.length ? db.prepare(`SELECT * FROM products WHERE account_id = ? AND id IN (${inList(list)})`).all(u.account_id, ...list) : [];
    const changes = [];
    for (const p of products) {
      const packRaw = String(req.body[`pack_${p.id}`] ?? '').trim();
      const cqRaw = String(req.body[`cq_${p.id}`] ?? '').trim();
      const cu = CONTENT_UNITS.includes(req.body[`cu_${p.id}`]) ? req.body[`cu_${p.id}`] : '';
      const pack = packRaw ? readPositive(packRaw, 10000) : null;
      const cq = cqRaw ? readPositive(cqRaw, 100000) : null;
      if ((packRaw && !pack) || (cqRaw && !cq) || (!!cq !== !!cu)) return res.redirect(303, '/produtos/embalagem?erro=1');
      const packValue = pack && pack !== 1 ? pack : null;
      if (packValue !== (p.pack_qty ?? null) || cq !== (p.content_qty ?? null) || cu !== (p.content_unit || '')) changes.push([packValue, cq, cu, p.id, p.name]);
    }
    const up = db.prepare('UPDATE products SET pack_qty = ?, content_qty = ?, content_unit = ? WHERE id = ?');
    db.transaction(() => { for (const c of changes) up.run(c[0], c[1], c[2], c[3]); })();
    if (changes.length) activity(req, 'embalagem_medida', changes.length === 1 ? changes[0][4] : `${changes.length} produtos`);
    res.redirect(303, '/produtos/embalagem?ok=1');
  });

  // ---------- 7. Cobertura do estoque ----------

  app.get('/cobertura', needLogin, (req, res) => {
    const u = req.user;
    const excessDays = [30, 60, 90].includes(Number(req.query.dias)) ? Number(req.query.dias) : 60;
    const cov = coverageRows(activeProducts(u.account_id), boughtOf(u), lastPaidFor(db, u.account_id), today(), { excessDays });
    send(res, { title: 'Cobertura do estoque', user: u, body: views.coveragePage({ cov, excessDays }) });
  });

  // ---------- 8. Estoque mínimo sugerido ----------

  const SAFETY = 50;
  const leadOf = (raw) => ([3, 7, 14].includes(Number(raw)) ? Number(raw) : 7);
  app.get('/minimo-sugerido', needLogin, (req, res) => {
    const u = req.user;
    const leadDays = leadOf(req.query.dias);
    send(res, {
      title: 'Estoque mínimo sugerido', user: u,
      body: views.minPage({
        rows: minRows(activeProducts(u.account_id), boughtOf(u), today(), { leadDays, safetyPct: SAFETY }).slice(0, 300), leadDays, safetyPct: SAFETY,
        canEdit: !!u.perms.edit, saved: req.query.ok ? `Mínimo de ${req.query.ok === '1' ? '1 produto' : `${Number(req.query.ok) || 0} produtos`} atualizado. A reposição já usa o novo valor.` : null,
        error: req.query.erro ? 'Marque pelo menos um produto.' : null,
      }),
    });
  });

  app.post('/minimo-sugerido', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const leadDays = leadOf(req.body.dias);
    const chosen = new Set(ids(req.body.sel, 300));
    if (!chosen.size) return res.redirect(303, `/minimo-sugerido?dias=${leadDays}&erro=1`);
    const rows = minRows(activeProducts(u.account_id), boughtOf(u), today(), { leadDays, safetyPct: SAFETY }).filter((r) => chosen.has(r.product.id) && r.changed);
    const up = db.prepare('UPDATE products SET min_qty = ? WHERE id = ? AND account_id = ?');
    db.transaction(() => { for (const r of rows) up.run(r.suggested, r.product.id, u.account_id); })();
    if (rows.length) activity(req, 'minimo_sugerido', rows.length === 1 ? rows[0].product.name : `${rows.length} produtos`);
    res.redirect(303, `/minimo-sugerido?dias=${leadDays}&ok=${rows.length}`);
  });

  // ---------- 9. Tabela de preços para clientes ----------

  const priceTableOf = (u, category) => {
    const day = today();
    const promos = new Map();
    for (const p of storeRows(u, 'store_promos', 'starts_on <= ? AND ends_on >= ?', [day, day])) {
      const old = promos.get(p.product_id);
      if (!old || p.promo_cents < old.promo_cents) promos.set(p.product_id, p);
    }
    const products = activeProducts(u.account_id);
    const categories = [...new Set(products.filter((p) => p.sale_cents > 0).map((p) => p.category || 'Outros'))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const groups = customerPriceRows(products, promos).filter((g) => !category || g.name === category);
    return { groups, categories, total: groups.reduce((s, g) => s + g.rows.length, 0) };
  };

  app.get('/tabela-clientes', needLogin, (req, res) => {
    const u = req.user;
    const category = clean(req.query.categoria, 60);
    const note = clean(req.query.recado, 120);
    const t = priceTableOf(u, category);
    send(res, {
      title: 'Tabela de preços para clientes', user: u,
      body: views.customerPricesPage({ ...t, category, note, text: customerPriceText({ shop: shopOf(u), groups: t.groups, today: today(), note }) }),
    });
  });

  app.get('/tabela-clientes/imprimir', needLogin, (req, res) => {
    const u = req.user;
    const t = priceTableOf(u, clean(req.query.categoria, 60));
    send(res, { title: 'Tabela de preços', user: u, bare: true, body: views.customerPricesPrint({ groups: t.groups, shop: shopOf(u), today: today() }) });
  });

  // ---------- 10. Margem por categoria ----------

  app.get('/margem-categorias', needLogin, (req, res) => {
    const u = req.user;
    const rows = pricingRows(activeProducts(u.account_id), lastPaidFor(db, u.account_id), { defaultPct: markupOf(u.account_id), categoryPcts: categoryPctsOf(u.account_id) });
    send(res, { title: 'Margem por categoria', user: u, body: views.marginsPage({ cats: categoryMargins(rows), defaultPct: markupOf(u.account_id) }) });
  });

  // ---------- Ligações com as outras telas ----------

  const earlierPayablesMore = hooks.payablesMore;
  const payablesMore = (req) => {
    const before = earlierPayablesMore ? earlierPayablesMore(req) : { rowExtra: null, box: '', saved: null, error: null };
    const canEdit = !!req.user.perms.edit;
    return {
      rowExtra: (p) => [before.rowExtra ? before.rowExtra(p) : '', views.payWithCheque(p, { canEdit, today: today() })],
      box: before.box,
      saved: before.saved || (req.query.ok === 'cheque' ? 'Conta paga com cheque. O cheque está na lista de cheques a compensar.' : null),
      error: before.error || (req.query.erro === 'cheque' ? 'Confira o cheque: a data “bom para” é hoje ou depois, e a conta ainda não pode estar paga.' : null),
    };
  };

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => {
    const rows = loansOf(req.user, 'supplier_id = ?', [s.id]).sort((a, b) => (a.status === 'devolvido') - (b.status === 'devolvido'));
    return [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
      views.supplierLoans({ supplier: s, rows, canEdit: !!req.user.perms.edit, today: today(), error: req.query.erro === 'comodato' })];
  };

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => [
    ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
    { label: 'Cheques que podem compensar até amanhã', href: '/cheques', n: chequesDue(u) },
    { label: 'Equipamentos em comodato com contrato vencido ou acabando em 30 dias', href: '/comodato', n: loansEnding(u) },
  ];

  return { payablesMore, supplierExtra, todayLinks };
}

module.exports = { registerBalcao };
