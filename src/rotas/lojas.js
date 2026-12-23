'use strict';

// Lojas da conta e registro de atividade.

const { storesOf, storeLimit, storeAllowed } = require('../stores');
const { logActivity, listActivity, countActivity } = require('../activity');
const { pageOf } = require('../core/paging');

function registerLojas(app, ctx) {
  const { db, ps, accountInfo, send, needLog, ownerOnly, needLogin, notFound, v, clean } = ctx;

  // ---------- Lojas (filiais) ----------

  app.post('/loja', needLogin, (req, res) => {
    const st = req.user.stores.find((x) => x.id === Number(req.body.store_id));
    if (st) db.prepare('UPDATE users SET current_store_id = ? WHERE id = ?').run(st.id, req.user.id);
    res.redirect(303, '/cotacoes?ok=loja');
  });

  const storesPage = (req, res, extra = {}, status = 200) => {
    const account = accountInfo(req.user.account_id);
    const list = storesOf(db, req.user.account_id).map((st, i) => ({
      ...st, allowed: storeAllowed(account.limits, i),
      quotes: db.prepare('SELECT COUNT(*) AS c FROM quotes WHERE store_id = ?').get(st.id).c,
      members: db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ? AND store_id = ?').get(req.user.account_id, st.id).c,
    }));
    const ok = {
      criada: 'Loja criada. Troque de loja no alto da tela para montar as cotações dela.', salva: 'Nome salvo.', excluida: 'Loja excluída.',
      entrega: 'Dados de entrega salvos. Eles já aparecem no link do fornecedor e nos pedidos desta loja.',
    }[req.query.ok] || null;
    send(res, {
      title: 'Lojas', user: req.user, flash: ok,
      body: v.storesPage({ stores: list, account, limit: storeLimit(account.limits), proLabel: ps().plans.pro.label, ...extra }),
    }, status);
  };

  app.get('/lojas', needLogin, ownerOnly, (req, res) => storesPage(req, res));

  app.post('/lojas', needLogin, ownerOnly, (req, res) => {
    const name = clean(req.body.name, 80);
    const account = accountInfo(req.user.account_id);
    const limit = storeLimit(account.limits);
    const count = storesOf(db, req.user.account_id).length;
    let error = null;
    if (!name) error = 'Dê um nome à loja.';
    else if (limit != null && count >= limit) {
      error = limit === 1 ? `O plano ${account.limits.label} tem uma loja só. Assine o ${ps().plans.pro.label} para cadastrar filiais.`
        : `O plano ${account.limits.label} permite até ${limit} lojas.`;
    }
    if (error) return storesPage(req, res, { error, value: name }, 400);
    const id = db.prepare('INSERT INTO stores (account_id, name) VALUES (?, ?)').run(req.user.account_id, name).lastInsertRowid;
    logActivity(db, { user: req.user, storeId: id, action: 'loja_criada', detail: name });
    res.redirect(303, '/lojas?ok=criada');
  });

  const loadStore = (req, res, next) => {
    const st = db.prepare('SELECT * FROM stores WHERE id = ? AND account_id = ?').get(Number(req.params.sid), req.user.account_id);
    if (!st) return notFound(req, res);
    req.store = st;
    next();
  };

  app.post('/lojas/:sid', needLogin, ownerOnly, loadStore, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name && name !== req.store.name) {
      db.prepare('UPDATE stores SET name = ? WHERE id = ?').run(name, req.store.id);
      logActivity(db, { user: req.user, storeId: req.store.id, action: 'loja_renomeada', detail: `${req.store.name} → ${name}` });
    }
    res.redirect(303, '/lojas?ok=salva');
  });

  // Endereço, horário de recebimento e recado para a entrega: vão no link do fornecedor e no pedido.
  app.post('/lojas/:sid/entrega', needLogin, ownerOnly, loadStore, (req, res) => {
    const doc = String(req.body.doc ?? '').replace(/\D/g, '');
    if (doc && doc.length !== 11 && doc.length !== 14) {
      return storesPage(req, res, { error: 'O CNPJ precisa ter 14 números (ou o CPF, 11). Deixe em branco se não quiser informar.', errorStore: req.store.id }, 400);
    }
    db.prepare('UPDATE stores SET doc = ?, phone = ?, address = ?, hours = ?, delivery_note = ? WHERE id = ?').run(
      doc, clean(req.body.phone, 30), clean(req.body.address, 200), clean(req.body.hours, 120), clean(req.body.delivery_note, 200), req.store.id,
    );
    logActivity(db, { user: req.user, storeId: req.store.id, action: 'loja_entrega', detail: req.store.name });
    res.redirect(303, '/lojas?ok=entrega');
  });

  app.post('/lojas/:sid/excluir', needLogin, ownerOnly, loadStore, (req, res) => {
    const all = storesOf(db, req.user.account_id);
    const hasQuotes = db.prepare('SELECT 1 FROM quotes WHERE store_id = ? LIMIT 1').get(req.store.id);
    if (all[0].id === req.store.id) return storesPage(req, res, { error: 'A loja principal não pode ser excluída.' }, 400);
    if (hasQuotes) return storesPage(req, res, { error: `A loja ${req.store.name} tem cotações. Exclua as cotações dela antes.` }, 400);
    const members = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id = ? AND store_id = ?').get(req.user.account_id, req.store.id).c;
    if (members) return storesPage(req, res, { error: `Há pessoas da equipe só na loja ${req.store.name}. Mude a loja delas em Equipe antes de excluir.` }, 400);
    db.transaction(() => {
      db.prepare('DELETE FROM team_invites WHERE store_id = ?').run(req.store.id);
      db.prepare('DELETE FROM stores WHERE id = ?').run(req.store.id);
    })();
    logActivity(db, { user: req.user, storeId: null, action: 'loja_excluida', detail: req.store.name });
    res.redirect(303, '/lojas?ok=excluida');
  });

  // ---------- Registro de atividade ----------

  app.get('/atividade', needLogin, needLog, (req, res) => {
    const people = db.prepare('SELECT id, name FROM users WHERE id = ? OR owner_id = ? ORDER BY name').all(req.user.account_id, req.user.account_id);
    const who = people.find((p) => p.id === Number(req.query.pessoa)) || null;
    const filter = { storeIds: req.user.storeFilter, userId: who ? who.id : null };
    const pager = pageOf(req.query.pagina, countActivity(db, req.user.account_id, filter), 100);
    const list = listActivity(db, req.user.account_id, { ...filter, limit: pager.size, offset: pager.offset });
    send(res, { title: 'Atividade', user: req.user, body: v.activityPage({ list, people, who, pager, multiStore: req.user.allStores.length > 1 }) });
  });
}

module.exports = { registerLojas };
