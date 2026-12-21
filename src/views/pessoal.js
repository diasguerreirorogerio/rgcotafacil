'use strict';

// Telas da vigésima primeira rodada: achados e perdidos, sorteios e promoções, reuniões da equipe, vagas e candidatos,
// caixa de ideias, procedimentos da loja, vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e
// reembolsos à equipe.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const {
  LOST_OUTCOMES, JOB_KINDS, CANDIDATE_STAGES, CANDIDATE_SOURCES, IDEA_STATUS, STAFF_NOTE_KINDS, EXAM_KINDS, EXAM_RESULTS, REFUND_STATUS,
} = require('../core/people');
const { PAY_METHODS } = require('../core/management');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const shiftM = (month, k) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const num = (n) => String(n).replace('.', ',');
const moneyInput = (c) => (c == null || c === 0 ? '' : (c / 100).toFixed(2).replace('.', ','));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const approveOnly = html`<p class="hint">Só o dono da conta ou quem aprova compras lança aqui.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${v}</option>`);
const namesList = (id, names) => html`<datalist id="${id}">${names.map((n) => html`<option value="${n}">`)}</datalist>`;
const del = (action, question, label = 'Apagar') => html`<form method="post" action="${action}" class="inline tight" data-confirm="${question}"><button class="sm ghost" type="submit">${label}</button></form>`;
const btn = (action, label, cls = 'sm') => html`<form method="post" action="${action}" class="inline tight"><button class="${cls}" type="submit">${label}</button></form>`;
const days = (n) => plural(Math.abs(n), 'dia', 'dias');

// ---------- 1. Achados e perdidos ----------

