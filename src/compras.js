'use strict';

// Quinta rodada: modelos de lista, observação do item para o fornecedor, saldo por fornecedor, perdas e quebras,
// contagem de estoque, inflação da loja, curva ABC, pedidos sem nota fiscal, mudanças de preço do fornecedor
// e vencimento em dia útil.

const { lastPaidFor, historyRows } = require('./history');
const { itemKey } = require('./core/history');
const { abcCurve } = require('./core/abc');
const { storeInflation } = require('./core/inflation');
const { diffPrices } = require('./core/pricechanges');
const { bestOrder } = require('./core/invoicecheck');
const { nextBusinessDay } = require('./core/businessdays');
const { holidaysOf } = require('./holidays');
const { addDays, isDay } = require('./core/payterms');
const { parseQty, lineTotal, formatBRL: R, UNITS } = require('./core/money');
const { spDay, spMonth, shiftMonth, isMonth, spMonthRange, toSqlUtc } = require('./core/dates');
const { cleanCategory } = require('./core/categories');
const views = require('./views/compras');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const MAX_TEMPLATES = 50;
const MAX_TEMPLATE_ITEMS = 300;
const LOSS_REASONS = Object.keys(views.LOSS_REASONS);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Quantidade contada: aceita zero (prateleira vazia). Em branco: não contou (undefined). Inválida: null. */
function parseCount(v) {
  const t = String(v ?? '').trim();
  if (!t) return undefined;
  if (/^0+([.,]0*)?$/.test(t)) return 0;
  return parseQty(t);
}

/** Nome do fornecedor para juntar contas: sem acento, minúsculo e sem espaços sobrando. */
const supplierKey = (name) => String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

