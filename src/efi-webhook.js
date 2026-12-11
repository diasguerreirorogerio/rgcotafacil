'use strict';
// Cadastra na Efí o endereço que recebe o aviso de Pix pago. Rode uma vez, com o .env preenchido
// e o sistema já no ar em https:
//   npm run efi:webhook
// O endereço cadastrado é PUBLIC_URL/cobranca/efi?hmac=EFI_WEBHOOK_HMAC&ignorar=

const { efiProvider, efiConfigFromEnv } = require('./billing/efi');

const env = process.env;
const base = String(env.PUBLIC_URL || '').replace(/\/+$/, '');
if (!/^https:\/\//.test(base)) {
  console.log('Preencha PUBLIC_URL com o endereço https do sistema antes de cadastrar o webhook.');
  process.exit(1);
}
const cfg = efiConfigFromEnv(env);
const url = `${base}/cobranca/efi?hmac=${encodeURIComponent(cfg.webhookHmac)}&ignorar=`;
efiProvider(cfg).registerWebhook(url).then(() => {
  console.log(`Webhook cadastrado na Efí (${cfg.sandbox ? 'homologação' : 'produção'}) para a chave ${cfg.pixKey}.`);
}).catch((err) => { console.error(err.message); process.exit(1); });
