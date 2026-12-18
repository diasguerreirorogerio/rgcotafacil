'use strict';

// Telas da décima terceira rodada: compra pela produção, equipamentos da loja, ponto de equilíbrio, calculadora de preço,
// amostras de produtos, procura sem estoque, compras por loja, perdas por fornecedor, reajuste por fornecedor e substitutos.

const { html } = require('./html');
const { formatBRL: R, centsToInput, UNITS } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { SAMPLE_DECISIONS } = require('../core/workshop');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthText = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const signed = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${num(n)}%`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const qtyInput = (n) => (n == null ? '' : num(Math.round(n * 1000) / 1000));
const pctInput = (n) => (n == null ? '' : num(n));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const btns = (base, list, current, label, param, extra = '') => list.map((d) => html`<a class="btn sm${d === current ? '' : ' ghost'}"
  href="${base}?${param}=${d}${extra}"${d === current ? html` aria-current="page"` : ''}>${label(d)}</a>`);
const monthBtns = (base, current) => btns(base, [3, 6, 12], current, (m) => `${m} meses`, 'meses');
const unitOptions = (value = 'unidade') => UNITS.map((u) => html`<option${u === value ? html` selected` : ''}>${u}</option>`);
const stars = (n) => (n ? `${'★'.repeat(n)}${'☆'.repeat(5 - n)}` : '');

// ---------- 1. Compra pela produção ----------

function productionPage({ plans, result, useStock, canQuote, error }) {
  return html`<div class="top"><div><h1>Compra pela produção</h1>
    <p class="mute">Escreva quanto vai produzir de cada ficha técnica nos próximos dias. A conta soma os ingredientes de todas as fichas, tira o que já tem
      no estoque e mostra quanto comprar de cada produto, já na unidade em que ele é comprado.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fichas">Fichas técnicas</a></div></div>
  ${error ? errorBox(error) : ''}
  ${plans.length ? html`<form method="get" action="/producao" class="card"><input type="hidden" name="calc" value="1">
    <h2>O que vai produzir</h2>
    <table class="stack"><thead><tr><th>Ficha</th><th>Rende</th><th>Quanto vai produzir</th></tr></thead><tbody>
      ${plans.map((p) => html`<tr><td data-l="Ficha"><a href="/fichas/${p.recipe.id}"><b>${p.recipe.name}</b></a></td>
        <td data-l="Rende">${qtyText(p.recipe.yield_qty)} ${p.recipe.yield_unit}</td>
        <td data-l="Produzir"><input name="make_${p.recipe.id}" inputmode="decimal" maxlength="10" value="${qtyInput(p.make)}" aria-label="Quanto vai produzir de ${p.recipe.name}" placeholder="0"> ${p.recipe.yield_unit}</td></tr>`)}
    </tbody></table>
    <label class="check"><input type="checkbox" name="estoque" value="1"${useStock ? ' checked' : ''}> Tirar o que já tem no estoque</label>
    <button class="pri" type="submit">Calcular os ingredientes</button></form>`
    : html`<div class="card"><p class="mute">Ainda não há fichas técnicas. Crie as receitas em <a href="/fichas">Fichas técnicas</a> e volte aqui.</p></div>`}
  ${result ? productionResult({ result, useStock, canQuote }) : ''}`;
}

function productionResult({ result, useStock, canQuote }) {
  const toBuy = result.rows.filter((r) => r.toBuy > 0).length;
  return html`<form method="post" action="/producao/cotacao" class="card" id="ingredientes"><h2>Ingredientes</h2>
    ${result.problems.length ? html`<p class="hint">${plural(result.problems.length, 'ingrediente ficou fora da conta', 'ingredientes ficaram fora da conta')}:
      ${result.problems.map((p, i) => html`${i ? ', ' : ''}${p.product.name} (${p.recipe.name})`)}. A unidade da ficha não combina com o conteúdo do produto: anote o conteúdo em
      <a href="/produtos/embalagem">Embalagem e medida</a>.</p>` : ''}
    ${result.rows.length ? html`<p class="mute">${toBuy ? plural(toBuy, 'produto precisa ser comprado', 'produtos precisam ser comprados') : 'O estoque já cobre a produção.'}</p>
      <table class="stack"><thead><tr><th></th><th>Produto</th><th>Vai gastar</th>${useStock ? html`<th>Estoque</th>` : ''}<th>Comprar</th></tr></thead><tbody>
      ${result.rows.map((r) => html`<tr><td>${canQuote ? html`<input type="checkbox" name="sel" value="${r.product.id}"${r.toBuy > 0 ? ' checked' : ''} aria-label="Cotar ${r.product.name}">` : ''}</td>
        <td data-l="Produto"><b>${r.product.name}</b><br><span class="mute small">${r.recipes.join(', ')}</span></td>
        <td data-l="Vai gastar">${qtyText(r.need)} ${r.product.unit}</td>
        ${useStock ? html`<td data-l="Estoque">${r.stock == null ? html`<span class="mute small">sem estoque anotado</span>` : `${qtyText(r.stock)} ${r.product.unit}`}</td>` : ''}
        <td data-l="Comprar">${canQuote ? html`<input name="qty_${r.product.id}" inputmode="decimal" maxlength="10" value="${qtyInput(r.toBuy)}" aria-label="Quanto comprar de ${r.product.name}"> ${r.product.unit}`
    : html`<b>${qtyText(r.toBuy)} ${r.product.unit}</b>`}</td></tr>`)}</tbody></table>
      ${canQuote ? html`<label>Nome da cotação <span class="mute small">(opcional)</span><input name="title" maxlength="80" placeholder="Produção"></label>
        <button class="pri" type="submit">Criar cotação com os marcados</button>
        <p class="hint">A cotação nasce sem chamar nenhum fornecedor. Quem manda o link é você.</p>`
    : html`<p class="hint">Para criar a cotação, escolha uma loja e tenha acesso de edição.</p>`}`
    : html`<p class="mute">As fichas escolhidas ainda não têm ingredientes.</p>`}</form>`;
}

// ---------- 2. Equipamentos da loja ----------

const SERVICE_BADGE = { atrasada: ['warn', 'manutenção atrasada'], perto: ['new', 'manutenção perto'], ok: ['ok', 'manutenção em dia'] };
const WARRANTY_BADGE = { vencida: ['', 'garantia vencida'], acaba: ['warn', 'garantia acabando'], ok: ['ok', 'na garantia'] };
const badge = (pair) => (pair ? html`<span class="badge${pair[0] ? ` ${pair[0]}` : ''}">${pair[1]}</span>` : '');

function assetForm({ asset = null, today, canEdit = true }) {
  const a = asset || {};
  const dis = canEdit ? '' : ' disabled';
  return html`<form method="post" action="${asset ? `/equipamentos/${asset.id}` : '/equipamentos'}" class="card stackform"><h2>${asset ? 'Dados do equipamento' : 'Anotar equipamento'}</h2>
    <label>Equipamento<input name="name" maxlength="80" required value="${a.name || ''}" placeholder="Ex.: balança, freezer, forno, ar-condicionado"${dis}></label>
    <div class="two tight"><label>Marca e modelo<input name="brand" maxlength="60" value="${a.brand || ''}"${dis}></label>
      <label>Número de série<input name="serial" maxlength="60" value="${a.serial || ''}"${dis}></label></div>
    <div class="two tight"><label>Comprado em<input type="date" name="bought_on" max="${today}" value="${a.bought_on || ''}"${dis}></label>
      <label>Valor pago (R$)<input name="cost" inputmode="decimal" maxlength="12" value="${a.cost_cents != null ? centsToInput(a.cost_cents) : ''}"${dis}></label></div>
    <label>Onde comprou ou quem atende <span class="mute small">(opcional)</span><input name="seller" maxlength="80" value="${a.seller || ''}"${dis}></label>
    <div class="two tight"><label>Garantia até<input type="date" name="warranty_until" value="${a.warranty_until || ''}"${dis}></label>
      <label>Manutenção a cada (dias)<input name="service_every_days" inputmode="numeric" maxlength="4" value="${a.service_every_days || ''}" placeholder="Ex.: 90"${dis}></label></div>
    <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="300" value="${a.note || ''}"${dis}></label>
    ${canEdit ? html`<button class="${asset ? 'ghost' : 'pri'}" type="submit">${asset ? 'Salvar' : 'Anotar equipamento'}</button>` : ''}</form>`;
}

function assetLine(r, today) {
  const a = r.asset;
  return html`<div class="sup${r.serviceStatus === 'atrasada' ? ' late' : ''}"><div class="t"><div><a href="/equipamentos/${a.id}"><b>${a.name}</b></a>${a.brand ? html` <span class="mute">${a.brand}</span>` : ''}
      <div class="mute small">${a.bought_on ? `comprado em ${brDay(a.bought_on)}` : 'sem data de compra'}${r.nextService ? ` · próxima manutenção ${brDay(r.nextService)}` : ''}${a.warranty_until ? ` · garantia até ${brDay(a.warranty_until)}` : ''}</div>
      ${r.spent12 ? html`<div class="mute small">Gastou ${R(r.spent12)} com manutenção e conserto nos últimos 12 meses${r.repairs12 ? ` (${plural(r.repairs12, 'conserto', 'consertos')})` : ''}.</div>` : ''}
      ${a.retired_on ? html`<div class="mute small">Fora de uso desde ${brDay(a.retired_on)}.</div>` : ''}</div>
    <span>${badge(SERVICE_BADGE[r.serviceStatus])} ${badge(WARRANTY_BADGE[r.warranty])}</span></div></div>`;
}

function assetsPage({ rows, today, canEdit, saved, error }) {
  const active = rows.filter((r) => !r.asset.retired_on);
  const retired = rows.filter((r) => r.asset.retired_on);
  const late = active.filter((r) => r.serviceStatus === 'atrasada').length;
  const spent = active.reduce((t, r) => t + r.spent12, 0);
  return html`<div class="top"><div><h1>Equipamentos da loja</h1>
    <p class="mute">Os equipamentos que são da loja: balança, freezer, forno, ar-condicionado, máquina de cartão. Guarde a nota, a garantia e quando fazer a
      manutenção. O Cota Fácil avisa em Hoje quando a manutenção atrasa ou a garantia está para acabar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/comodato">Equipamentos em comodato</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${active.length ? html`<div class="kpis"><div class="card"><span class="lab">Em uso</span><b class="big">${active.length}</b></div>
    <div class="card"><span class="lab">Manutenção atrasada</span><b class="big${late ? ' up' : ''}">${late}</b></div>
    <div class="card"><span class="lab">Gasto em 12 meses</span><b class="big">${R(spent)}</b><span class="mute small">manutenção e conserto</span></div></div>` : ''}
  <div class="grid2"><div class="card"><h2>Equipamentos</h2>
    ${active.length ? active.map((r) => assetLine(r, today)) : html`<p class="mute">Nenhum equipamento anotado.</p>`}
    ${retired.length ? html`<details><summary>Fora de uso (${retired.length})</summary>${retired.map((r) => assetLine(r, today))}</details>` : ''}</div>
  <aside>${canEdit ? assetForm({ today }) : readOnly}</aside></div>`;
}

