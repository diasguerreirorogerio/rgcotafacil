'use strict';
// Segurança, cópias, páginas e erros: a camada comum a todas as telas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb } = require('../src/db');
const { loginLimiter, isPrivateIp, sessionKey } = require('../src/auth');
const { backupService, cleanup, backupConfigFromEnv } = require('../src/manutencao');
const { toCsv, csvMoney } = require('../src/core/csv');
const { pageOf } = require('../src/core/paging');
const { assetVersion } = require('../src/views/layout');

const signup = (req, email = 'ana@exemplo.com', headers = {}) => req('/cadastro', {
  method: 'POST', headers, form: { name: 'Ana', shop_name: 'Mercadinho', email, password: 'senha-antiga' },
});
const raw = (base, url, { headers = {}, method = 'GET', body } = {}) => new Promise((resolve, reject) => {
  const r = http.request(base + url, { method, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  r.on('error', reject);
  r.end(body);
});
const withApp = (config, fn) => async () => {
  const t = await startApp(config);
  try { await fn(t); } finally { await t.close(); }
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cf-'));

test('trocar senha: confere a atual, desconecta os outros aparelhos e avisa por e-mail', async () => {
  const sent = [];
  const t = await startApp({ mailTransport: async (m) => { sent.push(m); } });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    const phone = t.browser();
    await phone('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-antiga' } });
    assert.equal((await phone('/cotacoes')).status, 200);
    const change = (form) => t.req('/conta/seguranca/senha', { method: 'POST', form });
    let r = await change({ current: 'errada', password: 'senha-nova-1', password2: 'senha-nova-1' });
    assert.equal(r.status, 400);
    assert.match(r.text, /senha atual não confere/);
    r = await change({ current: 'senha-antiga', password: 'curta', password2: 'curta' });
    assert.match(r.text, /pelo menos 8/);
    r = await change({ current: 'senha-antiga', password: 'senha-nova-1', password2: 'senha-nova-2' });
    assert.match(r.text, /não são iguais/);
    assert.equal((await phone('/cotacoes')).status, 200, 'nada muda enquanto há erro');
    r = await change({ current: 'senha-antiga', password: 'senha-nova-1', password2: 'senha-nova-1' });
    assert.equal(r.location, '/conta?ok=senha');
    assert.match((await t.req('/conta?ok=senha')).text, /Senha trocada/);
    assert.equal((await phone('/cotacoes')).location, '/entrar');
    assert.ok(sent.some((m) => /foi trocada/.test(m.subject)));
    assert.equal((await phone('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-antiga' } })).status, 401);
    assert.equal((await phone('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-nova-1' } })).location, '/cotacoes');
  } finally { await t.close(); }
});

test('sessão: o banco guarda só o hash, que não serve como cookie, e o login antigo continua', withApp({}, async (t) => {
  await signup(t.req);
  const id = t.db.prepare('SELECT id FROM sessions').get().id;
  assert.match(id, /^h1:[0-9a-f]{64}$/);
  const go = (value) => raw(t.base, '/cotacoes', { headers: { cookie: `cf_sessao=${value}` } });
  assert.equal((await go(id)).status, 302);
  assert.equal((await go(encodeURIComponent(id))).status, 302);
  t.db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('login-antigo', 1, ?)").run(Date.now() + 60000);
  assert.equal((await go('login-antigo')).status, 200);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE id = 'login-antigo'").get().c, 0);
  assert.equal((await go('login-antigo')).status, 200, 'continua valendo depois da troca');
  assert.equal((await go(sessionKey('login-antigo'))).status, 302);
}));

