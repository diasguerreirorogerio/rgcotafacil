'use strict';

const { formatBRL, formatQty } = require('./money');

/**
 * Deixa só os dígitos do telefone e põe o código do Brasil (55) quando faltar.
 * "(11) 98765-4321" -> "5511987654321". Devolve null se não parecer um telefone.
 */
function normalizePhoneBR(phone) {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) return d;
  if (d.length >= 8 && d.length <= 15) return d;
  return null;
}

/** Link wa.me que abre o WhatsApp com o texto pronto. Sem telefone, o próprio usuário escolhe o contato. */
function waLink(phone, text) {
  const n = normalizePhoneBR(phone);
  return `https://wa.me/${n || ''}?text=${encodeURIComponent(text)}`;
}

function inviteText({ shop, title, supplierName, link }) {
  return `Olá, ${supplierName}! O ${shop} quer sua cotação para “${title}”. `
    + `Responda por este link, sem cadastro: ${link}`;
}

/** Texto do pedido de compra para mandar ao fornecedor. lines: [{ item, price, subtotal }] */
function orderText({ shop, title, supplierName, lines, total, delivery, payment }) {
  const body = lines
    .map(({ item, price, subtotal }) => `• ${formatQty(item.qty, item.unit)} de ${item.name}, a ${formatBRL(price)} (${formatBRL(subtotal)})`)
    .join('\n');
  const terms = [delivery && `Entrega: ${delivery}`, payment && `Pagamento: ${payment}`].filter(Boolean).join(' · ');
  return `Olá, ${supplierName}! Aqui é do ${shop}.\n`
    + `Segue o pedido da cotação “${title}”:\n\n`
    + `${body}\n\n`
    + `Total: ${formatBRL(total)}\n`
    + (terms ? `${terms}\n` : '')
    + '\nPode confirmar, por favor?';
}

module.exports = { normalizePhoneBR, waLink, inviteText, orderText };
