'use strict';

// Código do boleto: aceita a linha digitável (47 números no boleto de banco, 48 na conta de consumo e nos tributos)
// ou o código de barras (44 números). Confere os dígitos verificadores e tira o valor e o vencimento.
// Boleto de banco: o vencimento vem do "fator de vencimento" (dias desde 07/10/1997). O fator chegou em 9999 em
// 21/02/2025 e voltou para 1000 em 22/02/2025; o sistema escolhe a data do ciclo mais perto do dia de hoje.
// Conta de consumo (começa com 8): não tem vencimento no código; o valor só vem quando o código diz que é valor.

const onlyDigits = (s) => String(s ?? '').replace(/\D/g, '');

/** Dígito do módulo 10 (pesos 2 e 1 da direita para a esquerda, somando os algarismos do produto). */
function mod10(num) {
  let sum = 0;
  let w = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    let p = Number(num[i]) * w;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    sum += p;
    w = w === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

/** Soma do módulo 11 com pesos 2 a 9 da direita para a esquerda. */
function sum11(num) {
  let sum = 0;
  let w = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    sum += Number(num[i]) * w;
    w = w === 9 ? 2 : w + 1;
  }
  return sum;
}

/** DV geral do boleto de banco: 11 menos o resto; 0, 10 e 11 viram 1. */
function mod11Bank(num) {
  const dv = 11 - (sum11(num) % 11);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** DV do módulo 11 das contas de consumo: resto 0 ou 1 dá 0; resto 10 dá 1; senão 11 menos o resto. */
function mod11Utility(num) {
  const r = sum11(num) % 11;
  if (r === 0 || r === 1) return 0;
  if (r === 10) return 1;
  return 11 - r;
}

const BASE_DAY = Date.UTC(1997, 9, 7, 12); // 07/10/1997
const NEW_CYCLE = Date.UTC(2025, 1, 22, 12); // 22/02/2025, fator 1000 de novo
const DAY_MS = 24 * 60 * 60 * 1000;
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Vencimento ("AAAA-MM-DD") do fator, escolhendo o ciclo mais perto de hoje. Fator 0: sem vencimento. */
function dueFromFactor(factor, today) {
  const f = Number(factor);
  if (!Number.isInteger(f) || f < 1000) return null;
  const ref = today ? Date.parse(`${today}T12:00:00Z`) : Date.now();
  const candidates = [BASE_DAY + f * DAY_MS, NEW_CYCLE + (f - 1000) * DAY_MS];
  candidates.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref));
  return isoOf(candidates[0]);
}

/** Linha digitável (47) de um código de barras de banco (44). */
function bankLineFromBarcode(bc) {
  const f1 = bc.slice(0, 4) + bc.slice(19, 24);
  const f2 = bc.slice(24, 34);
  const f3 = bc.slice(34, 44);
  return `${f1}${mod10(f1)}${f2}${mod10(f2)}${f3}${mod10(f3)}${bc[4]}${bc.slice(5, 19)}`;
}

/** Código de barras (44) de uma linha digitável de banco (47). */
function bankBarcodeFromLine(l) {
  return l.slice(0, 4) + l[32] + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
}

/** Conta de consumo: o 3º número diz como conferir (6 e 7: módulo 10; 8 e 9: módulo 11) e se o campo é valor (6 e 8). */
const utilityDv = (bc) => (bc[2] === '6' || bc[2] === '7' ? mod10 : mod11Utility);

function utilityLineFromBarcode(bc) {
  const dv = utilityDv(bc);
  let out = '';
  for (let i = 0; i < 4; i++) { const b = bc.slice(i * 11, i * 11 + 11); out += b + dv(b); }
  return out;
}

function formatLine(line) {
  if (line.length === 47) {
    return `${line.slice(0, 5)}.${line.slice(5, 10)} ${line.slice(10, 15)}.${line.slice(15, 21)} ${line.slice(21, 26)}.${line.slice(26, 32)} ${line[32]} ${line.slice(33)}`;
  }
  return [0, 1, 2, 3].map((i) => `${line.slice(i * 12, i * 12 + 11)}-${line[i * 12 + 11]}`).join(' ');
}

const fail = (error) => ({ ok: false, error });

/**
 * Lê o código colado. today ("AAAA-MM-DD") escolhe o ciclo do fator de vencimento.
 * Devolve { ok, kind: 'banco' | 'consumo', line (linha digitável, só números), barcode, formatted, amountCents | null,
 * dueOn | null, bank (3 números, só no boleto de banco) } ou { ok: false, error }.
 */
function parseBoleto(input, { today = null } = {}) {
  const d = onlyDigits(input);
  if (!d) return fail('Cole o código do boleto.');
  if (d.length === 47) {
    const fields = [[0, 9], [10, 20], [21, 31]];
    for (const [a, b] of fields) {
      if (mod10(d.slice(a, b)) !== Number(d[b])) return fail('O código tem um número errado. Confira e cole de novo.');
    }
    const bc = bankBarcodeFromLine(d);
    if (mod11Bank(bc.slice(0, 4) + bc.slice(5)) !== Number(bc[4])) return fail('O código tem um número errado. Confira e cole de novo.');
    return bankResult(bc, d, today);
  }
  if (d.length === 44 && d[0] !== '8') {
    if (mod11Bank(d.slice(0, 4) + d.slice(5)) !== Number(d[4])) return fail('O código de barras tem um número errado. Confira e cole de novo.');
    return bankResult(d, bankLineFromBarcode(d), today);
  }
  if (d.length === 48 && d[0] === '8') {
    const bc = [0, 1, 2, 3].map((i) => d.slice(i * 12, i * 12 + 11)).join('');
    if (!/[6-9]/.test(bc[2])) return fail('Este código de conta não é reconhecido.');
    const dv = utilityDv(bc);
    for (let i = 0; i < 4; i++) {
      if (dv(d.slice(i * 12, i * 12 + 11)) !== Number(d[i * 12 + 11])) return fail('O código tem um número errado. Confira e cole de novo.');
    }
    return utilityResult(bc, d);
  }
  if (d.length === 44 && d[0] === '8') {
    if (!/[6-9]/.test(d[2])) return fail('Este código de conta não é reconhecido.');
    return utilityResult(d, utilityLineFromBarcode(d));
  }
  return fail('O código do boleto tem 47 ou 48 números (linha digitável) ou 44 (código de barras).');
}

function bankResult(bc, line, today) {
  const amount = Number(bc.slice(9, 19));
  return {
    ok: true, kind: 'banco', line, barcode: bc, formatted: formatLine(line), bank: bc.slice(0, 3),
    amountCents: amount > 0 ? amount : null, dueOn: dueFromFactor(bc.slice(5, 9), today),
  };
}

function utilityResult(bc, line) {
  const dv = utilityDv(bc);
  if (dv(bc.slice(0, 3) + bc.slice(4)) !== Number(bc[3])) return fail('O código tem um número errado. Confira e cole de novo.');
  const isValue = bc[2] === '6' || bc[2] === '8';
  const amount = isValue ? Number(bc.slice(4, 15)) : 0;
  return { ok: true, kind: 'consumo', line, barcode: bc, formatted: formatLine(line), bank: null, amountCents: amount > 0 ? amount : null, dueOn: null };
}

module.exports = { parseBoleto, mod10, mod11Bank, mod11Utility, dueFromFactor, bankLineFromBarcode, utilityLineFromBarcode, formatLine };
