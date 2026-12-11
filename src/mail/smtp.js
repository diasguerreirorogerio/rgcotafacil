'use strict';

// Envio de e-mail por SMTP usando só o que vem no Node (net e tls), sem dependência extra.
// Suporta SSL direto (porta 465), STARTTLS (porta 587) e login AUTH PLAIN ou LOGIN.

const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');

class SmtpError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const noBreak = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

/** "Nome <a@b.com>" ou "a@b.com" -> { name, address }. */
function parseAddress(input) {
  const s = noBreak(input);
  const m = /^(.*)<([^<>\s]+@[^<>\s]+)>$/.exec(s);
  if (m) return { name: m[1].trim().replace(/^"|"$/g, ''), address: m[2] };
  return { name: '', address: s };
}

const isEmail = (s) => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(String(s || ''));

// Texto com acento no cabeçalho vai codificado (RFC 2047).
const encodeWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const formatAddress = ({ name, address }) => (name ? `${encodeWord(name.replace(/"/g, ''))} <${address}>` : address);
const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n');

/** Monta a mensagem (texto simples, UTF-8). */
function buildMessage({ from, to, subject, text, replyTo, date = new Date(), domain }) {
  const f = parseAddress(from);
  const host = domain || f.address.split('@')[1] || 'localhost';
  const headers = [
    `From: ${formatAddress(f)}`,
    `To: ${formatAddress(parseAddress(to))}`,
    replyTo ? `Reply-To: ${formatAddress(parseAddress(replyTo))}` : null,
    `Subject: ${encodeWord(noBreak(subject))}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${host}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ].filter(Boolean);
  const body = wrap76(Buffer.from(String(text || '').replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64'));
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

/** Lê as respostas do servidor (cada uma pode ter várias linhas "250-..."). */
function reader(socket) {
  let buf = '';
  let lines = [];
  const waiting = [];
  const ready = [];
  let failure = null;
  const flush = () => { while (waiting.length && (ready.length || failure)) { const w = waiting.shift(); if (ready.length) w.resolve(ready.shift()); else w.reject(failure); } };
  const onData = (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        ready.push({ code: Number(line.slice(0, 3)), lines: lines.map((l) => l.slice(4)) });
        lines = [];
      }
    }
    flush();
  };
  const onEnd = (err) => { failure = err instanceof Error ? err : new SmtpError('O servidor de e-mail fechou a conexão.'); flush(); };
  socket.on('data', onData);
  socket.on('error', onEnd);
  socket.on('close', () => onEnd());
  return {
    next: () => new Promise((resolve, reject) => { waiting.push({ resolve, reject }); flush(); }),
    detach: () => { socket.off('data', onData); socket.off('error', onEnd); socket.removeAllListeners('close'); },
  };
}

function connect(opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    const common = { host: opts.host, port: opts.port };
    const socket = opts.security === 'ssl'
      ? tls.connect({ ...common, servername: opts.host, ...(opts.tls || {}) })
      : net.connect(common);
    const fail = (err) => { socket.destroy(); reject(err); };
    socket.setTimeout(timeoutMs, () => fail(new SmtpError('O servidor de e-mail demorou demais para responder.')));
    socket.once('error', (err) => fail(new SmtpError(`Não deu para conectar no servidor de e-mail (${err.code || err.message}).`)));
    socket.once(opts.security === 'ssl' ? 'secureConnect' : 'connect', () => { socket.removeAllListeners('error'); resolve(socket); });
  });
}

function upgrade(socket, opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: opts.host, ...(opts.tls || {}) });
    secure.setTimeout(timeoutMs, () => { secure.destroy(); reject(new SmtpError('O servidor de e-mail demorou demais no STARTTLS.')); });
    secure.once('error', (err) => reject(new SmtpError(`Falhou a conexão segura (STARTTLS): ${err.code || err.message}.`)));
    secure.once('secureConnect', () => { secure.removeAllListeners('error'); resolve(secure); });
  });
}

/**
 * Envia uma mensagem.
 * opts: { host, port, security: 'ssl' | 'starttls' | 'nenhuma', user, pass, timeoutMs, tls }
 * message: { from, to, subject, text, replyTo }
 */
async function sendMail(opts, message) {
  const timeoutMs = opts.timeoutMs || 20000;
  const from = parseAddress(message.from);
  const to = parseAddress(message.to);
  if (!isEmail(from.address)) throw new SmtpError('O remetente configurado não é um e-mail válido.');
  if (!isEmail(to.address)) throw new SmtpError('O destinatário não é um e-mail válido.');
  const data = buildMessage(message);
  let socket = await connect(opts, timeoutMs);
  let r = reader(socket);
  const expect = async (codes, what) => {
    const res = await r.next();
    if (!codes.includes(res.code)) {
      throw new SmtpError(`O servidor de e-mail recusou ${what}: ${res.code} ${res.lines.join(' ').slice(0, 200)}`, res.code);
    }
    return res;
  };
  const cmd = (line, codes, what) => { socket.write(`${line}\r\n`); return expect(codes, what); };
  const helo = noBreak(os.hostname()).replace(/[^\w.-]/g, '') || 'localhost';
  try {
    await expect([220], 'a conexão');
    let ehlo = await cmd(`EHLO ${helo}`, [250], 'o EHLO');
    if (opts.security === 'starttls') {
      if (!ehlo.lines.some((l) => /^STARTTLS\b/i.test(l))) throw new SmtpError('O servidor de e-mail não oferece STARTTLS nesta porta. Tente SSL na porta 465.');
      await cmd('STARTTLS', [220], 'o STARTTLS');
      r.detach();
      socket = await upgrade(socket, opts, timeoutMs);
      r = reader(socket);
      ehlo = await cmd(`EHLO ${helo}`, [250], 'o EHLO');
    }
    if (opts.user) {
      const authLine = ehlo.lines.find((l) => /^AUTH\b/i.test(l)) || '';
      if (/\bPLAIN\b/i.test(authLine) || !/\bLOGIN\b/i.test(authLine)) {
        const token = Buffer.from(`\0${opts.user}\0${opts.pass || ''}`, 'utf8').toString('base64');
        await cmd(`AUTH PLAIN ${token}`, [235], 'o usuário ou a senha');
      } else {
        await cmd('AUTH LOGIN', [334], 'o login');
        await cmd(Buffer.from(opts.user, 'utf8').toString('base64'), [334], 'o usuário');
        await cmd(Buffer.from(opts.pass || '', 'utf8').toString('base64'), [235], 'o usuário ou a senha');
      }
    }
    await cmd(`MAIL FROM:<${from.address}>`, [250], 'o remetente');
    await cmd(`RCPT TO:<${to.address}>`, [250, 251], 'o destinatário');
    await cmd('DATA', [354], 'o envio');
    // Linha que começa com ponto ganha outro ponto (o ponto sozinho encerra a mensagem).
    socket.write(`${data.replace(/^\./gm, '..')}\r\n.\r\n`);
    await expect([250], 'a mensagem');
    socket.write('QUIT\r\n');
  } finally {
    setTimeout(() => socket.destroy(), 200).unref();
  }
}

module.exports = { sendMail, buildMessage, parseAddress, isEmail, SmtpError };
