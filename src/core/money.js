'use strict';

// Valores em dinheiro são guardados em centavos (inteiros) para evitar erro de arredondamento.

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/**
 * Lê um preço digitado no jeito brasileiro e devolve centavos.
 * Aceita "24,90", "1.234,56", "R$ 24,90", "24.90" e também "1.500" ou "100.000" (ponto separando os milhares,
 * como se escreve no Brasil).
 * Devolve null quando o campo está vazio ou não é um número válido.
 */
function parseMoney(input) {
  let s = String(input ?? '').trim().replace(/R\$|\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/** Lê uma quantidade ("20", "1,5", "0.25"). Devolve null se não for maior que zero. */
function parseQty(input) {
  let s = String(input ?? '').trim().replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s) * 1000) / 1000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Formata centavos como "R$ 24,90". */
function formatBRL(cents) {
  return brl.format((cents || 0) / 100);
}

/** Formata centavos para o campo de preço: 2490 -> "24,90". */
function centsToInput(cents) {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

/** Subtotal de uma linha: preço unitário (centavos) vezes quantidade, arredondado ao centavo. */
function lineTotal(priceCents, qty) {
  return Math.round(priceCents * qty);
}

const UNITS = ['unidade', 'pacote', 'caixa', 'fardo', 'kg', 'litro', 'saco', 'dúzia', 'metro', 'galão'];
const PLURAL = {
  unidade: 'unidades', pacote: 'pacotes', caixa: 'caixas', fardo: 'fardos', kg: 'kg',
  litro: 'litros', saco: 'sacos', 'dúzia': 'dúzias', metro: 'metros', 'galão': 'galões',
};

function formatQtyNumber(qty) {
  return String(qty).replace('.', ',');
}

/** "20 pacotes", "1 caixa", "1,5 kg". */
function formatQty(qty, unit) {
  const u = qty === 1 ? unit : (PLURAL[unit] || unit);
  return `${formatQtyNumber(qty)} ${u}`;
}

module.exports = { parseMoney, parseQty, formatBRL, centsToInput, lineTotal, formatQty, formatQtyNumber, UNITS };
