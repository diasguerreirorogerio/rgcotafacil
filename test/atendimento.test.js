'use strict';
// Décima quinta rodada, pelo servidor de verdade: trocas com fornecedor, mercadoria consignada, reclamações de clientes,
// vale-presente, conferência de preço na gôndola, documentos da loja, contas de consumo, orçamentos de serviço, reajuste em
// lote e fechamento do caixa. No fim, a migração 21 num banco da versão anterior (20) e as telas novas num banco que veio
// da versão do servidor (20).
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
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);
const count = (t, table) => t.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;

test('trocas com fornecedor: anotar, custo pelo último preço, virar crédito, trocar, apagar e aviso no Hoje', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/trocas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma troca em aberto/);
    const sid = addSupplier(t, 'Santa Rita');
    const iog = addProduct(t, 'Iogurte', 'pacote');
    history(t, { name: 'Iogurte', qty: 10, price: 450, at: '2026-12-01 10:00:00' });
    for (const form of [{ supplier_id: String(sid), product_id: String(iog.id), qty: '0' }, { product_id: String(iog.id), qty: '2' },
      { supplier_id: String(sid), product_id: String(iog.id), qty: '2', separated_on: '2026-12-19' }, { supplier_id: String(sid), name: 'X', qty: '1', unit_price: 'abc' }]) {
      r = await t.req('/trocas', { method: 'POST', form });
      assert.equal(r.location, '/trocas?erro=1', JSON.stringify(form));
    }
    r = await t.req('/trocas', { method: 'POST', form: { supplier_id: String(sid), product_id: String(iog.id), qty: '4', reason: 'vencido' } });
    assert.equal(r.location, '/trocas?ok=salva');
    const ret = t.db.prepare('SELECT * FROM supplier_returns').get();
    assert.equal(ret.unit_cents, 450, 'sem preço, usa o último custo pago');
    assert.equal(ret.supplier_name, 'Santa Rita');
    assert.ok(did(t, 'troca_anotada'));
    await t.req('/trocas', { method: 'POST', form: { supplier_name: 'santa rita', name: 'Queijo', qty: '1', unit_price: '20,00', reason: 'avariado', separated_on: '2026-11-01' } });
    const q = t.db.prepare("SELECT * FROM supplier_returns WHERE name = 'Queijo'").get();
    assert.equal(q.supplier_id, sid, 'o nome digitado que bate com o da lista usa o da lista');
    await t.req('/trocas', { method: 'POST', form: { supplier_name: 'Padaria Nova', name: 'Pão', qty: '2' } });
    r = await t.req('/trocas');
    assert.match(r.text, /Iogurte/);
    assert.match(r.text, /R\$\s18,00/);
    r = await t.req('/hoje');
    assert.match(r.text, /Trocas esperando o fornecedor há mais de 30 dias/);

    const pao = t.db.prepare("SELECT id FROM supplier_returns WHERE name = 'Pão'").get().id;
    r = await t.req(`/trocas/${pao}/situacao`, { method: 'POST', form: { status: 'creditado' } });
    assert.equal(r.location, '/trocas?erro=credito', 'sem fornecedor da lista e sem valor não vira crédito');
    r = await t.req(`/trocas/${ret.id}/situacao`, { method: 'POST', form: { status: 'creditado' } });
    assert.equal(r.location, '/trocas?ok=creditado');
    const credit = t.db.prepare('SELECT * FROM supplier_credits').get();
    assert.equal(credit.amount_cents, 1800);
    assert.equal(credit.supplier_id, sid);
    assert.equal(t.db.prepare('SELECT credit_id, status, closed_on FROM supplier_returns WHERE id = ?').get(ret.id).credit_id, credit.id);
    r = await t.req(`/trocas/${ret.id}/situacao`, { method: 'POST', form: { status: 'trocado' } });
    assert.equal(r.location, '/trocas', 'o que já foi resolvido não muda');
    assert.equal(count(t, 'supplier_credits'), 1);
    r = await t.req(`/trocas/${q.id}/situacao`, { method: 'POST', form: { status: 'trocado' } });
    assert.equal(r.location, '/trocas?ok=trocado');
    r = await t.req(`/trocas/${q.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/trocas', 'resolvida não se apaga');
    r = await t.req(`/trocas/${pao}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/trocas?ok=apagada');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Trocas esperando o fornecedor há mais de 30 dias/);
    r = await t.req('/trocas');
    assert.match(r.text, /Nenhuma troca em aberto/);
  } finally { await t.close(); }
});

