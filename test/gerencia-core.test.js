'use strict';
// Contas da vigésima rodada, sem banco nem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/core/management');
const { SCREENS } = require('../src/core/screens');

test('convênio: quanto cada pessoa usou, quanto falta e o fechamento com desconto', () => {
  const members = [{ id: 1, person: 'Bruno', limit_cents: 30000 }, { id: 2, person: 'Carla', limit_cents: null }, { id: 3, person: 'Davi', limit_cents: 5000 }];
  const purchases = [{ member_id: 1, amount_cents: 12000 }, { member_id: 1, amount_cents: 8000 }, { member_id: 2, amount_cents: 45000 }, { member_id: 3, amount_cents: 6000 }];
  const u = m.memberUsage(members, purchases);
  assert.deepEqual(u.map((x) => [x.used, x.left, x.over]), [[20000, 10000, false], [45000, null, false], [6000, -1000, true]]);
  const c = m.companyClosing(purchases, 5);
  assert.deepEqual(c, { total: 71000, discount: 3550, net: 67450, count: 4 });
  assert.deepEqual(m.companyClosing([], 0), { total: 0, discount: 0, net: 0, count: 0 });
  const by = m.byMemberTotals(purchases, members);
  assert.deepEqual(by.map((x) => [x.person, x.total]), [['Carla', 45000], ['Bruno', 20000], ['Davi', 6000]]);
  const text = m.companyChargeText({
    shop: 'Mercadinho', company: 'Oficina do Zé', closing: c, period: { start: '2026-12-01', end: '2026-12-20' }, due: '2026-12-30', byMember: by,
    brl: (x) => `R$ ${(x / 100).toFixed(2)}`, brDay: (d) => d.split('-').reverse().join('/'),
  });
  assert.match(text, /Fechamento do convênio da Oficina do Zé \(01\/12\/2026 a 20\/12\/2026\)/);
  assert.match(text, /- Carla: R\$ 450\.00/);
  assert.match(text, /Desconto do convênio: R\$ 35\.50/);
  assert.match(text, /A pagar: R\$ 674\.50, até 30\/12\/2026\./);
});

test('cartão da loja: fatura certa pelo fechamento, parcelas e limite tomado', () => {
  // Fecha dia 10 e vence dia 20: compra até o dia 10 vence no mesmo mês.
  assert.equal(m.firstInvoiceMonth('2026-12-10', 10, 20), '2026-12');
  assert.equal(m.firstInvoiceMonth('2026-12-11', 10, 20), '2027-01');
  // Fecha dia 25 e vence dia 5: vence no mês seguinte ao fechamento.
  assert.equal(m.firstInvoiceMonth('2026-12-25', 25, 5), '2027-01');
  assert.equal(m.firstInvoiceMonth('2026-12-26', 25, 5), '2027-02');
  // Fechamento no dia 31 em fevereiro: o último dia do mês fecha.
  assert.equal(m.firstInvoiceMonth('2027-02-28', 31, 10), '2027-03');
  assert.deepEqual(m.splitInstallments(10000, 3), [3334, 3333, 3333]);
  assert.deepEqual(m.splitInstallments(500, 1), [500]);
  const card = { closing_day: 25, due_day: 5, limit_cents: 100000 };
  const ps = [{ id: 1, bought_on: '2026-12-02', amount_cents: 30000, installments: 3 }, { id: 2, bought_on: '2026-12-26', amount_cents: 5000, installments: 1 }];
  const jan = m.cardInvoice(ps, card, '2027-01');
  assert.equal(jan.total, 10000);
  assert.equal(jan.due, '2027-01-05');
  const feb = m.cardInvoice(ps, card, '2027-02');
  assert.deepEqual([feb.total, feb.lines.length], [15000, 2]);
  assert.equal(m.cardInvoice(ps, card, '2027-03').total, 10000);
  assert.equal(m.cardInvoice(ps, card, '2027-04').total, 0);
  const info = m.cardOpenInfo(ps, card, '2026-12-21');
  assert.equal(info.open, '2027-01');
  assert.deepEqual([info.used, info.left], [35000, 65000]);
  // Vencimento no dia 31 em fevereiro cai no último dia.
  assert.equal(m.cardInvoice([], { closing_day: 20, due_day: 31 }, '2027-02').due, '2027-02-28');
});

