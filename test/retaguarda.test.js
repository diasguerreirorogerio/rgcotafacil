'use strict';
// Décima terceira rodada, pelo servidor de verdade: compra pela produção, equipamentos da loja, ponto de equilíbrio, calculadora
// de preço, amostras, procura sem estoque, compras por loja, perdas por fornecedor, reajuste por fornecedor e substitutos.
// No fim, a migração 19 num banco da versão anterior (18) e as telas novas num banco que veio da versão do servidor (18).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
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
const supplierId = (t, name) => t.db.prepare('SELECT id FROM suppliers WHERE name = ?').get(name).id;
const product = (t, name) => t.db.prepare('SELECT * FROM products WHERE name = ?').get(name);
const addProduct = (t, name, unit = 'pacote', extra = {}) => {
  t.db.prepare('INSERT INTO products (account_id, name, unit, item_key, qty) VALUES (?, ?, ?, ?, 1)').run(owner(t), name, unit, itemKey(name, unit));
  const cols = Object.keys(extra);
  if (cols.length) t.db.prepare(`UPDATE products SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE name = ?`).run(...cols.map((c) => extra[c]), name);
  return product(t, name);
};
const history = (t, { name, unit = 'pacote', qty, price, at, supplier = 'Santa Rita', storeId = null }) => {
  t.db.prepare(`INSERT INTO price_history (account_id, store_id, quote_id, quote_title, item_key, item_name, unit, qty, supplier_id, supplier_name, price_cents, bought, recorded_at)
    VALUES (?, ?, NULL, 'Compra', ?, ?, ?, ?, NULL, ?, ?, 1, ?)`).run(owner(t), storeId || store(t), itemKey(name, unit), name, unit, qty, supplier, price, at);
};
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);

test('compra pela produção: soma as fichas, tira o estoque e cria a cotação com os marcados', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/producao');
    assert.equal(r.status, 200);
    assert.match(r.text, /Ainda não há fichas técnicas/);
    const farinha = addProduct(t, 'Farinha', 'saco', { content_qty: 5, content_unit: 'kg', stock_qty: 1 });
    const queijo = addProduct(t, 'Queijo', 'kg', { stock_qty: 0.5 });
    const ovo = addProduct(t, 'Ovo', 'dúzia');
    const fermento = addProduct(t, 'Fermento', 'pacote');
    r = await t.req('/fichas', { method: 'POST', form: { name: 'Pão de queijo', yield_qty: '50', yield_unit: 'unidade' } });
    const pao = Number(r.location.split('/').pop());
    r = await t.req('/fichas', { method: 'POST', form: { name: 'Bolo', yield_qty: '1', yield_unit: 'bolo' } });
    const bolo = Number(r.location.split('/').pop());
    for (const [rid, pid, qty, qtyUnit] of [[pao, farinha.id, '1', 'kg'], [pao, queijo.id, '0,6', ''], [pao, fermento.id, '10', 'g'], [bolo, farinha.id, '500', 'g'], [bolo, ovo.id, '0,5', '']]) {
      await t.req(`/fichas/${rid}/itens`, { method: 'POST', form: { product_id: String(pid), qty, qty_unit: qtyUnit } });
    }
    r = await t.req('/producao?calc=1&estoque=1');
    assert.match(r.text, /Escreva quanto vai produzir/);
    r = await t.req(`/producao?calc=1&estoque=1&make_${pao}=200&make_${bolo}=3`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Fermento \(Pão de queijo\)/, 'unidade que não combina fica fora da conta');
    assert.match(r.text, /name="qty_\d+" inputmode="decimal" maxlength="10" value="1"/);
    assert.match(r.text, new RegExp(`name="qty_${queijo.id}"[^>]*value="1,9"`));
    assert.match(r.text, new RegExp(`name="qty_${ovo.id}"[^>]*value="2"`));
    r = await t.req(`/producao?calc=1&make_${pao}=200&make_${bolo}=3`);
    assert.match(r.text, new RegExp(`name="qty_${farinha.id}"[^>]*value="2"`), 'sem tirar o estoque');

    r = await t.req('/producao/cotacao', { method: 'POST', form: { sel: [] } });
    assert.equal(r.location, '/producao?erro=nada');
    r = await t.req('/producao/cotacao', { method: 'POST', form: [['sel', String(farinha.id)], ['sel', String(ovo.id)], [`qty_${farinha.id}`, '1'], [`qty_${ovo.id}`, '2'], ['title', '']] });
    assert.match(r.location, /^\/cotacoes\/\d+$/);
    const qid = Number(r.location.split('/').pop());
    const q = t.db.prepare('SELECT * FROM quotes WHERE id = ?').get(qid);
    assert.equal(q.title, 'Produção 18/12');
    const items = t.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ? ORDER BY name').all(qid).map((x) => ({ ...x }));
    assert.deepEqual(items, [{ name: 'Farinha', qty: 1, unit: 'saco' }, { name: 'Ovo', qty: 2, unit: 'dúzia' }]);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(qid).c, 0, 'nenhum fornecedor chamado');
    assert.ok(did(t, 'cotacao_producao'));
    r = await t.req('/fichas');
    assert.match(r.text, /href="\/producao"/);
  } finally { await t.close(); }
});

