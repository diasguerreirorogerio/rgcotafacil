'use strict';
// Histórico, alerta, planos, Pix (Efí simulada) e equipe, pelo servidor de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, quoteWithAnswers } = require('./helpers');
const { efiProvider } = require('../src/billing/efi');
const { openDb } = require('../src/db');
const { defaultPlans } = require('../src/core/plans');
const { billingService } = require('../src/billing/service');

const signup = (req, email = 'ana@exemplo.com') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho São Jorge', email, password: 'senha-forte-1' },
});
const ITEMS = [['Café 500 g', '24', 'pacote'], ['Arroz 5 kg', '20', 'pacote']];

test('encerrar grava o histórico; reabrir tira; a próxima cotação mostra o alerta', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, {
      title: 'Mês passado', items: ITEMS,
      answers: [{ supplier: 'Santa Rita', prices: ['15,00', '23,00'] }, { supplier: 'Boa Vista', prices: ['14,20', '24,00'] }],
    });
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    const rows = t.db.prepare('SELECT item_name, supplier_name, price_cents, bought FROM price_history ORDER BY item_name, supplier_name').all();
    assert.deepEqual(rows.map((r) => [r.item_name, r.supplier_name, r.price_cents, r.bought]), [
      ['Arroz 5 kg', 'Boa Vista', 2400, 0], ['Arroz 5 kg', 'Santa Rita', 2300, 1],
      ['Café 500 g', 'Boa Vista', 1420, 1], ['Café 500 g', 'Santa Rita', 1500, 0],
    ]);
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'aberta' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM price_history').get().c, 0);
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });

    let r = await t.req('/historico');
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /R\$ 14,20/);
    const link = r.text.match(/href="(\/historico\/produto\?k=[^"]+)"/)[1].replace(/&amp;/g, '&');
    r = await t.req(link);
    assert.equal(r.status, 200);
    assert.match(r.text, /Por fornecedor/);

    const b = await quoteWithAnswers(t, t.req, {
      title: 'Esta semana', items: [['CAFÉ 500g', '10', 'pacote'], ['Café 500 G', '10', 'pacote']],
      answers: [{ supplier: 'Santa Rita', prices: ['16,90', '16,90'] }],
    });
    r = await t.req(`${b.qPath}/comparacao`);
    // "CAFÉ 500g" tem chave diferente ("500g" junto); "Café 500 G" é o mesmo produto: +19% sobre R$ 14,20.
    assert.match(r.text, /Um preço subiu mais de 10% desde a última compra/);
    assert.match(r.text, /\+19%/);
    assert.match(r.text, /R\$ 14,20 pagos em \d{2}\/\d{2}\/\d{4} \(Boa Vista\)/);

    await t.req('/conta/alerta', { method: 'POST', form: { pct: '20' } });
    r = await t.req(`${b.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /desde a última compra/);
    r = await t.req('/conta');
    assert.match(r.text, /value="20"/);

    // A comparação da própria cotação antiga não compara com ela mesma.
    r = await t.req(`${a.qPath}/comparacao`);
    assert.doesNotMatch(r.text, /desde a última compra/);
  } finally { await t.close(); }
});

test('o histórico de uma loja não aparece para outra', async () => {
  const t = await startApp({ plansEnabled: false });
  try {
    await signup(t.req, 'a@exemplo.com');
    const a = await quoteWithAnswers(t, t.req, { items: ITEMS, answers: [{ supplier: 'X', prices: ['1,00', '2,00'] }] });
    await t.req(`${a.qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
    const other = t.browser();
    await signup(other, 'b@exemplo.com');
    const r = await other('/historico');
    assert.match(r.text, /Nada no histórico ainda/);
    const key = encodeURIComponent(t.db.prepare('SELECT item_key FROM price_history LIMIT 1').get().item_key);
    assert.equal((await other(`/historico/produto?k=${key}`)).status, 404);
  } finally { await t.close(); }
});

