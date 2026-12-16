'use strict';
// Sétima rodada, pelo servidor de verdade: código do boleto e Pix nas contas, chave Pix do fornecedor, comparação pelo
// prazo de pagamento, feriados da loja, resposta anotada pela equipe, folha para imprimir, produto fora de linha,
// consumo médio na reposição, data para receber e a tela Hoje. No fim, a migração 13 num banco da versão do servidor (10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp, quoteWithAnswers } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');
const { itemKey } = require('../src/core/history');
const { mod10, mod11Bank, bankLineFromBarcode, utilityLineFromBarcode } = require('../src/core/boleto');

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
const addPayable = (t, { supplier = 'Santa Rita', due, cents, boleto = '' }) => {
  const { owner, store } = ids(t);
  return t.db.prepare(`INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents, boleto) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(owner, store, supplier, due, cents, boleto).lastInsertRowid;
};
const factorFor = (day) => 1000 + Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse('2025-02-22T12:00:00Z')) / 86400000);
/** Linha digitável de um boleto de banco com os dígitos certos. */
const boletoLine = (cents, day) => {
  const body = `3419${String(factorFor(day)).padStart(4, '0')}${String(cents).padStart(10, '0')}1090000000000000000000000`;
  return bankLineFromBarcode(`${body.slice(0, 4)}${mod11Bank(body)}${body.slice(4)}`);
};
/** Linha de conta de consumo (luz, água) que traz o valor e não traz vencimento. */
const utilityLine = (cents) => {
  const body = `8260${String(cents).padStart(11, '0')}${'1'.repeat(29)}`;
  return utilityLineFromBarcode(`${body.slice(0, 3)}${mod10(body.slice(0, 3) + body.slice(4))}${body.slice(4)}`);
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

test('código do boleto: guarda na conta, avisa quando valor ou vencimento não batem, e lança conta nova pelo código', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const pid = addPayable(t, { due: '2026-12-28', cents: 15000 });
    let r = await t.req(`/contas/${pid}/boleto`, { method: 'POST', form: { code: '1234' } });
    assert.equal(r.location, `/contas?erro=boleto#conta-${pid}`);
    r = await t.req('/contas?erro=boleto');
    assert.match(r.text, /Confira o código do boleto/);

    const line = boletoLine(15000, '2026-12-28');
    r = await t.req(`/contas/${pid}/boleto`, { method: 'POST', form: { code: `${line.slice(0, 5)}.${line.slice(5)}` } });
    assert.equal(r.location, `/contas?ok=boleto#conta-${pid}`);
    assert.equal(t.db.prepare('SELECT boleto FROM payables WHERE id = ?').get(pid).boleto, line);
    r = await t.req('/contas?ok=boleto');
    assert.match(r.text, /Código do boleto guardado/);
    assert.match(r.text, new RegExp(`data-copy="${line}"`));
    assert.doesNotMatch(r.text, /Confira antes de pagar/, 'valor e vencimento batem');

    // Boleto de outro valor e outra data: a conta continua como está, e a tela avisa.
    const other = boletoLine(15990, '2026-12-29');
    await t.req(`/contas/${pid}/boleto`, { method: 'POST', form: { code: other } });
    r = await t.req('/contas');
    assert.match(r.text, /O boleto é de R\$ 159,90, e a conta está com R\$ 150,00\./);
    assert.match(r.text, /O boleto vence em 29\/12\/2026, e a conta está para 28\/12\/2026\./);
    assert.equal(t.db.prepare('SELECT amount_cents FROM payables WHERE id = ?').get(pid).amount_cents, 15000);

    r = await t.req(`/contas/${pid}/boleto`, { method: 'POST', form: { acao: 'tirar' } });
    assert.equal(r.location, `/contas?ok=boleto_off#conta-${pid}`);
    assert.equal(t.db.prepare('SELECT boleto FROM payables WHERE id = ?').get(pid).boleto, '');

    // Lançar pelo código: valor e vencimento vêm do boleto.
    r = await t.req('/contas/boleto', { method: 'POST', form: { supplier_name: '', code: line } });
    assert.equal(r.location, '/contas?erro=boleto_fornecedor#lancar-boleto');
    r = await t.req('/contas/boleto', { method: 'POST', form: { supplier_name: 'Laticínios Serra', code: boletoLine(9990, '2026-12-30'), description: 'Nota 88' } });
    assert.match(r.location, /^\/contas\?ok=boleto_lancada#conta-\d+$/);
    const nova = t.db.prepare("SELECT * FROM payables WHERE supplier_name = 'Laticínios Serra'").get();
    assert.deepEqual({ due: nova.due_on, cents: nova.amount_cents, desc: nova.description }, { due: '2026-12-30', cents: 9990, desc: 'Nota 88' });
    assert.equal(nova.boleto.length, 47);

    // Conta de luz: o código traz o valor, mas não o vencimento.
    const luz = utilityLine(23456);
    r = await t.req('/contas/boleto', { method: 'POST', form: { supplier_name: 'Companhia de Luz', code: luz } });
    assert.equal(r.location, '/contas?erro=boleto_data#lancar-boleto');
    r = await t.req('/contas/boleto', { method: 'POST', form: { supplier_name: 'Companhia de Luz', code: luz, due_on: '2027-01-05' } });
    assert.match(r.location, /ok=boleto_lancada/);
    const conta = t.db.prepare("SELECT * FROM payables WHERE supplier_name = 'Companhia de Luz'").get();
    assert.deepEqual({ due: conta.due_on, cents: conta.amount_cents }, { due: '2027-01-05', cents: 23456 });

    // Quem só lê não guarda código.
    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui(`/contas/${pid}/boleto`, { method: 'POST', form: { code: line } });
    assert.equal(r.status, 403);
    assert.equal(t.db.prepare('SELECT boleto FROM payables WHERE id = ?').get(pid).boleto, '');
  } finally { await t.close(); }
});

