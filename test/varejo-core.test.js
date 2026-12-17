'use strict';
// Décima primeira rodada, só as contas: ofertas, fiado, tabelas de preço, fornecedor x fornecedor, sem cotar, previsão de gasto,
// marcas não aceitas, juros e multas e tarefas.
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../src/core/retail');
const { itemKey } = require('../src/core/history');

test('ofertas: situação, desconto, margem e aviso de abaixo do custo', () => {
  assert.equal(r.promoStatus({ starts_on: '2026-12-20', ends_on: '2026-12-25' }, '2026-12-17'), 'agendada');
  assert.equal(r.promoStatus({ starts_on: '2026-12-10', ends_on: '2026-12-17' }, '2026-12-17'), 'andamento');
  assert.equal(r.promoStatus({ starts_on: '2026-12-10', ends_on: '2026-12-16' }, '2026-12-17'), 'encerrada');
  const products = new Map([
    [1, { id: 1, name: 'Café', unit: 'pacote', item_key: 'cafe', sale_cents: 2000 }],
    [2, { id: 2, name: 'Arroz', unit: 'pacote', item_key: 'arroz', sale_cents: null }],
  ]);
  const lastPaid = new Map([['cafe', { price_cents: 1500 }], ['arroz', { price_cents: 2300 }]]);
  const rows = r.promoRows([
    { id: 1, product_id: 1, promo_cents: 1800, starts_on: '2026-12-15', ends_on: '2026-12-20' },
    { id: 2, product_id: 2, promo_cents: 2200, starts_on: '2026-12-15', ends_on: '2026-12-18' },
    { id: 3, product_id: 99, promo_cents: 100, starts_on: '2026-12-15', ends_on: '2026-12-18' },
  ], products, lastPaid, '2026-12-17');
  assert.equal(rows.length, 2, 'produto apagado fica de fora');
  assert.equal(rows[0].product.name, 'Arroz', 'acaba antes, vem antes');
  assert.equal(rows[0].belowCost, true);
  assert.equal(rows[0].discountPct, null);
  assert.equal(rows[0].daysLeft, 1);
  assert.equal(rows[1].discountPct, 10);
  assert.equal(rows[1].margin, 16.7);
  assert.equal(rows[1].belowCost, false);
  assert.equal(rows[1].notLower, false);
});

test('fiado: saldo, último pagamento, dias sem pagar e limite', () => {
  const c = { limit_cents: 10000 };
  const s = r.creditSummary(c, [
    { id: 1, kind: 'compra', amount_cents: 5000, day: '2026-11-01' },
    { id: 2, kind: 'pagamento', amount_cents: 5000, day: '2026-11-10' },
    { id: 3, kind: 'compra', amount_cents: 7000, day: '2026-11-20' },
    { id: 4, kind: 'compra', amount_cents: 4000, day: '2026-12-01' },
    { id: 5, kind: 'pagamento', amount_cents: 1000, day: '2026-12-05' },
  ], '2026-12-17');
  assert.equal(s.balance, 10000);
  assert.equal(s.lastPayment, '2026-12-05');
  assert.equal(s.since, '2026-12-05');
  assert.equal(s.daysOpen, 12);
  assert.equal(s.overLimit, false);
  const over = r.creditSummary(c, [{ kind: 'compra', amount_cents: 12000, day: '2026-11-17' }], '2026-12-17');
  assert.equal(over.overLimit, true);
  assert.equal(over.daysOpen, 30);
  assert.equal(over.lastPayment, null);
  const paid = r.creditSummary({}, [{ kind: 'compra', amount_cents: 100, day: '2026-12-01' }, { kind: 'pagamento', amount_cents: 300, day: '2026-12-02' }], '2026-12-17');
  assert.equal(paid.balance, -200, 'pagou a mais fica como crédito');
  assert.equal(paid.daysOpen, null);
  const text = r.creditReminderText({ shop: 'Mercadinho', customer: { name: 'Maria Souza' }, balance: 4550 });
  assert.match(text, /^Olá, Maria! Aqui é do Mercadinho\./);
  assert.match(text, /R\$\s?45,50/);
});