function assetPage({ row, today, canEdit, canDelete, saved, error }) {
  const a = row.asset;
  return html`<p><a href="/equipamentos">← Equipamentos da loja</a></p>
  <div class="top"><div><h1>${a.name}</h1><p class="mute">${[a.brand, a.serial ? `série ${a.serial}` : ''].filter(Boolean).join(' · ') || 'Equipamento da loja'}</p></div>
    <div>${badge(SERVICE_BADGE[row.serviceStatus])} ${badge(WARRANTY_BADGE[row.warranty])}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Próxima manutenção</span><b class="big${row.serviceStatus === 'atrasada' ? ' up' : ''}">${row.nextService ? brDay(row.nextService) : '—'}</b>
      <span class="mute small">${a.service_every_days ? `a cada ${plural(a.service_every_days, 'dia', 'dias')}` : 'sem intervalo anotado'}</span></div>
    <div class="card"><span class="lab">Garantia</span><b class="big">${a.warranty_until ? brDay(a.warranty_until) : '—'}</b></div>
    <div class="card"><span class="lab">Gasto em 12 meses</span><b class="big">${R(row.spent12)}</b><span class="mute small">desde a compra ${R(row.spentAll)}</span></div>
    ${a.cost_cents ? html`<div class="card"><span class="lab">Valor pago</span><b class="big">${R(a.cost_cents)}</b>${row.spentAll ? html`<span class="mute small">manutenção já é ${pctText(Math.round((row.spentAll / a.cost_cents) * 1000) / 10)} do valor</span>` : ''}</div>` : ''}
  </div>
  ${a.cost_cents && row.spent12 >= a.cost_cents * 0.5 ? html`<p class="hint">Nos últimos 12 meses, os consertos custaram metade ou mais do valor do equipamento. Pode valer a pena trocar.</p>` : ''}
  <div class="grid2"><div class="card" id="manutencao"><h2>Manutenções e consertos</h2>
    ${row.services.length ? html`<table class="stack"><thead><tr><th>Dia</th><th>O que foi</th><th>Valor</th><th></th></tr></thead><tbody>
      ${row.services.map((s) => html`<tr><td data-l="Dia">${brDay(s.done_on)}</td>
        <td data-l="O que foi"><b>${s.kind === 'conserto' ? 'Conserto' : 'Manutenção preventiva'}</b>${s.provider ? html`<br><span class="mute small">${s.provider}</span>` : ''}${s.note ? html`<br><span class="mute small">${s.note}</span>` : ''}</td>
        <td data-l="Valor">${s.cost_cents != null ? R(s.cost_cents) : '—'}</td>
        <td>${canEdit ? html`<form method="post" action="/equipamentos/${a.id}/manutencao/${s.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar esta manutenção?">Apagar</button></form>` : ''}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhuma manutenção anotada.</p>`}
    ${canEdit && !a.retired_on ? html`<form method="post" action="/equipamentos/${a.id}/manutencao" class="stackform"><h3>Anotar manutenção ou conserto</h3>
      <div class="two tight"><label>Dia<input type="date" name="done_on" value="${today}" max="${today}"></label>
        <label>Tipo<select name="kind"><option value="preventiva">Manutenção preventiva</option><option value="conserto">Conserto</option></select></label></div>
      <div class="two tight"><label>Valor (R$)<input name="cost" inputmode="decimal" maxlength="12"></label>
        <label>Quem fez<input name="provider" maxlength="80"></label></div>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="300"></label>
      <p class="hint">A próxima manutenção conta a partir da última preventiva. Conserto não muda a data.</p>
      <button class="pri" type="submit">Anotar</button></form>` : ''}</div>
  <aside>${assetForm({ asset: a, today, canEdit })}
    ${canEdit ? html`<form method="post" action="/equipamentos/${a.id}/baixa" class="inline">${a.retired_on ? html`<input type="hidden" name="volta" value="1"><button class="sm ghost" type="submit">Voltar para a lista</button>`
    : html`<button class="sm ghost" type="submit" data-confirm="Marcar ${a.name} como fora de uso?">Fora de uso</button>`}</form>` : ''}
    ${canDelete ? html`<form method="post" action="/equipamentos/${a.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar ${a.name} e as manutenções?">Apagar</button></form>` : ''}</aside></div>`;
}

// ---------- 3. Ponto de equilíbrio ----------

function breakEvenPage({ bills, extras, settings, avg, marginPct, manualMargin, feesPct, salesDays, result, today, canEdit, canSet, saved, error }) {
  const r = result;
  const billsTotal = bills.reduce((t, b) => t + b.amount_cents, 0);
  return html`<div class="top"><div><h1>Ponto de equilíbrio</h1>
    <p class="mute">Quanto a loja precisa vender no mês para pagar as contas fixas: aluguel, salários, luz, contador. A conta usa a margem média dos
      seus preços de venda, menos impostos e taxas, e compara com o que já foi vendido este mês.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/fixas">Contas fixas</a><a class="btn sm ghost" href="/vendas">Vendas do dia</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${r.needed == null ? html`<div class="card"><p class="hint">${marginPct == null
    ? html`Ainda não dá para calcular: falta a margem. Ponha preço de venda nos produtos (em <a href="/precos-venda">Preços de venda</a>) ou escreva a margem média aqui embaixo.`
    : `A margem de ${num(marginPct)}% menos ${num(feesPct)}% de impostos e taxas não sobra nada para pagar as contas fixas. Confira a margem e as porcentagens.`}</p></div>`
    : html`<div class="kpis">
      <div class="card"><span class="lab">Precisa vender no mês</span><b class="big">${R(r.needed)}</b><span class="mute small">${R(r.perDay)} por dia</span></div>
      <div class="card"><span class="lab">Vendido até hoje</span><b class="big${r.reached ? ' ok' : ''}">${R(r.sold)}</b><span class="mute small">${pctText(r.soldPct)} do necessário · ${plural(salesDays, 'dia anotado', 'dias anotados')}</span></div>
      <div class="card"><span class="lab">${r.reached ? 'Passou do ponto' : 'Falta vender'}</span><b class="big">${R(r.reached ? r.sold - r.needed : r.missing)}</b>
        <span class="mute small">${r.reached ? 'daqui para frente é lucro' : `${R(r.perDayLeft)} por dia nos ${plural(r.daysLeft, 'dia que falta', 'dias que faltam')}`}</span></div>
      ${r.pace != null ? html`<div class="card"><span class="lab">No ritmo de hoje, o mês fecha em</span><b class="big${r.pace < r.needed ? ' up' : ' ok'}">${R(r.pace)}</b>
        <span class="mute small">${r.pace < r.needed ? `${R(r.needed - r.pace)} abaixo do ponto` : `${R(r.pace - r.needed)} acima do ponto`}</span></div>` : ''}
    </div>
    <p class="hint">Conta: contas fixas de ${R(r.fixed)} ÷ ${num(r.contribution)}% (margem de ${num(marginPct)}% menos ${num(feesPct)}% de impostos e taxas). ${salesDays ? '' : 'Anote as vendas em Vendas do dia para ver quanto falta.'}</p>`}
  <div class="grid2"><div class="card"><h2>Custos do mês</h2>
    <table class="stack"><thead><tr><th>Custo</th><th>Por mês</th><th></th></tr></thead><tbody>
      <tr><td data-l="Custo"><b>Contas fixas</b><br><span class="mute small">${plural(bills.length, 'conta caindo este mês', 'contas caindo este mês')}</span></td><td data-l="Por mês">${R(billsTotal)}</td><td></td></tr>
      ${extras.map((c) => html`<tr><td data-l="Custo">${c.name}${c.store_id ? '' : html`<br><span class="mute small">todas as lojas</span>`}</td><td data-l="Por mês">${R(c.amount_cents)}</td>
        <td>${canEdit ? html`<form method="post" action="/ponto-equilibrio/custos/${c.id}/apagar" class="inline"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</td></tr>`)}
      <tr><td data-l="Custo"><b>Total</b></td><td data-l="Por mês"><b>${R(r.fixed)}</b></td><td></td></tr></tbody></table>
    ${bills.length ? html`<details><summary>Contas fixas deste mês</summary><ul>${bills.map((b) => html`<li>${b.description || b.supplier_name}: ${R(b.amount_cents)}</li>`)}</ul></details>` : ''}
    ${canEdit ? html`<form method="post" action="/ponto-equilibrio/custos" class="stackform"><h3>Pôr outro custo</h3>
      <p class="hint">Para o que não está em Contas fixas, como pró-labore, salários ou uma média de manutenção.</p>
      <div class="two tight"><label>Custo<input name="name" maxlength="80" required placeholder="Ex.: pró-labore"></label>
        <label>Por mês (R$)<input name="amount" inputmode="decimal" maxlength="12" required></label></div>
      <label class="check"><input type="checkbox" name="loja" value="todas"> Vale para todas as lojas</label>
      <button class="ghost" type="submit">Pôr custo</button></form>` : ''}</div>
  <aside><div class="card"><h2>Margem e taxas</h2>
    <p>Margem média: <b>${pctText(marginPct)}</b>${manualMargin ? ' (escrita à mão)' : avg.count ? html` <span class="mute small">dos preços de ${plural(avg.count, 'produto', 'produtos')}</span>` : ''}</p>
    <p>Impostos ${pctText(settings.sale_tax_pct || 0)} · cartão ${pctText(settings.card_fee_pct || 0)} · outras ${pctText(settings.other_fee_pct || 0)}
      <br><a class="small" href="/calculadora-preco">Mudar na calculadora de preço</a></p>
    ${canSet ? html`<form method="post" action="/ponto-equilibrio/margem" class="stackform">
      <label>Margem média (%) <span class="mute small">vazio usa a dos preços de venda${avg.pct != null ? ` (${num(avg.pct)}%)` : ''}</span>
        <input name="margin" inputmode="decimal" maxlength="5" value="${manualMargin ? pctInput(settings.break_even_margin_pct) : ''}"></label>
      <button class="ghost" type="submit">Salvar margem</button></form>` : ''}</div></aside></div>`;
}

// ---------- 4. Calculadora de preço ----------

function priceSplit(label, price, cost, split) {
  return html`<table class="stack"><caption class="mute small">${label}</caption><tbody>
    <tr><td>Custo</td><td>${R(cost)}</td></tr>
    ${split.tax ? html`<tr><td>Impostos</td><td>${R(split.tax)}</td></tr>` : ''}
    ${split.card ? html`<tr><td>Taxa do cartão</td><td>${R(split.card)}</td></tr>` : ''}
    ${split.other ? html`<tr><td>Outras</td><td>${R(split.other)}</td></tr>` : ''}
    <tr><td><b>Sobra (lucro líquido)</b></td><td><b class="${split.profit < 0 ? 'up' : 'ok'}">${R(split.profit)}</b> <span class="mute small">${pctText(split.netPct)} do preço</span></td></tr>
    <tr><td>Preço</td><td><b>${R(price)}</b> <span class="mute small">acréscimo de ${pctText(split.markupPct)} sobre o custo</span></td></tr></tbody></table>`;
}

function calculatorPage({ product, last, cost, costRaw, priceRaw, taxPct, cardPct, otherPct, marginPct, settings, result, current, products, canSave, canSet, saved, error }) {
  const ok = result && !result.error;
  return html`<div class="top"><div><h1>Calculadora de preço</h1>
    <p class="mute">O preço que paga o custo, os impostos, a taxa do cartão e ainda deixa a margem líquida que você quer. Diferente do acréscimo sobre o
      custo: aqui as porcentagens saem do preço de venda, como acontece no caixa.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><form method="get" action="/calculadora-preco" class="card stackform"><h2>Dados</h2>
    <label>Produto <span class="mute small">(opcional, usa o último preço pago)</span><select name="produto"><option value="">Nenhum, vou escrever o custo</option>
      ${products.map((p) => html`<option value="${p.id}"${product && product.id === p.id ? ' selected' : ''}>${p.name} (${p.unit})</option>`)}</select></label>
    ${product && last ? html`<p class="mute small">Último preço pago: ${R(last.price_cents)} em ${brDay(String(last.recorded_at).slice(0, 10))}${last.supplier_name ? ` (${last.supplier_name})` : ''}.</p>` : ''}
    <div class="two tight"><label>Custo (R$)<input name="custo" inputmode="decimal" maxlength="12" value="${costRaw || (cost ? centsToInput(cost) : '')}"></label>
      <label>Preço atual (R$) <span class="mute small">opcional</span><input name="preco" inputmode="decimal" maxlength="12" value="${priceRaw || (product && product.sale_cents ? centsToInput(product.sale_cents) : '')}"></label></div>
    <div class="two tight"><label>Impostos (%)<input name="imposto" inputmode="decimal" maxlength="5" value="${pctInput(taxPct)}"></label>
      <label>Taxa do cartão (%)<input name="cartao" inputmode="decimal" maxlength="5" value="${pctInput(cardPct)}"></label></div>
    <div class="two tight"><label>Outras (%) <span class="mute small">comissão, perdas</span><input name="outras" inputmode="decimal" maxlength="5" value="${pctInput(otherPct)}"></label>
      <label>Margem líquida (%)<input name="margem" inputmode="decimal" maxlength="5" value="${pctInput(marginPct)}"></label></div>
    <button class="pri" type="submit">Calcular</button></form>
  <aside>${ok ? html`<div class="card"><h2>Preço sugerido</h2><p><b class="big">${R(result.price)}</b><br>
      <span class="mute small">conta exata ${R(result.exact)}, arredondada para cima em 10 centavos</span></p>
      ${priceSplit('Para onde vai cada venda', result.price, cost, result)}
      ${canSave && product ? html`<form method="post" action="/calculadora-preco/salvar" class="inline"><input type="hidden" name="product_id" value="${product.id}">
        <input type="hidden" name="price" value="${centsToInput(result.price)}"><button class="ghost" type="submit">Usar ${R(result.price)} como preço de venda de ${product.name}</button></form>` : ''}</div>` : ''}
    ${current && ok ? html`<div class="card"><h2>Com o preço atual</h2>${current.profit < 0 ? html`<p class="hint">Neste preço a loja perde ${R(-current.profit)} em cada venda.</p>`
    : current.netPct < marginPct ? html`<p class="hint">Neste preço sobra menos que a margem que você quer.</p>` : ''}
      ${priceSplit('Para onde vai cada venda', current.price, cost, current)}</div>` : ''}
    ${canSet ? html`<form method="post" action="/calculadora-preco/padrao" class="card stackform"><h2>Guardar estas porcentagens</h2>
      <p class="hint">Elas abrem a calculadora da próxima vez e entram no ponto de equilíbrio. Agora: impostos ${pctText(settings.sale_tax_pct || 0)}, cartão ${pctText(settings.card_fee_pct || 0)}, outras ${pctText(settings.other_fee_pct || 0)}, margem ${pctText(settings.net_margin_pct ?? 10)}.</p>
      <input type="hidden" name="imposto" value="${pctInput(taxPct)}"><input type="hidden" name="cartao" value="${pctInput(cardPct)}">
      <input type="hidden" name="outras" value="${pctInput(otherPct)}"><input type="hidden" name="margem" value="${pctInput(marginPct)}">
      <button class="ghost" type="submit">Guardar ${pctText(taxPct)}, ${pctText(cardPct)}, ${pctText(otherPct)} e ${pctText(marginPct)}</button></form>` : ''}</aside></div>`;
}

// ---------- 5. Amostras de produtos ----------

function sampleRow(s, { suppliers, today, canEdit }) {
  const supplier = s.supplier_id ? suppliers.get(s.supplier_id) : null;
  const days = Math.round((Date.parse(today) - Date.parse(s.received_on)) / 86400000);
  return html`<div class="sup${s.decision === 'pendente' && days > 14 ? ' late' : ''}" id="amostra-${s.id}"><div class="t"><div><b>${s.name}</b> <span class="mute">${s.unit}</span>
      <div class="mute small">${supplier ? supplier.name : 'sem fornecedor'} · chegou em ${brDay(s.received_on)}${s.offered_cents ? ` · oferecido a ${R(s.offered_cents)}` : ''}</div>
      ${s.rating ? html`<div aria-label="Nota ${s.rating} de 5">${stars(s.rating)}</div>` : ''}
      ${s.comment ? html`<div class="mute small">${s.comment}</div>` : ''}
      ${s.decided_on ? html`<div class="mute small">${SAMPLE_DECISIONS[s.decision]} em ${brDay(s.decided_on)}${s.decided_by ? ` por ${s.decided_by}` : ''}${s.product_id ? '. Está na lista de produtos.' : ''}</div>` : ''}</div>
    <span class="badge${s.decision === 'aprovada' ? ' ok' : s.decision === 'pendente' && days > 14 ? ' warn' : ''}">${SAMPLE_DECISIONS[s.decision]}</span></div>
    ${canEdit ? html`${s.decision === 'pendente' ? html`<details><summary>Avaliar</summary><form method="post" action="/amostras/${s.id}/avaliar" class="two tight">
      <label>Nota<select name="rating"><option value="">sem nota</option>${[5, 4, 3, 2, 1].map((n) => html`<option value="${n}"${s.rating === n ? ' selected' : ''}>${stars(n)}</option>`)}</select></label>
      <label>Comentário<input name="comment" maxlength="300" value="${s.comment}" placeholder="Ex.: cliente gostou, derrete rápido"></label>
      <button class="sm ghost" type="submit">Salvar avaliação</button></form></details>` : ''}
    <div class="acts">${s.decision === 'pendente' ? html`
      <form method="post" action="/amostras/${s.id}/decidir" class="inline"><input type="hidden" name="decision" value="aprovada"><input type="hidden" name="cadastrar" value="1"><button class="sm" type="submit">Aprovar e pôr na lista de produtos</button></form>
      <form method="post" action="/amostras/${s.id}/decidir" class="inline"><input type="hidden" name="decision" value="aprovada"><button class="sm ghost" type="submit">Só aprovar</button></form>
      <form method="post" action="/amostras/${s.id}/decidir" class="inline"><input type="hidden" name="decision" value="recusada"><button class="sm ghost" type="submit">Recusar</button></form>`
    : html`<form method="post" action="/amostras/${s.id}/decidir" class="inline"><input type="hidden" name="decision" value="pendente"><button class="sm ghost" type="submit">Voltar para em teste</button></form>`}
      <form method="post" action="/amostras/${s.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar a amostra ${s.name}?">Apagar</button></form></div>` : ''}</div>`;
}

function samplesPage({ rows, suppliers, supplierList, today, canEdit, saved, error }) {
  const open = rows.filter((s) => s.decision === 'pendente');
  const done = rows.filter((s) => s.decision !== 'pendente');
  return html`<div class="top"><div><h1>Amostras de produtos</h1>
    <p class="mute">Produto novo que o vendedor deixou para testar. Anote quem trouxe, o preço oferecido e o que você e os clientes acharam. Quando
      decidir, aprove (e ponha na lista de produtos com o fornecedor preferido) ou recuse, para não esquecer o que já foi testado.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><div class="card"><h2>Em teste</h2>
    ${open.length ? open.map((s) => sampleRow(s, { suppliers, today, canEdit })) : html`<p class="mute">Nenhuma amostra em teste.</p>`}
    ${done.length ? html`<details><summary>Já decididas (${done.length})</summary>${done.map((s) => sampleRow(s, { suppliers, today, canEdit }))}</details>` : ''}</div>
  <aside>${canEdit ? html`<form method="post" action="/amostras" class="card stackform"><h2>Anotar amostra</h2>
    <label>Produto<input name="name" maxlength="80" required placeholder="Ex.: sorvete de pote 2 litros"></label>
    <div class="two tight"><label>Unidade<select name="unit">${unitOptions()}</select></label>
      <label>Preço oferecido (R$)<input name="offered" inputmode="decimal" maxlength="12"></label></div>
    <label>Fornecedor <span class="mute small">(opcional)</span><select name="supplier_id"><option value="">Nenhum</option>${supplierList.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
    <label>Chegou em<input type="date" name="received_on" value="${today}" max="${today}"></label>
    <label>Observação <span class="mute small">(opcional)</span><input name="comment" maxlength="300"></label>
    <button class="pri" type="submit">Anotar amostra</button></form>` : readOnly}</aside></div>`;
}

// ---------- 6. Procura sem estoque ----------

function demandPage({ ranking, recent, days, products, canEdit, canNote, saved, error }) {
  return html`<div class="top"><div><h1>Procura sem estoque</h1>
    <p class="mute">Cada vez que um cliente pedir algo que a loja não tem, anote aqui em dois segundos. Com o tempo aparece o que os clientes mais procuram,
      e você decide o que vale a pena passar a vender ou comprar mais.</p></div>
    <div class="acts end">${btns('/procuras', [7, 30, 90], days, (d) => `${d} dias`, 'dias')}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><form method="post" action="/procuras/faltas" class="card"><input type="hidden" name="dias" value="${days}">
    <h2>Mais procurados nos últimos ${days} dias</h2>
    ${ranking.length ? html`<table class="stack"><thead><tr><th></th><th>Produto</th><th>Vezes</th><th>Quantidade</th><th>Última</th></tr></thead><tbody>
      ${ranking.slice(0, 60).map((g) => html`<tr><td>${canNote ? html`<input type="checkbox" name="sel" value="${g.key}"${g.open ? '' : ' disabled'} aria-label="Pôr ${g.name} nas faltas">` : ''}</td>
        <td data-l="Produto"><b>${g.name}</b>${g.product_id ? html`<br><span class="mute small">está na lista de produtos</span>` : html`<br><span class="mute small">a loja não vende</span>`}${g.open ? '' : html`<br><span class="mute small">já foi para as faltas</span>`}</td>
        <td data-l="Vezes"><b>${g.times}</b></td>
        <td data-l="Quantidade">${g.qty ? `${qtyText(g.qty)} ${g.unit}` : '—'}</td>
        <td data-l="Última">${shortDay(g.last)}</td></tr>`)}</tbody></table>
      ${canNote ? html`<button class="ghost" type="submit">Pôr os marcados na lista de faltas</button>` : ''}`
    : html`<p class="mute">Nenhuma procura anotada nos últimos ${days} dias.</p>`}
    ${recent.length ? html`<details><summary>Últimas anotações</summary><ul class="plain">${recent.map((d) => html`<li>${shortDay(d.asked_on)} · ${d.name}${d.qty ? ` (${qtyText(d.qty)} ${d.unit})` : ''}${d.note ? html` <span class="mute small">${d.note}</span>` : ''}
      ${canEdit ? html`<button class="sm ghost" type="submit" formaction="/procuras/${d.id}/apagar" formnovalidate>Apagar</button>` : ''}</li>`)}</ul></details>` : ''}</form>
  <aside>${canEdit ? html`<form method="post" action="/procuras" class="card stackform"><h2>Cliente procurou</h2>
    <label>Produto<input name="name" maxlength="80" required list="procura-produtos" placeholder="Ex.: leite sem lactose" autocomplete="off"></label>
    <datalist id="procura-produtos">${products.slice(0, 1000).map((p) => html`<option value="${p.name}">`)}</datalist>
    <div class="two tight"><label>Quantidade <span class="mute small">opcional</span><input name="qty" inputmode="decimal" maxlength="10"></label>
      <label>Unidade<select name="unit">${unitOptions()}</select></label></div>
    <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="120" placeholder="Ex.: queria da marca X"></label>
    <button class="pri" type="submit">Anotar</button></form>` : readOnly}</aside></div>`;
}

// ---------- 7. Compras por loja ----------

function storesPage({ data, months, allStores }) {
  return html`<div class="top"><div><h1>Compras por loja</h1>
    <p class="mute">Quanto cada loja comprou mês a mês, a compra média e a categoria que mais pesa. Ajuda a ver qual loja está comprando demais ou
      fora do padrão. Conta as cotações encerradas e as notas importadas.</p></div>
    <div class="acts end">${monthBtns('/compras-lojas', months)}</div></div>
  ${allStores < 2 ? html`<p class="hint">Sua conta tem uma loja só. Com mais lojas, esta tela compara uma com a outra.</p>` : ''}
  ${data.total ? html`<div class="card"><table class="stack"><thead><tr><th>Loja</th>${data.months.map((m) => html`<th>${monthText(m)}</th>`)}<th>Total</th></tr></thead><tbody>
    ${data.stores.map((s) => html`<tr><td data-l="Loja"><b>${s.store.name}</b><br><span class="mute small">${pctText(s.share)} do total</span></td>
      ${s.byMonth.map((m) => html`<td data-l="${monthText(m.month)}">${m.cents ? R(m.cents) : '—'}</td>`)}
      <td data-l="Total"><b>${R(s.total)}</b></td></tr>`)}</tbody></table></div>
  <div class="card"><h2>Resumo por loja</h2><table class="stack"><thead><tr><th>Loja</th><th>Média por mês</th><th>Compras</th><th>Compra média</th><th>Categoria que mais pesa</th></tr></thead><tbody>
    ${data.stores.map((s) => html`<tr><td data-l="Loja"><b>${s.store.name}</b></td><td data-l="Média por mês">${R(s.avgMonth)}</td><td data-l="Compras">${s.buys}</td>
      <td data-l="Compra média">${s.avgBuy != null ? R(s.avgBuy) : '—'}</td>
      <td data-l="Categoria">${s.topCategory ? html`${s.topCategory.name} <span class="mute small">${R(s.topCategory.cents)}</span>` : '—'}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Nenhuma compra registrada nos últimos ${months} meses.</p></div>`}`;
}

