'use strict';
// Décima nona rodada, pelo servidor de verdade: conciliação das maquininhas, fotos e comprovantes, avisos no celular,
// catálogo para clientes, lote e recall, reciclagem, cheques recebidos, resultado do mês, conexão com o sistema da loja (API)
// e menu sob medida com primeiros passos. No fim, a migração 26 num banco da versão 25 e as telas novas nesse banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { b64u, decryptPush } = require('../src/core/hub');

const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 20/12/2026, domingo, meio-dia em Brasília.
const NOW = '2026-12-20T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id').get().id;
const storeOf = (t) => t.db.prepare('SELECT id FROM stores WHERE account_id = ? ORDER BY id').get(owner(t)).id;
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);
const count = (t, table) => t.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
const start = (extra = {}) => startApp({ plansEnabled: false, now: clockAt(NOW), ...extra });
const product = (t, name, unit = 'kg', sale = null, barcode = '') => t.db.prepare('INSERT INTO products (account_id, item_key, name, unit, qty, sale_cents, barcode) VALUES (?, ?, ?, ?, 1, ?, ?)')
  .run(owner(t), `${name.toLowerCase()}|${unit}`, name, unit, sale, barcode).lastInsertRowid;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c90000000049454e44ae426082', 'hex');
async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}
const tick = () => new Promise((r) => setTimeout(r, 30));

