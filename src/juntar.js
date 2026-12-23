'use strict';

// Junta dois cadastros num só, levando junto tudo o que estava ligado ao que sai. Tudo ou nada, numa transação.

const { itemKey } = require('./core/history');

class MergeError extends Error {}

/** Colunas que apontam para a tabela, em todo o banco: [{ table, column }]. Tabela nova entra sozinha. */
function linksTo(db, target) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .flatMap(({ name }) => db.pragma(`foreign_key_list(${name})`).filter((f) => f.table === target).map((f) => ({ table: name, column: f.from })));
}

/** Troca drop por keep em todas as ligações. Sobra só o que já existia igual em keep; fora das tabelas esperadas, desfaz tudo. */
function moveLinks(db, target, keep, drop, canDrop) {
  for (const { table, column } of linksTo(db, target)) {
    db.prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep, drop);
    const left = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`).get(drop).c;
    if (left && !canDrop.includes(table)) throw new MergeError('Há registros dos dois cadastros que não podem virar um só. Nada foi mudado.');
  }
}

const empty = (v) => v == null || v === '';

// Tabelas que guardam o produto pela chave (nome + unidade), com a coluna do nome.
const BY_KEY = [
  ['price_history', 'item_name'], ['losses', 'name'], ['product_lots', 'name'], ['competitor_prices', 'name'], ['price_agreements', 'name'],
];
// Tabelas que guardam só o nome e a unidade digitados, e como chegar à conta.
const BY_NAME = [
  ['items', 'quote_id IN (SELECT id FROM quotes WHERE user_id = ?)'],
  ['order_lines', 'order_id IN (SELECT o.id FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE q.user_id = ?)'],
  ['supplier_offers', 'invite_id IN (SELECT i.id FROM invites i JOIN quotes q ON q.id = i.quote_id WHERE q.user_id = ?)'],
  ['list_template_items', 'template_id IN (SELECT id FROM list_templates WHERE account_id = ?)'],
  ['shopping_notes', 'account_id = ?'],
  ['customer_orders', 'account_id = ?'],
];

/** O que foi gravado com a chave ou o nome de from passa para o nome de to. Os dois têm a mesma unidade. */
function moveKey(db, accountId, from, to) {
  for (const [table, name] of BY_KEY) {
    db.prepare(`UPDATE OR IGNORE ${table} SET item_key = ?, ${name} = ? WHERE account_id = ? AND item_key = ?`).run(to.item_key, to.name, accountId, from.item_key);
  }
  // Preço combinado com o mesmo fornecedor nos dois produtos: fica o do produto que fica.
  db.prepare('DELETE FROM price_agreements WHERE account_id = ? AND item_key = ?').run(accountId, from.item_key);
  db.prepare(`UPDATE price_list_items SET item_key = ?, name = ? WHERE item_key = ?
    AND list_id IN (SELECT id FROM price_lists WHERE account_id = ?)`).run(to.item_key, to.name, from.item_key, accountId);
  const mine = (r) => itemKey(r.name, r.unit) === from.item_key;
  for (const [table, where] of BY_NAME) {
    const up = db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`);
    for (const r of db.prepare(`SELECT id, name, unit FROM ${table} WHERE ${where}`).all(accountId)) if (mine(r)) up.run(to.name, r.id);
  }
  // A cotação que se repete sozinha guarda a lista em texto.
  for (const r of db.prepare('SELECT id, items_json FROM recurrences WHERE account_id = ?').all(accountId)) {
    let list;
    try { list = JSON.parse(r.items_json); } catch { continue; }
    if (!Array.isArray(list) || !list.some((it) => it && mine(it))) continue;
    db.prepare('UPDATE recurrences SET items_json = ? WHERE id = ?').run(JSON.stringify(list.map((it) => (it && mine(it) ? { ...it, name: to.name } : it))), r.id);
  }
}

/**
 * O produto drop vira keep: histórico, estoque, validades, kits, listas e cotações passam para keep.
 * renaming: keep está sendo editado para ficar com o nome e a unidade de drop, então é a chave de drop que continua valendo.
 */