test('chave Pix do fornecedor: confere a chave, e a conta mostra o Pix copia e cola com o valor', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const santa = inviteOf(t, a.quoteId, 'Santa Rita').supplier_id;
    let r = await t.req(`/fornecedores/${santa}/pix`, { method: 'POST', form: { pix_key: '11.222.333/0001-82', pix_city: '' } });
    assert.equal(r.location, `/fornecedores/${santa}?erro=pix#pix`);
    r = await t.req(`/fornecedores/${santa}?erro=pix`);
    assert.match(r.text, /Não reconheci a chave Pix/);
    r = await t.req(`/fornecedores/${santa}/pix`, { method: 'POST', form: { pix_key: '11.222.333/0001-81', pix_city: 'São Paulo' } });
    assert.equal(r.location, `/fornecedores/${santa}?ok=pix#pix`);
    assert.deepEqual({ ...t.db.prepare('SELECT pix_key, pix_city FROM suppliers WHERE id = ?').get(santa) }, { pix_key: '11222333000181', pix_city: 'São Paulo' });
    r = await t.req(`/fornecedores/${santa}?ok=pix`);
    assert.match(r.text, /Chave Pix salva\./);
    assert.match(r.text, /CNPJ: <b>11222333000181<\/b>/);

    // Conta lançada à mão com o mesmo nome: o Pix aparece com o valor; com boleto guardado, não.
    const pid = addPayable(t, { supplier: 'santa rita ', due: '2026-12-20', cents: 4250 });
    const withBoleto = addPayable(t, { supplier: 'Santa Rita', due: '2026-12-28', cents: 15000, boleto: boletoLine(15000, '2026-12-28') });
    r = await t.req('/contas');
    assert.match(r.text, /Pagar com Pix \(CNPJ\)/);
    const codes = [...r.text.matchAll(/<code class="pixcode">([^<]+)<\/code>/g)].map((m) => m[1]);
    assert.equal(codes.length, 1, 'só a conta sem boleto mostra o Pix');
    assert.match(codes[0], /0014br\.gov\.bcb\.pix011411222333000181/);
    assert.match(codes[0], /540542\.50/);
    assert.match(codes[0], new RegExp(`CF${pid}`));
    assert.ok(withBoleto);

    // Conta já paga não mostra Pix.
    t.db.prepare("UPDATE payables SET paid_at = datetime('now') WHERE id = ?").run(pid);
    r = await t.req('/contas');
    assert.doesNotMatch(r.text, /<code class="pixcode">/);

    // Chave em branco tira a chave.
    await t.req(`/fornecedores/${santa}/pix`, { method: 'POST', form: { pix_key: '', pix_city: '' } });
    assert.equal(t.db.prepare('SELECT pix_key FROM suppliers WHERE id = ?').get(santa).pix_key, '');
  } finally { await t.close(); }
});

