'use strict';

// Telas da décima segunda rodada: cheques emitidos, comodato de equipamentos, datas comerciais, ficha técnica, embalagem e
// medida dos produtos (custo por unidade e preço por quilo ou litro), cobertura do estoque, estoque mínimo sugerido, tabela de
// preços para clientes e margem por categoria.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { waLink } = require('../core/whatsapp');
const { plural, errorBox } = require('./helpers');
const { CHEQUE_STATUS, CONTENT_UNITS, contentText, perMeasureText } = require('../core/counter');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: n >= 10 ? 0 : 2 });
const qtyInput = (n) => (n == null ? '' : num(Math.round(n * 1000) / 1000));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const inDaysText = (n) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : n < 0 ? `há ${-n} ${-n === 1 ? 'dia' : 'dias'}` : `em ${n} dias`);
const daysBtns = (base, list, current, label = (d) => `${d} dias`, param = 'dias') => list.map((d) => html`<a class="btn sm${d === current ? '' : ' ghost'}"
  href="${base}?${param}=${d}"${d === current ? html` aria-current="page"` : ''}>${label(d)}</a>`);

// ---------- 1. Cheques emitidos ----------

function chequeRow(c, { canEdit, canDelete, today, suppliers }) {
  const supplier = c.supplier_id ? suppliers.get(c.supplier_id) : null;
  const late = c.status === 'aberto' && c.good_for < today;
  return html`<div class="sup${late ? ' late' : ''}" id="cheque-${c.id}">
    <div class="t"><div><b>${R(c.amount_cents)}</b> para <b>${supplier ? supplier.name : c.payee}</b>
      <div class="mute small">${c.number ? `nº ${c.number}` : 'sem número'}${c.bank ? ` · ${c.bank}` : ''} · emitido em ${brDay(c.issued_on)} · bom para <b>${brDay(c.good_for)}</b>${c.status === 'aberto' ? ` (${inDaysText(Math.round((Date.parse(c.good_for) - Date.parse(today)) / 86400000))})` : ''}</div>
      ${c.note ? html`<div class="mute small">${c.note}</div>` : ''}
      ${c.payable_id ? html`<div class="mute small">Pagou uma conta de <a href="/contas#conta-${c.payable_id}">A pagar</a>.</div>` : ''}
      ${late ? html`<div class="hint">A data já passou: confira no extrato se compensou e marque.</div>` : ''}</div>
      <span class="badge${c.status === 'compensado' ? ' ok' : c.status === 'devolvido' ? ' new' : c.status === 'aberto' && late ? ' warn' : ''}">${CHEQUE_STATUS[c.status]}${c.status_on && c.status !== 'aberto' ? ` em ${shortDay(c.status_on)}` : ''}</span></div>
    ${canEdit ? html`<div class="acts">${c.status === 'aberto' ? html`
      <form method="post" action="/cheques/${c.id}/situacao" class="inline"><input type="hidden" name="status" value="compensado"><button class="sm" type="submit">Compensou</button></form>
      <form method="post" action="/cheques/${c.id}/situacao" class="inline"><input type="hidden" name="status" value="devolvido"><button class="sm ghost" type="submit" data-confirm="Marcar o cheque como devolvido pelo banco?">Voltou</button></form>
      <form method="post" action="/cheques/${c.id}/situacao" class="inline"><input type="hidden" name="status" value="cancelado"><button class="sm ghost" type="submit" data-confirm="Cancelar este cheque?">Cancelar</button></form>`
    : html`<form method="post" action="/cheques/${c.id}/situacao" class="inline"><input type="hidden" name="status" value="aberto"><button class="sm ghost" type="submit">Voltar para a compensar</button></form>`}
      ${canDelete ? html`<form method="post" action="/cheques/${c.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar este cheque da lista?">Apagar</button></form>` : ''}</div>` : ''}
  </div>`;
}

