'use strict';

// Vigésima primeira rodada: achados e perdidos, sorteios e promoções, reuniões da equipe, vagas e candidatos, caixa de
// ideias, procedimentos da loja, vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e reembolsos
// à equipe. Nada aqui manda mensagem a ninguém: o sorteio e a vaga só montam o texto que a loja manda.

const crypto = require('crypto');
const {
  lostStatus, LOST_OUTCOMES,
  couponsFor, drawWinner, couponRanges, raffleWinnerText,
  taskState, meetingText,
  JOB_KINDS, CANDIDATE_STAGES, CANDIDATE_SOURCES, stageCounts, jobAdText,
  IDEA_STATUS, sortIdeas,
  procedureReaders, procedureSteps,
  benefitCost, workdaysIn,
  STAFF_NOTE_KINDS, staffNoteSummary,
  EXAM_KINDS, EXAM_RESULTS, examExpiry, examStatus, latestExams,
  REFUND_STATUS, refundTotals,
} = require('./core/people');
const { PAY_METHODS } = require('./core/management');
const { holidays: nationalHolidays } = require('./core/businessdays');
const { personKey } = require('./core/workday');
const { holidaysOf } = require('./holidays');
const { parseMoney, formatBRL: R } = require('./core/money');
const { spDay } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { waLink, normalizePhoneBR } = require('./core/whatsapp');
const views = require('./views/pessoal');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,7}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };
const pick = (map, v, fallback) => (Object.prototype.hasOwnProperty.call(map, v) ? v : fallback);
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const longText = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const PHONE_RE = /^[\d\s()+-]{8,30}$/;
const KEEP_DAYS = 30;

