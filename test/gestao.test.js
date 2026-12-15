'use strict';
// Melhorias da migração 9, pelo servidor de verdade: marca por item e validade da proposta, ficha do fornecedor,
// sugestão de fornecedores, orçamento por categoria, agenda de entregas, conversa da equipe, abatimento da falta,
// busca e exportar os dados. No fim, a migração num banco da versão anterior.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');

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

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('marca por item e validade: o fornecedor informa, a comparação mostra e o pedido leva a marca', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');

    let r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /Marca ou observação \(opcional\)/);
    assert.match(r.text, /name="valid_until"/);
    r = await t.req(`/c/${santa.token}`, {
      method: 'POST', auth: false,
      form: {
        [`price[i${a.ids[0]}]`]: '13,00', [`price[i${a.ids[1]}]`]: '23,00', [`obs[i${a.ids[0]}]`]: 'Pilão', [`obs[i${a.ids[1]}]`]: '',
        payment: 'Pix', delivery: '1 dia', valid_until: '2026-12-20',
      },
    });
    assert.match(r.location, /ok=1/);
    assert.equal(t.db.prepare('SELECT note FROM prices WHERE invite_id = ? AND item_id = ?').get(santa.id, a.ids[0]).note, 'Pilão');
    assert.equal(t.db.prepare('SELECT valid_until FROM invites WHERE id = ?').get(santa.id).valid_until, '2026-12-20');
    // O link guarda o que ele escreveu.
    r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /value="Pilão"/);
    assert.match(r.text, /value="2026-12-20"/);

    // Uma proposta já vencida aparece marcada.
    await t.req(`/c/${boa.token}`, {
      method: 'POST', auth: false,
      form: { [`price[i${a.ids[0]}]`]: '14,20', [`price[i${a.ids[1]}]`]: '24,00', payment: 'Pix', delivery: '1 dia', valid_until: '2026-12-10' },
    });
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Pilão/);
    assert.match(r.text, /preços valem até 20\/12\/2026/);
    assert.match(r.text, /proposta vencida em 10\/12\/2026/);

    // Café sai da Santa Rita (13,00): o pedido leva a marca no texto do WhatsApp e na cópia guardada.
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /de Café 500 g \(Pilão\)/);
    r = await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /ok=enviado/);
    const line = t.db.prepare(`SELECT l.supplier_note FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE o.invite_id = ? AND l.item_id = ?`).get(santa.id, a.ids[0]);
    assert.equal(line.supplier_note, 'Pilão');

    // Responder de novo com data inválida apaga a validade.
    await t.req(`/c/${boa.token}`, {
      method: 'POST', auth: false,
      form: { [`price[i${a.ids[0]}]`]: '14,20', [`price[i${a.ids[1]}]`]: '24,00', payment: 'Pix', delivery: '1 dia', valid_until: '31/12' },
    });
    assert.equal(t.db.prepare('SELECT valid_until FROM invites WHERE id = ?').get(boa.id).valid_until, null);
  } finally { await t.close(); }
});

