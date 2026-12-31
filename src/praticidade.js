'use strict';

// Vigésima sexta rodada: preços da última vez no link do fornecedor, recado da cotação, itens repetidos, comprar tudo de um
// fornecedor, entrega conferida com um toque, pagar várias contas, planilhas, tamanho da letra e avisos de quem administra.

const fs = require('node:fs');
const path = require('node:path');
const { itemKey } = require('./core/history');
const { formatBRL: R } = require('./core/money');
const { compare } = require('./core/comparison');
const { csvMoney, csvNumber } = require('./core/csv');
const { sqlToDate, toSqlUtc, spDay } = require('./core/dates');
const { isDay } = require('./core/payterms');
const { listProducts } = require('./products');
const { ordersOfQuote, saveCheck } = require('./orders');
const { ACTION_TEXT, listActivity } = require('./activity');
const { parseSupplierSheet } = require('./core/suppliersheet');
const { parseCookies } = require('./auth');
const { PAY_METHODS } = require('./views/operacao');
const views = require('./views/praticidade');

const LETTER_SIZES = ['normal', 'grande', 'maior'];
const LETTER_COOKIE = 'cf_letra';
const LOW_DISK = 1024 ** 3; // menos de 1 GB livre
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Espaço livre e tamanho do banco. null quando não dá para saber (banco em memória, por exemplo). */
function diskStatus(db) {
  if (db.memory || !db.name) return null;
  try {
    const s = fs.statfsSync(path.dirname(path.resolve(db.name)));
    const size = ['', '-wal'].reduce((n, end) => n + (fs.existsSync(db.name + end) ? fs.statSync(db.name + end).size : 0), 0);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, size };
  } catch { return null; }
}

/** Tamanho da letra escolhido neste aparelho. */
const letterOf = (req) => {
  const v = parseCookies(req.headers.cookie)[LETTER_COOKIE];
  return LETTER_SIZES.includes(v) ? v : 'normal';
};

