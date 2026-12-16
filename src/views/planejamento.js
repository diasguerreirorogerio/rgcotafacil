'use strict';

// Telas da décima rodada: encomendas de clientes, recebimento com temperatura, visitas de vendedores, metas com fornecedor,
// tempo de resposta, sazonalidade, valor do estoque, comprar antes do aumento, desconto por pagar antes e compras por pessoa.

const { html } = require('./html');
const { formatBRL: R, formatQty, centsToInput } = require('../core/money');
const { monthName } = require('../core/dates');
const { waLink } = require('../core/whatsapp');
const { CUSTOMER_STATUS_LABEL, toPay, hoursText } = require('../core/planning');
const { plural, errorBox, fmtDateTime } = require('./helpers');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const periodNav = (path, months, options = [3, 6, 12]) => html`<div class="acts end">${options.map((m) => html`<a class="btn sm${m === months ? '' : ' ghost'}" href="${path}?meses=${m}"${m === months ? html` aria-current="page"` : ''}>${m} meses</a>`)}</div>`;
const inDaysText = (n) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : `em ${n} dias`);

// ---------- 1. Encomendas de clientes ----------

const STATUS_NEXT = { aberta: ['pedida', 'chegou', 'cancelada'], pedida: ['chegou', 'cancelada'], chegou: ['entregue', 'cancelada'] };
const STATUS_BUTTON = { pedida: 'Já pedi ao fornecedor', chegou: 'Chegou na loja', entregue: 'Cliente buscou', cancelada: 'Cancelar' };

function customerOrderRow(c, { canEdit, canDeleteAll, me, multi }) {
  const rest = toPay(c);
  return html`<div class="sup${c.late ? ' late' : ''}" id="encomenda-${c.id}">
    <div class="t"><div><b>${c.customer}</b>${c.phone ? html` <span class="mute small">${c.phone}</span>` : ''}
      <div class="small">${c.name} · ${formatQty(c.qty, c.unit)}</div>
      <div class="mute small">${c.needed_by ? `para ${brDay(c.needed_by)}${c.late ? ' (já passou)' : ''} · ` : ''}anotada por ${c.created_by || 'alguém'} em ${fmtDateTime(c.created_at)}${multi && c.store_name ? ` · ${c.store_name}` : ''}</div>
      ${c.note ? html`<div class="hint">${c.note}</div>` : ''}</div>
      <div class="r"><span class="badge${c.status === 'chegou' ? ' ok' : ''}">${CUSTOMER_STATUS_LABEL[c.status]}</span>
        ${c.price_cents != null ? html`<br><span class="small">${R(c.price_cents)}${c.deposit_cents ? ` · sinal ${R(c.deposit_cents)}` : ''}</span>
          <br><span class="small${rest ? ' up' : ''}">${rest ? `falta ${R(rest)}` : 'paga'}</span>` : ''}</div></div>
    ${c.status === 'chegou' ? html`<div class="acts"><button class="sm ghost" type="button" data-copy="${c.text}">Copiar aviso ao cliente</button>
      ${c.phone ? html`<a class="btn sm ghost" href="${waLink(c.phone, c.text)}" target="_blank" rel="noopener">Avisar pelo WhatsApp</a>` : ''}</div>` : ''}
    ${canEdit ? html`<div class="acts">
      ${(STATUS_NEXT[c.status] || []).map((st) => html`<form method="post" action="/encomendas/${c.id}/situacao" class="inline"><input type="hidden" name="status" value="${st}">
        <button class="sm${st === 'cancelada' ? ' ghost' : ''}" type="submit"${st === 'cancelada' ? html` data-confirm="Cancelar a encomenda de ${c.customer}?"` : ''}>${STATUS_BUTTON[st]}</button></form>`)}
      ${c.status === 'aberta' ? (c.note_id ? html`<span class="mute small">Já está na lista de faltas.</span>`
    : html`<form method="post" action="/encomendas/${c.id}/faltas" class="inline"><button class="sm ghost" type="submit">Pôr na lista de faltas</button></form>`) : ''}
      ${canDeleteAll || c.created_by === me.name ? html`<form method="post" action="/encomendas/${c.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar a encomenda de ${c.customer}? Ela some da lista.">Apagar</button></form>` : ''}
    </div>` : ''}
  </div>`;
}

