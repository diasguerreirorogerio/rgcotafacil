'use strict';

// Escolhe o meio de pagamento pela variável BILLING_PROVIDER.
//   nenhum (padrão): a tela de planos aparece, mas o botão de assinar avisa que a cobrança não está ligada.
//   efi: cobrança por Pix na Efí (veja efi.js e o README).
//
// Um meio de pagamento é um objeto com:
//   name, label
//   createCharge({ txid, amountCents, description, expiresSeconds }) -> { copiaECola, qrImage }
//   getCharge(txid) -> { state: 'paga' | 'pendente' | 'expirada', amountCents?, endToEndId? }
//   verifyWebhook({ query, ip, headers }) -> boolean
//   parseWebhook(body) -> [{ txid, amountCents, endToEndId }]

const { efiProvider, efiConfigFromEnv } = require('./efi');

function providerFromEnv(env) {
  const name = (env.BILLING_PROVIDER || 'nenhum').toLowerCase();
  if (name === 'nenhum' || name === '') return null;
  if (name === 'efi') return efiProvider(efiConfigFromEnv(env));
  throw new Error(`BILLING_PROVIDER desconhecido: ${name}. Use "efi" ou "nenhum".`);
}

module.exports = { providerFromEnv };
