'use strict';

// Telas de reposição, aprovações, contas a pagar, portal do fornecedor, resumo semanal,
// verificação em duas etapas e a página sem internet do app.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput, lineTotal } = require('../core/money');
const { plural, fmtDate, fmtDateTime, errorBox, searchBar } = require('./helpers');
const { ORDER_STATUS } = require('../orders');
const { PAY_METHODS } = require('./operacao');
const { fmtQty } = require('../core/consumption');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthLabel = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;

// ---------- Reposição ----------

function restockPage({ suggestions, canEdit, storeName = null, error = null, cover = null, coverDays = [] }) {
  const why = (s) => (s.reason === 'estoque'
    ? `Estoque ${formatQty(s.product.stock_qty, s.product.unit)}, mínimo ${formatQty(s.product.min_qty, s.product.unit)}.`
    : `Comprado a cada ${plural(s.everyDays, 'dia', 'dias')}, mais ou menos. Última compra em ${brDay(s.lastDay)}${s.dueInDays < 0 ? `, ${plural(-s.dueInDays, 'dia', 'dias')} de atraso` : s.dueInDays === 0 ? ', hoje é o dia' : `, faltam ${plural(s.dueInDays, 'dia', 'dias')}`}.`);
  const rows = suggestions.map((s) => html`<div class="ckrow restock">
    <label class="check nm"><input type="checkbox" name="sel" value="${s.product.id}" checked${canEdit ? '' : ' disabled'}> <b>${s.product.name}</b></label>
    <span class="mute small">${why(s)}${s.avg ? ` Consumo de uns ${fmtQty(s.avg.perWeek)} ${s.product.unit} por semana.` : ''}${s.covered ? ` A quantidade cobre ${s.covered} dias${s.product.stock_qty != null ? ', já tirando o estoque' : ''}.` : ''}</span>
    <label>Quantidade (${s.product.unit})<input name="qty[p${s.product.id}]" inputmode="decimal" value="${formatQtyNumber(s.qty)}"${canEdit ? '' : ' disabled'} aria-label="Quantidade de ${s.product.name}"></label>
  </div>`);
  return html`<div class="top"><div><h1>Reposição</h1>
    <p class="mute">O que está acabando, pelo estoque mínimo que você marcou em Produtos ou pelo ritmo das suas compras.</p></div></div>
  ${error ? errorBox(error) : ''}
  ${suggestions.length && coverDays.length ? html`<form method="get" action="/reposicao" class="inline card">
    <label class="grow">Quanto comprar<select name="dias">
      <option value="">A quantidade de costume</option>
      ${coverDays.map((d) => html`<option value="${d}"${cover === d ? html` selected` : ''}>O suficiente para ${d} dias</option>`)}</select></label>
    <button class="ghost" type="submit">Recalcular</button>
    <p class="hint full">Pelo consumo médio das compras dos últimos 4 meses. Produto com menos de 2 compras fica com a quantidade de costume.</p>
  </form>` : ''}
  <div class="card">
    ${suggestions.length ? html`<form method="post" action="/reposicao" class="stackform">
      ${rows}
      ${canEdit ? html`<label>Nome da cotação<input name="title" maxlength="100" placeholder="Reposição"></label>
        <button class="pri" type="submit">Criar cotação com os marcados${storeName ? ` na loja ${storeName}` : ''}</button>
        <p class="hint">A cotação nova fica pronta na lista. Nada é mandado aos fornecedores até você chamar.</p>` : ''}
    </form>` : html`<div class="empty"><h2>Nada acabando agora</h2>
      <p class="mute">A sugestão aparece quando um produto chega no estoque mínimo, ou quando já passou o intervalo de costume entre as compras (a partir de 3 compras do mesmo produto).</p>
      <a class="btn" href="/produtos">Marcar estoque mínimo em Produtos</a></div>`}
  </div>`;
}

// ---------- Aprovações ----------

