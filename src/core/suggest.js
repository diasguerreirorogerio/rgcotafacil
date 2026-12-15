'use strict';

// Sugestão de fornecedores para uma cotação: quem já cotou ou vendeu os mesmos produtos.

/**
 * keys: chaves dos produtos da cotação (itemKey). rows: linhas do histórico de preços da conta.
 * skip: ids de fornecedores que não entram (já chamados ou arquivados). names: Map(id -> nome atual).
 * Devolve até `limit` sugestões [{ supplier_id, name, quoted, bought, last }], quem cobre mais produtos primeiro.
 */
function suggestSuppliers(keys, rows, { skip = new Set(), names = new Map(), limit = 5 } = {}) {
  const want = new Set(keys);
  if (!want.size) return [];
  const map = new Map();
  for (const r of rows) {
    if (r.supplier_id == null || skip.has(r.supplier_id) || !want.has(r.item_key)) continue;
    if (!names.size || names.has(r.supplier_id)) {
      if (!map.has(r.supplier_id)) map.set(r.supplier_id, { supplier_id: r.supplier_id, name: names.get(r.supplier_id) || r.supplier_name, quoted: new Set(), bought: new Set(), last: '' });
      const s = map.get(r.supplier_id);
      s.quoted.add(r.item_key);
      if (r.bought) s.bought.add(r.item_key);
      if (r.recorded_at > s.last) s.last = r.recorded_at;
    }
  }
  return [...map.values()]
    .map((s) => ({ ...s, quoted: s.quoted.size, bought: s.bought.size }))
    .sort((a, b) => b.quoted - a.quoted || b.bought - a.bought || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0) || a.name.localeCompare(b.name, 'pt-BR'))
    .slice(0, limit);
}

module.exports = { suggestSuppliers };
