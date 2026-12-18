'use strict';

// Telas da décima quinta rodada: trocas com fornecedor, mercadoria consignada, reclamações de clientes, vale-presente,
// conferência de preço na gôndola, documentos da loja, contas de consumo, orçamentos de serviço, reajuste em lote e
// fechamento do caixa.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { RETURN_REASONS, RETURN_STATUS, returnValue, COMPLAINT_KINDS, VOUCHER_KINDS, DOC_KINDS, UTILITIES, ROUNDINGS } = require('../core/frontdesk');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthText = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${num(n)}%`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const pickStore = html`<p class="hint">Para anotar, escolha uma loja.</p>`;
const leftText = (n) => (n < 0 ? `venceu há ${plural(-n, 'dia', 'dias')}` : n === 0 ? 'vence hoje' : n === 1 ? 'vence amanhã' : `vence em ${n} dias`);

const supplierFields = (suppliers) => html`<label>Fornecedor<select name="supplier_id"><option value="">— escolha ou escreva ao lado —</option>
    ${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
  <label>Ou escreva o nome<input name="supplier_name" maxlength="80" placeholder="Distribuidora"></label>`;
const productSelect = (products, label = 'Produto', extra = '') => html`<label>${label}<select name="product_id"><option value="">${extra || '— escolha —'}</option>
    ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>`;

// ---------- 1. Trocas com fornecedor ----------