test('conciliação: anota vendas no cartão, calcula quanto e quando cai, marca o que caiu e mostra o atrasado', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/conciliacao');
    assert.equal(r.status, 200);
    assert.match(r.text, /Cadastre as maquininhas/);
    const m = t.db.prepare("INSERT INTO card_machines (account_id, name, debit_pct, credit_pct, installment_pct, pix_pct, credit_days) VALUES (?, 'Stone', 1.5, 3, 4, 0.5, 30)")
      .run(owner(t)).lastInsertRowid;
    for (const form of [{ machine_id: m, kind: 'debito', gross: '0' }, { machine_id: 999, kind: 'debito', gross: '10' }, { machine_id: m, kind: 'parcelado', gross: '10', installments: '1' },
      { machine_id: m, kind: 'debito', gross: '10', sold_on: '2026-12-21' }]) {
      r = await t.req('/conciliacao', { method: 'POST', form });
      assert.equal(r.location, '/conciliacao?erro=venda', JSON.stringify(form));
    }
    r = await t.req('/conciliacao', { method: 'POST', form: { machine_id: m, kind: 'debito', gross: '1.000,00', sold_on: '2026-12-10' } });
    assert.equal(r.location, '/conciliacao?ok=salvo&mes=2026-12');
    await t.req('/conciliacao', { method: 'POST', form: { machine_id: m, kind: 'credito', gross: '200,00', sold_on: '2026-12-15' } });
    await t.req('/conciliacao', { method: 'POST', form: { machine_id: m, kind: 'parcelado', gross: '300,00', installments: '3', sold_on: '2026-11-25' } });
    const debit = t.db.prepare("SELECT * FROM card_sales WHERE kind = 'debito'").get();
    assert.equal(debit.net_cents, 98500); assert.equal(debit.last_on, '2026-12-11'); assert.equal(debit.days, 1, 'débito sem prazo anotado: 1 dia');
    assert.equal(t.db.prepare("SELECT last_on FROM card_sales WHERE kind = 'parcelado'").get().last_on, '2027-02-23');
    r = await t.req('/conciliacao');
    assert.match(r.text, /Não caiu/, 'débito do dia 10 devia ter caído no dia 11');
    assert.match(r.text, /De meses anteriores, ainda sem cair/);
    assert.match(r.text, /R\$ 985,00/);
    assert.match((await t.req('/hoje')).text, /Vendas no cartão que não caíram no dia/);
    // Caiu com R$ 5 a menos: diferença.
    r = await t.req(`/conciliacao/${debit.id}/caiu`, { method: 'POST', form: { received: '980,00', received_on: '2026-12-11' } });
    assert.equal(r.location, '/conciliacao?ok=caiu&mes=2026-12');
    r = await t.req('/conciliacao');
    assert.match(r.text, /Caiu com diferença/);
    assert.match(r.text, /-R\$ 5,00|R\$ -5,00|−R\$ 5,00/);
    await t.req(`/conciliacao/${debit.id}/desfazer`, { method: 'POST', form: {} });
    r = await t.req(`/conciliacao/${debit.id}/caiu`, { method: 'POST', form: { received: '', received_on: '2026-12-11' } });
    assert.equal(t.db.prepare('SELECT received_cents FROM card_sales WHERE id = ?').get(debit.id).received_cents, 98500, 'em branco: o valor esperado');
    assert.equal((await t.req(`/conciliacao/${debit.id}/caiu`, { method: 'POST', form: { received_on: '2026-12-01' } })).location, '/conciliacao?erro=caiu');
    // Prazos: mudar não muda o que já foi lançado.
    r = await t.req('/conciliacao/prazos', { method: 'POST', form: { [`debit_days[m${m}]`]: '2', [`credit_days[m${m}]`]: '15', [`pix_days[m${m}]`]: '' } });
    assert.equal(r.location, '/conciliacao?ok=prazos');
    assert.deepEqual({ ...t.db.prepare('SELECT debit_days, credit_days, pix_days FROM card_machines WHERE id = ?').get(m) }, { debit_days: 2, credit_days: 15, pix_days: null });
    assert.equal(t.db.prepare('SELECT last_on FROM card_sales WHERE id = ?').get(debit.id).last_on, '2026-12-11');
    assert.equal((await t.req('/conciliacao/prazos', { method: 'POST', form: { [`debit_days[m${m}]`]: 'x' } })).location, '/conciliacao?erro=prazos');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Vendas no cartão que não caíram no dia/, 'depois que caiu, Hoje não avisa mais');
    r = await t.req(`/conciliacao/${debit.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'card_sales'), 2);
    assert.ok(did(t, 'cartao_venda') && did(t, 'cartao_caiu') && did(t, 'cartao_apagada'));
    // Quem só lê não lança; quem compra não apaga.
    const buyer = await teamMember(t, { name: 'Bruno', email: 'bruno@x.com', role: 'comprador' });
    const sid = t.db.prepare('SELECT id FROM card_sales LIMIT 1').get().id;
    assert.equal((await buyer(`/conciliacao/${sid}/apagar`, { method: 'POST', form: {} })).status, 403);
  } finally { await t.close(); }
});

test('fotos: guarda foto e PDF ligados a uma conta, confere o tipo, mostra e apaga', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const st = storeOf(t);
    const pay = t.db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents) VALUES (?, ?, 'Enel', 'Luz', '2026-12-15', 30000)")
      .run(owner(t), st).lastInsertRowid;
    let r = await t.req('/fotos');
    assert.equal(r.status, 200);
    assert.match(r.text, /Enel · Luz/);
    const photo = `data:image/png;base64,${PNG.toString('base64')}`;
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'conta', ref_conta: '', photo } });
    assert.equal(r.location, '/fotos?erro=item');
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'conta', ref_conta: '99999', photo } });
    assert.equal(r.location, '/fotos?erro=item', 'conta que não é da loja');
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'conta', ref_conta: String(pay), photo: `data:image/svg+xml;base64,${Buffer.from('<svg onload="x"></svg>xxxxxxx').toString('base64')}` } });
    assert.equal(r.location, '/fotos?erro=tipo');
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'conta', ref_conta: String(pay), photo: '' } });
    assert.equal(r.location, '/fotos?erro=vazio');
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'conta', ref_conta: String(pay), photo, caption: 'Comprovante do Pix' } });
    assert.equal(r.location, `/fotos?ok=salvo&tipo=conta&ref=${pay}`);
    r = await t.req('/fotos', { method: 'POST', form: { kind: 'outro', photo: `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')}` } });
    assert.equal(r.location, '/fotos?ok=salvo&tipo=outro');
    r = await t.req(`/fotos?tipo=conta&ref=${pay}`);
    assert.match(r.text, /Comprovante do Pix/);
    assert.doesNotMatch(r.text, />PDF</);
    const id = t.db.prepare("SELECT id FROM attachments WHERE kind = 'conta'").get().id;
    const res = await fetch(`${t.base}/fotos/${id}/arquivo`, { redirect: 'manual' });
    assert.equal(res.status, 302, 'sem login, não vê');
    const b = t.browser();
    await signup(b, 'outra@x.com', 'Outra loja');
    assert.equal((await b(`/fotos/${id}/arquivo`)).status, 404, 'outra conta não vê');
    r = await t.req(`/fotos/${id}/arquivo`);
    assert.equal(r.status, 200);
    r = await t.req(`/fotos/${id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/fotos?ok=apagado');
    assert.equal(count(t, 'attachments'), 1);
    assert.ok(did(t, 'foto_guardada') && did(t, 'foto_apagada'));
  } finally { await t.close(); }
});

test('avisos no celular: liga no aparelho, manda teste cifrado, avisa resposta de fornecedor e contas do dia, e tira aparelho que sumiu', async () => {
  const calls = [];
  let reply = 201;
  const t = await start({ pushTransport: async (req) => { calls.push(req); return { status: reply }; } });
  try {
    await signup(t.req);
    let r = await t.req('/conta/celular');
    assert.equal(r.status, 200);
    const pub = /data-push="([^"]+)"/.exec(r.text)[1];
    assert.equal(Buffer.from(pub, 'base64url').length, 65);
    assert.match((await t.db.prepare("SELECT value FROM settings WHERE key = 'push_vapid'").get()).value, /^v1\./, 'chave privada guardada cifrada');
    const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
    const auth = b64u(crypto.randomBytes(16));
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/aparelho-1', keys: { p256dh: b64u(ua.getPublicKey()), auth } };
    r = await t.req('/conta/celular/assinar', { method: 'POST', json: { ...sub, endpoint: 'https://evil.example.com/x' } });
    assert.equal(r.status, 400);
    r = await t.req('/conta/celular/assinar', { method: 'POST', json: sub });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.text), { ok: true });
    assert.equal(count(t, 'push_subscriptions'), 1);
    r = await t.req('/conta/celular/assinar', { method: 'POST', json: sub, headers: { origin: 'https://evil.example.com' } });
    assert.equal(r.status, 403, 'de outro site não entra');
    r = await t.req('/conta/celular/testar', { method: 'POST', form: {} });
    assert.equal(r.location, '/conta/celular?ok=teste');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].endpoint, sub.endpoint);
    assert.equal(calls[0].headers['Content-Encoding'], 'aes128gcm');
    assert.match(calls[0].headers.Authorization, /^vapid t=.+, k=/);
    assert.deepEqual(JSON.parse(decryptPush(calls[0].body, ua, auth)), { title: 'Cota Fácil', body: 'Os avisos estão funcionando neste aparelho.', url: '/conta/celular' });
    // Fornecedor responde: aviso de resposta.
    await quoteWithAnswers(t, t.req, { title: 'Hortifrúti da semana', items: [['Tomate', '10', 'kg']], answers: [{ supplier: 'Ceasa do Zé', prices: ['5,00'] }] });
    await tick();
    const last = JSON.parse(decryptPush(calls[calls.length - 1].body, ua, auth));
    assert.equal(last.title, 'Resposta de fornecedor');
    assert.match(last.body, /Ceasa do Zé respondeu a cotação “Hortifrúti da semana”/);
    assert.match(last.url, /^\/cotacoes\/\d+\/comparacao$/);
    // Contas do dia: uma vez por dia.
    t.db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Enel', '2026-12-21', 30000)").run(owner(t), storeOf(t));
    const before = calls.length;
    await t.app.sendBillAlerts();
    assert.equal(calls.length, before + 1);
    assert.match(JSON.parse(decryptPush(calls[calls.length - 1].body, ua, auth)).body, /1 conta atrasada ou vencendo em até 2 dias: R\$\s300,00/);
    await t.app.sendBillAlerts();
    assert.equal(calls.length, before + 1, 'não repete no mesmo dia');
    // Sem querer o aviso de contas: não manda.
    r = await t.req('/conta/celular/tipos', { method: 'POST', form: [['kinds', 'resposta']] });
    assert.equal(t.db.prepare('SELECT kinds FROM push_subscriptions').get().kinds, 'resposta');
    // O serviço diz que o aparelho sumiu: tira.
    reply = 410;
    await t.req('/conta/celular/testar', { method: 'POST', form: {} });
    assert.equal(count(t, 'push_subscriptions'), 0);
    assert.ok(did(t, 'celular_ligado'));
  } finally { await t.close(); }
});

test('catálogo: escolhe produtos, liga, o cliente pede pelo link e o pedido cai em Encomendas, com limite de pedidos seguidos', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const pao = product(t, 'Pão francês', 'kg', 1690);
    const bolo = product(t, 'Bolo de fubá', 'unidade', null);
    product(t, 'Produto escondido', 'unidade', 500);
    let r = await t.req('/catalogo');
    assert.equal(r.status, 200);
    assert.equal((await t.req('/catalogo', { method: 'POST', form: { title: 'Padaria', whatsapp: '123' } })).location, '/catalogo?erro=whats');
    r = await t.req('/catalogo', { method: 'POST', form: { title: 'Padaria Pão Quente', whatsapp: '(62) 99999-0000', note: 'Entregamos no bairro', take_orders: 'on' } });
    assert.equal(r.location, '/catalogo?ok=salvo');
    const c = t.db.prepare('SELECT * FROM catalogs').get();
    assert.equal(c.enabled, 0);
    const pub = t.browser();
    assert.equal((await pub(`/v/${c.token}`)).status, 404, 'desligado: fora do ar');
    await t.req('/catalogo', { method: 'POST', form: { title: 'Padaria Pão Quente', whatsapp: '(62) 99999-0000', take_orders: 'on', enabled: 'on' } });
    r = await t.req('/catalogo/produtos', { method: 'POST', form: [['product_id', String(pao)], ['product_id', String(bolo)], ['product_id', '99999']] });
    assert.equal(r.location, '/catalogo?ok=produtos');
    assert.equal(count(t, 'catalog_items'), 2);
    r = await pub(`/v/${c.token}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Padaria Pão Quente/);
    assert.match(r.text, /Pão francês/);
    assert.match(r.text, /consulte/);
    assert.doesNotMatch(r.text, /Produto escondido/);
    r = await pub(`/v/${c.token}/pedido`, { method: 'POST', form: [['customer', ''], [`qtd[p${pao}]`, '1']] });
    assert.equal(r.status, 400);
    assert.match(r.text, /Escreva seu nome/);
    r = await pub(`/v/${c.token}/pedido`, { method: 'POST', form: [['customer', 'Maria'], ['phone', '62 98888-7777'], [`qtd[p${pao}]`, '1,5'], [`qtd[p${bolo}]`, '1'], ['note', 'Bem assado']] });
    assert.equal(r.status, 200);
    assert.match(r.text, /Pedido nº 1 anotado/);
    assert.match(r.text, /R\$ 25,35/);
    assert.match(r.text, /href="https:\/\/wa\.me\/5562999990000\?text=/);
    const lines = t.db.prepare('SELECT * FROM customer_orders ORDER BY id').all();
    assert.deepEqual(lines.map((l) => [l.customer, l.name, l.qty, l.price_cents]), [['Maria', 'Pão francês', 1.5, 1690], ['Maria', 'Bolo de fubá', 1, null]]);
    assert.match(lines[0].note, /^Pedido nº 1 pelo catálogo\. Bem assado/);
    await pub(`/v/${c.token}/pedido`, { method: 'POST', form: [['customer', 'João'], [`qtd[p${pao}]`, '2']] });
    r = await pub(`/v/${c.token}/pedido`, { method: 'POST', form: [['customer', 'Pedro'], [`qtd[p${pao}]`, '2']] });
    assert.equal(r.status, 429, 'mais de 3 pedidos no mesmo minuto pelo mesmo aparelho');
    r = await t.req('/catalogo');
    assert.match(r.text, /Pedidos recebidos pelo catálogo/);
    assert.match(r.text, /Maria/);
    r = await t.req('/encomendas');
    assert.match(r.text, /Bolo de fubá/);
    // Link novo: o antigo para.
    await t.req('/catalogo/novo-link', { method: 'POST', form: {} });
    assert.equal((await pub(`/v/${c.token}`)).status, 404);
    assert.ok(did(t, 'catalogo_pedido'));
  } finally { await t.close(); }
});

