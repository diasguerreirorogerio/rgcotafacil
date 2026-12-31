'use strict';
// Vigésima sexta rodada.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, quoteWithAnswers } = require('./helpers');
const { passwordProblem } = require('../src/core/passwords');
const { parseSupplierSheet } = require('../src/core/suppliersheet');

const signup = (req, email = 'ana@exemplo.com', password = 'senha-boa-1') => req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho Sol', email, password } });
const post = (req, path, form = {}) => req(path, { method: 'POST', form });
const run = async (config, fn) => {
  const t = await startApp({ plansEnabled: false, ...config });
  try { await signup(t.req); await fn(t); } finally { await t.close(); }
};

test('senhas: recusa as óbvias e aceita as comuns do dia a dia', () => {
  for (const bad of ['12345678', '87654321', '1234567890', 'aaaaaaaa', 'Senha123', 'cota-facil', 'abcdefgh']) assert.match(passwordProblem(bad), /fácil de adivinhar/, bad);
  assert.match(passwordProblem('mercadinhosol', ['ana@x.com', 'Mercadinho Sol']), /fácil/);
  assert.match(passwordProblem('ana.souza', ['ana.souza@x.com']), /fácil/);
  assert.match(passwordProblem('curta'), /pelo menos 8/);
  assert.match(passwordProblem('curta', [], { nova: true }), /senha nova precisa/);
  for (const ok of ['senha-forte-1', 'cafe com pao 7', '19283746']) assert.equal(passwordProblem(ok, ['ana@x.com']), null, ok);
});

test('senha óbvia não cria conta', () => run({}, async (t) => {
  const r = await signup(t.browser(), 'bia@exemplo.com', '12345678');
  assert.equal(r.status, 400);
  assert.match(r.text, /fácil de adivinhar/);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
}));

test('lista de fornecedores: com cabeçalho, sem cabeçalho e texto solto', () => {
  assert.deepEqual(parseSupplierSheet('E-mail\tFornecedor\tWhatsApp\nx@sol.com\tSol\t11 98765-4321').rows, [{ name: 'Sol', phone: '11 98765-4321', contact: '', email: 'x@sol.com' }]);
  assert.deepEqual(parseSupplierSheet("Sol; '+55 11 98765-4321; Marcos").rows, [{ name: 'Sol', phone: '+55 11 98765-4321', contact: 'Marcos', email: '' }]);
  const r = parseSupplierSheet('Distribuidora 3 Irmãos (11) 98765-4321\nLua\n123');
  assert.deepEqual(r.rows.map((x) => [x.name, x.phone]), [['Distribuidora 3 Irmãos', '(11) 98765-4321'], ['Lua', '']]);
  assert.equal(r.skipped, 1);
});

test('link do fornecedor: preços da última vez só dele, recado da loja e resumo', () => run({}, async (t) => {
  const { db, req } = t;
  const items = [['Café', '2', 'pacote'], ['Arroz', '1', 'saco']];
  await quoteWithAnswers(t, req, { title: 'Um', items, answers: [{ supplier: 'Sol', prices: ['5,10', null] }, { supplier: 'Lua', prices: ['7,77', '8,88'] }] });
  const { qPath, quoteId } = await quoteWithAnswers(t, req, { title: 'Dois', items, answers: [{ supplier: 'Sol', prices: [null, null] }] });
  const { token } = db.prepare('SELECT token FROM invites WHERE quote_id = ?').get(quoteId);
  const open = async () => (await req(`/c/${token}`, { auth: false })).text;
  let page = await open();
  assert.match(page, /data-last="5,10"/);
  assert.match(page, /Da última vez, em \d\d\/\d\d\/\d{4}: R\$ 5,10/);
  assert.doesNotMatch(page, /7,77|8,88/, 'preço de outro fornecedor não aparece');
  assert.doesNotMatch(page, /Resumo do que você enviou|Recado da loja/);

  assert.equal((await post(req, `${qPath}/recado-fornecedores`, { body: 'Entregar <b>cedo</b>' })).location, `${qPath}?ok=recado#recado-fornecedores`);
  assert.match(await open(), /Recado da loja:<\/b> Entregar &lt;b&gt;cedo/);
  const it = db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id').all(quoteId);
  await req(`/c/${token}`, { method: 'POST', auth: false, form: { [`price[i${it[0].id}]`]: '6', delivery: '2 dias' } });
  page = await open();
  assert.match(page, /Resumo do que você enviou[\s\S]*Café, 2 pacotes?: R\$ 6,00 cada, R\$ 12,00 no total[\s\S]*Total: R\$ 12,00[\s\S]*Entrega: 2 dias/);
  await post(req, `${qPath}/recado-fornecedores`, { body: '' });
  assert.doesNotMatch(await open(), /Recado da loja/);
  // Outra conta não mexe no recado.
  const other = t.browser();
  await signup(other, 'bia@exemplo.com');
  assert.equal((await post(other, `${qPath}/recado-fornecedores`, { body: 'oi' })).status, 404);
}));

