'use strict';

// Cópia de segurança fora do servidor: manda a cópia mais nova, compactada e cifrada, para um armazenamento S3.

const fs = require('node:fs');
const path = require('node:path');
const { s3Client } = require('./core/s3');
const { sealFile, openFile, MIN_PASSWORD } = require('./core/copyfile');

const STATE = '.copia-fora.json';
const END = '.cfcopia';
const REMOTE = /^cotafacil-\d{4}-\d{2}-\d{2}-\d{6}\.db\.cfcopia$/;

/** Lê as variáveis BACKUP_S3_* e BACKUP_PASSWORD. Devolve null (desligado), { error } ou a configuração. */
function offsiteConfigFromEnv(env = {}) {
  const get = (k) => String(env[k] || '').trim();
  const c = {
    endpoint: get('BACKUP_S3_ENDPOINT'), bucket: get('BACKUP_S3_BUCKET'), region: get('BACKUP_S3_REGION') || 'auto',
    keyId: get('BACKUP_S3_KEY_ID'), secret: get('BACKUP_S3_SECRET'), password: String(env.BACKUP_PASSWORD || ''),
    prefix: get('BACKUP_S3_PREFIX').replace(/^\/+|\/+$/g, ''),
  };
  const need = { BACKUP_S3_ENDPOINT: c.endpoint, BACKUP_S3_BUCKET: c.bucket, BACKUP_S3_KEY_ID: c.keyId, BACKUP_S3_SECRET: c.secret };
  if (!Object.values(need).some(Boolean)) return null;
  const missing = Object.keys(need).filter((k) => !need[k]);
  if (missing.length) return { error: `Falta preencher ${missing.join(', ')} no servidor.` };
  if (c.password.length < MIN_PASSWORD) return { error: `BACKUP_PASSWORD precisa ter pelo menos ${MIN_PASSWORD} caracteres. Sem ela, a cópia não sai do servidor.` };
  try { s3Client(c); } catch (err) { return { error: err instanceof TypeError ? 'BACKUP_S3_ENDPOINT não é um endereço válido.' : err.message }; }
  return c;
}

/** config: de offsiteConfigFromEnv. dir: pasta das cópias locais. */
function offsiteService({ config, dir, now = () => new Date() }) {
  if (!config) return null;
  if (config.error) return { status: () => ({ error: config.error, last: null }), sendLatest: async () => null, error: config.error };
  const s3 = s3Client({ ...config, now });
  const prefix = config.prefix ? `${config.prefix}/` : '';
  let error = null;
  let running = null;
  // O que já foi mandado fica num arquivo ao lado das cópias, para não mandar de novo quando o sistema reinicia.
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, STATE), 'utf8')); } catch { return null; } };

  async function send(file) {
    const name = path.basename(file);
    const tmp = `${file}${END}.tmp`;
    try {
      await sealFile(file, tmp, config.password);
      const { size } = fs.statSync(tmp);
      await s3.put(`${prefix}${name}${END}`, tmp);
      fs.writeFileSync(path.join(dir, STATE), JSON.stringify({ name, size, at: now().toISOString() }), { mode: 0o600 });
      return name;
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  return {
    /** Manda a cópia, se ela ainda não foi. Se falhar, a próxima chamada tenta de novo. */
    sendLatest(file) {
      if (!file) return Promise.resolve(null);
      const done = state();
      if (done && done.name === path.basename(file)) { error = null; return Promise.resolve(null); }
      if (!running) {
        running = send(file).then((n) => { error = null; return n; }, (err) => { error = err.message; throw err; }).finally(() => { running = null; });
      }
      return running;
    },
    status() {
      const s = state();
      const at = s ? new Date(s.at) : null;
      return { error, last: s ? { name: s.name, size: s.size, at } : null, late: !!at && now().getTime() - at.getTime() > 2 * 86400000 };
    },
    /** Nomes das cópias guardadas fora, a mais nova primeiro. */
    async list() {
      return (await s3.list(prefix)).map((o) => ({ name: o.key.slice(prefix.length), size: o.size }))
        .filter((o) => REMOTE.test(o.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
    },
    /** Baixa e abre a cópia em dest. */
    async fetch(name, dest) {
      if (!REMOTE.test(name)) throw new Error('Nome de cópia inválido.');
      const tmp = `${dest}.baixada`;
      try {
        await s3.get(`${prefix}${name}`, tmp);
        await openFile(tmp, dest, config.password);
      } finally { fs.rmSync(tmp, { force: true }); }
    },
  };
}

module.exports = { offsiteConfigFromEnv, offsiteService };