test('lote e recall: anota o lote na validade, acha o lote do recall, anota providência, cria tarefa e encerra', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const leite = product(t, 'Leite UHT integral', 'caixa');
    const outro = product(t, 'Leite UHT desnatado', 'caixa');
    let r = await t.req('/validades', { method: 'POST', form: { product_id: String(leite), qty: '24', expires_on: '2027-02-10', lot_code: 'L-230 45' } });
    assert.equal(r.location, '/validades?ok=1');
    await t.req('/validades', { method: 'POST', form: { product_id: String(outro), qty: '12', expires_on: '2027-02-10', lot_code: 'L23045' } });
    await t.req('/validades', { method: 'POST', form: { product_id: String(leite), qty: '6', expires_on: '2027-03-01' } });
    r = await t.req('/validades');
    assert.match(r.text, /lote L-230 45/);
    // Anotar o lote depois.
    const noCode = t.db.prepare("SELECT id FROM product_lots WHERE lot_code = ''").get().id;
    r = await t.req(`/recall/lotes/${noCode}`, { method: 'POST', form: { lot_code: 'L555', back: 'validades' } });
    assert.equal(r.location, '/validades');
    assert.equal(t.db.prepare('SELECT lot_code FROM product_lots WHERE id = ?').get(noCode).lot_code, 'L555');
    assert.equal((await t.req('/recall', { method: 'POST', form: { lot_code: '--', product_id: String(leite) } })).location, '/recall?erro=1');
    r = await t.req('/recall', { method: 'POST', form: { product_id: String(leite), lot_code: 'l23045', source: 'anvisa', reason: 'Contaminação' } });
    const rid = t.db.prepare('SELECT id FROM recalls').get().id;
    assert.equal(r.location, `/recall/${rid}?ok=salvo`);
    r = await t.req(`/recall/${rid}`);
    assert.match(r.text, /A loja recebeu este lote/);
    assert.match(r.text, /1 recebimento bate/, 'só o leite integral: o desnatado tem o mesmo lote, mas é outro produto');
    assert.match(r.text, /24 caixa/);
    const lot = t.db.prepare("SELECT id FROM product_lots WHERE lot_code = 'L-230 45'").get().id;
    r = await t.req(`/recall/${rid}/acoes`, { method: 'POST', form: { lot_id: String(lot), action: 'retirado', qty: '20', note: 'Separado no depósito' } });
    assert.equal(r.location, `/recall/${rid}?ok=acao`);
    assert.equal((await t.req(`/recall/${rid}/acoes`, { method: 'POST', form: { lot_id: '99999', action: 'retirado' } })).location, `/recall/${rid}?erro=acao`);
    r = await t.req(`/recall/${rid}/tarefa`, { method: 'POST', form: {} });
    assert.match(t.db.prepare('SELECT title FROM team_tasks').get().title, /^Recall: tirar da venda o lote l23045 de Leite UHT integral/);
    r = await t.req(`/recall/${rid}`);
    assert.match(r.text, /Retirado da venda, 20 · Separado no depósito/);
    r = await t.req('/hoje');
    assert.match(r.text, /Recalls em aberto/);
    await t.req(`/recall/${rid}/encerrar`, { method: 'POST', form: {} });
    assert.ok(t.db.prepare('SELECT closed_at FROM recalls').get().closed_at);
    r = await t.req('/recall');
    assert.match(r.text, /encerrado/);
    // Sem produto no recall: acha pelos dois.
    await t.req('/recall', { method: 'POST', form: { lot_code: 'L23045' } });
    const r2 = t.db.prepare('SELECT id FROM recalls ORDER BY id DESC').get().id;
    assert.match((await t.req(`/recall/${r2}`)).text, /2 recebimentos batem/);
    assert.ok(did(t, 'recall') && did(t, 'recall_acao') && did(t, 'recall_tarefa') && did(t, 'recall_encerrado'));
  } finally { await t.close(); }
});

