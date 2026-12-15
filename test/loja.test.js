'use strict';
// Quarta rodada, pelo servidor de verdade: preço-alvo e preço de venda, etiquetas, lista de faltas, ofertas extras do fornecedor,
// nota fiscal x pedido, dados de entrega da loja, aparelhos conectados, problemas na entrega e aviso de contas a vencer.
// No fim, a migração 10 num banco da versão anterior.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { itemKey } = require('../src/core/history');

const signup = (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' },
});
const ITEMS = [['Café 500 g', '24', 'pacote'], ['Arroz 5 kg', '20', 'pacote']];
const ANSWERS = () => [
  { supplier: 'Santa Rita', prices: ['15,00', '23,00'] },
  { supplier: 'Boa Vista', prices: ['14,20', '24,00'] },
];
const inviteOf = (t, quoteId, name) => t.db.prepare(`SELECT i.token, i.id, i.supplier_id FROM invites i JOIN suppliers s ON s.id = i.supplier_id
  WHERE i.quote_id = ? AND s.name = ?`).get(quoteId, name);
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
const wait = () => new Promise((r) => setTimeout(r, 30));

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('preço-alvo: fica em Produtos e a comparação avisa o item que passou do alvo', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const cafe = t.db.prepare("SELECT * FROM products WHERE name = 'Café 500 g'").get();
    let r = await t.req('/produtos');
    assert.match(r.text, /Preço-alvo de compra/);
    r = await t.req(`/produtos/${cafe.id}`, { method: 'POST', form: { target: '13,50', sale: '19,90' } });
    let p = t.db.prepare('SELECT target_cents, sale_cents, sale_updated_at FROM products WHERE id = ?').get(cafe.id);
    assert.equal(p.target_cents, 1350);
    assert.equal(p.sale_cents, 1990);
    assert.ok(p.sale_updated_at);
    // Valor que não dá para ler mantém o que estava; em branco, tira.
    await t.req(`/produtos/${cafe.id}`, { method: 'POST', form: { target: 'abc', sale: '' } });
    p = t.db.prepare('SELECT target_cents, sale_cents FROM products WHERE id = ?').get(cafe.id);
    assert.deepEqual(p, { target_cents: 1350, sale_cents: null });

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /1 item passou do preço-alvo/);
    assert.match(r.text, /<b>Café 500 g<\/b>: escolhido a R\$ 14,20, alvo R\$ 13,50 \(R\$ 16,80 a mais no pedido\)/);
    await t.req(`/produtos/${cafe.id}`, { method: 'POST', form: { target: '15,00' } });
    r = await t.req(`${a.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /do preço-alvo<\/h2>/);
  } finally { await t.close(); }
});

test('preços de venda: sugere pelo custo e o acréscimo, salva, avisa abaixo do custo e imprime etiquetas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-15T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    const owner = t.db.prepare('SELECT id FROM users').get().id;
    const store = t.db.prepare('SELECT id FROM stores').get().id;
    await t.req('/produtos', { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote', category: 'Mercearia' } });
    await t.req('/produtos', { method: 'POST', form: { name: 'Detergente 500 ml', qty: '12', unit: 'unidade', category: 'Limpeza' } });
    await t.req('/produtos', { method: 'POST', form: { name: 'Sem compra', qty: '1', unit: 'unidade' } });
    const ins = t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, recorded_at)
      VALUES (?, ?, 'Semana', ?, ?, ?, 1, 'Santa Rita', ?, 1, datetime('now', '-2 days'))`);
    ins.run(owner, store, itemKey('Café 500 g', 'pacote'), 'Café 500 g', 'pacote', 1450);
    ins.run(owner, store, itemKey('Detergente 500 ml', 'unidade'), 'Detergente 500 ml', 'unidade', 250);
    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get().id;
    const det = t.db.prepare("SELECT id FROM products WHERE name = 'Detergente 500 ml'").get().id;

    let r = await t.req('/precos-venda');
    assert.equal(r.status, 200);
    assert.match(r.text, /Preços de venda/);
    assert.match(r.text, /R\$ 18,90/, 'café: 14,50 + 30% = 18,85, arredondado para 18,90');
    assert.doesNotMatch(r.text, /Sem compra/, 'sem custo nem venda não entra');

    // Acréscimo por categoria muda a sugestão.
    r = await t.req('/precos-venda/margens', { method: 'POST', form: { pct: '30', 'cat[Limpeza]': '50' } });
    assert.equal(r.location, '/precos-venda?ok=margens');
    assert.equal(t.db.prepare('SELECT pct FROM category_markups WHERE category = ?').get('Limpeza').pct, 50);
    r = await t.req('/precos-venda/margens', { method: 'POST', form: { pct: '900' } });
    assert.equal(r.status, 400);

    r = await t.req('/precos-venda', { method: 'POST', form: { [`sale[p${cafe}]`]: '', [`use[p${cafe}]`]: '1', [`sale[p${det}]`]: '2,00' } });
    assert.equal(r.location, '/precos-venda?ok=1');
    assert.equal(t.db.prepare('SELECT sale_cents FROM products WHERE id = ?').get(cafe).sale_cents, 1890);
    assert.equal(t.db.prepare('SELECT sale_cents FROM products WHERE id = ?').get(det).sale_cents, 200);
    r = await t.req('/precos-venda');
    assert.match(r.text, /abaixo do custo/i);
    r = await t.req('/precos-venda', { method: 'POST', form: { [`sale[p${det}]`]: 'dois reais' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Não deu para ler o preço de: Detergente 500 ml/);

    r = await t.req(`/etiquetas?p=${cafe},${det}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /class="label"/);
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /18<sup>,90<\/sup>/);
    r = await t.req('/etiquetas?mudados=7');
    assert.match(r.text, /2 etiquetas/);
    r = await t.req('/etiquetas');
    assert.match(r.text, /Nenhuma etiqueta para imprimir/);
    const act = t.db.prepare("SELECT detail FROM activity WHERE action = 'precos_venda'").get();
    assert.equal(act.detail, '2 produtos');
  } finally { await t.close(); }
});

test('lista de faltas: a equipe anota, vira cotação somando o mesmo produto, e quem só lê não anota', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    await t.req('/produtos', { method: 'POST', form: { name: 'Açúcar 1 kg', qty: '30', unit: 'pacote' } });
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    const leitor = await teamMember(t, { name: 'Léo', email: 'leo@exemplo.com', role: 'leitura' });

    let r = await comprador('/faltas', { method: 'POST', form: { name: 'Açúcar 1 kg', qty: '', unit: 'unidade', note: 'acabando' } });
    assert.equal(r.location, '/faltas?ok=1');
    await comprador('/faltas', { method: 'POST', form: { name: 'açúcar 1 kg', qty: '10', unit: 'unidade' } });
    await t.req('/faltas', { method: 'POST', form: { name: 'Óleo 900 ml', qty: '12', unit: 'unidade' } });
    r = await t.req('/faltas', { method: 'POST', form: { name: '' } });
    assert.equal(r.status, 400);
    assert.equal((await leitor('/faltas', { method: 'POST', form: { name: 'X' } })).status, 403);
    const notes = t.db.prepare('SELECT * FROM shopping_notes ORDER BY id').all();
    assert.equal(notes.length, 3);
    assert.equal(notes[0].unit, 'pacote', 'pega a unidade do produto conhecido');
    assert.equal(notes[0].added_by, 'Caio');

    r = await t.req('/cotacoes');
    assert.match(r.text, /Faltas <em class="dot" aria-label="3 faltas anotadas">3<\/em>/);
    r = await t.req('/faltas');
    assert.match(r.text, /acabando/);

    // Tirar um da lista.
    await t.req(`/faltas/${notes[2].id}/apagar`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM shopping_notes').get().c, 2);

    r = await t.req('/faltas/cotacao', { method: 'POST', form: [['sel', String(notes[0].id)], ['sel', String(notes[1].id)], ['title', 'Reposição']] });
    assert.match(r.location, /^\/cotacoes\/\d+\?ok=faltas&n=1$/);
    const qid = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    const items = t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').all(qid);
    assert.deepEqual(items.map((i) => [i.unit, i.qty]), [['pacote', 40]], 'a quantidade de costume (30) mais 10');
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(qid).title, 'Reposição');
    r = await t.req(r.location);
    assert.match(r.text, /Cotação criada com 1 item da lista de faltas/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM shopping_notes WHERE used_at IS NULL').get().c, 0);
    r = await t.req('/faltas/cotacao', { method: 'POST', form: {} });
    assert.equal(r.status, 400);
  } finally { await t.close(); }
});

test('ofertas extras: o fornecedor oferece fora da lista, a loja põe na cotação ou dispensa', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    let r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /name="extra\[0\]\[name\]"/);
    r = await t.req(`/c/${santa.token}`, {
      method: 'POST', auth: false,
      form: {
        [`price[i${a.ids[0]}]`]: '15,00', [`price[i${a.ids[1]}]`]: '23,00', payment: 'Pix', delivery: '1 dia',
        'extra[o1][name]': 'Feijão 1 kg', 'extra[o1][unit]': 'pacote', 'extra[o1][price]': '7,90', 'extra[o1][note]': 'leve 12, pague 10',
        'extra[o2][name]': 'Óleo 900 ml', 'extra[o2][unit]': 'unidade', 'extra[o2][price]': '6,50',
        'extra[o3][name]': 'Sem preço', 'extra[o3][unit]': 'unidade', 'extra[o3][price]': '',
      },
    });
    assert.match(r.location, /ok=1/);
    let offers = t.db.prepare('SELECT * FROM supplier_offers ORDER BY id').all();
    assert.deepEqual(offers.map((o) => [o.name, o.price_cents]), [['Feijão 1 kg', 790], ['Óleo 900 ml', 650]]);
    r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /value="Feijão 1 kg"/, 'o link guarda as ofertas');

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Ofertas extras dos fornecedores/);
    assert.match(r.text, /Santa Rita · R\$ 7,90 por pacote · leve 12, pague 10/);

    r = await t.req(`${a.qPath}/ofertas/${offers[0].id}/aceitar`, { method: 'POST', form: { qty: '12' } });
    assert.match(r.location, /comparacao\?ok=oferta#ofertas/);
    const feijao = t.db.prepare("SELECT * FROM items WHERE quote_id = ? AND name = 'Feijão 1 kg'").get(a.quoteId);
    assert.equal(feijao.qty, 12);
    assert.equal(t.db.prepare('SELECT price_cents FROM prices WHERE invite_id = ? AND item_id = ?').get(santa.id, feijao.id).price_cents, 790);
    await t.req(`${a.qPath}/ofertas/${offers[1].id}/dispensar`, { method: 'POST' });
    offers = t.db.prepare('SELECT * FROM supplier_offers ORDER BY id').all();
    assert.equal(offers[0].item_id, feijao.id);
    assert.ok(offers[1].dismissed_at);
    r = await t.req(`${a.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /Ofertas extras dos fornecedores/);

    // Responder de novo não traz de volta o que a loja já decidiu.
    await t.req(`/c/${santa.token}`, {
      method: 'POST', auth: false,
      form: {
        [`price[i${a.ids[0]}]`]: '15,00', [`price[i${a.ids[1]}]`]: '23,00', [`price[i${feijao.id}]`]: '7,90', payment: 'Pix', delivery: '1 dia',
        'extra[o1][name]': 'Óleo 900 ml', 'extra[o1][unit]': 'unidade', 'extra[o1][price]': '6,50',
      },
    });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_offers').get().c, 2);
    const act = t.db.prepare("SELECT detail FROM activity WHERE action = 'oferta_aceita'").get();
    assert.match(act.detail, /Feijão 1 kg, Santa Rita, R\$\s7,90/);
  } finally { await t.close(); }
});

