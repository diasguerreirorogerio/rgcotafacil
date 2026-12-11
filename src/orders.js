'use strict';

// Pedidos de compra com situação: enviado, entregue e conferido (item a item).

const { promisedDays, dueDay, supplierRatings } = require('./core/rating');
const { sqlToDate, spDay } = require('./core/dates');
const { installmentsFor } = require('./core/payterms');
const { freightFor } = require('./core/split');
const { itemKey } = require('./core/history');

const ORDER_STATUS = { enviado: 'Enviado', entregue: 'Entregue', conferido: 'Conferido' };

function ordersOfQuote(db, quoteId) {
  const orders = db.prepare('SELECT * FROM orders WHERE quote_id = ? ORDER BY id').all(quoteId);
  const lines = db.prepare(`SELECT l.* FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.quote_id = ? ORDER BY l.id`).all(quoteId);
  return orders.map((o) => ({ ...o, lines: lines.filter((l) => l.order_id === o.id) }));
}

/**
 * Guarda o pedido como enviado, com uma cópia das linhas (se a escolha mudar depois, o pedido enviado não muda).
 * group: um item de compare().orders. Devolve o id do pedido, ou null se já havia pedido para o fornecedor.
 * O frete sai do que o fornecedor informou. As parcelas a pagar entram em Contas a pagar (accountId é a conta).
 */
function sendOrder(db, quoteId, group, { by = '', now = new Date(), approvedBy = '', accountId = null, storeId = null } = {}) {
  const exists = db.prepare('SELECT id FROM orders WHERE quote_id = ? AND invite_id = ?').get(quoteId, group.offer.id);
  if (exists) return null;
  const freight = freightFor(group.offer, group.total);
  return db.transaction(() => {
    const id = db.prepare(`INSERT INTO orders (quote_id, invite_id, supplier_id, delivery, due_on, total_cents, sent_at, sent_by,
        freight_cents, payment, approved_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      quoteId, group.offer.id, group.offer.supplier_id, group.offer.delivery || '',
      dueDay(now, promisedDays(group.offer.delivery)), group.total,
      now.toISOString().slice(0, 19).replace('T', ' '), by, freight, group.offer.payment || '', approvedBy,
    ).lastInsertRowid;
    const ins = db.prepare('INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of group.lines) ins.run(id, l.item.id, l.item.name, l.item.qty, l.item.unit, l.price);
    if (accountId != null) {
      addPayables(db, {
        accountId, storeId, orderId: id, supplierName: group.offer.name || '', terms: group.offer.payment || '',
        total: group.total + freight, baseDay: spDay(now), description: group.quoteTitle || '',
      });
    }
    return id;
  })();
}

/** Lança as parcelas de uma compra em Contas a pagar. Devolve { known } (false: condição não entendida, vence no dia). */
function addPayables(db, { accountId, storeId = null, orderId = null, supplierName, terms, total, baseDay, description = '' }) {
  const { known, parts } = installmentsFor(terms, total, baseDay);
  const note = known ? '' : 'Confira o vencimento: a condição de pagamento não foi entendida.';
  const ins = db.prepare(`INSERT INTO payables (account_id, store_id, order_id, supplier_name, description, due_on, amount_cents,
    installment, installments, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const p of parts) {
    ins.run(accountId, storeId, orderId, supplierName, description.slice(0, 120), p.due_on, p.amount_cents, p.installment, p.installments, note);
  }
  return { known };
}

/**
 * Conferência: quantidade recebida de cada linha, nota de 1 a 5 e observação.
 * received: { [lineId]: número } (linha sem número = recebeu tudo). Marca como conferido.
 */
function saveCheck(db, order, { received = {}, score = null, note = '', by = '', now = new Date(), accountId = null }) {
  const stamp = now.toISOString().slice(0, 19).replace('T', ' ');
  // Na primeira conferência, o que chegou entra no estoque dos produtos que têm estoque controlado.
  const first = order.status !== 'conferido';
  const stock = db.prepare(`UPDATE products SET stock_qty = stock_qty + ?, stock_updated_at = ?
    WHERE account_id = ? AND item_key = ? AND stock_qty IS NOT NULL`);
  db.transaction(() => {
    const up = db.prepare('UPDATE order_lines SET qty_received = ?, note = ? WHERE id = ? AND order_id = ?');
    for (const l of order.lines) {
      const r = received[l.id];
      const qty = r && Number.isFinite(r.qty) && r.qty >= 0 ? r.qty : l.qty;
      up.run(qty, String((r && r.note) || '').slice(0, 200), l.id, order.id);
      if (first && accountId != null && qty > 0) stock.run(qty, stamp, accountId, itemKey(l.name, l.unit));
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

module.exports = { ORDER_STATUS, ordersOfQuote, sendOrder, addPayables, saveCheck, ratingsFor };
