'use strict';
// Décima segunda rodada, as contas sem servidor: cheques, comodato, datas comerciais, embalagem e medida, ficha técnica,
// cobertura do estoque, mínimo sugerido, tabela para clientes e margem por categoria.
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../src/core/counter');
const { unitCost, pricingRows } = require('../src/core/pricing');

const TODAY = '2026-12-18';

test('cheques: a compensar por semana, data passada, depois de 4 semanas e número', () => {
  const s = c.chequeSummary([
    { id: 1, amount_cents: 10000, good_for: '2026-12-15', status: 'aberto' },
    { id: 2, amount_cents: 20000, good_for: '2026-12-19', status: 'aberto' },
    { id: 3, amount_cents: 30000, good_for: '2026-12-28', status: 'aberto' },
    { id: 4, amount_cents: 40000, good_for: '2027-02-10', status: 'aberto' },
    { id: 5, amount_cents: 99900, good_for: '2026-12-20', status: 'compensado' },
    { id: 6, amount_cents: 99900, good_for: '2026-12-20', status: 'cancelado' },
  ], TODAY);
  assert.deepEqual(s.open.map((x) => x.id), [1, 2, 3, 4]);
  assert.equal(s.totalOpen, 100000);
  assert.deepEqual(s.soon.map((x) => x.id), [1, 2], 'até amanhã, com a data passada');
  assert.deepEqual(s.past.map((x) => x.id), [1]);
  assert.equal(s.weeks[0].total, 30000, 'a primeira semana conta a data passada');
  assert.equal(s.weeks[0].to, '2026-12-24');
  assert.equal(s.weeks[1].total, 30000);
  assert.equal(s.weeks[1].from, '2026-12-25');
  assert.equal(s.weeks[2].total, 0);
  assert.equal(s.later, 40000);
  assert.equal(c.chequeNumber(' 000.123-45 '), '00012345');
  assert.equal(c.chequeNumber('abc'), '');
  assert.equal(c.chequeNumber('1234567890123456'), '123456789012');
});

test('comodato: vencido, acabando, ativo sem data e devolvido, nessa ordem', () => {
  const rows = c.loanRows([
    { name: 'Freezer', started_on: '2026-01-01', ends_on: null, returned_on: null },
    { name: 'Expositor', started_on: '2026-01-01', ends_on: '2027-01-10', returned_on: null },
    { name: 'Chopeira', started_on: '2026-01-01', ends_on: '2026-12-01', returned_on: null },
    { name: 'Geladeira', started_on: '2025-01-01', ends_on: '2026-06-01', returned_on: '2026-06-01' },
    { name: 'Balcão', started_on: '2026-01-01', ends_on: '2027-06-01', returned_on: null },
  ], TODAY);
  assert.deepEqual(rows.map((r) => [r.loan.name, r.status]), [
    ['Chopeira', 'vencido'], ['Expositor', 'vence'], ['Balcão', 'ativo'], ['Freezer', 'ativo'], ['Geladeira', 'devolvido'],
  ]);
  assert.equal(rows[0].daysLeft, -17);
  assert.equal(rows[1].daysLeft, 23);
  assert.equal(c.loanStatus({ ends_on: '2027-01-17', returned_on: null }, TODAY).status, 'vence', '30 dias ainda é acabando');
  assert.equal(c.loanStatus({ ends_on: '2027-01-18', returned_on: null }, TODAY).status, 'ativo');
});

