'use strict';

// Vigésima rodada: convênios com empresas, cartão de crédito da loja, contratos da loja, obras e reformas, treinamentos da
// equipe, faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos de pagamento e agenda de impostos e obrigações.
// Nada aqui manda mensagem a ninguém: o fechamento do convênio só monta o texto que a loja manda, e a pesquisa só recebe
// as respostas que o próprio cliente escreve no link.

const crypto = require('crypto');
const {
  memberUsage, companyClosing, companyChargeText, byMemberTotals,
  cardInvoice, cardOpenInfo, cardInstallments,
  CONTRACT_KINDS, ADJUST_INDEX, contractStatus, nextAdjustment, renewEnd, adjustPct,
  projectSummary,
  COURSES, trainingStatus, trainingExpiry, trainingsByPerson,
  ABSENCE_KINDS, ABSENCE_JUSTIFY, absenceSummary, parseMinutes,
  noticeReaders, noticeActive,
  npsSummary, parseScore,
  moneyWords, PAY_METHODS, parseDoc,
  OBLIGATION_KINDS, OBLIGATION_SHIFT, OBLIGATION_PRESETS, periodOf, obligationAgenda,
  shiftMonth, daysBetween,
} = require('./core/management');
const { rateWindow } = require('./core/hub');
const { personKey } = require('./core/workday');
const { holidaysOf } = require('./holidays');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { waLink, normalizePhoneBR } = require('./core/whatsapp');
const views = require('./views/gerencia');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,7}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };
const pick = (map, v, fallback) => (Object.prototype.hasOwnProperty.call(map, v) ? v : fallback);
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const PHONE_RE = /^[\d\s()+-]{8,30}$/;

