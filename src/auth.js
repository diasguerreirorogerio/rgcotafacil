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
    insert: db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    seen: db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?'),
    // account_id é a loja: o próprio usuário, ou o dono quando é um acesso extra da equipe.
    find: db.prepare(`SELECT u.id, u.name, u.email, u.owner_id, u.email_confirmed_at, u.role, u.store_id AS restrict_store_id, u.current_store_id,
                        u.notify_email, u.weekly_email, u.bills_email, u.totp_enabled_at, o.id AS account_id, o.shop_name, o.price_alert_pct,
                        o.approval_limit_cents, s.last_seen_at AS session_seen_at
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
      q.insert.run(id, userId, Date.now() + maxAge * 1000, Date.now(), Date.now(), ua, ip);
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
