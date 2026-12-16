'use strict';
// Quinta rodada, pelo servidor de verdade: observação do item, modelos de lista, saldo por fornecedor, vencimento em dia útil,
// perdas e quebras, contagem de estoque, inflação da loja, curva ABC, pedidos sem nota e mudanças de preço do fornecedor.
// No fim, a migração 11 num banco da versão anterior.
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
const ids = (t) => ({ owner: t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL').get().id, store: t.db.prepare('SELECT id FROM stores').get().id });

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}
const bought = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita' }) => {
  const { owner, store } = ids(t);
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, 'Compra', ?, ?, ?, ?, ?, ?, 1, ?)`).run(owner, store, itemKey(name, unit), name, unit, qty, supplier, price, at);
};

test('observação do item: vai para o link do fornecedor, o pedido, e é copiada ao repetir', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    let r = await t.req(a.qPath);
    assert.match(r.text, /Observações para os fornecedores/);
    r = await t.req(`${a.qPath}/itens/obs`, { method: 'POST', form: { [`obs[i${a.ids[0]}]`]: '  só  da marca Pilão ', [`obs[i${a.ids[1]}]`]: '' } });
    assert.equal(r.location, `${a.qPath}?ok=obs#obs`);
    assert.equal(t.db.prepare('SELECT note FROM items WHERE id = ?').get(a.ids[0]).note, 'só da marca Pilão');
    assert.equal(t.db.prepare('SELECT note FROM items WHERE id = ?').get(a.ids[1]).note, '');
    r = await t.req(a.qPath);
    assert.match(r.text, /value="só da marca Pilão"/);
    assert.match(r.text, /Observações para os fornecedores \(1\)/);

    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /A loja pede: só da marca Pilão/);

    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Obs\.: só da marca Pilão/);
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(boa.id);
    assert.equal(t.db.prepare("SELECT item_note FROM order_lines WHERE order_id = ? AND name = 'Café 500 g'").get(order.id).item_note, 'só da marca Pilão');

    r = await t.req(`${a.qPath}/repetir`, { method: 'POST', form: {} });
    const copy = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    assert.equal(t.db.prepare("SELECT note FROM items WHERE quote_id = ? AND name = 'Café 500 g'").get(copy).note, 'só da marca Pilão');

    // Quem só lê não muda as observações.
    const leitor = await teamMember(t, { name: 'Leo', email: 'leo@exemplo.com', role: 'leitura' });
    r = await leitor(`${a.qPath}/itens/obs`, { method: 'POST', form: { [`obs[i${a.ids[0]}]`]: 'outra' } });
    assert.equal(r.status, 403);
    assert.equal(t.db.prepare('SELECT note FROM items WHERE id = ?').get(a.ids[0]).note, 'só da marca Pilão');
  } finally { await t.close(); }
});

