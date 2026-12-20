'use strict';
// Contas da décima oitava rodada, sem banco nem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../src/core/office');

test('doações: total pelo custo, por instituição e por motivo; item sem custo conta zero', () => {
  const r = o.donationReport([
    { institution: 'Lar São Vicente', qty: 5, unit_cents: 150, reason: 'sobra' },
    { institution: 'Lar São Vicente', qty: 2.5, unit_cents: 1000, reason: 'vencimento' },
    { institution: 'Creche Raio de Sol', qty: 3, unit_cents: null, reason: 'avaria' },
  ]);
  assert.equal(r.total, 750 + 2500);
  assert.equal(r.count, 3);
  assert.equal(r.noValue, 1);
  assert.deepEqual(r.byInstitution.map((g) => [g.name, g.total, g.count]), [['Lar São Vicente', 3250, 2], ['Creche Raio de Sol', 0, 1]]);
  assert.equal(r.byReason[0].name, 'Perto do vencimento');
});

test('verbas: aberta, parcial, atrasada, recebida e cancelada', () => {
  const f = { promised_cents: 50000, due_on: '2026-12-10', canceled_at: null };
  assert.equal(o.fundStatus(f, 0, '2026-12-05').state, 'aberta');
  assert.equal(o.fundStatus(f, 20000, '2026-12-05').state, 'parcial');
  const late = o.fundStatus(f, 20000, '2026-12-18');
  assert.deepEqual([late.state, late.left, late.lateDays], ['atrasada', 30000, 8]);
  assert.equal(o.fundStatus(f, 50000, '2026-12-18').state, 'recebida');
  assert.equal(o.fundStatus({ ...f, canceled_at: 'x' }, 0, '2026-12-18').state, 'cancelada');
  assert.equal(o.fundStatus({ ...f, due_on: null }, 0, '2027-12-18').state, 'aberta', 'sem prazo nunca atrasa');
});

test('rendimento: custo de verdade tira o que recuperou e divide pelo que vende', () => {
  const c = o.yieldCalc({ bought_qty: 10, bought_cents: 40000, usable_qty: 8, byproduct_cents: 2000 });
  assert.deepEqual(c, { pct: 80, loss: 20, nominal: 4000, real: 4750, extraPct: 18.8 });
  const s = o.yieldSummary([
    { id: 1, product_id: 7, name: 'Alcatra', unit: 'kg', bought_qty: 10, bought_cents: 40000, usable_qty: 8, byproduct_cents: 0, tested_on: '2026-12-01' },
    { id: 2, product_id: 7, name: 'Alcatra', unit: 'kg', bought_qty: 10, bought_cents: 42000, usable_qty: 7, byproduct_cents: 0, tested_on: '2026-12-10' },
    { id: 3, product_id: null, name: 'Alface', unit: 'caixa', bought_qty: 1, bought_cents: 3000, usable_qty: 0.9, byproduct_cents: 0, tested_on: '2026-12-10' },
  ]);
  assert.equal(s.length, 2);
  const alcatra = s.find((g) => g.name === 'Alcatra');
  assert.equal(alcatra.avgPct, 75);
  assert.equal(alcatra.latest.id, 2, 'o custo vem do teste mais novo');
  assert.equal(alcatra.calc.real, 6000);
  assert.equal(alcatra.spread, 10);
  assert.equal(o.priceFromCost(6000, 30), 7800);
  assert.equal(o.priceFromCost(4751, 30), 6180, 'arredonda para cima nos 10 centavos');
  assert.equal(o.marginOnSale(6000, 8000), 25);
  assert.equal(o.marginOnSale(6000, 0), null);
});

