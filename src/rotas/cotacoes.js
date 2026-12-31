'use strict';

// Lista de cotações, itens, fornecedores chamados, comparação e pedido de desconto.
// O que é registrado depois deste arquivo só existe na hora do pedido: por isso aparece como ctx.nome.

const { newToken } = require('../auth');
const { compare } = require('../core/comparison');
const { priceAlerts } = require('../core/history');
const { recordQuoteHistory, clearQuoteHistory, lastPaidFor } = require('../history');
const { monthKey } = require('../core/plans');
const { parseMoney, parseQty, UNITS, formatBRL: R } = require('../core/money');
const { currentNames } = require('../juntar');
const { rememberProducts, listProducts, categoryMap, usedCategories } = require('../products');
const { storesOf, storeAllowed } = require('../stores');
const { logActivity, listActivity } = require('../activity');
const { pageOf, searchText, matches } = require('../core/paging');
const { ratingsFor } = require('../orders');
const { splitPlan } = require('../core/split');
const opViews = require('../views/operacao');
const { cleanCategory, categoryChoices } = require('../core/categories');
const { lineTotal } = require('../core/money');
const { itemKey } = require('../core/history');
const { parsePastedList } = require('../core/import');
const { spLocalToDate, toSqlUtc, sqlToDate, sqlToSpInput, spDeadlineText, spDay } = require('../core/dates');

