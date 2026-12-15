'use strict';
// Regras da quarta rodada, sem servidor: preço de venda e margem, preço-alvo, nota x pedido, aparelhos e dados de entrega.
const test = require('node:test');
const assert = require('node:assert/strict');
const { roundUp10, suggestedSale, marginPct, markupPct, pricingRows, targetCheck } = require('../src/core/pricing');
const { matchLines, checkInvoice, bestOrder } = require('../src/core/invoicecheck');
const { sessionRef, describeAgent } = require('../src/core/devices');
const { words, nameScore } = require('../src/core/names');
const { orderText } = require('../src/core/whatsapp');
const { itemKey } = require('../src/core/history');

test('preço de venda: arredonda de 10 em 10 centavos para cima, margem e acréscimo', () => {
  assert.equal(roundUp10(1234), 1240);
  assert.equal(roundUp10(1240), 1240);
  assert.equal(suggestedSale(1000, 30), 1300);
  assert.equal(suggestedSale(999, 30), 1300, '12,987 vira 13,00');
  assert.equal(suggestedSale(0, 30), null);
  assert.equal(suggestedSale(null, 30), null);
  assert.equal(marginPct(1000, 1300), 23.1);
  assert.equal(markupPct(1000, 1300), 30);
  assert.equal(marginPct(1000, null), null);
  assert.equal(markupPct(null, 1300), null);
});

test('preço de venda: linhas com acréscimo por categoria, avisos e ordem (abaixo do custo primeiro)', () => {
  const p = (id, name, category, sale, updated = null) => ({ id, name, unit: 'pacote', category, item_key: itemKey(name, 'pacote'), sale_cents: sale, sale_updated_at: updated });
  const products = [
    p(1, 'Arroz', 'Mercearia', 1500, '2026-12-01 10:00:00'),
    p(2, 'Detergente', 'Limpeza', 200, '2026-12-01 10:00:00'),
    p(3, 'Café', 'Mercearia', null),
    p(4, 'Feijão', 'Mercearia', 900, '2026-12-01 10:00:00'),
    p(5, 'Sem custo nem venda', 'Mercearia', null),
    p(6, 'Açúcar', 'Mercearia', 700, '2026-12-10 10:00:00'),
  ];
  const last = new Map([
    [itemKey('Arroz', 'pacote'), { price_cents: 1000, recorded_at: '2026-11-20 10:00:00', supplier_name: 'Santa Rita' }],
    [itemKey('Detergente', 'pacote'), { price_cents: 250, recorded_at: '2026-11-20 10:00:00', supplier_name: 'Boa Vista' }],
    [itemKey('Café', 'pacote'), { price_cents: 1450, recorded_at: '2026-11-20 10:00:00', supplier_name: 'Santa Rita' }],
    [itemKey('Feijão', 'pacote'), { price_cents: 800, recorded_at: '2026-12-05 10:00:00', supplier_name: 'Santa Rita' }],
    [itemKey('Açúcar', 'pacote'), { price_cents: 500, recorded_at: '2026-12-05 10:00:00', supplier_name: 'Santa Rita' }],
  ]);
  const rows = pricingRows(products, last, { defaultPct: 30, categoryPcts: new Map([['Limpeza', 50]]) });
  assert.deepEqual(rows.map((r) => r.product.name), ['Detergente', 'Feijão', 'Café', 'Açúcar', 'Arroz']);
  const by = Object.fromEntries(rows.map((r) => [r.product.name, r]));
  assert.equal(by.Detergente.pct, 50, 'categoria com acréscimo próprio');
  assert.equal(by.Detergente.suggested, 380);
  assert.equal(by.Detergente.belowCost, true);
  assert.equal(by['Feijão'].low, true, 'R$ 9,00 fica abaixo de 8,00 + 30%');
  assert.equal(by['Feijão'].belowCost, false);
  assert.equal(by['Café'].sale, null);
  assert.equal(by['Café'].suggested, 1890);
  assert.equal(by.Arroz.low, false);
  assert.equal(by.Arroz.costChanged, false);
  assert.equal(by['Açúcar'].costChanged, false, 'o preço de venda foi salvo depois do custo novo');
  assert.equal(by['Feijão'].costChanged, true, 'o custo mudou depois do preço de venda');
  assert.ok(!by['Sem custo nem venda']);
});