function customerOrdersPage({ open, closed, today, units, canEdit, canDeleteAll, me, storeName, saved, error }) {
  const opts = { canEdit, canDeleteAll, me, multi: me.allStores.length > 1 };
  const arrived = open.filter((c) => c.status === 'chegou').length;
  return html`<div class="top"><div><h1>Encomendas de clientes</h1>
    <p class="mute">O que um cliente pediu para a loja trazer: quem é, o produto, o sinal e para quando. Quando chegar, o aviso para o cliente fica pronto
      para copiar ou abrir no WhatsApp. Nada é enviado sozinho.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/faltas">Lista de faltas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Em aberto</span><b class="big">${open.length}</b><span class="mute small">anotadas ou pedidas</span></div>
    <div class="card"><span class="lab">Chegaram e esperam o cliente</span><b class="big${arrived ? ' ok' : ''}">${arrived}</b><span class="mute small">avise o cliente</span></div>
    <div class="card"><span class="lab">Atrasadas</span><b class="big${open.some((c) => c.late) ? ' up' : ''}">${open.filter((c) => c.late).length}</b><span class="mute small">passaram do dia combinado</span></div>
  </div>
  <div class="grid2">
    <div class="card"><h2>Em aberto</h2>
      ${open.length ? open.map((c) => customerOrderRow(c, opts)) : html`<p class="mute">Nenhuma encomenda em aberto.</p>`}
    </div>
    <aside class="card"><h2>Anotar encomenda${storeName ? ` em ${storeName}` : ''}</h2>
      ${!canEdit ? readOnly : html`<form method="post" action="/encomendas" class="stackform">
        <label>Cliente<input name="customer" maxlength="80" required placeholder="Ex.: Dona Maria"></label>
        <label>Telefone (opcional)<input name="phone" inputmode="tel" maxlength="30" placeholder="Para avisar quando chegar"></label>
        <label>Produto<input name="name" maxlength="120" required placeholder="Ex.: Bolo de aniversário 2 kg"></label>
        <div class="two tight"><label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" value="1"></label>
          <label>Unidade<select name="unit">${units.map((u) => html`<option>${u}</option>`)}</select></label></div>
        <div class="two tight"><label>Valor combinado (R$, opcional)<input name="price" inputmode="decimal" maxlength="12"></label>
          <label>Sinal pago (R$)<input name="deposit" inputmode="decimal" maxlength="12"></label></div>
        <label>Para quando (opcional)<input type="date" name="needed_by" min="${today}"></label>
        <label>Observação<input name="note" maxlength="200" placeholder="Ex.: escrever “Parabéns, Ana”"></label>
        <button class="pri" type="submit">Anotar</button>
        <p class="hint">Com “Pôr na lista de faltas”, o produto entra na próxima cotação feita pela lista de faltas.</p></form>`}
    </aside>
  </div>
  ${closed.length ? html`<details class="card"><summary>Últimas entregues ou canceladas (${closed.length})</summary>
    <table class="stack"><thead><tr><th>Cliente</th><th>Produto</th><th>Situação</th></tr></thead>
      <tbody>${closed.map((c) => html`<tr><td data-l="Cliente">${c.customer}</td><td data-l="Produto">${c.name} · ${formatQty(c.qty, c.unit)}</td>
        <td data-l="Situação">${CUSTOMER_STATUS_LABEL[c.status]}<br><span class="mute small">${fmtDateTime(c.closed_at)}</span></td></tr>`)}</tbody></table></details>` : ''}`;
}

// ---------- 2. Recebimento com temperatura ----------

const yesNoSelect = (name, label, value) => html`<label>${label}<select name="${name}">
  <option value=""${value == null ? html` selected` : ''}>Não conferido</option>
  <option value="sim"${value === 1 ? html` selected` : ''}>Sim</option>
  <option value="nao"${value === 0 ? html` selected` : ''}>Não</option></select></label>`;
const tempText = (t) => (t == null ? '—' : `${num(t)} °C`);

/** Caixa no pedido entregue: o que foi anotado no recebimento, ou o formulário. */
function receiptBox({ order, receipt, limits, canEdit }) {
  const r = receipt || {};
  const problems = r.problems ? r.problems.split('; ') : [];
  const form = canEdit ? html`<form method="post" action="/pedidos/${order.id}/recebimento" class="stackform">
    <div class="two tight"><label>Refrigerados (°C)<input name="cold_temp" inputmode="decimal" maxlength="6" value="${r.cold_temp != null ? num(r.cold_temp) : ''}" placeholder="até ${num(limits.coldMax)}"></label>
      <label>Congelados (°C)<input name="frozen_temp" inputmode="decimal" maxlength="6" value="${r.frozen_temp != null ? num(r.frozen_temp) : ''}" placeholder="até ${num(limits.frozenMax)}"></label></div>
    <div class="two tight">${yesNoSelect('vehicle', 'Veículo limpo e adequado', r.vehicle_ok ?? null)}${yesNoSelect('packaging', 'Embalagens inteiras', r.packaging_ok ?? null)}</div>
    <label>Entregador (opcional)<input name="driver" maxlength="60" value="${r.driver || ''}"></label>
    <label>Observação<input name="note" maxlength="200" value="${r.note || ''}"></label>
    <button class="ghost sm" type="submit">${receipt ? 'Salvar de novo' : 'Anotar recebimento'}</button></form>` : '';
  if (!receipt) {
    return canEdit ? html`<details class="pick"><summary>Anotar o recebimento (temperatura e condições)</summary>${form}</details>` : '';
  }
  return html`<div class="${problems.length ? 'shortage' : 'hint'}"><p class="small${problems.length ? ' up' : ''}"><b>Recebimento:</b>
    ${problems.length ? `com problema: ${problems.join('; ')}.` : 'tudo certo.'}
    Refrigerados ${tempText(r.cold_temp)}, congelados ${tempText(r.frozen_temp)}. Anotado por ${r.received_by || 'alguém'} em ${fmtDateTime(r.created_at)}.</p>
    ${canEdit ? html`<details><summary>Corrigir</summary>${form}</details>` : ''}</div>`;
}

