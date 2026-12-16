'use strict';
// Sexta rodada, pelo servidor de verdade: cotações arquivadas, contas fixas, dia e forma do pagamento, validades,
// limite de crédito, grupos de fornecedores, agenda de pedidos, cotar o que faltou, desempenho e importar produtos.
// No fim, a migração 12 num banco da versão que está no servidor (10), passando pela 11.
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

/** Cotação respondida, pedido da Boa Vista (o café) enviado e entregue. Devolve o que os testes usam. */
async function deliveredOrder(t, { title = 'Semana' } = {}) {
  const a = await quoteWithAnswers(t, t.req, { title, items: ITEMS, answers: ANSWERS() });
  const boa = inviteOf(t, a.quoteId, 'Boa Vista');
  await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
  const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(boa.id);
  await t.req(`${a.qPath}/pedidos/${order.id}/entregue`, { method: 'POST' });
  const line = t.db.prepare('SELECT * FROM order_lines WHERE order_id = ?').get(order.id);
  return { ...a, boa, order, line };
}

test('cotações arquivadas: só encerrada arquiva, some da lista, volta, e as antigas arquivam de uma vez', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Natal', items: ITEMS, answers: ANSWERS() });
    let r = await t.req(`/cotacoes/${a.quoteId}/arquivar`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}?erro=arquivar`, 'aberta não arquiva');
    r = await t.req(a.qPath);
    assert.doesNotMatch(r.text, /Arquivar cotação/);

    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    r = await t.req(a.qPath);
    assert.match(r.text, /Arquivar cotação/);
    r = await t.req(`${a.qPath}/arquivar`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}?ok=arquivada`);
    assert.ok(t.db.prepare('SELECT archived_at FROM quotes WHERE id = ?').get(a.quoteId).archived_at);
    r = await t.req('/cotacoes');
    assert.doesNotMatch(r.text, />Natal</);
    assert.match(r.text, /Ver 1 cotação arquivada/);
    r = await t.req('/cotacoes?arquivadas=1');
    assert.match(r.text, />Natal</);
    assert.match(r.text, /Desarquivar/);
    r = await t.req(a.qPath);
    assert.equal(r.status, 200, 'a cotação arquivada continua abrindo');
    assert.match(r.text, /Desarquivar cotação/);
    r = await t.req(`${a.qPath}/arquivar`, { method: 'POST', form: { voltar: 'lista' } });
    assert.equal(r.location, '/cotacoes?arquivadas=1&ok=desarquivada');
    r = await t.req('/cotacoes');
    assert.match(r.text, />Natal</);

    // Encerradas há mais de 60 dias: um botão arquiva todas. A recente fica.
    const b = await quoteWithAnswers(t, t.req, { title: 'Agosto', items: ITEMS, answers: ANSWERS() });
    await t.req(`${b.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    t.db.prepare("UPDATE quotes SET closed_at = '2026-08-20 10:00:00' WHERE id = ?").run(b.quoteId);
    r = await t.req('/cotacoes');
    assert.match(r.text, /1 cotação encerrada há mais de 60 dias/);
    r = await t.req('/cotacoes/arquivar-antigas', { method: 'POST' });
    assert.equal(r.location, '/cotacoes?ok=arquivadas&n=1');
    r = await t.req(r.location);
    assert.match(r.text, /1 cotação arquivada\. Elas continuam no histórico/);
    assert.doesNotMatch(r.text, />Agosto</);
    assert.match(r.text, />Natal</);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes WHERE archived_at IS NOT NULL').get().c, 1);
    assert.ok(t.db.prepare("SELECT COUNT(*) AS c FROM price_history WHERE quote_title = 'Agosto'").get().c > 0, 'o histórico continua');

    const viewer = await teamMember(t, { name: 'Lia', email: 'lia@x.com', role: 'leitura' });
    r = await viewer(`${a.qPath}/arquivar`, { method: 'POST' });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('contas fixas: lançam em A pagar sozinhas, uma vez por mês, com dia útil, pausa e apagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    let r = await t.req('/contas/fixas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma conta fixa ainda/);
    r = await t.req('/contas/fixas', { method: 'POST', form: { supplier_name: 'Imobiliária', amount: '2.500,00', day: '40', start_month: '2026-12' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /vai de 1 a 31/);
    r = await t.req('/contas/fixas', { method: 'POST', form: { supplier_name: 'Imobiliária', description: 'Aluguel', amount: '2.500,00', day: '10', start_month: '2026-12' } });
    assert.equal(r.location, '/contas/fixas?ok=criada');
    let rows = t.db.prepare('SELECT due_on, amount_cents, description, fixed_id FROM payables ORDER BY due_on').all();
    assert.deepEqual(rows.map((p) => p.due_on), ['2026-12-10', '2027-01-10'], 'dezembro e o próximo, que vence em menos de 30 dias');
    assert.ok(rows.every((p) => p.amount_cents === 250000 && p.description === 'Aluguel' && p.fixed_id));

    // Abrir A pagar de novo não duplica.
    await t.req('/contas');
    await t.req('/contas/fixas');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 2);
    r = await t.req('/contas');
    assert.match(r.text, /Conta fixa do mês/);
    assert.match(r.text, /href="\/contas\/fixas"/);

    // Conta apagada em A pagar não volta.
    const jan = t.db.prepare("SELECT id FROM payables WHERE due_on = '2027-01-10'").get().id;
    await t.req(`/contas/${jan}/excluir`, { method: 'POST' });
    await t.req('/contas');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 1);

    // Com vencimento em dia útil, o dia 25/12 (Natal, sexta) vira 28/12.
    await t.req('/conta/vencimento-dia-util', { method: 'POST', form: { ligar: '1' } });
    r = await t.req('/contas/fixas', { method: 'POST', form: { supplier_name: 'Contador', amount: '600', day: '25', start_month: '2026-12', end_month: '2026-12' } });
    assert.equal(r.location, '/contas/fixas?ok=criada');
    assert.equal(t.db.prepare("SELECT due_on FROM payables WHERE supplier_name = 'Contador'").get().due_on, '2026-12-28');
    r = await t.req('/contas/fixas');
    assert.match(r.text, /Contador/);
    assert.match(r.text, /até 12\/2026/);

    // Pausar: nada novo entra. Mudar o valor vale para as próximas.
    const fid = t.db.prepare("SELECT id FROM fixed_bills WHERE supplier_name = 'Imobiliária'").get().id;
    r = await t.req(`/contas/fixas/${fid}`, { method: 'POST', form: { acao: 'pausar' } });
    assert.equal(r.location, '/contas/fixas?ok=pausada');
    r = await t.req(`/contas/fixas/${fid}`, { method: 'POST', form: { supplier_name: 'Imobiliária', description: 'Aluguel', amount: '2.700,00', day: '10' } });
    assert.equal(r.location, '/contas/fixas?ok=salva');
    assert.equal(t.db.prepare('SELECT amount_cents FROM fixed_bills WHERE id = ?').get(fid).amount_cents, 270000);
    assert.equal(t.db.prepare("SELECT amount_cents FROM payables WHERE supplier_name = 'Imobiliária'").get().amount_cents, 250000, 'a já lançada não muda');

    // O aviso de contas (a cada hora no servidor) também lança as contas fixas.
    t.db.prepare('UPDATE fixed_bills SET active = 1, last_month = NULL WHERE id = ?').run(fid);
    t.db.prepare('DELETE FROM payables').run();
    await t.app.sendBillAlerts();
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM payables WHERE supplier_name = 'Imobiliária'").get().c, 2);

    const viewer = await teamMember(t, { name: 'Lia', email: 'lia@x.com', role: 'leitura' });
    r = await viewer('/contas/fixas', { method: 'POST', form: { supplier_name: 'Luz', amount: '300', day: '5', start_month: '2026-12' } });
    assert.equal(r.status, 403);
    const buyer = await teamMember(t, { name: 'Rui', email: 'rui@x.com', role: 'comprador' });
    r = await buyer(`/contas/fixas/${fid}/excluir`, { method: 'POST' });
    assert.equal(r.status, 403, 'só quem aprova apaga');
    r = await t.req(`/contas/fixas/${fid}/excluir`, { method: 'POST' });
    assert.equal(r.location, '/contas/fixas?ok=apagada');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM payables WHERE supplier_name = 'Imobiliária'").get().c, 2, 'as lançadas ficam');
    assert.equal(t.db.prepare("SELECT fixed_id FROM payables WHERE supplier_name = 'Imobiliária'").get().fixed_id, null);
  } finally { await t.close(); }
});

test('dia e forma do pagamento: anota, não aceita data futura, soma por forma no mês e sai na planilha', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Santa Rita', due_on: '2026-12-10', amount: '300', installments: '1' } });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Boa Vista', due_on: '2026-12-20', amount: '120,50', installments: '1' } });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Luz', due_on: '2026-12-15', amount: '80', installments: '1' } });
    const [santa, boa, luz] = ['Santa Rita', 'Boa Vista', 'Luz'].map((n) => t.db.prepare('SELECT id FROM payables WHERE supplier_name = ?').get(n).id);

    let r = await t.req(`/contas/${santa}/pagar`, { method: 'POST', form: { paid_on: '2026-12-20', method: 'Pix' } });
    assert.equal(r.location, `/contas?erro=pagamento#conta-${santa}`, 'dia no futuro');
    r = await t.req('/contas?erro=pagamento');
    assert.match(r.text, /não pode ser no futuro/);
    r = await t.req(`/contas/${santa}/pagar`, { method: 'POST', form: { paid_on: '2026-12-11', method: 'Pix' } });
    assert.equal(r.location, `/contas?ok=paga#conta-${santa}`);
    assert.deepEqual(t.db.prepare('SELECT paid_on, paid_method FROM payables WHERE id = ?').get(santa), { paid_on: '2026-12-11', paid_method: 'Pix' });
    await t.req(`/contas/${boa}/pagar`, { method: 'POST', form: { method: 'Boleto' } });
    assert.deepEqual(t.db.prepare('SELECT paid_on, paid_method FROM payables WHERE id = ?').get(boa), { paid_on: '2026-12-16', paid_method: 'Boleto' }, 'sem dia, hoje');
    await t.req(`/contas/${luz}/pagar`, { method: 'POST', form: { method: 'Cheque sem fundo' } });
    assert.equal(t.db.prepare('SELECT paid_method FROM payables WHERE id = ?').get(luz).paid_method, '', 'forma fora da lista não entra');

    r = await t.req('/contas');
    assert.match(r.text, /pago em 11\/12\/2026 \(pix\)/);
    r = await t.req('/contas/pagamentos');
    assert.equal(r.status, 200);
    assert.match(r.text, /Pagamentos de dezembro de 2026/);
    assert.match(r.text, /R\$ 500,50/);
    assert.match(r.text, /<td>Pix<\/td><td class="r">1 conta<\/td><td class="r"><b>R\$ 300,00<\/b>/);
    assert.match(r.text, /Não informado/);
    r = await t.req('/contas/pagamentos?mes=2026-11');
    assert.match(r.text, /Nada pago neste mês/);

    r = await t.req('/contas.csv');
    assert.match(r.text, /Forma de pagamento/);
    assert.match(r.text, /11\/12\/2026;Pix/);

    await t.req(`/contas/${santa}/desfazer`, { method: 'POST' });
    assert.deepEqual(t.db.prepare('SELECT paid_at, paid_on, paid_method FROM payables WHERE id = ?').get(santa), { paid_at: null, paid_on: null, paid_method: '' });
  } finally { await t.close(); }
});

