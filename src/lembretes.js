'use strict';

// Lembretes do dia: fornecedores que ainda não responderam e cujo prazo termina hoje ou amanhã (ou que esperam há dias, sem prazo).
// Nada é enviado sozinho: cada toque abre o WhatsApp com o texto pronto, e o sistema anota quem já foi lembrado.

const { waLink, reminderText } = require('./core/whatsapp');
const { spDay, spDeadlineText, sqlToDate, toSqlUtc } = require('./core/dates');
const { remindersPage } = require('./views/lembretes');

const DAY = 24 * 60 * 60 * 1000;
const WAIT_DAYS = 2; // sem prazo, entra na lista depois disso

function registerLembretes(app, { db, cfg, send, needLogin, notFound, baseUrl, shopName, hooks }) {
  // Convites sem resposta de cotações que ainda aceitam preço, nas lojas que a pessoa vê.
  const waiting = (user, inviteId = null) => {
    if (!user.storeIds.length) return [];
    return db.prepare(`SELECT i.id, i.token, i.opened_at, s.name, s.phone, q.id AS quote_id, q.title, q.store_id, q.deadline_at, q.need_by, q.created_at,
        r.created_at AS reminded_at, r.user_name AS reminded_by
      FROM quotes q JOIN invites i ON i.quote_id = q.id JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN invite_reminders r ON r.id = (SELECT MAX(x.id) FROM invite_reminders x WHERE x.invite_id = i.id)
      WHERE q.user_id = ? AND q.store_id IN (${user.storeIds.map(() => '?').join(',')}) AND q.status = 'aberta' AND q.archived_at IS NULL
        AND (q.deadline_at IS NULL OR q.deadline_at > ?) AND i.responded_at IS NULL AND i.declined_at IS NULL ${inviteId ? 'AND i.id = ?' : ''}
      ORDER BY q.deadline_at, q.id, s.name COLLATE NOCASE`)
      .all(user.account_id, ...user.storeIds, toSqlUtc(cfg.now()), ...(inviteId ? [inviteId] : []));
  };
  const groups = (user) => {
    const now = cfg.now();
    const today = spDay(now);
    const tomorrow = spDay(new Date(now.getTime() + DAY));
    const out = { hoje: [], amanha: [], semPrazo: [], feitos: [] };
    for (const r of waiting(user)) {
      const ends = r.deadline_at ? spDay(sqlToDate(r.deadline_at)) : null;
      const group = ends === today ? 'hoje' : ends === tomorrow ? 'amanha' : !ends && now - sqlToDate(r.created_at) >= WAIT_DAYS * DAY ? 'semPrazo' : null;
      const done = r.reminded_at && spDay(sqlToDate(r.reminded_at)) === today;
      // Quem foi lembrado hoje pela tela da cotação aparece aqui também, mesmo com o prazo mais longe.
      if (done) out.feitos.push(r); else if (group) out[group].push(r);
    }
    return out;
  };
  const count = (user) => { const g = groups(user); return g.hoje.length + g.amanha.length + g.semPrazo.length; };

  app.get('/lembretes', needLogin, (req, res) => {
    const g = groups(req.user);
    const names = new Map(req.user.stores.map((s) => [s.id, s.name]));
    const rows = (list) => list.map((r) => ({
      ...r, deadline: spDeadlineText(r.deadline_at), store: req.user.stores.length > 1 ? names.get(r.store_id) : null,
    }));
    send(res, {
      title: 'Lembretes do dia', user: req.user,
      body: remindersPage({
        hoje: rows(g.hoje), amanha: rows(g.amanha), semPrazo: rows(g.semPrazo), feitos: rows(g.feitos), waitDays: WAIT_DAYS,
        notice: req.query.ok === 'fechado' ? 'Esse fornecedor já respondeu, ou a cotação não aceita mais resposta. Não precisa lembrar.' : null,
      }),
    });
  });

  // Abre o WhatsApp com o lembrete pronto e anota que a pessoa foi lembrada.
  app.get('/lembretes/:id(\\d+)/whatsapp', needLogin, (req, res) => {
    const id = Number(req.params.id);
    const [r] = waiting(req.user, id);
    if (!r) {
      const mine = db.prepare('SELECT q.store_id FROM invites i JOIN quotes q ON q.id = i.quote_id WHERE i.id = ? AND q.user_id = ?').get(id, req.user.account_id);
      return mine && req.user.storeIds.includes(mine.store_id) ? res.redirect(303, '/lembretes?ok=fechado') : notFound(req, res);
    }
    // Só leitura não anota; link aberto por outro site também não. Dois toques seguidos contam como um.
    const recent = r.reminded_at && cfg.now() - sqlToDate(r.reminded_at) < 2 * 60 * 1000;
    if (req.user.perms.edit && req.get('sec-fetch-site') !== 'cross-site' && !recent) {
      db.prepare('INSERT INTO invite_reminders (invite_id, user_name, created_at) VALUES (?, ?, ?)').run(r.id, req.user.name, toSqlUtc(cfg.now()));
    }
    res.redirect(303, waLink(r.phone, reminderText({
      shop: shopName(req.user, { store_id: r.store_id }), title: r.title, supplierName: r.name, link: `${baseUrl(req)}/c/${r.token}`,
      deadline: spDeadlineText(r.deadline_at), needBy: r.need_by,
    })));
  });

  const before = hooks.todayLinks;
  return {
    todayLinks: (u) => [...(before ? before(u) : []), { label: 'Fornecedores para lembrar', href: '/lembretes', n: count(u) }],
  };
}

module.exports = { registerLembretes };
