'use strict';
// Décima oitava rodada, pelo servidor de verdade: doações, verbas de fornecedor, rendimento, transferências entre lojas,
// faturamento e Simples, provisão de 13º e férias, banco de horas, relógio de luz, seguros e chaves. No fim, a migração 25
// num banco da versão anterior (24) e as telas novas num banco que veio da versão do servidor (24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');

const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 20/12/2026, domingo, meio-dia em Brasília.
const NOW = '2026-12-20T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id').get().id;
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
const product = (t, name, unit = 'kg', sale = null) => t.db.prepare("INSERT INTO products (account_id, item_key, name, unit, qty, sale_cents) VALUES (?, ?, ?, ?, 1, ?)")
  .run(owner(t), `${name.toLowerCase()}|${unit}`, name, unit, sale).lastInsertRowid;

test('doações: anota, soma por instituição, imprime o termo e apaga', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/doacoes');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma doação anotada/);
    for (const form of [{ institution: '', name: 'Pão', qty: '1' }, { institution: 'Lar', name: '', qty: '1' }, { institution: 'Lar', name: 'Pão', qty: '0' },
      { institution: 'Lar', name: 'Pão', qty: '1', donated_on: '2026-09-01' }, { institution: 'Lar', name: 'Pão', qty: '1', unit_price: 'abc' }]) {
      r = await t.req('/doacoes', { method: 'POST', form });
      assert.equal(r.location, '/doacoes?erro=1', JSON.stringify(form));
    }
    r = await t.req('/doacoes', { method: 'POST', form: { institution: 'Lar São Vicente', name: 'Pão francês', unit: 'kg', qty: '3,5', unit_price: '12,00', reason: 'sobra' } });
    assert.equal(r.location, '/doacoes?ok=salvo&mes=2026-12');
    await t.req('/doacoes', { method: 'POST', form: { institution: 'Creche Raio de Sol', name: 'Iogurte', qty: '10', reason: 'vencimento', donated_on: '2026-12-18' } });
    r = await t.req('/doacoes');
    assert.match(r.text, /R\$ 42,00/);
    assert.match(r.text, /Lar São Vicente/);
    assert.match(r.text, /1 lançamento está sem custo/);
    r = await t.req(`/doacoes/termo?mes=2026-12&instituicao=${encodeURIComponent('lar são vicente')}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Termo de recebimento de doação/);
    assert.match(r.text, /Pão francês/);
    assert.doesNotMatch(r.text, /Iogurte/);
    assert.equal((await t.req('/doacoes/termo?mes=2026-12&instituicao=Outra')).status, 404);
    const d = t.db.prepare("SELECT id FROM donations WHERE name = 'Iogurte'").get().id;
    r = await t.req(`/doacoes/${d}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/doacoes?ok=apagado&mes=2026-12');
    assert.equal(count(t, 'donations'), 1);
    assert.ok(did(t, 'doacao') && did(t, 'doacao_apagada'));
  } finally { await t.close(); }
});

