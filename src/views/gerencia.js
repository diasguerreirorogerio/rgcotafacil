'use strict';

// Telas da vigésima rodada: convênios com empresas, cartão de crédito da loja, contratos da loja, obras e reformas,
// treinamentos da equipe, faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos de pagamento e agenda de
// impostos e obrigações.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const {
  CONTRACT_KINDS, ADJUST_INDEX, adjustPct, ABSENCE_KINDS, ABSENCE_JUSTIFY, minutesLabel, PAY_METHODS, docLabel,
  OBLIGATION_KINDS, OBLIGATION_SHIFT,
} = require('../core/management');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const monthShort = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3)}/${m.slice(2, 4)}`;
const shiftM = (month, k) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const num = (n) => String(n).replace('.', ',');
const moneyInput = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const approveOnly = html`<p class="hint">Só o dono da conta ou quem aprova compras lança aqui.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${v}</option>`);
const namesList = (id, names) => html`<datalist id="${id}">${names.map((n) => html`<option value="${n}">`)}</datalist>`;
const monthNav = (path, month, current, extra = '') => html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, -1)}${extra}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, 1)}${extra}">Mês seguinte</a>` : ''}`;
const del = (action, question, label = 'Apagar') => html`<form method="post" action="${action}" class="inline tight" data-confirm="${question}"><button class="sm ghost" type="submit">${label}</button></form>`;
const days = (n) => plural(Math.abs(n), 'dia', 'dias');
const MONTH_OPTS = Object.fromEntries(FULL_MONTHS.map((m, i) => [String(i + 1), m]));

// ---------- 1. Convênios com empresas ----------

function companiesPage({ rows, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Convênios com empresas</h1>
    <p class="mute">Os funcionários de uma empresa vizinha compram na loja e a empresa paga tudo de uma vez, no fim do mês (muitas descontam do salário).
      Cada pessoa pode ter um limite. No fechamento, o app soma por pessoa e monta o texto para mandar à empresa: quem manda é a loja.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fiado">Caderneta de fiado</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Empresa</th><th class="n">Em aberto</th><th class="n">Pessoas</th><th>Último fechamento</th><th class="n">A receber</th></tr></thead><tbody>
    ${rows.map(({ c, open, people, over, lastClosing, unpaid }) => html`<tr><td data-l="Empresa"><a href="/convenios/${c.id}"><b>${c.name}</b></a>${c.discount_pct ? html` <span class="badge">${num(c.discount_pct)}% de desconto</span>` : ''}</td>
      <td data-l="Em aberto" class="n">${R(open.total)}<span class="small mute"> · ${plural(open.count, 'compra', 'compras')}</span></td>
      <td data-l="Pessoas" class="n">${people}${over ? html` <span class="badge new">${over} passou do limite</span>` : ''}</td>
      <td data-l="Último fechamento">${lastClosing ? `${brDay(lastClosing.period_end)}${lastClosing.paid_on ? ' · pago' : ''}` : html`<span class="mute">nenhum</span>`}</td>
      <td data-l="A receber" class="n">${unpaid.n ? html`<b>${R(unpaid.t)}</b>` : html`<span class="mute">nada</span>`}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhuma empresa no convênio.</p></div>`}
  ${canEdit ? html`<form method="post" action="/convenios" class="card stackform"><h2>Cadastrar empresa</h2><div class="grid2">
      ${companyFieldsForm({})}</div><button class="pri" type="submit">Cadastrar</button></form>` : approveOnly}`;
}

const companyFieldsForm = (c) => html`<label>Nome da empresa<input name="name" maxlength="80" required value="${c.name || ''}" placeholder="Oficina do Zé"></label>
  <label>CNPJ (opcional)<input name="doc" inputmode="numeric" maxlength="20" value="${c.doc ? docLabel(c.doc) : ''}"></label>
  <label>Quem acerta na empresa<input name="contact" maxlength="80" value="${c.contact || ''}" placeholder="Márcia, do RH"></label>
  <label>Telefone ou WhatsApp<input name="phone" inputmode="tel" maxlength="30" value="${c.phone || ''}"></label>
  <label>Dias para pagar depois do fechamento<input name="due_days" inputmode="numeric" maxlength="2" value="${c.due_days ?? 10}"></label>
  <label>Desconto do convênio (%)<input name="discount_pct" inputmode="decimal" maxlength="5" value="${c.discount_pct ? num(c.discount_pct) : ''}" placeholder="0"></label>
  <label class="grow">Observação<input name="note" maxlength="200" value="${c.note || ''}" placeholder="Desconta no salário do dia 5"></label>`;

