'use strict';

/** Página pedida no endereço (?pagina=2), sempre dentro do que existe. */
function pageOf(raw, total, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  const n = Number(raw);
  const page = Number.isInteger(n) && n > 0 ? Math.min(n, pages) : 1;
  return { page, pages, total, size, offset: (page - 1) * size };
}

module.exports = { pageOf };
