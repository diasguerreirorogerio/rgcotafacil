'use strict';
// Oitava rodada, só as contas: bonificação, retorno para quem não ganhou, extrato do banco, indicadores e custo com impostos da NF-e.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBonus, effectiveCents, bonusLabel, bonusRows } = require('../src/core/bonus');
const { lostByOffer, feedbackText } = require('../src/core/feedback');
const { parseStatement, parseAmount, parseDay, methodFromMemo, matchPayables } = require('../src/core/statement');
const { computeIndicators } = require('../src/core/indicators');
const { parseNfe } = require('../src/core/nfe');
const { compare } = require('../src/core/comparison');

test('bonificação: lê a quantidade grátis e calcula o preço por unidade de verdade', () => {
  assert.equal(parseBonus('2'), 2);
  assert.equal(parseBonus('1,5'), 1.5);
  assert.equal(parseBonus(' 0 '), null);
  assert.equal(parseBonus('-1'), null);
  assert.equal(parseBonus('abc'), null);
  assert.equal(parseBonus(''), null);
  assert.equal(parseBonus('200000'), null);
  // Leve 12, pague 10: R$ 12,00 × 10 ÷ 12 = R$ 10,00.
  assert.equal(effectiveCents(1200, 10, 2), 1000);
  assert.equal(effectiveCents(1200, 10, 0), 1200);
  assert.equal(effectiveCents(1200, 10, null), 1200);
  assert.equal(bonusLabel(2), '+2 grátis (bonificação)');
});

test('bonificação: mostra quando a escolha atual deixa de ser a mais barata', () => {
  const items = [{ id: 1, name: 'Refrigerante 2 L', qty: 12, unit: 'unidade' }, { id: 2, name: 'Arroz', qty: 10, unit: 'pacote' }];
  const offers = [
    { id: 10, name: 'Santa Rita', prices: { 1: 700, 2: 2300 }, bonus: {} },
    { id: 20, name: 'Boa Vista', prices: { 1: 760, 2: 2400 }, bonus: { 1: 2 } },
  ];
  const cmp = compare(items, offers, {});
  const rows = bonusRows(items, offers, cmp.perItem);
  assert.equal(rows.length, 1, 'só o item que teve bonificação aparece');
  const [r] = rows;
  assert.equal(r.choiceId, 10, 'pelo preço simples, Santa Rita ganha');
  assert.equal(r.best.offerId, 20, 'com 2 grátis, Boa Vista sai a R$ 6,51 a unidade');
  assert.equal(r.best.eff, Math.round((760 * 12) / 14));
  assert.equal(r.changes, true);
});

test('retorno para quem não ganhou: diz os itens e a porcentagem, sem dizer quem ganhou nem o preço dele', () => {
  const items = [{ id: 1, name: 'Café', qty: 10, unit: 'pacote' }, { id: 2, name: 'Arroz', qty: 10, unit: 'pacote' }];
  const offers = [
    { id: 10, name: 'Santa Rita', prices: { 1: 1500, 2: 2300 } },
    { id: 20, name: 'Boa Vista', prices: { 1: 1200, 2: 2530 } },
  ];
  const cmp = compare(items, offers, {});
  const lost = lostByOffer(offers, cmp.perItem);
  assert.equal(lost.length, 2);
  const santa = lost.find((l) => l.offer.id === 10);
  assert.equal(santa.won, 1);
  assert.equal(santa.lost[0].item.name, 'Café');
  assert.equal(santa.lost[0].pct, 25);
  const text = feedbackText({ shop: 'Mercadinho São Jorge', title: 'Semana', supplierName: 'Santa Rita', won: santa.won, lost: santa.lost });
  assert.match(text, /Café: seu preço ficou 25% acima/);
  assert.match(text, /Fechamos 1 item com vocês/);
  assert.doesNotMatch(text, /Boa Vista/);
  assert.doesNotMatch(text, /12,00/);
  const noPct = feedbackText({ shop: 'Loja', title: 'Semana', supplierName: 'Santa Rita', won: 0, lost: santa.lost, withPct: false });
  assert.doesNotMatch(noPct, /%/);
  assert.match(noPct, /Desta vez fechamos com outro fornecedor/);
});

