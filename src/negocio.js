'use strict';

// Oitava rodada: bonificação na resposta do fornecedor, fornecedor preferido do produto, retorno para quem não ganhou,
// pedido direto sem cotação, duplicatas e custo com impostos da NF-e, créditos com fornecedores, conferir o extrato do banco,
// indicadores de compras e vasilhames emprestados.

const { compare } = require('./core/comparison');
const { bonusRows } = require('./core/bonus');
const { lostByOffer, feedbackText } = require('./core/feedback');
const { parseStatement, methodFromMemo, matchPayables } = require('./core/statement');
const { computeIndicators } = require('./core/indicators');
const { itemKey } = require('./core/history');
const { lineTotal, parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, sqlToDate, toSqlUtc } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { listProducts } = require('./products');
const nfeImport = require('./nfe-import');
const { newToken } = require('./auth');
const { PAY_METHODS } = require('./views/operacao');
const { html } = require('./views/html');
const views = require('./views/negocio');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const nameKey = (name) => itemKey(name || '', '');
const MAX_DIRECT_LINES = 200;
const MAX_STATEMENT = 2 * 1024 * 1024;

function registerNegocio(app, ctx) {
  const {
    db, cfg, send, repo, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, hooks, saveAnswer,
    createQuote, limitRedirect, addItems, shopName,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode fazer isso.'));
  const accountActivity = (req, action, detail) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action, detail });
  const payWhere = (user) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(user.storeIds)}))`;
  const activeSuppliers = (accountId) => db.prepare('SELECT id, name, phone FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(accountId);
  const canChoose = (req) => !!req.user.perms.edit && req.data.quote.status === 'aberta';

  // Grava escolhas da comparação: a do menor preço simples não precisa de escolha manual.
  const setPicks = (req, wanted) => {
    const plain = compare(req.data.items, req.data.offers, {}).perItem;
    const del = db.prepare('DELETE FROM picks WHERE quote_id = ? AND item_id = ?');
    const put = db.prepare('INSERT OR REPLACE INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)');
    let n = 0;
    db.transaction(() => {
      for (const [itemId, inviteId] of wanted) {
        const row = plain.find((r) => r.item.id === itemId);
        if (!row || row.prices[inviteId] == null) continue;
        if (row.best && row.best.offerId === inviteId) del.run(req.data.quote.id, itemId); else put.run(req.data.quote.id, itemId, inviteId);
        n++;
      }
    })();
    return n;
  };

  // ---------- 1. Bonificação ----------

  app.post('/cotacoes/:id/bonificacao', needLogin, loadQuote, (req, res) => {
    if (!canChoose(req)) return back(req, res, '/comparacao');
    const { items, offers, picks } = req.data;
    const cmp = compare(items, offers, picks);
    const rows = bonusRows(items, offers, cmp.perItem).filter((r) => r.changes);
    const n = setPicks(req, rows.map((r) => [r.item.id, r.best.offerId]));
    if (n) log(req, 'escolha_bonificacao', { detail: `${n} ${n === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${req.data.quote.id}/comparacao?ok=bonificacao`);
  });

  // ---------- 2. Fornecedor preferido do produto ----------

  const preferredOf = (accountId) => new Map(db.prepare(`SELECT item_key, preferred_supplier_id FROM products
    WHERE account_id = ? AND preferred_supplier_id IS NOT NULL AND inactive_at IS NULL`).all(accountId).map((p) => [p.item_key, p.preferred_supplier_id]));

  /** Itens da cotação com fornecedor preferido: [{ item, pref (oferta ou null), prefName, price, choice, diff }]. */
  const preferredRows = (req, cmp) => {
    const prefs = preferredOf(req.user.account_id);
    if (!prefs.size) return [];
    const names = new Map(db.prepare('SELECT id, name FROM suppliers WHERE user_id = ?').all(req.user.account_id).map((s) => [s.id, s.name]));
    const out = [];
    for (const row of cmp.perItem) {
      const sid = prefs.get(itemKey(row.item.name, row.item.unit));
      if (!sid) continue;
      const pref = req.data.offers.find((o) => o.supplier_id === sid) || null;
      const price = pref ? row.prices[pref.id] : null;
      const chosen = row.choice ? req.data.offers.find((o) => o.id === row.choice.offerId) : null;
      if (pref && row.choice && row.choice.offerId === pref.id) continue;
      const invited = req.data.invites.some((i) => i.supplier_id === sid);
      out.push({
        item: row.item, pref, prefName: names.get(sid) || 'fornecedor apagado', invited, price, chosen, choicePrice: row.choice ? row.choice.price : null,
        diff: price != null && row.choice ? lineTotal(price, row.item.qty) - lineTotal(row.choice.price, row.item.qty) : null,
      });
    }
    return out;
  };

  app.post('/cotacoes/:id/preferidos', needLogin, loadQuote, (req, res) => {
    if (!canChoose(req)) return back(req, res, '/comparacao');
    const { items, offers, picks } = req.data;
    const rows = preferredRows(req, compare(items, offers, picks)).filter((r) => r.pref && r.price != null);
    const n = setPicks(req, rows.map((r) => [r.item.id, r.pref.id]));
    if (n) log(req, 'escolha_preferidos', { detail: `${n} ${n === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${req.data.quote.id}/comparacao?ok=preferidos`);
  });

  app.get('/produtos/preferidos', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const products = listProducts(db, acc, 2000).filter((p) => !p.inactive_at).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    // Quem vendeu por último cada produto, como dica.
    const last = new Map(db.prepare(`SELECT item_key, supplier_name, MAX(recorded_at) AS at FROM price_history
      WHERE account_id = ? AND bought = 1 GROUP BY item_key`).all(acc).map((r) => [r.item_key, r.supplier_name]));
    send(res, {
      title: 'Fornecedor preferido', user: req.user,
      flash: req.query.ok ? `Fornecedores preferidos salvos${Number(req.query.n) ? ` (${Number(req.query.n)} ${Number(req.query.n) === 1 ? 'mudança' : 'mudanças'})` : ''}.` : null,
      body: views.preferredPage({ products, suppliers: activeSuppliers(acc), last, canEdit: !!req.user.perms.edit }),
    });
  });

  app.post('/produtos/preferidos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const input = req.body.pref && typeof req.body.pref === 'object' ? req.body.pref : {};
    const valid = new Set(activeSuppliers(acc).map((s) => s.id));
    const products = db.prepare('SELECT id, preferred_supplier_id FROM products WHERE account_id = ?').all(acc);
    const up = db.prepare('UPDATE products SET preferred_supplier_id = ? WHERE id = ?');
    let n = 0;
    db.transaction(() => {
      for (const p of products) {
        if (!(`p${p.id}` in input)) continue;
        const sid = Number(input[`p${p.id}`]);
        const next = valid.has(sid) ? sid : null;
        if (next !== p.preferred_supplier_id) { up.run(next, p.id); n++; }
      }
    })();
    if (n) accountActivity(req, 'preferidos_salvos', `${n} ${n === 1 ? 'produto' : 'produtos'}`);
    res.redirect(303, `/produtos/preferidos?ok=1&n=${n}`);
  });

  // ---------- Quadros a mais da comparação: bonificação, preferidos e retorno para quem não ganhou ----------

  const comparisonCards = (req, cmp) => {
    const { quote, items, offers } = req.data;
    const can = canChoose(req);
    const bonus = bonusRows(items, offers, cmp.perItem);
    const prefs = preferredRows(req, cmp);
    const shop = shopName(req.user, quote);
    const feedback = offers.length >= 2 ? lostByOffer(offers, cmp.perItem).map((f) => {
      const text = feedbackText({ shop, title: quote.title, supplierName: f.offer.name, won: f.won, lost: f.lost });
      return { ...f, text };
    }) : [];
    return html`${views.bonusCard({ quoteId: quote.id, rows: bonus, canChoose: can })}${views.preferredCard({ quoteId: quote.id, rows: prefs, canChoose: can })}${views.feedbackCard({ rows: feedback })}`;
  };

  // ---------- 4. Pedido direto, sem cotação ----------

  /** Último preço pago a este fornecedor por produto (item_key -> centavos), e o de qualquer fornecedor quando ele nunca vendeu. */
  // Vale o histórico das cotações encerradas e também os pedidos já enviados (a cotação pode ainda estar aberta).
  const lastPrices = (accountId, supplierId) => {
    const hist = db.prepare(`SELECT item_key, supplier_id, price_cents, recorded_at AS at FROM price_history WHERE account_id = ? AND bought = 1`).all(accountId);
    const sent = db.prepare(`SELECT l.name, l.unit, o.supplier_id, l.price_cents, o.sent_at AS at FROM order_lines l JOIN orders o ON o.id = l.order_id
      JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ?`).all(accountId).map((r) => ({ ...r, item_key: itemKey(r.name, r.unit) }));
    const rows = [...hist, ...sent].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const mine = new Map(); const any = new Map();
    for (const r of rows) { any.set(r.item_key, r.price_cents); if (r.supplier_id === supplierId) mine.set(r.item_key, r.price_cents); }
    return { mine, any };
  };

  const directPage = (req, res, { error = null, values = {} } = {}, status = 200) => {
    const acc = req.user.account_id;
    const suppliers = activeSuppliers(acc);
    const sid = Number(values.supplier_id || req.query.f);
    const supplier = suppliers.find((s) => s.id === sid) || null;
    let products = []; let terms = { payment: '', delivery: '' };
    if (supplier) {
      const { mine, any } = lastPrices(acc, supplier.id);
      const prefs = preferredOf(acc);
      // Preço combinado com o fornecedor (nona rodada) vem antes do último preço pago.
      const agreed = hooks.agreedPrices ? hooks.agreedPrices(acc, supplier.id) : new Map();
      products = listProducts(db, acc, 2000).filter((p) => !p.inactive_at).map((p) => ({
        ...p, lastMine: mine.get(p.item_key) ?? null, lastAny: any.get(p.item_key) ?? null, preferred: prefs.get(p.item_key) === supplier.id,
        agreed: agreed.get(p.item_key) ?? null,
      })).sort((a, b) => (b.preferred - a.preferred) || ((b.agreed != null) - (a.agreed != null)) || ((b.lastMine != null) - (a.lastMine != null))
        || a.name.localeCompare(b.name, 'pt-BR'));
      terms = db.prepare(`SELECT payment, delivery FROM orders WHERE supplier_id = ? ORDER BY id DESC LIMIT 1`).get(supplier.id) || terms;
    }
    send(res, {
      title: 'Pedido direto', user: req.user,
      body: views.directPage({ suppliers, supplier, products, terms, error, values, canEdit: !!req.user.perms.edit && !!req.user.store }),
    }, status);
  };

  app.get('/pedido-direto', needLogin, (req, res) => directPage(req, res));

  app.post('/pedido-direto', needLogin, needEdit, (req, res) => {
    if (!req.user.store) return res.redirect('/cotacoes');
    const acc = req.user.account_id;
    const supplier = activeSuppliers(acc).find((s) => s.id === Number(req.body.supplier_id));
    if (!supplier) return directPage(req, res, { error: 'Escolha o fornecedor.', values: req.body }, 400);
    const input = req.body.l && typeof req.body.l === 'object' ? req.body.l : {};
    const byId = new Map(listProducts(db, acc, 5000).map((p) => [p.id, p]));
    const lines = [];
    let bad = 0;
    for (const [k, row] of Object.entries(input)) {
      if (!row || typeof row !== 'object' || row.on !== 'on') continue;
      const p = byId.get(Number(k.replace(/^p/, '')));
      if (!p) continue;
      const qty = parseQty(row.qty);
      const price = parseMoney(row.preco);
      if (!qty || price == null) { bad++; continue; }
      lines.push({ name: p.name, unit: p.unit, qty, category: p.category || '', price });
      if (lines.length >= MAX_DIRECT_LINES) break;
    }
    if (bad) return directPage(req, res, { error: `${bad === 1 ? 'Um produto marcado está' : `${bad} produtos marcados estão`} sem quantidade ou sem preço.`, values: req.body }, 400);
    if (!lines.length) return directPage(req, res, { error: 'Marque pelo menos um produto, com quantidade e preço.', values: req.body }, 400);
    const title = clean(req.body.title, 100) || `Pedido direto: ${supplier.name}`;
    let token = null;
    const r = createQuote(acc, req.user.store.id, title, (quoteId) => {
      db.prepare('UPDATE quotes SET direct = 1 WHERE id = ?').run(quoteId);
      token = newToken();
      db.prepare('INSERT INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)').run(quoteId, supplier.id, token);
    });
    if (r.error) return limitRedirect(res, r);
    addItems(r.id, acc, lines);
    const data = repo.byToken(token);
    const price = {};
    data.items.forEach((it, i) => { price[`i${it.id}`] = String(lines[i].price / 100).replace('.', ','); });
    saveAnswer(data, { price, payment: req.body.payment, delivery: req.body.delivery, note: '' }, { enteredBy: req.user.name });
    // Quem anotou já viu a resposta: ela não conta como resposta nova.
    db.prepare("UPDATE invites SET seen_at = responded_at WHERE token = ?").run(token);
    logActivity(db, { user: req.user, accountId: acc, storeId: req.user.store.id, quoteId: r.id, action: 'pedido_direto', detail: `${supplier.name}, ${lines.length} ${lines.length === 1 ? 'item' : 'itens'}` });
    res.redirect(303, `/cotacoes/${r.id}/pedidos?ok=direto`);
  });

  // ---------- 5 e 6. Duplicatas e custo com impostos da NF-e ----------

  const loadNote = (req, res, next) => {
    const imp = nfeImport.loadImport(db, Number(req.params.nid), req.user.account_id);
    if (!imp || (req.user.storeFilter && !req.user.storeFilter.includes(imp.store_id))) return notFound(req, res);
    req.note = imp;
    next();
  };

  const orderOpen = (orderId) => (orderId ? db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payables
    WHERE order_id = ? AND paid_at IS NULL AND nfe_id IS NULL`).get(orderId) : { n: 0, total: 0 });

  /** Quadro a mais na tela da nota: custo com impostos (antes de gravar) e duplicatas (depois). */
  const noteExtra = (req, imp) => {
    if (imp.status !== 'importada') {
      return views.noteCostCard({ imp, real: req.query.custo === 'real', dups: imp.dups });
    }
    const launched = db.prepare('SELECT * FROM payables WHERE nfe_id = ? ORDER BY due_on, id').all(imp.id);
    return views.noteDupsCard({
      imp, launched, open: orderOpen(imp.order_id), canEdit: !!req.user.perms.edit, saved: req.query.ok === 'duplicatas' ? Number(req.query.n) || 0 : null,
    });
  };

  app.post('/notas/:nid/duplicatas', needLogin, needEdit, loadNote, (req, res) => {
    const imp = req.note;
    if (imp.status !== 'importada' || !imp.dups.length) return res.redirect(303, `/notas/${imp.id}`);
    if (db.prepare('SELECT COUNT(*) AS n FROM payables WHERE nfe_id = ?').get(imp.id).n) return res.redirect(303, `/notas/${imp.id}`);
    const supplier = (imp.supplier_id && db.prepare('SELECT name FROM suppliers WHERE id = ?').get(imp.supplier_id)) || { name: imp.supplier_name };
    const ins = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, installment, installments, nfe_id, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let removed = 0;
    db.transaction(() => {
      imp.dups.forEach((d, i) => ins.run(imp.account_id, imp.store_id, supplier.name, `Nota fiscal ${imp.number}${d.number ? `, duplicata ${d.number}` : ''}`,
        d.dueOn, d.cents, i + 1, imp.dups.length, imp.id, ''));
      // As parcelas em aberto do pedido ligado à nota saem: a nota manda no valor e nos vencimentos.
      if (imp.order_id && req.body.tirar_pedido === 'on') {
        removed = db.prepare('DELETE FROM payables WHERE order_id = ? AND paid_at IS NULL AND nfe_id IS NULL').run(imp.order_id).changes;
      }
    })();
    logActivity(db, { user: req.user, accountId: imp.account_id, storeId: imp.store_id, action: 'duplicatas_lancadas',
      detail: `nota ${imp.number}, ${imp.dups.length} ${imp.dups.length === 1 ? 'parcela' : 'parcelas'}${removed ? `, ${removed} do pedido tiradas` : ''}` });
    res.redirect(303, `/notas/${imp.id}?ok=duplicatas&n=${imp.dups.length}`);
  });

  // ---------- 7. Créditos com fornecedores ----------

  const loadCredit = (req, res, next) => {
    const c = db.prepare('SELECT * FROM supplier_credits WHERE id = ? AND account_id = ?').get(Number(req.params.cid), req.user.account_id);
    if (!c) return notFound(req, res);
    req.credit = c;
    next();
  };
  const openCredits = (accountId) => db.prepare('SELECT * FROM supplier_credits WHERE account_id = ? AND used_at IS NULL ORDER BY created_at, id').all(accountId);

  app.get('/creditos', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const open = openCredits(acc);
    const used = db.prepare(`SELECT c.*, p.due_on AS payable_due FROM supplier_credits c LEFT JOIN payables p ON p.id = c.payable_id
      WHERE c.account_id = ? AND c.used_at IS NOT NULL AND c.used_at >= datetime('now', '-120 days') ORDER BY c.used_at DESC LIMIT 50`).all(acc);
    // Sugestões: problemas de entrega resolvidos como "creditado" e faltas que já estavam pagas, que ainda não viraram crédito.
    const issues = db.prepare(`SELECT d.*, o.supplier_id, s.name AS supplier_name FROM delivery_issues d JOIN orders o ON o.id = d.order_id
      LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE d.account_id = ? AND d.status = 'creditado' AND NOT EXISTS (SELECT 1 FROM supplier_credits c WHERE c.issue_id = d.id)
      ORDER BY d.id DESC LIMIT 30`).all(acc);
    const shortages = db.prepare(`SELECT o.id, o.supplier_id, s.name AS supplier_name, o.shortage_cents - o.abated_cents AS rest, q.title, o.checked_at
      FROM orders o JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND o.status = 'conferido' AND o.shortage_cents > o.abated_cents
        AND NOT EXISTS (SELECT 1 FROM supplier_credits c WHERE c.order_id = o.id)
      ORDER BY o.id DESC LIMIT 30`).all(acc);
    const err = { valor: 'Informe o fornecedor e um valor maior que zero.', conta: 'Escolha uma conta em aberto do mesmo fornecedor.' }[req.query.erro] || null;
    const ok = {
      lancado: 'Crédito anotado. Ele aparece nas contas em aberto deste fornecedor, para usar na hora de pagar.',
      usado: 'Crédito usado: o valor saiu da conta, com uma observação.', apagado: 'Crédito apagado.',
    }[req.query.ok] || null;
    send(res, {
      title: 'Créditos com fornecedores', user: req.user, flash: ok,
      body: views.creditsPage({
        open, used, issues, shortages, suppliers: activeSuppliers(acc), error: err,
        payablesFor: (c) => payablesOfSupplier(req.user, c.supplier_name), canEdit: !!req.user.perms.edit, canDelete: !!req.user.perms.approve,
      }),
    });
  });

  /** Contas em aberto do fornecedor (pelo nome, sem diferença de acento e maiúscula). */
  const payablesOfSupplier = (user, name) => {
    const k = nameKey(name);
    return db.prepare(`SELECT p.* FROM payables p WHERE ${payWhere(user)} AND p.paid_at IS NULL ORDER BY p.due_on, p.id`)
      .all(user.account_id, ...user.storeIds).filter((p) => nameKey(p.supplier_name) === k && p.amount_cents > 0);
  };

  app.post('/creditos', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = req.body.supplier_id ? db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), acc) : null;
    const name = s ? s.name : clean(req.body.supplier_name, 80);
    const amount = parseMoney(req.body.amount);
    if (!name || !(amount > 0)) return res.redirect(303, '/creditos?erro=valor#lancar');
    const issue = req.body.issue_id ? db.prepare('SELECT id, order_id FROM delivery_issues WHERE id = ? AND account_id = ?').get(Number(req.body.issue_id), acc) : null;
    const order = req.body.order_id ? db.prepare('SELECT o.id FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE o.id = ? AND q.user_id = ?').get(Number(req.body.order_id), acc) : null;
    db.prepare(`INSERT INTO supplier_credits (account_id, store_id, supplier_id, supplier_name, amount_cents, reason, issue_id, order_id, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(acc, req.user.store ? req.user.store.id : null, s ? s.id : null, name, amount,
      clean(req.body.reason, 120), issue ? issue.id : null, order && !issue ? order.id : null, req.user.name);
    accountActivity(req, 'credito_lancado', `${name}, ${R(amount)}`);
    res.redirect(303, '/creditos?ok=lancado');
  });

  app.post('/creditos/:cid(\\d+)/usar', needLogin, needEdit, loadCredit, (req, res) => {
    const c = req.credit;
    const to = req.body.voltar === 'contas' ? '/contas' : '/creditos';
    if (c.used_at) return res.redirect(303, to);
    const p = db.prepare(`SELECT p.* FROM payables p WHERE p.id = ? AND ${payWhere(req.user)} AND p.paid_at IS NULL`)
      .get(Number(req.body.payable_id), req.user.account_id, ...req.user.storeIds);
    if (!p || nameKey(p.supplier_name) !== nameKey(c.supplier_name) || !(p.amount_cents > 0)) return res.redirect(303, `${to}?erro=${to === '/contas' ? 'credito' : 'conta'}`);
    const used = Math.min(c.amount_cents, p.amount_cents);
    const note = `Crédito de ${R(used)} abatido${c.reason ? ` (${c.reason})` : ''}.`;
    db.transaction(() => {
      db.prepare('UPDATE payables SET amount_cents = amount_cents - ?, note = ? WHERE id = ?').run(used, [p.note, note].filter(Boolean).join(' ').slice(0, 200), p.id);
      // Conta que o crédito cobriu inteira fica paga: não sobra nada para pagar no banco.
      if (used === p.amount_cents) {
        db.prepare('UPDATE payables SET paid_at = ?, paid_by = ?, paid_on = ? WHERE id = ?').run(toSqlUtc(cfg.now()), req.user.name, today(), p.id);
      }
      db.prepare('UPDATE supplier_credits SET used_at = ?, used_by = ?, payable_id = ?, amount_cents = ? WHERE id = ?')
        .run(toSqlUtc(cfg.now()), req.user.name, p.id, used, c.id);
      // O que sobra do crédito continua para a próxima conta.
      if (c.amount_cents > used) {
        db.prepare(`INSERT INTO supplier_credits (account_id, store_id, supplier_id, supplier_name, amount_cents, reason, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(c.account_id, c.store_id, c.supplier_id, c.supplier_name, c.amount_cents - used,
          `${c.reason || 'crédito'} (o que sobrou)`.slice(0, 120), req.user.name);
      }
    })();
    accountActivity(req, 'credito_usado', `${c.supplier_name}, ${R(used)}`);
    res.redirect(303, to === '/contas' ? `/contas?ok=credito#conta-${p.id}` : '/creditos?ok=usado');
  });

  app.post('/creditos/:cid(\\d+)/apagar', needLogin, needApprove, loadCredit, (req, res) => {
    if (req.credit.used_at) return res.redirect(303, '/creditos');
    db.prepare('DELETE FROM supplier_credits WHERE id = ?').run(req.credit.id);
    accountActivity(req, 'credito_apagado', `${req.credit.supplier_name}, ${R(req.credit.amount_cents)}`);
    res.redirect(303, '/creditos?ok=apagado');
  });

  // ---------- 8. Conferir o extrato do banco ----------

  const readStatementText = (body) => {
    let text = String(body.texto || '');
    if (!text.trim() && body.arquivo_b64) {
      try { text = Buffer.from(String(body.arquivo_b64), 'base64').toString('utf8'); } catch { text = ''; }
      // Extratos antigos em OFX costumam vir em Latin-1.
      if (text.includes('�')) text = Buffer.from(String(body.arquivo_b64), 'base64').toString('latin1');
    }
    return text.slice(0, MAX_STATEMENT);
  };

  app.get('/contas/extrato', needLogin, needEdit, (req, res) => {
    send(res, { title: 'Conferir extrato do banco', user: req.user, body: views.statementForm({}) });
  });

  app.post('/contas/extrato', needLogin, needEdit, (req, res) => {
    const text = readStatementText(req.body);
    const fail = (error) => send(res, { title: 'Conferir extrato do banco', user: req.user, body: views.statementForm({ error }) }, 400);
    if (!text.trim()) return fail('Escolha o arquivo do extrato (OFX ou CSV) ou cole o conteúdo dele.');
    const st = parseStatement(text, { allOut: req.body.sem_sinal === 'on' });
    if (!st.debits.length) {
      return fail(st.credits ? 'O extrato só tem entradas de dinheiro. Se as saídas vêm sem o sinal de menos, marque a opção abaixo.'
        : 'Não achei lançamentos com data e valor neste arquivo. Use o extrato em OFX (Money) ou em planilha CSV, que o banco oferece para baixar.');
    }
    const open = db.prepare(`SELECT p.* FROM payables p WHERE ${payWhere(req.user)} AND p.paid_at IS NULL AND p.amount_cents > 0`)
      .all(req.user.account_id, ...req.user.storeIds);
    const { matches, unmatched } = matchPayables(st.debits.filter((d) => d.day <= today()), open);
    send(res, {
      title: 'Conferir extrato do banco', user: req.user,
      body: views.statementReview({
        format: st.format, total: st.debits.length, unmatched,
        matches: matches.map((m) => ({ ...m, method: methodFromMemo(m.debit.memo) })),
      }),
    });
  });

  app.post('/contas/extrato/baixar', needLogin, needEdit, (req, res) => {
    const picked = [].concat(req.body.m || []).slice(0, 2000);
    const find = db.prepare(`SELECT p.* FROM payables p WHERE p.id = ? AND ${payWhere(req.user)} AND p.paid_at IS NULL`);
    const pay = db.prepare('UPDATE payables SET paid_at = ?, paid_by = ?, paid_on = ?, paid_method = ? WHERE id = ? AND paid_at IS NULL');
    let n = 0; let total = 0;
    db.transaction(() => {
      for (const raw of picked) {
        const [pid, day, method] = String(raw).split('|');
        if (!isDay(day) || day > today()) continue;
        const p = find.get(Number(pid), req.user.account_id, ...req.user.storeIds);
        if (!p) continue;
        if (pay.run(toSqlUtc(cfg.now()), req.user.name, day, PAY_METHODS.includes(method) ? method : '', p.id).changes) { n++; total += p.amount_cents; }
      }
    })();
    if (n) accountActivity(req, 'extrato_conferido', `${n} ${n === 1 ? 'conta' : 'contas'}, ${R(total)}`);
    res.redirect(303, `/contas?ok=extrato&n=${n}`);
  });

  // O que a tela de contas a pagar ganha: crédito disponível em cada conta e os recados do extrato e dos créditos.
  const earlierPayablesMore = hooks.payablesMore;
  const payablesMore = (req) => {
    const before = earlierPayablesMore ? earlierPayablesMore(req) : { rowExtra: null, box: '', saved: null, error: null };
    const credits = openCredits(req.user.account_id);
    const bySupplier = new Map();
    for (const c of credits) {
      const k = nameKey(c.supplier_name);
      if (!bySupplier.has(k)) bySupplier.set(k, []);
      bySupplier.get(k).push(c);
    }
    const canEdit = !!req.user.perms.edit;
    const n = Number(req.query.n) || 0;
    return {
      rowExtra: (p) => html`${before.rowExtra ? before.rowExtra(p) : ''}${!p.paid_at && p.amount_cents > 0 && bySupplier.has(nameKey(p.supplier_name))
        ? views.payCreditBox(p, bySupplier.get(nameKey(p.supplier_name)), { canEdit }) : ''}`,
      box: before.box,
      saved: before.saved || (req.query.ok === 'extrato' ? (n ? `Pronto: ${n === 1 ? '1 conta marcada como paga' : `${n} contas marcadas como pagas`} pelo extrato do banco.` : 'Nenhuma conta foi marcada como paga.')
        : req.query.ok === 'credito' ? 'Crédito usado: o valor saiu da conta, com uma observação.' : null),
      error: before.error || (req.query.erro === 'credito' ? 'Não deu para usar o crédito nesta conta. Ela precisa estar em aberto e ser do mesmo fornecedor.' : null),
    };
  };

  // ---------- 9. Indicadores de compras ----------

  app.get('/indicadores', needLogin, (req, res) => {
    const u = req.user;
    const months = [3, 6, 12].includes(Number(req.query.meses)) ? Number(req.query.meses) : 6;
    const from = addDays(today(), -Math.round(months * 30.4));
    const ids = u.storeIds;
    const raw = ids.length ? db.prepare(`SELECT o.*, s.name AS supplier, q.direct,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = o.quote_id AND i.responded_at IS NOT NULL) AS responses
      FROM orders o JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) AND o.sent_at >= ?`).all(u.account_id, ...ids, `${from} 03:00:00`) : [];
    const orders = raw.map((o) => ({
      ...o, sent_day: spDay(sqlToDate(o.sent_at)), delivered_day: o.delivered_at ? spDay(sqlToDate(o.delivered_at)) : null,
    }));
    const payables = orders.length ? db.prepare(`SELECT order_id, amount_cents, due_on FROM payables WHERE order_id IN (${inList(orders.map((o) => o.id))})`)
      .all(...orders.map((o) => o.id)) : [];
    send(res, { title: 'Indicadores de compras', user: u, body: views.indicatorsPage({ months, ind: computeIndicators(orders, payables) }) });
  });

  // ---------- 10. Vasilhames e caixas emprestados ----------

  const balances = (accountId, supplierId = null) => db.prepare(`SELECT m.supplier_id, s.name AS supplier, m.kind, SUM(m.qty) AS balance,
      (SELECT m2.unit_cents FROM container_moves m2 WHERE m2.account_id = m.account_id AND m2.supplier_id = m.supplier_id AND m2.kind = m.kind
        AND m2.unit_cents IS NOT NULL ORDER BY m2.day DESC, m2.id DESC LIMIT 1) AS unit_cents
    FROM container_moves m JOIN suppliers s ON s.id = m.supplier_id
    WHERE m.account_id = ?${supplierId ? ' AND m.supplier_id = ?' : ''} GROUP BY m.supplier_id, m.kind HAVING SUM(m.qty) != 0
    ORDER BY s.name, m.kind`).all(...(supplierId ? [accountId, supplierId] : [accountId]));

  app.get('/vasilhames', needLogin, (req, res) => {
    const acc = req.user.account_id;
    const moves = db.prepare(`SELECT m.*, s.name AS supplier FROM container_moves m JOIN suppliers s ON s.id = m.supplier_id
      WHERE m.account_id = ? ORDER BY m.day DESC, m.id DESC LIMIT 60`).all(acc);
    const kinds = db.prepare('SELECT DISTINCT kind FROM container_moves WHERE account_id = ? ORDER BY kind').all(acc).map((r) => r.kind);
    send(res, {
      title: 'Vasilhames', user: req.user,
      flash: { salvo: 'Vasilhames anotados.', apagado: 'Registro apagado.' }[req.query.ok] || null,
      body: views.containersPage({
        balances: balances(acc), moves, kinds, suppliers: activeSuppliers(acc), today: today(), me: req.user,
        canEdit: !!req.user.perms.edit, canDeleteAll: !!req.user.perms.approve, preset: Number(req.query.f) || null,
        error: req.query.erro ? 'Escolha o fornecedor, diga o que é (engradado, botijão...) e a quantidade. A data não pode ser no futuro.' : null,
      }),
    });
  });

  app.post('/vasilhames', needLogin, needEdit, (req, res) => {
    const acc = req.user.account_id;
    const s = db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), acc);
    const kind = clean(req.body.kind, 60);
    const qty = Number(String(req.body.qty || '').trim());
    const day = clean(req.body.day, 10) || today();
    const unit = String(req.body.unit_value || '').trim() ? parseMoney(req.body.unit_value) : null;
    if (!s || !kind || !Number.isInteger(qty) || qty <= 0 || qty > 100000 || !isDay(day) || day > today()) return res.redirect(303, '/vasilhames?erro=1');
    const signed = req.body.dir === 'devolvi' ? -qty : qty;
    db.prepare(`INSERT INTO container_moves (account_id, store_id, supplier_id, kind, qty, unit_cents, day, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(acc, req.user.store ? req.user.store.id : null, s.id, kind, signed, unit != null && unit >= 0 ? unit : null, day, clean(req.body.note, 120), req.user.name);
    accountActivity(req, 'vasilhame_anotado', `${s.name}: ${signed > 0 ? 'recebeu' : 'devolveu'} ${qty} ${kind}`);
    res.redirect(303, req.body.voltar === 'fornecedor' ? `/fornecedores/${s.id}#vasilhames` : '/vasilhames?ok=salvo');
  });

  app.post('/vasilhames/:mid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const m = db.prepare('SELECT * FROM container_moves WHERE id = ? AND account_id = ?').get(Number(req.params.mid), req.user.account_id);
    if (!m) return notFound(req, res);
    if (!req.user.perms.approve && m.created_by !== req.user.name) return forbidden(req, res, 'Só quem anotou, o dono ou quem aprova compras apaga este registro.');
    db.prepare('DELETE FROM container_moves WHERE id = ?').run(m.id);
    accountActivity(req, 'vasilhame_apagado', `${m.kind}, ${m.qty}`);
    res.redirect(303, '/vasilhames?ok=apagado');
  });

  // Ficha do fornecedor: saldo de vasilhames.
  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '',
    views.supplierContainers({ supplier: s, balances: balances(req.user.account_id, s.id), canEdit: !!req.user.perms.edit, today: today() })];

  return { comparisonCards, noteExtra, payablesMore, supplierExtra };
}

module.exports = { registerNegocio };