function approvalsPage({ quotes }) {
  return html`<div class="top"><div><h1>Compras para aprovar</h1>
    <p class="mute">Cotações em que alguém da equipe pediu aprovação e ainda há pedido por enviar.</p></div></div>
  <div class="card">${quotes.length ? html`<ul class="qlist">${quotes.map((q) => html`<li class="qrow">
      <a href="/cotacoes/${q.id}/pedidos"><b>${q.title}</b></a>
      <span class="mute">${q.approval_requested_by || 'Alguém da equipe'} pediu em ${fmtDateTime(q.approval_requested_at)}${q.storeName ? ` · ${q.storeName}` : ''}</span>
      <span class="badge warn">${q.pending ? `${plural(q.pending, 'pedido', 'pedidos')}, ${R(q.total)}` : 'ver pedidos'}</span>
    </li>`)}</ul>` : html`<div class="empty"><h2>Nada esperando aprovação</h2><a class="btn" href="/cotacoes">Ir para as cotações</a></div>`}</div>`;
}

// ---------- Contas a pagar ----------

function payRow(p, { canEdit, canDelete, today, rowExtra = null, pick = false }) {
  const late = !p.paid_at && p.due_on < today;
  return html`<div class="sup pay${late ? ' late' : ''}" id="conta-${p.id}">
    <div class="t"><div>${canEdit && !p.paid_at && pick ? html`<label class="check"><input type="checkbox" name="conta" value="${p.id}" form="pagar-varias" data-cents="${p.amount_cents}" aria-label="Escolher a conta de ${p.supplier_name || 'sem fornecedor'}, ${R(p.amount_cents)}"> <b>${p.supplier_name || 'Sem fornecedor'}</b></label>` : html`<b>${p.supplier_name || 'Sem fornecedor'}</b>`}
      <div class="mute small">${p.description || ''}${p.installments > 1 ? ` · parcela ${p.installment} de ${p.installments}` : ''}${p.quote_id ? html` · <a href="/cotacoes/${p.quote_id}/pedidos#pedido-${p.invite_id}">ver pedido</a>` : ''}</div></div>
      <div class="r"><b>${R(p.amount_cents)}</b><br><span class="small${late ? ' up' : ''}">${p.paid_at ? `pago em ${p.paid_on ? brDay(p.paid_on) : fmtDate(p.paid_at)}${p.paid_method ? ` (${p.paid_method.toLowerCase()})` : ''}` : `vence ${brDay(p.due_on)}`}</span></div></div>
    ${p.note ? html`<p class="hint">${p.note}</p>` : ''}
    ${p.fixed_id ? html`<p class="hint">Conta fixa do mês. <a href="/contas/fixas">Ver contas fixas</a></p>` : ''}
    ${rowExtra ? rowExtra(p) : ''}
    ${canEdit ? html`<div class="acts">
      ${p.paid_at ? html`<form method="post" action="/contas/${p.id}/desfazer"><button class="sm ghost" type="submit">Desfazer pagamento</button></form>`
        : html`<form method="post" action="/contas/${p.id}/pagar"><button class="sm" type="submit">Marcar como paga hoje</button></form>
          <details><summary>Paga em outro dia ou com a forma</summary>
            <form method="post" action="/contas/${p.id}/pagar" class="two tight">
              <label>Dia do pagamento<input type="date" name="paid_on" value="${today}" max="${today}"></label>
              <label>Forma<select name="method"><option value="">Não informar</option>${PAY_METHODS.map((m) => html`<option>${m}</option>`)}</select></label>
              <button class="ghost" type="submit">Marcar como paga</button>
            </form></details>`}
      <details><summary>Mudar</summary>
        <form method="post" action="/contas/${p.id}" class="two tight">
          <label>Vencimento<input type="date" name="due_on" value="${p.due_on}" required></label>
          <label>Valor (R$)<input name="amount" inputmode="decimal" value="${centsToInput(p.amount_cents)}" required></label>
          <label class="full">Observação<input name="note" maxlength="200" value="${p.note || ''}"></label>
          <button class="ghost" type="submit">Salvar</button>
        </form>
        ${canDelete ? html`<form method="post" action="/contas/${p.id}/excluir" data-confirm="Apagar esta conta?"><button class="sm ghost danger" type="submit">Apagar</button></form>` : ''}
      </details></div>` : ''}
  </div>`;
}

