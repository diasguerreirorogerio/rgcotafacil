'use strict';

// Décima nona rodada: conciliação das maquininhas, fotos e comprovantes, avisos no celular, catálogo para clientes,
// lote e recall, reciclagem e descarte, cheques recebidos de clientes, resultado do mês, conexão com o sistema da loja
// (API) e menu sob medida com primeiros passos.
// Nada aqui manda mensagem a fornecedor nem a cliente: o catálogo só monta o texto que o próprio cliente manda à loja,
// e os avisos no celular vão só para quem ligou no próprio aparelho.

const crypto = require('crypto');
const {
  CARD_KINDS, DEFAULT_DAYS, cardExpected, cardStatus, cardSummary,
  PHOTO_KINDS, PHOTO_MIMES, parsePhoto,
  parseSubscription, generateVapid, vapidPublic, vapidAuth, encryptPush, PUSH_KINDS,
  parseCart, catalogOrderText,
  normLot, RECALL_SOURCES, RECALL_ACTIONS, recallMatches,
  MATERIALS, recyclingReport,
  RCHEQUE_STATUS, RETURN_REASONS, chequeBuckets,
  monthResult,
  API_SCOPES, newApiToken, hashToken, parseApiSales, parseApiItems, rateWindow,
  HIDEABLE_NAV, cleanMenu, guideProgress,
} = require('./core/hub');
const { SCREENS } = require('./core/screens');
const { seal, open } = require('./core/secret');
const { perms } = require('./core/roles');
const { historyRows } = require('./history');
const { byMonth } = require('./core/reports');
const { parseMoney, parseQty, formatBRL: R } = require('./core/money');
const { spDay, spParts, shiftMonth, spMonthRange } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const { waLink, normalizePhoneBR } = require('./core/whatsapp');
const views = require('./views/central');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const intIn = (v, min, max) => { const s = String(v ?? '').trim(); if (!/^\d{1,7}$/.test(s)) return null; const n = Number(s); return n >= min && n <= max ? n : null; };
const pick = (map, v, fallback) => (Object.prototype.hasOwnProperty.call(map, v) ? v : fallback);
const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const MAX_PHOTOS = 5000;

