'use strict';
// Contas da décima sétima rodada, sem banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../src/core/workday');

test('divisão em centavos sempre fecha o total e o aniversário é lido como dia/mês', () => {
  assert.deepEqual(w.splitCents(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(w.splitCents(1000, [8, 0, 2]), [800, 0, 200]);
  assert.deepEqual(w.splitCents(500, [0, 0]), [0, 0]);
  for (const total of [1, 99, 12345]) assert.equal(w.splitCents(total, [3, 7, 11.5]).reduce((t, x) => t + x, 0), total);
  assert.equal(w.parseBirthday('7/5'), '05-07');
  assert.equal(w.parseBirthday('29/02/1988'), '02-29');
  assert.equal(w.parseBirthday('1990-12-31'), '12-31');
  assert.equal(w.parseBirthday(''), null);
  assert.ok(Number.isNaN(w.parseBirthday('31/04')));
  assert.ok(Number.isNaN(w.parseBirthday('amanhã')));
  assert.equal(w.personKey('  José  da Silva '), w.personKey('jose da silva'));
});

test('cartão fidelidade: pontos sem arredondar para cima, saldo, quem pode trocar e aniversários', () => {
  assert.equal(w.pointsFor(4590, 1000), 4);
  assert.equal(w.pointsFor(999, 1000), 0);
  assert.equal(w.pointsFor(0, 1000), 0);
  const entries = [
    { kind: 'compra', points: 6, amount_cents: 6000, created_at: '2026-12-01 10:00:00' },
    { kind: 'compra', points: 5, amount_cents: 5500, created_at: '2026-12-10 10:00:00' },
    { kind: 'resgate', points: -10, amount_cents: null, created_at: '2026-12-11 10:00:00' },
  ];
  const b = w.loyaltyBalance(entries, 10);
  assert.deepEqual([b.points, b.spent, b.rewards, b.ready, b.missing, b.last], [1, 11500, 1, false, 9, '2026-12-10 10:00:00']);
  assert.equal(w.loyaltyBalance(entries.slice(0, 2), 10).ready, true);
  const bd = w.upcomingBirthdays([{ name: 'Ana', birthday: '12-18' }, { name: 'Bia', birthday: '01-02' }, { name: 'Caio', birthday: '06-01' }, { name: 'Davi', birthday: null }], '2026-12-18', 15);
  assert.deepEqual(bd.map((x) => [x.c.name, x.inDays]), [['Ana', 0]], 'Bia faz em 15 dias, fora da janela de 15 dias que começa hoje');
  assert.deepEqual(w.upcomingBirthdays([{ name: 'Bia', birthday: '01-02' }], '2026-12-18', 30).map((x) => x.day), ['2027-01-02']);
  assert.deepEqual(w.upcomingBirthdays([{ name: 'Leap', birthday: '02-29' }], '2027-02-20', 15).map((x) => x.day), ['2027-02-28'], 'fora do ano bissexto conta no dia 28');
});

test('adiantamentos e comissões por pessoa', () => {
  const adv = w.advancesByPerson([
    { person: 'Ana', amount_cents: 20000, given_on: '2026-12-05', settled_on: null },
    { person: 'ana ', amount_cents: 5000, given_on: '2026-11-20', settled_on: null },
    { person: 'Bruno', amount_cents: 10000, given_on: '2026-12-02', settled_on: '2026-12-10' },
    { person: 'Caio', amount_cents: 10000, given_on: '2026-10-02', settled_on: '2026-10-30' },
  ], '2026-12');
  assert.deepEqual(adv.map((p) => [p.person, p.open, p.openCount, p.month]), [['Ana', 25000, 2, 20000], ['Bruno', 0, 0, 10000]]);
  const rep = w.commissionReport([
    { person: 'Ana', amount_cents: 100000, pct: 3 }, { person: 'Bruno', amount_cents: 50000, pct: 5 }, { person: 'ANA', amount_cents: 33333, pct: 3 },
  ]);
  assert.deepEqual(rep.rows.map((r) => [r.person, r.sold, r.commission, r.count]), [['Ana', 133333, 4000, 2], ['Bruno', 50000, 2500, 1]]);
  assert.deepEqual([rep.sold, rep.commission], [183333, 6500]);
});

test('férias: quem está fora, quem sai junto e os dias por ano', () => {
  const v = [
    { id: 1, person: 'Ana', store_id: 1, starts_on: '2026-12-10', ends_on: '2026-12-29' },
    { id: 2, person: 'Bruno', store_id: 1, starts_on: '2026-12-28', ends_on: '2027-01-06' },
    { id: 3, person: 'Caio', store_id: 2, starts_on: '2026-12-20', ends_on: '2026-12-30' },
    { id: 4, person: 'Davi', store_id: 1, starts_on: '2026-06-01', ends_on: '2026-06-30' },
  ];
  const p = w.vacationPlan(v, '2026-12-18');
  assert.deepEqual(p.away.map((r) => [r.v.person, r.days, r.overlaps]), [['Ana', 20, ['Bruno']]]);
  assert.deepEqual(p.next.map((r) => [r.v.person, r.startsIn, r.overlaps]), [['Caio', 2, []], ['Bruno', 10, ['Ana']]], 'outra loja não conta como junto');
  assert.deepEqual(p.past.map((r) => r.v.person), ['Davi']);
  assert.deepEqual(w.vacationDaysInYear(v, '2026'), [{ person: 'Ana', days: 20 }, { person: 'Bruno', days: 4 }, { person: 'Caio', days: 11 }, { person: 'Davi', days: 30 }]);
  assert.deepEqual(w.vacationDaysInYear(v, '2027'), [{ person: 'Bruno', days: 6 }]);
});

test('veículo: consumo entre tanques cheios, custo por km, aviso de queda e quilometragem que não volta', () => {
  const logs = [
    { id: 1, kind: 'abastecimento', day: '2026-10-01', odometer: 10000, liters: 40, amount_cents: 24000, full_tank: 1 },
    { id: 2, kind: 'abastecimento', day: '2026-10-10', odometer: 10200, liters: 10, amount_cents: 6000, full_tank: 0 },
    { id: 3, kind: 'abastecimento', day: '2026-10-20', odometer: 10500, liters: 40, amount_cents: 24000, full_tank: 1 },
    { id: 4, kind: 'manutencao', day: '2026-11-01', odometer: null, liters: null, amount_cents: 35000, full_tank: 0 },
    { id: 5, kind: 'abastecimento', day: '2026-11-10', odometer: 11000, liters: 50, amount_cents: 30000, full_tank: 1 },
    { id: 6, kind: 'abastecimento', day: '2026-12-01', odometer: 11300, liters: 50, amount_cents: 30000, full_tank: 1 },
  ];
  const s = w.vehicleStats(logs, '2026-12-18');
  assert.deepEqual(s.fills.map((f) => f.kml), [10, 10, 6]);
  assert.equal(s.kml, 8.7, '1300 km com 150 litros nos últimos trechos');
  assert.equal(s.consumptionDrop, 31);
  assert.equal(s.km, 1300);
  assert.equal(s.spent, 149000);
  assert.equal(s.perKm, Math.round((149000 - 24000) / 1300));
  assert.equal(s.pricePerLiter, 600);
  assert.equal(s.lastOdo, 11300);
  assert.equal(w.vehicleStats([], '2026-12-18').kml, null);
  assert.equal(w.odometerFits(logs, '2026-12-10', 11400), true);
  assert.equal(w.odometerFits(logs, '2026-12-10', 11200), false);
  assert.equal(w.odometerFits(logs, '2026-10-15', 10600), false, 'maior que a leitura de um dia depois');
});

test('entregas: o que cobrar, o troco e o resumo do entregador', () => {
  assert.deepEqual(w.deliveryCharge({ order_cents: 12000, fee_cents: 800, payment: 'dinheiro', change_for_cents: 15000 }), { total: 12800, collect: 12800, change: 2200 });
  assert.deepEqual(w.deliveryCharge({ order_cents: 12000, fee_cents: 800, payment: 'pago', change_for_cents: null }), { total: 12800, collect: 0, change: 0 });
  assert.deepEqual(w.deliveryCharge({ order_cents: 5000, fee_cents: 0, payment: 'fiado' }).collect, 0);
  const sum = w.courierSummary([
    { courier: 'Zé', status: 'entregue', fee_cents: 800, order_cents: 10000, payment: 'dinheiro' },
    { courier: 'zé', status: 'entregue', fee_cents: 800, order_cents: 5000, payment: 'pix' },
    { courier: 'Zé', status: 'saiu', fee_cents: 800, order_cents: 5000, payment: 'dinheiro' },
    { courier: '', status: 'separando', fee_cents: 0, order_cents: 1000, payment: 'pago' },
    { courier: 'Zé', status: 'cancelada', fee_cents: 800, order_cents: 1000, payment: 'dinheiro' },
  ]);
  assert.deepEqual(sum.map((c) => [c.courier, c.count, c.done, c.fees, c.cash]), [['Zé', 3, 2, 1600, 10800], ['Sem entregador', 1, 0, 0, 0]]);
});

test('orçamentos para clientes: total com desconto, vencido e quantos viraram venda', () => {
  const t = w.customerQuoteTotal([{ qty: 2, unit_cents: 1990 }, { qty: 1.5, unit_cents: 3000 }], 500);
  assert.deepEqual(t, { sub: 8480, discount: 500, total: 7980, discountPct: 5.9 });
  assert.equal(w.customerQuoteTotal([{ qty: 1, unit_cents: 100 }], 999).total, 0);
  assert.equal(w.quoteState({ status: 'aberto', valid_until: '2026-12-17' }, '2026-12-18'), 'vencido');
  assert.equal(w.quoteState({ status: 'aberto', valid_until: '2026-12-18' }, '2026-12-18'), 'aberto');
  assert.equal(w.quoteState({ status: 'aceito', valid_until: '2026-12-01' }, '2026-12-18'), 'aceito');
  const c = w.quoteConversion([
    { status: 'aceito', valid_until: '2026-12-10', created_at: '2026-12-01 10:00:00', total_cents: 10000 },
    { status: 'recusado', valid_until: '2026-12-10', created_at: '2026-12-02 10:00:00', total_cents: 5000 },
    { status: 'aberto', valid_until: '2026-12-05', created_at: '2026-11-28 10:00:00', total_cents: 5000 },
    { status: 'aberto', valid_until: '2026-12-25', created_at: '2026-12-17 10:00:00', total_cents: 5000 },
    { status: 'aceito', valid_until: '2026-06-10', created_at: '2026-06-01 10:00:00', total_cents: 99999 },
  ], '2026-12-18');
  assert.deepEqual([c.count, c.decided, c.won, c.wonCents, c.pct], [4, 3, 1, 10000, 33.3]);
});

test('gorjetas: lê a lista, divide igual ou pelas horas e soma por pessoa', () => {
  assert.deepEqual(w.parseTipPeople('Ana 8\nBruno; 6,5\nCarla Souza: 4h'), [{ person: 'Ana', hours: 8 }, { person: 'Bruno', hours: 6.5 }, { person: 'Carla Souza', hours: 4 }]);
  assert.deepEqual(w.parseTipPeople('Ana, Bruno, Carla').map((p) => p.person), ['Ana', 'Bruno', 'Carla']);
  assert.equal(w.parseTipPeople(''), null);
  assert.equal(w.parseTipPeople('Ana 30'), null, 'mais de 24 horas');
  assert.equal(w.parseTipPeople('Ana\nana'), null, 'repetido');
  const people = [{ person: 'Ana', hours: 8 }, { person: 'Bruno', hours: 6.5 }, { person: 'Carla', hours: 4 }];
  const byHours = w.splitTips(10000, people, 'horas');
  assert.deepEqual(byHours.map((s) => s.cents), [4324, 3514, 2162]);
  assert.deepEqual(w.splitTips(10000, people, 'igual').map((s) => s.cents), [3334, 3333, 3333]);
  assert.equal(w.splitTips(10000, [{ person: 'Ana', hours: null }], 'horas'), null, 'pelas horas precisa das horas');
  assert.equal(w.splitTips(0, people, 'igual'), null);
  assert.deepEqual(w.tipsByPerson([{ shares: byHours }, { shares: [{ person: 'ana', cents: 100 }] }]).map((p) => [p.person, p.cents, p.days]),
    [['Ana', 4424, 2], ['Bruno', 3514, 1], ['Carla', 2162, 1]]);
});

test('uniformes: prazo de troca e devolução', () => {
  assert.deepEqual(w.gearStatus({ given_on: '2026-06-01', replace_days: 180, returned_on: null }, '2026-12-18'), { state: 'vencido', replaceOn: '2026-11-28', inDays: -20 });
  assert.equal(w.gearStatus({ given_on: '2026-07-01', replace_days: 180, returned_on: null }, '2026-12-18').state, 'logo');
  assert.equal(w.gearStatus({ given_on: '2026-12-01', replace_days: 180, returned_on: null }, '2026-12-18').state, 'uso');
  assert.equal(w.gearStatus({ given_on: '2026-01-01', replace_days: null, returned_on: null }, '2026-12-18').state, 'uso');
  assert.equal(w.gearStatus({ given_on: '2026-01-01', replace_days: 30, returned_on: '2026-02-01' }, '2026-12-18').state, 'devolvido');
});

test('pagamento da equipe: junta salário, comissão e gorjeta e desconta os adiantamentos até o fim do mês', () => {
  const rows = w.payMonth({
    salaries: [{ person: 'Ana', salary_cents: 200000 }, { person: 'Bruno', salary_cents: 180000 }],
    commissions: [{ person: 'ana', commission: 4000 }],
    tips: [{ person: 'Bruno', cents: 3514 }, { person: 'Carla', cents: 2162 }],
    advances: [
      { id: 1, person: 'Ana', amount_cents: 20000, given_on: '2026-12-05', settled_on: null },
      { id: 2, person: 'Ana', amount_cents: 5000, given_on: '2027-01-02', settled_on: null },
      { id: 3, person: 'Bruno', amount_cents: 9000, given_on: '2026-12-01', settled_on: '2026-12-10' },
    ],
    closings: [{ person: 'Bruno', net_cents: 183514 }],
    month: '2026-12',
  });
  assert.deepEqual(rows.map((r) => [r.person, r.salary, r.commission, r.tips, r.advances, r.net, r.advanceIds]), [
    ['Ana', 200000, 4000, 0, 20000, 184000, [1]],
    ['Bruno', 180000, 0, 3514, 0, 183514, []],
    ['Carla', 0, 0, 2162, 0, 2162, []],
  ]);
});