test('equipamentos: anotar, manutenção, garantia e atraso no Hoje, fora de uso e quem apaga', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/equipamentos', { method: 'POST', form: { name: '', bought_on: '2026-01-01' } });
    assert.equal(r.location, '/equipamentos?erro=1');
    r = await t.req('/equipamentos', { method: 'POST', form: { name: 'Forno', bought_on: '2026-12-25' } });
    assert.equal(r.location, '/equipamentos?erro=1', 'comprado no futuro');
    r = await t.req('/equipamentos', { method: 'POST', form: { name: 'Forno', bought_on: '2026-06-01', warranty_until: '2026-05-01' } });
    assert.equal(r.location, '/equipamentos?erro=1', 'garantia antes da compra');
    r = await t.req('/equipamentos', { method: 'POST', form: { name: 'Forno', service_every_days: '0' } });
    assert.equal(r.location, '/equipamentos?erro=1');
    r = await t.req('/equipamentos', {
      method: 'POST',
      form: { name: 'Freezer horizontal', brand: 'Metalfrio', serial: 'AB-12', bought_on: '2026-01-10', cost: '3.000,00', seller: 'Loja do Frio', warranty_until: '2027-01-10', service_every_days: '90' },
    });
    assert.match(r.location, /^\/equipamentos\/\d+\?ok=salvo$/);
    const aid = t.db.prepare('SELECT id FROM store_assets').get().id;
    const a = t.db.prepare('SELECT * FROM store_assets').get();
    assert.equal(a.cost_cents, 300000);
    assert.equal(a.store_id, store(t));
    assert.ok(did(t, 'equipamento_anotado'));
    r = await t.req(`/equipamentos/${aid}`);
    assert.match(r.text, /<h1>Freezer horizontal<\/h1>/);
    assert.match(r.text, /manutenção atrasada/, 'nunca teve manutenção: 10/01 + 90 dias já passou');
    assert.match(r.text, /garantia acabando/);
    r = await t.req('/hoje');
    assert.match(r.text, /Equipamentos com manutenção atrasada ou nos próximos 7 dias/);
    assert.match(r.text, /Garantias de equipamentos acabando em 30 dias/);

    r = await t.req(`/equipamentos/${aid}/manutencao`, { method: 'POST', form: { done_on: '2026-12-20', kind: 'preventiva' } });
    assert.equal(r.location, `/equipamentos/${aid}?erro=servico#manutencao`);
    r = await t.req(`/equipamentos/${aid}/manutencao`, { method: 'POST', form: { done_on: '2026-12-10', kind: 'preventiva', cost: '150,00', provider: 'Refrigeração Zé' } });
    assert.equal(r.location, `/equipamentos/${aid}?ok=servico`);
    r = await t.req(`/equipamentos/${aid}/manutencao`, { method: 'POST', form: { done_on: '2026-12-15', kind: 'conserto', cost: '1.400,00' } });
    assert.ok(did(t, 'equipamento_manutencao'));
    r = await t.req(`/equipamentos/${aid}`);
    assert.match(r.text, /10\/03\/2027/, 'próxima conta da preventiva, não do conserto');
    assert.match(r.text, /manutenção em dia/);
    assert.match(r.text, /R\$\s1\.550,00/);
    assert.match(r.text, /Pode valer a pena trocar/, 'conserto passou da metade do valor');
    r = await t.req('/equipamentos');
    assert.match(r.text, /Gastou R\$\s1\.550,00 com manutenção e conserto nos últimos 12 meses \(1 conserto\)/);

    r = await t.req(`/equipamentos/${aid}`, { method: 'POST', form: { name: 'Freezer de sorvete', bought_on: '2026-01-10', warranty_until: '2027-01-10', service_every_days: '60' } });
    assert.equal(r.location, `/equipamentos/${aid}?ok=editado`);
    assert.equal(t.db.prepare('SELECT name, service_every_days, cost_cents FROM store_assets').get().name, 'Freezer de sorvete');

    const sid = t.db.prepare('SELECT id FROM asset_services ORDER BY id DESC').get().id;
    r = await t.req(`/equipamentos/${aid}/manutencao/${sid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/equipamentos/${aid}?ok=servico_apagado`);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM asset_services').get().c, 1);

    r = await t.req(`/equipamentos/${aid}/baixa`, { method: 'POST', form: {} });
    assert.equal(r.location, `/equipamentos/${aid}?ok=baixa`);
    assert.equal(t.db.prepare('SELECT retired_on FROM store_assets').get().retired_on, '2026-12-18');
    r = await t.req('/equipamentos');
    assert.match(r.text, /Fora de uso \(1\)/);
    r = await t.req(`/equipamentos/${aid}/baixa`, { method: 'POST', form: { volta: '1' } });
    assert.equal(t.db.prepare('SELECT retired_on FROM store_assets').get().retired_on, null);

    r = await t.req(`/equipamentos/${aid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/equipamentos?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM asset_services').get().c, 0, 'manutenções vão junto');
    r = await t.req('/comodato');
    assert.match(r.text, /href="\/equipamentos"/);
  } finally { await t.close(); }
});

test('ponto de equilíbrio: contas fixas, outros custos, margem dos preços e vendas do mês', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/ponto-equilibrio');
    assert.equal(r.status, 200);
    assert.match(r.text, /falta a margem/);
    t.db.prepare(`INSERT INTO fixed_bills (account_id, store_id, supplier_name, description, amount_cents, day, start_month, active)
      VALUES (?, ?, 'Imobiliária', 'Aluguel', 400000, 5, '2026-01', 1)`).run(owner(t), store(t));
    t.db.prepare(`INSERT INTO fixed_bills (account_id, store_id, supplier_name, description, amount_cents, day, start_month, active)
      VALUES (?, ?, 'Antiga', 'Desligada', 99999, 5, '2026-01', 0)`).run(owner(t), store(t));
    addProduct(t, 'Café', 'pacote', { sale_cents: 2000 });
    history(t, { name: 'Café', qty: 10, price: 1400, at: '2026-12-01 10:00:00' });
    addProduct(t, 'Açúcar', 'pacote', { sale_cents: 1000 });
    history(t, { name: 'Açúcar', qty: 10, price: 600, at: '2026-12-01 10:00:00' });
    // Margem média: (3000 − 2000) ÷ 3000 = 33,3%.
    r = await t.req('/ponto-equilibrio/custos', { method: 'POST', form: { name: '', amount: '10' } });
    assert.equal(r.location, '/ponto-equilibrio?erro=custo');
    r = await t.req('/ponto-equilibrio/custos', { method: 'POST', form: { name: 'Pró-labore', amount: '2.000,00' } });
    assert.equal(r.location, '/ponto-equilibrio?ok=custo');
    for (const [day, cents] of [['2026-12-01', 500000], ['2026-12-17', 700000], ['2026-11-30', 999999]]) {
      t.db.prepare('INSERT INTO daily_sales (account_id, store_id, day, amount_cents) VALUES (?, ?, ?, ?)').run(owner(t), store(t), day, cents);
    }
    r = await t.req('/ponto-equilibrio');
    assert.match(r.text, /Margem média: <b>33,3%<\/b>/);
    // 6.000,00 ÷ 33,3% = 18.018,02.
    assert.match(r.text, /Precisa vender no mês<\/span><b class="big">R\$\s18\.018,02/);
    assert.match(r.text, /R\$\s12\.000,00/, 'vendido em dezembro');
    assert.match(r.text, /2 dias anotados/);
    assert.match(r.text, /Falta vender<\/span><b class="big">R\$\s6\.018,02/);
    assert.match(r.text, /Pró-labore/);
    assert.doesNotMatch(r.text, /Desligada/);

    r = await t.req('/calculadora-preco/padrao', { method: 'POST', form: { imposto: '6', cartao: '3,3', outras: '0', margem: '10' } });
    assert.equal(r.location, '/calculadora-preco?ok=padrao');
    r = await t.req('/ponto-equilibrio');
    // 33,3 − 9,3 = 24% → 6.000,00 ÷ 0,24 = 25.000,00.
    assert.match(r.text, /Precisa vender no mês<\/span><b class="big">R\$\s25\.000,00/);
    r = await t.req('/ponto-equilibrio/margem', { method: 'POST', form: { margin: '120' } });
    assert.equal(r.location, '/ponto-equilibrio?erro=margem');
    r = await t.req('/ponto-equilibrio/margem', { method: 'POST', form: { margin: '39,3' } });
    assert.equal(r.location, '/ponto-equilibrio?ok=margem');
    r = await t.req('/ponto-equilibrio');
    assert.match(r.text, /\(escrita à mão\)/);
    assert.match(r.text, /Precisa vender no mês<\/span><b class="big">R\$\s20\.000,00/);
    r = await t.req('/ponto-equilibrio/margem', { method: 'POST', form: { margin: '' } });
    assert.equal(r.location, '/ponto-equilibrio?ok=margem_auto');
    assert.equal(t.db.prepare('SELECT break_even_margin_pct FROM users WHERE id = ?').get(owner(t)).break_even_margin_pct, null);
    const cid = t.db.prepare('SELECT id FROM break_even_costs').get().id;
    r = await t.req(`/ponto-equilibrio/custos/${cid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ponto-equilibrio?ok=custo_apagado');
    r = await t.req('/contas');
    assert.match(r.text, /href="\/ponto-equilibrio"/);
  } finally { await t.close(); }
});

