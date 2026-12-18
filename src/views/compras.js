'use strict';

// Telas da quinta rodada: modelos de lista, observação do item, saldo por fornecedor, perdas e quebras, contagem de estoque,
// inflação da loja, curva ABC, pedidos sem nota fiscal, mudanças de preço do fornecedor e vencimento em dia útil.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, UNITS } = require('../core/money');
const { monthName } = require('../core/dates');
const { groupByCategory } = require('../core/categories');
const { plural, fmtDate, fmtDateTime, options, errorBox } = require('./helpers');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
/** Fração em porcentagem com uma casa: 0.053 -> "5,3%". */
const pctOf = (f, { sign = false } = {}) => {
  if (f == null || !Number.isFinite(f)) return '';
  const v = Math.round(f * 1000) / 10;
  return `${sign && v > 0 ? '+' : ''}${String(v).replace('.', ',')}%`;
};
const flashBox = (saved) => (saved ? html`<p class="flash" role="status">${saved}</p>` : '');
const bars = (list, { value = (x) => x.total, label = (x) => x.name, text = (x) => R(value(x)) } = {}) => {
  const max = Math.max(1, ...list.map((x) => Math.abs(value(x))));
  return html`<div class="bars">${list.map((x, i) => html`<div class="bar${i === 0 ? ' me' : ''}"><span>${label(x)}</span>
    <i data-w="${(Math.abs(value(x)) / max * 100).toFixed(1)}"></i><b>${text(x)}</b></div>`)}</div>`;
};

// ---------- Observação do item para o fornecedor (na tela da cotação) ----------

function itemNotesBox(quote, items, { canEdit = true } = {}) {
  if (!items.length) return '';
  const withNote = items.filter((it) => it.note).length;
  return html`<details class="pick" id="obs"${withNote ? html` open` : ''}><summary>Observações para os fornecedores${withNote ? ` (${withNote})` : ''}</summary>
    <form method="post" action="/cotacoes/${quote.id}/itens/obs" class="stackform">
      ${items.map((it) => html`<label>${it.name} <span class="mute small">${formatQty(it.qty, it.unit)}</span>
        <input name="obs[i${it.id}]" maxlength="120" value="${it.note || ''}" placeholder="Ex.: só da marca Pilão, validade de 6 meses ou mais"${canEdit ? '' : ' disabled'}></label>`)}
      ${canEdit ? html`<div class="acts end"><button class="ghost" type="submit">Salvar observações</button></div>` : ''}
    </form>
    <p class="hint">A observação aparece embaixo do produto no link de cada fornecedor e vai junto no pedido pelo WhatsApp e na impressão.</p>
  </details>`;
}

function saveTemplateForm(quote, items) {
  if (!items.length) return '';
  return html`<form method="post" action="/cotacoes/${quote.id}/modelo" class="inline">
    <label class="grow">Salvar esta lista como modelo<input name="name" maxlength="80" placeholder="${quote.title}" aria-label="Nome do modelo"></label>
    <button class="ghost" type="submit">Salvar modelo</button></form>`;
}

// ---------- Modelos de lista ----------

