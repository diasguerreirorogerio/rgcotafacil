'use strict';

// Telas da sexta rodada: contas fixas, pagamentos do mês, validades, limite de crédito e dia de pedido do fornecedor,
// grupos de fornecedores, agenda de pedidos, cotar o que faltou, desempenho dos fornecedores e importar produtos.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput } = require('../core/money');
const { monthName } = require('../core/dates');
const { WEEKDAYS, SHORT, daysOf, describeDays } = require('../core/orderdays');
const { daysLeft } = require('../core/lots');
const { plural, fmtDate, fmtDateTime, errorBox } = require('./helpers');

const PAY_METHODS = ['Pix', 'Boleto', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência', 'Cheque'];

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const brShort = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const flashBox = (saved) => (saved ? html`<p class="flash" role="status">${saved}</p>` : '');
const pctOf = (f) => (f == null || !Number.isFinite(f) ? '–' : `${String(Math.round(f * 1000) / 10).replace('.', ',')}%`);
const monthOf = (m) => (m ? `${m.slice(5, 7)}/${m.slice(0, 4)}` : '');

// ---------- Arquivar cotação (na tela da cotação) ----------

function archiveForm(quote, canEdit) {
  if (!canEdit || (quote.status !== 'encerrada' && !quote.archived_at)) return '';
  return html`<form method="post" action="/cotacoes/${quote.id}/arquivar" class="acts">
    <button class="ghost" type="submit">${quote.archived_at ? 'Desarquivar cotação' : 'Arquivar cotação'}</button>
    <span class="hint">${quote.archived_at ? 'Esta cotação está arquivada: ela não aparece na lista de cotações.' : 'Arquivada, ela sai da lista de cotações, mas continua no histórico, nos relatórios e na busca.'}</span>
  </form>`;
}

// ---------- Contas fixas do mês ----------

function fixedPage({ bills, canEdit, canDelete, month, saved = null, error = null, values = {} }) {
  const dis = canEdit ? '' : ' disabled';
  const total = bills.filter((b) => b.active).reduce((a, b) => a + b.amount_cents, 0);
  const card = (b) => html`<div class="sup${b.active ? '' : ' mute'}" id="fixa-${b.id}">
    <div class="t"><div><b>${b.supplier_name}</b>${b.active ? '' : html` <span class="badge">Pausada</span>`}
      <div class="mute small">${b.description || 'Conta fixa'} · todo dia ${b.day} · desde ${monthOf(b.start_month)}${b.end_month ? ` até ${monthOf(b.end_month)}` : ''}
        · ${plural(b.posted, 'conta lançada', 'contas lançadas')}${b.last_month ? ` (última: ${monthOf(b.last_month)})` : ''}</div></div>
      <div class="r"><b>${R(b.amount_cents)}</b><br><span class="small">por mês</span></div></div>
    ${canEdit ? html`<details><summary>Mudar</summary>
      <form method="post" action="/contas/fixas/${b.id}" class="two tight">
        <label>Para quem<input name="supplier_name" value="${b.supplier_name}" required maxlength="80"></label>
        <label>Descrição<input name="description" value="${b.description}" maxlength="120"></label>
        <label>Valor por mês (R$)<input name="amount" inputmode="decimal" value="${centsToInput(b.amount_cents)}" required></label>
        <label>Dia do vencimento<input name="day" inputmode="numeric" pattern="[0-9]{1,2}" value="${b.day}" required></label>
        <label>Última conta (opcional)<input type="month" name="end_month" value="${b.end_month || ''}"></label>
        <button class="ghost" type="submit">Salvar</button>
      </form>
      <p class="hint">A mudança vale para as próximas contas. As que já estão em A pagar você muda lá.</p>
      <div class="acts">
        <form method="post" action="/contas/fixas/${b.id}"><input type="hidden" name="acao" value="${b.active ? 'pausar' : 'retomar'}">
          <button class="sm ghost" type="submit">${b.active ? 'Pausar' : 'Retomar'}</button></form>
        ${canDelete ? html`<form method="post" action="/contas/fixas/${b.id}/excluir" data-confirm="Apagar a conta fixa ${b.supplier_name}? As contas já lançadas continuam em A pagar.">
          <button class="sm ghost danger" type="submit">Apagar</button></form>` : ''}
      </div></details>` : ''}
  </div>`;
  return html`<div class="top"><div><h1>Contas fixas</h1>
    <p class="mute">Aluguel, luz, internet, contador: o que vence todo mês entra sozinho em A pagar, 30 dias antes do vencimento.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Voltar para A pagar</a></div></div>
  ${flashBox(saved)}
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      <h2>Contas fixas${bills.length ? html` <span class="mute">· ${R(total)} por mês</span>` : ''}</h2>
      ${bills.length ? bills.map(card) : html`<p class="mute">Nenhuma conta fixa ainda.</p>`}
      <p class="hint">Se você apagar uma conta lançada em A pagar, ela não volta. Se o dia cair em fim de semana ou feriado e o vencimento em dia útil estiver ligado, a conta passa para o próximo dia útil.</p>
    </div>
    <aside class="card">
      ${canEdit ? html`<h2>Nova conta fixa</h2>
        <form method="post" action="/contas/fixas" class="stackform">
          <label>Para quem<input name="supplier_name" required maxlength="80" value="${values.supplier_name || ''}" placeholder="Ex.: Imobiliária Centro"${dis}></label>
          <label>Descrição (opcional)<input name="description" maxlength="120" value="${values.description || ''}" placeholder="Ex.: Aluguel da loja"></label>
          <div class="two">
            <label>Valor por mês (R$)<input name="amount" inputmode="decimal" required value="${values.amount || ''}"></label>
            <label>Dia do vencimento<input name="day" inputmode="numeric" pattern="[0-9]{1,2}" required value="${values.day || ''}" placeholder="10"></label>
          </div>
          <div class="two">
            <label>Primeiro mês<input type="month" name="start_month" required value="${values.start_month || month}"></label>
            <label>Último mês (opcional)<input type="month" name="end_month" value="${values.end_month || ''}"></label>
          </div>
          <p class="hint">Dia 31 em mês mais curto vira o último dia do mês.</p>
          <button class="pri" type="submit">Criar conta fixa</button>
        </form>` : html`<p class="mute">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>`;
}

// ---------- Pagamentos do mês ----------

function paymentsPage({ month, prev, next, paid, byMethod, bySupplier, total }) {
  const table = (list) => html`<table class="tbl"><tbody>${list.map((x) => html`<tr><td>${x.name}</td><td class="r">${plural(x.count, 'conta', 'contas')}</td><td class="r"><b>${R(x.total)}</b></td></tr>`)}</tbody></table>`;
  return html`<div class="top"><div><h1>Pagamentos de ${monthName(month)}</h1>
    <p class="mute">O que foi pago no mês, pelo dia do pagamento, separado pela forma e por fornecedor.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/pagamentos?mes=${prev}" aria-label="Mês anterior">←</a>
      ${next ? html`<a class="btn sm ghost" href="/contas/pagamentos?mes=${next}" aria-label="Próximo mês">→</a>` : ''}
      <a class="btn sm ghost" href="/contas">Voltar para A pagar</a></div></div>
  <div class="kpis"><div class="card"><span class="lab">Pago no mês</span><b class="big">${R(total)}</b><span class="mute small">${plural(paid.length, 'conta', 'contas')}</span></div></div>
  ${paid.length ? html`<div class="grid2">
    <div class="card"><h2>Por forma de pagamento</h2>${table(byMethod)}
      <p class="hint">“Não informado” são as contas marcadas como pagas sem dizer a forma. Para informar, desfaça o pagamento e marque de novo.</p></div>
    <div class="card"><h2>Por fornecedor</h2>${table(bySupplier)}</div>
  </div>
  <div class="card"><h2>Contas pagas</h2><table class="tbl"><thead><tr><th>Dia</th><th>Fornecedor</th><th>Forma</th><th class="r">Valor</th></tr></thead>
    <tbody>${paid.map((p) => html`<tr><td>${brShort(p.paid_day)}</td><td>${p.supplier_name}${p.description ? html` <span class="mute small">${p.description}</span>` : ''}</td>
      <td>${p.paid_method || html`<span class="mute">não informado</span>`}</td><td class="r">${R(p.amount_cents)}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><h2>Nada pago neste mês</h2><a class="btn" href="/contas">Ir para A pagar</a></div>`}`;
}

// ---------- Validades ----------

function leftText(l, today) {
  const n = daysLeft(l.expires_on, today);
  if (n < 0) return `venceu há ${plural(-n, 'dia', 'dias')}`;
  if (n === 0) return 'vence hoje';
  if (n === 1) return 'vence amanhã';
  return `vence em ${n} dias`;
}

function lotRow(l, { today, canEdit }) {
  const late = l.expires_on < today;
  return html`<div class="sup pay${late ? ' late' : ''}" id="lote-${l.id}">
    <div class="t"><div><b>${l.name}</b> <span class="mute small">${formatQty(l.qty, l.unit)}</span>
      <div class="mute small">${l.supplier ? `de ${l.supplier} · ` : ''}${l.lot_code ? `lote ${l.lot_code} · ` : ''}${l.note ? `${l.note} · ` : ''}anotado por ${l.created_by || 'alguém da equipe'}</div></div>
      <div class="r"><b>${brDay(l.expires_on)}</b><br><span class="small${late ? ' up' : ''}">${leftText(l, today)}</span></div></div>
    ${canEdit ? html`<div class="acts">
      <form method="post" action="/validades/${l.id}/acabou"><button class="sm ghost" type="submit">Acabou (vendido ou usado)</button></form>
      <details><summary>Virar perda</summary>
        <form method="post" action="/validades/${l.id}/perda" class="inline">
          <label>Quantidade perdida (${l.unit})<input name="qty" inputmode="decimal" value="${formatQtyNumber(l.qty)}" aria-label="Quantidade perdida de ${l.name}"></label>
          <button class="sm" type="submit">Lançar em Perdas</button></form>
        <p class="hint">Entra em Perdas e quebras como vencido, com o último preço pago, e sai do estoque.</p></details>
      <details><summary>${l.lot_code ? 'Mudar o lote' : 'Anotar o lote'}</summary>
        <form method="post" action="/recall/lotes/${l.id}" class="inline"><input type="hidden" name="back" value="validades">
          <label>Lote<input name="lot_code" maxlength="40" value="${l.lot_code || ''}" aria-label="Lote de ${l.name}"></label>
          <button class="sm" type="submit">Salvar</button></form></details>
      <form method="post" action="/validades/${l.id}/apagar" data-confirm="Apagar esta validade?"><button class="sm ghost danger" type="submit">Apagar</button></form>
    </div>` : ''}
  </div>`;
}

function lotsPage({ groups, closed, today, canEdit, products, saved = null, error = null, values = {} }) {
  const opts = { today, canEdit };
  const section = (title, list, empty, open = true) => (list.length
    ? html`<details${open ? html` open` : ''}><summary><b>${title}</b> (${list.length})</summary>${list.map((l) => lotRow(l, opts))}</details>`
    : html`<p class="mute">${empty}</p>`);
  const count = groups.expired.length + groups.week.length + groups.month.length + groups.later.length;
  return html`<div class="top"><div><h1>Validades</h1>
    <p class="mute">Anote a validade ao conferir a entrega (na tela de pedidos) ou aqui. O que está vencendo aparece primeiro.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/perdas">Perdas e quebras</a><a class="btn sm ghost" href="/produtos">Produtos</a></div></div>
  ${flashBox(saved)}
  ${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Vencidos</span><b class="big${groups.expired.length ? ' up' : ''}">${groups.expired.length}</b><span class="mute small">lotes</span></div>
    <div class="card"><span class="lab">Vencem em 7 dias</span><b class="big">${groups.week.length}</b><span class="mute small">lotes</span></div>
    <div class="card"><span class="lab">Vencem em 30 dias</span><b class="big">${groups.month.length}</b><span class="mute small">lotes</span></div>
  </div>
  <div class="grid2">
    <div class="card">
      ${count ? html`${section('Vencidos', groups.expired, 'Nada vencido.')}
        ${section('Vencem nos próximos 7 dias', groups.week, 'Nada vence nos próximos 7 dias.')}
        ${section('Vencem em até 30 dias', groups.month, 'Nada vence entre 8 e 30 dias.')}
        ${groups.later.length ? section('Depois disso', groups.later, '', false) : ''}`
        : html`<div class="empty"><h2>Nenhuma validade anotada</h2><p class="mute">Ao conferir um pedido, preencha a validade dos produtos perecíveis. Ou anote aqui ao lado.</p></div>`}
      ${closed.length ? html`<details><summary>Baixas dos últimos 30 dias (${closed.length})</summary><ul class="facts">${closed.map((l) => html`<li>
        <b>${l.name}</b> ${formatQty(l.qty, l.unit)}, validade ${brDay(l.expires_on)}: ${l.closed_reason === 'perda' ? 'virou perda' : 'acabou'} · ${l.closed_by} em ${fmtDateTime(l.closed_at)}</li>`)}</ul></details>` : ''}
    </div>
    <aside class="card">
      ${canEdit ? html`<h2>Anotar validade</h2>
        ${products.length ? html`<form method="post" action="/validades" class="stackform">
          <label>Produto<select name="product_id" required><option value="">Escolha</option>${products.map((p) => html`<option value="${p.id}"${String(values.product_id) === String(p.id) ? html` selected` : ''}>${p.name} (${p.unit})</option>`)}</select></label>
          <div class="two">
            <label>Quantidade<input name="qty" inputmode="decimal" required value="${values.qty || ''}"></label>
            <label>Validade<input type="date" name="expires_on" required value="${values.expires_on || ''}"></label>
          </div>
          <label>Lote (opcional)<input name="lot_code" maxlength="40" value="${values.lot_code || ''}" placeholder="Ex.: L2231"></label>
          <label>Observação (opcional)<input name="note" maxlength="200" value="${values.note || ''}" placeholder="Ex.: prateleira de trás"></label>
          <button class="pri" type="submit">Anotar</button>
        </form>` : html`<p class="mute">Os produtos entram em <a href="/produtos">Produtos</a> quando você monta uma cotação ou importa uma planilha.</p>`}`
        : html`<p class="mute">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>`;
}

// ---------- Quadros na tela de pedidos ----------

function orderExtra({ quote, order, lots, missing, requote, canEdit, today }) {
  const open = new Map(lots.filter((l) => !l.closed_at && l.line_id).map((l) => [l.line_id, l]));
  const closedLines = new Set(lots.filter((l) => l.closed_at && l.line_id).map((l) => l.line_id));
  const lines = order.lines.filter((l) => (l.qty_received ?? l.qty) > 0 && !closedLines.has(l.id));
  const noted = lines.filter((l) => open.has(l.id)).length;
  const dis = canEdit ? '' : ' disabled';
  const lotBox = lines.length ? html`<details class="pick"><summary>Validade dos produtos${noted ? ` (${noted} de ${lines.length} anotadas)` : ''}</summary>
    <form method="post" action="/cotacoes/${quote.id}/pedidos/${order.id}/validades" class="stackform">
      ${lines.map((l) => {
        const lot = open.get(l.id);
        return html`<div class="ckrow"><span class="nm"><b>${l.name}</b> <span class="mute small">${formatQty(l.qty_received ?? l.qty, l.unit)}</span>
          ${lot ? html`<br><span class="small${lot.expires_on < today ? ' up' : ''}">${leftText(lot, today)}</span>` : ''}</span>
          <label>Validade<input type="date" name="validade[l${l.id}]" value="${lot ? lot.expires_on : ''}" aria-label="Validade de ${l.name}"${dis}></label>
          <label>Quantidade<input name="qtd[l${l.id}]" inputmode="decimal" value="${lot ? formatQtyNumber(lot.qty) : ''}" placeholder="${formatQtyNumber(l.qty_received ?? l.qty)}" aria-label="Quantidade com essa validade de ${l.name}"${dis}></label>
          <label>Lote<input name="lote[l${l.id}]" maxlength="40" value="${lot ? lot.lot_code || '' : ''}" placeholder="opcional" aria-label="Lote de ${l.name}"${dis}></label></div>`;
      })}
      ${canEdit ? html`<button class="ghost" type="submit">Salvar validades</button>` : ''}
      <p class="hint">Só dos perecíveis. Sem quantidade, vale o que chegou. Apagar a data tira a validade. Tudo aparece em <a href="/validades">Validades</a>.
        O lote (impresso na embalagem) serve para achar o produto se houver <a href="/recall">recall</a>.</p>
    </form></details>` : '';
  let missBox = '';
  if (order.status === 'conferido' && missing.length) {
    missBox = requote
      ? html`<p class="hint">O que faltou já está na cotação <a href="/cotacoes/${requote.id}">${requote.title}</a>.</p>`
      : canEdit ? html`<form method="post" action="/cotacoes/${quote.id}/pedidos/${order.id}/recotar" class="inline">
        <span class="small">${plural(missing.length, 'produto veio', 'produtos vieram')} a menos.</span>
        <label class="check small"><input type="checkbox" name="mesmo"> chamar também este fornecedor</label>
        <button class="sm" type="submit">Cotar o que faltou</button></form>` : '';
  }
  return html`${lotBox}${missBox}`;
}

function creditWarning({ supplier, open, total }) {
  return html`<p class="error" role="status">Com este pedido, o que você deve para ${supplier.name} chega a ${R(open + total)}, acima do limite de crédito de ${R(supplier.credit_limit_cents)}
    (${R(open)} em aberto em A pagar). <a href="/fornecedores/${supplier.id}#credito">Ver limite</a></p>`;
}

// ---------- Ficha do fornecedor: crédito, dia de pedido e grupos ----------

function supplierExtra({ supplier: s, open, groups, canEdit, saved = false }) {
  const dis = canEdit ? '' : ' disabled';
  const days = new Set(daysOf(s.order_days));
  const over = s.credit_limit_cents && open > s.credit_limit_cents;
  return html`<h2 id="credito">Crédito e dia de pedido</h2>
    ${saved ? html`<p class="flash" role="status">Limite e dias de pedido salvos.</p>` : ''}
    <p class="small">Em aberto em A pagar: <b class="${over ? 'up' : ''}">${R(open)}</b>${s.credit_limit_cents ? html` de ${R(s.credit_limit_cents)} de limite${over ? ' (passou do limite)' : ''}` : ''}.</p>
    <form method="post" action="/fornecedores/${s.id}/credito" class="stackform">
      <label>Limite de crédito (R$, opcional)<input name="credit_limit" inputmode="decimal" value="${centsToInput(s.credit_limit_cents)}" placeholder="sem limite"${dis}></label>
      <fieldset class="days"><legend>Dias em que você faz pedido para ele</legend>
        ${WEEKDAYS.map((w, i) => html`<label class="check"><input type="checkbox" name="order_days" value="${i}"${days.has(i) ? html` checked` : ''}${dis}> ${SHORT[i]}</label>`)}
      </fieldset>
      ${canEdit ? html`<button class="ghost" type="submit">Salvar crédito e dias</button>` : ''}
      <p class="hint">Com limite, o pedido ainda não enviado avisa quando passaria dele. Com os dias marcados, ele aparece na <a href="/agenda-pedidos">Agenda de pedidos</a>${days.size ? ` (${describeDays(s.order_days)})` : ''}.</p>
    </form>
    ${groups.length ? html`<p class="small">Grupos: ${groups.map((g, i) => html`${i ? ', ' : ''}<a href="/grupos#grupo-${g.id}">${g.name}</a>`)}</p>` : ''}`;
}

// ---------- Grupos de fornecedores ----------

function groupsPage({ groups, suppliers, canEdit, saved = null, error = null }) {
  const dis = canEdit ? '' : ' disabled';
  const picker = (chosen) => html`<div class="ckgrid">${suppliers.map((s) => html`<label class="check"><input type="checkbox" name="fornecedor" value="${s.id}"${chosen.has(s.id) ? html` checked` : ''}${dis}> ${s.name}</label>`)}</div>`;
  const card = (g) => html`<div class="card" id="grupo-${g.id}">
    <form method="post" action="/grupos/${g.id}" class="stackform">
      <label>Nome do grupo<input name="name" value="${g.name}" maxlength="60" required${dis}></label>
      <p class="mute small">${plural(g.members.length, 'fornecedor', 'fornecedores')}${g.members.some((m) => m.archived_at) ? ' (os arquivados não são chamados)' : ''}</p>
      ${picker(new Set(g.members.map((m) => m.id)))}
      ${canEdit ? html`<div class="acts"><button class="ghost" type="submit">Salvar grupo</button>
        <button class="ghost danger" type="submit" formaction="/grupos/${g.id}/excluir" formnovalidate data-confirm="Apagar o grupo ${g.name}?">Apagar</button></div>` : ''}
    </form></div>`;
  return html`<div class="top"><div><h1>Grupos de fornecedores</h1>
    <p class="mute">Junte os fornecedores que você costuma chamar juntos (hortifrúti, bebidas, limpeza). Na cotação aberta, um botão chama o grupo inteiro.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${flashBox(saved)}
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div>${groups.length ? groups.map(card) : html`<div class="card empty"><h2>Nenhum grupo ainda</h2><p class="mute">Crie o primeiro ao lado.</p></div>`}</div>
    <aside class="card">
      ${canEdit ? html`<h2>Novo grupo</h2>
        ${suppliers.length ? html`<form method="post" action="/grupos" class="stackform">
          <label>Nome<input name="name" maxlength="60" required placeholder="Ex.: Hortifrúti"></label>
          ${picker(new Set())}
          <button class="pri" type="submit">Criar grupo</button>
        </form>` : html`<p class="mute">Os fornecedores entram na lista quando você chama o primeiro numa cotação.</p>`}`
        : html`<p class="mute">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>`;
}

function quoteGroupBox({ quote, groups }) {
  if (!groups.length) return '';
  return html`<form method="post" action="/cotacoes/${quote.id}/grupo" class="addsup">
    <label class="full">Chamar um grupo inteiro<select name="group_id">${groups.map((g) => html`<option value="${g.id}">${g.name} (${g.missing ? `${g.missing} a chamar` : 'todos já chamados'})</option>`)}</select></label>
    <button class="ghost full" type="submit">Chamar o grupo</button>
  </form>`;
}

// ---------- Agenda de pedidos ----------

function agendaPage({ plan, info, canEdit, unscheduled }) {
  const supRow = (s, isToday) => {
    const x = info.get(s.id) || { last: null, usual: [], low: 0 };
    return html`<div class="sup"><div class="t"><div><a href="/fornecedores/${s.id}"><b>${s.name}</b></a>
      <div class="mute small">${x.last ? `último pedido em ${fmtDate(x.last)}` : 'nenhum pedido ainda'}${s.schedule ? ` · ${s.schedule}` : ''}</div>
      ${x.usual.length ? html`<div class="small">Costuma comprar: ${x.usual.map((p, i) => html`${i ? ', ' : ''}${p.name}${p.low ? html` <span class="badge warn">acabando</span>` : ''}`)}</div>` : ''}</div>
      ${isToday && canEdit && x.usual.length ? html`<form method="post" action="/agenda-pedidos/${s.id}/cotacao"><button class="sm${x.low ? '' : ' ghost'}" type="submit">Montar cotação</button></form>` : ''}
    </div></div>`;
  };
  const total = plan.reduce((a, d) => a + d.suppliers.length, 0);
  return html`<div class="top"><div><h1>Agenda de pedidos</h1>
    <p class="mute">Os fornecedores de cada dia da semana, pelos dias de pedido marcados na ficha de cada um.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${total ? plan.map((d, i) => html`<div class="card"><h2>${i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : WEEKDAYS[d.weekday][0].toUpperCase() + WEEKDAYS[d.weekday].slice(1)} <span class="mute">· ${brShort(d.day)}</span></h2>
      ${d.suppliers.length ? d.suppliers.map((s) => supRow(s, i === 0)) : html`<p class="mute">Nenhum fornecedor neste dia.</p>`}</div>`)
    : html`<div class="card empty"><h2>Nenhum dia de pedido marcado</h2>
      <p class="mute">Abra a ficha de um fornecedor e marque em que dias da semana você faz pedido para ele.</p><a class="btn" href="/fornecedores">Ir para os fornecedores</a></div>`}
  ${total && unscheduled ? html`<p class="hint">${plural(unscheduled, 'fornecedor não tem', 'fornecedores não têm')} dia de pedido marcado.</p>` : ''}
  <p class="hint">“Montar cotação” cria uma cotação com os produtos que você mais comprou desse fornecedor nos últimos 6 meses e já deixa ele chamado. Nada é mandado até você abrir a cotação e mandar o link.</p>`;
}

// ---------- Desempenho dos fornecedores ----------

function performancePage({ months, rows, quotes }) {
  const tabs = [3, 6, 12].map((m) => (m === months ? html`<b class="btn sm">${m} meses</b>` : html`<a class="btn sm ghost" href="/desempenho?meses=${m}">${m} meses</a>`));
  return html`<div class="top"><div><h1>Desempenho dos fornecedores</h1>
    <p class="mute">Como cada fornecedor foi nas cotações dos últimos ${months} meses (${plural(quotes, 'cotação', 'cotações')}): se responde, quanto da lista cota e quantas vezes tem o menor preço.</p></div>
    <div class="acts end">${tabs}</div></div>
  ${rows.length ? html`<div class="card"><table class="tbl"><thead><tr><th>Fornecedor</th><th class="r">Respondeu</th><th class="r">Cotou da lista</th>
      <th class="r">Menor preço</th><th class="r">Acima do menor</th><th class="r">Pedidos</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td><a href="/fornecedores/${r.supplier_id}">${r.name}</a></td>
      <td class="r">${r.responded} de ${r.invited}<br><span class="mute small">${pctOf(r.responseRate)}</span></td>
      <td class="r">${pctOf(r.coverage)}</td>
      <td class="r"><b>${r.wins}</b> de ${r.compared}<br><span class="mute small">${pctOf(r.winRate)}</span></td>
      <td class="r">${r.avgGap == null ? '–' : `+${pctOf(r.avgGap)}`}</td>
      <td class="r">${r.orders}${r.orders ? html`<br><span class="mute small">${R(r.bought)}</span>` : ''}</td></tr>`)}</tbody></table>
    <p class="hint">“Menor preço” conta só os itens em que pelo menos dois fornecedores deram preço. “Acima do menor” é quanto, em média, o preço dele ficou acima do menor nos itens em que ele não ganhou.</p></div>`
    : html`<div class="card empty"><h2>Sem cotações no período</h2><p class="mute">Os números aparecem quando houver fornecedores chamados nas cotações dos últimos ${months} meses.</p></div>`}`;
}

// ---------- Importar produtos de uma planilha ----------

const STATUS = { novo: ['Novo', ' ok'], atualiza: ['Atualiza', ' new'], igual: ['Sem mudança', ''], erro: ['Não entra', ' warn'] };

function importPage({ text = '', plan = null, header = false, skipped = 0, error = null, done = null }) {
  const count = (st) => (plan ? plan.filter((r) => r.status === st).length : 0);
  const extra = (r) => [
    r.category ? `categoria ${r.category}` : '', r.barcode ? `código ${r.barcode}` : '',
    r.stock !== undefined ? `estoque ${formatQtyNumber(r.stock)}` : '', r.min !== undefined ? `mínimo ${formatQtyNumber(r.min)}` : '',
    r.target !== undefined ? `alvo ${R(r.target)}` : '', r.sale !== undefined ? `venda ${R(r.sale)}` : '',
  ].filter(Boolean).join(' · ');
  const ready = plan && (count('novo') + count('atualiza')) > 0;
  return html`<div class="top"><div><h1>Importar produtos</h1>
    <p class="mute">Copie as colunas da sua planilha (Excel, Google Planilhas ou o sistema da loja) e cole aqui. Primeiro aparece a prévia; nada muda até você confirmar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Voltar para Produtos</a></div></div>
  ${done ? html`<p class="flash" role="status">${done.n ? `${plural(done.n, 'produto gravado', 'produtos gravados')}, ${plural(done.novos, 'novo', 'novos')}.` : 'Nenhum produto mudou.'}</p>` : ''}
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      <form method="post" action="/produtos/importar" class="stackform">
        <label>Planilha colada<textarea name="planilha" rows="${plan ? 6 : 12}" maxlength="150000" required placeholder="Produto;Unidade;Categoria;Código de barras;Estoque;Mínimo;Preço de venda&#10;Arroz 5kg;pacote;Mercearia;7891234567895;12;4;27,90">${text}</textarea></label>
        <div class="acts"><button class="${plan ? 'ghost' : 'pri'}" type="submit" name="acao" value="previa">Ver prévia</button>
          ${ready ? html`<button class="pri" type="submit" name="acao" value="gravar">Gravar ${plural(count('novo') + count('atualiza'), 'produto', 'produtos')}</button>` : ''}</div>
      </form>
      ${plan ? html`<h2>Prévia</h2>
        <p class="small">${plural(plan.length, 'linha lida', 'linhas lidas')}${header ? ' (a primeira era o cabeçalho)' : ''}${skipped ? `, ${plural(skipped, 'linha passou', 'linhas passaram')} do limite de 500 e ficou de fora` : ''}:
          <b>${count('novo')}</b> novos, <b>${count('atualiza')}</b> para atualizar, ${count('igual')} sem mudança, ${count('erro')} com problema.</p>
        <table class="tbl"><thead><tr><th>Linha</th><th>Produto</th><th>O que entra</th><th></th></tr></thead>
          <tbody>${plan.slice(0, 200).map((r) => html`<tr><td>${r.line}</td><td><b>${r.name || '–'}</b> <span class="mute small">${r.unit || ''}</span></td>
            <td class="small">${r.status === 'erro' ? html`<span class="up">${r.errors.join('; ')}</span>` : r.status === 'atualiza' ? `muda ${r.changes.join(', ')}` : extra(r)}</td>
            <td><span class="badge${STATUS[r.status][1]}">${STATUS[r.status][0]}</span></td></tr>`)}</tbody></table>
        ${plan.length > 200 ? html`<p class="hint">Mostrando as primeiras 200 linhas.</p>` : ''}` : ''}
    </div>
    <aside class="card">
      <h2>Como montar</h2>
      <ul class="facts">
        <li>Uma linha por produto. A primeira linha pode ser o cabeçalho com os nomes das colunas.</li>
        <li>Colunas que o Cota Fácil entende: <b>Produto</b>, <b>Unidade</b>, Categoria, Código de barras, Estoque, Mínimo, Preço-alvo, Preço de venda e Quantidade.</li>
        <li>Sem cabeçalho, a primeira coluna é o nome e a segunda, a unidade.</li>
        <li>Unidades: unidade, pacote, caixa, fardo, kg, litro, saco, dúzia, metro e galão (também “un”, “cx”, “lt”, “dz”).</li>
        <li>Produto que já existe (mesmo nome e unidade) é atualizado só nas colunas que vieram preenchidas. Nada é apagado.</li>
        <li>Até 500 linhas por vez.</li>
      </ul>
    </aside>
  </div>`;
}

module.exports = {
  PAY_METHODS, archiveForm, fixedPage, paymentsPage, lotsPage, orderExtra, creditWarning, supplierExtra, groupsPage, quoteGroupBox, agendaPage,
  performancePage, importPage, leftText,
};
