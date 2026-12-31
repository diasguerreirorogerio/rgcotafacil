# Cota Fácil

O lojista monta a lista de compras, manda um link para cada fornecedor e compara os preços numa tabela.
O fornecedor responde pelo celular, sem criar conta. No fim, o sistema monta o pedido de cada fornecedor
pronto para mandar no WhatsApp ou imprimir.

## O que o sistema faz

- **Conta do lojista:** cadastro com e-mail e senha. Com o envio de e-mail ligado, o login é como no RG Notas:
  a pessoa digita o e-mail e entra com um **código de 6 números** que chega por e-mail (vale 5 minutos, aceita
  5 tentativas, outro só depois de 1 minuto; no banco fica só o hash). O código também confirma o e-mail.
  A senha continua valendo em **Entrar com senha**, para ninguém ficar sem entrar se o e-mail falhar; sem e-mail
  configurado, a tela de entrar é só com senha. A conta nova confirma o e-mail por um link antes de começar
  (dá para corrigir o endereço e pedir o link de novo), e **Esqueci minha senha** manda um link que vale 1 hora
  para criar uma senha nova. Criar a senha nova desconecta os outros aparelhos.
- **Lista de compras:** produto, quantidade e unidade. Dá para editar e remover itens, colar uma lista
  inteira (do bloco de notas, do WhatsApp ou de uma planilha, um produto por linha, como "20 pacotes de café")
  e marcar produtos da lista da loja.
- **Lista de produtos da loja:** todo produto usado numa cotação fica salvo em **Produtos**, com a última
  quantidade. Na cotação seguinte é só marcar. Dá para corrigir, juntar repetidos e apagar.
- **Repetir cotação:** cria uma cotação nova com a mesma lista e, se quiser, chama os mesmos fornecedores
  (cada um ganha um link novo). Conta como cotação nova no limite do plano.
- **Prazo para responder:** o lojista escolhe dia e hora. O prazo vai no convite e no link do fornecedor,
  e depois dele o link para de aceitar respostas (tirar o prazo reabre).
- **Lembrete:** para quem ainda não respondeu, o botão "Lembrar pelo WhatsApp" abre o WhatsApp com um
  lembrete pronto (com o prazo, se tiver). Quem manda é o lojista.
- **Fornecedores:** cada fornecedor chamado ganha um link único. O botão "Enviar pelo WhatsApp" abre o
  WhatsApp com o convite pronto, e o lojista confere antes de mandar. Os fornecedores ficam salvos para as próximas cotações.
- **Resposta do fornecedor:** pelo link, sem cadastro, ele informa o preço de cada item, o prazo de entrega,
  a condição de pagamento e uma observação. Pode atualizar enquanto a cotação estiver aberta.
- **Comparação:** tabela com o menor preço de cada item marcado, total por fornecedor e a sugestão de
  dividir ou não o pedido (dividir só é sugerido quando economiza pelo menos R$ 20,00). O lojista pode
  tocar em outro preço para comprar aquele item de outro fornecedor.
- **Pedidos:** um pedido por fornecedor, com texto para copiar, link para abrir no WhatsApp e versão para imprimir (ou salvar em PDF pelo navegador).
- **Encerrar cotação:** depois de encerrada, os links dos fornecedores não aceitam mais respostas.
- **Planilha:** a comparação e o histórico de preços baixam em CSV, que abre no Excel e no Google Planilhas
  (separado por ponto e vírgula, com vírgula nos centavos).
- **Economia:** a tela Economia mostra, por mês, quanto a loja pagou nas cotações encerradas e quanto
  economizou: a diferença entre a média dos preços cotados e o preço escolhido, item por item (só contam
  itens com pelo menos dois preços). Mostra também a diferença para o preço mais caro e os últimos 6 meses.

- **Histórico de preços:** ao encerrar uma cotação, o preço escolhido de cada item fica guardado como
  o que foi pago, junto com o que os outros fornecedores cotaram. A tela Histórico mostra, por produto,
  o último preço pago, a variação sobre a compra anterior, um gráfico por fornecedor e todas as cotações.
  Produtos com o mesmo nome (sem contar acento, maiúscula e pontuação) e a mesma unidade contam como um só.
  Reabrir a cotação tira os preços dela do histórico até encerrar de novo.
- **Alerta de aumento:** na comparação, o preço que passa do último valor pago pelo produto mais um
  limite fica marcado, com um resumo no topo. O limite padrão é **10%** e cada loja muda em Conta (0 desliga).
- **Planos:** Grátis com **5 cotações por mês** e só o acesso do dono; Pro com cotações sem limite e
  **até 5 acessos** (contando o dono), por **R$ 39,90 a cada 30 dias**. Tudo isso é configurável (veja abaixo).
  Ao passar do limite, o sistema leva para a tela de planos.
- **Assinatura por Pix (Efí):** o dono gera um Pix (QR Code e copia e cola). Quando o banco confirma,
  a Efí avisa o sistema e o Pro é liberado na hora. Cada pagamento soma 30 dias ao vencimento. Não há
  cobrança automática: 5 dias antes de vencer aparece o aviso para renovar, e depois de vencer a loja
  volta sozinha para o Grátis (os acessos extras ficam bloqueados até renovar; nada é apagado).
- **Equipe e papéis:** no Pro, o dono gera um convite com link para outra pessoa da loja criar a própria senha,
  já com um papel: **comprador** (monta cotações, chama fornecedores e pede aprovação da compra),
  **aprovador** (também aprova pedidos, encerra cotações e vê a atividade) ou **só leitura** (vê tudo e não muda nada).
  O dono muda o papel e a loja de cada pessoa em Equipe. Só o dono mexe em plano, lojas e equipe.
  Quem já estava na equipe antes dos papéis ficou como aprovador, que é o que podia fazer antes.
- **Atividade:** dono e aprovadores veem quem fez o quê (criou, encerrou, aprovou pedido, pediu desconto,
  importou nota, mudou papel) na tela Atividade e no fim de cada cotação.

### Segurança, cópias e uso no dia a dia

- **Lembretes do dia:** `/lembretes` junta, de todas as cotações abertas, quem não respondeu e tem prazo hoje ou amanhã (sem prazo,
  depois de 2 dias). Cada toque abre o WhatsApp com o texto pronto e anota a hora e quem lembrou. Aparece também na tela Hoje.
- **Cadastros repetidos:** em Produtos ou Fornecedores > Repetidos, o sistema sugere os que parecem o mesmo e o dono ou um
  aprovador escolhe qual fica. Histórico, estoque, pedidos, cotações, contas e o resto passam para ele. Não dá para desfazer.
  O nome antigo de um produto, digitado ou importado depois, cai no produto que ficou. Produtos precisam ter a mesma unidade.
- **Ajuda:** `/ajuda`, com respostas curtas e busca. As perguntas ficam em `src/core/help.js`.
- **Excluir a conta:** o dono pede em Conta > Meus dados, com a senha. São 15 dias para desistir; depois a loja, a equipe e
  todos os dados são apagados. As cópias de segurança já feitas ainda têm os dados até serem apagadas.
- **Privacidade e termos:** em Admin > Privacidade há um modelo de política (LGPD) e de termos. Preencha o responsável, peça
  a revisão de um advogado e publique. Antes disso as páginas `/privacidade` e `/termos` não aparecem para ninguém.
- **Trocar senha:** em Conta > Trocar senha, com a senha atual. Desconecta os outros aparelhos e avisa por e-mail.
- **Rascunho do fornecedor:** o que o fornecedor digita no link fica guardado no aparelho dele até enviar (7 dias no máximo).
  Se a tela fechar, na volta aparece "Usar o que digitei".
- **Envio sem repetir:** dois toques seguidos no mesmo botão mandam o formulário uma vez só.
- **Páginas:** Cotações mostra 50 por página e Atividade, 100, com filtro por pessoa.
- **Cópia de segurança:** uma cópia do banco por dia, conferida, com o sistema no ar (veja Cópia de segurança).
- **Limites por IP:** depois de 50 logins errados em 15 minutos, o IP espera; contas novas, até 10 por hora. Não valem para
  endereços da rede interna, então atrás de um proxy é preciso `TRUST_PROXY=true`.
- **Erros com código:** a tela de erro mostra um código, e o mesmo código aparece no registro do servidor.

### Menos digitação e mais controle

- **Preços da última vez:** no link, o fornecedor vê o último preço que ele mesmo deu para cada produto e preenche os que
  estão em branco com um toque. Só aparecem os preços dele, nunca os de outro fornecedor.
- **Recado para os fornecedores:** um texto por cotação, no alto do link de todos os fornecedores.
- **Resumo do que enviou:** depois de responder, o fornecedor copia ou compartilha a própria resposta.
- **Itens repetidos:** a cotação avisa quando o mesmo produto, na mesma unidade, está duas vezes na lista e junta somando as
  quantidades. Depois do primeiro pedido enviado, a lista não é mais mexida.
- **Comprar tudo de um fornecedor:** na comparação, escolhe de uma vez todos os itens que ele cotou.
- **Comparação no celular:** o nome do produto fica à vista ao rolar para o lado, e dá para lembrar pelo WhatsApp quem falta.
- **Chegou tudo certo:** confere a entrega inteira com um toque, sem abrir item por item.
- **Pagar várias contas:** em A pagar, marque as contas e escolha o dia e a forma uma vez só. A tela também tem busca.
- **Planilhas:** produtos, fornecedores e atividade em CSV. A de produtos volta por Importar planilha.
- **Importar fornecedores:** `/importar-fornecedores` lê a lista colada e mostra o que é novo antes de gravar.
- **Busca:** também acha as telas do sistema e as perguntas da Ajuda, e no celular tem um botão no alto.
- **Tamanho da letra:** em Conta, normal, grande ou maior. Fica guardado no aparelho.
- **Senhas fáceis:** "12345678", "senha123", o próprio e-mail ou o nome da loja são recusados em senhas novas.
- **Aviso para todas as lojas e espaço no servidor:** em Admin > Início. O aviso pode ter data para sair, e a tela alerta
  quando sobra menos de 1 GB no disco.

### Cotação mais rápida e buscas

- **Link aberto:** a cotação mostra quando cada fornecedor abriu o link. A prévia do WhatsApp e a própria loja não contam.
- **Não vou cotar:** pelo link, o fornecedor avisa que não vai cotar desta vez, com o motivo. Ele sai dos lembretes e pode mudar
  de ideia mandando os preços.
