'use strict';

// Papéis na equipe de uma loja. O dono é quem criou a conta; os outros entram por convite.

const ROLES = ['dono', 'aprovador', 'comprador', 'leitura'];
const INVITE_ROLES = ['comprador', 'aprovador', 'leitura'];
const ROLE_LABEL = { dono: 'Dono', aprovador: 'Aprovador', comprador: 'Comprador', leitura: 'Só leitura' };
const ROLE_HELP = {
  aprovador: 'Faz tudo nas cotações, aprova as compras (marca o pedido como enviado) e encerra cotações.',
  comprador: 'Monta cotações, chama fornecedores, compara, pede desconto e confere entregas. Pede aprovação para comprar.',
  leitura: 'Vê cotações, pedidos e relatórios, mas não muda nada.',
};

/**
 * O que cada papel pode fazer:
 * edit: mexer em cotações, produtos, fornecedores e notas; approve: aprovar compras, encerrar e excluir cotações;
 * owner: equipe, lojas e plano; seeLog: ver o registro de atividade.
 */
function perms(role) {
  const r = ROLES.includes(role) ? role : 'leitura';
  const approve = r === 'dono' || r === 'aprovador';
  return { role: r, edit: r !== 'leitura', approve, owner: r === 'dono', seeLog: approve, readOnly: r === 'leitura' };
}

const roleOf = (v, fallback = 'comprador') => (INVITE_ROLES.includes(v) ? v : fallback);

module.exports = { ROLES, INVITE_ROLES, ROLE_LABEL, ROLE_HELP, perms, roleOf };
