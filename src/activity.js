'use strict';

// Registro de quem fez o quê na loja.

const ACTION_TEXT = {
  cotacao_criada: 'criou a cotação',
  cotacao_repetida: 'repetiu a cotação',
  cotacao_recorrente: 'cotação recorrente criada automaticamente',
  cotacao_encerrada: 'encerrou a cotação',
  cotacao_reaberta: 'reabriu a cotação',
  cotacao_excluida: 'excluiu a cotação',
  cotacao_renomeada: 'renomeou a cotação',
  itens_alterados: 'mudou a lista de itens',
  fornecedor_chamado: 'chamou um fornecedor',
  fornecedor_removido: 'tirou um fornecedor',
  escolha_alterada: 'mudou de quem comprar',
  prazo_alterado: 'mudou o prazo',
  desconto_pedido: 'pediu desconto',
  aprovacao_pedida: 'pediu aprovação da compra',
  pedido_enviado: 'aprovou e marcou o pedido como enviado',
  pedido_desfeito: 'desfez o pedido enviado',
  pedido_entregue: 'marcou o pedido como entregue',
  pedido_conferido: 'conferiu a entrega',
  falta_abatida: 'descontou das contas a pagar o que faltou na entrega',
  recado: 'deixou um recado na conversa da equipe',
  fornecedor_ficha: 'atualizou a ficha de um fornecedor',
  fornecedor_arquivado: 'arquivou um fornecedor',
  fornecedor_reativado: 'tirou um fornecedor do arquivo',
  orcamento_alterado: 'mudou o orçamento por categoria',
  dados_exportados: 'baixou todos os dados da conta',
  recorrencia_criada: 'ligou a repetição automática',
  recorrencia_pausada: 'pausou a repetição automática',
  recorrencia_retomada: 'retomou a repetição automática',
  recorrencia_apagada: 'apagou a repetição automática',
  nota_importada: 'importou uma nota fiscal',
  loja_criada: 'criou uma loja',
  loja_renomeada: 'renomeou uma loja',
  loja_excluida: 'excluiu uma loja',
  equipe_convite: 'convidou alguém para a equipe',
  equipe_papel: 'mudou o papel de alguém da equipe',
  equipe_removido: 'tirou alguém da equipe',
  pedido_enviado_limite: 'marcou o pedido como enviado, dentro do limite de aprovação',
  pedido_confirmado: 'o fornecedor confirmou o pedido pelo portal',
  frete_alterado: 'anotou frete e pedido mínimo de um fornecedor',
  limite_aprovacao: 'mudou o limite de aprovação',
  conta_lancada: 'lançou uma conta a pagar',
  conta_paga: 'marcou uma conta como paga',
  conta_reaberta: 'desfez o pagamento de uma conta',
  conta_alterada: 'mudou uma conta a pagar',
  conta_apagada: 'apagou uma conta a pagar',
  portal_ligado: 'ligou o portal de um fornecedor',
  portal_novo_link: 'trocou o link do portal de um fornecedor',
  portal_desligado: 'desligou o portal de um fornecedor',
  duas_etapas_ligada: 'ligou a verificação em duas etapas',
  duas_etapas_desligada: 'desligou a verificação em duas etapas',
  precos_venda: 'mudou preços de venda',
  cotacao_faltas: 'criou uma cotação com a lista de faltas',
  oferta_aceita: 'pôs na cotação uma oferta extra do fornecedor',
  problema_entrega: 'registrou um problema na entrega',
  problema_resolvido: 'resolveu um problema na entrega',
  aparelho_desconectado: 'desconectou um aparelho',
  aparelhos_desconectados: 'desconectou os outros aparelhos',
  equipe_desconectada: 'desconectou uma pessoa da equipe de todos os aparelhos',
  loja_entrega: 'mudou os dados de entrega da loja',
  obs_itens: 'mudou as observações dos itens para os fornecedores',
  modelo_salvo: 'salvou uma lista como modelo',
  modelo_alterado: 'mudou um modelo de lista',
  modelo_apagado: 'apagou um modelo de lista',
  cotacao_modelo: 'criou uma cotação com um modelo de lista',
  perda_registrada: 'anotou uma perda',
  perda_apagada: 'apagou uma perda',
  estoque_contado: 'fez uma contagem de estoque',
  pedido_sem_nota: 'marcou um pedido como comprado sem nota',
  pedido_espera_nota: 'voltou a esperar a nota de um pedido',
  dia_util_ligado: 'ligou o vencimento em dia útil',
  dia_util_desligado: 'desligou o vencimento em dia útil',
  cotacao_arquivada: 'arquivou a cotação',
  cotacao_desarquivada: 'tirou a cotação do arquivo',
  cotacoes_arquivadas: 'arquivou cotações encerradas antigas',
  conta_fixa_criada: 'criou uma conta fixa',
  conta_fixa_alterada: 'mudou uma conta fixa',
  conta_fixa_apagada: 'apagou uma conta fixa',
  validade_anotada: 'anotou a validade de produtos',
  validade_baixada: 'deu baixa num lote com validade',
  validade_perda: 'lançou como perda um lote vencido',
  validade_apagada: 'apagou a validade de um lote',
  fornecedor_credito: 'mudou o limite de crédito ou o dia de pedido de um fornecedor',
  grupo_criado: 'criou um grupo de fornecedores',
  grupo_alterado: 'mudou um grupo de fornecedores',
  grupo_apagado: 'apagou um grupo de fornecedores',
  grupo_chamado: 'chamou um grupo de fornecedores',
  cotacao_agenda: 'criou uma cotação pelo dia de pedido do fornecedor',
  cotacao_faltou: 'criou uma cotação com o que faltou na entrega',
  produtos_importados: 'importou produtos de uma planilha',
  escolha_bonificacao: 'escolheu os preços pela bonificação',
  escolha_preferidos: 'escolheu os fornecedores preferidos na comparação',
  preferidos_salvos: 'mudou os fornecedores preferidos dos produtos',
  pedido_direto: 'criou um pedido direto, sem cotação',
  duplicatas_lancadas: 'lançou as duplicatas de uma nota em A pagar',
  credito_lancado: 'anotou um crédito com fornecedor',
  credito_usado: 'usou um crédito com fornecedor numa conta',
  credito_apagado: 'apagou um crédito com fornecedor',
  extrato_conferido: 'deu baixa em contas pelo extrato do banco',
  vasilhame_anotado: 'anotou vasilhames recebidos ou devolvidos',
  vasilhame_apagado: 'apagou um registro de vasilhames',
};

