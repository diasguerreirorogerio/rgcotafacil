'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { itemKey, pctChange, lastPaidByKey, priceAlerts, productSummary, supplierStats } = require('../src/core/history');

test('itemKey junta o mesmo produto com acento, maiúsculas e pontuação diferentes', () => {
  assert.equal(itemKey('Café torrado, 500 g', 'pacote'), itemKey('CAFE  torrado 500 G', 'pacote'));
  assert.notEqual(itemKey('Café 500 g', 'pacote'), itemKey('Café 500 g', 'caixa'));
  assert.equal(itemKey('Óleo de soja', 'caixa'), 'oleo de soja|caixa');
});

test('pctChange arredonda e trata referência zero', () => {
  assert.equal(pctChange(1690, 1420), 19);
  assert.equal(pctChange(900, 1000), -10);
  assert.equal(pctChange(100, 0), null);
});

const row = (name, unit, supplier, price, bought, at) => ({
  item_key: itemKey(name, unit), item_name: name, unit, supplier_name: supplier, price_cents: price, bought, recorded_at: at,
});

test('lastPaidByKey fica com a compra mais recente de cada produto', () => {
  const m = lastPaidByKey([
    row('Café', 'pacote', 'A', 1300, 1, '2026-10-01 10:00:00'),
    row('Café', 'pacote', 'B', 1500, 0, '2026-11-01 10:00:00'),
    row('Café', 'pacote', 'B', 1420, 1, '2026-11-01 10:00:00'),
  ]);
  assert.equal(m.get(itemKey('Café', 'pacote')).price_cents, 1420);
});

test('priceAlerts marca só o que passa do limite, e 0 desliga', () => {
  const items = [{ id: 1, name: 'Café', unit: 'pacote' }, { id: 2, name: 'Arroz', unit: 'pacote' }, { id: 3, name: 'Novo', unit: 'pacote' }];
  const offers = [
    { id: 'sr', name: 'Santa Rita', prices: { 1: 1690, 2: 2200, 3: 999 } },
    { id: 'bv', name: 'Boa Vista', prices: { 1: 1562, 2: 2000 } },
  ];
  const lastPaid = lastPaidByKey([row('Café', 'pacote', 'BV', 1420, 1, '2026-11-01 10:00:00'), row('Arroz', 'pacote', 'SR', 2000, 1, '2026-11-01 10:00:00')]);
  const a = priceAlerts(items, offers, lastPaid, 10);
  // Café SR +19% e Arroz SR +10% exato (não passa). Café BV 1562 = +10% exato (não passa).
  assert.deepEqual(a.map((x) => [x.item.id, x.offer.id, x.change]), [[1, 'sr', 19]]);
  assert.equal(priceAlerts(items, offers, lastPaid, 9).length, 3);
  assert.equal(priceAlerts(items, offers, lastPaid, 0).length, 0);
});

test('productSummary e supplierStats', () => {
  const rows = [
    row('Café', 'pacote', 'A', 1300, 1, '2026-10-01 10:00:00'),
    row('Café', 'pacote', 'B', 1350, 0, '2026-10-01 10:00:00'),
    row('Café', 'pacote', 'B', 1420, 1, '2026-11-01 10:00:00'),
    row('Arroz', 'pacote', 'A', 2300, 0, '2026-11-01 10:00:00'),
  ];
  const s = productSummary(rows);
  assert.deepEqual(s.map((p) => [p.name, p.purchases, p.last && p.last.price_cents, p.change]), [['Arroz', 0, null, null], ['Café', 2, 1420, 9]]);
  const st = supplierStats(rows.filter((r) => r.item_name === 'Café'));
  assert.deepEqual(st.map((x) => [x.supplier, x.last.price_cents, x.min, x.max, x.bought]), [['A', 1300, 1300, 1300, 1], ['B', 1420, 1350, 1420, 1]]);
});