- **Resposta sem esquecer item:** o link mostra quantos itens já têm preço, Enter passa para o próximo e, com itens em branco,
  o sistema pergunta antes de enviar.
- **Prazo de um toque:** hoje às 18h, amanhã ao meio-dia, amanhã às 18h ou em 2 dias.
- **Fornecedor sem repetir:** cadastrar um nome que já existe usa o cadastro antigo. Número de WhatsApp sem DDD ou incompleto é avisado.
- **Buscas:** em Cotações (nome e situação), Produtos (nome, categoria, código ou só os que estão acabando), Fornecedores,
  Histórico e Admin > Lojas, sem contar acento.
- **Nada se perde:** aviso ao sair com mudanças não salvas e quando a internet cai. Os botões de apagar perguntam antes.
- **Meus dados:** em Conta, cada pessoa muda o nome e o e-mail, e o dono muda o nome da loja. Com o envio de e-mail ligado, o e-mail
  novo só vale depois de confirmado.
- **Compartilhar e senha:** convites e pedidos abrem o menu de compartilhar do celular, e as telas de senha têm o botão Mostrar.
- **Teclado:** a tecla `/` vai para a busca geral, e o primeiro Tab da página oferece pular para o conteúdo.
- **Aparelho novo:** quem entra num tipo de aparelho que nunca usou recebe um aviso por e-mail.

### Funções avançadas

- **Situação do pedido:** cada pedido passa por rascunho, **enviado**, **entregue** e **conferido**. Marcar como
  enviado é a aprovação da compra (só dono e aprovador). Na entrega, a conferência é item por item: quanto chegou,
  uma observação e uma nota de 1 a 5 para o fornecedor. Enquanto não foi entregue, dá para desfazer.
- **Avaliação do fornecedor:** a partir dos pedidos conferidos, cada fornecedor ganha a média das notas,
  a parte das entregas que chegou no prazo que ele mesmo prometeu e quantos itens faltaram. Aparece na
  comparação, ao lado do nome, e em Fornecedores.
- **Pedido de desconto:** na comparação, "Pedir desconto" abre um texto pronto para o WhatsApp, com um valor-alvo
  opcional. O fornecedor vê o pedido no mesmo link e responde baixando os preços ou mantendo, mesmo depois do
  prazo da cotação. A comparação mostra a resposta e quanto o total baixou.
- **Aviso de resposta:** o menu mostra quantas respostas novas chegaram em Cotações, e cada cotação mostra as suas.
  Com o envio de e-mail configurado, quem deixou o aviso ligado em Conta recebe um e-mail quando um fornecedor
  responde (no máximo um a cada 30 minutos por fornecedor).
- **Relatórios:** gasto dos últimos 6 ou 12 meses, mês a mês em gráfico, por fornecedor, por categoria e por produto,
  com a planilha em CSV. Conta o que foi comprado nas cotações encerradas e nas notas fiscais importadas.
- **Categorias:** cada item e cada produto pode ter uma categoria (Mercearia, Bebidas, Limpeza...). A lista da cotação,
  o link do fornecedor e a comparação aparecem agrupados. O produto lembra a categoria para as próximas cotações.
- **Cotação recorrente:** numa cotação, "Repetir sozinha" escolhe toda semana (um dia da semana) ou todo mês (dia 1 a 28).
  No dia, às 7h de São Paulo, uma cotação nova com a mesma lista aparece pronta, com links novos para os mesmos
  fornecedores, se quiser. **Nada é mandado aos fornecedores sozinho:** o lojista confere e manda pelo WhatsApp.
  Conta no limite de cotações do plano; quando o limite acaba, a cotação não é criada e o motivo aparece em Recorrentes.
- **Várias lojas:** em Conta > Lojas o dono cria filiais. Cada loja tem as suas cotações, e a troca de loja fica no topo.
  Uma pessoa da equipe pode ficar presa a uma loja só. Fornecedores, produtos e o limite de cotações do plano são da conta
  toda. O Grátis tem 1 loja e o Pro, 3 (configurável). Ao voltar para o Grátis, as lojas extras ficam só para consulta.
- **Importar NF-e:** em Histórico > Notas fiscais, o lojista envia o XML de uma nota de compra (até 2,5 MB). O sistema mostra
  os itens para conferir, sugere o produto parecido da lista e o fornecedor pelo nome, e só grava depois de confirmar.
  Os preços entram no histórico como compra, com a data da emissão, e nos relatórios (não entram na Economia, que compara
  cotações). A mesma nota não entra duas vezes, e dá para desfazer a importação.

### Compras, estoque, contas e segurança

- **Frete e pedido mínimo:** no link da cotação, o fornecedor pode informar frete, pedido mínimo e a partir de quanto o
  frete é grátis (a loja também pode anotar na comparação). A comparação mostra a divisão de hoje com o frete, avisa quem
  ficou abaixo do mínimo e sugere a divisão mais barata somando o frete. "Usar esta divisão" muda a escolha. O pedido
  enviado guarda o frete.
- **Alerta de preço:** além da comparação, a lista de cotações mostra "preços subiram" nas cotações abertas, e o e-mail de
  resposta do fornecedor lista os preços bem acima da última compra (o limite em % fica em Conta).
- **Estoque e reposição:** em Produtos, cada produto pode ter código de barras, estoque atual e estoque mínimo. A conferência
  da entrega soma no estoque. Em Cotações > Reposição aparecem os produtos no mínimo e os que já passaram do intervalo de
  costume entre as compras (a partir de 3 compras); os marcados viram uma cotação nova, sem mandar nada a ninguém.
  O estoque é da conta toda, não separado por loja.
- **Aprovação por valor:** em Conta, o dono define um limite. Quem compra marca como enviado sozinho os pedidos até esse
  valor (com frete); acima dele, pede aprovação. Sem limite, tudo continua precisando de aprovação, como antes. Quem aprova
  vê as pendências em Cotações > Compras para aprovar e, com o e-mail configurado, recebe um aviso.
- **Contas a pagar:** ao marcar um pedido como enviado, as parcelas entram em A pagar pela condição de pagamento que o
  fornecedor informou ("Pix", "28/56 dias", "3x"...). Quando a condição não é entendida, a parcela vence no dia com um aviso
  para conferir. Dá para lançar contas à mão, marcar como paga, mudar vencimento e valor, ver o calendário do mês e baixar
  a planilha. Pedidos enviados antes desta versão não geram parcelas.
- **Portal do fornecedor:** em Fornecedores, "Criar link do portal" gera um link sem senha em que o fornecedor vê todas as
  cotações e pedidos que a loja mandou para ele e confirma os pedidos. Dá para trocar o link ou desligar.
- **Código de barras:** na cotação, "Adicionar pelo código de barras" aceita leitor USB, digitação ou a câmera do celular
  (nos navegadores que leem código de barras, como o Chrome no Android; precisa de HTTPS). Código desconhecido pede o nome
  e fica guardado no produto. A importação de NF-e também guarda o código (EAN) dos produtos.
- **App no celular:** o site pode ser instalado na tela inicial (manifesto e service worker). O app guarda só o estilo, o
  script e a página "sem internet"; as telas com dados sempre vêm do servidor. Precisa de HTTPS. Os ícones saem de
  `node scripts/make-icons.js`.
- **Resumo semanal:** toda segunda de manhã, dono e aprovadores recebem por e-mail o resumo da semana (compras, economia,
  cotações abertas, entregas e contas). Só com o envio de e-mail configurado, só quando há o que contar, e cada pessoa
  desliga em Conta > Resumo semanal, onde também vê como fica.
- **Verificação em duas etapas:** opcional para cada pessoa, em Conta, e obrigatória para quem administra (como no
  RG Notas; `ADMIN_2FA_REQUIRED=false` desliga). Usa um aplicativo autenticador (código de 6 números) e vem depois do
  código do e-mail ou da senha. Quem administra e ainda não usa cadastra o aplicativo no próprio login e recebe ali os
  códigos de recuperação. Dá 8 códigos de recuperação; desligar pede o código do aplicativo (ou um de recuperação).
  Cada mudança (ligar, desligar, códigos novos, entrada com código de recuperação) avisa por e-mail. Quem perde o
  celular entra com um código de recuperação; o dono desliga para alguém da equipe, quem administra desliga para o
  dono de uma loja, e no servidor `npm run duas-etapas -- email desligar` desliga para qualquer conta (por exemplo,
  quem administra e perdeu o celular e os códigos). O segredo fica cifrado no banco.

### Fornecedores, entregas e organização

- **Marca por item:** no link da cotação, cada preço pode levar a marca ou uma observação curta ("Pilão", "caixa com 12").
  A comparação mostra embaixo do preço, e o pedido pelo WhatsApp e a cópia guardada do pedido levam a marca.
- **Validade da proposta:** o fornecedor pode dizer até quando os preços valem. A comparação mostra a data e marca a
  proposta vencida; na hora do pedido aparece o aviso para confirmar os preços antes.
- **Ficha do fornecedor:** em Fornecedores, "Ver ficha completa" guarda CNPJ ou CPF, e-mail, vendedor, dias de entrega e
  observações, e mostra cotações, respostas, pedidos, total comprado e avaliação. Fornecedor arquivado some da lista para
  chamar e das sugestões, mas o que ele já respondeu continua guardado.
- **Sugestão de fornecedores:** numa cotação aberta, "Quem já vendeu estes produtos" lista quem já cotou ou vendeu os
  mesmos produtos e ainda não foi chamado. Um toque chama o fornecedor (não manda nada: o link continua sendo enviado pelo
  lojista).
- **Orçamento por categoria:** em Relatórios > Orçamento (ou em /orcamento), o dono e quem aprova põem quanto querem gastar
  por mês em cada categoria. Conta o que foi comprado nas cotações encerradas, as notas importadas e os pedidos já enviados
  de cotações abertas. A comparação avisa quando a compra deixa a categoria perto do limite (80%) ou passa. A categoria vem
  do produto: o que não tem categoria entra em "Sem categoria".
- **Agenda de entregas:** em Cotações > Entregas, os pedidos enviados que ainda não chegaram, separados em atrasados, para
  hoje, próximos 7 dias, depois e sem data, e os que chegaram e falta conferir. O botão na lista de cotações mostra quantos
  estão atrasados ou são para hoje.
- **Conversa da equipe:** cada cotação tem um espaço para recados da equipe ("o café deles veio vencido"). Só quem é da
  conta vê; cada um apaga o próprio recado e o dono apaga qualquer um. Os fornecedores não veem.
