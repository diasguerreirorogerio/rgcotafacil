'use strict';
// Oitava rodada, pelo servidor de verdade: bonificação, fornecedor preferido, retorno para quem não ganhou, pedido direto,
// duplicatas e custo com impostos da NF-e, créditos com fornecedores, extrato do banco, indicadores e vasilhames.
// No fim, a migração 14 num banco da versão anterior (13) e as telas novas num banco que veio da versão do servidor (10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');

const signup = (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' },
});
const ITEMS = [['Café 500 g', '24', 'pacote'], ['Arroz 5 kg', '20', 'pacote']];
const ANSWERS = () => [
  { supplier: 'Santa Rita', prices: ['15,00', '23,00'] },
  { supplier: 'Boa Vista', prices: ['14,20', '24,00'] },
];
const inviteOf = (t, quoteId, name) => t.db.prepare(`SELECT i.token, i.id, i.supplier_id FROM invites i JOIN suppliers s ON s.id = i.supplier_id
  WHERE i.quote_id = ? AND s.name = ?`).get(quoteId, name);
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 16/12/2026, quarta-feira, meio-dia em Brasília.
const NOW = '2026-12-16T15:00:00Z';
const ids = (t) => ({ owner: t.db.prepare('SELECT id FROM users WHERE owner_id IS NULL').get().id, store: (t.db.prepare('SELECT id FROM stores').get() || { id: null }).id });
const addPayable = (t, { supplier = 'Santa Rita', due, cents, description = '' }) => {
  const { owner, store } = ids(t);
  return t.db.prepare('INSERT INTO payables (account_id, store_id, supplier_name, description, due_on, amount_cents) VALUES (?, ?, ?, ?, ?, ?)')
    .run(owner, store, supplier, description, due, cents).lastInsertRowid;
};

