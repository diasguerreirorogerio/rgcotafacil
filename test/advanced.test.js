'use strict';
// Funções avançadas, pelo servidor de verdade: pedidos com situação e conferência, avaliação do fornecedor,
// pedido de desconto, aviso de resposta, relatórios, categorias, cotação recorrente, papéis da equipe,
// registro de atividade, várias lojas e importação de NF-e.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { createApp } = require('../src/app');

const signup = (req, email = 'ana@exemplo.com') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho São Jorge', email, password: 'senha-forte-1' },
});
const ITEMS = [['Café 500 g', '24', 'pacote'], ['Arroz 5 kg', '20', 'pacote']];
const ANSWERS = () => [
  { supplier: 'Santa Rita', prices: ['15,00', '23,00'] },
  { supplier: 'Boa Vista', prices: ['14,20', '24,00'] },
];
const makePro = (t) => {
  const owner = t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id').get().id;
  t.db.prepare("INSERT INTO subscriptions (account_id, plan, current_period_end, source) VALUES (?, 'pro', '2999-01-01 00:00:00', 'manual')").run(owner);
  return owner;
};
const tokenOf = (t, quoteId, name) => t.db.prepare(`SELECT i.token, i.id FROM invites i JOIN suppliers s ON s.id = i.supplier_id
  WHERE i.quote_id = ? AND s.name = ?`).get(quoteId, name);

// Entra na equipe com um papel (e uma loja, se vier).
async function teamMember(t, { name, email, role, storeId = '' }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: String(storeId) } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('pedido: aprovar e enviar, marcar entregue, conferir com falta; a avaliação aparece na comparação e nos fornecedores', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    let r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Rascunho/);
    assert.match(r.text, /Aprovar e marcar como enviado/);

    const boa = tokenOf(t, a.quoteId, 'Boa Vista');
    r = await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /\/pedidos\?ok=enviado#pedido-/);
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(boa.id);
    assert.equal(order.status, 'enviado');
    assert.equal(order.total_cents, 1420 * 24);
    assert.ok(order.due_on, 'entrega prevista calculada pelo prazo do fornecedor');
    // Enviar de novo não duplica.
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c, 1);

    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Enviado em/);
    assert.match(r.text, /Marcar como entregue/);

    await t.req(`${a.qPath}/pedidos/${order.id}/entregue`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'entregue');

    const line = t.db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.id);
    r = await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, {
      method: 'POST', form: { [`l[l${line.id}][qty]`]: '20', [`l[l${line.id}][note]`]: '4 pacotes rasgados', score: '4', note: 'Chegou cedo' },
    });
    assert.match(r.location, /ok=conferido/);
    const checked = t.db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    assert.equal(checked.status, 'conferido');
    assert.equal(checked.score, 4);
    assert.equal(t.db.prepare('SELECT qty_received, note FROM order_lines WHERE id = ?').get(line.id).qty_received, 20);

    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /1 item veio faltando/);
    assert.match(r.text, /Café 500 g \(20 de 24 pacotes\)/);

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /nota 4 de 5/);
    assert.match(r.text, /100% no prazo/);
    assert.match(r.text, /1 item faltou/);
    r = await t.req('/fornecedores');
    assert.match(r.text, /Avaliação: nota 4 de 5/);

    // Desfazer só vale para pedido ainda não entregue.
    const santa = tokenOf(t, a.quoteId, 'Santa Rita');
    await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    const o2 = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(santa.id);
    await t.req(`${a.qPath}/pedidos/${order.id}/desfazer`, { method: 'POST' });
    assert.ok(t.db.prepare('SELECT 1 FROM orders WHERE id = ?').get(order.id), 'conferido não se desfaz');
    await t.req(`${a.qPath}/pedidos/${o2.id}/desfazer`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT 1 FROM orders WHERE id = ?').get(o2.id), undefined);
  } finally { await t.close(); }
});

