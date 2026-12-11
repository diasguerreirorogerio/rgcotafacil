'use strict';
// Área de administração: quem entra, planos configuráveis, cobrança da Efí salva pela tela e lojas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { startApp } = require('./helpers');
const { seal, open, keyFor, SecretUnreadable } = require('../src/core/secret');
const { parsePlanForm } = require('../src/settings');

const signup = (req, email, shop = 'Mercadinho São Jorge') => req('/cadastro', {
  method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' },
});

const PLAN_FORM = {
  plans_enabled: 'on', renew_days: '3', charge_minutes: '30',
  'gratis[label]': 'Básico', 'gratis[quotes]': '2', 'gratis[users]': '1',
  'pro[label]': 'Premium', 'pro[price]': '59,90', 'pro[days]': '31', 'pro[quotes]': '', 'pro[users]': '8',
};

function fakeProvider() {
  const created = [];
  return {
    created,
    name: 'fake', label: 'Fake',
    async createCharge({ txid, amountCents }) { created.push({ txid, amountCents }); return { copiaECola: `pix-${txid}`, qrImage: '' }; },
    async getCharge() { return { state: 'pendente' }; },
  };
}

// Certificado de teste (falso), gerado na hora. Sem openssl, os testes que precisam dele são pulados.
let certCache;
function testCert(password = '') {
  if (certCache && certCache[password]) return certCache[password];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cotafacil-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=teste',
      '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', path.join(dir, 'k.pem'), '-in', path.join(dir, 'c.pem'),
      '-out', path.join(dir, 'c.p12'), '-passout', `pass:${password}`], { stdio: 'ignore' });
    certCache = { ...certCache, [password]: fs.readFileSync(path.join(dir, 'c.p12')).toString('base64') };
    return certCache[password];
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const noOpenssl = !testCert() && 'openssl não está instalado';

function fakeEfi() {
  const calls = [];
  const transport = async (r) => {
    calls.push(r);
    if (r.path === '/oauth/token') return { status: 200, json: { access_token: 'tok', expires_in: 3600 } };
    if (r.method === 'PUT' && r.path.startsWith('/v2/webhook/')) return { status: 200, json: {} };
    if (r.method === 'PUT' && r.path.startsWith('/v2/cob/')) return { status: 201, json: { pixCopiaECola: '000201teste' } };
    return { status: 404, json: { mensagem: 'não simulado' } };
  };
  return { calls, transport };
}

test('segredos: cifra, decifra e recusa chave errada', () => {
  const key = crypto.randomBytes(32);
  const box = seal({ clientSecret: 's3gr3d0' }, key);
  assert.doesNotMatch(box, /s3gr3d0/);
  assert.deepEqual(open(box, key), { clientSecret: 's3gr3d0' });
  assert.deepEqual(open('', key), {});
  assert.throws(() => open(box, crypto.randomBytes(32)), SecretUnreadable);
  assert.throws(() => open('v1.lixo', key), SecretUnreadable);
});