async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('bonificação: o fornecedor informa as unidades grátis, a comparação mostra o preço de verdade e o pedido leva a anotação', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS().slice(0, 1) });
    await t.req(`${a.qPath}/convites`, { method: 'POST', form: { name: 'Boa Vista', phone: '' } });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    let r = await t.req(`/c/${boa.token}`, { auth: false });
    assert.match(r.text, new RegExp(`name="bonus\\[i${a.ids[0]}\\]"`), 'o formulário do fornecedor tem o campo de bonificação');
    // Café: 24 a R$ 15,60 com 4 grátis = R$ 13,37 a unidade, mais barato que os R$ 15,00 de Santa Rita.
    r = await t.req(`/c/${boa.token}`, {
      method: 'POST', auth: false,
      form: { delivery: '1 dia', payment: 'Pix', [`price[i${a.ids[0]}]`]: '15,60', [`bonus[i${a.ids[0]}]`]: '4', [`price[i${a.ids[1]}]`]: '24,00', [`bonus[i${a.ids[1]}]`]: 'abc' },
    });
    const bonus = t.db.prepare('SELECT item_id, bonus_qty FROM prices WHERE invite_id = ? ORDER BY item_id').all(boa.id);
    assert.deepEqual(bonus.map((b) => b.bonus_qty), [4, null], 'texto que não é número não vira bonificação');

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /<h2>Bonificação<\/h2>/);
    assert.match(r.text, /\+4 grátis/);
    assert.match(r.text, /R\$ 13,37/);
    assert.match(r.text, /Contando a bonificação, 1 item fica mais barato com outro fornecedor/);
    r = await t.req(`${a.qPath}/bonificacao`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}/comparacao?ok=bonificacao`);
    assert.equal(t.db.prepare('SELECT invite_id FROM picks WHERE quote_id = ? AND item_id = ?').get(a.quoteId, a.ids[0]).invite_id, boa.id);
    r = await t.req(`${a.qPath}/comparacao?ok=bonificacao`);
    assert.match(r.text, /As escolhas atuais já são as mais baratas contando a bonificação/);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'escolha_bonificacao'").get());

    // A anotação acompanha o item no pedido, para quem confere a entrega.
    r = await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const line = t.db.prepare("SELECT supplier_note FROM order_lines WHERE name = 'Café 500 g'").get();
    assert.match(line.supplier_note, /\+4 grátis \(bonificação\)/);

    // Quem só lê não muda a escolha.
    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    t.db.prepare('DELETE FROM picks').run();
    await rui(`${a.qPath}/bonificacao`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM picks').get().c, 0);
  } finally { await t.close(); }
});

test('fornecedor preferido: marca por produto, a comparação mostra quanto custa ficar com ele e escolhe com um toque', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita');
    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get();
    let r = await t.req('/produtos/preferidos');
    assert.equal(r.status, 200);
    assert.match(r.text, new RegExp(`name="pref\\[p${cafe.id}\\]"`));
    r = await t.req('/produtos/preferidos', { method: 'POST', form: { [`pref[p${cafe.id}]`]: String(santa.supplier_id) } });
    assert.equal(r.location, '/produtos/preferidos?ok=1&n=1');
    assert.equal(t.db.prepare('SELECT preferred_supplier_id FROM products WHERE id = ?').get(cafe.id).preferred_supplier_id, santa.supplier_id);
    r = await t.req('/produtos/preferidos?ok=1&n=1');
    assert.match(r.text, /Fornecedores preferidos salvos \(1 mudança\)/);
    assert.match(r.text, new RegExp(`<option value="${santa.supplier_id}" selected>Santa Rita`));

    r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /<h2>Fornecedor preferido<\/h2>/);
    assert.match(r.text, /Santa Rita: R\$ 15,00, contra R\$ 14,20 de Boa Vista/);
    assert.match(r.text, /R\$ 19,20 a mais/, '24 × R$ 0,80');
    r = await t.req(`${a.qPath}/preferidos`, { method: 'POST' });
    assert.equal(r.location, `${a.qPath}/comparacao?ok=preferidos`);
    assert.equal(t.db.prepare('SELECT invite_id FROM picks WHERE item_id = ?').get(a.ids[0]).invite_id, santa.id);
    r = await t.req(`${a.qPath}/comparacao?ok=preferidos`);
    assert.doesNotMatch(r.text, /<h2>Fornecedor preferido<\/h2>/, 'com o preferido escolhido, o quadro some');

    // Fornecedor de fora da conta não vira preferido; "Nenhum" tira.
    r = await t.req('/produtos/preferidos', { method: 'POST', form: { [`pref[p${cafe.id}]`]: '99999' } });
    assert.equal(t.db.prepare('SELECT preferred_supplier_id FROM products WHERE id = ?').get(cafe.id).preferred_supplier_id, null);
    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui('/produtos/preferidos', { method: 'POST', form: { [`pref[p${cafe.id}]`]: String(santa.supplier_id) } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('retorno para quem não ganhou: mensagem pronta com a porcentagem, sem o nome nem o preço de quem ganhou', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const r = await t.req(`${a.qPath}/comparacao`);
    assert.match(r.text, /Retorno para os fornecedores/);
    // Santa Rita perdeu o café (R$ 15,00 contra R$ 14,20: 6% acima); Boa Vista perdeu o arroz (R$ 24,00 contra R$ 23,00: 4%).
    assert.match(r.text, /Café 500 g: seu preço ficou 6% acima/);
    assert.match(r.text, /Arroz 5 kg: seu preço ficou 4% acima/);
    assert.match(r.text, /Copiar a mensagem/);
    const text = r.text.slice(r.text.indexOf('Retorno para os fornecedores'));
    assert.doesNotMatch(text.slice(0, text.indexOf('</details>')), /14,20|23,00/);
  } finally { await t.close(); }
});

test('pedido direto: escolhe o fornecedor e os produtos com o último preço, e o pedido entra em Pedidos e A pagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    await t.req(`${a.qPath}/pedidos/${boa.id}/enviar`, { method: 'POST' });
    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get();
    const arroz = t.db.prepare("SELECT id FROM products WHERE name = 'Arroz 5 kg'").get();

    let r = await t.req('/pedido-direto');
    assert.equal(r.status, 200);
    assert.match(r.text, /Boa Vista/);
    r = await t.req(`/pedido-direto?f=${boa.supplier_id}`);
    assert.match(r.text, /último preço com Boa Vista: R\$ 14,20/);
    assert.match(r.text, new RegExp(`name="l\\[p${cafe.id}\\]\\[preco\\]"[^>]*value="14,20"`));
    assert.match(r.text, /value="Pix"/, 'a condição de pagamento vem do último pedido');

    r = await t.req('/pedido-direto', { method: 'POST', form: { supplier_id: String(boa.supplier_id) } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Marque pelo menos um produto/);
    r = await t.req('/pedido-direto', { method: 'POST', form: { supplier_id: String(boa.supplier_id), [`l[p${cafe.id}][on]`]: 'on', [`l[p${cafe.id}][qty]`]: '', [`l[p${cafe.id}][preco]`]: '14,20' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Um produto marcado está sem quantidade ou sem preço/);

    r = await t.req('/pedido-direto', {
      method: 'POST',
      form: {
        supplier_id: String(boa.supplier_id), payment: '28 dias', delivery: 'amanhã',
        [`l[p${cafe.id}][on]`]: 'on', [`l[p${cafe.id}][qty]`]: '12', [`l[p${cafe.id}][preco]`]: '14,00',
        [`l[p${arroz.id}][qty]`]: '5', [`l[p${arroz.id}][preco]`]: '24,00',
      },
    });
    assert.match(r.location, /^\/cotacoes\/\d+\/pedidos\?ok=direto$/);
    const qid = Number(r.location.split('/')[2]);
    const q = t.db.prepare('SELECT * FROM quotes WHERE id = ?').get(qid);
    assert.equal(q.direct, 1);
    assert.equal(q.title, 'Pedido direto: Boa Vista');
    const items = t.db.prepare('SELECT name, qty FROM items WHERE quote_id = ?').all(qid);
    assert.deepEqual(items.map((i) => [i.name, i.qty]), [['Café 500 g', 12]], 'só o produto marcado');
    const inv = t.db.prepare('SELECT * FROM invites WHERE quote_id = ?').get(qid);
    assert.ok(inv.responded_at);
    assert.equal(inv.entered_by, 'Ana');
    assert.equal(inv.payment, '28 dias');
    r = await t.req(r.location);
    assert.match(r.text, /Pedido direto criado, com os preços anotados/);
    r = await t.req(`/cotacoes/${qid}/pedidos/${inv.id}/enviar`, { method: 'POST' });
    const order = t.db.prepare('SELECT * FROM orders WHERE quote_id = ?').get(qid);
    assert.equal(order.total_cents, 12 * 1400);
    assert.ok(t.db.prepare('SELECT COUNT(*) AS c FROM payables WHERE order_id = ?').get(order.id).c >= 1);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'pedido_direto'").get());

    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui('/pedido-direto', { method: 'POST', form: { supplier_id: String(boa.supplier_id) } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

const NFE = `<nfeProc><NFe><infNFe Id="NFe35261212345678000199550010000045671000045678" versao="4.00">
<ide><nNF>4567</nNF><dhEmi>2026-12-14T10:00:00-03:00</dhEmi></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>DISTRIBUIDORA SANTA RITA LTDA</xNome><xFant>Santa Rita</xFant></emit>
<det nItem="1"><prod><xProd>CERVEJA LATA 350ML</xProd><uCom>CX</uCom><qCom>10</qCom><vUnCom>40.00</vUnCom><vProd>400.00</vProd><vFrete>10.00</vFrete></prod>
  <imposto><IPI><IPITrib><vIPI>20.00</vIPI></IPITrib></IPI><ICMS><ICMS10><vICMSST>30.00</vICMSST></ICMS10></ICMS></imposto></det>
