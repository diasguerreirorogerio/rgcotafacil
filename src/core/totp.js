'use strict';

// Código de 6 dígitos que muda a cada 30 segundos (o mesmo dos aplicativos autenticadores, RFC 6238).

const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Chave inválida.');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Chave nova (160 bits), em base32. */
const newSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(secret, counter) {
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1e6).padStart(6, '0');
}

const stepOf = (now) => Math.floor(now.getTime() / 30000);

/** Código de agora (para testes). */
const codeAt = (secret, now = new Date()) => hotp(secret, stepOf(now));

/**
 * Confere o código. Aceita o intervalo anterior e o seguinte (relógio do celular um pouco fora).
 * lastStep: último intervalo já usado; o mesmo código não vale duas vezes.
 * Devolve o intervalo usado, ou null.
 */
function verify(secret, code, { now = new Date(), lastStep = 0, window = 1 } = {}) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return null;
  const s = stepOf(now);
  for (let d = -window; d <= window; d++) {
    const step = s + d;
    if (step <= lastStep) continue;
    const want = Buffer.from(hotp(secret, step));
    if (crypto.timingSafeEqual(want, Buffer.from(c))) return step;
  }
  return null;
}

/** Link que o aplicativo autenticador entende (otpauth://). */
function otpauthUrl({ secret, account, issuer = 'Cota Fácil' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Chave em grupos de 4 letras, mais fácil de digitar. */
const groupKey = (secret) => String(secret).replace(/(.{4})/g, '$1 ').trim();

/** Códigos de recuperação: 8 códigos de 10 letras e números (sem letras parecidas). */
function recoveryCodes(n = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const b = crypto.randomBytes(10);
    const s = [...b].map((x) => chars[x % chars.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
const normalizeRecovery = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

module.exports = { base32Encode, base32Decode, newSecret, hotp, codeAt, verify, otpauthUrl, groupKey, recoveryCodes, normalizeRecovery };