test('mercadoria consignada: anotar, vender e devolver, acerto com conta a pagar e aviso de atraso', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/consignado');
    assert.match(r.text, /Nenhuma mercadoria consignada em aberto/);
    for (const form of [{ supplier_name: 'Doces da Vó', name: 'Bolo', qty: '10', unit_cost: '0' }, { supplier_name: 'Doces da Vó', name: '', qty: '10', unit_cost: '5' },
      { supplier_name: 'Doces da Vó', name: 'Bolo', qty: '10', unit_cost: '5', received_on: '2026-12-10', settle_on: '2026-12-01' }]) {
      r = await t.req('/consignado', { method: 'POST', form });
      assert.equal(r.location, '/consignado?erro=1', JSON.stringify(form));
    }
    r = await t.req('/consignado', { method: 'POST', form: { supplier_name: 'Doces da Vó', name: 'Bolo de pote', qty: '10', unit_cost: '8,00', sale: '12,00',
      received_on: '2026-12-01', settle_on: '2026-12-15' } });
    assert.equal(r.location, '/consignado?ok=salvo');
    const c = t.db.prepare('SELECT * FROM consignments').get();
    r = await t.req(`/consignado/${c.id}/movimento`, { method: 'POST', form: { sold: '8', returned: '3' } });
    assert.equal(r.location, '/consignado?erro=movimento', 'não cabe mais do que chegou');
    r = await t.req(`/consignado/${c.id}/movimento`, { method: 'POST', form: { sold: '6', returned: '1' } });
    assert.equal(r.location, '/consignado?ok=movimento');
    assert.deepEqual({ ...t.db.prepare('SELECT sold_qty, returned_qty FROM consignments').get() }, { sold_qty: 6, returned_qty: 1 });
    r = await t.req(`/consignado/${c.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/consignado', 'com movimento não se apaga');
    r = await t.req('/consignado');
    assert.match(r.text, /Bolo de pote/);
    assert.match(r.text, /R\$\s48,00/);
    r = await t.req('/hoje');
    assert.match(r.text, /Acertos de consignado com o dia passado/);

    r = await t.req(`/consignado/${c.id}/acerto`, { method: 'POST', form: { launch: '1', due_on: '2026-12-01' } });
    assert.equal(r.location, '/consignado?erro=acerto');
    r = await t.req(`/consignado/${c.id}/acerto`, { method: 'POST', form: { launch: '1', due_on: '2026-12-22' } });
    assert.equal(r.location, '/consignado?ok=acerto_conta');
    const pay = t.db.prepare('SELECT * FROM payables').get();
    assert.equal(pay.amount_cents, 4800);
    assert.equal(pay.due_on, '2026-12-22');
    assert.equal(pay.supplier_name, 'Doces da Vó');
    const done = t.db.prepare('SELECT * FROM consignments').get();
    assert.equal(done.settled_on, '2026-12-18');
    assert.equal(done.settled_cents, 4800);
    assert.equal(done.payable_id, pay.id);
    assert.ok(did(t, 'consignado_acerto'));
    r = await t.req(`/consignado/${c.id}/movimento`, { method: 'POST', form: { sold: '1' } });
    assert.equal(r.location, '/consignado', 'depois do acerto não muda');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Acertos de consignado com o dia passado/);

    await t.req('/consignado', { method: 'POST', form: { supplier_name: 'Doces da Vó', name: 'Brigadeiro', qty: '20', unit_cost: '1,50' } });
    const b = t.db.prepare("SELECT id FROM consignments WHERE name = 'Brigadeiro'").get().id;
    r = await t.req(`/consignado/${b}/acerto`, { method: 'POST', form: {} });
    assert.equal(r.location, '/consignado?ok=acerto', 'sem venda, acerto sem conta');
    assert.equal(count(t, 'payables'), 1);
    await t.req('/consignado', { method: 'POST', form: { supplier_name: 'Doces da Vó', name: 'Pudim', qty: '2', unit_cost: '9' } });
    const pid = t.db.prepare("SELECT id FROM consignments WHERE name = 'Pudim'").get().id;
    r = await t.req(`/consignado/${pid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/consignado?ok=apagado');
  } finally { await t.close(); }
});

