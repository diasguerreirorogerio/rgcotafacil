'use strict';

// Configurações feitas na área de administração, guardadas na tabela settings.
// Enquanto nada foi salvo pela tela, valem os valores do .env (planos e cobrança).
// Segredos da Efí ficam cifrados e nunca voltam para a tela nem para o log.

const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { seal, open, SecretUnreadable } = require('./core/secret');
const { parseMoney } = require('./core/money');
const { efiProvider } = require('./billing/efi');
const { parseAddress, isEmail } = require('./mail/smtp');

const SECRET_FIELDS = ['clientId', 'clientSecret', 'cert', 'certPassword', 'webhookHmac'];
const MAX_CERT_BYTES = 64 * 1024;

const clean = (s, max) => String(s ?? '').trim().slice(0, max);

/** Número inteiro dentro de [min, max]. Vazio devolve `empty`. Inválido devolve undefined. */
function intField(v, { min, max, empty }) {
  const s = String(v ?? '').trim();
  if (!s) return empty;
  if (!/^\d+$/.test(s)) return undefined;
  const n = Number(s);
  return n >= min && n <= max ? n : undefined;
}

/**
 * Lê o formulário de planos. Devolve { value } ou { error }.
 * Cotações por mês em branco = sem limite.
 */
function parsePlanForm(body) {
  const b = body || {};
  const g = b.gratis && typeof b.gratis === 'object' ? b.gratis : {};
  const p = b.pro && typeof b.pro === 'object' ? b.pro : {};
  const value = {
    plansEnabled: b.plans_enabled === 'on' || b.plans_enabled === 'true',
    renewWindowDays: intField(b.renew_days, { min: 0, max: 60, empty: undefined }),
    chargeMinutes: intField(b.charge_minutes, { min: 5, max: 1440, empty: undefined }),
    gratis: {
      label: clean(g.label, 30),
      quotesPerMonth: intField(g.quotes, { min: 0, max: 100000, empty: null }),
      users: intField(g.users, { min: 1, max: 1000, empty: undefined }),
      // Lojas: em branco = sem limite. Sem o campo no formulário, fica o que já vale.
      ...('stores' in g ? { stores: intField(g.stores, { min: 1, max: 1000, empty: null }) } : {}),
    },
    pro: {
      label: clean(p.label, 30),
      priceCents: parseMoney(p.price),
      days: intField(p.days, { min: 1, max: 3660, empty: undefined }),
      quotesPerMonth: intField(p.quotes, { min: 0, max: 100000, empty: null }),
      users: intField(p.users, { min: 1, max: 1000, empty: undefined }),
      ...('stores' in p ? { stores: intField(p.stores, { min: 1, max: 1000, empty: null }) } : {}),
    },
  };
  const { gratis: gv, pro: pv } = value;
  let error = null;
  if (!gv.label || !pv.label) error = 'Dê um nome a cada plano.';
  else if (gv.label.toLowerCase() === pv.label.toLowerCase()) error = 'Os dois planos precisam de nomes diferentes.';
  else if (gv.quotesPerMonth === undefined || pv.quotesPerMonth === undefined) error = 'Cotações por mês: use um número inteiro, ou deixe em branco para sem limite.';
  else if (gv.users === undefined || pv.users === undefined) error = 'Acessos: use um número inteiro de 1 a 1000 (o dono conta como um).';
  else if (('stores' in gv && gv.stores === undefined) || ('stores' in pv && pv.stores === undefined)) error = 'Lojas: use um número inteiro de 1 a 1000, ou deixe em branco para sem limite.';
  else if (!(pv.priceCents >= 1 && pv.priceCents <= 1000000)) error = `Preço do ${pv.label}: use um valor entre R$ 0,01 e R$ 10.000,00, como 39,90.`;
  else if (pv.days === undefined) error = `Dias do ${pv.label}: use um número inteiro de 1 a 3660.`;
  else if (value.renewWindowDays === undefined) error = 'Aviso de renovação: use um número de 0 a 60 dias.';
  else if (value.chargeMinutes === undefined) error = 'Validade do Pix: use um número de 5 a 1440 minutos.';
  return error ? { error } : { value };
}