test('lote no recebimento: o lote anotado com a validade do pedido entregue aparece no recall', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const { qPath, quoteId } = await quoteWithAnswers(t, t.req, { title: 'Laticínios', items: [['Iogurte', '10', 'unidade']], answers: [{ supplier: 'Laticínios Serra', prices: ['3,00'] }] });
    const inv = t.db.prepare('SELECT id FROM invites WHERE quote_id = ?').get(quoteId).id;
    await t.req(`${qPath}/escolha`, { method: 'POST', form: { [`pick[i${t.db.prepare('SELECT id FROM items WHERE quote_id = ?').get(quoteId).id}]`]: String(inv) } });
    let r = await t.req(`${qPath}/pedidos/${inv}/enviar`, { method: 'POST', form: {} });
    const order = t.db.prepare('SELECT * FROM orders WHERE quote_id = ?').get(quoteId);
    assert.ok(order, 'o pedido foi enviado');
    await t.req(`${qPath}/pedidos/${order.id}/entregue`, { method: 'POST', form: {} });
    const line = t.db.prepare('SELECT id FROM order_lines WHERE order_id = ?').get(order.id).id;
    r = await t.req(`${qPath}/pedidos/${order.id}/validades`, { method: 'POST', form: { [`validade[l${line}]`]: '2027-01-05', [`lote[l${line}]`]: 'IOG-77' } });
    assert.equal(t.db.prepare('SELECT lot_code FROM product_lots WHERE order_id = ?').get(order.id).lot_code, 'IOG-77');
    await t.req('/recall', { method: 'POST', form: { lot_code: 'iog77', product_name: 'iogurte' } });
    r = await t.req(`/recall/${t.db.prepare('SELECT id FROM recalls').get().id}`);
    assert.match(r.text, /de Laticínios Serra/);
  } finally { await t.close(); }
});