test('reclamações de clientes: anotar, fornecedor do produto, repetidas e resolver', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/reclamacoes');
    assert.match(r.text, /Nenhuma reclamação nos últimos 90 dias/);
    const sid = addSupplier(t, 'Laticínios Bom Leite');
    const queijo = addProduct(t, 'Queijo minas', 'kg', { preferred_supplier_id: sid });
    r = await t.req('/reclamacoes', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/reclamacoes?erro=1');
    r = await t.req('/reclamacoes', { method: 'POST', form: { product_id: String(queijo.id), heard_on: '2026-12-25' } });
    assert.equal(r.location, '/reclamacoes?erro=1');
    for (const [kind, day] of [['estragado', '2026-12-17'], ['sabor', '2026-12-10'], ['estragado', '2026-11-30']]) {
      r = await t.req('/reclamacoes', { method: 'POST', form: { product_id: String(queijo.id), kind, heard_on: day, customer: 'Dona Maria', note: 'Mofado por dentro' } });
      assert.equal(r.location, '/reclamacoes?ok=salva');
    }
    await t.req('/reclamacoes', { method: 'POST', form: { name: 'Pão francês', kind: 'inventado' } });
    const pao = t.db.prepare("SELECT * FROM customer_complaints WHERE name = 'Pão francês'").get();
    assert.equal(pao.kind, 'outro');
    assert.equal(pao.supplier_name, '');
    const q = t.db.prepare("SELECT * FROM customer_complaints WHERE name = 'Queijo minas'").get();
    assert.equal(q.supplier_id, sid, 'sem fornecedor escolhido, usa o fornecedor preferido do produto');
    assert.ok(did(t, 'reclamacao_anotada'));
    r = await t.req('/reclamacoes');
    assert.match(r.text, /Queijo minas/);
    assert.match(r.text, /Laticínios Bom Leite/);
    assert.match(r.text, /Dona Maria/);
    assert.match(r.text, /Queijo minas \(3\)/);
    r = await t.req(`/reclamacoes/${q.id}/resolver`, { method: 'POST', form: { action: 'Trocamos o queijo e avisamos o fornecedor' } });
    assert.equal(r.location, '/reclamacoes?ok=resolvida');
    const res = t.db.prepare('SELECT * FROM customer_complaints WHERE id = ?').get(q.id);
    assert.equal(res.resolved_on, '2026-12-18');
    assert.equal(res.action, 'Trocamos o queijo e avisamos o fornecedor');
    r = await t.req(`/reclamacoes/${pao.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/reclamacoes?ok=apagada');
    assert.equal(count(t, 'customer_complaints'), 3);
  } finally { await t.close(); }
});

test('vale-presente: emitir, procurar pelo código, usar parte, imprimir, cancelar e os limites', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/vales');
    assert.match(r.text, /Nenhum vale ativo/);
    for (const form of [{ amount: '0' }, { amount: '50', expires_on: '2026-12-18' }, { amount: '50', expires_on: '2029-01-01' }]) {
      r = await t.req('/vales', { method: 'POST', form });
      assert.equal(r.location, '/vales?erro=1', JSON.stringify(form));
    }
    r = await t.req('/vales', { method: 'POST', form: { amount: '50,00', kind: 'presente', customer: 'Carla', expires_on: '2027-03-18' } });
    assert.match(r.location, /^\/vales\/\d+\?ok=emitido$/);
    const v = t.db.prepare('SELECT * FROM gift_vouchers').get();
    assert.match(v.code, /^VP-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(v.amount_cents, 5000);
    assert.equal(v.issued_on, '2026-12-18');
    assert.ok(did(t, 'vale_emitido'));
    r = await t.req(r.location);
    assert.match(r.text, new RegExp(v.code));
    assert.match(r.text, /Vale emitido/);
    r = await t.req(`/vales?codigo=${encodeURIComponent(v.code.toLowerCase().replace(/-/g, ' '))}`);
    assert.equal(r.location, `/vales/${v.id}`, 'o código digitado de qualquer jeito acha o vale');
    r = await t.req('/vales?codigo=VP-ZZZZ-ZZZZ');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum vale com esse código/);

    r = await t.req(`/vales/${v.id}/usar`, { method: 'POST', form: { amount: '60,00' } });
    assert.equal(r.location, `/vales/${v.id}?erro=1`, 'mais que o saldo');
    r = await t.req(`/vales/${v.id}/usar`, { method: 'POST', form: { amount: '20,00' } });
    assert.equal(r.location, `/vales/${v.id}?ok=usado`);
    r = await t.req(`/vales/${v.id}`);
    assert.match(r.text, /R\$\s30,00/);
    r = await t.req(`/vales/${v.id}?imprimir=1`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Mercadinho São Jorge/);
    assert.match(r.text, /data-print/);
    r = await t.req('/vales');
    assert.match(r.text, /Carla/);
    await t.req(`/vales/${v.id}/usar`, { method: 'POST', form: { amount: '30,00' } });
    r = await t.req(`/vales/${v.id}/usar`, { method: 'POST', form: { amount: '1,00' } });
    assert.equal(r.location, `/vales/${v.id}?erro=1`, 'vale todo usado não aceita mais');
    assert.equal(count(t, 'gift_voucher_uses'), 2);

    await t.req('/vales', { method: 'POST', form: { amount: '15', kind: 'troca' } });
    const v2 = t.db.prepare("SELECT * FROM gift_vouchers WHERE kind = 'troca'").get();
    assert.notEqual(v2.code, v.code);
    assert.equal(v2.expires_on, null);
    r = await t.req(`/vales/${v2.id}/cancelar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/vales/${v2.id}?ok=cancelado`);
    r = await t.req(`/vales/${v2.id}/usar`, { method: 'POST', form: { amount: '5' } });
    assert.equal(r.location, `/vales/${v2.id}?erro=1`, 'cancelado não aceita uso');
    assert.equal((await t.req('/vales/99999')).status, 404);
  } finally { await t.close(); }
});

test('conferência de preço na gôndola: certo, diferente, oferta vale mais, corrigido e aviso no Hoje', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const cafe = addProduct(t, 'Café', 'pacote', { sale_cents: 1590 });
    const arroz = addProduct(t, 'Arroz', 'pacote', { sale_cents: 2490 });
    const semPreco = addProduct(t, 'Feijão', 'pacote');
    t.db.prepare("INSERT INTO store_promos (account_id, store_id, product_id, promo_cents, starts_on, ends_on) VALUES (?, ?, ?, 2190, '2026-12-15', '2026-12-31')")
      .run(owner(t), store(t), arroz.id);
    let r = await t.req('/conferencia-precos');
    assert.equal(r.status, 200);
    assert.match(r.text, /Café/);
    r = await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(cafe.id), shelf: '0' } });
    assert.equal(r.location, '/conferencia-precos?erro=1');
    r = await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(cafe.id), shelf: '15,90' } });
    assert.match(r.location, /^\/conferencia-precos\?ultima=\d+$/);
    assert.equal(did(t, 'preco_gondola_diferente'), false);
    r = await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(arroz.id), shelf: '24,90' } });
    const check = t.db.prepare('SELECT * FROM shelf_price_checks WHERE product_id = ?').get(arroz.id);
    assert.equal(check.expected_cents, 2190, 'a oferta da loja vale mais que o preço de venda');
    assert.equal(check.promo, 1);
    assert.ok(did(t, 'preco_gondola_diferente'));
    r = await t.req(r.location);
    assert.match(r.text, /R\$\s21,90/);
    await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(semPreco.id), shelf: '8,00' } });
    assert.equal(t.db.prepare('SELECT expected_cents FROM shelf_price_checks WHERE product_id = ?').get(semPreco.id).expected_cents, null);
    r = await t.req('/hoje');
    assert.match(r.text, /Preços da gôndola diferentes do sistema/);
    r = await t.req(`/conferencia-precos/${check.id}/corrigido`, { method: 'POST', form: {} });
    assert.equal(r.location, '/conferencia-precos?ok=corrigido');
    assert.equal(t.db.prepare('SELECT fixed_on FROM shelf_price_checks WHERE id = ?').get(check.id).fixed_on, '2026-12-18');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Preços da gôndola diferentes do sistema/);
  } finally { await t.close(); }
});

test('documentos da loja: anotar, validade sugerida, vencendo no Hoje, renovar e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/documentos-loja');
    assert.match(r.text, /Nenhum documento anotado/);
    r = await t.req('/documentos-loja?tipo=dedetizacao');
    assert.match(r.text, /2027-06-18/, 'dedetização sugere 6 meses');
    for (const form of [{ kind: 'outro', name: '', expires_on: '2027-01-01' }, { kind: 'alvara', expires_on: '' }, { kind: 'alvara', expires_on: '2040-01-01' }]) {
      r = await t.req('/documentos-loja', { method: 'POST', form });
      assert.equal(r.location, '/documentos-loja?erro=1', JSON.stringify(form));
    }
    r = await t.req('/documentos-loja', { method: 'POST', form: { kind: 'alvara', expires_on: '2027-01-05', number: '123/2025' } });
    assert.equal(r.location, '/documentos-loja?ok=salvo');
    await t.req('/documentos-loja', { method: 'POST', form: { kind: 'bombeiros', expires_on: '2028-05-01', store_id: 'todas' } });
    await t.req('/documentos-loja', { method: 'POST', form: { kind: 'extintores', expires_on: '2026-12-01' } });
    const alv = t.db.prepare("SELECT * FROM store_docs WHERE kind = 'alvara'").get();
    assert.equal(alv.name, 'Alvará de funcionamento', 'sem nome, usa o nome do tipo');
    assert.equal(alv.store_id, store(t));
    assert.equal(t.db.prepare("SELECT store_id FROM store_docs WHERE kind = 'bombeiros'").get().store_id, null);
    assert.ok(did(t, 'documento_loja_anotado'));
    r = await t.req('/documentos-loja');
    const order = ['Recarga dos extintores', 'Alvará de funcionamento', 'Bombeiros'].map((x) => r.text.indexOf(x));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'o que vence primeiro vem primeiro');
    r = await t.req('/hoje');
    assert.match(r.text, /Documentos da loja vencidos ou vencendo em 30 dias/);
    r = await t.req(`/documentos-loja/${alv.id}/renovar`, { method: 'POST', form: { expires_on: '2026-12-30' } });
    assert.equal(r.location, '/documentos-loja?erro=1', 'a nova validade é depois da atual');
    r = await t.req(`/documentos-loja/${alv.id}/renovar`, { method: 'POST', form: { expires_on: '2028-01-05', number: '456/2026' } });
    assert.equal(r.location, '/documentos-loja?ok=renovado');
    assert.deepEqual({ ...t.db.prepare('SELECT expires_on, renewed_on, number FROM store_docs WHERE id = ?').get(alv.id) },
      { expires_on: '2028-01-05', renewed_on: '2026-12-18', number: '456/2026' });
    const ext = t.db.prepare("SELECT id FROM store_docs WHERE kind = 'extintores'").get().id;
    r = await t.req(`/documentos-loja/${ext}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/documentos-loja?ok=apagado');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Documentos da loja vencidos ou vencendo em 30 dias/);
  } finally { await t.close(); }
});