function chequesPage({ summary, closed, suppliers, supplierList, today, canEdit, canDelete, storeName, saved, error }) {
  const opts = { canEdit, canDelete, today, suppliers };
  return html`<div class="top"><div><h1>Cheques emitidos${storeName ? html` <span class="mute">· ${storeName}</span>` : ''}</h1>
    <p class="mute">Os cheques que a loja deu, à vista ou para depois (pré-datados). A lista mostra quanto ainda vai sair da conta em cada semana, para
      não ser pego de surpresa. Quando o cheque compensar, marque. O Cota Fácil não fala com o banco: confira no extrato.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">A compensar</span><b class="big">${R(summary.totalOpen)}</b><span class="mute small">${plural(summary.open.length, 'cheque', 'cheques')}</span></div>
    ${summary.weeks.map((w, i) => html`<div class="card"><span class="lab">${i === 0 ? 'Até ' : ''}${shortDay(i === 0 ? w.to : w.from)}${i === 0 ? '' : ` a ${shortDay(w.to)}`}</span>
      <b class="big">${R(w.total)}</b><span class="mute small">${plural(w.count, 'cheque', 'cheques')}${i === 0 && summary.past.length ? `, ${summary.past.length} com data passada` : ''}</span></div>`)}
  </div>
  ${summary.later ? html`<p class="hint">Depois dessas 4 semanas ainda há ${R(summary.later)} em cheques para compensar.</p>` : ''}
  <div class="grid2"><div class="card"><h2>A compensar</h2>
    ${summary.open.length ? summary.open.map((c) => chequeRow(c, opts)) : html`<p class="mute">Nenhum cheque esperando compensar.</p>`}
    ${closed.length ? html`<h2>Últimos resolvidos</h2>${closed.map((c) => chequeRow(c, opts))}` : ''}</div>
  <aside>${canEdit ? html`<form method="post" action="/cheques" class="card stackform"><h2>Anotar cheque</h2>
      ${supplierList.length ? html`<label>Fornecedor<select name="supplier_id"><option value="">Outro (escrever abaixo)</option>
        ${supplierList.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>` : ''}
      <label>Para quem <span class="mute small">(se não for um fornecedor da lista)</span><input name="payee" maxlength="80"></label>
      <label>Valor (R$)<input name="amount" inputmode="decimal" maxlength="14" required></label>
      <div class="two tight"><label>Número<input name="number" inputmode="numeric" maxlength="20"></label><label>Banco<input name="bank" maxlength="40"></label></div>
      <div class="two tight"><label>Emitido em<input type="date" name="issued_on" value="${today}" max="${today}"></label>
        <label>Bom para<input type="date" name="good_for" value="${today}" required></label></div>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="120" placeholder="Ex.: nota 1234"></label>
      <button class="pri" type="submit">Anotar cheque</button>
      <p class="hint">Pagou uma conta de A pagar com cheque? Use “Pagar com cheque” na própria conta: ela é marcada como paga e o cheque entra aqui.</p></form>` : readOnly}</aside></div>`;
}

function payWithCheque(p, { canEdit, today }) {
  if (!canEdit || p.paid_at) return '';
  return html`<details><summary>Pagar com cheque</summary>
    <form method="post" action="/contas/${p.id}/cheque" class="two tight">
      <label>Bom para<input type="date" name="good_for" value="${p.due_on >= today ? p.due_on : today}" required></label>
      <label>Número<input name="number" inputmode="numeric" maxlength="20"></label>
      <label>Banco<input name="bank" maxlength="40"></label>
      <button class="ghost" type="submit">Pagar ${R(p.amount_cents)} com cheque</button></form></details>`;
}

// ---------- 2. Comodato de equipamentos ----------

const LOAN_BADGE = { vencido: ['new', 'contrato vencido'], vence: ['warn', 'contrato acabando'], ativo: ['ok', 'na loja'], devolvido: ['', 'devolvido'] };

function loanRow(r, { canEdit, showSupplier = true, suppliers = new Map() }) {
  const l = r.loan;
  const [cls, label] = LOAN_BADGE[r.status];
  return html`<div class="sup${r.status === 'vencido' ? ' late' : ''}" id="comodato-${l.id}">
    <div class="t"><div><b>${l.name}</b>${l.tag ? html` <span class="mute small">patrimônio ${l.tag}</span>` : ''}
      ${showSupplier ? html`<div class="mute small"><a href="/fornecedores/${l.supplier_id}">${(suppliers.get(l.supplier_id) || {}).name || 'Fornecedor'}</a></div>` : ''}
      <div class="mute small">na loja desde ${brDay(l.started_on)}${l.ends_on ? ` · contrato até ${brDay(l.ends_on)}${r.daysLeft != null && !l.returned_on ? ` (${r.daysLeft < 0 ? `venceu ${inDaysText(r.daysLeft)}` : `acaba ${inDaysText(r.daysLeft)}`})` : ''}` : ' · sem data de fim'}${l.returned_on ? ` · devolvido em ${brDay(l.returned_on)}` : ''}</div>
      ${l.terms ? html`<div class="small">Condição: ${l.terms}</div>` : ''}${l.note ? html`<div class="mute small">${l.note}</div>` : ''}</div>
      <span class="badge ${cls}">${label}</span></div>
    ${canEdit ? html`<div class="acts">${l.returned_on ? '' : html`<form method="post" action="/comodato/${l.id}/devolver" class="inline"><button class="sm ghost" type="submit" data-confirm="Marcar ${l.name} como devolvido hoje?">Devolvido hoje</button></form>`}
      <form method="post" action="/comodato/${l.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar ${l.name} da lista?">Apagar</button></form></div>` : ''}
  </div>`;
}

