'use strict';

// Feriados da própria loja (estaduais, municipais, aniversário da cidade). Valem junto com os nacionais
// para passar vencimentos ao próximo dia útil.

/** Map de "AAAA-MM-DD" ou "MM-DD" para o nome, dos feriados cadastrados pela conta. */
function holidaysOf(db, accountId) {
  if (!accountId) return new Map();
  try {
    return new Map(db.prepare('SELECT day, name FROM holidays WHERE account_id = ?').all(accountId).map((h) => [h.day, h.name]));
  } catch {
    return new Map();
  }
}

module.exports = { holidaysOf };
