'use strict';

// Telas da sétima rodada: código do boleto e Pix nas contas a pagar, chave Pix do fornecedor, comparação pelo prazo de
// pagamento, feriados da loja, data para receber, folha da cotação para imprimir e a tela Hoje.

const { html } = require('./html');
const { formatBRL: R, formatQty } = require('../core/money');
const { groupByCategory } = require('../core/categories');
const { rateLabel } = require('../core/presentvalue');
const { plural, errorBox } = require('./helpers');
const { storeDeliveryBox } = require('./loja');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const brShort = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const holidayDay = (d) => (d.length === 5 ? `${d.slice(3, 5)}/${d.slice(0, 2)}, todo ano` : brDay(d));

// ---------- Código do boleto e Pix, em cada conta a pagar ----------

function payExtra(p, { boleto, pix, canEdit, today }) {
  if (p.paid_at) return boleto ? html`<p class="hint">Paga com boleto: ${boleto.formatted}</p>` : '';
  const warns = [];
  if (boleto && boleto.amountCents && boleto.amountCents !== p.amount_cents) warns.push(`O boleto é de ${R(boleto.amountCents)}, e a conta está com ${R(p.amount_cents)}.`);
  if (boleto && boleto.dueOn && boleto.dueOn !== p.due_on) warns.push(`O boleto vence em ${brDay(boleto.dueOn)}, e a conta está para ${brDay(p.due_on)}.`);
  return html`${boleto ? html`<div class="boleto">
      <span class="lab">Código do boleto</span><code>${boleto.formatted}</code>
      ${warns.length ? html`<p class="small up">${warns.join(' ')} Confira antes de pagar.</p>` : ''}
      <div class="acts"><button class="sm" type="button" data-copy="${boleto.line}">Copiar o código</button>
        ${canEdit ? html`<form method="post" action="/contas/${p.id}/boleto"><input type="hidden" name="acao" value="tirar"><button class="sm ghost" type="submit">Tirar o código</button></form>` : ''}</div>
    </div>`
    : canEdit ? html`<details class="pick"><summary>Colar o código do boleto</summary>
      <form method="post" action="/contas/${p.id}/boleto" class="inline tight">
        <label class="grow">Linha digitável ou código de barras<input name="code" inputmode="numeric" maxlength="80" required autocomplete="off" placeholder="Os números do boleto"></label>
        <button class="ghost" type="submit">Guardar</button></form>
      <p class="hint">O sistema confere os números e avisa se o valor ou o vencimento do boleto forem diferentes da conta.</p></details>` : ''}
  ${!boleto && pix ? html`<details class="pick"><summary>Pagar com Pix (${pix.label})</summary>
      <p class="small">Chave de ${pix.supplier}: <b>${pix.key}</b></p>
      <p class="small">Pix copia e cola, já com o valor de ${R(p.amount_cents)}:</p>
      <code class="pixcode">${pix.code}</code>
      <div class="acts"><button class="sm" type="button" data-copy="${pix.code}">Copiar o Pix copia e cola</button>
        <button class="sm ghost" type="button" data-copy="${pix.key}">Copiar só a chave</button></div>
      <p class="hint">Cole no app do banco. Antes de confirmar, confira se o nome de quem recebe é mesmo de ${pix.supplier}. O Cota Fácil não faz o pagamento: depois de pagar, marque a conta como paga.</p>
    </details>` : ''}`;
}

function boletoLaunchBox({ canEdit, values = {} }) {
  if (!canEdit) return '';
  return html`<div class="card" id="lancar-boleto"><h2>Lançar pelo código do boleto</h2>
    <p class="mute small">Cole a linha digitável e o sistema tira o valor e o vencimento. Conta de luz, água ou telefone (código que começa com 8) não traz o vencimento: informe a data.</p>
    <form method="post" action="/contas/boleto" class="stackform">
      <label>Fornecedor<input name="supplier_name" required maxlength="80" value="${values.supplier_name || ''}"></label>
      <label>Código do boleto<input name="code" inputmode="numeric" required maxlength="80" autocomplete="off" value="${values.code || ''}"></label>
      <label>Descrição (opcional)<input name="description" maxlength="120" value="${values.description || ''}" placeholder="Ex.: Nota 1234"></label>
      <div class="two">
        <label>Vencimento (se o código não trouxer)<input type="date" name="due_on" value="${values.due_on || ''}"></label>
        <label>Valor em R$ (se o código não trouxer)<input name="amount" inputmode="decimal" value="${values.amount || ''}"></label>
      </div>
      <button class="ghost" type="submit">Lançar conta</button>
    </form></div>`;
}

