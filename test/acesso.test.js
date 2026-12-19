'use strict';
// Entrar com código mandado por e-mail e verificação em duas etapas, como no RG Notas (migração 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const totp = require('../src/core/totp');

const signup = (req, email = 'ana@exemplo.com') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho São Jorge', email, password: 'senha-forte-1' },
});
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const tokenIn = (text) => (text.match(/name="token" value="([^"]+)"/) || [])[1];
const codeIn = (msg) => msg.text.match(/\n(\d{6})\n/)[1];
const lastCode = (sent) => codeIn([...sent].reverse().find((m) => /Seu código para entrar/.test(m.subject)));

function mailApp(extra = {}) {
  const sent = [];
  let clock = new Date('2026-12-19T12:00:00Z');
  const opts = { plansEnabled: false, mailTransport: async (m) => { sent.push(m); }, now: () => clock, ...extra };
  return startApp(opts).then((t) => Object.assign(t, {
    sent, tick: (ms) => { clock = new Date(clock.getTime() + ms); }, clock: () => clock,
  }));
}

// Pede o código e devolve o token da tela.
async function askCode(b, email = 'ana@exemplo.com') {
  const r = await b('/entrar/email', { method: 'POST', form: { email } });
  assert.equal(r.status, 200);
  assert.match(r.text, /Confira seu e-mail/);
  return tokenIn(r.text);
}

test('sem e-mail configurado: a tela de entrar continua com senha e o código não é oferecido', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    const r = await t.req('/entrar');
    assert.match(r.text, /name="password"/);
    assert.doesNotMatch(r.text, /Receber código por e-mail/);
    assert.doesNotMatch(r.text, /Entrar com código por e-mail/);
    const p = await t.req('/entrar/email', { method: 'POST', form: { email: 'ana@exemplo.com' } });
    assert.equal(p.location, '/entrar?senha=1');
  } finally { await t.close(); }
});