function calendar(month, items, today) {
  const first = new Date(`${month}-01T12:00:00Z`);
  const start = first.getUTCDay(); // domingo = 0
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const byDay = new Map();
  for (const p of items) {
    if (!p.due_on.startsWith(month)) continue;
    const d = Number(p.due_on.slice(8, 10));
    if (!byDay.has(d)) byDay.set(d, { open: 0, paid: 0, late: false });
    const x = byDay.get(d);
    if (p.paid_at) x.paid += p.amount_cents; else { x.open += p.amount_cents; if (p.due_on < today) x.late = true; }
  }
  const cells = [];
  for (let i = 0; i < start; i++) cells.push(html`<div class="day empty" aria-hidden="true"></div>`);
  for (let d = 1; d <= days; d++) {
    const x = byDay.get(d);
    const day = `${month}-${String(d).padStart(2, '0')}`;
    cells.push(html`<div class="day${day === today ? ' today' : ''}${x && x.late ? ' late' : ''}${x && x.open ? ' due' : ''}">
      <span class="n">${d}</span>${x && x.open ? html`<b>${R(x.open)}</b>` : ''}${x && x.paid && !x.open ? html`<small>pago</small>` : ''}</div>`);
  }
  return html`<div class="cal" role="table" aria-label="Vencimentos de ${monthLabel(month)}">
    ${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map((w) => html`<div class="wd" aria-hidden="true">${w}</div>`)}${cells}</div>`;
}