test('calculadora de preço: pelo custo, pelo produto, preço atual com prejuízo e salvar no produto', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/calculadora-preco?custo=10&imposto=6&cartao=4&outras=0&margem=10');
    assert.match(r.text, /Preço sugerido<\/h2><p><b class="big">R\$\s12,50/);
    assert.match(r.text, /Impostos<\/td><td>R\$\s0,75/);
    r = await t.req('/calculadora-preco?custo=10&imposto=50&margem=50');
    assert.match(r.text, /somam 100% ou mais/);
    r = await t.req('/calculadora-preco?custo=10&imposto=abc');
    assert.match(r.text, /As porcentagens vão de 0 a 99,9/);
    r = await t.req('/calculadora-preco?custo=');
    assert.match(r.text, /Escreva o custo/);

    const cafe = addProduct(t, 'Café', 'fardo', { pack_qty: 10, sale_cents: 1100 });
    history(t, { name: 'Café', unit: 'fardo', qty: 2, price: 10000, at: '2026-12-01 10:00:00' });
    const sem = addProduct(t, 'Novidade', 'pacote');
    r = await t.req(`/calculadora-preco?produto=${sem.id}`);
    assert.match(r.text, /ainda não tem compra no histórico/);
    // Custo por unidade: 100,00 ÷ 10 = 10,00. Margem padrão 10%, sem taxas: 11,111… → 11,20.
    r = await t.req(`/calculadora-preco?produto=${cafe.id}`);
    assert.match(r.text, /Último preço pago: R\$\s100,00 em 01\/12\/2026 \(Santa Rita\)/);
    assert.match(r.text, /name="custo" inputmode="decimal" maxlength="12" value="10,00"/);
    assert.match(r.text, /Preço sugerido<\/h2><p><b class="big">R\$\s11,20/);
    r = await t.req(`/calculadora-preco?produto=${cafe.id}&imposto=6&cartao=4`);
    assert.match(r.text, /Neste preço a loja perde R\$\s0,10 em cada venda/, '11,00 − 10,00 − 0,66 − 0,44');

    r = await t.req('/calculadora-preco/salvar', { method: 'POST', form: { product_id: String(cafe.id), price: '0' } });
    assert.equal(r.location, '/calculadora-preco?erro=preco');
    r = await t.req('/calculadora-preco/salvar', { method: 'POST', form: { product_id: String(cafe.id), price: '13,90' } });
    assert.equal(r.location, `/calculadora-preco?produto=${cafe.id}&ok=preco`);
    assert.equal(product(t, 'Café').sale_cents, 1390);
    assert.ok(product(t, 'Café').sale_updated_at);
    assert.ok(did(t, 'preco_calculadora'));

    r = await t.req('/calculadora-preco/padrao', { method: 'POST', form: { imposto: '60', cartao: '0', outras: '0', margem: '40' } });
    assert.equal(r.location, '/calculadora-preco?erro=padrao');
    r = await t.req('/calculadora-preco/padrao', { method: 'POST', form: { imposto: '7', cartao: '4,5', outras: '1', margem: '12' } });
    const s = t.db.prepare('SELECT sale_tax_pct, card_fee_pct, other_fee_pct, net_margin_pct FROM users WHERE id = ?').get(owner(t));
    assert.deepEqual({ ...s }, { sale_tax_pct: 7, card_fee_pct: 4.5, other_fee_pct: 1, net_margin_pct: 12 });
    assert.ok(did(t, 'calculadora_padrao'));
    r = await t.req('/calculadora-preco');
    assert.match(r.text, /name="cartao" inputmode="decimal" maxlength="5" value="4,5"/);
    r = await t.req('/precos-venda');
    assert.match(r.text, /href="\/calculadora-preco"/);
  } finally { await t.close(); }
});