// ---------- 8. Perdas por fornecedor ----------

function lossesBySupplierPage({ data, months, from }) {
  return html`<div class="top"><div><h1>Perdas por fornecedor</h1>
    <p class="mute">Cada perda (vencido, quebrado, estragado) vai para o fornecedor que vendeu aquele produto por último antes da perda. Ajuda a ver de quem
      vem a mercadoria que mais se perde, para negociar troca, prazo de validade maior ou mudar de fornecedor.</p></div>
    <div class="acts end">${monthBtns('/perdas/fornecedores', months)}<a class="btn sm ghost" href="/perdas">Perdas</a></div></div>
  ${data.total ? html`<div class="card"><h2>Desde ${brDay(from)}: ${R(data.total)} em perdas</h2>
    <table class="stack"><thead><tr><th>Fornecedor</th><th>Perdido</th><th>Comprado dele</th><th>Perda sobre a compra</th><th>Mais perdidos</th></tr></thead><tbody>
    ${data.rows.map((r) => html`<tr><td data-l="Fornecedor"><b>${r.supplier}</b><br><span class="mute small">${plural(r.count, 'perda', 'perdas')}</span></td>
      <td data-l="Perdido"><b>${R(r.lost)}</b></td><td data-l="Comprado">${r.bought ? R(r.bought) : '—'}</td>
      <td data-l="Perda sobre a compra"><span class="${r.pct >= 5 ? 'up' : ''}">${pctText(r.pct)}</span></td>
      <td data-l="Mais perdidos"><span class="small">${r.products.map((p, i) => html`${i ? ', ' : ''}${p.name} ${R(p.cents)}`)}</span></td></tr>`)}
    ${data.unknown.count ? html`<tr><td data-l="Fornecedor"><span class="mute">Sem compra registrada antes da perda</span><br><span class="mute small">${plural(data.unknown.count, 'perda', 'perdas')}</span></td>
      <td data-l="Perdido">${R(data.unknown.lost)}</td><td></td><td></td><td></td></tr>` : ''}</tbody></table>
    <p class="hint">Perda acima de 5% do que foi comprado do fornecedor aparece em destaque.</p></div>`
    : html`<div class="card"><p class="mute">Nenhuma perda anotada desde ${brDay(from)}.</p></div>`}`;
}

