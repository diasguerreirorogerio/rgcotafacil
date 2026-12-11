'use strict';

const { html } = require('./html');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// Datas do banco estão em UTC ("AAAA-MM-DD HH:MM:SS"); mostra no fuso de São Paulo.
const asDate = (sql) => new Date(`${String(sql).replace(' ', 'T')}Z`);
const fmtDate = (sql) => (sql ? asDate(sql).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '');
const fmtDateTime = (sql) => (sql ? asDate(sql).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '');
const options = (list, value) => list.map((o) => html`<option${o === value ? html` selected` : ''}>${o}</option>`);
const errorBox = (msg) => html`<p class="error" role="alert">${msg}</p>`;

module.exports = { plural, asDate, fmtDate, fmtDateTime, options, errorBox };