test('extrato: lê valores e datas nos formatos dos bancos', () => {
  assert.equal(parseAmount('-1.234,56'), -123456);
  assert.equal(parseAmount('1234.56'), 123456);
  assert.equal(parseAmount('R$ -12,00'), -1200);
  assert.equal(parseAmount('12,00-'), -1200);
  assert.equal(parseAmount('(45,10)'), -4510);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseDay('15/12/2026'), '2026-12-15');
  assert.equal(parseDay('15/12/26'), '2026-12-15');
  assert.equal(parseDay('20261215120000[-3:BRT]'), '2026-12-15');
  assert.equal(parseDay('31/02/2026'), null);
  assert.equal(methodFromMemo('PIX ENVIADO SANTA RITA'), 'Pix');
  assert.equal(methodFromMemo('PAGTO BOLETO'), 'Boleto');
  assert.equal(methodFromMemo('TED 001'), 'Transferência');
  assert.equal(methodFromMemo('Pagamento de título'), 'Boleto');
  assert.equal(methodFromMemo('SAQUE'), '');
});

test('extrato OFX: só as saídas contam', () => {
  const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261215120000[-3:BRT]<TRNAMT>-3000.00<FITID>1<NAME>PIX ENVIADO<MEMO>SANTA RITA</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261215<TRNAMT>500.00<FITID>2<MEMO>VENDAS CARTAO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261210<TRNAMT>-89,90<FITID>3<MEMO>PAGTO BOLETO</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const st = parseStatement(ofx);
  assert.equal(st.format, 'ofx');
  assert.equal(st.credits, 1);
  assert.deepEqual(st.debits.map((d) => [d.day, d.cents]), [['2026-12-15', 300000], ['2026-12-10', 8990]]);
  assert.match(st.debits[0].memo, /PIX ENVIADO · SANTA RITA/);
});

test('extrato CSV: separa por ponto e vírgula, ignora o saldo e entende D e C', () => {
  const csv = `Data;Histórico;Valor;Saldo
15/12/2026;PIX ENVIADO SANTA RITA;-3.000,00;10.000,00
14/12/2026;DEPOSITO;1.000,00;13.000,00
12/12/2026;"PAGTO TITULO; BOA VISTA";-450,00;12.000,00`;
  const st = parseStatement(csv);
  assert.equal(st.format, 'csv');
  assert.deepEqual(st.debits.map((d) => [d.day, d.cents]), [['2026-12-15', 300000], ['2026-12-12', 45000]]);
  assert.equal(st.debits[1].memo, 'PAGTO TITULO; BOA VISTA');
  const dc = parseStatement('15/12/2026,Fornecedor X,120.00,D\n16/12/2026,Venda,50.00,C');
  assert.deepEqual(dc.debits.map((d) => d.cents), [12000]);
  const noSign = parseStatement('15/12/2026;Fornecedor X;120,00', { allOut: true });
  assert.deepEqual(noSign.debits.map((d) => d.cents), [12000]);
  assert.equal(parseStatement('nada aqui').debits.length, 0);
});

test('extrato: liga cada saída à conta de mesmo valor com o vencimento mais perto, uma vez só', () => {
  const debits = [{ day: '2026-12-15', cents: 3000, memo: 'a' }, { day: '2026-12-16', cents: 3000, memo: 'b' }, { day: '2026-12-01', cents: 999, memo: 'c' }];
  const payables = [
    { id: 1, amount_cents: 3000, due_on: '2026-12-16' },
    { id: 2, amount_cents: 3000, due_on: '2026-12-14' },
    { id: 3, amount_cents: 3000, due_on: '2027-01-30' },
    { id: 4, amount_cents: 999, due_on: '2026-12-20' },
  ];
  const { matches, unmatched } = matchPayables(debits, payables);
  assert.deepEqual(matches.map((m) => [m.debit.memo, m.payable.id, m.gap]), [['a', 2, 1], ['b', 1, 0]]);
  assert.deepEqual(unmatched.map((d) => d.memo), ['c'], 'a conta de 999 vence 19 dias depois: fora da janela');
});

