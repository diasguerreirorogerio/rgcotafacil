'use strict';

// Acesso aos dados de uma cotação, já no formato que a comparação usa.

const { bonusLabel } = require('./core/bonus');

function quoteRepo(db) {
  const q = {
    quote: db.prepare('SELECT * FROM quotes WHERE id = ? AND user_id = ?'),
    items: db.prepare('SELECT id, name, qty, unit, category, note FROM items WHERE quote_id = ? ORDER BY position, id'),
    invites: db.prepare(`SELECT i.*, s.name, s.phone,
                           (SELECT MAX(r.created_at) FROM invite_reminders r WHERE r.invite_id = i.id) AS reminded_at
                         FROM invites i JOIN suppliers s ON s.id = i.supplier_id
                         WHERE i.quote_id = ? ORDER BY i.id`),
    prices: db.prepare(`SELECT p.invite_id, p.item_id, p.price_cents, p.note, p.bonus_qty FROM prices p
                        JOIN invites i ON i.id = p.invite_id WHERE i.quote_id = ?`),
    picks: db.prepare('SELECT item_id, invite_id FROM picks WHERE quote_id = ?'),
    byToken: db.prepare(`SELECT i.*, s.name, s.phone, q.title, q.status, q.deadline_at, q.need_by, q.user_id, q.store_id, u.shop_name
                         FROM invites i JOIN suppliers s ON s.id = i.supplier_id
                         JOIN quotes q ON q.id = i.quote_id JOIN users u ON u.id = q.user_id
                         WHERE i.token = ?`),
  };

  function load(quoteId, userId) {
    const quote = q.quote.get(quoteId, userId);
    if (!quote) return null;
    const items = q.items.all(quote.id);
    const pricesByInvite = new Map();
    const notesByInvite = new Map();
    const bonusByInvite = new Map();
    for (const p of q.prices.all(quote.id)) {
      if (!pricesByInvite.has(p.invite_id)) { pricesByInvite.set(p.invite_id, {}); notesByInvite.set(p.invite_id, {}); bonusByInvite.set(p.invite_id, {}); }
      pricesByInvite.get(p.invite_id)[p.item_id] = p.price_cents;
      // A bonificação aparece junto da marca: na comparação, no texto do pedido e na cópia guardada do pedido.
      const note = [p.note, p.bonus_qty > 0 ? bonusLabel(p.bonus_qty) : ''].filter(Boolean).join(' · ');
      if (note) notesByInvite.get(p.invite_id)[p.item_id] = note;
      if (p.bonus_qty > 0) bonusByInvite.get(p.invite_id)[p.item_id] = p.bonus_qty;
    }
    // notes: marca ou observação que o fornecedor deu para cada item (só os que têm); bonus: unidades grátis de cada item.
    const invites = q.invites.all(quote.id).map((inv) => ({
      ...inv, prices: pricesByInvite.get(inv.id) || {}, notes: notesByInvite.get(inv.id) || {}, bonus: bonusByInvite.get(inv.id) || {},
    }));
    const offers = invites.filter((i) => i.responded_at);
    const picks = Object.fromEntries(q.picks.all(quote.id).map((p) => [p.item_id, p.invite_id]));
    return { quote, items, invites, offers, picks };
  }

  function byToken(token) {
    const inv = q.byToken.get(String(token || ''));
    if (!inv) return null;
    const items = q.items.all(inv.quote_id);
    const rows = db.prepare('SELECT item_id, price_cents, note, bonus_qty FROM prices WHERE invite_id = ?').all(inv.id);
    const prices = Object.fromEntries(rows.map((p) => [p.item_id, p.price_cents]));
    const notes = Object.fromEntries(rows.filter((p) => p.note).map((p) => [p.item_id, p.note]));
    const bonus = Object.fromEntries(rows.filter((p) => p.bonus_qty > 0).map((p) => [p.item_id, p.bonus_qty]));
    return { invite: inv, items, prices, notes, bonus };
  }

  return { load, byToken };
}

module.exports = { quoteRepo };