<total><ICMSTot><vNF>460.00</vNF></ICMSTot></total>
<cobr><dup><nDup>001</nDup><dVenc>2026-12-28</dVenc><vDup>230.00</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-13</dVenc><vDup>230.00</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`;

test('NF-e: mostra o custo com impostos, grava com ele quando a loja quer, e lança as duplicatas em A pagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/notas', { method: 'POST', form: { xml_b64: Buffer.from(NFE).toString('base64') } });
    const notePath = r.location;
    r = await t.req(notePath);
    assert.match(r.text, /Custo com impostos e despesas/);
    assert.match(r.text, /R\$ 60,00 de IPI, ICMS-ST, frete/);
    assert.match(r.text, /R\$ 46,00/);
    assert.match(r.text, /A nota traz 2 duplicatas/);
    assert.match(r.text, /value="40,00"/, 'sem pedir, o preço é o da nota');
    r = await t.req(`${notePath}?custo=real`);
    assert.match(r.text, /value="46,00"/, 'com impostos e despesas no preço');
    assert.match(r.text, /Voltar ao preço da nota/);

    r = await t.req(`${notePath}/importar`, {
      method: 'POST',
      form: { supplier_id: '', supplier_name: 'Santa Rita', 'l[l0][acao]': 'novo', 'l[l0][preco]': '46,00', 'l[l0][nome]': 'Cerveja lata', 'l[l0][unidade]': 'caixa', 'l[l0][categoria]': '' },
    });
    assert.equal(r.location, '/notas?ok=importada&n=1');
    assert.equal(t.db.prepare('SELECT price_cents FROM price_history').get().price_cents, 4600);

    // Um pedido em aberto do mesmo fornecedor, ligado à nota, com parcela que a nota substitui.
    const { owner, store } = ids(t);
    const imp = t.db.prepare('SELECT * FROM nfe_imports').get();
    r = await t.req(notePath);
    assert.match(r.text, /Duplicatas da nota/);
    assert.match(r.text, /Lançar as duplicatas em A pagar/);
    assert.doesNotMatch(r.text, /Tirar as/, 'sem pedido ligado, não oferece tirar parcelas');
    const q = t.db.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'Cerveja', ?, 'encerrada')").run(owner, store).lastInsertRowid;
    const sid = t.db.prepare("SELECT id FROM suppliers WHERE name = 'Santa Rita'").get().id;
    const inv = t.db.prepare("INSERT INTO invites (quote_id, supplier_id, token) VALUES (?, ?, 'tk-nota')").run(q, sid).lastInsertRowid;
    const ord = t.db.prepare('INSERT INTO orders (quote_id, invite_id, supplier_id, total_cents) VALUES (?, ?, ?, 46000)').run(q, inv, sid).lastInsertRowid;
    t.db.prepare('UPDATE nfe_imports SET order_id = ? WHERE id = ?').run(ord, imp.id);
    t.db.prepare("INSERT INTO payables (account_id, store_id, order_id, supplier_name, due_on, amount_cents) VALUES (?, ?, ?, 'Santa Rita', '2027-01-15', 46000)").run(owner, store, ord);
    r = await t.req(notePath);
    assert.match(r.text, /Tirar as 1 parcela em aberto do pedido|Tirar as 1 parcela/);

    r = await t.req(`${notePath}/duplicatas`, { method: 'POST', form: { tirar_pedido: 'on' } });
    assert.equal(r.location, `${notePath}?ok=duplicatas&n=2`);
    const pays = t.db.prepare('SELECT supplier_name, description, due_on, amount_cents, installment, installments, nfe_id, order_id FROM payables ORDER BY due_on').all();
    assert.deepEqual(pays.map((p) => [p.due_on, p.amount_cents, p.installment, p.installments, p.nfe_id]), [
      ['2026-12-28', 23000, 1, 2, imp.id], ['2027-01-13', 23000, 2, 2, imp.id],
    ], 'a parcela do pedido saiu');
    assert.equal(pays[0].description, 'Nota fiscal 4567, duplicata 001');
    // Lançar de novo não duplica.
    await t.req(`${notePath}/duplicatas`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM payables').get().c, 2);
    r = await t.req(`${notePath}?ok=duplicatas&n=2`);
    assert.match(r.text, /2 parcelas lançadas em A pagar/);
    assert.match(r.text, /Já estão em/);

    // Desfazer a importação tira as parcelas ainda não pagas da nota.
    t.db.prepare("UPDATE payables SET paid_at = datetime('now') WHERE due_on = '2026-12-28'").run();
    r = await t.req(`${notePath}/excluir`, { method: 'POST' });
    assert.deepEqual(t.db.prepare('SELECT due_on FROM payables').all().map((p) => p.due_on), ['2026-12-28'], 'a parcela paga fica');
  } finally { await t.close(); }
});

test('créditos com fornecedores: anota, aparece na conta do mesmo fornecedor e abate na hora de pagar', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = t.db.prepare("SELECT id FROM suppliers WHERE name = 'Santa Rita'").get().id;
    const pid = addPayable(t, { supplier: 'SANTA RITA', due: '2026-12-20', cents: 30000 });
    addPayable(t, { supplier: 'Boa Vista', due: '2026-12-21', cents: 5000 });

    let r = await t.req('/creditos', { method: 'POST', form: { supplier_id: String(sid), amount: '0' } });
    assert.equal(r.location, '/creditos?erro=valor#lancar');
    r = await t.req('/creditos', { method: 'POST', form: { supplier_id: String(sid), amount: '450,00', reason: 'devolução de 3 caixas' } });
    assert.equal(r.location, '/creditos?ok=lancado');
    r = await t.req('/creditos');
    assert.match(r.text, /devolução de 3 caixas/);
    assert.match(r.text, /R\$ 450,00/);
    assert.match(r.text, /Abater na conta/);

    r = await t.req('/contas');
    assert.match(r.text, /Crédito com este fornecedor: R\$ 450,00/, 'a conta de SANTA RITA reconhece o fornecedor sem diferença de maiúscula');
    assert.equal((r.text.match(/Crédito com este fornecedor/g) || []).length, 1, 'a conta de Boa Vista não mostra o crédito');

    const cid = t.db.prepare('SELECT id FROM supplier_credits').get().id;
    r = await t.req(`/creditos/${cid}/usar`, { method: 'POST', form: { payable_id: String(pid), voltar: 'contas' } });
    assert.equal(r.location, `/contas?ok=credito#conta-${pid}`);
    // A conta era de R$ 300,00: abate tudo e sobram R$ 150,00 de crédito.
    const p = t.db.prepare('SELECT amount_cents, note, paid_on FROM payables WHERE id = ?').get(pid);
    assert.equal(p.amount_cents, 0);
    assert.equal(p.paid_on, '2026-12-16', 'coberta inteira pelo crédito, a conta fica paga');
    assert.match(p.note, /Crédito de R\$\s300,00 abatido \(devolução de 3 caixas\)/);
    const credits = t.db.prepare('SELECT amount_cents, used_at, payable_id FROM supplier_credits ORDER BY id').all();
    assert.equal(credits[0].amount_cents, 30000);
    assert.ok(credits[0].used_at);
    assert.equal(credits[0].payable_id, pid);
    assert.equal(credits[1].amount_cents, 15000);
    assert.equal(credits[1].used_at, null);
    r = await t.req('/contas?ok=credito');
    assert.match(r.text, /Crédito usado: o valor saiu da conta/);

    // Conta de outro fornecedor não aceita o crédito.
    const boaPid = t.db.prepare("SELECT id FROM payables WHERE supplier_name = 'Boa Vista'").get().id;
    const rest = t.db.prepare('SELECT id FROM supplier_credits WHERE used_at IS NULL').get().id;
    r = await t.req(`/creditos/${rest}/usar`, { method: 'POST', form: { payable_id: String(boaPid) } });
    assert.equal(r.location, '/creditos?erro=conta');
    assert.equal(t.db.prepare('SELECT amount_cents FROM payables WHERE id = ?').get(boaPid).amount_cents, 5000);

    // Quem compra não apaga; o dono apaga o que não foi usado.
    const bia = await teamMember(t, { name: 'Bia', email: 'bia@exemplo.com', role: 'comprador' });
    r = await bia(`/creditos/${rest}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`/creditos/${rest}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/creditos?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_credits').get().c, 1);
    r = await t.req(`/creditos/${cid}/apagar`, { method: 'POST' });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM supplier_credits').get().c, 1, 'crédito usado não se apaga');
  } finally { await t.close(); }
});