test('verbas de fornecedor: anota, recebe em partes, avisa o prazo vencido e cancela', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ supplier_name: '', promised: '100' }, { supplier_name: 'X', promised: '0' }, { supplier_name: 'X', promised: '100', agreed_on: '2026-12-10', due_on: '2026-12-01' }]) {
      const r = await t.req('/verbas', { method: 'POST', form });
      assert.equal(r.location, '/verbas?erro=verba', JSON.stringify(form));
    }
    let r = await t.req('/verbas', { method: 'POST', form: { supplier_name: 'Laticínios Serra', kind: 'aniversario', form: 'desconto', promised: '500,00', agreed_on: '2026-12-01', due_on: '2026-12-15' } });
    assert.equal(r.location, '/verbas?ok=salvo');
    const f = t.db.prepare('SELECT * FROM supplier_funds').get();
    r = await t.req('/verbas');
    assert.match(r.text, /prazo vencido/);
    r = await t.req('/hoje');
    assert.match(r.text, /Verbas de fornecedor com o prazo vencido/);
    r = await t.req(`/verbas/${f.id}/receber`, { method: 'POST', form: { amount: '600' } });
    assert.equal(r.location, '/verbas?erro=recebido', 'não passa do que falta');
    r = await t.req(`/verbas/${f.id}/receber`, { method: 'POST', form: { amount: '200', note: 'Desconto no boleto' } });
    assert.equal(r.location, '/verbas?ok=recebido');
    r = await t.req('/verbas');
    assert.match(r.text, /falta R\$ 300,00/);
    r = await t.req(`/verbas/${f.id}/receber`, { method: 'POST', form: {} });
    assert.equal(r.location, '/verbas?ok=recebido', 'em branco recebe o que falta');
    r = await t.req('/verbas');
    assert.match(r.text, /Nenhuma verba a receber/);
    assert.match(r.text, /Laticínios Serra: <b>R\$ 500,00/);
    await t.req('/verbas', { method: 'POST', form: { supplier_name: 'Café Bom', promised: '100' } });
    const g = t.db.prepare("SELECT id FROM supplier_funds WHERE supplier_name = 'Café Bom'").get().id;
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    assert.equal((await comprador(`/verbas/${g}/cancelar`, { method: 'POST', form: {} })).status, 403);
    r = await t.req(`/verbas/${g}/cancelar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/verbas?ok=cancelado');
    assert.ok(t.db.prepare('SELECT canceled_at FROM supplier_funds WHERE id = ?').get(g).canceled_at);
    assert.equal((await t.req(`/verbas/${g}/receber`, { method: 'POST', form: { amount: '1' } })).status, 404);
  } finally { await t.close(); }
});

test('rendimento: calcula o custo de verdade, compara com o preço de venda e sugere preço', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const p = product(t, 'Alcatra', 'kg', 5500);
    for (const form of [{ product_id: p, bought_qty: '10', bought_total: '400', usable_qty: '11' }, { product_id: p, bought_qty: '10', bought_total: '0', usable_qty: '8' },
      { name: '', bought_qty: '10', bought_total: '400', usable_qty: '8' }, { product_id: p, bought_qty: '10', bought_total: '400', usable_qty: '8', byproduct: '400' }]) {
      const r = await t.req('/rendimento', { method: 'POST', form });
      assert.equal(r.location, '/rendimento?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/rendimento', { method: 'POST', form: { product_id: String(p), bought_qty: '10', bought_total: '400,00', usable_qty: '8', byproduct: '20,00' } });
    assert.equal(r.location, '/rendimento?ok=salvo');
    r = await t.req('/rendimento');
    assert.match(r.text, /R\$ 47,50\/kg/);
    assert.match(r.text, /R\$ 40,00\/kg/);
    assert.match(r.text, /margem 13,6%/);
    assert.match(r.text, /badge new">margem/, 'margem baixa em destaque');
    const markup = t.db.prepare('SELECT markup_pct FROM users WHERE id = ?').get(owner(t)).markup_pct;
    const sug = Math.ceil((4750 * (1 + markup / 100)) / 10) * 10;
    assert.match(r.text, new RegExp(`sugerido R\\$ ${(sug / 100).toFixed(2).replace('.', ',')}`));
    await t.req('/rendimento', { method: 'POST', form: { name: 'Alface', unit: 'caixa', bought_qty: '1', bought_total: '30', usable_qty: '0,9' } });
    r = await t.req('/rendimento');
    assert.match(r.text, /Alface/);
    const id = t.db.prepare("SELECT id FROM yield_tests WHERE name = 'Alface'").get().id;
    r = await t.req(`/rendimento/${id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/rendimento?ok=apagado');
    assert.equal(count(t, 'yield_tests'), 1);
  } finally { await t.close(); }
});

