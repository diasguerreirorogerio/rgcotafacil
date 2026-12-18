'use strict';
// Contas da décima terceira rodada, sem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../src/core/workshop');
const { itemKey } = require('../src/core/history');

test('produção: unidade da ficha vira unidade de compra, soma fichas, tira estoque e arredonda', () => {
  const farinha = { id: 1, name: 'Farinha', unit: 'saco', content_qty: 5, content_unit: 'kg', stock_qty: 1 };
  const ovo = { id: 2, name: 'Ovo', unit: 'dúzia', stock_qty: null };
  const leite = { id: 3, name: 'Leite', unit: 'caixa', pack_qty: 12, content_qty: 1, content_unit: 'litro', stock_qty: 0 };
  const queijo = { id: 4, name: 'Queijo', unit: 'kg', stock_qty: 0.5 };
  const sem = { id: 5, name: 'Fermento', unit: 'pacote' };
  assert.equal(w.purchaseQty({ qty: 500, qty_unit: 'g' }, farinha), 0.1);
  assert.equal(w.purchaseQty({ qty: 2, qty_unit: '' }, ovo), 2);
  assert.equal(w.purchaseQty({ qty: 3, qty_unit: 'litro' }, leite), 0.25, '3 litros de uma caixa com 12 de 1 litro');
  assert.equal(w.purchaseQty({ qty: 10, qty_unit: 'g' }, sem), null, 'sem conteúdo anotado');
  assert.equal(w.purchaseQty({ qty: 0 }, ovo), 0);
  assert.equal(w.roundBuy(2.01, 'caixa'), 3);
  assert.equal(w.roundBuy(2, 'caixa'), 2);
  assert.equal(w.roundBuy(1.2345, 'kg'), 1.235);
  assert.equal(w.roundBuy(-1, 'kg'), 0);

  const products = new Map([farinha, ovo, leite, queijo, sem].map((p) => [p.id, p]));
  const pao = { id: 10, name: 'Pão de queijo', yield_qty: 50 };
  const bolo = { id: 11, name: 'Bolo', yield_qty: 1 };
  const plans = [
    { recipe: pao, make: 200, items: [{ product_id: 1, qty: 1, qty_unit: 'kg' }, { product_id: 4, qty: 0.6, qty_unit: '' }, { product_id: 5, qty: 10, qty_unit: 'g' }] },
    { recipe: bolo, make: 3, items: [{ product_id: 1, qty: 500, qty_unit: 'g' }, { product_id: 2, qty: 0.5, qty_unit: '' }, { product_id: 3, qty: 1, qty_unit: 'litro' }] },
    { recipe: { id: 12, name: 'Nada', yield_qty: 1 }, make: 0, items: [{ product_id: 2, qty: 5 }] },
  ];
  const r = w.productionNeeds(plans, products);
  const by = new Map(r.rows.map((x) => [x.product.name, x]));
  // Farinha: 4 vezes 1 kg (0,2 saco cada) + 3 vezes 0,1 saco = 1,1 saco; tem 1, compra 1 saco (arredonda para cima 0,1).
  assert.equal(by.get('Farinha').need, 1.1);
  assert.equal(by.get('Farinha').stock, 1);
  assert.equal(by.get('Farinha').toBuy, 1);
  assert.deepEqual(by.get('Farinha').recipes, ['Pão de queijo', 'Bolo']);
  assert.equal(by.get('Queijo').need, 2.4);
  assert.equal(by.get('Queijo').toBuy, 1.9, 'kg compra fracionado');
  assert.equal(by.get('Ovo').stock, null);
  assert.equal(by.get('Ovo').toBuy, 2, '1,5 dúzia vira 2');
  assert.equal(by.get('Leite').toBuy, 1);
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].product.name, 'Fermento');
  const noStock = w.productionNeeds(plans, products, { useStock: false });
  assert.equal(noStock.rows.find((x) => x.product.name === 'Farinha').toBuy, 2);
  assert.equal(noStock.rows.find((x) => x.product.name === 'Farinha').stock, null);
});

