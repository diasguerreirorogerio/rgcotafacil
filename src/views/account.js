'use strict';

// Telas de e-mail e senha: confirmar e-mail, esqueci minha senha e nova senha.

const { html } = require('./html');

function confirmEmailPage({ email, sent, error, newEmail }) {
  return html`<div class="auth card"><h1>Confirme seu e-mail</h1>
    <p>Mandamos um link para <b>${email}</b>. Abra o e-mail e toque no link para começar a usar o Cota Fácil.</p>
    <p class="mute">Não chegou? Confira a caixa de spam ou de promoções.</p>
    ${sent ? html`<p class="flash" role="status">${sent}</p>` : ''}
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    <form method="post" action="/confirmar-email/reenviar"><button class="pri" type="submit">Mandar o link de novo</button></form>
    <details><summary>Digitei o e-mail errado</summary>
      <form method="post" action="/confirmar-email/trocar" class="stackform">
        <label>E-mail certo<input name="email" type="email" required maxlength="120" value="${newEmail || ''}" autocomplete="email"></label>
        <button class="ghost" type="submit">Trocar e mandar o link</button>
      </form></details>
    <form method="post" action="/sair" class="acts end"><button class="sm ghost" type="submit">Sair</button></form>
  </div>`;
}

function confirmDonePage({ ok, loggedIn }) {
  if (ok) {
    return html`<div class="auth card"><h1>E-mail confirmado</h1><p>Pronto. Sua conta está liberada.</p>
      <a class="btn pri" href="${loggedIn ? '/cotacoes' : '/entrar'}">${loggedIn ? 'Ir para as cotações' : 'Entrar'}</a></div>`;
  }
  return html`<div class="auth card"><h1>Este link não vale mais</h1>
    <p class="mute">O link venceu, já foi usado ou o e-mail da conta mudou depois que ele foi mandado.</p>
    <a class="btn" href="${loggedIn ? '/confirmar-email' : '/entrar'}">${loggedIn ? 'Pedir um link novo' : 'Entrar e pedir um link novo'}</a></div>`;
}

function forgotPage({ mailOn, sent, error, email }) {
  if (!mailOn) {
    return html`<div class="auth card"><h1>Esqueci minha senha</h1>
      <p>A recuperação de senha por e-mail ainda não está ligada neste servidor.</p>
      <p class="mute">Peça ajuda a quem administra o Cota Fácil: ele consegue mandar para você um link para criar uma senha nova.</p>
      <p class="hint"><a href="/entrar">Voltar para entrar</a></p></div>`;
  }
  if (sent) {
    return html`<div class="auth card"><h1>Confira seu e-mail</h1>
      <p>Se existir uma conta com <b>${sent}</b>, mandamos um link para criar uma senha nova. O link vale 1 hora.</p>
      <p class="mute">Não chegou em alguns minutos? Confira a caixa de spam ou peça de novo.</p>
      <p class="hint"><a href="/esqueci-senha">Pedir de novo</a> · <a href="/entrar">Voltar para entrar</a></p></div>`;
  }
  return html`<div class="auth card"><h1>Esqueci minha senha</h1>
    <p class="mute">Digite o e-mail da sua conta. Mandamos um link para você criar uma senha nova.</p>
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    <form method="post" action="/esqueci-senha" class="stackform">
      <label>E-mail<input name="email" type="email" required maxlength="120" value="${email || ''}" autocomplete="email"></label>
      <button class="pri" type="submit">Mandar o link</button>
    </form>
    <p class="hint"><a href="/entrar">Voltar para entrar</a></p></div>`;
}

function resetPage({ valid, email, error }) {
  if (!valid) {
    return html`<div class="auth card"><h1>Este link não vale mais</h1>
      <p class="mute">O link de nova senha venceu ou já foi usado.</p>
      <a class="btn" href="/esqueci-senha">Pedir outro link</a></div>`;
  }
  return html`<div class="auth card"><h1>Crie uma senha nova</h1>
    <p class="mute">Conta: ${email}. Ao salvar, você sai dos outros aparelhos onde estava logado.</p>
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    <form method="post" class="stackform">
      <label>Senha nova<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <label>Repita a senha nova<input name="password2" type="password" required minlength="8" autocomplete="new-password"></label>
      <p class="hint">Pelo menos 8 caracteres.</p>
      <button class="pri" type="submit">Salvar senha e entrar</button>
    </form></div>`;
}

module.exports = { confirmEmailPage, confirmDonePage, forgotPage, resetPage };
