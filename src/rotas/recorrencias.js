'use strict';

// Cotações que se repetem sozinhas.

const { logActivity } = require('../activity');
const { nextRun, validRule, describeRule } = require('../core/recurrence');
const { toSqlUtc } = require('../core/dates');

function registerRecorrencias(app, ctx) {
  const { db, cfg, send, log, needLogin, notFound, createQuote, loadQuote, back, recurrenceOf, copyItems, copySuppliers, v, clean } = ctx;

  // ---------- Repetição automática ----------

  app.post('/cotacoes/:id/recorrencia', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const current = recurrenceOf(quote);
    if (req.body.acao === 'desligar') {
      if (current) {
        db.prepare('UPDATE recurrences SET active = 0 WHERE id = ?').run(current.id);
        log(req, 'recorrencia_pausada', { detail: current.title });
      }
      return back(req, res, '?ok=recorrencia_off');
    }
    const frequency = req.body.frequencia === 'mensal' ? 'mensal' : req.body.frequencia === 'semanal' ? 'semanal' : '';
    const day = Number(frequency === 'mensal' ? req.body.dia_mes : req.body.dia_semana);
    if (!validRule(frequency, day) || !items.length) return back(req, res, '?erro=recorrencia#repetir');
    const rule = { frequency, day };
    const next = toSqlUtc(nextRun(rule, cfg.now()));
    const withSuppliers = req.body.fornecedores === 'on' ? 1 : 0;
    const snap = JSON.stringify(items.map((it) => ({ name: it.name, qty: it.qty, unit: it.unit, category: it.category, note: it.note || '' })));
    const sups = JSON.stringify(invites.map((i) => i.supplier_id));
    const title = quote.title.replace(/ \(\d{2}\/\d{2}\)$/, '').replace(/ \(nova\)$/, '');
    if (current) {
      db.prepare(`UPDATE recurrences SET frequency = ?, day = ?, with_suppliers = ?, next_run_at = ?, items_json = ?, suppliers_json = ?, last_error = ''
        WHERE id = ?`).run(frequency, day, withSuppliers, next, snap, sups, current.id);
    } else {
      db.prepare(`INSERT INTO recurrences (account_id, store_id, source_quote_id, title, frequency, day, with_suppliers, items_json, suppliers_json,
        next_run_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(req.user.account_id, quote.store_id, quote.id, title, frequency, day, withSuppliers, snap, sups, next, req.user.name);
    }
    log(req, 'recorrencia_criada', { detail: describeRule(rule) });
    back(req, res, '?ok=recorrencia');
  });

  // Cria as cotações recorrentes que chegaram no dia. Nada é mandado para os fornecedores: a cotação fica pronta na lista.
  function runRecurrences({ accountId = null } = {}) {
    const now = cfg.now();
    const nowSql = toSqlUtc(now);
    const due = accountId
      ? db.prepare('SELECT * FROM recurrences WHERE active = 1 AND next_run_at <= ? AND account_id = ?').all(nowSql, accountId)
      : db.prepare('SELECT * FROM recurrences WHERE active = 1 AND next_run_at <= ?').all(nowSql);
    let made = 0;
    for (const rec of due) {
      const next = nextRun({ frequency: rec.frequency, day: rec.day }, now);
      // Marca a próxima data antes de criar, para duas execuções juntas não criarem duas cotações.
      const claim = db.prepare('UPDATE recurrences SET next_run_at = ?, last_run_at = ? WHERE id = ? AND next_run_at = ? AND active = 1')
        .run(next ? toSqlUtc(next) : '9999-12-31 00:00:00', nowSql, rec.id, rec.next_run_at);
      if (!claim.changes) continue;
      const base = [rec.last_quote_id, rec.source_quote_id].map((id) => id && db.prepare('SELECT id FROM quotes WHERE id = ?').get(id)).find(Boolean);
      let items; let suppliers;
      if (base) {
        items = db.prepare('SELECT name, qty, unit, category, note FROM items WHERE quote_id = ? ORDER BY position, id').all(base.id);
        suppliers = db.prepare('SELECT supplier_id FROM invites WHERE quote_id = ? ORDER BY id').all(base.id).map((r) => r.supplier_id);
      } else {
        try { items = JSON.parse(rec.items_json); } catch { items = []; }
        try { suppliers = JSON.parse(rec.suppliers_json); } catch { suppliers = []; }
        suppliers = suppliers.filter((sid) => db.prepare('SELECT 1 FROM suppliers WHERE id = ? AND user_id = ?').get(sid, rec.account_id));
      }
      if (!items.length) {
        db.prepare('UPDATE recurrences SET last_error = ? WHERE id = ?').run('A lista de origem ficou vazia.', rec.id);
        continue;
      }
      const day = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
      const r = createQuote(rec.account_id, rec.store_id, clean(`${rec.title} (${day})`, 100), (id) => {
        copyItems(id, items);
        if (rec.with_suppliers) copySuppliers(id, suppliers);
      }, { recurrenceId: rec.id });
      if (r.error) {
        const msg = r.error === 'loja' ? 'Esta loja passou do limite de lojas do plano.' : 'As cotações do mês do plano acabaram.';
        db.prepare('UPDATE recurrences SET last_error = ? WHERE id = ?').run(msg, rec.id);
        continue;
      }
      db.prepare("UPDATE recurrences SET last_quote_id = ?, last_error = '' WHERE id = ?").run(r.id, rec.id);
      logActivity(db, { accountId: rec.account_id, storeId: rec.store_id, quoteId: r.id, action: 'cotacao_recorrente', detail: rec.title });
      made++;
    }
    return made;
  }
  app.runRecurrences = () => runRecurrences();

  const loadRecurrence = (req, res, next) => {
    const rec = db.prepare('SELECT * FROM recurrences WHERE id = ? AND account_id = ?').get(Number(req.params.rid), req.user.account_id);
    if (!rec || !req.user.storeIds.includes(rec.store_id)) return notFound(req, res);
    req.rec = rec;
    next();
  };

  app.get('/recorrencias', needLogin, (req, res) => {
    runRecurrences({ accountId: req.user.account_id });
    const list = db.prepare(`SELECT r.*, s.name AS store_name, q.title AS last_title FROM recurrences r
      LEFT JOIN stores s ON s.id = r.store_id LEFT JOIN quotes q ON q.id = r.last_quote_id
      WHERE r.account_id = ? ORDER BY r.active DESC, r.next_run_at`).all(req.user.account_id)
      .filter((r) => req.user.storeIds.includes(r.store_id));
    const ok = { pausada: 'Repetição pausada.', retomada: 'Repetição retomada.', apagada: 'Repetição apagada.' }[req.query.ok] || null;
    send(res, { title: 'Cotações recorrentes', user: req.user, flash: ok, body: v.recurrencesPage({ list, multiStore: req.user.allStores.length > 1 }) });
  });

  app.post('/recorrencias/:rid/:acao', needLogin, loadRecurrence, (req, res) => {
    const { rec } = req;
    const action = req.params.acao;
    if (action === 'pausar') {
      db.prepare('UPDATE recurrences SET active = 0 WHERE id = ?').run(rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_pausada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=pausada');
    }
    if (action === 'retomar') {
      const next = nextRun({ frequency: rec.frequency, day: rec.day }, cfg.now());
      db.prepare("UPDATE recurrences SET active = 1, next_run_at = ?, last_error = '' WHERE id = ?").run(toSqlUtc(next), rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_retomada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=retomada');
    }
    if (action === 'apagar') {
      db.prepare('DELETE FROM recurrences WHERE id = ?').run(rec.id);
      logActivity(db, { user: req.user, storeId: rec.store_id, action: 'recorrencia_apagada', detail: rec.title });
      return res.redirect(303, '/recorrencias?ok=apagada');
    }
    notFound(req, res);
  });

  return { runRecurrences };
}

module.exports = { registerRecorrencias };
