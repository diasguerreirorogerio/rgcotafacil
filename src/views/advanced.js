'use strict';

// Telas das funções avançadas: relatórios, lojas, atividade, recorrências e notas fiscais.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput, UNITS } = require('../core/money');
const { monthName } = require('../core/dates');
const { describeRule } = require('../core/recurrence');
const { formatDoc } = require('../core/nfe');
const { ACTION_TEXT } = require('../activity');
const { plural, fmtDate, fmtDateTime, options, errorBox, pagerNav } = require('./helpers');
const { storeDeliveryForm } = require('./loja');

const histLink = (key) => `/historico/produto?k=${encodeURIComponent(key)}`;
const pct = (n) => `${String(n).replace('.', ',')}%`;

function forbiddenPage(msg) {
  return html`<div class="card empty"><h1>Sem permissão</h1><p class="mute">${msg}</p><a class="btn" href="/cotacoes">Voltar às cotações</a></div>`;
}

// ---------- Relatórios ----------

// Colunas em SVG: gasto de cada mês.
function monthChart(months) {
  const W = 640; const H = 200; const P = { l: 8, r: 8, t: 22, b: 26 };
  const max = Math.max(1, ...months.map((m) => m.total));
  const slot = (W - P.l - P.r) / months.length;
  const bw = Math.min(46, slot * 0.62);
  const cols = months.map((m, i) => {
    const h = Math.round((m.total / max) * (H - P.t - P.b));
    const x = P.l + i * slot + (slot - bw) / 2;
    const y = H - P.b - h;
    return html`<g><rect class="col" x="${x.toFixed(1)}" y="${y}" width="${bw.toFixed(1)}" height="${Math.max(h, m.total ? 2 : 0)}" rx="3"><title>${monthName(m.month)}: ${R(m.total)}</title></rect>
      ${m.total ? html`<text class="tick" x="${(x + bw / 2).toFixed(1)}" y="${y - 6}" text-anchor="middle">${R(m.total).replace(/,\d\d$/, '')}</text>` : ''}
      <text class="tick" x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${monthName(m.month).slice(0, 3)}</text></g>`;
  });
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gasto por mês">
    <line class="axis" x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}"/>${cols}</svg></figure>`;
}

function shareBars(list, { label = (x) => x.name } = {}) {
  const max = Math.max(1, ...list.map((x) => x.total));
  return html`<div class="bars">${list.map((x, i) => html`<div class="bar${i === 0 ? ' me' : ''}"><span>${label(x)}</span>
    <i data-w="${(x.total / max * 100).toFixed(1)}"></i><b>${R(x.total)}${x.share != null ? html` <small class="mute">${pct(x.share)}</small>` : ''}</b></div>`)}</div>`;
}