function loanForm({ suppliers, today, fixedSupplier = null }) {
  return html`<form method="post" action="/comodato" class="${fixedSupplier ? 'two tight' : 'card stackform'}">${fixedSupplier ? '' : html`<h2>Anotar equipamento</h2>`}
    ${fixedSupplier ? html`<input type="hidden" name="supplier_id" value="${fixedSupplier.id}"><input type="hidden" name="volta" value="ficha">`
    : html`<label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>`}
    <label>Equipamento<input name="name" maxlength="80" required placeholder="Ex.: freezer horizontal, expositor de sorvete"></label>
    <label>Patrimônio ou número de série<input name="tag" maxlength="40"></label>
    <div class="two tight"><label>Chegou em<input type="date" name="started_on" value="${today}" max="${today}"></label>
      <label>Contrato até <span class="mute small">(opcional)</span><input type="date" name="ends_on"></label></div>
    <label>Condição <span class="mute small">(opcional)</span><input name="terms" maxlength="160" placeholder="Ex.: comprar 20 caixas por mês, só produtos da marca"></label>
    <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="120"></label>
    <button class="${fixedSupplier ? 'ghost' : 'pri'}" type="submit">Anotar equipamento</button></form>`;
}

function loansPage({ rows, suppliers, supplierList, today, canEdit, saved, error }) {
  const atShop = rows.filter((r) => r.status !== 'devolvido');
  const returned = rows.filter((r) => r.status === 'devolvido');
  const late = atShop.filter((r) => r.status === 'vencido' || r.status === 'vence').length;
  return html`<div class="top"><div><h1>Equipamentos em comodato</h1>
    <p class="mute">Freezers, expositores, chopeiras e outros equipamentos que o fornecedor deixou na loja emprestados. Guarde o patrimônio, até quando
      vai o contrato e o que foi combinado (compra mínima, só produtos da marca), para não ter surpresa quando o fornecedor vier buscar ou cobrar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/vasilhames">Vasilhames</a><a class="btn sm ghost" href="/equipamentos">Equipamentos da loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${late ? html`<p class="hint">${plural(late, 'contrato vencido ou acabando nos próximos 30 dias', 'contratos vencidos ou acabando nos próximos 30 dias')}.</p>` : ''}
  <div class="grid2"><div class="card"><h2>Na loja</h2>
    ${atShop.length ? atShop.map((r) => loanRow(r, { canEdit, suppliers })) : html`<p class="mute">Nenhum equipamento em comodato anotado.</p>`}
    ${returned.length ? html`<details><summary>Devolvidos (${returned.length})</summary>${returned.map((r) => loanRow(r, { canEdit, suppliers }))}</details>` : ''}</div>
  <aside>${canEdit ? (supplierList.length ? loanForm({ suppliers: supplierList, today }) : html`<div class="card"><p class="mute">Cadastre o fornecedor primeiro, em Fornecedores.</p></div>`) : readOnly}</aside></div>`;
}

function supplierLoans({ supplier, rows, canEdit, today, error }) {
  if (!rows.length && !canEdit) return '';
  return html`<div class="card" id="comodato"><h2>Equipamentos em comodato</h2>
    ${error ? errorBox('Escreva o nome do equipamento. O fim do contrato, se tiver, vem depois da chegada.') : ''}
    ${rows.length ? rows.map((r) => loanRow(r, { canEdit, showSupplier: false })) : html`<p class="mute">Nenhum equipamento deste fornecedor na loja.</p>`}
    ${canEdit ? html`<details><summary>Anotar equipamento</summary>${loanForm({ today, fixedSupplier: supplier })}</details>` : ''}</div>`;
}

// ---------- 3. Datas comerciais ----------

