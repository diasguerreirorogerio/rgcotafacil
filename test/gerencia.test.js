'use strict';
// Vigésima rodada, pelo servidor de verdade: convênios com empresas, cartão de crédito da loja, contratos, obras e
// reformas, treinamentos, faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos e agenda de impostos e
// obrigações. No fim, a migração 27 num banco da versão anterior (26) e as telas novas num banco que veio dela.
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
// 21/12/2026, segunda-feira, meio-dia em Brasília.
const NOW = '2026-12-21T15:00:00Z';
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

test('convênios: cadastra empresa e pessoas, respeita o limite, fecha, monta o texto, recebe e desfaz', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/convenios');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma empresa no convênio/);
    for (const form of [{ name: '' }, { name: 'X', doc: '123' }, { name: 'X', discount_pct: '60' }, { name: 'X', due_days: '99' }]) {
      r = await t.req('/convenios', { method: 'POST', form });
      assert.equal(r.location, '/convenios?erro=1', JSON.stringify(form));
    }
    r = await t.req('/convenios', { method: 'POST', form: { name: 'Oficina do Zé', doc: '11.222.333/0001-81', contact: 'Márcia', phone: '(11) 98888-7777', due_days: '5', discount_pct: '5' } });
    const cid = t.db.prepare('SELECT id FROM company_accounts').get().id;
    assert.equal(r.location, `/convenios/${cid}?ok=empresa`);
    r = await t.req(`/convenios/${cid}/pessoas`, { method: 'POST', form: { person: '' } });
    assert.equal(r.location, `/convenios/${cid}?erro=pessoa`);
    await t.req(`/convenios/${cid}/pessoas`, { method: 'POST', form: { person: 'Bruno', badge: '0012', limit: '100,00' } });
    await t.req(`/convenios/${cid}/pessoas`, { method: 'POST', form: { person: 'Carla' } });
    const [bruno, carla] = t.db.prepare('SELECT id FROM company_members ORDER BY id').all().map((x) => x.id);
    r = await t.req(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(bruno), amount: '0' } });
    assert.equal(r.location, `/convenios/${cid}?erro=compra`);
    r = await t.req(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(bruno), amount: '80,00', bought_on: '2026-12-10' } });
    assert.equal(r.location, `/convenios/${cid}?ok=compra`);
    r = await t.req(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(bruno), amount: '30,00' } });
    assert.equal(r.location, `/convenios/${cid}?erro=limite`, 'passa do limite de R$ 100');
    r = await t.req(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(bruno), amount: '30,00', over: '1' } });
    assert.equal(r.location, `/convenios/${cid}?ok=compra`);
    await t.req(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(carla), amount: '50,00', bought_on: '2026-12-15', note: 'Cupom 77' } });
    r = await t.req(`/convenios/${cid}`);
    assert.match(r.text, /R\$ 160,00/);
    assert.match(r.text, /passou R\$ 10,00/);
    r = await t.req('/convenios');
    assert.match(r.text, /1 passou do limite/);
    // Fecha até o dia 15: entra tudo menos a compra de hoje (21).
    r = await t.req(`/convenios/${cid}/fechar`, { method: 'POST', form: { period_end: '2026-12-25' } });
    assert.equal(r.location, `/convenios/${cid}?erro=fechar`, 'não fecha no futuro');
    r = await t.req(`/convenios/${cid}/fechar`, { method: 'POST', form: { period_end: '2026-12-15' } });
    const fid = t.db.prepare('SELECT id FROM company_closings').get().id;
    assert.equal(r.location, `/convenios/${cid}?ok=fechado&fechamento=${fid}`);
    const cl = t.db.prepare('SELECT * FROM company_closings').get();
    assert.deepEqual([cl.total_cents, cl.discount_cents, cl.period_start, cl.period_end, cl.due_on], [13000, 650, '2026-12-10', '2026-12-15', '2026-12-26']);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM company_purchases WHERE closing_id IS NULL').get().c, 1);
    r = await t.req(r.location);
    assert.match(r.text, /Fechamento do convênio da Oficina do Zé \(10\/12\/2026 a 15\/12\/2026\)/);
    assert.match(r.text, /A pagar: R\$ 123,50, até 26\/12\/2026/);
    assert.match(r.text, /https:\/\/wa\.me\/5511988887777\?text=/);
    r = await t.req(`/convenios/fechamentos/${fid}/imprimir`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Extrato do convênio/);
    assert.match(r.text, /Cupom 77/);
    // Desfazer devolve as compras; fechar de novo e receber.
    await t.req(`/convenios/fechamentos/${fid}/desfazer`, { method: 'POST', form: {} });
    assert.equal(count(t, 'company_closings'), 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM company_purchases WHERE closing_id IS NULL').get().c, 3);
    await t.req(`/convenios/${cid}/fechar`, { method: 'POST', form: { period_end: '2026-12-21' } });
    const f2 = t.db.prepare('SELECT * FROM company_closings').get();
    assert.equal(f2.total_cents, 16000);
    r = await t.req(`/convenios/fechamentos/${f2.id}/pago`, { method: 'POST', form: { paid: '' } });
    assert.equal(r.location, `/convenios/${cid}?ok=pago`);
    assert.equal(t.db.prepare('SELECT paid_cents FROM company_closings').get().paid_cents, 15200);
    r = await t.req(`/convenios/fechamentos/${f2.id}/desfazer`, { method: 'POST', form: {} });
    assert.equal(r.status, 404, 'fechamento pago não se desfaz');
    r = await t.req(`/convenios/${cid}/fechar`, { method: 'POST', form: { period_end: '2026-12-21' } });
    assert.equal(r.location, `/convenios/${cid}?erro=vazio`);
    // Compra fechada não se apaga.
    const closedP = t.db.prepare('SELECT id FROM company_purchases LIMIT 1').get().id;
    r = await t.req(`/convenios/compras/${closedP}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    for (const a of ['convenio', 'convenio_pessoa', 'convenio_compra', 'convenio_fechado', 'convenio_fechamento_desfeito', 'convenio_pago']) assert.ok(did(t, a), a);
    await t.req(`/convenios/${cid}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/convenios');
    assert.match(r.text, /Nenhuma empresa no convênio/);
  } finally { await t.close(); }
});