test('transferências: com uma loja explica; com duas manda, a outra confere a diferença e o saldo aparece', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/transferencias');
    assert.match(r.text, /mais de uma loja/);
    await t.req('/lojas', { method: 'POST', form: { name: 'Filial Bairro' } });
    const [centro, bairro] = t.db.prepare('SELECT id FROM stores ORDER BY id').all().map((s) => s.id);
    const leite = product(t, 'Leite', 'caixa');
    r = await t.req('/transferencias', { method: 'POST', form: { to_store_id: String(centro), product_0: String(leite), qty_0: '1' } });
    assert.equal(r.location, '/transferencias?erro=1', 'não manda para a própria loja');
    r = await t.req('/transferencias', { method: 'POST', form: { to_store_id: String(bairro) } });
    assert.equal(r.location, '/transferencias?erro=1', 'precisa de um item');
    r = await t.req('/transferencias', { method: 'POST', form: { to_store_id: String(bairro), product_0: String(leite), qty_0: '10', price_0: '5,00', name_1: 'Pão de queijo', unit_1: 'kg', qty_1: '2', note: 'No carro' } });
    const tr = t.db.prepare('SELECT * FROM store_transfers').get();
    assert.equal(r.location, `/transferencias/${tr.id}?ok=enviada`);
    assert.equal(tr.from_store_id, centro);
    r = await t.req(`/transferencias/${tr.id}`);
    assert.doesNotMatch(r.text, /Conferir o que chegou/, 'quem mandou não confere');
    assert.match(r.text, /Cancelar transferência/);
    r = await t.req(`/transferencias/${tr.id}?imprimir=1`);
    assert.match(r.text, /Quem conferiu na loja Filial Bairro/);
    // Caio trabalha só na filial.
    await t.req('/equipe/convites', { method: 'POST', form: { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador', store_id: String(bairro) } });
    const caio = t.browser();
    await caio(`/convite/${t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('caio@exemplo.com').token}`, { method: 'POST', form: { name: 'Caio', password: 'senha-da-pessoa' } });
    r = await caio('/hoje');
    assert.match(r.text, /Transferências de outra loja esperando conferência/);
    r = await caio(`/transferencias/${tr.id}`);
    assert.match(r.text, /Conferir o que chegou/);
    assert.equal((await caio(`/transferencias/${tr.id}/cancelar`, { method: 'POST', form: {} })).status, 404, 'quem recebe não cancela');
    const items = t.db.prepare('SELECT id FROM store_transfer_items WHERE transfer_id = ? ORDER BY id').all(tr.id).map((i) => i.id);
    r = await caio(`/transferencias/${tr.id}/receber`, { method: 'POST', form: { [`got_${items[0]}`]: 'abc' } });
    assert.equal(r.location, `/transferencias/${tr.id}?erro=1`);
    r = await caio(`/transferencias/${tr.id}/receber`, { method: 'POST', form: { [`got_${items[0]}`]: '9' } });
    assert.equal(r.location, `/transferencias/${tr.id}?ok=recebida`);
    assert.deepEqual(t.db.prepare('SELECT received_qty FROM store_transfer_items WHERE transfer_id = ? ORDER BY id').all(tr.id).map((i) => i.received_qty), [9, 2]);
    r = await t.req(`/transferencias/${tr.id}`);
    assert.match(r.text, /diferente/);
    assert.match(r.text, /Total: R\$ 45,00/);
    r = await t.req('/transferencias');
    assert.match(r.text, /Saldo do mês/);
    assert.match(r.text, /1 diferença/);
    assert.equal((await t.req(`/transferencias/${tr.id}/cancelar`, { method: 'POST', form: {} })).status, 404, 'recebida não cancela');
    await t.req('/transferencias', { method: 'POST', form: { to_store_id: String(bairro), product_0: String(leite), qty_0: '1' } });
    const tr2 = t.db.prepare('SELECT id FROM store_transfers ORDER BY id DESC').get().id;
    r = await t.req(`/transferencias/${tr2}`);
    assert.match(r.text, /escolha a loja Filial Bairro no alto da tela/, 'o dono vê como conferir');
    assert.equal((await t.req(`/transferencias/${tr2}/receber`, { method: 'POST', form: {} })).status, 404, 'precisa estar na loja que recebe');
    await t.req('/loja', { method: 'POST', form: { store_id: String(bairro) } });
    assert.equal((await t.req(`/transferencias/${tr2}/receber`, { method: 'POST', form: {} })).location, `/transferencias/${tr2}?ok=recebida`);
    assert.ok(did(t, 'transferencia_enviada') && did(t, 'transferencia_recebida'));
  } finally { await t.close(); }
});

test('Simples: faturamento por mês, alíquota efetiva, DAS, preencher pelas vendas e MEI', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/simples');
    assert.equal(r.status, 200);
    assert.match(r.text, /Confira os dados da empresa/);
    for (let k = 1; k <= 12; k++) {
      const m = new Date(Date.UTC(2026, 11 - k, 1)).toISOString().slice(0, 7);
      r = await t.req('/simples/mes', { method: 'POST', form: { month: m, amount: '40.000,00' } });
      assert.equal(r.location, '/simples?ok=mes');
    }
    r = await t.req('/simples/mes', { method: 'POST', form: { month: '2027-01', amount: '1' } });
    assert.equal(r.location, '/simples?erro=mes', 'mês futuro não');
    r = await t.req('/simples/mes', { method: 'POST', form: { month: '2026-12', amount: 'abc' } });
    assert.equal(r.location, '/simples?erro=mes');
    await t.req('/simples/mes', { method: 'POST', form: { month: '2026-12', amount: '50000' } });
    r = await t.req('/simples');
    assert.match(r.text, /R\$ 480\.000,00/);
    assert.match(r.text, /faixa 3, nominal 9,5%/);
    // (480.000 × 9,5% − 13.860) ÷ 480.000 = 6,6125% → 6,61%; DAS de dez = 50.000 × 6,61%.
    assert.match(r.text, /6,61%/);
    assert.match(r.text, /R\$ 3\.305,00/);
    await t.req('/simples/mes', { method: 'POST', form: { month: '2026-12', amount: '' } });
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM revenue_months WHERE month = '2026-12'").get().c, 0, 'em branco apaga');
    t.db.prepare("DELETE FROM revenue_months WHERE month = '2026-11'").run();
    const st = t.db.prepare('SELECT id FROM stores').get().id;
    t.db.prepare("INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, '2026-11-03', 100000), (?, ?, '2026-11-04', 150000)").run(owner(t), st, owner(t), st);
    r = await t.req('/simples');
    assert.match(r.text, /Usar as vendas do dia/);
    r = await t.req('/simples/usar-vendas', { method: 'POST', form: {} });
    assert.equal(r.location, '/simples?ok=vendas');
    assert.equal(t.db.prepare("SELECT amount_cents FROM revenue_months WHERE month = '2026-11'").get().amount_cents, 250000);
    assert.equal(t.db.prepare("SELECT amount_cents FROM revenue_months WHERE month = '2026-10'").get().amount_cents, 4000000, 'não muda o que já estava');
    r = await t.req('/simples/empresa', { method: 'POST', form: { regime: 'mei', opened_month: '2027-02' } });
    assert.equal(r.location, '/simples?erro=regime');
    r = await t.req('/simples/empresa', { method: 'POST', form: { regime: 'mei' } });
    assert.equal(r.location, '/simples?ok=regime');
    r = await t.req('/simples');
    assert.match(r.text, /do limite do MEI/);
    assert.match(r.text, /passou do limite do MEI/);
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    assert.equal((await comprador('/simples')).status, 403);
  } finally { await t.close(); }
});

