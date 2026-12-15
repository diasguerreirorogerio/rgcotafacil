'use strict';

// Busca simples: sem diferença de acento, maiúscula e pontuação, com todas as palavras digitadas.

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9@.]+/g, ' ').trim();

/** Palavras da busca (até 6, cada uma com pelo menos 2 letras ou 1 número). */
function terms(q) {
  return norm(q).split(' ').filter((w) => w.length >= 2 || /\d/.test(w)).slice(0, 6);
}

/** O texto tem todas as palavras? */
function matches(text, words) {
  if (!words.length) return false;
  const t = ` ${norm(text)} `;
  return words.every((w) => t.includes(w));
}

module.exports = { norm, terms, matches };