- **Abatimento da falta:** ao conferir a entrega com falta, o valor do que faltou é descontado das parcelas ainda não pagas
  desse pedido (da última para a primeira), com uma observação na conta. Corrigir a conferência ajusta o desconto. Parcela
  já paga não muda: o que sobra aparece como crédito a pedir, com o aviso da falta pronto para o WhatsApp.
- **Busca:** a caixa "Buscar" no topo (ou /busca) procura de uma vez em cotações (pelo nome e pelos produtos), produtos
  (nome, código de barras, categoria), fornecedores, contas a pagar e notas fiscais, sem diferença de acento.
- **Exportar os dados:** em Conta > Mais, o dono baixa todos os dados da conta num arquivo JSON (cotações, respostas,
  pedidos, fornecedores, produtos, histórico, contas, notas, orçamento e atividade). Não vão senhas, códigos da verificação
  em duas etapas, links secretos dos fornecedores nem dados de pagamento da assinatura.

### Preços, loja e conferência

- **Preço-alvo de compra:** em Produtos, cada produto pode ter um preço-alvo. Na comparação aparece o alvo embaixo do
  nome, e um quadro avisa os itens em que o preço escolhido passou do alvo e quanto isso soma no pedido.
- **Preços de venda e margem:** em Produtos > Preços de venda (ou /precos-venda), cada produto com compra mostra o último
  custo, o preço de venda sugerido (custo mais o acréscimo desejado, arredondado de 10 em 10 centavos), a margem e o
  acréscimo de verdade. O acréscimo padrão é 30% e pode ser outro por categoria. Avisa o preço abaixo do custo, abaixo do
  acréscimo desejado e quando o custo mudou depois do último preço salvo. Nada muda sozinho: a loja salva.
