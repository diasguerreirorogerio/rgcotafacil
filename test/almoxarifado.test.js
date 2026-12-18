'use strict';
// Décima quarta rodada, pelo servidor de verdade: despesas do caixa, rebaixa por vencimento, endereço dos produtos, cestas e
// kits, contas repetidas, fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato e fornecedores parados.
// No fim, a migração 20 num banco da versão anterior (19) e as telas novas num banco que veio da versão do servidor (19).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { itemKey } = require('../src/core/history');

const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 18/12/2026, sexta-feira, meio-dia em Brasília.
const NOW = '2026-12-18T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id').get().id;
const store = (t) => t.db.prepare('SELECT id FROM stores ORDER BY id').get().id;
const product = (t, name) => t.db.prepare('SELECT * FROM products WHERE name = ?').get(name);
const addProduct = (t, name, unit = 'pacote', extra = {}) => {
  t.db.prepare('INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, ?, ?, ?, 1)').run(owner(t), name, unit, itemKey(name, unit));
  const cols = Object.keys(extra);
  if (cols.length) t.db.prepare(`UPDATE products SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE name = ?`).run(...cols.map((c) => extra[c]), name);
  return product(t, name);
};
const history = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita', supplierId = null }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, NULL, 'Compra', ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(owner(t), store(t), itemKey(name, unit), name, unit, qty, supplierId, supplier, price, at);
};
const addSupplier = (t, name, phone = '') => t.db.prepare('INSERT INTO suppliers (user_id, name, phone) VALUES (?, ?, ?)').run(owner(t), name, phone).lastInsertRowid;
const addPayable = (t, { name, amount, due, boleto = '', paid = null, orderId = null, description = '' }) => t.db.prepare(`INSERT INTO payables
  (account_id, store_id, order_id, supplier_name, description, due_on, amount_cents, boleto, paid_at, paid_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(owner(t), store(t), orderId, name, description, due, amount, boleto, paid ? `${paid} 12:00:00` : null, paid).lastInsertRowid;
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);

test('despesas do caixa: anotar, conferir os erros, resumo do mês e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/despesas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma despesa anotada neste mês/);
    for (const form of [{ description: '', amount: '10' }, { description: 'Gelo', amount: '0' }, { description: 'Gelo', amount: '10', spent_on: '2026-12-19' }]) {
      r = await t.req('/despesas', { method: 'POST', form });
      assert.equal(r.location, '/despesas?erro=1');
    }
    r = await t.req('/despesas', { method: 'POST', form: { description: 'Gelo para o freezer', amount: '30,00', category: 'Gelo e gás', method: 'dinheiro' } });
    assert.equal(r.location, '/despesas?ok=salva');
    await t.req('/despesas', { method: 'POST', form: { description: 'Detergente', amount: '12,50', category: 'Limpeza', method: 'pix', spent_on: '2026-12-02' } });
    await t.req('/despesas', { method: 'POST', form: { description: 'Gás', amount: '110', category: 'Inventada', method: 'cheque', spent_on: '2026-11-20' } });
    const gas = t.db.prepare("SELECT * FROM cash_expenses WHERE description = 'Gás'").get();
    assert.equal(gas.category, 'Outros');
    assert.equal(gas.method, 'dinheiro');
    assert.equal(gas.store_id, store(t));
    assert.ok(did(t, 'despesa_anotada'));
    r = await t.req('/despesas');
    assert.match(r.text, /Este mês: R\$\s42,50/);
    assert.match(r.text, /média dos meses anteriores é R\$\s55,00/);
    assert.match(r.text, /Saíram R\$\s30,00 em dinheiro do caixa/);
    assert.match(r.text, /Gelo para o freezer/);
    assert.doesNotMatch(r.text, /<b>Gás<\/b>/, 'a lista mostra só o mês atual');
    const eid = t.db.prepare("SELECT id FROM cash_expenses WHERE description = 'Detergente'").get().id;
    r = await t.req(`/despesas/${eid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/despesas?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cash_expenses').get().c, 2);
  } finally { await t.close(); }
});