test('modelos de lista: salva a lista, edita, cria cotação com um toque e apaga', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    let r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Vazia' } });
    r = await t.req(`${r.location}/modelo`, { method: 'POST', form: { name: 'Nada' } });
    assert.match(r.location, /\?erro=modelo$/);
    r = await t.req(r.location);
    assert.match(r.text, /A lista está vazia/);

    const a = await quoteWithAnswers(t, t.req, { title: 'Hortifrúti (nova)', items: ITEMS, answers: [] });
    await t.req(`${a.qPath}/itens/obs`, { method: 'POST', form: { [`obs[i${a.ids[0]}]`]: 'validade longa' } });
    r = await t.req(a.qPath);
    assert.match(r.text, /Salvar esta lista como modelo/);
    r = await t.req(`${a.qPath}/modelo`, { method: 'POST', form: { name: '' } });
    assert.equal(r.location, `${a.qPath}?ok=modelo`);
    const tpl = t.db.prepare('SELECT * FROM list_templates').get();
    assert.equal(tpl.name, 'Hortifrúti', 'sem nome, usa o da cotação sem o "(nova)"');
    const items = t.db.prepare('SELECT * FROM list_template_items WHERE template_id = ? ORDER BY position').all(tpl.id);
    assert.deepEqual(items.map((i) => [i.name, i.qty, i.unit, i.note]), [['Café 500 g', 24, 'pacote', 'validade longa'], ['Arroz 5 kg', 20, 'pacote', '']]);

    r = await t.req('/modelos');
    assert.equal(r.status, 200);
    assert.match(r.text, /value="Hortifrúti"/);
    assert.match(r.text, /Obs\.: validade longa/);
    assert.match(r.text, /Criar cotação com este modelo/);

    r = await t.req(`/modelos/${tpl.id}`, { method: 'POST', form: { name: 'Semana', [`qty[q${items[0].id}]`]: '30', [`qty[q${items[1].id}]`]: 'abc', remover: String(items[1].id) } });
    assert.equal(r.location, `/modelos?ok=salvo#modelo-${tpl.id}`);
    assert.equal(t.db.prepare('SELECT name FROM list_templates WHERE id = ?').get(tpl.id).name, 'Semana');
    assert.deepEqual(t.db.prepare('SELECT name, qty FROM list_template_items WHERE template_id = ?').all(tpl.id), [{ name: 'Café 500 g', qty: 30 }]);

    r = await t.req(`/modelos/${tpl.id}/cotacao`, { method: 'POST', form: { title: '' } });
    assert.match(r.location, /^\/cotacoes\/\d+\?ok=modelo_usado$/);
    const qid = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(qid).title, 'Semana');
    assert.deepEqual(t.db.prepare('SELECT name, qty, note FROM items WHERE quote_id = ?').all(qid), [{ name: 'Café 500 g', qty: 30, note: 'validade longa' }]);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM invites WHERE quote_id = ?').get(qid).n, 0, 'nenhum fornecedor é chamado');
    assert.ok(t.db.prepare('SELECT used_at FROM list_templates WHERE id = ?').get(tpl.id).used_at);
    r = await t.req(r.location);
    assert.match(r.text, /Cotação criada com o modelo/);

    // Quem só lê vê os modelos, mas não usa nem apaga.
    const leitor = await teamMember(t, { name: 'Leo', email: 'leo@exemplo.com', role: 'leitura' });
    r = await leitor('/modelos');
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /Criar cotação com este modelo/);
    r = await leitor(`/modelos/${tpl.id}/excluir`, { method: 'POST' });
    assert.equal(r.status, 403);
    // Modelo de outra conta não abre.
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Outro');
    r = await other(`/modelos/${tpl.id}/cotacao`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);

    r = await t.req(`/modelos/${tpl.id}/excluir`, { method: 'POST' });
    assert.equal(r.location, '/modelos?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM list_template_items').get().n, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM items WHERE quote_id = ?').get(qid).n, 1, 'a cotação feita com o modelo continua');
  } finally { await t.close(); }
});

test('saldo por fornecedor: junta o mesmo nome, separa o atrasado e mostra as próximas semanas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-16T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    const add = (supplier_name, due_on, amount) => t.req('/contas', { method: 'POST', form: { supplier_name, due_on, amount, installments: '1' } });
    await add('Santa Rita', '2026-12-10', '100,00');
    await add('santa  rita', '2026-12-21', '50,00');
    await add('Boa Vista', '2027-01-20', '80,00');
    await add('Boa Vista', '2026-12-01', '30,00');
    const paid = t.db.prepare("SELECT id FROM payables WHERE supplier_name = 'Boa Vista' AND due_on = '2026-12-01'").get().id;
    await t.req(`/contas/${paid}/pagar`, { method: 'POST' });

    let r = await t.req('/contas');
    assert.match(r.text, /href="\/contas\/fornecedores"/);
    r = await t.req('/contas/fornecedores');
    assert.equal(r.status, 200);
    assert.match(r.text, /<b>Santa Rita<\/b><br><span class="mute small">2 parcelas em aberto/);
    assert.match(r.text, /<b class="up">R\$\s100,00<\/b>/, 'o atrasado da Santa Rita');
    assert.match(r.text, /R\$\s150,00/);
    assert.match(r.text, /21\/12\/2026 · R\$\s50,00/);
    assert.match(r.text, /<b>Boa Vista<\/b><br><span class="mute small">1 parcela em aberto/);
    assert.match(r.text, /R\$\s30,00/, 'o que a Boa Vista recebeu nos últimos 90 dias');
    assert.ok(r.text.indexOf('Santa Rita') < r.text.indexOf('Boa Vista'), 'quem tem atraso vem primeiro');
    assert.match(r.text, /Próximas 8 semanas/);
  } finally { await t.close(); }
});