test('contratos: aviso prévio, vencimento, reajuste e renovação', () => {
  const c = { starts_on: '2024-03-15', ends_on: '2027-03-14', notice_days: 90, auto_renew: 1, adjust_month: 3 };
  assert.equal(m.contractStatus(c, '2026-10-01').state, 'ativo');
  const aviso = m.contractStatus(c, '2026-12-20');
  assert.deepEqual([aviso.state, aviso.noticeBy, aviso.left], ['aviso', '2026-12-14', 84]);
  assert.equal(m.contractStatus({ ...c, notice_days: 0 }, '2027-02-01').state, 'vence');
  assert.equal(m.contractStatus({ ...c, auto_renew: 0 }, '2027-04-01').state, 'vencido');
  assert.equal(m.contractStatus(c, '2027-04-01').state, 'renovado');
  assert.equal(m.contractStatus({ ...c, ends_on: null }, '2027-04-01').state, 'indeterminado');
  assert.equal(m.nextAdjustment(c, '2026-12-20'), '2027-03-15');
  assert.equal(m.nextAdjustment(c, '2027-03-15'), '2027-03-15', 'o próprio dia conta');
  assert.equal(m.nextAdjustment({ ...c, adjust_month: null }, '2026-12-20'), null);
  assert.equal(m.nextAdjustment({ starts_on: '2026-01-31', adjust_month: 2 }, '2026-12-20'), '2027-02-28');
  assert.equal(m.renewEnd('2027-03-14', 12), '2028-03-14');
  assert.equal(m.renewEnd('2027-01-31', 1), '2027-02-28');
  assert.equal(m.adjustPct(250000, 262500), 5);
  assert.equal(m.adjustPct(null, 1000), null);
});

test('obras: orçado e gasto por etapa, a pagar e estouro', () => {
  const s = m.projectSummary({ budget_cents: 1000000 }, [{ stage: 'Pintura', budget_cents: 300000 }, { stage: 'Elétrica', budget_cents: 200000 }], [
    { stage: 'Pintura', amount_cents: 250000, paid: 1 }, { stage: 'Pintura', amount_cents: 80000, paid: 0 }, { stage: 'Elétrica', amount_cents: 50000, paid: 1 },
    { stage: '', amount_cents: 20000, paid: 1 },
  ]);
  assert.deepEqual([s.spent, s.unpaid, s.left, s.over, s.pct], [400000, 80000, 600000, false, 40]);
  const pintura = s.stages.find((x) => x.stage === 'Pintura');
  assert.deepEqual([pintura.spent, pintura.left, pintura.over, pintura.pct, pintura.unpaid], [330000, -30000, true, 110, 80000]);
  assert.equal(s.stages.find((x) => x.stage === 'Geral').budget, null);
  assert.equal(s.stageBudgets, 500000);
  const semOrcamento = m.projectSummary({ budget_cents: null }, [], [{ stage: 'X', amount_cents: 100, paid: 1 }]);
  assert.deepEqual([semOrcamento.left, semOrcamento.over, semOrcamento.pct], [null, false, null]);
});

