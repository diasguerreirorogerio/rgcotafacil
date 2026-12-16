'use strict';
// Sexta rodada, regras puras: contas fixas, validades, dias de pedido, planilha de produtos e desempenho dos fornecedores.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dueDayIn, monthsToPost } = require('../src/core/fixedbills');
const { daysLeft, groupLots } = require('../src/core/lots');
const { cleanDays, daysOf, describeDays, weekPlan, weekdayOf } = require('../src/core/orderdays');
const { parseProductSheet, normalizeUnit, splitLine, MAX_ROWS } = require('../src/core/sheet');
const { supplierPerformance } = require('../src/core/performance');
const { addDays } = require('../src/core/payterms');

test('conta fixa: dia do vencimento no mês, com dia 31 virando o último dia', () => {
  assert.equal(dueDayIn('2026-12', 10), '2026-12-10');
  assert.equal(dueDayIn('2027-02', 31), '2027-02-28');
  assert.equal(dueDayIn('2028-02', 30), '2028-02-29', 'ano bissexto');
  assert.equal(dueDayIn('2027-04', 31), '2027-04-30');
});

test('conta fixa: lança os meses que vencem até 30 dias à frente, uma vez só', () => {
  const bill = { day: 10, start_month: '2026-12', last_month: null, end_month: null, active: 1 };
  assert.deepEqual(monthsToPost(bill, '2026-12-16'), ['2026-12', '2027-01']);
  assert.deepEqual(monthsToPost({ ...bill, last_month: '2027-01' }, '2026-12-16'), [], 'já lançado não volta');
  assert.deepEqual(monthsToPost({ ...bill, last_month: '2027-01' }, '2027-01-12'), ['2027-02']);
  assert.deepEqual(monthsToPost({ ...bill, end_month: '2026-12' }, '2026-12-16'), ['2026-12'], 'para no último mês');
  assert.deepEqual(monthsToPost({ ...bill, active: 0 }, '2026-12-16'), [], 'pausada não lança');
  assert.deepEqual(monthsToPost({ ...bill, start_month: '2027-03' }, '2026-12-16'), [], 'começa depois');
  assert.equal(monthsToPost({ ...bill, start_month: '2026-06' }, '2026-12-16').length, 8, 'começo no passado lança os meses de trás');
  assert.ok(monthsToPost({ ...bill, start_month: '2020-01' }, '2026-12-16').length <= 36, 'nunca mais de 36 de uma vez');
});

test('validades: dias que faltam e grupos vencido, 7 dias, 30 dias e depois', () => {
  assert.equal(daysLeft('2026-12-20', '2026-12-16'), 4);
  assert.equal(daysLeft('2026-12-14', '2026-12-16'), -2);
  assert.equal(daysLeft('2026-12-16', '2026-12-16'), 0);
  const lots = [
    { id: 1, expires_on: '2027-03-01' }, { id: 2, expires_on: '2026-12-15' }, { id: 3, expires_on: '2026-12-23' },
    { id: 4, expires_on: '2026-12-16' }, { id: 5, expires_on: '2027-01-15' }, { id: 6, expires_on: '2026-12-24' },
  ];
  const g = groupLots(lots, '2026-12-16');
  assert.deepEqual(g.expired.map((l) => l.id), [2]);
  assert.deepEqual(g.week.map((l) => l.id), [4, 3], 'hoje e até 7 dias, em ordem de validade');
  assert.deepEqual(g.month.map((l) => l.id), [6, 5]);
  assert.deepEqual(g.later.map((l) => l.id), [1]);
});

test('dias de pedido: limpa o que veio do formulário, descreve e monta a semana', () => {
  assert.equal(cleanDays(['4', '1', '9', '1', 'x']), '1,4');
  assert.equal(cleanDays('3'), '3');
  assert.equal(cleanDays(undefined), '');
  assert.deepEqual(daysOf('4,1'), [1, 4]);
  assert.deepEqual(daysOf(''), []);
  assert.equal(describeDays('1,4'), 'segunda e quinta');
  assert.equal(describeDays('1,3,5'), 'segunda, quarta e sexta');
  assert.equal(describeDays(''), '');
  assert.equal(weekdayOf('2026-12-16'), 3, '16/12/2026 é quarta');
  const plan = weekPlan([{ id: 1, order_days: '3' }, { id: 2, order_days: '4,5' }, { id: 3, order_days: '' }], '2026-12-16', addDays);
  assert.equal(plan.length, 7);
  assert.deepEqual(plan.map((d) => d.suppliers.map((s) => s.id)), [[1], [2], [2], [], [], [], []]);
  assert.equal(plan[6].day, '2026-12-22');
});

