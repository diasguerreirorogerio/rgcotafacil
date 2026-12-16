'use strict';

// Décima rodada: encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com fornecedor, tempo de
// resposta dos fornecedores, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar antes e compras por
// pessoa da equipe. Nada aqui manda mensagem a ninguém: os textos abrem no WhatsApp e quem manda é a loja.

const {
  CUSTOMER_STATUS, customerReadyText, receiptProblems, parseTemp, visitAgenda, targetProgress, responseStats, seasonalRows,
  stockValue, aheadPlan, earlyPayment, teamPurchases,
} = require('./core/planning');
const { averageConsumption } = require('./core/consumption');
const { daysBetween } = require('./core/stock');
const { historyRows } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, parseQty, formatBRL: R, UNITS } = require('./core/money');
const { spDay, spMonth, shiftMonth, sqlToDate, toSqlUtc, isMonth, monthName } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { toCsv, csvMoney, csvNumber } = require('./core/csv');
const views = require('./views/planejamento');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
// Dia de São Paulo (UTC-3) -> início do dia em UTC, no formato do banco.
const utcStart = (day) => `${day} 03:00:00`;
const QUOTE_ACTIONS = ['cotacao_criada', 'cotacao_repetida', 'cotacao_faltas', 'cotacao_modelo', 'cotacao_agenda', 'cotacao_faltou', 'cotacao_sazonal', 'cotacao_aumento'];
const { PAY_METHODS } = require('./views/operacao');

