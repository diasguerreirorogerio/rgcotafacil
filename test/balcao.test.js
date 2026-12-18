'use strict';
// Décima segunda rodada, pelo servidor de verdade: cheques emitidos, comodato de equipamentos, datas comerciais, ficha técnica,
// embalagem e medida, cobertura do estoque, mínimo sugerido, tabela para clientes e margem por categoria. No fim, a migração 18
// num banco da versão anterior (17) e as telas novas num banco que veio da versão do servidor (17).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers');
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
const history = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita' }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, NULL, 'Compra', ?, ?, ?, ?, NULL, ?, ?, 1, ?)`).run(owner(t), store(t), itemKey(name, unit), name, unit, qty, supplier, price, at);
};

test('cheques: anotar, semanas, compensar, voltar, Hoje e quem apaga', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = supplierId(t, 'Santa Rita');
    let r = await t.req('/cheques');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>Cheques emitidos/);
    assert.match(r.text, /Nenhum cheque esperando compensar/);

    r = await t.req('/cheques', { method: 'POST', form: { payee: '', amount: '100,00', good_for: '2026-12-20' } });
    assert.equal(r.location, '/cheques?erro=1', 'sem para quem');
    r = await t.req('/cheques', { method: 'POST', form: { payee: 'Gás', amount: '100,00', issued_on: '2026-12-18', good_for: '2026-12-10' } });
    assert.equal(r.location, '/cheques?erro=1', 'bom para antes da emissão');
    r = await t.req('/cheques', { method: 'POST', form: { payee: 'Gás', amount: '100,00', issued_on: '2026-12-20', good_for: '2026-12-20' } });
    assert.equal(r.location, '/cheques?erro=1', 'emitido no futuro');
    r = await t.req('/cheques', { method: 'POST', form: { supplier_id: String(sid), amount: '1.500,00', number: '000.123', bank: 'Caixa', good_for: '2026-12-19', note: 'nota 55' } });
    assert.equal(r.location, '/cheques?ok=salvo');
    r = await t.req('/cheques', { method: 'POST', form: { payee: 'Aluguel', amount: '2000', good_for: '2027-01-05' } });
    assert.equal(r.location, '/cheques?ok=salvo');
    const ch = t.db.prepare('SELECT * FROM cheques ORDER BY id').all();
    assert.equal(ch[0].payee, 'Santa Rita');
    assert.equal(ch[0].supplier_id, sid);
    assert.equal(ch[0].number, '000123');
    assert.equal(ch[0].amount_cents, 150000);
    assert.equal(ch[0].issued_on, '2026-12-18');
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'cheque_anotado'").get());

    r = await t.req('/cheques?ok=salvo');
    assert.match(r.text, /Cheque anotado\./);
    assert.match(r.text, /R\$\s3\.500,00/, 'total a compensar');
    assert.match(r.text, /bom para <b>19\/12\/2026<\/b> \(amanhã\)/);
    assert.match(r.text, /nº 000123 · Caixa/);
    r = await t.req('/hoje');
    assert.match(r.text, /Cheques que podem compensar até amanhã/);

    r = await t.req(`/cheques/${ch[0].id}/situacao`, { method: 'POST', form: { status: 'roubado' } });
    assert.equal(r.location, '/cheques?erro=1');
    r = await t.req(`/cheques/${ch[0].id}/situacao`, { method: 'POST', form: { status: 'compensado' } });
    assert.equal(r.location, `/cheques?ok=compensado#cheque-${ch[0].id}`);
    let row = t.db.prepare('SELECT status, status_on FROM cheques WHERE id = ?').get(ch[0].id);
    assert.deepEqual({ ...row }, { status: 'compensado', status_on: '2026-12-18' });
    r = await t.req('/cheques');
    assert.match(r.text, /Últimos resolvidos/);
    assert.match(r.text, /Compensado em 18\/12/);
    r = await t.req(`/cheques/${ch[0].id}/situacao`, { method: 'POST', form: { status: 'aberto' } });
    row = t.db.prepare('SELECT status, status_on FROM cheques WHERE id = ?').get(ch[0].id);
    assert.deepEqual({ ...row }, { status: 'aberto', status_on: null });

    const b = t.browser();
    await b('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' } });
    r = await t.req(`/cheques/${ch[1].id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/cheques?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cheques').get().c, 1);
  } finally { await t.close(); }
});

test('pagar uma conta com cheque: a conta fica paga e o cheque entra na lista', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const pid = t.db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents)
      VALUES (?, ?, 'Santa Rita', 'Pedido 12', '2026-12-28', 48000)`).run(owner(t), store(t)).lastInsertRowid;
    let r = await t.req('/contas');
    assert.match(r.text, /Pagar com cheque/);
    assert.match(r.text, new RegExp(`action="/contas/${pid}/cheque"`));
    r = await t.req(`/contas/${pid}/cheque`, { method: 'POST', form: { good_for: '2026-12-01' } });
    assert.equal(r.location, `/contas?erro=cheque#conta-${pid}`, 'data passada');
    r = await t.req(`/contas/${pid}/cheque`, { method: 'POST', form: { good_for: '2026-12-28', number: '777', bank: 'Itaú' } });
    assert.equal(r.location, `/contas?ok=cheque#conta-${pid}`);
    const p = t.db.prepare('SELECT * FROM payables WHERE id = ?').get(pid);
    assert.ok(p.paid_at);
    assert.equal(p.paid_on, '2026-12-18');
    assert.equal(p.paid_method, 'Cheque');
    const c = t.db.prepare('SELECT * FROM cheques').get();
    assert.equal(c.payable_id, pid);
    assert.equal(c.amount_cents, 48000);
    assert.equal(c.supplier_id, supplierId(t, 'Santa Rita'));
    assert.equal(c.good_for, '2026-12-28');
    assert.equal(c.note, 'Pedido 12');
    r = await t.req('/contas?ok=cheque');
    assert.match(r.text, /Conta paga com cheque\./);
    r = await t.req(`/contas/${pid}/cheque`, { method: 'POST', form: { good_for: '2026-12-28' } });
    assert.equal(r.location, `/contas?erro=cheque#conta-${pid}`, 'conta já paga');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cheques').get().c, 1);
    r = await t.req('/cheques');
    assert.match(r.text, /Pagou uma conta de/);
  } finally { await t.close(); }
});

