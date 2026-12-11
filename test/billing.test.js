'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { billingService, BillingUnavailable, newTxid } = require('../src/billing/service');
const { defaultPlans } = require('../src/core/plans');

function fakeProvider() {
  const charges = new Map();
  return {
    name: 'fake', label: 'Fake',
    charges,
    async createCharge({ txid, amountCents }) { charges.set(txid, { state: 'pendente', amountCents }); return { copiaECola: `pix-${txid}`, qrImage: '' }; },
    async getCharge(txid) { return charges.get(txid) || { state: 'pendente' }; },
    pay(txid, cents) { const c = charges.get(txid); charges.set(txid, { state: 'paga', amountCents: cents ?? c.amountCents, endToEndId: 'E1' }); },
  };
}

function setup(clock = { t: new Date('2026-12-11T15:00:00Z') }) {
  const db = openDb(':memory:');
  const acc = db.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('A', 'Loja', 'a@x.com', 'x')").run().lastInsertRowid;
  const provider = fakeProvider();
  const b = billingService(db, { provider, plans: defaultPlans(), now: () => clock.t, chargeMinutes: 60 });
  return { db, acc, provider, b, clock };
}

test('txid segue o padrão do Pix', () => {
  assert.match(newTxid(), /^[a-z0-9]{32}$/);
});

test('sem meio de pagamento, assinar avisa que não está disponível', async () => {
  const db = openDb(':memory:');
  const b = billingService(db, { provider: null, plans: defaultPlans() });
  await assert.rejects(b.startCharge(1), BillingUnavailable);
});

test('gera o Pix, reaproveita enquanto vale e ativa o Pro ao pagar', async () => {
  const { b, acc, provider, db } = setup();
  const p1 = await b.startCharge(acc);
  assert.equal(p1.amount_cents, 3990);
  assert.equal(p1.copia_e_cola, `pix-${p1.txid}`);
  assert.equal(p1.expires_at, '2026-12-11 16:00:00');
  const p2 = await b.startCharge(acc);
  assert.equal(p2.id, p1.id);

  assert.equal(b.planOf(acc), 'gratis');
  provider.pay(p1.txid);
  assert.equal(await b.handleWebhook([{ txid: p1.txid }]), 1);
  assert.equal(b.planOf(acc), 'pro');
  assert.equal(b.subOf(acc).current_period_end, '2027-01-10 15:00:00');
  // O mesmo aviso de novo não soma mais dias.
  assert.equal(await b.handleWebhook([{ txid: p1.txid }]), 0);
  assert.equal(b.subOf(acc).current_period_end, '2027-01-10 15:00:00');
  assert.equal(db.prepare('SELECT end_to_end_id FROM payments WHERE id = ?').get(p1.id).end_to_end_id, 'E1');
});

test('aviso sem pagamento confirmado na Efí não ativa nada', async () => {
  const { b, acc } = setup();
  const p = await b.startCharge(acc);
  assert.equal(await b.handleWebhook([{ txid: p.txid, amountCents: 3990 }, { txid: 'nao-existe' }]), 0);
  assert.equal(b.planOf(acc), 'gratis');
});

test('valor pago menor que o preço não ativa', async () => {
  const { b, acc, provider } = setup();
  const p = await b.startCharge(acc);
  provider.pay(p.txid, 100);
  await b.refresh(p);
  assert.equal(b.planOf(acc), 'gratis');
});

test('renovar antes de vencer soma 30 dias ao vencimento; depois de vencer volta ao Grátis', async () => {
  const { b, acc, provider, clock } = setup();
  const p1 = await b.startCharge(acc);
  provider.pay(p1.txid);
  await b.refresh(p1);
  clock.t = new Date('2027-01-07T15:00:00Z');
  const p2 = await b.startCharge(acc);
  assert.notEqual(p2.id, p1.id);
  provider.pay(p2.txid);
  await b.refresh(p2);
  assert.equal(b.subOf(acc).current_period_end, '2027-02-09 15:00:00');
  clock.t = new Date('2027-02-09T15:00:01Z');
  assert.equal(b.planOf(acc), 'gratis');
});

test('Pix não pago vence', async () => {
  const { b, acc, clock } = setup();
  const p = await b.startCharge(acc);
  clock.t = new Date('2026-12-11T16:00:01Z');
  const after = await b.refresh(p);
  assert.equal(after.status, 'expirada');
  // Uma cobrança nova é criada no lugar.
  const p2 = await b.startCharge(acc);
  assert.notEqual(p2.id, p.id);
});

test('falha ao criar na Efí não deixa cobrança pela metade', async () => {
  const { b, acc, provider, db } = setup();
  provider.createCharge = async () => { throw new Error('fora do ar'); };
  await assert.rejects(b.startCharge(acc), /fora do ar/);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM payments').get().c, 0);
});