test('convênios: quem compra anota compra, mas não fecha nem cadastra; só leitura não anota', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/convenios', { method: 'POST', form: { name: 'Escola Estadual' } });
    const cid = t.db.prepare('SELECT id FROM company_accounts').get().id;
    await t.req(`/convenios/${cid}/pessoas`, { method: 'POST', form: { person: 'Prof. Lia' } });
    const mid = t.db.prepare('SELECT id FROM company_members').get().id;
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await buyer(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(mid), amount: '12,50' } });
    assert.equal(r.location, `/convenios/${cid}?ok=compra`);
    r = await buyer(`/convenios/${cid}/fechar`, { method: 'POST', form: { period_end: '2026-12-21' } });
    assert.equal(r.status, 403);
    r = await buyer('/convenios', { method: 'POST', form: { name: 'Outra' } });
    assert.equal(r.status, 403);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    r = await reader(`/convenios/${cid}/compras`, { method: 'POST', form: { member_id: String(mid), amount: '5' } });
    assert.equal(r.status, 403);
    r = await reader(`/convenios/${cid}`);
    assert.equal(r.status, 200);
    assert.equal(count(t, 'company_purchases'), 1);
  } finally { await t.close(); }
});

test('cartão da loja: parcelas nas faturas certas, lança e atualiza em A pagar, avisa em Hoje', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ name: '', closing_day: '25', due_day: '5' }, { name: 'PJ', closing_day: '0', due_day: '5' }, { name: 'PJ', closing_day: '25', due_day: '5', last4: '12' }]) {
      const r = await t.req('/cartoes', { method: 'POST', form });
      assert.equal(r.location, '/cartoes?erro=cartao', JSON.stringify(form));
    }
    let r = await t.req('/cartoes', { method: 'POST', form: { name: 'Cartão PJ', last4: '4321', closing_day: '15', due_day: '25', limit: '5.000,00' } });
    assert.equal(r.location, '/cartoes?ok=cartao');
    const cid = t.db.prepare('SELECT id FROM store_cards').get().id;
    r = await t.req(`/cartoes/${cid}/compras`, { method: 'POST', form: { description: 'Prateleiras', amount: '900,00', installments: '30' } });
    assert.equal(r.location, `/cartoes/${cid}?erro=compra`);
    // Dia 10: fatura que fecha 15/12 e vence 25/12. Três parcelas de R$ 300.
    await t.req(`/cartoes/${cid}/compras`, { method: 'POST', form: { description: 'Prateleiras', supplier_name: 'Atacado Sul', amount: '900,00', installments: '3', bought_on: '2026-12-10' } });
    // Dia 20: já depois do fechamento, vai para a fatura de janeiro.
    await t.req(`/cartoes/${cid}/compras`, { method: 'POST', form: { description: 'Sacolas', amount: '120,00', bought_on: '2026-12-20' } });
    r = await t.req(`/cartoes/${cid}?mes=2026-12`);
    assert.match(r.text, /Prateleiras/);
    assert.match(r.text, /1 de 3/);
    assert.match(r.text, /R\$ 300,00/);
    assert.doesNotMatch(r.text, /Sacolas<\/b>/);
    r = await t.req(`/cartoes/${cid}?mes=2027-01`);
    assert.match(r.text, /R\$ 420,00/);
    r = await t.req('/cartoes');
    assert.match(r.text, /Limite tomado: <b>R\$ 720,00<\/b>/, 'fatura aberta (jan) e as seguintes');
    // A fatura de dezembro já fechou e vence em 4 dias: aparece em Hoje até ser lançada.
    r = await t.req('/hoje');
    assert.match(r.text, /Fatura do cartão da loja vencendo/);
    r = await t.req(`/cartoes/${cid}/lancar`, { method: 'POST', form: { mes: '2027-03' } });
    assert.equal(r.location, `/cartoes/${cid}?mes=2027-03&erro=lancar`);
    r = await t.req(`/cartoes/${cid}/lancar`, { method: 'POST', form: { mes: '2026-12' } });
    assert.equal(r.location, `/cartoes/${cid}?mes=2026-12&ok=lancada`);
    const p = t.db.prepare('SELECT * FROM payables').get();
    assert.deepEqual([p.amount_cents, p.due_on, p.supplier_name], [30000, '2026-12-25', 'Cartão PJ']);
    assert.match(p.description, /final 4321/);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Fatura do cartão da loja vencendo/);
    // Compra esquecida de dezembro: a fatura muda e o valor em A pagar é atualizado.
    await t.req(`/cartoes/${cid}/compras`, { method: 'POST', form: { description: 'Lâmpadas', amount: '50,00', bought_on: '2026-12-01' } });
    r = await t.req(`/cartoes/${cid}?mes=2026-12`);
    assert.match(r.text, /A fatura mudou depois/);
    r = await t.req(`/cartoes/${cid}/lancar`, { method: 'POST', form: { mes: '2026-12' } });
    assert.equal(r.location, `/cartoes/${cid}?mes=2026-12&ok=atualizada`);
    assert.equal(t.db.prepare('SELECT amount_cents FROM payables').get().amount_cents, 35000);
    assert.equal(count(t, 'payables'), 1);
    t.db.prepare("UPDATE payables SET paid_at = '2026-12-21 10:00:00'").run();
    await t.req(`/cartoes/${cid}/compras`, { method: 'POST', form: { description: 'Fita', amount: '10,00', bought_on: '2026-12-02' } });
    r = await t.req(`/cartoes/${cid}/lancar`, { method: 'POST', form: { mes: '2026-12' } });
    assert.equal(r.location, `/cartoes/${cid}?mes=2026-12&erro=paga`);
    assert.equal(t.db.prepare('SELECT amount_cents FROM payables').get().amount_cents, 35000);
    // Só quem aprova vê o cartão.
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer('/cartoes');
    assert.equal(r.status, 403);
    for (const a of ['cartao_loja', 'cartao_compra', 'cartao_fatura_lancada', 'cartao_fatura_atualizada']) assert.ok(did(t, a), a);
  } finally { await t.close(); }
});