test('plano Grátis: 5 cotações por mês, depois manda para a tela de planos', async () => {
  const t = await startApp();
  try {
    await signup(t.req);
    for (let i = 0; i < 5; i++) {
      const r = await t.req('/cotacoes', { method: 'POST', form: { title: `C${i}` } });
      assert.match(r.location, /^\/cotacoes\/\d+$/);
    }
    // Apagar não devolve a cota do mês.
    const first = t.db.prepare('SELECT id FROM quotes ORDER BY id LIMIT 1').get().id;
    await t.req(`/cotacoes/${first}/excluir`, { method: 'POST' });
    let r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Sexta' } });
    assert.equal(r.location, '/planos?motivo=limite');
    r = await t.req(r.location);
    assert.match(r.text, /Você usou as 5 cotações do plano Grátis deste mês/);
    r = await t.req('/cotacoes');
    assert.match(r.text, /Assinar o Pro para continuar/);
    assert.doesNotMatch(r.text, /Criar cotação<\/button>/);

    // Sem meio de pagamento configurado.
    r = await t.req('/planos/assinar', { method: 'POST' });
    assert.equal(r.status, 503);
    assert.match(r.text, /pagamento por Pix não foi configurado/);

    // No mês seguinte a contagem zera.
    t.db.prepare("UPDATE usage SET month = '2000-01'").run();
    r = await t.req('/cotacoes', { method: 'POST', form: { title: 'Mês novo' } });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
  } finally { await t.close(); }
});

// Efí simulada: guarda as cobranças e responde como a API Pix.
function fakeEfiTransport() {
  const cobs = new Map();
  const transport = async ({ method, path, body }) => {
    if (path === '/oauth/token') return { status: 200, json: { access_token: 't', expires_in: 3600 } };
    let m = path.match(/^\/v2\/cob\/([a-z0-9]+)$/);
    if (m && method === 'PUT') {
      cobs.set(m[1], { status: 'ATIVA', valor: body.valor });
      return { status: 201, json: { txid: m[1], status: 'ATIVA', loc: { id: 5 }, pixCopiaECola: `00020126BR.GOV.BCB.PIX${m[1]}` } };
    }
    if (m && method === 'GET') return { status: 200, json: cobs.get(m[1]) };
    m = path.match(/^\/v2\/loc\/5\/qrcode$/);
    if (m) return { status: 200, json: { imagemQrcode: 'data:image/svg+xml;base64,PHN2Zz4=' } };
    return { status: 404, json: {} };
  };
  const pay = (txid) => {
    const c = cobs.get(txid);
    cobs.set(txid, { ...c, status: 'CONCLUIDA', pix: [{ endToEndId: 'E9', txid, valor: c.valor.original }] });
  };
  return { transport, pay, cobs };
}

const HMAC = 'segredo-do-webhook-com-32-letras!';