function datesPage({ dates, current, rows, windowDays, canQuote, error }) {
  return html`<div class="top"><div><h1>Datas comerciais</h1>
    <p class="mute">As próximas datas de venda forte. Para cada uma, o que a loja comprou nos ${windowDays} dias antes da mesma data no ano passado, comparado com o
      que costumava comprar. Marque o que quer garantir e crie a cotação com antecedência: nenhum fornecedor é chamado sem você.</p></div></div>
  ${error ? errorBox(error) : ''}
  <div class="card"><ul class="qlist">${dates.map((d) => html`<li class="qrow"><a href="/datas-comerciais?data=${d.key}"${current && current.key === d.key ? html` aria-current="page"` : ''}><b>${d.name}</b></a>
    <span class="mute">${brDay(d.day)} · ${d.daysLeft === 0 ? 'é hoje' : `faltam ${plural(d.daysLeft, 'dia', 'dias')}`}</span>
    ${d.daysLeft <= 30 ? html`<span class="badge warn">perto</span>` : ''}</li>`)}</ul></div>
  ${current ? html`<form method="post" action="/datas-comerciais/cotacao" class="card"><input type="hidden" name="data" value="${current.key}">
    <h2>${current.name}: o que foi comprado antes de ${brDay(current.lastYear)}</h2>
    ${rows.length ? html`<table class="stack"><thead><tr><th></th><th>Produto</th><th>Comprado nos ${windowDays} dias antes</th><th>Normal</th></tr></thead><tbody>
      ${rows.slice(0, 80).map((r) => html`<tr><td>${canQuote && r.product ? html`<input type="checkbox" name="sel" value="${r.product.id}"${r.extraPct == null || r.extraPct >= 20 ? ' checked' : ''} aria-label="Cotar ${r.name}">` : ''}</td>
        <td data-l="Produto"><b>${r.name}</b><br><span class="mute small">${r.unit}${r.product ? '' : ' · não está mais na lista de produtos'}</span></td>
        <td data-l="Comprado"><b>${qtyText(r.qty)} ${r.unit}</b><br><span class="mute small">${R(r.spent)}</span></td>
        <td data-l="Normal">${r.normal != null ? html`${qtyText(r.normal)} ${r.unit}<br><span class="small${r.extraPct >= 20 ? ' up' : ' mute'}">${r.extraPct > 0 ? '+' : ''}${num(r.extraPct)}%</span>` : html`<span class="mute small">sem compra antes</span>`}</td></tr>`)}</tbody></table>
      ${canQuote ? html`<button class="pri" type="submit">Criar cotação com os marcados</button>
        <p class="hint">A quantidade da cotação é a comprada no ano passado, nessa época. Ajuste antes de chamar os fornecedores.</p>`
        : html`<p class="hint">Para criar a cotação, escolha uma loja e tenha acesso de edição.</p>`}`
    : html`<p class="mute">Não há compras registradas nos ${windowDays} dias antes de ${brDay(current.lastYear)}. O histórico começa a contar nas cotações encerradas e nas notas importadas.</p>`}</form>` : ''}`;
}

// ---------- 4. Ficha técnica ----------

