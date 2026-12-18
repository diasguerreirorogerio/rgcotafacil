'use strict';
// Décima sétima rodada, pelo servidor de verdade: cartão fidelidade, adiantamentos, comissões, férias, veículo, entregas para
// clientes, orçamentos para clientes, gorjetas, uniformes e EPIs e pagamento da equipe. No fim, a migração 23 num banco da
// versão anterior (22) e as telas novas num banco que veio da versão do servidor (22).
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
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);
const count = (t, table) => t.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
const start = () => startApp({ plansEnabled: false, now: clockAt(NOW) });
async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('cartão fidelidade: regra, cliente, compra com pontos, prêmio, aniversário e procura', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/fidelidade');
    assert.equal(r.status, 200);
    assert.match(r.text, /A regra ainda não foi salva/);
    for (const form of [{ cents_per_point: '0', points_goal: '10', reward: 'X' }, { cents_per_point: '10', points_goal: '0', reward: 'X' }, { cents_per_point: '10', points_goal: '10', reward: '' }]) {
      r = await t.req('/fidelidade/regra', { method: 'POST', form });
      assert.equal(r.location, '/fidelidade?erro=regra', JSON.stringify(form));
    }
    for (const form of [{ name: '' }, { name: 'Maria', birthday: '31/04' }, { name: 'Maria', phone: 'abc' }]) {
      r = await t.req('/fidelidade/clientes', { method: 'POST', form });
      assert.equal(r.location, '/fidelidade?erro=cliente', JSON.stringify(form));
    }
    r = await t.req('/fidelidade/clientes', { method: 'POST', form: { name: 'Dona Maria', phone: '(62) 99999-0000', birthday: '20/12' } });
    const c = t.db.prepare('SELECT * FROM loyalty_customers').get();
    assert.equal(r.location, `/fidelidade/${c.id}?ok=cliente`);
    assert.equal(c.birthday, '12-20');
    r = await t.req(`/fidelidade/${c.id}/compra`, { method: 'POST', form: { amount: '45' } });
    assert.equal(r.location, `/fidelidade/${c.id}?erro=regra`, 'sem regra não lança');
    r = await t.req('/fidelidade/regra', { method: 'POST', form: { cents_per_point: '10,00', points_goal: '10', reward: 'Um pão de queijo grande' } });
    assert.equal(r.location, '/fidelidade?ok=regra');
    r = await t.req(`/fidelidade/${c.id}/compra`, { method: 'POST', form: { amount: '0' } });
    assert.equal(r.location, `/fidelidade/${c.id}?erro=compra`);
    r = await t.req(`/fidelidade/${c.id}/compra`, { method: 'POST', form: { amount: '45,90' } });
    assert.equal(r.location, `/fidelidade/${c.id}?ok=compra`);
    assert.equal(t.db.prepare('SELECT points FROM loyalty_entries').get().points, 4);
    r = await t.req(`/fidelidade/${c.id}/resgate`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fidelidade/${c.id}?erro=resgate`);
    await t.req(`/fidelidade/${c.id}/compra`, { method: 'POST', form: { amount: '60' } });
    r = await t.req(`/fidelidade/${c.id}`);
    assert.match(r.text, /10 pontos · pode trocar/);
    r = await t.req('/fidelidade');
    assert.match(r.text, /pode trocar/);
    assert.match(r.text, /Aniversários nos próximos 15 dias/);
    assert.match(r.text, /Dona Maria/);
    r = await t.req(`/fidelidade/${c.id}/resgate`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fidelidade/${c.id}?ok=resgate`);
    assert.equal(t.db.prepare('SELECT SUM(points) AS p FROM loyalty_entries').get().p, 0);
    assert.ok(did(t, 'fidelidade_resgate'));
    r = await t.req('/fidelidade?q=9999');
    assert.match(r.text, /Dona Maria/, 'acha pelo telefone');
    r = await t.req('/fidelidade?q=joão');
    assert.match(r.text, /Nenhum cliente encontrado/);
    r = await t.req(`/fidelidade/${c.id}/dados`, { method: 'POST', form: { name: 'Maria Souza', phone: '', birthday: '' } });
    assert.equal(r.location, `/fidelidade/${c.id}?ok=dados`);
    const e = t.db.prepare('SELECT id FROM loyalty_entries ORDER BY id').get().id;
    r = await t.req(`/fidelidade/${c.id}/lancamentos/${e}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/fidelidade/${c.id}?ok=apagado`);
    r = await t.req(`/fidelidade/${c.id}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/fidelidade?ok=arquivado');
    assert.equal((await t.req(`/fidelidade/${c.id}/compra`, { method: 'POST', form: { amount: '10' } })).status, 404);
  } finally { await t.close(); }
});

test('adiantamentos, comissões, gorjetas e o fechamento do mês no pagamento da equipe', async () => {
  const t = await start();
  try {
    await signup(t.req);
    // Adiantamentos
    for (const form of [{ person: '', amount: '100' }, { person: 'Bruno', amount: '0' }, { person: 'Bruno', amount: '100', given_on: '2026-12-19' }, { person: 'Bruno', amount: '100', given_on: '2026-08-01' }]) {
      const r = await t.req('/adiantamentos', { method: 'POST', form });
      assert.equal(r.location, '/adiantamentos?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/adiantamentos', { method: 'POST', form: { person: 'Bruno', amount: '200', given_on: '2026-12-05' } });
    assert.equal(r.location, '/adiantamentos?ok=salvo&mes=2026-12');
    await t.req('/adiantamentos', { method: 'POST', form: { person: 'Carla', amount: '50' } });
    r = await t.req('/adiantamentos');
    assert.match(r.text, /Em aberto para descontar: R\$\s250,00/);
    const carlaAdv = t.db.prepare("SELECT id FROM staff_advances WHERE person = 'Carla'").get().id;
    r = await t.req(`/adiantamentos/${carlaAdv}/descontar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/adiantamentos?ok=descontado&mes=2026-12');
    r = await t.req(`/adiantamentos/${carlaAdv}/descontar`, { method: 'POST', form: { desfazer: '1' } });
    assert.equal(r.location, '/adiantamentos?ok=aberto&mes=2026-12');
    await t.req(`/adiantamentos/${carlaAdv}/apagar`, { method: 'POST', form: {} });

    // Comissões
    r = await t.req('/comissoes', { method: 'POST', form: { person: 'Bruno', amount: '1000' } });
    assert.equal(r.location, '/comissoes?erro=venda', 'sem porcentagem salva nem escrita');
    r = await t.req('/comissoes/taxas', { method: 'POST', form: { person: 'Bruno', pct: '60' } });
    assert.equal(r.location, '/comissoes?erro=taxa');
    r = await t.req('/comissoes/taxas', { method: 'POST', form: { person: 'Bruno', pct: '3' } });
    assert.equal(r.location, '/comissoes?ok=taxa');
    r = await t.req('/comissoes', { method: 'POST', form: { person: 'bruno', amount: '1.000,00' } });
    assert.equal(r.location, '/comissoes?ok=venda&mes=2026-12');
    await t.req('/comissoes', { method: 'POST', form: { person: 'Bruno', amount: '500', pct: '5' } });
    r = await t.req('/comissoes', { method: 'POST', form: { person: 'Bruno', amount: '500', pct: '5', sold_on: '2026-10-30' } });
    assert.equal(r.location, '/comissoes?erro=venda', 'só este mês e o anterior');
    r = await t.req('/comissoes');
    assert.match(r.text, /Vendido: R\$\s1\.500,00 · comissão: R\$\s55,00/);

    // Gorjetas, com a escala do dia sugerindo quem divide
    await t.req('/escala', { method: 'POST', form: { person: 'Bruno', day: '2026-12-18', starts: '8', ends: '16' } });
    await t.req('/escala', { method: 'POST', form: { person: 'Carla', day: '2026-12-18', starts: '12', ends: '16' } });
    r = await t.req('/gorjetas');
    assert.match(r.text, /Bruno 8\nCarla 4/);
    for (const form of [{ amount: '0', people: 'Bruno' }, { amount: '100', people: '' }, { amount: '100', people: 'Bruno\nCarla', method: 'horas' }]) {
      r = await t.req('/gorjetas', { method: 'POST', form });
      assert.equal(r.location, '/gorjetas?erro=1', JSON.stringify(form));
    }
    r = await t.req('/gorjetas', { method: 'POST', form: { amount: '120', method: 'horas', people: 'Bruno 8\nCarla 4' } });
    assert.equal(r.location, '/gorjetas?ok=salva&mes=2026-12');
    assert.deepEqual(JSON.parse(t.db.prepare('SELECT shares FROM tip_pools').get().shares).map((s) => s.cents), [8000, 4000]);
    r = await t.req('/gorjetas');
    assert.match(r.text, /No mês: R\$\s120,00/);

    // Pagamento da equipe
    r = await t.req('/pagamento-equipe/salarios', { method: 'POST', form: { person: 'Bruno', salary: '1.800' } });
    assert.equal(r.location, '/pagamento-equipe?ok=salario');
    r = await t.req('/pagamento-equipe');
    assert.match(r.text, /Bruno/);
    assert.match(r.text, /Carla/);
    // Bruno: 1.800 + 55 de comissão + 80 de gorjeta − 200 de adiantamento = 1.735
    assert.match(r.text, /R\$\s1\.735,00/);
    r = await t.req('/pagamento-equipe/fechar', { method: 'POST', form: { month: '2026-12', person: 'Bruno', extra: '-2000' } });
    assert.equal(r.location, '/pagamento-equipe?erro=fechar&mes=2026-12', 'não pode ficar negativo');
    r = await t.req('/pagamento-equipe/fechar', { method: 'POST', form: { month: '2026-12', person: 'Bruno', extra: '100', extra_note: 'hora extra', launch: '1', due_on: '2026-12-20' } });
    assert.equal(r.location, '/pagamento-equipe?ok=lancado&mes=2026-12');
    const closing = t.db.prepare('SELECT * FROM staff_pay_closings').get();
    assert.deepEqual([closing.salary_cents, closing.commission_cents, closing.tips_cents, closing.advances_cents, closing.extra_cents, closing.net_cents],
      [180000, 5500, 8000, 20000, 10000, 183500]);
    const pay = t.db.prepare('SELECT * FROM payables').get();
    assert.deepEqual([pay.supplier_name, pay.amount_cents, pay.due_on], ['Bruno', 183500, '2026-12-20']);
    assert.ok(t.db.prepare("SELECT settled_on FROM staff_advances WHERE person = 'Bruno'").get().settled_on, 'o adiantamento ficou descontado');
    const adv = t.db.prepare("SELECT id FROM staff_advances WHERE person = 'Bruno'").get().id;
    assert.equal((await t.req(`/adiantamentos/${adv}/apagar`, { method: 'POST', form: {} })).status, 404, 'adiantamento de mês fechado não se apaga');
    r = await t.req('/pagamento-equipe/fechar', { method: 'POST', form: { month: '2026-12', person: 'Bruno' } });
    assert.equal(r.location, '/pagamento-equipe?mes=2026-12', 'não fecha duas vezes');
    r = await t.req(`/pagamento-equipe/${closing.id}/desfazer`, { method: 'POST', form: {} });
    assert.equal(r.location, '/pagamento-equipe?ok=desfeito&mes=2026-12');
    assert.equal(t.db.prepare("SELECT settled_on FROM staff_advances WHERE person = 'Bruno'").get().settled_on, null);
    assert.equal(count(t, 'payables'), 1, 'a conta lançada fica');
    assert.ok(did(t, 'pagamento_desfeito'));
  } finally { await t.close(); }
});