test('dados de entrega da loja: vão no link do fornecedor, no texto do pedido e na impressão', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const store = t.db.prepare('SELECT id FROM stores').get().id;
    let r = await t.req(`/lojas/${store}/entrega`, { method: 'POST', form: { doc: '123', address: 'Rua A, 10' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /O CNPJ precisa ter 14 números/);
    r = await t.req(`/lojas/${store}/entrega`, {
      method: 'POST', form: { doc: '12.345.678/0001-90', address: 'Rua das Flores, 100, Centro', phone: '(11) 3333-4444', hours: 'Seg a sex, 7h às 11h', delivery_note: 'Descarga pela rua de trás' },
    });
    assert.equal(r.location, '/lojas?ok=entrega');
    assert.equal(t.db.prepare('SELECT doc FROM stores WHERE id = ?').get(store).doc, '12345678000190');
    r = await t.req('/lojas');
    assert.match(r.text, /value="Rua das Flores, 100, Centro"/);

    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /<b>Entregar em:<\/b> Rua das Flores, 100, Centro/);
    assert.match(r.text, /Seg a sex, 7h às 11h/);
    assert.match(r.text, /12\.345\.678\/0001-90/);

    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Entregar em: Rua das Flores, 100, Centro/);
    assert.match(r.text, /Recado: Descarga pela rua de trás/);
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    r = await t.req(`${a.qPath}/pedidos/${boa.id}/imprimir`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Rua das Flores, 100, Centro/);
  } finally { await t.close(); }
});