test('prazo de pagamento na comparação: pede a taxa, depois mostra quanto vale hoje e quem sai mais barato', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    // Santa Rita cobra R$ 820,00 à vista; Boa Vista, R$ 820,80 em 30, 60 e 90 dias.
    t.db.prepare("UPDATE invites SET payment = 'Boleto 30/60/90 dias' WHERE id = ?").run(inviteOf(t, a.quoteId, 'Boa Vista').id);
    t.db.prepare("UPDATE invites SET payment = 'À vista' WHERE id = ?").run(inviteOf(t, a.quoteId, 'Santa Rita').id);
    const cmp = `/cotacoes/${a.quoteId}/comparacao`;
    let r = await t.req(cmp);
    assert.match(r.text, /Prazo de pagamento/);
    assert.match(r.text, /Usar esta taxa/);
    assert.doesNotMatch(r.text, /Vale hoje/);

    r = await t.req('/conta/taxa', { method: 'POST', form: { rate: 'abc', volta: cmp } });
    assert.equal(r.location, `${cmp}?erro=taxa#prazo-pagamento`);
    r = await t.req('/conta/taxa', { method: 'POST', form: { rate: '2', volta: 'https://outro-site.com/' } });
    assert.equal(r.location, '/cotacoes?ok=taxa#prazo-pagamento', 'só volta para a comparação');
    r = await t.req('/conta/taxa', { method: 'POST', form: { rate: '2', volta: cmp } });
    assert.equal(r.location, `${cmp}?ok=taxa#prazo-pagamento`);
    assert.equal(t.db.prepare('SELECT money_rate_bp FROM users WHERE owner_id IS NULL').get().money_rate_bp, 200);

    r = await t.req(cmp);
    assert.match(r.text, /com o dinheiro a 2% ao mês/);
    assert.match(r.text, /Contando o prazo de pagamento, <b>Boa Vista<\/b> sai mais barato que Santa Rita/);
    assert.match(r.text, /prazo médio de 60 dias/);
    // 820,80 descontados a 2% ao mês em 30, 60 e 90 dias.
    const pv = Math.round([30, 60, 90].reduce((s, d) => s + 27360 / (1.02 ** (d / 30)), 0));
    assert.match(r.text, new RegExp(`R\\$ ${String(Math.floor(pv / 100))},${String(pv % 100).padStart(2, '0')}`));

    // Taxa em branco tira a conta; quem compra mas não aprova não muda a taxa.
    await t.req('/conta/taxa', { method: 'POST', form: { rate: '', volta: cmp } });
    assert.equal(t.db.prepare('SELECT money_rate_bp FROM users WHERE owner_id IS NULL').get().money_rate_bp, null);
    const caio = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await caio('/conta/taxa', { method: 'POST', form: { rate: '3', volta: cmp } });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('feriados da loja: passam as contas em aberto para o próximo dia útil e valem nas contas novas', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const p1 = addPayable(t, { due: '2027-01-25', cents: 1000 }); // segunda-feira
    const paid = addPayable(t, { due: '2027-01-25', cents: 2000 });
    t.db.prepare("UPDATE payables SET paid_at = datetime('now') WHERE id = ?").run(paid);
    let r = await t.req('/feriados', { method: 'POST', form: { day: '', name: 'Sem dia' } });
    assert.equal(r.location, '/contas?erro=feriado#feriados');

    // Sem o vencimento em dia útil ligado, o feriado fica salvo e nada muda de data.
    r = await t.req('/feriados', { method: 'POST', form: { day: '2027-01-25', name: 'Aniversário de São Paulo', todo_ano: 'on', ajustar: 'on' } });
    assert.equal(r.location, '/contas?ok=feriado#feriados');
    assert.equal(t.db.prepare('SELECT day FROM holidays').get().day, '01-25');
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE id = ?').get(p1).due_on, '2027-01-25');
    r = await t.req('/contas');
    assert.match(r.text, /Aniversário de São Paulo/);
    assert.match(r.text, /25\/01, todo ano/);

    // Ligar o dia útil já conta o feriado da loja.
    r = await t.req('/conta/vencimento-dia-util', { method: 'POST', form: { ligar: '1', ajustar: 'on' } });
    assert.equal(r.location, '/contas?ok=dia_util_n&n=1#dia-util');
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE id = ?').get(p1).due_on, '2027-01-26');
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE id = ?').get(paid).due_on, '2027-01-25', 'conta paga não muda');

    // Um feriado de um ano só, com o dia útil ligado, passa a conta daquele dia.
    const p2 = addPayable(t, { due: '2027-07-09', cents: 3000 }); // sexta-feira
    r = await t.req('/feriados', { method: 'POST', form: { day: '2027-07-09', name: 'Revolução Constitucionalista', ajustar: 'on' } });
    assert.equal(r.location, '/contas?ok=feriado_n&n=1#feriados');
    assert.equal(t.db.prepare('SELECT due_on FROM payables WHERE id = ?').get(p2).due_on, '2027-07-12');
    r = await t.req('/contas?ok=feriado_n&n=1');
    assert.match(r.text, /1 conta em aberto mudou para o próximo dia útil/);

    // Tirar o feriado; quem compra mas não aprova não mexe nos feriados.
    const h = t.db.prepare("SELECT id FROM holidays WHERE day = '2027-07-09'").get().id;
    const caio = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    r = await caio('/feriados', { method: 'POST', form: { day: '2027-03-19', name: 'São José' } });
    assert.equal(r.status, 403);
    r = await caio(`/feriados/${h}/apagar`, { method: 'POST' });
    assert.equal(r.status, 403);
    r = await t.req(`/feriados/${h}/apagar`, { method: 'POST' });
    assert.equal(r.location, '/contas?ok=feriado_off#feriados');
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM holidays').get().c, 1);

    // Os feriados e a taxa vão junto quando o dono baixa os dados da conta.
    await t.req('/conta/taxa', { method: 'POST', form: { rate: '1,5' } });
    r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    assert.deepEqual(data.feriados_da_loja.map((x) => [x.day, x.name]), [['01-25', 'Aniversário de São Paulo']]);
    assert.equal(data.taxa_do_dinheiro_ao_mes_pct, 1.5);
    assert.ok('boleto' in data.contas_a_pagar[0]);
  } finally { await t.close(); }
});

