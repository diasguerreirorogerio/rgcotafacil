'use strict';

// Décima oitava rodada: doações, verbas de fornecedor, rendimento de carnes e hortifrúti, transferências entre lojas,
// faturamento e Simples Nacional, provisão de 13º e férias, banco de horas, leitura do relógio de luz, seguros da loja e
// chaves da loja. Nada aqui manda mensagem a ninguém nem mexe no estoque ou nas contas a pagar.

const {
  daysBetween, lineCents, DONATION_REASONS, donationReport, FUND_KINDS, FUND_FORMS, fundStatus, yieldCalc, yieldSummary,
  priceFromCost, marginOnSale, transferTotals, transferBalance, SIMPLES_TABLES, simplesMonth, yearToDate, monthlyProvision,
  monthsInYear, vacationMonths, HOUR_KINDS, HOUR_SIGN, parseDuration, hourBank, energyStats, parseTariff, parseReading,
  POLICY_KINDS, CLAIM_STATUS, policyStatus, sameDayNextYear, keyStatus, keysByPerson,
} = require('./core/office');
const { personKey } = require('./core/workday');
const { listProducts } = require('./products');
const { lastPaidFor } = require('./history');
const { unitCost } = require('./core/pricing');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, shiftMonth } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const views = require('./views/escritorio');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,7}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };
const pick = (map, v, fallback) => (Object.prototype.hasOwnProperty.call(map, v) ? v : fallback);
const qtyText = (n) => String(n).replace('.', ',');