test('contratos: anota, avisa no prazo do aviso prévio, reajusta, renova e tira da lista', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/contratos', { method: 'POST', form: { title: 'Aluguel', starts_on: '2026-01-01', ends_on: '2025-01-01' } });
    assert.equal(r.location, '/contratos?erro=contrato');
    r = await t.req('/contratos', { method: 'POST', form: {
      title: 'Aluguel da loja', kind: 'aluguel', party: 'Imobiliária Central', monthly: '3.500,00', starts_on: '2024-03-15', ends_on: '2027-03-14',
      notice_days: '90', auto_renew: '1', adjust_month: '3', adjust_index: 'igpm', penalty: '3 aluguéis',
    } });
    assert.equal(r.location, '/contratos?ok=salvo');
    await t.req('/contratos', { method: 'POST', form: { title: 'Internet', kind: 'internet', monthly: '150', starts_on: '2025-06-01' } });
    r = await t.req('/contratos');
    assert.match(r.text, /no prazo do aviso prévio/);
    assert.match(r.text, /avisar até 14\/12\/2026/);
    assert.match(r.text, /próximo reajuste 15\/03\/2027 pelo IGP-M/);
    assert.match(r.text, /sem data para acabar/);
    assert.match(r.text, /R\$ 3\.650,00/);
    r = await t.req('/hoje');
    assert.match(r.text, /Contratos no prazo do aviso prévio/);
    const k = t.db.prepare("SELECT id FROM store_contracts WHERE title = 'Aluguel da loja'").get().id;
    r = await t.req(`/contratos/${k}/reajuste`, { method: 'POST', form: { monthly: 'abc' } });
    assert.equal(r.location, '/contratos?erro=reajuste');
    await t.req(`/contratos/${k}/reajuste`, { method: 'POST', form: { monthly: '3.675,00', day: '2026-03-15', note: 'IGP-M' } });
    assert.equal(t.db.prepare('SELECT monthly_cents FROM store_contracts WHERE id = ?').get(k).monthly_cents, 367500);
    r = await t.req('/contratos');
    assert.match(r.text, /reajuste de R\$ 3\.500,00 para R\$ 3\.675,00 \(5%\)/);
    r = await t.req(`/contratos/${k}/renovar`, { method: 'POST', form: { ends_on: '2026-01-01' } });
    assert.equal(r.location, '/contratos?erro=renovar');
    await t.req(`/contratos/${k}/renovar`, { method: 'POST', form: { months: '36' } });
    assert.equal(t.db.prepare('SELECT ends_on FROM store_contracts WHERE id = ?').get(k).ends_on, '2030-03-14');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Contratos no prazo do aviso prévio/);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer('/contratos');
    assert.equal(r.status, 200);
    r = await buyer(`/contratos/${k}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.status, 403);
    await t.req(`/contratos/${k}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/contratos');
    assert.doesNotMatch(r.text, /<h2>Aluguel da loja/);
    for (const a of ['contrato', 'contrato_reajuste', 'contrato_renovado', 'contrato_arquivado']) assert.ok(did(t, a), a);
  } finally { await t.close(); }
});