test('resposta anotada: quem é da loja anota o que o fornecedor passou por telefone, e ela entra na comparação', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS().slice(0, 1) });
    await t.req(`${a.qPath}/convites`, { method: 'POST', form: { name: 'Boa Vista', phone: '' } });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    let r = await t.req(a.qPath);
    assert.match(r.text, new RegExp(`href="${a.qPath}/convites/${boa.id}/anotar">Anotar resposta`));
    assert.match(r.text, /Corrigir resposta/, 'quem já respondeu pode ter a resposta corrigida');

    r = await t.req(`${a.qPath}/convites/${boa.id}/anotar`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Anotar a resposta de Boa Vista/);
    assert.match(r.text, /Salvar a resposta/);

    r = await t.req(`${a.qPath}/convites/${boa.id}/anotar`, { method: 'POST', form: { delivery: '2 dias', payment: 'Pix' } });
    assert.equal(r.status, 400, 'sem nenhum preço não salva');
    assert.equal(t.db.prepare('SELECT responded_at FROM invites WHERE id = ?').get(boa.id).responded_at, null);

    r = await t.req(`${a.qPath}/convites/${boa.id}/anotar`, {
      method: 'POST', form: { delivery: '2 dias', payment: 'Pix', [`price[i${a.ids[0]}]`]: '13,90', [`price[i${a.ids[1]}]`]: '22,50' },
    });
    assert.equal(r.location, `${a.qPath}?ok=anotada`);
    const inv = t.db.prepare('SELECT responded_at, seen_at, entered_by FROM invites WHERE id = ?').get(boa.id);
    assert.ok(inv.responded_at && inv.seen_at);
    assert.equal(inv.entered_by, 'Ana');
    r = await t.req(`${a.qPath}?ok=anotada`);
    assert.match(r.text, /Resposta anotada\./);
    assert.match(r.text, /Resposta anotada por Ana\./);
    r = await t.req(`/cotacoes/${a.quoteId}/comparacao`);
    assert.match(r.text, /Boa Vista/);
    assert.match(r.text, /R\$ 13,90/);
    assert.ok(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'resposta_anotada'").get().c >= 1);

    // Se o fornecedor depois responde pelo link, a resposta passa a ser dele.
    r = await t.req(`/c/${boa.token}`, { method: 'POST', auth: false, form: { delivery: '1 dia', payment: 'Pix', [`price[i${a.ids[0]}]`]: '13,50' } });
    assert.equal(t.db.prepare('SELECT entered_by FROM invites WHERE id = ?').get(boa.id).entered_by, '');

    // Quem só lê não anota; cotação encerrada não aceita anotação.
    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui(`${a.qPath}/convites/${boa.id}/anotar`);
    assert.equal(r.status, 403);
    t.db.prepare("UPDATE quotes SET status = 'encerrada' WHERE id = ?").run(a.quoteId);
    r = await t.req(`${a.qPath}/convites/${boa.id}/anotar`);
    assert.equal(r.location, a.qPath);
  } finally { await t.close(); }
});

