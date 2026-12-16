'use strict';
// Nona rodada, pelo servidor de verdade: regras de compra, compras acima do menor preço, preço combinado, validade mínima,
// preço da concorrência, vendas do dia, fluxo de caixa, compras sobre vendas e documentos do fornecedor.
// No fim, a migração 15 num banco da versão anterior (14) e as telas novas num banco que veio da versão do servidor (14).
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
// 16/12/2026, quarta-feira, meio-dia em Brasília.
const NOW = '2026-12-16T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL').get().id;
const store = (t) => t.db.prepare('SELECT id FROM stores').get().id;
const productId = (t, name) => t.db.prepare('SELECT id FROM products WHERE name = ?').get(name).id;

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('regras de compra: mínimo de propostas e motivo fora do menor preço valem na hora de mandar o pedido', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    // Sem regra, nada muda: o formulário não pede motivo.
    let r = await t.req(`${a.qPath}/pedidos`);
    assert.doesNotMatch(r.text, /class="rulebox"/);
    assert.doesNotMatch(r.text, /name="motivo"/);

    r = await t.req('/regras-compra');
    assert.match(r.text, /<h1>Regras de compra<\/h1>/);
    r = await t.req('/regras-compra', { method: 'POST', form: { min_offers: '3', reason: 'on' } });
    assert.equal(r.location, '/regras-compra?ok=1');
    assert.deepEqual(t.db.prepare('SELECT min_offers, reason_above_lowest FROM users WHERE id = ?').get(owner(t)), { min_offers: 3, reason_above_lowest: 1 });
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'regras_compra'").get());

    // O café fica com Boa Vista (o mais barato); o arroz passa para Boa Vista também, R$ 1,00 acima do de Santa Rita.
    await t.req(`${a.qPath}/escolha`, { method: 'POST', form: { item_id: String(a.ids[1]), invite_id: String(boa.id) } });
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /class="rulebox"/);
    assert.match(r.text, /Esta cotação tem 2 propostas\.<\/b> A regra da loja pede pelo menos 3/);
    assert.match(r.text, /Você pode comprar assim mesmo, escrevendo o motivo/);
    assert.match(r.text, /1 item está acima do menor preço cotado<\/b> \(R\$\s20,00 a mais\)/);
    assert.match(r.text, /Arroz 5 kg a R\$\s24,00, contra R\$\s23,00 de Santa Rita/);
    assert.match(r.text, /name="motivo"/);

    // Sem motivo, o pedido não vai.
    r = await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}/pedidos?erro=motivo#pedido-${boa.id}`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c, 0);
    r = await t.req(`${a.qPath}/pedidos?erro=motivo`);
    assert.match(r.text, /Escreva o motivo da compra antes de mandar o pedido/);

    r = await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST', form: { motivo: 'Santa Rita só entrega semana que vem' } });
    assert.equal(r.location, `${a.qPath}/pedidos?ok=enviado#pedido-${boa.id}`);
    assert.equal(t.db.prepare('SELECT rule_note FROM orders WHERE invite_id = ?').get(boa.id).rule_note, 'Santa Rita só entrega semana que vem');
    assert.match(t.db.prepare("SELECT detail FROM activity WHERE action = 'compra_com_motivo'").get().detail, /Boa Vista: Santa Rita só entrega/);

    // Quem compra com limite de valor não manda pedido abaixo do mínimo de propostas.
    const b = await quoteWithAnswers(t, t.req, { title: 'Segunda', items: ITEMS, answers: ANSWERS() });
    const santa2 = inviteOf(t, b.quoteId, 'Santa Rita');
    t.db.prepare('UPDATE users SET approval_limit_cents = 1000000 WHERE id = ?').run(owner(t));
    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'comprador' });
    r = await rui(`${b.qPath}/pedidos`);
    assert.match(r.text, /Chame mais fornecedores ou peça a quem aprova compras/);
    assert.doesNotMatch(r.text, new RegExp(`pedidos/${santa2.id}/enviar`), 'o botão de mandar some para quem compra');
    r = await rui(`${b.qPath}/pedidos/${santa2.id}/enviar`, { method: 'POST', form: { motivo: 'urgente' } });
    assert.equal(r.location, `${b.qPath}/pedidos?erro=propostas#pedido-${santa2.id}`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c, 1);

    // Só o dono muda as regras.
    r = await rui('/regras-compra', { method: 'POST', form: { min_offers: '0' } });
    assert.equal(r.status, 403);
    // Desligando as regras, o pedido vai sem motivo.
    r = await t.req('/regras-compra', { method: 'POST', form: { min_offers: '0' } });
    assert.deepEqual(t.db.prepare('SELECT min_offers, reason_above_lowest FROM users WHERE id = ?').get(owner(t)), { min_offers: null, reason_above_lowest: 0 });
    r = await rui(`${b.qPath}/pedidos/${santa2.id}/enviar`, { method: 'POST' });
    assert.equal(r.location, `${b.qPath}/pedidos?ok=enviado#pedido-${santa2.id}`);
    assert.equal(t.db.prepare('SELECT rule_note FROM orders WHERE invite_id = ?').get(santa2.id).rule_note, '');

    // O relatório mostra o arroz pago acima do menor preço, com o motivo.
    r = await t.req('/acima-do-menor');
    assert.match(r.text, /<h1>Compras acima do menor preço<\/h1>/);
    assert.match(r.text, /Boa Vista/);
    assert.match(r.text, /Santa Rita só entrega semana que vem/);
    assert.match(r.text, /R\$\s20,00/);
    r = await t.req('/acima-do-menor?meses=12');
    assert.equal(r.status, 200);
  } finally { await t.close(); }
});

