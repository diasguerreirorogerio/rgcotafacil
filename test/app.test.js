'use strict';
// Percorre o fluxo inteiro no servidor de verdade, com banco em memória.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function start() {
  const db = openDb(':memory:');
  const app = createApp(db, {});
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const req = async (path, { method = 'GET', form, headers = {}, auth = true } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(auth && cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set && auth) cookie = set.split(';')[0];
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  };
  return { db, server, req, close: () => new Promise((r) => server.close(r)) };
}

test('fluxo completo: cadastro, lista, fornecedor responde, comparação e pedido', async () => {
  const t = await start();
  try {
    let r = await t.req('/cotacoes');
    assert.equal(r.location, '/entrar');

    r = await t.req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho São Jorge', email: 'ana@exemplo.com', password: 'senha-forte-1' } });
    assert.equal(r.location, '/cotacoes');

    r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Reposição da semana' } });
    const qPath = r.location;
    assert.match(qPath, /^\/cotacoes\/\d+$/);

    await t.req(`${qPath}/itens/novo`, { method: 'POST', form: { name: 'Arroz 5 kg', qty: '20', unit: 'pacote' } });
    await t.req(`${qPath}/itens/novo`, { method: 'POST', form: { name: 'Feijão 1 kg', qty: '30', unit: 'pacote' } });
    await t.req(`${qPath}/convites`, { method: 'POST', form: { name: 'Santa Rita', phone: '(11) 5555-0142' } });
    await t.req(`${qPath}/convites`, { method: 'POST', form: { name: 'Boa Vista', phone: '' } });

    r = await t.req(qPath);
    assert.match(r.text, /Arroz 5 kg/);
    const tokens = [...r.text.matchAll(/\/c\/([A-Za-z0-9_-]{20,})/g)].map((m) => m[1]);
    const unique = [...new Set(tokens)];
    assert.equal(unique.length, 2);
    assert.match(r.text, /wa\.me\/551155550142\?text=/);

    const ids = t.db.prepare('SELECT id FROM items ORDER BY id').all().map((x) => x.id);

    // Fornecedor responde sem login.
    r = await t.req(`/c/${unique[0]}`, { auth: false });
    assert.match(r.text, /Mercadinho São Jorge pede sua cotação/);
    r = await t.req(`/c/${unique[0]}`, { method: 'POST', auth: false, form: { [`price[i${ids[0]}]`]: '24,90', [`price[i${ids[1]}]`]: '7,89', delivery: '2 dias', payment: 'Boleto 28 dias' } });
    assert.equal(r.status, 302);
    r = await t.req(`/c/${unique[1]}`, { method: 'POST', auth: false, form: { [`price[i${ids[0]}]`]: '23,50', [`price[i${ids[1]}]`]: '', delivery: '1 dia', payment: 'À vista no Pix' } });
    assert.equal(r.status, 302);

    // Sem nenhum preço, recusa.
    r = await t.req(`/c/${unique[1]}`, { method: 'POST', auth: false, form: { delivery: '1 dia' } });
    assert.equal(r.status, 400);

    r = await t.req(`${qPath}/comparacao`);
    const page = r.text.replace(/ /g, ' ');
    // Arroz: Boa Vista 20 x 23,50 = 470,00. Feijão: só Santa Rita, 30 x 7,89 = 236,70. Total 706,70.
    assert.match(page, /R\$ 706,70/);
    // Tudo na Santa Rita sairia 734,70, então dividir economiza 28,00.
    assert.match(page, /Dividir o pedido economiza R\$ 28,00/);

    r = await t.req(`${qPath}/pedidos`);
    const orders = r.text.replace(/ /g, ' ');
    assert.match(orders, /Pedido de compra/);
    assert.match(orders, /30 pacotes de Feijão 1 kg, a R\$ 7,89/);

    // Encerrada, o fornecedor não consegue mais mudar.
    await t.req(`${qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    r = await t.req(`/c/${unique[0]}`, { method: 'POST', auth: false, form: { [`price[i${ids[0]}]`]: '1,00' } });
    assert.equal(r.status, 409);
  } finally {
    await t.close();
  }
});

test('um lojista não vê a cotação de outro', async () => {
  const t = await start();
  try {
    await t.req('/cadastro', { method: 'POST', form: { name: 'A', shop_name: 'Loja A', email: 'a@exemplo.com', password: 'senha-forte-1' } });
    const r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Secreta' } });
    const qPath = r.location;
    await t.req('/sair', { method: 'POST' });
    await t.req('/cadastro', { method: 'POST', form: { name: 'B', shop_name: 'Loja B', email: 'b@exemplo.com', password: 'senha-forte-2' } });
    const other = await t.req(qPath);
    assert.equal(other.status, 404);
    const post = await t.req(`${qPath}/itens/novo`, { method: 'POST', form: { name: 'x', qty: '1', unit: 'unidade' } });
    assert.equal(post.status, 404);
  } finally {
    await t.close();
  }
});

test('login errado e formulário de outro site são recusados', async () => {
  const t = await start();
  try {
    await t.req('/cadastro', { method: 'POST', form: { name: 'A', shop_name: 'Loja', email: 'a@exemplo.com', password: 'senha-forte-1' } });
    await t.req('/sair', { method: 'POST' });
    let r = await t.req('/entrar', { method: 'POST', form: { email: 'a@exemplo.com', password: 'errada' } });
    assert.equal(r.status, 401);
    r = await t.req('/entrar', { method: 'POST', form: { email: 'a@exemplo.com', password: 'senha-forte-1' }, headers: { origin: 'https://site-estranho.example' } });
    assert.equal(r.status, 403);
    r = await t.req('/entrar', { method: 'POST', form: { email: 'A@exemplo.com', password: 'senha-forte-1' } });
    assert.equal(r.location, '/cotacoes');
  } finally {
    await t.close();
  }
});

test('textos digitados aparecem escapados', async () => {
  const t = await start();
  try {
    await t.req('/cadastro', { method: 'POST', form: { name: 'A', shop_name: 'Loja', email: 'x@exemplo.com', password: 'senha-forte-1' } });
    const r = await t.req('/cotacoes', { method: 'POST', form: { title: '<script>alert(1)</script>' } });
    const page = await t.req(r.location);
    assert.ok(!page.text.includes('<script>alert(1)</script>'));
    assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally {
    await t.close();
  }
});