test('rebaixa por vencimento: preço sugerido, oferta até o vencimento e aviso no Hoje', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/rebaixa');
    assert.match(r.text, /Nenhum lote vence nos próximos 15 dias/);
    const iog = addProduct(t, 'Iogurte', 'fardo', { sale_cents: 500, pack_qty: 6 });
    addProduct(t, 'Queijo', 'kg');
    history(t, { name: 'Iogurte', unit: 'fardo', qty: 1, price: 1800, at: '2026-12-01 10:00:00' });
    const lot = (name, unit, qty, exp, pid) => t.db.prepare(`INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(owner(t), store(t), pid, itemKey(name, unit), name, unit, qty, exp).lastInsertRowid;
    const l1 = lot('Iogurte', 'fardo', 2, '2026-12-21', iog.id);
    lot('Queijo', 'kg', 1, '2026-12-25', product(t, 'Queijo').id);
    lot('Iogurte', 'fardo', 1, '2027-03-01', iog.id);
    r = await t.req('/rebaixa');
    assert.match(r.text, /2 lotes vencem em até 15 dias/);
    assert.match(r.text, /em 3 dias/);
    assert.match(r.text, /<b>R\$\s3,50<\/b> <span class="mute small">−30%<\/span>/);
    assert.match(r.text, /vendendo tudo: R\$\s42,00/);
    assert.match(r.text, /sem preço de venda/);
    r = await t.req('/hoje');
    assert.match(r.text, /Produtos para rebaixar: vencem em até 5 dias/);

    r = await t.req('/rebaixa/oferta', { method: 'POST', form: { lot_id: String(l1), price: '6,00' } });
    assert.equal(r.location, '/rebaixa?erro=1', 'oferta maior que o preço');
    r = await t.req('/rebaixa/oferta', { method: 'POST', form: { lot_id: String(l1), price: '3,50' } });
    assert.equal(r.location, '/rebaixa?ok=oferta');
    const promo = t.db.prepare('SELECT * FROM store_promos').get();
    assert.equal(promo.product_id, iog.id);
    assert.equal(promo.promo_cents, 350);
    assert.equal(promo.starts_on, '2026-12-18');
    assert.equal(promo.ends_on, '2026-12-21');
    assert.ok(did(t, 'rebaixa_oferta'));
    r = await t.req('/rebaixa');
    assert.match(r.text, /em oferta/);
  } finally { await t.close(); }
});

test('endereço dos produtos: salvar em lista, filtrar e imprimir o roteiro na ordem', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = addProduct(t, 'Arroz', 'pacote', { category: 'Mercearia' });
    const s = addProduct(t, 'Sabão', 'caixa', { category: 'Limpeza' });
    const l = addProduct(t, 'Leite', 'caixa', { category: 'Mercearia' });
    let r = await t.req('/produtos/enderecos');
    assert.match(r.text, /0 de 3 produtos têm endereço/);
    r = await t.req('/produtos/enderecos', { method: 'POST', form: { [`loc[p${a.id}]`]: 'Corredor 2', [`loc[p${s.id}]`]: 'Corredor 10', [`loc[p${l.id}]`]: '', 'loc[p99999]': 'X' } });
    assert.equal(r.location, '/produtos/enderecos?ok=salvo&n=2');
    assert.equal(product(t, 'Arroz').location, 'Corredor 2');
    assert.ok(did(t, 'enderecos_salvos'));
    r = await t.req('/produtos/enderecos?ok=salvo&n=2');
    assert.match(r.text, /2 endereços salvos/);
    r = await t.req('/produtos/enderecos?categoria=Mercearia');
    assert.doesNotMatch(r.text, /Sabão/);
    r = await t.req('/produtos/enderecos?imprimir=1');
    assert.equal(r.status, 200);
    const order = ['Corredor 2', 'Corredor 10', 'Sem endereço'].map((x) => r.text.indexOf(`<h2>${x}</h2>`));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'corredor 2 antes do 10, sem endereço no fim');
  } finally { await t.close(); }
});

test('cestas: criar, pôr produtos, preço, montar várias e virar cotação sem fornecedor', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const arroz = addProduct(t, 'Arroz', 'pacote', { sale_cents: 2500 });
    const oleo = addProduct(t, 'Óleo', 'caixa', { pack_qty: 20, sale_cents: 800 });
    history(t, { name: 'Arroz', qty: 10, price: 2000, at: '2026-12-01 10:00:00' });
    history(t, { name: 'Óleo', unit: 'caixa', qty: 1, price: 12000, at: '2026-12-01 10:00:00' });
    let r = await t.req('/kits', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/kits?erro=1');
    r = await t.req('/kits', { method: 'POST', form: { name: 'Cesta básica' } });
    assert.match(r.location, /^\/kits\/\d+\?ok=criada$/);
    const kid = Number(r.location.split('/')[2].split('?')[0]);
    r = await t.req(`/kits/${kid}/itens`, { method: 'POST', form: { product_id: String(arroz.id), qty: '0' } });
    assert.equal(r.location, `/kits/${kid}?erro=item`);
    await t.req(`/kits/${kid}/itens`, { method: 'POST', form: { product_id: String(arroz.id), qty: '1' } });
    await t.req(`/kits/${kid}/itens`, { method: 'POST', form: { product_id: String(arroz.id), qty: '2' } });
    await t.req(`/kits/${kid}/itens`, { method: 'POST', form: { product_id: String(oleo.id), qty: '3' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM kit_items').get().c, 2, 'pôr de novo troca a quantidade');
    r = await t.req(`/kits/${kid}`);
    assert.match(r.text, /<td data-l="Custo"><b>R\$\s58,00<\/b>/);
    assert.match(r.text, /acréscimo de 30%, o preço sugerido é <b>R\$\s75,40<\/b>/);
    assert.doesNotMatch(r.text, /o cliente economiza/, 'avulso sai por R$ 74,00, menos que o sugerido');
    r = await t.req(`/kits/${kid}/preco`, { method: 'POST', form: { markup: '20', sale: '' } });
    assert.equal(r.location, `/kits/${kid}?ok=preco`);
    r = await t.req(`/kits/${kid}/preco`, { method: 'POST', form: { markup: '2000', sale: '' } });
    assert.equal(r.location, `/kits/${kid}?erro=preco`);
    r = await t.req(`/kits/${kid}/preco`, { method: 'POST', form: { markup: '20', sale: '50,00' } });
    r = await t.req(`/kits/${kid}`);
    assert.match(r.text, /O preço está abaixo do custo da cesta/);
    r = await t.req('/kits');
    assert.match(r.text, /abaixo do custo/);
    r = await t.req(`/kits/${kid}?cestas=10`);
    assert.match(r.text, /<b>Arroz<\/b><\/td><td data-l="Precisa">20 pacote<\/td><td data-l="Comprar"><b>20 pacote<\/b>/);
    assert.match(r.text, /<b>Óleo<\/b><\/td><td data-l="Precisa">1,5 caixa<\/td><td data-l="Comprar"><b>2 caixa<\/b>/);
    r = await t.req(`/kits/${kid}/cotacao`, { method: 'POST', form: { cestas: '0' } });
    assert.equal(r.location, `/kits/${kid}?erro=cestas`);
    r = await t.req(`/kits/${kid}/cotacao`, { method: 'POST', form: { cestas: '10' } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const qid = Number(r.location.split('/').pop());
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(qid).title, '10 Cesta básica');
    assert.deepEqual(t.db.prepare('SELECT name, qty FROM items WHERE quote_id = ? ORDER BY name').all(qid).map((x) => ({ ...x })), [{ name: 'Arroz', qty: 20 }, { name: 'Óleo', qty: 2 }]);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(qid).c, 0, 'nenhum fornecedor chamado');
    const iid = t.db.prepare('SELECT id FROM kit_items WHERE product_id = ?').get(oleo.id).id;
    r = await t.req(`/kits/${kid}/itens/${iid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/kits/${kid}?ok=item_tirado`);
    r = await t.req(`/kits/${kid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/kits?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM kit_items').get().c, 0, 'itens vão junto');
  } finally { await t.close(); }
});

test('contas repetidas: mostra o par, marca que não é e apaga a que sobra', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/contas/repetidas');
    assert.match(r.text, /Nenhuma conta em aberto parece repetida/);
    const a = addPayable(t, { name: 'Laticínios Bom', amount: 5000, due: '2026-12-22' });
    const b = addPayable(t, { name: 'laticinios bom', amount: 5000, due: '2026-12-26' });
    const c = addPayable(t, { name: 'Gráfica', amount: 9000, due: '2026-12-20', boleto: '23790123456000000000000000000000100000000010000' });
    const d = addPayable(t, { name: 'Gráfica Silva', amount: 9100, due: '2027-01-20', boleto: '23790.12345 60000.000000 00000.000000 1 00000000010000' });
    r = await t.req('/contas/repetidas');
    assert.match(r.text, /mesmo boleto/);
    assert.match(r.text, /mesmo fornecedor e valor/);
    r = await t.req('/hoje');
    assert.match(r.text, /Contas em aberto que parecem lançadas duas vezes/);
    r = await t.req('/contas/repetidas/nao', { method: 'POST', form: { a: String(b), b: String(a) } });
    assert.equal(r.location, '/contas/repetidas?ok=nao');
    assert.deepEqual({ ...t.db.prepare('SELECT first_id, second_id FROM payable_not_duplicates').get() }, { first_id: a, second_id: b });
    r = await t.req('/contas/repetidas');
    assert.doesNotMatch(r.text, /mesmo fornecedor e valor/);
    r = await t.req(`/contas/repetidas/${d}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/contas/repetidas?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables WHERE id IN (?, ?)').get(c, d).c, 1);
    assert.ok(did(t, 'conta_apagada'));
  } finally { await t.close(); }
});

test('fornecedor suspenso: suspender com motivo, aviso na cotação, lista e tirar a suspensão', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const { qPath } = await quoteWithAnswers(t, t.req, { items: [['Arroz', 1, 'pacote']], answers: [{ supplier: 'Atacado Sul', prices: ['20,00'] }] });
    const sid = t.db.prepare("SELECT id FROM suppliers WHERE name = 'Atacado Sul'").get().id;
    let r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /id="suspensao"/);
    r = await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { reason: '' } });
    assert.equal(r.location, `/fornecedores/${sid}?erro=suspender#suspensao`);
    r = await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { reason: 'Atrasou', until: '2026-12-10' } });
    assert.equal(r.location, `/fornecedores/${sid}?erro=suspender#suspensao`, 'até antes de hoje');
    r = await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { reason: 'Entregou fora do prazo três vezes', until: '2027-01-15' } });
    assert.equal(r.location, `/fornecedores/${sid}?ok=suspensao#suspensao`);
    assert.ok(did(t, 'fornecedor_suspenso'));
    r = await t.req(`/fornecedores/${sid}?ok=suspensao`);
    assert.match(r.text, /Suspensão salva/);
    assert.match(r.text, /desde 18\/12\/2026, até 15\/01\/2027/);
    r = await t.req(qPath);
    assert.match(r.text, /fornecedor suspenso/);
    assert.match(r.text, /Anotar resposta|Corrigir resposta/, 'os botões que já existiam continuam');
    r = await t.req('/fornecedores-suspensos');
    assert.match(r.text, /Atacado Sul/);
    assert.match(r.text, /Entregou fora do prazo três vezes/);
    r = await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { voltar: '1' } });
    assert.equal(t.db.prepare('SELECT suspended_on FROM suppliers WHERE id = ?').get(sid).suspended_on, null);
    r = await t.req(qPath);
    assert.doesNotMatch(r.text, /fornecedor suspenso/);
    r = await t.req('/fornecedores-suspensos');
    assert.match(r.text, /Nenhum fornecedor suspenso/);
  } finally { await t.close(); }
});