function companyPage({ c, members, allMembers, open, closing, closings, charge, today, canBuy, canEdit, saved, error }) {
  const nameOf = new Map(allMembers.map((m) => [m.id, m.person]));
  return html`<div class="top"><div><h1>${c.name}</h1>
    <p class="mute">${c.contact ? `Acerto com ${c.contact}` : 'Convênio'}${c.phone ? ` · ${c.phone}` : ''} · paga em ${days(c.due_days)} depois do fechamento${c.discount_pct ? ` · ${num(c.discount_pct)}% de desconto` : ''}${c.note ? ` · ${c.note}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/convenios">Todos os convênios</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${charge ? html`<div class="card"><h2>Fechamento de ${brDay(charge.closing.period_start)} a ${brDay(charge.closing.period_end)}</h2>
    <pre>${charge.text}</pre>
    <div class="acts">${charge.wa ? html`<a class="btn pri" href="${charge.wa}" target="_blank" rel="noopener">Abrir no WhatsApp</a>` : ''}
      <button class="btn ghost" type="button" data-copy="${charge.text}">Copiar o texto</button>
      <a class="btn ghost" href="/convenios/fechamentos/${charge.closing.id}/imprimir" target="_blank">Imprimir o extrato por pessoa</a></div>
    <p class="hint">O WhatsApp abre com o texto pronto. Quem manda é você.</p></div>` : ''}
  <div class="kpis"><div><b>${R(closing.total)}</b><span>em aberto (${plural(closing.count, 'compra', 'compras')})</span></div>
    ${closing.discount ? html`<div><b>${R(closing.net)}</b><span>a empresa paga, com o desconto</span></div>` : ''}<div><b>${members.length}</b><span>${members.length === 1 ? 'pessoa' : 'pessoas'} no convênio</span></div></div>
  ${canBuy && members.length ? html`<form method="post" action="/convenios/${c.id}/compras" class="card stackform"><h2>Anotar compra</h2><div class="grid2">
      <label>Quem comprou<select name="member_id" required><option value="">Escolha</option>${members.map((m) => html`<option value="${m.id}">${m.person}${m.badge ? ` (${m.badge})` : ''}${m.left != null ? ` · resta ${R(Math.max(0, m.left))}` : ''}</option>`)}</select></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="0,00"></label>
      <label>Dia<input type="date" name="bought_on" value="${today}" max="${today}"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Cupom 1234"></label>
      <label class="check"><input type="checkbox" name="over" value="1"> Passar do limite (com autorização da empresa)</label></div>
      <button class="pri" type="submit">Anotar compra</button></form>` : ''}
  <div class="card"><h2>Pessoas</h2>
    ${members.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th class="n">Usou</th><th class="n">Limite</th><th></th></tr></thead><tbody>
      ${members.map((m) => html`<tr><td data-l="Pessoa"><b>${m.person}</b>${m.badge ? html`<span class="small mute"> · ${m.badge}</span>` : ''}</td>
        <td data-l="Usou" class="n">${R(m.used)}${m.over ? html` <span class="badge new">passou ${R(-m.left)}</span>` : ''}</td>
        <td data-l="Limite" class="n">${m.limit_cents != null ? R(m.limit_cents) : html`<span class="mute">sem limite</span>`}</td>
        <td>${canEdit ? html`<details><summary class="small">Mudar</summary><form method="post" action="/convenios/pessoas/${m.id}/limite" class="inline">
          <label>Limite<input name="limit" inputmode="decimal" maxlength="12" value="${moneyInput(m.limit_cents)}" placeholder="sem limite"></label><button class="sm" type="submit">Salvar</button></form>
          ${del(`/convenios/pessoas/${m.id}/arquivar`, `Tirar ${m.person} do convênio? As compras continuam guardadas.`, 'Tirar do convênio')}</details>` : ''}</td></tr>`)}</tbody></table>`
      : html`<p class="mute">Ninguém cadastrado ainda.</p>`}
    ${canEdit ? html`<form method="post" action="/convenios/${c.id}/pessoas" class="inline">
      <label class="grow">Nome<input name="person" maxlength="80" required></label><label>Matrícula ou crachá<input name="badge" maxlength="30"></label>
      <label>Limite no mês<input name="limit" inputmode="decimal" maxlength="12" placeholder="sem limite"></label><button class="sm" type="submit">Cadastrar pessoa</button></form>` : ''}</div>
  <div class="card"><h2>Compras em aberto</h2>
    ${open.length ? html`<table class="stack"><thead><tr><th>Dia</th><th>Pessoa</th><th class="n">Valor</th><th></th></tr></thead><tbody>
      ${open.map((p) => html`<tr><td data-l="Dia">${shortDay(p.bought_on)}</td><td data-l="Pessoa">${nameOf.get(p.member_id) || 'Pessoa tirada da lista'}${p.note ? html`<span class="small mute"> · ${p.note}</span>` : ''}</td>
        <td data-l="Valor" class="n">${R(p.amount_cents)}</td><td>${canEdit ? del(`/convenios/compras/${p.id}/apagar`, 'Apagar esta compra?') : ''}</td></tr>`)}</tbody></table>` : html`<p class="mute">Nenhuma compra em aberto.</p>`}
    ${canEdit && open.length ? html`<form method="post" action="/convenios/${c.id}/fechar" class="inline"><label>Fechar as compras até<input type="date" name="period_end" value="${today}" max="${today}"></label>
      <button class="pri sm" type="submit">Fazer o fechamento</button></form>` : ''}</div>
  ${closings.length ? html`<div class="card"><h2>Fechamentos</h2><ul class="plain">${closings.map((x) => html`<li><a href="/convenios/${c.id}?fechamento=${x.id}">${brDay(x.period_start)} a ${brDay(x.period_end)}</a>:
      <b>${R(x.total_cents - x.discount_cents)}</b>${x.discount_cents ? html`<span class="small mute"> (de ${R(x.total_cents)})</span>` : ''}
      ${x.paid_on ? html` <span class="badge ok">pago em ${shortDay(x.paid_on)}${x.paid_cents !== x.total_cents - x.discount_cents ? `: ${R(x.paid_cents)}` : ''}</span>`
        : html`${x.due_on && x.due_on < today ? html` <span class="badge new">venceu em ${shortDay(x.due_on)}</span>` : x.due_on ? html`<span class="small mute"> · vence ${shortDay(x.due_on)}</span>` : ''}
        ${canEdit ? html`<details><summary class="small">Recebi</summary><form method="post" action="/convenios/fechamentos/${x.id}/pago" class="inline">
          <label>Valor<input name="paid" inputmode="decimal" maxlength="12" placeholder="${moneyInput(x.total_cents - x.discount_cents)}"></label>
          <label>Dia<input type="date" name="paid_on" value="${today}" max="${today}"></label><button class="sm" type="submit">Anotar</button></form>
          ${del(`/convenios/fechamentos/${x.id}/desfazer`, 'Desfazer este fechamento? As compras voltam para o mês em aberto.', 'Desfazer fechamento')}</details>` : ''}`}</li>`)}</ul></div>` : ''}
  ${canEdit ? html`<details class="card"><summary>Dados da empresa</summary><form method="post" action="/convenios/${c.id}/dados" class="stackform"><div class="grid2">${companyFieldsForm(c)}</div>
    <button class="sm" type="submit">Salvar</button></form><div class="acts">${del(`/convenios/${c.id}/arquivar`, `Tirar ${c.name} da lista? Os dados continuam guardados.`, 'Tirar da lista')}</div></details>` : ''}`;
}

function companyStatement({ c, cl, purchases, members, byMember, shop }) {
  const nameOf = new Map(members.map((m) => [m.id, m.person]));
  return html`<div class="folha"><h1>Extrato do convênio</h1>
    <p><b>${shop}</b> · Convênio com <b>${c.name}</b>${c.doc ? ` (CNPJ ${docLabel(c.doc)})` : ''}</p>
    <p>Compras de ${brDay(cl.period_start)} a ${brDay(cl.period_end)}${cl.due_on ? ` · pagamento até ${brDay(cl.due_on)}` : ''}</p>
    <table class="sheet"><thead><tr><th>Pessoa</th><th class="n">Total</th></tr></thead><tbody>
      ${byMember.map((m) => html`<tr><td>${m.person}</td><td class="n">${R(m.total)}</td></tr>`)}
      <tr class="grp"><td><b>Total</b></td><td class="n"><b>${R(cl.total_cents)}</b></td></tr>
      ${cl.discount_cents ? html`<tr><td>Desconto do convênio</td><td class="n">− ${R(cl.discount_cents)}</td></tr><tr class="grp"><td><b>A pagar</b></td><td class="n"><b>${R(cl.total_cents - cl.discount_cents)}</b></td></tr>` : ''}
    </tbody></table>
    <h2>Compras</h2><table class="sheet"><thead><tr><th>Dia</th><th>Pessoa</th><th>Observação</th><th class="n">Valor</th></tr></thead><tbody>
      ${purchases.map((p) => html`<tr><td>${brDay(p.bought_on)}</td><td>${nameOf.get(p.member_id) || ''}</td><td>${p.note}</td><td class="n">${R(p.amount_cents)}</td></tr>`)}</tbody></table></div>
  <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/convenios/${c.id}">Voltar</a></p>`;
}

// ---------- 2. Cartão de crédito da loja ----------

