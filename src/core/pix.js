'use strict';

// Chave Pix do fornecedor e o código "Pix copia e cola" (BR Code estático, padrão EMV do Banco Central).
// O código leva a chave, o nome de quem recebe, a cidade, o valor e um identificador; quem paga cola no app do banco,
// e o banco mostra o nome do dono da chave para conferir antes de pagar.

const onlyDigits = (s) => String(s ?? '').replace(/\D/g, '');

function cpfOk(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  for (const n of [9, 10]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    if (((s * 10) % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}

function cnpjOk(d) {
  if (!/^\d{14}$/.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((a, x, i) => a + x * Number(d[i]), 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

/**
 * Reconhece a chave: { ok, type: 'cpf'|'cnpj'|'email'|'telefone'|'aleatoria', key (como vai no código), label }.
 * Telefone vai no formato +55DDDNÚMERO. Chave que não se encaixa em nenhum tipo: { ok: false, error }.
 */
function parsePixKey(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, error: 'Informe a chave Pix.' };
  if (raw.length > 77) return { ok: false, error: 'A chave Pix está longa demais.' };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return { ok: true, type: 'aleatoria', key: raw.toLowerCase(), label: 'Chave aleatória' };
  }
  if (raw.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return { ok: false, error: 'O e-mail da chave Pix não parece certo.' };
    return { ok: true, type: 'email', key: raw.toLowerCase(), label: 'E-mail' };
  }
  const d = onlyDigits(raw);
  const looksPhone = raw.startsWith('+') || /\(\d{2}\)/.test(raw);
  if (!looksPhone && d.length === 11 && cpfOk(d)) return { ok: true, type: 'cpf', key: d, label: 'CPF' };
  if (!looksPhone && d.length === 14 && cnpjOk(d)) return { ok: true, type: 'cnpj', key: d, label: 'CNPJ' };
  let phone = d;
  if (phone.startsWith('55') && (phone.length === 12 || phone.length === 13)) phone = phone.slice(2);
  if (phone.length === 10 || phone.length === 11) return { ok: true, type: 'telefone', key: `+55${phone}`, label: 'Telefone' };
  if (d.length === 11 || d.length === 14) return { ok: false, error: 'O CPF ou CNPJ da chave Pix tem um número errado.' };
  return { ok: false, error: 'Não reconheci a chave Pix. Use CPF, CNPJ, e-mail, telefone com DDD ou a chave aleatória.' };
}

/** CRC16-CCITT (polinômio 0x1021, começando em 0xFFFF), em 4 letras maiúsculas. */
function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const field = (id, value) => `${id}${String(Buffer.byteLength(value, 'utf8')).padStart(2, '0')}${value}`;

/** Nome e cidade vão sem acento e em letras simples, como o padrão pede. */
const plain = (s, max) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^A-Za-z0-9 .\-]/g, ' ').replace(/\s+/g, ' ').trim()
  .slice(0, max);

/**
 * Monta o "Pix copia e cola". key já reconhecida (parsePixKey().key); amountCents opcional; txid só com letras e números.
 */
function pixCode({ key, name, city, amountCents = null, txid = '***' }) {
  const merchant = plain(name, 25) || 'RECEBEDOR';
  const town = plain(city, 15) || 'BRASIL';
  const id = String(txid || '***').replace(/[^A-Za-z0-9*]/g, '').slice(0, 25) || '***';
  let payload = field('00', '01')
    + field('26', field('00', 'br.gov.bcb.pix') + field('01', String(key)))
    + field('52', '0000')
    + field('53', '986');
  if (amountCents && amountCents > 0) payload += field('54', (amountCents / 100).toFixed(2));
  payload += field('58', 'BR') + field('59', merchant) + field('60', town) + field('62', field('05', id));
  payload += '6304';
  return payload + crc16(payload);
}

module.exports = { parsePixKey, pixCode, crc16, cpfOk, cnpjOk };
