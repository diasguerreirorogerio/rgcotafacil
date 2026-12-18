'use strict';

// Telas da décima sexta rodada: temperatura das geladeiras, etiquetas de fracionados, checklist de abertura e fechamento,
// escala da equipe, taxas das maquininhas, consumo interno, empréstimos, meta de vendas, retiradas do dono e rateio.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { addDays } = require('../core/payterms');
const {
  COLD_KINDS, PERIODS, KEEP, MOMENTS, CARD_TYPES, USE_REASONS, useValue, LOAN_KINDS, DRAW_KINDS, SPLIT_METHODS, WEEK_LIMIT, daysInMonth,
} = require('../core/backstage');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthText = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const num = (n) => String(n).replace('.', ',').replace('-', '−');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const temp = (n) => (n == null ? '—' : `${num(n)} °C`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const hoursText = (h) => `${num(Math.round(h * 100) / 100)} h`;
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const pickStore = html`<p class="hint">Escolha uma loja no alto da tela para usar esta parte.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${typeof v === 'string' ? v : v.label}</option>`);
const rangeText = (u) => (u.min_temp != null && u.max_temp != null ? `${num(u.min_temp)} a ${num(u.max_temp)} °C`
  : u.max_temp != null ? `até ${num(u.max_temp)} °C` : `de ${num(u.min_temp)} °C para cima`);
const tempBadge = (r) => (r ? html`<span class="badge${r.status === 'ok' ? ' ok' : ' warn'}">${temp(r.temp)}${r.status === 'alta' ? ' alta' : r.status === 'baixa' ? ' baixa' : ''}</span>` : html`<span class="mute">—</span>`);

// ---------- 1. Temperatura das geladeiras e freezers ----------

function tempPage({ rows, hasStore, today, month, canEdit, canSetup, saved, alert, error }) {
  return html`<div class="top"><div><h1>Temperatura das geladeiras</h1>
    <p class="mute">Anote a temperatura de cada geladeira, freezer e balcão refrigerado de manhã e à tarde. O app avisa quando sai da faixa
      e monta a planilha do mês para imprimir e mostrar na fiscalização.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/temperaturas/planilha?mes=${month}">Planilha do mês</a><a class="btn sm ghost" href="/equipamentos">Equipamentos da loja</a></div></div>
  ${flash(saved)}${alert ? errorBox(alert) : ''}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${hasStore && !rows.length ? html`<div class="card"><p class="mute">Nenhum equipamento cadastrado nesta loja.${canSetup ? ' Cadastre abaixo as geladeiras e freezers.' : ' Quem aprova compras cadastra as geladeiras e freezers.'}</p></div>` : ''}
  ${rows.map(({ unit, todays, out30, lastOut, noActionOut }) => html`<div class="card"><h2>${unit.name}</h2>
    <p class="mute">${COLD_KINDS[unit.kind].label} · faixa ${rangeText(unit)}${out30 ? ` · ${plural(out30, 'leitura fora da faixa', 'leituras fora da faixa')} em 30 dias` : ''}${noActionOut ? `, ${noActionOut} sem anotar o que foi feito` : ''}</p>
    <table class="stack"><thead><tr>${Object.values(PERIODS).map((p) => html`<th>${p}</th>`)}</tr></thead><tbody><tr>
      ${Object.entries(PERIODS).map(([k, p]) => html`<td data-l="${p}">${tempBadge(todays[k])}${todays[k] && todays[k].read_by ? html`<br><span class="mute small">${todays[k].read_by}</span>` : ''}</td>`)}
    </tr></tbody></table>
    ${lastOut ? html`<p class="hint">Última fora da faixa: ${shortDay(lastOut.day)}, ${PERIODS[lastOut.period].toLowerCase()}, ${temp(lastOut.temp)}${lastOut.action ? ` · ${lastOut.action}` : ' · sem anotação do que foi feito'}.</p>` : ''}
    ${canEdit ? html`<form method="post" action="/temperaturas/equipamentos/${unit.id}/leitura" class="inline">
      <label>Período<select name="period">${opts(PERIODS, Object.keys(PERIODS).find((k) => !todays[k]) || 'noite')}</select></label>
      <label>Temperatura (°C)<input name="temp" inputmode="decimal" maxlength="6" required placeholder="${unit.max_temp != null && unit.max_temp < 0 ? '-18' : '4'}"></label>
      <label class="grow">Se saiu da faixa, o que foi feito<input name="action" maxlength="200" placeholder="Ajustei o termostato; tirei a mercadoria"></label>
      <input type="hidden" name="day" value="${today}"><button class="pri sm" type="submit">Anotar</button></form>` : ''}
    ${canSetup ? html`<details><summary class="small">Mudar a faixa ou tirar da lista</summary>
      <form method="post" action="/temperaturas/equipamentos/${unit.id}/faixa" class="inline">
        <label>Mínima (°C)<input name="min_temp" inputmode="decimal" maxlength="6" value="${unit.min_temp == null ? '' : num(unit.min_temp)}"></label>
        <label>Máxima (°C)<input name="max_temp" inputmode="decimal" maxlength="6" value="${unit.max_temp == null ? '' : num(unit.max_temp)}"></label>
        <button class="sm" type="submit">Salvar faixa</button></form>
      <form method="post" action="/temperaturas/equipamentos/${unit.id}/retirar" class="inline" data-confirm="Tirar ${unit.name} da lista? As leituras antigas continuam guardadas.">
        <button class="sm ghost" type="submit">Tirar da lista</button></form></details>` : ''}</div>`)}
  ${canSetup ? html`<form method="post" action="/temperaturas/equipamentos" class="card stackform"><h2>Cadastrar equipamento</h2>
    <div class="grid2"><label>Nome<input name="name" maxlength="60" required placeholder="Geladeira de laticínios"></label>
      <label>Tipo<select name="kind">${opts(COLD_KINDS, 'geladeira')}</select></label>
      <label>Mínima (°C)<input name="min_temp" inputmode="decimal" maxlength="6" placeholder="em branco: a do tipo"></label>
      <label>Máxima (°C)<input name="max_temp" inputmode="decimal" maxlength="6" placeholder="em branco: a do tipo"></label></div>
    <p class="hint">Faixas de partida: geladeira, balcão e câmara de 0 a 5 °C; freezer de −25 a −18 °C. Use a que o fabricante ou a vigilância da sua cidade pedem.</p>
    <button class="pri" type="submit">Cadastrar</button></form>` : ''}`;
}