test('ficha do fornecedor: dados completos, conferência do CNPJ e do e-mail, arquivar e trazer de volta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });

    let r = await t.req(`/fornecedores/${santa.supplier_id}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /1 cotação<\/b> em que foi chamado, 1 resposta/);
    assert.match(r.text, /1 pedido<\/b>/);
    assert.match(r.text, /Semana/);

    r = await t.req(`/fornecedores/${santa.supplier_id}/ficha`, { method: 'POST', form: { name: 'Santa Rita', phone: '', doc: '123', email: '' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Confira o CNPJ/);
    r = await t.req(`/fornecedores/${santa.supplier_id}/ficha`, { method: 'POST', form: { name: 'Santa Rita', phone: '', doc: '', email: 'sem-arroba' } });
    assert.match(r.text, /Confira o e-mail/);
    r = await t.req(`/fornecedores/${santa.supplier_id}/ficha`, {
      method: 'POST',
      form: {
        name: 'Santa Rita Atacado', phone: '11 99999-0000', doc: '12.345.678/0001-90', email: 'Vendas@SantaRita.com.br',
        contact: 'Marcos', schedule: 'Entrega terça e sexta', notes: 'Pedido até 16h',
      },
    });
    assert.equal(r.location, `/fornecedores/${santa.supplier_id}?ok=salvo`);
    const s = t.db.prepare('SELECT * FROM suppliers WHERE id = ?').get(santa.supplier_id);
    assert.deepEqual([s.name, s.doc, s.email, s.contact, s.schedule, s.notes], ['Santa Rita Atacado', '12345678000190', 'vendas@santarita.com.br', 'Marcos', 'Entrega terça e sexta', 'Pedido até 16h']);
    r = await t.req(`/fornecedores/${santa.supplier_id}`);
    assert.match(r.text, /12\.345\.678\/0001-90/);
    r = await t.req('/fornecedores');
    assert.match(r.text, /vendedor: Marcos · Entrega terça e sexta · CNPJ 12345678000190/);
    assert.match(r.text, /Ver ficha completa/);

    // Arquivado some da lista para chamar numa cotação nova, e não pode ser chamado pelo id.
    r = await t.req(`/fornecedores/${santa.supplier_id}/arquivar`, { method: 'POST' });
    assert.match(r.location, /ok=arquivado/);
    assert.ok(t.db.prepare('SELECT archived_at FROM suppliers WHERE id = ?').get(santa.supplier_id).archived_at);
    r = await t.req('/fornecedores');
    assert.match(r.text, /Arquivados \(1\)/);
    r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Outra' } });
    const q2 = r.location;
    r = await t.req(q2);
    assert.doesNotMatch(r.text, /value="\d+"[^>]*>Santa Rita Atacado/);
    await t.req(`${q2}/convites`, { method: 'POST', form: { supplier_id: String(santa.supplier_id) } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(Number(q2.split('/').pop())).c, 0);
    r = await t.req(`/fornecedores/${santa.supplier_id}/arquivar`, { method: 'POST' });
    assert.match(r.location, /ok=reativado/);
    assert.equal(t.db.prepare('SELECT archived_at FROM suppliers WHERE id = ?').get(santa.supplier_id).archived_at, null);

    // Outra conta não vê nem muda.
    const other = t.browser();
    await signup(other, 'beto@exemplo.com', 'Outra loja');
    assert.equal((await other(`/fornecedores/${santa.supplier_id}`)).status, 404);
    assert.equal((await other(`/fornecedores/${santa.supplier_id}/ficha`, { method: 'POST', form: { name: 'X' } })).status, 404);
  } finally { await t.close(); }
});

test('sugestão de fornecedores: quem já cotou os mesmos produtos aparece para chamar com um toque', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    assert.ok(t.db.prepare('SELECT COUNT(*) AS c FROM price_history WHERE supplier_id IS NOT NULL').get().c > 0);

    let r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Próxima' } });
    const q2 = r.location;
    await t.req(`${q2}/itens/novo`, { method: 'POST', form: { name: 'Café 500 g', qty: '10', unit: 'pacote' } });
    r = await t.req(q2);
    assert.match(r.text, /Quem já vendeu estes produtos/);
    assert.match(r.text, /Santa Rita/);
    assert.match(r.text, /Boa Vista/);

    // Arquivado não é sugerido; quem já foi chamado sai da sugestão.
    t.db.prepare("UPDATE suppliers SET archived_at = datetime('now') WHERE id = ?").run(boa.supplier_id);
    await t.req(`${q2}/convites`, { method: 'POST', form: { supplier_id: String(santa.supplier_id) } });
    const q2id = Number(q2.split('/').pop());
    assert.equal(t.db.prepare('SELECT supplier_id FROM invites WHERE quote_id = ?').get(q2id).supplier_id, santa.supplier_id);
    r = await t.req(q2);
    assert.doesNotMatch(r.text, /Quem já vendeu estes produtos/);
  } finally { await t.close(); }
});

test('orçamento por categoria: valores por mês, gasto do mês e aviso na comparação quando a compra passa', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    t.db.prepare("UPDATE items SET category = 'Mercearia' WHERE quote_id = ?").run(a.quoteId);
    t.db.prepare("UPDATE products SET category = 'Mercearia'").run();

    let r = await t.req('/orcamento');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum orçamento ainda/);
    r = await t.req('/orcamento', { method: 'POST', form: [['cat', 'Mercearia'], ['amount', '500,00'], ['cat', 'Bebidas'], ['amount', 'abc'], ['cat', ''], ['amount', '']] });
    assert.equal(r.status, 400);
    assert.match(r.text, /Confira o valor do orçamento de Bebidas/);
    r = await t.req('/orcamento', { method: 'POST', form: [['cat', 'Mercearia'], ['amount', '500,00'], ['cat', 'Bebidas'], ['amount', ''], ['cat', ''], ['amount', '']] });
    assert.equal(r.location, '/orcamento?ok=salvo');
    assert.deepEqual(t.db.prepare('SELECT category, amount_cents FROM budgets').all(), [{ category: 'Mercearia', amount_cents: 50000 }]);

    // A compra desta cotação (R$ 800,80 na melhor divisão) passa do orçamento: aviso na comparação.
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Esta compra passa do orçamento do mês/);
    assert.match(r.text, /Mercearia/);

    // Pedido enviado entra no gasto do mês.
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    r = await t.req('/orcamento');
    assert.match(r.text, /R\$\s340,80 de R\$\s500,00/);
    assert.match(r.text, /dezembro de 2026/);
    r = await t.req('/orcamento?mes=2026-11');
    assert.match(r.text, /R\$\s0,00 de R\$\s500,00/);

    // Comprador vê, mas não muda.
    const beto = await teamMember(t, { name: 'Beto', email: 'beto@exemplo.com', role: 'comprador' });
    r = await beto('/orcamento');
    assert.match(r.text, /Só o dono da conta e quem aprova compras mudam o orçamento/);
    r = await beto('/orcamento', { method: 'POST', form: { cat: 'Mercearia', amount: '1,00' } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('agenda de entregas: atrasadas, próximas e chegadas para conferir; aviso na lista de cotações', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    let r = await t.req('/entregas');
    assert.match(r.text, /Nenhuma entrega esperada/);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    r = await t.req('/entregas');
    assert.match(r.text, /Próximos 7 dias \(2\)/);
    assert.match(r.text, /12\/12\/2026/);

    t.db.prepare("UPDATE orders SET due_on = '2026-12-09' WHERE invite_id = ?").run(santa.id);
    r = await t.req('/entregas');
    assert.match(r.text, /Atrasadas \(1\)/);
    assert.match(r.text, /era para 09\/12\/2026/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /href="\/entregas"/);
    assert.match(r.text, /1 entrega atrasada ou para hoje/);

    const order = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(boa.id);
    await t.req(`${a.qPath}/pedidos/${order.id}/entregue`, { method: 'POST' });
    r = await t.req('/entregas');
    assert.match(r.text, /Chegaram, falta conferir \(1\)/);
  } finally { await t.close(); }
});

test('conversa da equipe: recado na cotação, só quem escreveu ou o dono apaga', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const beto = await teamMember(t, { name: 'Beto', email: 'beto@exemplo.com', role: 'comprador' });
    const cris = await teamMember(t, { name: 'Cris', email: 'cris@exemplo.com', role: 'comprador' });

    let r = await beto(`${a.qPath}/comentarios`, { method: 'POST', form: { body: 'O café da Santa Rita veio <b>vencido</b> da última vez.' } });
    assert.match(r.location, /ok=comentario#conversa/);
    r = await t.req(a.qPath);
    assert.match(r.text, /Beto/);
    assert.match(r.text, /veio &lt;b&gt;vencido&lt;\/b&gt; da última vez/);
    await beto(`${a.qPath}/comentarios`, { method: 'POST', form: { body: '   ' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quote_comments').get().c, 1);

    const c = t.db.prepare('SELECT id FROM quote_comments').get();
    r = await cris(`${a.qPath}/comentarios/${c.id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`${a.qPath}/comentarios/${c.id}/apagar`, { method: 'POST' });
    assert.match(r.location, /ok=comentario_apagado/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quote_comments').get().c, 0);
    assert.ok(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'recado'").get().c >= 1);

    // Quem não é da conta não escreve.
    const other = t.browser();
    await signup(other, 'zeca@exemplo.com', 'Outra loja');
    r = await other(`${a.qPath}/comentarios`, { method: 'POST', form: { body: 'oi' } });
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('abatimento da falta: conferir com falta abate da conta em aberto, corrigir devolve, e o aviso fica pronto', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    // Tudo da Santa Rita: 24 × 15,00 + 20 × 23,00 = 820,00, Pix no dia.
    t.db.prepare('DELETE FROM picks WHERE quote_id = ?').run(a.quoteId);
    for (const id of a.ids) t.db.prepare('INSERT INTO picks (quote_id, item_id, invite_id) VALUES (?, ?, ?)').run(a.quoteId, id, santa.id);
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(santa.id);
    const pay = () => t.db.prepare('SELECT amount_cents, note FROM payables WHERE order_id = ?').get(order.id);
    assert.equal(pay().amount_cents, 82000);

    const lines = t.db.prepare('SELECT id, name FROM order_lines WHERE order_id = ? ORDER BY id').all(order.id);
    const cafe = lines.find((l) => /Café/.test(l.name));
    const arroz = lines.find((l) => /Arroz/.test(l.name));
    let r = await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, {
      method: 'POST', form: { [`l[l${cafe.id}][qty]`]: '20', [`l[l${arroz.id}][qty]`]: '20', score: '4' },
    });
    assert.match(r.location, /ok=abatido/);
    assert.equal(pay().amount_cents, 82000 - 6000);
    assert.match(pay().note, /Falta na entrega: R\$\s60,00 abatido do pedido/);
    let o = t.db.prepare('SELECT shortage_cents, abated_cents FROM orders WHERE id = ?').get(order.id);
    assert.deepEqual(o, { shortage_cents: 6000, abated_cents: 6000 });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /O que faltou vale R\$\s60,00/);
    assert.match(r.text, /Avisar a falta pelo WhatsApp/);
    assert.match(r.text, /Já descontamos esse valor do pagamento/);

    // Conferir de novo, agora com 22 cafés: devolve R$ 30,00 à conta.
    r = await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, {
      method: 'POST', form: { [`l[l${cafe.id}][qty]`]: '22', [`l[l${arroz.id}][qty]`]: '20', score: '4' },
    });
    assert.match(r.location, /ok=conferido/);
    assert.equal(pay().amount_cents, 82000 - 3000);
    o = t.db.prepare('SELECT shortage_cents, abated_cents FROM orders WHERE id = ?').get(order.id);
    assert.deepEqual(o, { shortage_cents: 3000, abated_cents: 3000 });

    // Conta já paga não muda: o resto fica como crédito a pedir.
    t.db.prepare("UPDATE payables SET paid_at = datetime('now') WHERE order_id = ?").run(order.id);
    await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, {
      method: 'POST', form: { [`l[l${cafe.id}][qty]`]: '10', [`l[l${arroz.id}][qty]`]: '20', score: '3' },
    });
    assert.equal(pay().amount_cents, 82000 - 3000);
    o = t.db.prepare('SELECT shortage_cents, abated_cents FROM orders WHERE id = ?').get(order.id);
    assert.deepEqual(o, { shortage_cents: 21000, abated_cents: 3000 });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /R\$\s180,00/);
  } finally { await t.close(); }
});