test('folha da cotação para imprimir: lista os itens com espaço para o preço, com ou sem o nome do fornecedor', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Natal', items: ITEMS, answers: ANSWERS() });
    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    let r = await t.req(`${a.qPath}/folha?f=${boa.id}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Pedido de cotação/);
    assert.match(r.text, /Fornecedor: <b>Boa Vista<\/b>/);
    assert.match(r.text, /Café 500 g/);
    assert.match(r.text, /Preço por unidade \(R\$\)/);
    assert.match(r.text, /data-print/);
    assert.equal((r.text.match(/class="blank"/g) || []).length, 4);
    r = await t.req(`${a.qPath}/folha`);
    assert.match(r.text, /Fornecedor: ______/);
    r = await t.req(a.qPath);
    assert.match(r.text, new RegExp(`href="${a.qPath}/folha\\?f=${boa.id}">Folha para imprimir`));
    // Outra conta não abre a folha.
    const outra = t.browser();
    await signup(outra, 'bia@exemplo.com', 'Outra Loja');
    r = await outra(`${a.qPath}/folha`);
    assert.equal(r.status, 404);
  } finally { await t.close(); }
});

test('produto fora de linha: some da reposição e volta quando a loja quiser', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const cafe = t.db.prepare("SELECT id FROM products WHERE name = 'Café 500 g'").get().id;
    t.db.prepare('UPDATE products SET stock_qty = 2, min_qty = 10 WHERE id = ?').run(cafe);
    let r = await t.req('/reposicao');
    assert.match(r.text, /Café 500 g/);

    r = await t.req(`/produtos/${cafe}/fora-de-linha`, { method: 'POST' });
    assert.equal(r.location, '/produtos?ok=fora#fora-de-linha');
    assert.ok(t.db.prepare('SELECT inactive_at FROM products WHERE id = ?').get(cafe).inactive_at);
    r = await t.req('/reposicao');
    assert.doesNotMatch(r.text, /Café 500 g/);
    r = await t.req('/produtos?ok=fora');
    assert.match(r.text, /id="fora-de-linha"/);
    assert.match(r.text, /Voltar a comprar/);

    r = await t.req(`/produtos/${cafe}/fora-de-linha`, { method: 'POST' });
    assert.equal(r.location, '/produtos?ok=volta');
    assert.equal(t.db.prepare('SELECT inactive_at FROM products WHERE id = ?').get(cafe).inactive_at, null);
    r = await t.req('/reposicao');
    assert.match(r.text, /Café 500 g/);

    const rui = await teamMember(t, { name: 'Rui', email: 'rui@exemplo.com', role: 'leitura' });
    r = await rui(`/produtos/${cafe}/fora-de-linha`, { method: 'POST' });
    assert.equal(r.status, 403);
    assert.equal(t.db.prepare('SELECT inactive_at FROM products WHERE id = ?').get(cafe).inactive_at, null);
  } finally { await t.close(); }
});

test('reposição pelo consumo: mostra o consumo por semana e calcula quanto comprar para 7, 14 ou 30 dias', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    const { owner, store } = ids(t);
    const cafe = t.db.prepare("SELECT * FROM products WHERE name = 'Café 500 g'").get();
    t.db.prepare('UPDATE products SET stock_qty = 5, min_qty = 10 WHERE id = ?').run(cafe.id);
    const put = t.db.prepare(`INSERT INTO price_history (account_id, quote_title, item_key, item_name, unit, qty, supplier_name, price_cents, bought, recorded_at, store_id)
      VALUES (?, 'Antiga', ?, 'Café 500 g', 'pacote', ?, 'Santa Rita', 1500, 1, ?, ?)`);
    put.run(owner, cafe.item_key, 10, '2026-11-16 12:00:00', store);
    put.run(owner, cafe.item_key, 10, '2026-11-26 12:00:00', store);
    put.run(owner, cafe.item_key, 20, '2026-12-06 12:00:00', store);
    assert.equal(cafe.item_key, itemKey('Café 500 g', 'pacote'));

    let r = await t.req('/reposicao');
    assert.match(r.text, /Consumo de uns 7 pacote por semana\./);
    assert.match(r.text, /Quanto comprar/);
    r = await t.req('/reposicao?dias=14');
    assert.match(r.text, /A quantidade cobre 14 dias, já tirando o estoque\./);
    assert.match(r.text, /name="qty\[p\d+\]"[^>]*value="9"/);
    r = await t.req('/reposicao?dias=30');
    assert.match(r.text, /value="25"/);
    r = await t.req('/reposicao?dias=99');
    assert.doesNotMatch(r.text, /A quantidade cobre/, 'só 7, 14 ou 30 dias');
  } finally { await t.close(); }
});

test('data para receber: vai para o fornecedor e a comparação mostra quem não entrega a tempo', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    const a = await quoteWithAnswers(t, t.req, { title: 'Semana', items: ITEMS, answers: ANSWERS() });
    let r = await t.req(`${a.qPath}/receber`, { method: 'POST', form: { need_by: '2026-12-10' } });
    assert.equal(r.location, `${a.qPath}?erro=receber#receber`);
    r = await t.req(`${a.qPath}/receber`, { method: 'POST', form: { need_by: '2026-12-18' } });
    assert.equal(r.location, `${a.qPath}?ok=receber#receber`);
    assert.equal(t.db.prepare('SELECT need_by FROM quotes WHERE id = ?').get(a.quoteId).need_by, '2026-12-18');
    r = await t.req(a.qPath);
    assert.match(r.text, /A loja precisa receber até <b>18\/12\/2026<\/b>/);
    assert.match(r.text, /Receber até 18\/12/);
    assert.match(r.text, /Precisamos%20receber%20at%C3%A9%2018%2F12|Precisamos receber até 18\/12/);

    const boa = inviteOf(t, a.quoteId, 'Boa Vista');
    r = await t.req(`/c/${boa.token}`, { auth: false });
    assert.match(r.text, /Precisamos receber até <b>18\/12\/2026<\/b>/);

    // Boa Vista passa a entregar em 5 dias: chega depois do dia 18.
    t.db.prepare("UPDATE invites SET delivery = '5 dias' WHERE id = ?").run(boa.id);
    r = await t.req(`/cotacoes/${a.quoteId}/comparacao`);
    assert.match(r.text, /<b>Boa Vista<\/b> \(5 dias, chega por volta de 21\/12\)/);
    assert.match(r.text, /entrega depois de 18\/12\/2026/);
    assert.doesNotMatch(r.text, /<b>Santa Rita<\/b> \(/);

    r = await t.req(`${a.qPath}/receber`, { method: 'POST', form: { acao: 'tirar' } });
    assert.equal(r.location, `${a.qPath}?ok=receber_off#receber`);
    assert.equal(t.db.prepare('SELECT need_by FROM quotes WHERE id = ?').get(a.quoteId).need_by, null);
    r = await t.req(`/cotacoes/${a.quoteId}/comparacao`);
    assert.doesNotMatch(r.text, /entrega depois de/);
  } finally { await t.close(); }
});

