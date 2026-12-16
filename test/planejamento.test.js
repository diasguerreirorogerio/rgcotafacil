'use strict';
// Décima rodada, pelo servidor de verdade: encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com
// fornecedor, tempo de resposta, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar antes e compras por
// pessoa. No fim, a migração 16 num banco da versão anterior (15) e as telas novas num banco que veio da versão do servidor (15).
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
// 16/12/2026, quarta-feira, meio-dia em Brasília.
const NOW = '2026-12-16T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL').get().id;
const store = (t) => t.db.prepare('SELECT id FROM stores').get().id;
const supplierId = (t, name) => t.db.prepare('SELECT id FROM suppliers WHERE name = ?').get(name).id;
const bought = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita' }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, 'Compra', ?, ?, ?, ?, ?, ?, 1, ?)`).run(owner(t), store(t), itemKey(name, unit), name, unit, qty, supplier, price, at);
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

test('encomendas de clientes: anotar, pôr na lista de faltas, chegou com o aviso pronto, entregar e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/encomendas');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>Encomendas de clientes<\/h1>/);
    assert.match(r.text, /Nenhuma encomenda em aberto/);

    r = await t.req('/encomendas', { method: 'POST', form: { customer: '', name: 'Bolo', qty: '1', unit: 'unidade' } });
    assert.equal(r.location, '/encomendas?erro=1');
    r = await t.req('/encomendas', { method: 'POST', form: { customer: 'Maria', name: 'Bolo', qty: '1', unit: 'unidade', price: '50,00', deposit: '80,00' } });
    assert.equal(r.location, '/encomendas?erro=1', 'sinal maior que o valor');
    r = await t.req('/encomendas', { method: 'POST', form: { customer: 'Maria Souza', phone: '(11) 98888-7777', name: 'Bolo de aniversário 2 kg', qty: '1', unit: 'unidade', price: '80,00', deposit: '30,00', needed_by: '2026-12-20', note: 'Parabéns, Ana' } });
    assert.equal(r.location, '/encomendas?ok=salva');
    const c = t.db.prepare('SELECT * FROM customer_orders').get();
    assert.equal(c.price_cents, 8000);
    assert.equal(c.deposit_cents, 3000);
    assert.equal(c.status, 'aberta');
    assert.equal(c.store_id, store(t));
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'encomenda_anotada'").get());

    r = await t.req('/encomendas?ok=salva');
    assert.match(r.text, /Encomenda anotada\./);
    assert.match(r.text, /Maria Souza/);
    assert.match(r.text, /falta R\$\s50,00/);
    assert.match(r.text, /Pôr na lista de faltas/);

    r = await t.req(`/encomendas/${c.id}/faltas`, { method: 'POST' });
    assert.equal(r.location, `/encomendas?ok=faltas#encomenda-${c.id}`);
    await t.req(`/encomendas/${c.id}/faltas`, { method: 'POST' });
    const notes = t.db.prepare('SELECT * FROM shopping_notes').all();
    assert.equal(notes.length, 1, 'não duplica');
    assert.equal(notes[0].name, 'Bolo de aniversário 2 kg');
    assert.equal(notes[0].note, 'Encomenda de Maria Souza');
    r = await t.req('/encomendas');
    assert.match(r.text, /Já está na lista de faltas/);

    r = await t.req(`/encomendas/${c.id}/situacao`, { method: 'POST', form: { status: 'voando' } });
    assert.equal(r.location, '/encomendas?erro=1');
    r = await t.req(`/encomendas/${c.id}/situacao`, { method: 'POST', form: { status: 'chegou' } });
    assert.equal(r.location, `/encomendas?ok=situacao#encomenda-${c.id}`);
    assert.ok(t.db.prepare('SELECT arrived_at FROM customer_orders').get().arrived_at);
    r = await t.req('/encomendas');
    assert.match(r.text, /Copiar aviso ao cliente/);
    assert.match(r.text, /Olá, Maria! Aqui é do Mercadinho São Jorge\./);
    assert.match(r.text, /Falta pagar R\$\s50,00\./);
    assert.match(r.text, /href="https:\/\/wa\.me\/5511988887777\?text=/);
    r = await t.req('/hoje');
    assert.match(r.text, /Encomendas de clientes que chegaram e esperam o cliente/);

    r = await t.req(`/encomendas/${c.id}/situacao`, { method: 'POST', form: { status: 'entregue' } });
    const done = t.db.prepare('SELECT status, closed_at FROM customer_orders').get();
    assert.equal(done.status, 'entregue');
    assert.ok(done.closed_at);
    r = await t.req('/encomendas');
    assert.match(r.text, /Últimas entregues ou canceladas \(1\)/);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Encomendas de clientes que chegaram/);

    // Quem só vê não anota; quem compra apaga só o que anotou.
    const viewer = await teamMember(t, { name: 'Vera', email: 'vera@x.com', role: 'leitura' });
    r = await viewer('/encomendas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Seu acesso é só de leitura/);
    r = await viewer('/encomendas', { method: 'POST', form: { customer: 'X', name: 'Y', qty: '1', unit: 'unidade' } });
    assert.notEqual(r.location, '/encomendas?ok=salva');
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@x.com', role: 'comprador' });
    r = await buyer(`/encomendas/${c.id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`/encomendas/${c.id}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/encomendas?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM customer_orders').get().c, 0);

    // Outra conta não vê nem mexe.
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Outra loja');
    await t.req('/encomendas', { method: 'POST', form: { customer: 'João', name: 'Peru', qty: '3', unit: 'kg' } });
    const j = t.db.prepare('SELECT id FROM customer_orders').get();
    r = await other(`/encomendas/${j.id}/situacao`, { method: 'POST', form: { status: 'cancelada' } });
    assert.equal(r.status, 404);
    r = await other('/encomendas');
    assert.doesNotMatch(r.text, /João/);
  } finally { await t.close(); }
});

