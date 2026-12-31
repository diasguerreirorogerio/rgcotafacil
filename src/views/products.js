'use strict';

// Lista de produtos e painel de economia.

const { html } = require('./html');
const { formatBRL: R, formatQtyNumber, centsToInput, UNITS } = require('../core/money');
const { monthName, shiftMonth } = require('../core/dates');
const { groupByCategory } = require('../core/categories');
const { plural, fmtDate, options, searchBar, pagerNav } = require('./helpers');
const { href } = require('../core/paging');

function productsPage({ products, categories = [], inactive = [], saved = null, q = '', low = false, pager = null, total = products.length, lowCount = 0 }) {
  const here = (n) => href('/produtos', { q, so: low ? 'acabando' : '', pagina: n > 1 ? n : '' });
  const volta = here(pager ? pager.page : 1).split('?')[1] || '';
  const row = (p) => html`<form method="post" action="/produtos/${p.id}" class="row prodrow withcat" data-guard>
    ${volta ? html`<input type="hidden" name="volta" value="${volta}">` : ''}
    <input class="nm" name="name" value="${p.name}" aria-label="Produto" required maxlength="120">
    <input class="cat" name="category" value="${p.category || ''}" list="cats" maxlength="40" placeholder="Categoria" aria-label="Categoria de ${p.name}">
    <input name="qty" inputmode="decimal" value="${formatQtyNumber(p.qty)}" aria-label="Quantidade de costume de ${p.name}">
    <select name="unit" aria-label="Unidade de ${p.name}">${options(UNITS, p.unit)}</select>
    <div class="acts"><button class="sm ghost" type="submit">Salvar</button>
      <button class="sm ghost" type="submit" formaction="/produtos/${p.id}/excluir" formnovalidate data-confirm="Tirar ${p.name} da lista de produtos? O estoque e os preços anotados nele somem." aria-label="Tirar ${p.name} da lista">Tirar</button>
      <button class="sm ghost" type="submit" formaction="/produtos/${p.id}/fora-de-linha" formnovalidate aria-label="Marcar ${p.name} como fora de linha">Fora de linha</button></div>
    <div class="stockrow">
      <label>Código de barras<input name="barcode" inputmode="numeric" pattern="[0-9]{8,14}" maxlength="14" value="${p.barcode || ''}" aria-label="Código de barras de ${p.name}"></label>
      <label>Estoque agora<input name="stock_qty" inputmode="decimal" value="${p.stock_qty == null ? '' : formatQtyNumber(p.stock_qty)}" placeholder="não controla" aria-label="Estoque de ${p.name}"></label>
      <label>Estoque mínimo<input name="min_qty" inputmode="decimal" value="${p.min_qty == null ? '' : formatQtyNumber(p.min_qty)}" placeholder="não controla" aria-label="Estoque mínimo de ${p.name}"></label>
      ${p.stock_qty != null && p.min_qty != null && p.stock_qty <= p.min_qty ? html`<span class="badge warn">acabando</span>` : ''}
    </div>
    <div class="stockrow">
      <label>Preço-alvo de compra (R$)<input name="target" inputmode="decimal" value="${centsToInput(p.target_cents)}" placeholder="sem alvo" aria-label="Preço-alvo de compra de ${p.name}"></label>
      <label>Preço de venda (R$)<input name="sale" inputmode="decimal" value="${centsToInput(p.sale_cents)}" placeholder="sem preço" aria-label="Preço de venda de ${p.name}"></label>
    </div>
  </form>`;
  return html`<div class="top"><div><h1>Produtos</h1>
    <p class="mute">Tudo o que você já pôs numa cotação fica aqui. Na lista de uma cotação, é só marcar os produtos em vez de digitar de novo.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos/importar">Importar planilha</a><a class="btn sm ghost" href="/produtos.csv">Baixar em planilha (CSV)</a><a class="btn sm ghost" href="/repetidos/produtos">Repetidos</a><a class="btn sm ghost" href="/validades">Validades</a>
      <a class="btn sm ghost" href="/contagem">Contagem de estoque</a><a class="btn sm ghost" href="/perdas">Perdas e quebras</a>
      <a class="btn sm ghost" href="/valor-estoque">Valor do estoque</a><a class="btn sm ghost" href="/antes-do-aumento">Antes do aumento</a>
      <a class="btn sm ghost" href="/produtos/preferidos">Fornecedor preferido</a><a class="btn sm ghost" href="/produtos/validade-minima">Validade mínima</a>
      <a class="btn sm ghost" href="/concorrencia">Preço da concorrência</a><a class="btn sm ghost" href="/ofertas">Ofertas</a>
      <a class="btn sm ghost" href="/produtos/marcas">Marcas não aceitas</a><a class="btn sm ghost" href="/previsao-gasto">Previsão de gasto</a>
      <a class="btn sm ghost" href="/produtos/embalagem">Embalagem e medida</a><a class="btn sm ghost" href="/cobertura">Cobertura do estoque</a>
      <a class="btn sm ghost" href="/minimo-sugerido">Mínimo sugerido</a><a class="btn sm ghost" href="/fichas">Fichas técnicas</a><a class="btn sm ghost" href="/produtos/substitutos">Substitutos</a><a class="btn sm ghost" href="/procuras">Procura sem estoque</a>
      <a class="btn sm ghost" href="/tabela-clientes">Tabela para clientes</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  <div class="grid2">
    <div class="card">
      ${total > 10 || q || low ? searchBar({
        action: '/produtos', q, label: 'Buscar produto, categoria ou código de barras', active: !!q || low,
        extra: lowCount || low ? html`<label class="check"><input type="checkbox" name="so" value="acabando"${low ? html` checked` : ''}> Só os que estão acabando (${lowCount})</label>` : '',
      }) : ''}
      ${!products.length && total ? html`<div class="empty"><h2>Nenhum produto encontrado</h2><p class="mute">Tente outra palavra.</p></div>`
        : products.length ? html`<div class="rhd withcat prodhd"><span>Produto</span><span>Categoria</span><span>Qtd de costume</span><span>Unidade</span><span></span></div>
        ${groupByCategory(products).map((g) => html`${g.label ? html`<p class="grp">${g.label}</p>` : ''}${g.rows.map(row)}`)}
        ${pagerNav(pager, here)}
        <p class="hint">Tirar da lista não mexe nas cotações nem no histórico. A categoria agrupa a lista, a comparação e os relatórios.</p>
        <p class="hint">O preço-alvo é o máximo que você quer pagar: a comparação avisa quando o preço escolhido passa dele. O preço de venda serve para a margem em <a href="/precos-venda">Preços de venda</a> e para as etiquetas.</p>
        <p class="hint">Estoque é opcional. Com estoque e mínimo preenchidos, a entrega conferida soma no estoque e o produto aparece em <a href="/reposicao">Reposição</a> quando chega no mínimo. Sem eles, a reposição usa o ritmo das suas compras.</p>`
        : html`<div class="empty"><h2>Nenhum produto ainda</h2><p class="mute">Os produtos entram aqui quando você monta uma cotação.</p></div>`}
      ${inactive.length ? html`<details class="pick" id="fora-de-linha"><summary>Fora de linha (${inactive.length})</summary>
        <p class="hint">Produtos que você parou de comprar. Eles não aparecem para pôr na cotação, nem em Reposição, Preços de venda e Lista de faltas. O histórico continua igual.</p>
        <ul class="qlist">${inactive.map((p) => html`<li class="qrow"><b>${p.name}</b><span class="mute">${p.category || 'Sem categoria'} · desde ${fmtDate(p.inactive_at)}</span>
          <form method="post" action="/produtos/${p.id}/fora-de-linha"><button class="sm ghost" type="submit">Voltar a comprar</button></form></li>`)}</ul>
      </details>` : ''}
    </div>
    <aside class="card"><h2>Novo produto</h2>
      <form method="post" action="/produtos" class="stackform">
        <label>Produto<input name="name" required maxlength="120" placeholder="Ex.: Café 500 g"></label>
        <label>Categoria<input name="category" list="cats" maxlength="40" placeholder="Ex.: Mercearia"></label>
        <div class="two">
          <label>Qtd de costume<input name="qty" inputmode="decimal" value="1"></label>
          <label>Unidade<select name="unit">${options(UNITS, 'unidade')}</select></label>
        </div>
        <button class="pri" type="submit">Adicionar</button>
      </form>
      <datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist></aside>
  </div>`;
}