test('comodato: anotar na tela e na ficha do fornecedor, vencendo no Hoje e devolver', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Sorvetes Polo', phone: '' } });
    const sid = supplierId(t, 'Sorvetes Polo');
    let r = await t.req('/comodato');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum equipamento em comodato anotado/);
    r = await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: '' } });
    assert.equal(r.location, '/comodato?erro=1');
    r = await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: 'Freezer', started_on: '2026-06-01', ends_on: '2026-05-01' } });
    assert.equal(r.location, '/comodato?erro=1', 'fim antes da chegada');
    r = await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: 'Freezer horizontal', tag: 'PT-889', started_on: '2026-01-10', ends_on: '2027-01-10', terms: 'comprar 20 caixas por mês' } });
    assert.equal(r.location, '/comodato?ok=salvo');
    r = await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: 'Expositor', volta: 'ficha' } });
    assert.equal(r.location, `/fornecedores/${sid}#comodato`);
    r = await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: '', volta: 'ficha' } });
    assert.equal(r.location, `/fornecedores/${sid}?erro=comodato#comodato`);

    r = await t.req('/comodato');
    assert.match(r.text, /Freezer horizontal/);
    assert.match(r.text, /patrimônio PT-889/);
    assert.match(r.text, /contrato acabando/);
    assert.match(r.text, /acaba em 23 dias/);
    assert.match(r.text, /Condição: comprar 20 caixas por mês/);
    r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /<h2>Equipamentos em comodato<\/h2>/);
    assert.match(r.text, /Expositor/);
    r = await t.req('/hoje');
    assert.match(r.text, /Equipamentos em comodato com contrato vencido ou acabando em 30 dias/);

    const lid = t.db.prepare("SELECT id FROM equipment_loans WHERE name = 'Freezer horizontal'").get().id;
    r = await t.req(`/comodato/${lid}/devolver`, { method: 'POST', form: {} });
    assert.equal(r.location, '/comodato?ok=devolvido');
    assert.equal(t.db.prepare('SELECT returned_on FROM equipment_loans WHERE id = ?').get(lid).returned_on, '2026-12-18');
    r = await t.req('/comodato');
    assert.match(r.text, /Devolvidos \(1\)/);
    r = await t.req(`/comodato/${lid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/comodato?ok=apagado');
  } finally { await t.close(); }
});

test('datas comerciais: próximas datas, compras do ano passado e cotação com os marcados', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const choc = addProduct(t, 'Chocotone', 'caixa', { category: 'Natal' });
    addProduct(t, 'Arroz', 'fardo');
    history(t, { name: 'Chocotone', unit: 'caixa', qty: 20, price: 3000, at: '2025-12-10 10:00:00' });
    history(t, { name: 'Chocotone', unit: 'caixa', qty: 10, price: 3200, at: '2025-12-20 10:00:00' });
    history(t, { name: 'Arroz', unit: 'fardo', qty: 9, price: 15000, at: '2025-10-01 10:00:00' });
    history(t, { name: 'Arroz', unit: 'fardo', qty: 3, price: 15000, at: '2025-12-01 10:00:00' });
    history(t, { name: 'Peru', unit: 'kg', qty: 15, price: 2500, at: '2025-12-22 10:00:00' });

    let r = await t.req('/datas-comerciais');
    assert.equal(r.status, 200);
    assert.match(r.text, /<b>Natal<\/b>/);
    assert.match(r.text, /faltam 7 dias/);
    assert.match(r.text, /Natal: o que foi comprado antes de 25\/12\/2025/);
    assert.match(r.text, /<b>30 caixa<\/b>/);
    assert.match(r.text, /sem compra antes/);
    assert.match(r.text, /não está mais na lista de produtos/, 'peru sem produto');
    r = await t.req('/datas-comerciais?data=carnaval');
    assert.match(r.text, /Carnaval: o que foi comprado antes de 17\/02\/2026/);
    assert.match(r.text, /Não há compras registradas/);

    r = await t.req('/datas-comerciais/cotacao', { method: 'POST', form: { data: 'natal' } });
    assert.equal(r.location, '/datas-comerciais?erro=1&data=natal');
    r = await t.req('/datas-comerciais/cotacao', { method: 'POST', form: { data: 'natal', sel: String(choc.id) } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const q = t.db.prepare('SELECT * FROM quotes ORDER BY id DESC').get();
    assert.equal(q.title, 'Natal 2026');
    const items = t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').all(q.id);
    assert.deepEqual(items.map((i) => ({ ...i })), [{ name: 'Chocotone', qty: 30, unit: 'caixa' }]);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'cotacao_data_comercial'").get());
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites').get().c, 0, 'nenhum fornecedor chamado');
  } finally { await t.close(); }
});

test('ficha técnica: criar, pôr ingredientes por peso, outros custos, preço, guardar o custo e ver a mudança', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const farinha = addProduct(t, 'Farinha', 'saco', { content_qty: 5, content_unit: 'kg' });
    const queijo = addProduct(t, 'Queijo', 'kg');
    history(t, { name: 'Farinha', unit: 'saco', qty: 2, price: 2500, at: '2026-12-01 10:00:00' });
    history(t, { name: 'Queijo', unit: 'kg', qty: 2, price: 4000, at: '2026-12-01 10:00:00' });

    let r = await t.req('/fichas');
    assert.match(r.text, /Nenhuma ficha técnica ainda/);
    r = await t.req('/fichas', { method: 'POST', form: { name: 'Pão de queijo', yield_qty: '0' } });
    assert.equal(r.location, '/fichas?erro=1');
    r = await t.req('/fichas', { method: 'POST', form: { name: 'Pão de queijo', yield_qty: '40', yield_unit: 'unidade' } });
    const rid = t.db.prepare('SELECT id FROM recipes').get().id;
    assert.equal(r.location, `/fichas/${rid}`);

    r = await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(farinha.id), qty: '0' } });
    assert.equal(r.location, `/fichas/${rid}?erro=item`);
    r = await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(farinha.id), qty: '1', qty_unit: 'kg' } });
    assert.equal(r.location, `/fichas/${rid}?ok=item`);
    r = await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(queijo.id), qty: '0,5' } });
    r = await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(queijo.id), qty: '100', qty_unit: 'g' } });
    r = await t.req(`/fichas/${rid}`, { method: 'POST', form: { name: 'Pão de queijo', yield_qty: '40', yield_unit: 'unidade', other: '3,00', markup: '100', sale: '1,50', note: 'assar a 180 graus' } });
    assert.equal(r.location, `/fichas/${rid}?ok=salva`);
    r = await t.req(`/fichas/${rid}`, { method: 'POST', form: { name: 'Pão de queijo', yield_qty: '40', other: 'abc' } });
    assert.equal(r.location, `/fichas/${rid}?erro=dados`);

    r = await t.req(`/fichas/${rid}`);
    assert.equal(r.status, 200);
    // 500 (1 kg de um saco de 5 kg) + 2000 (meio quilo de queijo) + 300 de outros = 2800 / 40 = 70.
    assert.match(r.text, /R\$\s28,00/);
    assert.match(r.text, /R\$\s0,70/);
    assert.match(r.text, /R\$\s1,40/, 'sugerido com 100%');
    assert.match(r.text, /53,3%/, 'margem vendendo a 1,50');
    assert.match(r.text, /unidade não combina/, '100 g de queijo sem conteúdo anotado');
    assert.match(r.text, /1 ingrediente ficou fora da conta/);

    r = await t.req(`/fichas/${rid}/custo`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fichas/${rid}?ok=custo`);
    assert.equal(t.db.prepare('SELECT saved_cost_cents FROM recipes').get().saved_cost_cents, 70);
    history(t, { name: 'Queijo', unit: 'kg', qty: 2, price: 5600, at: '2026-12-15 10:00:00' });
    r = await t.req('/fichas');
    // 500 + 2800 + 300 = 3600 / 40 = 90, 28,6% a mais.
    assert.match(r.text, /R\$\s0,90/);
    assert.match(r.text, /\+28,6% desde 18\/12/);

    const iid = t.db.prepare('SELECT id FROM recipe_items WHERE qty_unit = ?').get('g').id;
    r = await t.req(`/fichas/${rid}/itens/${iid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fichas/${rid}?ok=tirado`);
    r = await t.req(`/fichas/${rid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/fichas?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM recipe_items').get().c, 0, 'os ingredientes vão junto');
  } finally { await t.close(); }
});

test('embalagem e medida: salvar, custo por unidade em preços de venda, preço por quilo na etiqueta e no cartaz', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const lata = addProduct(t, 'Refrigerante lata', 'caixa', { sale_cents: 350 });
    const cafe = addProduct(t, 'Café 500 g', 'pacote', { sale_cents: 1990 });
    history(t, { name: 'Refrigerante lata', unit: 'caixa', qty: 5, price: 2400, at: '2026-12-01 10:00:00' });

    let r = await t.req('/produtos/embalagem');
    assert.equal(r.status, 200);
    assert.match(r.text, /Refrigerante lata/);
    r = await t.req('/produtos/embalagem', { method: 'POST', form: [['ids', String(lata.id)], ['ids', String(cafe.id)], [`pack_${lata.id}`, 'abc']] });
    assert.equal(r.location, '/produtos/embalagem?erro=1');
    r = await t.req('/produtos/embalagem', { method: 'POST', form: { ids: [String(cafe.id)], [`cq_${cafe.id}`]: '500' } });
    assert.equal(r.location, '/produtos/embalagem?erro=1', 'conteúdo sem unidade');
    r = await t.req('/produtos/embalagem', { method: 'POST', form: [
      ['ids', String(lata.id)], ['ids', String(cafe.id)], [`pack_${lata.id}`, '12'], [`cq_${lata.id}`, '350'], [`cu_${lata.id}`, 'ml'],
      [`pack_${cafe.id}`, '1'], [`cq_${cafe.id}`, '500'], [`cu_${cafe.id}`, 'g'],
    ] });
    assert.equal(r.location, '/produtos/embalagem?ok=1');
    assert.deepEqual({ ...t.db.prepare('SELECT pack_qty, content_qty, content_unit FROM products WHERE id = ?').get(lata.id) }, { pack_qty: 12, content_qty: 350, content_unit: 'ml' });
    assert.deepEqual({ ...t.db.prepare('SELECT pack_qty, content_qty, content_unit FROM products WHERE id = ?').get(cafe.id) }, { pack_qty: null, content_qty: 500, content_unit: 'g' }, '1 fica em branco');
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'embalagem_medida'").get());

    r = await t.req('/produtos/embalagem?q=caf');
    assert.match(r.text, /Café 500 g/);
    assert.doesNotMatch(r.text, /Refrigerante lata/);
    r = await t.req('/produtos/embalagem');
    assert.match(r.text, /R\$\s2,00/, 'custo por lata');
    r = await t.req('/precos-venda');
    assert.match(r.text, /Custo <b>R\$\s2,00<\/b> por unidade \(embalagem com 12 a R\$\s24,00\)/);
    r = await t.req(`/etiquetas?sel=${cafe.id}`);
    assert.match(r.text, /R\$\s39,80\/kg/);
    r = await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '17,90', starts_on: '2026-12-18', ends_on: '2026-12-24' } });
    r = await t.req('/ofertas/cartazes');
    assert.match(r.text, /R\$\s35,80\/kg/);
    r = await t.req('/ofertas');
    assert.match(r.text, /Refrigerante lata|Café/);
  } finally { await t.close(); }
});

test('cobertura do estoque e mínimo sugerido: grupos, dinheiro parado e usar o sugerido', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const leite = addProduct(t, 'Leite', 'caixa', { stock_qty: 5 });
    const sabao = addProduct(t, 'Sabão', 'caixa', { stock_qty: 200, min_qty: 40 });
    for (const name of ['Leite', 'Sabão']) {
      history(t, { name, unit: 'caixa', qty: 70, price: 500, at: '2026-10-30 10:00:00' });
      history(t, { name, unit: 'caixa', qty: 10, price: 500, at: '2026-12-18 10:00:00' });
    }
    let r = await t.req('/cobertura');
    assert.equal(r.status, 200);
    assert.match(r.text, /Acabam em até 7 dias/);
    assert.match(r.text, /<b class="up">3 dias<\/b>/);
    assert.match(r.text, /até 21\/12\/2026/);
    assert.match(r.text, /<b>Sabão<\/b>[\s\S]*140 dias/);
    assert.match(r.text, /R\$\s571,43 parados a mais/);
    r = await t.req('/cobertura?dias=90');
    assert.match(r.text, /Estoque para mais de 90 dias/);

    r = await t.req('/minimo-sugerido');
    assert.equal(r.status, 200);
    assert.match(r.text, /<b>15<\/b>/);
    assert.match(r.text, /sem mínimo/);
    r = await t.req('/minimo-sugerido', { method: 'POST', form: { dias: '7' } });
    assert.equal(r.location, '/minimo-sugerido?dias=7&erro=1');
    r = await t.req('/minimo-sugerido', { method: 'POST', form: [['dias', '14'], ['sel', String(leite.id)], ['sel', String(sabao.id)]] });
    assert.equal(r.location, '/minimo-sugerido?dias=14&ok=2');
    // 10 por semana, 14 dias e 50% de folga: 30.
    assert.equal(product(t, 'Leite').min_qty, 30);
    assert.equal(product(t, 'Sabão').min_qty, 30);
    r = await t.req('/minimo-sugerido?dias=14&ok=2');
    assert.match(r.text, /Mínimo de 2 produtos atualizado/);
    assert.match(r.text, /já é o de hoje/);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'minimo_sugerido'").get());
  } finally { await t.close(); }
});

test('tabela para clientes e margem por categoria', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/tabela-clientes');
    assert.match(r.text, /Nenhum produto com preço de venda/);
    r = await t.req('/margem-categorias');
    assert.match(r.text, /Nenhum produto com compra ou preço de venda/);
    const cafe = addProduct(t, 'Café', 'pacote', { sale_cents: 1990, category: 'Mercearia', content_qty: 500, content_unit: 'g' });
    addProduct(t, 'Sabão', 'barra', { sale_cents: 450, category: 'Limpeza' });
    addProduct(t, 'Detergente', 'frasco', { sale_cents: 200, category: 'Limpeza' });
    history(t, { name: 'Café', qty: 10, price: 1500, at: '2026-12-01 10:00:00' });
    history(t, { name: 'Detergente', unit: 'frasco', qty: 10, price: 250, at: '2026-12-01 10:00:00' });
    await t.req('/ofertas', { method: 'POST', form: { product_id: String(cafe.id), price: '16,90', starts_on: '2026-12-18', ends_on: '2026-12-24' } });

    r = await t.req('/tabela-clientes?recado=Entregamos+no+bairro');
    assert.equal(r.status, 200);
    assert.match(r.text, /3 produtos/);
    assert.match(r.text, /\*Mercadinho São Jorge\* · preços de 18\/12/);
    assert.match(r.text, /Entregamos no bairro/);
    assert.match(r.text, /de R\$\s19,90 por \*R\$\s16,90\* até 24\/12/);
    assert.match(r.text, /href="https:\/\/wa\.me\/\?text=/);
    assert.match(r.text, /oferta até 24\/12/);
    assert.match(r.text, /R\$\s33,80\/kg/);
    r = await t.req('/tabela-clientes?categoria=Limpeza');
    assert.match(r.text, /2 produtos/);
    assert.doesNotMatch(r.text, /16,90/);
    r = await t.req('/tabela-clientes/imprimir');
    assert.equal(r.status, 200);
    assert.match(r.text, /data-print/);
    assert.match(r.text, /<h2>Limpeza<\/h2>/);

    r = await t.req('/margem-categorias');
    assert.equal(r.status, 200);
    assert.match(r.text, /<b>Limpeza<\/b>/);
    assert.match(r.text, /1 abaixo do custo · 1 sem compra/);
    assert.match(r.text, /<b>Mercearia<\/b>/);
    assert.match(r.text, /24,6%/, 'café a 19,90 com custo de 15,00');
    assert.match(r.text, /23,1%/, 'margem desejada de 30% de acréscimo');
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = supplierId(t, 'Santa Rita');
    await t.req('/cheques', { method: 'POST', form: { payee: 'Segredo do cheque', amount: '10,00', good_for: '2026-12-20' } });
    await t.req('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: 'Freezer secreto' } });
    await t.req('/fichas', { method: 'POST', form: { name: 'Receita secreta', yield_qty: '1' } });
    const pid = t.db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'X', '2026-12-28', 1000)`)
      .run(owner(t), store(t)).lastInsertRowid;
    const cid = t.db.prepare('SELECT id FROM cheques').get().id;
    const lid = t.db.prepare('SELECT id FROM equipment_loans').get().id;
    const rid = t.db.prepare('SELECT id FROM recipes').get().id;
    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    await other('/fornecedores', { method: 'POST', form: { name: 'Outro fornecedor', phone: '' } });
    for (const p of ['/cheques', '/comodato', '/fichas']) {
      const r = await other(p);
      assert.doesNotMatch(r.text, /secret|Segredo/, p);
    }
    let r = await other(`/cheques/${cid}/situacao`, { method: 'POST', form: { status: 'cancelado' } });
    assert.equal(r.status, 404);
    r = await other(`/cheques/${cid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await other(`/comodato/${lid}/devolver`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await other('/comodato', { method: 'POST', form: { supplier_id: String(sid), name: 'Invasor' } });
    assert.equal(r.location, '/comodato?erro=1', 'fornecedor de outra conta');
    r = await other(`/fichas/${rid}`);
    assert.equal(r.status, 404);
    r = await other(`/fichas/${rid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await other(`/contas/${pid}/cheque`, { method: 'POST', form: { good_for: '2026-12-28' } });
    assert.equal(r.status, 404);
    const mine = addProduct(t, 'Meu produto', 'un');
    r = await other('/produtos/embalagem', { method: 'POST', form: { ids: [String(mine.id)], [`pack_${mine.id}`]: '6' } });
    assert.equal(product(t, 'Meu produto').pack_qty, null);
    r = await other('/minimo-sugerido', { method: 'POST', form: { dias: '7', sel: String(mine.id) } });
    assert.equal(product(t, 'Meu produto').min_qty, null);
    assert.equal(t.db.prepare("SELECT status FROM cheques WHERE id = ?").get(cid).status, 'aberto');
    assert.equal(t.db.prepare('SELECT returned_on FROM equipment_loans WHERE id = ?').get(lid).returned_on, null);
  } finally { await t.close(); }
});

