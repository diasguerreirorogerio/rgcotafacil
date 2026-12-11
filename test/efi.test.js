'use strict';
// A Efí é simulada: nenhum teste chama a API de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');
const { efiProvider, efiConfigFromEnv } = require('../src/billing/efi');

const cfg = {
  sandbox: true, clientId: 'id', clientSecret: 'segredo', certPath: '', certPassword: '', pixKey: 'chave-pix',
  webhookHmac: 'h'.repeat(32), webhookIps: [],
};

function fakeEfi(handlers) {
  const calls = [];
  const transport = async (r) => {
    calls.push(r);
    const key = `${r.method} ${r.path.replace(/\/[a-z0-9]{26,35}$/, '/:txid')}`;
    const h = handlers[key];
    if (!h) return { status: 404, json: { mensagem: 'não simulado' } };
    return typeof h === 'function' ? h(r) : h;
  };
  return { transport, calls };
}

const TOKEN = { status: 200, json: { access_token: 'tok', token_type: 'Bearer', expires_in: 3600 } };

test('lê a configuração do ambiente e diz o que falta', () => {
  assert.throws(() => efiConfigFromEnv({ EFI_CLIENT_ID: 'x' }), /EFI_CLIENT_SECRET, EFI_CERT_PATH, EFI_PIX_KEY, EFI_WEBHOOK_HMAC/);
  assert.throws(() => efiConfigFromEnv({
    EFI_CLIENT_ID: 'a', EFI_CLIENT_SECRET: 'b', EFI_CERT_PATH: 'c', EFI_PIX_KEY: 'd', EFI_WEBHOOK_HMAC: 'curto',
  }), /24 caracteres/);
  const c = efiConfigFromEnv({
    EFI_CLIENT_ID: 'a', EFI_CLIENT_SECRET: 'b', EFI_CERT_PATH: 'c', EFI_PIX_KEY: 'd', EFI_WEBHOOK_HMAC: 'x'.repeat(30), EFI_WEBHOOK_IPS: '34.193.116.226, 1.2.3.4',
  });
  assert.equal(c.sandbox, true);
  assert.deepEqual(c.webhookIps, ['34.193.116.226', '1.2.3.4']);
  assert.equal(efiConfigFromEnv({
    EFI_CLIENT_ID: 'a', EFI_CLIENT_SECRET: 'b', EFI_CERT_PATH: 'c', EFI_PIX_KEY: 'd', EFI_WEBHOOK_HMAC: 'x'.repeat(30), EFI_SANDBOX: 'false',
  }).sandbox, false);
});

test('cria a cobrança com token, txid, valor e chave, e pega o QR Code', async () => {
  const f = fakeEfi({
    'POST /oauth/token': TOKEN,
    'PUT /v2/cob/:txid': (r) => ({ status: 201, json: { txid: 'x', status: 'ATIVA', loc: { id: 77 }, pixCopiaECola: '000201abc', valor: r.body.valor } }),
    'GET /v2/loc/77/qrcode': { status: 200, json: { qrcode: '000201abc', imagemQrcode: 'data:image/svg+xml;base64,PHN2Zz4=' } },
  });
  const efi = efiProvider(cfg, { transport: f.transport });
  const txid = 'a'.repeat(32);
  const c = await efi.createCharge({ txid, amountCents: 3990, description: 'Plano Pro', expiresSeconds: 3600 });
  assert.deepEqual(c, { copiaECola: '000201abc', qrImage: 'data:image/svg+xml;base64,PHN2Zz4=' });

  const [tok, cob, qr] = f.calls;
  assert.equal(tok.headers.authorization, `Basic ${Buffer.from('id:segredo').toString('base64')}`);
  assert.deepEqual(tok.body, { grant_type: 'client_credentials' });
  assert.equal(cob.path, `/v2/cob/${txid}`);
  assert.equal(cob.headers.authorization, 'Bearer tok');
  assert.deepEqual(cob.body, { calendario: { expiracao: 3600 }, valor: { original: '39.90' }, chave: 'chave-pix', solicitacaoPagador: 'Plano Pro' });
  assert.equal(qr.path, '/v2/loc/77/qrcode');

  // O token é reaproveitado na próxima chamada.
  await efi.createCharge({ txid: 'b'.repeat(32), amountCents: 100, description: '', expiresSeconds: 60 });
  assert.equal(f.calls.filter((c2) => c2.path === '/oauth/token').length, 1);
});