function recipesPage({ recipes, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Fichas técnicas</h1>
    <p class="mute">Para o que a loja produz: pão, bolo, salgado, marmita, sanduíche. Cada ficha soma os ingredientes pelo último preço pago e mostra o custo
      de cada unidade, o preço sugerido e a margem. Quando um ingrediente sobe, o custo da ficha acompanha.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos/embalagem">Embalagem e medida</a><a class="btn sm ghost" href="/producao">Compra pela produção</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><div class="card">
    ${recipes.length ? html`<table class="stack"><thead><tr><th>Ficha</th><th>Custo por unidade</th><th>Venda</th><th>Margem</th></tr></thead><tbody>
      ${recipes.map((r) => html`<tr><td data-l="Ficha"><a href="/fichas/${r.recipe.id}"><b>${r.recipe.name}</b></a><br><span class="mute small">rende ${qtyText(r.recipe.yield_qty)} ${r.recipe.yield_unit}${r.cost.problems ? ` · ${plural(r.cost.problems, 'ingrediente sem custo', 'ingredientes sem custo')}` : ''}</span></td>
        <td data-l="Custo">${R(r.cost.perUnit)}${r.cost.changePct != null ? html`<br><span class="small${r.cost.changePct > 0 ? ' up' : ' ok'}">${r.cost.changePct > 0 ? '+' : ''}${num(r.cost.changePct)}% desde ${shortDay(String(r.recipe.saved_at || '').slice(0, 10))}</span>` : ''}</td>
        <td data-l="Venda">${r.recipe.sale_cents ? R(r.recipe.sale_cents) : html`<span class="mute">sugerido ${r.cost.suggested ? R(r.cost.suggested) : '—'}</span>`}</td>
        <td data-l="Margem">${r.cost.belowCost ? html`<span class="up">abaixo do custo</span>` : pctText(r.cost.margin)}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhuma ficha técnica ainda.</p>`}</div>
  <aside>${canEdit ? html`<form method="post" action="/fichas" class="card stackform"><h2>Nova ficha</h2>
    <label>Nome<input name="name" maxlength="80" required placeholder="Ex.: Pão de queijo"></label>
    <div class="two tight"><label>Rende<input name="yield_qty" inputmode="decimal" maxlength="10" value="1" required></label>
      <label>Unidade<input name="yield_unit" maxlength="20" value="unidade"></label></div>
    <button class="pri" type="submit">Criar e pôr os ingredientes</button></form>` : readOnly}</aside></div>`;
}

function recipePage({ recipe, cost, products, canEdit, saved, error }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<p><a href="/fichas">← Fichas técnicas</a></p>
  <div class="top"><div><h1>${recipe.name}</h1>
    <p class="mute">Rende ${qtyText(recipe.yield_qty)} ${recipe.yield_unit}. Custo pelo último preço pago de cada ingrediente.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Custo da receita</span><b class="big">${R(cost.total)}</b><span class="mute small">ingredientes ${R(cost.ingredients)}${recipe.other_cents ? ` + outros ${R(recipe.other_cents)}` : ''}</span></div>
    <div class="card"><span class="lab">Custo por ${recipe.yield_unit}</span><b class="big">${R(cost.perUnit)}</b>
      <span class="mute small">${cost.changePct != null ? html`<span class="${cost.changePct > 0 ? 'up' : 'ok'}">${cost.changePct > 0 ? '+' : ''}${num(cost.changePct)}%</span> desde ${brDay(String(recipe.saved_at || '').slice(0, 10))} (${R(recipe.saved_cost_cents)})` : 'custo de hoje'}</span></div>
    <div class="card"><span class="lab">Preço sugerido</span><b class="big">${cost.suggested ? R(cost.suggested) : '—'}</b><span class="mute small">custo + ${num(cost.pct)}%</span></div>
    <div class="card"><span class="lab">Margem no preço de venda</span><b class="big${cost.belowCost ? ' up' : ''}">${recipe.sale_cents ? pctText(cost.margin) : '—'}</b>
      <span class="mute small">${recipe.sale_cents ? `vendendo a ${R(recipe.sale_cents)}` : 'sem preço de venda'}</span></div>
  </div>
  ${cost.problems ? html`<p class="hint">${plural(cost.problems, 'ingrediente ficou fora da conta', 'ingredientes ficaram fora da conta')}: sem compra registrada ou com uma unidade que não combina com o conteúdo do produto (veja Embalagem e medida).</p>` : ''}
  <div class="grid2"><div class="card"><h2>Ingredientes</h2>
    ${cost.lines.length ? html`<table class="stack"><thead><tr><th>Ingrediente</th><th>Quantidade</th><th>Custo</th><th></th></tr></thead><tbody>
      ${cost.lines.map((l) => html`<tr><td data-l="Ingrediente"><b>${l.product ? l.product.name : 'Produto apagado'}</b>${l.price != null ? html`<br><span class="mute small">${R(l.price)} por ${l.product.unit}${contentText(l.product) ? ` de ${contentText(l.product)}` : ''}</span>` : ''}</td>
        <td data-l="Quantidade">${qtyText(l.item.qty)} ${l.item.qty_unit || (l.product ? l.product.unit : '')}</td>
        <td data-l="Custo">${l.cost != null ? R(l.cost) : html`<span class="up">${l.missing ? 'sem preço' : 'unidade não combina'}</span>`}</td>
        <td>${canEdit ? html`<form method="post" action="/fichas/${recipe.id}/itens/${l.item.id}/apagar" class="inline"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Ponha os ingredientes ao lado.</p>`}
    ${canEdit && cost.perUnit > 0 ? html`<form method="post" action="/fichas/${recipe.id}/custo" class="inline"><button class="sm ghost" type="submit">Guardar o custo de hoje para comparar depois</button></form>` : ''}
  </div>
  <aside>${canEdit ? html`<form method="post" action="/fichas/${recipe.id}/itens" class="card stackform"><h2>Pôr ingrediente</h2>
      ${products.length ? html`<label>Produto<select name="product_id" required><option value="">Escolha</option>
        ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit}${contentText(p) ? ` de ${contentText(p)}` : ''})</option>`)}</select></label>
      <div class="two tight"><label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required></label>
        <label>Em<select name="qty_unit"><option value="">na unidade do produto</option>${CONTENT_UNITS.map((u) => html`<option value="${u}">${u}</option>`)}</select></label></div>
      <p class="hint">Em g, kg, ml ou litro, o produto precisa ter o conteúdo anotado em Embalagem e medida (por exemplo, saco de farinha com 5 kg).</p>
      <button class="pri" type="submit">Pôr ingrediente</button>` : html`<p class="mute">A lista de produtos ainda está vazia.</p>`}</form>` : ''}
    <form method="post" action="/fichas/${recipe.id}" class="card stackform"><h2>Dados da ficha</h2>
      <label>Nome<input name="name" maxlength="80" value="${recipe.name}" required${dis}></label>
      <div class="two tight"><label>Rende<input name="yield_qty" inputmode="decimal" maxlength="10" value="${qtyInput(recipe.yield_qty)}" required${dis}></label>
        <label>Unidade<input name="yield_unit" maxlength="20" value="${recipe.yield_unit}"${dis}></label></div>
      <label>Outros custos da receita (R$) <span class="mute small">gás, embalagem, energia</span><input name="other" inputmode="decimal" maxlength="12" value="${recipe.other_cents ? centsToInput(recipe.other_cents) : ''}"${dis}></label>
      <div class="two tight"><label>Acréscimo (%)<input name="markup" inputmode="decimal" maxlength="6" value="${recipe.markup_pct != null ? num(recipe.markup_pct) : ''}" placeholder="o da conta"${dis}></label>
        <label>Preço de venda (R$)<input name="sale" inputmode="decimal" maxlength="12" value="${recipe.sale_cents ? centsToInput(recipe.sale_cents) : ''}"${dis}></label></div>
      <label>Modo de fazer ou observação<textarea name="note" maxlength="1000" rows="3"${dis}>${recipe.note}</textarea></label>
      ${canEdit ? html`<button class="ghost" type="submit">Salvar</button>` : ''}</form>
    ${canEdit ? html`<form method="post" action="/fichas/${recipe.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar a ficha ${recipe.name}?">Apagar ficha</button></form>` : ''}
  </aside></div>`;
}

// ---------- 5 e 6. Embalagem e medida ----------

function packPage({ rows, canEdit, saved, error, query }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Embalagem e medida</h1>
    <p class="mute">Duas informações por produto. <b>Unidades na embalagem de compra:</b> quando você compra a caixa com 12 e vende cada unidade, ponha 12; o custo
      em Preços de venda, Ofertas e Margem passa a ser o de cada unidade. <b>Conteúdo da unidade vendida:</b> 500 g, 2 litro; as etiquetas, os cartazes e a tabela
      para clientes mostram o preço por quilo ou por litro.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="get" action="/produtos/embalagem" class="inline"><label class="grow">Buscar produto<input name="q" value="${query}" maxlength="60"></label><button class="ghost" type="submit">Buscar</button></form>
  ${rows.length ? html`<form method="post" action="/produtos/embalagem" class="card">
    <table class="stack"><thead><tr><th>Produto</th><th>Unidades na embalagem</th><th>Conteúdo de cada unidade</th><th>Custo por unidade</th></tr></thead><tbody>
    ${rows.map((r) => {
      const p = r.product;
      return html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">comprado por ${p.unit}${r.cost != null ? ` a ${R(r.cost)}` : ''}</span><input type="hidden" name="ids" value="${p.id}"></td>
      <td data-l="Unidades"><input name="pack_${p.id}" inputmode="decimal" maxlength="8" value="${qtyInput(p.pack_qty)}" placeholder="1" aria-label="Unidades na embalagem de ${p.name}"${dis}></td>
      <td data-l="Conteúdo"><span class="two tight"><input name="cq_${p.id}" inputmode="decimal" maxlength="8" value="${qtyInput(p.content_qty)}" aria-label="Conteúdo de ${p.name}"${dis}>
        <select name="cu_${p.id}" aria-label="Unidade do conteúdo de ${p.name}"${dis}><option value="">—</option>${CONTENT_UNITS.map((u) => html`<option${p.content_unit === u ? ' selected' : ''}>${u}</option>`)}</select></span></td>
      <td data-l="Custo por unidade">${r.unitCost != null ? html`${R(r.unitCost)}${p.sale_cents ? html`<br><span class="mute small">venda ${R(p.sale_cents)}${perMeasureText(p, p.sale_cents) ? ` · ${perMeasureText(p, p.sale_cents)}` : ''}</span>` : ''}` : html`<span class="mute">sem compra</span>`}</td></tr>`;
    })}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Salvar</button>` : readOnly}
    <p class="hint">Unidades em branco ou 1: o custo é o próprio preço pago. Mostrando até 300 produtos; use a busca para achar os outros.</p></form>`
    : html`<div class="card"><p class="mute">${query ? 'Nenhum produto com esse nome.' : 'Sua lista de produtos ainda está vazia.'}</p></div>`}`;
}

// ---------- 7. Cobertura do estoque ----------

function coverageTable(list, { excess = false } = {}) {
  return html`<table class="stack"><thead><tr><th>Produto</th><th>Estoque</th><th>Consumo</th><th>Dura</th>${excess ? html`<th>Parado</th>` : ''}</tr></thead><tbody>
    ${list.slice(0, 100).map((r) => html`<tr><td data-l="Produto"><b>${r.product.name}</b>${r.product.category ? html`<br><span class="mute small">${r.product.category}</span>` : ''}</td>
      <td data-l="Estoque">${qtyText(r.stock)} ${r.product.unit}</td>
      <td data-l="Consumo">${qtyText(r.perWeek)} por semana</td>
      <td data-l="Dura"><b class="${r.group === 'acaba' ? 'up' : ''}">${r.days === 0 ? 'acaba hoje' : plural(r.days, 'dia', 'dias')}</b><br><span class="mute small">até ${brDay(r.endsOn)}</span></td>
      ${excess ? html`<td data-l="Parado">${r.excessValue ? R(r.excessValue) : '—'}<br><span class="mute small">${qtyText(r.excessQty)} ${r.product.unit} a mais</span></td>` : ''}</tr>`)}</tbody></table>`;
}

function coveragePage({ cov, excessDays }) {
  return html`<div class="top"><div><h1>Cobertura do estoque</h1>
    <p class="mute">Por quantos dias o estoque de cada produto dura, pelo consumo médio das suas compras. O que acaba em até 7 dias pede compra; o que dura mais
      de ${excessDays} dias é dinheiro parado na prateleira. Vale para os produtos com estoque anotado em Produtos ou na contagem.</p></div>
    <div class="acts end">${daysBtns('/cobertura', [30, 60, 90], excessDays, (d) => `Excesso: ${d} dias`)}<a class="btn sm ghost" href="/reposicao">Reposição</a></div></div>
  <div class="kpis">
    <div class="card"><span class="lab">Acabam em até 7 dias</span><b class="big${cov.ends.length ? ' up' : ''}">${cov.ends.length}</b><span class="mute small">produtos</span></div>
    <div class="card"><span class="lab">Mais de ${excessDays} dias de estoque</span><b class="big">${cov.excess.length}</b><span class="mute small">${R(cov.excessValue)} parados a mais</span></div>
    <div class="card"><span class="lab">Sem consumo medido</span><b class="big">${cov.noData}</b><span class="mute small">precisam de 2 compras em dias diferentes</span></div>
  </div>
  <div class="card"><h2>Acabam em até 7 dias</h2>${cov.ends.length ? coverageTable(cov.ends) : html`<p class="mute">Nenhum produto com estoque para menos de uma semana.</p>`}</div>
  <div class="card"><h2>Estoque para mais de ${excessDays} dias</h2>${cov.excess.length ? html`${coverageTable(cov.excess, { excess: true })}
    <p class="hint">“Parado” é o que passa de ${excessDays} dias de consumo, pelo último preço pago. Antes de comprar de novo, vale esperar baixar.</p>` : html`<p class="mute">Nenhum produto com estoque demais.</p>`}</div>
  ${cov.normal.length ? html`<details class="card"><summary>No ponto (${cov.normal.length})</summary>${coverageTable(cov.normal)}</details>` : ''}`;
}

// ---------- 8. Estoque mínimo sugerido ----------

function minPage({ rows, leadDays, safetyPct, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Estoque mínimo sugerido</h1>
    <p class="mute">O mínimo de cada produto pelo que a loja consome: o consumo dos dias até a mercadoria chegar, mais ${safetyPct}% de folga. Quando o estoque chega
      no mínimo, o produto aparece em Reposição. Marque os que quer usar: nada muda sem você salvar.</p></div>
    <div class="acts end">${daysBtns('/minimo-sugerido', [3, 7, 14], leadDays, (d) => `Chega em ${d} dias`)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<form method="post" action="/minimo-sugerido" class="card"><input type="hidden" name="dias" value="${leadDays}">
    <table class="stack"><thead><tr><th></th><th>Produto</th><th>Consumo</th><th>Mínimo hoje</th><th>Sugerido</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td>${canEdit && r.changed ? html`<input type="checkbox" name="sel" value="${r.product.id}"${r.current == null ? ' checked' : ''} aria-label="Usar o mínimo sugerido de ${r.product.name}">` : ''}</td>
      <td data-l="Produto"><b>${r.product.name}</b><br><span class="mute small">${r.product.unit}</span></td>
      <td data-l="Consumo">${qtyText(r.perWeek)} por semana</td>
      <td data-l="Mínimo hoje">${r.current != null ? qtyText(r.current) : html`<span class="mute">sem mínimo</span>`}</td>
      <td data-l="Sugerido"><b>${qtyText(r.suggested)}</b>${r.changed ? '' : html`<br><span class="mute small">já é o de hoje</span>`}</td></tr>`)}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Usar o sugerido nos marcados</button>` : readOnly}</form>`
    : html`<div class="card"><p class="mute">Ainda não há compras suficientes. Cada produto precisa de pelo menos 2 compras em dias diferentes nos últimos 120 dias.</p></div>`}`;
}

// ---------- 9. Tabela de preços para clientes ----------

function customerPricesPage({ groups, categories, category, text, total, note }) {
  return html`<div class="top"><div><h1>Tabela de preços para clientes</h1>
    <p class="mute">Os preços de venda da loja, com as ofertas que valem hoje, prontos para mandar aos clientes pelo WhatsApp ou imprimir para o balcão.
      Quem manda é você: o WhatsApp abre com o texto e você escolhe para quem.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a><a class="btn sm ghost" href="/ofertas">Ofertas</a></div></div>
  <form method="get" action="/tabela-clientes" class="card two tight">
    <label>Categoria<select name="categoria"><option value="">Todas</option>${categories.map((c) => html`<option${c === category ? ' selected' : ''}>${c}</option>`)}</select></label>
    <label>Recado no começo <span class="mute small">(opcional)</span><input name="recado" maxlength="120" value="${note}" placeholder="Ex.: entregamos no bairro"></label>
    <button class="ghost" type="submit">Montar</button></form>
  ${total ? html`<div class="card"><h2>${plural(total, 'produto', 'produtos')}</h2>
    <textarea readonly rows="12" aria-label="Texto da tabela de preços">${text}</textarea>
    <div class="acts"><button class="sm" type="button" data-copy="${text}">Copiar texto</button>
      <a class="btn sm ghost" href="${waLink('', text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>
      <a class="btn sm ghost" href="/tabela-clientes/imprimir?categoria=${encodeURIComponent(category)}" target="_blank" rel="noopener">Versão para imprimir</a></div></div>
    ${groups.map((g) => html`<div class="card"><h2>${g.name}</h2><ul class="qlist">${g.rows.map((r) => html`<li class="qrow"><b>${r.product.name}</b>
      <span class="mute">${r.product.unit}${r.measure ? ` · ${r.measure}` : ''}</span>
      <span>${r.promo ? html`<s class="mute">${R(r.normal)}</s> <b>${R(r.price)}</b> <span class="badge warn">oferta até ${shortDay(r.promo.ends_on)}</span>` : html`<b>${R(r.price)}</b>`}</span></li>`)}</ul></div>`)}`
    : html`<div class="card"><p class="mute">Nenhum produto com preço de venda${category ? ' nesta categoria' : ''}. Ponha os preços em <a href="/precos-venda">Preços de venda</a>.</p></div>`}`;
}

function customerPricesPrint({ groups, shop, today }) {
  return html`<p class="noprint"><a href="/tabela-clientes">← Voltar</a> <button class="pri" type="button" data-print>Imprimir</button></p>
  <div class="card"><h1>${shop}</h1><p class="mute">Preços de ${brDay(today)}. Sujeitos a alteração e enquanto durar o estoque.</p>
    ${groups.map((g) => html`<h2>${g.name}</h2><table><tbody>${g.rows.map((r) => html`<tr><td>${r.product.name} <span class="mute small">${r.product.unit}</span></td>
      <td class="num">${r.promo ? html`<b>${R(r.price)}</b> <span class="small">oferta até ${shortDay(r.promo.ends_on)}</span>` : R(r.price)}${r.measure ? html`<br><span class="mute small">${r.measure}</span>` : ''}</td></tr>`)}</tbody></table>`)}</div>`;
}

// ---------- 10. Margem por categoria ----------

function marginsPage({ cats, defaultPct }) {
  const priced = cats.reduce((s, c) => s + c.count, 0);
  return html`<div class="top"><div><h1>Margem por categoria</h1>
    <p class="mute">A margem de cada categoria pelos preços de venda e o último custo de cada produto (por unidade vendida, quando a embalagem está anotada).
      Margem é quanto do preço de venda sobra depois do custo. A margem desejada vem do acréscimo da categoria (o padrão da conta é ${num(defaultPct)}%).</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a><a class="btn sm ghost" href="/produtos/embalagem">Embalagem e medida</a></div></div>
  ${cats.length ? html`<div class="card"><table class="stack"><thead><tr><th>Categoria</th><th>Margem média</th><th>Desejada</th><th>Atenção</th></tr></thead><tbody>
    ${cats.map((c) => html`<tr><td data-l="Categoria"><b>${c.name}</b><br><span class="mute small">${plural(c.count, 'produto com custo e preço', 'produtos com custo e preço')}</span></td>
      <td data-l="Margem média"><b class="${c.avg != null && c.avg < c.wantMargin ? 'up' : ''}">${pctText(c.avg)}</b>${c.worst ? html`<br><span class="mute small">menor: ${c.worst.product.name}, ${pctText(c.worst.margin)}</span>` : ''}</td>
      <td data-l="Desejada">${pctText(c.wantMargin)}<br><span class="mute small">acréscimo de ${num(c.pct)}%</span></td>
      <td data-l="Atenção">${[c.belowCost ? `${c.belowCost} abaixo do custo` : '', c.low ? `${c.low} abaixo do acréscimo` : '', c.noSale ? `${c.noSale} sem preço de venda` : '', c.noCost ? `${c.noCost} sem compra` : ''].filter(Boolean).join(' · ') || 'tudo certo'}</td></tr>`)}</tbody></table>
    <p class="hint">${plural(priced, 'produto entra', 'produtos entram')} na conta. Para corrigir um preço, vá a Preços de venda.</p></div>`
    : html`<div class="card"><p class="mute">Nenhum produto com compra ou preço de venda ainda.</p></div>`}`;
}

module.exports = {
  chequesPage, payWithCheque, loansPage, supplierLoans, datesPage, recipesPage, recipePage, packPage, coveragePage, minPage,
  customerPricesPage, customerPricesPrint, marginsPage,
};