test('itens repetidos: junta somando, guarda os preços e para depois do pedido', () => run({}, async (t) => {
  const { db, req } = t;
  const { qPath, quoteId, ids } = await quoteWithAnswers(t, req, {
    title: 'Rep', items: [['Café', '2', 'pacote'], ['CAFE', '3', 'pacote'], ['Café', '1', 'caixa']], answers: [{ supplier: 'Sol', prices: [null, '4', '40'] }],
  });
  assert.match((await req(qPath)).text, /Um produto aparece mais de uma vez/);
  await post(req, `${qPath}/itens/juntar-repetidos`);
  assert.deepEqual(db.prepare('SELECT id, qty FROM items WHERE quote_id = ? ORDER BY id').all(quoteId), [{ id: ids[0], qty: 5 }, { id: ids[2], qty: 1 }]);
  assert.equal(db.prepare('SELECT price_cents FROM prices WHERE item_id = ?').get(ids[0]).price_cents, 400);
  assert.doesNotMatch((await req(qPath)).text, /aparece mais de uma vez/);

  await post(req, `${qPath}/itens/novo`, { name: 'Café', qty: '1', unit: 'caixa' });
  const inv = db.prepare('SELECT id FROM invites WHERE quote_id = ?').get(quoteId).id;
  await post(req, `${qPath}/pedidos/${inv}/enviar`);
  await post(req, `${qPath}/itens/juntar-repetidos`);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM items WHERE quote_id = ?').get(quoteId).c, 3);
}));

test('comparação: tudo de um fornecedor, lembrete direto, e entrega conferida com um toque', () => run({}, async (t) => {
  const { db, req } = t;
  const { qPath, quoteId, ids } = await quoteWithAnswers(t, req, {
    title: 'Cmp', items: [['Café', '2', 'pacote'], ['Arroz', '1', 'saco'], ['Sal', '1', 'kg']],
    answers: [{ supplier: 'Sol', prices: ['5', '9', '1'] }, { supplier: 'Lua', prices: ['6', '8', null] }, { supplier: 'Mar', prices: [null, null, null] }],
  });
  const inv = Object.fromEntries(db.prepare('SELECT i.id, s.name FROM invites i JOIN suppliers s ON s.id = i.supplier_id WHERE quote_id = ?').all(quoteId).map((r) => [r.name, r.id]));
  const page = (await req(`${qPath}/comparacao`)).text;
  assert.match(page, new RegExp(`/lembretes/${inv.Mar}/whatsapp`));
  const picks = () => db.prepare('SELECT item_id, invite_id FROM picks WHERE quote_id = ? ORDER BY item_id').all(quoteId);
  await post(req, `${qPath}/escolha/fornecedor`, { invite_id: inv.Lua });
  assert.deepEqual(picks(), [{ item_id: ids[0], invite_id: inv.Lua }], 'o arroz já era o menor preço, e o sal fica com quem cotou');
  await post(req, `${qPath}/escolha/fornecedor`, { invite_id: inv.Sol });
  assert.deepEqual(picks(), [{ item_id: ids[1], invite_id: inv.Sol }]);

  await post(req, '/produtos', { name: 'Sal', unit: 'kg', qty: '1' });
  db.prepare("UPDATE products SET stock_qty = 10 WHERE name = 'Sal'").run();
  await post(req, `${qPath}/pedidos/${inv.Sol}/enviar`);
  const { id } = db.prepare('SELECT id FROM orders WHERE quote_id = ?').get(quoteId);
  assert.match((await req(`${qPath}/pedidos`)).text, /Chegou tudo certo/);
  for (let i = 0; i < 2; i++) await post(req, `${qPath}/pedidos/${id}/tudo-certo`);
  assert.deepEqual(db.prepare('SELECT status, checked_by, shortage_cents FROM orders WHERE id = ?').get(id), { status: 'conferido', checked_by: 'Ana', shortage_cents: 0 });
  assert.equal(db.prepare("SELECT stock_qty AS q FROM products WHERE name = 'Sal'").get().q, 11, 'o segundo toque não soma de novo');
}));

