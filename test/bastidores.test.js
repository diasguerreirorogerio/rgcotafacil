'use strict';
// Décima sexta rodada, pelo servidor de verdade: temperatura das geladeiras, etiquetas de fracionados, checklist de abertura
// e fechamento, escala da equipe, taxas das maquininhas, consumo interno, empréstimos, meta de vendas, retiradas do dono e
// rateio entre lojas. No fim, a migração 22 num banco da versão anterior (21) e as telas novas num banco que veio da versão
// do servidor (21).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { itemKey } = require('../src/core/history');

const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 18/12/2026, sexta-feira, meio-dia em Brasília.
const NOW = '2026-12-18T15:00:00Z';
const owner = (t) => t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL ORDER BY id').get().id;
const store = (t) => t.db.prepare('SELECT id FROM stores ORDER BY id').get().id;
const addProduct = (t, name, unit = 'pacote') => {
  t.db.prepare('INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, ?, ?, ?, 1)').run(owner(t), name, unit, itemKey(name, unit));
  return t.db.prepare('SELECT * FROM products WHERE name = ?').get(name);
};
const history = (t, { name, unit = 'pacote', qty, price, at }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, NULL, 'Compra', ?, ?, ?, ?, NULL, 'Santa Rita', ?, 1, ?)`).run(owner(t), store(t), itemKey(name, unit), name, unit, qty, price, at);
};
const sale = (t, day, cents, storeId = store(t)) => t.db.prepare('INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, ?, ?)').run(owner(t), storeId, day, cents);
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);
const count = (t, table) => t.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
const start = () => startApp({ plansEnabled: false, now: clockAt(NOW) });

test('temperatura: cadastrar com a faixa do tipo, anotar, aviso de fora da faixa, planilha e aviso no Hoje', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/temperaturas');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum equipamento cadastrado/);
    for (const form of [{ name: '' }, { name: 'X', min_temp: '5', max_temp: '2' }, { name: 'X', min_temp: 'frio' }, { name: 'X', kind: 'outro' }]) {
      r = await t.req('/temperaturas/equipamentos', { method: 'POST', form });
      assert.equal(r.location, '/temperaturas?erro=1', JSON.stringify(form));
    }
    r = await t.req('/temperaturas/equipamentos', { method: 'POST', form: { name: 'Geladeira de laticínios', kind: 'geladeira' } });
    assert.equal(r.location, '/temperaturas?ok=equipamento');
    await t.req('/temperaturas/equipamentos', { method: 'POST', form: { name: 'Freezer de sorvete', kind: 'freezer' } });
    const [fz, gel] = t.db.prepare('SELECT * FROM cold_units ORDER BY name').all();
    assert.deepEqual([gel.min_temp, gel.max_temp], [0, 5]);
    assert.deepEqual([fz.min_temp, fz.max_temp], [-25, -18]);
    r = await t.req('/hoje');
    assert.match(r.text, /Geladeiras e freezers sem temperatura anotada hoje/);

    r = await t.req(`/temperaturas/equipamentos/${gel.id}/leitura`, { method: 'POST', form: { temp: '4,5', period: 'manha' } });
    assert.equal(r.location, '/temperaturas?ok=leitura');
    r = await t.req(`/temperaturas/equipamentos/${gel.id}/leitura`, { method: 'POST', form: { temp: '9', period: 'tarde' } });
    assert.equal(r.location, '/temperaturas?ok=leitura&fora=alta');
    r = await t.req('/temperaturas?ok=leitura&fora=alta');
    assert.match(r.text, /Fora da faixa: acima do combinado/);
    assert.match(r.text, /9 °C alta/);
    assert.match(r.text, /sem anotar o que foi feito/);
    r = await t.req(`/temperaturas/equipamentos/${gel.id}/leitura`, { method: 'POST', form: { temp: '9', period: 'tarde', action: 'Ajustei o termostato' } });
    assert.equal(r.location, '/temperaturas?ok=leitura', 'com a ação anotada não precisa do aviso');
    assert.equal(count(t, 'cold_readings'), 2, 'a mesma leitura do mesmo período troca a anterior');
    for (const form of [{ temp: '', period: 'manha' }, { temp: '99', period: 'manha' }, { temp: '4', period: 'madrugada' }, { temp: '4', period: 'manha', day: '2026-12-19' },
      { temp: '4', period: 'manha', day: '2026-12-01' }]) {
      r = await t.req(`/temperaturas/equipamentos/${fz.id}/leitura`, { method: 'POST', form });
      assert.equal(r.location, '/temperaturas?erro=leitura', JSON.stringify(form));
    }
    await t.req(`/temperaturas/equipamentos/${fz.id}/leitura`, { method: 'POST', form: { temp: '-20', period: 'manha', day: '2026-12-17' } });
    assert.ok(did(t, 'temperatura_anotada'));

    r = await t.req('/temperaturas/planilha');
    assert.equal(r.status, 200);
    assert.match(r.text, /Controle de temperatura · dezembro de 2026/);
    assert.match(r.text, /Ajustei o termostato/);
    assert.match(r.text, /−20 °C/);
    r = await t.req('/temperaturas/planilha?mes=2026-12&imprimir=1');
    assert.match(r.text, /data-print/);
    r = await t.req('/temperaturas/planilha?mes=2030-01');
    assert.match(r.text, /dezembro de 2026/, 'mês futuro volta para o atual');

    r = await t.req(`/temperaturas/equipamentos/${gel.id}/faixa`, { method: 'POST', form: { min_temp: '1', max_temp: '10' } });
    assert.equal(r.location, '/temperaturas?ok=faixa');
    assert.equal(t.db.prepare('SELECT max_temp FROM cold_units WHERE id = ?').get(gel.id).max_temp, 10);
    r = await t.req(`/temperaturas/equipamentos/${fz.id}/retirar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/temperaturas?ok=retirado');
    r = await t.req('/temperaturas');
    assert.doesNotMatch(r.text, /Freezer de sorvete/);
    assert.equal(count(t, 'cold_readings'), 3, 'as leituras antigas ficam');
    assert.equal((await t.req(`/temperaturas/equipamentos/${fz.id}/leitura`, { method: 'POST', form: { temp: '-20', period: 'tarde' } })).status, 404);
  } finally { await t.close(); }
});

