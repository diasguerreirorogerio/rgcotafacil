'use strict';

// Arquivo de cópia que sai do servidor: compactado e cifrado. Sem a senha, quem achar o arquivo não lê nada.
// Formato: "CFCOPIA1" + sal (16) + iv (12) + conteúdo (gzip, AES-256-GCM) + selo (16).

const crypto = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');

const MAGIC = Buffer.from('CFCOPIA1');
const HEAD = MAGIC.length + 16 + 12;
const TAG = 16;
const MIN_PASSWORD = 16;

const keyOf = (password, salt) => crypto.scryptSync(String(password), salt, 32);

/** Compacta e cifra o arquivo src em dest. */
async function sealFile(src, dest, password) {
  if (String(password || '').length < MIN_PASSWORD) throw new Error(`A senha das cópias precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(password, salt), iv);
  const head = Buffer.concat([MAGIC, salt, iv]);
  fs.writeFileSync(dest, head, { mode: 0o600 });
  await pipeline(fs.createReadStream(src), zlib.createGzip(), cipher, fs.createWriteStream(dest, { flags: 'a' }));
  fs.appendFileSync(dest, cipher.getAuthTag());
}

/** O arquivo é uma cópia cifrada? */
function isSealed(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(MAGIC.length);
    fs.readSync(fd, b, 0, b.length, 0);
    return b.equals(MAGIC);
  } finally { fs.closeSync(fd); }
}

/** Abre a cópia cifrada em dest. Senha errada ou arquivo estragado: erro, e dest não fica para trás. */
async function openFile(src, dest, password) {
  const size = fs.statSync(src).size;
  if (size <= HEAD + TAG || !isSealed(src)) throw new Error('Este arquivo não é uma cópia cifrada do Cota Fácil.');
  const fd = fs.openSync(src, 'r');
  const head = Buffer.alloc(HEAD);
  const tag = Buffer.alloc(TAG);
  try {
    fs.readSync(fd, head, 0, HEAD, 0);
    fs.readSync(fd, tag, 0, TAG, size - TAG);
  } finally { fs.closeSync(fd); }
  const m = MAGIC.length;
  const plain = crypto.createDecipheriv('aes-256-gcm', keyOf(password, head.subarray(m, m + 16)), head.subarray(m + 16));
  plain.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(src, { start: HEAD, end: size - TAG - 1 }), plain, zlib.createGunzip(), fs.createWriteStream(dest, { mode: 0o600 }));
  } catch {
    fs.rmSync(dest, { force: true });
    throw new Error('Não deu para abrir a cópia: a senha (BACKUP_PASSWORD) está errada ou o arquivo está estragado.');
  }
}

module.exports = { sealFile, openFile, isSealed, MIN_PASSWORD };