test('nota fiscal x pedido: liga a nota ao pedido enviado, mostra as diferenças e deixa escolher outro', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-04T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, {
      title: 'Semana', items: [['Café 500 g', '24', 'pacote'], ['Feijão 1 kg', '10', 'pacote']],
      answers: [{ supplier: 'Santa Rita', prices: ['14,50', '8,00'] }],
    });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(santa.id);
    t.db.prepare("UPDATE orders SET sent_at = '2026-12-02 10:00:00' WHERE id = ?").run(order.id);

    const NFE = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe35261212345678000190550010000055551000055555" versao="4.00">
<ide><nNF>5555</nNF><serie>1</serie><dhEmi>2026-12-03T09:15:00-03:00</dhEmi></ide>
<emit><CNPJ>12345678000190</CNPJ><xNome>DISTRIBUIDORA SANTA RITA LTDA</xNome><xFant>Santa Rita</xFant></emit>
<det nItem="1"><prod><cProd>001</cProd><cEAN>SEM GTIN</cEAN><xProd>CAFE TORRADO MOIDO 500G</xProd><uCom>PCT</uCom><qCom>24</qCom><vUnCom>15.50</vUnCom><vProd>372.00</vProd></prod></det>
<det nItem="2"><prod><cProd>002</cProd><cEAN>SEM GTIN</cEAN><xProd>SACOLA PLASTICA</xProd><uCom>UN</uCom><qCom>100</qCom><vUnCom>0.10</vUnCom><vProd>10.00</vProd></prod></det>
<total><ICMSTot><vNF>382.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
    let r = await t.req('/notas', { method: 'POST', form: { xml: NFE } });
    assert.match(r.location, /^\/notas\/\d+$/);
    const notePath = r.location;
    const nid = Number(notePath.split('/').pop());
    r = await t.req(notePath);
    assert.match(r.text, /A nota tem diferenças com o pedido/);
    assert.match(r.text, /preço acima do pedido/);
    assert.match(r.text, /fora do pedido/);
    assert.match(r.text, /não está na nota/, 'o feijão não veio');
    assert.match(r.text, /A nota cobra R\$ 24,00 a mais nos itens do pedido/);
    assert.match(r.text, /Texto para cobrar o fornecedor/);
    assert.match(r.text, /Conferimos a nota fiscal nº 5555 com o pedido da cotação “Semana”/);

    // Escolher "Nenhum" guarda a escolha e não liga mais sozinho.
    r = await t.req(`/notas/${nid}/pedido`, { method: 'POST', form: { order_id: '' } });
    assert.equal(r.location, `/notas/${nid}#pedido`);
    assert.deepEqual(t.db.prepare('SELECT order_id, order_checked FROM nfe_imports WHERE id = ?').get(nid), { order_id: null, order_checked: 1 });
    r = await t.req(notePath);
    assert.match(r.text, /Conferir com o pedido/);
    assert.doesNotMatch(r.text, /A nota tem diferenças/);
    await t.req(`/notas/${nid}/pedido`, { method: 'POST', form: { order_id: String(order.id) } });
    assert.equal(t.db.prepare('SELECT order_id FROM nfe_imports WHERE id = ?').get(nid).order_id, order.id);
    // Pedido de outra conta não é aceito.
    await t.req(`/notas/${nid}/pedido`, { method: 'POST', form: { order_id: '999' } });
    assert.equal(t.db.prepare('SELECT order_id FROM nfe_imports WHERE id = ?').get(nid).order_id, null);
  } finally { await t.close(); }
});