test('datas comerciais: as datas móveis certas e as próximas a partir de hoje', () => {
  const d26 = Object.fromEntries(c.commercialDates(2026).map((d) => [d.key, d.day]));
  assert.equal(d26.carnaval, '2026-02-17');
  assert.equal(d26.pascoa, '2026-04-05');
  assert.equal(d26.maes, '2026-05-10');
  assert.equal(d26.pais, '2026-08-09');
  assert.equal(d26.blackfriday, '2026-11-27');
  assert.equal(d26.natal, '2026-12-25');
  const d27 = Object.fromEntries(c.commercialDates(2027).map((d) => [d.key, d.day]));
  assert.equal(d27.carnaval, '2027-02-09');
  assert.equal(d27.pascoa, '2027-03-28');
  assert.equal(d27.maes, '2027-05-09');
  assert.equal(c.nthWeekday(2026, 11, 4, 4), '2026-11-26', 'quarta quinta-feira de novembro');

  const next = c.upcomingDates(TODAY, 180);
  assert.equal(next[0].key, 'natal');
  assert.equal(next[0].daysLeft, 7);
  assert.equal(next[0].lastYear, '2025-12-25');
  assert.equal(next[1].key, 'anonovo');
  const carnaval = next.find((d) => d.key === 'carnaval');
  assert.equal(carnaval.day, '2027-02-09');
  assert.equal(carnaval.lastYear, '2026-02-17', 'a data móvel do ano passado é outra');
  assert.ok(next.every((d) => d.daysLeft >= 0 && d.daysLeft <= 180));
});

test('datas comerciais: o que foi comprado nos 30 dias antes, contra o normal', () => {
  const bought = [
    { item_key: 'chocotone', item_name: 'Chocotone', unit: 'caixa', qty: 20, price_cents: 3000, recorded_at: '2025-12-10 10:00:00' },
    { item_key: 'chocotone', item_name: 'Chocotone', unit: 'caixa', qty: 10, price_cents: 3200, recorded_at: '2025-12-20 10:00:00' },
    { item_key: 'arroz', item_name: 'Arroz', unit: 'fardo', qty: 10, price_cents: 15000, recorded_at: '2025-12-01 10:00:00' },
    { item_key: 'arroz', item_name: 'Arroz', unit: 'fardo', qty: 9, price_cents: 15000, recorded_at: '2025-10-01 10:00:00' },
    { item_key: 'arroz', item_name: 'Arroz', unit: 'fardo', qty: 30, price_cents: 15000, recorded_at: '2025-12-26 10:00:00' },
  ];
  const rows = c.dateWindowPurchases(bought, '2025-12-25', { windowDays: 30 });
  assert.deepEqual(rows.map((r) => r.key), ['arroz', 'chocotone'], 'do maior gasto para o menor; depois da data não conta');
  const choc = rows.find((r) => r.key === 'chocotone');
  assert.equal(choc.qty, 30);
  assert.equal(choc.spent, 92000);
  assert.equal(choc.normal, null);
  assert.equal(choc.extraPct, null);
  const arroz = rows[0];
  assert.equal(arroz.qty, 10);
  assert.equal(arroz.normal, 3, '9 em 90 dias são 3 em 30');
  assert.equal(arroz.extraPct, 233.3);
});

test('embalagem e medida: custo por unidade, conteúdo e preço por quilo ou litro', () => {
  assert.equal(unitCost({ pack_qty: 12 }, 2400), 200);
  assert.equal(unitCost({ pack_qty: null }, 2400), 2400);
  assert.equal(unitCost({ pack_qty: 1 }, 2400), 2400);
  assert.equal(unitCost({ pack_qty: 12 }, null), null);
  assert.equal(c.contentText({ content_qty: 0.5, content_unit: 'kg' }), '0,5 kg');
  assert.equal(c.contentText({ content_qty: null, content_unit: '' }), '');
  assert.deepEqual(c.perMeasure({ content_qty: 500, content_unit: 'g' }, 1000), { cents: 2000, per: 'kg' });
  assert.deepEqual(c.perMeasure({ content_qty: 2, content_unit: 'litro' }, 899), { cents: 450, per: 'litro' });
  assert.deepEqual(c.perMeasure({ content_qty: 350, content_unit: 'ml' }, 350), { cents: 1000, per: 'litro' });
  assert.equal(c.perMeasure({ content_qty: 500, content_unit: 'g' }, null), null);
  assert.equal(c.perMeasureText({ content_qty: 500, content_unit: 'g' }, 1000).replace(/\s/g, ' '), 'R$ 20,00/kg');
  assert.equal(c.readPositive('0,5'), 0.5);
  assert.equal(c.readPositive('1.250,5'), 1250.5);
  assert.equal(c.readPositive('12'), 12);
  assert.equal(c.readPositive('1.5'), 1.5);
  assert.equal(c.readPositive('0'), null);
  assert.equal(c.readPositive('-2'), null);
  assert.equal(c.readPositive('abc'), null);
  assert.equal(c.readPositive(''), null);
  assert.equal(c.readPositive('200000'), null);
});

