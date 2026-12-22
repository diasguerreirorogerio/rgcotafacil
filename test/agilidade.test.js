'use strict';
// Vigésima terceira rodada: link aberto, recusa, prazos prontos, buscas, meus dados e aviso de aparelho novo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, quoteWithAnswers } = require('./helpers');
const { matches, href, searchText } = require('../src/core/paging');
const { phoneLooksWrong } = require('../src/core/whatsapp');

const PASS = 'senha-boa-1';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Safari/604.1';
const DESK = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36';
const signup = (req, email = 'ana@exemplo.com', headers = {}) => req('/cadastro', {
  method: 'POST', headers, form: { name: 'Ana', shop_name: 'Mercadinho', email, password: PASS },
});
const withApp = (config, fn) => async () => {
  const t = await startApp(config);
  try { await fn(t); } finally { await t.close(); }
};
const open = { items: [['Café', '2', 'pacote'], ['Arroz', '3', 'pacote']], answers: [{ supplier: 'Santa Rita', prices: [] }] };
async function openQuote(t) {
  await signup(t.req);
  const q = await quoteWithAnswers(t, t.req, open);
  t.db.prepare('UPDATE invites SET responded_at = NULL, opened_at = NULL').run();
  return { ...q, token: t.db.prepare('SELECT token FROM invites').get().token };
}
const supplier = (t, token, opt = {}) => t.req(`/c/${token}`, { auth: false, ...opt, headers: { 'user-agent': PHONE, ...opt.headers } });

test('busca: todas as palavras, sem acento; endereço só com o que tem valor', () => {
  assert.ok(matches('Café Pilão 500 g', 'cafe pilao'));
  assert.ok(matches('Café', ''));
  assert.ok(!matches('Café Pilão', 'cafe arroz'));
  assert.equal(searchText(['a']), '');
  assert.equal(href('/produtos', { q: 'café', so: '', pagina: 2 }), '/produtos?q=caf%C3%A9&pagina=2');
  assert.equal(href('/produtos', { q: '' }), '/produtos');
});

test('WhatsApp: percebe número sem DDD ou com dígito faltando', () => {
  for (const ok of ['', '(11) 98765-4321', '5511987654321', '+55 11 98765-4321', '(11) 3456-7890', '+351 912 345 678']) assert.equal(phoneLooksWrong(ok), false, ok);
  for (const bad of ['98765-4321', '(11) 8765-432', '(01) 98765-4321', '11 88765-43210', 'abc']) assert.equal(phoneLooksWrong(bad), true, bad);
});

test('link aberto: conta o fornecedor, não a loja nem a prévia do WhatsApp', withApp({}, async (t) => {
  const { qPath, token } = await openQuote(t);
  const at = () => t.db.prepare('SELECT opened_at FROM invites').get().opened_at;
  await t.req(`/c/${token}`, { headers: { 'user-agent': PHONE } });
  await supplier(t, token, { headers: { 'user-agent': 'WhatsApp/2.23.20' } });
  assert.equal(at(), null);
  assert.equal((await supplier(t, token)).status, 200);
  assert.ok(at());
  assert.match((await t.req(qPath)).text, /Abriu o link em/);
}));

test('não vou cotar: a loja vê o motivo, sai o lembrete, e mandar preços desfaz', withApp({}, async (t) => {
  const { qPath, ids, token } = await openQuote(t);
  assert.match((await t.req(qPath)).text, /Lembrar pelo WhatsApp/);
  const no = () => t.req(`/c/${token}/recusar`, { method: 'POST', auth: false, form: { reason: 'Sem estoque <b>' } });
  assert.match((await no()).location, /ok=recusado$/);
  await no();
  assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM activity WHERE action = 'fornecedor_recusou'").get().c, 1);
  const page = (await t.req(qPath)).text;
  assert.match(page, /Não vai cotar/);
  assert.match(page, /Sem estoque &lt;b&gt;/);
  assert.doesNotMatch(page, /Lembrar pelo WhatsApp/);
  assert.match((await t.req('/cotacoes')).text, /1 não vai cotar/);
  await supplier(t, token, { method: 'POST', form: { [`price[i${ids[0]}]`]: '10,00' } });
  assert.deepEqual(t.db.prepare('SELECT declined_at, decline_reason FROM invites').get(), { declined_at: null, decline_reason: '' });
  await no();
  assert.equal(t.db.prepare('SELECT declined_at FROM invites').get().declined_at, null, 'quem já respondeu não recusa');
  assert.equal((await t.req('/c/nao-existe/recusar', { method: 'POST', auth: false, form: {} })).status, 404);
  t.db.prepare("UPDATE quotes SET status = 'encerrada'").run();
  t.db.prepare('UPDATE invites SET responded_at = NULL').run();
  assert.equal((await no()).status, 409);
}));