test('treinamentos: validade, vencendo e só o mais recente de cada curso por pessoa', () => {
  assert.equal(m.trainingExpiry('2026-01-31', 1), '2026-02-28');
  assert.equal(m.trainingExpiry('2025-12-20', 12), '2026-12-20');
  assert.equal(m.trainingExpiry('2025-12-20', null), null);
  assert.deepEqual(m.trainingStatus({ expires_on: '2026-12-10' }, '2026-12-20'), { state: 'vencido', left: -10 });
  assert.equal(m.trainingStatus({ expires_on: '2027-01-10' }, '2026-12-20').state, 'vence');
  assert.equal(m.trainingStatus({ expires_on: '2027-06-10' }, '2026-12-20').state, 'valido');
  assert.equal(m.trainingStatus({ expires_on: null }, '2026-12-20').state, 'sem_validade');
  const g = m.trainingsByPerson([
    { id: 1, person: 'Bruno', course: 'Boas práticas', done_on: '2024-05-01' },
    { id: 2, person: 'bruno ', course: 'Boas práticas', done_on: '2026-05-01' },
    { id: 3, person: 'Bruno', course: 'Primeiros socorros', done_on: '2025-01-01' },
    { id: 4, person: 'Ana', course: 'Boas práticas', done_on: '2026-01-01' },
  ]);
  assert.deepEqual(g.map((p) => [p.person, p.items.map((t) => t.id)]), [['Ana', [4]], ['bruno ', [2, 3]]].map(([n, ids]) => [n === 'bruno ' ? g[1].person : n, ids]));
  assert.equal(g[1].items[0].done_on, '2026-05-01');
});

test('faltas e atrasos: resumo por pessoa e leitura do tempo', () => {
  const s = m.absenceSummary([
    { person: 'Bruno', kind: 'falta', justified: 'nao' }, { person: 'Bruno', kind: 'falta', justified: 'atestado' },
    { person: 'Bruno', kind: 'atraso', minutes: 20, justified: 'nao' }, { person: 'Carla', kind: 'atraso', minutes: 75, justified: 'nao' },
    { person: 'carla', kind: 'saida', minutes: 30, justified: 'combinada' },
  ]);
  assert.deepEqual(s.map((g) => [g.person, g.faltas, g.faltasSem, g.atrasos, g.saidas, g.minutes]), [['Bruno', 2, 1, 1, 0, 20], ['Carla', 0, 0, 1, 1, 105]]);
  assert.equal(m.parseMinutes('20'), 20);
  assert.equal(m.parseMinutes('1:15'), 75);
  assert.equal(m.parseMinutes('1h20'), 80);
  assert.equal(m.parseMinutes('2h'), 120);
  assert.equal(m.parseMinutes('45min'), 45);
  for (const bad of ['', '0', 'abc', '13h', '1000']) assert.equal(m.parseMinutes(bad), null, bad);
  assert.equal(m.minutesLabel(105), '1h 45min');
  assert.equal(m.minutesLabel(60), '1h');
  assert.equal(m.minutesLabel(5), '5min');
});

test('mural: quem leu e quem falta, e aviso que já saiu', () => {
  const r = m.noticeReaders([{ id: 1, name: 'Ana' }, { id: 2, name: 'Bruno' }, { id: 3, name: 'Carla' }], [{ user_id: 2, read_at: 'x' }]);
  assert.deepEqual([r.read.map((p) => p.name), r.pending.map((p) => p.name)], [['Bruno'], ['Ana', 'Carla']]);
  assert.equal(m.noticeActive({ expires_on: '2026-12-20' }, '2026-12-20'), true);
  assert.equal(m.noticeActive({ expires_on: '2026-12-19' }, '2026-12-20'), false);
  assert.equal(m.noticeActive({ expires_on: null, archived_at: 'x' }, '2026-12-20'), false);
});

test('pesquisa: nota de recomendação (NPS), média e notas válidas', () => {
  const s = m.npsSummary([10, 9, 9, 8, 7, 6, 3, 10].map((score) => ({ score })));
  assert.deepEqual([s.count, s.promoters, s.passives, s.detractors, s.nps, s.average], [8, 4, 2, 2, 25, 7.8]);
  assert.equal(s.dist[9], 2);
  assert.deepEqual(m.npsSummary([]).nps, null);
  assert.equal(m.npsSummary([{ score: 0 }]).nps, -100);
  assert.equal(m.parseScore('0'), 0);
  assert.equal(m.parseScore('10'), 10);
  for (const bad of ['11', '-1', '', 'dez', '5.5']) assert.equal(m.parseScore(bad), null, bad);
});