test('contas de consumo: anotar, trocar o mês já anotado, comparar com a média e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/consumo');
    assert.match(r.text, /Nenhuma conta anotada nesta loja/);
    assert.match(r.text, /2026-11/, 'o mês sugerido é o anterior');
    for (const form of [{ kind: 'luz', month: '2027-01', amount: '100' }, { kind: 'luz', month: '2026-11', amount: '0' }, { kind: 'inventada', month: '2026-11', amount: '10' },
      { kind: 'luz', month: '2026-11', amount: '10', usage: 'muito' }, { kind: 'luz', month: '2023-01', amount: '10' }]) {
      r = await t.req('/consumo', { method: 'POST', form });
      assert.equal(r.location, '/consumo?erro=1', JSON.stringify(form));
    }
    for (const [month, amount, usage] of [['2026-08', '500,00', '500'], ['2026-09', '500,00', '500'], ['2026-10', '500,00', '500'], ['2026-11', '600,00', '550']]) {
      r = await t.req('/consumo', { method: 'POST', form: { kind: 'luz', month, amount, usage } });
      assert.equal(r.location, '/consumo?ok=salva');
    }
    await t.req('/consumo', { method: 'POST', form: { kind: 'luz', month: '2026-11', amount: '650,00', usage: '600' } });
    assert.equal(count(t, 'utility_bills'), 4, 'o mesmo mês troca o valor');
    assert.equal(t.db.prepare("SELECT amount_cents FROM utility_bills WHERE month = '2026-11'").get().amount_cents, 65000);
    await t.req('/consumo', { method: 'POST', form: { kind: 'internet', month: '2026-11', amount: '99,90', usage: '123' } });
    assert.equal(t.db.prepare("SELECT usage FROM utility_bills WHERE kind = 'internet'").get().usage, null, 'internet não tem consumo');
    assert.ok(did(t, 'conta_consumo_anotada'));
    r = await t.req('/consumo');
    assert.match(r.text, /Energia \(luz\)/);
    assert.match(r.text, /30%/);
    assert.match(r.text, /R\$\s1,08/, 'preço do kWh');
    const net = t.db.prepare("SELECT id FROM utility_bills WHERE kind = 'internet'").get().id;
    r = await t.req(`/consumo/${net}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/consumo?ok=apagada');
    assert.equal(count(t, 'utility_bills'), 4);
  } finally { await t.close(); }
});

test('orçamentos de serviço: criar, anotar propostas, comparar, escolher com conta a pagar e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/orcamentos-servico');
    assert.match(r.text, /Nenhum orçamento de serviço/);
    r = await t.req('/orcamentos-servico', { method: 'POST', form: { title: '' } });
    assert.equal(r.location, '/orcamentos-servico?erro=1');
    r = await t.req('/orcamentos-servico', { method: 'POST', form: { title: 'Conserto do freezer', note: 'Não está gelando' } });
    assert.match(r.location, /^\/orcamentos-servico\/\d+\?ok=criado$/);
    const jp = r.location.split('?')[0];
    r = await t.req(jp);
    assert.match(r.text, /Nenhuma proposta anotada/);
    for (const form of [{ provider: '', amount: '100' }, { provider: 'Zé', amount: '0' }, { provider: 'Zé', amount: '100', days: '2,5' }, { provider: 'Zé', amount: '100', warranty_months: '-1' }]) {
      r = await t.req(`${jp}/propostas`, { method: 'POST', form });
      assert.equal(r.location, `${jp}?erro=proposta`, JSON.stringify(form));
    }
    for (const form of [{ provider: 'Zé Refrigeração', amount: '800,00', days: '5', warranty_months: '3', phone: '(11) 98888-7777' },
      { provider: 'Frio Total', amount: '1.000,00', days: '2', warranty_months: '12', payment: '2x no boleto' }, { provider: 'Gelo Bom', amount: '900' }]) {
      r = await t.req(`${jp}/propostas`, { method: 'POST', form });
      assert.equal(r.location, `${jp}?ok=proposta`);
    }
    r = await t.req(jp);
    assert.match(r.text, /mais barata/);
    assert.match(r.text, /mais rápida/);
    assert.match(r.text, /mais garantia/);
    assert.ok(r.text.indexOf('Zé Refrigeração') < r.text.indexOf('Gelo Bom') && r.text.indexOf('Gelo Bom') < r.text.indexOf('Frio Total'), 'da mais barata para a mais cara');
    r = await t.req('/orcamentos-servico');
    assert.match(r.text, /Conserto do freezer/);
    const bids = t.db.prepare('SELECT * FROM service_bids ORDER BY id').all();
    assert.equal(bids[1].amount_cents, 100000);
    assert.equal(bids[2].days, null);
    r = await t.req(`${jp}/propostas/${bids[2].id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `${jp}?ok=proposta_apagada`);
    r = await t.req(`${jp}/escolher`, { method: 'POST', form: { bid_id: '99999' } });
    assert.equal(r.location, `${jp}?erro=escolher`);
    r = await t.req(`${jp}/escolher`, { method: 'POST', form: { bid_id: String(bids[1].id), launch: '1', due_on: '2026-12-28' } });
    assert.equal(r.location, `${jp}?ok=escolhida_conta`);
    const pay = t.db.prepare('SELECT * FROM payables').get();
    assert.deepEqual({ supplier: pay.supplier_name, amount: pay.amount_cents, due: pay.due_on, desc: pay.description },
      { supplier: 'Frio Total', amount: 100000, due: '2026-12-28', desc: 'Serviço: Conserto do freezer' });
    assert.ok(did(t, 'servico_escolhido'));
    r = await t.req(`${jp}/propostas`, { method: 'POST', form: { provider: 'Outro', amount: '10' } });
    assert.equal(r.location, `${jp}?erro=proposta`, 'depois de escolher não entra proposta nova');
    r = await t.req(`${jp}/escolher`, { method: 'POST', form: { bid_id: String(bids[0].id) } });
    assert.equal(r.location, jp, 'já escolhida');
    assert.equal(count(t, 'payables'), 1);
    r = await t.req(`${jp}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/orcamentos-servico?ok=apagado');
    assert.equal(count(t, 'service_bids'), 0, 'propostas vão junto');
    assert.equal(count(t, 'payables'), 1, 'a conta lançada fica');
  } finally { await t.close(); }
});

test('reajuste em lote: prévia por categoria, arredondar, aplicar, aviso abaixo do custo e desfazer', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    addProduct(t, 'Refrigerante', 'fardo', { sale_cents: 1000, category: 'Bebidas' });
    addProduct(t, 'Suco', 'caixa', { sale_cents: 450, category: 'Bebidas' });
    addProduct(t, 'Sabão', 'caixa', { sale_cents: 800, category: 'Limpeza' });
    addProduct(t, 'Sem preço', 'pacote', { category: 'Bebidas' });
    history(t, { name: 'Suco', unit: 'caixa', qty: 1, price: 500, at: '2026-12-01 10:00:00' });
    let r = await t.req('/precos-venda/reajuste');
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /class="error"/);
    for (const q of ['pct=0', 'pct=abc', 'pct=-60', 'pct=5&categoria=Inventada']) {
      r = await t.req(`/precos-venda/reajuste?${q}`);
      assert.match(r.text, /Escreva a porcentagem do reajuste/, q);
    }
    r = await t.req('/precos-venda/reajuste?pct=5&categoria=Bebidas&arredondar=90');
    assert.match(r.text, /Refrigerante/);
    assert.match(r.text, /R\$\s10,90/);
    assert.match(r.text, /R\$\s4,90/);
    assert.match(r.text, /abaixo do custo/);
    assert.doesNotMatch(r.text, /Sabão/);
    r = await t.req('/precos-venda/reajuste?pct=%E2%88%923');
    assert.doesNotMatch(r.text, /Escreva a porcentagem do reajuste/, 'aceita o sinal de menos de verdade');

    r = await t.req('/precos-venda/reajuste', { method: 'POST', form: { pct: '0', categoria: 'Bebidas' } });
    assert.equal(r.location, '/precos-venda/reajuste?pct=x');
    r = await t.req('/precos-venda/reajuste', { method: 'POST', form: { pct: '5', categoria: 'Bebidas', arredondar: '90' } });
    assert.equal(r.location, '/precos-venda/reajuste?ok=aplicado&n=2');
    assert.equal(product(t, 'Refrigerante').sale_cents, 1090);
    assert.equal(product(t, 'Suco').sale_cents, 490);
    assert.equal(product(t, 'Sabão').sale_cents, 800);
    const adj = t.db.prepare('SELECT * FROM price_adjustments').get();
    assert.equal(adj.label, 'Bebidas');
    assert.equal(adj.pct, 5);
    assert.equal(JSON.parse(adj.changes).length, 2);
    assert.ok(did(t, 'reajuste_lote'));
    r = await t.req('/precos-venda/reajuste?ok=aplicado&n=2');
    assert.match(r.text, /Reajuste aplicado em 2 produtos/);

    t.db.prepare("UPDATE products SET sale_cents = 1200 WHERE name = 'Refrigerante'").run();
    r = await t.req(`/precos-venda/reajuste/${adj.id}/desfazer`, { method: 'POST', form: {} });
    assert.equal(r.location, '/precos-venda/reajuste?ok=desfeito&n=1&k=1');
    assert.equal(product(t, 'Suco').sale_cents, 450, 'voltou');
    assert.equal(product(t, 'Refrigerante').sale_cents, 1200, 'mudado depois, fica como está');
    r = await t.req('/precos-venda/reajuste?ok=desfeito&n=1&k=1');
    assert.match(r.text, /1 preço voltou/);
    assert.match(r.text, /1 produto ficou como está/);
    r = await t.req(`/precos-venda/reajuste/${adj.id}/desfazer`, { method: 'POST', form: {} });
    assert.equal(r.location, '/precos-venda/reajuste', 'não desfaz duas vezes');
    assert.equal(product(t, 'Suco').sale_cents, 450);
    addProduct(t, 'Bala', 'unidade', { sale_cents: 90, category: 'Doces' });
    r = await t.req('/precos-venda/reajuste', { method: 'POST', form: { pct: '0,1', categoria: 'Doces' } });
    assert.equal(r.location, '/precos-venda/reajuste?ok=nada', '0,1% não muda R$ 0,90');
  } finally { await t.close(); }
});

test('fechamento do caixa: despesas em dinheiro entram, falta, corrigir o dia e o resumo do mês', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/fechamento-caixa');
    assert.equal(r.status, 200);
    await t.req('/despesas', { method: 'POST', form: { description: 'Gelo', amount: '30,00', method: 'dinheiro' } });
    await t.req('/despesas', { method: 'POST', form: { description: 'Detergente', amount: '12,00', method: 'pix' } });
    for (const form of [{ day: '2026-12-18', opening: '100' }, { day: '2026-12-19', counted: '10' }, { day: '2026-12-18', counted: '10', opening: '-5' }]) {
      r = await t.req('/fechamento-caixa', { method: 'POST', form });
      assert.match(r.location, /^\/fechamento-caixa\?erro=1/, JSON.stringify(form));
    }
    r = await t.req('/fechamento-caixa', { method: 'POST', form: { day: '2026-12-18', opening: '100,00', cash_sales: '850,00', withdrawals: '500,00', counted: '415,00' } });
    assert.equal(r.location, '/fechamento-caixa?ok=salvo&dia=2026-12-18');
    const row = t.db.prepare('SELECT * FROM cash_closings').get();
    assert.equal(row.expenses_cents, 3000, 'só a despesa em dinheiro sai da gaveta');
    assert.ok(did(t, 'caixa_fechado'));
    r = await t.req(r.location);
    assert.match(r.text, /R\$\s420,00/, 'devia ter 100 + 850 − 500 − 30');
    assert.match(r.text, /R\$\s5,00/);
    assert.match(r.text, /falt/i);
    r = await t.req('/fechamento-caixa', { method: 'POST', form: { day: '2026-12-18', opening: '100,00', cash_sales: '850,00', withdrawals: '500,00', counted: '420,00' } });
    assert.equal(count(t, 'cash_closings'), 1, 'o mesmo dia é corrigido');
    assert.equal(t.db.prepare('SELECT counted_cents FROM cash_closings').get().counted_cents, 42000);
    await t.req('/fechamento-caixa', { method: 'POST', form: { day: '2026-12-17', opening: '100', cash_sales: '300', counted: '410' } });
    r = await t.req('/fechamento-caixa?dia=2026-12-17');
    assert.match(r.text, /sobr/i);
    assert.match(r.text, /R\$\s10,00/);
    r = await t.req('/fechamento-caixa?dia=2030-01-01');
    assert.equal(r.status, 200, 'dia inválido volta para hoje');
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const sid = addSupplier(t, 'Fornecedor secreto');
    const p = addProduct(t, 'Produto secreto', 'pacote', { sale_cents: 1000 });
    await t.req('/trocas', { method: 'POST', form: { supplier_id: String(sid), product_id: String(p.id), qty: '1', unit_price: '5' } });
    await t.req('/consignado', { method: 'POST', form: { supplier_id: String(sid), name: 'Bolo secreto', qty: '5', unit_cost: '5' } });
    await t.req('/reclamacoes', { method: 'POST', form: { product_id: String(p.id), customer: 'Cliente secreto' } });
    await t.req('/vales', { method: 'POST', form: { amount: '10', customer: 'Cliente secreto' } });
    await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(p.id), shelf: '12' } });
    await t.req('/documentos-loja', { method: 'POST', form: { kind: 'outro', name: 'Documento secreto', expires_on: '2027-01-01' } });
    await t.req('/consumo', { method: 'POST', form: { kind: 'luz', month: '2026-11', amount: '777,77' } });
    await t.req('/orcamentos-servico', { method: 'POST', form: { title: 'Serviço secreto' } });
    await t.req('/fechamento-caixa', { method: 'POST', form: { day: '2026-12-18', counted: '777,77' } });
    const id = (table) => t.db.prepare(`SELECT id FROM ${table}`).get().id;
    const [ret, con, comp, vale, chk, doc, bill, job] = ['supplier_returns', 'consignments', 'customer_complaints', 'gift_vouchers', 'shelf_price_checks', 'store_docs',
      'utility_bills', 'service_jobs'].map(id);
    const code = t.db.prepare('SELECT code FROM gift_vouchers').get().code;

    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    for (const p0 of ['/trocas', '/consignado', '/reclamacoes', '/vales', '/conferencia-precos', '/documentos-loja', '/consumo', '/orcamentos-servico',
      '/precos-venda/reajuste', '/precos-venda/reajuste?pct=10', '/fechamento-caixa', '/hoje']) {
      const r = await other(p0);
      assert.equal(r.status, 200, p0);
      assert.doesNotMatch(r.text, /secret|777,77/i, p0);
    }
    let r = await other(`/vales?codigo=${code}`);
    assert.equal(r.status, 200, 'o código de outra conta não acha nada');
    for (const p0 of [`/vales/${vale}`, `/orcamentos-servico/${job}`]) assert.equal((await other(p0)).status, 404, p0);
    for (const [p0, form] of [[`/trocas/${ret}/situacao`, { status: 'recusado' }], [`/trocas/${ret}/apagar`, {}], [`/consignado/${con}/movimento`, { sold: '1' }],
      [`/consignado/${con}/acerto`, {}], [`/consignado/${con}/apagar`, {}], [`/reclamacoes/${comp}/resolver`, {}], [`/reclamacoes/${comp}/apagar`, {}],
      [`/vales/${vale}/usar`, { amount: '1' }], [`/vales/${vale}/cancelar`, {}], [`/conferencia-precos/${chk}/corrigido`, {}], [`/documentos-loja/${doc}/renovar`, { expires_on: '2030-01-01' }],
      [`/documentos-loja/${doc}/apagar`, {}], [`/consumo/${bill}/apagar`, {}], [`/orcamentos-servico/${job}/propostas`, { provider: 'X', amount: '1' }],
      [`/orcamentos-servico/${job}/apagar`, {}]]) {
      assert.equal((await other(p0, { method: 'POST', form })).status, 404, p0);
    }
    r = await other('/conferencia-precos', { method: 'POST', form: { product_id: String(p.id), shelf: '1' } });
    assert.equal(r.location, '/conferencia-precos?erro=1', 'produto de outra conta não entra');
    r = await other('/trocas', { method: 'POST', form: { supplier_id: String(sid), product_id: String(p.id), qty: '1' } });
    assert.equal(r.location, '/trocas?erro=1', 'fornecedor e produto de outra conta não entram');
    await other('/precos-venda/reajuste', { method: 'POST', form: { pct: '50' } });
    assert.equal(product(t, 'Produto secreto').sale_cents, 1000);
    for (const table of ['supplier_returns', 'consignments', 'customer_complaints', 'gift_vouchers', 'shelf_price_checks', 'store_docs', 'utility_bills', 'service_jobs', 'cash_closings']) {
      assert.equal(count(t, table), 1, table);
    }
    assert.equal(count(t, 'gift_voucher_uses'), 0);
    assert.equal(count(t, 'service_bids'), 0);
    assert.equal(t.db.prepare('SELECT status FROM supplier_returns').get().status, 'aguardando');
  } finally { await t.close(); }
});

test('quem só lê vê as telas e não muda nada; acertos, vales e reajuste são de quem aprova', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const sid = addSupplier(t, 'Santa Rita');
    addProduct(t, 'Café', 'pacote', { sale_cents: 1000 });
    await t.req('/consignado', { method: 'POST', form: { supplier_id: String(sid), name: 'Bolo', qty: '5', unit_cost: '5' } });
    await t.req('/vales', { method: 'POST', form: { amount: '10' } });
    await t.req('/orcamentos-servico', { method: 'POST', form: { title: 'Pintura' } });
    const job = t.db.prepare('SELECT id FROM service_jobs').get().id;
    await t.req(`/orcamentos-servico/${job}/propostas`, { method: 'POST', form: { provider: 'Pintor', amount: '500' } });
    const bid = t.db.prepare('SELECT id FROM service_bids').get().id;
    const con = t.db.prepare('SELECT id FROM consignments').get().id;
    const vale = t.db.prepare('SELECT id FROM gift_vouchers').get().id;
    await t.req('/equipe/convites', { method: 'POST', form: { name: 'Bia', email: 'bia@x.com', role: 'leitura', store_id: '' } });
    const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('bia@x.com').token;
    const b = t.browser();
    let r = await b(`/convite/${token}`, { method: 'POST', form: { name: 'Bia', password: 'senha-da-pessoa' } });
    assert.equal(r.location, '/cotacoes');
    for (const p0 of ['/trocas', '/consignado', '/reclamacoes', '/vales', `/vales/${vale}`, '/conferencia-precos', '/documentos-loja', '/consumo', '/orcamentos-servico',
      `/orcamentos-servico/${job}`, '/precos-venda/reajuste', '/precos-venda/reajuste?pct=10', '/fechamento-caixa']) {
      r = await b(p0);
      assert.equal(r.status, 200, p0);
    }
    for (const [p0, form] of [['/trocas', { supplier_id: String(sid), name: 'X', qty: '1' }], ['/consignado', { supplier_id: String(sid), name: 'X', qty: '1', unit_cost: '1' }],
      [`/consignado/${con}/acerto`, {}], ['/reclamacoes', { name: 'X' }], ['/vales', { amount: '10' }], [`/vales/${vale}/usar`, { amount: '1' }], [`/vales/${vale}/cancelar`, {}],
      ['/documentos-loja', { kind: 'alvara', expires_on: '2027-01-01' }], ['/consumo', { kind: 'luz', month: '2026-11', amount: '10' }],
      ['/orcamentos-servico', { title: 'X' }], [`/orcamentos-servico/${job}/escolher`, { bid_id: String(bid) }], ['/precos-venda/reajuste', { pct: '10' }],
      ['/fechamento-caixa', { day: '2026-12-18', counted: '10' }]]) {
      r = await b(p0, { method: 'POST', form });
      assert.equal(r.status, 403, p0);
    }
    assert.equal(count(t, 'consignments'), 1);
    assert.equal(t.db.prepare('SELECT settled_on FROM consignments').get().settled_on, null);
    assert.equal(count(t, 'gift_vouchers'), 1);
    assert.equal(count(t, 'gift_voucher_uses'), 0);
    assert.equal(t.db.prepare('SELECT chosen_bid_id FROM service_jobs').get().chosen_bid_id, null);
    assert.equal(product(t, 'Café').sale_cents, 1000);
    for (const table of ['supplier_returns', 'customer_complaints', 'store_docs', 'utility_bills', 'cash_closings', 'price_adjustments']) assert.equal(count(t, table), 0, table);
  } finally { await t.close(); }
});

test('a conta mostra os links da décima quinta rodada e exportar os dados traz o que é dela', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/conta');
    for (const href of ['/trocas', '/consignado', '/reclamacoes', '/vales', '/conferencia-precos', '/documentos-loja', '/consumo', '/orcamentos-servico',
      '/precos-venda/reajuste', '/fechamento-caixa']) assert.match(r.text, new RegExp(`href="${href.replace(/\//g, '\\/')}"`), href);
    const sid = addSupplier(t, 'Santa Rita');
    const p = addProduct(t, 'Café', 'pacote', { sale_cents: 1000, category: 'Mercearia' });
    await t.req('/trocas', { method: 'POST', form: { supplier_id: String(sid), product_id: String(p.id), qty: '2', unit_price: '5' } });
    await t.req('/consignado', { method: 'POST', form: { supplier_id: String(sid), name: 'Bolo', qty: '5', unit_cost: '5' } });
    await t.req('/reclamacoes', { method: 'POST', form: { product_id: String(p.id), kind: 'sabor' } });
    await t.req('/vales', { method: 'POST', form: { amount: '25' } });
    const vale = t.db.prepare('SELECT id FROM gift_vouchers').get().id;
    await t.req(`/vales/${vale}/usar`, { method: 'POST', form: { amount: '5' } });
    await t.req('/conferencia-precos', { method: 'POST', form: { product_id: String(p.id), shelf: '11' } });
    await t.req('/documentos-loja', { method: 'POST', form: { kind: 'alvara', expires_on: '2027-06-01' } });
    await t.req('/consumo', { method: 'POST', form: { kind: 'agua', month: '2026-11', amount: '80', usage: '12' } });
    await t.req('/orcamentos-servico', { method: 'POST', form: { title: 'Pintura' } });
    const job = t.db.prepare('SELECT id FROM service_jobs').get().id;
    await t.req(`/orcamentos-servico/${job}/propostas`, { method: 'POST', form: { provider: 'Pintor', amount: '500' } });
    await t.req('/precos-venda/reajuste', { method: 'POST', form: { pct: '10' } });
    await t.req('/fechamento-caixa', { method: 'POST', form: { day: '2026-12-18', counted: '50' } });
    const data = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(data.trocas_com_fornecedor[0].qty, 2);
    assert.equal(data.mercadoria_consignada[0].name, 'Bolo');
    assert.equal(data.reclamacoes_de_clientes[0].kind, 'sabor');
    assert.equal(data.vales[0].amount_cents, 2500);
    assert.deepEqual(data.vales[0].usos.map((u) => u.amount_cents), [500]);
    assert.equal(data.conferencia_de_precos[0].shelf_cents, 1100);
    assert.equal(data.documentos_da_loja[0].kind, 'alvara');
    assert.equal(data.contas_de_consumo[0].usage, 12);
    assert.equal(data.orcamentos_de_servico[0].propostas[0].provider, 'Pintor');
    assert.deepEqual(data.reajustes_de_preco[0].changes, [{ id: p.id, name: 'Café', old: 1000, next: 1100 }]);
    assert.equal(data.fechamentos_do_caixa[0].counted_cents, 5000);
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

test('migração 21: um banco da versão 20 passa para a 21 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig21-'));
  const file = path.join(dir, 'v20.db');
  try {
    const old = buildAt(file, 20);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    const sup = old.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Santa Rita', '11999998888')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents, category, location) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990, 'Mercearia', 'Corredor 1')").run(acc);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO supplier_credits (account_id, store_id, supplier_id, supplier_name, amount_cents, reason) VALUES (?, ?, ?, 'Santa Rita', 300, 'Troca')").run(acc, st, sup);
    old.prepare("INSERT INTO cash_expenses (account_id, store_id, spent_on, description, amount_cents) VALUES (?, ?, '2026-12-18', 'Gelo', 1500)").run(acc, st);
    old.prepare("INSERT INTO kits (account_id, name) VALUES (?, 'Cesta')").run(acc);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(MIGRATIONS.length, 21);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
      assert.deepEqual(Object.keys(after[0] || {}), Object.keys(rows[0] || {}), `${name}: nenhuma coluna nova`);
    }
    for (const n of ['supplier_returns', 'consignments', 'customer_complaints', 'gift_vouchers', 'gift_voucher_uses', 'shelf_price_checks', 'store_docs', 'utility_bills',
      'service_jobs', 'service_bids', 'price_adjustments', 'cash_closings']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (20) funciona nas telas da décima quinta rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig21b-'));
  const file = path.join(dir, 'v20.db');
  try {
    buildAt(file, 20).close();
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
      let r = await go('/vales', { amount: '20' });
      assert.match(r.location, /^\/vales\/\d+\?ok=emitido$/);
      const valePath = r.location.split('?')[0];
      r = await go('/orcamentos-servico', { title: 'Pintura' });
      const jobPath = r.location.split('?')[0];
      r = await go('/fechamento-caixa', { day: '2026-12-18', counted: '10' });
      assert.equal(r.location, '/fechamento-caixa?ok=salvo&dia=2026-12-18');
      for (const p of ['/trocas', '/consignado', '/reclamacoes', '/vales', valePath, `${valePath}?imprimir=1`, '/conferencia-precos', '/documentos-loja', '/consumo',
        '/orcamentos-servico', jobPath, '/precos-venda/reajuste', '/precos-venda/reajuste?pct=5', '/fechamento-caixa', '/hoje', '/conta', '/produtos', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((res) => server.close(res));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
