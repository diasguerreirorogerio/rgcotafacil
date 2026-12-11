# Cota Fácil

O lojista monta a lista de compras, manda um link para cada fornecedor e compara os preços numa tabela.
O fornecedor responde pelo celular, sem criar conta. No fim, o sistema monta o pedido de cada fornecedor
pronto para mandar no WhatsApp ou imprimir.

## O que tem nesta primeira versão

- **Conta do lojista:** cadastro e login com e-mail e senha.
- **Lista de compras:** produto, quantidade e unidade. Dá para editar e remover itens.
- **Fornecedores:** cada fornecedor chamado ganha um link único. O botão "Enviar pelo WhatsApp" abre o
  WhatsApp com o convite pronto, e o lojista confere antes de mandar. Os fornecedores ficam salvos para as próximas cotações.
- **Resposta do fornecedor:** pelo link, sem cadastro, ele informa o preço de cada item, o prazo de entrega,
  a condição de pagamento e uma observação. Pode atualizar enquanto a cotação estiver aberta.
- **Comparação:** tabela com o menor preço de cada item marcado, total por fornecedor e a sugestão de
  dividir ou não o pedido (dividir só é sugerido quando economiza pelo menos R$ 20,00). O lojista pode
  tocar em outro preço para comprar aquele item de outro fornecedor.
- **Pedidos:** um pedido por fornecedor, com texto para copiar, link para abrir no WhatsApp e versão para imprimir (ou salvar em PDF pelo navegador).
- **Encerrar cotação:** depois de encerrada, os links dos fornecedores não aceitam mais respostas.

Ficam para depois: histórico de preços com alerta de aumento e cobrança por assinatura.

Nada é enviado pelo sistema. O WhatsApp abre com o texto pronto e quem manda é o lojista.

## Tecnologia escolhida e por quê

- **Node.js 22 + Express:** muito usado, fácil de achar ajuda e roda em qualquer VPS.
- **SQLite (better-sqlite3):** o banco é um arquivo só. Não precisa instalar nem manter um servidor de banco,
  e o backup é copiar um arquivo. Aguenta com folga o volume de um sistema de cotação de pequenos comércios.
  Se um dia precisar de mais, dá para migrar para PostgreSQL.
- **Páginas montadas no servidor:** sem etapa de build e sem framework de front-end. Funciona em celular
  simples e até sem JavaScript (o JavaScript só ajuda a copiar texto, imprimir e somar o total ao vivo).
- **Senhas com scrypt e sessões guardadas no banco**, usando só o que já vem no Node.
- **Testes com o executor que já vem no Node** (`node --test`), sem dependências extras.

Só duas dependências: `express` e `better-sqlite3`.

## Rodar no seu computador

Precisa do Node.js 20 ou mais novo.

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
docker compose up -d --build
docker compose run --rm app node src/seed.js   # opcional: conta de exemplo
```

O banco fica no volume `cotafacil-dados`.

## Configuração

Todas as opções estão em `.env.example`. As principais:

| Variável | Para quê |
| --- | --- |
| `PUBLIC_URL` | Endereço público usado nos links dos fornecedores, por exemplo `https://cotafacil.seudominio.com.br` |
| `COOKIE_SECURE` | `true` quando o sistema estiver em https |
| `TRUST_PROXY` | `true` quando houver Nginx, Caddy ou Traefik na frente |
| `ALLOW_SIGNUP` | `false` para fechar o cadastro de novas contas |

## O que falta para colocar no ar

1. Um servidor (pode ser o mesmo VPS) com Docker, ou Node.js 20+.
2. Um domínio ou subdomínio apontando para o servidor.
3. Um proxy reverso com https na frente (Caddy faz o certificado sozinho; Nginx com Certbot também serve).
4. No `.env`: `PUBLIC_URL` com o domínio, `COOKIE_SECURE=true` e `TRUST_PROXY=true`.
5. Backup do arquivo do banco (por exemplo, uma cópia diária do volume `cotafacil-dados`).

Exemplo de Caddyfile:

```
cotafacil.seudominio.com.br {
  reverse_proxy 127.0.0.1:3000
}
```

## Organização do código

```
src/
  core/         regras de negócio sem banco nem tela (dinheiro, comparação, WhatsApp)
  views/        páginas HTML
  app.js        rotas
  db.js         banco e migrações
  auth.js       senha, sessão e limite de tentativas de login
  repo.js       leitura de uma cotação
  seed.js       conta de exemplo
  server.js     início do servidor
public/         CSS e JavaScript da tela
test/           testes
```

Valores em dinheiro são guardados em centavos para não haver erro de arredondamento.
