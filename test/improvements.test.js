'use strict';
// As melhorias de dezembro: senha esquecida, confirmação de e-mail, prazo, lembrete, repetir cotação,
// lista de produtos, lista colada, planilhas, economia e o painel do admin.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startApp, quoteWithAnswers } = require('./helpers');
const { sendMail } = require('../src/mail/smtp');

const ADMIN = 'chefe@exemplo.com';
const signup = (req, email, shop = 'Mercadinho São Jorge') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' },
});
const linkIn = (text, path) => {
  const m = new RegExp(`https?://[^\\s]+${path}/[A-Za-z0-9_-]+`).exec(text);
  return m && new URL(m[0]).pathname;
};

// Servidor SMTP de mentira, só o bastante para o cliente conversar com ele.
function fakeSmtp({ auth = 'PLAIN LOGIN', rejectAuth = false } = {}) {
  const got = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let data = null;
    let cur = { commands: [] };
    sock.write('220 teste ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data !== null) {
          if (line === '.') { cur.data = data.join('\r\n'); got.push(cur); cur = { commands: [] }; data = null; sock.write('250 ok\r\n'); } else data.push(line);
          continue;
        }
        cur.commands.push(line);
        if (/^EHLO/i.test(line)) sock.write(`250-teste\r\n250 AUTH ${auth}\r\n`);
        else if (/^AUTH PLAIN/i.test(line)) sock.write(rejectAuth ? '535 senha errada\r\n' : '235 ok\r\n');
        else if (/^AUTH LOGIN/i.test(line)) sock.write('334 VXNlcm5hbWU6\r\n');
        else if (/^DATA/i.test(line)) { data = []; sock.write('354 manda\r\n'); } else if (/^QUIT/i.test(line)) { sock.end('221 tchau\r\n'); } else if (cur.commands.at(-2) === 'AUTH LOGIN') sock.write('334 UGFzc3dvcmQ6\r\n');
        else if (cur.commands.at(-3) === 'AUTH LOGIN') sock.write('235 ok\r\n');
        else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    got, port: server.address().port, close: () => new Promise((r) => server.close(r)),
  })));
}

test('cliente SMTP: AUTH PLAIN, AUTH LOGIN e senha recusada', async (t) => {
  const s = await fakeSmtp();
  t.after(() => s.close());
  const opts = { host: '127.0.0.1', port: s.port, security: 'nenhuma', user: 'loja@x.com', pass: 'segredo' };
  await sendMail(opts, { from: 'Cota Fácil <nao@x.com>', to: 'ana@y.com', subject: 'Oi', text: 'Olá, Ana' });
  const plain = s.got[0];
  assert.ok(plain.commands.includes(`AUTH PLAIN ${Buffer.from('\0loja@x.com\0segredo').toString('base64')}`));
  assert.ok(plain.commands.includes('MAIL FROM:<nao@x.com>'));
  assert.ok(plain.commands.includes('RCPT TO:<ana@y.com>'));
  assert.match(plain.data, /^From: =\?UTF-8\?B\?/);

  const l = await fakeSmtp({ auth: 'LOGIN' });
  t.after(() => l.close());
  await sendMail({ ...opts, port: l.port }, { from: 'nao@x.com', to: 'ana@y.com', subject: 'Oi', text: 'x' });
  assert.deepEqual(l.got[0].commands.slice(1, 4), ['AUTH LOGIN', Buffer.from('loja@x.com').toString('base64'), Buffer.from('segredo').toString('base64')]);

  const bad = await fakeSmtp({ rejectAuth: true });
  t.after(() => bad.close());
  await assert.rejects(sendMail({ ...opts, port: bad.port }, { from: 'nao@x.com', to: 'ana@y.com', subject: 'Oi', text: 'x' }),
    /recusou o usuário ou a senha: 535/);
});