test('contagem rotativa: última contagem por categoria, atrasadas no Hoje e o prazo', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = addProduct(t, 'Cerveja', 'fardo', { category: 'Bebidas' });
    const b = addProduct(t, 'Detergente', 'caixa', { category: 'Limpeza' });
    addProduct(t, 'Presunto', 'kg', { category: 'Frios' });
    const count = (at, pid, name) => {
      const cid = t.db.prepare('INSERT INTO stock_counts (account_id, store_id, created_at) VALUES (?, ?, ?)').run(owner(t), store(t), at).lastInsertRowid;
      t.db.prepare("INSERT INTO stock_count_lines (count_id, product_id, name, unit, counted_qty) VALUES (?, ?, ?, 'un', 1)").run(cid, pid, name);
    };
    count('2026-12-10 13:00:00', a.id, 'Cerveja');
    count('2026-10-01 13:00:00', b.id, 'Detergente');
    let r = await t.req('/contagem-rotativa');
    assert.equal(r.status, 200);
    assert.match(r.text, /2 categorias precisam de contagem/);
    assert.match(r.text, /nunca contada/);
    assert.match(r.text, /atrasada/);
    assert.match(r.text, /href="\/contagem\?categoria=Limpeza"/);
    assert.ok(r.text.indexOf('<b>Frios</b>') < r.text.indexOf('<b>Limpeza</b>') && r.text.indexOf('<b>Limpeza</b>') < r.text.indexOf('<b>Bebidas</b>'));
    r = await t.req('/hoje');
    assert.match(r.text, /Categorias com a contagem atrasada/);
    r = await t.req('/contagem?categoria=Limpeza');
    assert.equal(r.status, 200);
    r = await t.req('/contagem-rotativa/prazo', { method: 'POST', form: { every: '90' } });
    assert.equal(r.location, '/contagem-rotativa?ok=prazo');
    r = await t.req('/contagem-rotativa/prazo', { method: 'POST', form: { every: '400' } });
    assert.equal(t.db.prepare('SELECT count_every_days FROM users WHERE id = ?').get(owner(t)).count_every_days, 90);
    r = await t.req('/contagem-rotativa');
    assert.match(r.text, /1 categoria precisa de contagem/, 'com 90 dias, Limpeza (há 78 dias) fica em dia');
  } finally { await t.close(); }
});