test('vencimento em dia útil: liga, passa as contas em aberto e as parcelas novas do pedido', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-11-27T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Atacadão', due_on: '2026-12-19', amount: '90,00', installments: '1' } });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Antiga', due_on: '2026-11-22', amount: '10,00', installments: '1' } });
    let r = await t.req('/contas');
    assert.match(r.text, /Vencimento em dia útil/);
    assert.match(r.text, /Ligar vencimento em dia útil/);

    // Comprador não muda; quem aprova muda.
    const caio = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await caio('/conta/vencimento-dia-util', { method: 'POST', form: { ligar: '1' } });
    assert.equal(r.status, 403);
    r = await t.req('/conta/vencimento-dia-util', { method: 'POST', form: { ligar: '1', ajustar: 'on' } });
    assert.equal(r.location, '/contas?ok=dia_util_n&n=1#dia-util');
    assert.equal(t.db.prepare("SELECT due_on FROM payables WHERE supplier_name = 'Atacadão'").get().due_on, '2026-12-21', 'sábado passou para segunda');
    assert.equal(t.db.prepare("SELECT due_on FROM payables WHERE supplier_name = 'Antiga'").get().due_on, '2026-11-22', 'conta já vencida não muda');
    r = await t.req('/contas?ok=dia_util_n&n=1');
    assert.match(r.text, /1 conta em aberto mudou de data/);

    // Lançada à mão: o primeiro vencimento é o digitado; os seguintes seguem o dia útil.
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Parcelado', due_on: '2026-11-25', amount: '200,00', installments: '2' } });
    assert.deepEqual(t.db.prepare("SELECT due_on FROM payables WHERE supplier_name = 'Parcelado' ORDER BY installment").all().map((p) => p.due_on),
      ['2026-11-25', '2026-12-28'], '25/12 é Natal e cai numa sexta');

    // Pedido com boleto para 28 dias: 27/11 + 28 = 25/12 (Natal) vira 28/12.
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    t.db.prepare("UPDATE invites SET payment = 'Boleto 28 dias' WHERE id = ?").run(boa.id);
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(boa.id);
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE order_id = ?').get(order.id).due_on, '2026-12-28');

    r = await t.req('/conta/vencimento-dia-util', { method: 'POST', form: { ligar: '0' } });
    assert.equal(r.location, '/contas?ok=dia_util_off#dia-util');
    assert.equal(t.db.prepare('SELECT business_days FROM users WHERE id = ?').get(ids(t).owner).business_days, 0);
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    t.db.prepare("UPDATE invites SET payment = 'Boleto 28 dias' WHERE id = ?").run(santa.id);
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    const o2 = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(santa.id);
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE order_id = ?').get(o2.id).due_on, '2026-12-25', 'desligado, vence no dia exato');
  } finally { await t.close(); }
});

