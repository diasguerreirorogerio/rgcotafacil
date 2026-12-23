'use strict';

// Sexta rodada: cotações arquivadas, contas fixas do mês, dia e forma do pagamento, validade dos produtos recebidos,
// limite de crédito e dia de pedido do fornecedor, grupos de fornecedores, cotar o que faltou na entrega,
// desempenho dos fornecedores nas cotações e importar produtos de uma planilha.

const { currentNames } = require('./juntar');
const { newToken } = require('./auth');
const { lastPaidFor } = require('./history');
const { itemKey } = require('./core/history');
const { dueDayIn, monthsToPost } = require('./core/fixedbills');
const { groupLots } = require('./core/lots');
const { cleanDays, daysOf, weekPlan } = require('./core/orderdays');
const { parseProductSheet } = require('./core/sheet');
const { supplierPerformance } = require('./core/performance');
const { nextBusinessDay } = require('./core/businessdays');
const { holidaysOf } = require('./holidays');
const { addDays, isDay } = require('./core/payterms');
const { parseMoney, parseQty, lineTotal, formatBRL: R } = require('./core/money');
const { spDay, spMonth, shiftMonth, isMonth, toSqlUtc } = require('./core/dates');
const { supplierKey } = require('./compras');
const { freightFor } = require('./core/split');
const views = require('./views/operacao');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const DAY_MS = 24 * 60 * 60 * 1000;
const ARCHIVE_AFTER_DAYS = 60;
const MAX_GROUPS = 30;
const MAX_FIXED = 60;
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');