test('validades: anota na conferência, aparece em Validades e no aviso, vira perda com o valor e sai do estoque', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const d = await deliveredOrder(t);
    t.db.prepare('UPDATE products SET stock_qty = 30 WHERE item_key = ?').run(itemKey('Café 500 g', 'pacote'));
    let r = await t.req(`${d.qPath}/pedidos`);
    assert.match(r.text, /Validade dos produtos/);
    const url = `${d.qPath}/pedidos/${d.order.id}/validades`;
    r = await t.req(url, { method: 'POST', form: { [`validade[l${d.line.id}]`]: '2026-12-20', [`qtd[l${d.line.id}]`]: '6' } });
    assert.equal(r.location, `${d.qPath}/pedidos?ok=validade#pedido-${d.boa.id}`);
    let lot = t.db.prepare('SELECT * FROM product_lots').get();
    assert.deepEqual([lot.name, lot.qty, lot.expires_on, lot.order_id, lot.line_id], ['Café 500 g', 6, '2026-12-20', d.order.id, d.line.id]);
    assert.ok(lot.product_id, 'ligado ao produto');
    // Salvar de novo muda a mesma validade, não cria outra.
    await t.req(url, { method: 'POST', form: { [`validade[l${d.line.id}]`]: '2026-12-21', [`qtd[l${d.line.id}]`]: '' } });
    lot = t.db.prepare('SELECT * FROM product_lots').get();
    assert.deepEqual([lot.qty, lot.expires_on], [24, '2026-12-21'], 'sem quantidade, vale o que chegou');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM product_lots').get().c, 1);
    r = await t.req(url, { method: 'POST', form: { [`validade[l${d.line.id}]`]: '21/12', [`qtd[l${d.line.id}]`]: '1' } });
    assert.match(r.location, /erro=validade/);

    r = await t.req('/validades');
    assert.equal(r.status, 200);
    assert.match(r.text, /Vencem nos próximos 7 dias<\/b> \(1\)/);
    assert.match(r.text, /vence em 5 dias/);
    assert.match(r.text, /de Boa Vista/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /href="\/validades">Validades <em class="dot"/);

    // Anotar à mão, já vencido.
    const cafe = t.db.prepare('SELECT id FROM products WHERE item_key = ?').get(itemKey('Café 500 g', 'pacote')).id;
    r = await t.req('/validades', { method: 'POST', form: { product_id: String(cafe), qty: '0', expires_on: '2026-12-14' } });
    assert.equal(r.status, 400);
    r = await t.req('/validades', { method: 'POST', form: { product_id: String(cafe), qty: '2', expires_on: '2026-12-14', note: 'prateleira de trás' } });
    assert.equal(r.location, '/validades?ok=1');
    r = await t.req('/validades');
    assert.match(r.text, /venceu há 2 dias/);

    // O vencido vira perda: 2 pacotes a R$ 14,20 (o último preço pago), sai do estoque.
    await t.req(`${d.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    const old = t.db.prepare("SELECT id FROM product_lots WHERE expires_on = '2026-12-14'").get().id;
    r = await t.req(`/validades/${old}/perda`, { method: 'POST' });
    assert.equal(r.location, '/validades?ok=perda');
    const loss = t.db.prepare('SELECT * FROM losses').get();
    assert.deepEqual([loss.reason, loss.qty, loss.unit_cost_cents, loss.value_cents, loss.stock_applied], ['vencido', 2, 1420, 2840, 2]);
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(cafe).stock_qty, 28);
    assert.deepEqual(Object.values(t.db.prepare('SELECT closed_reason, loss_id FROM product_lots WHERE id = ?').get(old)), ['perda', loss.id]);

    // Perda de parte do lote: o resto continua.
    r = await t.req(`/validades/${lot.id}/perda`, { method: 'POST', form: { qty: '4' } });
    assert.deepEqual(Object.values(t.db.prepare('SELECT qty, closed_at FROM product_lots WHERE id = ?').get(lot.id)), [20, null]);
    r = await t.req(`/validades/${lot.id}/acabou`, { method: 'POST' });
    assert.equal(r.location, '/validades?ok=acabou');
    assert.equal(t.db.prepare('SELECT closed_reason FROM product_lots WHERE id = ?').get(lot.id).closed_reason, 'acabou');
    r = await t.req('/validades');
    assert.match(r.text, /Nenhuma validade anotada/);
    assert.match(r.text, /Baixas dos últimos 30 dias \(2\)/);
    r = await t.req('/perdas');
    assert.match(r.text, /Validade 14\/12\/2026/);

    const viewer = await teamMember(t, { name: 'Lia', email: 'lia@x.com', role: 'leitura' });
    r = await viewer(`/validades/${lot.id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    // Outra conta não vê a validade.
    const other = t.browser();
    await signup(other, 'bia@x.com', 'Outra loja');
    r = await other(`/validades/${lot.id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('limite de crédito: salva na ficha e avisa no pedido que passaria do limite', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    let r = await t.req(`/fornecedores/${santa.supplier_id}`);
    assert.match(r.text, /Crédito e dia de pedido/);
    r = await t.req(`/fornecedores/${santa.supplier_id}/credito`, { method: 'POST', form: { credit_limit: 'abc' } });
    assert.equal(r.location, `/fornecedores/${santa.supplier_id}?erro=credito#credito`);
    r = await t.req(`/fornecedores/${santa.supplier_id}/credito`, { method: 'POST', form: { credit_limit: '600', order_days: ['1', '4'] } });
    assert.equal(r.location, `/fornecedores/${santa.supplier_id}?ok=credito#credito`);
    assert.deepEqual(t.db.prepare('SELECT credit_limit_cents, order_days FROM suppliers WHERE id = ?').get(santa.supplier_id), { credit_limit_cents: 60000, order_days: '1,4' });
    r = await t.req(`/fornecedores/${santa.supplier_id}?ok=credito`);
    assert.match(r.text, /Limite e dias de pedido salvos/);
    assert.match(r.text, /segunda e quinta/);

    // Pedido da Santa Rita: 20 x R$ 23,00 = R$ 460. Com R$ 200 em aberto, passa dos R$ 600.
    r = await t.req(`${a.qPath}/pedidos`);
    assert.doesNotMatch(r.text, /acima do limite de crédito/);
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Santa  Rita', due_on: '2026-12-30', amount: '200', installments: '1' } });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /o que você deve para Santa Rita chega a R\$ 660,00, acima do limite de crédito de R\$ 600,00/);
    assert.doesNotMatch(r.text, /deve para Boa Vista/);

    // Sem limite, sem aviso.
    await t.req(`/fornecedores/${santa.supplier_id}/credito`, { method: 'POST', form: { credit_limit: '' } });
    assert.equal(t.db.prepare('SELECT credit_limit_cents FROM suppliers WHERE id = ?').get(santa.supplier_id).credit_limit_cents, null);
    r = await t.req(`${a.qPath}/pedidos`);
    assert.doesNotMatch(r.text, /acima do limite de crédito/);
  } finally { await t.close(); }
});

test('grupos de fornecedores: cria, chama o grupo inteiro na cotação e não repete quem já foi chamado', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await t.req(`${a.qPath}/convites`, { method: 'POST', form: { name: 'Frutas do Vale', phone: '' } });
    const sup = (n) => t.db.prepare('SELECT id FROM suppliers WHERE name = ?').get(n).id;
    let r = await t.req('/grupos');
    assert.match(r.text, /Nenhum grupo ainda/);
    r = await t.req('/grupos', { method: 'POST', form: { name: '' } });
    assert.equal(r.status, 400);
    r = await t.req('/grupos', { method: 'POST', form: new URLSearchParams([['name', 'Mercearia'], ['fornecedor', String(sup('Santa Rita'))], ['fornecedor', String(sup('Frutas do Vale'))], ['fornecedor', '99999']]) });
    assert.equal(r.location, '/grupos?ok=criado');
    const g = t.db.prepare('SELECT id FROM supplier_groups').get().id;
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_group_members WHERE group_id = ?').get(g).c, 2, 'fornecedor de fora não entra');

    const b = await quoteWithAnswers(t, t.req, { title: 'Outra', items: ITEMS, answers: [] });
    r = await t.req(b.qPath);
    assert.match(r.text, /Chamar um grupo inteiro/);
    assert.match(r.text, /Mercearia \(2 a chamar\)/);
    r = await t.req(`${b.qPath}/grupo`, { method: 'POST', form: { group_id: String(g) } });
    assert.equal(r.location, `${b.qPath}?ok=grupo&n=2`);
    r = await t.req(r.location);
    assert.match(r.text, /2 fornecedores do grupo foram chamados/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(b.quoteId).c, 2);
    r = await t.req(`${b.qPath}/grupo`, { method: 'POST', form: { group_id: String(g) } });
    assert.equal(r.location, `${b.qPath}?ok=grupo&n=0`);
    r = await t.req(`${b.qPath}/grupo`, { method: 'POST', form: { group_id: '12345' } });
    assert.equal(r.location, `${b.qPath}?erro=grupo`);

    // Fornecedor arquivado não é chamado.
    t.db.prepare("UPDATE suppliers SET archived_at = datetime('now') WHERE id = ?").run(sup('Frutas do Vale'));
    const c = await quoteWithAnswers(t, t.req, { title: 'Terceira', items: ITEMS, answers: [] });
    await t.req(`${c.qPath}/grupo`, { method: 'POST', form: { group_id: String(g) } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(c.quoteId).c, 1);

    // Mudar os membros e apagar.
    r = await t.req(`/grupos/${g}`, { method: 'POST', form: new URLSearchParams([['name', 'Mercearia seca'], ['fornecedor', String(sup('Boa Vista'))]]) });
    assert.equal(r.location, `/grupos?ok=salvo#grupo-${g}`);
    assert.deepEqual(t.db.prepare('SELECT supplier_id FROM supplier_group_members WHERE group_id = ?').all(g).map((x) => x.supplier_id), [sup('Boa Vista')]);
    r = await t.req(`/fornecedores/${sup('Boa Vista')}`);
    assert.match(r.text, /Grupos: <a href="\/grupos#grupo-\d+">Mercearia seca<\/a>/);
    const other = t.browser();
    await signup(other, 'bia@x.com', 'Outra loja');
    r = await other(`/grupos/${g}/excluir`, { method: 'POST' });
    assert.equal(r.status, 404);
    r = await t.req(`/grupos/${g}/excluir`, { method: 'POST' });
    assert.equal(r.location, '/grupos?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_group_members').get().c, 0);
  } finally { await t.close(); }
});