test('desconto por quantidade: pelo produto, pela conta e os erros', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const cafe = addProduct(t, 'Café', 'fardo', { stock_qty: 2 });
    history(t, { name: 'Café', unit: 'fardo', qty: 7, price: 1000, at: '2026-11-04 10:00:00' });
    history(t, { name: 'Café', unit: 'fardo', qty: 7, price: 1000, at: '2026-11-11 10:00:00' });
    history(t, { name: 'Café', unit: 'fardo', qty: 7, price: 1000, at: '2026-11-18 10:00:00' });
    let r = await t.req('/desconto-quantidade');
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /<h2>(Não )?[Vv]ale a pena|class="error"/);
    r = await t.req(`/desconto-quantidade?produto=${cafe.id}`);
    assert.match(r.text, /Último preço pago: R\$\s10,00 por fardo/);
    assert.match(r.text, /Consumo: 7 fardo por semana/);
    assert.match(r.text, /name="normal"[^>]*value="10,00"/);
    r = await t.req(`/desconto-quantidade?produto=${cafe.id}&oferta=9,00&qtd=70&taxa=2&estoque=0&consumo=7`);
    assert.match(r.text, /<h2>Vale a pena<\/h2>/);
    assert.match(r.text, /Economia no preço: <b>R\$\s70,00<\/b> \(10%\)/);
    assert.match(r.text, /custa <b>R\$\s14,70<\/b>/);
    r = await t.req('/desconto-quantidade?normal=10&oferta=9&qtd=70&estoque=10&consumo=7&validade=30');
    assert.match(r.text, /<h2>Não vale a pena<\/h2>/);
    assert.match(r.text, /50 fardo|50 unidade/);
    r = await t.req('/desconto-quantidade?normal=10&oferta=11&qtd=5');
    assert.match(r.text, /precisa ser menor que o preço de sempre/);
    r = await t.req('/desconto-quantidade?normal=10&oferta=9&qtd=5&taxa=abc');
    assert.match(r.text, /A taxa do dinheiro é uma porcentagem/);
    r = await t.req('/desconto-quantidade?normal=10&oferta=9&qtd=5&validade=-3');
    assert.match(r.text, /A validade é um número de dias/);
  } finally { await t.close(); }
});