test('código por e-mail: entra com o código certo, vale uma vez, confirma o e-mail e a senha continua valendo', async () => {
  const t = await mailApp();
  try {
    await signup(t.req);
    const ana = () => t.db.prepare('SELECT * FROM users WHERE email = ?').get('ana@exemplo.com');
    assert.equal(ana().email_confirmed_at, null);

    const b = t.browser();
    let r = await b('/entrar');
    assert.match(r.text, /Receber código por e-mail/);
    assert.match(r.text, /href="\/entrar\?senha=1"/);
    assert.doesNotMatch(r.text, /name="password"/);
    r = await b('/entrar?senha=1');
    assert.match(r.text, /name="password"/);
    assert.match(r.text, /Entrar com código por e-mail/);

    const token = await askCode(b);
    const msg = t.sent.at(-1);
    assert.equal(msg.to, 'ana@exemplo.com');
    assert.match(msg.subject, /Seu código para entrar no Cota Fácil: \d{6}/);
    assert.match(msg.text, /vale 5 minutos/);
    const code = codeIn(msg);
    const row = t.db.prepare('SELECT * FROM login_codes').get();
    assert.ok(!JSON.stringify(row).includes(code), 'o código não fica no banco');

    assert.equal((await b('/cotacoes')).location, '/entrar', 'ainda não entrou');
    const wrong = code === '000000' ? '111111' : '000000';
    r = await b('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: wrong } });
    assert.equal(r.status, 401);
    assert.match(r.text, /não confere ou já venceu/);
    r = await b('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: `${code.slice(0, 3)} ${code.slice(3)}` } });
    assert.equal(r.location, '/cotacoes');
    assert.equal((await b('/cotacoes')).status, 200, 'entrou sem precisar confirmar o e-mail de novo');
    assert.ok(ana().email_confirmed_at, 'o código confirma o e-mail');

    // O mesmo código não entra de novo.
    const b2 = t.browser();
    r = await b2('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code } });
    assert.equal(r.status, 401);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM login_codes').get().c, 0);

    // A senha continua entrando.
    r = await t.browser()('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' } });
    assert.equal(r.location, '/cotacoes');
  } finally { await t.close(); }
});

test('código por e-mail: e-mail sem conta tem a mesma tela, reenviar espera 1 minuto, vence em 5 minutos e 5 erros derrubam', async () => {
  const t = await mailApp();
  try {
    await signup(t.req);
    const before = t.sent.length;
    const b0 = t.browser();
    const ghost = await askCode(b0, 'ninguem@exemplo.com');
    assert.equal(t.sent.length, before, 'nada é mandado para e-mail sem conta');
    let r = await b0('/entrar/email/codigo', { method: 'POST', form: { token: ghost, email: 'ninguem@exemplo.com', code: '123456' } });
    assert.equal(r.status, 401);
    assert.match(r.text, /não confere ou já venceu/);

    // Reenviar antes de 1 minuto não manda outro.
    const b = t.browser();
    const first = await askCode(b);
    const firstCode = lastCode(t.sent);
    r = await b('/entrar/email', { method: 'POST', form: { email: 'ana@exemplo.com', token: first } });
    assert.equal(r.status, 429);
    assert.match(r.text, /Espere \d+ segundos/);
    assert.equal(tokenIn(r.text), first, 'continua na mesma tela');
    // Depois de 1 minuto sai um novo, e o antigo para de valer.
    t.tick(61 * 1000);
    r = await b('/entrar/email', { method: 'POST', form: { email: 'ana@exemplo.com', token: first } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Mandamos um código novo/);
    const second = tokenIn(r.text);
    assert.notEqual(second, first);
    r = await b('/entrar/email/codigo', { method: 'POST', form: { token: first, email: 'ana@exemplo.com', code: firstCode } });
    assert.equal(r.status, 401);

    // Vence em 5 minutos.
    t.tick(5 * 60 * 1000 + 1000);
    r = await b('/entrar/email/codigo', { method: 'POST', form: { token: second, email: 'ana@exemplo.com', code: lastCode(t.sent) } });
    assert.equal(r.status, 401);

    // Cinco códigos errados derrubam o pedido.
    t.tick(61 * 1000);
    const b3 = t.browser();
    const token = await askCode(b3);
    const good = lastCode(t.sent);
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      r = await b3('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: bad } });
      assert.equal(r.status, 401);
    }
    r = await b3('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: bad } });
    assert.equal(r.status, 429);
    r = await b3('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: good } });
    assert.equal(r.status, 401, 'nem o código certo vale depois');
  } finally { await t.close(); }
});

test('código por e-mail: se o e-mail falha, avisa e a senha continua entrando', async () => {
  let fail = false;
  const t = await startApp({ plansEnabled: false, mailTransport: async () => { if (fail) throw new Error('SMTP fora'); } });
  try {
    await signup(t.req);
    fail = true;
    const r = await t.browser()('/entrar/email', { method: 'POST', form: { email: 'ana@exemplo.com' } });
    assert.equal(r.status, 502);
    assert.match(r.text, /Não deu para mandar o e-mail agora/);
    assert.match(r.text, /Entrar com senha/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM login_codes').get().c, 0);
    const p = await t.browser()('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' } });
    assert.equal(p.location, '/cotacoes');
  } finally { await t.close(); }
});

test('código por e-mail com a verificação em duas etapas ligada: depois do código vem o do aplicativo, e as mudanças avisam por e-mail', async () => {
  const t = await mailApp();
  try {
    await signup(t.req);
    await t.req('/conta/seguranca/iniciar', { method: 'POST' });
    let r = await t.req('/conta/seguranca');
    const secret = r.text.match(/data-copy="([A-Z2-7]{32})"/)[1];
    r = await t.req('/conta/seguranca/ativar', { method: 'POST', form: { code: totp.codeAt(secret, t.clock()) } });
    assert.equal(r.status, 200);
    await wait();
    assert.ok(t.sent.some((m) => /verificação em duas etapas foi ligada/.test(m.text)), 'avisa que ligou');

    const b = t.browser();
    const token = await askCode(b);
    r = await b('/entrar/email/codigo', { method: 'POST', form: { token, email: 'ana@exemplo.com', code: lastCode(t.sent) } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Código de verificação/);
    assert.equal((await b('/cotacoes')).location, '/entrar', 'ainda falta o aplicativo');
    t.tick(60 * 1000);
    r = await b('/entrar/codigo', { method: 'POST', form: { token: tokenIn(r.text), code: totp.codeAt(secret, t.clock()) } });
    assert.equal(r.location, '/cotacoes');
    assert.equal((await b('/cotacoes')).status, 200);

    // Desligar pede só o código e avisa.
    t.tick(60 * 1000);
    r = await b('/conta/seguranca/desligar', { method: 'POST', form: { code: totp.codeAt(secret, t.clock()) } });
    assert.equal(r.location, '/conta/seguranca?ok=desligada');
    await wait();
    assert.ok(t.sent.some((m) => /verificação em duas etapas foi desligada/.test(m.text)), 'avisa que desligou');
  } finally { await t.close(); }
});

test('quem administra precisa da verificação: cadastra o aplicativo no próprio login, recebe os códigos e não consegue desligar', async () => {
  const t = await mailApp({ adminEmails: ['admin@exemplo.com'], adminTwoFactorRequired: true });
  try {
    await signup(t.req, 'admin@exemplo.com');
    // A sessão do cadastro continua; o pedido vale no próximo login.
    assert.equal((await t.req('/cotacoes')).status, 200);

    const b = t.browser();
    const token = await askCode(b, 'admin@exemplo.com');
    let r = await b('/entrar/email/codigo', { method: 'POST', form: { token, email: 'admin@exemplo.com', code: lastCode(t.sent) } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Ligue a verificação em duas etapas/);
    assert.match(r.text, /otpauth:\/\/totp\//);
    const secret = r.text.match(/data-copy="([A-Z2-7]{32})"/)[1];
    const challenge = tokenIn(r.text);
    assert.equal((await b('/cotacoes')).location, '/entrar');
    const bad = totp.codeAt(secret, t.clock()) === '000000' ? '111111' : '000000';
    r = await b('/entrar/codigo', { method: 'POST', form: { token: challenge, code: bad } });
    assert.equal(r.status, 401);
    assert.match(r.text, /Ligue a verificação em duas etapas/, 'continua na tela de cadastrar');
    r = await b('/entrar/codigo', { method: 'POST', form: { token: challenge, code: totp.codeAt(secret, t.clock()) } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Guarde seus códigos de recuperação/);
    const codes = r.text.match(/<pre class="codes">([^<]+)<\/pre>/)[1].split('\n');
    assert.equal(codes.length, 8);
    assert.equal((await b('/cotacoes')).status, 200, 'já entrou');
    const admin = t.db.prepare('SELECT * FROM users WHERE email = ?').get('admin@exemplo.com');
    assert.ok(admin.totp_enabled_at);

    // Não dá para desligar.
    r = await b('/conta/seguranca');
    assert.match(r.text, /precisa manter a verificação/);
    assert.doesNotMatch(r.text, /action="\/conta\/seguranca\/desligar"/);
    t.tick(60 * 1000);
    r = await b('/conta/seguranca/desligar', { method: 'POST', form: { code: totp.codeAt(secret, t.clock()) } });
    assert.equal(r.status, 403);

    // A senha também passa pelo aplicativo, e o código de recuperação entra.
    const b2 = t.browser();
    r = await b2('/entrar', { method: 'POST', form: { email: 'admin@exemplo.com', password: 'senha-forte-1' } });
    assert.match(r.text, /Código de verificação/);
    r = await b2('/entrar/codigo', { method: 'POST', form: { token: tokenIn(r.text), code: codes[0] } });
    assert.equal(r.location, '/conta/seguranca?ok=recuperacao');
    await wait();
    assert.ok(t.sent.some((m) => /entrou na sua conta com um código de recuperação/.test(m.text)));

    // Quem não administra não é obrigado.
    t.tick(61 * 1000);
    await signup(t.browser(), 'loja@exemplo.com');
    const b3 = t.browser();
    const tk = await askCode(b3, 'loja@exemplo.com');
    r = await b3('/entrar/email/codigo', { method: 'POST', form: { token: tk, email: 'loja@exemplo.com', code: lastCode(t.sent) } });
    assert.equal(r.location, '/cotacoes');
  } finally { await t.close(); }
});

test('script do servidor desliga a verificação de quem perdeu o celular e os códigos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-2fa-'));
  const file = path.join(dir, 'c.db');
  try {
    const db = openDb(file);
    db.prepare("INSERT INTO users (name, shop_name, email, password_hash, totp_secret, totp_enabled_at) VALUES ('Ana', 'Loja', 'ana@exemplo.com', 'x', 'segredo', datetime('now'))").run();
    db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (1, ?)').run('h');
    db.close();
    const { execFileSync } = require('child_process');
    const run = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'duas-etapas.js'), ...args], {
      env: { ...process.env, DATABASE_PATH: file }, encoding: 'utf8',
    });
    assert.match(run('ana@exemplo.com'), /ligada desde/);
    assert.match(run('ana@exemplo.com', 'desligar'), /desligada/);
    const after = new Database(file);
    const u = after.prepare('SELECT totp_secret, totp_enabled_at FROM users').get();
    assert.equal(u.totp_enabled_at, null);
    assert.equal(u.totp_secret, '');
    assert.equal(after.prepare('SELECT COUNT(*) AS c FROM recovery_codes').get().c, 0);
    after.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('migração 24 num banco da versão 23: contas e desafios antigos continuam', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-m24-'));
  const file = path.join(dir, 'c.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 23; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Loja', 'ana@exemplo.com', 'x')").run();
    old.prepare('INSERT INTO login_challenges (token_hash, user_id, expires_at) VALUES (?, 1, 0)').run('t');
    old.close();
    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(db.prepare('SELECT email FROM users').get().email, 'ana@exemplo.com');
    assert.equal(db.prepare('SELECT setup_secret FROM login_challenges').get().setup_secret, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM login_codes').get().c, 0);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
