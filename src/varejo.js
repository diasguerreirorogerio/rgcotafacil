'use strict';

// Décima primeira rodada: ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, fornecedor contra fornecedor,
// produtos sem cotar, previsão de gasto, contatos do fornecedor, marcas não aceitas, juros e multas pagos e tarefas da equipe.
// Nada aqui manda mensagem a ninguém: os textos abrem no WhatsApp e quem manda é a loja.

const {
  promoRows, creditSummary, creditReminderText, parsePriceList, matchProduct, bestListPrices, headToHead, staleQuotes,
  spendForecast, parseBrands, rejectedRows, lateFeeSummary, lateFeeRate, taskGroups, MAX_LIST_ROWS,
} = require('./core/retail');
const { itemKey } = require('./core/history');
const { words } = require('./core/names');
const { daysBetween } = require('./core/stock');
const { historyRows, lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay, sqlToDate, toSqlUtc } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { toCsv, csvMoney } = require('./core/csv');
const views = require('./views/varejo');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const brDay = (day) => (day ? day.split('-').reverse().join('/') : '');
const ROLES = ['Vendedor', 'Financeiro', 'Entregas', 'Gerente', 'Outro'];

function registerVarejo(app, ctx) {
  const {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, shopName, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode fazer isso.'));
  const accountActivity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, action, detail });
  const activeSuppliers = (accountId) => db.prepare('SELECT id, name, phone, contact FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(accountId);
  const supplierOf = (accountId, id) => db.prepare('SELECT id, name, phone, contact FROM suppliers WHERE id = ? AND user_id = ?').get(Number(id), accountId);
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at);
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);
  const storeRows = (u, table, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND ${where}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const readMonths = (raw) => ([3, 6, 12].includes(Number(raw)) ? Number(raw) : 6);
  const sinceMonths = (months) => `${addDays(today(), -Math.round(months * 30.4))} 03:00:00`;

  // ---------- 1. Ofertas da loja ----------

  const promosOf = (u) => {
    const products = new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(u.account_id).map((p) => [p.id, p]));
    return promoRows(storeRows(u, 'store_promos'), products, lastPaidFor(db, u.account_id), today());
  };
  const PROMO_OK = { salva: 'Oferta salva.', apagada: 'Oferta apagada.', encerrada: 'Oferta encerrada hoje.' };

  app.get('/ofertas', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const rows = promosOf(u);
    const products = activeProducts(u.account_id).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    send(res, {
      title: 'Ofertas da loja', user: u,
      body: views.promosPage({
        running: rows.filter((r) => r.status === 'andamento'), scheduled: rows.filter((r) => r.status === 'agendada'),
        ended: rows.filter((r) => r.status === 'encerrada' && r.promo.ends_on >= addDays(day, -60)).reverse(),
        products, today: day, canEdit: !!u.perms.edit && !!u.store, preset: Number(req.query.produto) || null,
        storeName: u.allStores.length > 1 && u.store ? u.store.name : null,
        saved: PROMO_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o produto, um preço de oferta maior que zero e as datas (o fim no mesmo dia ou depois do começo, até 90 dias).' : null,
      }),
    });
  });

  app.post('/ofertas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/ofertas');
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.body.product_id), u.account_id);
    const price = parseMoney(req.body.price);
    const start = String(req.body.starts_on || '').trim() || today();
    const end = String(req.body.ends_on || '').trim();
    if (!p || !(price > 0) || !isDay(start) || !isDay(end) || end < start || end < today() || daysBetween(start, end) > 90) {
      return res.redirect(303, '/ofertas?erro=1');
    }
    const open = db.prepare('SELECT COUNT(*) AS c FROM store_promos WHERE account_id = ? AND ends_on >= ?').get(u.account_id, today()).c;
    if (open >= 300) return res.redirect(303, '/ofertas?erro=1');
    db.prepare('INSERT INTO store_promos (account_id, store_id, product_id, promo_cents, starts_on, ends_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, p.id, price, start, end, clean(req.body.note, 80), u.name);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, action: 'oferta_criada', detail: `${p.name}: ${R(price)} de ${brDay(start)} a ${brDay(end)}` });
    res.redirect(303, '/ofertas?ok=salva');
  });

  app.post('/ofertas/:oid(\\d+)/encerrar', needLogin, needEdit, (req, res) => {
    const o = storeRow(req.user, 'store_promos', req.params.oid);
    if (!o) return notFound(req, res);
    const day = today();
    if (o.starts_on > day) db.prepare('DELETE FROM store_promos WHERE id = ?').run(o.id);
    else if (o.ends_on >= day) db.prepare('UPDATE store_promos SET ends_on = ? WHERE id = ?').run(addDays(day, -1) < o.starts_on ? day : addDays(day, -1), o.id);
    res.redirect(303, `/ofertas?ok=${o.starts_on > day ? 'apagada' : 'encerrada'}`);
  });

  app.post('/ofertas/:oid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const o = storeRow(req.user, 'store_promos', req.params.oid);
    if (!o) return notFound(req, res);
    db.prepare('DELETE FROM store_promos WHERE id = ?').run(o.id);
    res.redirect(303, '/ofertas?ok=apagada');
  });

  app.get('/ofertas/cartazes', needLogin, (req, res) => {
    const u = req.user;
    const ids = new Set([].concat(req.query.sel || []).map(Number).filter((n) => Number.isInteger(n) && n > 0));
    const rows = promosOf(u).filter((r) => r.status !== 'encerrada' && (!ids.size || ids.has(r.promo.id))).slice(0, 100);
    send(res, { title: 'Cartazes de oferta', user: u, bare: true, body: views.promoPosters({ rows, shop: shopOf(u) }) });
  });

  const promosEnding = (u) => promosOf(u).filter((r) => r.status === 'andamento' && r.daysLeft <= 1).length;

  // ---------- 2. Caderneta de fiado ----------

  const customersOf = (u, archived = false) => {
    const list = storeRows(u, 'credit_customers', archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
    if (!list.length) return [];
    const entries = db.prepare(`SELECT * FROM credit_entries WHERE customer_id IN (${inList(list.map((c) => c.id))})`).all(...list.map((c) => c.id));
    const by = new Map(list.map((c) => [c.id, []]));
    for (const e of entries) by.get(e.customer_id).push(e);
    const day = today();
    return list.map((c) => ({ ...c, entries: by.get(c.id), sum: creditSummary(c, by.get(c.id), day) }));
  };
  const CREDIT_OK = {
    cliente: 'Cliente cadastrado na caderneta.', lancado: 'Lançamento anotado.', apagado: 'Lançamento apagado.', salvo: 'Dados do cliente salvos.',
    arquivado: 'Cliente arquivado. Ele sai da lista, e a caderneta fica guardada.', voltou: 'Cliente de volta na lista.',
  };

  app.get('/fiado', needLogin, (req, res) => {
    const u = req.user;
    const all = customersOf(u);
    const withBalance = all.filter((c) => c.sum.balance > 0).sort((a, b) => b.sum.balance - a.sum.balance);
    send(res, {
      title: 'Caderneta de fiado', user: u,
      body: views.creditPage({
        withBalance, settled: all.filter((c) => c.sum.balance <= 0).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
        archived: customersOf(u, true), canEdit: !!u.perms.edit && !!u.store, storeName: u.allStores.length > 1 && u.store ? u.store.name : null,
        saved: CREDIT_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o nome do cliente. O limite, se tiver, é um valor maior que zero (como 200,00).' : null,
      }),
    });
  });

  app.post('/fiado', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/fiado');
    const name = clean(req.body.name, 80);
    const limitRaw = String(req.body.limit || '').trim();
    const limit = limitRaw ? parseMoney(limitRaw) : null;
    if (!name || (limitRaw && !(limit > 0))) return res.redirect(303, '/fiado?erro=1');
    if (db.prepare('SELECT COUNT(*) AS c FROM credit_customers WHERE account_id = ?').get(u.account_id).c >= 2000) return res.redirect(303, '/fiado?erro=1');
    const r = db.prepare('INSERT INTO credit_customers (account_id, store_id, name, phone, limit_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, name, clean(req.body.phone, 30), limit, clean(req.body.note, 200), u.name);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, action: 'fiado_cliente', detail: name });
    res.redirect(303, `/fiado/${r.lastInsertRowid}?ok=cliente`);
  });

  app.get('/fiado/:cid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const base = storeRow(u, 'credit_customers', req.params.cid);
    if (!base) return notFound(req, res);
    const entries = db.prepare('SELECT * FROM credit_entries WHERE customer_id = ? ORDER BY day DESC, id DESC').all(base.id);
    const sum = creditSummary(base, entries, today());
    send(res, {
      title: `Fiado: ${base.name}`, user: u,
      body: views.creditCustomerPage({
        customer: base, entries, sum, today: today(), canEdit: !!u.perms.edit, canDeleteAll: !!u.perms.approve, me: u,
        text: sum.balance > 0 ? creditReminderText({ shop: shopOf(u), customer: base, balance: sum.balance }) : null,
        saved: CREDIT_OK[req.query.ok] || null,
        error: {
          1: 'Confira o lançamento: um valor maior que zero e um dia que não seja no futuro.',
          limite: 'Esta compra passa do limite do cliente. Para anotar assim mesmo, marque “Anotar mesmo passando do limite”.',
          dados: 'Escreva o nome do cliente. O limite, se tiver, é um valor maior que zero.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/fiado/:cid(\\d+)/lancar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c = storeRow(u, 'credit_customers', req.params.cid);
    if (!c) return notFound(req, res);
    const kind = req.body.kind === 'pagamento' ? 'pagamento' : 'compra';
    const amount = parseMoney(req.body.amount);
    const day = String(req.body.day || '').trim() || today();
    if (!(amount > 0) || !isDay(day) || day > today() || amount > 100000000) return res.redirect(303, `/fiado/${c.id}?erro=1`);
    if (kind === 'compra' && c.limit_cents > 0 && req.body.over !== '1') {
      const entries = db.prepare('SELECT * FROM credit_entries WHERE customer_id = ?').all(c.id);
      if (creditSummary(c, entries, today()).balance + amount > c.limit_cents) return res.redirect(303, `/fiado/${c.id}?erro=limite`);
    }
    db.prepare('INSERT INTO credit_entries (account_id, customer_id, kind, amount_cents, day, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, c.id, kind, amount, day, clean(req.body.note, 120), u.name);
    logActivity(db, { user: u, accountId: u.account_id, storeId: c.store_id, action: kind === 'compra' ? 'fiado_compra' : 'fiado_pagamento', detail: `${c.name}, ${R(amount)}` });
    res.redirect(303, `/fiado/${c.id}?ok=lancado`);
  });

  app.post('/fiado/:cid(\\d+)/lancamentos/:eid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'credit_customers', req.params.cid);
    if (!c) return notFound(req, res);
    const e = db.prepare('SELECT * FROM credit_entries WHERE id = ? AND customer_id = ?').get(Number(req.params.eid), c.id);
    if (!e) return notFound(req, res);
    if (!req.user.perms.approve && e.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga este lançamento.');
    db.prepare('DELETE FROM credit_entries WHERE id = ?').run(e.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: c.store_id, action: 'fiado_apagado', detail: `${c.name}, ${e.kind} de ${R(e.amount_cents)}` });
    res.redirect(303, `/fiado/${c.id}?ok=apagado`);
  });

  app.post('/fiado/:cid(\\d+)/dados', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'credit_customers', req.params.cid);
    if (!c) return notFound(req, res);
    const name = clean(req.body.name, 80);
    const limitRaw = String(req.body.limit || '').trim();
    const limit = limitRaw ? parseMoney(limitRaw) : null;
    if (!name || (limitRaw && !(limit > 0))) return res.redirect(303, `/fiado/${c.id}?erro=dados`);
    db.prepare('UPDATE credit_customers SET name = ?, phone = ?, limit_cents = ?, note = ? WHERE id = ?').run(name, clean(req.body.phone, 30), limit, clean(req.body.note, 200), c.id);
    res.redirect(303, `/fiado/${c.id}?ok=salvo`);
  });

  app.post('/fiado/:cid(\\d+)/arquivar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'credit_customers', req.params.cid);
    if (!c) return notFound(req, res);
    const back = !!c.archived_at;
    db.prepare('UPDATE credit_customers SET archived_at = ? WHERE id = ?').run(back ? null : toSqlUtc(cfg.now()), c.id);
    res.redirect(303, back ? `/fiado/${c.id}?ok=voltou` : '/fiado?ok=arquivado');
  });

  const creditLate = (u) => customersOf(u).filter((c) => c.sum.balance > 0 && (c.sum.overLimit || c.sum.daysOpen > 30)).length;

  // ---------- 3. Tabelas de preço do fornecedor ----------

  const listsOf = (accountId) => db.prepare(`SELECT l.*, s.name AS supplier, (SELECT COUNT(*) FROM price_list_items i WHERE i.list_id = l.id) AS n,
      (SELECT COUNT(*) FROM price_list_items i WHERE i.list_id = l.id AND i.item_key IS NOT NULL) AS matched
    FROM price_lists l JOIN suppliers s ON s.id = l.supplier_id WHERE l.account_id = ? ORDER BY l.received_on DESC, l.id DESC LIMIT 200`).all(accountId);
  const listItems = (accountId) => db.prepare(`SELECT i.*, l.supplier_id, s.name AS supplier, l.received_on, l.valid_until, l.id AS list_id
    FROM price_list_items i JOIN price_lists l ON l.id = i.list_id JOIN suppliers s ON s.id = l.supplier_id
    WHERE l.account_id = ? AND i.item_key IS NOT NULL`).all(accountId);
  const productsByKey = (accountId) => new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.item_key, p]));
  const LIST_OK = { salva: 'Tabela de preços guardada.', apagada: 'Tabela apagada.' };

  const listsPage = (req, res, extra = {}, status = 200) => {
    const acc = req.user.account_id;
    const keys = productsByKey(acc);
    const best = bestListPrices(listItems(acc).map((it) => ({ ...it, name: (keys.get(it.item_key) || it).name, unit: (keys.get(it.item_key) || it).unit })),
      lastPaidFor(db, acc), today());
    send(res, {
      title: 'Tabelas de preço', user: req.user,
      body: views.priceListsPage({
        lists: listsOf(acc), best, suppliers: activeSuppliers(acc), today: today(), canEdit: !!req.user.perms.edit, preset: Number(req.query.f) || null,
        saved: LIST_OK[req.query.ok] || null, ...extra,
      }),
    }, status);
  };

  app.get('/tabelas-preco', needLogin, (req, res) => listsPage(req, res));

  app.post('/tabelas-preco/previa', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = supplierOf(acc, req.body.supplier_id);
    const received = String(req.body.received_on || '').trim() || today();
    const valid = String(req.body.valid_until || '').trim();
    const values = { supplier_id: req.body.supplier_id, received_on: received, valid_until: valid, text: String(req.body.text || '').slice(0, 60000), note: clean(req.body.note, 120) };
    if (!s || !isDay(received) || received > today() || (valid && (!isDay(valid) || valid < received))) {
      return listsPage(req, res, { values, error: 'Escolha o fornecedor e confira as datas: a tabela não pode ser de um dia no futuro, e a validade fica no mesmo dia ou depois.' }, 400);
    }
    const parsed = parsePriceList(values.text);
    if (!parsed.rows.length) return listsPage(req, res, { values, error: 'Nenhuma linha com produto e preço. Cole uma linha por produto, com o preço no fim (como “Café 500 g 15,90”).' }, 400);
    const products = activeProducts(acc).map((p) => ({ ...p, _words: words(p.name) }));
    const rows = parsed.rows.map((r) => ({ ...r, product: matchProduct(r.name, r.unit, products) }));
    send(res, {
      title: 'Conferir tabela de preços', user: req.user,
      body: views.priceListPreview({ supplier: s, values, rows, errors: parsed.errors, products, lastPaid: lastPaidFor(db, acc), max: MAX_LIST_ROWS }),
    });
  });

  app.post('/tabelas-preco', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = supplierOf(acc, req.body.supplier_id);
    const received = String(req.body.received_on || '').trim();
    const valid = String(req.body.valid_until || '').trim();
    if (!s || !isDay(received) || received > today() || (valid && (!isDay(valid) || valid < received))) return res.redirect(303, '/tabelas-preco');
    const keys = new Map(db.prepare('SELECT id, item_key FROM products WHERE account_id = ?').all(acc).map((p) => [p.id, p.item_key]));
    const rows = [];
    for (let i = 0; i < MAX_LIST_ROWS; i++) {
      if (!(`n${i}` in req.body)) continue;
      if (req.body[`skip${i}`] === '1') continue;
      const name = clean(req.body[`n${i}`], 120);
      const price = parseMoney(req.body[`p${i}`]);
      if (!name || !(price > 0)) continue;
      const pid = Number(req.body[`m${i}`]);
      rows.push({ name, unit: clean(req.body[`u${i}`], 20), price, key: keys.get(pid) || null });
    }
    if (!rows.length) return res.redirect(303, '/tabelas-preco');
    const id = db.transaction(() => {
      const r = db.prepare('INSERT INTO price_lists (account_id, supplier_id, received_on, valid_until, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(acc, s.id, received, valid || null, clean(req.body.note, 120), req.user.name);
      const ins = db.prepare('INSERT INTO price_list_items (list_id, name, unit, price_cents, item_key) VALUES (?, ?, ?, ?, ?)');
      for (const x of rows) ins.run(r.lastInsertRowid, x.name, x.unit, x.price, x.key);
      return r.lastInsertRowid;
    })();
    accountActivity(req, 'tabela_preco', `${s.name}, ${rows.length} ${rows.length === 1 ? 'produto' : 'produtos'}`);
    res.redirect(303, `/tabelas-preco/${id}?ok=salva`);
  });

  const listOf = (accountId, id) => db.prepare(`SELECT l.*, s.name AS supplier FROM price_lists l JOIN suppliers s ON s.id = l.supplier_id
    WHERE l.id = ? AND l.account_id = ?`).get(Number(id), accountId);

  app.get('/tabelas-preco/:lid(\\d+)', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const l = listOf(acc, req.params.lid);
    if (!l) return notFound(req, res);
    const items = db.prepare('SELECT * FROM price_list_items WHERE list_id = ? ORDER BY id').all(l.id);
    const keys = productsByKey(acc);
    send(res, {
      title: `Tabela de ${l.supplier}`, user: req.user,
      body: views.priceListPage({ list: l, items, products: keys, lastPaid: lastPaidFor(db, acc), canEdit: !!req.user.perms.edit, today: today(), saved: LIST_OK[req.query.ok] || null }),
    });
  });

  app.post('/tabelas-preco/:lid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const l = listOf(req.user.account_id, req.params.lid);
    if (!l) return notFound(req, res);
    db.prepare('DELETE FROM price_lists WHERE id = ?').run(l.id);
    accountActivity(req, 'tabela_apagada', `${l.supplier}, ${brDay(l.received_on)}`);
    res.redirect(303, '/tabelas-preco?ok=apagada');
  });

  // ---------- 4. Fornecedor contra fornecedor ----------

  app.get('/fornecedor-x-fornecedor', needLogin, (req, res) => {
    const u = req.user;
    const months = readMonths(req.query.meses);
    const suppliers = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY archived_at IS NOT NULL, name').all(u.account_id);
    const a = suppliers.find((s) => s.id === Number(req.query.a)) || null;
    const b = suppliers.find((s) => s.id === Number(req.query.b)) || null;
    let result = null;
    if (a && b && a.id !== b.id && u.storeIds.length) {
      const rows = db.prepare(`SELECT quote_id, item_key, item_name, unit, qty, supplier_id, price_cents, recorded_at FROM price_history
        WHERE account_id = ? AND quote_id IS NOT NULL AND supplier_id IN (?, ?) AND recorded_at >= ? AND store_id IN (${inList(u.storeIds)})`)
        .all(u.account_id, a.id, b.id, sinceMonths(months), ...u.storeIds);
      result = headToHead(rows, a.id, b.id);
    }
    send(res, { title: 'Fornecedor x fornecedor', user: u, body: views.headToHeadPage({ suppliers, a, b, months, result, same: !!a && !!b && a.id === b.id }) });
  });

  // ---------- 5. Produtos sem cotar ----------

  app.get('/sem-cotar', needLogin, (req, res) => {
    const u = req.user;
    const days = [60, 90, 180].includes(Number(req.query.dias)) ? Number(req.query.dias) : 90;
    const products = new Map(activeProducts(u.account_id).map((p) => [p.item_key, p]));
    const rows = staleQuotes(historyRows(db, u.account_id, null, u.storeIds), products, today(), { days, window: 180 }).slice(0, 200);
    send(res, {
      title: 'Produtos sem cotar', user: u,
      body: views.staleQuotesPage({ rows, days, canQuote: !!u.perms.edit && !!u.store, error: req.query.erro ? 'Marque pelo menos um produto.' : null }),
    });
  });

  app.post('/sem-cotar/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/sem-cotar');
    const ids = [...new Set([].concat(req.body.sel || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
    const products = ids.length ? db.prepare(`SELECT * FROM products WHERE account_id = ? AND id IN (${inList(ids)}) ORDER BY name`).all(u.account_id, ...ids) : [];
    if (!products.length) return res.redirect(303, '/sem-cotar?erro=1');
    const items = products.map((p) => ({ name: p.name, unit: p.unit, qty: p.qty > 0 ? p.qty : 1, category: p.category }));
    const r = createQuote(u.account_id, u.store.id, 'Cotar de novo', (id) => addItems(id, u.account_id, items));
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_sem_cotar', detail: `${items.length} ${items.length === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  // ---------- 6. Previsão de gasto ----------

  const forecastOf = (u, days) => {
    const bought = new Map();
    for (const r of historyRows(db, u.account_id, null, u.storeIds)) {
      if (!r.bought) continue;
      if (!bought.has(r.item_key)) bought.set(r.item_key, []);
      bought.get(r.item_key).push(r);
    }
    return spendForecast(activeProducts(u.account_id), bought, today(), { days });
  };

  app.get('/previsao-gasto', needLogin, (req, res) => {
    const u = req.user;
    const days = [7, 15, 30].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const forecast = forecastOf(u, days);
    const budgets = new Map(db.prepare('SELECT category, amount_cents FROM budgets WHERE account_id = ?').all(u.account_id)
      .map((b) => [b.category.toLocaleLowerCase('pt-BR'), b.amount_cents]));
    send(res, { title: 'Previsão de gasto', user: u, body: views.forecastPage({ forecast, days, budgets }) });
  });

  app.get('/previsao-gasto.csv', needLogin, (req, res) => {
    const days = [7, 15, 30].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const forecast = forecastOf(req.user, days);
    const rows = [['Categoria', 'Produto', 'Unidade', 'Consumo por semana', `Quantidade em ${days} dias`, 'Último preço pago', 'Previsão']];
    const n = (x) => String(Math.round(x * 10) / 10).replace('.', ',');
    for (const c of forecast.categories) for (const it of c.items) rows.push([c.name, it.product.name, it.product.unit, n(it.perWeek), n(it.qty), csvMoney(it.price), csvMoney(it.total)]);
    rows.push(['Total', '', '', '', '', '', csvMoney(forecast.total)]);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="previsao-de-gasto.csv"', 'Cache-Control': 'no-store' });
    res.send(toCsv(rows));
  });

  // ---------- 7. Contatos do fornecedor ----------

  const contactsOf = (accountId, supplierId = null) => db.prepare(`SELECT c.*, s.name AS supplier FROM supplier_contacts c JOIN suppliers s ON s.id = c.supplier_id
    WHERE c.account_id = ?${supplierId ? ' AND c.supplier_id = ?' : ''} ORDER BY s.name, c.name`).all(...(supplierId ? [accountId, supplierId] : [accountId]));

  app.post('/fornecedores/:sid(\\d+)/contatos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = supplierOf(acc, req.params.sid);
    if (!s) return notFound(req, res);
    const name = clean(req.body.name, 60);
    const email = clean(req.body.email, 120);
    if (!name || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      || db.prepare('SELECT COUNT(*) AS c FROM supplier_contacts WHERE supplier_id = ?').get(s.id).c >= 20) {
      return res.redirect(303, `/fornecedores/${s.id}?erro=contato#contatos`);
    }
    db.prepare('INSERT INTO supplier_contacts (account_id, supplier_id, name, role, phone, email, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(acc, s.id, name, ROLES.includes(req.body.role) ? req.body.role : '', clean(req.body.phone, 30), email, clean(req.body.note, 120));
    accountActivity(req, 'contato_fornecedor', `${s.name}: ${name}`);
    res.redirect(303, `/fornecedores/${s.id}#contatos`);
  });

  app.post('/fornecedores/:sid(\\d+)/contatos/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const c = db.prepare('SELECT * FROM supplier_contacts WHERE id = ? AND supplier_id = ? AND account_id = ?').get(Number(req.params.cid), Number(req.params.sid), acc);
    if (!c) return notFound(req, res);
    db.prepare('DELETE FROM supplier_contacts WHERE id = ?').run(c.id);
    res.redirect(303, `/fornecedores/${c.supplier_id}#contatos`);
  });

  app.get('/contatos-fornecedores', needLogin, (req, res) => {
    const q = clean(req.query.q, 60);
    const plainQ = q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const all = contactsOf(req.user.account_id);
    const rows = plainQ ? all.filter((c) => [c.name, c.supplier, c.role, c.phone, c.email].some((x) => norm(x).includes(plainQ))) : all;
    send(res, { title: 'Contatos dos fornecedores', user: req.user, body: views.contactsPage({ rows, q, total: all.length }) });
  });

  // ---------- 8. Marcas não aceitas ----------

  const brandMap = (accountId) => new Map(db.prepare("SELECT item_key, rejected_brands FROM products WHERE account_id = ? AND rejected_brands != ''")
    .all(accountId).map((p) => [p.item_key, parseBrands(p.rejected_brands)]));

  app.get('/produtos/marcas', needLogin, (req, res) => {
    const n = Number(req.query.n) || 0;
    send(res, {
      title: 'Marcas não aceitas', user: req.user,
      body: views.brandsPage({
        products: activeProducts(req.user.account_id).sort((a, b) => (b.rejected_brands ? 1 : 0) - (a.rejected_brands ? 1 : 0) || a.name.localeCompare(b.name, 'pt-BR')),
        canEdit: !!req.user.perms.edit,
        saved: req.query.ok ? `Marcas salvas${n ? ` (${n} ${n === 1 ? 'mudança' : 'mudanças'})` : ''}.` : null,
      }),
    });
  });

  app.post('/produtos/marcas', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const input = req.body.marcas && typeof req.body.marcas === 'object' ? req.body.marcas : {};
    const products = db.prepare('SELECT id, rejected_brands FROM products WHERE account_id = ?').all(acc);
    const up = db.prepare('UPDATE products SET rejected_brands = ? WHERE id = ?');
    let n = 0;
    db.transaction(() => {
      for (const p of products) {
        if (!(`p${p.id}` in input)) continue;
        const next = parseBrands(input[`p${p.id}`]).join(', ');
        if (next !== p.rejected_brands) { up.run(next, p.id); n++; }
      }
    })();
    if (n) accountActivity(req, 'marcas_nao_aceitas', `${n} ${n === 1 ? 'produto' : 'produtos'}`);
    res.redirect(303, `/produtos/marcas?ok=1&n=${n}`);
  });

  /** Itens do link do fornecedor com as marcas que a loja não aceita (rejected_brands). */
  const withBrands = (accountId, items) => {
    const map = brandMap(accountId);
    if (!map.size) return items;
    return items.map((it) => ({ ...it, rejected_brands: map.get(itemKey(it.name, it.unit)) || null }));
  };

  /** Na comparação: preços com marca que a loja não aceita. */
  const brandCard = (req, cmp) => {
    const map = brandMap(req.user.account_id);
    if (!map.size || !req.data.offers.length) return '';
    const rows = rejectedRows(cmp.perItem, req.data.offers, map, (it) => itemKey(it.name, it.unit));
    return rows.length ? views.brandCard({ rows }) : '';
  };

  // ---------- 9. Juros e multas pagos ----------

  const payWhere = (u) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(u.storeIds)}))`;
  const payableOf = (u, id) => db.prepare(`SELECT p.* FROM payables p WHERE p.id = ? AND ${payWhere(u)}`).get(Number(id), u.account_id, ...u.storeIds);

  app.post('/contas/:pid(\\d+)/juros', needLogin, needEdit, (req, res) => {
    const p = payableOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    const raw = String(req.body.fee || '').trim();
    const fee = raw ? parseMoney(raw) : null;
    if (!p.paid_at || (raw && !(fee > 0)) || (fee != null && fee > p.amount_cents * 10)) return res.redirect(303, `/contas?erro=juros#conta-${p.id}`);
    db.prepare('UPDATE payables SET late_fee_cents = ? WHERE id = ?').run(fee, p.id);
    if (fee) logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: p.store_id, action: 'juros_anotados', detail: `${p.supplier_name}, ${R(fee)}` });
    res.redirect(303, `/contas?ok=${fee ? 'juros' : 'juros_tirados'}#conta-${p.id}`);
  });

  app.get('/contas/juros', needLogin, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 12;
    const from = addDays(today(), -Math.round(months * 30.4));
    const paid = u.storeIds.length ? db.prepare(`SELECT p.* FROM payables p WHERE ${payWhere(u)} AND p.paid_at IS NOT NULL
      AND COALESCE(p.paid_on, substr(p.paid_at, 1, 10)) >= ? ORDER BY COALESCE(p.paid_on, p.paid_at) DESC`).all(u.account_id, ...u.storeIds, from) : [];
    const late = paid.filter((p) => (p.paid_on || spDay(sqlToDate(p.paid_at))) > p.due_on).map((p) => ({ ...p, paid_on: p.paid_on || spDay(sqlToDate(p.paid_at)) }));
    send(res, {
      title: 'Juros e multas pagos', user: u,
      body: views.lateFeesPage({
        months, summary: lateFeeSummary(late), withFee: late.filter((p) => p.late_fee_cents > 0),
        withoutFee: late.filter((p) => !p.late_fee_cents).slice(0, 30), rateBp: (db.prepare('SELECT money_rate_bp FROM users WHERE id = ?').get(u.account_id) || {}).money_rate_bp ?? null,
      }),
    });
  });

  const LATE_OK = { juros: 'Juros e multa anotados na conta.', juros_tirados: 'Juros e multa tirados da conta.' };

  const earlierPayablesMore = hooks.payablesMore;
  const payablesMore = (req) => {
    const before = earlierPayablesMore ? earlierPayablesMore(req) : { rowExtra: null, box: '', saved: null, error: null };
    const canEdit = !!req.user.perms.edit;
    return {
      rowExtra: (p) => {
        const paidOn = p.paid_at ? (p.paid_on || spDay(sqlToDate(p.paid_at))) : null;
        const daysLate = paidOn && paidOn > p.due_on ? daysBetween(p.due_on, paidOn) : 0;
        return [before.rowExtra ? before.rowExtra(p) : '', views.lateFeeBox(p, { canEdit, daysLate, rate: lateFeeRate(p.amount_cents, p.late_fee_cents, daysLate) })];
      },
      box: before.box,
      saved: before.saved || LATE_OK[req.query.ok] || null,
      error: before.error || (req.query.erro === 'juros' ? 'Confira os juros e a multa: um valor maior que zero, como 12,50, numa conta já paga.' : null),
    };
  };

  // ---------- 10. Tarefas da equipe ----------

  const teamOf = (accountId) => db.prepare('SELECT id, name FROM users WHERE id = ? OR owner_id = ? ORDER BY owner_id IS NOT NULL, name').all(accountId, accountId);
  const tasksOf = (u, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT t.*, a.name AS assignee, s.name AS supplier FROM team_tasks t
    LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN suppliers s ON s.id = t.supplier_id
    WHERE t.account_id = ? AND (t.store_id IS NULL OR t.store_id IN (${inList(u.storeIds)})) AND ${where}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const TASK_OK = { salva: 'Tarefa anotada.', feita: 'Tarefa concluída.', reaberta: 'Tarefa aberta de novo.', apagada: 'Tarefa apagada.' };

  app.get('/tarefas', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const mine = req.query.minhas === '1';
    const open = tasksOf(u, `t.done_at IS NULL${mine ? ' AND (t.assignee_id = ? OR t.assignee_id IS NULL)' : ''}`, mine ? [u.id] : []);
    send(res, {
      title: 'Tarefas da equipe', user: u,
      body: views.tasksPage({
        groups: taskGroups(open, day), done: tasksOf(u, 't.done_at IS NOT NULL ORDER BY t.done_at DESC LIMIT 20'), team: teamOf(u.account_id),
        suppliers: activeSuppliers(u.account_id), today: day, me: u, mine, canEdit: !!u.perms.edit, canDeleteAll: !!u.perms.approve,
        preset: Number(req.query.f) || null,
        saved: TASK_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o que precisa ser feito. A data, se tiver, não pode ser antes de hoje.' : null,
      }),
    });
  });

  app.post('/tarefas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 160);
    const due = String(req.body.due_on || '').trim();
    const team = teamOf(u.account_id);
    const assignee = team.find((m) => m.id === Number(req.body.assignee_id)) || null;
    const s = req.body.supplier_id ? supplierOf(u.account_id, req.body.supplier_id) : null;
    if (!title || (due && (!isDay(due) || due < today()))) return res.redirect(303, req.body.volta === 'ficha' && s ? `/fornecedores/${s.id}?erro=tarefa#tarefas` : '/tarefas?erro=1');
    if (db.prepare('SELECT COUNT(*) AS c FROM team_tasks WHERE account_id = ? AND done_at IS NULL').get(u.account_id).c >= 500) return res.redirect(303, '/tarefas?erro=1');
    db.prepare('INSERT INTO team_tasks (account_id, store_id, title, assignee_id, due_on, supplier_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store ? u.store.id : null, title, assignee ? assignee.id : null, due || null, s ? s.id : null, u.name);
    accountActivity(req, 'tarefa_criada', `${title}${assignee ? ` (para ${assignee.name})` : ''}`, u.store ? u.store.id : null);
    res.redirect(303, req.body.volta === 'ficha' && s ? `/fornecedores/${s.id}#tarefas` : '/tarefas?ok=salva');
  });

  const taskOf = (u, id) => tasksOf(u, 't.id = ?', [Number(id)])[0] || null;
  const taskBack = (req, t, ok) => (req.body.volta === 'ficha' && t.supplier_id ? `/fornecedores/${t.supplier_id}#tarefas` : `/tarefas?ok=${ok}`);

  app.post('/tarefas/:tid(\\d+)/feita', needLogin, needEdit, (req, res) => {
    const t = taskOf(req.user, req.params.tid);
    if (!t) return notFound(req, res);
    const done = !t.done_at;
    db.prepare('UPDATE team_tasks SET done_at = ?, done_by = ? WHERE id = ?').run(done ? toSqlUtc(cfg.now()) : null, done ? req.user.name : '', t.id);
    if (done) accountActivity(req, 'tarefa_feita', t.title, t.store_id);
    res.redirect(303, taskBack(req, t, done ? 'feita' : 'reaberta'));
  });

  app.post('/tarefas/:tid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const t = taskOf(req.user, req.params.tid);
    if (!t) return notFound(req, res);
    if (!req.user.perms.approve && t.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga esta tarefa.');
    db.prepare('DELETE FROM team_tasks WHERE id = ?').run(t.id);
    res.redirect(303, taskBack(req, t, 'apagada'));
  });

  const tasksDue = (u) => tasksOf(u, 't.done_at IS NULL AND t.due_on <= ? AND (t.assignee_id = ? OR t.assignee_id IS NULL)', [today(), u.id]).length;

  // ---------- Ligações com as outras telas ----------

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
    views.supplierContacts({
      supplier: s, contacts: contactsOf(req.user.account_id, s.id), roles: ROLES, canEdit: !!req.user.perms.edit,
      tasks: tasksOf(req.user, 't.supplier_id = ? AND t.done_at IS NULL ORDER BY t.due_on IS NULL, t.due_on, t.id', [s.id]), team: teamOf(req.user.account_id),
      today: today(), contactError: req.query.erro === 'contato', taskError: req.query.erro === 'tarefa',
    })];

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => [
    ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
    { label: 'Tarefas suas ou da equipe atrasadas ou para hoje', href: '/tarefas?minhas=1', n: tasksDue(u) },
    { label: 'Ofertas da loja que acabam hoje ou amanhã', href: '/ofertas', n: promosEnding(u) },
    { label: 'Clientes do fiado acima do limite ou há mais de 30 dias sem pagar', href: '/fiado', n: creditLate(u) },
  ];

  const earlierMinShelf = hooks.withMinShelf;
  const withMinShelf = (accountId, items) => withBrands(accountId, earlierMinShelf ? earlierMinShelf(accountId, items) : items);

  return { payablesMore, supplierExtra, todayLinks, withMinShelf, brandCard };
}

module.exports = { registerVarejo };