function payablesPage({ month, prev, next, today, items, monthItems, overdue, week, later, paid, canEdit, canDelete, order = null, error = null, saved = null, values = {}, extraBox = '', rowExtra = null, q = '' }) {
  const sum = (list) => list.reduce((a, p) => a + p.amount_cents, 0);
  const opts = { canEdit, canDelete, today, rowExtra };
  // Escolher várias só vale na lista principal, para a mesma conta não aparecer duas vezes marcada.
  const many = canEdit && overdue.length + week.length + later.length > 1;
  const section = (title, list, empty) => html`<h2>${title}${list.length ? html` <span class="mute">· ${R(sum(list))}</span>` : ''}</h2>
    ${list.length ? list.map((p) => payRow(p, { ...opts, pick: many })) : html`<p class="mute">${empty}</p>`}`;
  return html`<div class="top"><div><h1>Contas a pagar</h1>
    <p class="mute">As parcelas entram aqui quando um pedido é marcado como enviado, pela condição de pagamento que o fornecedor informou.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/fixas">Contas fixas</a><a class="btn sm ghost" href="/contas/pagamentos">Pagamentos do mês</a>
      <a class="btn sm ghost" href="/contas/fornecedores">Saldo por fornecedor</a><a class="btn sm ghost" href="/contas.csv">Baixar em planilha (CSV)</a>
      <a class="btn sm ghost" href="/contas/extrato">Conferir extrato do banco</a><a class="btn sm ghost" href="/creditos">Créditos</a>
      <a class="btn sm ghost" href="/contas/antecipar">Desconto por pagar antes</a><a class="btn sm ghost" href="/contas/juros">Juros e multas</a><a class="btn sm ghost" href="/ponto-equilibrio">Ponto de equilíbrio</a>
      <a class="btn sm ghost" href="/fiado">Fiado</a><a class="btn sm ghost" href="/cheques">Cheques</a>
      <a class="btn sm ghost" href="/fluxo-caixa">Fluxo de caixa</a><a class="btn sm ghost" href="/vendas">Vendas do dia</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  ${error ? errorBox(error) : ''}
  ${order ? html`<div class="card"><h2>Parcelas do pedido para ${order.supplier}</h2>${items.length ? items.map((p) => payRow(p, opts)) : html`<p class="mute">Este pedido não tem parcelas lançadas. Pedidos enviados antes desta versão não geram parcelas sozinhos: lance à mão abaixo.</p>`}
    <p><a href="/contas">Ver todas as contas</a></p></div>` : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Vencidas</span><b class="big${overdue.length ? ' up' : ''}">${R(sum(overdue))}</b><span class="mute small">${plural(overdue.length, 'conta', 'contas')}</span></div>
    <div class="card"><span class="lab">Próximos 7 dias</span><b class="big">${R(sum(week))}</b><span class="mute small">${plural(week.length, 'conta', 'contas')}</span></div>
    <div class="card"><span class="lab">Depois</span><b class="big">${R(sum(later))}</b><span class="mute small">${plural(later.length, 'conta', 'contas')}</span></div>
  </div>
  <div class="grid2">
    <div class="card">
      ${searchBar({ action: '/contas', q, label: 'Buscar fornecedor ou descrição' })}
      ${q ? html`<p class="hint">Os valores desta tela são só das contas com “${q}”.</p>` : ''}
      ${section('Vencidas', overdue, 'Nenhuma conta vencida.')}
      ${section('Vencem nos próximos 7 dias', week, 'Nada vence nos próximos 7 dias.')}
      ${later.length ? html`<details><summary>Depois disso (${later.length})</summary>${later.map((p) => payRow(p, { ...opts, pick: many }))}</details>` : ''}
      ${many ? html`<form method="post" action="/contas/pagar-varias" id="pagar-varias" class="stackform payall" data-payall>
        <h2>Pagar várias de uma vez</h2><p class="hint" data-payall-sum aria-live="polite">Marque as contas acima e escolha o dia e a forma.</p>
        <div class="two"><label>Dia do pagamento<input type="date" name="paid_on" value="${today}" max="${today}"></label>
          <label>Forma<select name="method"><option value="">Não informar</option>${PAY_METHODS.map((m) => html`<option>${m}</option>`)}</select></label></div>
        <button class="ghost" type="submit">Marcar as escolhidas como pagas</button></form>` : ''}
      ${paid.length ? html`<details><summary>Pagas nos últimos 30 dias (${paid.length})</summary>${paid.map((p) => payRow(p, opts))}</details>` : ''}
    </div>
    <aside class="card">
      <div class="calhead"><a class="btn sm ghost" href="/contas?mes=${prev}" aria-label="Mês anterior">←</a><h2>${monthLabel(month)}</h2><a class="btn sm ghost" href="/contas?mes=${next}" aria-label="Próximo mês">→</a></div>
      ${calendar(month, monthItems, today)}
      <p class="hint">Em vermelho, dias com conta vencida. O valor é o que falta pagar no dia.</p>
      ${canEdit ? html`<h2>Lançar conta</h2>
        <form method="post" action="/contas" class="stackform">
          <label>Fornecedor<input name="supplier_name" required maxlength="80" value="${values.supplier_name || ''}"></label>
          <label>Descrição (opcional)<input name="description" maxlength="120" value="${values.description || ''}" placeholder="Ex.: Nota 1234"></label>
          <div class="two">
            <label>Primeiro vencimento<input type="date" name="due_on" required value="${values.due_on || today}"></label>
            <label>Valor total (R$)<input name="amount" inputmode="decimal" required value="${values.amount || ''}"></label>
          </div>
          <label>Parcelas<input name="installments" inputmode="numeric" pattern="[0-9]{1,2}" value="${values.installments || '1'}"></label>
          <p class="hint">Com mais de uma parcela, os vencimentos seguintes ficam a cada 30 dias.</p>
          <button class="pri" type="submit">Lançar</button>
        </form>` : ''}
    </aside>
  </div>
  ${extraBox}`;
}

// ---------- Portal do fornecedor (sem login) ----------

