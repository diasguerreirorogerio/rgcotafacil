'use strict';
// Contas da décima quarta rodada, sem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  expenseSummary, markdownPct, markdownPrice, markdownRows, byLocation, kitCost, kitPrice, kitPurchase, duplicatePayables, suspensionOf,
  rotationRows, volumeDeal, statementTotals, statementText, idleSuppliers,
} = require('../src/core/stockroom');

const TODAY = '2026-12-18';

test('despesas do caixa: meses, categorias, forma de pagar e média dos meses fechados', () => {
  const rows = [
    { spent_on: '2026-12-02', category: 'Gelo e gás', method: 'dinheiro', amount_cents: 3000 },
    { spent_on: '2026-12-10', category: 'Limpeza', method: 'pix', amount_cents: 2500 },
    { spent_on: '2026-11-05', category: 'Gelo e gás', method: 'dinheiro', amount_cents: 4000 },
    { spent_on: '2026-10-05', category: 'Outra coisa', method: 'cartao', amount_cents: 2000 },
    { spent_on: '2026-08-05', category: 'Limpeza', method: 'pix', amount_cents: 99999 },
  ];
  const s = expenseSummary(rows, TODAY, 3);
  assert.deepEqual(s.months.map((m) => m.month), ['2026-12', '2026-11', '2026-10']);
  assert.equal(s.months[0].total, 5500);
  assert.equal(s.months[0].count, 2);
  assert.deepEqual(s.months[0].byMethod, { dinheiro: 3000, pix: 2500 });
  assert.deepEqual(s.cats, ['Gelo e gás', 'Limpeza', 'Outra coisa'], 'as da lista primeiro, as outras depois; agosto fica fora');
  assert.equal(s.avg, 3000);
  assert.equal(expenseSummary([], TODAY).avg, null);
});

test('rebaixa: porcentagem pelos dias, preço que não desce do custo até os 2 últimos dias', () => {
  assert.deepEqual([16, 15, 10, 5, 2, 0, -1].map(markdownPct), [null, 10, 20, 30, 50, 50, null]);
  assert.deepEqual(markdownPrice({ sale: 1000, cost: 500, left: 8 }), { pct: 20, price: 800, floored: false, realPct: 20, belowCost: false });
  const floored = markdownPrice({ sale: 1000, cost: 755, left: 4 });
  assert.equal(floored.price, 760);
  assert.ok(floored.floored);
  assert.equal(floored.realPct, 24);
  const last = markdownPrice({ sale: 1000, cost: 755, left: 1 });
  assert.equal(last.price, 500);
  assert.ok(last.belowCost);
  assert.equal(markdownPrice({ sale: 1000, cost: 1200, left: 9 }), null, 'custo acima do preço: não sobra o que baixar');
  assert.equal(markdownPrice({ sale: null, left: 3 }), null);
  assert.equal(markdownPrice({ sale: 1000, left: 30 }), null);

  const products = new Map([[1, { id: 1, name: 'Iogurte', sale_cents: 500, pack_qty: 6 }], [2, { id: 2, name: 'Queijo', sale_cents: null }]]);
  const rows = markdownRows([
    { id: 10, product_id: 1, qty: 2, expires_on: '2026-12-26' },
    { id: 11, product_id: 2, qty: 1, expires_on: '2026-12-19' },
    { id: 12, product_id: 1, qty: 1, expires_on: '2027-02-01' },
    { id: 13, product_id: 1, qty: 1, expires_on: '2026-12-10' },
    { id: 14, product_id: 1, qty: 1, expires_on: '2026-12-20', closed_at: '2026-12-01' },
  ], (l) => products.get(l.product_id), (p) => (p.id === 1 ? 300 : null), TODAY);
  assert.deepEqual(rows.map((r) => r.lot.id), [11, 10]);
  assert.equal(rows[1].saleQty, 12, 'fardos viram unidades');
  assert.equal(rows[1].md.price, 400);
  assert.equal(rows[1].atRisk, 3600);
  assert.equal(rows[1].recover, 4800);
  assert.equal(rows[0].md, null);
});

test('endereço: corredor 2 antes do 10, mesmo endereço junto e sem endereço no fim', () => {
  const groups = byLocation([
    { name: 'Sabão', location: 'Corredor 10' }, { name: 'Arroz', location: 'Corredor 2' }, { name: 'Feijão', location: 'corredor 2' },
    { name: 'Avulso', location: '' }, { name: 'Leite', location: 'Câmara fria' },
  ]);
  assert.deepEqual(groups.map((g) => [g.location, g.products.map((p) => p.name)]), [
    ['Câmara fria', ['Leite']], ['Corredor 2', ['Arroz', 'Feijão']], ['Corredor 10', ['Sabão']], ['', ['Avulso']],
  ]);
});

