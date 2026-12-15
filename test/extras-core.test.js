'use strict';
// Regras novas, sem servidor: divisão com frete e pedido mínimo, condição de pagamento, reposição,
// código do aplicativo autenticador e resumo semanal.
const test = require('node:test');
const assert = require('node:assert/strict');
const { freightFor, missingForMin, evaluate, bestSplit, splitPlan } = require('../src/core/split');
const { parseTerms, installmentsFor, addDays, splitAmount } = require('../src/core/payterms');
const { restockSuggestions } = require('../src/core/stock');
const totp = require('../src/core/totp');
const { weekKey, isDigestTime, digestLines } = require('../src/digest');

const items = [{ id: 1, qty: 24 }, { id: 2, qty: 20 }];
const offer = (id, prices, terms = {}) => ({ id, name: `F${id}`, prices, ...terms });

test('frete: grátis acima do valor, falta para o mínimo e soma da divisão', () => {
  const o = offer(1, {}, { freight_cents: 2500, free_freight_cents: 50000, min_order_cents: 30000 });
  assert.equal(freightFor(o, 10000), 2500);
  assert.equal(freightFor(o, 50000), 0);
  assert.equal(freightFor(o, 0), 0);
  assert.equal(freightFor(offer(2, {}), 10000), 0, 'sem frete informado conta como zero');
  assert.equal(missingForMin(o, 10000), 20000);
  assert.equal(missingForMin(o, 40000), 0);
  const a = offer(1, { 1: 1500, 2: 2300 }, { freight_cents: 2500 });
  const b = offer(2, { 1: 1420, 2: 2400 });
  const ev = evaluate(items, [a, b], new Map([[1, 2], [2, 1]]));
  assert.equal(ev.goods, 1420 * 24 + 2300 * 20);
  assert.equal(ev.freight, 2500);
  assert.equal(ev.total, ev.goods + 2500);
});

test('melhor divisão: o frete pode fazer comprar tudo de um só, e o pedido mínimo é respeitado', () => {
  const a = offer(1, { 1: 1500, 2: 2300 }, { freight_cents: 2500 });
  const b = offer(2, { 1: 1420, 2: 2400 });
  const best = bestSplit(items, [a, b]);
  assert.deepEqual([...best.assign.values()], [2, 2], 'tudo do fornecedor sem frete');
  assert.equal(best.total, 1420 * 24 + 2400 * 20);

  // Sem frete, mas com pedido mínimo alto no mais barato do café: o café vai junto com o arroz.
  const c = offer(3, { 1: 1500, 2: 2300 }, { min_order_cents: 70000 });
  const d = offer(4, { 1: 1420, 2: 2400 });
  const b2 = bestSplit(items, [c, d]);
  assert.equal(b2.short.length, 0);
  const plan = splitPlan(items, [c, d], [
    { item: items[0], choice: { offerId: 4 } }, { item: items[1], choice: { offerId: 3 } },
  ]);
  assert.equal(plan.terms, true);
  assert.ok(plan.current.short.length, 'a divisão de hoje fica abaixo do mínimo');
  assert.equal(plan.best.short.length, 0);
});

test('condição de pagamento vira parcelas com vencimento', () => {
  assert.deepEqual(parseTerms('À vista no Pix'), { days: [0], known: true });
  assert.deepEqual(parseTerms('Boleto 28/56 dias'), { days: [28, 56], known: true });
  assert.deepEqual(parseTerms('3x no boleto'), { days: [30, 60, 90], known: true });
  assert.deepEqual(parseTerms('30 dias'), { days: [30], known: true });
  assert.deepEqual(parseTerms('Cartão'), { days: [0], known: true });
  assert.deepEqual(parseTerms('combinar'), { days: [0], known: false });
  assert.deepEqual(splitAmount(10000, 3), [3334, 3333, 3333]);
  assert.equal(addDays('2026-12-20', 30), '2027-01-19');
  const r = installmentsFor('Boleto 28/56', 10001, '2026-12-11');
  assert.deepEqual(r.parts.map((p) => [p.due_on, p.amount_cents, p.installment, p.installments]),
    [['2027-01-08', 5001, 1, 2], ['2027-02-05', 5000, 2, 2]]);
});

