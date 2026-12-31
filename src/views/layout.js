'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { html, raw } = require('./html');

// Muda a cada versão do CSS/JS, para o navegador não usar o arquivo antigo guardado.
const ASSET_V = (() => {
  try {
    const dir = path.join(__dirname, '..', '..', 'public');
    const h = crypto.createHash('sha1');
    for (const f of ['style.css', 'app.js']) h.update(fs.readFileSync(path.join(dir, f)));
    return h.digest('hex').slice(0, 8);
  } catch { return '1'; }
})();

// Ícones simples em traço, na cor do texto ao redor.
const ICONS = {
  hoje: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  cotacoes: '<path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1Z"/><path d="M8 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2"/><path d="M9 11h6M9 15h4"/>',
  produtos: '<path d="M4 8l8-4 8 4-8 4-8-4Z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>',
  fornecedores: '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/>',
  historico: '<path d="M4 19h16"/><path d="M6 15l4-4 3 3 5-6"/>',
  economia: '<circle cx="12" cy="12" r="8"/><path d="M14.5 9.5c-.4-.9-1.4-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1.2 0-2.2-.6-2.6-1.6M12 6.5V8m0 8v1.5"/>',
  relatorios: '<path d="M5 20V10M10 20V4M15 20v-7M20 20v-11"/>',
  contas: '<rect x="4" y="5" width="16" height="15" rx="1.5"/><path d="M4 9h16M8 3v4M16 3v4M8 13h3M8 16h6"/>',
  conta: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5"/>',
  busca: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  admin: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3Z"/><path d="M9 12l2 2 4-4"/>',
};
const icon = (name) => raw(`<svg class="ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`);

const NAV = [
  ['hoje', '/hoje', 'Hoje', ['/hoje']],
  ['cotacoes', '/cotacoes', 'Cotações', ['/cotacoes', '/recorrencias', '/reposicao', '/aprovacoes', '/entregas', '/faltas', '/ocorrencias', '/modelos', '/lembretes']],
  ['produtos', '/produtos', 'Produtos', ['/produtos', '/precos-venda', '/etiquetas', '/perdas', '/contagem', '/repetidos/produtos']],
  ['fornecedores', '/fornecedores', 'Fornecedores', ['/fornecedores', '/repetidos/fornecedores', '/importar-fornecedores']],
  ['historico', '/historico', 'Histórico', ['/historico', '/notas', '/pedidos-sem-nota']],
  ['economia', '/economia', 'Economia', ['/economia']],
  ['relatorios', '/relatorios', 'Relatórios', ['/relatorios', '/orcamento', '/inflacao', '/curva-abc']],
  ['contas', '/contas', 'A pagar', ['/contas']],
  ['conta', '/conta', 'Conta', ['/conta', '/planos', '/equipe', '/lojas', '/atividade', '/ajuda']],
];

function activeKey(current, isAdmin) {
  const p = String(current || '').split('?')[0];
  if (isAdmin && p.startsWith('/admin')) return 'admin';
  const hit = NAV.find(([, , , prefixes]) => prefixes.some((x) => p === x || p.startsWith(x.endsWith('/') ? x : `${x}/`)));
  return hit ? hit[0] : '';
}