function registerPraticidade(app, {
  db, cfg, send, needLogin, needLog, adminOnly, forbidden, loadQuote, back, log, clean, addSupplier, sendCsv, settings, logActivity,
}) {
  // ---------- Link do fornecedor: preços da última vez ----------

  /** Último preço que este fornecedor deu para cada item, em outras cotações da mesma conta: { item_id: { cents, day } }. */
  const lastAnswer = (invite, items) => {
    const want = new Map();
    for (const it of items) {
      const k = itemKey(it.name, it.unit);
      want.set(k, [...(want.get(k) || []), it.id]);
    }
    const out = {};
    const rows = db.prepare(`SELECT it.name, it.unit, p.price_cents, i.responded_at FROM invites i JOIN quotes q ON q.id = i.quote_id
      JOIN prices p ON p.invite_id = i.id JOIN items it ON it.id = p.item_id
      WHERE i.supplier_id = ? AND q.user_id = ? AND i.id != ? AND i.responded_at IS NOT NULL ORDER BY i.responded_at DESC, i.id DESC LIMIT 5000`)
      .all(invite.supplier_id, invite.user_id, invite.id);
    for (const r of rows) {
      const k = itemKey(r.name, r.unit);
      if (!want.has(k)) continue;
      for (const id of want.get(k)) out[id] = { cents: r.price_cents, day: spDay(sqlToDate(r.responded_at)) };
      want.delete(k);
      if (!want.size) break;
    }
    return out;
  };

  // ---------- Recado da cotação para os fornecedores ----------

  const messageOf = (quoteId) => (db.prepare('SELECT body FROM quote_messages WHERE quote_id = ?').get(quoteId) || {}).body || '';

  app.post('/cotacoes/:id(\\d+)/recado-fornecedores', needLogin, loadQuote, (req, res) => {
    const body = clean(req.body.body, 500);
    const { id } = req.data.quote;
    if (body === messageOf(id)) return back(req, res);
    if (body) db.prepare('INSERT INTO quote_messages (quote_id, body) VALUES (?, ?) ON CONFLICT(quote_id) DO UPDATE SET body = excluded.body').run(id, body);
    else db.prepare('DELETE FROM quote_messages WHERE quote_id = ?').run(id);
    log(req, 'recado_fornecedores', { detail: body ? body.slice(0, 80) : 'recado tirado' });
    back(req, res, `?ok=${body ? 'recado' : 'recado_off'}#recado-fornecedores`);
  });

  // ---------- Itens repetidos na lista ----------

  /** Grupos de itens com o mesmo nome e a mesma unidade. Com pedido já enviado, a lista não é mexida. */
  const repeatedItems = (data) => {
    if (data.quote.status !== 'aberta' || db.prepare('SELECT 1 FROM orders WHERE quote_id = ? LIMIT 1').get(data.quote.id)) return [];
    const groups = new Map();
    for (const it of data.items) {
      const k = itemKey(it.name, it.unit);
      groups.set(k, [...(groups.get(k) || []), it]);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  };

  app.post('/cotacoes/:id(\\d+)/itens/juntar-repetidos', needLogin, loadQuote, (req, res) => {
    const groups = repeatedItems(req.data);
    db.transaction(() => {
      for (const [keep, ...rest] of groups) {
        const total = Math.round([keep, ...rest].reduce((n, it) => n + it.qty, 0) * 1000) / 1000;
        const note = [keep, ...rest].map((it) => it.note).find(Boolean) || '';
        db.prepare('UPDATE items SET qty = ?, note = ? WHERE id = ?').run(total, note, keep.id);
        for (const it of rest) {
          // Preço que só o repetido tinha passa para o item que fica.
          db.prepare('UPDATE OR IGNORE prices SET item_id = ? WHERE item_id = ?').run(keep.id, it.id);
          db.prepare('DELETE FROM items WHERE id = ?').run(it.id);
        }
      }
    })();
    if (groups.length) log(req, 'itens_juntados', { detail: groups.map(([it]) => it.name).join(', ') });
    back(req, res, groups.length ? `?ok=itens_juntos&n=${groups.length}` : '');
  });

  /** Quadros a mais na tela da cotação. */
  const quoteBoxes = (req) => {
    const canEdit = !!req.user.perms.edit;
    return [
      views.repeatedBox({ quote: req.data.quote, groups: repeatedItems(req.data), canEdit }),
      views.messageBox({ quote: req.data.quote, body: messageOf(req.data.quote.id), canEdit }),
    ];
  };

  // ---------- Comparação: comprar tudo de um fornecedor ----------

  app.post('/cotacoes/:id(\\d+)/escolha/fornecedor', needLogin, loadQuote, (req, res) => {
    const { quote, items, offers } = req.data;
    const offer = offers.find((o) => o.id === Number(req.body.invite_id));
    if (!offer || quote.status !== 'aberta') return back(req, res, '/comparacao');
    let n = 0;
    db.transaction(() => {
      for (const row of compare(items, offers, {}).perItem) {
        if (row.prices[offer.id] == null) continue;
        n++;
        if (row.best && row.best.offerId === offer.id) db.prepare('DELETE FROM picks WHERE quote_id = ? AND item_id = ?').run(quote.id, row.item.id);
        else db.prepare('INSERT OR REPLACE INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)').run(quote.id, row.item.id, offer.id);
      }
    })();
    log(req, 'escolha_alterada', { detail: `tudo o que deu de ${offer.name}` });
    back(req, res, `/comparacao?ok=tudo_de_um&n=${n}`);
  });

  // ---------- Entrega: chegou tudo certo ----------

  app.post('/cotacoes/:id(\\d+)/pedidos/:orderId(\\d+)/tudo-certo', needLogin, loadQuote, (req, res) => {
    const order = ordersOfQuote(db, req.data.quote.id).find((o) => o.id === Number(req.params.orderId));
    if (!order) return back(req, res, '/pedidos');
    if (order.status !== 'conferido') {
      saveCheck(db, order, { by: req.user.name, now: cfg.now(), accountId: req.user.account_id });
      const s = db.prepare('SELECT name FROM suppliers WHERE id = ?').get(order.supplier_id);
      log(req, 'pedido_conferido', { detail: `${s ? s.name : ''}, tudo certo` });
    }
    back(req, res, `/pedidos?ok=conferido#pedido-${order.invite_id}`);
  });

  // ---------- A pagar: várias contas de uma vez ----------

  app.post('/contas/pagar-varias', needLogin, (req, res) => {
    const u = req.user;
    const now = spDay(cfg.now());
    const day = clean(req.body.paid_on, 10) || now;
    if (!isDay(day) || day > now) return res.redirect(303, '/contas?erro=pagamento');
    const method = PAY_METHODS.includes(req.body.method) ? req.body.method : '';
    const ids = [...new Set([].concat(req.body.conta || []).map(Number))].filter(Number.isInteger).slice(0, 500);
    const get = db.prepare('SELECT * FROM payables WHERE id = ? AND account_id = ? AND paid_at IS NULL');
    const list = ids.map((id) => get.get(id, u.account_id)).filter((p) => p && (p.store_id == null || u.storeIds.includes(p.store_id)));
    if (!list.length) return res.redirect(303, '/contas?erro=nenhuma');
    db.transaction(() => {
      const up = db.prepare('UPDATE payables SET paid_at = ?, paid_by = ?, paid_on = ?, paid_method = ? WHERE id = ?');
      for (const p of list) {
        up.run(toSqlUtc(cfg.now()), u.name, day, method, p.id);
        log(req, 'conta_paga', { storeId: p.store_id, detail: `${p.supplier_name}, ${R(p.amount_cents)}${method ? `, ${method}` : ''}` });
      }
    })();
    res.redirect(303, `/contas?ok=varias&n=${list.length}`);
  });

  // ---------- Planilhas (CSV) ----------

  // Mesmos nomes de coluna que Importar planilha entende: dá para baixar, corrigir e mandar de volta.
  app.get('/produtos.csv', needLogin, (req, res) => {
    const rows = [['Produto', 'Unidade', 'Categoria', 'Código de barras', 'Estoque', 'Estoque mínimo', 'Preço-alvo', 'Preço de venda', 'Quantidade de costume', 'Fora de linha']];
    const list = listProducts(db, req.user.account_id, 100000).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    for (const p of list) {
      rows.push([p.name, p.unit, p.category, p.barcode, csvNumber(p.stock_qty), csvNumber(p.min_qty), csvMoney(p.target_cents), csvMoney(p.sale_cents),
        csvNumber(p.qty), p.inactive_at ? 'sim' : '']);
    }
    sendCsv(res, 'produtos.csv', rows);
  });

  app.get('/fornecedores.csv', needLogin, (req, res) => {
    const rows = [['Fornecedor', 'WhatsApp', 'Vendedor', 'E-mail', 'CNPJ ou CPF', 'Dias e horários', 'Situação']];
    for (const s of db.prepare('SELECT * FROM suppliers WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(req.user.account_id)) {
      rows.push([s.name, s.phone, s.contact, s.email, s.doc, s.schedule, s.archived_at ? 'Arquivado' : 'Ativo']);
    }
    sendCsv(res, 'fornecedores.csv', rows);
  });

  app.get('/atividade.csv', needLogin, needLog, (req, res) => {
    const who = db.prepare('SELECT id FROM users WHERE id = ? AND (id = ? OR owner_id = ?)').get(Number(req.query.pessoa) || 0, req.user.account_id, req.user.account_id);
    const rows = [['Data e hora', 'Pessoa', 'O que fez', 'Cotação', 'Detalhe', 'Loja']];
    for (const a of listActivity(db, req.user.account_id, { storeIds: req.user.storeFilter, userId: who ? who.id : null, limit: 10000 })) {
      rows.push([sqlToDate(a.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }).replace(',', ''), a.user_name, ACTION_TEXT[a.action] || a.action, a.quote_title, a.detail, a.store_name]);
    }
    sendCsv(res, 'atividade.csv', rows);
  });

  // ---------- Importar fornecedores ----------

  const needEdit = (req, res, next) => (req.user.perms.edit ? next() : forbidden(req, res, 'Seu acesso é só de leitura.'));
  const importPage = (req, res, extra = {}, status = 200) => send(res, { title: 'Importar fornecedores', user: req.user, body: views.importSuppliersPage(extra) }, status);

  app.get('/importar-fornecedores', needLogin, needEdit, (req, res) => importPage(req, res));

  app.post('/importar-fornecedores', needLogin, needEdit, (req, res) => {
    const text = String(req.body.lista || '').slice(0, 100000);
    const { rows, skipped } = parseSupplierSheet(text);
    if (!rows.length) return importPage(req, res, { text, error: 'Não achamos nenhum fornecedor no texto colado. Ponha um por linha, com o nome primeiro.' }, 400);
    if (req.body.acao !== 'gravar') {
      const known = new Set(db.prepare('SELECT name FROM suppliers WHERE user_id = ? AND archived_at IS NULL').all(req.user.account_id).map((s) => itemKey(s.name, '')));
      const list = rows.map((r) => {
        const k = itemKey(r.name, '');
        const repeated = known.has(k);
        known.add(k);
        return { ...r, repeated };
      });
      return importPage(req, res, { text, rows: list, skipped });
    }
    let created = 0;
    db.transaction(() => {
      for (const r of rows) {
        const s = addSupplier(req.user.account_id, r.name, r.phone);
        if (!s.repeated) created++;
        // Quem já existia só ganha o que estava em branco.
        const email = EMAIL.test(r.email) ? r.email.toLowerCase() : '';
        db.prepare("UPDATE suppliers SET contact = CASE WHEN contact = '' THEN ? ELSE contact END, email = CASE WHEN email = '' THEN ? ELSE email END WHERE id = ?")
          .run(r.contact, email, s.id);
      }
    })();
    logActivity(db, { user: req.user, accountId: req.user.account_id, storeId: null, action: 'fornecedores_importados', detail: `${created} de ${rows.length}` });
    res.redirect(303, `/fornecedores?ok=importados&n=${created}&t=${rows.length}`);
  });

  // ---------- Tamanho da letra (fica no aparelho) ----------

  app.get('/conta/letra', needLogin, (req, res) => send(res, {
    title: 'Tamanho da letra', user: req.user, flash: req.query.ok ? 'Tamanho da letra salvo neste aparelho.' : null, body: views.letterPage({ size: letterOf(req) }),
  }));
  app.post('/conta/letra', needLogin, (req, res) => {
    const size = LETTER_SIZES.includes(req.body.tamanho) ? req.body.tamanho : 'normal';
    res.append('Set-Cookie', `${LETTER_COOKIE}=${size}; Path=/; Max-Age=${365 * 24 * 60 * 60}; HttpOnly; SameSite=Lax${cfg.cookieSecure ? '; Secure' : ''}`);
    res.redirect(303, '/conta/letra?ok=1');
  });

  // ---------- Aviso de quem administra para todas as lojas ----------

  /** Aviso que está valendo hoje, ou null. */
  const systemNotice = () => {
    const n = settings.notice();
    return n && n.text && (!n.until || n.until >= spDay(cfg.now())) ? n : null;
  };
  app.post('/admin/aviso', needLogin, adminOnly, (req, res) => {
    const text = clean(req.body.text, 300);
    const until = clean(req.body.until, 10);
    if (req.body.acao === 'tirar' || !text) { settings.saveNotice(null); return res.redirect(303, '/admin?ok=aviso_off#aviso'); }
    if (until && (!isDay(until) || until < spDay(cfg.now()))) return res.redirect(303, '/admin?erro=aviso#aviso');
    settings.saveNotice({ text, until: until || null });
    res.redirect(303, '/admin?ok=aviso#aviso');
  });

  const adminBoxes = (req) => {
    const disk = cfg.diskStatus ? cfg.diskStatus() : diskStatus(db);
    return views.adminBoxes({
      notice: systemNotice(), today: spDay(cfg.now()), disk: disk && { ...disk, low: disk.free < LOW_DISK },
      saved: { aviso: 'Aviso publicado para todas as lojas.', aviso_off: 'Aviso tirado.' }[req.query.ok] || null,
      error: req.query.erro === 'aviso' ? 'Confira a data: ela não pode ser antes de hoje.' : null,
    });
  };

  return { lastAnswer, messageOf, quoteBoxes, systemNotice, adminBoxes };
}

module.exports = { registerPraticidade, letterOf, diskStatus };