test('assinar o Pro com Pix da Efí: QR Code, aviso de pagamento e cotações sem limite', async () => {
  const efi = fakeEfiTransport();
  const provider = efiProvider({ sandbox: true, clientId: 'a', clientSecret: 'b', pixKey: 'k', webhookHmac: HMAC, webhookIps: [] }, { transport: efi.transport });
  const t = await startApp({ billingProvider: provider });
  try {
    await signup(t.req);
    let r = await t.req('/planos');
    assert.match(r.text, /Assinar com Pix: R\$ 39,90/);
    r = await t.req('/planos/assinar', { method: 'POST' });
    assert.equal(r.status, 303);
    const payPath = r.location;
    r = await t.req(payPath);
    assert.match(r.text, /data:image\/svg\+xml;base64,PHN2Zz4=/);
    assert.match(r.text, /00020126BR\.GOV\.BCB\.PIX/);
    const txid = t.db.prepare('SELECT txid FROM payments').get().txid;

    // Aviso sem o hmac certo é recusado; aviso certo antes de pagar não ativa.
    r = await t.req('/cobranca/efi?hmac=errado&ignorar=', { method: 'POST', auth: false, json: { pix: [{ txid, valor: '39.90' }] } });
    assert.equal(r.status, 403);
    r = await t.req(`/cobranca/efi?hmac=${encodeURIComponent(HMAC)}&ignorar=`, { method: 'POST', auth: false, json: { pix: [{ txid, valor: '39.90' }] } });
    assert.equal(r.status, 200);
    assert.equal(t.db.prepare('SELECT status FROM payments').get().status, 'pendente');

    efi.pay(txid);
    r = await t.req(`/cobranca/efi/pix?hmac=${encodeURIComponent(HMAC)}`, { method: 'POST', auth: false, json: { pix: [{ endToEndId: 'E9', txid, valor: '39.90' }] } });
    assert.equal(r.status, 200);
    r = await t.req(payPath);
    assert.match(r.text, /Pagamento recebido/);
    r = await t.req('/planos');
    assert.match(r.text, /Seu plano agora: <b>Pro<\/b>/);

    for (let i = 0; i < 7; i++) {
      r = await t.req('/cotacoes', { method: 'POST', form: { title: `C${i}` } });
      assert.match(r.location, /^\/cotacoes\/\d+$/);
    }
  } finally { await t.close(); }
});