test('transferências: valor mandado, recebido, diferenças e saldo por loja', () => {
  const t = o.transferTotals([
    { name: 'Leite', unit: 'caixa', qty: 10, unit_cents: 500, received_qty: 9 },
    { name: 'Pão', unit: 'kg', qty: 2, unit_cents: null, received_qty: 2 },
  ]);
  assert.equal(t.sent, 5000);
  assert.equal(t.received, 4500);
  assert.deepEqual(t.diffs, [{ name: 'Leite', unit: 'caixa', sent: 10, got: 9 }]);
  assert.equal(o.transferTotals([{ qty: 1, unit_cents: 100, received_qty: null }]).received, null);
  const names = { 1: 'Centro', 2: 'Bairro' };
  const b = o.transferBalance([
    { status: 'recebida', from_store_id: 1, to_store_id: 2, total_sent: 5000, total_received: 4500 },
    { status: 'enviada', from_store_id: 2, to_store_id: 1, total_sent: 9999, total_received: null },
  ], (id) => names[id]);
  assert.deepEqual(b.map((x) => [x.name, x.sent, x.received]), [['Bairro', 0, 4500], ['Centro', 4500, 0]]);
});

test('Simples: faixa, alíquota efetiva, receita dos 12 meses e empresa nova', () => {
  assert.deepEqual(o.simplesRate(0), { band: 1, nominal: 4, effective: 4, over: false });
  assert.equal(o.simplesRate(18000000).band, 1, 'R$ 180 mil ainda é a primeira faixa');
  assert.equal(o.simplesRate(18000001).band, 2);
  assert.deepEqual(o.simplesRate(50000000), { band: 3, nominal: 9.5, effective: 6.73, over: false });
  assert.equal(o.simplesRate(50000000, 'II').effective, 7.23);
  assert.equal(o.simplesRate(480000001).over, true);
  const rev = new Map();
  for (let m = 1; m <= 12; m++) rev.set(`2025-${String(m).padStart(2, '0')}`, 4000000);
  rev.set('2026-01', 5000000);
  const r = o.rbt12For(rev, '2026-01');
  assert.deepEqual(r, { total: 48000000, rule: 'normal', filled: 12, missing: 0 });
  const jan = o.simplesMonth(rev, '2026-01');
  assert.equal(jan.rate.band, 3);
  assert.equal(jan.das, Math.round((5000000 * jan.rate.effective) / 100));
  assert.equal(o.rbt12For(rev, '2026-02').missing, 0);
  assert.equal(o.rbt12For(new Map([['2026-11', 1]]), '2026-12').missing, 11);
  const nova = new Map([['2026-09', 1000000], ['2026-10', 2000000], ['2026-11', 3000000], ['2026-12', 500000]]);
  assert.deepEqual(o.rbt12For(nova, '2026-12', '2026-09'), { total: 24000000, rule: 'proporcional', filled: 3, missing: 0 });
  assert.deepEqual(o.rbt12For(nova, '2026-09', '2026-09'), { total: 12000000, rule: 'primeiro', filled: 0, missing: 0 });
  assert.equal(o.yearToDate(nova, '2026-11'), 6000000);
});

test('provisão: 13º, férias com o terço e FGTS; meses que contam', () => {
  assert.deepEqual(o.monthlyProvision(300000), { thirteenth: 25000, vacation: 33333, fgts: 4667, total: 63000 });
  assert.equal(o.monthsInYear(null, '2026-12'), 12);
  assert.equal(o.monthsInYear('2026-03-10', '2026-12'), 10);
  assert.equal(o.monthsInYear('2026-03-20', '2026-12'), 9, 'contratado depois do dia 16 começa no mês seguinte');
  assert.equal(o.monthsInYear('2024-05-02', '2026-04'), 4);
  assert.equal(o.monthsInYear('2027-01-05', '2026-12'), 0);
  assert.equal(o.vacationMonths('2025-06-05', '2026-12'), 7);
  assert.equal(o.vacationMonths('2025-06-05', '2026-05'), 12);
  assert.equal(o.vacationMonths('2026-12-20', '2026-12'), 0);
});

