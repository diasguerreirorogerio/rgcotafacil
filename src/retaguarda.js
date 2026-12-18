'use strict';

// Décima terceira rodada: compra pela produção, equipamentos da loja, ponto de equilíbrio, calculadora de preço, amostras de
// produtos, procura sem estoque, compras por loja, perdas por fornecedor, reajuste por fornecedor e produtos substitutos.
// Nada aqui manda mensagem a ninguém nem chama fornecedor: cotações nascem sem convite e quem manda o link é a loja.

const {
  productionNeeds, assetRows, fixedForMonth, averageMargin, breakEven, readPct, priceFor, splitPrice, SAMPLE_DECISIONS,
  demandRanking, storeSpend, lossesBySupplier, supplierIncreases, substituteRows,
} = require('./core/workshop');
const { readPositive } = require('./core/counter');
const { pricingRows, unitCost } = require('./core/pricing');
const { historyRows, lastPaidFor } = require('./history');
const { listProducts } = require('./products');
const { itemKey } = require('./core/history');
const { parseMoney, parseQty, formatBRL: R, UNITS } = require('./core/money');
const { spDay, toSqlUtc } = require('./core/dates');
const { addDays, isDay } = require('./core/payterms');
const views = require('./views/retaguarda');

const inList = (list) => list.map(() => '?').join(',') || 'NULL';
const ids = (raw, max = 500) => [...new Set([].concat(raw || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, max);
const brDay = (day) => String(day || '').split('-').reverse().join('/');

function registerRetaguarda(app, ctx) {
  const {
    db, cfg, send, needLogin, notFound, forbidden, clean, logActivity, hooks, createQuote, limitRedirect, addItems,
  } = ctx;
  const today = () => spDay(cfg.now());
  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const needApprove = (req, res, next) => (req.user.perms.approve ? next() : forbidden(req, res, 'Só o dono da conta ou quem aprova compras muda isso.'));
  const activity = (req, action, detail, storeId = null, quoteId = null) => logActivity(db, { user: req.user, accountId: req.user.account_id, storeId, quoteId, action, detail });
  const activeSuppliers = (accountId) => db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(accountId);
  const supplierOf = (accountId, id) => db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(Number(id), accountId);
  const supplierMap = (accountId) => new Map(db.prepare('SELECT id, name FROM suppliers WHERE user_id = ?').all(accountId).map((s) => [s.id, s]));
  const activeProducts = (accountId) => listProducts(db, accountId, 5000).filter((p) => !p.inactive_at)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const productOf = (accountId, id) => db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(Number(id), accountId);
  const productsById = (accountId) => new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(accountId).map((p) => [p.id, p]));
  const storeRows = (u, table, where = '1', args = []) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)})) AND ${where}`).all(u.account_id, ...u.storeIds, ...args) : []);
  const storeRow = (u, table, id) => (u.storeIds.length ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND account_id = ?
    AND (store_id IS NULL OR store_id IN (${inList(u.storeIds)}))`).get(Number(id), u.account_id, ...u.storeIds) : null);
  const settingsOf = (accountId) => db.prepare(`SELECT markup_pct, sale_tax_pct, card_fee_pct, other_fee_pct, net_margin_pct, break_even_margin_pct
    FROM users WHERE id = ?`).get(accountId) || {};
  const categoryPctsOf = (accountId) => new Map(db.prepare('SELECT category, pct FROM category_markups WHERE account_id = ?').all(accountId).map((r) => [r.category, r.pct]));
  const bought = (u) => historyRows(db, u.account_id, null, u.storeFilter).filter((r) => r.bought);
  const fromMonths = (months) => addDays(today(), -Math.round(months * 30.4));
  const monthsOf = (raw, list = [3, 6, 12], def = 6) => (list.includes(Number(raw)) ? Number(raw) : def);
  const findProduct = (accountId, name) => db.prepare('SELECT * FROM products WHERE account_id = ? AND lower(name) = lower(?) ORDER BY inactive_at IS NOT NULL, used_at DESC LIMIT 1')
    .get(accountId, name);

  // ---------- 1. Compra pela produção ----------

  const recipeList = (accountId) => db.prepare('SELECT * FROM recipes WHERE account_id = ? ORDER BY name COLLATE NOCASE').all(accountId);
  const recipeItems = (id) => db.prepare('SELECT * FROM recipe_items WHERE recipe_id = ? ORDER BY id').all(id);
  const plansFrom = (accountId, src) => recipeList(accountId).map((recipe) => ({ recipe, make: readPositive(src[`make_${recipe.id}`], 1000000) }));

  app.get('/producao', needLogin, (req, res) => {
    const u = req.user;
    const plans = plansFrom(u.account_id, req.query);
    const chosen = plans.filter((p) => p.make);
    const useStock = req.query.calc ? req.query.estoque === '1' : true;
    const result = chosen.length ? productionNeeds(chosen.map((p) => ({ ...p, items: recipeItems(p.recipe.id) })), productsById(u.account_id), { useStock }) : null;
    send(res, {
      title: 'Compra pela produção', user: u,
      body: views.productionPage({
        plans, result, useStock, calc: !!req.query.calc, canQuote: !!u.perms.edit && !!u.store,
        error: req.query.erro === 'nada' ? 'Marque pelo menos um ingrediente com quantidade maior que zero.'
          : req.query.calc && !chosen.length ? 'Escreva quanto vai produzir de pelo menos uma ficha.' : null,
      }),
    });
  });

  app.post('/producao/cotacao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/producao');
    const chosen = ids(req.body.sel, 300);
    const products = chosen.length ? db.prepare(`SELECT * FROM products WHERE account_id = ? AND id IN (${inList(chosen)}) ORDER BY name`).all(u.account_id, ...chosen) : [];
    const items = products.map((p) => ({ name: p.name, unit: p.unit, qty: parseQty(req.body[`qty_${p.id}`]), category: p.category }))
      .filter((it) => it.qty > 0);
    if (!items.length) return res.redirect(303, '/producao?erro=nada');
    const title = clean(req.body.title, 80) || `Produção ${brDay(today()).slice(0, 5)}`;
    const r = createQuote(u.account_id, u.store.id, title, (id) => addItems(id, u.account_id, items));
    if (r.error) return limitRedirect(res, r);
    activity(req, 'cotacao_producao', `${items.length} ${items.length === 1 ? 'ingrediente' : 'ingredientes'}`, u.store.id, r.id);
    res.redirect(303, `/cotacoes/${r.id}`);
  });

  // ---------- 2. Equipamentos da loja ----------

  const servicesOf = (assetIds) => (assetIds.length ? db.prepare(`SELECT * FROM asset_services WHERE asset_id IN (${inList(assetIds)})`).all(...assetIds) : []);
  const assetsOf = (u) => {
    const assets = storeRows(u, 'store_assets');
    return assetRows(assets, servicesOf(assets.map((a) => a.id)), today());
  };
  const ASSET_OK = {
    salvo: 'Equipamento anotado.', editado: 'Equipamento salvo.', servico: 'Manutenção anotada. A próxima já foi recalculada.', servico_apagado: 'Manutenção apagada.',
    baixa: 'Equipamento marcado como fora de uso.', volta: 'Equipamento de volta à lista.', apagado: 'Equipamento apagado.',
  };
  const readAsset = (body) => {
    const name = clean(body.name, 80);
    const bought = String(body.bought_on || '').trim();
    const warranty = String(body.warranty_until || '').trim();
    const costRaw = String(body.cost || '').trim();
    const cost = costRaw ? parseMoney(costRaw) : null;
    const everyRaw = String(body.service_every_days || '').trim();
    const every = everyRaw ? Number(everyRaw) : null;
    const ok = name && (!bought || (isDay(bought) && bought <= today())) && (!warranty || (isDay(warranty) && (!bought || warranty >= bought)))
      && (!costRaw || (cost != null && cost >= 0)) && (!everyRaw || (Number.isInteger(every) && every > 0 && every <= 3650));
    return ok ? {
      name, brand: clean(body.brand, 60), serial: clean(body.serial, 60), bought_on: bought || null, cost_cents: cost, seller: clean(body.seller, 80),
      warranty_until: warranty || null, service_every_days: every, note: clean(body.note, 300),
    } : null;
  };
  const ASSET_ERROR = 'Confira o equipamento: o nome é obrigatório, a compra não pode ser depois de hoje, a garantia vem depois da compra e a manutenção é a cada um número de dias (como 90).';

  app.get('/equipamentos', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Equipamentos da loja', user: u,
      body: views.assetsPage({ rows: assetsOf(u), today: today(), canEdit: !!u.perms.edit, saved: ASSET_OK[req.query.ok] || null, error: req.query.erro ? ASSET_ERROR : null }),
    });
  });

  app.post('/equipamentos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const a = readAsset(req.body);
    if (!a || db.prepare('SELECT COUNT(*) AS c FROM store_assets WHERE account_id = ?').get(u.account_id).c >= 500) return res.redirect(303, '/equipamentos?erro=1');
    const r = db.prepare(`INSERT INTO store_assets (account_id, store_id, name, brand, serial, bought_on, cost_cents, seller, warranty_until, service_every_days, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store ? u.store.id : null, a.name, a.brand, a.serial, a.bought_on, a.cost_cents, a.seller,
      a.warranty_until, a.service_every_days, a.note, u.name);
    activity(req, 'equipamento_anotado', a.name, u.store ? u.store.id : null);
    res.redirect(303, `/equipamentos/${r.lastInsertRowid}?ok=salvo`);
  });

  app.get('/equipamentos/:aid(\\d+)', needLogin, (req, res) => {
    const u = req.user;
    const a = storeRow(u, 'store_assets', req.params.aid);
    if (!a) return notFound(req, res);
    const [row] = assetRows([a], servicesOf([a.id]), today());
    send(res, {
      title: a.name, user: u,
      body: views.assetPage({
        row, today: today(), canEdit: !!u.perms.edit, canDelete: !!u.perms.approve, saved: ASSET_OK[req.query.ok] || null,
        error: req.query.erro === 'servico' ? 'Confira a manutenção: o dia não pode ser depois de hoje e o valor, se tiver, é em reais (como 150,00).' : req.query.erro ? ASSET_ERROR : null,
      }),
    });
  });

  app.post('/equipamentos/:aid(\\d+)', needLogin, needEdit, (req, res) => {
    const a0 = storeRow(req.user, 'store_assets', req.params.aid);
    if (!a0) return notFound(req, res);
    const a = readAsset(req.body);
    if (!a) return res.redirect(303, `/equipamentos/${a0.id}?erro=1`);
    db.prepare(`UPDATE store_assets SET name = ?, brand = ?, serial = ?, bought_on = ?, cost_cents = ?, seller = ?, warranty_until = ?, service_every_days = ?, note = ?
      WHERE id = ?`).run(a.name, a.brand, a.serial, a.bought_on, a.cost_cents, a.seller, a.warranty_until, a.service_every_days, a.note, a0.id);
    res.redirect(303, `/equipamentos/${a0.id}?ok=editado`);
  });

  app.post('/equipamentos/:aid(\\d+)/manutencao', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const a = storeRow(u, 'store_assets', req.params.aid);
    if (!a) return notFound(req, res);
    const day = String(req.body.done_on || '').trim() || today();
    const costRaw = String(req.body.cost || '').trim();
    const cost = costRaw ? parseMoney(costRaw) : null;
    const kind = req.body.kind === 'conserto' ? 'conserto' : 'preventiva';
    if (!isDay(day) || day > today() || (costRaw && !(cost != null && cost >= 0))
      || db.prepare('SELECT COUNT(*) AS c FROM asset_services WHERE asset_id = ?').get(a.id).c >= 300) return res.redirect(303, `/equipamentos/${a.id}?erro=servico#manutencao`);
    db.prepare('INSERT INTO asset_services (asset_id, done_on, kind, cost_cents, provider, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(a.id, day, kind, cost, clean(req.body.provider, 80), clean(req.body.note, 300), u.name);
    activity(req, 'equipamento_manutencao', `${a.name}: ${kind === 'conserto' ? 'conserto' : 'manutenção'}${cost ? `, ${R(cost)}` : ''}`, a.store_id);
    res.redirect(303, `/equipamentos/${a.id}?ok=servico`);
  });

  app.post('/equipamentos/:aid(\\d+)/manutencao/:sid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const a = storeRow(req.user, 'store_assets', req.params.aid);
    if (!a) return notFound(req, res);
    db.prepare('DELETE FROM asset_services WHERE id = ? AND asset_id = ?').run(Number(req.params.sid), a.id);
    res.redirect(303, `/equipamentos/${a.id}?ok=servico_apagado`);
  });

  app.post('/equipamentos/:aid(\\d+)/baixa', needLogin, needEdit, (req, res) => {
    const a = storeRow(req.user, 'store_assets', req.params.aid);
    if (!a) return notFound(req, res);
    const back = req.body.volta === '1';
    db.prepare('UPDATE store_assets SET retired_on = ? WHERE id = ?').run(back ? null : today(), a.id);
    res.redirect(303, `/equipamentos/${a.id}?ok=${back ? 'volta' : 'baixa'}`);
  });

  app.post('/equipamentos/:aid(\\d+)/apagar', needLogin, needApprove, (req, res) => {
    const a = storeRow(req.user, 'store_assets', req.params.aid);
    if (!a) return notFound(req, res);
    db.prepare('DELETE FROM store_assets WHERE id = ?').run(a.id);
    res.redirect(303, '/equipamentos?ok=apagado');
  });

  // ---------- 3. Ponto de equilíbrio ----------

  const feesOf = (s) => (s.sale_tax_pct || 0) + (s.card_fee_pct || 0) + (s.other_fee_pct || 0);
  const breakEvenOf = (u) => {
    const day = today();
    const month = day.slice(0, 7);
    const settings = settingsOf(u.account_id);
    const bills = fixedForMonth(storeRows(u, 'fixed_bills'), month);
    const extras = storeRows(u, 'break_even_costs').sort((a, b) => b.amount_cents - a.amount_cents || a.id - b.id);
    const fixed = bills.reduce((t, b) => t + b.amount_cents, 0) + extras.reduce((t, c) => t + c.amount_cents, 0);
    const pricing = pricingRows(activeProducts(u.account_id), lastPaidFor(db, u.account_id), { defaultPct: settings.markup_pct ?? 30, categoryPcts: categoryPctsOf(u.account_id) });
    const avg = averageMargin(pricing);
    const marginPct = settings.break_even_margin_pct ?? avg.pct;
    const sold = u.storeIds.length ? db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s, COUNT(*) AS n FROM daily_sales WHERE account_id = ?
      AND store_id IN (${inList(u.storeIds)}) AND day >= ? AND day <= ?`).get(u.account_id, ...u.storeIds, `${month}-01`, day) : { s: 0, n: 0 };
    return {
      bills, extras, settings, avg, marginPct, manualMargin: settings.break_even_margin_pct != null, feesPct: feesOf(settings), salesDays: sold.n,
      result: breakEven({ fixed, marginPct, feesPct: feesOf(settings), sold: sold.s, today: day }),
    };
  };
  const BE_OK = { custo: 'Custo anotado.', custo_apagado: 'Custo tirado.', margem: 'Margem salva.', margem_auto: 'A margem volta a vir dos preços de venda.' };

  app.get('/ponto-equilibrio', needLogin, (req, res) => {
    const u = req.user;
    send(res, {
      title: 'Ponto de equilíbrio', user: u,
      body: views.breakEvenPage({
        ...breakEvenOf(u), today: today(), canEdit: !!u.perms.edit, canSet: !!u.perms.approve, saved: BE_OK[req.query.ok] || null,
        error: { custo: 'Escreva o nome do custo e um valor por mês maior que zero.', margem: 'A margem é uma porcentagem maior que 0 e menor que 100, como 28,5.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/ponto-equilibrio/custos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    const amount = parseMoney(req.body.amount);
    if (!name || !(amount > 0) || db.prepare('SELECT COUNT(*) AS c FROM break_even_costs WHERE account_id = ?').get(u.account_id).c >= 100) {
      return res.redirect(303, '/ponto-equilibrio?erro=custo');
    }
    db.prepare('INSERT INTO break_even_costs (account_id, store_id, name, amount_cents, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(u.account_id, req.body.loja === 'todas' || !u.store ? null : u.store.id, name, amount, u.name);
    res.redirect(303, '/ponto-equilibrio?ok=custo');
  });

  app.post('/ponto-equilibrio/custos/:cid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const c = storeRow(req.user, 'break_even_costs', req.params.cid);
    if (!c) return notFound(req, res);
    db.prepare('DELETE FROM break_even_costs WHERE id = ?').run(c.id);
    res.redirect(303, '/ponto-equilibrio?ok=custo_apagado');
  });

  app.post('/ponto-equilibrio/margem', needLogin, needApprove, (req, res) => {
    const raw = String(req.body.margin || '').trim();
    const pct = raw ? readPct(raw) : null;
    if (raw && !(pct > 0)) return res.redirect(303, '/ponto-equilibrio?erro=margem');
    db.prepare('UPDATE users SET break_even_margin_pct = ? WHERE id = ?').run(pct, req.user.account_id);
    res.redirect(303, `/ponto-equilibrio?ok=${pct ? 'margem' : 'margem_auto'}`);
  });

  // ---------- 4. Calculadora de preço ----------

  const calcInput = (u, q) => {
    const s = settingsOf(u.account_id);
    const pick = (name, saved) => (q[name] != null && String(q[name]).trim() !== '' ? readPct(q[name]) : saved ?? 0);
    const product = q.produto ? productOf(u.account_id, q.produto) : null;
    const last = product ? (lastPaidFor(db, u.account_id).get(product.item_key) || null) : null;
    const costRaw = String(q.custo || '').trim();
    const cost = costRaw ? parseMoney(costRaw) : product && last ? unitCost(product, last.price_cents) : null;
    const priceRaw = String(q.preco || '').trim();
    return {
      product, last, cost, costRaw, priceRaw, price: priceRaw ? parseMoney(priceRaw) : product ? product.sale_cents : null,
      taxPct: pick('imposto', s.sale_tax_pct), cardPct: pick('cartao', s.card_fee_pct), otherPct: pick('outras', s.other_fee_pct),
      marginPct: pick('margem', s.net_margin_pct ?? 10), settings: s,
    };
  };

  app.get('/calculadora-preco', needLogin, (req, res) => {
    const u = req.user;
    const input = calcInput(u, req.query);
    const pctsOk = [input.taxPct, input.cardPct, input.otherPct, input.marginPct].every((n) => n != null);
    const costOk = input.cost != null && input.cost > 0;
    const result = pctsOk && costOk ? priceFor(input) : null;
    const current = pctsOk && costOk && input.price > 0 ? { price: input.price, ...splitPrice({ ...input, price: input.price }) } : null;
    const asked = req.query.custo != null || req.query.produto != null;
    send(res, {
      title: 'Calculadora de preço', user: u,
      body: views.calculatorPage({
        ...input, result, current, products: activeProducts(u.account_id), canSave: !!u.perms.edit, canSet: !!u.perms.approve,
        saved: { padrao: 'Porcentagens salvas. Elas abrem a calculadora e entram no ponto de equilíbrio.', preco: 'Preço de venda salvo no produto.' }[req.query.ok] || null,
        error: req.query.erro === 'padrao' ? 'As porcentagens vão de 0 a 99,9 e, somadas, ficam abaixo de 100.'
          : req.query.erro === 'preco' ? 'Escolha o produto e um preço maior que zero.'
            : !pctsOk ? 'As porcentagens vão de 0 a 99,9, como 6 ou 4,5.'
              : asked && !costOk ? (input.product && !input.costRaw ? 'Este produto ainda não tem compra no histórico. Escreva o custo.' : 'Escreva o custo, como 12,50.')
                : result && result.error === 'soma' ? 'Impostos, taxas e margem somam 100% ou mais: não há preço que pague tudo isso. Baixe alguma porcentagem.' : null,
      }),
    });
  });

  app.post('/calculadora-preco/padrao', needLogin, needApprove, (req, res) => {
    const vals = ['imposto', 'cartao', 'outras', 'margem'].map((k) => readPct(req.body[k]));
    if (vals.some((v) => v == null) || vals.reduce((t, v) => t + v, 0) >= 100) return res.redirect(303, '/calculadora-preco?erro=padrao');
    db.prepare('UPDATE users SET sale_tax_pct = ?, card_fee_pct = ?, other_fee_pct = ?, net_margin_pct = ? WHERE id = ?').run(...vals, req.user.account_id);
    activity(req, 'calculadora_padrao', `impostos ${vals[0]}%, cartão ${vals[1]}%, outras ${vals[2]}%, margem ${vals[3]}%`.replace(/\./g, ','));
    res.redirect(303, '/calculadora-preco?ok=padrao');
  });

  app.post('/calculadora-preco/salvar', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = productOf(u.account_id, req.body.product_id);
    const price = parseMoney(req.body.price);
    if (!p || !(price > 0) || price > 100000000) return res.redirect(303, '/calculadora-preco?erro=preco');
    db.prepare(`UPDATE products SET sale_cents = ?, sale_updated_at = CASE WHEN COALESCE(sale_cents, -1) != ? THEN datetime('now') ELSE sale_updated_at END
      WHERE id = ?`).run(price, price, p.id);
    activity(req, 'preco_calculadora', `${p.name}: ${R(price)}`);
    res.redirect(303, `/calculadora-preco?produto=${p.id}&ok=preco`);
  });

  // ---------- 5. Amostras de produtos ----------

  const SAMPLE_OK = { salva: 'Amostra anotada.', avaliada: 'Avaliação salva.', aprovada: 'Amostra aprovada.', cadastrada: 'Amostra aprovada e produto posto na lista de produtos.',
    recusada: 'Amostra recusada.', pendente: 'Amostra de volta para em teste.', apagada: 'Amostra apagada.' };

  app.get('/amostras', needLogin, (req, res) => {
    const u = req.user;
    const rows = storeRows(u, 'product_samples').sort((a, b) => b.received_on.localeCompare(a.received_on) || b.id - a.id);
    send(res, {
      title: 'Amostras de produtos', user: u,
      body: views.samplesPage({
        rows, suppliers: supplierMap(u.account_id), supplierList: activeSuppliers(u.account_id), today: today(), canEdit: !!u.perms.edit,
        saved: SAMPLE_OK[req.query.ok] || null,
        error: req.query.erro ? 'Confira a amostra: o nome do produto é obrigatório, o dia em que chegou não pode ser depois de hoje e o preço oferecido, se tiver, é maior que zero.' : null,
      }),
    });
  });

  app.post('/amostras', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    const s = req.body.supplier_id ? supplierOf(u.account_id, req.body.supplier_id) : null;
    const day = String(req.body.received_on || '').trim() || today();
    const priceRaw = String(req.body.offered || '').trim();
    const price = priceRaw ? parseMoney(priceRaw) : null;
    if (!name || (req.body.supplier_id && !s) || !isDay(day) || day > today() || (priceRaw && !(price > 0))
      || db.prepare("SELECT COUNT(*) AS c FROM product_samples WHERE account_id = ? AND decision = 'pendente'").get(u.account_id).c >= 300) {
      return res.redirect(303, '/amostras?erro=1');
    }
    db.prepare(`INSERT INTO product_samples (account_id, store_id, supplier_id, name, unit, offered_cents, received_on, comment, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.account_id, u.store ? u.store.id : null, s ? s.id : null, name, UNITS.includes(req.body.unit) ? req.body.unit : 'unidade',
      price, day, clean(req.body.comment, 300), u.name);
    activity(req, 'amostra_anotada', `${name}${s ? ` (${s.name})` : ''}`, u.store ? u.store.id : null);
    res.redirect(303, '/amostras?ok=salva');
  });

  app.post('/amostras/:sid(\\d+)/avaliar', needLogin, needEdit, (req, res) => {
    const s = storeRow(req.user, 'product_samples', req.params.sid);
    if (!s) return notFound(req, res);
    const rating = Number(req.body.rating);
    db.prepare('UPDATE product_samples SET rating = ?, comment = ? WHERE id = ?')
      .run(Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null, clean(req.body.comment, 300), s.id);
    res.redirect(303, `/amostras?ok=avaliada#amostra-${s.id}`);
  });

  app.post('/amostras/:sid(\\d+)/decidir', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const s = storeRow(u, 'product_samples', req.params.sid);
    if (!s) return notFound(req, res);
    const decision = Object.keys(SAMPLE_DECISIONS).includes(req.body.decision) ? req.body.decision : null;
    if (!decision) return res.redirect(303, '/amostras?erro=1');
    let productId = s.product_id;
    let ok = decision;
    db.transaction(() => {
      if (decision === 'aprovada' && req.body.cadastrar === '1' && !productId) {
        const key = itemKey(s.name, s.unit);
        db.prepare('INSERT OR IGNORE INTO products (account_id, item_key, name, unit, qty) VALUES (?, ?, ?, ?, 1)').run(u.account_id, key, s.name, s.unit);
        const p = db.prepare('SELECT id FROM products WHERE account_id = ? AND item_key = ?').get(u.account_id, key);
        productId = p.id;
        if (s.supplier_id) db.prepare('UPDATE products SET preferred_supplier_id = COALESCE(preferred_supplier_id, ?) WHERE id = ?').run(s.supplier_id, p.id);
        ok = 'cadastrada';
      }
      db.prepare('UPDATE product_samples SET decision = ?, decided_on = ?, decided_by = ?, product_id = ? WHERE id = ?')
        .run(decision, decision === 'pendente' ? null : today(), decision === 'pendente' ? '' : u.name, productId, s.id);
    })();
    if (decision !== 'pendente') activity(req, 'amostra_decidida', `${s.name}: ${SAMPLE_DECISIONS[decision].toLocaleLowerCase('pt-BR')}`, s.store_id);
    res.redirect(303, `/amostras?ok=${ok}#amostra-${s.id}`);
  });

  app.post('/amostras/:sid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const s = storeRow(req.user, 'product_samples', req.params.sid);
    if (!s) return notFound(req, res);
    db.prepare('DELETE FROM product_samples WHERE id = ?').run(s.id);
    res.redirect(303, '/amostras?ok=apagada');
  });

  // ---------- 6. Procura sem estoque ----------

  app.get('/procuras', needLogin, (req, res) => {
    const u = req.user;
    const days = [7, 30, 90].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const all = storeRows(u, 'lost_demand', 'asked_on >= ?', [addDays(today(), -365)]);
    const recent = all.slice().sort((a, b) => b.asked_on.localeCompare(a.asked_on) || b.id - a.id).slice(0, 20);
    send(res, {
      title: 'Procura sem estoque', user: u,
      body: views.demandPage({
        ranking: demandRanking(all, today(), days), recent, days, products: activeProducts(u.account_id), canEdit: !!u.perms.edit, canNote: !!u.perms.edit && !!u.store,
        saved: { salva: 'Procura anotada.', faltas: (() => { const n = Number(req.query.n) || 0; return `${n === 1 ? '1 produto foi' : `${n} produtos foram`} para a lista de faltas.`; })(), apagada: 'Procura apagada.' }[req.query.ok] || null,
        error: { 1: 'Escreva o nome do produto que o cliente procurou. A quantidade, se tiver, é maior que zero.', nada: 'Marque pelo menos um produto.' }[req.query.erro] || null,
      }),
    });
  });

  app.post('/procuras', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const name = clean(req.body.name, 80);
    const qtyRaw = String(req.body.qty || '').trim();
    const qty = qtyRaw ? parseQty(qtyRaw) : null;
    if (!name || (qtyRaw && !(qty > 0)) || storeRows(u, 'lost_demand', 'asked_on = ?', [today()]).length >= 500) return res.redirect(303, '/procuras?erro=1');
    const p = findProduct(u.account_id, name);
    const unit = p && (!req.body.unit || req.body.unit === 'unidade') ? p.unit : (UNITS.includes(req.body.unit) ? req.body.unit : 'unidade');
    db.prepare('INSERT INTO lost_demand (account_id, store_id, product_id, name, unit, qty, asked_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.account_id, u.store ? u.store.id : null, p ? p.id : null, p ? p.name : name, unit, qty, today(), clean(req.body.note, 120), u.name);
    res.redirect(303, '/procuras?ok=salva');
  });

  app.post('/procuras/faltas', needLogin, needEdit, (req, res) => {
    const u = req.user;
    if (!u.store) return res.redirect(303, '/procuras');
    const days = [7, 30, 90].includes(Number(req.body.dias)) ? Number(req.body.dias) : 30;
    const keys = new Set([].concat(req.body.sel || []).map(String).slice(0, 200));
    const groups = demandRanking(storeRows(u, 'lost_demand', 'asked_on >= ?', [addDays(today(), -365)]), today(), days).filter((g) => keys.has(g.key));
    if (!groups.length) return res.redirect(303, `/procuras?dias=${days}&erro=nada`);
    const ins = db.prepare('INSERT INTO shopping_notes (account_id, store_id, name, qty, unit, note, added_by) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const mark = db.prepare(`UPDATE lost_demand SET noted_at = ? WHERE id = ? AND noted_at IS NULL`);
    const now = toSqlUtc(cfg.now());
    db.transaction(() => {
      for (const g of groups) {
        ins.run(u.account_id, u.store.id, g.name, g.qty > 0 ? g.qty : null, g.unit, `Clientes procuraram ${g.times === 1 ? '1 vez' : `${g.times} vezes`}`, u.name);
        for (const id of g.ids) mark.run(now, id);
      }
    })();
    activity(req, 'procura_faltas', groups.length === 1 ? groups[0].name : `${groups.length} produtos`, u.store.id);
    res.redirect(303, `/procuras?dias=${days}&ok=faltas&n=${groups.length}`);
  });

  app.post('/procuras/:pid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    const d = storeRow(req.user, 'lost_demand', req.params.pid);
    if (!d) return notFound(req, res);
    db.prepare('DELETE FROM lost_demand WHERE id = ?').run(d.id);
    res.redirect(303, '/procuras?ok=apagada');
  });

  // ---------- 7. Compras por loja ----------

  app.get('/compras-lojas', needLogin, (req, res) => {
    const u = req.user;
    const months = monthsOf(req.query.meses, [3, 6, 12], 6);
    const categories = new Map(db.prepare('SELECT item_key, category FROM products WHERE account_id = ?').all(u.account_id)
      .filter((p) => p.category).map((p) => [p.item_key, p.category]));
    const rows = u.storeIds.length ? historyRows(db, u.account_id, null, u.storeIds) : [];
    send(res, {
      title: 'Compras por loja', user: u,
      body: views.storesPage({ data: storeSpend(u.stores, rows, today(), { months, categories }), months, allStores: u.allStores.length }),
    });
  });

  // ---------- 8. Perdas por fornecedor ----------

  app.get('/perdas/fornecedores', needLogin, (req, res) => {
    const u = req.user;
    const months = monthsOf(req.query.meses, [3, 6, 12], 6);
    const from = fromMonths(months);
    const losses = storeRows(u, 'losses', 'lost_on >= ? AND lost_on <= ?', [from, today()]);
    send(res, {
      title: 'Perdas por fornecedor', user: u,
      body: views.lossesBySupplierPage({ data: lossesBySupplier(losses, bought(u), { from, to: today() }), months, from }),
    });
  });

  // ---------- 9. Reajuste por fornecedor ----------

  app.get('/reajuste-fornecedores', needLogin, (req, res) => {
    const u = req.user;
    const months = monthsOf(req.query.meses, [3, 6, 12], 6);
    const from = fromMonths(months);
    send(res, {
      title: 'Reajuste por fornecedor', user: u,
      body: views.increasesPage({ rows: supplierIncreases(bought(u), { from, to: today() }), months, from, open: clean(req.query.fornecedor, 80) }),
    });
  });

  // ---------- 10. Produtos substitutos ----------

  const subsMap = (accountId) => {
    const products = productsById(accountId);
    const map = new Map();
    for (const r of db.prepare('SELECT * FROM product_substitutes WHERE account_id = ? ORDER BY id').all(accountId)) {
      const s = products.get(r.substitute_id);
      if (!s || !products.has(r.product_id)) continue;
      if (!map.has(r.product_id)) map.set(r.product_id, []);
      map.get(r.product_id).push({ ...s, link_id: r.id });
    }
    return { map, products };
  };

  app.get('/produtos/substitutos', needLogin, (req, res) => {
    const u = req.user;
    const { map, products } = subsMap(u.account_id);
    const rows = [...map.entries()].map(([pid, subs]) => ({ product: products.get(pid), subs }))
      .sort((a, b) => a.product.name.localeCompare(b.product.name, 'pt-BR'));
    send(res, {
      title: 'Produtos substitutos', user: u,
      body: views.substitutesPage({
        rows, products: activeProducts(u.account_id), canEdit: !!u.perms.edit,
        saved: { salvo: 'Substituto anotado.', apagado: 'Substituto tirado.' }[req.query.ok] || null,
        error: req.query.erro ? 'Escolha dois produtos diferentes.' : null,
      }),
    });
  });

  app.post('/produtos/substitutos', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const p = productOf(u.account_id, req.body.product_id);
    const s = productOf(u.account_id, req.body.substitute_id);
    if (!p || !s || p.id === s.id || db.prepare('SELECT COUNT(*) AS c FROM product_substitutes WHERE account_id = ?').get(u.account_id).c >= 2000) {
      return res.redirect(303, '/produtos/substitutos?erro=1');
    }
    const ins = db.prepare('INSERT OR IGNORE INTO product_substitutes (account_id, product_id, substitute_id) VALUES (?, ?, ?)');
    db.transaction(() => {
      ins.run(u.account_id, p.id, s.id);
      if (req.body.dois_lados === '1') ins.run(u.account_id, s.id, p.id);
    })();
    activity(req, 'substituto_anotado', `${s.name} no lugar de ${p.name}`);
    res.redirect(303, '/produtos/substitutos?ok=salvo');
  });

  app.post('/produtos/substitutos/:lid(\\d+)/apagar', needLogin, needEdit, (req, res) => {
    db.prepare('DELETE FROM product_substitutes WHERE id = ? AND account_id = ?').run(Number(req.params.lid), req.user.account_id);
    res.redirect(303, '/produtos/substitutos?ok=apagado');
  });

  // Na comparação: itens que ninguém cotou e têm substituto.
  const substituteCard = (req, cmp) => {
    const u = req.user;
    const quote = req.data.quote;
    if (!req.data.offers.length) return '';
    const { map } = subsMap(u.account_id);
    if (!map.size) return '';
    const byKey = new Map(db.prepare('SELECT * FROM products WHERE account_id = ?').all(u.account_id).map((p) => [p.item_key, p]));
    const inQuote = new Set(req.data.items.map((it) => itemKey(it.name, it.unit)));
    const rows = substituteRows(cmp.perItem, byKey, map, inQuote);
    return rows.length ? views.substituteCard({ rows, quoteId: quote.id, canAdd: !!u.perms.edit && quote.status === 'aberta' }) : '';
  };

  app.post('/cotacoes/:qid(\\d+)/substituto', needLogin, needEdit, (req, res) => {
    const u = req.user;
    const quote = db.prepare('SELECT * FROM quotes WHERE id = ? AND user_id = ?').get(Number(req.params.qid), u.account_id);
    if (!quote || !u.storeIds.includes(quote.store_id)) return notFound(req, res);
    const item = db.prepare('SELECT * FROM items WHERE id = ? AND quote_id = ?').get(Number(req.body.item_id), quote.id);
    const sub = productOf(u.account_id, req.body.product_id);
    const original = item ? db.prepare('SELECT * FROM products WHERE account_id = ? AND item_key = ?').get(u.account_id, itemKey(item.name, item.unit)) : null;
    const allowed = original && sub && db.prepare('SELECT 1 FROM product_substitutes WHERE product_id = ? AND substitute_id = ?').get(original.id, sub.id);
    if (quote.status !== 'aberta' || !allowed) return res.redirect(303, `/cotacoes/${quote.id}/comparacao`);
    const exists = db.prepare('SELECT id, name, unit FROM items WHERE quote_id = ?').all(quote.id).some((it) => itemKey(it.name, it.unit) === sub.item_key);
    if (!exists) {
      addItems(quote.id, u.account_id, [{ name: sub.name, unit: sub.unit, qty: sub.unit === item.unit ? item.qty : sub.qty, category: sub.category, note: `No lugar de ${item.name}` }]);
      activity(req, 'substituto_na_cotacao', `${sub.name} no lugar de ${item.name}`, quote.store_id, quote.id);
    }
    res.redirect(303, `/cotacoes/${quote.id}?ok=adicionados&n=1`);
  });

  // ---------- Ligações com as outras telas ----------

  const earlierTodayLinks = hooks.todayLinks;
  const todayLinks = (u) => {
    const rows = assetsOf(u);
    return [
      ...(earlierTodayLinks ? earlierTodayLinks(u) : []),
      { label: 'Equipamentos com manutenção atrasada ou nos próximos 7 dias', href: '/equipamentos', n: rows.filter((r) => r.serviceStatus === 'atrasada' || r.serviceStatus === 'perto').length },
      { label: 'Garantias de equipamentos acabando em 30 dias', href: '/equipamentos', n: rows.filter((r) => r.warranty === 'acaba').length },
      { label: 'Amostras em teste há mais de 14 dias', href: '/amostras', n: storeRows(u, 'product_samples', "decision = 'pendente' AND received_on < ?", [addDays(today(), -14)]).length },
    ];
  };

  return { todayLinks, substituteCard };
}

module.exports = { registerRetaguarda };