function receiptsPage({ rows, pending, days, limits, canEditLimits, multi, saved, error }) {
  const bad = rows.filter((r) => r.problems);
  return html`<div class="top"><div><h1>Recebimento de mercadorias</h1>
    <p class="mute">A temperatura dos refrigerados e congelados e as condições de cada entrega, anotadas no pedido entregue. É o registro que a
      vigilância sanitária costuma pedir. O que passar do limite fica marcado.</p></div>
    <div class="acts end">${[30, 90, 365].map((d) => html`<a class="btn sm${d === days ? '' : ' ghost'}" href="/recebimentos?dias=${d}"${d === days ? html` aria-current="page"` : ''}>${d} dias</a>`)}
      <button class="btn sm ghost" type="button" data-print>Imprimir</button></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Recebimentos anotados</span><b class="big">${rows.length}</b><span class="mute small">em ${days} dias</span></div>
    <div class="card"><span class="lab">Com problema</span><b class="big${bad.length ? ' up' : ''}">${bad.length}</b><span class="mute small">temperatura, veículo ou embalagem</span></div>
    <div class="card"><span class="lab">Entregas sem anotação</span><b class="big">${pending.length}</b><span class="mute small">nos últimos 14 dias</span></div>
  </div>
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Entrega</th><th class="n">Refrigerados</th><th class="n">Congelados</th><th>Condições</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr${r.problems ? html` class="late"` : ''}><td data-l="Entrega"><a href="/cotacoes/${r.quote_id}/pedidos#pedido-${r.invite_id}"><b>${r.supplier || 'Fornecedor apagado'}</b></a>
      <br><span class="mute small">${fmtDateTime(r.created_at)} · ${r.received_by || ''}${multi && r.store_name ? ` · ${r.store_name}` : ''}${r.driver ? ` · entregador ${r.driver}` : ''}</span></td>
      <td class="n" data-l="Refrigerados">${tempText(r.cold_temp)}</td><td class="n" data-l="Congelados">${tempText(r.frozen_temp)}</td>
      <td data-l="Condições">${r.problems ? html`<span class="small up">${r.problems}</span>` : html`<span class="small">Tudo certo</span>`}${r.note ? html`<br><span class="mute small">${r.note}</span>` : ''}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Nenhum recebimento anotado neste período. Anote no pedido, depois de marcar como entregue.</p></div>`}
  ${pending.length ? html`<div class="card"><h2>Entregas sem anotação</h2><ul class="qlist">${pending.map((o) => html`<li class="qrow">
    <a href="/cotacoes/${o.quote_id}/pedidos#pedido-${o.invite_id}"><b>${o.supplier || 'Fornecedor apagado'}</b></a><span class="mute">entregue em ${fmtDateTime(o.delivered_at)}</span></li>`)}</ul></div>` : ''}
  <form method="post" action="/recebimentos/limites" class="card stackform"><h2>Limites de temperatura</h2>
    <div class="two tight"><label>Refrigerados até (°C)<input name="cold_max" inputmode="decimal" maxlength="6" value="${num(limits.coldMax)}"${canEditLimits ? '' : ' disabled'}></label>
      <label>Congelados até (°C)<input name="frozen_max" inputmode="decimal" maxlength="6" value="${num(limits.frozenMax)}"${canEditLimits ? '' : ' disabled'}></label></div>
    <p class="hint">Valores comuns: refrigerados até 7 °C e congelados até -12 °C. Confira o que vale na sua cidade.</p>
    ${canEditLimits ? html`<button class="ghost" type="submit">Salvar limites</button>` : html`<p class="hint">Só o dono ou quem aprova compras muda os limites.</p>`}</form>`;
}

// ---------- 3. Visitas de vendedores ----------

function visitForm({ suppliers, today, preset = null, supplierId = null, back = '' }) {
  return html`<form method="post" action="/visitas" class="stackform">
    ${supplierId ? html`<input type="hidden" name="supplier_id" value="${supplierId}">`
    : html`<label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}"${s.id === preset ? html` selected` : ''}>${s.name}</option>`)}</select></label>`}
    ${back ? html`<input type="hidden" name="volta" value="${back}">` : ''}
    <div class="two tight"><label>Dia da visita<input type="date" name="day" value="${today}" max="${today}"></label>
      <label>Volta em (opcional)<input type="date" name="next_on" min="${today}"></label></div>
    <label>Vendedor (opcional)<input name="contact" maxlength="60" placeholder="Quem veio"></label>
    <label>O que foi conversado<textarea name="note" rows="2" maxlength="300" placeholder="Ex.: oferta de leite na próxima semana, novo prazo de 28 dias"></textarea></label>
    <button class="pri" type="submit">Anotar visita</button></form>`;
}

function visitsPage({ agenda, recent, suppliers, today, me, canEdit, canDeleteAll, preset, saved, error }) {
  return html`<div class="top"><div><h1>Visitas de vendedores</h1>
    <p class="mute">Anote quando o vendedor passou, o que foi conversado e quando ele volta. A tela Hoje mostra quem vem no dia.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Próximas visitas</h2>
      ${agenda.upcoming.length ? html`<ul class="qlist">${agenda.upcoming.map((v) => html`<li class="qrow"><a href="/fornecedores/${v.supplier_id}"><b>${v.supplier}</b></a>
        <span class="mute">${brDay(v.next_on)}${v.contact ? ` · ${v.contact}` : ''}</span><span class="badge${v.inDays === 0 ? ' ok' : ''}">${inDaysText(v.inDays)}</span></li>`)}</ul>`
    : html`<p class="mute">Nenhuma visita marcada.</p>`}
      ${agenda.late.length ? html`<h3>Ficaram de voltar e não voltaram</h3><ul class="qlist">${agenda.late.map((v) => html`<li class="qrow"><a href="/fornecedores/${v.supplier_id}"><b>${v.supplier}</b></a>
        <span class="mute">era ${brDay(v.next_on)}</span><span class="badge warn">${plural(v.lateDays, 'dia', 'dias')} atrás</span></li>`)}</ul>` : ''}
      <h2>Últimas visitas</h2>
      ${recent.length ? html`<ul class="qlist">${recent.map((v) => html`<li class="qrow"><b>${v.supplier}</b>
        <span class="mute">${brDay(v.day)}${v.contact ? ` · ${v.contact}` : ''}${v.note ? ` · ${v.note}` : ''}</span>
        ${canEdit && (canDeleteAll || v.created_by === me.name) ? html`<form method="post" action="/visitas/${v.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar esta visita?">Apagar</button></form>` : ''}</li>`)}</ul>`
    : html`<p class="mute">Nenhuma visita anotada ainda.</p>`}
    </div>
    <aside class="card"><h2>Anotar visita</h2>
      ${!canEdit ? readOnly : !suppliers.length ? html`<p class="mute">Cadastre os fornecedores primeiro.</p>` : visitForm({ suppliers, today, preset })}
    </aside>
  </div>`;
}

