'use strict';

// Telas da nona rodada: regras de compra, compras acima do menor preço, preço combinado com fornecedor, validade mínima,
// pesquisa de preço da concorrência, vendas do dia, fluxo de caixa, compras sobre vendas e documentos do fornecedor.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { monthName } = require('../core/dates');
const { waLink } = require('../core/whatsapp');
const { plural, errorBox, fmtDateTime } = require('./helpers');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const pctText = (n) => (n == null ? '—' : `${String(n).replace('.', ',')}%`);
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const periodNav = (path, months, options = [3, 6, 12]) => html`<div class="acts end">${options.map((m) => html`<a class="btn sm${m === months ? '' : ' ghost'}" href="${path}?meses=${m}"${m === months ? html` aria-current="page"` : ''}>${m} meses</a>`)}</div>`;

// ---------- 1 e 2. Regras de compra ----------

function rulesPage({ rules, canEdit, saved, error }) {
  const min = rules.min_offers || 0;
  return html`<div class="top"><div><h1>Regras de compra</h1>
    <p class="mute">Regras simples para as compras da loja seguirem um padrão, mesmo quando é outra pessoa que compra. Elas valem na hora de marcar
      um pedido como enviado. Pedido direto, sem cotação, não precisa de várias propostas.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/acima-do-menor">Compras acima do menor preço</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="post" action="/regras-compra" class="card stackform">
    <h2>Mínimo de propostas</h2>
    <p class="mute small">Quantos fornecedores precisam ter respondido a cotação antes de comprar. Com menos que isso, só o dono ou quem aprova compras
      marca o pedido como enviado, e precisa escrever o motivo (por exemplo, "só ele entrega aqui").</p>
    <label>Propostas antes de comprar<select name="min_offers"${canEdit ? '' : ' disabled'}>
      <option value="0"${min < 2 ? html` selected` : ''}>Sem mínimo</option>
      ${[2, 3, 4, 5].map((n) => html`<option value="${n}"${min === n ? html` selected` : ''}>${n} propostas</option>`)}</select></label>
    <h2>Motivo fora do menor preço</h2>
    <label class="check"><input type="checkbox" name="reason" value="on"${rules.reason_above_lowest ? html` checked` : ''}${canEdit ? '' : ' disabled'}>
      Pedir um motivo quando o pedido leva algum item mais caro que o menor preço cotado</label>
    <p class="mute small">O motivo fica guardado no pedido, aparece para quem aprova e no relatório de compras acima do menor preço.</p>
    ${canEdit ? html`<button class="pri" type="submit">Salvar regras</button>` : html`<p class="hint">Só o dono da conta muda as regras de compra.</p>`}
  </form>`;
}

/** Aviso e campo do motivo dentro do formulário de enviar o pedido. gate: resultado de sendGate. */
function gateBox(gate, { canApprove }) {
  if (!gate) return '';
  const parts = [];
  if (gate.few) {
    parts.push(html`<p class="small up"><b>Esta cotação tem ${plural(gate.few.have, 'proposta', 'propostas')}.</b> A regra da loja pede pelo menos ${gate.few.need}.
      ${canApprove ? 'Você pode comprar assim mesmo, escrevendo o motivo.' : 'Chame mais fornecedores ou peça a quem aprova compras.'}</p>`);
  }
  if (gate.above.length) {
    const extra = gate.above.reduce((a, r) => a + r.extra, 0);
    parts.push(html`<p class="small up"><b>${plural(gate.above.length, 'item está', 'itens estão')} acima do menor preço cotado</b> (${R(extra)} a mais):
      ${gate.above.map((r) => `${r.item.name} a ${R(r.price)}, contra ${R(r.best)}${r.bestName ? ` de ${r.bestName}` : ''}`).join('; ')}.</p>`);
  }
  return html`<div class="rulebox">${parts}<p class="hint"><a href="/regras-compra">Regras de compra</a></p></div>`;
}

const reasonField = (offerId) => html`<label>Motivo<textarea name="motivo" rows="2" maxlength="300" required aria-label="Motivo da compra" id="motivo-${offerId}"
  placeholder="Ex.: o mais barato não tem prazo para esta semana"></textarea></label>`;