test('reciclagem: anota venda por kg ou pelo total, soma por material e entra no resultado do mês', async () => {
  const t = await start();
  try {
    await signup(t.req);
    for (const form of [{ material: 'x', qty: '1' }, { material: 'papelao', qty: '0' }, { material: 'papelao', qty: '10', unit_price: 'abc' }, { material: 'papelao', qty: '10', sold_on: '2026-12-21' }]) {
      assert.equal((await t.req('/reciclagem', { method: 'POST', form })).location, '/reciclagem?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/reciclagem', { method: 'POST', form: { material: 'papelao', qty: '120', unit_price: '0,45', buyer: 'Cooperativa Recicla Bem' } });
    assert.equal(r.location, '/reciclagem?ok=salvo&mes=2026-12');
    await t.req('/reciclagem', { method: 'POST', form: { material: 'oleo', qty: '20', document: 'Certificado 99' } });
    await t.req('/reciclagem', { method: 'POST', form: { material: 'metal', qty: '5', total: '30,00', sold_on: '2026-12-02' } });
    r = await t.req('/reciclagem');
    assert.match(r.text, /R\$ 84,00/);
    assert.match(r.text, /120 kg/);
    assert.match(r.text, /20 L de Óleo de cozinha usado/);
    assert.match(r.text, /Certificado 99/);
    const id = t.db.prepare("SELECT id FROM recycling WHERE material = 'metal'").get().id;
    await t.req(`/reciclagem/${id}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'recycling'), 2);
  } finally { await t.close(); }
});

test('cheques recebidos: anota, avisa o dia de depositar, devolvido pede motivo, repassa a fornecedor e volta para a gaveta', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const sup = t.db.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Distribuidora Sol', '')").run(owner(t)).lastInsertRowid;
    for (const form of [{ customer: '', amount: '10' }, { customer: 'Zé', amount: '0' }, { customer: 'Zé', amount: '10', received_on: '2026-12-20', good_on: '2026-12-10' }]) {
      assert.equal((await t.req('/cheques-recebidos', { method: 'POST', form })).location, '/cheques-recebidos?erro=cheque', JSON.stringify(form));
    }
    let r = await t.req('/cheques-recebidos', { method: 'POST', form: { customer: 'José da Silva', amount: '350,00', bank: 'Caixa', number: '000123', received_on: '2026-12-01', good_on: '2026-12-20' } });
    assert.equal(r.location, '/cheques-recebidos?ok=salvo');
    await t.req('/cheques-recebidos', { method: 'POST', form: { customer: 'Maria', amount: '120,00', good_on: '2027-01-15' } });
    r = await t.req('/cheques-recebidos');
    assert.match(r.text, /Para depositar/);
    assert.match(r.text, /R\$ 470,00/);
    r = await t.req('/hoje');
    assert.match(r.text, /Cheques de clientes para depositar/);
    const ze = t.db.prepare("SELECT id FROM received_cheques WHERE customer = 'José da Silva'").get().id;
    const maria = t.db.prepare("SELECT id FROM received_cheques WHERE customer = 'Maria'").get().id;
    await t.req(`/cheques-recebidos/${ze}/situacao`, { method: 'POST', form: { status: 'depositado' } });
    assert.equal((await t.req(`/cheques-recebidos/${ze}/situacao`, { method: 'POST', form: { status: 'devolvido' } })).location, '/cheques-recebidos?erro=situacao');
    r = await t.req(`/cheques-recebidos/${ze}/situacao`, { method: 'POST', form: { status: 'devolvido', reason: '11' } });
    assert.equal(r.location, '/cheques-recebidos?ok=situacao');
    r = await t.req('/cheques-recebidos');
    assert.match(r.text, /11: sem fundos/);
    await t.req(`/cheques-recebidos/${ze}/situacao`, { method: 'POST', form: { status: 'carteira' } });
    assert.equal(t.db.prepare('SELECT good_on, status FROM received_cheques WHERE id = ?').get(ze).status, 'carteira');
    assert.equal((await t.req(`/cheques-recebidos/${maria}/situacao`, { method: 'POST', form: { status: 'repassado' } })).location, '/cheques-recebidos?erro=situacao');
    await t.req(`/cheques-recebidos/${maria}/situacao`, { method: 'POST', form: { status: 'repassado', supplier_id: String(sup) } });
    assert.equal(t.db.prepare('SELECT passed_to FROM received_cheques WHERE id = ?').get(maria).passed_to, 'Distribuidora Sol');
    await t.req(`/cheques-recebidos/${maria}/apagar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'received_cheques'), 1);
    assert.ok(did(t, 'cheque_recebido') && did(t, 'cheque_situacao'));
  } finally { await t.close(); }
});