test('perdas e quebras: anota com valor pelo último preço, tira do estoque e volta ao apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-16T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    await t.req('/produtos', { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote' } });
    await t.req('/produtos', { method: 'POST', form: { name: 'Banana', qty: '10', unit: 'kg' } });
    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get().id;
    const banana = t.db.prepare("SELECT id FROM products WHERE name = 'Banana'").get().id;
    t.db.prepare('UPDATE products SET stock_qty = 2 WHERE id = ?').run(cafe);
    bought(t, { name: 'Café 500 g', qty: 24, price: 1450, at: '2026-12-01 10:00:00' });

    let r = await t.req('/perdas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Anotar perda/);
    r = await t.req('/perdas', { method: 'POST', form: { product_id: String(cafe), qty: '0', lost_on: '2026-12-15', reason: 'vencido' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Confira a quantidade/);
    r = await t.req('/perdas', { method: 'POST', form: { product_id: String(cafe), qty: '1', lost_on: '2026-12-20', reason: 'vencido' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /não pode ser no futuro/);
    r = await t.req('/perdas', { method: 'POST', form: { product_id: String(cafe), qty: '3', lost_on: '2026-12-15', reason: 'avariado', note: 'caixa amassada' } });
    assert.equal(r.location, '/perdas?mes=2026-12&ok=1');
    let loss = t.db.prepare('SELECT * FROM losses').get();
    assert.equal(loss.value_cents, 4350);
    assert.equal(loss.unit_cost_cents, 1450);
    assert.equal(loss.stock_applied, 2, 'só havia 2 no estoque');
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(cafe).stock_qty, 0);
    await t.req('/perdas', { method: 'POST', form: { product_id: String(banana), qty: '1,5', lost_on: '2026-12-16', reason: 'vencido' } });
    r = await t.req('/perdas?mes=2026-12');
    assert.match(r.text, /Perdido no mês/);
    assert.match(r.text, /R\$\s43,50/);
    assert.match(r.text, /1 sem custo/);
    assert.match(r.text, /Quebrou ou estragou · caixa amassada · Ana/);

    // Comprador apaga só o que ele anotou.
    const caio = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await caio(`/perdas/${loss.id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`/perdas/${loss.id}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/perdas?mes=2026-12&ok=apagada');
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(cafe).stock_qty, 2, 'o estoque volta');
    loss = t.db.prepare('SELECT * FROM losses WHERE id = ?').get(loss.id);
    assert.equal(loss, undefined);
    const leitor = await teamMember(t, { name: 'Leo', email: 'leo@exemplo.com', role: 'leitura' });
    r = await leitor('/perdas', { method: 'POST', form: { product_id: String(cafe), qty: '1', lost_on: '2026-12-15', reason: 'vencido' } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('contagem de estoque: grava o contado, aceita zero, calcula a diferença e mostra o detalhe', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-16T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    for (const [name, unit, category] of [['Café 500 g', 'pacote', 'Mercearia'], ['Arroz 5 kg', 'pacote', 'Mercearia'], ['Detergente', 'unidade', 'Limpeza']]) {
      await t.req('/produtos', { method: 'POST', form: { name, qty: '1', unit, category } });
    }
    const p = (name) => t.db.prepare('SELECT id FROM products WHERE name = ?').get(name).id;
    t.db.prepare('UPDATE products SET stock_qty = 10 WHERE id = ?').run(p('Café 500 g'));
    bought(t, { name: 'Café 500 g', qty: 24, price: 1450, at: '2026-12-01 10:00:00' });

    let r = await t.req('/contagem?categoria=Limpeza');
    assert.match(r.text, /Detergente/);
    assert.doesNotMatch(r.text, /Café 500 g/);
    r = await t.req('/contagem', { method: 'POST', form: {} });
    assert.equal(r.status, 400);
    assert.match(r.text, /pelo menos um produto/);
    r = await t.req('/contagem', { method: 'POST', form: { [`contado[p${p('Café 500 g')}]`]: 'oito' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Confira a quantidade de: Café 500 g/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM stock_counts').get().n, 0);

    r = await t.req('/contagem', { method: 'POST', form: { [`contado[p${p('Café 500 g')}]`]: '8', [`contado[p${p('Arroz 5 kg')}]`]: '0', [`contado[p${p('Detergente')}]`]: '', note: 'balanço' } });
    assert.match(r.location, /^\/contagem\/\d+\?ok=1$/);
    const c = t.db.prepare('SELECT * FROM stock_counts').get();
    assert.deepEqual([c.lines, c.diffs, c.diff_value_cents, c.note], [2, 1, -2900, 'balanço']);
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(p('Café 500 g')).stock_qty, 8);
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(p('Arroz 5 kg')).stock_qty, 0, 'zero também vale');
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(p('Detergente')).stock_qty, null, 'em branco não mexe');
    r = await t.req(r.location);
    assert.match(r.text, /Contagem salva/);
    assert.match(r.text, /-2/);
    assert.match(r.text, /-R\$\s29,00|R\$\s-29,00|−R\$\s29,00/);
    r = await t.req('/contagem');
    assert.match(r.text, /2 produtos · 1 diferença/);
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Outro');
    r = await other(`/contagem/${c.id}`);
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('inflação da loja e curva ABC: comparam o mês com os 3 anteriores e separam o gasto', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-16T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    bought(t, { name: 'Café 500 g', qty: 10, price: 1000, at: '2026-10-10 12:00:00' });
    bought(t, { name: 'Arroz 5 kg', qty: 5, price: 2000, at: '2026-11-10 12:00:00' });
    bought(t, { name: 'Café 500 g', qty: 10, price: 1100, at: '2026-12-05 12:00:00' });
    bought(t, { name: 'Arroz 5 kg', qty: 5, price: 1900, at: '2026-12-05 12:00:00' });
    bought(t, { name: 'Sal 1 kg', qty: 2, price: 300, at: '2026-12-05 12:00:00' });

    let r = await t.req('/inflacao');
    assert.equal(r.status, 200);
    assert.match(r.text, /dezembro de 2026/);
    // Agora: 11.000 + 9.500. Aos preços de antes: 10.000 + 10.000. +2,5%.
    assert.match(r.text, /\+2,5%/);
    assert.match(r.text, /2 produtos comparados · 1 novo sem comparação/);
    assert.match(r.text, /\+10%/);
    assert.match(r.text, /-5%/);
    r = await t.req('/inflacao?mes=2027-05');
    assert.match(r.text, /dezembro de 2026/, 'mês no futuro volta para o atual');
    r = await t.req('/inflacao?mes=2026-10');
    assert.match(r.text, /Ainda sem comparação/);

    r = await t.req('/curva-abc?meses=3');
    assert.equal(r.status, 200);
    assert.match(r.text, /Classe A/);
    assert.match(r.text, /últimos 3 meses/);
    const order = ['Café 500 g', 'Arroz 5 kg', 'Sal 1 kg'].map((n) => r.text.indexOf(`>${n}</a>`));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'ordem do maior gasto para o menor');
    r = await t.req('/curva-abc?meses=99');
    assert.match(r.text, /últimos 6 meses/);
    r = await t.req('/relatorios');
    assert.match(r.text, /href="\/inflacao"/);
    assert.match(r.text, /href="\/curva-abc"/);
  } finally { await t.close(); }
});

test('pedidos sem nota: lista os entregues sem nota, entende a nota ligada ou achada e deixa dispensar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-16T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const { owner, store } = ids(t);
    const orderOf = async (name) => {
      const inv = inviteOf(t, a.quoteId, name);
      await t.req(`${a.qPath}/pedidos/${inv.id}/enviar`, { method: 'POST' });
      const o = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(inv.id);
      await t.req(`${a.qPath}/pedidos/${o.id}/entregue`, { method: 'POST' });
      return o;
    };
    const santa = await orderOf('Santa Rita');
    const boa = await orderOf('Boa Vista');
    let r = await t.req('/pedidos-sem-nota');
    assert.equal(r.status, 200);
    assert.match(r.text, /Esperando nota <span class="mute">· 2/);

    const note = (supplier, items, orderId = null) => t.db.prepare(`INSERT INTO nfe_imports (account_id, store_id, number, supplier_name, issued_at, total_cents, items_json, status, order_id)
      VALUES (?, ?, '1', ?, datetime('now'), 100, ?, 'importada', ?)`).run(owner, store, supplier, JSON.stringify(items), orderId).lastInsertRowid;
    note('Santa Rita', [], santa.id);
    r = await t.req('/pedidos-sem-nota');
    assert.match(r.text, /Esperando nota <span class="mute">· 1/);
    assert.match(r.text, /<b>Boa Vista<\/b>/);
    assert.doesNotMatch(r.text, /<b>Santa Rita<\/b>/);
    // Nota da Boa Vista não ligada a mano: o sistema acha o pedido pelos produtos.
    const nid = note('Boa Vista', [{ name: 'Café 500 g', qty: 24, unit: 'pacote', unitCents: 1420 }]);
    r = await t.req('/pedidos-sem-nota');
    assert.match(r.text, /Todos os pedidos entregues têm nota/);
    // Se a pessoa disse que a nota não é de pedido nenhum, o pedido volta a esperar.
    t.db.prepare('UPDATE nfe_imports SET order_checked = 1 WHERE id = ?').run(nid);
    r = await t.req('/notas');
    assert.match(r.text, /Pedidos sem nota <em class="dot" aria-label="1 pedido sem nota">1<\/em>/);

    r = await t.req(`/pedidos-sem-nota/${boa.id}/dispensar`, { method: 'POST' });
    assert.equal(r.location, '/pedidos-sem-nota?ok=dispensado');
    r = await t.req(r.location);
    assert.match(r.text, /Comprados sem nota/);
    assert.match(r.text, /por Ana/);
    r = await t.req('/notas');
    assert.doesNotMatch(r.text, /aria-label="1 pedido sem nota"/);
    r = await t.req(`/pedidos-sem-nota/${boa.id}/dispensar`, { method: 'POST', form: { acao: 'desfazer' } });
    assert.equal(r.location, '/pedidos-sem-nota?ok=desfeito');
    assert.equal(t.db.prepare('SELECT invoice_waived_at FROM orders WHERE id = ?').get(boa.id).invoice_waived_at, null);
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Outro');
    r = await other(`/pedidos-sem-nota/${boa.id}/dispensar`, { method: 'POST' });
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('mudanças de preço: guarda quando o fornecedor muda a resposta e mostra na comparação', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM price_changes').get().n, 0, 'a primeira resposta não é mudança');
    let r = await t.req(`${a.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /Preços mudados pelos fornecedores/);

    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${a.ids[0]}]`]: '13,90', delivery: '1 dia', payment: 'Pix' } });
    const changes = t.db.prepare('SELECT item_id, old_cents, new_cents FROM price_changes WHERE invite_id = ? ORDER BY item_id').all(santa.id);
    assert.deepEqual(changes, [{ item_id: a.ids[0], old_cents: 1500, new_cents: 1390 }, { item_id: a.ids[1], old_cents: 2300, new_cents: null }]);
    // Mandar de novo sem mudar nada não grava nada novo.
    await t.req(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${a.ids[0]}]`]: '13,90', delivery: '1 dia', payment: 'Pix' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM price_changes').get().n, 2);

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Preços mudados pelos fornecedores <span class="mute">· 2/);
    assert.match(r.text, /<b>Santa Rita<\/b> · Café 500 g:\s*R\$\s15,00 → <b class="down">R\$\s13,90<\/b>/);
    assert.match(r.text, /Arroz 5 kg:\s*tirou o preço de R\$\s23,00/);
  } finally { await t.close(); }
});

test('exportar dados inclui modelos, perdas, contagens, observações e mudanças de preço', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await t.req(`${a.qPath}/itens/obs`, { method: 'POST', form: { [`obs[i${a.ids[0]}]`]: 'Pilão' } });
    await t.req(`${a.qPath}/modelo`, { method: 'POST', form: { name: 'Semana' } });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${a.ids[0]}]`]: '13,90' } });
    const r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.modelos_de_lista[0].name, 'Semana');
    assert.equal(data.modelos_de_lista[0].itens[0].note, 'Pilão');
    assert.deepEqual(data.perdas, []);
    assert.deepEqual(data.contagens_de_estoque, []);
    assert.equal(data.vencimento_em_dia_util, false);
    assert.equal(data.cotacoes[0].items[0].note, 'Pilão');
    const inv = data.cotacoes[0].invites.find((i) => i.supplier_name === 'Santa Rita');
    assert.equal(inv.price_changes.length, 2);
  } finally { await t.close(); }
});