test('indicadores: prazo de pagamento pesado pelo valor, entrega no prazo, concentração e compras cotadas', () => {
  const orders = [
    { id: 1, supplier_id: 1, supplier: 'Santa Rita', total_cents: 60000, freight_cents: 0, sent_day: '2026-11-01', delivered_day: '2026-11-03', due_on: '2026-11-03', shortage_cents: 0, responses: 3, direct: 0 },
    { id: 2, supplier_id: 1, supplier: 'Santa Rita', total_cents: 20000, freight_cents: 0, sent_day: '2026-11-10', delivered_day: '2026-11-15', due_on: '2026-11-12', shortage_cents: 1000, responses: 1, direct: 0 },
    { id: 3, supplier_id: 2, supplier: 'Boa Vista', total_cents: 20000, freight_cents: 0, sent_day: '2026-11-20', delivered_day: null, due_on: null, shortage_cents: 0, responses: 1, direct: 1 },
  ];
  const payables = [
    { order_id: 1, amount_cents: 30000, due_on: '2026-12-01' },
    { order_id: 1, amount_cents: 30000, due_on: '2026-11-01' },
    { order_id: 3, amount_cents: 20000, due_on: '2026-12-20' },
  ];
  const ind = computeIndicators(orders, payables);
  assert.equal(ind.count, 3);
  assert.equal(ind.total, 100000);
  assert.equal(ind.ticket, 33333);
  // (30 × 300 + 0 × 300 + 30 × 200) ÷ 800 = 18,8 dias.
  assert.equal(ind.payDays, 18.8);
  assert.equal(ind.deliveryDays, 3.5);
  assert.equal(ind.onTimePct, 50);
  assert.equal(ind.onTimeBase, 2);
  assert.equal(ind.competitivePct, 50, 'dos 2 pedidos cotados, 1 teve 2 ou mais propostas');
  assert.equal(ind.directCount, 1);
  assert.equal(ind.suppliers, 2);
  assert.equal(ind.topShare, 80);
  assert.equal(ind.ranking[0].name, 'Santa Rita');
  assert.equal(ind.shortage, 1000);
  assert.equal(ind.shortagePct, 1);
  const empty = computeIndicators([], []);
  assert.equal(empty.count, 0);
  assert.equal(empty.payDays, null);
  assert.equal(empty.topShare, null);
});

test('NF-e: soma IPI, ICMS-ST e frete no custo por unidade e lê as duplicatas', () => {
  const xml = `<nfeProc><NFe><infNFe Id="NFe35261212345678000199550010000012341000012345" versao="4.00">
<ide><nNF>1234</nNF><dhEmi>2026-12-14T10:00:00-03:00</dhEmi></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>DISTRIBUIDORA SANTA RITA LTDA</xNome></emit>
<det nItem="1"><prod><xProd>CERVEJA LATA</xProd><uCom>CX</uCom><qCom>10</qCom><vUnCom>40.00</vUnCom><vProd>400.00</vProd><vFrete>10.00</vFrete></prod>
  <imposto><IPI><IPITrib><vIPI>20.00</vIPI></IPITrib></IPI><ICMS><ICMS10><vICMSST>30.00</vICMSST></ICMS10></ICMS></imposto></det>
<det nItem="2"><prod><xProd>COPO PLASTICO</xProd><uCom>PCT</uCom><qCom>5</qCom><vUnCom>3.00</vUnCom><vProd>15.00</vProd></prod><imposto></imposto></det>
<total><ICMSTot><vNF>475.00</vNF></ICMSTot></total>
<cobr><dup><nDup>002</nDup><dVenc>2027-01-13</dVenc><vDup>237.50</vDup></dup><dup><nDup>001</nDup><dVenc>2026-12-28</dVenc><vDup>237.50</vDup></dup>
  <dup><nDup>x</nDup><dVenc>sem data</dVenc><vDup>1</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`;
  const n = parseNfe(xml);
  assert.equal(n.items[0].unitCents, 4000);
  assert.equal(n.items[0].extraCents, 6000);
  assert.equal(n.items[0].realUnitCents, 4600, '(400 + 10 + 20 + 30) ÷ 10');
  assert.equal(n.items[1].extraCents, 0);
  assert.equal(n.items[1].realUnitCents, 300);
  assert.deepEqual(n.dups, [{ number: '001', dueOn: '2026-12-28', cents: 23750 }, { number: '002', dueOn: '2027-01-13', cents: 23750 }]);
});