test('pedido de desconto: o fornecedor vê o pedido no mesmo link e mantém ou baixa o preço', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = tokenOf(t, a.quoteId, 'Santa Rita');
    let r = await t.req(`${a.qPath}/convites/${santa.id}/desconto`, { method: 'POST', form: { message: '', target: '' } });
    assert.match(r.location, /erro=desconto/);
    r = await t.req(`${a.qPath}/convites/${santa.id}/desconto`, { method: 'POST', form: { message: 'A Boa Vista fez o café por menos.', target: '800,00' } });
    assert.match(r.location, /ok=desconto/);
    r = await t.req(`${a.qPath}/convites/${santa.id}/desconto`, { method: 'POST', form: { message: 'De novo' } });
    assert.match(r.location, /erro=desconto_dobrado/);

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Aguardando resposta/);
    assert.match(r.text, /precisaríamos chegar em R\$ 800,00/);
    assert.match(r.text, /desconto pedido/);

    const sup = t.browser();
    r = await sup(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /pede um preço melhor/);
    assert.match(r.text, /A Boa Vista fez o café por menos/);
    r = await sup(`/c/${santa.token}/manter`, { method: 'POST', auth: false, form: { note: 'Já é o melhor preço' } });
    assert.match(r.location, /ok=mantido/);
    let c = t.db.prepare('SELECT * FROM counteroffers WHERE invite_id = ?').get(santa.id);
    assert.equal(c.answer, 'mantido');
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /manteve os preços/);

    // Pedido novo, e desta vez o fornecedor baixa os preços.
    await t.req(`${a.qPath}/convites/${santa.id}/desconto`, { method: 'POST', form: { target: '800,00' } });
    const items = t.db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id').all(a.quoteId);
    r = await sup(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${items[0].id}]`]: '14,00', [`price[i${items[1].id}]`]: '22,50', delivery: '1 dia', payment: 'Pix' } });
    assert.match(r.location, /ok=1/);
    c = t.db.prepare('SELECT * FROM counteroffers WHERE invite_id = ? ORDER BY id DESC').get(santa.id);
    assert.equal(c.answer, 'novo_preco');
    assert.equal(c.new_total_cents, 14 * 24 * 100 + 2250 * 20);
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /baixou de R\$ 820,00 para/);

    // Depois do prazo, o link só aceita resposta se houver pedido de desconto esperando.
    t.db.prepare("UPDATE quotes SET deadline_at = '2000-01-01 00:00:00' WHERE id = ?").run(a.quoteId);
    r = await sup(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /O prazo para responder terminou/);
    await t.req(`${a.qPath}/convites/${santa.id}/desconto`, { method: 'POST', form: { target: '790,00' } });
    r = await sup(`/c/${santa.token}`, { auth: false });
    assert.doesNotMatch(r.text, /O prazo para responder terminou/);
    assert.match(r.text, /Manter os preços/);
  } finally { await t.close(); }
});

test('aviso de resposta: número no menu e na lista; some ao abrir; e-mail no máximo uma vez a cada 30 minutos', async () => {
  const sent = [];
  const t = await startApp({ plansEnabled: false, mailTransport: async (m) => { sent.push(m); } });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    sent.length = 0; // fica só com os avisos de resposta
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, 2, 'um e-mail por fornecedor que respondeu');
    assert.match(sent[0].subject, /respondeu/);
    assert.match(sent[0].text, /\/comparacao/);

    let r = await t.req('/cotacoes');
    assert.match(r.text, /2 respostas novas/);
    assert.match(r.text, /class="dot"[^>]*>2</);
    await t.req(a.qPath);
    r = await t.req('/cotacoes');
    assert.doesNotMatch(r.text, /respostas? novas?/);
    assert.doesNotMatch(r.text, /class="dot"/);

    // Responder de novo logo em seguida não manda outro e-mail (a data da visita fica para trás, como seria na vida real).
    const santa = tokenOf(t, a.quoteId, 'Santa Rita');
    t.db.prepare("UPDATE invites SET seen_at = datetime('now', '-1 minute'), responded_at = datetime('now', '-2 minutes')").run();
    const items = t.db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id').all(a.quoteId);
    r = await t.req(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${items[0].id}]`]: '14,90', [`price[i${items[1].id}]`]: '23,00' } });
    assert.match(r.location, /ok=1/);
    await new Promise((res) => setTimeout(res, 30));
    assert.equal(sent.length, 2);
    r = await t.req('/cotacoes');
    assert.match(r.text, /1 resposta nova/);

    // Quem desliga o aviso não recebe.
    await t.req('/conta/avisos', { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT notify_email FROM users').get().notify_email, 0);
    t.db.prepare('UPDATE invites SET notified_at = NULL').run();
    await t.req(`/c/${santa.token}`, { method: 'POST', auth: false, form: { [`price[i${items[0].id}]`]: '14,80', [`price[i${items[1].id}]`]: '23,00' } });
    await new Promise((res) => setTimeout(res, 30));
    assert.equal(sent.length, 2);
  } finally { await t.close(); }
});

