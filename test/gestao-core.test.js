'use strict';
// Regras da migração 9 sem servidor: falta na entrega e abatimento, sugestão de fornecedores,
// orçamento por categoria, busca e o aviso de falta para o WhatsApp.
const test = require('node:test');
const assert = require('node:assert/strict');
const { shortageValue, planAbatement, abatementNote } = require('../src/core/shortage');
const { suggestSuppliers } = require('../src/core/suggest');
const { sumByCategory, budgetStatus, catKey } = require('../src/core/budget');
const { terms, matches, norm } = require('../src/core/search');
const { shortageText, orderText } = require('../src/core/whatsapp');

test('valor da falta: só o que chegou a menos, pelo preço do pedido', () => {
  assert.equal(shortageValue([
    { qty: 24, price_cents: 1500, qty_received: 20 },
    { qty: 10, price_cents: 999, qty_received: null },
    { qty: 5, price_cents: 1000, qty_received: 6 },
    { qty: 3, price_cents: 333, qty_received: 0 },
  ]), 4 * 1500 + 999);
  assert.equal(shortageValue([]), 0);
});

test('abatimento: da última parcela para a primeira, sem passar de zero, e devolve na última', () => {
  const open = [{ id: 1, installment: 1, amount_cents: 1000 }, { id: 2, installment: 2, amount_cents: 1000 }];
  assert.deepEqual(planAbatement(open, 300), { changes: [{ id: 2, amount_cents: 700 }], applied: 300 });
  assert.deepEqual(planAbatement(open, 1500), { changes: [{ id: 2, amount_cents: 0 }, { id: 1, amount_cents: 500 }], applied: 1500 });
  // Mais falta que parcela em aberto: abate o que dá, o resto fica como crédito a pedir.
  assert.deepEqual(planAbatement(open, 2500).applied, 2000);
  // Conferência corrigida para menos falta devolve o valor.
  assert.deepEqual(planAbatement(open, -200), { changes: [{ id: 2, amount_cents: 1200 }], applied: -200 });
  assert.deepEqual(planAbatement([], 500), { changes: [], applied: 0 });
  assert.deepEqual(planAbatement(open, 0), { changes: [], applied: 0 });
});

test('observação do abatimento troca a anterior e guarda a da loja', () => {
  const a = abatementNote('Boleto no e-mail', 'Falta na entrega: R$ 60,00 abatido do pedido.');
  assert.equal(a, 'Boleto no e-mail Falta na entrega: R$ 60,00 abatido do pedido.');
  assert.equal(abatementNote(a, 'Falta na entrega: R$ 30,00 abatido do pedido.'), 'Boleto no e-mail Falta na entrega: R$ 30,00 abatido do pedido.');
});

test('sugestão de fornecedores: quem cobre mais produtos primeiro, sem os já chamados nem os arquivados', () => {
  const rows = [
    { item_key: 'cafe|pacote', supplier_id: 1, supplier_name: 'Santa Rita', bought: 1, recorded_at: '2026-11-01 10:00:00' },
    { item_key: 'arroz|pacote', supplier_id: 1, supplier_name: 'Santa Rita', bought: 0, recorded_at: '2026-11-02 10:00:00' },
    { item_key: 'cafe|pacote', supplier_id: 2, supplier_name: 'Boa Vista', bought: 0, recorded_at: '2026-12-01 10:00:00' },
    { item_key: 'cafe|pacote', supplier_id: 3, supplier_name: 'Arquivado', bought: 1, recorded_at: '2026-12-01 10:00:00' },
    { item_key: 'feijao|pacote', supplier_id: 4, supplier_name: 'Outro', bought: 1, recorded_at: '2026-12-01 10:00:00' },
    { item_key: 'cafe|pacote', supplier_id: 5, supplier_name: 'Já chamado', bought: 1, recorded_at: '2026-12-01 10:00:00' },
  ];
  const names = new Map([[1, 'Santa Rita Atacado'], [2, 'Boa Vista'], [4, 'Outro'], [5, 'Já chamado']]);
  const s = suggestSuppliers(['cafe|pacote', 'arroz|pacote'], rows, { skip: new Set([5]), names });
  assert.deepEqual(s.map((x) => [x.supplier_id, x.name, x.quoted, x.bought]), [[1, 'Santa Rita Atacado', 2, 1], [2, 'Boa Vista', 1, 0]]);
  assert.deepEqual(suggestSuppliers([], rows, { names }), []);
  assert.equal(suggestSuppliers(['cafe|pacote'], rows, { names, limit: 1 }).length, 1);
});

test('orçamento: soma por categoria, sem diferença de maiúscula, e marca perto ou passou', () => {
  const spent = sumByCategory([{ category: 'Mercearia', total: 70000 }, { category: 'mercearia', total: 5000 }, { category: '', total: 1000 }]);
  assert.equal(spent.get(catKey('MERCEARIA')).total, 75000);
  assert.equal(spent.get(catKey('')).name, 'Sem categoria');
  const extra = sumByCategory([{ category: 'Mercearia', total: 10000 }]);
  const rows = budgetStatus([{ category: 'Mercearia', amount_cents: 100000 }, { category: 'Bebidas', amount_cents: 50000 }], spent, extra);
  assert.deepEqual(rows.map((r) => [r.category, r.total, r.pct, r.level]), [['Bebidas', 0, 0, 'ok'], ['Mercearia', 85000, 85, 'perto']]);
  const over = budgetStatus([{ category: 'Mercearia', amount_cents: 80000 }], spent, extra)[0];
  assert.equal(over.level, 'passou');
  assert.equal(over.left, -5000);
});

test('busca: sem acento e sem maiúscula, com todas as palavras', () => {
  assert.equal(norm('Café Pilão 500g!'), 'cafe pilao 500g');
  assert.deepEqual(terms('  Café  a 5 '), ['cafe', '5']);
  assert.ok(matches('Café Pilão 500 g', terms('pilao cafe')));
  assert.ok(!matches('Café Pilão', terms('cafe melitta')));
  assert.ok(!matches('qualquer coisa', []));
  assert.equal(terms('a b c d e f g h i j k l').length, 0);
  assert.equal(terms('um dois tres quatro cinco seis sete').length, 6);
});

test('aviso de falta e pedido com marca', () => {
  const text = shortageText({
    shop: 'Mercadinho', title: 'Semana', supplierName: 'Santa Rita',
    missing: [{ name: 'Café', qty: 24, unit: 'pacote', received: 20 }], value: 6000, abated: 6000,
  });
  assert.match(text, /Café: chegou 20 pacotes de 24 pacotes/);
  assert.match(text, /R\$\s60,00/);
  assert.match(text, /Já descontamos esse valor do pagamento/);
  assert.match(shortageText({ shop: 'M', title: 'T', supplierName: 'S', missing: [], value: 6000, abated: 2000 }), /Descontamos R\$\s20,00/);
  assert.match(shortageText({ shop: 'M', title: 'T', supplierName: 'S', missing: [], value: 6000 }), /dar o desconto no próximo pedido/);
  const order = orderText({ shop: 'M', title: 'T', supplierName: 'S', lines: [{ item: { name: 'Café', qty: 24, unit: 'pacote' }, price: 1500, subtotal: 36000, note: 'Pilão' }], total: 36000 });
  assert.match(order, /de Café \(Pilão\), a R\$\s15,00/);
});