// ---------- 9. Reajuste por fornecedor ----------

function increasesPage({ rows, months, from, open }) {
  return html`<div class="top"><div><h1>Reajuste por fornecedor</h1>
    <p class="mute">Quanto cada fornecedor subiu os preços desde ${brDay(from)}: para cada produto comprado dele mais de uma vez, compara o primeiro preço com
      o último. A média pesa mais os produtos em que a loja gasta mais. Bom para levar à negociação.</p></div>
    <div class="acts end">${monthBtns('/reajuste-fornecedores', months)}<a class="btn sm ghost" href="/inflacao">Inflação</a></div></div>
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Fornecedor</th><th>Reajuste médio</th><th>Produtos</th><th>A mais na última compra</th></tr></thead><tbody>
    ${rows.map((s) => html`<tr><td data-l="Fornecedor"><b>${s.supplier}</b></td>
      <td data-l="Reajuste médio"><b class="${s.pct > 0 ? 'up' : s.pct < 0 ? 'ok' : ''}">${signed(s.pct)}</b></td>
      <td data-l="Produtos">${plural(s.products.length, 'produto', 'produtos')}<br><span class="mute small">${s.up} subiram · ${s.down} baixaram</span></td>
      <td data-l="A mais">${s.extra ? R(s.extra) : '—'}</td></tr>
      <tr class="sub"><td colspan="4"><details${open === s.supplier ? ' open' : ''}><summary>Ver produtos de ${s.supplier}</summary>
        <table class="stack"><thead><tr><th>Produto</th><th>Primeiro</th><th>Último</th><th>Variação</th></tr></thead><tbody>
        ${s.products.map((p) => html`<tr><td data-l="Produto">${p.name} <span class="mute small">${p.unit}</span></td>
          <td data-l="Primeiro">${R(p.first)}<br><span class="mute small">${shortDay(p.firstOn)}</span></td>
          <td data-l="Último">${R(p.last)}<br><span class="mute small">${shortDay(p.lastOn)}</span></td>
          <td data-l="Variação"><span class="${p.pct > 0 ? 'up' : p.pct < 0 ? 'ok' : ''}">${signed(p.pct)}</span></td></tr>`)}</tbody></table></details></td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Ainda não há produto comprado duas vezes do mesmo fornecedor desde ${brDay(from)}.</p></div>`}`;
}

