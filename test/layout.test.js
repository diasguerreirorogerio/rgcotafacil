'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, activeKey } = require('../src/views/layout');

test('menu marca a seção da página aberta', () => {
  assert.equal(activeKey('/cotacoes/12/comparacao'), 'cotacoes');
  assert.equal(activeKey('/planos/pagamento/3'), 'conta');
  assert.equal(activeKey('/historico/produto?k=x'), 'historico');
  assert.equal(activeKey('/admin/lojas', true), 'admin');
  assert.equal(activeKey('/admin/lojas', false), '');
  assert.equal(activeKey('/cotacoesx'), '');
  const out = String(page({ title: 'T', user: { name: 'Ana', shop_name: 'Loja' }, body: '', path: '/produtos' }));
  assert.match(out, /href="\/produtos" aria-current="page"/);
  assert.equal((out.match(/aria-current="page"/g) || []).length, 1);
});

test('CSS e JS vêm com versão, e a tela do fornecedor não mostra menu nem link de entrar', () => {
  const out = String(page({ title: 'Cotação', body: '', bare: true, path: '/c/abc' }));
  assert.match(out, /\/static\/style\.css\?v=\w+/);
  assert.match(out, /\/static\/app\.js\?v=\w+/);
  assert.doesNotMatch(out, /class="mainnav/);
  assert.doesNotMatch(out, /href="\/entrar"/);
});