test('quem só lê vê as telas e não muda nada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/cheques', { method: 'POST', form: { payee: 'Aluguel', amount: '10,00', good_for: '2026-12-20' } });
    const pid = t.db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'X', '2026-12-28', 1000)`)
      .run(owner(t), store(t)).lastInsertRowid;
    let r = await t.req('/equipe/convites', { method: 'POST', form: { name: 'Bia', email: 'bia@x.com', role: 'leitura', store_id: '' } });
    assert.equal(r.location, '/equipe');
    const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('bia@x.com').token;
    const b = t.browser();
    r = await b(`/convite/${token}`, { method: 'POST', form: { name: 'Bia', password: 'senha-da-pessoa' } });
    assert.equal(r.location, '/cotacoes');
    for (const p of ['/cheques', '/comodato', '/fichas', '/produtos/embalagem', '/minimo-sugerido', '/datas-comerciais']) {
      r = await b(p);
      assert.equal(r.status, 200, p);
      assert.match(r.text, /Seu acesso é só de leitura|Para criar a cotação/, p);
    }
    const cid = t.db.prepare('SELECT id FROM cheques').get().id;
    for (const [p, form] of [['/cheques', { payee: 'X', amount: '10,00', good_for: '2026-12-20' }], [`/cheques/${cid}/situacao`, { status: 'cancelado' }],
      ['/fichas', { name: 'Bolo', yield_qty: '1' }], [`/contas/${pid}/cheque`, { good_for: '2026-12-28' }]]) {
      r = await b(p, { method: 'POST', form });
      assert.equal(r.status, 403, p);
    }
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM cheques').get().c, 1);
    assert.equal(t.db.prepare('SELECT status FROM cheques').get().status, 'aberto');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM recipes').get().c, 0);
    assert.equal(t.db.prepare('SELECT paid_at FROM payables').get().paid_at, null);
  } finally { await t.close(); }
});

test('exportar os dados traz o que é da décima segunda rodada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    await t.req('/cheques', { method: 'POST', form: { payee: 'Aluguel', amount: '10,00', good_for: '2026-12-20' } });
    await t.req('/comodato', { method: 'POST', form: { supplier_id: String(supplierId(t, 'Santa Rita')), name: 'Freezer' } });
    const p = addProduct(t, 'Farinha', 'saco', { content_qty: 5, content_unit: 'kg' });
    await t.req('/fichas', { method: 'POST', form: { name: 'Bolo', yield_qty: '10' } });
    const rid = t.db.prepare('SELECT id FROM recipes').get().id;
    await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(p.id), qty: '500', qty_unit: 'g' } });
    const r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.cheques_emitidos[0].payee, 'Aluguel');
    assert.equal(data.comodato[0].name, 'Freezer');
    assert.equal(data.fichas_tecnicas[0].name, 'Bolo');
    assert.deepEqual(data.fichas_tecnicas[0].ingredientes, [{ name: 'Farinha', unit: 'saco', qty: 500, qty_unit: 'g' }]);
    assert.deepEqual(data.embalagem_e_medida, [{ name: 'Farinha', unit: 'saco', pack_qty: null, content_qty: 5, content_unit: 'kg' }]);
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

test('migração 18: um banco da versão 17 passa para a 18 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig18-'));
  const file = path.join(dir, 'v17.db');
  try {
    const old = buildAt(file, 17);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(acc);
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents, rejected_brands) VALUES (?, 'Café', 'pacote', 'cafe|pacote', 1, 1990, 'Marca X')").run(acc);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents, late_fee_cents) VALUES (?, ?, 'Santa Rita', '2027-01-10', 5000, 200)").run(acc, st);
    old.prepare("INSERT INTO credit_customers (account_id, store_id, name) VALUES (?, ?, 'Maria')").run(acc, st);
    old.prepare("INSERT INTO team_tasks (account_id, store_id, title) VALUES (?, ?, 'Ligar')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 18);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.deepEqual({ ...db.prepare('SELECT pack_qty, content_qty, content_unit FROM products').get() }, { pack_qty: null, content_qty: null, content_unit: '' });
    for (const n of ['cheques', 'equipment_loans', 'recipes', 'recipe_items']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (17) funciona nas telas da décima segunda rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig18b-'));
  const file = path.join(dir, 'v17.db');
  try {
    buildAt(file, 17).close();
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
      let r = await go('/cheques', { payee: 'Aluguel', amount: '100,00', good_for: '2026-12-22' });
      assert.equal(r.location, '/cheques?ok=salvo');
      r = await go('/comodato', { supplier_id: String(sid), name: 'Freezer' });
      assert.equal(r.location, '/comodato?ok=salvo');
      r = await go('/fichas', { name: 'Bolo', yield_qty: '8' });
      assert.match(r.location, /^\/fichas\/\d+$/);
      for (const p of ['/cheques', '/comodato', '/datas-comerciais', '/fichas', r.location, '/produtos/embalagem', '/cobertura', '/minimo-sugerido',
        '/tabela-clientes', '/tabela-clientes/imprimir', '/margem-categorias', `/fornecedores/${sid}`, '/hoje', '/contas', '/conta', '/produtos',
        '/fornecedores', '/cotacoes', '/precos-venda', '/etiquetas', '/ofertas/cartazes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
