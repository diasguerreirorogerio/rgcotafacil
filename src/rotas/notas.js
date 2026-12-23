'use strict';

// Notas fiscais de compra (XML da NF-e).
// O que é registrado depois deste arquivo só existe na hora do pedido: por isso aparece como ctx.nome.

const { parseMoney, UNITS } = require('../core/money');
const { listProducts, usedCategories } = require('../products');
const { logActivity } = require('../activity');
const { parseNfe, NfeError } = require('../core/nfe');
const nfeImport = require('../nfe-import');
const { categoryChoices } = require('../core/categories');
const { sqlToDate } = require('../core/dates');

function registerNotas(app, ctx) {
  const { db, hooks, send, needLogin, notFound, v, clean } = ctx;

  // ---------- Notas fiscais de compra (XML da NF-e) ----------

  const notesPage = (req, res, extra = {}, status = 200) => {
    const list = db.prepare(`SELECT n.*, s.name AS store_name, (SELECT COUNT(*) FROM price_history h WHERE h.nfe_id = n.id) AS lines
      FROM nfe_imports n LEFT JOIN stores s ON s.id = n.store_id WHERE n.account_id = ? AND n.status = 'importada' ORDER BY n.id DESC LIMIT 100`)
      .all(req.user.account_id).filter((n) => !req.user.storeFilter || req.user.storeFilter.includes(n.store_id));
    const ok = { importada: (n) => `Nota importada: ${n === 1 ? '1 preço entrou' : `${n} preços entraram`} no histórico.`, desfeita: () => 'Importação desfeita. Os preços da nota saíram do histórico.' }[req.query.ok];
    send(res, {
      title: 'Notas fiscais', user: req.user, flash: ok ? ok(Number(req.query.n) || 0) : null,
      body: v.notesPage({ list, multiStore: req.user.allStores.length > 1, pendingCount: ctx.compras.pendingInvoiceCount(req.user), ...extra }),
    }, status);
  };

  app.get('/notas', needLogin, (req, res) => notesPage(req, res));

  app.post('/notas', needLogin, (req, res) => {
    let xml = String(req.body.xml || '');
    if (!xml.trim() && req.body.xml_b64) {
      try { xml = Buffer.from(String(req.body.xml_b64), 'base64').toString('utf8'); } catch { xml = ''; }
    }
    if (!xml.trim()) return notesPage(req, res, { error: 'Escolha o arquivo XML da nota ou cole o conteúdo dele.' }, 400);
    let parsed;
    try {
      parsed = parseNfe(xml);
    } catch (err) {
      if (!(err instanceof NfeError)) console.error(err);
      return notesPage(req, res, { error: err instanceof NfeError ? err.message : 'Não deu para ler este arquivo como nota fiscal (NF-e).' }, 400);
    }
    if (!req.user.store) return res.redirect('/notas');
    const r = nfeImport.savePreview(db, { accountId: req.user.account_id, storeId: req.user.store.id, parsed, by: req.user.name });
    if (r.duplicate) return notesPage(req, res, { error: `Esta nota (número ${r.duplicate.number}) já foi importada em ${r.duplicate.imported_at ? sqlToDate(r.duplicate.imported_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'outra vez'}.` }, 409);
    res.redirect(303, `/notas/${r.id}`);
  });

  const loadNote = (req, res, next) => {
    const imp = nfeImport.loadImport(db, Number(req.params.nid), req.user.account_id);
    if (!imp || (req.user.storeFilter && !req.user.storeFilter.includes(imp.store_id))) return notFound(req, res);
    req.note = imp;
    next();
  };

  app.get('/notas/:nid', needLogin, loadNote, (req, res) => {
    const imp = req.note;
    if (imp.status === 'importada') {
      const rows = db.prepare('SELECT * FROM price_history WHERE nfe_id = ? ORDER BY id').all(imp.id);
      return send(res, { title: `Nota ${imp.number}`, user: req.user, body: [v.noteDone({ imp, rows }), hooks.noteExtra(req, imp), ctx.loja.noteCheck(req, imp)] });
    }
    const products = listProducts(db, req.user.account_id, 2000);
    const suppliers = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? ORDER BY name').all(req.user.account_id);
    // Com ?custo=real o preço já vem com IPI, ICMS-ST, frete e outras despesas da nota rateados em cada item.
    const real = req.query.custo === 'real';
    const lines = imp.items.map((line) => ({
      ...line, suggestion: nfeImport.suggestProduct(products, line), priceCents: real && line.realUnitCents != null ? line.realUnitCents : line.unitCents,
    }));
    send(res, {
      title: `Conferir nota ${imp.number}`, user: req.user,
      body: [hooks.noteExtra(req, imp), v.notePreview({
        imp, lines, products, suppliers, supplierMatch: nfeImport.suggestSupplier(suppliers, imp.supplier_name),
        categories: categoryChoices(usedCategories(db, req.user.account_id)),
      }), ctx.loja.noteCheck(req, imp)],
    });
  });

  app.post('/notas/:nid/importar', needLogin, loadNote, (req, res) => {
    const imp = req.note;
    if (imp.status !== 'rascunho') return res.redirect(303, `/notas/${imp.id}`);
    const input = req.body.l && typeof req.body.l === 'object' ? req.body.l : {};
    const choices = imp.items.map((line, i) => {
      const row = input[`l${i}`] && typeof input[`l${i}`] === 'object' ? input[`l${i}`] : {};
      const action = row.acao === 'ignorar' || row.acao === 'novo' ? row.acao : Number.isInteger(Number(row.acao)) && row.acao !== '' ? Number(row.acao) : 'novo';
      return {
        action, unitCents: parseMoney(row.preco) ?? undefined, name: clean(row.nome, 120),
        unit: UNITS.includes(row.unidade) ? row.unidade : line.unit, category: row.categoria,
      };
    });
    const sid = Number(req.body.supplier_id);
    const supplier = Number.isInteger(sid) && sid > 0 ? { id: sid } : { name: clean(req.body.supplier_name, 80) };
    const n = nfeImport.confirmImport(db, imp, { choices, supplier, by: req.user.name });
    logActivity(db, { user: req.user, storeId: imp.store_id, action: 'nota_importada', detail: `nº ${imp.number}, ${imp.supplier_name}` });
    res.redirect(303, `/notas?ok=importada&n=${n}`);
  });

  app.post('/notas/:nid/excluir', needLogin, loadNote, (req, res) => {
    nfeImport.deleteImport(db, req.note);
    res.redirect(303, req.note.status === 'importada' ? '/notas?ok=desfeita' : '/notas');
  });
}

module.exports = { registerNotas };
