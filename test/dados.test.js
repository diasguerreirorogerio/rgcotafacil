'use strict';
// Vigésima quarta rodada: cópia fora do servidor, restaurar, cadastros repetidos, privacidade, exclusão da conta e ajuda.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { backupService } = require('../src/manutencao');
const { sign } = require('../src/core/s3');
const { sealFile, openFile } = require('../src/core/copyfile');
const { offsiteConfigFromEnv, offsiteService } = require('../src/copia-fora');
const { restore } = require('../src/restauracao');
const { repeatedProducts, repeatedSuppliers } = require('../src/core/repeated');
const { mergeProducts, mergeSuppliers } = require('../src/juntar');
const { legalBlocks } = require('../src/core/legal');
const { HELP } = require('../src/core/help');

const PASS = 'senha-boa-1';
const SECRET = 'senha-das-copias-bem-longa';
const signup = (req, email = 'ana@exemplo.com', shop = 'Mercadinho') => req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: PASS } });
const withApp = (config, fn) => async () => {
  const t = await startApp({ plansEnabled: false, ...config });
  try { await fn(t); } finally { await t.close(); }
};
const withDir = (fn) => async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-'));
  try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const addShop = (db, name = 'Loja') => db.prepare('INSERT INTO users (name, shop_name, email, password_hash) VALUES (?, ?, ?, ?)').run('Ana', name, `${name}@x.com`, 'x').lastInsertRowid;

// ---------- Cópias ----------

