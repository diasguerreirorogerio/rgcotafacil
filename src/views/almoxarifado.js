'use strict';

// Telas da décima quarta rodada: despesas do caixa, rebaixa por vencimento, endereço dos produtos, cestas e kits, contas
// repetidas, fornecedor suspenso, contagem rotativa, desconto por quantidade, extrato para o fornecedor e fornecedores parados.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { EXPENSE_CATEGORIES, EXPENSE_METHODS } = require('../core/stockroom');
const { waLink } = require('../core/whatsapp');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthText = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const qtyInput = (n) => (n == null ? '' : num(Math.round(n * 1000) / 1000));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const daysText = (n) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : `em ${n} dias`);

// ---------- 1. Despesas do caixa ----------

function expensesPage({ summary, list, today, canEdit, canNote, saved, error }) {
  const [current, ...closed] = summary.months;
  return html`<div class="top"><div><h1>Despesas do caixa</h1>
    <p class="mute">O gelo, o gás, o produto de limpeza, o lanche do entregador: os gastos pequenos que saem do caixa e não viram conta a pagar.
      Anote na hora e veja quanto eles somam no mês.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canNote ? html`<form method="post" action="/despesas" class="card stackform"><h2>Anotar despesa</h2>
    <div class="grid2"><label>O que foi<input name="description" maxlength="80" required placeholder="Gelo para o freezer"></label>
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" required placeholder="0,00"></label>
      <label>Categoria<select name="category">${EXPENSE_CATEGORIES.map((c) => html`<option>${c}</option>`)}</select></label>
      <label>Pago com<select name="method">${Object.entries(EXPENSE_METHODS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      <label>Dia<input type="date" name="spent_on" value="${today}" max="${today}"></label></div>
    <button class="pri" type="submit">Anotar</button></form>`
    : canEdit ? html`<p class="hint">Para anotar, escolha uma loja.</p>` : readOnly}
  <div class="card"><h2>Este mês: ${R(current.total)}</h2>
    <p class="mute">${current.count ? plural(current.count, 'despesa', 'despesas') : 'Nenhuma despesa anotada neste mês.'}${summary.avg != null ? ` A média dos meses anteriores é ${R(summary.avg)}.` : ''}</p>
    ${summary.cats.length ? html`<table class="stack"><thead><tr><th>Categoria</th><th>${monthText(current.month)}</th>${closed.map((m) => html`<th>${monthText(m.month)}</th>`)}</tr></thead><tbody>
      ${summary.cats.map((c) => html`<tr><td data-l="Categoria"><b>${c}</b></td><td data-l="${monthText(current.month)}">${current.byCat[c] ? R(current.byCat[c]) : '—'}</td>
        ${closed.map((m) => html`<td data-l="${monthText(m.month)}">${m.byCat[c] ? R(m.byCat[c]) : '—'}</td>`)}</tr>`)}
      <tr><td data-l="Total"><b>Total</b></td><td data-l="${monthText(current.month)}"><b>${R(current.total)}</b></td>${closed.map((m) => html`<td data-l="${monthText(m.month)}"><b>${R(m.total)}</b></td>`)}</tr>
    </tbody></table>
    ${current.byMethod.dinheiro ? html`<p class="hint">Saíram ${R(current.byMethod.dinheiro)} em dinheiro do caixa neste mês. Confira com o fechamento do caixa.</p>` : ''}` : ''}</div>
  ${list.length ? html`<div class="card"><h2>Anotadas neste mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Despesa</th><th>Valor</th><th></th></tr></thead><tbody>
    ${list.map((e) => html`<tr><td data-l="Dia">${shortDay(e.spent_on)}</td>
      <td data-l="Despesa"><b>${e.description}</b><br><span class="mute small">${e.category} · ${EXPENSE_METHODS[e.method] || e.method}${e.created_by ? ` · ${e.created_by}` : ''}</span></td>
      <td data-l="Valor">${R(e.amount_cents)}</td>
      <td>${canEdit ? html`<form method="post" action="/despesas/${e.id}/apagar" data-confirm="Apagar esta despesa?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</td></tr>`)}
  </tbody></table></div>` : ''}`;
}

// ---------- 2. Rebaixa por vencimento ----------

function markdownPage({ rows, promos, canPromo, saved, error }) {
  const withPrice = rows.filter((r) => r.md);
  const atRisk = rows.reduce((t, r) => t + (r.atRisk || 0), 0);
  return html`<div class="top"><div><h1>Rebaixa por vencimento</h1>
    <p class="mute">Os lotes que vencem nos próximos 15 dias, com um preço sugerido para vender antes de perder: 10% com até 15 dias, 20% com até 10,
      30% com até 5 e 50% com até 2. Até 2 dias antes, o preço não desce abaixo do custo. Nos últimos 2 dias, vender barato ainda perde menos do que jogar fora.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/validades">Validades</a><a class="btn sm ghost" href="/ofertas">Ofertas da loja</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${rows.length ? html`<div class="card"><p class="mute">${plural(rows.length, 'lote vence', 'lotes vencem')} em até 15 dias${atRisk ? `, com ${R(atRisk)} de custo em jogo` : ''}.
      ${withPrice.length < rows.length ? ` ${plural(rows.length - withPrice.length, 'lote está', 'lotes estão')} sem preço sugerido porque o produto não tem preço de venda.` : ''}</p>
    <table class="stack"><thead><tr><th>Produto</th><th>Vence</th><th>Preço</th><th>Sugerido</th><th></th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Produto"><b>${r.product ? r.product.name : r.lot.name}</b><br><span class="mute small">${qtyText(r.saleQty)} ${r.product && Number(r.product.pack_qty) > 1 ? 'unidades' : r.lot.unit}${r.atRisk ? ` · custo ${R(r.atRisk)}` : ''}</span></td>
      <td data-l="Vence"><span class="badge${r.left <= 2 ? ' warn' : r.left <= 5 ? ' new' : ''}">${daysText(r.left)}</span><br><span class="mute small">${brDay(r.lot.expires_on)}</span></td>
      <td data-l="Preço">${r.sale ? R(r.sale) : html`<span class="mute small">sem preço de venda</span>`}</td>
      <td data-l="Sugerido">${r.md ? html`<b>${R(r.md.price)}</b> <span class="mute small">−${num(r.md.realPct)}%</span>${r.md.floored ? html`<br><span class="mute small">parou no custo</span>` : ''}${r.md.belowCost ? html`<br><span class="mute small">abaixo do custo</span>` : ''}${r.recover ? html`<br><span class="mute small">vendendo tudo: ${R(r.recover)}</span>` : ''}` : '—'}</td>
      <td>${!r.product ? '' : promos.has(r.product.id) ? html`<span class="badge ok">em oferta</span>`
    : canPromo && r.md ? html`<form method="post" action="/rebaixa/oferta" class="inline"><input type="hidden" name="lot_id" value="${r.lot.id}">
        <input name="price" inputmode="decimal" maxlength="12" value="${centsToInput(r.md.price)}" aria-label="Preço da oferta de ${r.product.name}" size="7">
        <button class="sm" type="submit">Pôr em oferta</button></form>` : ''}</td></tr>`)}
    </tbody></table>
    <p class="hint">“Pôr em oferta” cria uma oferta da loja de hoje até o dia em que o lote vence. Ela aparece nas etiquetas e na tabela de preços para clientes.</p></div>`
    : html`<div class="card"><p class="mute">Nenhum lote vence nos próximos 15 dias. Os lotes são anotados em <a href="/validades">Validades</a>.</p></div>`}`;
}

// ---------- 3. Endereço dos produtos ----------

function locationsPage({ groups, categories, category, canEdit, total, withLocation, saved }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Endereço dos produtos</h1>
    <p class="mute">Onde cada produto fica na loja ou no estoque: corredor, prateleira, câmara fria. Com o endereço anotado, a folha de contagem e
      o roteiro seguem a ordem em que você anda pela loja. ${withLocation} de ${total} produtos têm endereço.</p></div>
    <div class="acts end"><a class="btn sm pri" href="/produtos/enderecos?imprimir=1${category ? `&categoria=${encodeURIComponent(category)}` : ''}">Roteiro para imprimir</a></div></div>
  ${flash(saved)}
  ${categories.length ? html`<p class="acts"><a class="btn sm${category ? ' ghost' : ''}" href="/produtos/enderecos">Todas</a>
    ${categories.map((c) => html`<a class="btn sm${c === category ? '' : ' ghost'}" href="/produtos/enderecos?categoria=${encodeURIComponent(c)}">${c}</a>`)}</p>` : ''}
  ${groups.length ? html`<form method="post" action="/produtos/enderecos" class="card"><input type="hidden" name="categoria" value="${category}">
    <table class="stack"><thead><tr><th>Produto</th><th>Categoria</th><th>Endereço</th></tr></thead><tbody>
    ${groups.flatMap((g) => g.products).map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b> <span class="mute small">${p.unit}</span></td>
      <td data-l="Categoria">${p.category || html`<span class="mute small">sem categoria</span>`}</td>
      <td data-l="Endereço"><input name="loc[p${p.id}]" maxlength="40" value="${p.location || ''}" placeholder="Corredor 2, prateleira B" aria-label="Endereço de ${p.name}"${dis}></td></tr>`)}
    </tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Salvar os endereços</button>` : readOnly}</form>`
    : html`<div class="card"><p class="mute">Nenhum produto ainda.</p></div>`}`;
}

function locationSheet({ groups, shop, today, category }) {
  return html`<p class="noprint"><a href="/produtos/enderecos">← Voltar</a> <button class="pri" type="button" data-print>Imprimir</button></p>
  <div class="card"><h1>${shop}: roteiro da loja</h1><p class="mute">${brDay(today)}${category ? ` · ${category}` : ''}. Anote ao lado de cada produto quanto tem.</p>
    ${groups.map((g) => html`<h2>${g.location || 'Sem endereço'}</h2><table><tbody>${g.products.map((p) => html`<tr><td>${p.name} <span class="mute small">${p.unit}</span></td>
      <td class="num">______</td></tr>`)}</tbody></table>`)}</div>`;
}

// ---------- 4. Cestas e kits ----------

function kitsPage({ kits, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Cestas e kits</h1>
    <p class="mute">Cesta básica, kit churrasco, caixa de presente: junte os produtos, veja quanto a cesta custa pelo último preço pago, o preço sugerido
      pelo seu acréscimo e quanto o cliente economiza contra comprar os itens avulsos. Para montar várias, crie a cotação com tudo somado.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${kits.length ? html`<div class="card"><table class="stack"><thead><tr><th>Cesta</th><th>Custo</th><th>Preço</th><th>Margem</th></tr></thead><tbody>
    ${kits.map((k) => html`<tr><td data-l="Cesta"><a href="/kits/${k.kit.id}"><b>${k.kit.name}</b></a><br><span class="mute small">${plural(k.rows.length, 'produto', 'produtos')}${k.missing ? ` · ${k.missing} sem compra` : ''}</span></td>
      <td data-l="Custo">${k.cost ? R(k.cost) : '—'}</td>
      <td data-l="Preço">${k.price.price ? html`${R(k.price.price)}${k.kit.sale_cents ? '' : html` <span class="mute small">sugerido</span>`}` : '—'}</td>
      <td data-l="Margem">${k.price.belowCost ? html`<b class="up">abaixo do custo</b>` : pctText(k.price.margin)}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhuma cesta ainda.</p></div>`}
  ${canEdit ? html`<form method="post" action="/kits" class="card stackform"><h2>Nova cesta</h2>
    <label>Nome<input name="name" maxlength="80" required placeholder="Cesta básica média"></label>
    <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="200"></label>
    <button class="pri" type="submit">Criar cesta</button></form>` : readOnly}`;
}

function kitPage({ kit, rows, cost, missing, saleSum, saleMissing, price, defaultPct, products, make, purchase, canEdit, canQuote, saved, error }) {
  const dis = canEdit ? '' : ' disabled';
  const inKit = new Set(rows.map((r) => r.product.id));
  return html`<p><a href="/kits">← Cestas e kits</a></p>
  <div class="top"><div><h1>${kit.name}</h1>${kit.note ? html`<p class="mute">${kit.note}</p>` : ''}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="card"><h2>Produtos da cesta</h2>
    ${rows.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Quantidade</th><th>Custo</th><th>Avulso</th><th></th></tr></thead><tbody>
      ${rows.map((r) => html`<tr><td data-l="Produto"><b>${r.product.name}</b></td>
        <td data-l="Quantidade">${qtyText(r.item.qty)} ${Number(r.product.pack_qty) > 1 ? 'un.' : r.product.unit}</td>
        <td data-l="Custo">${r.cost != null ? R(r.cost) : html`<span class="mute small">sem compra</span>`}</td>
        <td data-l="Avulso">${r.sale != null ? R(r.sale) : html`<span class="mute small">sem preço</span>`}</td>
        <td>${canEdit ? html`<form method="post" action="/kits/${kit.id}/itens/${r.item.id}/apagar"><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</td></tr>`)}
      <tr><td data-l="Total"><b>Total</b></td><td></td><td data-l="Custo"><b>${R(cost)}</b></td><td data-l="Avulso"><b>${R(saleSum)}</b></td><td></td></tr>
    </tbody></table>
    ${missing ? html`<p class="hint">${plural(missing, 'produto ainda não foi comprado', 'produtos ainda não foram comprados')}, então o custo está incompleto.</p>` : ''}
    ${saleMissing ? html`<p class="hint">${plural(saleMissing, 'produto está', 'produtos estão')} sem preço de venda, então o valor avulso está incompleto.</p>` : ''}`
    : html`<p class="mute">Ponha os produtos abaixo.</p>`}
    ${canEdit ? html`<form method="post" action="/kits/${kit.id}/itens" class="inline">
      <label>Produto<select name="product_id" required><option value="">Escolha</option>${products.map((p) => html`<option value="${p.id}">${p.name}${inKit.has(p.id) ? ' (já na cesta)' : ''}</option>`)}</select></label>
      <label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required placeholder="1" size="6"></label>
      <button class="sm" type="submit">Pôr na cesta</button></form>
      <p class="hint">Produto com unidades por embalagem entra em unidades (2 latas, não 2 fardos). Pôr de novo um produto troca a quantidade.</p>` : ''}</div>
  <form method="post" action="/kits/${kit.id}/preco" class="card stackform"><h2>Preço da cesta</h2>
    ${price.suggested ? html`<p>Pelo acréscimo de ${num(kit.markup_pct ?? defaultPct)}%, o preço sugerido é <b>${R(price.suggested)}</b>.</p>` : ''}
    ${price.price ? html`<p>Com ${R(price.price)}: margem de <b>${pctText(price.margin)}</b>${price.customerSaves ? html`, e o cliente economiza <b>${R(price.customerSaves)}</b> contra os itens avulsos` : ''}.</p>` : ''}
    ${price.belowCost ? html`<p class="error" role="alert">O preço está abaixo do custo da cesta.</p>` : ''}
    <div class="grid2"><label>Nome<input name="name" maxlength="80" value="${kit.name}"${dis}></label>
      <label>Observação<input name="note" maxlength="200" value="${kit.note || ''}"${dis}></label>
      <label>Acréscimo <span class="mute small">(vazio usa o da conta, ${num(defaultPct)}%)</span><input name="markup" inputmode="decimal" maxlength="6" value="${kit.markup_pct == null ? '' : num(kit.markup_pct)}" placeholder="${num(defaultPct)}"${dis}></label>
      <label>Preço de venda <span class="mute small">(vazio usa o sugerido)</span><input name="sale" inputmode="decimal" maxlength="12" value="${kit.sale_cents ? centsToInput(kit.sale_cents) : ''}"${dis}></label></div>
    ${canEdit ? html`<button class="pri" type="submit">Salvar</button>` : ''}</form>
  <form method="get" action="/kits/${kit.id}" class="card"><h2>Montar várias</h2>
    <label>Quantas cestas<input name="cestas" inputmode="numeric" maxlength="5" value="${make || ''}" placeholder="20" size="6"></label>
    <button class="sm" type="submit">Calcular a compra</button>
    ${purchase ? html`${purchase.length ? html`<table class="stack"><thead><tr><th>Produto</th><th>Precisa</th><th>Comprar</th></tr></thead><tbody>
      ${purchase.map((r) => html`<tr><td data-l="Produto"><b>${r.product.name}</b></td><td data-l="Precisa">${qtyText(r.need)} ${r.product.unit}</td><td data-l="Comprar"><b>${qtyText(r.qty)} ${r.product.unit}</b></td></tr>`)}
    </tbody></table>${price.price ? html`<p class="mute">Vendendo ${make} cestas por ${R(price.price)}: ${R(price.price * make)}${cost ? `, com custo de ${R(cost * make)}` : ''}.</p>` : ''}` : html`<p class="mute">A cesta ainda não tem produtos.</p>`}` : ''}</form>
  ${purchase && purchase.length ? canQuote ? html`<form method="post" action="/kits/${kit.id}/cotacao" class="card"><input type="hidden" name="cestas" value="${make}">
    <button class="pri" type="submit">Criar cotação para ${make} cestas</button><p class="hint">A cotação nasce sem chamar nenhum fornecedor. Quem manda o link é você.</p></form>`
    : html`<p class="hint">Para criar a cotação, escolha uma loja e tenha acesso de edição.</p>` : ''}
  ${canEdit ? html`<form method="post" action="/kits/${kit.id}/apagar" data-confirm="Apagar esta cesta?"><button class="sm ghost" type="submit">Apagar cesta</button></form>` : ''}`;
}

// ---------- 5. Contas repetidas ----------

const payableLine = (p) => html`<b>${p.supplier_name}</b> · ${R(p.amount_cents)} · vence ${brDay(p.due_on)}${p.description ? html`<br><span class="mute small">${p.description}</span>` : ''}${p.installments > 1 ? html` <span class="mute small">parcela ${p.installment}/${p.installments}</span>` : ''}`;

function duplicatesPage({ pairs, canMark, canDelete, saved }) {
  return html`<div class="top"><div><h1>Contas repetidas</h1>
    <p class="mute">Contas em aberto que parecem lançadas duas vezes: o mesmo código de boleto, ou o mesmo fornecedor e o mesmo valor vencendo com até
      7 dias de diferença. Parcelas do mesmo pedido não entram. Confira antes de pagar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  ${flash(saved)}
  ${pairs.length ? pairs.map((p) => html`<div class="card"><p><span class="badge warn">${p.kind === 'boleto' ? 'mesmo boleto' : 'mesmo fornecedor e valor'}</span></p>
    <div class="grid2">${[p.a, p.b].map((x) => html`<div><p>${payableLine(x)}</p><p class="mute small">lançada em ${shortDay(String(x.created_at || '').slice(0, 10))}</p>
      ${canDelete ? html`<form method="post" action="/contas/repetidas/${x.id}/apagar" data-confirm="Apagar esta conta?"><button class="sm ghost" type="submit">Apagar esta</button></form>` : ''}</div>`)}</div>
    ${canMark ? html`<form method="post" action="/contas/repetidas/nao" class="inline"><input type="hidden" name="a" value="${p.a.id}"><input type="hidden" name="b" value="${p.b.id}">
      <button class="sm" type="submit">Não é repetida</button></form>` : ''}</div>`)
    : html`<div class="card"><p class="mute">Nenhuma conta em aberto parece repetida.</p></div>`}
  ${pairs.length && !canDelete ? html`<p class="hint">Só o dono da conta ou quem aprova compras apaga contas.</p>` : ''}`;
}

// ---------- 6. Fornecedor suspenso ----------

function supplierSuspension({ supplier: s, susp, canSet, today, error, saved }) {
  return html`<div class="card" id="suspensao"><h2>Suspensão</h2>
    ${saved ? flash('Suspensão salva.') : ''}${error ? errorBox(error) : ''}
    ${susp ? html`<p><span class="badge warn">suspenso</span> desde ${brDay(susp.since)}${susp.until ? `, até ${brDay(susp.until)}` : ''}.</p>
      <p>Motivo: ${susp.reason}${s.suspended_by ? html` <span class="mute small">(${s.suspended_by})</span>` : ''}</p>
      <p class="hint">Ele continua na lista, mas aparece com aviso nas cotações.</p>
      ${canSet ? html`<form method="post" action="/fornecedores/${s.id}/suspender"><input type="hidden" name="voltar" value="1"><button class="sm" type="submit">Tirar a suspensão</button></form>` : ''}`
    : html`<p class="mute">Suspenda o fornecedor que atrasou, mandou produto ruim ou está em conversa, sem arquivar. Ele ganha um aviso nas cotações.</p>
      ${canSet ? html`<form method="post" action="/fornecedores/${s.id}/suspender" class="stackform">
        <label>Motivo<input name="reason" maxlength="200" required placeholder="Entregou fora do prazo três vezes"></label>
        <label>Até <span class="mute small">(opcional)</span><input type="date" name="until" min="${today}"></label>
        <button class="sm" type="submit">Suspender</button></form>` : html`<p class="hint">Só o dono da conta ou quem aprova compras suspende fornecedores.</p>`}`}
    <p class="small"><a href="/fornecedores/${s.id}/extrato">Extrato para conferir com o fornecedor</a></p></div>`;
}

const suspendedBadge = (susp) => html`<span class="badge warn" title="${susp.reason}">fornecedor suspenso</span>`;

function suspendedPage({ rows }) {
  return html`<div class="top"><div><h1>Fornecedores suspensos</h1>
    <p class="mute">Fornecedores com uma suspensão que ainda vale. Para suspender ou tirar a suspensão, abra a ficha do fornecedor.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${rows.length ? html`<div class="card"><table class="stack"><thead><tr><th>Fornecedor</th><th>Desde</th><th>Até</th><th>Motivo</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Fornecedor"><a href="/fornecedores/${r.supplier.id}#suspensao"><b>${r.supplier.name}</b></a></td>
      <td data-l="Desde">${brDay(r.susp.since)}</td><td data-l="Até">${r.susp.until ? brDay(r.susp.until) : 'sem data'}</td>
      <td data-l="Motivo">${r.susp.reason}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Nenhum fornecedor suspenso.</p></div>`}`;
}

// ---------- 7. Contagem rotativa ----------

const ROTATION_BADGE = { nunca: ['warn', 'nunca contada'], atrasada: ['warn', 'atrasada'], perto: ['new', 'perto'], em_dia: ['ok', 'em dia'] };

function rotationPage({ rows, every, options, canSet, saved }) {
  const late = rows.filter((r) => r.status === 'atrasada' || r.status === 'nunca').length;
  return html`<div class="top"><div><h1>Contagem rotativa</h1>
    <p class="mute">Em vez de contar a loja inteira de uma vez, conte uma categoria por vez e mantenha todas em dia. Cada categoria deve ser contada
      a cada ${every} dias. A lista mostra primeiro as que estão atrasadas.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contagem">Contagem de estoque</a><a class="btn sm ghost" href="/produtos/enderecos?imprimir=1">Roteiro da loja</a></div></div>
  ${flash(saved)}
  ${rows.length ? html`<div class="card"><p class="mute">${late ? `${plural(late, 'categoria precisa', 'categorias precisam')} de contagem.` : 'Todas as categorias estão em dia.'}</p>
    <table class="stack"><thead><tr><th>Categoria</th><th>Última contagem</th><th>Próxima</th><th></th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Categoria"><b>${r.category || 'Sem categoria'}</b><br><span class="mute small">${r.counted} de ${plural(r.products, 'produto contado', 'produtos contados')} no prazo</span></td>
      <td data-l="Última">${r.last ? html`${brDay(r.last)}<br><span class="mute small">há ${plural(r.daysAgo, 'dia', 'dias')}</span>` : '—'}</td>
      <td data-l="Próxima"><span class="badge ${ROTATION_BADGE[r.status][0]}">${ROTATION_BADGE[r.status][1]}</span>${r.due ? html`<br><span class="mute small">${brDay(r.due)}</span>` : ''}</td>
      <td><a class="btn sm${r.status === 'atrasada' || r.status === 'nunca' ? '' : ' ghost'}" href="/contagem${r.category ? `?categoria=${encodeURIComponent(r.category)}` : ''}">Contar</a></td></tr>`)}
    </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhum produto ainda.</p></div>`}
  ${canSet ? html`<form method="post" action="/contagem-rotativa/prazo" class="card inline"><label>Contar cada categoria a cada
    <select name="every">${options.map((n) => html`<option value="${n}"${n === every ? ' selected' : ''}>${n} dias</option>`)}</select></label>
    <button class="sm" type="submit">Salvar</button></form>` : ''}`;
}

// ---------- 8. Desconto por quantidade ----------

function volumePage({ product, last, avg, raw, normal, stock, perWeek, rateBp, result, products, error }) {
  const unit = product ? product.unit : 'unidade';
  return html`<div class="top"><div><h1>Desconto por quantidade</h1>
    <p class="mute">O fornecedor oferece preço menor se você levar mais. Vale a pena? A conta mostra quanto economiza, quanto tempo a compra dura,
      quanto custa o dinheiro parado nesse tempo e se parte vence antes de vender.</p></div></div>
  ${error ? errorBox(error) : ''}
  <form method="get" action="/desconto-quantidade" class="card stackform">
    <label>Produto <span class="mute small">(opcional: traz o último preço, o estoque e o consumo)</span><select name="produto" onchange="this.form.submit()">
      <option value="">Sem produto</option>${products.map((p) => html`<option value="${p.id}"${product && p.id === product.id ? ' selected' : ''}>${p.name}</option>`)}</select></label>
    ${product ? html`<p class="hint">${last ? `Último preço pago: ${R(last.price_cents)} por ${unit}. ` : 'Ainda não comprado. '}${avg ? `Consumo: ${qtyText(Math.round(avg.perWeek * 100) / 100)} ${unit} por semana.` : 'Ainda sem consumo calculado.'}</p>` : ''}
    <div class="grid2"><label>Preço de sempre, por ${unit}<input name="normal" inputmode="decimal" maxlength="12" value="${raw.normal || (normal ? centsToInput(normal) : '')}" placeholder="0,00"></label>
      <label>Preço com desconto<input name="oferta" inputmode="decimal" maxlength="12" value="${raw.oferta}" placeholder="0,00"></label>
      <label>Quantidade para ter o desconto<input name="qtd" inputmode="decimal" maxlength="10" value="${raw.qtd}" placeholder="10"></label>
      <label>Já tem no estoque<input name="estoque" inputmode="decimal" maxlength="10" value="${raw.estoque || qtyInput(stock)}"></label>
      <label>Consumo por semana<input name="consumo" inputmode="decimal" maxlength="10" value="${raw.consumo || qtyInput(perWeek)}"></label>
      <label>Custo do dinheiro, % ao mês<input name="taxa" inputmode="decimal" maxlength="6" value="${raw.taxa || (rateBp > 0 ? num(rateBp / 100) : '')}" placeholder="1,5"></label>
      <label>Validade, em dias <span class="mute small">(opcional)</span><input name="validade" inputmode="numeric" maxlength="4" value="${raw.validade}"></label></div>
    <button class="pri" type="submit">Calcular</button></form>
  ${result && !result.error ? html`<div class="card"><h2>${result.worth ? 'Vale a pena' : 'Não vale a pena'}</h2>
    <ul class="plain">
      <li>Economia no preço: <b>${R(result.saving)}</b> (${pctText(result.pct)}), pagando ${R(result.paid)}.</li>
      ${result.coverDays != null ? html`<li>Com o estoque, a compra dura cerca de <b>${plural(result.coverDays, 'dia', 'dias')}</b>.</li>` : html`<li class="mute">Sem o consumo por semana, não dá para saber quanto tempo dura.</li>`}
      ${result.moneyCost ? html`<li>Dinheiro parado por uns ${result.holdDays} dias: custa <b>${R(result.moneyCost)}</b>.</li>` : ''}
      ${result.excess ? html`<li>${qtyText(result.excess)} ${unit} passariam da validade antes de vender: perda de <b>${R(result.lossRisk)}</b>. O que dá para vender a tempo: ${qtyText(result.bestQty)} ${unit}.</li>` : ''}
      <li>Resultado: <b class="${result.net < 0 ? 'up' : ''}">${R(result.net)}</b>.</li>
    </ul></div>` : ''}`;
}

// ---------- 9. Extrato para o fornecedor ----------

function statementPage({ supplier: s, from, to, orders, payables, credits, totals, text, print, today, shop, day }) {
  const back = html`<p class="noprint"><a href="/fornecedores/${s.id}">← ${s.name}</a>${print ? html` <button class="pri" type="button" data-print>Imprimir</button>` : ''}</p>`;
  const body = html`<div class="card"><h2>Pedidos</h2>${orders.length ? html`<table class="stack"><thead><tr><th>Dia</th><th>Pedido</th><th>Valor</th></tr></thead><tbody>
      ${orders.map((o) => html`<tr><td data-l="Dia">${shortDay(day(o.sent_at))}</td><td data-l="Pedido">${o.title}</td><td data-l="Valor">${R(o.total_cents + (o.freight_cents || 0))}</td></tr>`)}
      <tr><td></td><td data-l="Total"><b>Total</b></td><td data-l="Valor"><b>${R(totals.bought)}</b></td></tr></tbody></table>` : html`<p class="mute">Nenhum pedido no período.</p>`}</div>
    <div class="card"><h2>Contas que vencem no período</h2>${payables.length ? html`<table class="stack"><thead><tr><th>Vence</th><th>Conta</th><th>Valor</th><th>Situação</th></tr></thead><tbody>
      ${payables.map((p) => html`<tr><td data-l="Vence">${shortDay(p.due_on)}</td><td data-l="Conta">${p.description || p.supplier_name}</td><td data-l="Valor">${R(p.amount_cents)}</td>
        <td data-l="Situação">${p.paid_at ? html`<span class="badge ok">paga ${shortDay(p.paid_on || day(p.paid_at))}</span>` : p.due_on < today ? html`<span class="badge warn">vencida</span>` : 'em aberto'}</td></tr>`)}
      </tbody></table><p>Pago: <b>${R(totals.paid)}</b> · Em aberto: <b>${R(totals.open)}</b>${totals.overdue ? html` · Vencido: <b class="up">${R(totals.overdue)}</b>` : ''}</p>` : html`<p class="mute">Nenhuma conta no período.</p>`}</div>
    ${credits.length ? html`<div class="card"><h2>Créditos com o fornecedor</h2><ul class="plain">${credits.map((c) => html`<li>${R(c.amount_cents)}${c.reason ? ` · ${c.reason}` : ''} ${c.used_at ? html`<span class="badge">usado</span>` : html`<span class="badge ok">a usar</span>`}</li>`)}</ul></div>` : ''}`;
  if (print) {
    return html`${back}<div class="card"><h1>${shop}: extrato com ${s.name}</h1><p class="mute">De ${brDay(from)} a ${brDay(to)}.</p></div>${body}`;
  }
  return html`${back}<div class="top"><div><h1>Extrato de ${s.name}</h1>
    <p class="mute">Pedidos, contas e créditos do período, para conferir com o controle do fornecedor. O texto abre no WhatsApp para você revisar e mandar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores/${s.id}/extrato?de=${from}&ate=${to}&imprimir=1">Imprimir</a></div></div>
  <form method="get" action="/fornecedores/${s.id}/extrato" class="card inline"><label>De<input type="date" name="de" value="${from}" max="${today}"></label>
    <label>Até<input type="date" name="ate" value="${to}" max="${today}"></label><button class="sm" type="submit">Ver</button></form>
  ${body}
  <div class="card"><h2>Texto para o fornecedor</h2><pre>${text}</pre>
    <p><a class="btn sm pri" href="${waLink(s.phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a></p>
    ${s.phone ? '' : html`<p class="hint">O fornecedor não tem telefone na ficha. O WhatsApp abre para você escolher o contato.</p>`}</div>`;
}

// ---------- 10. Fornecedores parados ----------

function idlePage({ data, days, answered }) {
  return html`<div class="top"><div><h1>Fornecedores parados</h1>
    <p class="mute">Fornecedores de quem a loja comprou antes e parou de comprar. Vale perguntar o motivo: preço, atraso, um produto que saiu de linha.
      Os mais importantes, pelo que a loja comprou no ano antes de parar, aparecem primeiro.</p></div>
    <div class="acts end">${[60, 90, 180].map((d) => html`<a class="btn sm${d === days ? '' : ' ghost'}" href="/fornecedores-parados?dias=${d}"${d === days ? html` aria-current="page"` : ''}>${d} dias</a>`)}</div></div>
  ${data.idle.length ? html`<div class="card"><p class="mute">${plural(data.idle.length, 'fornecedor está', 'fornecedores estão')} há ${days} dias ou mais sem compra.</p>
    <table class="stack"><thead><tr><th>Fornecedor</th><th>Última compra</th><th>No ano antes</th></tr></thead><tbody>
    ${data.idle.map((r) => html`<tr><td data-l="Fornecedor"><a href="/fornecedores/${r.supplier.id}"><b>${r.supplier.name}</b></a></td>
      <td data-l="Última compra">${brDay(r.last)}<br><span class="mute small">há ${plural(r.since, 'dia', 'dias')}</span></td>
      <td data-l="No ano antes">${R(r.total)}<br><span class="mute small">${plural(r.buys, 'compra', 'compras')}</span></td></tr>`)}
    </tbody></table></div>` : html`<div class="card"><p class="mute">Nenhum fornecedor está há ${days} dias ou mais sem compra.</p></div>`}
  ${data.never.length ? html`<div class="card"><h2>Nunca comprou</h2><p class="mute">Fornecedores cadastrados de quem a loja ainda não comprou.</p>
    <ul class="plain">${data.never.map((s) => html`<li><a href="/fornecedores/${s.id}">${s.name}</a>${answered.get(s.id) ? html` <span class="mute small">respondeu ${plural(answered.get(s.id), 'cotação', 'cotações')}</span>` : ''}</li>`)}</ul></div>` : ''}`;
}

module.exports = {
  expensesPage, markdownPage, locationsPage, locationSheet, kitsPage, kitPage, duplicatesPage, supplierSuspension, suspendedBadge, suspendedPage,
  rotationPage, volumePage, statementPage, idlePage,
};
