'use strict';

// Planilha CSV no jeito que o Excel brasileiro abre: separador ";", vírgula decimal e UTF-8 com BOM.

/** Centavos -> "24,90" (sem R$, para a planilha somar). */
const csvMoney = (cents) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));
const csvNumber = (n) => (n == null ? '' : String(n).replace('.', ','));

function cell(v) {
  let s = v == null ? '' : String(v);
  // Texto que começa com = + - @ viraria fórmula no Excel. Número negativo ("-12,50") continua número, para a planilha somar.
  if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(,\d+)?$/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** rows: lista de listas. Devolve o texto do arquivo, com BOM. */
function toCsv(rows) {
  return `﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

/** Nome de arquivo seguro: "cotacao-reposicao-da-semana.csv". */
function fileName(base) {
  const slug = String(base || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${slug || 'planilha'}.csv`;
}

module.exports = { toCsv, csvMoney, csvNumber, fileName };