function lostPage({ open, closed, keepDays, today, canEdit, canApprove, saved, error }) {
  const late = open.filter((x) => x.s.state === 'prazo').length;
  return html`<div class="top"><div><h1>Achados e perdidos</h1>
    <p class="mute">Guarda-chuva, documento, sacola, chave: o que o cliente esqueceu na loja, onde ficou guardado e para quem foi devolvido.
      Depois de ${keepDays} dias sem dono, o objeto aparece em Hoje para quem aprova decidir o destino. Documentos sem dono podem ir aos Correios ou à polícia.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${open.length ? html`<div class="card"><h2>Guardados${late ? html` <span class="badge new">${late} passou do prazo</span>` : ''}</h2><table class="stack"><thead><tr><th>Achado em</th><th>Objeto</th><th>Onde está</th><th></th></tr></thead><tbody>
    ${open.map(({ i, s }) => html`<tr><td data-l="Achado em">${brDay(i.found_on)}${s.state === 'prazo' ? html` <span class="badge new">passou do prazo</span>` : html`<span class="small mute"> · faltam ${days(s.left)}</span>`}</td>
      <td data-l="Objeto"><b>${i.description}</b>${i.place ? html`<span class="small mute"> · achado em ${i.place}</span>` : ''}${i.found_by ? html`<span class="small mute"> · por ${i.found_by}</span>` : ''}${i.note ? html`<br><span class="small">${i.note}</span>` : ''}</td>
      <td data-l="Onde está">${i.kept_where || html`<span class="mute">—</span>`}</td>
      <td>${canEdit ? html`<form method="post" action="/achados/${i.id}/devolver" class="inline tight"><input name="returned_to" maxlength="80" required placeholder="Quem levou" aria-label="Quem levou o objeto"><button class="sm" type="submit">Devolvido</button></form>` : ''}
        ${canApprove ? html`<form method="post" action="/achados/${i.id}/destino" class="inline tight"><select name="outcome" aria-label="Destino">${opts(LOST_OUTCOMES, 'doado')}</select><button class="sm ghost" type="submit">Anotar destino</button></form>` : ''}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum objeto guardado.</p></div>`}
  ${canEdit ? html`<form method="post" action="/achados" class="card stackform"><h2>Anotar objeto achado</h2><div class="grid2">
      <label class="grow">O que é<input name="description" maxlength="120" required placeholder="Guarda-chuva preto"></label>
      <label>Dia<input type="date" name="found_on" value="${today}" max="${today}"></label>
      <label>Onde foi achado<input name="place" maxlength="80" placeholder="Caixa 2"></label><label>Quem achou<input name="found_by" maxlength="80"></label>
      <label>Onde ficou guardado<input name="kept_where" maxlength="80" placeholder="Gaveta do escritório"></label><label class="grow">Observação<input name="note" maxlength="160"></label></div>
      <button class="pri" type="submit">Anotar</button></form>` : ''}
  ${closed.length ? html`<details class="card"><summary>Devolvidos e com destino (últimos 90 dias)</summary><ul class="plain small">${closed.map(({ i }) => html`<li>${brDay(i.found_on)}: <b>${i.description}</b> ·
    ${i.returned_on ? `devolvido para ${i.returned_to} em ${brDay(i.returned_on)}` : `${(LOST_OUTCOMES[i.outcome] || i.outcome).toLowerCase()} em ${brDay(i.outcome_on)}`}
    ${canApprove ? del(`/achados/${i.id}/apagar`, 'Apagar esta anotação?') : ''}</li>`)}</ul></details>` : ''}`;
}

// ---------- 2. Sorteios e promoções ----------

const LEGAL_HINT = html`<p class="hint">Sorteio que pede compra para participar precisa de autorização do governo federal (Lei 5.768/1971) antes de começar.
  Confira com o contador ou com a associação comercial. O app só organiza os cupons e faz o sorteio com número aleatório.</p>`;

function rafflesPage({ rows, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Sorteios e promoções</h1>
    <p class="mute">Promoção "a cada R$ 50 em compras, um cupom": anote os clientes, o app conta os cupons, sorteia um número no dia marcado e monta a mensagem para o ganhador.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fidelidade">Cartão fidelidade</a><a class="btn sm ghost" href="/ofertas">Ofertas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Sorteio</th><th>Dia do sorteio</th><th class="n">Participantes</th><th class="n">Cupons</th><th>Ganhador</th></tr></thead><tbody>
    ${rows.map(({ r, people, coupons, winner }) => html`<tr><td data-l="Sorteio"><a href="/sorteios/${r.id}"><b>${r.title}</b></a><span class="small mute"> · ${r.prize}</span>${r.finished_at ? html` <span class="badge ok">encerrado</span>` : ''}</td>
      <td data-l="Dia do sorteio">${brDay(r.draw_on)}${!winner && !r.finished_at && r.draw_on <= today ? html` <span class="badge new">pode sortear</span>` : ''}</td>
      <td data-l="Participantes" class="n">${people}</td><td data-l="Cupons" class="n">${coupons}</td><td data-l="Ganhador">${winner || html`<span class="mute">—</span>`}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum sorteio cadastrado.</p></div>`}
  ${canEdit ? html`<form method="post" action="/sorteios" class="card stackform"><h2>Novo sorteio</h2><div class="grid2">
      <label class="grow">Nome da promoção<input name="title" maxlength="100" required placeholder="Natal premiado"></label><label class="grow">Prêmio<input name="prize" maxlength="160" required placeholder="Cesta de Natal"></label>
      <label>Cada cupom a cada (R$, opcional)<input name="per_coupon" inputmode="decimal" maxlength="12" placeholder="50,00"></label>
      <label>Começa em<input type="date" name="starts_on" value="${today}"></label><label>Dia do sorteio<input type="date" name="draw_on" required min="${today}"></label>
      <label class="grow">Regras (aparecem na tela do sorteio)<textarea name="rules" rows="3" maxlength="1500"></textarea></label></div>
      <p class="hint">Sem valor por cupom, cada participação vale um cupom.</p>${LEGAL_HINT}
      <button class="pri" type="submit">Cadastrar</button></form>` : approveOnly}`;
}

function rafflePage({ r, entries, ranges, draws, winner, today, canAdd, canEdit, showPhone, saved, error }) {
  const valid = entries.filter((e) => !e.canceled_at);
  const total = valid.reduce((s, e) => s + e.coupons, 0);
  const open = !r.finished_at && !draws.length && today >= r.starts_on && today <= r.draw_on;
  const nameOf = new Map(entries.map((e) => [e.id, e.customer]));
  return html`<div class="top"><div><h1>${r.title}</h1><p class="mute">Prêmio: <b>${r.prize}</b> · de ${brDay(r.starts_on)} a ${brDay(r.draw_on)}${r.per_coupon_cents ? ` · um cupom a cada ${R(r.per_coupon_cents)}` : ' · um cupom por participação'}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/sorteios">Todos os sorteios</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${r.rules ? html`<div class="card"><h2>Regras</h2><p class="pre">${r.rules}</p></div>` : ''}
  <div class="kpis"><div><b>${valid.length}</b><span>${valid.length === 1 ? 'participante' : 'participantes'}</span></div><div><b>${total}</b><span>${total === 1 ? 'cupom' : 'cupons'}</span></div></div>
  ${winner ? html`<div class="card pinned"><h2>Ganhador: ${winner.e.customer}</h2><p>Cupom nº <b>${winner.d.number}</b> de ${winner.d.total}, sorteado por ${winner.d.drawn_by} em ${brDay(winner.d.drawn_at.slice(0, 10))}.</p>
    ${showPhone && winner.e.phone ? html`<p class="small">Telefone: ${winner.e.phone}</p>` : ''}
    <p class="pre small">${winner.text}</p><div class="acts">${winner.wa ? html`<a class="btn sm" href="${winner.wa}" target="_blank" rel="noopener">Abrir no WhatsApp</a>` : ''}<button class="btn sm ghost" type="button" data-copy="${winner.text}">Copiar mensagem</button>
    ${canEdit && !r.finished_at ? html`${btn(`/sorteios/${r.id}/entregue`, 'Prêmio entregue', 'sm pri')}${del(`/sorteios/${r.id}/nao-retirou`, 'Marcar que o ganhador não retirou? Depois dá para sortear outro.', 'Não retirou')}` : ''}</div></div>` : ''}
  ${canEdit && !winner && !r.finished_at ? (today >= r.draw_on
    ? html`<form method="post" action="/sorteios/${r.id}/sortear" class="card" data-confirm="Fazer o sorteio agora? Depois disso não entram mais participantes."><h2>Sortear</h2>
      <p class="small mute">O app escolhe um número de 1 a ${total} ao acaso. Cada cliente tem a faixa de números dos seus cupons.${draws.length ? ' Quem foi sorteado e não retirou fica de fora.' : ''}</p><button class="pri" type="submit">Sortear agora</button></form>`
    : html`<p class="hint">O botão de sortear aparece no dia ${brDay(r.draw_on)}.</p>`) : ''}
  ${draws.length > (winner ? 1 : 0) ? html`<details class="card"><summary>Sorteios anteriores</summary><ul class="plain small">${draws.filter((x) => x.d.status !== 'ganhou').map(({ d }) => html`<li>Cupom nº ${d.number} de ${d.total}: ${nameOf.get(d.entry_id) || ''} · não retirou</li>`)}</ul></details>` : ''}
  ${canAdd && open ? html`<form method="post" action="/sorteios/${r.id}/participantes" class="card stackform"><h2>Anotar participante</h2><div class="grid2">
      <label class="grow">Nome do cliente<input name="customer" maxlength="80" required></label><label>Telefone (para avisar se ganhar)<input name="phone" inputmode="tel" maxlength="30"></label>
      <label>Valor da compra${r.per_coupon_cents ? '' : ' (opcional)'}<input name="purchase" inputmode="decimal" maxlength="12"${r.per_coupon_cents ? html` required` : ''}></label></div>
      <button class="pri" type="submit">Anotar</button></form>` : ''}
  ${entries.length ? html`<div class="card"><h2>Participantes</h2><table class="stack"><thead><tr><th>Cliente</th><th class="n">Compra</th><th class="n">Cupons</th><th>Números</th><th></th></tr></thead><tbody>
    ${[...entries].reverse().map((e) => { const rg = ranges.get(e.id); return html`<tr${e.canceled_at ? html` class="mute"` : ''}><td data-l="Cliente">${e.customer}${showPhone && e.phone ? html`<span class="small mute"> · ${e.phone}</span>` : ''}${e.canceled_at ? html` <span class="badge">cancelado</span>` : ''}<span class="small mute"> · ${brDay(e.entered_on)}</span></td>
      <td data-l="Compra" class="n">${e.purchase_cents ? R(e.purchase_cents) : ''}</td><td data-l="Cupons" class="n">${e.coupons}</td><td data-l="Números">${rg ? (rg.from === rg.to ? `${rg.from}` : `${rg.from} a ${rg.to}`) : ''}</td>
      <td>${canEdit && !e.canceled_at && !draws.length && !r.finished_at ? del(`/sorteios/participantes/${e.id}/cancelar`, 'Cancelar esta participação?', 'Cancelar') : ''}</td></tr>`; })}</tbody></table></div>` : ''}
  ${canEdit ? html`<div class="acts">${del(`/sorteios/${r.id}/arquivar`, 'Tirar este sorteio da lista?', 'Tirar da lista')}</div>` : ''}`;
}

// ---------- 3. Reuniões da equipe ----------

const TASK_BADGE = { atrasada: html`<span class="badge new">atrasada</span>`, hoje: html`<span class="badge new">para hoje</span>`, aberta: '', feita: html`<span class="badge ok">feita</span>` };

function meetingsPage({ rows, tasks, names, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Reuniões da equipe</h1>
    <p class="mute">Pauta, ata e o que ficou combinado em cada reunião, com quem faz e até quando. As tarefas atrasadas aparecem em Hoje. A ata sai pronta para mandar no grupo da equipe.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tarefas">Tarefas da equipe</a><a class="btn sm ghost" href="/mural">Mural de avisos</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${tasks.length ? html`<div class="card"><h2>Tarefas em aberto</h2><ul class="plain">${tasks.map(({ t, m, state }) => html`<li><b>${t.what}</b>${t.who ? ` · ${t.who}` : ''}${t.due_on ? ` · até ${brDay(t.due_on)}` : ''} ${TASK_BADGE[state]}
    <span class="small mute">· <a href="/reunioes/${m.id}">${m.title}</a></span>${canEdit ? html` <form method="post" action="/reunioes/tarefas/${t.id}/feita" class="inline tight"><input type="hidden" name="back" value="lista"><button class="sm" type="submit">Feita</button></form>` : ''}</li>`)}</ul></div>` : ''}
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Dia</th><th>Reunião</th><th class="n">Tarefas</th></tr></thead><tbody>
    ${rows.map(({ m, tasks: n, open }) => html`<tr><td data-l="Dia">${brDay(m.held_on)}${m.held_on > today ? html` <span class="badge">marcada</span>` : ''}</td><td data-l="Reunião"><a href="/reunioes/${m.id}"><b>${m.title}</b></a>${m.minutes ? '' : html` <span class="small mute">sem ata</span>`}</td>
      <td data-l="Tarefas" class="n">${n}${open ? html`<span class="small mute"> · ${open} em aberto</span>` : ''}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhuma reunião anotada.</p></div>`}
  ${canEdit ? html`<form method="post" action="/reunioes" class="card stackform"><h2>Anotar reunião</h2><div class="grid2">
      <label class="grow">Assunto<input name="title" maxlength="100" required placeholder="Reunião de dezembro"></label><label>Dia<input type="date" name="held_on" value="${today}"></label>
      <label class="grow">Presentes<input name="attendees" maxlength="300" placeholder="Ana, Bruno, Carla"></label>
      <label class="grow">Pauta<textarea name="agenda" rows="3" maxlength="2000"></textarea></label>
      <label class="grow">Ata (o que foi conversado e decidido)<textarea name="minutes" rows="5" maxlength="6000"></textarea></label></div>
      <button class="pri" type="submit">Salvar</button></form>${namesList('pessoas-reuniao', names)}` : ''}`;
}

function meetingPage({ m, tasks, text, names, today, canEdit, canApprove, saved, error }) {
  return html`<div class="top"><div><h1>${m.title}</h1><p class="mute">${brDay(m.held_on)}${m.attendees ? ` · ${m.attendees}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/reunioes">Todas as reuniões</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${m.agenda ? html`<div class="card"><h2>Pauta</h2><p class="pre">${m.agenda}</p></div>` : ''}
  <div class="card"><h2>Ata</h2>${m.minutes ? html`<p class="pre">${m.minutes}</p>` : html`<p class="mute">A ata ainda não foi escrita.</p>`}</div>
  <div class="card"><h2>Tarefas</h2>${tasks.length ? html`<ul class="plain">${tasks.map(({ t, state }) => html`<li>${t.done_on ? html`<s>${t.what}</s>` : html`<b>${t.what}</b>`}${t.who ? ` · ${t.who}` : ''}${t.due_on ? ` · até ${brDay(t.due_on)}` : ''} ${TASK_BADGE[state]}
      ${t.done_on ? html`<span class="small mute"> ${t.done_by} em ${brDay(t.done_on)}</span>` : ''}${canEdit ? btn(`/reunioes/tarefas/${t.id}/feita`, t.done_on ? 'Reabrir' : 'Feita', t.done_on ? 'sm ghost' : 'sm') : ''}</li>`)}</ul>`
    : html`<p class="mute">Nenhuma tarefa.</p>`}
    ${canEdit ? html`<form method="post" action="/reunioes/${m.id}/tarefas" class="stackform"><div class="grid2"><label class="grow">O que fazer<input name="what" maxlength="160" required></label>
      <label>Quem<input name="who" maxlength="80" list="pessoas-reuniao"></label><label>Até<input type="date" name="due_on" min="${today}"></label></div><button class="sm" type="submit">Anotar tarefa</button></form>${namesList('pessoas-reuniao', names)}` : ''}</div>
  <div class="card"><h2>Texto para mandar à equipe</h2><p class="pre small">${text}</p><button class="btn sm ghost" type="button" data-copy="${text}">Copiar texto</button></div>
  ${canEdit ? html`<details class="card"><summary>Mudar a reunião e a ata</summary><form method="post" action="/reunioes/${m.id}" class="stackform"><div class="grid2">
      <label class="grow">Assunto<input name="title" maxlength="100" required value="${m.title}"></label><label>Dia<input type="date" name="held_on" value="${m.held_on}"></label>
      <label class="grow">Presentes<input name="attendees" maxlength="300" value="${m.attendees}"></label>
      <label class="grow">Pauta<textarea name="agenda" rows="3" maxlength="2000">${m.agenda}</textarea></label>
      <label class="grow">Ata<textarea name="minutes" rows="6" maxlength="6000">${m.minutes}</textarea></label></div>
      <button class="pri" type="submit">Salvar</button></form></details>` : ''}
  ${canApprove ? html`<div class="acts">${del(`/reunioes/${m.id}/arquivar`, 'Tirar esta reunião da lista?', 'Tirar da lista')}</div>` : ''}`;
}

// ---------- 4. Vagas e candidatos ----------

const STAGE_BADGE = { aprovado: 'ok', reprovado: '', desistiu: '', entrevista: 'warn', teste: 'warn', recebido: '' };
const jobForm = (j) => html`<label class="grow">Cargo<input name="title" maxlength="100" required value="${j.title || ''}" placeholder="Operador de caixa"></label>
  <label>Tipo<select name="kind">${opts(JOB_KINDS, j.kind || 'clt')}</select></label><label>Salário (opcional)<input name="salary" inputmode="decimal" maxlength="12" value="${moneyInput(j.salary_cents)}"></label>
  <label class="grow">Horário<input name="hours" maxlength="120" value="${j.hours || ''}" placeholder="Segunda a sábado, 7h às 15h20"></label>
  <label class="grow">Descrição (o que faz, o que precisa)<textarea name="description" rows="4" maxlength="2000">${j.description || ''}</textarea></label>`;

function jobsPage({ rows, saved, error }) {
  return html`<div class="top"><div><h1>Vagas e candidatos</h1>
    <p class="mute">As vagas abertas, os currículos que chegaram e em que etapa está cada candidato. O app monta o texto da vaga para divulgar. Só o dono e quem aprova veem esta tela.
      Apague os dados de quem não foi chamado quando não precisar mais deles.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/equipe">Equipe</a><a class="btn sm ghost" href="/exames">Exames ocupacionais</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Vaga</th><th>Aberta em</th><th class="n">Candidatos</th><th>Andamento</th></tr></thead><tbody>
    ${rows.map(({ j, counts }) => { const n = Object.values(counts).reduce((a, b) => a + b, 0); return html`<tr><td data-l="Vaga"><a href="/vagas/${j.id}"><b>${j.title}</b></a><span class="small mute"> · ${JOB_KINDS[j.kind] || j.kind}</span>${j.closed_on ? html` <span class="badge">fechada</span>` : ''}</td>
      <td data-l="Aberta em">${brDay(j.opened_on)}</td><td data-l="Candidatos" class="n">${n}</td>
      <td data-l="Andamento" class="small">${counts.entrevista ? `${counts.entrevista} para entrevista · ` : ''}${counts.teste ? `${counts.teste} em teste · ` : ''}${counts.aprovado ? `${counts.aprovado} aprovado` : ''}</td></tr>`; })}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhuma vaga aberta.</p></div>`}
  <form method="post" action="/vagas" class="card stackform"><h2>Abrir vaga</h2><div class="grid2">${jobForm({})}</div><button class="pri" type="submit">Abrir vaga</button></form>`;
}

function jobPage({ j, candidates, counts, ad, today, saved, error }) {
  return html`<div class="top"><div><h1>${j.title}</h1><p class="mute">${JOB_KINDS[j.kind] || j.kind}${j.salary_cents ? ` · ${R(j.salary_cents)}` : ''} · aberta em ${brDay(j.opened_on)}${j.closed_on ? ` · fechada em ${brDay(j.closed_on)}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/vagas">Todas as vagas</a>${j.closed_on ? btn(`/vagas/${j.id}/reabrir`, 'Reabrir vaga', 'sm ghost') : del(`/vagas/${j.id}/fechar`, 'Fechar esta vaga?', 'Fechar vaga')}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">${Object.entries(CANDIDATE_STAGES).filter(([k]) => counts[k]).map(([k, label]) => html`<div><b>${counts[k]}</b><span>${label.toLowerCase()}</span></div>`)}</div>
  ${candidates.length ? html`<div class="card"><h2>Candidatos</h2><table class="stack"><thead><tr><th>Candidato</th><th>Etapa</th><th></th></tr></thead><tbody>
    ${candidates.map((c) => html`<tr><td data-l="Candidato"><b>${c.name}</b>${c.phone ? html`<span class="small mute"> · ${c.phone}</span>` : ''}<span class="small mute"> · ${CANDIDATE_SOURCES[c.source] || c.source}</span>
        ${c.rating ? html`<span class="small"> · nota ${c.rating} de 5</span>` : ''}${c.note ? html`<br><span class="small">${c.note}</span>` : ''}</td>
      <td data-l="Etapa"><span class="badge ${STAGE_BADGE[c.stage] || ''}">${CANDIDATE_STAGES[c.stage] || c.stage}</span>${c.interview_on ? html`<span class="small mute"> · ${brDay(c.interview_on)}</span>` : ''}</td>
      <td><details><summary class="small">Atualizar</summary><form method="post" action="/vagas/candidatos/${c.id}" class="stackform">
        <label>Etapa<select name="stage">${opts(CANDIDATE_STAGES, c.stage)}</select></label><label>Entrevista<input type="date" name="interview_on" value="${c.interview_on || ''}" max="${today.slice(0, 4)}-12-31"></label>
        <label>Nota de 1 a 5<input name="rating" inputmode="numeric" maxlength="1" value="${c.rating || ''}"></label><label>Observação<input name="note" maxlength="300" value="${c.note}"></label>
        <button class="sm" type="submit">Salvar</button></form>${del(`/vagas/candidatos/${c.id}/apagar`, `Apagar os dados de ${c.name}?`, 'Apagar dados')}</details></td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum candidato ainda.</p></div>`}
  <form method="post" action="/vagas/${j.id}/candidatos" class="card stackform"><h2>Anotar candidato</h2><div class="grid2">
    <label class="grow">Nome<input name="name" maxlength="80" required></label><label>Telefone<input name="phone" inputmode="tel" maxlength="30"></label>
    <label>Como chegou<select name="source">${opts(CANDIDATE_SOURCES, 'loja')}</select></label><label class="grow">Observação<input name="note" maxlength="300" placeholder="Já trabalhou em padaria"></label></div>
    <button class="pri" type="submit">Anotar</button></form>
  <div class="card"><h2>Texto para divulgar a vaga</h2><p class="pre small">${ad}</p><button class="btn sm ghost" type="button" data-copy="${ad}">Copiar texto</button></div>
  <details class="card"><summary>Mudar a vaga</summary><form method="post" action="/vagas/${j.id}/dados" class="stackform"><div class="grid2">${jobForm(j)}</div><button class="pri" type="submit">Salvar</button></form></details>`;
}

// ---------- 5. Caixa de ideias ----------

const IDEA_BADGE = { nova: 'new', avaliando: 'warn', aprovada: 'ok', feita: 'ok', descartada: '' };

function ideasPage({ rows, userId, canAnswer, saved, error }) {
  const open = (i) => i.status !== 'feita' && i.status !== 'descartada';
  return html`<div class="top"><div><h1>Caixa de ideias</h1>
    <p class="mute">Qualquer pessoa da equipe, até quem só tem acesso de leitura, manda uma ideia para melhorar a loja, com ou sem o nome, e vota nas ideias dos colegas.
      Quem aprova responde e diz o que vai ser feito.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/mural">Mural de avisos</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="post" action="/ideias" class="card stackform"><h2>Mandar uma ideia</h2>
    <label>Ideia em poucas palavras<input name="title" maxlength="100" required placeholder="Pôr o pão francês perto da entrada às 17h"></label>
    <label>Explique, se quiser<textarea name="body" rows="3" maxlength="1000"></textarea></label>
    <label class="check"><input type="checkbox" name="anonymous" value="1"> Mandar sem o meu nome</label>
    <button class="pri" type="submit">Mandar</button></form>
  ${rows.length ? rows.map((i) => html`<div class="card${open(i) ? '' : ' mute'}"><div class="acts" style="justify-content:space-between"><h2>${i.title} <span class="badge ${IDEA_BADGE[i.status] || ''}">${IDEA_STATUS[i.status] || i.status}</span></h2>
      ${open(i) ? html`<form method="post" action="/ideias/${i.id}/voto" class="inline tight"><button class="sm${i.mine ? ' pri' : ' ghost'}" type="submit" aria-pressed="${i.mine ? 'true' : 'false'}">${i.mine ? 'Votei' : 'Votar'} · ${i.votes}</button></form>` : html`<span class="small mute">${plural(i.votes, 'voto', 'votos')}</span>`}</div>
    ${i.body ? html`<p class="pre">${i.body}</p>` : ''}
    <p class="small mute">${i.anonymous ? 'Sem nome' : i.author_name}${i.author_id === userId ? ' (você)' : ''} · ${brDay(i.created_at.slice(0, 10))}</p>
    ${i.answer ? html`<p class="small"><b>Resposta${i.answered_by ? ` de ${i.answered_by}` : ''}:</b> ${i.answer}</p>` : ''}
    ${canAnswer ? html`<details><summary class="small">Responder</summary><form method="post" action="/ideias/${i.id}/status" class="stackform"><div class="grid2">
      <label>Situação<select name="status">${opts(IDEA_STATUS, i.status)}</select></label><label class="grow">Resposta para a equipe<input name="answer" maxlength="500" value="${i.answer}"></label></div>
      <button class="sm" type="submit">Salvar</button></form>${del(`/ideias/${i.id}/apagar`, 'Apagar esta ideia?')}</details>` : ''}</div>`)
    : html`<div class="card empty"><p class="mute">Nenhuma ideia ainda. Mande a primeira!</p></div>`}`;
}

// ---------- 6. Procedimentos da loja ----------

const procForm = (p, multi) => html`<div class="grid2"><label class="grow">Nome<input name="title" maxlength="100" required value="${p.title || ''}" placeholder="Fechamento do caixa"></label>
  <label>Setor<input name="area" maxlength="60" value="${p.area || ''}" placeholder="Caixa"></label>
  <label class="grow">Passo a passo (um passo por linha)<textarea name="steps" rows="8" maxlength="5000" required>${p.steps || ''}</textarea></label>
  ${multi ? html`<label class="check"><input type="checkbox" name="all_stores" value="1"> Para todas as lojas</label>` : ''}</div>`;

function proceduresPage({ rows, canEdit, saved, error }) {
  const unread = rows.filter((r) => !r.read).length;
  return html`<div class="top"><div><h1>Procedimentos da loja</h1>
    <p class="mute">O jeito certo de fazer cada tarefa, passo a passo: abrir e fechar o caixa, receber mercadoria, limpar o fatiador. Cada pessoa marca que leu.
      Quando o procedimento muda, todos precisam ler de novo, e ele aparece em Hoje para quem não leu.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/treinamentos">Treinamentos</a><a class="btn sm ghost" href="/checklist">Checklist</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card">${unread ? html`<p><span class="badge new">${plural(unread, 'procedimento para ler', 'procedimentos para ler')}</span></p>` : ''}<table class="stack"><thead><tr><th>Procedimento</th><th>Setor</th><th>Você</th>${canEdit ? html`<th>Equipe</th>` : ''}</tr></thead><tbody>
    ${rows.map(({ p, read, who }) => html`<tr><td data-l="Procedimento"><a href="/procedimentos/${p.id}"><b>${p.title}</b></a><span class="small mute"> · versão ${p.version}</span></td><td data-l="Setor">${p.area}</td>
      <td data-l="Você">${read ? html`<span class="badge ok">leu</span>` : html`<span class="badge new">ler</span>`}</td>
      ${who ? html`<td data-l="Equipe" class="small">${who.pending.length ? `falta ${who.pending.length}` : 'todos leram'}</td>` : ''}</tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum procedimento cadastrado.</p></div>`}
  ${canEdit ? html`<form method="post" action="/procedimentos" class="card stackform"><h2>Cadastrar procedimento</h2>${procForm({}, true)}<button class="pri" type="submit">Cadastrar</button></form>` : ''}`;
}

function procedurePage({ p, steps, read, who, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>${p.title}</h1><p class="mute">${p.area ? `${p.area} · ` : ''}versão ${p.version} · ${p.updated_by} em ${brDay(p.updated_at.slice(0, 10))}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/procedimentos">Todos os procedimentos</a><button class="btn sm ghost" type="button" data-print>Imprimir</button></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><ol class="guide">${steps.map((s) => html`<li>${s}</li>`)}</ol>
    <div class="acts noprint">${read ? html`<span class="badge ok">você leu esta versão</span>` : btn(`/procedimentos/${p.id}/li`, 'Li e entendi', 'pri')}</div></div>
  ${who ? html`<div class="card noprint"><h2>Quem leu esta versão</h2><p class="small">${who.pending.length ? html`Falta ler: <b>${who.pending.map((x) => x.name).join(', ')}</b>` : 'Todo mundo leu.'}
    ${who.read.length ? html`<span class="mute"> · Leram: ${who.read.map((x) => x.name).join(', ')}</span>` : ''}</p></div>` : ''}
  ${canEdit ? html`<details class="card noprint"><summary>Mudar o procedimento</summary><form method="post" action="/procedimentos/${p.id}" class="stackform">${procForm(p, false)}
      <p class="hint">Mudar o nome ou os passos cria uma versão nova: todos precisam ler de novo.</p><button class="pri" type="submit">Salvar</button></form>
      ${del(`/procedimentos/${p.id}/arquivar`, 'Tirar este procedimento da lista?', 'Tirar da lista')}</details>` : ''}`;
}

// ---------- 7. Vale-transporte e vale-refeição ----------

function benefitsPage({ rows, total, month, override, edit, names, saved, error }) {
  const b = edit || {};
  return html`<div class="top"><div><h1>Vale-transporte e vale-refeição · ${monthFull(month)}</h1>
    <p class="mute">Quanto cada pessoa recebe de vale no mês e quanto sai para a loja. O vale-transporte pode descontar até 6% do salário-base, nunca mais do que o próprio vale.
      Os dias do mês contam os dias úteis (com ou sem sábado) menos os feriados nacionais e os da loja. Só o dono e quem aprova veem esta tela.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/beneficios?mes=${shiftM(month, -1)}">Mês anterior</a><a class="btn sm ghost" href="/beneficios?mes=${shiftM(month, 1)}">Mês seguinte</a>
      <a class="btn sm ghost" href="/pagamento-equipe">Pagamento da equipe</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="kpis"><div><b>${R(total.store)}</b><span>a loja paga no mês</span></div><div><b>${R(total.vt)}</b><span>de vale-transporte</span></div>
      <div><b>${R(total.meal)}</b><span>de vale-refeição</span></div><div><b>${R(total.discount)}</b><span>descontado dos salários</span></div></div>
    <div class="card"><table class="stack"><thead><tr><th>Pessoa</th><th class="n">Dias</th><th class="n">Vale-transporte</th><th class="n">Desconto (até 6%)</th><th class="n">Vale-refeição</th><th class="n">Loja paga</th><th></th></tr></thead><tbody>
    ${rows.map(({ b: x, days: d, cost }) => html`<tr><td data-l="Pessoa"><b>${x.person}</b>${x.vt_opt_out ? html` <span class="badge">não quer VT</span>` : ''}${x.note ? html`<br><span class="small mute">${x.note}</span>` : ''}</td>
      <td data-l="Dias" class="n">${d}</td><td data-l="Vale-transporte" class="n">${R(cost.vt)}${cost.vt ? html`<span class="small mute"> (${x.trips_per_day} × ${R(x.fare_cents)})</span>` : ''}</td>
      <td data-l="Desconto" class="n">${R(cost.vtDiscount)}</td><td data-l="Vale-refeição" class="n">${R(cost.meal)}${cost.mealDiscount ? html`<span class="small mute"> (−${R(cost.mealDiscount)})</span>` : ''}</td>
      <td data-l="Loja paga" class="n"><b>${R(cost.store)}</b></td>
      <td><a class="btn sm ghost" href="/beneficios?mes=${month}&editar=${x.id}">Mudar</a>${del(`/beneficios/${x.id}/arquivar`, `Tirar ${x.person} da lista de vales?`, 'Tirar')}</td></tr>`)}</tbody></table>
    <form method="get" action="/beneficios" class="acts"><input type="hidden" name="mes" value="${month}"><label>Usar outro número de dias para todos<input name="dias" inputmode="numeric" maxlength="2" value="${override || ''}" placeholder="22"></label><button class="sm ghost" type="submit">Recalcular</button></form></div>`
    : html`<div class="card empty"><p class="mute">Ninguém na lista de vales.</p></div>`}
  <form method="post" action="/beneficios" class="card stackform"><h2>${edit ? `Mudar os vales de ${edit.person}` : 'Anotar os vales de uma pessoa'}</h2><div class="grid2">
    <label class="grow">Pessoa<input name="person" maxlength="80" required list="pessoas-vales" value="${b.person || ''}"></label><label>Salário-base<input name="salary" inputmode="decimal" maxlength="12" value="${moneyInput(b.salary_cents)}"></label>
    <label>Passagem (cada viagem)<input name="fare" inputmode="decimal" maxlength="10" value="${moneyInput(b.fare_cents)}" placeholder="5,00"></label>
    <label>Viagens por dia<input name="trips_per_day" inputmode="numeric" maxlength="1" value="${b.trips_per_day ?? ''}" placeholder="2"></label>
    <label class="check"><input type="checkbox" name="vt_opt_out" value="1"${b.vt_opt_out ? html` checked` : ''}> Não quer vale-transporte</label>
    <label>Vale-refeição por dia<input name="meal_day" inputmode="decimal" maxlength="10" value="${moneyInput(b.meal_day_cents)}"></label>
    <label>Desconto do vale-refeição (%)<input name="meal_discount_pct" inputmode="decimal" maxlength="5" value="${b.meal_discount_pct ? num(b.meal_discount_pct) : ''}" placeholder="0"></label>
    <label class="check"><input type="checkbox" name="saturdays" value="1"${edit ? (b.saturdays ? html` checked` : '') : html` checked`}> Trabalha aos sábados</label>
    <label class="grow">Observação<input name="note" maxlength="160" value="${b.note || ''}"></label></div>
    <p class="hint">Quem não quer o vale-transporte deve assinar uma declaração. O desconto do vale-refeição depende do que a loja combinou (no PAT, até 20%).</p>
    <button class="pri" type="submit">Salvar</button>${edit ? html` <a class="btn ghost" href="/beneficios?mes=${month}">Cancelar</a>` : ''}</form>${namesList('pessoas-vales', names)}`;
}

// ---------- 8. Advertências e elogios ----------

const NOTE_BADGE = { elogio: 'ok', verbal: 'warn', escrita: 'new', suspensao: 'new' };

function staffNotesPage({ summary, recent, person, history, names, today, saved, error }) {
  const line = (n) => html`<li><span class="badge ${NOTE_BADGE[n.kind] || ''}">${STAFF_NOTE_KINDS[n.kind] || n.kind}${n.days ? ` de ${days(n.days)}` : ''}</span> <b>${n.person}</b> · ${brDay(n.day)}
    <br><span class="pre small">${n.reason}</span>${n.witness ? html`<span class="small mute"> · testemunha: ${n.witness}</span>` : ''}<span class="small mute"> · por ${n.created_by}</span>
    ${n.kind === 'escrita' || n.kind === 'suspensao' ? html` <a class="small" href="/advertencias/${n.id}">Imprimir</a>` : ''} ${del(`/advertencias/${n.id}/apagar`, 'Apagar esta anotação?')}</li>`;
  return html`<div class="top"><div><h1>Advertências e elogios</h1>
    <p class="mute">O histórico de cada pessoa da equipe: elogios, advertências e suspensões, com o motivo e o dia. A advertência por escrito e a suspensão saem prontas para imprimir e a pessoa dar ciência.
      Só o dono e quem aprova veem esta tela. Escreva só o fato, sem detalhes de saúde.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/ausencias">Faltas e atrasos</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${summary.length ? html`<div class="card"><h2>Últimos 12 meses</h2><table class="stack"><thead><tr><th>Pessoa</th><th class="n">Elogios</th><th class="n">Verbais</th><th class="n">Por escrito</th><th class="n">Suspensões</th></tr></thead><tbody>
    ${summary.map((p) => html`<tr><td data-l="Pessoa"><a href="/advertencias?pessoa=${encodeURIComponent(p.person)}"><b>${p.person}</b></a></td><td data-l="Elogios" class="n">${p.elogio}</td><td data-l="Verbais" class="n">${p.verbal}</td>
      <td data-l="Por escrito" class="n">${p.escrita}</td><td data-l="Suspensões" class="n">${p.suspensao}</td></tr>`)}</tbody></table></div>` : html`<div class="card empty"><p class="mute">Nada anotado.</p></div>`}
  ${person ? html`<div class="card"><h2>${person}</h2>${history.length ? html`<ul class="plain">${history.map(line)}</ul>` : html`<p class="mute">Nada anotado para esta pessoa.</p>`}</div>` : ''}
  <form method="post" action="/advertencias" class="card stackform"><h2>Anotar</h2><div class="grid2">
    <label class="grow">Pessoa<input name="person" maxlength="80" required list="pessoas-adv" value="${person || ''}"></label><label>Tipo<select name="kind">${opts(STAFF_NOTE_KINDS, 'elogio')}</select></label>
    <label>Dia<input type="date" name="day" value="${today}" max="${today}"></label><label>Dias de suspensão<input name="days" inputmode="numeric" maxlength="2" placeholder="1"></label>
    <label class="grow">Motivo<textarea name="reason" rows="3" maxlength="1000" required></textarea></label><label>Testemunha<input name="witness" maxlength="80"></label></div>
    <p class="hint">A suspensão não pode passar de 30 dias seguidos (CLT, art. 474). Converse com o contador antes de aplicar.</p>
    <button class="pri" type="submit">Salvar</button></form>${namesList('pessoas-adv', names)}
  ${!person && recent.length ? html`<details class="card"><summary>Últimas anotações</summary><ul class="plain">${recent.map(line)}</ul></details>` : ''}`;
}

function staffNoteSheet({ n, shop }) {
  const title = n.kind === 'suspensao' ? 'Suspensão disciplinar' : 'Advertência por escrito';
  return html`<div class="folha recibo"><h1>${title}</h1>
    <p>${shop}, ${brDay(n.day)}.</p>
    <p>Para: <b>${n.person}</b></p>
    <p>${n.kind === 'suspensao' ? html`Fica suspenso(a) por <b>${days(n.days)}</b>, sem receber esses dias, pelo motivo abaixo:` : 'Fica advertido(a) por escrito pelo motivo abaixo:'}</p>
    <p class="pre">${n.reason}</p>
    <p>Pedimos que o fato não se repita. A repetição pode levar a medidas mais graves, como prevê a CLT.</p>
    <p class="assinatura">_______________________________________<br>${shop}</p>
    <p class="assinatura">_______________________________________<br>Ciente: ${n.person}</p>
    ${n.witness ? html`<p class="assinatura">_______________________________________<br>Testemunha: ${n.witness}</p>` : ''}</div>
  <div class="noprint acts"><button class="pri" type="button" data-print>Imprimir</button><a class="btn ghost" href="/advertencias?pessoa=${encodeURIComponent(n.person)}">Voltar</a></div>`;
}

// ---------- 9. Exames ocupacionais ----------

const EXAM_BADGE = {
  vencido: html`<span class="badge new">vencido</span>`, vence: html`<span class="badge warn">vence logo</span>`, valido: html`<span class="badge ok">em dia</span>`, desligado: html`<span class="badge">desligado</span>`,
};

function examsPage({ people, recent, names, today, saved, error }) {
  const alerts = people.filter((x) => x.s.state === 'vencido' || x.s.state === 'vence');
  return html`<div class="top"><div><h1>Exames ocupacionais</h1>
    <p class="mute">O ASO de cada pessoa: admissional, periódico (em geral uma vez por ano), retorno ao trabalho, mudança de função e demissional. O app avisa em Hoje quando o exame vence nos próximos 30 dias.
      Só o dono e quem aprova veem esta tela. Anote só se a pessoa está apta: nunca o diagnóstico. Guarde o ASO em Fotos e comprovantes.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/treinamentos">Treinamentos</a><a class="btn sm ghost" href="/fotos">Fotos e comprovantes</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${alerts.length ? html`<div class="card"><h2>Para marcar</h2><ul class="plain">${alerts.map(({ e, s }) => html`<li><b>${e.person}</b>: ${EXAM_KINDS[e.kind] || e.kind} ${EXAM_BADGE[s.state]}
    <span class="small mute">${s.state === 'vencido' ? `venceu em ${brDay(e.expires_on)}` : `vence em ${brDay(e.expires_on)} (${days(s.left)})`}</span></li>`)}</ul></div>` : ''}
  ${people.length ? html`<div class="card"><h2>Último exame de cada pessoa</h2><table class="stack"><thead><tr><th>Pessoa</th><th>Exame</th><th>Vale até</th></tr></thead><tbody>
    ${people.map(({ e, s }) => html`<tr><td data-l="Pessoa"><b>${e.person}</b></td><td data-l="Exame">${EXAM_KINDS[e.kind] || e.kind} · ${brDay(e.done_on)} · ${EXAM_RESULTS[e.result] || e.result}${e.clinic ? html`<span class="small mute"> · ${e.clinic}</span>` : ''}</td>
      <td data-l="Vale até">${e.expires_on ? brDay(e.expires_on) : '—'} ${EXAM_BADGE[s.state]}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum exame anotado.</p></div>`}
  <form method="post" action="/exames" class="card stackform"><h2>Anotar exame</h2><div class="grid2">
    <label class="grow">Pessoa<input name="person" maxlength="80" required list="pessoas-exame"></label><label>Tipo<select name="kind">${opts(EXAM_KINDS, 'periodico')}</select></label>
    <label>Dia<input type="date" name="done_on" value="${today}" max="${today}"></label><label>Vale por (meses)<input name="valid_months" inputmode="numeric" maxlength="2" placeholder="12"></label>
    <label>Resultado<select name="result">${opts(EXAM_RESULTS, 'apto')}</select></label><label>Clínica<input name="clinic" maxlength="80"></label>
    <label class="grow">Observação<input name="note" maxlength="160" placeholder="Sem diagnóstico"></label></div>
    <button class="pri" type="submit">Anotar</button></form>${namesList('pessoas-exame', names)}
  ${recent.length ? html`<details class="card"><summary>Últimos lançamentos</summary><ul class="plain small">${recent.map((e) => html`<li>${brDay(e.done_on)}: ${e.person}, ${EXAM_KINDS[e.kind] || e.kind} (${EXAM_RESULTS[e.result] || e.result})
    ${del(`/exames/${e.id}/apagar`, 'Apagar este exame?')}</li>`)}</ul></details>` : ''}`;
}

// ---------- 10. Reembolsos à equipe ----------

const REFUND_BADGE = { pedido: 'new', aprovado: 'warn', pago: 'ok', recusado: '' };

function refundsPage({ pending, done, totals, month, current, today, userName, names, canAsk, canDecide, userId, saved, error }) {
  const row = (r) => html`<tr><td data-l="Dia">${brDay(r.spent_on)}</td><td data-l="Pessoa"><b>${r.person}</b></td><td data-l="O quê">${r.description}${r.refuse_reason ? html`<br><span class="small">Motivo: ${r.refuse_reason}</span>` : ''}</td>
    <td data-l="Valor" class="n">${R(r.amount_cents)}</td>
    <td data-l="Situação"><span class="badge ${REFUND_BADGE[r.status] || ''}">${REFUND_STATUS[r.status] || r.status}</span>${r.paid_on ? html`<span class="small mute"> · ${brDay(r.paid_on)}, ${(PAY_METHODS[r.paid_method] || r.paid_method).toLowerCase()}</span>` : ''}${r.decided_by && r.status !== 'pedido' ? html`<span class="small mute"> · ${r.decided_by}</span>` : ''}</td>
    <td>${canDecide && r.status === 'pedido' ? btn(`/reembolsos/${r.id}/aprovar`, 'Aprovar', 'sm pri') : ''}
      ${canDecide && r.status === 'aprovado' ? html`<form method="post" action="/reembolsos/${r.id}/pago" class="inline tight"><select name="method" aria-label="Forma">${opts(PAY_METHODS, 'pix')}</select><input type="date" name="paid_on" value="${today}" max="${today}" aria-label="Dia"><button class="sm pri" type="submit">Pago</button></form>` : ''}
      ${canDecide && (r.status === 'pedido' || r.status === 'aprovado') ? html`<details><summary class="small">Recusar</summary><form method="post" action="/reembolsos/${r.id}/recusar" class="inline tight"><input name="reason" maxlength="200" required placeholder="Motivo" aria-label="Motivo"><button class="sm ghost" type="submit">Recusar</button></form></details>` : ''}
      ${(r.status === 'pedido' && r.created_by_id === userId) || (canDecide && r.status !== 'pago') ? del(`/reembolsos/${r.id}/apagar`, 'Apagar este pedido?') : ''}</td></tr>`;
  const head = html`<thead><tr><th>Dia</th><th>Pessoa</th><th>O quê</th><th class="n">Valor</th><th>Situação</th><th></th></tr></thead>`;
  return html`<div class="top"><div><h1>Reembolsos à equipe</h1>
    <p class="mute">Quando alguém da equipe paga do próprio bolso uma coisa da loja (gás, um conserto, material de limpeza), anota aqui com o valor. Quem aprova aprova ou recusa e anota quando pagou.
      ${canDecide ? '' : 'Você vê só os seus pedidos.'} Guarde a nota em Fotos e comprovantes.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/reembolsos?mes=${shiftM(month, -1)}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="/reembolsos?mes=${shiftM(month, 1)}">Mês seguinte</a>` : ''}
      <a class="btn sm ghost" href="/despesas">Despesas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(totals.pedido)}</b><span>${plural(totals.count.pedido, 'pedido esperando', 'pedidos esperando')}</span></div><div><b>${R(totals.aprovado)}</b><span>aprovado, a pagar</span></div>
    <div><b>${R(totals.pago)}</b><span>pago em ${monthFull(month)}</span></div></div>
  ${pending.length ? html`<div class="card"><h2>Em andamento</h2><table class="stack">${head}<tbody>${pending.map(row)}</tbody></table></div>` : html`<div class="card empty"><p class="mute">Nenhum pedido em andamento.</p></div>`}
  ${done.length ? html`<div class="card"><h2>Pagos e recusados em ${monthFull(month)}</h2><table class="stack">${head}<tbody>${done.map(row)}</tbody></table></div>` : ''}
  ${canAsk ? html`<form method="post" action="/reembolsos" class="card stackform"><h2>Pedir reembolso</h2><div class="grid2">
      ${canDecide ? html`<label>Quem pagou<input name="person" maxlength="80" list="pessoas-reemb" value="${userName}"></label>` : ''}
      <label class="grow">O que foi comprado<input name="description" maxlength="120" required placeholder="Botijão de gás"></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required></label><label>Dia<input type="date" name="spent_on" value="${today}" max="${today}"></label></div>
      <button class="pri" type="submit">Pedir</button></form>${canDecide ? namesList('pessoas-reemb', names) : ''}` : ''}`;
}

module.exports = {
  lostPage, rafflesPage, rafflePage, meetingsPage, meetingPage, jobsPage, jobPage, ideasPage, proceduresPage, procedurePage,
  benefitsPage, staffNotesPage, staffNoteSheet, examsPage, refundsPage,
};
