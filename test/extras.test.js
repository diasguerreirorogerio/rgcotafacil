'use strict';
// Melhorias da migração 8, pelo servidor de verdade: frete e melhor divisão, alerta de preço, reposição e estoque,
// código de barras, aprovação por valor, contas a pagar, portal do fornecedor, app no celular, resumo semanal
// e verificação em duas etapas. No fim, a migração num banco da versão anterior.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { open } = require('../src/core/secret');
const totp = require('../src/core/totp');
const { itemKey } = require('../src/core/history');

const signup = (req, email = 'ana@exemplo.com') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho São Jorge', email, password: 'senha-forte-1' },
});
const ITEMS = [['Café 500 g', '24', 'pacote'], ['Arroz 5 kg', '20', 'pacote']];
const ANSWERS = () => [
  { supplier: 'Santa Rita', prices: ['15,00', '23,00'] },
  { supplier: 'Boa Vista', prices: ['14,20', '24,00'] },
];
const tokenOf = (t, quoteId, name) => t.db.prepare(`SELECT i.token, i.id, i.supplier_id FROM invites i JOIN suppliers s ON s.id = i.supplier_id
  WHERE i.quote_id = ? AND s.name = ?`).get(quoteId, name);
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('frete e pedido mínimo: o fornecedor informa, a comparação sugere a divisão mais barata e o pedido leva o frete às contas a pagar', async () => {
  const clock = new Date('2026-12-11T15:00:00Z');
  const t = await startApp({ plansEnabled: false, now: () => clock });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = tokenOf(t, a.quoteId, 'Santa Rita');
    const boa = tokenOf(t, a.quoteId, 'Boa Vista');

    // O fornecedor informa o frete pelo próprio link, junto com os preços.
    let r = await t.req(`/c/${santa.token}`);
    assert.match(r.text, /name="freight"/);
    r = await t.req(`/c/${santa.token}`, {
      method: 'POST', auth: false,
      form: { [`price[i${a.ids[0]}]`]: '15,00', [`price[i${a.ids[1]}]`]: '23,00', payment: 'Pix', delivery: '1 dia', freight: '25,00', min_order: '', free_freight: '' },
    });
    assert.match(r.location, /ok=1/);
    const inv = t.db.prepare('SELECT freight_cents, min_order_cents, free_freight_cents FROM invites WHERE id = ?').get(santa.id);
    assert.deepEqual(inv, { freight_cents: 2500, min_order_cents: null, free_freight_cents: null });

    // Hoje: café da Boa Vista e arroz da Santa Rita (mais frete de 25). Tudo da Boa Vista sai R$ 5,00 mais barato.
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Outra divisão sai R\$ 5,00 mais barata com o frete/);
    assert.match(r.text, /Usar esta divisão/);

    // A loja também pode anotar o frete de quem não informou.
    r = await t.req(`${a.qPath}/convites/${boa.id}/frete`, { method: 'POST', form: { freight: '', min_order: '400,00', free_freight: '' } });
    assert.match(r.location, /ok=frete/);
    assert.equal(t.db.prepare('SELECT min_order_cents FROM invites WHERE id = ?').get(boa.id).min_order_cents, 40000);
    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Abaixo do pedido mínimo: Boa Vista/);

    // O pedido da Santa Rita sai com o frete, e a parcela (Pix: no dia) entra em Contas a pagar.
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /Frete/);
    r = await t.req(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /ok=enviado/);
    const order = t.db.prepare('SELECT * FROM orders WHERE invite_id = ?').get(santa.id);
    assert.equal(order.total_cents, 46000);
    assert.equal(order.freight_cents, 2500);
    assert.equal(order.payment, 'Pix');
    assert.equal(order.approved_by, 'Ana');
    const pay = t.db.prepare('SELECT * FROM payables WHERE order_id = ?').all(order.id);
    assert.deepEqual(pay.map((p) => [p.due_on, p.amount_cents, p.supplier_name, p.description]), [['2026-12-11', 48500, 'Santa Rita', 'Semana']]);

    // Usar a divisão sugerida muda a escolha da comparação.
    t.db.prepare('UPDATE invites SET min_order_cents = NULL WHERE id = ?').run(boa.id);
    r = await t.req(`${a.qPath}/divisao`, { method: 'POST' });
    assert.match(r.location, /ok=divisao/);
    const picks = t.db.prepare('SELECT DISTINCT invite_id FROM picks WHERE quote_id = ?').all(a.quoteId).map((p) => p.invite_id);
    assert.deepEqual(picks, [boa.id]);

    // Conferir a entrega soma no estoque de quem controla estoque.
    const arroz = t.db.prepare("SELECT id FROM products WHERE name = 'Arroz 5 kg'").get();
    t.db.prepare('UPDATE products SET stock_qty = 5, min_qty = 4 WHERE id = ?').run(arroz.id);
    const line = t.db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.id);
    await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, { method: 'POST', form: { [`l[l${line.id}][qty]`]: '18', score: '5' } });
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(arroz.id).stock_qty, 23);
    // Conferir de novo não soma duas vezes.
    await t.req(`${a.qPath}/pedidos/${order.id}/conferir`, { method: 'POST', form: { [`l[l${line.id}][qty]`]: '18', score: '5' } });
    assert.equal(t.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(arroz.id).stock_qty, 23);
  } finally { await t.close(); }
});