// ---------- 4. Metas com fornecedor ----------

const TARGET_STATUS = {
  batida: ['Meta batida', ' ok'], 'no-ritmo': ['No ritmo', ' ok'], abaixo: ['Abaixo do ritmo', ' warn'], 'nao-comecou': ['Ainda não começou', ''], perdida: ['Não foi batida', ' warn'],
};

function targetRow(t, { canEdit, withSupplier = true }) {
  const g = t.progress;
  const [label, cls] = TARGET_STATUS[g.status];
  return html`<div class="sup">
    <div class="t"><div>${withSupplier ? html`<a href="/fornecedores/${t.supplier_id}"><b>${t.supplier}</b></a>` : html`<b>Meta de ${R(t.target_cents)}</b>`}
      <div class="mute small">${brDay(t.starts_on)} a ${brDay(t.ends_on)}${t.reward ? ` · prêmio: ${t.reward}` : ''}</div></div>
      <div class="r"><span class="badge${cls}">${label}</span></div></div>
    <div class="bar" role="img" aria-label="${g.pct}% da meta"><span style="width:${Math.min(100, g.pct)}%"></span></div>
    <p class="small">${R(t.done)} de ${R(t.target_cents)} (${g.pct}%).
      ${g.status === 'batida' ? '' : g.missing && g.status !== 'perdida' ? `Faltam ${R(g.missing)}${g.perWeek ? `, cerca de ${R(g.perWeek)} por semana` : ''}.` : ''}
      ${g.projected != null && g.status !== 'batida' && g.status !== 'perdida' && g.status !== 'nao-comecou' ? `No ritmo de agora, fecha o período com ${R(g.projected)}.` : ''}</p>
    ${canEdit ? html`<form method="post" action="/metas/${t.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar esta meta?">Apagar</button></form>` : ''}
  </div>`;
}

function targetsPage({ active, ended, suppliers, defaults, canEdit, preset, saved, error }) {
  return html`<div class="top"><div><h1>Metas com fornecedores</h1>
    <p class="mute">Quando um fornecedor promete bônus, desconto ou brinde se a loja comprar um valor no período, anote aqui. A conta soma os
      pedidos enviados a ele e as notas importadas que não estão ligadas a um pedido, e mostra se dá para bater.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Metas em andamento</h2>
      ${active.length ? active.map((t) => targetRow(t, { canEdit })) : html`<p class="mute">Nenhuma meta em andamento.</p>`}
      ${ended.length ? html`<h2>Metas que já acabaram</h2>${ended.map((t) => targetRow(t, { canEdit }))}` : ''}
    </div>
    <aside class="card"><h2>Anotar meta</h2>
      ${!canEdit ? readOnly : !suppliers.length ? html`<p class="mute">Cadastre os fornecedores primeiro.</p>` : html`<form method="post" action="/metas" class="stackform">
        <label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}"${s.id === preset ? html` selected` : ''}>${s.name}</option>`)}</select></label>
        <div class="two tight"><label>De<input type="date" name="starts_on" value="${defaults.starts_on}" required></label>
          <label>Até<input type="date" name="ends_on" value="${defaults.ends_on}" required></label></div>
        <label>Comprar pelo menos (R$)<input name="target" inputmode="decimal" maxlength="14" required placeholder="Ex.: 30.000,00"></label>
        <label>Prêmio (opcional)<input name="reward" maxlength="160" placeholder="Ex.: 2% de bônus em mercadoria"></label>
        <button class="pri" type="submit">Salvar meta</button></form>`}
    </aside>
  </div>`;
}

/** Na ficha do fornecedor: metas em andamento e as últimas visitas. */
function supplierPlanning({ supplier: s, visits, targets, canEdit, today }) {
  const next = visits.find((v) => v.next_on && v.next_on >= today);
  return html`<h2 id="metas">Metas de compra</h2>
    ${targets.length ? targets.map((t) => targetRow(t, { canEdit: false, withSupplier: false })) : html`<p class="mute small">Nenhuma meta em andamento com este fornecedor.</p>`}
    <p class="hint"><a href="/metas?f=${s.id}">${canEdit ? 'Anotar ou ver metas' : 'Ver metas'}</a></p>
    <h2 id="visitas">Visitas do vendedor</h2>
    ${next ? html`<p class="small">Volta em ${brDay(next.next_on)}.</p>` : ''}
    ${visits.length ? html`<ul class="qlist">${visits.map((v) => html`<li class="qrow"><b>${brDay(v.day)}</b><span class="mute">${v.contact || ''}${v.note ? `${v.contact ? ' · ' : ''}${v.note}` : ''}</span></li>`)}</ul>`
    : html`<p class="mute small">Nenhuma visita anotada.</p>`}
    ${canEdit ? html`<details class="pick"><summary>Anotar visita</summary>${visitForm({ suppliers: [], today, supplierId: s.id, back: 'ficha' })}</details>` : ''}`;
}

