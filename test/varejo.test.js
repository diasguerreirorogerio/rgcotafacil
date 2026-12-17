'use strict';
// Décima primeira rodada, pelo servidor de verdade: ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, fornecedor x
// fornecedor, produtos sem cotar, previsão de gasto, contatos do fornecedor, marcas não aceitas, juros e multas pagos e tarefas da
// equipe. No fim, a migração 17 num banco da versão anterior (16) e as telas novas num banco que veio da versão do servidor (16).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { itemKey } = require('../src/core/history');

// Depois do cadastro, abre uma tela para a loja ser criada.
const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 17/12/2026, quinta-feira, meio-dia em Brasília.
const NOW = '2026-12-17T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL').get().id;
const store = (t) => t.db.prepare('SELECT id FROM stores').get().id;
const supplierId = (t, name) => t.db.prepare('SELECT id FROM suppliers WHERE name = ?').get(name).id;
const product = (t, name) => t.db.prepare('SELECT * FROM products WHERE name = ?').get(name);
const addProduct = (t, name, unit = 'pacote', extra = {}) => {
  t.db.prepare('INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, ?, ?, ?, 1)').run(owner(t), name, unit, itemKey(name, unit));
  const cols = Object.keys(extra);
  if (cols.length) t.db.prepare(`UPDATE products SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE name = ?`).run(...cols.map((c) => extra[c]), name);
  return product(t, name);
};
const history = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita', supplierId: sid = null, quoteId = null, bought = 1 }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, ?, 'Compra', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(owner(t), store(t), quoteId, itemKey(name, unit), name, unit, qty, sid, supplier, price, bought, at);
};

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('ofertas da loja: anotar, avisar abaixo do custo, cartazes e encerrar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const cafe = addProduct(t, 'Café 500 g', 'pacote', { sale_cents: 2000 });
    const arroz = addProduct(t, 'Arroz 5 kg', 'pacote', { sale_cents: 2800 });
    history(t, { name: 'Café 500 g', qty: 10, price: 1500, at: '2026-12-01 10:00:00' });
    history(t, { name: 'Arroz 5 kg', qty: 10, price: 2400, at: '2026-12-01 10:00:00' });

    let r = await t.req('/ofertas');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>Ofertas da loja/);
    assert.match(r.text, /Nenhuma oferta valendo hoje/);

    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '0', ends_on: '2026-12-20' } });
    assert.equal(r.location, '/ofertas?erro=1');
    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '17,90', starts_on: '2026-12-20', ends_on: '2026-12-18' } });
    assert.equal(r.location, '/ofertas?erro=1', 'fim antes do começo');
    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '17,90', starts_on: '2026-12-17', ends_on: '2027-06-01' } });
    assert.equal(r.location, '/ofertas?erro=1', 'mais de 90 dias');
    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '17,90', starts_on: '2026-12-17', ends_on: '2026-12-18', note: 'leve 3, pague 2' } });
    assert.equal(r.location, '/ofertas?ok=salva');
    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(arroz.id), price: '23,00', starts_on: '2026-12-20', ends_on: '2026-12-27' } });
    assert.equal(r.location, '/ofertas?ok=salva');
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'oferta_criada'").get());

    r = await t.req('/ofertas?ok=salva');
    assert.match(r.text, /Oferta salva\./);
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /−10,5%/);
    assert.match(r.text, /margem 16,2%/);
    assert.match(r.text, /acaba amanhã/);
    assert.match(r.text, /Abaixo do último custo/, 'arroz a 23,00 com custo de 24,00');
    assert.match(r.text, /<h2>Agendadas<\/h2>/);

    r = await t.req('/hoje');
    assert.match(r.text, /Ofertas da loja que acabam hoje ou amanhã/);

    const ids = t.db.prepare('SELECT id FROM store_promos ORDER BY id').all().map((x) => x.id);
    r = await t.req(`/ofertas/cartazes?sel=${ids[0]}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /class="poster"/);
    assert.match(r.text, /De R\$\s?20,00 por/);
    assert.match(r.text, /17<sup>,90<\/sup>/);
    assert.doesNotMatch(r.text, /Arroz 5 kg/, 'só o marcado');
    r = await t.req('/ofertas/cartazes');
    assert.match(r.text, /2 cartazes/);

    r = await t.req(`/ofertas/${ids[1]}/encerrar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ofertas?ok=apagada', 'a agendada é apagada');
    r = await t.req(`/ofertas/${ids[0]}/encerrar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ofertas?ok=encerrada');
    assert.equal(t.db.prepare('SELECT ends_on FROM store_promos WHERE id = ?').get(ids[0]).ends_on, '2026-12-17', 'a que começou hoje acaba hoje');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM store_promos').get().c, 1);
  } finally { await t.close(); }
});

test('caderneta de fiado: cliente, compras, limite, pagamento, lembrete e arquivar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/fiado');
    assert.equal(r.status, 200);
    assert.match(r.text, /Ninguém devendo na caderneta/);
    r = await t.req('/fiado', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/fiado?erro=1');
    r = await t.req('/fiado', { method: 'POST', form: { name: 'Maria Souza', phone: '(11) 98888-7777', limit: '100,00' } });
    const cid = t.db.prepare('SELECT id FROM credit_customers').get().id;
    assert.equal(r.location, `/fiado/${cid}?ok=cliente`);

    r = await t.req(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'compra', amount: '60,00', day: '2026-11-10', note: 'pão e leite' } });
    assert.equal(r.location, `/fiado/${cid}?ok=lancado`);
    r = await t.req(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'compra', amount: '50,00', day: '2026-11-12' } });
    assert.equal(r.location, `/fiado/${cid}?erro=limite`);
    r = await t.req(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'compra', amount: '50,00', day: '2026-11-12', over: '1' } });
    assert.equal(r.location, `/fiado/${cid}?ok=lancado`);
    r = await t.req(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'pagamento', amount: '20,00', day: '2026-12-25' } });
    assert.equal(r.location, `/fiado/${cid}?erro=1`, 'dia no futuro');

    r = await t.req(`/fiado/${cid}`);
    assert.match(r.text, /R\$\s?110,00/);
    assert.match(r.text, /Olá, Maria! Aqui é do Mercadinho São Jorge/);
    assert.match(r.text, /https:\/\/wa\.me\/5511988887777/);
    r = await t.req('/fiado');
    assert.match(r.text, /passou do limite/);
    r = await t.req('/hoje');
    assert.match(r.text, /Clientes do fiado acima do limite/);

    r = await t.req(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'pagamento', amount: '110,00', day: '2026-12-17' } });
    assert.equal(r.location, `/fiado/${cid}?ok=lancado`);
    r = await t.req(`/fiado/${cid}`);
    assert.doesNotMatch(r.text, /Lembrete para o cliente/);
    r = await t.req('/fiado');
    assert.match(r.text, /<h2>Em dia<\/h2>/);

    const e = t.db.prepare("SELECT id FROM credit_entries WHERE kind = 'pagamento'").get().id;
    const b = await teamMember(t, { name: 'Bia', email: 'bia@x.com', role: 'comprador' });
    r = await b(`/fiado/${cid}/lancamentos/${e}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 403, 'quem não anotou e não aprova não apaga');
    r = await t.req(`/fiado/${cid}/lancamentos/${e}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fiado/${cid}?ok=apagado`);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'fiado_apagado'").get());

    r = await t.req(`/fiado/${cid}/dados`, { method: 'POST', form: { name: 'Maria S.', phone: '', limit: '' } });
    assert.equal(r.location, `/fiado/${cid}?ok=salvo`);
    assert.equal(t.db.prepare('SELECT limit_cents FROM credit_customers').get().limit_cents, null);
    r = await t.req(`/fiado/${cid}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/fiado?ok=arquivado');
    r = await t.req('/fiado');
    assert.match(r.text, /Arquivados \(1\)/);
  } finally { await t.close(); }
});

test('tabelas de preço: colar, conferir, guardar, comparar com a última compra e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const cafe = addProduct(t, 'Café 500 g');
    addProduct(t, 'Arroz 5 kg');
    history(t, { name: 'Café 500 g', qty: 10, price: 1600, at: '2026-12-01 10:00:00' });
    const sid = supplierId(t, 'Santa Rita');

    let r = await t.req('/tabelas-preco/previa', { method: 'POST', form: { supplier_id: String(sid), received_on: '2026-12-17', text: 'nada aqui' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Nenhuma linha com produto e preço/);
    r = await t.req('/tabelas-preco/previa', { method: 'POST', form: { supplier_id: String(sid), received_on: '2026-12-18', text: 'Café 15,00' } });
    assert.equal(r.status, 400, 'tabela do futuro');

    r = await t.req('/tabelas-preco/previa', {
      method: 'POST',
      form: { supplier_id: String(sid), received_on: '2026-12-16', valid_until: '2026-12-31', text: 'Café Pilão 500 g 14,90\nArroz 5 kg 24,00\nDetergente 2,50\nsem preço' },
    });
    assert.equal(r.status, 200);
    assert.match(r.text, /Conferir tabela de Santa Rita/);
    assert.match(r.text, /1 linha ficou de fora/);
    assert.match(r.text, new RegExp(`<option value="${cafe.id}" selected>`));
    assert.match(r.text, /pagou R\$\s?16,00/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM price_lists').get().c, 0, 'nada guardado na prévia');

    const arroz = product(t, 'Arroz 5 kg');
    r = await t.req('/tabelas-preco', {
      method: 'POST',
      form: {
        supplier_id: String(sid), received_on: '2026-12-16', valid_until: '2026-12-31', note: '',
        n0: 'Café Pilão 500 g', u0: '', p0: '14,90', m0: String(cafe.id),
        n1: 'Arroz 5 kg', u1: '', p1: '24,00', m1: String(arroz.id), skip1: '1',
        n2: 'Detergente', u2: '', p2: '2,50', m2: '',
      },
    });
    const lid = t.db.prepare('SELECT id FROM price_lists').get().id;
    assert.equal(r.location, `/tabelas-preco/${lid}?ok=salva`);
    const items = t.db.prepare('SELECT name, price_cents, item_key FROM price_list_items ORDER BY id').all();
    assert.deepEqual(items, [{ name: 'Café Pilão 500 g', price_cents: 1490, item_key: cafe.item_key }, { name: 'Detergente', price_cents: 250, item_key: null }]);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'tabela_preco'").get());

    r = await t.req(`/tabelas-preco/${lid}`);
    assert.match(r.text, /Tabela de Santa Rita/);
    assert.match(r.text, /não ligado/);
    r = await t.req('/tabelas-preco');
    assert.match(r.text, /1 produto está mais barato numa tabela/);
    assert.match(r.text, /-6,9%/);

    r = await t.req(`/tabelas-preco/${lid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/tabelas-preco?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM price_list_items').get().c, 0);
  } finally { await t.close(); }
});