test('fracionados: cadastrar, imprimir etiquetas com validade e quem fez, os limites e tirar da lista', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const p = addProduct(t, 'Presunto', 'kg');
    let r = await t.req('/fracionados');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum produto cadastrado ainda/);
    for (const form of [{ name: 'X', shelf_days: '0' }, { name: 'X', shelf_days: '400' }, { shelf_days: '3' }]) {
      r = await t.req('/fracionados', { method: 'POST', form });
      assert.equal(r.location, '/fracionados?erro=1', JSON.stringify(form));
    }
    r = await t.req('/fracionados', { method: 'POST', form: { product_id: String(p.id), shelf_days: '3', keep: 'refrigerado' } });
    assert.equal(r.location, '/fracionados?ok=item');
    await t.req('/fracionados', { method: 'POST', form: { name: 'Carne moída', shelf_days: '1', note: 'Moer na hora' } });
    const it = t.db.prepare("SELECT * FROM fraction_items WHERE name = 'Presunto'").get();
    assert.equal(it.product_id, p.id);
    for (const form of [{ item_id: String(it.id), copies: '0' }, { item_id: String(it.id), copies: '61' }, { item_id: '999', copies: '1' },
      { item_id: String(it.id), copies: '2', made_on: '2026-12-19' }, { item_id: String(it.id), copies: '2', made_on: '2026-12-10' }]) {
      r = await t.req('/fracionados/etiquetas', { method: 'POST', form });
      assert.equal(r.location, '/fracionados?erro=etiqueta', JSON.stringify(form));
    }
    r = await t.req('/fracionados/etiquetas', { method: 'POST', form: { item_id: String(it.id), copies: '4', made_on: '2026-12-17' } });
    assert.match(r.location, /^\/fracionados\/etiquetas\/\d+$/);
    const l = t.db.prepare('SELECT * FROM fraction_labels').get();
    assert.equal(l.expires_on, '2026-12-20');
    assert.equal(l.made_by, 'Ana');
    r = await t.req(r.location);
    assert.equal(r.status, 200);
    assert.equal((r.text.match(/class="label flabel"/g) || []).length, 4);
    assert.match(r.text, /Validade: <b>20\/12\/2026<\/b>/);
    assert.match(r.text, /Resp\.: Ana/);
    r = await t.req('/fracionados');
    assert.match(r.text, /Etiquetas dos últimos 30 dias/);
    assert.match(r.text, /Moer na hora/);
    r = await t.req(`/fracionados/${it.id}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/fracionados?ok=arquivado');
    r = await t.req('/fracionados/etiquetas', { method: 'POST', form: { item_id: String(it.id), copies: '1' } });
    assert.equal(r.location, '/fracionados?erro=etiqueta', 'tirado da lista não imprime mais');
    assert.ok(did(t, 'fracionado_etiquetas'));
  } finally { await t.close(); }
});

test('checklist: lista sugerida, marcar e desmarcar, o que faltou nos dias anteriores, incluir e tirar item', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/checklist');
    assert.match(r.text, /O checklist ainda está vazio/);
    r = await t.req('/checklist/sugestoes', { method: 'POST', form: {} });
    assert.equal(r.location, '/checklist?ok=sugestoes');
    assert.equal(count(t, 'checklist_items'), 10);
    await t.req('/checklist/sugestoes', { method: 'POST', form: {} });
    assert.equal(count(t, 'checklist_items'), 10, 'a sugestão só entra com o checklist vazio');
    const ab = t.db.prepare("SELECT * FROM checklist_items WHERE moment = 'abertura' ORDER BY id").all();
    r = await t.req('/checklist/marcar', { method: 'POST', form: new URLSearchParams([['moment', 'abertura'], ['item', String(ab[0].id)], ['item', String(ab[1].id)], ['item', '999']]) });
    assert.equal(r.location, '/checklist?ok=marcado');
    assert.equal(count(t, 'checklist_marks'), 2);
    r = await t.req('/checklist');
    assert.match(r.text, /Abertura de hoje: 2 de 5/);
    assert.match(r.text, /Fechamento de hoje: 0 de 5/);
    await t.req('/checklist/marcar', { method: 'POST', form: { moment: 'abertura', item: String(ab[1].id) } });
    assert.equal(count(t, 'checklist_marks'), 1, 'desmarcado sai');
    // Ontem: um item marcado e o resto ficou para trás (os itens contam como cadastrados antes).
    t.db.prepare("UPDATE checklist_items SET created_at = '2026-12-01 12:00:00'").run();
    t.db.prepare("INSERT INTO checklist_marks (item_id, store_id, day, done_by) VALUES (?, ?, '2026-12-17', 'Bia')").run(ab[0].id, store(t));
    r = await t.req('/checklist');
    assert.match(r.text, /Últimos 14 dias/);
    assert.match(r.text, /Faltou: Ligar luzes, balanças e equipamentos/);
    r = await t.req('/checklist/itens', { method: 'POST', form: { moment: 'fechamento', text: 'Conferir o freezer de sorvete' } });
    assert.equal(r.location, '/checklist?ok=item');
    r = await t.req('/checklist/itens', { method: 'POST', form: { moment: 'meio-dia', text: 'X' } });
    assert.equal(r.location, '/checklist?erro=1');
    r = await t.req(`/checklist/itens/${ab[4].id}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/checklist?ok=arquivado');
    r = await t.req('/checklist');
    assert.match(r.text, /Abertura de hoje: 1 de 4/);
    assert.match(r.text, /Fechamento de hoje: 0 de 6/);
    assert.ok(did(t, 'checklist_marcado'));
  } finally { await t.close(); }
});