test('agenda de pedidos: mostra a semana pelos dias de pedido e monta a cotação com o que costuma comprar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/agenda-pedidos');
    assert.match(r.text, /Nenhum dia de pedido marcado/);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    // Quarta (hoje) para a Santa Rita, quinta para a Boa Vista.
    await t.req(`/fornecedores/${santa.supplier_id}/credito`, { method: 'POST', form: { credit_limit: '', order_days: '3' } });
    await t.req(`/fornecedores/${boa.supplier_id}/credito`, { method: 'POST', form: { credit_limit: '', order_days: '4' } });
    t.db.prepare('UPDATE products SET stock_qty = 1, min_qty = 5 WHERE item_key = ?').run(itemKey('Arroz 5 kg', 'pacote'));
    r = await t.req('/agenda-pedidos');
    assert.match(r.text, /<h2>Hoje <span class="mute">· 16\/12<\/span><\/h2>\s*<div class="sup"><div class="t"><div><a href="\/fornecedores\/\d+"><b>Santa Rita<\/b>/);
    assert.match(r.text, /<h2>Amanhã <span class="mute">· 17\/12<\/span><\/h2>\s*<div class="sup"><div class="t"><div><a href="\/fornecedores\/\d+"><b>Boa Vista<\/b>/);
    assert.match(r.text, /Costuma comprar: Arroz 5 kg <span class="badge warn">acabando<\/span>/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /Pedidos de hoje <em class="dot"[^>]*>1<\/em>/);

    r = await t.req(`/agenda-pedidos/${santa.supplier_id}/cotacao`, { method: 'POST' });
    assert.match(r.location, /^\/cotacoes\/\d+\?ok=agenda$/);
    const qid = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    const q = t.db.prepare('SELECT * FROM quotes WHERE id = ?').get(qid);
    assert.equal(q.title, 'Pedido Santa Rita (16/12)');
    assert.deepEqual(t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').all(qid).map((x) => ({ ...x })), [{ name: 'Arroz 5 kg', qty: 20, unit: 'pacote' }]);
    assert.deepEqual(t.db.prepare('SELECT supplier_id FROM invites WHERE quote_id = ?').all(qid).map((x) => x.supplier_id), [santa.supplier_id]);
    r = await t.req(r.location);
    assert.match(r.text, /produtos que você costuma comprar desse fornecedor/);

    // Fornecedor sem compras não monta cotação.
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'aberta' } });
    t.db.prepare('DELETE FROM price_history').run();
    r = await t.req(`/agenda-pedidos/${boa.supplier_id}/cotacao`, { method: 'POST' });
    assert.equal(r.location, '/agenda-pedidos?erro=sem_produtos');
  } finally { await t.close(); }
});