test('provisão: separa por mês pelo salário, conta desde a contratação e compara com o guardado', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/provisoes');
    assert.match(r.text, /Ninguém com salário salvo/);
    await t.req('/pagamento-equipe/salarios', { method: 'POST', form: { person: 'Bruno', salary: '3.000,00' } });
    r = await t.req('/provisoes');
    assert.match(r.text, /R\$ 630,00/, 'por mês');
    assert.match(r.text, /12 meses de 13º/);
    r = await t.req('/provisoes/contratacao', { method: 'POST', form: { person: 'Bruno', hired_on: '2027-01-01' } });
    assert.equal(r.location, '/provisoes?erro=contratacao');
    r = await t.req('/provisoes/contratacao', { method: 'POST', form: { person: 'Bruno', hired_on: '2026-03-10' } });
    assert.equal(r.location, '/provisoes?ok=contratacao');
    r = await t.req('/provisoes');
    assert.match(r.text, /desde 10\/03\/2026/);
    assert.match(r.text, /10 meses de 13º · 10 meses de férias/);
    // 10 × (250 + 333,33) + FGTS 8% = 5.833,30 + 466,66.
    assert.match(r.text, /R\$ 6\.299,96/);
    r = await t.req('/provisoes/guardado', { method: 'POST', form: { amount: '0' } });
    assert.equal(r.location, '/provisoes?erro=deposito');
    await t.req('/provisoes/guardado', { method: 'POST', form: { amount: '7.000,00', note: 'Poupança' } });
    await t.req('/provisoes/guardado', { method: 'POST', form: { amount: '-500' } });
    r = await t.req('/provisoes');
    assert.match(r.text, /R\$ 6\.500,00/);
    assert.match(r.text, /de folga/);
    const d = t.db.prepare('SELECT id FROM provision_deposits WHERE amount_cents < 0').get().id;
    r = await t.req(`/provisoes/guardado/${d}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/provisoes?ok=apagado');
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    assert.equal((await comprador('/provisoes')).status, 403);
  } finally { await t.close(); }
});

test('banco de horas: lança, compensa, mostra o saldo e só quem aprova lança', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ person: '', kind: 'extra', hours: '2' }, { person: 'Bruno', kind: 'extra', hours: 'x' }, { person: 'Bruno', kind: 'extra', hours: '-2' },
      { person: 'Bruno', kind: 'extra', hours: '2', day: '2026-01-01' }, { person: 'Bruno', kind: 'extra', hours: '25' }]) {
      const r = await t.req('/banco-horas', { method: 'POST', form });
      assert.equal(r.location, '/banco-horas?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/banco-horas', { method: 'POST', form: { person: 'Bruno', kind: 'extra', hours: '2:30', day: '2026-07-01' } });
    assert.equal(r.location, '/banco-horas?ok=salvo&pessoa=Bruno');
    await t.req('/banco-horas', { method: 'POST', form: { person: 'Bruno', kind: 'folga', hours: '1h', day: '2026-12-15' } });
    await t.req('/banco-horas', { method: 'POST', form: { person: 'Carla', kind: 'ajuste', hours: '-0:30' } });
    r = await t.req('/banco-horas');
    assert.match(r.text, /Bruno<\/a>: <b>1h30<\/b>/);
    assert.match(r.text, /vencem até 28\/12\/2026/);
    assert.match(r.text, /Carla<\/a>: <b>−0h30<\/b>/);
    r = await t.req('/banco-horas?pessoa=bruno');
    assert.match(r.text, /Banco de horas · Bruno/);
    const leitor = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await leitor('/banco-horas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Só o dono da conta ou quem aprova compras lança aqui/);
    assert.equal((await leitor('/banco-horas', { method: 'POST', form: { person: 'X', kind: 'extra', hours: '1' } })).status, 403);
    const e = t.db.prepare("SELECT id FROM hour_bank WHERE person = 'Carla'").get().id;
    r = await t.req(`/banco-horas/${e}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/banco-horas?ok=apagado&pessoa=Carla');
  } finally { await t.close(); }
});