function mergeProducts(db, accountId, keepId, dropId, { renaming = false } = {}) {
  return db.transaction(() => {
    const get = (id) => db.prepare('SELECT * FROM products WHERE id = ? AND account_id = ?').get(id, accountId);
    const keep = get(keepId); const drop = get(dropId);
    if (!keep || !drop || keep.id === drop.id) throw new MergeError('Escolha dois produtos diferentes da sua lista.');
    if (keep.unit !== drop.unit && !renaming) throw new MergeError(`As unidades são diferentes (${keep.unit} e ${drop.unit}), então os preços não se comparam. Acerte a unidade antes de juntar.`);

    const [from, to] = renaming ? [keep, drop] : [drop, keep];
    // Editado com troca de unidade: os preços antigos eram de outra unidade e ficam no histórico como estavam.
    if (from.unit === to.unit) moveKey(db, accountId, from, to);

    // Kit com os dois produtos: soma as quantidades.
    db.prepare(`UPDATE kit_items SET qty = qty + (SELECT d.qty FROM kit_items d WHERE d.kit_id = kit_items.kit_id AND d.product_id = ?)
      WHERE product_id = ? AND EXISTS (SELECT 1 FROM kit_items d WHERE d.kit_id = kit_items.kit_id AND d.product_id = ?)`).run(drop.id, keep.id, drop.id);
    moveLinks(db, 'products', keep.id, drop.id, ['kit_items', 'product_substitutes', 'catalog_items']);

    const stock = keep.stock_qty == null ? drop.stock_qty : drop.stock_qty == null ? keep.stock_qty : Math.round((keep.stock_qty + drop.stock_qty) * 1000) / 1000;
    const pick = (c) => (empty(keep[c]) ? drop[c] : keep[c]);
    // Medida da embalagem anda junto: não mistura a quantidade de um com a unidade do outro.
    const measure = keep.content_qty == null ? drop : keep;
    db.prepare('DELETE FROM products WHERE id = ?').run(drop.id);
    db.prepare(`UPDATE products SET stock_qty = ?, stock_updated_at = CASE WHEN ? THEN datetime('now') ELSE stock_updated_at END, min_qty = ?, category = ?, barcode = ?,
      target_cents = ?, sale_cents = ?, sale_updated_at = ?, preferred_supplier_id = ?, min_shelf_days = ?, rejected_brands = ?, pack_qty = ?,
      content_qty = ?, content_unit = ?, location = ?, used_at = MAX(used_at, ?), inactive_at = ? WHERE id = ?`).run(
      stock, stock !== keep.stock_qty ? 1 : 0, pick('min_qty'), pick('category'), pick('barcode'), pick('target_cents'), pick('sale_cents'),
      keep.sale_cents == null ? drop.sale_updated_at : keep.sale_updated_at, pick('preferred_supplier_id'), pick('min_shelf_days'), pick('rejected_brands'),
      pick('pack_qty'), measure.content_qty, measure.content_unit, pick('location'), drop.used_at, keep.inactive_at && drop.inactive_at ? keep.inactive_at : null, keep.id,
    );
    // Quem digitar ou importar o nome antigo cai no produto que ficou.
    if (from.unit === to.unit) db.prepare('INSERT OR REPLACE INTO product_aliases (account_id, item_key, name, product_id) VALUES (?, ?, ?, ?)').run(accountId, from.item_key, from.name, keep.id);
    return { keep, drop, stock };
  })();
}

/** Nome de produto que já foi juntado a outro vira o nome que ficou. Produto que existe com o nome digitado vale mais. */
function currentNames(db, accountId, items) {
  const q = db.prepare(`SELECT p.name, p.unit FROM product_aliases a JOIN products p ON p.id = a.product_id
    WHERE a.account_id = ? AND a.item_key = ? AND NOT EXISTS (SELECT 1 FROM products x WHERE x.account_id = a.account_id AND x.item_key = a.item_key)`);
  return items.map((it) => {
    const p = q.get(accountId, itemKey(it.name, it.unit));
    return p && p.unit === it.unit ? { ...it, name: p.name } : it;
  });
}

const digits = (s) => String(s || '').replace(/\D/g, '');

