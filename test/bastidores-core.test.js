'use strict';
// Décima sexta rodada, só as contas (sem banco): temperatura, fracionados, checklist, escala, maquininhas, consumo interno,
// empréstimos, meta de vendas, retiradas e rateio.
const test = require('node:test');
const assert = require('node:assert/strict');
const b = require('../src/core/backstage');
const { addDays } = require('../src/core/payterms');

test('datas: segunda da semana, meses somados no último dia e porcentagem', () => {
  assert.equal(b.mondayOf('2026-12-18'), '2026-12-14');
  assert.equal(b.mondayOf('2026-12-14'), '2026-12-14');
  assert.equal(b.mondayOf('2026-12-20'), '2026-12-14', 'domingo é o fim da semana');
  assert.equal(b.addMonthsDay('2026-01-31', 1), '2026-02-28');
  assert.equal(b.addMonthsDay('2026-11-15', 3), '2027-02-15');
  assert.equal(b.daysInMonth('2028-02'), 29);
  assert.equal(b.parsePct(''), null);
  assert.equal(b.parsePct('2,99'), 2.99);
  assert.equal(b.parsePct('3%'), 3);
  assert.ok(Number.isNaN(b.parsePct('31')));
  assert.equal(b.parsePct('60', 100), 60);
  assert.ok(Number.isNaN(b.parsePct('abc')));
});

test('temperatura: ler o número, fora da faixa e a planilha do mês', () => {
  assert.equal(b.parseTemp('4'), 4);
  assert.equal(b.parseTemp('4,5'), 4.5);
  assert.equal(b.parseTemp('-18'), -18);
  assert.equal(b.parseTemp('−18 °C'), -18);
  assert.equal(b.parseTemp(''), null);
  assert.ok(Number.isNaN(b.parseTemp('50')));
  assert.ok(Number.isNaN(b.parseTemp('frio')));
  const gel = { id: 1, min_temp: 0, max_temp: 5, created_at: '2026-12-10 12:00:00' };
  assert.equal(b.tempStatus(gel, 4), 'ok');
  assert.equal(b.tempStatus(gel, 7), 'alta');
  assert.equal(b.tempStatus(gel, -1), 'baixa');
  assert.equal(b.tempStatus({ min_temp: null, max_temp: -18 }, -30), 'ok');
  const readings = [
    { unit_id: 1, day: '2026-12-10', period: 'manha', temp: 3 }, { unit_id: 1, day: '2026-12-10', period: 'tarde', temp: 8 },
    { unit_id: 1, day: '2026-12-12', period: 'manha', temp: 4 }, { unit_id: 2, day: '2026-12-12', period: 'manha', temp: 4 },
  ];
  const m = b.coldMonth(gel, readings, '2026-12', '2026-12-13');
  assert.equal(m.days.length, 31);
  assert.equal(m.total, 3);
  assert.equal(m.out, 1);
  assert.equal(m.missing, 2, 'dias 11 e 13; antes do cadastro não conta');
  assert.equal(m.days[9].cells.tarde.status, 'alta');
  assert.equal(m.days[20].future, true);
});

test('fracionados: a validade é o dia mais os dias depois de aberto', () => {
  assert.equal(b.fractionExpiry('2026-12-18', 3), '2026-12-21');
  assert.equal(b.fractionExpiry('2026-12-30', 5), '2027-01-04');
});

test('checklist: o dia de hoje e os últimos dias sem contar itens criados depois', () => {
  const items = [
    { id: 1, moment: 'abertura', text: 'Luzes', created_at: '2026-12-01 12:00:00' },
    { id: 2, moment: 'abertura', text: 'Troco', created_at: '2026-12-17 12:00:00' },
    { id: 3, moment: 'fechamento', text: 'Alarme', created_at: '2026-12-01 12:00:00', archived_at: '2026-12-18 12:00:00' },
  ];
  const marks = [{ item_id: 1, day: '2026-12-18', done_by: 'Ana' }, { item_id: 3, day: '2026-12-16', done_by: 'Bia' }];
  const d = b.checklistDay(items.filter((i) => !i.archived_at), marks.filter((m) => m.day === '2026-12-18'));
  assert.equal(d.abertura.done, 1);
  assert.equal(d.abertura.total, 2);
  assert.equal(d.abertura.items[0].doneBy, 'Ana');
  assert.equal(d.fechamento.total, 0);
  const h = b.checklistHistory(items, marks, '2026-12-18', 4);
  assert.deepEqual(h.map((r) => r.day), ['2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15']);
  assert.equal(h[0].fechamento.total, 0, 'tirado hoje não conta hoje');
  assert.equal(h[2].abertura.total, 1, 'o item do dia 17 não conta no dia 16');
  assert.equal(h[2].fechamento.done, 1);
  assert.deepEqual(h[1].abertura.missing, ['Luzes', 'Troco']);
});