// ---------- Feriados da loja ----------

function holidaysBox({ holidays, canEdit, businessDaysOn, today }) {
  const upcoming = holidays.filter((h) => h.day.length === 5 || h.day >= today);
  const past = holidays.length - upcoming.length;
  return html`<div class="card" id="feriados"><h2>Feriados da loja</h2>
    <p class="mute small">Feriados do estado e da cidade, que fecham os bancos aí. ${businessDaysOn
      ? 'Com o vencimento em dia útil ligado, as parcelas novas que cairiam nesses dias passam para o próximo dia útil.'
      : 'Eles valem quando o vencimento em dia útil estiver ligado.'}</p>
    ${upcoming.length ? html`<ul class="qlist">${upcoming.map((h) => html`<li class="qrow"><b>${h.name}</b><span class="mute">${holidayDay(h.day)}</span>
      ${canEdit ? html`<form method="post" action="/feriados/${h.id}/apagar" data-confirm="Tirar o feriado ${h.name}?"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</li>`)}</ul>`
      : html`<p class="mute small">Nenhum feriado da loja cadastrado.</p>`}
    ${past ? html`<p class="hint">${plural(past, 'feriado já passou', 'feriados já passaram')} e não aparece${past === 1 ? '' : 'm'} na lista.</p>` : ''}
    ${canEdit ? html`<form method="post" action="/feriados" class="stackform">
      <div class="two">
        <label>Dia<input type="date" name="day" required min="${today.slice(0, 4)}-01-01"></label>
        <label>Nome<input name="name" required maxlength="60" placeholder="Ex.: Aniversário da cidade"></label>
      </div>
      <label class="check"><input type="checkbox" name="todo_ano" checked> Repete todo ano no mesmo dia</label>
      ${businessDaysOn ? html`<label class="check"><input type="checkbox" name="ajustar" checked> Passar também as contas em aberto que já caem nesse dia</label>` : ''}
      <button class="ghost" type="submit">Pôr feriado</button>
    </form>` : html`<p class="hint">Quem aprova compras cadastra os feriados da loja.</p>`}
  </div>`;
}

// ---------- Chave Pix do fornecedor ----------

function pixBox({ supplier: s, canEdit, saved = false, error = null, keyLabel = null }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<h2 id="pix">Chave Pix</h2>
    ${saved ? html`<p class="flash" role="status">Chave Pix salva.</p>` : ''}
    ${error ? errorBox(error) : ''}
    <p class="small">${s.pix_key ? html`${keyLabel ? `${keyLabel}: ` : ''}<b>${s.pix_key}</b>` : 'Sem chave Pix.'} Com a chave, as contas deste fornecedor em A pagar mostram o Pix copia e cola com o valor certo.</p>
    <form method="post" action="/fornecedores/${s.id}/pix" class="stackform">
      <div class="two">
        <label>Chave (CPF, CNPJ, e-mail, telefone ou aleatória)<input name="pix_key" maxlength="77" value="${s.pix_key || ''}" autocomplete="off"${dis}></label>
        <label>Cidade do fornecedor (opcional)<input name="pix_city" maxlength="40" value="${s.pix_city || ''}"${dis}></label>
      </div>
      ${canEdit ? html`<button class="ghost" type="submit">Salvar chave Pix</button>` : ''}
      <p class="hint">Deixe em branco para tirar a chave. Confira a chave com o fornecedor por um canal que você já usa, e desconfie de pedido para trocar a chave por mensagem.</p>
    </form>`;
}

// ---------- Comparação pelo prazo de pagamento ----------

function paymentTermsCard({ rows, splitValue, splitTotal, rateBp, canEdit, back, best, cheapest }) {
  const form = canEdit ? html`<form method="post" action="/conta/taxa" class="inline tight">
      <input type="hidden" name="volta" value="${back}">
      <label class="grow">Quanto o dinheiro custa ou rende para a loja, ao mês (%)<input name="rate" inputmode="decimal" maxlength="6" value="${rateBp != null ? String(rateBp / 100).replace('.', ',') : ''}" placeholder="Ex.: 1,5"></label>
      <button class="ghost" type="submit">${rateBp != null ? 'Mudar taxa' : 'Usar esta taxa'}</button></form>` : '';
  if (rateBp == null) {
    return html`<div class="card" id="prazo-pagamento"><h2>Prazo de pagamento</h2>
      <p class="mute small">Pagar em 30 dias custa menos do que pagar à vista: o dinheiro fica no caixa nesse tempo. Informe quanto o dinheiro custa para a loja
        (os juros do capital de giro ou do cheque especial, ou o que ele renderia aplicado) e a comparação mostra quanto vale hoje cada proposta, pelo prazo de pagamento.</p>
      ${form || html`<p class="hint">Quem aprova compras informa a taxa.</p>`}</div>`;
  }
  return html`<div class="card" id="prazo-pagamento"><h2>Prazo de pagamento</h2>
    <p class="mute small">Quanto vale hoje o que cada fornecedor cobra, com o dinheiro a ${rateLabel(rateBp)} ao mês. Prazo maior deixa a proposta mais barata.</p>
    ${best && cheapest && best.offer.id !== cheapest.offer.id ? html`<p class="flash">Contando o prazo de pagamento, <b>${best.offer.name}</b> sai mais barato que ${cheapest.offer.name}, que tem o menor preço.</p>` : ''}
    <table class="stack"><thead><tr><th>Fornecedor</th><th>Pagamento</th><th class="n">Cobra</th><th class="n">Vale hoje</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr>
        <td data-l="Fornecedor">${r.offer.name}${r.full ? '' : html`<br><span class="mute small">cotou ${plural(r.count, 'item', 'itens')}</span>`}</td>
        <td data-l="Pagamento">${r.offer.payment || 'não informou'}${r.known ? html`<br><span class="mute small">${r.avgDays ? `prazo médio de ${r.avgDays} dias` : 'à vista'}</span>` : html`<br><span class="mute small">não deu para ler o prazo: conta como à vista</span>`}</td>
        <td class="n" data-l="Cobra">${R(r.total)}</td>
        <td class="n" data-l="Vale hoje"><b>${R(r.value)}</b></td></tr>`)}</tbody></table>
    ${splitTotal ? html`<p class="small">A divisão escolhida custa ${R(splitTotal)}, que valem hoje <b>${R(splitValue)}</b>.</p>` : ''}
    <p class="hint">O valor inclui o frete informado. Fornecedor que não cotou tudo aparece só com o que cotou.</p>
    ${form}</div>`;
}

function needByWarning({ needBy, late }) {
  if (!late.length) return '';
  return html`<div class="card" id="receber-aviso"><h2>Data para receber</h2>
    <p class="small up">Pelo prazo de entrega que escreveram, ${late.map((l, i) => html`${i ? (i === late.length - 1 ? ' e ' : ', ') : ''}<b>${l.name}</b> (${l.delivery}, chega por volta de ${brShort(l.day)})`)}
      ${late.length === 1 ? 'entrega' : 'entregam'} depois de ${brDay(needBy)}, o dia em que a loja precisa receber.</p>
    <p class="hint">A conta usa o dia de hoje como dia do pedido.</p></div>`;
}

// ---------- Data para receber (na tela da cotação) ----------

function needByBox({ quote, canEdit, today, sheetLink }) {
  const open = quote.status === 'aberta';
  return html`<div class="status-box" id="receber">
    <p class="mute">${quote.need_by ? html`A loja precisa receber até <b>${brDay(quote.need_by)}</b>. A data vai no convite, no link do fornecedor e no pedido.`
      : 'Sem data para receber. Com a data, o convite e o pedido avisam o fornecedor, e a comparação mostra quem não entrega a tempo.'}</p>
    ${open && canEdit ? html`<form method="post" action="/cotacoes/${quote.id}/receber" class="inline">
      <label class="grow">Precisa receber até<input type="date" name="need_by" value="${quote.need_by || ''}" min="${today}" required></label>
      <button class="ghost" type="submit">${quote.need_by ? 'Mudar data' : 'Marcar data'}</button></form>
      ${quote.need_by ? html`<form method="post" action="/cotacoes/${quote.id}/receber"><input type="hidden" name="acao" value="tirar"><button class="sm ghost" type="submit">Tirar data</button></form>` : ''}` : ''}
    <p class="hint"><a href="${sheetLink}">Folha da cotação para imprimir</a>: a lista com espaço para o fornecedor escrever os preços à mão.</p>
  </div>`;
}

// ---------- Folha da cotação para imprimir ----------

function quoteSheet({ quote, items, shop, store, supplierName = null, today, deadline = '' }) {
  const rows = groupByCategory(items).map((g) => html`${g.label ? html`<tr class="grp"><td colspan="4"><b>${g.label}</b></td></tr>` : ''}${g.rows.map((it) => html`<tr>
    <td>${it.name}${it.note ? html`<br><span class="small">Obs.: ${it.note}</span>` : ''}</td>
    <td class="n">${formatQty(it.qty, it.unit)}</td><td class="blank"></td><td class="blank"></td></tr>`)}`);
  return html`<p class="noprint"><a href="/cotacoes/${quote.id}">← Voltar para a cotação</a> <button class="pri" type="button" data-print>Imprimir</button></p>
  <article class="card folha">
    <header><div><span class="lab">Pedido de cotação</span><h3>${quote.title}</h3><span class="small">${shop} · ${brDay(today)}</span></div>
      <div class="r">${supplierName ? html`Fornecedor: <b>${supplierName}</b>` : html`Fornecedor: ______________________`}</div></header>
    ${quote.need_by || deadline ? html`<p class="small">${deadline ? html`Responder até <b>${deadline}</b>. ` : ''}${quote.need_by ? html`Precisamos receber até <b>${brDay(quote.need_by)}</b>.` : ''}</p>` : ''}
    <table class="sheet"><thead><tr><th>Produto</th><th class="n">Quantidade</th><th>Preço por unidade (R$)</th><th>Marca ou observação</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <div class="lines">
      <p>Prazo de entrega: ____________________________</p>
      <p>Pagamento: _________________________________</p>
      <p>Preços válidos até: ____/____/______</p>
      <p>Frete (R$): ________ Pedido mínimo (R$): ________</p>
      <p>Nome de quem preencheu: ______________________</p>
    </div>
    ${storeDeliveryBox(store)}
    <p class="hint">Os preços desta folha são anotados no Cota Fácil por quem é da loja e entram na comparação junto com as respostas pelo link.</p>
  </article>`;
}

// ---------- Hoje ----------

function todayPage({ today, bills, deliveries, toCheck, replies, deadlines, needBy, links, storeName = null }) {
  const sum = (list) => list.reduce((a, p) => a + p.amount_cents, 0);
  const lateBills = bills.filter((p) => p.due_on < today);
  const todayBills = bills.filter((p) => p.due_on === today);
  const counts = links.filter((l) => l.n > 0);
  // Lembretes leves (como os primeiros passos) aparecem, mas não contam como pendência.
  const soft = counts.filter((l) => l.soft);
  const nothing = !bills.length && !deliveries.length && !toCheck && !replies.length && !deadlines.length && !needBy.length && counts.length === soft.length;
  const card = (title, body, href, label) => html`<div class="card"><h2>${title}</h2>${body}${href ? html`<p><a href="${href}">${label}</a></p>` : ''}</div>`;
  return html`<div class="top"><div><h1>Hoje</h1>
    <p class="mute">${brDay(today)}${storeName ? ` · ${storeName}` : ''}. O que pede atenção hoje, num lugar só.</p></div></div>
  ${nothing ? html`<div class="card"><div class="empty"><h2>Nada pendente para hoje</h2>
    <p class="mute">Sem contas vencendo, entregas atrasadas, respostas novas ou prazos de cotação para hoje.</p>
    <a class="btn" href="/cotacoes">Ir para as cotações</a></div></div>
    ${soft.length ? html`<div class="card"><ul class="qlist">${soft.map((l) => html`<li class="qrow"><a href="${l.href}"><b>${l.label}</b></a><span class="badge">${l.n}</span></li>`)}</ul></div>` : ''}` : html`<div class="grid2 hoje">
    ${bills.length ? card(`Contas para pagar: ${R(sum(bills))}`, html`<ul class="qlist">${[...lateBills, ...todayBills].map((p) => html`<li class="qrow">
        <a href="/contas#conta-${p.id}"><b>${p.supplier_name || 'Sem fornecedor'}</b></a>
        <span class="mute">${p.description || ''}${p.installments > 1 ? ` · parcela ${p.installment} de ${p.installments}` : ''}</span>
        <span class="badge${p.due_on < today ? ' new' : ' warn'}">${R(p.amount_cents)} · ${p.due_on < today ? `venceu ${brShort(p.due_on)}` : 'vence hoje'}</span></li>`)}</ul>
        ${lateBills.length ? html`<p class="small up">${plural(lateBills.length, 'conta vencida', 'contas vencidas')}, ${R(sum(lateBills))}.</p>` : ''}`, '/contas', 'Ir para A pagar') : ''}
    ${deliveries.length || toCheck ? card('Entregas', html`${deliveries.length ? html`<ul class="qlist">${deliveries.map((o) => html`<li class="qrow">
        <a href="/cotacoes/${o.quote_id}/pedidos#pedido-${o.invite_id}"><b>${o.supplier_name}</b></a><span class="mute">${o.title}</span>
        <span class="badge${o.due_on < today ? ' new' : ' warn'}">${o.due_on < today ? `atrasada desde ${brShort(o.due_on)}` : 'chega hoje'}</span></li>`)}</ul>` : ''}
        ${toCheck ? html`<p class="small">${plural(toCheck, 'pedido chegou', 'pedidos chegaram')} e falta conferir.</p>` : ''}`, '/entregas', 'Ver todas as entregas') : ''}
    ${replies.length ? card('Respostas novas', html`<ul class="qlist">${replies.map((r) => html`<li class="qrow">
        <a href="/cotacoes/${r.quote_id}/comparacao"><b>${r.title}</b></a><span class="mute">${r.names}</span><span class="badge ok">${plural(r.n, 'resposta', 'respostas')}</span></li>`)}</ul>`) : ''}
    ${deadlines.length ? card('Prazo das cotações termina hoje', html`<ul class="qlist">${deadlines.map((q) => html`<li class="qrow">
        <a href="/cotacoes/${q.id}"><b>${q.title}</b></a><span class="mute">até ${q.time} · ${q.responded} de ${q.invited} responderam</span></li>`)}</ul>`) : ''}
    ${needBy.length ? card('Precisa receber em breve', html`<ul class="qlist">${needBy.map((q) => html`<li class="qrow">
        <a href="/cotacoes/${q.id}"><b>${q.title}</b></a><span class="mute">${q.need_by < today ? `era para receber até ${brShort(q.need_by)}` : q.need_by === today ? 'precisa receber hoje' : `receber até ${brShort(q.need_by)}`}</span>
        <span class="badge warn">${q.status === 'aberta' ? 'cotação aberta' : 'pedido sem entrega'}</span></li>`)}</ul>`) : ''}
    ${counts.length ? card('Mais para ver', html`<ul class="qlist">${counts.map((l) => html`<li class="qrow"><a href="${l.href}"><b>${l.label}</b></a><span class="badge">${l.n}</span></li>`)}</ul>`) : ''}
  </div>`}`;
}

module.exports = { payExtra, boletoLaunchBox, holidaysBox, pixBox, paymentTermsCard, needByWarning, needByBox, quoteSheet, todayPage, brDay };
