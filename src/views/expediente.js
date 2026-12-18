'use strict';

// Telas da décima sétima rodada: cartão fidelidade, adiantamentos da equipe, comissão dos vendedores, férias da equipe,
// veículo da loja, entregas para clientes, orçamentos para clientes, divisão das gorjetas, uniformes e EPIs e pagamento da equipe.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { addDays } = require('../core/payterms');
const {
  VEHICLE_KINDS, DELIVERY_STATUS, DELIVERY_PAY, deliveryCharge, CQ_STATUS, TIP_METHODS, GEAR_KINDS, GEAR_SUGGESTIONS, VACATION_MAX_DAYS,
} = require('../core/workday');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const shiftM = (month, k) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const num = (n) => String(n).replace('.', ',');
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const moneyInput = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
const birthdayText = (b) => (b ? `${b.slice(3, 5)}/${b.slice(0, 2)}` : '');
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const pickStore = html`<p class="hint">Escolha uma loja no alto da tela para usar esta parte.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${v}</option>`);
const namesList = (id, names) => html`<datalist id="${id}">${names.map((n) => html`<option value="${n}">`)}</datalist>`;
const monthNav = (path, month, current) => html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, -1)}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, 1)}">Mês seguinte</a>` : ''}`;
const del = (action, question, label = 'Apagar') => html`<form method="post" action="${action}" class="inline" data-confirm="${question}"><button class="sm ghost" type="submit">${label}</button></form>`;

// ---------- 1. Cartão fidelidade ----------

function ruleText(rule, defaults) {
  const r = rule || defaults;
  return `1 ponto a cada ${R(r.cents_per_point)} em compras; com ${plural(r.points_goal, 'ponto', 'pontos')} o cliente ganha: ${r.reward}.`;
}

