'use strict';

// Quarta rodada: preço-alvo e preço de venda, etiquetas, lista de faltas, ofertas extras do fornecedor,
// nota fiscal x pedido, aparelhos conectados, problemas na entrega e aviso de contas a vencer.

const { lastPaidFor } = require('./history');
const { listProducts, usedCategories } = require('./products');
const { ordersOfQuote } = require('./orders');
const { itemKey } = require('./core/history');
const { pricingRows, targetCheck } = require('./core/pricing');
const { checkInvoice, bestOrder } = require('./core/invoicecheck');
const { sessionRef } = require('./core/devices');
const { parseMoney, parseQty, lineTotal, formatBRL: R, UNITS } = require('./core/money');
const { addDays } = require('./core/payterms');
const { spDay, spParts } = require('./core/dates');
const { cleanCategory } = require('./core/categories');
const views = require('./views/loja');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const MAX_OFFERS = 5;
const ISSUE_KINDS = Object.keys(views.ISSUE_KINDS);
const RESOLUTIONS = ['trocado', 'creditado', 'sem_solucao'];

function registerLoja(app, ctx) {
  const {
    db, cfg, send, needLogin, ownerOnly, loadQuote, notFound, forbidden, log, back, clean, logActivity, mail, messages,
    createQuote, limitRedirect, addItems, shopName, seatOk,
  } = ctx;
  const today = () => spDay(cfg.now());
  const canEdit = (req) => !!req.user.perms.edit;
  const needEdit = (req, res, next) => (canEdit(req) ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));

  // ---------- Preço-alvo ----------

  /** Map(id do item -> preço-alvo em centavos) para os itens da cotação que têm alvo em Produtos. */
  const targetsFor = (accountId, items) => {
    const byKey = new Map(db.prepare('SELECT item_key, target_cents FROM products WHERE account_id = ? AND target_cents IS NOT NULL')
      .all(accountId).map((p) => [p.item_key, p.target_cents]));
    const out = new Map();
    for (const it of items) {
      const t = byKey.get(itemKey(it.name, it.unit));
      if (t != null) out.set(it.id, t);
    }
    return out;
  };
  /** Opções a mais para a tela de comparação: alvo por item, aviso do alvo e ofertas extras. */
  const comparisonExtras = (req, cmp) => {
    const { quote, items } = req.data;
    const targets = targetsFor(req.user.account_id, items);
    return {
      targets,
      before: views.targetCard(targetCheck(cmp.perItem, targets)),
      after: views.offersCard(quote, offersForQuote(quote.id), { canEdit: canEdit(req) && quote.status === 'aberta' }),
    };
  };

  // ---------- Preços de venda e margem ----------

  const markupOf = (accountId) => {
    const row = db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(accountId);
    return row ? row.markup_pct : 30;
  };
  const categoryPctsOf = (accountId) => new Map(db.prepare('SELECT category, pct FROM category_markups WHERE account_id = ?')
    .all(accountId).map((r) => [r.category, r.pct]));
  const pricingFor = (accountId) => pricingRows(listProducts(db, accountId, 5000).filter((p) => !p.inactive_at), lastPaidFor(db, accountId), {
    defaultPct: markupOf(accountId), categoryPcts: categoryPctsOf(accountId),
  });

  const pricingPage = (req, res, extra = {}, status = 200) => {
    const acc = req.user.account_id;
    send(res, {
      title: 'Preços de venda', user: req.user,
      body: views.pricingPage({
        rows: pricingFor(acc), defaultPct: markupOf(acc), categoryPcts: categoryPctsOf(acc), categories: usedCategories(db, acc),
        canEdit: canEdit(req), saved: { 1: 'Preços de venda salvos.', margens: 'Acréscimos salvos. As sugestões já usam os novos valores.' }[req.query.ok] || null,
        ...extra,
      }),
    }, status);
  };

  app.get('/precos-venda', needLogin, (req, res) => pricingPage(req, res));

  app.post('/precos-venda', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const sale = req.body.sale && typeof req.body.sale === 'object' ? req.body.sale : {};
    const use = req.body.use && typeof req.body.use === 'object' ? req.body.use : {};
    const rows = new Map(pricingFor(acc).map((r) => [r.product.id, r]));
    const bad = [];
    const upd = db.prepare(`UPDATE products SET sale_cents = ?, sale_updated_at = datetime('now') WHERE id = ? AND account_id = ?`);
    let changed = 0;
    db.transaction(() => {
      for (const [key, raw] of Object.entries(sale)) {
        const id = Number(String(key).replace(/^p/, ''));
        const row = rows.get(id);
        if (!row) continue;
        let cents;
        if (use[`p${id}`] && row.suggested != null) cents = row.suggested;
        else if (String(raw ?? '').trim() === '') cents = null;
        else {
          cents = parseMoney(raw);
          if (cents == null) { bad.push(row.product.name); continue; }
        }
        if (cents === row.product.sale_cents) continue;
        upd.run(cents, id, acc);
        changed++;
      }
    })();
    if (changed) logActivity(db, { user: req.user, accountId: acc, storeId: null, action: 'precos_venda', detail: `${changed} ${changed === 1 ? 'produto' : 'produtos'}` });
    if (bad.length) return pricingPage(req, res, { error: `Não deu para ler o preço de: ${bad.slice(0, 5).join(', ')}. Use o formato 12,90.` }, 400);
    res.redirect(303, '/precos-venda?ok=1');
  });

  const pctOf = (v) => {
    const s = String(v ?? '').trim().replace(',', '.');
    if (s === '') return null;
    const n = Math.round(Number(s));
    return Number.isFinite(n) && n >= 0 && n <= 500 ? n : undefined;
  };

  app.post('/precos-venda/margens', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const pct = pctOf(req.body.pct);
    if (pct == null) return pricingPage(req, res, { error: 'O acréscimo padrão precisa ser um número de 0 a 500.' }, 400);
    const cats = req.body.cat && typeof req.body.cat === 'object' ? req.body.cat : {};
    const known = new Set(usedCategories(db, acc));
    db.transaction(() => {
      db.prepare('UPDATE users SET markup_pct = ? WHERE id = ?').run(pct, acc);
      for (const [name, raw] of Object.entries(cats)) {
        const cat = cleanCategory(name);
        if (!cat || !known.has(cat)) continue;
        const p = pctOf(raw);
        if (p === undefined) continue;
        if (p == null) db.prepare('DELETE FROM category_markups WHERE account_id = ? AND category = ?').run(acc, cat);
        else {
          db.prepare(`INSERT INTO category_markups (account_id, category, pct) VALUES (?, ?, ?)
            ON CONFLICT(account_id, category) DO UPDATE SET pct = excluded.pct`).run(acc, cat, p);
        }
      }
    })();
    res.redirect(303, '/precos-venda?ok=margens');
  });

  // ---------- Etiquetas de gôndola ----------

  app.get('/etiquetas', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const ids = [].concat(req.query.sel || [], String(req.query.p || '').split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 300);
    const days = Math.min(Math.max(Number(req.query.mudados) || 0, 0), 90);
    let products = [];
    if (ids.length) {
      products = db.prepare(`SELECT * FROM products WHERE account_id = ? AND sale_cents IS NOT NULL AND id IN (${inList(ids)}) ORDER BY name`).all(acc, ...ids);
    } else if (days) {
      products = db.prepare(`SELECT * FROM products WHERE account_id = ? AND sale_cents IS NOT NULL
        AND sale_updated_at >= datetime('now', ?) ORDER BY name LIMIT 300`).all(acc, `-${days} days`);
    }
    const shop = req.user.store && req.user.allStores.length > 1 ? req.user.store.name : req.user.shop_name;
    send(res, {
      title: 'Etiquetas', user: req.user, bare: true,
      body: views.labelsPage({ products, shop, today: new Date(cfg.now()).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) }),
    });
  });

  // ---------- Lista de faltas ----------

  const storeNotesWhere = 'account_id = ? AND (store_id = ? OR store_id IS NULL)';
  const openNotes = (user) => (user.store
    ? db.prepare(`SELECT * FROM shopping_notes WHERE ${storeNotesWhere} AND used_at IS NULL ORDER BY id`).all(user.account_id, user.store.id) : []);
  const shortListCount = (user) => (user.store
    ? db.prepare(`SELECT COUNT(*) AS c FROM shopping_notes WHERE ${storeNotesWhere} AND used_at IS NULL`).get(user.account_id, user.store.id).c : 0);

  const shortListPage = (req, res, extra = {}, status = 200) => {
    const u = req.user;
    const used = u.store ? db.prepare(`SELECT * FROM shopping_notes WHERE ${storeNotesWhere} AND used_at IS NOT NULL ORDER BY used_at DESC, id DESC LIMIT 15`)
      .all(u.account_id, u.store.id) : [];
    send(res, {
      title: 'Lista de faltas', user: u,
      body: views.shortListPage({
        notes: openNotes(u), used, products: listProducts(db, u.account_id, 1000).filter((p) => !p.inactive_at), canEdit: canEdit(req),
        storeName: u.allStores.length > 1 && u.store ? u.store.name : null,
        saved: { 1: 'Anotado na lista de faltas.', apagada: 'Tirado da lista.' }[req.query.ok] || null, ...extra,
      }),
    }, status);
  };

  app.get('/faltas', needLogin, (req, res) => shortListPage(req, res));

  app.post('/faltas', needLogin, needEdit, (req, res) => {
    if (!req.user.store) return res.redirect('/faltas');
    const name = clean(req.body.name, 120);
    if (!name) return shortListPage(req, res, { error: 'Escreva o nome do produto.' }, 400);
    const known = db.prepare('SELECT unit FROM products WHERE account_id = ? AND lower(name) = lower(?) ORDER BY used_at DESC LIMIT 1')
      .get(req.user.account_id, name);
    const unit = known && (!req.body.unit || req.body.unit === 'unidade') ? known.unit : (UNITS.includes(req.body.unit) ? req.body.unit : 'unidade');
    const pending = db.prepare(`SELECT COUNT(*) AS c FROM shopping_notes WHERE ${storeNotesWhere} AND used_at IS NULL`).get(req.user.account_id, req.user.store.id).c;
    if (pending >= 300) return shortListPage(req, res, { error: 'A lista já tem 300 faltas anotadas. Crie uma cotação com elas antes de anotar mais.' }, 400);
    db.prepare('INSERT INTO shopping_notes (account_id, store_id, name, qty, unit, note, added_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.account_id, req.user.store.id, name, parseQty(req.body.qty), unit, clean(req.body.note, 200), req.user.name);
    res.redirect(303, '/faltas?ok=1');
  });

  app.post('/faltas/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect('/faltas');
    const ids = new Set([].concat(req.body.sel || []).map(Number));
    const picked = openNotes(u).filter((n) => ids.has(n.id));
    if (!picked.length) return shortListPage(req, res, { error: 'Marque pelo menos um produto da lista.' }, 400);
    const usual = new Map(listProducts(db, u.account_id, 5000).map((p) => [p.item_key, p.qty]));
    // Mesmo produto anotado duas vezes vira uma linha só, somando as quantidades.
    const merged = new Map();
    for (const n of picked) {
      const key = itemKey(n.name, n.unit);
      const qty = n.qty ?? usual.get(key) ?? 1;
      if (merged.has(key)) merged.get(key).qty += qty;
      else merged.set(key, { name: n.name, unit: n.unit, qty });
    }
    const title = clean(req.body.title, 100) || 'Faltas';
    const r = createQuote(u.account_id, u.store.id, title, (quoteId) => {
      addItems(quoteId, u.account_id, [...merged.values()].map((it) => ({ ...it, qty: Math.round(it.qty * 1000) / 1000 })));
      const mark = db.prepare(`UPDATE shopping_notes SET used_at = datetime('now'), quote_id = ? WHERE id = ? AND used_at IS NULL`);
      for (const n of picked) mark.run(quoteId, n.id);
    });
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_faltas', detail: `${merged.size} ${merged.size === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${r.id}?ok=faltas&n=${merged.size}`);
  });

  app.post('/faltas/:nid/apagar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    db.prepare(`DELETE FROM shopping_notes WHERE id = ? AND account_id = ? AND used_at IS NULL
      AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).run(Number(req.params.nid), u.account_id, ...u.storeIds);
    res.redirect(303, '/faltas?ok=apagada');
  });

  // ---------- Ofertas extras do fornecedor ----------

  const pendingOffers = (inviteId) => db.prepare(`SELECT * FROM supplier_offers WHERE invite_id = ? AND item_id IS NULL AND dismissed_at IS NULL
    ORDER BY id`).all(inviteId);
  const offersForQuote = (quoteId) => db.prepare(`SELECT o.*, s.name AS supplier_name FROM supplier_offers o
    JOIN invites i ON i.id = o.invite_id JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.quote_id = ? AND o.item_id IS NULL AND o.dismissed_at IS NULL ORDER BY o.id`).all(quoteId);

  /**
   * Guarda o que o fornecedor ofereceu fora da lista (até 5). As ofertas que ainda esperam a loja são trocadas pelas novas;
   * as que a loja já pôs na cotação ou dispensou ficam como estão e não voltam iguais.
   */
  const saveSupplierOffers = (inviteId, input) => {
    if (!input || typeof input !== 'object') return;
    const rows = [];
    for (const k of Object.keys(input).slice(0, 10)) {
      const r = input[k];
      if (!r || typeof r !== 'object') continue;
      const name = clean(r.name, 120);
      const price = parseMoney(r.price);
      if (!name || price == null) continue;
      rows.push({ name, price, unit: UNITS.includes(r.unit) ? r.unit : 'unidade', note: clean(r.note, 120) });
      if (rows.length >= MAX_OFFERS) break;
    }
    const decided = db.prepare('SELECT name, unit, price_cents FROM supplier_offers WHERE invite_id = ? AND (item_id IS NOT NULL OR dismissed_at IS NOT NULL)').all(inviteId);
    const seen = new Set(decided.map((d) => `${d.name.toLowerCase()}|${d.unit}|${d.price_cents}`));
    db.transaction(() => {
      db.prepare('DELETE FROM supplier_offers WHERE invite_id = ? AND item_id IS NULL AND dismissed_at IS NULL').run(inviteId);
      const ins = db.prepare('INSERT INTO supplier_offers (invite_id, name, unit, price_cents, note) VALUES (?, ?, ?, ?, ?)');
      for (const r of rows) if (!seen.has(`${r.name.toLowerCase()}|${r.unit}|${r.price}`)) ins.run(inviteId, r.name, r.unit, r.price, r.note);
    })();
  };

  const loadOffer = (req, res, next) => {
    const o = db.prepare(`SELECT o.*, i.quote_id, s.name AS supplier_name FROM supplier_offers o JOIN invites i ON i.id = o.invite_id
      JOIN suppliers s ON s.id = i.supplier_id WHERE o.id = ? AND i.quote_id = ?`).get(Number(req.params.oid), req.data.quote.id);
    if (!o) return notFound(req, res);
    req.offer = o;
    next();
  };

  app.post('/cotacoes/:id/ofertas/:oid/aceitar', needLogin, loadQuote, needEdit, loadOffer, (req, res) => {
    const o = req.offer;
    const quote = req.data.quote;
    if (quote.status !== 'aberta' || o.item_id || o.dismissed_at) return back(req, res, '/comparacao#ofertas');
    const qty = parseQty(req.body.qty) ?? 1;
    const key = itemKey(o.name, o.unit);
    db.transaction(() => {
      let item = req.data.items.find((it) => itemKey(it.name, it.unit) === key);
      if (!item) {
        addItems(quote.id, req.user.account_id, [{ name: o.name, unit: o.unit, qty }]);
        item = db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id DESC LIMIT 1').get(quote.id);
      }
      db.prepare(`INSERT INTO prices (invite_id, item_id, price_cents, note) VALUES (?, ?, ?, ?)
        ON CONFLICT(invite_id, item_id) DO UPDATE SET price_cents = excluded.price_cents, note = excluded.note`)
        .run(o.invite_id, item.id, o.price_cents, o.note.slice(0, 80));
      db.prepare('UPDATE supplier_offers SET item_id = ? WHERE id = ?').run(item.id, o.id);
    })();
    log(req, 'oferta_aceita', { detail: `${o.name}, ${o.supplier_name}, ${R(o.price_cents)}` });
    back(req, res, '/comparacao?ok=oferta#ofertas');
  });

  app.post('/cotacoes/:id/ofertas/:oid/dispensar', needLogin, loadQuote, needEdit, loadOffer, (req, res) => {
    if (!req.offer.item_id) db.prepare(`UPDATE supplier_offers SET dismissed_at = datetime('now') WHERE id = ?`).run(req.offer.id);
    back(req, res, '/comparacao?ok=oferta_off#ofertas');
  });

  // ---------- Nota fiscal x pedido ----------

  const eanKeysOf = (accountId) => new Map(db.prepare("SELECT barcode, item_key FROM products WHERE account_id = ? AND barcode != ''")
    .all(accountId).map((p) => [p.barcode, p.item_key]));

  /** Pedidos enviados do mesmo fornecedor da nota, de até 90 dias antes a 10 dias depois da data da nota. */
  const orderCandidates = (user, imp) => {
    const sup = imp.supplier_id ? db.prepare('SELECT id, doc, name FROM suppliers WHERE id = ?').get(imp.supplier_id) : null;
    const doc = imp.supplier_doc || (sup && sup.doc) || '';
    const stores = user.storeFilter;
    const rows = db.prepare(`SELECT o.*, q.title, q.store_id, s.name AS supplier_name, s.phone AS supplier_phone FROM orders o
      JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND (o.supplier_id = ? OR (? != '' AND s.doc = ?) OR lower(s.name) = lower(?))
        AND o.sent_at >= datetime(?, '-90 days') AND o.sent_at <= datetime(?, '+10 days')
        ${stores ? `AND q.store_id IN (${inList(stores)})` : ''}
      ORDER BY o.sent_at DESC LIMIT 20`).all(user.account_id, imp.supplier_id ?? -1, doc, doc, imp.supplier_name, imp.issued_at, imp.issued_at, ...(stores || []));
    const lines = rows.length ? db.prepare(`SELECT * FROM order_lines WHERE order_id IN (${inList(rows.map((r) => r.id))}) ORDER BY id`).all(...rows.map((r) => r.id)) : [];
    return rows.map((r) => ({ ...r, lines: lines.filter((l) => l.order_id === r.id) }));
  };

  /** Quadro de conferência da nota com o pedido, para as telas da nota (rascunho e importada). */
  const noteCheck = (req, imp) => {
    if (!imp.items || !imp.items.length) return '';
    const candidates = orderCandidates(req.user, imp);
    const eanKeys = eanKeysOf(req.user.account_id);
    let order = null;
    if (imp.order_id) order = candidates.find((c) => c.id === imp.order_id) || null;
    else if (!imp.order_checked) order = bestOrder(candidates, imp.items, imp.issued_at, eanKeys);
    const check = order ? checkInvoice(order.lines, imp.items, { eanKeys }) : null;
    const text = check ? views.invoiceText({
      shop: shopName(req.user, { store_id: order.store_id }), supplierName: order.supplier_name || imp.supplier_name, number: imp.number, title: order.title, check,
    }) : '';
    return views.invoiceCheckCard({ imp, candidates, order, check, text, phone: order ? order.supplier_phone : '' });
  };

  app.post('/notas/:nid/pedido', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const imp = db.prepare('SELECT * FROM nfe_imports WHERE id = ? AND account_id = ?').get(Number(req.params.nid), u.account_id);
    if (!imp || (u.storeFilter && !u.storeFilter.includes(imp.store_id))) return notFound(req, res);
    const oid = Number(req.body.order_id);
    let orderId = null;
    if (Number.isInteger(oid) && oid > 0) {
      const ok = db.prepare(`SELECT o.id FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE o.id = ? AND q.user_id = ?
        ${u.storeFilter ? `AND q.store_id IN (${inList(u.storeFilter)})` : ''}`).get(oid, u.account_id, ...(u.storeFilter || []));
      if (ok) orderId = ok.id;
    }
    db.prepare('UPDATE nfe_imports SET order_id = ?, order_checked = 1 WHERE id = ?').run(orderId, imp.id);
    res.redirect(303, `/notas/${imp.id}#pedido`);
  });

  // ---------- Dados de entrega da loja ----------

  const storeInfo = (storeId) => (storeId ? db.prepare('SELECT * FROM stores WHERE id = ?').get(storeId) || null : null);

  // ---------- Aparelhos conectados ----------

  const mySessions = (req) => db.prepare(`SELECT id, created_at, last_seen_at, user_agent, ip FROM sessions
    WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at, 0) DESC`).all(req.user.id, Date.now())
    .map((s) => ({ ref: sessionRef(s.id), current: s.id === req.sessionId, created_at: s.created_at, last_seen_at: s.last_seen_at, user_agent: s.user_agent, ip: s.ip }))
    .sort((a, b) => Number(b.current) - Number(a.current));

  app.get('/conta/seguranca/aparelhos', needLogin, (req, res) => {
    send(res, {
      title: 'Aparelhos conectados', user: req.user,
      body: views.devicesPage({ sessions: mySessions(req), saved: { 1: 'Aparelho desconectado.', todos: 'Os outros aparelhos foram desconectados.' }[req.query.ok] || null }),
    });
  });

  app.post('/conta/seguranca/aparelhos/sair', needLogin, (req, res) => {
    const ref = String(req.body.ref || '');
    const rows = db.prepare('SELECT id FROM sessions WHERE user_id = ?').all(req.user.id);
    const hit = rows.find((s) => s.id !== req.sessionId && sessionRef(s.id) === ref);
    if (hit) {
      db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(hit.id, req.user.id);
      logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'aparelho_desconectado' });
    }
    res.redirect(303, '/conta/seguranca/aparelhos?ok=1');
  });

  app.post('/conta/seguranca/aparelhos/sair-outros', needLogin, (req, res) => {
    const r = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.sessionId || '');
    if (r.changes) logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'aparelhos_desconectados', detail: String(r.changes) });
    res.redirect(303, '/conta/seguranca/aparelhos?ok=todos');
  });

  app.post('/equipe/:uid/desconectar', needLogin, ownerOnly, (req, res) => {
    const m = db.prepare('SELECT id, name FROM users WHERE id = ? AND owner_id = ?').get(Number(req.params.uid), req.user.account_id);
    if (m) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(m.id);
      logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'equipe_desconectada', detail: m.name });
    }
    res.redirect(303, '/equipe?ok=desconectado');
  });

  // ---------- Problemas na entrega ----------

  const issuesOfQuote = (quoteId) => {
    const rows = db.prepare(`SELECT d.* FROM delivery_issues d JOIN orders o ON o.id = d.order_id WHERE o.quote_id = ? ORDER BY d.id`).all(quoteId);
    const out = new Map();
    for (const r of rows) {
      if (!out.has(r.order_id)) out.set(r.order_id, []);
      out.get(r.order_id).push(r);
    }
    return out;
  };
  /** Para a tela de pedidos: quadro de problemas na entrega embaixo de cada pedido entregue. */
  const issuesExtra = (req) => {
    const byOrder = issuesOfQuote(req.data.quote.id);
    const shop = shopName(req.user, req.data.quote);
    return (o, g) => (o ? views.issuesBox(req.data.quote, o, g, byOrder.get(o.id) || [], { shop, canEdit: canEdit(req) }) : '');
  };
  const issueWhere = (user) => `d.account_id = ? AND (d.store_id IS NULL OR d.store_id IN (${inList(user.storeIds)}))`;
  const openIssuesCount = (user) => (user.storeIds && user.storeIds.length
    ? db.prepare(`SELECT COUNT(*) AS c FROM delivery_issues d WHERE ${issueWhere(user)} AND d.status = 'aberta'`).get(user.account_id, ...user.storeIds).c : 0);

  app.post('/cotacoes/:id/pedidos/:orderId/problemas', needLogin, loadQuote, needEdit, (req, res) => {
    const order = ordersOfQuote(db, req.data.quote.id).find((o) => o.id === Number(req.params.orderId));
    if (!order) return notFound(req, res);
    const anchor = `#pedido-${order.invite_id}`;
    if (order.status === 'enviado') return back(req, res, `/pedidos${anchor}`);
    const line = order.lines.find((l) => l.id === Number(req.body.line_id));
    const qty = parseQty(req.body.qty);
    const kind = ISSUE_KINDS.includes(req.body.kind) ? req.body.kind : null;
    if (!line || qty == null || qty <= 0 || !kind) return back(req, res, `/pedidos?erro=problema${anchor}`);
    const q = Math.min(qty, line.qty_received ?? line.qty);
    if (!(q > 0)) return back(req, res, `/pedidos?erro=problema${anchor}`);
    db.prepare(`INSERT INTO delivery_issues (account_id, store_id, order_id, line_id, item_name, unit, qty, kind, note, value_cents, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.user.account_id, req.data.quote.store_id, order.id, line.id, line.name, line.unit, q, kind,
      clean(req.body.note, 200), lineTotal(line.price_cents, q), req.user.name);
    log(req, 'problema_entrega', { detail: `${line.name}, ${views.ISSUE_KINDS[kind].toLowerCase()}` });
    back(req, res, `/pedidos?ok=problema${anchor}`);
  });

  app.get('/ocorrencias', needLogin, (req, res) => {
    const u = req.user;
    const sql = `SELECT d.*, o.quote_id, o.invite_id, q.title, s.name AS supplier_name FROM delivery_issues d
      JOIN orders o ON o.id = d.order_id JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE ${issueWhere(u)}`;
    const open = db.prepare(`${sql} AND d.status = 'aberta' ORDER BY d.id`).all(u.account_id, ...u.storeIds);
    const closed = db.prepare(`${sql} AND d.status != 'aberta' ORDER BY d.resolved_at DESC, d.id DESC LIMIT 50`).all(u.account_id, ...u.storeIds);
    send(res, {
      title: 'Problemas na entrega', user: u,
      body: views.issuesPage({ open, closed, canEdit: canEdit(req), saved: req.query.ok ? 'Problema resolvido.' : null }),
    });
  });

  app.post('/ocorrencias/:iid/resolver', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const status = RESOLUTIONS.includes(req.body.status) ? req.body.status : null;
    const it = db.prepare(`SELECT d.* FROM delivery_issues d WHERE d.id = ? AND ${issueWhere(u)}`).get(Number(req.params.iid), u.account_id, ...u.storeIds);
    if (!it || !status || it.status !== 'aberta') return res.redirect(303, '/ocorrencias');
    db.prepare(`UPDATE delivery_issues SET status = ?, resolved_at = datetime('now'), resolved_by = ?, resolution_note = ? WHERE id = ?`)
      .run(status, u.name, clean(req.body.note, 200), it.id);
    logActivity(db, { user: u, accountId: u.account_id, storeId: it.store_id, action: 'problema_resolvido', detail: `${it.item_name}, ${status.replace('_', ' ')}` });
    res.redirect(303, '/ocorrencias?ok=1');
  });

  // ---------- Aviso de contas a vencer ----------

  /** Contas não pagas que já venceram ou vencem hoje, nas lojas que a pessoa vê (o número no menu "A pagar"). */
  const billsCount = (user) => {
    if (!user || !user.storeIds || !user.storeIds.length) return 0;
    return db.prepare(`SELECT COUNT(*) AS c FROM payables p WHERE p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(user.storeIds)}))
      AND p.paid_at IS NULL AND p.due_on <= ?`).get(user.account_id, ...user.storeIds, today()).c;
  };

  app.post('/conta/contas-aviso', needLogin, (req, res) => {
    db.prepare('UPDATE users SET bills_email = ? WHERE id = ?').run(req.body.bills ? 1 : 0, req.user.id);
    res.redirect(303, '/conta?ok=1');
  });

  /**
   * Manda, uma vez por dia a partir das 8h (horário de Brasília), um e-mail para o dono e os aprovadores que deixaram ligado,
   * quando há conta não paga atrasada ou vencendo até depois de amanhã. Só com o e-mail configurado. Devolve quantos foram mandados.
   */
  const sendBillAlerts = async ({ now = cfg.now(), force = false } = {}) => {
    if (!mail.enabled()) return 0;
    if (!force && spParts(now).h < 8) return 0;
    const day = spDay(now);
    const until = addDays(day, 2);
    const people = db.prepare(`SELECT u.id, u.name, u.email, u.owner_id, u.store_id AS restrict_store_id, u.role,
        COALESCE(u.owner_id, u.id) AS account_id, a.shop_name
      FROM users u JOIN users a ON a.id = COALESCE(u.owner_id, u.id)
      WHERE u.bills_email = 1 AND (u.owner_id IS NULL OR u.role = 'aprovador')
        AND NOT EXISTS (SELECT 1 FROM bill_alerts b WHERE b.user_id = u.id AND b.day = ?)`).all(day);
    let sent = 0;
    for (const p of people) {
      if (!seatOk(p)) continue;
      const stores = p.restrict_store_id ? [p.restrict_store_id] : null;
      const bills = db.prepare(`SELECT * FROM payables WHERE account_id = ? AND paid_at IS NULL AND due_on <= ?
        ${stores ? `AND (store_id IS NULL OR store_id IN (${inList(stores)}))` : ''} ORDER BY due_on, id LIMIT 50`).all(p.account_id, until, ...(stores || []));
      if (!bills.length) continue;
      const claim = db.prepare('INSERT OR IGNORE INTO bill_alerts (user_id, day) VALUES (?, ?)').run(p.id, day);
      if (!claim.changes) continue;
      const shop = p.restrict_store_id ? (db.prepare('SELECT name FROM stores WHERE id = ?').get(p.restrict_store_id) || {}).name || p.shop_name : p.shop_name;
      const brDay = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}${d < day ? ' (atrasada)' : d === day ? ' (hoje)' : ''}`;
      try {
        await mail.send({
          to: p.email,
          ...messages.billsDue({
            name: p.name, shop, overdue: bills.filter((b) => b.due_on < day).length,
            total: R(bills.reduce((a, b) => a + b.amount_cents, 0)),
            bills: bills.map((b) => ({ due: brDay(b.due_on), supplier: b.supplier_name || 'Conta', description: b.description, amount: R(b.amount_cents) })),
            link: cfg.publicUrl ? `${cfg.publicUrl}/contas` : '',
          }),
        });
        sent++;
      } catch (err) {
        db.prepare('DELETE FROM bill_alerts WHERE user_id = ? AND day = ?').run(p.id, day);
        console.error('Aviso de contas não enviado:', err.message);
      }
    }
    return sent;
  };

  return {
    comparisonExtras, shortListCount, pendingOffers, saveSupplierOffers, storeInfo, noteCheck, issuesExtra, openIssuesCount,
    billsCount, sendBillAlerts,
  };
}

module.exports = { registerLoja };