test('imagem de QR Code fora do formato esperado é ignorada', async () => {
  const f = fakeEfi({
    'POST /oauth/token': TOKEN,
    'PUT /v2/cob/:txid': { status: 201, json: { loc: { id: 1 }, pixCopiaECola: '000201' } },
    'GET /v2/loc/1/qrcode': { status: 200, json: { imagemQrcode: 'https://site-estranho.example/x.png' } },
  });
  const c = await efiProvider(cfg, { transport: f.transport }).createCharge({ txid: 'c'.repeat(32), amountCents: 100, expiresSeconds: 60 });
  assert.equal(c.qrImage, '');
});

test('erro da Efí vira mensagem clara', async () => {
  const f = fakeEfi({ 'POST /oauth/token': { status: 401, json: { error_description: 'credenciais inválidas' } } });
  await assert.rejects(efiProvider(cfg, { transport: f.transport }).getCharge('d'.repeat(32)), /autenticar \(HTTP 401: credenciais inválidas\)/);
});

test('consulta a cobrança e traduz a situação', async () => {
  let status = 'ATIVA';
  const f = fakeEfi({
    'POST /oauth/token': TOKEN,
    'GET /v2/cob/:txid': () => ({
      status: 200,
      json: status === 'CONCLUIDA'
        ? { status, valor: { original: '39.90' }, pix: [{ endToEndId: 'E123', valor: '39.90' }] }
        : { status, valor: { original: '39.90' } },
    }),
  });
  const efi = efiProvider(cfg, { transport: f.transport });
  assert.deepEqual(await efi.getCharge('e'.repeat(32)), { state: 'pendente' });
  status = 'CONCLUIDA';
  assert.deepEqual(await efi.getCharge('e'.repeat(32)), { state: 'paga', amountCents: 3990, endToEndId: 'E123' });
  status = 'REMOVIDA_PELO_PSP';
  assert.deepEqual(await efi.getCharge('e'.repeat(32)), { state: 'expirada' });
});

test('token recusado é renovado uma vez', async () => {
  let n = 0;
  const f = fakeEfi({
    'POST /oauth/token': () => ({ status: 200, json: { access_token: `tok${++n}`, expires_in: 3600 } }),
    'GET /v2/cob/:txid': (r) => (r.headers.authorization === 'Bearer tok1' ? { status: 401, json: {} } : { status: 200, json: { status: 'ATIVA' } }),
  });
  assert.deepEqual(await efiProvider(cfg, { transport: f.transport }).getCharge('f'.repeat(32)), { state: 'pendente' });
  assert.equal(n, 2);
});

test('aviso de pagamento: confere hmac e IP, e lê os Pix', () => {
  const efi = efiProvider(cfg, { transport: async () => ({}) });
  assert.equal(efi.verifyWebhook({ query: { hmac: 'h'.repeat(32) }, ip: '1.1.1.1' }), true);
  assert.equal(efi.verifyWebhook({ query: { hmac: 'errado' }, ip: '1.1.1.1' }), false);
  assert.equal(efi.verifyWebhook({ query: {}, ip: '1.1.1.1' }), false);
  const withIp = efiProvider({ ...cfg, webhookIps: ['34.193.116.226'] }, { transport: async () => ({}) });
  assert.equal(withIp.verifyWebhook({ query: { hmac: 'h'.repeat(32) }, ip: '::ffff:34.193.116.226' }), true);
  assert.equal(withIp.verifyWebhook({ query: { hmac: 'h'.repeat(32) }, ip: '9.9.9.9' }), false);
  assert.deepEqual(efi.parseWebhook({ pix: [{ endToEndId: 'E1', txid: 'abc', valor: '39.90', horario: '2026-12-11T10:00:00Z' }, { endToEndId: 'E2' }] }),
    [{ txid: 'abc', amountCents: 3990, endToEndId: 'E1' }]);
  assert.deepEqual(efi.parseWebhook({}), []);
});

test('cadastra o webhook sem exigir mTLS no servidor', async () => {
  const f = fakeEfi({ 'POST /oauth/token': TOKEN, 'PUT /v2/webhook/chave-pix': { status: 201, json: {} } });
  await efiProvider(cfg, { transport: f.transport }).registerWebhook('https://x.example/cobranca/efi?hmac=1&ignorar=');
  const call = f.calls[1];
  assert.equal(call.headers['x-skip-mtls-checking'], 'true');
  assert.deepEqual(call.body, { webhookUrl: 'https://x.example/cobranca/efi?hmac=1&ignorar=' });
});