function tempSheet({ month, shop, print, prev, next, sheets }) {
  const head = html`<h1>Controle de temperatura · ${monthFull(month)}</h1><p><b>${shop}</b></p>`;
  return html`${print ? '' : html`<div class="top"><div>${head}<p class="mute">Uma tabela por equipamento, com as leituras de cada dia. Imprima e guarde junto com os documentos da loja.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/temperaturas/planilha?mes=${prev}">Mês anterior</a>${next ? html`<a class="btn sm ghost" href="/temperaturas/planilha?mes=${next}">Mês seguinte</a>` : ''}
      <a class="btn sm" href="/temperaturas/planilha?mes=${month}&imprimir=1">Imprimir</a><a class="btn sm ghost" href="/temperaturas">Voltar</a></div></div>`}
  ${print ? html`<div class="folha">${head}</div><p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/temperaturas/planilha?mes=${month}">Voltar</a></p>` : ''}
  ${!sheets.length ? html`<p class="mute">Nenhum equipamento neste mês.</p>` : ''}
  ${sheets.map((s) => html`<div class="card folha"><h2>${s.unit.name} <span class="mute small">${COLD_KINDS[s.unit.kind].label} · faixa ${rangeText(s.unit)}</span></h2>
    <p class="mute small">${plural(s.total, 'leitura', 'leituras')}${s.out ? `, ${s.out} fora da faixa` : ''}${s.missing ? `, ${plural(s.missing, 'dia sem leitura', 'dias sem leitura')}` : ''}.</p>
    <table class="sheet"><thead><tr><th>Dia</th>${Object.values(PERIODS).map((p) => html`<th class="n">${p}</th>`)}<th>Ação / quem anotou</th></tr></thead><tbody>
      ${s.days.filter((d) => !d.future).map((d) => html`<tr${Object.values(d.cells).some((c) => c && c.status !== 'ok') ? html` class="warnrow"` : ''}><td>${shortDay(d.day)}</td>
        ${Object.keys(PERIODS).map((p) => html`<td class="n">${d.cells[p] ? `${temp(d.cells[p].temp)}${d.cells[p].status !== 'ok' ? ' !' : ''}` : ''}</td>`)}
        <td class="small">${Object.values(d.cells).filter(Boolean).map((c) => [c.action, c.read_by].filter(Boolean).join(' · ')).filter(Boolean).join(' / ')}</td></tr>`)}
    </tbody></table></div>`)}`;
}

// ---------- 2. Etiquetas de fracionados ----------

function fractionPage({ items, labels, products, today, canEdit, canPrint, saved, error }) {
  return html`<div class="top"><div><h1>Etiquetas de fracionados</h1>
    <p class="mute">Para o que é aberto, fatiado ou porcionado na loja: frios fatiados, carne moída, queijo ralado, bolo em fatia.
      Cadastre quantos dias cada um dura depois de aberto, e na hora de porcionar imprima as etiquetas com a data de manipulação, a validade e quem fez.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/etiquetas">Etiquetas de preço</a><a class="btn sm ghost" href="/validades">Validades</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canPrint && items.length ? html`<form method="post" action="/fracionados/etiquetas" class="card stackform"><h2>Imprimir etiquetas</h2>
    <div class="grid2"><label>Produto<select name="item_id" required>${items.map((i) => html`<option value="${i.id}">${i.name} (${plural(i.shelf_days, 'dia', 'dias')})</option>`)}</select></label>
      <label>Quantas etiquetas<input name="copies" inputmode="numeric" maxlength="2" value="1" required></label>
      <label>Manipulado em<input type="date" name="made_on" value="${today}" max="${today}" min="${addDays(today, -3)}"></label></div>
    <button class="pri" type="submit">Gerar etiquetas</button></form>` : canEdit && items.length ? pickStore : ''}
  <div class="card"><h2>Produtos fracionados</h2>
    ${items.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Validade depois de aberto</th><th>Conservação</th><th></th></tr></thead><tbody>
      ${items.map((i) => html`<tr><td data-l="Produto"><b>${i.name}</b>${i.note ? html`<br><span class="mute small">${i.note}</span>` : ''}</td>
        <td data-l="Validade">${plural(i.shelf_days, 'dia', 'dias')}</td><td data-l="Conservação">${KEEP[i.keep]}</td>
        <td>${canEdit ? html`<form method="post" action="/fracionados/${i.id}/arquivar" class="inline" data-confirm="Tirar ${i.name} da lista?"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</td></tr>`)}
    </tbody></table>` : html`<p class="mute">Nenhum produto cadastrado ainda.</p>`}</div>
  ${canEdit ? html`<form method="post" action="/fracionados" class="card stackform"><h2>Cadastrar produto fracionado</h2>
    <div class="grid2"><label>Produto da lista<select name="product_id"><option value="">— escolha ou escreva ao lado —</option>
        ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>
      <label>Nome na etiqueta<input name="name" maxlength="80" placeholder="Presunto fatiado"></label>
      <label>Dura quantos dias depois de aberto<input name="shelf_days" inputmode="numeric" maxlength="3" required placeholder="3"></label>
      <label>Conservação<select name="keep">${opts(KEEP, 'refrigerado')}</select></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Contém lactose"></label></div>
    <p class="hint">O prazo é seu: siga o que o fabricante indica para o produto aberto e as regras da vigilância sanitária da sua cidade.</p>
    <button class="pri" type="submit">Cadastrar</button></form>` : readOnly}
  ${labels.length ? html`<div class="card"><h2>Etiquetas dos últimos 30 dias</h2><table class="stack"><thead><tr><th>Produto</th><th>Manipulado</th><th>Validade</th><th></th></tr></thead><tbody>
    ${labels.map((l) => html`<tr${l.expires_on < today ? html` class="late"` : ''}><td data-l="Produto">${l.name}<br><span class="mute small">${plural(l.copies, 'etiqueta', 'etiquetas')}${l.made_by ? ` · ${l.made_by}` : ''}</span></td>
      <td data-l="Manipulado">${shortDay(l.made_on)}</td><td data-l="Validade">${shortDay(l.expires_on)}${l.expires_on < today ? html` <span class="badge warn">vencido</span>` : l.expires_on === today ? html` <span class="badge warn">vence hoje</span>` : ''}</td>
      <td><a class="btn sm ghost" href="/fracionados/etiquetas/${l.id}">Imprimir de novo</a></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

function fractionLabels({ l, shop }) {
  const one = html`<div class="label flabel"><span class="lname">${l.name}</span>
    <span class="fline">Manipulado: <b>${brDay(l.made_on)}</b></span><span class="fline">Validade: <b>${brDay(l.expires_on)}</b></span>
    <span class="lfoot"><span>${KEEP[l.keep]}</span></span><span class="lfoot"><span>${l.made_by ? `Resp.: ${l.made_by}` : ''}</span><span>${shop}</span></span></div>`;
  return html`<p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/fracionados">Voltar</a></p>
    <div class="labels">${Array.from({ length: l.copies }, () => one)}</div>`;
}

// ---------- 3. Checklist de abertura e fechamento ----------

function checklistPage({ day, history, hasItems, hasStore, today, canMark, canSetup, saved, error }) {
  return html`<div class="top"><div><h1>Checklist de abertura e fechamento</h1>
    <p class="mute">A lista do que precisa ser feito ao abrir e ao fechar a loja. Quem fez marca, e o app guarda quem marcou e o que ficou para trás nos últimos 14 dias.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tarefas">Tarefas da equipe</a><a class="btn sm ghost" href="/fechamento-caixa">Fechamento do caixa</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${!hasItems ? html`<div class="card"><p class="mute">O checklist ainda está vazio.</p>
    ${canSetup ? html`<form method="post" action="/checklist/sugestoes" class="inline"><button class="pri" type="submit">Começar com uma lista sugerida</button></form>
      <p class="hint">São 5 itens para a abertura e 5 para o fechamento. Depois dá para tirar e incluir o que quiser.</p>` : ''}</div>` : ''}
  ${hasItems ? html`<div class="grid2">${Object.entries(MOMENTS).map(([m, label]) => html`<form method="post" action="/checklist/marcar" class="card stackform">
    <h2>${label} de hoje: ${day[m].done} de ${day[m].total}</h2><input type="hidden" name="moment" value="${m}">
    ${day[m].items.length ? day[m].items.map((i) => html`<label class="check"><input type="checkbox" name="item" value="${i.id}"${i.done ? html` checked` : ''}${canMark ? '' : html` disabled`}>
      ${i.text}${i.done ? html` <span class="mute small">· ${i.doneBy}</span>` : ''}</label>`) : html`<p class="mute">Nenhum item.</p>`}
    ${canMark && day[m].items.length ? html`<button class="pri sm" type="submit">Salvar ${label.toLowerCase()}</button>` : ''}</form>`)}</div>` : ''}
  ${history.some((h) => h.abertura.total || h.fechamento.total) ? html`<div class="card"><h2>Últimos 14 dias</h2><table class="stack"><thead><tr><th>Dia</th><th>Abertura</th><th>Fechamento</th></tr></thead><tbody>
    ${history.map((h) => html`<tr><td data-l="Dia">${shortDay(h.day)}${h.day === today ? ' (hoje)' : ''}</td>
      ${Object.keys(MOMENTS).map((m) => html`<td data-l="${MOMENTS[m]}">${h[m].total ? html`<span class="badge${h[m].done === h[m].total ? ' ok' : h.day === today ? '' : ' warn'}">${h[m].done} de ${h[m].total}</span>
        ${h[m].missing.length && h.day !== today ? html`<br><span class="mute small">Faltou: ${h[m].missing.join('; ')}</span>` : ''}` : '—'}</td>`)}</tr>`)}
  </tbody></table></div>` : ''}
  ${canSetup ? html`<details class="card"><summary><h2>Mudar os itens</h2></summary>
    ${Object.entries(MOMENTS).map(([m, label]) => html`<h3>${label}</h3>${day[m].items.map((i) => html`<form method="post" action="/checklist/itens/${i.id}/arquivar" class="inline tight" data-confirm="Tirar este item do checklist?">
      <span class="grow">${i.text}</span><button class="sm ghost" type="submit">Tirar</button></form>`)}`)}
    <form method="post" action="/checklist/itens" class="inline"><label>Quando<select name="moment">${opts(MOMENTS, 'abertura')}</select></label>
      <label class="grow">Item<input name="text" maxlength="120" required placeholder="Conferir se a balança está zerada"></label><button class="sm" type="submit">Incluir</button></form></details>` : ''}`;
}

// ---------- 4. Escala da equipe ----------

function shiftsPage({ plan, monday, today, print, shop, hasStore, team, canEdit, canCopy, empty, saved, error }) {
  const sunday = addDays(monday, 6);
  const title = html`<h1>Escala da semana · ${shortDay(monday)} a ${shortDay(sunday)}</h1>`;
  const grid = html`<table class="sheet"><thead><tr><th>Dia</th><th>Quem trabalha</th></tr></thead><tbody>
    ${plan.days.map((d) => html`<tr${d.day === today ? html` class="grp"` : ''}><td><b>${d.name}</b><br><span class="small">${shortDay(d.day)}</span></td>
      <td>${d.shifts.length ? d.shifts.map((s) => html`<div class="shift">${s.person}: ${s.off ? html`<b>folga</b>` : `${s.starts} às ${s.ends}`}${s.note ? html` <span class="mute small">(${s.note})</span>` : ''}
        ${canEdit && !print ? html`<form method="post" action="/escala/${s.id}/apagar" class="inline tight noprint" data-confirm="Apagar este turno?"><button class="sm ghost" type="submit" aria-label="Apagar turno de ${s.person}">Apagar</button></form>` : ''}</div>`)
        : html`<span class="mute">—</span>`}</td></tr>`)}
  </tbody></table>`;
  const people = plan.people.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th>Horas na semana</th><th>Dias</th><th>Avisos</th></tr></thead><tbody>
    ${plan.people.map((p) => html`<tr${p.warnings.length ? html` class="warnrow"` : ''}><td data-l="Pessoa"><b>${p.person}</b></td><td data-l="Horas">${hoursText(p.hours)}</td>
      <td data-l="Dias">${p.workDays} de trabalho${p.offDays ? `, ${p.offDays} de folga` : ''}</td><td data-l="Avisos">${p.warnings.length ? p.warnings.join('; ') : '—'}</td></tr>`)}
  </tbody></table>` : '';
  if (print) {
    return html`<div class="folha">${title}<p><b>${shop}</b></p>${grid}${people}</div>
      <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/escala?semana=${monday}">Voltar</a></p>`;
  }
  return html`<div class="top"><div>${title}
    <p class="mute">Quem trabalha em cada dia, em que horário e quem está de folga. O app soma as horas de cada pessoa e avisa quando passa de ${WEEK_LIMIT} horas na semana,
      quando um turno passa de 10 horas e quando sobram menos de 11 horas de descanso entre um turno e o seguinte.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/escala?semana=${addDays(monday, -7)}">Semana anterior</a><a class="btn sm ghost" href="/escala?semana=${addDays(monday, 7)}">Semana seguinte</a>
      <a class="btn sm" href="/escala?semana=${monday}&imprimir=1">Imprimir</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${canCopy ? html`<form method="post" action="/escala/copiar" class="card inline"><input type="hidden" name="semana" value="${monday}">
    <span class="grow">A semana está vazia. Quer repetir os turnos da semana anterior?</span><button class="sm" type="submit">Copiar a semana anterior</button></form>` : ''}
  <div class="card">${grid}${empty ? html`<p class="mute">Nenhum turno anotado nesta semana.</p>` : ''}</div>
  ${people ? html`<div class="card"><h2>Horas de cada pessoa</h2>${people}
    <p class="hint">Os avisos são uma ajuda para conferir a escala. As regras do seu caso (acordo coletivo, banco de horas, intervalo) são as que valem.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/escala" class="card stackform"><h2>Anotar turno</h2>
    <div class="grid2"><label>Pessoa<input name="person" maxlength="60" required list="equipe-escala" placeholder="Maria"></label>
      <datalist id="equipe-escala">${team.map((n) => html`<option value="${n}">`)}${plan.people.filter((p) => !team.includes(p.person)).map((p) => html`<option value="${p.person}">`)}</datalist>
      <label>Dia<select name="day">${plan.days.map((d) => html`<option value="${d.day}"${d.day === today ? html` selected` : ''}>${d.name}, ${shortDay(d.day)}</option>`)}</select></label>
      <label>Entra<input name="starts" maxlength="5" placeholder="7:00"></label><label>Sai<input name="ends" maxlength="5" placeholder="15:20"></label>
      <label class="check"><input type="checkbox" name="off" value="1"> É folga</label>
      <label>Observação<input name="note" maxlength="80" placeholder="Caixa; intervalo de 1 hora"></label></div>
    <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : ''}`;
}

// ---------- 5. Taxas das maquininhas ----------

function machinesPage({ machines, query, ranking, sale, saleCents, canEdit, saved, error }) {
  const pct = (m, k) => (m[`${k}_pct`] == null ? '—' : pctText(m[`${k}_pct`]));
  const val = (k) => (query[k] == null ? '' : String(query[k]));
  return html`<div class="top"><div><h1>Taxas das maquininhas</h1>
    <p class="mute">Anote as taxas de cada maquininha de cartão e veja quanto cada uma custaria no mês com as suas vendas, e quanto cai na conta de uma venda.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/calculadora-preco">Calculadora de preço</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${machines.length ? html`<div class="card"><h2>Maquininhas</h2><table class="stack"><thead><tr><th>Nome</th>${Object.values(CARD_TYPES).map((t) => html`<th>${t}</th>`)}<th>Aluguel</th><th></th></tr></thead><tbody>
    ${machines.map((m) => html`<tr><td data-l="Nome"><b>${m.name}</b>${m.credit_days != null ? html`<br><span class="mute small">crédito cai em ${plural(m.credit_days, 'dia', 'dias')}</span>` : ''}${m.note ? html`<br><span class="mute small">${m.note}</span>` : ''}</td>
      ${Object.entries(CARD_TYPES).map(([k, t]) => html`<td data-l="${t}">${pct(m, k)}</td>`)}<td data-l="Aluguel">${m.monthly_cents ? R(m.monthly_cents) : '—'}</td>
      <td>${canEdit ? html`<form method="post" action="/maquininhas/${m.id}/arquivar" class="inline" data-confirm="Tirar ${m.name} da lista?"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhuma maquininha cadastrada.</p></div>`}
  ${machines.length ? html`<form method="get" action="/maquininhas" class="card stackform"><h2>Quanto custa no mês</h2>
    <p class="mute">Escreva quanto a loja vende em cada tipo num mês. Os valores ficam só nesta tela.</p>
    <div class="grid2">${Object.entries(CARD_TYPES).map(([k, t]) => html`<label>${t}<input name="${k}" inputmode="decimal" maxlength="15" value="${val(k)}" placeholder="0,00"></label>`)}</div>
    <button class="pri" type="submit">Comparar</button></form>` : ''}
  ${ranking ? html`<div class="card"><h2>${ranking[0] && !ranking[0].missing ? `A mais barata: ${ranking[0].m.name}` : 'Comparação'}</h2>
    <table class="stack"><thead><tr><th>Maquininha</th><th>Taxas</th><th>Aluguel</th><th>Custo no mês</th><th>Diferença</th></tr></thead><tbody>
    ${ranking.map((r) => html`<tr${r.best ? html` class="grp"` : ''}><td data-l="Maquininha"><b>${r.m.name}</b>${r.missing ? html`<br><span class="mute small">não aceita um dos tipos usados</span>` : ''}</td>
      <td data-l="Taxas">${R(r.fees)}</td><td data-l="Aluguel">${R(r.rent)}</td><td data-l="Custo no mês"><b>${R(r.total)}</b>${r.pct != null ? html`<br><span class="mute small">${pctText(r.pct)} das vendas</span>` : ''}</td>
      <td data-l="Diferença">${r.best ? html`<span class="badge ok">a mais barata</span>` : r.extra != null ? `+${R(r.extra)} por mês` : '—'}</td></tr>`)}
    </tbody></table></div>` : ''}
  ${machines.length ? html`<form method="get" action="/maquininhas" class="card inline"><label class="grow">Valor de uma venda<input name="venda" inputmode="decimal" maxlength="12" value="${query.venda || ''}" placeholder="100,00"></label>
    <button class="ghost" type="submit">Ver quanto cai</button></form>` : ''}
  ${sale ? html`<div class="card"><h2>Uma venda de ${R(saleCents)}</h2><table class="stack"><thead><tr><th>Maquininha</th>${Object.values(CARD_TYPES).map((t) => html`<th>${t}</th>`)}</tr></thead><tbody>
    ${sale.map((s) => html`<tr><td data-l="Maquininha"><b>${s.m.name}</b></td>${Object.entries(CARD_TYPES).map(([k, t]) => html`<td data-l="${t}">${s.nets[k] == null ? '—' : R(s.nets[k])}</td>`)}</tr>`)}
  </tbody></table></div>` : ''}
  ${canEdit ? html`<form method="post" action="/maquininhas" class="card stackform"><h2>Cadastrar maquininha</h2>
    <div class="grid2"><label>Nome<input name="name" maxlength="60" required placeholder="Maquininha do banco"></label>
      ${Object.entries(CARD_TYPES).map(([k, t]) => html`<label>${t} (%)<input name="${k}_pct" inputmode="decimal" maxlength="6" placeholder="${k === 'pix' ? '0' : '1,99'}"></label>`)}
      <label>Aluguel por mês<input name="monthly" inputmode="decimal" maxlength="10" placeholder="0,00"></label>
      <label>Crédito cai em quantos dias<input name="credit_days" inputmode="numeric" maxlength="3" placeholder="30"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Taxa promocional até março"></label></div>
    <p class="hint">No parcelado, use a taxa da quantidade de parcelas que a loja mais vende. Deixe em branco o tipo que a maquininha não aceita.</p>
    <button class="pri" type="submit">Salvar</button></form>` : ''}`;
}

// ---------- 6. Consumo interno ----------

function usesPage({ report, rows, month, current, products, today, canEdit, canNote, saved, error }) {
  const prevMonth = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; })();
  const nextMonth = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; })();
  return html`<div class="top"><div><h1>Consumo interno</h1>
    <p class="mute">O que sai do estoque para uso da própria loja e não é vendido: produto de limpeza, sacolas, café e lanche da equipe, material de escritório.
      Anotando, o estoque fecha e dá para ver quanto isso custa por mês.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/consumo-interno?mes=${prevMonth}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="/consumo-interno?mes=${nextMonth}">Mês seguinte</a>` : ''}
      <a class="btn sm ghost" href="/perdas">Perdas e quebras</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>${monthFull(month)}: ${R(report.total)}</h2>
    <p class="mute">${plural(report.count, 'saída anotada', 'saídas anotadas')}${report.noPrice ? `, ${report.noPrice} sem valor` : ''}.${report.change != null ? ` No mês anterior foram ${R(report.prev)} (${report.change > 0 ? '+' : ''}${num(report.change)}%).` : ''}</p>
    ${report.byReason.length ? html`<table class="stack"><thead><tr><th>Para quê</th><th>Saídas</th><th>Valor</th></tr></thead><tbody>
      ${report.byReason.map((r) => html`<tr><td data-l="Para quê">${r.label}</td><td data-l="Saídas">${r.count}</td><td data-l="Valor">${R(r.cents)}</td></tr>`)}</tbody></table>` : ''}
    ${report.top.length ? html`<h3>O que mais saiu</h3><table class="stack"><thead><tr><th>Produto</th><th>Quantidade</th><th>Valor</th></tr></thead><tbody>
      ${report.top.map((p) => html`<tr><td data-l="Produto">${p.name}</td><td data-l="Quantidade">${qtyText(p.qty)} ${p.unit}</td><td data-l="Valor">${R(p.cents)}${p.noPrice ? html` <span class="mute small">(+${p.noPrice} sem valor)</span>` : ''}</td></tr>`)}</tbody></table>` : ''}</div>
  ${canNote ? html`<form method="post" action="/consumo-interno" class="card stackform"><h2>Anotar saída</h2>
    <div class="grid2"><label>Produto<select name="product_id"><option value="">— escolha ou escreva ao lado —</option>
        ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>
      <label>Ou escreva o produto<input name="name" maxlength="80" placeholder="Sacola plástica"></label>
      <label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required placeholder="2"></label>
      <label>Valor por unidade<input name="unit_price" inputmode="decimal" maxlength="12" placeholder="em branco: o último custo pago"></label>
      <label>Para quê<select name="reason">${opts(USE_REASONS, 'limpeza')}</select></label>
      <label>Dia<input type="date" name="used_on" value="${today}" max="${today}"></label>
      <label>Observação<input name="note" maxlength="120"></label></div>
    <button class="pri" type="submit">Anotar</button></form>` : canEdit ? pickStore : readOnly}
  ${rows.length ? html`<div class="card"><h2>Saídas do mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Produto</th><th>Valor</th><th></th></tr></thead><tbody>
    ${rows.map((u) => html`<tr><td data-l="Dia">${shortDay(u.used_on)}</td><td data-l="Produto">${u.name}<br><span class="mute small">${qtyText(u.qty)} ${u.unit} · ${USE_REASONS[u.reason]}${u.created_by ? ` · ${u.created_by}` : ''}${u.note ? ` · ${u.note}` : ''}</span></td>
      <td data-l="Valor">${useValue(u) == null ? '—' : R(useValue(u))}</td>
      <td>${canEdit ? html`<form method="post" action="/consumo-interno/${u.id}/apagar" class="inline" data-confirm="Apagar esta saída?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 7. Empréstimos e financiamentos ----------

function loansPage({ open, done, today, totals, saved, error }) {
  return html`<div class="top"><div><h1>Empréstimos e financiamentos</h1>
    <p class="mute">Os empréstimos da loja num lugar só: quanto falta pagar, a taxa de juros de verdade ao mês e ao ano, a próxima parcela e quanto custaria quitar hoje.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a><a class="btn sm ghost" href="/fluxo-caixa">Fluxo de caixa</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${open.length ? html`<div class="card"><h2>Falta pagar: ${R(totals.remaining)}</h2>
    <p class="mute">${plural(open.length, 'empréstimo', 'empréstimos')} em aberto, ${R(totals.monthly)} de parcelas por mês.${totals.payoff ? ` Quitando tudo hoje, pela taxa de cada um, seriam cerca de ${R(totals.payoff)}.` : ''}${totals.overdue ? ` ${plural(totals.overdue, 'tem parcela vencida', 'têm parcela vencida')} sem marcar como paga.` : ''}</p></div>` : ''}
  ${open.map(({ l, s }) => html`<div class="card"><h2>${l.lender} <span class="mute small">${LOAN_KINDS[l.kind]}</span></h2>
    <p class="mute">${R(l.principal_cents)} recebidos, ${l.installments}x de ${R(l.installment_cents)}. Total ${R(s.total)}, sendo ${R(s.interest)} de juros${s.rate != null ? ` (${pctText(s.rate)} ao mês, ${pctText(s.yearRate)} ao ano)` : ''}.${l.note ? ` ${l.note}` : ''}</p>
    <div class="kpis"><div><b>${s.paid} de ${l.installments}</b><span>parcelas pagas</span></div><div><b>${R(s.remaining)}</b><span>falta pagar</span></div>
      <div><b>${shortDay(s.nextDue)}</b><span>próxima parcela${s.overdue ? html` · <span class="badge warn">${plural(s.overdue, 'vencida', 'vencidas')}</span>` : s.dueIn != null && s.dueIn <= 7 ? ` · em ${plural(s.dueIn, 'dia', 'dias')}` : ''}</span></div>
      ${s.payoff ? html`<div><b>${R(s.payoff)}</b><span>para quitar hoje, pela taxa</span></div>` : ''}</div>
    <div class="acts"><form method="post" action="/emprestimos/${l.id}/pagar" class="inline tight"><button class="pri sm" type="submit">Paguei a parcela ${s.paid + 1}</button></form>
      ${s.paid ? html`<form method="post" action="/emprestimos/${l.id}/pagar" class="inline tight"><input type="hidden" name="desfazer" value="1"><button class="sm ghost" type="submit">Desfazer último pagamento</button></form>` : ''}
      <form method="post" action="/emprestimos/${l.id}/lancar" class="inline tight" data-confirm="Lançar as ${s.left} parcelas que faltam em Contas a pagar? Daí em diante elas são pagas por lá."><button class="sm ghost" type="submit">Lançar parcelas em Contas a pagar</button></form>
      <form method="post" action="/emprestimos/${l.id}/apagar" class="inline tight" data-confirm="Apagar este empréstimo?"><button class="sm ghost" type="submit">Apagar</button></form></div>
    <p class="hint">O valor para quitar é uma estimativa: peça ao banco o valor exato, com os juros do dia.</p></div>`)}
  <form method="post" action="/emprestimos" class="card stackform"><h2>Anotar empréstimo</h2>
    <div class="grid2"><label>Banco ou quem emprestou<input name="lender" maxlength="80" required placeholder="Banco do Povo"></label>
      <label>Tipo<select name="kind">${opts(LOAN_KINDS, 'emprestimo')}</select></label>
      <label>Valor recebido<input name="principal" inputmode="decimal" maxlength="15" required placeholder="20.000,00"></label>
      <label>Valor da parcela<input name="installment" inputmode="decimal" maxlength="15" required placeholder="1.050,00"></label>
      <label>Quantas parcelas<input name="installments" inputmode="numeric" maxlength="3" required placeholder="24"></label>
      <label>Vencimento da primeira<input type="date" name="first_due" required value="${addDays(today, 30)}"></label>
      <label>Parcelas já pagas<input name="paid_count" inputmode="numeric" maxlength="3" placeholder="0"></label>
      <label>Observação<input name="note" maxlength="160" placeholder="Carência de 3 meses; garantia"></label></div>
    <button class="pri" type="submit">Anotar</button></form>
  ${done.length ? html`<div class="card"><h2>Quitados</h2><table class="stack"><thead><tr><th>Quem emprestou</th><th>Total pago</th><th>Juros</th><th></th></tr></thead><tbody>
    ${done.map(({ l, s }) => html`<tr><td data-l="Quem emprestou">${l.lender}<br><span class="mute small">${LOAN_KINDS[l.kind]} · última parcela ${shortDay(s.lastDue)}</span></td>
      <td data-l="Total pago">${R(s.total)}</td><td data-l="Juros">${R(s.interest)}${s.rate != null ? html`<br><span class="mute small">${pctText(s.rate)} ao mês</span>` : ''}</td>
      <td><form method="post" action="/emprestimos/${l.id}/apagar" class="inline" data-confirm="Apagar este empréstimo?"><button class="sm ghost" type="submit">Apagar</button></form></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 8. Meta de vendas ----------

function goalPage({ month, current, hasStore, sales, progress: p, past, canSet, saved, error }) {
  const [y, m] = month.split('-').map(Number);
  const shift = (k) => { const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  const maxDay = Math.max(1, ...sales.map((s) => s.amount_cents));
  const dayGoal = p.goal ? Math.round(p.goal / daysInMonth(month)) : null;
  return html`<div class="top"><div><h1>Meta de vendas · ${monthFull(month)}</h1>
    <p class="mute">Combine quanto a loja quer vender no mês. Com as vendas do dia anotadas, o app mostra quanto já foi, quanto falta por dia e se no ritmo de agora a meta sai.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/meta-vendas?mes=${shift(-1)}">Mês anterior</a>${month <= current ? html`<a class="btn sm ghost" href="/meta-vendas?mes=${shift(1)}">Mês seguinte</a>` : ''}
      <a class="btn sm ghost" href="/vendas">Vendas do dia</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${hasStore ? html`<div class="card"><h2>${p.goal ? (p.reached ? `Meta batida: ${R(p.sold)} de ${R(p.goal)}` : `${R(p.sold)} de ${R(p.goal)} (${pctText(p.pct)})`) : `Vendido: ${R(p.sold)}`}</h2>
    ${p.goal ? html`<span class="meter bud${p.pct >= 100 ? '' : p.forecastPct != null && p.forecastPct < 100 ? ' perto' : ''}" role="img" aria-label="${pctText(p.pct)} da meta"><i data-w="${Math.min(100, p.pct)}"></i></span>` : ''}
    <div class="kpis">${p.goal && !p.reached && !p.past ? html`<div><b>${R(p.missing)}</b><span>falta vender</span></div>` : ''}
      ${p.perDay ? html`<div><b>${R(p.perDay)}</b><span>por dia nos ${plural(p.daysLeft, 'dia que sobra', 'dias que sobram')}</span></div>` : ''}
      ${p.avg != null ? html`<div><b>${R(p.avg)}</b><span>média por dia anotado (${p.noted})</span></div>` : ''}
      ${p.forecast != null && !p.past ? html`<div><b>${R(p.forecast)}</b><span>previsão no ritmo de agora${p.forecastPct != null ? ` (${pctText(p.forecastPct)} da meta)` : ''}</span></div>` : ''}</div>
    ${!sales.length && !p.future ? html`<p class="hint">Sem vendas anotadas neste mês. Anote em <a href="/vendas">Vendas do dia</a>.</p>` : ''}
    ${canSet ? html`<form method="post" action="/meta-vendas" class="inline"><input type="hidden" name="month" value="${month}">
      <label class="grow">Meta de ${monthFull(month)}<input name="goal" inputmode="decimal" maxlength="15" value="${p.goal ? String(p.goal / 100).replace('.', ',') : ''}" placeholder="120.000,00"></label>
      <button class="sm" type="submit">Salvar meta</button></form>
      ${p.goal ? html`<form method="post" action="/meta-vendas" class="inline tight"><input type="hidden" name="month" value="${month}"><input type="hidden" name="tirar" value="1"><button class="sm ghost" type="submit">Tirar a meta</button></form>` : ''}` : ''}</div>` : ''}
  ${sales.length ? html`<div class="card"><h2>Dia a dia</h2>${dayGoal ? html`<p class="mute small">Para bater a meta, a média precisa ser ${R(dayGoal)} por dia.</p>` : ''}
    <div class="bars">${sales.map((s) => html`<div class="bar${dayGoal && s.amount_cents >= dayGoal ? ' me' : ''}"><span>${shortDay(s.day)}</span><i data-w="${(s.amount_cents / maxDay * 100).toFixed(1)}"></i><b>${R(s.amount_cents)}</b></div>`)}</div></div>` : ''}
  ${past.some((x) => x.goal || x.sold) ? html`<div class="card"><h2>Meses anteriores</h2><table class="stack"><thead><tr><th>Mês</th><th>Meta</th><th>Vendido</th><th></th></tr></thead><tbody>
    ${past.map((x) => html`<tr><td data-l="Mês"><a href="/meta-vendas?mes=${x.month}">${monthText(x.month)}</a></td><td data-l="Meta">${x.goal ? R(x.goal) : '—'}</td>
      <td data-l="Vendido">${R(x.sold)}${x.days ? html`<br><span class="mute small">${plural(x.days, 'dia anotado', 'dias anotados')}</span>` : ''}</td>
      <td>${x.goal ? html`<span class="badge${x.sold >= x.goal ? ' ok' : ' warn'}">${num(Math.round((x.sold / x.goal) * 1000) / 10)}%</span>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 9. Retiradas do dono ----------

function drawsPage({ months, rows, limit, month, today, saved, error }) {
  const cur = months[0];
  return html`<div class="top"><div><h1>Retiradas do dono</h1>
    <p class="mute">O dinheiro que sai da loja para o dono: pró-labore, retiradas, divisão de lucro e contas pessoais pagas pelo caixa da loja.
      Separar isso das despesas mostra o que a loja de fato rende. Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fluxo-caixa">Fluxo de caixa</a><a class="btn sm ghost" href="/ponto-equilibrio">Ponto de equilíbrio</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>${monthFull(month)}: ${R(cur.cents)}${limit ? ` de ${R(limit)}` : ''}</h2>
    ${limit ? html`<span class="meter bud${cur.cents > limit ? ' perto' : ''}" role="img" aria-label="${Math.round((cur.cents / limit) * 100)}% do teto"><i data-w="${Math.min(100, Math.round((cur.cents / limit) * 100))}"></i></span>
      <p class="mute">${cur.cents > limit ? `Passou ${R(cur.cents - limit)} do teto combinado.` : `Ainda cabem ${R(limit - cur.cents)} no teto do mês.`}</p>` : ''}
    ${cur.sales.n ? html`<p class="mute">As vendas anotadas do mês somam ${R(cur.sales.c)}; as retiradas são ${num(Math.round((cur.cents / Math.max(1, cur.sales.c)) * 1000) / 10)}% disso.</p>` : ''}
    <form method="post" action="/retiradas/teto" class="inline"><label class="grow">Teto por mês<input name="limit" inputmode="decimal" maxlength="15" value="${limit ? String(limit / 100).replace('.', ',') : ''}" placeholder="em branco: sem teto"></label>
      <button class="sm ghost" type="submit">Salvar teto</button></form></div>
  <form method="post" action="/retiradas" class="card stackform"><h2>Anotar retirada</h2>
    <div class="grid2"><label>Tipo<select name="kind">${opts(DRAW_KINDS, 'retirada')}</select></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="15" required placeholder="1.500,00"></label>
      <label>Dia<input type="date" name="drawn_on" value="${today}" max="${today}"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Escola das crianças"></label></div>
    <button class="pri" type="submit">Anotar</button></form>
  <div class="card"><h2>Últimos 12 meses</h2><table class="stack"><thead><tr><th>Mês</th><th>Retiradas</th><th>Vendas anotadas</th></tr></thead><tbody>
    ${months.map((x) => html`<tr${limit && x.cents > limit ? html` class="warnrow"` : ''}><td data-l="Mês">${monthText(x.month)}</td><td data-l="Retiradas">${R(x.cents)}${x.count ? html` <span class="mute small">(${x.count})</span>` : ''}</td>
      <td data-l="Vendas">${x.sales.n ? R(x.sales.c) : '—'}</td></tr>`)}
  </tbody></table></div>
  ${rows.length ? html`<div class="card"><h2>Anotadas nos últimos 3 meses</h2><table class="stack"><thead><tr><th>Dia</th><th>Tipo</th><th>Valor</th><th></th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Dia">${shortDay(r.drawn_on)}</td><td data-l="Tipo">${DRAW_KINDS[r.kind]}${r.note ? html`<br><span class="mute small">${r.note}</span>` : ''}</td><td data-l="Valor">${R(r.amount_cents)}</td>
      <td><form method="post" action="/retiradas/${r.id}/apagar" class="inline" data-confirm="Apagar esta retirada?"><button class="sm ghost" type="submit">Apagar</button></form></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 10. Rateio de despesas entre lojas ----------

function splitPage({ stores, pcts, pctSum, sales, preview, expenses, totals, canUse, today, saved, error }) {
  if (!canUse) {
    return html`<div class="top"><div><h1>Rateio de despesas entre lojas</h1></div></div>
      <div class="card"><p class="mute">O rateio divide uma despesa que é de todas as lojas, como o aluguel do depósito ou o contador, entre as filiais.
        Ele serve para quem tem mais de uma loja e vê todas. Cadastre as lojas em <a href="/lojas">Lojas</a>.</p></div>`;
  }
  return html`<div class="top"><div><h1>Rateio de despesas entre lojas</h1>
    <p class="mute">Para a despesa que é de todas as lojas, como aluguel do depósito, contador ou sistema: o app divide entre as filiais pelas porcentagens combinadas,
      pelas vendas do mês anterior ou em partes iguais, e pode lançar uma conta para cada loja em Contas a pagar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a><a class="btn sm ghost" href="/compras-lojas">Compras por loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="post" action="/rateio/porcentagens" class="card stackform"><h2>Porcentagens combinadas</h2>
    <div class="grid2">${stores.map((s) => html`<label>${s.name} (%)<input name="pct_${s.id}" inputmode="decimal" maxlength="6" value="${pcts.has(s.id) ? num(pcts.get(s.id)) : ''}" placeholder="0"></label>`)}</div>
    <p class="hint">Somam ${num(Math.round(pctSum * 100) / 100)}%. Precisam somar 100.${[...sales.values()].some((v) => v > 0) ? ` Pelas vendas do mês anterior seria: ${stores.map((s) => `${s.name} ${num(Math.round(((sales.get(s.id) || 0) / Math.max(1, [...sales.values()].reduce((t, v) => t + v, 0))) * 1000) / 10)}%`).join(', ')}.` : ''}</p>
    <button class="sm" type="submit">Salvar porcentagens</button></form>
  <form method="post" action="/rateio" class="card stackform"><h2>Ratear uma despesa</h2>
    <div class="grid2"><label>Descrição<input name="description" maxlength="100" required placeholder="Contador de dezembro"></label>
      <label>Valor total<input name="amount" inputmode="decimal" maxlength="15" required placeholder="1.200,00"></label>
      <label>Dia<input type="date" name="spent_on" value="${today}"></label>
      <label>Como dividir<select name="method">${Object.entries(SPLIT_METHODS).map(([k, v]) => html`<option value="${k}"${preview[k] ? '' : html` disabled`}>${v}${preview[k] ? '' : ' (sem dados)'}</option>`)}</select></label>
      <label class="check"><input type="checkbox" name="launch" value="1"> Lançar uma conta para cada loja em Contas a pagar</label>
      <label>Vencimento das contas<input type="date" name="due_on" value="${today}" min="${today}"></label></div>
    <button class="pri" type="submit">Ratear</button></form>
  <div class="card"><h2>Este mês, por loja</h2><table class="stack"><thead><tr><th>Loja</th><th>Despesas rateadas</th></tr></thead><tbody>
    ${totals.map((t) => html`<tr><td data-l="Loja">${t.name}</td><td data-l="Despesas">${R(t.cents)}</td></tr>`)}</tbody></table></div>
  ${expenses.length ? html`<div class="card"><h2>Rateios dos últimos 6 meses</h2><table class="stack"><thead><tr><th>Despesa</th><th>Divisão</th><th></th></tr></thead><tbody>
    ${expenses.map((e) => html`<tr><td data-l="Despesa"><b>${e.description}</b><br><span class="mute small">${shortDay(e.spent_on)} · ${R(e.amount_cents)} · ${SPLIT_METHODS[e.method]}${e.launched ? ' · lançada em Contas a pagar' : ''}</span></td>
      <td data-l="Divisão">${e.parts.map((p) => html`<div>${p.name}: ${R(p.cents)} <span class="mute small">(${num(p.pct)}%)</span></div>`)}</td>
      <td><form method="post" action="/rateio/${e.id}/apagar" class="inline" data-confirm="Apagar este rateio?${e.launched ? ' As contas lançadas continuam em Contas a pagar.' : ''}"><button class="sm ghost" type="submit">Apagar</button></form></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

module.exports = {
  tempPage, tempSheet, fractionPage, fractionLabels, checklistPage, shiftsPage, machinesPage, usesPage, loansPage, goalPage, drawsPage, splitPage,
};