test('tabela de preços: lê colunas, preço no fim, cabeçalho e linhas sem preço', () => {
  const out = r.parsePriceList([
    'Produto;Unidade;Preço',
    'Café Pilão 500 g;pacote;15,90',
    'Arroz Tio João 5 kg\tpct\t23,50',
    'Feijão carioca 1kg R$ 8,99',
    'Açúcar 5 kg - 19.90',
    '',
    'Linha sem preço nenhum',
    'Óleo 900 ml 1.234,50',
  ].join('\n'));
  assert.deepEqual(out.rows.map((x) => [x.line, x.name, x.price_cents]), [
    [2, 'Café Pilão 500 g', 1590], [3, 'Arroz Tio João 5 kg', 2350], [4, 'Feijão carioca 1kg', 899], [5, 'Açúcar 5 kg', 1990], [8, 'Óleo 900 ml', 123450],
  ]);
  assert.equal(out.rows[0].unit, 'pacote');
  assert.deepEqual(out.errors, [{ line: 7, text: 'Linha sem preço nenhum' }]);
  assert.equal(r.parsePriceList('a 1\nb 2\nc 3', { max: 2 }).rows.length, 2);
});

test('tabela de preços: liga ao produto parecido e acha o menor preço das tabelas que valem', () => {
  const products = [{ id: 1, name: 'Café 500 g', unit: 'pacote' }, { id: 2, name: 'Arroz 5 kg', unit: 'pacote' }];
  assert.equal(r.matchProduct('Café Pilão 500 g', '', products).id, 1);
  assert.equal(r.matchProduct('Detergente', '', products), null);
  const items = [
    { item_key: 'cafe', name: 'Café', unit: 'pacote', price_cents: 1500, supplier_id: 1, supplier: 'A', received_on: '2026-12-01', valid_until: null, list_id: 1 },
    { item_key: 'cafe', name: 'Café', unit: 'pacote', price_cents: 1450, supplier_id: 1, supplier: 'A', received_on: '2026-12-10', valid_until: null, list_id: 2 },
    { item_key: 'cafe', name: 'Café', unit: 'pacote', price_cents: 1300, supplier_id: 2, supplier: 'B', received_on: '2026-12-01', valid_until: '2026-12-05', list_id: 3 },
    { item_key: 'arroz', name: 'Arroz', unit: 'pacote', price_cents: 2500, supplier_id: 2, supplier: 'B', received_on: '2026-12-01', valid_until: '2026-12-31', list_id: 3 },
  ];
  const best = r.bestListPrices(items, new Map([['cafe', { price_cents: 1600 }], ['arroz', { price_cents: 2300 }]]), '2026-12-17');
  assert.equal(best.length, 2);
  assert.equal(best[0].item_key, 'cafe');
  assert.equal(best[0].best.price_cents, 1450, 'a tabela vencida não conta e a mais nova do fornecedor vale');
  assert.equal(best[0].offers.length, 1);
  assert.equal(best[0].diffPct, -9.4);
  assert.equal(best[1].diffPct, 8.7);
});

