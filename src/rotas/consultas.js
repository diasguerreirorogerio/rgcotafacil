'use strict';

// Fornecedores, histórico de preços, economia, produtos, tela Conta e relatórios.

const { productSummary, supplierStats } = require('../core/history');
const { historyRows } = require('../history');
const { parseMoney, parseQty, UNITS } = require('../core/money');
const { mergeProducts, currentNames } = require('../juntar');
const { rememberProducts, listProducts, categoryMap, usedCategories } = require('../products');
const { logActivity } = require('../activity');
const { groupByCategory } = require('../core/categories');
const { pageOf, searchText, matches, href } = require('../core/paging');
const { ratingsFor } = require('../orders');
const { cleanCategory, categoryChoices } = require('../core/categories');
const reports = require('../core/reports');
const { lineTotal } = require('../core/money');
const { itemKey } = require('../core/history');
const { csvMoney, csvNumber } = require('../core/csv');
const { savingsSummary } = require('../core/savings');
const { sqlToDate, spMonth, shiftMonth, spMonthRange, isMonth } = require('../core/dates');

function registerConsultas(app, ctx) {
  const { db, cfg, mail, accountInfo, send, baseUrl, needLogin, notFound, addSupplier, sendCsv, v, clean } = ctx;

  // ---------- Fornecedores cadastrados ----------

  const importedText = (n, all) => `${n === 1 ? '1 fornecedor novo cadastrado' : `${n} fornecedores novos cadastrados`}.${all > n ? ` ${all - n === 1 ? 'O outro já estava' : `Os outros ${all - n} já estavam`} na lista.` : ''}`;
  app.get('/fornecedores', needLogin, (req, res) => {
    const suppliers = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM invites i WHERE i.supplier_id = s.id) AS uses
      FROM suppliers s WHERE s.user_id = ? ORDER BY s.name`).all(req.user.account_id);
    send(res, {
      title: 'Fornecedores', user: req.user,
      flash: req.query.ok === 'importados' ? importedText(Number(req.query.n) || 0, Number(req.query.t) || 0) : { portal: 'Link do portal pronto. Copie e mande ao fornecedor.', portal_off: 'Portal desligado. O link antigo não abre mais.', repetido: 'Esse fornecedor já estava na lista, então não foi cadastrado de novo.' }[req.query.ok] || null,
      body: v.suppliersBook({
        suppliers, ratings: ratingsFor(db, req.user.account_id), baseUrl: baseUrl(req), shop: req.user.shop_name, canEdit: req.user.perms.edit,
      }),
    });
  });

  app.post('/fornecedores', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    const r = name ? addSupplier(req.user.account_id, name, clean(req.body.phone, 30)) : null;
    res.redirect(r && r.repeated ? `/fornecedores?ok=repetido#fornecedor-${r.id}` : '/fornecedores');
  });

  app.post('/fornecedores/:sid', needLogin, (req, res) => {
    const name = clean(req.body.name, 80);
    if (name) {
      db.prepare('UPDATE suppliers SET name = ?, phone = ? WHERE id = ? AND user_id = ?')
        .run(name, clean(req.body.phone, 30), Number(req.params.sid), req.user.account_id);
    }
    res.redirect('/fornecedores');
  });

  app.post('/fornecedores/:sid/excluir', needLogin, (req, res) => {
    // Só apaga quem não está em nenhuma cotação, para não sumir com respostas.
    db.prepare(`DELETE FROM suppliers WHERE id = ? AND user_id = ?
      AND NOT EXISTS (SELECT 1 FROM invites WHERE supplier_id = suppliers.id)`).run(Number(req.params.sid), req.user.account_id);
    res.redirect('/fornecedores');
  });

  // ---------- Histórico de preços ----------

  app.get('/historico', needLogin, (req, res) => {
    const all = productSummary(historyRows(db, req.user.account_id, null, req.user.storeFilter));
    const q = searchText(req.query.q);
    const found = all.filter((p) => matches(`${p.name} ${p.last ? p.last.supplier_name : ''}`, q));
    const pager = pageOf(req.query.pagina, found.length, 100);
    send(res, {
      title: 'Histórico de preços', user: req.user,
      body: v.historyIndex({ products: found.slice(pager.offset, pager.offset + pager.size), total: all.length, q, pager }),
    });
  });

  app.get('/historico.csv', needLogin, (req, res) => {
    const rows = [['Data', 'Cotação', 'Produto', 'Unidade', 'Quantidade', 'Fornecedor', 'Preço', 'Comprado']];
    for (const r of historyRows(db, req.user.account_id, null, req.user.storeFilter)) {
      const d = sqlToDate(r.recorded_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      rows.push([d, r.quote_title, r.item_name, r.unit, csvNumber(r.qty), r.supplier_name, csvMoney(r.price_cents), r.bought ? 'sim' : 'não']);
    }
    sendCsv(res, 'historico-de-precos.csv', rows);
  });

  // ---------- Economia ----------

  app.get('/economia', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const month = isMonth(req.query.mes) && req.query.mes <= current ? req.query.mes : current;
    const first = shiftMonth(month, -5);
    const [from] = spMonthRange(first);
    const [, to] = spMonthRange(month);
    // Notas fiscais não entram: a economia compara preços cotados, e a nota tem um preço só.
    const rows = historyRows(db, req.user.account_id, null, req.user.storeFilter)
      .filter((r) => r.source !== 'nfe' && r.recorded_at >= from && r.recorded_at < to);
    const byMonth = new Map();
    for (const r of rows) {
      const m = spMonth(sqlToDate(r.recorded_at));
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push(r);
    }
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const m = shiftMonth(month, -i);
      months.push({ month: m, ...savingsSummary(byMonth.get(m) || []) });
    }
    send(res, {
      title: 'Economia', user: req.user,
      body: v.savingsPage({ month, current, summary: months[months.length - 1], months }),
    });
  });

  // ---------- Lista de produtos ----------

  const productsPage = (req, res, extra = {}, status = 200) => {
    const all = listProducts(db, req.user.account_id, 5000);
    const active = all.filter((p) => !p.inactive_at);
    const q = searchText(req.query.q);
    const low = req.query.so === 'acabando';
    const isLow = (p) => p.stock_qty != null && p.min_qty != null && p.stock_qty <= p.min_qty;
    // Já na ordem das categorias, para um grupo não se repetir em páginas diferentes sem motivo.
    const found = groupByCategory(active.filter((p) => (!low || isLow(p)) && matches(`${p.name} ${p.category || ''} ${p.barcode || ''}`, q))).flatMap((g) => g.rows);
    const pager = pageOf(req.query.pagina, found.length, 50);
    send(res, {
      title: 'Produtos', user: req.user,
      body: v.productsPage({
        q, low, pager, total: active.length, lowCount: active.filter(isLow).length,
        products: found.slice(pager.offset, pager.offset + pager.size), inactive: all.filter((p) => p.inactive_at),
        categories: categoryChoices(usedCategories(db, req.user.account_id)), ...extra,
      }),
    }, status);
  };

  // Volta para a mesma busca e página de onde a pessoa salvou o produto.
  const productsBack = (req) => {
    const p = new URLSearchParams(typeof req.body.volta === 'string' ? req.body.volta.slice(0, 300) : '');
    return href('/produtos', { q: searchText(p.get('q')), so: p.get('so') === 'acabando' ? 'acabando' : '', pagina: /^\d{1,5}$/.test(p.get('pagina') || '') ? p.get('pagina') : '' });
  };
  const PRODUCT_OK = {
    fora: 'Produto marcado como fora de linha. Ele saiu das sugestões e da lista para pôr na cotação.',
    volta: 'Produto de volta à lista de compras.',
    juntos: 'Já havia um produto com esse nome. Os dois viraram um só, com o estoque somado.',
    existe: 'Já existe outro produto com esse nome e essa unidade, então o nome e a unidade não mudaram: peça ao dono ou a quem aprova para juntar os dois. As outras mudanças foram salvas.',
  };
  app.get('/produtos', needLogin, (req, res) => productsPage(req, res, { saved: PRODUCT_OK[req.query.ok] || null }));

  app.post('/produtos', needLogin, (req, res) => {
    const name = clean(req.body.name, 120);
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) rememberProducts(db, req.user.account_id, currentNames(db, req.user.account_id, [{ name, unit, qty: parseQty(req.body.qty) ?? 1, category: req.body.category }]));
    res.redirect('/produtos');
  });

  app.post('/produtos/:pid(\\d+)', needLogin, (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(req.params.pid), req.user.account_id);
    if (!p) return res.redirect(productsBack(req));
    const name = clean(req.body.name, 120) || p.name;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : p.unit;
    const qty = parseQty(req.body.qty) ?? p.qty;
    const category = req.body.category === undefined ? p.category : cleanCategory(req.body.category);
    const key = itemKey(name, unit);
    // Código de barras, estoque e mínimo: em branco, deixa de controlar.
    const code = String(req.body.barcode ?? p.barcode).replace(/\D/g, '');
    const barcode = /^\d{8,14}$/.test(code) ? code : '';
    const qtyOrNull = (v, old) => (v === undefined ? old : String(v).trim() === '' ? null : (parseQty(v) ?? (String(v).trim() === '0' ? 0 : old)));
    const stock = qtyOrNull(req.body.stock_qty, p.stock_qty);
    const min = qtyOrNull(req.body.min_qty, p.min_qty);
    // Preço-alvo de compra e preço de venda: em branco, tira; valor que não dá para ler, mantém o que estava.
    const centsOrNull = (v, old) => (v === undefined ? old : String(v).trim() === '' ? null : (parseMoney(v) ?? old));
    const target = centsOrNull(req.body.target, p.target_cents);
    const sale = centsOrNull(req.body.sale, p.sale_cents);
    // O nome novo já é de outro produto: os dois viram um só, sem perder o histórico nem o estoque.
    // Sem permissão para juntar, o nome fica como estava.
    const twin = key !== p.item_key ? db.prepare('SELECT id FROM products WHERE account_id = ? AND item_key = ?').get(req.user.account_id, key) : null;
    const join = !!twin && req.user.perms.approve;
    const kept = twin && !join ? { name: p.name, unit: p.unit, key: p.item_key } : { name, unit, key };
    db.transaction(() => {
      if (barcode) db.prepare(`UPDATE products SET barcode = '' WHERE account_id = ? AND barcode = ? AND id != ?`).run(req.user.account_id, barcode, p.id);
      db.prepare(`UPDATE products SET barcode = ?, min_qty = ?, stock_qty = ?,
        stock_updated_at = CASE WHEN COALESCE(stock_qty, -1) != COALESCE(?, -1) THEN datetime('now') ELSE stock_updated_at END WHERE id = ?`)
        .run(barcode, min, stock, stock, p.id);
      db.prepare(`UPDATE products SET target_cents = ?, sale_cents = ?,
        sale_updated_at = CASE WHEN COALESCE(sale_cents, -1) != COALESCE(?, -1) THEN datetime('now') ELSE sale_updated_at END WHERE id = ?`)
        .run(target, sale, sale, p.id);
      if (join) {
        const r = mergeProducts(db, req.user.account_id, p.id, twin.id, { renaming: true });
        logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'produtos_juntados', detail: `${r.keep.name} → ${r.drop.name}` });
      }
      db.prepare('UPDATE products SET name = ?, unit = ?, qty = ?, item_key = ?, category = ? WHERE id = ?').run(kept.name, kept.unit, qty, kept.key, category, p.id);
      // Itens de cotações abertas com o mesmo produto ganham a categoria também.
      if (category !== p.category) {
        db.prepare(`UPDATE items SET category = ? WHERE quote_id IN (SELECT id FROM quotes WHERE user_id = ? AND status = 'aberta')
          AND lower(name) = lower(?) AND unit = ?`).run(category, req.user.account_id, kept.name, kept.unit);
      }
    })();
    res.redirect(twin ? `/produtos?ok=${join ? 'juntos' : 'existe'}&q=${encodeURIComponent(kept.name)}` : productsBack(req));
  });

  app.post('/produtos/:pid(\\d+)/excluir', needLogin, (req, res) => {
    db.prepare('DELETE FROM products WHERE id = ? AND account_id = ?').run(Number(req.params.pid), req.user.account_id);
    res.redirect(productsBack(req));
  });

  app.get('/historico/produto', needLogin, (req, res) => {
    const key = String(req.query.k || '').slice(0, 300);
    const rows = historyRows(db, req.user.account_id, key, req.user.storeFilter);
    if (!rows.length) return notFound(req, res);
    send(res, { title: rows[rows.length - 1].item_name, user: req.user, body: v.historyItem({ rows, stats: supplierStats(rows) }) });
  });

  // ---------- Conta: alerta de preço ----------

  app.get('/conta', needLogin, (req, res) => {
    send(res, {
      title: 'Conta', user: req.user,
      body: v.accountPage({
        user: req.user, account: accountInfo(req.user.account_id), saved: req.query.ok === 'senha' ? 'Senha trocada. Os outros aparelhos foram desconectados.' : req.query.ok ? 'Alterações salvas.' : null, mailOn: mail.enabled(),
        error: req.query.erro === 'limite' ? 'Confira o valor do limite de aprovação (por exemplo 500,00) ou deixe em branco.' : null,
      }),
    });
  });

  // Aviso por e-mail quando um fornecedor responde (cada pessoa liga ou desliga o seu).
  app.post('/conta/avisos', needLogin, (req, res) => {
    db.prepare('UPDATE users SET notify_email = ? WHERE id = ?').run(req.body.notify === 'on' ? 1 : 0, req.user.id);
    res.redirect('/conta?ok=1');
  });

  app.post('/conta/alerta', needLogin, (req, res) => {
    const n = Math.round(Number(String(req.body.pct ?? '').replace(',', '.')));
    if (Number.isFinite(n) && n >= 0 && n <= 100) {
      db.prepare('UPDATE users SET price_alert_pct = ? WHERE id = ?').run(n, req.user.account_id);
    }
    res.redirect('/conta?ok=1');
  });

  // ---------- Relatórios de gasto ----------

  app.get('/relatorios', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const span = req.query.meses === '12' ? 12 : 6;
    const months = [];
    for (let i = span - 1; i >= 0; i--) months.push(shiftMonth(current, -i));
    const [from] = spMonthRange(months[0]);
    const [, to] = spMonthRange(current);
    const storeId = Number(req.query.loja);
    const store = req.user.stores.find((st) => st.id === storeId) || null;
    const ids = store ? [store.id] : req.user.storeFilter;
    const rows = historyRows(db, req.user.account_id, null, ids).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
    const cats = categoryMap(db, req.user.account_id);
    send(res, {
      title: 'Relatórios', user: req.user,
      body: v.reportsPage({
        span, store, stores: req.user.stores, months: reports.byMonth(rows, months),
        suppliers: reports.bySupplier(rows), products: reports.byProduct(rows).slice(0, 30),
        categories: reports.byCategory(rows, (k) => cats.get(k)), total: rows.reduce((a, r) => a + lineTotal(r.price_cents, r.qty), 0),
      }),
    });
  });

  app.get('/relatorios.csv', needLogin, (req, res) => {
    const current = spMonth(cfg.now());
    const span = req.query.meses === '12' ? 12 : 6;
    const [from] = spMonthRange(shiftMonth(current, -(span - 1)));
    const [, to] = spMonthRange(current);
    const rows = historyRows(db, req.user.account_id, null, req.user.storeFilter).filter((r) => r.bought && r.recorded_at >= from && r.recorded_at < to);
    const storeNames = new Map(req.user.allStores.map((st) => [st.id, st.name]));
    const cats = categoryMap(db, req.user.account_id);
    const out = [['Data', 'Loja', 'Origem', 'Produto', 'Categoria', 'Unidade', 'Quantidade', 'Fornecedor', 'Preço', 'Total']];
    for (const r of rows) {
      const d = sqlToDate(r.recorded_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      out.push([d, storeNames.get(r.store_id) || '', r.quote_title, r.item_name, cats.get(r.item_key) || '', r.unit, csvNumber(r.qty), r.supplier_name,
        csvMoney(r.price_cents), csvMoney(lineTotal(r.price_cents, r.qty))]);
    }
    sendCsv(res, `gastos-${span}-meses.csv`, out);
  });
}

module.exports = { registerConsultas };