test('contas: paga várias de uma vez, busca e não alcança outra conta', () => run({}, async (t) => {
  const { db, req } = t;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  for (let i = 0; i < 30; i++) await post(req, '/contas', { supplier_name: i ? `Sol ${i}` : 'Água Azul', due_on: today, amount: '10' });
  const other = t.browser();
  await signup(other, 'bia@exemplo.com');
  await post(other, '/contas', { supplier_name: 'Da Bia', due_on: today, amount: '10' });
  const page = (await req('/contas?q=agua')).text;
  assert.match(page, /Água Azul/);
  assert.doesNotMatch(page, /Sol 1</);
  const all = db.prepare('SELECT id FROM payables ORDER BY id').all().map((r) => ['conta', String(r.id)]);
  const paid = () => db.prepare('SELECT COUNT(*) AS c FROM payables WHERE paid_at IS NOT NULL').get().c;
  assert.equal((await post(req, '/contas/pagar-varias', [...all, ['paid_on', '2999-01-01']])).location, '/contas?erro=pagamento');
  assert.equal((await post(req, '/contas/pagar-varias', [['method', 'Pix']])).location, '/contas?erro=nenhuma');
  assert.equal(paid(), 0);
  assert.equal((await post(req, '/contas/pagar-varias', [...all, ['method', 'Pix']])).location, '/contas?ok=varias&n=30');
  assert.equal(paid(), 30);
  assert.equal(db.prepare("SELECT paid_at FROM payables WHERE supplier_name = 'Da Bia'").get().paid_at, null);
  assert.deepEqual(db.prepare("SELECT paid_on, paid_method, paid_by FROM payables WHERE supplier_name = 'Água Azul'").get(), { paid_on: today, paid_method: 'Pix', paid_by: 'Ana' });
}));