test('recibo: valor por extenso e CPF ou CNPJ conferido', () => {
  const cases = [
    [1, 'um centavo'], [100, 'um real'], [101, 'um real e um centavo'], [1000, 'dez reais'], [10000, 'cem reais'], [12345, 'cento e vinte e três reais e quarenta e cinco centavos'],
    [110000, 'mil e cem reais'], [125050, 'mil duzentos e cinquenta reais e cinquenta centavos'], [200000, 'dois mil reais'],
    [2105000, 'vinte e um mil e cinquenta reais'], [100000000, 'um milhão de reais'], [120000000, 'um milhão e duzentos mil reais'], [0, 'zero real'],
    [999999999, 'nove milhões novecentos e noventa e nove mil novecentos e noventa e nove reais e noventa e nove centavos'],
  ];
  for (const [c, w] of cases) assert.equal(m.moneyWords(c), w, String(c));
  assert.equal(m.parseDoc('111.444.777-35'), '11144477735');
  assert.equal(m.parseDoc('11.222.333/0001-81'), '11222333000181');
  assert.equal(m.parseDoc(''), '');
  for (const bad of ['111.444.777-36', '111.111.111-11', '123', '11.222.333/0001-82']) assert.equal(m.parseDoc(bad), null, bad);
  assert.equal(m.docLabel('11144477735'), '111.444.777-35');
  assert.equal(m.docLabel('11222333000181'), '11.222.333/0001-81');
});

test('obrigações: vencimento em dia útil e situação de cada mês', () => {
  const das = { frequency: 'mensal', due_day: 20, shift: 'adiar', created_at: '2026-01-01 10:00:00' };
  // 20/12/2026 é domingo: adiar vai para 21/12, antecipar volta para 18/12.
  assert.equal(m.obligationDue(das, '2026-12'), '2026-12-21');
  assert.equal(m.obligationDue({ ...das, shift: 'antecipar' }, '2026-12'), '2026-12-18');
  assert.equal(m.obligationDue({ ...das, shift: 'manter' }, '2026-12'), '2026-12-20');
  // Feriado da loja também conta.
  assert.equal(m.obligationDue(das, '2026-12', new Map([['12-21', 'Aniversário da cidade']])), '2026-12-22');
  assert.equal(m.obligationDue({ frequency: 'anual', due_day: 31, due_month: 3, shift: 'manter' }, '2027'), '2027-03-31');
  assert.equal(m.obligationDue({ frequency: 'mensal', due_day: 31, shift: 'manter' }, '2027-02'), '2027-02-28');
  assert.equal(m.periodOf({ frequency: 'anual' }, '2026-12'), '2026');
  assert.equal(m.previousBusinessDay('2026-12-20'), '2026-12-18');
  const ag = m.obligationAgenda(das, [{ period: '2026-10', done_on: '2026-10-19' }], '2026-12-21');
  assert.deepEqual(ag.map((a) => [a.period, a.state]), [['2026-09', 'atrasado'], ['2026-10', 'feito'], ['2026-11', 'atrasado'], ['2026-12', 'hoje'], ['2027-01', 'futuro'], ['2027-02', 'futuro']]);
  const nova = m.obligationAgenda({ ...das, created_at: '2026-12-01 10:00:00' }, [], '2026-12-21');
  assert.equal(nova.find((a) => a.period === '2026-11').state, 'antes', 'o que venceu antes do cadastro não atrasa');
  const anual = m.obligationAgenda({ frequency: 'anual', due_day: 31, due_month: 3, shift: 'manter', created_at: '2026-01-01' }, [], '2026-12-21');
  assert.deepEqual(anual.map((a) => [a.period, a.state]), [['2025', 'antes'], ['2026', 'atrasado'], ['2027', 'futuro']]);
  for (const p of m.OBLIGATION_PRESETS) assert.ok(m.OBLIGATION_KINDS[p.kind] && m.OBLIGATION_SHIFT[p.shift], p.key);
});

test('telas novas entram no menu sob medida', () => {
  for (const href of ['/convenios', '/cartoes', '/contratos', '/obras', '/treinamentos', '/ausencias', '/mural', '/pesquisa', '/recibos', '/obrigacoes']) {
    assert.ok(SCREENS.some((s) => s.href === href), href);
  }
  assert.equal(new Set(SCREENS.map((s) => s.href)).size, SCREENS.length, 'sem tela repetida');
});