function aboveLowestPage({ months, report, canSeeAll }) {
  const { rows, total, bought, withReason, pct } = report;
  return html`<div class="top"><div><h1>Compras acima do menor preço</h1>
    <p class="mute">Pedidos enviados em que algum item foi comprado mais caro que o menor preço cotado na mesma cotação, e quanto isso somou.
      Às vezes vale a pena (prazo, qualidade, pedido mínimo); o motivo escrito na hora aparece junto. Pedidos diretos não entram.</p></div>
    ${periodNav('/acima-do-menor', months)}</div>
  <div class="kpis">
    <div class="card"><span class="lab">Pago acima do menor</span><b class="big${total ? ' up' : ''}">${R(total)}</b><span class="mute small">em ${months} meses</span></div>
    <div class="card"><span class="lab">Do que foi comprado nas cotações</span><b class="big">${bought ? pctText(pct) : '—'}</b><span class="mute small">${R(bought)} em pedidos</span></div>
    <div class="card"><span class="lab">Pedidos com motivo escrito</span><b class="big">${rows.length ? `${withReason} de ${rows.length}` : '—'}</b><span class="mute small">pela regra de compra</span></div>
  </div>
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Pedido</th><th>Itens acima do menor</th><th class="n">A mais</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td data-l="Pedido"><a href="/cotacoes/${r.order.quote_id}/pedidos#pedido-${r.order.invite_id}"><b>${r.order.supplier || 'Fornecedor apagado'}</b></a>
      <br><span class="mute small">${r.order.title} · ${fmtDateTime(r.order.sent_at)}${r.order.sent_by ? ` · ${r.order.sent_by}` : ''}</span>
      ${r.order.rule_note ? html`<br><span class="small">Motivo: “${r.order.rule_note}”</span>` : ''}</td>
      <td data-l="Itens">${r.lines.map((l) => html`<span class="small">${l.name}: ${R(l.price_cents)} (menor ${R(l.min_cents)})</span><br>`)}</td>
      <td class="n" data-l="A mais"><b>${R(r.extra)}</b></td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Nenhum pedido acima do menor preço neste período.</p></div>`}
  ${canSeeAll ? '' : html`<p class="hint">Mostra só as lojas que você vê.</p>`}`;
}

// ---------- 4. Preço combinado ----------

function agreementsPage({ groups, suppliers, products, today, canEdit, saved, error, preset }) {
  return html`<div class="top"><div><h1>Preço combinado</h1>
    <p class="mute">O preço que você acertou com um fornecedor para um produto, com ou sem data para acabar. Na comparação, o item que ele cotar acima
      do combinado fica marcado, com o texto pronto para cobrar. No pedido direto, o preço combinado já vem preenchido.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Voltar para Fornecedores</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Acordos</h2>
      ${groups.length ? groups.map((g) => html`<h3><a href="/fornecedores/${g.supplier_id}">${g.supplier}</a></h3>
        <ul class="qlist">${g.items.map((a) => html`<li class="qrow"><b>${a.name}</b><span class="mute">${a.unit}${a.note ? ` · ${a.note}` : ''}</span>
          <span class="badge${a.expired ? ' warn' : ''}">${R(a.price_cents)}${a.valid_until ? ` ${a.expired ? 'venceu em' : 'até'} ${brDay(a.valid_until)}` : ''}</span>
          ${canEdit ? html`<form method="post" action="/acordos/${a.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar o preço combinado de ${a.name}?">Apagar</button></form>` : ''}</li>`)}</ul>`)
    : html`<p class="mute">Nenhum preço combinado ainda.</p>`}
    </div>
    <aside class="card"><h2>Combinar um preço</h2>
      ${!canEdit ? readOnly : !suppliers.length || !products.length ? html`<p class="mute">Cadastre fornecedores e faça uma cotação para ter produtos na lista.</p>`
    : html`<form method="post" action="/acordos" class="stackform">
        <label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}"${s.id === preset ? html` selected` : ''}>${s.name}</option>`)}</select></label>
        <label>Produto<select name="product_id" required><option value="">Escolha</option>${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>
        <label>Preço combinado (R$)<input name="price" inputmode="decimal" maxlength="12" required></label>
        <label>Vale até (opcional)<input type="date" name="valid_until" min="${today}"></label>
        <label>Observação<input name="note" maxlength="120" placeholder="Ex.: combinado por telefone com o vendedor"></label>
        <button class="pri" type="submit">Salvar</button>
        <p class="hint">Combinar de novo o mesmo produto com o mesmo fornecedor troca o preço.</p></form>`}
    </aside>
  </div>`;
}