function registerCotacoes(app, ctx) {
  const { db, cfg, HOUR, repo, accountInfo, hooks, send, needApprove, log, baseUrl, needLogin, notFound, v, clean } = ctx;

  // ---------- Cotações ----------

  app.get('/cotacoes', needLogin, (req, res) => {
    ctx.runRecurrences({ accountId: req.user.account_id });
    const store = req.user.store;
    const archived = req.query.arquivadas === '1';
    const q = searchText(req.query.q);
    const status = { abertas: 'aberta', encerradas: 'encerrada' }[req.query.situacao] || '';
    const found = store ? db.prepare('SELECT id, title, status FROM quotes WHERE user_id = ? AND store_id = ? AND (archived_at IS NULL) = ? ORDER BY id DESC')
      .all(req.user.account_id, store.id, archived ? 0 : 1).filter((x) => (!status || x.status === status) && matches(x.title, q)) : [];
    const pager = pageOf(req.query.pagina, found.length, 50);
    const ids = found.slice(pager.offset, pager.offset + pager.size).map((x) => x.id);
    const quotes = ids.length ? db.prepare(`SELECT q.*,
        (SELECT COUNT(*) FROM items i WHERE i.quote_id = q.id) AS item_count,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id) AS invited,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL) AS responded,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.declined_at IS NOT NULL) AS declined,
        (SELECT COUNT(*) FROM invites i WHERE i.quote_id = q.id AND i.responded_at IS NOT NULL
          AND (i.seen_at IS NULL OR i.seen_at < i.responded_at)) AS unseen,
        (SELECT COUNT(*) FROM orders o WHERE o.quote_id = q.id AND o.status != 'conferido') AS open_orders
      FROM quotes q WHERE q.id IN (${ids.map(() => '?').join(',')}) ORDER BY q.id DESC`).all(...ids) : [];
    const account = accountInfo(req.user.account_id);
    const n = Number(req.query.n) || 0;
    const ok = {
      senha: 'Senha nova salva.', loja: store ? `Agora você está na loja ${store.name}.` : null,
      arquivada: 'Cotação arquivada. Ela continua no histórico e nos relatórios.', desarquivada: 'Cotação de volta à lista.',
      arquivadas: n ? `${n === 1 ? '1 cotação arquivada' : `${n} cotações arquivadas`}. Elas continuam no histórico e nos relatórios.` : 'Nenhuma cotação para arquivar.',
    }[req.query.ok] || null;
    // Alerta de preço também na lista: quantos preços das cotações abertas subiram além do limite.
    const pct = req.user.price_alert_pct;
    const open = quotes.filter((q) => q.status === 'aberta' && q.responded);
    if (pct > 0 && open.length) {
      const lastPaid = lastPaidFor(db, req.user.account_id);
      for (const q of open) {
        const data = repo.load(q.id, req.user.account_id);
        q.alerts = priceAlerts(data.items, data.offers, lastPaid, pct).length;
      }
    }
    send(res, {
      title: archived ? 'Cotações arquivadas' : 'Cotações', user: req.user, flash: ok,
      body: v.quotesList({
        pager, q, situacao: status ? req.query.situacao : '', archived, archivedCount: hooks.archivedCount(req.user), oldClosed: hooks.oldClosedCount(req.user),
        expiring: hooks.expiringCount(req.user), ordersToday: hooks.todayOrderCount(req.user),
        quotes, account, user: req.user, storeBlocked: !storeOk(req.user, store),
        restock: ctx.extras.restockCount(req.user), approvals: req.user.perms.approve ? ctx.extras.approvalCount(req.user) : 0,
        deliveries: ctx.gestao.deliveryCount(req.user), shortlist: ctx.loja.shortListCount(req.user), issues: ctx.loja.openIssuesCount(req.user),
      }),
    });
  });

  // A loja pode criar cotações no plano atual? (Lojas além do limite do plano ficam só para consulta.)
  const storeIndex = (accountId, storeId) => storesOf(db, accountId).findIndex((st) => st.id === storeId);
  const storeOk = (user, store) => !!store && storeAllowed(accountInfo(user.account_id).limits, storeIndex(user.account_id, store.id));

  // Conta e cria na mesma transação, para duas abas não passarem do limite juntas.
  // fill(id) roda dentro da transação, para copiar itens e fornecedores.
  // Devolve { id }, ou { error: 'limite' } (cotações do mês) ou { error: 'loja' } (loja fora do plano).
  const createQuote = (accountId, storeId, title, fill, extra = {}) => db.transaction(() => {
    const info = accountInfo(accountId);
    if (!storeAllowed(info.limits, storeIndex(accountId, storeId))) return { error: 'loja' };
    if (!info.canCreate) return { error: 'limite' };
    const r = db.prepare('INSERT INTO quotes (user_id, store_id, title, recurrence_id) VALUES (?, ?, ?, ?)')
      .run(accountId, storeId, title, extra.recurrenceId ?? null);
    db.prepare(`INSERT INTO usage (account_id, month, quotes_created) VALUES (?, ?, 1)
      ON CONFLICT(account_id, month) DO UPDATE SET quotes_created = quotes_created + 1`).run(accountId, monthKey(cfg.now()));
    if (fill) fill(r.lastInsertRowid);
    return { id: r.lastInsertRowid };
  })();
  const limitRedirect = (res, r) => res.redirect(r.error === 'loja' ? '/planos?motivo=lojas' : '/planos?motivo=limite');

  app.post('/cotacoes', needLogin, (req, res) => {
    if (!req.user.store) return res.redirect('/cotacoes');
    const title = clean(req.body.title, 100) || 'Cotação sem nome';
    const r = createQuote(req.user.account_id, req.user.store.id, title);
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: req.user.store.id, quoteId: r.id, action: 'cotacao_criada' });
    res.redirect(`/cotacoes/${r.id}`);
  });

  // Carrega a cotação do usuário logado em req.data (ou 404). Só de lojas que a pessoa vê.
  // Abrir a cotação marca as respostas como vistas (o aviso do menu some).
  const loadQuote = (req, res, next) => {
    const id = Number(req.params.id);
    const data = Number.isInteger(id) ? repo.load(id, req.user.account_id) : null;
    if (!data || !req.user.storeIds.includes(data.quote.store_id)) return notFound(req, res);
    req.data = data;
    if (req.method === 'GET') {
      db.prepare(`UPDATE invites SET seen_at = datetime('now') WHERE quote_id = ? AND responded_at IS NOT NULL
        AND (seen_at IS NULL OR seen_at < responded_at)`).run(id);
    }
    next();
  };
  const back = (req, res, suffix = '') => res.redirect(`/cotacoes/${req.data.quote.id}${suffix}`);
  const cmpOf = (data) => compare(data.items, data.offers, data.picks);
  // Avisos que voltam para a tela da cotação depois de uma ação (?ok=... ou ?erro=...).
  const QUOTE_OK = {
    repetida: 'Cotação nova criada com a mesma lista. Confira e mande os convites.',
    importados: (n) => (n === 1 ? '1 item adicionado da lista colada.' : `${n} itens adicionados da lista colada.`),
    adicionados: (n) => (n === 1 ? '1 produto adicionado da sua lista.' : `${n} produtos adicionados da sua lista.`),
    prazo: 'Prazo salvo. Ele aparece no convite e no link de cada fornecedor.',
    semprazo: 'Prazo tirado. Os links aceitam respostas enquanto a cotação estiver aberta.',
    desconto: 'Pedido de desconto anotado. Copie o texto ou abra o WhatsApp para mandar ao fornecedor.',
    aprovacao: 'Pedido de aprovação anotado. Quem aprova compras vê o aviso nos pedidos desta cotação.',
    enviado: 'Pedido marcado como enviado.',
    entregue: 'Pedido marcado como entregue. Confira os itens quando puder.',
    conferido: 'Conferência salva. A avaliação do fornecedor já foi atualizada.',
    abatido: 'Conferência salva. O valor do que faltou foi descontado das parcelas em aberto deste pedido.',
    recado: 'Recado salvo. Ele aparece no alto do link de todos os fornecedores.',
    recado_off: 'Recado tirado do link dos fornecedores.',
    itens_juntos: (n) => (n === 1 ? 'Item repetido juntado, com as quantidades somadas.' : `${n} itens repetidos juntados, com as quantidades somadas.`),
    tudo_de_um: (n) => `Pronto: ${n === 1 ? '1 item agora é comprado' : `${n} itens agora são comprados`} desse fornecedor. Dá para mudar um a um na tabela.`,
    comentario: 'Recado salvo. A equipe vê na conversa desta cotação.',
    comentario_apagado: 'Recado apagado.',
    desfeito: 'Envio desfeito. O pedido voltou a ser só um rascunho.',
    frete: 'Frete e pedido mínimo salvos.',
    divisao: 'Pronto: a escolha agora é a divisão mais barata com o frete.',
    codigo: 'Produto adicionado pelo código de barras.',
    bonificacao: 'Pronto: a escolha agora segue o menor preço por unidade contando a bonificação.',
    preferidos: 'Pronto: os itens agora são comprados dos fornecedores preferidos, onde eles deram preço.',
    direto: 'Pedido direto criado, com os preços anotados. Confira e marque como enviado quando mandar ao fornecedor.',
    recorrencia: 'Repetição automática ligada. A cotação nova aparece na lista no dia marcado, pronta para você mandar.',
    recorrencia_off: 'Repetição automática desligada.',
    faltas: (n) => `Cotação criada com ${n === 1 ? '1 item' : `${n} itens`} da lista de faltas. Confira as quantidades e chame os fornecedores.`,
    oferta: 'Oferta posta na cotação, com o preço desse fornecedor.',
    oferta_off: 'Oferta dispensada.',
    problema: 'Problema na entrega registrado. Copie o pedido de troca ou abra o WhatsApp para mandar ao fornecedor.',
    obs: 'Observações salvas. Elas aparecem no link de cada fornecedor e no pedido.',
    modelo: 'Lista salva como modelo. Ela fica em Cotações > Modelos de lista.',
    modelo_usado: 'Cotação criada com o modelo. Confira as quantidades e chame os fornecedores.',
    arquivada: 'Cotação arquivada: ela saiu da lista de cotações, mas continua no histórico, nos relatórios e na busca.',
    desarquivada: 'Cotação de volta à lista.',
    grupo: (n) => (n ? `${n === 1 ? '1 fornecedor do grupo foi chamado' : `${n} fornecedores do grupo foram chamados`}. Mande o link de cada um pelo WhatsApp.` : 'Todos os fornecedores desse grupo já estavam nesta cotação.'),
    agenda: 'Cotação criada com os produtos que você costuma comprar desse fornecedor, e ele já está chamado. Confira as quantidades e mande o link.',
    faltou: (n) => `Cotação criada com ${n === 1 ? 'o produto que faltou' : `os ${n} produtos que faltaram`}, chamando quem respondeu a cotação original. Confira e mande os links.`,
    validade: 'Validades salvas. Elas aparecem em Validades.',
    receber: 'Data para receber salva. Ela aparece no convite, no link de cada fornecedor e no pedido.',
    receber_off: 'Data para receber tirada.',
    anotada: 'Resposta anotada. Ela já entra na comparação, marcada como anotada por você.',
    taxa: 'Taxa salva. A comparação mostra quanto vale hoje cada proposta, pelo prazo de pagamento.',
    recebimento: 'Recebimento anotado. Ele aparece em Recebimento de mercadorias.',
  };
  const QUOTE_ERR = {
    prazo: 'Confira a data e a hora do prazo. Ela precisa ser no futuro.',
    lista: 'Não achamos nenhum produto no texto colado. Ponha um produto por linha.',
    nada: 'Marque pelo menos um produto da lista.',
    recorrencia: 'Escolha a frequência e o dia da repetição.',
    desconto: 'Escreva o que você quer pedir ao fornecedor, ou o total que você espera.',
    desconto_dobrado: 'Já existe um pedido de desconto esperando resposta deste fornecedor.',
    codigo: 'Confira o código de barras: use só os números, de 8 a 14 dígitos.',
    limite: 'Este pedido passa do limite de valor que você pode aprovar. Peça aprovação.',
    propostas: 'Esta cotação ainda não tem o mínimo de propostas que a conta pede. Espere mais respostas ou peça para quem aprova compras mandar o pedido.',
    motivo: 'Escreva o motivo da compra antes de mandar o pedido. A regra de compra da conta pede isso.',
    problema: 'Para registrar o problema, escolha o produto, o que houve e uma quantidade maior que zero.',
    modelo: 'A lista está vazia: ponha produtos antes de salvar como modelo.',
    modelos: 'Você chegou ao limite de 50 modelos. Apague um que não usa mais em Modelos de lista.',
    arquivar: 'Só dá para arquivar uma cotação encerrada.',
    grupo: 'Escolha um grupo de fornecedores.',
    recebimento: 'Só dá para anotar o recebimento depois de marcar o pedido como entregue.',
    temperatura: 'Confira as temperaturas: números de -40 a 40, como 4 ou -18.',
    validade: 'Confira as validades: use uma data e, se preencher, uma quantidade maior que zero.',
    receber: 'Confira a data para receber: ela não pode ser antes de hoje.',
    taxa: 'Confira a taxa: use um número de 0 a 20, como 1,5 para 1,5% ao mês.',
  };
  const quotePage = (req, res, tab, body) => {
    const cmp = cmpOf(req.data);
    const okMsg = QUOTE_OK[req.query.ok];
    const flash = typeof okMsg === 'function' ? okMsg(Number(req.query.n) || 0) : okMsg || null;
    const error = QUOTE_ERR[req.query.erro] || null;
    send(res, {
      title: req.data.quote.title, user: req.user, flash,
      body: [v.quoteHeader(req.data, cmp, tab, { now: cfg.now(), store: req.user.allStores.length > 1 ? storeName(req.data.quote.store_id) : null }),
        error ? v.errorBox(error) : '', body(cmp)],
    });
  };
  // Prazos de um toque só: hoje, amanhã e daqui a 2 dias, sem os que já passaram.
  const quickDeadlines = (now) => [['hoje18', 'Hoje às 18h', 0, 18], ['amanha12', 'Amanhã ao meio-dia', 1, 12], ['amanha18', 'Amanhã às 18h', 1, 18], ['dias2', 'Em 2 dias, às 18h', 2, 18]]
    .map(([id, label, days, hour]) => ({ id, label, when: spLocalToDate(`${spDay(new Date(now.getTime() + days * 24 * HOUR))}T${hour}:00`) }))
    .filter((d) => d.when && d.when > now);
  const deadlinePassed = (quote) => !!quote.deadline_at && sqlToDate(quote.deadline_at) <= cfg.now();
  const storeName = (id) => (db.prepare('SELECT name FROM stores WHERE id = ?').get(id) || {}).name || '';
  const recurrenceOf = (quote) => db.prepare(`SELECT * FROM recurrences WHERE active = 1 AND (source_quote_id = ? OR id = ?)
    ORDER BY id DESC LIMIT 1`).get(quote.id, quote.recurrence_id ?? -1) || null;

  app.get('/cotacoes/:id', needLogin, loadQuote, (req, res) => {
    const book = db.prepare('SELECT id, name FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY name').all(req.user.account_id);
    const inQuote = new Set(req.data.items.map((it) => itemKey(it.name, it.unit)));
    const products = listProducts(db, req.user.account_id).filter((p) => !inQuote.has(p.item_key) && !p.inactive_at);
    const [beforeItems, messageBox] = hooks.quoteBoxes(req);
    quotePage(req, res, 'lista', () => v.quoteEdit(req.data, {
      baseUrl: baseUrl(req), book, shop: shopName(req.user, req.data.quote), products,
      categories: categoryChoices(usedCategories(db, req.user.account_id)), perms: req.user.perms,
      recurrence: recurrenceOf(req.data.quote),
      scanCode: /^\d{8,14}$/.test(String(req.query.novo_codigo || '')) ? req.query.novo_codigo : null,
      activity: req.user.perms.seeLog ? listActivity(db, req.user.account_id, { quoteId: req.data.quote.id, limit: 20 }) : null,
      deadline: { input: sqlToSpInput(req.data.quote.deadline_at), text: spDeadlineText(req.data.quote.deadline_at), passed: deadlinePassed(req.data.quote), quick: quickDeadlines(cfg.now()) },
      suggestions: req.data.quote.status === 'aberta' && req.user.perms.edit ? ctx.gestao.suggestionsFor(req.user, req.data) : [],
      ratings: ratingsFor(db, req.user.account_id), comments: ctx.gestao.commentsOf(req.data.quote.id), me: req.user,
      extraBox: hooks.quoteGroupBox(req), statusExtra: opViews.archiveForm(req.data.quote, !!req.user.perms.edit),
      beforeItems, afterDeadline: [hooks.needByBox(req), messageBox], inviteExtra: hooks.inviteExtra(req),
    }));
  });

  // Prazo para os fornecedores responderem. Depois dele, o link para de aceitar respostas.
  app.post('/cotacoes/:id/prazo', needLogin, loadQuote, (req, res) => {
    if (req.body.acao === 'tirar') {
      db.prepare('UPDATE quotes SET deadline_at = NULL WHERE id = ?').run(req.data.quote.id);
      log(req, 'prazo_alterado', { detail: 'sem prazo' });
      return back(req, res, '?ok=semprazo');
    }
    const quick = quickDeadlines(cfg.now()).find((d) => d.id === req.body.atalho);
    const when = quick ? quick.when : spLocalToDate(req.body.deadline);
    if (!when || when <= cfg.now()) return back(req, res, '?erro=prazo#prazo');
    db.prepare('UPDATE quotes SET deadline_at = ? WHERE id = ?').run(toSqlUtc(when), req.data.quote.id);
    log(req, 'prazo_alterado', { detail: spDeadlineText(toSqlUtc(when)) });
    back(req, res, '?ok=prazo');
  });

  // Cotação nova com a mesma lista (e, se marcado, os mesmos fornecedores, com links novos).
  app.post('/cotacoes/:id/repetir', needLogin, loadQuote, (req, res) => {
    const { quote, items, invites } = req.data;
    const withSuppliers = req.body.fornecedores === 'on';
    const title = clean(`${quote.title} (nova)`, 100);
    const r = createQuote(req.user.account_id, quote.store_id, title, (newId) => {
      copyItems(newId, items);
      if (withSuppliers) copySuppliers(newId, invites.map((i) => i.supplier_id));
    });
    if (r.error) return limitRedirect(res, r);
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: quote.store_id, quoteId: r.id, action: 'cotacao_repetida', detail: quote.title });
    res.redirect(`/cotacoes/${r.id}?ok=repetida`);
  });

  const copyItems = (quoteId, items) => {
    const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, category, note, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
    items.forEach((it, i) => ins.run(quoteId, it.name, it.qty, it.unit, cleanCategory(it.category), clean(it.note, 120), i + 1));
  };
  const copySuppliers = (quoteId, supplierIds) => {
    const inv = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)');
    for (const sid of supplierIds) inv.run(quoteId, sid, newToken());
  };
  // Nome que vai nos textos para o fornecedor: o da conta, ou o da filial quando há mais de uma loja.
  const shopName = (user, quote) => (user.allStores.length > 1 ? storeName(quote.store_id) || user.shop_name : user.shop_name);

  const addItems = (quoteId, accountId, typed) => {
    // Nome de produto que já foi juntado a outro vira o nome que ficou.
    const list = currentNames(db, accountId, typed);
    const cats = categoryMap(db, accountId);
    const withCat = list.map((it) => ({ ...it, category: cleanCategory(it.category) || cats.get(itemKey(it.name, it.unit)) || '' }));
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM items WHERE quote_id = ?').get(quoteId).p;
    const ins = db.prepare('INSERT INTO items (quote_id, name, qty, unit, category, note, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
    db.transaction(() => { withCat.forEach((it, i) => ins.run(quoteId, it.name, it.qty, it.unit, it.category, clean(it.note, 120), pos + i + 1)); })();
    rememberProducts(db, accountId, withCat);
  };

  // Lista colada do bloco de notas, do WhatsApp ou de uma planilha.
  app.post('/cotacoes/:id/itens/colar', needLogin, loadQuote, (req, res) => {
    const { items } = parsePastedList(String(req.body.lista || '').slice(0, 50000));
    if (!items.length) return back(req, res, '?erro=lista');
    addItems(req.data.quote.id, req.user.account_id, items);
    back(req, res, `?ok=importados&n=${items.length}`);
  });

  // Produtos marcados na lista de produtos da loja.
  app.post('/cotacoes/:id/itens/da-lista', needLogin, loadQuote, (req, res) => {
    const picked = [].concat(req.body.pick || []).map(Number).filter(Number.isInteger).slice(0, 500);
    const qtys = req.body.qty && typeof req.body.qty === 'object' ? req.body.qty : {};
    const get = db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?');
    const list = [];
    for (const pid of new Set(picked)) {
      const p = get.get(pid, req.user.account_id);
      if (p) list.push({ name: p.name, unit: p.unit, qty: parseQty(qtys[`p${pid}`]) ?? p.qty, category: p.category });
    }
    if (!list.length) return back(req, res, '?erro=nada');
    addItems(req.data.quote.id, req.user.account_id, list);
    back(req, res, `?ok=adicionados&n=${list.length}`);
  });

  app.post('/cotacoes/:id/titulo', needLogin, loadQuote, (req, res) => {
    const title = clean(req.body.title, 100);
    if (title && title !== req.data.quote.title) {
      db.prepare('UPDATE quotes SET title = ? WHERE id = ?').run(title, req.data.quote.id);
      log(req, 'cotacao_renomeada', { detail: `${req.data.quote.title} → ${title}` });
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/status', needLogin, loadQuote, needApprove, (req, res) => {
    const status = req.body.status === 'encerrada' ? 'encerrada' : 'aberta';
    const id = req.data.quote.id;
    db.transaction(() => {
      if (status === 'encerrada') {
        db.prepare(`UPDATE quotes SET status = 'encerrada', closed_at = COALESCE(closed_at, datetime('now')) WHERE id = ?`).run(id);
        // Os preços escolhidos entram no histórico como comprados.
        recordQuoteHistory(db, id, req.user.account_id);
      } else {
        db.prepare(`UPDATE quotes SET status = 'aberta', closed_at = NULL WHERE id = ?`).run(id);
        clearQuoteHistory(db, id);
      }
    })();
    if (status !== req.data.quote.status) log(req, status === 'encerrada' ? 'cotacao_encerrada' : 'cotacao_reaberta');
    back(req, res);
  });

  app.post('/cotacoes/:id/excluir', needLogin, loadQuote, needApprove, (req, res) => {
    db.prepare('DELETE FROM quotes WHERE id = ?').run(req.data.quote.id);
    log(req, 'cotacao_excluida', { quoteId: null, detail: req.data.quote.title });
    res.redirect('/cotacoes');
  });

  app.post('/cotacoes/:id/itens/novo', needLogin, loadQuote, (req, res) => {
    const name = clean(req.body.name, 120);
    const qty = parseQty(req.body.qty) ?? 1;
    const unit = UNITS.includes(req.body.unit) ? req.body.unit : 'unidade';
    if (name) addItems(req.data.quote.id, req.user.account_id, [{ name, qty, unit, category: req.body.category }]);
    back(req, res);
  });

  app.post('/cotacoes/:id/itens', needLogin, loadQuote, (req, res) => {
    // Os campos usam chaves como "i12" para o parser não transformar em lista.
    const input = req.body.items && typeof req.body.items === 'object' ? req.body.items : {};
    const update = db.prepare('UPDATE items SET name = ?, qty = ?, unit = ?, category = ? WHERE id = ? AND quote_id = ?');
    const changed = [];
    db.transaction(() => {
      for (const it of req.data.items) {
        const row = input[`i${it.id}`];
        if (!row || typeof row !== 'object') continue;
        const name = clean(row.name, 120) || it.name;
        const qty = parseQty(row.qty) ?? it.qty;
        const unit = UNITS.includes(row.unit) ? row.unit : it.unit;
        const category = row.category === undefined ? it.category : cleanCategory(row.category);
        update.run(name, qty, unit, category, it.id, req.data.quote.id);
        if (name !== it.name || qty !== it.qty || unit !== it.unit || category !== it.category) changed.push({ name, qty, unit, category });
      }
    })();
    rememberProducts(db, req.user.account_id, changed);
    if (changed.length) log(req, 'itens_alterados', { detail: `${changed.length} ${changed.length === 1 ? 'item' : 'itens'}` });
    back(req, res);
  });

  app.post('/cotacoes/:id/itens/:itemId/remover', needLogin, loadQuote, (req, res) => {
    db.prepare('DELETE FROM items WHERE id = ? AND quote_id = ?').run(Number(req.params.itemId), req.data.quote.id);
    back(req, res);
  });

  // Fornecedor com o mesmo nome (sem contar acento, maiúscula e pontuação) não é cadastrado de novo: usa o que já existe.
  const addSupplier = (accountId, name, phone) => {
    const key = itemKey(name, '');
    const old = db.prepare('SELECT id, name, phone FROM suppliers WHERE user_id = ? AND archived_at IS NULL ORDER BY id').all(accountId)
      .find((s) => itemKey(s.name, '') === key);
    if (old) {
      if (!old.phone && phone) db.prepare('UPDATE suppliers SET phone = ? WHERE id = ?').run(phone, old.id);
      return { id: old.id, repeated: true };
    }
    return { id: db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(accountId, name, phone).lastInsertRowid, repeated: false };
  };

  app.post('/cotacoes/:id/convites', needLogin, loadQuote, (req, res) => {
    let supplierId = null;
    if (req.body.supplier_id) {
      const s = db.prepare('SELECT id FROM suppliers WHERE id = ? AND user_id = ? AND archived_at IS NULL').get(Number(req.body.supplier_id), req.user.account_id);
      supplierId = s ? s.id : null;
    } else {
      const name = clean(req.body.name, 80);
      if (name) {
        supplierId = addSupplier(req.user.account_id, name, clean(req.body.phone, 30)).id;
      }
    }
    if (supplierId) {
      const r = db.prepare('INSERT OR IGNORE INTO invites (quote_id, supplier_id, token) VALUES (?, ?, ?)')
        .run(req.data.quote.id, supplierId, newToken());
      if (r.changes) log(req, 'fornecedor_chamado', { detail: db.prepare('SELECT name FROM suppliers WHERE id = ?').get(supplierId).name });
    }
    back(req, res);
  });

  app.post('/cotacoes/:id/convites/:inviteId/remover', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((i) => i.id === Number(req.params.inviteId));
    if (inv) {
      db.prepare('DELETE FROM invites WHERE id = ? AND quote_id = ?').run(inv.id, req.data.quote.id);
      log(req, 'fornecedor_removido', { detail: inv.name });
    }
    back(req, res);
  });

  // Quadros a mais da comparação: preço-alvo e ofertas extras (loja) e preços mudados pelo fornecedor (compras).
  const comparisonExtras = (req, cmp) => {
    const ex = ctx.loja.comparisonExtras(req, cmp);
    return { ...ex, after: [ex.after, ctx.compras.priceChangesCard(req.data.quote.id), hooks.comparisonCards(req, cmp)] };
  };

  app.get('/cotacoes/:id/comparacao', needLogin, loadQuote, (req, res) => {
    const { quote, items, offers } = req.data;
    const pct = req.user.price_alert_pct;
    const lastPaid = lastPaidFor(db, req.user.account_id, { excludeQuoteId: quote.id, until: quote.closed_at });
    const alerts = priceAlerts(items, offers, lastPaid, pct);
    quotePage(req, res, 'comparacao', (cmp) => v.comparison(req.data, cmp, {
      alerts, pct, ratings: ratingsFor(db, req.user.account_id), counters: countersOf(quote.id),
      baseUrl: baseUrl(req), shop: shopName(req.user, quote), canAsk: quote.status === 'aberta',
      plan: splitPlan(items, offers, cmp.perItem), canEdit: req.user.perms.edit && quote.status === 'aberta', canRemind: quote.status === 'aberta' && !deadlinePassed(quote),
      today: spDay(cfg.now()), budget: ctx.gestao.budgetForQuote(req.user, req.data, cmp), ...comparisonExtras(req, cmp),
    }));
  });

  // Frete, pedido mínimo e frete grátis de um fornecedor numa cotação (em branco: não informado).
  const moneyOrNull = (v) => (String(v ?? '').trim() === '' ? null : parseMoney(v));
  const saveTerms = (inviteId, body) => {
    if (!('freight' in body) && !('min_order' in body) && !('free_freight' in body)) return;
    db.prepare('UPDATE invites SET freight_cents = ?, min_order_cents = ?, free_freight_cents = ? WHERE id = ?')
      .run(moneyOrNull(body.freight), moneyOrNull(body.min_order), moneyOrNull(body.free_freight), inviteId);
  };

  app.post('/cotacoes/:id/convites/:inviteId/frete', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((i) => i.id === Number(req.params.inviteId));
    if (inv) {
      saveTerms(inv.id, req.body);
      log(req, 'frete_alterado', { detail: inv.name });
    }
    back(req, res, '/comparacao?ok=frete#frete');
  });

  // Usa a divisão mais barata contando frete e pedido mínimo: vira a escolha da comparação.
  app.post('/cotacoes/:id/divisao', needLogin, loadQuote, (req, res) => {
    const { items, offers } = req.data;
    const cmp = compare(items, offers, {});
    const plan = splitPlan(items, offers, cmp.perItem);
    if (plan.best && !plan.same) {
      const bestOf = new Map(cmp.perItem.filter((r) => r.best).map((r) => [r.item.id, r.best.offerId]));
      db.transaction(() => {
        db.prepare('DELETE FROM picks WHERE quote_id = ?').run(req.data.quote.id);
        const ins = db.prepare('INSERT INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)');
        for (const [itemId, offerId] of plan.best.assign) {
          if (bestOf.get(itemId) !== offerId) ins.run(req.data.quote.id, itemId, offerId);
        }
      })();
      log(req, 'escolha_alterada', { detail: `melhor divisão com frete, ${R(plan.best.total)}` });
    }
    back(req, res, '/comparacao?ok=divisao');
  });

  // ---------- Contraproposta (pedir desconto) ----------

  // Último pedido de desconto de cada fornecedor da cotação: Map(invite_id -> pedido).
  const countersOf = (quoteId) => {
    const map = new Map();
    for (const c of db.prepare(`SELECT c.* FROM counteroffers c JOIN invites i ON i.id = c.invite_id WHERE i.quote_id = ? ORDER BY c.id`).all(quoteId)) {
      map.set(c.invite_id, c);
    }
    return map;
  };
  const pendingCounter = (inviteId) => db.prepare('SELECT * FROM counteroffers WHERE invite_id = ? AND answer IS NULL ORDER BY id DESC LIMIT 1').get(inviteId) || null;
  const offerTotal = (items, prices) => items.reduce((a, it) => a + (prices[it.id] != null ? lineTotal(prices[it.id], it.qty) : 0), 0);

  app.post('/cotacoes/:id/convites/:inviteId/desconto', needLogin, loadQuote, (req, res) => {
    const inv = req.data.offers.find((o) => o.id === Number(req.params.inviteId));
    if (!inv || req.data.quote.status !== 'aberta') return back(req, res, '/comparacao');
    const message = clean(req.body.message, 300);
    const target = parseMoney(req.body.target);
    if (!message && !target) return back(req, res, `/comparacao?erro=desconto#desconto-${inv.id}`);
    if (pendingCounter(inv.id)) return back(req, res, `/comparacao?erro=desconto_dobrado#desconto-${inv.id}`);
    db.prepare(`INSERT INTO counteroffers (invite_id, message, target_cents, prev_total_cents, created_by) VALUES (?, ?, ?, ?, ?)`)
      .run(inv.id, message, target, offerTotal(req.data.items, inv.prices), req.user.name);
    log(req, 'desconto_pedido', { detail: inv.name });
    back(req, res, `/comparacao?ok=desconto#desconto-${inv.id}`);
  });

  app.post('/cotacoes/:id/convites/:inviteId/desconto/cancelar', needLogin, loadQuote, (req, res) => {
    const inv = req.data.invites.find((o) => o.id === Number(req.params.inviteId));
    if (inv) db.prepare('DELETE FROM counteroffers WHERE invite_id = ? AND answer IS NULL').run(inv.id);
    back(req, res, '/comparacao');
  });

  return {
    createQuote, limitRedirect, loadQuote, back, cmpOf, quotePage, deadlinePassed, storeName, recurrenceOf, copyItems, copySuppliers,
    shopName, addItems, addSupplier, saveTerms, pendingCounter, offerTotal,
  };
}

module.exports = { registerCotacoes };