/** Confere se o .p12 abre com a senha. Devolve uma mensagem de erro, ou null se está certo. */
function checkCertificate(pfx, passphrase) {
  try {
    tls.createSecureContext({ pfx, passphrase: passphrase || undefined });
    return null;
  } catch (err) {
    if (/Unsupported PKCS12/i.test(String(err && err.message))) {
      return 'Este certificado usa um formato antigo que o Node só lê com a opção --openssl-legacy-provider (a imagem Docker do Cota Fácil já liga essa opção).';
    }
    return 'O certificado não abriu. Confira se é o arquivo .p12 da Efí e se a senha está certa (o da Efí normalmente vem sem senha).';
  }
}

/**
 * defaults: { plans, plansEnabled, renewWindowDays, chargeMinutes } vindos do .env.
 * envProvider: meio de pagamento montado pelo .env (ou null), usado até a cobrança ser salva pela tela.
 * key: chave de 32 bytes para os segredos. efiTransport: só para testes.
 */
const SECURITY = ['ssl', 'starttls', 'nenhuma'];
const DEFAULT_PORT = { ssl: 465, starttls: 587, nenhuma: 25 };

/** E-mail pelo .env (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM). null se faltar algo. */
function mailFromEnv(env = {}) {
  const host = String(env.SMTP_HOST || '').trim();
  const from = String(env.SMTP_FROM || '').trim();
  if (!host || !from) return null;
  const security = SECURITY.includes(env.SMTP_SECURE) ? env.SMTP_SECURE : 'ssl';
  const port = Number(env.SMTP_PORT) || DEFAULT_PORT[security];
  return { host, port, security, user: String(env.SMTP_USER || ''), pass: String(env.SMTP_PASS || ''), from };
}

/**
 * envMail: e-mail montado pelo .env (veja mailFromEnv), usado até o e-mail ser salvo pela tela.
 */