test('preços de venda usam o custo por unidade quando a embalagem está anotada', () => {
  const rows = pricingRows([{ id: 1, item_key: 'lata', name: 'Refrigerante lata', unit: 'caixa', pack_qty: 12, sale_cents: 350, category: 'Bebidas' }],
    new Map([['lata', { price_cents: 2400, recorded_at: '2026-12-01 10:00:00', supplier_name: 'X' }]]), { defaultPct: 30 });
  assert.equal(rows[0].cost, 200);
  assert.equal(rows[0].packCost, 2400);
  assert.equal(rows[0].suggested, 260);
  assert.equal(rows[0].margin, 42.9);
});

test('ficha técnica: ingredientes por conteúdo, outros custos, rendimento, sugestão e mudança de custo', () => {
  const products = new Map([
    [1, { id: 1, item_key: 'farinha', name: 'Farinha', unit: 'saco', content_qty: 5, content_unit: 'kg' }],
    [2, { id: 2, item_key: 'ovos', name: 'Ovos', unit: 'bandeja', pack_qty: 30, content_qty: 1, content_unit: 'un' }],
    [3, { id: 3, item_key: 'leite', name: 'Leite', unit: 'caixa', content_qty: 1, content_unit: 'litro' }],
    [4, { id: 4, item_key: 'queijo', name: 'Queijo', unit: 'kg' }],
  ]);
  const lastPaid = new Map([['farinha', { price_cents: 2500 }], ['ovos', { price_cents: 1800 }], ['leite', { price_cents: 500 }]]);
  assert.deepEqual(c.ingredientCost({ qty: 200, qty_unit: 'g' }, products.get(1), 2500), { cost: 100, missing: false, incompatible: false });
  assert.equal(c.ingredientCost({ qty: 3, qty_unit: 'un' }, products.get(2), 1800).cost, 180, '3 ovos de uma bandeja de 30');
  assert.equal(c.ingredientCost({ qty: 1, qty_unit: '' }, products.get(1), 2500).cost, 2500, 'na unidade do produto: o saco');
  assert.equal(c.ingredientCost({ qty: 100, qty_unit: 'ml' }, products.get(1), 2500).incompatible, true, 'ml de farinha não combina');
  assert.equal(c.ingredientCost({ qty: 100, qty_unit: 'g' }, products.get(4), 4000).incompatible, true, 'sem conteúdo anotado');
  assert.equal(c.ingredientCost({ qty: 1 }, products.get(4), null).missing, true);

  const recipe = { yield_qty: 20, other_cents: 300, markup_pct: null, sale_cents: 150, saved_cost_cents: 50 };
  const items = [
    { id: 1, product_id: 1, qty: 1, qty_unit: 'kg' },
    { id: 2, product_id: 2, qty: 6, qty_unit: 'un' },
    { id: 3, product_id: 3, qty: 500, qty_unit: 'ml' },
    { id: 4, product_id: 4, qty: 0.3, qty_unit: '' },
  ];
  const r = c.recipeCost(recipe, items, products, lastPaid, { defaultPct: 100 });
  assert.equal(r.ingredients, 500 + 360 + 250);
  assert.equal(r.total, 1410);
  assert.equal(r.perUnit, 71);
  assert.equal(r.problems, 1, 'queijo sem compra');
  assert.equal(r.pct, 100);
  assert.equal(r.suggested, 150, '142 arredondado para cima de 10 em 10 centavos');
  assert.equal(r.margin, 52.7);
  assert.equal(r.belowCost, false);
  assert.equal(r.changePct, 42, 'de 50 para 71 centavos');
  const cheap = c.recipeCost({ ...recipe, sale_cents: 60, markup_pct: 50, saved_cost_cents: 71 }, items, products, lastPaid, { defaultPct: 100 });
  assert.equal(cheap.belowCost, true);
  assert.equal(cheap.pct, 50, 'o acréscimo da ficha vale sobre o da conta');
  assert.equal(cheap.changePct, null, 'mesmo custo guardado');
});

