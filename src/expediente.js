'use strict';

// Décima sétima rodada: cartão fidelidade, adiantamentos da equipe, comissão dos vendedores, férias da equipe, veículo da
// loja, entregas para clientes, orçamentos para clientes, divisão das gorjetas, uniformes e EPIs e pagamento da equipe.
// Nada aqui manda mensagem a ninguém: o que vira conta a pagar fica só dentro do app.

const {
  daysBetween, personKey, parseBirthday, LOYALTY_DEFAULT, pointsFor, loyaltyBalance, upcomingBirthdays, advancesByPerson,
  commissionReport, VACATION_MAX_DAYS, vacationPlan, vacationDaysInYear, VEHICLE_KINDS, vehicleStats, odometerFits,
  DELIVERY_STATUS, DELIVERY_NEXT, DELIVERY_PAY, courierSummary, CQ_STATUS, customerQuoteTotal, quoteState, quoteConversion,
  TIP_METHODS, parseTipPeople, splitTips, tipsByPerson, GEAR_KINDS, gearStatus, payMonth,
} = require('./core/workday');
const { parsePct, parseTime, shiftHours } = require('./core/backstage');
const { listProducts } = require('./products');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, shiftMonth } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const views = require('./views/expediente');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,7}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };
const brDay = (day) => String(day || '').split('-').reverse().join('/');