test('fornecedor x fornecedor: vitórias, diferença média e total', () => {
  const rows = [
    { quote_id: 1, item_key: 'cafe', item_name: 'Café', unit: 'pacote', qty: 10, supplier_id: 1, price_cents: 1000, recorded_at: '2026-11-01 10:00:00' },
    { quote_id: 1, item_key: 'cafe', item_name: 'Café', unit: 'pacote', qty: 10, supplier_id: 2, price_cents: 1100, recorded_at: '2026-11-01 10:00:00' },
    { quote_id: 1, item_key: 'arroz', item_name: 'Arroz', unit: 'pacote', qty: 5, supplier_id: 1, price_cents: 2000, recorded_at: '2026-11-01 10:00:00' },
    { quote_id: 1, item_key: 'arroz', item_name: 'Arroz', unit: 'pacote', qty: 5, supplier_id: 2, price_cents: 1900, recorded_at: '2026-11-01 10:00:00' },
    { quote_id: 2, item_key: 'cafe', item_name: 'Café', unit: 'pacote', qty: 10, supplier_id: 1, price_cents: 1000, recorded_at: '2026-12-01 10:00:00' },
    { quote_id: 2, item_key: 'cafe', item_name: 'Café', unit: 'pacote', qty: 10, supplier_id: 2, price_cents: 1000, recorded_at: '2026-12-01 10:00:00' },
    { quote_id: 3, item_key: 'cafe', item_name: 'Café', unit: 'pacote', qty: 10, supplier_id: 1, price_cents: 900, recorded_at: '2026-12-05 10:00:00' },
  ];
  const h = r.headToHead(rows, 1, 2);
  assert.equal(h.count, 3);
  assert.deepEqual([h.aWins, h.bWins, h.ties], [1, 1, 1]);
  assert.equal(h.avgPct, 1.7);
  assert.equal(h.aTotal, 10000 + 10000 + 10000);
  assert.equal(h.bTotal, 11000 + 9500 + 10000);
  assert.equal(h.products[0].name, 'Café');
  assert.equal(h.products[0].count, 2);
  assert.equal(r.headToHead([], 1, 2).avgPct, null);
});

test('produtos sem cotar: comprado sem cotação recente, ou nunca cotado', () => {
  const products = new Map([['cafe', { id: 1, name: 'Café' }], ['arroz', { id: 2, name: 'Arroz' }], ['leite', { id: 3, name: 'Leite' }]]);
  const rows = [
    // Café: cotado com 2 preços em julho, comprado depois.
    { quote_id: 1, item_key: 'cafe', supplier_id: 1, price_cents: 1000, qty: 10, bought: 1, recorded_at: '2026-07-01 10:00:00' },
    { quote_id: 1, item_key: 'cafe', supplier_id: 2, price_cents: 1100, qty: 10, bought: 0, recorded_at: '2026-07-01 10:00:00' },
    { quote_id: null, item_key: 'cafe', supplier_id: 1, supplier_name: 'Santa Rita', price_cents: 1200, qty: 10, bought: 1, recorded_at: '2026-11-01 10:00:00' },
    // Arroz: cotado no mês passado, fica de fora.
    { quote_id: 2, item_key: 'arroz', supplier_id: 1, price_cents: 2000, qty: 5, bought: 1, recorded_at: '2026-12-01 10:00:00' },
    { quote_id: 2, item_key: 'arroz', supplier_id: 2, price_cents: 2100, qty: 5, bought: 0, recorded_at: '2026-12-01 10:00:00' },
    // Leite: só pedido direto, nunca cotado.
    { quote_id: 3, item_key: 'leite', supplier_id: 1, supplier_name: 'Boa Vista', price_cents: 500, qty: 12, bought: 1, recorded_at: '2026-10-01 10:00:00' },
  ];
  const out = r.staleQuotes(rows, products, '2026-12-17', { days: 90 });
  assert.deepEqual(out.map((x) => x.product.name), ['Café', 'Leite']);
  assert.equal(out[0].lastQuoted, '2026-07-01');
  assert.equal(out[0].spent, 12000, 'só o que comprou depois da última cotação');
  assert.equal(out[0].lastSupplier, 'Santa Rita');
  assert.equal(out[1].lastQuoted, null);
  assert.equal(r.staleQuotes(rows, products, '2026-12-17', { days: 180 }).length, 1);
});

test('previsão de gasto: consumo médio vezes o último preço, por categoria', () => {
  const products = [
    { id: 1, name: 'Café', item_key: 'cafe', category: 'Mercearia' },
    { id: 2, name: 'Arroz', item_key: 'arroz', category: '' },
    { id: 3, name: 'Leite', item_key: 'leite', category: 'Laticínios' },
  ];
  const bought = new Map([
    ['cafe', [{ qty: 30, price_cents: 1000, recorded_at: '2026-11-17 10:00:00' }, { qty: 30, price_cents: 1200, recorded_at: '2026-12-17 10:00:00' }]],
    ['arroz', [{ qty: 10, price_cents: 2000, recorded_at: '2026-11-02 10:00:00' }, { qty: 10, price_cents: 2000, recorded_at: '2026-12-02 10:00:00' }]],
    ['leite', [{ qty: 12, price_cents: 500, recorded_at: '2026-12-10 10:00:00' }]],
  ]);
  const f = r.spendForecast(products, bought, '2026-12-17', { days: 30 });
  assert.equal(f.items, 2);
  assert.equal(f.noData, 1);
  assert.equal(f.categories[0].name, 'Mercearia');
  assert.equal(f.categories[0].total, 36000);
  assert.equal(f.categories[1].name, 'Sem categoria');
  assert.equal(f.categories[1].total, 20000);
  assert.equal(f.total, 56000);
});

