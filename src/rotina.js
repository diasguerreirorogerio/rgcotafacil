'use strict';

// Sétima rodada: código do boleto e Pix nas contas a pagar, chave Pix do fornecedor, comparação pelo prazo de pagamento,
// feriados da loja, resposta anotada pela equipe, folha da cotação para imprimir, produto fora de linha, data para receber
// e a tela Hoje. (A sugestão de quanto comprar fica em Reposição, em extras.js.)

const { parseBoleto } = require('./core/boleto');
const { parsePixKey, pixCode } = require('./core/pix');
const { presentValue, averageDays, parseRate } = require('./core/presentvalue');
const { nextBusinessDay } = require('./core/businessdays');
const { holidaysOf } = require('./holidays');
const { promisedDays } = require('./core/rating');
const { freightFor } = require('./core/split');
const { addDays, isDay } = require('./core/payterms');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay, toSqlUtc, sqlToDate, spDeadlineText } = require('./core/dates');
const { html } = require('./views/html');
const views = require('./views/rotina');

const inList = (ids) => ids.map(() => '?').join(',') || 'NULL';
const MAX_HOLIDAYS = 60;

function registerRotina(app, ctx) {
  const {
    db, cfg, send, v, repo, needLogin, loadQuote, notFound, forbidden, log, back, clean, logActivity, hooks, saveAnswer,
    storeInfo, shopName, counters,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next()
    : forbidden(req, res, 'Só o dono da conta ou quem aprova compras pode mudar isso.'));
  const payWhere = (user) => `p.account_id = ? AND (p.store_id IS NULL OR p.store_id IN (${inList(user.storeIds)}))`;
  const businessDaysOn = (accountId) => !!(db.prepare('SELECT business_days FROM users WHERE id = ?').get(accountId) || {}).business_days;
  const accountActivity = (req, action, detail) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action, detail });

  // ---------- 1. Código do boleto ----------

  const loadPayable = (req, res, next) => {
    const p = db.prepare(`SELECT p.* FROM payables p WHERE p.id = ? AND ${payWhere(req.user)}`).get(Number(req.params.pid), req.user.account_id, ...req.user.storeIds);
    if (!p) return notFound(req, res);
    req.payable = p;
    next();
  };

  app.post('/contas/:pid(\\d+)/boleto', needLogin, needEdit, loadPayable, (req, res) => {
    const p = req.payable;
    if (req.body.acao === 'tirar') {
      db.prepare("UPDATE payables SET boleto = '' WHERE id = ?").run(p.id);
      return res.redirect(303, `/contas?ok=boleto_off#conta-${p.id}`);
    }
    const b = parseBoleto(req.body.code, { today: today() });
    if (!b.ok) return res.redirect(303, `/contas?erro=boleto#conta-${p.id}`);
    db.prepare('UPDATE payables SET boleto = ? WHERE id = ?').run(b.line, p.id);
    log(req, 'boleto_guardado', { storeId: p.store_id, quoteId: null, detail: `${p.supplier_name}, ${R(p.amount_cents)}` });
    res.redirect(303, `/contas?ok=boleto#conta-${p.id}`);
  });

  // Lança uma conta nova a partir do código: valor e vencimento vêm do boleto quando ele traz.
  app.post('/contas/boleto', needLogin, needEdit, (req, res) => {
    const supplier = clean(req.body.supplier_name, 80);
    const b = parseBoleto(req.body.code, { today: today() });
    const fail = (code) => res.redirect(303, `/contas?erro=${code}#lancar-boleto`);
    if (!supplier) return fail('boleto_fornecedor');
    if (!b.ok) return fail('boleto');
    const typedDue = clean(req.body.due_on, 10);
    const due = b.dueOn || (isDay(typedDue) ? typedDue : null);
    const amount = b.amountCents || parseMoney(req.body.amount);
    if (!due) return fail('boleto_data');
    if (!(amount > 0)) return fail('boleto_valor');
    const r = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, installment, installments, boleto)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`).run(req.user.account_id, req.user.store ? req.user.store.id : null, supplier, clean(req.body.description, 120), due, amount, b.line);
    log(req, 'conta_lancada', { quoteId: null, detail: `${supplier}, ${R(amount)}, pelo código do boleto` });
    res.redirect(303, `/contas?ok=boleto_lancada#conta-${r.lastInsertRowid}`);
  });

  // ---------- 2. Chave Pix do fornecedor ----------

  app.post('/fornecedores/:sid/pix', needLogin, needEdit, (req, res) => {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!s) return notFound(req, res);
    const raw = clean(req.body.pix_key, 80);
    const city = clean(req.body.pix_city, 40);
    if (!raw) {
      db.prepare("UPDATE suppliers SET pix_key = '', pix_city = ? WHERE id = ?").run(city, s.id);
    } else {
      const k = parsePixKey(raw);
      if (!k.ok) return res.redirect(303, `/fornecedores/${s.id}?erro=pix#pix`);
      db.prepare('UPDATE suppliers SET pix_key = ?, pix_city = ? WHERE id = ?').run(k.key, city, s.id);
    }
    accountActivity(req, 'fornecedor_pix', `${s.name}${raw ? '' : ' (chave tirada)'}`);
    res.redirect(303, `/fornecedores/${s.id}?ok=pix#pix`);
  });

  const earlierSupplierExtra = hooks.supplierExtra;
  const supplierExtra = (req, s) => {
    const k = s.pix_key ? parsePixKey(s.pix_key) : null;
    return [earlierSupplierExtra ? earlierSupplierExtra(req, s) : '', views.pixBox({
      supplier: s, canEdit: !!req.user.perms.edit, saved: req.query.ok === 'pix', keyLabel: k && k.ok ? k.label : null,
      error: req.query.erro === 'pix' ? 'Não reconheci a chave Pix. Use CPF, CNPJ, e-mail, telefone com DDD ou a chave aleatória, e confira os números.' : null,
    })];
  };

  // Chave Pix de quem recebe cada conta: pelo fornecedor do pedido ou, em conta lançada à mão, pelo nome igual ao cadastro.
  const pixFinder = (accountId) => {
    const list = db.prepare("SELECT id, name, pix_key, pix_city FROM suppliers WHERE user_id = ? AND pix_key != ''").all(accountId);
    if (!list.length) return () => null;
    const byId = new Map(list.map((s) => [s.id, s]));
    const byName = new Map(list.map((s) => [s.name.trim().toLowerCase(), s]));
    const orderSupplier = db.prepare('SELECT supplier_id FROM orders WHERE id = ?');
    return (p) => {
      let s = null;
      if (p.order_id) { const o = orderSupplier.get(p.order_id); if (o) s = byId.get(o.supplier_id) || null; }
      if (!s) s = byName.get(String(p.supplier_name || '').trim().toLowerCase()) || null;
      if (!s) return null;
      const k = parsePixKey(s.pix_key);
      if (!k.ok) return null;
      return { supplier: s.name, key: k.key, label: k.label, code: pixCode({ key: k.key, name: s.name, city: s.pix_city, amountCents: p.amount_cents, txid: `CF${p.id}` }) };
    };
  };

  // ---------- 4. Feriados da loja ----------

  const holidaysList = (accountId) => db.prepare('SELECT * FROM holidays WHERE account_id = ?').all(accountId)
    .sort((a, b) => {
      // Os de todo ano entram na ordem do próximo dia em que caem.
      const year = today().slice(0, 4);
      const key = (h) => (h.day.length === 5 ? (`${year}-${h.day}` >= today() ? `${year}-${h.day}` : `${Number(year) + 1}-${h.day}`) : h.day);
      return key(a).localeCompare(key(b));
    });

  app.post('/feriados', needLogin, needApprove, (req, res) => {
    const acc = req.user.account_id;
    const day = clean(req.body.day, 10);
    const name = clean(req.body.name, 60);
    if (!isDay(day) || !name) return res.redirect(303, '/contas?erro=feriado#feriados');
    if (db.prepare('SELECT COUNT(*) AS c FROM holidays WHERE account_id = ?').get(acc).c >= MAX_HOLIDAYS) return res.redirect(303, '/contas?erro=feriados#feriados');
    const yearly = req.body.todo_ano === 'on';
    const key = yearly ? day.slice(5) : day;
    db.prepare(`INSERT INTO holidays (account_id, day, name, created_by) VALUES (?, ?, ?, ?)
      ON CONFLICT (account_id, day) DO UPDATE SET name = excluded.name`).run(acc, key, name, req.user.name);
    let moved = 0;
    if (req.body.ajustar === 'on' && businessDaysOn(acc)) {
      const extra = holidaysOf(db, acc);
      const open = db.prepare(`SELECT id, due_on FROM payables WHERE account_id = ? AND paid_at IS NULL AND due_on >= ?
        AND (due_on = ? OR substr(due_on, 6) = ?)`).all(acc, today(), day, yearly ? key : '--');
      const up = db.prepare('UPDATE payables SET due_on = ? WHERE id = ?');
      db.transaction(() => {
        for (const p of open) {
          const d = nextBusinessDay(p.due_on, extra);
          if (d !== p.due_on) { up.run(d, p.id); moved++; }
        }
      })();
    }
    accountActivity(req, 'feriado_cadastrado', `${name}, ${views.brDay(day).slice(0, yearly ? 5 : 10)}${moved ? `, ${moved} contas mudaram de data` : ''}`);
    res.redirect(303, moved ? `/contas?ok=feriado_n&n=${moved}#feriados` : '/contas?ok=feriado#feriados');
  });

  app.post('/feriados/:hid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const h = db.prepare('SELECT * FROM holidays WHERE id = ? AND account_id = ?').get(Number(req.params.hid), req.user.account_id);
    if (!h) return notFound(req, res);
    db.prepare('DELETE FROM holidays WHERE id = ?').run(h.id);
    accountActivity(req, 'feriado_apagado', h.name);
    res.redirect(303, '/contas?ok=feriado_off#feriados');
  });

  // O que a tela de contas a pagar ganha: código do boleto e Pix em cada conta, lançar pelo código e os feriados.
  const PAY_SAVED = {
    boleto: 'Código do boleto guardado. Ele fica na conta, pronto para copiar na hora de pagar.',
    boleto_off: 'Código do boleto tirado da conta.',
    boleto_lancada: 'Conta lançada pelo código do boleto.',
    feriado: 'Feriado da loja salvo.',
    feriado_off: 'Feriado tirado.',
  };
  const PAY_ERRORS = {
    boleto: 'Confira o código do boleto: ele tem 47 ou 48 números (linha digitável) ou 44 (código de barras), e algum número não bateu.',
    boleto_fornecedor: 'Diga de qual fornecedor é a conta.',
    boleto_data: 'Este código não traz o vencimento: informe a data.',
    boleto_valor: 'Este código não traz o valor: informe o valor da conta.',
    feriado: 'Para pôr um feriado, informe o dia e o nome.',
    feriados: `A loja pode ter até ${MAX_HOLIDAYS} feriados cadastrados. Tire os que já passaram.`,
  };
  const payablesMore = (req) => {
    const acc = req.user.account_id;
    const findPix = pixFinder(acc);
    const now = today();
    const canEdit = !!req.user.perms.edit;
    const n = Number(req.query.n) || 0;
    return {
      rowExtra: (p) => {
        const b = p.boleto ? parseBoleto(p.boleto, { today: now }) : null;
        return views.payExtra(p, { boleto: b && b.ok ? b : null, pix: p.paid_at || p.boleto ? null : findPix(p), canEdit, today: now });
      },
      box: [views.boletoLaunchBox({ canEdit }),
        views.holidaysBox({ holidays: holidaysList(acc), canEdit: !!req.user.perms.approve, businessDaysOn: businessDaysOn(acc), today: now })],
      saved: PAY_SAVED[req.query.ok] || (req.query.ok === 'feriado_n' ? `Feriado da loja salvo. ${n === 1 ? '1 conta em aberto mudou' : `${n} contas em aberto mudaram`} para o próximo dia útil.` : null),
      error: PAY_ERRORS[req.query.erro] || null,
    };
  };

  // ---------- 3. Comparação pelo prazo de pagamento ----------

  const rateOf = (accountId) => {
    const row = db.prepare('SELECT money_rate_bp FROM users WHERE id = ?').get(accountId);
    return row ? row.money_rate_bp : null;
  };

  app.post('/conta/taxa', needLogin, needApprove, (req, res) => {
    const rate = parseRate(req.body.rate);
    const to = /^\/cotacoes\/\d+\/comparacao$/.test(String(req.body.volta || '')) ? req.body.volta : '/cotacoes';
    if (Number.isNaN(rate)) return res.redirect(303, `${to}?erro=taxa#prazo-pagamento`);
    db.prepare('UPDATE users SET money_rate_bp = ? WHERE id = ?').run(rate, req.user.account_id);
    accountActivity(req, 'taxa_dinheiro', rate == null ? 'sem taxa' : `${String(rate / 100).replace('.', ',')}% ao mês`);
    res.redirect(303, `${to}?ok=taxa#prazo-pagamento`);
  });

  const paymentTermsCard = (req, cmp) => {
    const { quote, offers } = req.data;
    if (offers.length < 1 || !cmp.perSupplier.length) return '';
    const rateBp = rateOf(req.user.account_id);
    const back = `/cotacoes/${quote.id}/comparacao`;
    const canEdit = !!req.user.perms.approve;
    if (rateBp == null) {
      // Sem taxa, o quadro só aparece quando alguém dá prazo: aí ele explica e pede a taxa.
      if (!offers.some((o) => averageDays(presentValue(100, o.payment, 0).days) > 0)) return '';
      return views.paymentTermsCard({ rows: [], rateBp: null, canEdit, back });
    }
    const rows = cmp.perSupplier.filter((p) => p.count > 0).map((p) => {
      const total = p.total + freightFor(p.offer, p.total);
      const pv = presentValue(total, p.offer.payment, rateBp);
      return { offer: p.offer, count: p.count, full: p.full, total, value: pv.value, known: pv.known, avgDays: averageDays(pv.days) };
    }).sort((a, b) => (b.full - a.full) || a.value - b.value);
    const full = rows.filter((r) => r.full);
    const best = full.length ? full[0] : null;
    const cheapest = full.length ? [...full].sort((a, b) => a.total - b.total)[0] : null;
    let splitTotal = 0;
    let splitValue = 0;
    if (cmp.orders.length > 1) {
      for (const o of cmp.orders) {
        const total = o.total + freightFor(o.offer, o.total);
        splitTotal += total;
        splitValue += presentValue(total, o.offer.payment, rateBp).value;
      }
    }
    return views.paymentTermsCard({ rows, rateBp, canEdit, back, best, cheapest, splitTotal, splitValue });
  };

  // ---------- 9. Data para receber ----------

  app.post('/cotacoes/:id/receber', needLogin, loadQuote, needEdit, (req, res) => {
    const q = req.data.quote;
    if (q.status !== 'aberta') return back(req, res);
    if (req.body.acao === 'tirar') {
      db.prepare('UPDATE quotes SET need_by = NULL WHERE id = ?').run(q.id);
      log(req, 'receber_alterado', { detail: 'sem data' });
      return back(req, res, '?ok=receber_off#receber');
    }
    const day = clean(req.body.need_by, 10);
    if (!isDay(day) || day < today()) return back(req, res, '?erro=receber#receber');
    db.prepare('UPDATE quotes SET need_by = ? WHERE id = ?').run(day, q.id);
    log(req, 'receber_alterado', { detail: views.brDay(day) });
    back(req, res, '?ok=receber#receber');
  });

  const needByBox = (req) => views.needByBox({
    quote: req.data.quote, canEdit: !!req.user.perms.edit, today: today(), sheetLink: `/cotacoes/${req.data.quote.id}/folha`,
  });

  /** Quem, pelo prazo de entrega escrito, chega depois da data em que a loja precisa receber. */
  const needByWarning = (req) => {
    const { quote, offers } = req.data;
    if (!quote.need_by || quote.status !== 'aberta') return '';
    const late = [];
    for (const o of offers) {
      const days = promisedDays(o.delivery);
      if (days == null) continue;
      const day = addDays(today(), days);
      if (day > quote.need_by) late.push({ name: o.name, delivery: o.delivery, day });
    }
    return views.needByWarning({ needBy: quote.need_by, late });
  };

  const comparisonCards = (req, cmp) => [needByWarning(req), paymentTermsCard(req, cmp)];

  // ---------- 5. Resposta anotada pela equipe ----------

  const loadInvite = (req, res, next) => {
    const inv = req.data.invites.find((i) => i.id === Number(req.params.inviteId));
    if (!inv) return notFound(req, res);
    if (req.data.quote.status !== 'aberta') return back(req, res);
    req.invite = inv;
    next();
  };
  const notePage = (req, res, data, extra = {}, status = 200) => send(res, {
    title: `Anotar a resposta de ${req.invite.name}`, user: req.user,
    body: v.supplierForm({ ...data, invite: { ...data.invite, shop_name: shopName(req.user, req.data.quote) } }, {
      closed: null, deadline: '', counter: null, store: null, offers: [],
      last: hooks.lastAnswer(data.invite, data.items), message: hooks.messageOf(req.data.quote.id),
      staff: { action: `/cotacoes/${req.data.quote.id}/convites/${req.invite.id}/anotar`, by: req.user.name, back: `/cotacoes/${req.data.quote.id}` },
      ...extra,
    }),
  }, status);

  app.get('/cotacoes/:id/convites/:inviteId/anotar', needLogin, loadQuote, needEdit, loadInvite, (req, res) => {
    const data = repo.byToken(req.invite.token);
    if (!data) return notFound(req, res);
    notePage(req, res, data);
  });

  app.post('/cotacoes/:id/convites/:inviteId/anotar', needLogin, loadQuote, needEdit, loadInvite, (req, res) => {
    const data = repo.byToken(req.invite.token);
    if (!data) return notFound(req, res);
    const r = saveAnswer(data, req.body, { enteredBy: req.user.name });
    if (r.error) return notePage(req, res, { ...data, prices: r.prices }, { error: r.error }, 400);
    // Quem anotou já viu: a resposta não conta como nova para a loja.
    db.prepare("UPDATE invites SET seen_at = datetime('now') WHERE id = ?").run(req.invite.id);
    log(req, 'resposta_anotada', { detail: req.invite.name });
    back(req, res, '?ok=anotada');
  });

  // Na tela da cotação, em cada fornecedor: anotar a resposta que ele passou por fora e a folha para imprimir.
  const inviteExtra = (req) => {
    const q = req.data.quote;
    const canEdit = !!req.user.perms.edit && q.status === 'aberta';
    return (inv) => html`${canEdit ? html`<a class="btn sm ghost" href="/cotacoes/${q.id}/convites/${inv.id}/anotar">${inv.responded_at ? 'Corrigir resposta' : 'Anotar resposta'}</a>` : ''}
      <a class="btn sm ghost" href="/cotacoes/${q.id}/folha?f=${inv.id}">Folha para imprimir</a>`;
  };

  // ---------- 6. Folha da cotação para imprimir ----------

  app.get('/cotacoes/:id/folha', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const inv = invites.find((i) => i.id === Number(req.query.f)) || null;
    const passed = quote.deadline_at && sqlToDate(quote.deadline_at) <= cfg.now();
    send(res, {
      title: `Folha da cotação ${quote.title}`, user: req.user, bare: true,
      body: views.quoteSheet({
        quote, items, shop: shopName(req.user, quote), store: storeInfo(quote.store_id), supplierName: inv ? inv.name : null, today: today(),
        deadline: quote.status === 'aberta' && quote.deadline_at && !passed ? spDeadlineText(quote.deadline_at) : '',
      }),
    });
  });

  // ---------- 7. Produto fora de linha ----------

  app.post('/produtos/:pid(\\d+)/fora-de-linha', needLogin, needEdit, (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.params.pid), req.user.account_id);
    if (!p) return res.redirect(303, '/produtos');
    const off = !p.inactive_at;
    db.prepare('UPDATE products SET inactive_at = ? WHERE id = ?').run(off ? toSqlUtc(cfg.now()) : null, p.id);
    accountActivity(req, off ? 'produto_fora_de_linha' : 'produto_de_volta', p.name);
    res.redirect(303, off ? '/produtos?ok=fora#fora-de-linha' : '/produtos?ok=volta');
  });

  // ---------- 10. Hoje ----------

  app.get('/hoje', needLogin, (req, res) => {
    const u = req.user;
    const day = today();
    const ids = u.storeIds;
    const { extras, gestao, loja } = counters();
    if (hooks.runFixedBills) hooks.runFixedBills(u.account_id);
    const bills = ids.length ? db.prepare(`SELECT p.* FROM payables p WHERE ${payWhere(u)} AND p.paid_at IS NULL AND p.due_on <= ?
      ORDER BY p.due_on, p.id LIMIT 30`).all(u.account_id, ...ids, day) : [];
    const ag = ids.length ? gestao.agenda(u) : { late: [], today: [], toCheck: [] };
    const replies = ids.length ? db.prepare(`SELECT q.id AS quote_id, q.title, COUNT(*) AS n, GROUP_CONCAT(s.name, ', ') AS names
      FROM invites i JOIN quotes q ON q.id = i.quote_id JOIN suppliers s ON s.id = i.supplier_id
      WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) AND i.responded_at IS NOT NULL AND (i.seen_at IS NULL OR i.seen_at < i.responded_at)
      GROUP BY q.id ORDER BY MAX(i.responded_at) DESC LIMIT 20`).all(u.account_id, ...ids) : [];
    const open = ids.length ? db.prepare(`SELECT q.id, q.title, q.status, q.deadline_at, q.need_by,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id) AS invited,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL) AS responded,
        (SELECT COUNT(*) FROM orders o WHERE o.quote_id = q.id AND o.status IN ('entregue', 'conferido')) AS received
      FROM quotes q WHERE q.user_id = ? AND q.store_id IN (${inList(ids)}) AND q.archived_at IS NULL
        AND (q.status = 'aberta' OR q.need_by IS NOT NULL) ORDER BY q.id DESC LIMIT 200`).all(u.account_id, ...ids) : [];
    const deadlines = open.filter((q) => q.status === 'aberta' && q.deadline_at && spDay(sqlToDate(q.deadline_at)) === day
      && sqlToDate(q.deadline_at) > cfg.now())
      .map((q) => ({ ...q, time: sqlToDate(q.deadline_at).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) }));
    const soon = addDays(day, 2);
    const needBy = open.filter((q) => q.need_by && q.need_by <= soon && q.need_by >= addDays(day, -7) && !q.received)
      .sort((a, b) => a.need_by.localeCompare(b.need_by));
    const links = [
      { label: 'Compras para aprovar', href: '/aprovacoes', n: u.perms.approve ? extras.approvalCount(u) : 0 },
      { label: 'Pedidos para fazer hoje, pela agenda', href: '/agenda-pedidos', n: hooks.todayOrderCount ? hooks.todayOrderCount(u) : 0 },
      { label: 'Produtos para repor', href: '/reposicao', n: extras.restockCount(u) },
      { label: 'Anotados na lista de faltas', href: '/faltas', n: loja.shortListCount(u) },
      { label: 'Validades nos próximos 7 dias', href: '/validades', n: hooks.expiringCount ? hooks.expiringCount(u) : 0 },
      { label: 'Problemas de entrega em aberto', href: '/ocorrencias', n: loja.openIssuesCount(u) },
      ...(hooks.todayLinks ? hooks.todayLinks(u) : []),
    ];
    send(res, {
      title: 'Hoje', user: u,
      body: views.todayPage({
        today: day, bills, deliveries: [...ag.late, ...ag.today], toCheck: ag.toCheck.length, replies, deadlines, needBy, links,
        storeName: u.allStores.length > 1 ? (u.storeIds.length > 1 ? 'todas as suas lojas' : u.store && u.store.name) : null,
      }),
    });
  });

  return { supplierExtra, payablesMore, comparisonCards, needByBox, inviteExtra };
}

module.exports = { registerRotina };