test('extrato para o fornecedor: pedidos, contas e créditos do período, texto e impressão', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const { quoteId } = await quoteWithAnswers(t, t.req, { title: 'Bebidas', items: [['Cerveja', 1, 'fardo']], answers: [{ supplier: 'Distribuidora Rio', prices: ['100,00'] }] });
    const sid = t.db.prepare("SELECT id FROM suppliers WHERE name = 'Distribuidora Rio'").get().id;
    t.db.prepare("UPDATE suppliers SET phone = '(21) 99999-1234' WHERE id = ?").run(sid);
    const inv = t.db.prepare('SELECT id FROM invites WHERE quote_id = ?').get(quoteId).id;
    const oid = t.db.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents, freight_cents, sent_at) VALUES (?, ?, ?, 10000, 500, '2026-12-02 13:00:00')")
      .run(quoteId, inv, sid).lastInsertRowid;
    addPayable(t, { name: 'Distribuidora Rio', amount: 6000, due: '2026-12-05', paid: '2026-12-05', orderId: oid, description: 'Parcela 1' });
    addPayable(t, { name: 'distribuidora rio', amount: 4500, due: '2026-12-15' });
    addPayable(t, { name: 'Outra empresa', amount: 777, due: '2026-12-15' });
    addPayable(t, { name: 'Distribuidora Rio', amount: 8888, due: '2026-10-15' });
    t.db.prepare("INSERT INTO supplier_credits (account_id, store_id, supplier_id, supplier_name, amount_cents, reason, created_at) VALUES (?, ?, ?, 'Distribuidora Rio', 300, 'Troca', '2026-12-10 12:00:00')")
      .run(owner(t), store(t), sid);
    let r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, new RegExp(`href="/fornecedores/${sid}/extrato"`));
    r = await t.req(`/fornecedores/${sid}/extrato`);
    assert.equal(r.status, 200);
    assert.match(r.text, /de 18\/11\/2026 a 18\/12\/2026/);
    assert.match(r.text, /Bebidas: R\$\s105,00/);
    assert.match(r.text, /Pago: <b>R\$\s60,00<\/b> · Em aberto: <b>R\$\s45,00<\/b> · Vencido: <b class="up">R\$\s45,00<\/b>/);
    assert.doesNotMatch(r.text, /77,77|7,77|88,88/, 'outro fornecedor e fora do período ficam de fora');
    assert.match(r.text, /Créditos a nosso favor:\* R\$\s3,00/);
    assert.match(r.text, /href="https:\/\/wa\.me\/5521999991234\?text=/);
    r = await t.req(`/fornecedores/${sid}/extrato?de=2026-12-10&ate=2026-12-18`);
    assert.doesNotMatch(r.text, /Bebidas: R\$/);
    r = await t.req(`/fornecedores/${sid}/extrato?de=2026-12-01&imprimir=1`);
    assert.match(r.text, /Mercadinho São Jorge: extrato com Distribuidora Rio/);
    assert.match(r.text, /data-print/);
    r = await t.req('/fornecedores/99999/extrato');
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('fornecedores parados: sem compra há tantos dias e os que nunca venderam', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const ativo = addSupplier(t, 'Ativo');
    const parado = addSupplier(t, 'Parado');
    addSupplier(t, 'Nunca vendeu');
    history(t, { name: 'Arroz', qty: 10, price: 2000, at: '2026-12-01 10:00:00', supplier: 'Ativo', supplierId: ativo });
    history(t, { name: 'Feijão', qty: 10, price: 1000, at: '2026-08-01 10:00:00', supplier: 'Parado', supplierId: parado });
    let r = await t.req('/fornecedores-parados');
    assert.equal(r.status, 200);
    assert.match(r.text, /1 fornecedor está há 90 dias ou mais sem compra/);
    assert.match(r.text, /<b>Parado<\/b>/);
    assert.match(r.text, /R\$\s100,00/);
    assert.doesNotMatch(r.text, /<b>Ativo<\/b>/);
    assert.match(r.text, /Nunca comprou[\s\S]*Nunca vendeu/);
    r = await t.req('/fornecedores-parados?dias=180');
    assert.match(r.text, /Nenhum fornecedor está há 180 dias ou mais sem compra/);
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/despesas', { method: 'POST', form: { description: 'Despesa secreta', amount: '10' } });
    const p = addProduct(t, 'Produto secreto', 'pacote', { sale_cents: 1000, location: 'Corredor secreto', category: 'Categoria secreta' });
    await t.req('/kits', { method: 'POST', form: { name: 'Cesta secreta' } });
    const kid = t.db.prepare('SELECT id FROM kits').get().id;
    const lid = t.db.prepare(`INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on) VALUES (?, ?, ?, ?, 'Produto secreto', 'pacote', 1, '2026-12-20')`)
      .run(owner(t), store(t), p.id, p.item_key).lastInsertRowid;
    const a = addPayable(t, { name: 'Fornecedor secreto', amount: 100, due: '2026-12-20' });
    const b = addPayable(t, { name: 'Fornecedor secreto', amount: 100, due: '2026-12-21' });
    const sid = addSupplier(t, 'Fornecedor secreto');
    await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { reason: 'Motivo secreto' } });
    const eid = t.db.prepare('SELECT id FROM cash_expenses').get().id;

    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    for (const path0 of ['/despesas', '/rebaixa', '/produtos/enderecos', '/produtos/enderecos?imprimir=1', '/kits', '/contas/repetidas', '/fornecedores-suspensos',
      '/contagem-rotativa', '/desconto-quantidade', `/desconto-quantidade?produto=${p.id}`, '/fornecedores-parados', '/hoje']) {
      const r = await other(path0);
      assert.equal(r.status, 200, path0);
      assert.doesNotMatch(r.text, /secret/i, path0);
    }
    for (const path0 of [`/kits/${kid}`, `/fornecedores/${sid}/extrato`]) assert.equal((await other(path0)).status, 404, path0);
    for (const [path0, form] of [[`/despesas/${eid}/apagar`, {}], [`/kits/${kid}/itens`, { product_id: String(p.id), qty: '1' }], [`/kits/${kid}/apagar`, {}],
      [`/kits/${kid}/preco`, { sale: '1' }], [`/kits/${kid}/cotacao`, { cestas: '1' }], [`/contas/repetidas/${a}/apagar`, {}], [`/fornecedores/${sid}/suspender`, { voltar: '1' }]]) {
      assert.equal((await other(path0, { method: 'POST', form })).status, 404, path0);
    }
    let r = await other('/rebaixa/oferta', { method: 'POST', form: { lot_id: String(lid), price: '1' } });
    assert.equal(r.location, '/rebaixa?erro=1');
    await other('/produtos/enderecos', { method: 'POST', form: { [`loc[p${p.id}]`]: 'Mexido' } });
    await other('/contas/repetidas/nao', { method: 'POST', form: { a: String(a), b: String(b) } });
    await other('/kits', { method: 'POST', form: { name: 'Cesta da outra' } });
    const okid = t.db.prepare("SELECT id FROM kits WHERE name = 'Cesta da outra'").get().id;
    r = await other(`/kits/${okid}/itens`, { method: 'POST', form: { product_id: String(p.id), qty: '1' } });
    assert.equal(r.location, `/kits/${okid}?erro=item`, 'produto de outra conta não entra');
    assert.equal(product(t, 'Produto secreto').location, 'Corredor secreto');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payable_not_duplicates').get().c, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM store_promos').get().c, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cash_expenses').get().c, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 2);
    assert.equal(t.db.prepare('SELECT suspended_reason FROM suppliers WHERE id = ?').get(sid).suspended_reason, 'Motivo secreto');
  } finally { await t.close(); }
});