test('planilhas e importar fornecedores', () => run({}, async (t) => {
  const { db, req } = t;
  await post(req, '/produtos', { name: 'Café', unit: 'pacote', qty: '2', category: 'Mercearia' });
  assert.match((await req('/produtos.csv')).text, /Produto;Unidade;Categoria[\s\S]*Café;pacote;Mercearia/);
  // A planilha baixada volta por Importar planilha sem erro.
  const { parseProductSheet } = require('../src/core/sheet');
  assert.equal(parseProductSheet((await req('/produtos.csv')).text.replace(/^\uFEFF/, '')).rows[0].name, 'Café');

  await post(req, '/fornecedores', { name: 'Sol', phone: '' });
  const lista = 'Fornecedor;WhatsApp;Vendedor;E-mail\nsól;(11) 98765-4321;Marcos;M@SOL.com\nLua;;;\nLUA;;Rita;';
  const preview = (await post(req, '/importar-fornecedores', { lista })).text;
  assert.match(preview, /1 fornecedor novo</);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM suppliers').get().c, 1, 'conferir não grava');
  assert.equal((await post(req, '/importar-fornecedores', { lista, acao: 'gravar' })).location, '/fornecedores?ok=importados&n=1&t=3');
  assert.deepEqual(db.prepare('SELECT name, phone, contact, email FROM suppliers ORDER BY id').all(), [
    { name: 'Sol', phone: '(11) 98765-4321', contact: 'Marcos', email: 'm@sol.com' }, { name: 'Lua', phone: '', contact: 'Rita', email: '' }]);
  assert.equal((await post(req, '/importar-fornecedores', { lista: '123' })).status, 400);
  assert.match((await req('/fornecedores.csv')).text, /Sol;\(11\) 98765-4321;Marcos;m@sol\.com/);
  assert.match((await req('/atividade.csv')).text, /Ana;importou fornecedores;;1 de 3/);
  db.prepare("INSERT INTO users (name, shop_name, email, password_hash, owner_id, role) SELECT 'Leo', shop_name, 'leo@x.com', password_hash, 1, 'leitura' FROM users WHERE id = 1").run();
  const leo = t.browser();
  await post(leo, '/entrar', { email: 'leo@x.com', password: 'senha-boa-1' });
  assert.equal((await leo('/importar-fornecedores')).status, 403);
  assert.equal((await leo('/atividade.csv')).status, 403);
  assert.equal((await post(leo, '/conta/letra', { tamanho: 'maior' })).status, 303, 'só leitura também muda a letra');
}));

test('busca acha telas e ajuda; letra maior vale para o aparelho', () => run({}, async (t) => {
  const { req } = t;
  const page = (await req('/busca?q=cheques')).text;
  assert.match(page, /Telas do sistema[\s\S]*href="\/cheques"/);
  assert.match((await req('/busca?q=senha esqueci')).text, /Ajuda \(1\)[\s\S]*Esqueci a senha/);
  assert.match(page, /class="btn sm ghost searchlink" href="\/busca"/);
  const raw = await fetch(`${t.base}/entrar`, { headers: { cookie: 'cf_letra=maior' } });
  assert.match(await raw.text(), /<html lang="pt-BR" class="letra-maior">/);
  const bad = await fetch(`${t.base}/entrar`, { headers: { cookie: 'cf_letra="><script>' } });
  assert.match(await bad.text(), /<html lang="pt-BR">/);
}));

test('administração: aviso para todas as lojas com data e espaço no servidor', () => {
  let now = new Date('2026-03-10T15:00:00Z');
  let free = 5 * 1024 ** 3;
  return run({ now: () => now, diskStatus: () => ({ free, total: 20 * 1024 ** 3, size: 3 * 1024 ** 2 }) }, async (t) => {
    const other = t.browser();
    await signup(other, 'bia@exemplo.com');
    assert.equal((await post(other, '/admin/aviso', { text: 'oi' })).status, 404);
    assert.equal((await post(t.req, '/admin/aviso', { text: 'x', until: '2026-03-01' })).location, '/admin?erro=aviso#aviso');
    await post(t.req, '/admin/aviso', { text: 'Manutenção <hoje>', until: '2026-03-10' });
    assert.match((await other('/hoje')).text, /Aviso:<\/b> Manutenção &lt;hoje&gt;/);
    now = new Date('2026-03-11T15:00:00Z');
    assert.doesNotMatch((await other('/hoje')).text, /Manutenção/);
    await post(t.req, '/admin/aviso', { text: 'Sem data' });
    assert.match((await other('/hoje')).text, /Sem data/);
    await post(t.req, '/admin/aviso', { acao: 'tirar' });
    assert.doesNotMatch((await other('/hoje')).text, /Sem data/);
    assert.match((await t.req('/admin')).text, /5,0 GB<\/b> livres de 20,0 GB\. O banco ocupa 3 MB/);
    free = 200 * 1024 ** 2;
    assert.match((await t.req('/admin')).text, /Pouco espaço livre: 200 MB/);
  });
});
