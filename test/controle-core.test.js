'use strict';
// Nona rodada, as contas sem servidor: regras de compra, compras acima do menor preço, fluxo de caixa, compras sobre vendas,
// preço combinado, concorrência, validade mínima e documentos do fornecedor.
const test = require('node:test');
const assert = require('node:assert/strict');
const { minOffersCheck, aboveLowestLines, aboveLowestReport } = require('../src/core/rules');
const { dailyAverage, cashFlowWeeks, purchasesVsSales } = require('../src/core/cashflow');
const {
  agreementValid, agreementRows, agreementText, competitorSummary, shortShelfLots, shelfText, docStatus, daysBetween,
} = require('../src/core/market');

test('mínimo de propostas: desligado com menos de 2, cumprido com o bastante', () => {
  assert.equal(minOffersCheck(1, null), null);
  assert.equal(minOffersCheck(1, 1), null);
  assert.equal(minOffersCheck(3, 3), null);
  assert.deepEqual(minOffersCheck(2, 3), { have: 2, need: 3 });
  assert.deepEqual(minOffersCheck(0, '2'), { have: 0, need: 2 });
});

test('itens acima do menor preço: só os que outro fornecedor cotou mais barato, com quanto custam a mais', () => {
  const cafe = { id: 1, name: 'Café', qty: 10 };
  const arroz = { id: 2, name: 'Arroz', qty: 4 };
  const offers = [{ id: 10, name: 'Santa Rita' }, { id: 20, name: 'Boa Vista' }];
  const perItem = [
    { item: cafe, best: { offerId: 20, price: 1400 } },
    { item: arroz, best: { offerId: 10, price: 2300 } },
  ];
  const group = { offer: offers[0], lines: [{ item: cafe, price: 1500 }, { item: arroz, price: 2300 }] };
  const out = aboveLowestLines(group, perItem, offers);
  assert.equal(out.length, 1);
  assert.equal(out[0].item.name, 'Café');
  assert.equal(out[0].best, 1400);
  assert.equal(out[0].bestName, 'Boa Vista');
  assert.equal(out[0].extra, 1000);
  assert.deepEqual(aboveLowestLines({ offer: offers[1], lines: [{ item: cafe, price: 1400 }] }, perItem, offers), []);
});

test('relatório acima do menor preço: soma o que foi pago a mais, a parte no total e quantos tinham motivo', () => {
  const report = aboveLowestReport([
    { id: 1, rule_note: 'prazo', lines: [{ name: 'Café', qty: 10, price_cents: 1500, min_cents: 1400 }, { name: 'Arroz', qty: 2, price_cents: 2000, min_cents: 2000 }] },
    { id: 2, rule_note: '', lines: [{ name: 'Feijão', qty: 5, price_cents: 900, min_cents: 800 }] },
    { id: 3, rule_note: '', lines: [{ name: 'Sal', qty: 1, price_cents: 300, min_cents: null }] },
  ]);
  assert.equal(report.total, 1500);
  assert.equal(report.bought, 15000 + 4000 + 4500 + 300);
  assert.equal(report.rows.length, 2);
  assert.equal(report.rows[0].order.id, 1, 'o pedido com mais pago a mais vem primeiro');
  assert.equal(report.withReason, 1);
  assert.equal(report.pct, 6.3);
  assert.equal(aboveLowestReport([]).pct, null);
});

test('média de vendas: junta as lojas do mesmo dia, não conta hoje e só calcula com 7 dias anotados', () => {
  const today = '2026-12-16';
  const sales = [];
  for (let i = 1; i <= 6; i++) sales.push({ day: `2026-12-${String(16 - i).padStart(2, '0')}`, amount_cents: 100000 });
  sales.push({ day: '2026-12-16', amount_cents: 999999 });
  assert.equal(dailyAverage(sales, today).avg, null);
  assert.equal(dailyAverage(sales, today).recorded, 6);
  sales.push({ day: '2026-12-09', amount_cents: 50000 }, { day: '2026-12-09', amount_cents: 50000 });
  const avg = dailyAverage(sales, today);
  assert.equal(avg.recorded, 7);
  assert.equal(avg.avg, 100000);
  assert.equal(dailyAverage([{ day: '2026-10-01', amount_cents: 1 }], today).recorded, 0, 'mais de 28 dias atrás não entra');
});

test('fluxo de caixa: entradas pela média, contas por semana, vencidas na primeira e semana negativa', () => {
  const flow = cashFlowWeeks({
    today: '2026-12-16', weeks: 3, dailyAvg: 10000, balance: 5000,
    bills: [{ due_on: '2026-12-10', amount_cents: 20000 }, { due_on: '2026-12-22', amount_cents: 30000 }, { due_on: '2026-12-23', amount_cents: 200000 }],
  });
  assert.deepEqual(flow.rows.map((r) => [r.from, r.to]), [['2026-12-16', '2026-12-22'], ['2026-12-23', '2026-12-29'], ['2026-12-30', '2027-01-05']]);
  assert.equal(flow.rows[0].out, 50000);
  assert.equal(flow.overdue, 20000);
  assert.equal(flow.rows[0].balance, 5000 + 70000 - 50000);
  assert.equal(flow.rows[1].balance, 25000 + 70000 - 200000);
  assert.equal(flow.negative.from, '2026-12-23');
  const none = cashFlowWeeks({ today: '2026-12-16', weeks: 1, bills: [] });
  assert.equal(none.rows[0].in, 0);
  assert.equal(none.start, null);
  assert.equal(none.negative, null);
});