test('recebimento com temperatura: anotar no pedido entregue, problemas pelo limite e a lista para a vigilância', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Frios', items: ITEMS, answers: ANSWERS() });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(boa.id);
    let r = await t.req(`${a.qPath}/pedidos`);
    assert.doesNotMatch(r.text, /Anotar o recebimento/, 'pedido só enviado ainda não tem recebimento');
    r = await t.req(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: '5' } });
    assert.equal(r.location, `${a.qPath}/pedidos?erro=recebimento#pedido-${boa.id}`);

    await t.req(`${a.qPath}/pedidos/${order.id}/entregue`, { method: 'POST' });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Anotar o recebimento \(temperatura e condições\)/);
    r = await t.req('/recebimentos');
    assert.match(r.text, /Entregas sem anotação<\/h2>/);

    r = await t.req(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: 'gelado' } });
    assert.equal(r.location, `${a.qPath}/pedidos?erro=temperatura#pedido-${boa.id}`);
    r = await t.req(`${a.qPath}/pedidos?erro=temperatura`);
    assert.match(r.text, /Confira as temperaturas/);
    r = await t.req(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: '9,5', frozen_temp: '-18', vehicle: 'sim', packaging: 'nao', driver: 'Zé', note: 'caixa amassada' } });
    assert.equal(r.location, `${a.qPath}/pedidos?ok=recebimento#pedido-${boa.id}`);
    let rec = t.db.prepare('SELECT * FROM order_receipts').get();
    assert.equal(rec.cold_temp, 9.5);
    assert.equal(rec.frozen_temp, -18);
    assert.equal(rec.vehicle_ok, 1);
    assert.equal(rec.packaging_ok, 0);
    assert.equal(rec.problems, 'refrigerados a 9,5 °C (limite 7 °C); embalagens danificadas ou abertas');
    assert.match(t.db.prepare("SELECT detail FROM activity WHERE action = 'recebimento_registrado'").get().detail, /Boa Vista: refrigerados a 9,5/);
    r = await t.req(`${a.qPath}/pedidos?ok=recebimento`);
    assert.match(r.text, /Recebimento anotado\./);
    assert.match(r.text, /com problema: refrigerados a 9,5 °C/);

    // Corrigir troca o registro, não duplica.
    await t.req(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: '4', frozen_temp: '-18', vehicle: 'sim', packaging: 'sim' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM order_receipts').get().c, 1);
    rec = t.db.prepare('SELECT * FROM order_receipts').get();
    assert.equal(rec.problems, '');
    r = await t.req('/recebimentos');
    assert.match(r.text, /<h1>Recebimento de mercadorias<\/h1>/);
    assert.match(r.text, /Boa Vista/);
    assert.match(r.text, /4 °C/);
    assert.match(r.text, /Tudo certo/);
    assert.doesNotMatch(r.text, /Entregas sem anotação<\/h2>/);

    // Limites: só quem aprova muda; o novo limite vale para os próximos.
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@x.com', role: 'comprador' });
    r = await buyer('/recebimentos/limites', { method: 'POST', form: { cold_max: '3', frozen_max: '-15' } });
    assert.equal(r.status, 403);
    r = await t.req('/recebimentos/limites', { method: 'POST', form: { cold_max: '-20', frozen_max: '-15' } });
    assert.equal(r.location, '/recebimentos?erro=1');
    r = await t.req('/recebimentos/limites', { method: 'POST', form: { cold_max: '3', frozen_max: '-15' } });
    assert.equal(r.location, '/recebimentos?ok=1');
    assert.deepEqual(t.db.prepare('SELECT cold_max, frozen_max FROM users WHERE id = ?').get(owner(t)), { cold_max: 3, frozen_max: -15 });
    await t.req(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: '4' } });
    assert.match(t.db.prepare('SELECT problems FROM order_receipts').get().problems, /limite 3 °C/);

    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Outra');
    r = await other(`/pedidos/${order.id}/recebimento`, { method: 'POST', form: { cold_temp: '1' } });
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('visitas de vendedores e metas com fornecedor: agenda, Hoje, ficha do fornecedor e andamento da meta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Boa Vista', phone: '' } });
    const santa = supplierId(t, 'Santa Rita');
    const boa = supplierId(t, 'Boa Vista');

    let r = await t.req('/visitas');
    assert.match(r.text, /<h1>Visitas de vendedores<\/h1>/);
    r = await t.req('/visitas', { method: 'POST', form: { supplier_id: String(santa), day: '2026-12-20' } });
    assert.equal(r.location, '/visitas?erro=1', 'visita no futuro');
    r = await t.req('/visitas', { method: 'POST', form: { supplier_id: String(santa), day: '2026-12-09', next_on: '2026-12-01' } });
    assert.equal(r.location, '/visitas?erro=1', 'volta antes da visita');
    r = await t.req('/visitas', { method: 'POST', form: { supplier_id: String(santa), day: '2026-12-09', next_on: '2026-12-16', contact: 'Paulo', note: 'Oferta de leite' } });
    assert.equal(r.location, '/visitas?ok=salva');
    r = await t.req('/visitas', { method: 'POST', form: { supplier_id: String(boa), day: '2026-12-02', next_on: '2026-12-10' } });
    r = await t.req('/visitas');
    assert.match(r.text, /Santa Rita<\/b><\/a>\s*<span class="mute">16\/12\/2026 · Paulo<\/span><span class="badge ok">hoje<\/span>/);
    assert.match(r.text, /Ficaram de voltar e não voltaram/);
    assert.match(r.text, /era 10\/12\/2026/);
    r = await t.req('/hoje');
    assert.match(r.text, /Visitas de vendedores marcadas para hoje/);

    // Pela ficha do fornecedor, volta para a ficha.
    r = await t.req('/visitas', { method: 'POST', form: { supplier_id: String(boa), day: '2026-12-16', next_on: '2026-12-23', volta: 'ficha' } });
    assert.equal(r.location, `/fornecedores/${boa}#visitas`);
    r = await t.req(`/fornecedores/${boa}`);
    assert.match(r.text, /id="visitas"/);
    assert.match(r.text, /Volta em 23\/12\/2026/);
    r = await t.req('/visitas');
    assert.doesNotMatch(r.text, /Ficaram de voltar/, 'a visita nova resolve o atraso');

    // Metas: pedidos enviados no período mais notas sem pedido.
    r = await t.req('/metas', { method: 'POST', form: { supplier_id: String(santa), starts_on: '2026-12-01', ends_on: '2026-11-01', target: '1000' } });
    assert.equal(r.location, '/metas?erro=1');
    r = await t.req('/metas', { method: 'POST', form: { supplier_id: String(santa), starts_on: '2026-12-01', ends_on: '2026-12-31', target: '1.000,00', reward: '2% de bônus' } });
    assert.equal(r.location, '/metas?ok=salva');
    const q = t.db.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'X', ?, 'encerrada')").run(owner(t), store(t)).lastInsertRowid;
    const inv = t.db.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tk1', '2026-12-02 10:00:00')").run(q, santa).lastInsertRowid;
    t.db.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents, sent_at) VALUES (?, ?, ?, 30000, '2026-12-05 12:00:00')").run(q, inv, santa);
    const inv2 = t.db.prepare("INSERT INTO invites (quote_id, supplier_id, token) VALUES (?, ?, 'tk2')").run(q, boa).lastInsertRowid;
    t.db.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents, sent_at) VALUES (?, ?, ?, 99000, '2026-12-05 12:00:00')").run(q, inv2, boa);
    t.db.prepare("INSERT INTO nfe_imports (account_id, supplier_id, issued_at, total_cents, status) VALUES (?, ?, '2026-12-10 12:00:00', 10000, 'importada')").run(owner(t), santa);
    t.db.prepare("INSERT INTO nfe_imports (account_id, supplier_id, issued_at, total_cents, status) VALUES (?, ?, '2026-11-10 12:00:00', 50000, 'importada')").run(owner(t), santa);
    r = await t.req('/metas');
    assert.match(r.text, /<h1>Metas com fornecedores<\/h1>/);
    assert.match(r.text, /R\$\s400,00 de R\$\s1\.000,00 \(40%\)/);
    assert.match(r.text, /Abaixo do ritmo/);
    assert.match(r.text, /Faltam R\$\s600,00/);
    assert.match(r.text, /prêmio: 2% de bônus/);
    r = await t.req(`/fornecedores/${santa}`);
    assert.match(r.text, /id="metas"/);
    assert.match(r.text, /R\$\s400,00 de R\$\s1\.000,00/);
    const tid = t.db.prepare('SELECT id FROM supplier_targets').get().id;
    r = await t.req(`/metas/${tid}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/metas?ok=apagada');
  } finally { await t.close(); }
});

test('tempo de resposta e compras por pessoa: pelos convites e pedidos do período', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    t.db.prepare("UPDATE quotes SET created_at = '2026-12-10 12:00:00' WHERE id = ?").run(a.quoteId);
    t.db.prepare("UPDATE invites SET responded_at = '2026-12-10 15:00:00' WHERE id = ?").run(inviteOf(t, a.quoteId, 'Santa Rita').id);
    t.db.prepare("UPDATE invites SET responded_at = '2026-12-11 14:00:00', entered_by = 'Ana' WHERE id = ?").run(inviteOf(t, a.quoteId, 'Boa Vista').id);
    let r = await t.req('/tempo-resposta');
    assert.match(r.text, /<h1>Tempo de resposta dos fornecedores<\/h1>/);
    assert.match(r.text, /Santa Rita<\/b><\/a><\/td>\s*<td class="n" data-l="Respondeu">1 de 1/);
    assert.match(r.text, /3 horas/);
    assert.match(r.text, /1 anotada pela equipe/);
    r = await t.req('/tempo-resposta?meses=12');
    assert.equal(r.status, 200);

    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/escolha`, { method: 'POST', form: { item_id: String(a.ids[1]), invite_id: String(boa.id) } });
    r = await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}/pedidos?ok=enviado#pedido-${boa.id}`);
    t.db.prepare("UPDATE orders SET sent_at = '2026-12-12 12:00:00'").run();
    r = await t.req('/compras-equipe');
    assert.match(r.text, /<h1>Compras por pessoa<\/h1>/);
    assert.match(r.text, /<b>Ana<\/b>/);
    assert.match(r.text, /1 acima do menor preço/);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@x.com', role: 'comprador' });
    r = await buyer('/compras-equipe');
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('sazonalidade, valor do estoque e comprar antes do aumento criam a cotação sem chamar ninguém', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    bought(t, { name: 'Panetone', unit: 'caixa', qty: 10, price: 9000, at: '2025-12-03 12:00:00' });
    bought(t, { name: 'Panetone', unit: 'caixa', qty: 15, price: 9500, at: '2025-12-12 12:00:00' });
    bought(t, { name: 'Panetone', unit: 'caixa', qty: 5, price: 9900, at: '2026-12-05 12:00:00' });
    bought(t, { name: 'Café 500 g', qty: 20, price: 1500, at: '2026-11-01 12:00:00' });
    bought(t, { name: 'Café 500 g', qty: 20, price: 1500, at: '2026-11-15 12:00:00' });
    bought(t, { name: 'Café 500 g', qty: 20, price: 1600, at: '2026-12-01 12:00:00' });
    t.db.prepare(`INSERT INTO products (account_id, item_key, name, unit, qty, category, stock_qty) VALUES
      (?, ?, 'Café 500 g', 'pacote', 20, 'Mercearia', 10), (?, ?, 'Panetone', 'caixa', 10, 'Festas', 2), (?, 'sabao|caixa', 'Sabão', 'caixa', 1, 'Limpeza', 3)`)
      .run(owner(t), itemKey('Café 500 g', 'pacote'), owner(t), itemKey('Panetone', 'caixa'), owner(t));

    let r = await t.req('/sazonalidade');
    assert.match(r.text, /<h1>Sazonalidade<\/h1>/);
    assert.match(r.text, /dezembro de 2025/);
    assert.match(r.text, /Panetone/);
    assert.match(r.text, /25 caixas/);
    assert.match(r.text, /5 caixas/);
    r = await t.req('/sazonalidade?mes=2027-01');
    assert.match(r.text, /Nenhuma compra registrada em janeiro de 2026/);
    r = await t.req('/sazonalidade/cotacao', { method: 'POST', form: { mes: '2026-12' } });
    assert.equal(r.location, '/sazonalidade?mes=2026-12&erro=1');
    r = await t.req('/sazonalidade/cotacao', { method: 'POST', form: { mes: '2026-12', sel: '0', n0: 'Panetone', u0: 'caixa', q0: '20' } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const qid = Number(r.location.split('/').pop());
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(qid).title, 'Compras de dezembro');
    assert.deepEqual(t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').all(qid), [{ name: 'Panetone', qty: 20, unit: 'caixa' }]);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(qid).c, 0, 'nenhum fornecedor chamado');
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'cotacao_sazonal'").get());

    r = await t.req('/valor-estoque');
    assert.match(r.text, /<h1>Valor do estoque<\/h1>/);
    // Café: 10 × R$ 16,00; Panetone: 2 × R$ 99,00.
    assert.match(r.text, /R\$\s358,00/);
    assert.match(r.text, /Sem preço de compra/);
    assert.match(r.text, /Sabão/);
    r = await t.req('/valor-estoque.csv');
    assert.equal(r.status, 200);
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /Total/);

    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get().id;
    r = await t.req('/antes-do-aumento');
    assert.match(r.text, /<h1>Comprar antes do aumento<\/h1>/);
    r = await t.req(`/antes-do-aumento?produto=${cafe}`);
    assert.match(r.text, /o último preço pago \(R\$\s16,00\)/);
    r = await t.req(`/antes-do-aumento?produto=${cafe}&pct=10&data=2026-12-10`);
    assert.match(r.text, /Informe o dia em que o aumento começa, depois de hoje/);
    r = await t.req(`/antes-do-aumento?produto=${cafe}&pct=10&data=2026-12-26&consumo=14&estoque=0`);
    assert.match(r.text, /Café 500 g: aumento de 10% em 26\/12\/2026/);
    assert.match(r.text, /O melhor ganho é cobrir 90 dias/);
    assert.match(r.text, /Criar cotação com 200 pacotes/);
    r = await t.req('/antes-do-aumento/cotacao', { method: 'POST', form: { product_id: String(cafe), qty: '200' } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const q2 = Number(r.location.split('/').pop());
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(q2).title, 'Antes do aumento: Café 500 g');
    assert.equal(t.db.prepare('SELECT qty FROM items WHERE quote_id = ?').get(q2).qty, 200);
  } finally { await t.close(); }
});