- **Etiquetas de gôndola:** na tela de preços de venda, marque os produtos (ou escolha "Preços mudados nos últimos 7
  dias") e imprima as etiquetas pelo navegador: nome, preço grande, unidade, código de barras, loja e data.
- **Lista de faltas:** em Cotações > Faltas (ou /faltas), qualquer pessoa da equipe com acesso de compra anota o que está
  acabando, com quantidade opcional. Depois, um toque cria a cotação com os produtos marcados; o mesmo produto anotado
  duas vezes vira uma linha só, e sem quantidade usa a de costume. O botão na lista de cotações mostra quantas faltas há.
- **Ofertas extras do fornecedor:** no link da cotação, o fornecedor pode oferecer até 5 produtos que a loja não pediu
  (promoção, lançamento). A comparação mostra as ofertas; "Pôr na cotação" acrescenta o produto com o preço dele e
  "Dispensar" tira a oferta. O que a loja já decidiu não volta quando ele responde de novo.
- **Nota fiscal x pedido:** ao importar a NF-e, o sistema procura o pedido enviado do mesmo fornecedor (até 90 dias antes
  da nota) e compara linha a linha: preço acima ou abaixo, quantidade a mais ou a menos, outra unidade com o mesmo total,
  item que veio sem ser pedido e item pedido que não veio. Mostra quanto a nota cobra a mais e monta o texto para cobrar o
  fornecedor (o WhatsApp abre com o texto, quem manda é o lojista). Dá para escolher outro pedido ou nenhum. A ligação é
  pelo nome do produto e pelo código de barras, então vale conferir as linhas antes de cobrar.
- **Dados de entrega da loja:** em Lojas, cada loja guarda CNPJ ou CPF, endereço de entrega, telefone, horário de
  recebimento e recado para o entregador. Vão no link do fornecedor, no texto do pedido pelo WhatsApp e na impressão.
- **Aparelhos conectados:** em Conta > Aparelhos conectados, cada pessoa vê onde a conta está aberta (navegador, sistema,
  quando entrou, último uso e IP) e desconecta um aparelho ou todos os outros. Em Equipe, o dono desconecta alguém de
  todos os aparelhos. O identificador da sessão nunca vai para a página.
- **Problemas na entrega:** no pedido entregue, "Registrar problema na entrega" anota o produto, a quantidade e o que houve
  (avariado, vencido, errado, qualidade ruim). Fica pronto o pedido de troca para copiar ou abrir no WhatsApp, e em
  Cotações > Problemas na entrega (ou /ocorrencias) a loja marca como trocado, creditado ou sem solução.
- **Aviso de contas a vencer:** o menu "A pagar" mostra quantas contas estão atrasadas ou vencem hoje. Com o e-mail
  configurado, o dono e quem aprova recebem de manhã (a partir das 8h) um e-mail por dia quando há conta atrasada ou
  vencendo até depois de amanhã. Cada um desliga em Conta.

### Listas, contas, estoque e números da loja

- **Observação no item:** na cotação, "Observações para os fornecedores" deixa um recado curto por item (marca, validade,
  tamanho). Aparece no link do fornecedor como "A loja pede", no pedido, no texto do WhatsApp e na cópia da cotação.
- **Modelos de lista:** "Salvar esta lista como modelo" guarda os itens da cotação. Em Cotações > Modelos (ou /modelos)
  a loja muda o nome e as quantidades, tira itens e cria uma cotação nova com um toque, sem chamar fornecedor nenhum.
- **Saldo por fornecedor:** em A pagar > Saldo por fornecedor, cada fornecedor mostra o que está em aberto, o que já
  venceu, o próximo vencimento e o que foi pago nos últimos 90 dias, além de quanto vence em cada uma das próximas 8 semanas.
- **Vencimento em dia útil:** em A pagar, quem aprova liga uma opção que passa para o próximo dia útil o vencimento que
  cai em sábado, domingo ou feriado nacional (com Carnaval, Sexta-feira Santa e Corpus Christi). Vale para as parcelas
  novas e, se marcado, para as contas em aberto que ainda não venceram. Feriados estaduais e municipais não entram.
- **Perdas e quebras:** em Produtos > Perdas (ou /perdas), anota o que venceu, quebrou, sumiu ou foi para consumo da
  loja. O valor vem do último preço pago, a quantidade sai do estoque (sem deixar negativo) e volta se a perda for apagada.
- **Contagem de estoque:** em Produtos > Contagem (ou /contagem), digita o que foi contado na prateleira, por categoria.
  O estoque passa a ser o contado, e a contagem guarda a diferença de cada produto e quanto ela vale em dinheiro.
- **Inflação da loja:** em Relatórios > Inflação da loja (ou /inflacao), compara o preço médio pago no mês com o dos 3
  meses anteriores, produto a produto, pesado pelo que a loja comprou. Mostra quanto a mais (ou a menos) isso custou.
- **Curva ABC:** em Relatórios > Curva ABC (ou /curva-abc), separa os produtos pelo gasto em 3, 6 ou 12 meses: A são os
  que somam 80% do gasto, B os 15% seguintes e C o resto.
- **Pedidos sem nota:** em Notas > Pedidos sem nota (ou /pedidos-sem-nota), lista os pedidos entregues que ainda não têm
  NF-e ligada, do mais antigo para o mais novo. A loja pode marcar "Comprado sem nota" e desfazer depois.
- **Preços mudados pelo fornecedor:** quando o fornecedor responde de novo e muda um preço, a mudança fica guardada e a
  comparação mostra o preço de antes e o de agora, e quando ele tirou um preço.

### Rotina de compras, validades e fornecedores

- **Arquivar cotações:** uma cotação encerrada pode ser arquivada e sai da lista principal, sem sair do histórico, dos
  relatórios e da busca. "Ver cotações arquivadas" mostra as guardadas, e um botão arquiva de uma vez as encerradas há
  mais de 60 dias.
- **Contas fixas:** em A pagar > Contas fixas (ou /contas/fixas), aluguel, luz, contador e outras contas do mês entram
  sozinhas em A pagar no dia escolhido, uma vez por mês, até o mês de fim (se houver). Podem ser pausadas, e respeitam o
  vencimento em dia útil. Uma conta apagada em A pagar não volta.
- **Dia e forma do pagamento:** ao marcar uma conta como paga, dá para dizer o dia (não pode ser no futuro) e a forma
  (Pix, boleto, dinheiro, cartão, transferência, cheque). Em A pagar > Pagamentos do mês, o total pago no mês por forma e
  por fornecedor. A planilha de contas ganha a coluna "Forma de pagamento".
- **Validades:** ao conferir um pedido, anota a validade de cada produto que chegou. Em Produtos > Validades (ou
  /validades), o que venceu e o que vence em 7 e em 30 dias. Um lote vencido vira perda com um toque (com o valor do
  último preço pago e baixa no estoque), ou é marcado como "acabou". A lista de cotações avisa quando há algo vencendo.
- **Limite de crédito do fornecedor:** na ficha do fornecedor, a loja anota o limite de crédito. Na tela de pedidos,
  um aviso aparece quando o pedido mais o que já está em aberto em A pagar passa do limite.
- **Grupos de fornecedores:** em Fornecedores > Grupos (ou /grupos), a loja junta fornecedores (Mercearia, Hortifrúti,
  Bebidas) e chama o grupo inteiro numa cotação de uma vez. Quem já foi chamado ou está arquivado fica de fora.
- **Agenda de pedidos:** na ficha do fornecedor, os dias da semana em que a loja costuma fazer pedido para ele. Em
  Fornecedores > Agenda de pedidos (ou /agenda-pedidos), a semana com quem pedir em cada dia e o que costuma comprar de
  cada um. "Montar cotação" cria a cotação com esses produtos e já chama o fornecedor.
- **Cotar o que faltou:** quando a conferência mostra que um produto veio a menos, "Cotar o que faltou" cria uma cotação
  com a diferença e chama os fornecedores que responderam a cotação original (o que faltou só se a loja marcar).
- **Desempenho dos fornecedores:** em Fornecedores > Desempenho (ou /desempenho), em 3, 6 ou 12 meses: quantas cotações
  cada um respondeu, quanto da lista cotou, quantas vezes teve o menor preço, quanto ficou acima do menor quando não
  ganhou, e quantos pedidos recebeu e quanto somaram.
- **Importar produtos:** em Produtos > Importar planilha (ou /produtos/importar), cola as linhas copiadas do Excel ou de
  um CSV (produto, unidade, categoria, código de barras, estoque, mínimo, preço de venda). A prévia mostra o que é novo,
  o que muda e o que tem problema antes de gravar. Até 500 linhas por vez.

### Pagar, receber e o dia da loja

- **Código do boleto nas contas:** em cada conta de A pagar, cola a linha digitável (ou o código de barras) e o sistema
  confere os números, guarda o código e mostra um botão para copiar. Avisa quando o valor ou o vencimento do boleto
  não batem com a conta. "Lançar pelo código do boleto" cria a conta já com valor e vencimento tirados do código; conta de
  luz, água ou telefone (código que começa com 8) não traz o vencimento, e a data é informada à mão.
- **Chave Pix do fornecedor:** na ficha do fornecedor, a chave Pix (CPF, CNPJ, e-mail, telefone ou aleatória, com os
  números conferidos). As contas desse fornecedor em A pagar mostram o Pix copia e cola já com o valor, para colar no app
  do banco. O Cota Fácil não paga nada: quem paga é o lojista, no banco, conferindo o nome de quem recebe.
- **Prazo de pagamento na comparação:** com a taxa que o dinheiro custa ou rende para a loja ao mês, a comparação mostra
  quanto vale hoje o que cada fornecedor cobra, pelo prazo de pagamento escrito (30/60/90 dias, à vista), e avisa quando
  o prazo deixa outro fornecedor mais barato que o de menor preço.
- **Feriados da loja:** em A pagar, os feriados do estado e da cidade (de um ano só ou de todo ano). Com o vencimento em
  dia útil ligado, eles entram junto com os feriados nacionais, nas parcelas novas, nas contas fixas e, se a loja quiser,
  nas contas em aberto que já caem no dia.
- **Resposta anotada pela equipe:** quando o fornecedor passa os preços por telefone ou no papel, quem é da loja abre
  "Anotar resposta" no fornecedor e preenche a mesma tela do link. A resposta entra na comparação marcada como anotada,
  com o nome de quem anotou. Se o fornecedor depois responde pelo link, a resposta passa a ser dele.
- **Folha da cotação para imprimir:** a lista da cotação por categoria, com espaço para o preço e a marca escritos à mão,
  prazo, pagamento, validade e frete. Sai em branco ou com o nome do fornecedor.
- **Produto fora de linha:** em Produtos, "Fora de linha" tira o produto da reposição, da lista de produtos da cotação, dos preços de venda e da lista de faltas, sem
  apagar o histórico. "Voltar a comprar" traz de volta.
- **Quanto comprar pelo consumo:** a reposição mostra o consumo médio por semana (pelas compras dos últimos 120 dias) e
  calcula a quantidade para 7, 14 ou 30 dias, já tirando o estoque.
- **Data para receber:** na cotação, o dia em que a loja precisa receber. Ela vai no convite, no lembrete, no link do
  fornecedor e no pedido, e a comparação avisa quem, pelo prazo de entrega escrito, chega depois.
- **Hoje:** a primeira opção do menu junta o que pede atenção no dia: contas vencidas e do dia, entregas atrasadas e do
  dia, respostas novas, cotações com prazo terminando hoje, datas para receber chegando e as contagens de aprovações,
  reposição, faltas, validades e problemas de entrega.

### Negociar, conferir e acompanhar as compras

- **Bonificação:** no link da cotação, o fornecedor informa, item a item, quantas unidades manda de graça ("leve 12, pague
  10"). A comparação mostra o preço por unidade contando as unidades grátis, avisa quando isso deixa outro fornecedor mais
  barato e escolhe por esse preço com um toque. A anotação "+2 grátis" acompanha o item no pedido, para quem confere a entrega.
- **Fornecedor preferido:** em Produtos, o fornecedor preferido de cada produto (pela qualidade, pela marca ou pela
  confiança). Na comparação, um quadro mostra os itens em que ele não é o escolhido e quanto custa ficar com ele, e
  escolhe os preferidos com um toque.
- **Retorno para quem não ganhou:** na comparação, uma mensagem pronta para cada fornecedor que perdeu algum item,
  dizendo em quais itens o preço ficou acima e quanto, em porcentagem, sem dizer quem ganhou nem o preço dele. Copia ou
  abre no WhatsApp.
- **Pedido direto:** para o fornecedor de sempre, sem cotar: escolhe o fornecedor, marca os produtos (com o último preço
  pago a ele já preenchido) e gera o pedido, que segue como qualquer outro para Pedidos, A pagar e o histórico.
- **Duplicatas da NF-e:** a nota importada traz as parcelas a pagar (duplicatas). Um toque as lança em A pagar com os
  vencimentos da nota e, se a loja quiser, tira as parcelas em aberto do pedido ligado, para não pagar duas vezes.
  Desfazer a importação tira as parcelas ainda não pagas.
- **Custo com impostos:** ao conferir a nota, o sistema soma IPI, ICMS-ST, FCP-ST, frete, seguro e outras despesas de cada
  item e mostra o custo de verdade por unidade. "Gravar com impostos e despesas no preço" leva esse custo para o histórico
  e a margem.
- **Créditos com fornecedores:** valores que o fornecedor ficou devendo (avaria creditada, falta numa entrega já paga,
  devolução). O crédito aparece na conta do mesmo fornecedor em A pagar e abate com um toque; o que sobra continua para a
  próxima conta. Problemas de entrega creditados e faltas não abatidas aparecem como sugestão.
- **Conferir o extrato do banco:** em A pagar, manda o extrato baixado do banco (OFX ou planilha CSV). O sistema liga cada
  saída de dinheiro à conta em aberto de mesmo valor com vencimento perto e a loja confirma quais marcar como pagas, no dia
  e na forma (Pix, boleto...) do extrato. O arquivo não fica guardado e nada é enviado ao banco.
- **Indicadores de compras:** total comprado, valor médio do pedido, prazo médio de pagamento, entrega no prazo, tempo de
  entrega, compras com 2 ou mais propostas, quanto os maiores fornecedores levam e faltas, em 3, 6 ou 12 meses.
- **Vasilhames:** engradados, garrafões, botijões e caixas que o fornecedor deixa e leva de volta. Anota o que chegou e o
  que voltou; o saldo de cada fornecedor aparece na lista e na ficha dele, com o valor quando informado.

### Regras, acordos, caixa e concorrência

- **Mínimo de propostas:** em Conta > Regras de compra, o dono escolhe quantas propostas uma cotação precisa ter (2 a 5)
  antes de comprar. Abaixo disso, quem compra não manda o pedido; quem aprova pode mandar, escrevendo o motivo.
  Começa desligado.
- **Motivo fora do menor preço:** também em Regras de compra. Ligado, o pedido que leva algum item mais caro que o menor
  preço cotado mostra a diferença e só vai com o motivo escrito, que fica guardado no pedido e no registro de atividade.
- **Compras acima do menor preço:** em Relatórios, quanto foi pago a mais que o menor preço cotado nos últimos 3, 6 ou 12
  meses, pedido a pedido, com o motivo de cada um.
- **Preço combinado com fornecedor:** em Fornecedores, o preço acertado de um produto com um fornecedor, com validade se
  quiser. A comparação avisa quando ele cota acima do combinado, não dá preço ou não é o escolhido, com a cobrança pronta
  para copiar ou abrir no WhatsApp, e o pedido direto já vem com o preço combinado.
- **Validade mínima no recebimento:** em Produtos, quantos dias de validade cada produto precisa ter ao chegar. O link da
  cotação mostra isso ao fornecedor, e o pedido avisa o lote que chegou com validade menor, com o aviso pronto.
- **Preço da concorrência:** em Produtos, anota o preço que viu em outro mercado. A tela mostra o último preço de cada
  concorrente dos últimos 90 dias e quanto o seu preço de venda está acima ou abaixo do menor.
- **Vendas do dia:** em A pagar, anota o total vendido em cada dia, por loja. Anotar de novo o mesmo dia troca o valor.
- **Fluxo de caixa:** as próximas 8 semanas, com a entrada prevista pela média de vendas dos últimos 28 dias (com pelo
  menos 7 dias anotados), as contas a pagar em aberto e as contas fixas que ainda vão entrar. Com o saldo de hoje
  informado, avisa a semana em que o caixa fica negativo. É uma previsão, não um extrato.
- **Compras sobre vendas:** em Relatórios, quanto as compras representam das vendas, mês a mês, em 6 ou 12 meses.
- **Documentos do fornecedor:** na ficha do fornecedor, alvará, licença sanitária, certidões e contratos com a validade.
  Uma tela junta os vencidos e os que vencem em 30 dias, e a tela Hoje avisa.

### Planejar, receber e negociar

- **Encomendas de clientes:** em Cotações > Encomendas, o que um cliente pediu para a loja trazer: nome, telefone, produto,
  valor, sinal e para quando. Um toque põe o produto na lista de faltas. Quando chega, o aviso ao cliente fica pronto
  para copiar ou abrir no WhatsApp, com o que falta pagar, e a tela Hoje mostra as que esperam o cliente.
- **Recebimento com temperatura:** no pedido entregue, anota a temperatura dos refrigerados e congelados, se o veículo
  estava limpo e as embalagens inteiras. O que passar do limite (7 °C e -12 °C, que o dono pode mudar) fica marcado.
  A tela Recebimento de mercadorias junta os registros de 30, 90 ou 365 dias, para imprimir.
- **Visitas de vendedores:** quando o vendedor passou, o que foi conversado e quando volta. A tela mostra as próximas
  visitas e quem ficou de voltar e não voltou; a ficha do fornecedor mostra as últimas, e a tela Hoje, as do dia.
- **Metas com fornecedor:** a meta de compras que dá bônus, desconto ou brinde. Soma os pedidos enviados ao fornecedor
  no período e as notas importadas sem pedido, mostra quanto falta, quanto por semana e se o ritmo de agora alcança.
- **Tempo de resposta dos fornecedores:** quanto cada um leva para responder (a mediana, da criação da cotação até a
  resposta pelo link), quantos responderam e quantos em até 24 horas, em 3, 6 ou 12 meses.
- **Sazonalidade:** o que a loja comprou no mesmo mês do ano passado (este mês ou o próximo) e quanto já comprou agora.
  Os produtos marcados viram uma cotação, sem chamar nenhum fornecedor.
- **Valor do estoque:** quanto vale o estoque, pela última contagem e o último preço pago, por categoria, com o dinheiro
  parado em produtos sem compra há mais de 60 dias e os que têm estoque mas nenhum preço. Baixa em planilha.
- **Comprar antes do aumento:** com o aumento anunciado (quanto e quando), mostra quanto comprar agora para cobrir 14, 30,
  60 ou 90 dias depois do aumento, a economia e o custo do dinheiro parado pela taxa da conta, e cria a cotação.
- **Desconto por pagar antes:** na conta a pagar, anota o desconto oferecido e até quando vale. Mostra quanto rende ao mês
  comparado com a taxa da conta, e "Paga hoje com desconto" baixa a conta com o valor menor e uma observação. Se o
  pagamento for desfeito, um toque volta ao valor cheio. A tela Hoje avisa os descontos que acabam em 2 dias.
- **Compras por pessoa:** para o dono e quem aprova, quem criou cotações, mandou e aprovou pedidos, quanto somou e quantos
  pedidos foram diretos, com uma proposta só ou com item acima do menor preço, em 3, 6 ou 12 meses.

### Ofertas, fiado e o dia a dia com fornecedores

- **Ofertas da loja:** o preço de oferta de cada produto, com o começo e o fim. Mostra o desconto sobre o preço normal, a
  margem na oferta pelo último custo e avisa quando fica abaixo do custo. Os cartazes "De / Por" saem prontos para imprimir,
  e a tela Hoje avisa as ofertas que acabam hoje ou amanhã.
- **Caderneta de fiado:** o que cada cliente levou para pagar depois e o que pagou, com saldo, limite e dias sem pagar.
  O lembrete para o cliente fica pronto para copiar ou abrir no WhatsApp. A tela Hoje mostra quem passou do limite ou
  está há mais de 30 dias sem pagar.
- **Tabelas de preço do fornecedor:** cola a tabela que o fornecedor mandou (planilha, WhatsApp ou PDF copiado). O sistema
  liga cada linha ao produto parecido, você confere antes de guardar, e a tela mostra o menor preço entre as tabelas que
  ainda valem, comparado com o último preço pago.
- **Fornecedor x fornecedor:** escolhe dois fornecedores e vê, nas cotações em que os dois deram preço para o mesmo produto,
  quem ganhou mais vezes, a diferença média e quanto custaria comprar tudo de um ou do outro, em 3, 6 ou 12 meses.
- **Produtos sem cotar:** o que a loja comprou nos últimos 6 meses e não passa por uma cotação com dois ou mais preços há
  mais de 60, 90 ou 180 dias. Os marcados viram uma cotação, sem chamar nenhum fornecedor.
- **Previsão de gasto:** quanto a loja deve gastar nos próximos 7, 15 ou 30 dias, por categoria, pelo consumo médio e o
  último preço pago, comparado com o orçamento da categoria. Baixa em planilha.
- **Contatos do fornecedor:** na ficha do fornecedor, quem é o vendedor, o financeiro e as entregas, com telefone e e-mail.
  A tela Contatos dos fornecedores junta todos, com busca.
- **Marcas não aceitas:** em Produtos, as marcas que a loja não aceita em cada produto. O fornecedor vê o aviso no link da
  cotação, e na comparação o preço com essa marca na observação fica marcado.
- **Juros e multas pagos:** na conta paga depois do vencimento, anota quanto pagou de juros e multa, com a porcentagem ao
  mês. O relatório soma por mês e por fornecedor, em 3, 6 ou 12 meses.
- **Tarefas da equipe:** o que precisa ser feito, para quem e até quando, ligado ou não a um fornecedor. As atrasadas e as
  de hoje aparecem na tela Hoje de quem vai fazer.

### Cheques, comodato, fichas técnicas e preços para o balcão

- **Cheques emitidos:** os cheques que a loja deu, à vista ou pré-datados, com quanto sai em cada uma das próximas 4 semanas.
  Marca quando compensou, voltou ou foi cancelado. Na conta de A pagar, "Pagar com cheque" marca a conta como paga e põe o
  cheque na lista. A tela Hoje avisa os que podem compensar até amanhã. O sistema não fala com o banco.
- **Equipamentos em comodato:** freezer, expositor ou chopeira que o fornecedor deixou na loja, com patrimônio, data do
  contrato e a condição combinada. Aparece na ficha do fornecedor, e a tela Hoje avisa contrato vencido ou acabando em 30 dias.
- **Datas comerciais:** as próximas datas de venda forte (Carnaval, Páscoa, Dia das Mães, Natal e outras), com o que a loja
  comprou nos 30 dias antes da mesma data no ano passado, comparado com o normal. Os marcados viram uma cotação.
- **Fichas técnicas:** para o que a loja produz. Soma os ingredientes pelo último preço pago (em gramas, quilos, mililitros
  ou litros, pelo conteúdo do produto), mais outros custos, e mostra o custo por unidade, o preço sugerido e a margem.
  Guarda o custo de um dia para mostrar quanto mudou depois.
- **Unidades por embalagem:** quem compra a caixa com 12 e vende a unidade anota 12, e Preços de venda, Ofertas e Margem
  passam a usar o custo de cada unidade.
- **Preço por quilo ou litro:** com o conteúdo de cada unidade vendida (500 g, 2 litro), as etiquetas, os cartazes de oferta
  e a tabela para clientes mostram o preço por quilo, litro ou metro. Embalagem e conteúdo ficam em Produtos > Embalagem e medida.
- **Cobertura do estoque:** por quantos dias o estoque de cada produto dura pelo consumo médio. Mostra o que acaba em até
  7 dias e o que passa de 30, 60 ou 90 dias de estoque, com o dinheiro parado.
- **Estoque mínimo sugerido:** o mínimo de cada produto pelo consumo dos dias até a mercadoria chegar (3, 7 ou 14), mais 50%
  de folga. Os marcados passam a valer na Reposição.
- **Tabela de preços para clientes:** os preços de venda, com as ofertas de hoje, por categoria, prontos para copiar, abrir
  no WhatsApp ou imprimir para o balcão.
- **Margem por categoria:** a margem média de cada categoria contra a desejada pelo acréscimo, a menor margem e quantos
  produtos estão abaixo do custo, abaixo do acréscimo ou sem preço de venda.

### Produção, equipamentos, preço certo e o que os clientes procuram

- **Compra pela produção:** escreva quanto vai produzir de cada ficha técnica. A conta soma os ingredientes de todas as fichas,
  converte para a unidade de compra (gramas viram sacos pelo conteúdo do produto), tira o estoque e arredonda para cima.
  Os marcados viram uma cotação, sem chamar fornecedor.
- **Equipamentos da loja:** balança, freezer, forno, ar-condicionado, com nota, garantia e de quantos em quantos dias fazer
  manutenção. Anota cada manutenção e conserto com o valor. A tela Hoje avisa manutenção atrasada ou nos próximos 7 dias e
  garantia acabando em 30 dias, e o equipamento mostra quando os consertos já passaram da metade do valor dele.
- **Ponto de equilíbrio:** quanto a loja precisa vender no mês para pagar as contas fixas e os outros custos (pró-labore,
  salários). Usa a margem média dos preços de venda, menos impostos e taxas, e compara com as vendas do dia já anotadas:
  quanto falta, quanto por dia nos dias que faltam e em quanto o mês fecha no ritmo de hoje.
- **Calculadora de preço:** o preço que paga o custo, os impostos, a taxa do cartão e outras porcentagens e ainda deixa a
  margem líquida desejada. Mostra para onde vai cada real, avisa quando o preço atual dá prejuízo e salva o preço no produto.
  As porcentagens guardadas também entram no ponto de equilíbrio.
- **Amostras de produtos:** o que o vendedor deixou para testar, com fornecedor, preço oferecido, nota de 1 a 5 e comentário.
  Aprovar pode já pôr o produto na lista, com o fornecedor preferido. A tela Hoje lembra amostras em teste há mais de 14 dias.
- **Procura sem estoque:** anote em segundos quando um cliente pede algo que a loja não tem. O ranking dos últimos 7, 30 ou
  90 dias mostra o que mais procuram, e os marcados vão para a lista de faltas com quantas vezes foram pedidos.
- **Compras por loja:** quanto cada loja comprou mês a mês (3, 6 ou 12 meses), a fatia de cada uma, a compra média e a
  categoria que mais pesa.
- **Perdas por fornecedor:** cada perda vai para o último fornecedor que vendeu o produto antes dela, com quanto isso pesa
  sobre o que foi comprado dele e os produtos que mais se perdem.
- **Reajuste por fornecedor:** quanto cada fornecedor subiu ou baixou os preços no período, comparando o primeiro e o último
  preço de cada produto e pesando pelo que a loja gastou. Bom para levar à negociação.
- **Produtos substitutos:** o que pode ir no lugar de outro (outra marca, outro tamanho). Na comparação, os itens que nenhum
  fornecedor cotou mostram o substituto, e um toque põe ele na cotação.

### Caixa, vencimentos, cestas e fornecedores

- **Despesas do caixa:** o gelo, o gás, o produto de limpeza, o lanche do entregador. Anote cada gasto pequeno com categoria
  e forma de pagamento e veja o total do mês por categoria, comparado com os dois meses anteriores e a média.
- **Rebaixa por vencimento:** os lotes que vencem em até 15 dias com um preço sugerido (10% a 50% de desconto, pelos dias que
  faltam), sem descer abaixo do custo até os 2 últimos dias. Um toque cria a oferta da loja até o dia em que o lote vence.
  A tela Hoje avisa os produtos para rebaixar nos próximos 5 dias.
- **Endereço dos produtos:** corredor, prateleira, câmara fria. Anote em lista e imprima o roteiro da loja na ordem em que
  se anda, com espaço para anotar a contagem.
- **Cestas e kits:** junte produtos numa cesta, veja o custo pelo último preço pago, o preço sugerido pelo acréscimo, a margem
  e quanto o cliente economiza contra os itens avulsos. Para montar várias, a compra é somada e vira uma cotação.
- **Contas repetidas:** contas em aberto com o mesmo código de boleto, ou o mesmo fornecedor e valor vencendo com até 7 dias
  de diferença. Marque "não é repetida" ou apague a que sobra. A tela Hoje avisa quando aparece uma.
- **Fornecedor suspenso:** suspenda um fornecedor com o motivo e, se quiser, até quando, sem arquivar. Ele aparece com aviso
  nas cotações e na lista de suspensos.
- **Contagem rotativa:** cada categoria com a última contagem e quando contar de novo (a cada 7, 15, 30, 60 ou 90 dias), as
  atrasadas primeiro, e um toque abre a contagem só daquela categoria. A tela Hoje avisa as categorias atrasadas.
- **Desconto por quantidade:** o fornecedor baixa o preço se levar mais. A conta mostra a economia, quanto tempo a compra dura,
  o custo do dinheiro parado e o que venceria antes de vender, e diz se vale a pena.
- **Extrato para o fornecedor:** pedidos, contas pagas e em aberto e créditos com um fornecedor no período, para imprimir ou
  abrir no WhatsApp e conferir se o controle dos dois bate.
- **Fornecedores parados:** de quem a loja comprou e parou há 60, 90 ou 180 dias, com quanto comprava antes, e os cadastrados
  de quem nunca comprou.

### Maquininhas, fotos, avisos, catálogo e o resultado do mês

- **Conciliação das maquininhas:** anote as vendas no cartão do dia por maquininha e tipo (débito, crédito, parcelado, Pix). O app
  usa a taxa e o prazo de cada maquininha para dizer quanto deve cair e em que dia, marca o que caiu e avisa na tela Hoje o que não
  caiu no dia ou caiu com valor diferente (aceita até R$ 1,00 de diferença). A venda guarda a taxa e o prazo do dia em que foi anotada.
- **Fotos e comprovantes:** guarde a foto do comprovante de uma conta paga, da mercadoria avariada, da reclamação, de um documento
  da loja ou do recebimento, ou um PDF. A foto é diminuída no próprio celular (até 1,5 MB), o tipo é conferido pelo conteúdo
  (JPG, PNG, WebP ou PDF) e o arquivo fica no banco, dentro da cópia de segurança.
- **Avisos no celular:** notificação no celular (Web Push) quando um fornecedor responde, quando há conta atrasada ou vencendo em
  até 2 dias e quando uma entrega passou do dia. Funciona sem o e-mail configurado. Cada pessoa liga no próprio aparelho e escolhe
  os avisos. No iPhone, só com o Cota Fácil adicionado à tela de início. A chave do servidor é criada sozinha e guardada cifrada.
- **Catálogo para clientes:** uma página pública (link difícil de adivinhar, que dá para trocar) com os produtos e preços de venda
  escolhidos. O cliente escolhe as quantidades e faz o pedido: os itens entram em Encomendas de clientes e o cliente pode avisar a
  loja pelo WhatsApp com o pedido escrito. No máximo 3 pedidos por minuto por aparelho e 200 por dia.
- **Lote e recall:** anote o lote junto com a validade (no pedido entregue ou em Validades). Quando há um recall, o app mostra se a
  loja recebeu o lote, de quem, quando e quanto ainda tem, e anota as providências (retirado, trocado, descartado). Um toque cria a
  tarefa para a equipe tirar da venda.
- **Reciclagem e descarte:** papelão, plástico, óleo, latinha vendidos ao reciclador, com peso, preço por kg, quem buscou e o
  comprovante. Soma por material no mês e no ano e entra como receita no resultado do mês.
- **Cheques recebidos de clientes:** cheques pré-datados com o dia de depositar (a tela Hoje avisa), depositados, compensados,
  devolvidos (com o motivo do Banco Central) e repassados a fornecedor.
- **Resultado do mês:** vendas e outras receitas menos a mercadoria comprada, as contas pagas que não são mercadoria, as despesas
  do caixa, o pagamento da equipe fora de A pagar e as taxas das maquininhas. Mostra os últimos 6 meses. Só para o dono e quem aprova.
- **Conexão com o sistema da loja (API):** o dono cria uma chave (só o resumo dela fica no banco) para o caixa ou o ERP mandar as
  vendas do dia, os preços de venda e o estoque pelo código de barras, ou ler os produtos. A chave só faz o que foi marcado, só na
  loja escolhida, até 120 chamadas por minuto, e pode ser desligada a qualquer hora. Os endereços estão na própria tela.
- **Menu sob medida e primeiros passos:** cada pessoa escolhe até 12 atalhos, que aparecem abaixo do menu em todas as telas, e
  esconde do menu o que não usa. Os primeiros passos mostram o caminho para a loja nova começar e aparecem em Hoje até ficarem
  prontos ou serem escondidos.

### Convênios, cartão da loja, contratos, equipe e impostos

- **Convênios com empresas:** os funcionários de uma empresa compram e a empresa paga de uma vez. Cada pessoa pode ter um limite
  (passar dele pede uma marcação). O fechamento junta as compras até o dia escolhido, tira o desconto do convênio, dá o vencimento e
  monta o texto e o extrato por pessoa para a loja mandar. Dá para anotar o recebimento e desfazer um fechamento ainda não pago.
- **Cartão de crédito da loja:** as compras no cartão da empresa, à vista ou em até 24 parcelas. Pelo dia do fechamento e do
  vencimento, cada parcela vai para a fatura certa. A fatura é lançada em A pagar com um toque e atualizada se mudar depois (até
  ser paga), e a tela Hoje avisa a fatura fechada que vence em até 7 dias sem estar em A pagar. Só os 4 últimos números do cartão.
- **Contratos da loja:** aluguel, internet, sistema, alarme, contador: fim, renovação automática, aviso prévio, mês e índice do
  reajuste e multa. A tela Hoje avisa quando o contrato entra no prazo do aviso prévio. Reajustes e renovações ficam anotados.
- **Obras e reformas:** orçamento total e por etapa, cada gasto (pago ou a pagar), quanto falta e quando passou do previsto.
- **Treinamentos da equipe:** curso, quem fez (várias pessoas de uma vez), quando e até quando vale. O curso refeito substitui o
  antigo, e a tela Hoje avisa o que vence em 30 dias.
- **Faltas e atrasos:** faltas, atrasos e saídas mais cedo, com ou sem justificativa, o resumo do mês por pessoa e os últimos 12
  meses de cada um. Só para o dono e quem aprova.
- **Mural de avisos:** recados para a equipe, fixos no alto ou com data para sair. Cada pessoa marca que leu (até quem é só
  leitura), quem publicou vê quem falta, e a tela Hoje mostra os avisos não lidos.
- **Pesquisa de satisfação:** link público (difícil de adivinhar, dá para trocar) em que o cliente dá uma nota de 0 a 10 e um
  comentário. Mostra a nota de recomendação (NPS) e a média do mês e dos últimos 6 meses, e um cartaz para imprimir. No máximo 3
  respostas por minuto por aparelho e 300 por dia. O contato deixado pelo cliente só aparece para o dono e quem aprova.
- **Recibos de pagamento:** recibo numerado para diarista, frete ou conserto, com o valor por extenso e o CPF ou CNPJ conferido,
  para imprimir e a pessoa assinar. Recibo cancelado não reaproveita o número.
- **Agenda de impostos e obrigações:** DAS, FGTS, INSS, salários, declarações anuais e taxas, todo mês ou todo ano, passando para
  o dia útil seguinte ou anterior quando cai em fim de semana ou feriado (os da loja também). Marca o que foi feito, com o valor,
  e a tela Hoje avisa o que vence no dia ou atrasou. As sugestões são as datas mais comuns: a loja confere com o contador.

### Achados e perdidos, sorteios, reuniões e equipe

- **Achados e perdidos:** o que o cliente esqueceu na loja, onde ficou guardado e para quem foi devolvido. Depois de 30 dias sem dono,
  a tela Hoje avisa quem aprova para anotar o destino (doado, descartado ou entregue à polícia).
- **Sorteios e promoções:** "a cada R$ 50, um cupom". O app conta os cupons de cada cliente, mostra a faixa de números de cada um,
  sorteia um número ao acaso no dia marcado e monta a mensagem para o ganhador (quem manda é a loja). Se o ganhador não retirar,
  dá para sortear outro sem ele. Lembra que sorteio com compra precisa de autorização do governo federal.
- **Reuniões da equipe:** pauta, ata e as tarefas combinadas, com quem faz e até quando. As tarefas atrasadas aparecem em Hoje e a
  ata sai em texto pronto para o grupo da equipe.
- **Vagas e candidatos:** vagas abertas, currículos, etapa de cada candidato, nota e texto pronto para divulgar a vaga. Os dados de
  quem não foi chamado podem ser apagados. Só para o dono e quem aprova.
- **Caixa de ideias:** qualquer pessoa da equipe, até quem só tem leitura, manda ideias (com ou sem o nome) e vota nas dos colegas.
  Quem aprova responde. A ideia sem nome não mostra quem mandou nem no registro de atividade nem na exportação.
- **Procedimentos da loja:** o passo a passo de cada tarefa. Cada pessoa marca que leu; mudar o texto cria uma versão nova e todos
  precisam ler de novo (a tela Hoje avisa).
- **Vale-transporte e vale-refeição:** quanto cada pessoa recebe no mês e quanto a loja paga, com o desconto de até 6% do salário no
  vale-transporte e os dias úteis do mês (com ou sem sábado, sem os feriados nacionais e os da loja). Só para o dono e quem aprova.
- **Advertências e elogios:** o histórico de cada pessoa nos últimos 12 meses. A advertência por escrito e a suspensão (até 30 dias)
  saem em folha para imprimir, com a linha de ciência. Só para o dono e quem aprova.
- **Exames ocupacionais:** admissional, periódico, retorno, mudança de função e demissional, com a validade (12 meses se não disser)
  e o aviso em Hoje do que vence em 30 dias. Guarda só se a pessoa está apta, nunca o diagnóstico. Só para o dono e quem aprova.
- **Reembolsos à equipe:** quem pagou do próprio bolso pede o reembolso; quem aprova aprova, recusa com o motivo e anota o pagamento.
  Quem não aprova vê só os próprios pedidos, e a tela Hoje avisa os pedidos esperando aprovação.

O sistema não manda mensagens para fornecedores. O WhatsApp abre com o texto pronto e quem manda é o lojista.
Os avisos no celular vão só para os aparelhos em que a própria pessoa ligou.
Os únicos e-mails que o sistema manda são o código para entrar, os avisos da verificação em duas etapas, o link de confirmação de e-mail, o de nova senha, o aviso de resposta
de fornecedor, o aviso de pedido de aprovação, o resumo semanal e o aviso de contas a vencer (para quem deixou ligado), e só depois que o envio
de e-mail é configurado (veja abaixo).

## Tecnologia escolhida e por quê

- **Node.js 22 + Express:** muito usado, fácil de achar ajuda e roda em qualquer VPS.
- **SQLite (better-sqlite3):** o banco é um arquivo só. Não precisa instalar nem manter um servidor de banco,
  e a cópia de segurança sai sozinha todo dia. Aguenta com folga o volume de um sistema de cotação de pequenos comércios.
  Se um dia precisar de mais, dá para migrar para PostgreSQL.
- **Páginas montadas no servidor:** sem etapa de build e sem framework de front-end. Funciona em celular
  simples e até sem JavaScript (o JavaScript só ajuda a copiar texto, imprimir e somar o total ao vivo).
- **Senhas com scrypt e sessões guardadas no banco**, usando só o que já vem no Node.
- **E-mail por SMTP com o que já vem no Node** (`net` e `tls`): funciona com Gmail, Outlook, Zoho,
  Brevo, Amazon SES e o e-mail da hospedagem, sem biblioteca extra.
- **Testes com o executor que já vem no Node** (`node --test`), sem dependências extras.

Só duas dependências: `express` e `better-sqlite3`.

## Rodar no seu computador

Precisa do Node.js 22 ou mais novo.

```bash
npm install
npm run exemplo   # opcional: cria uma conta com a cotação de exemplo e mostra a senha
npm start         # abre em http://localhost:3000
```

Para rodar os testes:

```bash
npm test
```

## Rodar com Docker

```bash
cp .env.example .env   # ajuste se quiser
docker compose up -d --build   # fica em 127.0.0.1:3000; o proxy com https vai na frente
docker compose run --rm app node src/seed.js   # opcional: conta de exemplo
```

O banco fica no volume `cotafacil-dados`.

## Cópia de segurança

O sistema faz uma cópia do banco por dia na pasta `backups`, ao lado do banco (no Docker, `/app/data/backups`), e guarda as
7 mais novas. `BACKUP_DIR` muda a pasta e `BACKUP_KEEP` muda quantas ficam (0 desliga). **Admin > Início** mostra a última
cópia e avisa se ela falhou. Para fazer uma na hora:

```bash
npm run backup                                      # fora do Docker
docker compose exec app node src/backup.js          # no Docker
```

Não copie o `cotafacil.db` na mão com o sistema ligado: o que foi gravado por último fica no arquivo `-wal` e se perderia.

Elas têm todos os dados das lojas, então guarde num lugar protegido.

### Cópia fora do servidor

As cópias acima ficam **no mesmo servidor**: se o disco se perder, elas vão junto. Para mandar uma para fora todo dia:

1. Crie um bucket **privado** num serviço compatível com S3 (Amazon S3, Cloudflare R2, Backblaze B2...) e uma chave que só
   possa gravar, ler e listar nele.
2. No `.env`, preencha `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET` e
   `BACKUP_PASSWORD` (16 letras ou mais). O endereço é o do serviço, sem o nome do bucket.
3. Reinicie e rode o comando da cópia na hora. **Admin > Início** mostra a data da última enviada ou o motivo da falha.

O arquivo sai compactado e cifrado. **Guarde a `BACKUP_PASSWORD` fora do servidor**: sem ela, nenhuma cópia enviada abre.
O sistema nunca apaga o que mandou; no serviço, crie uma regra que apague os arquivos antigos (por exemplo, depois de 30 dias)
e use o mesmo prazo em Admin > Privacidade.

### Restaurar uma cópia

Com o sistema **desligado**. Sem nada depois do comando, ele só lista as cópias:

```bash
docker compose stop
docker compose run --rm app node src/restaurar.js                  # lista
docker compose run --rm app node src/restaurar.js ultima           # volta a mais nova deste servidor
docker compose run --rm app node src/restaurar.js --fora ultima    # baixa e volta a mais nova de fora
docker compose up -d
```

Fora do Docker: `npm run restaurar -- ultima`. No lugar de `ultima` vale o nome de uma cópia da lista. O comando confere a cópia,
pede para digitar RESTAURAR e guarda o banco de agora na pasta das cópias, como `antes-de-restaurar-<data>.db` (apague quando
não precisar mais). Contas excluídas depois da cópia voltam com ela: exclua de novo. Num servidor novo, use o mesmo `.env`.

## Área de administração

Quem administra o sistema vê o link **Admin** no menu (`/admin`). Por padrão é o primeiro dono de conta
cadastrado; para escolher, ponha os e-mails em `ADMIN_EMAILS`. Para os outros, a área não aparece.

- **Início**: quantas lojas, quantas no plano pago, cotações e pagamentos do mês, se a cobrança e o e-mail
  estão ligados, um gráfico de contas novas por dia (últimos 30 dias), os últimos Pix recebidos e as lojas
  no plano pago com o vencimento de cada uma.
- **Lojas**: muda o plano de uma loja na mão (dar dias do plano pago, plano pago sem vencimento, voltar ao grátis).
  Também gera um **link de nova senha** (vale 24 horas) para mandar pelo WhatsApp a quem esqueceu a senha,
  o que funciona mesmo sem e-mail configurado, e marca o e-mail de uma loja como confirmado.
- **Configurações**:
  - **Planos**: nome, preço, quantos dias cada pagamento libera, cotações por mês (em branco é sem limite)
    e acessos de cada plano, quantos dias antes avisar para renovar, validade do Pix e se os limites valem.
    Vale na hora, sem reiniciar. Enquanto nada for salvo aqui, valem os valores do `.env`.
  - **Cobrança por Pix (Efí)**: ambiente, Client ID, Client Secret, certificado `.p12` (enviado pela tela),
    senha do certificado, chave Pix e IPs do aviso. A senha do aviso de pagamento é gerada sozinha. O botão
    **Testar na Efí e cadastrar o aviso** confere as credenciais e cadastra o aviso de pagamento na Efí.
  - **E-mail**: servidor SMTP, porta, segurança (SSL na 465 ou STARTTLS na 587), usuário, senha e remetente.
    O botão **Mandar um e-mail de teste** manda um e-mail para quem está na administração.

Os segredos salvos pela tela ficam cifrados no banco (AES-256-GCM) e nunca aparecem de volta: a tela só
diz se estão gravados. A chave vem de `CONFIG_SECRET` ou, sem ela, do arquivo `.chave-config` criado na pasta
do banco (no Docker, dentro do volume). Um backup só do arquivo do banco não leva a chave; se a chave se perder,
basta cadastrar as credenciais de novo.

O que for salvo na tela vale mais que o `.env`. Para voltar a usar o `.env`, use **Voltar aos valores do .env**
(planos), **Apagar credenciais** (cobrança) ou **Apagar e-mail** (e-mail).

### Envio de e-mail

Sem e-mail configurado, o sistema funciona como antes: o login é com senha, o cadastro entra direto, ninguém
precisa confirmar o e-mail, e quem esqueceu a senha pede para a administração gerar o link em **Admin > Lojas**.

Com o e-mail ligado (pela tela ou pelas variáveis `SMTP_`), a tela de entrar passa a mandar o código por e-mail
(a senha continua em **Entrar com senha**), as contas novas passam a confirmar o e-mail e
**Esqueci minha senha** passa a mandar o link. Contas que já existiam, pessoas da equipe e quem administra
não precisam confirmar. Para usar um Gmail, ative a verificação em duas etapas na conta Google, crie uma
"senha de app" e use `smtp.gmail.com`, porta 465, SSL, o próprio Gmail como usuário e a senha de app.
Para muitos e-mails por dia, um serviço como Brevo ou Amazon SES entrega melhor.

## Configuração

Todas as opções estão em `.env.example`. As principais:

| Variável | Para quê |
| --- | --- |
| `PUBLIC_URL` | Endereço público usado nos links dos fornecedores, por exemplo `https://cotafacil.seudominio.com.br` |
| `COOKIE_SECURE` | `true` quando o sistema estiver em https (também faz o navegador recusar o endereço sem https por 1 ano) |
| `BACKUP_DIR`, `BACKUP_KEEP` | Pasta das cópias de segurança e quantas guardar (padrão: `backups` ao lado do banco, 7 cópias; 0 desliga) |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET`, `BACKUP_S3_PREFIX` | Cópia fora do servidor (vazio: desligada; veja Cópia fora do servidor) |
| `BACKUP_PASSWORD` | Senha que cifra as cópias enviadas, com 16 letras ou mais |
| `TRUST_PROXY` | `true` quando houver Nginx, Caddy ou Traefik na frente |
| `ALLOW_SIGNUP` | `false` para fechar o cadastro de novas contas |
| `PLANS_ENABLED` | `false` desliga os limites dos planos |
| `FREE_QUOTES_PER_MONTH`, `FREE_USERS` | Limites do Grátis (padrão 5 cotações por mês e 1 acesso) |
| `PRO_PRICE`, `PRO_DAYS`, `PRO_USERS` | Preço do Pro, quantos dias cada pagamento libera e quantos acessos (padrão R$ 39,90, 30 dias, 5 acessos) |
| `FREE_STORES`, `PRO_STORES` | Quantas lojas cada plano permite (padrão 1 no Grátis e 3 no Pro) |
| `BILLING_PROVIDER` | `efi` para cobrar por Pix na Efí; `nenhum` (padrão) deixa o botão de assinar avisando que não está ligado |
| `ADMIN_EMAILS` | Quem entra na área de administração (vazio: o primeiro dono de conta) |
| `ADMIN_2FA_REQUIRED` | `false` deixa quem administra entrar sem a verificação em duas etapas (padrão: obrigatória) |
| `CONFIG_SECRET` | Chave para cifrar as credenciais salvas pela tela (vazio: arquivo `.chave-config` ao lado do banco) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Envio de e-mail (código para entrar, confirmação e nova senha). Vazio: sem e-mail |

Planos, cobrança e e-mail também se configuram pela área de administração, e o que for salvo lá vale mais que o `.env`.

Para dar ou tirar o Pro de uma loja na mão (cortesia, teste, acerto), sem pagamento, use **Admin > Lojas**
ou a linha de comando:

```bash
npm run plano -- email@loja.com pro 30   # 30 dias de Pro, somados ao que já tiver
npm run plano -- email@loja.com gratis   # volta para o Grátis
npm run plano -- email@loja.com          # mostra o plano atual
```

No Docker: `docker compose run --rm app node src/plano.js email@loja.com pro 30`.

## Cobrança por Pix na Efí

O sistema usa a API Pix da Efí: cria uma cobrança imediata (`PUT /v2/cob/:txid`), mostra o QR Code
(`GET /v2/loc/:id/qrcode`) e recebe o aviso de pagamento pelo webhook. O aviso só diz qual cobrança olhar:
o sistema confirma consultando a própria Efí (`GET /v2/cob/:txid`) antes de liberar o plano, então um aviso
falso não ativa nada. A tela do Pix mostra quanto tempo falta e confere sozinha a cada 5 segundos (no máximo
uma consulta à Efí a cada 10 segundos por cobrança); quando o pagamento chega, ela muda para "Pagamento
recebido". O servidor também confere todas as cobranças pendentes a cada 2 minutos, caso um aviso se perca.
Documentação da Efí: https://dev.efipay.com.br/docs/api-pix

O jeito mais simples é pela tela: **Admin > Configurações > Cobrança por Pix (Efí)**. Preencha os dados
dos passos 1 a 3 abaixo, escolha o arquivo `.p12` no próprio navegador, salve e clique em
**Testar na Efí e cadastrar o aviso**. Não precisa copiar nada para o servidor nem mexer no `.env`.
Os passos abaixo, com `.env`, continuam valendo para quem preferir.

O que fazer na sua conta Efí (comece pela **homologação**, que não mexe com dinheiro):

1. Em **API > Aplicações**, crie uma aplicação com a **API Pix** ligada e marque os escopos
   `cob.write`, `cob.read`, `payloadlocation.read`, `webhook.write` e `webhook.read`.
   Anote o Client_Id e o Client_Secret do ambiente de homologação.
2. Em **API > Meus Certificados**, gere o certificado de homologação e baixe o `.p12`
   (a Efí só deixa baixar uma vez). Coloque em `./certificados/` no servidor, com permissão de leitura
   (`chmod 644`), e aponte `EFI_CERT_PATH` para ele (`/app/certificados/arquivo.p12` no Docker).
3. Tenha uma chave Pix cadastrada na conta e coloque em `EFI_PIX_KEY`.
4. No `.env`: `BILLING_PROVIDER=efi`, `EFI_SANDBOX=true`, `EFI_CLIENT_ID`, `EFI_CLIENT_SECRET`,
   `EFI_CERT_PATH`, `EFI_PIX_KEY` e `EFI_WEBHOOK_HMAC` (gere com o comando que está no `.env.example`).
5. Com o sistema no ar em https e `PUBLIC_URL` preenchido, cadastre o aviso de pagamento uma vez:
   `npm run efi:webhook` (no Docker: `docker compose run --rm app node src/efi-webhook.js`).
   Ele registra `PUBLIC_URL/cobranca/efi?hmac=...&ignorar=` sem exigir mTLS no seu servidor; a proteção
   é a senha `EFI_WEBHOOK_HMAC` na URL. Para restringir também por IP, use `EFI_WEBHOOK_IPS=34.193.116.226`
   com `TRUST_PROXY=true`.
6. Para testar na homologação, use `PRO_PRICE=1,00`: lá, cobranças de até R$ 10,00 são confirmadas
   sozinhas e o aviso chega em seguida. Acima disso, ficam pendentes.
7. Para valer de verdade: crie a aplicação e o certificado de **produção**, troque as credenciais e o
   certificado no `.env`, ponha `EFI_SANDBOX=false`, volte o `PRO_PRICE` e rode `npm run efi:webhook` de novo.

Client_Secret, certificado e `EFI_WEBHOOK_HMAC` são segredos: ficam só no `.env` e na pasta
`certificados/` do servidor, que estão fora do Git (ou cifrados no banco, quando salvos pela tela).

Certificados `.p12` em formato antigo só abrem no Node com `--openssl-legacy-provider`. A imagem Docker já
liga essa opção (`NODE_OPTIONS`); fora do Docker, rode com `NODE_OPTIONS=--openssl-legacy-provider` se a tela
avisar que o certificado usa um formato antigo.

## O que falta para colocar no ar

1. Um servidor (pode ser o mesmo VPS) com Docker, ou Node.js 22+.
2. Um domínio ou subdomínio apontando para o servidor.
3. Um proxy reverso com https na frente (Caddy faz o certificado sozinho; Nginx com Certbot também serve).
4. No `.env`: `PUBLIC_URL` com o domínio, `COOKIE_SECURE=true` e `TRUST_PROXY=true`.
5. Ligar a cópia fora do servidor e publicar a política de privacidade em Admin > Privacidade.
6. Para cobrar o Pro: os passos da Efí acima.
7. Para confirmar e-mail e mandar o link de nova senha: um e-mail com acesso SMTP (veja Envio de e-mail).

Exemplo de Caddyfile:

```
cotafacil.seudominio.com.br {
  reverse_proxy 127.0.0.1:3000
}
```

## Organização do código

```
src/
  core/         regras de negócio sem banco nem tela (dinheiro, comparação, WhatsApp, histórico, planos,
                segredos, datas, lista colada, planilha, economia, categorias, papéis, recorrência,
                avaliação, relatórios, leitura da NF-e, frete e divisão, condição de pagamento,
                reposição, código do aplicativo autenticador, falta na entrega, sugestão de fornecedores,
                orçamento, busca, preço de venda e margem, nota x pedido, aparelhos conectados, dias úteis e
                feriados, curva ABC, inflação da loja, mudanças de preço, contas fixas, validades,
                dias de pedido, planilha de produtos, desempenho dos fornecedores, bonificação, extrato do
                banco, indicadores de compras, retorno para os fornecedores, regras de compra, fluxo de caixa,
                preço combinado, concorrência, validade mínima e documentos do fornecedor)
  billing/      assinatura: serviço de pagamentos e a integração com o Pix da Efí
  mail/         envio de e-mail por SMTP e os textos dos e-mails
  views/        páginas HTML
  app.js        monta o sistema: proteções, sessão, o que as telas usam em comum e a ordem das rotas
  rotas/        as telas principais, uma parte por arquivo: conta, cotações, recorrências, pedidos, consultas
                (fornecedores, histórico, produtos e relatórios), lojas, notas, planos, equipe, administração
                e a resposta do fornecedor
  db.js         banco e migrações
  auth.js       senha, sessão e limite de tentativas de login
  plataforma.js  cabeçalhos de segurança, compactação, CSS e JavaScript guardados no navegador e tela de erro
  manutencao.js  cópia de segurança diária e limpeza de logins e códigos vencidos
  backup.js     script para fazer uma cópia de segurança na hora
  copia-fora.js  manda a cópia cifrada para fora do servidor (S3)
  restauracao.js, restaurar.js  volta uma cópia, com as conferências, e o script
  lembretes.js  lembretes do dia
  juntar.js, cadastros.js  junta produtos ou fornecedores repetidos, e as telas
  privacidade.js  política, termos e exclusão da conta
  acesso.js     entrar com código mandado por e-mail
  repo.js       leitura de uma cotação
  history.js    grava e lê o histórico de preços
  products.js   lista de produtos de cada loja
  orders.js     situação e conferência dos pedidos
  stores.js     lojas (filiais) da conta
  activity.js   registro de atividade
  nfe-import.js conferência e gravação da NF-e importada
  extras.js     reposição, aprovações, contas a pagar, portal do fornecedor, código de barras,
                app no celular, resumo semanal e verificação em duas etapas
  gestao.js     ficha do fornecedor, sugestão de fornecedores, agenda de entregas, orçamento,
                conversa da equipe, busca e exportar os dados
  loja.js       preço-alvo e preços de venda, etiquetas, lista de faltas, ofertas extras do fornecedor,
                nota fiscal x pedido, aparelhos conectados, problemas na entrega e aviso de contas
  compras.js    observação no item, modelos de lista, saldo por fornecedor, vencimento em dia útil,
                perdas, contagem de estoque, inflação, curva ABC, pedidos sem nota e mudanças de preço
  operacao.js   cotações arquivadas, contas fixas, pagamentos do mês, validades, limite de crédito, grupos
                de fornecedores, agenda de pedidos, cotar o que faltou, desempenho e importar produtos
  rotina.js     código do boleto, chave Pix do fornecedor, prazo de pagamento na comparação, feriados da loja,
                resposta anotada, folha para imprimir, produto fora de linha, data para receber e a tela Hoje
  negocio.js    bonificação, fornecedor preferido, retorno para quem não ganhou, pedido direto, duplicatas e custo
                com impostos da NF-e, créditos com fornecedores, extrato do banco, indicadores e vasilhames
  controle.js   regras de compra, compras acima do menor preço, preço combinado, validade mínima no recebimento,
                preço da concorrência, vendas do dia, fluxo de caixa, compras sobre vendas e documentos do fornecedor
  planejamento.js  encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com fornecedor,
                tempo de resposta, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar
                antes e compras por pessoa
  varejo.js     ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, fornecedor x fornecedor,
                produtos sem cotar, previsão de gasto, contatos do fornecedor, marcas não aceitas, juros e
                multas pagos e tarefas da equipe
  balcao.js     cheques emitidos, comodato de equipamentos, datas comerciais, fichas técnicas, embalagem e medida,
                cobertura do estoque, estoque mínimo sugerido, tabela de preços para clientes e margem por categoria
  almoxarifado.js  despesas do caixa, rebaixa por vencimento, endereço dos produtos, cestas e kits, contas repetidas,
                fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato para o fornecedor e fornecedores parados
  central.js    conciliação das maquininhas, fotos e comprovantes, avisos no celular, catálogo para clientes, lote e
                recall, reciclagem, cheques recebidos, resultado do mês, conexão com o sistema da loja (API) e menu sob medida
  gerencia.js   convênios com empresas, cartão de crédito da loja, contratos, obras e reformas, treinamentos, faltas
                e atrasos, mural de avisos, pesquisa de satisfação, recibos e agenda de impostos e obrigações
  pessoal.js    achados e perdidos, sorteios e promoções, reuniões, vagas e candidatos, caixa de ideias, procedimentos,
                vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e reembolsos à equipe
  holidays.js   feriados cadastrados pela loja
  digest.js     dados e texto do resumo semanal
  config.js     planos e cobrança a partir das variáveis de ambiente
  settings.js   planos, cobrança e e-mail salvos na área de administração (valem mais que o .env)
  plano.js      script para mudar o plano de uma loja na mão
  efi-webhook.js  script para cadastrar o aviso de pagamento na Efí
  seed.js       conta de exemplo
  server.js     início do servidor
public/         CSS, JavaScript da tela e ícones
scripts/        gera os ícones PNG do app no celular
test/           testes
```

Valores em dinheiro são guardados em centavos para não haver erro de arredondamento.