function registerPlanejamento(app, ctx) {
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
  const pastDay = (raw) => { const d = String(raw || '').trim() || today(); return isDay(d) && d <= today() ? d : null; };
  const boughtRows = (accountId, storeIds = null, key = null) => historyRows(db, accountId, key, storeIds).filter((r) => r.bought)
    .map((r) => ({ ...r, day: spDay(sqlToDate(r.recorded_at)) }));
  const rateOf = (accountId) => (db.prepare('SELECT money_rate_bp FROM users WHERE id = ?').get(accountId) || {}).money_rate_bp ?? null;
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);

  // ---------- 1. Encomendas de clientes ----------

  const customerOrders = (u, where, args = []) => (u.storeIds.length ? db.prepare(`SELECT c.*, st.name AS store_name FROM customer_orders c
    LEFT JOIN stores st ON st.id = c.store_id WHERE c.account_id = ? AND c.store_id IN (${inList(u.storeIds)}) AND ${where}`)
    .all(u.account_id, ...u.storeIds, ...args) : []);
  const customerOrderOf = (u, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM customer_orders WHERE id = ? AND account_id = ?
    AND store_id IN (${inList(u.storeIds)})`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const OPEN_STATUS = "c.status IN ('aberta', 'pedida', 'chegou')";

  app.get('/encomendas', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const rank = { chegou: 0, aberta: 1, pedida: 2 };
    const open = customerOrders(u, OPEN_STATUS).sort((a, b) => rank[a.status] - rank[b.status]
      || (a.needed_by || '9999').localeCompare(b.needed_by || '9999') || a.id - b.id);
    const closed = customerOrders(u, "c.status IN ('entregue', 'cancelada') ORDER BY c.closed_at DESC, c.id DESC LIMIT 30");
    const shop = shopOf(u);
    send(res, {
      title: 'Encomendas de clientes', user: u,
      body: views.customerOrdersPage({
        open: open.map((c) => ({ ...c, late: !!c.needed_by && c.needed_by < day && c.status !== 'chegou', text: customerReadyText({ shop, order: c }) })),
        closed, today: day, units: UNITS, canEdit: !!u.perms.edit, canDeleteAll: !!u.perms.approve, me: u,
        storeName: u.allStores.length > 1 && u.store ? u.store.name : null,
        saved: {
          salva: 'Encomenda anotada.', situacao: 'Situação da encomenda mudada.', faltas: 'Produto posto na lista de faltas.', apagada: 'Encomenda apagada.',
        }[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o nome do cliente, o produto e uma quantidade maior que zero. Confira os valores (como 25,00) e a data.' : null,
      }),
    });
  });

  app.post('/encomendas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/encomendas');
    const customer = clean(req.body.customer, 80);
    const name = clean(req.body.name, 120);
    const qty = String(req.body.qty || '').trim() ? parseQty(req.body.qty) : 1;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    const priceRaw = String(req.body.price || '').trim();
    const depositRaw = String(req.body.deposit || '').trim();
    const price = priceRaw ? parseMoney(priceRaw) : null;
    const deposit = depositRaw ? parseMoney(depositRaw) : 0;
    const neededBy = String(req.body.needed_by || '').trim();
    if (!customer || !name || !(qty > 0) || (priceRaw && price == null) || deposit == null || (neededBy && !isDay(neededBy))
      || (price != null && deposit > price)) {
      return res.redirect(303, '/encomendas?erro=1');
    }
    const openCount = db.prepare("SELECT COUNT(*) AS c FROM customer_orders WHERE account_id = ? AND status IN ('aberta', 'pedida', 'chegou')").get(u.account_id).c;
    if (openCount >= 500) return res.redirect(303, '/encomendas?erro=1');
    db.prepare(`INSERT INTO customer_orders (account_id, store_id, customer, phone, name, qty, unit, price_cents, deposit_cents, needed_by, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, customer, clean(req.body.phone, 30), name, qty, unit, price, deposit,
      neededBy || null, clean(req.body.note, 200), u.name);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, action: 'encomenda_anotada', detail: `${customer}: ${name}` });
    res.redirect(303, '/encomendas?ok=salva');
  });

  app.post('/encomendas/:cid(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const c = customerOrderOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const status = CUSTOMER_STATUS.includes(req.body.status) ? req.body.status : null;
    if (!status) return res.redirect(303, '/encomendas?erro=1');
    const now = toSqlUtc(cfg.now());
    const arrived = status === 'chegou' ? (c.arrived_at || now) : (status === 'entregue' ? c.arrived_at || now : (status === 'cancelada' ? c.arrived_at : null));
    const closed = status === 'entregue' || status === 'cancelada' ? now : null;
    db.prepare('UPDATE customer_orders SET status = ?, arrived_at = ?, closed_at = ? WHERE id = ?').run(status, arrived, closed, c.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: c.store_id, action: 'encomenda_situacao', detail: `${c.customer}: ${c.name}, ${status}` });
    res.redirect(303, `/encomendas?ok=situacao#encomenda-${c.id}`);
  });

  app.post('/encomendas/:cid(\\d+)/faltas', needLogin, needEdit, (req, res) => {
    const c = customerOrderOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    if (!c.note_id) {
      const r = db.prepare('INSERT INTO shopping_notes (account_id, store_id, name, qty, unit, note, added_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.account_id, c.store_id, c.name, c.qty, c.unit, `Encomenda de ${c.customer}`.slice(0, 200), req.user.name);
      db.prepare('UPDATE customer_orders SET note_id = ? WHERE id = ?').run(r.lastInsertRowid, c.id);
    }
    res.redirect(303, `/encomendas?ok=faltas#encomenda-${c.id}`);
  });

  app.post('/encomendas/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = customerOrderOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    if (!req.user.perms.approve && c.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga esta encomenda.');
    db.prepare('DELETE FROM customer_orders WHERE id = ?').run(c.id);
    res.redirect(303, '/encomendas?ok=apagada');
  });

  const arrivedCount = (u) => customerOrders(u, "c.status = 'chegou'").length;

  // ---------- 2. Recebimento com temperatura ----------

  const limitsOf = (accountId) => {
    const r = db.prepare('SELECT cold_max, frozen_max FROM users WHERE id = ?').get(accountId) || {};
    return { coldMax: r.cold_max ?? 7, frozenMax: r.frozen_max ?? -12 };
  };
  const orderOf = (u, id) => (u.storeIds.length ? db.prepare(`SELECT o.*, q.store_id, q.title, s.name AS supplier FROM orders o
    JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
    WHERE o.id = ? AND q.user_id = ? AND q.store_id IN (${inList(u.storeIds)})`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const yesNo = (v) => (v === 'sim' ? 1 : v === 'nao' ? 0 : null);

  app.post('/pedidos/:oid(\\d+)/recebimento', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const o = orderOf(u, req.params.oid);
    if (!o) return notFound(req, res);
    const back = `/cotacoes/${o.quote_id}/pedidos`;
    if (o.status === 'enviado') return res.redirect(303, `${back}?erro=recebimento#pedido-${o.invite_id}`);
    const cold = parseTemp(req.body.cold_temp);
    const frozen = parseTemp(req.body.frozen_temp);
    if (Number.isNaN(cold) || Number.isNaN(frozen)) return res.redirect(303, `${back}?erro=temperatura#pedido-${o.invite_id}`);
    const r = { cold_temp: cold, frozen_temp: frozen, vehicle_ok: yesNo(req.body.vehicle), packaging_ok: yesNo(req.body.packaging) };
    const problems = receiptProblems(r, limitsOf(u.account_id));
    db.prepare(`INSERT INTO order_receipts (account_id, order_id, cold_temp, frozen_temp, vehicle_ok, packaging_ok, driver, note, problems, received_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (order_id) DO UPDATE SET cold_temp = excluded.cold_temp, frozen_temp = excluded.frozen_temp, vehicle_ok = excluded.vehicle_ok,
        packaging_ok = excluded.packaging_ok, driver = excluded.driver, note = excluded.note, problems = excluded.problems,
        received_by = excluded.received_by, created_at = datetime('now')`)
      .run(u.account_id, o.id, cold, frozen, r.vehicle_ok, r.packaging_ok, clean(req.body.driver, 60), clean(req.body.note, 200), problems.join('; '), u.name);
    logActivity(db, {
      user: u, accountId: u.account_id, storeId: o.store_id, quoteId: o.quote_id, action: 'recebimento_registrado',
      detail: `${o.supplier || 'fornecedor'}${problems.length ? `: ${problems.join('; ')}` : ', tudo certo'}`,
    });
    res.redirect(303, `${back}?ok=recebimento#pedido-${o.invite_id}`);
  });

  app.post('/recebimentos/limites', needLogin, needApprove, (req, res) => {
    const cold = parseTemp(req.body.cold_max);
    const frozen = parseTemp(req.body.frozen_max);
    if (cold == null || frozen == null || Number.isNaN(cold) || Number.isNaN(frozen) || frozen >= cold) return res.redirect(303, '/recebimentos?erro=1');
    db.prepare('UPDATE users SET cold_max = ?, frozen_max = ? WHERE id = ?').run(cold, frozen, req.user.account_id);
    accountActivity(req, 'limites_temperatura', `refrigerados até ${String(cold).replace('.', ',')} °C, congelados até ${String(frozen).replace('.', ',')} °C`);
    res.redirect(303, '/recebimentos?ok=1');
  });

  app.get('/recebimentos', needLogin, (req, res) => {
    const u = req.user;
    const days = [30, 90, 365].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const from = toSqlUtc(new Date(cfg.now().getTime() - days * 86400000));
    const rows = u.storeIds.length ? db.prepare(`SELECT r.*, o.quote_id, o.invite_id, o.delivered_at, s.name AS supplier, q.title, st.name AS store_name
      FROM order_receipts r JOIN orders o ON o.id = r.order_id JOIN quotes q ON q.id = o.quote_id
      LEFT JOIN suppliers s ON s.id = o.supplier_id LEFT JOIN stores st ON st.id = q.store_id
      WHERE r.account_id = ? AND q.store_id IN (${inList(u.storeIds)}) AND r.created_at >= ? ORDER BY r.created_at DESC`)
      .all(u.account_id, ...u.storeIds, from) : [];
    const pending = u.storeIds.length ? db.prepare(`SELECT o.id, o.quote_id, o.invite_id, o.delivered_at, s.name AS supplier FROM orders o
      JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(u.storeIds)}) AND o.status IN ('entregue', 'conferido') AND o.delivered_at >= ?
        AND NOT EXISTS (SELECT 1 FROM order_receipts r WHERE r.order_id = o.id) ORDER BY o.delivered_at DESC LIMIT 30`)
      .all(u.account_id, ...u.storeIds, toSqlUtc(new Date(cfg.now().getTime() - 14 * 86400000))) : [];
    send(res, {
      title: 'Recebimento de mercadorias', user: u,
      body: views.receiptsPage({
        rows, pending, days, limits: limitsOf(u.account_id), canEditLimits: !!u.perms.approve, multi: u.allStores.length > 1,
        saved: req.query.ok ? 'Limites de temperatura salvos. Valem para os próximos recebimentos.' : null,
        error: req.query.erro ? 'Confira os limites: números de -40 a 40, como 7 ou -12, e o dos congelados abaixo do dos refrigerados.' : null,
      }),
    });
  });

  /** No pedido entregue ou conferido: o registro do recebimento (temperatura e condições), ou o formulário para anotar. */
  const orderExtra = (req) => {
    const limits = limitsOf(req.user.account_id);
    const canEdit = !!req.user.perms.edit;
    return (o) => {
      if (!o || (o.status !== 'entregue' && o.status !== 'conferido')) return '';
      const receipt = db.prepare('SELECT * FROM order_receipts WHERE order_id = ?').get(o.id);
      return views.receiptBox({ order: o, receipt, limits, canEdit });
    };
  };

  // ---------- 3. Visitas de vendedores ----------

  const visitsOf = (accountId, supplierId = null, limit = 2000) => db.prepare(`SELECT v.*, s.name AS supplier, s.phone FROM supplier_visits v
    JOIN suppliers s ON s.id = v.supplier_id WHERE v.account_id = ?${supplierId ? ' AND v.supplier_id = ?' : ''}
    ORDER BY v.day DESC, v.id DESC LIMIT ?`).all(...(supplierId ? [accountId, supplierId, limit] : [accountId, limit]));

  app.get('/visitas', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const day = today();
    const all = visitsOf(acc);
    send(res, {
      title: 'Visitas de vendedores', user: req.user,
      body: views.visitsPage({
        agenda: visitAgenda(all, day), recent: all.slice(0, 40), suppliers: activeSuppliers(acc), today: day, me: req.user,
        canEdit: !!req.user.perms.edit, canDeleteAll: !!req.user.perms.approve, preset: Number(req.query.f) || null,
        saved: { salva: 'Visita anotada.', apagada: 'Visita apagada.' }[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o fornecedor. O dia da visita não pode ser no futuro, e a próxima visita fica no mesmo dia ou depois.' : null,
      }),
    });
  });

  app.post('/visitas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const s = supplierOf(u.account_id, req.body.supplier_id);
    const day = pastDay(req.body.day);
    const next = String(req.body.next_on || '').trim();
    if (!s || !day || (next && (!isDay(next) || next < day))) return res.redirect(303, '/visitas?erro=1');
    db.prepare('INSERT INTO supplier_visits (account_id, store_id, supplier_id, day, contact, note, next_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store ? u.store.id : null, s.id, day, clean(req.body.contact, 60) || s.contact || '', clean(req.body.note, 300), next || null, u.name);
    accountActivity(req, 'visita_anotada', `${s.name}, ${day.split('-').reverse().join('/')}`);
    const to = String(req.body.volta || '') === 'ficha' ? `/fornecedores/${s.id}#visitas` : '/visitas?ok=salva';
    res.redirect(303, to);
  });

  app.post('/visitas/:vid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const v = db.prepare('SELECT * FROM supplier_visits WHERE id = ? AND account_id = ?').get(Number(req.params.vid), req.user.account_id);
    if (!v) return notFound(req, res);
    if (!req.user.perms.approve && v.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga esta visita.');
    db.prepare('DELETE FROM supplier_visits WHERE id = ?').run(v.id);
    res.redirect(303, '/visitas?ok=apagada');
  });

  const visitsToday = (u) => visitAgenda(visitsOf(u.account_id), today()).upcoming.filter((v) => v.inDays === 0).length;

  // ---------- 4. Metas com fornecedor ----------

  /** Quanto já foi comprado do fornecedor no período: pedidos enviados e notas importadas que não estão ligadas a um pedido. */
  const boughtFrom = (accountId, supplierId, startsOn, endsOn) => {
    const from = utcStart(startsOn);
    const to = utcStart(addDays(endsOn, 1));
    const orders = db.prepare(`SELECT COALESCE(SUM(o.total_cents), 0) AS t FROM orders o JOIN quotes q ON q.id = o.quote_id
      WHERE q.user_id = ? AND o.supplier_id = ? AND o.sent_at >= ? AND o.sent_at < ?`).get(accountId, supplierId, from, to).t;
    const notes = db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS t FROM nfe_imports WHERE account_id = ? AND supplier_id = ? AND status = 'importada'
      AND order_id IS NULL AND issued_at >= ? AND issued_at < ?`).get(accountId, supplierId, from, to).t;
    return orders + notes;
  };
  const targetsOf = (accountId, supplierId = null) => {
    const day = today();
    return db.prepare(`SELECT t.*, s.name AS supplier FROM supplier_targets t JOIN suppliers s ON s.id = t.supplier_id
      WHERE t.account_id = ?${supplierId ? ' AND t.supplier_id = ?' : ''} ORDER BY t.ends_on DESC, s.name`)
      .all(...(supplierId ? [accountId, supplierId] : [accountId]))
      .map((t) => {
        const done = boughtFrom(accountId, t.supplier_id, t.starts_on, t.ends_on);
        return { ...t, done, progress: targetProgress(t, done, day) };
      });
  };

  app.get('/metas', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const day = today();
    const all = targetsOf(acc);
    const month = spMonth(cfg.now());
    send(res, {
      title: 'Metas com fornecedores', user: req.user,
      body: views.targetsPage({
        active: all.filter((t) => t.ends_on >= day).sort((a, b) => a.ends_on.localeCompare(b.ends_on)),
        ended: all.filter((t) => t.ends_on < day && t.ends_on >= addDays(day, -365)),
        suppliers: activeSuppliers(acc), today: day, defaults: { starts_on: `${month}-01`, ends_on: addDays(`${shiftMonth(month, 3)}-01`, -1) },
        canEdit: !!req.user.perms.edit, preset: Number(req.query.f) || null,
        saved: { salva: 'Meta salva.', apagada: 'Meta apagada.' }[req.query.ok] || null,
        error: req.query.erro ? 'Escolha o fornecedor, as datas (o fim depois do começo, até 2 anos) e um valor de meta maior que zero.' : null,
      }),
    });
  });

  app.post('/metas', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = supplierOf(acc, req.body.supplier_id);
    const start = String(req.body.starts_on || '').trim();
    const end = String(req.body.ends_on || '').trim();
    const target = parseMoney(req.body.target);
    if (!s || !isDay(start) || !isDay(end) || end < start || daysBetween(start, end) > 731 || !(target > 0)) return res.redirect(303, '/metas?erro=1');
    db.prepare('INSERT INTO supplier_targets (account_id, supplier_id, starts_on, ends_on, target_cents, reward, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(acc, s.id, start, end, target, clean(req.body.reward, 160), req.user.name);
    accountActivity(req, 'meta_fornecedor', `${s.name}: ${R(target)} até ${end.split('-').reverse().join('/')}`);
    res.redirect(303, '/metas?ok=salva');
  });

  app.post('/metas/:tid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const t = db.prepare('SELECT * FROM supplier_targets WHERE id = ? AND account_id = ?').get(Number(req.params.tid), req.user.account_id);
    if (!t) return notFound(req, res);
    db.prepare('DELETE FROM supplier_targets WHERE id = ?').run(t.id);
    accountActivity(req, 'meta_apagada', `${R(t.target_cents)}`);
    res.redirect(303, '/metas?ok=apagada');
  });

  // ---------- 5. Tempo de resposta dos fornecedores ----------

  app.get('/tempo-resposta', needLogin, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const from = utcStart(addDays(today(), -Math.round(months * 30.4)));
    const rows = u.storeIds.length ? db.prepare(`SELECT i.supplier_id, s.name AS supplier, q.created_at, i.responded_at, i.entered_by
      FROM invites i JOIN quotes q ON q.id = i.quote_id JOIN suppliers s ON s.id = i.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(u.storeIds)}) AND q.direct = 0 AND q.created_at >= ?`)
      .all(u.account_id, ...u.storeIds, from) : [];
    const stats = responseStats(rows.map((r) => ({
      supplier_id: r.supplier_id, supplier: r.supplier, asked_at: sqlToDate(r.created_at),
      responded_at: r.responded_at ? sqlToDate(r.responded_at) : null, entered_by: r.entered_by,
    })));
    send(res, { title: 'Tempo de resposta dos fornecedores', user: u, body: views.responsePage({ months, stats }) });
  });

  // ---------- 6. Sazonalidade ----------

  app.get('/sazonalidade', needLogin, (req, res) => {
    const u = req.user;
    const current = spMonth(cfg.now());
    const next = shiftMonth(current, 1);
    const month = isMonth(req.query.mes) && [current, next].includes(req.query.mes) ? req.query.mes : current;
    const inactive = new Set(listProducts(db, u.account_id, 5000).filter((p) => p.inactive_at).map((p) => p.item_key));
    const rows = seasonalRows(boughtRows(u.account_id, u.storeIds), month).filter((r) => !inactive.has(r.item_key)).slice(0, 200);
    send(res, {
      title: 'Sazonalidade', user: u,
      body: views.seasonalPage({
        month, current, next, rows, canEdit: !!u.perms.edit && !!u.store,
        error: req.query.erro ? 'Marque pelo menos um produto, com quantidade maior que zero.' : null,
      }),
    });
  });

  app.post('/sazonalidade/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/sazonalidade');
    const month = isMonth(req.body.mes) ? req.body.mes : spMonth(cfg.now());
    const sel = [...new Set([].concat(req.body.sel || []).map(Number))].filter((i) => Number.isInteger(i) && i >= 0 && i < 200);
    const items = [];
    for (const i of sel) {
      const name = clean(req.body[`n${i}`], 120);
      const unit = clean(req.body[`u${i}`], 20) || 'unidade';
      const qty = parseQty(req.body[`q${i}`]);
      if (name && qty > 0) items.push({ name, unit, qty });
    }
    if (!items.length) return res.redirect(303, `/sazonalidade?mes=${month}&erro=1`);
    const r = createQuote(u.account_id, u.store.id, clean(`Compras de ${monthName(month).split(' de ')[0].toLowerCase()}`, 100), (id) => addItems(id, u.account_id, items));
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_sazonal', detail: `${items.length} ${items.length === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  // ---------- 7. Valor do estoque ----------

  const stockReport = (u) => {
    const last = new Map();
    for (const r of boughtRows(u.account_id)) last.set(r.item_key, { price_cents: r.price_cents, day: r.day });
    return stockValue(activeProducts(u.account_id), last, today());
  };

  app.get('/valor-estoque', needLogin, (req, res) => {
    send(res, { title: 'Valor do estoque', user: req.user, body: views.stockValuePage({ report: stockReport(req.user), today: today() }) });
  });

  app.get('/valor-estoque.csv', needLogin, (req, res) => {
    const report = stockReport(req.user);
    const rows = [['Categoria', 'Produto', 'Unidade', 'Estoque', 'Último preço pago', 'Comprado em', 'Valor']];
    for (const c of report.categories) {
      for (const p of c.items) rows.push([c.name, p.name, p.unit, csvNumber(p.stock_qty), csvMoney(p.price_cents), p.last_day.split('-').reverse().join('/'), csvMoney(p.value)]);
    }
    for (const p of report.noPrice) rows.push([p.category || 'Sem categoria', p.name, p.unit, csvNumber(p.stock_qty), '', '', '']);
    rows.push(['Total', '', '', '', '', '', csvMoney(report.total)]);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="valor-do-estoque.csv"', 'Cache-Control': 'no-store' });
    res.send(toCsv(rows));
  });

  // ---------- 8. Comprar antes do aumento ----------

  const readPct = (raw) => {
    const t = String(raw ?? '').trim().replace('%', '').replace(',', '.');
    if (!t) return null;
    const n = Number(t);
    return /^\d+(\.\d+)?$/.test(t) && n > 0 && n <= 100 ? n : NaN;
  };

  app.get('/antes-do-aumento', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const keys = new Set(boughtRows(u.account_id).map((r) => r.item_key));
    const products = activeProducts(u.account_id).filter((p) => keys.has(p.item_key)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const p = products.find((x) => x.id === Number(req.query.produto)) || null;
    const q = req.query;
    const input = { produto: p ? p.id : '', pct: String(q.pct || ''), data: String(q.data || ''), preco: String(q.preco || ''), consumo: String(q.consumo || ''), estoque: String(q.estoque || '') };
    let plan = null; let error = null; let base = null;
    if (p) {
      const rows = boughtRows(u.account_id, null, p.item_key);
      const lastPrice = rows.length ? rows[rows.length - 1].price_cents : null;
      const avg = averageConsumption(rows, day);
      base = { lastPrice, perWeek: avg ? Math.round(avg.perWeek * 10) / 10 : null, stock: p.stock_qty ?? null, unit: p.unit };
      if (input.pct || input.data) {
        const pct = readPct(input.pct);
        const price = input.preco.trim() ? parseMoney(input.preco) : lastPrice;
        const perWeek = input.consumo.trim() ? parseQty(input.consumo) : base.perWeek;
        const stock = input.estoque.trim() ? (/^0+([,.]0*)?$/.test(input.estoque.trim()) ? 0 : parseQty(input.estoque)) : (base.stock || 0);
        if (!(pct > 0)) error = 'Informe o aumento em %, como 8 ou 12,5.';
        else if (!isDay(input.data) || input.data <= day) error = 'Informe o dia em que o aumento começa, depois de hoje.';
        else if (!(price > 0)) error = 'Informe o preço de hoje.';
        else if (!(perWeek > 0)) error = 'Sem compras suficientes para saber o consumo: informe quanto a loja vende por semana.';
        else if (stock == null || stock < 0) error = 'Confira o estoque.';
        else {
          const daysUntil = daysBetween(day, input.data);
          const rateBp = rateOf(u.account_id);
          const rows2 = aheadPlan({ price, pct, perDay: perWeek / 7, stock, daysUntil, rateBp });
          const best = rows2.reduce((a, b) => (b.net > a.net ? b : a), rows2[0]);
          plan = { rows: rows2, best: best && best.net > 0 ? best : null, price, pct, perWeek, stock, daysUntil, rateBp, day: input.data };
        }
      }
    }
    send(res, {
      title: 'Comprar antes do aumento', user: u,
      body: views.aheadPage({ products, product: p, input, base, plan, error, today: day, canQuote: !!u.perms.edit && !!u.store }),
    });
  });

  app.post('/antes-do-aumento/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/antes-do-aumento');
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.body.product_id), u.account_id);
    const qty = parseQty(req.body.qty);
    if (!p || !(qty > 0)) return res.redirect(303, '/antes-do-aumento');
    const r = createQuote(u.account_id, u.store.id, clean(`Antes do aumento: ${p.name}`, 100), (id) => addItems(id, u.account_id, [{ name: p.name, unit: p.unit, qty }]));
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: u, accountId: u.account_id, storeId: u.store.id, quoteId: r.id, action: 'cotacao_aumento', detail: `${p.name}, ${String(qty).replace('.', ',')} ${p.unit}` });
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  // ---------- 9. Desconto por pagar antes ----------

  const payWhere = (u) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(u.storeIds)}))`;
  const payableOf = (u, id) => db.prepare(`SELECT p.* FROM payables p WHERE p.id = ? AND ${payWhere(u)}`).get(Number(id), u.account_id, ...u.storeIds);
  const backToPay = (res, p, ok, from) => res.redirect(303, from === 'antecipar' ? `/contas/antecipar?ok=${ok}` : `/contas?ok=${ok}#conta-${p.id}`);

  app.post('/contas/:pid(\\d+)/desconto', needLogin, needEdit, (req, res) => {
    const p = payableOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    const from = req.body.volta === 'antecipar' ? 'antecipar' : '';
    if (p.paid_at) return backToPay(res, p, 'desconto', from);
    const raw = String(req.body.discount || '').trim();
    if (!raw) {
      db.prepare('UPDATE payables SET early_discount_cents = NULL, early_until = NULL WHERE id = ?').run(p.id);
      return backToPay(res, p, 'desconto_tirado', from);
    }
    const disc = parseMoney(raw);
    const until = String(req.body.until || '').trim();
    if (!(disc > 0) || disc >= p.amount_cents || !isDay(until) || until < today() || until > p.due_on) {
      return res.redirect(303, from ? '/contas/antecipar?erro=1' : `/contas?erro=desconto#conta-${p.id}`);
    }
    db.prepare('UPDATE payables SET early_discount_cents = ?, early_until = ? WHERE id = ?').run(disc, until, p.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: p.store_id, action: 'desconto_anotado', detail: `${p.supplier_name}: ${R(disc)} até ${until.split('-').reverse().join('/')}` });
    backToPay(res, p, 'desconto', from);
  });

  app.post('/contas/:pid(\\d+)/pagar-com-desconto', needLogin, needEdit, (req, res) => {
    const p = payableOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    const from = req.body.volta === 'antecipar' ? 'antecipar' : '';
    const day = today();
    if (p.paid_at || !(p.early_discount_cents > 0) || !p.early_until || p.early_until < day || p.early_discount_cents >= p.amount_cents) {
      return res.redirect(303, from ? '/contas/antecipar?erro=vencido' : `/contas?erro=desconto_vencido#conta-${p.id}`);
    }
    const method = PAY_METHODS.includes(req.body.method) ? req.body.method : '';
    const note = `${p.note ? `${p.note} ` : ''}Desconto de ${R(p.early_discount_cents)} por pagar antes do vencimento (valor cheio ${R(p.amount_cents)}).`.slice(0, 300);
    db.prepare(`UPDATE payables SET amount_cents = ?, early_used_cents = ?, early_discount_cents = NULL, early_until = NULL, note = ?,
      paid_at = ?, paid_by = ?, paid_on = ?, paid_method = ? WHERE id = ?`)
      .run(p.amount_cents - p.early_discount_cents, p.early_discount_cents, note, toSqlUtc(cfg.now()), req.user.name, day, method, p.id);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: p.store_id, action: 'conta_paga_desconto', detail: `${p.supplier_name}, ${R(p.amount_cents - p.early_discount_cents)} (desconto de ${R(p.early_discount_cents)})` });
    backToPay(res, p, 'desconto_pago', from);
  });

  // Se o pagamento com desconto foi desfeito, a conta volta para o valor cheio com um toque.
  app.post('/contas/:pid(\\d+)/desconto/voltar', needLogin, needEdit, (req, res) => {
    const p = payableOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    if (!p.paid_at && p.early_used_cents > 0) {
      db.prepare('UPDATE payables SET amount_cents = amount_cents + early_used_cents, early_used_cents = NULL WHERE id = ?').run(p.id);
    }
    backToPay(res, p, 'valor_cheio', '');
  });

  app.get('/contas/antecipar', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const rateBp = rateOf(u.account_id);
    const open = u.storeIds.length ? db.prepare(`SELECT p.* FROM payables p WHERE ${payWhere(u)} AND p.paid_at IS NULL AND p.amount_cents > 0
      ORDER BY p.due_on, p.id`).all(u.account_id, ...u.storeIds) : [];
    const offers = open.filter((p) => p.early_discount_cents > 0).map((p) => ({ ...p, early: earlyPayment(p, p.early_until < day ? day : p.early_until, rateBp), expired: p.early_until < day }));
    send(res, {
      title: 'Desconto por pagar antes', user: u,
      body: views.earlyPage({
        valid: offers.filter((p) => !p.expired).sort((a, b) => a.early_until.localeCompare(b.early_until)),
        expired: offers.filter((p) => p.expired),
        candidates: open.filter((p) => !(p.early_discount_cents > 0) && p.due_on >= day).slice(0, 40),
        rateBp, today: day, canEdit: !!u.perms.edit, methods: PAY_METHODS,
        saved: EARLY_OK[req.query.ok] || null,
        error: { 1: 'Confira o desconto: um valor menor que a conta e um dia de hoje até o vencimento.', vencido: 'O prazo deste desconto já passou.' }[req.query.erro] || null,
      }),
    });
  });

  const EARLY_OK = {
    desconto: 'Desconto anotado na conta.', desconto_tirado: 'Desconto tirado da conta.', desconto_pago: 'Conta paga com o desconto: o valor já saiu da conta, com uma observação.',
    valor_cheio: 'A conta voltou para o valor cheio.',
  };

  // Na tela de contas a pagar: o desconto de cada conta em aberto, com o botão de pagar com desconto.
  const earlierPayablesMore = hooks.payablesMore;
  const payablesMore = (req) => {
    const before = earlierPayablesMore ? earlierPayablesMore(req) : { rowExtra: null, box: '', saved: null, error: null };
    const day = today();
    const rateBp = rateOf(req.user.account_id);
    const canEdit = !!req.user.perms.edit;
    return {
      rowExtra: (p) => [before.rowExtra ? before.rowExtra(p) : '', views.payDiscountBox(p, {
        canEdit, today: day, methods: PAY_METHODS,
        early: p.early_discount_cents > 0 ? earlyPayment(p, p.early_until < day ? day : p.early_until, rateBp) : null,
      })],
      box: before.box,
      saved: before.saved || EARLY_OK[req.query.ok] || null,
      error: before.error || ({
        desconto: 'Confira o desconto: um valor menor que a conta e um dia de hoje até o vencimento.', desconto_vencido: 'O prazo deste desconto já passou.',
      }[req.query.erro] || null),
    };
  };

  const discountsEnding = (u) => (u.storeIds.length ? db.prepare(`SELECT COUNT(*) AS c FROM payables p WHERE ${payWhere(u)} AND p.paid_at IS NULL
    AND p.early_discount_cents > 0 AND p.early_until >= ? AND p.early_until <= ?`).get(u.account_id, ...u.storeIds, today(), addDays(today(), 2)).c : 0);

  // ---------- 10. Compras por pessoa da equipe ----------

  app.get('/compras-equipe', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const from = utcStart(addDays(today(), -Math.round(months * 30.4)));
    const ids = u.storeIds;
    const orders = ids.length ? db.prepare(`SELECT o.id, o.sent_by, o.approved_by, o.total_cents, o.freight_cents, q.direct,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = o.quote_id AND i.responded_at IS NOT NULL) AS offers
      FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) AND o.sent_at >= ?`)
      .all(u.account_id, ...ids, from) : [];
    const above = new Set(orders.length ? db.prepare(`SELECT DISTINCT l.order_id FROM order_lines l
      WHERE l.order_id IN (${inList(orders.map((o) => o.id))}) AND l.item_id IS NOT NULL
        AND l.price_cents > (SELECT MIN(p.price_cents) FROM prices p JOIN invites i ON i.id = p.invite_id
          WHERE p.item_id = l.item_id AND i.responded_at IS NOT NULL AND p.price_cents > 0)`).all(...orders.map((o) => o.id)).map((r) => r.order_id) : []);
    const quotes = new Map(db.prepare(`SELECT a.user_name, COUNT(*) AS n FROM activity a WHERE a.account_id = ? AND a.action IN (${inList(QUOTE_ACTIONS)})
      AND a.created_at >= ?${u.storeFilter ? ` AND (a.store_id IS NULL OR a.store_id IN (${inList(ids)}))` : ''} GROUP BY a.user_name`)
      .all(u.account_id, ...QUOTE_ACTIONS, from, ...(u.storeFilter ? ids : [])).filter((r) => r.user_name).map((r) => [r.user_name, r.n]));
    send(res, { title: 'Compras por pessoa', user: u, body: views.teamPage({ months, rows: teamPurchases(orders, above, quotes) }) });
  });

  // ---------- Ligações com as outras telas ----------

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
    views.supplierPlanning({
      supplier: s, visits: visitsOf(req.user.account_id, s.id, 5), targets: targetsOf(req.user.account_id, s.id).filter((t) => t.ends_on >= today()),
      canEdit: !!req.user.perms.edit, today: today(),
    })];

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => [
    ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
    { label: 'Encomendas de clientes que chegaram e esperam o cliente', href: '/encomendas', n: arrivedCount(u) },
    { label: 'Visitas de vendedores marcadas para hoje', href: '/visitas', n: visitsToday(u) },
    { label: 'Descontos por pagar antes que acabam até depois de amanhã', href: '/contas/antecipar', n: discountsEnding(u) },
  ];

  return { orderExtra, payablesMore, supplierExtra, todayLinks, arrivedCount, shopName };
}

module.exports = { registerPlanejamento };
