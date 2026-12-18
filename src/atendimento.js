'use strict';

// Décima quinta rodada: trocas com fornecedor, mercadoria consignada, reclamações de clientes, vale-presente, conferência de
// preço na gôndola, documentos da loja, contas de consumo, orçamentos de serviço, reajuste em lote do preço de venda e
// fechamento do caixa. Nada aqui manda mensagem a ninguém: o que vira crédito ou conta a pagar fica só dentro do app.

const {
  RETURN_REASONS, returnValue, returnsSummary, consignmentStatus, consignmentFits, consignmentTotals, COMPLAINT_KINDS, complaintReport,
  VOUCHER_KINDS, voucherCode, normalizeCode, voucherState, voucherTotals, expectedPrice, priceCheck, DOC_KINDS, docStatus, nextExpiry,
  UTILITIES, utilityRows, compareBids, ROUNDINGS, adjustPreview, undoPlan, closingResult, closingMonth, daysBetween,
} = require('./core/frontdesk');
const { unitCost } = require('./core/pricing');
const { lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, spMonth, shiftMonth } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { readPct } = require('./core/workshop');
const views = require('./views/atendimento');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const brDay = (day) => String(day || '').split('-').reverse().join('/');
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intOrNull = (v, max) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;
};

function registerAtendimento(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId: null, action, detail });
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => (id ? db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId) : null);
  const suppliersOf = (accountId) => db.prepare('SELECT * FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  const supplierOf = (accountId, id) => (id ? db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(id), accountId) : null);
  const storeRows = (u, table, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND (${where})`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);
  const lastCost = (accountId) => {
    const last = lastPaidFor(db, accountId);
    return (p) => { const l = last.get(p.item_key); return l ? unitCost(p, l.price_cents) : null; };
  };
  const countOf = (u, table, where, args = []) => storeRows(u, table, where, args).length;
  // O fornecedor vem da lista ou é digitado; o nome digitado que bate com um da lista usa o da lista.
  const pickSupplier = (u, body) => {
    const s = supplierOf(u.account_id, body.supplier_id);
    if (s) return { id: s.id, name: s.name };
    const name = clean(body.supplier_name, 80);
    if (!name) return null;
    const same = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND name = ? COLLATE NOCASE').get(u.account_id, name);
    return same ? { id: same.id, name: same.name } : { id: null, name };
  };

  // ---------- 1. Trocas com fornecedor ----------

  const RET_OK = { salva: 'Troca anotada. Ela fica aqui até o fornecedor resolver.', trocado: 'Marcado como trocado por mercadoria.',
    creditado: 'Virou crédito com o fornecedor. Ele aparece em Créditos com fornecedores para descontar numa conta.', recusado: 'Marcado como recusado pelo fornecedor.', apagada: 'Troca apagada.' };

  app.get('/trocas', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'supplier_returns', "status = 'aguardando' OR closed_on >= ?", [addDays(today(), -90)]);
    const cost = lastCost(u.account_id);
    const products = activeProducts(u.account_id);
    send(res, {
      title: 'Trocas com fornecedor', user: u,
      body: views.returnsPage({
        summary: returnsSummary(rows, today()),
        pending: rows.filter((r) => r.status === 'aguardando').sort((a, b) => a.separated_on.localeCompare(b.separated_on) || a.id - b.id),
        closed: rows.filter((r) => r.status !== 'aguardando').sort((a, b) => b.closed_on.localeCompare(a.closed_on) || b.id - a.id),
        products, costs: new Map(products.map((p) => [p.id, cost(p)])), suppliers: suppliersOf(u.account_id), today: today(),
        canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store,
        saved: RET_OK[req.query.ok] || null,
        error: req.query.erro === 'credito' ? 'Para virar crédito, a troca precisa de um fornecedor da lista e de um valor.'
          : req.query.erro ? 'Confira a troca: o fornecedor, o produto, uma quantidade maior que zero e um dia que não seja depois de hoje.' : null,
      }),
    });
  });

  app.post('/trocas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/trocas');
    const sup = pickSupplier(u, req.body);
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const qty = parseQty(req.body.qty);
    const rawPrice = String(req.body.unit_price ?? '').trim();
    const price = rawPrice ? parseMoney(rawPrice) : (p ? lastCost(u.account_id)(p) : null);
    const day = String(req.body.separated_on || '').trim() || today();
    const reason = Object.keys(RETURN_REASONS).includes(req.body.reason) ? req.body.reason : 'outro';
    if (!sup || !name || !qty || qty > 100000 || (rawPrice && price == null) || (price != null && price > 100000000) || !isDay(day) || day > today()
      || day < addDays(today(), -365) || countOf(u, 'supplier_returns', "status = 'aguardando'") >= 1000) return res.redirect(303, '/trocas?erro=1');
    db.prepare(`INSERT INTO supplier_returns (account_id, store_id, supplier_id, supplier_name, product_id, name, unit, qty, unit_cents, reason, note, separated_on, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, sup.id, sup.name, p ? p.id : null, name, p ? (Number(p.pack_qty) > 1 ? 'unidade' : p.unit) : clean(req.body.unit, 20) || 'unidade',
        qty, price, reason, clean(req.body.note, 200), day, u.name);
    activity(req, 'troca_anotada', `${name} (${sup.name})`, u.store.id);
    res.redirect(303, '/trocas?ok=salva');
  });

  app.post('/trocas/:rid(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const r = storeRow(u, 'supplier_returns', req.params.rid);
    if (!r) return notFound(req, res);
    const status = ['trocado', 'creditado', 'recusado'].includes(req.body.status) ? req.body.status : null;
    if (!status || r.status !== 'aguardando') return res.redirect(303, '/trocas');
    const value = returnValue(r);
    if (status === 'creditado' && (!r.supplier_id || !(value > 0) || !supplierOf(u.account_id, r.supplier_id))) return res.redirect(303, '/trocas?erro=credito');
    db.transaction(() => {
      let creditId = null;
      if (status === 'creditado') {
        creditId = db.prepare(`INSERT INTO supplier_credits (account_id, store_id, supplier_id, supplier_name, amount_cents, reason, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, r.store_id, r.supplier_id, r.supplier_name, value, `Troca: ${r.name}`.slice(0, 120), u.name).lastInsertRowid;
      }
      db.prepare('UPDATE supplier_returns SET status = ?, closed_on = ?, closed_by = ?, credit_id = ? WHERE id = ?').run(status, today(), u.name, creditId, r.id);
    })();
    activity(req, `troca_${status}`, `${r.name} (${r.supplier_name})${status === 'creditado' ? `: ${R(value)}` : ''}`, r.store_id);
    res.redirect(303, `/trocas?ok=${status}`);
  });

  app.post('/trocas/:rid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const r = storeRow(req.user, 'supplier_returns', req.params.rid);
    if (!r) return notFound(req, res);
    if (r.status !== 'aguardando') return res.redirect(303, '/trocas');
    db.prepare('DELETE FROM supplier_returns WHERE id = ?').run(r.id);
    activity(req, 'troca_apagada', `${r.name} (${r.supplier_name})`, r.store_id);
    res.redirect(303, '/trocas?ok=apagada');
  });

  // ---------- 2. Mercadoria consignada ----------

  const CON_OK = { salvo: 'Mercadoria consignada anotada.', movimento: 'Venda ou devolução anotada.', acerto: 'Acerto feito.',
    acerto_conta: 'Acerto feito e lançado em Contas a pagar.', apagado: 'Lote apagado.' };

  app.get('/consignado', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'consignments', 'settled_on IS NULL OR settled_on >= ?', [addDays(today(), -120)]);
    const open = rows.filter((c) => !c.settled_on).sort((a, b) => (a.settle_on || '9999').localeCompare(b.settle_on || '9999') || a.id - b.id);
    send(res, {
      title: 'Mercadoria consignada', user: u,
      body: views.consignmentPage({
        open: open.map((c) => ({ c, s: consignmentStatus(c, today()) })),
        settled: rows.filter((c) => c.settled_on).sort((a, b) => b.settled_on.localeCompare(a.settled_on)).map((c) => ({ c, s: consignmentStatus(c, today()) })),
        totals: consignmentTotals(rows, today()), suppliers: suppliersOf(u.account_id), today: today(),
        canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store, canSettle: !!u.perms.approve,
        saved: CON_OK[req.query.ok] || null,
        error: { 1: 'Confira: o fornecedor, o produto, a quantidade e o custo por unidade maiores que zero. O acerto, se tiver, é depois do dia em que chegou.',
          movimento: 'Não cabe: o vendido mais o devolvido não pode passar do que chegou.', acerto: 'Escolha um vencimento válido para a conta, de hoje até um ano.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/consignado', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/consignado');
    const sup = pickSupplier(u, req.body);
    const name = clean(req.body.name, 80);
    const qty = parseQty(req.body.qty);
    const cost = parseMoney(req.body.unit_cost);
    const saleRaw = String(req.body.sale ?? '').trim();
    const sale = saleRaw ? parseMoney(saleRaw) : null;
    const day = String(req.body.received_on || '').trim() || today();
    const settle = String(req.body.settle_on || '').trim() || null;
    if (!sup || !name || !qty || qty > 100000 || !(cost > 0) || cost > 100000000 || (saleRaw && !(sale > 0)) || !isDay(day) || day > today()
      || (settle && (!isDay(settle) || settle < day || daysBetween(day, settle) > 366))
      || countOf(u, 'consignments', 'settled_on IS NULL') >= 500) return res.redirect(303, '/consignado?erro=1');
    db.prepare(`INSERT INTO consignments (account_id, store_id, supplier_id, supplier_name, name, unit, received_qty, unit_cents, sale_cents, received_on, settle_on, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, sup.id, sup.name, name, clean(req.body.unit, 20) || 'unidade', qty, cost, sale, day, settle, clean(req.body.note, 200), u.name);
    activity(req, 'consignado_anotado', `${name} (${sup.name})`, u.store.id);
    res.redirect(303, '/consignado?ok=salvo');
  });

  app.post('/consignado/:cid(\\d+)/movimento', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'consignments', req.params.cid);
    if (!c) return notFound(req, res);
    if (c.settled_on) return res.redirect(303, '/consignado');
    const sold = String(req.body.sold ?? '').trim() ? parseQty(req.body.sold) : 0;
    const back = String(req.body.returned ?? '').trim() ? parseQty(req.body.returned) : 0;
    if (sold == null || back == null || (!sold && !back) || !consignmentFits(c, sold, back)) return res.redirect(303, '/consignado?erro=movimento');
    db.prepare('UPDATE consignments SET sold_qty = sold_qty + ?, returned_qty = returned_qty + ? WHERE id = ?').run(sold, back, c.id);
    activity(req, 'consignado_movimento', `${c.name}: ${sold ? `vendeu ${sold}` : ''}${sold && back ? ', ' : ''}${back ? `devolveu ${back}` : ''}`, c.store_id);
    res.redirect(303, '/consignado?ok=movimento');
  });

  app.post('/consignado/:cid(\\d+)/acerto', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const c = storeRow(u, 'consignments', req.params.cid);
    if (!c) return notFound(req, res);
    if (c.settled_on) return res.redirect(303, '/consignado');
    const s = consignmentStatus(c, today());
    const launch = !!req.body.launch && s.owed > 0;
    const due = String(req.body.due_on || '').trim() || today();
    if (launch && (!isDay(due) || due < today() || due > addDays(today(), 366))) return res.redirect(303, '/consignado?erro=acerto');
    db.transaction(() => {
      let payableId = null;
      if (launch) {
        payableId = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, note)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, c.store_id, c.supplier_name, `Acerto do consignado: ${c.name}`.slice(0, 120), due, s.owed,
          `Vendido ${String(c.sold_qty).replace('.', ',')} ${c.unit} a ${R(c.unit_cents)}`).lastInsertRowid;
      }
      db.prepare('UPDATE consignments SET settled_on = ?, settled_cents = ?, settled_by = ?, payable_id = ? WHERE id = ?').run(today(), s.owed, u.name, payableId, c.id);
    })();
    activity(req, 'consignado_acerto', `${c.name} (${c.supplier_name}): ${R(s.owed)}${s.onHand ? `, sobraram ${s.onHand} na loja` : ''}`, c.store_id);
    res.redirect(303, `/consignado?ok=${launch ? 'acerto_conta' : 'acerto'}`);
  });

  app.post('/consignado/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'consignments', req.params.cid);
    if (!c) return notFound(req, res);
    if (c.settled_on || c.sold_qty > 0 || c.returned_qty > 0) return res.redirect(303, '/consignado');
    db.prepare('DELETE FROM consignments WHERE id = ?').run(c.id);
    activity(req, 'consignado_apagado', `${c.name} (${c.supplier_name})`, c.store_id);
    res.redirect(303, '/consignado?ok=apagado');
  });

  // ---------- 3. Reclamações de clientes ----------

  const COMP_OK = { salva: 'Reclamação anotada.', resolvida: 'Reclamação marcada como resolvida.', apagada: 'Reclamação apagada.' };

  app.get('/reclamacoes', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'customer_complaints', 'heard_on >= ? OR resolved_on IS NULL', [addDays(today(), -365)]);
    send(res, {
      title: 'Reclamações de clientes', user: u,
      body: views.complaintsPage({
        report: complaintReport(rows, today()),
        open: rows.filter((r) => !r.resolved_on).sort((a, b) => b.heard_on.localeCompare(a.heard_on) || b.id - a.id),
        resolved: rows.filter((r) => r.resolved_on && r.heard_on >= addDays(today(), -90)).sort((a, b) => b.resolved_on.localeCompare(a.resolved_on) || b.id - a.id),
        products: activeProducts(u.account_id), suppliers: suppliersOf(u.account_id), today: today(),
        canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store,
        saved: COMP_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escolha ou escreva o produto, e um dia que não seja depois de hoje.' : null,
      }),
    });
  });

  app.post('/reclamacoes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/reclamacoes');
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const day = String(req.body.heard_on || '').trim() || today();
    const sup = (req.body.supplier_id || String(req.body.supplier_name || '').trim()) ? pickSupplier(u, req.body) : null;
    let supplier = sup;
    if (!supplier && p && p.preferred_supplier_id) { const ps = supplierOf(u.account_id, p.preferred_supplier_id); if (ps) supplier = { id: ps.id, name: ps.name }; }
    const kind = Object.keys(COMPLAINT_KINDS).includes(req.body.kind) ? req.body.kind : 'outro';
    if (!name || !isDay(day) || day > today() || day < addDays(today(), -365)
      || countOf(u, 'customer_complaints', 'heard_on = ?', [day]) >= 200) return res.redirect(303, '/reclamacoes?erro=1');
    db.prepare(`INSERT INTO customer_complaints (account_id, store_id, product_id, name, supplier_id, supplier_name, kind, heard_on, customer, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, p ? p.id : null, name, supplier ? supplier.id : null, supplier ? supplier.name : '', kind, day,
        clean(req.body.customer, 80), clean(req.body.note, 300), u.name);
    activity(req, 'reclamacao_anotada', `${name}: ${COMPLAINT_KINDS[kind]}`, u.store.id);
    res.redirect(303, '/reclamacoes?ok=salva');
  });

  app.post('/reclamacoes/:cid(\\d+)/resolver', needLogin, needEdit, (req, res) => {
    const r = storeRow(req.user, 'customer_complaints', req.params.cid);
    if (!r) return notFound(req, res);
    if (r.resolved_on) return res.redirect(303, '/reclamacoes');
    db.prepare('UPDATE customer_complaints SET resolved_on = ?, resolved_by = ?, action = ? WHERE id = ?').run(today(), req.user.name, clean(req.body.action, 200), r.id);
    activity(req, 'reclamacao_resolvida', r.name, r.store_id);
    res.redirect(303, '/reclamacoes?ok=resolvida');
  });

  app.post('/reclamacoes/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const r = storeRow(req.user, 'customer_complaints', req.params.cid);
    if (!r) return notFound(req, res);
    db.prepare('DELETE FROM customer_complaints WHERE id = ?').run(r.id);
    activity(req, 'reclamacao_apagada', r.name, r.store_id);
    res.redirect(303, '/reclamacoes?ok=apagada');
  });

  // ---------- 4. Vale-presente e vale-troca ----------

  const usesOf = (id) => db.prepare('SELECT * FROM gift_voucher_uses WHERE voucher_id = ? ORDER BY used_on, id').all(id);
  const withState = (v) => { const uses = usesOf(v.id); return { v, uses, state: voucherState(v, uses, today()) }; };
  const VALE_OK = { emitido: 'Vale emitido. Imprima ou anote o código para o cliente.', usado: 'Uso do vale anotado.', cancelado: 'Vale cancelado.' };

  app.get('/vales', needLogin, (req, res) => {
    const u = req.user;
    if (req.query.codigo !== undefined) {
      const code = normalizeCode(req.query.codigo);
      const v = code ? db.prepare('SELECT * FROM gift_vouchers WHERE account_id = ? AND code = ?').get(u.account_id, code) : null;
      if (v && (v.store_id == null || u.storeIds.includes(v.store_id))) return res.redirect(303, `/vales/${v.id}`);
    }
    const items = storeRows(u, 'gift_vouchers', '1').map(withState);
    const show = items.filter((x) => x.state.status === 'ativo' || x.v.issued_on >= addDays(today(), -90))
      .sort((a, b) => b.v.issued_on.localeCompare(a.v.issued_on) || b.v.id - a.v.id);
    send(res, {
      title: 'Vale-presente e vale-troca', user: u,
      body: views.vouchersPage({
        items: show, totals: voucherTotals(items), today: today(), canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store,
        notFoundCode: req.query.codigo !== undefined ? String(req.query.codigo).slice(0, 30) : null,
        error: req.query.erro ? 'Confira o vale: um valor maior que zero e, se tiver validade, um dia depois de hoje (até 2 anos).' : null,
      }),
    });
  });

  app.post('/vales', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/vales');
    const amount = parseMoney(req.body.amount);
    const kind = Object.keys(VOUCHER_KINDS).includes(req.body.kind) ? req.body.kind : 'presente';
    const exp = String(req.body.expires_on || '').trim() || null;
    if (!(amount > 0) || amount > 10000000 || (exp && (!isDay(exp) || exp <= today() || exp > addDays(today(), 731)))
      || db.prepare('SELECT COUNT(*) AS c FROM gift_vouchers WHERE account_id = ? AND issued_on = ?').get(u.account_id, today()).c >= 300) return res.redirect(303, '/vales?erro=1');
    let id = null;
    for (let i = 0; i < 5 && !id; i++) {
      const code = voucherCode();
      if (db.prepare('SELECT 1 FROM gift_vouchers WHERE account_id = ? AND code = ?').get(u.account_id, code)) continue;
      id = db.prepare(`INSERT INTO gift_vouchers (account_id, store_id, code, kind, amount_cents, customer, issued_on, expires_on, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, code, kind, amount, clean(req.body.customer, 80), today(), exp, clean(req.body.note, 200), u.name).lastInsertRowid;
      activity(req, 'vale_emitido', `${VOUCHER_KINDS[kind]} ${code}: ${R(amount)}`, u.store.id);
    }
    if (!id) return res.redirect(303, '/vales?erro=1');
    res.redirect(303, `/vales/${id}?ok=emitido`);
  });

  app.get('/vales/:vid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const v = storeRow(u, 'gift_vouchers', req.params.vid);
    if (!v) return notFound(req, res);
    const print = req.query.imprimir === '1';
    send(res, {
      title: `Vale ${v.code}`, user: u, bare: print,
      body: views.voucherPage({
        ...withState(v), print, shop: shopOf(u), today: today(), canEdit: !!u.perms.edit, canCancel: !!u.perms.approve,
        saved: VALE_OK[req.query.ok] || null,
        error: req.query.erro ? 'O valor usado tem que ser maior que zero e no máximo o saldo do vale.' : null,
      }),
    });
  });

  app.post('/vales/:vid(\\d+)/usar', needLogin, needEdit, (req, res) => {
    const v = storeRow(req.user, 'gift_vouchers', req.params.vid);
    if (!v) return notFound(req, res);
    const { state } = withState(v);
    const amount = parseMoney(req.body.amount);
    if (state.status !== 'ativo' || !(amount > 0) || amount > state.balance) return res.redirect(303, `/vales/${v.id}?erro=1`);
    db.prepare('INSERT INTO gift_voucher_uses (voucher_id, used_on, amount_cents, used_by) VALUES (?, ?, ?, ?)').run(v.id, today(), amount, req.user.name);
    activity(req, 'vale_usado', `${v.code}: ${R(amount)}, saldo ${R(state.balance - amount)}`, v.store_id);
    res.redirect(303, `/vales/${v.id}?ok=usado`);
  });

  app.post('/vales/:vid(\\d+)/cancelar', needLogin, needApprove, (req, res) => {
    const v = storeRow(req.user, 'gift_vouchers', req.params.vid);
    if (!v) return notFound(req, res);
    if (v.cancelled_on) return res.redirect(303, `/vales/${v.id}`);
    db.prepare('UPDATE gift_vouchers SET cancelled_on = ?, cancelled_by = ? WHERE id = ?').run(today(), req.user.name, v.id);
    activity(req, 'vale_cancelado', v.code, v.store_id);
    res.redirect(303, `/vales/${v.id}?ok=cancelado`);
  });

  // ---------- 5. Conferência de preço na gôndola ----------

  const promosOf = (u) => storeRows(u, 'store_promos', 'ends_on >= ? AND starts_on <= ?', [today(), today()]);
  const pendingChecks = (u) => storeRows(u, 'shelf_price_checks', 'fixed_on IS NULL AND expected_cents IS NOT NULL AND shelf_cents != expected_cents');

  app.get('/conferencia-precos', needLogin, (req, res) => {
    const u = req.user;
    const products = activeProducts(u.account_id);
    const byId = new Map(products.map((p) => [p.id, p]));
    const recent = storeRows(u, 'shelf_price_checks', 'checked_on >= ?', [addDays(today(), -30)]);
    const promos = promosOf(u);
    const storeId = u.store ? u.store.id : null;
    const row = (c) => ({ c, product: byId.get(c.product_id) || productOf(u.account_id, c.product_id), check: priceCheck(c.shelf_cents, c.expected_cents),
      now: byId.get(c.product_id) ? expectedPrice(byId.get(c.product_id), promos, today(), storeId).cents : null });
    const last = req.query.ultima ? storeRow(u, 'shelf_price_checks', req.query.ultima) : null;
    send(res, {
      title: 'Conferência de preço na gôndola', user: u,
      body: views.shelfCheckPage({
        products: products.filter((p) => p.sale_cents > 0 || promos.some((o) => o.product_id === p.id)),
        pending: pendingChecks(u).sort((a, b) => b.checked_on.localeCompare(a.checked_on) || b.id - a.id).map(row),
        recent: recent.sort((a, b) => b.id - a.id).slice(0, 40).map(row),
        last: last ? row(last) : null, okCount: recent.filter((c) => c.expected_cents != null && c.shelf_cents === c.expected_cents).length,
        canNote: !!u.perms.edit && !!u.store, canEdit: !!u.perms.edit, saved: req.query.ok === 'corrigido' ? 'Marcado como corrigido na gôndola.' : null,
        error: req.query.erro ? 'Escolha o produto e escreva o preço que está na gôndola, maior que zero.' : null,
      }),
    });
  });

  app.post('/conferencia-precos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/conferencia-precos');
    const p = productOf(u.account_id, req.body.product_id);
    const shelf = parseMoney(req.body.shelf);
    if (!p || !(shelf > 0) || shelf > 100000000 || countOf(u, 'shelf_price_checks', 'checked_on = ?', [today()]) >= 2000) return res.redirect(303, '/conferencia-precos?erro=1');
    const exp = expectedPrice(p, promosOf(u), today(), u.store.id);
    const r = db.prepare(`INSERT INTO shelf_price_checks (account_id, store_id, product_id, checked_on, shelf_cents, expected_cents, promo, checked_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, p.id, today(), shelf, exp.cents, exp.promo ? 1 : 0, u.name);
    const check = priceCheck(shelf, exp.cents);
    if (check.result !== 'ok') activity(req, 'preco_gondola_diferente', `${p.name}: gôndola ${R(shelf)}, devia ${exp.cents == null ? 'sem preço' : R(exp.cents)}`, u.store.id);
    res.redirect(303, `/conferencia-precos?ultima=${r.lastInsertRowid}`);
  });

  app.post('/conferencia-precos/:cid(\\d+)/corrigido', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'shelf_price_checks', req.params.cid);
    if (!c) return notFound(req, res);
    if (!c.fixed_on) db.prepare('UPDATE shelf_price_checks SET fixed_on = ?, fixed_by = ? WHERE id = ?').run(today(), req.user.name, c.id);
    res.redirect(303, '/conferencia-precos?ok=corrigido');
  });

  // ---------- 6. Documentos e licenças da loja ----------

  const DOC_OK = { salvo: 'Documento anotado.', renovado: 'Nova validade salva.', apagado: 'Documento apagado.' };

  app.get('/documentos-loja', needLogin, (req, res) => {
    const u = req.user;
    const docs = storeRows(u, 'store_docs', '1').map((d) => ({ d, ...docStatus(d, today()) })).sort((a, b) => a.left - b.left);
    const kind = Object.keys(DOC_KINDS).includes(req.query.tipo) ? req.query.tipo : 'alvara';
    send(res, {
      title: 'Documentos da loja', user: u,
      body: views.storeDocsPage({
        docs, today: today(), kind, suggested: nextExpiry(kind, today()), stores: u.allStores, multiStore: u.allStores.length > 1,
        canEdit: !!u.perms.edit, saved: DOC_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o nome do documento e a validade, de no máximo 10 anos para a frente.' : null,
      }),
    });
  });

  app.post('/documentos-loja', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const kind = Object.keys(DOC_KINDS).includes(req.body.kind) ? req.body.kind : 'outro';
    const name = clean(req.body.name, 80) || (kind !== 'outro' ? DOC_KINDS[kind].label : '');
    const exp = String(req.body.expires_on || '').trim();
    const storeId = req.body.store_id === 'todas' ? null : (u.storeIds.includes(Number(req.body.store_id)) ? Number(req.body.store_id) : (u.store ? u.store.id : null));
    if (!name || !isDay(exp) || exp > addDays(today(), 3660) || exp < addDays(today(), -3660)
      || db.prepare('SELECT COUNT(*) AS c FROM store_docs WHERE account_id = ?').get(u.account_id).c >= 300) return res.redirect(303, '/documentos-loja?erro=1');
    db.prepare('INSERT INTO store_docs (account_id, store_id, kind, name, number, expires_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeId, kind, name, clean(req.body.number, 60), exp, clean(req.body.note, 200), u.name);
    activity(req, 'documento_loja_anotado', `${name}: vence ${brDay(exp)}`, storeId);
    res.redirect(303, '/documentos-loja?ok=salvo');
  });

  app.post('/documentos-loja/:did(\\d+)/renovar', needLogin, needEdit, (req, res) => {
    const d = storeRow(req.user, 'store_docs', req.params.did);
    if (!d) return notFound(req, res);
    const exp = String(req.body.expires_on || '').trim();
    if (!isDay(exp) || exp <= d.expires_on || exp > addDays(today(), 3660)) return res.redirect(303, '/documentos-loja?erro=1');
    db.prepare('UPDATE store_docs SET expires_on = ?, renewed_on = ?, number = CASE WHEN ? != \'\' THEN ? ELSE number END WHERE id = ?')
      .run(exp, today(), clean(req.body.number, 60), clean(req.body.number, 60), d.id);
    activity(req, 'documento_loja_renovado', `${d.name}: até ${brDay(exp)}`, d.store_id);
    res.redirect(303, '/documentos-loja?ok=renovado');
  });

  app.post('/documentos-loja/:did(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const d = storeRow(req.user, 'store_docs', req.params.did);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM store_docs WHERE id = ?').run(d.id);
    activity(req, 'documento_loja_apagado', d.name, d.store_id);
    res.redirect(303, '/documentos-loja?ok=apagado');
  });

  // ---------- 7. Contas de consumo ----------

  app.get('/consumo', needLogin, (req, res) => {
    const u = req.user;
    const bills = u.store ? db.prepare('SELECT * FROM utility_bills WHERE store_id = ? AND account_id = ?').all(u.store.id, u.account_id) : [];
    send(res, {
      title: 'Contas de consumo', user: u,
      body: views.utilitiesPage({
        rows: utilityRows(bills), month: shiftMonth(spMonth(cfg.now()), -1), maxMonth: spMonth(cfg.now()), hasStore: !!u.store,
        canEdit: !!u.perms.edit && !!u.store,
        saved: { salva: 'Conta anotada.', apagada: 'Conta apagada.' }[req.query.ok] || null,
        error: req.query.erro ? 'Confira a conta: o tipo, o mês (não pode ser depois deste) e um valor maior que zero. O consumo, se tiver, é um número maior que zero.' : null,
      }),
    });
  });

  app.post('/consumo', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/consumo');
    const kind = Object.keys(UTILITIES).includes(req.body.kind) ? req.body.kind : null;
    const month = String(req.body.month || '').trim();
    const amount = parseMoney(req.body.amount);
    const usageRaw = String(req.body.usage ?? '').trim();
    const usage = usageRaw ? parseQty(usageRaw) : null;
    if (!kind || !isMonth(month) || month > spMonth(cfg.now()) || month < shiftMonth(spMonth(cfg.now()), -36) || !(amount > 0) || amount > 100000000
      || (usageRaw && usage == null)) return res.redirect(303, '/consumo?erro=1');
    db.prepare(`INSERT INTO utility_bills (account_id, store_id, kind, month, amount_cents, usage, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (store_id, kind, month) DO UPDATE SET amount_cents = excluded.amount_cents, usage = excluded.usage, created_by = excluded.created_by`)
      .run(u.account_id, u.store.id, kind, month, amount, UTILITIES[kind].unit ? usage : null, u.name);
    activity(req, 'conta_consumo_anotada', `${UTILITIES[kind].label} ${month}: ${R(amount)}`, u.store.id);
    res.redirect(303, '/consumo?ok=salva');
  });

  app.post('/consumo/:bid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const b = storeRow(req.user, 'utility_bills', req.params.bid);
    if (!b) return notFound(req, res);
    db.prepare('DELETE FROM utility_bills WHERE id = ?').run(b.id);
    activity(req, 'conta_consumo_apagada', `${UTILITIES[b.kind].label} ${b.month}`, b.store_id);
    res.redirect(303, '/consumo?ok=apagada');
  });

  // ---------- 8. Orçamentos de serviço ----------

  const jobOf = (u, id) => storeRow(u, 'service_jobs', id);
  const bidsOf = (jobId) => db.prepare('SELECT * FROM service_bids WHERE job_id = ? ORDER BY id').all(jobId);
  const JOB_OK = { criado: 'Serviço criado. Agora anote as propostas que receber.', proposta: 'Proposta anotada.', proposta_apagada: 'Proposta apagada.',
    escolhida: 'Proposta escolhida.', escolhida_conta: 'Proposta escolhida e lançada em Contas a pagar.', apagado: 'Serviço apagado.' };

  app.get('/orcamentos-servico', needLogin, (req, res) => {
    const u = req.user;
    const jobs = storeRows(u, 'service_jobs', '1').sort((a, b) => b.id - a.id).map((j) => {
      const bids = bidsOf(j.id);
      return { job: j, bids, cmp: compareBids(bids), chosen: bids.find((b) => b.id === j.chosen_bid_id) || null };
    });
    send(res, {
      title: 'Orçamentos de serviço', user: u,
      body: views.jobsPage({ jobs, canNote: !!u.perms.edit && !!u.store, canEdit: !!u.perms.edit, saved: JOB_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o que é o serviço.' : null }),
    });
  });

  app.post('/orcamentos-servico', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/orcamentos-servico');
    const title = clean(req.body.title, 100);
    if (!title || db.prepare('SELECT COUNT(*) AS c FROM service_jobs WHERE account_id = ?').get(u.account_id).c >= 500) return res.redirect(303, '/orcamentos-servico?erro=1');
    const r = db.prepare('INSERT INTO service_jobs (account_id, store_id, title, note, created_by) VALUES (?, ?, ?, ?, ?)').run(u.account_id, u.store.id, title, clean(req.body.note, 300), u.name);
    activity(req, 'servico_criado', title, u.store.id);
    res.redirect(303, `/orcamentos-servico/${r.lastInsertRowid}?ok=criado`);
  });

  app.get('/orcamentos-servico/:jid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const job = jobOf(u, req.params.jid);
    if (!job) return notFound(req, res);
    const bids = bidsOf(job.id);
    send(res, {
      title: job.title, user: u,
      body: views.jobPage({
        job, bids, cmp: compareBids(bids), chosen: bids.find((b) => b.id === job.chosen_bid_id) || null, today: today(),
        canEdit: !!u.perms.edit, canChoose: !!u.perms.approve, saved: JOB_OK[req.query.ok] || null,
        error: { proposta: 'Confira a proposta: quem faz, um valor maior que zero, prazo em dias e garantia em meses (números inteiros).',
          escolher: 'Escolha uma das propostas. Para lançar a conta, o vencimento é de hoje até um ano.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/orcamentos-servico/:jid(\\d+)/propostas', needLogin, needEdit, (req, res) => {
    const job = jobOf(req.user, req.params.jid);
    if (!job) return notFound(req, res);
    const provider = clean(req.body.provider, 80);
    const amount = parseMoney(req.body.amount);
    const days = intOrNull(req.body.days, 3650);
    const warranty = intOrNull(req.body.warranty_months, 240);
    if (job.chosen_bid_id || !provider || !(amount > 0) || amount > 1000000000 || days === undefined || warranty === undefined
      || bidsOf(job.id).length >= 20) return res.redirect(303, `/orcamentos-servico/${job.id}?erro=proposta`);
    db.prepare(`INSERT INTO service_bids (job_id, provider, phone, amount_cents, days, warranty_months, payment, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(job.id, provider, clean(req.body.phone, 30), amount, days, warranty, clean(req.body.payment, 80), clean(req.body.note, 200), req.user.name);
    activity(req, 'servico_proposta', `${job.title}: ${provider} ${R(amount)}`, job.store_id);
    res.redirect(303, `/orcamentos-servico/${job.id}?ok=proposta`);
  });

  app.post('/orcamentos-servico/:jid(\\d+)/propostas/:bid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const job = jobOf(req.user, req.params.jid);
    const bid = job ? bidsOf(job.id).find((b) => b.id === Number(req.params.bid)) : null;
    if (!bid) return notFound(req, res);
    if (job.chosen_bid_id) return res.redirect(303, `/orcamentos-servico/${job.id}`);
    db.prepare('DELETE FROM service_bids WHERE id = ?').run(bid.id);
    res.redirect(303, `/orcamentos-servico/${job.id}?ok=proposta_apagada`);
  });

  app.post('/orcamentos-servico/:jid(\\d+)/escolher', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const job = jobOf(u, req.params.jid);
    if (!job) return notFound(req, res);
    if (job.chosen_bid_id) return res.redirect(303, `/orcamentos-servico/${job.id}`);
    const bid = bidsOf(job.id).find((b) => b.id === Number(req.body.bid_id));
    const launch = !!req.body.launch;
    const due = String(req.body.due_on || '').trim() || today();
    if (!bid || (launch && (!isDay(due) || due < today() || due > addDays(today(), 366)))) return res.redirect(303, `/orcamentos-servico/${job.id}?erro=escolher`);
    db.transaction(() => {
      let payableId = null;
      if (launch) {
        payableId = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(u.account_id, job.store_id, bid.provider, `Serviço: ${job.title}`.slice(0, 120), due, bid.amount_cents, bid.payment).lastInsertRowid;
      }
      db.prepare('UPDATE service_jobs SET chosen_bid_id = ?, chosen_on = ?, chosen_by = ?, payable_id = ? WHERE id = ?').run(bid.id, today(), u.name, payableId, job.id);
    })();
    activity(req, 'servico_escolhido', `${job.title}: ${bid.provider} ${R(bid.amount_cents)}`, job.store_id);
    res.redirect(303, `/orcamentos-servico/${job.id}?ok=${launch ? 'escolhida_conta' : 'escolhida'}`);
  });

  app.post('/orcamentos-servico/:jid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const job = jobOf(req.user, req.params.jid);
    if (!job) return notFound(req, res);
    db.prepare('DELETE FROM service_jobs WHERE id = ?').run(job.id);
    activity(req, 'servico_apagado', job.title, job.store_id);
    res.redirect(303, '/orcamentos-servico?ok=apagado');
  });

  // ---------- 9. Reajuste em lote do preço de venda ----------

  const adjustInput = (u, src) => {
    const products = activeProducts(u.account_id).filter((p) => p.sale_cents > 0);
    const categories = [...new Set(products.map((p) => p.category || ''))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const category = src.categoria === undefined || src.categoria === '*' ? '*' : String(src.categoria);
    const rawPct = String(src.pct ?? '').trim().replace('−', '-');
    const sign = /^-/.test(rawPct) ? -1 : 1;
    const abs = rawPct ? readPct(rawPct.replace(/^[-+]/, ''), 100) : null;
    const pct = abs == null ? null : sign * abs;
    const mode = Object.keys(ROUNDINGS).includes(src.arredondar) ? src.arredondar : 'nenhum';
    const list = category === '*' ? products : products.filter((p) => (p.category || '') === category);
    return { products: list, categories, category, rawPct, pct, mode, validCat: category === '*' || categories.includes(category) };
  };
  const lastAdjustment = (acc) => db.prepare('SELECT * FROM price_adjustments WHERE account_id = ? ORDER BY id DESC LIMIT 1').get(acc);

  app.get('/precos-venda/reajuste', needLogin, (req, res) => {
    const u = req.user;
    const inp = adjustInput(u, req.query);
    const asked = inp.rawPct !== '';
    const bad = asked && (inp.pct == null || inp.pct === 0 || inp.pct < -50 || !inp.validCat);
    const rows = asked && !bad ? adjustPreview(inp.products, inp.pct, inp.mode, lastCost(u.account_id)) : null;
    const last = lastAdjustment(u.account_id);
    send(res, {
      title: 'Reajuste de preços em lote', user: u,
      body: views.adjustPage({
        ...inp, rows, canApply: !!u.perms.approve, today: today(),
        last: last ? { ...last, changes: JSON.parse(last.changes), canUndo: !last.undone_at && daysBetween(String(last.created_at).slice(0, 10), today()) <= 7 } : null,
        saved: { aplicado: `Reajuste aplicado em ${Number(req.query.n) || 0} ${Number(req.query.n) === 1 ? 'produto' : 'produtos'}.`,
          desfeito: (() => { const n = Number(req.query.n) || 0; const k = Number(req.query.k) || 0; return `Reajuste desfeito: ${n} ${n === 1 ? 'preço voltou' : 'preços voltaram'}.${k ? ` ${k} ${k === 1 ? 'produto ficou' : 'produtos ficaram'} como está porque o preço foi mudado depois.` : ''}`; })(),
          nada: 'Nenhum preço mudou com esse reajuste.' }[req.query.ok] || null,
        error: bad ? 'Escreva a porcentagem do reajuste, como 5 ou −3, entre −50 e 100, e escolha a categoria.' : null,
      }),
    });
  });

  app.post('/precos-venda/reajuste', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const inp = adjustInput(u, req.body);
    if (inp.pct == null || inp.pct === 0 || inp.pct < -50 || !inp.validCat) return res.redirect(303, '/precos-venda/reajuste?pct=x');
    const rows = adjustPreview(inp.products, inp.pct, inp.mode, () => null).filter((r) => r.changed);
    if (!rows.length) return res.redirect(303, '/precos-venda/reajuste?ok=nada');
    const upd = db.prepare(`UPDATE products SET sale_cents = ?, sale_updated_at = datetime('now') WHERE id = ? AND account_id = ?`);
    db.transaction(() => {
      for (const r of rows) upd.run(r.next, r.product.id, u.account_id);
      db.prepare('INSERT INTO price_adjustments (account_id, label, pct, rounding, changes, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(u.account_id, inp.category === '*' ? 'Todos os produtos' : (inp.category || 'Sem categoria'), inp.pct, inp.mode,
          JSON.stringify(rows.map((r) => ({ id: r.product.id, name: r.product.name, old: r.old, next: r.next }))), u.name);
    })();
    activity(req, 'reajuste_lote', `${inp.pct > 0 ? '+' : ''}${String(inp.pct).replace('.', ',')}% em ${rows.length} ${rows.length === 1 ? 'produto' : 'produtos'}`);
    res.redirect(303, `/precos-venda/reajuste?ok=aplicado&n=${rows.length}`);
  });

  app.post('/precos-venda/reajuste/:aid(\\d+)/desfazer', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const a = db.prepare('SELECT * FROM price_adjustments WHERE id = ? AND account_id = ?').get(Number(req.params.aid), u.account_id);
    if (!a) return notFound(req, res);
    const last = lastAdjustment(u.account_id);
    if (a.undone_at || last.id !== a.id || daysBetween(String(a.created_at).slice(0, 10), today()) > 7) return res.redirect(303, '/precos-venda/reajuste');
    const changes = JSON.parse(a.changes);
    const current = new Map(db.prepare(`SELECT id, sale_cents FROM products WHERE account_id = ? AND id IN (${inList(changes)})`)
      .all(u.account_id, ...changes.map((c) => c.id)).map((p) => [p.id, p.sale_cents]));
    const plan = undoPlan(changes, current);
    const upd = db.prepare(`UPDATE products SET sale_cents = ?, sale_updated_at = datetime('now') WHERE id = ? AND account_id = ?`);
    db.transaction(() => {
      for (const c of plan.back) upd.run(c.old, c.id, u.account_id);
      db.prepare("UPDATE price_adjustments SET undone_at = datetime('now'), undone_by = ? WHERE id = ?").run(u.name, a.id);
    })();
    activity(req, 'reajuste_desfeito', `${plan.back.length} ${plan.back.length === 1 ? 'preço' : 'preços'}`);
    res.redirect(303, `/precos-venda/reajuste?ok=desfeito&n=${plan.back.length}&k=${plan.kept.length}`);
  });

  // ---------- 10. Fechamento do caixa ----------

  const cashExpenses = (storeId, day) => db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM cash_expenses
    WHERE store_id = ? AND spent_on = ? AND method = 'dinheiro'`).get(storeId, day).c;

  app.get('/fechamento-caixa', needLogin, (req, res) => {
    const u = req.user;
    const day = isDay(req.query.dia) && req.query.dia <= today() && req.query.dia >= addDays(today(), -366) ? req.query.dia : today();
    const store = u.store;
    const row = store ? db.prepare('SELECT * FROM cash_closings WHERE store_id = ? AND day = ?').get(store.id, day) : null;
    const month = day.slice(0, 7);
    const monthRows = store ? db.prepare("SELECT * FROM cash_closings WHERE store_id = ? AND day LIKE ? ORDER BY day DESC").all(store.id, `${month}-%`) : [];
    const prev = store ? db.prepare('SELECT * FROM cash_closings WHERE store_id = ? AND day < ? ORDER BY day DESC LIMIT 1').get(store.id, day) : null;
    send(res, {
      title: 'Fechamento do caixa', user: u,
      body: views.closingPage({
        day, today: today(), hasStore: !!store, row, expenses: store ? cashExpenses(store.id, day) : 0, prev,
        result: row ? closingResult({ opening: row.opening_cents, cashSales: row.cash_sales_cents, withdrawals: row.withdrawals_cents, expenses: row.expenses_cents, counted: row.counted_cents }) : null,
        month: closingMonth(monthRows), monthKey: month, canEdit: !!u.perms.edit && !!store,
        saved: req.query.ok === 'salvo' ? 'Fechamento salvo.' : null,
        error: req.query.erro ? 'Confira os valores: o dinheiro contado é obrigatório, e nenhum valor pode ser negativo.' : null,
      }),
    });
  });

  app.post('/fechamento-caixa', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/fechamento-caixa');
    const day = String(req.body.day || '').trim();
    const money = (k) => { const s = String(req.body[k] ?? '').trim(); return s ? parseMoney(s) : 0; };
    const vals = { opening: money('opening'), sales: money('cash_sales'), out: money('withdrawals'), counted: parseMoney(req.body.counted) };
    if (!isDay(day) || day > today() || day < addDays(today(), -366) || Object.values(vals).some((v) => v == null || v > 1000000000)) {
      return res.redirect(303, `/fechamento-caixa?erro=1${isDay(day) ? `&dia=${day}` : ''}`);
    }
    const expenses = cashExpenses(u.store.id, day);
    db.prepare(`INSERT INTO cash_closings (account_id, store_id, day, opening_cents, cash_sales_cents, withdrawals_cents, expenses_cents, counted_cents, note, closed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (store_id, day) DO UPDATE SET opening_cents = excluded.opening_cents, cash_sales_cents = excluded.cash_sales_cents,
        withdrawals_cents = excluded.withdrawals_cents, expenses_cents = excluded.expenses_cents, counted_cents = excluded.counted_cents,
        note = excluded.note, closed_by = excluded.closed_by`)
      .run(u.account_id, u.store.id, day, vals.opening, vals.sales, vals.out, expenses, vals.counted, clean(req.body.note, 200), u.name);
    const r = closingResult({ opening: vals.opening, cashSales: vals.sales, withdrawals: vals.out, expenses, counted: vals.counted });
    activity(req, 'caixa_fechado', `${brDay(day)}: ${r.status === 'certo' ? 'bateu' : `${r.status} de ${R(Math.abs(r.diff))}`}`, u.store.id);
    res.redirect(303, `/fechamento-caixa?ok=salvo&dia=${day}`);
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => [
    ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
    { label: 'Trocas esperando o fornecedor há mais de 30 dias', href: '/trocas', n: returnsSummary(storeRows(u, 'supplier_returns', "status = 'aguardando'"), today()).old },
    { label: 'Acertos de consignado com o dia passado', href: '/consignado', n: consignmentTotals(storeRows(u, 'consignments', 'settled_on IS NULL'), today()).late },
    { label: 'Documentos da loja vencidos ou vencendo em 30 dias', href: '/documentos-loja', n: storeRows(u, 'store_docs', 'expires_on <= ?', [addDays(today(), 30)]).length },
    { label: 'Preços da gôndola diferentes do sistema', href: '/conferencia-precos', n: pendingChecks(u).length },
  ];

  return { todayLinks };
}

module.exports = { registerAtendimento };