test('migração 11: um banco da versão 10 abre com tudo o que já existia igual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig11-'));
  const file = path.join(dir, 'v10.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 10; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const store = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sessao-antiga', ?, ?)").run(owner, Date.now() + 86400000);
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty, category, stock_qty) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 24, 'Mercearia', 5)").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id) VALUES (?, 'Antiga', ?)").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    const o = old.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, status, total_cents) VALUES (?, ?, ?, 'entregue', 3000)").run(q, inv, s).lastInsertRowid;
    old.prepare("INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents) VALUES (?, ?, 'Café', 2, 'pacote', 1500)").run(o, item);
    old.prepare("INSERT INTO payables (account_id, store_id, order_id, supplier_name, due_on, amount_cents) VALUES (?, ?, ?, 'Santa Rita', '2026-12-19', 3000)").run(owner, store, o);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(MIGRATIONS.length, 11);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => {
        for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`);
      });
    }
    // As colunas novas começam vazias ou no padrão; o vencimento em dia útil começa desligado.
    assert.equal(db.prepare('SELECT note FROM items').get().note, '');
    assert.equal(db.prepare('SELECT item_note FROM order_lines').get().item_note, '');
    assert.deepEqual(db.prepare('SELECT invoice_waived_at, invoice_waived_by FROM orders').get(), { invoice_waived_at: null, invoice_waived_by: '' });
    assert.equal(db.prepare('SELECT business_days FROM users').get().business_days, 0);
    assert.equal(db.prepare('SELECT due_on FROM payables').get().due_on, '2026-12-19', 'nenhuma conta muda de data sozinha');
    for (const tbl of ['list_templates', 'list_template_items', 'losses', 'stock_counts', 'stock_count_lines', 'price_changes']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c, 0, `${tbl} começa vazia`);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