test('desconto por pagar antes: anotar na conta, pagar com desconto, desfazer e voltar ao valor cheio', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    t.db.prepare('UPDATE users SET money_rate_bp = 150 WHERE id = ?').run(owner(t));
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Atacadão', due_on: '2027-01-15', amount: '1.000,00', installments: '1' } });
    const p = t.db.prepare('SELECT * FROM payables').get();
    let r = await t.req('/contas?mes=2027-01');
    assert.match(r.text, /Desconto por pagar antes<\/summary>/);
    r = await t.req(`/contas/${p.id}/desconto`, { method: 'POST', form: { discount: '1.500,00', until: '2026-12-20' } });
    assert.equal(r.location, `/contas?erro=desconto#conta-${p.id}`);
    r = await t.req(`/contas/${p.id}/desconto`, { method: 'POST', form: { discount: '20,00', until: '2027-02-01' } });
    assert.equal(r.location, `/contas?erro=desconto#conta-${p.id}`, 'depois do vencimento');
    r = await t.req(`/contas/${p.id}/desconto`, { method: 'POST', form: { discount: '20,00', until: '2026-12-16' } });
    assert.equal(r.location, `/contas?ok=desconto#conta-${p.id}`);
    assert.deepEqual(t.db.prepare('SELECT early_discount_cents, early_until FROM payables').get(), { early_discount_cents: 2000, early_until: '2026-12-16' });

    r = await t.req('/contas/antecipar');
    assert.match(r.text, /<h1>Desconto por pagar antes<\/h1>/);
    assert.match(r.text, /2% de desconto, pagando 30 dias antes, rende 2% ao mês\. Vale a pena\./);
    assert.match(r.text, /a taxa da conta \(1,5% ao mês\)/);
    r = await t.req('/hoje');
    assert.match(r.text, /Descontos por pagar antes que acabam até depois de amanhã/);

    r = await t.req(`/contas/${p.id}/pagar-com-desconto`, { method: 'POST', form: { method: 'Pix', volta: 'antecipar' } });
    assert.equal(r.location, '/contas/antecipar?ok=desconto_pago');
    let paid = t.db.prepare('SELECT * FROM payables').get();
    assert.equal(paid.amount_cents, 98000);
    assert.equal(paid.early_used_cents, 2000);
    assert.equal(paid.early_discount_cents, null);
    assert.equal(paid.paid_on, '2026-12-16');
    assert.equal(paid.paid_method, 'Pix');
    assert.match(paid.note, /Desconto de R\$\s20,00 por pagar antes do vencimento \(valor cheio R\$\s1\.000,00\)\./);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'conta_paga_desconto'").get());
    r = await t.req('/contas/antecipar?ok=desconto_pago');
    assert.match(r.text, /Conta paga com o desconto/);

    // Desfazer o pagamento deixa o valor com desconto; um toque volta ao valor cheio.
    r = await t.req(`/contas/${p.id}/desfazer`, { method: 'POST' });
    r = await t.req('/contas?mes=2027-01');
    assert.match(r.text, /O pagamento com desconto de R\$\s20,00 foi desfeito/);
    r = await t.req(`/contas/${p.id}/desconto/voltar`, { method: 'POST' });
    assert.equal(r.location, `/contas?ok=valor_cheio#conta-${p.id}`);
    paid = t.db.prepare('SELECT * FROM payables').get();
    assert.equal(paid.amount_cents, 100000);
    assert.equal(paid.early_used_cents, null);

    // Desconto vencido não paga com desconto.
    t.db.prepare("UPDATE payables SET early_discount_cents = 2000, early_until = '2026-12-10'").run();
    r = await t.req(`/contas/${p.id}/pagar-com-desconto`, { method: 'POST' });
    assert.equal(r.location, `/contas?erro=desconto_vencido#conta-${p.id}`);
    assert.equal(t.db.prepare('SELECT paid_at FROM payables').get().paid_at, null);
    r = await t.req('/contas/antecipar');
    assert.match(r.text, /Prazo do desconto já passou/);
    r = await t.req(`/contas/${p.id}/desconto`, { method: 'POST', form: { discount: '' } });
    assert.equal(r.location, `/contas?ok=desconto_tirado#conta-${p.id}`);
    assert.equal(t.db.prepare('SELECT early_discount_cents FROM payables').get().early_discount_cents, null);
  } finally { await t.close(); }
});

