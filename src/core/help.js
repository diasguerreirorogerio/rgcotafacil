'use strict';

// Perguntas da página de ajuda. links: [endereço, texto]. Ao mudar uma tela, confira se a resposta continua certa.

const HELP = [
  { group: 'Cotação', items: [
    { q: 'Como faço uma cotação?', a: 'Em Cotações, dê um nome e crie. Ponha os produtos e as quantidades, chame os fornecedores e mande o link de cada um pelo WhatsApp. Quando responderem, abra a Comparação para ver os preços lado a lado.', links: [['/cotacoes', 'Ir para Cotações']] },
    { q: 'O fornecedor precisa criar conta ou baixar aplicativo?', a: 'Não. Ele abre o link que você mandou, preenche os preços e envia. O link é só dele: não mande o mesmo link para outro fornecedor.' },
    { q: 'Como sei se o fornecedor viu a cotação?', a: 'Na cotação, ao lado do nome dele, aparece Aguardando, Abriu o link, Respondeu ou Não vai cotar. Quem ainda não respondeu tem o botão Lembrar pelo WhatsApp. Em Lembretes do dia aparecem todos os que estão com o prazo acabando.', links: [['/lembretes', 'Lembretes do dia']] },
    { q: 'O sistema manda as mensagens do WhatsApp sozinho?', a: 'Não. O texto fica pronto e o WhatsApp abre com ele, mas é você quem toca em enviar.' },
    { q: 'O fornecedor passou os preços por telefone. Onde anoto?', a: 'Na cotação, toque em Anotar resposta no fornecedor. A resposta fica marcada como anotada pela equipe.' },
    { q: 'O prazo venceu e o fornecedor ainda quer responder', a: 'Mude ou tire o prazo na própria cotação. O mesmo link volta a aceitar a resposta, se a cotação estiver aberta.' },
    { q: 'Como compro cada item de um fornecedor diferente?', a: 'Na Comparação, o menor preço de cada item já vem marcado. Toque em outro preço para trocar. Depois, Gerar pedidos separa um pedido para cada fornecedor.' },
    { q: 'Para que serve encerrar a cotação?', a: 'Ao encerrar, os links param de aceitar respostas e os preços escolhidos entram no histórico como o que você pagou. Reabrir tira esses preços do histórico até encerrar de novo.', links: [['/historico', 'Ver o histórico de preços']] },
    { q: 'Compro a mesma lista toda semana. Preciso digitar de novo?', a: 'Não. Na cotação, use Repetir cotação, ou ligue Repetir automaticamente para ela aparecer pronta no dia marcado. Também dá para guardar a lista como modelo.', links: [['/recorrencias', 'Cotações recorrentes'], ['/modelos', 'Modelos de lista']] },
  ] },
  { group: 'Produtos e fornecedores', items: [
    { q: 'O mesmo produto aparece duas vezes. Como junto?', a: 'Abra Cadastros repetidos: o sistema sugere os parecidos e você escolhe qual nome fica. O histórico e o estoque dos dois passam para ele. Só o dono ou quem aprova compras pode juntar.', links: [['/repetidos/produtos', 'Produtos repetidos'], ['/repetidos/fornecedores', 'Fornecedores repetidos']] },
    { q: 'Como cadastro muitos produtos de uma vez?', a: 'Copie de uma planilha e cole em Importar planilha. Antes de gravar, o sistema mostra o que vai entrar.', links: [['/produtos/importar', 'Importar produtos']] },
    { q: 'Parei de comprar um produto. Apago?', a: 'Prefira Fora de linha: ele some das sugestões e o histórico continua. Tirar apaga o cadastro do produto, com o estoque anotado nele.', links: [['/produtos', 'Ir para Produtos']] },
    { q: 'Como controlo o estoque?', a: 'Em Produtos, preencha Estoque agora e Estoque mínimo. A entrega conferida soma no estoque, e o produto aparece em Reposição quando chega no mínimo.', links: [['/reposicao', 'Ver a reposição']] },
    { q: 'O que é o portal do fornecedor?', a: 'É um link único em que o fornecedor vê todas as cotações e pedidos que você mandou para ele, sem senha. Quem tiver o link entra, então mande só para ele. Dá para trocar ou desligar o link em Fornecedores.', links: [['/fornecedores', 'Ir para Fornecedores']] },
  ] },
  { group: 'Pedidos, entregas e contas', items: [
    { q: 'A entrega veio com falta. O que faço?', a: 'Abra o pedido e confira a entrega, anotando o que chegou. A falta entra na avaliação do fornecedor e é abatida das parcelas que ainda estão em aberto.', links: [['/entregas', 'Agenda de entregas'], ['/ocorrencias', 'Problemas de entrega']] },
    { q: 'Como lanço uma nota fiscal?', a: 'Em Notas fiscais, envie o arquivo XML da nota. Você confere cada item antes de os preços entrarem no histórico.', links: [['/notas', 'Importar nota fiscal']] },
    { q: 'Posso pagar várias contas de uma vez?', a: 'Sim. Em A pagar, marque as contas, escolha o dia e a forma e toque em Marcar as escolhidas como pagas. O sistema só anota: o pagamento você faz no banco.', links: [['/contas', 'Ir para A pagar']] },
    { q: 'Onde vejo o que tenho para pagar?', a: 'Em A pagar. O número ao lado do menu mostra as contas atrasadas ou que vencem hoje.', links: [['/contas', 'Ir para A pagar']] },
  ] },
  { group: 'Equipe e acesso', items: [
    { q: 'Como dou acesso a outra pessoa?', a: 'O dono abre Equipe, escolhe o papel da pessoa e manda o link do convite. O número de acessos depende do plano.', links: [['/equipe', 'Ir para Equipe'], ['/planos', 'Ver os planos']] },
    { q: 'Por que não consigo aprovar ou mudar alguma coisa?', a: 'Depende do seu papel: há quem só vê, quem compra e quem aprova. Seu papel aparece em Conta. Só o dono muda.', links: [['/conta', 'Ver meu papel']] },
    { q: 'Esqueci a senha', a: 'Na tela de entrar, toque em Esqueci minha senha. Se o envio de e-mail não estiver ligado, quem administra o sistema gera um link para você.' },
    { q: 'Perdi o celular ou desconfio que alguém entrou na conta', a: 'Troque a senha: os outros aparelhos são desconectados na hora. Depois, ligue a verificação em duas etapas.', links: [['/conta/seguranca/senha', 'Trocar a senha'], ['/conta/seguranca/aparelhos', 'Aparelhos conectados'], ['/conta/seguranca', 'Duas etapas']] },
    { q: 'A letra está pequena. Dá para aumentar?', a: 'Sim. Em Conta, Tamanho da letra, escolha Grande ou Maior. Vale só para o aparelho que você está usando.', links: [['/conta/letra', 'Tamanho da letra']] },
    { q: 'O menu tem telas demais', a: 'Em Menu sob medida, esconda o que não usa e ponha as telas preferidas como atalho.', links: [['/conta/menu', 'Arrumar o menu']] },
  ] },
  { group: 'Meus dados', items: [
    { q: 'Como mudo meu nome, o nome da loja ou o e-mail?', a: 'Em Conta, Meus dados. Para trocar o e-mail, o sistema pede a senha.', links: [['/conta/dados', 'Meus dados']] },
    { q: 'Posso levar meus dados embora?', a: 'Sim. O dono baixa um arquivo com tudo o que a loja guardou. Senhas e links secretos ficam de fora.', links: [['/conta/exportar', 'Baixar os dados']] },
    { q: 'Como excluo a conta?', a: 'O dono pede em Meus dados. Há 15 dias para desistir; depois, tudo é apagado e não tem volta.', links: [['/conta/excluir', 'Excluir a conta']] },
  ] },
];

module.exports = { HELP };