// ---------- 5. Tempo de resposta ----------

function responsePage({ months, stats }) {
  const timed = stats.filter((s) => s.medianHours != null);
  return html`<div class="top"><div><h1>Tempo de resposta dos fornecedores</h1>
    <p class="mute">Quanto cada fornecedor leva para responder as cotações, contando da hora em que a cotação foi criada até a resposta dele pelo link.
      Respostas anotadas pela equipe contam como respondidas, mas ficam fora do tempo. Pedidos diretos não entram.</p></div>
    ${periodNav('/tempo-resposta', months)}</div>
  ${stats.length ? html`<div class="card"><table class="stack"><thead><tr><th>Fornecedor</th><th class="n">Respondeu</th><th class="n">Tempo típico</th><th class="n">Em até 24 horas</th></tr></thead>
    <tbody>${stats.map((s) => html`<tr><td data-l="Fornecedor"><a href="/fornecedores/${s.supplier_id}"><b>${s.supplier}</b></a></td>
      <td class="n" data-l="Respondeu">${s.answered} de ${s.invited}<br><span class="mute small">${s.rate}%</span></td>
      <td class="n" data-l="Tempo típico">${hoursText(s.medianHours)}${s.own < s.answered ? html`<br><span class="mute small">${plural(s.answered - s.own, 'anotada', 'anotadas')} pela equipe</span>` : ''}</td>
      <td class="n" data-l="Em até 24 horas">${pctText(s.within24)}</td></tr>`)}</tbody></table>
    <p class="hint">Tempo típico é a mediana: metade das respostas veio mais rápido que isso.${timed.length ? '' : ' Ainda não há respostas pelo link neste período.'}</p></div>`
    : html`<div class="card"><p class="mute">Nenhuma cotação com fornecedores chamados neste período.</p></div>`}`;
}

// ---------- 6. Sazonalidade ----------

function seasonalPage({ month, current, next, rows, canEdit, error }) {
  const [y, m] = month.split('-');
  const lastLabel = monthName(`${Number(y) - 1}-${m}`);
  return html`<div class="top"><div><h1>Sazonalidade</h1>
    <p class="mute">O que a loja comprou em ${lastLabel} e quanto já comprou do mesmo produto agora. Serve para lembrar o que vende mais nesta época
      (festas, verão, volta às aulas) antes de faltar.</p></div>
    <div class="acts end">${[current, next].map((mm) => html`<a class="btn sm${mm === month ? '' : ' ghost'}" href="/sazonalidade?mes=${mm}"${mm === month ? html` aria-current="page"` : ''}>${monthName(mm)}</a>`)}</div></div>
  ${error ? errorBox(error) : ''}
  ${!rows.length ? html`<div class="card"><p class="mute">Nenhuma compra registrada em ${lastLabel}. A conta usa as cotações encerradas.</p></div>`
    : html`<form method="post" action="/sazonalidade/cotacao" class="card"><input type="hidden" name="mes" value="${month}">
    <table class="stack"><thead><tr>${canEdit ? html`<th></th>` : ''}<th>Produto</th><th class="n">${lastLabel}</th><th class="n">Já comprado agora</th>${canEdit ? html`<th class="n">Cotar</th>` : ''}</tr></thead>
      <tbody>${rows.map((r, i) => html`<tr>
        ${canEdit ? html`<td data-l="Marcar"><input type="checkbox" name="sel" value="${i}" aria-label="Cotar ${r.name}"${r.nowQty < r.lastQty ? html` checked` : ''}>
          <input type="hidden" name="n${i}" value="${r.name}"><input type="hidden" name="u${i}" value="${r.unit}"></td>` : ''}
        <td data-l="Produto"><b>${r.name}</b><br><span class="mute small">${r.unit}</span></td>
        <td class="n" data-l="${lastLabel}">${formatQty(r.lastQty, r.unit)}<br><span class="mute small">${R(r.lastSpend)} em ${plural(r.lastTimes, 'compra', 'compras')}</span></td>
        <td class="n" data-l="Agora">${r.nowQty ? formatQty(r.nowQty, r.unit) : html`<span class="mute">nada</span>`}</td>
        ${canEdit ? html`<td class="n" data-l="Cotar"><input name="q${i}" inputmode="decimal" maxlength="10" value="${num(Math.max(0, Math.round((r.lastQty - r.nowQty) * 10) / 10) || r.lastQty)}" aria-label="Quantidade de ${r.name}"></td>` : ''}</tr>`)}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Criar cotação com os marcados</button>
      <p class="hint">A cotação sai com os produtos marcados e as quantidades da última coluna. Nenhum fornecedor é chamado: você confere e chama.</p>` : ''}
  </form>`}`;
}

// ---------- 7. Valor do estoque ----------

function stockValuePage({ report, today }) {
  const { total, count, categories, noPrice, idle } = report;
  const idleTotal = idle.reduce((a, p) => a + p.value, 0);
  return html`<div class="top"><div><h1>Valor do estoque</h1>
    <p class="mute">Quanto vale o que está na prateleira hoje, pela última contagem de estoque de cada produto e o último preço pago. Mostra também
      o dinheiro parado em produtos que não são comprados há mais de 60 dias.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/valor-estoque.csv">Baixar planilha</a><button class="btn sm ghost" type="button" data-print>Imprimir</button></div></div>
  <div class="kpis">
    <div class="card"><span class="lab">Valor do estoque</span><b class="big">${R(total)}</b><span class="mute small">${plural(count, 'produto', 'produtos')} com preço · ${brDay(today)}</span></div>
    <div class="card"><span class="lab">Parado há mais de 60 dias</span><b class="big${idleTotal ? ' up' : ''}">${R(idleTotal)}</b><span class="mute small">${plural(idle.length, 'produto', 'produtos')}</span></div>
    <div class="card"><span class="lab">Sem preço de compra</span><b class="big">${noPrice.length}</b><span class="mute small">com estoque, sem compra registrada</span></div>
  </div>
  ${!categories.length && !noPrice.length ? html`<div class="card"><p class="mute">Nenhum produto com estoque anotado. Faça uma <a href="/estoque/contagem">contagem de estoque</a> primeiro.</p></div>` : ''}
  ${categories.length ? html`<div class="card"><h2>Por categoria</h2><table class="stack"><thead><tr><th>Categoria</th><th class="n">Produtos</th><th class="n">Valor</th><th class="n">Parte</th></tr></thead>
    <tbody>${categories.map((c) => html`<tr><td data-l="Categoria"><b>${c.name}</b></td><td class="n" data-l="Produtos">${c.items.length}</td>
      <td class="n" data-l="Valor">${R(c.total)}</td><td class="n" data-l="Parte">${total ? pctText(Math.round((c.total / total) * 1000) / 10) : '—'}</td></tr>`)}</tbody></table></div>` : ''}
  ${idle.length ? html`<div class="card"><h2>Dinheiro parado</h2><table class="stack"><thead><tr><th>Produto</th><th class="n">Estoque</th><th class="n">Última compra</th><th class="n">Valor</th></tr></thead>
    <tbody>${idle.slice(0, 40).map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">${p.category || 'Sem categoria'}</span></td>
      <td class="n" data-l="Estoque">${formatQty(p.stock_qty, p.unit)}</td><td class="n" data-l="Última compra">${brDay(p.last_day)}<br><span class="mute small">há ${p.idle} dias</span></td>
      <td class="n" data-l="Valor"><b>${R(p.value)}</b></td></tr>`)}</tbody></table></div>` : ''}
  ${categories.length ? html`<details class="card"><summary>Todos os produtos</summary>${categories.map((c) => html`<h3>${c.name}</h3>
    <ul class="qlist">${c.items.map((p) => html`<li class="qrow"><b>${p.name}</b><span class="mute">${formatQty(p.stock_qty, p.unit)} a ${R(p.price_cents)}</span><span>${R(p.value)}</span></li>`)}</ul>`)}</details>` : ''}
  ${noPrice.length ? html`<details class="card"><summary>Com estoque e sem preço de compra (${noPrice.length})</summary>
    <ul class="qlist">${noPrice.map((p) => html`<li class="qrow"><b>${p.name}</b><span class="mute">${formatQty(p.stock_qty, p.unit)}</span></li>`)}</ul></details>` : ''}`;
}