test('amostras: anotar, avaliar, aprovar pondo na lista de produtos, recusar, Hoje e voltar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Sorvetes Polar', phone: '' } });
    const sid = supplierId(t, 'Sorvetes Polar');
    let r = await t.req('/amostras', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/amostras?erro=1');
    r = await t.req('/amostras', { method: 'POST', form: { name: 'Pote', received_on: '2026-12-25' } });
    assert.equal(r.location, '/amostras?erro=1');
    r = await t.req('/amostras', { method: 'POST', form: { name: 'Pote', offered: '0' } });
    assert.equal(r.location, '/amostras?erro=1');
    r = await t.req('/amostras', { method: 'POST', form: { name: 'Sorvete pote 2 litros', unit: 'unidade', supplier_id: String(sid), offered: '18,90', received_on: '2026-11-20' } });
    assert.equal(r.location, '/amostras?ok=salva');
    r = await t.req('/amostras', { method: 'POST', form: { name: 'Picolé de frutas', unit: 'caixa' } });
    assert.ok(did(t, 'amostra_anotada'));
    const [pote, picole] = t.db.prepare('SELECT * FROM product_samples ORDER BY id').all();
    assert.equal(pote.offered_cents, 1890);
    assert.equal(picole.received_on, '2026-12-18');
    r = await t.req('/amostras');
    assert.match(r.text, /Sorvetes Polar · chegou em 20\/11\/2026 · oferecido a R\$\s18,90/);
    r = await t.req('/hoje');
    assert.match(r.text, /Amostras em teste há mais de 14 dias/);

    r = await t.req(`/amostras/${pote.id}/avaliar`, { method: 'POST', form: { rating: '4', comment: 'Clientes gostaram' } });
    assert.equal(r.location, `/amostras?ok=avaliada#amostra-${pote.id}`);
    r = await t.req(`/amostras/${pote.id}/decidir`, { method: 'POST', form: { decision: 'talvez' } });
    assert.equal(r.location, '/amostras?erro=1');
    r = await t.req(`/amostras/${pote.id}/decidir`, { method: 'POST', form: { decision: 'aprovada', cadastrar: '1' } });
    assert.equal(r.location, `/amostras?ok=cadastrada#amostra-${pote.id}`);
    const p = product(t, 'Sorvete pote 2 litros');
    assert.ok(p);
    assert.equal(p.preferred_supplier_id, sid);
    const after = t.db.prepare('SELECT * FROM product_samples WHERE id = ?').get(pote.id);
    assert.deepEqual({ decision: after.decision, decided_on: after.decided_on, product_id: after.product_id, rating: after.rating }, { decision: 'aprovada', decided_on: '2026-12-18', product_id: p.id, rating: 4 });
    assert.ok(did(t, 'amostra_decidida'));
    r = await t.req('/amostras');
    assert.match(r.text, /Já decididas \(1\)/);
    assert.match(r.text, /★★★★☆/);
    assert.match(r.text, /Está na lista de produtos/);

    r = await t.req(`/amostras/${picole.id}/decidir`, { method: 'POST', form: { decision: 'recusada' } });
    assert.equal(r.location, `/amostras?ok=recusada#amostra-${picole.id}`);
    r = await t.req(`/amostras/${picole.id}/decidir`, { method: 'POST', form: { decision: 'pendente' } });
    assert.equal(t.db.prepare('SELECT decision, decided_on FROM product_samples WHERE id = ?').get(picole.id).decided_on, null);
    r = await t.req(`/amostras/${picole.id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/amostras?ok=apagada');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM product_samples').get().c, 1);
    r = await t.req('/fornecedores');
    assert.match(r.text, /href="\/amostras"/);
  } finally { await t.close(); }
});

test('procura sem estoque: anotar, ranking, dias e mandar para a lista de faltas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    addProduct(t, 'Leite sem lactose', 'caixa');
    let r = await t.req('/procuras', { method: 'POST', form: { name: '' } });
    assert.equal(r.location, '/procuras?erro=1');
    r = await t.req('/procuras', { method: 'POST', form: { name: 'Leite', qty: '-1' } });
    assert.equal(r.location, '/procuras?erro=1');
    r = await t.req('/procuras', { method: 'POST', form: { name: 'leite sem lactose', qty: '2' } });
    assert.equal(r.location, '/procuras?ok=salva');
    await t.req('/procuras', { method: 'POST', form: { name: 'Leite sem lactose', note: 'queria integral' } });
    await t.req('/procuras', { method: 'POST', form: { name: 'Pilha AA', qty: '4', unit: 'unidade' } });
    const rows = t.db.prepare('SELECT * FROM lost_demand ORDER BY id').all();
    assert.equal(rows[0].name, 'Leite sem lactose', 'usa o nome do produto cadastrado');
    assert.equal(rows[0].unit, 'caixa');
    assert.ok(rows[0].product_id);
    assert.equal(rows[2].product_id, null);
    t.db.prepare(`INSERT INTO lost_demand (account_id, store_id, name, unit, asked_on, created_by) VALUES (?, ?, 'Pilha AA', 'unidade', '2026-10-01', 'Ana')`).run(owner(t), store(t));

    r = await t.req('/procuras');
    assert.match(r.text, /Mais procurados nos últimos 30 dias/);
    const order = [...r.text.matchAll(/<td data-l="Produto"><b>([^<]+)<\/b>/g)].map((m) => m[1]);
    assert.deepEqual(order, ['Leite sem lactose', 'Pilha AA']);
    assert.match(r.text, /<td data-l="Vezes"><b>2<\/b>/);
    assert.match(r.text, /a loja não vende/);
    r = await t.req('/procuras?dias=90');
    assert.match(r.text, /<td data-l="Vezes"><b>2<\/b><\/td>\s*<td data-l="Quantidade">4 unidade/);

    r = await t.req('/procuras/faltas', { method: 'POST', form: { dias: '30', sel: [] } });
    assert.equal(r.location, '/procuras?dias=30&erro=nada');
    r = await t.req('/procuras/faltas', { method: 'POST', form: { dias: '30', sel: [itemKey('Leite sem lactose', '')] } });
    assert.equal(r.location, '/procuras?dias=30&ok=faltas&n=1');
    const note = t.db.prepare('SELECT * FROM shopping_notes').get();
    assert.equal(note.name, 'Leite sem lactose');
    assert.equal(note.qty, 2);
    assert.equal(note.unit, 'caixa');
    assert.equal(note.note, 'Clientes procuraram 2 vezes');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM lost_demand WHERE noted_at IS NOT NULL').get().c, 2);
    assert.ok(did(t, 'procura_faltas'));
    r = await t.req('/procuras?ok=faltas&n=1');
    assert.match(r.text, /1 produto foi para a lista de faltas/);
    assert.match(r.text, /já foi para as faltas/);
    const id = rows[2].id;
    r = await t.req(`/procuras/${id}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/procuras?ok=apagada');
    r = await t.req('/produtos');
    assert.match(r.text, /href="\/procuras"/);
  } finally { await t.close(); }
});