test('categorias: produto guarda a categoria, a cotação agrupa a lista e a comparação, e os relatórios somam por categoria', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const items = t.db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id').all(a.quoteId);
    await t.req(`${a.qPath}/itens`, {
      method: 'POST',
      form: {
        [`items[i${items[0].id}][name]`]: 'Café 500 g', [`items[i${items[0].id}][qty]`]: '24', [`items[i${items[0].id}][unit]`]: 'pacote', [`items[i${items[0].id}][category]`]: 'bebidas',
        [`items[i${items[1].id}][name]`]: 'Arroz 5 kg', [`items[i${items[1].id}][qty]`]: '20', [`items[i${items[1].id}][unit]`]: 'pacote', [`items[i${items[1].id}][category]`]: 'Mercearia',
      },
    });
    assert.deepEqual(t.db.prepare('SELECT category FROM items WHERE quote_id = ? ORDER BY id').all(a.quoteId).map((x) => x.category), ['Bebidas', 'Mercearia']);
    let r = await t.req(a.qPath);
    assert.match(r.text, /<p class="grp">Bebidas<\/p>/);
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /<tr class="grp"><th colspan="3" scope="rowgroup">Bebidas<\/th><\/tr>/);
    // Supplier screen groups too.
    r = await t.req(`/c/${tokenOf(t, a.quoteId, 'Santa Rita').token}`, { auth: false });
    assert.match(r.text, /<p class="grp">Mercearia<\/p>/);

    // Ao encerrar, o produto lembra a categoria; uma cotação nova herda.
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    assert.equal(t.db.prepare("SELECT category FROM products WHERE name = 'Café 500 g'").get().category, 'Bebidas');
    const q2 = (await t.req('/cotacoes', { method: 'POST', form: { title: 'Outra' } })).location;
    await t.req(`${q2}/itens/novo`, { method: 'POST', form: { name: 'café 500 g', qty: '10', unit: 'pacote' } });
    assert.equal(t.db.prepare("SELECT category FROM items WHERE lower(name) = 'café 500 g' ORDER BY id DESC").get().category, 'Bebidas');

    // Mudar a categoria do produto atualiza as cotações abertas.
    const pid = t.db.prepare("SELECT id FROM products WHERE lower(name) = 'café 500 g'").get().id;
    await t.req(`/produtos/${pid}`, { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote', category: 'Mercearia' } });
    assert.equal(t.db.prepare("SELECT category FROM items WHERE lower(name) = 'café 500 g' ORDER BY id DESC").get().category, 'Mercearia');

    r = await t.req('/relatorios');
    assert.equal(r.status, 200);
    assert.match(r.text, /Por categoria/);
    assert.match(r.text, /Mercearia/);
    assert.match(r.text, /Por fornecedor/);
    assert.match(r.text, /Boa Vista/);
    assert.match(r.text, /R\$ 800,80/, 'total comprado: café da Boa Vista + arroz da Santa Rita');
    r = await t.req('/relatorios.csv');
    assert.match(r.text, /Data;Loja;Origem;Produto;Categoria/);
    assert.match(r.text, /Arroz 5 kg;Mercearia/);
    r = await t.req('/relatorios?meses=12');
    assert.match(r.text, /últimos 12 meses/);
  } finally { await t.close(); }
});

