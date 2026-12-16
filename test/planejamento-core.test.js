'use strict';
// Décima rodada, só as contas: encomendas, recebimento, visitas, metas, tempo de resposta, sazonalidade, valor do estoque,
// comprar antes do aumento, desconto por pagar antes e compras por pessoa.
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../src/core/planning');

test('encomenda: quanto falta pagar e o aviso de que chegou', () => {
  assert.equal(p.toPay({ price_cents: 8000, deposit_cents: 3000 }), 5000);
  assert.equal(p.toPay({ price_cents: 8000, deposit_cents: 8000 }), 0);
  assert.equal(p.toPay({ price_cents: null, deposit_cents: 0 }), null);
  const text = p.customerReadyText({ shop: 'Mercadinho São Jorge', order: { customer: 'Maria Souza', name: 'Bolo', qty: 1, unit: 'unidade', price_cents: 8000, deposit_cents: 3000 } });
  assert.match(text, /^Olá, Maria! Aqui é do Mercadinho São Jorge\./);
  assert.match(text, /Sua encomenda chegou: Bolo \(1 unidade\)\./);
  assert.match(text, /Falta pagar R\$\s50,00\./);
  const paid = p.customerReadyText({ shop: 'X', order: { customer: '', name: 'Peru', qty: 2, unit: 'kg', price_cents: 1000, deposit_cents: 1000 } });
  assert.match(paid, /^Olá! Aqui é do X\./);
  assert.match(paid, /Já está paga\./);
  const noPrice = p.customerReadyText({ shop: 'X', order: { customer: 'Jo', name: 'Peru', qty: 2, unit: 'kg', price_cents: null } });
  assert.doesNotMatch(noPrice, /paga|pagar/);
});

test('recebimento: temperatura lida do jeito que se escreve e problemas pelo limite', () => {
  assert.equal(p.parseTemp(''), null);
  assert.equal(p.parseTemp('4'), 4);
  assert.equal(p.parseTemp('4,5'), 4.5);
  assert.equal(p.parseTemp('-18 °C'), -18);
  assert.equal(p.parseTemp('-18c'), -18);
  assert.ok(Number.isNaN(p.parseTemp('quente')));
  assert.ok(Number.isNaN(p.parseTemp('55')));
  assert.ok(Number.isNaN(p.parseTemp('4,55')));
  const limits = { coldMax: 7, frozenMax: -12 };
  assert.deepEqual(p.receiptProblems({ cold_temp: 5, frozen_temp: -18, vehicle_ok: 1, packaging_ok: 1 }, limits), []);
  assert.deepEqual(p.receiptProblems({ cold_temp: 7, frozen_temp: -12, vehicle_ok: null, packaging_ok: null }, limits), [], 'no limite ainda está certo');
  assert.deepEqual(p.receiptProblems({ cold_temp: 9.5, frozen_temp: -8, vehicle_ok: 0, packaging_ok: 0 }, limits), [
    'refrigerados a 9,5 °C (limite 7 °C)', 'congelados a -8 °C (limite -12 °C)', 'veículo sem condição de higiene', 'embalagens danificadas ou abertas',
  ]);
});

test('visitas: a última visita de cada fornecedor diz quando ele volta', () => {
  const visits = [
    { id: 1, supplier_id: 1, supplier: 'Santa Rita', day: '2026-12-01', next_on: '2026-12-08' },
    { id: 2, supplier_id: 1, supplier: 'Santa Rita', day: '2026-12-09', next_on: '2026-12-16' },
    { id: 3, supplier_id: 2, supplier: 'Boa Vista', day: '2026-12-02', next_on: '2026-12-10' },
    { id: 4, supplier_id: 3, supplier: 'Atacadão', day: '2026-12-10', next_on: '2026-12-20' },
    { id: 5, supplier_id: 4, supplier: 'Sem volta', day: '2026-12-10', next_on: null },
  ];
  const a = p.visitAgenda(visits, '2026-12-16');
  assert.deepEqual(a.upcoming.map((v) => [v.supplier, v.inDays]), [['Santa Rita', 0], ['Atacadão', 4]]);
  assert.deepEqual(a.late.map((v) => [v.supplier, v.lateDays]), [['Boa Vista', 6]]);
});

