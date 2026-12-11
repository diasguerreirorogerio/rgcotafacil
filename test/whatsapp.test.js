'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhoneBR, waLink, orderText, inviteText } = require('../src/core/whatsapp');

test('normaliza telefone brasileiro', () => {
  assert.equal(normalizePhoneBR('(11) 98765-4321'), '5511987654321');
  assert.equal(normalizePhoneBR('11 5555-0142'), '551155550142');
  assert.equal(normalizePhoneBR('+55 11 98765-4321'), '5511987654321');
  assert.equal(normalizePhoneBR(''), null);
  assert.equal(normalizePhoneBR('123'), null);
});

test('link do WhatsApp com e sem telefone', () => {
  assert.equal(waLink('(11) 98765-4321', 'oi'), 'https://wa.me/5511987654321?text=oi');
  assert.equal(waLink('', 'a b'), 'https://wa.me/?text=a%20b');
});

test('texto do pedido', () => {
  const t = orderText({
    shop: 'Mercadinho São Jorge', title: 'Reposição', supplierName: 'Santa Rita',
    lines: [{ item: { name: 'Feijão', qty: 30, unit: 'pacote' }, price: 789, subtotal: 23670 }],
    total: 23670, delivery: '2 dias', payment: 'Boleto 28 dias',
  }).replace(/ /g, ' ');
  assert.match(t, /Olá, Santa Rita! Aqui é do Mercadinho São Jorge\./);
  assert.match(t, /• 30 pacotes de Feijão, a R\$ 7,89 \(R\$ 236,70\)/);
  assert.match(t, /Total: R\$ 236,70/);
  assert.match(t, /Entrega: 2 dias · Pagamento: Boleto 28 dias/);
});

test('texto do convite leva o link', () => {
  const t = inviteText({ shop: 'Loja', title: 'Semana', supplierName: 'Ana', link: 'https://x/c/abc' });
  assert.match(t, /https:\/\/x\/c\/abc$/);
});