test('cadastro com e-mail ligado: só entra depois de confirmar o e-mail', async (t) => {
  const sent = [];
  let clock = new Date('2026-12-10T15:00:00Z');
  const app = await startApp({ mailTransport: (m) => sent.push(m), adminEmails: [ADMIN], now: () => clock });
  t.after(app.close);
  const r = await signup(app.req, 'ana@loja.com');
  assert.equal(r.location, '/confirmar-email');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ana@loja.com');
  assert.match(sent[0].subject, /Confirme seu e-mail/);
  assert.equal((await app.req('/cotacoes')).location, '/confirmar-email');
  assert.match((await app.req('/confirmar-email')).text, /ana@loja\.com/);

  // Pedir de novo logo em seguida espera um minuto.
  assert.equal((await app.req('/confirmar-email/reenviar', { method: 'POST' })).status, 429);
  clock = new Date(clock.getTime() + 61 * 1000);
  assert.equal((await app.req('/confirmar-email/reenviar', { method: 'POST' })).location, '/confirmar-email?ok=enviado');
  assert.equal(sent.length, 2);
  // O primeiro link deixou de valer quando o segundo saiu.
  assert.equal((await app.req(linkIn(sent[0].text, '/email/confirmar'))).status, 410);

  // Trocar o e-mail manda para o endereço novo; o link antigo não confirma o novo.
  clock = new Date(clock.getTime() + 61 * 1000);
  const old = linkIn(sent[1].text, '/email/confirmar');
  assert.equal((await app.req('/confirmar-email/trocar', { method: 'POST', form: { email: 'ana.certa@loja.com' } })).location, '/confirmar-email?ok=trocado');
  assert.equal(sent[2].to, 'ana.certa@loja.com');
  assert.equal((await app.req(old)).status, 410);

  // Abrir o link em outro aparelho (sem login) confirma.
  const other = app.browser();
  const done = await other(linkIn(sent[2].text, '/email/confirmar'));
  assert.equal(done.status, 200);
  assert.match(done.text, /E-mail confirmado/);
  assert.equal((await app.req('/cotacoes')).status, 200);
  assert.equal((await app.req('/confirmar-email')).location, '/cotacoes');
});

test('sem e-mail configurado, o cadastro entra direto e "esqueci a senha" explica o que fazer', async (t) => {
  const app = await startApp({ adminEmails: [ADMIN] });
  t.after(app.close);
  assert.equal((await signup(app.req, 'ana@loja.com')).location, '/cotacoes');
  assert.equal((await app.req('/cotacoes')).status, 200);
  const anon = app.browser();
  assert.match((await anon('/entrar')).text, /Esqueci minha senha/);
  const r = await anon('/esqueci-senha', { method: 'POST', form: { email: 'ana@loja.com' } });
  assert.equal(r.status, 503);
});

test('esqueci minha senha: link por e-mail, uso único, sai dos outros aparelhos', async (t) => {
  const sent = [];
  const app = await startApp({ mailTransport: (m) => sent.push(m), adminEmails: [ADMIN] });
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  await app.req(linkIn(sent[0].text, '/email/confirmar'));
  assert.equal((await app.req('/cotacoes')).status, 200);

  const anon = app.browser();
  // E-mail sem conta: mesma resposta, nada enviado.
  const none = await anon('/esqueci-senha', { method: 'POST', form: { email: 'ninguem@loja.com' } });
  assert.equal(none.status, 200);
  assert.match(none.text, /ninguem@loja\.com/);
  assert.equal(sent.length, 1);

  await anon('/esqueci-senha', { method: 'POST', form: { email: 'ANA@loja.com' } });
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /nova senha/);
  const link = linkIn(sent[1].text, '/nova-senha');
  assert.equal((await anon(link)).status, 200);
  assert.equal((await anon(link, { method: 'POST', form: { password: 'nova-senha-1', password2: 'outra-coisa' } })).status, 400);
  assert.equal((await anon(link, { method: 'POST', form: { password: 'curta', password2: 'curta' } })).status, 400);
  const ok = await anon(link, { method: 'POST', form: { password: 'nova-senha-1', password2: 'nova-senha-1' } });
  assert.equal(ok.location, '/cotacoes?ok=senha');
  assert.match((await anon('/cotacoes?ok=senha')).text, /Senha nova salva/);
  // O aparelho que estava logado com a senha antiga saiu.
  assert.equal((await app.req('/cotacoes')).location, '/entrar');
  assert.equal((await anon(link)).status, 410);
  const login = app.browser();
  assert.equal((await login('/entrar', { method: 'POST', form: { email: 'ana@loja.com', password: 'senha-forte-1' } })).status, 401);
  assert.equal((await login('/entrar', { method: 'POST', form: { email: 'ana@loja.com', password: 'nova-senha-1' } })).location, '/cotacoes');

  // Muitos pedidos seguidos param por um tempo.
  let last;
  for (let i = 0; i < 6; i++) last = await anon('/esqueci-senha', { method: 'POST', form: { email: 'ana@loja.com' } });
  assert.equal(last.status, 429);
});