function templatesPage({ templates, canEdit, storeName = null, saved = null, error = null }) {
  const dis = canEdit ? '' : ' disabled';
  const card = (t) => html`<div class="card" id="modelo-${t.id}">
    <form method="post" action="/modelos/${t.id}" class="stackform">
      <label>Nome do modelo<input name="name" value="${t.name}" maxlength="80" required${dis}></label>
      <p class="mute small">${plural(t.items.length, 'item', 'itens')}${t.used_at ? ` · usado pela última vez em ${fmtDate(t.used_at)}` : ''}${t.created_by ? ` · criado por ${t.created_by}` : ''}</p>
      ${groupByCategory(t.items).map((g) => html`${g.label ? html`<p class="grp">${g.label}</p>` : ''}${g.rows.map((it) => html`<div class="ckrow tpl">
        <span class="nm"><b>${it.name}</b>${it.note ? html`<br><span class="mute small">Obs.: ${it.note}</span>` : ''}</span>
        <label class="qty">Quantidade<input name="qty[q${it.id}]" inputmode="decimal" value="${formatQtyNumber(it.qty)}" aria-label="Quantidade de ${it.name}"${dis}></label>
        <span class="small">${it.unit}</span>
        ${canEdit ? html`<label class="check small"><input type="checkbox" name="remover" value="${it.id}"> tirar</label>` : ''}
      </div>`)}`)}
      ${canEdit ? html`<div class="acts end"><button class="ghost" type="submit">Salvar modelo</button></div>` : ''}
    </form>
    ${canEdit ? html`<form method="post" action="/modelos/${t.id}/cotacao" class="inline">
        <label class="grow">Nome da cotação<input name="title" maxlength="100" placeholder="${t.name}"></label>
        <button class="pri" type="submit">Criar cotação com este modelo</button></form>
      <form method="post" action="/modelos/${t.id}/excluir" data-confirm="Apagar o modelo “${t.name}”? As cotações feitas com ele não mudam.">
        <button class="sm ghost danger" type="submit">Apagar modelo</button></form>` : ''}
  </div>`;
  return html`<div class="top"><div><a class="lab" href="/cotacoes">← Cotações</a><h1>Modelos de lista</h1>
    <p class="mute">Listas que se repetem (“Hortifrúti da semana”, “Limpeza do mês”) ficam guardadas aqui. Um toque cria a cotação com os produtos,
      as quantidades e as observações do modelo${storeName ? `, na loja ${storeName}` : ''}. Nada é mandado a fornecedor nenhum.</p></div></div>
  ${flashBox(saved)}
  ${error ? errorBox(error) : ''}
  ${templates.length ? templates.map(card)
    : html`<div class="card empty"><h2>Nenhum modelo ainda</h2><p class="mute">Abra uma cotação e use “Salvar esta lista como modelo”, no fim da lista de itens.</p>
      <a class="btn" href="/cotacoes">Ir para as cotações</a></div>`}`;
}

// ---------- Saldo por fornecedor ----------

