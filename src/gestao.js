'use strict';

// Rotas da ficha do fornecedor, sugestão de fornecedores, agenda de entregas, orçamento por categoria,
// conversa da equipe na cotação, busca e exportar os dados da conta.

const { historyRows } = require('./history');
const { categoryMap, usedCategories, listProducts } = require('./products');
const { ratingsFor } = require('./orders');
const { itemKey } = require('./core/history');
const { suggestSuppliers } = require('./core/suggest');
const { sumByCategory, budgetStatus } = require('./core/budget');
const { terms, matches } = require('./core/search');
const { SCREENS } = require('./core/screens');
const { HELP } = require('./core/help');
const { cleanCategory, categoryChoices } = require('./core/categories');
const { parseMoney, lineTotal, formatBRL: R } = require('./core/money');
const { addDays } = require('./core/payterms');
const { spDay, spMonth, shiftMonth, isMonth, spMonthRange } = require('./core/dates');
const views = require('./views/gestao');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function registerGestao(app, ctx) {
  const {
    db, cfg, send, needLogin, needApprove, loadQuote, notFound, forbidden, log, back, clean, logActivity,
  } = ctx;
  const today = () => spDay(cfg.now());

  // ---------- Sugestão de fornecedores ----------

  /** Quem já cotou ou vendeu os produtos da cotação e ainda não foi chamado (nem está arquivado). */
  const suggestionsFor = (user, data) => {
    if (!data.items.length) return [];
    const keys = data.items.map((it) => itemKey(it.name, it.unit));
    const active = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL').all(user.account_id);
    const names = new Map(active.map((s) => [s.id, s.name]));
    if (!names.size) return [];
    const rows = db.prepare(`SELECT item_key, supplier_id, supplier_name, bought, recorded_at FROM price_history
      WHERE account_id = ? AND supplier_id IS NOT NULL AND item_key IN (${inList(keys)})`).all(user.account_id, ...keys);
    return suggestSuppliers(keys, rows, { skip: new Set(data.invites.map((i) => i.supplier_id)), names, limit: 5 });
  };

  // ---------- Conversa da equipe ----------

  const commentsOf = (quoteId) => db.prepare('SELECT * FROM quote_comments WHERE quote_id = ? ORDER BY id').all(quoteId);

  app.post('/cotacoes/:id/comentarios', needLogin, loadQuote, (req, res) => {
    const body = clean(req.body.body, 1000);
    if (!body) return back(req, res, '#conversa');
    db.prepare('INSERT INTO quote_comments (quote_id, user_id, user_name, body) VALUES (?, ?, ?, ?)')
      .run(req.data.quote.id, req.user.id, req.user.name, body);
    log(req, 'recado', { detail: body.slice(0, 80) });
    back(req, res, '?ok=comentario#conversa');
  });

  // Cada um apaga o próprio recado; o dono da conta apaga qualquer um.
  app.post('/cotacoes/:id/comentarios/:cid/apagar', needLogin, loadQuote, (req, res) => {
    const c = db.prepare('SELECT * FROM quote_comments WHERE id = ? AND quote_id = ?').get(Number(req.params.cid), req.data.quote.id);
    if (!c) return notFound(req, res);
    if (c.user_id !== req.user.id && req.user.owner_id) return forbidden(req, res, 'Só quem escreveu o recado, ou o dono da conta, pode apagar.');
    db.prepare('DELETE FROM quote_comments WHERE id = ?').run(c.id);
    back(req, res, '?ok=comentario_apagado#conversa');
  });

  // ---------- Ficha do fornecedor ----------

  const loadSupplier = (req, res, next) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!s) return notFound(req, res);
    req.supplier = s;
    next();
  };

  const supplierPage = (req, res, { error = null, values = null, status = 200 } = {}) => {
    const s = req.supplier;
    const acc = req.user.account_id;
    const invites = db.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN i.responded_at IS NOT NULL THEN 1 ELSE 0 END) AS answered
      FROM invites i JOIN quotes q ON q.id = i.quote_id WHERE i.supplier_id = ? AND q.user_id = ?`).get(s.id, acc);
    const orders = db.prepare(`SELECT o.*, q.title, q.store_id FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE o.supplier_id = ? AND q.user_id = ? ORDER BY o.sent_at DESC, o.id DESC`).all(s.id, acc)
      .filter((o) => req.user.storeIds.includes(o.store_id));
    const products = db.prepare(`SELECT COUNT(DISTINCT item_key) AS n FROM price_history WHERE account_id = ? AND supplier_id = ?`).get(acc, s.id).n;
    const flash = {
      salvo: 'Ficha salva.', arquivado: 'Fornecedor arquivado. Ele não aparece mais para chamar nas cotações.', reativado: 'Fornecedor de volta à lista.',
    }[req.query.ok] || null;
    send(res, {
      title: s.name, user: req.user, flash,
      body: views.supplierCard({
        supplier: values ? { ...s, ...values } : s, rating: ratingsFor(db, acc).get(s.id), invites, orders: orders.slice(0, 15),
        bought: orders.reduce((a, o) => a + o.total_cents + (o.freight_cents || 0), 0), orderCount: orders.length,
        products, canEdit: req.user.perms.edit, error, extra: ctx.hooks && ctx.hooks.supplierExtra ? ctx.hooks.supplierExtra(req, s) : '',
      }),
    }, status);
  };

  app.get('/fornecedores/:sid', needLogin, loadSupplier, (req, res) => supplierPage(req, res));

  app.post('/fornecedores/:sid/ficha', needLogin, loadSupplier, (req, res) => {
    const values = {
      name: clean(req.body.name, 80), phone: clean(req.body.phone, 30), doc: String(req.body.doc ?? '').replace(/\D/g, '').slice(0, 14),
      email: clean(req.body.email, 120).toLowerCase(), contact: clean(req.body.contact, 80), schedule: clean(req.body.schedule, 120),
      notes: clean(req.body.notes, 1000),
    };
    let error = null;
    if (!values.name) error = 'Dê um nome ao fornecedor.';
    else if (values.doc && values.doc.length !== 14 && values.doc.length !== 11) error = 'Confira o CNPJ (14 números) ou CPF (11 números).';
    else if (values.email && !EMAIL.test(values.email)) error = 'Confira o e-mail do fornecedor.';
    if (error) return supplierPage(req, res, { error, values, status: 400 });
    db.prepare(`UPDATE suppliers SET name = ?, phone = ?, doc = ?, email = ?, contact = ?, schedule = ?, notes = ? WHERE id = ?`)
      .run(values.name, values.phone, values.doc, values.email, values.contact, values.schedule, values.notes, req.supplier.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'fornecedor_ficha', detail: values.name });
    res.redirect(`/fornecedores/${req.supplier.id}?ok=salvo`);
  });

  app.post('/fornecedores/:sid/arquivar', needLogin, loadSupplier, (req, res) => {
    const archive = !req.supplier.archived_at;
    db.prepare(`UPDATE suppliers SET archived_at = ${archive ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(req.supplier.id);
    logActivity(db, {
      user: req.user, accountId: req.user.account_id, storeId: null, action: archive ? 'fornecedor_arquivado' : 'fornecedor_reativado', detail: req.supplier.name,
    });
    res.redirect(`/fornecedores/${req.supplier.id}?ok=${archive ? 'arquivado' : 'reativado'}`);
  });

  // ---------- Agenda de entregas ----------

  const openOrders = (user) => {
    if (!user.storeIds.length) return [];
    return db.prepare(`SELECT o.*, q.title, q.store_id, COALESCE(s.name, 'Fornecedor') AS supplier_name, COALESCE(s.phone, '') AS supplier_phone
      FROM orders o JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(user.storeIds)}) AND o.status IN ('enviado', 'entregue')
      ORDER BY o.due_on IS NULL, o.due_on, o.sent_at`).all(user.account_id, ...user.storeIds);
  };

  /** Pedidos em aberto separados em atrasados, hoje, próximos 7 dias, depois, sem data e entregues esperando conferência. */
  const agenda = (user) => {
    const day = today();
    const week = addDays(day, 7);
    const g = { late: [], today: [], week: [], later: [], nodate: [], toCheck: [] };
    for (const o of openOrders(user)) {
      if (o.status === 'entregue') g.toCheck.push(o);
      else if (!o.due_on) g.nodate.push(o);
      else if (o.due_on < day) g.late.push(o);
      else if (o.due_on === day) g.today.push(o);
      else if (o.due_on <= week) g.week.push(o);
      else g.later.push(o);
    }
    return g;
  };
  const deliveryCount = (user) => { const g = agenda(user); return g.late.length + g.today.length; };

  app.get('/entregas', needLogin, (req, res) => {
    const names = new Map(req.user.allStores.map((st) => [st.id, st.name]));
    send(res, {
      title: 'Entregas', user: req.user,
      body: views.deliveriesPage({ groups: agenda(req.user), today: today(), storeName: req.user.allStores.length > 1 ? (id) => names.get(id) : null }),
    });
  });

  // ---------- Orçamento por categoria ----------

  const budgetsOf = (accountId) => db.prepare('SELECT category, amount_cents FROM budgets WHERE account_id = ? ORDER BY category').all(accountId);

  /** Gasto do mês por categoria: compras do histórico (cotações encerradas e notas) e pedidos enviados de cotações ainda abertas. */
  const spentInMonth = (accountId, month) => {
    const [from, to] = spMonthRange(month);
    const cats = categoryMap(db, accountId);
    const list = historyRows(db, accountId).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to)
      .map((r) => ({ category: cats.get(r.item_key) || '', total: lineTotal(r.price_cents, r.qty) }));
    const lines = db.prepare(`SELECT l.name, l.unit, l.qty, l.price_cents, i.category FROM order_lines l
      JOIN orders o ON o.id = l.order_id JOIN quotes q ON q.id = o.quote_id LEFT JOIN items i ON i.id = l.item_id
      WHERE q.user_id = ? AND q.status = 'aberta' AND o.sent_at >= ? AND o.sent_at < ?`).all(accountId, from, to);
    for (const l of lines) list.push({ category: l.category || cats.get(itemKey(l.name, l.unit)) || '', total: lineTotal(l.price_cents, l.qty) });
    return sumByCategory(list);
  };

  /** Orçamentos que esta cotação aberta mexe: o que ainda não virou pedido enviado entra como "desta compra". */
  const budgetForQuote = (user, data, cmp) => {
    if (data.quote.status !== 'aberta') return [];
    const budgets = budgetsOf(user.account_id);
    if (!budgets.length) return [];
    const sent = new Set(db.prepare('SELECT invite_id FROM orders WHERE quote_id = ?').all(data.quote.id).map((o) => o.invite_id));
    const cats = categoryMap(db, user.account_id);
    const list = [];
    for (const g of cmp.orders) {
      if (sent.has(g.offer.id)) continue;
      for (const l of g.lines) list.push({ category: l.item.category || cats.get(itemKey(l.item.name, l.item.unit)) || '', total: l.subtotal });
    }
    return budgetStatus(budgets, spentInMonth(user.account_id, spMonth(cfg.now())), sumByCategory(list));
  };

  const budgetPage = (req, res, { error = null, status = 200 } = {}) => {
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    const budgets = budgetsOf(req.user.account_id);
    const spent = spentInMonth(req.user.account_id, month);
    const withBudget = new Set(budgets.map((b) => cleanCategory(b.category).toLocaleLowerCase('pt-BR')));
    const unbudgeted = [...spent.entries()].filter(([k]) => !withBudget.has(k)).map(([, v]) => v).sort((a, b) => b.total - a.total);
    send(res, {
      title: 'Orçamento', user: req.user, flash: req.query.ok === 'salvo' ? 'Orçamento salvo.' : null,
      body: views.budgetPage({
        month, prev: shiftMonth(month, -1), next: month < current ? shiftMonth(month, 1) : null, rows: budgetStatus(budgets, spent),
        unbudgeted, budgets, categories: categoryChoices(usedCategories(db, req.user.account_id)), canEdit: req.user.perms.approve, error,
      }),
    }, status);
  };

  app.get('/orcamento', needLogin, (req, res) => budgetPage(req, res));

  // Salva a lista inteira: categoria e valor por linha (valor em branco tira o orçamento da categoria).
  app.post('/orcamento', needLogin, needApprove, (req, res) => {
    const cats = [].concat(req.body.cat ?? []).slice(0, 60);
    const amounts = [].concat(req.body.amount ?? []).slice(0, 60);
    const rows = new Map();
    for (let i = 0; i < cats.length; i++) {
      const c = cleanCategory(cats[i]);
      const raw = String(amounts[i] ?? '').trim();
      if (!c || raw === '') continue;
      const v = parseMoney(raw);
      if (v == null || v <= 0) return budgetPage(req, res, { error: `Confira o valor do orçamento de ${c}.`, status: 400 });
      rows.set(c.toLocaleLowerCase('pt-BR'), { c, v });
    }
    db.transaction(() => {
      db.prepare('DELETE FROM budgets WHERE account_id = ?').run(req.user.account_id);
      const ins = db.prepare('INSERT INTO budgets (account_id, category, amount_cents) VALUES (?, ?, ?)');
      for (const { c, v } of rows.values()) ins.run(req.user.account_id, c, v);
    })();
    logActivity(db, {
      user: req.user, accountId: req.user.account_id, storeId: null, action: 'orcamento_alterado',
      detail: rows.size ? [...rows.values()].map(({ c, v }) => `${c} ${R(v)}`).join(', ') : 'sem orçamento',
    });
    res.redirect('/orcamento?ok=salvo');
  });

  // ---------- Busca ----------

  app.get('/busca', needLogin, (req, res) => {
    const q = clean(req.query.q, 80);
    const words = terms(q);
    const acc = req.user.account_id;
    const ids = req.user.storeIds;
    // Telas do sistema e perguntas da Ajuda com essas palavras.
    const found = {
      screens: words.length ? SCREENS.filter((s) => matches(s.label, words)).slice(0, 8) : [],
      help: words.length ? HELP.flatMap((g) => g.items).filter((i) => matches(i.q, words)).slice(0, 5) : [],
      quotes: [], products: [], suppliers: [], payables: [], notes: [],
    };
    if (words.length && ids.length) {
      const quotes = db.prepare(`SELECT id, title, status, created_at FROM quotes WHERE user_id = ? AND store_id IN (${inList(ids)})
        ORDER BY id DESC LIMIT 3000`).all(acc, ...ids);
      const items = db.prepare(`SELECT i.quote_id, i.name FROM items i JOIN quotes q ON q.id = i.quote_id
        WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) ORDER BY i.id DESC LIMIT 20000`).all(acc, ...ids);
      const hitItems = new Map();
      for (const it of items) {
        if (!matches(it.name, words)) continue;
        if (!hitItems.has(it.quote_id)) hitItems.set(it.quote_id, []);
        if (!hitItems.get(it.quote_id).includes(it.name)) hitItems.get(it.quote_id).push(it.name);
      }
      found.quotes = quotes.filter((x) => matches(x.title, words) || hitItems.has(x.id))
        .map((x) => ({ ...x, items: hitItems.get(x.id) || [] })).slice(0, 20);
      const withHistory = new Set(db.prepare('SELECT DISTINCT item_key FROM price_history WHERE account_id = ?').all(acc).map((r) => r.item_key));
      found.products = listProducts(db, acc, 5000).filter((p) => matches(`${p.name} ${p.barcode} ${p.category}`, words)).slice(0, 20)
        .map((p) => ({ ...p, hasHistory: withHistory.has(p.item_key) }));
      found.suppliers = db.prepare('SELECT * FROM suppliers WHERE user_id = ? ORDER BY name').all(acc)
        .filter((s) => matches(`${s.name} ${s.phone} ${s.doc} ${s.contact} ${s.email}`, words)).slice(0, 20);
      found.payables = db.prepare(`SELECT * FROM payables WHERE account_id = ? AND (store_id IS NULL OR store_id IN (${inList(ids)}))
        ORDER BY due_on DESC LIMIT 5000`).all(acc, ...ids)
        .filter((p) => matches(`${p.supplier_name} ${p.description}`, words)).slice(0, 20);
      found.notes = db.prepare(`SELECT * FROM nfe_imports WHERE account_id = ? AND (store_id IS NULL OR store_id IN (${inList(ids)}))
        ORDER BY id DESC LIMIT 2000`).all(acc, ...ids)
        .filter((n) => matches(`${n.number} ${n.supplier_name} ${n.supplier_doc} ${n.access_key}`, words)).slice(0, 20);
    }
    send(res, { title: q ? `Busca: ${q}` : 'Busca', user: req.user, body: views.searchPage({ q, words, found }) });
  });

  // ---------- Exportar os dados da conta ----------

  // Uma cópia de tudo o que a conta guardou, em JSON, para o dono guardar ou levar para outro sistema.
  // Ficam de fora senhas, chaves, links secretos dos fornecedores e dados de pagamento da assinatura.
  app.get('/conta/exportar', needLogin, (req, res) => {
    if (req.user.owner_id) return forbidden(req, res, 'Só o dono da conta baixa todos os dados.');
    const acc = req.user.account_id;
    const all = (sql, ...args) => db.prepare(sql).all(...args);
    const owner = db.prepare('SELECT name, shop_name, email, created_at FROM users WHERE id = ?').get(acc);
    const rateBp = (db.prepare('SELECT money_rate_bp FROM users WHERE id = ?').get(acc) || {}).money_rate_bp;
    const quotes = all('SELECT * FROM quotes WHERE user_id = ? ORDER BY id', acc).map((q) => ({
      ...q,
      items: all('SELECT id, name, qty, unit, category, note, position FROM items WHERE quote_id = ? ORDER BY position, id', q.id),
      invites: all(`SELECT i.id, i.supplier_id, s.name AS supplier_name, i.responded_at, i.delivery, i.payment, i.note, i.valid_until,
          i.freight_cents, i.min_order_cents, i.free_freight_cents, i.entered_by, i.opened_at, i.declined_at, i.decline_reason,
          (SELECT MAX(r.created_at) FROM invite_reminders r WHERE r.invite_id = i.id) AS ultimo_lembrete FROM invites i JOIN suppliers s ON s.id = i.supplier_id WHERE i.quote_id = ? ORDER BY i.id`, q.id)
        .map((i) => ({
          ...i,
          prices: all('SELECT item_id, price_cents, note, bonus_qty FROM prices WHERE invite_id = ?', i.id),
          price_changes: all('SELECT item_id, old_cents, new_cents, changed_at FROM price_changes WHERE invite_id = ? ORDER BY id', i.id),
        })),
      picks: all('SELECT item_id, invite_id FROM picks WHERE quote_id = ?', q.id),
      orders: all('SELECT * FROM orders WHERE quote_id = ? ORDER BY id', q.id)
        .map((o) => ({ ...o, lines: all('SELECT * FROM order_lines WHERE order_id = ? ORDER BY id', o.id) })),
      recado_para_fornecedores: (all('SELECT body FROM quote_messages WHERE quote_id = ?', q.id)[0] || {}).body || '',
      comments: all('SELECT user_name, body, created_at FROM quote_comments WHERE quote_id = ? ORDER BY id', q.id),
      supplier_offers: all(`SELECT o.invite_id, o.name, o.unit, o.price_cents, o.note, o.item_id, o.dismissed_at, o.created_at FROM supplier_offers o
        JOIN invites i ON i.id = o.invite_id WHERE i.quote_id = ? ORDER BY o.id`, q.id),
    }));
    const data = {
      sistema: 'Cota Fácil', versao: 1, exportado_em: new Date(cfg.now()).toISOString(),
      conta: owner,
      lojas: all('SELECT id, name, doc, phone, address, hours, delivery_note, created_at FROM stores WHERE account_id = ? ORDER BY id', acc),
      equipe: all('SELECT name, email, role, store_id, created_at FROM users WHERE owner_id = ? ORDER BY id', acc),
      fornecedores: all(`SELECT id, name, phone, doc, email, contact, schedule, notes, archived_at, credit_limit_cents, order_days, pix_key, pix_city, created_at FROM suppliers
        WHERE user_id = ? ORDER BY id`, acc),
      produtos: all(`SELECT name, unit, qty, category, barcode, stock_qty, min_qty, target_cents, sale_cents, sale_updated_at, inactive_at, preferred_supplier_id, used_at FROM products WHERE account_id = ? ORDER BY name`, acc),
      nomes_de_produtos_juntados: all('SELECT a.name AS nome_antigo, p.name AS ficou, p.unit FROM product_aliases a JOIN products p ON p.id = a.product_id WHERE a.account_id = ? ORDER BY a.name', acc),
      acrescimos_de_venda: {
        padrao_pct: (db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(acc) || {}).markup_pct,
        por_categoria: all('SELECT category, pct FROM category_markups WHERE account_id = ? ORDER BY category', acc),
      },
      lista_de_faltas: all('SELECT store_id, name, qty, unit, note, added_by, created_at, quote_id, used_at FROM shopping_notes WHERE account_id = ? ORDER BY id', acc),
      problemas_na_entrega: all(`SELECT store_id, order_id, item_name, unit, qty, kind, note, value_cents, status, created_by, created_at, resolved_at, resolved_by, resolution_note
        FROM delivery_issues WHERE account_id = ? ORDER BY id`, acc),
      cotacoes: quotes,
      historico_de_precos: all(`SELECT recorded_at, store_id, quote_id, quote_title, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, source
        FROM price_history WHERE account_id = ? ORDER BY recorded_at, id`, acc),
      contas_a_pagar: all(`SELECT id, store_id, order_id, fixed_id, supplier_name, description, due_on, amount_cents, installment, installments, paid_at,
        paid_on, paid_method, paid_by, note, boleto, nfe_id FROM payables WHERE account_id = ? ORDER BY due_on, id`, acc),
      contas_fixas: all(`SELECT id, store_id, supplier_name, description, amount_cents, day, start_month, end_month, last_month, active, created_by, created_at
        FROM fixed_bills WHERE account_id = ? ORDER BY id`, acc),
      validades: all(`SELECT store_id, name, unit, qty, expires_on, lot_code, order_id, note, created_by, created_at, closed_at, closed_reason, closed_by
        FROM product_lots WHERE account_id = ? ORDER BY expires_on, id`, acc),
      grupos_de_fornecedores: all('SELECT id, name, created_at FROM supplier_groups WHERE account_id = ? ORDER BY id', acc)
        .map((g) => ({ ...g, fornecedores: all('SELECT supplier_id FROM supplier_group_members WHERE group_id = ? ORDER BY supplier_id', g.id).map((m) => m.supplier_id) })),
      notas_fiscais: all(`SELECT id, store_id, number, access_key, supplier_name, supplier_doc, issued_at, total_cents, status, items_json, dups_json, imported_at, order_id
        FROM nfe_imports WHERE account_id = ? ORDER BY id`, acc).map((n) => {
        let itens = [];
        try { itens = JSON.parse(n.items_json); } catch { /* nota antiga sem itens legíveis */ }
        let duplicatas = [];
        try { duplicatas = JSON.parse(n.dups_json || '[]'); } catch { /* sem duplicatas legíveis */ }
        const { items_json: _, dups_json: __, ...rest } = n;
        return { ...rest, itens, duplicatas };
      }),
      vencimento_em_dia_util: !!(db.prepare('SELECT business_days FROM users WHERE id = ?').get(acc) || {}).business_days,
      feriados_da_loja: all('SELECT day, name, created_by, created_at FROM holidays WHERE account_id = ? ORDER BY day', acc),
      taxa_do_dinheiro_ao_mes_pct: rateBp == null ? null : rateBp / 100,
      modelos_de_lista: all('SELECT id, name, created_by, created_at, used_at FROM list_templates WHERE account_id = ? ORDER BY id', acc)
        .map((t) => ({ ...t, itens: all('SELECT name, qty, unit, category, note FROM list_template_items WHERE template_id = ? ORDER BY position, id', t.id) })),
      perdas: all(`SELECT store_id, name, unit, qty, reason, unit_cost_cents, value_cents, stock_applied, note, created_by, lost_on, created_at
        FROM losses WHERE account_id = ? ORDER BY lost_on, id`, acc),
      contagens_de_estoque: all('SELECT id, store_id, counted_by, lines, diffs, diff_value_cents, note, created_at FROM stock_counts WHERE account_id = ? ORDER BY id', acc)
        .map((c) => ({ ...c, itens: all('SELECT name, unit, before_qty, counted_qty, unit_cost_cents FROM stock_count_lines WHERE count_id = ? ORDER BY id', c.id) })),
      recorrencias: all(`SELECT title, frequency, day, with_suppliers, next_run_at, last_run_at, active FROM recurrences WHERE account_id = ?`, acc),
      orcamento: budgetsOf(acc),
      creditos_com_fornecedores: all(`SELECT id, store_id, supplier_id, supplier_name, amount_cents, reason, issue_id, order_id, created_by, created_at,
        used_at, used_by, payable_id FROM supplier_credits WHERE account_id = ? ORDER BY id`, acc),
      vasilhames: all(`SELECT id, store_id, supplier_id, kind, qty, unit_cents, day, note, created_by, created_at FROM container_moves
        WHERE account_id = ? ORDER BY day, id`, acc),
      regras_de_compra: (({ min_offers: m, reason_above_lowest: r }) => ({ minimo_de_propostas: m || null, motivo_fora_do_menor_preco: !!r }))(
        db.prepare('SELECT min_offers, reason_above_lowest FROM users WHERE id = ?').get(acc) || {}),
      precos_combinados: all(`SELECT supplier_id, name, unit, price_cents, valid_until, note, created_by, created_at FROM price_agreements
        WHERE account_id = ? ORDER BY id`, acc),
      precos_da_concorrencia: all(`SELECT name, unit, competitor, price_cents, day, created_by, created_at FROM competitor_prices
        WHERE account_id = ? ORDER BY day, id`, acc),
      vendas_do_dia: all('SELECT store_id, day, amount_cents, note, created_by, updated_at FROM daily_sales WHERE account_id = ? ORDER BY day, store_id', acc),
      documentos_de_fornecedores: all(`SELECT supplier_id, name, valid_until, note, created_by, created_at FROM supplier_docs
        WHERE account_id = ? ORDER BY id`, acc),
      encomendas_de_clientes: all(`SELECT id, store_id, customer, phone, name, qty, unit, price_cents, deposit_cents, needed_by, note, status, created_by,
        created_at, arrived_at, closed_at FROM customer_orders WHERE account_id = ? ORDER BY id`, acc),
      recebimentos: all(`SELECT order_id, cold_temp, frozen_temp, vehicle_ok, packaging_ok, driver, note, problems, received_by, created_at FROM order_receipts
        WHERE account_id = ? ORDER BY id`, acc),
      visitas_de_vendedores: all(`SELECT supplier_id, store_id, day, contact, note, next_on, created_by, created_at FROM supplier_visits
        WHERE account_id = ? ORDER BY day, id`, acc),
      metas_com_fornecedores: all(`SELECT supplier_id, starts_on, ends_on, target_cents, reward, created_by, created_at FROM supplier_targets
        WHERE account_id = ? ORDER BY id`, acc),
      ofertas_da_loja: all(`SELECT o.store_id, p.name, p.unit, o.promo_cents, o.starts_on, o.ends_on, o.note, o.created_by, o.created_at
        FROM store_promos o JOIN products p ON p.id = o.product_id WHERE o.account_id = ? ORDER BY o.id`, acc),
      fiado_clientes: all(`SELECT id, store_id, name, phone, limit_cents, note, archived_at, created_by, created_at FROM credit_customers
        WHERE account_id = ? ORDER BY id`, acc),
      fiado_lancamentos: all(`SELECT customer_id, kind, amount_cents, day, note, created_by, created_at FROM credit_entries
        WHERE account_id = ? ORDER BY day, id`, acc),
      tabelas_de_preco: all(`SELECT id, supplier_id, received_on, valid_until, note, created_by, created_at FROM price_lists WHERE account_id = ? ORDER BY id`, acc)
        .map((l) => ({ ...l, itens: all('SELECT name, unit, price_cents, item_key FROM price_list_items WHERE list_id = ? ORDER BY id', l.id) })),
      contatos_de_fornecedores: all(`SELECT supplier_id, name, role, phone, email, note, created_at FROM supplier_contacts
        WHERE account_id = ? ORDER BY id`, acc),
      marcas_nao_aceitas: all("SELECT name, unit, rejected_brands FROM products WHERE account_id = ? AND rejected_brands != '' ORDER BY name", acc),
      juros_e_multas: all(`SELECT supplier_name, due_on, paid_on, amount_cents, late_fee_cents FROM payables
        WHERE account_id = ? AND late_fee_cents IS NOT NULL ORDER BY due_on, id`, acc),
      tarefas: all(`SELECT store_id, title, assignee_id, due_on, supplier_id, done_at, done_by, created_by, created_at FROM team_tasks
        WHERE account_id = ? ORDER BY id`, acc),
      cheques_emitidos: all(`SELECT store_id, supplier_id, payee, number, bank, amount_cents, issued_on, good_for, status, status_on, payable_id, note, created_by, created_at
        FROM cheques WHERE account_id = ? ORDER BY good_for, id`, acc),
      comodato: all(`SELECT store_id, supplier_id, name, tag, started_on, ends_on, terms, returned_on, note, created_by, created_at FROM equipment_loans
        WHERE account_id = ? ORDER BY id`, acc),
      fichas_tecnicas: all(`SELECT id, name, yield_qty, yield_unit, other_cents, markup_pct, sale_cents, saved_cost_cents, saved_at, note, created_by, created_at
        FROM recipes WHERE account_id = ? ORDER BY id`, acc)
        .map((r) => ({ ...r, ingredientes: all(`SELECT p.name, p.unit, i.qty, i.qty_unit FROM recipe_items i JOIN products p ON p.id = i.product_id
          WHERE i.recipe_id = ? ORDER BY i.id`, r.id) })),
      embalagem_e_medida: all(`SELECT name, unit, pack_qty, content_qty, content_unit FROM products
        WHERE account_id = ? AND (pack_qty IS NOT NULL OR content_qty IS NOT NULL) ORDER BY name`, acc),
      equipamentos_da_loja: all(`SELECT id, store_id, name, brand, serial, bought_on, cost_cents, seller, warranty_until, service_every_days, retired_on, note, created_by, created_at
        FROM store_assets WHERE account_id = ? ORDER BY id`, acc)
        .map((e) => ({ ...e, manutencoes: all('SELECT done_on, kind, cost_cents, provider, note, created_by, created_at FROM asset_services WHERE asset_id = ? ORDER BY done_on, id', e.id) })),
      custos_do_ponto_de_equilibrio: all('SELECT store_id, name, amount_cents, created_by, created_at FROM break_even_costs WHERE account_id = ? ORDER BY id', acc),
      calculadora_de_preco: all(`SELECT sale_tax_pct, card_fee_pct, other_fee_pct, net_margin_pct, break_even_margin_pct FROM users WHERE id = ?`, acc)[0] || null,
      amostras: all(`SELECT store_id, supplier_id, name, unit, offered_cents, received_on, rating, comment, decision, decided_on, decided_by, product_id, created_by, created_at
        FROM product_samples WHERE account_id = ? ORDER BY id`, acc),
      procura_sem_estoque: all(`SELECT store_id, product_id, name, unit, qty, asked_on, note, noted_at, created_by, created_at FROM lost_demand
        WHERE account_id = ? ORDER BY asked_on, id`, acc),
      produtos_substitutos: all(`SELECT p.name AS produto, p.unit AS unidade, s.name AS substituto, s.unit AS unidade_do_substituto, x.created_at
        FROM product_substitutes x JOIN products p ON p.id = x.product_id JOIN products s ON s.id = x.substitute_id WHERE x.account_id = ? ORDER BY x.id`, acc),
      despesas_do_caixa: all(`SELECT store_id, spent_on, description, category, method, amount_cents, created_by, created_at FROM cash_expenses
        WHERE account_id = ? ORDER BY spent_on, id`, acc),
      enderecos_dos_produtos: all("SELECT name, unit, category, location FROM products WHERE account_id = ? AND location != '' ORDER BY location, name", acc),
      cestas_e_kits: all('SELECT id, name, markup_pct, sale_cents, note, created_by, created_at FROM kits WHERE account_id = ? ORDER BY id', acc)
        .map((k) => ({ ...k, itens: all(`SELECT p.name, p.unit, i.qty FROM kit_items i JOIN products p ON p.id = i.product_id WHERE i.kit_id = ? ORDER BY i.id`, k.id) })),
      contas_que_nao_sao_repetidas: all('SELECT first_id, second_id, marked_by, created_at FROM payable_not_duplicates WHERE account_id = ? ORDER BY id', acc),
      fornecedores_suspensos: all(`SELECT id, name, suspended_on, suspended_until, suspended_reason, suspended_by FROM suppliers
        WHERE user_id = ? AND suspended_on IS NOT NULL ORDER BY id`, acc),
      contagem_rotativa_a_cada_dias: (all('SELECT count_every_days FROM users WHERE id = ?', acc)[0] || {}).count_every_days ?? null,
      trocas_com_fornecedor: all(`SELECT store_id, supplier_name, name, unit, qty, unit_cents, reason, note, separated_on, status, closed_on, closed_by,
        created_by, created_at FROM supplier_returns WHERE account_id = ? ORDER BY separated_on, id`, acc),
      mercadoria_consignada: all(`SELECT store_id, supplier_name, name, unit, received_qty, unit_cents, sale_cents, received_on, settle_on, sold_qty,
        returned_qty, settled_on, settled_cents, settled_by, note, created_by, created_at FROM consignments WHERE account_id = ? ORDER BY received_on, id`, acc),
      reclamacoes_de_clientes: all(`SELECT store_id, name, supplier_name, kind, heard_on, customer, note, action, resolved_on, resolved_by, created_by, created_at
        FROM customer_complaints WHERE account_id = ? ORDER BY heard_on, id`, acc),
      vales: all(`SELECT id, store_id, code, kind, amount_cents, customer, issued_on, expires_on, cancelled_on, cancelled_by, note, created_by, created_at
        FROM gift_vouchers WHERE account_id = ? ORDER BY id`, acc)
        .map((v) => ({ ...v, usos: all('SELECT used_on, amount_cents, used_by, created_at FROM gift_voucher_uses WHERE voucher_id = ? ORDER BY id', v.id) })),
      conferencia_de_precos: all(`SELECT c.store_id, p.name, p.unit, c.checked_on, c.shelf_cents, c.expected_cents, c.promo, c.fixed_on, c.fixed_by, c.checked_by
        FROM shelf_price_checks c JOIN products p ON p.id = c.product_id WHERE c.account_id = ? ORDER BY c.checked_on, c.id`, acc),
      documentos_da_loja: all(`SELECT store_id, kind, name, number, expires_on, renewed_on, note, created_by, created_at FROM store_docs
        WHERE account_id = ? ORDER BY expires_on, id`, acc),
      contas_de_consumo: all(`SELECT store_id, kind, month, amount_cents, usage, created_by, created_at FROM utility_bills
        WHERE account_id = ? ORDER BY month, store_id, kind`, acc),
      orcamentos_de_servico: all(`SELECT id, store_id, title, note, chosen_bid_id, chosen_on, chosen_by, created_by, created_at FROM service_jobs
        WHERE account_id = ? ORDER BY id`, acc)
        .map((j) => ({ ...j, propostas: all(`SELECT id, provider, phone, amount_cents, days, warranty_months, payment, note, created_by, created_at
          FROM service_bids WHERE job_id = ? ORDER BY id`, j.id) })),
      reajustes_de_preco: all(`SELECT label, pct, rounding, changes, undone_at, undone_by, created_by, created_at FROM price_adjustments
        WHERE account_id = ? ORDER BY id`, acc).map((r) => ({ ...r, changes: JSON.parse(r.changes || '[]') })),
      fechamentos_do_caixa: all(`SELECT store_id, day, opening_cents, cash_sales_cents, withdrawals_cents, expenses_cents, counted_cents, note, closed_by, created_at
        FROM cash_closings WHERE account_id = ? ORDER BY day, store_id`, acc),
      temperaturas: all(`SELECT u.store_id, u.name AS equipamento, u.kind, u.min_temp, u.max_temp, u.retired_on, r.day, r.period, r.temp, r.action, r.read_by
        FROM cold_units u LEFT JOIN cold_readings r ON r.unit_id = u.id WHERE u.account_id = ? ORDER BY u.id, r.day, r.period`, acc),
      fracionados: all('SELECT name, keep, shelf_days, note, archived_at FROM fraction_items WHERE account_id = ? ORDER BY name', acc),
      etiquetas_de_fracionados: all('SELECT store_id, name, keep, made_on, expires_on, copies, made_by FROM fraction_labels WHERE account_id = ? ORDER BY made_on', acc),
      checklist: all(`SELECT i.moment, i.text, i.archived_at, m.store_id, m.day, m.done_by
        FROM checklist_items i LEFT JOIN checklist_marks m ON m.item_id = i.id WHERE i.account_id = ? ORDER BY i.id, m.day`, acc),
      escala: all('SELECT store_id, person, day, starts, ends, off, note FROM staff_shifts WHERE account_id = ? ORDER BY day, person', acc),
      maquininhas: all(`SELECT name, debit_pct, credit_pct, installment_pct, pix_pct, monthly_cents, credit_days, note, archived_at
        FROM card_machines WHERE account_id = ? ORDER BY name`, acc),
      consumo_interno: all('SELECT store_id, name, unit, qty, unit_cents, reason, used_on, note, created_by FROM internal_uses WHERE account_id = ? ORDER BY used_on', acc),
      emprestimos: all(`SELECT store_id, lender, kind, principal_cents, installment_cents, installments, first_due, paid_count, note
        FROM loans WHERE account_id = ? ORDER BY first_due`, acc),
      metas_de_vendas: all('SELECT store_id, month, goal_cents FROM sales_goals WHERE account_id = ? ORDER BY month, store_id', acc),
      retiradas_do_dono: all('SELECT kind, drawn_on, amount_cents, note FROM owner_draws WHERE account_id = ? ORDER BY drawn_on', acc),
      rateios: all('SELECT description, amount_cents, spent_on, method, shares, launched FROM shared_expenses WHERE account_id = ? ORDER BY spent_on', acc),
      cartao_fidelidade: {
        regra: all('SELECT cents_per_point, points_goal, reward FROM loyalty_settings WHERE account_id = ?', acc)[0] || null,
        clientes: all('SELECT id, name, phone, birthday, note, archived_at, created_by, created_at FROM loyalty_customers WHERE account_id = ? ORDER BY id', acc)
          .map((c) => ({ ...c, lancamentos: all('SELECT store_id, kind, points, amount_cents, note, created_by, created_at FROM loyalty_entries WHERE customer_id = ? ORDER BY id', c.id) })),
      },
      adiantamentos: all('SELECT store_id, person, amount_cents, given_on, settled_on, note, created_by FROM staff_advances WHERE account_id = ? ORDER BY given_on', acc),
      comissoes: {
        porcentagens: all('SELECT person, pct FROM commission_rates WHERE account_id = ? ORDER BY person', acc),
        vendas: all('SELECT store_id, person, sold_on, amount_cents, pct, note, created_by FROM commission_sales WHERE account_id = ? ORDER BY sold_on', acc),
      },
      ferias: all('SELECT store_id, person, starts_on, ends_on, note, created_by FROM staff_vacations WHERE account_id = ? ORDER BY starts_on', acc),
      veiculos: all('SELECT id, store_id, name, plate, archived_at FROM vehicles WHERE account_id = ? ORDER BY id', acc)
        .map((v) => ({ ...v, lancamentos: all('SELECT kind, day, odometer, liters, amount_cents, full_tank, note, created_by FROM vehicle_logs WHERE vehicle_id = ? ORDER BY day, id', v.id) })),
      entregas_para_clientes: all(`SELECT store_id, customer, phone, address, items, order_cents, fee_cents, payment, change_for_cents, courier, status, due_on, due_time,
        note, out_at, done_at, created_by, created_at FROM customer_deliveries WHERE account_id = ? ORDER BY due_on, id`, acc),
      orcamentos_para_clientes: all(`SELECT id, store_id, number, customer, phone, valid_until, status, discount_cents, note, decided_at, decided_by, created_by, created_at
        FROM customer_quotes WHERE account_id = ? ORDER BY number`, acc)
        .map((q) => ({ ...q, itens: all('SELECT name, unit, qty, unit_cents FROM customer_quote_items WHERE quote_id = ? ORDER BY id', q.id) })),
      gorjetas: all('SELECT store_id, day, amount_cents, method, shares, note, created_by FROM tip_pools WHERE account_id = ? ORDER BY day', acc)
        .map((p) => ({ ...p, shares: JSON.parse(p.shares || '[]') })),
      uniformes_e_epis: all(`SELECT store_id, person, kind, item, size, qty, given_on, replace_days, returned_on, note, created_by
        FROM gear_deliveries WHERE account_id = ? ORDER BY given_on`, acc),
      pagamento_da_equipe: {
        salarios: all('SELECT person, salary_cents FROM staff_salaries WHERE account_id = ? ORDER BY person', acc),
        fechamentos: all(`SELECT store_id, month, person, salary_cents, commission_cents, tips_cents, advances_cents, extra_cents, net_cents, extra_note, launched, created_by, created_at
          FROM staff_pay_closings WHERE account_id = ? ORDER BY month, person`, acc),
      },
      doacoes: all(`SELECT store_id, institution, name, unit, qty, unit_cents, reason, donated_on, note, created_by FROM donations
        WHERE account_id = ? ORDER BY donated_on, id`, acc),
      verbas_de_fornecedor: all(`SELECT id, store_id, supplier_name, kind, form, promised_cents, agreed_on, due_on, contact, note, canceled_at, created_by
        FROM supplier_funds WHERE account_id = ? ORDER BY agreed_on, id`, acc)
        .map((f) => ({ ...f, recebimentos: all('SELECT amount_cents, received_on, note, created_by FROM supplier_fund_receipts WHERE fund_id = ? ORDER BY id', f.id) })),
      rendimento: all(`SELECT store_id, name, unit, bought_qty, bought_cents, usable_qty, byproduct_cents, tested_on, note, created_by FROM yield_tests
        WHERE account_id = ? ORDER BY tested_on, id`, acc),
      transferencias_entre_lojas: all(`SELECT id, from_store_id, to_store_id, status, sent_on, received_on, note, created_by, received_by FROM store_transfers
        WHERE account_id = ? ORDER BY sent_on, id`, acc)
        .map((t) => ({ ...t, itens: all('SELECT name, unit, qty, unit_cents, received_qty FROM store_transfer_items WHERE transfer_id = ? ORDER BY id', t.id) })),
      faturamento: {
        empresa: all('SELECT regime, anexo, opened_month FROM simples_settings WHERE account_id = ?', acc)[0] || null,
        meses: all('SELECT month, amount_cents, updated_by FROM revenue_months WHERE account_id = ? ORDER BY month', acc),
      },
      provisoes: {
        contratacoes: all('SELECT person, hired_on FROM staff_hires WHERE account_id = ? ORDER BY person', acc),
        guardado: all('SELECT deposited_on, amount_cents, note, created_by FROM provision_deposits WHERE account_id = ? ORDER BY deposited_on, id', acc),
      },
      banco_de_horas: all('SELECT store_id, person, day, kind, minutes, note, created_by FROM hour_bank WHERE account_id = ? ORDER BY day, id', acc),
      relogios_de_luz: all('SELECT id, store_id, name, tariff, archived_at FROM energy_meters WHERE account_id = ? ORDER BY id', acc)
        .map((m) => ({ ...m, leituras: all('SELECT day, reading, created_by FROM energy_readings WHERE meter_id = ? ORDER BY day', m.id) })),
      seguros: all(`SELECT id, store_id, insurer, kind, policy_number, coverage_cents, premium_cents, installments, starts_on, ends_on, broker, broker_phone, note,
        archived_at, renewed_from, created_by FROM insurance_policies WHERE account_id = ? ORDER BY starts_on, id`, acc)
        .map((p) => ({ ...p, sinistros: all('SELECT happened_on, description, claimed_cents, status, paid_cents, closed_on, created_by FROM insurance_claims WHERE policy_id = ? ORDER BY id', p.id) })),
      chaves: all('SELECT id, store_id, label, copies, note, archived_at FROM store_keys WHERE account_id = ? ORDER BY id', acc)
        .map((k) => ({ ...k, entregas: all('SELECT person, given_on, returned_on, note, created_by, returned_by FROM key_holders WHERE key_id = ? ORDER BY id', k.id) })),
      vendas_no_cartao: all(`SELECT store_id, machine_name, sold_on, kind, gross_cents, installments, fee_pct, days, net_cents, last_on, received_cents, received_on, note, created_by
        FROM card_sales WHERE account_id = ? ORDER BY sold_on, id`, acc),
      // Fotos e PDFs não vão no arquivo (ficam grandes demais): só a lista do que foi guardado.
      fotos_e_comprovantes: all('SELECT store_id, kind, ref_id, caption, mime, size, created_by, created_at FROM attachments WHERE account_id = ? ORDER BY id', acc),
      catalogo: (() => {
        const c = all('SELECT id, store_id, title, whatsapp, note, take_orders, enabled, created_at FROM catalogs WHERE account_id = ?', acc)[0];
        return c ? { ...c, produtos: all('SELECT product_id FROM catalog_items WHERE catalog_id = ?', c.id).map((x) => x.product_id),
          pedidos: all('SELECT customer, phone, note, total_cents, lines, created_at FROM catalog_orders WHERE catalog_id = ? ORDER BY id', c.id) } : null;
      })(),
      recalls: all('SELECT id, product_id, product_name, lot_code, source, announced_on, reason, closed_at, created_by FROM recalls WHERE account_id = ? ORDER BY id', acc)
        .map((r) => ({ ...r, providencias: all('SELECT lot_id, action, qty, note, created_by, created_at FROM recall_actions WHERE recall_id = ? ORDER BY id', r.id) })),
      reciclagem: all('SELECT store_id, sold_on, material, qty, unit_cents, total_cents, buyer, document, note, created_by FROM recycling WHERE account_id = ? ORDER BY sold_on, id', acc),
      cheques_recebidos: all(`SELECT store_id, customer, phone, bank, number, amount_cents, received_on, good_on, status, status_on, return_reason, passed_to, note, created_by
        FROM received_cheques WHERE account_id = ? ORDER BY received_on, id`, acc),
      // As chaves de conexão saem sem o código (só o começo dele).
      chaves_de_conexao: all('SELECT store_id, name, prefix, scopes, calls, last_used_at, revoked_at, created_by, created_at FROM api_keys WHERE account_id = ? ORDER BY id', acc),
      convenios: all('SELECT id, store_id, name, doc, contact, phone, due_days, discount_pct, note, archived_at, created_by FROM company_accounts WHERE account_id = ? ORDER BY id', acc)
        .map((c) => ({
          ...c,
          pessoas: all('SELECT id, person, badge, limit_cents, archived_at FROM company_members WHERE company_id = ? ORDER BY id', c.id),
          compras: all('SELECT member_id, closing_id, bought_on, amount_cents, note, created_by FROM company_purchases WHERE company_id = ? ORDER BY bought_on, id', c.id),
          fechamentos: all('SELECT id, period_start, period_end, total_cents, discount_cents, due_on, paid_on, paid_cents, created_by FROM company_closings WHERE company_id = ? ORDER BY id', c.id),
        })),
      cartoes_da_loja: all('SELECT id, store_id, name, last4, closing_day, due_day, limit_cents, archived_at, created_by FROM store_cards WHERE account_id = ? ORDER BY id', acc)
        .map((c) => ({
          ...c,
          compras: all('SELECT bought_on, description, supplier_name, amount_cents, installments, category, created_by FROM store_card_purchases WHERE card_id = ? ORDER BY bought_on, id', c.id),
          faturas_lancadas: all('SELECT month, payable_id, amount_cents, launched_by, launched_at FROM store_card_invoices WHERE card_id = ? ORDER BY month', c.id),
        })),
      contratos: all(`SELECT id, store_id, title, party, kind, monthly_cents, starts_on, ends_on, auto_renew, notice_days, adjust_month, adjust_index, penalty, note, archived_at, created_by
        FROM store_contracts WHERE account_id = ? ORDER BY id`, acc)
        .map((c) => ({ ...c, historico: all('SELECT kind, day, old_cents, new_cents, old_end, new_end, note, created_by FROM contract_events WHERE contract_id = ? ORDER BY id', c.id) })),
      obras: all('SELECT id, store_id, title, budget_cents, starts_on, target_on, done_on, note, archived_at, created_by FROM store_projects WHERE account_id = ? ORDER BY id', acc)
        .map((p) => ({
          ...p,
          etapas: all('SELECT stage, budget_cents FROM project_budgets WHERE project_id = ? ORDER BY stage', p.id),
          gastos: all('SELECT stage, description, supplier_name, amount_cents, spent_on, paid, created_by FROM project_costs WHERE project_id = ? ORDER BY spent_on, id', p.id),
        })),
      treinamentos: all('SELECT store_id, person, course, provider, done_on, valid_months, expires_on, hours, note, created_by FROM trainings WHERE account_id = ? ORDER BY done_on, id', acc),
      faltas_e_atrasos: all('SELECT store_id, person, day, kind, minutes, justified, note, created_by FROM staff_absences WHERE account_id = ? ORDER BY day, id', acc),
      mural: all('SELECT id, store_id, title, body, pinned, expires_on, archived_at, created_by, created_at FROM notices WHERE account_id = ? ORDER BY id', acc)
        .map((n) => ({ ...n, lido_por: all('SELECT user_id, read_at FROM notice_reads WHERE notice_id = ? ORDER BY read_at', n.id) })),
      // A pesquisa sai sem o link (o código dele) e sem o resumo do IP de quem respondeu.
      pesquisa: (() => {
        const s = all('SELECT id, store_id, title, question, enabled, created_at FROM surveys WHERE account_id = ?', acc)[0];
        return s ? { ...s, respostas: all('SELECT score, comment, contact, answered_on, hidden_at FROM survey_answers WHERE survey_id = ? ORDER BY id', s.id) } : null;
      })(),
      recibos: all(`SELECT store_id, number, payee, payee_doc, amount_cents, description, paid_on, method, city, canceled_at, canceled_by, created_by
        FROM payment_receipts WHERE account_id = ? ORDER BY number`, acc),
      obrigacoes: all('SELECT id, name, kind, frequency, due_day, due_month, shift, note, archived_at, created_by FROM obligations WHERE account_id = ? ORDER BY id', acc)
        .map((o) => ({ ...o, feitos: all('SELECT period, done_on, amount_cents, note, created_by FROM obligation_done WHERE obligation_id = ? ORDER BY period', o.id) })),
      achados_e_perdidos: all(`SELECT store_id, found_on, description, place, found_by, kept_where, returned_on, returned_to, outcome, outcome_on, note, created_by
        FROM lost_items WHERE account_id = ? ORDER BY found_on, id`, acc),
      sorteios: all('SELECT id, store_id, title, prize, rules, per_coupon_cents, starts_on, draw_on, finished_at, archived_at, created_by FROM raffles WHERE account_id = ? ORDER BY id', acc)
        .map((r) => ({
          ...r,
          participantes: all('SELECT id, customer, phone, purchase_cents, coupons, entered_on, canceled_at, created_by FROM raffle_entries WHERE raffle_id = ? ORDER BY id', r.id),
          sorteios_feitos: all('SELECT entry_id, number, total, status, drawn_by, drawn_at FROM raffle_draws WHERE raffle_id = ? ORDER BY id', r.id),
        })),
      reunioes: all('SELECT id, store_id, title, held_on, attendees, agenda, minutes, archived_at, created_by FROM meetings WHERE account_id = ? ORDER BY held_on, id', acc)
        .map((m) => ({ ...m, tarefas: all('SELECT what, who, due_on, done_on, done_by FROM meeting_tasks WHERE meeting_id = ? ORDER BY id', m.id) })),
      vagas: all('SELECT id, store_id, title, kind, salary_cents, hours, description, opened_on, closed_on, created_by FROM job_openings WHERE account_id = ? ORDER BY id', acc)
        .map((j) => ({ ...j, candidatos: all('SELECT name, phone, source, stage, interview_on, rating, note, created_at FROM candidates WHERE opening_id = ? ORDER BY id', j.id) })),
      // As ideias sem nome saem sem quem mandou.
      ideias: all('SELECT id, store_id, title, body, anonymous, author_name, status, answer, answered_by, created_at FROM ideas WHERE account_id = ? ORDER BY id', acc)
        .map((i) => ({ ...i, votos: all('SELECT COUNT(*) AS c FROM idea_votes WHERE idea_id = ?', i.id)[0].c })),
      procedimentos: all('SELECT id, store_id, title, area, steps, version, updated_by, updated_at, archived_at, created_by FROM procedures WHERE account_id = ? ORDER BY id', acc)
        .map((p) => ({ ...p, leituras: all('SELECT user_id, version, read_at FROM procedure_reads WHERE procedure_id = ? ORDER BY read_at', p.id) })),
      vale_transporte_e_refeicao: all(`SELECT store_id, person, salary_cents, fare_cents, trips_per_day, vt_opt_out, meal_day_cents, meal_discount_pct, saturdays, note, archived_at, created_by
        FROM staff_benefits WHERE account_id = ? ORDER BY id`, acc),
      advertencias_e_elogios: all('SELECT store_id, person, day, kind, days, reason, witness, created_by FROM staff_notes WHERE account_id = ? ORDER BY day, id', acc),
      exames_ocupacionais: all('SELECT store_id, person, kind, done_on, valid_months, expires_on, result, clinic, note, created_by FROM health_exams WHERE account_id = ? ORDER BY done_on, id', acc),
      reembolsos: all(`SELECT store_id, person, spent_on, description, amount_cents, status, decided_by, decided_at, refuse_reason, paid_on, paid_method, created_by
        FROM reimbursements WHERE account_id = ? ORDER BY spent_on, id`, acc),
      atividade: all('SELECT created_at, user_name, store_id, quote_id, action, detail FROM activity WHERE account_id = ? ORDER BY id DESC LIMIT 5000', acc),
    };
    logActivity(db, { user: req.user, accountId: acc, storeId: null, action: 'dados_exportados' });
    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="cota-facil-dados-${today()}.json"`,
      'Cache-Control': 'no-store',
    });
    res.send(JSON.stringify(data, null, 2));
  });

  return { suggestionsFor, commentsOf, budgetForQuote, deliveryCount, agenda };
}

module.exports = { registerGestao };