function page({ title, user, body, flash, bare = false, path: current = '', legal = false, deleteOn = null, letter = 'normal', notice = null }) {
  const on = activeKey(current, user && user.isAdmin);
  const unseen = user && user.unseen ? user.unseen : 0;
  // Contas atrasadas ou que vencem hoje, nas lojas que a pessoa vê.
  const bills = user && user.bills ? user.bills : 0;
  const link = (key, href, label) => html`<a href="${href}"${on === key ? html` aria-current="page"` : ''}>${icon(key)}<span>${label}</span>${key === 'cotacoes' && unseen
    ? html`<em class="dot" aria-label="${unseen === 1 ? '1 resposta nova' : `${unseen} respostas novas`}">${unseen > 99 ? '99+' : unseen}</em>` : ''}${key === 'contas' && bills
    ? html`<em class="dot warn" aria-label="${bills === 1 ? '1 conta atrasada ou para hoje' : `${bills} contas atrasadas ou para hoje`}">${bills > 99 ? '99+' : bills}</em>` : ''}</a>`;
  const showNav = !bare && user;
  const stores = showNav && user.stores && user.stores.length > 1 ? user.stores : null;
  const readOnly = showNav && user.perms && user.perms.readOnly;
  return html`<!DOCTYPE html>
<html lang="pt-BR"${letter === 'normal' ? '' : html` class="letra-${letter}"`}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title ? `${title} · ` : ''}Cota Fácil</title>
<meta name="theme-color" content="#1f6feb" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f141b" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/svg+xml" href="/static/icon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/icon-192.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Cota Fácil">
<link rel="stylesheet" href="/static/style.css?v=${ASSET_V}">
<script src="/static/app.js?v=${ASSET_V}" defer></script>
</head>
<body${readOnly ? html` class="ro"` : ''}>
<a class="skip" href="#conteudo">Pular para o conteúdo</a>
<header class="site">
  <div class="bar wrap">
    <a class="logo" href="${user ? '/cotacoes' : '/'}" aria-label="Cota Fácil, página inicial">RG<span>Cota Fácil</span></a>
    ${user ? html`<div class="toolbar">
      ${stores ? html`<form method="post" action="/loja" class="storepick"><label class="sr" for="loja-atual">Loja</label>
        <select id="loja-atual" name="store_id" data-autosubmit>${stores.map((st) => html`<option value="${st.id}"${user.store && user.store.id === st.id ? html` selected` : ''}>${st.name}</option>`)}</select>
        <button class="sm ghost keep" type="submit">Trocar</button></form>`
        : html`<span class="whoami">${user.shop_name || user.name || ''}</span>`}
      ${!bare && user.perms ? html`<form method="get" action="/busca" class="topsearch" role="search"><label class="sr" for="busca-geral">Buscar</label>
        <input id="busca-geral" name="q" maxlength="80" placeholder="Buscar" enterkeyhint="search"></form>
        <a class="btn sm ghost searchlink" href="/busca" aria-label="Buscar">${icon('busca')}</a>` : ''}
      ${user.isAdmin && !bare ? html`<a class="btn secondary sm admin-link${on === 'admin' ? ' on' : ''}" href="/admin">${icon('admin')}<span>Admin</span></a>` : ''}
      <form method="post" action="/sair"><button class="sm ghost keep" type="submit">Sair</button></form>
    </div>` : bare ? '' : html`<div class="toolbar"><a class="small" href="/entrar">Entrar</a></div>`}
  </div>
  ${showNav ? html`<nav class="mainnav wrap" aria-label="Menu">
    ${NAV.filter(([key]) => !(user.menu && user.menu.hidden.includes(key)) || on === key).map(([key, href, label]) => link(key, href, label))}
  </nav>` : ''}
  ${showNav && user.menu && user.menu.shortcuts.length ? html`<nav class="shortcuts wrap" aria-label="Atalhos">
    ${user.menu.shortcuts.map((sc) => html`<a href="${sc.href}"${String(current).split('?')[0] === sc.href ? html` aria-current="page"` : ''}>${sc.label}</a>`)}
    <a class="edit" href="/conta/menu" aria-label="Mudar os atalhos">Mudar</a></nav>` : ''}
</header>
<main class="wrap" id="conteudo" tabindex="-1">
${notice ? html`<p class="sysnote" role="status"><b>Aviso:</b> ${notice.text}</p>` : ''}
${deleteOn ? html`<p class="error" role="status">Esta conta será excluída em ${deleteOn}.${user.owner_id ? '' : html` <a href="/conta/excluir">Ver ou desistir</a>`}</p>` : ''}
${readOnly ? html`<p class="hint ro-note">Seu acesso é só de leitura.</p>` : ''}
${flash ? html`<p class="flash" role="status">${flash}</p>` : ''}
${body}
</main>
<footer class="wrap"><span class="logo sm">RG<span>Cota Fácil</span></span><span>Cotação de compras com vários fornecedores</span>${showNav || legal ? html`<span class="links">${showNav ? html`<a href="/ajuda">Ajuda</a>` : ''}${legal ? html`<a href="/privacidade">Privacidade</a><a href="/termos">Termos de uso</a>` : ''}</span>` : ''}</footer>
</body>
</html>`;
}

module.exports = { page, activeKey, assetVersion: () => ASSET_V };