test('férias: marca, avisa quem sai junto e turno na escala; veículo com consumo e quilometragem', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ person: 'Bruno', starts_on: '2027-01-10', ends_on: '2027-01-05' }, { person: 'Bruno', starts_on: '2027-01-01', ends_on: '2027-03-15' }, { person: '', starts_on: '2027-01-01', ends_on: '2027-01-02' }]) {
      const r = await t.req('/ferias', { method: 'POST', form });
      assert.equal(r.location, '/ferias?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/ferias', { method: 'POST', form: { person: 'Bruno', starts_on: '2026-12-21', ends_on: '2027-01-09' } });
    assert.equal(r.location, '/ferias?ok=salvo');
    await t.req('/ferias', { method: 'POST', form: { person: 'Carla', starts_on: '2027-01-05', ends_on: '2027-01-20' } });
    await t.req('/escala', { method: 'POST', form: { person: 'Bruno', day: '2026-12-22', starts: '8', ends: '16' } });
    r = await t.req('/ferias');
    assert.match(r.text, /junto com Carla/);
    assert.match(r.text, /1 turno marcado na escala/);
    assert.match(r.text, /começa em 3 dias/);

    r = await t.req('/veiculo', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/veiculo?erro=1');
    r = await t.req('/veiculo', { method: 'POST', form: { name: 'Fiorino branca', plate: 'abc1d23' } });
    assert.equal(r.location, '/veiculo?ok=veiculo');
    const v = t.db.prepare('SELECT * FROM vehicles').get();
    assert.equal(v.plate, 'ABC1D23');
    const log = (form) => t.req(`/veiculo/${v.id}/lancamento`, { method: 'POST', form });
    r = await log({ kind: 'abastecimento', amount: '240', odometer: '10.000', day: '2026-12-01' });
    assert.equal(r.location, '/veiculo?erro=lancamento', 'abastecimento sem litros');
    assert.equal((await log({ kind: 'abastecimento', amount: '240', liters: '40', odometer: '10.000', full_tank: '1', day: '2026-12-01' })).location, '/veiculo?ok=lancado');
    assert.equal((await log({ kind: 'abastecimento', amount: '240', liters: '40', odometer: '10.400', full_tank: '1', day: '2026-12-10' })).location, '/veiculo?ok=lancado');
    r = await log({ kind: 'manutencao', amount: '350', odometer: '9000', day: '2026-12-15' });
    assert.equal(r.location, '/veiculo?erro=lancamento', 'quilometragem voltando');
    assert.equal((await log({ kind: 'manutencao', amount: '350', note: 'Troca de óleo' })).location, '/veiculo?ok=lancado');
    r = await t.req('/veiculo');
    assert.match(r.text, /10 km\/l/);
    assert.match(r.text, /R\$\s830,00/);
    assert.match(r.text, /10\.400 km/);
    const l = t.db.prepare("SELECT id FROM vehicle_logs WHERE kind = 'manutencao'").get().id;
    r = await t.req(`/veiculo/lancamentos/${l}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/veiculo?ok=apagado');
    r = await t.req(`/veiculo/${v.id}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/veiculo?ok=arquivado');
    assert.equal(count(t, 'vehicle_logs'), 2, 'os lançamentos ficam');
  } finally { await t.close(); }
});