test('preço-alvo: só entram os itens cujo preço escolhido passou do alvo, com o valor a mais vezes a quantidade', () => {
  const perItem = [
    { item: { id: 1, name: 'Café', qty: 24 }, choice: { price: 1500 } },
    { item: { id: 2, name: 'Arroz', qty: 20 }, choice: { price: 2300 } },
    { item: { id: 3, name: 'Feijão', qty: 10 }, choice: null },
    { item: { id: 4, name: 'Óleo', qty: 5 }, choice: { price: 700 } },
  ];
  const check = targetCheck(perItem, new Map([[1, 1400], [2, 2300], [3, 500]]));
  assert.equal(check.rows.length, 1);
  assert.equal(check.rows[0].item.name, 'Café');
  assert.equal(check.rows[0].over, 2400);
  assert.equal(check.over, 2400);
  assert.equal(targetCheck(perItem, new Map()).rows.length, 0);
});

test('nomes: palavras sem acento e unidades juntas; a nota longa combina com o nome curto da loja', () => {
  assert.deepEqual([...words('Café Torrado 500 g')], ['cafe', 'torrado', '500g']);
  assert.deepEqual([...words('CAFE TORRADO MOIDO 500G')], ['cafe', 'torrado', 'moido', '500g']);
  assert.ok(nameScore('Café 500 g', 'CAFE TORRADO MOIDO 500G') >= 0.6);
  assert.equal(nameScore('Café 500 g', 'Detergente 500 ml'), 0);
  assert.equal(nameScore('', 'Café'), 0);
});

const ORDER = [
  { id: 11, name: 'Café 500 g', qty: 24, unit: 'pacote', price_cents: 1450 },
  { id: 12, name: 'Arroz 5 kg', qty: 20, unit: 'pacote', price_cents: 2300 },
  { id: 13, name: 'Detergente 500 ml', qty: 12, unit: 'unidade', price_cents: 250 },
  { id: 14, name: 'Feijão 1 kg', qty: 10, unit: 'pacote', price_cents: 800 },
];

test('nota x pedido: preço acima, quantidade a mais e a menos, outra unidade, itens fora e faltando', () => {
  const note = [
    { name: 'CAFE TORRADO MOIDO 500G', qty: 24, unit: 'pacote', unitCents: 1500 }, // preço acima
    { name: 'ARROZ TIPO 1 5KG', qty: 22, unit: 'pacote', unitCents: 2300 }, // quantidade a mais
    { name: 'DETERGENTE LIQUIDO 500ML', qty: 1, unit: 'caixa', unitCents: 3000, unitRaw: 'CX' }, // outra unidade, total igual
    { name: 'SACOLA PLASTICA', qty: 100, unit: 'unidade', unitCents: 10 }, // fora do pedido
  ];
  const c = checkInvoice(ORDER, note);
  const kinds = Object.fromEntries(c.rows.map((r) => [r.line.id, r.kind]));
  assert.deepEqual(kinds, { 11: 'preco_maior', 12: 'qtd_maior', 13: 'embalagem' });
  assert.deepEqual(c.extra.map((n) => n.name), ['SACOLA PLASTICA']);
  assert.deepEqual(c.missing.map((l) => l.id), [14]);
  assert.equal(c.chargedMore, 50 * 24 + 2300 * 2);
  assert.equal(c.ok, false);
  assert.equal(c.noteTotal, 1500 * 24 + 2300 * 22 + 3000 + 1000);
  assert.equal(c.orderTotal, 1450 * 24 + 2300 * 20 + 250 * 12 + 800 * 10);
});

