'use strict';

// Pedidos de compra com situação: enviado, entregue e conferido (item a item).

const { promisedDays, dueDay, supplierRatings } = require('./core/rating');
const { sqlToDate } = require('./core/dates');

const ORDER_STATUS = { enviado: 'Enviado', entregue: 'Entregue', conferido: 'Conferido' };

function ordersOfQuote(db, quoteId) {
  const orders = db.prepare('SELECT * FROM orders WHERE quote_id = ? ORDER BY id').all(quoteId);
  const lines = db.prepare(`SELECT l.* FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.quote_id = ? ORDER BY l.id`).all(quoteId);
  return orders.map((o) => ({ ...o, lines: lines.filter((l) => l.order_id === o.id) }));
}

/**
 * Guarda o pedido como enviado, com uma cópia das linhas (se a escolha mudar depois, o pedido enviado não muda).
 * group: um item de compare().orders. Devolve o id do pedido, ou null se já havia pedido para o fornecedor.
 */
function sendOrder(db, quoteId, group, { by = '', now = new Date() } = {}) {
  const exists = db.prepare('SELECT id FROM orders WHERE quote_id = ? AND invite_id = ?').get(quoteId, group.offer.id);
  if (exists) return null;
  return db.transaction(() => {
    const id = db.prepare(`INSERT INTO orders (quote_id, invite_id, supplier_id, delivery, due_on, total_cents, sent_at, sent_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      quoteId, group.offer.id, group.offer.supplier_id, group.offer.delivery || '',
      dueDay(now, promisedDays(group.offer.delivery)), group.total,
      now.toISOString().slice(0, 19).replace('T', ' '), by,
    ).lastInsertRowid;
    const ins = db.prepare('INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of group.lines) ins.run(id, l.item.id, l.item.name, l.item.qty, l.item.unit, l.price);
    return id;
  })();
}

/**
 * Conferência: quantidade recebida de cada linha, nota de 1 a 5 e observação.
 * received: { [lineId]: número } (linha sem número = recebeu tudo). Marca como conferido.
 */
function saveCheck(db, order, { received = {}, score = null, note = '', by = '', now = new Date() }) {
  const stamp = now.toISOString().slice(0, 19).replace('T', ' ');
  db.transaction(() => {
    const up = db.prepare('UPDATE order_lines SET qty_received = ?, note = ? WHERE id = ? AND order_id = ?');
    for (const l of order.lines) {
      const r = received[l.id];
      const qty = r && Number.isFinite(r.qty) && r.qty >= 0 ? r.qty : l.qty;
      up.run(qty, String((r && r.note) || '').slice(0, 200), l.id, order.id);
    }
    db.prepare(`UPDATE orders SET status = 'conferido', delivered_at = COALESCE(delivered_at, ?), checked_at = ?, checked_by = ?,
      score = ?, note = ? WHERE id = ?`).run(stamp, stamp, by, score, String(note || '').slice(0, 500), order.id);
  })();
}

/** Avaliação de cada fornecedor da conta: Map(supplier_id -> resumo). */
function ratingsFor(db, accountId) {
  const orders = db.prepare(`SELECT o.id, o.supplier_id, o.status, o.due_on, o.delivered_at, o.score FROM orders o
    JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ?`).all(accountId)
    .map((o) => ({ ...o, delivered_at: sqlToDate(o.delivered_at) }));
  const lines = db.prepare(`SELECT l.order_id, l.qty, l.qty_received FROM order_lines l JOIN orders o ON o.id = l.order_id
    JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ? AND o.status = 'conferido'`).all(accountId);
  return supplierRatings(orders, lines);
}

module.exports = { ORDER_STATUS, ordersOfQuote, sendOrder, saveCheck, ratingsFor };