// ---------- 10. Produtos substitutos ----------

function substitutesPage({ rows, products, canEdit, saved, error }) {
  const opts = products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`);
  return html`<div class="top"><div><h1>Produtos substitutos</h1>
    <p class="mute">O que pode ir no lugar de um produto quando nenhum fornecedor tem: outra marca, outro tamanho. Na comparação da cotação, os itens que
      ninguém cotou mostram o substituto, e você põe na cotação com um toque.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Produtos</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><div class="card">
    ${rows.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Pode ir no lugar</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr><td data-l="Produto"><b>${r.product.name}</b><br><span class="mute small">${r.product.unit}</span></td>
        <td data-l="Substitutos">${r.subs.map((s) => html`<div>${s.name} <span class="mute small">${s.unit}${s.inactive_at ? ', parado' : ''}</span>
          ${canEdit ? html`<form method="post" action="/produtos/substitutos/${s.link_id}/apagar" class="inline"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</div>`)}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhum substituto anotado.</p>`}</div>
  <aside>${canEdit ? (products.length >= 2 ? html`<form method="post" action="/produtos/substitutos" class="card stackform"><h2>Anotar substituto</h2>
    <label>Quando faltar<select name="product_id" required><option value="">Escolha</option>${opts}</select></label>
    <label>Pode ir no lugar<select name="substitute_id" required><option value="">Escolha</option>${opts}</select></label>
    <label class="check"><input type="checkbox" name="dois_lados" value="1" checked> Vale para os dois lados</label>
    <button class="pri" type="submit">Anotar</button></form>` : html`<div class="card"><p class="mute">Precisa de pelo menos dois produtos na lista de produtos.</p></div>`) : readOnly}</aside></div>`;
}

function substituteCard({ rows, quoteId, canAdd }) {
  return html`<div class="card" id="substitutos"><h2>Itens sem preço que têm substituto</h2>
    <p class="mute">Nenhum fornecedor cotou estes itens. ${canAdd ? 'Ponha o substituto na cotação para os fornecedores cotarem também.' : ''}</p>
    <ul class="plain">${rows.map((r) => html`<li><b>${r.item.name}</b>: ${r.options.map((o, i) => html`${i ? ' ' : ''}${canAdd ? html`<form method="post" action="/cotacoes/${quoteId}/substituto" class="inline">
      <input type="hidden" name="item_id" value="${r.item.id}"><input type="hidden" name="product_id" value="${o.id}"><button class="sm ghost" type="submit">Pôr ${o.name}</button></form>` : html`${i ? ', ' : ''}${o.name}`}`)}</li>`)}</ul></div>`;
}

module.exports = {
  productionPage, assetsPage, assetPage, breakEvenPage, calculatorPage, samplesPage, demandPage, storesPage, lossesBySupplierPage,
  increasesPage, substitutesPage, substituteCard,
};