const buys = (key, list) => list.map(([day, qty]) => ({ item_key: key, qty, price_cents: 1000, recorded_at: `${day} 10:00:00` }));

test('cobertura: acaba, excesso com dinheiro parado, normal e sem consumo medido', () => {
  // 10 por semana (70 em 49 dias = 10/semana).
  const bought = new Map([
    ['a', buys('a', [['2026-10-30', 70], ['2026-12-18', 10]])],
    ['b', buys('b', [['2026-10-30', 70], ['2026-12-18', 10]])],
    ['c', buys('c', [['2026-10-30', 70], ['2026-12-18', 10]])],
    ['d', buys('d', [['2026-12-01', 5]])],
  ]);
  const products = [
    { id: 1, item_key: 'a', name: 'Acaba', stock_qty: 5 },
    { id: 2, item_key: 'b', name: 'Sobra', stock_qty: 200 },
    { id: 3, item_key: 'c', name: 'Normal', stock_qty: 30 },
    { id: 4, item_key: 'd', name: 'Sem consumo', stock_qty: 4 },
    { id: 5, item_key: 'e', name: 'Sem estoque anotado', stock_qty: null },
  ];
  const lastPaid = new Map([['b', { price_cents: 500 }]]);
  const cov = c.coverageRows(products, bought, lastPaid, TODAY, { excessDays: 60 });
  assert.deepEqual(cov.ends.map((r) => r.product.name), ['Acaba']);
  assert.equal(cov.ends[0].days, 3);
  assert.equal(cov.ends[0].endsOn, '2026-12-21');
  assert.deepEqual(cov.normal.map((r) => r.product.name), ['Normal']);
  assert.deepEqual(cov.excess.map((r) => r.product.name), ['Sobra']);
  assert.equal(cov.excess[0].days, 140);
  assert.ok(Math.abs(cov.excess[0].excessQty - (200 - (10 / 7) * 60)) < 1e-9);
  assert.equal(cov.excessValue, Math.round((200 - (10 / 7) * 60) * 500));
  assert.equal(cov.noData, 1);
  const tight = c.coverageRows(products, bought, lastPaid, TODAY, { excessDays: 30 });
  assert.deepEqual(tight.excess.map((r) => r.product.name).sort(), ['Sobra'], '30 em estoque com 10 por semana são 21 dias');
});

test('mínimo sugerido: consumo até chegar mais a folga, com o que já está certo por último', () => {
  const avg = { perDay: 2, perWeek: 14 };
  assert.equal(c.suggestedMin(avg, 7, 50), 21);
  assert.equal(c.suggestedMin({ perDay: 0.1 }, 3, 50), 0.5);
  assert.equal(c.suggestedMin(null, 7), null);
  const bought = new Map([
    ['a', buys('a', [['2026-10-30', 70], ['2026-12-18', 10]])],
    ['b', buys('b', [['2026-10-30', 70], ['2026-12-18', 10]])],
    ['c', buys('c', [['2026-10-30', 70], ['2026-12-18', 10]])],
  ]);
  const rows = c.minRows([
    { id: 1, item_key: 'a', name: 'Com mínimo certo', min_qty: 15 },
    { id: 2, item_key: 'b', name: 'Sem mínimo', min_qty: null },
    { id: 3, item_key: 'c', name: 'Com mínimo diferente', min_qty: 40 },
    { id: 4, item_key: 'z', name: 'Sem compras', min_qty: null },
  ], bought, TODAY, { leadDays: 7, safetyPct: 50 });
  assert.deepEqual(rows.map((r) => [r.product.name, r.suggested, r.changed]), [
    ['Sem mínimo', 15, true], ['Com mínimo diferente', 15, true], ['Com mínimo certo', 15, false],
  ]);
});