test('tela Hoje: junta contas, respostas novas e datas para receber; sem nada, diz que não há pendência', async () => {
  const t = await startApp({ plansEnabled: false, now: clockAt(NOW) });
  try {
    await signup(t.req);
    let r = await t.req('/hoje');
    assert.equal(r.status, 200);
    assert.match(r.text, /Nada pendente para hoje/);
    assert.match(r.text, /href="\/hoje"/, 'Hoje está no menu');

    addPayable(t, { supplier: 'Santa Rita', due: '2026-12-14', cents: 5000 });
    addPayable(t, { supplier: 'Boa Vista', due: '2026-12-16', cents: 2500 });
    addPayable(t, { supplier: 'Mais Tarde', due: '2026-12-30', cents: 9900 });
    const a = await quoteWithAnswers(t, t.req, { title: 'Natal', items: ITEMS, answers: ANSWERS() });
    await t.req(`${a.qPath}/receber`, { method: 'POST', form: { need_by: '2026-12-17' } });
    r = await t.req('/hoje');
    assert.match(r.text, /Contas para pagar: R\$ 75,00/);
    assert.match(r.text, /venceu 14\/12/);
    assert.match(r.text, /vence hoje/);
    assert.doesNotMatch(r.text, /Mais Tarde/);
    assert.match(r.text, /Respostas novas/);
    assert.match(r.text, /2 respostas/);
    assert.match(r.text, /Precisa receber em breve/);
    assert.match(r.text, /receber até 17\/12/);
    assert.doesNotMatch(r.text, /Nada pendente/);

    // Ver a cotação marca as respostas como vistas.
    await t.req(a.qPath);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Respostas novas/);
  } finally { await t.close(); }
});

