'use strict';
// Décima quinta rodada, as contas sem banco: trocas, consignado, reclamações, vales, preço na gôndola, documentos da loja,
// contas de consumo, orçamentos de serviço, reajuste em lote e fechamento do caixa.
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../src/core/frontdesk');

const TODAY = '2026-12-18';

test('trocas: valor da troca e resumo por fornecedor, o mais antigo primeiro', () => {
  assert.equal(f.returnValue({ qty: 3, unit_cents: 450 }), 1350);
  assert.equal(f.returnValue({ qty: 3, unit_cents: null }), null);
  const rows = [
    { status: 'aguardando', supplier_id: 1, supplier_name: 'Santa Rita', qty: 2, unit_cents: 1000, separated_on: '2026-12-10' },
    { status: 'aguardando', supplier_id: 1, supplier_name: 'Santa Rita', qty: 1, unit_cents: null, separated_on: '2026-11-01' },
    { status: 'aguardando', supplier_id: null, supplier_name: 'Laticínios Bom Leite', qty: 4, unit_cents: 500, separated_on: '2026-12-01' },
    { status: 'trocado', supplier_id: 1, supplier_name: 'Santa Rita', qty: 9, unit_cents: 900, separated_on: '2026-10-01' },
  ];
  const s = f.returnsSummary(rows, TODAY);
  assert.equal(s.pending, 3);
  assert.equal(s.cents, 4000);
  assert.equal(s.old, 1, 'só a troca de 1/11 passa de 30 dias');
  assert.equal(s.suppliers[0].name, 'Santa Rita');
  assert.equal(s.suppliers[0].count, 2);
  assert.equal(s.suppliers[0].noPrice, 1);
  assert.equal(s.suppliers[0].waitingDays, 47);
  assert.equal(s.suppliers[1].cents, 2000);
});

test('consignado: o que está na loja, o que a loja deve, atraso e se a venda cabe', () => {
  const c = { received_qty: 10, sold_qty: 4, returned_qty: 1, unit_cents: 800, sale_cents: 1200, settle_on: '2026-12-15', settled_on: null };
  const s = f.consignmentStatus(c, TODAY);
  assert.equal(s.onHand, 5);
  assert.equal(s.owed, 3200);
  assert.equal(s.late, true);
  assert.equal(s.dueIn, -3);
  assert.equal(s.margin, 33.3);
  assert.equal(s.stockCents, 4000);
  assert.equal(f.consignmentFits(c, 5, 0), true);
  assert.equal(f.consignmentFits(c, 4, 2), false);
  assert.equal(f.consignmentFits(c, -1, 0), false);
  const t = f.consignmentTotals([c, { ...c, settle_on: '2026-12-30' }, { ...c, settled_on: '2026-12-01' }], TODAY);
  assert.deepEqual(t, { open: 2, owed: 6400, stock: 8000, late: 1 });
  assert.equal(f.consignmentStatus({ ...c, settled_on: '2026-12-16' }, TODAY).late, false);
});

test('reclamações: contagem por produto e fornecedor nos últimos 90 dias e o aviso de repetidas', () => {
  const r = (over) => ({ product_id: 1, name: 'Queijo minas', supplier_id: 5, supplier_name: 'Laticínios', kind: 'estragado', heard_on: '2026-12-10', resolved_on: null, ...over });
  const rows = [r({}), r({ heard_on: '2026-11-20', resolved_on: '2026-11-21' }), r({ kind: 'vencido' }), r({ heard_on: '2026-08-01' }),
    r({ product_id: null, name: 'Pão de queijo', supplier_id: null, supplier_name: '' })];
  const rep = f.complaintReport(rows, TODAY);
  assert.equal(rep.total, 4);
  assert.equal(rep.open, 3);
  assert.equal(rep.products[0].label, 'Queijo minas');
  assert.equal(rep.products[0].count, 3);
  assert.deepEqual(rep.products[0].kinds, { estragado: 2, vencido: 1 });
  assert.equal(rep.repeated.length, 1);
  assert.equal(rep.suppliers.length, 1, 'sem fornecedor não entra na lista de fornecedores');
  assert.equal(rep.suppliers[0].count, 3);
});