test('marcas não aceitas: lista, palavra inteira sem acento e linhas da comparação', () => {
  assert.deepEqual(r.parseBrands(' Pilão,  pilao ; Melitta\n3 Corações,'), ['Pilão', 'Melitta', '3 Corações']);
  assert.equal(r.parseBrands(Array.from({ length: 15 }, (_, i) => `M${i}`).join(',')).length, 10);
  assert.equal(r.rejectedBrand('Café PILAO 500g', ['Pilão']), 'Pilão');
  assert.equal(r.rejectedBrand('Pilãozinho', ['Pilão']), null);
  assert.equal(r.rejectedBrand('', ['Pilão']), null);
  const perItem = [{ item: { id: 7, name: 'Café 500 g', unit: 'pacote' }, prices: { 1: 1400, 2: 1500 }, choice: { offerId: 1 } }];
  const offers = [{ id: 1, name: 'Santa Rita', notes: { 7: 'Pilão tradicional' } }, { id: 2, name: 'Boa Vista', notes: { 7: 'Melitta' } }];
  const rows = r.rejectedRows(perItem, offers, new Map([[itemKey('Café 500 g', 'pacote'), ['Pilão']]]), (it) => itemKey(it.name, it.unit));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].offer.name, 'Santa Rita');
  assert.equal(rows[0].chosen, true);
  assert.equal(rows[0].price, 1400);
});

test('juros e multas: resumo por mês e fornecedor e taxa ao mês', () => {
  const s = r.lateFeeSummary([
    { supplier_name: 'Santa Rita', due_on: '2026-11-10', paid_on: '2026-11-20', amount_cents: 10000, late_fee_cents: 300 },
    { supplier_name: 'Santa Rita', due_on: '2026-12-01', paid_on: '2026-12-05', amount_cents: 5000, late_fee_cents: 100 },
    { supplier_name: 'Boa Vista', due_on: '2026-12-01', paid_on: '2026-12-03', amount_cents: 5000, late_fee_cents: 50 },
    { supplier_name: 'Boa Vista', due_on: '2026-12-01', paid_on: '2026-12-03', amount_cents: 5000, late_fee_cents: null },
  ]);
  assert.equal(s.total, 450);
  assert.equal(s.count, 3);
  assert.deepEqual(s.months.map((m) => [m.month, m.total]), [['2026-12', 150], ['2026-11', 300]]);
  assert.deepEqual(s.suppliers[0], { name: 'Santa Rita', total: 400, count: 2, avgDays: 7 });
  assert.deepEqual(r.lateFeeRate(10000, 300, 10), { pct: 3, monthly: 9 });
  assert.equal(r.lateFeeRate(10000, null, 10), null);
});

test('tarefas: atrasadas, de hoje, próximas e sem data', () => {
  const g = r.taskGroups([
    { id: 1, due_on: '2026-12-15' }, { id: 2, due_on: '2026-12-17' }, { id: 3, due_on: '2026-12-20' },
    { id: 4, due_on: null }, { id: 5, due_on: '2026-12-10', done_at: '2026-12-11 10:00:00' }, { id: 6, due_on: '2026-12-12' },
  ], '2026-12-17');
  assert.deepEqual(g.late.map((t) => t.id), [6, 1]);
  assert.deepEqual(g.today.map((t) => t.id), [2]);
  assert.deepEqual(g.next.map((t) => t.id), [3]);
  assert.deepEqual(g.noDate.map((t) => t.id), [4]);
});
