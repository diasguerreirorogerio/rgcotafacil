'use strict';

// Nona rodada: regras de compra (mínimo de propostas e motivo fora do menor preço), compras acima do menor preço, preço combinado
// com fornecedor, validade mínima no recebimento, pesquisa de preço da concorrência, vendas do dia, fluxo de caixa, compras sobre
// vendas e documentos do fornecedor.

const { minOffersCheck, aboveLowestLines, aboveLowestReport } = require('./core/rules');
const { dailyAverage, cashFlowWeeks, purchasesVsSales } = require('./core/cashflow');
const {
  agreementValid, agreementRows, agreementText, competitorSummary, shortShelfLots, shelfText, docStatus,
} = require('./core/market');
const { monthsToPost, dueDayIn } = require('./core/fixedbills');
const { itemKey } = require('./core/history');
const { byMonth } = require('./core/reports');
const { historyRows } = require('./history');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay, spMonth, shiftMonth, spMonthRange, sqlToDate } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { listProducts } = require('./products');
const views = require('./views/controle');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const WEEKS = 8;

function registerControle(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, shopName } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode fazer isso.'));
  const ownerOnly = (req, res, next) => (req.user.owner_id ? forbidden(req, res, 'Só o dono da conta pode fazer isso.') : next());
  const accountActivity = (req, action, detail) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action, detail });
  const activeSuppliers = (accountId) => db.prepare('SELECT id, name, phone FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(accountId);
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId);
  const account = (accountId) => db.prepare('SELECT min_offers, reason_above_lowest, cash_balance_cents, cash_balance_on FROM users WHERE id = ?').get(accountId) || {};
  const payWhere = (user) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(user.storeIds)}))`;
  const pastDay = (raw) => { const d = String(raw || '').trim() || today(); return isDay(d) && d <= today() ? d : null; };

  // ---------- 1 e 2. Regras de compra ----------

  const RULES_OK = { 1: 'Regras de compra salvas. Elas valem nos próximos pedidos.' };

  app.get('/regras-compra', needLogin, (req, res) => {
    send(res, {
      title: 'Regras de compra', user: req.user,
      body: views.rulesPage({ rules: account(req.user.account_id), canEdit: !req.user.owner_id, saved: RULES_OK[req.query.ok] || null }),
    });
  });

  app.post('/regras-compra', needLogin, ownerOnly, (req, res) => {
    const n = Number(req.body.min_offers);
    const min = Number.isInteger(n) && n >= 2 && n <= 5 ? n : null;
    const reason = req.body.reason === 'on' ? 1 : 0;
    db.prepare('UPDATE users SET min_offers = ?, reason_above_lowest = ? WHERE id = ?').run(min, reason, req.user.account_id);
    accountActivity(req, 'regras_compra', `${min ? `mínimo de ${min} propostas` : 'sem mínimo de propostas'}, ${reason ? 'com' : 'sem'} motivo fora do menor preço`);
    res.redirect(303, '/regras-compra?ok=1');
  });

  /**
   * O que as regras pedem para mandar o pedido de um fornecedor: null quando nada; senão
   * { few: { have, need } | null, above: [...], block (quem compra não pode mandar), needNote (precisa escrever o motivo) }.
   */
  const sendGate = (req, g, cmp) => {
    const { quote, offers } = req.data;
    const rules = account(req.user.account_id);
    if (!rules.min_offers && !rules.reason_above_lowest) return null;
    const few = quote.direct ? null : minOffersCheck(offers.length, rules.min_offers);
    const above = rules.reason_above_lowest && !quote.direct ? aboveLowestLines(g, cmp.perItem, offers) : [];
    if (!few && !above.length) return null;
    return { few, above, block: !!few && !req.user.perms.approve, needNote: true };
  };

  /** Para a tela de pedidos: o aviso e o campo do motivo de cada rascunho. */
  const gateFor = (req, cmp) => (g) => {
    const gate = sendGate(req, g, cmp);
    if (!gate) return null;
    return { block: gate.block, box: views.gateBox(gate, { canApprove: !!req.user.perms.approve }), field: gate.block ? '' : views.reasonField(g.offer.id) };
  };

  // ---------- 3. Compras acima do menor preço ----------

  app.get('/acima-do-menor', needLogin, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const from = addDays(today(), -Math.round(months * 30.4));
    const ids = u.storeIds;
    const orders = ids.length ? db.prepare(`SELECT o.id, o.quote_id, o.invite_id, o.sent_at, o.sent_by, o.rule_note, q.title, s.name AS supplier
      FROM orders o JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) AND q.direct = 0 AND o.sent_at >= ? ORDER BY o.sent_at`).all(u.account_id, ...ids, `${from} 03:00:00`) : [];
    const lines = orders.length ? db.prepare(`SELECT l.order_id, l.item_id, l.name, l.unit, l.qty, l.price_cents,
        (SELECT MIN(p.price_cents) FROM prices p JOIN invites i ON i.id = p.invite_id WHERE p.item_id = l.item_id AND i.responded_at IS NOT NULL) AS min_cents
      FROM order_lines l WHERE l.order_id IN (${inList(orders.map((o) => o.id))})`).all(...orders.map((o) => o.id)) : [];
    const report = aboveLowestReport(orders.map((o) => ({ ...o, lines: lines.filter((l) => l.order_id === o.id) })));
    send(res, { title: 'Compras acima do menor preço', user: u, body: views.aboveLowestPage({ months, report, canSeeAll: !u.storeFilter }) });
  });

  // ---------- 4. Preço combinado com fornecedor ----------

  const agreementsOf = (accountId) => db.prepare(`SELECT a.*, s.name AS supplier FROM price_agreements a JOIN suppliers s ON s.id = a.supplier_id
    WHERE a.account_id = ? ORDER BY s.name, a.name`).all(accountId);
  const validAgreements = (accountId) => agreementsOf(accountId).filter((a) => agreementValid(a, today()));

  app.get('/acordos', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const day = today();
    const groups = [];
    for (const a of agreementsOf(acc)) {
      let g = groups.find((x) => x.supplier_id === a.supplier_id);
      if (!g) { g = { supplier_id: a.supplier_id, supplier: a.supplier, items: [] }; groups.push(g); }
      g.items.push({ ...a, expired: !agreementValid(a, day) });
    }
    send(res, {
      title: 'Preço combinado', user: req.user,
      body: views.agreementsPage({
        groups, suppliers: activeSuppliers(acc), products: activeProducts(acc), today: day, canEdit: !!req.user.perms.edit, preset: Number(req.query.f) || null,
        saved: { salvo: 'Preço combinado salvo. A comparação avisa quando esse fornecedor cotar acima dele.', apagado: 'Preço combinado apagado.' }[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o fornecedor e o produto, e informe um preço maior que zero. A data, se tiver, não pode ser no passado.' : null,
      }),
    });
  });

  app.post('/acordos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), acc);
    const p = productOf(acc, req.body.product_id);
    const price = parseMoney(req.body.price);
    const until = String(req.body.valid_until || '').trim();
    if (!s || !p || !(price > 0) || (until && (!isDay(until) || until < today()))) return res.redirect(303, '/acordos?erro=1');
    db.prepare(`INSERT INTO price_agreements (account_id, supplier_id, item_key, name, unit, price_cents, valid_until, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, supplier_id, item_key) DO UPDATE SET price_cents = excluded.price_cents, valid_until = excluded.valid_until,
        note = excluded.note, name = excluded.name, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(acc, s.id, p.item_key, p.name, p.unit, price, until || null, clean(req.body.note, 120), req.user.name);
    accountActivity(req, 'preco_combinado', `${s.name}: ${p.name} a ${R(price)}`);
    res.redirect(303, '/acordos?ok=salvo');
  });

  app.post('/acordos/:aid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const a = db.prepare('SELECT * FROM price_agreements WHERE id = ? AND account_id = ?').get(Number(req.params.aid), req.user.account_id);
    if (!a) return notFound(req, res);
    db.prepare('DELETE FROM price_agreements WHERE id = ?').run(a.id);
    accountActivity(req, 'preco_combinado_apagado', a.name);
    res.redirect(303, '/acordos?ok=apagado');
  });

  /** Preços combinados válidos com um fornecedor: Map(item_key -> centavos). Usado no pedido direto. */
  const agreedPrices = (accountId, supplierId) => new Map(validAgreements(accountId).filter((a) => a.supplier_id === supplierId)
    .map((a) => [a.item_key, a.price_cents]));

  const agreementCard = (req, cmp) => {
    const { quote, offers } = req.data;
    const list = validAgreements(req.user.account_id);
    if (!list.length || !offers.length) return '';
    const rows = agreementRows(cmp.perItem, offers, list, (it) => itemKey(it.name, it.unit));
    const shop = shopName(req.user, quote);
    const groups = [];
    for (const r of rows.filter((x) => x.status === 'acima')) {
      let g = groups.find((x) => x.offer.id === r.offer.id);
      if (!g) { g = { offer: r.offer, rows: [] }; groups.push(g); }
      g.rows.push(r);
    }
    for (const g of groups) g.text = agreementText({ shop, supplierName: g.offer.name, rows: g.rows });
    return views.agreementCard({ rows, groups, canEdit: !!req.user.perms.edit });
  };

  // ---------- 5. Validade mínima no recebimento ----------

  app.get('/produtos/validade-minima', needLogin, (req, res) => {
    const n = Number(req.query.n) || 0;
    send(res, {
      title: 'Validade mínima', user: req.user,
      body: views.shelfPage({
        products: activeProducts(req.user.account_id), canEdit: !!req.user.perms.edit,
        saved: req.query.ok ? `Validades mínimas salvas${n ? ` (${n} ${n === 1 ? 'mudança' : 'mudanças'})` : ''}.` : null,
      }),
    });
  });

  app.post('/produtos/validade-minima', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const input = req.body.dias && typeof req.body.dias === 'object' ? req.body.dias : {};
    const products = db.prepare('SELECT id, min_shelf_days FROM products WHERE account_id = ?').all(acc);
    const up = db.prepare('UPDATE products SET min_shelf_days = ? WHERE id = ?');
    let n = 0;
    db.transaction(() => {
      for (const p of products) {
        if (!(`p${p.id}` in input)) continue;
        const raw = String(input[`p${p.id}`] || '').trim();
        const d = Number(raw);
        const next = raw && Number.isInteger(d) && d > 0 && d <= 3650 ? d : null;
        if (next !== p.min_shelf_days) { up.run(next, p.id); n++; }
      }
    })();
    if (n) accountActivity(req, 'validade_minima', `${n} ${n === 1 ? 'produto' : 'produtos'}`);
    res.redirect(303, `/produtos/validade-minima?ok=1&n=${n}`);
  });

  const minShelfMap = (accountId) => new Map(db.prepare('SELECT item_key, min_shelf_days FROM products WHERE account_id = ? AND min_shelf_days > 0')
    .all(accountId).map((p) => [p.item_key, p.min_shelf_days]));

  /** Itens do link do fornecedor com a validade mínima pedida (min_shelf_days). */
  const withMinShelf = (accountId, items) => {
    const map = minShelfMap(accountId);
    if (!map.size) return items;
    return items.map((it) => ({ ...it, min_shelf_days: map.get(itemKey(it.name, it.unit)) || null }));
  };

  /** No pedido entregue ou conferido: lotes que chegaram com validade menor que a pedida. */
  const orderExtra = (req) => {
    const map = minShelfMap(req.user.account_id);
    return (o, g) => {
      if (!o || !map.size) return '';
      const lots = db.prepare('SELECT item_key, name, expires_on, created_at FROM product_lots WHERE order_id = ? ORDER BY expires_on, id').all(o.id)
        .map((l) => ({ ...l, received_on: o.delivered_at ? spDay(sqlToDate(o.delivered_at)) : spDay(sqlToDate(l.created_at)) }));
      const short = shortShelfLots(lots, map);
      if (!short.length) return '';
      const text = shelfText({ shop: shopName(req.user, req.data.quote), supplierName: g.offer.name, lots: short });
      return views.shortShelfBox({ lots: short, text, phone: g.offer.phone });
    };
  };

  // ---------- 6. Pesquisa de preço da concorrência ----------

  app.get('/concorrencia', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const entries = db.prepare('SELECT * FROM competitor_prices WHERE account_id = ? ORDER BY day, id').all(acc);
    const products = activeProducts(acc);
    const byKey = new Map(listProducts(db, acc, 5000).map((p) => [p.item_key, p]));
    send(res, {
      title: 'Preço da concorrência', user: req.user,
      body: views.competitionPage({
        rows: competitorSummary(entries, byKey, today()), recent: [...entries].reverse().slice(0, 30), products,
        competitors: [...new Set(entries.map((e) => e.competitor))].sort((a, b) => a.localeCompare(b, 'pt-BR')),
        today: today(), me: req.user, canEdit: !!req.user.perms.edit, canDeleteAll: !!req.user.perms.approve,
        saved: { salvo: 'Preço anotado.', apagado: 'Anotação apagada.' }[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o produto, escreva o concorrente e um preço maior que zero. O dia não pode ser no futuro.' : null,
      }),
    });
  });

  app.post('/concorrencia', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const p = productOf(acc, req.body.product_id);
    const competitor = clean(req.body.competitor, 60);
    const price = parseMoney(req.body.price);
    const day = pastDay(req.body.day);
    if (!p || !competitor || !(price > 0) || !day) return res.redirect(303, '/concorrencia?erro=1');
    db.prepare(`INSERT INTO competitor_prices (account_id, item_key, name, unit, competitor, price_cents, day, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(acc, p.item_key, p.name, p.unit, competitor, price, day, req.user.name);
    accountActivity(req, 'concorrencia_anotada', `${p.name}: ${competitor} a ${R(price)}`);
    res.redirect(303, '/concorrencia?ok=salvo');
  });

  app.post('/concorrencia/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const e = db.prepare('SELECT * FROM competitor_prices WHERE id = ? AND account_id = ?').get(Number(req.params.cid), req.user.account_id);
    if (!e) return notFound(req, res);
    if (!req.user.perms.approve && e.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga esta anotação.');
    db.prepare('DELETE FROM competitor_prices WHERE id = ?').run(e.id);
    res.redirect(303, '/concorrencia?ok=apagado');
  });

  // ---------- 7. Vendas do dia ----------

  const salesOf = (user, from = null) => (user.storeIds.length ? db.prepare(`SELECT d.*, st.name AS store_name FROM daily_sales d JOIN stores st ON st.id = d.store_id
    WHERE d.account_id = ? AND d.store_id IN (${inList(user.storeIds)})${from ? ' AND d.day >= ?' : ''} ORDER BY d.day DESC, st.name`)
    .all(user.account_id, ...user.storeIds, ...(from ? [from] : [])) : []);

  app.get('/vendas', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const all = salesOf(u, addDays(day, -400));
    const month = spMonth(cfg.now());
    const months = [month, shiftMonth(month, -1)].map((m) => {
      const rows = all.filter((d) => d.day.startsWith(m));
      return { month: m, total: rows.reduce((a, d) => a + d.amount_cents, 0), days: new Set(rows.map((d) => d.day)).size };
    });
    send(res, {
      title: 'Vendas do dia', user: u,
      body: views.salesPage({
        store: u.store, stores: u.allStores, days: all.slice(0, 60), months, avg: dailyAverage(all, day), today: day, me: u,
        canEdit: !!u.perms.edit, canDeleteAll: !!u.perms.approve,
        saved: { salvo: 'Vendas do dia salvas.', apagado: 'Vendas do dia apagadas.' }[req.query.ok] || null,
        error: req.query.erro ? 'Informe o dia (até hoje) e o total vendido, como 1.250,00.' : null,
      }),
    });
  });

  app.post('/vendas', needLogin, needEdit, (req, res) => {
    if (!req.user.store) return res.redirect(303, '/vendas');
    const day = pastDay(req.body.day);
    const raw = String(req.body.amount || '').trim();
    const amount = raw === '0' || raw === '0,00' ? 0 : parseMoney(raw);
    if (!day || amount == null || amount < 0 || amount > 1e12) return res.redirect(303, '/vendas?erro=1');
    db.prepare(`INSERT INTO daily_sales (account_id, store_id, day, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (store_id, day) DO UPDATE SET amount_cents = excluded.amount_cents, note = excluded.note, created_by = excluded.created_by,
        updated_at = datetime('now')`).run(req.user.account_id, req.user.store.id, day, amount, clean(req.body.note, 120), req.user.name);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: req.user.store.id, action: 'vendas_anotadas', detail: `${day.split('-').reverse().join('/')}: ${R(amount)}` });
    res.redirect(303, '/vendas?ok=salvo');
  });

  app.post('/vendas/:sid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const d = db.prepare('SELECT * FROM daily_sales WHERE id = ? AND account_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!d || !req.user.storeIds.includes(d.store_id)) return notFound(req, res);
    if (!req.user.perms.approve && d.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga as vendas do dia.');
    db.prepare('DELETE FROM daily_sales WHERE id = ?').run(d.id);
    res.redirect(303, '/vendas?ok=apagado');
  });

  // ---------- 8. Fluxo de caixa ----------

  /** Contas fixas que ainda vão entrar em A pagar nas próximas semanas (o mês ainda não lançado de cada uma). */
  const futureFixed = (user, day) => {
    const bills = db.prepare(`SELECT * FROM fixed_bills WHERE account_id = ? AND active = 1
      AND (store_id IS NULL OR store_id IN (${inList(user.storeIds)}))`).all(user.account_id, ...user.storeIds);
    const end = addDays(day, WEEKS * 7 - 1);
    const out = [];
    for (const b of bills) {
      for (const m of monthsToPost(b, day, WEEKS * 7)) {
        const due = dueDayIn(m, b.day);
        if (due <= end) out.push({ due_on: due < day ? day : due, amount_cents: b.amount_cents });
      }
    }
    return out;
  };

  app.get('/fluxo-caixa', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    if (hooks.runFixedBills) hooks.runFixedBills(u.account_id);
    const open = u.storeIds.length ? db.prepare(`SELECT p.due_on, p.amount_cents FROM payables p WHERE ${payWhere(u)} AND p.paid_at IS NULL`)
      .all(u.account_id, ...u.storeIds) : [];
    const fixed = futureFixed(u, day);
    const avg = dailyAverage(salesOf(u, addDays(day, -40)), day);
    const acc = account(u.account_id);
    const flow = cashFlowWeeks({ today: day, weeks: WEEKS, dailyAvg: avg.avg, bills: [...open, ...fixed], balance: acc.cash_balance_cents ?? null });
    send(res, {
      title: 'Fluxo de caixa', user: u,
      body: views.cashFlowPage({
        flow, avg, balance: acc.cash_balance_cents ?? null, balanceOn: acc.cash_balance_on, today: day, canEdit: !!u.perms.approve, fixedCount: fixed.length,
        saved: req.query.ok ? 'Saldo salvo.' : null, error: req.query.erro ? 'Confira o saldo: use um valor como 3.500,00, ou deixe vazio para tirar.' : null,
      }),
    });
  });

  app.post('/fluxo-caixa/saldo', needLogin, needApprove, (req, res) => {
    const raw = String(req.body.balance || '').trim();
    const negative = raw.startsWith('-');
    const cents = raw === '' ? null : (raw.replace(/^-/, '').trim().match(/^0+(,0+)?$/) ? 0 : parseMoney(raw.replace(/^-/, '')));
    if (raw !== '' && cents == null) return res.redirect(303, '/fluxo-caixa?erro=1');
    const value = cents == null ? null : (negative ? -cents : cents);
    db.prepare('UPDATE users SET cash_balance_cents = ?, cash_balance_on = ? WHERE id = ?').run(value, value == null ? null : today(), req.user.account_id);
    accountActivity(req, 'saldo_caixa', value == null ? 'tirou o saldo' : R(value));
    res.redirect(303, '/fluxo-caixa?ok=1');
  });

  // ---------- 9. Compras sobre vendas ----------

  app.get('/compras-vendas', needLogin, (req, res) => {
    const u = req.user;
    const span = Number(req.query.meses) === 12 ? 12 : 6;
    const current = spMonth(cfg.now());
    const months = [];
    for (let i = span - 1; i >= 0; i--) months.push(shiftMonth(current, -i));
    const [from] = spMonthRange(months[0]);
    const [, to] = spMonthRange(current);
    const rows = historyRows(db, u.account_id, null, u.storeIds).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
    const purchases = new Map(byMonth(rows, months).map((m) => [m.month, m.total]));
    const sales = salesOf(u, `${months[0]}-01`);
    send(res, { title: 'Compras sobre vendas', user: u, body: views.purchasesSalesPage({ months: span, rows: purchasesVsSales(months, purchases, sales) }) });
  });

  // ---------- 10. Documentos do fornecedor ----------

  const docsOf = (accountId, supplierId = null) => db.prepare(`SELECT d.*, s.name AS supplier FROM supplier_docs d JOIN suppliers s ON s.id = d.supplier_id
    WHERE d.account_id = ?${supplierId ? ' AND d.supplier_id = ?' : ''} ORDER BY d.valid_until IS NULL, d.valid_until, s.name, d.name`)
    .all(...(supplierId ? [accountId, supplierId] : [accountId])).map((d) => ({ ...d, status: docStatus(d, today()) }));

  app.post('/fornecedores/:id(\\d+)/documentos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.id), acc);
    if (!s) return notFound(req, res);
    const name = clean(req.body.name, 80);
    const until = String(req.body.valid_until || '').trim();
    if (!name || (until && !isDay(until))) return res.redirect(303, `/fornecedores/${s.id}?erro=documento#documentos`);
    db.prepare('INSERT INTO supplier_docs (account_id, supplier_id, name, valid_until, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(acc, s.id, name, until || null, clean(req.body.note, 120), req.user.name);
    accountActivity(req, 'documento_fornecedor', `${s.name}: ${name}`);
    res.redirect(303, `/fornecedores/${s.id}#documentos`);
  });

  app.post('/documentos/:did(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const d = db.prepare('SELECT * FROM supplier_docs WHERE id = ? AND account_id = ?').get(Number(req.params.did), req.user.account_id);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM supplier_docs WHERE id = ?').run(d.id);
    accountActivity(req, 'documento_apagado', d.name);
    res.redirect(303, `/fornecedores/${d.supplier_id}#documentos`);
  });

  app.get('/documentos-fornecedores', needLogin, (req, res) => {
    send(res, { title: 'Documentos dos fornecedores', user: req.user, body: views.docsPage({ docs: docsOf(req.user.account_id), saved: null }) });
  });

  const expiringDocs = (user) => docsOf(user.account_id).filter((d) => d.status === 'vencido' || d.status === 'vence').length;

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
    views.supplierDocs({ supplier: s, docs: docsOf(req.user.account_id, s.id), canEdit: !!req.user.perms.edit, today: today() })];

  const todayLinks = (u) => [{ label: 'Documentos de fornecedores vencidos ou vencendo em 30 dias', href: '/documentos-fornecedores', n: expiringDocs(u) }];

  return { sendGate, gateFor, agreementCard, agreedPrices, withMinShelf, orderExtra, supplierExtra, todayLinks };
}

module.exports = { registerControle };