test('extrato do banco: acha as contas de mesmo valor e marca como pagas no dia do extrato, só as que a loja confirma', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = addPayable(t, { supplier: 'Santa Rita', due: '2026-12-15', cents: 300000 });
    const b = addPayable(t, { supplier: 'Boa Vista', due: '2026-12-05', cents: 45000 });
    const c = addPayable(t, { supplier: 'Luz', due: '2026-12-20', cents: 12345 });
    let r = await t.req('/contas/extrato');
    assert.equal(r.status, 200);
    assert.match(r.text, /OFX/);
    r = await t.req('/contas/extrato', { method: 'POST', form: { texto: '' } });
    assert.equal(r.status, 400);
    r = await t.req('/contas/extrato', { method: 'POST', form: { texto: 'Data;Valor\n10/12/2026;100,00' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /só tem entradas/);

    const csv = `Data;Histórico;Valor;Saldo
15/12/2026;PIX ENVIADO SANTA RITA;-3.000,00;10.000,00
11/12/2026;PAGTO TITULO BOA VISTA;-450,00;13.000,00
14/12/2026;TARIFA;-12,00;13.450,00
17/12/2026;AGENDADO;-123,45;13.000,00`;
    r = await t.req('/contas/extrato', { method: 'POST', form: { arquivo_b64: Buffer.from(csv).toString('base64') } });
    assert.equal(r.status, 200);
    assert.match(r.text, /Achei 2 contas em aberto com o mesmo valor/);
    assert.match(r.text, new RegExp(`value="${a}\\|2026-12-15\\|Pix"[^>]*checked`), 'no dia do vencimento: vem marcada');
    assert.match(r.text, new RegExp(`value="${b}\\|2026-12-11\\|Boleto"`));
    assert.doesNotMatch(r.text, new RegExp(`value="${b}\\|2026-12-11\\|Boleto"[^>]*checked`), '6 dias depois do vencimento: vem desmarcada');
    assert.match(r.text, /Saídas sem conta igual \(1\)/, 'a saída de amanhã não entra; a tarifa fica sem conta');

    r = await t.req('/contas/extrato/baixar', { method: 'POST', form: [['m', `${a}|2026-12-15|Pix`], ['m', `${c}|2026-12-30|Pix`]] });
    assert.equal(r.location, '/contas?ok=extrato&n=1');
    const paid = t.db.prepare('SELECT id, paid_on, paid_method, paid_by FROM payables WHERE paid_at IS NOT NULL').all();
    assert.deepEqual(paid.map((p) => [p.id, p.paid_on, p.paid_method, p.paid_by]), [[a, '2026-12-15', 'Pix', 'Ana']], 'dia no futuro não marca');
    r = await t.req('/contas?ok=extrato&n=1');
    assert.match(r.text, /1 conta marcada como paga pelo extrato do banco/);
    assert.ok(t.db.prepare("SELECT 1 FROM activity WHERE action = 'extrato_conferido'").get());

    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui('/contas/extrato/baixar', { method: 'POST', form: { m: `${b}|2026-12-11|Boleto` } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('indicadores de compras: total, prazo de pagamento, fornecedores e período', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/indicadores');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nenhum pedido enviado nos últimos 6 meses/);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    for (const name of ['Santa Rita', 'Boa Vista']) await t.req(`${a.qPath}/pedidos/${inviteOf(t, a.quoteId, name).id}/enviar`, { method: 'POST' });
    r = await t.req('/indicadores?meses=3');
    assert.match(r.text, /Total comprado/);
    assert.match(r.text, /R\$ 800,80/, 'café 24 × 14,20 com Boa Vista e arroz 20 × 23,00 com Santa Rita');
    assert.match(r.text, /2 pedidos/);
    assert.match(r.text, /aria-current="page">3 meses/);
    assert.match(r.text, /Compras com 2 ou mais propostas/);
    assert.match(r.text, /100%/);
    r = await t.req('/indicadores?meses=99');
    assert.match(r.text, /aria-current="page">6 meses/);
  } finally { await t.close(); }
});

test('vasilhames: anota o que chegou e o que voltou, e o saldo aparece na lista e na ficha do fornecedor', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Distribuidora de Bebidas', phone: '' } });
    const sid = t.db.prepare('SELECT id FROM suppliers').get().id;
    let r = await t.req('/vasilhames');
    assert.match(r.text, /Nenhum vasilhame com a loja/);
    r = await t.req('/vasilhames', { method: 'POST', form: { supplier_id: String(sid), dir: 'recebi', kind: 'engradado', qty: '10', unit_value: '25,00', day: '2026-12-14' } });
    assert.equal(r.location, '/vasilhames?ok=salvo');
    r = await t.req('/vasilhames', { method: 'POST', form: { supplier_id: String(sid), dir: 'devolvi', kind: 'engradado', qty: '4', day: '2026-12-16', voltar: 'fornecedor' } });
    assert.equal(r.location, `/fornecedores/${sid}#vasilhames`);
    for (const bad of [{ qty: '0' }, { qty: '1,5' }, { kind: '' }, { day: '2026-12-17' }]) {
      r = await t.req('/vasilhames', { method: 'POST', form: { supplier_id: String(sid), dir: 'recebi', kind: 'engradado', qty: '2', ...bad } });
      assert.equal(r.location, '/vasilhames?erro=1', JSON.stringify(bad));
    }
    r = await t.req('/vasilhames');
    assert.match(r.text, /6 com a loja/);
    assert.match(r.text, /vale R\$ 150,00/);
    assert.match(r.text, /voltaram 4 engradado/);
    r = await t.req(`/fornecedores/${sid}`);
    assert.match(r.text, /<h2 id="vasilhames">Vasilhames<\/h2>/);
    assert.match(r.text, /6 com a loja/);

    // Quem compra apaga o que anotou; o resto fica para quem aprova.
    const bia = await teamMember(t, { name: 'Bia', email: 'bia@exemplo.com', role: 'comprador' });
    const ownerMove = t.db.prepare('SELECT id FROM container_moves ORDER BY id').get().id;
    r = await bia(`/vasilhames/${ownerMove}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    await bia('/vasilhames', { method: 'POST', form: { supplier_id: String(sid), dir: 'recebi', kind: 'botijão', qty: '1' } });
    const biaMove = t.db.prepare("SELECT id FROM container_moves WHERE created_by = 'Bia'").get().id;
    r = await bia(`/vasilhames/${biaMove}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/vasilhames?ok=apagado');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM container_moves').get().c, 2);
  } finally { await t.close(); }
});

