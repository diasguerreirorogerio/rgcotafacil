'use strict';

// Modelo da política de privacidade e dos termos de uso. É um ponto de partida: quem administra revisa e publica.
// "# " começa um título e "- " um item de lista. Os campos entre chaves são trocados pelos dados de quem administra.

const PRIVACY = `Última atualização: {data}

Esta política explica quais dados pessoais o Cota Fácil usa, para quê e quais são os seus direitos, conforme a Lei Geral de Proteção de Dados (LGPD, Lei 13.709/2018).

# Quem é o responsável
{empresa}, {documento}{endereco}. Para qualquer assunto de privacidade, escreva para {email}.

Nos dados que cada loja cadastra sobre os próprios fornecedores, clientes e equipe, quem decide o que cadastrar é a loja, e o Cota Fácil só guarda e processa esses dados para ela. Pedidos sobre esses dados devem ser feitos primeiro à loja.

# Quais dados usamos
- Conta: nome, nome da loja, e-mail e senha (guardamos só um código que não permite descobrir a senha).
- Acesso: data, endereço IP e tipo de aparelho usado para entrar, para proteger a conta.
- Uso da loja: cotações, produtos, fornecedores, pedidos, contas e os outros registros feitos pela loja e pela equipe.
- Fornecedores que recebem um link: nome, WhatsApp, preços e condições informados, e quando o link foi aberto.
- Pagamento da assinatura: valor, data e identificação do Pix. Não recebemos dados de cartão.

# Para que usamos
- Prestar o serviço contratado pela loja.
- Proteger as contas e evitar fraudes.
- Mandar avisos do sistema, como códigos de entrada e confirmações.
- Cumprir obrigações legais.

# Com quem compartilhamos
Não vendemos dados. Eles passam por empresas que ajudam a manter o serviço: a hospedagem do sistema e das cópias de segurança, o serviço de envio de e-mail e a instituição que processa o Pix. Os convites pelo WhatsApp são abertos e enviados pela própria loja.

# Cookies
Usamos só o cookie necessário para manter você conectado. Não há cookies de propaganda. O rascunho de uma resposta de fornecedor fica guardado apenas no aparelho dele.

# Por quanto tempo guardamos
Enquanto a conta existir. O dono pode excluir a conta em Conta, Meus dados: há um prazo de 15 dias para desistir e, depois dele, os dados são apagados. As cópias de segurança que já existiam são apagadas em até {copias} dias. Podemos manter o que a lei obrigar, pelo prazo que ela exigir.

# Seus direitos
Você pode pedir confirmação, acesso, correção, cópia ou exclusão dos seus dados e tirar dúvidas pelo e-mail {email}. O dono da conta também pode baixar todos os dados da loja em Conta. Se não ficar satisfeito, pode procurar a Autoridade Nacional de Proteção de Dados (ANPD).

# Mudanças
Se esta política mudar, a nova versão aparece nesta página com a data atualizada.`;

const TERMS = `Última atualização: {data}

Estes termos valem para quem usa o Cota Fácil, oferecido por {empresa}, {documento}.

# O serviço
O Cota Fácil ajuda lojas a pedir cotações, comparar preços e organizar as compras. A compra é feita entre a loja e o fornecedor: não vendemos produtos, não participamos da negociação e não garantimos preços, prazos ou entregas.

# Sua conta
- Os dados do cadastro precisam ser verdadeiros.
- Guarde sua senha e não a compartilhe. Cada pessoa da equipe deve ter o próprio acesso.
- O dono da conta responde pelo que a equipe faz no sistema.

# Uso correto
Não é permitido usar o sistema para fraudes, para mandar mensagens a quem não as espera, para tentar entrar em contas de outras pessoas ou para atrapalhar o funcionamento do serviço. A loja só deve cadastrar dados de fornecedores, clientes e funcionários que tenha o direito de usar.

# Planos e pagamento
Os limites e os preços de cada plano aparecem na tela Planos. O plano pago vale pelos dias mostrados antes do pagamento e não é cobrado sozinho de novo.

# Cálculos e relatórios
Os cálculos de impostos, pagamentos, estoque e resultado são uma ajuda para a gestão. Eles não substituem o contador nem outros profissionais.

# Disponibilidade
Cuidamos para o sistema ficar no ar e fazemos cópias de segurança, mas podem acontecer paradas para manutenção ou por falhas. Recomendamos baixar os dados da loja de tempos em tempos, em Conta.

# Fim do uso
O dono pode excluir a conta quando quiser, em Conta, Meus dados. Podemos suspender contas que descumprirem estes termos, avisando pelo e-mail cadastrado sempre que possível.

# Contato
Dúvidas sobre estes termos: {email}.`;

/** Troca os campos do modelo pelos dados salvos. */
function fillLegal(text, { company = '', doc = '', address = '', email = '', keepDays = 30, date = '' }) {
  const values = { empresa: company, documento: doc, endereco: address ? `, ${address}` : '', email, copias: String(keepDays), data: date };
  return String(text).replace(/\{(empresa|documento|endereco|email|copias|data)\}/g, (_, k) => values[k]);
}

/** Texto em blocos para a tela: [{ type: 'h' | 'p' | 'li', text }]. */
function legalBlocks(text) {
  return String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => (l.startsWith('# ') ? { type: 'h', text: l.slice(2) }
    : l.startsWith('- ') ? { type: 'li', text: l.slice(2) } : { type: 'p', text: l }));
}

module.exports = { PRIVACY, TERMS, fillLegal, legalBlocks };