test('o link de nova senha também confirma o e-mail de quem ainda não confirmou', async (t) => {
  const sent = [];
  const app = await startApp({ mailTransport: (m) => sent.push(m), adminEmails: [ADMIN] });
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  const anon = app.browser();
  await anon('/esqueci-senha', { method: 'POST', form: { email: 'ana@loja.com' } });
  await anon(linkIn(sent[1].text, '/nova-senha'), { method: 'POST', form: { password: 'nova-senha-1', password2: 'nova-senha-1' } });
  assert.equal((await anon('/cotacoes')).status, 200);
});

test('admin: link de nova senha para mandar pelo WhatsApp e marcar e-mail como confirmado', async (t) => {
  const sent = [];
  const app = await startApp({ mailTransport: (m) => sent.push(m), adminEmails: [ADMIN] });
  t.after(app.close);
  const admin = app.browser();
  await signup(admin, ADMIN, 'Central');
  assert.equal((await admin('/cotacoes')).status, 200, 'quem administra não precisa confirmar');
  const ana = app.browser();
  await signup(ana, 'ana@loja.com');
  const shopId = app.db.prepare('SELECT id FROM users WHERE email = ?').get('ana@loja.com').id;

  const lojas = await admin('/admin/lojas');
  assert.match(lojas.text, /e-mail não confirmado/);
  const r = await admin(`/admin/lojas/${shopId}/senha`, { method: 'POST' });
  const link = /\/nova-senha\/[A-Za-z0-9_-]+/.exec(r.text)[0];
  const anon = app.browser();
  await anon(link, { method: 'POST', form: { password: 'nova-senha-1', password2: 'nova-senha-1' } });
  // O link do admin não prova o e-mail: continua pedindo a confirmação.
  assert.equal((await anon('/cotacoes')).location, '/confirmar-email');

  assert.equal((await admin(`/admin/lojas/${shopId}/confirmar-email`, { method: 'POST' })).location, '/admin/lojas?ok=confirmado');
  assert.equal((await anon('/cotacoes')).status, 200);
  assert.equal((await anon(`/admin/lojas/${shopId}/senha`, { method: 'POST' })).status, 404);
});

test('admin: e-mail salvo pela tela, testado num servidor SMTP e apagado', async (t) => {
  const s = await fakeSmtp();
  t.after(() => s.close());
  const app = await startApp({ adminEmails: [ADMIN] });
  t.after(app.close);
  const admin = app.browser();
  await signup(admin, ADMIN, 'Central');
  assert.equal((await admin('/admin/configuracoes/email/testar', { method: 'POST' })).status, 409);
  const bad = await admin('/admin/configuracoes/email', { method: 'POST', form: { mode: 'smtp', host: 'smtp.x.com', port: '465', security: 'ssl', from: 'sem-arroba' } });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Remetente/);
  const form = { mode: 'smtp', host: '127.0.0.1', port: String(s.port), security: 'nenhuma', user: 'loja@x.com', pass: 's3nh4-xyz', from: 'Cota Fácil <nao@x.com>' };
  assert.equal((await admin('/admin/configuracoes/email', { method: 'POST', form })).location, '/admin/configuracoes?ok=email#email');
  // A senha fica guardada cifrada e não volta para a tela.
  assert.doesNotMatch(JSON.stringify(app.db.prepare("SELECT value FROM settings WHERE key = 'email'").get()), /s3nh4-xyz/);
  assert.doesNotMatch((await admin('/admin/configuracoes')).text, /s3nh4-xyz/);
  // Salvar de novo com a senha em branco mantém a senha.
  await admin('/admin/configuracoes/email', { method: 'POST', form: { ...form, pass: '' } });
  const test1 = await admin('/admin/configuracoes/email/testar', { method: 'POST' });
  assert.equal(test1.status, 200);
  assert.match(test1.text, /E-mail de teste enviado/);
  assert.ok(s.got[0].commands.includes(`RCPT TO:<${ADMIN}>`));
  assert.ok(s.got[0].commands.includes(`AUTH PLAIN ${Buffer.from('\0loja@x.com\0s3nh4-xyz').toString('base64')}`));

  // Com o e-mail ligado, conta nova recebe a confirmação pelo servidor configurado.
  const ana = app.browser();
  assert.equal((await signup(ana, 'ana@loja.com')).location, '/confirmar-email');
  assert.ok(s.got[1].commands.includes('RCPT TO:<ana@loja.com>'));

  assert.equal((await admin('/admin/configuracoes/email/apagar', { method: 'POST' })).location, '/admin/configuracoes?ok=email_apagado#email');
  assert.equal((await ana('/cotacoes')).status, 200, 'sem e-mail ligado, ninguém fica preso na confirmação');
});