test('exportar os dados leva as encomendas, recebimentos, visitas e metas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    await t.req('/encomendas', { method: 'POST', form: { customer: 'Maria', name: 'Bolo', qty: '1', unit: 'unidade' } });
    await t.req('/visitas', { method: 'POST', form: { supplier_id: String(supplierId(t, 'Santa Rita')), day: '2026-12-16' } });
    const r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.encomendas_de_clientes[0].customer, 'Maria');
    assert.equal(data.visitas_de_vendedores.length, 1);
    assert.deepEqual(data.recebimentos, []);
    assert.deepEqual(data.metas_com_fornecedores, []);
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

test('migração 16: um banco da versão 15 passa para a 16 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig16-'));
  const file = path.join(dir, 'v15.db');
  try {
    const old = buildAt(file, 15);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'Aberta', ?, 'aberta')").run(acc, st).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(acc).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents) VALUES (?, ?, ?, 3000)').run(q, inv, s);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2027-01-10', 5000)").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 16);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.deepEqual(db.prepare('SELECT cold_max, frozen_max FROM users').get(), { cold_max: 7, frozen_max: -12 });
    assert.deepEqual(db.prepare('SELECT early_discount_cents, early_until, early_used_cents FROM payables').get(),
      { early_discount_cents: null, early_until: null, early_used_cents: null });
    for (const n of ['customer_orders', 'order_receipts', 'supplier_visits', 'supplier_targets']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (15) funciona nas telas da décima rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig16b-'));
  const file = path.join(dir, 'v15.db');
  try {
    buildAt(file, 15).close();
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
      let r = await go('/encomendas', { customer: 'Maria', name: 'Bolo', qty: '1', unit: 'unidade' });
      assert.equal(r.location, '/encomendas?ok=salva');
      r = await go('/visitas', { supplier_id: String(sid), day: '2026-12-16', next_on: '2026-12-23' });
      assert.equal(r.location, '/visitas?ok=salva');
      for (const p of ['/encomendas', '/recebimentos', '/visitas', '/metas', '/tempo-resposta', '/sazonalidade', '/valor-estoque', '/valor-estoque.csv',
        '/antes-do-aumento', '/contas/antecipar', '/compras-equipe', `/fornecedores/${sid}`, '/hoje', '/contas', '/conta', '/produtos', '/fornecedores', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