test('escala: anotar turnos e folga, avisos de horas, imprimir, copiar a semana anterior e apagar', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/escala');
    assert.equal(r.status, 200);
    assert.match(r.text, /Escala da semana · 14\/12 a 20\/12/);
    assert.match(r.text, /Nenhum turno anotado nesta semana/);
    for (const form of [{ person: '', day: '2026-12-15', starts: '7', ends: '15' }, { person: 'Maria', day: '2026-12-15', starts: '7' },
      { person: 'Maria', day: '2026-12-15', starts: '25', ends: '15' }, { person: 'Maria', day: '2026-12-15', starts: '8', ends: '8' }]) {
      r = await t.req('/escala', { method: 'POST', form });
      assert.equal(r.location, '/escala?erro=1&semana=2026-12-14', JSON.stringify(form));
    }
    r = await t.req('/escala', { method: 'POST', form: { person: 'Maria', day: '2026-12-14', starts: '7h', ends: '19:30' } });
    assert.equal(r.location, '/escala?ok=salvo&semana=2026-12-14');
    await t.req('/escala', { method: 'POST', form: { person: 'Maria', day: '2026-12-15', starts: '6:00', ends: '14:00' } });
    await t.req('/escala', { method: 'POST', form: { person: 'Maria', day: '2026-12-20', off: '1' } });
    await t.req('/escala', { method: 'POST', form: { person: 'João', day: '2026-12-18', starts: '14', ends: '22', note: 'Caixa' } });
    const s = t.db.prepare("SELECT * FROM staff_shifts WHERE person = 'Maria' AND day = '2026-12-14'").get();
    assert.deepEqual([s.starts, s.ends], ['07:00', '19:30']);
    r = await t.req('/escala');
    assert.match(r.text, /Maria: 07:00 às 19:30/);
    assert.match(r.text, /Maria: <b>folga<\/b>/);
    assert.match(r.text, /turno de 12,5 horas em segunda/);
    assert.match(r.text, /só 10,5 horas de descanso antes de terça/);
    assert.match(r.text, /20,5 h/);
    r = await t.req('/escala?semana=2026-12-14&imprimir=1');
    assert.match(r.text, /data-print/);
    assert.match(r.text, /Mercadinho São Jorge/);

    r = await t.req('/escala?semana=2026-12-21');
    assert.match(r.text, /Copiar a semana anterior/);
    r = await t.req('/escala/copiar', { method: 'POST', form: { semana: '2026-12-21' } });
    assert.equal(r.location, '/escala?ok=copiado&semana=2026-12-21');
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM staff_shifts WHERE day >= '2026-12-21'").get().c, 4);
    assert.ok(t.db.prepare("SELECT 1 FROM staff_shifts WHERE person = 'Maria' AND day = '2026-12-27' AND off = 1").get());
    await t.req('/escala/copiar', { method: 'POST', form: { semana: '2026-12-21' } });
    assert.equal(count(t, 'staff_shifts'), 8, 'a semana que já tem turnos não recebe cópia');
    r = await t.req(`/escala/${s.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/escala?ok=apagado&semana=2026-12-14');
    assert.equal(count(t, 'staff_shifts'), 7);
  } finally { await t.close(); }
});

test('maquininhas: cadastrar, comparar o custo do mês, quanto cai de uma venda, editar e tirar', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/maquininhas');
    assert.match(r.text, /Nenhuma maquininha cadastrada/);
    for (const form of [{ name: '', debit_pct: '1' }, { name: 'X' }, { name: 'X', debit_pct: '50' }, { name: 'X', debit_pct: '1', monthly: 'abc' },
      { name: 'X', debit_pct: '1', credit_days: 'muitos' }]) {
      r = await t.req('/maquininhas', { method: 'POST', form });
      assert.equal(r.location, '/maquininhas?erro=1', JSON.stringify(form));
    }
    r = await t.req('/maquininhas', { method: 'POST', form: { name: 'Banco', debit_pct: '1', credit_pct: '3', installment_pct: '5', pix_pct: '0', credit_days: '30' } });
    assert.equal(r.location, '/maquininhas?ok=salva');
    await t.req('/maquininhas', { method: 'POST', form: { name: 'Azul', debit_pct: '0,8', credit_pct: '2,5', pix_pct: '0', monthly: '39,90' } });
    r = await t.req('/maquininhas?debit=10.000&credit=5000&installment=&pix=3000');
    assert.match(r.text, /A mais barata: Azul/);
    assert.match(r.text, /R\$\s244,90/);
    assert.match(r.text, /\+R\$\s5,10 por mês/);
    r = await t.req('/maquininhas?debit=1&installment=1000');
    assert.match(r.text, /não aceita um dos tipos usados/);
    r = await t.req('/maquininhas?debit=abc');
    assert.match(r.text, /Escreva os valores do mês em reais/);
    r = await t.req('/maquininhas?venda=100');
    assert.match(r.text, /Uma venda de R\$\s100,00/);
    assert.match(r.text, /R\$\s97,50/);
    const azul = t.db.prepare("SELECT * FROM card_machines WHERE name = 'Azul'").get();
    r = await t.req('/maquininhas', { method: 'POST', form: { id: String(azul.id), name: 'Azul', debit_pct: '0,7', credit_pct: '2,5' } });
    assert.equal(r.location, '/maquininhas?ok=salva');
    assert.equal(t.db.prepare('SELECT debit_pct FROM card_machines WHERE id = ?').get(azul.id).debit_pct, 0.7);
    assert.equal(count(t, 'card_machines'), 2);
    assert.equal((await t.req('/maquininhas', { method: 'POST', form: { id: '999', name: 'X', debit_pct: '1' } })).status, 404);
    r = await t.req(`/maquininhas/${azul.id}/arquivar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/maquininhas?ok=arquivada');
    r = await t.req('/maquininhas');
    assert.doesNotMatch(r.text, />Azul</);
  } finally { await t.close(); }
});

