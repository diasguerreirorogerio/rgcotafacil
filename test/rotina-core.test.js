'use strict';
// Sétima rodada, as contas por trás das telas: código do boleto, chave e código Pix, valor de hoje pelo prazo de pagamento,
// feriados da loja no dia útil, consumo médio para quanto comprar e a data para receber nos textos do WhatsApp.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBoleto, mod11Bank, mod11Utility, bankLineFromBarcode, utilityLineFromBarcode, mod10, dueFromFactor } = require('../src/core/boleto');
const { parsePixKey, pixCode, crc16 } = require('../src/core/pix');
const { presentValue, averageDays, parseRate, rateLabel } = require('../src/core/presentvalue');
const { nextBusinessDay, notBusinessReason } = require('../src/core/businessdays');
const { averageConsumption, qtyForCover } = require('../src/core/consumption');
const { inviteText, reminderText, orderText } = require('../src/core/whatsapp');

/** Monta um boleto de banco de verdade (com os dígitos certos) para o valor e o fator de vencimento. */
function bankBoleto({ bank = '341', amountCents, factor, free = '1090000000000000000000000' }) {
  const body = `${bank}9${String(factor).padStart(4, '0')}${String(amountCents).padStart(10, '0')}${free}`;
  const barcode = `${body.slice(0, 4)}${mod11Bank(body)}${body.slice(4)}`;
  return { barcode, line: bankLineFromBarcode(barcode) };
}
const factorFor = (day) => 1000 + Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse('2025-02-22T12:00:00Z')) / 86400000);

test('boleto de banco: confere os dígitos, tira valor e vencimento, e aceita com pontos e espaços', () => {
  const a = parseBoleto('23793.38128 60007.827136 95000.063305 9 75520000370000', { today: '2018-06-01' });
  assert.equal(a.ok, true);
  assert.equal(a.kind, 'banco');
  assert.equal(a.bank, '237');
  assert.equal(a.amountCents, 370000);
  assert.equal(a.dueOn, '2018-06-11');
  assert.equal(a.line, '23793381286000782713695000063305975520000370000');
  assert.equal(a.formatted, '23793.38128 60007.827136 95000.063305 9 75520000370000');

  const b = parseBoleto('00190500954014481606906809350314337370000000100', { today: '2008-01-10' });
  assert.equal(b.amountCents, 100);
  assert.equal(b.dueOn, '2007-12-31');
  // O mesmo código lido pelo código de barras dá o mesmo resultado.
  const c = parseBoleto(a.barcode, { today: '2018-06-01' });
  assert.deepEqual({ ...c }, { ...a });
});

test('boleto: o fator de vencimento recomeçou em 2025 e o sistema escolhe o ciclo mais perto de hoje', () => {
  assert.equal(dueFromFactor('9999', '2025-02-01'), '2025-02-21');
  assert.equal(dueFromFactor('1000', '2025-02-20'), '2025-02-22');
  assert.equal(dueFromFactor('1000', '2000-03-01'), '2000-07-03');
  assert.equal(dueFromFactor('0000', '2026-12-16'), null, 'fator zero: boleto sem vencimento');
  const day = '2026-12-28';
  const { line } = bankBoleto({ amountCents: 15000, factor: factorFor(day) });
  const r = parseBoleto(line, { today: '2026-12-16' });
  assert.equal(r.ok, true);
  assert.equal(r.dueOn, day);
  assert.equal(r.amountCents, 15000);
});

test('boleto: número trocado, tamanho errado e campo vazio não passam', () => {
  const ok = '23793381286000782713695000063305975520000370000';
  for (let i = 0; i < ok.length; i += 7) {
    const bad = ok.slice(0, i) + String((Number(ok[i]) + 1) % 10) + ok.slice(i + 1);
    assert.equal(parseBoleto(bad).ok, false, `número trocado na posição ${i}`);
  }
  assert.match(parseBoleto('123').error, /47 ou 48 números/);
  assert.match(parseBoleto('').error, /Cole o código/);
  // Dígito geral (DAC) errado no código de barras.
  const bc = parseBoleto(ok).barcode;
  assert.equal(parseBoleto(bc.slice(0, 4) + ((Number(bc[4]) + 1) % 10) + bc.slice(5)).ok, false);
});

test('conta de consumo (começa com 8): módulo 10 e 11, valor quando o código diz que é valor, sem vencimento', () => {
  const r = parseBoleto('83620000000-5 66780048100-0 18097565731-3 00158963608-1');
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'consumo');
  assert.equal(r.amountCents, 6678);
  assert.equal(r.dueOn, null);
  assert.equal(r.formatted, '83620000000-5 66780048100-0 18097565731-3 00158963608-1');
  assert.equal(parseBoleto(r.barcode).line, r.line, 'pelo código de barras dá a mesma linha');
  // Com módulo 11 (terceiro número 8).
  const body = `8480${'00000012345'}${'0'.repeat(29)}`;
  assert.equal(body.length, 44);
  const dv = mod11Utility(body.slice(0, 3) + body.slice(4));
  const barcode = body.slice(0, 3) + dv + body.slice(4);
  const line = utilityLineFromBarcode(barcode);
  const u = parseBoleto(line);
  assert.equal(u.ok, true);
  assert.equal(u.amountCents, 12345);
  assert.equal(parseBoleto(`${line.slice(0, 11)}${(Number(line[11]) + 1) % 10}${line.slice(12)}`).ok, false);
  assert.equal(mod10('237933812'), 8);
});