test('banco de horas: lê duração, compensa da mais antiga e avisa o prazo de 180 dias', () => {
  assert.equal(o.parseDuration('2:30'), 150);
  assert.equal(o.parseDuration('2h'), 120);
  assert.equal(o.parseDuration('2h30'), 150);
  assert.equal(o.parseDuration('1,5'), 90);
  assert.equal(o.parseDuration('45min'), 45);
  assert.equal(o.parseDuration('2:75'), null);
  assert.equal(o.parseDuration('abc'), null);
  assert.equal(o.parseDuration(''), null);
  assert.equal(o.minutesText(150), '2h30');
  assert.equal(o.minutesText(-60), '−1h');
  const b = o.hourBank([
    { id: 1, day: '2026-01-01', minutes: 120 }, { id: 2, day: '2026-12-01', minutes: 60 }, { id: 3, day: '2026-12-10', minutes: -60 },
  ], '2026-12-18');
  assert.deepEqual([b.balance, b.expired, b.soon], [120, 60, 0]);
  const soon = o.hourBank([{ id: 1, day: '2026-07-01', minutes: 90 }], '2026-12-18');
  assert.deepEqual([soon.balance, soon.soon, soon.soonDay], [90, 90, '2026-12-28']);
  const debt = o.hourBank([{ id: 1, day: '2026-12-01', minutes: -60 }, { id: 2, day: '2026-12-02', minutes: 90 }], '2026-12-18');
  assert.equal(debt.balance, 30);
  assert.equal(o.hourBank([{ id: 1, day: '2026-12-01', minutes: -45 }], '2026-12-18').balance, -45);
});

test('relógio de luz: gasto por dia, aviso de gasto alto e conta estimada', () => {
  const rs = [['2026-12-01', 1000], ['2026-12-02', 1050], ['2026-12-03', 1100], ['2026-12-04', 1150], ['2026-12-05', 1250]].map(([day, reading]) => ({ day, reading }));
  const s = o.energyStats(rs, 0.9);
  assert.equal(s.intervals.length, 4);
  assert.equal(s.intervals[0].perDay, 100, 'o mais novo primeiro');
  assert.equal(s.usual, 50);
  assert.equal(s.high, true);
  assert.equal(s.upPct, 100);
  assert.equal(s.perDay, 62.5);
  assert.equal(s.monthKwh, 1875);
  assert.equal(s.monthCents, 168750);
  assert.equal(o.energyStats(rs.slice(0, 4)).high, false);
  assert.equal(o.energyStats([]).perDay, null);
  assert.equal(o.parseTariff('0,95432'), 0.95432);
  assert.ok(Number.isNaN(o.parseTariff('abc')));
  assert.equal(o.parseTariff(''), null);
  assert.equal(o.parseReading('12.345,6'), 12345.6);
  assert.equal(o.parseReading('12345'), 12345);
  assert.equal(o.parseReading('-1'), null);
});

test('seguros e chaves: vencimento, renovação e quem está com cada chave', () => {
  assert.equal(o.policyStatus({ starts_on: '2026-01-01', ends_on: '2027-01-01' }, '2026-12-18').state, 'vence');
  assert.equal(o.policyStatus({ starts_on: '2026-01-01', ends_on: '2027-06-01' }, '2026-12-18').state, 'ok');
  assert.equal(o.policyStatus({ starts_on: '2025-01-01', ends_on: '2026-01-01' }, '2026-12-18').state, 'vencido');
  assert.equal(o.policyStatus({ starts_on: '2027-01-01', ends_on: '2028-01-01' }, '2026-12-18').state, 'futuro');
  assert.equal(o.sameDayNextYear('2027-02-28'), '2028-02-28');
  assert.equal(o.sameDayNextYear('2028-02-29'), '2029-02-28');
  const k = { id: 1, copies: 2, label: 'Porta da frente' };
  const hs = [{ key_id: 1, person: 'Bruno', given_on: '2026-01-01', returned_on: null }, { key_id: 1, person: 'Carla', given_on: '2025-01-01', returned_on: '2025-06-01' }];
  assert.deepEqual([o.keyStatus(k, hs).out, o.keyStatus(k, hs).inShop, o.keyStatus(k, hs).missing], [1, 1, false]);
  assert.equal(o.keyStatus({ ...k, copies: 1 }, [...hs, { key_id: 1, person: 'Davi', given_on: '2026-02-01', returned_on: null }]).missing, true);
  const byP = o.keysByPerson([k], hs, (s) => s.toLowerCase());
  assert.deepEqual(byP, [{ person: 'Bruno', keys: [{ label: 'Porta da frente', since: '2026-01-01' }] }]);
});