function settingsStore(db, { key, defaults, envProvider = null, efiTransport, envMail = null } = {}) {
  const q = {
    get: db.prepare('SELECT value, updated_at FROM settings WHERE key = ?'),
    set: db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
    del: db.prepare('DELETE FROM settings WHERE key = ?'),
  };
  const read = (k) => {
    const row = q.get.get(k);
    if (!row) return null;
    try { return { value: JSON.parse(row.value), updatedAt: row.updated_at }; } catch { return null; }
  };
  const write = (k, v) => q.set.run(k, JSON.stringify(v));

  // ---------- Planos ----------

  function planSettings() {
    const saved = read('planos');
    const d = defaults;
    const s = saved ? saved.value : {};
    const merge = (id) => ({ ...d.plans[id], ...(s[id] || {}), id });
    const plans = { gratis: { ...merge('gratis'), priceCents: 0 }, pro: merge('pro') };
    return {
      plans,
      plansEnabled: s.plansEnabled ?? d.plansEnabled,
      renewWindowDays: s.renewWindowDays ?? d.renewWindowDays,
      chargeMinutes: s.chargeMinutes ?? d.chargeMinutes,
      savedAt: saved ? saved.updatedAt : null,
    };
  }

  function savePlans(body) {
    const r = parsePlanForm(body);
    if (r.error) return r;
    write('planos', r.value);
    return { ok: true };
  }

  function resetPlans() { q.del.run('planos'); }

  // ---------- Cobrança (Efí) ----------

  let cache = null; // { provider, error, source }

  function efiSaved() {
    const saved = read('efi');
    if (!saved) return null;
    const v = saved.value;
    let secrets = {};
    let unreadable = null;
    try { secrets = open(v.secrets, key); } catch (err) {
      if (!(err instanceof SecretUnreadable)) throw err;
      unreadable = err.message;
    }
    return { ...v, secrets, unreadable, updatedAt: saved.updatedAt };
  }

  function missingFor(e) {
    const s = e.secrets;
    return [
      ['Client ID', s.clientId], ['Client Secret', s.clientSecret], ['certificado .p12', s.cert], ['chave Pix', e.pixKey],
    ].filter(([, v]) => !v).map(([k]) => k);
  }

  function build() {
    const e = efiSaved();
    if (!e) return { provider: envProvider, error: null, source: envProvider ? 'env' : null };
    if (e.mode !== 'efi') return { provider: null, error: null, source: 'tela' };
    if (e.unreadable) return { provider: null, error: e.unreadable, source: 'tela' };
    const missing = missingFor(e);
    if (missing.length) return { provider: null, error: `Cobrança desligada até preencher: ${missing.join(', ')}.`, source: 'tela' };
    try {
      const provider = efiProvider({
        sandbox: e.sandbox !== false,
        clientId: e.secrets.clientId,
        clientSecret: e.secrets.clientSecret,
        certPfx: Buffer.from(e.secrets.cert, 'base64'),
        certPassword: e.secrets.certPassword || '',
        pixKey: e.pixKey,
        webhookHmac: e.secrets.webhookHmac,
        webhookIps: e.webhookIps || [],
      }, { transport: efiTransport });
      return { provider, error: null, source: 'tela' };
    } catch {
      return { provider: null, error: 'O certificado gravado não abriu. Envie o arquivo .p12 de novo.', source: 'tela' };
    }
  }

  function current() {
    if (!cache) cache = build();
    return cache;
  }

  /** O que a tela pode mostrar: nada de segredo, só se cada um está preenchido. */
  function efiView() {
    const e = efiSaved();
    const c = current();
    if (!e) {
      return {
        saved: false, mode: envProvider ? 'efi' : 'nenhum', sandbox: true, pixKey: '', webhookIps: '',
        has: Object.fromEntries(SECRET_FIELDS.map((f) => [f, false])), source: c.source, active: !!c.provider,
        label: c.provider ? c.provider.label : null, error: c.error,
      };
    }
    return {
      saved: true, mode: e.mode, sandbox: e.sandbox !== false, pixKey: e.pixKey || '', webhookIps: (e.webhookIps || []).join(', '),
      has: Object.fromEntries(SECRET_FIELDS.map((f) => [f, !!e.secrets[f]])), certName: e.certName || '',
      source: c.source, active: !!c.provider, label: c.provider ? c.provider.label : null, error: c.error, updatedAt: e.updatedAt,
    };
  }

  /**
   * Salva a cobrança. Campos secretos em branco mantêm o que já estava gravado.
   * cert chega em base64 (o navegador lê o arquivo). Devolve { ok } ou { error }.
   */
  function saveEfi(body) {
    const b = body || {};
    const mode = b.mode === 'efi' ? 'efi' : 'nenhum';
    const prev = efiSaved();
    const secrets = prev && !prev.unreadable ? { ...prev.secrets } : {};
    const sandbox = b.ambiente !== 'producao';
    // Trocar de ambiente invalida certificado e credenciais antigos (são diferentes em cada um).
    const switched = prev && (prev.sandbox !== false) !== sandbox;
    if (switched) for (const f of ['clientId', 'clientSecret', 'cert', 'certPassword']) delete secrets[f];

    const clientId = clean(b.client_id, 200);
    const clientSecret = clean(b.client_secret, 200);
    const certPassword = String(b.cert_password ?? '').slice(0, 200);
    const certB64 = String(b.cert ?? '').replace(/\s/g, '');
    const pixKey = clean(b.pix_key, 77);
    const ips = String(b.webhook_ips ?? '').split(',').map((s) => s.trim()).filter(Boolean);

    if (ips.some((ip) => !net.isIP(ip))) return { error: 'IPs do aviso de pagamento: separe por vírgula, como 34.193.116.226.' };
    if (clientId) secrets.clientId = clientId;
    if (clientSecret) secrets.clientSecret = clientSecret;
    if (certPassword) secrets.certPassword = certPassword;
    let certName = (prev && !switched && prev.certName) || '';
    if (certB64) {
      if (!/^[A-Za-z0-9+/]+=*$/.test(certB64)) return { error: 'O arquivo do certificado não chegou inteiro. Escolha o arquivo de novo.' };
      const pfx = Buffer.from(certB64, 'base64');
      if (!pfx.length || pfx.length > MAX_CERT_BYTES) return { error: 'O certificado precisa ser o arquivo .p12 da Efí (até 64 KB).' };
      const err = checkCertificate(pfx, secrets.certPassword);
      if (err) return { error: err };
      secrets.cert = pfx.toString('base64');
      certName = clean(b.cert_name, 120).replace(/[^\w .()-]/g, '') || 'certificado.p12';
    } else if (certPassword && secrets.cert) {
      const err = checkCertificate(Buffer.from(secrets.cert, 'base64'), secrets.certPassword);
      if (err) return { error: err };
    }
    // Senha do aviso de pagamento: gerada uma vez, vai na URL cadastrada na Efí.
    if (!secrets.webhookHmac) secrets.webhookHmac = crypto.randomBytes(24).toString('base64url');

    write('efi', { mode, sandbox, pixKey, webhookIps: ips, certName, secrets: seal(secrets, key) });
    cache = null;
    return { ok: true, switched: !!switched };
  }

  /** Apaga a cobrança salva pela tela: volta a valer o .env. */
  function clearEfi() {
    q.del.run('efi');
    cache = null;
  }

  /** Para o botão de teste: o meio de pagamento atual e a senha do aviso (nunca vai para a tela). */
  function webhookTarget() {
    const c = current();
    const e = efiSaved();
    return { provider: c.provider, hmac: e && !e.unreadable ? e.secrets.webhookHmac : null, source: c.source };
  }

  // ---------- E-mail (SMTP) ----------

  function mailSaved() {
    const saved = read('email');
    if (!saved) return null;
    const v = saved.value;
    let secrets = {};
    let unreadable = null;
    try { secrets = open(v.secrets, key); } catch (err) {
      if (!(err instanceof SecretUnreadable)) throw err;
      unreadable = err.message;
    }
    return { ...v, secrets, unreadable, updatedAt: saved.updatedAt };
  }

  /** Configuração para enviar, ou null se o envio de e-mail estiver desligado. */
  function mailConfig() {
    const m = mailSaved();
    if (!m) return envMail;
    if (m.mode !== 'smtp' || m.unreadable || !m.host || !m.from) return null;
    if (m.user && !m.secrets.pass) return null;
    return { host: m.host, port: m.port, security: m.security, user: m.user || '', pass: m.secrets.pass || '', from: m.from };
  }

  function mailView() {
    const m = mailSaved();
    const active = !!mailConfig();
    if (!m) {
      const e = envMail || {};
      return {
        saved: false, source: envMail ? 'env' : null, mode: envMail ? 'smtp' : 'nenhum', active,
        host: e.host || '', port: e.port || 465, security: e.security || 'ssl', user: e.user || '', from: e.from || '', hasPass: !!e.pass, error: null,
      };
    }
    let error = null;
    if (m.unreadable) error = m.unreadable;
    else if (m.mode === 'smtp' && m.user && !m.secrets.pass) error = 'Falta a senha do e-mail.';
    return {
      saved: true, source: 'tela', mode: m.mode, active, host: m.host || '', port: m.port, security: m.security, user: m.user || '',
      from: m.from || '', hasPass: !!m.secrets.pass, error, updatedAt: m.updatedAt,
    };
  }

  /** Salva o e-mail. Senha em branco mantém a gravada. Devolve { ok } ou { error }. */
  function saveMail(body) {
    const b = body || {};
    const mode = b.mode === 'smtp' ? 'smtp' : 'nenhum';
    const prev = mailSaved();
    const secrets = prev && !prev.unreadable ? { ...prev.secrets } : {};
    const security = SECURITY.includes(b.security) ? b.security : 'ssl';
    const host = clean(b.host, 200).toLowerCase();
    const portRaw = clean(b.port, 5);
    const port = portRaw ? Number(portRaw) : DEFAULT_PORT[security];
    const user = clean(b.user, 200);
    const pass = String(b.pass ?? '').slice(0, 300);
    const from = clean(b.from, 200).replace(/[\r\n]/g, '');
    if (pass) secrets.pass = pass;
    if (mode === 'smtp') {
      if (!/^[a-z0-9.-]+$/.test(host)) return { error: 'Servidor: use só o endereço, como smtp.gmail.com.' };
      if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) return { error: 'Porta: use um número, como 465 ou 587.' };
      if (!isEmail(parseAddress(from).address)) return { error: 'Remetente: use um e-mail, como Cota Fácil <nao-responda@seudominio.com.br>.' };
      if (user && !secrets.pass) return { error: 'Preencha a senha do e-mail.' };
    }
    write('email', { mode, host, port, security, user, from, secrets: seal(user ? secrets : {}, key) });
    return { ok: true };
  }

  /** Apaga o e-mail salvo pela tela: volta a valer o .env. */
  function clearMail() { q.del.run('email'); }

  /** Aviso para todas as lojas: { text, until } ou null. */
  const notice = () => (read('aviso') || {}).value || null;
  function saveNotice(n) { if (n) write('aviso', n); else q.del.run('aviso'); }

  return {
    notice, saveNotice,
    mailConfig, mailView, saveMail, clearMail,
    planSettings, savePlans, resetPlans,
    provider: () => current().provider,
    efiView, saveEfi, clearEfi, webhookTarget,
  };
}

module.exports = { settingsStore, parsePlanForm, checkCertificate, mailFromEnv };