test('preço combinado: salva, avisa na comparação quem cotou acima e entra no pedido direto', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const cafe = productId(t, 'Café 500 g');
    let r = await t.req('/acordos', { method: 'POST', form: { supplier_id: String(santa.supplier_id), product_id: String(cafe), price: '14,00', valid_until: '2026-12-01' } });
    assert.equal(r.location, '/acordos?erro=1', 'data no passado não vale');
    r = await t.req('/acordos', { method: 'POST', form: { supplier_id: String(santa.supplier_id), product_id: String(cafe), price: '0' } });
    assert.equal(r.location, '/acordos?erro=1');
    r = await t.req('/acordos', { method: 'POST', form: { supplier_id: String(santa.supplier_id), product_id: String(cafe), price: '14,00', valid_until: '2027-03-31', note: 'tabela de dezembro' } });
    assert.equal(r.location, '/acordos?ok=salvo');
    r = await t.req('/acordos', { method: 'POST', form: { supplier_id: String(santa.supplier_id), product_id: String(cafe), price: '14,10', valid_until: '2027-03-31' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM price_agreements').get().c, 1, 'combinar de novo troca o preço');
    assert.equal(t.db.prepare('SELECT price_cents FROM price_agreements').get().price_cents, 1410);
    r = await t.req('/acordos');
    assert.match(r.text, /Santa Rita/);
    assert.match(r.text, /Café 500 g/);

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /id="preco-combinado"/);
    assert.match(r.text, /Santa Rita cotou acima do combinado/);
    assert.match(r.text, /Copiar cobrança para Santa Rita/);
    assert.match(r.text, /este item veio acima do preço que combinamos/);

    r = await t.req(`/pedido-direto?f=${santa.supplier_id}`);
    assert.match(r.text, /preço combinado com Santa Rita: R\$\s14,10/);
    assert.match(r.text, new RegExp(`name="l\\[p${cafe}\\]\\[preco\\]" inputmode="decimal" maxlength="12" value="14,10"`));

    const id = t.db.prepare('SELECT id FROM price_agreements').get().id;
    r = await t.req(`/acordos/${id}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/acordos?ok=apagado');
    r = await t.req(`${a.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /id="preco-combinado"/);
  } finally { await t.close(); }
});

test('validade mínima: o fornecedor vê o pedido no link e o pedido avisa o lote que chegou com validade curta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const cafe = productId(t, 'Café 500 g');
    let r = await t.req('/produtos/validade-minima');
    assert.match(r.text, /<h1>Validade mínima no recebimento<\/h1>/);
    r = await t.req('/produtos/validade-minima', { method: 'POST', form: { [`dias[p${cafe}]`]: '60', [`dias[p${productId(t, 'Arroz 5 kg')}]`]: 'abc' } });
    assert.equal(r.location, '/produtos/validade-minima?ok=1&n=1');
    assert.equal(t.db.prepare('SELECT min_shelf_days FROM products WHERE id = ?').get(cafe).min_shelf_days, 60);

    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    r = await t.req(`/c/${santa.token}`, { auth: false });
    assert.match(r.text, /Validade mínima na entrega: 60 dias/);

    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT id FROM orders WHERE invite_id = ?').get(boa.id).id;
    t.db.prepare(`INSERT INTO product_lots (account_id, store_id, item_key, name, unit, qty, expires_on, order_id, created_at)
      VALUES (?, ?, (SELECT item_key FROM products WHERE id = ?), 'Café 500 g', 'pacote', 24, '2027-01-10', ?, '2026-12-16 15:00:00')`).run(owner(t), store(t), cafe, order);
    r = await t.req(`${a.qPath}/pedidos`);
    assert.match(r.text, /1 lote chegou com validade menor que a pedida/);
    assert.match(r.text, /Café 500 g vence em 10\/01\/2027 \(25 dias; o mínimo é 60\)/);
    assert.match(r.text, /Copiar aviso da validade/);
  } finally { await t.close(); }
});