test('prazo para responder: aparece no convite, fecha o link e libera o lembrete', async (t) => {
  let clock = new Date('2026-12-10T15:00:00Z'); // 12:00 em São Paulo
  const app = await startApp({ now: () => clock });
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  const qPath = (await app.req('/cotacoes', { method: 'POST', form: { title: 'Semana' } })).location;
  await app.req(`${qPath}/itens/novo`, { method: 'POST', form: { name: 'Café', qty: '10', unit: 'pacote' } });
  await app.req(`${qPath}/convites`, { method: 'POST', form: { name: 'Bom Preço', phone: '11999990000' } });
  await app.req(`${qPath}/convites`, { method: 'POST', form: { name: 'Atacadão', phone: '11999990001' } });

  assert.equal((await app.req(`${qPath}/prazo`, { method: 'POST', form: { deadline: '2026-12-10T11:00' } })).location, `${qPath}?erro=prazo#prazo`);
  assert.equal((await app.req(`${qPath}/prazo`, { method: 'POST', form: { deadline: '2026-12-11T18:00' } })).location, `${qPath}?ok=prazo`);
  const page = (await app.req(qPath)).text;
  assert.match(page, /sexta, 11\/12 às 18:00/);
  assert.match(page, /Prazo para responder: sexta, 11\/12 às 18:00\./);
  assert.match(page, /Lembrar pelo WhatsApp/);

  const quoteId = Number(qPath.split('/').pop());
  const [a, b] = app.db.prepare('SELECT token FROM invites WHERE quote_id = ? ORDER BY id').all(quoteId);
  const itemId = app.db.prepare('SELECT id FROM items WHERE quote_id = ?').get(quoteId).id;
  const supplier = app.browser();
  assert.match((await supplier(`/c/${a.token}`, { auth: false })).text, /11\/12 às 18:00/);
  assert.equal((await supplier(`/c/${a.token}`, { method: 'POST', auth: false, form: { [`price[i${itemId}]`]: '14,90' } })).status, 302);
  // Só quem não respondeu recebe lembrete.
  assert.equal((await app.req(qPath)).text.match(/Lembrar pelo WhatsApp/g).length, 1);

  clock = new Date('2026-12-11T21:00:01Z');
  const late = await supplier(`/c/${b.token}`, { method: 'POST', auth: false, form: { [`price[i${itemId}]`]: '13,90' } });
  assert.equal(late.status, 409);
  assert.match(late.text, /O prazo para responder terminou/);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS c FROM prices').get().c, 1);
  assert.doesNotMatch((await app.req(qPath)).text, /Lembrar pelo WhatsApp/);

  // Tirar o prazo reabre o link.
  await app.req(`${qPath}/prazo`, { method: 'POST', form: { acao: 'tirar' } });
  assert.equal((await supplier(`/c/${b.token}`, { method: 'POST', auth: false, form: { [`price[i${itemId}]`]: '13,90' } })).status, 302);
});