test('reposição: pelo estoque mínimo e pelo ritmo das compras', () => {
  const products = [
    { id: 1, item_key: 'cafe', name: 'Café', unit: 'pacote', qty: 24, stock_qty: 3, min_qty: 5 },
    { id: 2, item_key: 'arroz', name: 'Arroz', unit: 'pacote', qty: 20, stock_qty: null, min_qty: null },
    { id: 3, item_key: 'oleo', name: 'Óleo', unit: 'caixa', qty: 2, stock_qty: 10, min_qty: 5 },
    { id: 4, item_key: 'acucar', name: 'Açúcar', unit: 'fardo', qty: 1, stock_qty: null, min_qty: null },
  ];
  const bought = [
    { item_key: 'arroz', qty: 20, recorded_at: '2026-11-01 10:00:00' },
    { item_key: 'arroz', qty: 20, recorded_at: '2026-11-08 10:00:00' },
    { item_key: 'arroz', qty: 22, recorded_at: '2026-11-15 10:00:00' },
    // Açúcar só duas vezes: ainda não dá para saber o ritmo.
    { item_key: 'acucar', qty: 1, recorded_at: '2026-11-01 10:00:00' },
    { item_key: 'acucar', qty: 1, recorded_at: '2026-11-08 10:00:00' },
  ];
  const s = restockSuggestions(products, bought, '2026-11-21');
  assert.deepEqual(s.map((x) => [x.product.name, x.reason]), [['Café', 'estoque'], ['Arroz', 'ritmo']]);
  assert.equal(s[0].qty, 24, 'repõe a quantidade de costume quando ela passa do dobro do mínimo');
  assert.equal(s[1].everyDays, 7);
  assert.equal(s[1].dueInDays, 1);
  assert.equal(restockSuggestions(products, bought, '2026-11-17').length, 1, 'arroz ainda não está perto');
});

test('código do aplicativo autenticador (o mesmo do Google Authenticator) e códigos de recuperação', () => {
  // Vetor de teste da RFC 6238 (segredo "12345678901234567890", 59 segundos).
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.codeAt(secret, new Date(59 * 1000)), '287082');
  const now = new Date('2026-12-11T15:00:00Z');
  const code = totp.codeAt(secret, now);
  const step = totp.verify(secret, code, { now });
  assert.ok(step > 0);
  assert.equal(totp.verify(secret, code, { now, lastStep: step }), null, 'o mesmo código não vale duas vezes');
  assert.ok(totp.verify(secret, code, { now: new Date(now.getTime() + 30 * 1000) }), 'aceita o intervalo vizinho');
  assert.equal(totp.verify(secret, code, { now: new Date(now.getTime() + 120 * 1000) }), null);
  assert.equal(totp.verify(secret, '12345', { now }), null);
  assert.match(totp.otpauthUrl({ secret, account: 'ana@x.com' }), /^otpauth:\/\/totp\/Cota%20F%C3%A1cil%3Aana%40x\.com\?secret=/);
  const codes = totp.recoveryCodes();
  assert.equal(new Set(codes).size, 8);
  assert.match(codes[0], /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal(totp.normalizeRecovery(' ABCDE-fghij '), 'abcdefghij');
  assert.equal(totp.base32Decode(totp.base32Encode(Buffer.from('oi'))).toString(), 'oi');
});

test('resumo semanal: segunda de manhã, uma chave por semana e só quando há o que contar', () => {
  assert.equal(weekKey(new Date('2026-12-11T15:00:00Z')), '2026-12-07');
  assert.equal(weekKey(new Date('2026-12-14T11:30:00Z')), '2026-12-14');
  assert.equal(isDigestTime(new Date('2026-12-14T11:30:00Z')), true, 'segunda 8h30 em São Paulo');
  assert.equal(isDigestTime(new Date('2026-12-14T10:30:00Z')), false, 'segunda 7h30');
  assert.equal(isDigestTime(new Date('2026-12-15T20:00:00Z')), true, 'terça ainda manda, se o servidor estava parado');
  assert.equal(isDigestTime(new Date('2026-12-16T12:00:00Z')), false);
  const empty = { spent: 0, boughtItems: 0, saved: 0, open: [], waiting: 0, overdue: { n: 0, total: 0 }, soon: { n: 0, total: 0 } };
  assert.deepEqual(digestLines(empty), []);
  const lines = digestLines({ ...empty, spent: 12345, boughtItems: 3, open: [{ title: 'Semana', invited: 2, responded: 1 }], overdue: { n: 1, total: 5000 } });
  assert.match(lines.join('\n'), /Compras registradas: R\$\s123,45 \(3 itens\)/);
  assert.match(lines.join('\n'), /Semana: 1 de 2 fornecedores responderam/);
  assert.match(lines.join('\n'), /1 conta vencida, R\$\s50,00/);
});