function cardsPage({ rows, today, saved, error }) {
  return html`<div class="top"><div><h1>Cartão de crédito da loja</h1>
    <p class="mute">As compras feitas no cartão da empresa (no balcão do atacado, na internet, de material da loja), parceladas ou não. O app põe cada parcela na fatura certa,
      pelo dia do fechamento, e lança a fatura em A pagar com um toque. Não anote aqui o número inteiro do cartão nem o código de segurança: só os 4 últimos números.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">A pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.map(({ c, info, invoices }) => html`<div class="card"><div class="acts" style="justify-content:space-between"><h2><a href="/cartoes/${c.id}">${c.name}${c.last4 ? ` final ${c.last4}` : ''}</a></h2>
      <span class="small mute">fecha dia ${c.closing_day} · vence dia ${c.due_day}</span></div>
    ${c.limit_cents != null ? html`<p class="small">Limite tomado: <b>${R(info.used)}</b> de ${R(c.limit_cents)}${info.left < 0 ? html` <span class="badge new">passou do limite</span>` : html` · livre ${R(info.left)}`}</p>` : ''}
    <table class="stack"><thead><tr><th>Fatura</th><th>Vence</th><th class="n">Total</th><th>A pagar</th></tr></thead><tbody>
      ${invoices.map((inv) => html`<tr><td data-l="Fatura"><a href="/cartoes/${c.id}?mes=${inv.month}">${monthFull(inv.month)}</a>${inv.month === info.open ? html` <span class="badge">aberta</span>` : ''}</td>
        <td data-l="Vence">${brDay(inv.due)}</td><td data-l="Total" class="n">${R(inv.total)}</td>
        <td data-l="A pagar">${inv.launched ? (inv.launched.payable_cents != null && inv.launched.payable_cents !== inv.total ? html`<span class="badge warn">lançada ${R(inv.launched.payable_cents)}, mudou</span>` : html`<span class="badge ok">lançada</span>`) : html`<span class="mute small">não lançada</span>`}</td></tr>`)}</tbody></table></div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhum cartão cadastrado.</p></div>` : ''}
  <form method="post" action="/cartoes" class="card stackform"><h2>Cadastrar cartão</h2><div class="grid2">
    <label>Nome<input name="name" maxlength="60" required placeholder="Cartão PJ do banco"></label><label>4 últimos números (opcional)<input name="last4" inputmode="numeric" maxlength="4" pattern="\\d{4}"></label>
    <label>Dia do fechamento<input name="closing_day" inputmode="numeric" maxlength="2" required placeholder="25"></label><label>Dia do vencimento<input name="due_day" inputmode="numeric" maxlength="2" required placeholder="5"></label>
    <label>Limite (opcional)<input name="limit" inputmode="decimal" maxlength="12"></label></div>
    <p class="hint">O fechamento e o vencimento estão na fatura do cartão. Compra feita depois do fechamento vai para a fatura seguinte.</p>
    <button class="pri" type="submit">Cadastrar</button></form>`;
}

function cardPage({ c, info, month, inv, launched, futureTotal, recent, suppliers, today, saved, error }) {
  const changed = launched && launched.payable_cents != null && launched.payable_cents !== inv.total;
  return html`<div class="top"><div><h1>${c.name}${c.last4 ? ` final ${c.last4}` : ''} · fatura de ${monthFull(month)}</h1>
    <p class="mute">Fecha dia ${c.closing_day}, vence dia ${c.due_day}${c.limit_cents != null ? ` · limite ${R(c.limit_cents)}, tomado ${R(info.used)}` : ''}.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/cartoes/${c.id}?mes=${shiftM(month, -1)}">Fatura anterior</a><a class="btn sm ghost" href="/cartoes/${c.id}?mes=${shiftM(month, 1)}">Fatura seguinte</a>
      <a class="btn sm ghost" href="/cartoes">Todos os cartões</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(inv.total)}</b><span>nesta fatura, vence ${brDay(inv.due)}</span></div><div><b>${R(futureTotal)}</b><span>em parcelas das faturas seguintes</span></div></div>
  <div class="card"><h2>Lançamentos da fatura</h2>
    ${inv.lines.length ? html`<table class="stack"><thead><tr><th>Compra</th><th>Dia</th><th>Parcela</th><th class="n">Valor</th></tr></thead><tbody>
      ${inv.lines.map((l) => html`<tr><td data-l="Compra"><b>${l.purchase.description}</b>${l.purchase.supplier_name ? html`<span class="small mute"> · ${l.purchase.supplier_name}</span>` : ''}</td>
        <td data-l="Dia">${brDay(l.purchase.bought_on)}</td><td data-l="Parcela">${l.of > 1 ? `${l.n} de ${l.of}` : 'à vista'}</td><td data-l="Valor" class="n">${R(l.cents)}</td></tr>`)}</tbody></table>`
      : html`<p class="mute">Nenhuma compra nesta fatura.</p>`}
    ${inv.total ? html`<form method="post" action="/cartoes/${c.id}/lancar" class="inline"><input type="hidden" name="mes" value="${month}">
      ${launched && launched.paid_at ? html`<p class="small"><span class="badge ok">paga em A pagar</span></p>`
        : launched && launched.payable_cents != null ? html`<p class="small">Lançada em A pagar com ${R(launched.payable_cents)}.${changed ? ' A fatura mudou depois.' : ''}</p>${changed ? html`<button class="sm pri" type="submit">Atualizar o valor em A pagar</button>` : ''}`
        : html`<button class="sm pri" type="submit">Lançar a fatura em A pagar (${R(inv.total)}, vence ${brDay(inv.due)})</button>`}</form>` : ''}</div>
  <form method="post" action="/cartoes/${c.id}/compras" class="card stackform"><h2>Anotar compra no cartão</h2><div class="grid2">
    <label class="grow">O que foi comprado<input name="description" maxlength="120" required placeholder="Prateleiras para o depósito"></label>
    <label>Onde<input name="supplier_name" maxlength="80" list="lojas-cartao"></label>
    <label>Valor total<input name="amount" inputmode="decimal" maxlength="12" required></label><label>Parcelas<input name="installments" inputmode="numeric" maxlength="2" value="1"></label>
    <label>Dia da compra<input type="date" name="bought_on" value="${today}" max="${today}"></label><label>Categoria (opcional)<input name="category" maxlength="40" placeholder="Material da loja"></label></div>
    <button class="pri" type="submit">Anotar</button></form>${namesList('lojas-cartao', suppliers)}
  ${recent.length ? html`<div class="card"><h2>Últimas compras</h2><ul class="plain">${recent.map((p) => html`<li>${brDay(p.bought_on)}: ${p.description} · <b>${R(p.amount_cents)}</b>${p.installments > 1 ? ` em ${p.installments}x` : ''}
    ${del(`/cartoes/compras/${p.id}/apagar`, `Apagar a compra "${p.description}"? As parcelas saem das faturas.`)}</li>`)}</ul></div>` : ''}
  <details class="card"><summary>Tirar o cartão da lista</summary><p class="small mute">As compras continuam guardadas. As faturas já lançadas continuam em A pagar.</p>
    ${del(`/cartoes/${c.id}/arquivar`, `Tirar ${c.name} da lista?`, 'Tirar da lista')}</details>`;
}

// ---------- 3. Contratos da loja ----------

const CONTRACT_BADGE = {
  vencido: html`<span class="badge new">acabou</span>`, aviso: html`<span class="badge new">no prazo do aviso prévio</span>`, vence: html`<span class="badge warn">acaba em breve</span>`,
  ativo: html`<span class="badge ok">em dia</span>`, indeterminado: html`<span class="badge">sem data para acabar</span>`, renovado: html`<span class="badge">renova sozinho</span>`,
};