function agreementCard({ rows, groups, canEdit }) {
  if (!rows.length) return '';
  const label = { acima: 'cotou acima do combinado', sem_preco: 'não deu preço', nao_escolhido: 'cotou o combinado, mas não é o escolhido' };
  return html`<div class="card" id="preco-combinado"><h2>Preço combinado</h2>
    <ul class="qlist">${rows.map((r) => html`<li class="qrow"><b>${r.item.name}</b>
      <span class="mute">${r.offer.name} ${label[r.status]}: combinado ${R(r.agreement.price_cents)}${r.quoted != null ? `, cotado ${R(r.quoted)}` : ''}</span>
      ${r.diff ? html`<span class="badge warn">${R(r.diff)} a mais por ${r.item.unit}</span>` : ''}</li>`)}</ul>
    ${groups.map((g) => html`<div class="acts"><button class="sm ghost" type="button" data-copy="${g.text}">Copiar cobrança para ${g.offer.name}</button>
      ${g.offer.phone ? html`<a class="btn sm ghost" href="${waLink(g.offer.phone, g.text)}" target="_blank" rel="noopener">Cobrar pelo WhatsApp</a>` : ''}</div>`)}
    <p class="hint">${canEdit ? html`Os preços combinados ficam em <a href="/acordos">Fornecedores, preço combinado</a>. ` : ''}Nada é enviado sozinho: quem manda é você.</p>
  </div>`;
}

// ---------- 5. Validade mínima ----------