test('consumo interno: anotar com o último custo, sem produto da lista, o resumo do mês e apagar', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const det = addProduct(t, 'Detergente', 'caixa');
    t.db.prepare('UPDATE products SET pack_qty = 24 WHERE id = ?').run(det.id);
    history(t, { name: 'Detergente', unit: 'caixa', qty: 1, price: 4800, at: '2026-12-01 10:00:00' });
    let r = await t.req('/consumo-interno');
    assert.match(r.text, /dezembro de 2026: R\$\s0,00/);
    for (const form of [{ name: 'X', qty: '0' }, { qty: '1' }, { name: 'X', qty: '1', unit_price: 'abc' }, { name: 'X', qty: '1', used_on: '2026-12-19' },
      { name: 'X', qty: '1', used_on: '2026-10-31' }]) {
      r = await t.req('/consumo-interno', { method: 'POST', form });
      assert.equal(r.location, '/consumo-interno?erro=1', JSON.stringify(form));
    }
    r = await t.req('/consumo-interno', { method: 'POST', form: { product_id: String(det.id), qty: '3', reason: 'limpeza' } });
    assert.equal(r.location, '/consumo-interno?ok=salvo&mes=2026-12');
    const u = t.db.prepare('SELECT * FROM internal_uses').get();
    assert.equal(u.unit, 'unidade', 'caixa com 24 sai por unidade');
    assert.equal(u.unit_cents, 200, 'último custo por unidade');
    await t.req('/consumo-interno', { method: 'POST', form: { name: 'Café', unit: 'pacote', qty: '2', unit_price: '18,00', reason: 'copa' } });
    await t.req('/consumo-interno', { method: 'POST', form: { name: 'Sacola', qty: '100', reason: 'embalagem' } });
    await t.req('/consumo-interno', { method: 'POST', form: { name: 'Café', unit: 'pacote', qty: '1', unit_price: '30', reason: 'copa', used_on: '2026-11-20' } });
    r = await t.req('/consumo-interno');
    assert.match(r.text, /dezembro de 2026: R\$\s42,00/);
    assert.match(r.text, /1 sem valor/);
    assert.match(r.text, /No mês anterior foram R\$\s30,00 \(\+40%\)/);
    assert.match(r.text, /Café e lanche da equipe/);
    r = await t.req('/consumo-interno?mes=2026-11');
    assert.match(r.text, /novembro de 2026: R\$\s30,00/);
    r = await t.req(`/consumo-interno/${u.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/consumo-interno?ok=apagado&mes=2026-12');
    assert.equal(count(t, 'internal_uses'), 3);
  } finally { await t.close(); }
});

test('empréstimos: anotar, taxa ao mês, vencidas no Hoje, pagar e desfazer, lançar em Contas a pagar e apagar', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/emprestimos');
    assert.equal(r.status, 200);
    for (const form of [{ lender: '', principal: '1000', installment: '100', installments: '12', first_due: '2027-01-10' },
      { lender: 'X', principal: '1000', installment: '50', installments: '12', first_due: '2027-01-10' },
      { lender: 'X', principal: '1000', installment: '100', installments: '0', first_due: '2027-01-10' },
      { lender: 'X', principal: '1000', installment: '100', installments: '12', first_due: 'amanhã' },
      { lender: 'X', principal: '1000', installment: '100', installments: '12', first_due: '2027-01-10', paid_count: '13' }]) {
      r = await t.req('/emprestimos', { method: 'POST', form });
      assert.equal(r.location, '/emprestimos?erro=1', JSON.stringify(form));
    }
    r = await t.req('/emprestimos', { method: 'POST', form: { lender: 'Banco do Povo', kind: 'capital', principal: '10.000,00', installment: '945,60', installments: '12',
      first_due: '2026-10-10', paid_count: '1' } });
    assert.equal(r.location, '/emprestimos?ok=salvo');
    r = await t.req('/emprestimos');
    assert.match(r.text, /Falta pagar: R\$\s10\.401,60/);
    assert.match(r.text, /2% ao mês, 26,83% ao ano/);
    assert.match(r.text, /2 vencidas/);
    r = await t.req('/hoje');
    assert.match(r.text, /Parcelas de empréstimo vencidas sem marcar como pagas/);
    const l = t.db.prepare('SELECT * FROM loans').get();
    r = await t.req(`/emprestimos/${l.id}/pagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/emprestimos?ok=paga');
    await t.req(`/emprestimos/${l.id}/pagar`, { method: 'POST', form: {} });
    r = await t.req(`/emprestimos/${l.id}/pagar`, { method: 'POST', form: { desfazer: '1' } });
    assert.equal(r.location, '/emprestimos?ok=desfeito');
    assert.equal(t.db.prepare('SELECT paid_count FROM loans').get().paid_count, 2);
    r = await t.req(`/emprestimos/${l.id}/lancar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/emprestimos?ok=lancado');
    const pays = t.db.prepare('SELECT * FROM payables ORDER BY due_on').all();
    assert.equal(pays.length, 10);
    assert.equal(pays[0].due_on, '2026-12-10');
    assert.equal(pays[0].amount_cents, 94560);
    assert.equal(pays[0].supplier_name, 'Banco do Povo');
    assert.equal(pays[0].description, 'Capital de giro: parcela 3 de 12');
    assert.equal(pays[9].due_on, '2027-09-10');
    r = await t.req('/emprestimos');
    assert.match(r.text, /Quitados/);
    await t.req(`/emprestimos/${l.id}/lancar`, { method: 'POST', form: {} });
    assert.equal(count(t, 'payables'), 10, 'lançar de novo não repete');
    r = await t.req(`/emprestimos/${l.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/emprestimos?ok=apagado');
    assert.equal(count(t, 'loans'), 0);
    assert.equal(count(t, 'payables'), 10, 'as contas lançadas ficam');
  } finally { await t.close(); }
});

test('meta de vendas: salvar, quanto falta por dia, meses anteriores, tirar e os limites', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/meta-vendas');
    assert.match(r.text, /Meta de vendas · dezembro de 2026/);
    assert.match(r.text, /Sem vendas anotadas neste mês/);
    sale(t, '2026-12-01', 400000);
    sale(t, '2026-12-17', 500000);
    sale(t, '2026-11-10', 3000000);
    r = await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', goal: '0' } });
    assert.equal(r.location, '/meta-vendas?erro=1&mes=2026-12');
    r = await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', goal: '100.000,00' } });
    assert.equal(r.location, '/meta-vendas?ok=salva&mes=2026-12');
    await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-11', goal: '25.000' } });
    await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', goal: '100.000' } });
    assert.equal(count(t, 'sales_goals'), 2, 'salvar de novo troca a do mês');
    r = await t.req('/meta-vendas');
    assert.match(r.text, /R\$\s9\.000,00 de R\$\s100\.000,00 \(9%\)/);
    assert.match(r.text, /R\$\s6\.500,00<\/b><span>por dia nos 14 dias que sobram/);
    assert.match(r.text, /Meses anteriores/);
    assert.match(r.text, /120%/);
    r = await t.req('/meta-vendas?mes=2026-11');
    assert.match(r.text, /Meta batida/);
    r = await t.req('/meta-vendas', { method: 'POST', form: { month: '2030-01', goal: '10' } });
    assert.equal(r.location, '/meta-vendas', 'mês longe demais não entra');
    r = await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', tirar: '1' } });
    assert.equal(r.location, '/meta-vendas?ok=tirada&mes=2026-12');
    assert.equal(count(t, 'sales_goals'), 1);
  } finally { await t.close(); }
});

