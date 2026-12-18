'use strict';

// Décima sexta rodada: temperatura das geladeiras e freezers, etiquetas de fracionados, checklist de abertura e fechamento,
// escala da equipe, taxas das maquininhas, consumo interno, empréstimos e financiamentos, meta de vendas, retiradas do dono
// e rateio de despesas entre lojas. Nada aqui manda mensagem a ninguém: o que vira conta a pagar fica só dentro do app.

const {
  daysBetween, mondayOf, addMonthsDay, parsePct, COLD_KINDS, PERIODS, parseTemp, tempStatus, coldMonth, KEEP, fractionExpiry,
  MOMENTS, CHECKLIST_SUGGESTIONS, checklistDay, checklistHistory, parseTime, weekPlan, CARD_TYPES, rankMachines, saleNet,
  USE_REASONS, useReport, LOAN_KINDS, loanStatus, goalProgress, DRAW_KINDS, drawMonths, SPLIT_METHODS, splitByWeights,
  splitWeights, splitTotals,
} = require('./core/backstage');
const { unitCost } = require('./core/pricing');
const { lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, shiftMonth } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const views = require('./views/bastidores');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const brDay = (day) => String(day || '').split('-').reverse().join('/');
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,4}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };

function registerBastidores(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  // Dia de São Paulo, para o que é comparado por dia (o checklist e a planilha não contam dias antes do cadastro).
  const stamp = () => `${today()} 12:00:00`;
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const activity = (req, action, detail, storeId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId: null, action, detail });
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => (id ? db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId) : null);
  // Linhas das lojas que a pessoa vê (store_id obrigatório ou opcional).
  const storeRows = (u, table, where = '1', args = [], order = 'id') => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND (${where}) ORDER BY ${order}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const shopOf = (u) => (u.allStores.length > 1 && u.store ? u.store.name : u.shop_name);
  const lastCost = (accountId) => {
    const last = lastPaidFor(db, accountId);
    return (p) => { const l = last.get(p.item_key); return l ? unitCost(p, l.price_cents) : null; };
  };
  const teamNames = (accountId) => db.prepare('SELECT name FROM users WHERE id = ? OR owner_id = ? ORDER BY name COLLATE NOCASE').all(accountId, accountId)
    .map((x) => x.name).filter(Boolean);

  // ---------- 1. Temperatura das geladeiras e freezers ----------

  const unitsOf = (u, storeId) => db.prepare('SELECT * FROM cold_units WHERE account_id = ? AND store_id = ? AND retired_on IS NULL ORDER BY name COLLATE NOCASE')
    .all(u.account_id, storeId);
  const coldUnit = (u, id) => storeRow(u, 'cold_units', id);
  const TEMP_OK = { equipamento: 'Equipamento cadastrado.', leitura: 'Temperatura anotada.', faixa: 'Faixa mudada.', retirado: 'Equipamento tirado da lista. As leituras antigas continuam guardadas.' };

  app.get('/temperaturas', needLogin, (req, res) => {
    const u = req.user;
    const units = u.store ? unitsOf(u, u.store.id) : [];
    const since = addDays(today(), -29);
    const readings = units.length ? db.prepare(`SELECT * FROM cold_readings WHERE unit_id IN (${inList(units)}) AND day >= ? ORDER BY day DESC, period`)
      .all(...units.map((x) => x.id), since) : [];
    const rows = units.map((unit) => {
      const mine = readings.filter((r) => r.unit_id === unit.id);
      const todays = Object.fromEntries(Object.keys(PERIODS).map((p) => {
        const r = mine.find((x) => x.day === today() && x.period === p);
        return [p, r ? { ...r, status: tempStatus(unit, r.temp) } : null];
      }));
      const out = mine.filter((r) => tempStatus(unit, r.temp) !== 'ok');
      return { unit, todays, out30: out.length, lastOut: out[0] || null, noActionOut: out.filter((r) => !r.action).length };
    });
    send(res, {
      title: 'Temperatura das geladeiras', user: u,
      body: views.tempPage({
        rows, hasStore: !!u.store, today: today(), month: thisMonth(), canEdit: !!u.perms.edit && !!u.store, canSetup: !!u.perms.approve && !!u.store,
        saved: TEMP_OK[req.query.ok] || null,
        alert: req.query.fora ? `Fora da faixa: ${req.query.fora === 'alta' ? 'acima' : 'abaixo'} do combinado. Anote o que foi feito, como ajustar o termostato ou tirar a mercadoria.` : null,
        error: { 1: 'Confira o equipamento: o nome e a faixa, com a mínima menor que a máxima, entre −40 e 40 °C.',
          leitura: 'Confira a temperatura: um número como 4, 4,5 ou −18, entre −40 e 40 °C, e um dia que não seja depois de hoje.' }[req.query.erro] || null,
      }),
    });
  });

  const readRange = (body, kind) => {
    const k = COLD_KINDS[kind] || COLD_KINDS.outro;
    const rawMin = String(body.min_temp ?? '').trim(); const rawMax = String(body.max_temp ?? '').trim();
    const min = rawMin ? parseTemp(rawMin) : k.min; const max = rawMax ? parseTemp(rawMax) : k.max;
    if (Number.isNaN(min) || Number.isNaN(max) || (min == null && max == null) || (min != null && max != null && min >= max)) return null;
    return { min, max };
  };

  app.post('/temperaturas/equipamentos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/temperaturas');
    const name = clean(req.body.name, 60);
    const kind = Object.keys(COLD_KINDS).includes(req.body.kind) ? req.body.kind : 'geladeira';
    const range = readRange(req.body, kind);
    if (!name || !range || unitsOf(u, u.store.id).length >= 60) return res.redirect(303, '/temperaturas?erro=1');
    db.prepare('INSERT INTO cold_units (account_id, store_id, name, kind, min_temp, max_temp, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, name, kind, range.min, range.max, u.name, stamp());
    activity(req, 'temperatura_equipamento', name, u.store.id);
    res.redirect(303, '/temperaturas?ok=equipamento');
  });

  app.post('/temperaturas/equipamentos/:uid(\\d+)/faixa', needLogin, needApprove, (req, res) => {
    const unit = coldUnit(req.user, req.params.uid);
    if (!unit) return notFound(req, res);
    const range = readRange(req.body, unit.kind);
    if (!range) return res.redirect(303, '/temperaturas?erro=1');
    db.prepare('UPDATE cold_units SET min_temp = ?, max_temp = ? WHERE id = ?').run(range.min, range.max, unit.id);
    activity(req, 'temperatura_faixa', unit.name, unit.store_id);
    res.redirect(303, '/temperaturas?ok=faixa');
  });

  app.post('/temperaturas/equipamentos/:uid(\\d+)/retirar', needLogin, needApprove, (req, res) => {
    const unit = coldUnit(req.user, req.params.uid);
    if (!unit) return notFound(req, res);
    db.prepare('UPDATE cold_units SET retired_on = ? WHERE id = ?').run(today(), unit.id);
    activity(req, 'temperatura_retirado', unit.name, unit.store_id);
    res.redirect(303, '/temperaturas?ok=retirado');
  });

  app.post('/temperaturas/equipamentos/:uid(\\d+)/leitura', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const unit = coldUnit(u, req.params.uid);
    if (!unit || unit.retired_on) return notFound(req, res);
    const temp = parseTemp(req.body.temp);
    const period = Object.keys(PERIODS).includes(req.body.period) ? req.body.period : null;
    const day = String(req.body.day || '').trim() || today();
    if (temp == null || Number.isNaN(temp) || !period || !isDay(day) || day > today() || day < addDays(today(), -7)) return res.redirect(303, '/temperaturas?erro=leitura');
    db.prepare(`INSERT INTO cold_readings (unit_id, day, period, temp, action, read_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (unit_id, day, period) DO UPDATE SET temp = excluded.temp, action = excluded.action, read_by = excluded.read_by`)
      .run(unit.id, day, period, temp, clean(req.body.action, 200), u.name);
    const st = tempStatus(unit, temp);
    activity(req, 'temperatura_anotada', `${unit.name}: ${String(temp).replace('.', ',')} °C${st !== 'ok' ? ' (fora da faixa)' : ''}`, unit.store_id);
    res.redirect(303, `/temperaturas?ok=leitura${st !== 'ok' && !String(req.body.action || '').trim() ? `&fora=${st}` : ''}`);
  });

  // Planilha do mês para imprimir e guardar (a vigilância sanitária costuma pedir).
  app.get('/temperaturas/planilha', needLogin, (req, res) => {
    const u = req.user;
    const month = isMonth(req.query.mes) && req.query.mes <= thisMonth() ? req.query.mes : thisMonth();
    const units = u.store ? db.prepare(`SELECT * FROM cold_units WHERE account_id = ? AND store_id = ?
      AND (retired_on IS NULL OR retired_on >= ?) AND substr(created_at, 1, 7) <= ? ORDER BY name COLLATE NOCASE`).all(u.account_id, u.store.id, `${month}-01`, month) : [];
    const readings = units.length ? db.prepare(`SELECT * FROM cold_readings WHERE unit_id IN (${inList(units)}) AND day LIKE ?`)
      .all(...units.map((x) => x.id), `${month}-%`) : [];
    send(res, {
      title: 'Planilha de temperatura', user: u, bare: req.query.imprimir === '1',
      body: views.tempSheet({
        month, shop: shopOf(u), print: req.query.imprimir === '1', prev: shiftMonth(month, -1), next: month < thisMonth() ? shiftMonth(month, 1) : null,
        sheets: units.map((unit) => ({ unit, ...coldMonth(unit, readings, month, today()) })),
      }),
    });
  });

  // ---------- 2. Etiquetas de fracionados ----------

  const fractionItems = (accountId) => db.prepare('SELECT * FROM fraction_items WHERE account_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  const FRAC_OK = { item: 'Produto cadastrado para etiqueta.', arquivado: 'Produto tirado da lista de fracionados.' };

  app.get('/fracionados', needLogin, (req, res) => {
    const u = req.user;
    const labels = storeRows(u, 'fraction_labels', 'made_on >= ?', [addDays(today(), -30)], 'made_on DESC, id DESC');
    send(res, {
      title: 'Etiquetas de fracionados', user: u,
      body: views.fractionPage({
        items: fractionItems(u.account_id), labels, products: activeProducts(u.account_id), today: today(),
        canEdit: !!u.perms.edit, canPrint: !!u.perms.edit && !!u.store, saved: FRAC_OK[req.query.ok] || null,
        error: { 1: 'Escolha ou escreva o produto e diga quantos dias ele dura depois de aberto, de 1 a 365.',
          etiqueta: 'Escolha o produto, de 1 a 60 etiquetas, e um dia de manipulação de até 3 dias atrás.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/fracionados', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = productOf(u.account_id, req.body.product_id);
    const name = clean(req.body.name, 80) || (p ? p.name : '');
    const days = intIn(req.body.shelf_days, 1, 365);
    const keep = Object.keys(KEEP).includes(req.body.keep) ? req.body.keep : 'refrigerado';
    if (!name || !days || fractionItems(u.account_id).length >= 300) return res.redirect(303, '/fracionados?erro=1');
    db.prepare('INSERT INTO fraction_items (account_id, product_id, name, keep, shelf_days, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, p ? p.id : null, name, keep, days, clean(req.body.note, 120), u.name);
    activity(req, 'fracionado_criado', name);
    res.redirect(303, '/fracionados?ok=item');
  });

  app.post('/fracionados/:fid(\\d+)/arquivar', needLogin, needEdit, (req, res) => {
    const it = db.prepare('SELECT * FROM fraction_items WHERE id = ? AND account_id = ?').get(Number(req.params.fid), req.user.account_id);
    if (!it) return notFound(req, res);
    db.prepare("UPDATE fraction_items SET archived_at = datetime('now') WHERE id = ?").run(it.id);
    activity(req, 'fracionado_arquivado', it.name);
    res.redirect(303, '/fracionados?ok=arquivado');
  });

  app.post('/fracionados/etiquetas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/fracionados');
    const it = db.prepare('SELECT * FROM fraction_items WHERE id = ? AND account_id = ? AND archived_at IS NULL').get(Number(req.body.item_id), u.account_id);
    const copies = intIn(req.body.copies, 1, 60);
    const made = String(req.body.made_on || '').trim() || today();
    if (!it || !copies || !isDay(made) || made > today() || made < addDays(today(), -3)) return res.redirect(303, '/fracionados?erro=etiqueta');
    const id = db.prepare(`INSERT INTO fraction_labels (account_id, store_id, item_id, name, keep, made_on, expires_on, copies, made_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, it.id, it.name, it.keep, made, fractionExpiry(made, it.shelf_days), copies, u.name).lastInsertRowid;
    activity(req, 'fracionado_etiquetas', `${it.name}: ${copies} ${copies === 1 ? 'etiqueta' : 'etiquetas'}`, u.store.id);
    res.redirect(303, `/fracionados/etiquetas/${id}`);
  });

  app.get('/fracionados/etiquetas/:lid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const l = storeRow(u, 'fraction_labels', req.params.lid);
    if (!l) return notFound(req, res);
    send(res, { title: `Etiquetas: ${l.name}`, user: u, bare: true, body: views.fractionLabels({ l, shop: shopOf(u) }) });
  });

  // ---------- 3. Checklist de abertura e fechamento ----------

  const checkItems = (accountId, withArchived = false) => db.prepare(`SELECT * FROM checklist_items WHERE account_id = ? ${withArchived ? '' : 'AND archived_at IS NULL'} ORDER BY id`).all(accountId);
  const CHECK_OK = { item: 'Item incluído.', sugestoes: 'Sugestões incluídas. Mude ou tire o que não servir.', arquivado: 'Item tirado do checklist.', marcado: 'Checklist salvo.' };

  app.get('/checklist', needLogin, (req, res) => {
    const u = req.user;
    const items = checkItems(u.account_id);
    const marks = u.store ? db.prepare('SELECT * FROM checklist_marks WHERE store_id = ? AND day >= ?').all(u.store.id, addDays(today(), -13)) : [];
    send(res, {
      title: 'Checklist de abertura e fechamento', user: u,
      body: views.checklistPage({
        day: checklistDay(items, marks.filter((m) => m.day === today())), history: u.store ? checklistHistory(checkItems(u.account_id, true), marks, today()) : [],
        hasItems: items.length > 0, hasStore: !!u.store, today: today(), canMark: !!u.perms.edit && !!u.store, canSetup: !!u.perms.approve,
        saved: CHECK_OK[req.query.ok] || null, error: req.query.erro ? 'Escreva o item, com até 120 letras.' : null,
      }),
    });
  });

  app.post('/checklist/itens', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const text = clean(req.body.text, 120);
    const moment = Object.keys(MOMENTS).includes(req.body.moment) ? req.body.moment : null;
    if (!text || !moment || checkItems(u.account_id).length >= 80) return res.redirect(303, '/checklist?erro=1');
    db.prepare('INSERT INTO checklist_items (account_id, moment, text, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(u.account_id, moment, text, u.name, stamp());
    activity(req, 'checklist_item', `${MOMENTS[moment]}: ${text}`);
    res.redirect(303, '/checklist?ok=item');
  });

  app.post('/checklist/sugestoes', needLogin, needApprove, (req, res) => {
    const u = req.user;
    if (checkItems(u.account_id).length) return res.redirect(303, '/checklist');
    const ins = db.prepare('INSERT INTO checklist_items (account_id, moment, text, created_by, created_at) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => { for (const [m, list] of Object.entries(CHECKLIST_SUGGESTIONS)) for (const t of list) ins.run(u.account_id, m, t, u.name, stamp()); })();
    activity(req, 'checklist_sugestoes', 'usou a lista sugerida');
    res.redirect(303, '/checklist?ok=sugestoes');
  });

  app.post('/checklist/itens/:iid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const it = db.prepare('SELECT * FROM checklist_items WHERE id = ? AND account_id = ? AND archived_at IS NULL').get(Number(req.params.iid), req.user.account_id);
    if (!it) return notFound(req, res);
    db.prepare('UPDATE checklist_items SET archived_at = ? WHERE id = ?').run(stamp(), it.id);
    activity(req, 'checklist_item_tirado', it.text);
    res.redirect(303, '/checklist?ok=arquivado');
  });

  // Marca os itens de um momento de hoje: o que veio marcado fica, o que veio desmarcado sai.
  app.post('/checklist/marcar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/checklist');
    const moment = Object.keys(MOMENTS).includes(req.body.moment) ? req.body.moment : null;
    if (!moment) return res.redirect(303, '/checklist');
    const items = checkItems(u.account_id).filter((i) => i.moment === moment);
    const raw = req.body.item == null ? [] : [].concat(req.body.item);
    const checked = new Set(raw.map(Number));
    const ins = db.prepare('INSERT OR IGNORE INTO checklist_marks (item_id, store_id, day, done_by) VALUES (?, ?, ?, ?)');
    const del = db.prepare('DELETE FROM checklist_marks WHERE item_id = ? AND store_id = ? AND day = ?');
    db.transaction(() => { for (const i of items) { if (checked.has(i.id)) ins.run(i.id, u.store.id, today(), u.name); else del.run(i.id, u.store.id, today()); } })();
    const done = items.filter((i) => checked.has(i.id)).length;
    activity(req, 'checklist_marcado', `${MOMENTS[moment]}: ${done} de ${items.length}`, u.store.id);
    res.redirect(303, '/checklist?ok=marcado');
  });

  // ---------- 4. Escala da equipe ----------

  const weekStart = (q) => (isDay(q) ? mondayOf(q) : mondayOf(today()));
  const shiftsOf = (storeId, from, to) => db.prepare('SELECT * FROM staff_shifts WHERE store_id = ? AND day BETWEEN ? AND ? ORDER BY day, id').all(storeId, from, to);
  const SHIFT_OK = { salvo: 'Turno anotado.', apagado: 'Turno apagado.', copiado: 'Semana anterior copiada.' };

  app.get('/escala', needLogin, (req, res) => {
    const u = req.user;
    const monday = weekStart(req.query.semana);
    const shifts = u.store ? shiftsOf(u.store.id, monday, addDays(monday, 6)) : [];
    const print = req.query.imprimir === '1';
    send(res, {
      title: 'Escala da equipe', user: u, bare: print,
      body: views.shiftsPage({
        plan: weekPlan(shifts, monday), monday, today: today(), print, shop: shopOf(u), hasStore: !!u.store, team: teamNames(u.account_id),
        canEdit: !!u.perms.edit && !!u.store, empty: !shifts.length,
        canCopy: !!u.perms.edit && !!u.store && !shifts.length && (u.store ? shiftsOf(u.store.id, addDays(monday, -7), addDays(monday, -1)).length > 0 : false),
        saved: SHIFT_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira o turno: o nome da pessoa, o dia, e a hora de entrar e de sair (como 7:00 e 15:20), ou marque folga.' : null,
      }),
    });
  });

  app.post('/escala', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/escala');
    const person = clean(req.body.person, 60);
    const day = String(req.body.day || '').trim();
    const off = req.body.off ? 1 : 0;
    const starts = off ? null : parseTime(req.body.starts);
    const ends = off ? null : parseTime(req.body.ends);
    const back = isDay(day) ? `&semana=${mondayOf(day)}` : '';
    if (!person || !isDay(day) || Math.abs(daysBetween(today(), day)) > 400 || (!off && (!starts || !ends || starts === ends))
      || db.prepare('SELECT COUNT(*) AS c FROM staff_shifts WHERE store_id = ? AND day = ?').get(u.store.id, day).c >= 60) return res.redirect(303, `/escala?erro=1${back}`);
    db.prepare('INSERT INTO staff_shifts (account_id, store_id, person, day, starts, ends, off, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store.id, person, day, starts, ends, off, clean(req.body.note, 80), u.name);
    activity(req, 'escala_turno', `${person}, ${brDay(day)}: ${off ? 'folga' : `${starts} às ${ends}`}`, u.store.id);
    res.redirect(303, `/escala?ok=salvo${back}`);
  });

  app.post('/escala/:sid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const s = storeRow(req.user, 'staff_shifts', req.params.sid);
    if (!s) return notFound(req, res);
    db.prepare('DELETE FROM staff_shifts WHERE id = ?').run(s.id);
    activity(req, 'escala_apagado', `${s.person}, ${brDay(s.day)}`, s.store_id);
    res.redirect(303, `/escala?ok=apagado&semana=${mondayOf(s.day)}`);
  });

  app.post('/escala/copiar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/escala');
    const monday = weekStart(req.body.semana);
    if (shiftsOf(u.store.id, monday, addDays(monday, 6)).length) return res.redirect(303, `/escala?semana=${monday}`);
    const prev = shiftsOf(u.store.id, addDays(monday, -7), addDays(monday, -1));
    const ins = db.prepare('INSERT INTO staff_shifts (account_id, store_id, person, day, starts, ends, off, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    db.transaction(() => { for (const s of prev) ins.run(u.account_id, u.store.id, s.person, addDays(s.day, 7), s.starts, s.ends, s.off, s.note, u.name); })();
    activity(req, 'escala_copiada', `semana de ${brDay(monday)}: ${prev.length} ${prev.length === 1 ? 'turno' : 'turnos'}`, u.store.id);
    res.redirect(303, `/escala?ok=copiado&semana=${monday}`);
  });

  // ---------- 5. Taxas das maquininhas ----------

  const machinesOf = (accountId) => db.prepare('SELECT * FROM card_machines WHERE account_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  const MACH_OK = { salva: 'Maquininha salva.', arquivada: 'Maquininha tirada da lista.' };
  const readVolumes = (q) => Object.fromEntries(Object.keys(CARD_TYPES).map((k) => [k, String(q[k] ?? '').trim() ? parseMoney(q[k]) : 0]));

  app.get('/maquininhas', needLogin, (req, res) => {
    const u = req.user;
    const machines = machinesOf(u.account_id);
    const volumes = readVolumes(req.query);
    const badVolume = Object.values(volumes).some((v) => v == null || v > 100000000000);
    const asked = Object.keys(CARD_TYPES).some((k) => String(req.query[k] ?? '').trim());
    const sale = String(req.query.venda ?? '').trim() ? parseMoney(req.query.venda) : null;
    send(res, {
      title: 'Taxas das maquininhas', user: u,
      body: views.machinesPage({
        machines, query: req.query, ranking: asked && !badVolume ? rankMachines(machines, volumes) : null,
        sale: sale > 0 ? machines.map((m) => ({ m, nets: Object.fromEntries(Object.keys(CARD_TYPES).map((k) => [k, saleNet(sale, m[`${k}_pct`])])) })) : null,
        saleCents: sale, canEdit: !!u.perms.approve, saved: MACH_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira a maquininha: o nome e as taxas como 1,99 (até 30%). Deixe em branco o tipo que ela não aceita.'
          : badVolume ? 'Escreva os valores do mês em reais, como 15.000 ou 15000,00.' : null,
      }),
    });
  });

  app.post('/maquininhas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 60);
    const pcts = Object.keys(CARD_TYPES).map((k) => parsePct(req.body[`${k}_pct`]));
    const rentRaw = String(req.body.monthly ?? '').trim();
    const rent = rentRaw ? parseMoney(rentRaw) : 0;
    const days = String(req.body.credit_days ?? '').trim() ? intIn(req.body.credit_days, 0, 365) : null;
    const old = req.body.id ? db.prepare('SELECT * FROM card_machines WHERE id = ? AND account_id = ? AND archived_at IS NULL').get(Number(req.body.id), u.account_id) : null;
    if (req.body.id && !old) return notFound(req, res);
    if (!name || pcts.some((p) => Number.isNaN(p)) || pcts.every((p) => p == null) || rent == null || rent > 10000000
      || (String(req.body.credit_days ?? '').trim() && days == null) || (!old && machinesOf(u.account_id).length >= 30)) return res.redirect(303, '/maquininhas?erro=1');
    if (old) {
      db.prepare(`UPDATE card_machines SET name = ?, debit_pct = ?, credit_pct = ?, installment_pct = ?, pix_pct = ?, monthly_cents = ?, credit_days = ?, note = ? WHERE id = ?`)
        .run(name, ...pcts, rent, days, clean(req.body.note, 120), old.id);
    } else {
      db.prepare(`INSERT INTO card_machines (account_id, name, debit_pct, credit_pct, installment_pct, pix_pct, monthly_cents, credit_days, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, name, ...pcts, rent, days, clean(req.body.note, 120), u.name);
    }
    activity(req, 'maquininha_salva', name);
    res.redirect(303, '/maquininhas?ok=salva');
  });

  app.post('/maquininhas/:mid(\\d+)/arquivar', needLogin, needApprove, (req, res) => {
    const m = db.prepare('SELECT * FROM card_machines WHERE id = ? AND account_id = ? AND archived_at IS NULL').get(Number(req.params.mid), req.user.account_id);
    if (!m) return notFound(req, res);
    db.prepare("UPDATE card_machines SET archived_at = datetime('now') WHERE id = ?").run(m.id);
    activity(req, 'maquininha_arquivada', m.name);
    res.redirect(303, '/maquininhas?ok=arquivada');
  });

  // ---------- 6. Consumo interno ----------

  const USE_OK = { salvo: 'Consumo anotado.', apagado: 'Consumo apagado.' };

  app.get('/consumo-interno', needLogin, (req, res) => {
    const u = req.user;
    const month = isMonth(req.query.mes) && req.query.mes <= thisMonth() ? req.query.mes : thisMonth();
    const rows = storeRows(u, 'internal_uses', 'used_on LIKE ?', [`${month}-%`], 'used_on DESC, id DESC');
    const prevRows = storeRows(u, 'internal_uses', 'used_on LIKE ?', [`${shiftMonth(month, -1)}-%`]);
    send(res, {
      title: 'Consumo interno', user: u,
      body: views.usesPage({
        report: useReport(rows, month, prevRows), rows, month, current: thisMonth(), products: activeProducts(u.account_id), today: today(),
        canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store, saved: USE_OK[req.query.ok] || null,
        error: req.query.erro ? 'Escolha ou escreva o produto, uma quantidade maior que zero e um dia deste mês ou do anterior, até hoje.' : null,
      }),
    });
  });

  app.post('/consumo-interno', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/consumo-interno');
    const p = productOf(u.account_id, req.body.product_id);
    const name = p ? p.name : clean(req.body.name, 80);
    const qty = parseQty(req.body.qty);
    const rawPrice = String(req.body.unit_price ?? '').trim();
    const price = rawPrice ? parseMoney(rawPrice) : (p ? lastCost(u.account_id)(p) : null);
    const day = String(req.body.used_on || '').trim() || today();
    const reason = Object.keys(USE_REASONS).includes(req.body.reason) ? req.body.reason : 'outro';
    if (!name || !qty || qty > 100000 || (rawPrice && price == null) || (price != null && price > 100000000) || !isDay(day) || day > today()
      || day < `${shiftMonth(thisMonth(), -1)}-01` || storeRows(u, 'internal_uses', 'used_on = ?', [day]).length >= 300) return res.redirect(303, '/consumo-interno?erro=1');
    db.prepare(`INSERT INTO internal_uses (account_id, store_id, product_id, name, unit, qty, unit_cents, reason, used_on, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, p ? p.id : null, name, p ? (Number(p.pack_qty) > 1 ? 'unidade' : p.unit) : clean(req.body.unit, 20) || 'unidade',
        qty, price, reason, day, clean(req.body.note, 120), u.name);
    activity(req, 'consumo_interno', `${name}: ${String(qty).replace('.', ',')} (${USE_REASONS[reason]})`, u.store.id);
    res.redirect(303, `/consumo-interno?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/consumo-interno/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'internal_uses', req.params.cid);
    if (!c) return notFound(req, res);
    db.prepare('DELETE FROM internal_uses WHERE id = ?').run(c.id);
    activity(req, 'consumo_interno_apagado', c.name, c.store_id);
    res.redirect(303, `/consumo-interno?ok=apagado&mes=${c.used_on.slice(0, 7)}`);
  });

  // ---------- 7. Empréstimos e financiamentos ----------

  const LOAN_OK = { salvo: 'Empréstimo anotado.', paga: 'Parcela marcada como paga.', desfeito: 'Último pagamento desfeito.', apagado: 'Empréstimo apagado.', lancado: 'Parcelas que faltam lançadas em Contas a pagar.' };

  app.get('/emprestimos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const loans = storeRows(u, 'loans').map((l) => ({ l, s: loanStatus(l, today()) }));
    const open = loans.filter((x) => !x.s.done).sort((a, b) => a.s.nextDue.localeCompare(b.s.nextDue));
    send(res, {
      title: 'Empréstimos e financiamentos', user: u,
      body: views.loansPage({
        open, done: loans.filter((x) => x.s.done), today: today(),
        totals: { remaining: open.reduce((t, x) => t + x.s.remaining, 0), monthly: open.reduce((t, x) => t + x.l.installment_cents, 0),
          payoff: open.reduce((t, x) => t + (x.s.payoff || 0), 0), overdue: open.filter((x) => x.s.overdue).length },
        saved: LOAN_OK[req.query.ok] || null,
        error: { 1: 'Confira: quem emprestou, o valor recebido e o da parcela maiores que zero, de 1 a 480 parcelas, e o vencimento da primeira. A soma das parcelas não pode ser menor que o valor recebido.',
          lancar: 'Escolha a loja para lançar as contas.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/emprestimos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const lender = clean(req.body.lender, 80);
    const principal = parseMoney(req.body.principal);
    const pmt = parseMoney(req.body.installment);
    const n = intIn(req.body.installments, 1, 480);
    const first = String(req.body.first_due || '').trim();
    const paidRaw = String(req.body.paid_count ?? '').trim();
    const paid = paidRaw ? intIn(paidRaw, 0, 480) : 0;
    const kind = Object.keys(LOAN_KINDS).includes(req.body.kind) ? req.body.kind : 'emprestimo';
    if (!lender || !(principal > 0) || !(pmt > 0) || principal > 100000000000 || pmt > 10000000000 || !n || !isDay(first)
      || Math.abs(daysBetween(today(), first)) > 3660 || paid == null || paid > n || pmt * n < principal
      || storeRows(u, 'loans').length >= 100) return res.redirect(303, '/emprestimos?erro=1');
    db.prepare(`INSERT INTO loans (account_id, store_id, lender, kind, principal_cents, installment_cents, installments, first_due, paid_count, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store ? u.store.id : null, lender, kind, principal, pmt, n, first, paid, clean(req.body.note, 160), u.name);
    activity(req, 'emprestimo_anotado', `${lender}: ${R(principal)} em ${n}x de ${R(pmt)}`, u.store ? u.store.id : null);
    res.redirect(303, '/emprestimos?ok=salvo');
  });

  app.post('/emprestimos/:lid(\\d+)/pagar', needLogin, needApprove, (req, res) => {
    const l = storeRow(req.user, 'loans', req.params.lid);
    if (!l) return notFound(req, res);
    const undo = req.body.desfazer === '1';
    if (undo ? l.paid_count <= 0 : l.paid_count >= l.installments) return res.redirect(303, '/emprestimos');
    db.prepare('UPDATE loans SET paid_count = paid_count + ? WHERE id = ?').run(undo ? -1 : 1, l.id);
    activity(req, undo ? 'emprestimo_desfeito' : 'emprestimo_parcela', `${l.lender}: parcela ${undo ? l.paid_count : l.paid_count + 1} de ${l.installments}`, l.store_id);
    res.redirect(303, `/emprestimos?ok=${undo ? 'desfeito' : 'paga'}`);
  });

  // Lança em Contas a pagar as parcelas que faltam e dá o empréstimo por acompanhado lá (as parcelas passam a ser pagas em Contas).
  app.post('/emprestimos/:lid(\\d+)/lancar', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const l = storeRow(u, 'loans', req.params.lid);
    if (!l) return notFound(req, res);
    const storeId = l.store_id || (u.store ? u.store.id : null);
    if (!storeId) return res.redirect(303, '/emprestimos?erro=lancar');
    if (l.paid_count >= l.installments) return res.redirect(303, '/emprestimos');
    const ins = db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, installment, installments, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const n = l.installments - l.paid_count;
    db.transaction(() => {
      for (let k = l.paid_count; k < l.installments; k++) {
        ins.run(u.account_id, storeId, l.lender, `${LOAN_KINDS[l.kind]}: parcela ${k + 1} de ${l.installments}`.slice(0, 120), addMonthsDay(l.first_due, k),
          l.installment_cents, k + 1, l.installments, 'Lançada da tela de empréstimos');
      }
      db.prepare('UPDATE loans SET paid_count = installments WHERE id = ?').run(l.id);
    })();
    activity(req, 'emprestimo_lancado', `${l.lender}: ${n} ${n === 1 ? 'parcela' : 'parcelas'} em Contas a pagar`, storeId);
    res.redirect(303, '/emprestimos?ok=lancado');
  });

  app.post('/emprestimos/:lid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const l = storeRow(req.user, 'loans', req.params.lid);
    if (!l) return notFound(req, res);
    db.prepare('DELETE FROM loans WHERE id = ?').run(l.id);
    activity(req, 'emprestimo_apagado', l.lender, l.store_id);
    res.redirect(303, '/emprestimos?ok=apagado');
  });

  // ---------- 8. Meta de vendas ----------

  app.get('/meta-vendas', needLogin, (req, res) => {
    const u = req.user;
    const month = isMonth(req.query.mes) && req.query.mes <= shiftMonth(thisMonth(), 1) ? req.query.mes : thisMonth();
    const store = u.store;
    const goalOf = (m) => (store ? (db.prepare('SELECT goal_cents FROM sales_goals WHERE store_id = ? AND month = ?').get(store.id, m) || {}).goal_cents || null : null);
    const salesOf = (m) => (store ? db.prepare('SELECT day, amount_cents FROM daily_sales WHERE store_id = ? AND day LIKE ? ORDER BY day').all(store.id, `${m}-%`) : []);
    const sales = salesOf(month);
    const past = [1, 2, 3, 4, 5, 6].map((k) => shiftMonth(month, -k)).map((m) => {
      const s = salesOf(m);
      return { month: m, goal: goalOf(m), sold: s.reduce((t, x) => t + x.amount_cents, 0), days: s.length };
    });
    send(res, {
      title: 'Meta de vendas', user: u,
      body: views.goalPage({
        month, current: thisMonth(), hasStore: !!store, sales, progress: goalProgress({ goal: goalOf(month), sales, month, today: today() }), past,
        canSet: !!u.perms.approve && !!store, saved: req.query.ok === 'salva' ? 'Meta salva.' : req.query.ok === 'tirada' ? 'Meta tirada.' : null,
        error: req.query.erro ? 'Escreva a meta do mês em reais, maior que zero.' : null,
      }),
    });
  });

  app.post('/meta-vendas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/meta-vendas');
    const month = isMonth(req.body.month) && req.body.month <= shiftMonth(thisMonth(), 1) && req.body.month >= shiftMonth(thisMonth(), -12) ? req.body.month : null;
    if (!month) return res.redirect(303, '/meta-vendas');
    if (req.body.tirar === '1') {
      db.prepare('DELETE FROM sales_goals WHERE store_id = ? AND month = ?').run(u.store.id, month);
      activity(req, 'meta_vendas_tirada', month, u.store.id);
      return res.redirect(303, `/meta-vendas?ok=tirada&mes=${month}`);
    }
    const goal = parseMoney(req.body.goal);
    if (!(goal > 0) || goal > 100000000000) return res.redirect(303, `/meta-vendas?erro=1&mes=${month}`);
    db.prepare(`INSERT INTO sales_goals (account_id, store_id, month, goal_cents, created_by) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (store_id, month) DO UPDATE SET goal_cents = excluded.goal_cents, created_by = excluded.created_by`).run(u.account_id, u.store.id, month, goal, u.name);
    activity(req, 'meta_vendas', `${month}: ${R(goal)}`, u.store.id);
    res.redirect(303, `/meta-vendas?ok=salva&mes=${month}`);
  });

  // ---------- 9. Retiradas do dono ----------

  const DRAW_OK = { salva: 'Retirada anotada.', apagada: 'Retirada apagada.', teto: 'Teto mensal salvo.', sem_teto: 'Teto mensal tirado.' };
  const drawLimit = (accountId) => (db.prepare('SELECT limit_cents FROM owner_draw_limits WHERE account_id = ?').get(accountId) || {}).limit_cents || null;

  app.get('/retiradas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = thisMonth();
    const since = `${shiftMonth(month, -11)}-01`;
    const rows = db.prepare('SELECT * FROM owner_draws WHERE account_id = ? AND drawn_on >= ? ORDER BY drawn_on DESC, id DESC').all(u.account_id, since);
    const months = drawMonths(rows, month);
    const salesOf = (m) => db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS c, COUNT(*) AS n FROM daily_sales WHERE account_id = ? AND day LIKE ?').get(u.account_id, `${m}-%`);
    send(res, {
      title: 'Retiradas do dono', user: u,
      body: views.drawsPage({
        months: months.map((m) => ({ ...m, sales: salesOf(m.month) })), rows: rows.filter((r) => r.drawn_on >= `${shiftMonth(month, -2)}-01`),
        limit: drawLimit(u.account_id), month, today: today(), saved: DRAW_OK[req.query.ok] || null,
        error: { 1: 'Confira: o valor maior que zero e um dia deste ano, até hoje.', teto: 'Escreva o teto do mês em reais, ou deixe em branco para tirar.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/retiradas', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const amount = parseMoney(req.body.amount);
    const day = String(req.body.drawn_on || '').trim() || today();
    const kind = Object.keys(DRAW_KINDS).includes(req.body.kind) ? req.body.kind : 'retirada';
    if (!(amount > 0) || amount > 10000000000 || !isDay(day) || day > today() || day < addDays(today(), -366)) return res.redirect(303, '/retiradas?erro=1');
    db.prepare('INSERT INTO owner_draws (account_id, kind, drawn_on, amount_cents, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u.account_id, kind, day, amount, clean(req.body.note, 120), u.name);
    activity(req, 'retirada_anotada', `${DRAW_KINDS[kind]}: ${R(amount)}`);
    res.redirect(303, '/retiradas?ok=salva');
  });

  app.post('/retiradas/teto', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const raw = String(req.body.limit ?? '').trim();
    if (!raw) {
      db.prepare('DELETE FROM owner_draw_limits WHERE account_id = ?').run(u.account_id);
      activity(req, 'retirada_teto', 'sem teto');
      return res.redirect(303, '/retiradas?ok=sem_teto');
    }
    const v = parseMoney(raw);
    if (!(v > 0) || v > 10000000000) return res.redirect(303, '/retiradas?erro=teto');
    db.prepare('INSERT INTO owner_draw_limits (account_id, limit_cents) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET limit_cents = excluded.limit_cents').run(u.account_id, v);
    activity(req, 'retirada_teto', R(v));
    res.redirect(303, '/retiradas?ok=teto');
  });

  app.post('/retiradas/:did(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const d = db.prepare('SELECT * FROM owner_draws WHERE id = ? AND account_id = ?').get(Number(req.params.did), req.user.account_id);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM owner_draws WHERE id = ?').run(d.id);
    activity(req, 'retirada_apagada', R(d.amount_cents));
    res.redirect(303, '/retiradas?ok=apagada');
  });

  // ---------- 10. Rateio de despesas entre lojas ----------

  const SPLIT_OK = { porcentagens: 'Porcentagens salvas.', salvo: 'Despesa rateada.', lancado: 'Despesa rateada e lançada em Contas a pagar, uma conta para cada loja.', apagado: 'Rateio apagado.' };
  const pctMap = (accountId) => new Map(db.prepare('SELECT store_id, pct FROM split_shares WHERE account_id = ?').all(accountId).map((x) => [x.store_id, x.pct]));
  const salesMap = (accountId, month) => new Map(db.prepare('SELECT store_id, SUM(amount_cents) AS c FROM daily_sales WHERE account_id = ? AND day LIKE ? GROUP BY store_id')
    .all(accountId, `${month}-%`).map((x) => [x.store_id, x.c]));

  app.get('/rateio', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const stores = u.allStores;
    const since = `${shiftMonth(thisMonth(), -5)}-01`;
    const expenses = db.prepare('SELECT * FROM shared_expenses WHERE account_id = ? AND spent_on >= ? ORDER BY spent_on DESC, id DESC').all(u.account_id, since);
    const pcts = pctMap(u.account_id);
    const sales = salesMap(u.account_id, shiftMonth(thisMonth(), -1));
    send(res, {
      title: 'Rateio de despesas entre lojas', user: u,
      body: views.splitPage({
        stores, pcts, pctSum: stores.reduce((t, s) => t + (Number(pcts.get(s.id)) || 0), 0), sales,
        preview: Object.fromEntries(Object.keys(SPLIT_METHODS).map((m) => [m, !!splitWeights(m, stores, pcts, sales)])),
        expenses: expenses.map((e) => ({ ...e, parts: JSON.parse(e.shares || '[]') })), totals: splitTotals(expenses.filter((e) => e.spent_on.slice(0, 7) === thisMonth()), stores),
        canUse: stores.length > 1 && !u.restrict_store_id, today: today(), saved: SPLIT_OK[req.query.ok] || null,
        error: { 1: 'Confira: a descrição, o valor maior que zero, o dia e um jeito de dividir que tenha dados (porcentagens salvas ou vendas do mês anterior).',
          pct: 'As porcentagens têm que ser números de 0 a 100 e somar 100.', venc: 'Escolha um vencimento de hoje até um ano para as contas.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/rateio/porcentagens', needLogin, needApprove, (req, res) => {
    const u = req.user;
    if (u.allStores.length < 2 || u.restrict_store_id) return res.redirect(303, '/rateio');
    const vals = u.allStores.map((s) => ({ s, v: String(req.body[`pct_${s.id}`] ?? '').trim() ? parsePct(req.body[`pct_${s.id}`], 100) : 0 }));
    if (vals.some((x) => x.v == null || Number.isNaN(x.v)) || Math.abs(vals.reduce((t, x) => t + x.v, 0) - 100) > 0.01) return res.redirect(303, '/rateio?erro=pct');
    const up = db.prepare('INSERT INTO split_shares (account_id, store_id, pct) VALUES (?, ?, ?) ON CONFLICT (account_id, store_id) DO UPDATE SET pct = excluded.pct');
    db.transaction(() => { for (const x of vals) up.run(u.account_id, x.s.id, x.v); })();
    activity(req, 'rateio_porcentagens', vals.map((x) => `${x.s.name} ${String(x.v).replace('.', ',')}%`).join(', '));
    res.redirect(303, '/rateio?ok=porcentagens');
  });

  app.post('/rateio', needLogin, needApprove, (req, res) => {
    const u = req.user;
    if (u.allStores.length < 2 || u.restrict_store_id) return res.redirect(303, '/rateio');
    const description = clean(req.body.description, 100);
    const amount = parseMoney(req.body.amount);
    const day = String(req.body.spent_on || '').trim() || today();
    const method = Object.keys(SPLIT_METHODS).includes(req.body.method) ? req.body.method : null;
    const launch = !!req.body.launch;
    const due = String(req.body.due_on || '').trim() || today();
    const weights = method ? splitWeights(method, u.allStores, pctMap(u.account_id), salesMap(u.account_id, shiftMonth(thisMonth(), -1))) : null;
    if (!description || !(amount > 0) || amount > 10000000000 || !isDay(day) || Math.abs(daysBetween(today(), day)) > 366 || !weights) return res.redirect(303, '/rateio?erro=1');
    if (launch && (!isDay(due) || due < today() || due > addDays(today(), 366))) return res.redirect(303, '/rateio?erro=venc');
    const parts = splitByWeights(amount, weights);
    db.transaction(() => {
      db.prepare('INSERT INTO shared_expenses (account_id, description, amount_cents, spent_on, method, shares, launched, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(u.account_id, description, amount, day, method, JSON.stringify(parts), launch ? 1 : 0, u.name);
      if (launch) {
        const ins = db.prepare('INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const p of parts) if (p.cents > 0) ins.run(u.account_id, p.store_id, '', `Rateio: ${description}`.slice(0, 120), due, p.cents, `${String(p.pct).replace('.', ',')}% de ${R(amount)}`);
      }
    })();
    activity(req, 'rateio_despesa', `${description}: ${R(amount)}${launch ? ', lançada em Contas a pagar' : ''}`);
    res.redirect(303, `/rateio?ok=${launch ? 'lancado' : 'salvo'}`);
  });

  app.post('/rateio/:eid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const e = db.prepare('SELECT * FROM shared_expenses WHERE id = ? AND account_id = ?').get(Number(req.params.eid), req.user.account_id);
    if (!e) return notFound(req, res);
    db.prepare('DELETE FROM shared_expenses WHERE id = ?').run(e.id);
    activity(req, 'rateio_apagado', `${e.description}${e.launched ? ' (as contas lançadas continuam em Contas a pagar)' : ''}`);
    res.redirect(303, '/rateio?ok=apagado');
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const units = u.store ? unitsOf(u, u.store.id) : [];
    const readToday = units.length ? db.prepare(`SELECT DISTINCT unit_id FROM cold_readings WHERE unit_id IN (${inList(units)}) AND day = ?`)
      .all(...units.map((x) => x.id), today()).length : 0;
    const loans = u.perms.approve ? storeRows(u, 'loans').map((l) => loanStatus(l, today())) : [];
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Geladeiras e freezers sem temperatura anotada hoje', href: '/temperaturas', n: units.length - readToday },
      { label: 'Parcelas de empréstimo vencidas sem marcar como pagas', href: '/emprestimos', n: loans.reduce((t, s) => t + s.overdue, 0) },
    ];
  };

  return { todayLinks };
}

module.exports = { registerBastidores };