test('aparelhos conectados: lista as entradas, desconecta um, os outros, e o dono desconecta alguém da equipe', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const phone = t.browser();
    await phone('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' }, headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1' } });
    const tablet = t.browser();
    await tablet('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' }, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36' } });
    assert.equal((await phone('/cotacoes')).status, 200);

    let r = await t.req('/conta');
    assert.match(r.text, /Aparelhos conectados/);
    r = await t.req('/conta/seguranca/aparelhos');
    assert.equal(r.status, 200);
    assert.match(r.text, /este aparelho/);
    assert.match(r.text, /Safari no iPhone/);
    assert.match(r.text, /Chrome no Android/);
    const ids = t.db.prepare('SELECT id FROM sessions').all().map((s) => s.id);
    for (const id of ids) assert.doesNotMatch(r.text, new RegExp(id), 'o id da sessão nunca vai para a página');
    const phoneRow = t.db.prepare("SELECT id FROM sessions WHERE user_agent LIKE '%iPhone%'").get();
    const { sessionRef } = require('../src/core/devices');
    r = await t.req('/conta/seguranca/aparelhos/sair', { method: 'POST', form: { ref: sessionRef(phoneRow.id) } });
    assert.equal(r.location, '/conta/seguranca/aparelhos?ok=1');
    assert.equal((await phone('/cotacoes')).location, '/entrar');
    assert.equal((await tablet('/cotacoes')).status, 200);
    r = await t.req('/conta/seguranca/aparelhos/sair-outros', { method: 'POST' });
    assert.equal((await tablet('/cotacoes')).location, '/entrar');
    assert.equal((await t.req('/cotacoes')).status, 200, 'este aparelho continua');

    const beto = await teamMember(t, { name: 'Beto', email: 'beto@exemplo.com', role: 'comprador' });
    assert.equal((await beto('/cotacoes')).status, 200);
    // Só o dono desconecta alguém da equipe; quem é da equipe ainda vê os próprios aparelhos.
    assert.equal((await beto('/conta/seguranca/aparelhos')).status, 200);
    const betoId = t.db.prepare("SELECT id FROM users WHERE email = 'beto@exemplo.com'").get().id;
    const owner = t.db.prepare("SELECT id FROM users WHERE email = 'ana@exemplo.com'").get().id;
    r = await beto(`/equipe/${owner}/desconectar`, { method: 'POST' });
    assert.notEqual(r.location, '/equipe?ok=desconectado');
    assert.equal((await t.req('/cotacoes')).status, 200, 'o dono continua conectado');
    r = await t.req(`/equipe/${betoId}/desconectar`, { method: 'POST' });
    assert.equal(r.location, '/equipe?ok=desconectado');
    assert.equal((await beto('/cotacoes')).location, '/entrar');
  } finally { await t.close(); }
});