test('cotação recorrente: no dia marcado a cotação aparece pronta, com os mesmos fornecedores, sem mandar nada', async () => {
  let now = new Date('2026-12-07T12:00:00Z'); // segunda-feira
  const t = await startApp({ plansEnabled: false, now: () => now });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Reposição', items: ITEMS, answers: ANSWERS() });
    let r = await t.req(`${a.qPath}/recorrencia`, { method: 'POST', form: { frequencia: 'semanal', dia_semana: '9' } });
    assert.match(r.location, /erro=recorrencia/);
    r = await t.req(`${a.qPath}/recorrencia`, { method: 'POST', form: { frequencia: 'semanal', dia_semana: '3', fornecedores: 'on' } });
    assert.match(r.location, /ok=recorrencia/);
    const rec = t.db.prepare('SELECT * FROM recurrences').get();
    assert.equal(rec.next_run_at, '2026-12-09 10:00:00', 'quarta às 7h de São Paulo');
    r = await t.req(a.qPath);
    assert.match(r.text, /Repete toda quarta-feira, às 7h/);

    // Antes do dia, nada.
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 1);
    now = new Date('2026-12-09T10:30:00Z');
    r = await t.req('/cotacoes');
    assert.match(r.text, /Reposição \(09\/12\)/);
    const made = t.db.prepare('SELECT * FROM quotes WHERE recurrence_id = ?').get(rec.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM items WHERE quote_id = ?').get(made.id).c, 2);
    const inv = t.db.prepare('SELECT * FROM invites WHERE quote_id = ?').all(made.id);
    assert.equal(inv.length, 2, 'mesmos fornecedores chamados');
    assert.ok(inv.every((i) => !i.responded_at), 'ninguém respondeu: nada foi mandado');
    assert.equal(t.db.prepare('SELECT next_run_at FROM recurrences').get().next_run_at, '2026-12-16 10:00:00');
    // Rodar de novo no mesmo dia não duplica.
    await t.req('/cotacoes');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 2);

    r = await t.req('/recorrencias');
    assert.match(r.text, /toda quarta-feira/);
    assert.match(r.text, /Nada é mandado sozinho/);
    await t.req(`/recorrencias/${rec.id}/pausar`, { method: 'POST' });
    now = new Date('2026-12-16T11:00:00Z');
    await t.req('/cotacoes');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 2, 'pausada não cria');
    await t.req(`/recorrencias/${rec.id}/apagar`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM recurrences').get().c, 0);
  } finally { await t.close(); }
});

test('cotação recorrente respeita o limite do plano e anota o motivo', async () => {
  let now = new Date('2026-12-07T12:00:00Z');
  const t = await startApp({ now: () => now });
  try {
    await signup(t.req);
    const q = (await t.req('/cotacoes', { method: 'POST', form: { title: 'Lista' } })).location;
    await t.req(`${q}/itens/novo`, { method: 'POST', form: { name: 'Café', qty: '1', unit: 'pacote' } });
    await t.req(`${q}/recorrencia`, { method: 'POST', form: { frequencia: 'mensal', dia_mes: '8' } });
    const owner = t.db.prepare('SELECT id FROM users').get().id;
    t.db.prepare("INSERT INTO usage (account_id, month, quotes_created) VALUES (?, '2026-12', 5) ON CONFLICT(account_id, month) DO UPDATE SET quotes_created = 5").run(owner);
    now = new Date('2026-12-08T11:00:00Z');
    const r = await t.req('/recorrencias');
    assert.match(r.text, /As cotações do mês do plano acabaram/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 1);
  } finally { await t.close(); }
});

