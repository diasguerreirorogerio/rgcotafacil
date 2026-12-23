'use strict';

const { html } = require('./html');
const { formatBRL: R, formatQtyNumber } = require('../core/money');
const { plural, fmtDate, errorBox } = require('./helpers');

const WORD = { produtos: ['produto', 'produtos'], fornecedores: ['fornecedor', 'fornecedores'] };
const nameOf = (kind, r) => (kind === 'produtos' ? `${r.name} (${r.unit})` : r.name);

function repeatedPage({ kind, back, rows, pairs, saved = null, error = null }) {
  const [one, many] = WORD[kind];
  const other = kind === 'produtos' ? 'fornecedores' : 'produtos';
  const pick = (name, label) => html`<label>${label}<select name="${name}" required><option value="">Escolha</option>
    ${rows.map((r) => html`<option value="${r.id}">${nameOf(kind, r)}</option>`)}</select></label>`;
  return html`<div class="top"><div><a class="lab" href="${back}">← ${kind === 'produtos' ? 'Produtos' : 'Fornecedores'}</a><h1>Cadastros repetidos</h1>
    <p class="mute">O mesmo ${one} cadastrado duas vezes divide o histórico de preços. Aqui os dois viram um só, sem perder nada do que já foi feito.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/repetidos/${other}">Ver ${other}</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}${error ? errorBox(error) : ''}
  <div class="grid2"><div class="card"><h2>Parecem o mesmo ${one}</h2>
    ${pairs.length ? html`<ul class="qlist">${pairs.map((p) => html`<li class="qrow"><b>${nameOf(kind, p.a)}<br>${nameOf(kind, p.b)}</b><span class="mute">${p.why}</span>
      <a class="btn sm ghost" href="/repetidos/${kind}/juntar?a=${p.a.id}&b=${p.b.id}">Comparar</a></li>`)}</ul>`
      : html`<p class="mute">Nenhum cadastro repetido encontrado.</p>`}</div>
  <aside class="card"><h2>Escolher na lista</h2><p class="mute">Para os que têm nomes bem diferentes.</p>
    <form method="get" action="/repetidos/${kind}/juntar" class="stackform">${pick('a', 'Primeiro')}${pick('b', 'Segundo')}
      <button class="ghost" type="submit">Comparar</button></form>
    <p class="hint">${rows.length ? plural(rows.length, one, many) : `Nenhum ${one}`} na lista.</p></aside></div>`;
}

function mergePage({ kind, a, b }) {
  const lines = (r) => (kind === 'produtos' ? [
    ['Unidade', r.unit], ['Categoria', r.category], ['Código de barras', r.barcode], ['Estoque', r.stock_qty == null ? '' : formatQtyNumber(r.stock_qty)],
    ['Preço de venda', r.sale_cents == null ? '' : R(r.sale_cents)], ['Preços no histórico', r.history],
  ] : [
    ['WhatsApp', r.phone], ['CNPJ ou CPF', r.doc], ['E-mail', r.email], ['Cadastrado em', fmtDate(r.created_at)], ['Cotações', r.invites], ['Pedidos', r.orders],
    ['Situação', r.archived_at ? 'Arquivado' : 'Ativo'],
  ]);
  const card = (r, o) => html`<div class="card"><h2>${r.name}</h2>
    <ul class="plain">${lines(r).map(([k, val]) => html`<li>${k}: <b>${val === '' || val == null ? 'não informado' : val}</b></li>`)}</ul>
    <form method="post" action="/repetidos/${kind}/juntar" data-confirm="Juntar os dois e ficar com “${r.name}”? Não dá para desfazer.">
      <input type="hidden" name="fica" value="${r.id}"><input type="hidden" name="sai" value="${o.id}">
      <button class="pri" type="submit">Ficar com este nome</button></form></div>`;
  const both = kind === 'produtos' && a.stock_qty != null && b.stock_qty != null;
  return html`<div class="top"><div><a class="lab" href="/repetidos/${kind}">← Cadastros repetidos</a><h1>Juntar cadastros</h1>
    <p class="mute">Escolha qual fica. O histórico, os pedidos e as cotações do outro passam para ele, e o que estiver em branco é completado com os dados do outro.</p></div></div>
  ${kind === 'produtos' && a.unit !== b.unit ? errorBox(`As unidades são diferentes (${a.unit} e ${b.unit}). Acerte a unidade em Produtos antes de juntar.`) : ''}
  ${both ? html`<p class="flash">O estoque será somado: ${formatQtyNumber(a.stock_qty)} + ${formatQtyNumber(b.stock_qty)} = <b>${formatQtyNumber(Math.round((a.stock_qty + b.stock_qty) * 1000) / 1000)}</b>. Se era a mesma mercadoria contada duas vezes, corrija em Produtos depois.</p>` : ''}
  ${kind === 'produtos' && a.barcode && b.barcode && a.barcode !== b.barcode ? html`<p class="flash">Os códigos de barras são diferentes. Fica só o do cadastro que você escolher.</p>` : ''}
  <div class="grid2">${card(a, b)}${card(b, a)}</div>
  <p class="hint">Não dá para desfazer. Na dúvida, não junte: tamanhos, sabores e marcas diferentes são produtos diferentes.</p>`;
}

module.exports = { repeatedPage, mergePage };