test('contas a pagar: lista, calendário, parcelas à mão, pagar, desfazer, mudar, apagar e planilha', async () => {
  const clock = new Date('2026-12-11T15:00:00Z');
  const t = await startApp({ plansEnabled: false, now: () => clock });
  try {
    await signup(t.req);
    let r = await t.req('/contas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhuma conta vencida/);
    assert.match(r.text, /dezembro de 2026/);

    r = await t.req('/contas', { method: 'POST', form: { supplier_name: 'Padaria Real', description: 'Nota 77', due_on: '2026-12-15', amount: '100,00', installments: '3' } });
    assert.equal(r.location, '/contas?ok=lancada');
    const rows = t.db.prepare('SELECT due_on, amount_cents, installment, installments FROM payables ORDER BY id').all();
    assert.deepEqual(rows.map((p) => [p.due_on, p.amount_cents, p.installment, p.installments]),
      [['2026-12-15', 3334, 1, 3], ['2027-01-14', 3333, 2, 3], ['2027-02-13', 3333, 3, 3]]);

    r = await t.req('/contas', { method: 'POST', form: { supplier_name: '', due_on: '2026-12-20', amount: '10' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Diga de qual fornecedor/);
    r = await t.req('/contas', { method: 'POST', form: { supplier_name: 'X', due_on: '20/12/2026', amount: '10' } });
    assert.equal(r.status, 400);

    // Uma conta vencida aparece em vermelho e no total de vencidas.
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Distribuidora Sol', due_on: '2026-12-01', amount: '50,00' } });
    r = await t.req('/contas');
    assert.match(r.text, /Vencidas <span class="mute">· R\$ 50,00/);
    assert.match(r.text, /Vencem nos próximos 7 dias <span class="mute">· R\$ 33,34/);
    assert.match(r.text, /class="day late/);

    const sol = t.db.prepare("SELECT id FROM payables WHERE supplier_name = 'Distribuidora Sol'").get().id;
    r = await t.req(`/contas/${sol}/pagar`, { method: 'POST' });
    assert.match(r.location, /ok=paga/);
    assert.ok(t.db.prepare('SELECT paid_at FROM payables WHERE id = ?').get(sol).paid_at);
    r = await t.req('/contas');
    assert.match(r.text, /Pagas nos últimos 30 dias \(1\)/);
    await t.req(`/contas/${sol}/desfazer`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT paid_at FROM payables WHERE id = ?').get(sol).paid_at, null);

    r = await t.req(`/contas/${sol}`, { method: 'POST', form: { due_on: '2026-12-30', amount: '55,50', note: 'Combinado por telefone' } });
    assert.match(r.location, /ok=salva/);
    assert.deepEqual(t.db.prepare('SELECT due_on, amount_cents, note FROM payables WHERE id = ?').get(sol),
      { due_on: '2026-12-30', amount_cents: 5550, note: 'Combinado por telefone' });

    r = await t.req('/contas?mes=2027-01');
    assert.match(r.text, /janeiro de 2027/);
    r = await t.req('/contas.csv');
    assert.match(r.text, /Vencimento;Fornecedor/);
    assert.match(r.text, /30\/12\/2026;Distribuidora Sol;;1\/1;55,50/);

    await t.req(`/contas/${sol}/excluir`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables WHERE id = ?').get(sol).c, 0);

    // Conta de outra loja (outra conta) não abre.
    const other = t.browser();
    await signup(other, 'beto@exemplo.com');
    const first = t.db.prepare('SELECT id FROM payables ORDER BY id').get().id;
    assert.equal((await other(`/contas/${first}/pagar`, { method: 'POST' })).status, 404);
    assert.doesNotMatch((await other('/contas')).text, /Padaria Real/);
  } finally { await t.close(); }
});

test('aprovação por valor: comprador envia até o limite do dono; acima, pede aprovação e quem aprova recebe e-mail', async () => {
  const sent = [];
  const t = await startApp({ plansEnabled: false, mailTransport: async (m) => { sent.push(m); } });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const comprador = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'aprovador' });
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    const santa = tokenOf(t, a.quoteId, 'Santa Rita'); // arroz: R$ 460,00
    const boa = tokenOf(t, a.quoteId, 'Boa Vista'); // café: R$ 340,80

    // Sem limite, o comprador não envia (como antes).
    assert.equal((await comprador(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' })).status, 403);

    // Só o dono muda o limite.
    assert.equal((await comprador('/conta/aprovacao', { method: 'POST', form: { limit: '9999' } })).location, '/planos');
    let r = await t.req('/conta/aprovacao', { method: 'POST', form: { limit: 'abc' } });
    assert.match(r.location, /erro=limite/);
    assert.match((await t.req('/conta?erro=limite')).text, /Confira o valor do limite/);
    r = await t.req('/conta/aprovacao', { method: 'POST', form: { limit: '400,00' } });
    assert.match(r.location, /ok=aprovacao/);
    assert.equal(t.db.prepare('SELECT approval_limit_cents FROM users WHERE owner_id IS NULL').get().approval_limit_cents, 40000);

    r = await comprador(`${a.qPath}/pedidos`);
    assert.match(r.text, /Marcar como enviado/);
    r = await comprador(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /ok=enviado/);
    assert.equal(t.db.prepare('SELECT approved_by, sent_by FROM orders WHERE invite_id = ?').get(boa.id).approved_by, '');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'pedido_enviado_limite'").get().c, 1);
    r = await comprador(`${a.qPath}/pedidos/${santa.id}/enviar`, { method: 'POST' });
    assert.match(r.location, /erro=limite/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM orders WHERE invite_id = ?').get(santa.id).c, 0);

    // Pedir aprovação avisa por e-mail o dono e quem aprova (uma vez).
    sent.length = 0;
    await comprador(`${a.qPath}/aprovacao`, { method: 'POST' });
    await wait();
    assert.deepEqual(sent.map((m) => m.to).sort(), ['ana@exemplo.com', 'lia@exemplo.com']);
    assert.match(sent[0].subject, /Caio pediu aprovação da compra “Semana”/);
    assert.match(sent[0].text, /\/pedidos/);
    await comprador(`${a.qPath}/aprovacao`, { method: 'POST' });
    await wait();
    assert.equal(sent.length, 2);

    r = await t.req('/cotacoes');
    assert.match(r.text, /1 compra para aprovar|compras? para aprovar/);
    r = await t.req('/aprovacoes');
    assert.match(r.text, /Semana/);
    assert.match(r.text, /1 pedido, R\$ 460,00/);
    assert.equal((await comprador('/aprovacoes')).status, 403);
  } finally { await t.close(); }
});

test('alerta de preço: aparece na lista de cotações e no e-mail de resposta', async () => {
  const sent = [];
  const t = await startApp({ plansEnabled: false, mailTransport: async (m) => { sent.push(m); } });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    await t.req('/cotacoes');
    const owner = t.db.prepare('SELECT id FROM users').get().id;
    const store = t.db.prepare('SELECT id FROM stores').get().id;
    t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, recorded_at)
      VALUES (?, ?, 'Antiga', ?, 'Café 500 g', 'pacote', 24, 'Santa Rita', 1000, 1, datetime('now', '-10 days'))`).run(owner, store, itemKey('Café 500 g', 'pacote'));
    sent.length = 0;
    await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await wait();
    const r = await t.req('/cotacoes');
    assert.match(r.text, /class="badge warn"[^>]*>2 preços subiram/);
    const santaMail = sent.find((m) => /Santa Rita/.test(m.subject));
    assert.match(santaMail.text, /Preços bem acima da última compra:\n- Café 500 g: R\$\s15,00 \(\+50% sobre R\$\s10,00\)/);
  } finally { await t.close(); }
});

test('reposição e código de barras: estoque mínimo vira cotação; código lido adiciona o produto ou cadastra um novo', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const cafe = t.db.prepare("SELECT * FROM products WHERE name = 'Café 500 g'").get();

    let r = await t.req('/reposicao');
    assert.match(r.text, /Nada acabando agora/);

    // Em Produtos: código de barras, estoque e mínimo.
    r = await t.req(`/produtos/${cafe.id}`, { method: 'POST', form: { name: cafe.name, unit: cafe.unit, qty: '24', barcode: '7891234567895', stock_qty: '3', min_qty: '5' } });
    assert.equal(r.location, '/produtos');
    const saved = t.db.prepare('SELECT barcode, stock_qty, min_qty FROM products WHERE id = ?').get(cafe.id);
    assert.deepEqual(saved, { barcode: '7891234567895', stock_qty: 3, min_qty: 5 });
    r = await t.req('/produtos');
    assert.match(r.text, /acabando/);

    r = await t.req('/cotacoes');
    assert.match(r.text, /Reposição <em class="dot">1</);
    r = await t.req('/reposicao');
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /Estoque 3 pacotes, mínimo 5 pacotes/);
    r = await t.req('/reposicao', { method: 'POST', form: { sel: String(cafe.id), [`qty[p${cafe.id}]`]: '30', title: '' } });
    const newQuote = Number(r.location.match(/^\/cotacoes\/(\d+)\?ok=adicionados&n=1$/)[1]);
    assert.deepEqual(t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ?').all(newQuote), [{ name: 'Café 500 g', qty: 30, unit: 'pacote' }]);
    assert.match(t.db.prepare('SELECT title FROM quotes WHERE id = ?').get(newQuote).title, /^Reposição \d\d\/\d\d$/);
    r = await t.req('/reposicao', { method: 'POST', form: {} });
    assert.equal(r.status, 400);

    // Código de barras na cotação.
    r = await t.req(a.qPath);
    assert.match(r.text, /Adicionar pelo código de barras/);
    r = await t.req(`${a.qPath}/itens/codigo`, { method: 'POST', form: { code: '7891234567895', qty: '6' } });
    assert.match(r.location, /ok=codigo/);
    assert.equal(t.db.prepare("SELECT qty FROM items WHERE quote_id = ? AND name = 'Café 500 g'").get(a.quoteId).qty, 30, 'somou no item que já estava');
    r = await t.req(`${a.qPath}/itens/codigo`, { method: 'POST', form: { code: '123' } });
    assert.match(r.location, /erro=codigo/);
    r = await t.req(`${a.qPath}/itens/codigo`, { method: 'POST', form: { code: '7890000000017', qty: '' } });
    assert.match(r.location, /novo_codigo=7890000000017/);
    r = await t.req(r.location);
    assert.match(r.text, /O código 7890000000017 ainda não está na sua lista de produtos/);
    r = await t.req(`${a.qPath}/itens/codigo`, { method: 'POST', form: { code: '7890000000017', qty: '2', name: 'Feijão 1 kg', unit: 'fardo', category: '' } });
    assert.match(r.location, /ok=codigo/);
    assert.deepEqual(t.db.prepare("SELECT qty, unit FROM items WHERE quote_id = ? AND name = 'Feijão 1 kg'").get(a.quoteId), { qty: 2, unit: 'fardo' });
    assert.equal(t.db.prepare("SELECT barcode FROM products WHERE name = 'Feijão 1 kg'").get().barcode, '7890000000017');
  } finally { await t.close(); }
});

test('portal do fornecedor: link próprio com as cotações e os pedidos da loja, confirmação do pedido, troca e desligamento', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const boa = tokenOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });

    let r = await t.req(`/fornecedores/${boa.supplier_id}/portal`, { method: 'POST' });
    assert.match(r.location, /ok=portal/);
    const token = t.db.prepare('SELECT portal_token FROM suppliers WHERE id = ?').get(boa.supplier_id).portal_token;
    assert.match(token, /^[A-Za-z0-9_-]{24,}$/);
    r = await t.req('/fornecedores?ok=portal');
    assert.match(r.text, /Link do portal pronto/);
    assert.ok(r.text.includes(`/f/${token}`));

    const visitor = t.browser();
    r = await visitor(`/f/${token}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Mercadinho São Jorge: cotações e pedidos para Boa Vista/);
    assert.match(r.text, /Semana/);
    assert.ok(r.text.includes(`/c/${boa.token}`), 'leva ao link da cotação');
    assert.match(r.text, /Confirmar pedido/);
    assert.doesNotMatch(r.text, /Santa Rita/, 'não mostra nada de outro fornecedor');
    const order = t.db.prepare('SELECT id, supplier_seen_at FROM orders WHERE invite_id = ?').get(boa.id);
    assert.ok(order.supplier_seen_at);

    r = await visitor(`/f/${token}/pedidos/${order.id}/confirmar`, { method: 'POST' });
    assert.match(r.location, /ok=1/);
    assert.ok(t.db.prepare('SELECT supplier_confirmed_at FROM orders WHERE id = ?').get(order.id).supplier_confirmed_at);
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /confirmou/i);

    // Outro fornecedor não confirma este pedido com o próprio link.
    const santa = tokenOf(t, a.quoteId, 'Santa Rita');
    await t.req(`/fornecedores/${santa.supplier_id}/portal`, { method: 'POST' });
    const other = t.db.prepare('SELECT portal_token FROM suppliers WHERE id = ?').get(santa.supplier_id).portal_token;
    assert.equal((await visitor(`/f/${other}/pedidos/${order.id}/confirmar`, { method: 'POST' })).status, 404);

    // Trocar o link derruba o antigo; desligar derruba tudo.
    await t.req(`/fornecedores/${boa.supplier_id}/portal`, { method: 'POST', form: { acao: 'novo' } });
    const token2 = t.db.prepare('SELECT portal_token FROM suppliers WHERE id = ?').get(boa.supplier_id).portal_token;
    assert.notEqual(token2, token);
    assert.equal((await visitor(`/f/${token}`)).status, 404);
    assert.equal((await visitor(`/f/${token2}`)).status, 200);
    await t.req(`/fornecedores/${boa.supplier_id}/portal/desligar`, { method: 'POST' });
    assert.equal((await visitor(`/f/${token2}`)).status, 404);
    assert.equal((await visitor('/f/curto')).status, 404);
  } finally { await t.close(); }
});

test('app no celular: manifesto, service worker que não guarda telas com dados, página sem internet e ícones', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    let r = await t.req('/manifest.webmanifest');
    const m = JSON.parse(r.text);
    assert.equal(m.short_name, 'Cota Fácil');
    assert.equal(m.start_url, '/cotacoes');
    assert.equal(m.display, 'standalone');
    assert.equal(m.icons.length, 3);
    r = await t.req('/sw.js');
    assert.match(r.text, /caches\.match\('\/offline'\)/);
    assert.doesNotMatch(r.text, /cache\.put/, 'não guarda as respostas das telas');
    r = await t.req('/offline');
    assert.match(r.text, /Sem internet/);
    for (const f of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) {
      const res = await fetch(`${t.base}/static/${f}`);
      assert.equal(res.headers.get('content-type'), 'image/png');
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.subarray(1, 4).toString(), 'PNG');
    }
    await signup(t.req);
    r = await t.req('/cotacoes');
    assert.match(r.text, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(r.text, /href="\/contas"/);
  } finally { await t.close(); }
});

test('resumo semanal: só com e-mail ligado, na segunda de manhã, uma vez por semana, e cada um pode desligar', async () => {
  const sent = [];
  let clock = new Date('2026-12-14T12:00:00Z'); // segunda, 9h em São Paulo
  const t = await startApp({ plansEnabled: false, publicUrl: 'https://cota.exemplo.com', mailTransport: async (m) => { sent.push(m); }, now: () => clock });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    const owner = t.db.prepare('SELECT id FROM users').get().id;
    // Nada para contar: não manda.
    sent.length = 0;
    assert.equal(await t.app.sendWeeklyDigests(), 0);

    await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    await t.req('/contas', { method: 'POST', form: { supplier_name: 'Padaria Real', due_on: '2026-12-10', amount: '80,00' } });
    let r = await t.req('/conta/resumo');
    assert.match(r.text, /1 cotação aberta/);
    assert.match(r.text, /1 conta vencida, R\$ 80,00/);

    sent.length = 0;
    assert.equal(await t.app.sendWeeklyDigests(), 1);
    assert.equal(sent[0].to, 'ana@exemplo.com');
    assert.match(sent[0].subject, /Resumo da semana no Cota Fácil: Mercadinho São Jorge/);
    assert.match(sent[0].text, /Semana: 2 de 2 fornecedores responderam/);
    assert.match(sent[0].text, /https:\/\/cota\.exemplo\.com\/cotacoes/);
    assert.equal(await t.app.sendWeeklyDigests(), 0, 'uma vez por semana');

    // Quarta não é dia de mandar; na segunda seguinte manda de novo. Quem desligou não recebe.
    clock = new Date('2026-12-16T12:00:00Z');
    assert.equal(await t.app.sendWeeklyDigests(), 0);
    await t.req('/conta/resumo', { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT weekly_email FROM users WHERE id = ?').get(owner).weekly_email, 0);
    clock = new Date('2026-12-21T12:00:00Z');
    assert.equal(await t.app.sendWeeklyDigests(), 0);
    await t.req('/conta/resumo', { method: 'POST', form: { weekly: 'on' } });
    assert.equal(await t.app.sendWeeklyDigests(), 1);
  } finally { await t.close(); }

  // Sem e-mail configurado, nada é mandado e a tela diz isso.
  const t2 = await startApp({ plansEnabled: false, now: () => new Date('2026-12-14T12:00:00Z') });
  try {
    await signup(t2.req);
    await quoteWithAnswers(t2, t2.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    assert.equal(await t2.app.sendWeeklyDigests({ force: true }), 0);
    assert.match((await t2.req('/conta/resumo')).text, /não está configurado/);
  } finally { await t2.close(); }
});

test('verificação em duas etapas: ligar com o código, entrar com código ou recuperação, limite de tentativas e desligar', async () => {
  const key = crypto.randomBytes(32);
  let clock = new Date('2026-12-11T15:00:00Z');
  const t = await startApp({ plansEnabled: false, secretKey: key, now: () => clock });
  const tick = () => { clock = new Date(clock.getTime() + 60 * 1000); };
  try {
    await signup(t.req);
    let r = await t.req('/conta/seguranca');
    assert.match(r.text, /Desligada/);
    await t.req('/conta/seguranca/iniciar', { method: 'POST' });
    const row = () => t.db.prepare('SELECT * FROM users WHERE email = ?').get('ana@exemplo.com');
    assert.equal(row().totp_enabled_at, null);
    const secret = open(row().totp_secret, key).s;
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.ok(!row().totp_secret.includes(secret), 'o segredo fica cifrado no banco');
    r = await t.req('/conta/seguranca');
    assert.ok(r.text.includes(totp.groupKey(secret)));
    assert.match(r.text, /otpauth:\/\/totp\//);

    r = await t.req('/conta/seguranca/ativar', { method: 'POST', form: { code: '000000' } });
    assert.equal(r.status, 400);
    r = await t.req('/conta/seguranca/ativar', { method: 'POST', form: { code: totp.codeAt(secret, clock) } });
    assert.equal(r.status, 200);
    assert.ok(row().totp_enabled_at);
    const codes = r.text.match(/<pre class="codes">([^<]+)<\/pre>/)[1].split('\n');
    assert.equal(codes.length, 8);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE used_at IS NULL').get().c, 8);

    // Entrar: a senha certa leva à tela do código, sem abrir a sessão.
    const login = async (b) => {
      const res = await b('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' } });
      assert.equal(res.status, 200);
      assert.match(res.text, /Código de verificação/);
      return res.text.match(/name="token" value="([^"]+)"/)[1];
    };
    const b = t.browser();
    let token = await login(b);
    assert.equal((await b('/cotacoes')).location, '/entrar', 'ainda não entrou');
    r = await b('/entrar/codigo', { method: 'POST', form: { token, code: '123456' } });
    assert.equal(r.status, 401);
    tick();
    r = await b('/entrar/codigo', { method: 'POST', form: { token, code: totp.codeAt(secret, clock) } });
    assert.equal(r.location, '/cotacoes');
    assert.equal((await b('/cotacoes')).status, 200);

    // O mesmo código não entra de novo.
    const b2 = t.browser();
    token = await login(b2);
    r = await b2('/entrar/codigo', { method: 'POST', form: { token, code: totp.codeAt(secret, clock) } });
    assert.equal(r.status, 401);

    // Código de recuperação entra uma vez e avisa.
    r = await b2('/entrar/codigo', { method: 'POST', form: { token, code: codes[0].toUpperCase() } });
    assert.equal(r.location, '/conta/seguranca?ok=recuperacao');
    r = await b2('/conta/seguranca?ok=recuperacao');
    assert.match(r.text, /Restam 7 códigos de recuperação/);
    const b3 = t.browser();
    token = await login(b3);
    assert.equal((await b3('/entrar/codigo', { method: 'POST', form: { token, code: codes[0] } })).status, 401);

    // Cinco erros derrubam o desafio.
    for (let i = 0; i < 4; i++) await b3('/entrar/codigo', { method: 'POST', form: { token, code: '111111' } });
    r = await b3('/entrar/codigo', { method: 'POST', form: { token, code: totp.codeAt(secret, clock) } });
    assert.equal(r.status, 429);
    // Desafio vencido.
    const b4 = t.browser();
    token = await login(b4);
    clock = new Date(clock.getTime() + 11 * 60 * 1000);
    r = await b4('/entrar/codigo', { method: 'POST', form: { token, code: totp.codeAt(secret, clock) } });
    assert.match(r.text, /O tempo para digitar o código acabou/);

    // Desligar pede senha e código.
    tick();
    r = await b('/conta/seguranca/desligar', { method: 'POST', form: { password: 'errada', code: totp.codeAt(secret, clock) } });
    assert.equal(r.status, 400);
    r = await b('/conta/seguranca/desligar', { method: 'POST', form: { password: 'senha-forte-1', code: totp.codeAt(secret, clock) } });
    assert.equal(r.location, '/conta/seguranca?ok=desligada');
    assert.equal(row().totp_enabled_at, null);
    assert.equal(row().totp_secret, '');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM recovery_codes').get().c, 0);
    const b5 = t.browser();
    r = await b5('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'senha-forte-1' } });
    assert.equal(r.location, '/cotacoes');
  } finally { await t.close(); }
});

test('duas etapas: o dono desliga para alguém da equipe e quem administra desliga para o dono de uma loja', async () => {
  const t = await startApp({ plansEnabled: false, adminEmails: ['admin@exemplo.com'] });
  try {
    await signup(t.req, 'admin@exemplo.com');
    const shop = t.browser();
    await signup(shop, 'loja@exemplo.com');
    const caio = await (async () => {
      const r = await shop('/equipe/convites', { method: 'POST', form: { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador', store_id: '' } });
      assert.equal(r.location, '/equipe');
      const tk = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('caio@exemplo.com').token;
      const b = t.browser();
      await b(`/convite/${tk}`, { method: 'POST', form: { name: 'Caio', password: 'senha-da-pessoa' } });
      return t.db.prepare('SELECT id FROM users WHERE email = ?').get('caio@exemplo.com').id;
    })();
    const owner = t.db.prepare('SELECT id FROM users WHERE email = ?').get('loja@exemplo.com').id;
    t.db.prepare("UPDATE users SET totp_secret = 'x', totp_enabled_at = datetime('now') WHERE id IN (?, ?)").run(caio, owner);

    let r = await shop('/equipe');
    assert.match(r.text, /verificação em duas etapas ligada/);
    r = await shop(`/equipe/${caio}/duas-etapas`, { method: 'POST' });
    assert.equal(r.location, '/equipe?ok=1');
    assert.equal(t.db.prepare('SELECT totp_enabled_at FROM users WHERE id = ?').get(caio).totp_enabled_at, null);

    assert.equal((await shop(`/admin/lojas/${owner}/duas-etapas`, { method: 'POST' })).status, 404, 'só quem administra');
    r = await t.req(`/admin/lojas/${owner}/duas-etapas`, { method: 'POST' });
    assert.equal(r.location, '/admin/lojas?ok=duas_etapas');
    assert.equal(t.db.prepare('SELECT totp_enabled_at FROM users WHERE id = ?').get(owner).totp_enabled_at, null);
  } finally { await t.close(); }
});

test('migração 8: um banco da versão 7 abre com tudo o que já existia igual', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig8-'));
  const file = path.join(dir, 'v7.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 7; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner);
    const store = old.prepare('SELECT id FROM stores').get().id;
    old.prepare("INSERT INTO users (name, shop_name, email, password_hash, owner_id, role) VALUES ('Beto', 'Mercadinho', 'beto@x.com', 'x', ?, 'comprador')").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id) VALUES (?, 'Antiga', ?)").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Santa Rita', '11999990000')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at, payment) VALUES (?, ?, 'tok', datetime('now'), '28 dias')").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    const o = old.prepare("INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents, sent_by) VALUES (?, ?, ?, 3000, 'Ana')").run(q, inv, s).lastInsertRowid;
    old.prepare("INSERT INTO order_lines (order_id, item_id, name, qty, unit, price_cents) VALUES (?, ?, 'Café', 2, 'pacote', 1500)").run(o, item);
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 2)").run(owner);
    old.prepare(`INSERT INTO price_history (account_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, store_id)
      VALUES (?, ?, 'Antiga', 'cafe|pacote', 'Café', 'pacote', 2, 'Santa Rita', 1500, 1, ?)`).run(owner, q, store);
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
    // As colunas novas começam vazias: nada muda de comportamento até alguém usar.
    assert.deepEqual(db.prepare('SELECT freight_cents, min_order_cents, free_freight_cents FROM invites').get(), { freight_cents: null, min_order_cents: null, free_freight_cents: null });
    assert.deepEqual(db.prepare('SELECT freight_cents, payment, approved_by FROM orders').get(), { freight_cents: 0, payment: '', approved_by: '' });
    assert.deepEqual(db.prepare('SELECT barcode, stock_qty, min_qty FROM products').get(), { barcode: '', stock_qty: null, min_qty: null });
    assert.deepEqual(db.prepare('SELECT approval_limit_cents, weekly_email, totp_enabled_at FROM users WHERE id = ?').get(owner), { approval_limit_cents: null, weekly_email: 1, totp_enabled_at: null });
    assert.equal(db.prepare('SELECT portal_token FROM suppliers').get().portal_token, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 0, 'pedidos antigos não geram contas sozinhos');
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('duas etapas: a nova senha por e-mail não entra sozinha, pede o código depois', async () => {
  const sent = [];
  const t = await startApp({ plansEnabled: false, mailTransport: async (m) => { sent.push(m); } });
  try {
    await signup(t.req);
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now'), totp_secret = 'x', totp_enabled_at = datetime('now')").run();
    const anon = t.browser();
    await anon('/esqueci-senha', { method: 'POST', form: { email: 'ana@exemplo.com' } });
    const mail = sent.find((m) => /nova senha/.test(m.subject));
    const link = mail.text.match(/https?:\/\/\S*\/nova-senha\/\S+/)[0].replace(/^https?:\/\/[^/]+/, '');
    const r = await anon(link, { method: 'POST', form: { password: 'nova-senha-1', password2: 'nova-senha-1' } });
    assert.equal(r.location, '/entrar?ok=senha');
    assert.equal((await anon('/cotacoes')).location, '/entrar');
    assert.match((await anon('/entrar?ok=senha')).text, /código do aplicativo autenticador/);
    const login = await anon('/entrar', { method: 'POST', form: { email: 'ana@exemplo.com', password: 'nova-senha-1' } });
    assert.match(login.text, /Código de verificação/);
  } finally { await t.close(); }
});