test('papéis: comprador pede aprovação, aprovador envia, só leitura não muda nada; atividade registra quem fez', async () => {
  const t = await startApp();
  try {
    await signup(t.req);
    makePro(t);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    const aprovador = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'aprovador' });
    const leitor = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    assert.deepEqual(t.db.prepare('SELECT name, role FROM users WHERE owner_id IS NOT NULL ORDER BY id').all().map((u) => [u.name, u.role]),
      [['Caio', 'comprador'], ['Lia', 'aprovador'], ['Rui', 'leitura']]);
    const boa = tokenOf(t, a.quoteId, 'Boa Vista');

    // Comprador: monta cotação, mas não aprova nem encerra.
    let r = await comprador(`${a.qPath}/pedidos`);
    assert.match(r.text, /Pedir aprovação da compra/);
    assert.doesNotMatch(r.text, /Aprovar e marcar como enviado/);
    assert.equal((await comprador(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' })).status, 403);
    assert.equal((await comprador(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } })).status, 403);
    assert.equal((await comprador(`${a.qPath}/excluir`, { method: 'POST' })).status, 403);
    assert.equal((await comprador('/atividade')).status, 403);
    r = await comprador(`${a.qPath}/aprovacao`, { method: 'POST' });
    assert.match(r.location, /ok=aprovacao/);

    // Aprovador vê o pedido de aprovação e envia.
    r = await aprovador(`${a.qPath}/pedidos`);
    assert.match(r.text, /Caio pediu aprovação desta compra/);
    r = await aprovador(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /ok=enviado/);
    assert.equal(t.db.prepare('SELECT sent_by FROM orders').get().sent_by, 'Lia');

    // Só leitura: vê, mas qualquer mudança é recusada.
    r = await leitor('/cotacoes');
    assert.equal(r.status, 200);
    assert.match(r.text, /<body class="ro">/);
    assert.match(r.text, /só de leitura/);
    assert.equal((await leitor(a.qPath)).status, 200);
    assert.equal((await leitor('/cotacoes', { method: 'POST', form: { title: 'X' } })).status, 403);
    assert.equal((await leitor(`${a.qPath}/itens/novo`, { method: 'POST', form: { name: 'Y', qty: '1', unit: 'unidade' } })).status, 403);
    assert.equal((await leitor('/produtos', { method: 'POST', form: { name: 'Y' } })).status, 403);
    assert.equal((await leitor('/conta/avisos', { method: 'POST', form: {} })).location, '/conta?ok=1', 'o próprio aviso por e-mail pode mudar');

    // Dono muda o papel do leitor para comprador.
    const rui = t.db.prepare("SELECT id FROM users WHERE name = 'Rui'").get().id;
    await t.req(`/equipe/${rui}/papel`, { method: 'POST', form: { role: 'comprador' } });
    assert.equal(t.db.prepare('SELECT role FROM users WHERE id = ?').get(rui).role, 'comprador');
    assert.equal((await t.req(`/equipe/${rui}/papel`, { method: 'POST', form: { role: 'dono' } })).location, '/equipe?ok=1');
    assert.equal(t.db.prepare('SELECT role FROM users WHERE id = ?').get(rui).role, 'comprador', 'ninguém vira dono por convite');

    r = await aprovador('/atividade');
    assert.equal(r.status, 200);
    assert.match(r.text, /<b>Caio<\/b> pediu aprovação da compra/);
    assert.match(r.text, /<b>Lia<\/b> aprovou e marcou o pedido como enviado: Boa Vista/);
    assert.match(r.text, /<b>Ana<\/b> mudou o papel de alguém da equipe: Rui: Comprador/);
    r = await t.req(a.qPath);
    assert.match(r.text, /Atividade desta cotação/);
  } finally { await t.close(); }
});