test('resultado do mês: vendas, mercadoria, contas que não são mercadoria, despesas do caixa e taxas; só quem aprova vê', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const st = storeOf(t);
    const acc = owner(t);
    t.db.prepare("INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, '2026-12-01', 500000), (?, ?, '2026-12-02', 500000)").run(acc, st, acc, st);
    t.db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, paid_at, paid_on) VALUES (?, ?, 'Imobiliária', 'Aluguel', '2026-12-05', 150000, '2026-12-05 12:00:00', '2026-12-05')")
      .run(acc, st);
    t.db.prepare("INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents, paid_at, paid_on) VALUES (?, ?, 'Enel', 'Luz de novembro', '2026-11-05', 99000, '2026-11-05 12:00:00', '2026-11-05')")
      .run(acc, st);
    t.db.prepare("INSERT INTO cash_expenses (account_id, store_id, spent_on, description, amount_cents) VALUES (?, ?, '2026-12-03', 'Gás', 20000)").run(acc, st);
    const m = t.db.prepare("INSERT INTO card_machines (account_id, name, debit_pct) VALUES (?, 'Stone', 2)").run(acc).lastInsertRowid;
    await t.req('/conciliacao', { method: 'POST', form: { machine_id: m, kind: 'debito', gross: '1000,00', sold_on: '2026-12-04' } });
    await t.req('/reciclagem', { method: 'POST', form: { material: 'papelao', qty: '100', total: '50,00' } });
    let r = await t.req('/resultado');
    assert.equal(r.status, 200);
    assert.match(r.text, /R\$ 10\.000,00/);
    assert.match(r.text, /2 dias anotados/);
    const detail = r.text.slice(0, r.text.indexOf('Últimos 6 meses'));
    assert.match(detail, /R\$ 1\.500,00/);
    assert.doesNotMatch(detail, /R\$ 990,00/, 'conta de novembro não entra em dezembro');
    assert.match(r.text.slice(r.text.indexOf('Últimos 6 meses')), /R\$ 990,00/, 'ela aparece em novembro');
    // 10.000 + 50 − 0 − 1.500 − 200 − 20 (taxa) = 8.330.
    assert.match(r.text, /R\$ 8\.330,00/);
    assert.match(r.text, /Últimos 6 meses/);
    const buyer = await teamMember(t, { name: 'Bruno', email: 'bruno@x.com', role: 'comprador' });
    assert.equal((await buyer('/resultado')).status, 403);
  } finally { await t.close(); }
});

