'use strict';

/** Página pedida no endereço (?pagina=2), sempre dentro do que existe. */
function pageOf(raw, total, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  const n = Number(raw);
  const page = Number.isInteger(n) && n > 0 ? Math.min(n, pages) : 1;
  return { page, pages, total, size, offset: (page - 1) * size };
}

const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Texto da busca vindo do endereço (?q=...). */
const searchText = (raw) => (typeof raw === 'string' ? raw.trim().slice(0, 80) : '');

/** O texto tem todas as palavras da busca, sem contar acento e maiúscula? Busca vazia aceita tudo. */
function matches(text, query) {
  const t = plain(text);
  return plain(query).split(/\s+/).filter(Boolean).every((w) => t.includes(w));
}

/** Endereço com os parâmetros que têm valor: href('/produtos', { q: 'café', pagina: 2 }). */
function href(path, params) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null && v !== false)).toString();
  return qs ? `${path}?${qs}` : path;
}

module.exports = { pageOf, searchText, matches, href };