function shelfPage({ products, canEdit, saved }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Validade mínima no recebimento</h1>
    <p class="mute">Quantos dias de validade, no mínimo, cada produto precisa ter quando chega. O pedido aparece para o fornecedor no link da cotação,
      e na conferência da entrega o lote com validade mais curta fica marcado, com o aviso pronto para pedir a troca.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Voltar para Produtos</a><a class="btn sm ghost" href="/validades">Validades</a></div></div>
  ${flash(saved)}
  ${!products.length ? html`<div class="card"><p class="mute">Sua lista de produtos ainda está vazia. Ela se forma com as cotações.</p></div>`
    : html`<form method="post" action="/produtos/validade-minima" class="card">
    <table class="stack"><thead><tr><th>Produto</th><th>Validade mínima (dias)</th></tr></thead>
      <tbody>${products.map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">${p.unit}${p.category ? ` · ${p.category}` : ''}</span></td>
        <td data-l="Dias"><input name="dias[p${p.id}]" inputmode="numeric" maxlength="4" value="${p.min_shelf_days || ''}" placeholder="sem mínimo" aria-label="Validade mínima de ${p.name} em dias"${dis}></td></tr>`)}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Salvar</button>` : readOnly}
  </form>`}`;
}

function shortShelfBox({ lots, text, phone }) {
  if (!lots.length) return '';
  return html`<div class="shortage"><p class="small up"><b>${plural(lots.length, 'lote chegou', 'lotes chegaram')} com validade menor que a pedida:</b>
    ${lots.map((l) => `${l.name} vence em ${brDay(l.expires_on)} (${l.days} ${l.days === 1 ? 'dia' : 'dias'}; o mínimo é ${l.min})`).join('; ')}.</p>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar aviso da validade</button>
      ${phone ? html`<a class="btn sm ghost" href="${waLink(phone, text)}" target="_blank" rel="noopener">Avisar pelo WhatsApp</a>` : ''}</div></div>`;
}

// ---------- 6. Concorrência ----------

function competitionPage({ rows, recent, products, competitors, today, me, canEdit, canDeleteAll, saved, error }) {
  return html`<div class="top"><div><h1>Preço da concorrência</h1>
    <p class="mute">Anote o preço que os concorrentes cobram na prateleira. Cada produto mostra o último preço de cada concorrente nos últimos 90 dias,
      o seu preço de venda e quanto você está acima ou abaixo do mais barato.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Por produto</h2>
      ${rows.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Concorrentes</th><th class="n">Seu preço</th></tr></thead>
        <tbody>${rows.map((r) => html`<tr><td data-l="Produto"><b>${r.name}</b><br><span class="mute small">${r.unit}</span></td>
          <td data-l="Concorrentes">${r.competitors.map((c) => html`<span class="small">${c.competitor}: ${R(c.price_cents)} <span class="mute">(${shortDay(c.day)})</span></span><br>`)}</td>
          <td class="n" data-l="Seu preço">${r.sale ? html`${R(r.sale)}<br><span class="badge${r.diffPct > 0 ? ' warn' : ''}">${r.diffPct > 0 ? `${pctText(r.diffPct)} acima` : r.diffPct < 0 ? `${pctText(-r.diffPct)} abaixo` : 'igual ao mais barato'}</span>`
            : html`<span class="mute small">sem preço de venda</span>`}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhum preço anotado nos últimos 90 dias.</p>`}
    </div>
    <aside class="card"><h2>Anotar preço</h2>
      ${!canEdit ? readOnly : !products.length ? html`<p class="mute">Sua lista de produtos ainda está vazia.</p>` : html`<form method="post" action="/concorrencia" class="stackform">
        <label>Produto<select name="product_id" required><option value="">Escolha</option>${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>
        <label>Concorrente<input name="competitor" maxlength="60" required list="concorrentes" placeholder="Ex.: Supermercado do bairro"></label>
        <datalist id="concorrentes">${competitors.map((c) => html`<option value="${c}">`)}</datalist>
        <label>Preço na prateleira (R$)<input name="price" inputmode="decimal" maxlength="12" required></label>
        <label>Dia<input type="date" name="day" value="${today}" max="${today}"></label>
        <button class="pri" type="submit">Anotar</button></form>`}
    </aside>
  </div>
  ${recent.length ? html`<div class="card"><h2>Últimas anotações</h2><ul class="qlist">${recent.map((e) => html`<li class="qrow"><b>${e.name}</b>
    <span class="mute">${e.competitor} · ${R(e.price_cents)} · ${brDay(e.day)}${e.created_by ? ` · ${e.created_by}` : ''}</span>
    ${canEdit && (canDeleteAll || e.created_by === me.name) ? html`<form method="post" action="/concorrencia/${e.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar esta anotação?">Apagar</button></form>` : ''}</li>`)}</ul></div>` : ''}`;
}

// ---------- 7. Vendas do dia ----------

function salesPage({ store, stores, days, months, avg, today, me, canEdit, canDeleteAll, saved, error }) {
  return html`<div class="top"><div><h1>Vendas do dia</h1>
    <p class="mute">O total que entrou no caixa em cada dia${stores.length > 1 ? ', por loja' : ''}. Com as vendas anotadas, o sistema prevê o fluxo de caixa
      e mostra quanto das vendas vai para as compras.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fluxo-caixa">Fluxo de caixa</a><a class="btn sm ghost" href="/compras-vendas">Compras sobre vendas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Últimos dias</h2>
      ${days.length ? html`<table class="stack"><thead><tr><th>Dia</th>${stores.length > 1 ? html`<th>Loja</th>` : ''}<th class="n">Vendas</th><th></th></tr></thead>
        <tbody>${days.map((d) => html`<tr><td data-l="Dia">${brDay(d.day)}${d.note ? html`<br><span class="mute small">${d.note}</span>` : ''}</td>
          ${stores.length > 1 ? html`<td data-l="Loja">${d.store_name}</td>` : ''}
          <td class="n" data-l="Vendas"><b>${R(d.amount_cents)}</b></td>
          <td>${canEdit && (canDeleteAll || d.created_by === me.name) ? html`<form method="post" action="/vendas/${d.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar as vendas de ${brDay(d.day)}?">Apagar</button></form>` : ''}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhum dia anotado ainda.</p>`}
    </div>
    <aside class="card"><h2>Anotar as vendas</h2>
      ${!canEdit ? readOnly : !store ? html`<p class="hint">Escolha uma loja no topo para anotar as vendas.</p>` : html`<form method="post" action="/vendas" class="stackform">
        ${stores.length > 1 ? html`<p class="small">Loja: <b>${store.name}</b></p>` : ''}
        <label>Dia<input type="date" name="day" value="${today}" max="${today}" required></label>
        <label>Total vendido (R$)<input name="amount" inputmode="decimal" maxlength="14" required></label>
        <label>Observação<input name="note" maxlength="120" placeholder="Ex.: feriado, choveu o dia todo"></label>
        <button class="pri" type="submit">Salvar</button>
        <p class="hint">Anotar de novo o mesmo dia troca o valor.</p></form>`}
      <h2>Resumo</h2>
      <ul class="plain">${months.map((m) => html`<li>${monthName(m.month)}: <b>${R(m.total)}</b> <span class="mute small">(${plural(m.days, 'dia anotado', 'dias anotados')})</span></li>`)}
        <li>Média por dia nos últimos 28 dias: <b>${avg.avg != null ? R(avg.avg) : '—'}</b>${avg.avg == null ? html` <span class="mute small">(precisa de 7 dias anotados; tem ${avg.recorded})</span>` : ''}</li></ul>
    </aside>
  </div>`;
}

// ---------- 8. Fluxo de caixa ----------

function cashFlowPage({ flow, avg, balance, balanceOn, today, canEdit, saved, error, fixedCount }) {
  const { rows, negative, overdue } = flow;
  return html`<div class="top"><div><h1>Fluxo de caixa</h1>
    <p class="mute">As próximas 8 semanas: o que deve entrar pelas vendas (a média por dia dos últimos 28 dias) e o que sai pelas contas a pagar em aberto
      e pelas contas fixas que ainda vão entrar. É uma previsão para planejar as compras, não um extrato.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/vendas">Vendas do dia</a><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${negative ? html`<div class="card warnbox" role="status"><h2>O caixa fica negativo na semana de ${shortDay(negative.from)}</h2>
    <p>Pela previsão, faltam ${R(-negative.balance)} até ${brDay(negative.to)}. Vale adiar compras, negociar prazo ou antecipar recebimentos.</p></div>` : ''}
  ${avg.avg == null ? html`<p class="hint">Sem previsão de entrada: anote as vendas de pelo menos 7 dias em <a href="/vendas">Vendas do dia</a> (tem ${avg.recorded}).</p>`
    : html`<p class="mute small">Média de vendas: <b>${R(avg.avg)}</b> por dia, de ${plural(avg.recorded, 'dia anotado', 'dias anotados')}.</p>`}
  <div class="card"><table class="stack"><thead><tr><th>Semana</th><th class="n">Entra (previsto)</th><th class="n">Sai</th><th class="n">Saldo da semana</th><th class="n">${balance == null ? 'Acumulado' : 'Saldo previsto'}</th></tr></thead>
    <tbody>${rows.map((r, i) => html`<tr${r.balance < 0 ? html` class="late"` : ''}><td data-l="Semana">${shortDay(r.from)} a ${shortDay(r.to)}${i === 0 && overdue ? html`<br><span class="mute small">inclui ${R(overdue)} já vencidos</span>` : ''}</td>
      <td class="n" data-l="Entra">${R(r.in)}</td><td class="n" data-l="Sai">${R(r.out)}</td>
      <td class="n" data-l="Saldo da semana">${r.net < 0 ? html`<span class="up">${R(r.net)}</span>` : R(r.net)}</td>
      <td class="n" data-l="Saldo"><b>${R(r.balance)}</b></td></tr>`)}</tbody></table>
    ${fixedCount ? html`<p class="hint">Entram ${plural(fixedCount, 'conta fixa', 'contas fixas')} que ainda não estão em A pagar.</p>` : ''}</div>
  <div class="card"><h2>Saldo de hoje</h2>
    <p class="mute small">${balance != null ? html`Saldo informado: <b>${R(balance)}</b>${balanceOn ? ` em ${brDay(balanceOn)}` : ''}. Atualize quando quiser.` : 'Sem saldo informado, a tabela mostra só o acumulado a partir de zero.'}</p>
    ${canEdit ? html`<form method="post" action="/fluxo-caixa/saldo" class="inline tight">
      <label>Saldo em caixa e no banco hoje (R$)<input name="balance" inputmode="decimal" maxlength="14" value="${balance != null ? centsToInput(balance) : ''}" placeholder="deixe vazio para tirar"></label>
      <button class="ghost" type="submit">Salvar saldo</button></form>` : html`<p class="hint">Só o dono ou quem aprova compras muda o saldo.</p>`}
    <p class="hint">Hoje é ${brDay(today)}.</p></div>`;
}

// ---------- 9. Compras sobre vendas ----------

function purchasesSalesPage({ months, rows }) {
  const withSales = rows.filter((r) => r.sales > 0);
  const totP = withSales.reduce((a, r) => a + r.purchases, 0);
  const totS = withSales.reduce((a, r) => a + r.sales, 0);
  return html`<div class="top"><div><h1>Compras sobre vendas</h1>
    <p class="mute">Quanto das vendas de cada mês foi para as compras. As compras são as mesmas dos Relatórios (cotações encerradas e notas importadas);
      as vendas vêm de <a href="/vendas">Vendas do dia</a>. Mês com poucos dias anotados mostra uma porcentagem alta demais.</p></div>
    ${periodNav('/compras-vendas', months, [6, 12])}</div>
  <div class="card"><table class="stack"><thead><tr><th>Mês</th><th class="n">Compras</th><th class="n">Vendas</th><th class="n">Compras sobre vendas</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td data-l="Mês">${monthName(r.month)}${r.sales ? html`<br><span class="mute small">${plural(r.days, 'dia anotado', 'dias anotados')}</span>` : ''}</td>
      <td class="n" data-l="Compras">${R(r.purchases)}</td><td class="n" data-l="Vendas">${r.sales ? R(r.sales) : '—'}</td>
      <td class="n" data-l="Compras sobre vendas"><b>${pctText(r.pct)}</b></td></tr>`)}</tbody></table>
    ${withSales.length ? html`<p class="small">Nos meses com vendas anotadas: compras de ${R(totP)} sobre vendas de ${R(totS)}, ${pctText(Math.round((totP / totS) * 1000) / 10)}.</p>`
    : html`<p class="hint">Anote as vendas do dia para ver a porcentagem.</p>`}</div>`;
}

// ---------- 10. Documentos do fornecedor ----------

const DOC_LABEL = { vencido: 'vencido', vence: 'vence logo', ok: 'em dia', sem_data: 'sem validade' };
const docBadge = (d) => html`<span class="badge${d.status === 'vencido' || d.status === 'vence' ? ' warn' : ''}">${DOC_LABEL[d.status]}${d.valid_until ? ` · ${brDay(d.valid_until)}` : ''}</span>`;

function supplierDocs({ supplier: s, docs, canEdit, today }) {
  return html`<h2 id="documentos">Documentos</h2>
    ${docs.length ? html`<ul class="qlist">${docs.map((d) => html`<li class="qrow"><b>${d.name}</b>${d.note ? html`<span class="mute">${d.note}</span>` : ''}${docBadge(d)}
      ${canEdit ? html`<form method="post" action="/documentos/${d.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar o documento ${d.name}?">Apagar</button></form>` : ''}</li>`)}</ul>`
    : html`<p class="mute small">Nenhum documento anotado (alvará, licença sanitária, certidão, contrato).</p>`}
    ${canEdit ? html`<details class="pick"><summary>Anotar documento</summary><form method="post" action="/fornecedores/${s.id}/documentos" class="stackform">
      <label>Documento<input name="name" maxlength="80" required placeholder="Ex.: licença sanitária"></label>
      <label>Vale até (opcional)<input type="date" name="valid_until" min="${today}"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Ex.: cópia na pasta do escritório"></label>
      <button class="ghost" type="submit">Anotar</button></form></details>` : ''}
    <p class="hint"><a href="/documentos-fornecedores">Documentos de todos os fornecedores</a></p>`;
}

function docsPage({ docs, saved }) {
  const late = docs.filter((d) => d.status === 'vencido');
  const soon = docs.filter((d) => d.status === 'vence');
  const rest = docs.filter((d) => d.status === 'ok' || d.status === 'sem_data');
  const list = (rows, empty) => (rows.length ? html`<ul class="qlist">${rows.map((d) => html`<li class="qrow"><a href="/fornecedores/${d.supplier_id}#documentos"><b>${d.supplier}</b></a>
    <span class="mute">${d.name}${d.note ? ` · ${d.note}` : ''}</span>${docBadge(d)}</li>`)}</ul>` : html`<p class="mute small">${empty}</p>`);
  return html`<div class="top"><div><h1>Documentos dos fornecedores</h1>
    <p class="mute">Alvarás, licenças, certidões e contratos dos fornecedores, com a validade. Você anota cada um na ficha do fornecedor.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Voltar para Fornecedores</a></div></div>
  ${flash(saved)}
  <div class="card"><h2>Vencidos</h2>${list(late, 'Nenhum documento vencido.')}</div>
  <div class="card"><h2>Vencem nos próximos 30 dias</h2>${list(soon, 'Nenhum documento vence nos próximos 30 dias.')}</div>
  <div class="card"><h2>Em dia</h2>${list(rest, 'Nenhum outro documento anotado.')}</div>`;
}

module.exports = {
  rulesPage, gateBox, reasonField, aboveLowestPage, agreementsPage, agreementCard, shelfPage, shortShelfBox, competitionPage,
  salesPage, cashFlowPage, purchasesSalesPage, supplierDocs, docsPage,
};