test('obras: orçamento por etapa, gastos, a pagar, estouro e conclusão', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/obras', { method: 'POST', form: { title: '', budget: '10' } });
    assert.equal(r.location, '/obras?erro=obra');
    r = await t.req('/obras', { method: 'POST', form: { title: 'Reforma da padaria', budget: '10.000,00', starts_on: '2026-11-01', target_on: '2026-12-10' } });
    const oid = t.db.prepare('SELECT id FROM store_projects').get().id;
    assert.equal(r.location, `/obras/${oid}?ok=obra`);
    await t.req(`/obras/${oid}/etapas`, { method: 'POST', form: { stage: 'Pintura', budget: '3.000,00' } });
    await t.req(`/obras/${oid}/etapas`, { method: 'POST', form: { stage: 'Pintura', budget: '2.000,00' } });
    assert.equal(t.db.prepare('SELECT budget_cents FROM project_budgets').get().budget_cents, 200000, 'mesma etapa atualiza');
    r = await t.req(`/obras/${oid}/gastos`, { method: 'POST', form: { description: 'Tinta', amount: '0' } });
    assert.equal(r.location, `/obras/${oid}?erro=gasto`);
    await t.req(`/obras/${oid}/gastos`, { method: 'POST', form: { description: 'Tinta e massa', stage: 'Pintura', amount: '1.800,00', spent_on: '2026-11-20' } });
    await t.req(`/obras/${oid}/gastos`, { method: 'POST', form: { description: 'Pintor', stage: 'Pintura', amount: '700,00', unpaid: '1' } });
    await t.req(`/obras/${oid}/gastos`, { method: 'POST', form: { description: 'Caçamba', amount: '400,00' } });
    r = await t.req(`/obras/${oid}`);
    assert.match(r.text, /R\$ 2\.900,00/);
    assert.match(r.text, /R\$ 500,00 acima/);
    assert.match(r.text, /R\$ 700,00/);
    assert.match(r.text, /a pagar/);
    assert.match(r.text, /Geral/);
    r = await t.req('/obras');
    assert.match(r.text, /passou da previsão/);
    const unpaid = t.db.prepare('SELECT id FROM project_costs WHERE paid = 0').get().id;
    await t.req(`/obras/gastos/${unpaid}/pago`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM project_costs WHERE paid = 0').get().c, 0);
    await t.req(`/obras/${oid}/concluir`, { method: 'POST', form: {} });
    r = await t.req('/obras');
    assert.match(r.text, /concluída/);
    const g = t.db.prepare("SELECT id FROM project_costs WHERE description = 'Caçamba'").get().id;
    await t.req(`/obras/gastos/${g}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'project_costs'), 2);
    for (const a of ['obra', 'obra_etapa', 'obra_gasto', 'obra_gasto_pago', 'obra_concluida', 'obra_gasto_apagado']) assert.ok(did(t, a), a);
  } finally { await t.close(); }
});

test('treinamentos: vários de uma vez, validade, refeito substitui o antigo e aviso em Hoje', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/treinamentos', { method: 'POST', form: { people: '', course: 'Boas práticas' } });
    assert.equal(r.location, '/treinamentos?erro=1');
    r = await t.req('/treinamentos', { method: 'POST', form: { people: 'Bruno\nCarla', course: 'Boas práticas de manipulação de alimentos', done_on: '2025-12-30', valid_months: '12', hours: '8' } });
    assert.equal(r.location, '/treinamentos?ok=salvo');
    assert.equal(count(t, 'trainings'), 2);
    assert.equal(t.db.prepare('SELECT expires_on FROM trainings LIMIT 1').get().expires_on, '2026-12-30');
    await t.req('/treinamentos', { method: 'POST', form: { people: 'Bruno', course: 'Primeiros socorros', done_on: '2023-01-10', valid_months: '24' } });
    r = await t.req('/treinamentos');
    assert.match(r.text, /Para renovar/);
    assert.match(r.text, /venceu em 10\/01\/2025/);
    assert.match(r.text, /vence em 30\/12\/2026 \(9 dias\)/);
    r = await t.req('/hoje');
    assert.match(r.text, /Treinamentos vencidos ou vencendo/);
    // Carla refaz: o antigo deixa de contar.
    await t.req('/treinamentos', { method: 'POST', form: { people: 'carla', course: 'Boas práticas de manipulação de alimentos', done_on: '2026-12-20', valid_months: '12' } });
    r = await t.req('/treinamentos');
    assert.doesNotMatch(r.text, /<b>Carla<\/b>: Boas práticas/);
    const old = t.db.prepare("SELECT id FROM trainings WHERE course = 'Primeiros socorros'").get().id;
    await t.req(`/treinamentos/${old}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'trainings'), 3);
    assert.ok(did(t, 'treinamento') && did(t, 'treinamento_apagado'));
  } finally { await t.close(); }
});

