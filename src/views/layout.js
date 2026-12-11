'use strict';

const { html } = require('./html');

function page({ title, user, body, flash, bare = false }) {
  return html`<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title ? `${title} · ` : ''}Cota Fácil</title>
<link rel="stylesheet" href="/static/style.css">
<script src="/static/app.js" defer></script>
</head>
<body>
<header class="band site"><div class="wrap">
  <a class="logo" href="${user ? '/cotacoes' : '/'}"><i></i>Cota Fácil</a>
  ${!bare && user ? html`<nav class="menu" aria-label="Menu">
    <a href="/cotacoes">Cotações</a>
    <a href="/produtos">Produtos</a>
    <a href="/fornecedores">Fornecedores</a>
    <a href="/historico">Histórico</a>
    <a href="/economia">Economia</a>
    <a href="/conta">Conta</a>
    ${user.isAdmin ? html`<a href="/admin">Admin</a>` : ''}
    <form method="post" action="/sair"><button class="sm ghost" type="submit">Sair</button></form>
  </nav>` : ''}
</div></header>
<main class="band"><div class="wrap">
${flash ? html`<p class="flash" role="status">${flash}</p>` : ''}
${body}
</div></main>
<footer class="band"><div class="wrap">Cota Fácil</div></footer>
</body>
</html>`;
}

module.exports = { page };