test('preço da concorrência: anota, compara com o preço de venda e só quem anotou ou aprova apaga', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const cafe = productId(t, 'Café 500 g');
    t.db.prepare('UPDATE products SET sale_cents = 1800 WHERE id = ?').run(cafe);
    let r = await t.req('/concorrencia', { method: 'POST', form: { product_id: String(cafe), competitor: 'Atacadão', price: '15,00', day: '2026-12-20' } });
    assert.equal(r.location, '/concorrencia?erro=1', 'dia no futuro não vale');
    r = await t.req('/concorrencia', { method: 'POST', form: { product_id: String(cafe), competitor: 'Atacadão', price: '15,00', day: '2026-12-15' } });
    assert.equal(r.location, '/concorrencia?ok=salvo');
    r = await t.req('/concorrencia');
    assert.match(r.text, /<h1>Preço da concorrência<\/h1>/);
    assert.match(r.text, /Atacadão/);
    assert.match(r.text, /20%/);

    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'comprador' });
    const id = t.db.prepare('SELECT id FROM competitor_prices').get().id;
    r = await rui(`/concorrencia/${id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`/concorrencia/${id}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/concorrencia?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM competitor_prices').get().c, 0);
  } finally { await t.close(); }
});

test('vendas do dia, fluxo de caixa e compras sobre vendas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/vendas', { method: 'POST', form: { day: '2026-12-17', amount: '100,00' } });
    assert.equal(r.location, '/vendas?erro=1', 'dia no futuro não vale');
    for (let d = 2; d <= 15; d++) {
      r = await t.req('/vendas', { method: 'POST', form: { day: `2026-12-${String(d).padStart(2, '0')}`, amount: '1.000,00' } });
      assert.equal(r.location, '/vendas?ok=salvo');
    }
    await t.req('/vendas', { method: 'POST', form: { day: '2026-12-15', amount: '2.000,00', note: 'feriado na cidade' } });
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM daily_sales WHERE day = '2026-12-15'").get().c, 1, 'anotar o mesmo dia troca o valor');
    r = await t.req('/vendas');
    assert.match(r.text, /<h1>Vendas do dia<\/h1>/);
    assert.match(r.text, /feriado na cidade/);

    // Média de 14 dias: (13 x 1.000 + 2.000) / 14 = R$ 1.071,43 por dia.
    t.db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-18', 2000000)").run(owner(t), store(t));
    r = await t.req('/fluxo-caixa');
    assert.match(r.text, /<h1>Fluxo de caixa<\/h1>/);
    assert.match(r.text, /R\$\s1\.071,43/);
    assert.match(r.text, /O caixa fica negativo na semana de/);
    r = await t.req('/fluxo-caixa/saldo', { method: 'POST', form: { balance: '30.000,00' } });
    assert.equal(r.location, '/fluxo-caixa?ok=1');
    assert.equal(t.db.prepare('SELECT cash_balance_cents FROM users WHERE id = ?').get(owner(t)).cash_balance_cents, 3000000);
    r = await t.req('/fluxo-caixa');
    assert.doesNotMatch(r.text, /O caixa fica negativo/);
    r = await t.req('/fluxo-caixa/saldo', { method: 'POST', form: { balance: 'muito' } });
    assert.equal(r.location, '/fluxo-caixa?erro=1');
    r = await t.req('/fluxo-caixa/saldo', { method: 'POST', form: { balance: '' } });
    assert.equal(t.db.prepare('SELECT cash_balance_cents FROM users WHERE id = ?').get(owner(t)).cash_balance_cents, null);

    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'comprador' });
    r = await rui('/fluxo-caixa/saldo', { method: 'POST', form: { balance: '1,00' } });
    assert.equal(r.status, 403);
    const id = t.db.prepare("SELECT id FROM daily_sales WHERE day = '2026-12-02'").get().id;
    r = await rui(`/vendas/${id}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403, 'quem compra não apaga o que o dono anotou');
    r = await t.req(`/vendas/${id}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/vendas?ok=apagado');

    r = await t.req('/compras-vendas');
    assert.match(r.text, /<h1>Compras sobre vendas<\/h1>/);
    assert.match(r.text, /dezembro/i);
    r = await t.req('/compras-vendas?meses=12');
    assert.equal(r.status, 200);
  } finally { await t.close(); }
});