test('quem só lê vê as telas e não muda nada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/despesas', { method: 'POST', form: { description: 'Gelo', amount: '10' } });
    await t.req('/kits', { method: 'POST', form: { name: 'Cesta' } });
    const p = addProduct(t, 'Café');
    const kid = t.db.prepare('SELECT id FROM kits').get().id;
    const eid = t.db.prepare('SELECT id FROM cash_expenses').get().id;
    const sid = addSupplier(t, 'Santa Rita');
    const pa = addPayable(t, { name: 'Santa Rita', amount: 100, due: '2026-12-20' });
    const pb = addPayable(t, { name: 'Santa Rita', amount: 100, due: '2026-12-21' });
    await t.req('/equipe/convites', { method: 'POST', form: { name: 'Bia', email: 'bia@x.com', role: 'leitura', store_id: '' } });
    const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('bia@x.com').token;
    const b = t.browser();
    let r = await b(`/convite/${token}`, { method: 'POST', form: { name: 'Bia', password: 'senha-da-pessoa' } });
    assert.equal(r.location, '/cotacoes');
    for (const path0 of ['/despesas', '/produtos/enderecos', '/kits', `/kits/${kid}`]) {
      r = await b(path0);
      assert.equal(r.status, 200, path0);
      assert.match(r.text, /Seu acesso é só de leitura/, path0);
    }
    for (const path0 of ['/rebaixa', '/contas/repetidas', '/fornecedores-suspensos', '/contagem-rotativa', '/desconto-quantidade', `/fornecedores/${sid}/extrato`, '/fornecedores-parados']) {
      r = await b(path0);
      assert.equal(r.status, 200, path0);
    }
    r = await b(`/fornecedores/${sid}`);
    assert.match(r.text, /Só o dono da conta ou quem aprova compras suspende fornecedores/);
    for (const [path0, form] of [['/despesas', { description: 'X', amount: '1' }], [`/despesas/${eid}/apagar`, {}], ['/rebaixa/oferta', { lot_id: '1', price: '1' }],
      ['/produtos/enderecos', { [`loc[p${p.id}]`]: 'X' }], ['/kits', { name: 'X' }], [`/kits/${kid}/itens`, { product_id: String(p.id), qty: '1' }],
      [`/kits/${kid}/preco`, { sale: '1' }], [`/kits/${kid}/cotacao`, { cestas: '1' }], [`/kits/${kid}/apagar`, {}], ['/contas/repetidas/nao', { a: String(pa), b: String(pb) }],
      [`/contas/repetidas/${pa}/apagar`, {}], [`/fornecedores/${sid}/suspender`, { reason: 'X' }], ['/contagem-rotativa/prazo', { every: '7' }]]) {
      r = await b(path0, { method: 'POST', form });
      assert.equal(r.status, 403, path0);
    }
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cash_expenses').get().c, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM kits').get().c, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 2);
    assert.equal(t.db.prepare('SELECT suspended_on FROM suppliers WHERE id = ?').get(sid).suspended_on, null);
    assert.equal(t.db.prepare('SELECT count_every_days FROM users WHERE id = ?').get(owner(t)).count_every_days, 30);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 0);
  } finally { await t.close(); }
});