function loyaltyPage({ rule, defaults, rows, total, q, ready, birthdays, monthStats, canEdit, canSetup, saved, error }) {
  const r = rule || defaults;
  return html`<div class="top"><div><h1>Cartão fidelidade</h1>
    <p class="mute">O cartão de carimbos, sem papel: a cada compra o cliente junta pontos e, ao chegar na meta, ganha o prêmio combinado.
      O app mostra quem já pode trocar e quem faz aniversário nos próximos dias. Nada é mandado ao cliente: você fala com ele no balcão.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fiado">Caderneta de fiado</a><a class="btn sm ghost" href="/vales">Vale-presente</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Regra do cartão</h2>
    <p class="mute">${rule ? ruleText(rule) : 'A regra ainda não foi salva. Sugestão para começar: '}${rule ? '' : ruleText(null, defaults)}</p>
    <div class="kpis"><div><b>${total}</b><span>clientes no cartão</span></div><div><b>${ready}</b><span>já podem trocar</span></div>
      <div><b>${monthStats.buys}</b><span>compras lançadas no mês</span></div><div><b>${monthStats.rewards}</b><span>prêmios entregues no mês</span></div></div>
    ${canSetup ? html`<details${rule ? '' : html` open`}><summary class="small">${rule ? 'Mudar a regra' : 'Salvar a regra'}</summary>
      <form method="post" action="/fidelidade/regra" class="stackform"><div class="grid2">
        <label>1 ponto a cada (R$)<input name="cents_per_point" inputmode="decimal" maxlength="10" required value="${moneyInput(r.cents_per_point)}"></label>
        <label>Pontos para o prêmio<input name="points_goal" inputmode="numeric" maxlength="4" required value="${r.points_goal}"></label>
        <label class="grow">Prêmio<input name="reward" maxlength="100" required value="${r.reward}" placeholder="Um pão de queijo grande"></label></div>
        <p class="hint">Mudar a regra vale para as próximas compras. Os pontos que o cliente já tem ficam como estão.</p>
        <button class="sm" type="submit">Salvar regra</button></form></details>` : ''}</div>
  ${birthdays.length ? html`<div class="card"><h2>Aniversários nos próximos 15 dias</h2><ul class="plain">
    ${birthdays.map((x) => html`<li><a href="/fidelidade/${x.c.id}">${x.c.name}</a> · ${x.inDays === 0 ? html`<span class="badge ok">hoje</span>` : x.inDays === 1 ? 'amanhã' : shortDay(x.day)}</li>`)}</ul></div>` : ''}
  ${canEdit ? html`<form method="post" action="/fidelidade/clientes" class="card stackform"><h2>Cadastrar cliente</h2>
    <div class="grid2"><label>Nome<input name="name" maxlength="80" required placeholder="Dona Maria"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30" placeholder="(62) 99999-0000"></label>
      <label>Aniversário (dia/mês)<input name="birthday" maxlength="10" placeholder="07/05"></label>
      <label>Observação<input name="note" maxlength="120"></label></div>
    <button class="pri" type="submit">Cadastrar</button></form>` : readOnly}
  <div class="card"><h2>Clientes</h2>
    <form method="get" action="/fidelidade" class="inline"><label class="grow">Procurar por nome ou telefone<input name="q" value="${q}" maxlength="60"></label><button class="sm" type="submit">Procurar</button>${q ? html`<a class="btn sm ghost" href="/fidelidade">Ver todos</a>` : ''}</form>
    ${rows.length ? html`<table class="stack"><thead><tr><th>Cliente</th><th>Pontos</th><th>Última compra</th></tr></thead><tbody>
      ${rows.map(({ c, b }) => html`<tr><td data-l="Cliente"><a href="/fidelidade/${c.id}"><b>${c.name}</b></a>${c.phone ? html`<br><span class="mute small">${c.phone}</span>` : ''}</td>
        <td data-l="Pontos">${b.points}${b.ready ? html` <span class="badge ok">pode trocar</span>` : html` <span class="mute small">faltam ${b.missing}</span>`}</td>
        <td data-l="Última compra">${b.last ? shortDay(b.last.slice(0, 10)) : '—'}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">${q ? 'Nenhum cliente encontrado.' : 'Nenhum cliente no cartão ainda.'}</p>`}</div>`;
}

function loyaltyCustomer({ c, rule, defaults, entries, b, canEdit, canFix, saved, error }) {
  const r = rule || defaults;
  const kindText = { compra: 'Compra', resgate: 'Prêmio', ajuste: 'Ajuste' };
  return html`<div class="top"><div><h1>${c.name}</h1>
    <p class="mute">${[c.phone, c.birthday ? `aniversário ${birthdayText(c.birthday)}` : '', c.note].filter(Boolean).join(' · ') || 'Cliente do cartão fidelidade.'}${c.archived_at ? ' · fora da lista' : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fidelidade">Voltar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>${plural(b.points, 'ponto', 'pontos')}${b.ready ? ' · pode trocar' : ''}</h2>
    <span class="meter bud" role="img" aria-label="${b.points} de ${r.points_goal} pontos"><i data-w="${Math.min(100, Math.round((Math.max(0, b.points) / r.points_goal) * 100))}"></i></span>
    <p class="mute">${b.ready ? `Já pode trocar por: ${r.reward}.` : `Faltam ${plural(b.missing, 'ponto', 'pontos')} para ${r.reward}.`} Gastou ${R(b.spent)} desde o cadastro${b.rewards ? ` e já ganhou ${plural(b.rewards, 'prêmio', 'prêmios')}` : ''}.</p>
    ${canEdit ? html`<form method="post" action="/fidelidade/${c.id}/compra" class="inline">
      <label class="grow">Valor da compra<input name="amount" inputmode="decimal" maxlength="12" required placeholder="45,90"></label>
      <label class="grow">Observação<input name="note" maxlength="120"></label><button class="pri sm" type="submit">Lançar compra</button></form>
      ${!rule ? html`<p class="hint">Quem aprova compras precisa salvar a regra do cartão antes do primeiro lançamento.</p>` : ''}
      ${b.ready ? html`<form method="post" action="/fidelidade/${c.id}/resgate" class="inline" data-confirm="Entregar o prêmio (${r.reward}) e descontar ${r.points_goal} pontos?"><button class="sm" type="submit">Entregar o prêmio</button></form>` : ''}` : ''}</div>
  ${entries.length ? html`<div class="card"><h2>Lançamentos</h2><table class="stack"><thead><tr><th>Quando</th><th>O quê</th><th>Pontos</th><th></th></tr></thead><tbody>
    ${entries.map((e) => html`<tr><td data-l="Quando">${shortDay(e.created_at.slice(0, 10))}</td>
      <td data-l="O quê">${kindText[e.kind]}${e.amount_cents != null ? ` · ${R(e.amount_cents)}` : ''}${e.note ? html`<br><span class="mute small">${e.note}</span>` : ''}${e.created_by ? html`<br><span class="mute small">${e.created_by}</span>` : ''}</td>
      <td data-l="Pontos">${e.points > 0 ? `+${e.points}` : e.points}</td>
      <td>${canFix ? del(`/fidelidade/${c.id}/lancamentos/${e.id}/apagar`, 'Apagar este lançamento? Os pontos dele saem do saldo.') : ''}</td></tr>`)}
  </tbody></table></div>` : ''}
  ${canEdit ? html`<details class="card"><summary>Mudar os dados ou tirar da lista</summary>
    <form method="post" action="/fidelidade/${c.id}/dados" class="stackform"><div class="grid2">
      <label>Nome<input name="name" maxlength="80" required value="${c.name}"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30" value="${c.phone}"></label>
      <label>Aniversário (dia/mês)<input name="birthday" maxlength="10" value="${birthdayText(c.birthday)}"></label>
      <label>Observação<input name="note" maxlength="120" value="${c.note}"></label></div>
      <button class="sm" type="submit">Salvar dados</button></form>
    ${del(`/fidelidade/${c.id}/arquivar`, `Tirar ${c.name} da lista? Os lançamentos continuam guardados.`, 'Tirar da lista')}</details>` : ''}`;
}

// ---------- 2. Adiantamentos da equipe ----------

function advancesPage({ month, current, people, rows, openTotal, names, today, saved, error }) {
  return html`<div class="top"><div><h1>Adiantamentos da equipe</h1>
    <p class="mute">Os vales em dinheiro dados a quem trabalha na loja antes do pagamento. Anote na hora, e no fim do mês o app mostra quanto descontar de cada pessoa.
      Em <a href="/pagamento-equipe">Pagamento da equipe</a> o desconto entra sozinho. Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end">${monthNav('/adiantamentos', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Em aberto para descontar: ${R(openTotal)}</h2>
    ${people.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th>Em aberto</th><th>Dado em ${monthFull(month)}</th></tr></thead><tbody>
      ${people.map((p) => html`<tr><td data-l="Pessoa">${p.person}</td><td data-l="Em aberto">${R(p.open)}${p.openCount ? html` <span class="mute small">(${p.openCount})</span>` : ''}</td><td data-l="No mês">${R(p.month)}</td></tr>`)}
    </tbody></table>` : html`<p class="mute">Nenhum adiantamento em aberto.</p>`}</div>
  <form method="post" action="/adiantamentos" class="card stackform"><h2>Anotar adiantamento</h2>
    <div class="grid2"><label>Pessoa<input name="person" maxlength="60" required list="equipe-adiant"></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="200,00"></label>
      <label>Dia<input type="date" name="given_on" value="${today}" max="${today}" min="${addDays(today, -90)}"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Pix; em dinheiro do caixa"></label></div>
    ${namesList('equipe-adiant', names)}<button class="pri" type="submit">Anotar</button></form>
  ${rows.length ? html`<div class="card"><h2>Adiantamentos</h2><table class="stack"><thead><tr><th>Dia</th><th>Pessoa</th><th>Valor</th><th></th></tr></thead><tbody>
    ${rows.map((a) => html`<tr><td data-l="Dia">${shortDay(a.given_on)}</td><td data-l="Pessoa">${a.person}${a.note ? html`<br><span class="mute small">${a.note}</span>` : ''}</td>
      <td data-l="Valor">${R(a.amount_cents)}<br>${a.settled_on ? html`<span class="badge ok">descontado ${shortDay(a.settled_on)}</span>` : html`<span class="badge warn">em aberto</span>`}</td>
      <td><div class="acts">${!a.settled_on ? html`<form method="post" action="/adiantamentos/${a.id}/descontar" class="inline tight"><button class="sm" type="submit">Descontei</button></form>`
        : !a.closing_id ? html`<form method="post" action="/adiantamentos/${a.id}/descontar" class="inline tight"><input type="hidden" name="desfazer" value="1"><button class="sm ghost" type="submit">Voltar para em aberto</button></form>` : html`<span class="mute small">no fechamento do mês</span>`}
        ${!a.closing_id ? del(`/adiantamentos/${a.id}/apagar`, 'Apagar este adiantamento?') : ''}</div></td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 3. Comissão dos vendedores ----------

function commissionsPage({ month, current, report, prev, sales, rates, names, today, saved, error }) {
  const prevOf = (person) => prev.rows.find((r) => r.person.toLowerCase() === person.toLowerCase());
  return html`<div class="top"><div><h1>Comissão dos vendedores · ${monthFull(month)}</h1>
    <p class="mute">Lance as vendas de cada vendedor e o app soma a comissão do mês, com a porcentagem de cada um. O total entra em <a href="/pagamento-equipe">Pagamento da equipe</a>.
      Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end">${monthNav('/comissoes', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Vendido: ${R(report.sold)} · comissão: ${R(report.commission)}</h2>
    ${report.rows.length ? html`<table class="stack"><thead><tr><th>Vendedor</th><th>Vendas</th><th>Comissão</th><th>Mês anterior</th></tr></thead><tbody>
      ${report.rows.map((r) => { const p = prevOf(r.person); return html`<tr><td data-l="Vendedor">${r.person}</td><td data-l="Vendas">${R(r.sold)} <span class="mute small">(${r.count})</span></td>
        <td data-l="Comissão"><b>${R(r.commission)}</b></td><td data-l="Mês anterior">${p ? R(p.sold) : '—'}</td></tr>`; })}
    </tbody></table>` : html`<p class="mute">Nenhuma venda lançada neste mês.</p>`}</div>
  ${month === current || month === shiftM(current, -1) ? html`<form method="post" action="/comissoes" class="card stackform"><h2>Lançar venda</h2>
    <div class="grid2"><label>Vendedor<input name="person" maxlength="60" required list="equipe-com"></label>
      <label>Valor da venda<input name="amount" inputmode="decimal" maxlength="14" required placeholder="1.250,00"></label>
      <label>Dia<input type="date" name="sold_on" value="${month === current ? today : `${month}-01`}" max="${today}" min="${shiftM(current, -1)}-01"></label>
      <label>Comissão (%)<input name="pct" inputmode="decimal" maxlength="6" placeholder="em branco: a da pessoa"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Pedido 123; cliente João"></label></div>
    ${namesList('equipe-com', [...new Set([...rates.map((x) => x.person), ...names])])}<button class="pri" type="submit">Lançar</button></form>` : ''}
  <div class="card"><h2>Comissão de cada pessoa</h2>
    ${rates.length ? html`<ul class="plain">${rates.map((x) => html`<li>${x.person}: <b>${num(x.pct)}%</b></li>`)}</ul>` : html`<p class="mute">Nenhuma porcentagem salva. Salve a de cada vendedor para não precisar escrever em toda venda.</p>`}
    <form method="post" action="/comissoes/taxas" class="inline"><label class="grow">Pessoa<input name="person" maxlength="60" required list="equipe-com"></label>
      <label>Comissão (%)<input name="pct" inputmode="decimal" maxlength="6" placeholder="em branco: tira"></label><button class="sm" type="submit">Salvar</button></form>
    <p class="hint">Uma venda guarda a porcentagem do dia em que foi lançada. Mudar a da pessoa vale para as próximas.</p></div>
  ${sales.length ? html`<div class="card"><h2>Vendas do mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Vendedor</th><th>Venda</th><th></th></tr></thead><tbody>
    ${sales.map((s) => html`<tr><td data-l="Dia">${shortDay(s.sold_on)}</td><td data-l="Vendedor">${s.person}${s.note ? html`<br><span class="mute small">${s.note}</span>` : ''}</td>
      <td data-l="Venda">${R(s.amount_cents)}<br><span class="mute small">${num(s.pct)}% = ${R(Math.round((s.amount_cents * s.pct) / 100))}</span></td>
      <td>${del(`/comissoes/${s.id}/apagar`, 'Apagar esta venda?')}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 4. Férias da equipe ----------

function vacationsPage({ plan, clash, year, perYear, names, today, canEdit, saved, error }) {
  const line = (r) => html`<tr><td data-l="Pessoa"><b>${r.v.person}</b>${r.v.note ? html`<br><span class="mute small">${r.v.note}</span>` : ''}</td>
    <td data-l="Período">${brDay(r.v.starts_on)} a ${brDay(r.v.ends_on)}<br><span class="mute small">${plural(r.days, 'dia', 'dias')}${r.status === 'vai' ? ` · começa em ${plural(r.startsIn, 'dia', 'dias')}` : r.status === 'agora' ? ` · volta em ${brDay(addDays(r.v.ends_on, 1))}` : ''}</span></td>
    <td data-l="Avisos">${r.overlaps.length ? html`<span class="badge warn">junto com ${r.overlaps.join(', ')}</span> ` : ''}${clash.get(r.v.id) ? html`<span class="badge warn">${plural(clash.get(r.v.id), 'turno marcado', 'turnos marcados')} na escala</span>` : ''}</td>
    <td>${canEdit ? del(`/ferias/${r.v.id}/apagar`, `Apagar as férias de ${r.v.person}?`) : ''}</td></tr>`;
  const table = (rows) => html`<table class="stack"><thead><tr><th>Pessoa</th><th>Período</th><th>Avisos</th><th></th></tr></thead><tbody>${rows.map(line)}</tbody></table>`;
  return html`<div class="top"><div><h1>Férias da equipe</h1>
    <p class="mute">Marque as férias de cada pessoa com antecedência. O app avisa quando duas pessoas saem ao mesmo tempo e quando quem vai sair ainda tem turno na escala.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/escala">Escala da equipe</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>De férias hoje${plan.away.length ? `: ${plan.away.length}` : ''}</h2>${plan.away.length ? table(plan.away) : html`<p class="mute">Ninguém de férias hoje.</p>`}</div>
  <div class="card"><h2>Próximas férias</h2>${plan.next.length ? table(plan.next) : html`<p class="mute">Nenhuma férias marcada para frente.</p>`}</div>
  ${canEdit ? html`<form method="post" action="/ferias" class="card stackform"><h2>Marcar férias</h2>
    <div class="grid2"><label>Pessoa<input name="person" maxlength="60" required list="equipe-ferias"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Primeiro período; vendeu 10 dias"></label>
      <label>Primeiro dia<input type="date" name="starts_on" required min="${addDays(today, -400)}"></label>
      <label>Último dia<input type="date" name="ends_on" required></label></div>
    ${namesList('equipe-ferias', names)}
    <p class="hint">Até ${VACATION_MAX_DAYS} dias seguidos por anotação. As regras de férias (aviso, períodos e pagamento) seguem o que o contador orientar.</p>
    <button class="pri" type="submit">Marcar</button></form>` : readOnly}
  <div class="card"><h2>Dias de férias em ${year}</h2>
    ${perYear.length ? html`<ul class="plain">${perYear.map((p) => html`<li>${p.person}: ${plural(p.days, 'dia', 'dias')}</li>`)}</ul>` : html`<p class="mute">Nenhum dia de férias neste ano.</p>`}
    <p class="small"><a href="/ferias?ano=${Number(year) - 1}">${Number(year) - 1}</a> · <a href="/ferias?ano=${Number(year) + 1}">${Number(year) + 1}</a></p></div>
  ${plan.past.length ? html`<div class="card"><h2>Férias que já passaram</h2>${table(plan.past.slice(0, 50))}</div>` : ''}`;
}

// ---------- 5. Veículo da loja ----------

function vehiclePage({ rows, today, canEdit, canSetup, saved, error }) {
  return html`<div class="top"><div><h1>Veículo da loja</h1>
    <p class="mute">O carro, a moto ou a van das entregas e compras: anote abastecimentos e gastos com a quilometragem, e o app mostra o consumo (km por litro),
      o custo por quilômetro rodado e quanto o veículo gastou nos últimos 90 dias.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/entregas-clientes">Entregas para clientes</a><a class="btn sm ghost" href="/equipamentos">Equipamentos da loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!rows.length ? html`<div class="card"><p class="mute">Nenhum veículo cadastrado.${canSetup ? ' Cadastre abaixo.' : ' Quem aprova compras cadastra o veículo.'}</p></div>` : ''}
  ${rows.map(({ v, logs, stats: s }) => html`<div class="card"><h2>${v.name}${v.plate ? html` <span class="mute small">${v.plate}</span>` : ''}</h2>
    <div class="kpis"><div><b>${R(s.spent)}</b><span>gasto em ${s.days} dias</span></div>
      <div><b>${s.kml != null ? `${num(s.kml)} km/l` : '—'}</b><span>consumo médio${s.kml == null ? ' (precisa de 2 tanques cheios)' : ''}</span></div>
      <div><b>${s.perKm != null ? R(s.perKm) : '—'}</b><span>por km rodado${s.km ? ` (${s.km.toLocaleString('pt-BR')} km)` : ''}</span></div>
      <div><b>${s.lastOdo != null ? `${s.lastOdo.toLocaleString('pt-BR')} km` : '—'}</b><span>última quilometragem</span></div></div>
    ${s.consumptionDrop ? html`<p class="error" role="alert">O último tanque rendeu ${num(s.consumptionDrop)}% menos que a média. Vale olhar pneus, filtro de ar e a revisão.</p>` : ''}
    ${s.byKind.length ? html`<p class="mute small">${s.byKind.map((k) => `${k.label}: ${R(k.cents)}`).join(' · ')}${s.pricePerLiter ? ` · litro médio ${R(s.pricePerLiter)}` : ''}</p>` : ''}
    ${canEdit ? html`<form method="post" action="/veiculo/${v.id}/lancamento" class="stackform"><div class="grid2">
      <label>Tipo<select name="kind">${opts(VEHICLE_KINDS, 'abastecimento')}</select></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="250,00"></label>
      <label>Dia<input type="date" name="day" value="${today}" max="${today}" min="${addDays(today, -60)}"></label>
      <label>Quilometragem<input name="odometer" inputmode="numeric" maxlength="9" placeholder="${s.lastOdo != null ? s.lastOdo : '45.230'}"></label>
      <label>Litros (abastecimento)<input name="liters" inputmode="decimal" maxlength="7" placeholder="40,5"></label>
      <label class="check"><input type="checkbox" name="full_tank" value="1" checked> Encheu o tanque</label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Troca de óleo; posto do centro"></label></div>
      <button class="pri sm" type="submit">Anotar</button></form>` : ''}
    ${logs.length ? html`<details><summary class="small">Últimos lançamentos</summary><table class="stack"><thead><tr><th>Dia</th><th>O quê</th><th>Valor</th><th></th></tr></thead><tbody>
      ${logs.map((l) => html`<tr><td data-l="Dia">${shortDay(l.day)}</td><td data-l="O quê">${VEHICLE_KINDS[l.kind]}${l.liters ? ` · ${num(l.liters)} l${l.full_tank ? ' (cheio)' : ''}` : ''}${l.odometer != null ? ` · ${l.odometer.toLocaleString('pt-BR')} km` : ''}${l.note ? html`<br><span class="mute small">${l.note}</span>` : ''}</td>
        <td data-l="Valor">${R(l.amount_cents)}</td><td>${canEdit ? del(`/veiculo/lancamentos/${l.id}/apagar`, 'Apagar este lançamento?') : ''}</td></tr>`)}
    </tbody></table></details>` : ''}
    ${canSetup ? del(`/veiculo/${v.id}/arquivar`, `Tirar ${v.name} da lista? Os lançamentos continuam guardados.`, 'Tirar da lista') : ''}</div>`)}
  ${canSetup ? html`<form method="post" action="/veiculo" class="card stackform"><h2>Cadastrar veículo</h2>
    <div class="grid2"><label>Nome<input name="name" maxlength="60" required placeholder="Fiorino branca"></label>
      <label>Placa<input name="plate" maxlength="10" placeholder="ABC1D23"></label></div>
    <button class="pri" type="submit">Cadastrar</button></form>` : ''}
  <p class="hint">Para o consumo, anote a quilometragem e marque "Encheu o tanque" sempre que completar. O app mede do tanque cheio anterior até o seguinte.</p>`;
}

// ---------- 6. Entregas para clientes ----------

function deliveriesPage({ day, today, rows, summary, couriers, hasStore, canEdit, saved, error }) {
  const groups = Object.keys(DELIVERY_STATUS).map((k) => ({ k, label: DELIVERY_STATUS[k], list: rows.filter((d) => d.status === k) })).filter((g) => g.list.length);
  const card = (d) => {
    const c = deliveryCharge(d);
    return html`<div class="sup${d.due_on < today && (d.status === 'separando' || d.status === 'saiu') ? ' late' : ''}">
      <p><b>${d.customer}</b>${d.due_time ? ` · ${d.due_time}` : ''}${d.due_on !== day ? html` <span class="badge warn">de ${shortDay(d.due_on)}</span>` : ''}${d.phone ? html` · <span class="mute small">${d.phone}</span>` : ''}</p>
      <p class="small">${d.address}</p>
      ${d.items ? html`<p class="mute small">${d.items}</p>` : ''}
      <p class="small">${R(c.total)}${d.fee_cents ? ` (taxa ${R(d.fee_cents)})` : ''} · ${DELIVERY_PAY[d.payment]}${c.change ? html` · <b>levar troco de ${R(c.change)}</b> (para ${R(d.change_for_cents)})` : ''}${d.courier ? ` · ${d.courier}` : ''}${d.note ? ` · ${d.note}` : ''}</p>
      ${canEdit ? html`<div class="acts">
        ${d.status === 'separando' ? html`<form method="post" action="/entregas-clientes/${d.id}/situacao" class="inline tight"><input name="courier" maxlength="60" list="entregadores" placeholder="Entregador" value="${d.courier}"><button class="pri sm" type="submit">Saiu para entrega</button></form>` : ''}
        ${d.status === 'saiu' ? html`<form method="post" action="/entregas-clientes/${d.id}/situacao" class="inline tight"><button class="pri sm" type="submit">Entregue</button></form>` : ''}
        ${d.status !== 'separando' ? html`<form method="post" action="/entregas-clientes/${d.id}/situacao" class="inline tight"><input type="hidden" name="to" value="voltar"><button class="sm ghost" type="submit">Voltar um passo</button></form>` : ''}
        ${d.status === 'separando' || d.status === 'saiu' ? html`<form method="post" action="/entregas-clientes/${d.id}/situacao" class="inline tight" data-confirm="Cancelar a entrega de ${d.customer}?"><input type="hidden" name="to" value="cancelada"><button class="sm ghost" type="submit">Cancelar</button></form>` : ''}
        <a class="btn sm ghost" href="/entregas-clientes/${d.id}/imprimir">Comanda</a></div>` : ''}</div>`;
  };
  return html`<div class="top"><div><h1>Entregas para clientes · ${day === today ? 'hoje' : brDay(day)}</h1>
    <p class="mute">Os pedidos que a loja leva na casa do cliente: endereço, o que vai, quanto cobrar e o troco. Acompanhe de "separando" até "entregue" e,
      no fim do dia, veja quanto cada entregador fez de taxa e quanto dinheiro ele tem que devolver ao caixa.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/entregas-clientes?dia=${addDays(day, -1)}">Dia anterior</a><a class="btn sm ghost" href="/entregas-clientes?dia=${addDays(day, 1)}">Dia seguinte</a>
      ${day !== today ? html`<a class="btn sm ghost" href="/entregas-clientes">Hoje</a>` : ''}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${!hasStore ? pickStore : ''}
  ${hasStore && !rows.length ? html`<div class="card"><p class="mute">Nenhuma entrega para este dia.</p></div>` : ''}
  ${groups.map((g) => html`<div class="card"><h2>${g.label} (${g.list.length})</h2>${g.list.map(card)}</div>`)}
  ${summary.length ? html`<div class="card"><h2>Por entregador</h2><table class="stack"><thead><tr><th>Entregador</th><th>Entregas</th><th>Taxas</th><th>Dinheiro recebido</th></tr></thead><tbody>
    ${summary.map((s) => html`<tr><td data-l="Entregador">${s.courier}</td><td data-l="Entregas">${s.done} de ${s.count}</td><td data-l="Taxas">${R(s.fees)}</td><td data-l="Dinheiro">${R(s.cash)}</td></tr>`)}
  </tbody></table><p class="hint">Dinheiro recebido é o que foi cobrado na porta em dinheiro nas entregas feitas. Cartão e Pix não entram.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/entregas-clientes" class="card stackform"><h2>Nova entrega</h2>
    <div class="grid2"><label>Cliente<input name="customer" maxlength="80" required placeholder="Dona Maria"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30"></label>
      <label class="grow">Endereço<input name="address" maxlength="200" required placeholder="Rua 10, 123, ap 2, Setor Central"></label>
      <label class="grow">O que vai<textarea name="items" maxlength="500" rows="2" placeholder="2 kg de alcatra, 1 fardo de refrigerante"></textarea></label>
      <label>Valor do pedido<input name="order" inputmode="decimal" maxlength="12" placeholder="120,00"></label>
      <label>Taxa de entrega<input name="fee" inputmode="decimal" maxlength="10" placeholder="8,00"></label>
      <label>Pagamento<select name="payment">${opts(DELIVERY_PAY, 'dinheiro')}</select></label>
      <label>Troco para (dinheiro)<input name="change_for" inputmode="decimal" maxlength="12" placeholder="150,00"></label>
      <label>Entregador<input name="courier" maxlength="60" list="entregadores"></label>
      <label>Dia<input type="date" name="due_on" value="${day >= today ? day : today}" min="${today}" max="${addDays(today, 30)}"></label>
      <label>Hora combinada<input name="due_time" maxlength="5" placeholder="15:30"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Portão azul; tocar a campainha"></label></div>
    <button class="pri" type="submit">Anotar entrega</button></form>` : hasStore ? readOnly : ''}
  ${namesList('entregadores', couriers)}`;
}

function deliverySlip({ d, shop }) {
  const c = deliveryCharge(d);
  return html`<div class="voucher"><p class="mute small">${shop}</p><h1>${d.customer}</h1>
    ${d.phone ? html`<p>${d.phone}</p>` : ''}<p><b>${d.address}</b></p>
    <p class="small">${brDay(d.due_on)}${d.due_time ? ` às ${d.due_time}` : ''}${d.courier ? ` · ${d.courier}` : ''}</p>
    ${d.items ? html`<p>${d.items}</p>` : ''}
    <p class="voucher-value">${c.collect ? `Cobrar ${R(c.collect)}` : 'Já pago'}</p>
    <p>${DELIVERY_PAY[d.payment]}${c.change ? ` · troco de ${R(c.change)} (para ${R(d.change_for_cents)})` : ''}</p>
    ${d.note ? html`<p class="small">${d.note}</p>` : ''}</div>
  <p class="voucher-acts noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/entregas-clientes?dia=${d.due_on}">Voltar</a></p>`;
}

// ---------- 7. Orçamentos para clientes ----------

const stateBadge = (state) => html`<span class="badge${state === 'aceito' ? ' ok' : state === 'aberto' ? '' : ' warn'}">${state === 'vencido' ? 'Vencido' : CQ_STATUS[state]}</span>`;

function customerQuotesPage({ rows, filter, conv, open, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Orçamentos para clientes</h1>
    <p class="mute">Para o cliente que pede um preço antes de fechar: festa, empresa, encomenda grande. Monte o orçamento com os preços de venda, imprima ou mostre na tela,
      e anote se virou venda. O app mostra quantos orçamentos viram venda.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tabela-clientes">Tabela de preços para clientes</a><a class="btn sm ghost" href="/encomendas">Encomendas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Últimos 90 dias</h2>
    <div class="kpis"><div><b>${conv.count}</b><span>orçamentos feitos</span></div><div><b>${conv.pct != null ? `${num(conv.pct)}%` : '—'}</b><span>viraram venda (dos já decididos ou vencidos)</span></div>
      <div><b>${R(conv.wonCents)}</b><span>em orçamentos aceitos</span></div><div><b>${open.length}</b><span>em aberto agora</span></div></div></div>
  ${canEdit ? html`<form method="post" action="/orcamentos-clientes" class="card stackform"><h2>Novo orçamento</h2>
    <div class="grid2"><label>Cliente<input name="customer" maxlength="80" required placeholder="Escola Pequeno Príncipe"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30"></label>
      <label>Válido até<input type="date" name="valid_until" value="${addDays(today, 7)}" min="${today}" max="${addDays(today, 90)}"></label>
      <label class="grow">Observação para o cliente<input name="note" maxlength="300" placeholder="Entrega grátis no bairro; pagamento em até 2x"></label></div>
    <button class="pri" type="submit">Criar e incluir itens</button></form>` : readOnly}
  <div class="card"><h2>Orçamentos</h2>
    <p class="small">${[['', 'Todos'], ['aberto', 'Em aberto'], ['vencido', 'Vencidos'], ['aceito', 'Aceitos'], ['recusado', 'Recusados']].map(([k, label], i) => html`${i ? ' · ' : ''}${(filter || '') === k ? html`<b>${label}</b>` : html`<a href="/orcamentos-clientes${k ? `?situacao=${k}` : ''}">${label}</a>`}`)}</p>
    ${rows.length ? html`<table class="stack"><thead><tr><th>Nº</th><th>Cliente</th><th>Total</th><th>Situação</th></tr></thead><tbody>
      ${rows.map((q) => html`<tr><td data-l="Nº"><a href="/orcamentos-clientes/${q.id}">${q.number}</a></td><td data-l="Cliente"><a href="/orcamentos-clientes/${q.id}">${q.customer}</a><br><span class="mute small">${shortDay(q.created_at.slice(0, 10))} · ${plural(q.count, 'item', 'itens')}</span></td>
        <td data-l="Total">${R(q.total_cents)}</td><td data-l="Situação">${stateBadge(q.state)}${q.state === 'aberto' ? html`<br><span class="mute small">até ${shortDay(q.valid_until)}</span>` : ''}</td></tr>`)}
    </tbody></table>` : html`<p class="mute">Nenhum orçamento${filter ? ' nesta situação' : ''}.</p>`}</div>`;
}

function customerQuotePage({ q, items, totals: t, state, print, shop, products, today, canEdit, canDecide, saved, error }) {
  const table = html`<table class="${print ? 'sheet' : 'stack'}"><thead><tr><th>Item</th><th class="n">Quantidade</th><th class="n">Preço</th><th class="n">Total</th>${canEdit && !print ? html`<th></th>` : ''}</tr></thead><tbody>
    ${items.map((i) => html`<tr><td data-l="Item">${i.name}</td><td data-l="Quantidade" class="n">${qtyText(i.qty)} ${i.unit}</td><td data-l="Preço" class="n">${R(i.unit_cents)}</td><td data-l="Total" class="n">${R(Math.round(i.qty * i.unit_cents))}</td>
      ${canEdit && !print ? html`<td><form method="post" action="/orcamentos-clientes/${q.id}/itens/${i.id}/remover" class="inline"><button class="sm ghost" type="submit">Tirar</button></form></td>` : ''}</tr>`)}
  </tbody></table>
  <p class="n">${t.discount ? html`Subtotal ${R(t.sub)} · desconto ${R(t.discount)}${t.discountPct ? ` (${num(t.discountPct)}%)` : ''}<br>` : ''}<b>Total: ${R(t.total)}</b></p>`;
  if (print) {
    return html`<div class="folha"><h1>Orçamento nº ${q.number}</h1><p><b>${shop}</b></p>
      <p>Para: <b>${q.customer}</b>${q.phone ? ` · ${q.phone}` : ''}<br>Feito em ${brDay(q.created_at.slice(0, 10))} · válido até ${brDay(q.valid_until)}</p>
      ${table}${q.note ? html`<p>${q.note}</p>` : ''}<p class="small">Preços válidos até a data acima e sujeitos à disponibilidade do estoque.</p></div>
      <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/orcamentos-clientes/${q.id}">Voltar</a></p>`;
  }
  return html`<div class="top"><div><h1>Orçamento nº ${q.number} · ${q.customer}</h1>
    <p class="mute">${stateBadge(state)} Feito em ${brDay(q.created_at.slice(0, 10))}${q.created_by ? ` por ${q.created_by}` : ''} · válido até ${brDay(q.valid_until)}${q.phone ? ` · ${q.phone}` : ''}${q.decided_by ? ` · ${CQ_STATUS[q.status].toLowerCase()} por ${q.decided_by}` : ''}</p></div>
    <div class="acts end"><a class="btn sm" href="/orcamentos-clientes/${q.id}?imprimir=1">Imprimir</a><a class="btn sm ghost" href="/orcamentos-clientes">Voltar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card">${items.length ? table : html`<p class="mute">Nenhum item ainda.</p>`}${q.note ? html`<p class="mute">${q.note}</p>` : ''}</div>
  ${canEdit ? html`<form method="post" action="/orcamentos-clientes/${q.id}/itens" class="card stackform"><h2>Incluir item</h2>
    <div class="grid2"><label>Produto<select name="product_id"><option value="">— escolha ou escreva ao lado —</option>
        ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})${p.sale_cents ? ` · ${R(p.sale_cents)}` : ''}</option>`)}</select></label>
      <label>Ou escreva o item<input name="name" maxlength="80" placeholder="Bolo de 2 kg"></label>
      <label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required placeholder="1"></label>
      <label>Preço por unidade<input name="unit_price" inputmode="decimal" maxlength="12" placeholder="em branco: o preço de venda do produto"></label></div>
    <button class="pri" type="submit">Incluir</button></form>
  ${items.length ? html`<form method="post" action="/orcamentos-clientes/${q.id}/desconto" class="card inline"><label class="grow">Desconto (em reais ou %)<input name="discount" maxlength="12" value="${t.discount ? moneyInput(t.discount) : ''}" placeholder="10,00 ou 5%"></label>
    <button class="sm" type="submit">Salvar desconto</button></form>` : ''}` : ''}
  ${canDecide ? html`<div class="card"><h2>O cliente decidiu?</h2><div class="acts">
    ${Object.entries(CQ_STATUS).filter(([k]) => k !== q.status).map(([k, label]) => html`<form method="post" action="/orcamentos-clientes/${q.id}/situacao" class="inline tight"><input type="hidden" name="status" value="${k}"><button class="sm${k === 'aceito' ? ' pri' : ''}" type="submit">${k === 'aberto' ? 'Reabrir' : `Marcar como ${label.toLowerCase()}`}</button></form>`)}
    ${del(`/orcamentos-clientes/${q.id}/apagar`, `Apagar o orçamento nº ${q.number}?`)}</div>
    ${state === 'vencido' ? html`<p class="hint">Reabrir um orçamento vencido dá mais 7 dias de validade a partir de hoje (${brDay(addDays(today, 7))}).</p>` : ''}</div>` : ''}`;
}

// ---------- 8. Divisão das gorjetas ----------

function tipsPage({ month, current, pools, people, total, day, today, suggestion, canSplit, saved, error }) {
  return html`<div class="top"><div><h1>Divisão das gorjetas · ${monthFull(month)}</h1>
    <p class="mute">Para a caixinha e os 10% do serviço: escreva quanto juntou e quem trabalhou, e o app divide em partes iguais ou pelas horas de cada um, sem sobrar centavo.
      O total do mês de cada pessoa entra em <a href="/pagamento-equipe">Pagamento da equipe</a>.</p></div>
    <div class="acts end">${monthNav('/gorjetas', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>No mês: ${R(total)}</h2>
    ${people.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th>Recebe</th><th>Dias</th></tr></thead><tbody>
      ${people.map((p) => html`<tr><td data-l="Pessoa">${p.person}</td><td data-l="Recebe"><b>${R(p.cents)}</b></td><td data-l="Dias">${p.days}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhuma gorjeta dividida neste mês.</p>`}</div>
  ${canSplit ? html`<form method="post" action="/gorjetas" class="card stackform"><h2>Dividir gorjeta</h2>
    <div class="grid2"><label>Valor juntado<input name="amount" inputmode="decimal" maxlength="12" required placeholder="380,00"></label>
      <label>Dia<input type="date" name="day" value="${day}" max="${today}" min="${addDays(today, -60)}"></label>
      <label>Como dividir<select name="method">${opts(TIP_METHODS, suggestion ? 'horas' : 'igual')}</select></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Caixinha do balcão"></label>
      <label class="grow">Quem divide (uma pessoa por linha, com as horas depois do nome)<textarea name="people" rows="5" maxlength="2000" placeholder="Ana 8&#10;Bruno 6,5&#10;Carla 4">${suggestion}</textarea></label></div>
    ${suggestion ? html`<p class="hint">Preenchido com quem está na escala de ${brDay(day)}. Mude o que precisar.</p>`
      : html`<p class="hint">Para trazer quem trabalhou num dia pela escala, escolha o dia: <a href="/gorjetas?dia=${addDays(today, -1)}">ontem</a> · <a href="/gorjetas?dia=${today}">hoje</a>.</p>`}
    <button class="pri" type="submit">Dividir</button></form>` : ''}
  ${pools.length ? html`<div class="card"><h2>Divisões do mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Valor</th><th>Divisão</th><th></th></tr></thead><tbody>
    ${pools.map((p) => html`<tr><td data-l="Dia">${shortDay(p.day)}</td><td data-l="Valor">${R(p.amount_cents)}<br><span class="mute small">${TIP_METHODS[p.method]}${p.note ? ` · ${p.note}` : ''}</span></td>
      <td data-l="Divisão">${p.shares.map((s) => html`<div>${s.person}: ${R(s.cents)}${s.hours ? html` <span class="mute small">(${num(s.hours)} h)</span>` : ''}</div>`)}</td>
      <td>${canSplit ? del(`/gorjetas/${p.id}/apagar`, 'Apagar esta divisão?') : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 9. Uniformes e EPIs ----------

function gearPage({ rows, due, names, today, canEdit, saved, error }) {
  const people = [...new Set(rows.filter((r) => !r.g.returned_on).map((r) => r.g.person))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const stateText = (s) => (s.state === 'devolvido' ? html`<span class="badge">devolvido</span>` : s.state === 'vencido' ? html`<span class="badge warn">trocar desde ${shortDay(s.replaceOn)}</span>`
    : s.state === 'logo' ? html`<span class="badge warn">trocar em ${shortDay(s.replaceOn)}</span>` : s.replaceOn ? html`<span class="mute small">troca em ${shortDay(s.replaceOn)}</span>` : '');
  return html`<div class="top"><div><h1>Uniformes e EPIs</h1>
    <p class="mute">O que foi entregue a cada pessoa: camiseta, avental, touca, bota, luva, japona de câmara fria. Com o prazo de troca, o app avisa quando renovar,
      e a ficha de entrega sai pronta para imprimir e a pessoa assinar no papel.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/consumo-interno">Consumo interno</a><a class="btn sm ghost" href="/documentos-loja">Documentos da loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${due.length ? html`<div class="card"><h2>Para trocar (${due.length})</h2><ul class="plain">
    ${due.map(({ g, s }) => html`<li>${g.person}: ${g.qty}x ${g.item}${g.size ? ` (${g.size})` : ''} · ${stateText(s)}</li>`)}</ul></div>` : ''}
  ${canEdit ? html`<form method="post" action="/uniformes" class="card stackform"><h2>Anotar entrega</h2>
    <div class="grid2"><label>Pessoa<input name="person" maxlength="60" required list="equipe-unif"></label>
      <label>Tipo<select name="kind">${opts(GEAR_KINDS, 'uniforme')}</select></label>
      <label>Item<input name="item" maxlength="80" required list="itens-unif" placeholder="Camiseta"></label>
      <label>Tamanho ou número<input name="size" maxlength="10" placeholder="M; 40"></label>
      <label>Quantidade<input name="qty" inputmode="numeric" maxlength="2" value="1"></label>
      <label>Trocar a cada (dias)<input name="replace_days" inputmode="numeric" maxlength="4" placeholder="180"></label>
      <label>Dia da entrega<input type="date" name="given_on" value="${today}" max="${today}" min="${addDays(today, -366)}"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="CA 12345 (número do certificado do EPI)"></label></div>
    ${namesList('equipe-unif', names)}${namesList('itens-unif', GEAR_SUGGESTIONS)}
    <button class="pri" type="submit">Anotar</button></form>` : readOnly}
  ${people.length ? html`<div class="card"><h2>Fichas para imprimir</h2><p class="small">${people.map((p, i) => html`${i ? ' · ' : ''}<a href="/uniformes/ficha?pessoa=${encodeURIComponent(p)}">${p}</a>`)}</p></div>` : ''}
  ${rows.length ? html`<div class="card"><h2>Entregas</h2><table class="stack"><thead><tr><th>Pessoa</th><th>Item</th><th>Entregue</th><th></th></tr></thead><tbody>
    ${rows.map(({ g, s }) => html`<tr><td data-l="Pessoa">${g.person}</td><td data-l="Item">${g.qty}x ${g.item}${g.size ? ` (${g.size})` : ''}<br><span class="mute small">${GEAR_KINDS[g.kind]}${g.note ? ` · ${g.note}` : ''}</span></td>
      <td data-l="Entregue">${shortDay(g.given_on)}<br>${stateText(s)}</td>
      <td>${canEdit ? html`<div class="acts">${!g.returned_on ? html`<form method="post" action="/uniformes/${g.id}/devolver" class="inline tight"><button class="sm ghost" type="submit">Devolveu</button></form>` : ''}
        ${del(`/uniformes/${g.id}/apagar`, 'Apagar esta entrega?')}</div>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

function gearSheet({ person, rows, shop, today }) {
  return html`<div class="folha"><h1>Ficha de entrega de uniformes e EPIs</h1><p><b>${shop}</b></p>
    <p>Nome: <b>${person}</b></p>
    <table class="sheet"><thead><tr><th>Data</th><th>Item</th><th>Tipo</th><th class="n">Qtd.</th><th>Tamanho</th><th>Observação</th><th>Devolvido</th></tr></thead><tbody>
      ${rows.map((g) => html`<tr><td>${brDay(g.given_on)}</td><td>${g.item}</td><td>${GEAR_KINDS[g.kind]}</td><td class="n">${g.qty}</td><td>${g.size}</td><td class="small">${g.note}</td><td>${g.returned_on ? brDay(g.returned_on) : ''}</td></tr>`)}
    </tbody></table>
    <p class="small">Declaro que recebi os itens acima em bom estado, que fui orientado(a) sobre o uso e a conservação e que devolverei o que for da loja ao sair.</p>
    <p>${brDay(today)}</p><p>_______________________________________<br>Assinatura de ${person}</p></div>
  <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/uniformes">Voltar</a></p>`;
}

// ---------- 10. Pagamento da equipe ----------

function payPage({ month, current, rows, total, salaries, names, today, hasStore, saved, error }) {
  return html`<div class="top"><div><h1>Pagamento da equipe · ${monthFull(month)}</h1>
    <p class="mute">Junta num lugar só o que cada pessoa tem a receber no mês: o salário combinado, a <a href="/comissoes">comissão</a> e as <a href="/gorjetas">gorjetas</a>,
      menos os <a href="/adiantamentos">adiantamentos</a> em aberto. Ao fechar o mês da pessoa, os adiantamentos ficam descontados e o valor pode ir para Contas a pagar.
      Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end">${monthNav('/pagamento-equipe', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>A pagar no mês: ${R(total)}</h2>
    ${rows.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th>Salário</th><th>Comissão</th><th>Gorjetas</th><th>Adiantamentos</th><th>A pagar</th></tr></thead><tbody>
      ${rows.map((r) => { const c = r.closing; return html`<tr><td data-l="Pessoa"><b>${r.person}</b>${c ? html`<br><span class="badge ok">fechado</span>` : ''}</td>
        <td data-l="Salário">${R(c ? c.salary_cents : r.salary)}</td><td data-l="Comissão">${R(c ? c.commission_cents : r.commission)}</td><td data-l="Gorjetas">${R(c ? c.tips_cents : r.tips)}</td>
        <td data-l="Adiantamentos">${(c ? c.advances_cents : r.advances) ? `− ${R(c ? c.advances_cents : r.advances)}` : R(0)}</td>
        <td data-l="A pagar"><b>${R(r.net)}</b>${c && c.extra_cents ? html`<br><span class="mute small">${c.extra_cents > 0 ? '+' : '−'} ${R(Math.abs(c.extra_cents))}${c.extra_note ? ` ${c.extra_note}` : ''}</span>` : ''}</td></tr>
        <tr class="sub"><td colspan="6">${c ? html`<span class="mute small">Fechado por ${c.created_by}${c.launched ? ', lançado em Contas a pagar' : ''}.</span>
            <form method="post" action="/pagamento-equipe/${c.id}/desfazer" class="inline tight" data-confirm="Desfazer o fechamento de ${r.person}? Os adiantamentos voltam a ficar em aberto.${c.launched ? ' A conta lançada continua em Contas a pagar.' : ''}"><button class="sm ghost" type="submit">Desfazer</button></form>`
          : html`<details><summary class="small">Fechar o mês de ${r.person}</summary><form method="post" action="/pagamento-equipe/fechar" class="stackform">
            <input type="hidden" name="month" value="${month}"><input type="hidden" name="person" value="${r.person}"><div class="grid2">
            <label>Acréscimo ou desconto<input name="extra" inputmode="decimal" maxlength="13" placeholder="150,00 ou -50,00"></label>
            <label>Motivo<input name="extra_note" maxlength="120" placeholder="Hora extra; falta"></label>
            <label class="check"><input type="checkbox" name="launch" value="1"${hasStore ? '' : html` disabled`}> Lançar em Contas a pagar</label>
            <label>Vencimento<input type="date" name="due_on" value="${today}" min="${today}" max="${addDays(today, 60)}"></label></div>
            <button class="pri sm" type="submit">Fechar o mês</button></form></details>`}</td></tr>`; })}
    </tbody></table>` : html`<p class="mute">Ninguém neste mês. Salve o salário de cada pessoa abaixo, ou lance comissões, gorjetas e adiantamentos.</p>`}
    <p class="hint">É uma conta de apoio para o dia a dia: impostos, encargos, férias e 13º seguem o que o contador calcular na folha.</p></div>
  <div class="card"><h2>Salário combinado</h2>
    ${salaries.length ? html`<ul class="plain">${salaries.map((s) => html`<li>${s.person}: <b>${R(s.salary_cents)}</b></li>`)}</ul>` : ''}
    <form method="post" action="/pagamento-equipe/salarios" class="inline"><label class="grow">Pessoa<input name="person" maxlength="60" required list="equipe-pag"></label>
      <label>Salário do mês<input name="salary" inputmode="decimal" maxlength="12" placeholder="em branco: tira"></label><button class="sm" type="submit">Salvar</button></form>
    ${namesList('equipe-pag', names)}</div>`;
}

module.exports = {
  loyaltyPage, loyaltyCustomer, advancesPage, commissionsPage, vacationsPage, vehiclePage, deliveriesPage, deliverySlip,
  customerQuotesPage, customerQuotePage, tipsPage, gearPage, gearSheet, payPage,
};