test('retiradas do dono: anotar, teto do mês, comparar com as vendas, apagar e os limites', async () => {
  const t = await start();
  try {
    await signup(t.req);
    sale(t, '2026-12-10', 2000000);
    for (const form of [{ amount: '0' }, { amount: '100', drawn_on: '2026-12-19' }, { amount: '100', drawn_on: '2025-01-01' }]) {
      const r = await t.req('/retiradas', { method: 'POST', form });
      assert.equal(r.location, '/retiradas?erro=1', JSON.stringify(form));
    }
    let r = await t.req('/retiradas', { method: 'POST', form: { kind: 'prolabore', amount: '3.000', drawn_on: '2026-12-05' } });
    assert.equal(r.location, '/retiradas?ok=salva');
    await t.req('/retiradas', { method: 'POST', form: { kind: 'pessoal', amount: '1.500', note: 'Escola' } });
    await t.req('/retiradas', { method: 'POST', form: { amount: '2.000', drawn_on: '2026-11-05' } });
    r = await t.req('/retiradas/teto', { method: 'POST', form: { limit: 'abc' } });
    assert.equal(r.location, '/retiradas?erro=teto');
    r = await t.req('/retiradas/teto', { method: 'POST', form: { limit: '4.000' } });
    assert.equal(r.location, '/retiradas?ok=teto');
    r = await t.req('/retiradas');
    assert.match(r.text, /dezembro de 2026: R\$\s4\.500,00 de R\$\s4\.000,00/);
    assert.match(r.text, /Passou R\$\s500,00 do teto combinado/);
    assert.match(r.text, /as retiradas são 22,5% disso/);
    assert.match(r.text, /Conta pessoal paga pela loja/);
    r = await t.req('/retiradas/teto', { method: 'POST', form: { limit: '' } });
    assert.equal(r.location, '/retiradas?ok=sem_teto');
    assert.equal(count(t, 'owner_draw_limits'), 0);
    const d = t.db.prepare("SELECT id FROM owner_draws WHERE kind = 'pessoal'").get();
    r = await t.req(`/retiradas/${d.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/retiradas?ok=apagada');
    assert.equal(count(t, 'owner_draws'), 2);
  } finally { await t.close(); }
});

test('rateio: com uma loja só explica; com três divide pelas porcentagens, pelas vendas ou igual e lança uma conta por loja', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/rateio');
    assert.match(r.text, /serve para quem tem mais de uma loja/);
    r = await t.req('/rateio', { method: 'POST', form: { description: 'X', amount: '10', method: 'igual' } });
    assert.equal(r.location, '/rateio');
    assert.equal(count(t, 'shared_expenses'), 0);
    await t.req('/lojas', { method: 'POST', form: { name: 'Filial Bairro' } });
    await t.req('/lojas', { method: 'POST', form: { name: 'Filial Praia' } });
    const [a, bb, c] = t.db.prepare('SELECT id FROM stores ORDER BY id').all().map((x) => x.id);
    r = await t.req('/rateio');
    assert.match(r.text, /Porcentagens combinadas/);
    assert.match(r.text, /Pelas porcentagens combinadas \(sem dados\)/);
    r = await t.req('/rateio/porcentagens', { method: 'POST', form: { [`pct_${a}`]: '50', [`pct_${bb}`]: '30', [`pct_${c}`]: '10' } });
    assert.equal(r.location, '/rateio?erro=pct', 'não soma 100');
    r = await t.req('/rateio/porcentagens', { method: 'POST', form: { [`pct_${a}`]: '50', [`pct_${bb}`]: '30', [`pct_${c}`]: '20' } });
    assert.equal(r.location, '/rateio?ok=porcentagens');
    r = await t.req('/rateio', { method: 'POST', form: { description: 'Contador', amount: '999,99', method: 'percentual' } });
    assert.equal(r.location, '/rateio?ok=salvo');
    let e = t.db.prepare('SELECT * FROM shared_expenses').get();
    assert.deepEqual(JSON.parse(e.shares).map((p) => p.cents), [49999, 30000, 20000]);
    r = await t.req('/rateio', { method: 'POST', form: { description: 'Aluguel do depósito', amount: '1.000', method: 'vendas' } });
    assert.equal(r.location, '/rateio?erro=1', 'sem vendas do mês anterior');
    sale(t, '2026-11-10', 300000, a);
    sale(t, '2026-11-11', 100000, bb);
    r = await t.req('/rateio', { method: 'POST', form: { description: 'Aluguel do depósito', amount: '1.000', method: 'vendas', launch: '1', due_on: '2026-12-01' } });
    assert.equal(r.location, '/rateio?erro=venc');
    r = await t.req('/rateio', { method: 'POST', form: { description: 'Aluguel do depósito', amount: '1.000', method: 'vendas', launch: '1', due_on: '2026-12-28' } });
    assert.equal(r.location, '/rateio?ok=lancado');
    const pays = t.db.prepare('SELECT store_id, amount_cents, description, due_on FROM payables ORDER BY store_id').all();
    assert.deepEqual(pays.map((p) => [p.store_id, p.amount_cents]), [[a, 75000], [bb, 25000]], 'a loja com zero não ganha conta');
    assert.equal(pays[0].description, 'Rateio: Aluguel do depósito');
    await t.req('/rateio', { method: 'POST', form: { description: 'Sistema', amount: '100', method: 'igual' } });
    r = await t.req('/rateio');
    assert.match(r.text, /Rateios dos últimos 6 meses/);
    assert.match(r.text, /lançada em Contas a pagar/);
    assert.match(r.text, /R\$\s1\.283,33/, 'o total do mês da primeira loja');
    e = t.db.prepare("SELECT id FROM shared_expenses WHERE description = 'Aluguel do depósito'").get();
    r = await t.req(`/rateio/${e.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/rateio?ok=apagado');
    assert.equal(count(t, 'shared_expenses'), 2);
    assert.equal(count(t, 'payables'), 2, 'as contas lançadas ficam');
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/temperaturas/equipamentos', { method: 'POST', form: { name: 'Geladeira secreta' } });
    const unit = t.db.prepare('SELECT id FROM cold_units').get().id;
    await t.req(`/temperaturas/equipamentos/${unit}/leitura`, { method: 'POST', form: { temp: '3', period: 'manha', action: 'Ação secreta' } });
    await t.req('/fracionados', { method: 'POST', form: { name: 'Fracionado secreto', shelf_days: '2' } });
    const item = t.db.prepare('SELECT id FROM fraction_items').get().id;
    await t.req('/fracionados/etiquetas', { method: 'POST', form: { item_id: String(item), copies: '1' } });
    await t.req('/checklist/itens', { method: 'POST', form: { moment: 'abertura', text: 'Item secreto' } });
    await t.req('/escala', { method: 'POST', form: { person: 'Pessoa secreta', day: '2026-12-18', starts: '8', ends: '16' } });
    await t.req('/maquininhas', { method: 'POST', form: { name: 'Maquininha secreta', debit_pct: '1' } });
    await t.req('/consumo-interno', { method: 'POST', form: { name: 'Consumo secreto', qty: '1', unit_price: '777,77' } });
    await t.req('/emprestimos', { method: 'POST', form: { lender: 'Banco secreto', principal: '777,77', installment: '100', installments: '12', first_due: '2027-01-10' } });
    await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', goal: '777,77' } });
    await t.req('/retiradas', { method: 'POST', form: { amount: '777,77', note: 'Nota secreta' } });
    const id = (table) => t.db.prepare(`SELECT id FROM ${table}`).get().id;
    const [label, check, shift, machine, use, loan, draw] = ['fraction_labels', 'checklist_items', 'staff_shifts', 'card_machines', 'internal_uses', 'loans', 'owner_draws'].map(id);

    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    for (const p0 of ['/temperaturas', '/temperaturas/planilha', '/fracionados', '/checklist', '/escala', '/maquininhas', '/maquininhas?debit=100', '/consumo-interno',
      '/emprestimos', '/meta-vendas', '/retiradas', '/rateio', '/hoje']) {
      const r = await other(p0);
      assert.equal(r.status, 200, p0);
      assert.doesNotMatch(r.text, /secret|777,77/i, p0);
    }
    assert.equal((await other(`/fracionados/etiquetas/${label}`)).status, 404);
    for (const [p0, form] of [[`/temperaturas/equipamentos/${unit}/leitura`, { temp: '9', period: 'tarde' }], [`/temperaturas/equipamentos/${unit}/faixa`, { max_temp: '20' }],
      [`/temperaturas/equipamentos/${unit}/retirar`, {}], [`/fracionados/${item}/arquivar`, {}], [`/checklist/itens/${check}/arquivar`, {}], [`/escala/${shift}/apagar`, {}],
      [`/maquininhas/${machine}/arquivar`, {}], ['/maquininhas', { id: String(machine), name: 'X', debit_pct: '9' }], [`/consumo-interno/${use}/apagar`, {}],
      [`/emprestimos/${loan}/pagar`, {}], [`/emprestimos/${loan}/lancar`, {}], [`/emprestimos/${loan}/apagar`, {}], [`/retiradas/${draw}/apagar`, {}]]) {
      assert.equal((await other(p0, { method: 'POST', form })).status, 404, p0);
    }
    let r = await other('/fracionados/etiquetas', { method: 'POST', form: { item_id: String(item), copies: '1' } });
    assert.equal(r.location, '/fracionados?erro=etiqueta');
    await other('/checklist/marcar', { method: 'POST', form: { moment: 'abertura', item: String(check) } });
    assert.equal(count(t, 'checklist_marks'), 0);
    for (const table of ['cold_units', 'cold_readings', 'fraction_items', 'fraction_labels', 'checklist_items', 'staff_shifts', 'card_machines', 'internal_uses', 'loans',
      'sales_goals', 'owner_draws']) assert.equal(count(t, table), 1, table);
    assert.equal(t.db.prepare('SELECT paid_count FROM loans').get().paid_count, 0);
    assert.equal(count(t, 'payables'), 0);
  } finally { await t.close(); }
});

test('quem só lê vê as telas e não muda nada; empréstimos, retiradas e rateio são de quem aprova', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/temperaturas/equipamentos', { method: 'POST', form: { name: 'Geladeira' } });
    const unit = t.db.prepare('SELECT id FROM cold_units').get().id;
    await t.req('/fracionados', { method: 'POST', form: { name: 'Presunto', shelf_days: '3' } });
    const item = t.db.prepare('SELECT id FROM fraction_items').get().id;
    await t.req('/equipe/convites', { method: 'POST', form: { name: 'Bia', email: 'bia@x.com', role: 'leitura', store_id: '' } });
    const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('bia@x.com').token;
    const b = t.browser();
    let r = await b(`/convite/${token}`, { method: 'POST', form: { name: 'Bia', password: 'senha-da-pessoa' } });
    assert.equal(r.location, '/cotacoes');
    for (const p0 of ['/temperaturas', '/temperaturas/planilha', '/fracionados', '/checklist', '/escala', '/maquininhas', '/consumo-interno', '/meta-vendas']) {
      r = await b(p0);
      assert.equal(r.status, 200, p0);
    }
    for (const p0 of ['/emprestimos', '/retiradas', '/rateio']) assert.equal((await b(p0)).status, 403, p0);
    r = await b('/conta');
    assert.doesNotMatch(r.text, /href="\/retiradas"/);
    for (const [p0, form] of [['/temperaturas/equipamentos', { name: 'X' }], [`/temperaturas/equipamentos/${unit}/leitura`, { temp: '3', period: 'manha' }],
      ['/fracionados', { name: 'X', shelf_days: '1' }], ['/fracionados/etiquetas', { item_id: String(item), copies: '1' }], ['/checklist/sugestoes', {}],
      ['/checklist/marcar', { moment: 'abertura' }], ['/escala', { person: 'X', day: '2026-12-18', off: '1' }], ['/maquininhas', { name: 'X', debit_pct: '1' }],
      ['/consumo-interno', { name: 'X', qty: '1' }], ['/emprestimos', { lender: 'X' }], ['/meta-vendas', { month: '2026-12', goal: '10' }], ['/retiradas', { amount: '10' }],
      ['/rateio', { description: 'X', amount: '10', method: 'igual' }]]) {
      r = await b(p0, { method: 'POST', form });
      assert.equal(r.status, 403, p0);
    }
    for (const table of ['cold_readings', 'fraction_labels', 'checklist_items', 'staff_shifts', 'card_machines', 'internal_uses', 'loans', 'sales_goals', 'owner_draws',
      'shared_expenses']) assert.equal(count(t, table), 0, table);
    assert.equal(count(t, 'cold_units'), 1);
    assert.equal(count(t, 'fraction_items'), 1);
  } finally { await t.close(); }
});

