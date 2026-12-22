'use strict';

const { html } = require('./html');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// Datas do banco estão em UTC ("AAAA-MM-DD HH:MM:SS"); mostra no fuso de São Paulo.
const asDate = (sql) => new Date(`${String(sql).replace(' ', 'T')}Z`);
const fmtDate = (sql) => (sql ? asDate(sql).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '');
const fmtDateTime = (sql) => (sql ? asDate(sql).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '');
const options = (list, value) => list.map((o) => html`<option${o === value ? html` selected` : ''}>${o}</option>`);
const errorBox = (msg) => html`<p class="error" role="alert">${msg}</p>`;

/** Links de página anterior e próxima. href(n): endereço da página n. */
const pagerNav = (pager, href) => (pager && pager.pages > 1 ? html`<nav class="pager" aria-label="Páginas">
  ${pager.page > 1 ? html`<a class="btn sm ghost" rel="prev" href="${href(pager.page - 1)}">← Mais recentes</a>` : ''}
  <span class="mute small">Página ${pager.page} de ${pager.pages}</span>
  ${pager.page < pager.pages ? html`<a class="btn sm ghost" rel="next" href="${href(pager.page + 1)}">Mais antigas →</a>` : ''}</nav>` : '');

module.exports = { pagerNav, plural, asDate, fmtDate, fmtDateTime, options, errorBox };