test('metas: andamento, ritmo, quanto falta por semana e meta perdida', () => {
  const t = { starts_on: '2026-12-01', ends_on: '2026-12-30', target_cents: 3000000 };
  let g = p.targetProgress(t, 1200000, '2026-12-15');
  assert.equal(g.totalDays, 30);
  assert.equal(g.elapsed, 15);
  assert.equal(g.left, 15);
  assert.equal(g.pct, 40);
  assert.equal(g.missing, 1800000);
  assert.equal(g.projected, 2400000);
  assert.equal(g.status, 'abaixo');
  assert.equal(g.perWeek, Math.round((1800000 / 16) * 7));
  g = p.targetProgress(t, 1600000, '2026-12-15');
  assert.equal(g.status, 'no-ritmo');
  assert.equal(p.targetProgress(t, 3000000, '2026-12-15').status, 'batida');
  assert.equal(p.targetProgress(t, 3000000, '2026-12-15').perWeek, null);
  assert.equal(p.targetProgress(t, 100, '2027-01-05').status, 'perdida');
  const before = p.targetProgress(t, 0, '2026-11-20');
  assert.equal(before.status, 'nao-comecou');
  assert.equal(before.projected, null);
  assert.equal(before.perWeek, Math.round((3000000 / 30) * 7));
});

test('tempo de resposta: mediana só das respostas pelo link, taxa com as anotadas', () => {
  const at = (h) => new Date(Date.UTC(2026, 11, 1) + h * 3600000);
  const rows = [
    { supplier_id: 1, supplier: 'Santa Rita', asked_at: at(0), responded_at: at(2), entered_by: '' },
    { supplier_id: 1, supplier: 'Santa Rita', asked_at: at(0), responded_at: at(4), entered_by: '' },
    { supplier_id: 1, supplier: 'Santa Rita', asked_at: at(0), responded_at: at(30), entered_by: '' },
    { supplier_id: 2, supplier: 'Boa Vista', asked_at: at(0), responded_at: at(1), entered_by: 'Ana' },
    { supplier_id: 2, supplier: 'Boa Vista', asked_at: at(0), responded_at: null, entered_by: '' },
    { supplier_id: 3, supplier: 'Atacadão', asked_at: at(0), responded_at: at(0.5), entered_by: '' },
  ];
  const s = p.responseStats(rows);
  assert.deepEqual(s.map((x) => x.supplier), ['Atacadão', 'Santa Rita', 'Boa Vista']);
  const santa = s[1];
  assert.equal(santa.invited, 3);
  assert.equal(santa.answered, 3);
  assert.equal(santa.medianHours, 4);
  assert.equal(santa.within24, 67);
  assert.equal(santa.rate, 100);
  const boa = s[2];
  assert.equal(boa.answered, 1);
  assert.equal(boa.own, 0);
  assert.equal(boa.medianHours, null);
  assert.equal(boa.rate, 50);
  assert.equal(p.median([3, 1, 2, 10]), 2.5);
  assert.equal(p.hoursText(0.4), 'menos de 1 hora');
  assert.equal(p.hoursText(1), '1 hora');
  assert.equal(p.hoursText(5.4), '5 horas');
  assert.equal(p.hoursText(28), '1 dia e 4 horas');
  assert.equal(p.hoursText(48), '2 dias');
  assert.equal(p.hoursText(null), '—');
});

test('sazonalidade: o mesmo mês do ano passado, com o que já foi comprado agora', () => {
  const bought = [
    { item_key: 'panetone|caixa', item_name: 'Panetone', unit: 'caixa', qty: 10, price_cents: 9000, day: '2025-12-03' },
    { item_key: 'panetone|caixa', item_name: 'Panetone 500 g', unit: 'caixa', qty: 15, price_cents: 9500, day: '2025-12-12' },
    { item_key: 'panetone|caixa', item_name: 'Panetone', unit: 'caixa', qty: 8, price_cents: 9900, day: '2026-12-05' },
    { item_key: 'cafe|pacote', item_name: 'Café', unit: 'pacote', qty: 20, price_cents: 1500, day: '2025-12-10' },
    { item_key: 'cafe|pacote', item_name: 'Café', unit: 'pacote', qty: 20, price_cents: 1500, day: '2025-11-10' },
    { item_key: 'sorvete|caixa', item_name: 'Sorvete', unit: 'caixa', qty: 3, price_cents: 5000, day: '2026-12-10' },
  ];
  const rows = p.seasonalRows(bought, '2026-12');
  assert.deepEqual(rows.map((r) => [r.name, r.lastQty, r.lastSpend, r.lastTimes, r.nowQty]), [
    ['Panetone 500 g', 25, 232500, 2, 8],
    ['Café', 20, 30000, 1, 0],
  ]);
});