/** O fornecedor drop vira keep: cotações, pedidos, histórico, contas e tudo o que estava ligado a ele. */
function mergeSuppliers(db, accountId, keepId, dropId) {
  return db.transaction(() => {
    const get = (id) => db.prepare('SELECT * FROM suppliers WHERE id = ? AND user_id = ?').get(id, accountId);
    const keep = get(keepId); const drop = get(dropId);
    if (!keep || !drop || keep.id === drop.id) throw new MergeError('Escolha dois fornecedores diferentes.');
    if (digits(keep.doc) && digits(drop.doc) && digits(keep.doc) !== digits(drop.doc)) {
      throw new MergeError('Os dois têm CNPJ ou CPF diferentes, então são empresas diferentes. Se um deles está errado, acerte na ficha antes de juntar.');
    }
    // Os dois na mesma cotação: sai o convite que ficou sem resposta. Se os dois responderam, a pessoa decide antes.
    const both = db.prepare(`SELECT k.id AS keep_id, d.id AS drop_id, q.title,
        k.responded_at IS NOT NULL OR EXISTS (SELECT 1 FROM orders o WHERE o.invite_id = k.id) AS keep_used,
        d.responded_at IS NOT NULL OR EXISTS (SELECT 1 FROM orders o WHERE o.invite_id = d.id) AS drop_used
      FROM invites k JOIN invites d ON d.quote_id = k.quote_id JOIN quotes q ON q.id = k.quote_id WHERE k.supplier_id = ? AND d.supplier_id = ?`).all(keep.id, drop.id);
    const clash = both.filter((x) => x.keep_used && x.drop_used);
    if (clash.length) {
      throw new MergeError(`Os dois responderam a mesma cotação (${clash.slice(0, 3).map((x) => `“${x.title}”`).join(', ')}${clash.length > 3 ? ' e outras' : ''}). Tire um deles dessa cotação antes de juntar.`);
    }
    for (const x of both) db.prepare('DELETE FROM invites WHERE id = ?').run(x.drop_used ? x.keep_id : x.drop_id);

    // Onde o nome fica escrito: passa a ser o de quem ficou. A nota fiscal continua com o nome que veio nela.
    for (const { name: table } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      const cols = db.pragma(`table_info(${table})`).map((c) => c.name);
      if (table === 'nfe_imports' || !cols.includes('supplier_name') || !cols.includes('account_id')) continue;
      db.prepare(`UPDATE ${table} SET supplier_name = ? WHERE account_id = ? AND ${cols.includes('supplier_id')
        ? '(supplier_id = ? OR (supplier_id IS NULL AND supplier_name = ?))' : '(? IS NOT NULL AND supplier_name = ?)'}`).run(keep.name, accountId, drop.id, drop.name);
    }
    for (const r of db.prepare('SELECT id, suppliers_json FROM recurrences WHERE account_id = ?').all(accountId)) {
      let ids;
      try { ids = JSON.parse(r.suppliers_json); } catch { continue; }
      if (!Array.isArray(ids) || !ids.includes(drop.id)) continue;
      db.prepare('UPDATE recurrences SET suppliers_json = ? WHERE id = ?').run(JSON.stringify([...new Set(ids.map((i) => (i === drop.id ? keep.id : i)))]), r.id);
    }
    moveLinks(db, 'suppliers', keep.id, drop.id, ['supplier_group_members', 'price_agreements']);

    const pick = (c) => (empty(keep[c]) ? drop[c] : keep[c]);
    const pix = keep.pix_key ? keep : drop;
    const susp = keep.suspended_on ? keep : drop;
    const notes = [...new Set([keep.notes, drop.notes].map((n) => String(n || '').trim()).filter(Boolean))].join('\n');
    db.prepare('DELETE FROM suppliers WHERE id = ?').run(drop.id);
    db.prepare(`UPDATE suppliers SET phone = ?, doc = ?, email = ?, contact = ?, schedule = ?, notes = ?, portal_token = ?, credit_limit_cents = ?, order_days = ?,
      pix_key = ?, pix_city = ?, suspended_on = ?, suspended_until = ?, suspended_reason = ?, suspended_by = ?, archived_at = ? WHERE id = ?`).run(
      pick('phone'), pick('doc'), pick('email'), pick('contact'), pick('schedule'), notes, pick('portal_token'), pick('credit_limit_cents'), pick('order_days'),
      pix.pix_key, pix.pix_city, susp.suspended_on, susp.suspended_until, susp.suspended_reason, susp.suspended_by,
      keep.archived_at && drop.archived_at ? keep.archived_at : null, keep.id,
    );
    return { keep, drop };
  })();
}

module.exports = { mergeProducts, mergeSuppliers, currentNames, MergeError };