test('relógio de luz: cadastra, anota leituras em ordem, estima a conta e avisa gasto alto', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/energia/relogios', { method: 'POST', form: { name: 'Relógio da loja', tariff: 'abc' } });
    assert.equal(r.location, '/energia?erro=relogio');
    r = await t.req('/energia/relogios', { method: 'POST', form: { name: 'Relógio da loja', tariff: '0,90' } });
    assert.equal(r.location, '/energia?ok=relogio');
    const m = t.db.prepare('SELECT id FROM energy_meters').get().id;
    for (const [day, reading] of [['2026-12-15', '1000'], ['2026-12-16', '1050'], ['2026-12-17', '1100'], ['2026-12-18', '1150']]) {
      r = await t.req(`/energia/${m}/leitura`, { method: 'POST', form: { day, reading } });
      assert.equal(r.location, '/energia?ok=leitura', day);
    }
    r = await t.req(`/energia/${m}/leitura`, { method: 'POST', form: { day: '2026-12-19', reading: '1100' } });
    assert.equal(r.location, '/energia?erro=leitura', 'não volta para trás');
    r = await t.req(`/energia/${m}/leitura`, { method: 'POST', form: { day: '2026-12-18', reading: '1160' } });
    assert.equal(r.location, '/energia?erro=leitura', 'uma por dia');
    r = await t.req('/energia');
    assert.match(r.text, /50 kWh/);
    assert.doesNotMatch(r.text, /O gasto subiu/);
    await t.req(`/energia/${m}/leitura`, { method: 'POST', form: { day: '2026-12-20', reading: '1.350' } });
    r = await t.req('/energia');
    assert.match(r.text, /O gasto subiu 100%/);
    // 350 kWh em 5 dias = 70 por dia; 2.100 kWh em 30 dias a R$ 0,90.
    assert.match(r.text, /70 kWh/);
    assert.match(r.text, /2100 kWh/);
    assert.match(r.text, /R\$ 1\.890,00/);
    r = await t.req(`/energia/${m}/tarifa`, { method: 'POST', form: { tariff: '1,00' } });
    assert.equal(r.location, '/energia?ok=tarifa');
    const rid = t.db.prepare("SELECT id FROM energy_readings WHERE day = '2026-12-20'").get().id;
    r = await t.req(`/energia/leituras/${rid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/energia?ok=apagado');
    r = await t.req(`/energia/${m}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/energia?ok=arquivado');
    assert.equal((await t.req(`/energia/${m}/leitura`, { method: 'POST', form: { reading: '2000' } })).status, 404);
  } finally { await t.close(); }
});

