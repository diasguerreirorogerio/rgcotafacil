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
  supplierReplied: ({ name, supplier, title, link, kept = false }) => ({
    subject: kept ? `${supplier} respondeu ao pedido de desconto` : `${supplier} respondeu a cotação “${title}”`,
    text: `Olá, ${name}!\n\n${kept
      ? `${supplier} respondeu ao pedido de desconto da cotação “${title}” e manteve os preços.`
      : `${supplier} mandou os preços da cotação “${title}”.`}\n\nVeja a comparação:\n${link}\n\n`
      + `Para não receber mais estes avisos, desligue em Conta, no Cota Fácil.${SIGN}`,
  }),
  test: () => ({
    subject: 'Teste de e-mail do Cota Fácil',
    text: `Este é um teste do envio de e-mails do Cota Fácil. Se chegou, a configuração está certa.${SIGN}`,
  }),
};

module.exports = { mailer, messages };
