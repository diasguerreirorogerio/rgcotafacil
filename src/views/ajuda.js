'use strict';

const { html } = require('./html');
const { searchBar } = require('./helpers');

function helpPage({ groups, q, total }) {
  return html`<div class="top"><div><h1>Ajuda</h1><p class="mute">Respostas curtas para as dúvidas mais comuns.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/primeiros-passos">Primeiros passos</a></div></div>
  <div class="card">${searchBar({ action: '/ajuda', q, label: 'O que você procura?' })}
    ${total ? '' : html`<p class="mute">Nada encontrado para “${q}”. Tente uma palavra só, como prazo, senha ou estoque.</p>`}
    ${groups.map((g) => html`<h2>${g.group}</h2>${g.items.map((i) => html`<details class="pick"${q && total <= 3 ? html` open` : ''}><summary>${i.q}</summary><p>${i.a}</p>
      ${i.links ? html`<div class="acts">${i.links.map(([to, label]) => html`<a class="btn sm ghost" href="${to}">${label}</a>`)}</div>` : ''}</details>`)}`)}</div>`;
}

module.exports = { helpPage };