test('fornecedor x fornecedor e produtos sem cotar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const { quoteId } = await quoteWithAnswers(t, t.req, {
      items: [['Café 500 g', '10', 'pacote'], ['Arroz 5 kg', '5', 'pacote']],
      answers: [{ supplier: 'Santa Rita', prices: ['15,00', '23,00'] }, { supplier: 'Boa Vista', prices: ['14,00', '24,00'] }],
    });
    const a = supplierId(t, 'Santa Rita');
    const b = supplierId(t, 'Boa Vista');
    for (const [name, sid, sname, price] of [['Café 500 g', a, 'Santa Rita', 1500], ['Café 500 g', b, 'Boa Vista', 1400], ['Arroz 5 kg', a, 'Santa Rita', 2300], ['Arroz 5 kg', b, 'Boa Vista', 2400]]) {
      history(t, { name, qty: name.startsWith('Café') ? 10 : 5, price, at: '2026-12-10 10:00:00', supplier: sname, supplierId: sid, quoteId, bought: 0 });
    }
    let r = await t.req(`/fornecedor-x-fornecedor?a=${a}&b=${b}&meses=3`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Santa Rita mais barato<\/span><b class="big">1</);
    assert.match(r.text, /Boa Vista mais barato<\/span><b class="big">1</);
    assert.match(r.text, /Comprando tudo isso de <b>Santa Rita<\/b> sairia R\$\s?265,00; de <b>Boa Vista<\/b>, R\$\s?260,00/);
    r = await t.req(`/fornecedor-x-fornecedor?a=${a}&b=${a}`);
    assert.match(r.text, /Escolha dois fornecedores diferentes/);

    // Leite: comprado por pedido direto, nunca cotado.
    addProduct(t, 'Leite 1 l', 'caixa');
    history(t, { name: 'Leite 1 l', unit: 'caixa', qty: 12, price: 500, at: '2026-11-20 10:00:00', supplier: 'Boa Vista', supplierId: b });
    r = await t.req('/sem-cotar');
    assert.equal(r.status, 200);
    assert.match(r.text, /Leite 1 l/);
    assert.match(r.text, /nunca/);
    assert.doesNotMatch(r.text, /<b>Café 500 g<\/b>/, 'café cotado na semana passada');
    const leite = product(t, 'Leite 1 l');
    r = await t.req('/sem-cotar/cotacao', { method: 'POST', form: {} });
    assert.equal(r.location, '/sem-cotar?erro=1');
    r = await t.req('/sem-cotar/cotacao', { method: 'POST', form: { sel: String(leite.id) } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const q = Number(r.location.split('/').pop());
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(q).title, 'Cotar de novo');
    assert.deepEqual(t.db.prepare('SELECT name FROM items WHERE quote_id = ?').all(q).map((x) => x.name), ['Leite 1 l']);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(q).c, 0, 'nenhum fornecedor chamado');
  } finally { await t.close(); }
});