test('a conta mostra os links da décima sexta rodada e exportar os dados traz o que é dela', async () => {
  const t = await start();
  try {
    await signup(t.req);
    let r = await t.req('/conta');
    for (const href of ['/temperaturas', '/fracionados', '/checklist', '/escala', '/maquininhas', '/consumo-interno', '/meta-vendas', '/emprestimos', '/retiradas', '/rateio']) {
      assert.match(r.text, new RegExp(`href="${href.replace(/\//g, '\\/')}"`), href);
    }
    await t.req('/temperaturas/equipamentos', { method: 'POST', form: { name: 'Geladeira' } });
    const unit = t.db.prepare('SELECT id FROM cold_units').get().id;
    await t.req(`/temperaturas/equipamentos/${unit}/leitura`, { method: 'POST', form: { temp: '3,5', period: 'manha' } });
    await t.req('/fracionados', { method: 'POST', form: { name: 'Presunto', shelf_days: '3' } });
    const item = t.db.prepare('SELECT id FROM fraction_items').get().id;
    await t.req('/fracionados/etiquetas', { method: 'POST', form: { item_id: String(item), copies: '2' } });
    await t.req('/checklist/itens', { method: 'POST', form: { moment: 'fechamento', text: 'Alarme' } });
    await t.req('/escala', { method: 'POST', form: { person: 'Maria', day: '2026-12-18', starts: '8', ends: '16' } });
    await t.req('/maquininhas', { method: 'POST', form: { name: 'Banco', debit_pct: '1,5' } });
    await t.req('/consumo-interno', { method: 'POST', form: { name: 'Café', qty: '2', unit_price: '18' } });
    await t.req('/emprestimos', { method: 'POST', form: { lender: 'Banco', principal: '1000', installment: '100', installments: '12', first_due: '2027-01-10' } });
    await t.req('/meta-vendas', { method: 'POST', form: { month: '2026-12', goal: '50.000' } });
    await t.req('/retiradas', { method: 'POST', form: { kind: 'prolabore', amount: '3000' } });
    await t.req('/lojas', { method: 'POST', form: { name: 'Filial' } });
    await t.req('/rateio', { method: 'POST', form: { description: 'Contador', amount: '100', method: 'igual' } });
    const data = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(data.temperaturas[0].temp, 3.5);
    assert.equal(data.fracionados[0].shelf_days, 3);
    assert.equal(data.etiquetas_de_fracionados[0].copies, 2);
    assert.equal(data.checklist[0].text, 'Alarme');
    assert.equal(data.escala[0].starts, '08:00');
    assert.equal(data.maquininhas[0].debit_pct, 1.5);
    assert.equal(data.consumo_interno[0].unit_cents, 1800);
    assert.equal(data.emprestimos[0].installments, 12);
    assert.equal(data.metas_de_vendas[0].goal_cents, 5000000);
    assert.equal(data.retiradas_do_dono[0].kind, 'prolabore');
    assert.equal(data.rateios[0].method, 'igual');
  } finally { await t.close(); }
});