function registerPessoal(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  const nowSql = () => cfg.now().toISOString().slice(0, 19).replace('T', ' ');
  const randomInt = cfg.randomInt || ((n) => crypto.randomInt(n));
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
  const optDay = (raw, back, ahead) => { const s = String(raw || '').trim(); if (!s) return ''; return dayIn(s, back, ahead); };
  const moneyOpt = (raw) => { const s = String(raw ?? '').trim(); return s ? parseMoney(s) : ''; };
  const team = (accountId) => db.prepare('SELECT id, name, store_id, role, owner_id FROM users WHERE id = ? OR owner_id = ? ORDER BY name COLLATE NOCASE').all(accountId, accountId);
  const peopleNames = (u) => {
    const names = team(u.account_id).map((x) => x.name);
    const more = [];
    for (const table of ['staff_shifts', 'staff_salaries', 'trainings', 'staff_absences', 'staff_benefits', 'staff_notes', 'health_exams']) {
      try { more.push(...db.prepare(`SELECT DISTINCT person AS p FROM ${table} WHERE account_id = ?`).all(u.account_id).map((x) => x.p)); } catch { /* tabela de outra versão */ }
    }
    const seen = new Map();
    for (const n of [...names, ...more]) if (n && !seen.has(personKey(n))) seen.set(personKey(n), n);
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  };
  const storeName = (u, id) => (u.allStores.find((s) => s.id === id) || {}).name || '';
  const shopOf = (u, storeId) => storeName(u, storeId) || u.shop_name || 'loja';
  // Quem devia ler: todo mundo da conta, menos quem está preso a outra loja.
  const audience = (u, storeId) => team(u.account_id).filter((p) => !storeId || !p.store_id || p.store_id === storeId);

  // ---------- 1. Achados e perdidos ----------

  const LOST_OK = { salvo: 'Objeto anotado.', devolvido: 'Devolução anotada.', destino: 'Destino anotado.', apagado: 'Anotação apagada.' };
  const LOST_ERR = {
    1: 'Escreva o que foi achado e um dia dos últimos 60 dias.', devolver: 'Escreva o nome de quem levou o objeto.', destino: 'Escolha o destino do objeto.',
  };
  const lostOpen = (u) => storeRows(u, 'lost_items', 'returned_on IS NULL AND outcome IS NULL', [], 'found_on DESC, id DESC');

  app.get('/achados', needLogin, (req, res) => {
    const u = req.user;
    const open = lostOpen(u).map((i) => ({ i, s: lostStatus(i, today(), KEEP_DAYS) }));
    const closed = storeRows(u, 'lost_items', '(returned_on IS NOT NULL OR outcome IS NOT NULL) AND found_on >= ?', [addDays(today(), -90)], 'found_on DESC, id DESC')
      .map((i) => ({ i, s: lostStatus(i, today(), KEEP_DAYS) }));
    send(res, {
      title: 'Achados e perdidos', user: u,
      body: views.lostPage({ open, closed, keepDays: KEEP_DAYS, today: today(), canEdit: !!u.perms.edit, canApprove: !!u.perms.approve, saved: okMsg(LOST_OK, req.query.ok), error: LOST_ERR[req.query.erro] || null }),
    });
  });

  app.post('/achados', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const description = clean(req.body.description, 120);
    const day = dayIn(req.body.found_on, 60);
    if (!description || !day || lostOpen(u).length >= 1000) return res.redirect(303, '/achados?erro=1');
    db.prepare(`INSERT INTO lost_items (account_id, store_id, found_on, description, place, found_by, kept_where, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), day, description, clean(req.body.place, 80), clean(req.body.found_by, 80),
      clean(req.body.kept_where, 80), clean(req.body.note, 160), u.name);
    activity(req, 'achado', description, storeIdOf(u));
    res.redirect(303, '/achados?ok=salvo');
  });

  const openLost = (u, id) => { const i = storeRow(u, 'lost_items', id); return i && !i.returned_on && !i.outcome ? i : null; };

  app.post('/achados/:iid(\\d+)/devolver', needLogin, needEdit, (req, res) => {
    const i = openLost(req.user, req.params.iid);
    if (!i) return notFound(req, res);
    const who = clean(req.body.returned_to, 80);
    if (!who) return res.redirect(303, '/achados?erro=devolver');
    db.prepare('UPDATE lost_items SET returned_on = ?, returned_to = ? WHERE id = ?').run(today(), who, i.id);
    activity(req, 'achado_devolvido', `${i.description}: ${who}`, i.store_id);
    res.redirect(303, '/achados?ok=devolvido');
  });

  app.post('/achados/:iid(\\d+)/destino', needLogin, needApprove, (req, res) => {
    const i = openLost(req.user, req.params.iid);
    if (!i) return notFound(req, res);
    const outcome = pick(LOST_OUTCOMES, req.body.outcome, null);
    if (!outcome) return res.redirect(303, '/achados?erro=destino');
    db.prepare('UPDATE lost_items SET outcome = ?, outcome_on = ? WHERE id = ?').run(outcome, today(), i.id);
    activity(req, 'achado_destino', `${i.description}: ${LOST_OUTCOMES[outcome].toLowerCase()}`, i.store_id);
    res.redirect(303, '/achados?ok=destino');
  });

  app.post('/achados/:iid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const i = storeRow(req.user, 'lost_items', req.params.iid);
    if (!i) return notFound(req, res);
    db.prepare('DELETE FROM lost_items WHERE id = ?').run(i.id);
    activity(req, 'achado_apagado', i.description, i.store_id);
    res.redirect(303, '/achados?ok=apagado');
  });

  // ---------- 2. Sorteios e promoções ----------

  const RAFFLE_OK = {
    salvo: 'Sorteio cadastrado.', participante: 'Participação anotada.', cancelado: 'Participação cancelada.', sorteado: 'Sorteio feito.',
    nao_retirou: 'Marcado que o ganhador não retirou. Dá para sortear outro.', entregue: 'Prêmio entregue: sorteio encerrado.', arquivado: 'Sorteio tirado da lista.',
  };
  const RAFFLE_ERR = {
    participante: 'Escreva o nome do cliente e, se o sorteio for por valor de compra, o valor da compra.',
    pouco: 'A compra não chega ao valor de um cupom.', fora: 'O sorteio só aceita participações do dia do início até o dia do sorteio.',
    cedo: 'O sorteio só pode ser feito a partir do dia marcado.', ja: 'Já há um ganhador. Se ele não retirar, marque "Não retirou" antes de sortear outro.',
    vazio: 'Não há cupons para sortear.', encerrado: 'Este sorteio já foi encerrado.', entregar: 'Só dá para encerrar depois de sortear o ganhador.',
  };
  const rafflesOf = (u) => storeRows(u, 'raffles', 'archived_at IS NULL', [], 'draw_on DESC, id DESC');
  const raffleOf = (u, id) => { const r = storeRow(u, 'raffles', id); return r && !r.archived_at ? r : null; };
  const entriesOf = (raffleId) => db.prepare('SELECT * FROM raffle_entries WHERE raffle_id = ? ORDER BY id').all(raffleId);
  const drawsOf = (raffleId) => db.prepare('SELECT * FROM raffle_draws WHERE raffle_id = ? ORDER BY id').all(raffleId);

  app.get('/sorteios', needLogin, (req, res) => {
    const u = req.user;
    const rows = rafflesOf(u).map((r) => {
      const es = entriesOf(r.id).filter((e) => !e.canceled_at);
      const winner = db.prepare("SELECT e.customer FROM raffle_draws d JOIN raffle_entries e ON e.id = d.entry_id WHERE d.raffle_id = ? AND d.status = 'ganhou' ORDER BY d.id DESC LIMIT 1").get(r.id);
      return { r, people: es.length, coupons: es.reduce((s, e) => s + e.coupons, 0), winner: winner ? winner.customer : null };
    });
    send(res, {
      title: 'Sorteios e promoções', user: u,
      body: views.rafflesPage({
        rows, today: today(), canEdit: !!u.perms.approve, saved: okMsg(RAFFLE_OK, req.query.ok),
        error: req.query.erro ? 'Escreva o nome e o prêmio, o dia do início e o dia do sorteio (depois do início, em até 1 ano).' : null,
      }),
    });
  });

  app.post('/sorteios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 100);
    const prize = clean(req.body.prize, 160);
    const per = moneyOpt(req.body.per_coupon);
    const startsOn = dayIn(req.body.starts_on, 365, 365);
    const drawOn = String(req.body.draw_on || '').trim();
    if (!title || !prize || per === null || per === 0 || !startsOn || !isDay(drawOn) || drawOn < startsOn || drawOn > addDays(today(), 366) || rafflesOf(u).length >= 100) {
      return res.redirect(303, '/sorteios?erro=1');
    }
    const id = db.prepare(`INSERT INTO raffles (account_id, store_id, title, prize, rules, per_coupon_cents, starts_on, draw_on, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), title, prize, longText(req.body.rules, 1500), per === '' ? null : per, startsOn, drawOn, u.name).lastInsertRowid;
    activity(req, 'sorteio', title, storeIdOf(u));
    res.redirect(303, `/sorteios/${id}?ok=salvo`);
  });

  app.get('/sorteios/:rid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const r = raffleOf(u, req.params.rid);
    if (!r) return notFound(req, res);
    const entries = entriesOf(r.id);
    const ranges = new Map(couponRanges(entries).map((x) => [x.id, x]));
    const draws = drawsOf(r.id).map((d) => ({ d, e: entries.find((e) => e.id === d.entry_id) }));
    const current = [...draws].reverse().find((x) => x.d.status === 'ganhou') || null;
    let winner = null;
    if (current) {
      const text = raffleWinnerText({ shop: shopOf(u, r.store_id), customer: current.e.customer, prize: r.prize, title: r.title });
      winner = { ...current, text, wa: current.e.phone && normalizePhoneBR(current.e.phone) ? waLink(current.e.phone, text) : null };
    }
    send(res, {
      title: r.title, user: u,
      body: views.rafflePage({
        r, entries, ranges, draws, winner, today: today(), canAdd: !!u.perms.edit, canEdit: !!u.perms.approve,
        showPhone: !!u.perms.approve, saved: okMsg(RAFFLE_OK, req.query.ok), error: RAFFLE_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/sorteios/:rid(\\d+)/participantes', needLogin, needEdit, (req, res) => {
    const r = raffleOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    if (r.finished_at || drawsOf(r.id).length) return res.redirect(303, `/sorteios/${r.id}?erro=encerrado`);
    if (today() < r.starts_on || today() > r.draw_on) return res.redirect(303, `/sorteios/${r.id}?erro=fora`);
    const customer = clean(req.body.customer, 80);
    const phone = clean(req.body.phone, 30);
    const purchase = r.per_coupon_cents ? parseMoney(req.body.purchase) : (moneyOpt(req.body.purchase) || 0);
    if (!customer || (phone && !PHONE_RE.test(phone)) || purchase === null || (r.per_coupon_cents && !(purchase > 0))) return res.redirect(303, `/sorteios/${r.id}?erro=participante`);
    const coupons = couponsFor(purchase, r.per_coupon_cents);
    if (!coupons) return res.redirect(303, `/sorteios/${r.id}?erro=pouco`);
    if (entriesOf(r.id).length >= 20000) return res.redirect(303, `/sorteios/${r.id}?erro=participante`);
    db.prepare('INSERT INTO raffle_entries (raffle_id, customer, phone, purchase_cents, coupons, entered_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(r.id, customer, phone, purchase, coupons, today(), req.user.name);
    activity(req, 'sorteio_participante', `${r.title}: ${customer}`, r.store_id);
    res.redirect(303, `/sorteios/${r.id}?ok=participante`);
  });

  app.post('/sorteios/participantes/:eid(\\d+)/cancelar', needLogin, needApprove, (req, res) => {
    const e = db.prepare('SELECT * FROM raffle_entries WHERE id = ?').get(Number(req.params.eid));
    const r = e && raffleOf(req.user, e.raffle_id);
    if (!r || e.canceled_at) return notFound(req, res);
    if (r.finished_at || drawsOf(r.id).length) return res.redirect(303, `/sorteios/${r.id}?erro=encerrado`);
    db.prepare('UPDATE raffle_entries SET canceled_at = ? WHERE id = ?').run(nowSql(), e.id);
    activity(req, 'sorteio_participante_cancelado', `${r.title}: ${e.customer}`, r.store_id);
    res.redirect(303, `/sorteios/${r.id}?ok=cancelado`);
  });

  app.post('/sorteios/:rid(\\d+)/sortear', needLogin, needApprove, (req, res) => {
    const r = raffleOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    if (r.finished_at) return res.redirect(303, `/sorteios/${r.id}?erro=encerrado`);
    if (today() < r.draw_on) return res.redirect(303, `/sorteios/${r.id}?erro=cedo`);
    const draws = drawsOf(r.id);
    if (draws.some((d) => d.status === 'ganhou')) return res.redirect(303, `/sorteios/${r.id}?erro=ja`);
    // Quem já foi sorteado e não retirou sai do novo sorteio.
    const out = new Set(draws.map((d) => d.entry_id));
    const pool = entriesOf(r.id).filter((e) => !out.has(e.id));
    const total = pool.filter((e) => !e.canceled_at).reduce((s, e) => s + e.coupons, 0);
    if (!total) return res.redirect(303, `/sorteios/${r.id}?erro=vazio`);
    const w = drawWinner(pool, randomInt(total));
    if (!w) return res.redirect(303, `/sorteios/${r.id}?erro=vazio`);
    db.prepare('INSERT INTO raffle_draws (raffle_id, entry_id, number, total, drawn_by) VALUES (?, ?, ?, ?, ?)').run(r.id, w.entry.id, w.number, w.total, req.user.name);
    activity(req, 'sorteio_feito', `${r.title}: ${w.entry.customer}`, r.store_id);
    res.redirect(303, `/sorteios/${r.id}?ok=sorteado`);
  });

  app.post('/sorteios/:rid(\\d+)/nao-retirou', needLogin, needApprove, (req, res) => {
    const r = raffleOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    if (r.finished_at) return res.redirect(303, `/sorteios/${r.id}?erro=encerrado`);
    const d = db.prepare("SELECT * FROM raffle_draws WHERE raffle_id = ? AND status = 'ganhou' ORDER BY id DESC LIMIT 1").get(r.id);
    if (!d) return res.redirect(303, `/sorteios/${r.id}?erro=entregar`);
    db.prepare("UPDATE raffle_draws SET status = 'nao_retirou' WHERE id = ?").run(d.id);
    activity(req, 'sorteio_nao_retirou', r.title, r.store_id);
    res.redirect(303, `/sorteios/${r.id}?ok=nao_retirou`);
  });

  app.post('/sorteios/:rid(\\d+)/entregue', needLogin, needApprove, (req, res) => {
    const r = raffleOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    if (r.finished_at) return res.redirect(303, `/sorteios/${r.id}?erro=encerrado`);
    if (!db.prepare("SELECT 1 FROM raffle_draws WHERE raffle_id = ? AND status = 'ganhou'").get(r.id)) return res.redirect(303, `/sorteios/${r.id}?erro=entregar`);
    db.prepare('UPDATE raffles SET finished_at = ? WHERE id = ?').run(nowSql(), r.id);
    activity(req, 'sorteio_entregue', r.title, r.store_id);
    res.redirect(303, `/sorteios/${r.id}?ok=entregue`);
  });

  app.post('/sorteios/:rid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const r = raffleOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    db.prepare('UPDATE raffles SET archived_at = ? WHERE id = ?').run(nowSql(), r.id);
    activity(req, 'sorteio_arquivado', r.title, r.store_id);
    res.redirect(303, '/sorteios?ok=arquivado');
  });

  // ---------- 3. Reuniões da equipe ----------

  const MEET_OK = { salvo: 'Reunião anotada.', ata: 'Ata salva.', tarefa: 'Tarefa anotada.', feita: 'Tarefa marcada como feita.', aberta: 'Tarefa reaberta.', arquivado: 'Reunião tirada da lista.' };
  const meetingsOf = (u) => storeRows(u, 'meetings', 'archived_at IS NULL', [], 'held_on DESC, id DESC');
  const meetingOf = (u, id) => { const m = storeRow(u, 'meetings', id); return m && !m.archived_at ? m : null; };
  const tasksOf = (meetingId) => db.prepare('SELECT * FROM meeting_tasks WHERE meeting_id = ? ORDER BY done_on IS NOT NULL, due_on IS NULL, due_on, id').all(meetingId);
  const openTasks = (u) => {
    const ms = meetingsOf(u);
    if (!ms.length) return [];
    return db.prepare(`SELECT * FROM meeting_tasks WHERE done_on IS NULL AND meeting_id IN (${inList(ms)}) ORDER BY due_on IS NULL, due_on, id`).all(...ms.map((m) => m.id))
      .map((t) => ({ t, m: ms.find((m) => m.id === t.meeting_id), state: taskState(t, today()) }));
  };
  const meetingFields = (body) => {
    const title = clean(body.title, 100);
    const day = dayIn(body.held_on, 365, 90);
    if (!title || !day) return null;
    return { title, held_on: day, attendees: clean(body.attendees, 300), agenda: longText(body.agenda, 2000), minutes: longText(body.minutes, 6000) };
  };

  app.get('/reunioes', needLogin, (req, res) => {
    const u = req.user;
    const rows = meetingsOf(u).slice(0, 60).map((m) => {
      const ts = tasksOf(m.id);
      return { m, tasks: ts.length, open: ts.filter((t) => !t.done_on).length };
    });
    send(res, {
      title: 'Reuniões da equipe', user: u,
      body: views.meetingsPage({
        rows, tasks: openTasks(u), names: peopleNames(u), today: today(), canEdit: !!u.perms.edit, saved: okMsg(MEET_OK, req.query.ok),
        error: req.query.erro ? 'Escreva o assunto da reunião e um dia do último ano até 90 dias para a frente.' : null,
      }),
    });
  });

  app.post('/reunioes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const f = meetingFields(req.body);
    if (!f || meetingsOf(u).length >= 2000) return res.redirect(303, '/reunioes?erro=1');
    const id = db.prepare('INSERT INTO meetings (account_id, store_id, title, held_on, attendees, agenda, minutes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), f.title, f.held_on, f.attendees, f.agenda, f.minutes, u.name).lastInsertRowid;
    activity(req, 'reuniao', f.title, storeIdOf(u));
    res.redirect(303, `/reunioes/${id}?ok=salvo`);
  });

  app.get('/reunioes/:mid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const m = meetingOf(u, req.params.mid);
    if (!m) return notFound(req, res);
    const tasks = tasksOf(m.id);
    send(res, {
      title: m.title, user: u,
      body: views.meetingPage({
        m, tasks: tasks.map((t) => ({ t, state: taskState(t, today()) })), text: meetingText({ shop: shopOf(u, m.store_id), meeting: m, tasks, brDay }),
        names: peopleNames(u), today: today(), canEdit: !!u.perms.edit, canApprove: !!u.perms.approve, saved: okMsg(MEET_OK, req.query.ok),
        error: req.query.erro === 'tarefa' ? 'Escreva o que precisa ser feito e, se tiver, um prazo de até 1 ano.' : req.query.erro ? 'Escreva o assunto e um dia válido.' : null,
      }),
    });
  });

  app.post('/reunioes/:mid(\\d+)', needLogin, needEdit, (req, res) => {
    const m = meetingOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    const f = meetingFields(req.body);
    if (!f) return res.redirect(303, `/reunioes/${m.id}?erro=1`);
    db.prepare('UPDATE meetings SET title = ?, held_on = ?, attendees = ?, agenda = ?, minutes = ? WHERE id = ?').run(f.title, f.held_on, f.attendees, f.agenda, f.minutes, m.id);
    activity(req, 'reuniao_ata', f.title, m.store_id);
    res.redirect(303, `/reunioes/${m.id}?ok=ata`);
  });

  app.post('/reunioes/:mid(\\d+)/tarefas', needLogin, needEdit, (req, res) => {
    const m = meetingOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    const what = clean(req.body.what, 160);
    const due = optDay(req.body.due_on, 365, 366);
    if (!what || due === null || tasksOf(m.id).length >= 200) return res.redirect(303, `/reunioes/${m.id}?erro=tarefa`);
    db.prepare('INSERT INTO meeting_tasks (meeting_id, what, who, due_on) VALUES (?, ?, ?, ?)').run(m.id, what, clean(req.body.who, 80), due || null);
    activity(req, 'reuniao_tarefa', `${m.title}: ${what}`, m.store_id);
    res.redirect(303, `/reunioes/${m.id}?ok=tarefa`);
  });

  app.post('/reunioes/tarefas/:tid(\\d+)/feita', needLogin, needEdit, (req, res) => {
    const t = db.prepare('SELECT * FROM meeting_tasks WHERE id = ?').get(Number(req.params.tid));
    const m = t && meetingOf(req.user, t.meeting_id);
    if (!m) return notFound(req, res);
    if (t.done_on) db.prepare("UPDATE meeting_tasks SET done_on = NULL, done_by = '' WHERE id = ?").run(t.id);
    else db.prepare('UPDATE meeting_tasks SET done_on = ?, done_by = ? WHERE id = ?').run(today(), req.user.name, t.id);
    activity(req, t.done_on ? 'reuniao_tarefa_reaberta' : 'reuniao_tarefa_feita', t.what, m.store_id);
    const back = req.body.back === 'lista' ? '/reunioes' : `/reunioes/${m.id}`;
    res.redirect(303, `${back}?ok=${t.done_on ? 'aberta' : 'feita'}`);
  });

  app.post('/reunioes/:mid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const m = meetingOf(req.user, req.params.mid);
    if (!m) return notFound(req, res);
    db.prepare('UPDATE meetings SET archived_at = ? WHERE id = ?').run(nowSql(), m.id);
    activity(req, 'reuniao_arquivada', m.title, m.store_id);
    res.redirect(303, '/reunioes?ok=arquivado');
  });

  // ---------- 4. Vagas e candidatos ----------

  const JOB_OK = {
    salvo: 'Vaga aberta.', candidato: 'Candidato anotado.', etapa: 'Candidato atualizado.', fechada: 'Vaga fechada.', reaberta: 'Vaga reaberta.',
    apagado: 'Dados do candidato apagados.', dados: 'Vaga salva.',
  };
  const jobsOf = (u) => storeRows(u, 'job_openings', '1', [], 'closed_on IS NOT NULL, opened_on DESC, id DESC');
  const jobOf = (u, id) => storeRow(u, 'job_openings', id);
  const candidatesOf = (jobId) => db.prepare('SELECT * FROM candidates WHERE opening_id = ? ORDER BY id DESC').all(jobId);
  const jobFields = (body) => {
    const title = clean(body.title, 100);
    const salary = moneyOpt(body.salary);
    if (!title || salary === null) return null;
    return { title, kind: pick(JOB_KINDS, body.kind, 'clt'), salary_cents: salary === '' ? null : salary, hours: clean(body.hours, 120), description: longText(body.description, 2000) };
  };

  app.get('/vagas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const rows = jobsOf(u).map((j) => ({ j, counts: stageCounts(candidatesOf(j.id)) }));
    send(res, {
      title: 'Vagas e candidatos', user: u,
      body: views.jobsPage({ rows, saved: okMsg(JOB_OK, req.query.ok), error: req.query.erro ? 'Escreva o cargo da vaga e, se quiser, o salário em reais.' : null }),
    });
  });

  app.post('/vagas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const f = jobFields(req.body);
    if (!f || jobsOf(u).length >= 300) return res.redirect(303, '/vagas?erro=1');
    const id = db.prepare('INSERT INTO job_openings (account_id, store_id, title, kind, salary_cents, hours, description, opened_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), f.title, f.kind, f.salary_cents, f.hours, f.description, today(), u.name).lastInsertRowid;
    activity(req, 'vaga', f.title, storeIdOf(u));
    res.redirect(303, `/vagas/${id}?ok=salvo`);
  });

  const JOB_ERR = {
    candidato: 'Escreva o nome do candidato e, se tiver, um telefone válido.', etapa: 'Confira a etapa, o dia da entrevista (até 90 dias) e a nota de 1 a 5.',
    dados: 'Escreva o cargo da vaga e, se quiser, o salário em reais.',
  };

  app.get('/vagas/:jid(\\d+)', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const j = jobOf(u, req.params.jid);
    if (!j) return notFound(req, res);
    const cands = candidatesOf(j.id);
    send(res, {
      title: j.title, user: u,
      body: views.jobPage({ j, candidates: cands, counts: stageCounts(cands), ad: jobAdText({ shop: shopOf(u, j.store_id), job: j, brl: R }), today: today(), saved: okMsg(JOB_OK, req.query.ok), error: JOB_ERR[req.query.erro] || null }),
    });
  });

  app.post('/vagas/:jid(\\d+)/dados', needLogin, needApprove, (req, res) => {
    const j = jobOf(req.user, req.params.jid);
    if (!j) return notFound(req, res);
    const f = jobFields(req.body);
    if (!f) return res.redirect(303, `/vagas/${j.id}?erro=dados`);
    db.prepare('UPDATE job_openings SET title = ?, kind = ?, salary_cents = ?, hours = ?, description = ? WHERE id = ?').run(f.title, f.kind, f.salary_cents, f.hours, f.description, j.id);
    activity(req, 'vaga_dados', f.title, j.store_id);
    res.redirect(303, `/vagas/${j.id}?ok=dados`);
  });

  app.post('/vagas/:jid(\\d+)/candidatos', needLogin, needApprove, (req, res) => {
    const j = jobOf(req.user, req.params.jid);
    if (!j) return notFound(req, res);
    const name = clean(req.body.name, 80);
    const phone = clean(req.body.phone, 30);
    if (!name || (phone && !PHONE_RE.test(phone)) || candidatesOf(j.id).length >= 1000) return res.redirect(303, `/vagas/${j.id}?erro=candidato`);
    db.prepare('INSERT INTO candidates (opening_id, name, phone, source, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(j.id, name, phone, pick(CANDIDATE_SOURCES, req.body.source, 'outro'), clean(req.body.note, 300), req.user.name);
    activity(req, 'vaga_candidato', `${j.title}: ${name}`, j.store_id);
    res.redirect(303, `/vagas/${j.id}?ok=candidato`);
  });

  const candidateOf = (u, cid) => {
    const c = db.prepare('SELECT * FROM candidates WHERE id = ?').get(Number(cid));
    const j = c && jobOf(u, c.opening_id);
    return j ? { c, j } : null;
  };

  app.post('/vagas/candidatos/:cid(\\d+)', needLogin, needApprove, (req, res) => {
    const x = candidateOf(req.user, req.params.cid);
    if (!x) return notFound(req, res);
    const stage = pick(CANDIDATE_STAGES, req.body.stage, null);
    const interview = optDay(req.body.interview_on, 365, 90);
    const ratingRaw = String(req.body.rating ?? '').trim();
    const rating = ratingRaw ? intIn(ratingRaw, 1, 5) : '';
    if (!stage || interview === null || rating === null) return res.redirect(303, `/vagas/${x.j.id}?erro=etapa`);
    db.prepare("UPDATE candidates SET stage = ?, interview_on = ?, rating = ?, note = ?, updated_at = datetime('now') WHERE id = ?")
      .run(stage, interview || null, rating === '' ? null : rating, clean(req.body.note, 300), x.c.id);
    activity(req, 'vaga_candidato_etapa', `${x.c.name}: ${CANDIDATE_STAGES[stage].toLowerCase()}`, x.j.store_id);
    res.redirect(303, `/vagas/${x.j.id}?ok=etapa`);
  });

  app.post('/vagas/candidatos/:cid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const x = candidateOf(req.user, req.params.cid);
    if (!x) return notFound(req, res);
    db.prepare('DELETE FROM candidates WHERE id = ?').run(x.c.id);
    activity(req, 'vaga_candidato_apagado', x.j.title, x.j.store_id);
    res.redirect(303, `/vagas/${x.j.id}?ok=apagado`);
  });

  for (const [path, closed, action, ok] of [['fechar', true, 'vaga_fechada', 'fechada'], ['reabrir', false, 'vaga_reaberta', 'reaberta']]) {
    app.post(`/vagas/:jid(\\d+)/${path}`, needLogin, needApprove, (req, res) => {
      const j = jobOf(req.user, req.params.jid);
      if (!j || !!j.closed_on === closed) return notFound(req, res);
      db.prepare('UPDATE job_openings SET closed_on = ? WHERE id = ?').run(closed ? today() : null, j.id);
      activity(req, action, j.title, j.store_id);
      res.redirect(303, `/vagas/${j.id}?ok=${ok}`);
    });
  }

  // ---------- 5. Caixa de ideias da equipe ----------

  const IDEA_OK = { salvo: 'Ideia enviada. Obrigado!', voto: 'Voto anotado.', sem_voto: 'Voto tirado.', status: 'Resposta salva.', apagado: 'Ideia apagada.' };
  const IDEA_ERR = { 1: 'Escreva a ideia em poucas palavras no título.', muitas: 'Você já mandou 10 ideias hoje. Mande as outras amanhã.', status: 'Escolha a situação da ideia.' };
  const ideasOf = (u) => storeRows(u, 'ideas');
  const ideaOf = (u, id) => storeRow(u, 'ideas', id);
  const CLOSED_IDEA = ['feita', 'descartada'];

  app.get('/ideias', needLogin, (req, res) => {
    const u = req.user;
    const list = ideasOf(u);
    const votes = list.length ? db.prepare(`SELECT idea_id, user_id FROM idea_votes WHERE idea_id IN (${inList(list)})`).all(...list.map((i) => i.id)) : [];
    const rows = sortIdeas(list.map((i) => ({ ...i, votes: votes.filter((v) => v.idea_id === i.id).length, mine: votes.some((v) => v.idea_id === i.id && v.user_id === u.id) })));
    send(res, {
      title: 'Caixa de ideias', user: u,
      body: views.ideasPage({ rows, userId: u.id, canAnswer: !!u.perms.approve, saved: okMsg(IDEA_OK, req.query.ok), error: IDEA_ERR[req.query.erro] || null }),
    });
  });

  app.post('/ideias', needLogin, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 100);
    if (!title || ideasOf(u).length >= 2000) return res.redirect(303, '/ideias?erro=1');
    const mineToday = db.prepare('SELECT COUNT(*) AS c FROM ideas WHERE author_id = ? AND created_at >= ?').get(u.id, nowSql().slice(0, 10)).c;
    if (mineToday >= 10) return res.redirect(303, '/ideias?erro=muitas');
    const anonymous = req.body.anonymous ? 1 : 0;
    db.prepare('INSERT INTO ideas (account_id, store_id, title, body, author_id, author_name, anonymous, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), title, longText(req.body.body, 1000), u.id, anonymous ? '' : u.name, anonymous, nowSql(), nowSql());
    // O registro de atividade não diz quem mandou uma ideia sem nome.
    logActivity(db, { user: anonymous ? { ...u, name: 'Alguém da equipe' } : u, accountId: u.account_id, storeId: storeIdOf(u), quoteId: null, action: 'ideia', detail: title });
    res.redirect(303, '/ideias?ok=salvo');
  });

  app.post('/ideias/:iid(\\d+)/voto', needLogin, (req, res) => {
    const u = req.user;
    const i = ideaOf(u, req.params.iid);
    if (!i || CLOSED_IDEA.includes(i.status)) return notFound(req, res);
    const had = db.prepare('SELECT 1 FROM idea_votes WHERE idea_id = ? AND user_id = ?').get(i.id, u.id);
    if (had) db.prepare('DELETE FROM idea_votes WHERE idea_id = ? AND user_id = ?').run(i.id, u.id);
    else db.prepare('INSERT INTO idea_votes (idea_id, user_id) VALUES (?, ?)').run(i.id, u.id);
    res.redirect(303, `/ideias?ok=${had ? 'sem_voto' : 'voto'}`);
  });

  app.post('/ideias/:iid(\\d+)/status', needLogin, needApprove, (req, res) => {
    const i = ideaOf(req.user, req.params.iid);
    if (!i) return notFound(req, res);
    const status = pick(IDEA_STATUS, req.body.status, null);
    if (!status) return res.redirect(303, '/ideias?erro=status');
    db.prepare("UPDATE ideas SET status = ?, answer = ?, answered_by = ?, updated_at = datetime('now') WHERE id = ?").run(status, clean(req.body.answer, 500), req.user.name, i.id);
    activity(req, 'ideia_resposta', `${i.title}: ${IDEA_STATUS[status].toLowerCase()}`, i.store_id);
    res.redirect(303, '/ideias?ok=status');
  });

  app.post('/ideias/:iid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const i = ideaOf(req.user, req.params.iid);
    if (!i) return notFound(req, res);
    db.prepare('DELETE FROM ideas WHERE id = ?').run(i.id);
    activity(req, 'ideia_apagada', i.title, i.store_id);
    res.redirect(303, '/ideias?ok=apagado');
  });

  // ---------- 6. Procedimentos da loja ----------

  const PROC_OK = { salvo: 'Procedimento cadastrado.', mudado: 'Procedimento salvo. Se o texto mudou, todos precisam ler de novo.', igual: 'Nada mudou no procedimento.', lido: 'Marcado como lido.', arquivado: 'Procedimento tirado da lista.' };
  const proceduresOf = (u) => storeRows(u, 'procedures', 'archived_at IS NULL', [], 'area COLLATE NOCASE, title COLLATE NOCASE');
  const procedureOf = (u, id) => { const p = storeRow(u, 'procedures', id); return p && !p.archived_at ? p : null; };
  const procFields = (body) => {
    const title = clean(body.title, 100);
    const steps = longText(body.steps, 5000);
    if (!title || !procedureSteps(steps).length) return null;
    return { title, area: clean(body.area, 60), steps };
  };
  const myReads = (u, list) => (list.length ? new Map(db.prepare(`SELECT procedure_id, version FROM procedure_reads WHERE user_id = ? AND procedure_id IN (${inList(list)})`)
    .all(u.id, ...list.map((p) => p.id)).map((r) => [r.procedure_id, r.version])) : new Map());
  const unreadProcedures = (u) => { const list = proceduresOf(u); const mine = myReads(u, list); return list.filter((p) => mine.get(p.id) !== p.version).length; };

  app.get('/procedimentos', needLogin, (req, res) => {
    const u = req.user;
    const list = proceduresOf(u);
    const mine = myReads(u, list);
    const rows = list.map((p) => {
      const who = u.perms.approve ? procedureReaders(audience(u, p.store_id), db.prepare('SELECT user_id, version FROM procedure_reads WHERE procedure_id = ?').all(p.id), p.version) : null;
      return { p, read: mine.get(p.id) === p.version, who };
    });
    send(res, {
      title: 'Procedimentos da loja', user: u,
      body: views.proceduresPage({ rows, canEdit: !!u.perms.approve, saved: okMsg(PROC_OK, req.query.ok), error: req.query.erro ? 'Escreva o nome do procedimento e pelo menos um passo.' : null }),
    });
  });

  app.post('/procedimentos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const f = procFields(req.body);
    if (!f || proceduresOf(u).length >= 300) return res.redirect(303, '/procedimentos?erro=1');
    const id = db.prepare('INSERT INTO procedures (account_id, store_id, title, area, steps, updated_by, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, req.body.all_stores ? null : storeIdOf(u), f.title, f.area, f.steps, u.name, u.name).lastInsertRowid;
    db.prepare('INSERT INTO procedure_reads (procedure_id, user_id, version) VALUES (?, ?, 1)').run(id, u.id);
    activity(req, 'procedimento', f.title, storeIdOf(u));
    res.redirect(303, `/procedimentos/${id}?ok=salvo`);
  });

  app.get('/procedimentos/:pid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const p = procedureOf(u, req.params.pid);
    if (!p) return notFound(req, res);
    const reads = db.prepare('SELECT user_id, version, read_at FROM procedure_reads WHERE procedure_id = ?').all(p.id);
    send(res, {
      title: p.title, user: u,
      body: views.procedurePage({
        p, steps: procedureSteps(p.steps), read: reads.some((r) => r.user_id === u.id && r.version === p.version),
        who: u.perms.approve ? procedureReaders(audience(u, p.store_id), reads, p.version) : null, canEdit: !!u.perms.approve,
        saved: okMsg(PROC_OK, req.query.ok), error: req.query.erro ? 'Escreva o nome do procedimento e pelo menos um passo.' : null,
      }),
    });
  });

  app.post('/procedimentos/:pid(\\d+)', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const p = procedureOf(u, req.params.pid);
    if (!p) return notFound(req, res);
    const f = procFields(req.body);
    if (!f) return res.redirect(303, `/procedimentos/${p.id}?erro=1`);
    const changed = f.title !== p.title || f.steps !== p.steps;
    if (!changed && f.area === p.area) return res.redirect(303, `/procedimentos/${p.id}?ok=igual`);
    const version = changed ? p.version + 1 : p.version;
    db.prepare("UPDATE procedures SET title = ?, area = ?, steps = ?, version = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?").run(f.title, f.area, f.steps, version, u.name, p.id);
    db.prepare('INSERT INTO procedure_reads (procedure_id, user_id, version) VALUES (?, ?, ?) ON CONFLICT (procedure_id, user_id) DO UPDATE SET version = excluded.version, read_at = datetime(\'now\')')
      .run(p.id, u.id, version);
    activity(req, 'procedimento_mudado', f.title, p.store_id);
    res.redirect(303, `/procedimentos/${p.id}?ok=mudado`);
  });

  app.post('/procedimentos/:pid(\\d+)/li', needLogin, (req, res) => {
    const u = req.user;
    const p = procedureOf(u, req.params.pid);
    if (!p) return notFound(req, res);
    db.prepare('INSERT INTO procedure_reads (procedure_id, user_id, version) VALUES (?, ?, ?) ON CONFLICT (procedure_id, user_id) DO UPDATE SET version = excluded.version, read_at = datetime(\'now\')')
      .run(p.id, u.id, p.version);
    res.redirect(303, `/procedimentos/${p.id}?ok=lido`);
  });

  app.post('/procedimentos/:pid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const p = procedureOf(req.user, req.params.pid);
    if (!p) return notFound(req, res);
    db.prepare('UPDATE procedures SET archived_at = ? WHERE id = ?').run(nowSql(), p.id);
    activity(req, 'procedimento_arquivado', p.title, p.store_id);
    res.redirect(303, '/procedimentos?ok=arquivado');
  });

  // ---------- 7. Vale-transporte e vale-refeição ----------

  const BEN_OK = { salvo: 'Vales da pessoa salvos.', arquivado: 'Pessoa tirada da lista de vales.' };
  const benefitsOf = (u) => storeRows(u, 'staff_benefits', 'archived_at IS NULL', [], 'person COLLATE NOCASE');
  const benefitFields = (body) => {
    const person = clean(body.person, 80);
    const salary = moneyOpt(body.salary);
    const fare = moneyOpt(body.fare);
    const meal = moneyOpt(body.meal_day);
    const trips = String(body.trips_per_day ?? '').trim() ? intIn(body.trips_per_day, 0, 8) : (fare ? 2 : 0);
    const rawPct = String(body.meal_discount_pct ?? '').trim().replace(',', '.');
    const pct = rawPct ? (/^\d{1,2}(\.\d{1,2})?$/.test(rawPct) ? Number(rawPct) : null) : 0;
    if (!person || salary === null || fare === null || meal === null || trips === null || pct === null || pct > 20) return null;
    return {
      person, salary_cents: salary || 0, fare_cents: fare || 0, trips_per_day: trips, vt_opt_out: body.vt_opt_out ? 1 : 0, meal_day_cents: meal || 0,
      meal_discount_pct: pct, saturdays: body.saturdays ? 1 : 0, note: clean(body.note, 160),
    };
  };
  const holidaySet = (u, month) => {
    const set = new Set([...nationalHolidays(Number(month.slice(0, 4))).keys()]);
    for (const k of holidaysOf(db, u.account_id).keys()) set.add(k);
    return set;
  };

  app.get('/beneficios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = isMonth(req.query.mes) ? req.query.mes : thisMonth();
    const hs = holidaySet(u, month);
    const override = String(req.query.dias ?? '').trim() ? intIn(req.query.dias, 1, 31) : null;
    const rows = benefitsOf(u).map((b) => {
      const days = override || workdaysIn(month, !!b.saturdays, hs);
      return { b, days, cost: benefitCost(b, days) };
    });
    const total = rows.reduce((t, r) => ({ vt: t.vt + r.cost.vt, vtStore: t.vtStore + r.cost.vtStore, meal: t.meal + r.cost.meal, store: t.store + r.cost.store, discount: t.discount + r.cost.discount }),
      { vt: 0, vtStore: 0, meal: 0, store: 0, discount: 0 });
    const edit = req.query.editar ? rows.find((r) => r.b.id === Number(req.query.editar)) : null;
    send(res, {
      title: 'Vale-transporte e vale-refeição', user: u,
      body: views.benefitsPage({
        rows, total, month, override, edit: edit ? edit.b : null, names: peopleNames(u), saved: okMsg(BEN_OK, req.query.ok),
        error: req.query.erro ? 'Confira o nome, os valores em reais, as viagens por dia (0 a 8) e o desconto do vale-refeição (0 a 20%).' : null,
      }),
    });
  });

  app.post('/beneficios', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const f = benefitFields(req.body);
    if (!f) return res.redirect(303, '/beneficios?erro=1');
    // Uma linha por pessoa: o mesmo nome atualiza o que já existe.
    const same = benefitsOf(u).find((b) => personKey(b.person) === personKey(f.person));
    if (same) {
      db.prepare(`UPDATE staff_benefits SET person = ?, salary_cents = ?, fare_cents = ?, trips_per_day = ?, vt_opt_out = ?, meal_day_cents = ?, meal_discount_pct = ?,
        saturdays = ?, note = ?, updated_at = datetime('now') WHERE id = ?`).run(f.person, f.salary_cents, f.fare_cents, f.trips_per_day, f.vt_opt_out, f.meal_day_cents,
        f.meal_discount_pct, f.saturdays, f.note, same.id);
    } else {
      if (benefitsOf(u).length >= 300) return res.redirect(303, '/beneficios?erro=1');
      db.prepare(`INSERT INTO staff_benefits (account_id, store_id, person, salary_cents, fare_cents, trips_per_day, vt_opt_out, meal_day_cents, meal_discount_pct, saturdays, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, storeIdOf(u), f.person, f.salary_cents, f.fare_cents, f.trips_per_day, f.vt_opt_out, f.meal_day_cents,
        f.meal_discount_pct, f.saturdays, f.note, u.name);
    }
    activity(req, 'beneficio', f.person, storeIdOf(u));
    res.redirect(303, '/beneficios?ok=salvo');
  });

  app.post('/beneficios/:bid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const b = storeRow(req.user, 'staff_benefits', req.params.bid);
    if (!b || b.archived_at) return notFound(req, res);
    db.prepare('UPDATE staff_benefits SET archived_at = ? WHERE id = ?').run(nowSql(), b.id);
    activity(req, 'beneficio_arquivado', b.person, b.store_id);
    res.redirect(303, '/beneficios?ok=arquivado');
  });

  // ---------- 8. Advertências e elogios ----------

  const NOTE_OK = { salvo: 'Anotação salva.', apagado: 'Anotação apagada.' };
  const notesOf = (u) => storeRows(u, 'staff_notes', '1', [], 'day DESC, id DESC');

  app.get('/advertencias', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const rows = notesOf(u);
    const person = clean(req.query.pessoa, 80);
    send(res, {
      title: 'Advertências e elogios', user: u,
      body: views.staffNotesPage({
        summary: staffNoteSummary(rows, today(), personKey), recent: rows.slice(0, 30), person,
        history: person ? rows.filter((r) => personKey(r.person) === personKey(person)) : [], names: peopleNames(u), today: today(), saved: okMsg(NOTE_OK, req.query.ok),
        error: req.query.erro ? 'Escolha a pessoa, o tipo, um dia do último ano e escreva o motivo. Na suspensão, diga quantos dias (1 a 30).' : null,
      }),
    });
  });

  app.post('/advertencias', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 80);
    const kind = pick(STAFF_NOTE_KINDS, req.body.kind, null);
    const day = dayIn(req.body.day, 365);
    const reason = longText(req.body.reason, 1000);
    const days = kind === 'suspensao' ? intIn(req.body.days, 1, 30) : null;
    if (!person || !kind || !day || !reason || (kind === 'suspensao' && !days) || notesOf(u).length >= 5000) return res.redirect(303, '/advertencias?erro=1');
    const id = db.prepare('INSERT INTO staff_notes (account_id, store_id, person, day, kind, days, reason, witness, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, day, kind, days, reason, clean(req.body.witness, 80), u.name).lastInsertRowid;
    activity(req, 'advertencia', `${STAFF_NOTE_KINDS[kind]}: ${person}`, storeIdOf(u));
    res.redirect(303, kind === 'escrita' || kind === 'suspensao' ? `/advertencias/${id}` : `/advertencias?ok=salvo&pessoa=${encodeURIComponent(person)}`);
  });

  app.get('/advertencias/:nid(\\d+)', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const n = storeRow(u, 'staff_notes', req.params.nid);
    if (!n) return notFound(req, res);
    send(res, { title: `${STAFF_NOTE_KINDS[n.kind]}: ${n.person}`, user: u, body: views.staffNoteSheet({ n, shop: shopOf(u, n.store_id) }) });
  });

  app.post('/advertencias/:nid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const n = storeRow(req.user, 'staff_notes', req.params.nid);
    if (!n) return notFound(req, res);
    db.prepare('DELETE FROM staff_notes WHERE id = ?').run(n.id);
    activity(req, 'advertencia_apagada', `${STAFF_NOTE_KINDS[n.kind] || n.kind}: ${n.person}`, n.store_id);
    res.redirect(303, '/advertencias?ok=apagado');
  });

  // ---------- 9. Exames ocupacionais ----------

  const EXAM_OK = { salvo: 'Exame anotado.', apagado: 'Exame apagado.' };
  const examsOf = (u) => storeRows(u, 'health_exams', '1', [], 'done_on DESC, id DESC');
  const examAlerts = (u) => latestExams(examsOf(u), personKey).map((e) => ({ e, s: examStatus(e, today()) })).filter((x) => x.s.state === 'vencido' || x.s.state === 'vence');

  app.get('/exames', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const rows = examsOf(u);
    send(res, {
      title: 'Exames ocupacionais', user: u,
      body: views.examsPage({
        people: latestExams(rows, personKey).map((e) => ({ e, s: examStatus(e, today()) })), recent: rows.slice(0, 30), names: peopleNames(u), today: today(),
        saved: okMsg(EXAM_OK, req.query.ok), error: req.query.erro ? 'Escolha a pessoa, o tipo do exame, um dia dos últimos 2 anos e, se quiser, a validade de 1 a 60 meses.' : null,
      }),
    });
  });

  app.post('/exames', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const person = clean(req.body.person, 80);
    const kind = pick(EXAM_KINDS, req.body.kind, null);
    const day = dayIn(req.body.done_on, 730);
    const months = String(req.body.valid_months ?? '').trim() ? intIn(req.body.valid_months, 1, 60) : 12;
    if (!person || !kind || !day || months === null || examsOf(u).length >= 5000) return res.redirect(303, '/exames?erro=1');
    const exam = { kind, done_on: day, valid_months: kind === 'demissional' ? null : months };
    db.prepare('INSERT INTO health_exams (account_id, store_id, person, kind, done_on, valid_months, expires_on, result, clinic, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, kind, day, exam.valid_months, examExpiry(exam), pick(EXAM_RESULTS, req.body.result, 'apto'), clean(req.body.clinic, 80), clean(req.body.note, 160), u.name);
    activity(req, 'exame', `${EXAM_KINDS[kind]}: ${person}`, storeIdOf(u));
    res.redirect(303, '/exames?ok=salvo');
  });

  app.post('/exames/:eid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const e = storeRow(req.user, 'health_exams', req.params.eid);
    if (!e) return notFound(req, res);
    db.prepare('DELETE FROM health_exams WHERE id = ?').run(e.id);
    activity(req, 'exame_apagado', `${EXAM_KINDS[e.kind] || e.kind}: ${e.person}`, e.store_id);
    res.redirect(303, '/exames?ok=apagado');
  });

  // ---------- 10. Reembolsos à equipe ----------

  const REF_OK = { salvo: 'Pedido de reembolso anotado.', aprovado: 'Reembolso aprovado.', recusado: 'Reembolso recusado.', pago: 'Pagamento anotado.', apagado: 'Pedido apagado.' };
  const REF_ERR = {
    1: 'Escreva o que foi comprado, o valor e um dia dos últimos 90 dias.', recusar: 'Escreva o motivo da recusa.', pagar: 'Escolha a forma e um dia dos últimos 30 dias.',
    estado: 'Este pedido já foi decidido.',
  };
  const refundsFor = (u, where = '1', args = []) => (u.perms.approve
    ? storeRows(u, 'reimbursements', where, args, 'spent_on DESC, id DESC')
    : storeRows(u, 'reimbursements', `created_by_id = ? AND (${where})`, [u.id, ...args], 'spent_on DESC, id DESC'));
  const refundOf = (u, id) => { const r = storeRow(u, 'reimbursements', id); return r && (u.perms.approve || r.created_by_id === u.id) ? r : null; };

  app.get('/reembolsos', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const pending = refundsFor(u, "status IN ('pedido', 'aprovado')");
    const done = refundsFor(u, "status IN ('pago', 'recusado') AND spent_on LIKE ?", [`${month}-%`]);
    send(res, {
      title: 'Reembolsos à equipe', user: u,
      body: views.refundsPage({
        pending, done, totals: refundTotals([...pending, ...done]), month, current: thisMonth(), today: today(), userName: u.name, names: peopleNames(u),
        canAsk: !!u.perms.edit, canDecide: !!u.perms.approve, userId: u.id, saved: okMsg(REF_OK, req.query.ok), error: REF_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/reembolsos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const description = clean(req.body.description, 120);
    const amount = parseMoney(req.body.amount);
    const day = dayIn(req.body.spent_on, 90);
    // Quem não aprova só pede reembolso para si mesmo.
    const person = u.perms.approve ? (clean(req.body.person, 80) || u.name) : u.name;
    if (!description || !(amount > 0) || !day || refundsFor(u, "status = 'pedido'").length >= 500) return res.redirect(303, '/reembolsos?erro=1');
    db.prepare('INSERT INTO reimbursements (account_id, store_id, person, spent_on, description, amount_cents, created_by_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), person, day, description, amount, u.id, u.name);
    activity(req, 'reembolso', `${person}: ${description}, ${R(amount)}`, storeIdOf(u));
    res.redirect(303, '/reembolsos?ok=salvo');
  });

  app.post('/reembolsos/:fid(\\d+)/aprovar', needLogin, needApprove, (req, res) => {
    const r = refundOf(req.user, req.params.fid);
    if (!r) return notFound(req, res);
    if (r.status !== 'pedido') return res.redirect(303, '/reembolsos?erro=estado');
    db.prepare("UPDATE reimbursements SET status = 'aprovado', decided_by = ?, decided_at = ? WHERE id = ?").run(req.user.name, nowSql(), r.id);
    activity(req, 'reembolso_aprovado', `${r.person}: ${R(r.amount_cents)}`, r.store_id);
    res.redirect(303, '/reembolsos?ok=aprovado');
  });

  app.post('/reembolsos/:fid(\\d+)/recusar', needLogin, needApprove, (req, res) => {
    const r = refundOf(req.user, req.params.fid);
    if (!r) return notFound(req, res);
    if (r.status !== 'pedido' && r.status !== 'aprovado') return res.redirect(303, '/reembolsos?erro=estado');
    const reason = clean(req.body.reason, 200);
    if (!reason) return res.redirect(303, '/reembolsos?erro=recusar');
    db.prepare("UPDATE reimbursements SET status = 'recusado', decided_by = ?, decided_at = ?, refuse_reason = ? WHERE id = ?").run(req.user.name, nowSql(), reason, r.id);
    activity(req, 'reembolso_recusado', `${r.person}: ${R(r.amount_cents)}`, r.store_id);
    res.redirect(303, '/reembolsos?ok=recusado');
  });

  app.post('/reembolsos/:fid(\\d+)/pago', needLogin, needApprove, (req, res) => {
    const r = refundOf(req.user, req.params.fid);
    if (!r) return notFound(req, res);
    if (r.status !== 'aprovado') return res.redirect(303, '/reembolsos?erro=estado');
    const method = pick(PAY_METHODS, req.body.method, null);
    const day = dayIn(req.body.paid_on, 30);
    if (!method || !day) return res.redirect(303, '/reembolsos?erro=pagar');
    db.prepare("UPDATE reimbursements SET status = 'pago', paid_on = ?, paid_method = ? WHERE id = ?").run(day, method, r.id);
    activity(req, 'reembolso_pago', `${r.person}: ${R(r.amount_cents)}`, r.store_id);
    res.redirect(303, '/reembolsos?ok=pago');
  });

  app.post('/reembolsos/:fid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const r = refundOf(req.user, req.params.fid);
    if (!r) return notFound(req, res);
    // Quem pediu apaga enquanto espera aprovação; quem aprova apaga o que ainda não foi pago.
    if (r.status === 'pago' || (!req.user.perms.approve && r.status !== 'pedido')) return res.redirect(303, '/reembolsos?erro=estado');
    db.prepare('DELETE FROM reimbursements WHERE id = ?').run(r.id);
    activity(req, 'reembolso_apagado', `${r.person}: ${R(r.amount_cents)}`, r.store_id);
    res.redirect(303, '/reembolsos?ok=apagado');
  });

  // ---------- Avisos em Hoje ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const approve = !!u.perms.approve;
    const lostLate = approve ? lostOpen(u).filter((i) => lostStatus(i, today(), KEEP_DAYS).state === 'prazo').length : 0;
    const lateTasks = openTasks(u).filter((x) => x.state === 'atrasada' || x.state === 'hoje').length;
    const raffles = approve ? rafflesOf(u).filter((r) => !r.finished_at && r.draw_on <= today()
      && !db.prepare("SELECT 1 FROM raffle_draws WHERE raffle_id = ? AND status = 'ganhou'").get(r.id)).length : 0;
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Procedimentos novos ou mudados que você ainda não leu', href: '/procedimentos', n: unreadProcedures(u) },
      { label: 'Tarefas de reunião atrasadas ou para hoje', href: '/reunioes', n: lateTasks },
      { label: 'Reembolsos esperando aprovação', href: '/reembolsos', n: approve ? refundsFor(u, "status = 'pedido'").length : 0 },
      { label: 'Exames ocupacionais vencidos ou vencendo em 30 dias', href: '/exames', n: approve ? examAlerts(u).length : 0 },
      { label: 'Sorteios no dia ou passados sem ganhador', href: '/sorteios', n: raffles },
      { label: 'Achados e perdidos que passaram do prazo de guarda', href: '/achados', n: lostLate },
    ];
  };

  return { todayLinks };
}

module.exports = { registerPessoal };
