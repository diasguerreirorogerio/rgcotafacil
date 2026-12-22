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

/** O número parece errado (falta o DDD ou algum dígito)? Número de outro país, com +, passa. Vazio não é erro. */
function phoneLooksWrong(phone) {
  const raw = String(phone ?? '').trim();
  let d = raw.replace(/\D/g, '');
  if (!raw) return false;
  if (raw.startsWith('+') && !d.startsWith('55')) return d.length < 8 || d.length > 15;
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  // DDD de 11 a 99, sem zero; celular tem 9 dígitos e começa com 9.
  return !/^[1-9][1-9](9\d{8}|[2-9]\d{7})$/.test(d);
}

/** Link wa.me que abre o WhatsApp com o texto pronto. Sem telefone, o próprio usuário escolhe o contato. */
function waLink(phone, text) {
  const n = normalizePhoneBR(phone);
  return `https://wa.me/${n || ''}?text=${encodeURIComponent(text)}`;
}

/** "Precisamos receber até 20/12." a partir de "AAAA-MM-DD" (data em que a loja precisa da mercadoria). */
const needByLine = (needBy) => (/^\d{4}-\d{2}-\d{2}$/.test(String(needBy || '')) ? `Precisamos receber até ${needBy.slice(8, 10)}/${needBy.slice(5, 7)}.` : '');

/** deadline: texto do prazo, como "sexta, 12/12 às 18:00" (opcional). needBy: "AAAA-MM-DD" para receber (opcional). */
function inviteText({ shop, title, supplierName, link, deadline, needBy = null }) {
  const need = needByLine(needBy);
  return `Olá, ${supplierName}! O ${shop} quer sua cotação para “${title}”. `
    + `Responda por este link, sem cadastro: ${link}`
    + (deadline ? `\nPrazo para responder: ${deadline}.` : '')
    + (need ? `\n${need}` : '');
}

/** Lembrete para o fornecedor que ainda não respondeu. */
function reminderText({ shop, title, supplierName, link, deadline, needBy = null }) {
  const need = needByLine(needBy);
  return `Olá, ${supplierName}! Passando para lembrar da cotação “${title}” do ${shop}`
    + (deadline ? `, que fecha ${deadline}` : '')
    + `. Ainda não recebemos seus preços. Dá para responder por este link, sem cadastro: ${link}`
    + (need ? `\n${need}` : '');
}

/**
 * Texto do pedido de compra para mandar ao fornecedor. lines: [{ item, price, subtotal, note? }]
 * (note: marca que o fornecedor deu; item.note: o que a loja pediu sobre o item, como "validade longa").
 */
function orderText({ shop, title, supplierName, lines, total, delivery, payment, freight = 0, store = null, needBy = null }) {
  const need = needByLine(needBy);
  const body = lines
    .map(({ item, price, subtotal, note }) => `• ${formatQty(item.qty, item.unit)} de ${item.name}${note ? ` (${note})` : ''}, a ${formatBRL(price)} (${formatBRL(subtotal)})`
      + (item.note ? `\n  Obs.: ${item.note}` : ''))
    .join('\n');
  const terms = [delivery && `Entrega: ${delivery}`, payment && `Pagamento: ${payment}`].filter(Boolean).join(' · ');
  return `Olá, ${supplierName}! Aqui é do ${shop}.\n`
    + `Segue o pedido da cotação “${title}”:\n\n`
    + `${body}\n\n`
    + (freight > 0 ? `Produtos: ${formatBRL(total)}\nFrete: ${formatBRL(freight)}\nTotal com frete: ${formatBRL(total + freight)}\n` : `Total: ${formatBRL(total)}\n`)
    + (terms ? `${terms}\n` : '')
    + (need ? `${need}\n` : '')
    + storeLines(store)
    + '\nPode confirmar, por favor?';
}

/** Dados de entrega da loja para o fim do pedido (só os preenchidos). */
function storeLines(store) {
  if (!store) return '';
  const out = [
    store.address && `Entregar em: ${store.address}`,
    store.hours && `Recebimento: ${store.hours}`,
    store.phone && `Telefone: ${store.phone}`,
    store.delivery_note && `Recado: ${store.delivery_note}`,
  ].filter(Boolean);
  return out.length ? `\n${out.join('\n')}\n` : '';
}

/** Pedido de desconto (contraproposta). total e target em centavos; target é opcional. */
function discountText({ shop, title, supplierName, total, message, target, link }) {
  return `Olá, ${supplierName}! Aqui é do ${shop}. Recebemos sua cotação para “${title}”, no total de ${formatBRL(total)}.`
    + (target ? ` Para fechar com vocês, precisaríamos chegar em ${formatBRL(target)}.` : '')
    + (message ? `\n${message}` : '')
    + `\nSe der para melhorar, é só atualizar os preços pelo mesmo link: ${link}`;
}

/** Aviso ao fornecedor sobre o que faltou na entrega. missing: [{ name, qty, unit, received }]; value em centavos. */
function shortageText({ shop, title, supplierName, missing, value, abated = 0 }) {
  const body = missing.map((m) => `• ${m.name}: chegou ${formatQty(m.received, m.unit)} de ${formatQty(m.qty, m.unit)}`).join('\n');
  return `Olá, ${supplierName}! Aqui é do ${shop}. Conferimos a entrega do pedido da cotação “${title}” e faltou:\n\n${body}\n\n`
    + `Valor do que faltou: ${formatBRL(value)}.`
    + (abated >= value && value > 0 ? ' Já descontamos esse valor do pagamento.'
      : abated > 0 ? ` Descontamos ${formatBRL(abated)} do pagamento. O restante pode vir na próxima entrega ou como desconto no próximo pedido?`
        : ' Pode mandar o que faltou ou dar o desconto no próximo pedido?');
}

module.exports = { phoneLooksWrong, normalizePhoneBR, waLink, needByLine, inviteText, reminderText, orderText, discountText, shortageText };