test('faltas e atrasos: anota, resume o mês, mostra a pessoa e só quem aprova vê', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ person: '', kind: 'falta' }, { person: 'Bruno', kind: 'atraso', minutes: '' }, { person: 'Bruno', kind: 'falta', day: '2026-01-01' }, { person: 'Bruno', kind: 'xyz' }]) {
      const r = await t.req('/ausencias', { method: 'POST', form });
      assert.equal(r.location, '/ausencias?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/ausencias', { method: 'POST', form: { person: 'Bruno', kind: 'falta', justified: 'nao', day: '2026-12-02' } });
    assert.equal(r.location, '/ausencias?ok=salvo&mes=2026-12');
    await t.req('/ausencias', { method: 'POST', form: { person: 'Bruno', kind: 'falta', justified: 'atestado', day: '2026-12-08' } });
    await t.req('/ausencias', { method: 'POST', form: { person: 'Bruno', kind: 'atraso', minutes: '1:10', day: '2026-12-10', note: 'Ônibus' } });
    await t.req('/ausencias', { method: 'POST', form: { person: 'Carla', kind: 'saida', minutes: '30', justified: 'combinada' } });
    await t.req('/ausencias', { method: 'POST', form: { person: 'Carla', kind: 'falta', day: '2026-11-28' } });
    r = await t.req('/ausencias');
    assert.match(r.text, /1 sem justificativa/);
    assert.match(r.text, /1h 10min/);
    assert.match(r.text, /Saiu mais cedo de 30min/);
    r = await t.req(`/ausencias?mes=2026-12&pessoa=${encodeURIComponent('carla')}`);
    assert.match(r.text, /carla nos últimos 12 meses/);
    assert.match(r.text, /1 falta \(1 sem justificativa\)/);
    r = await t.req('/ausencias?mes=2026-11');
    assert.match(r.text, /novembro de 2026/);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer('/ausencias');
    assert.equal(r.status, 403);
    const a = t.db.prepare('SELECT id FROM staff_absences LIMIT 1').get().id;
    await t.req(`/ausencias/${a}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'staff_absences'), 4);
  } finally { await t.close(); }
});

test('mural: publica, cada um marca que leu (até só leitura), quem publicou vê quem falta e o aviso sai', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await t.req('/mural', { method: 'POST', form: { title: '', body: 'x' } });
    assert.equal(r.location, '/mural?erro=1');
    r = await t.req('/mural', { method: 'POST', form: { title: 'Inventário no domingo', body: 'Chegar às 7h.\nTraga caneta.', pinned: '1' } });
    assert.equal(r.location, '/mural?ok=salvo');
    r = await buyer('/mural', { method: 'POST', form: { title: 'Outro' } });
    assert.equal(r.status, 403);
    const nid = t.db.prepare('SELECT id FROM notices').get().id;
    r = await t.req('/mural');
    assert.match(r.text, /Falta ler: <b>Caio, Lia<\/b>|Falta ler: <b>Lia, Caio<\/b>/);
    assert.match(r.text, /você leu/);
    r = await reader('/hoje');
    assert.match(r.text, /Avisos do mural que você ainda não leu/);
    r = await reader('/mural');
    assert.match(r.text, /Li o aviso/);
    assert.doesNotMatch(r.text, /Falta ler/, 'só quem aprova vê quem leu');
    r = await reader(`/mural/${nid}/li`, { method: 'POST', form: {} });
    assert.equal(r.location, '/mural?ok=lido');
    r = await reader('/hoje');
    assert.doesNotMatch(r.text, /Avisos do mural que você ainda não leu/);
    r = await t.req('/mural');
    assert.match(r.text, /Falta ler: <b>Caio<\/b>/);
    // Aviso com data para sair some depois do dia.
    await t.req('/mural', { method: 'POST', form: { title: 'Só hoje', expires_on: '2026-12-21' } });
    r = await t.req('/mural', { method: 'POST', form: { title: 'Ontem', expires_on: '2026-12-20' } });
    assert.equal(r.location, '/mural?erro=1');
    await t.req(`/mural/${nid}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/mural');
    assert.doesNotMatch(r.text, /<h2>Inventário no domingo/);
    assert.match(r.text, /Só hoje/);
    r = await reader(`/mural/${nid}/li`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    assert.ok(did(t, 'aviso_mural') && did(t, 'aviso_mural_arquivado'));
  } finally { await t.close(); }
});