test('equipamentos: próxima manutenção, garantia, gasto em 12 meses e fora de uso no fim', () => {
  const today = '2026-12-18';
  const assets = [
    { id: 1, name: 'Freezer', bought_on: '2026-01-10', service_every_days: 90, warranty_until: '2027-01-10' },
    { id: 2, name: 'Balança', bought_on: '2026-12-01', service_every_days: 20, warranty_until: '2026-12-01' },
    { id: 3, name: 'Forno', bought_on: null, service_every_days: null, warranty_until: null },
    { id: 4, name: 'Antigo', bought_on: '2020-01-01', service_every_days: 30, warranty_until: '2021-01-01', retired_on: '2026-05-01' },
  ];
  const services = [
    { id: 1, asset_id: 1, done_on: '2026-08-01', kind: 'preventiva', cost_cents: 15000 },
    { id: 2, asset_id: 1, done_on: '2026-11-01', kind: 'conserto', cost_cents: 40000 },
    { id: 3, asset_id: 1, done_on: '2025-10-01', kind: 'conserto', cost_cents: 9900 },
  ];
  const rows = w.assetRows(assets, services, today);
  const by = new Map(rows.map((r) => [r.asset.name, r]));
  // Conserto não muda a data: conta da preventiva de 01/08 + 90 dias = 30/10, atrasada.
  assert.equal(by.get('Freezer').nextService, '2026-10-30');
  assert.equal(by.get('Freezer').serviceStatus, 'atrasada');
  assert.equal(by.get('Freezer').warranty, 'acaba');
  assert.equal(by.get('Freezer').spent12, 55000);
  assert.equal(by.get('Freezer').spentAll, 64900);
  assert.equal(by.get('Freezer').repairs12, 1);
  assert.equal(by.get('Balança').nextService, '2026-12-21');
  assert.equal(by.get('Balança').serviceStatus, 'perto');
  assert.equal(by.get('Balança').warranty, 'vencida');
  assert.equal(by.get('Forno').nextService, null);
  assert.equal(by.get('Forno').serviceStatus, null);
  assert.equal(by.get('Antigo').serviceStatus, null, 'fora de uso não avisa');
  assert.equal(by.get('Antigo').warranty, null);
  assert.equal(rows[rows.length - 1].asset.name, 'Antigo');
  assert.equal(rows[0].asset.name, 'Freezer', 'a mais urgente primeiro');
});

test('ponto de equilíbrio: contas do mês, margem média e quanto falta', () => {
  const bills = [
    { active: 1, start_month: '2026-01', end_month: null, amount_cents: 300000 },
    { active: 1, start_month: '2027-01', end_month: null, amount_cents: 1 },
    { active: 1, start_month: '2026-01', end_month: '2026-11', amount_cents: 2 },
    { active: 0, start_month: '2026-01', end_month: null, amount_cents: 3 },
  ];
  assert.equal(w.fixedForMonth(bills, '2026-12').length, 1);
  assert.deepEqual(w.averageMargin([{ sale: 1000, cost: 700 }, { sale: 3000, cost: 1800 }, { sale: null, cost: 500 }, { sale: 900, cost: null }]), { pct: 37.5, count: 2 });
  assert.deepEqual(w.averageMargin([]), { pct: null, count: 0 });

  const r = w.breakEven({ fixed: 600000, marginPct: 30, feesPct: 10, sold: 1700000, today: '2026-12-18' });
  assert.equal(r.contribution, 20);
  assert.equal(r.needed, 3000000);
  assert.equal(r.missing, 1300000);
  assert.equal(r.daysInMonth, 31);
  assert.equal(r.daysLeft, 14);
  assert.equal(r.perDay, Math.ceil(3000000 / 31));
  assert.equal(r.perDayLeft, Math.ceil(1300000 / 14));
  assert.equal(r.pace, Math.round((1700000 / 17) * 31));
  assert.equal(r.soldPct, 56.7);
  assert.equal(r.reached, false);
  assert.equal(r.profitSoFar, 340000 - 600000);
  assert.equal(w.breakEven({ fixed: 600000, marginPct: 30, feesPct: 10, sold: 3100000, today: '2026-12-31' }).reached, true);
  assert.equal(w.breakEven({ fixed: 1, marginPct: 10, feesPct: 12, today: '2026-12-01' }).needed, null, 'margem não cobre as taxas');
  assert.equal(w.breakEven({ fixed: 1, marginPct: null, today: '2026-12-01' }).needed, null);
  assert.equal(w.breakEven({ fixed: 100, marginPct: 50, today: '2026-12-01' }).pace, null, 'no dia 1 ainda não há ritmo');
});