test('seguros: anota apólice, avisa o vencimento, sinistro pago e renovação', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ insurer: '', starts_on: '2026-01-10', ends_on: '2027-01-10' }, { insurer: 'Porto', starts_on: '2026-01-10', ends_on: '2026-01-10' },
      { insurer: 'Porto', starts_on: '2026-01-10', ends_on: '2027-01-10', premium: 'abc' }, { insurer: 'Porto', starts_on: '2026-01-10', ends_on: '2027-01-10', installments: '13' }]) {
      const r = await t.req('/seguros', { method: 'POST', form });
      assert.equal(r.location, '/seguros?erro=apolice', JSON.stringify(form));
    }
    let r = await t.req('/seguros', { method: 'POST', form: { insurer: 'Porto', kind: 'empresarial', starts_on: '2026-01-10', ends_on: '2027-01-10', coverage: '300.000,00',
      premium: '2.400,00', installments: '4', broker: 'Marta', broker_phone: '(62) 3333-4444' } });
    assert.equal(r.location, '/seguros?ok=salvo');
    const p = t.db.prepare('SELECT id FROM insurance_policies').get().id;
    r = await t.req('/seguros');
    assert.match(r.text, /vence logo/);
    assert.match(r.text, /4x de R\$ 600,00/);
    assert.match(r.text, /href="tel:6233334444"/);
    r = await t.req('/hoje');
    assert.match(r.text, /Seguros que vencem em até 30 dias/);
    r = await t.req(`/seguros/${p}/sinistros`, { method: 'POST', form: { description: '' } });
    assert.equal(r.location, '/seguros?erro=sinistro');
    await t.req(`/seguros/${p}/sinistros`, { method: 'POST', form: { description: 'Queima do compressor', claimed: '8.000' } });
    const c = t.db.prepare('SELECT id FROM insurance_claims').get().id;
    r = await t.req(`/seguros/sinistros/${c}/fechar`, { method: 'POST', form: { status: 'pago' } });
    assert.equal(r.location, '/seguros?erro=fechar', 'pago precisa do valor');
    r = await t.req(`/seguros/sinistros/${c}/fechar`, { method: 'POST', form: { status: 'pago', paid: '6.500' } });
    assert.equal(r.location, '/seguros?ok=fechado');
    r = await t.req(`/seguros?renovar=${p}`);
    assert.match(r.text, /Renovar a apólice da Porto/);
    assert.match(r.text, /value="2027-01-10"/);
    assert.match(r.text, /value="2028-01-10"/);
    r = await t.req('/seguros', { method: 'POST', form: { insurer: 'Porto', kind: 'empresarial', starts_on: '2027-01-10', ends_on: '2028-01-10', premium: '2.600', renewed_from: String(p) } });
    assert.equal(r.location, '/seguros?ok=salvo');
    assert.ok(t.db.prepare('SELECT archived_at FROM insurance_policies WHERE id = ?').get(p).archived_at, 'a antiga sai da lista');
    assert.equal(t.db.prepare('SELECT renewed_from FROM insurance_policies WHERE id <> ?').get(p).renewed_from, p);
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    assert.equal((await comprador('/seguros')).status, 200);
    assert.equal((await comprador('/seguros', { method: 'POST', form: { insurer: 'X' } })).status, 403);
    assert.ok(did(t, 'seguro_renovado'));
  } finally { await t.close(); }
});