test('previsão de gasto: por categoria, com orçamento, e a planilha', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    addProduct(t, 'Café 500 g', 'pacote', { category: 'Mercearia' });
    history(t, { name: 'Café 500 g', qty: 30, price: 1000, at: '2026-11-17 10:00:00' });
    history(t, { name: 'Café 500 g', qty: 30, price: 1200, at: '2026-12-17 10:00:00' });
    t.db.prepare("INSERT INTO budgets (account_id, category, amount_cents) VALUES (?, 'Mercearia', 30000)").run(owner(t));
    let r = await t.req('/previsao-gasto');
    assert.equal(r.status, 200);
    assert.match(r.text, /Previsão para 30 dias<\/span><b class="big">R\$\s?360,00/);
    assert.match(r.text, /orçamento R\$\s?300,00/);
    r = await t.req('/previsao-gasto?dias=15');
    assert.match(r.text, /R\$\s?180,00/);
    assert.match(r.text, /orçamento R\$\s?150,00 \(proporcional a 15 dias\)/);
    r = await t.req('/previsao-gasto.csv');
    assert.equal(r.status, 200);
    assert.match(r.text, /Mercearia;Café 500 g;pacote;7;30;12,00;360,00/);
  } finally { await t.close(); }
});

test('contatos e tarefas na ficha do fornecedor, e a lista de contatos', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = supplierId(t, 'Santa Rita');
    let r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /<h2>Contatos<\/h2>/);
    assert.match(r.text, /Nenhum contato anotado/);
    r = await t.req(`/fornecedores/${sid}/contatos`, { method: 'POST', form: { name: 'João', email: 'não é e-mail' } });
    assert.equal(r.location, `/fornecedores/${sid}?erro=contato#contatos`);
    r = await t.req(`/fornecedores/${sid}/contatos`, { method: 'POST', form: { name: 'João', role: 'Financeiro', phone: '(11) 3333-4444', email: 'joao@santarita.com', note: 'boletos' } });
    assert.equal(r.location, `/fornecedores/${sid}#contatos`);
    r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /João/);
    assert.match(r.text, /Financeiro/);
    r = await t.req('/contatos-fornecedores?q=financeiro');
    assert.match(r.text, /joao@santarita\.com/);
    r = await t.req('/contatos-fornecedores?q=zzz');
    assert.match(r.text, /Nenhum contato com essa busca/);

    r = await t.req('/tarefas', { method: 'POST', form: { title: 'Cobrar a troca do lote', supplier_id: String(sid), volta: 'ficha', due_on: '2026-12-17' } });
    assert.equal(r.location, `/fornecedores/${sid}#tarefas`);
    r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /Cobrar a troca do lote/);
    const tid = t.db.prepare('SELECT id FROM team_tasks').get().id;
    r = await t.req(`/tarefas/${tid}/feita`, { method: 'POST', form: { volta: 'ficha' } });
    assert.equal(r.location, `/fornecedores/${sid}#tarefas`);
    assert.ok(t.db.prepare('SELECT done_at FROM team_tasks').get().done_at);

    const cid = t.db.prepare('SELECT id FROM supplier_contacts').get().id;
    r = await t.req(`/fornecedores/${sid}/contatos/${cid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fornecedores/${sid}#contatos`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_contacts').get().c, 0);
  } finally { await t.close(); }
});