test('escala: hora, turno que passa da meia-noite e os avisos', () => {
  assert.equal(b.parseTime('8'), '08:00');
  assert.equal(b.parseTime('8h30'), '08:30');
  assert.equal(b.parseTime('15:20'), '15:20');
  assert.equal(b.parseTime(''), null);
  assert.equal(b.parseTime('25:00'), '');
  assert.equal(b.parseTime('oito'), '');
  assert.equal(b.shiftHours('22:00', '06:00'), 8);
  assert.equal(b.shiftHours('07:00', '15:20'), 8.33);
  const monday = '2026-12-14';
  const shifts = [];
  for (let i = 0; i < 6; i++) shifts.push({ person: 'Maria', day: addDays(monday, i), starts: '07:00', ends: '15:00', off: 0 });
  shifts.push({ person: 'Maria', day: '2026-12-20', starts: null, ends: null, off: 1 });
  shifts.push({ person: 'João', day: '2026-12-14', starts: '12:00', ends: '23:00', off: 0 });
  shifts.push({ person: 'João', day: '2026-12-15', starts: '07:00', ends: '15:00', off: 0 });
  for (const day of ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']) shifts.push({ person: 'João', day, starts: '08:00', ends: '16:00', off: 0 });
  shifts.push({ person: 'Outra semana', day: '2026-12-21', starts: '08:00', ends: '16:00', off: 0 });
  const plan = b.weekPlan(shifts, monday);
  assert.equal(plan.days.length, 7);
  assert.equal(plan.days[0].name, 'Segunda');
  assert.equal(plan.people.length, 2);
  const maria = plan.people.find((p) => p.person === 'Maria');
  assert.equal(maria.hours, 48);
  assert.equal(maria.offDays, 1);
  assert.match(maria.warnings[0], /48 horas na semana, mais que 44/);
  const joao = plan.people.find((p) => p.person === 'João');
  assert.ok(joao.warnings.some((w) => /turno de 11 horas em segunda/.test(w)), joao.warnings.join(';'));
  assert.ok(joao.warnings.some((w) => /só 8 horas de descanso antes de terça/.test(w)), joao.warnings.join(';'));
  assert.ok(joao.warnings.includes('trabalha os 7 dias, sem folga'));
  assert.equal(plan.days[6].shifts[0].person, 'João', 'quem trabalha vem antes de quem folga');
});

test('maquininhas: custo do mês, a mais barata, a que não aceita um tipo e quanto cai de uma venda', () => {
  const a = { name: 'A', debit_pct: 1, credit_pct: 3, installment_pct: 5, pix_pct: 0, monthly_cents: 0 };
  const bb = { name: 'B', debit_pct: 0.8, credit_pct: 2.5, installment_pct: null, pix_pct: 0, monthly_cents: 3990 };
  const c = { name: 'C', debit_pct: 2, credit_pct: 4, installment_pct: 6, pix_pct: 1, monthly_cents: 0 };
  const vol = { debit: 1000000, credit: 500000, installment: 0, pix: 300000 };
  const ca = b.machineCost(a, vol);
  assert.equal(ca.fees, 10000 + 15000);
  assert.equal(ca.pct, 1.39);
  const rank = b.rankMachines([a, bb, c], vol);
  assert.deepEqual(rank.map((r) => r.m.name), ['B', 'A', 'C']);
  assert.equal(rank[0].total, 8000 + 12500 + 3990);
  assert.equal(rank[0].best, true);
  assert.equal(rank[1].extra, 25000 - 24490);
  const withInst = b.rankMachines([a, bb], { ...vol, installment: 100000 });
  assert.equal(withInst[1].m.name, 'B', 'não aceita parcelado e o parcelado foi usado: vai para o fim');
  assert.equal(withInst[1].missing, true);
  assert.equal(withInst[1].extra, null);
  assert.equal(b.saleNet(10000, 2.99), 9701);
  assert.equal(b.saleNet(10000, null), null);
});

test('consumo interno: total, por motivo, produtos e comparação com o mês anterior', () => {
  const rows = [
    { product_id: 1, name: 'Detergente', unit: 'unidade', qty: 3, unit_cents: 250, reason: 'limpeza' },
    { product_id: 1, name: 'Detergente', unit: 'unidade', qty: 1, unit_cents: 250, reason: 'limpeza' },
    { product_id: null, name: 'Café', unit: 'pacote', qty: 2, unit_cents: 1800, reason: 'copa' },
    { product_id: null, name: 'Sacola', unit: 'unidade', qty: 100, unit_cents: null, reason: 'embalagem' },
  ];
  const r = b.useReport(rows, '2026-12', [{ qty: 1, unit_cents: 3000, reason: 'copa', name: 'x', unit: 'u' }]);
  assert.equal(r.total, 1000 + 3600);
  assert.equal(r.noPrice, 1);
  assert.equal(r.change, 53.3);
  assert.deepEqual(r.byReason.map((x) => x.reason), ['copa', 'limpeza', 'embalagem']);
  assert.equal(r.top[0].name, 'Café');
  assert.equal(r.top[1].qty, 4);
  assert.equal(r.top[2].noPrice, 1);
});

test('empréstimos: taxa de verdade, quitar hoje, parcelas vencidas e quitado', () => {
  const rate = b.loanRate(1000000, 94560, 12);
  assert.ok(Math.abs(rate - 0.02) < 0.0002, String(rate));
  assert.equal(b.loanRate(1000000, 100000, 5), null, 'parcelas somam menos que o recebido');
  assert.equal(b.loanRate(120000, 10000, 12), 0);
  const l = { principal_cents: 1000000, installment_cents: 94560, installments: 12, first_due: '2026-10-10', paid_count: 1 };
  const s = b.loanStatus(l, '2026-12-18');
  assert.equal(s.rate, 2);
  assert.equal(s.yearRate, 26.83);
  assert.equal(s.total, 1134720);
  assert.equal(s.interest, 134720);
  assert.equal(s.left, 11);
  assert.equal(s.remaining, 1040160);
  assert.equal(s.nextDue, '2026-11-10');
  assert.equal(s.overdue, 2, 'as de novembro e dezembro já venceram');
  assert.ok(s.payoff < s.remaining && s.payoff > 900000);
  const done = b.loanStatus({ ...l, paid_count: 12 }, '2026-12-18');
  assert.equal(done.done, true);
  assert.equal(done.nextDue, null);
  assert.equal(done.payoff, null);
  assert.equal(done.lastDue, '2027-09-10');
});

test('meta de vendas: quanto falta por dia e a previsão no ritmo', () => {
  const sales = [{ day: '2026-12-01', amount_cents: 400000 }, { day: '2026-12-02', amount_cents: 0 }, { day: '2026-12-17', amount_cents: 500000 }];
  const p = b.goalProgress({ goal: 10000000, sales, month: '2026-12', today: '2026-12-18' });
  assert.equal(p.sold, 900000);
  assert.equal(p.pct, 9);
  assert.equal(p.daysLeft, 14, 'de 18 a 31, contando hoje sem venda anotada');
  assert.equal(p.perDay, Math.ceil(9100000 / 14));
  assert.equal(p.avg, 450000, 'dia com zero não entra na média');
  assert.equal(p.forecast, 900000 + 450000 * 14);
  assert.equal(p.reached, false);
  const past = b.goalProgress({ goal: 100, sales: [{ day: '2026-11-03', amount_cents: 200 }], month: '2026-11', today: '2026-12-18' });
  assert.equal(past.reached, true);
  assert.equal(past.daysLeft, 0);
  assert.equal(past.perDay, null);
  const none = b.goalProgress({ goal: null, sales: [], month: '2027-01', today: '2026-12-18' });
  assert.equal(none.future, true);
  assert.equal(none.pct, null);
  assert.equal(none.forecast, null);
});

test('retiradas: um total por mês, o atual primeiro', () => {
  const rows = [{ drawn_on: '2026-12-05', amount_cents: 300000 }, { drawn_on: '2026-12-15', amount_cents: 100000 }, { drawn_on: '2026-10-01', amount_cents: 50000 }];
  const m = b.drawMonths(rows, '2026-12', 4);
  assert.deepEqual(m.map((x) => x.month), ['2026-12', '2026-11', '2026-10', '2026-09']);
  assert.deepEqual(m.map((x) => x.cents), [400000, 0, 50000, 0]);
  assert.equal(m[0].count, 2);
});

test('rateio: divide sem perder centavo e escolhe os pesos', () => {
  const stores = [{ id: 1, name: 'Centro' }, { id: 2, name: 'Bairro' }, { id: 3, name: 'Praia' }];
  const igual = b.splitByWeights(10000, b.splitWeights('igual', stores, new Map(), new Map()));
  assert.deepEqual(igual.map((p) => p.cents), [3334, 3333, 3333]);
  assert.equal(igual.reduce((t, p) => t + p.cents, 0), 10000);
  const pcts = new Map([[1, 50], [2, 30], [3, 20]]);
  assert.deepEqual(b.splitByWeights(99999, b.splitWeights('percentual', stores, pcts, new Map())).map((p) => p.cents), [49999, 30000, 20000]);
  assert.equal(b.splitWeights('vendas', stores, pcts, new Map()), null, 'sem vendas não dá para dividir pelas vendas');
  const byS = b.splitByWeights(1000, b.splitWeights('vendas', stores, pcts, new Map([[1, 300], [2, 100]])));
  assert.deepEqual(byS.map((p) => [p.cents, p.pct]), [[750, 75], [250, 25], [0, 0]]);
  const tot = b.splitTotals([{ shares: JSON.stringify(byS) }, { shares: JSON.stringify(igual) }], stores);
  assert.deepEqual(tot.map((x) => x.cents), [750 + 3334, 250 + 3333, 3333]);
});