test('cotar o que faltou: cria cotação com a diferença, chama quem respondeu e liga ao pedido', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const d = await deliveredOrder(t);
    let r = await t.req(`${d.qPath}/pedidos`);
    assert.doesNotMatch(r.text, /Cotar o que faltou/, 'antes da conferência não aparece');
    await t.req(`${d.qPath}/pedidos/${d.order.id}/conferir`, { method: 'POST', form: { [`l[l${d.line.id}][qty]`]: '18', score: '4' } });
    r = await t.req(`${d.qPath}/pedidos`);
    assert.match(r.text, /1 produto veio a menos/);
    assert.match(r.text, /Cotar o que faltou/);
    r = await t.req(`${d.qPath}/pedidos/${d.order.id}/recotar`, { method: 'POST' });
    assert.match(r.location, /^\/cotacoes\/\d+\?ok=faltou&n=1$/);
    const qid = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    assert.equal(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(qid).title, 'O que faltou: Semana');
    assert.deepEqual({ ...t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').get(qid) }, { name: 'Café 500 g', qty: 6, unit: 'pacote' });
    const called = t.db.prepare('SELECT s.name FROM invites i JOIN suppliers s ON s.id = i.supplier_id WHERE i.quote_id = ?').all(qid).map((x) => x.name);
    assert.deepEqual(called, ['Santa Rita'], 'sem marcar, o fornecedor que faltou não é chamado');
    assert.equal(t.db.prepare('SELECT requote_id FROM orders WHERE id = ?').get(d.order.id).requote_id, qid);
    r = await t.req(r.location);
    assert.match(r.text, /Cotação criada com o produto que faltou/);
    r = await t.req(`${d.qPath}/pedidos`);
    assert.match(r.text, /O que faltou já está na cotação/);
    // Segunda vez: vai para a mesma cotação.
    r = await t.req(`${d.qPath}/pedidos/${d.order.id}/recotar`, { method: 'POST' });
    assert.equal(r.location, `/cotacoes/${qid}`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 2);

    // Apagada a cotação nova, dá para cotar de novo, agora chamando o mesmo fornecedor também.
    r = await t.req(`/cotacoes/${qid}/excluir`, { method: 'POST' });
    assert.equal(r.location, '/cotacoes', 'apagar a cotação não dá erro');
    assert.equal(t.db.prepare("SELECT quote_id FROM activity WHERE action = 'cotacao_excluida'").get().quote_id, null);
    r = await t.req(`${d.qPath}/pedidos/${d.order.id}/recotar`, { method: 'POST', form: { mesmo: 'on' } });
    const q2 = Number(r.location.match(/\/cotacoes\/(\d+)/)[1]);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(q2).c, 2);
  } finally { await t.close(); }
});