function portalPage({ supplier, shop, invites, orders, saved = null, multi = false }) {
  const orderRow = (o) => html`<article class="card order" id="pedido-${o.id}">
    <header><div><span class="lab">Pedido de compra</span><h3>${o.title}</h3>${multi && o.storeName ? html`<span class="mute small">${o.storeName}</span>` : ''}</div>
      <div class="r"><span class="badge${o.status !== 'enviado' ? ' ok' : ''}">${ORDER_STATUS[o.status]}</span><br><span class="small">${fmtDate(o.sent_at)}</span></div></header>
    <table class="stack"><thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Preço</th><th class="n">Subtotal</th></tr></thead>
      <tbody>${o.lines.map((l) => html`<tr><td data-l="Produto">${l.name}</td><td class="n" data-l="Qtd">${formatQty(l.qty, l.unit)}</td><td class="n" data-l="Preço">${R(l.price_cents)}</td><td class="n" data-l="Subtotal">${R(lineTotal(l.price_cents, l.qty))}</td></tr>`)}</tbody></table>
    <div class="meta"><span>Produtos <b>${R(o.total_cents)}</b></span>${o.freight_cents ? html`<span>Frete <b>${R(o.freight_cents)}</b></span>` : ''}
      ${o.delivery ? html`<span>Entrega <b>${o.delivery}</b></span>` : ''}${o.payment ? html`<span>Pagamento <b>${o.payment}</b></span>` : ''}
      ${o.due_on ? html`<span>Entregar até <b>${brDay(o.due_on)}</b></span>` : ''}</div>
    ${o.status === 'enviado' ? (o.supplier_confirmed_at
      ? html`<p class="small down">Você confirmou este pedido em ${fmtDateTime(o.supplier_confirmed_at)}.</p>`
      : html`<form method="post" action="/f/${supplier.portal_token}/pedidos/${o.id}/confirmar"><button class="pri" type="submit">Confirmar pedido</button>
        <span class="hint">A loja vê que você recebeu e vai entregar.</span></form>`) : ''}
  </article>`;
  return html`<div class="phone wide">
    <h1 class="h2">${shop}: cotações e pedidos para ${supplier.name}</h1>
    <p class="mute">Tudo o que a ${shop} mandou para vocês pelo Cota Fácil. Guarde este link: ele não precisa de senha.</p>
    ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
    <h2>Cotações</h2>
    ${invites.length ? html`<ul class="qlist">${invites.map((i) => html`<li class="qrow">
      <a href="/c/${i.token}"><b>${i.title}</b></a>
      <span class="mute">${multi && i.storeName ? `${i.storeName} · ` : ''}${i.status === 'aberta' ? (i.deadlineText ? `responder até ${i.deadlineText}` : 'aberta') : 'encerrada'}</span>
      <span class="badge${i.responded_at ? ' ok' : i.status === 'aberta' && !i.declined_at ? ' new' : ''}">${i.responded_at ? 'Respondida' : i.declined_at ? 'Não vai cotar' : i.status === 'aberta' ? 'Falta responder' : 'Sem resposta'}</span>
    </li>`)}</ul>` : html`<p class="mute">Nenhuma cotação ainda.</p>`}
    <h2>Pedidos</h2>
    ${orders.length ? orders.map(orderRow) : html`<p class="mute">Nenhum pedido ainda.</p>`}
  </div>`;
}

// ---------- Resumo semanal ----------

function digestPreview({ lines, period, user, mailOn, saved }) {
  return html`<div class="top"><div><h1>Resumo semanal</h1><p class="mute">Como fica o resumo de ${period}, para ${user.email}.</p></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  <div class="grid2"><div class="card">
    ${lines.length ? html`<pre class="digest">${lines.join('\n')}</pre>` : html`<p class="mute">Esta semana não teve nada para contar. Quando isso acontece, o resumo não é mandado.</p>`}
  </div>
  <aside class="card"><h2>Envio</h2>
    ${mailOn ? html`<p class="mute">Vai toda segunda-feira de manhã${user.weekly_email ? '' : ', mas está desligado para você'}.</p>
      <form method="post" action="/conta/resumo" class="stackform">
        <label class="check"><input type="checkbox" name="weekly"${user.weekly_email ? html` checked` : ''}> Mandar o resumo semanal para mim</label>
        <button class="ghost" type="submit">Salvar</button></form>`
      : html`<p class="mute">O envio de e-mail não está configurado neste servidor, então o resumo não é mandado. Quem administra liga em Admin, Configurações.</p>`}
    <p class="hint"><a href="/conta">Voltar para Conta</a></p></aside></div>`;
}

// ---------- Verificação em duas etapas ----------