test('API: o dono cria a chave, o sistema manda vendas, preços e estoque, lê os produtos, e a chave desligada para', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const cafe = product(t, 'Café 500 g', 'pacote', 1890, '7891000100103');
    let r = await t.req('/conta/api', { method: 'POST', form: [['name', ''], ['store_id', String(storeOf(t))]] });
    assert.equal(r.status, 400);
    r = await t.req('/conta/api', { method: 'POST', form: [['name', 'Sistema do caixa'], ['store_id', String(storeOf(t))], ['scopes', 'vendas'], ['scopes', 'precos'], ['scopes', 'produtos']] });
    assert.equal(r.status, 200);
    const token = /<code>(cf_[A-Za-z0-9_-]+)<\/code>/.exec(r.text)[1];
    assert.equal(t.db.prepare('SELECT token_hash FROM api_keys').get().token_hash, crypto.createHash('sha256').update(token).digest('hex'), 'só o resumo da chave fica no banco');
    assert.doesNotMatch((await t.req('/conta/api')).text, new RegExp(token), 'a chave não aparece de novo');
    const api = async (p, body, key = token, method = 'POST') => {
      const res = await fetch(t.base + p, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: await res.json() };
    };
    assert.equal((await api('/api/v1/vendas', [{ dia: '2026-12-19', valor: 1 }], 'cf_chaveerradaaaaaaaaaaaaaaaaaaaaaa')).status, 401);
    let a = await api('/api/v1/vendas', [{ dia: '2026-12-19', valor: 4380.5 }, { dia: '2026-12-20', valor: '1200,00' }]);
    assert.equal(a.status, 200);
    assert.deepEqual(a.json, { gravados: 2 });
    a = await api('/api/v1/vendas', [{ dia: '2026-12-20', valor: 1500 }]);
    assert.equal(t.db.prepare("SELECT amount_cents FROM daily_sales WHERE day = '2026-12-20'").get().amount_cents, 150000, 'manda de novo: troca o valor');
    a = await api('/api/v1/vendas', [{ dia: '2026-12-25', valor: 1 }]);
    assert.equal(a.status, 400);
    assert.match(a.json.erro, /Linha 1/);
    a = await api('/api/v1/precos', [{ codigo: '7891000100103', preco: 19.9 }, { codigo: '0000000000', preco: 1 }]);
    assert.deepEqual(a.json, { atualizados: 1, nao_encontrados: ['0000000000'] });
    assert.equal(t.db.prepare('SELECT sale_cents FROM products WHERE id = ?').get(cafe).sale_cents, 1990);
    a = await api('/api/v1/estoque', [{ codigo: '7891000100103', estoque: 24 }]);
    assert.equal(a.status, 403, 'a chave não pode mandar estoque');
    a = await api('/api/v1/produtos', undefined, token, 'GET');
    assert.equal(a.json.produtos[0].nome, 'Café 500 g');
    assert.equal(a.json.produtos[0].preco_venda, 19.9);
    const bad = await fetch(`${t.base}/api/v1/vendas`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{quebrado' });
    assert.equal(bad.status, 400);
    r = await t.req('/conta/api');
    assert.match(r.text, /4 chamadas|5 chamadas|6 chamadas/);
    assert.match((await t.req('/atividade')).text, /recebeu vendas do sistema da loja/);
    const kid = t.db.prepare('SELECT id FROM api_keys').get().id;
    await t.req(`/conta/api/${kid}/revogar`, { method: 'POST', form: {} });
    assert.equal((await api('/api/v1/vendas', [{ dia: '2026-12-19', valor: 1 }])).status, 401);
    // Só o dono cria chaves.
    const approver = await teamMember(t, { name: 'Carla', email: 'carla@x.com', role: 'aprovador' });
    assert.equal((await approver('/conta/api')).status, 403);
  } finally { await t.close(); }
});