test('cestas: custo pelo último preço, preço sugerido, economia do cliente e compra para várias', () => {
  const products = new Map([
    [1, { id: 1, name: 'Arroz', unit: 'pacote', item_key: 'arroz', sale_cents: 2500 }],
    [2, { id: 2, name: 'Óleo', unit: 'caixa', item_key: 'oleo', pack_qty: 20, sale_cents: 800 }],
    [3, { id: 3, name: 'Doce', unit: 'pacote', item_key: 'doce' }],
  ]);
  const last = new Map([['arroz', { price_cents: 2000 }], ['oleo', { price_cents: 12000 }]]);
  const items = [{ id: 1, product_id: 1, qty: 2 }, { id: 2, product_id: 2, qty: 3 }, { id: 3, product_id: 3, qty: 1 }, { id: 4, product_id: 99, qty: 1 }];
  const c = kitCost(items, products, last);
  assert.equal(c.rows.length, 3);
  assert.equal(c.cost, 4000 + 1800);
  assert.equal(c.missing, 1);
  assert.equal(c.saleSum, 5000 + 2400);
  assert.equal(c.saleMissing, 1);
  const p = kitPrice({ cost: c.cost, saleSum: c.saleSum, markupPct: 20 });
  assert.equal(p.suggested, 6960);
  assert.equal(p.price, 6960);
  assert.equal(p.customerSaves, 440);
  assert.equal(kitPrice({ cost: 5800, saleSum: 0, markupPct: 20, sale: 5000 }).belowCost, true);
  const buy = kitPurchase(items, products, 10);
  assert.deepEqual(buy.map((r) => [r.product.name, r.qty]), [['Arroz', 20], ['Doce', 10], ['Óleo', 2]], '30 latas = 1,5 caixa, arredonda para 2');
});

test('contas repetidas: mesmo boleto, mesmo fornecedor e valor perto, parcelas e marcadas não contam', () => {
  const rows = [
    { id: 1, supplier_name: 'Santa Rita', amount_cents: 10000, due_on: '2026-12-20', boleto: '23790.12345 60000.000000 00000.000000 1 00000000010000' },
    { id: 2, supplier_name: 'Outro nome', amount_cents: 10000, due_on: '2027-01-30', boleto: '23790123456000000000000000000000100000000010000' },
    { id: 3, supplier_name: 'Laticínios Bom', amount_cents: 5000, due_on: '2026-12-22' },
    { id: 4, supplier_name: 'laticinios bom ', amount_cents: 5000, due_on: '2026-12-27' },
    { id: 5, supplier_name: 'Laticínios Bom', amount_cents: 5000, due_on: '2027-01-30' },
    { id: 6, supplier_name: 'Pedido', amount_cents: 700, due_on: '2026-12-22', order_id: 9 },
    { id: 7, supplier_name: 'Pedido', amount_cents: 700, due_on: '2026-12-22', order_id: 9 },
    { id: 8, supplier_name: 'Laticínios Bom', amount_cents: 5000, due_on: '2026-12-23', paid_at: '2026-12-01' },
  ];
  const pairs = duplicatePayables(rows);
  assert.deepEqual(pairs.map((p) => [p.key, p.kind]), [['1-2', 'boleto'], ['3-4', 'valor']]);
  assert.deepEqual(duplicatePayables(rows, new Set(['3-4'])).map((p) => p.key), ['1-2']);
});

test('suspensão: vale até o dia do "até" e some depois', () => {
  const s = { suspended_on: '2026-12-01', suspended_reason: 'atrasou', suspended_until: '2026-12-18' };
  assert.deepEqual(suspensionOf(s, TODAY), { since: '2026-12-01', reason: 'atrasou', until: '2026-12-18' });
  assert.equal(suspensionOf(s, '2026-12-19'), null);
  assert.equal(suspensionOf({ suspended_on: null }, TODAY), null);
  assert.equal(suspensionOf({ suspended_on: '2026-12-01', suspended_reason: 'x', suspended_until: null }, '2030-01-01').until, null);
});

test('contagem rotativa: nunca contada, atrasada, perto e em dia', () => {
  const products = [
    { id: 1, category: 'Bebidas' }, { id: 2, category: 'Bebidas' }, { id: 3, category: 'Limpeza' }, { id: 4, category: 'Frios' }, { id: 5, category: '' },
  ];
  const last = new Map([[1, '2026-12-10'], [2, '2026-10-01'], [3, '2026-11-10'], [4, '2026-11-20']]);
  const rows = rotationRows(products, last, TODAY, 30);
  assert.deepEqual(rows.map((r) => [r.category, r.status]), [['', 'nunca'], ['Limpeza', 'atrasada'], ['Frios', 'perto'], ['Bebidas', 'em_dia']]);
  const bebidas = rows.find((r) => r.category === 'Bebidas');
  assert.equal(bebidas.counted, 1);
  assert.equal(bebidas.products, 2);
  assert.equal(bebidas.due, '2027-01-09');
  assert.equal(rows.find((r) => r.category === 'Limpeza').daysAgo, 38);
});