test('desempenho dos fornecedores: resposta, menor preço e pedidos no período', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/desempenho');
    assert.match(r.text, /Sem cotações no período/);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await t.req(`${a.qPath}/convites`, { method: 'POST', form: { name: 'Calado', phone: '' } });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    r = await t.req('/desempenho?meses=3');
    assert.equal(r.status, 200);
    assert.match(r.text, /últimos 3 meses \(1 cotação\)/);
    // Santa Rita e Boa Vista ganham um item cada; Calado foi chamado e não respondeu.
    assert.match(r.text, /Boa Vista<\/a><\/td>\s*<td class="r">1 de 1<br><span class="mute small">100%<\/span><\/td>\s*<td class="r">100%<\/td>\s*<td class="r"><b>1<\/b> de 2/);
    assert.match(r.text, /Calado<\/a><\/td>\s*<td class="r">0 de 1<br><span class="mute small">0%<\/span>/);
    assert.match(r.text, /<td class="r">1<br><span class="mute small">R\$ 340,80<\/span><\/td>/);
    r = await t.req('/desempenho?meses=99');
    assert.match(r.text, /últimos 6 meses/);
    r = await t.req('/fornecedores');
    assert.match(r.text, /href="\/desempenho"/);
  } finally { await t.close(); }
});