test('documentos do fornecedor: anota na ficha, lista vencidos e vencendo, e aparece em Hoje', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = t.db.prepare('SELECT id FROM suppliers').get().id;
    let r = await t.req(`/fornecedores/${sid}/documentos`, { method: 'POST', form: { name: '', valid_until: '' } });
    assert.equal(r.location, `/fornecedores/${sid}?erro=documento#documentos`);
    r = await t.req(`/fornecedores/${sid}/documentos`, { method: 'POST', form: { name: 'Licença sanitária', valid_until: '2026-12-30' } });
    assert.equal(r.location, `/fornecedores/${sid}#documentos`);
    await t.req(`/fornecedores/${sid}/documentos`, { method: 'POST', form: { name: 'Alvará', valid_until: '2026-11-30' } });
    await t.req(`/fornecedores/${sid}/documentos`, { method: 'POST', form: { name: 'Contrato', valid_until: '' } });
    r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /id="documentos"/);
    assert.match(r.text, /Licença sanitária/);
    assert.match(r.text, /vence logo · 30\/12\/2026/);
    r = await t.req('/documentos-fornecedores');
    assert.match(r.text, /<h1>Documentos dos fornecedores<\/h1>/);
    assert.match(r.text, /Alvará/);
    r = await t.req('/hoje');
    assert.match(r.text, /Documentos de fornecedores vencidos ou vencendo em 30 dias/);
    const id = t.db.prepare("SELECT id FROM supplier_docs WHERE name = 'Alvará'").get().id;
    r = await t.req(`/documentos/${id}/apagar`, { method: 'POST' });
    assert.equal(r.location, `/fornecedores/${sid}#documentos`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_docs').get().c, 2);
  } finally { await t.close(); }
});

test('telas novas aparecem nos menus e entram no arquivo de dados da conta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/conta');
    for (const p of ['/regras-compra', '/acima-do-menor', '/acordos', '/concorrencia', '/vendas', '/fluxo-caixa', '/compras-vendas', '/produtos/validade-minima', '/documentos-fornecedores']) {
      assert.match(r.text, new RegExp(`href="${p.replace(/\//g, '\\/')}"`), p);
    }
    r = await t.req('/contas');
    assert.match(r.text, /href="\/fluxo-caixa"/);
    r = await t.req('/produtos');
    assert.match(r.text, /href="\/produtos\/validade-minima"/);
    r = await t.req('/fornecedores');
    assert.match(r.text, /href="\/acordos"/);
    r = await t.req('/relatorios');
    assert.match(r.text, /href="\/acima-do-menor"/);

    await t.req('/regras-compra', { method: 'POST', form: { min_offers: '2' } });
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = t.db.prepare('SELECT id FROM suppliers').get().id;
    await t.req(`/fornecedores/${sid}/documentos`, { method: 'POST', form: { name: 'Alvará', valid_until: '2027-05-01' } });
    await t.req('/vendas', { method: 'POST', form: { day: '2026-12-15', amount: '500,00' } });
    r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.deepEqual(data.regras_de_compra, { minimo_de_propostas: 2, motivo_fora_do_menor_preco: false });
    assert.equal(data.documentos_de_fornecedores[0].name, 'Alvará');
    assert.equal(data.vendas_do_dia[0].amount_cents, 50000);
    assert.deepEqual(data.precos_combinados, []);
    assert.deepEqual(data.precos_da_concorrencia, []);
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

test('migração 15: um banco da versão 14 passa para a 15 sem perder nada, e o que chegou começa vazio e desligado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig15-'));
  const file = path.join(dir, 'v14.db');
  try {
    const old = buildAt(file, 14);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 24)").run(acc);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'Aberta', ?, 'aberta')").run(acc, st).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(acc).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents) VALUES (?, ?, ?, 3000)').run(q, inv, s);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 15);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.deepEqual(db.prepare('SELECT min_offers, reason_above_lowest, cash_balance_cents, cash_balance_on FROM users').get(),
      { min_offers: null, reason_above_lowest: 0, cash_balance_cents: null, cash_balance_on: null }, 'as regras começam desligadas');
    assert.equal(db.prepare('SELECT rule_note FROM orders').get().rule_note, '');
    assert.equal(db.prepare('SELECT min_shelf_days FROM products').get().min_shelf_days, null);
    for (const n of ['price_agreements', 'competitor_prices', 'daily_sales', 'supplier_docs']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (14) funciona nas telas da nona rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig15b-'));
  const file = path.join(dir, 'v14.db');
  try {
    buildAt(file, 14).close();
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
      let r = await go('/vendas', { day: '2026-12-15', amount: '800,00' });
      assert.equal(r.location, '/vendas?ok=salvo');
      r = await go(`/fornecedores/${sid}/documentos`, { name: 'Alvará', valid_until: '2027-01-01' });
      assert.equal(r.location, `/fornecedores/${sid}#documentos`);
      for (const p of ['/regras-compra', '/acima-do-menor', '/acordos', '/concorrencia', '/vendas', '/fluxo-caixa', '/compras-vendas',
        '/produtos/validade-minima', '/documentos-fornecedores', `/fornecedores/${sid}`, '/hoje', '/contas', '/pedido-direto', `/pedido-direto?f=${sid}`]) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