// ---------- 8. Comprar antes do aumento ----------

function aheadPage({ products, product, input, base, plan, error, today, canQuote }) {
  return html`<div class="top"><div><h1>Comprar antes do aumento</h1>
    <p class="mute">O fornecedor avisou que o preço vai subir? Informe quanto e quando, e a conta mostra quanto vale comprar agora para alguns dias
      de consumo depois do aumento, já descontando o custo do dinheiro parado (pela taxa da conta, quando houver).</p></div></div>
  ${error ? errorBox(error) : ''}
  ${!products.length ? html`<div class="card"><p class="mute">Ainda não há compras registradas. A conta usa as cotações encerradas.</p></div>`
    : html`<form method="get" action="/antes-do-aumento" class="card stackform">
    <label>Produto<select name="produto" required><option value="">Escolha</option>${products.map((p) => html`<option value="${p.id}"${product && p.id === product.id ? html` selected` : ''}>${p.name} (${p.unit})</option>`)}</select></label>
    ${product ? html`<div class="two tight"><label>Aumento (%)<input name="pct" inputmode="decimal" maxlength="6" value="${input.pct}" placeholder="Ex.: 8"></label>
      <label>A partir de<input type="date" name="data" value="${input.data}" min="${today}"></label></div>
    <div class="two tight"><label>Preço de hoje (R$)<input name="preco" inputmode="decimal" maxlength="12" value="${input.preco}" placeholder="${base.lastPrice ? centsToInput(base.lastPrice) : ''}"></label>
      <label>Consumo por semana<input name="consumo" inputmode="decimal" maxlength="10" value="${input.consumo}" placeholder="${base.perWeek ? num(base.perWeek) : ''}"></label></div>
    <label>Estoque de hoje<input name="estoque" inputmode="decimal" maxlength="10" value="${input.estoque}" placeholder="${base.stock != null ? num(base.stock) : '0'}"></label>
    <p class="hint">Em branco, usamos ${base.lastPrice ? `o último preço pago (${R(base.lastPrice)})` : 'o preço que você informar'},
      ${base.perWeek ? `o consumo das compras recentes (${num(base.perWeek)} por semana)` : 'o consumo que você informar'} e o estoque da última contagem.</p>` : ''}
    <button class="${product ? 'pri' : 'ghost'}" type="submit">${product ? 'Calcular' : 'Escolher'}</button></form>`}
  ${plan ? html`<div class="card"><h2>${product.name}: aumento de ${num(plan.pct)}% em ${brDay(plan.day)}</h2>
    <p class="small">Faltam ${plural(plan.daysUntil, 'dia', 'dias')}. Preço de hoje ${R(plan.price)}, consumo de ${num(plan.perWeek)} ${product.unit} por semana, estoque ${num(plan.stock)}.
      ${plan.rateBp != null ? `Custo do dinheiro: ${num(plan.rateBp / 100)}% ao mês.` : 'Sem taxa do dinheiro na conta, o custo do dinheiro parado fica de fora.'}</p>
    <table class="stack"><thead><tr><th>Cobrir depois do aumento</th><th class="n">Comprar agora</th><th class="n">Gasto agora</th><th class="n">Economia</th><th class="n">Ganho líquido</th></tr></thead>
      <tbody>${plan.rows.map((r) => html`<tr${plan.best && plan.best.cover === r.cover ? html` class="best"` : ''}><td data-l="Cobrir">${r.cover} dias</td>
        <td class="n" data-l="Comprar">${r.qty ? formatQty(r.qty, product.unit) : 'nada'}</td><td class="n" data-l="Gasto">${R(r.money)}</td>
        <td class="n" data-l="Economia">${R(r.saving)}${r.cost ? html`<br><span class="mute small">dinheiro parado ${R(r.cost)}</span>` : ''}</td>
        <td class="n" data-l="Ganho"><b class="${r.net > 0 ? 'ok' : 'up'}">${R(r.net)}</b></td></tr>`)}</tbody></table>
    ${plan.best ? html`<p class="small">O melhor ganho é cobrir ${plan.best.cover} dias: comprar ${formatQty(plan.best.qty, product.unit)} agora, ganhando cerca de ${R(plan.best.net)}.
      Confira se cabe no estoque e se a validade aguenta.</p>
      ${canQuote ? html`<form method="post" action="/antes-do-aumento/cotacao" class="acts"><input type="hidden" name="product_id" value="${product.id}">
        <input type="hidden" name="qty" value="${plan.best.qty}"><button class="pri" type="submit">Criar cotação com ${formatQty(plan.best.qty, product.unit)}</button></form>
        <p class="hint">Nenhum fornecedor é chamado: você confere a cotação e chama quem quiser.</p>` : ''}`
    : html`<p class="small">Pelos números, não compensa comprar antes: a economia não cobre o dinheiro parado, ou o estoque já cobre o aumento.</p>`}
  </div>` : ''}`;
}