test('desconto por quantidade: economia, dinheiro parado, validade e erros', () => {
  assert.deepEqual(volumeDeal({ normal: 0, offer: 1, qty: 1 }), { error: 'dados' });
  assert.deepEqual(volumeDeal({ normal: 1000, offer: 1000, qty: 10 }), { error: 'preco' });
  const d = volumeDeal({ normal: 1000, offer: 900, qty: 70, stock: 0, perWeek: 7, rateBp: 200 });
  assert.equal(d.saving, 7000);
  assert.equal(d.pct, 10);
  assert.equal(d.paid, 63000);
  assert.equal(d.coverDays, 70);
  assert.equal(d.holdDays, 35);
  assert.equal(d.moneyCost, 1470);
  assert.equal(d.net, 5530);
  assert.ok(d.worth);
  const v = volumeDeal({ normal: 1000, offer: 900, qty: 70, stock: 10, perWeek: 7, shelfDays: 30 });
  assert.equal(v.usable, 20);
  assert.equal(v.excess, 50);
  assert.equal(v.lossRisk, 45000);
  assert.equal(v.bestQty, 20);
  assert.equal(v.worth, false);
  const plain = volumeDeal({ normal: 1000, offer: 950, qty: 5 });
  assert.equal(plain.coverDays, null);
  assert.equal(plain.net, 250);
});

test('extrato: totais e texto para o fornecedor', () => {
  const orders = [{ sent_at: '2026-12-02 13:00:00', title: 'Bebidas', total_cents: 10000, freight_cents: 500 }];
  const payables = [
    { due_on: '2026-12-05', amount_cents: 6000, paid_at: '2026-12-05 10:00:00', paid_on: '2026-12-05', description: 'Boleto 1/2' },
    { due_on: '2026-12-15', amount_cents: 4500, paid_at: null, description: '' },
    { due_on: '2026-12-25', amount_cents: 1000, paid_at: null, description: '' },
  ];
  const credits = [{ amount_cents: 300, used_at: null }, { amount_cents: 200, used_at: '2026-12-10' }];
  const totals = statementTotals({ orders, payables, credits }, TODAY);
  assert.deepEqual(totals, { bought: 10500, paid: 6000, open: 5500, overdue: 4500, creditsOpen: 300, creditsUsed: 200 });
  const text = statementText({ shop: 'Mercadinho', supplier: 'Santa Rita', from: '2026-12-01', to: TODAY, orders, payables, credits, totals });
  assert.match(text, /^Olá, Santa Rita! Aqui é da Mercadinho\./);
  assert.match(text, /de 01\/12\/2026 a 18\/12\/2026/);
  assert.match(text, /- 02\/12 Bebidas: R\$\s105,00/);
  assert.match(text, /\*Pagos\*\n- 05\/12: R\$\s60,00 \(Boleto 1\/2\)/);
  assert.match(text, /- vence 15\/12: R\$\s45,00/);
  assert.match(text, /Créditos a nosso favor:\* R\$\s3,00/);
  assert.match(text, /Pode conferir se bate com o seu controle\? Obrigado!$/);
  const empty = statementText({ shop: 'M', supplier: 'S', from: '2026-12-01', to: TODAY, orders: [], payables: [], credits: [], totals: statementTotals({ orders: [], payables: [], credits: [] }, TODAY) });
  assert.match(empty, /Não encontramos pedidos nem contas neste período/);
});

test('fornecedores parados: sem compra há tantos dias, o que comprava antes e os que nunca venderam', () => {
  const suppliers = [{ id: 1, name: 'Ativo' }, { id: 2, name: 'Parado grande' }, { id: 3, name: 'Parado pequeno' }, { id: 4, name: 'Nunca' }];
  const purchases = [
    { supplier_id: 1, day: '2026-12-01', cents: 100 },
    { supplier_id: 2, day: '2026-08-01', cents: 50000 }, { supplier_id: 2, day: '2026-07-01', cents: 30000 }, { supplier_id: 2, day: '2025-01-01', cents: 999999 },
    { supplier_id: 3, day: '2026-06-01', cents: 1000 },
  ];
  const r = idleSuppliers(suppliers, purchases, TODAY, 90);
  assert.deepEqual(r.idle.map((x) => [x.supplier.name, x.total, x.buys]), [['Parado grande', 80000, 2], ['Parado pequeno', 1000, 1]]);
  assert.equal(r.idle[0].last, '2026-08-01');
  assert.equal(r.idle[0].since, 139);
  assert.deepEqual(r.never.map((s) => s.name), ['Nunca']);
  assert.deepEqual(idleSuppliers(suppliers, purchases, TODAY, 180).idle.map((x) => x.supplier.name), ['Parado pequeno']);
});
