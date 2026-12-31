'use strict';

// Link do fornecedor: ver a cotação, responder, manter os preços ou avisar que não vai cotar.
// O que é registrado depois deste arquivo só existe na hora do pedido: por isso aparece como ctx.nome.

const { priceAlerts } = require('../core/history');
const { lastPaidFor } = require('../history');
const { parseMoney, formatBRL: R } = require('../core/money');
const { messages } = require('../mail');
const { logActivity } = require('../activity');
const { parseBonus } = require('../core/bonus');
const { isDay } = require('../core/payterms');
const { spDeadlineText } = require('../core/dates');

function registerResposta(app, ctx) {
  const {
    db, repo, mail, hooks, send, baseUrl, notFound, deadlinePassed, storeName, saveTerms, pendingCounter, offerTotal, v, clean,
  } = ctx;

  // ---------- Link do fornecedor (sem login) ----------

  // Por que o link não aceita mais resposta: 'encerrada', 'prazo' ou null (aceita).
  // Um pedido de desconto esperando resposta deixa o fornecedor responder mesmo depois do prazo.
  const closedReason = (invite) => {
    if (invite.status !== 'aberta') return 'encerrada';
    if (deadlinePassed(invite) && !pendingCounter(invite.id)) return 'prazo';
    return null;
  };
  const supplierPage = (req, res, data, extra = {}, status = 200) => {
    const multi = db.prepare('SELECT COUNT(*) AS c FROM stores WHERE account_id = ?').get(data.invite.user_id).c > 1;
    const shop = multi ? storeName(data.invite.store_id) || data.invite.shop_name : data.invite.shop_name;
    send(res, {
      title: `Cotação de ${shop}`, bare: true,
      body: v.supplierForm({ ...data, invite: { ...data.invite, shop_name: shop } }, {
        closed: closedReason(data.invite), deadline: spDeadlineText(data.invite.deadline_at),
        counter: pendingCounter(data.invite.id), store: ctx.loja.storeInfo(data.invite.store_id), offers: ctx.loja.pendingOffers(data.invite.id), ...extra,
        last: closedReason(data.invite) ? {} : hooks.lastAnswer(data.invite, data.items), message: hooks.messageOf(data.invite.quote_id),
        minShelf: hooks.withMinShelf ? (items) => hooks.withMinShelf(data.invite.user_id, items) : null,
      }),
    }, status);
  };
  const SUPPLIER_OK = {
    1: 'Cotação enviada. O lojista já vê seus preços.',
    mantido: 'Resposta enviada: você manteve os preços. O lojista já sabe.',
    recusado: 'Aviso enviado: a loja já sabe que você não vai cotar desta vez.',
  };
  const LINK_PREVIEW = /^$|bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|curl|wget/i;

  app.get('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    // Guarda quando o fornecedor abriu o link. Não conta a própria loja nem o WhatsApp montando a prévia do link.
    if (!data.invite.opened_at && !req.user && req.method === 'GET' && !LINK_PREVIEW.test(req.get('user-agent') || '')) {
      db.prepare("UPDATE invites SET opened_at = datetime('now') WHERE id = ? AND opened_at IS NULL").run(data.invite.id);
    }
    supplierPage(req, res, data, { saved: SUPPLIER_OK[req.query.ok] || null });
  });

  // Aviso para a loja quando um fornecedor responde: e-mail para quem deixou ligado (no máximo um a cada 30 minutos por fornecedor).
  const notifyReply = (req, invite, { kept = false } = {}) => {
    // Aviso no celular de quem ligou (décima nona rodada), mesmo sem e-mail configurado.
    if (hooks.pushReply) { try { hooks.pushReply(invite); } catch (err) { console.error('Aviso no celular:', err.message); } }
    if (!mail.enabled()) return;
    const claim = db.prepare(`UPDATE invites SET notified_at = datetime('now') WHERE id = ?
      AND (notified_at IS NULL OR notified_at < datetime('now', '-30 minutes'))`).run(invite.id);
    if (!claim.changes) return;
    const people = db.prepare(`SELECT name, email FROM users WHERE COALESCE(owner_id, id) = ? AND notify_email = 1
      AND (store_id IS NULL OR store_id = ?)`).all(invite.user_id, invite.store_id);
    const link = `${baseUrl(req)}/cotacoes/${invite.quote_id}/comparacao`;
    // Preços desta resposta que vieram bem acima da última compra (o mesmo alerta da comparação).
    let alerts = [];
    const owner = db.prepare('SELECT price_alert_pct FROM users WHERE id = ?').get(invite.user_id);
    if (!kept && owner && owner.price_alert_pct > 0) {
      const data = repo.load(invite.quote_id, invite.user_id);
      const mine = data ? data.offers.filter((o) => o.id === invite.id) : [];
      if (mine.length) {
        alerts = priceAlerts(data.items, mine, lastPaidFor(db, invite.user_id, { excludeQuoteId: invite.quote_id }), owner.price_alert_pct)
          .map((a) => ({ name: a.item.name, price: R(a.price), last: R(a.last.price_cents), change: a.change }));
      }
    }
    for (const p of people) {
      const msg = messages.supplierReplied({ name: p.name, supplier: invite.name, title: invite.title, link, kept, alerts });
      mail.send({ to: p.email, ...msg }).catch((err) => console.error('Aviso de resposta não enviado:', err.message));
    }
  };

  // O fornecedor avisa que não vai cotar desta vez. Se mudar de ideia, é só mandar os preços.
  app.post('/c/:token/recusar', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const { invite } = data;
    if (closedReason(invite)) return supplierPage(req, res, data, {}, 409);
    if (invite.responded_at) return res.redirect(303, `/c/${encodeURIComponent(req.params.token)}`);
    const reason = clean(req.body.reason, 120);
    const r = db.prepare("UPDATE invites SET declined_at = datetime('now'), decline_reason = ? WHERE id = ?").run(reason, invite.id);
    if (r.changes && !invite.declined_at) {
      logActivity(db, { accountId: invite.user_id, storeId: invite.store_id, quoteId: invite.quote_id, action: 'fornecedor_recusou', detail: `${invite.name}${reason ? `: ${reason}` : ''}` });
    }
    res.redirect(303, `/c/${encodeURIComponent(req.params.token)}?ok=recusado`);
  });

  // O fornecedor responde ao pedido de desconto sem mudar os preços.
  app.post('/c/:token/manter', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const counter = pendingCounter(data.invite.id);
    if (!counter || data.invite.status !== 'aberta') return res.redirect(303, `/c/${encodeURIComponent(req.params.token)}`);
    db.transaction(() => {
      db.prepare(`UPDATE counteroffers SET answer = 'mantido', answered_at = datetime('now'), new_total_cents = prev_total_cents, answer_note = ?
        WHERE id = ?`).run(clean(req.body.note, 300), counter.id);
      db.prepare(`UPDATE invites SET responded_at = datetime('now'), entered_by = '' WHERE id = ?`).run(data.invite.id);
    })();
    notifyReply(req, data.invite, { kept: true });
    res.redirect(303, `/c/${encodeURIComponent(req.params.token)}?ok=mantido`);
  });

  // Grava a resposta de um fornecedor: a que ele mesmo manda pelo link, ou a que alguém da loja anota (enteredBy: o nome de quem anotou).
  // Devolve { error, prices } quando falta preço; senão { ok: true }.
  const saveAnswer = (data, body, { enteredBy = '' } = {}) => {
    const { invite, items } = data;
    const input = body.price && typeof body.price === 'object' ? body.price : {};
    const prices = {};
    for (const it of items) {
      const p = parseMoney(input[`i${it.id}`]);
      if (p != null) prices[it.id] = p;
    }
    if (!Object.keys(prices).length) {
      return { error: 'Preencha ao menos um preço antes de enviar.', prices };
    }
    // Marca ou observação de cada item (opcional) e até quando os preços valem.
    const obs = body.obs && typeof body.obs === 'object' ? body.obs : {};
    // Unidades grátis de cada item (bonificação), opcional.
    const bonus = body.bonus && typeof body.bonus === 'object' ? body.bonus : {};
    const validRaw = String(body.valid_until ?? '').trim();
    const validUntil = isDay(validRaw) ? validRaw : null;
    // Preços de antes, para guardar o que mudou quando o fornecedor altera uma resposta já dada.
    const before = new Map(db.prepare('SELECT item_id, price_cents FROM prices WHERE invite_id = ?').all(invite.id).map((r) => [r.item_id, r.price_cents]));
    db.transaction(() => {
      db.prepare('DELETE FROM prices WHERE invite_id = ?').run(invite.id);
      const ins = db.prepare('INSERT INTO prices (invite_id, item_id, price_cents, note, bonus_qty) VALUES (?, ?, ?, ?, ?)');
      for (const [itemId, cents] of Object.entries(prices)) ins.run(invite.id, Number(itemId), cents, clean(obs[`i${itemId}`], 80), parseBonus(bonus[`i${itemId}`]));
      db.prepare(`UPDATE invites SET delivery = ?, payment = ?, note = ?, entered_by = ?, responded_at = datetime('now'),
        declined_at = NULL, decline_reason = '' WHERE id = ?`)
        .run(clean(body.delivery, 60), clean(body.payment, 60), clean(body.note, 500), enteredBy, invite.id);
      if ('valid_until' in body) db.prepare('UPDATE invites SET valid_until = ? WHERE id = ?').run(validUntil, invite.id);
      saveTerms(invite.id, body);
      // Escolhas manuais que apontavam para itens que este fornecedor tirou deixam de valer.
      db.prepare(`DELETE FROM picks WHERE invite_id = ? AND item_id NOT IN (SELECT item_id FROM prices WHERE invite_id = ?)`)
        .run(invite.id, invite.id);
      // Responder com preços novos também responde ao pedido de desconto.
      const counter = pendingCounter(invite.id);
      if (counter) {
        db.prepare(`UPDATE counteroffers SET answer = 'novo_preco', answered_at = datetime('now'), new_total_cents = ?, answer_note = ? WHERE id = ?`)
          .run(offerTotal(items, prices), clean(body.note, 300), counter.id);
      }
    })();
    if (invite.responded_at) ctx.compras.recordPriceChanges(invite.id, before, prices);
    // Produtos que o fornecedor ofereceu fora da lista (opcional).
    if ('extra' in body) ctx.loja.saveSupplierOffers(invite.id, body.extra);
    return { ok: true };
  };

  app.post('/c/:token', (req, res) => {
    const data = repo.byToken(req.params.token);
    if (!data) return notFound(req, res);
    const { invite } = data;
    if (closedReason(invite)) return supplierPage(req, res, data, {}, 409);
    const r = saveAnswer(data, req.body);
    if (r.error) return supplierPage(req, res, { ...data, prices: r.prices }, { error: r.error }, 400);
    notifyReply(req, invite);
    res.redirect(`/c/${encodeURIComponent(req.params.token)}?ok=1`);
  });

  return { saveAnswer };
}

module.exports = { registerResposta };