test('chave: vem do CONFIG_SECRET ou de um arquivo ao lado do banco, criado uma vez', () => {
  assert.deepEqual(keyFor({ secret: 'abc' }), keyFor({ secret: 'abc' }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cotafacil-chave-'));
  try {
    const dbPath = path.join(dir, 'cotafacil.db');
    const k1 = keyFor({ dbPath });
    const k2 = keyFor({ dbPath });
    assert.equal(k1.length, 32);
    assert.deepEqual(k1, k2);
    const file = path.join(dir, '.chave-config');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formulário de planos: confere os números e aceita em branco como sem limite', () => {
  const nested = (form) => {
    const o = { gratis: {}, pro: {} };
    for (const [k, v] of Object.entries(form)) {
      const m = k.match(/^(gratis|pro)\[(\w+)\]$/);
      if (m) o[m[1]][m[2]] = v; else o[k] = v;
    }
    return o;
  };
  const ok = parsePlanForm(nested(PLAN_FORM));
  assert.deepEqual(ok.value.pro, { label: 'Premium', priceCents: 5990, days: 31, quotesPerMonth: null, users: 8 });
  assert.deepEqual(ok.value.gratis, { label: 'Básico', quotesPerMonth: 2, users: 1 });
  assert.equal(ok.value.plansEnabled, true);
  assert.equal(parsePlanForm(nested({ ...PLAN_FORM, 'pro[price]': '0,01' })).value.pro.priceCents, 1);
  assert.match(parsePlanForm(nested({ ...PLAN_FORM, 'pro[price]': '0,00' })).error, /Preço.*R\$ 0,01/);
  assert.match(parsePlanForm(nested({ ...PLAN_FORM, 'pro[price]': '10.000,01' })).error, /Preço/);
  assert.match(parsePlanForm(nested({ ...PLAN_FORM, 'gratis[users]': '0' })).error, /Acessos/);
  assert.match(parsePlanForm(nested({ ...PLAN_FORM, 'gratis[quotes]': 'muitas' })).error, /Cotações/);
  assert.match(parsePlanForm(nested({ ...PLAN_FORM, 'pro[label]': 'básico' })).error, /nomes diferentes/);
  assert.equal(parsePlanForm(nested({ ...PLAN_FORM, plans_enabled: undefined })).value.plansEnabled, false);
});

test('só o administrador entra: o primeiro dono, ou quem está em ADMIN_EMAILS', async () => {
  const t = await startApp();
  try {
    await signup(t.req, 'dono@exemplo.com');
    let r = await t.req('/cotacoes');
    assert.match(r.text, /href="\/admin"/);
    assert.equal((await t.req('/admin')).status, 200);

    const outro = t.browser();
    await signup(outro, 'outra@exemplo.com', 'Outra Loja');
    r = await outro('/cotacoes');
    assert.doesNotMatch(r.text, /href="\/admin"/);
    for (const p of ['/admin', '/admin/configuracoes', '/admin/lojas']) assert.equal((await outro(p)).status, 404);
    r = await outro('/admin/configuracoes/planos', { method: 'POST', form: PLAN_FORM });
    assert.equal(r.status, 404);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM settings").get().c, 0);

    const anon = t.browser();
    assert.equal((await anon('/admin')).location, '/entrar');
  } finally { await t.close(); }

  const t2 = await startApp({ adminEmails: ['Outra@Exemplo.com'] });
  try {
    await signup(t2.req, 'dono@exemplo.com');
    assert.equal((await t2.req('/admin')).status, 404);
    const outra = t2.browser();
    await signup(outra, 'outra@exemplo.com', 'Outra Loja');
    assert.equal((await outra('/admin')).status, 200);
  } finally { await t2.close(); }
});

test('planos salvos na tela valem na hora: nomes, limite, acessos e preço do Pix', async () => {
  const provider = fakeProvider();
  const t = await startApp({ billingProvider: provider });
  try {
    await signup(t.req, 'dono@exemplo.com');
    let r = await t.req('/admin/configuracoes');
    assert.match(r.text, /Ainda valem os valores do arquivo \.env/);
    assert.match(r.text, /value="39,90"/);

    r = await t.req('/admin/configuracoes/planos', { method: 'POST', form: PLAN_FORM });
    assert.equal(r.status, 303);
    r = await t.req('/admin/configuracoes?ok=planos');
    assert.match(r.text, /Planos salvos/);
    assert.match(r.text, /value="59,90"/);

    r = await t.req('/planos');
    assert.match(r.text, /Básico/);
    assert.match(r.text, /Premium/);
    assert.match(r.text, /R\$ 59,90/);
    assert.match(r.text, /por 31 dias/);
    assert.match(r.text, /2 cotações por mês/);
    assert.match(r.text, /Até 8 acessos/);

    // O Grátis agora permite 2 cotações por mês.
    for (let i = 0; i < 2; i++) assert.match((await t.req('/cotacoes', { method: 'POST', form: { title: `C${i}` } })).location, /^\/cotacoes\/\d+$/);
    assert.equal((await t.req('/cotacoes', { method: 'POST', form: { title: 'C3' } })).location, '/planos?motivo=limite');

    // O Pix sai com o preço novo.
    r = await t.req('/planos/assinar', { method: 'POST' });
    assert.equal(r.status, 303);
    assert.equal(provider.created[0].amountCents, 5990);
    const pay = t.db.prepare('SELECT days, amount_cents, expires_at, created_at FROM payments').get();
    assert.equal(pay.days, 31);
    assert.equal(pay.amount_cents, 5990);

    // Voltar ao .env.
    r = await t.req('/admin/configuracoes/planos/padrao', { method: 'POST' });
    assert.equal(r.status, 303);
    assert.match((await t.req('/planos')).text, /R\$ 39,90/);
  } finally { await t.close(); }
});

test('desligar os limites pela tela libera tudo; erro no formulário não salva nada', async () => {
  const t = await startApp();
  try {
    await signup(t.req, 'dono@exemplo.com');
    let r = await t.req('/admin/configuracoes/planos', { method: 'POST', form: { ...PLAN_FORM, 'pro[price]': 'caro' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /Preço do Premium/);
    assert.match(r.text, /value="caro"/);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM settings').get().c, 0);

    const form = { ...PLAN_FORM, 'gratis[quotes]': '1' };
    delete form.plans_enabled;
    await t.req('/admin/configuracoes/planos', { method: 'POST', form });
    for (let i = 0; i < 3; i++) assert.match((await t.req('/cotacoes', { method: 'POST', form: { title: `C${i}` } })).location, /^\/cotacoes\/\d+$/);
    assert.match((await t.req('/planos')).text, /Sem limites/);
  } finally { await t.close(); }
});

test('lojas: o administrador dá dias de Pro, Pro sem vencimento e volta ao Grátis', async () => {
  const t = await startApp({ now: () => new Date('2026-12-11T15:00:00Z') });
  try {
    await signup(t.req, 'dono@exemplo.com');
    const outra = t.browser();
    await signup(outra, 'outra@exemplo.com', 'Outra Loja');
    const id = t.db.prepare("SELECT id FROM users WHERE email = 'outra@exemplo.com'").get().id;
    let r = await t.req('/admin/lojas');
    assert.match(r.text, /Outra Loja/);

    await t.req(`/admin/lojas/${id}/plano`, { method: 'POST', form: { acao: 'pro_dias', dias: '10' } });
    assert.equal(t.db.prepare('SELECT plan, current_period_end, source FROM subscriptions WHERE account_id = ?').get(id).current_period_end, '2026-12-21 15:00:00');
    await t.req(`/admin/lojas/${id}/plano`, { method: 'POST', form: { acao: 'pro_dias', dias: '10' } });
    assert.equal(t.db.prepare('SELECT current_period_end FROM subscriptions WHERE account_id = ?').get(id).current_period_end, '2026-12-31 15:00:00');
    r = await t.req('/admin/lojas?ok=loja');
    assert.match(r.text, /até 31\/12\/2026/);

    await t.req(`/admin/lojas/${id}/plano`, { method: 'POST', form: { acao: 'pro_sem_fim' } });
    assert.match((await t.req('/admin/lojas')).text, /sem vencimento/);
    await t.req(`/admin/lojas/${id}/plano`, { method: 'POST', form: { acao: 'gratis' } });
    assert.equal(t.db.prepare('SELECT plan FROM subscriptions WHERE account_id = ?').get(id).plan, 'gratis');

    // Acesso extra (não é dono de loja) não aparece nem pode ser alterado.
    assert.equal((await t.req('/admin/lojas/9999/plano', { method: 'POST', form: { acao: 'gratis' } })).status, 404);
  } finally { await t.close(); }
});

test('cobrança da Efí pela tela: segredos cifrados, nunca mostrados, e o Pix passa a usar a Efí', { skip: noOpenssl }, async () => {
  const efi = fakeEfi();
  const t = await startApp({ efiTransport: efi.transport, publicUrl: 'https://cota.exemplo.com.br' });
  try {
    await signup(t.req, 'dono@exemplo.com');
    let r = await t.req('/admin/configuracoes');
    assert.match(r.text, /Desligada/);
    assert.match(r.text, /https:\/\/cota\.exemplo\.com\.br\/cobranca\/efi/);

    // Faltando dados, salva mas a cobrança fica desligada e diz o que falta.
    r = await t.req('/admin/configuracoes/pix', { method: 'POST', form: { mode: 'efi', ambiente: 'homologacao', client_id: 'Client_Id_abc' } });
    assert.equal(r.status, 303);
    r = await t.req('/admin/configuracoes');
    assert.match(r.text, /Cobrança desligada até preencher: Client Secret, certificado \.p12, chave Pix/);

    r = await t.req('/admin/configuracoes/pix', {
      method: 'POST',
      form: { mode: 'efi', ambiente: 'homologacao', client_secret: 'Client_Secret_xyz', cert: testCert(), cert_name: 'homologacao.p12', pix_key: 'pix@exemplo.com' },
    });
    assert.equal(r.status, 303);
    r = await t.req('/admin/configuracoes?ok=pix');
    assert.match(r.text, /Ligada/);
    assert.match(r.text, /Efí Pix \(homologação\)/);
    assert.match(r.text, /Já enviado: homologacao\.p12/);
    assert.match(r.text, /gravado; deixe em branco para manter/);
    for (const secret of ['Client_Id_abc', 'Client_Secret_xyz', testCert().slice(0, 40)]) {
      assert.doesNotMatch(r.text, new RegExp(secret.replace(/[+/]/g, '.')));
    }
    const row = t.db.prepare("SELECT value FROM settings WHERE key = 'efi'").get().value;
    assert.doesNotMatch(row, /Client_Secret_xyz|Client_Id_abc/);
    assert.match(row, /pix@exemplo\.com/);

    // Testar: pede token e cadastra o aviso com a senha gerada pelo sistema.
    r = await t.req('/admin/configuracoes/pix/testar', { method: 'POST' });
    assert.equal(r.status, 200);
    assert.match(r.text, /Tudo certo/);
    const hook = efi.calls.find((c) => c.path.startsWith('/v2/webhook/'));
    assert.equal(hook.path, `/v2/webhook/${encodeURIComponent('pix@exemplo.com')}`);
    const url = new URL(hook.body.webhookUrl);
    assert.equal(url.origin + url.pathname, 'https://cota.exemplo.com.br/cobranca/efi');
    assert.ok(url.searchParams.get('hmac').length >= 24);
    assert.doesNotMatch(r.text, new RegExp(url.searchParams.get('hmac')));
    const token = efi.calls.find((c) => c.path === '/oauth/token');
    assert.equal(token.headers.authorization, `Basic ${Buffer.from('Client_Id_abc:Client_Secret_xyz').toString('base64')}`);

    // O aviso só é aceito com essa senha.
    const okHook = await t.req(`/cobranca/efi?hmac=${url.searchParams.get('hmac')}&ignorar=`, { method: 'POST', json: { pix: [] } });
    assert.equal(okHook.status, 200);
    assert.equal((await t.req('/cobranca/efi?hmac=errada', { method: 'POST', json: { pix: [] } })).status, 403);

    // Assinar gera o Pix pela Efí configurada na tela.
    r = await t.req('/planos/assinar', { method: 'POST' });
    assert.equal(r.status, 303);
    assert.ok(efi.calls.some((c) => c.method === 'PUT' && c.path.startsWith('/v2/cob/')));

    // Salvar de novo sem os segredos mantém os gravados.
    await t.req('/admin/configuracoes/pix', { method: 'POST', form: { mode: 'efi', ambiente: 'homologacao', pix_key: 'pix@exemplo.com' } });
    assert.match((await t.req('/admin/configuracoes')).text, /Ligada/);

    // Trocar para produção apaga credenciais e certificado do outro ambiente.
    r = await t.req('/admin/configuracoes/pix', { method: 'POST', form: { mode: 'efi', ambiente: 'producao', pix_key: 'pix@exemplo.com' } });
    assert.match(r.location, /ok=ambiente/);
    r = await t.req('/admin/configuracoes');
    assert.match(r.text, /Cobrança desligada até preencher: Client ID, Client Secret, certificado \.p12/);

    // Apagar volta ao .env (aqui, sem cobrança).
    await t.req('/admin/configuracoes/pix/apagar', { method: 'POST' });
    assert.equal(t.db.prepare("SELECT COUNT(*) AS c FROM settings WHERE key = 'efi'").get().c, 0);
  } finally { await t.close(); }
});

test('certificado: senha errada ou arquivo que não é .p12 são recusados', { skip: noOpenssl }, async () => {
  const t = await startApp();
  try {
    await signup(t.req, 'dono@exemplo.com');
    const base = { mode: 'efi', ambiente: 'homologacao', client_id: 'a', client_secret: 'b', pix_key: 'k' };
    let r = await t.req('/admin/configuracoes/pix', { method: 'POST', form: { ...base, cert: testCert('segredo'), cert_password: 'errada' } });
    assert.equal(r.status, 400);
    assert.match(r.text, /O certificado não abriu/);
    assert.doesNotMatch(r.text, /value="errada"/);
    r = await t.req('/admin/configuracoes/pix', { method: 'POST', form: { ...base, cert: Buffer.from('não é certificado').toString('base64') } });
    assert.equal(r.status, 400);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM settings').get().c, 0);

    r = await t.req('/admin/configuracoes/pix', { method: 'POST', form: { ...base, cert: testCert('segredo'), cert_password: 'segredo' } });
    assert.equal(r.status, 303);
    assert.match((await t.req('/admin/configuracoes')).text, /Ligada/);
  } finally { await t.close(); }
});

test('testar sem cobrança ligada avisa; sem https não cadastra o aviso', { skip: noOpenssl }, async () => {
  const efi = fakeEfi();
  const t = await startApp({ efiTransport: efi.transport });
  try {
    await signup(t.req, 'dono@exemplo.com');
    let r = await t.req('/admin/configuracoes/pix/testar', { method: 'POST' });
    assert.equal(r.status, 409);
    assert.match(r.text, /não está ligada/);
    await t.req('/admin/configuracoes/pix', {
      method: 'POST', form: { mode: 'efi', ambiente: 'homologacao', client_id: 'a', client_secret: 'b', cert: testCert(), pix_key: 'k' },
    });
    r = await t.req('/admin/configuracoes/pix/testar', { method: 'POST' });
    assert.match(r.text, /só pode ser cadastrado com o sistema em https/);
    assert.equal(efi.calls.filter((c) => c.path.startsWith('/v2/webhook/')).length, 0);
  } finally { await t.close(); }
});