test('prazo de um toque: usa o horário de São Paulo e esconde o que já passou', withApp({ now: () => new Date('2026-03-10T22:00:00Z') }, async (t) => {
  const { qPath } = await openQuote(t); // 19h em São Paulo
  const page = (await t.req(qPath)).text;
  assert.doesNotMatch(page, /Hoje às 18h/);
  assert.match(page, /Amanhã ao meio-dia/);
  const set = (atalho) => t.req(`${qPath}/prazo`, { method: 'POST', form: { atalho } });
  const at = () => t.db.prepare('SELECT deadline_at FROM quotes').get().deadline_at;
  assert.match((await set('hoje18')).location, /erro=prazo/);
  assert.equal(at(), null);
  await set('amanha12');
  assert.equal(at(), '2026-03-11 15:00:00');
}));

test('fornecedor repetido: usa o cadastro que já existe', withApp({}, async (t) => {
  const { qPath } = await openQuote(t);
  const n = () => t.db.prepare('SELECT COUNT(*) AS c FROM suppliers').get().c;
  const r = await t.req('/fornecedores', { method: 'POST', form: { name: 'SANTA RITA', phone: '11987654321' } });
  assert.match(r.location, /ok=repetido#fornecedor-\d+$/);
  await t.req(`${qPath}/convites`, { method: 'POST', form: { name: 'santa rita', phone: '1' } });
  assert.equal(n(), 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM invites').get().c, 1);
  assert.equal(t.db.prepare('SELECT phone FROM suppliers').get().phone, '11987654321', 'preenche o que faltava e não troca o que havia');
  t.db.prepare("UPDATE suppliers SET archived_at = datetime('now')").run();
  await t.req('/fornecedores', { method: 'POST', form: { name: 'Santa Rita' } });
  assert.equal(n(), 2);
}));

test('buscas em cotações, produtos, histórico e lojas', withApp({ adminEmails: ['ana@exemplo.com'] }, async (t) => {
  await signup(t.req);
  await signup(t.browser(), 'bia@exemplo.com');
  t.db.prepare("UPDATE users SET shop_name = 'Padaria da Bia' WHERE id = 2").run();
  const { quoteId, qPath } = await quoteWithAnswers(t, t.req, { title: 'Feijão da semana', items: [['Feijão', '2', 'pacote']], answers: [{ supplier: 'Rita', prices: ['5'] }] });
  await t.req('/cotacoes', { method: 'POST', form: { title: 'Limpeza' } });
  await t.req(`${qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
  let page = (await t.req('/cotacoes?q=feijao')).text;
  assert.ok(page.includes(`href="/cotacoes/${quoteId}`));
  assert.doesNotMatch(page, /<b>Limpeza/);
  page = (await t.req('/cotacoes?situacao=abertas')).text;
  assert.ok(!page.includes(`href="/cotacoes/${quoteId}"`) && /Limpeza/.test(page));
  assert.match((await t.req('/cotacoes?q=nada')).text, /Nenhuma cotação encontrada/);

  for (let i = 0; i < 60; i++) await t.req('/produtos', { method: 'POST', form: { name: `Sabão ${i}`, category: 'Limpeza' } });
  const rows = async (u) => ((await t.req(u)).text.match(/class="row prodrow/g) || []).length;
  assert.equal(await rows('/produtos'), 50);
  assert.equal(await rows('/produtos?pagina=2'), 11);
  assert.equal(await rows('/produtos?q=feijao'), 1);
  const p = t.db.prepare("SELECT id FROM products WHERE name = 'Sabão 7'").get().id;
  const save = (volta) => t.req(`/produtos/${p}`, { method: 'POST', form: { name: 'Sabão 7', unit: 'unidade', stock_qty: '1', min_qty: '5', volta } });
  assert.equal((await save('q=sab%C3%A3o&pagina=2&x=1')).location, '/produtos?q=sab%C3%A3o&pagina=2');
  assert.equal((await save('//site.com')).location, '/produtos');
  assert.equal(await rows('/produtos?so=acabando'), 1);

  assert.match((await t.req('/historico?q=rita')).text, /Feijão/);
  assert.match((await t.req('/historico?q=nada')).text, /Nenhum produto encontrado/);
  page = (await t.req('/admin/lojas?q=padaria')).text;
  assert.ok(/bia@exemplo/.test(page) && !page.includes('· ana@exemplo'));
}));

test('meus dados: nome e loja; membro não muda a loja nem repete nome da equipe', withApp({ plansEnabled: false }, async (t) => {
  await signup(t.req);
  await t.req('/conta/dados', { method: 'POST', form: { name: 'Ana Souza', shop_name: 'Mercado Novo' } });
  assert.deepEqual(t.db.prepare('SELECT name, shop_name FROM users').get(), { name: 'Ana Souza', shop_name: 'Mercado Novo' });
  assert.equal((await t.req('/conta/dados', { method: 'POST', form: { name: '', shop_name: 'X' } })).status, 400);
  const m = t.browser();
  await signup(m, 'caio@exemplo.com');
  t.db.prepare("UPDATE users SET owner_id = 1, name = 'Caio', role = 'leitura' WHERE id = 2").run();
  assert.match((await m('/conta/dados', { method: 'POST', form: { name: 'ANA SOUZA' } })).text, /outra pessoa com esse nome/);
  await m('/conta/dados', { method: 'POST', form: { name: 'Caio Lima', shop_name: 'Invasão' } });
  assert.equal(t.db.prepare('SELECT name FROM users WHERE id = 2').get().name, 'Caio Lima');
  assert.equal(t.db.prepare('SELECT shop_name FROM users WHERE id = 1').get().shop_name, 'Mercado Novo');
}));

test('trocar e-mail com envio ligado: pede a senha e só vale depois do link', async () => {
  const sent = [];
  await withApp({ mailTransport: async (m) => { sent.push(m); } }, async (t) => {
    await signup(t.req);
    await signup(t.browser(), 'bia@exemplo.com');
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    sent.length = 0;
    const ask = (email, current = PASS) => t.req('/conta/dados/email', { method: 'POST', form: { email, current } });
    const email = () => t.db.prepare('SELECT email FROM users WHERE id = 1').get().email;
    assert.match((await ask('nova@exemplo.com', 'errada')).text, /senha não confere/);
    assert.match((await ask('bia@exemplo.com')).text, /Já existe uma conta/);
    assert.equal(sent.length, 0);
    assert.match((await ask('Nova@exemplo.com')).location, /ok=enviado/);
    assert.equal(email(), 'ana@exemplo.com');
    assert.equal(sent[0].to, 'nova@exemplo.com');
    const link = /\/email\/trocar\/\S+/.exec(sent[0].text)[0];
    assert.equal((await t.req('/email/trocar/errado', { auth: false })).status, 410);
    assert.equal((await t.req(link, { auth: false })).status, 200);
    assert.equal(email(), 'nova@exemplo.com');
    assert.equal(sent[1].to, 'ana@exemplo.com', 'o e-mail antigo é avisado');
    assert.equal((await t.req(link, { auth: false })).status, 410, 'o link vale uma vez');
  })();
});

test('trocar e-mail sem envio: não vira administrador nem perde a administração', withApp({ adminEmails: ['ana@exemplo.com', 'chefe@exemplo.com'] }, async (t) => {
  await signup(t.req);
  const b = t.browser();
  await signup(b, 'bia@exemplo.com');
  const ask = (req, email) => req('/conta/dados/email', { method: 'POST', form: { email, current: PASS } });
  assert.equal((await ask(b, 'chefe@exemplo.com')).status, 403);
  assert.match((await ask(t.req, 'outra@exemplo.com')).text, /ADMIN_EMAILS/);
  assert.match((await ask(b, 'bia2@exemplo.com')).location, /ok=email/);
  assert.deepEqual(t.db.prepare('SELECT email, email_confirmed_at FROM users WHERE id = 2').get(), { email: 'bia2@exemplo.com', email_confirmed_at: null });
}));

test('aparelho novo: avisa uma vez, e não no primeiro aparelho', async () => {
  const sent = [];
  await withApp({ mailTransport: async (m) => { sent.push(m); } }, async (t) => {
    await signup(t.req, undefined, { 'user-agent': DESK });
    t.db.prepare("UPDATE users SET email_confirmed_at = datetime('now')").run();
    const login = (ua) => t.browser()('/entrar', { method: 'POST', headers: { 'user-agent': ua }, form: { email: 'ana@exemplo.com', password: PASS } });
    const news = () => sent.filter((m) => /aparelho novo/.test(m.subject));
    await login(DESK);
    assert.equal(news().length, 0);
    await login(PHONE);
    await login(PHONE);
    assert.equal(news().length, 1);
    assert.match(news()[0].text, /Safari no iPhone/);
    // Conta de antes desta função: os logins abertos contam como conhecidos.
    t.db.prepare('DELETE FROM known_devices').run();
    await login(DESK);
    assert.equal(news().length, 1);
  })();
});