/** user: { id, name, account_id }. detail: texto curto que completa a ação. */
function logActivity(db, { user = null, accountId, storeId = null, quoteId = null, action, detail = '' }) {
  db.prepare(`INSERT INTO activity (account_id, store_id, user_id, user_name, quote_id, action, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    accountId ?? user.account_id, storeId, user ? user.id : null, user ? user.name : 'Cota Fácil', quoteId, action, String(detail).slice(0, 300),
  );
}

/** Últimas atividades da conta (ou de uma cotação). storeIds limita às lojas dadas. */
function listActivity(db, accountId, { quoteId = null, storeIds = null, limit = 200 } = {}) {
  const where = ['a.account_id = ?'];
  const args = [accountId];
  if (quoteId != null) { where.push('a.quote_id = ?'); args.push(quoteId); }
  if (storeIds) { where.push(`(a.store_id IS NULL OR a.store_id IN (${storeIds.map(() => '?').join(',') || 'NULL'}))`); args.push(...storeIds); }
  return db.prepare(`SELECT a.*, q.title AS quote_title, s.name AS store_name FROM activity a
    LEFT JOIN quotes q ON q.id = a.quote_id LEFT JOIN stores s ON s.id = a.store_id
    WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`).all(...args, limit);
}

module.exports = { ACTION_TEXT, logActivity, listActivity };