test('telas novas aparecem nos menus e entram no arquivo de dados da conta', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/cotacoes');
    assert.match(r.text, /href="\/pedido-direto"/);
    r = await t.req('/contas');
    assert.match(r.text, /href="\/contas\/extrato"/);
    assert.match(r.text, /href="\/creditos"/);
    r = await t.req('/produtos');
    assert.match(r.text, /href="\/produtos\/preferidos"/);
    r = await t.req('/fornecedores');
    assert.match(r.text, /href="\/vasilhames"/);
    r = await t.req('/relatorios');
    assert.match(r.text, /href="\/indicadores"/);
    await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita', phone: '' } });
    const sid = t.db.prepare('SELECT id FROM suppliers').get().id;
    await t.req('/creditos', { method: 'POST', form: { supplier_id: String(sid), amount: '10,00', reason: 'troco' } });
    await t.req('/vasilhames', { method: 'POST', form: { supplier_id: String(sid), dir: 'recebi', kind: 'caixa', qty: '3' } });
    r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.equal(data.creditos_com_fornecedores[0].reason, 'troco');
    assert.equal(data.vasilhames[0].qty, 3);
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

test('migração 14: um banco da versão 13 passa para a 14 sem perder nada, e o que chegou começa vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig14-'));
  const file = path.join(dir, 'v13.db');
  try {
    const old = buildAt(file, 13);
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const store = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 24)").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'Aberta', ?, 'aberta')").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at) VALUES (?, ?, 'tok', datetime('now'))").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents, note) VALUES (?, ?, 1500, ?)').run(inv, item, 'Pilão');
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-19', 3000)").run(owner, store);
    old.prepare("INSERT INTO nfe_imports (account_id, store_id, number, issued_at, items_json) VALUES (?, ?, '1', '2026-12-01 12:00:00', '[]')").run(owner, store);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 14);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    assert.equal(db.prepare('SELECT bonus_qty FROM prices').get().bonus_qty, null);
    assert.equal(db.prepare('SELECT preferred_supplier_id FROM products').get().preferred_supplier_id, null);
    assert.equal(db.prepare('SELECT direct FROM quotes').get().direct, 0);
    assert.equal(db.prepare('SELECT dups_json FROM nfe_imports').get().dups_json, '[]');
    assert.equal(db.prepare('SELECT nfe_id FROM payables').get().nfe_id, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM supplier_credits').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM container_moves').get().c, 0);
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão do servidor (10) funciona nas telas da oitava rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig14b-'));
  const file = path.join(dir, 'v10.db');
  try {
    buildAt(file, 10).close();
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
      await go('/fornecedores', { name: 'Santa Rita', phone: '' });
      const sid = db.prepare('SELECT id FROM suppliers').get().id;
      let r = await go('/vasilhames', { supplier_id: String(sid), dir: 'recebi', kind: 'engradado', qty: '2' });
      assert.equal(r.location, '/vasilhames?ok=salvo');
      r = await go('/creditos', { supplier_id: String(sid), amount: '5,00' });
      assert.equal(r.location, '/creditos?ok=lancado');
      for (const p of ['/vasilhames', '/creditos', '/indicadores', '/pedido-direto', `/pedido-direto?f=${sid}`, '/produtos/preferidos', '/contas/extrato', '/contas', `/fornecedores/${sid}`]) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
