'use strict';

const { html } = require('./html');
const { plural, errorBox } = require('./helpers');
const { legalBlocks } = require('../core/legal');

function legalPage({ title, text, draft }) {
  const out = [];
  let list = [];
  const flush = () => { if (list.length) { out.push(html`<ul>${list}</ul>`); list = []; } };
  for (const b of legalBlocks(text)) {
    if (b.type === 'li') { list.push(html`<li>${b.text}</li>`); continue; }
    flush();
    out.push(b.type === 'h' ? html`<h2>${b.text}</h2>` : html`<p>${b.text}</p>`);
  }
  flush();
  return html`${draft ? html`<p class="flash">Rascunho: só você, que administra, vê esta página. <a href="/admin/privacidade">Revisar e publicar</a></p>` : ''}
  <article class="card legal"><h1>${title}</h1>${out}</article>`;
}

function legalAdmin({ values: l, published, saved, error = null, publish = published }) {
  return html`<div class="top"><div><a class="lab" href="/admin">← Administração</a><h1>Privacidade e termos</h1>
    <p class="mute">Preencha quem é o responsável, revise os textos e publique. Os textos são um modelo: peça a revisão de um advogado antes de publicar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/privacidade">Ver a política</a><a class="btn sm ghost" href="/termos">Ver os termos</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}${error ? errorBox(error) : ''}
  <form method="post" action="/admin/privacidade" class="stackform" data-guard>
    <div class="card"><h2>Responsável ${published ? html`<span class="badge ok">Publicado</span>` : html`<span class="badge">Não publicado</span>`}</h2>
      <div class="two"><label>Empresa ou pessoa responsável<input name="company" maxlength="120" value="${l.company || ''}"></label>
        <label>CNPJ ou CPF<input name="doc" maxlength="40" value="${l.doc || ''}" placeholder="CNPJ 00.000.000/0001-00"></label></div>
      <label>Endereço (opcional)<input name="address" maxlength="200" value="${l.address || ''}"></label>
      <div class="two"><label>E-mail de contato<input name="email" type="email" maxlength="120" value="${l.email || ''}"></label>
        <label>Em quantos dias as cópias de segurança antigas são apagadas<input name="keepDays" inputmode="numeric" required value="${l.keepDays || 30}"></label></div>
      <p class="hint">Conte também as cópias guardadas fora do servidor.</p></div>
    <div class="card"><h2>Textos</h2>
      <p class="hint">Uma linha que começa com # vira título; com -, item de lista. Estes campos são trocados pelos dados acima: {empresa}, {documento}, {endereco}, {email}, {copias} e {data}. Para voltar ao modelo, apague o texto todo e salve.</p>
      <label>Política de privacidade<textarea name="privacy" rows="18" maxlength="40000">${l.privacy}</textarea></label>
      <label>Termos de uso<textarea name="terms" rows="18" maxlength="40000">${l.terms}</textarea></label></div>
    <div class="card"><label class="check"><input type="checkbox" name="publicar"${publish ? html` checked` : ''}> Revisei os textos. Mostrar as páginas para todos.</label>
      <div class="acts"><button class="pri" type="submit">Salvar</button></div></div>
  </form>`;
}

function deletePage({ user, days, on, team, admin, error = null }) {
  const head = html`<div class="top"><div><a class="lab" href="/conta/dados">← Meus dados</a><h1>Excluir a conta</h1></div></div>${error ? errorBox(error) : ''}`;
  if (on) {
    return html`${head}<div class="card"><h2>A conta será excluída em ${on}</h2>
      <p>Até lá tudo continua funcionando, e você pode desistir.</p>
      <div class="acts"><form method="post" action="/conta/excluir/desistir"><button class="pri" type="submit">Desistir e manter a conta</button></form>
        <a class="btn ghost" href="/conta/exportar">Baixar todos os dados</a></div></div>`;
  }
  if (admin) {
    return html`${head}<div class="card"><p>Esta conta administra o Cota Fácil neste servidor e não pode ser excluída por aqui. Antes, passe a administração para outro e-mail em ADMIN_EMAILS, no servidor.</p></div>`;
  }
  return html`${head}<div class="card"><h2>O que acontece</h2>
    <ul><li>Você tem <b>${days} dias</b> para desistir. Nesse prazo, tudo continua funcionando.</li>
      <li>Depois, somem para sempre as cotações, os fornecedores, os produtos, as contas, as fotos e todo o resto da loja ${user.shop_name}.</li>
      ${team ? html`<li>${plural(team, 'pessoa da equipe perde', 'pessoas da equipe perdem')} o acesso junto.</li>` : ''}
      <li>Os dias que faltam de um plano pago não são devolvidos automaticamente.</li>
      <li>As cópias de segurança já feitas são apagadas com o tempo, conforme novas são criadas.</li></ul>
    <p><a class="btn ghost" href="/conta/exportar">Baixar todos os dados antes</a></p>
    <form method="post" action="/conta/excluir" class="stackform" data-confirm="Pedir a exclusão da conta ${user.shop_name}?">
      <label>Para confirmar, escreva o nome da loja: ${user.shop_name}<input name="shop" required maxlength="80" autocomplete="off"></label>
      <label>Sua senha<input name="current" type="password" required autocomplete="current-password"></label>
      <button class="ghost danger" type="submit">Excluir a conta em ${days} dias</button></form></div>`;
}

module.exports = { legalPage, legalAdmin, deletePage };