function securityPage({ user, pending = null, codes = null, left = null, error = null, saved = null, required = false }) {
  const head = html`<div class="top"><div><h1>Verificação em duas etapas</h1>
    <p class="mute">Para entrar, além do código que chega por e-mail (ou da senha), você digita o código de 6 números de um aplicativo autenticador do celular (Google Authenticator, Microsoft Authenticator, 2FAS ou outro).</p></div></div>
    ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}${error ? errorBox(error) : ''}`;
  const codesBox = codes ? html`<div class="card"><h2>Seus códigos de recuperação</h2>
    <p>Guarde estes códigos num lugar seguro (anote num papel ou salve no gerenciador de senhas). Cada um entra uma vez, se você perder o celular.
      <b>Eles não aparecem de novo.</b></p>
    <pre class="codes">${codes.join('\n')}</pre>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${codes.join('\n')}">Copiar os códigos</button>
      <button class="sm ghost" type="button" data-print>Imprimir</button></div></div>` : '';
  if (user.totp_enabled_at) {
    return html`${head}${codesBox}<div class="grid2">
      <div class="card"><h2>Ligada desde ${fmtDate(user.totp_enabled_at)}</h2>
        ${left != null ? html`<p class="${left <= 2 ? 'error' : 'mute'}">${left === 0 ? 'Você não tem mais códigos de recuperação. Gere novos abaixo.' : `Restam ${plural(left, 'código de recuperação', 'códigos de recuperação')}.`}</p>` : ''}
        <h3>Gerar códigos de recuperação novos</h3>
        <form method="post" action="/conta/seguranca/codigos" class="inline">
          <label class="grow">Código do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required></label>
          <button class="ghost" type="submit">Gerar</button></form>
        <p class="hint">Os códigos antigos param de valer.</p></div>
      <aside class="card"><h2>Desligar</h2>
        ${required
    ? html`<p class="mute">Quem administra o Cota Fácil precisa manter a verificação em duas etapas ligada. Se trocar de celular, gere códigos de recuperação novos e use um deles para entrar e cadastrar o celular novo.</p>`
    : html`<form method="post" action="/conta/seguranca/desligar" class="stackform">
          <label>Código do aplicativo (ou de recuperação)<input name="code" autocomplete="one-time-code" required></label>
          <button class="ghost danger" type="submit">Desligar a verificação em duas etapas</button></form>`}</aside></div>`;
  }
  if (pending) {
    return html`${head}<div class="grid2"><div class="card"><h2>1. Cadastre a chave no aplicativo</h2>
      <p>No aplicativo autenticador, escolha adicionar uma conta e digite esta chave (ou, no celular, toque no link abaixo):</p>
      <p class="key"><b>${pending.key}</b></p>
      <div class="acts"><button class="sm ghost" type="button" data-copy="${pending.secret}">Copiar a chave</button>
        <a class="btn sm ghost" href="${pending.url}">Abrir no aplicativo autenticador</a></div>
      <p class="hint">Conta: ${user.email} · Tipo: baseada em tempo · 6 números.</p></div>
      <aside class="card"><h2>2. Confirme com o código</h2>
        <form method="post" action="/conta/seguranca/ativar" class="stackform">
          <label>Código de 6 números que aparece no aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required></label>
          <button class="pri" type="submit">Ligar a verificação</button></form>
        <form method="post" action="/conta/seguranca/cancelar"><button class="sm ghost" type="submit">Cancelar</button></form></aside></div>`;
  }
  return html`${head}<div class="card"><h2>Desligada</h2>
    <p class="mute">Assim, mesmo quem descobrir sua senha não entra sem o seu celular.</p>
    <form method="post" action="/conta/seguranca/iniciar"><button class="pri" type="submit">Começar</button></form>
    <p class="hint">Se perder o celular, você entra com um dos códigos de recuperação que aparecem ao ligar.</p></div>`;
}