test('marcas não aceitas: salvar, aviso no link do fornecedor e cartão na comparação', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const { qPath, quoteId, ids } = await quoteWithAnswers(t, t.req, {
      items: [['Café 500 g', '10', 'pacote']],
      answers: [{ supplier: 'Santa Rita', prices: ['15,00'] }, { supplier: 'Boa Vista', prices: ['14,00'] }],
    });
    const cafe = product(t, 'Café 500 g');
    let r = await t.req('/produtos/marcas');
    assert.equal(r.status, 200);
    r = await t.req('/produtos/marcas', { method: 'POST', form: { [`marcas[p${cafe.id}]`]: 'Pilão, pilao, Melitta' } });
    assert.equal(r.location, '/produtos/marcas?ok=1&n=1');
    assert.equal(product(t, 'Café 500 g').rejected_brands, 'Pilão, Melitta');
    r = await t.req('/produtos/marcas?ok=1&n=1');
    assert.match(r.text, /Marcas salvas \(1 mudança\)/);

    const tok = t.db.prepare(`SELECT i.token FROM invites i JOIN suppliers s ON s.id = i.supplier_id WHERE i.quote_id = ? AND s.name = 'Boa Vista'`).get(quoteId).token;
    r = await t.req(`/c/${tok}`, { auth: false });
    assert.match(r.text, /A loja não aceita: Pilão, Melitta/);
    r = await t.req(`/c/${tok}`, { method: 'POST', auth: false, form: { delivery: '1 dia', payment: 'Pix', [`price[i${ids[0]}]`]: '14,00', [`obs[i${ids[0]}]`]: 'Café Pilão tradicional' } });
    r = await t.req(`${qPath}/comparacao`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Marca que a loja não aceita/);
    assert.match(r.text, /Boa Vista cotou R\$\s?14,00 com “Café Pilão tradicional”/);
  } finally { await t.close(); }
});