function contractsPage({ rows, monthly, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Contratos da loja</h1>
    <p class="mute">Aluguel, internet, sistema, alarme, contador: quando cada contrato acaba, até quando avisar que não quer renovar (o aviso prévio) e quando vem o reajuste.
      O app avisa em Hoje quando um contrato entra no prazo do aviso prévio, para não ficar preso a mais um ano sem querer.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/fixas">Contas fixas</a><a class="btn sm ghost" href="/seguros">Seguros</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="kpis"><div><b>${rows.length}</b><span>${rows.length === 1 ? 'contrato' : 'contratos'}</span></div><div><b>${R(monthly)}</b><span>por mês, somando os valores anotados</span></div></div>` : ''}
  ${rows.map(({ c, s, adjust, events }) => html`<div class="card"><div class="acts" style="justify-content:space-between"><h2>${c.title}</h2>${CONTRACT_BADGE[s.state]}</div>
    <p class="small">${CONTRACT_KINDS[c.kind]}${c.party ? ` com ${c.party}` : ''}${c.monthly_cents != null ? html` · <b>${R(c.monthly_cents)}</b> por mês` : ''}</p>
    <p class="small mute">Desde ${brDay(c.starts_on)}${c.ends_on ? ` até ${brDay(c.ends_on)}${s.left >= 0 ? ` (${days(s.left)})` : ''}` : ''}${c.auto_renew ? ' · renova sozinho' : ''}
      ${s.noticeBy ? ` · avisar até ${brDay(s.noticeBy)}${c.notice_days ? ` (${days(c.notice_days)} antes)` : ''}` : ''}${adjust ? ` · próximo reajuste ${brDay(adjust)}${c.adjust_index !== 'nenhum' ? ` pelo ${ADJUST_INDEX[c.adjust_index]}` : ''}` : ''}</p>
    ${c.penalty ? html`<p class="small">Multa para sair antes: ${c.penalty}</p>` : ''}${c.note ? html`<p class="small mute">${c.note}</p>` : ''}
    ${s.state === 'aviso' ? html`<p class="small"><b>${c.auto_renew ? 'Se não quiser renovar, avise agora.' : 'Já passou do dia de avisar: confira o contrato.'}</b></p>` : ''}
    ${events.length ? html`<ul class="plain small">${events.map((e) => html`<li>${brDay(e.day)}: ${e.kind === 'reajuste' ? html`reajuste de ${e.old_cents != null ? R(e.old_cents) : '?'} para ${R(e.new_cents)}${adjustPct(e.old_cents, e.new_cents) != null ? ` (${num(adjustPct(e.old_cents, e.new_cents))}%)` : ''}`
      : `renovado até ${brDay(e.new_end)}`}${e.note ? ` · ${e.note}` : ''}</li>`)}</ul>` : ''}
    ${canEdit ? html`<div class="acts"><details><summary class="small">Anotar reajuste</summary><form method="post" action="/contratos/${c.id}/reajuste" class="inline">
        <label>Valor novo por mês<input name="monthly" inputmode="decimal" maxlength="12" required></label><label>A partir de<input type="date" name="day" value="${today}"></label>
        <label>Observação<input name="note" maxlength="120" placeholder="IGP-M de 12 meses"></label><button class="sm" type="submit">Salvar</button></form></details>
      ${c.ends_on ? html`<details><summary class="small">Renovar</summary><form method="post" action="/contratos/${c.id}/renovar" class="inline">
        <label>Por mais<select name="months"><option value="12">12 meses</option><option value="24">24 meses</option><option value="36">36 meses</option><option value="6">6 meses</option></select></label>
        <label>ou até<input type="date" name="ends_on"></label><button class="sm" type="submit">Renovar</button></form></details>` : ''}
      ${del(`/contratos/${c.id}/arquivar`, `Tirar ${c.title} da lista? Os dados continuam guardados.`, 'Tirar da lista')}</div>` : ''}</div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhum contrato anotado.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/contratos" class="card stackform"><h2>Anotar contrato</h2><div class="grid2">
      <label>Nome<input name="title" maxlength="80" required placeholder="Aluguel da loja"></label><label>Tipo<select name="kind">${opts(CONTRACT_KINDS, 'aluguel')}</select></label>
      <label>Com quem<input name="party" maxlength="80" placeholder="Imobiliária Central"></label><label>Valor por mês<input name="monthly" inputmode="decimal" maxlength="12"></label>
      <label>Começou em<input type="date" name="starts_on" required></label><label>Acaba em (vazio se não tem fim)<input type="date" name="ends_on"></label>
      <label>Aviso prévio (dias antes do fim)<input name="notice_days" inputmode="numeric" maxlength="3" placeholder="30"></label>
      <label class="check"><input type="checkbox" name="auto_renew" value="1"> Renova sozinho se ninguém avisar</label>
      <label>Mês do reajuste<select name="adjust_month"><option value="">Sem reajuste anotado</option>${opts(MONTH_OPTS, '')}</select></label>
      <label>Índice<select name="adjust_index">${opts(ADJUST_INDEX, 'igpm')}</select></label>
      <label class="grow">Multa para sair antes<input name="penalty" maxlength="160" placeholder="3 aluguéis, proporcional ao tempo que falta"></label>
      <label class="grow">Observação<input name="note" maxlength="200"></label></div>
      <button class="pri" type="submit">Anotar</button></form>` : approveOnly}`;
}

// ---------- 4. Obras e reformas ----------

const pctBar = (pct, over) => (pct == null ? '' : html`<span class="meter${over ? ' over' : ''}" title="${num(pct)}%"><i data-w="${Math.min(100, Math.max(0, pct))}"></i></span>`);

function projectsPage({ rows, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Obras e reformas</h1>
    <p class="mute">Pintura, câmara fria nova, troca do piso, reforma do banheiro: o orçamento de cada obra, por etapa, e cada gasto anotado. O app mostra quanto já foi,
      quanto falta e quando a obra passou do previsto.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/orcamentos-servico">Orçamentos de serviço</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.map(({ p, s }) => html`<div class="card"><div class="acts" style="justify-content:space-between"><h2><a href="/obras/${p.id}">${p.title}</a></h2>
      ${p.done_on ? html`<span class="badge ok">concluída</span>` : s.over ? html`<span class="badge new">passou do orçamento</span>` : p.target_on && p.target_on < today ? html`<span class="badge warn">passou da previsão</span>` : html`<span class="badge">em andamento</span>`}</div>
    <p class="small">Gasto <b>${R(s.spent)}</b>${s.budget != null ? html` de ${R(s.budget)} ${pctBar(s.pct, s.over)} ${s.over ? html`<b>${R(-s.left)} acima</b>` : `falta ${R(s.left)}`}` : ''}${s.unpaid ? ` · ${R(s.unpaid)} ainda a pagar` : ''}</p></div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhuma obra cadastrada.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/obras" class="card stackform"><h2>Cadastrar obra</h2><div class="grid2">
      <label>Nome<input name="title" maxlength="80" required placeholder="Reforma da padaria"></label><label>Orçamento total<input name="budget" inputmode="decimal" maxlength="12"></label>
      <label>Começa em<input type="date" name="starts_on"></label><label>Previsão de terminar<input type="date" name="target_on"></label>
      <label class="grow">Observação<input name="note" maxlength="200"></label></div><button class="pri" type="submit">Cadastrar</button></form>` : approveOnly}`;
}

function projectPage({ p, s, costs, stages, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>${p.title}</h1>
    <p class="mute">${p.starts_on ? `Começou em ${brDay(p.starts_on)}` : 'Sem data de começo'}${p.target_on ? ` · previsão ${brDay(p.target_on)}` : ''}${p.done_on ? ` · concluída em ${brDay(p.done_on)}` : ''}${p.note ? ` · ${p.note}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/obras">Todas as obras</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(s.spent)}</b><span>gasto até agora</span></div>
    ${s.budget != null ? html`<div><b>${s.over ? `${R(-s.left)} acima` : R(s.left)}</b><span>${s.over ? 'do orçamento' : `falta do orçamento de ${R(s.budget)}`}</span></div>` : ''}
    ${s.unpaid ? html`<div><b>${R(s.unpaid)}</b><span>anotado e ainda não pago</span></div>` : ''}</div>
  ${s.budget != null && s.stageBudgets > s.budget ? html`<p class="hint">As etapas somam ${R(s.stageBudgets)}, mais que o orçamento total.</p>` : ''}
  ${s.stages.length ? html`<div class="card"><h2>Por etapa</h2><table class="stack"><thead><tr><th>Etapa</th><th class="n">Orçado</th><th class="n">Gasto</th><th>Situação</th></tr></thead><tbody>
    ${s.stages.map((x) => html`<tr><td data-l="Etapa"><b>${x.stage}</b></td><td data-l="Orçado" class="n">${x.budget != null ? R(x.budget) : html`<span class="mute">sem orçamento</span>`}</td>
      <td data-l="Gasto" class="n">${R(x.spent)}</td><td data-l="Situação">${x.budget != null ? html`${pctBar(x.pct, x.over)} ${x.over ? html`<b>${R(-x.left)} acima</b>` : `falta ${R(x.left)}`}` : ''}</td></tr>`)}</tbody></table></div>` : ''}
  ${canEdit ? html`<form method="post" action="/obras/${p.id}/gastos" class="card stackform"><h2>Anotar gasto</h2><div class="grid2">
      <label class="grow">O que foi<input name="description" maxlength="120" required placeholder="Tinta e massa corrida"></label>
      <label>Etapa<input name="stage" maxlength="50" list="etapas-obra" placeholder="Pintura"></label><label>Valor<input name="amount" inputmode="decimal" maxlength="12" required></label>
      <label>Quem recebeu<input name="supplier_name" maxlength="80" placeholder="Loja de material, pedreiro"></label><label>Dia<input type="date" name="spent_on" value="${today}" max="${today}"></label>
      <label class="check"><input type="checkbox" name="unpaid" value="1"> Ainda não foi pago</label></div>
      <button class="pri" type="submit">Anotar</button></form>
    <form method="post" action="/obras/${p.id}/etapas" class="card inline"><label>Etapa<input name="stage" maxlength="50" required list="etapas-obra" placeholder="Elétrica"></label>
      <label>Orçamento da etapa<input name="budget" inputmode="decimal" maxlength="12" required></label><button class="sm" type="submit">Salvar orçamento da etapa</button></form>
    ${namesList('etapas-obra', stages.length ? stages : ['Demolição', 'Alvenaria', 'Elétrica', 'Hidráulica', 'Piso', 'Pintura', 'Equipamentos', 'Mão de obra'])}` : ''}
  <div class="card"><h2>Gastos</h2>${costs.length ? html`<table class="stack"><thead><tr><th>Dia</th><th>O que foi</th><th>Etapa</th><th class="n">Valor</th><th></th></tr></thead><tbody>
    ${costs.map((g) => html`<tr><td data-l="Dia">${shortDay(g.spent_on)}</td><td data-l="O que foi">${g.description}${g.supplier_name ? html`<span class="small mute"> · ${g.supplier_name}</span>` : ''}</td>
      <td data-l="Etapa">${g.stage || html`<span class="mute">Geral</span>`}</td><td data-l="Valor" class="n">${R(g.amount_cents)}${g.paid ? '' : html` <span class="badge warn">a pagar</span>`}</td>
      <td>${canEdit ? html`${g.paid ? '' : html`<form method="post" action="/obras/gastos/${g.id}/pago" class="inline tight"><button class="sm ghost" type="submit">Paguei</button></form>`}${del(`/obras/gastos/${g.id}/apagar`, 'Apagar este gasto?')}` : ''}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhum gasto anotado.</p>`}</div>
  ${canEdit ? html`<div class="acts"><form method="post" action="/obras/${p.id}/concluir" class="inline tight"><button class="sm" type="submit">${p.done_on ? 'Reabrir a obra' : 'Marcar como concluída'}</button></form>
    ${del(`/obras/${p.id}/arquivar`, `Tirar ${p.title} da lista? Os dados continuam guardados.`, 'Tirar da lista')}</div>` : ''}`;
}

// ---------- 5. Treinamentos da equipe ----------

const TRAIN_BADGE = { vencido: html`<span class="badge new">vencido</span>`, vence: html`<span class="badge warn">vence logo</span>`, valido: html`<span class="badge ok">válido</span>`, sem_validade: '' };

function trainingsPage({ people, alerts, recent, courses, names, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Treinamentos da equipe</h1>
    <p class="mute">Quem fez qual curso, quando e até quando vale: boas práticas de manipulação de alimentos, primeiros socorros, brigada, NR-12 do fatiador e do moedor.
      Guarde o certificado em Fotos e comprovantes. O app avisa em Hoje quando um treinamento vence nos próximos 30 dias.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/documentos-loja">Documentos da loja</a><a class="btn sm ghost" href="/fotos">Fotos e comprovantes</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${alerts.length ? html`<div class="card"><h2>Para renovar</h2><ul class="plain">${alerts.map(({ t, s, person }) => html`<li><b>${person}</b>: ${t.course} ${TRAIN_BADGE[s.state]}
    <span class="small mute">${s.state === 'vencido' ? `venceu em ${brDay(t.expires_on)}` : `vence em ${brDay(t.expires_on)} (${days(s.left)})`}</span></li>`)}</ul></div>` : ''}
  ${people.length ? html`<div class="card"><h2>Por pessoa</h2><table class="stack"><thead><tr><th>Pessoa</th><th>Cursos</th></tr></thead><tbody>
    ${people.map((g) => html`<tr><td data-l="Pessoa"><b>${g.person}</b></td><td data-l="Cursos">${g.items.map(({ t, s }, i) => html`${i ? html`<br>` : ''}${t.course}
      <span class="small mute">(${shortDay(t.done_on)}/${t.done_on.slice(2, 4)}${t.expires_on ? `, até ${brDay(t.expires_on)}` : ''})</span> ${TRAIN_BADGE[s.state]}`)}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum treinamento anotado.</p></div>`}
  ${canEdit ? html`<form method="post" action="/treinamentos" class="card stackform"><h2>Anotar treinamento</h2><div class="grid2">
      <label class="grow">Quem fez (um nome por linha)<textarea name="people" rows="3" maxlength="2000" required placeholder="Bruno&#10;Carla"></textarea></label>
      <label class="grow">Curso<input name="course" maxlength="100" required list="cursos"></label><label>Quem deu<input name="provider" maxlength="80" placeholder="Sebrae, Senac, bombeiros"></label>
      <label>Dia<input type="date" name="done_on" value="${today}" max="${today}"></label><label>Vale por (meses)<input name="valid_months" inputmode="numeric" maxlength="3" placeholder="12"></label>
      <label>Horas<input name="hours" inputmode="decimal" maxlength="5"></label><label class="grow">Observação<input name="note" maxlength="160"></label></div>
      <button class="pri" type="submit">Anotar</button></form>${namesList('cursos', courses)}` : approveOnly}
  ${canEdit && recent.length ? html`<details class="card"><summary>Últimos lançamentos</summary><ul class="plain small">${recent.map((t) => html`<li>${brDay(t.done_on)}: ${t.person}, ${t.course}${t.provider ? ` (${t.provider})` : ''}
    ${del(`/treinamentos/${t.id}/apagar`, 'Apagar este treinamento?')}</li>`)}</ul></details>` : ''}`;
}

// ---------- 6. Faltas e atrasos ----------

function absencesPage({ rows, summary, month, current, person, history, historySummary, names, today, hasStore, saved, error }) {
  const line = (r) => html`${ABSENCE_KINDS[r.kind]}${r.minutes ? ` de ${minutesLabel(r.minutes)}` : ''} · ${ABSENCE_JUSTIFY[r.justified] || ''}${r.note ? ` · ${r.note}` : ''}`;
  return html`<div class="top"><div><h1>Faltas e atrasos · ${monthFull(month)}</h1>
    <p class="mute">Faltas, atrasos e saídas mais cedo de cada pessoa, para conversar com base no que aconteceu e para o fechamento da folha.
      Só o dono e quem aprova veem esta tela. Não precisa escrever o motivo de saúde: basta marcar que tem atestado.</p></div>
    <div class="acts end">${monthNav('/ausencias', month, current)}<a class="btn sm ghost" href="/banco-horas">Banco de horas</a><a class="btn sm ghost" href="/escala">Escala</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${summary.length ? html`<div class="card"><h2>Resumo do mês</h2><table class="stack"><thead><tr><th>Pessoa</th><th class="n">Faltas</th><th class="n">Atrasos</th><th class="n">Saídas</th><th class="n">Tempo</th></tr></thead><tbody>
    ${summary.map((g) => html`<tr><td data-l="Pessoa"><a href="/ausencias?mes=${month}&pessoa=${encodeURIComponent(g.person)}"><b>${g.person}</b></a></td>
      <td data-l="Faltas" class="n">${g.faltas}${g.faltasSem ? html` <span class="badge new">${g.faltasSem} sem justificativa</span>` : ''}</td>
      <td data-l="Atrasos" class="n">${g.atrasos}</td><td data-l="Saídas" class="n">${g.saidas}</td><td data-l="Tempo" class="n">${g.minutes ? minutesLabel(g.minutes) : ''}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nada anotado neste mês.</p></div>`}
  ${history ? html`<div class="card"><h2>${person} nos últimos 12 meses</h2>
    ${historySummary ? html`<p class="small">${plural(historySummary.faltas, 'falta', 'faltas')} (${historySummary.faltasSem} sem justificativa) · ${plural(historySummary.atrasos, 'atraso', 'atrasos')} · ${plural(historySummary.saidas, 'saída', 'saídas')}${historySummary.minutes ? ` · ${minutesLabel(historySummary.minutes)}` : ''}</p>` : ''}
    <ul class="plain small">${history.map((r) => html`<li>${brDay(r.day)}: ${line(r)}</li>`)}</ul></div>` : ''}
  ${hasStore ? html`<form method="post" action="/ausencias" class="card stackform"><h2>Anotar</h2><div class="grid2">
      <label>Pessoa<input name="person" maxlength="80" required list="equipe-faltas"></label><label>O que houve<select name="kind">${opts(ABSENCE_KINDS, 'falta')}</select></label>
      <label>Dia<input type="date" name="day" value="${today}" max="${today}"></label><label>Tempo (atraso ou saída)<input name="minutes" maxlength="6" placeholder="20 ou 1:15"></label>
      <label>Justificativa<select name="justified">${opts(ABSENCE_JUSTIFY, 'nao')}</select></label><label class="grow">Observação<input name="note" maxlength="120" placeholder="Ônibus quebrou"></label></div>
      <button class="pri" type="submit">Anotar</button></form>${namesList('equipe-faltas', names)}` : html`<p class="hint">Escolha uma loja no alto da tela para lançar aqui.</p>`}
  ${rows.length ? html`<div class="card"><h2>Lançamentos do mês</h2><ul class="plain small">${rows.map((r) => html`<li>${brDay(r.day)}: <b>${r.person}</b>, ${line(r)}
    ${del(`/ausencias/${r.id}/apagar`, 'Apagar este lançamento?')}</li>`)}</ul></div>` : ''}`;
}

// ---------- 7. Mural de avisos ----------

function noticesPage({ rows, multi, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Mural de avisos</h1>
    <p class="mute">Recados para toda a equipe: mudança de horário, regra nova do caixa, inventário no domingo. Cada pessoa marca que leu, e quem publicou vê quem ainda não leu.
      Os avisos novos aparecem em Hoje para quem não leu.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tarefas">Tarefas da equipe</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.map(({ n, mine, who, store }) => html`<div class="card${n.pinned ? ' pinned' : ''}"><div class="acts" style="justify-content:space-between"><h2>${n.title}${n.pinned ? html` <span class="badge">fixado</span>` : ''}</h2>
      ${mine ? html`<span class="badge ok">você leu</span>` : html`<form method="post" action="/mural/${n.id}/li" class="inline tight"><button class="sm pri" type="submit">Li o aviso</button></form>`}</div>
    ${n.body ? html`<p class="pre">${n.body}</p>` : ''}
    <p class="small mute">${n.created_by} · ${brDay(n.created_at.slice(0, 10))}${multi ? ` · ${store || 'todas as lojas'}` : ''}${n.expires_on ? ` · fica até ${brDay(n.expires_on)}` : ''}</p>
    ${who ? html`<p class="small">${who.pending.length ? html`Falta ler: <b>${who.pending.map((p) => p.name).join(', ')}</b>` : 'Todo mundo leu.'}${who.read.length ? html`<span class="mute"> · Leram: ${who.read.map((p) => p.name).join(', ')}</span>` : ''}</p>` : ''}
    ${canEdit ? html`<div class="acts">${del(`/mural/${n.id}/arquivar`, 'Tirar este aviso do mural?', 'Tirar do mural')}</div>` : ''}</div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhum aviso no mural.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/mural" class="card stackform"><h2>Publicar aviso</h2>
      <label>Título<input name="title" maxlength="100" required placeholder="Inventário no domingo às 7h"></label>
      <label>Recado<textarea name="body" rows="4" maxlength="1500"></textarea></label><div class="grid2">
      <label>Fica no mural até (opcional)<input type="date" name="expires_on" min="${today}"></label>
      <label class="check"><input type="checkbox" name="pinned" value="1"> Fixar no alto</label>
      ${multi ? html`<label class="check"><input type="checkbox" name="all_stores" value="1"> Para todas as lojas</label>` : ''}</div>
      <button class="pri" type="submit">Publicar</button></form>` : ''}`;
}

// ---------- 8. Pesquisa de satisfação ----------

function surveyPage({ s, url, month, current, summary, answers, months, defaultQuestion, shop, canEdit, showContact, saved, error }) {
  const npsText = (n) => (n == null ? '—' : String(n));
  return html`<div class="top"><div><h1>Pesquisa de satisfação</h1>
    <p class="mute">Um link para os clientes darem uma nota de 0 a 10 e deixarem um comentário, sem cadastro. Ponha o cartaz no caixa ou mande o link no WhatsApp.
      A nota de recomendação (NPS) é a parte de clientes que dão 9 ou 10 menos a parte dos que dão de 0 a 6.</p></div>
    <div class="acts end">${s ? monthNav('/pesquisa', month, current) : ''}<a class="btn sm ghost" href="/reclamacoes">Reclamações</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${s ? html`<div class="card"><h2>${s.enabled ? 'Link da pesquisa' : 'Pesquisa desligada'}</h2>
    ${s.enabled ? html`<p><a href="${url}" target="_blank" rel="noopener">${url}</a></p><div class="acts"><button class="btn sm ghost" type="button" data-copy="${url}">Copiar o link</button>
      <a class="btn sm ghost" href="/pesquisa/cartaz" target="_blank">Imprimir cartaz</a>
      ${canEdit ? html`<form method="post" action="/pesquisa/novo-link" class="inline tight" data-confirm="Criar um link novo? O link antigo para de funcionar."><button class="sm ghost" type="submit">Trocar o link</button></form>` : ''}</div>`
      : html`<p class="mute">O link não aceita respostas enquanto a pesquisa estiver desligada.</p>`}</div>
  <div class="kpis"><div><b>${npsText(summary.nps)}</b><span>nota de recomendação em ${monthFull(month)}</span></div><div><b>${summary.average != null ? num(summary.average) : '—'}</b><span>nota média</span></div>
    <div><b>${summary.count}</b><span>${summary.count === 1 ? 'resposta' : 'respostas'}</span></div></div>
  ${summary.count ? html`<div class="card"><p class="small">${summary.promoters} recomendam (9 e 10) · ${summary.passives} neutros (7 e 8) · ${summary.detractors} não recomendam (0 a 6)</p>
    <table class="stack"><thead><tr><th>Mês</th><th class="n">Respostas</th><th class="n">NPS</th><th class="n">Média</th></tr></thead><tbody>
      ${months.map((m) => html`<tr><td data-l="Mês">${monthShort(m.month)}</td><td data-l="Respostas" class="n">${m.count}</td><td data-l="NPS" class="n">${npsText(m.nps)}</td><td data-l="Média" class="n">${m.average != null ? num(m.average) : ''}</td></tr>`)}</tbody></table></div>` : ''}
  ${answers.length ? html`<div class="card"><h2>Respostas do mês</h2><ul class="plain">${answers.map((a) => html`<li><b class="${a.score >= 9 ? 'ok' : a.score <= 6 ? 'neg' : ''}">${a.score}</b> · ${brDay(a.answered_on)}
    ${a.comment ? html`<br><span class="pre">${a.comment}</span>` : ''}${showContact && a.contact ? html`<br><span class="small">Contato: ${a.contact}</span>` : ''}
    ${canEdit ? del(`/pesquisa/respostas/${a.id}/esconder`, 'Esconder esta resposta? Ela sai das contas.', 'Esconder') : ''}</li>`)}</ul></div>` : ''}` : html`<div class="card empty"><p class="mute">A pesquisa ainda não foi criada.</p></div>`}
  ${canEdit ? html`<form method="post" action="/pesquisa" class="card stackform"><h2>${s ? 'Mudar a pesquisa' : 'Criar a pesquisa'}</h2>
      <label>Nome da loja na pesquisa<input name="title" maxlength="80" required value="${s ? s.title : shop}"></label>
      <label>Pergunta<input name="question" maxlength="160" value="${s ? s.question : defaultQuestion}"></label>
      <label class="check"><input type="checkbox" name="enabled" value="1"${!s || s.enabled ? html` checked` : ''}> Aceitando respostas</label>
      <button class="pri" type="submit">Salvar</button></form>` : ''}`;
}

function surveyForm({ s, error, values }) {
  const v = values.score == null ? '' : String(values.score);
  return html`<div class="vitrine"><h1>${s.title}</h1>
    ${error ? errorBox(error) : ''}
    <form method="post" action="/avalie/${s.token}" class="stackform"><div class="card"><h2>${s.question || 'De 0 a 10, quanto você recomendaria a nossa loja para um amigo?'}</h2>
      <div class="nota" role="radiogroup" aria-label="Nota de 0 a 10">${Array.from({ length: 11 }, (_, i) => html`<label class="nota-op"><input type="radio" name="score" value="${i}"${v === String(i) ? html` checked` : ''} required><span>${i}</span></label>`)}</div>
      <p class="small mute">0 = não recomendaria · 10 = recomendaria com certeza</p>
      <label>Quer contar o motivo? (opcional)<textarea name="comment" rows="3" maxlength="600">${values.comment || ''}</textarea></label>
      <label>Seu nome ou telefone, se quiser resposta (opcional)<input name="contact" maxlength="80" value="${values.contact || ''}"></label>
      <p class="hint">Sua resposta vai só para a loja.</p>
      <button class="pri" type="submit">Enviar</button></div></form>
    <p class="small mute">Pesquisa feita no Cota Fácil.</p></div>`;
}

const surveyGone = () => html`<div class="vitrine"><h1>Pesquisa fora do ar</h1><p class="mute">Este link não está aceitando respostas. Obrigado mesmo assim!</p></div>`;
const surveyThanks = ({ s, score }) => html`<div class="vitrine"><h1>Obrigado!</h1><p>${s.title} recebeu sua nota ${score}.${score <= 6 ? ' Sentimos muito pela experiência: vamos melhorar.' : ''}</p></div>`;

function surveyPoster({ s, url }) {
  return html`<div class="folha cartaz"><h1>${s.title}</h1><p class="big">Sua opinião importa!</p><p>${s.question}</p>
    <p class="big"><b>${url}</b></p><p class="small">Abra o link no celular. Leva 10 segundos e não precisa de cadastro.</p></div>
  <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/pesquisa">Voltar</a></p>`;
}

// ---------- 9. Recibos de pagamento ----------

function receiptsPage({ rows, total, month, current, payees, today, hasStore, saved, error }) {
  return html`<div class="top"><div><h1>Recibos de pagamento · ${monthFull(month)}</h1>
    <p class="mute">Para quem recebe da loja sem nota: diarista, frete avulso, conserto, ajudante de descarga. O recibo sai numerado, com o valor por extenso,
      para imprimir e a pessoa assinar. Guarde a foto do recibo assinado em Fotos e comprovantes.</p></div>
    <div class="acts end">${monthNav('/recibos', month, current)}<a class="btn sm ghost" href="/despesas">Despesas do caixa</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card"><p class="small">${plural(rows.filter((r) => !r.canceled_at).length, 'recibo', 'recibos')} no mês, somando <b>${R(total)}</b>.</p>
    <table class="stack"><thead><tr><th>Nº</th><th>Dia</th><th>Para</th><th>Referente a</th><th class="n">Valor</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Nº"><a href="/recibos/${r.id}">${r.number}</a></td><td data-l="Dia">${shortDay(r.paid_on)}</td><td data-l="Para">${r.payee}</td>
      <td data-l="Referente a">${r.description}</td><td data-l="Valor" class="n">${r.canceled_at ? html`<s>${R(r.amount_cents)}</s> <span class="badge">cancelado</span>` : R(r.amount_cents)}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum recibo neste mês.</p></div>`}
  ${hasStore ? html`<form method="post" action="/recibos" class="card stackform"><h2>Fazer recibo</h2><div class="grid2">
      <label>Quem recebeu<input name="payee" maxlength="80" required list="recebedores"></label><label>CPF ou CNPJ de quem recebeu (opcional)<input name="payee_doc" inputmode="numeric" maxlength="20"></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required></label><label>Forma<select name="method">${opts(PAY_METHODS, 'dinheiro')}</select></label>
      <label class="grow">Referente a<input name="description" maxlength="200" required placeholder="Faxina do dia 20/12"></label>
      <label>Dia do pagamento<input type="date" name="paid_on" value="${today}" max="${today}"></label><label>Cidade<input name="city" maxlength="60"></label></div>
      <button class="pri" type="submit">Fazer recibo</button></form>${namesList('recebedores', payees)}` : html`<p class="hint">Escolha uma loja no alto da tela para fazer recibos.</p>`}`;
}

function receiptPage({ r, words, payer, saved }) {
  return html`${flash(saved)}<div class="folha recibo">${r.canceled_at ? html`<p class="error">Recibo cancelado em ${brDay(r.canceled_at.slice(0, 10))}${r.canceled_by ? ` por ${r.canceled_by}` : ''}.</p>` : ''}
    <div class="acts" style="justify-content:space-between"><h1>Recibo nº ${r.number}</h1><p class="big"><b>${R(r.amount_cents)}</b></p></div>
    <p>Recebi de <b>${payer.name}</b>${payer.doc ? `, ${payer.doc.replace(/\D/g, '').length === 14 || payer.doc.replace(/\D/g, '').length === 11 ? docLabel(payer.doc.replace(/\D/g, '')) : payer.doc}` : ''}${payer.address ? `, ${payer.address}` : ''},
      a importância de <b>${R(r.amount_cents)}</b> (${words}), em ${PAY_METHODS[r.method] ? PAY_METHODS[r.method].toLowerCase() : r.method}, referente a ${r.description}.</p>
    <p>Para clareza, firmo o presente recibo.</p>
    <p>${r.city ? `${r.city}, ` : ''}${brDay(r.paid_on)}.</p>
    <p class="assinatura">_______________________________________<br><b>${r.payee}</b>${r.payee_doc ? html`<br>${r.payee_doc.length === 14 ? 'CNPJ' : 'CPF'} ${docLabel(r.payee_doc)}` : ''}</p></div>
  <div class="noprint acts"><button class="pri" type="button" data-print>Imprimir</button><a class="btn ghost" href="/recibos?mes=${r.paid_on.slice(0, 7)}">Voltar</a>
    ${r.canceled_at ? '' : del(`/recibos/${r.id}/cancelar`, `Cancelar o recibo nº ${r.number}? O número não volta a ser usado.`, 'Cancelar recibo')}</div>`;
}

// ---------- 10. Agenda de impostos e obrigações ----------

const OB_BADGE = {
  atrasado: html`<span class="badge new">atrasado</span>`, hoje: html`<span class="badge new">vence hoje</span>`, vence: html`<span class="badge warn">vence logo</span>`,
  futuro: html`<span class="badge">a vencer</span>`, feito: html`<span class="badge ok">feito</span>`, antes: '',
};
const periodLabel = (o, p) => (o.frequency === 'anual' ? p : monthShort(p));

function obligationLine({ o, a }, today) {
  return html`<li><b>${o.name}</b> · ${periodLabel(o, a.period)} · vence ${brDay(a.due)} ${OB_BADGE[a.state]}
    ${a.state === 'feito' ? html`<span class="small mute"> em ${brDay(a.done.done_on)}${a.done.amount_cents != null ? `, ${R(a.done.amount_cents)}` : ''}${a.done.note ? ` · ${a.done.note}` : ''}</span>
      ${del(`/obrigacoes/feitos/${a.done.id}/desfazer`, 'Desfazer esta marcação?', 'Desfazer')}`
      : html`<details><summary class="small">Marcar como feito</summary><form method="post" action="/obrigacoes/${o.id}/feito" class="inline"><input type="hidden" name="period" value="${a.period}">
        <label>Dia<input type="date" name="done_on" value="${today}" max="${today}"></label><label>Valor pago (opcional)<input name="amount" inputmode="decimal" maxlength="12"></label>
        <label>Observação<input name="note" maxlength="120" placeholder="Guia paga no banco"></label><button class="sm" type="submit">Feito</button></form></details>`}</li>`;
}

function obligationsPage({ rows, late, next, done, presets, today, saved, error }) {
  return html`<div class="top"><div><h1>Impostos e obrigações</h1>
    <p class="mute">DAS, FGTS, INSS, salários, declarações anuais e taxas: o que vence, o que está atrasado e o que já foi feito em cada mês. O app avisa em Hoje no dia e quando atrasar.
      As datas sugeridas são as mais comuns; confira com o seu contador, porque a lei e a cidade mudam as regras.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/simples">Faturamento e Simples</a><a class="btn sm ghost" href="/contas">A pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${late.length ? html`<div class="card"><h2>Atrasados</h2><ul class="plain">${late.map((x) => obligationLine(x, today))}</ul></div>` : ''}
  ${next.length ? html`<div class="card"><h2>Próximos 45 dias</h2><ul class="plain">${next.map((x) => obligationLine(x, today))}</ul></div>` : ''}
  ${rows.length && !late.length && !next.length ? html`<div class="card empty"><p class="mute">Nada vencendo nos próximos 45 dias.</p></div>` : ''}
  ${done.length ? html`<details class="card"><summary>Feitos</summary><ul class="plain">${done.map((x) => obligationLine(x, today))}</ul></details>` : ''}
  ${rows.length ? html`<details class="card"><summary>Obrigações cadastradas (${rows.length})</summary><ul class="plain small">${rows.map(({ o }) => html`<li><b>${o.name}</b> · ${OBLIGATION_KINDS[o.kind]} ·
    ${o.frequency === 'anual' ? `todo ano, dia ${o.due_day} de ${FULL_MONTHS[(o.due_month || 1) - 1]}` : `todo mês, dia ${o.due_day}`} · ${OBLIGATION_SHIFT[o.shift].toLowerCase()} em fim de semana ou feriado${o.note ? ` · ${o.note}` : ''}
    ${del(`/obrigacoes/${o.id}/arquivar`, `Tirar ${o.name} da agenda? O que foi marcado continua guardado.`, 'Tirar da agenda')}</li>`)}</ul></details>`
    : html`<div class="card empty"><p class="mute">Nenhuma obrigação cadastrada.</p></div>`}
  ${presets.length ? html`<form method="post" action="/obrigacoes/sugeridas" class="card stackform"><h2>Começar pelas mais comuns</h2>
    ${presets.map((p) => html`<label class="check"><input type="checkbox" name="preset" value="${p.key}"${['das', 'fgts', 'inss', 'salarios', 'defis'].includes(p.key) ? html` checked` : ''}> ${p.name}
      <span class="small mute">(${p.frequency === 'anual' ? `dia ${p.due_day} de ${FULL_MONTHS[p.due_month - 1]}` : `dia ${p.due_day} de cada mês`})</span></label>`)}
    <p class="hint">MEI só tem a DASN-SIMEI anual e o DAS do MEI; quem tem funcionário tem FGTS, INSS e salários. Desmarque o que não serve para a sua loja.</p>
    <button class="sm" type="submit">Cadastrar as marcadas</button></form>` : ''}
  <form method="post" action="/obrigacoes" class="card stackform"><h2>Cadastrar obrigação</h2><div class="grid2">
    <label>Nome<input name="name" maxlength="80" required placeholder="IPTU da loja"></label><label>Tipo<select name="kind">${opts(OBLIGATION_KINDS, 'imposto')}</select></label>
    <label>Repete<select name="frequency"><option value="mensal">Todo mês</option><option value="anual">Todo ano</option></select></label>
    <label>Dia do vencimento<input name="due_day" inputmode="numeric" maxlength="2" required></label>
    <label>Mês (se for todo ano)<select name="due_month"><option value="">—</option>${opts(MONTH_OPTS, '')}</select></label>
    <label>Em fim de semana ou feriado<select name="shift">${opts(OBLIGATION_SHIFT, 'manter')}</select></label>
    <label class="grow">Observação<input name="note" maxlength="160" placeholder="O contador manda a guia por e-mail"></label></div>
    <button class="pri" type="submit">Cadastrar</button></form>`;
}

module.exports = {
  companiesPage, companyPage, companyStatement, cardsPage, cardPage, contractsPage, projectsPage, projectPage, trainingsPage, absencesPage,
  noticesPage, surveyPage, surveyForm, surveyGone, surveyThanks, surveyPoster, receiptsPage, receiptPage, obligationsPage,
};