test('entregas para clientes: anotar, troco, sair, entregar, cancelar, comanda e resumo do entregador', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ customer: '', address: 'Rua 1' }, { customer: 'Maria', address: '' }, { customer: 'Maria', address: 'Rua 1', order: '100', payment: 'dinheiro', change_for: '50' },
      { customer: 'Maria', address: 'Rua 1', due_on: '2026-12-17' }, { customer: 'Maria', address: 'Rua 1', due_time: '25:00' }]) {
      const r = await t.req('/entregas-clientes', { method: 'POST', form });
      assert.equal(r.location, '/entregas-clientes?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/entregas-clientes', { method: 'POST', form: { customer: 'Dona Maria', address: 'Rua 10, 123', items: '2 kg de alcatra', order: '120', fee: '8', payment: 'dinheiro', change_for: '150', due_time: '15:30' } });
    assert.equal(r.location, '/entregas-clientes?ok=salva&dia=2026-12-18');
    await t.req('/entregas-clientes', { method: 'POST', form: { customer: 'Seu João', address: 'Rua 2', order: '50', fee: '8', payment: 'pix' } });
    const [maria, joao] = t.db.prepare('SELECT id FROM customer_deliveries ORDER BY id').all().map((x) => x.id);
    r = await t.req('/entregas-clientes');
    assert.match(r.text, /levar troco de R\$\s22,00/);
    assert.match(r.text, /Entregas para clientes · hoje/);
    r = await t.req('/hoje');
    assert.match(r.text, /Entregas para clientes de hoje ainda não entregues/);
    r = await t.req(`/entregas-clientes/${maria}/situacao`, { method: 'POST', form: { courier: 'Zé' } });
    assert.equal(r.location, '/entregas-clientes?ok=andou&dia=2026-12-18');
    let d = t.db.prepare('SELECT * FROM customer_deliveries WHERE id = ?').get(maria);
    assert.deepEqual([d.status, d.courier, !!d.out_at], ['saiu', 'Zé', true]);
    await t.req(`/entregas-clientes/${maria}/situacao`, { method: 'POST', form: {} });
    d = t.db.prepare('SELECT * FROM customer_deliveries WHERE id = ?').get(maria);
    assert.deepEqual([d.status, !!d.done_at], ['entregue', true]);
    r = await t.req(`/entregas-clientes/${maria}/situacao`, { method: 'POST', form: { to: 'cancelada' } });
    assert.equal(t.db.prepare('SELECT status FROM customer_deliveries WHERE id = ?').get(maria).status, 'entregue', 'entregue não cancela');
    r = await t.req(`/entregas-clientes/${joao}/situacao`, { method: 'POST', form: { to: 'cancelada' } });
    assert.equal(r.location, '/entregas-clientes?ok=cancelada&dia=2026-12-18');
    r = await t.req('/entregas-clientes');
    assert.match(r.text, /Por entregador/);
    assert.match(r.text, /R\$\s128,00/, 'dinheiro recebido pelo Zé');
    r = await t.req(`/entregas-clientes/${maria}/imprimir`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Cobrar R\$\s128,00/);
    r = await t.req(`/entregas-clientes/${maria}/situacao`, { method: 'POST', form: { to: 'voltar' } });
    assert.equal(r.location, '/entregas-clientes?ok=voltou&dia=2026-12-18');
    assert.equal(t.db.prepare('SELECT done_at FROM customer_deliveries WHERE id = ?').get(maria).done_at, null);
  } finally { await t.close(); }
});