test('exportar os dados traz o que é da décima quarta rodada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/despesas', { method: 'POST', form: { description: 'Gelo', amount: '15,00', category: 'Gelo e gás' } });
    const p = addProduct(t, 'Arroz');
    await t.req('/produtos/enderecos', { method: 'POST', form: { [`loc[p${p.id}]`]: 'Corredor 1' } });
    await t.req('/kits', { method: 'POST', form: { name: 'Cesta' } });
    const kid = t.db.prepare('SELECT id FROM kits').get().id;
    await t.req(`/kits/${kid}/itens`, { method: 'POST', form: { product_id: String(p.id), qty: '2' } });
    const a = addPayable(t, { name: 'X', amount: 100, due: '2026-12-20' });
    const b = addPayable(t, { name: 'X', amount: 100, due: '2026-12-21' });
    await t.req('/contas/repetidas/nao', { method: 'POST', form: { a: String(a), b: String(b) } });
    const sid = addSupplier(t, 'Santa Rita');
    await t.req(`/fornecedores/${sid}/suspender`, { method: 'POST', form: { reason: 'Atrasou' } });
    await t.req('/contagem-rotativa/prazo', { method: 'POST', form: { every: '15' } });
    const data = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(data.despesas_do_caixa[0].amount_cents, 1500);
    assert.equal(data.despesas_do_caixa[0].category, 'Gelo e gás');
    assert.deepEqual(data.enderecos_dos_produtos, [{ name: 'Arroz', unit: 'pacote', category: '', location: 'Corredor 1' }]);
    assert.equal(data.cestas_e_kits[0].name, 'Cesta');
    assert.deepEqual(data.cestas_e_kits[0].itens, [{ name: 'Arroz', unit: 'pacote', qty: 2 }]);
    assert.equal(data.contas_que_nao_sao_repetidas.length, 1);
    assert.equal(data.fornecedores_suspensos[0].suspended_reason, 'Atrasou');
    assert.equal(data.contagem_rotativa_a_cada_dias, 15);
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