test('limite de tentativas: por IP inteiro, sem valer para a rede interna, e sem crescer sem fim', () => {
  const l = loginLimiter({ max: 10, ipMax: 5 });
  for (let i = 0; i < 5; i++) l.fail('200.1.1.1', `a${i}@x.com`);
  assert.equal(l.blocked('200.1.1.1', 'novo@x.com'), true);
  assert.equal(l.blocked('200.1.1.2', 'novo@x.com'), false);
  l.reset('200.1.1.1', 'a1@x.com');
  assert.equal(l.blocked('200.1.1.1', 'a1@x.com'), true, 'acertar uma conta não zera o IP');
  for (let i = 0; i < 9; i++) l.fail('172.18.0.1', `a${i}@x.com`);
  assert.equal(l.blocked('172.18.0.1', 'novo@x.com'), false);
  for (const ip of ['127.0.0.1', '::1', '::ffff:10.0.0.3', '192.168.0.9', 'fd00::1']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2804:14c::1']) assert.equal(isPrivateIp(ip), false, ip);
  const small = loginLimiter({ maxKeys: 100 });
  for (let i = 0; i < 1000; i++) small.fail('127.0.0.1', `u${i}`);
  assert.ok(small.size() <= 100);
});

test('contas novas: 10 por hora do mesmo IP', withApp({ trustProxy: 1 }, async (t) => {
  const from = (ip) => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i++) assert.equal((await signup(t.browser(), `a${i}@x.com`, from('200.1.1.1'))).status, 302);
  assert.equal((await signup(t.browser(), 'a11@x.com', from('200.1.1.1'))).status, 429);
  assert.equal((await signup(t.browser(), 'a11@x.com', from('200.1.1.2'))).status, 302);
}));

test('cabeçalhos: https só quando ligado, link privado fora do Google e nada guardado de quem está logado', async () => {
  const t = await startApp({ cookieSecure: true });
  const plain = await startApp();
  try {
    let r = await raw(t.base, '/entrar');
    assert.match(r.headers['strict-transport-security'], /max-age=31536000/);
    assert.match(r.headers['content-security-policy'], /base-uri 'none'/);
    assert.match(r.headers['permissions-policy'], /camera=\(self\)/);
    r = await raw(plain.base, '/entrar');
    assert.equal(r.headers['strict-transport-security'], undefined);
    assert.equal(r.headers['x-robots-tag'], undefined);
    assert.match((await raw(plain.base, '/c/qualquer')).headers['x-robots-tag'], /noindex/);
    const s = await raw(plain.base, '/cadastro', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Ana&shop_name=Loja&email=ana%40x.com&password=senha-boa-1',
    });
    const cookie = s.headers['set-cookie'][0].split(';')[0];
    assert.equal((await raw(plain.base, '/cotacoes', { headers: { cookie } })).headers['cache-control'], 'no-store');
  } finally { await t.close(); await plain.close(); }
});

test('formulário vindo de outro site é recusado mesmo com a origem escondida', withApp({}, async (t) => {
  await signup(t.req);
  const post = (headers) => t.req('/cotacoes', { method: 'POST', form: { title: 'X' }, headers });
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ origin: 'https://outro.com' })).status, 403);
  assert.match((await post({ origin: t.base, 'sec-fetch-site': 'same-origin' })).location, /^\/cotacoes\/\d+$/);
}));