test('orçamentos para clientes: itens com preço de venda, desconto, imprimir, aceitar e vencido', async () => {
  const t = await start();
  try {
    await signup(t.req);
    t.db.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents) VALUES (?, 'Refrigerante 2 L', 'unidade', ?, 1, 899)").run(owner(t), itemKey('Refrigerante 2 L', 'unidade'));
    const p = t.db.prepare('SELECT id FROM products').get().id;
    let r = await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: '' } });
    assert.equal(r.location, '/orcamentos-clientes?erro=1');
    r = await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: 'Escola', valid_until: '2027-06-01' } });
    assert.equal(r.location, '/orcamentos-clientes?erro=1', 'validade de mais de 90 dias');
    r = await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: 'Escola Pequeno Príncipe', phone: '62 3333-4444' } });
    const q = t.db.prepare('SELECT * FROM customer_quotes').get();
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?ok=criado`);
    assert.deepEqual([q.number, q.valid_until], [1, '2026-12-25']);
    r = await t.req(`/orcamentos-clientes/${q.id}/situacao`, { method: 'POST', form: { status: 'aceito' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?erro=vazio`);
    r = await t.req(`/orcamentos-clientes/${q.id}/itens`, { method: 'POST', form: { product_id: String(p), qty: '24' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?ok=item`);
    r = await t.req(`/orcamentos-clientes/${q.id}/itens`, { method: 'POST', form: { name: 'Bolo de 2 kg', qty: '1' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?erro=item`, 'item escrito precisa de preço');
    await t.req(`/orcamentos-clientes/${q.id}/itens`, { method: 'POST', form: { name: 'Bolo de 2 kg', qty: '1', unit_price: '90' } });
    r = await t.req(`/orcamentos-clientes/${q.id}/desconto`, { method: 'POST', form: { discount: '500' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?erro=desconto`, 'maior que o total');
    r = await t.req(`/orcamentos-clientes/${q.id}/desconto`, { method: 'POST', form: { discount: '10%' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?ok=desconto`);
    r = await t.req(`/orcamentos-clientes/${q.id}`);
    // 24 × 8,99 = 215,76 + 90 = 305,76; 10% = 30,58
    assert.match(r.text, /Total: R\$\s275,18/);
    r = await t.req(`/orcamentos-clientes/${q.id}?imprimir=1`);
    assert.match(r.text, /Orçamento nº 1/);
    assert.match(r.text, /válido até 25\/12\/2026/);
    r = await t.req(`/orcamentos-clientes/${q.id}/situacao`, { method: 'POST', form: { status: 'aceito' } });
    assert.equal(r.location, `/orcamentos-clientes/${q.id}?ok=situacao`);
    assert.equal((await t.req(`/orcamentos-clientes/${q.id}/itens`, { method: 'POST', form: { name: 'X', qty: '1', unit_price: '1' } })).status, 404, 'aceito não muda itens');
    r = await t.req('/orcamentos-clientes');
    assert.match(r.text, /R\$\s275,18/);
    assert.match(r.text, /100%/);
    // Um vencido aparece como vencido e, reaberto, ganha mais 7 dias.
    await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: 'Buffet', valid_until: '2026-12-18' } });
    const q2 = t.db.prepare('SELECT id FROM customer_quotes WHERE number = 2').get().id;
    t.db.prepare("UPDATE customer_quotes SET valid_until = '2026-12-10' WHERE id = ?").run(q2);
    r = await t.req('/orcamentos-clientes?situacao=vencido');
    assert.match(r.text, /Buffet/);
    assert.doesNotMatch(r.text, />Escola Pequeno Príncipe<\/a>/);
    await t.req(`/orcamentos-clientes/${q2}/situacao`, { method: 'POST', form: { status: 'recusado' } });
    await t.req(`/orcamentos-clientes/${q2}/situacao`, { method: 'POST', form: { status: 'aberto' } });
    assert.equal(t.db.prepare('SELECT valid_until FROM customer_quotes WHERE id = ?').get(q2).valid_until, '2026-12-25');
    r = await t.req(`/orcamentos-clientes/${q2}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/orcamentos-clientes?ok=apagado');
  } finally { await t.close(); }
});

test('uniformes e EPIs: entrega, troca vencida, ficha para imprimir e devolução', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ person: 'Bruno', item: '' }, { person: '', item: 'Bota' }, { person: 'Bruno', item: 'Bota', qty: '0' }, { person: 'Bruno', item: 'Bota', replace_days: '5000' }]) {
      const r = await t.req('/uniformes', { method: 'POST', form });
      assert.equal(r.location, '/uniformes?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/uniformes', { method: 'POST', form: { person: 'Bruno', kind: 'epi', item: 'Bota de borracha', size: '41', replace_days: '180', given_on: '2026-06-01', note: 'CA 12345' } });
    assert.equal(r.location, '/uniformes?ok=salvo');
    await t.req('/uniformes', { method: 'POST', form: { person: 'Bruno', item: 'Camiseta', qty: '3', size: 'M' } });
    r = await t.req('/uniformes');
    assert.match(r.text, /Para trocar \(1\)/);
    assert.match(r.text, /trocar desde 28\/11/);
    r = await t.req('/hoje');
    assert.match(r.text, /Uniformes e EPIs com a troca vencida/);
    r = await t.req('/uniformes/ficha?pessoa=bruno');
    assert.equal(r.status, 200);
    assert.match(r.text, /Ficha de entrega de uniformes e EPIs/);
    assert.match(r.text, /Bota de borracha/);
    assert.match(r.text, /Assinatura de Bruno/);
    assert.equal((await t.req('/uniformes/ficha?pessoa=Ninguém')).status, 404);
    const g = t.db.prepare("SELECT id FROM gear_deliveries WHERE item = 'Bota de borracha'").get().id;
    r = await t.req(`/uniformes/${g}/devolver`, { method: 'POST', form: {} });
    assert.equal(r.location, '/uniformes?ok=devolvido');
    r = await t.req('/uniformes');
    assert.doesNotMatch(r.text, /Para trocar/);
  } finally { await t.close(); }
});

test('quem só lê ou só compra não mexe no que não pode; outra conta não vê nada', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/fidelidade/regra', { method: 'POST', form: { cents_per_point: '10', points_goal: '10', reward: 'Prêmio' } });
    await t.req('/fidelidade/clientes', { method: 'POST', form: { name: 'Cliente secreto', phone: '62 99999-7777' } });
    await t.req('/adiantamentos', { method: 'POST', form: { person: 'Pessoa secreta', amount: '777,77' } });
    await t.req('/comissoes', { method: 'POST', form: { person: 'Vendedor secreto', amount: '777,77', pct: '3' } });
    await t.req('/ferias', { method: 'POST', form: { person: 'Férias secretas', starts_on: '2026-12-28', ends_on: '2027-01-05' } });
    await t.req('/veiculo', { method: 'POST', form: { name: 'Carro secreto' } });
    await t.req('/entregas-clientes', { method: 'POST', form: { customer: 'Entrega secreta', address: 'Rua secreta' } });
    await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: 'Orçamento secreto' } });
    await t.req('/gorjetas', { method: 'POST', form: { amount: '777,77', people: 'Garçom secreto' } });
    await t.req('/uniformes', { method: 'POST', form: { person: 'Uniforme secreto', item: 'Avental' } });
    await t.req('/pagamento-equipe/salarios', { method: 'POST', form: { person: 'Salário secreto', salary: '777,77' } });
    const id = (table) => t.db.prepare(`SELECT id FROM ${table}`).get().id;
    const [cust, adv, sale, vac, veh, deliv, cq, tip, gear] = ['loyalty_customers', 'staff_advances', 'commission_sales', 'staff_vacations', 'vehicles', 'customer_deliveries',
      'customer_quotes', 'tip_pools', 'gear_deliveries'].map(id);

    const leitor = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    for (const p0 of ['/fidelidade', '/ferias', '/veiculo', '/entregas-clientes', '/orcamentos-clientes', '/gorjetas', '/uniformes']) assert.equal((await leitor(p0)).status, 200, p0);
    for (const p0 of ['/adiantamentos', '/comissoes', '/pagamento-equipe']) assert.equal((await leitor(p0)).status, 403, p0);
    for (const [p0, form] of [['/fidelidade/clientes', { name: 'X' }], [`/fidelidade/${cust}/compra`, { amount: '10' }], ['/ferias', { person: 'X', starts_on: '2027-01-01', ends_on: '2027-01-02' }],
      [`/veiculo/${veh}/lancamento`, { kind: 'manutencao', amount: '1' }], ['/entregas-clientes', { customer: 'X', address: 'Y' }], ['/orcamentos-clientes', { customer: 'X' }],
      ['/uniformes', { person: 'X', item: 'Y' }], ['/gorjetas', { amount: '1', people: 'X' }]]) {
      assert.equal((await leitor(p0, { method: 'POST', form })).status, 403, p0);
    }
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    assert.equal((await comprador(`/fidelidade/${cust}/compra`, { method: 'POST', form: { amount: '10' } })).location, `/fidelidade/${cust}?ok=compra`);
    for (const [p0, form] of [['/fidelidade/regra', { cents_per_point: '1', points_goal: '1', reward: 'X' }], ['/veiculo', { name: 'X' }], ['/gorjetas', { amount: '1', people: 'X' }],
      ['/pagamento-equipe/salarios', { person: 'X', salary: '1' }], ['/adiantamentos', { person: 'X', amount: '1' }]]) {
      assert.equal((await comprador(p0, { method: 'POST', form })).status, 403, p0);
    }

    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    for (const p0 of ['/fidelidade', '/adiantamentos', '/comissoes', '/ferias', '/veiculo', '/entregas-clientes', '/orcamentos-clientes', '/gorjetas', '/uniformes', '/pagamento-equipe', '/hoje']) {
      const r = await other(p0);
      assert.equal(r.status, 200, p0);
      assert.doesNotMatch(r.text, /secret|777,77/i, p0);
    }
    for (const p0 of [`/fidelidade/${cust}`, `/orcamentos-clientes/${cq}`, `/entregas-clientes/${deliv}/imprimir`, '/uniformes/ficha?pessoa=Uniforme%20secreto']) {
      assert.equal((await other(p0)).status, 404, p0);
    }
    for (const [p0, form] of [[`/fidelidade/${cust}/compra`, { amount: '10' }], [`/fidelidade/${cust}/arquivar`, {}], [`/adiantamentos/${adv}/descontar`, {}], [`/adiantamentos/${adv}/apagar`, {}],
      [`/comissoes/${sale}/apagar`, {}], [`/ferias/${vac}/apagar`, {}], [`/veiculo/${veh}/lancamento`, { kind: 'manutencao', amount: '1' }], [`/veiculo/${veh}/arquivar`, {}],
      [`/entregas-clientes/${deliv}/situacao`, {}], [`/orcamentos-clientes/${cq}/itens`, { name: 'X', qty: '1', unit_price: '1' }], [`/orcamentos-clientes/${cq}/apagar`, {}],
      [`/gorjetas/${tip}/apagar`, {}], [`/uniformes/${gear}/devolver`, {}], [`/uniformes/${gear}/apagar`, {}]]) {
      assert.equal((await other(p0, { method: 'POST', form })).status, 404, p0);
    }
    for (const table of ['loyalty_customers', 'staff_advances', 'commission_sales', 'staff_vacations', 'vehicles', 'customer_deliveries', 'customer_quotes', 'tip_pools', 'gear_deliveries']) {
      assert.equal(count(t, table), 1, table);
    }
    assert.equal(count(t, 'customer_quote_items'), 0);
  } finally { await t.close(); }
});

test('as telas novas aparecem na conta e vão no arquivo de dados', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/conta');
    for (const label of ['Cartão fidelidade', 'Entregas para clientes', 'Orçamentos para clientes', 'Férias da equipe', 'Veículo da loja', 'Divisão das gorjetas',
      'Uniformes e EPIs', 'Pagamento da equipe', 'Adiantamentos', 'Comissão dos vendedores']) assert.match(r.text, new RegExp(label), label);
    await t.req('/fidelidade/regra', { method: 'POST', form: { cents_per_point: '10', points_goal: '10', reward: 'Prêmio' } });
    await t.req('/fidelidade/clientes', { method: 'POST', form: { name: 'Maria' } });
    const c = t.db.prepare('SELECT id FROM loyalty_customers').get().id;
    await t.req(`/fidelidade/${c}/compra`, { method: 'POST', form: { amount: '30' } });
    await t.req('/adiantamentos', { method: 'POST', form: { person: 'Bruno', amount: '100' } });
    await t.req('/comissoes', { method: 'POST', form: { person: 'Bruno', amount: '100', pct: '2' } });
    await t.req('/ferias', { method: 'POST', form: { person: 'Bruno', starts_on: '2027-01-05', ends_on: '2027-01-10' } });
    await t.req('/veiculo', { method: 'POST', form: { name: 'Moto' } });
    const v = t.db.prepare('SELECT id FROM vehicles').get().id;
    await t.req(`/veiculo/${v}/lancamento`, { method: 'POST', form: { kind: 'abastecimento', amount: '50', liters: '8' } });
    await t.req('/entregas-clientes', { method: 'POST', form: { customer: 'Maria', address: 'Rua 1', fee: '5' } });
    await t.req('/orcamentos-clientes', { method: 'POST', form: { customer: 'Escola' } });
    const q = t.db.prepare('SELECT id FROM customer_quotes').get().id;
    await t.req(`/orcamentos-clientes/${q}/itens`, { method: 'POST', form: { name: 'Bolo', qty: '1', unit_price: '90' } });
    await t.req('/gorjetas', { method: 'POST', form: { amount: '60', people: 'Ana, Bruno' } });
    await t.req('/uniformes', { method: 'POST', form: { person: 'Bruno', item: 'Avental' } });
    await t.req('/pagamento-equipe/salarios', { method: 'POST', form: { person: 'Bruno', salary: '1500' } });
    await t.req('/pagamento-equipe/fechar', { method: 'POST', form: { month: '2026-12', person: 'Bruno' } });
    const data = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(data.cartao_fidelidade.regra.points_goal, 10);
    assert.equal(data.cartao_fidelidade.clientes[0].lancamentos[0].points, 3);
    assert.equal(data.adiantamentos[0].amount_cents, 10000);
    assert.equal(data.comissoes.vendas[0].pct, 2);
    assert.equal(data.ferias[0].ends_on, '2027-01-10');
    assert.equal(data.veiculos[0].lancamentos[0].liters, 8);
    assert.equal(data.entregas_para_clientes[0].fee_cents, 500);
    assert.equal(data.orcamentos_para_clientes[0].itens[0].unit_cents, 9000);
    assert.deepEqual(data.gorjetas[0].shares.map((s) => s.cents), [3000, 3000]);
    assert.equal(data.uniformes_e_epis[0].item, 'Avental');
    assert.equal(data.pagamento_da_equipe.salarios[0].salary_cents, 150000);
    // 1.500 + 2 de comissão + 30 de gorjeta − 100 de adiantamento
    assert.equal(data.pagamento_da_equipe.fechamentos[0].net_cents, 143200);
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

test('migração 23: um banco da versão 22 passa para a 23 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig23-'));
  const file = path.join(dir, 'v22.db');
  try {
    const old = buildAt(file, 22);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990)").run(acc);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO staff_shifts (account_id, store_id, person, day, starts, ends) VALUES (?, ?, 'Bruno', '2026-12-18', '08:00', '16:00')").run(acc, st);
    old.prepare("INSERT INTO loans (account_id, store_id, lender, principal_cents, installment_cents, installments, first_due) VALUES (?, ?, 'Banco', 100000, 10000, 12, '2027-01-10')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 23);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
      assert.deepEqual(Object.keys(after[0] || {}), Object.keys(rows[0] || {}), `${name}: nenhuma coluna nova`);
    }
    for (const n of ['loyalty_settings', 'loyalty_customers', 'loyalty_entries', 'staff_pay_closings', 'staff_salaries', 'staff_advances', 'commission_rates', 'commission_sales',
      'staff_vacations', 'vehicles', 'vehicle_logs', 'customer_deliveries', 'customer_quotes', 'customer_quote_items', 'tip_pools', 'gear_deliveries']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (22) funciona nas telas da décima sétima rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig23b-'));
  const file = path.join(dir, 'v22.db');
  try {
    buildAt(file, 22).close();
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
      await go('/cotacoes');
      let r = await go('/fidelidade/clientes', { name: 'Maria' });
      const cust = db.prepare('SELECT id FROM loyalty_customers').get().id;
      assert.equal(r.location, `/fidelidade/${cust}?ok=cliente`);
      r = await go('/orcamentos-clientes', { customer: 'Escola' });
      const q = db.prepare('SELECT id FROM customer_quotes').get().id;
      r = await go('/entregas-clientes', { customer: 'Maria', address: 'Rua 1' });
      const d = db.prepare('SELECT id FROM customer_deliveries').get().id;
      await go('/uniformes', { person: 'Bruno', item: 'Avental' });
      for (const p of ['/fidelidade', `/fidelidade/${cust}`, '/adiantamentos', '/comissoes', '/ferias', '/veiculo', '/entregas-clientes', `/entregas-clientes/${d}/imprimir`,
        '/orcamentos-clientes', `/orcamentos-clientes/${q}`, `/orcamentos-clientes/${q}?imprimir=1`, '/gorjetas', '/uniformes', '/uniformes/ficha?pessoa=Bruno',
        '/pagamento-equipe', '/hoje', '/conta', '/emprestimos', '/meta-vendas', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
