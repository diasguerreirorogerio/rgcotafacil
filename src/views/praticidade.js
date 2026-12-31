'use strict';

const { html } = require('./html');
const { formatBRL: R, formatQty } = require('../core/money');
const { phoneLooksWrong } = require('../core/whatsapp');
const { plural, errorBox } = require('./helpers');

const brDay = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

function repeatedBox({ quote, groups, canEdit }) {
  if (!groups.length || !canEdit) return '';
  return html`<div class="card warnbox" id="repetidos"><h2 class="h3">${groups.length === 1 ? 'Um produto aparece mais de uma vez' : `${groups.length} produtos aparecem mais de uma vez`}</h2>
    <ul class="plain small">${groups.map((g) => html`<li><b>${g[0].name}</b>: ${g.map((it) => formatQty(it.qty, it.unit)).join(' + ')}</li>`)}</ul>
    <form method="post" action="/cotacoes/${quote.id}/itens/juntar-repetidos"><button class="ghost" type="submit">Juntar e somar as quantidades</button></form></div>`;
}

function messageBox({ quote, body, canEdit }) {
  if (!canEdit || quote.status !== 'aberta') return body ? html`<p class="hint">Recado para os fornecedores: “${body}”</p>` : '';
  return html`<details class="pick" id="recado-fornecedores"${body ? html` open` : ''}><summary>Recado para os fornecedores</summary>
    <form method="post" action="/cotacoes/${quote.id}/recado-fornecedores" class="stackform" data-guard>
      <label>Aparece no alto do link de todos os fornecedores desta cotação<textarea name="body" rows="2" maxlength="500" placeholder="Ex.: preciso de nota fiscal e de entrega antes das 10h">${body}</textarea></label>
      <button class="ghost" type="submit">Salvar recado</button></form></details>`;
}

/** Escolher de uma vez tudo o que um fornecedor cotou. */
function wholeSupplierBox({ quote, cmp, total }) {
  if (quote.status !== 'aberta' || cmp.perSupplier.length < 2) return '';
  return html`<details class="pick"><summary>Comprar tudo de um fornecedor</summary>
    <p class="hint">Escolhe esse fornecedor em todos os itens que ele cotou. O que ele não cotou fica como está.</p>
    <div class="acts">${cmp.perSupplier.map((s) => html`<form method="post" action="/cotacoes/${quote.id}/escolha/fornecedor">
      <input type="hidden" name="invite_id" value="${s.offer.id}">
      <button class="sm ghost" type="submit">${s.offer.name}: ${R(s.total)}${s.full ? '' : ` (${s.count} de ${total} itens)`}</button></form>`)}</div></details>`;
}

/** Texto do que o fornecedor mandou, para ele guardar. */
function answerSummary({ invite, items, prices, lineTotal }) {
  const lines = items.filter((it) => prices[it.id] != null);
  const total = lines.reduce((n, it) => n + lineTotal(prices[it.id], it.qty), 0);
  return [
    `Cotação “${invite.title}” para ${invite.shop_name}`,
    ...lines.map((it) => `- ${it.name}, ${formatQty(it.qty, it.unit)}: ${R(prices[it.id])} cada, ${R(lineTotal(prices[it.id], it.qty))} no total`),
    `Total: ${R(total)}`,
    invite.delivery && `Entrega: ${invite.delivery}`, invite.payment && `Pagamento: ${invite.payment}`,
    invite.valid_until && `Preços válidos até ${brDay(invite.valid_until)}`, invite.note && `Observação: ${invite.note}`,
  ].filter(Boolean).join('\n');
}
function summaryBox(data) {
  const text = answerSummary(data);
  return html`<details class="terms"><summary>Resumo do que você enviou</summary><pre class="digest">${text}</pre>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar resumo</button>
      <button class="sm ghost" type="button" data-share="${text}" hidden>Compartilhar</button></div></details>`;
}

