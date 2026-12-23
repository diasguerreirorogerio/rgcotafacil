'use strict';

// Importa a NF-e de compra para o histórico de preços: primeiro uma conferência na tela, depois grava.

const { currentNames } = require('./juntar');
const { itemKey } = require('./core/history');
const { toSqlUtc, sqlToDate } = require('./core/dates');
const { rememberProducts, listProducts } = require('./products');
const { words } = require('./core/names');

/** Produto da loja mais parecido com o nome da nota (mesmas palavras), ou null. */
function suggestProduct(products, line) {
  // Mesmo código de barras (EAN) é o mesmo produto, mesmo com nome diferente.
  if (line.ean) {
    const byCode = products.find((p) => p.barcode && p.barcode === line.ean);
    if (byCode) return byCode;
  }
  const exact = products.find((p) => p.item_key === itemKey(line.name, line.unit || p.unit) && (!line.unit || p.unit === line.unit));
  if (exact) return exact;
  const a = words(line.name);
  let best = null; let bestScore = 0;
  for (const p of products) {
    const b = words(p.name);
    let common = 0;
    for (const w of a) if (b.has(w)) common++;
    if (!common) continue;
    // A nota costuma ter nomes mais longos que a lista da loja: pesa mais o que o nome menor tem em comum.
    const score = 0.7 * (common / Math.min(a.size, b.size)) + 0.3 * (common / Math.max(a.size, b.size))
      + (line.unit && p.unit === line.unit ? 0.1 : 0);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  return bestScore >= 0.6 ? best : null;
}

/** Fornecedor cadastrado com o mesmo nome (sem acento e maiúsculas), ou null. */
function suggestSupplier(suppliers, name) {
  const k = itemKey(name, '');
  return suppliers.find((s) => itemKey(s.name, '') === k) || null;
}

/** Guarda a nota lida como rascunho. Devolve { id } ou { duplicate } quando a mesma nota já foi importada. */
function savePreview(db, { accountId, storeId, parsed, by }) {
  if (parsed.key) {
    const dup = db.prepare(`SELECT * FROM nfe_imports WHERE account_id = ? AND access_key = ? AND status = 'importada'`).get(accountId, parsed.key);
    if (dup) return { duplicate: dup };
  }
  db.prepare(`DELETE FROM nfe_imports WHERE account_id = ? AND status = 'rascunho' AND created_at < datetime('now', '-1 day')`).run(accountId);
  const id = db.prepare(`INSERT INTO nfe_imports (account_id, store_id, access_key, number, supplier_name, supplier_doc, issued_at, total_cents, items_json, created_by,
      dups_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    accountId, storeId, parsed.key, parsed.number, parsed.supplier.name, parsed.supplier.doc, toSqlUtc(parsed.issuedAt),
    parsed.totalCents, JSON.stringify(parsed.items), by, JSON.stringify(parsed.dups || []),
  ).lastInsertRowid;
  return { id };
}

function loadImport(db, id, accountId) {
  const row = db.prepare('SELECT * FROM nfe_imports WHERE id = ? AND account_id = ?').get(id, accountId);
  if (!row) return null;
  let items = [];
  try { items = JSON.parse(row.items_json); } catch { items = []; }
  let dups = [];
  try { dups = JSON.parse(row.dups_json || '[]'); } catch { dups = []; }
  return { ...row, items, dups: Array.isArray(dups) ? dups : [] };
}

/**
 * Grava no histórico. choices: [{ action: 'ignorar' | 'novo' | <id do produto>, unitCents, name, unit, category }] na ordem das linhas.
 * supplier: { id } de um fornecedor da conta, ou { name } para cadastrar.
 * Devolve quantas linhas entraram.
 */
function confirmImport(db, imp, { choices, supplier, by }) {
  return db.transaction(() => {
    let supplierId = supplier.id || null;
    let supplierName = '';
    if (supplierId) {
      const s = db.prepare('SELECT id, name FROM suppliers WHERE id = ? AND user_id = ?').get(supplierId, imp.account_id);
      if (!s) supplierId = null; else supplierName = s.name;
    }
    if (!supplierId) {
      supplierName = String(supplier.name || imp.supplier_name).trim().slice(0, 80) || 'Fornecedor da nota';
      supplierId = db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(imp.account_id, supplierName, '').lastInsertRowid;
    }
    const products = new Map(listProducts(db, imp.account_id, 5000).map((p) => [p.id, p]));
    const ins = db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name,
      price_cents, bought, recorded_at, source, nfe_id) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'nfe', ?)`);
    const title = `Nota fiscal ${imp.number || ''}`.trim();
    const fresh = [];
    const codes = [];
    let n = 0;
    imp.items.forEach((line, i) => {
      const c = choices[i] || { action: 'ignorar' };
      if (c.action === 'ignorar') return;
      const price = Number.isInteger(c.unitCents) && c.unitCents >= 0 ? c.unitCents : line.unitCents;
      let name; let unit;
      const prod = c.action !== 'novo' ? products.get(Number(c.action)) : null;
      if (prod) { name = prod.name; unit = prod.unit; } else {
        name = String(c.name || line.name).trim().slice(0, 120) || line.name;
        unit = c.unit || line.unit || 'unidade';
        // Nome que já foi juntado a outro produto entra com o nome que ficou.
        ({ name } = currentNames(db, imp.account_id, [{ name, unit }])[0]);
        fresh.push({ name, unit, qty: line.qty, category: c.category || '' });
      }
      ins.run(imp.account_id, imp.store_id, title, itemKey(name, unit), name, unit, line.qty, supplierId, supplierName, price, imp.issued_at, imp.id);
      if (line.ean) codes.push([line.ean, itemKey(name, unit)]);
      n++;
    });
    if (fresh.length) rememberProducts(db, imp.account_id, fresh);
    // O código de barras da nota fica no produto (só se ele ainda não tinha um), para ler pela câmera depois.
    const setCode = db.prepare(`UPDATE products SET barcode = ? WHERE account_id = ? AND item_key = ? AND barcode = ''
      AND NOT EXISTS (SELECT 1 FROM products p2 WHERE p2.account_id = ? AND p2.barcode = ?)`);
    for (const [ean, key] of codes) setCode.run(ean, imp.account_id, key, imp.account_id, ean);
    db.prepare(`UPDATE nfe_imports SET status = 'importada', imported_at = datetime('now'), supplier_id = ?, created_by = ? WHERE id = ?`)
      .run(supplierId, by, imp.id);
    return n;
  })();
}

/** Desfaz a importação: apaga as linhas do histórico, as duplicatas ainda não pagas que ela lançou em A pagar e a nota. */
function deleteImport(db, imp) {
  db.transaction(() => {
    db.prepare('DELETE FROM price_history WHERE nfe_id = ?').run(imp.id);
    db.prepare('DELETE FROM payables WHERE nfe_id = ? AND paid_at IS NULL').run(imp.id);
    db.prepare('DELETE FROM nfe_imports WHERE id = ?').run(imp.id);
  })();
}

const issuedDate = (imp) => sqlToDate(imp.issued_at);

module.exports = { suggestProduct, suggestSupplier, savePreview, loadImport, confirmImport, deleteImport, issuedDate };