function reportsPage({ span, store, stores, months, suppliers, products, categories, total }) {
  const q = (o) => {
    const p = new URLSearchParams();
    if ((o.meses ?? span) === 12) p.set('meses', '12');
    const lj = o.loja === undefined ? (store && store.id) : o.loja;
    if (lj) p.set('loja', lj);
    const s = p.toString();
    return `/relatorios${s ? `?${s}` : ''}`;
  };
  const head = html`<div class="top"><div><h1>Relatórios</h1>
    <p class="mute">O que você comprou${store ? ` na loja ${store.name}` : ''} nos últimos ${span} meses: cotações encerradas e notas fiscais importadas.</p></div>
    <nav class="acts end" aria-label="Período">
      <a class="btn sm ${span === 6 ? '' : 'ghost'}" href="${q({ meses: 6 })}">6 meses</a>
      <a class="btn sm ${span === 12 ? '' : 'ghost'}" href="${q({ meses: 12 })}">12 meses</a>
      <a class="btn sm ghost" href="/inflacao">Inflação da loja</a>
      <a class="btn sm ghost" href="/curva-abc">Curva ABC</a>
      <a class="btn sm ghost" href="/indicadores">Indicadores</a>
      <a class="btn sm ghost" href="/acima-do-menor">Acima do menor preço</a>
      <a class="btn sm ghost" href="/compras-vendas">Compras sobre vendas</a>
      <a class="btn sm ghost" href="/ponto-equilibrio">Ponto de equilíbrio</a>
      <a class="btn sm ghost" href="/compras-lojas">Compras por loja</a>
      <a class="btn sm ghost" href="/reajuste-fornecedores">Reajuste por fornecedor</a>
      <a class="btn sm ghost" href="/perdas/fornecedores">Perdas por fornecedor</a>
    </nav></div>
  ${stores.length > 1 ? html`<nav class="tabs" aria-label="Loja"><a href="${q({ loja: null })}"${!store ? html` aria-current="page"` : ''}>Todas as lojas</a>
    ${stores.map((st) => html`<a href="${q({ loja: st.id })}"${store && store.id === st.id ? html` aria-current="page"` : ''}>${st.name}</a>`)}</nav>` : ''}`;
  if (!total) {
    return html`${head}<div class="card empty"><h2>Nenhuma compra no período</h2>
      <p class="mute">As compras entram aqui quando você encerra uma cotação ou importa uma nota fiscal.</p>
      <div class="acts"><a class="btn" href="/cotacoes">Ir para as cotações</a><a class="btn ghost" href="/notas">Importar nota fiscal</a></div></div>`;
  }
  const avg = Math.round(total / months.length);
  return html`${head}
  <div class="kpis">
    <div class="card"><span class="lab">Total comprado</span><b class="big">${R(total)}</b><span class="mute small">em ${span} meses</span></div>
    <div class="card"><span class="lab">Média por mês</span><b class="big">${R(avg)}</b><span class="mute small">${suppliers.length} ${suppliers.length === 1 ? 'fornecedor' : 'fornecedores'}</span></div>
  </div>
  <div class="card"><h2>Gasto por mês</h2>${monthChart(months)}</div>
  <div class="grid2">
    <div class="card"><h2>Por fornecedor</h2>${shareBars(suppliers.slice(0, 12))}
      ${suppliers.length > 12 ? html`<p class="hint">Mais ${suppliers.length - 12} fornecedores com valores menores.</p>` : ''}</div>
    <div class="card"><h2>Por categoria</h2>${shareBars(categories)}
      <p class="hint">A categoria de cada produto fica em <a href="/produtos">Produtos</a>.</p></div>
  </div>
  <div class="card"><h2>Produtos em que você mais gastou</h2>
    <div class="scroll"><table class="stack"><thead><tr><th>Produto</th><th class="n">Quantidade</th><th class="n">Preço médio</th><th class="n">Total</th></tr></thead>
      <tbody>${products.map((p) => html`<tr><td data-l="Produto"><a href="${histLink(p.key)}">${p.name}</a></td>
        <td class="n" data-l="Quantidade">${formatQty(p.qty, p.unit)}</td><td class="n" data-l="Preço médio">${R(p.avg)}</td><td class="n" data-l="Total"><b>${R(p.total)}</b></td></tr>`)}</tbody></table></div>
    <p class="hint"><a href="/relatorios.csv${span === 12 ? '?meses=12' : ''}">Baixar as compras do período em planilha (CSV)</a> · <a href="/orcamento">Orçamento por categoria</a></p>
  </div>`;
}

// ---------- Lojas ----------