test('calculadora: porcentagens, preço pela margem líquida e para onde vai cada real', () => {
  assert.equal(w.readPct(''), 0);
  assert.equal(w.readPct('4,5'), 4.5);
  assert.equal(w.readPct('6%'), 6);
  assert.equal(w.readPct('100'), null);
  assert.equal(w.readPct('-1'), null);
  assert.equal(w.readPct('abc'), null);
  // Custo 10,00 com 6% de imposto, 4% de cartão e 10% de margem: 10 ÷ 0,8 = 12,50.
  const r = w.priceFor({ cost: 1000, taxPct: 6, cardPct: 4, otherPct: 0, marginPct: 10 });
  assert.equal(r.exact, 1250);
  assert.equal(r.price, 1250);
  assert.equal(r.tax, 75);
  assert.equal(r.card, 50);
  assert.equal(r.profit, 125);
  assert.equal(r.netPct, 10);
  assert.equal(r.grossPct, 20);
  assert.equal(r.markupPct, 25);
  const odd = w.priceFor({ cost: 777, taxPct: 7.3, marginPct: 12 });
  assert.equal(odd.exact, Math.round(777 / (1 - 0.193)));
  assert.equal(odd.price % 10, 0, 'arredonda para cima em 10 centavos');
  assert.ok(odd.price >= odd.exact);
  assert.deepEqual(w.priceFor({ cost: 1000, taxPct: 50, marginPct: 50 }), { error: 'soma' });
  assert.deepEqual(w.priceFor({ cost: 0 }), { error: 'custo' });
  const low = w.splitPrice({ cost: 1000, price: 1050, taxPct: 6, cardPct: 4 });
  assert.equal(low.profit, 1050 - 1000 - 63 - 42);
  assert.ok(low.profit < 0);
});

test('procura sem estoque: junta pelo nome, conta vezes e quantidade, respeita os dias', () => {
  const rows = [
    { id: 1, name: 'Leite sem lactose', unit: 'litro', qty: 2, asked_on: '2026-12-18', product_id: null, noted_at: null },
    { id: 2, name: 'leite SEM lactóse', unit: 'litro', qty: null, asked_on: '2026-12-10', product_id: 7, noted_at: '2026-12-11 10:00:00' },
    { id: 3, name: 'Pilha AA', unit: 'unidade', qty: 4, asked_on: '2026-12-17', product_id: null, noted_at: null },
    { id: 4, name: 'Pilha AA', unit: 'unidade', qty: 4, asked_on: '2026-10-01', product_id: null, noted_at: null },
    { id: 5, name: 'Futuro', unit: 'unidade', qty: 1, asked_on: '2026-12-19', product_id: null, noted_at: null },
  ];
  const r = w.demandRanking(rows, '2026-12-18', 30);
  assert.equal(r.length, 2);
  assert.equal(r[0].name, 'Leite sem lactose', 'o nome mais recente');
  assert.equal(r[0].times, 2);
  assert.equal(r[0].qty, 2);
  assert.equal(r[0].product_id, 7);
  assert.equal(r[0].open, 1);
  assert.deepEqual(r[0].ids.sort(), [1, 2]);
  assert.equal(r[1].times, 1);
  assert.equal(w.demandRanking(rows, '2026-12-18', 90).find((g) => g.name === 'Pilha AA').times, 2);
  assert.equal(w.demandRanking(rows, '2026-12-18', 7).length, 2, 'em 7 dias, só de 12/12 em diante');
  assert.equal(w.demandRanking(rows, '2026-12-18', 7).find((g) => g.key === itemKey('Leite sem lactose', '')).times, 1);
});

