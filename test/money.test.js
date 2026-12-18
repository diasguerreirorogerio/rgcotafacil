'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMoney, parseQty, formatBRL, formatQty, lineTotal, centsToInput } = require('../src/core/money');

const plain = (s) => s.replace(/ /g, ' ');

test('parseMoney lê preços no jeito brasileiro', () => {
  assert.equal(parseMoney('24,90'), 2490);
  assert.equal(parseMoney('R$ 1.234,56'), 123456);
  assert.equal(parseMoney('24.90'), 2490);
  assert.equal(parseMoney('1.500'), 150000);
  assert.equal(parseMoney('100.000'), 10000000);
  assert.equal(parseMoney('1.234.567'), 123456700);
  assert.equal(parseMoney('1.5'), 150);
  assert.equal(parseMoney('7'), 700);
  assert.equal(parseMoney('0,1'), 10);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('abc'), null);
  assert.equal(parseMoney('-5'), null);
  assert.equal(parseMoney('1,2,3'), null);
});

test('parseQty aceita decimais e recusa zero', () => {
  assert.equal(parseQty('20'), 20);
  assert.equal(parseQty('1,5'), 1.5);
  assert.equal(parseQty('0'), null);
  assert.equal(parseQty('x'), null);
});

test('formatação de dinheiro e quantidade', () => {
  assert.equal(plain(formatBRL(300710)), 'R$ 3.007,10');
  assert.equal(formatQty(20, 'pacote'), '20 pacotes');
  assert.equal(formatQty(1, 'caixa'), '1 caixa');
  assert.equal(formatQty(1.5, 'kg'), '1,5 kg');
  assert.equal(centsToInput(2490), '24,90');
  assert.equal(centsToInput(null), '');
});

test('lineTotal arredonda ao centavo', () => {
  assert.equal(lineTotal(2490, 20), 49800);
  assert.equal(lineTotal(333, 1.5), 500); // 4,995 -> 5,00
});
