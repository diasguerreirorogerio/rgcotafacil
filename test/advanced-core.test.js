'use strict';
// Regras puras das funções avançadas: datas da recorrência, leitura da NF-e, avaliação, categorias, papéis e sugestão de produto.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nextRun, describeRule, validRule } = require('../src/core/recurrence');
const { parseNfe, unitFromNfe, formatDoc, NfeError } = require('../src/core/nfe');
const { promisedDays } = require('../src/core/rating');
const { cleanCategory, groupByCategory } = require('../src/core/categories');
const { perms, roleOf } = require('../src/core/roles');
const { suggestProduct } = require('../src/nfe-import');

test('recorrência: próxima data às 7h de São Paulo, semanal e mensal', () => {
  assert.equal(validRule('semanal', 7), false);
  assert.equal(validRule('mensal', 29), false, 'só até o dia 28, que existe em todo mês');
  // Segunda 07/12/2026, 12h UTC (9h em SP): a próxima quarta é 09/12 às 10h UTC.
  assert.equal(nextRun({ frequency: 'semanal', day: 3 }, new Date('2026-12-07T12:00:00Z')).toISOString(), '2026-12-09T10:00:00.000Z');
  // No próprio dia, antes das 7h, ainda vale hoje; depois das 7h, só na semana seguinte.
  assert.equal(nextRun({ frequency: 'semanal', day: 1 }, new Date('2026-12-07T09:00:00Z')).toISOString(), '2026-12-07T10:00:00.000Z');
  assert.equal(nextRun({ frequency: 'semanal', day: 1 }, new Date('2026-12-07T10:00:00Z')).toISOString(), '2026-12-14T10:00:00.000Z');
  // Mensal virando o ano.
  assert.equal(nextRun({ frequency: 'mensal', day: 5 }, new Date('2026-12-20T12:00:00Z')).toISOString(), '2027-01-05T10:00:00.000Z');
  assert.equal(describeRule({ frequency: 'semanal', day: 0 }), 'todo domingo, às 7h');
  assert.equal(describeRule({ frequency: 'semanal', day: 5 }), 'toda sexta-feira, às 7h');
  assert.equal(describeRule({ frequency: 'mensal', day: 10 }), 'todo dia 10 do mês, às 7h');
});

const nota = (det, extra = '') => `<nfeProc><NFe><infNFe Id="NFe35261212345678000190550010000012341000012345">
<ide><nNF>77</nNF>${extra || '<dhEmi>2026-12-03T09:15:00-03:00</dhEmi>'}</ide>
<emit><CNPJ>12345678000190</CNPJ><xNome>FORNECEDOR &amp; CIA</xNome></emit>${det}</infNFe></NFe></nfeProc>`;
const det = (n, nome, u, q, v, desc = '') => `<det nItem="${n}"><prod><cProd>${n}</cProd><xProd>${nome}</xProd><uCom>${u}</uCom><qCom>${q}</qCom><vUnCom>${v}</vUnCom><vProd>${(q * v).toFixed(2)}</vProd>${desc}</prod></det>`;

test('NF-e: lê fornecedor, data, itens e desconto; recusa o que não é nota', () => {
  const n = parseNfe(nota(det(1, 'CAFE 500G', 'PCT', 10, 15, '<vDesc>5.00</vDesc>') + det(2, 'ARROZ <![CDATA[TIPO 1]]>', 'FD', 2, 100)));
  assert.equal(n.number, '77');
  assert.equal(n.key, '35261212345678000190550010000012341000012345');
  assert.deepEqual(n.supplier, { name: 'FORNECEDOR & CIA', doc: '12345678000190' });
  assert.equal(formatDoc(n.supplier.doc), '12.345.678/0001-90');
  assert.equal(n.totalCents, 15000 - 500 + 20000, 'sem vNF, soma os itens já com desconto');
  assert.equal(n.items.length, 2);
  assert.equal(n.items[0].unitCents, 1450, 'desconto dividido pela quantidade');
  assert.equal(n.items[1].name, 'ARROZ TIPO 1');
  assert.equal(unitFromNfe('PCT'), 'pacote');
  assert.equal(unitFromNfe('CX12'), 'caixa');
  // Só data (dEmi): fica meio-dia de São Paulo.
  assert.ok(parseNfe(nota(det(1, 'X', 'UN', 1, 1), '<dEmi>2026-12-03</dEmi>')).issuedAt);

  assert.throws(() => parseNfe(''), NfeError);
  assert.throws(() => parseNfe('<html></html>'), /Não achamos uma NF-e/);
  assert.throws(() => parseNfe(`<!DOCTYPE x [<!ENTITY e "x">]>${nota(det(1, 'X', 'UN', 1, 1))}`), /declarações/);
  assert.throws(() => parseNfe(nota('')), /nenhum produto/);
});

test('sugestão de produto: nome da nota mais longo que o da lista ainda acha o produto certo', () => {
  const products = [
    { id: 1, name: 'Café 500 g', unit: 'pacote', item_key: 'cafe 500 g|pacote' },
    { id: 2, name: 'Arroz 5 kg', unit: 'pacote', item_key: 'arroz 5 kg|pacote' },
    { id: 3, name: 'Açúcar 1 kg', unit: 'pacote', item_key: 'acucar 1 kg|pacote' },
  ];
  assert.equal(suggestProduct(products, { name: 'CAFE TORRADO MOIDO 500G', unit: 'pacote' }).id, 1);
  assert.equal(suggestProduct(products, { name: 'ARROZ TIPO 1 5KG', unit: 'fardo' }).id, 2);
  assert.equal(suggestProduct(products, { name: 'CAFE SOLUVEL 1KG', unit: 'pacote' }), null, 'uma palavra só em comum não basta');
  assert.equal(suggestProduct(products, { name: 'DETERGENTE 500ML', unit: 'caixa' }), null);
});

test('avaliação: prazo prometido lido do texto do fornecedor', () => {
  assert.equal(promisedDays('Mesmo dia'), 0);
  assert.equal(promisedDays('amanhã cedo'), 1);
  assert.equal(promisedDays('2 dias úteis'), 2);
  assert.equal(promisedDays('48h'), 2);
  assert.equal(promisedDays('a combinar'), null);
});

test('categorias e papéis', () => {
  assert.equal(cleanCategory('  bebidas   geladas '), 'Bebidas geladas');
  assert.equal(cleanCategory(''), '');
  const g = groupByCategory([{ n: 1, category: 'Mercearia' }, { n: 2, category: '' }, { n: 3, category: 'Bebidas' }]);
  assert.deepEqual(g.map((x) => x.label), ['Bebidas', 'Mercearia', 'Sem categoria']);
  assert.deepEqual(groupByCategory([{ category: '' }]).map((x) => x.label), [null]);

  assert.deepEqual(perms('aprovador'), { role: 'aprovador', edit: true, approve: true, owner: false, seeLog: true, readOnly: false });
  assert.equal(perms('comprador').approve, false);
  assert.equal(perms('leitura').edit, false);
  assert.equal(perms('qualquer').readOnly, true, 'papel desconhecido vira só leitura');
  assert.equal(roleOf('dono'), 'comprador', 'convite nunca cria dono');
});
