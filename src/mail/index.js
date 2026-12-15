'use strict';

// Quem manda os e-mails do sistema (nova senha, confirmação de e-mail e teste).

const { sendMail } = require('./smtp');

/**
 * config(): configuração SMTP atual ({ host, port, security, user, pass, from }) ou null.
 * transport: só para testes; recebe a mensagem pronta e faz o papel do SMTP.
 */
function mailer({ config, transport = null } = {}) {
  return {
    enabled: () => !!transport || !!config(),
    async send({ to, subject, text }) {
      if (transport) return transport({ to, subject, text });
      const c = config();
      if (!c) throw new Error('E-mail não configurado.');
      return sendMail(c, { from: c.from, to, subject, text });
    },
  };
}

const SIGN = '\n\nCota Fácil';

const messages = {
  reset: ({ name, email, link }) => ({
    subject: 'Crie uma nova senha no Cota Fácil',
    text: `Olá, ${name}!\n\nRecebemos um pedido para criar uma nova senha na sua conta do Cota Fácil (${email}).\n\n`
      + `Para criar a nova senha, abra este link em até 1 hora:\n${link}\n\n`
      + `Se não foi você que pediu, ignore este e-mail. Sua senha continua a mesma.${SIGN}`,
  }),
  confirm: ({ name, shop, link }) => ({
    subject: 'Confirme seu e-mail no Cota Fácil',
    text: `Olá, ${name}!\n\nPara confirmar o e-mail da conta da ${shop} no Cota Fácil, abra este link:\n${link}\n\n`
      + `O link vale 3 dias. Se você não criou esta conta, ignore este e-mail.${SIGN}`,
  }),
  // alerts: [{ name, price, last, change }] preços que vieram bem acima da última compra (já em texto: "R$ 10,00").
  supplierReplied: ({ name, supplier, title, link, kept = false, alerts = [] }) => ({
    subject: kept ? `${supplier} respondeu ao pedido de desconto` : `${supplier} respondeu a cotação “${title}”`,
    text: `Olá, ${name}!\n\n${kept
      ? `${supplier} respondeu ao pedido de desconto da cotação “${title}” e manteve os preços.`
      : `${supplier} mandou os preços da cotação “${title}”.`}\n\n`
      + (alerts.length ? `Preços bem acima da última compra:\n${alerts.map((a) => `- ${a.name}: ${a.price} (+${a.change}% sobre ${a.last})`).join('\n')}\n\n` : '')
      + `Veja a comparação:\n${link}\n\n`
      + `Para não receber mais estes avisos, desligue em Conta, no Cota Fácil.${SIGN}`,
  }),
  approvalRequested: ({ name, who, title, total, link }) => ({
    subject: `${who} pediu aprovação da compra “${title}”`,
    text: `Olá, ${name}!\n\n${who} pediu sua aprovação para a compra “${title}”${total ? ` (${total})` : ''}.\n\n`
      + `Confira os pedidos e aprove os que estiverem certos:\n${link}\n\n`
      + `Para não receber mais estes avisos, desligue o aviso por e-mail em Conta, no Cota Fácil.${SIGN}`,
  }),
  // lines: linhas já prontas do resumo (texto). Só é mandado quando há algo para contar.
  weekly: ({ name, shop, period, lines, link }) => ({
    subject: `Resumo da semana no Cota Fácil: ${shop}`,
    text: `Olá, ${name}!\n\nO resumo da ${shop} de ${period}:\n\n${lines.join('\n')}\n\n${link ? `Abra o Cota Fácil:\n${link}\n\n` : ''}`
      + `Para não receber mais o resumo, desligue em Conta, no Cota Fácil.${SIGN}`,
  }),
  // bills: [{ due, supplier, description, amount }] já em texto, das contas atrasadas e das que vencem nos próximos dias.
  billsDue: ({ name, shop, bills, total, overdue = 0, link }) => ({
    subject: overdue ? `${shop}: ${overdue === 1 ? '1 conta atrasada' : `${overdue} contas atrasadas`} no Cota Fácil` : `${shop}: contas a vencer no Cota Fácil`,
    text: `Olá, ${name}!\n\nContas da ${shop} que estão atrasadas ou vencem até depois de amanhã, somando ${total}:\n\n`
      + `${bills.map((b) => `- ${b.due}: ${b.supplier}${b.description ? `, ${b.description}` : ''}, ${b.amount}`).join('\n')}\n\n`
      + (link ? `Veja e marque as pagas:\n${link}\n\n` : '')
      + `Para não receber mais este aviso, desligue em Conta, no Cota Fácil.${SIGN}`,
  }),
  test: () => ({
    subject: 'Teste de e-mail do Cota Fácil',
    text: `Este é um teste do envio de e-mails do Cota Fácil. Se chegou, a configuração está certa.${SIGN}`,
  }),
};

module.exports = { mailer, messages };