test('repetir cotação: mesma lista, com ou sem os mesmos fornecedores, e respeita o limite do plano', async (t) => {
  const app = await startApp();
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  const { qPath, quoteId } = await quoteWithAnswers(app, app.req, {
    title: 'Semana', items: [['Café', 10, 'pacote'], ['Arroz', 5, 'pacote']], answers: [{ supplier: 'Bom Preço', prices: ['14,90', '22,00'] }],
  });
  const r = await app.req(`${qPath}/repetir`, { method: 'POST', form: { fornecedores: 'on' } });
  const newId = Number(/^\/cotacoes\/(\d+)\?ok=repetida$/.exec(r.location)[1]);
  assert.notEqual(newId, quoteId);
  const q = app.db.prepare('SELECT title, status FROM quotes WHERE id = ?').get(newId);
  assert.deepEqual({ ...q }, { title: 'Semana (nova)', status: 'aberta' });
  assert.deepEqual(app.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ? ORDER BY position').all(newId).map((x) => ({ ...x })),
    [{ name: 'Café', qty: 10, unit: 'pacote' }, { name: 'Arroz', qty: 5, unit: 'pacote' }]);
  const oldTok = app.db.prepare('SELECT token FROM invites WHERE quote_id = ?').get(quoteId).token;
  const inv = app.db.prepare('SELECT token, responded_at FROM invites WHERE quote_id = ?').all(newId);
  assert.equal(inv.length, 1);
  assert.notEqual(inv[0].token, oldTok);
  assert.equal(inv[0].responded_at, null);
  assert.match((await app.req(r.location)).text, /Cotação nova criada com a mesma lista/);

  const r2 = await app.req(`${qPath}/repetir`, { method: 'POST', form: {} });
  const id2 = Number(/^\/cotacoes\/(\d+)/.exec(r2.location)[1]);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS c FROM invites WHERE quote_id = ?').get(id2).c, 0);

  let last;
  for (let i = 0; i < 20; i++) {
    last = await app.req(`${qPath}/repetir`, { method: 'POST', form: {} });
    if (last.location.startsWith('/planos')) break;
  }
  assert.equal(last.location, '/planos?motivo=limite');
});

test('lista colada e lista de produtos salva', async (t) => {
  const app = await startApp();
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  const qPath = (await app.req('/cotacoes', { method: 'POST', form: { title: 'Semana' } })).location;
  const quoteId = Number(qPath.split('/').pop());
  assert.equal((await app.req(`${qPath}/itens/colar`, { method: 'POST', form: { lista: '\n\n' } })).location, `${qPath}?erro=lista`);
  const r = await app.req(`${qPath}/itens/colar`, { method: 'POST', form: { lista: '20 pacotes de Café\n2 kg de queijo\nDetergente' } });
  assert.equal(r.location, `${qPath}?ok=importados&n=3`);
  assert.deepEqual(app.db.prepare('SELECT name, qty, unit FROM items WHERE quote_id = ? ORDER BY position').all(quoteId).map((x) => ({ ...x })), [
    { name: 'Café', qty: 20, unit: 'pacote' }, { name: 'queijo', qty: 2, unit: 'kg' }, { name: 'Detergente', qty: 1, unit: 'unidade' },
  ]);
  assert.match((await app.req(r.location)).text, /3 itens adicionados da lista colada/);

  // Os produtos ficaram salvos na lista da loja.
  const prods = (await app.req('/produtos')).text;
  assert.match(prods, /Café/);
  assert.match(prods, /Detergente/);
  await app.req('/produtos', { method: 'POST', form: { name: 'Sabão em pó', qty: '6', unit: 'caixa' } });
  const sabao = app.db.prepare("SELECT id FROM products WHERE name = 'Sabão em pó'").get().id;
  const cafe = app.db.prepare("SELECT id FROM products WHERE name = 'Café'").get().id;

  // Na cotação nova, a lista mostra o que ainda não está nela e adiciona com a quantidade escolhida.
  const q2 = (await app.req('/cotacoes', { method: 'POST', form: { title: 'Outra' } })).location;
  const q2id = Number(q2.split('/').pop());
  await app.req(`${q2}/itens/novo`, { method: 'POST', form: { name: 'Detergente', qty: '3', unit: 'unidade' } });
  const page = (await app.req(q2)).text;
  assert.match(page, /Sabão em pó/);
  assert.doesNotMatch(page.split('id="produtos"')[1].split('</details>')[0], /Detergente/);
  const add = await app.req(`${q2}/itens/da-lista`, { method: 'POST', form: [['pick', String(sabao)], ['pick', String(cafe)], [`qty[p${sabao}]`, '12'], [`qty[p${cafe}]`, '']] });
  assert.equal(add.location, `${q2}?ok=adicionados&n=2`);
  assert.deepEqual(app.db.prepare('SELECT name, qty FROM items WHERE quote_id = ? ORDER BY position').all(q2id).map((x) => `${x.name}:${x.qty}`),
    ['Detergente:3', 'Sabão em pó:12', 'Café:20']);
  assert.equal((await app.req(`${q2}/itens/da-lista`, { method: 'POST', form: {} })).location, `${q2}?erro=nada`);

  // Editar com o nome de outro produto junta os dois; excluir tira da lista.
  await app.req(`/produtos/${sabao}`, { method: 'POST', form: { name: 'Café', qty: '30', unit: 'pacote' } });
  assert.deepEqual(app.db.prepare("SELECT id, qty FROM products WHERE name = 'Café'").all().map((x) => ({ ...x })), [{ id: sabao, qty: 30 }]);
  await app.req(`/produtos/${sabao}/excluir`, { method: 'POST' });
  assert.equal(app.db.prepare("SELECT COUNT(*) AS c FROM products WHERE name = 'Café'").get().c, 0);

  // A lista de outra loja não aparece.
  const other = app.browser();
  await signup(other, 'bia@loja.com', 'Outra loja');
  assert.doesNotMatch((await other('/produtos')).text, /Detergente/);
  assert.equal((await other(`${q2}/itens/da-lista`, { method: 'POST', form: { pick: String(cafe) } })).status, 404);
});

