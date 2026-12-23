'use strict';

// Cadastros repetidos: sugere pares de produtos e fornecedores e junta os dois num só.

const { repeatedProducts, repeatedSuppliers } = require('./core/repeated');
const { listProducts } = require('./products');
const { mergeProducts, mergeSuppliers, MergeError } = require('./juntar');
const views = require('./views/cadastros');

function registerCadastros(app, { db, send, needLogin, forbidden, logActivity }) {
  // Juntar não tem volta e mexe em todas as lojas da conta: só quem aprova compras.
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras junta cadastros.'));
  const KINDS = {
    produtos: {
      list: (acc) => listProducts(db, acc, 5000), pairs: repeatedProducts, merge: mergeProducts, action: 'produtos_juntados', back: '/produtos',
      facts(p) {
        const count = (sql, ...a) => db.prepare(sql).get(...a).c;
        return { ...p, history: count('SELECT COUNT(*) AS c FROM price_history WHERE account_id = ? AND item_key = ?', p.account_id, p.item_key) };
      },
    },
    fornecedores: {
      list: (acc) => db.prepare('SELECT * FROM suppliers WHERE user_id = ? ORDER BY name').all(acc), pairs: repeatedSuppliers, merge: mergeSuppliers,
      action: 'fornecedores_juntados', back: '/fornecedores',
      facts(s) {
        const count = (sql) => db.prepare(sql).get(s.id).c;
        return { ...s, invites: count('SELECT COUNT(*) AS c FROM invites WHERE supplier_id = ?'), orders: count('SELECT COUNT(*) AS c FROM orders WHERE supplier_id = ?') };
      },
    },
  };
  const kindOf = (req, res, next) => { req.kind = KINDS[req.params.tipo]; next(); };
  const page = (req, res, extra = {}, status = 200) => {
    const rows = req.kind.list(req.user.account_id);
    send(res, {
      title: 'Cadastros repetidos', user: req.user,
      body: views.repeatedPage({ kind: req.params.tipo, back: req.kind.back, rows: [...rows].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')), pairs: req.kind.pairs(rows), ...extra }),
    }, status);
  };
  const base = '/repetidos/:tipo(produtos|fornecedores)';

  app.get(base, needLogin, needApprove, kindOf, (req, res) => page(req, res, {
    saved: req.query.ok === '1' ? 'Pronto: os dois cadastros agora são um só.' : null,
  }));

  app.get(`${base}/juntar`, needLogin, needApprove, kindOf, (req, res) => {
    const rows = req.kind.list(req.user.account_id);
    const a = rows.find((r) => r.id === Number(req.query.a)); const b = rows.find((r) => r.id === Number(req.query.b));
    if (!a || !b || a === b) return page(req, res, { error: 'Escolha dois cadastros diferentes.' }, 400);
    send(res, { title: 'Juntar cadastros', user: req.user, body: views.mergePage({ kind: req.params.tipo, a: req.kind.facts(a), b: req.kind.facts(b) }) });
  });

  app.post(`${base}/juntar`, needLogin, needApprove, kindOf, (req, res) => {
    let r;
    try {
      r = req.kind.merge(db, req.user.account_id, Number(req.body.fica), Number(req.body.sai));
    } catch (err) {
      if (!(err instanceof MergeError)) throw err;
      return page(req, res, { error: err.message }, 409);
    }
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: req.kind.action, detail: `${r.drop.name} → ${r.keep.name}` });
    res.redirect(303, `/repetidos/${req.params.tipo}?ok=1`);
  });
}

module.exports = { registerCadastros };
