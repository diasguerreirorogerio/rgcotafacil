'use strict';

// Camada comum a todas as telas: cabeçalhos de segurança, bloqueio de envio vindo de outro site, compactação das
// respostas, CSS e JavaScript guardados no navegador e a tela de erro.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// Links com senha embutida no endereço: não podem parar no Google.
const PRIVATE_LINK = /^\/(c|f|convite|nova-senha|email)\//;

function securityHeaders({ https = false } = {}) {
  const base = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    // A câmera é usada para ler código de barras; o resto o sistema nunca pede.
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    // Só com https ligado (COOKIE_SECURE): o navegador passa a recusar o endereço sem https por 1 ano.
    ...(https ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };
  return (req, res, next) => {
    res.set(base);
    if (PRIVATE_LINK.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  };
}

/** Bloqueia formulário enviado por outro site, mesmo quando o navegador esconde a origem ("null"). */
function sameSiteOnly(req, res, next) {
  if (req.method !== 'POST') return next();
  const refuse = () => res.status(403).send('Origem não permitida.');
  if (req.get('sec-fetch-site') === 'cross-site') return refuse();
  const origin = req.get('origin');
  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).host !== req.get('host')) return refuse();
    } catch { return refuse(); }
  }
  next();
}

/** Compacta páginas, planilhas e JSON com gzip. Respostas pequenas ou binárias passam direto. */
function compress({ minBytes = 1024 } = {}) {
  return (req, res, next) => {
    const send = res.send.bind(res);
    res.send = (body) => {
      if (typeof body !== 'string' || body.length < minBytes || res.get('Content-Encoding')) return send(body);
      res.vary('Accept-Encoding');
      if (req.method === 'HEAD' || req.acceptsEncodings('gzip') !== 'gzip') return send(body);
      if (!res.get('Content-Type')) res.type('html');
      zlib.gzip(body, { level: 5 }, (err, zipped) => {
        if (res.headersSent || res.destroyed) return;
        if (err) { send(body); return; }
        res.set('Content-Encoding', 'gzip');
        send(zipped);
      });
      return res;
    };
    next();
  };
}

/** CSS e JavaScript: já compactados e, com a versão certa no endereço, guardados no navegador por 1 ano. */
function assets({ version }) {
  const TYPES = { 'style.css': 'text/css; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8' };
  const cache = new Map();
  const load = (name) => {
    const file = path.join(PUBLIC_DIR, name);
    const { mtimeMs } = fs.statSync(file);
    let hit = cache.get(name);
    if (!hit || hit.mtimeMs !== mtimeMs) {
      const plain = fs.readFileSync(file);
      hit = { mtimeMs, plain, zipped: zlib.gzipSync(plain, { level: 9 }) };
      cache.set(name, hit);
    }
    return hit;
  };
  return (req, res, next) => {
    const name = req.path.slice(1);
    if (!['GET', 'HEAD'].includes(req.method) || !Object.prototype.hasOwnProperty.call(TYPES, name)) return next();
    let file;
    try { file = load(name); } catch { return next(); }
    res.set({
      'Content-Type': TYPES[name],
      'Cache-Control': req.query.v === version ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    });
    res.vary('Accept-Encoding');
    if (req.acceptsEncodings('gzip') !== 'gzip') return res.send(file.plain);
    res.set('Content-Encoding', 'gzip');
    res.send(file.zipped);
  };
}

/** O que dizer para cada erro. code: aparece na tela e no registro do servidor, para achar um pelo outro. */
function describeError(err) {
  if (err.type === 'entity.too.large' || err.type === 'parameters.too.many') {
    return { status: 413, json: 'Dados grandes demais.', title: 'Dados grandes demais', text: 'O que você enviou passou do tamanho aceito. Volte e mande em partes menores, ou um arquivo menor.' };
  }
  if (err.type === 'entity.parse.failed') return { status: 400, json: 'JSON inválido.', title: 'Pedido inválido', text: 'Não deu para entender os dados enviados.' };
  const status = Number(err.status || err.statusCode);
  if (status >= 400 && status < 500) return { status, json: 'Pedido inválido.', title: 'Endereço inválido', text: 'O endereço ou os dados enviados não estão certos. Confira o link.' };
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  return { status: 500, code, json: `Algo deu errado. Código ${code}.`, title: 'Algo deu errado', text: 'Volte e tente de novo. Se continuar, mande o código abaixo para quem cuida do sistema.' };
}

/** render(req, res, info): mostra a tela. API e chamadas em JSON recebem o erro em JSON. */
function errorHandler({ render }) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    const e = err || {};
    const info = describeError(e);
    // O endereço pode levar o código de um link; no registro vai só o começo dele.
    if (info.code) console.error(`Erro ${info.code} em ${req.method} /${req.path.split('/')[1] || ''}`, err);
    if (res.headersSent) return next(err);
    if (req.path.startsWith('/api/') || req.is('application/json')) return res.status(info.status).json({ erro: info.json });
    try { render(req, res, info); } catch {
      // Sem banco nem a tela de erro abre: resposta simples.
      res.status(info.status).type('text').send(`${info.title}. ${info.text}${info.code ? ` Código ${info.code}.` : ''}`);
    }
  };
}

module.exports = { securityHeaders, sameSiteOnly, compress, assets, errorHandler, describeError };