test('compras por loja, perdas por fornecedor e reajuste por fornecedor', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const s1 = store(t);
    const s2 = t.db.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Loja do Bairro')").run(owner(t)).lastInsertRowid;
    addProduct(t, 'Arroz', 'fardo', { category: 'Mercearia' });
    history(t, { name: 'Arroz', unit: 'fardo', qty: 10, price: 10000, at: '2026-08-01 10:00:00', storeId: s1 });
    history(t, { name: 'Arroz', unit: 'fardo', qty: 10, price: 11000, at: '2026-12-01 10:00:00', storeId: s1 });
    history(t, { name: 'Iogurte', unit: 'unidade', qty: 100, price: 200, at: '2026-11-01 10:00:00', supplier: 'Laticínios Bom', storeId: s2 });

    let r = await t.req('/compras-lojas?meses=6');
    assert.equal(r.status, 200);
    assert.match(r.text, /Loja do Bairro/);
    assert.match(r.text, /<td data-l="Total"><b>R\$\s2\.100,00<\/b>/);
    assert.match(r.text, /<td data-l="dez\/26">R\$\s1\.100,00/);
    assert.match(r.text, /Mercearia <span class="mute small">R\$\s2\.100,00/);
    assert.match(r.text, /91,3% do total/);
    r = await t.req('/compras-lojas?meses=3');
    assert.doesNotMatch(r.text, /ago\/26/);

    t.db.prepare(`INSERT INTO losses (account_id, store_id, item_key, name, unit, qty, reason, value_cents, lost_on, created_by)
      VALUES (?, ?, ?, 'Iogurte', 'unidade', 10, 'vencido', 2000, '2026-12-05', 'Ana')`).run(owner(t), s2, itemKey('Iogurte', 'unidade'));
    t.db.prepare(`INSERT INTO losses (account_id, store_id, item_key, name, unit, qty, reason, value_cents, lost_on, created_by)
      VALUES (?, ?, ?, 'Pão', 'unidade', 5, 'vencido', 500, '2026-12-05', 'Ana')`).run(owner(t), s1, itemKey('Pão', 'unidade'));
    r = await t.req('/perdas/fornecedores');
    assert.match(r.text, /R\$\s25,00 em perdas/);
    assert.match(r.text, /<b>Laticínios Bom<\/b>/);
    assert.match(r.text, /<span class="up">10%<\/span>/);
    assert.match(r.text, /Sem compra registrada antes da perda/);
    r = await t.req('/perdas');
    assert.match(r.text, /href="\/perdas\/fornecedores"/);

    r = await t.req('/reajuste-fornecedores?meses=6&fornecedor=Santa%20Rita');
    assert.match(r.text, /<b class="up">\+10%<\/b>/);
    assert.match(r.text, /<details open><summary>Ver produtos de Santa Rita/);
    assert.match(r.text, /R\$\s100,00<br><span class="mute small">01\/08/);
    assert.doesNotMatch(r.text, /Laticínios Bom/, 'comprado uma vez só');
    r = await t.req('/reajuste-fornecedores?meses=3');
    assert.match(r.text, /Ainda não há produto comprado duas vezes/);
    r = await t.req('/relatorios');
    assert.match(r.text, /href="\/reajuste-fornecedores"/);
  } finally { await t.close(); }
});

