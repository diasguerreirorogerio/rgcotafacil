'use strict';
// Regras da quinta rodada, sem servidor: dia útil, curva ABC, inflação da loja, mudanças de preço, contagem e textos.
const test = require('node:test');
const assert = require('node:assert/strict');
const { easter, holidays, notBusinessReason, nextBusinessDay } = require('../src/core/businessdays');
const { abcCurve } = require('../src/core/abc');
const { storeInflation, avgByKey } = require('../src/core/inflation');
const { diffPrices } = require('../src/core/pricechanges');
const { parseCount, supplierKey } = require('../src/compras');
const { orderText } = require('../src/core/whatsapp');

test('dia útil: Páscoa, feriados nacionais e móveis', () => {
  const day = (d) => d.toISOString().slice(0, 10);
  assert.equal(day(easter(2026)), '2026-04-05');
  assert.equal(day(easter(2027)), '2027-03-28');
  assert.equal(day(easter(2025)), '2025-04-20');
  const h = holidays(2027);
  assert.equal(h.get('2027-02-08'), 'Carnaval');
  assert.equal(h.get('2027-02-09'), 'Carnaval');
  assert.equal(h.get('2027-03-26'), 'Sexta-feira Santa');
  assert.equal(h.get('2027-05-27'), 'Corpus Christi');
  assert.equal(h.get('2027-11-20'), 'Dia da Consciência Negra');
  assert.equal(h.get('2027-12-25'), 'Natal');
});

test('dia útil: fim de semana e feriado passam para o próximo dia útil', () => {
  assert.equal(nextBusinessDay('2026-12-16'), '2026-12-16', 'quarta-feira comum fica');
  assert.equal(nextBusinessDay('2026-12-19'), '2026-12-21', 'sábado vai para segunda');
  assert.equal(nextBusinessDay('2026-12-20'), '2026-12-21', 'domingo vai para segunda');
  assert.equal(nextBusinessDay('2026-12-25'), '2026-12-28', 'Natal numa sexta vai para segunda');
  assert.equal(nextBusinessDay('2027-02-06'), '2027-02-10', 'sábado antes do Carnaval vai para a quarta de cinzas');
  assert.equal(nextBusinessDay('2027-01-01'), '2027-01-04');
  assert.equal(notBusinessReason('2026-12-19'), 'sábado');
  assert.equal(notBusinessReason('2026-12-25'), 'Natal');
  assert.equal(notBusinessReason('2026-12-16'), null);
});

test('curva ABC: soma por produto, ordena pelo gasto e separa em A, B e C', () => {
  const r = (key, price, qty, at = '2026-12-01 10:00:00') => ({ item_key: key, item_name: key.toUpperCase(), unit: 'un', qty, price_cents: price, recorded_at: at });
  const rows = [
    r('a', 1000, 70), // 70.000
    r('b', 1000, 10), // 10.000
    r('c', 500, 20), // 10.000 (empata com b, vence pelo nome)
    r('d', 100, 50), // 5.000
    r('e', 100, 30), r('e', 100, 20), // 5.000 em duas compras
  ];
  const c = abcCurve(rows);
  assert.equal(c.total, 100000);
  // O produto que cruza os 80% ainda é A; o que cruza os 95% ainda é B.
  assert.deepEqual(c.items.map((x) => [x.key, x.cls]), [['a', 'A'], ['b', 'A'], ['c', 'B'], ['d', 'B'], ['e', 'C']]);
  assert.equal(c.items[0].share, 0.7);
  assert.equal(c.items[2].cum, 0.9);
  assert.equal(c.items[4].buys, 2);
  assert.equal(c.items[4].qty, 50);
  assert.deepEqual(c.classes.A, { count: 2, total: 80000, share: 0.8 });
  assert.equal(c.classes.B.count, 2);
  assert.equal(c.classes.C.share, 0.05);
  assert.deepEqual(abcCurve([]).items, []);
});

test('inflação da loja: preço médio ponderado, índice pelas quantidades do mês e produtos sem comparação', () => {
  const r = (key, price, qty) => ({ item_key: key, item_name: key, unit: 'un', qty, price_cents: price });
  const before = [r('cafe', 1000, 10), r('cafe', 1200, 10), r('arroz', 2000, 5)];
  const now = [r('cafe', 1210, 20), r('arroz', 1900, 10), r('novo', 500, 3)];
  const avg = avgByKey(before);
  assert.equal(avg.get('cafe').avg, 1100);
  const x = storeInflation(now, before);
  assert.equal(x.compared, 2);
  assert.equal(x.onlyNow, 1);
  // Pago agora: 24.200 + 19.000 = 43.200. Aos preços de antes: 22.000 + 20.000 = 42.000.
  assert.equal(Math.round(x.index * 10000), 286);
  assert.equal(x.impact, 1200);
  assert.deepEqual(x.items.map((i) => [i.key, Math.round(i.change * 100)]), [['cafe', 10], ['arroz', -5]]);
  assert.equal(x.items[0].impact, 2200);
  assert.equal(storeInflation(now, []).index, null);
});

test('mudanças de preço: só o que mudou ou saiu; preço novo num item vazio não conta', () => {
  assert.deepEqual(diffPrices({ 1: 1500, 2: 2300, 3: 900 }, { 1: 1500, 2: 2100, 4: 700 }), [
    { itemId: 2, old: 2300, new: 2100 },
    { itemId: 3, old: 900, new: null },
  ]);
  assert.deepEqual(diffPrices({}, { 1: 100 }), []);
  assert.deepEqual(diffPrices({ 1: 100 }, { 1: 100 }), []);
});

test('contagem: aceita zero, em branco é não contado, texto é inválido; nome do fornecedor sem acento', () => {
  assert.equal(parseCount('0'), 0);
  assert.equal(parseCount('0,0'), 0);
  assert.equal(parseCount(''), undefined);
  assert.equal(parseCount('  '), undefined);
  assert.equal(parseCount('2,5'), 2.5);
  assert.equal(parseCount('12'), 12);
  assert.equal(parseCount('doze'), null);
  assert.equal(parseCount('-3'), null);
  assert.equal(supplierKey('  Distribuidora  SÃO  João '), 'distribuidora sao joao');
});

test('pedido pelo WhatsApp leva a observação da loja embaixo do item', () => {
  const text = orderText({
    shop: 'Mercadinho', title: 'Semana', supplierName: 'Santa Rita', total: 36000,
    lines: [{ item: { name: 'Café 500 g', qty: 24, unit: 'pacote', note: 'validade de 6 meses ou mais' }, price: 1500, subtotal: 36000 }],
  });
  assert.match(text, /• 24 pacotes de Café 500 g, a R\$\s15,00 \(R\$\s360,00\)\n {2}Obs\.: validade de 6 meses ou mais/);
  const plain = orderText({ shop: 'M', title: 'T', supplierName: 'S', total: 100, lines: [{ item: { name: 'X', qty: 1, unit: 'unidade', note: '' }, price: 100, subtotal: 100 }] });
  assert.doesNotMatch(plain, /Obs\./);
});
