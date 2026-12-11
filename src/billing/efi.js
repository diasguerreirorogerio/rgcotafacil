'use strict';

// Cobrança por Pix na Efí (API Pix v2). Documentação: https://dev.efipay.com.br/docs/api-pix
// Toda chamada à Efí usa o certificado .p12 da conta (mTLS) e um token OAuth que dura cerca de 1 hora.

const fs = require('node:fs');
const https = require('node:https');
const crypto = require('node:crypto');
const { parseMoney } = require('../core/money');

const HOSTS = { producao: 'pix.api.efipay.com.br', homologacao: 'pix-h.api.efipay.com.br' };

/** Lê a configuração da Efí das variáveis de ambiente. Lança erro dizendo o que falta. */
function efiConfigFromEnv(env) {
  const cfg = {
    sandbox: env.EFI_SANDBOX !== 'false',
    clientId: env.EFI_CLIENT_ID || '',
    clientSecret: env.EFI_CLIENT_SECRET || '',
    certPath: env.EFI_CERT_PATH || '',
    certPassword: env.EFI_CERT_PASSWORD || '',
    pixKey: env.EFI_PIX_KEY || '',
    webhookHmac: env.EFI_WEBHOOK_HMAC || '',
    webhookIps: String(env.EFI_WEBHOOK_IPS || '').split(',').map((s) => s.trim()).filter(Boolean),
  };
  const missing = [
    ['EFI_CLIENT_ID', cfg.clientId], ['EFI_CLIENT_SECRET', cfg.clientSecret], ['EFI_CERT_PATH', cfg.certPath],
    ['EFI_PIX_KEY', cfg.pixKey], ['EFI_WEBHOOK_HMAC', cfg.webhookHmac],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Cobrança pela Efí ligada, mas falta configurar: ${missing.join(', ')}.`);
  if (cfg.webhookHmac.length < 24) throw new Error('EFI_WEBHOOK_HMAC precisa ter pelo menos 24 caracteres.');
  return cfg;
}

/** Faz as requisições HTTPS com o certificado da conta. Devolve { status, json }. */
function httpsTransport({ host, pfx, passphrase, timeoutMs = 15000 }) {
  const agent = new https.Agent({ pfx, passphrase, keepAlive: true });
  return ({ method, path, headers = {}, body }) => new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host, path, method, agent, timeout: timeoutMs,
      headers: { ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('A Efí demorou demais para responder.')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function efiError(what, res) {
  const detail = res.json && (res.json.mensagem || res.json.error_description || res.json.nome || res.json.title);
  const err = new Error(`Efí: falha ao ${what} (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`);
  err.status = res.status;
  return err;
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Meio de pagamento Efí Pix.
 * transport: só para testes; por padrão usa HTTPS com o certificado de cfg.certPath.
 */
function efiProvider(cfg, { transport, now = () => Date.now() } = {}) {
  const host = cfg.sandbox ? HOSTS.homologacao : HOSTS.producao;
  // O certificado vem do arquivo (EFI_CERT_PATH) ou já lido, quando foi enviado pela área de administração.
  const pfx = cfg.certPfx || (transport ? null : fs.readFileSync(cfg.certPath));
  const send = transport || httpsTransport({ host, pfx, passphrase: cfg.certPassword || undefined });
  let token = null;

  async function getToken() {
    if (token && token.until > now()) return token.value;
    const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
    const res = await send({
      method: 'POST', path: '/oauth/token', headers: { authorization: `Basic ${basic}` }, body: { grant_type: 'client_credentials' },
    });
    if (res.status !== 200 || !res.json || !res.json.access_token) throw efiError('autenticar', res);
    const ttl = Number(res.json.expires_in) || 3600;
    token = { value: res.json.access_token, until: now() + (ttl - 60) * 1000 };
    return token.value;
  }

  async function call(method, path, body, headers = {}) {
    let res = await send({ method, path, body, headers: { ...headers, authorization: `Bearer ${await getToken()}` } });
    if (res.status === 401) { // token pode ter sido revogado: tenta uma vez com um novo
      token = null;
      res = await send({ method, path, body, headers: { ...headers, authorization: `Bearer ${await getToken()}` } });
    }
    return res;
  }

  return {
    name: 'efi',
    label: cfg.sandbox ? 'Efí Pix (homologação)' : 'Efí Pix',

    /** Cria a cobrança imediata e pega o QR Code. */
    async createCharge({ txid, amountCents, description, expiresSeconds }) {
      const res = await call('PUT', `/v2/cob/${encodeURIComponent(txid)}`, {
        calendario: { expiracao: expiresSeconds },
        valor: { original: (amountCents / 100).toFixed(2) },
        chave: cfg.pixKey,
        solicitacaoPagador: String(description || '').slice(0, 140),
      });
      if (res.status !== 201 && res.status !== 200) throw efiError('criar a cobrança Pix', res);
      const cob = res.json || {};
      let qrImage = '';
      let copiaECola = cob.pixCopiaECola || '';
      if (cob.loc && cob.loc.id != null) {
        const qr = await call('GET', `/v2/loc/${encodeURIComponent(cob.loc.id)}/qrcode`);
        if (qr.status === 200 && qr.json) {
          // Só aceita imagem que a Efí manda como data URI, para não carregar nada de fora na página.
          if (/^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/=]+$/.test(qr.json.imagemQrcode || '')) qrImage = qr.json.imagemQrcode;
          copiaECola = copiaECola || qr.json.qrcode || '';
        }
      }
      if (!copiaECola) throw new Error('Efí: a cobrança foi criada, mas veio sem o código Pix copia e cola.');
      return { copiaECola, qrImage };
    },

    /** Consulta a cobrança. Devolve { state: 'paga' | 'pendente' | 'expirada', amountCents, endToEndId }. */
    async getCharge(txid) {
      const res = await call('GET', `/v2/cob/${encodeURIComponent(txid)}`);
      if (res.status !== 200 || !res.json) throw efiError('consultar a cobrança Pix', res);
      const c = res.json;
      if (c.status === 'CONCLUIDA') {
        const pix = Array.isArray(c.pix) ? c.pix : [];
        const paid = pix.reduce((a, p) => a + (parseMoney(p.valor) || 0), 0) || parseMoney(c.valor && c.valor.original);
        return { state: 'paga', amountCents: paid, endToEndId: pix[0] ? pix[0].endToEndId : null };
      }
      if (String(c.status || '').startsWith('REMOVIDA')) return { state: 'expirada' };
      return { state: 'pendente' };
    },

    /** O aviso veio mesmo da Efí? Confere o hmac da URL e, se configurado, o IP. */
    verifyWebhook({ query, ip }) {
      if (!safeEqual(query.hmac || '', cfg.webhookHmac)) return false;
      if (cfg.webhookIps.length && !cfg.webhookIps.includes(String(ip || '').replace(/^::ffff:/, ''))) return false;
      return true;
    },

    /** Lê o corpo do aviso de Pix recebido: [{ txid, amountCents, endToEndId }]. */
    parseWebhook(body) {
      const list = body && Array.isArray(body.pix) ? body.pix : [];
      return list.filter((p) => p && p.txid).map((p) => ({
        txid: String(p.txid), amountCents: parseMoney(p.valor), endToEndId: p.endToEndId ? String(p.endToEndId) : null,
      }));
    },

    /** Confere se as credenciais e o certificado funcionam (pede um token à Efí). */
    async check() {
      token = null;
      await getToken();
      return true;
    },

    /** Cadastra a URL do aviso para a chave Pix (sem mTLS no seu servidor; a proteção é o hmac na URL). */
    async registerWebhook(webhookUrl) {
      const res = await call('PUT', `/v2/webhook/${encodeURIComponent(cfg.pixKey)}`, { webhookUrl }, { 'x-skip-mtls-checking': 'true' });
      if (res.status !== 201 && res.status !== 200) throw efiError('cadastrar o webhook', res);
      return res.json;
    },
  };
}

module.exports = { efiProvider, efiConfigFromEnv, httpsTransport, HOSTS };