test('planilhas: comparação e histórico em CSV, economia do mês', async (t) => {
  const app = await startApp();
  t.after(app.close);
  await signup(app.req, 'ana@loja.com');
  const { qPath } = await quoteWithAnswers(app, app.req, {
    title: 'Semana', items: [['Café', 10, 'pacote'], ['Arroz', 2, 'pacote']],
    answers: [{ supplier: 'Bom Preço', prices: ['14,00', '24,00'] }, { supplier: 'Atacadão', prices: ['16,00', '23,00'] }, { supplier: '=Malicioso', prices: ['19,00', null] }],
  });
  const csv = await fetch(`${app.base}${qPath}/comparacao.csv`, { headers: { cookie: await cookieOf(app) } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="[a-z-]*semana\.csv"/);
  const bytes = Buffer.from(await csv.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const body = bytes.toString('utf8');
  assert.match(body, /Café;10;pacote;14,00;16,00;19,00;Bom Preço;14,00;140,00/);
  assert.match(body, /'=Malicioso/);

  await app.req(`${qPath}/status`, { method: 'POST', form: { status: 'encerrada' } });
  const hist = await (await fetch(`${app.base}/historico.csv`, { headers: { cookie: await cookieOf(app) } })).text();
  assert.match(hist, /Data;Cotação;Produto;Unidade;Quantidade;Fornecedor;Preço;Comprado/);
  assert.match(hist, /;Semana;Café;pacote;10;Bom Preço;14,00;sim/);

  const eco = (await app.req('/economia')).text;
  // Café: média 16,33, pagou 14,00, x10 = 23,33. Arroz: média 23,50, pagou 23,00, x2 = 1,00.
  assert.match(eco, /R\$\s?24,33/);
  assert.match(eco, /Semana/);
  assert.equal((await app.req('/economia?mes=2099-01')).status, 200);
  assert.equal((await app.browser()('/historico.csv')).location, '/entrar');
});

// O helper guarda o cookie dentro do "navegador"; para baixar arquivos usamos um login novo.
async function cookieOf(app) {
  const res = await fetch(`${app.base}/entrar`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ana@loja.com', password: 'senha-forte-1' }).toString(),
  });
  return res.headers.get('set-cookie').split(';')[0];
}

test('painel do admin: contas novas por dia, lojas no Pro e Pix recebidos', async (t) => {
  const app = await startApp({ adminEmails: [ADMIN] });
  t.after(app.close);
  const admin = app.browser();
  await signup(admin, ADMIN, 'Central');
  await signup(app.browser(), 'ana@loja.com', 'Mercadinho da Ana');
  await signup(app.browser(), 'bia@loja.com', 'Empório da Bia');
  const ana = app.db.prepare('SELECT id FROM users WHERE email = ?').get('ana@loja.com').id;
  await admin(`/admin/lojas/${ana}/plano`, { method: 'POST', form: { plan: 'pro', days: '30' } });
  app.db.prepare(`INSERT INTO payments (account_id, provider, txid, plan, amount_cents, days, status, paid_at, expires_at)
    VALUES (?, 'efi', 'tx1', 'pro', 2990, 30, 'paga', datetime('now'), datetime('now', '+1 hour'))`).run(ana);
  const page = (await admin('/admin')).text;
  assert.match(page, /Contas novas por dia/);
  assert.match(page, /3 lojas novas nos últimos 30 dias/);
  assert.match(page, /Mercadinho da Ana/);
  assert.match(page, /R\$\s?29,90/);
  assert.match(page, /Lojas no Pro/);
});

// SSL (porta 465) e STARTTLS (porta 587) com um certificado gerado na hora. Sem openssl, o teste é pulado.
function selfSigned() {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cotafacil-smtp-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
      '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
    return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const pem = selfSigned();

function tlsSmtp({ key, cert }, mode) {
  const tls = require('node:tls');
  const got = [];
  const serve = (sock, secure) => {
    let buf = '';
    let data = null;
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data !== null) { if (line === '.') { got.push({ secure, data: data.join('\r\n') }); data = null; sock.write('250 ok\r\n'); } else data.push(line); continue; }
        got.push({ secure, line });
        if (/^EHLO/i.test(line)) sock.write(secure ? '250-teste\r\n250 AUTH PLAIN\r\n' : '250-teste\r\n250 STARTTLS\r\n');
        else if (/^STARTTLS/i.test(line)) {
          sock.write('220 vai\r\n');
          sock.off('data', onData);
          const up = new tls.TLSSocket(sock, { isServer: true, key, cert });
          serve(up, true);
          return;
        } else if (/^AUTH/i.test(line)) sock.write('235 ok\r\n');
        else if (/^DATA/i.test(line)) { data = []; sock.write('354 manda\r\n'); } else if (/^QUIT/i.test(line)) sock.end('221 tchau\r\n');
        else sock.write('250 ok\r\n');
      }
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  };
  const server = mode === 'ssl'
    ? tls.createServer({ key, cert }, (s) => { s.write('220 teste\r\n'); serve(s, true); })
    : net.createServer((s) => { s.write('220 teste\r\n'); serve(s, false); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    got, port: server.address().port, close: () => new Promise((r) => server.close(r)),
  })));
}