test('juros e multas: anotar na conta paga atrasada, tirar e o relatório', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const ins = t.db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents, paid_at, paid_on)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const late = ins.run(owner(t), store(t), 'Santa Rita', '2026-12-01', 10000, '2026-12-11 13:00:00', '2026-12-11').lastInsertRowid;
    ins.run(owner(t), store(t), 'Boa Vista', '2026-12-10', 5000, '2026-12-09 13:00:00', '2026-12-09').lastInsertRowid;
    const open = ins.run(owner(t), store(t), 'Boa Vista', '2026-12-20', 5000, null, null).lastInsertRowid;

    let r = await t.req('/contas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Paga 10 dias atrasada: anotar juros e multa/);
    r = await t.req(`/contas/${open}/juros`, { method: 'POST', form: { fee: '3,00' } });
    assert.equal(r.location, `/contas?erro=juros#conta-${open}`, 'conta em aberto');
    r = await t.req(`/contas/${late}/juros`, { method: 'POST', form: { fee: '3,00' } });
    assert.equal(r.location, `/contas?ok=juros#conta-${late}`);
    assert.equal(t.db.prepare('SELECT late_fee_cents FROM payables WHERE id = ?').get(late).late_fee_cents, 300);
    r = await t.req('/contas?ok=juros');
    assert.match(r.text, /Juros e multa anotados na conta\./);
    assert.match(r.text, /com <b>R\$\s?3,00<\/b> de juros e multa\s+\(3% da conta, 9% ao mês\)/);

    r = await t.req('/contas/juros');
    assert.equal(r.status, 200);
    assert.match(r.text, /Juros e multas<\/span><b class="big up">R\$\s?3,00/);
    assert.match(r.text, /Santa Rita/);
    assert.match(r.text, /10 dias/);
    assert.doesNotMatch(r.text, /Boa Vista/, 'a conta paga em dia e a em aberto ficam de fora');

    r = await t.req(`/contas/${late}/juros`, { method: 'POST', form: { fee: '' } });
    assert.equal(r.location, `/contas?ok=juros_tirados#conta-${late}`);
    assert.equal(t.db.prepare('SELECT late_fee_cents FROM payables WHERE id = ?').get(late).late_fee_cents, null);
  } finally { await t.close(); }
});