// ---------- 9. Desconto por pagar antes ----------

function earlyLine(early) {
  if (!early) return '';
  const parts = [`${pctText(early.pct)} de desconto`];
  if (early.days > 0 && early.monthly != null) parts.push(`pagando ${plural(early.days, 'dia', 'dias')} antes, rende ${pctText(early.monthly)} ao mês`);
  return `${parts.join(', ')}.${early.worth === true ? ' Vale a pena.' : early.worth === false ? ' Rende menos que a taxa da conta.' : ''}`;
}

/** Em cada conta da tela de contas a pagar: desconto por pagar antes, ou o botão para anotar. */
function payDiscountBox(p, { canEdit, today, methods, early }) {
  if (p.paid_at) {
    return p.early_used_cents ? html`<p class="hint">Paga com desconto de ${R(p.early_used_cents)} por pagar antes.</p>` : '';
  }
  if (!(p.amount_cents > 0)) return '';
  const parts = [];
  if (p.early_used_cents > 0) {
    parts.push(html`<div class="hint">O pagamento com desconto de ${R(p.early_used_cents)} foi desfeito.
      ${canEdit ? html`<form method="post" action="/contas/${p.id}/desconto/voltar" class="inline"><button class="sm ghost" type="submit">Voltar ao valor cheio (${R(p.amount_cents + p.early_used_cents)})</button></form>` : ''}</div>`);
  }
  if (p.early_discount_cents > 0) {
    const valid = p.early_until >= today;
    parts.push(html`<div class="${valid ? 'hint' : 'shortage'}"><p class="small${valid ? '' : ' up'}"><b>Desconto de ${R(p.early_discount_cents)}</b> pagando até ${brDay(p.early_until)}
      (fica ${R(p.amount_cents - p.early_discount_cents)}). ${valid ? earlyLine(early) : 'O prazo do desconto já passou.'}</p>
      ${canEdit && valid ? html`<form method="post" action="/contas/${p.id}/pagar-com-desconto" class="acts">
        <select name="method" aria-label="Forma do pagamento"><option value="">Forma: não informar</option>${methods.map((m) => html`<option>${m}</option>`)}</select>
        <button class="sm" type="submit" data-confirm="Marcar como paga hoje por ${R(p.amount_cents - p.early_discount_cents)}?">Paga hoje com desconto</button></form>` : ''}
      ${canEdit ? html`<form method="post" action="/contas/${p.id}/desconto" class="inline"><input type="hidden" name="discount" value=""><button class="sm ghost" type="submit">Tirar desconto</button></form>` : ''}</div>`);
  } else if (canEdit && p.due_on >= today) {
    parts.push(html`<details><summary>Desconto por pagar antes</summary><form method="post" action="/contas/${p.id}/desconto" class="two tight">
      <label>Desconto (R$)<input name="discount" inputmode="decimal" maxlength="12" required></label>
      <label>Pagando até<input type="date" name="until" min="${today}" max="${p.due_on}" value="${today}"></label>
      <button class="ghost" type="submit">Anotar desconto</button></form></details>`);
  }
  return parts;
}

