'use strict';
// Contas da vigésima primeira rodada, sem banco nem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/core/people');
const { SCREENS } = require('../src/core/screens');

test('datas: dias entre, somar dias e somar meses no fim do mês', () => {
  assert.equal(m.daysBetween('2026-12-21', '2027-01-20'), 30);
  assert.equal(m.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(m.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(m.addMonths('2026-12-21', 12), '2027-12-21');
  assert.equal(m.addMonths('2026-03-15', -12), '2025-03-15');
});

test('achados e perdidos: guardado, passou do prazo, devolvido e com destino', () => {
  assert.deepEqual(m.lostStatus({ found_on: '2026-12-01' }, '2026-12-21', 30), { state: 'guardado', left: 10 });
  assert.deepEqual(m.lostStatus({ found_on: '2026-11-01' }, '2026-12-21', 30), { state: 'prazo', left: -20 });
  assert.equal(m.lostStatus({ found_on: '2026-11-01', returned_on: '2026-11-05' }, '2026-12-21').state, 'devolvido');
  assert.equal(m.lostStatus({ found_on: '2026-11-01', outcome: 'doado' }, '2026-12-21').state, 'doado');
});

test('sorteio: cupons por valor, faixa de números e ganhador pelo número sorteado', () => {
  assert.equal(m.couponsFor(12000, 5000), 2);
  assert.equal(m.couponsFor(4999, 5000), 0);
  assert.equal(m.couponsFor(0, null), 1, 'sem valor por cupom, uma participação vale um cupom');
  assert.equal(m.couponsFor(100000000, 100), 1000, 'no máximo 1000 cupons');
  const entries = [{ id: 1, coupons: 2 }, { id: 2, coupons: 1, canceled_at: '2026-12-20' }, { id: 3, coupons: 3 }, { id: 4, coupons: 0 }];
  assert.deepEqual(m.couponRanges(entries), [{ id: 1, from: 1, to: 2 }, { id: 3, from: 3, to: 5 }]);
  assert.deepEqual([0, 1, 2, 4].map((t) => m.drawWinner(entries, t).entry.id), [1, 1, 3, 3]);
  assert.deepEqual(m.drawWinner(entries, 2), { entry: entries[2], number: 3, total: 5 });
  assert.equal(m.drawWinner(entries, 5), null);
  assert.equal(m.drawWinner(entries, -1), null);
  assert.equal(m.drawWinner([], 0), null);
  assert.match(m.raffleWinnerText({ shop: 'Mercadinho', customer: 'Dona Rosa', prize: 'Cesta de Natal', title: 'Natal premiado' }), /Dona Rosa.*Mercadinho.*"Natal premiado".*Cesta de Natal/);
});

test('reuniões: situação da tarefa e o texto da ata', () => {
  assert.equal(m.taskState({ due_on: '2026-12-20' }, '2026-12-21'), 'atrasada');
  assert.equal(m.taskState({ due_on: '2026-12-21' }, '2026-12-21'), 'hoje');
  assert.equal(m.taskState({ due_on: '2026-12-22' }, '2026-12-21'), 'aberta');
  assert.equal(m.taskState({}, '2026-12-21'), 'aberta');
  assert.equal(m.taskState({ due_on: '2026-12-01', done_on: '2026-12-02' }, '2026-12-21'), 'feita');
  const text = m.meetingText({
    shop: 'Mercadinho', meeting: { title: 'Reunião de dezembro', held_on: '2026-12-21', attendees: 'Ana, Bruno', minutes: 'Inventário no domingo.' },
    tasks: [{ what: 'Comprar etiquetas', who: 'Bruno', due_on: '2026-12-23' }, { what: 'Limpar câmara', done_on: '2026-12-21' }], brDay: (d) => d.split('-').reverse().join('/'),
  });
  assert.match(text, /^Reunião da Mercadinho: Reunião de dezembro \(21\/12\/2026\)/);
  assert.match(text, /Presentes: Ana, Bruno/);
  assert.match(text, /- Comprar etiquetas \(Bruno\), até 23\/12\/2026/);
  assert.match(text, /- Limpar câmara \[feita\]/);
});

test('vagas: contagem por etapa e o texto para divulgar', () => {
  const c = m.stageCounts([{ stage: 'recebido' }, { stage: 'entrevista' }, { stage: 'entrevista' }, { stage: 'xx' }]);
  assert.equal(c.recebido, 1);
  assert.equal(c.entrevista, 2);
  assert.equal(c.aprovado, 0);
  const ad = m.jobAdText({ shop: 'Mercadinho', job: { title: 'Operador de caixa', kind: 'clt', salary_cents: 180000, hours: '7h às 15h20', description: 'Experiência com caixa.' }, brl: (x) => `R$ ${x / 100}` });
  assert.match(ad, /Vaga na Mercadinho: Operador de caixa\nTipo: Carteira assinada \(CLT\)\nSalário: R\$ 1800\nHorário: 7h às 15h20/);
});

test('ideias: abertas primeiro, as mais votadas no alto', () => {
  const s = m.sortIdeas([{ id: 1, status: 'feita', votes: 9 }, { id: 2, status: 'nova', votes: 1 }, { id: 3, status: 'avaliando', votes: 3 }, { id: 4, status: 'nova', votes: 1 }]);
  assert.deepEqual(s.map((i) => i.id), [3, 4, 2, 1]);
});

test('procedimentos: passos a partir do texto e quem leu a versão atual', () => {
  assert.deepEqual(m.procedureSteps('1. Contar o dinheiro\n\n2) Tirar a sangria\n- Guardar no cofre\n  Assinar o livro  '), ['Contar o dinheiro', 'Tirar a sangria', 'Guardar no cofre', 'Assinar o livro']);
  assert.deepEqual(m.procedureSteps('   \n'), []);
  const people = [{ id: 1, name: 'Ana' }, { id: 2, name: 'Bruno' }, { id: 3, name: 'Carla' }];
  const who = m.procedureReaders(people, [{ user_id: 1, version: 2 }, { user_id: 2, version: 1 }], 2);
  assert.deepEqual(who.read.map((p) => p.name), ['Ana']);
  assert.deepEqual(who.pending.map((p) => p.name), ['Bruno', 'Carla'], 'quem leu a versão antiga precisa ler de novo');
});

test('vales: desconto de até 6% no vale-transporte, vale-refeição e dias úteis do mês', () => {
  // R$ 1.800 de salário, 2 passagens de R$ 5 por dia, 22 dias: VT de R$ 220, desconto de R$ 108 (6%), a loja paga R$ 112.
  const c = m.benefitCost({ salary_cents: 180000, fare_cents: 500, trips_per_day: 2, meal_day_cents: 2000, meal_discount_pct: 10 }, 22);
  assert.deepEqual([c.vt, c.vtDiscount, c.vtStore, c.meal, c.mealDiscount, c.mealStore, c.store, c.discount], [22000, 10800, 11200, 44000, 4400, 39600, 50800, 15200]);
  // Salário alto: o desconto nunca passa do próprio vale.
  const alto = m.benefitCost({ salary_cents: 1000000, fare_cents: 500, trips_per_day: 2 }, 10);
  assert.deepEqual([alto.vt, alto.vtDiscount, alto.vtStore], [10000, 10000, 0]);
  assert.equal(m.benefitCost({ salary_cents: 180000, fare_cents: 500, trips_per_day: 2, vt_opt_out: 1 }, 22).vt, 0);
  // Dezembro de 2026: 31 dias, 4 domingos (6, 13, 20, 27), 4 sábados, Natal na sexta 25.
  assert.equal(m.workdaysIn('2026-12', true), 27);
  assert.equal(m.workdaysIn('2026-12', false), 23);
  assert.equal(m.workdaysIn('2026-12', true, new Set(['2026-12-25'])), 26);
  assert.equal(m.workdaysIn('2026-12', true, new Set(['12-25', '12-24'])), 25);
});

test('advertências e elogios: contagem dos últimos 12 meses por pessoa', () => {
  const rows = [
    { person: 'Bruno', day: '2026-12-01', kind: 'verbal' }, { person: 'bruno ', day: '2026-11-01', kind: 'escrita' }, { person: 'Bruno', day: '2025-11-01', kind: 'escrita' },
    { person: 'Carla', day: '2026-10-10', kind: 'elogio' },
  ];
  const s = m.staffNoteSummary(rows, '2026-12-21');
  assert.deepEqual(s.map((p) => [p.person, p.elogio, p.verbal, p.escrita, p.suspensao, p.last]), [['Bruno', 0, 1, 1, 0, '2026-12-01'], ['Carla', 1, 0, 0, 0, '2026-10-10']]);
});

test('exames: validade, situação e o último de cada pessoa', () => {
  assert.equal(m.examExpiry({ kind: 'periodico', done_on: '2026-01-31' }), '2027-01-31');
  assert.equal(m.examExpiry({ kind: 'admissional', done_on: '2026-01-31', valid_months: 1 }), '2026-02-28');
  assert.equal(m.examExpiry({ kind: 'demissional', done_on: '2026-01-31' }), null);
  assert.deepEqual(m.examStatus({ kind: 'periodico', expires_on: '2026-12-20' }, '2026-12-21'), { state: 'vencido', left: -1 });
  assert.deepEqual(m.examStatus({ kind: 'periodico', expires_on: '2027-01-10' }, '2026-12-21'), { state: 'vence', left: 20 });
  assert.equal(m.examStatus({ kind: 'periodico', expires_on: '2027-06-01' }, '2026-12-21').state, 'valido');
  assert.equal(m.examStatus({ kind: 'demissional' }, '2026-12-21').state, 'desligado');
  const latest = m.latestExams([{ id: 1, person: 'Bruno', done_on: '2025-01-01' }, { id: 2, person: 'bruno', done_on: '2026-01-01' }, { id: 3, person: 'Ana', done_on: '2026-02-01' }]);
  assert.deepEqual(latest.map((e) => e.id), [3, 2]);
});

test('reembolsos: totais por situação', () => {
  const t = m.refundTotals([{ status: 'pedido', amount_cents: 1000 }, { status: 'pedido', amount_cents: 500 }, { status: 'pago', amount_cents: 300 }, { status: 'x', amount_cents: 1 }]);
  assert.deepEqual([t.pedido, t.count.pedido, t.pago, t.aprovado], [1500, 2, 300, 0]);
});

test('telas novas entram no menu sob medida', () => {
  for (const href of ['/achados', '/sorteios', '/reunioes', '/vagas', '/ideias', '/procedimentos', '/beneficios', '/advertencias', '/exames', '/reembolsos']) {
    assert.ok(SCREENS.some((s) => s.href === href), href);
  }
  assert.equal(new Set(SCREENS.map((s) => s.href)).size, SCREENS.length, 'sem tela repetida');
});