test('tela do Pix: tem contagem regressiva, não tem botão "Já paguei" e confere sozinha na Efí', async () => {
  const efi = fakeEfiTransport();
  const provider = efiProvider({ sandbox: true, clientId: 'a', clientSecret: 'b', pixKey: 'k', webhookHmac: HMAC, webhookIps: [] }, { transport: efi.transport });
  const t = await startApp({ billingProvider: provider, pixCheckMs: 0 });
  try {
    await signup(t.req);
    const payPath = (await t.req('/planos/assinar', { method: 'POST' })).location;
    let r = await t.req(payPath);
    assert.match(r.text, /data-pix="\/planos\/pagamento\/\d+\/situacao"/);
    assert.match(r.text, /Expira em (59:5\d|1:00:00)/);
    assert.match(r.text, /Aguardando a confirmação do banco/);
    assert.doesNotMatch(r.text, /Já paguei/);
    r = await t.req(`${payPath}/verificar`, { method: 'POST' });
    assert.equal(r.status, 404);

    r = await t.req(`${payPath}/situacao`);
    let d = JSON.parse(r.text);
    assert.equal(d.status, 'pendente');
    assert.ok(d.segundos > 3500 && d.segundos <= 3600);

    // Sem aviso nenhum da Efí: a consulta da tela já encontra o pagamento.
    efi.pay(t.db.prepare('SELECT txid FROM payments').get().txid);
    r = await t.req(`${payPath}/situacao`);
    d = JSON.parse(r.text);
    assert.deepEqual(d, { status: 'paga', segundos: 0 });
    r = await t.req(payPath);
    assert.match(r.text, /Pagamento recebido/);

    // Outra loja não vê a cobrança.
    const other = t.browser();
    await signup(other, 'outra@exemplo.com');
    r = await other(`${payPath}/situacao`);
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('conferência periódica: acha Pix pago sem aviso e não consulta a Efí demais pela tela', async () => {
  const efi = fakeEfiTransport();
  const provider = efiProvider({ sandbox: true, clientId: 'a', clientSecret: 'b', pixKey: 'k', webhookHmac: HMAC, webhookIps: [] }, { transport: efi.transport });
  const db = openDb(':memory:');
  const billing = billingService(db, { provider, plans: defaultPlans(), checkGapMs: 60000 });
  db.prepare("INSERT INTO users (email, name, password_hash, shop_name) VALUES ('a@b.c', 'A', 'x', 'Loja')").run();
  const p = await billing.startCharge(1, 'pro');
  assert.equal((await billing.check(p)).status, 'pendente');
  efi.pay(p.txid);
  // Dentro do intervalo, a tela não volta à Efí.
  assert.equal((await billing.check(billing.payment(p.id, 1))).status, 'pendente');
  assert.equal(await billing.reconcile(), 1);
  assert.equal(billing.payment(p.id, 1).status, 'paga');
  assert.equal(await billing.reconcile(), 0);
  db.close();
});

test('equipe: Grátis só o dono; Pro chama até 5; acesso extra vê as mesmas cotações e é bloqueado se o plano vencer', async () => {
  const t = await startApp();
  try {
    await signup(t.req);
    const ownerId = t.db.prepare('SELECT id FROM users').get().id;
    let r = await t.req('/equipe/convites', { method: 'POST', form: { name: 'Beto', email: 'beto@exemplo.com' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /O plano Grátis tem só o seu acesso/);

    t.db.prepare("INSERT INTO subscriptions (account_id, plan, current_period_end, source) VALUES (?, 'pro', '2999-01-01 00:00:00', 'manual')").run(ownerId);
    r = await t.req('/equipe/convites', { method: 'POST', form: { name: 'Beto', email: 'beto@exemplo.com' } });
    assert.equal(r.location, '/equipe');
    r = await t.req('/equipe');
    const token = r.text.match(/\/convite\/([A-Za-z0-9_-]+)/)[1];
    const q = await t.req('/cotacoes', { method: 'POST', form: { title: 'Compartilhada' } });

    const beto = t.browser();
    r = await beto(`/convite/${token}`);
    assert.match(r.text, /Mercadinho São Jorge chamou você/);
    r = await beto(`/convite/${token}`, { method: 'POST', form: { name: 'Beto', password: 'senha-do-beto' } });
    assert.equal(r.location, '/cotacoes');
    r = await beto('/cotacoes');
    assert.match(r.text, /Compartilhada/);
    assert.equal((await beto(q.location)).status, 200);
    // Acesso extra não mexe em plano nem equipe.
    assert.equal((await beto('/equipe')).location, '/planos');
    assert.equal((await beto('/planos/assinar', { method: 'POST' })).location, '/planos');
    // Convite já usado não serve de novo.
    assert.equal((await t.browser()(`/convite/${token}`)).status, 404);

    // Limite de 5 acessos contando o dono: mais 3 convites cabem, o quinto extra não.
    for (const n of ['c', 'd', 'e']) {
      r = await t.req('/equipe/convites', { method: 'POST', form: { name: n, email: `${n}@exemplo.com` } });
      assert.equal(r.location, '/equipe');
    }
    r = await t.req('/equipe/convites', { method: 'POST', form: { name: 'f', email: 'f@exemplo.com' } });
    assert.match(r.text, /permite até 5 acessos/);

    // Plano venceu: o acesso do Beto fica bloqueado, o dono continua.
    t.db.prepare("UPDATE subscriptions SET current_period_end = '2000-01-01 00:00:00'").run();
    r = await beto('/cotacoes');
    assert.equal(r.location, '/entrar');
    r = await beto('/entrar', { method: 'POST', form: { email: 'beto@exemplo.com', password: 'senha-do-beto' } });
    assert.equal(r.status, 403);
    assert.match(r.text, /não inclui mais este acesso/);
    assert.equal((await t.req('/cotacoes')).status, 200);
  } finally { await t.close(); }
});

test('aviso de renovação perto do vencimento', async () => {
  const t = await startApp();
  try {
    await signup(t.req);
    const end = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    t.db.prepare("INSERT INTO subscriptions (account_id, plan, current_period_end) VALUES (1, 'pro', ?)").run(end);
    const r = await t.req('/cotacoes');
    assert.match(r.text, /Seu plano Pro vence em 3 dias/);
  } finally { await t.close(); }
});