test('busca: acha cotação pelo produto, produto, fornecedor, conta e nota, só da própria conta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });

    let r = await t.req('/busca');
    assert.match(r.text, /Procure em cotações/);
    r = await t.req('/busca?q=a');
    assert.match(r.text, /pelo menos 2 letras/);
    r = await t.req('/busca?q=cafe');
    assert.match(r.text, /Cotações \(1\)/);
    assert.match(r.text, /Semana/);
    assert.match(r.text, /Produtos \(1\)/);
    r = await t.req('/busca?q=santa%20rita');
    assert.match(r.text, /Fornecedores \(1\)/);
    assert.match(r.text, /Contas a pagar \(1\)/);
    r = await t.req('/busca?q=xyzzy');
    assert.match(r.text, /Nada encontrado para/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /action="\/busca"/);

    const other = t.browser();
    await signup(other, 'zeca@exemplo.com', 'Outra loja');
    r = await other('/busca?q=cafe');
    assert.match(r.text, /Nada encontrado/);
  } finally { await t.close(); }
});

test('exportar dados: o dono baixa tudo em JSON, sem senhas nem links secretos; a equipe não baixa', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    await t.req(`${a.qPath}/comentarios`, { method: 'POST', form: { body: 'Conferir validade' } });
    t.db.prepare("UPDATE suppliers SET portal_token = 'segredo-do-portal' WHERE id = ?").run(santa.supplier_id);
    const beto = await teamMember(t, { name: 'Beto', email: 'beto@exemplo.com', role: 'aprovador' });

    let r = await t.req('/conta');
    assert.match(r.text, /Baixar todos os dados da conta/);
    const res = await fetch(`${t.base}/conta/exportar`, { headers: { cookie: await cookieOf(t) } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="cota-facil-dados-2026-12-11\.json"/);
    const text = await res.text();
    const data = JSON.parse(text);
    assert.equal(data.conta.email, 'ana@exemplo.com');
    assert.equal(data.cotacoes.length, 1);
    assert.equal(data.cotacoes[0].items.length, 2);
    assert.equal(data.cotacoes[0].invites.length, 2);
    assert.equal(data.cotacoes[0].orders.length, 1);
    assert.equal(data.cotacoes[0].comments[0].body, 'Conferir validade');
    assert.equal(data.fornecedores.length, 2);
    assert.equal(data.equipe[0].name, 'Beto');
    assert.equal(data.contas_a_pagar.length, 1);
    for (const secret of ['password_hash', 'totp_secret', 'portal_token', 'token', 'segredo-do-portal', santa.token]) {
      assert.ok(!text.includes(secret), `não leva ${secret}`);
    }
    assert.ok(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'dados_exportados'").get().c === 1);

    r = await beto('/conta/exportar');
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

// Entra de novo para pegar o cookie (o navegador de teste não expõe o dele).
async function cookieOf(t) {
  const res = await fetch(`${t.base}/entrar`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ana@exemplo.com', password: 'senha-forte-1' }).toString(),
  });
  return res.headers.get('set-cookie').split(';')[0];
}

test('migração 9: um banco da versão 8 abre com tudo o que já existia igual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig9-'));
  const file = path.join(dir, 'v8.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 8; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const store = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner).lastInsertRowid;
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id) VALUES (?, 'Antiga', ?)").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit, category) VALUES (?, 'Café', 2, 'pacote', 'Mercearia')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Santa Rita', '11999990000')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at, payment, freight_cents) VALUES (?, ?, 'tok', datetime('now'), 'Pix', 500)").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    const o = old.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents, sent_by, status) VALUES (?, ?, ?, 3000, 'Ana', 'conferido')").run(q, inv, s).lastInsertRowid;
    old.prepare("INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents, qty_received) VALUES (?, ?, 'Café', 2, 'pacote', 1500, 1)").run(o, item);
    old.prepare("INSERT INTO payables (account_id, store_id, order_id, supplier_name, due_on, amount_cents) VALUES (?, ?, ?, 'Santa Rita', '2026-12-11', 3000)").run(owner, store, o);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => {
        for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`);
      });
    }
    // As colunas novas começam vazias. Pedido antigo com falta não é abatido sozinho.
    assert.equal(db.prepare('SELECT note FROM prices').get().note, '');
    assert.equal(db.prepare('SELECT supplier_note FROM order_lines').get().supplier_note, '');
    assert.equal(db.prepare('SELECT valid_until FROM invites').get().valid_until, null);
    assert.deepEqual(db.prepare('SELECT doc, email, contact, schedule, notes, archived_at FROM suppliers').get(),
      { doc: '', email: '', contact: '', schedule: '', notes: '', archived_at: null });
    assert.deepEqual(db.prepare('SELECT shortage_cents, abated_cents FROM orders').get(), { shortage_cents: 0, abated_cents: 0 });
    assert.equal(db.prepare('SELECT amount_cents FROM payables').get().amount_cents, 3000);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM budgets').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM quote_comments').get().c, 0);
    db.close();
    // Abrir de novo não roda nada outra vez.
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