test('tarefas da equipe: anotar para alguém, Hoje, minhas, concluir e quem apaga', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const b = await teamMember(t, { name: 'Bia', email: 'bia@x.com', role: 'comprador' });
    const bia = t.db.prepare("SELECT id FROM users WHERE name = 'Bia'").get().id;
    let r = await t.req('/tarefas', { method: 'POST', form: { title: '' } });
    assert.equal(r.location, '/tarefas?erro=1');
    r = await t.req('/tarefas', { method: 'POST', form: { title: 'Velha', due_on: '2026-12-10' } });
    assert.equal(r.location, '/tarefas?erro=1', 'data antes de hoje');
    r = await t.req('/tarefas', { method: 'POST', form: { title: 'Conferir a entrega do leite', assignee_id: String(bia), due_on: '2026-12-17' } });
    assert.equal(r.location, '/tarefas?ok=salva');
    r = await t.req('/tarefas', { method: 'POST', form: { title: 'Ligar para o vendedor', due_on: '2026-12-20' } });
    assert.equal(r.location, '/tarefas?ok=salva');
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'tarefa_criada'").get());

    r = await t.req('/tarefas');
    assert.match(r.text, /<h2>Para hoje<\/h2>/);
    assert.match(r.text, /para Bia/);
    assert.match(r.text, /<h2>Próximas<\/h2>/);
    r = await b('/hoje');
    assert.match(r.text, /Tarefas suas ou da equipe atrasadas ou para hoje/);
    r = await t.req('/tarefas?minhas=1');
    assert.doesNotMatch(r.text, /Conferir a entrega do leite/, 'é da Bia');
    assert.match(r.text, /Ligar para o vendedor/);

    const tid = t.db.prepare("SELECT id FROM team_tasks WHERE title LIKE 'Conferir%'").get().id;
    r = await b(`/tarefas/${tid}/feita`, { method: 'POST', form: {} });
    assert.equal(r.location, '/tarefas?ok=feita');
    assert.equal(t.db.prepare('SELECT done_by FROM team_tasks WHERE id = ?').get(tid).done_by, 'Bia');
    r = await b(`/tarefas/${tid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 403, 'a Bia não anotou');
    r = await t.req(`/tarefas/${tid}/feita`, { method: 'POST', form: {} });
    assert.equal(r.location, '/tarefas?ok=reaberta');
    r = await t.req(`/tarefas/${tid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/tarefas?ok=apagada');
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    await t.req('/fiado', { method: 'POST', form: { name: 'Maria' } });
    await t.req('/tarefas', { method: 'POST', form: { title: 'Segredo' } });
    const sid = supplierId(t, 'Santa Rita');
    await t.req(`/fornecedores/${sid}/contatos`, { method: 'POST', form: { name: 'João' } });
    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    const cid = t.db.prepare('SELECT id FROM credit_customers').get().id;
    const tid = t.db.prepare('SELECT id FROM team_tasks').get().id;
    const ccid = t.db.prepare('SELECT id FROM supplier_contacts').get().id;
    let r = await other(`/fiado/${cid}`);
    assert.equal(r.status, 404);
    r = await other(`/fiado/${cid}/lancar`, { method: 'POST', form: { kind: 'compra', amount: '10,00' } });
    assert.equal(r.status, 404);
    r = await other(`/tarefas/${tid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await other(`/fornecedores/${sid}/contatos/${ccid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await other('/tarefas');
    assert.doesNotMatch(r.text, /Segredo/);
    r = await other('/contatos-fornecedores');
    assert.doesNotMatch(r.text, /João/);
  } finally { await t.close(); }
});

test('exportar os dados traz o que é da décima primeira rodada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fiado', { method: 'POST', form: { name: 'Maria' } });
    await t.req('/tarefas', { method: 'POST', form: { title: 'Ligar' } });
    const r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.fiado_clientes[0].name, 'Maria');
    assert.equal(data.tarefas[0].title, 'Ligar');
    for (const k of ['ofertas_da_loja', 'fiado_lancamentos', 'tabelas_de_preco', 'contatos_de_fornecedores', 'marcas_nao_aceitas', 'juros_e_multas']) {
      assert.deepEqual(data[k], [], k);
    }
  } finally { await t.close(); }
});