test('compras sobre vendas: porcentagem mês a mês, sem vendas não calcula', () => {
  const rows = purchasesVsSales(['2026-11', '2026-12'], new Map([['2026-11', 60000], ['2026-12', 10000]]),
    [{ day: '2026-11-03', amount_cents: 100000 }, { day: '2026-11-04', amount_cents: 100000 }]);
  assert.deepEqual(rows[0], { month: '2026-11', purchases: 60000, sales: 200000, days: 2, pct: 30 });
  assert.equal(rows[1].pct, null);
});

test('preço combinado: vale até a data, avisa quem cotou acima, quem não deu preço e quem não foi escolhido', () => {
  assert.equal(agreementValid({ valid_until: null }, '2026-12-16'), true);
  assert.equal(agreementValid({ valid_until: '2026-12-16' }, '2026-12-16'), true);
  assert.equal(agreementValid({ valid_until: '2026-12-15' }, '2026-12-16'), false);
  const offers = [{ id: 10, supplier_id: 1, name: 'Santa Rita' }, { id: 20, supplier_id: 2, name: 'Boa Vista' }];
  const items = [{ id: 1, name: 'Café', unit: 'pacote' }, { id: 2, name: 'Arroz', unit: 'pacote' }, { id: 3, name: 'Sal', unit: 'kg' }];
  const perItem = [
    { item: items[0], prices: { 10: 1600, 20: 1500 }, choice: { offerId: 20 } },
    { item: items[1], prices: { 20: 2300 }, choice: { offerId: 20 } },
    { item: items[2], prices: { 10: 300, 20: 250 }, choice: { offerId: 20 } },
  ];
  const agreements = [
    { item_key: 'café|pacote', supplier_id: 1, price_cents: 1450 },
    { item_key: 'arroz|pacote', supplier_id: 1, price_cents: 2200 },
    { item_key: 'sal|kg', supplier_id: 1, price_cents: 300 },
    { item_key: 'sal|kg', supplier_id: 9, price_cents: 200 },
  ];
  const keyOf = (it) => `${it.name.toLowerCase()}|${it.unit}`;
  const rows = agreementRows(perItem, offers, agreements, keyOf);
  assert.deepEqual(rows.map((r) => [r.item.name, r.status, r.diff]), [['Café', 'acima', 150], ['Arroz', 'sem_preco', null], ['Sal', 'nao_escolhido', null]]);
  const text = agreementText({ shop: 'Mercadinho', supplierName: 'Santa Rita', rows: rows.slice(0, 1) });
  assert.match(text, /Olá, Santa Rita! Aqui é do Mercadinho/);
  assert.match(text, /Café: cotado R\$\s16,00, combinado R\$\s14,50/);
});

test('concorrência: último preço de cada concorrente, o menor e a diferença para o preço de venda', () => {
  const entries = [
    { id: 1, item_key: 'cafe', name: 'Café', unit: 'pacote', competitor: 'Atacadão', price_cents: 1500, day: '2026-12-01' },
    { id: 2, item_key: 'cafe', name: 'Café', unit: 'pacote', competitor: 'atacadão', price_cents: 1400, day: '2026-12-10' },
    { id: 3, item_key: 'cafe', name: 'Café', unit: 'pacote', competitor: 'Assaí', price_cents: 1600, day: '2026-12-11' },
    { id: 4, item_key: 'arroz', name: 'Arroz', unit: 'pacote', competitor: 'Assaí', price_cents: 2500, day: '2026-12-11' },
    { id: 5, item_key: 'sal', name: 'Sal', unit: 'kg', competitor: 'Assaí', price_cents: 300, day: '2026-01-01' },
  ];
  const rows = competitorSummary(entries, new Map([['cafe', { sale_cents: 1750 }]]), '2026-12-16');
  assert.equal(rows.length, 2, 'anotação com mais de 90 dias fica de fora');
  assert.equal(rows[0].name, 'Café');
  assert.equal(rows[0].competitors.length, 2, 'o mesmo concorrente com outra caixa de letra conta uma vez');
  assert.equal(rows[0].lowest, 1400);
  assert.equal(rows[0].diffPct, 25);
  assert.equal(rows[1].diffPct, null);
});

test('validade mínima: lote que chegou com menos dias que o pedido, e o texto para o fornecedor', () => {
  const lots = [
    { item_key: 'iogurte', name: 'Iogurte', expires_on: '2026-12-20', received_on: '2026-12-16' },
    { item_key: 'iogurte', name: 'Iogurte', expires_on: '2026-12-30', received_on: '2026-12-16' },
    { item_key: 'arroz', name: 'Arroz', expires_on: '2026-12-17', received_on: '2026-12-16' },
  ];
  const out = shortShelfLots(lots, new Map([['iogurte', 10]]));
  assert.equal(out.length, 1);
  assert.equal(out[0].days, 4);
  assert.equal(out[0].needed, '2026-12-26');
  assert.equal(daysBetween('2026-12-16', '2027-01-15'), 30);
  const text = shelfText({ shop: 'Mercadinho', supplierName: 'Laticínios Sul', lots: out });
  assert.match(text, /Iogurte: validade 20\/12\/2026 \(pedimos pelo menos 10 dias\)/);
  assert.match(text, /Podemos trocar\?/);
});

test('documento do fornecedor: vencido, vence em 30 dias, em dia ou sem data', () => {
  const today = '2026-12-16';
  assert.equal(docStatus({ valid_until: null }, today), 'sem_data');
  assert.equal(docStatus({ valid_until: '2026-12-15' }, today), 'vencido');
  assert.equal(docStatus({ valid_until: '2026-12-16' }, today), 'vence');
  assert.equal(docStatus({ valid_until: '2027-01-15' }, today), 'vence');
  assert.equal(docStatus({ valid_until: '2027-01-16' }, today), 'ok');
});