// setup: { key, secret, url } quando a pessoa precisa cadastrar o aplicativo agora (quem administra, sem a verificação ligada).
function codePage({ token, error = null, setup = null }) {
  if (setup) {
    return html`<div class="auth"><div class="card narrow">
      <h1 class="h2">Ligue a verificação em duas etapas</h1>
      <p class="mute">Quem administra o Cota Fácil precisa usar um aplicativo autenticador no celular (Google Authenticator, Microsoft Authenticator, 2FAS ou outro) para entrar.</p>
      ${error ? errorBox(error) : ''}
      <p>1. No aplicativo, escolha adicionar uma conta e digite esta chave (ou, no celular, toque no botão abaixo):</p>
      <p class="key"><b>${setup.key}</b></p>
      <div class="acts"><button class="sm ghost" type="button" data-copy="${setup.secret}">Copiar a chave</button>
        <a class="btn sm ghost" href="${setup.url}">Abrir no aplicativo autenticador</a></div>
      <p>2. Digite o código de 6 números que aparece no aplicativo:</p>
      <form method="post" action="/entrar/codigo" class="stackform">
        <input type="hidden" name="token" value="${token}">
        <label>Código<input name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="7"></label>
        <button class="pri wide" type="submit">Ligar e entrar</button>
      </form>
      <p class="hint">Você tem 10 minutos. <a href="/entrar">Voltar</a></p>
    </div></div>`;
  }
  return html`<div class="auth"><div class="card narrow">
    <h1 class="h2">Código de verificação</h1>
    <p class="mute">Abra o aplicativo autenticador e digite o código de 6 números do Cota Fácil.</p>
    ${error ? errorBox(error) : ''}
    <form method="post" action="/entrar/codigo" class="stackform">
      <input type="hidden" name="token" value="${token}">
      <label>Código<input name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus maxlength="12"></label>
      <button class="pri wide" type="submit">Entrar</button>
    </form>
    <p class="hint">Perdeu o celular? Digite um dos códigos de recuperação no lugar do código. <a href="/entrar">Voltar</a></p>
  </div></div>`;
}

// Os códigos de recuperação, logo depois de ligar a verificação no próprio login.
function loginCodesPage({ codes }) {
  return html`<div class="auth"><div class="card narrow">
    <h1 class="h2">Guarde seus códigos de recuperação</h1>
    <p>A verificação em duas etapas está ligada. Se perder o celular, você entra com um destes códigos (cada um vale uma vez).
      Anote num papel ou salve no gerenciador de senhas. <b>Eles não aparecem de novo.</b></p>
    <pre class="codes">${codes.join('\n')}</pre>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${codes.join('\n')}">Copiar os códigos</button>
      <button class="sm ghost" type="button" data-print>Imprimir</button></div>
    <a class="btn pri wide" href="/cotacoes">Já guardei, continuar</a>
  </div></div>`;
}

// Depois de pedir o código por e-mail. A tela é a mesma com ou sem conta para esse e-mail.
function emailCodePage({ token, email, error = null, sent = null }) {
  return html`<div class="auth"><div class="card narrow">
    <h1 class="h2">Confira seu e-mail</h1>
    <p class="mute">Se existe uma conta com <b>${email}</b>, mandamos para ela um código de 6 números. Ele vale 5 minutos.
      Se não chegar, olhe também o spam.</p>
    ${sent ? html`<p class="flash" role="status">${sent}</p>` : ''}${error ? errorBox(error) : ''}
    <form method="post" action="/entrar/email/codigo" class="stackform">
      <input type="hidden" name="token" value="${token}">
      <input type="hidden" name="email" value="${email}">
      <label>Código do e-mail<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required autofocus maxlength="7"></label>
      <button class="pri wide" type="submit">Entrar</button>
    </form>
    <form method="post" action="/entrar/email" class="inline">
      <input type="hidden" name="email" value="${email}">
      <input type="hidden" name="token" value="${token}">
      <button class="sm ghost" type="submit">Mandar outro código</button></form>
    <p class="hint"><a href="/entrar">Usar outro e-mail</a> · <a href="/entrar?senha=1">Entrar com senha</a></p>
  </div></div>`;
}

function offlinePage() {
  return html`<div class="card empty"><h1 class="h2">Sem internet</h1>
    <p class="mute">O Cota Fácil precisa de internet para mostrar as cotações. Assim que a conexão voltar, toque em tentar de novo.</p>
    <a class="btn pri" href="/cotacoes">Tentar de novo</a></div>`;
}

module.exports = {
  restockPage, approvalsPage, payablesPage, portalPage, digestPreview, securityPage, codePage, loginCodesPage, emailCodePage,
  offlinePage, brDay,
};