test('nota x pedido: tudo igual confere; preço menor e diferença de centavo não acusam', () => {
  const note = ORDER.map((l) => ({ name: l.name.toUpperCase(), qty: l.qty, unit: l.unit, unitCents: l.price_cents }));
  note[0].unitCents = 1451; // dentro da tolerância
  note[1].unitCents = 2200; // mais barato
  const c = checkInvoice(ORDER, note);
  assert.equal(c.ok, true);
  assert.equal(c.chargedMore, 0);
  assert.equal(c.rows.find((r) => r.line.id === 12).kind, 'preco_menor');
  // Quantidade e valor diferentes.
  const d = checkInvoice([ORDER[3]], [{ name: 'FEIJAO CARIOCA 1KG', qty: 12, unit: 'pacote', unitCents: 900 }]);
  assert.equal(d.rows[0].kind, 'diferente');
  assert.equal(d.chargedMore, 900 * 12 - 800 * 10);
  // Quantidade a menos com o mesmo preço.
  const e = checkInvoice([ORDER[3]], [{ name: 'FEIJAO CARIOCA 1KG', qty: 8, unit: 'pacote', unitCents: 800 }]);
  assert.equal(e.rows[0].kind, 'qtd_menor');
  assert.equal(e.ok, false);
});

test('nota x pedido: o código de barras liga mesmo com nome diferente; escolhe o pedido que mais combina', () => {
  const eanKeys = new Map([['7891234567895', itemKey('Café 500 g', 'pacote')]]);
  const pairs = matchLines(ORDER, [{ name: 'PRODUTO 123', qty: 24, unit: 'pacote', unitCents: 1450, ean: '7891234567895' }], eanKeys);
  assert.deepEqual(pairs, [[0, 0]]);
  const note = [{ name: 'CAFE 500G', qty: 24, unit: 'pacote', unitCents: 1450 }, { name: 'ARROZ 5KG', qty: 20, unit: 'pacote', unitCents: 2300 }];
  const cands = [
    { id: 1, sent_at: '2026-11-01 10:00:00', lines: [ORDER[0]] },
    { id: 2, sent_at: '2026-12-01 10:00:00', lines: [ORDER[0], ORDER[1]] },
    { id: 3, sent_at: '2026-12-02 10:00:00', lines: [ORDER[0], ORDER[1]] },
    { id: 4, sent_at: '2026-12-03 10:00:00', lines: [ORDER[3]] },
  ];
  assert.equal(bestOrder(cands, note, '2026-12-03 09:00:00').id, 3, 'mais linhas e, no empate, a data mais perto');
  assert.equal(bestOrder([cands[3]], note, '2026-12-03 09:00:00'), null);
});

test('aparelhos: referência que não revela a sessão e nome do navegador', () => {
  const a = sessionRef('abc');
  assert.equal(a.length, 20);
  assert.notEqual(a, 'abc');
  assert.equal(a, sessionRef('abc'));
  assert.notEqual(a, sessionRef('abd'));
  assert.equal(describeAgent('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), 'Chrome no Android');
  assert.equal(describeAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari no iPhone');
  assert.equal(describeAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36 Edg/131.0'), 'Edge no Windows');
  assert.equal(describeAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox no Mac');
  assert.equal(describeAgent(''), 'Aparelho desconhecido');
});

test('pedido pelo WhatsApp leva os dados de entrega da loja (só os preenchidos)', () => {
  const base = {
    shop: 'Mercadinho', supplierName: 'Santa Rita', title: 'Semana',
    lines: [{ item: { name: 'Café', qty: 2, unit: 'pacote' }, price: 1500, subtotal: 3000 }], total: 3000,
  };
  const text = orderText({ ...base, store: { address: 'Rua A, 10', hours: 'Seg a sex, 7h às 11h', phone: '', delivery_note: 'Descarga nos fundos' } });
  assert.match(text, /Entregar em: Rua A, 10\nRecebimento: Seg a sex, 7h às 11h\nRecado: Descarga nos fundos/);
  assert.doesNotMatch(text, /Telefone:/);
  assert.match(text, /Pode confirmar, por favor\?$/);
  assert.doesNotMatch(orderText({ ...base, store: { address: '', hours: '', phone: '', delivery_note: '' } }), /Entregar em/);
  assert.doesNotMatch(orderText(base), /Entregar em/);
});