test('tabela para clientes: agrupada, com oferta de hoje, preço por quilo e o texto', () => {
  const products = [
    { id: 1, name: 'Café', unit: 'pacote', sale_cents: 1990, category: 'Mercearia', content_qty: 500, content_unit: 'g' },
    { id: 2, name: 'Arroz', unit: 'pacote', sale_cents: 2890, category: 'Mercearia' },
    { id: 3, name: 'Sabão', unit: 'barra', sale_cents: 450, category: '' },
    { id: 4, name: 'Sem preço', unit: 'un', sale_cents: null, category: 'Mercearia' },
    { id: 5, name: 'Inativo', unit: 'un', sale_cents: 100, category: 'Mercearia', inactive_at: '2026-01-01' },
    { id: 6, name: 'Refrigerante', unit: 'garrafa', sale_cents: 999, category: 'Bebidas' },
  ];
  const promos = new Map([[1, { promo_cents: 1690, ends_on: '2026-12-24' }], [6, { promo_cents: 1200, ends_on: '2026-12-24' }]]);
  const groups = c.customerPriceRows(products, promos);
  assert.deepEqual(groups.map((g) => g.name), ['Bebidas', 'Mercearia', 'Outros']);
  assert.deepEqual(groups[1].rows.map((r) => r.product.name), ['Arroz', 'Café']);
  const cafe = groups[1].rows[1];
  assert.equal(cafe.price, 1690);
  assert.equal(cafe.promo.ends_on, '2026-12-24');
  assert.match(cafe.measure, /33,80\/kg/);
  assert.equal(groups[0].rows[0].promo, null, 'oferta mais cara que o preço normal não vale');
  const text = c.customerPriceText({ shop: 'Mercadinho', groups, today: TODAY, note: 'Entregamos no bairro' });
  assert.match(text, /^\*Mercadinho\* · preços de 18\/12\nEntregamos no bairro/);
  assert.match(text, /• Café \(pacote\): de R\$\s19,90 por \*R\$\s16,90\* até 24\/12/);
  assert.match(text, /\*Outros\*\n• Sabão \(barra\): R\$\s4,50/);
  assert.match(text, /enquanto durar o estoque\.$/);
});

test('margem por categoria: média, a menor, abaixo do custo, abaixo do acréscimo e sem preço', () => {
  const rows = pricingRows([
    { id: 1, item_key: 'a', name: 'A', category: 'Bebidas', sale_cents: 200 },
    { id: 2, item_key: 'b', name: 'B', category: 'Bebidas', sale_cents: 90 },
    { id: 3, item_key: 'c', name: 'C', category: 'Bebidas', sale_cents: null },
    { id: 4, item_key: 'd', name: 'D', category: 'Limpeza', sale_cents: 120 },
    { id: 5, item_key: 'e', name: 'E', category: '', sale_cents: 500 },
  ], new Map([['a', { price_cents: 100 }], ['b', { price_cents: 100 }], ['c', { price_cents: 100 }], ['d', { price_cents: 100 }]]),
  { defaultPct: 30, categoryPcts: new Map([['Limpeza', 50]]) });
  const cats = c.categoryMargins(rows);
  const bev = cats.find((x) => x.name === 'Bebidas');
  assert.equal(bev.count, 2);
  assert.equal(bev.belowCost, 1);
  assert.equal(bev.noSale, 1);
  assert.equal(bev.worst.product.name, 'B');
  assert.equal(bev.avg, Math.round(((50 + (-11.1)) / 2) * 10) / 10);
  assert.equal(bev.wantMargin, 23.1);
  const clean = cats.find((x) => x.name === 'Limpeza');
  assert.equal(clean.low, 1, '120 com custo 100 e acréscimo de 50%');
  assert.equal(clean.wantMargin, 33.3);
  const none = cats.find((x) => x.name === 'Sem categoria');
  assert.equal(none.noCost, 1);
  assert.equal(none.avg, null);
  assert.equal(cats[cats.length - 1].name, 'Sem categoria', 'sem margem vai para o fim');
  assert.equal(cats[0].name, 'Limpeza', 'a menor margem primeiro');
});