function registerEscritorio(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  const nowSql = () => cfg.now().toISOString().slice(0, 19).replace('T', ' ');
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId: null, action, detail });
  const monthOf = (q) => (isMonth(q) && q <= thisMonth() ? q : thisMonth());
  const storeRows = (u, table, where = '1', args = [], order = 'id') => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND (${where}) ORDER BY ${order}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const storeIdOf = (u) => (u.store ? u.store.id : null);
  const storeName = (u, id) => (u.allStores.find((s) => s.id === id) || {}).name || 'Loja apagada';
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => (id ? db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId) : null);
  const productUnit = (p) => (Number(p.pack_qty) > 1 ? 'unidade' : p.unit);
  const lastCost = (accountId) => {
    const last = lastPaidFor(db, accountId);
    return (p) => { const l = last.get(p.item_key); return l ? unitCost(p, l.price_cents) : null; };
  };
  const peopleNames = (u) => {
    const names = db.prepare('SELECT name FROM users WHERE id = ? OR owner_id = ?').all(u.account_id, u.account_id).map((x) => x.name);
    const shifts = db.prepare('SELECT DISTINCT person FROM staff_shifts WHERE account_id = ?').all(u.account_id).map((x) => x.person);
    const salaries = db.prepare('SELECT person FROM staff_salaries WHERE account_id = ?').all(u.account_id).map((x) => x.person);
    const seen = new Map();
    for (const n of [...names, ...shifts, ...salaries]) if (n && !seen.has(personKey(n))) seen.set(personKey(n), n);
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  };
  const suppliersOf = (accountId) => db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  const dayIn = (raw, back, ahead = 0) => {
    const day = String(raw || '').trim() || today();
    return isDay(day) && day >= addDays(today(), -back) && day <= addDays(today(), ahead) ? day : null;
  };
  const okMsg = (map, k) => map[k] || null;

  // ---------- 1. Doações ----------

  const DON_OK = { salvo: 'Doação anotada.', apagado: 'Doação apagada.' };

  app.get('/doacoes', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'donations', 'donated_on LIKE ?', [`${month}-%`], 'donated_on DESC, id DESC');
    const year = storeRows(u, 'donations', 'donated_on LIKE ?', [`${month.slice(0, 4)}-%`]);
    const institutions = [...new Set(storeRows(u, 'donations', '1', [], 'donated_on DESC').map((d) => d.institution))].slice(0, 100);
    send(res, {
      title: 'Doações', user: u,
      body: views.donationsPage({
        rows, report: donationReport(rows), yearTotal: donationReport(year).total, month, current: thisMonth(), today: today(),
        products: activeProducts(u.account_id), institutions, canEdit: !!u.perms.edit && !!u.store, hasStore: !!u.store, saved: okMsg(DON_OK, req.query.ok),
        error: req.query.erro ? 'Escreva para quem foi a doação, escolha ou escreva o produto, uma quantidade maior que zero e um dia dos últimos 60 dias.' : null,
      }),
    });
  });

  app.post('/doacoes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/doacoes');
    const institution = clean(req.body.institution, 80);
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const qty = parseQty(req.body.qty);
    const rawPrice = String(req.body.unit_price ?? '').trim();
    const price = rawPrice ? parseMoney(rawPrice) : (p ? lastCost(u.account_id)(p) : null);
    const day = dayIn(req.body.donated_on, 60);
    if (!institution || !name || !qty || qty > 100000 || (rawPrice && price == null) || (price != null && price > 100000000) || !day
      || storeRows(u, 'donations', 'donated_on = ?', [day]).length >= 300) return res.redirect(303, '/doacoes?erro=1');
    const reason = pick(DONATION_REASONS, req.body.reason, 'outro');
    db.prepare(`INSERT INTO donations (account_id, store_id, institution, product_id, name, unit, qty, unit_cents, reason, donated_on, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, institution, p ? p.id : null, name, p ? productUnit(p) : clean(req.body.unit, 20) || 'unidade', qty, price, reason, day,
        clean(req.body.note, 120), u.name);
    activity(req, 'doacao', `${qtyText(qty)} ${name} para ${institution}`, u.store.id);
    res.redirect(303, `/doacoes?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/doacoes/:did(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const d = storeRow(req.user, 'donations', req.params.did);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM donations WHERE id = ?').run(d.id);
    activity(req, 'doacao_apagada', `${d.name} para ${d.institution}`, d.store_id);
    res.redirect(303, `/doacoes?ok=apagado&mes=${d.donated_on.slice(0, 7)}`);
  });

  // Termo para a instituição assinar: o que foi doado no mês, com o valor pelo custo.
  app.get('/doacoes/termo', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const institution = clean(req.query.instituicao, 80);
    const rows = storeRows(u, 'donations', 'donated_on LIKE ? AND institution = ? COLLATE NOCASE', [`${month}-%`, institution], 'donated_on, id');
    if (!rows.length) return notFound(req, res);
    send(res, {
      title: `Termo de doação: ${rows[0].institution}`, user: u, bare: true,
      body: views.donationTerm({ rows, report: donationReport(rows), month, shop: u.allStores.length > 1 && u.store ? u.store.name : u.shop_name }),
    });
  });

  // ---------- 2. Verbas de fornecedor ----------

  const FUND_OK = { salvo: 'Verba anotada.', recebido: 'Recebimento lançado.', cancelado: 'Verba cancelada.', apagado: 'Recebimento apagado.' };
  const receiptsOf = (fundIds) => (fundIds.length ? db.prepare(`SELECT * FROM supplier_fund_receipts WHERE fund_id IN (${inList(fundIds)}) ORDER BY received_on, id`).all(...fundIds) : []);

  app.get('/verbas', needLogin, (req, res) => {
    const u = req.user;
    const funds = storeRows(u, 'supplier_funds', '1', [], 'agreed_on DESC, id DESC');
    const receipts = receiptsOf(funds.map((f) => f.id));
    const rows = funds.map((f) => {
      const rs = receipts.filter((r) => r.fund_id === f.id);
      return { f, receipts: rs, s: fundStatus(f, rs.reduce((t, r) => t + r.amount_cents, 0), today()) };
    });
    const year = today().slice(0, 4);
    const open = rows.filter((r) => ['aberta', 'parcial', 'atrasada'].includes(r.s.state));
    const received = receipts.filter((r) => r.received_on.startsWith(year));
    const bySupplier = new Map();
    for (const r of received) {
      const f = funds.find((x) => x.id === r.fund_id);
      bySupplier.set(f.supplier_name, (bySupplier.get(f.supplier_name) || 0) + r.amount_cents);
    }
    send(res, {
      title: 'Verbas de fornecedor', user: u,
      body: views.fundsPage({
        open, done: rows.filter((r) => !open.includes(r)).slice(0, 60), suppliers: suppliersOf(u.account_id), today: today(), year,
        totals: { open: open.reduce((t, r) => t + r.s.left, 0), late: open.filter((r) => r.s.state === 'atrasada').reduce((t, r) => t + r.s.left, 0), year: received.reduce((t, r) => t + r.amount_cents, 0) },
        bySupplier: [...bySupplier].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total),
        canEdit: !!u.perms.edit, canCancel: !!u.perms.approve, saved: okMsg(FUND_OK, req.query.ok),
        error: {
          verba: 'Escreva o fornecedor e o valor combinado, maior que zero. O dia combinado vai até hoje e o prazo, se tiver, depois dele.',
          recebido: 'Escreva um valor maior que zero, até o que falta receber, e um dia até hoje.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/verbas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const sup = suppliersOf(u.account_id).find((s) => String(s.id) === String(req.body.supplier_id));
    const supplierName = sup ? sup.name : clean(req.body.supplier_name, 80);
    const promised = parseMoney(req.body.promised);
    const agreed = dayIn(req.body.agreed_on, 730);
    const rawDue = String(req.body.due_on || '').trim();
    const due = rawDue ? (isDay(rawDue) ? rawDue : null) : '';
    if (!supplierName || !(promised > 0) || promised > 100000000 || !agreed || due === null || (due && due < agreed)) return res.redirect(303, '/verbas?erro=verba');
    db.prepare(`INSERT INTO supplier_funds (account_id, store_id, supplier_id, supplier_name, kind, form, promised_cents, agreed_on, due_on, contact, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, storeIdOf(u), sup ? sup.id : null, supplierName, pick(FUND_KINDS, req.body.kind, 'outro'), pick(FUND_FORMS, req.body.form, 'desconto'),
        promised, agreed, due || null, clean(req.body.contact, 80), clean(req.body.note, 200), u.name);
    activity(req, 'verba_anotada', `${supplierName}: ${R(promised)}`, storeIdOf(u));
    res.redirect(303, '/verbas?ok=salvo');
  });

  const fundOf = (u, id) => storeRow(u, 'supplier_funds', id);

  app.post('/verbas/:fid(\\d+)/receber', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const f = fundOf(u, req.params.fid);
    if (!f || f.canceled_at) return notFound(req, res);
    const got = receiptsOf([f.id]).reduce((t, r) => t + r.amount_cents, 0);
    const left = f.promised_cents - got;
    const amount = String(req.body.amount ?? '').trim() ? parseMoney(req.body.amount) : left;
    const day = dayIn(req.body.received_on, 730);
    if (!(amount > 0) || amount > left || !day) return res.redirect(303, '/verbas?erro=recebido');
    db.prepare('INSERT INTO supplier_fund_receipts (fund_id, amount_cents, received_on, note, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(f.id, amount, day, clean(req.body.note, 120), u.name);
    activity(req, 'verba_recebida', `${f.supplier_name}: ${R(amount)}`, f.store_id);
    res.redirect(303, '/verbas?ok=recebido');
  });

  app.post('/verbas/recebimentos/:rid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const r = db.prepare('SELECT * FROM supplier_fund_receipts WHERE id = ?').get(Number(req.params.rid));
    const f = r && fundOf(req.user, r.fund_id);
    if (!f) return notFound(req, res);
    db.prepare('DELETE FROM supplier_fund_receipts WHERE id = ?').run(r.id);
    activity(req, 'verba_recebimento_apagado', `${f.supplier_name}: ${R(r.amount_cents)}`, f.store_id);
    res.redirect(303, '/verbas?ok=apagado');
  });

  app.post('/verbas/:fid(\\d+)/cancelar', needLogin, needApprove, (req, res) => {
    const f = fundOf(req.user, req.params.fid);
    if (!f || f.canceled_at) return notFound(req, res);
    db.prepare('UPDATE supplier_funds SET canceled_at = ? WHERE id = ?').run(nowSql(), f.id);
    activity(req, 'verba_cancelada', `${f.supplier_name}: ${R(f.promised_cents)}`, f.store_id);
    res.redirect(303, '/verbas?ok=cancelado');
  });

  // ---------- 3. Rendimento de carnes e hortifrúti ----------

  const YIELD_OK = { salvo: 'Teste de rendimento anotado.', apagado: 'Teste apagado.' };
  const markupOf = (accountId) => (db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(accountId) || {}).markup_pct ?? 30;

  app.get('/rendimento', needLogin, (req, res) => {
    const u = req.user;
    const tests = storeRows(u, 'yield_tests', '1', [], 'tested_on DESC, id DESC');
    const products = activeProducts(u.account_id);
    const byId = new Map(products.map((p) => [p.id, p]));
    const markup = markupOf(u.account_id);
    const summary = yieldSummary(tests).map((g) => {
      const p = g.product_id ? byId.get(g.product_id) : null;
      const sale = p && p.sale_cents ? p.sale_cents : null;
      return { ...g, sale, margin: sale ? marginOnSale(g.calc.real, sale) : null, suggested: priceFromCost(g.calc.real, markup) };
    });
    send(res, {
      title: 'Rendimento de carnes e hortifrúti', user: u,
      body: views.yieldPage({
        summary, tests: tests.slice(0, 60), calcOf: yieldCalc, products, markup, today: today(), canEdit: !!u.perms.edit, saved: okMsg(YIELD_OK, req.query.ok),
        error: req.query.erro ? 'Confira: o produto, a quantidade comprada e o que sobrou para vender (maior que zero e até o que comprou), o valor pago e um dia do último ano.' : null,
      }),
    });
  });

  app.post('/rendimento', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const bought = parseQty(req.body.bought_qty);
    const usable = parseQty(req.body.usable_qty);
    const paid = parseMoney(req.body.bought_total);
    const rawBy = String(req.body.byproduct ?? '').trim();
    const by = rawBy ? parseMoney(rawBy) : 0;
    const day = dayIn(req.body.tested_on, 365);
    if (!name || !bought || !usable || usable > bought || bought > 100000 || !(paid > 0) || paid > 100000000 || by == null || by >= paid || !day) return res.redirect(303, '/rendimento?erro=1');
    db.prepare(`INSERT INTO yield_tests (account_id, store_id, product_id, name, unit, bought_qty, bought_cents, usable_qty, byproduct_cents, tested_on, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, storeIdOf(u), p ? p.id : null, name, clean(req.body.unit, 20) || 'kg', bought, paid, usable, by, day, clean(req.body.note, 120), u.name);
    activity(req, 'rendimento', `${name}: ${yieldCalc({ bought_qty: bought, bought_cents: paid, usable_qty: usable, byproduct_cents: by }).pct}%`.replace('.', ','), storeIdOf(u));
    res.redirect(303, '/rendimento?ok=salvo');
  });

  app.post('/rendimento/:tid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const t = storeRow(req.user, 'yield_tests', req.params.tid);
    if (!t) return notFound(req, res);
    db.prepare('DELETE FROM yield_tests WHERE id = ?').run(t.id);
    activity(req, 'rendimento_apagado', t.name, t.store_id);
    res.redirect(303, '/rendimento?ok=apagado');
  });

  // ---------- 4. Transferências entre lojas ----------

  const TR_OK = { enviada: 'Transferência anotada: a outra loja confirma quando chegar.', recebida: 'Recebimento confirmado.', cancelada: 'Transferência cancelada.' };
  const TR_LINES = 10;
  // Só aparecem as transferências que saem de uma loja ou chegam numa loja que a pessoa vê.
  const transfersOf = (u, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM store_transfers WHERE account_id = ?
    AND (from_store_id IN (${inList(u.storeIds)}) OR to_store_id IN (${inList(u.storeIds)})) AND (${where}) ORDER BY sent_on DESC, id DESC`)
    .all(u.account_id, ...u.storeIds, ...u.storeIds, ...args) : []);
  const transferOf = (u, id) => transfersOf(u, 'id = ?', [Number(id)])[0] || null;
  const itemsOf = (tid) => db.prepare('SELECT * FROM store_transfer_items WHERE transfer_id = ? ORDER BY id').all(tid);
  const withTotals = (t) => { const items = itemsOf(t.id); const tot = transferTotals(items); return { ...t, items, tot, total_sent: tot.sent, total_received: tot.received }; };

  app.get('/transferencias', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const list = transfersOf(u, "sent_on LIKE ? OR status = 'enviada'", [`${month}-%`]).map(withTotals);
    send(res, {
      title: 'Transferências entre lojas', user: u,
      body: views.transfersPage({
        list, balance: transferBalance(list.filter((t) => t.sent_on.startsWith(month)), (id) => storeName(u, id)), month, current: thisMonth(),
        storeName: (id) => storeName(u, id), here: u.store, others: u.allStores.filter((s) => !u.store || s.id !== u.store.id), multi: u.allStores.length > 1,
        products: activeProducts(u.account_id), lines: TR_LINES, today: today(), hereId: u.store ? u.store.id : null,
        canEdit: !!u.perms.edit && !!u.store, saved: okMsg(TR_OK, req.query.ok),
        error: req.query.erro ? 'Escolha a loja que recebe (outra loja da conta) e pelo menos um produto com quantidade maior que zero.' : null,
      }),
    });
  });

  app.post('/transferencias', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/transferencias');
    const to = u.allStores.find((s) => String(s.id) === String(req.body.to_store_id) && s.id !== u.store.id);
    const cost = lastCost(u.account_id);
    const items = [];
    let bad = false;
    for (let i = 0; i < TR_LINES; i++) {
      const p = productOf(u.account_id, req.body[`product_${i}`]);
      const name = p ? p.name : clean(req.body[`name_${i}`], 80);
      const rawQty = String(req.body[`qty_${i}`] ?? '').trim();
      if (!name && !rawQty) continue;
      const qty = parseQty(rawQty);
      const rawPrice = String(req.body[`price_${i}`] ?? '').trim();
      const price = rawPrice ? parseMoney(rawPrice) : (p ? cost(p) : null);
      if (!name || !qty || qty > 100000 || (rawPrice && price == null) || (price != null && price > 100000000)) { bad = true; break; }
      items.push({ p, name, qty, price, unit: p ? productUnit(p) : clean(req.body[`unit_${i}`], 20) || 'unidade' });
    }
    const day = dayIn(req.body.sent_on, 30);
    if (!to || bad || !items.length || !day) return res.redirect(303, '/transferencias?erro=1');
    const id = db.transaction(() => {
      const tid = db.prepare(`INSERT INTO store_transfers (account_id, from_store_id, to_store_id, sent_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(u.account_id, u.store.id, to.id, day, clean(req.body.note, 200), u.name).lastInsertRowid;
      const ins = db.prepare('INSERT INTO store_transfer_items (transfer_id, product_id, name, unit, qty, unit_cents) VALUES (?, ?, ?, ?, ?, ?)');
      for (const it of items) ins.run(tid, it.p ? it.p.id : null, it.name, it.unit, it.qty, it.price);
      return tid;
    })();
    activity(req, 'transferencia_enviada', `${u.store.name} → ${to.name}: ${items.length} ${items.length === 1 ? 'item' : 'itens'}`, u.store.id);
    res.redirect(303, `/transferencias/${id}?ok=enviada`);
  });

  app.get('/transferencias/:tid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const t = transferOf(u, req.params.tid);
    if (!t) return notFound(req, res);
    const full = withTotals(t);
    send(res, {
      title: 'Transferência entre lojas', user: u, bare: req.query.imprimir === '1',
      body: views.transferPage({
        t: full, storeName: (id) => storeName(u, id), printing: req.query.imprimir === '1',
        canReceive: !!u.perms.edit && t.status === 'enviada' && !!u.store && u.store.id === t.to_store_id,
        receiveHint: t.status === 'enviada' && (!u.store || u.store.id !== t.to_store_id) && u.storeIds.includes(t.to_store_id),
        canCancel: !!u.perms.edit && t.status === 'enviada' && u.storeIds.includes(t.from_store_id),
        saved: okMsg(TR_OK, req.query.ok), error: req.query.erro ? 'Confira as quantidades que chegaram: números de zero para cima.' : null,
      }),
    });
  });

  app.post('/transferencias/:tid(\\d+)/receber', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const t = transferOf(u, req.params.tid);
    // Confere quem está na loja que recebe (escolhida no alto da tela).
    if (!t || t.status !== 'enviada' || !u.store || u.store.id !== t.to_store_id) return notFound(req, res);
    const items = itemsOf(t.id);
    const got = [];
    for (const it of items) {
      const raw = String(req.body[`got_${it.id}`] ?? '').trim();
      const q = raw === '' ? it.qty : raw === '0' ? 0 : parseQty(raw);
      if (q == null || q > 100000) return res.redirect(303, `/transferencias/${t.id}?erro=1`);
      got.push([q, it.id]);
    }
    db.transaction(() => {
      const up = db.prepare('UPDATE store_transfer_items SET received_qty = ? WHERE id = ?');
      for (const g of got) up.run(...g);
      db.prepare("UPDATE store_transfers SET status = 'recebida', received_on = ?, received_by = ? WHERE id = ?").run(today(), u.name, t.id);
    })();
    activity(req, 'transferencia_recebida', `${storeName(u, t.from_store_id)} → ${storeName(u, t.to_store_id)}`, t.to_store_id);
    res.redirect(303, `/transferencias/${t.id}?ok=recebida`);
  });

  app.post('/transferencias/:tid(\\d+)/cancelar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const t = transferOf(u, req.params.tid);
    if (!t || t.status !== 'enviada' || !u.storeIds.includes(t.from_store_id)) return notFound(req, res);
    db.prepare("UPDATE store_transfers SET status = 'cancelada' WHERE id = ?").run(t.id);
    activity(req, 'transferencia_cancelada', `${storeName(u, t.from_store_id)} → ${storeName(u, t.to_store_id)}`, t.from_store_id);
    res.redirect(303, `/transferencias/${t.id}?ok=cancelada`);
  });

  // ---------- 5. Faturamento e Simples Nacional ----------

  const SIM_OK = { regime: 'Dados da empresa salvos.', mes: 'Faturamento do mês salvo.', vendas: 'Meses preenchidos com a soma das vendas do dia.' };
  const simplesOf = (accountId) => db.prepare('SELECT * FROM simples_settings WHERE account_id = ?').get(accountId) || { regime: 'simples', anexo: 'I', opened_month: null, unset: true };
  const revenueOf = (accountId) => new Map(db.prepare('SELECT month, amount_cents FROM revenue_months WHERE account_id = ?').all(accountId).map((r) => [r.month, r.amount_cents]));
  const salesByMonth = (accountId, from) => new Map(db.prepare(`SELECT substr(day, 1, 7) AS month, SUM(amount_cents) AS total FROM daily_sales
    WHERE account_id = ? AND day >= ? GROUP BY substr(day, 1, 7)`).all(accountId, `${from}-01`).map((r) => [r.month, r.total]));

  app.get('/simples', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const set = simplesOf(u.account_id);
    const revenue = revenueOf(u.account_id);
    const month = thisMonth();
    const months = Array.from({ length: 13 }, (_, k) => shiftMonth(month, -k));
    const sales = salesByMonth(u.account_id, months[months.length - 1]);
    send(res, {
      title: 'Faturamento e Simples Nacional', user: u,
      body: views.simplesPage({
        set, tables: SIMPLES_TABLES, month,
        rows: months.map((m) => ({ ...simplesMonth(revenue, m, set.anexo, set.opened_month), sales: sales.get(m) ?? null })),
        ytd: yearToDate(revenue, month), prevYear: yearToDate(revenue, `${Number(month.slice(0, 4)) - 1}-12`),
        canFill: months.some((m) => !revenue.has(m) && sales.has(m) && m < month), saved: okMsg(SIM_OK, req.query.ok),
        error: { regime: 'Confira o mês de abertura: um mês até o atual.', mes: 'Escreva o faturamento do mês em reais, de zero para cima.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/simples/empresa', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const opened = String(req.body.opened_month || '').trim();
    if (opened && (!isMonth(opened) || opened > thisMonth())) return res.redirect(303, '/simples?erro=regime');
    const regime = pick({ simples: 1, mei: 1 }, req.body.regime, 'simples');
    const anexo = pick({ I: 1, II: 1 }, req.body.anexo, 'I');
    db.prepare(`INSERT INTO simples_settings (account_id, regime, anexo, opened_month) VALUES (?, ?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET regime = excluded.regime, anexo = excluded.anexo, opened_month = excluded.opened_month`)
      .run(u.account_id, regime, anexo, opened || null);
    activity(req, 'simples_empresa', regime === 'mei' ? 'MEI' : `Simples, Anexo ${anexo}`);
    res.redirect(303, '/simples?ok=regime');
  });

  app.post('/simples/mes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = String(req.body.month || '').trim();
    const raw = String(req.body.amount ?? '').trim();
    if (!isMonth(month) || month > thisMonth() || month < shiftMonth(thisMonth(), -36)) return res.redirect(303, '/simples?erro=mes');
    if (!raw) {
      db.prepare('DELETE FROM revenue_months WHERE account_id = ? AND month = ?').run(u.account_id, month);
      return res.redirect(303, '/simples?ok=mes');
    }
    const amount = parseMoney(raw);
    if (amount == null || amount > 100000000000) return res.redirect(303, '/simples?erro=mes');
    db.prepare(`INSERT INTO revenue_months (account_id, month, amount_cents, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT (account_id, month) DO UPDATE SET amount_cents = excluded.amount_cents, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(u.account_id, month, amount, u.name);
    activity(req, 'faturamento_mes', `${month}: ${R(amount)}`);
    res.redirect(303, '/simples?ok=mes');
  });

  // Preenche os meses fechados que ainda estão vazios com a soma das vendas do dia (não muda o que já foi escrito).
  app.post('/simples/usar-vendas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = thisMonth();
    const from = shiftMonth(month, -12);
    const revenue = revenueOf(u.account_id);
    const sales = salesByMonth(u.account_id, from);
    const ins = db.prepare('INSERT INTO revenue_months (account_id, month, amount_cents, updated_by) VALUES (?, ?, ?, ?)');
    let n = 0;
    db.transaction(() => { for (const [m, total] of sales) if (m < month && m >= from && !revenue.has(m)) { ins.run(u.account_id, m, total, u.name); n += 1; } })();
    activity(req, 'faturamento_vendas', `${n} ${n === 1 ? 'mês' : 'meses'}`);
    res.redirect(303, '/simples?ok=vendas');
  });

  // ---------- 6. Provisão de 13º e férias ----------

  const PROV_OK = { contratacao: 'Data de contratação salva.', deposito: 'Valor guardado anotado.', apagado: 'Lançamento apagado.' };

  app.get('/provisoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = thisMonth();
    const hires = new Map(db.prepare('SELECT * FROM staff_hires WHERE account_id = ?').all(u.account_id).map((h) => [h.person_key, h]));
    const people = db.prepare('SELECT * FROM staff_salaries WHERE account_id = ? ORDER BY person COLLATE NOCASE').all(u.account_id).map((s) => {
      const h = hires.get(s.person_key);
      const prov = monthlyProvision(s.salary_cents);
      const m13 = monthsInYear(h ? h.hired_on : null, month);
      const mVac = vacationMonths(h ? h.hired_on : null, month);
      const fgts = (n13, nV) => Math.round(((prov.thirteenth * n13 + prov.vacation * nV) * 8) / 100);
      return { s, hired: h ? h.hired_on : null, prov, m13, mVac, owed: prov.thirteenth * m13 + prov.vacation * mVac + fgts(m13, mVac) };
    });
    const deposits = db.prepare('SELECT * FROM provision_deposits WHERE account_id = ? ORDER BY deposited_on DESC, id DESC').all(u.account_id);
    send(res, {
      title: 'Provisão de 13º e férias', user: u,
      body: views.provisionsPage({
        people, deposits: deposits.slice(0, 40), saved: deposits.reduce((t, d) => t + d.amount_cents, 0), month, today: today(),
        monthly: people.reduce((t, p) => t + p.prov.total, 0), owed: people.reduce((t, p) => t + p.owed, 0), saved_msg: okMsg(PROV_OK, req.query.ok),
        error: {
          contratacao: 'Escolha a pessoa e um dia de contratação até hoje.',
          deposito: 'Escreva um valor diferente de zero (use o sinal de menos para o que tirou) e um dia do último ano.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/provisoes/contratacao', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const s = db.prepare('SELECT * FROM staff_salaries WHERE account_id = ? AND person_key = ?').get(u.account_id, personKey(req.body.person));
    const day = String(req.body.hired_on || '').trim();
    if (!s || (day && (!isDay(day) || day > today() || day < '1970-01-01'))) return res.redirect(303, '/provisoes?erro=contratacao');
    if (!day) db.prepare('DELETE FROM staff_hires WHERE account_id = ? AND person_key = ?').run(u.account_id, s.person_key);
    else {
      db.prepare(`INSERT INTO staff_hires (account_id, person_key, person, hired_on) VALUES (?, ?, ?, ?)
        ON CONFLICT (account_id, person_key) DO UPDATE SET person = excluded.person, hired_on = excluded.hired_on`).run(u.account_id, s.person_key, s.person, day);
    }
    activity(req, 'provisao_contratacao', `${s.person}${day ? `: ${day}` : ''}`);
    res.redirect(303, '/provisoes?ok=contratacao');
  });

  app.post('/provisoes/guardado', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const raw = String(req.body.amount ?? '').trim();
    const negative = raw.startsWith('-') || raw.startsWith('−');
    const abs = parseMoney(raw.replace(/^[-−]/, ''));
    const day = dayIn(req.body.deposited_on, 365);
    if (!(abs > 0) || abs > 1000000000 || !day) return res.redirect(303, '/provisoes?erro=deposito');
    const amount = negative ? -abs : abs;
    db.prepare('INSERT INTO provision_deposits (account_id, deposited_on, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(u.account_id, day, amount, clean(req.body.note, 120), u.name);
    activity(req, 'provisao_guardado', R(amount));
    res.redirect(303, '/provisoes?ok=deposito');
  });

  app.post('/provisoes/guardado/:pid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const d = db.prepare('SELECT * FROM provision_deposits WHERE id = ? AND account_id = ?').get(Number(req.params.pid), req.user.account_id);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM provision_deposits WHERE id = ?').run(d.id);
    activity(req, 'provisao_guardado_apagado', R(d.amount_cents));
    res.redirect(303, '/provisoes?ok=apagado');
  });

  // ---------- 7. Banco de horas ----------

  const BANK_OK = { salvo: 'Horas lançadas.', apagado: 'Lançamento apagado.' };

  app.get('/banco-horas', needLogin, (req, res) => {
    const u = req.user;
    const entries = storeRows(u, 'hour_bank', '1', [], 'day DESC, id DESC');
    const byPerson = new Map();
    for (const e of entries) {
      const k = personKey(e.person);
      const g = byPerson.get(k) || { person: e.person, entries: [] };
      g.entries.push(e); byPerson.set(k, g);
    }
    const person = clean(req.query.pessoa, 80);
    const people = [...byPerson.values()].map((g) => ({ ...g, bank: hourBank(g.entries, today()) })).sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
    const focus = person ? people.find((g) => personKey(g.person) === personKey(person)) || null : null;
    send(res, {
      title: 'Banco de horas', user: u,
      body: views.hourBankPage({
        people, focus, recent: entries.slice(0, 30), names: peopleNames(u), today: today(), canEdit: !!u.perms.approve, saved: okMsg(BANK_OK, req.query.ok),
        error: req.query.erro ? 'Confira: o nome, um dia dos últimos 180 dias e as horas como 2:30, 2h ou 1,5. No ajuste, use o sinal de menos para tirar horas.' : null,
      }),
    });
  });

  app.post('/banco-horas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 80);
    const kind = pick(HOUR_KINDS, req.body.kind, null);
    const raw = String(req.body.hours ?? '').trim();
    const negative = /^[-−]/.test(raw);
    const minutes = parseDuration(raw.replace(/^[-−]/, ''));
    const day = dayIn(req.body.day, 180);
    if (!person || !kind || !minutes || minutes > 24 * 60 * (kind === 'ajuste' ? 30 : 1) || !day || (negative && kind !== 'ajuste')) return res.redirect(303, '/banco-horas?erro=1');
    const signed = kind === 'ajuste' ? (negative ? -minutes : minutes) : HOUR_SIGN[kind] * minutes;
    db.prepare('INSERT INTO hour_bank (account_id, store_id, person, day, kind, minutes, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, day, kind, signed, clean(req.body.note, 120), u.name);
    activity(req, 'banco_horas', `${person}: ${HOUR_KINDS[kind]}`, storeIdOf(u));
    res.redirect(303, `/banco-horas?ok=salvo&pessoa=${encodeURIComponent(person)}`);
  });

  app.post('/banco-horas/:hid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const e = storeRow(req.user, 'hour_bank', req.params.hid);
    if (!e) return notFound(req, res);
    db.prepare('DELETE FROM hour_bank WHERE id = ?').run(e.id);
    activity(req, 'banco_horas_apagado', e.person, e.store_id);
    res.redirect(303, `/banco-horas?ok=apagado&pessoa=${encodeURIComponent(e.person)}`);
  });

  // ---------- 8. Leitura do relógio de luz ----------

  const EN_OK = { relogio: 'Relógio cadastrado.', leitura: 'Leitura anotada.', tarifa: 'Tarifa salva.', apagado: 'Leitura apagada.', arquivado: 'Relógio tirado da lista.' };
  const metersOf = (u) => storeRows(u, 'energy_meters', 'archived_at IS NULL', [], 'name COLLATE NOCASE');
  const readingsOf = (mid) => db.prepare('SELECT * FROM energy_readings WHERE meter_id = ? ORDER BY day DESC').all(mid);

  app.get('/energia', needLogin, (req, res) => {
    const u = req.user;
    const meters = metersOf(u).map((m) => { const rs = readingsOf(m.id); return { m, readings: rs.slice(0, 10), stats: energyStats(rs, m.tariff), last: rs[0] || null }; });
    send(res, {
      title: 'Leitura do relógio de luz', user: u,
      body: views.energyPage({
        meters, today: today(), canEdit: !!u.perms.edit, canSetup: !!u.perms.approve, saved: okMsg(EN_OK, req.query.ok),
        error: {
          relogio: 'Escreva um nome para o relógio. A tarifa, se tiver, vai em reais por kWh, como 0,95.',
          leitura: 'Escreva o número do relógio (sem pular para trás, a não ser que o relógio tenha sido trocado) e um dia dos últimos 30 dias, um por dia.',
          tarifa: 'A tarifa vai em reais por kWh, como 0,95 ou 1,02345.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/energia/relogios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 60);
    const tariff = parseTariff(req.body.tariff);
    if (!name || Number.isNaN(tariff) || metersOf(u).length >= 20) return res.redirect(303, '/energia?erro=relogio');
    db.prepare('INSERT INTO energy_meters (account_id, store_id, name, tariff, created_by) VALUES (?, ?, ?, ?, ?)').run(u.account_id, storeIdOf(u), name, tariff, u.name);
    activity(req, 'relogio_luz', name, storeIdOf(u));
    res.redirect(303, '/energia?ok=relogio');
  });

  const meterOf = (u, id) => { const m = storeRow(u, 'energy_meters', id); return m && !m.archived_at ? m : null; };

  app.post('/energia/:mid(\\d+)/tarifa', needLogin, needApprove, (req, res) => {
    const m = meterOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    const tariff = parseTariff(req.body.tariff);
    if (Number.isNaN(tariff)) return res.redirect(303, '/energia?erro=tarifa');
    db.prepare('UPDATE energy_meters SET tariff = ? WHERE id = ?').run(tariff, m.id);
    activity(req, 'relogio_tarifa', m.name, m.store_id);
    res.redirect(303, '/energia?ok=tarifa');
  });

  app.post('/energia/:mid(\\d+)/leitura', needLogin, needEdit, (req, res) => {
    const m = meterOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    const reading = parseReading(req.body.reading);
    const day = dayIn(req.body.day, 30);
    if (reading == null || !day) return res.redirect(303, '/energia?erro=leitura');
    const before = db.prepare('SELECT reading FROM energy_readings WHERE meter_id = ? AND day < ? ORDER BY day DESC LIMIT 1').get(m.id, day);
    const after = db.prepare('SELECT reading FROM energy_readings WHERE meter_id = ? AND day > ? ORDER BY day LIMIT 1').get(m.id, day);
    const same = db.prepare('SELECT 1 FROM energy_readings WHERE meter_id = ? AND day = ?').get(m.id, day);
    if (same || (before && reading < before.reading) || (after && reading > after.reading)) return res.redirect(303, '/energia?erro=leitura');
    db.prepare('INSERT INTO energy_readings (meter_id, day, reading, created_by) VALUES (?, ?, ?, ?)').run(m.id, day, reading, req.user.name);
    activity(req, 'leitura_luz', `${m.name}: ${qtyText(reading)}`, m.store_id);
    res.redirect(303, '/energia?ok=leitura');
  });

  app.post('/energia/leituras/:rid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const r = db.prepare('SELECT * FROM energy_readings WHERE id = ?').get(Number(req.params.rid));
    const m = r && meterOf(req.user, r.meter_id);
    if (!m) return notFound(req, res);
    db.prepare('DELETE FROM energy_readings WHERE id = ?').run(r.id);
    activity(req, 'leitura_luz_apagada', `${m.name}: ${r.day}`, m.store_id);
    res.redirect(303, '/energia?ok=apagado');
  });

  app.post('/energia/:mid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const m = meterOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    db.prepare('UPDATE energy_meters SET archived_at = ? WHERE id = ?').run(nowSql(), m.id);
    activity(req, 'relogio_luz_arquivado', m.name, m.store_id);
    res.redirect(303, '/energia?ok=arquivado');
  });

  // ---------- 9. Seguros da loja ----------

  const INS_OK = { salvo: 'Apólice anotada.', sinistro: 'Sinistro anotado.', fechado: 'Sinistro atualizado.', arquivado: 'Apólice tirada da lista.' };
  const policiesOf = (u) => storeRows(u, 'insurance_policies', 'archived_at IS NULL', [], 'ends_on');
  const claimsOf = (ids) => (ids.length ? db.prepare(`SELECT * FROM insurance_claims WHERE policy_id IN (${inList(ids)}) ORDER BY happened_on DESC, id DESC`).all(...ids) : []);

  app.get('/seguros', needLogin, (req, res) => {
    const u = req.user;
    const policies = policiesOf(u);
    const claims = claimsOf(policies.map((p) => p.id));
    const renew = req.query.renovar ? storeRow(u, 'insurance_policies', req.query.renovar) : null;
    const year = today().slice(0, 4);
    send(res, {
      title: 'Seguros da loja', user: u,
      body: views.insurancePage({
        rows: policies.map((p) => ({ p, s: policyStatus(p, today()), claims: claims.filter((c) => c.policy_id === p.id) })),
        renew, renewDates: renew ? { starts: renew.ends_on, ends: sameDayNextYear(renew.ends_on) } : null,
        premiumsYear: policies.filter((p) => p.starts_on.startsWith(year)).reduce((t, p) => t + (p.premium_cents || 0), 0),
        openClaims: claims.filter((c) => c.status === 'aberto').length, today: today(), canEdit: !!u.perms.approve, saved: okMsg(INS_OK, req.query.ok),
        error: {
          apolice: 'Escreva a seguradora, o começo e o fim da vigência (o fim depois do começo, até 5 anos) e valores em reais.',
          sinistro: 'Escreva o que aconteceu e um dia até hoje.',
          fechar: 'Escolha a situação e, se foi pago, o valor recebido.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/seguros', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const insurer = clean(req.body.insurer, 80);
    const starts = String(req.body.starts_on || '').trim();
    const ends = String(req.body.ends_on || '').trim();
    const money = (k) => { const raw = String(req.body[k] ?? '').trim(); return raw ? parseMoney(raw) : ''; };
    const coverage = money('coverage'); const premium = money('premium');
    const installments = String(req.body.installments ?? '').trim() ? intIn(req.body.installments, 1, 12) : 1;
    const phone = clean(req.body.broker_phone, 30);
    if (!insurer || !isDay(starts) || !isDay(ends) || ends <= starts || daysBetween(starts, ends) > 1830 || coverage === null || premium === null || !installments
      || (phone && !/^[\d\s()+-]{8,30}$/.test(phone))) return res.redirect(303, '/seguros?erro=apolice');
    const from = req.body.renewed_from ? storeRow(u, 'insurance_policies', req.body.renewed_from) : null;
    db.transaction(() => {
      db.prepare(`INSERT INTO insurance_policies (account_id, store_id, insurer, kind, policy_number, coverage_cents, premium_cents, installments, starts_on, ends_on,
        broker, broker_phone, note, renewed_from, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(u.account_id, from ? from.store_id : storeIdOf(u), insurer, pick(POLICY_KINDS, req.body.kind, 'outro'), clean(req.body.policy_number, 40), coverage === '' ? null : coverage,
          premium === '' ? null : premium, installments, starts, ends, clean(req.body.broker, 80), phone, clean(req.body.note, 200), from ? from.id : null, u.name);
      if (from && !from.archived_at) db.prepare('UPDATE insurance_policies SET archived_at = ? WHERE id = ?').run(nowSql(), from.id);
    })();
    activity(req, from ? 'seguro_renovado' : 'seguro_anotado', `${insurer} até ${ends}`, storeIdOf(u));
    res.redirect(303, '/seguros?ok=salvo');
  });

  const policyOf = (u, id) => { const p = storeRow(u, 'insurance_policies', id); return p && !p.archived_at ? p : null; };

  app.post('/seguros/:pid(\\d+)/sinistros', needLogin, needApprove, (req, res) => {
    const p = policyOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    const desc = clean(req.body.description, 200);
    const day = dayIn(req.body.happened_on, 1830);
    const raw = String(req.body.claimed ?? '').trim();
    const claimed = raw ? parseMoney(raw) : '';
    if (!desc || !day || claimed === null) return res.redirect(303, '/seguros?erro=sinistro');
    db.prepare('INSERT INTO insurance_claims (policy_id, happened_on, description, claimed_cents, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(p.id, day, desc, claimed === '' ? null : claimed, req.user.name);
    activity(req, 'sinistro', `${p.insurer}: ${desc}`, p.store_id);
    res.redirect(303, '/seguros?ok=sinistro');
  });

  app.post('/seguros/sinistros/:cid(\\d+)/fechar', needLogin, needApprove, (req, res) => {
    const c = db.prepare('SELECT * FROM insurance_claims WHERE id = ?').get(Number(req.params.cid));
    const p = c && storeRow(req.user, 'insurance_policies', c.policy_id);
    if (!p || c.status !== 'aberto') return notFound(req, res);
    const status = pick({ pago: 1, negado: 1 }, req.body.status, null);
    const paid = status === 'pago' ? parseMoney(req.body.paid) : null;
    if (!status || (status === 'pago' && !(paid > 0))) return res.redirect(303, '/seguros?erro=fechar');
    db.prepare('UPDATE insurance_claims SET status = ?, paid_cents = ?, closed_on = ? WHERE id = ?').run(status, paid, today(), c.id);
    activity(req, 'sinistro_fechado', `${p.insurer}: ${CLAIM_STATUS[status]}`, p.store_id);
    res.redirect(303, '/seguros?ok=fechado');
  });

  app.post('/seguros/:pid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const p = policyOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    db.prepare('UPDATE insurance_policies SET archived_at = ? WHERE id = ?').run(nowSql(), p.id);
    activity(req, 'seguro_arquivado', p.insurer, p.store_id);
    res.redirect(303, '/seguros?ok=arquivado');
  });

  // ---------- 10. Chaves da loja ----------

  const KEY_OK = { chave: 'Chave cadastrada.', entregue: 'Entrega anotada.', devolvida: 'Devolução anotada.', arquivado: 'Chave tirada da lista.', copias: 'Número de cópias salvo.' };
  const keysOf = (u) => storeRows(u, 'store_keys', 'archived_at IS NULL', [], 'label COLLATE NOCASE');
  const holdersOf = (ids) => (ids.length ? db.prepare(`SELECT * FROM key_holders WHERE key_id IN (${inList(ids)}) ORDER BY given_on DESC, id DESC`).all(...ids) : []);
  const keyOf = (u, id) => { const k = storeRow(u, 'store_keys', id); return k && !k.archived_at ? k : null; };

  app.get('/chaves', needLogin, (req, res) => {
    const u = req.user;
    const keys = keysOf(u);
    const holders = holdersOf(keys.map((k) => k.id));
    send(res, {
      title: 'Chaves da loja', user: u,
      body: views.keysPage({
        rows: keys.map((k) => { const hs = holders.filter((h) => h.key_id === k.id); return { k, st: keyStatus(k, hs), history: hs.filter((h) => h.returned_on).slice(0, 5) }; }),
        byPerson: keysByPerson(keys, holders, personKey), names: peopleNames(u), today: today(), canEdit: !!u.perms.approve, saved: okMsg(KEY_OK, req.query.ok),
        error: {
          chave: 'Escreva o nome da chave (como "Porta da frente") e de 1 a 50 cópias.',
          entregue: 'Escreva com quem ficou e um dia até hoje.',
          copias: 'Escreva de 1 a 50 cópias.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/chaves', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const label = clean(req.body.label, 60);
    const copies = String(req.body.copies ?? '').trim() ? intIn(req.body.copies, 1, 50) : 1;
    if (!label || !copies || keysOf(u).length >= 100) return res.redirect(303, '/chaves?erro=chave');
    db.prepare('INSERT INTO store_keys (account_id, store_id, label, copies, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), label, copies, clean(req.body.note, 120), u.name);
    activity(req, 'chave', label, storeIdOf(u));
    res.redirect(303, '/chaves?ok=chave');
  });

  app.post('/chaves/:kid(\\d+)/copias', needLogin, needApprove, (req, res) => {
    const k = keyOf(req.user, req.params.kid);
    if (!k) return notFound(req, res);
    const copies = intIn(req.body.copies, 1, 50);
    if (!copies) return res.redirect(303, '/chaves?erro=copias');
    db.prepare('UPDATE store_keys SET copies = ? WHERE id = ?').run(copies, k.id);
    activity(req, 'chave_copias', `${k.label}: ${copies}`, k.store_id);
    res.redirect(303, '/chaves?ok=copias');
  });

  app.post('/chaves/:kid(\\d+)/entregar', needLogin, needApprove, (req, res) => {
    const k = keyOf(req.user, req.params.kid);
    if (!k) return notFound(req, res);
    const person = clean(req.body.person, 80);
    const day = dayIn(req.body.given_on, 3650);
    if (!person || !day) return res.redirect(303, '/chaves?erro=entregue');
    db.prepare('INSERT INTO key_holders (key_id, person, given_on, note, created_by) VALUES (?, ?, ?, ?, ?)').run(k.id, person, day, clean(req.body.note, 120), req.user.name);
    activity(req, 'chave_entregue', `${k.label} com ${person}`, k.store_id);
    res.redirect(303, '/chaves?ok=entregue');
  });

  app.post('/chaves/entregas/:hid(\\d+)/devolver', needLogin, needApprove, (req, res) => {
    const h = db.prepare('SELECT * FROM key_holders WHERE id = ?').get(Number(req.params.hid));
    const k = h && keyOf(req.user, h.key_id);
    if (!k || h.returned_on) return notFound(req, res);
    db.prepare('UPDATE key_holders SET returned_on = ?, returned_by = ? WHERE id = ?').run(today(), req.user.name, h.id);
    activity(req, 'chave_devolvida', `${k.label} por ${h.person}`, k.store_id);
    res.redirect(303, '/chaves?ok=devolvida');
  });

  app.post('/chaves/:kid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const k = keyOf(req.user, req.params.kid);
    if (!k) return notFound(req, res);
    db.prepare('UPDATE store_keys SET archived_at = ? WHERE id = ?').run(nowSql(), k.id);
    activity(req, 'chave_arquivada', k.label, k.store_id);
    res.redirect(303, '/chaves?ok=arquivado');
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const funds = storeRows(u, 'supplier_funds', 'canceled_at IS NULL AND due_on IS NOT NULL AND due_on < ?', [today()]);
    const got = receiptsOf(funds.map((f) => f.id));
    const lateFunds = funds.filter((f) => got.filter((r) => r.fund_id === f.id).reduce((t, r) => t + r.amount_cents, 0) < f.promised_cents).length;
    const incoming = u.store ? db.prepare(`SELECT COUNT(*) AS c FROM store_transfers WHERE account_id = ? AND status = 'enviada'
      AND to_store_id = ?`).get(u.account_id, u.store.id).c : 0;
    const policies = storeRows(u, 'insurance_policies', 'archived_at IS NULL AND ends_on BETWEEN ? AND ?', [today(), addDays(today(), 30)]).length;
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Verbas de fornecedor com o prazo vencido', href: '/verbas', n: lateFunds },
      { label: 'Transferências de outra loja esperando conferência', href: '/transferencias', n: incoming },
      { label: 'Seguros que vencem em até 30 dias', href: '/seguros', n: policies },
    ];
  };

  return { todayLinks, lineCents };
}

module.exports = { registerEscritorio };