function savingsPage({ month, current, summary, months }) {
  const prev = shiftMonth(month, -1);
  const next = month < current ? shiftMonth(month, 1) : null;
  const max = Math.max(1, ...months.map((m) => Math.abs(m.saved)));
  const head = html`<div class="top"><div><h1>Economia</h1>
    <p class="mute">Quanto você deixou de gastar escolhendo os preços, nas cotações encerradas em cada mês.</p></div>
    <nav class="acts end" aria-label="Mês">
      <a class="btn sm ghost" href="/economia?mes=${prev}">← ${monthName(prev)}</a>
      ${next ? html`<a class="btn sm ghost" href="/economia?mes=${next}">${monthName(next)} →</a>` : ''}
    </nav></div>`;
  if (!summary.quotes.length) {
    return html`${head}<div class="card empty"><h2>Nenhuma cotação encerrada em ${monthName(month)}</h2>
      <p class="mute">A economia é calculada quando você encerra uma cotação.</p><a class="btn" href="/cotacoes">Ir para as cotações</a></div>
      ${historyCard(months, max)}`;
  }
  return html`${head}
  <div class="kpis">
    <div class="card"><span class="lab">Economia em ${monthName(month)}</span><b class="big">${R(summary.saved)}</b>
      <span class="mute small">comparado com a média dos preços cotados</span></div>
    <div class="card"><span class="lab">Comparado com o preço mais alto</span><b class="big">${R(summary.vsMax)}</b>
      <span class="mute small">se tivesse comprado sempre do mais caro</span></div>
    <div class="card"><span class="lab">Total comprado</span><b class="big">${R(summary.paid)}</b>
      <span class="mute small">${plural(summary.quotes.length, 'cotação encerrada', 'cotações encerradas')}</span></div>
  </div>
  <div class="card"><h2>Por cotação</h2>
    <div class="scroll"><table class="stack"><thead><tr><th>Cotação</th><th>Encerrada em</th><th class="n">Comprado</th><th class="n">Economia</th></tr></thead>
      <tbody>${summary.quotes.map((q) => html`<tr>
        <td data-l="Cotação">${q.id ? html`<a href="/cotacoes/${q.id}/comparacao">${q.title}</a>` : q.title}</td>
        <td data-l="Encerrada em">${fmtDate(q.closedAt)}</td>
        <td class="n" data-l="Comprado">${R(q.paid)}</td>
        <td class="n" data-l="Economia"><span class="${q.saved > 0 ? 'down' : q.saved < 0 ? 'up' : ''}">${R(q.saved)}</span></td></tr>`)}</tbody></table></div>
    <p class="hint">Para cada item com duas ofertas ou mais: a média dos preços cotados menos o preço que você escolheu, vezes a quantidade.
      Item com um fornecedor só não entra na conta. Valor negativo quer dizer que você escolheu um preço acima da média (por prazo ou confiança, por exemplo).</p>
  </div>
  ${historyCard(months, max)}`;
}

function historyCard(months, max) {
  return html`<div class="card"><h2>Últimos 6 meses</h2><div class="bars">
    ${months.map((m) => html`<div class="bar${m.saved > 0 ? ' me' : ''}"><span><a href="/economia?mes=${m.month}">${monthName(m.month)}</a></span>
      <i data-w="${(Math.max(m.saved, 0) / max * 100).toFixed(1)}"></i><b>${R(m.saved)}</b></div>`)}
  </div></div>`;
}

module.exports = { productsPage, savingsPage };