test('compras por loja: meses, total, compra média e categoria que mais pesa', () => {
  assert.deepEqual(w.lastMonths('2026-12-18', 3), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(w.lastMonths('2026-02-01', 3), ['2025-12', '2026-01', '2026-02']);
  const stores = [{ id: 1, name: 'Centro' }, { id: 2, name: 'Bairro' }, { id: 3, name: 'Nova' }];
  const k = (n) => itemKey(n, 'caixa');
  const rows = [
    { bought: 1, store_id: 1, recorded_at: '2026-12-02 10:00:00', price_cents: 1000, qty: 10, quote_id: 1, item_key: k('Arroz'), supplier_name: 'A' },
    { bought: 1, store_id: 1, recorded_at: '2026-12-02 10:00:00', price_cents: 500, qty: 2, quote_id: 1, item_key: k('Sabão'), supplier_name: 'A' },
    { bought: 1, store_id: 1, recorded_at: '2026-11-05 10:00:00', price_cents: 2000, qty: 1, quote_id: null, nfe_id: 9, item_key: k('Arroz'), supplier_name: 'B' },
    { bought: 1, store_id: 2, recorded_at: '2026-12-10 10:00:00', price_cents: 300, qty: 1, quote_id: 2, item_key: k('Sabão'), supplier_name: 'A' },
    { bought: 1, store_id: 2, recorded_at: '2026-06-10 10:00:00', price_cents: 99999, qty: 1, quote_id: 3, item_key: k('Sabão'), supplier_name: 'A' },
    { bought: 0, store_id: 2, recorded_at: '2026-12-10 10:00:00', price_cents: 99999, qty: 1, quote_id: 2, item_key: k('Sabão'), supplier_name: 'C' },
    { bought: 1, store_id: 99, recorded_at: '2026-12-10 10:00:00', price_cents: 99999, qty: 1, quote_id: 2, item_key: k('Sabão'), supplier_name: 'C' },
  ];
  const cats = new Map([[k('Arroz'), 'Mercearia'], [k('Sabão'), 'Limpeza']]);
  const r = w.storeSpend(stores, rows, '2026-12-18', { months: 3, categories: cats });
  assert.equal(r.total, 10000 + 1000 + 2000 + 300);
  const centro = r.stores[0];
  assert.equal(centro.store.name, 'Centro');
  assert.equal(centro.total, 13000);
  assert.deepEqual(centro.byMonth.map((m) => m.cents), [0, 2000, 11000]);
  assert.equal(centro.buys, 2);
  assert.equal(centro.avgBuy, 6500);
  assert.equal(centro.avgMonth, Math.round(13000 / 3));
  assert.deepEqual(centro.topCategory, { name: 'Mercearia', cents: 12000 });
  assert.equal(centro.share, 97.7);
  assert.equal(r.stores[2].store.name, 'Nova');
  assert.equal(r.stores[2].avgBuy, null);
  assert.equal(r.stores[2].topCategory, null);
});

test('perdas por fornecedor: vai para o último que vendeu antes da perda', () => {
  const k = itemKey('Iogurte', 'unidade');
  const bought = [
    { bought: 1, item_key: k, supplier_name: 'Laticínios A', recorded_at: '2026-10-01 10:00:00', price_cents: 200, qty: 100 },
    { bought: 1, item_key: k, supplier_name: 'Laticínios B', recorded_at: '2026-11-15 10:00:00', price_cents: 210, qty: 100 },
  ];
  const losses = [
    { lost_on: '2026-11-10', item_key: k, name: 'Iogurte', value_cents: 2000 },
    { lost_on: '2026-11-20', item_key: k, name: 'Iogurte', value_cents: 4200 },
    { lost_on: '2026-12-01', item_key: k, name: 'Iogurte', value_cents: 2100 },
    { lost_on: '2026-09-01', item_key: k, name: 'Iogurte', value_cents: 100 },
    { lost_on: '2026-11-01', item_key: itemKey('Pão', 'unidade'), name: 'Pão', value_cents: 500 },
    { lost_on: '2025-01-01', item_key: k, name: 'Iogurte', value_cents: 99999 },
  ];
  const r = w.lossesBySupplier(losses, bought, { from: '2026-06-01', to: '2026-12-18' });
  assert.equal(r.rows[0].supplier, 'Laticínios B');
  assert.equal(r.rows[0].lost, 6300);
  assert.equal(r.rows[0].count, 2);
  assert.equal(r.rows[0].bought, 21000);
  assert.equal(r.rows[0].pct, 30);
  assert.deepEqual(r.rows[0].products, [{ name: 'Iogurte', cents: 6300 }]);
  assert.equal(r.rows[1].supplier, 'Laticínios A');
  assert.equal(r.rows[1].lost, 2000);
  assert.deepEqual(r.unknown, { lost: 600, count: 2 });
  assert.equal(r.total, 8900);
});

test('reajuste por fornecedor: primeiro e último preço, média pesada pelo gasto', () => {
  const k = (n) => itemKey(n, 'caixa');
  const row = (supplier, name, day, price, qty, id) => ({
    id, bought: 1, supplier_name: supplier, item_key: k(name), item_name: name, unit: 'caixa', recorded_at: `${day} 10:00:00`, price_cents: price, qty,
  });
  const bought = [
    row('Santa Rita', 'Arroz', '2026-07-01', 10000, 10, 1),
    row('Santa Rita', 'Arroz', '2026-10-01', 10500, 10, 2),
    row('Santa Rita', 'Arroz', '2026-12-01', 11000, 10, 3),
    row('Santa Rita', 'Feijão', '2026-07-01', 1000, 10, 4),
    row('Santa Rita', 'Feijão', '2026-12-01', 900, 10, 5),
    row('Santa Rita', 'Óleo', '2026-12-01', 900, 10, 6),
    row('Atacadão', 'Arroz', '2026-08-01', 9000, 1, 7),
    row('Atacadão', 'Arroz', '2026-08-01', 9900, 1, 8),
    row('Velho', 'Arroz', '2025-01-01', 1, 1, 9),
    row('Velho', 'Arroz', '2026-12-01', 2, 1, 10),
  ];
  const r = w.supplierIncreases(bought, { from: '2026-06-01', to: '2026-12-18' });
  assert.equal(r.length, 1, 'mesmo dia não conta; fora do período não conta');
  const s = r[0];
  assert.equal(s.supplier, 'Santa Rita');
  assert.equal(s.products.length, 2);
  assert.equal(s.products[0].name, 'Arroz');
  assert.equal(s.products[0].pct, 10);
  assert.equal(s.products[0].extra, 10000);
  assert.equal(s.products[1].pct, -10);
  assert.equal(s.up, 1);
  assert.equal(s.down, 1);
  assert.equal(s.spent, 315000 + 19000);
  assert.equal(s.pct, Math.round(((10 * 315000 - 10 * 19000) / 334000) * 10) / 10);
  assert.equal(s.extra, 10000 - 1000);
});

test('substitutos na comparação: só item sem preço, sem repetir o que já está na cotação', () => {
  const p = (id, name, extra = {}) => ({ id, name, unit: 'pacote', item_key: itemKey(name, 'pacote'), ...extra });
  const cafe = p(1, 'Café Pilão');
  const cafe2 = p(2, 'Café Melitta');
  const cafe3 = p(3, 'Café 3 Corações', { inactive_at: '2026-01-01' });
  const acucar = p(4, 'Açúcar');
  const acucar2 = p(5, 'Açúcar União');
  const byKey = new Map([cafe, cafe2, cafe3, acucar, acucar2].map((x) => [x.item_key, x]));
  const subs = new Map([[1, [cafe2, cafe3]], [4, [acucar2]]]);
  const perItem = [
    { item: { id: 10, name: 'Café Pilão', unit: 'pacote' }, best: null },
    { item: { id: 11, name: 'Açúcar', unit: 'pacote' }, best: null },
    { item: { id: 12, name: 'Arroz', unit: 'pacote' }, best: null },
    { item: { id: 13, name: 'Café Melitta', unit: 'pacote' }, best: { price: 1 } },
  ];
  const inQuote = new Set(perItem.map((l) => itemKey(l.item.name, l.item.unit)));
  const r = w.substituteRows(perItem, byKey, subs, inQuote);
  assert.equal(r.length, 1, 'o Melitta já está na cotação; o 3 Corações está parado');
  assert.equal(r[0].item.id, 11);
  assert.deepEqual(r[0].options.map((o) => o.name), ['Açúcar União']);
});