function returnsPage({ summary, pending, closed, products, costs, suppliers, today, canEdit, canNote, saved, error }) {
  return html`<div class="top"><div><h1>Trocas com fornecedor</h1>
    <p class="mute">O produto vencido, avariado ou com defeito que fica separado no estoque esperando o vendedor levar e trocar.
      Anote na hora de separar e não perca o valor: quando o fornecedor resolver, marque se trocou por mercadoria, se virou crédito ou se ele recusou.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/creditos">Créditos com fornecedores</a><a class="btn sm ghost" href="/perdas">Perdas e quebras</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canNote ? html`<form method="post" action="/trocas" class="card stackform"><h2>Separar para troca</h2>
    <div class="grid2">${supplierFields(suppliers)}
      ${productSelect(products, 'Produto', '— escolha ou escreva abaixo —')}
      <label>Ou escreva o produto<input name="name" maxlength="80" placeholder="Biscoito recheado 140 g"></label>
      <label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required placeholder="6"></label>
      <label>Valor por unidade<input name="unit_price" inputmode="decimal" maxlength="12" placeholder="em branco: o último custo pago"></label>
      <label>Motivo<select name="reason">${Object.entries(RETURN_REASONS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      <label>Separado em<input type="date" name="separated_on" value="${today}" max="${today}"></label>
      <label>Observação<input name="note" maxlength="200" placeholder="Lote, validade, quem do fornecedor vai buscar"></label></div>
    ${costs.size ? html`<p class="hint">Sem valor por unidade, vale o último custo pago pelo produto, por unidade de venda.</p>` : ''}
    <button class="pri" type="submit">Anotar troca</button></form>`
    : canEdit ? pickStore : readOnly}
  <div class="card"><h2>Esperando o fornecedor: ${R(summary.cents)}</h2>
    ${summary.pending ? html`<p class="mute">${plural(summary.pending, 'troca', 'trocas')} em aberto${summary.old ? `, ${summary.old} há mais de 30 dias` : ''}.</p>
      <table class="stack"><thead><tr><th>Fornecedor</th><th>Trocas</th><th>Valor</th><th>Esperando desde</th></tr></thead><tbody>
      ${summary.suppliers.map((s) => html`<tr><td data-l="Fornecedor"><b>${s.name}</b></td><td data-l="Trocas">${s.count}</td>
        <td data-l="Valor">${R(s.cents)}${s.noPrice ? html`<br><span class="mute small">${plural(s.noPrice, 'sem valor', 'sem valor')}</span>` : ''}</td>
        <td data-l="Esperando desde">${shortDay(s.oldest)} <span class="badge${s.waitingDays > 30 ? ' warn' : ''}">${plural(s.waitingDays, 'dia', 'dias')}</span></td></tr>`)}
      </tbody></table>` : html`<p class="mute">Nenhuma troca em aberto.</p>`}</div>
  ${pending.length ? html`<div class="card"><h2>Em aberto</h2><table class="stack"><thead><tr><th>Produto</th><th>Fornecedor</th><th>Valor</th><th></th></tr></thead><tbody>
    ${pending.map((r) => html`<tr><td data-l="Produto"><b>${r.name}</b><br><span class="mute small">${qtyText(r.qty)} ${r.unit} · ${RETURN_REASONS[r.reason]} · ${shortDay(r.separated_on)}${r.note ? ` · ${r.note}` : ''}</span></td>
      <td data-l="Fornecedor">${r.supplier_name}</td><td data-l="Valor">${returnValue(r) == null ? '—' : R(returnValue(r))}</td>
      <td>${canEdit ? html`<form method="post" action="/trocas/${r.id}/situacao" class="inline"><select name="status" aria-label="O que aconteceu com ${r.name}">
          <option value="trocado">Trocou por mercadoria</option>${r.supplier_id && returnValue(r) > 0 ? html`<option value="creditado">Virou crédito</option>` : ''}<option value="recusado">Fornecedor recusou</option></select>
          <button class="sm" type="submit">Resolver</button></form>
        <form method="post" action="/trocas/${r.id}/apagar" class="inline" data-confirm="Apagar esta troca?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table>
  <p class="hint">“Virou crédito” lança o valor em Créditos com fornecedores, para descontar numa próxima conta. Só aparece para fornecedor da lista e troca com valor.</p></div>` : ''}
  ${closed.length ? html`<div class="card"><h2>Resolvidas nos últimos 90 dias</h2><table class="stack"><thead><tr><th>Produto</th><th>Fornecedor</th><th>Como ficou</th></tr></thead><tbody>
    ${closed.map((r) => html`<tr><td data-l="Produto">${r.name}<br><span class="mute small">${qtyText(r.qty)} ${r.unit}${returnValue(r) != null ? ` · ${R(returnValue(r))}` : ''}</span></td>
      <td data-l="Fornecedor">${r.supplier_name}</td><td data-l="Como ficou"><span class="badge${r.status === 'recusado' ? ' warn' : ' ok'}">${RETURN_STATUS[r.status]}</span><br><span class="mute small">${shortDay(r.closed_on)}${r.closed_by ? ` · ${r.closed_by}` : ''}</span></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 2. Mercadoria consignada ----------

function consignmentPage({ open, settled, totals, suppliers, today, canEdit, canNote, canSettle, saved, error }) {
  return html`<div class="top"><div><h1>Mercadoria consignada</h1>
    <p class="mute">O fornecedor deixa a mercadoria e a loja só paga o que vender: doces caseiros, artesanato, revistas, bebidas de festa.
      Anote o que chegou, vá marcando o que vendeu e o que devolveu, e no acerto o app diz quanto pagar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Em aberto: ${R(totals.owed)} a acertar</h2>
    <p class="mute">${totals.open ? `${plural(totals.open, 'lote', 'lotes')} em aberto, com ${R(totals.stock)} de mercadoria ainda na loja (pelo custo).${totals.late ? ` ${plural(totals.late, 'acerto passou', 'acertos passaram')} do dia combinado.` : ''}` : 'Nenhuma mercadoria consignada em aberto.'}</p></div>
  ${canNote ? html`<form method="post" action="/consignado" class="card stackform"><h2>Chegou mercadoria consignada</h2>
    <div class="grid2">${supplierFields(suppliers)}
      <label>Produto<input name="name" maxlength="80" required placeholder="Pé de moleque caseiro"></label>
      <label>Unidade<input name="unit" maxlength="20" placeholder="unidade"></label>
      <label>Quantidade que chegou<input name="qty" inputmode="decimal" maxlength="10" required placeholder="30"></label>
      <label>Custo por unidade<input name="unit_cost" inputmode="decimal" maxlength="12" required placeholder="2,50"></label>
      <label>Preço de venda<input name="sale" inputmode="decimal" maxlength="12" placeholder="opcional"></label>
      <label>Chegou em<input type="date" name="received_on" value="${today}" max="${today}"></label>
      <label>Acerto combinado para<input type="date" name="settle_on"></label>
      <label>Observação<input name="note" maxlength="200"></label></div>
    <button class="pri" type="submit">Anotar</button></form>`
    : canEdit ? pickStore : readOnly}
  ${open.map(({ c, s }) => html`<div class="card"><h2>${c.name} <span class="mute small">· ${c.supplier_name}</span></h2>
    <p class="mute">Chegaram ${qtyText(c.received_qty)} ${c.unit} em ${shortDay(c.received_on)} a ${R(c.unit_cents)}${c.sale_cents ? ` (venda ${R(c.sale_cents)}${s.margin != null ? `, margem ${num(s.margin)}%` : ''})` : ''}.
      Vendidos ${qtyText(c.sold_qty)}, devolvidos ${qtyText(c.returned_qty)}, na loja ${qtyText(s.onHand)}.</p>
    <p><b>A acertar: ${R(s.owed)}</b>${c.settle_on ? html` · acerto ${s.late ? html`<span class="badge warn">passou do dia ${shortDay(c.settle_on)}</span>` : `em ${shortDay(c.settle_on)}`}` : ''}</p>
    ${canEdit ? html`<form method="post" action="/consignado/${c.id}/movimento" class="inline">
      <label>Vendeu<input name="sold" inputmode="decimal" maxlength="10" size="5"></label>
      <label>Devolveu<input name="returned" inputmode="decimal" maxlength="10" size="5"></label>
      <button class="sm" type="submit">Anotar</button></form>` : ''}
    ${canSettle ? html`<form method="post" action="/consignado/${c.id}/acerto" class="inline" data-confirm="Fechar o acerto de ${c.name} em ${R(s.owed)}?">
      <label class="check"><input type="checkbox" name="launch"${s.owed > 0 ? html` checked` : html` disabled`}> Lançar em Contas a pagar, vencendo</label>
      <input type="date" name="due_on" value="${today}" min="${today}" aria-label="Vencimento da conta">
      <button class="sm" type="submit">Fazer o acerto</button></form>
      ${s.onHand ? html`<p class="hint">Ainda há ${qtyText(s.onHand)} ${c.unit} na loja. Anote a devolução antes do acerto se o fornecedor levar de volta.</p>` : ''}` : ''}
    ${canEdit && !c.sold_qty && !c.returned_qty ? html`<form method="post" action="/consignado/${c.id}/apagar" data-confirm="Apagar este lote?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}
  </div>`)}
  ${settled.length ? html`<div class="card"><h2>Acertos dos últimos 120 dias</h2><table class="stack"><thead><tr><th>Produto</th><th>Fornecedor</th><th>Pago</th><th>Dia</th></tr></thead><tbody>
    ${settled.map(({ c }) => html`<tr><td data-l="Produto">${c.name}<br><span class="mute small">vendidos ${qtyText(c.sold_qty)} de ${qtyText(c.received_qty)}</span></td>
      <td data-l="Fornecedor">${c.supplier_name}</td><td data-l="Pago">${R(c.settled_cents)}${c.payable_id ? html`<br><span class="mute small">em Contas a pagar</span>` : ''}</td>
      <td data-l="Dia">${shortDay(c.settled_on)}</td></tr>`)}</tbody></table></div>` : ''}`;
}

// ---------- 3. Reclamações de clientes ----------

function complaintsPage({ report, open, resolved, products, suppliers, today, canEdit, canNote, saved, error }) {
  return html`<div class="top"><div><h1>Reclamações de clientes</h1>
    <p class="mute">O cliente voltou dizendo que o pão estava mofado, que o leite estava estufado, que o pacote veio com menos.
      Anote cada reclamação: aqui aparecem os produtos e os fornecedores que mais dão problema, para cobrar o fornecedor ou trocar de marca.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canNote ? html`<form method="post" action="/reclamacoes" class="card stackform"><h2>Anotar reclamação</h2>
    <div class="grid2">${productSelect(products, 'Produto', '— escolha ou escreva ao lado —')}
      <label>Ou escreva o produto<input name="name" maxlength="80"></label>
      <label>O que houve<select name="kind">${Object.entries(COMPLAINT_KINDS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      <label>Dia<input type="date" name="heard_on" value="${today}" max="${today}"></label>
      ${supplierFields(suppliers)}
      <label>Cliente<input name="customer" maxlength="80" placeholder="opcional"></label>
      <label>Detalhes<input name="note" maxlength="300" placeholder="Lote, validade, como foi resolvido com o cliente"></label></div>
    <p class="hint">Sem fornecedor, vale o fornecedor preferido do produto, se ele tiver.</p>
    <button class="pri" type="submit">Anotar</button></form>`
    : canEdit ? pickStore : readOnly}
  <div class="card"><h2>Últimos 90 dias</h2>
    ${report.total ? html`<p class="mute">${plural(report.total, 'reclamação', 'reclamações')}${report.open ? `, ${report.open} sem resolver` : ''}.</p>
      ${report.repeated.length ? html`<p class="error" role="alert">Com 3 ou mais reclamações: ${report.repeated.map((p) => `${p.label} (${p.count})`).join(', ')}. Vale falar com o fornecedor.</p>` : ''}
      <div class="grid2"><div><h3>Por produto</h3><table class="stack"><tbody>${report.products.slice(0, 10).map((p) => html`<tr><td>${p.label}</td><td class="n">${p.count}</td></tr>`)}</tbody></table></div>
        <div><h3>Por fornecedor</h3>${report.suppliers.length ? html`<table class="stack"><tbody>${report.suppliers.slice(0, 10).map((s) => html`<tr><td>${s.label}</td><td class="n">${s.count}</td></tr>`)}</tbody></table>`
    : html`<p class="mute small">Nenhuma reclamação com fornecedor anotado.</p>`}</div></div>` : html`<p class="mute">Nenhuma reclamação nos últimos 90 dias.</p>`}</div>
  ${open.length ? html`<div class="card"><h2>Sem resolver</h2><table class="stack"><thead><tr><th>Produto</th><th>O que houve</th><th></th></tr></thead><tbody>
    ${open.map((r) => html`<tr><td data-l="Produto"><b>${r.name}</b><br><span class="mute small">${shortDay(r.heard_on)}${r.supplier_name ? ` · ${r.supplier_name}` : ''}${r.customer ? ` · ${r.customer}` : ''}</span></td>
      <td data-l="O que houve">${COMPLAINT_KINDS[r.kind] || r.kind}${r.note ? html`<br><span class="mute small">${r.note}</span>` : ''}</td>
      <td>${canEdit ? html`<form method="post" action="/reclamacoes/${r.id}/resolver" class="inline"><input name="action" maxlength="200" placeholder="O que foi feito" aria-label="O que foi feito">
          <button class="sm" type="submit">Resolvida</button></form>
        <form method="post" action="/reclamacoes/${r.id}/apagar" class="inline" data-confirm="Apagar esta reclamação?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}
  ${resolved.length ? html`<div class="card"><h2>Resolvidas</h2><table class="stack"><tbody>
    ${resolved.map((r) => html`<tr><td data-l="Produto">${r.name}<br><span class="mute small">${COMPLAINT_KINDS[r.kind] || r.kind} · ${shortDay(r.heard_on)}</span></td>
      <td data-l="O que foi feito">${r.action || '—'}<br><span class="mute small">${shortDay(r.resolved_on)}${r.resolved_by ? ` · ${r.resolved_by}` : ''}</span></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 4. Vale-presente e vale-troca ----------

const STATUS_BADGE = { ativo: html`<span class="badge ok">ativo</span>`, usado: html`<span class="badge">usado</span>`,
  vencido: html`<span class="badge warn">vencido</span>`, cancelado: html`<span class="badge warn">cancelado</span>` };

function vouchersPage({ items, totals, today, canEdit, canNote, notFoundCode, error }) {
  return html`<div class="top"><div><h1>Vale-presente e vale-troca</h1>
    <p class="mute">Emita um vale com código, valor e validade. Quando o cliente voltar, procure pelo código e desconte o que ele usar: o saldo fica guardado.</p></div></div>
  ${error ? errorBox(error) : ''}
  <form method="get" action="/vales" class="card inline"><label class="grow">Código do vale<input name="codigo" maxlength="20" placeholder="VP-7KQ2-MX4D" value="${notFoundCode || ''}"></label>
    <button class="ghost" type="submit">Procurar</button></form>
  ${notFoundCode !== null ? errorBox('Nenhum vale com esse código.') : ''}
  <div class="card"><h2>Saldo em vales ativos: ${R(totals.active)}</h2>
    <p class="mute">${totals.activeCount ? `${plural(totals.activeCount, 'vale ativo', 'vales ativos')}. É o que a loja ainda deve em mercadoria.` : 'Nenhum vale ativo.'}${totals.expired ? ` Venceram sem uso ${R(totals.expired)}.` : ''}</p></div>
  ${canNote ? html`<form method="post" action="/vales" class="card stackform"><h2>Emitir vale</h2>
    <div class="grid2"><label>Tipo<select name="kind">${Object.entries(VOUCHER_KINDS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="50,00"></label>
      <label>Para quem<input name="customer" maxlength="80" placeholder="opcional"></label>
      <label>Vale até<input type="date" name="expires_on" min="${today}"></label>
      <label>Observação<input name="note" maxlength="200"></label></div>
    <button class="pri" type="submit">Emitir</button></form>`
    : canEdit ? pickStore : readOnly}
  ${items.length ? html`<div class="card"><h2>Vales</h2><table class="stack"><thead><tr><th>Código</th><th>Valor</th><th>Saldo</th><th>Situação</th></tr></thead><tbody>
    ${items.map(({ v, state }) => html`<tr><td data-l="Código"><a href="/vales/${v.id}"><b>${v.code}</b></a><br><span class="mute small">${VOUCHER_KINDS[v.kind]} · ${shortDay(v.issued_on)}${v.customer ? ` · ${v.customer}` : ''}</span></td>
      <td data-l="Valor">${R(v.amount_cents)}</td><td data-l="Saldo">${R(state.balance)}</td>
      <td data-l="Situação">${STATUS_BADGE[state.status]}${state.status === 'ativo' && v.expires_on ? html`<br><span class="mute small">até ${brDay(v.expires_on)}</span>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

function voucherPage({ v, uses, state, print, shop, today, canEdit, canCancel, saved, error }) {
  if (print) {
    return html`<div class="voucher">
      <p><b>${shop}</b></p><h1>${VOUCHER_KINDS[v.kind]}</h1><p class="voucher-value"><b>${R(state.balance)}</b></p>
      <p class="voucher-code"><b>${v.code}</b></p>
      ${v.customer ? html`<p>Para: ${v.customer}</p>` : ''}
      <p class="small">Emitido em ${brDay(v.issued_on)}${v.expires_on ? ` · vale até ${brDay(v.expires_on)}` : ''}</p>
      <p class="small">Apresente este código no caixa.</p></div>
    <p class="noprint voucher-acts"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/vales/${v.id}">Voltar</a></p>`;
  }
  return html`<div class="top"><div><h1>${VOUCHER_KINDS[v.kind]} ${v.code}</h1>
    <p class="mute">Emitido em ${brDay(v.issued_on)}${v.created_by ? ` por ${v.created_by}` : ''}${v.customer ? ` para ${v.customer}` : ''}.${v.expires_on ? ` Vale até ${brDay(v.expires_on)}.` : ' Sem validade.'}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/vales/${v.id}?imprimir=1">Imprimir</a><a class="btn sm ghost" href="/vales">Todos os vales</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Saldo: ${R(state.balance)} ${STATUS_BADGE[state.status]}</h2>
    <p class="mute">Valor de ${R(v.amount_cents)}${state.used ? `, já usados ${R(state.used)}` : ''}.${state.status === 'ativo' && state.expiresIn != null && state.expiresIn <= 7 ? ` Vence ${state.expiresIn === 0 ? 'hoje' : `em ${plural(state.expiresIn, 'dia', 'dias')}`}.` : ''}</p>
    ${state.status === 'ativo' && canEdit ? html`<form method="post" action="/vales/${v.id}/usar" class="inline">
      <label class="grow">Valor da compra a descontar<input name="amount" inputmode="decimal" maxlength="12" value="${centsToInput(state.balance)}"></label>
      <button class="pri" type="submit">Descontar do vale</button></form>` : ''}
    ${uses.length ? html`<h3>Usos</h3><table class="stack"><tbody>${uses.map((x) => html`<tr><td>${brDay(x.used_on)}</td><td>${R(x.amount_cents)}</td><td class="mute small">${x.used_by}</td></tr>`)}</tbody></table>` : ''}
    ${canCancel && !v.cancelled_on && state.status !== 'usado' ? html`<form method="post" action="/vales/${v.id}/cancelar" data-confirm="Cancelar este vale? O saldo deixa de valer.">
      <button class="sm ghost" type="submit">Cancelar o vale</button></form>` : ''}
    ${v.cancelled_on ? html`<p class="hint">Cancelado em ${brDay(v.cancelled_on)}${v.cancelled_by ? ` por ${v.cancelled_by}` : ''}.</p>` : ''}
    ${state.status === 'vencido' ? html`<p class="hint">Este vale venceu em ${brDay(v.expires_on)}.</p>` : ''}</div>`;
}

// ---------- 5. Conferência de preço na gôndola ----------

const checkBadge = (r) => (r.check.result === 'ok' ? html`<span class="badge ok">certo</span>`
  : r.check.result === 'sem_preco' ? html`<span class="badge">sem preço no sistema</span>`
    : html`<span class="badge warn">${r.check.result === 'acima' ? `${R(r.check.diff)} acima` : `${R(-r.check.diff)} abaixo`}</span>`);

function shelfCheckPage({ products, pending, recent, last, okCount, canNote, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Conferência de preço na gôndola</h1>
    <p class="mute">Passe pelos corredores com o celular: escolha o produto e digite o preço que está na etiqueta. O app compara com o preço do sistema
      (ou com a oferta, se o produto estiver em oferta) e guarda o que estiver diferente até alguém trocar a etiqueta.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/etiquetas">Etiquetas</a><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${last ? html`<div class="card"><p><b>${last.product ? last.product.name : 'Produto'}</b>: gôndola ${R(last.c.shelf_cents)}, sistema ${last.c.expected_cents == null ? 'sem preço' : R(last.c.expected_cents)}${last.c.promo ? ' (oferta)' : ''}. ${checkBadge(last)}</p></div>` : ''}
  ${canNote ? html`<form method="post" action="/conferencia-precos" class="card stackform"><h2>Conferir um produto</h2>
    <div class="grid2">${productSelect(products)}
      <label>Preço na gôndola<input name="shelf" inputmode="decimal" maxlength="12" required placeholder="0,00"></label></div>
    <button class="pri" type="submit">Conferir</button></form>`
    : canEdit ? pickStore : readOnly}
  <div class="card"><h2>${pending.length ? `${plural(pending.length, 'etiqueta para trocar', 'etiquetas para trocar')}` : 'Nenhuma etiqueta para trocar'}</h2>
    ${okCount ? html`<p class="mute">${plural(okCount, 'produto conferido estava certo', 'produtos conferidos estavam certos')} nos últimos 30 dias.</p>` : ''}
    ${pending.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Gôndola</th><th>Sistema</th><th></th></tr></thead><tbody>
      ${pending.map((r) => html`<tr><td data-l="Produto"><b>${r.product ? r.product.name : '—'}</b><br><span class="mute small">${shortDay(r.c.checked_on)}${r.c.checked_by ? ` · ${r.c.checked_by}` : ''}${r.product && r.product.location ? ` · ${r.product.location}` : ''}</span></td>
        <td data-l="Gôndola">${R(r.c.shelf_cents)}</td><td data-l="Sistema">${R(r.c.expected_cents)}${r.c.promo ? html`<br><span class="mute small">oferta</span>` : ''} ${checkBadge(r)}</td>
        <td>${canEdit ? html`<form method="post" action="/conferencia-precos/${r.c.id}/corrigido"><button class="sm" type="submit">Etiqueta trocada</button></form>` : ''}</td></tr>`)}
    </tbody></table>
    <p class="hint">Preço na gôndola maior que o do caixa pode dar problema com o Procon: o cliente tem direito ao menor preço.</p>` : ''}</div>
  ${recent.length ? html`<div class="card"><h2>Conferidos nos últimos 30 dias</h2><table class="stack"><tbody>
    ${recent.map((r) => html`<tr><td>${r.product ? r.product.name : '—'}</td><td>${shortDay(r.c.checked_on)}</td><td>${R(r.c.shelf_cents)}</td><td>${checkBadge(r)}${r.c.fixed_on ? html` <span class="mute small">trocada</span>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 6. Documentos e licenças da loja ----------

function storeDocsPage({ docs, today, kind, suggested, stores, multiStore, canEdit, saved, error }) {
  const storeName = (id) => (id == null ? 'Todas as lojas' : (stores.find((s) => s.id === id) || {}).name || '');
  return html`<div class="top"><div><h1>Documentos da loja</h1>
    <p class="mute">Alvará, licença sanitária, bombeiros, dedetização, limpeza da caixa d'água, extintores, certificado digital: anote a validade de cada um.
      Trinta dias antes de vencer, o aviso aparece em Hoje.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${docs.length ? html`<div class="card"><table class="stack"><thead><tr><th>Documento</th><th>Validade</th>${multiStore ? html`<th>Loja</th>` : ''}<th></th></tr></thead><tbody>
    ${docs.map(({ d, left, status }) => html`<tr><td data-l="Documento"><b>${d.name}</b>${d.number ? html`<br><span class="mute small">nº ${d.number}</span>` : ''}${d.note ? html`<br><span class="mute small">${d.note}</span>` : ''}</td>
      <td data-l="Validade">${brDay(d.expires_on)}<br><span class="badge${status === 'vencido' ? ' warn' : status === 'vence' ? ' new' : ' ok'}">${leftText(left)}</span></td>
      ${multiStore ? html`<td data-l="Loja">${storeName(d.store_id)}</td>` : ''}
      <td>${canEdit ? html`<form method="post" action="/documentos-loja/${d.id}/renovar" class="inline"><input type="date" name="expires_on" min="${d.expires_on}" aria-label="Nova validade de ${d.name}" required>
          <input name="number" maxlength="60" placeholder="novo nº (opcional)" size="10" aria-label="Novo número"><button class="sm" type="submit">Renovado</button></form>
        <form method="post" action="/documentos-loja/${d.id}/apagar" class="inline" data-confirm="Apagar este documento?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhum documento anotado.</p></div>`}
  ${canEdit ? html`<form method="post" action="/documentos-loja" class="card stackform"><h2>Anotar documento</h2>
    <div class="grid2"><label>Tipo<select name="kind">${Object.entries(DOC_KINDS).map(([k, v]) => html`<option value="${k}"${k === kind ? html` selected` : ''}>${v.label}</option>`)}</select></label>
      <label>Nome<input name="name" maxlength="80" placeholder="em branco: o nome do tipo"></label>
      <label>Número<input name="number" maxlength="60" placeholder="opcional"></label>
      <label>Vale até<input type="date" name="expires_on" value="${suggested}" required></label>
      ${multiStore ? html`<label>Loja<select name="store_id"><option value="todas">Todas as lojas</option>${stores.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>` : ''}
      <label>Observação<input name="note" maxlength="200" placeholder="Onde fica o original, quem renova"></label></div>
    <p class="hint">A validade sugerida é de hoje mais o prazo de costume do tipo (${DOC_KINDS[kind].months} meses). Confira no documento.</p>
    <button class="pri" type="submit">Anotar</button></form>` : readOnly}
  <p class="hint">Hoje é ${brDay(today)}.</p>`;
}

// ---------- 7. Contas de consumo ----------

function utilitiesPage({ rows, month, maxMonth, hasStore, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Contas de consumo</h1>
    <p class="mute">Luz, água, gás, internet e telefone, mês a mês. O app compara cada conta com a média dos 3 meses anteriores e com o mesmo mês do ano passado,
      e avisa quando sobe mais de 20%: pode ser um freezer com defeito, um vazamento ou um reajuste.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/fixas">Contas fixas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${canEdit ? html`<form method="post" action="/consumo" class="card stackform"><h2>Anotar conta</h2>
    <div class="grid2"><label>Conta<select name="kind">${Object.entries(UTILITIES).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></label>
      <label>Mês de referência<input type="month" name="month" value="${month}" max="${maxMonth}" required></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="0,00"></label>
      <label>Consumo (kWh, m³ ou kg)<input name="usage" inputmode="decimal" maxlength="12" placeholder="opcional"></label></div>
    <p class="hint">Anotar de novo o mesmo mês troca o valor. Internet e telefone não têm consumo.</p>
    <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : ''}
  ${rows.length ? rows.map((r) => html`<div class="card"><h2>${r.label}: ${R(r.last.amount_cents)} <span class="mute small">em ${monthText(r.last.month)}</span></h2>
    ${r.alert ? html`<p class="error" role="alert">Subiu ${pctText(r.changePct)} sobre a média dos meses anteriores (${R(r.avg)}).</p>`
    : r.avg != null ? html`<p class="mute">${pctText(r.changePct)} sobre a média dos meses anteriores (${R(r.avg)}).</p>` : html`<p class="mute">Anote mais meses para comparar.</p>`}
    ${r.yearAgo ? html`<p class="mute">No mesmo mês do ano passado foram ${R(r.yearAgo.amount_cents)} (${pctText(r.yearPct)}).</p>` : ''}
    ${r.perUnit ? html`<p class="mute">${R(r.perUnit)} por ${r.unit}${r.usagePct != null ? `; o consumo ficou ${pctText(r.usagePct)} sobre a média` : ''}.</p>` : ''}
    <table class="stack"><thead><tr><th>Mês</th><th>Valor</th>${r.unit ? html`<th>Consumo</th>` : ''}<th></th></tr></thead><tbody>
      ${r.history.map((b) => html`<tr><td data-l="Mês">${monthText(b.month)}</td><td data-l="Valor">${R(b.amount_cents)}</td>
        ${r.unit ? html`<td data-l="Consumo">${b.usage ? `${qtyText(b.usage)} ${r.unit}` : '—'}</td>` : ''}
        <td>${canEdit ? html`<form method="post" action="/consumo/${b.id}/apagar" data-confirm="Apagar esta conta?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
    </tbody></table></div>`) : hasStore ? html`<div class="card"><p class="mute">Nenhuma conta anotada nesta loja.</p></div>` : ''}`;
}

// ---------- 8. Orçamentos de serviço ----------

function jobsPage({ jobs, canNote, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Orçamentos de serviço</h1>
    <p class="mute">Pintura, conserto da câmara fria, eletricista, reforma do banheiro: anote os orçamentos de cada prestador e compare preço, prazo e garantia antes de fechar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/equipamentos">Equipamentos da loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canNote ? html`<form method="post" action="/orcamentos-servico" class="card inline"><label class="grow">Serviço<input name="title" maxlength="100" required placeholder="Pintura da fachada"></label>
    <button class="pri" type="submit">Criar</button></form>` : canEdit ? pickStore : readOnly}
  ${jobs.length ? html`<div class="card"><table class="stack"><thead><tr><th>Serviço</th><th>Propostas</th><th>Situação</th></tr></thead><tbody>
    ${jobs.map(({ job, bids, cmp, chosen }) => html`<tr><td data-l="Serviço"><a href="/orcamentos-servico/${job.id}"><b>${job.title}</b></a></td>
      <td data-l="Propostas">${bids.length}${cmp.cheapest ? html`<br><span class="mute small">menor ${R(cmp.cheapest.amount_cents)}</span>` : ''}</td>
      <td data-l="Situação">${chosen ? html`<span class="badge ok">fechado</span><br><span class="mute small">${chosen.provider}, ${R(chosen.amount_cents)}</span>` : html`<span class="badge">em aberto</span>`}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhum orçamento de serviço.</p></div>`}`;
}

function jobPage({ job, bids, cmp, chosen, today, canEdit, canChoose, saved, error }) {
  return html`<div class="top"><div><h1>${job.title}</h1>${job.note ? html`<p class="mute">${job.note}</p>` : ''}</div>
    <div class="acts end"><a class="btn sm ghost" href="/orcamentos-servico">Todos os serviços</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${chosen ? html`<div class="card"><p class="flash">Fechado com <b>${chosen.provider}</b> por ${R(chosen.amount_cents)} em ${brDay(job.chosen_on)}${job.chosen_by ? ` (${job.chosen_by})` : ''}.${job.payable_id ? ' Está em Contas a pagar.' : ''}</p></div>` : ''}
  ${cmp.rows.length ? html`<div class="card"><h2>Propostas</h2><table class="stack"><thead><tr><th>Quem faz</th><th>Valor</th><th>Prazo</th><th>Garantia</th><th></th></tr></thead><tbody>
    ${cmp.rows.map((r) => html`<tr><td data-l="Quem faz"><b>${r.bid.provider}</b>${r.bid.phone ? html`<br><span class="mute small">${r.bid.phone}</span>` : ''}${r.bid.payment ? html`<br><span class="mute small">${r.bid.payment}</span>` : ''}${r.bid.note ? html`<br><span class="mute small">${r.bid.note}</span>` : ''}
        ${r.tags.length ? html`<br>${r.tags.map((t) => html`<span class="badge ok">${t}</span> `)}` : ''}</td>
      <td data-l="Valor">${R(r.bid.amount_cents)}${r.over ? html`<br><span class="mute small">+${R(r.over)} (${num(r.overPct)}%)</span>` : ''}</td>
      <td data-l="Prazo">${r.bid.days == null ? '—' : plural(r.bid.days, 'dia', 'dias')}</td>
      <td data-l="Garantia">${r.bid.warranty_months ? plural(r.bid.warranty_months, 'mês', 'meses') : '—'}${r.perWarrantyMonth ? html`<br><span class="mute small">${R(r.perWarrantyMonth)} por mês de garantia</span>` : ''}</td>
      <td>${!chosen && canEdit ? html`<form method="post" action="/orcamentos-servico/${job.id}/propostas/${r.bid.id}/apagar" data-confirm="Apagar esta proposta?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table>
  ${!chosen && canChoose ? html`<form method="post" action="/orcamentos-servico/${job.id}/escolher" class="stackform"><h3>Fechar com</h3>
    <div class="grid2"><label>Proposta<select name="bid_id">${cmp.rows.map((r) => html`<option value="${r.bid.id}">${r.bid.provider}: ${R(r.bid.amount_cents)}</option>`)}</select></label>
      <label>Vencimento da conta<input type="date" name="due_on" value="${today}" min="${today}"></label></div>
    <label class="check"><input type="checkbox" name="launch"> Lançar o valor em Contas a pagar</label>
    <button class="pri" type="submit">Fechar com esta proposta</button>
    <p class="hint">Fechar só anota a escolha aqui. Avisar o prestador é com você.</p></form>` : ''}</div>`
    : html`<div class="card"><p class="mute">Nenhuma proposta anotada.</p></div>`}
  ${!chosen && canEdit ? html`<form method="post" action="/orcamentos-servico/${job.id}/propostas" class="card stackform"><h2>Anotar proposta</h2>
    <div class="grid2"><label>Quem faz<input name="provider" maxlength="80" required></label>
      <label>Telefone<input name="phone" maxlength="30" inputmode="tel"></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="14" required placeholder="0,00"></label>
      <label>Prazo (dias)<input name="days" inputmode="numeric" maxlength="4"></label>
      <label>Garantia (meses)<input name="warranty_months" inputmode="numeric" maxlength="3"></label>
      <label>Forma de pagar<input name="payment" maxlength="80" placeholder="50% na entrada, 50% no fim"></label>
      <label>Observação<input name="note" maxlength="200" placeholder="O que está incluído"></label></div>
    <button class="pri" type="submit">Anotar</button></form>` : ''}
  ${canEdit ? html`<form method="post" action="/orcamentos-servico/${job.id}/apagar" data-confirm="Apagar este serviço e as propostas?"><button class="sm ghost" type="submit">Apagar o serviço</button></form>` : ''}`;
}

// ---------- 9. Reajuste em lote do preço de venda ----------

function adjustPage({ products, categories, category, rawPct, pct, mode, rows, canApply, last, saved, error }) {
  const changed = rows ? rows.filter((r) => r.changed) : [];
  const below = changed.filter((r) => r.belowCost);
  return html`<div class="top"><div><h1>Reajuste de preços em lote</h1>
    <p class="mute">Suba ou desça o preço de venda de uma categoria inteira de uma vez, com o arredondamento que a loja usa. Primeiro veja a prévia; nada muda até você aplicar.
      O último reajuste pode ser desfeito em até 7 dias.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="get" action="/precos-venda/reajuste" class="card stackform"><h2>Prévia</h2>
    <div class="grid2"><label>Categoria<select name="categoria"><option value="*">Todos os produtos com preço</option>
        ${categories.map((c) => html`<option value="${c}"${c === category ? html` selected` : ''}>${c || 'Sem categoria'}</option>`)}</select></label>
      <label>Reajuste (%)<input name="pct" maxlength="7" value="${rawPct}" required placeholder="5 ou −3"></label>
      <label>Arredondar<select name="arredondar">${Object.entries(ROUNDINGS).map(([k, v]) => html`<option value="${k}"${k === mode ? html` selected` : ''}>${v}</option>`)}</select></label></div>
    <button class="ghost" type="submit">Ver prévia</button></form>
  ${rows ? html`<div class="card"><h2>${changed.length ? `${plural(changed.length, 'preço muda', 'preços mudam')}` : 'Nenhum preço muda'}</h2>
    <p class="mute">${pct > 0 ? '+' : ''}${num(pct)}% em ${plural(products.length, 'produto', 'produtos')}${mode !== 'nenhum' ? `, ${ROUNDINGS[mode].toLowerCase()}` : ''}.</p>
    ${below.length ? html`<p class="error" role="alert">${plural(below.length, 'produto fica', 'produtos ficam')} abaixo do último custo: ${below.slice(0, 5).map((r) => r.product.name).join(', ')}${below.length > 5 ? '…' : ''}.</p>` : ''}
    <table class="stack"><thead><tr><th>Produto</th><th>Hoje</th><th>Novo</th><th>Margem</th></tr></thead><tbody>
      ${rows.slice(0, 300).map((r) => html`<tr><td data-l="Produto">${r.product.name}${r.product.category ? html`<br><span class="mute small">${r.product.category}</span>` : ''}</td>
        <td data-l="Hoje">${R(r.old)}</td><td data-l="Novo"><b>${R(r.next)}</b>${r.belowCost ? html` <span class="badge warn">abaixo do custo</span>` : ''}</td>
        <td data-l="Margem">${r.marginOld == null ? '—' : `${num(r.marginOld)}% → ${num(r.marginNew)}%`}</td></tr>`)}
    </tbody></table>
    ${changed.length && canApply ? html`<form method="post" action="/precos-venda/reajuste" data-confirm="Aplicar o reajuste em ${plural(changed.length, 'produto', 'produtos')}?">
      <input type="hidden" name="categoria" value="${category}"><input type="hidden" name="pct" value="${rawPct}"><input type="hidden" name="arredondar" value="${mode}">
      <button class="pri" type="submit">Aplicar o reajuste</button></form>
      <p class="hint">As etiquetas e a tabela de preços para clientes passam a mostrar os preços novos. Confira a gôndola depois.</p>`
    : changed.length ? html`<p class="hint">Só o dono da conta ou quem aprova compras aplica o reajuste.</p>` : ''}</div>` : ''}
  ${last ? html`<div class="card"><h2>Último reajuste</h2>
    <p class="mute">${last.pct > 0 ? '+' : ''}${num(last.pct)}% em ${last.label}, ${plural(last.changes.length, 'produto', 'produtos')}, por ${last.created_by || '—'}.${last.undone_at ? ' Desfeito.' : ''}</p>
    ${last.canUndo && canApply ? html`<form method="post" action="/precos-venda/reajuste/${last.id}/desfazer" data-confirm="Voltar os preços de antes deste reajuste?">
      <button class="sm ghost" type="submit">Desfazer</button></form>
      <p class="hint">Desfazer volta o preço antigo só dos produtos que ainda estão com o preço do reajuste.</p>` : ''}</div>` : ''}`;
}

// ---------- 10. Fechamento do caixa ----------

function closingPage({ day, today, hasStore, row, expenses, prev, result, month, monthKey, canEdit, saved, error }) {
  const v = (k) => (row ? centsToInput(row[k]) : '');
  return html`<div class="top"><div><h1>Fechamento do caixa</h1>
    <p class="mute">No fim do dia, conte o dinheiro da gaveta. O app soma o troco do começo e as vendas em dinheiro, tira as retiradas e as despesas pagas em dinheiro
      (as de Despesas do caixa entram sozinhas) e mostra se sobrou ou faltou.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/despesas">Despesas do caixa</a><a class="btn sm ghost" href="/vendas">Vendas do dia</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  <form method="get" action="/fechamento-caixa" class="card inline"><label class="grow">Dia<input type="date" name="dia" value="${day}" max="${today}"></label><button class="ghost" type="submit">Ver</button></form>
  ${result ? html`<div class="card"><h2>${brDay(day)}: ${result.status === 'certo' ? 'o caixa bateu' : result.status === 'sobra' ? `sobraram ${R(result.diff)}` : `faltaram ${R(-result.diff)}`}</h2>
    <p class="mute">Devia ter ${R(result.expected)} e foram contados ${R(row.counted_cents)}.${row.closed_by ? ` Fechado por ${row.closed_by}.` : ''}</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/fechamento-caixa" class="card stackform"><h2>${row ? 'Corrigir o fechamento' : 'Fechar o caixa'} de ${brDay(day)}</h2>
    <input type="hidden" name="day" value="${day}">
    <div class="grid2"><label>Troco no começo do dia<input name="opening" inputmode="decimal" maxlength="12" value="${row ? v('opening_cents') : (prev ? '' : '')}" placeholder="0,00"></label>
      <label>Vendas em dinheiro<input name="cash_sales" inputmode="decimal" maxlength="12" value="${v('cash_sales_cents')}" placeholder="0,00"></label>
      <label>Retiradas (sangria, depósito)<input name="withdrawals" inputmode="decimal" maxlength="12" value="${v('withdrawals_cents')}" placeholder="0,00"></label>
      <label>Dinheiro contado na gaveta<input name="counted" inputmode="decimal" maxlength="12" value="${v('counted_cents')}" required placeholder="0,00"></label>
      <label>Observação<input name="note" maxlength="200" value="${row ? row.note : ''}"></label></div>
    <p class="hint">Despesas pagas em dinheiro neste dia: ${R(expenses)}. Elas são descontadas do que devia ter.</p>
    <button class="pri" type="submit">Salvar</button></form>` : hasStore ? readOnly : ''}
  ${month.days ? html`<div class="card"><h2>${monthText(monthKey)}</h2>
    <p class="mute">${plural(month.days, 'dia fechado', 'dias fechados')}, ${month.right} ${month.right === 1 ? 'bateu' : 'bateram'}.${month.short ? ` Faltou ${R(-month.short)} ao todo.` : ''}${month.over ? ` Sobrou ${R(month.over)} ao todo.` : ''}</p>
    <table class="stack"><thead><tr><th>Dia</th><th>Devia ter</th><th>Contado</th><th>Diferença</th></tr></thead><tbody>
      ${month.results.map((r) => html`<tr><td data-l="Dia"><a href="/fechamento-caixa?dia=${r.row.day}">${shortDay(r.row.day)}</a></td><td data-l="Devia ter">${R(r.expected)}</td>
        <td data-l="Contado">${R(r.row.counted_cents)}</td>
        <td data-l="Diferença">${r.status === 'certo' ? html`<span class="badge ok">bateu</span>` : html`<span class="badge warn">${r.diff > 0 ? '+' : '−'}${R(Math.abs(r.diff))}</span>`}</td></tr>`)}
    </tbody></table></div>` : ''}`;
}

module.exports = {
  returnsPage, consignmentPage, complaintsPage, vouchersPage, voucherPage, shelfCheckPage, storeDocsPage, utilitiesPage, jobsPage, jobPage, adjustPage, closingPage,
};