function supplierBalancePage({ suppliers, weeks, overdueTotal, today, totalOpen }) {
  const row = (s) => html`<tr class="${s.overdue ? 'late' : ''}">
    <td data-l="Fornecedor"><b>${s.name}</b><br><span class="mute small">${plural(s.count, 'parcela em aberto', 'parcelas em aberto')}</span></td>
    <td class="n" data-l="Em aberto"><b>${R(s.open)}</b></td>
    <td class="n" data-l="Atrasado">${s.overdue ? html`<b class="up">${R(s.overdue)}</b>` : '–'}</td>
    <td class="n" data-l="Vence em 7 dias">${s.week ? R(s.week) : '–'}</td>
    <td data-l="Próximo vencimento">${s.next ? html`${brDay(s.next.due_on)} · ${R(s.next.amount_cents)}` : '–'}</td>
    <td class="n" data-l="Pago em 90 dias">${s.paid90 ? R(s.paid90) : '–'}</td>
  </tr>`;
  return html`<div class="top"><div><a class="lab" href="/contas">← Contas a pagar</a><h1>Saldo por fornecedor</h1>
    <p class="mute">Quanto você deve a cada fornecedor, o que já venceu e o que vence nas próximas semanas, somando as contas em aberto.</p></div></div>
  <div class="kpis">
    <div class="card"><span class="lab">Em aberto</span><b class="big">${R(totalOpen)}</b><span class="mute small">${plural(suppliers.length, 'fornecedor', 'fornecedores')}</span></div>
    <div class="card"><span class="lab">Atrasado</span><b class="big${overdueTotal ? ' up' : ''}">${R(overdueTotal)}</b><span class="mute small">vencido antes de ${brDay(today)}</span></div>
  </div>
  <div class="card"><h2>Por fornecedor</h2>
    ${suppliers.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Fornecedor</th><th class="n">Em aberto</th><th class="n">Atrasado</th>
      <th class="n">Vence em 7 dias</th><th>Próximo vencimento</th><th class="n">Pago em 90 dias</th></tr></thead><tbody>${suppliers.map(row)}</tbody></table></div>`
      : html`<p class="mute">Nenhuma conta em aberto. Bom sinal.</p>`}
  </div>
  <div class="card"><h2>Próximas 8 semanas</h2>
    ${weeks.some((w) => w.total) ? bars(weeks, { label: (w) => `${brDay(w.from).slice(0, 5)} a ${brDay(w.to).slice(0, 5)}` })
      : html`<p class="mute">Nada vence nas próximas 8 semanas.</p>`}
    <p class="hint">Cada barra soma as parcelas em aberto que vencem naquela semana. O que já venceu está em “Atrasado”.</p>
  </div>`;
}

function businessDaysForm({ on, canEdit }) {
  return html`<div class="card" id="dia-util"><h2>Vencimento em dia útil</h2>
    <p class="mute small">${on ? 'Ligado: as parcelas novas que cairiam em sábado, domingo ou feriado passam para o próximo dia útil.'
      : 'Desligado: as parcelas vencem no dia exato da condição de pagamento, mesmo em fim de semana ou feriado.'}</p>
    ${canEdit ? html`<form method="post" action="/conta/vencimento-dia-util" class="stackform">
      <input type="hidden" name="ligar" value="${on ? '0' : '1'}">
      ${on ? '' : html`<label class="check"><input type="checkbox" name="ajustar" checked> Passar também as contas em aberto que já caem em fim de semana ou feriado</label>`}
      <button class="ghost" type="submit">${on ? 'Desligar' : 'Ligar vencimento em dia útil'}</button></form>` : ''}
    <p class="hint">Valem os feriados nacionais, com Carnaval, Sexta-feira Santa e Corpus Christi, e os feriados da sua cidade ou do estado que você cadastrar em <a href="#feriados">Feriados da loja</a>.</p>
  </div>`;
}

// ---------- Perdas e quebras ----------

const LOSS_REASONS = {
  vencido: 'Venceu',
  avariado: 'Quebrou ou estragou',
  furto: 'Furto ou sumiço',
  consumo: 'Consumo da loja',
  outro: 'Outro motivo',
};

function lossesPage({ month, prev, next, losses, products, byReason, byProduct, total, noCost, canEdit, canDeleteAll, meId, today, saved = null, error = null, values = {} }) {
  const row = (l) => html`<tr><td data-l="Dia">${brDay(l.lost_on)}</td>
    <td data-l="Produto"><b>${l.name}</b><br><span class="mute small">${LOSS_REASONS[l.reason] || l.reason}${l.note ? ` · ${l.note}` : ''} · ${l.created_by}</span></td>
    <td class="n" data-l="Quantidade">${formatQty(l.qty, l.unit)}</td>
    <td class="n" data-l="Valor">${l.unit_cost_cents != null ? R(l.value_cents) : html`<span class="mute">sem custo</span>`}</td>
    <td data-l="">${canEdit && (canDeleteAll || l.created_by_id === meId) ? html`<form method="post" action="/perdas/${l.id}/apagar" data-confirm="Apagar este registro de perda?${l.stock_applied ? ' O estoque volta.' : ''}">
      <button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`;
  return html`<div class="top"><div><a class="lab" href="/produtos">← Produtos</a><h1>Perdas e quebras</h1>
    <p class="mute">Anote o que venceu, quebrou, sumiu ou foi usado na loja. O valor sai do último preço pago e, nos produtos com estoque, a quantidade sai do estoque.
      <a href="/perdas/fornecedores">Ver perdas por fornecedor</a>.</p></div>
    <div class="monthnav"><a class="btn sm ghost" href="/perdas?mes=${prev}">‹ Anterior</a><b>${monthName(month)}</b>
      ${next ? html`<a class="btn sm ghost" href="/perdas?mes=${next}">Próximo ›</a>` : html`<span></span>`}</div></div>
  ${flashBox(saved)}
  ${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Perdido no mês</span><b class="big${total ? ' up' : ''}">${R(total)}</b><span class="mute small">${plural(losses.length, 'registro', 'registros')}${noCost ? ` · ${plural(noCost, 'sem custo', 'sem custo')}` : ''}</span></div>
  </div>
  <div class="grid2">
    <div class="card"><h2>Registros de ${monthName(month)}</h2>
      ${losses.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Dia</th><th>Produto</th><th class="n">Quantidade</th><th class="n">Valor</th><th></th></tr></thead>
        <tbody>${losses.map(row)}</tbody></table></div>` : html`<p class="mute">Nenhuma perda anotada neste mês.</p>`}
      ${byReason.length ? html`<h3>Por motivo</h3>${bars(byReason, { label: (x) => LOSS_REASONS[x.reason] || x.reason })}` : ''}
      ${byProduct.length ? html`<h3>Produtos que mais se perderam</h3>${bars(byProduct.slice(0, 8))}` : ''}
    </div>
    <aside class="card"><h2>Anotar perda</h2>
      ${!canEdit ? html`<p class="mute">Seu acesso é só de leitura.</p>`
        : products.length ? html`<form method="post" action="/perdas" class="stackform">
          <label>Produto<select name="product_id" required><option value="">Escolha</option>
            ${products.map((p) => html`<option value="${p.id}"${String(values.product_id) === String(p.id) ? html` selected` : ''}>${p.name} (${p.unit})${p.stock_qty != null ? ` · estoque ${formatQtyNumber(p.stock_qty)}` : ''}</option>`)}</select></label>
          <div class="two">
            <label>Quantidade<input name="qty" inputmode="decimal" required value="${values.qty || ''}"></label>
            <label>Dia<input type="date" name="lost_on" value="${values.lost_on || today}" max="${today}" required></label>
          </div>
          <label>Motivo<select name="reason">${Object.entries(LOSS_REASONS).map(([k, label]) => html`<option value="${k}"${values.reason === k ? html` selected` : ''}>${label}</option>`)}</select></label>
          <label>Observação (opcional)<input name="note" maxlength="200" value="${values.note || ''}" placeholder="Ex.: caixa amassada na entrega"></label>
          <button class="pri" type="submit">Anotar</button></form>`
          : html`<p class="mute">Os produtos aparecem aqui depois da primeira cotação.</p>`}
      <p class="hint">Problema que o fornecedor deve trocar vai em “Registrar problema na entrega”, no pedido entregue. Aqui fica o prejuízo da loja.</p>
    </aside>
  </div>`;
}

// ---------- Contagem de estoque ----------

function stockCountPage({ products, categories, category, counts, canEdit, error = null }) {
  const dis = canEdit ? '' : ' disabled';
  const row = (p) => html`<div class="ckrow count">
    <span class="nm"><b>${p.name}</b> <span class="mute small">${p.unit}</span></span>
    <span class="small">${p.stock_qty != null ? html`No sistema: <b>${formatQtyNumber(p.stock_qty)}</b>` : html`<span class="mute">sem estoque</span>`}</span>
    <label>Contado<input name="contado[p${p.id}]" inputmode="decimal" aria-label="Quantidade contada de ${p.name}" placeholder="não contei"${dis}></label>
  </div>`;
  return html`<div class="top"><div><a class="lab" href="/produtos">← Produtos</a><h1>Contagem de estoque</h1>
    <p class="mute">Conte as prateleiras e o depósito e escreva quanto tem de cada produto. Deixe em branco o que não contou. Ao salvar,
      o estoque passa a ser o contado e a diferença fica guardada, com o valor pelo último preço pago.</p></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      <form method="get" action="/contagem" class="inline">
        <label class="grow">Mostrar a categoria<select name="categoria"><option value="">Todas</option>${categories.map((c) => html`<option${c === category ? html` selected` : ''}>${c}</option>`)}</select></label>
        <button class="ghost" type="submit">Filtrar</button></form>
      ${products.length ? html`<form method="post" action="/contagem" class="stackform">
        <input type="hidden" name="categoria" value="${category || ''}">
        ${groupByCategory(products).map((g) => html`${g.label ? html`<p class="grp">${g.label}</p>` : ''}${g.rows.map(row)}`)}
        ${canEdit ? html`<label>Observação da contagem (opcional)<input name="note" maxlength="200" placeholder="Ex.: balanço de fim de mês"></label>
          <div class="acts end"><button class="pri" type="submit">Salvar contagem</button></div>` : ''}
      </form>` : html`<p class="mute">Nenhum produto${category ? ' nesta categoria' : ''}.</p>`}
    </div>
    <aside class="card"><h2>Contagens anteriores</h2>
      ${counts.length ? html`<ul class="plain">${counts.map((c) => html`<li><a href="/contagem/${c.id}">${fmtDateTime(c.created_at)}</a>
        <span class="mute small">· ${plural(c.lines, 'produto', 'produtos')} · ${plural(c.diffs, 'diferença', 'diferenças')}${c.diffs ? ` · ${R(c.diff_value_cents)}` : ''} · ${c.counted_by}</span></li>`)}</ul>`
        : html`<p class="mute">Nenhuma contagem ainda.</p>`}
      <p class="hint">Produto contado pela primeira vez passa a ter estoque controlado: a entrega conferida soma e as perdas tiram.</p>
    </aside>
  </div>`;
}

function stockCountDetail({ count, lines, saved = null }) {
  const diff = (l) => (l.before_qty == null ? null : Math.round((l.counted_qty - l.before_qty) * 1000) / 1000);
  const changed = lines.filter((l) => diff(l));
  const same = lines.length - changed.length;
  return html`<div class="top"><div><a class="lab" href="/contagem">← Contagem de estoque</a><h1>Contagem de ${fmtDateTime(count.created_at)}</h1>
    <p class="mute">Feita por ${count.counted_by}${count.note ? ` · ${count.note}` : ''}. ${plural(lines.length, 'produto contado', 'produtos contados')}.</p></div></div>
  ${flashBox(saved)}
  <div class="kpis">
    <div class="card"><span class="lab">Diferenças</span><b class="big">${changed.length}</b><span class="mute small">${plural(same, 'produto bateu', 'produtos bateram')} ou foram contados pela primeira vez</span></div>
    <div class="card"><span class="lab">Valor da diferença</span><b class="big${count.diff_value_cents < 0 ? ' up' : ''}">${R(count.diff_value_cents)}</b><span class="mute small">negativo: faltou mercadoria</span></div>
  </div>
  <div class="card"><div class="scroll"><table class="stack"><thead><tr><th>Produto</th><th class="n">No sistema</th><th class="n">Contado</th><th class="n">Diferença</th><th class="n">Valor</th></tr></thead>
    <tbody>${lines.map((l) => {
      const d = diff(l);
      return html`<tr class="${d && d < 0 ? 'late' : ''}"><td data-l="Produto">${l.name} <span class="mute small">${l.unit}</span></td>
        <td class="n" data-l="No sistema">${l.before_qty == null ? html`<span class="mute">sem estoque</span>` : formatQtyNumber(l.before_qty)}</td>
        <td class="n" data-l="Contado">${formatQtyNumber(l.counted_qty)}</td>
        <td class="n" data-l="Diferença">${d == null ? '–' : d ? `${d > 0 ? '+' : ''}${formatQtyNumber(d)}` : 'bateu'}</td>
        <td class="n" data-l="Valor">${d && l.unit_cost_cents != null ? R(Math.round(d * l.unit_cost_cents)) : '–'}</td></tr>`;
    })}</tbody></table></div></div>`;
}

// ---------- Inflação da loja ----------

function inflationPage({ month, prev, next, store, stores, result, trend }) {
  const q = (m, lj = store && store.id) => `/inflacao?mes=${m}${lj ? `&loja=${lj}` : ''}`;
  const up = result.items.filter((x) => x.change > 0.0005).slice(0, 10);
  const down = result.items.filter((x) => x.change < -0.0005).reverse().slice(0, 10);
  const line = (x) => html`<tr><td data-l="Produto">${x.name} <span class="mute small">${x.unit}</span></td>
    <td class="n" data-l="Antes">${R(x.before)}</td><td class="n" data-l="No mês">${R(x.now)}</td>
    <td class="n" data-l="Variação"><b class="${x.change > 0 ? 'up' : 'down'}">${pctOf(x.change, { sign: true })}</b></td>
    <td class="n" data-l="No bolso">${x.impact ? `${x.impact > 0 ? '+' : ''}${R(x.impact)}` : '–'}</td></tr>`;
  const table = (list) => html`<div class="scroll"><table class="stack"><thead><tr><th>Produto</th><th class="n">Antes</th><th class="n">No mês</th><th class="n">Variação</th><th class="n">No bolso</th></tr></thead>
    <tbody>${list.map(line)}</tbody></table></div>`;
  return html`<div class="top"><div><a class="lab" href="/relatorios">← Relatórios</a><h1>Inflação da loja</h1>
    <p class="mute">Quanto os produtos que você comprou em ${monthName(month)}${store ? ` na loja ${store.name}` : ''} ficaram mais caros ou mais baratos que o preço médio pago nos 3 meses anteriores.
      Cada produto pesa pelo quanto você comprou dele no mês.</p></div>
    <div class="monthnav"><a class="btn sm ghost" href="${q(prev)}">‹ Anterior</a><b>${monthName(month)}</b>
      ${next ? html`<a class="btn sm ghost" href="${q(next)}">Próximo ›</a>` : html`<span></span>`}</div></div>
  ${stores.length > 1 ? html`<nav class="tabs" aria-label="Loja"><a href="/inflacao?mes=${month}"${!store ? html` aria-current="page"` : ''}>Todas as lojas</a>
    ${stores.map((st) => html`<a href="${q(month, st.id)}"${store && store.id === st.id ? html` aria-current="page"` : ''}>${st.name}</a>`)}</nav>` : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Inflação da loja</span><b class="big${result.index > 0 ? ' up' : ''}">${result.index == null ? '–' : pctOf(result.index, { sign: true })}</b>
      <span class="mute small">${plural(result.compared, 'produto comparado', 'produtos comparados')}${result.onlyNow ? ` · ${plural(result.onlyNow, 'novo sem comparação', 'novos sem comparação')}` : ''}</span></div>
    <div class="card"><span class="lab">No bolso</span><b class="big${result.impact > 0 ? ' up' : ''}">${result.compared ? `${result.impact > 0 ? '+' : ''}${R(result.impact)}` : '–'}</b>
      <span class="mute small">a diferença de preço nas quantidades do mês</span></div>
  </div>
  ${trend.some((t) => t.index != null) ? html`<div class="card"><h2>Últimos 6 meses</h2>
    ${bars(trend.filter((t) => t.index != null), { value: (t) => t.index, label: (t) => monthName(t.month), text: (t) => pctOf(t.index, { sign: true }) })}
    <p class="hint">Cada mês comparado com os 3 meses anteriores a ele.</p></div>` : ''}
  ${result.compared ? html`<div class="grid2">
    <div class="card"><h2>Mais subiram</h2>${up.length ? table(up) : html`<p class="mute">Nenhum produto subiu.</p>`}</div>
    <div class="card"><h2>Mais baixaram</h2>${down.length ? table(down) : html`<p class="mute">Nenhum produto baixou.</p>`}</div>
  </div>` : html`<div class="card empty"><h2>Ainda sem comparação</h2><p class="mute">A inflação aparece quando um produto comprado neste mês também foi comprado nos 3 meses anteriores
    (cotação encerrada ou nota fiscal importada).</p></div>`}`;
}

// ---------- Curva ABC ----------

const ABC_HELP = {
  A: 'Poucos produtos que somam 80% do gasto: vale cotar sempre e negociar.',
  B: 'Os do meio, até 95% do gasto: cotar de vez em quando.',
  C: 'Muitos produtos que somam pouco: compre do jeito mais prático.',
};

function abcPage({ span, store, stores, curve }) {
  const q = (o) => {
    const p = new URLSearchParams();
    p.set('meses', String(o.meses ?? span));
    const lj = o.loja === undefined ? (store && store.id) : o.loja;
    if (lj) p.set('loja', lj);
    return `/curva-abc?${p}`;
  };
  return html`<div class="top"><div><a class="lab" href="/relatorios">← Relatórios</a><h1>Curva ABC das compras</h1>
    <p class="mute">Os produtos em que você mais gastou nos últimos ${span} meses${store ? ` na loja ${store.name}` : ''}, separados em A, B e C.
      Conta as cotações encerradas e as notas fiscais importadas.</p></div>
    <nav class="acts end" aria-label="Período">${[3, 6, 12].map((m) => html`<a class="btn sm ${span === m ? '' : 'ghost'}" href="${q({ meses: m })}">${m} meses</a>`)}</nav></div>
  ${stores.length > 1 ? html`<nav class="tabs" aria-label="Loja"><a href="${q({ loja: null })}"${!store ? html` aria-current="page"` : ''}>Todas as lojas</a>
    ${stores.map((st) => html`<a href="${q({ loja: st.id })}"${store && store.id === st.id ? html` aria-current="page"` : ''}>${st.name}</a>`)}</nav>` : ''}
  ${curve.items.length ? html`<div class="kpis">${['A', 'B', 'C'].map((c) => html`<div class="card"><span class="lab">Classe ${c}</span>
      <b class="big">${plural(curve.classes[c].count, 'produto', 'produtos')}</b>
      <span class="mute small">${R(curve.classes[c].total)} · ${pctOf(curve.classes[c].share)} do gasto</span><span class="hint">${ABC_HELP[c]}</span></div>`)}</div>
  <div class="card"><div class="scroll"><table class="stack"><thead><tr><th>Classe</th><th>Produto</th><th class="n">Compras</th><th class="n">Quantidade</th><th class="n">Gasto</th><th class="n">Parte</th><th class="n">Acumulado</th></tr></thead>
    <tbody>${curve.items.slice(0, 300).map((x) => html`<tr><td data-l="Classe"><span class="badge abc-${x.cls.toLowerCase()}">${x.cls}</span></td>
      <td data-l="Produto"><a href="/historico/produto?k=${encodeURIComponent(x.key)}">${x.name}</a></td>
      <td class="n" data-l="Compras">${x.buys}</td><td class="n" data-l="Quantidade">${formatQty(x.qty, x.unit)}</td>
      <td class="n" data-l="Gasto"><b>${R(x.total)}</b></td><td class="n" data-l="Parte">${pctOf(x.share)}</td><td class="n" data-l="Acumulado">${pctOf(x.cum)}</td></tr>`)}</tbody></table></div>
    ${curve.items.length > 300 ? html`<p class="hint">Mostrando os 300 primeiros de ${curve.items.length} produtos.</p>` : ''}</div>`
    : html`<div class="card empty"><h2>Nenhuma compra no período</h2><p class="mute">A curva aparece depois de encerrar cotações ou importar notas fiscais.</p></div>`}`;
}

// ---------- Pedidos sem nota fiscal ----------

function pendingInvoicesPage({ pending, waived, canEdit, multiStore, saved = null }) {
  const row = (o, waivedRow = false) => html`<tr><td data-l="Fornecedor"><b>${o.supplier_name || 'Fornecedor'}</b><br>
      <a class="small" href="/cotacoes/${o.quote_id}/pedidos#pedido-${o.id}">${o.title}</a>${multiStore && o.store_name ? html` <span class="mute small">· ${o.store_name}</span>` : ''}</td>
    <td data-l="Entregue">${fmtDate(o.delivered_at || o.sent_at)}</td>
    <td class="n" data-l="Total">${R(o.total_cents + (o.freight_cents || 0))}</td>
    <td data-l="">${canEdit ? html`<form method="post" action="/pedidos-sem-nota/${o.id}/dispensar" class="inline tight">
      ${waivedRow ? html`<input type="hidden" name="acao" value="desfazer"><button class="sm ghost" type="submit">Voltar a esperar a nota</button>`
        : html`<button class="sm ghost" type="submit">Comprado sem nota</button>`}</form>` : ''}
      ${waivedRow && o.invoice_waived_by ? html`<span class="mute small">por ${o.invoice_waived_by}</span>` : ''}</td></tr>`;
  const table = (list, w) => html`<div class="scroll"><table class="stack"><thead><tr><th>Pedido</th><th>Entregue</th><th class="n">Total</th><th></th></tr></thead>
    <tbody>${list.map((o) => row(o, w))}</tbody></table></div>`;
  return html`<div class="top"><div><a class="lab" href="/notas">← Notas fiscais</a><h1>Pedidos sem nota fiscal</h1>
    <p class="mute">Pedidos entregues nos últimos 120 dias que ainda não têm nota fiscal importada ligada a eles. Peça a nota (ou o XML) ao fornecedor e importe em Notas fiscais.</p></div>
    <div class="acts end"><a class="btn sm" href="/notas">Importar nota fiscal</a></div></div>
  ${flashBox(saved)}
  <div class="card"><h2>Esperando nota${pending.length ? html` <span class="mute">· ${pending.length}</span>` : ''}</h2>
    ${pending.length ? table(pending, false) : html`<p class="mute">Todos os pedidos entregues têm nota. Tudo em dia.</p>`}
    <p class="hint">A nota conta como do pedido quando você liga os dois na tela da nota, ou quando o sistema acha o pedido do mesmo fornecedor com os mesmos produtos.</p></div>
  ${waived.length ? html`<div class="card"><h2>Comprados sem nota</h2>${table(waived, true)}</div>` : ''}`;
}

// ---------- Mudanças de preço do fornecedor (na comparação) ----------

function priceChangesCard(changes) {
  if (!changes.length) return '';
  return html`<div class="card" id="mudancas"><h2>Preços mudados pelos fornecedores <span class="mute">· ${changes.length}</span></h2>
    <ul class="plain">${changes.map((c) => html`<li><b>${c.supplier_name}</b> · ${c.item_name}:
      ${c.new_cents == null ? html`tirou o preço de ${R(c.old_cents)}` : html`${R(c.old_cents)} → <b class="${c.new_cents > c.old_cents ? 'up' : 'down'}">${R(c.new_cents)}</b>`}
      <span class="mute small">${fmtDateTime(c.changed_at)}</span></li>`)}</ul>
    <p class="hint">Aparece quando o fornecedor muda um preço depois de já ter respondido. A comparação acima já usa o preço novo.</p></div>`;
}

module.exports = {
  itemNotesBox, saveTemplateForm, templatesPage, supplierBalancePage, businessDaysForm, LOSS_REASONS, lossesPage,
  stockCountPage, stockCountDetail, inflationPage, abcPage, pendingInvoicesPage, priceChangesCard, UNITS,
};
