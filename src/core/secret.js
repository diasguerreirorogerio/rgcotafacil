'use strict';

// Guarda segredos (credenciais da Efí) cifrados no banco com AES-256-GCM.
// A chave vem de CONFIG_SECRET ou de um arquivo criado ao lado do banco (veja keyFor).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class SecretUnreadable extends Error {}

/** Cifra um objeto. Devolve "v1.iv.tag.dados" em base64url. */
function seal(obj, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((x) => (typeof x === 'string' ? x : x.toString('base64url'))).join('.');
}

/** Decifra o que seal() gerou. Vazio devolve {}. Chave errada ou dado alterado lança SecretUnreadable. */
function open(token, key) {
  if (!token) return {};
  const [v, iv, tag, data] = String(token).split('.');
  try {
    if (v !== 'v1') throw new Error('versão');
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8'));
  } catch {
    throw new SecretUnreadable('Não foi possível ler as credenciais gravadas. Cadastre-as de novo.');
  }
}

/**
 * Chave de 32 bytes. Com CONFIG_SECRET, deriva dela. Sem, usa o arquivo .chave-config na pasta do banco
 * (criado na primeira vez, só o dono lê). Banco em memória: chave nova a cada execução.
 */
function keyFor({ secret, dbPath }) {
  if (secret) return crypto.createHash('sha256').update(String(secret)).digest();
  if (!dbPath || dbPath === ':memory:') return crypto.randomBytes(32);
  const file = path.join(path.dirname(path.resolve(dbPath)), '.chave-config');
  try {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`O arquivo ${file} não tem uma chave válida.`);
  return Buffer.from(hex, 'hex');
}

module.exports = { seal, open, keyFor, SecretUnreadable };