function registerExpediente(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  const nowSql = () => cfg.now().toISOString().slice(0, 19).replace('T', ' ');
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId: null, action, detail });
  const monthOf = (q, max = thisMonth()) => (isMonth(q) && q <= max ? q : thisMonth());
  const storeRows = (u, table, where = '1', args = [], order = 'id') => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND (${where}) ORDER BY ${order}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);
  const storeIdOf = (u) => (u.store ? u.store.id : null);
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => (id ? db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId) : null);
  // Nomes para sugerir nos campos de pessoa: a equipe do app e quem já apareceu na escala.
  const peopleNames = (u) => {
    const names = db.prepare('SELECT name FROM users WHERE id = ? OR owner_id = ?').all(u.account_id, u.account_id).map((x) => x.name);
    const shifts = db.prepare('SELECT DISTINCT person FROM staff_shifts WHERE account_id = ? ORDER BY person').all(u.account_id).map((x) => x.person);
    const seen = new Map();
    for (const n of [...names, ...shifts]) if (n && !seen.has(personKey(n))) seen.set(personKey(n), n);
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  };
  const dayIn = (raw, back, ahead = 0) => {
    const day = String(raw || '').trim() || today();
    return isDay(day) && day >= addDays(today(), -back) && day <= addDays(today(), ahead) ? day : null;
  };

  // ---------- 1. Cartão fidelidade ----------

  const loyaltyRule = (accountId) => db.prepare('SELECT * FROM loyalty_settings WHERE account_id = ?').get(accountId) || null;
  const customerOf = (u, id) => db.prepare('SELECT * FROM loyalty_customers WHERE id = ? AND account_id = ?').get(Number(id), u.account_id);
  const entriesOf = (cid) => db.prepare('SELECT * FROM loyalty_entries WHERE customer_id = ? ORDER BY created_at DESC, id DESC').all(cid);
  const LOY_OK = {
    regra: 'Regra do cartão salva.', cliente: 'Cliente cadastrado.', compra: 'Compra lançada.', resgate: 'Prêmio entregue: os pontos foram descontados.',
    arquivado: 'Cliente tirado da lista. Os lançamentos continuam guardados.', apagado: 'Lançamento apagado.', dados: 'Dados do cliente salvos.',
  };

  app.get('/fidelidade', needLogin, (req, res) => {
    const u = req.user;
    const rule = loyaltyRule(u.account_id);
    const q = clean(req.query.q, 60);
    const all = db.prepare('SELECT * FROM loyalty_customers WHERE account_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(u.account_id);
    const entries = all.length ? db.prepare(`SELECT e.* FROM loyalty_entries e JOIN loyalty_customers c ON c.id = e.customer_id
      WHERE c.account_id = ? AND c.archived_at IS NULL`).all(u.account_id) : [];
    const goal = rule ? rule.points_goal : LOYALTY_DEFAULT.points_goal;
    const rows = all.map((c) => ({ c, b: loyaltyBalance(entries.filter((e) => e.customer_id === c.id), goal) }));
    const digits = q.replace(/\D/g, '');
    const shown = q ? rows.filter(({ c }) => personKey(c.name).includes(personKey(q)) || (digits.length >= 3 && c.phone.replace(/\D/g, '').includes(digits))) : rows;
    const month = thisMonth();
    send(res, {
      title: 'Cartão fidelidade', user: u,
      body: views.loyaltyPage({
        rule, defaults: LOYALTY_DEFAULT, rows: shown.slice(0, 200), total: rows.length, q, ready: rows.filter((r) => r.b.ready).length,
        birthdays: upcomingBirthdays(all, today(), 15),
        monthStats: {
          buys: entries.filter((e) => e.kind === 'compra' && e.created_at.slice(0, 7) === month).length,
          rewards: entries.filter((e) => e.kind === 'resgate' && e.created_at.slice(0, 7) === month).length,
        },
        canEdit: !!u.perms.edit, canSetup: !!u.perms.approve, saved: LOY_OK[req.query.ok] || null,
        error: {
          regra: 'Confira a regra: o valor de compra para cada ponto maior que zero e de 1 a 1.000 pontos para o prêmio.',
          cliente: 'Escreva o nome do cliente. O aniversário vai como dia/mês, por exemplo 07/05.',
          lista: 'A lista chegou ao limite de 5.000 clientes.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/fidelidade/regra', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const cents = parseMoney(req.body.cents_per_point);
    const goal = intIn(req.body.points_goal, 1, 1000);
    const reward = clean(req.body.reward, 100);
    if (!(cents > 0) || cents > 10000000 || !goal || !reward) return res.redirect(303, '/fidelidade?erro=regra');
    db.prepare(`INSERT INTO loyalty_settings (account_id, cents_per_point, points_goal, reward) VALUES (?, ?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET cents_per_point = excluded.cents_per_point, points_goal = excluded.points_goal, reward = excluded.reward`)
      .run(u.account_id, cents, goal, reward);
    activity(req, 'fidelidade_regra', `1 ponto a cada ${R(cents)}, prêmio com ${goal}: ${reward}`);
    res.redirect(303, '/fidelidade?ok=regra');
  });

  const readCustomer = (body) => {
    const name = clean(body.name, 80);
    const phone = clean(body.phone, 30);
    const birthday = parseBirthday(body.birthday);
    if (!name || Number.isNaN(birthday) || (phone && !/^[\d\s()+-]{8,30}$/.test(phone))) return null;
    return { name, phone, birthday, note: clean(body.note, 120) };
  };

  app.post('/fidelidade/clientes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c = readCustomer(req.body);
    if (!c) return res.redirect(303, '/fidelidade?erro=cliente');
    if (db.prepare('SELECT COUNT(*) AS n FROM loyalty_customers WHERE account_id = ?').get(u.account_id).n >= 5000) return res.redirect(303, '/fidelidade?erro=lista');
    const id = db.prepare('INSERT INTO loyalty_customers (account_id, name, phone, birthday, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u.account_id, c.name, c.phone, c.birthday, c.note, u.name).lastInsertRowid;
    activity(req, 'fidelidade_cliente', c.name);
    res.redirect(303, `/fidelidade/${id}?ok=cliente`);
  });

  app.get('/fidelidade/:cid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const c = customerOf(u, req.params.cid);
    if (!c) return notFound(req, res);
    const rule = loyaltyRule(u.account_id);
    const entries = entriesOf(c.id);
    send(res, {
      title: `Fidelidade: ${c.name}`, user: u,
      body: views.loyaltyCustomer({
        c, rule, defaults: LOYALTY_DEFAULT, entries, b: loyaltyBalance(entries, rule ? rule.points_goal : LOYALTY_DEFAULT.points_goal),
        canEdit: !!u.perms.edit && !c.archived_at, canFix: !!u.perms.approve, saved: LOY_OK[req.query.ok] || null,
        error: {
          compra: 'Escreva o valor da compra, maior que zero e de até R$ 100.000,00.',
          resgate: 'Os pontos ainda não chegam ao prêmio.',
          regra: 'Quem aprova compras precisa salvar a regra do cartão antes do primeiro lançamento.',
          cliente: 'Confira o nome, o telefone e o aniversário (dia/mês).',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/fidelidade/:cid(\\d+)/dados', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c0 = customerOf(u, req.params.cid);
    if (!c0) return notFound(req, res);
    const c = readCustomer(req.body);
    if (!c) return res.redirect(303, `/fidelidade/${c0.id}?erro=cliente`);
    db.prepare('UPDATE loyalty_customers SET name = ?, phone = ?, birthday = ?, note = ? WHERE id = ?').run(c.name, c.phone, c.birthday, c.note, c0.id);
    activity(req, 'fidelidade_dados', c.name);
    res.redirect(303, `/fidelidade/${c0.id}?ok=dados`);
  });

  app.post('/fidelidade/:cid(\\d+)/compra', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c = customerOf(u, req.params.cid);
    if (!c || c.archived_at) return notFound(req, res);
    const rule = loyaltyRule(u.account_id);
    if (!rule) return res.redirect(303, `/fidelidade/${c.id}?erro=regra`);
    const amount = parseMoney(req.body.amount);
    if (!(amount > 0) || amount > 10000000) return res.redirect(303, `/fidelidade/${c.id}?erro=compra`);
    const points = pointsFor(amount, rule.cents_per_point);
    db.prepare("INSERT INTO loyalty_entries (customer_id, store_id, kind, points, amount_cents, note, created_by, created_at) VALUES (?, ?, 'compra', ?, ?, ?, ?, ?)")
      .run(c.id, storeIdOf(u), points, amount, clean(req.body.note, 120), u.name, nowSql());
    activity(req, 'fidelidade_compra', `${c.name}: ${R(amount)}, ${points} ${points === 1 ? 'ponto' : 'pontos'}`, storeIdOf(u));
    res.redirect(303, `/fidelidade/${c.id}?ok=compra`);
  });

  app.post('/fidelidade/:cid(\\d+)/resgate', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c = customerOf(u, req.params.cid);
    if (!c || c.archived_at) return notFound(req, res);
    const rule = loyaltyRule(u.account_id);
    if (!rule) return res.redirect(303, `/fidelidade/${c.id}?erro=regra`);
    const b = loyaltyBalance(entriesOf(c.id), rule.points_goal);
    if (!b.ready) return res.redirect(303, `/fidelidade/${c.id}?erro=resgate`);
    db.prepare("INSERT INTO loyalty_entries (customer_id, store_id, kind, points, note, created_by, created_at) VALUES (?, ?, 'resgate', ?, ?, ?, ?)")
      .run(c.id, storeIdOf(u), -rule.points_goal, rule.reward, u.name, nowSql());
    activity(req, 'fidelidade_resgate', `${c.name}: ${rule.reward}`, storeIdOf(u));
    res.redirect(303, `/fidelidade/${c.id}?ok=resgate`);
  });

  app.post('/fidelidade/:cid(\\d+)/arquivar', needLogin, needEdit, (req, res) => {
    const c = customerOf(req.user, req.params.cid);
    if (!c || c.archived_at) return notFound(req, res);
    db.prepare('UPDATE loyalty_customers SET archived_at = ? WHERE id = ?').run(nowSql(), c.id);
    activity(req, 'fidelidade_arquivado', c.name);
    res.redirect(303, '/fidelidade?ok=arquivado');
  });

  app.post('/fidelidade/:cid(\\d+)/lancamentos/:eid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const c = customerOf(req.user, req.params.cid);
    if (!c) return notFound(req, res);
    const e = db.prepare('SELECT * FROM loyalty_entries WHERE id = ? AND customer_id = ?').get(Number(req.params.eid), c.id);
    if (!e) return notFound(req, res);
    db.prepare('DELETE FROM loyalty_entries WHERE id = ?').run(e.id);
    activity(req, 'fidelidade_lancamento_apagado', `${c.name}: ${e.kind}, ${e.points} pontos`);
    res.redirect(303, `/fidelidade/${c.id}?ok=apagado`);
  });

  // ---------- 2. Adiantamentos da equipe ----------

  const ADV_OK = { salvo: 'Adiantamento anotado.', descontado: 'Adiantamento marcado como descontado.', aberto: 'Adiantamento voltou a ficar em aberto.', apagado: 'Adiantamento apagado.' };

  app.get('/adiantamentos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'staff_advances', 'settled_on IS NULL OR given_on >= ?', [`${shiftMonth(month, -2)}-01`], 'given_on DESC, id DESC');
    send(res, {
      title: 'Adiantamentos da equipe', user: u,
      body: views.advancesPage({
        month, current: thisMonth(), people: advancesByPerson(rows, month), rows: rows.filter((r) => !r.settled_on || r.given_on.slice(0, 7) === month),
        openTotal: rows.filter((r) => !r.settled_on).reduce((t, r) => t + r.amount_cents, 0), names: peopleNames(u), today: today(),
        saved: ADV_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira: o nome da pessoa, o valor maior que zero e um dia dos últimos 90 dias, até hoje.' : null,
      }),
    });
  });

  app.post('/adiantamentos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.given_on, 90);
    if (!person || !(amount > 0) || amount > 100000000 || !day || storeRows(u, 'staff_advances', 'settled_on IS NULL').length >= 500) return res.redirect(303, '/adiantamentos?erro=1');
    db.prepare('INSERT INTO staff_advances (account_id, store_id, person, amount_cents, given_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, amount, day, clean(req.body.note, 120), u.name);
    activity(req, 'adiantamento_anotado', `${person}: ${R(amount)}`, storeIdOf(u));
    res.redirect(303, `/adiantamentos?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/adiantamentos/:aid(\\d+)/descontar', needLogin, needApprove, (req, res) => {
    const a = storeRow(req.user, 'staff_advances', req.params.aid);
    if (!a) return notFound(req, res);
    const undo = req.body.desfazer === '1';
    if (undo ? !a.settled_on || a.closing_id : a.settled_on) return res.redirect(303, '/adiantamentos');
    db.prepare('UPDATE staff_advances SET settled_on = ? WHERE id = ?').run(undo ? null : today(), a.id);
    activity(req, undo ? 'adiantamento_reaberto' : 'adiantamento_descontado', `${a.person}: ${R(a.amount_cents)}`, a.store_id);
    res.redirect(303, `/adiantamentos?ok=${undo ? 'aberto' : 'descontado'}&mes=${a.given_on.slice(0, 7)}`);
  });

  app.post('/adiantamentos/:aid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const a = storeRow(req.user, 'staff_advances', req.params.aid);
    if (!a || a.closing_id) return notFound(req, res);
    db.prepare('DELETE FROM staff_advances WHERE id = ?').run(a.id);
    activity(req, 'adiantamento_apagado', `${a.person}: ${R(a.amount_cents)}`, a.store_id);
    res.redirect(303, `/adiantamentos?ok=apagado&mes=${a.given_on.slice(0, 7)}`);
  });

  // ---------- 3. Comissão dos vendedores ----------

  const ratesOf = (accountId) => db.prepare('SELECT * FROM commission_rates WHERE account_id = ? ORDER BY person COLLATE NOCASE').all(accountId);
  const COM_OK = { taxa: 'Comissão da pessoa salva.', sem_taxa: 'Comissão da pessoa tirada.', venda: 'Venda lançada.', apagada: 'Venda apagada.' };
  const commissionsIn = (u, month) => commissionReport(storeRows(u, 'commission_sales', 'sold_on LIKE ?', [`${month}-%`]));

  app.get('/comissoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const sales = storeRows(u, 'commission_sales', 'sold_on LIKE ?', [`${month}-%`], 'sold_on DESC, id DESC');
    send(res, {
      title: 'Comissão dos vendedores', user: u,
      body: views.commissionsPage({
        month, current: thisMonth(), report: commissionReport(sales), prev: commissionsIn(u, shiftMonth(month, -1)), sales: sales.slice(0, 300),
        rates: ratesOf(u.account_id), names: peopleNames(u), today: today(), saved: COM_OK[req.query.ok] || null,
        error: {
          taxa: 'Confira: o nome da pessoa e a comissão de 0 a 50%.',
          venda: 'Confira: o vendedor, o valor maior que zero, um dia deste mês ou do anterior, e a comissão (salve a da pessoa ou escreva na venda).',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/comissoes/taxas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const raw = String(req.body.pct ?? '').trim();
    if (!person) return res.redirect(303, '/comissoes?erro=taxa');
    if (!raw) {
      db.prepare('DELETE FROM commission_rates WHERE account_id = ? AND person_key = ?').run(u.account_id, personKey(person));
      activity(req, 'comissao_taxa', `${person}: sem comissão`);
      return res.redirect(303, '/comissoes?ok=sem_taxa');
    }
    const pct = parsePct(raw, 50);
    if (pct == null || Number.isNaN(pct) || ratesOf(u.account_id).length >= 200) return res.redirect(303, '/comissoes?erro=taxa');
    db.prepare(`INSERT INTO commission_rates (account_id, person_key, person, pct) VALUES (?, ?, ?, ?)
      ON CONFLICT (account_id, person_key) DO UPDATE SET person = excluded.person, pct = excluded.pct`).run(u.account_id, personKey(person), person, pct);
    activity(req, 'comissao_taxa', `${person}: ${String(pct).replace('.', ',')}%`);
    res.redirect(303, '/comissoes?ok=taxa');
  });

  app.post('/comissoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const amount = parseMoney(req.body.amount);
    const day = String(req.body.sold_on || '').trim() || today();
    const raw = String(req.body.pct ?? '').trim();
    const saved = person ? db.prepare('SELECT pct FROM commission_rates WHERE account_id = ? AND person_key = ?').get(u.account_id, personKey(person)) : null;
    const pct = raw ? parsePct(raw, 50) : saved ? saved.pct : null;
    if (!person || !(amount > 0) || amount > 1000000000 || !isDay(day) || day > today() || day < `${shiftMonth(thisMonth(), -1)}-01`
      || pct == null || Number.isNaN(pct)) return res.redirect(303, '/comissoes?erro=venda');
    db.prepare('INSERT INTO commission_sales (account_id, store_id, person, sold_on, amount_cents, pct, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, day, amount, pct, clean(req.body.note, 120), u.name);
    activity(req, 'comissao_venda', `${person}: ${R(amount)} a ${String(pct).replace('.', ',')}%`, storeIdOf(u));
    res.redirect(303, `/comissoes?ok=venda&mes=${day.slice(0, 7)}`);
  });

  app.post('/comissoes/:sid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const s = storeRow(req.user, 'commission_sales', req.params.sid);
    if (!s) return notFound(req, res);
    db.prepare('DELETE FROM commission_sales WHERE id = ?').run(s.id);
    activity(req, 'comissao_venda_apagada', `${s.person}: ${R(s.amount_cents)}`, s.store_id);
    res.redirect(303, `/comissoes?ok=apagada&mes=${s.sold_on.slice(0, 7)}`);
  });

  // ---------- 4. Férias da equipe ----------

  const VAC_OK = { salvo: 'Férias anotadas.', apagado: 'Férias apagadas.' };

  app.get('/ferias', needLogin, (req, res) => {
    const u = req.user;
    const year = /^\d{4}$/.test(String(req.query.ano || '')) ? String(req.query.ano) : today().slice(0, 4);
    const all = storeRows(u, 'staff_vacations', 'ends_on >= ?', [addDays(today(), -400)], 'starts_on');
    const plan = vacationPlan(all, today());
    // Turnos marcados na escala para quem estará de férias.
    const clash = [...plan.away, ...plan.next].map((r) => {
      const n = db.prepare(`SELECT COUNT(*) AS c FROM staff_shifts WHERE account_id = ? AND off = 0 AND day BETWEEN ? AND ?
        AND lower(trim(person)) = lower(trim(?))`).get(u.account_id, r.v.starts_on > today() ? r.v.starts_on : today(), r.v.ends_on, r.v.person).c;
      return [r.v.id, n];
    });
    send(res, {
      title: 'Férias da equipe', user: u,
      body: views.vacationsPage({
        plan, clash: new Map(clash), year, perYear: vacationDaysInYear(all, year), names: peopleNames(u), today: today(),
        canEdit: !!u.perms.edit, saved: VAC_OK[req.query.ok] || null,
        error: req.query.erro ? `Confira: o nome da pessoa, o primeiro e o último dia (o último não antes do primeiro), no máximo ${VACATION_MAX_DAYS} dias seguidos.` : null,
      }),
    });
  });

  app.post('/ferias', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const s = String(req.body.starts_on || '').trim();
    const e = String(req.body.ends_on || '').trim();
    if (!person || !isDay(s) || !isDay(e) || e < s || daysBetween(s, e) + 1 > VACATION_MAX_DAYS || Math.abs(daysBetween(today(), s)) > 400
      || storeRows(u, 'staff_vacations', 'ends_on >= ?', [today()]).length >= 300) return res.redirect(303, '/ferias?erro=1');
    db.prepare('INSERT INTO staff_vacations (account_id, store_id, person, starts_on, ends_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, s, e, clean(req.body.note, 120), u.name);
    activity(req, 'ferias_anotadas', `${person}: ${brDay(s)} a ${brDay(e)}`, storeIdOf(u));
    res.redirect(303, '/ferias?ok=salvo');
  });

  app.post('/ferias/:vid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const v = storeRow(req.user, 'staff_vacations', req.params.vid);
    if (!v) return notFound(req, res);
    db.prepare('DELETE FROM staff_vacations WHERE id = ?').run(v.id);
    activity(req, 'ferias_apagadas', `${v.person}: ${brDay(v.starts_on)} a ${brDay(v.ends_on)}`, v.store_id);
    res.redirect(303, '/ferias?ok=apagado');
  });

  // ---------- 5. Veículo da loja ----------

  const vehiclesOf = (u) => storeRows(u, 'vehicles', 'archived_at IS NULL', [], 'name COLLATE NOCASE');
  const logsOf = (vid) => db.prepare('SELECT * FROM vehicle_logs WHERE vehicle_id = ? ORDER BY day DESC, id DESC').all(vid);
  const VEH_OK = { veiculo: 'Veículo cadastrado.', lancado: 'Lançamento anotado.', apagado: 'Lançamento apagado.', arquivado: 'Veículo tirado da lista. Os lançamentos continuam guardados.' };

  app.get('/veiculo', needLogin, (req, res) => {
    const u = req.user;
    const rows = vehiclesOf(u).map((v) => { const logs = logsOf(v.id); return { v, logs: logs.slice(0, 15), stats: vehicleStats(logs, today()) }; });
    send(res, {
      title: 'Veículo da loja', user: u,
      body: views.vehiclePage({
        rows, today: today(), canEdit: !!u.perms.edit, canSetup: !!u.perms.approve, saved: VEH_OK[req.query.ok] || null,
        error: {
          1: 'Escreva o nome do veículo, como "Fiorino branca".',
          lancamento: 'Confira o lançamento: o valor, um dia dos últimos 60 até hoje, os litros num abastecimento, e a quilometragem sem voltar para trás.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/veiculo', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 60);
    if (!name || vehiclesOf(u).length >= 20) return res.redirect(303, '/veiculo?erro=1');
    db.prepare('INSERT INTO vehicles (account_id, store_id, name, plate, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), name, clean(req.body.plate, 10).toUpperCase(), u.name);
    activity(req, 'veiculo_cadastrado', name, storeIdOf(u));
    res.redirect(303, '/veiculo?ok=veiculo');
  });

  app.post('/veiculo/:vid(\\d+)/lancamento', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const v = storeRow(u, 'vehicles', req.params.vid);
    if (!v || v.archived_at) return notFound(req, res);
    const kind = Object.keys(VEHICLE_KINDS).includes(req.body.kind) ? req.body.kind : 'abastecimento';
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.day, 60);
    const rawOdo = String(req.body.odometer ?? '').replace(/\./g, '').trim();
    const odometer = rawOdo ? intIn(rawOdo, 0, 3000000) : null;
    const rawLiters = String(req.body.liters ?? '').trim();
    const liters = rawLiters ? parseQty(rawLiters) : null;
    const logs = logsOf(v.id);
    if (amount == null || amount > 100000000 || !day || (rawOdo && odometer == null) || (rawLiters && (!liters || liters > 500))
      || (kind === 'abastecimento' && !liters) || (odometer != null && !odometerFits(logs, day, odometer))
      || logs.filter((l) => l.day === day).length >= 30) return res.redirect(303, '/veiculo?erro=lancamento');
    db.prepare(`INSERT INTO vehicle_logs (vehicle_id, kind, day, odometer, liters, amount_cents, full_tank, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(v.id, kind, day, odometer, kind === 'abastecimento' ? liters : null, amount, kind === 'abastecimento' && req.body.full_tank ? 1 : 0, clean(req.body.note, 120), u.name);
    activity(req, 'veiculo_lancamento', `${v.name}: ${VEHICLE_KINDS[kind]} ${R(amount)}`, v.store_id);
    res.redirect(303, '/veiculo?ok=lancado');
  });

  app.post('/veiculo/lancamentos/:lid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const l = db.prepare('SELECT * FROM vehicle_logs WHERE id = ?').get(Number(req.params.lid));
    const v = l ? storeRow(req.user, 'vehicles', l.vehicle_id) : null;
    if (!v) return notFound(req, res);
    db.prepare('DELETE FROM vehicle_logs WHERE id = ?').run(l.id);
    activity(req, 'veiculo_lancamento_apagado', `${v.name}: ${VEHICLE_KINDS[l.kind]} ${R(l.amount_cents)}`, v.store_id);
    res.redirect(303, '/veiculo?ok=apagado');
  });

  app.post('/veiculo/:vid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const v = storeRow(req.user, 'vehicles', req.params.vid);
    if (!v || v.archived_at) return notFound(req, res);
    db.prepare('UPDATE vehicles SET archived_at = ? WHERE id = ?').run(nowSql(), v.id);
    activity(req, 'veiculo_arquivado', v.name, v.store_id);
    res.redirect(303, '/veiculo?ok=arquivado');
  });

  // ---------- 6. Entregas para clientes ----------

  const DEL_OK = { salva: 'Entrega anotada.', andou: 'Situação da entrega mudada.', cancelada: 'Entrega cancelada.', voltou: 'A entrega voltou um passo.' };
  const deliveryOf = (u, id) => (u.store ? db.prepare('SELECT * FROM customer_deliveries WHERE id = ? AND account_id = ? AND store_id = ?').get(Number(id), u.account_id, u.store.id) : null);

  app.get('/entregas-clientes', needLogin, (req, res) => {
    const u = req.user;
    const day = isDay(req.query.dia) && Math.abs(daysBetween(today(), req.query.dia)) <= 400 ? req.query.dia : today();
    const rows = u.store ? db.prepare(`SELECT * FROM customer_deliveries WHERE store_id = ? AND (due_on = ? OR (? = ? AND due_on < ? AND status IN ('separando', 'saiu')))
      ORDER BY due_on, CASE WHEN due_time IS NULL THEN 1 ELSE 0 END, due_time, id`).all(u.store.id, day, day, today(), day) : [];
    const couriers = u.store ? db.prepare(`SELECT DISTINCT courier FROM customer_deliveries WHERE store_id = ? AND courier <> '' AND due_on >= ? ORDER BY courier`)
      .all(u.store.id, addDays(today(), -60)).map((x) => x.courier) : [];
    send(res, {
      title: 'Entregas para clientes', user: u,
      body: views.deliveriesPage({
        day, today: today(), rows, summary: courierSummary(rows.filter((d) => d.due_on === day)), couriers, hasStore: !!u.store,
        canEdit: !!u.perms.edit && !!u.store, saved: DEL_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira: o nome do cliente, o endereço, os valores, um dia de hoje até 30 dias, e o troco maior que o total.' : null,
      }),
    });
  });

  app.post('/entregas-clientes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/entregas-clientes');
    const customer = clean(req.body.customer, 80);
    const address = clean(req.body.address, 200);
    const rawOrder = String(req.body.order ?? '').trim(); const rawFee = String(req.body.fee ?? '').trim(); const rawChange = String(req.body.change_for ?? '').trim();
    const order = rawOrder ? parseMoney(rawOrder) : 0;
    const fee = rawFee ? parseMoney(rawFee) : 0;
    const payment = Object.keys(DELIVERY_PAY).includes(req.body.payment) ? req.body.payment : 'pago';
    const change = rawChange && payment === 'dinheiro' ? parseMoney(rawChange) : null;
    const day = dayIn(req.body.due_on, 0, 30);
    const rawTime = String(req.body.due_time || '').trim();
    const time = rawTime ? parseTime(rawTime) : null;
    if (!customer || !address || order == null || fee == null || order > 100000000 || fee > 1000000 || !day || (rawTime && !time)
      || (rawChange && payment === 'dinheiro' && (change == null || change <= order + fee || change > 100000000))
      || db.prepare('SELECT COUNT(*) AS c FROM customer_deliveries WHERE store_id = ? AND due_on = ?').get(u.store.id, day).c >= 300) return res.redirect(303, '/entregas-clientes?erro=1');
    db.prepare(`INSERT INTO customer_deliveries (account_id, store_id, customer, phone, address, items, order_cents, fee_cents, payment, change_for_cents, courier,
      due_on, due_time, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, customer, clean(req.body.phone, 30), address, clean(req.body.items, 500), order, fee, payment, change,
        clean(req.body.courier, 60), day, time, clean(req.body.note, 120), u.name);
    activity(req, 'entrega_cliente', `${customer}: ${R(order + fee)}`, u.store.id);
    res.redirect(303, `/entregas-clientes?ok=salva&dia=${day}`);
  });

  app.post('/entregas-clientes/:did(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const d = deliveryOf(u, req.params.did);
    if (!d) return notFound(req, res);
    const to = req.body.to === 'cancelada' ? 'cancelada' : req.body.to === 'voltar' ? ({ saiu: 'separando', entregue: 'saiu', cancelada: 'separando' }[d.status] || null) : DELIVERY_NEXT[d.status] || null;
    if (!to || (req.body.to === 'cancelada' && d.status === 'entregue')) return res.redirect(303, `/entregas-clientes?dia=${d.due_on}`);
    const courier = clean(req.body.courier, 60);
    db.prepare(`UPDATE customer_deliveries SET status = ?, courier = CASE WHEN ? <> '' THEN ? ELSE courier END,
      out_at = CASE WHEN ? = 'saiu' AND out_at IS NULL THEN ? WHEN ? = 'separando' THEN NULL ELSE out_at END,
      done_at = CASE WHEN ? = 'entregue' THEN ? WHEN ? IN ('saiu', 'separando') THEN NULL ELSE done_at END WHERE id = ?`)
      .run(to, courier, courier, to, nowSql(), to, to, nowSql(), to, d.id);
    activity(req, 'entrega_cliente_situacao', `${d.customer}: ${DELIVERY_STATUS[to]}`, d.store_id);
    res.redirect(303, `/entregas-clientes?ok=${to === 'cancelada' ? 'cancelada' : req.body.to === 'voltar' ? 'voltou' : 'andou'}&dia=${d.due_on}`);
  });

  // Comanda para o entregador levar: endereço, itens, quanto cobrar e o troco.
  app.get('/entregas-clientes/:did(\\d+)/imprimir', needLogin, (req, res) => {
    const u = req.user;
    const d = deliveryOf(u, req.params.did);
    if (!d) return notFound(req, res);
    send(res, { title: `Entrega: ${d.customer}`, user: u, bare: true, body: views.deliverySlip({ d, shop: shopOf(u) }) });
  });

  // ---------- 7. Orçamentos para clientes ----------

  const CQ_OK = { criado: 'Orçamento criado. Inclua os itens.', item: 'Item incluído.', removido: 'Item tirado.', desconto: 'Desconto salvo.', situacao: 'Situação do orçamento salva.', apagado: 'Orçamento apagado.' };
  const cqOf = (u, id) => storeRow(u, 'customer_quotes', id);
  const cqItems = (qid) => db.prepare('SELECT * FROM customer_quote_items WHERE quote_id = ? ORDER BY id').all(qid);

  app.get('/orcamentos-clientes', needLogin, (req, res) => {
    const u = req.user;
    const quotes = storeRows(u, 'customer_quotes', 'created_at >= ?', [`${addDays(today(), -365)}`], 'id DESC');
    const items = quotes.length ? db.prepare(`SELECT * FROM customer_quote_items WHERE quote_id IN (${inList(quotes)})`).all(...quotes.map((q) => q.id)) : [];
    const rows = quotes.map((q) => ({ ...q, total_cents: customerQuoteTotal(items.filter((i) => i.quote_id === q.id), q.discount_cents).total, state: quoteState(q, today()), count: items.filter((i) => i.quote_id === q.id).length }));
    const filter = ['aberto', 'aceito', 'recusado', 'vencido'].includes(req.query.situacao) ? req.query.situacao : null;
    send(res, {
      title: 'Orçamentos para clientes', user: u,
      body: views.customerQuotesPage({
        rows: (filter ? rows.filter((r) => r.state === filter) : rows).slice(0, 200), filter, conv: quoteConversion(rows, today()),
        open: rows.filter((r) => r.state === 'aberto'), today: today(), canEdit: !!u.perms.edit, saved: CQ_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escreva o nome do cliente e uma validade de hoje até 90 dias.' : null,
      }),
    });
  });

  app.post('/orcamentos-clientes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const customer = clean(req.body.customer, 80);
    const valid = String(req.body.valid_until || '').trim() || addDays(today(), 7);
    if (!customer || !isDay(valid) || valid < today() || valid > addDays(today(), 90)) return res.redirect(303, '/orcamentos-clientes?erro=1');
    const number = (db.prepare('SELECT MAX(number) AS n FROM customer_quotes WHERE account_id = ?').get(u.account_id).n || 0) + 1;
    const id = db.prepare(`INSERT INTO customer_quotes (account_id, store_id, number, customer, phone, valid_until, note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), number, customer, clean(req.body.phone, 30), valid, clean(req.body.note, 300), u.name, nowSql()).lastInsertRowid;
    activity(req, 'orcamento_cliente', `nº ${number}: ${customer}`, storeIdOf(u));
    res.redirect(303, `/orcamentos-clientes/${id}?ok=criado`);
  });

  app.get('/orcamentos-clientes/:oid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const q = cqOf(u, req.params.oid);
    if (!q) return notFound(req, res);
    const items = cqItems(q.id);
    const print = req.query.imprimir === '1';
    send(res, {
      title: `Orçamento nº ${q.number}`, user: u, bare: print,
      body: views.customerQuotePage({
        q, items, totals: customerQuoteTotal(items, q.discount_cents), state: quoteState(q, today()), print, shop: shopOf(u),
        products: print ? [] : activeProducts(u.account_id), today: today(), canEdit: !!u.perms.edit && q.status === 'aberto', canDecide: !!u.perms.edit,
        saved: CQ_OK[req.query.ok] || null,
        error: {
          item: 'Escolha ou escreva o produto, a quantidade maior que zero e o preço (ou um produto com preço de venda salvo).',
          desconto: 'O desconto vai em reais ou em porcentagem (como 5%), e não pode passar do total.',
          vazio: 'Inclua pelo menos um item antes de marcar como aceito.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/orcamentos-clientes/:oid(\\d+)/itens', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const q = cqOf(u, req.params.oid);
    if (!q || q.status !== 'aberto') return notFound(req, res);
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const qty = parseQty(req.body.qty);
    const rawPrice = String(req.body.unit_price ?? '').trim();
    const price = rawPrice ? parseMoney(rawPrice) : p && p.sale_cents ? p.sale_cents : null;
    if (!name || !qty || qty > 100000 || price == null || price > 100000000 || cqItems(q.id).length >= 100) return res.redirect(303, `/orcamentos-clientes/${q.id}?erro=item`);
    db.prepare('INSERT INTO customer_quote_items (quote_id, product_id, name, unit, qty, unit_cents) VALUES (?, ?, ?, ?, ?, ?)')
      .run(q.id, p ? p.id : null, name, p ? p.unit : clean(req.body.unit, 20) || 'unidade', qty, price);
    res.redirect(303, `/orcamentos-clientes/${q.id}?ok=item`);
  });

  app.post('/orcamentos-clientes/:oid(\\d+)/itens/:iid(\\d+)/remover', needLogin, needEdit, (req, res) => {
    const q = cqOf(req.user, req.params.oid);
    if (!q || q.status !== 'aberto') return notFound(req, res);
    db.prepare('DELETE FROM customer_quote_items WHERE id = ? AND quote_id = ?').run(Number(req.params.iid), q.id);
    res.redirect(303, `/orcamentos-clientes/${q.id}?ok=removido`);
  });

  app.post('/orcamentos-clientes/:oid(\\d+)/desconto', needLogin, needEdit, (req, res) => {
    const q = cqOf(req.user, req.params.oid);
    if (!q || q.status !== 'aberto') return notFound(req, res);
    const raw = String(req.body.discount ?? '').trim();
    const sub = customerQuoteTotal(cqItems(q.id)).sub;
    let cents = 0;
    if (raw) {
      if (raw.includes('%')) { const pct = parsePct(raw, 100); cents = pct == null || Number.isNaN(pct) ? null : Math.round((sub * pct) / 100); } else cents = parseMoney(raw);
    }
    if (cents == null || cents > sub) return res.redirect(303, `/orcamentos-clientes/${q.id}?erro=desconto`);
    db.prepare('UPDATE customer_quotes SET discount_cents = ? WHERE id = ?').run(cents, q.id);
    res.redirect(303, `/orcamentos-clientes/${q.id}?ok=desconto`);
  });

  app.post('/orcamentos-clientes/:oid(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const q = cqOf(u, req.params.oid);
    if (!q) return notFound(req, res);
    const to = Object.keys(CQ_STATUS).includes(req.body.status) ? req.body.status : null;
    if (!to || to === q.status) return res.redirect(303, `/orcamentos-clientes/${q.id}`);
    if (to === 'aceito' && !cqItems(q.id).length) return res.redirect(303, `/orcamentos-clientes/${q.id}?erro=vazio`);
    // Reabrir um vencido renova a validade por 7 dias.
    const valid = to === 'aberto' && q.valid_until < today() ? addDays(today(), 7) : q.valid_until;
    db.prepare('UPDATE customer_quotes SET status = ?, valid_until = ?, decided_at = ?, decided_by = ? WHERE id = ?')
      .run(to, valid, to === 'aberto' ? null : nowSql(), to === 'aberto' ? '' : u.name, q.id);
    activity(req, 'orcamento_cliente_situacao', `nº ${q.number} (${q.customer}): ${CQ_STATUS[to]}`, q.store_id);
    res.redirect(303, `/orcamentos-clientes/${q.id}?ok=situacao`);
  });

  app.post('/orcamentos-clientes/:oid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const q = cqOf(req.user, req.params.oid);
    if (!q) return notFound(req, res);
    db.prepare('DELETE FROM customer_quotes WHERE id = ?').run(q.id);
    activity(req, 'orcamento_cliente_apagado', `nº ${q.number}: ${q.customer}`, q.store_id);
    res.redirect(303, '/orcamentos-clientes?ok=apagado');
  });

  // ---------- 8. Divisão das gorjetas ----------

  const TIP_OK = { salva: 'Gorjeta dividida.', apagada: 'Divisão apagada.' };
  const poolsIn = (u, month) => storeRows(u, 'tip_pools', 'day LIKE ?', [`${month}-%`], 'day DESC, id DESC').map((p) => ({ ...p, shares: JSON.parse(p.shares || '[]') }));

  app.get('/gorjetas', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const pools = poolsIn(u, month);
    // Sugestão de quem divide: quem trabalhou no dia pela escala, com as horas do turno.
    const day = isDay(req.query.dia) && req.query.dia <= today() ? req.query.dia : today();
    const shifts = u.store ? db.prepare('SELECT person, starts, ends FROM staff_shifts WHERE store_id = ? AND day = ? AND off = 0 ORDER BY person').all(u.store.id, day) : [];
    const hours = new Map();
    for (const s of shifts) { const k = personKey(s.person); const h = hours.get(k) || { person: s.person, h: 0 }; h.h += shiftHours(s.starts, s.ends); hours.set(k, h); }
    send(res, {
      title: 'Divisão das gorjetas', user: u,
      body: views.tipsPage({
        month, current: thisMonth(), pools, people: tipsByPerson(pools), total: pools.reduce((t, p) => t + p.amount_cents, 0), day, today: today(),
        suggestion: [...hours.values()].map((x) => `${x.person} ${String(Math.round(x.h * 100) / 100).replace('.', ',')}`).join('\n'),
        canSplit: !!u.perms.approve, saved: TIP_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira: o valor maior que zero, um dia dos últimos 60 até hoje, e quem divide, uma pessoa por linha. Para dividir pelas horas, escreva as horas depois do nome, como "Ana 8".' : null,
      }),
    });
  });

  app.post('/gorjetas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.day, 60);
    const method = Object.keys(TIP_METHODS).includes(req.body.method) ? req.body.method : 'igual';
    const people = parseTipPeople(req.body.people);
    const shares = people && amount > 0 && amount <= 100000000 ? splitTips(amount, people, method) : null;
    if (!shares || !day || storeRows(u, 'tip_pools', 'day = ?', [day]).length >= 10) return res.redirect(303, '/gorjetas?erro=1');
    db.prepare('INSERT INTO tip_pools (account_id, store_id, day, amount_cents, method, shares, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), day, amount, method, JSON.stringify(shares), clean(req.body.note, 120), u.name);
    activity(req, 'gorjeta_dividida', `${brDay(day)}: ${R(amount)} entre ${shares.length}`, storeIdOf(u));
    res.redirect(303, `/gorjetas?ok=salva&mes=${day.slice(0, 7)}`);
  });

  app.post('/gorjetas/:pid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const p = storeRow(req.user, 'tip_pools', req.params.pid);
    if (!p) return notFound(req, res);
    db.prepare('DELETE FROM tip_pools WHERE id = ?').run(p.id);
    activity(req, 'gorjeta_apagada', `${brDay(p.day)}: ${R(p.amount_cents)}`, p.store_id);
    res.redirect(303, `/gorjetas?ok=apagada&mes=${p.day.slice(0, 7)}`);
  });

  // ---------- 9. Uniformes e EPIs ----------

  const GEAR_OK = { salvo: 'Entrega anotada.', devolvido: 'Marcado como devolvido.', apagado: 'Entrega apagada.' };

  app.get('/uniformes', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'gear_deliveries', 'returned_on IS NULL OR returned_on >= ?', [addDays(today(), -180)], 'given_on DESC, id DESC')
      .map((g) => ({ g, s: gearStatus(g, today()) }));
    send(res, {
      title: 'Uniformes e EPIs', user: u,
      body: views.gearPage({
        rows, due: rows.filter((r) => r.s.state === 'vencido' || r.s.state === 'logo').sort((a, b) => a.s.replaceOn.localeCompare(b.s.replaceOn)),
        names: peopleNames(u), today: today(), canEdit: !!u.perms.edit, saved: GEAR_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira: a pessoa, o item, a quantidade de 1 a 99, um dia do último ano até hoje e a troca em dias (de 1 a 1.095), se tiver.' : null,
      }),
    });
  });

  app.post('/uniformes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const item = clean(req.body.item, 80);
    const kind = Object.keys(GEAR_KINDS).includes(req.body.kind) ? req.body.kind : 'uniforme';
    const rawQty = String(req.body.qty ?? '').trim();
    const qty = rawQty ? intIn(rawQty, 1, 99) : 1;
    const rawDays = String(req.body.replace_days ?? '').trim();
    const days = rawDays ? intIn(rawDays, 1, 1095) : null;
    const day = dayIn(req.body.given_on, 366);
    if (!person || !item || !qty || (rawDays && !days) || !day || storeRows(u, 'gear_deliveries', 'returned_on IS NULL').length >= 2000) return res.redirect(303, '/uniformes?erro=1');
    db.prepare('INSERT INTO gear_deliveries (account_id, store_id, person, kind, item, size, qty, given_on, replace_days, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, kind, item, clean(req.body.size, 10), qty, day, days, clean(req.body.note, 120), u.name);
    activity(req, 'uniforme_entregue', `${person}: ${qty}x ${item}`, storeIdOf(u));
    res.redirect(303, '/uniformes?ok=salvo');
  });

  app.post('/uniformes/:gid(\\d+)/devolver', needLogin, needEdit, (req, res) => {
    const g = storeRow(req.user, 'gear_deliveries', req.params.gid);
    if (!g || g.returned_on) return notFound(req, res);
    db.prepare('UPDATE gear_deliveries SET returned_on = ? WHERE id = ?').run(today(), g.id);
    activity(req, 'uniforme_devolvido', `${g.person}: ${g.item}`, g.store_id);
    res.redirect(303, '/uniformes?ok=devolvido');
  });

  app.post('/uniformes/:gid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const g = storeRow(req.user, 'gear_deliveries', req.params.gid);
    if (!g) return notFound(req, res);
    db.prepare('DELETE FROM gear_deliveries WHERE id = ?').run(g.id);
    activity(req, 'uniforme_apagado', `${g.person}: ${g.item}`, g.store_id);
    res.redirect(303, '/uniformes?ok=apagado');
  });

  // Ficha de entrega da pessoa para imprimir; a assinatura no papel é dela.
  app.get('/uniformes/ficha', needLogin, (req, res) => {
    const u = req.user;
    const person = clean(req.query.pessoa, 60);
    const rows = person ? storeRows(u, 'gear_deliveries', 'lower(trim(person)) = lower(trim(?))', [person], 'given_on, id') : [];
    if (!rows.length) return notFound(req, res);
    send(res, { title: `Ficha de entrega: ${rows[0].person}`, user: u, bare: true, body: views.gearSheet({ person: rows[0].person, rows, shop: shopOf(u), today: today() }) });
  });

  // ---------- 10. Pagamento da equipe ----------

  const PAY_OK = { salario: 'Salário combinado salvo.', sem_salario: 'Salário tirado da lista.', fechado: 'Mês da pessoa fechado.', lancado: 'Mês fechado e lançado em Contas a pagar.', desfeito: 'Fechamento desfeito. A conta lançada, se houve, continua em Contas a pagar.' };
  const salariesOf = (accountId) => db.prepare('SELECT * FROM staff_salaries WHERE account_id = ? ORDER BY person COLLATE NOCASE').all(accountId);
  const monthRows = (u, month) => payMonth({
    salaries: salariesOf(u.account_id),
    commissions: commissionsIn(u, month).rows,
    tips: tipsByPerson(poolsIn(u, month)),
    advances: storeRows(u, 'staff_advances', 'settled_on IS NULL'),
    closings: db.prepare('SELECT * FROM staff_pay_closings WHERE account_id = ? AND month = ?').all(u.account_id, month),
    month,
  });

  app.get('/pagamento-equipe', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = monthRows(u, month);
    send(res, {
      title: 'Pagamento da equipe', user: u,
      body: views.payPage({
        month, current: thisMonth(), rows, total: rows.reduce((t, r) => t + r.net, 0), salaries: salariesOf(u.account_id), names: peopleNames(u), today: today(),
        hasStore: !!u.store, saved: PAY_OK[req.query.ok] || null,
        error: {
          salario: 'Confira: o nome da pessoa e o salário em reais (em branco tira da lista).',
          fechar: 'Confira: o acréscimo ou desconto em reais (com − na frente para descontar), e um vencimento de hoje até 60 dias para a conta. O valor a pagar não pode ficar negativo.',
          loja: 'Escolha a loja no alto da tela para lançar a conta.',
        }[req.query.erro] || null,
      }),
    });
  });

  app.post('/pagamento-equipe/salarios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 60);
    const raw = String(req.body.salary ?? '').trim();
    if (!person) return res.redirect(303, '/pagamento-equipe?erro=salario');
    if (!raw) {
      db.prepare('DELETE FROM staff_salaries WHERE account_id = ? AND person_key = ?').run(u.account_id, personKey(person));
      activity(req, 'salario_tirado', person);
      return res.redirect(303, '/pagamento-equipe?ok=sem_salario');
    }
    const cents = parseMoney(raw);
    if (cents == null || cents > 10000000 || salariesOf(u.account_id).length >= 200) return res.redirect(303, '/pagamento-equipe?erro=salario');
    db.prepare(`INSERT INTO staff_salaries (account_id, person_key, person, salary_cents) VALUES (?, ?, ?, ?)
      ON CONFLICT (account_id, person_key) DO UPDATE SET person = excluded.person, salary_cents = excluded.salary_cents`).run(u.account_id, personKey(person), person, cents);
    activity(req, 'salario_combinado', `${person}: ${R(cents)}`);
    res.redirect(303, '/pagamento-equipe?ok=salario');
  });

  // Fecha o mês de uma pessoa: guarda os números, dá os adiantamentos por descontados e, se pedir, lança em Contas a pagar.
  app.post('/pagamento-equipe/fechar', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = isMonth(req.body.month) && req.body.month <= thisMonth() && req.body.month >= shiftMonth(thisMonth(), -12) ? req.body.month : null;
    const person = clean(req.body.person, 60);
    if (!month || !person) return res.redirect(303, '/pagamento-equipe');
    const back = `&mes=${month}`;
    const r = monthRows(u, month).find((x) => personKey(x.person) === personKey(person));
    if (!r || r.closing) return res.redirect(303, `/pagamento-equipe?mes=${month}`);
    const rawExtra = String(req.body.extra ?? '').trim().replace('−', '-');
    const neg = rawExtra.startsWith('-');
    const extraAbs = rawExtra ? parseMoney(rawExtra.replace(/^[-+]/, '')) : 0;
    const extra = extraAbs == null ? null : neg ? -extraAbs : extraAbs;
    const launch = !!req.body.launch;
    const due = String(req.body.due_on || '').trim() || today();
    const net = extra == null ? null : r.salary + r.commission + r.tips - r.advances + extra;
    if (extra == null || Math.abs(extra) > 10000000 || net < 0 || (launch && (!isDay(due) || due < today() || due > addDays(today(), 60)))) return res.redirect(303, `/pagamento-equipe?erro=fechar${back}`);
    if (launch && !u.store) return res.redirect(303, `/pagamento-equipe?erro=loja${back}`);
    db.transaction(() => {
      const id = db.prepare(`INSERT INTO staff_pay_closings (account_id, store_id, month, person_key, person, salary_cents, commission_cents, tips_cents, advances_cents,
        extra_cents, net_cents, extra_note, launched, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(u.account_id, storeIdOf(u), month, personKey(r.person), r.person, r.salary, r.commission, r.tips, r.advances, extra, net, clean(req.body.extra_note, 120), launch ? 1 : 0, u.name)
        .lastInsertRowid;
      if (r.advanceIds.length) db.prepare(`UPDATE staff_advances SET settled_on = ?, closing_id = ? WHERE id IN (${inList(r.advanceIds)}) AND settled_on IS NULL`).run(today(), id, ...r.advanceIds);
      if (launch && net > 0) {
        db.prepare('INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(u.account_id, u.store.id, r.person, `Pagamento de ${month.slice(5)}/${month.slice(0, 4)}`, due, net, 'Lançado da tela de pagamento da equipe');
      }
    })();
    activity(req, 'pagamento_fechado', `${r.person}, ${month}: ${R(net)}${launch ? ', lançado em Contas a pagar' : ''}`, storeIdOf(u));
    res.redirect(303, `/pagamento-equipe?ok=${launch && net > 0 ? 'lancado' : 'fechado'}${back}`);
  });

  app.post('/pagamento-equipe/:cid(\\d+)/desfazer', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const c = db.prepare('SELECT * FROM staff_pay_closings WHERE id = ? AND account_id = ?').get(Number(req.params.cid), u.account_id);
    if (!c) return notFound(req, res);
    db.transaction(() => {
      db.prepare('UPDATE staff_advances SET settled_on = NULL, closing_id = NULL WHERE closing_id = ?').run(c.id);
      db.prepare('DELETE FROM staff_pay_closings WHERE id = ?').run(c.id);
    })();
    activity(req, 'pagamento_desfeito', `${c.person}, ${c.month}`, c.store_id);
    res.redirect(303, `/pagamento-equipe?ok=desfeito&mes=${c.month}`);
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const deliveries = u.store ? db.prepare("SELECT COUNT(*) AS c FROM customer_deliveries WHERE store_id = ? AND due_on <= ? AND status IN ('separando', 'saiu')").get(u.store.id, today()).c : 0;
    const gearDue = storeRows(u, 'gear_deliveries', 'returned_on IS NULL AND replace_days IS NOT NULL').filter((g) => gearStatus(g, today()).state === 'vencido').length;
    const quotes = storeRows(u, 'customer_quotes', "status = 'aberto' AND valid_until BETWEEN ? AND ?", [today(), addDays(today(), 2)]).length;
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Entregas para clientes de hoje ainda não entregues', href: '/entregas-clientes', n: deliveries },
      { label: 'Orçamentos para clientes que vencem em até 2 dias', href: '/orcamentos-clientes?situacao=aberto', n: quotes },
      { label: 'Uniformes e EPIs com a troca vencida', href: '/uniformes', n: gearDue },
    ];
  };

  return { todayLinks };
}

module.exports = { registerExpediente };