function registerCentral(app, ctx) {
  const { db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, secretKey } = ctx;
  const today = () => spDay(cfg.now());
  const thisMonth = () => today().slice(0, 7);
  const nowSql = () => cfg.now().toISOString().slice(0, 19).replace('T', ' ');
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras faz isso.'));
  const needOwner = (req, res, next) => (req.user.perms.owner ? next() : forbidden(req, res, 'Só o dono da conta faz isso.'));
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
  const suppliersOf = (accountId) => db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  const productsOf = (accountId) => db.prepare(`SELECT id, name, unit, category, barcode, sale_cents FROM products
    WHERE account_id = ? AND inactive_at IS NULL ORDER BY name COLLATE NOCASE`).all(accountId);

  // ---------- 1. Conciliação das maquininhas ----------

  const machinesOf = (accountId) => db.prepare('SELECT * FROM card_machines WHERE account_id = ? AND archived_at IS NULL ORDER BY name COLLATE NOCASE').all(accountId);
  // A venda guarda a taxa e o prazo do dia em que foi anotada: mudar a maquininha depois não muda o que já foi lançado.
  const withStatus = (s) => {
    const e = cardExpected(s, { debit_pct: s.fee_pct, credit_pct: s.fee_pct, installment_pct: s.fee_pct, pix_pct: s.fee_pct, debit_days: s.days, credit_days: s.days, pix_days: s.days });
    const expected = { ...e, net_cents: s.net_cents, last_on: s.last_on };
    return { ...s, expected, status: cardStatus(s, expected, today()) };
  };
  const CARD_OK = { salvo: 'Venda no cartão anotada.', caiu: 'Depósito anotado.', desfeito: 'Depósito desfeito: a venda voltou para “a cair”.', apagado: 'Venda apagada.', prazos: 'Prazos das maquininhas salvos.' };

  app.get('/conciliacao', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'card_sales', 'sold_on LIKE ?', [`${month}-%`], 'sold_on DESC, id DESC').map(withStatus);
    // Vendas de meses anteriores que ainda não caíram também aparecem (são as que mais importam).
    const pending = storeRows(u, 'card_sales', 'received_cents IS NULL AND sold_on < ?', [`${month}-01`], 'last_on, id').map(withStatus);
    send(res, {
      title: 'Conciliação das maquininhas', user: u,
      body: views.cardPage({
        month, current: thisMonth(), today: today(), rows, pending, summary: cardSummary([...rows, ...pending], today()),
        machines: machinesOf(u.account_id), canEdit: !!u.perms.edit && !!u.store, canApprove: !!u.perms.approve, hasStore: !!u.store,
        saved: okMsg(CARD_OK, req.query.ok), error: req.query.erro || null,
      }),
    });
  });

  app.post('/conciliacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/conciliacao');
    const m = db.prepare('SELECT * FROM card_machines WHERE id = ? AND account_id = ? AND archived_at IS NULL').get(Number(req.body.machine_id), u.account_id);
    const kind = pick(CARD_KINDS, req.body.kind, null);
    const gross = parseMoney(req.body.gross);
    const day = dayIn(req.body.sold_on, 400);
    const n = kind === 'parcelado' ? intIn(req.body.installments, 2, 18) : 1;
    if (!m || !kind || !(gross > 0) || !day || !n) return res.redirect(303, '/conciliacao?erro=venda');
    const e = cardExpected({ kind, gross_cents: gross, installments: n, sold_on: day }, m);
    const daysField = kind === 'pix' ? m.pix_days : kind === 'debito' ? m.debit_days : m.credit_days;
    const days = daysField == null ? DEFAULT_DAYS[kind] : daysField;
    db.prepare(`INSERT INTO card_sales (account_id, store_id, machine_id, machine_name, sold_on, kind, gross_cents, installments, fee_pct, days, net_cents,
      last_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, m.id, m.name, day, kind, gross, n, e.pct, days, e.net_cents, e.last_on, clean(req.body.note, 120), u.name);
    activity(req, 'cartao_venda', `${m.name}, ${CARD_KINDS[kind]}, ${R(gross)}`, u.store.id);
    res.redirect(303, `/conciliacao?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/conciliacao/:sid(\\d+)/caiu', needLogin, needEdit, (req, res) => {
    const s = storeRow(req.user, 'card_sales', req.params.sid);
    if (!s) return notFound(req, res);
    const raw = String(req.body.received ?? '').trim();
    const cents = raw === '' ? s.net_cents : parseMoney(raw);
    const day = dayIn(req.body.received_on, 400);
    if (cents == null || cents < 0 || !day || day < s.sold_on) return res.redirect(303, '/conciliacao?erro=caiu');
    db.prepare('UPDATE card_sales SET received_cents = ?, received_on = ?, received_by = ? WHERE id = ?').run(cents, day, req.user.name, s.id);
    activity(req, 'cartao_caiu', `${s.machine_name}: ${R(cents)} de ${R(s.net_cents)}`, s.store_id);
    res.redirect(303, `/conciliacao?ok=caiu&mes=${s.sold_on.slice(0, 7)}`);
  });

  app.post('/conciliacao/:sid(\\d+)/desfazer', needLogin, needEdit, (req, res) => {
    const s = storeRow(req.user, 'card_sales', req.params.sid);
    if (!s) return notFound(req, res);
    db.prepare("UPDATE card_sales SET received_cents = NULL, received_on = NULL, received_by = '' WHERE id = ?").run(s.id);
    activity(req, 'cartao_desfeito', s.machine_name, s.store_id);
    res.redirect(303, `/conciliacao?ok=desfeito&mes=${s.sold_on.slice(0, 7)}`);
  });

  app.post('/conciliacao/:sid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const s = storeRow(req.user, 'card_sales', req.params.sid);
    if (!s) return notFound(req, res);
    db.prepare('DELETE FROM card_sales WHERE id = ?').run(s.id);
    activity(req, 'cartao_apagada', `${s.machine_name}, ${R(s.gross_cents)}`, s.store_id);
    res.redirect(303, `/conciliacao?ok=apagado&mes=${s.sold_on.slice(0, 7)}`);
  });

  app.post('/conciliacao/prazos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const body = (k) => (req.body[k] && typeof req.body[k] === 'object' ? req.body[k] : {});
    const deb = body('debit_days'); const cre = body('credit_days'); const pix = body('pix_days');
    const read = (v) => { const s = String(v ?? '').trim(); return s === '' ? null : intIn(s, 0, 120); };
    let bad = false;
    db.transaction(() => {
      for (const m of machinesOf(u.account_id)) {
        const k = `m${m.id}`;
        if (!(k in deb) && !(k in cre) && !(k in pix)) continue;
        const vals = [read(deb[k]), read(cre[k]), read(pix[k])];
        if ([deb[k], cre[k], pix[k]].some((raw, i) => String(raw ?? '').trim() !== '' && vals[i] == null)) { bad = true; continue; }
        db.prepare('UPDATE card_machines SET debit_days = ?, credit_days = ?, pix_days = ? WHERE id = ?').run(vals[0], vals[1], vals[2], m.id);
      }
    })();
    activity(req, 'cartao_prazos', '');
    res.redirect(303, bad ? '/conciliacao?erro=prazos' : '/conciliacao?ok=prazos');
  });

  // ---------- 2. Fotos e comprovantes ----------

  // Para cada tipo: os itens recentes da conta que podem receber foto, e a conferência de que um item é da conta.
  const refSources = {
    conta: {
      list: (u) => (u.storeIds.length ? db.prepare(`SELECT id, supplier_name || ' · ' || description || ' · vence ' || due_on AS label FROM payables
        WHERE account_id = ? AND ${storeClause(u)} ORDER BY id DESC LIMIT 80`).all(u.account_id, ...u.storeIds) : []),
      own: (u, id) => storeRow(u, 'payables', id),
      href: (id) => `/contas/${id}`,
    },
    problema: {
      list: (u) => storeRows(u, 'delivery_issues', '1', [], 'id DESC LIMIT 80').map((d) => ({ id: d.id, label: `${d.item_name} · ${d.kind} · ${d.created_at.slice(0, 10)}` })),
      own: (u, id) => storeRow(u, 'delivery_issues', id),
      href: () => '/ocorrencias',
    },
    reclamacao: {
      list: (u) => storeRows(u, 'customer_complaints', '1', [], 'id DESC LIMIT 80').map((c) => ({ id: c.id, label: `${c.customer || 'Cliente'} · ${c.name}`.slice(0, 120) })),
      own: (u, id) => storeRow(u, 'customer_complaints', id),
      href: () => '/reclamacoes',
    },
    documento: {
      list: (u) => storeRows(u, 'store_docs', '1', [], 'id DESC LIMIT 80').map((d) => ({ id: d.id, label: `${d.name} · vence ${d.expires_on}` })),
      own: (u, id) => storeRow(u, 'store_docs', id),
      href: () => '/documentos-loja',
    },
    recebimento: {
      list: (u) => db.prepare(`SELECT o.id, COALESCE(s.name, 'Fornecedor') || ' · ' || q.title || ' · ' || substr(o.sent_at, 1, 10) AS label FROM orders o
        JOIN quotes q ON q.id = o.quote_id LEFT JOIN suppliers s ON s.id = o.supplier_id
        WHERE q.user_id = ? AND q.store_id IN (${inList(u.storeIds)}) ORDER BY o.id DESC LIMIT 80`).all(u.account_id, ...u.storeIds),
      own: (u, id) => db.prepare(`SELECT o.id FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE o.id = ? AND q.user_id = ? AND q.store_id IN (${inList(u.storeIds)})`)
        .get(Number(id), u.account_id, ...u.storeIds),
      href: () => '/entregas',
    },
    outro: { list: () => [], own: () => null, href: () => null },
  };
  const photoMeta = 'id, account_id, store_id, kind, ref_id, caption, mime, size, created_by, created_at';
  const photoOf = (u, id) => (u.storeIds.length ? db.prepare(`SELECT ${photoMeta} FROM attachments WHERE id = ? AND account_id = ? AND ${storeClause(u)}`)
    .get(Number(id), u.account_id, ...u.storeIds) : null);
  const PHOTO_OK = { salvo: 'Arquivo guardado.', apagado: 'Arquivo apagado.' };
  const PHOTO_ERR = {
    vazio: 'Escolha a foto ou o PDF antes de guardar.', grande: 'O arquivo passou de 1,5 MB. Tire a foto de novo ou mande um PDF menor.',
    tipo: 'Só dá para guardar foto (JPG, PNG ou WebP) ou PDF.', item: 'Escolha a que conta, problema, reclamação, documento ou recebimento a foto pertence.',
    cheio: 'A conta já tem muitos arquivos guardados. Apague os antigos que não servem mais.',
  };

  app.get('/fotos', needLogin, (req, res) => {
    const u = req.user;
    const kind = pick(PHOTO_KINDS, req.query.tipo, '');
    const ref = kind && kind !== 'outro' && req.query.ref ? intIn(req.query.ref, 1, 1e9) : null;
    const where = ['1'];
    const args = [];
    if (kind) { where.push('kind = ?'); args.push(kind); }
    if (ref) { where.push('ref_id = ?'); args.push(ref); }
    const rows = u.storeIds.length ? db.prepare(`SELECT ${photoMeta} FROM attachments WHERE account_id = ? AND ${storeClause(u)} AND ${where.join(' AND ')}
      ORDER BY id DESC LIMIT 120`).all(u.account_id, ...u.storeIds, ...args) : [];
    const labels = new Map();
    for (const k of Object.keys(refSources)) for (const x of refSources[k].list(u)) labels.set(`${k}:${x.id}`, x.label);
    send(res, {
      title: 'Fotos e comprovantes', user: u,
      body: views.photosPage({
        rows: rows.map((p) => ({ ...p, refLabel: p.ref_id ? labels.get(`${p.kind}:${p.ref_id}`) || `nº ${p.ref_id}` : '', refHref: p.ref_id ? refSources[p.kind].href(p.ref_id) : null })),
        kind, ref, sources: Object.fromEntries(Object.keys(refSources).map((k) => [k, refSources[k].list(u)])),
        canEdit: !!u.perms.edit && !!u.store, hasStore: !!u.store, canApprove: !!u.perms.approve, me: u.name,
        saved: okMsg(PHOTO_OK, req.query.ok), error: PHOTO_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/fotos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/fotos');
    const kind = pick(PHOTO_KINDS, req.body.kind, null);
    if (!kind) return res.redirect(303, '/fotos?erro=item');
    let refId = null;
    if (kind !== 'outro') {
      refId = intIn(req.body[`ref_${kind}`] ?? req.body.ref_id, 1, 1e9);
      if (!refId || !refSources[kind].own(u, refId)) return res.redirect(303, '/fotos?erro=item');
    }
    const p = parsePhoto(req.body.photo);
    if (p.error) return res.redirect(303, `/fotos?erro=${p.error}`);
    if (db.prepare('SELECT COUNT(*) AS c FROM attachments WHERE account_id = ?').get(u.account_id).c >= MAX_PHOTOS) return res.redirect(303, '/fotos?erro=cheio');
    db.prepare(`INSERT INTO attachments (account_id, store_id, kind, ref_id, caption, mime, size, data, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, u.store.id, kind, refId, clean(req.body.caption, 140), p.mime, p.buf.length, p.buf, u.name);
    activity(req, 'foto_guardada', `${PHOTO_KINDS[kind]}${refId ? ` nº ${refId}` : ''}`, u.store.id);
    res.redirect(303, `/fotos?ok=salvo&tipo=${kind}${refId ? `&ref=${refId}` : ''}`);
  });

  app.get('/fotos/:fid(\\d+)/arquivo', needLogin, (req, res) => {
    const p = photoOf(req.user, req.params.fid);
    if (!p) return notFound(req, res);
    const row = db.prepare('SELECT data FROM attachments WHERE id = ?').get(p.id);
    res.set({
      'Content-Type': p.mime, 'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': `${p.mime === 'application/pdf' && req.query.baixar ? 'attachment' : 'inline'}; filename="cota-facil-${p.kind}-${p.id}.${PHOTO_MIMES[p.mime]}"`,
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    });
    res.send(row.data);
  });

  app.post('/fotos/:fid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = photoOf(u, req.params.fid);
    if (!p) return notFound(req, res);
    if (!u.perms.approve && p.created_by !== u.name) return forbidden(req, res, 'Só quem guardou o arquivo, o dono da conta ou quem aprova compras apaga.');
    db.prepare('DELETE FROM attachments WHERE id = ?').run(p.id);
    activity(req, 'foto_apagada', `${PHOTO_KINDS[p.kind]}${p.ref_id ? ` nº ${p.ref_id}` : ''}`, p.store_id);
    res.redirect(303, '/fotos?ok=apagado');
  });

  const photoCount = (accountId, kind, refId) => db.prepare('SELECT COUNT(*) AS c FROM attachments WHERE account_id = ? AND kind = ? AND ref_id = ?').get(accountId, kind, refId).c;

  // ---------- 3. Avisos no celular ----------

  const vapidKeys = () => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'push_vapid'").get();
    if (row) { try { return open(row.value, secretKey); } catch { /* chave nova abaixo */ } }
    const keys = generateVapid();
    db.prepare("INSERT INTO settings (key, value) VALUES ('push_vapid', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')")
      .run(seal(keys, secretKey));
    return keys;
  };
  const pushSubject = () => (cfg.publicUrl ? cfg.publicUrl : cfg.adminEmails && cfg.adminEmails[0] ? `mailto:${cfg.adminEmails[0]}` : 'https://localhost');
  const transport = ctx.pushTransport || (async ({ endpoint, headers, body }) => {
    const r = await fetch(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
    return { status: r.status };
  });

  /** Manda o aviso para os aparelhos da pessoa que querem esse tipo. ref evita mandar o mesmo aviso duas vezes. */
  const pushTo = async (userId, kind, msg, ref) => {
    const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId).filter((s) => s.kinds.split(',').includes(kind) || kind === 'teste');
    if (!subs.length) return 0;
    if (ref && !db.prepare('INSERT OR IGNORE INTO push_log (user_id, kind, ref) VALUES (?, ?, ?)').run(userId, kind, ref).changes) return 0;
    const keys = vapidKeys();
    const payload = JSON.stringify({ title: msg.title.slice(0, 80), body: msg.body.slice(0, 200), url: msg.url && msg.url.startsWith('/') ? msg.url : '/hoje' });
    let sent = 0;
    for (const s of subs) {
      try {
        const body = encryptPush(s, payload);
        const r = await transport({
          endpoint: s.endpoint, body,
          headers: {
            Authorization: vapidAuth(s.endpoint, keys, pushSubject(), Math.floor(cfg.now().getTime() / 1000)),
            TTL: '86400', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Urgency: 'normal',
          },
        });
        if (r.status === 404 || r.status === 410) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
        else if (r.status >= 200 && r.status < 300) { db.prepare('UPDATE push_subscriptions SET fail_count = 0, last_ok_at = ? WHERE id = ?').run(nowSql(), s.id); sent++; }
        else failed(s);
      } catch (err) { console.error('Aviso no celular não enviado:', err.message); failed(s); }
    }
    return sent;
  };
  const failed = (s) => {
    db.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').run(s.id);
    db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 5').run(s.id);
  };
  // Pessoas da conta que veem a loja (o dono e a equipe; quem está presa a outra loja não recebe).
  // (users.store_id é a loja a que a pessoa está presa; sem loja, vê todas.)
  const peopleFor = (accountId, storeId) => db.prepare(`SELECT id, owner_id, role, store_id AS restrict_store_id FROM users WHERE (id = ? OR owner_id = ?)
    AND (store_id IS NULL OR ? IS NULL OR store_id = ?) AND id IN (SELECT user_id FROM push_subscriptions)`)
    .all(accountId, accountId, storeId, storeId);

  const pushReply = (invite) => {
    const bucket = Math.floor(cfg.now().getTime() / (30 * 60 * 1000));
    for (const p of peopleFor(invite.user_id, invite.store_id)) {
      pushTo(p.id, 'resposta', { title: 'Resposta de fornecedor', body: `${invite.name} respondeu a cotação “${invite.title}”.`, url: `/cotacoes/${invite.quote_id}/comparacao` },
        `convite:${invite.id}:${bucket}`).catch((err) => console.error('Aviso no celular:', err.message));
    }
  };

  // Uma vez por dia, a partir das 8h: contas atrasadas ou vencendo em até 2 dias e entregas atrasadas.
  const pushDaily = async ({ force = false } = {}) => {
    if (!force && spParts(cfg.now()).h < 8) return 0;
    const day = today();
    let sent = 0;
    const users = db.prepare('SELECT DISTINCT u.id, u.owner_id, u.role, u.store_id AS restrict_store_id FROM users u JOIN push_subscriptions s ON s.user_id = u.id').all();
    for (const u of users) {
      const acc = u.owner_id || u.id;
      const pm = perms(u.owner_id ? u.role : 'dono');
      const restrict = u.restrict_store_id;
      const storeSql = restrict ? ' AND (p.store_id IS NULL OR p.store_id = ?)' : '';
      const extra = restrict ? [restrict] : [];
      if (pm.approve) {
        const bills = db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount_cents), 0) AS t FROM payables p WHERE account_id = ? AND paid_at IS NULL AND due_on <= ?${storeSql}`)
          .get(acc, addDays(day, 2), ...extra);
        if (bills.c) sent += await pushTo(u.id, 'contas', { title: 'Contas a pagar', body: `${bills.c === 1 ? '1 conta atrasada ou vencendo' : `${bills.c} contas atrasadas ou vencendo`} em até 2 dias: ${R(bills.t)}.`, url: '/contas' }, `contas:${day}`);
      }
      const late = db.prepare(`SELECT COUNT(*) AS c FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ? AND o.status = 'enviado' AND o.due_on < ?
        ${restrict ? 'AND q.store_id = ?' : ''}`).get(acc, day, ...extra).c;
      if (late) sent += await pushTo(u.id, 'entregas', { title: 'Entregas atrasadas', body: `${late === 1 ? '1 pedido passou' : `${late} pedidos passaram`} do dia combinado de entrega.`, url: '/entregas' }, `entregas:${day}`);
    }
    return sent;
  };

  const CEL_OK = { tipos: 'Avisos salvos.', removido: 'Aparelho tirado dos avisos.', teste: 'Aviso de teste mandado. Confira o celular.', semteste: 'Nenhum aparelho seu recebeu o teste.' };
  app.get('/conta/celular', needLogin, (req, res) => {
    const u = req.user;
    const subs = db.prepare('SELECT id, kinds, device, created_at, last_ok_at FROM push_subscriptions WHERE user_id = ? ORDER BY id').all(u.id);
    send(res, {
      title: 'Avisos no celular', user: u,
      body: views.pushPage({ subs, publicKey: vapidPublic(vapidKeys()), kinds: subs[0] ? subs[0].kinds.split(',') : Object.keys(PUSH_KINDS), canBills: !!u.perms.approve, saved: okMsg(CEL_OK, req.query.ok) }),
    });
  });

  app.post('/conta/celular/assinar', needLogin, (req, res) => {
    const sub = parseSubscription(req.body);
    if (!sub) return res.status(400).json({ ok: false, erro: 'Este aparelho mandou uma assinatura que o Cota Fácil não aceita.' });
    const kinds = (db.prepare('SELECT kinds FROM push_subscriptions WHERE user_id = ? LIMIT 1').get(req.user.id) || {}).kinds || Object.keys(PUSH_KINDS).join(',');
    const device = clean(req.get('user-agent'), 300).replace(/^Mozilla\/5\.0 \(([^)]*)\).*$/, '$1').slice(0, 80);
    if (db.prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?').get(req.user.id).c >= 10
      && !db.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint = ?').get(sub.endpoint)) {
      return res.status(400).json({ ok: false, erro: 'Você já tem 10 aparelhos com aviso. Tire um antes de ligar outro.' });
    }
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, kinds, device) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, kinds = excluded.kinds, device = excluded.device, fail_count = 0`)
      .run(req.user.id, sub.endpoint, sub.p256dh, sub.auth, kinds, device);
    activity(req, 'celular_ligado', device);
    res.json({ ok: true });
  });

  app.post('/conta/celular/tipos', needLogin, (req, res) => {
    const kinds = asList(req.body.kinds).filter((k) => Object.prototype.hasOwnProperty.call(PUSH_KINDS, k));
    db.prepare('UPDATE push_subscriptions SET kinds = ? WHERE user_id = ?').run(kinds.join(','), req.user.id);
    res.redirect(303, '/conta/celular?ok=tipos');
  });

  app.post('/conta/celular/:sid(\\d+)/remover', needLogin, (req, res) => {
    const r = db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?').run(Number(req.params.sid), req.user.id);
    if (!r.changes) return notFound(req, res);
    activity(req, 'celular_desligado', '');
    res.redirect(303, '/conta/celular?ok=removido');
  });

  app.post('/conta/celular/testar', needLogin, async (req, res, next) => {
    try {
      const n = await pushTo(req.user.id, 'teste', { title: 'Cota Fácil', body: 'Os avisos estão funcionando neste aparelho.', url: '/conta/celular' }, null);
      res.redirect(303, `/conta/celular?ok=${n ? 'teste' : 'semteste'}`);
    } catch (err) { next(err); }
  });

  // ---------- 4. Catálogo para clientes ----------

  const catalogOf = (accountId) => db.prepare('SELECT * FROM catalogs WHERE account_id = ?').get(accountId);
  const catalogProducts = (c) => db.prepare(`SELECT p.id, p.name, p.unit, p.category, p.sale_cents FROM catalog_items ci JOIN products p ON p.id = ci.product_id
    WHERE ci.catalog_id = ? AND p.inactive_at IS NULL AND p.account_id = ? ORDER BY p.category COLLATE NOCASE, p.name COLLATE NOCASE`).all(c.id, c.account_id);
  const newToken = () => crypto.randomBytes(18).toString('base64url');
  const catalogUrl = (req, c) => `${cfg.publicUrl || `${req.protocol}://${req.get('host')}`}/v/${c.token}`;
  const CAT_OK = { salvo: 'Catálogo salvo.', produtos: 'Produtos do catálogo salvos.', link: 'Link novo criado. O link antigo parou de funcionar.' };
  const CAT_ERR = { whats: 'Confira o WhatsApp da loja: DDD e número.', titulo: 'Escreva o nome que aparece no catálogo.' };

  app.get('/catalogo', needLogin, (req, res) => {
    const u = req.user;
    const c = catalogOf(u.account_id);
    const chosen = c ? new Set(db.prepare('SELECT product_id FROM catalog_items WHERE catalog_id = ?').all(c.id).map((x) => x.product_id)) : new Set();
    const orders = c ? db.prepare('SELECT * FROM catalog_orders WHERE catalog_id = ? ORDER BY id DESC LIMIT 30').all(c.id) : [];
    send(res, {
      title: 'Catálogo para clientes', user: u,
      body: views.catalogSetup({
        catalog: c, url: c ? catalogUrl(req, c) : null, products: productsOf(u.account_id), chosen, orders, shop: u.shop_name,
        canEdit: !!u.perms.approve, saved: okMsg(CAT_OK, req.query.ok), error: CAT_ERR[req.query.erro] || null,
      }),
    });
  });

  app.post('/catalogo', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const title = clean(req.body.title, 80) || u.shop_name || '';
    const raw = clean(req.body.whatsapp, 30);
    const phone = raw ? normalizePhoneBR(raw) : '';
    if (!title) return res.redirect(303, '/catalogo?erro=titulo');
    if (raw && !phone) return res.redirect(303, '/catalogo?erro=whats');
    const c = catalogOf(u.account_id);
    const vals = [title, phone || '', clean(req.body.note, 300), req.body.take_orders ? 1 : 0, req.body.enabled ? 1 : 0, storeIdOf(u)];
    if (c) db.prepare('UPDATE catalogs SET title = ?, whatsapp = ?, note = ?, take_orders = ?, enabled = ?, store_id = COALESCE(store_id, ?) WHERE id = ?').run(...vals, c.id);
    else db.prepare('INSERT INTO catalogs (title, whatsapp, note, take_orders, enabled, store_id, account_id, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...vals, u.account_id, newToken());
    activity(req, 'catalogo', req.body.enabled ? 'ligado' : 'desligado');
    res.redirect(303, '/catalogo?ok=salvo');
  });

  app.post('/catalogo/produtos', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const c = catalogOf(u.account_id);
    if (!c) return res.redirect(303, '/catalogo');
    const ids = new Set(productsOf(u.account_id).map((p) => p.id));
    const chosen = [...new Set(asList(req.body.product_id).map(Number))].filter((id) => ids.has(id)).slice(0, 500);
    db.transaction(() => {
      db.prepare('DELETE FROM catalog_items WHERE catalog_id = ?').run(c.id);
      const ins = db.prepare('INSERT INTO catalog_items (catalog_id, product_id) VALUES (?, ?)');
      for (const id of chosen) ins.run(c.id, id);
    })();
    activity(req, 'catalogo_produtos', `${chosen.length} produtos`);
    res.redirect(303, '/catalogo?ok=produtos');
  });

  app.post('/catalogo/novo-link', needLogin, needApprove, (req, res) => {
    const c = catalogOf(req.user.account_id);
    if (!c) return res.redirect(303, '/catalogo');
    db.prepare('UPDATE catalogs SET token = ? WHERE id = ?').run(newToken(), c.id);
    activity(req, 'catalogo_link', '');
    res.redirect(303, '/catalogo?ok=link');
  });

  const publicCatalog = (token) => {
    const c = /^[A-Za-z0-9_-]{16,40}$/.test(String(token || '')) ? db.prepare('SELECT * FROM catalogs WHERE token = ? AND enabled = 1').get(token) : null;
    if (!c) return null;
    const shop = db.prepare('SELECT shop_name FROM users WHERE id = ?').get(c.account_id);
    const store = c.store_id ? db.prepare('SELECT name, address, hours, phone FROM stores WHERE id = ? AND account_id = ?').get(c.store_id, c.account_id) : null;
    return { c, shop: c.title || (shop && shop.shop_name) || 'Loja', store };
  };
  const catalogHits = new Map();
  const sendPublic = (res, title, body, status = 200) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    send(res, { title, bare: true, body }, status);
  };

  app.get('/v/:token', (req, res) => {
    const p = publicCatalog(req.params.token);
    if (!p) return sendPublic(res, 'Catálogo', views.catalogGone(), 404);
    sendPublic(res, p.shop, views.catalogPublic({ ...p, products: catalogProducts(p.c), token: p.c.token, error: null, values: {} }));
  });

  app.post('/v/:token/pedido', (req, res) => {
    const p = publicCatalog(req.params.token);
    if (!p || !p.c.take_orders) return sendPublic(res, 'Catálogo', views.catalogGone(), 404);
    const products = catalogProducts(p.c);
    const values = { customer: clean(req.body.customer, 60), phone: clean(req.body.phone, 20), note: clean(req.body.note, 300), qty: req.body.qtd && typeof req.body.qtd === 'object' ? req.body.qtd : {} };
    const again = (error, status = 400) => sendPublic(res, p.shop, views.catalogPublic({ ...p, products, token: p.c.token, error, values }), status);
    const ipKey = crypto.createHash('sha256').update(`${req.ip}|${p.c.id}`).digest('hex').slice(0, 24);
    if (!rateWindow(catalogHits, ipKey, cfg.now().getTime(), 3)) return again('Muitos pedidos seguidos. Espere um minuto e tente de novo.', 429);
    const todayCount = db.prepare("SELECT COUNT(*) AS c FROM catalog_orders WHERE catalog_id = ? AND created_at >= datetime('now', '-1 day')").get(p.c.id).c;
    if (todayCount >= 200) return again('A loja recebeu muitos pedidos hoje pelo catálogo. Chame a loja no WhatsApp.', 429);
    if (values.customer.length < 2) return again('Escreva seu nome para a loja saber de quem é o pedido.');
    const phone = values.phone ? normalizePhoneBR(values.phone) : '';
    if (values.phone && !phone) return again('Confira o telefone: DDD e número.');
    const cart = parseCart(values.qty, products);
    if (cart.error) return again(cart.error === 'qtd' ? 'Confira as quantidades: use números como 2 ou 1,5.' : cart.error === 'muitos' ? 'São itens demais num pedido só.' : 'Escolha a quantidade de pelo menos um produto.');
    const storeId = p.c.store_id || (db.prepare('SELECT id FROM stores WHERE account_id = ? ORDER BY id LIMIT 1').get(p.c.account_id) || {}).id || null;
    let orderId;
    db.transaction(() => {
      orderId = db.prepare('INSERT INTO catalog_orders (catalog_id, customer, phone, note, total_cents, lines, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(p.c.id, values.customer, phone, values.note, cart.total, cart.items.length, ipKey).lastInsertRowid;
      const ins = db.prepare(`INSERT INTO customer_orders (account_id, store_id, customer, phone, name, qty, unit, price_cents, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Catálogo')`);
      for (const i of cart.items) {
        ins.run(p.c.account_id, storeId, values.customer, phone, i.product.name, i.qty, i.product.unit, i.product.sale_cents,
          `Pedido nº ${orderId} pelo catálogo${values.note ? `. ${values.note}` : ''}`.slice(0, 300));
      }
    })();
    logActivity(db, { user: null, accountId: p.c.account_id, storeId, action: 'catalogo_pedido', detail: `${values.customer}, ${cart.items.length} itens` });
    const text = catalogOrderText(p.shop, cart, { customer: values.customer, note: values.note });
    sendPublic(res, p.shop, views.catalogDone({ shop: p.shop, orderId, cart, wa: p.c.whatsapp ? waLink(p.c.whatsapp, `${text}\nPedido nº ${orderId}`) : null }));
  });

  // ---------- 5. Lote e recall ----------

  const lotsWithCode = (u) => (u.storeIds.length ? db.prepare(`SELECT l.*, o.quote_id, o.sent_at, s.name AS supplier FROM product_lots l
    LEFT JOIN orders o ON o.id = l.order_id LEFT JOIN suppliers s ON s.id = o.supplier_id
    WHERE l.account_id = ? AND l.lot_code != '' AND ${storeClause(u, 'l.store_id')} ORDER BY l.created_at DESC`).all(u.account_id, ...u.storeIds) : []);
  const recallOf = (u, id) => db.prepare('SELECT * FROM recalls WHERE id = ? AND account_id = ?').get(Number(id), u.account_id);
  const RECALL_OK = { salvo: 'Recall anotado. Veja abaixo se a loja recebeu esse lote.', acao: 'Providência anotada.', tarefa: 'Tarefa criada para a equipe.', encerrado: 'Recall encerrado.', reaberto: 'Recall reaberto.', apagado: 'Recall apagado.', lote: 'Lote anotado.' };

  app.get('/recall', needLogin, (req, res) => {
    const u = req.user;
    const lots = lotsWithCode(u);
    const recalls = db.prepare('SELECT * FROM recalls WHERE account_id = ? ORDER BY closed_at IS NOT NULL, announced_on DESC, id DESC LIMIT 200').all(u.account_id)
      .map((r) => ({ ...r, matches: recallMatches(r, lots).length }));
    send(res, {
      title: 'Lote e recall', user: u,
      body: views.recallList({ recalls, lots: lots.slice(0, 40), lotCount: lots.length, products: productsOf(u.account_id), today: today(), canEdit: !!u.perms.edit, saved: okMsg(RECALL_OK, req.query.ok), error: req.query.erro || null }),
    });
  });

  app.post('/recall', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const product = req.body.product_id ? db.prepare('SELECT id, name FROM products WHERE id = ? AND account_id = ?').get(Number(req.body.product_id), u.account_id) : null;
    const name = clean(req.body.product_name, 120) || (product ? product.name : '');
    const code = clean(req.body.lot_code, 40);
    const day = dayIn(req.body.announced_on, 3650);
    if (!normLot(code) || !day || (req.body.product_id && !product)) return res.redirect(303, '/recall?erro=1');
    const id = db.prepare(`INSERT INTO recalls (account_id, product_id, product_name, lot_code, source, announced_on, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(u.account_id, product ? product.id : null, name, code, pick(RECALL_SOURCES, req.body.source, 'outro'), day, clean(req.body.reason, 300), u.name).lastInsertRowid;
    activity(req, 'recall', `${name || 'produto'}, lote ${code}`);
    res.redirect(303, `/recall/${id}?ok=salvo`);
  });

  app.get('/recall/:rid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const r = recallOf(u, req.params.rid);
    if (!r) return notFound(req, res);
    const matches = recallMatches(r, lotsWithCode(u));
    const actions = db.prepare('SELECT * FROM recall_actions WHERE recall_id = ? ORDER BY id').all(r.id);
    send(res, {
      title: `Recall: ${r.product_name || r.lot_code}`, user: u,
      body: views.recallPage({ recall: r, matches, actions, canEdit: !!u.perms.edit, canApprove: !!u.perms.approve, saved: okMsg(RECALL_OK, req.query.ok), error: req.query.erro || null }),
    });
  });

  app.post('/recall/:rid(\\d+)/acoes', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const r = recallOf(u, req.params.rid);
    if (!r) return notFound(req, res);
    const action = pick(RECALL_ACTIONS, req.body.action, null);
    const lot = req.body.lot_id ? recallMatches(r, lotsWithCode(u)).find((l) => l.id === Number(req.body.lot_id)) : null;
    const rawQty = String(req.body.qty ?? '').trim();
    const qty = rawQty ? parseQty(rawQty) : null;
    if (!action || (req.body.lot_id && !lot) || (rawQty && qty == null)) return res.redirect(303, `/recall/${r.id}?erro=acao`);
    db.prepare('INSERT INTO recall_actions (recall_id, lot_id, action, qty, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(r.id, lot ? lot.id : null, action, qty, clean(req.body.note, 200), u.name);
    activity(req, 'recall_acao', `${r.lot_code}: ${RECALL_ACTIONS[action]}`, lot ? lot.store_id : null);
    res.redirect(303, `/recall/${r.id}?ok=acao`);
  });

  app.post('/recall/:rid(\\d+)/tarefa', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const r = recallOf(u, req.params.rid);
    if (!r) return notFound(req, res);
    db.prepare('INSERT INTO team_tasks (account_id, store_id, title, due_on, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(u.account_id, storeIdOf(u), `Recall: tirar da venda o lote ${r.lot_code}${r.product_name ? ` de ${r.product_name}` : ''} e separar`.slice(0, 160), today(), u.name);
    activity(req, 'recall_tarefa', r.lot_code, storeIdOf(u));
    res.redirect(303, `/recall/${r.id}?ok=tarefa`);
  });

  app.post('/recall/:rid(\\d+)/encerrar', needLogin, needEdit, (req, res) => {
    const r = recallOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    const reopen = !!r.closed_at;
    db.prepare('UPDATE recalls SET closed_at = ? WHERE id = ?').run(reopen ? null : nowSql(), r.id);
    activity(req, reopen ? 'recall_reaberto' : 'recall_encerrado', r.lot_code);
    res.redirect(303, `/recall/${r.id}?ok=${reopen ? 'reaberto' : 'encerrado'}`);
  });

  app.post('/recall/:rid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const r = recallOf(req.user, req.params.rid);
    if (!r) return notFound(req, res);
    db.prepare('DELETE FROM recalls WHERE id = ?').run(r.id);
    activity(req, 'recall_apagado', r.lot_code);
    res.redirect(303, '/recall?ok=apagado');
  });

  // Anotar ou corrigir o código do lote de uma validade já anotada (para quem não anotou no recebimento).
  app.post('/recall/lotes/:lid(\\d+)', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const l = storeRow(u, 'product_lots', req.params.lid);
    if (!l) return notFound(req, res);
    db.prepare('UPDATE product_lots SET lot_code = ? WHERE id = ?').run(clean(req.body.lot_code, 40), l.id);
    activity(req, 'lote_anotado', `${l.name}: ${clean(req.body.lot_code, 40) || 'sem lote'}`, l.store_id);
    res.redirect(303, String(req.body.back || '') === 'validades' ? '/validades' : '/recall?ok=lote');
  });

  // ---------- 6. Reciclagem e descarte ----------

  const REC_OK = { salvo: 'Venda para reciclagem anotada.', apagado: 'Lançamento apagado.' };
  app.get('/reciclagem', needLogin, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const rows = storeRows(u, 'recycling', 'sold_on LIKE ?', [`${month}-%`], 'sold_on DESC, id DESC');
    const year = storeRows(u, 'recycling', 'sold_on LIKE ?', [`${month.slice(0, 4)}-%`]);
    const buyers = [...new Set(storeRows(u, 'recycling', "buyer != ''", [], 'sold_on DESC').map((r) => r.buyer))].slice(0, 50);
    send(res, {
      title: 'Reciclagem e descarte', user: u,
      body: views.recyclingPage({ rows, report: recyclingReport(rows), year: recyclingReport(year), month, current: thisMonth(), today: today(), buyers,
        canEdit: !!u.perms.edit && !!u.store, hasStore: !!u.store, canApprove: !!u.perms.approve, saved: okMsg(REC_OK, req.query.ok), error: req.query.erro || null }),
    });
  });

  app.post('/reciclagem', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/reciclagem');
    const material = pick(MATERIALS, req.body.material, null);
    const qty = parseQty(req.body.qty);
    const unitRaw = String(req.body.unit_price ?? '').trim();
    const totalRaw = String(req.body.total ?? '').trim();
    const unit = unitRaw ? parseMoney(unitRaw) : null;
    const totalIn = totalRaw ? parseMoney(totalRaw) : null;
    const day = dayIn(req.body.sold_on, 400);
    if (!material || qty == null || !day || (unitRaw && unit == null) || (totalRaw && totalIn == null)) return res.redirect(303, '/reciclagem?erro=1');
    const total = totalIn != null ? totalIn : unit != null ? Math.round(qty * unit) : 0;
    db.prepare(`INSERT INTO recycling (account_id, store_id, sold_on, material, qty, unit_cents, total_cents, buyer, document, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, day, material, qty, unit, total, clean(req.body.buyer, 80), clean(req.body.document, 60), clean(req.body.note, 200), u.name);
    activity(req, 'reciclagem', `${MATERIALS[material].label}: ${String(qty).replace('.', ',')} ${MATERIALS[material].unit}, ${R(total)}`, u.store.id);
    res.redirect(303, `/reciclagem?ok=salvo&mes=${day.slice(0, 7)}`);
  });

  app.post('/reciclagem/:rid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const r = storeRow(req.user, 'recycling', req.params.rid);
    if (!r) return notFound(req, res);
    db.prepare('DELETE FROM recycling WHERE id = ?').run(r.id);
    activity(req, 'reciclagem_apagada', MATERIALS[r.material].label, r.store_id);
    res.redirect(303, `/reciclagem?ok=apagado&mes=${r.sold_on.slice(0, 7)}`);
  });

  // ---------- 7. Cheques recebidos de clientes ----------

  const RCH_OK = { salvo: 'Cheque anotado.', situacao: 'Situação do cheque atualizada.', apagado: 'Cheque apagado.' };
  const RCH_ERR = { cheque: 'Confira o cliente, o valor e as datas do cheque (o “bom para” não pode ser antes do dia em que recebeu).', situacao: 'Confira a situação: devolvido pede o motivo, e repassado pede para quem.' };

  app.get('/cheques-recebidos', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'received_cheques', "status IN ('carteira', 'devolvido') OR status_on >= ?", [addDays(today(), -90)], 'good_on, id');
    const customers = [...new Set(storeRows(u, 'received_cheques', '1', [], 'id DESC').map((c) => c.customer))].slice(0, 100);
    send(res, {
      title: 'Cheques recebidos', user: u,
      body: views.receivedChequesPage({ buckets: chequeBuckets(rows, today()), today: today(), customers, suppliers: suppliersOf(u.account_id),
        canEdit: !!u.perms.edit && !!u.store, hasStore: !!u.store, canApprove: !!u.perms.approve, saved: okMsg(RCH_OK, req.query.ok), error: RCH_ERR[req.query.erro] || null }),
    });
  });

  app.post('/cheques-recebidos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/cheques-recebidos');
    const customer = clean(req.body.customer, 80);
    const amount = parseMoney(req.body.amount);
    const got = dayIn(req.body.received_on, 400);
    const good = String(req.body.good_on || '').trim() || got;
    if (!customer || !(amount > 0) || !got || !isDay(good) || good < got || good > addDays(today(), 400)) return res.redirect(303, '/cheques-recebidos?erro=cheque');
    db.prepare(`INSERT INTO received_cheques (account_id, store_id, customer, phone, bank, number, amount_cents, received_on, good_on, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store.id, customer, clean(req.body.phone, 20), clean(req.body.bank, 40), clean(req.body.number, 20),
      amount, got, good, clean(req.body.note, 200), u.name);
    activity(req, 'cheque_recebido', `${customer}, ${R(amount)}, bom para ${good.split('-').reverse().join('/')}`, u.store.id);
    res.redirect(303, '/cheques-recebidos?ok=salvo');
  });

  app.post('/cheques-recebidos/:cid(\\d+)/situacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const c = storeRow(u, 'received_cheques', req.params.cid);
    if (!c) return notFound(req, res);
    const status = pick(RCHEQUE_STATUS, req.body.status, null);
    const day = dayIn(req.body.status_on, 400);
    const reason = status === 'devolvido' ? pick(RETURN_REASONS, String(req.body.reason || ''), null) : '';
    const supplier = status === 'repassado' && req.body.supplier_id ? db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(req.body.supplier_id), u.account_id) : null;
    const passedTo = status === 'repassado' ? (supplier ? supplier.name : clean(req.body.passed_to, 80)) : '';
    if (!status || !day || status === c.status || reason == null || (status === 'repassado' && !passedTo)) return res.redirect(303, '/cheques-recebidos?erro=situacao');
    // Cheque devolvido que volta para a gaveta (para reapresentar) fica bom para hoje.
    const good = status === 'carteira' ? (c.good_on > today() ? c.good_on : today()) : c.good_on;
    db.prepare(`UPDATE received_cheques SET status = ?, status_on = ?, return_reason = ?, supplier_id = ?, passed_to = ?, good_on = ?, updated_by = ? WHERE id = ?`)
      .run(status, day, reason || (status === 'carteira' ? c.return_reason : ''), supplier ? supplier.id : null, passedTo, good, u.name, c.id);
    activity(req, 'cheque_situacao', `${c.customer}, ${R(c.amount_cents)}: ${RCHEQUE_STATUS[status]}${reason ? ` (${RETURN_REASONS[reason]})` : ''}`, c.store_id);
    res.redirect(303, '/cheques-recebidos?ok=situacao');
  });

  app.post('/cheques-recebidos/:cid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const c = storeRow(req.user, 'received_cheques', req.params.cid);
    if (!c) return notFound(req, res);
    db.prepare('DELETE FROM received_cheques WHERE id = ?').run(c.id);
    activity(req, 'cheque_recebido_apagado', `${c.customer}, ${R(c.amount_cents)}`, c.store_id);
    res.redirect(303, '/cheques-recebidos?ok=apagado');
  });

  // ---------- 8. Resultado do mês ----------

  const resultFor = (u, month) => {
    const ids = u.storeIds;
    if (!ids.length) return monthResult({});
    const like = `${month}-%`;
    const one = (sql, ...args) => db.prepare(sql).get(...args);
    const sales = one(`SELECT COALESCE(SUM(amount_cents), 0) AS t, COUNT(*) AS d FROM daily_sales WHERE account_id = ? AND store_id IN (${inList(ids)}) AND day LIKE ?`, u.account_id, ...ids, like);
    const [from, to] = spMonthRange(month);
    const purchases = byMonth(historyRows(db, u.account_id, null, ids).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to), [month])[0].total;
    const sum = (sql, ...args) => one(sql, ...args).t;
    return monthResult({
      sales: sales.t, salesDays: sales.d,
      recycling: sum(`SELECT COALESCE(SUM(total_cents), 0) AS t FROM recycling WHERE account_id = ? AND ${storeClause(u)} AND sold_on LIKE ?`, u.account_id, ...ids, like),
      funds: sum(`SELECT COALESCE(SUM(r.amount_cents), 0) AS t FROM supplier_fund_receipts r JOIN supplier_funds f ON f.id = r.fund_id
        WHERE f.account_id = ? AND f.form = 'deposito' AND ${storeClause(u, 'f.store_id')} AND r.received_on LIKE ?`, u.account_id, ...ids, like),
      purchases,
      // Contas pagas que não são mercadoria: sem pedido e sem nota de compra.
      bills: sum(`SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payables WHERE account_id = ? AND ${storeClause(u)} AND paid_at IS NOT NULL
        AND order_id IS NULL AND nfe_id IS NULL AND COALESCE(paid_on, substr(paid_at, 1, 10)) LIKE ?`, u.account_id, ...ids, like),
      cash: sum(`SELECT COALESCE(SUM(amount_cents), 0) AS t FROM cash_expenses WHERE account_id = ? AND ${storeClause(u)} AND spent_on LIKE ?`, u.account_id, ...ids, like),
      // Pagamento da equipe lançado em A pagar já está nas contas pagas; aqui entra o que não foi lançado, mais os adiantamentos.
      staff: sum(`SELECT COALESCE(SUM(CASE WHEN launched = 1 THEN advances_cents ELSE net_cents + advances_cents END), 0) AS t FROM staff_pay_closings
        WHERE account_id = ? AND ${storeClause(u)} AND month = ?`, u.account_id, ...ids, month),
      cardFees: sum(`SELECT COALESCE(SUM(gross_cents - net_cents), 0) AS t FROM card_sales WHERE account_id = ? AND ${storeClause(u)} AND sold_on LIKE ?`, u.account_id, ...ids, like),
    });
  };

  app.get('/resultado', needLogin, needApprove, (req, res) => {
    const u = req.user;
    const month = monthOf(req.query.mes);
    const months = [];
    for (let i = 5; i >= 0; i--) months.push(shiftMonth(month, -i));
    send(res, {
      title: 'Resultado do mês', user: u,
      body: views.resultPage({ month, current: thisMonth(), result: resultFor(u, month), history: months.map((m) => ({ month: m, ...resultFor(u, m) })),
        storeName: u.allStores.length > 1 ? (u.storeIds.length > 1 ? 'todas as suas lojas' : u.store && u.store.name) : null }),
    });
  });

  // ---------- 9. Conexão com o sistema da loja (API) ----------

  const keysOf = (accountId) => db.prepare('SELECT * FROM api_keys WHERE account_id = ? ORDER BY revoked_at IS NOT NULL, id DESC').all(accountId);
  const apiPage = (req, res, { token = null, error = null, status = 200 } = {}) => {
    const u = req.user;
    send(res, {
      title: 'Conexão com o sistema da loja', user: u,
      body: views.apiPage({ keys: keysOf(u.account_id), stores: u.allStores, token, base: cfg.publicUrl || `${req.protocol}://${req.get('host')}`, error,
        saved: req.query.ok === 'revogada' ? 'Chave desligada. O sistema que usava essa chave não entra mais.' : null }),
    }, status);
  };

  app.get('/conta/api', needLogin, needOwner, (req, res) => apiPage(req, res));

  app.post('/conta/api', needLogin, needOwner, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 60);
    const scopes = asList(req.body.scopes).filter((s) => Object.prototype.hasOwnProperty.call(API_SCOPES, s));
    const store = u.allStores.find((s) => s.id === Number(req.body.store_id));
    if (!name || !scopes.length || !store) return apiPage(req, res, { error: 'Dê um nome à chave, escolha a loja e o que o sistema pode fazer.', status: 400 });
    if (db.prepare('SELECT COUNT(*) AS c FROM api_keys WHERE account_id = ? AND revoked_at IS NULL').get(u.account_id).c >= 10) {
      return apiPage(req, res, { error: 'A conta já tem 10 chaves ligadas. Desligue uma antes de criar outra.', status: 400 });
    }
    const token = newApiToken();
    db.prepare('INSERT INTO api_keys (account_id, store_id, name, token_hash, prefix, scopes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, store.id, name, hashToken(token), token.slice(0, 10), scopes.join(','), u.name);
    activity(req, 'api_chave', `${name} (${scopes.map((s) => API_SCOPES[s].toLowerCase()).join(', ')})`, store.id);
    res.set('Cache-Control', 'no-store');
    apiPage(req, res, { token });
  });

  app.post('/conta/api/:kid(\\d+)/revogar', needLogin, needOwner, (req, res) => {
    const k = db.prepare('SELECT * FROM api_keys WHERE id = ? AND account_id = ? AND revoked_at IS NULL').get(Number(req.params.kid), req.user.account_id);
    if (!k) return notFound(req, res);
    db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(nowSql(), k.id);
    activity(req, 'api_chave_desligada', k.name, k.store_id);
    res.redirect(303, '/conta/api?ok=revogada');
  });

  const apiHits = new Map();
  const apiAuth = (scope) => (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const m = /^Bearer\s+(cf_[A-Za-z0-9_-]{20,60})$/.exec(String(req.get('authorization') || ''));
    const k = m ? db.prepare('SELECT * FROM api_keys WHERE token_hash = ? AND revoked_at IS NULL').get(hashToken(m[1])) : null;
    if (!k) return res.status(401).json({ erro: 'Chave de acesso inválida ou desligada.' });
    if (!k.scopes.split(',').includes(scope)) return res.status(403).json({ erro: `Esta chave não pode: ${API_SCOPES[scope].toLowerCase()}.` });
    if (!rateWindow(apiHits, k.id, cfg.now().getTime(), 120)) return res.status(429).json({ erro: 'Muitas chamadas. Espere um minuto.' });
    const store = db.prepare('SELECT id FROM stores WHERE id = ? AND account_id = ?').get(k.store_id, k.account_id);
    if (!store) return res.status(403).json({ erro: 'A loja desta chave foi apagada.' });
    db.prepare('UPDATE api_keys SET calls = calls + 1, last_used_at = ? WHERE id = ?').run(nowSql(), k.id);
    req.apiKey = k;
    next();
  };
  const apiLog = (k, action, detail) => logActivity(db, { user: null, accountId: k.account_id, storeId: k.store_id, action, detail: `${k.name}: ${detail}` });

  app.get('/api/v1/produtos', apiAuth('produtos'), (req, res) => {
    const k = req.apiKey;
    const rows = db.prepare(`SELECT id, name, unit, barcode, category, sale_cents, stock_qty FROM products WHERE account_id = ? AND inactive_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 5000`)
      .all(k.account_id);
    res.json({ produtos: rows.map((p) => ({ id: p.id, nome: p.name, unidade: p.unit, codigo: p.barcode || null, categoria: p.category || null,
      preco_venda: p.sale_cents == null ? null : p.sale_cents / 100, estoque: p.stock_qty })) });
  });

  app.post('/api/v1/vendas', apiAuth('vendas'), (req, res) => {
    const k = req.apiKey;
    const r = parseApiSales(req.body, today());
    if (r.error) return res.status(400).json({ erro: r.error });
    db.transaction(() => {
      const up = db.prepare(`INSERT INTO daily_sales (account_id, store_id, day, amount_cents, note, created_by) VALUES (?, ?, ?, ?, 'Mandado pelo sistema da loja', ?)
        ON CONFLICT (store_id, day) DO UPDATE SET amount_cents = excluded.amount_cents, note = excluded.note, created_by = excluded.created_by, updated_at = datetime('now')`);
      for (const row of r.rows) up.run(k.account_id, k.store_id, row.day, row.cents, `Sistema: ${k.name}`.slice(0, 80));
    })();
    apiLog(k, 'api_vendas', `${r.rows.length} ${r.rows.length === 1 ? 'dia' : 'dias'}`);
    res.json({ gravados: r.rows.length });
  });

  const byBarcode = (accountId) => {
    const map = new Map();
    for (const p of db.prepare("SELECT id, barcode FROM products WHERE account_id = ? AND barcode != ''").all(accountId)) map.set(p.barcode, p.id);
    return map;
  };
  const apiItems = (field, sql, action) => (req, res) => {
    const k = req.apiKey;
    const r = parseApiItems(req.body, field);
    if (r.error) return res.status(400).json({ erro: r.error });
    const codes = byBarcode(k.account_id);
    const missing = [];
    let done = 0;
    db.transaction(() => {
      const up = db.prepare(sql);
      for (const row of r.rows) {
        const id = codes.get(row.code);
        if (!id) { missing.push(row.code); continue; }
        up.run(row.value, nowSql(), id);
        done++;
      }
    })();
    apiLog(k, action, `${done} atualizados${missing.length ? `, ${missing.length} sem cadastro` : ''}`);
    res.json({ atualizados: done, nao_encontrados: missing.slice(0, 200) });
  };
  app.post('/api/v1/precos', apiAuth('precos'), apiItems('preco', 'UPDATE products SET sale_cents = ?, sale_updated_at = ? WHERE id = ?', 'api_precos'));
  app.post('/api/v1/estoque', apiAuth('estoque'), apiItems('estoque', 'UPDATE products SET stock_qty = ?, stock_updated_at = ? WHERE id = ?', 'api_estoque'));
  app.all('/api/v1/*', (req, res) => res.status(404).json({ erro: 'Endereço não existe. Veja a lista em Conta, Conexão com o sistema da loja.' }));

  // ---------- 10. Menu sob medida e primeiros passos ----------

  const menuRow = (userId) => db.prepare('SELECT * FROM user_menus WHERE user_id = ?').get(userId);
  const parseJson = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
  const screenByHref = new Map(SCREENS.map((s) => [s.href, s]));
  const menuOf = (u) => {
    const m = u && u.id ? menuRow(u.id) : null;
    if (!m) return null;
    return { shortcuts: parseJson(m.shortcuts).map((h) => screenByHref.get(h)).filter(Boolean), hidden: parseJson(m.hidden).filter((k) => HIDEABLE_NAV[k]) };
  };

  app.get('/conta/menu', needLogin, (req, res) => {
    const m = menuRow(req.user.id);
    send(res, {
      title: 'Menu sob medida', user: req.user,
      body: views.menuPage({ screens: SCREENS, shortcuts: m ? parseJson(m.shortcuts) : [], hidden: m ? parseJson(m.hidden) : [], saved: req.query.ok ? 'Menu salvo.' : null, error: req.query.erro ? 'Escolha no máximo 12 atalhos.' : null }),
    });
  });

  app.post('/conta/menu', needLogin, (req, res) => {
    if (asList(req.body.shortcuts).length > 12) return res.redirect(303, '/conta/menu?erro=1');
    const m = cleanMenu({ shortcuts: asList(req.body.shortcuts), hidden: asList(req.body.hidden) }, SCREENS);
    db.prepare(`INSERT INTO user_menus (user_id, shortcuts, hidden) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET shortcuts = excluded.shortcuts, hidden = excluded.hidden, updated_at = datetime('now')`)
      .run(req.user.id, JSON.stringify(m.shortcuts), JSON.stringify(m.hidden));
    res.redirect(303, '/conta/menu?ok=1');
  });

  const guideFor = (u) => {
    const acc = u.account_id;
    const has = (sql, ...args) => !!db.prepare(sql).get(...args);
    const user = db.prepare('SELECT totp_enabled_at FROM users WHERE id = ?').get(u.id) || {};
    return guideProgress({
      loja: has("SELECT 1 FROM stores WHERE account_id = ? AND address != ''", acc),
      fornecedor: has('SELECT 1 FROM suppliers WHERE user_id = ?', acc),
      produto: has('SELECT 1 FROM products WHERE account_id = ?', acc),
      cotacao: has('SELECT 1 FROM quotes WHERE user_id = ?', acc),
      convite: has('SELECT 1 FROM invites i JOIN quotes q ON q.id = i.quote_id WHERE q.user_id = ?', acc),
      pedido: has('SELECT 1 FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ?', acc),
      equipe: has('SELECT 1 FROM users WHERE owner_id = ?', acc),
      seguranca: !!user.totp_enabled_at,
      celular: has('SELECT 1 FROM push_subscriptions WHERE user_id = ?', u.id),
    });
  };

  app.get('/primeiros-passos', needLogin, (req, res) => {
    const m = menuRow(req.user.id);
    send(res, { title: 'Primeiros passos', user: req.user, body: views.guidePage({ guide: guideFor(req.user), hidden: !!(m && m.guide_hidden_at), owner: !!req.user.perms.owner }) });
  });

  app.post('/primeiros-passos/esconder', needLogin, (req, res) => {
    const hide = !req.body.mostrar;
    db.prepare(`INSERT INTO user_menus (user_id, guide_hidden_at) VALUES (?, ?)
      ON CONFLICT (user_id) DO UPDATE SET guide_hidden_at = excluded.guide_hidden_at, updated_at = datetime('now')`).run(req.user.id, hide ? nowSql() : null);
    res.redirect(303, hide ? '/hoje' : '/primeiros-passos');
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const lateCards = storeRows(u, 'card_sales', 'received_cents IS NULL AND last_on < ?', [today()]).length;
    const cheques = storeRows(u, 'received_cheques', "status = 'carteira' AND good_on <= ?", [today()]).length;
    const recalls = db.prepare('SELECT COUNT(*) AS c FROM recalls WHERE account_id = ? AND closed_at IS NULL').get(u.account_id).c;
    const m = menuRow(u.id);
    const guide = u.perms.owner && !(m && m.guide_hidden_at) ? guideFor(u) : null;
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      ...(guide && !guide.complete ? [{ label: 'Primeiros passos que faltam', href: '/primeiros-passos', n: guide.steps.filter((s) => !s.done && !s.optional).length, soft: true }] : []),
      { label: 'Vendas no cartão que não caíram no dia', href: '/conciliacao', n: lateCards },
      { label: 'Cheques de clientes para depositar', href: '/cheques-recebidos', n: cheques },
      { label: 'Recalls em aberto', href: '/recall', n: recalls },
    ];
  };

  return { todayLinks, pushReply, pushDaily, menuOf, photoCount };
}

module.exports = { registerCentral };
