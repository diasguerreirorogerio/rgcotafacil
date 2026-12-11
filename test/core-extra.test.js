'use strict';
// Regras novas sem banco nem tela: lista colada, planilha, economia, datas e lembrete.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePastedList } = require('../src/core/import');
const { toCsv, csvMoney, fileName } = require('../src/core/csv');
const { savingsSummary } = require('../src/core/savings');
const {
  spLocalToDate, toSqlUtc, sqlToSpInput, spDeadlineText, spMonthRange, shiftMonth, monthName,
} = require('../src/core/dates');
const { inviteText, reminderText } = require('../src/core/whatsapp');
const { buildMessage, parseAddress } = require('../src/mail/smtp');

test('lista colada: texto livre, colunas de planilha, marcadores e cabeçalho', () => {
  const text = [
    'Produto;Quantidade;Unidade',
    '20 pacotes de Café 500 g',
    '2x Arroz 5 kg',
    'Feijão 1 kg - 10 fd',
    'Açúcar;30;kg',
    'Óleo de soja\t12\tcaixa',
    '- Sabão em pó',
    '1) Leite integral',
    '5 kg de batata',
    '1,5 kg queijo',
    '',
    'Leite 1 litro',
  ].join('\n');
  const { items } = parsePastedList(text);
  assert.deepEqual(items, [
    { name: 'Café 500 g', qty: 20, unit: 'pacote' },
    { name: 'Arroz 5 kg', qty: 2, unit: 'unidade' },
    { name: 'Feijão 1 kg', qty: 10, unit: 'fardo' },
    { name: 'Açúcar', qty: 30, unit: 'kg' },
    { name: 'Óleo de soja', qty: 12, unit: 'caixa' },
    { name: 'Sabão em pó', qty: 1, unit: 'unidade' },
    { name: 'Leite integral', qty: 1, unit: 'unidade' },
    { name: 'batata', qty: 5, unit: 'kg' },
    { name: 'queijo', qty: 1.5, unit: 'kg' },
    { name: 'Leite 1 litro', qty: 1, unit: 'unidade' },
  ]);
  const many = parsePastedList(Array.from({ length: 5 }, (_, i) => `Item ${i}`).join('\n'), { max: 3 });
  assert.equal(many.items.length, 3);
  assert.equal(many.skipped, 2);
});

test('planilha: separador ;, vírgula decimal, BOM e proteção contra fórmula', () => {
  const csv = toCsv([['Produto', 'Preço'], ['=HYPERLINK("x")', csvMoney(2490)], ['Café; forte', csvMoney(null)]]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.equal(csv.slice(1), 'Produto;Preço\r\n"\'=HYPERLINK(""x"")";24,90\r\n"Café; forte";\r\n');
  assert.equal(fileName('Cotação: Reposição da Semana!'), 'cotacao-reposicao-da-semana.csv');
});

test('economia: média dos preços cotados menos o pago, item com uma oferta só não conta', () => {
  const row = (item, sup, price, bought, qty = 10) => ({
    quote_id: 1, quote_title: 'Semana', recorded_at: '2026-12-05 15:00:00', item_key: item, qty, price_cents: price, bought, supplier_name: sup,
  });
  const s = savingsSummary([
    row('cafe|pacote', 'A', 1400, 1), row('cafe|pacote', 'B', 1500, 0), row('cafe|pacote', 'C', 1900, 0),
    row('arroz|pacote', 'A', 2300, 0, 2), row('arroz|pacote', 'B', 2400, 1, 2),
    row('sal|pacote', 'A', 300, 1, 4),
  ]);
  // Café: média 1600, pagou 1400, x10 = 2000; contra o mais caro 5000.
  // Arroz: média 2350, pagou 2400, x2 = -100; contra o mais caro 0.
  assert.equal(s.saved, 1900);
  assert.equal(s.vsMax, 5000);
  assert.equal(s.paid, 14000 + 4800 + 1200);
  assert.equal(s.items, 2);
  assert.equal(s.quotes.length, 1);
});

test('datas no fuso de São Paulo', () => {
  assert.equal(toSqlUtc(spLocalToDate('2026-12-12T18:00')), '2026-12-12 21:00:00');
  assert.equal(spLocalToDate('2026-02-31T10:00'), null);
  assert.equal(spLocalToDate('ontem'), null);
  assert.equal(sqlToSpInput('2026-12-12 21:00:00'), '2026-12-12T18:00');
  assert.equal(spDeadlineText('2026-12-12 21:00:00'), 'sábado, 12/12 às 18:00');
  assert.deepEqual(spMonthRange('2026-12'), ['2026-12-01 03:00:00', '2027-01-01 03:00:00']);
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(monthName('2026-03'), 'março de 2026');
});

test('convite com prazo e lembrete para quem não respondeu', () => {
  const base = { shop: 'Mercadinho', title: 'Semana', supplierName: 'Ana', link: 'https://x/c/abc' };
  assert.doesNotMatch(inviteText(base), /Prazo/);
  assert.match(inviteText({ ...base, deadline: 'sexta, 12/12 às 18:00' }), /Prazo para responder: sexta, 12\/12 às 18:00\./);
  const r = reminderText({ ...base, deadline: 'sexta, 12/12 às 18:00' });
  assert.match(r, /^Olá, Ana! Passando para lembrar da cotação “Semana” do Mercadinho, que fecha sexta, 12\/12 às 18:00\./);
  assert.match(r, /https:\/\/x\/c\/abc$/);
});

test('e-mail: cabeçalhos com acento codificados e corpo em base64', () => {
  assert.deepEqual(parseAddress('Cota Fácil <nao@loja.com>'), { name: 'Cota Fácil', address: 'nao@loja.com' });
  const m = buildMessage({ from: 'Cota Fácil <nao@loja.com>', to: 'ana@x.com', subject: 'Olá\r\nBcc: x@y.com', text: 'Linha 1\n.Linha 2' });
  assert.match(m, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <nao@loja\.com>\r\n/);
  assert.doesNotMatch(m, /\r\nBcc:/);
  const body = m.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Linha 1\r\n.Linha 2');
});