test('várias lojas: Grátis tem uma; Pro cria filiais com cotações separadas; acesso preso a uma loja; plano menor bloqueia a loja extra', async () => {
  const t = await startApp();
  try {
    await signup(t.req);
    let r = await t.req('/lojas', { method: 'POST', form: { name: 'Filial Centro' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /tem uma loja só/);

    makePro(t);
    r = await t.req('/lojas', { method: 'POST', form: { name: 'Filial Centro' } });
    assert.equal(r.location, '/lojas?ok=criada');
    const [main, filial] = t.db.prepare('SELECT * FROM stores ORDER BY id').all();
    assert.equal(main.name, 'Mercadinho São Jorge');

    await t.req('/cotacoes', { method: 'POST', form: { title: 'Da matriz' } });
    r = await t.req('/loja', { method: 'POST', form: { store_id: String(filial.id) } });
    assert.equal(r.location, '/cotacoes?ok=loja');
    r = await t.req('/cotacoes?ok=loja');
    assert.match(r.text, /Agora você está na loja Filial Centro/);
    assert.doesNotMatch(r.text, /Da matriz/);
    assert.match(r.text, /name="store_id"/, 'troca de loja no topo');
    const qf = (await t.req('/cotacoes', { method: 'POST', form: { title: 'Da filial' } })).location;
    assert.equal(t.db.prepare("SELECT store_id FROM quotes WHERE title = 'Da filial'").get().store_id, filial.id);

    // Pessoa da equipe presa à filial: não vê a matriz.
    const caio = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador', storeId: filial.id });
    r = await caio('/cotacoes');
    assert.match(r.text, /Da filial/);
    assert.doesNotMatch(r.text, /Da matriz/);
    const qm = t.db.prepare("SELECT id FROM quotes WHERE title = 'Da matriz'").get().id;
    assert.equal((await caio(`/cotacoes/${qm}`)).status, 404);
    await caio('/loja', { method: 'POST', form: { store_id: String(main.id) } });
    assert.doesNotMatch((await caio('/cotacoes')).text, /Da matriz/);

    // Loja com gente presa a ela ou com cotações não se exclui.
    r = await t.req(`/lojas/${filial.id}/excluir`, { method: 'POST' });
    assert.equal(r.status, 400);

    // O limite do plano conta as cotações de todas as lojas juntas e, no Grátis, a filial fica só para consulta.
    t.db.prepare('DELETE FROM subscriptions').run();
    r = await t.req('/cotacoes');
    assert.match(r.text, /passou do limite de lojas/);
    r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Bloqueada' } });
    assert.equal(r.location, '/planos?motivo=lojas');
    r = await t.req('/planos?motivo=lojas');
    assert.match(r.text, /passou do limite de lojas/);
    assert.equal((await t.req(qf)).status, 200, 'a cotação antiga da filial continua aberta para consulta');
    await t.req('/loja', { method: 'POST', form: { store_id: String(main.id) } });
    r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Na matriz pode' } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
  } finally { await t.close(); }
});

const NFE = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe35261212345678000190550010000012341000012345" versao="4.00">
<ide><nNF>1234</nNF><serie>1</serie><dhEmi>2026-12-03T09:15:00-03:00</dhEmi></ide>
<emit><CNPJ>12345678000190</CNPJ><xNome>DISTRIBUIDORA SANTA RITA LTDA</xNome><xFant>Santa Rita</xFant></emit>
<det nItem="1"><prod><cProd>001</cProd><cEAN>7891234567895</cEAN><xProd>CAFE TORRADO MOIDO 500G</xProd><uCom>PCT</uCom><qCom>24.0000</qCom><vUnCom>15.0000</vUnCom><vProd>360.00</vProd><vDesc>12.00</vDesc></prod></det>
<det nItem="2"><prod><cProd>002</cProd><cEAN>SEM GTIN</cEAN><xProd>DETERGENTE &amp; LIMPA 500ML</xProd><uCom>CX</uCom><qCom>2</qCom><vUnCom>45.50</vUnCom><vProd>91.00</vProd></prod></det>
<det nItem="3"><prod><cProd>003</cProd><xProd>SACOLA PLASTICA</xProd><uCom>UN</uCom><qCom>100</qCom><vUnCom>0.10</vUnCom><vProd>10.00</vProd></prod></det>
<total><ICMSTot><vNF>449.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;

test('nota fiscal: lê o XML, liga os itens aos produtos, grava no histórico e nos relatórios, recusa nota repetida e desfaz', async () => {
  const t = await startApp({ plansEnabled: false, now: () => new Date('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req);
    await t.req('/produtos', { method: 'POST', form: { name: 'Café 500 g', qty: '24', unit: 'pacote' } });
    const cafe = t.db.prepare('SELECT * FROM products').get();

    let r = await t.req('/notas', { method: 'POST', form: { xml: '<html>não é nota</html>' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Não achamos uma NF-e/);

    r = await t.req('/notas', { method: 'POST', form: { xml_b64: Buffer.from(NFE).toString('base64') } });
    assert.match(r.location, /^\/notas\/\d+$/);
    const notePath = r.location;
    r = await t.req(notePath);
    assert.match(r.text, /Conferir nota nº 1234/);
    assert.match(r.text, /12\.345\.678\/0001-90/);
    assert.match(r.text, /DETERGENTE &amp; LIMPA 500ML/);
    assert.match(r.text, new RegExp(`<option value="${cafe.id}" selected>Café 500 g`), 'sugere o produto parecido');
    assert.match(r.text, /value="14,50"/, 'preço por unidade já com o desconto');

    r = await t.req(`${notePath}/importar`, {
      method: 'POST',
      form: {
        supplier_id: '', supplier_name: 'Santa Rita',
        'l[l0][acao]': String(cafe.id), 'l[l0][preco]': '14,50',
        'l[l1][acao]': 'novo', 'l[l1][preco]': '45,50', 'l[l1][nome]': 'Detergente 500 ml', 'l[l1][unidade]': 'caixa', 'l[l1][categoria]': 'limpeza',
        'l[l2][acao]': 'ignorar',
      },
    });
    assert.equal(r.location, '/notas?ok=importada&n=2');
    const rows = t.db.prepare("SELECT item_name, supplier_name, price_cents, qty, bought, source, quote_title, recorded_at FROM price_history ORDER BY id").all();
    assert.deepEqual(rows.map((x) => [x.item_name, x.supplier_name, x.price_cents, x.qty, x.bought, x.source]), [
      ['Café 500 g', 'Santa Rita', 1450, 24, 1, 'nfe'],
      ['Detergente 500 ml', 'Santa Rita', 4550, 2, 1, 'nfe'],
    ]);
    assert.equal(rows[0].quote_title, 'Nota fiscal 1234');
    assert.equal(rows[0].recorded_at, '2026-12-03 12:15:00', 'data da emissão da nota');
    assert.equal(t.db.prepare("SELECT category FROM products WHERE name = 'Detergente 500 ml'").get().category, 'Limpeza');
    assert.ok(t.db.prepare("SELECT 1 FROM suppliers WHERE name = 'Santa Rita'").get(), 'fornecedor cadastrado');

    r = await t.req('/historico');
    assert.match(r.text, /Detergente 500 ml/);
    r = await t.req('/relatorios');
    assert.match(r.text, /R\$ 439,00/);
    r = await t.req('/economia');
    assert.doesNotMatch(r.text, /Nota fiscal 1234/, 'nota não entra na economia');
    r = await t.req('/notas');
    assert.match(r.text, /Nº 1234/);

    r = await t.req('/notas', { method: 'POST', form: { xml: NFE } });
    assert.equal(r.status, 409);
    assert.match(r.text, /já foi importada/);

    r = await t.req(`${notePath}/excluir`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM price_history').get().c, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM nfe_imports').get().c, 0);
  } finally { await t.close(); }
});

test('migração: um banco da versão anterior abre com tudo no lugar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig-'));
  const file = path.join(dir, 'antes.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 6; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    old.prepare("INSERT INTO users (name, shop_name, email, password_hash, owner_id) VALUES ('Beto', 'Mercadinho', 'beto@x.com', 'x', ?)").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title) VALUES (?, 'Antiga')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q);
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s);
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    const store = db.prepare('SELECT * FROM stores').get();
    assert.equal(store.name, 'Mercadinho');
    assert.equal(db.prepare('SELECT store_id FROM quotes').get().store_id, store.id);
    assert.deepEqual(db.prepare('SELECT name, role FROM users ORDER BY id').all().map((u) => [u.name, u.role]), [['Ana', 'dono'], ['Beto', 'aprovador']]);
    const inv = db.prepare('SELECT seen_at, responded_at FROM invites').get();
    assert.equal(inv.seen_at, inv.responded_at, 'respostas antigas não aparecem como novas');
    assert.equal(db.prepare('SELECT category FROM items').get().category, '');
    // O app abre a cotação antiga normalmente.
    const app = createApp(db, { plansEnabled: false });
    assert.ok(app);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