test('pesquisa: cria o link, o cliente responde sem conta, NPS do mês, troca o link e desliga', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/pesquisa');
    assert.match(r.text, /A pesquisa ainda não foi criada/);
    r = await t.req('/pesquisa', { method: 'POST', form: { title: 'Mercadinho São Jorge', question: '', enabled: '1' } });
    assert.equal(r.location, '/pesquisa?ok=salvo');
    const s = t.db.prepare('SELECT * FROM surveys').get();
    assert.match(s.question, /De 0 a 10/);
    r = await t.req('/pesquisa');
    assert.match(r.text, new RegExp(`/avalie/${s.token}`));
    const cliente = t.browser();
    r = await cliente(`/avalie/${s.token}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /De 0 a 10/);
    assert.doesNotMatch(r.text, /Sair/);
    r = await cliente(`/avalie/${s.token}`, { method: 'POST', form: { score: '11' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Escolha uma nota de 0 a 10/);
    r = await cliente(`/avalie/${s.token}`, { method: 'POST', form: { score: '10', comment: 'Pão sempre quentinho', contact: 'Zé 11 99999-0000' } });
    assert.match(r.text, /Obrigado/);
    r = await cliente(`/avalie/${s.token}`, { method: 'POST', form: { score: '4', comment: 'Fila grande no caixa' } });
    assert.match(r.text, /Sentimos muito/);
    r = await cliente(`/avalie/${s.token}`, { method: 'POST', form: { score: '8' } });
    r = await cliente(`/avalie/${s.token}`, { method: 'POST', form: { score: '9' } });
    assert.equal(r.status, 429, 'no máximo 3 respostas por minuto do mesmo aparelho');
    assert.equal(count(t, 'survey_answers'), 3);
    r = await t.req('/pesquisa');
    assert.match(r.text, /Pão sempre quentinho/);
    assert.match(r.text, /Contato: Zé 11 99999-0000/);
    assert.match(r.text, /1 recomendam \(9 e 10\) · 1 neutros \(7 e 8\) · 1 não recomendam/);
    assert.match(r.text, /<b>0<\/b><span>nota de recomendação em dezembro de 2026/);
    // Quem compra vê as notas, mas não o contato.
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer('/pesquisa');
    assert.match(r.text, /Fila grande no caixa/);
    assert.doesNotMatch(r.text, /Contato:/);
    // Esconder tira das contas.
    const low = t.db.prepare('SELECT id FROM survey_answers WHERE score = 4').get().id;
    await t.req(`/pesquisa/respostas/${low}/esconder`, { method: 'POST', form: {} });
    r = await t.req('/pesquisa');
    assert.match(r.text, /<b>50<\/b><span>nota de recomendação/);
    r = await t.req('/pesquisa/cartaz');
    assert.equal(r.status, 200);
    assert.match(r.text, /Sua opinião importa/);
    await t.req('/pesquisa/novo-link', { method: 'POST', form: {} });
    r = await cliente(`/avalie/${s.token}`);
    assert.equal(r.status, 404);
    const s2 = t.db.prepare('SELECT * FROM surveys').get();
    await t.req('/pesquisa', { method: 'POST', form: { title: 'Mercadinho', question: 'Nota?' } });
    r = await cliente(`/avalie/${s2.token}`);
    assert.equal(r.status, 404, 'desligada não aceita respostas');
    r = await cliente('/avalie/curto');
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('recibos: numerados, com valor por extenso, CPF conferido, cancelamento e só quem aprova', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ payee: '', amount: '10', description: 'x' }, { payee: 'Zé', amount: '0', description: 'x' }, { payee: 'Zé', amount: '10', description: '' },
      { payee: 'Zé', amount: '10', description: 'x', payee_doc: '111.444.777-36' }, { payee: 'Zé', amount: '10', description: 'x', paid_on: '2026-01-01' }]) {
      const r = await t.req('/recibos', { method: 'POST', form });
      assert.equal(r.location, '/recibos?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/recibos', { method: 'POST', form: { payee: 'Maria das Dores', payee_doc: '111.444.777-35', amount: '1.250,50', description: 'faxina da semana', method: 'pix', city: 'Campinas' } });
    const first = t.db.prepare('SELECT * FROM payment_receipts').get();
    assert.equal(r.location, `/recibos/${first.id}?ok=salvo`);
    assert.equal(first.number, 1);
    r = await t.req(r.location);
    assert.match(r.text, /Recibo nº 1/);
    assert.match(r.text, /mil duzentos e cinquenta reais e cinquenta centavos/);
    assert.match(r.text, /Recebi de <b>Mercadinho São Jorge<\/b>/);
    assert.match(r.text, /CPF 111\.444\.777-35/);
    assert.match(r.text, /Campinas, 21\/12\/2026/);
    await t.req('/recibos', { method: 'POST', form: { payee: 'Frete do Tião', amount: '80', description: 'frete de bebidas' } });
    assert.equal(t.db.prepare('SELECT MAX(number) AS n FROM payment_receipts').get().n, 2);
    await t.req(`/recibos/${first.id}/cancelar`, { method: 'POST', form: {} });
    r = await t.req('/recibos');
    assert.match(r.text, /cancelado/);
    assert.match(r.text, /1 recibo no mês, somando <b>R\$ 80,00<\/b>/);
    await t.req('/recibos', { method: 'POST', form: { payee: 'Ajudante', amount: '50', description: 'descarga' } });
    assert.equal(t.db.prepare('SELECT MAX(number) AS n FROM payment_receipts').get().n, 3, 'número cancelado não volta');
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer(`/recibos/${first.id}`);
    assert.equal(r.status, 403);
    assert.ok(did(t, 'recibo') && did(t, 'recibo_cancelado'));
  } finally { await t.close(); }
});

test('obrigações: sugeridas, vencimento em dia útil, feito, desfeito e aviso em Hoje', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/obrigacoes');
    assert.match(r.text, /Começar pelas mais comuns/);
    r = await t.req('/obrigacoes/sugeridas', { method: 'POST', form: {} });
    assert.equal(r.location, '/obrigacoes?erro=sugeridas');
    r = await t.req('/obrigacoes/sugeridas', { method: 'POST', form: [['preset', 'das'], ['preset', 'defis'], ['preset', 'nao-existe']] });
    assert.equal(r.location, '/obrigacoes?ok=sugeridas');
    assert.equal(count(t, 'obligations'), 2);
    await t.req('/obrigacoes/sugeridas', { method: 'POST', form: { preset: 'das' } });
    assert.equal(count(t, 'obligations'), 2, 'não repete');
    r = await t.req('/obrigacoes', { method: 'POST', form: { name: 'IPTU', frequency: 'anual', due_day: '10' } });
    assert.equal(r.location, '/obrigacoes?erro=obrigacao', 'anual precisa do mês');
    await t.req('/obrigacoes', { method: 'POST', form: { name: 'IPTU da loja', kind: 'imposto', frequency: 'anual', due_day: '10', due_month: '2', shift: 'adiar' } });
    // O DAS de dezembro cai no domingo 20 e passa para hoje, segunda 21.
    r = await t.req('/obrigacoes');
    assert.match(r.text, /DAS do Simples Nacional<\/b> · dez\/26 · vence 21\/12\/2026 <span class="badge new">vence hoje/);
    assert.match(r.text, /IPTU da loja/);
    r = await t.req('/hoje');
    assert.match(r.text, /Impostos e obrigações atrasados ou para hoje/);
    const das = t.db.prepare("SELECT id FROM obligations WHERE name LIKE 'DAS%'").get().id;
    r = await t.req(`/obrigacoes/${das}/feito`, { method: 'POST', form: { period: '2030-01' } });
    assert.equal(r.location, '/obrigacoes?erro=feito');
    r = await t.req(`/obrigacoes/${das}/feito`, { method: 'POST', form: { period: '2026-12', amount: '1.234,56', note: 'Pago no app do banco' } });
    assert.equal(r.location, '/obrigacoes?ok=feito');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Impostos e obrigações atrasados ou para hoje/);
    r = await t.req('/obrigacoes');
    assert.match(r.text, /R\$ 1\.234,56/);
    const d = t.db.prepare('SELECT id FROM obligation_done').get().id;
    await t.req(`/obrigacoes/feitos/${d}/desfazer`, { method: 'POST', form: {} });
    assert.equal(count(t, 'obligation_done'), 0);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await buyer('/obrigacoes');
    assert.equal(r.status, 403);
    r = await buyer('/hoje');
    assert.doesNotMatch(r.text, /Impostos e obrigações/);
    await t.req(`/obrigacoes/${das}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/obrigacoes');
    assert.doesNotMatch(r.text, /DAS do Simples Nacional<\/b> ·/);
    for (const a of ['obrigacao', 'obrigacao_feita', 'obrigacao_desfeita', 'obrigacao_arquivada']) assert.ok(did(t, a), a);
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe nos dados da vigésima rodada, e a exportação leva tudo sem o link da pesquisa', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/convenios', { method: 'POST', form: { name: 'Oficina' } });
    await t.req('/cartoes', { method: 'POST', form: { name: 'PJ', closing_day: '10', due_day: '20' } });
    await t.req('/contratos', { method: 'POST', form: { title: 'Aluguel', starts_on: '2025-01-01' } });
    await t.req('/obras', { method: 'POST', form: { title: 'Pintura' } });
    await t.req('/recibos', { method: 'POST', form: { payee: 'Zé', amount: '10', description: 'x' } });
    await t.req('/obrigacoes', { method: 'POST', form: { name: 'DAS', due_day: '20' } });
    await t.req('/mural', { method: 'POST', form: { title: 'Aviso secreto' } });
    await t.req('/pesquisa', { method: 'POST', form: { title: 'Loja', enabled: '1' } });
    const ids = {
      convenio: t.db.prepare('SELECT id FROM company_accounts').get().id, cartao: t.db.prepare('SELECT id FROM store_cards').get().id,
      contrato: t.db.prepare('SELECT id FROM store_contracts').get().id, obra: t.db.prepare('SELECT id FROM store_projects').get().id,
      recibo: t.db.prepare('SELECT id FROM payment_receipts').get().id, obrigacao: t.db.prepare('SELECT id FROM obligations').get().id,
      aviso: t.db.prepare('SELECT id FROM notices').get().id,
    };
    let r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    for (const k of ['convenios', 'cartoes_da_loja', 'contratos', 'obras', 'treinamentos', 'faltas_e_atrasos', 'mural', 'pesquisa', 'recibos', 'obrigacoes']) assert.ok(k in data, k);
    assert.equal(data.pesquisa.token, undefined);
    assert.doesNotMatch(r.text, new RegExp(t.db.prepare('SELECT token FROM surveys').get().token));
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Padaria Bia');
    for (const p of [`/convenios/${ids.convenio}`, `/cartoes/${ids.cartao}`, `/obras/${ids.obra}`, `/recibos/${ids.recibo}`]) {
      r = await other(p);
      assert.equal(r.status, 404, p);
    }
    for (const p of [`/contratos/${ids.contrato}/arquivar`, `/obrigacoes/${ids.obrigacao}/arquivar`, `/mural/${ids.aviso}/li`, `/convenios/${ids.convenio}/fechar`]) {
      r = await other(p, { method: 'POST', form: {} });
      assert.equal(r.status, 404, p);
    }
    r = await other('/mural');
    assert.doesNotMatch(r.text, /Aviso secreto/);
    r = await other('/pesquisa');
    assert.match(r.text, /A pesquisa ainda não foi criada/);
    for (const p of ['/convenios', '/cartoes', '/contratos', '/obras', '/treinamentos', '/ausencias', '/mural', '/pesquisa', '/recibos', '/obrigacoes', '/conta']) {
      r = await t.req(p);
      assert.equal(r.status, 200, p);
    }
    r = await t.req('/conta');
    assert.match(r.text, /href="\/obrigacoes"/);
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

test('migração 27: um banco da versão 26 passa para a 27 sem perder nada, e as tabelas novas começam vazias', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig27-'));
  const file = path.join(dir, 'v26.db');
  try {
    const old = buildAt(file, 26);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Luz', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO recycling (account_id, store_id, sold_on, material, qty) VALUES (?, ?, '2026-12-01', 'papelao', 10)").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 27);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    for (const n of ['company_accounts', 'company_members', 'company_closings', 'company_purchases', 'store_cards', 'store_card_purchases', 'store_card_invoices',
      'store_contracts', 'contract_events', 'store_projects', 'project_budgets', 'project_costs', 'trainings', 'staff_absences', 'notices', 'notice_reads',
      'surveys', 'survey_answers', 'payment_receipts', 'obligations', 'obligation_done']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (26) funciona nas telas da vigésima rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig27b-'));
  const file = path.join(dir, 'v26.db');
  try {
    buildAt(file, 26).close();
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
      await go('/convenios', { name: 'Oficina' });
      await go('/cartoes', { name: 'PJ', closing_day: '10', due_day: '20' });
      await go('/contratos', { title: 'Aluguel', starts_on: '2025-01-01' });
      await go('/obras', { title: 'Pintura' });
      await go('/treinamentos', { people: 'Bruno', course: 'Primeiros socorros' });
      await go('/ausencias', { person: 'Bruno', kind: 'falta' });
      await go('/mural', { title: 'Aviso' });
      await go('/pesquisa', { title: 'Mercadinho', enabled: 'on' });
      await go('/recibos', { payee: 'Zé', amount: '10', description: 'frete' });
      await go('/obrigacoes', { name: 'DAS', due_day: '20' });
      for (const p of ['/convenios', '/convenios/1', '/cartoes', '/cartoes/1', '/contratos', '/obras', '/obras/1', '/treinamentos', '/ausencias', '/mural', '/pesquisa',
        '/pesquisa/cartaz', '/recibos', '/recibos/1', '/obrigacoes', '/hoje', '/conta', '/conta/exportar', '/conta/menu', '/cotacoes', '/resultado']) {
        const r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