test('valor do estoque: por categoria, sem preço e dinheiro parado', () => {
  const products = [
    { item_key: 'a', name: 'Arroz', unit: 'pacote', category: 'Mercearia', stock_qty: 10 },
    { item_key: 'b', name: 'Feijão', unit: 'pacote', category: 'Mercearia', stock_qty: 4 },
    { item_key: 'c', name: 'Detergente', unit: 'unidade', category: '', stock_qty: 30 },
    { item_key: 'd', name: 'Sabão', unit: 'caixa', category: 'Limpeza', stock_qty: 2 },
    { item_key: 'e', name: 'Sem estoque', unit: 'caixa', category: 'Limpeza', stock_qty: 0 },
  ];
  const last = new Map([['a', { price_cents: 2300, day: '2026-12-10' }], ['b', { price_cents: 800, day: '2026-09-01' }], ['c', { price_cents: 250, day: '2026-12-01' }]]);
  const r = p.stockValue(products, last, '2026-12-16');
  assert.equal(r.total, 23000 + 3200 + 7500);
  assert.equal(r.count, 3);
  assert.deepEqual(r.categories.map((c) => [c.name, c.total]), [['Mercearia', 26200], ['Sem categoria', 7500]]);
  assert.deepEqual(r.noPrice.map((x) => x.name), ['Sabão']);
  assert.deepEqual(r.idle.map((x) => [x.name, x.idle]), [['Feijão', 106]]);
});

test('comprar antes do aumento: economia, dinheiro parado e quando não compensa', () => {
  // R$ 10,00, aumento de 10% em 10 dias, 2 por dia, sem estoque, sem taxa.
  let rows = p.aheadPlan({ price: 1000, pct: 10, perDay: 2, stock: 0, daysUntil: 10, covers: [30] });
  assert.deepEqual(rows[0], { cover: 30, qty: 80, after: 60, saving: 6000, cost: 0, net: 6000, money: 80000 });
  // Com taxa de 3% ao mês, a parte depois do aumento fica 10 + 15 dias parada em média.
  rows = p.aheadPlan({ price: 1000, pct: 10, perDay: 2, stock: 0, daysUntil: 10, rateBp: 300, covers: [30] });
  assert.equal(rows[0].cost, Math.round(60 * 1000 * 0.03 * (25 / 30)));
  assert.equal(rows[0].net, 6000 - rows[0].cost);
  // O estoque de hoje cobre até depois do aumento: só a parte que falta conta.
  rows = p.aheadPlan({ price: 1000, pct: 10, perDay: 2, stock: 30, daysUntil: 10, covers: [14] });
  assert.equal(rows[0].qty, 18);
  assert.equal(rows[0].after, 18);
  // Aumento pequeno e taxa alta: não compensa.
  rows = p.aheadPlan({ price: 1000, pct: 1, perDay: 2, stock: 0, daysUntil: 30, rateBp: 500, covers: [90] });
  assert.ok(rows[0].net < 0);
});

test('desconto por pagar antes: rendimento ao mês comparado com a taxa da conta', () => {
  const bill = { amount_cents: 100000, due_on: '2027-01-15', early_discount_cents: 2000 };
  let e = p.earlyPayment(bill, '2026-12-16', 150);
  assert.equal(e.pct, 2);
  assert.equal(e.days, 30);
  assert.equal(e.monthly, 2);
  assert.equal(e.worth, true);
  e = p.earlyPayment(bill, '2026-12-16', 250);
  assert.equal(e.worth, false);
  assert.equal(p.earlyPayment(bill, '2026-12-16', null).worth, null);
  assert.equal(p.earlyPayment(bill, '2027-01-15', 250).worth, true, 'no próprio vencimento é só ganho');
  assert.equal(p.earlyPayment({ ...bill, early_discount_cents: null }, '2026-12-16', 150), null);
  assert.equal(p.earlyPayment({ ...bill, early_discount_cents: 100000 }, '2026-12-16', 150), null);
});

test('compras por pessoa: pedidos, aprovações, diretos, proposta única e acima do menor', () => {
  const orders = [
    { id: 1, sent_by: 'Ana', approved_by: '', total_cents: 10000, freight_cents: 500, direct: 0, offers: 3 },
    { id: 2, sent_by: 'Ana', approved_by: '', total_cents: 20000, freight_cents: 0, direct: 1, offers: 0 },
    { id: 3, sent_by: 'Bia', approved_by: 'Ana', total_cents: 5000, freight_cents: 0, direct: 0, offers: 1 },
  ];
  const rows = p.teamPurchases(orders, new Set([3]), new Map([['Ana', 2], ['Caio', 4]]));
  assert.deepEqual(rows.map((r) => [r.name, r.orders, r.total, r.avg, r.approved, r.direct, r.single, r.above, r.quotes]), [
    ['Ana', 2, 30500, 15250, 1, 1, 0, 0, 2],
    ['Bia', 1, 5000, 5000, 0, 0, 1, 1, 0],
    ['Caio', 0, 0, 0, 0, 0, 0, 0, 4],
  ]);
});