test('assinatura do S3: confere com o exemplo da documentação da Amazon', () => {
  const auth = sign({
    method: 'GET', path: '/test.txt', region: 'us-east-1', keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    headers: {
      host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-date': '20130524T000000Z',
      'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    },
  });
  assert.match(auth, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('cópia cifrada: abre só com a senha certa e percebe arquivo mexido', withDir(async (dir) => {
  const f = (n) => path.join(dir, n);
  const data = Buffer.from('dados da loja '.repeat(5000));
  fs.writeFileSync(f('a'), data);
  await assert.rejects(sealFile(f('a'), f('b'), 'curta'), /16 caracteres/);
  await sealFile(f('a'), f('b'), SECRET);
  assert.ok(!fs.readFileSync(f('b')).includes('dados da loja'));
  await openFile(f('b'), f('c'), SECRET);
  assert.ok(fs.readFileSync(f('c')).equals(data));
  await assert.rejects(openFile(f('b'), f('d'), 'outra-senha-bem-comprida'), /senha .* errada/);
  const bytes = fs.readFileSync(f('b')); bytes[60] ^= 1; fs.writeFileSync(f('b'), bytes);
  await assert.rejects(openFile(f('b'), f('d'), SECRET), /estragado/);
  assert.ok(!fs.existsSync(f('d')));
}));

test('configuração da cópia de fora: desligada, incompleta e sem https', () => {
  const ok = { BACKUP_S3_ENDPOINT: 'https://s3.exemplo.com', BACKUP_S3_BUCKET: 'b', BACKUP_S3_KEY_ID: 'k', BACKUP_S3_SECRET: 's', BACKUP_PASSWORD: SECRET };
  assert.equal(offsiteConfigFromEnv({}), null);
  assert.equal(offsiteConfigFromEnv(ok).region, 'auto');
  assert.match(offsiteConfigFromEnv({ ...ok, BACKUP_S3_SECRET: '' }).error, /BACKUP_S3_SECRET/);
  assert.match(offsiteConfigFromEnv({ ...ok, BACKUP_PASSWORD: 'curta' }).error, /BACKUP_PASSWORD/);
  assert.match(offsiteConfigFromEnv({ ...ok, BACKUP_S3_ENDPOINT: 'http://s3.exemplo.com' }).error, /https/);
  assert.match(offsiteConfigFromEnv({ ...ok, BACKUP_S3_ENDPOINT: 'nada' }).error, /endereço válido/);
});

test('cópia de fora: manda uma vez, tenta de novo se falhar, e o comando restaurar traz de volta', withDir(async (dir) => {
  const files = new Map();
  let broken = true;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      assert.match(req.headers.authorization, /^AWS4-HMAC-SHA256 Credential=chave\//);
      if (broken) { res.writeHead(403); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
      const key = decodeURIComponent(url.pathname.replace('/balde/', ''));
      if (req.method === 'PUT') { files.set(key, Buffer.concat(chunks)); return res.end(); }
      if (url.searchParams.get('list-type')) {
        return res.end(`<R>${[...files].filter(([k]) => k.startsWith(url.searchParams.get('prefix'))).map(([k, b]) => `<Contents><Key>${k}</Key><Size>${b.length}</Size></Contents>`).join('')}</R>`);
      }
      if (!files.has(key)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-length': files.get(key).length });
      return res.end(req.method === 'HEAD' ? undefined : files.get(key));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const dbPath = path.join(dir, 'cotafacil.db');
    const env = {
      BACKUP_S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`, BACKUP_S3_BUCKET: 'balde', BACKUP_S3_KEY_ID: 'chave', BACKUP_S3_SECRET: 's',
      BACKUP_S3_PREFIX: 'loja 1', BACKUP_PASSWORD: SECRET,
    };
    const db = openDb(dbPath);
    addShop(db, 'Antes');
    const backups = path.join(dir, 'backups');
    const local = backupService(db, { dir: backups });
    await local.run();
    const off = offsiteService({ config: offsiteConfigFromEnv(env), dir: backups });
    await assert.rejects(off.sendLatest(local.latest()), /403 AccessDenied/);
    assert.match(off.status().error, /sem permissão/);
    broken = false;
    assert.ok(await off.sendLatest(local.latest()));
    assert.equal(await off.sendLatest(local.latest()), null, 'a mesma cópia não vai duas vezes');
    assert.equal(off.status().error, null);
    assert.equal(files.size, 1);
    assert.match([...files.keys()][0], /^loja 1\/cotafacil-.*\.db\.cfcopia$/);
    assert.deepEqual(fs.readdirSync(backups).filter((n) => /tmp/.test(n)), []);

    db.prepare("UPDATE users SET shop_name = 'Depois'").run();
    const { fetch } = off;
    const [{ name }] = await off.list();
    await fetch(name, path.join(dir, 'baixada.db'));
    assert.throws(() => restore({ source: path.join(dir, 'baixada.db'), dbPath, dir: backups }), /sistema está ligado/);
    db.close();
    const r = restore({ source: path.join(dir, 'baixada.db'), dbPath, dir: backups });
    const shop = (f) => { const d = new Database(f, { readonly: true }); try { return d.prepare('SELECT shop_name FROM users').get().shop_name; } finally { d.close(); } };
    assert.equal(shop(dbPath), 'Antes');
    assert.equal(shop(r.saved), 'Depois', 'o banco de antes fica guardado');
  } finally { server.close(); }
}));

test('restaurar: recusa arquivo estragado, de outro sistema ou de versão mais nova, sem tocar no banco', withDir(async (dir) => {
  const f = (n) => path.join(dir, n);
  const db = openDb(f('cotafacil.db')); addShop(db, 'Atual'); db.close();
  const tryIt = (source) => restore({ source: f(source), dbPath: f('cotafacil.db'), dir: f('backups') });
  fs.writeFileSync(f('lixo.db'), 'x'.repeat(9000));
  assert.throws(() => tryIt('lixo.db'), /estragada/);
  const other = new Database(f('outro.db')); other.exec('CREATE TABLE a (b)'); other.close();
  assert.throws(() => tryIt('outro.db'), /não é do Cota Fácil/);
  const newer = openDb(f('novo.db')); newer.pragma(`user_version = ${MIGRATIONS.length + 1}`); newer.close();
  assert.throws(() => tryIt('novo.db'), /versão mais nova/);
  assert.throws(() => tryIt('cotafacil.db'), /banco em uso/);
  const still = openDb(f('cotafacil.db'));
  assert.equal(still.prepare('SELECT shop_name FROM users').get().shop_name, 'Atual');
  still.close();
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /restaurando/.test(n)), []);
}));

test('comando restaurar: lista, exige confirmação e volta a mais nova; com o sistema ligado, não', withDir(async (dir) => {
  const dbPath = path.join(dir, 'cotafacil.db');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '../src/restaurar.js'), ...args], { env: { PATH: process.env.PATH, DATABASE_PATH: dbPath }, encoding: 'utf8', input: '' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const db = openDb(dbPath); addShop(db, 'Antes');
  await backupService(db, { dir: path.join(dir, 'backups') }).run();
  db.prepare("UPDATE users SET shop_name = 'Depois'").run();
  assert.match(run().out, /cotafacil-\d{4}.*MB/);
  let r = run('ultima', '--sim');
  assert.equal(r.code, 1); assert.match(r.out, /sistema está ligado/);
  db.close();
  r = run('ultima');
  assert.equal(r.code, 1); assert.match(r.out, /--sim/);
  r = run('ultima', '--sim');
  assert.equal(r.code, 0, r.out);
  const back = openDb(dbPath);
  assert.equal(back.prepare('SELECT shop_name FROM users').get().shop_name, 'Antes');
  back.close();
}));

// ---------- Cadastros repetidos ----------

test('repetidos: acha o mesmo produto escrito de outro jeito, e não tamanhos e sabores diferentes', () => {
  const p = (names) => repeatedProducts(names.map((n, i) => ({ id: i + 1, name: n, unit: 'unidade' }))).map((x) => [x.a.name, x.b.name]);
  assert.equal(p(['Café 500 g', 'CAFE 500g']).length, 1);
  assert.equal(p(['Arroz Tio João 5kg', 'Arroz 5 kg Tio Joao']).length, 1);
  assert.equal(p(['Detergente Neutro', 'Detergenti Neutro']).length, 1);
  assert.deepEqual(p(['Café 500 g', 'Café 250 g']), []);
  assert.deepEqual(p(['Fralda P', 'Fralda M']), []);
  assert.deepEqual(p(['Suco uva', 'Suco manga']), []);
  assert.deepEqual(repeatedProducts([{ id: 1, name: 'Café', unit: 'caixa' }, { id: 2, name: 'Café', unit: 'pacote' }]), []);
  const s = repeatedSuppliers([
    { id: 1, name: 'Santa Rita', phone: '(11) 98765-4321' }, { id: 2, name: 'Distribuidora Santa Rita Ltda', phone: '' }, { id: 3, name: 'João vendedor', phone: '5511987654321' },
  ]);
  assert.deepEqual(s.map((x) => x.why).sort(), ['mesmo WhatsApp', 'nome parecido']);
});

async function twoProducts(t) {
  await signup(t.req);
  const quote = async (name, price) => {
    const q = await quoteWithAnswers(t, t.req, { title: `Compra ${name}`, items: [[name, '2', 'pacote']], answers: [{ supplier: 'Rita', prices: [price] }] });
    await t.req(`${q.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    return q;
  };
  await quote('Café 500 g', '10'); const second = await quote('Cafe 500g', '12');
  const id = (n) => t.db.prepare('SELECT id FROM products WHERE name = ?').get(n).id;
  return { keep: id('Café 500 g'), drop: id('Cafe 500g'), second };
}

test('juntar produtos: histórico, estoque, kits, validades e nomes antigos passam para o que fica', withApp({}, async (t) => {
  const { keep, drop, second } = await twoProducts(t);
  const { db } = t;
  db.prepare('UPDATE products SET stock_qty = 3, min_qty = NULL WHERE id = ?').run(keep);
  db.prepare("UPDATE products SET stock_qty = 5.5, min_qty = 4, barcode = '7891234567890' WHERE id = ?").run(drop);
  const kit = db.prepare("INSERT INTO kits (account_id, name) VALUES (1, 'Cesta')").run().lastInsertRowid;
  for (const [p, q] of [[keep, 1], [drop, 2]]) db.prepare('INSERT INTO kit_items (kit_id, product_id, qty) VALUES (?, ?, ?)').run(kit, p, q);
  db.prepare('INSERT INTO product_substitutes (account_id, product_id, substitute_id) VALUES (1, ?, ?)').run(keep, drop);
  assert.match((await t.req('/repetidos/produtos')).text, /Cafe 500g/);
  assert.match((await t.req(`/repetidos/produtos/juntar?a=${keep}&b=${drop}`)).text, /3 \+ 5,5 = <b>8,5/);
  assert.match((await t.req('/repetidos/produtos/juntar', { method: 'POST', form: { fica: keep, sai: drop } })).location, /ok=1/);

  assert.deepEqual(db.prepare('SELECT id, name, stock_qty, min_qty, barcode FROM products').all(), [{ id: keep, name: 'Café 500 g', stock_qty: 8.5, min_qty: 4, barcode: '7891234567890' }]);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT item_key) AS c FROM price_history').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM price_history').get().c, 2);
  assert.deepEqual(db.prepare('SELECT product_id, qty FROM kit_items').all(), [{ product_id: keep, qty: 3 }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM product_substitutes').get().c, 0);
  assert.deepEqual(db.pragma('foreign_key_check'), []);

  // Reabrir e encerrar a cotação antiga, ou digitar o nome antigo, não traz o repetido de volta.
  await t.req(`${second.qPath}/status`, { method: 'POST', form: { status: 'aberta' } });
  await t.req(`${second.qPath}/itens/novo`, { method: 'POST', form: { name: 'CAFE 500G', qty: '1', unit: 'pacote' } });
  await t.req(`${second.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM products').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT item_key) AS c FROM price_history').get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'produtos_juntados'").get().c, 1);
}));

test('renomear produto para um nome que já existe junta os dois; com outra unidade, os preços antigos ficam separados', withApp({}, async (t) => {
  const { keep, drop } = await twoProducts(t);
  t.db.prepare('UPDATE products SET stock_qty = 3 WHERE id = ?').run(keep);
  const save = (unit) => t.req(`/produtos/${drop}`, { method: 'POST', form: { name: 'Café 500 g', unit, qty: '2', stock_qty: '4' } });
  t.db.prepare("UPDATE products SET unit = 'caixa', item_key = 'cafe 500 g|caixa' WHERE id = ?").run(keep);
  t.db.exec('SAVEPOINT a');
  const keys = () => t.db.prepare('SELECT DISTINCT item_key FROM price_history ORDER BY 1').all().map((x) => x.item_key);
  const old = keys();
  assert.match((await save('caixa')).location, /ok=juntos/);
  assert.deepEqual(t.db.prepare('SELECT id, unit, stock_qty FROM products').all(), [{ id: drop, unit: 'caixa', stock_qty: 7 }]);
  assert.deepEqual(keys(), old);
  t.db.exec('ROLLBACK TO a; RELEASE a');
  t.db.prepare("UPDATE products SET unit = 'pacote', item_key = 'cafe 500 g|pacote' WHERE id = ?").run(keep);
  assert.match((await save('pacote')).location, /ok=juntos/);
  assert.deepEqual(t.db.prepare('SELECT id, name, stock_qty FROM products').all(), [{ id: drop, name: 'Café 500 g', stock_qty: 7 }]);
  assert.deepEqual(keys(), ['cafe 500 g|pacote']);
  assert.deepEqual(t.db.prepare('SELECT DISTINCT name FROM items').all(), [{ name: 'Café 500 g' }]);
  assert.deepEqual(t.db.pragma('foreign_key_check'), []);
}));

test('juntar fornecedores: passa tudo, resolve o convite sem resposta e recusa quando os dois responderam', withApp({}, async (t) => {
  await signup(t.req);
  const { db } = t;
  const a = await quoteWithAnswers(t, t.req, { title: 'Uma', items: [['Café', '2', 'pacote']], answers: [{ supplier: 'Santa Rita', prices: ['10'] }, { supplier: 'Sta Rita', prices: ['9'] }] });
  await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
  const id = (n) => db.prepare('SELECT id FROM suppliers WHERE name = ?').get(n).id;
  const keep = id('Santa Rita'); const drop = id('Sta Rita');
  const join = () => t.req('/repetidos/fornecedores/juntar', { method: 'POST', form: { fica: keep, sai: drop } });
  let r = await join();
  assert.equal(r.status, 409); assert.match(r.text, /responderam a mesma cotação/);
  // Agora só o repetido respondeu: é o convite dele que vale.
  const kept = db.prepare('SELECT id FROM invites WHERE supplier_id = ?').get(drop).id;
  db.prepare('UPDATE invites SET responded_at = NULL WHERE supplier_id = ?').run(keep);
  db.prepare("UPDATE suppliers SET phone = '11987654321', doc = '11222333000181' WHERE id = ?").run(drop);
  db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents) VALUES (1, 1, 'Sta Rita', 'Boleto', '2026-01-10', 500)").run();
  db.prepare("INSERT INTO recurrences (account_id, store_id, title, frequency, day, suppliers_json, next_run_at) VALUES (1, 1, 'Semanal', 'semanal', 1, ?, '2030-01-01 00:00:00')").run(JSON.stringify([keep, drop]));
  db.prepare("UPDATE suppliers SET doc = '99' WHERE id = ?").run(keep);
  assert.match((await join()).text, /empresas diferentes/);
  db.prepare("UPDATE suppliers SET doc = '' WHERE id = ?").run(keep);
  r = await join();
  assert.match(r.location, /ok=1/);
  assert.deepEqual(db.prepare('SELECT id, name, phone, doc FROM suppliers').all(), [{ id: keep, name: 'Santa Rita', phone: '11987654321', doc: '11222333000181' }]);
  assert.deepEqual(db.prepare('SELECT id, supplier_id FROM invites').all(), [{ id: kept, supplier_id: keep }]);
  assert.deepEqual(db.prepare('SELECT DISTINCT supplier_id, supplier_name FROM price_history').all(), [{ supplier_id: keep, supplier_name: 'Santa Rita' }]);
  assert.equal(db.prepare('SELECT supplier_name FROM payables').get().supplier_name, 'Santa Rita');
  assert.equal(db.prepare('SELECT suppliers_json FROM recurrences').get().suppliers_json, JSON.stringify([keep]));
  assert.deepEqual(db.pragma('foreign_key_check'), []);
}));

test('juntar: não alcança outra conta, e quem só compra não junta', withApp({}, async (t) => {
  const { keep, drop } = await twoProducts(t);
  const other = t.browser();
  await signup(other, 'bia@exemplo.com', 'Padaria');
  assert.equal((await other('/repetidos/produtos/juntar', { method: 'POST', form: { fica: keep, sai: drop } })).status, 409);
  assert.throws(() => mergeSuppliers(t.db, 2, 1, 1));
  t.db.prepare("UPDATE users SET owner_id = 1, role = 'comprador' WHERE id = 2").run();
  assert.equal((await other('/repetidos/produtos')).status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM products').get().c, 2);
  assert.throws(() => mergeProducts(t.db, 1, keep, keep), /diferentes/);
}));

// ---------- Privacidade e exclusão ----------

test('privacidade: só aparece depois de publicada, com os dados do responsável', withApp({}, async (t) => {
  await signup(t.req);
  const pub = (p) => t.req(p, { auth: false });
  assert.equal((await pub('/privacidade')).status, 404);
  assert.match((await t.req('/privacidade')).text, /Rascunho/);
  const save = (form) => t.req('/admin/privacidade', { method: 'POST', form: { keepDays: '40', ...form } });
  assert.match((await save({ publicar: 'on', company: 'RG <b>' })).text, /Para publicar, preencha/);
  await save({ company: 'RG', privacy: '' });
  assert.equal((await pub('/termos')).status, 404);
  await save({ publicar: 'on', company: 'RG <b>', doc: 'CNPJ 1', email: 'dados@rg.com' });
  const page = (await pub('/privacidade')).text;
  assert.match(page, /RG &lt;b&gt;, CNPJ 1\./);
  assert.match(page, /até 40 dias/);
  assert.doesNotMatch(page, /\{(empresa|email|copias|data)\}/);
  const form = (await pub('/cadastro')).text;
  assert.match(form, /você aceita os <a href="\/termos"/);
  const b = t.browser();
  await signup(b, 'bia@exemplo.com');
  assert.deepEqual(t.db.prepare('SELECT user_id FROM terms_acceptances').all().map((x) => x.user_id), [2]);
  assert.equal((await b('/admin/privacidade')).status, 404);
  assert.deepEqual(legalBlocks('# T\n- a\n\nb').map((x) => x.type), ['h', 'li', 'p']);
}));

test('excluir a conta: pede nome e senha, dá 15 dias, deixa desistir e apaga só aquela loja', async () => {
  let now = new Date('2026-03-10T12:00:00Z');
  const sent = [];
  await withApp({ now: () => now, mailTransport: async (m) => { sent.push(m); } }, async (t) => {
    const { db } = t;
    await signup(t.req);
    const b = t.browser();
    await signup(b, 'bia@exemplo.com', 'Padaria');
    db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    await quoteWithAnswers(t, b, { items: [['Pão', '2', 'pacote']], answers: [{ supplier: 'Moinho', prices: ['5'] }] });
    await quoteWithAnswers(t, t.req, { items: [['Café', '2', 'pacote']], answers: [{ supplier: 'Rita', prices: ['5'] }] });
    const ask = (req, form) => req('/conta/excluir', { method: 'POST', form });
    assert.equal((await ask(t.req, { shop: 'Mercadinho', current: PASS })).status, 403, 'quem administra não se exclui');
    assert.match((await ask(b, { shop: 'Outra', current: PASS })).text, /nome da loja não confere/);
    assert.match((await ask(b, { shop: 'padaria', current: 'errada' })).text, /senha não confere/);
    const on = () => (db.prepare('SELECT delete_on FROM account_deletions WHERE account_id = 2').get() || { delete_on: null }).delete_on;
    assert.equal(on(), null);
    await ask(b, { shop: 'padaria', current: PASS });
    assert.equal(on(), '2026-03-25 12:00:00');
    assert.match((await b('/cotacoes')).text, /será excluída em 25\/03\/2026/);
    assert.match((await t.req('/admin/lojas')).text, /exclusão em 25\/03\/2026/);
    assert.doesNotMatch((await t.req('/cotacoes')).text, /será excluída/);
    await b('/conta/excluir/desistir', { method: 'POST', form: {} });
    assert.equal(on(), null);

    await ask(b, { shop: 'Padaria', current: PASS });
    now = new Date('2026-03-25T11:00:00Z');
    assert.equal(t.app.purgeAccounts(), 0);
    now = new Date('2026-03-25T12:00:00Z');
    assert.equal(t.app.purgeAccounts(), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
    assert.deepEqual(db.prepare('SELECT name FROM suppliers').all(), [{ name: 'Rita' }]);
    assert.deepEqual(db.prepare('SELECT DISTINCT user_id FROM quotes').all(), [{ user_id: 1 }]);
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      if (db.pragma(`table_info(${name})`).some((c) => c.name === 'account_id')) assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${name} WHERE account_id = 2`).get().c, 0, name);
    }
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal((await b('/cotacoes')).location, '/entrar');
    assert.deepEqual(sent.filter((m) => m.to === 'bia@exemplo.com').slice(-4).map((m) => /foi excluída|continua|será excluída/.exec(m.subject)[0]), ['será excluída', 'continua', 'será excluída', 'foi excluída']);
  })();
});

test('ajuda: busca sem acento, e todos os links abrem', withApp({}, async (t) => {
  await signup(t.req);
  assert.match((await t.req('/ajuda?q=repetidos')).text, /Cadastros repetidos/);
  assert.match((await t.req('/ajuda?q=reposicao')).text, /Como controlo o estoque/);
  assert.match((await t.req('/ajuda?q=xyz')).text, /Nada encontrado/);
  for (const url of new Set(HELP.flatMap((g) => g.items.flatMap((i) => (i.links || []).map((l) => l[0]))))) {
    assert.equal((await t.req(url)).status, 200, url);
  }
}));