test('substitutos: anotar nos dois lados, aparecer na comparação e pôr na cotação', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const pilao = addProduct(t, 'Café Pilão', 'pacote');
    const melitta = addProduct(t, 'Café Melitta', 'pacote');
    let r = await t.req('/produtos/substitutos', { method: 'POST', form: { product_id: String(pilao.id), substitute_id: String(pilao.id) } });
    assert.equal(r.location, '/produtos/substitutos?erro=1');
    r = await t.req('/produtos/substitutos', { method: 'POST', form: { product_id: String(pilao.id), substitute_id: String(melitta.id), dois_lados: '1' } });
    assert.equal(r.location, '/produtos/substitutos?ok=salvo');
    await t.req('/produtos/substitutos', { method: 'POST', form: { product_id: String(pilao.id), substitute_id: String(melitta.id), dois_lados: '1' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM product_substitutes').get().c, 2, 'sem repetir');
    assert.ok(did(t, 'substituto_anotado'));
    r = await t.req('/produtos/substitutos');
    assert.match(r.text, /<b>Café Melitta<\/b>/);

    const { qPath, quoteId } = await quoteWithAnswers(t, t.req, {
      items: [['Café Pilão', '5', 'pacote'], ['Açúcar', '10', 'pacote']],
      answers: [{ supplier: 'Santa Rita', prices: [null, '4,50'] }],
    });
    r = await t.req(`${qPath}/comparacao`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Itens sem preço que têm substituto/);
    assert.match(r.text, /Pôr Café Melitta/);
    const item = t.db.prepare("SELECT id FROM items WHERE quote_id = ? AND name = 'Café Pilão'").get(quoteId);
    const acucar = t.db.prepare("SELECT id FROM items WHERE quote_id = ? AND name = 'Açúcar'").get(quoteId);
    r = await t.req(`${qPath}/substituto`, { method: 'POST', form: { item_id: String(acucar.id), product_id: String(melitta.id) } });
    assert.equal(r.location, `${qPath}/comparacao`, 'Açúcar não tem esse substituto');
    r = await t.req(`${qPath}/substituto`, { method: 'POST', form: { item_id: String(item.id), product_id: String(melitta.id) } });
    assert.equal(r.location, `${qPath}?ok=adicionados&n=1`);
    const added = t.db.prepare("SELECT * FROM items WHERE quote_id = ? AND name = 'Café Melitta'").get(quoteId);
    assert.equal(added.qty, 5);
    assert.equal(added.note, 'No lugar de Café Pilão');
    assert.ok(did(t, 'substituto_na_cotacao'));
    await t.req(`${qPath}/substituto`, { method: 'POST', form: { item_id: String(item.id), product_id: String(melitta.id) } });
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM items WHERE quote_id = ? AND name = 'Café Melitta'").get(quoteId).c, 1, 'não põe duas vezes');
    r = await t.req(`${qPath}/comparacao`);
    assert.doesNotMatch(r.text, /Pôr Café Melitta/, 'já está na cotação');

    const lid = t.db.prepare('SELECT id FROM product_substitutes ORDER BY id').get().id;
    r = await t.req(`/produtos/substitutos/${lid}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/produtos/substitutos?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM product_substitutes').get().c, 1);
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe no que é da loja', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/equipamentos', { method: 'POST', form: { name: 'Balança secreta' } });
    await t.req('/amostras', { method: 'POST', form: { name: 'Amostra secreta' } });
    await t.req('/procuras', { method: 'POST', form: { name: 'Procura secreta' } });
    await t.req('/ponto-equilibrio/custos', { method: 'POST', form: { name: 'Custo secreto', amount: '10' } });
    const a = addProduct(t, 'Produto secreto A');
    const b = addProduct(t, 'Produto secreto B');
    await t.req('/produtos/substitutos', { method: 'POST', form: { product_id: String(a.id), substitute_id: String(b.id) } });
    history(t, { name: 'Produto secreto A', qty: 1, price: 100, at: '2026-11-01 10:00:00', supplier: 'Fornecedor secreto' });
    history(t, { name: 'Produto secreto A', qty: 1, price: 200, at: '2026-12-01 10:00:00', supplier: 'Fornecedor secreto' });
    const aid = t.db.prepare('SELECT id FROM store_assets').get().id;
    const sid = t.db.prepare('SELECT id FROM product_samples').get().id;
    const did0 = t.db.prepare('SELECT id FROM lost_demand').get().id;
    const cid = t.db.prepare('SELECT id FROM break_even_costs').get().id;
    const lid = t.db.prepare('SELECT id FROM product_substitutes').get().id;

    const other = t.browser();
    await signup(other, 'outro@x.com', 'Outra loja');
    for (const p of ['/equipamentos', '/amostras', '/procuras', '/ponto-equilibrio', '/produtos/substitutos', '/compras-lojas', '/reajuste-fornecedores', '/perdas/fornecedores', '/calculadora-preco', '/producao']) {
      const r = await other(p);
      assert.equal(r.status, 200, p);
      assert.doesNotMatch(r.text, /secret/i, p);
    }
    let r = await other(`/equipamentos/${aid}`);
    assert.equal(r.status, 404);
    for (const p of [`/equipamentos/${aid}/manutencao`, `/equipamentos/${aid}/baixa`, `/equipamentos/${aid}/apagar`, `/amostras/${sid}/decidir`, `/amostras/${sid}/apagar`,
      `/procuras/${did0}/apagar`, `/ponto-equilibrio/custos/${cid}/apagar`]) {
      r = await other(p, { method: 'POST', form: { decision: 'recusada', kind: 'preventiva' } });
      assert.equal(r.status, 404, p);
    }
    r = await other(`/produtos/substitutos/${lid}/apagar`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM product_substitutes').get().c, 1);
    r = await other('/produtos/substitutos', { method: 'POST', form: { product_id: String(a.id), substitute_id: String(b.id) } });
    assert.equal(r.location, '/produtos/substitutos?erro=1');
    r = await other('/calculadora-preco/salvar', { method: 'POST', form: { product_id: String(a.id), price: '1,00' } });
    assert.equal(r.location, '/calculadora-preco?erro=preco');
    r = await other(`/calculadora-preco?produto=${a.id}`);
    assert.doesNotMatch(r.text, /secret/i);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM asset_services').get().c, 0);
    assert.equal(t.db.prepare('SELECT decision FROM product_samples').get().decision, 'pendente');
    assert.equal(product(t, 'Produto secreto A').sale_cents, null);
  } finally { await t.close(); }
});

test('quem só lê vê as telas e não muda nada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/equipamentos', { method: 'POST', form: { name: 'Balança' } });
    await t.req('/amostras', { method: 'POST', form: { name: 'Pote' } });
    const p = addProduct(t, 'Café');
    let r = await t.req('/equipe/convites', { method: 'POST', form: { name: 'Bia', email: 'bia@x.com', role: 'leitura', store_id: '' } });
    const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get('bia@x.com').token;
    const b = t.browser();
    r = await b(`/convite/${token}`, { method: 'POST', form: { name: 'Bia', password: 'senha-da-pessoa' } });
    assert.equal(r.location, '/cotacoes');
    for (const path0 of ['/equipamentos', '/amostras', '/procuras', '/produtos/substitutos']) {
      r = await b(path0);
      assert.equal(r.status, 200, path0);
      assert.match(r.text, /Seu acesso é só de leitura/, path0);
    }
    for (const path0 of ['/ponto-equilibrio', '/calculadora-preco?custo=10', '/compras-lojas', '/perdas/fornecedores', '/reajuste-fornecedores', '/producao']) {
      r = await b(path0);
      assert.equal(r.status, 200, path0);
    }
    const aid = t.db.prepare('SELECT id FROM store_assets').get().id;
    const sid = t.db.prepare('SELECT id FROM product_samples').get().id;
    for (const [p0, form] of [['/equipamentos', { name: 'X' }], [`/equipamentos/${aid}/manutencao`, { kind: 'preventiva' }], ['/amostras', { name: 'X' }],
      [`/amostras/${sid}/decidir`, { decision: 'recusada' }], ['/procuras', { name: 'X' }], ['/ponto-equilibrio/custos', { name: 'X', amount: '1' }],
      ['/ponto-equilibrio/margem', { margin: '30' }], ['/calculadora-preco/padrao', { imposto: '1', cartao: '1', outras: '1', margem: '1' }],
      ['/calculadora-preco/salvar', { product_id: String(p.id), price: '1' }], ['/produtos/substitutos', { product_id: String(p.id), substitute_id: '1' }],
      ['/producao/cotacao', { sel: String(p.id), [`qty_${p.id}`]: '1' }]]) {
      r = await b(p0, { method: 'POST', form });
      assert.equal(r.status, 403, p0);
    }
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM store_assets').get().c, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM asset_services').get().c, 0);
    assert.equal(t.db.prepare('SELECT decision FROM product_samples').get().decision, 'pendente');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM lost_demand').get().c, 0);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c, 0);
  } finally { await t.close(); }
});

test('exportar os dados traz o que é da décima terceira rodada', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/equipamentos', { method: 'POST', form: { name: 'Balança', cost: '500,00' } });
    const aid = t.db.prepare('SELECT id FROM store_assets').get().id;
    await t.req(`/equipamentos/${aid}/manutencao`, { method: 'POST', form: { kind: 'conserto', cost: '80,00' } });
    await t.req('/ponto-equilibrio/custos', { method: 'POST', form: { name: 'Pró-labore', amount: '2000' } });
    await t.req('/calculadora-preco/padrao', { method: 'POST', form: { imposto: '6', cartao: '3', outras: '0', margem: '10' } });
    await t.req('/amostras', { method: 'POST', form: { name: 'Pote' } });
    await t.req('/procuras', { method: 'POST', form: { name: 'Pilha' } });
    const a = addProduct(t, 'Café Pilão');
    const b = addProduct(t, 'Café Melitta');
    await t.req('/produtos/substitutos', { method: 'POST', form: { product_id: String(a.id), substitute_id: String(b.id) } });
    const data = JSON.parse((await t.req('/conta/exportar')).text);
    assert.equal(data.equipamentos_da_loja[0].name, 'Balança');
    assert.equal(data.equipamentos_da_loja[0].manutencoes[0].cost_cents, 8000);
    assert.equal(data.custos_do_ponto_de_equilibrio[0].amount_cents, 200000);
    assert.deepEqual(data.calculadora_de_preco, { sale_tax_pct: 6, card_fee_pct: 3, other_fee_pct: 0, net_margin_pct: 10, break_even_margin_pct: null });
    assert.equal(data.amostras[0].name, 'Pote');
    assert.equal(data.procura_sem_estoque[0].name, 'Pilha');
    assert.equal(data.produtos_substitutos[0].produto, 'Café Pilão');
    assert.equal(data.produtos_substitutos[0].substituto, 'Café Melitta');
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

test('migração 19: um banco da versão 18 passa para a 19 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig19-'));
  const file = path.join(dir, 'v18.db');
  try {
    const old = buildAt(file, 18);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash, markup_pct) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x', 35)").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    const sup = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(acc).lastInsertRowid;
    const pid = old.prepare("INSERT INTO products (account_id, name, unit, item_key, qty, sale_cents, pack_qty) VALUES (?, 'Café', 'fardo', 'cafe|fardo', 1, 1990, 10)").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO cheques (account_id, store_id, supplier_id, payee, amount_cents, issued_on, good_for) VALUES (?, ?, ?, 'Santa Rita', 5000, '2026-12-01', '2026-12-20')").run(acc, st, sup);
    old.prepare("INSERT INTO equipment_loans (account_id, store_id, supplier_id, name, started_on) VALUES (?, ?, ?, 'Freezer', '2026-01-01')").run(acc, st, sup);
    const rid = old.prepare("INSERT INTO recipes (account_id, name, yield_qty, yield_unit) VALUES (?, 'Bolo', 8, 'fatia')").run(acc).lastInsertRowid;
    old.prepare('INSERT INTO recipe_items (recipe_id, product_id, qty) VALUES (?, ?, 1)').run(rid, pid);
    old.prepare("INSERT INTO fixed_bills (account_id, store_id, supplier_name, description, amount_cents, day, start_month) VALUES (?, ?, 'Imobiliária', 'Aluguel', 400000, 5, '2026-01')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 19);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.deepEqual({ ...db.prepare('SELECT sale_tax_pct, card_fee_pct, other_fee_pct, net_margin_pct, break_even_margin_pct FROM users').get() },
      { sale_tax_pct: null, card_fee_pct: null, other_fee_pct: null, net_margin_pct: null, break_even_margin_pct: null });
    for (const n of ['store_assets', 'asset_services', 'break_even_costs', 'product_samples', 'lost_demand', 'product_substitutes']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (18) funciona nas telas da décima terceira rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig19b-'));
  const file = path.join(dir, 'v18.db');
  try {
    buildAt(file, 18).close();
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
      let r = await go('/equipamentos', { name: 'Balança', bought_on: '2026-01-10', service_every_days: '30' });
      assert.match(r.location, /^\/equipamentos\/\d+\?ok=salvo$/);
      const assetPath = r.location.split('?')[0];
      r = await go('/amostras', { name: 'Pote' });
      assert.equal(r.location, '/amostras?ok=salva');
      r = await go('/procuras', { name: 'Pilha' });
      assert.equal(r.location, '/procuras?ok=salva');
      r = await go('/ponto-equilibrio/custos', { name: 'Pró-labore', amount: '1000' });
      assert.equal(r.location, '/ponto-equilibrio?ok=custo');
      for (const p of ['/producao', '/equipamentos', assetPath, '/ponto-equilibrio', '/calculadora-preco', '/calculadora-preco?custo=5', '/amostras', '/procuras',
        '/compras-lojas', '/perdas/fornecedores', '/reajuste-fornecedores', '/produtos/substitutos', '/hoje', '/conta', '/produtos', '/relatorios', '/fornecedores',
        '/contas', '/perdas', '/fichas', '/comodato', '/precos-venda', '/cotacoes']) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((res) => server.close(res));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