test('menu sob medida: atalhos e itens escondidos aparecem em todas as telas; primeiros passos em Hoje até esconder', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/hoje');
    assert.match(r.text, /Primeiros passos que faltam/);
    assert.doesNotMatch(r.text, /class="shortcuts/);
    r = await t.req('/primeiros-passos');
    assert.match(r.text, /Cadastrar os fornecedores/);
    assert.match(r.text, /0 de 9|1 de 9/);
    assert.equal((await t.req('/conta/menu', { method: 'POST', form: Array.from({ length: 13 }, (_, i) => ['shortcuts', `/x${i}`]) })).location, '/conta/menu?erro=1');
    r = await t.req('/conta/menu', { method: 'POST', form: [['shortcuts', '/fotos'], ['shortcuts', '/recall'], ['shortcuts', 'https://evil.com'], ['hidden', 'economia'], ['hidden', 'hoje']] });
    assert.equal(r.location, '/conta/menu?ok=1');
    r = await t.req('/cotacoes');
    assert.match(r.text, /<nav class="shortcuts wrap" aria-label="Atalhos">/);
    assert.match(r.text, /href="\/fotos">Fotos e comprovantes<\/a>/);
    assert.doesNotMatch(r.text, /evil\.com/);
    assert.doesNotMatch(r.text, /<span>Economia<\/span>/);
    assert.match(r.text, /<span>Hoje<\/span>/);
    assert.match((await t.req('/economia')).text, /<span>Economia<\/span>/, 'na própria tela o item volta a aparecer');
    await t.req('/primeiros-passos/esconder', { method: 'POST', form: {} });
    assert.doesNotMatch((await t.req('/hoje')).text, /Primeiros passos que faltam/);
    // Quem só lê também arruma o próprio menu.
    const reader = await teamMember(t, { name: 'Dora', email: 'dora@x.com', role: 'leitura' });
    r = await reader('/conta/menu', { method: 'POST', form: [['shortcuts', '/resultado']] });
    assert.equal(r.location, '/conta/menu?ok=1');
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe nos lançamentos desta, e o JSON da conta leva o que é novo sem fotos e sem a chave', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/reciclagem', { method: 'POST', form: { material: 'papelao', qty: '10', total: '5,00' } });
    await t.req('/cheques-recebidos', { method: 'POST', form: { customer: 'Zé', amount: '10' } });
    await t.req('/recall', { method: 'POST', form: { lot_code: 'L1' } });
    await t.req('/fotos', { method: 'POST', form: { kind: 'outro', photo: `data:image/png;base64,${PNG.toString('base64')}` } });
    await t.req('/conta/api', { method: 'POST', form: [['name', 'Caixa'], ['store_id', String(storeOf(t))], ['scopes', 'vendas']] });
    const rec = t.db.prepare('SELECT id FROM recycling').get().id;
    const ch = t.db.prepare('SELECT id FROM received_cheques').get().id;
    const rc = t.db.prepare('SELECT id FROM recalls').get().id;
    const b = t.browser();
    await signup(b, 'outra@x.com', 'Outra loja');
    assert.equal((await b(`/reciclagem/${rec}/apagar`, { method: 'POST', form: {} })).status, 404);
    assert.equal((await b(`/cheques-recebidos/${ch}/situacao`, { method: 'POST', form: { status: 'depositado' } })).status, 404);
    assert.equal((await b(`/recall/${rc}`)).status, 404);
    assert.doesNotMatch((await b('/reciclagem')).text, /R\$ 5,00/);
    const json = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(json.reciclagem.length, 1);
    assert.equal(json.cheques_recebidos.length, 1);
    assert.equal(json.recalls.length, 1);
    assert.equal(json.fotos_e_comprovantes.length, 1);
    assert.equal(json.fotos_e_comprovantes[0].data, undefined, 'a foto não vai no JSON');
    assert.equal(json.chaves_de_conexao[0].token_hash, undefined);
    assert.match(json.chaves_de_conexao[0].prefix, /^cf_/);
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

test('migração 26: um banco da versão 25 passa para a 26 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig26-'));
  const file = path.join(dir, 'v25.db');
  try {
    const old = buildAt(file, 25);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    const pid = old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, 'Leite', 'caixa', 'leite|caixa', 1)").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO product_lots (account_id, store_id, product_id, item_key, name, unit, qty, expires_on) VALUES (?, ?, ?, 'leite|caixa', 'Leite', 'caixa', 6, '2027-01-10')").run(acc, st, pid);
    old.prepare("INSERT INTO card_machines (account_id, name, debit_pct, credit_days) VALUES (?, 'Stone', 1.5, 30)").run(acc);
    old.prepare("INSERT INTO donations (account_id, store_id, institution, name, unit, qty, donated_on) VALUES (?, ?, 'Lar', 'Pão', 'kg', 1, '2026-12-01')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 26);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.equal(db.prepare('SELECT lot_code FROM product_lots').get().lot_code, '');
    assert.deepEqual({ ...db.prepare('SELECT debit_days, pix_days, credit_days FROM card_machines').get() }, { debit_days: null, pix_days: null, credit_days: 30 });
    for (const n of ['card_sales', 'attachments', 'push_subscriptions', 'push_log', 'catalogs', 'catalog_items', 'catalog_orders', 'recalls', 'recall_actions',
      'recycling', 'received_cheques', 'api_keys', 'user_menus']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (25) funciona nas telas da décima nona rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig26b-'));
  const file = path.join(dir, 'v25.db');
  try {
    buildAt(file, 25).close();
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
      await go('/reciclagem', { material: 'papelao', qty: '10' });
      await go('/cheques-recebidos', { customer: 'Zé', amount: '10' });
      await go('/recall', { lot_code: 'L1' });
      await go('/catalogo', { title: 'Mercadinho', enabled: 'on' });
      for (const p of ['/conciliacao', '/fotos', '/conta/celular', '/catalogo', '/recall', '/recall/1', '/reciclagem', '/cheques-recebidos', '/resultado', '/conta/api',
        '/conta/menu', '/primeiros-passos', '/validades', '/hoje', '/conta', '/conta/exportar', '/cotacoes', '/maquininhas', '/encomendas']) {
        const r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