function storesPage({ stores, account, limit, proLabel, error, value = '', errorStore = null }) {
  const full = limit != null && stores.length >= limit;
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Lojas</h1>
    <p class="mute">Cada loja (filial) tem as próprias cotações e pedidos. Produtos, fornecedores e o plano são da conta toda.
    ${limit == null ? 'Seu plano não tem limite de lojas.' : `O plano ${account.limits.label} permite ${plural(limit, 'loja', 'lojas')}.`}</p></div></div>
  ${error && !errorStore ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Suas lojas</h2>
      ${stores.map((st, i) => html`<div class="sup"><form method="post" action="/lojas/${st.id}" class="inline">
          <label class="grow">${i === 0 ? 'Loja principal' : `Loja ${i + 1}`}<input name="name" value="${st.name}" required maxlength="80"></label>
          <button class="ghost" type="submit">Salvar</button></form>
        <p class="mute small">${plural(st.quotes, 'cotação', 'cotações')}${st.members ? ` · ${plural(st.members, 'pessoa da equipe só desta loja', 'pessoas da equipe só desta loja')}` : ''}
          ${st.allowed ? '' : html` · <b class="up">fora do limite do plano: só para consulta</b>`}</p>
        ${storeDeliveryForm(st, { error: errorStore === st.id ? error : null })}
        ${i > 0 && !st.quotes && !st.members ? html`<form method="post" action="/lojas/${st.id}/excluir" data-confirm="Excluir a loja ${st.name}?"><button class="sm ghost danger" type="submit">Excluir loja</button></form>` : ''}
      </div>`)}
    </div>
    <aside class="card"><h2>Nova loja</h2>
      ${full ? html`<p class="mute">${limit === 1 ? `O plano ${account.limits.label} tem uma loja só.` : `Você já tem as ${limit} lojas do plano.`}</p>
        ${account.planId !== 'pro' && account.plansEnabled ? html`<a class="btn pri" href="/planos">Ver o plano ${proLabel}</a>` : ''}`
        : html`<form method="post" action="/lojas" class="stackform">
          <label>Nome da loja<input name="name" required maxlength="80" value="${value}" placeholder="Ex.: Filial Centro"></label>
          <button class="pri" type="submit">Criar loja</button></form>`}
      <p class="hint">As cotações do mês do plano contam todas as lojas juntas. Na equipe, cada pessoa pode ver todas as lojas ou só uma.</p>
    </aside>
  </div>`;
}

// ---------- Atividade ----------

function activityList(list, { multiStore = false, showQuote = true } = {}) {
  if (!list.length) return html`<p class="mute">Nada registrado ainda.</p>`;
  return html`<ul class="plain log">${list.map((a) => html`<li><span class="mute small">${fmtDateTime(a.created_at)}</span>
    <span><b>${a.user_name}</b> ${ACTION_TEXT[a.action] || a.action}${a.detail ? html`: ${a.detail}` : ''}
    ${showQuote && a.quote_id && a.quote_title ? html` · <a href="/cotacoes/${a.quote_id}">${a.quote_title}</a>` : ''}
    ${multiStore && a.store_name ? html` <span class="mute small">(${a.store_name})</span>` : ''}</span></li>`)}</ul>`;
}

function activityPage({ list, multiStore, people = [], who = null, pager = null }) {
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Atividade</h1>
    <p class="mute">Quem fez o quê nas cotações, pedidos, lojas e equipe. As ações mais recentes vêm primeiro.</p></div></div>
  ${people.length > 1 ? html`<form method="get" action="/atividade" class="inline"><label class="grow">Pessoa
    <select name="pessoa"><option value="">Todas</option>${people.map((p) => html`<option value="${p.id}"${who && who.id === p.id ? html` selected` : ''}>${p.name}</option>`)}</select></label>
    <button class="ghost" type="submit">Filtrar</button></form>` : ''}
  <p><a href="/atividade.csv${who ? `?pessoa=${who.id}` : ''}">Baixar em planilha (CSV)</a></p>
  <div class="card">${activityList(list, { multiStore })}
    ${pagerNav(pager, (n) => `/atividade?${who ? `pessoa=${who.id}&` : ''}pagina=${n}`, ['Mais recentes', 'Mais antigas'])}</div>`;
}

// ---------- Cotações recorrentes ----------

function recurrencesPage({ list, multiStore }) {
  return html`<div class="top"><div><a class="lab" href="/cotacoes">← Cotações</a><h1>Cotações recorrentes</h1>
    <p class="mute">A mesma lista repetida toda semana ou todo mês. No dia marcado, a cotação nova aparece pronta na lista, com os links dos fornecedores.
    Nada é mandado sozinho: você confere e envia pelo WhatsApp.</p></div></div>
  ${list.length ? html`<div class="card">${list.map((r) => html`<div class="sup">
      <div class="t"><div><b>${r.title}</b>${multiStore && r.store_name ? html` <span class="mute small">(${r.store_name})</span>` : ''}
        <div class="mute small">${describeRule(r)}${r.with_suppliers ? ', com os mesmos fornecedores' : ', sem fornecedores'}</div></div>
        <span class="badge${r.active ? ' ok' : ''}">${r.active ? 'Ligada' : 'Pausada'}</span></div>
      <p class="mute small">${r.active ? html`Próxima: <b>${fmtDateTime(r.next_run_at)}</b>` : 'Pausada.'}
        ${r.last_quote_id && r.last_title ? html` · Última: <a href="/cotacoes/${r.last_quote_id}">${r.last_title}</a>` : ''}</p>
      ${r.last_error ? html`<p class="error">Na última vez a cotação não foi criada: ${r.last_error}</p>` : ''}
      <div class="acts">
        <form method="post" action="/recorrencias/${r.id}/${r.active ? 'pausar' : 'retomar'}"><button class="sm ghost" type="submit">${r.active ? 'Pausar' : 'Retomar'}</button></form>
        <form method="post" action="/recorrencias/${r.id}/apagar" data-confirm="Apagar a repetição de “${r.title}”? As cotações já criadas continuam."><button class="sm ghost danger" type="submit">Apagar</button></form>
      </div></div>`)}</div>`
    : html`<div class="card empty"><h2>Nenhuma cotação recorrente</h2>
      <p class="mute">Abra uma cotação e use “Repetir automaticamente”, embaixo da lista de itens.</p><a class="btn" href="/cotacoes">Ir para as cotações</a></div>`}`;
}

// ---------- Notas fiscais ----------

function notesPage({ list, multiStore, error, pendingCount = 0 }) {
  return html`<div class="top"><div><a class="lab" href="/historico">← Histórico</a><h1>Notas fiscais de compra</h1>
    <p class="mute">Importe o XML da NF-e que o fornecedor mandou. Os preços pagos entram no histórico e nos relatórios, mesmo das compras feitas fora de uma cotação.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/pedidos-sem-nota">Pedidos sem nota${pendingCount ? html` <em class="dot" aria-label="${plural(pendingCount, 'pedido sem nota', 'pedidos sem nota')}">${pendingCount}</em>` : ''}</a></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Notas importadas</h2>
      ${list.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Nota</th><th>Fornecedor</th><th>Emissão</th><th class="n">Total</th></tr></thead>
        <tbody>${list.map((n) => html`<tr><td data-l="Nota"><a href="/notas/${n.id}">Nº ${n.number}</a><br><span class="mute small">${plural(n.lines, 'preço', 'preços')}${multiStore && n.store_name ? ` · ${n.store_name}` : ''}</span></td>
          <td data-l="Fornecedor">${n.supplier_name}</td><td data-l="Emissão">${fmtDate(n.issued_at)}</td><td class="n" data-l="Total">${R(n.total_cents)}</td></tr>`)}</tbody></table></div>`
        : html`<p class="mute">Nenhuma nota importada ainda.</p>`}
    </div>
    <aside class="card"><h2>Importar nota</h2>
      <form method="post" action="/notas" class="stackform">
        <label>Arquivo XML da NF-e<input type="file" accept=".xml,text/xml,application/xml" data-b64="xml_b64" data-max="2500000"
          data-too-big="Este arquivo é grande demais para ser o XML de uma nota fiscal."></label>
        <input type="hidden" name="xml_b64">
        <details><summary>Ou colar o conteúdo do XML</summary><label class="sr">Conteúdo do XML<textarea name="xml" rows="5" maxlength="2500000"></textarea></label></details>
        <button class="pri" type="submit">Ler a nota</button>
      </form>
      <p class="hint">Antes de gravar, você confere cada item e diz a qual produto da sua lista ele corresponde.</p>
    </aside>
  </div>`;
}

function notePreview({ imp, lines, products, suppliers, supplierMatch, categories }) {
  const prodOptions = (sel) => products.map((p) => html`<option value="${p.id}"${sel && sel.id === p.id ? html` selected` : ''}>${p.name} (${p.unit})</option>`);
  return html`<div class="top"><div><a class="lab" href="/notas">← Notas fiscais</a><h1>Conferir nota nº ${imp.number}</h1>
    <p class="mute">${imp.supplier_name}${imp.supplier_doc ? ` · ${formatDoc(imp.supplier_doc)}` : ''} · emitida em ${fmtDate(imp.issued_at)} · total ${R(imp.total_cents)}</p></div></div>
  <form method="post" action="/notas/${imp.id}/importar">
    <div class="card"><h2>Fornecedor</h2>
      <div class="two">
        <label>Fornecedor cadastrado<select name="supplier_id"><option value="">Cadastrar como novo fornecedor</option>
          ${suppliers.map((s) => html`<option value="${s.id}"${supplierMatch && supplierMatch.id === s.id ? html` selected` : ''}>${s.name}</option>`)}</select></label>
        <label>Nome do novo fornecedor<input name="supplier_name" value="${imp.supplier_name}" maxlength="80"></label>
      </div>
    </div>
    <div class="card"><h2>Itens da nota</h2>
      <p class="mute">Para cada item, escolha o produto da sua lista (o nome da nota costuma ser diferente), cadastre como produto novo ou ignore.
        O preço é por unidade da nota, já com desconto. Confira se a unidade da nota é a mesma do produto.</p>
      <datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist>
      ${lines.map((l, i) => html`<fieldset class="nfl">
        <legend>${l.name}</legend>
        <p class="mute small">${formatQtyNumber(l.qty)} ${l.unitRaw || l.unit} × ${R(l.unitCents)} = ${R(l.totalCents)}${l.code ? ` · código ${l.code}` : ''}</p>
        <div class="two">
          <label>Produto<select name="l[l${i}][acao]">
            <option value="novo"${l.suggestion ? '' : html` selected`}>Cadastrar como produto novo</option>
            <option value="ignorar">Ignorar este item</option>
            ${products.length ? html`<optgroup label="Produtos da sua lista">${prodOptions(l.suggestion)}</optgroup>` : ''}
          </select></label>
          <label>Preço pago por unidade (R$)<input name="l[l${i}][preco]" inputmode="decimal" value="${centsToInput(l.priceCents ?? l.unitCents)}"></label>
        </div>
        <details><summary>Se for produto novo</summary><div class="two">
          <label>Nome<input name="l[l${i}][nome]" value="${l.name}" maxlength="120"></label>
          <label>Unidade<select name="l[l${i}][unidade]">${options(UNITS, l.unit)}</select></label>
          <label>Categoria<input name="l[l${i}][categoria]" list="cats" maxlength="40"></label>
        </div></details>
      </fieldset>`)}
      <div class="acts end"><button class="pri" type="submit">Gravar no histórico</button></div>
    </div>
  </form>
  <form method="post" action="/notas/${imp.id}/excluir"><button class="sm ghost" type="submit">Descartar esta leitura</button></form>`;
}

function noteDone({ imp, rows }) {
  return html`<div class="top"><div><a class="lab" href="/notas">← Notas fiscais</a><h1>Nota nº ${imp.number}</h1>
    <p class="mute">${imp.supplier_name} · emitida em ${fmtDate(imp.issued_at)} · total ${R(imp.total_cents)} · importada em ${fmtDateTime(imp.imported_at)}</p></div></div>
  <div class="card"><h2>Preços que entraram no histórico</h2>
    ${rows.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Produto</th><th class="n">Quantidade</th><th class="n">Preço</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr><td data-l="Produto"><a href="${histLink(r.item_key)}">${r.item_name}</a></td>
        <td class="n" data-l="Quantidade">${formatQty(r.qty, r.unit)}</td><td class="n" data-l="Preço">${R(r.price_cents)}</td></tr>`)}</tbody></table></div>`
      : html`<p class="mute">Todos os itens foram ignorados.</p>`}
    <form method="post" action="/notas/${imp.id}/excluir" data-confirm="Desfazer a importação? Os preços desta nota saem do histórico.">
      <button class="ghost danger" type="submit">Desfazer importação</button></form>
  </div>`;
}

module.exports = {
  forbiddenPage, reportsPage, storesPage, activityList, activityPage, recurrencesPage, notesPage, notePreview, noteDone,
};