test('cliente SMTP: conexão segura por SSL e por STARTTLS', { skip: !pem && 'openssl não está instalado' }, async (t) => {
  const msg = { from: 'nao@x.com', to: 'ana@y.com', subject: 'Oi', text: 'Olá' };
  for (const mode of ['ssl', 'starttls']) {
    const s = await tlsSmtp(pem, mode);
    t.after(() => s.close());
    const opts = { host: '127.0.0.1', port: s.port, security: mode, user: 'u@x.com', pass: 'p', tls: { ca: pem.cert, servername: 'localhost' } };
    await sendMail(opts, msg);
    const auth = s.got.find((g) => /^AUTH/.test(g.line || ''));
    assert.equal(auth.secure, true, `${mode}: a senha só vai depois da conexão segura`);
    assert.ok(s.got.some((g) => g.data && g.secure));
    // Certificado que não confere é recusado.
    await assert.rejects(sendMail({ ...opts, tls: {} }, msg), /(conectar|conexão segura)/);
  }
  // Servidor sem STARTTLS: explica o que fazer.
  const plain = await fakeSmtp();
  t.after(() => plain.close());
  await assert.rejects(sendMail({ host: '127.0.0.1', port: plain.port, security: 'starttls' }, msg), /não oferece STARTTLS/);
});