function registerGerencia(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  const nowSql = () => cfg.now().toISOString().slice(0, 19).replace('T', ' ');
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId: null, action, detail });
  const monthOf = (q) => (isMonth(q) && q <= thisMonth() ? q : thisMonth());
  const storeClause = (u, col = 'store_id') => `(${col} IS NULL OR ${col} IN (${inList(u.storeIds)}))`;
  const storeRows = (u, table, where = '1', args = [], order = 'id') => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND ${storeClause(u)} AND (${where}) ORDER BY ${order}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND ${storeClause(u)}`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const storeIdOf = (u) => (u.store ? u.store.id : null);
  const okMsg = (map, k) => map[k] || null;
  const dayIn = (raw, back, ahead = 0) => {
    const day = String(raw || '').trim() || today();
    return isDay(day) && day >= addDays(today(), -back) && day <= addDays(today(), ahead) ? day : null;
  };
  const moneyOpt = (raw) => { const s = String(raw ?? '').trim(); return s ? parseMoney(s) : ''; };
  const team = (accountId) => db.prepare('SELECT id, name, store_id, role, owner_id FROM users WHERE id = ? OR owner_id = ? ORDER BY name COLLATE NOCASE').all(accountId, accountId);
  const peopleNames = (u) => {
    const names = team(u.account_id).map((x) => x.name);
    const more = [];
    for (const [table, col] of [['staff_shifts', 'person'], ['staff_salaries', 'person'], ['trainings', 'person'], ['staff_absences', 'person']]) {
      try { more.push(...db.prepare(`SELECT DISTINCT ${col} AS p FROM ${table} WHERE account_id = ?`).all(u.account_id).map((x) => x.p)); } catch { /* tabela de outra versão */ }
    }
    const seen = new Map();
    for (const n of [...names, ...more]) if (n && !seen.has(personKey(n))) seen.set(personKey(n), n);
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  };
  const storeName = (u, id) => (u.allStores.find((s) => s.id === id) || {}).name || '';

  // ---------- 1. Convênios com empresas ----------

  const COMP_OK = {
    empresa: 'Empresa cadastrada no convênio.', pessoa: 'Pessoa cadastrada.', pessoa_fora: 'Pessoa tirada do convênio.', limite: 'Limite salvo.',
    compra: 'Compra anotada.', compra_apagada: 'Compra apagada.', fechado: 'Fechamento feito. Mande o texto para a empresa.', pago: 'Pagamento anotado.',
    desfeito: 'Fechamento desfeito: as compras voltaram para o mês em aberto.', arquivado: 'Empresa tirada da lista.', dados: 'Dados da empresa salvos.',
  };
  const companiesOf = (u) => storeRows(u, 'company_accounts', 'archived_at IS NULL', [], 'name COLLATE NOCASE');
  const companyOf = (u, id) => { const c = storeRow(u, 'company_accounts', id); return c && !c.archived_at ? c : null; };
  const membersOf = (companyId, all = false) => db.prepare(`SELECT * FROM company_members WHERE company_id = ? ${all ? '' : 'AND archived_at IS NULL'} ORDER BY person COLLATE NOCASE`).all(companyId);
  const openPurchases = (companyId) => db.prepare('SELECT * FROM company_purchases WHERE company_id = ? AND closing_id IS NULL ORDER BY bought_on DESC, id DESC').all(companyId);
  const companyFields = (body) => {
    const name = clean(body.name, 80);
    const doc = parseDoc(body.doc);
    const phone = clean(body.phone, 30);
    const dueDays = String(body.due_days ?? '').trim() ? intIn(body.due_days, 0, 60) : 10;
    const rawPct = String(body.discount_pct ?? '').trim().replace(',', '.');
    const pct = rawPct ? (/^\d{1,2}(\.\d{1,2})?$/.test(rawPct) ? Number(rawPct) : null) : 0;
    if (!name || doc === null || dueDays === null || pct === null || pct > 50 || (phone && !PHONE_RE.test(phone))) return null;
    return { name, doc, contact: clean(body.contact, 80), phone, due_days: dueDays, discount_pct: pct, note: clean(body.note, 200) };
  };

  app.get('/convenios', needLogin, (req, res) => {
    const u = req.user;
    const rows = companiesOf(u).map((c) => {
      const open = openPurchases(c.id);
      const members = memberUsage(membersOf(c.id), open);
      const lastClosing = db.prepare('SELECT * FROM company_closings WHERE company_id = ? ORDER BY period_end DESC, id DESC LIMIT 1').get(c.id);
      const unpaid = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(total_cents - discount_cents), 0) AS t FROM company_closings WHERE company_id = ? AND paid_on IS NULL').get(c.id);
      return { c, open: companyClosing(open, c.discount_pct), people: members.length, over: members.filter((m) => m.over).length, lastClosing, unpaid };
    });
    send(res, {
      title: 'Convênios com empresas', user: u,
      body: views.companiesPage({ rows, canEdit: !!u.perms.approve, saved: okMsg(COMP_OK, req.query.ok), error: req.query.erro ? 'Escreva o nome da empresa, o CNPJ certo (ou deixe em branco), de 0 a 60 dias para pagar e o desconto de 0 a 50%.' : null }),
    });
  });

  app.post('/convenios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const f = companyFields(req.body);
    if (!f || companiesOf(u).length >= 200) return res.redirect(303, '/convenios?erro=1');
    const id = db.prepare(`INSERT INTO company_accounts (account_id, store_id, name, doc, contact, phone, due_days, discount_pct, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), f.name, f.doc, f.contact, f.phone, f.due_days, f.discount_pct, f.note, u.name).lastInsertRowid;
    activity(req, 'convenio', f.name, storeIdOf(u));
    res.redirect(303, `/convenios/${id}?ok=empresa`);
  });

  const COMP_ERR = {
    pessoa: 'Escreva o nome da pessoa e, se tiver, o limite em reais.',
    compra: 'Escolha a pessoa, escreva o valor e um dia dos últimos 60 dias.',
    limite: 'A compra passa do limite dessa pessoa. Para anotar mesmo assim, marque "Passar do limite".',
    fechar: 'Escolha um dia até hoje para fechar. Só entram as compras até esse dia.',
    vazio: 'Não há compras em aberto até esse dia.',
    pago: 'Escreva o valor recebido e um dia até hoje.',
    dados: 'Confira o nome, o CNPJ, os dias para pagar (0 a 60) e o desconto (0 a 50%).',
  };

  app.get('/convenios/:cid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const c = companyOf(u, req.params.cid);
    if (!c) return notFound(req, res);
    const allMembers = membersOf(c.id, true);
    const open = openPurchases(c.id);
    const closings = db.prepare('SELECT * FROM company_closings WHERE company_id = ? ORDER BY period_end DESC, id DESC LIMIT 24').all(c.id);
    const shown = closings.length && req.query.fechamento ? closings.find((x) => x.id === Number(req.query.fechamento)) : null;
    let charge = null;
    if (shown) {
      const ps = db.prepare('SELECT * FROM company_purchases WHERE closing_id = ?').all(shown.id);
      const text = companyChargeText({
        shop: storeName(u, c.store_id) || u.shop_name, company: c.name, closing: { total: shown.total_cents, discount: shown.discount_cents, net: shown.total_cents - shown.discount_cents },
        period: { start: shown.period_start, end: shown.period_end }, due: shown.due_on, byMember: byMemberTotals(ps, allMembers), brl: R, brDay,
      });
      const phone = c.phone ? normalizePhoneBR(c.phone) : '';
      charge = { closing: shown, text, wa: phone ? waLink(phone, text) : null };
    }
    send(res, {
      title: c.name, user: u,
      body: views.companyPage({
        c, members: memberUsage(membersOf(c.id), open), allMembers, open, closing: companyClosing(open, c.discount_pct), closings, charge, today: today(),
        canBuy: !!u.perms.edit, canEdit: !!u.perms.approve, saved: okMsg(COMP_OK, req.query.ok), error: COMP_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/convenios/:cid(\\d+)/dados', needLogin, needApprove, (req, res) => {
    const c = companyOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const f = companyFields(req.body);
    if (!f) return res.redirect(303, `/convenios/${c.id}?erro=dados`);
    db.prepare('UPDATE company_accounts SET name = ?, doc = ?, contact = ?, phone = ?, due_days = ?, discount_pct = ?, note = ? WHERE id = ?')
      .run(f.name, f.doc, f.contact, f.phone, f.due_days, f.discount_pct, f.note, c.id);
    activity(req, 'convenio_dados', f.name, c.store_id);
    res.redirect(303, `/convenios/${c.id}?ok=dados`);
  });

  app.post('/convenios/:cid(\\d+)/pessoas', needLogin, needApprove, (req, res) => {
    const c = companyOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const person = clean(req.body.person, 80);
    const limit = moneyOpt(req.body.limit);
    if (!person || limit === null || membersOf(c.id).length >= 500) return res.redirect(303, `/convenios/${c.id}?erro=pessoa`);
    db.prepare('INSERT INTO company_members (company_id, person, badge, limit_cents) VALUES (?, ?, ?, ?)').run(c.id, person, clean(req.body.badge, 30), limit === '' ? null : limit);
    activity(req, 'convenio_pessoa', `${c.name}: ${person}`, c.store_id);
    res.redirect(303, `/convenios/${c.id}?ok=pessoa`);
  });

  const memberOf = (u, mid) => {
    const m = db.prepare('SELECT * FROM company_members WHERE id = ?').get(Number(mid));
    const c = m && companyOf(u, m.company_id);
    return c ? { m, c } : null;
  };

  app.post('/convenios/pessoas/:mid(\\d+)/limite', needLogin, needApprove, (req, res) => {
    const x = memberOf(req.user, req.params.mid);
    if (!x || x.m.archived_at) return notFound(req, res);
    const limit = moneyOpt(req.body.limit);
    if (limit === null) return res.redirect(303, `/convenios/${x.c.id}?erro=pessoa`);
    db.prepare('UPDATE company_members SET limit_cents = ? WHERE id = ?').run(limit === '' ? null : limit, x.m.id);
    activity(req, 'convenio_limite', `${x.c.name}: ${x.m.person}`, x.c.store_id);
    res.redirect(303, `/convenios/${x.c.id}?ok=limite`);
  });

  app.post('/convenios/pessoas/:mid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const x = memberOf(req.user, req.params.mid);
    if (!x || x.m.archived_at) return notFound(req, res);
    db.prepare('UPDATE company_members SET archived_at = ? WHERE id = ?').run(nowSql(), x.m.id);
    activity(req, 'convenio_pessoa_fora', `${x.c.name}: ${x.m.person}`, x.c.store_id);
    res.redirect(303, `/convenios/${x.c.id}?ok=pessoa_fora`);
  });

  app.post('/convenios/:cid(\\d+)/compras', needLogin, needEdit, (req, res) => {
    const c = companyOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const members = memberUsage(membersOf(c.id), openPurchases(c.id));
    const m = members.find((x) => x.id === Number(req.body.member_id));
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.bought_on, 60);
    if (!m || !(amount > 0) || !day) return res.redirect(303, `/convenios/${c.id}?erro=compra`);
    if (m.left != null && amount > m.left && !req.body.over) return res.redirect(303, `/convenios/${c.id}?erro=limite`);
    db.prepare('INSERT INTO company_purchases (company_id, member_id, bought_on, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, m.id, day, amount, clean(req.body.note, 120), req.user.name);
    activity(req, 'convenio_compra', `${c.name}: ${m.person}, ${R(amount)}`, c.store_id);
    res.redirect(303, `/convenios/${c.id}?ok=compra`);
  });

  app.post('/convenios/compras/:pid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const p = db.prepare('SELECT * FROM company_purchases WHERE id = ?').get(Number(req.params.pid));
    const c = p && companyOf(req.user, p.company_id);
    if (!c || p.closing_id) return notFound(req, res);
    db.prepare('DELETE FROM company_purchases WHERE id = ?').run(p.id);
    activity(req, 'convenio_compra_apagada', `${c.name}: ${R(p.amount_cents)}`, c.store_id);
    res.redirect(303, `/convenios/${c.id}?ok=compra_apagada`);
  });

  app.post('/convenios/:cid(\\d+)/fechar', needLogin, needApprove, (req, res) => {
    const c = companyOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const end = dayIn(req.body.period_end, 400);
    if (!end) return res.redirect(303, `/convenios/${c.id}?erro=fechar`);
    const ps = openPurchases(c.id).filter((p) => p.bought_on <= end);
    if (!ps.length) return res.redirect(303, `/convenios/${c.id}?erro=vazio`);
    const cl = companyClosing(ps, c.discount_pct);
    const start = ps.reduce((m, p) => (p.bought_on < m ? p.bought_on : m), end);
    let id;
    db.transaction(() => {
      id = db.prepare(`INSERT INTO company_closings (company_id, period_start, period_end, total_cents, discount_cents, due_on, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(c.id, start, end, cl.total, cl.discount, addDays(today(), c.due_days), req.user.name).lastInsertRowid;
      db.prepare(`UPDATE company_purchases SET closing_id = ? WHERE id IN (${inList(ps)})`).run(id, ...ps.map((p) => p.id));
    })();
    activity(req, 'convenio_fechado', `${c.name}: ${R(cl.net)}`, c.store_id);
    res.redirect(303, `/convenios/${c.id}?ok=fechado&fechamento=${id}`);
  });

  const closingOf = (u, id) => {
    const cl = db.prepare('SELECT * FROM company_closings WHERE id = ?').get(Number(id));
    const c = cl && companyOf(u, cl.company_id);
    return c ? { cl, c } : null;
  };

  app.post('/convenios/fechamentos/:fid(\\d+)/pago', needLogin, needApprove, (req, res) => {
    const x = closingOf(req.user, req.params.fid);
    if (!x || x.cl.paid_on) return notFound(req, res);
    const raw = String(req.body.paid ?? '').trim();
    const paid = raw ? parseMoney(raw) : x.cl.total_cents - x.cl.discount_cents;
    const day = dayIn(req.body.paid_on, 400);
    if (paid == null || !day) return res.redirect(303, `/convenios/${x.c.id}?erro=pago`);
    db.prepare('UPDATE company_closings SET paid_on = ?, paid_cents = ? WHERE id = ?').run(day, paid, x.cl.id);
    activity(req, 'convenio_pago', `${x.c.name}: ${R(paid)}`, x.c.store_id);
    res.redirect(303, `/convenios/${x.c.id}?ok=pago`);
  });

  app.post('/convenios/fechamentos/:fid(\\d+)/desfazer', needLogin, needApprove, (req, res) => {
    const x = closingOf(req.user, req.params.fid);
    if (!x || x.cl.paid_on) return notFound(req, res);
    db.transaction(() => {
      db.prepare('UPDATE company_purchases SET closing_id = NULL WHERE closing_id = ?').run(x.cl.id);
      db.prepare('DELETE FROM company_closings WHERE id = ?').run(x.cl.id);
    })();
    activity(req, 'convenio_fechamento_desfeito', x.c.name, x.c.store_id);
    res.redirect(303, `/convenios/${x.c.id}?ok=desfeito`);
  });

  app.get('/convenios/fechamentos/:fid(\\d+)/imprimir', needLogin, (req, res) => {
    const u = req.user;
    const x = closingOf(u, req.params.fid);
    if (!x) return notFound(req, res);
    const members = membersOf(x.c.id, true);
    const ps = db.prepare('SELECT * FROM company_purchases WHERE closing_id = ? ORDER BY bought_on, id').all(x.cl.id);
    send(res, {
      title: `Fechamento ${x.c.name}`, bare: true,
      body: views.companyStatement({ c: x.c, cl: x.cl, purchases: ps, members, byMember: byMemberTotals(ps, members), shop: storeName(u, x.c.store_id) || u.shop_name }),
    });
  });

  app.post('/convenios/:cid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const c = companyOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    db.prepare('UPDATE company_accounts SET archived_at = ? WHERE id = ?').run(nowSql(), c.id);
    activity(req, 'convenio_arquivado', c.name, c.store_id);
    res.redirect(303, '/convenios?ok=arquivado');
  });

  // ---------- 2. Cartão de crédito da loja ----------

  const CARD_OK = {
    cartao: 'Cartão cadastrado.', compra: 'Compra anotada no cartão.', apagada: 'Compra apagada.', lancada: 'Fatura lançada em A pagar.',
    atualizada: 'Valor da fatura atualizado em A pagar.', arquivado: 'Cartão tirado da lista.',
  };
  const CARD_ERR = {
    cartao: 'Escreva o nome do cartão, o dia do fechamento e o do vencimento (1 a 31) e, se quiser, os 4 últimos números e o limite.',
    compra: 'Escreva o que foi comprado, o valor, de 1 a 24 parcelas e um dia do último ano.',
    lancar: 'Essa fatura não tem compras.',
    paga: 'A conta dessa fatura já foi paga em A pagar: o valor não muda mais.',
  };
  const cardsOf = (u) => storeRows(u, 'store_cards', 'archived_at IS NULL', [], 'name COLLATE NOCASE');
  const cardOf = (u, id) => { const c = storeRow(u, 'store_cards', id); return c && !c.archived_at ? c : null; };
  const cardPurchases = (cardId) => db.prepare('SELECT * FROM store_card_purchases WHERE card_id = ? ORDER BY bought_on, id').all(cardId);
  const launchedOf = (cardId, month) => db.prepare(`SELECT i.*, p.amount_cents AS payable_cents, p.paid_at FROM store_card_invoices i
    LEFT JOIN payables p ON p.id = i.payable_id WHERE i.card_id = ? AND i.month = ?`).get(cardId, month);

  app.get('/cartoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const rows = cardsOf(u).map((c) => {
      const ps = cardPurchases(c.id);
      const info = cardOpenInfo(ps, c, today());
      const months = [-1, 0, 1, 2].map((k) => shiftMonth(info.open, k));
      return { c, info, invoices: months.map((m) => ({ ...cardInvoice(ps, c, m), launched: launchedOf(c.id, m) })) };
    });
    send(res, {
      title: 'Cartão de crédito da loja', user: u,
      body: views.cardsPage({ rows, today: today(), saved: okMsg(CARD_OK, req.query.ok), error: CARD_ERR[req.query.erro] || null }),
    });
  });

  app.post('/cartoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 60);
    const last4 = String(req.body.last4 || '').trim();
    const closing = intIn(req.body.closing_day, 1, 31);
    const due = intIn(req.body.due_day, 1, 31);
    const limit = moneyOpt(req.body.limit);
    if (!name || (last4 && !/^\d{4}$/.test(last4)) || !closing || !due || limit === null || cardsOf(u).length >= 30) return res.redirect(303, '/cartoes?erro=cartao');
    db.prepare('INSERT INTO store_cards (account_id, store_id, name, last4, closing_day, due_day, limit_cents, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), name, last4, closing, due, limit === '' ? null : limit, u.name);
    activity(req, 'cartao_loja', name, storeIdOf(u));
    res.redirect(303, '/cartoes?ok=cartao');
  });

  app.get('/cartoes/:cid(\\d+)', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const c = cardOf(u, req.params.cid);
    if (!c) return notFound(req, res);
    const ps = cardPurchases(c.id);
    const info = cardOpenInfo(ps, c, today());
    const month = isMonth(req.query.mes) ? req.query.mes : info.open;
    const inv = cardInvoice(ps, c, month);
    const future = cardInstallments(ps, c).filter((l) => l.month > month);
    send(res, {
      title: c.name, user: u,
      body: views.cardPage({
        c, info, month, inv, launched: launchedOf(c.id, month), futureTotal: future.reduce((t, l) => t + l.cents, 0), recent: ps.slice(-15).reverse(),
        suppliers: db.prepare('SELECT name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 300').all(u.account_id).map((s) => s.name),
        today: today(), saved: okMsg(CARD_OK, req.query.ok), error: CARD_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/cartoes/:cid(\\d+)/compras', needLogin, needApprove, (req, res) => {
    const c = cardOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const desc = clean(req.body.description, 120);
    const amount = parseMoney(req.body.amount);
    const n = String(req.body.installments ?? '').trim() ? intIn(req.body.installments, 1, 24) : 1;
    const day = dayIn(req.body.bought_on, 366);
    if (!desc || !(amount > 0) || !n || !day) return res.redirect(303, `/cartoes/${c.id}?erro=compra`);
    db.prepare('INSERT INTO store_card_purchases (card_id, bought_on, description, supplier_name, amount_cents, installments, category, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, day, desc, clean(req.body.supplier_name, 80), amount, n, clean(req.body.category, 40), req.user.name);
    activity(req, 'cartao_compra', `${c.name}: ${desc}, ${R(amount)}${n > 1 ? ` em ${n}x` : ''}`, c.store_id);
    res.redirect(303, `/cartoes/${c.id}?ok=compra`);
  });

  app.post('/cartoes/compras/:pid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const p = db.prepare('SELECT * FROM store_card_purchases WHERE id = ?').get(Number(req.params.pid));
    const c = p && cardOf(req.user, p.card_id);
    if (!c) return notFound(req, res);
    db.prepare('DELETE FROM store_card_purchases WHERE id = ?').run(p.id);
    activity(req, 'cartao_compra_apagada', `${c.name}: ${p.description}`, c.store_id);
    res.redirect(303, `/cartoes/${c.id}?ok=apagada`);
  });

  // Lança (ou atualiza) a fatura do mês em A pagar, com o vencimento do cartão. Conta já paga não muda.
  app.post('/cartoes/:cid(\\d+)/lancar', needLogin, needApprove, (req, res) => {
    const c = cardOf(req.user, req.params.cid);
    if (!c || !isMonth(req.body.mes)) return notFound(req, res);
    const month = req.body.mes;
    const inv = cardInvoice(cardPurchases(c.id), c, month);
    const back = `/cartoes/${c.id}?mes=${month}`;
    if (!inv.total) return res.redirect(303, `${back}&erro=lancar`);
    const l = launchedOf(c.id, month);
    if (l && l.payable_id && l.payable_cents != null) {
      if (l.paid_at) return res.redirect(303, `${back}&erro=paga`);
      db.transaction(() => {
        db.prepare('UPDATE payables SET amount_cents = ? WHERE id = ?').run(inv.total, l.payable_id);
        db.prepare('UPDATE store_card_invoices SET amount_cents = ?, launched_by = ?, launched_at = ? WHERE card_id = ? AND month = ?').run(inv.total, req.user.name, nowSql(), c.id, month);
      })();
      activity(req, 'cartao_fatura_atualizada', `${c.name} ${month}: ${R(inv.total)}`, c.store_id);
      return res.redirect(303, `${back}&ok=atualizada`);
    }
    db.transaction(() => {
      const pid = db.prepare('INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(req.user.account_id, c.store_id || storeIdOf(req.user), c.name, `Fatura do cartão ${c.name}${c.last4 ? ` final ${c.last4}` : ''}`, inv.due, inv.total, 'Lançada pela tela do cartão da loja').lastInsertRowid;
      db.prepare(`INSERT INTO store_card_invoices (card_id, month, payable_id, amount_cents, launched_by) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(card_id, month) DO UPDATE SET payable_id = excluded.payable_id, amount_cents = excluded.amount_cents, launched_by = excluded.launched_by, launched_at = datetime('now')`)
        .run(c.id, month, pid, inv.total, req.user.name);
    })();
    activity(req, 'cartao_fatura_lancada', `${c.name} ${month}: ${R(inv.total)}`, c.store_id);
    res.redirect(303, `${back}&ok=lancada`);
  });

  app.post('/cartoes/:cid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const c = cardOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    db.prepare('UPDATE store_cards SET archived_at = ? WHERE id = ?').run(nowSql(), c.id);
    activity(req, 'cartao_loja_arquivado', c.name, c.store_id);
    res.redirect(303, '/cartoes?ok=arquivado');
  });

  // ---------- 3. Contratos da loja ----------

  const CONTRACT_OK = { salvo: 'Contrato anotado.', reajuste: 'Reajuste anotado.', renovado: 'Renovação anotada.', arquivado: 'Contrato tirado da lista.' };
  const CONTRACT_ERR = {
    contrato: 'Escreva o nome do contrato, o começo, o fim (depois do começo, ou deixe em branco se não tem fim), o aviso prévio (0 a 365 dias) e valores em reais.',
    reajuste: 'Escreva o valor novo em reais e um dia do último ano até os próximos 60 dias.',
    renovar: 'Escolha o fim novo, depois do fim de agora.',
  };
  const contractsOf = (u) => storeRows(u, 'store_contracts', 'archived_at IS NULL', [], 'COALESCE(ends_on, \'9999\'), title COLLATE NOCASE');
  const contractOf = (u, id) => { const c = storeRow(u, 'store_contracts', id); return c && !c.archived_at ? c : null; };

  app.get('/contratos', needLogin, (req, res) => {
    const u = req.user;
    const list = contractsOf(u);
    const events = list.length ? db.prepare(`SELECT * FROM contract_events WHERE contract_id IN (${inList(list)}) ORDER BY day DESC, id DESC`).all(...list.map((c) => c.id)) : [];
    send(res, {
      title: 'Contratos da loja', user: u,
      body: views.contractsPage({
        rows: list.map((c) => ({ c, s: contractStatus(c, today()), adjust: nextAdjustment(c, today()), events: events.filter((e) => e.contract_id === c.id).slice(0, 5) })),
        monthly: list.reduce((t, c) => t + (c.monthly_cents || 0), 0), today: today(), canEdit: !!u.perms.approve, saved: okMsg(CONTRACT_OK, req.query.ok), error: CONTRACT_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/contratos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 80);
    const starts = String(req.body.starts_on || '').trim();
    const ends = String(req.body.ends_on || '').trim();
    const monthly = moneyOpt(req.body.monthly);
    const notice = String(req.body.notice_days ?? '').trim() ? intIn(req.body.notice_days, 0, 365) : 0;
    const adjustMonth = String(req.body.adjust_month ?? '').trim() ? intIn(req.body.adjust_month, 1, 12) : '';
    if (!title || !isDay(starts) || (ends && (!isDay(ends) || ends <= starts || daysBetween(starts, ends) > 3660)) || monthly === null || notice === null || adjustMonth === null
      || contractsOf(u).length >= 200) return res.redirect(303, '/contratos?erro=contrato');
    db.prepare(`INSERT INTO store_contracts (account_id, store_id, title, party, kind, monthly_cents, starts_on, ends_on, auto_renew, notice_days, adjust_month, adjust_index,
      penalty, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, storeIdOf(u), title, clean(req.body.party, 80), pick(CONTRACT_KINDS, req.body.kind, 'outro'), monthly === '' ? null : monthly, starts, ends || null,
        req.body.auto_renew ? 1 : 0, notice, adjustMonth === '' ? null : adjustMonth, pick(ADJUST_INDEX, req.body.adjust_index, 'nenhum'), clean(req.body.penalty, 160), clean(req.body.note, 200), u.name);
    activity(req, 'contrato', title, storeIdOf(u));
    res.redirect(303, '/contratos?ok=salvo');
  });

  app.post('/contratos/:kid(\\d+)/reajuste', needLogin, needApprove, (req, res) => {
    const c = contractOf(req.user, req.params.kid);
    if (!c) return notFound(req, res);
    const value = parseMoney(req.body.monthly);
    const day = dayIn(req.body.day, 366, 60);
    if (value == null || !day) return res.redirect(303, '/contratos?erro=reajuste');
    db.transaction(() => {
      db.prepare('INSERT INTO contract_events (contract_id, kind, day, old_cents, new_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, 'reajuste', day, c.monthly_cents, value, clean(req.body.note, 120), req.user.name);
      db.prepare('UPDATE store_contracts SET monthly_cents = ? WHERE id = ?').run(value, c.id);
    })();
    const pct = adjustPct(c.monthly_cents, value);
    activity(req, 'contrato_reajuste', `${c.title}: ${R(value)}${pct != null ? ` (${String(pct).replace('.', ',')}%)` : ''}`, c.store_id);
    res.redirect(303, '/contratos?ok=reajuste');
  });

  app.post('/contratos/:kid(\\d+)/renovar', needLogin, needApprove, (req, res) => {
    const c = contractOf(req.user, req.params.kid);
    if (!c || !c.ends_on) return notFound(req, res);
    const months = intIn(req.body.months, 1, 120);
    const raw = String(req.body.ends_on || '').trim();
    const end = raw || (months ? renewEnd(c.ends_on, months) : '');
    if (!isDay(end) || end <= c.ends_on || daysBetween(c.ends_on, end) > 3660) return res.redirect(303, '/contratos?erro=renovar');
    db.transaction(() => {
      db.prepare('INSERT INTO contract_events (contract_id, kind, day, old_end, new_end, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, 'renovacao', today(), c.ends_on, end, clean(req.body.note, 120), req.user.name);
      db.prepare('UPDATE store_contracts SET ends_on = ? WHERE id = ?').run(end, c.id);
    })();
    activity(req, 'contrato_renovado', `${c.title} até ${end}`, c.store_id);
    res.redirect(303, '/contratos?ok=renovado');
  });

  app.post('/contratos/:kid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const c = contractOf(req.user, req.params.kid);
    if (!c) return notFound(req, res);
    db.prepare('UPDATE store_contracts SET archived_at = ? WHERE id = ?').run(nowSql(), c.id);
    activity(req, 'contrato_arquivado', c.title, c.store_id);
    res.redirect(303, '/contratos?ok=arquivado');
  });

  // ---------- 4. Obras e reformas ----------

  const PROJ_OK = { obra: 'Obra cadastrada.', etapa: 'Orçamento da etapa salvo.', gasto: 'Gasto anotado.', apagado: 'Gasto apagado.', pago: 'Gasto marcado como pago.', concluida: 'Obra marcada como concluída.', reaberta: 'Obra reaberta.', arquivado: 'Obra tirada da lista.' };
  const PROJ_ERR = {
    obra: 'Escreva o nome da obra e, se quiser, o orçamento em reais e as datas (a previsão depois do começo).',
    etapa: 'Escreva o nome da etapa e o orçamento dela em reais.',
    gasto: 'Escreva o que foi gasto, o valor e um dia dos últimos 2 anos até hoje.',
  };
  const projectsOf = (u) => storeRows(u, 'store_projects', 'archived_at IS NULL', [], 'done_on IS NOT NULL, id DESC');
  const projectOf = (u, id) => { const p = storeRow(u, 'store_projects', id); return p && !p.archived_at ? p : null; };
  const budgetsOf = (pid) => db.prepare('SELECT * FROM project_budgets WHERE project_id = ? ORDER BY stage COLLATE NOCASE').all(pid);
  const costsOf = (pid) => db.prepare('SELECT * FROM project_costs WHERE project_id = ? ORDER BY spent_on DESC, id DESC').all(pid);

  app.get('/obras', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Obras e reformas', user: u,
      body: views.projectsPage({
        rows: projectsOf(u).map((p) => ({ p, s: projectSummary(p, budgetsOf(p.id), costsOf(p.id)) })),
        today: today(), canEdit: !!u.perms.approve, saved: okMsg(PROJ_OK, req.query.ok), error: PROJ_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/obras', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 80);
    const budget = moneyOpt(req.body.budget);
    const starts = String(req.body.starts_on || '').trim();
    const target = String(req.body.target_on || '').trim();
    if (!title || budget === null || (starts && !isDay(starts)) || (target && (!isDay(target) || (starts && target < starts))) || projectsOf(u).length >= 100) return res.redirect(303, '/obras?erro=obra');
    const id = db.prepare('INSERT INTO store_projects (account_id, store_id, title, budget_cents, starts_on, target_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), title, budget === '' ? null : budget, starts || null, target || null, clean(req.body.note, 200), u.name).lastInsertRowid;
    activity(req, 'obra', title, storeIdOf(u));
    res.redirect(303, `/obras/${id}?ok=obra`);
  });

  app.get('/obras/:oid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const p = projectOf(u, req.params.oid);
    if (!p) return notFound(req, res);
    const budgets = budgetsOf(p.id);
    const costs = costsOf(p.id);
    send(res, {
      title: p.title, user: u,
      body: views.projectPage({
        p, s: projectSummary(p, budgets, costs), costs, stages: [...new Set([...budgets.map((b) => b.stage), ...costs.map((c) => c.stage).filter(Boolean)])],
        today: today(), canEdit: !!u.perms.approve, saved: okMsg(PROJ_OK, req.query.ok), error: PROJ_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/obras/:oid(\\d+)/etapas', needLogin, needApprove, (req, res) => {
    const p = projectOf(req.user, req.params.oid);
    if (!p) return notFound(req, res);
    const stage = clean(req.body.stage, 50);
    const budget = parseMoney(req.body.budget);
    if (!stage || budget == null || budgetsOf(p.id).length >= 40) return res.redirect(303, `/obras/${p.id}?erro=etapa`);
    db.prepare('INSERT INTO project_budgets (project_id, stage, budget_cents) VALUES (?, ?, ?) ON CONFLICT(project_id, stage) DO UPDATE SET budget_cents = excluded.budget_cents')
      .run(p.id, stage, budget);
    activity(req, 'obra_etapa', `${p.title}: ${stage} ${R(budget)}`, p.store_id);
    res.redirect(303, `/obras/${p.id}?ok=etapa`);
  });

  app.post('/obras/:oid(\\d+)/gastos', needLogin, needApprove, (req, res) => {
    const p = projectOf(req.user, req.params.oid);
    if (!p) return notFound(req, res);
    const desc = clean(req.body.description, 120);
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.spent_on, 730);
    if (!desc || !(amount > 0) || !day || costsOf(p.id).length >= 2000) return res.redirect(303, `/obras/${p.id}?erro=gasto`);
    db.prepare('INSERT INTO project_costs (project_id, stage, description, supplier_name, amount_cents, spent_on, paid, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, clean(req.body.stage, 50), desc, clean(req.body.supplier_name, 80), amount, day, req.body.unpaid ? 0 : 1, req.user.name);
    activity(req, 'obra_gasto', `${p.title}: ${desc}, ${R(amount)}`, p.store_id);
    res.redirect(303, `/obras/${p.id}?ok=gasto`);
  });

  const costOf = (u, gid) => {
    const g = db.prepare('SELECT * FROM project_costs WHERE id = ?').get(Number(gid));
    const p = g && projectOf(u, g.project_id);
    return p ? { g, p } : null;
  };

  app.post('/obras/gastos/:gid(\\d+)/pago', needLogin, needApprove, (req, res) => {
    const x = costOf(req.user, req.params.gid);
    if (!x || x.g.paid) return notFound(req, res);
    db.prepare('UPDATE project_costs SET paid = 1 WHERE id = ?').run(x.g.id);
    activity(req, 'obra_gasto_pago', `${x.p.title}: ${x.g.description}`, x.p.store_id);
    res.redirect(303, `/obras/${x.p.id}?ok=pago`);
  });

  app.post('/obras/gastos/:gid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const x = costOf(req.user, req.params.gid);
    if (!x) return notFound(req, res);
    db.prepare('DELETE FROM project_costs WHERE id = ?').run(x.g.id);
    activity(req, 'obra_gasto_apagado', `${x.p.title}: ${x.g.description}`, x.p.store_id);
    res.redirect(303, `/obras/${x.p.id}?ok=apagado`);
  });

  app.post('/obras/:oid(\\d+)/concluir', needLogin, needApprove, (req, res) => {
    const p = projectOf(req.user, req.params.oid);
    if (!p) return notFound(req, res);
    const reopen = !!p.done_on;
    db.prepare('UPDATE store_projects SET done_on = ? WHERE id = ?').run(reopen ? null : today(), p.id);
    activity(req, reopen ? 'obra_reaberta' : 'obra_concluida', p.title, p.store_id);
    res.redirect(303, `/obras/${p.id}?ok=${reopen ? 'reaberta' : 'concluida'}`);
  });

  app.post('/obras/:oid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const p = projectOf(req.user, req.params.oid);
    if (!p) return notFound(req, res);
    db.prepare('UPDATE store_projects SET archived_at = ? WHERE id = ?').run(nowSql(), p.id);
    activity(req, 'obra_arquivada', p.title, p.store_id);
    res.redirect(303, '/obras?ok=arquivado');
  });

  // ---------- 5. Treinamentos da equipe ----------

  const TRAIN_OK = { salvo: 'Treinamento anotado.', apagado: 'Treinamento apagado.' };
  const trainingsOf = (u) => storeRows(u, 'trainings', '1', [], 'done_on DESC, id DESC');

  app.get('/treinamentos', needLogin, (req, res) => {
    const u = req.user;
    const rows = trainingsOf(u);
    const people = trainingsByPerson(rows, personKey).map((g) => ({ ...g, items: g.items.map((t) => ({ t, s: trainingStatus(t, today()) })) }));
    const all = people.flatMap((g) => g.items.map((x) => ({ ...x, person: g.person })));
    send(res, {
      title: 'Treinamentos da equipe', user: u,
      body: views.trainingsPage({
        people, alerts: all.filter((x) => x.s.state === 'vencido' || x.s.state === 'vence').sort((a, b) => a.t.expires_on.localeCompare(b.t.expires_on)),
        recent: rows.slice(0, 30), courses: [...new Set([...COURSES, ...rows.map((t) => t.course)])], names: peopleNames(u), today: today(),
        canEdit: !!u.perms.approve, saved: okMsg(TRAIN_OK, req.query.ok),
        error: req.query.erro ? 'Escreva quem fez (um nome por linha), o curso, um dia dos últimos 10 anos até hoje e, se tiver, a validade em meses (1 a 120) e as horas.' : null,
      }),
    });
  });

  app.post('/treinamentos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const people = [...new Set(String(req.body.people || '').split(/[\n,;]/).map((s) => clean(s, 80)).filter(Boolean))];
    const course = clean(req.body.course, 100);
    const day = dayIn(req.body.done_on, 3660);
    const months = String(req.body.valid_months ?? '').trim() ? intIn(req.body.valid_months, 1, 120) : '';
    const rawH = String(req.body.hours ?? '').trim().replace(',', '.');
    const hours = rawH ? (/^\d{1,3}(\.\d)?$/.test(rawH) && Number(rawH) > 0 ? Number(rawH) : null) : '';
    if (!people.length || people.length > 50 || !course || !day || months === null || hours === null) return res.redirect(303, '/treinamentos?erro=1');
    const expires = months ? trainingExpiry(day, months) : null;
    const ins = db.prepare(`INSERT INTO trainings (account_id, store_id, person, course, provider, done_on, valid_months, expires_on, hours, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    db.transaction(() => {
      for (const p of people) ins.run(u.account_id, storeIdOf(u), p, course, clean(req.body.provider, 80), day, months || null, expires, hours === '' ? null : hours, clean(req.body.note, 160), u.name);
    })();
    activity(req, 'treinamento', `${course}: ${people.length === 1 ? people[0] : `${people.length} pessoas`}`, storeIdOf(u));
    res.redirect(303, '/treinamentos?ok=salvo');
  });

  app.post('/treinamentos/:tid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const t = storeRow(req.user, 'trainings', req.params.tid);
    if (!t) return notFound(req, res);
    db.prepare('DELETE FROM trainings WHERE id = ?').run(t.id);
    activity(req, 'treinamento_apagado', `${t.course}: ${t.person}`, t.store_id);
    res.redirect(303, '/treinamentos?ok=apagado');
  });

  // ---------- 6. Faltas e atrasos ----------

  const ABS_OK = { salvo: 'Anotado.', apagado: 'Lançamento apagado.' };

  app.get('/ausencias', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'staff_absences', 'day LIKE ?', [`${month}-%`], 'day DESC, id DESC');
    const person = clean(req.query.pessoa, 80);
    const history = person ? storeRows(u, 'staff_absences', 'day >= ?', [addDays(today(), -365)], 'day DESC, id DESC').filter((r) => personKey(r.person) === personKey(person)) : null;
    send(res, {
      title: 'Faltas e atrasos', user: u,
      body: views.absencesPage({
        rows, summary: absenceSummary(rows, personKey), month, current: thisMonth(), person, history, historySummary: history ? absenceSummary(history, personKey)[0] || null : null,
        names: peopleNames(u), today: today(), hasStore: !!u.store, saved: okMsg(ABS_OK, req.query.ok),
        error: req.query.erro ? 'Escreva o nome, um dia dos últimos 120 dias até hoje e, para atraso ou saída, o tempo (como 20, 1:15 ou 1h).' : null,
      }),
    });
  });

  app.post('/ausencias', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 80);
    const kind = pick(ABSENCE_KINDS, req.body.kind, null);
    const day = dayIn(req.body.day, 120);
    const minutes = kind && kind !== 'falta' ? parseMinutes(req.body.minutes) : null;
    if (!person || !kind || !day || (kind !== 'falta' && !minutes)) return res.redirect(303, '/ausencias?erro=1');
    db.prepare('INSERT INTO staff_absences (account_id, store_id, person, day, kind, minutes, justified, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, day, kind, minutes, pick(ABSENCE_JUSTIFY, req.body.justified, 'nao'), clean(req.body.note, 120), u.name);
    activity(req, 'ausencia', `${ABSENCE_KINDS[kind]}: ${person}`, storeIdOf(u));
    res.redirect(303, `/ausencias?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/ausencias/:aid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const a = storeRow(req.user, 'staff_absences', req.params.aid);
    if (!a) return notFound(req, res);
    db.prepare('DELETE FROM staff_absences WHERE id = ?').run(a.id);
    activity(req, 'ausencia_apagada', `${ABSENCE_KINDS[a.kind] || a.kind}: ${a.person}`, a.store_id);
    res.redirect(303, `/ausencias?ok=apagado&mes=${a.day.slice(0, 7)}`);
  });

  // ---------- 7. Mural de avisos ----------

  const NOTICE_OK = { salvo: 'Aviso publicado no mural.', lido: 'Marcado como lido.', arquivado: 'Aviso tirado do mural.' };
  // Avisos que a pessoa vê: os da conta toda e os das lojas dela.
  const noticesFor = (u, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM notices WHERE account_id = ? AND ${storeClause(u)}
    AND archived_at IS NULL AND (${where}) ORDER BY pinned DESC, id DESC`).all(u.account_id, ...u.storeIds, ...args) : []);
  const activeNotices = (u) => noticesFor(u, 'expires_on IS NULL OR expires_on >= ?', [today()]);
  const unreadCount = (u) => {
    const list = activeNotices(u);
    if (!list.length) return 0;
    const read = new Set(db.prepare(`SELECT notice_id FROM notice_reads WHERE user_id = ? AND notice_id IN (${inList(list)})`).all(u.id, ...list.map((n) => n.id)).map((r) => r.notice_id));
    return list.filter((n) => !read.has(n.id)).length;
  };
  // Quem devia ver o aviso: todo mundo da conta, menos quem está preso a outra loja.
  const audience = (u, n) => team(u.account_id).filter((p) => !n.store_id || !p.store_id || p.store_id === n.store_id);

  app.get('/mural', needLogin, (req, res) => {
    const u = req.user;
    const list = activeNotices(u);
    const reads = list.length ? db.prepare(`SELECT * FROM notice_reads WHERE notice_id IN (${inList(list)})`).all(...list.map((n) => n.id)) : [];
    send(res, {
      title: 'Mural de avisos', user: u,
      body: views.noticesPage({
        rows: list.map((n) => {
          const rs = reads.filter((r) => r.notice_id === n.id);
          return { n, mine: rs.some((r) => r.user_id === u.id), who: u.perms.approve ? noticeReaders(audience(u, n), rs) : null, store: n.store_id ? storeName(u, n.store_id) : '' };
        }),
        multi: u.allStores.length > 1, today: today(), canEdit: !!u.perms.approve, saved: okMsg(NOTICE_OK, req.query.ok),
        error: req.query.erro ? 'Escreva o título do aviso e, se quiser, até quando ele fica no mural (de hoje até 1 ano).' : null,
      }),
    });
  });

  app.post('/mural', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 100);
    const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim().slice(0, 1500);
    const until = String(req.body.expires_on || '').trim();
    if (!title || (until && (!isDay(until) || until < today() || until > addDays(today(), 366))) || noticesFor(u).length >= 200) return res.redirect(303, '/mural?erro=1');
    const id = db.prepare('INSERT INTO notices (account_id, store_id, title, body, pinned, expires_on, created_by_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, req.body.all_stores ? null : storeIdOf(u), title, body, req.body.pinned ? 1 : 0, until || null, u.id, u.name).lastInsertRowid;
    // Quem escreveu já leu.
    db.prepare('INSERT OR IGNORE INTO notice_reads (notice_id, user_id) VALUES (?, ?)').run(id, u.id);
    activity(req, 'aviso_mural', title, storeIdOf(u));
    res.redirect(303, '/mural?ok=salvo');
  });

  app.post('/mural/:nid(\\d+)/li', needLogin, (req, res) => {
    const u = req.user;
    const n = noticesFor(u, 'id = ?', [Number(req.params.nid)])[0];
    if (!n || !noticeActive(n, today())) return notFound(req, res);
    db.prepare('INSERT OR IGNORE INTO notice_reads (notice_id, user_id) VALUES (?, ?)').run(n.id, u.id);
    res.redirect(303, '/mural?ok=lido');
  });

  app.post('/mural/:nid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const n = noticesFor(req.user, 'id = ?', [Number(req.params.nid)])[0];
    if (!n) return notFound(req, res);
    db.prepare('UPDATE notices SET archived_at = ? WHERE id = ?').run(nowSql(), n.id);
    activity(req, 'aviso_mural_arquivado', n.title, n.store_id);
    res.redirect(303, '/mural?ok=arquivado');
  });

  // ---------- 8. Pesquisa de satisfação ----------

  const surveyOf = (accountId) => db.prepare('SELECT * FROM surveys WHERE account_id = ?').get(accountId);
  const newToken = () => crypto.randomBytes(18).toString('base64url');
  const surveyUrl = (req, s) => `${cfg.publicUrl || `${req.protocol}://${req.get('host')}`}/avalie/${s.token}`;
  const DEFAULT_QUESTION = 'De 0 a 10, quanto você recomendaria a nossa loja para um amigo?';
  const SURVEY_OK = { salvo: 'Pesquisa salva.', link: 'Link novo criado. O link antigo parou de funcionar.', escondida: 'Resposta escondida.' };

  app.get('/pesquisa', needLogin, (req, res) => {
    const u = req.user;
    const s = surveyOf(u.account_id);
    const month = monthOf(req.query.mes);
    const answers = s ? db.prepare('SELECT * FROM survey_answers WHERE survey_id = ? AND hidden_at IS NULL AND answered_on LIKE ? ORDER BY id DESC').all(s.id, `${month}-%`) : [];
    const months = s ? [-5, -4, -3, -2, -1, 0].map((k) => shiftMonth(month, k)).map((m) => ({
      month: m, ...npsSummary(db.prepare('SELECT score FROM survey_answers WHERE survey_id = ? AND hidden_at IS NULL AND answered_on LIKE ?').all(s.id, `${m}-%`)),
    })) : [];
    send(res, {
      title: 'Pesquisa de satisfação', user: u,
      body: views.surveyPage({
        s, url: s ? surveyUrl(req, s) : null, month, current: thisMonth(), summary: npsSummary(answers), answers, months, defaultQuestion: DEFAULT_QUESTION, shop: u.shop_name,
        canEdit: !!u.perms.approve, showContact: !!u.perms.approve, saved: okMsg(SURVEY_OK, req.query.ok), error: req.query.erro ? 'Escreva o nome da loja e a pergunta.' : null,
      }),
    });
  });

  app.post('/pesquisa', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 80) || u.shop_name || '';
    const question = clean(req.body.question, 160) || DEFAULT_QUESTION;
    if (!title) return res.redirect(303, '/pesquisa?erro=1');
    const s = surveyOf(u.account_id);
    if (s) db.prepare('UPDATE surveys SET title = ?, question = ?, enabled = ?, store_id = COALESCE(store_id, ?) WHERE id = ?').run(title, question, req.body.enabled ? 1 : 0, storeIdOf(u), s.id);
    else db.prepare('INSERT INTO surveys (account_id, store_id, token, title, question, enabled) VALUES (?, ?, ?, ?, ?, ?)').run(u.account_id, storeIdOf(u), newToken(), title, question, req.body.enabled ? 1 : 0);
    activity(req, 'pesquisa', req.body.enabled ? 'ligada' : 'desligada');
    res.redirect(303, '/pesquisa?ok=salvo');
  });

  app.post('/pesquisa/novo-link', needLogin, needApprove, (req, res) => {
    const s = surveyOf(req.user.account_id);
    if (!s) return res.redirect(303, '/pesquisa');
    db.prepare('UPDATE surveys SET token = ? WHERE id = ?').run(newToken(), s.id);
    activity(req, 'pesquisa_link', '');
    res.redirect(303, '/pesquisa?ok=link');
  });

  app.post('/pesquisa/respostas/:rid(\\d+)/esconder', needLogin, needApprove, (req, res) => {
    const s = surveyOf(req.user.account_id);
    const a = s && db.prepare('SELECT * FROM survey_answers WHERE id = ? AND survey_id = ?').get(Number(req.params.rid), s.id);
    if (!a || a.hidden_at) return notFound(req, res);
    db.prepare('UPDATE survey_answers SET hidden_at = ? WHERE id = ?').run(nowSql(), a.id);
    activity(req, 'pesquisa_resposta_escondida', `nota ${a.score}`);
    res.redirect(303, `/pesquisa?ok=escondida&mes=${a.answered_on.slice(0, 7)}`);
  });

  app.get('/pesquisa/cartaz', needLogin, (req, res) => {
    const s = surveyOf(req.user.account_id);
    if (!s) return res.redirect(303, '/pesquisa');
    send(res, { title: 'Cartaz da pesquisa', bare: true, body: views.surveyPoster({ s, url: surveyUrl(req, s) }) });
  });

  const publicSurvey = (token) => (/^[A-Za-z0-9_-]{16,40}$/.test(String(token || '')) ? db.prepare('SELECT * FROM surveys WHERE token = ? AND enabled = 1').get(token) : null);
  const surveyHits = new Map();
  const sendPublic = (res, title, body, status = 200) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    send(res, { title, bare: true, body }, status);
  };

  app.get('/avalie/:token', (req, res) => {
    const s = publicSurvey(req.params.token);
    if (!s) return sendPublic(res, 'Pesquisa', views.surveyGone(), 404);
    sendPublic(res, s.title, views.surveyForm({ s, error: null, values: {} }));
  });

  app.post('/avalie/:token', (req, res) => {
    const s = publicSurvey(req.params.token);
    if (!s) return sendPublic(res, 'Pesquisa', views.surveyGone(), 404);
    const values = { score: req.body.score, comment: String(req.body.comment || '').replace(/\r\n/g, '\n').trim().slice(0, 600), contact: clean(req.body.contact, 80) };
    const again = (error, status = 400) => sendPublic(res, s.title, views.surveyForm({ s, error, values }), status);
    const score = parseScore(values.score);
    if (score == null) return again('Escolha uma nota de 0 a 10.');
    // Só a resposta que seria gravada conta no limite.
    const ipKey = crypto.createHash('sha256').update(`${req.ip}|survey|${s.id}`).digest('hex').slice(0, 24);
    if (!rateWindow(surveyHits, ipKey, cfg.now().getTime(), 3)) return again('Muitas respostas seguidas. Espere um minuto e tente de novo.', 429);
    const todayCount = db.prepare("SELECT COUNT(*) AS c FROM survey_answers WHERE survey_id = ? AND created_at >= datetime('now', '-1 day')").get(s.id).c;
    if (todayCount >= 300) return again('A loja recebeu muitas respostas hoje. Tente de novo amanhã.', 429);
    db.prepare('INSERT INTO survey_answers (survey_id, score, comment, contact, ip_hash, answered_on) VALUES (?, ?, ?, ?, ?, ?)').run(s.id, score, values.comment, values.contact, ipKey, today());
    sendPublic(res, s.title, views.surveyThanks({ s, score }));
  });

  // ---------- 9. Recibos de pagamento ----------

  const RECEIPT_OK = { salvo: 'Recibo feito. Imprima e peça a assinatura de quem recebeu.', cancelado: 'Recibo cancelado.' };
  const receiptOf = (u, id) => storeRow(u, 'payment_receipts', id);

  app.get('/recibos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'payment_receipts', 'paid_on LIKE ?', [`${month}-%`], 'number DESC');
    const payees = [...new Set(storeRows(u, 'payment_receipts', 'canceled_at IS NULL', [], 'id DESC').map((r) => r.payee))].slice(0, 100);
    send(res, {
      title: 'Recibos de pagamento', user: u,
      body: views.receiptsPage({
        rows, total: rows.filter((r) => !r.canceled_at).reduce((t, r) => t + r.amount_cents, 0), month, current: thisMonth(), payees, today: today(), hasStore: !!u.store,
        saved: okMsg(RECEIPT_OK, req.query.ok), error: req.query.erro ? 'Escreva quem recebeu, o valor, a que se refere e um dia dos últimos 90 dias até hoje. O CPF ou CNPJ, se tiver, precisa estar certo.' : null,
      }),
    });
  });

  app.post('/recibos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const payee = clean(req.body.payee, 80);
    const doc = parseDoc(req.body.payee_doc);
    const amount = parseMoney(req.body.amount);
    const desc = clean(req.body.description, 200);
    const day = dayIn(req.body.paid_on, 90);
    if (!payee || doc === null || !(amount > 0) || amount > 100000000 || !desc || !day) return res.redirect(303, '/recibos?erro=1');
    let id;
    db.transaction(() => {
      const number = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM payment_receipts WHERE account_id = ?').get(u.account_id).n;
      id = db.prepare(`INSERT INTO payment_receipts (account_id, store_id, number, payee, payee_doc, amount_cents, description, paid_on, method, city, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), number, payee, doc, amount, desc, day, pick(PAY_METHODS, req.body.method, 'dinheiro'),
        clean(req.body.city, 60), u.name).lastInsertRowid;
    })();
    activity(req, 'recibo', `${payee}: ${R(amount)}`, storeIdOf(u));
    res.redirect(303, `/recibos/${id}?ok=salvo`);
  });

  app.get('/recibos/:rid(\\d+)', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const r = receiptOf(u, req.params.rid);
    if (!r) return notFound(req, res);
    const store = r.store_id ? db.prepare('SELECT name, doc, address FROM stores WHERE id = ? AND account_id = ?').get(r.store_id, u.account_id) : null;
    send(res, {
      title: `Recibo nº ${r.number}`, user: u,
      body: views.receiptPage({ r, words: moneyWords(r.amount_cents), payer: { name: (store && store.name) || u.shop_name, doc: store ? store.doc : '', address: store ? store.address : '' }, saved: okMsg(RECEIPT_OK, req.query.ok) }),
    });
  });

  app.post('/recibos/:rid(\\d+)/cancelar', needLogin, needApprove, (req, res) => {
    const r = receiptOf(req.user, req.params.rid);
    if (!r || r.canceled_at) return notFound(req, res);
    db.prepare('UPDATE payment_receipts SET canceled_at = ?, canceled_by = ? WHERE id = ?').run(nowSql(), req.user.name, r.id);
    activity(req, 'recibo_cancelado', `nº ${r.number}`, r.store_id);
    res.redirect(303, `/recibos/${r.id}?ok=cancelado`);
  });

  // ---------- 10. Agenda de impostos e obrigações ----------

  const OB_OK = { salvo: 'Obrigação cadastrada.', sugeridas: 'Obrigações sugeridas cadastradas. Confira as datas com o seu contador.', feito: 'Marcado como feito.', desfeito: 'Marcação desfeita.', arquivado: 'Obrigação tirada da agenda.' };
  const OB_ERR = {
    obrigacao: 'Escreva o nome, o dia do vencimento (1 a 31) e, se for anual, o mês.',
    feito: 'Escolha o mês (ou ano) e um dia até hoje. O valor, se tiver, em reais.',
    sugeridas: 'Marque pelo menos uma obrigação.',
  };
  const obligationsOf = (u) => storeRows(u, 'obligations', 'archived_at IS NULL', [], 'due_day, name COLLATE NOCASE');
  const obligationOf = (u, id) => { const o = storeRow(u, 'obligations', id); return o && !o.archived_at ? o : null; };
  const doneOf = (ids) => (ids.length ? db.prepare(`SELECT * FROM obligation_done WHERE obligation_id IN (${inList(ids)}) ORDER BY period DESC`).all(...ids) : []);
  const agendaFor = (u) => {
    const list = obligationsOf(u);
    const done = doneOf(list.map((o) => o.id));
    const extra = holidaysOf(db, u.account_id);
    return list.map((o) => ({ o, agenda: obligationAgenda(o, done.filter((d) => d.obligation_id === o.id), today(), extra) }));
  };

  app.get('/obrigacoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const rows = agendaFor(u);
    const items = rows.flatMap(({ o, agenda }) => agenda.map((a) => ({ o, a })));
    const have = new Set(rows.map(({ o }) => personKey(o.name)));
    send(res, {
      title: 'Impostos e obrigações', user: u,
      body: views.obligationsPage({
        rows,
        late: items.filter((x) => x.a.state === 'atrasado').sort((a, b) => a.a.due.localeCompare(b.a.due)),
        next: items.filter((x) => ['hoje', 'vence', 'futuro'].includes(x.a.state) && x.a.left <= 45).sort((a, b) => a.a.due.localeCompare(b.a.due)),
        done: items.filter((x) => x.a.state === 'feito').sort((a, b) => b.a.due.localeCompare(a.a.due)).slice(0, 15),
        presets: OBLIGATION_PRESETS.filter((p) => !have.has(personKey(p.name))), today: today(), saved: okMsg(OB_OK, req.query.ok), error: OB_ERR[req.query.erro] || null,
      }),
    });
  });

  const insertObligation = (u, o) => db.prepare(`INSERT INTO obligations (account_id, store_id, name, kind, frequency, due_day, due_month, shift, note, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, null, o.name, o.kind, o.frequency, o.due_day, o.due_month || null, o.shift, o.note || '', u.name);

  app.post('/obrigacoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    const frequency = pick({ mensal: 1, anual: 1 }, req.body.frequency, 'mensal');
    const dueDay = intIn(req.body.due_day, 1, 31);
    const dueMonth = frequency === 'anual' ? intIn(req.body.due_month, 1, 12) : null;
    if (!name || !dueDay || (frequency === 'anual' && !dueMonth) || obligationsOf(u).length >= 100) return res.redirect(303, '/obrigacoes?erro=obrigacao');
    insertObligation(u, { name, kind: pick(OBLIGATION_KINDS, req.body.kind, 'outro'), frequency, due_day: dueDay, due_month: dueMonth, shift: pick(OBLIGATION_SHIFT, req.body.shift, 'manter'), note: clean(req.body.note, 160) });
    activity(req, 'obrigacao', name);
    res.redirect(303, '/obrigacoes?ok=salvo');
  });

  app.post('/obrigacoes/sugeridas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const keys = new Set([].concat(req.body.preset || []));
    const have = new Set(obligationsOf(u).map((o) => personKey(o.name)));
    const chosen = OBLIGATION_PRESETS.filter((p) => keys.has(p.key) && !have.has(personKey(p.name)));
    if (!chosen.length) return res.redirect(303, '/obrigacoes?erro=sugeridas');
    db.transaction(() => { for (const p of chosen) insertObligation(u, p); })();
    activity(req, 'obrigacao', `${chosen.length} sugeridas`);
    res.redirect(303, '/obrigacoes?ok=sugeridas');
  });

  app.post('/obrigacoes/:oid(\\d+)/feito', needLogin, needApprove, (req, res) => {
    const o = obligationOf(req.user, req.params.oid);
    if (!o) return notFound(req, res);
    const period = String(req.body.period || '').trim();
    const okPeriod = o.frequency === 'anual' ? /^\d{4}$/.test(period) && period <= String(Number(today().slice(0, 4)) + 1) : isMonth(period) && period <= shiftMonth(thisMonth(), 2);
    const day = dayIn(req.body.done_on, 730);
    const amount = moneyOpt(req.body.amount);
    if (!okPeriod || !day || amount === null) return res.redirect(303, '/obrigacoes?erro=feito');
    db.prepare(`INSERT INTO obligation_done (obligation_id, period, done_on, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(obligation_id, period) DO UPDATE SET done_on = excluded.done_on, amount_cents = excluded.amount_cents, note = excluded.note, created_by = excluded.created_by`)
      .run(o.id, period, day, amount === '' ? null : amount, clean(req.body.note, 120), req.user.name);
    activity(req, 'obrigacao_feita', `${o.name} ${period}${amount ? `: ${R(amount)}` : ''}`);
    res.redirect(303, '/obrigacoes?ok=feito');
  });

  app.post('/obrigacoes/feitos/:did(\\d+)/desfazer', needLogin, needApprove, (req, res) => {
    const d = db.prepare('SELECT * FROM obligation_done WHERE id = ?').get(Number(req.params.did));
    const o = d && obligationOf(req.user, d.obligation_id);
    if (!o) return notFound(req, res);
    db.prepare('DELETE FROM obligation_done WHERE id = ?').run(d.id);
    activity(req, 'obrigacao_desfeita', `${o.name} ${d.period}`);
    res.redirect(303, '/obrigacoes?ok=desfeito');
  });

  app.post('/obrigacoes/:oid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const o = obligationOf(req.user, req.params.oid);
    if (!o) return notFound(req, res);
    db.prepare('UPDATE obligations SET archived_at = ? WHERE id = ?').run(nowSql(), o.id);
    activity(req, 'obrigacao_arquivada', o.name);
    res.redirect(303, '/obrigacoes?ok=arquivado');
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const approve = !!u.perms.approve;
    const contracts = contractsOf(u).filter((c) => { const s = contractStatus(c, today()); return s.state === 'aviso' || s.state === 'vencido'; }).length;
    const trainings = trainingsByPerson(trainingsOf(u), personKey).flatMap((g) => g.items).filter((t) => { const s = trainingStatus(t, today()).state; return s === 'vencido' || s === 'vence'; }).length;
    const obligations = approve ? agendaFor(u).flatMap((r) => r.agenda).filter((a) => a.state === 'atrasado' || a.state === 'hoje').length : 0;
    let invoices = 0;
    if (approve) {
      for (const c of cardsOf(u)) {
        const ps = cardPurchases(c.id);
        const { open } = cardOpenInfo(ps, c, today());
        // A fatura que já fechou (a anterior à aberta) e vence em até 7 dias, se ainda não foi lançada.
        const closed = shiftMonth(open, -1);
        const inv = cardInvoice(ps, c, closed);
        if (inv.total && inv.due >= today() && inv.due <= addDays(today(), 7) && !launchedOf(c.id, closed)) invoices += 1;
      }
    }
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Avisos do mural que você ainda não leu', href: '/mural', n: unreadCount(u) },
      { label: 'Contratos no prazo do aviso prévio ou vencidos', href: '/contratos', n: contracts },
      { label: 'Treinamentos vencidos ou vencendo em 30 dias', href: '/treinamentos', n: trainings },
      { label: 'Impostos e obrigações atrasados ou para hoje', href: '/obrigacoes', n: obligations },
      { label: 'Fatura do cartão da loja vencendo e ainda fora de A pagar', href: '/cartoes', n: invoices },
    ];
  };

  return { todayLinks, unreadCount };
}

module.exports = { registerGerencia };
