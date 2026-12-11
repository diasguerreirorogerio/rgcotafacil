'use strict';

// Categorias de produto (bebidas, limpeza, hortifrúti...). Servem para agrupar a lista e a comparação.

const DEFAULT_CATEGORIES = [
  'Bebidas', 'Carnes', 'Descartáveis', 'Frios e laticínios', 'Higiene', 'Hortifrúti', 'Limpeza', 'Mercearia', 'Padaria', 'Pet',
];

/** Limpa o nome da categoria: sem espaços sobrando, até 40 letras, primeira maiúscula. */
function cleanCategory(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return t ? t[0].toLocaleUpperCase('pt-BR') + t.slice(1) : '';
}

/**
 * Agrupa as linhas por categoria, em ordem alfabética, com "Sem categoria" no fim.
 * Dentro de cada grupo a ordem original fica. Se nenhuma linha tem categoria, devolve um grupo só com label null.
 */
function groupByCategory(rows, catOf = (r) => r.category) {
  const map = new Map();
  for (const r of rows) {
    const c = cleanCategory(catOf(r));
    if (!map.has(c)) map.set(c, []);
    map.get(c).push(r);
  }
  if (map.size === 1 && map.has('')) return [{ label: null, rows }];
  return [...map.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'pt-BR')))
    .map(([c, list]) => ({ label: c || 'Sem categoria', rows: list }));
}

/** Categorias para sugerir num campo: as padrão mais as que a loja já usa. */
function categoryChoices(used = []) {
  const set = new Set(DEFAULT_CATEGORIES);
  for (const c of used) if (cleanCategory(c)) set.add(cleanCategory(c));
  return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

module.exports = { DEFAULT_CATEGORIES, cleanCategory, groupByCategory, categoryChoices };