test('migração 13: um banco da versão do servidor (10) passa pela 11, 12 e 13 sem perder nada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig13-'));
  const file = path.join(dir, 'v10.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 10; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    const owner = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const store = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(owner).lastInsertRowid;
    old.prepare("INSERT INTO products (account_id, item_key, name, unit, qty, category, stock_qty) VALUES (?, 'cafe|pacote', 'Café', 'pacote', 24, 'Mercearia', 5)").run(owner);
    const q = old.prepare("INSERT INTO quotes (user_id, title, store_id, status) VALUES (?, 'Aberta', ?, 'aberta')").run(owner, store).lastInsertRowid;
    const item = old.prepare("INSERT INTO items (quote_id, name, qty, unit) VALUES (?, 'Café', 2, 'pacote')").run(q).lastInsertRowid;
    const s = old.prepare("INSERT INTO suppliers (user_id, name) VALUES (?, 'Santa Rita')").run(owner).lastInsertRowid;
    const inv = old.prepare("INSERT INTO invites (quote_id, supplier_id, token, responded_at, payment) VALUES (?, ?, 'tok', datetime('now'), '30 dias')").run(q, s).lastInsertRowid;
    old.prepare('INSERT INTO prices (invite_id, item_id, price_cents) VALUES (?, ?, 1500)').run(inv, item);
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Santa Rita', '2026-12-19', 3000)").run(owner, store);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.equal(MIGRATIONS.length, 13);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => {
        for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`);
      });
    }
    // O que a 13 trouxe começa vazio: nada é marcado, escondido ou mudado de data sozinho.
    assert.equal(db.prepare('SELECT boleto FROM payables').get().boleto, '');
    assert.deepEqual({ ...db.prepare('SELECT pix_key, pix_city FROM suppliers').get() }, { pix_key: '', pix_city: '' });
    assert.equal(db.prepare('SELECT money_rate_bp FROM users').get().money_rate_bp, null);
    assert.equal(db.prepare('SELECT entered_by FROM invites').get().entered_by, '');
    assert.equal(db.prepare('SELECT inactive_at FROM products').get().inactive_at, null);
    assert.equal(db.prepare('SELECT need_by FROM quotes').get().need_by, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM holidays').get().c, 0);
    assert.equal(db.prepare('SELECT due_on FROM payables').get().due_on, '2026-12-19');
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão 10 funciona nas telas da sétima rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig13b-'));
  const file = path.join(dir, 'v10.db');
  try {
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    for (let v = 0; v < 10; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'function') m(old); else old.exec(m);
      old.pragma(`user_version = ${v + 1}`);
    }
    old.close();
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
      const q = await go('/cotacoes', { title: 'Semana' });
      assert.match(q.location, /^\/cotacoes\/\d+$/);
      await go(`${q.location}/itens/novo`, { name: 'Café', qty: '2', unit: 'pacote' });
      let r = await go(`${q.location}/receber`, { need_by: '2026-12-20' });
      assert.match(r.location, /ok=receber/);
      r = await go('/feriados', { day: '2027-01-25', name: 'Aniversário da cidade', todo_ano: 'on' });
      assert.match(r.location, /ok=feriado/);
      for (const p of ['/hoje', '/contas', '/produtos', '/reposicao?dias=14', q.location, `${q.location}/folha`, `${q.location}/comparacao`]) {
        r = await go(p);
        assert.equal(r.status, 200, p);
      }
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