test('problemas na entrega: registra no pedido entregue, monta o pedido de troca e resolve', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(boa.id);
    const line = t.db.prepare('SELECT * FROM order_lines WHERE order_id = ?').get(order.id);
    // Pedido só enviado ainda não tem como registrar.
    let r = await t.req(`${a.qPath}/pedidos/${order.id}/problemas`, { method: 'POST', form: { line_id: String(line.id), qty: '2', kind: 'avariado' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM delivery_issues').get().c, 0);
    await t.req(`${a.qPath}/pedidos/${order.id}/entregue`, { method: 'POST' });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Registrar problema na entrega/);
    r = await t.req(`${a.qPath}/pedidos/${order.id}/problemas`, { method: 'POST', form: { line_id: String(line.id), qty: '0', kind: 'avariado' } });
    assert.match(r.location, /erro=problema/);
    r = await t.req(`${a.qPath}/pedidos/${order.id}/problemas`, { method: 'POST', form: { line_id: String(line.id), qty: '2', kind: 'avariado', note: 'pacote rasgado' } });
    assert.match(r.location, /ok=problema/);
    const issue = t.db.prepare('SELECT * FROM delivery_issues').get();
    assert.equal(issue.value_cents, 2840);
    assert.equal(issue.item_name, 'Café 500 g');
    r = await t.req(r.location);
    assert.match(r.text, /Problema na entrega registrado/);
    assert.match(r.text, /Copiar pedido de troca/);
    assert.match(r.text, /Café 500 g: 2 pacotes, avariado ou quebrado \(pacote rasgado\)/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /Problemas na entrega <em class="dot" aria-label="1 problema aberto">1<\/em>/);
    r = await t.req('/ocorrencias');
    assert.match(r.text, /1 problema aberto, R\$ 28,40/);

    r = await t.req(`/ocorrencias/${issue.id}/resolver`, { method: 'POST', form: { status: 'creditado', note: 'Desconto no próximo boleto' } });
    assert.equal(r.location, '/ocorrencias?ok=1');
    const done = t.db.prepare('SELECT status, resolved_by, resolution_note FROM delivery_issues').get();
    assert.deepEqual(done, { status: 'creditado', resolved_by: 'Ana', resolution_note: 'Desconto no próximo boleto' });
    r = await t.req('/ocorrencias');
    assert.match(r.text, /Nenhum problema aberto/);
    assert.match(r.text, /Resolvidos/);
    r = await t.req('/cotacoes');
    assert.doesNotMatch(r.text, /Problemas na entrega <em/);
  } finally { await t.close(); }
});