function registerCompras(app, ctx) {
  const {
    db, cfg, send, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const canEdit = (req) => !!req.user.perms.edit;
  const needEdit = (req, res, next) => (canEdit(req) ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode mudar isso.'));
  const storeOf = (req) => (req.user.store ? req.user.store.id : null);
  /** Loja escolhida na tela (?loja=), entre as que a pessoa vê. */
  const pickStore = (req) => {
    const id = Number(req.query.loja);
    return req.user.stores.find((st) => st.id === id) || null;
  };

  // ---------- 2. Observação do item para o fornecedor ----------

  app.post('/cotacoes/:id/itens/obs', needLogin, loadQuote, needEdit, (req, res) => {
    const obs = req.body.obs && typeof req.body.obs === 'object' ? req.body.obs : {};
    const up = db.prepare('UPDATE items SET note = ? WHERE id = ? AND quote_id = ?');
    let changed = 0;
    db.transaction(() => {
      for (const it of req.data.items) {
        const key = `i${it.id}`;
        if (!(key in obs)) continue;
        const note = clean(obs[key], 120).replace(/\s+/g, ' ');
        if (note !== (it.note || '')) { up.run(note, it.id, req.data.quote.id); changed++; }
      }
    })();
    if (changed) log(req, 'obs_itens', { detail: `${changed} ${changed === 1 ? 'item' : 'itens'}` });
    back(req, res, '?ok=obs#obs');
  });

  // ---------- 1. Modelos de lista ----------

  const templatesOf = (accountId) => {
    const list = db.prepare('SELECT * FROM list_templates WHERE account_id = ? ORDER BY COALESCE(used_at, created_at) DESC, id DESC').all(accountId);
    if (!list.length) return [];
    const items = db.prepare(`SELECT * FROM list_template_items WHERE template_id IN (${inList(list.map((t) => t.id))}) ORDER BY position, id`)
      .all(...list.map((t) => t.id));
    return list.map((t) => ({ ...t, items: items.filter((it) => it.template_id === t.id) }));
  };
  const loadTemplate = (req, res, next) => {
    const t = db.prepare('SELECT * FROM list_templates WHERE id = ? AND account_id = ?').get(Number(req.params.tid), req.user.account_id);
    if (!t) return notFound(req, res);
    req.template = { ...t, items: db.prepare('SELECT * FROM list_template_items WHERE template_id = ? ORDER BY position, id').all(t.id) };
    next();
  };
  const TPL_OK = { salvo: 'Modelo salvo.', apagado: 'Modelo apagado.' };

  app.post('/cotacoes/:id/modelo', needLogin, loadQuote, needEdit, (req, res) => {
    const { quote, items } = req.data;
    if (!items.length) return back(req, res, '?erro=modelo');
    const acc = req.user.account_id;
    if (db.prepare('SELECT COUNT(*) AS n FROM list_templates WHERE account_id = ?').get(acc).n >= MAX_TEMPLATES) return back(req, res, '?erro=modelos');
    const name = clean(req.body.name, 80) || clean(quote.title.replace(/ \(\d{2}\/\d{2}\)$/, '').replace(/ \(nova\)$/, ''), 80) || 'Modelo';
    db.transaction(() => {
      const t = db.prepare('INSERT INTO list_templates (account_id, name, created_by) VALUES (?, ?, ?)').run(acc, name, req.user.name);
      const ins = db.prepare('INSERT INTO list_template_items (template_id, name, qty, unit, category, note, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
      items.slice(0, MAX_TEMPLATE_ITEMS).forEach((it, i) => ins.run(t.lastInsertRowid, it.name, it.qty, it.unit, cleanCategory(it.category), clean(it.note, 120), i + 1));
    })();
    log(req, 'modelo_salvo', { detail: name });
    back(req, res, '?ok=modelo');
  });

  app.get('/modelos', needLogin, (req, res) => {
    send(res, {
      title: 'Modelos de lista', user: req.user,
      body: views.templatesPage({
        templates: templatesOf(req.user.account_id), canEdit: canEdit(req),
        storeName: req.user.allStores.length > 1 && req.user.store ? req.user.store.name : null,
        saved: TPL_OK[req.query.ok] || null,
      }),
    });
  });

  app.post('/modelos/:tid', needLogin, needEdit, loadTemplate, (req, res) => {
    const t = req.template;
    const name = clean(req.body.name, 80) || t.name;
    const qtys = req.body.qty && typeof req.body.qty === 'object' ? req.body.qty : {};
    const remove = new Set([].concat(req.body.remover || []).map(Number));
    db.transaction(() => {
      db.prepare('UPDATE list_templates SET name = ? WHERE id = ?').run(name, t.id);
      const up = db.prepare('UPDATE list_template_items SET qty = ? WHERE id = ? AND template_id = ?');
      const del = db.prepare('DELETE FROM list_template_items WHERE id = ? AND template_id = ?');
      for (const it of t.items) {
        if (remove.has(it.id)) { del.run(it.id, t.id); continue; }
        const q = parseQty(qtys[`q${it.id}`]);
        if (q != null && q !== it.qty) up.run(q, it.id, t.id);
      }
    })();
    log(req, 'modelo_alterado', { quoteId: null, detail: name });
    res.redirect(303, `/modelos?ok=salvo#modelo-${t.id}`);
  });

  app.post('/modelos/:tid/excluir', needLogin, needEdit, loadTemplate, (req, res) => {
    db.prepare('DELETE FROM list_templates WHERE id = ?').run(req.template.id);
    log(req, 'modelo_apagado', { quoteId: null, detail: req.template.name });
    res.redirect(303, '/modelos?ok=apagado');
  });

  app.post('/modelos/:tid/cotacao', needLogin, needEdit, loadTemplate, (req, res) => {
    const t = req.template;
    if (!req.user.store) return res.redirect('/cotacoes');
    if (!t.items.length) return res.redirect(303, `/modelos#modelo-${t.id}`);
    const title = clean(req.body.title, 100) || clean(t.name, 100);
    const r = createQuote(req.user.account_id, req.user.store.id, title);
    if (r.error) return limitRedirect(res, r);
    addItems(r.id, req.user.account_id, t.items.map((it) => ({ name: it.name, qty: it.qty, unit: it.unit, category: it.category, note: it.note })));
    db.prepare("UPDATE list_templates SET used_at = datetime('now') WHERE id = ?").run(t.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: req.user.store.id, quoteId: r.id, action: 'cotacao_modelo', detail: t.name });
    res.redirect(303, `/cotacoes/${r.id}?ok=modelo_usado`);
  });

  // ---------- 3. Saldo por fornecedor ----------

  app.get('/contas/fornecedores', needLogin, (req, res) => {
    const u = req.user;
    const now = today();
    const week = addDays(now, 7);
    const paidFrom = toSqlUtc(new Date(cfg.now().getTime() - 90 * DAY_MS));
    const rows = db.prepare(`SELECT * FROM payables WHERE account_id = ? AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))
      AND (paid_at IS NULL OR paid_at >= ?) ORDER BY due_on, id`).all(u.account_id, ...u.storeIds, paidFrom);
    const by = new Map();
    for (const p of rows) {
      const k = supplierKey(p.supplier_name) || '(sem fornecedor)';
      let s = by.get(k);
      if (!s) { s = { name: p.supplier_name || 'Sem fornecedor', open: 0, overdue: 0, week: 0, paid90: 0, count: 0, next: null }; by.set(k, s); }
      if (p.paid_at) { s.paid90 += p.amount_cents; continue; }
      s.open += p.amount_cents;
      s.count++;
      if (p.due_on < now) s.overdue += p.amount_cents;
      else {
        if (p.due_on <= week) s.week += p.amount_cents;
        if (!s.next) s.next = p;
      }
    }
    const suppliers = [...by.values()].filter((s) => s.open > 0)
      .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name, 'pt-BR'));
    const open = rows.filter((p) => !p.paid_at);
    const weeks = [];
    for (let i = 0; i < 8; i++) {
      const from = addDays(now, 7 * i);
      const to = addDays(now, 7 * i + 6);
      weeks.push({ from, to, total: open.filter((p) => p.due_on >= from && p.due_on <= to).reduce((a, p) => a + p.amount_cents, 0) });
    }
    send(res, {
      title: 'Saldo por fornecedor', user: u,
      body: views.supplierBalancePage({
        suppliers, weeks, today: now,
        totalOpen: open.reduce((a, p) => a + p.amount_cents, 0),
        overdueTotal: open.filter((p) => p.due_on < now).reduce((a, p) => a + p.amount_cents, 0),
      }),
    });
  });

  // ---------- 10. Vencimento em dia útil ----------

  app.post('/conta/vencimento-dia-util', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const on = req.body.ligar === '1' ? 1 : 0;
    db.prepare('UPDATE users SET business_days = ? WHERE id = ?').run(on, u.account_id);
    let moved = 0;
    if (on && req.body.ajustar === 'on') {
      const open = db.prepare('SELECT id, due_on FROM payables WHERE account_id = ? AND paid_at IS NULL AND due_on >= ?').all(u.account_id, today());
      const up = db.prepare('UPDATE payables SET due_on = ? WHERE id = ?');
      const extra = holidaysOf(db, u.account_id);
      db.transaction(() => {
        for (const p of open) {
          const d = nextBusinessDay(p.due_on, extra);
          if (d !== p.due_on) { up.run(d, p.id); moved++; }
        }
      })();
    }
    logActivity(db, { user: u, accountId: u.account_id, storeId: null, action: on ? 'dia_util_ligado' : 'dia_util_desligado', detail: moved ? `${moved} contas mudaram de data` : '' });
    res.redirect(303, on ? (moved ? `/contas?ok=dia_util_n&n=${moved}#dia-util` : '/contas?ok=dia_util#dia-util') : '/contas?ok=dia_util_off#dia-util');
  });

  // ---------- 4. Perdas e quebras ----------

  const productsFor = (accountId) => db.prepare('SELECT * FROM products WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(accountId);
  const lossesPage = (req, res, { error = null, values = {}, status = 200 } = {}) => {
    const u = req.user;
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    const losses = db.prepare(`SELECT * FROM losses WHERE account_id = ? AND lost_on >= ? AND lost_on < ?
      AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) ORDER BY lost_on DESC, id DESC`)
      .all(u.account_id, `${month}-01`, `${shiftMonth(month, 1)}-01`, ...u.storeIds);
    const group = (keyOf, base) => {
      const m = new Map();
      for (const l of losses) {
        const k = keyOf(l);
        const x = m.get(k) || { ...base(l), total: 0 };
        x.total += l.value_cents;
        m.set(k, x);
      }
      return [...m.values()].filter((x) => x.total > 0).sort((a, b) => b.total - a.total);
    };
    send(res, {
      title: 'Perdas e quebras', user: u,
      body: views.lossesPage({
        month, prev: shiftMonth(month, -1), next: month < current ? shiftMonth(month, 1) : null,
        losses, products: productsFor(u.account_id), today: today(),
        byReason: group((l) => l.reason, (l) => ({ reason: l.reason })),
        byProduct: group((l) => l.item_key, (l) => ({ name: l.name })),
        total: losses.reduce((a, l) => a + l.value_cents, 0), noCost: losses.filter((l) => l.unit_cost_cents == null).length,
        canEdit: canEdit(req), canDeleteAll: !!u.perms.approve, meId: u.id,
        saved: { 1: 'Perda anotada.', apagada: 'Registro apagado.' }[req.query.ok] || null, error, values,
      }),
    }, status);
  };

  app.get('/perdas', needLogin, (req, res) => lossesPage(req, res));

  app.post('/perdas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const values = {
      product_id: clean(req.body.product_id, 12), qty: clean(req.body.qty, 20), lost_on: clean(req.body.lost_on, 10),
      reason: clean(req.body.reason, 20), note: clean(req.body.note, 200),
    };
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(values.product_id), u.account_id);
    const qty = parseQty(values.qty);
    let error = null;
    if (!product) error = 'Escolha o produto.';
    else if (qty == null) error = 'Confira a quantidade: use um número maior que zero.';
    else if (!isDay(values.lost_on) || values.lost_on > today()) error = 'Confira o dia da perda. Ele não pode ser no futuro.';
    else if (!LOSS_REASONS.includes(values.reason)) error = 'Escolha o motivo.';
    if (error) return lossesPage(req, res, { error, values, status: 400 });
    const last = lastPaidFor(db, u.account_id).get(product.item_key);
    const cost = last ? last.price_cents : null;
    db.transaction(() => {
      // Só tira do estoque o que existe nele: o estoque não fica negativo.
      const applied = product.stock_qty != null ? Math.max(0, Math.min(qty, product.stock_qty)) : 0;
      if (applied) {
        db.prepare('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 3), stock_updated_at = ? WHERE id = ?').run(applied, toSqlUtc(cfg.now()), product.id);
      }
      db.prepare(`INSERT INTO losses (account_id, store_id, product_id, item_key, name, unit, qty, reason, unit_cost_cents, value_cents, stock_applied,
        note, created_by, created_by_id, lost_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(u.account_id, storeOf(req), product.id, product.item_key, product.name, product.unit, qty, values.reason, cost,
          cost == null ? 0 : lineTotal(cost, qty), applied, values.note, u.name, u.id, values.lost_on);
    })();
    log(req, 'perda_registrada', { quoteId: null, detail: `${product.name}, ${qty} ${product.unit}${cost != null ? `, ${R(lineTotal(cost, qty))}` : ''}` });
    res.redirect(303, `/perdas?mes=${values.lost_on.slice(0, 7)}&ok=1`);
  });

  app.post('/perdas/:lid/apagar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const l = db.prepare(`SELECT * FROM losses WHERE id = ? AND account_id = ? AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`)
      .get(Number(req.params.lid), u.account_id, ...u.storeIds);
    if (!l) return notFound(req, res);
    if (!u.perms.approve && l.created_by_id !== u.id) return forbidden(req, res, 'Só quem anotou a perda, o dono da conta ou quem aprova compras pode apagar.');
    db.transaction(() => {
      if (l.stock_applied && l.product_id) {
        db.prepare('UPDATE products SET stock_qty = ROUND(stock_qty + ?, 3), stock_updated_at = ? WHERE id = ? AND stock_qty IS NOT NULL')
          .run(l.stock_applied, toSqlUtc(cfg.now()), l.product_id);
      }
      db.prepare('DELETE FROM losses WHERE id = ?').run(l.id);
    })();
    log(req, 'perda_apagada', { quoteId: null, storeId: l.store_id, detail: `${l.name}, ${l.qty} ${l.unit}` });
    res.redirect(303, `/perdas?mes=${l.lost_on.slice(0, 7)}&ok=apagada`);
  });

  // ---------- 5. Contagem de estoque ----------

  const countPage = (req, res, { error = null, status = 200 } = {}) => {
    const u = req.user;
    const all = productsFor(u.account_id);
    const categories = [...new Set(all.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const raw = String(req.query.categoria ?? req.body?.categoria ?? '');
    const category = categories.includes(raw) ? raw : '';
    const counts = db.prepare(`SELECT * FROM stock_counts WHERE account_id = ? AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))
      ORDER BY id DESC LIMIT 20`).all(u.account_id, ...u.storeIds);
    send(res, {
      title: 'Contagem de estoque', user: u,
      body: views.stockCountPage({ products: category ? all.filter((p) => p.category === category) : all, categories, category, counts, canEdit: canEdit(req), error }),
    }, status);
  };

  app.get('/contagem', needLogin, (req, res) => countPage(req, res));

  app.post('/contagem', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const input = req.body.contado && typeof req.body.contado === 'object' ? req.body.contado : {};
    const products = productsFor(u.account_id);
    const counted = [];
    const bad = [];
    for (const p of products) {
      const v = parseCount(input[`p${p.id}`]);
      if (v === undefined) continue;
      if (v === null) bad.push(p.name);
      else counted.push({ p, qty: v });
    }
    if (bad.length) return countPage(req, res, { error: `Confira a quantidade de: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? '…' : ''}. Use números, como 12 ou 2,5.`, status: 400 });
    if (!counted.length) return countPage(req, res, { error: 'Escreva a quantidade de pelo menos um produto.', status: 400 });
    const cost = lastPaidFor(db, u.account_id);
    const stamp = toSqlUtc(cfg.now());
    let diffs = 0;
    let value = 0;
    let id;
    db.transaction(() => {
      const c = db.prepare('INSERT INTO stock_counts (account_id, store_id, counted_by, note) VALUES (?, ?, ?, ?)')
        .run(u.account_id, storeOf(req), u.name, clean(req.body.note, 200));
      id = c.lastInsertRowid;
      const line = db.prepare(`INSERT INTO stock_count_lines (count_id, product_id, name, unit, before_qty, counted_qty, unit_cost_cents)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const up = db.prepare('UPDATE products SET stock_qty = ?, stock_updated_at = ? WHERE id = ?');
      for (const { p, qty } of counted) {
        const last = cost.get(p.item_key);
        const unitCost = last ? last.price_cents : null;
        line.run(id, p.id, p.name, p.unit, p.stock_qty, qty, unitCost);
        up.run(qty, stamp, p.id);
        if (p.stock_qty != null) {
          const d = Math.round((qty - p.stock_qty) * 1000) / 1000;
          if (d) {
            diffs++;
            if (unitCost != null) value += Math.round(d * unitCost);
          }
        }
      }
      db.prepare('UPDATE stock_counts SET lines = ?, diffs = ?, diff_value_cents = ? WHERE id = ?').run(counted.length, diffs, value, id);
    })();
    log(req, 'estoque_contado', { quoteId: null, detail: `${counted.length} produtos, ${diffs} diferenças` });
    res.redirect(303, `/contagem/${id}?ok=1`);
  });

  app.get('/contagem/:cid', needLogin, (req, res) => {
    const u = req.user;
    const count = db.prepare(`SELECT * FROM stock_counts WHERE id = ? AND account_id = ? AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`)
      .get(Number(req.params.cid), u.account_id, ...u.storeIds);
    if (!count) return notFound(req, res);
    const lines = db.prepare('SELECT * FROM stock_count_lines WHERE count_id = ? ORDER BY name COLLATE NOCASE').all(count.id);
    send(res, {
      title: 'Contagem de estoque', user: u,
      body: views.stockCountDetail({ count, lines, saved: req.query.ok ? 'Contagem salva. O estoque dos produtos contados foi atualizado.' : null }),
    });
  });

  // ---------- 6. Inflação da loja ----------

  /** Linhas compradas (cotação encerrada ou nota importada) num intervalo de meses, nas lojas dadas. */
  const boughtIn = (accountId, storeIds, fromMonth, toMonthExclusive) => {
    const [from] = spMonthRange(fromMonth);
    const [to] = spMonthRange(toMonthExclusive);
    return historyRows(db, accountId, null, storeIds).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
  };
  const inflationOf = (accountId, storeIds, month) => storeInflation(
    boughtIn(accountId, storeIds, month, shiftMonth(month, 1)),
    boughtIn(accountId, storeIds, shiftMonth(month, -3), month),
  );

  app.get('/inflacao', needLogin, (req, res) => {
    const u = req.user;
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    const store = pickStore(req);
    const ids = store ? [store.id] : u.storeFilter;
    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const m = shiftMonth(month, -i);
      trend.push({ month: m, index: inflationOf(u.account_id, ids, m).index });
    }
    send(res, {
      title: 'Inflação da loja', user: u,
      body: views.inflationPage({
        month, prev: shiftMonth(month, -1), next: month < current ? shiftMonth(month, 1) : null,
        store, stores: u.stores, result: inflationOf(u.account_id, ids, month), trend,
      }),
    });
  });

  // ---------- 7. Curva ABC ----------

  app.get('/curva-abc', needLogin, (req, res) => {
    const u = req.user;
    const span = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const current = spMonth(cfg.now());
    const store = pickStore(req);
    const rows = boughtIn(u.account_id, store ? [store.id] : u.storeFilter, shiftMonth(current, -(span - 1)), shiftMonth(current, 1));
    send(res, { title: 'Curva ABC', user: u, body: views.abcPage({ span, store, stores: u.stores, curve: abcCurve(rows) }) });
  });

  // ---------- 8. Pedidos sem nota fiscal ----------

  /** Pedidos entregues nos últimos 120 dias, com as linhas, e se já têm nota importada ligada (ou achada pelo sistema). */
  const deliveredOrders = (user) => {
    const stores = user.storeFilter;
    const from = toSqlUtc(new Date(cfg.now().getTime() - 120 * DAY_MS));
    const orders = db.prepare(`SELECT o.*, q.title, q.store_id, st.name AS store_name, s.name AS supplier_name, s.doc AS supplier_doc FROM orders o
      JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN stores st ON st.id = q.store_id
      WHERE q.user_id = ? AND o.status IN ('entregue', 'conferido') AND COALESCE(o.delivered_at, o.sent_at) >= ?
        ${stores ? `AND q.store_id IN (${inList(stores)})` : ''}
      ORDER BY COALESCE(o.delivered_at, o.sent_at) DESC`).all(user.account_id, from, ...(stores || []));
    if (!orders.length) return [];
    const linked = new Set(db.prepare("SELECT order_id FROM nfe_imports WHERE account_id = ? AND status = 'importada' AND order_id IS NOT NULL")
      .all(user.account_id).map((r) => r.order_id));
    const open = orders.filter((o) => !linked.has(o.id));
    if (open.length) {
      // Notas importadas ainda não ligadas a mano: o sistema procura o pedido do mesmo fornecedor com os mesmos produtos.
      const lines = db.prepare(`SELECT * FROM order_lines WHERE order_id IN (${inList(open.map((o) => o.id))}) ORDER BY id`).all(...open.map((o) => o.id));
      const cands = open.map((o) => ({ ...o, lines: lines.filter((l) => l.order_id === o.id) }));
      const eanKeys = new Map(db.prepare("SELECT barcode, item_key FROM products WHERE account_id = ? AND barcode != ''")
        .all(user.account_id).map((p) => [p.barcode, p.item_key]));
      const notes = db.prepare(`SELECT * FROM nfe_imports WHERE account_id = ? AND status = 'importada' AND order_id IS NULL AND order_checked = 0
        AND issued_at >= datetime(?, '-100 days')`).all(user.account_id, from);
      for (const n of notes) {
        let items = [];
        try { items = JSON.parse(n.items_json); } catch { items = []; }
        if (!items.length) continue;
        const doc = n.supplier_doc || '';
        const near = cands.filter((c) => !linked.has(c.id)
          && (c.supplier_id === n.supplier_id || (doc && c.supplier_doc === doc) || supplierKey(c.supplier_name) === supplierKey(n.supplier_name))
          && Math.abs(new Date(`${n.issued_at.replace(' ', 'T')}Z`) - new Date(`${c.sent_at.replace(' ', 'T')}Z`)) <= 100 * DAY_MS);
        const o = bestOrder(near, items, n.issued_at, eanKeys);
        if (o) linked.add(o.id);
      }
    }
    return orders.map((o) => ({ ...o, hasInvoice: linked.has(o.id) }));
  };
  const pendingInvoices = (user) => deliveredOrders(user).filter((o) => !o.hasInvoice);

  /** Quantos pedidos entregues esperam nota (para o aviso na tela de notas). */
  const pendingInvoiceCount = (user) => pendingInvoices(user).filter((o) => !o.invoice_waived_at).length;

  app.get('/pedidos-sem-nota', needLogin, (req, res) => {
    const list = pendingInvoices(req.user);
    send(res, {
      title: 'Pedidos sem nota fiscal', user: req.user,
      body: views.pendingInvoicesPage({
        pending: list.filter((o) => !o.invoice_waived_at), waived: list.filter((o) => o.invoice_waived_at),
        canEdit: canEdit(req), multiStore: req.user.allStores.length > 1,
        saved: { dispensado: 'Pedido marcado como comprado sem nota.', desfeito: 'O pedido voltou para a lista dos que esperam nota.' }[req.query.ok] || null,
      }),
    });
  });

  app.post('/pedidos-sem-nota/:oid/dispensar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const o = db.prepare(`SELECT o.id, o.quote_id, q.store_id, s.name AS supplier_name FROM orders o JOIN quotes q ON q.id = o.quote_id
      LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = ? AND q.user_id = ? AND q.store_id IN (${inList(u.storeIds)})`)
      .get(Number(req.params.oid), u.account_id, ...u.storeIds);
    if (!o) return notFound(req, res);
    const undo = req.body.acao === 'desfazer';
    if (undo) db.prepare("UPDATE orders SET invoice_waived_at = NULL, invoice_waived_by = '' WHERE id = ?").run(o.id);
    else db.prepare('UPDATE orders SET invoice_waived_at = ?, invoice_waived_by = ? WHERE id = ?').run(toSqlUtc(cfg.now()), u.name, o.id);
    log(req, undo ? 'pedido_espera_nota' : 'pedido_sem_nota', { quoteId: o.quote_id, storeId: o.store_id, detail: o.supplier_name || '' });
    res.redirect(303, `/pedidos-sem-nota?ok=${undo ? 'desfeito' : 'dispensado'}`);
  });

  // ---------- 9. Mudanças de preço do fornecedor ----------

  /** Guarda os preços que o fornecedor mudou ou tirou ao alterar uma resposta já dada. before: Map ou objeto; after: objeto. */
  const recordPriceChanges = (inviteId, before, after) => {
    const old = before instanceof Map ? Object.fromEntries(before) : before;
    const changes = diffPrices(old, after);
    if (!changes.length) return 0;
    const ins = db.prepare('INSERT INTO price_changes (invite_id, item_id, old_cents, new_cents) VALUES (?, ?, ?, ?)');
    db.transaction(() => { for (const c of changes) ins.run(inviteId, c.itemId, c.old, c.new); })();
    return changes.length;
  };

  /** Quadro da comparação com os preços mudados nesta cotação (os 30 mais recentes). */
  const priceChangesCard = (quoteId) => views.priceChangesCard(db.prepare(`SELECT pc.*, i.name AS item_name, s.name AS supplier_name
    FROM price_changes pc JOIN invites inv ON inv.id = pc.invite_id JOIN items i ON i.id = pc.item_id JOIN suppliers s ON s.id = inv.supplier_id
    WHERE inv.quote_id = ? ORDER BY pc.changed_at DESC, pc.id DESC LIMIT 30`).all(quoteId));

  return { recordPriceChanges, priceChangesCard, pendingInvoiceCount, UNITS };
}

module.exports = { registerCompras, parseCount, supplierKey };