test('compactação: gzip para quem aceita, igual ao original, e CSS com versão guardado por 1 ano', withApp({}, async (t) => {
  const plain = await raw(t.base, '/entrar');
  assert.equal(plain.headers['content-encoding'], undefined);
  const gz = await raw(t.base, '/entrar', { headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match(gz.headers['content-type'], /text\/html; charset=utf-8/);
  assert.match(gz.headers.vary, /Accept-Encoding/);
  assert.equal(zlib.gunzipSync(gz.body).toString(), plain.body.toString());
  assert.ok(gz.body.length < plain.body.length / 2);
  assert.equal((await raw(t.base, '/saude', { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding'], undefined);
  const css = await raw(t.base, `/static/style.css?v=${assetVersion()}`, { headers: { 'accept-encoding': 'gzip' } });
  assert.match(css.headers['cache-control'], /immutable/);
  assert.match(css.headers['content-type'], /text\/css/);
  const disk = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'));
  assert.deepEqual(zlib.gunzipSync(css.body), disk);
  const old = await raw(t.base, '/static/style.css?v=outra');
  assert.doesNotMatch(old.headers['cache-control'], /immutable/);
  assert.deepEqual(old.body, disk);
  assert.equal((await raw(t.base, '/static/icon.svg')).status, 200);
}));

test('erros: tela com código, tamanho e endereço errado explicados, e JSON só na API', withApp({}, async (t) => {
  await signup(t.req);
  const logged = [];
  const { error } = console;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    let r = await t.req('/cotacoes', { method: 'POST', form: { title: 'x'.repeat(300 * 1024) } });
    assert.equal(r.status, 413);
    assert.match(r.text, /<h1>Dados grandes demais/);
    r = await t.req('/c/%E0%A4%A');
    assert.equal(r.status, 400);
    assert.match(r.text, /Endereço inválido/);
    r = await t.req('/api/v1/vendas', { method: 'POST', headers: { 'content-type': 'application/json' } });
    assert.equal(r.status, 401);
    assert.equal(logged.length, 0, 'erro de quem pede não enche o registro');
    t.db.exec('ALTER TABLE products RENAME TO products_x');
    r = await t.req('/produtos');
    assert.equal(r.status, 500);
    const code = /Código: <b>([0-9A-F]{8})<\/b>/.exec(r.text);
    assert.ok(code);
    assert.ok(logged.some((l) => l.includes(code[1])));
    assert.doesNotMatch(r.text, /no such table/);
  } finally { console.error = error; }
}));

test('saúde: 503 quando o banco não responde', withApp({}, async (t) => {
  assert.equal((await t.req('/saude')).status, 200);
  const { error } = console;
  console.error = () => {};
  try {
    t.db.close();
    assert.equal((await raw(t.base, '/saude')).status, 503);
  } finally { console.error = error; }
}));

test('páginas: contas, cotações e atividade', withApp({ plansEnabled: false }, async (t) => {
  assert.deepEqual(pageOf('99', 101, 50), { page: 3, pages: 3, total: 101, size: 50, offset: 100 });
  for (const bad of ['0', '-1', '1.5', 'x', undefined, ['2', '3']]) assert.equal(pageOf(bad, 101, 50).page, 1);
  assert.equal(pageOf('2', 0, 50).page, 1);
  await signup(t.req);
  const store = t.db.prepare('SELECT id FROM stores').get() || {};
  await t.req('/cotacoes');
  const ins = t.db.prepare('INSERT INTO quotes (user_id, store_id, title) VALUES (1, ?, ?)');
  const storeId = store.id || t.db.prepare('SELECT id FROM stores').get().id;
  for (let i = 1; i <= 60; i++) ins.run(storeId, `Lista número ${i}.`);
  let r = await t.req('/cotacoes');
  assert.match(r.text, /Lista número 60\./);
  assert.doesNotMatch(r.text, /Lista número 10\./);
  assert.match(r.text, /Página 1 de 2/);
  r = await t.req('/cotacoes?pagina=2');
  assert.match(r.text, /Lista número 10\./);
  assert.doesNotMatch(r.text, /Lista número 11\./);

  t.db.prepare("INSERT INTO users (name, shop_name, email, password_hash, owner_id) VALUES ('Beto', 'x', 'b@x.com', 'x', 1)").run();
  const act = t.db.prepare("INSERT INTO activity (account_id, user_id, user_name, action, detail) VALUES (1, ?, ?, 'cotacao_criada', ?)");
  for (let i = 1; i <= 120; i++) act.run(1, 'Ana', `feito-${i}.`);
  act.run(2, 'Beto', 'do-beto.');
  r = await t.req('/atividade');
  assert.match(r.text, /do-beto\./);
  assert.doesNotMatch(r.text, /feito-5\./);
  assert.match((await t.req('/atividade?pagina=2')).text, /feito-5\./);
  r = await t.req('/atividade?pessoa=2');
  assert.match(r.text, /do-beto\./);
  assert.doesNotMatch(r.text, /feito-/);
}));

test('planilha: número negativo continua número e texto perigoso continua texto', () => {
  const out = toCsv([[csvMoney(-1250), '-5', '-2+3', '=1+1', '+5511999', '-5,1,2']]).slice(1);
  assert.equal(out, "-12,50;-5;'-2+3;'=1+1;'+5511999;'-5,1,2\r\n");
});

test('cópia de segurança: leva o que ainda está no -wal, respeita um dia e guarda só as últimas', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'cotafacil.db');
  const db = openDb(file);
  try {
    let now = new Date();
    const b = backupService(db, { dir: path.join(dir, 'backups'), keep: 2, now: () => now });
    assert.equal(b.status().last, null);
    db.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Loja', 'ana@x.com', 'x')").run();
    const first = await b.runIfDue();
    const copy = new Database(first, { readonly: true });
    assert.equal(copy.prepare('SELECT name FROM users').get().name, 'Ana');
    assert.equal(copy.pragma('integrity_check', { simple: true }), 'ok');
    copy.close();
    assert.equal(fs.statSync(first).mode & 0o777, 0o600);
    assert.equal(await b.runIfDue(), null);
    fs.writeFileSync(path.join(dir, 'backups', 'outro.txt'), 'x');
    for (let i = 0; i < 2; i++) { now = new Date(now.getTime() + 25 * 3600 * 1000); assert.ok(await b.runIfDue()); }
    assert.equal(b.status().count, 2);
    assert.equal(fs.existsSync(first), false);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).filter((n) => !/^cotafacil-.*\.db$/.test(n)), ['outro.txt']);
    assert.equal(await backupService(db, { dir: path.join(dir, 'b2'), keep: 0 }).runIfDue(), null);
    fs.writeFileSync(path.join(dir, 'arquivo'), '');
    const broken = backupService(db, { dir: path.join(dir, 'arquivo', 'x'), keep: 2 });
    await assert.rejects(broken.run());
    assert.ok(broken.status().error);
  } finally { db.close(); fs.rmSync(dir, { recursive: true }); }
  assert.deepEqual(backupConfigFromEnv({}, '/d/x.db'), { dir: '/d/backups', keep: 7 });
  assert.equal(backupConfigFromEnv({ BACKUP_KEEP: '0' }, '/d/x.db').keep, 0);
  assert.equal(backupConfigFromEnv({ BACKUP_KEEP: 'abc' }, '/d/x.db').keep, 7);
});

test('administração mostra a última cópia e avisa quando falha', async () => {
  let status = { enabled: true, keep: 7, count: 3, last: { at: new Date(), size: 2 * 1048576 }, error: null, late: false };
  const t = await startApp({ backupStatus: () => status });
  try {
    await signup(t.req);
    assert.match((await t.req('/admin')).text, /Última cópia[\s\S]*2,0 MB[\s\S]*3 cópias guardadas/);
    status = { ...status, error: 'sem espaço' };
    assert.match((await t.req('/admin')).text, /falhou: sem espaço/);
  } finally { await t.close(); }
});

test('limpeza: apaga só o que venceu', withApp({}, async (t) => {
  await signup(t.req);
  t.db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('velha', 1, 1)").run();
  t.db.prepare("INSERT INTO email_tokens (user_id, kind, token_hash, email, expires_at, created_at) VALUES (1, 'senha', 'h', '', 1, 1)").run();
  assert.equal(cleanup(t.db), 2);
  assert.equal((await t.req('/cotacoes')).status, 200);
}));

test('índices novos são usados pelo banco', () => {
  const db = openDb(':memory:');
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(1).map((r) => r.detail).join(' ');
  assert.match(plan('SELECT * FROM prices WHERE item_id = ?'), /idx_prices_item/);
  assert.match(plan('DELETE FROM sessions WHERE user_id = ?'), /idx_sessions_user/);
  assert.match(plan('SELECT * FROM invites WHERE supplier_id = ?'), /idx_invites_supplier/);
  db.close();
});

test('rascunho: só na tela do fornecedor com a cotação aberta', withApp({}, async (t) => {
  await signup(t.req);
  const { qPath, quoteId } = await quoteWithAnswers(t, t.req, { items: [['Café', '2', 'pacote']], answers: [{ supplier: 'Rita', prices: ['10,00'] }] });
  const inv = t.db.prepare('SELECT id, token FROM invites WHERE quote_id = ?').get(quoteId);
  assert.match((await t.req(`/c/${inv.token}`)).text, new RegExp(`data-draft="${inv.token}"`));
  t.db.prepare("UPDATE quotes SET status = 'encerrada' WHERE id = ?").run(quoteId);
  assert.doesNotMatch((await t.req(`/c/${inv.token}`)).text, /data-draft/);
  assert.ok(qPath);
}));

test('servidor desliga no prazo e com código 0', async () => {
  const dir = tmpDir();
  const probe = http.createServer().listen(0);
  await new Promise((r) => { probe.once('listening', r); });
  const { port } = probe.address();
  await new Promise((r) => { probe.close(r); });
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DATABASE_PATH: path.join(dir, 'x.db') },
  });
  try {
    await new Promise((resolve, reject) => { p.stdout.once('data', resolve); p.once('exit', () => reject(new Error('não subiu'))); });
    assert.equal((await raw(`http://127.0.0.1:${port}`, '/saude')).status, 200);
    const exit = new Promise((r) => { p.once('exit', r); });
    p.kill('SIGTERM');
    assert.equal(await exit, 0);
  } finally { p.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
});