test('contas a vencer: número no menu "A pagar" e e-mail de manhã uma vez por dia, para quem deixou ligado', async () => {
  const sent = [];
  let clock = new Date('2026-12-15T10:00:00Z'); // 7h em São Paulo
  const t = await startApp({ plansEnabled: false, publicUrl: 'https://cota.exemplo.com', mailTransport: async (m) => { sent.push(m); }, now: () => clock });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Santa Rita', description: 'Boleto 1', due_on: '2026-12-14', amount: '100,00' } });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Boa Vista', description: 'Boleto 2', due_on: '2026-12-17', amount: '50,00' } });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Longe', description: 'Boleto 3', due_on: '2026-12-30', amount: '10,00' } });
    let r = await t.req('/cotacoes');
    assert.match(r.text, /aria-label="1 conta atrasada ou para hoje">1<\/em>/);

    sent.length = 0;
    assert.equal(await t.app.sendBillAlerts(), 0, 'antes das 8h não manda');
    clock = new Date('2026-12-15T12:00:00Z');
    assert.equal(await t.app.sendBillAlerts(), 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /conta/i);
    assert.match(sent[0].text, /Santa Rita/);
    assert.match(sent[0].text, /14\/12 \(atrasada\)/);
    assert.match(sent[0].text, /Boa Vista/);
    assert.doesNotMatch(sent[0].text, /Longe/);
    assert.match(sent[0].text, /R\$\s150,00/);
    assert.match(sent[0].text, /https:\/\/cota\.exemplo\.com\/contas/);
    assert.equal(await t.app.sendBillAlerts(), 0, 'uma vez por dia');

    // Desligar na conta.
    r = await t.req('/conta');
    assert.match(r.text, /Mandar e-mail de manhã quando houver conta atrasada/);
    await t.req('/conta/contas-aviso', { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT bills_email FROM users').get().bills_email, 0);
    clock = new Date('2026-12-16T12:00:00Z');
    assert.equal(await t.app.sendBillAlerts(), 0);
    await t.req('/conta/contas-aviso', { method: 'POST', form: { bills: 'on' } });
    assert.equal(await t.app.sendBillAlerts(), 1);
    // Conta paga sai do aviso.
    t.db.prepare("UPDATE payables SET paid_at = datetime('now')").run();
    clock = new Date('2026-12-17T12:00:00Z');
    assert.equal(await t.app.sendBillAlerts(), 0);
  } finally { await t.close(); }
});

