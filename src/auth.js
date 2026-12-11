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

function sessionStore(db, { days = 30, secure = false } = {}) {
  const maxAge = days * 24 * 60 * 60;
  const q = {
    insert: db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)'),
    // account_id é a loja: o próprio usuário, ou o dono quando é um acesso extra da equipe.
    find: db.prepare(`SELECT u.id, u.name, u.email, u.owner_id, u.email_confirmed_at, u.role, u.store_id AS restrict_store_id, u.current_store_id,
                        u.notify_email, u.weekly_email, u.totp_enabled_at, o.id AS account_id, o.shop_name, o.price_alert_pct,
                        o.approval_limit_cents
                      FROM sessions s JOIN users u ON u.id = s.user_id
                      JOIN users o ON o.id = COALESCE(u.owner_id, u.id)
                      WHERE s.id = ? AND s.expires_at > ?`),
    remove: db.prepare('DELETE FROM sessions WHERE id = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  };
  const cookie = (value, age) => [
    `${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${age}`, secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');

  return {
    // Põe o usuário logado em req.user (ou null).
    middleware(req, res, next) {
      const id = parseCookies(req.headers.cookie)[COOKIE];
      req.sessionId = id || null;
      req.user = id ? q.find.get(id, Date.now()) || null : null;
      next();
    },
    login(res, userId) {
      q.purge.run(Date.now());
      const id = newToken(32);
      q.insert.run(id, userId, Date.now() + maxAge * 1000);
      res.append('Set-Cookie', cookie(id, maxAge));
    },
    logout(req, res) {
      if (req.sessionId) q.remove.run(req.sessionId);
      res.append('Set-Cookie', cookie('', 0));
    },
  };
}

/** Limite simples de tentativas de login erradas por IP + e-mail, em memória. */
function loginLimiter({ max = 10, windowMs = 15 * 60 * 1000 } = {}) {
  const fails = new Map();
  const key = (ip, email) => `${ip}|${String(email).toLowerCase()}`;
  return {
    blocked(ip, email) {
      const f = fails.get(key(ip, email));
      if (!f) return false;
      if (Date.now() - f.first > windowMs) { fails.delete(key(ip, email)); return false; }
      return f.count >= max;
    },
    fail(ip, email) {
      const k = key(ip, email);
      const f = fails.get(k);
      if (!f || Date.now() - f.first > windowMs) fails.set(k, { first: Date.now(), count: 1 });
      else f.count++;
    },
    reset(ip, email) { fails.delete(key(ip, email)); },
  };
}

module.exports = { hashPassword, verifyPassword, newToken, parseCookies, sessionStore, loginLimiter };