test('migração 20: um banco da versão 19 passa para a 20 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig20-'));
  const file = path.join(dir, 'v19.db');
  try {
    const old = buildAt(file, 19);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    const sup = old.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Santa Rita', '11999998888')").run(acc).lastInsertRowid;
    const pid = old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents, category) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990, 'Mercearia')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO store_assets (account_id, store_id, name) VALUES (?, ?, 'Balança')").run(acc, st);
    old.prepare("INSERT INTO product_samples (account_id, store_id, supplier_id, name, received_on) VALUES (?, ?, ?, 'Pote', '2026-12-01')").run(acc, st, sup);
    old.prepare("INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on) VALUES (?, ?, ?, 'cafe|fardo', 'Café', 'fardo', 1, '2026-12-25')").run(acc, st, pid);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 20);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.equal(db.prepare('SELECT location FROM products').get().location, '');
    assert.deepEqual({ ...db.prepare('SELECT suspended_on, suspended_until, suspended_reason, suspended_by FROM suppliers').get() },
      { suspended_on: null, suspended_until: null, suspended_reason: '', suspended_by: '' });
    assert.equal(db.prepare('SELECT count_every_days FROM users').get().count_every_days, 30);
    for (const n of ['cash_expenses', 'kits', 'kit_items', 'payable_not_duplicates']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (19) funciona nas telas da décima quarta rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig20b-'));
  const file = path.join(dir, 'v19.db');
  try {
    buildAt(file, 19).close();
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
      let r = await go('/despesas', { description: 'Gelo', amount: '10' });
      assert.equal(r.location, '/despesas?ok=salva');
      r = await go('/kits', { name: 'Cesta' });
      assert.match(r.location, /^\/kits\/\d+\?ok=criada$/);
      const kitPath = r.location.split('?')[0];
      r = await go('/fornecedores', { name: 'Santa Rita', phone: '' });
      const sup = db.prepare('SELECT id FROM suppliers').get();
      const extra = sup ? [`/fornecedores/${sup.id}`, `/fornecedores/${sup.id}/extrato`] : [];
      for (const p of ['/despesas', '/rebaixa', '/produtos/enderecos', '/produtos/enderecos?imprimir=1', '/kits', kitPath, '/contas/repetidas', '/fornecedores-suspensos',
        '/contagem-rotativa', '/desconto-quantidade', '/fornecedores-parados', '/hoje', '/conta', '/produtos', '/fornecedores', '/contas', '/cotacoes', ...extra]) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((res) => server.close(res));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
