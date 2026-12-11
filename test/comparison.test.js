'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare } = require('../src/core/comparison');

// Mesmo exemplo do protótipo: 8 itens, Santa Rita e Boa Vista responderam.
const items = [
  { id: 1, name: 'Arroz tipo 1, 5 kg', qty: 20, unit: 'pacote' },
  { id: 2, name: 'Feijão carioca, 1 kg', qty: 30, unit: 'pacote' },
  { id: 3, name: 'Óleo de soja, caixa com 20', qty: 4, unit: 'caixa' },
  { id: 4, name: 'Açúcar cristal, 5 kg', qty: 15, unit: 'pacote' },
  { id: 5, name: 'Café 500 g', qty: 24, unit: 'pacote' },
  { id: 6, name: 'Leite UHT, caixa com 12', qty: 10, unit: 'caixa' },
  { id: 7, name: 'Farinha de trigo, fardo com 10', qty: 5, unit: 'fardo' },
  { id: 8, name: 'Macarrão, fardo com 20', qty: 6, unit: 'fardo' },
];
const toPrices = (arr) => Object.fromEntries(arr.map((p, i) => [i + 1, p]));
const sr = { id: 'sr', name: 'Santa Rita', prices: toPrices([2490, 789, 12900, 1990, 1690, 5880, 4200, 5900]) };
const bv = { id: 'bv', name: 'Boa Vista', prices: toPrices([2350, 820, 12480, 2100, 1570, 6120, 3990, 5640]) };

test('totais por fornecedor', () => {
  const r = compare(items, [sr, bv]);
  assert.deepEqual(r.perSupplier.map((s) => [s.offer.id, s.total, s.full]), [['sr', 310680, true], ['bv', 305690, true]]);
});

test('menor preço por item, pedido dividido e economia', () => {
  const r = compare(items, [sr, bv]);
  assert.deepEqual(r.perItem.map((x) => x.best.offerId), ['bv', 'sr', 'bv', 'sr', 'bv', 'sr', 'bv', 'bv']);
  assert.equal(r.split, 300710); // R$ 3.007,10
  assert.equal(r.single.offer.id, 'bv');
  assert.equal(r.savings, 4980); // R$ 49,80
  assert.equal(r.suggestion.kind, 'dividir');
  assert.equal(r.missing, 0);
  const totals = Object.fromEntries(r.orders.map((o) => [o.offer.id, o.total]));
  assert.equal(totals.sr + totals.bv, r.split);
  assert.equal(r.orders.find((o) => o.offer.id === 'sr').lines.length, 3);
});

test('escolha manual muda o pedido e é marcada', () => {
  const r = compare(items, [sr, bv], { 1: 'sr' });
  const arroz = r.perItem[0];
  assert.equal(arroz.choice.offerId, 'sr');
  assert.equal(arroz.manual, true);
  assert.equal(r.split, 300710 - 2350 * 20 + 2490 * 20);
});

test('escolha manual para fornecedor sem preço é ignorada', () => {
  const partial = { id: 'pn', name: 'Ponte Nova', prices: { 1: 2540 } };
  const r = compare(items, [sr, bv, partial], { 2: 'pn' });
  assert.equal(r.perItem[1].choice.offerId, 'sr');
});

test('fornecedor parcial: conta itens e não vale como fornecedor único', () => {
  const partial = { id: 'pn', name: 'Ponte Nova', prices: { 1: 2000, 2: null } };
  const r = compare(items, [partial]);
  assert.equal(r.perSupplier[0].count, 1);
  assert.equal(r.perSupplier[0].full, false);
  assert.equal(r.single, null);
  assert.equal(r.missing, 7);
  assert.equal(r.suggestion.kind, 'dividir_obrigatorio');
});

test('empate fica com o primeiro fornecedor', () => {
  const a = { id: 'a', name: 'A', prices: { 1: 1000 } };
  const b = { id: 'b', name: 'B', prices: { 1: 1000 } };
  const r = compare([items[0]], [a, b]);
  assert.equal(r.perItem[0].best.offerId, 'a');
  assert.equal(r.suggestion.kind, 'um_fornecedor');
});

test('dividir quase não compensa abaixo do mínimo', () => {
  const two = items.slice(0, 2);
  const a = { id: 'a', name: 'A', prices: { 1: 1000, 2: 1000 } };
  const b = { id: 'b', name: 'B', prices: { 1: 1001, 2: 990 } };
  const r = compare(two, [a, b]);
  assert.equal(r.suggestion.kind, 'dividir_nao_compensa');
  assert.ok(r.savings < 2000);
  const r2 = compare(two, [a, b], {}, { minSavingsCents: 10 });
  assert.equal(r2.suggestion.kind, 'dividir');
});

test('sem respostas e lista vazia', () => {
  assert.equal(compare(items, []).suggestion.kind, 'sem_respostas');
  assert.equal(compare([], [sr]).suggestion.kind, 'lista_vazia');
});

test('quantidade fracionada', () => {
  const kg = [{ id: 1, name: 'Queijo', qty: 1.5, unit: 'kg' }];
  const r = compare(kg, [{ id: 'a', name: 'A', prices: { 1: 3333 } }]);
  assert.equal(r.split, 5000); // 49,995 -> 50,00
});