const buildAt = (file, version) => {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  for (let v = 0; v < version; v++) {
    const m = MIGRATIONS[v];
    if (typeof m === 'function') m(db); else db.exec(m);
    db.pragma(`user_version = ${v + 1}`);
  }
  return db;
};

test('migração 17: um banco da versão 16 passa para a 17 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig17-'));
  const file = path.join(dir, 'v16.db');
  try {
    const old = buildAt(file, 16);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(acc);
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, 'Café', 'pacote', 'cafe|pacote', 1)").run(acc);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2027-01-10', 5000)").run(acc, st);
    old.prepare("INSERT INTO customer_orders (account_id, store_id, customer, name, qty, unit) VALUES (?, ?, 'Maria', 'Bolo', 1, 'unidade')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 17);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.equal(db.prepare('SELECT rejected_brands FROM products').get().rejected_brands, '');
    assert.equal(db.prepare('SELECT late_fee_cents FROM payables').get().late_fee_cents, null);
    for (const n of ['store_promos', 'credit_customers', 'credit_entries', 'price_lists', 'price_list_items', 'supplier_contacts', 'team_tasks']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (16) funciona nas telas da décima primeira rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig17b-'));
  const file = path.join(dir, 'v16.db');
  try {
    buildAt(file, 16).close();
    const { createApp } = require('../src/app');
    const db = openDb(file);
    const app = createApp(db, { plansEnabled: false, now: clockAt(NOW) });
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      let cookie = '';
      const go = async (p, form) => {
        const res = await fetch(base + p, {
          method: form ? 'POST' : 'GET', redirect: 'manual',
          headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
          body: form ? new URLSearchParams(form).toString() : undefined,
        });
        const set = res.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        return { status: res.status, location: res.headers.get('location'), text: await res.text() };
      };
      await go('/cadastro', { name: 'Ana', shop_name: 'Mercadinho', email: 'ana@x.com', password: 'senha-forte-1' });
      await go('/fornecedores', { name: 'Santa Rita', phone: '' });
      const sid = db.prepare('SELECT id FROM suppliers').get().id;
      let r = await go('/fiado', { name: 'Maria' });
      assert.match(r.location, /^\/fiado\/\d+\?ok=cliente$/);
      r = await go('/tarefas', { title: 'Ligar', supplier_id: String(sid) });
      assert.equal(r.location, '/tarefas?ok=salva');
      for (const p of ['/ofertas', '/ofertas/cartazes', '/fiado', '/tabelas-preco', '/fornecedor-x-fornecedor', '/sem-cotar', '/previsao-gasto', '/previsao-gasto.csv',
        '/contatos-fornecedores', '/produtos/marcas', '/contas/juros', '/tarefas', `/fornecedores/${sid}`, '/hoje', '/contas', '/conta', '/produtos', '/fornecedores', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