test('vales: código sem letras parecidas, código digitado, saldo, situação e totais', () => {
  const code = f.voucherCode(() => Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(code, 'VP-ABCD-EFGH');
  for (let i = 0; i < 50; i++) assert.match(f.voucherCode(), /^VP-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(f.normalizeCode(' vp abcd efgh '), 'VP-ABCD-EFGH');
  assert.equal(f.normalizeCode('abcd-efgh'), 'VP-ABCD-EFGH');
  assert.equal(f.normalizeCode('abc'), '');
  const v = { amount_cents: 5000, expires_on: '2027-01-10', cancelled_on: null };
  assert.deepEqual(f.voucherState(v, [{ amount_cents: 2000 }], TODAY), { used: 2000, balance: 3000, status: 'ativo', expiresIn: 23 });
  assert.equal(f.voucherState(v, [{ amount_cents: 5000 }], TODAY).status, 'usado');
  assert.equal(f.voucherState({ ...v, expires_on: '2026-12-17' }, [], TODAY).status, 'vencido');
  assert.equal(f.voucherState({ ...v, cancelled_on: '2026-12-01' }, [], TODAY).status, 'cancelado');
  const items = [{ state: { status: 'ativo', balance: 3000 } }, { state: { status: 'vencido', balance: 1000 } }, { state: { status: 'ativo', balance: 500 } }];
  assert.deepEqual(f.voucherTotals(items), { active: 3500, expired: 1000, activeCount: 2 });
});

test('preço na gôndola: oferta ativa vale mais que o preço de venda, e a diferença', () => {
  const p = { id: 7, sale_cents: 990 };
  const promos = [
    { product_id: 7, store_id: 2, promo_cents: 790, starts_on: '2026-12-01', ends_on: '2026-12-31' },
    { product_id: 7, store_id: 1, promo_cents: 690, starts_on: '2026-12-01', ends_on: '2026-12-31' },
    { product_id: 7, store_id: null, promo_cents: 590, starts_on: '2026-12-19', ends_on: '2026-12-31' },
  ];
  assert.deepEqual(f.expectedPrice(p, promos, TODAY, 2), { cents: 790, promo: true });
  assert.deepEqual(f.expectedPrice(p, [], TODAY, 2), { cents: 990, promo: false });
  assert.deepEqual(f.expectedPrice({ id: 8, sale_cents: null }, promos, TODAY, 2), { cents: null, promo: false });
  assert.deepEqual(f.priceCheck(990, 990), { result: 'ok', diff: 0 });
  assert.deepEqual(f.priceCheck(1090, 990), { result: 'acima', diff: 100 });
  assert.deepEqual(f.priceCheck(890, 990), { result: 'abaixo', diff: -100 });
  assert.equal(f.priceCheck(890, null).result, 'sem_preco');
});

test('documentos da loja: situação da validade e a próxima validade sugerida', () => {
  assert.deepEqual(f.docStatus({ expires_on: '2026-12-10' }, TODAY), { left: -8, status: 'vencido' });
  assert.deepEqual(f.docStatus({ expires_on: '2027-01-10' }, TODAY), { left: 23, status: 'vence' });
  assert.equal(f.docStatus({ expires_on: '2027-03-10' }, TODAY).status, 'ok');
  assert.equal(f.nextExpiry('alvara', TODAY), '2027-12-18');
  assert.equal(f.nextExpiry('dedetizacao', TODAY), '2027-06-18');
  assert.equal(f.nextExpiry('bombeiros', TODAY), '2029-12-18');
  assert.equal(f.nextExpiry('dedetizacao', '2026-08-31'), '2027-02-28', 'o dia 31 vira o último dia do mês');
  assert.equal(f.nextExpiry('inventado', TODAY), '2027-12-18');
});

test('contas de consumo: média dos 3 meses antes, ano anterior, preço por kWh e o aviso de alta', () => {
  const b = (month, amount, usage = null, kind = 'luz') => ({ kind, month, amount_cents: amount, usage });
  const rows = f.utilityRows([b('2025-11', 40000, 400), b('2026-08', 50000, 500), b('2026-09', 50000, 500), b('2026-10', 50000, 500),
    b('2026-11', 65000, 600), b('2026-11', 12000, null, 'internet')]);
  const luz = rows.find((r) => r.kind === 'luz');
  assert.equal(luz.avg, 50000);
  assert.equal(luz.changePct, 30);
  assert.equal(luz.alert, true);
  assert.equal(luz.yearPct, 62.5);
  assert.equal(luz.perUnit, 108);
  assert.equal(luz.usagePct, 20);
  assert.equal(luz.history[0].month, '2026-11');
  const net = rows.find((r) => r.kind === 'internet');
  assert.equal(net.avg, null);
  assert.equal(net.alert, false);
  assert.equal(net.perUnit, null);
  assert.equal(rows.length, 2, 'só aparece o tipo que tem conta');
});

test('orçamentos de serviço: mais barata, mais rápida, mais garantia e quanto custa a mais', () => {
  const bids = [
    { id: 1, provider: 'Zé Refrigeração', amount_cents: 80000, days: 5, warranty_months: 3 },
    { id: 2, provider: 'Frio Total', amount_cents: 100000, days: 2, warranty_months: 12 },
    { id: 3, provider: 'Gelo Bom', amount_cents: 90000, days: null, warranty_months: 0 },
  ];
  const c = f.compareBids(bids);
  assert.equal(c.cheapest.id, 1);
  assert.equal(c.fastest.id, 2);
  assert.equal(c.longest.id, 2);
  assert.deepEqual(c.rows.map((r) => r.bid.id), [1, 3, 2]);
  assert.deepEqual(c.rows[0].tags, ['mais barata']);
  assert.deepEqual(c.rows[2].tags, ['mais rápida', 'mais garantia']);
  assert.equal(c.rows[2].over, 20000);
  assert.equal(c.rows[2].overPct, 25);
  assert.equal(c.rows[2].perWarrantyMonth, 8333);
  assert.equal(c.rows[1].perWarrantyMonth, null);
  assert.deepEqual(f.compareBids([]), { rows: [], cheapest: null, fastest: null, longest: null });
});

test('reajuste em lote: arredondar, prévia com margem e abaixo do custo, e o plano de desfazer', () => {
  assert.equal(f.roundPrice(1037, '90'), 1090);
  assert.equal(f.roundPrice(1037, '90', false), 990);
  assert.equal(f.roundPrice(1090, '90'), 1090);
  assert.equal(f.roundPrice(1037, '99'), 1099);
  assert.equal(f.roundPrice(1037, 'nenhum'), 1037);
  assert.equal(f.roundPrice(50, '90'), 50, 'menos de R$ 1 não arredonda');
  const products = [{ id: 1, sale_cents: 1000 }, { id: 2, sale_cents: 500 }, { id: 3, sale_cents: null }];
  const rows = f.adjustPreview(products, 10, 'nenhum', (p) => (p.id === 2 ? 600 : 700));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].next, 1100);
  assert.equal(rows[0].marginOld, 30);
  assert.equal(rows[0].marginNew, 36.4);
  assert.equal(rows[1].next, 550);
  assert.equal(rows[1].belowCost, true);
  const down = f.adjustPreview([{ id: 1, sale_cents: 1000 }], -5, '90', () => null);
  assert.equal(down[0].next, 890);
  assert.equal(down[0].marginNew, null);
  const plan = f.undoPlan([{ id: 1, old: 1000, next: 1100 }, { id: 2, old: 500, next: 550 }, { id: 9, old: 1, next: 2 }], new Map([[1, 1100], [2, 600]]));
  assert.deepEqual(plan.back.map((c) => c.id), [1]);
  assert.deepEqual(plan.kept.map((c) => c.id), [2]);
});

test('fechamento do caixa: o que devia ter na gaveta, sobra, falta e o resumo do mês', () => {
  assert.deepEqual(f.closingResult({ opening: 10000, cashSales: 50000, withdrawals: 20000, expenses: 3000, counted: 37000 }), { expected: 37000, diff: 0, status: 'certo' });
  assert.equal(f.closingResult({ opening: 10000, cashSales: 50000, counted: 59000 }).status, 'falta');
  assert.equal(f.closingResult({ opening: 10000, cashSales: 50000, counted: 60500 }).diff, 500);
  const row = (counted) => ({ opening_cents: 0, cash_sales_cents: 1000, withdrawals_cents: 0, expenses_cents: 0, counted_cents: counted });
  const m = f.closingMonth([row(1000), row(900), row(1200), row(950)]);
  assert.equal(m.days, 4);
  assert.equal(m.right, 1);
  assert.equal(m.short, -150);
  assert.equal(m.over, 200);
});