const buildAt = (file, version) => {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  for (let v = 0; v < version; v++) {
    const m = MIGRATIONS[v];
    if (typeof m === 'function') m(db); else db.exec(m);
    db.pragma(`user_version = ${v + 1}`);
  }
  return db;
};

test('migração 22: um banco da versão 21 passa para a 22 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig22-'));
  const file = path.join(dir, 'v21.db');
  try {
    const old = buildAt(file, 21);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO suppliers (user_id, name, phone) VALUES (?, 'Santa Rita', '11999998888')").run(acc);
    old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990)").run(acc);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, '2026-12-17', 150000)").run(acc, st);
    old.prepare("INSERT INTO cash_closings (account_id, store_id, day, counted_cents) VALUES (?, ?, '2026-12-17', 5000)").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 22);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
      assert.deepEqual(Object.keys(after[0] || {}), Object.keys(rows[0] || {}), `${name}: nenhuma coluna nova`);
    }
    for (const n of ['cold_units', 'cold_readings', 'fraction_items', 'fraction_labels', 'checklist_items', 'checklist_marks', 'staff_shifts', 'card_machines',
      'internal_uses', 'loans', 'sales_goals', 'owner_draws', 'owner_draw_limits', 'split_shares', 'shared_expenses']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (21) funciona nas telas da décima sexta rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig22b-'));
  const file = path.join(dir, 'v21.db');
  try {
    buildAt(file, 21).close();
    const { createApp } = require('../src/app');
    const db = openDb(file);
    const app = createApp(db, { plansEnabled: false, now: clockAt(NOW) });
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      let cookie = '';
      const go = async (p, form) => {
        const res = await fetch(base + p, {
          method: form ? 'POST' : 'GET', redirect: 'manual',
          headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
          body: form ? new URLSearchParams(form).toString() : undefined,
        });
        const set = res.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        return { status: res.status, location: res.headers.get('location'), text: await res.text() };
      };
      await go('/cadastro', { name: 'Ana', shop_name: 'Mercadinho', email: 'ana@x.com', password: 'senha-forte-1' });
      await go('/cotacoes');
      let r = await go('/temperaturas/equipamentos', { name: 'Geladeira' });
      assert.equal(r.location, '/temperaturas?ok=equipamento');
      r = await go('/fracionados', { name: 'Presunto', shelf_days: '3' });
      assert.equal(r.location, '/fracionados?ok=item');
      const item = db.prepare('SELECT id FROM fraction_items').get().id;
      r = await go('/fracionados/etiquetas', { item_id: String(item), copies: '2' });
      const labelPath = r.location;
      r = await go('/emprestimos', { lender: 'Banco', principal: '1000', installment: '100', installments: '12', first_due: '2027-01-10' });
      assert.equal(r.location, '/emprestimos?ok=salvo');
      for (const p of ['/temperaturas', '/temperaturas/planilha', '/temperaturas/planilha?imprimir=1', '/fracionados', labelPath, '/checklist', '/escala', '/escala?imprimir=1',
        '/maquininhas', '/consumo-interno', '/emprestimos', '/meta-vendas', '/retiradas', '/rateio', '/hoje', '/conta', '/produtos', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
