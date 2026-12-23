'use strict';

// Conversa com um armazenamento compatível com S3 (Amazon S3, Cloudflare R2, Backblaze B2, MinIO...), sem biblioteca.
// Só o que as cópias usam: enviar, conferir, listar e baixar. Não há função de apagar, de propósito.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream/promises');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const EMPTY = sha('');

/** Assinatura AWS v4. headers já com host, x-amz-date e x-amz-content-sha256. Devolve o cabeçalho Authorization. */
function sign({ method, path, query = {}, headers, region, keyId, secret }) {
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const canonical = [method, path, qs, ...names.map((n) => `${n}:${lower[n]}`), '', names.join(';'), lower['x-amz-content-sha256']].join('\n');
  const date = lower['x-amz-date'];
  const scope = `${date.slice(0, 8)}/${region}/s3/aws4_request`;
  const k = hmac(hmac(hmac(hmac(`AWS4${secret}`, date.slice(0, 8)), region), 's3'), 'aws4_request');
  const signature = hmac(k, ['AWS4-HMAC-SHA256', date, scope, sha(canonical)].join('\n')).toString('hex');
  return `AWS4-HMAC-SHA256 Credential=${keyId}/${scope},SignedHeaders=${names.join(';')},Signature=${signature}`;
}

function s3Client({ endpoint, bucket, region = 'auto', keyId, secret, now = () => new Date(), timeoutMs = 60000 }) {
  const url = new URL(endpoint);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('BACKUP_S3_ENDPOINT precisa começar com https://');

  function request(method, key, { query = {}, body = null, size = 0 } = {}) {
    const path = `${url.pathname.replace(/\/+$/, '')}/${[bucket, ...key.split('/')].filter(Boolean).map(enc).join('/')}`;
    const headers = {
      host: url.host,
      'x-amz-date': now().toISOString().replace(/[-:]|\.\d{3}/g, ''),
      'x-amz-content-sha256': body ? 'UNSIGNED-PAYLOAD' : EMPTY,
    };
    const authorization = sign({ method, path, query, headers, region, keyId, secret });
    const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
    return new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request({
        hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, method, path: qs ? `${path}?${qs}` : path,
        headers: { ...headers, authorization, ...(body ? { 'content-length': size, 'content-type': 'application/octet-stream' } : {}) },
      }, resolve);
      req.setTimeout(timeoutMs, () => req.destroy(new Error('O armazenamento demorou demais para responder.')));
      req.on('error', reject);
      if (body) { body.on('error', (err) => req.destroy(err)); body.pipe(req); } else req.end();
    });
  }
  const text = async (res) => {
    const chunks = [];
    let n = 0;
    for await (const c of res) { n += c.length; if (n > 5e6) throw new Error('Resposta grande demais do armazenamento.'); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  };
  const check = async (res, what) => {
    if (res.statusCode >= 200 && res.statusCode < 300) return res;
    const code = (/<Code>([\w.-]{1,60})<\/Code>/.exec(await text(res).catch(() => '')) || [])[1];
    const hint = { 401: 'chave recusada', 403: 'chave recusada ou sem permissão', 404: 'não encontrado: confira o nome do bucket' }[res.statusCode] || 'erro no armazenamento';
    throw new Error(`${what}: ${hint} (${res.statusCode}${code ? ` ${code}` : ''}).`);
  };

  return {
    async put(key, file) {
      const { size } = fs.statSync(file);
      (await check(await request('PUT', key, { body: fs.createReadStream(file), size }), 'Envio da cópia')).resume();
      // Confere se chegou inteira.
      const head = await check(await request('HEAD', key), 'Conferência da cópia enviada');
      head.resume();
      if (Number(head.headers['content-length']) !== size) throw new Error('A cópia enviada chegou com tamanho diferente.');
    },
    async get(key, file) {
      const res = await check(await request('GET', key), 'Download da cópia');
      await pipeline(res, fs.createWriteStream(file, { mode: 0o600 }));
    },
    /** [{ key, size }] de tudo o que começa com prefix. */
    async list(prefix) {
      const out = [];
      let token = null;
      const un = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      do {
        const query = { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) };
        const xml = await text(await check(await request('GET', '', { query }), 'Lista de cópias'));
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          out.push({ key: un(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])[1]), size: Number((/<Size>(\d+)<\/Size>/.exec(m[1]) || [])[1] || 0) });
        }
        const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
        token = next ? un(next[1]) : null;
      } while (token && out.length < 20000);
      return out;
    },
  };
}

module.exports = { s3Client, sign };