function earlyPage({ valid, expired, candidates, rateBp, today, canEdit, methods, saved, error }) {
  const totalDisc = valid.reduce((a, p) => a + p.early_discount_cents, 0);
  return html`<div class="top"><div><h1>Desconto por pagar antes</h1>
    <p class="mute">Contas em que o fornecedor dá desconto para pagar antes do vencimento. A conta mostra quanto o desconto rende ao mês, para comparar
      com ${rateBp != null ? `a taxa da conta (${num(rateBp / 100)}% ao mês)` : 'o que o dinheiro renderia (informe a taxa da conta na comparação de uma cotação)'}.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Descontos disponíveis</span><b class="big">${R(totalDisc)}</b><span class="mute small">em ${plural(valid.length, 'conta', 'contas')}</span></div>
    <div class="card"><span class="lab">Acabam até depois de amanhã</span><b class="big">${valid.filter((p) => p.early_until <= addDay(today, 2)).length}</b><span class="mute small">pague logo para não perder</span></div>
  </div>
  <div class="card"><h2>Com desconto</h2>
    ${valid.length ? valid.map((p) => html`<div class="sup" id="conta-${p.id}"><div class="t"><div><b>${p.supplier_name || 'Sem fornecedor'}</b>
        <div class="mute small">${p.description || ''} · vence ${brDay(p.due_on)}</div></div>
        <div class="r"><b>${R(p.amount_cents - p.early_discount_cents)}</b><br><span class="mute small">de ${R(p.amount_cents)}, até ${brDay(p.early_until)}</span></div></div>
      <p class="small${p.early && p.early.worth === false ? ' up' : ''}">${earlyLine(p.early)}</p>
      ${canEdit ? html`<form method="post" action="/contas/${p.id}/pagar-com-desconto" class="acts"><input type="hidden" name="volta" value="antecipar">
        <select name="method" aria-label="Forma do pagamento"><option value="">Forma: não informar</option>${methods.map((m) => html`<option>${m}</option>`)}</select>
        <button class="sm" type="submit" data-confirm="Marcar como paga hoje por ${R(p.amount_cents - p.early_discount_cents)}?">Paga hoje com desconto</button></form>` : ''}</div>`)
    : html`<p class="mute">Nenhuma conta com desconto anotado.</p>`}
    ${expired.length ? html`<h3>Prazo do desconto já passou</h3><ul class="qlist">${expired.map((p) => html`<li class="qrow"><b>${p.supplier_name || 'Sem fornecedor'}</b>
      <span class="mute">${R(p.early_discount_cents)} até ${brDay(p.early_until)}</span><a class="small" href="/contas#conta-${p.id}">ver conta</a></li>`)}</ul>` : ''}
  </div>
  ${canEdit && candidates.length ? html`<div class="card"><h2>Anotar desconto oferecido</h2>
    ${candidates.map((p) => html`<form method="post" action="/contas/${p.id}/desconto" class="two tight"><input type="hidden" name="volta" value="antecipar">
      <p class="small"><b>${p.supplier_name || 'Sem fornecedor'}</b> · ${R(p.amount_cents)} · vence ${brDay(p.due_on)}</p>
      <label>Desconto (R$)<input name="discount" inputmode="decimal" maxlength="12" required aria-label="Desconto na conta de ${p.supplier_name}"></label>
      <label>Pagando até<input type="date" name="until" min="${today}" max="${p.due_on}" value="${today}"></label>
      <button class="ghost sm" type="submit">Anotar</button></form>`)}</div>` : ''}`;
}

const addDay = (day, n) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// ---------- 10. Compras por pessoa da equipe ----------

function teamPage({ months, rows }) {
  return html`<div class="top"><div><h1>Compras por pessoa</h1>
    <p class="mute">Quem da equipe criou cotações, mandou pedidos e aprovou compras, com quanto somou, quantos pedidos foram sem cotação (diretos),
      com só uma proposta ou com item acima do menor preço. Serve para conversar com a equipe, não para punir.</p></div>
    ${periodNav('/compras-equipe', months)}</div>
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Pessoa</th><th class="n">Cotações</th><th class="n">Pedidos</th><th class="n">Total</th><th class="n">Média</th><th>Atenção</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td data-l="Pessoa"><b>${r.name}</b>${r.approved ? html`<br><span class="mute small">aprovou ${plural(r.approved, 'pedido', 'pedidos')}</span>` : ''}</td>
      <td class="n" data-l="Cotações">${r.quotes}</td><td class="n" data-l="Pedidos">${r.orders}</td>
      <td class="n" data-l="Total">${R(r.total)}</td><td class="n" data-l="Média">${r.orders ? R(r.avg) : '—'}</td>
      <td data-l="Atenção"><span class="small">${[
    r.direct ? `${plural(r.direct, 'pedido direto', 'pedidos diretos')}` : '',
    r.single ? `${plural(r.single, 'com uma proposta só', 'com uma proposta só')}` : '',
    r.above ? `${plural(r.above, 'acima do menor preço', 'acima do menor preço')}` : '',
  ].filter(Boolean).join(' · ') || '—'}</span></td></tr>`)}</tbody></table>
    <p class="hint">Valores dos pedidos enviados no período, com frete. O nome é o de quem marcou o pedido como enviado.</p></div>`
    : html`<div class="card"><p class="mute">Nenhum pedido ou cotação neste período.</p></div>`}`;
}

module.exports = {
  customerOrdersPage, receiptBox, receiptsPage, visitsPage, targetsPage, supplierPlanning, responsePage, seasonalPage, stockValuePage, aheadPage,
  payDiscountBox, earlyPage, teamPage, shortDay,
};