test('planilha de produtos: cabeçalho, separadores, unidades, aspas e erros por linha', () => {
  const r = parseProductSheet('﻿Produto;Unidade;Categoria;Código de barras;Estoque;Mínimo;Preço de venda\r\nArroz 5kg;pct;Mercearia;7891234567895;12;0;27,90\nLeite;CX\nFeijão;xyz\n"Açúcar; 1 kg";un;;123\n;kg\n');
  assert.equal(r.header, true);
  assert.equal(r.rows.length, 4, 'linha sem nome fica de fora');
  assert.deepEqual(r.rows[0], {
    line: 2, name: 'Arroz 5kg', unit: 'pacote', errors: [], category: 'Mercearia', barcode: '7891234567895', stock: 12, min: 0, sale: 2790,
  });
  assert.equal(r.rows[1].unit, 'caixa');
  assert.equal(r.rows[1].stock, undefined, 'coluna em branco não muda nada');
  assert.match(r.rows[2].errors[0], /unidade "xyz"/);
  assert.equal(r.rows[3].name, 'Açúcar; 1 kg');
  assert.match(r.rows[3].errors[0], /código de barras/);

  const tab = parseProductSheet('Banana\tkg\nMaçã\t\nPão francês\tdz');
  assert.equal(tab.header, false);
  assert.deepEqual(tab.rows.map((x) => [x.line, x.name, x.unit]), [[1, 'Banana', 'kg'], [2, 'Maçã', 'unidade'], [3, 'Pão francês', 'dúzia']]);

  const comma = parseProductSheet('nome,unidade,estoque minimo,preco alvo,quantidade\nCafé,pacote,3,"14,50",24');
  assert.deepEqual([comma.rows[0].min, comma.rows[0].target, comma.rows[0].qty], [3, 1450, 24]);

  assert.equal(normalizeUnit('Litros'), 'litro');
  assert.equal(normalizeUnit(''), 'unidade');
  assert.equal(normalizeUnit('banana'), null);
  assert.deepEqual(splitLine('a;"b;c";d', ';'), ['a', 'b;c', 'd']);

  const many = parseProductSheet(Array.from({ length: MAX_ROWS + 7 }, (_, i) => `Produto ${i};un`).join('\n'));
  assert.equal(many.rows.length, MAX_ROWS);
  assert.equal(many.skipped, 7);
  assert.deepEqual(parseProductSheet('').rows, []);
});

test('desempenho: resposta, cobertura, menor preço e quanto ficou acima', () => {
  const items = [{ id: 1, quote_id: 10 }, { id: 2, quote_id: 10 }, { id: 3, quote_id: 11 }];
  const invites = [
    { id: 100, quote_id: 10, supplier_id: 1, name: 'Santa Rita', responded: 1 },
    { id: 101, quote_id: 10, supplier_id: 2, name: 'Boa Vista', responded: 1 },
    { id: 102, quote_id: 11, supplier_id: 1, name: 'Santa Rita', responded: 0 },
    { id: 103, quote_id: 11, supplier_id: 2, name: 'Boa Vista', responded: 1 },
  ];
  const prices = [
    { invite_id: 100, item_id: 1, price_cents: 1000 }, { invite_id: 100, item_id: 2, price_cents: 2000 },
    { invite_id: 101, item_id: 1, price_cents: 1100 }, { invite_id: 101, item_id: 2, price_cents: 1800 },
    { invite_id: 103, item_id: 3, price_cents: 500 },
    { invite_id: 102, item_id: 3, price_cents: 1 }, // sem resposta: não conta
  ];
  const rows = supplierPerformance({ items, invites, prices, bought: new Map([[2, { orders: 2, total: 9000 }]]) });
  const santa = rows.find((r) => r.name === 'Santa Rita');
  const boa = rows.find((r) => r.name === 'Boa Vista');
  assert.equal(santa.invited, 2);
  assert.equal(santa.responded, 1);
  assert.equal(santa.responseRate, 0.5);
  assert.equal(santa.coverage, 1, 'cotou os 2 itens da cotação que respondeu');
  assert.equal(santa.wins, 1);
  assert.equal(santa.compared, 2);
  assert.ok(Math.abs(santa.avgGap - 2 / 18) < 1e-9, 'item 2: 2000 contra 1800');
  assert.equal(boa.responseRate, 1);
  assert.equal(boa.coverage, 1);
  assert.equal(boa.compared, 2, 'o item 3 tem um preço só e não entra na disputa');
  assert.ok(Math.abs(boa.avgGap - 0.1) < 1e-9);
  assert.deepEqual([boa.orders, boa.bought, santa.orders], [2, 9000, 0]);
  assert.deepEqual(supplierPerformance({ items: [], invites: [], prices: [] }), []);
});
