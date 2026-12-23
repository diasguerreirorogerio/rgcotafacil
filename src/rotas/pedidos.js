'use strict';

// Escolha dos preços, pedidos de cada cotação e a situação deles.
// O que é registrado depois deste arquivo só existe na hora do pedido: por isso aparece como ctx.nome.

const { compare } = require('../core/comparison');
const { parseQty, formatBRL: R } = require('../core/money');
const { ordersOfQuote, sendOrder, saveCheck } = require('../orders');
const { freightFor } = require('../core/split');
const { toCsv, csvMoney, csvNumber, fileName } = require('../core/csv');
const { toSqlUtc, spDay } = require('../core/dates');

function registerPedidos(app, ctx) {
  const {
    db, cfg, hooks, bothExtras, send, needApprove, log, today, needLogin, notFound, loadQuote, back, cmpOf, quotePage, shopName, v,
    clean,
  } = ctx;

  const sendCsv = (res, name, rows) => {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
    res.send(toCsv(rows));
  };

  // Comparação em planilha: um preço por fornecedor e o escolhido de cada item.
  app.get('/cotacoes/:id/comparacao.csv', needLogin, loadQuote, (req, res) => {
    const { quote, offers, items } = req.data;
    const cmp = cmpOf(req.data);
    const byId = new Map(offers.map((o) => [o.id, o]));
    const rows = [['Produto', 'Quantidade', 'Unidade', ...offers.map((o) => `Preço ${o.name}`), 'Comprar de', 'Preço escolhido', 'Subtotal']];
    for (const row of cmp.perItem) {
      const ch = row.choice;
      rows.push([
        row.item.name, csvNumber(row.item.qty), row.item.unit, ...offers.map((o) => csvMoney(row.prices[o.id])),
        ch ? byId.get(ch.offerId).name : '', ch ? csvMoney(ch.price) : '', ch ? csvMoney(Math.round(ch.price * row.item.qty)) : '',
      ]);
    }
    rows.push(['Total cotado', '', '', ...cmp.perSupplier.map((sp) => csvMoney(sp.total)), '', '', csvMoney(cmp.split)]);
    if (offers.length) {
      rows.push([]);
      rows.push(['Fornecedor', 'Prazo de entrega', 'Pagamento', 'Observação']);
      for (const o of offers) rows.push([o.name, o.delivery, o.payment, o.note]);
    }
    if (!items.length) rows.push(['A lista está vazia.']);
    sendCsv(res, fileName(`cotacao-${quote.title}`), rows);
  });

  // Escolhe de qual fornecedor comprar um item. Escolher o menor preço volta ao automático.
  app.post('/cotacoes/:id/escolha', needLogin, loadQuote, (req, res) => {
    const itemId = Number(req.body.item_id);
    const inviteId = Number(req.body.invite_id);
    const row = compare(req.data.items, req.data.offers, {}).perItem.find((r) => r.item.id === itemId);
    if (row && row.prices[inviteId] != null) {
      if (row.best && row.best.offerId === inviteId) {
        db.prepare('DELETE FROM picks WHERE quote_id = ? AND item_id = ?').run(req.data.quote.id, itemId);
      } else {
        db.prepare('INSERT OR REPLACE INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)').run(req.data.quote.id, itemId, inviteId);
      }
    }
    back(req, res, '/comparacao');
  });

  app.post('/cotacoes/:id/escolha/limpar', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM picks WHERE quote_id = ?').run(req.data.quote.id);
    back(req, res, '/comparacao');
  });

  app.get('/cotacoes/:id/pedidos', needLogin, loadQuote, (req, res) => {
    quotePage(req, res, 'pedidos', (cmp) => v.orders(req.data, cmp, {
      shop: shopName(req.user, req.data.quote), today: today(), saved: ordersOfQuote(db, req.data.quote.id), perms: req.user.perms,
      canSend: (total) => canSend(req.user, total), limit: req.user.approval_limit_cents, day: spDay(cfg.now()),
      store: ctx.loja.storeInfo(req.data.quote.store_id), extraFor: bothExtras(ctx.loja.issuesExtra(req), hooks.orderExtra(req)),
      gateFor: hooks.gateFor ? hooks.gateFor(req, cmp) : null,
    }));
  });

  // ---------- Situação dos pedidos ----------

  // Quem compra pede; quem aprova marca o pedido como enviado (é a aprovação).
  app.post('/cotacoes/:id/aprovacao', needLogin, loadQuote, (req, res) => {
    const already = !!req.data.quote.approval_requested_at;
    db.prepare(`UPDATE quotes SET approval_requested_at = datetime('now'), approval_requested_by = ? WHERE id = ?`).run(req.user.name, req.data.quote.id);
    log(req, 'aprovacao_pedida');
    if (!already) ctx.extras.notifyApprovers(req, req.data.quote, cmpOf(req.data));
    back(req, res, '/pedidos?ok=aprovacao');
  });

  // Aprovação por valor: quem aprova pode tudo; quem compra marca como enviado pedidos até o limite do dono.
  const canSend = (user, total) => user.perms.approve
    || (user.perms.edit && user.approval_limit_cents != null && total <= user.approval_limit_cents);

  app.post('/cotacoes/:id/pedidos/:inviteId/enviar', needLogin, loadQuote, (req, res) => {
    const cmp = cmpOf(req.data);
    const g = cmp.orders.find((o) => o.offer.id === Number(req.params.inviteId));
    if (!g) return back(req, res, '/pedidos');
    const full = g.total + freightFor(g.offer, g.total);
    if (!canSend(req.user, full)) {
      if (req.user.perms.edit && req.user.approval_limit_cents != null) return back(req, res, `/pedidos?erro=limite#pedido-${g.offer.id}`);
      return needApprove(req, res);
    }
    // Regras de compra da conta: mínimo de propostas e motivo quando não leva o menor preço.
    const gate = hooks.sendGate ? hooks.sendGate(req, g, cmp) : null;
    const motivo = clean(req.body.motivo, 300);
    if (gate && gate.block) return back(req, res, `/pedidos?erro=propostas#pedido-${g.offer.id}`);
    if (gate && gate.needNote && !motivo) return back(req, res, `/pedidos?erro=motivo#pedido-${g.offer.id}`);
    const id = sendOrder(db, req.data.quote.id, { ...g, quoteTitle: req.data.quote.title }, {
      by: req.user.name, now: cfg.now(), approvedBy: req.user.perms.approve ? req.user.name : '',
      accountId: req.user.account_id, storeId: req.data.quote.store_id,
    });
    if (id) {
      log(req, req.user.perms.approve ? 'pedido_enviado' : 'pedido_enviado_limite', { detail: `${g.offer.name}, ${R(full)}` });
      if (gate && motivo) {
        db.prepare('UPDATE orders SET rule_note = ? WHERE id = ?').run(motivo, id);
        log(req, 'compra_com_motivo', { detail: `${g.offer.name}: ${motivo}` });
      }
      const sent = new Set(db.prepare('SELECT invite_id FROM orders WHERE quote_id = ?').all(req.data.quote.id).map((o) => o.invite_id));
      if (cmp.orders.every((o) => sent.has(o.offer.id))) {
        db.prepare(`UPDATE quotes SET approval_requested_at = NULL, approval_requested_by = '' WHERE id = ?`).run(req.data.quote.id);
      }
    }
    back(req, res, `/pedidos?ok=enviado#pedido-${g.offer.id}`);
  });

  const loadOrder = (req, res, next) => {
    const order = ordersOfQuote(db, req.data.quote.id).find((o) => o.id === Number(req.params.orderId));
    if (!order) return notFound(req, res);
    req.order = order;
    next();
  };
  const supplierOf = (order) => (db.prepare('SELECT name FROM suppliers WHERE id = ?').get(order.supplier_id) || {}).name || '';

  app.post('/cotacoes/:id/pedidos/:orderId/entregue', needLogin, loadQuote, loadOrder, (req, res) => {
    if (req.order.status === 'enviado') {
      db.prepare(`UPDATE orders SET status = 'entregue', delivered_at = ? WHERE id = ?`).run(toSqlUtc(cfg.now()), req.order.id);
      log(req, 'pedido_entregue', { detail: supplierOf(req.order) });
    }
    back(req, res, `/pedidos?ok=entregue#pedido-${req.order.invite_id}`);
  });

  app.post('/cotacoes/:id/pedidos/:orderId/conferir', needLogin, loadQuote, loadOrder, (req, res) => {
    const input = req.body.l && typeof req.body.l === 'object' ? req.body.l : {};
    const received = {};
    for (const l of req.order.lines) {
      const row = input[`l${l.id}`];
      if (!row || typeof row !== 'object') continue;
      const q = String(row.qty ?? '').trim() === '' ? null : parseQty(row.qty) ?? (String(row.qty).trim() === '0' ? 0 : null);
      received[l.id] = { qty: q, note: clean(row.note, 200) };
    }
    const score = Number(req.body.score);
    saveCheck(db, req.order, {
      received, score: Number.isInteger(score) && score >= 1 && score <= 5 ? score : null,
      note: clean(req.body.note, 500), by: req.user.name, now: cfg.now(), accountId: req.user.account_id,
    });
    const missing = db.prepare('SELECT COUNT(*) AS c FROM order_lines WHERE order_id = ? AND qty_received < qty').get(req.order.id).c;
    log(req, 'pedido_conferido', { detail: `${supplierOf(req.order)}${missing ? `, ${missing} ${missing === 1 ? 'item faltando' : 'itens faltando'}` : ', tudo certo'}` });
    const after = db.prepare('SELECT abated_cents FROM orders WHERE id = ?').get(req.order.id);
    const abatedNow = after.abated_cents > req.order.abated_cents;
    if (abatedNow) log(req, 'falta_abatida', { detail: `${supplierOf(req.order)}, ${R(after.abated_cents)}` });
    back(req, res, `/pedidos?ok=${abatedNow ? 'abatido' : 'conferido'}#pedido-${req.order.invite_id}`);
  });

  app.post('/cotacoes/:id/pedidos/:orderId/desfazer', needLogin, loadQuote, needApprove, loadOrder, (req, res) => {
    if (req.order.status === 'enviado') {
      db.prepare('DELETE FROM orders WHERE id = ?').run(req.order.id);
      log(req, 'pedido_desfeito', { detail: supplierOf(req.order) });
    }
    back(req, res, '/pedidos?ok=desfeito');
  });

  app.get('/cotacoes/:id/pedidos/:inviteId/imprimir', needLogin, loadQuote, (req, res) => {
    const g = cmpOf(req.data).orders.find((o) => o.offer.id === Number(req.params.inviteId));
    if (!g) return notFound(req, res);
    send(res, {
      title: `Pedido ${g.offer.name}`, user: req.user, bare: true,
      body: v.printOrder(req.data, g, { shop: shopName(req.user, req.data.quote), today: today(), store: ctx.loja.storeInfo(req.data.quote.store_id) }),
    });
  });

  return { sendCsv };
}

module.exports = { registerPedidos };