test('contas a vencer: falha no envio libera para tentar de novo; sem e-mail configurado não faz nada', async () => {
  let fail = true;
  const sent = [];
  const t = await startApp({
    plansEnabled: false, now: clockAt('2026-12-15T12:00:00Z'),
    mailTransport: async (m) => { if (fail && /conta/i.test(m.subject)) throw new Error('SMTP fora'); sent.push(m); },
  });
  const quiet = await startApp({ plansEnabled: false, now: clockAt('2026-12-15T12:00:00Z') });
  const errors = console.error;
  console.error = () => {};
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Santa Rita', due_on: '2026-12-15', amount: '100,00' } });
    assert.equal(await t.app.sendBillAlerts(), 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM bill_alerts').get().c, 0);
    fail = false;
    assert.equal(await t.app.sendBillAlerts(), 1);

    await signup(quiet.req);
    await quiet.req('/contas', { method: 'POST', form: { supplier_name: 'Santa Rita', due_on: '2026-12-15', amount: '100,00' } });
    assert.equal(await quiet.app.sendBillAlerts({ force: true }), 0);
    const r = await quiet.req('/conta');
    assert.doesNotMatch(r.text, /Mandar e-mail de manhã/, 'sem e-mail configurado a opção nem aparece');
  } finally { console.error = errors; await t.close(); await quiet.close(); }
});

test('exportar dados inclui o que é novo e nunca as sessões', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    await t.req('/produtos', { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote' } });
    const cafe = t.db.prepare('SELECT id FROM products').get().id;
    await t.req(`/produtos/${cafe}`, { method: 'POST', form: { target: '13,50', sale: '19,90' } });
    await t.req('/faltas', { method: 'POST', form: { name: 'Açúcar 1 kg', qty: '10', unit: 'pacote' } });
    const r = await t.req('/conta/exportar');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.text);
    assert.equal(data.produtos[0].target_cents, 1350);
    assert.equal(data.produtos[0].sale_cents, 1990);
    assert.equal(data.acrescimos_de_venda.padrao_pct, 30);
    assert.equal(data.lista_de_faltas[0].name, 'Açúcar 1 kg');
    assert.ok(Array.isArray(data.problemas_na_entrega));
    assert.ok('address' in data.lojas[0]);
    assert.doesNotMatch(r.text, /user_agent|sessions/);
  } finally { await t.close(); }
});

test('migração 10: um banco da versão 9 abre com tudo o que já existia igual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig10-'));
  const file = path.join(dir, 'v9.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 9; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const store = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sessao-antiga', ?, ?)").run(owner, Date.now() + 86400000);
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty, category) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 24, 'Mercearia')").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id) VALUES (?, 'Antiga', ?)").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    old.prepare("INSERT INTO nfe_imports (account_id, store_id, access_key, number, supplier_name, issued_at, total_cents) VALUES (?, ?, 'k', '1', 'Santa Rita', '2026-12-01 10:00:00', 100)").run(owner, store);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-11', 3000)").run(owner, store);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => {
        for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`);
      });
    }
    // As colunas novas começam vazias ou no padrão.
    assert.deepEqual(db.prepare('SELECT target_cents, sale_cents, sale_updated_at FROM products').get(), { target_cents: null, sale_cents: null, sale_updated_at: null });
    assert.deepEqual(db.prepare('SELECT markup_pct, bills_email FROM users').get(), { markup_pct: 30, bills_email: 1 });
    assert.deepEqual(db.prepare('SELECT order_id, order_checked FROM nfe_imports').get(), { order_id: null, order_checked: 0 });
    assert.deepEqual(db.prepare('SELECT doc, phone, address, hours, delivery_note FROM stores').get(), { doc: '', phone: '', address: '', hours: '', delivery_note: '' });
    assert.equal(db.prepare('SELECT user_agent FROM sessions').get().user_agent, '', 'a sessão antiga continua valendo');
    for (const tbl of ['category_markups', 'shopping_notes', 'supplier_offers', 'delivery_issues', 'bill_alerts']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c, 0, `${tbl} começa vazia`);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