test('importar produtos: prévia sem mudar nada, grava novos, atualiza os que existem e respeita o acesso', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/cotacoes');
    await t.req('/produtos', { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote' } });
    let r = await t.req('/produtos');
    assert.match(r.text, /href="\/produtos\/importar"/);
    r = await t.req('/produtos/importar');
    assert.equal(r.status, 200);
    r = await t.req('/produtos/importar', { method: 'POST', form: { planilha: '\n\n' } });
    assert.equal(r.status, 400);
    const sheet = [
      'Produto;Unidade;Categoria;Código de barras;Estoque;Mínimo;Preço de venda',
      'Café 500 g;pct;Mercearia;7891234567895;12;4;19,90',
      'Arroz 5 kg;pacote;Mercearia;;8;;27,90',
      'Detergente;un;Limpeza;;;;',
      'Feijão;saca;;;;;',
      'Arroz 5 kg;pacote;;;99;;',
    ].join('\n');
    r = await t.req('/produtos/importar', { method: 'POST', form: { planilha: sheet, acao: 'previa' } });
    assert.equal(r.status, 200);
    assert.match(r.text, /5 linhas lidas \(a primeira era o cabeçalho\)/);
    assert.match(r.text, /<b>2<\/b> novos, <b>1<\/b> para atualizar, 0 sem mudança, 2 com problema/);
    assert.match(r.text, /unidade &quot;saca&quot; não conhecida/);
    assert.match(r.text, /produto repetido na planilha/);
    assert.match(r.text, /Gravar 3 produtos/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM products').get().c, 1, 'a prévia não grava');

    r = await t.req('/produtos/importar', { method: 'POST', form: { planilha: sheet, acao: 'gravar' } });
    assert.equal(r.location, '/produtos/importar?ok=1&n=3&novos=2');
    r = await t.req(r.location);
    assert.match(r.text, /3 produtos gravados, 2 novos/);
    const cafe = t.db.prepare('SELECT * FROM products WHERE item_key = ?').get(itemKey('Café 500 g', 'pacote'));
    assert.deepEqual([cafe.qty, cafe.category, cafe.barcode, cafe.stock_qty, cafe.min_qty, cafe.sale_cents], [24, 'Mercearia', '7891234567895', 12, 4, 1990]);
    const arroz = t.db.prepare('SELECT * FROM products WHERE item_key = ?').get(itemKey('Arroz 5 kg', 'pacote'));
    assert.deepEqual([arroz.qty, arroz.stock_qty, arroz.min_qty, arroz.sale_cents], [1, 8, null, 2790]);
    assert.equal(t.db.prepare("SELECT unit FROM products WHERE name = 'Detergente'").get().unit, 'unidade');

    // De novo, igual: nada muda.
    r = await t.req('/produtos/importar', { method: 'POST', form: { planilha: sheet, acao: 'previa' } });
    assert.match(r.text, /<b>0<\/b> novos, <b>0<\/b> para atualizar, 3 sem mudança/);
    assert.doesNotMatch(r.text, /Gravar \d/);

    const viewer = await teamMember(t, { name: 'Lia', email: 'lia@x.com', role: 'leitura' });
    r = await viewer('/produtos/importar', { method: 'POST', form: { planilha: sheet, acao: 'gravar' } });
    assert.equal(r.status, 403);
    assert.ok(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'produtos_importados'").get().c >= 1);
  } finally { await t.close(); }
});

test('exportar os dados leva as contas fixas, as validades e os grupos', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const d = await deliveredOrder(t);
    await t.req('/contas/fixas', { method: 'POST', form: { supplier_name: 'Imobiliária', amount: '2500', day: '10', start_month: '2026-12' } });
    await t.req(`${d.qPath}/pedidos/${d.order.id}/validades`, { method: 'POST', form: { [`validade[l${d.line.id}]`]: '2027-01-05' } });
    await t.req('/grupos', { method: 'POST', form: { name: 'Mercearia', fornecedor: String(d.boa.supplier_id) } });
    const r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.contas_fixas[0].supplier_name, 'Imobiliária');
    assert.equal(data.validades[0].expires_on, '2027-01-05');
    assert.deepEqual(data.grupos_de_fornecedores[0].fornecedores, [d.boa.supplier_id]);
    assert.ok('paid_method' in data.contas_a_pagar[0]);
  } finally { await t.close(); }
});