function importSuppliersPage({ text = '', rows = null, skipped = 0, error = null }) {
  const fresh = rows ? rows.filter((r) => !r.repeated).length : 0;
  return html`<div class="top"><div><a class="lab" href="/fornecedores">← Fornecedores</a><h1>Importar fornecedores</h1>
    <p class="mute">Copie da planilha ou do bloco de notas e cole aqui. Nada é gravado antes de você conferir.</p></div></div>
  ${error ? errorBox(error) : ''}
  ${rows ? html`<div class="card"><h2>${fresh ? plural(fresh, 'fornecedor novo', 'fornecedores novos') : 'Nenhum fornecedor novo'}</h2>
    <div class="scroll"><table class="stack"><thead><tr><th>Fornecedor</th><th>WhatsApp</th><th>Vendedor</th><th>E-mail</th><th></th></tr></thead>
      <tbody>${rows.map((r) => html`<tr><td data-l="Fornecedor"><b>${r.name}</b></td><td data-l="WhatsApp">${r.phone || 'sem número'}${phoneLooksWrong(r.phone) ? html`<br><span class="small up">Confira o número</span>` : ''}</td>
        <td data-l="Vendedor">${r.contact || '-'}</td><td data-l="E-mail">${r.email || '-'}</td><td data-l="Situação"><span class="badge${r.repeated ? '' : ' ok'}">${r.repeated ? 'Já cadastrado' : 'Novo'}</span></td></tr>`)}</tbody></table></div>
    <p class="hint">Quem já está cadastrado não é repetido: só ganha o WhatsApp, o vendedor ou o e-mail que estiver em branco.${skipped ? ` ${plural(skipped, 'linha ficou', 'linhas ficaram')} de fora.` : ''}</p>
    <form method="post" action="/importar-fornecedores"><input type="hidden" name="acao" value="gravar"><textarea name="lista" hidden>${text}</textarea>
      <button class="pri" type="submit">Gravar fornecedores</button></form></div>` : ''}
  <div class="card"><form method="post" action="/importar-fornecedores" class="stackform">
    <label>Lista de fornecedores<textarea name="lista" rows="8" required placeholder="Distribuidora Sol; (11) 98765-4321; Marcos">${text}</textarea></label>
    <p class="hint">Um por linha: nome, WhatsApp, vendedor e e-mail, nesta ordem ou com o nome das colunas na primeira linha. Até 300 por vez.</p>
    <button class="${rows ? 'ghost' : 'pri'}" type="submit">Conferir a lista</button></form></div>`;
}

function letterPage({ size }) {
  const opt = (id, label, help) => html`<label class="check"><input type="radio" name="tamanho" value="${id}"${size === id ? html` checked` : ''}> <span><b>${label}</b> <span class="mute">${help}</span></span></label>`;
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Tamanho da letra</h1>
    <p class="mute">Vale só para este aparelho.</p></div></div>
  <div class="card narrow"><form method="post" action="/conta/letra" class="stackform">
    ${opt('normal', 'Normal', 'o tamanho de sempre')}${opt('grande', 'Grande', '15% maior')}${opt('maior', 'Maior', '30% maior')}
    <button class="pri" type="submit">Salvar</button></form></div>`;
}

const gb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.round(n / 1024 ** 2)} MB`);

function adminBoxes({ notice, today, disk, saved, error }) {
  return html`${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card" id="aviso"><h2>Aviso para todas as lojas</h2>
      <p class="mute">Aparece no alto das telas de quem está dentro do sistema. Os fornecedores não veem.</p>
      <form method="post" action="/admin/aviso" class="stackform">
        <label>Texto<textarea name="text" rows="2" maxlength="300" required placeholder="Ex.: domingo, das 6h às 7h, o sistema fica fora do ar para manutenção">${notice ? notice.text : ''}</textarea></label>
        <label>Mostrar até (opcional)<input type="date" name="until" min="${today}" value="${notice && notice.until ? notice.until : ''}"></label>
        <button class="ghost" type="submit">${notice ? 'Salvar aviso' : 'Publicar aviso'}</button></form>
      ${notice ? html`<form method="post" action="/admin/aviso"><input type="hidden" name="acao" value="tirar"><button class="sm ghost danger" type="submit">Tirar o aviso</button></form>` : ''}
    </div>
    ${disk ? html`<aside class="card" id="disco"><h2>Espaço no servidor</h2>
      <p>${disk.low ? html`<span class="error">Pouco espaço livre: ${gb(disk.free)}.</span>` : html`<b>${gb(disk.free)}</b> livres`} de ${gb(disk.total)}. O banco ocupa ${gb(disk.size)}.</p>
      ${disk.low ? html`<p class="hint">Sem espaço, o sistema para de gravar. Libere espaço ou aumente o disco do servidor.</p>` : ''}</aside>` : ''}
  </div>`;
}

module.exports = { repeatedBox, messageBox, wholeSupplierBox, summaryBox, importSuppliersPage, letterPage, adminBoxes };