test('chaves: cadastra, entrega, mostra com quem está, devolve e avisa cópias a mais', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/chaves', { method: 'POST', form: { label: '', copies: '1' } });
    assert.equal(r.location, '/chaves?erro=chave');
    r = await t.req('/chaves', { method: 'POST', form: { label: 'Porta da frente', copies: '2' } });
    assert.equal(r.location, '/chaves?ok=chave');
    const k = t.db.prepare('SELECT id FROM store_keys').get().id;
    r = await t.req(`/chaves/${k}/entregar`, { method: 'POST', form: { person: '' } });
    assert.equal(r.location, '/chaves?erro=entregue');
    await t.req(`/chaves/${k}/entregar`, { method: 'POST', form: { person: 'Bruno', given_on: '2026-12-01', note: 'Abre aos sábados' } });
    await t.req(`/chaves/${k}/entregar`, { method: 'POST', form: { person: 'Carla' } });
    await t.req(`/chaves/${k}/entregar`, { method: 'POST', form: { person: 'Davi' } });
    r = await t.req('/chaves');
    assert.match(r.text, /<b>Bruno<\/b>: Porta da frente \(desde 01\/12\)/);
    assert.match(r.text, /3 entregues, mais que as cópias/);
    assert.match(r.text, /Não anote aqui a senha do alarme/);
    const h = t.db.prepare("SELECT id FROM key_holders WHERE person = 'Davi'").get().id;
    r = await t.req(`/chaves/entregas/${h}/devolver`, { method: 'POST', form: {} });
    assert.equal(r.location, '/chaves?ok=devolvida');
    assert.equal((await t.req(`/chaves/entregas/${h}/devolver`, { method: 'POST', form: {} })).status, 404);
    r = await t.req('/chaves');
    assert.match(r.text, /0 na loja/);
    assert.match(r.text, /Antes: Davi/);
    r = await t.req(`/chaves/${k}/copias`, { method: 'POST', form: { copies: '3' } });
    assert.equal(r.location, '/chaves?ok=copias');
    r = await t.req('/chaves');
    assert.match(r.text, /1 na loja/);
    r = await t.req(`/chaves/${k}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/chaves?ok=arquivado');
    r = await t.req('/chaves');
    assert.match(r.text, /Nenhuma chave cadastrada/);
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe nos lançamentos desta, e o JSON da conta leva tudo', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/doacoes', { method: 'POST', form: { institution: 'Asilo Bom Pastor', name: 'Pão', qty: '1' } });
    await t.req('/verbas', { method: 'POST', form: { supplier_name: 'Serra', promised: '100' } });
    await t.req('/chaves', { method: 'POST', form: { label: 'Porta' } });
    await t.req('/seguros', { method: 'POST', form: { insurer: 'Porto', starts_on: '2026-01-10', ends_on: '2027-01-10' } });
    await t.req('/banco-horas', { method: 'POST', form: { person: 'Bruno', kind: 'extra', hours: '1' } });
    await t.req('/simples/mes', { method: 'POST', form: { month: '2026-11', amount: '1000' } });
    const outro = t.browser();
    await signup(outro, 'beto@exemplo.com', 'Padaria Sol');
    const d = t.db.prepare('SELECT id FROM donations').get().id;
    const f = t.db.prepare('SELECT id FROM supplier_funds').get().id;
    const k = t.db.prepare('SELECT id FROM store_keys').get().id;
    const p = t.db.prepare('SELECT id FROM insurance_policies').get().id;
    assert.equal((await outro(`/doacoes/${d}/apagar`, { method: 'POST', form: {} })).status, 404);
    assert.equal((await outro(`/verbas/${f}/receber`, { method: 'POST', form: { amount: '1' } })).status, 404);
    assert.equal((await outro(`/chaves/${k}/entregar`, { method: 'POST', form: { person: 'X' } })).status, 404);
    assert.equal((await outro(`/seguros/${p}/sinistros`, { method: 'POST', form: { description: 'X' } })).status, 404);
    const r = await outro('/doacoes');
    assert.doesNotMatch(r.text, /Asilo Bom Pastor/);
    assert.doesNotMatch((await outro('/banco-horas')).text, /Bruno/);
    assert.doesNotMatch((await outro('/simples')).text, /R\$ 1\.000,00/);
    const json = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(json.doacoes.length, 1);
    assert.equal(json.verbas_de_fornecedor[0].supplier_name, 'Serra');
    assert.equal(json.chaves[0].label, 'Porta');
    assert.equal(json.seguros[0].insurer, 'Porto');
    assert.equal(json.banco_de_horas[0].minutes, 60);
    assert.equal(json.faturamento.meses[0].amount_cents, 100000);
    for (const k2 of ['rendimento', 'transferencias_entre_lojas', 'provisoes', 'relogios_de_luz']) assert.ok(k2 in json, k2);
    const home = await t.req('/cotacoes');
    assert.equal(home.status, 200);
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

test('migração 25: um banco da versão 24 passa para a 25 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig25-'));
  const file = path.join(dir, 'v24.db');
  try {
    const old = buildAt(file, 24);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990)").run(acc);
    old.prepare("INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, '2026-12-01', 50000)").run(acc, st);
    old.prepare("INSERT INTO staff_salaries (account_id, person_key, person, salary_cents) VALUES (?, 'bruno', 'Bruno', 300000)").run(acc);
    old.prepare("INSERT INTO loyalty_customers (account_id, name) VALUES (?, 'Maria')").run(acc);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 25);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
      assert.deepEqual(Object.keys(after[0] || {}), Object.keys(rows[0] || {}), `${name}: nenhuma coluna nova`);
    }
    for (const n of ['donations', 'supplier_funds', 'supplier_fund_receipts', 'yield_tests', 'store_transfers', 'store_transfer_items', 'simples_settings', 'revenue_months',
      'staff_hires', 'provision_deposits', 'hour_bank', 'energy_meters', 'energy_readings', 'insurance_policies', 'insurance_claims', 'store_keys', 'key_holders']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (24) funciona nas telas da décima oitava rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig25b-'));
  const file = path.join(dir, 'v24.db');
  try {
    buildAt(file, 24).close();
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
      await go('/doacoes', { institution: 'Lar', name: 'Pão', qty: '1' });
      await go('/verbas', { supplier_name: 'Serra', promised: '100' });
      await go('/energia/relogios', { name: 'Loja' });
      await go('/seguros', { insurer: 'Porto', starts_on: '2026-01-10', ends_on: '2027-01-10' });
      await go('/chaves', { label: 'Porta' });
      await go('/banco-horas', { person: 'Bruno', kind: 'extra', hours: '1' });
      await go('/rendimento', { name: 'Alcatra', bought_qty: '10', bought_total: '400', usable_qty: '8' });
      for (const p of ['/doacoes', '/doacoes/termo?mes=2026-12&instituicao=Lar', '/verbas', '/rendimento', '/transferencias', '/simples', '/provisoes', '/banco-horas',
        '/energia', '/seguros', '/chaves', '/hoje', '/conta', '/conta/exportar', '/cotacoes', '/fidelidade', '/pagamento-equipe']) {
        const r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
