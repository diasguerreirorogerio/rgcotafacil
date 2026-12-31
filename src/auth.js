'use strict';

const crypto = require('node:crypto');

const COOKIE = 'cf_sessao';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

// Confere contra uma senha que não existe, para o e-mail sem conta demorar o mesmo que o e-mail com senha errada.
let decoy = null;
function verifyLogin(password, stored) {
  if (stored) return verifyPassword(password, stored);
  decoy = decoy || hashPassword(crypto.randomBytes(16).toString('hex'));
  verifyPassword(password, decoy);
  return false;
}

function newToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) {
      try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignora cookie malformado */ }
    }
  }
  return out;
}

// No banco fica só o hash do código do cookie: quem conseguir uma cópia do banco não entra na conta de ninguém.
// O prefixo tem ":", que nunca aparece num cookie de verdade, então o que está no banco não serve como cookie.
const sessionKey = (cookie) => `h1:${crypto.createHash('sha256').update(String(cookie)).digest('hex')}`;

function sessionStore(db, { days = 30, secure = false, onLogin = null } = {}) {
  const maxAge = days * 24 * 60 * 60;
  const q = {
    insert: db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    seen: db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?'),
    // account_id é a loja: o próprio usuário, ou o dono quando é um acesso extra da equipe.
    find: db.prepare(`SELECT u.id, u.name, u.email, u.owner_id, u.email_confirmed_at, u.role, u.store_id AS restrict_store_id, u.current_store_id,
                        u.notify_email, u.weekly_email, u.bills_email, u.totp_enabled_at, o.id AS account_id, o.shop_name, o.price_alert_pct,
                        o.approval_limit_cents, s.last_seen_at AS session_seen_at
                      FROM sessions s JOIN users u ON u.id = s.user_id
                      JOIN users o ON o.id = COALESCE(u.owner_id, u.id)
                      WHERE s.id = ? AND s.expires_at > ?`),
    upgrade: db.prepare('UPDATE sessions SET id = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM sessions WHERE id = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  };
  const cookie = (value, age) => [
    `${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${age}`, secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');

  return {
    // Põe o usuário logado em req.user (ou null).
    middleware(req, res, next) {
      const value = parseCookies(req.headers.cookie)[COOKIE];
      const id = value ? sessionKey(value) : null;
      req.sessionId = id;
      req.user = id ? q.find.get(id, Date.now()) || null : null;
      // Login feito antes de o banco guardar só o hash: troca na primeira visita, sem desconectar ninguém.
      if (id && !req.user && !value.includes(':') && q.upgrade.run(id, value).changes) req.user = q.find.get(id, Date.now()) || null;
      // Para a tela de aparelhos conectados: guarda o último uso no máximo a cada 10 minutos.
      if (req.user && !(req.user.session_seen_at > Date.now() - 10 * 60 * 1000)) q.seen.run(Date.now(), id);
      next();
    },
    // req (opcional): guarda o navegador e o IP, para a pessoa reconhecer o aparelho em Conta.
    login(res, userId, req = null) {
      q.purge.run(Date.now());
      const id = newToken(32);
      const ua = req ? String(req.get('user-agent') || '').slice(0, 300) : '';
      const ip = req ? String(req.ip || '').replace(/^::ffff:/, '').slice(0, 60) : '';
      q.insert.run(sessionKey(id), userId, Date.now() + maxAge * 1000, Date.now(), Date.now(), ua, ip);
      res.append('Set-Cookie', cookie(id, maxAge));
      if (onLogin && req) { try { onLogin({ userId: Number(userId), userAgent: ua, ip, sessionId: sessionKey(id) }); } catch (err) { console.error('Aviso de aparelho novo:', err.message); } }
    },
    logout(req, res) {
      if (req.sessionId) q.remove.run(req.sessionId);
      res.append('Set-Cookie', cookie('', 0));
    },
  };
}

/** Endereço da própria máquina ou da rede interna (por exemplo, um proxy sem TRUST_PROXY ligado). */
function isPrivateIp(ip) {
  const s = String(ip || '').replace(/^::ffff:/, '');
  return !s || s === '::1' || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s) || /^f[cd]|^fe80/i.test(s);
}

/**
 * Limite simples de tentativas erradas, em memória: por IP + e-mail (max) e pelo IP inteiro (ipMax), para quem testa
 * muitos e-mails do mesmo lugar. O limite do IP inteiro não vale para endereços internos: atrás de um proxy mal
 * configurado todo mundo teria o mesmo IP, e uma pessoa bloquearia as outras.
 */
function loginLimiter({ max = 10, ipMax = 50, windowMs = 15 * 60 * 1000, maxKeys = 20000 } = {}) {
  const fails = new Map();
  const key = (ip, email) => `${ip}|${String(email).toLowerCase()}`;
  const wholeIp = (ip) => `${ip}`;
  const count = (k) => {
    const f = fails.get(k);
    if (!f) return 0;
    if (Date.now() - f.first > windowMs) { fails.delete(k); return 0; }
    return f.count;
  };
  const add = (k) => {
    if (count(k)) { fails.get(k).count++; return; }
    fails.set(k, { first: Date.now(), count: 1 });
    if (fails.size > maxKeys) {
      for (const old of [...fails.keys()]) count(old);
      // Ainda cheio: esquece os mais antigos (o Map guarda a ordem de chegada).
      for (const old of fails.keys()) { if (fails.size <= maxKeys / 2) break; fails.delete(old); }
    }
  };
  return {
    blocked: (ip, email) => count(key(ip, email)) >= max || (!isPrivateIp(ip) && count(wholeIp(ip)) >= ipMax),
    fail(ip, email) {
      add(key(ip, email));
      if (!isPrivateIp(ip)) add(wholeIp(ip));
    },
    reset(ip, email) { fails.delete(key(ip, email)); },
    size: () => fails.size,
  };
}

module.exports = {
  parseCookies,
  hashPassword, verifyPassword, verifyLogin, newToken, parseCookies, sessionStore, sessionKey, loginLimiter, isPrivateIp,
};