test('chave Pix: CPF, CNPJ, e-mail, telefone e aleatória; CPF com dígito errado não passa', () => {
  assert.deepEqual(parsePixKey('529.982.247-25'), { ok: true, type: 'cpf', key: '52998224725', label: 'CPF' });
  assert.deepEqual(parsePixKey('11.222.333/0001-81'), { ok: true, type: 'cnpj', key: '11222333000181', label: 'CNPJ' });
  assert.equal(parsePixKey('Compras@Exemplo.com.br').key, 'compras@exemplo.com.br');
  assert.equal(parsePixKey('(11) 98765-4321').key, '+5511987654321');
  assert.equal(parsePixKey('+55 11 98765-4321').key, '+5511987654321');
  assert.equal(parsePixKey('123E4567-E12B-12D1-A456-426655440000').type, 'aleatoria');
  assert.equal(parsePixKey('11.222.333/0001-82').ok, false);
  assert.equal(parsePixKey('nada').ok, false);
  assert.equal(parsePixKey('').ok, false);
});

test('Pix copia e cola: igual ao exemplo do Banco Central, com valor e com nome acentuado', () => {
  assert.equal(crc16('123456789'), '29B1');
  assert.equal(pixCode({ key: '123e4567-e12b-12d1-a456-426655440000', name: 'Fulano de Tal', city: 'BRASILIA' }),
    '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D');
  const code = pixCode({ key: '11222333000181', name: 'Distribuidora São João Ltda. & Filhos', city: 'São Paulo', amountCents: 15050, txid: 'CF-12' });
  assert.match(code, /5406150\.50/);
  assert.match(code, /5925Distribuidora Sao Joao Lt/);
  assert.match(code, /6009Sao Paulo/);
  assert.match(code, /62080504CF12/);
  assert.equal(code.slice(-4), crc16(code.slice(0, -4)));
});

test('valor de hoje: prazo maior vale menos hoje; à vista vale o mesmo; taxa lida do jeito brasileiro', () => {
  assert.deepEqual(presentValue(100000, 'À vista no Pix', 200), { value: 100000, days: [0], known: true });
  const pv = presentValue(100000, 'Boleto 30/60 dias', 200);
  assert.equal(pv.value, 97078);
  assert.equal(averageDays(pv.days), 45);
  assert.equal(presentValue(100000, '30 dias', 0).value, 100000, 'sem taxa, nada muda');
  assert.equal(presentValue(100000, 'a combinar', 200).known, false);
  assert.equal(parseRate('1,5'), 150);
  assert.equal(parseRate('2%'), 200);
  assert.equal(parseRate(''), null);
  assert.ok(Number.isNaN(parseRate('25')));
  assert.ok(Number.isNaN(parseRate('-1')));
  assert.equal(rateLabel(150), '1,5%');
});

test('feriados da loja entram no dia útil: de um ano só ou de todo ano', () => {
  const extra = new Map([['01-25', 'Aniversário de São Paulo'], ['2026-07-09', 'Revolução Constitucionalista']]);
  assert.equal(notBusinessReason('2027-01-25'), null, 'sem a lista da loja, é dia útil');
  assert.equal(notBusinessReason('2027-01-25', extra), 'Aniversário de São Paulo');
  assert.equal(nextBusinessDay('2027-01-25', extra), '2027-01-26');
  assert.equal(nextBusinessDay('2026-07-09', extra), '2026-07-10');
  assert.equal(nextBusinessDay('2027-07-09', extra), '2027-07-09', 'o de um ano só não vale no outro');
  // Sexta de feriado da loja passa para segunda.
  assert.equal(nextBusinessDay('2030-01-25', extra), '2030-01-28');
});

test('consumo médio: usa as compras dos últimos meses e tira o estoque na quantidade sugerida', () => {
  const rows = [
    { qty: 10, recorded_at: '2026-11-01 10:00:00' },
    { qty: 10, recorded_at: '2026-11-11 10:00:00' },
    { qty: 20, recorded_at: '2026-11-21 10:00:00' },
    { qty: 50, recorded_at: '2026-01-01 10:00:00' }, // fora da janela de 120 dias
  ];
  const avg = averageConsumption(rows, '2026-12-01');
  assert.equal(avg.perDay, 1);
  assert.equal(avg.perWeek, 7);
  assert.equal(avg.purchases, 3);
  assert.equal(qtyForCover(avg, 14), 14);
  assert.equal(qtyForCover(avg, 14, 5), 9);
  assert.equal(qtyForCover(avg, 7, 20), 0);
  assert.equal(qtyForCover({ perDay: 0.25 }, 7), 1.8);
  assert.equal(averageConsumption(rows.slice(0, 1), '2026-12-01'), null, 'uma compra só não dá média');
  assert.equal(qtyForCover(null, 14), null);
});

test('data para receber vai no convite, no lembrete e no pedido', () => {
  const base = { shop: 'Mercadinho', title: 'Semana', supplierName: 'Santa Rita', link: 'https://x/c/t' };
  assert.match(inviteText({ ...base, needBy: '2026-12-20' }), /Precisamos receber até 20\/12\./);
  assert.match(reminderText({ ...base, needBy: '2026-12-20' }), /Precisamos receber até 20\/12\./);
  assert.doesNotMatch(inviteText(base), /Precisamos receber/);
  const text = orderText({ ...base, lines: [], total: 1000, delivery: '2 dias', payment: 'Pix', needBy: '2026-12-20' });
  assert.match(text, /Pagamento: Pix\nPrecisamos receber até 20\/12\./);
});