function registerOperacao(app, ctx) {
  const {
    db, cfg, send, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode mudar isso.'));
  const storeOf = (req) => (req.user.store ? req.user.store.id : null);
  const inStores = (col, user) => `(${col} IS NULL OR ${col} IN (${inList(user.storeIds)}))`;
  const businessDaysOn = (accountId) => !!(db.prepare('SELECT business_days FROM users WHERE id = ?').get(accountId) || {}).business_days;

  // ---------- 1. Arquivar cotações ----------

  app.post('/cotacoes/arquivar-antigas', needLogin, needEdit, (req, res) => {
    if (!req.user.store) return res.redirect(303, '/cotacoes');
    const limit = toSqlUtc(new Date(cfg.now().getTime() - ARCHIVE_AFTER_DAYS * DAY_MS));
    const r = db.prepare(`UPDATE quotes SET archived_at = ? WHERE user_id = ? AND store_id = ? AND status = 'encerrada'
      AND archived_at IS NULL AND COALESCE(closed_at, created_at) < ?`).run(toSqlUtc(cfg.now()), req.user.account_id, req.user.store.id, limit);
    if (r.changes) log(req, 'cotacoes_arquivadas', { quoteId: null, detail: `${r.changes} ${r.changes === 1 ? 'cotação' : 'cotações'}` });
    res.redirect(303, `/cotacoes?ok=arquivadas&n=${r.changes}`);
  });

  app.post('/cotacoes/:id/arquivar', needLogin, loadQuote, needEdit, (req, res) => {
    const q = req.data.quote;
    const toList = req.body.voltar === 'lista';
    if (!q.archived_at && q.status !== 'encerrada') return toList ? res.redirect(303, '/cotacoes?erro=arquivar') : back(req, res, '?erro=arquivar');
    const archive = !q.archived_at;
    db.prepare('UPDATE quotes SET archived_at = ? WHERE id = ?').run(archive ? toSqlUtc(cfg.now()) : null, q.id);
    log(req, archive ? 'cotacao_arquivada' : 'cotacao_desarquivada');
    if (toList) return res.redirect(303, archive ? '/cotacoes?ok=arquivada' : '/cotacoes?arquivadas=1&ok=desarquivada');
    back(req, res, archive ? '?ok=arquivada' : '?ok=desarquivada');
  });

  const archivedCount = (user) => (user.store
    ? db.prepare('SELECT COUNT(*) AS c FROM quotes WHERE user_id = ? AND store_id = ? AND archived_at IS NOT NULL').get(user.account_id, user.store.id).c : 0);
  const oldClosedCount = (user) => {
    if (!user.store) return 0;
    const limit = toSqlUtc(new Date(cfg.now().getTime() - ARCHIVE_AFTER_DAYS * DAY_MS));
    return db.prepare(`SELECT COUNT(*) AS c FROM quotes WHERE user_id = ? AND store_id = ? AND status = 'encerrada' AND archived_at IS NULL
      AND COALESCE(closed_at, created_at) < ?`).get(user.account_id, user.store.id, limit).c;
  };

  // ---------- 2. Contas fixas do mês ----------

  /** Lança em A pagar os meses que faltam das contas fixas (até o vencimento dos próximos 30 dias). Devolve quantas parcelas entraram. */
  const runFixedBills = (accountId = null) => {
    const bills = accountId == null
      ? db.prepare('SELECT * FROM fixed_bills WHERE active = 1').all()
      : db.prepare('SELECT * FROM fixed_bills WHERE active = 1 AND account_id = ?').all(accountId);
    if (!bills.length) return 0;
    const day = today();
    const ins = db.prepare(`INSERT INTO payables (account_id, store_id, fixed_id, supplier_name, description, due_on, amount_cents, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, '')`);
    const done = db.prepare('UPDATE fixed_bills SET last_month = ? WHERE id = ?');
    let n = 0;
    const shiftOf = new Map();
    db.transaction(() => {
      for (const b of bills) {
        const months = monthsToPost(b, day);
        if (!months.length) continue;
        if (!shiftOf.has(b.account_id)) shiftOf.set(b.account_id, businessDaysOn(b.account_id) ? holidaysOf(db, b.account_id) : null);
        for (const m of months) {
          const extra = shiftOf.get(b.account_id);
          const due = extra ? nextBusinessDay(dueDayIn(m, b.day), extra) : dueDayIn(m, b.day);
          ins.run(b.account_id, b.store_id, b.id, b.supplier_name, b.description || 'Conta fixa', due, b.amount_cents);
          n++;
        }
        done.run(months[months.length - 1], b.id);
      }
    })();
    return n;
  };

  const fixedOf = (user) => db.prepare(`SELECT f.*, (SELECT COUNT(*) FROM payables p WHERE p.fixed_id = f.id) AS posted
    FROM fixed_bills f WHERE f.account_id = ? AND ${inStores('f.store_id', user)} ORDER BY f.active DESC, f.day, f.supplier_name`)
    .all(user.account_id, ...user.storeIds);
  const loadFixed = (req, res, next) => {
    const f = db.prepare(`SELECT * FROM fixed_bills WHERE id = ? AND account_id = ? AND ${inStores('store_id', req.user)}`)
      .get(Number(req.params.fid), req.user.account_id, ...req.user.storeIds);
    if (!f) return notFound(req, res);
    req.fixed = f;
    next();
  };
  /** Lê o formulário de conta fixa. Devolve { values, error, bill }. */
  const readFixed = (body, { creating }) => {
    const values = {
      supplier_name: clean(body.supplier_name, 80), description: clean(body.description, 120), amount: clean(body.amount, 20),
      day: clean(body.day, 2), start_month: clean(body.start_month, 7), end_month: clean(body.end_month, 7),
    };
    const amount = parseMoney(values.amount);
    const day = Number(values.day);
    let error = null;
    if (!values.supplier_name) error = 'Diga para quem é a conta (fornecedor, imobiliária, companhia de luz).';
    else if (!(amount > 0)) error = 'Confira o valor.';
    else if (!Number.isInteger(day) || day < 1 || day > 31) error = 'O dia do vencimento vai de 1 a 31.';
    else if (creating && !isMonth(values.start_month)) error = 'Escolha o mês da primeira conta.';
    else if (values.end_month && !isMonth(values.end_month)) error = 'Confira o mês da última conta.';
    else if (creating && values.end_month && values.end_month < values.start_month) error = 'O mês da última conta vem antes do da primeira.';
    return { values, error, bill: { amount, day } };
  };
  const FIXED_OK = { criada: 'Conta fixa criada. Os vencimentos dos próximos 30 dias já estão em A pagar.', salva: 'Conta fixa alterada.', apagada: 'Conta fixa apagada. As contas já lançadas continuam em A pagar.', pausada: 'Conta fixa pausada: não entram contas novas até retomar.', retomada: 'Conta fixa retomada.' };
  const fixedPage = (req, res, { error = null, values = {}, status = 200 } = {}) => {
    runFixedBills(req.user.account_id);
    send(res, {
      title: 'Contas fixas', user: req.user,
      body: views.fixedPage({
        bills: fixedOf(req.user), canEdit: !!req.user.perms.edit, canDelete: !!req.user.perms.approve, month: spMonth(cfg.now()),
        saved: FIXED_OK[req.query.ok] || null, error, values,
      }),
    }, status);
  };

  app.get('/contas/fixas', needLogin, (req, res) => fixedPage(req, res));

  app.post('/contas/fixas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const { values, error, bill } = readFixed(req.body, { creating: true });
    let err = error;
    if (!err && db.prepare('SELECT COUNT(*) AS c FROM fixed_bills WHERE account_id = ?').get(u.account_id).c >= MAX_FIXED) {
      err = `Você chegou ao limite de ${MAX_FIXED} contas fixas. Apague uma que não usa mais.`;
    }
    if (err) return fixedPage(req, res, { error: err, values, status: 400 });
    db.prepare(`INSERT INTO fixed_bills (account_id, store_id, supplier_name, description, amount_cents, day, start_month, end_month, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeOf(req), values.supplier_name, values.description, bill.amount, bill.day,
      values.start_month, values.end_month || null, u.name);
    log(req, 'conta_fixa_criada', { quoteId: null, detail: `${values.supplier_name}, ${R(bill.amount)} todo dia ${bill.day}` });
    runFixedBills(u.account_id);
    res.redirect(303, '/contas/fixas?ok=criada');
  });

  app.post('/contas/fixas/:fid', needLogin, needEdit, loadFixed, (req, res) => {
    const f = req.fixed;
    if (req.body.acao === 'pausar' || req.body.acao === 'retomar') {
      const on = req.body.acao === 'retomar';
      // Ao retomar, os meses parados não são lançados de uma vez: volta a contar do mês atual.
      const last = on && f.last_month && f.last_month < shiftMonth(spMonth(cfg.now()), -1) ? shiftMonth(spMonth(cfg.now()), -1) : f.last_month;
      db.prepare('UPDATE fixed_bills SET active = ?, last_month = ? WHERE id = ?').run(on ? 1 : 0, last, f.id);
      log(req, 'conta_fixa_alterada', { quoteId: null, storeId: f.store_id, detail: `${f.supplier_name}: ${on ? 'retomada' : 'pausada'}` });
      if (on) runFixedBills(req.user.account_id);
      return res.redirect(303, `/contas/fixas?ok=${on ? 'retomada' : 'pausada'}`);
    }
    const { values, error, bill } = readFixed({ ...req.body, start_month: f.start_month }, { creating: false });
    if (error) return fixedPage(req, res, { error, status: 400 });
    if (values.end_month && values.end_month < f.start_month) return fixedPage(req, res, { error: 'O mês da última conta vem antes do da primeira.', status: 400 });
    db.prepare('UPDATE fixed_bills SET supplier_name = ?, description = ?, amount_cents = ?, day = ?, end_month = ? WHERE id = ?')
      .run(values.supplier_name, values.description, bill.amount, bill.day, values.end_month || null, f.id);
    log(req, 'conta_fixa_alterada', { quoteId: null, storeId: f.store_id, detail: `${values.supplier_name}, ${R(bill.amount)} todo dia ${bill.day}` });
    res.redirect(303, '/contas/fixas?ok=salva');
  });

  app.post('/contas/fixas/:fid/excluir', needLogin, needApprove, loadFixed, (req, res) => {
    db.prepare('DELETE FROM fixed_bills WHERE id = ?').run(req.fixed.id);
    log(req, 'conta_fixa_apagada', { quoteId: null, storeId: req.fixed.store_id, detail: req.fixed.supplier_name });
    res.redirect(303, '/contas/fixas?ok=apagada');
  });

  // ---------- 3. Dia e forma do pagamento ----------

  /** Lê o dia e a forma do pagamento. Devolve { day, method } ou { error }. */
  const readPayment = (body) => {
    const day = clean(body.paid_on, 10) || today();
    if (!isDay(day) || day > today()) return { error: true };
    const method = views.PAY_METHODS.includes(body.method) ? body.method : '';
    return { day, method };
  };

  app.get('/contas/pagamentos', needLogin, (req, res) => {
    const u = req.user;
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    // Contas pagas antes desta versão não têm o dia do pagamento: vale o dia em que foram marcadas como pagas.
    const paid = db.prepare(`SELECT p.*, COALESCE(p.paid_on, date(p.paid_at, '-3 hours')) AS paid_day FROM payables p
      WHERE p.account_id = ? AND ${inStores('p.store_id', u)} AND p.paid_at IS NOT NULL
        AND COALESCE(p.paid_on, date(p.paid_at, '-3 hours')) >= ? AND COALESCE(p.paid_on, date(p.paid_at, '-3 hours')) < ?
      ORDER BY paid_day, p.id`).all(u.account_id, ...u.storeIds, `${month}-01`, `${shiftMonth(month, 1)}-01`);
    const group = (keyOf) => {
      const m = new Map();
      for (const p of paid) {
        const k = keyOf(p);
        const x = m.get(k) || { name: k, total: 0, count: 0 };
        x.total += p.amount_cents;
        x.count++;
        m.set(k, x);
      }
      return [...m.values()].sort((a, b) => b.total - a.total);
    };
    send(res, {
      title: 'Pagamentos do mês', user: u,
      body: views.paymentsPage({
        month, prev: shiftMonth(month, -1), next: month < current ? shiftMonth(month, 1) : null, paid,
        byMethod: group((p) => p.paid_method || 'Não informado'), bySupplier: group((p) => p.supplier_name || 'Sem nome'),
        total: paid.reduce((a, p) => a + p.amount_cents, 0),
      }),
    });
  });

  // ---------- 4. Validade dos produtos ----------

  const lotWhere = (user) => `l.account_id = ? AND ${inStores('l.store_id', user)}`;
  const lotsOfOrder = (orderId) => db.prepare('SELECT * FROM product_lots WHERE order_id = ? ORDER BY expires_on, id').all(orderId);
  const expiringCount = (user) => (user && user.storeIds && user.storeIds.length
    ? db.prepare(`SELECT COUNT(*) AS c FROM product_lots l WHERE ${lotWhere(user)} AND l.closed_at IS NULL AND l.expires_on <= ?`)
      .get(user.account_id, ...user.storeIds, addDays(today(), 7)).c : 0);

  const productByKey = (accountId, key) => db.prepare('SELECT * FROM products WHERE account_id = ? AND item_key = ?').get(accountId, key);

  app.post('/cotacoes/:id/pedidos/:orderId/validades', needLogin, loadQuote, needEdit, (req, res) => {
    const u = req.user;
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND quote_id = ?').get(Number(req.params.orderId), req.data.quote.id);
    if (!order) return notFound(req, res);
    const anchor = `#pedido-${order.invite_id}`;
    if (order.status === 'enviado') return back(req, res, `/pedidos${anchor}`);
    const lines = db.prepare('SELECT * FROM order_lines WHERE order_id = ?').all(order.id);
    const dates = req.body.validade && typeof req.body.validade === 'object' ? req.body.validade : {};
    const qtys = req.body.qtd && typeof req.body.qtd === 'object' ? req.body.qtd : {};
    const codes = req.body.lote && typeof req.body.lote === 'object' ? req.body.lote : {};
    const open = new Map(lotsOfOrder(order.id).filter((l) => !l.closed_at).map((l) => [l.line_id, l]));
    let saved = 0;
    let bad = false;
    db.transaction(() => {
      for (const l of lines) {
        const key = `l${l.id}`;
        if (!(key in dates)) continue;
        const day = clean(dates[key], 10);
        const existing = open.get(l.id);
        if (!day) {
          // Apagar a data tira a validade anotada desta linha (se ainda não teve baixa).
          if (existing) { db.prepare('DELETE FROM product_lots WHERE id = ?').run(existing.id); saved++; }
          continue;
        }
        const got = l.qty_received ?? l.qty;
        const qty = qtys[key] ? parseQty(qtys[key]) : got;
        const code = clean(codes[key], 40);
        if (!isDay(day) || !(qty > 0)) { bad = true; continue; }
        if (existing) {
          if (existing.expires_on !== day || existing.qty !== qty || (key in codes && (existing.lot_code || '') !== code)) {
            db.prepare('UPDATE product_lots SET expires_on = ?, qty = ?, lot_code = ? WHERE id = ?').run(day, qty, key in codes ? code : existing.lot_code || '', existing.id);
            saved++;
          }
          continue;
        }
        const key2 = itemKey(l.name, l.unit);
        const p = productByKey(u.account_id, key2);
        db.prepare(`INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on, order_id, line_id, created_by, lot_code)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, req.data.quote.store_id, p ? p.id : null, key2, l.name, l.unit, qty, day,
          order.id, l.id, u.name, code);
        saved++;
      }
    })();
    if (saved) log(req, 'validade_anotada', { detail: `${saved} ${saved === 1 ? 'produto' : 'produtos'}` });
    back(req, res, `/pedidos?${bad ? 'erro=validade' : 'ok=validade'}${anchor}`);
  });

  const LOT_OK = { 1: 'Validade anotada.', acabou: 'Baixa feita: o lote saiu da lista.', perda: 'Lote lançado em Perdas e quebras, e a quantidade saiu do estoque.', apagado: 'Validade apagada.' };
  const lotsPage = (req, res, { error = null, values = {}, status = 200 } = {}) => {
    const u = req.user;
    const open = db.prepare(`SELECT l.*, s.name AS supplier FROM product_lots l LEFT JOIN orders o ON o.id = l.order_id
      LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE ${lotWhere(u)} AND l.closed_at IS NULL ORDER BY l.expires_on, l.id`)
      .all(u.account_id, ...u.storeIds);
    const since = toSqlUtc(new Date(cfg.now().getTime() - 30 * DAY_MS));
    const closed = db.prepare(`SELECT l.* FROM product_lots l WHERE ${lotWhere(u)} AND l.closed_at >= ? ORDER BY l.closed_at DESC LIMIT 50`)
      .all(u.account_id, ...u.storeIds, since);
    send(res, {
      title: 'Validades', user: u,
      body: views.lotsPage({
        groups: groupLots(open, today()), closed, today: today(), canEdit: !!u.perms.edit,
        products: db.prepare('SELECT id, name, unit FROM products WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(u.account_id),
        saved: LOT_OK[req.query.ok] || null, error, values,
      }),
    }, status);
  };
  const loadLot = (req, res, next) => {
    const l = db.prepare(`SELECT * FROM product_lots l WHERE l.id = ? AND ${lotWhere(req.user)}`).get(Number(req.params.lid), req.user.account_id, ...req.user.storeIds);
    if (!l) return notFound(req, res);
    req.lot = l;
    next();
  };

  app.get('/validades', needLogin, (req, res) => lotsPage(req, res));

  app.post('/validades', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const values = { product_id: clean(req.body.product_id, 12), qty: clean(req.body.qty, 20), expires_on: clean(req.body.expires_on, 10), note: clean(req.body.note, 200), lot_code: clean(req.body.lot_code, 40) };
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(values.product_id), u.account_id);
    const qty = parseQty(values.qty);
    let error = null;
    if (!p) error = 'Escolha o produto.';
    else if (qty == null) error = 'Confira a quantidade: use um número maior que zero.';
    else if (!isDay(values.expires_on)) error = 'Confira a data da validade.';
    if (error) return lotsPage(req, res, { error, values, status: 400 });
    db.prepare(`INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on, note, created_by, lot_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeOf(req), p.id, p.item_key, p.name, p.unit, qty, values.expires_on, values.note, u.name, values.lot_code);
    log(req, 'validade_anotada', { quoteId: null, detail: `${p.name}, vence ${brDay(values.expires_on)}` });
    res.redirect(303, '/validades?ok=1');
  });

  app.post('/validades/:lid/acabou', needLogin, needEdit, loadLot, (req, res) => {
    if (!req.lot.closed_at) {
      db.prepare("UPDATE product_lots SET closed_at = ?, closed_reason = 'acabou', closed_by = ? WHERE id = ?").run(toSqlUtc(cfg.now()), req.user.name, req.lot.id);
      log(req, 'validade_baixada', { quoteId: null, storeId: req.lot.store_id, detail: req.lot.name });
    }
    res.redirect(303, '/validades?ok=acabou');
  });

  // O lote que venceu (ou vai vencer e não tem saída) vira perda, com o valor do último preço pago, e sai do estoque.
  app.post('/validades/:lid/perda', needLogin, needEdit, loadLot, (req, res) => {
    const u = req.user;
    const l = req.lot;
    if (l.closed_at) return res.redirect(303, '/validades');
    const product = (l.product_id && db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(l.product_id, u.account_id))
      || productByKey(u.account_id, l.item_key);
    const qtyIn = req.body.qty ? parseQty(req.body.qty) : l.qty;
    const qty = qtyIn == null ? l.qty : Math.min(qtyIn, l.qty);
    const last = lastPaidFor(db, u.account_id).get(l.item_key);
    const cost = last ? last.price_cents : null;
    const stamp = toSqlUtc(cfg.now());
    db.transaction(() => {
      const applied = product && product.stock_qty != null ? Math.max(0, Math.min(qty, product.stock_qty)) : 0;
      if (applied) db.prepare('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 3), stock_updated_at = ? WHERE id = ?').run(applied, stamp, product.id);
      const loss = db.prepare(`INSERT INTO losses (account_id, store_id, product_id, item_key, name, unit, qty, reason, unit_cost_cents, value_cents,
        stock_applied, note, created_by, created_by_id, lost_on) VALUES (?, ?, ?, ?, ?, ?, ?, 'vencido', ?, ?, ?, ?, ?, ?, ?)`)
        .run(u.account_id, l.store_id, product ? product.id : null, l.item_key, l.name, l.unit, qty, cost, cost == null ? 0 : lineTotal(cost, qty), applied,
          `Validade ${brDay(l.expires_on)}`, u.name, u.id, today());
      if (qty < l.qty) {
        // Perdeu só parte do lote: o resto continua na lista com a mesma validade.
        db.prepare('UPDATE product_lots SET qty = ROUND(qty - ?, 3) WHERE id = ?').run(qty, l.id);
      } else {
        db.prepare("UPDATE product_lots SET closed_at = ?, closed_reason = 'perda', closed_by = ?, loss_id = ? WHERE id = ?")
          .run(stamp, u.name, loss.lastInsertRowid, l.id);
      }
    })();
    log(req, 'validade_perda', { quoteId: null, storeId: l.store_id, detail: `${l.name}, ${qty} ${l.unit}${cost != null ? `, ${R(lineTotal(cost, qty))}` : ''}` });
    res.redirect(303, '/validades?ok=perda');
  });

  app.post('/validades/:lid/apagar', needLogin, needEdit, loadLot, (req, res) => {
    db.prepare('DELETE FROM product_lots WHERE id = ?').run(req.lot.id);
    log(req, 'validade_apagada', { quoteId: null, storeId: req.lot.store_id, detail: req.lot.name });
    res.redirect(303, '/validades?ok=apagado');
  });

  // ---------- 5 e 7. Limite de crédito e dia de pedido do fornecedor ----------

  /** Quanto está em aberto em A pagar para o fornecedor (pelos pedidos dele e pelas contas lançadas com o mesmo nome). */
  const openWithSupplier = (accountId, supplier) => {
    const rows = db.prepare(`SELECT p.amount_cents, p.supplier_name, o.supplier_id FROM payables p LEFT JOIN orders o ON o.id = p.order_id
      WHERE p.account_id = ? AND p.paid_at IS NULL`).all(accountId);
    const key = supplierKey(supplier.name);
    return rows.filter((p) => (p.supplier_id != null ? p.supplier_id === supplier.id : supplierKey(p.supplier_name) === key))
      .reduce((a, p) => a + p.amount_cents, 0);
  };
  const groupsOf = (accountId) => {
    const groups = db.prepare('SELECT * FROM supplier_groups WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(accountId);
    if (!groups.length) return [];
    const members = db.prepare(`SELECT m.group_id, s.id, s.name, s.archived_at FROM supplier_group_members m JOIN suppliers s ON s.id = m.supplier_id
      WHERE m.group_id IN (${inList(groups.map((g) => g.id))}) ORDER BY s.name COLLATE NOCASE`).all(...groups.map((g) => g.id));
    return groups.map((g) => ({ ...g, members: members.filter((m) => m.group_id === g.id) }));
  };

  /** Quadro a mais na ficha do fornecedor: limite de crédito, dia de pedido e grupos. */
  const supplierExtra = (req, s) => {
    const open = openWithSupplier(req.user.account_id, s);
    const groups = groupsOf(req.user.account_id).filter((g) => g.members.some((m) => m.id === s.id));
    return views.supplierExtra({ supplier: s, open, groups, canEdit: !!req.user.perms.edit, saved: req.query.ok === 'credito' });
  };

  app.post('/fornecedores/:sid/credito', needLogin, needEdit, (req, res) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!s) return notFound(req, res);
    const text = clean(req.body.credit_limit, 20);
    const limit = text ? parseMoney(text) : null;
    if (text && !(limit > 0)) return res.redirect(303, `/fornecedores/${s.id}?erro=credito#credito`);
    const days = cleanDays(req.body.order_days);
    db.prepare('UPDATE suppliers SET credit_limit_cents = ?, order_days = ? WHERE id = ?').run(limit, days, s.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'fornecedor_credito', detail: s.name });
    res.redirect(303, `/fornecedores/${s.id}?ok=credito#credito`);
  });

  /** Aviso no pedido ainda não enviado quando ele faz passar do limite de crédito do fornecedor. */
  const creditWarning = (req, g) => {
    if (!g || !g.offer || !g.offer.supplier_id) return '';
    const s = db.prepare('SELECT id, name, credit_limit_cents FROM suppliers WHERE id = ? AND user_id = ?').get(g.offer.supplier_id, req.user.account_id);
    if (!s || !s.credit_limit_cents) return '';
    const open = openWithSupplier(req.user.account_id, s);
    const total = g.total + (freightFor(g.offer, g.total) || 0);
    if (open + total <= s.credit_limit_cents) return '';
    return views.creditWarning({ supplier: s, open, total });
  };

  // ---------- 6. Grupos de fornecedores ----------

  const GROUP_OK = { criado: 'Grupo criado.', salvo: 'Grupo salvo.', apagado: 'Grupo apagado. Os fornecedores continuam na lista.' };
  const groupsPage = (req, res, { error = null, status = 200 } = {}) => {
    send(res, {
      title: 'Grupos de fornecedores', user: req.user,
      body: views.groupsPage({
        groups: groupsOf(req.user.account_id), canEdit: !!req.user.perms.edit,
        suppliers: db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(req.user.account_id),
        saved: GROUP_OK[req.query.ok] || null, error,
      }),
    }, status);
  };
  const memberIds = (accountId, input) => {
    const ids = [...new Set([].concat(input || []).map(Number).filter(Number.isInteger))];
    if (!ids.length) return [];
    return db.prepare(`SELECT id FROM suppliers WHERE user_id = ? AND id IN (${inList(ids)})`).all(accountId, ...ids).map((s) => s.id);
  };
  const setMembers = (groupId, ids) => {
    db.prepare('DELETE FROM supplier_group_members WHERE group_id = ?').run(groupId);
    const ins = db.prepare('INSERT INTO supplier_group_members (group_id, supplier_id) VALUES (?, ?)');
    for (const id of ids) ins.run(groupId, id);
  };
  const loadGroup = (req, res, next) => {
    const g = db.prepare('SELECT * FROM supplier_groups WHERE id = ? AND account_id = ?').get(Number(req.params.gid), req.user.account_id);
    if (!g) return notFound(req, res);
    req.group = g;
    next();
  };

  app.get('/grupos', needLogin, (req, res) => groupsPage(req, res));

  app.post('/grupos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const name = clean(req.body.name, 60);
    if (!name) return groupsPage(req, res, { error: 'Dê um nome ao grupo.', status: 400 });
    if (db.prepare('SELECT COUNT(*) AS c FROM supplier_groups WHERE account_id = ?').get(acc).c >= MAX_GROUPS) {
      return groupsPage(req, res, { error: `Você chegou ao limite de ${MAX_GROUPS} grupos. Apague um que não usa mais.`, status: 400 });
    }
    db.transaction(() => {
      const id = db.prepare('INSERT INTO supplier_groups (account_id, name) VALUES (?, ?)').run(acc, name).lastInsertRowid;
      setMembers(id, memberIds(acc, req.body.fornecedor));
    })();
    logActivity(db, { user: req.user, accountId: acc, storeId: null, action: 'grupo_criado', detail: name });
    res.redirect(303, '/grupos?ok=criado');
  });

  app.post('/grupos/:gid', needLogin, needEdit, loadGroup, (req, res) => {
    const name = clean(req.body.name, 60) || req.group.name;
    db.transaction(() => {
      db.prepare('UPDATE supplier_groups SET name = ? WHERE id = ?').run(name, req.group.id);
      setMembers(req.group.id, memberIds(req.user.account_id, req.body.fornecedor));
    })();
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'grupo_alterado', detail: name });
    res.redirect(303, `/grupos?ok=salvo#grupo-${req.group.id}`);
  });

  app.post('/grupos/:gid/excluir', needLogin, needEdit, loadGroup, (req, res) => {
    db.prepare('DELETE FROM supplier_groups WHERE id = ?').run(req.group.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'grupo_apagado', detail: req.group.name });
    res.redirect(303, '/grupos?ok=apagado');
  });

  /** Chama na cotação os fornecedores (não arquivados) que ainda não foram chamados. Devolve quantos entraram. */
  const inviteSuppliers = (quoteId, ids) => {
    const ins = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)');
    let n = 0;
    for (const id of ids) n += ins.run(quoteId, id, newToken()).changes;
    return n;
  };

  app.post('/cotacoes/:id/grupo', needLogin, loadQuote, needEdit, (req, res) => {
    if (req.data.quote.status !== 'aberta') return back(req, res);
    const g = db.prepare('SELECT * FROM supplier_groups WHERE id = ? AND account_id = ?').get(Number(req.body.group_id), req.user.account_id);
    if (!g) return back(req, res, '?erro=grupo');
    const ids = db.prepare(`SELECT s.id FROM supplier_group_members m JOIN suppliers s ON s.id = m.supplier_id
      WHERE m.group_id = ? AND s.archived_at IS NULL ORDER BY s.name COLLATE NOCASE`).all(g.id).map((s) => s.id);
    const n = db.transaction(() => inviteSuppliers(req.data.quote.id, ids))();
    if (n) log(req, 'grupo_chamado', { detail: `${g.name}: ${n} ${n === 1 ? 'fornecedor' : 'fornecedores'}` });
    back(req, res, `?ok=grupo&n=${n}`);
  });

  /** Quadro na lista da cotação aberta para chamar um grupo inteiro. */
  const quoteGroupBox = (req) => {
    const q = req.data.quote;
    if (q.status !== 'aberta' || !req.user.perms.edit) return '';
    const invited = new Set(req.data.invites.map((i) => i.supplier_id));
    const groups = groupsOf(req.user.account_id)
      .map((g) => ({ ...g, missing: g.members.filter((m) => !m.archived_at && !invited.has(m.id)).length }))
      .filter((g) => g.members.length);
    return views.quoteGroupBox({ quote: q, groups });
  };

  // ---------- 7. Agenda de pedidos ----------

  /** Produtos que a loja costuma comprar do fornecedor (últimos 180 dias), do mais comprado para o menos. */
  const usualProducts = (accountId, supplierId, limit = 30) => {
    const since = toSqlUtc(new Date(cfg.now().getTime() - 180 * DAY_MS));
    const rows = db.prepare(`SELECT item_key, item_name, unit, COUNT(*) AS times, MAX(recorded_at) AS last FROM price_history
      WHERE account_id = ? AND supplier_id = ? AND bought = 1 AND recorded_at >= ? GROUP BY item_key ORDER BY times DESC, last DESC LIMIT ?`)
      .all(accountId, supplierId, since, limit);
    const products = new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.item_key, p]));
    return rows.map((r) => {
      const p = products.get(r.item_key);
      return {
        key: r.item_key, name: p ? p.name : r.item_name, unit: p ? p.unit : r.unit, qty: p ? p.qty : 1, category: p ? p.category : '',
        low: !!(p && p.stock_qty != null && p.min_qty != null && p.stock_qty <= p.min_qty), times: r.times,
      };
    });
  };
  const scheduledSuppliers = (accountId) => db.prepare(`SELECT id, name, phone, order_days, schedule FROM suppliers
    WHERE user_id = ? AND archived_at IS NULL AND order_days != '' ORDER BY name COLLATE NOCASE`).all(accountId);
  const todayOrderCount = (user) => {
    if (!user) return 0;
    const plan = weekPlan(scheduledSuppliers(user.account_id), today(), addDays);
    return plan[0].suppliers.length;
  };

  app.get('/agenda-pedidos', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const suppliers = scheduledSuppliers(acc);
    const lastOrder = new Map(db.prepare(`SELECT o.supplier_id, MAX(o.sent_at) AS last FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE q.user_id = ? GROUP BY o.supplier_id`).all(acc).map((r) => [r.supplier_id, r.last]));
    const info = new Map(suppliers.map((s) => {
      const usual = usualProducts(acc, s.id, 8);
      return [s.id, { last: lastOrder.get(s.id) || null, usual, low: usual.filter((p) => p.low).length }];
    }));
    send(res, {
      title: 'Agenda de pedidos', user: req.user,
      body: views.agendaPage({
        plan: weekPlan(suppliers, today(), addDays), info, canEdit: !!req.user.perms.edit && !!req.user.store,
        unscheduled: db.prepare(`SELECT COUNT(*) AS c FROM suppliers WHERE user_id = ? AND archived_at IS NULL AND order_days = ''`).get(acc).c,
      }),
    });
  });

  app.post('/agenda-pedidos/:sid/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ? AND archived_at IS NULL').get(Number(req.params.sid), u.account_id);
    if (!s) return notFound(req, res);
    if (!u.store) return res.redirect(303, '/cotacoes');
    const usual = usualProducts(u.account_id, s.id);
    if (!usual.length) return res.redirect(303, '/agenda-pedidos?erro=sem_produtos');
    const day = today();
    const r = createQuote(u.account_id, u.store.id, clean(`Pedido ${s.name} (${day.slice(8, 10)}/${day.slice(5, 7)})`, 100));
    if (r.error) return limitRedirect(res, r);
    addItems(r.id, u.account_id, usual.map((p) => ({ name: p.name, qty: p.qty, unit: p.unit, category: p.category })));
    inviteSuppliers(r.id, [s.id]);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_agenda', detail: s.name });
    res.redirect(303, `/cotacoes/${r.id}?ok=agenda`);
  });

  // ---------- 8. Cotar o que faltou ----------

  app.post('/cotacoes/:id/pedidos/:orderId/recotar', needLogin, loadQuote, needEdit, (req, res) => {
    const u = req.user;
    const q = req.data.quote;
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND quote_id = ?').get(Number(req.params.orderId), q.id);
    if (!order) return notFound(req, res);
    if (order.requote_id && db.prepare('SELECT id FROM quotes WHERE id = ?').get(order.requote_id)) return res.redirect(303, `/cotacoes/${order.requote_id}`);
    const missing = db.prepare('SELECT * FROM order_lines WHERE order_id = ?').all(order.id)
      .filter((l) => l.qty_received != null && l.qty_received < l.qty)
      .map((l) => ({ name: l.name, unit: l.unit, qty: Math.round((l.qty - l.qty_received) * 1000) / 1000, note: l.item_note || '' }));
    if (order.status !== 'conferido' || !missing.length) return back(req, res, `/pedidos#pedido-${order.invite_id}`);
    const cats = new Map(req.data.items.map((it) => [itemKey(it.name, it.unit), it.category]));
    const r = createQuote(u.account_id, q.store_id, clean(`O que faltou: ${q.title}`, 100));
    if (r.error) return limitRedirect(res, r);
    addItems(r.id, u.account_id, missing.map((m) => ({ ...m, category: cats.get(itemKey(m.name, m.unit)) || '' })));
    // Chama os fornecedores que responderam a cotação original (o que entregou com falta, só se a pessoa marcou).
    const again = req.body.mesmo === 'on';
    const ids = db.prepare(`SELECT DISTINCT i.supplier_id FROM invites i JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.quote_id = ? AND i.responded_at IS NOT NULL AND s.archived_at IS NULL`).all(q.id).map((x) => x.supplier_id)
      .filter((id) => again || id !== order.supplier_id);
    inviteSuppliers(r.id, ids);
    db.prepare('UPDATE orders SET requote_id = ? WHERE id = ?').run(r.id, order.id);
    logActivity(db, { user: u, accountId: u.account_id, storeId: q.store_id, quoteId: r.id, action: 'cotacao_faltou', detail: q.title });
    res.redirect(303, `/cotacoes/${r.id}?ok=faltou&n=${missing.length}`);
  });

  /** Quadros a mais de cada pedido: validade (entregue ou conferido), cotar o que faltou (conferido com falta) e limite de crédito (não enviado). */
  const orderExtra = (req) => {
    const canEdit = !!req.user.perms.edit;
    const quote = req.data.quote;
    return (o, g) => {
      if (!o) return creditWarning(req, g);
      if (o.status === 'enviado') return '';
      const lots = lotsOfOrder(o.id);
      const missing = o.lines.filter((l) => l.qty_received != null && l.qty_received < l.qty);
      const requote = o.requote_id ? db.prepare('SELECT id, title FROM quotes WHERE id = ?').get(o.requote_id) : null;
      return views.orderExtra({ quote, order: o, lots, missing, requote, canEdit, today: today() });
    };
  };

  // ---------- 9. Desempenho dos fornecedores ----------

  app.get('/desempenho', needLogin, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const since = toSqlUtc(new Date(cfg.now().getTime() - months * 30 * DAY_MS));
    const qWhere = `q.user_id = ? AND q.store_id IN (${inList(u.storeIds)}) AND q.created_at >= ?`;
    const args = [u.account_id, ...u.storeIds, since];
    const items = db.prepare(`SELECT i.id, i.quote_id FROM items i JOIN quotes q ON q.id = i.quote_id WHERE ${qWhere}`).all(...args);
    const invites = db.prepare(`SELECT i.id, i.quote_id, i.supplier_id, s.name, i.responded_at IS NOT NULL AS responded FROM invites i
      JOIN quotes q ON q.id = i.quote_id JOIN suppliers s ON s.id = i.supplier_id WHERE ${qWhere}`).all(...args);
    const prices = db.prepare(`SELECT p.invite_id, p.item_id, p.price_cents FROM prices p JOIN invites i ON i.id = p.invite_id
      JOIN quotes q ON q.id = i.quote_id WHERE ${qWhere}`).all(...args);
    const bought = new Map(db.prepare(`SELECT o.supplier_id, COUNT(*) AS orders, SUM(o.total_cents + COALESCE(o.freight_cents, 0)) AS total
      FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE ${qWhere} GROUP BY o.supplier_id`).all(...args)
      .map((r) => [r.supplier_id, { orders: r.orders, total: r.total }]));
    send(res, {
      title: 'Desempenho dos fornecedores', user: u,
      body: views.performancePage({ months, rows: supplierPerformance({ items, invites, prices, bought }), quotes: new Set(items.map((i) => i.quote_id)).size }),
    });
  });

  // ---------- 10. Importar produtos de uma planilha ----------

  /** Compara as linhas lidas com os produtos que já existem: cada linha ganha status 'novo', 'atualiza', 'igual' ou 'erro'. */
  const planImport = (accountId, rows) => {
    const existing = new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.item_key, p]));
    // Nome antigo de produto que foi juntado a outro: atualiza o que ficou, em vez de criar de novo.
    const nameNow = (r) => currentNames(db, accountId, [{ name: r.name, unit: r.unit }])[0].name;
    const seen = new Set();
    return rows.map((r) => {
      const key = itemKey(nameNow(r), r.unit);
      if (r.errors.length) return { ...r, key, status: 'erro' };
      if (seen.has(key)) return { ...r, key, status: 'erro', errors: ['produto repetido na planilha (vale a primeira linha)'] };
      seen.add(key);
      const p = existing.get(key);
      if (!p) return { ...r, key, status: 'novo' };
      const changes = [];
      if (r.category !== undefined && r.category !== (p.category || '')) changes.push('categoria');
      if (r.barcode !== undefined && r.barcode !== (p.barcode || '')) changes.push('código de barras');
      if (r.stock !== undefined && r.stock !== p.stock_qty) changes.push('estoque');
      if (r.min !== undefined && r.min !== p.min_qty) changes.push('estoque mínimo');
      if (r.target !== undefined && r.target !== p.target_cents) changes.push('preço-alvo');
      if (r.sale !== undefined && r.sale !== p.sale_cents) changes.push('preço de venda');
      if (r.qty !== undefined && r.qty !== p.qty) changes.push('quantidade de costume');
      return { ...r, key, product: p, status: changes.length ? 'atualiza' : 'igual', changes };
    });
  };

  app.get('/produtos/importar', needLogin, needEdit, (req, res) => {
    send(res, { title: 'Importar produtos', user: req.user, body: views.importPage({ text: '', plan: null, done: req.query.ok === '1' ? { n: Number(req.query.n) || 0, novos: Number(req.query.novos) || 0 } : null }) });
  });

  app.post('/produtos/importar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const text = String(req.body.planilha ?? '').slice(0, 150000);
    const parsed = parseProductSheet(text);
    if (!parsed.rows.length) {
      return send(res, { title: 'Importar produtos', user: u, body: views.importPage({ text, plan: null, error: 'Não achamos nenhum produto no texto colado. Confira se a primeira coluna (ou a coluna "Produto") tem os nomes.' }) }, 400);
    }
    const plan = planImport(u.account_id, parsed.rows);
    if (req.body.acao !== 'gravar') {
      return send(res, { title: 'Importar produtos', user: u, body: views.importPage({ text, plan, header: parsed.header, skipped: parsed.skipped }) });
    }
    const stamp = toSqlUtc(cfg.now());
    const ins = db.prepare(`INSERT INTO products (account_id, item_key, name, unit, qty, category, barcode, stock_qty, min_qty, stock_updated_at,
      target_cents, sale_cents, sale_updated_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let n = 0;
    let novos = 0;
    db.transaction(() => {
      for (const r of plan) {
        if (r.status === 'novo') {
          ins.run(u.account_id, r.key, r.name, r.unit, r.qty ?? 1, r.category ?? '', r.barcode ?? '', r.stock ?? null, r.min ?? null,
            r.stock !== undefined ? stamp : null, r.target ?? null, r.sale ?? null, r.sale !== undefined ? stamp : null, stamp);
          n++;
          novos++;
        } else if (r.status === 'atualiza') {
          const set = [];
          const args = [];
          const put = (col, val) => { set.push(`${col} = ?`); args.push(val); };
          if (r.category !== undefined) put('category', r.category);
          if (r.barcode !== undefined) put('barcode', r.barcode);
          if (r.stock !== undefined) { put('stock_qty', r.stock); put('stock_updated_at', stamp); }
          if (r.min !== undefined) put('min_qty', r.min);
          if (r.target !== undefined) put('target_cents', r.target);
          if (r.sale !== undefined && r.sale !== r.product.sale_cents) { put('sale_cents', r.sale); put('sale_updated_at', stamp); }
          if (r.qty !== undefined) put('qty', r.qty);
          db.prepare(`UPDATE products SET ${set.join(', ')} WHERE id = ?`).run(...args, r.product.id);
          n++;
        }
      }
    })();
    logActivity(db, { user: u, accountId: u.account_id, storeId: null, action: 'produtos_importados', detail: `${n} produtos (${novos} novos)` });
    res.redirect(303, `/produtos/importar?ok=1&n=${n}&novos=${novos}`);
  });

  return {
    archivedCount, oldClosedCount, runFixedBills, expiringCount, todayOrderCount, supplierExtra, quoteGroupBox, orderExtra, readPayment,
    openWithSupplier, daysOf,
  };
}

module.exports = { registerOperacao };