test('migração 12: um banco da versão do servidor (10) passa pela 11 e pela 12 sem perder nada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig12-'));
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
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id, status, closed_at) VALUES (?, 'Antiga', ?, 'encerrada', '2026-01-10 10:00:00')").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name, schedule) VALUES (?, 'Santa Rita', 'terça')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    const o = old.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, status, total_cents) VALUES (?, ?, ?, 'conferido', 3000)").run(q, inv, s).lastInsertRowid;
    old.prepare("INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents, qty_received) VALUES (?, ?, 'Café', 2, 'pacote', 1500, 1)").run(o, item);
    old.prepare("INSERT INTO payables (account_id, store_id, order_id, supplier_name, due_on, amount_cents, paid_at, paid_by) VALUES (?, ?, ?, 'Santa Rita', '2026-12-19', 3000, '2026-12-15 13:00:00', 'Ana')").run(owner, store, o);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(MIGRATIONS.length, 12);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => {
        for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`);
      });
    }
    // O que a 11 trouxe começa vazio, e o que a 12 trouxe também: nada fica arquivado nem marcado sozinho.
    assert.equal(db.prepare('SELECT business_days FROM users').get().business_days, 0);
    assert.equal(db.prepare('SELECT archived_at FROM quotes').get().archived_at, null, 'nenhuma cotação é arquivada sozinha');
    assert.deepEqual({ ...db.prepare('SELECT credit_limit_cents, order_days FROM suppliers').get() }, { credit_limit_cents: null, order_days: '' });
    assert.deepEqual({ ...db.prepare('SELECT fixed_id, paid_on, paid_method FROM payables').get() }, { fixed_id: null, paid_on: null, paid_method: '' });
    assert.equal(db.prepare('SELECT requote_id FROM orders').get().requote_id, null);
    for (const tbl of ['fixed_bills', 'product_lots', 'supplier_groups', 'supplier_group_members', 'list_templates', 'losses', 'price_changes']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c, 0, `${tbl} começa vazia`);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão 10 funciona nas telas novas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig12b-'));
  const file = path.join(dir, 'v10.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 10; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    old.close();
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
        return { status: res.status, text: await res.text() };
      };
      await go('/cadastro', { name: 'Ana', shop_name: 'Mercadinho', email: 'ana@x.com', password: 'senha-forte-1' });
      for (const p of ['/cotacoes', '/cotacoes?arquivadas=1', '/contas', '/contas/fixas', '/contas/pagamentos', '/validades', '/grupos', '/agenda-pedidos', '/desempenho', '/produtos/importar']) {
        const r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
