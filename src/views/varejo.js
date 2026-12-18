'use strict';

// Telas da décima primeira rodada: ofertas da loja, caderneta de fiado, tabelas de preço do fornecedor, fornecedor x fornecedor,
// produtos sem cotar, previsão de gasto, contatos do fornecedor, marcas não aceitas, juros e multas pagos e tarefas da equipe.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { monthName } = require('../core/dates');
const { perMeasureText } = require('../core/counter');
const { waLink } = require('../core/whatsapp');
const { plural, errorBox, fmtDateTime } = require('./helpers');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const num = (n) => String(n).replace('.', ',');
const pctText = (n) => (n == null ? '—' : `${num(n)}%`);
const signPct = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${num(n)}%`);
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: n >= 10 ? 0 : 1 });
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const inDaysText = (n) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : `em ${n} dias`);

// ---------- 1. Ofertas da loja ----------

function promoRow(r, { canEdit, selectable = false }) {
  const p = r.promo;
  const warn = r.belowCost ? `Abaixo do último custo (${R(r.cost)}).` : r.notLower ? 'O preço da oferta não é menor que o preço normal.' : '';
  return html`<div class="sup${r.belowCost ? ' late' : ''}" id="oferta-${p.id}">
    <div class="t"><div>${selectable ? html`<label class="inline"><input type="checkbox" name="sel" value="${p.id}" form="cartazes" checked aria-label="Cartaz de ${r.product.name}"> </label>` : ''}<b>${r.product.name}</b>
      <span class="mute small">${r.product.unit}</span>
      <div class="mute small">de ${brDay(p.starts_on)} a ${brDay(p.ends_on)}${r.status === 'andamento' ? ` · acaba ${inDaysText(r.daysLeft)}` : ''}${p.note ? ` · ${p.note}` : ''}</div>
      ${warn ? html`<div class="small up">${warn}</div>` : ''}</div>
      <div class="r"><b>${R(p.promo_cents)}</b>${r.normal != null ? html`<br><span class="mute small">normal ${R(r.normal)}${r.discountPct != null ? ` (−${num(r.discountPct)}%)` : ''}</span>` : ''}
        ${r.margin != null ? html`<br><span class="small${r.margin < 0 ? ' up' : ''}">margem ${pctText(r.margin)}</span>` : ''}</div></div>
    ${canEdit && r.status !== 'encerrada' ? html`<div class="acts"><form method="post" action="/ofertas/${p.id}/encerrar" class="inline">
      <button class="sm ghost" type="submit" data-confirm="${r.status === 'agendada' ? `Apagar a oferta de ${r.product.name}?` : `Encerrar hoje a oferta de ${r.product.name}?`}">${r.status === 'agendada' ? 'Apagar' : 'Encerrar hoje'}</button></form></div>` : ''}
  </div>`;
}

function promosPage({ running, scheduled, ended, products, today, canEdit, preset, storeName, saved, error }) {
  const below = running.concat(scheduled).filter((r) => r.belowCost).length;
  const live = running.concat(scheduled);
  return html`<div class="top"><div><h1>Ofertas da loja${storeName ? html` <span class="mute">· ${storeName}</span>` : ''}</h1>
    <p class="mute">O preço de oferta de cada produto, com o começo e o fim. A tela mostra o desconto sobre o preço normal, a margem na oferta pelo
      último custo e avisa quando a oferta fica abaixo do custo. Os cartazes “De / Por” saem prontos para imprimir.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/precos-venda">Preços de venda</a>
      ${live.length ? html`<form method="get" action="/ofertas/cartazes" id="cartazes" class="inline"><button class="sm" type="submit">Imprimir cartazes dos marcados</button></form>` : ''}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Em andamento</span><b class="big">${running.length}</b><span class="mute small">valendo hoje</span></div>
    <div class="card"><span class="lab">Agendadas</span><b class="big">${scheduled.length}</b><span class="mute small">começam depois</span></div>
    <div class="card"><span class="lab">Abaixo do custo</span><b class="big${below ? ' up' : ''}">${below}</b><span class="mute small">pelo último preço pago</span></div>
  </div>
  <div class="grid2"><div>
    <div class="card"><h2>Em andamento</h2>${running.length ? running.map((r) => promoRow(r, { canEdit, selectable: true })) : html`<p class="mute">Nenhuma oferta valendo hoje.</p>`}</div>
    ${scheduled.length ? html`<div class="card"><h2>Agendadas</h2>${scheduled.map((r) => promoRow(r, { canEdit, selectable: true }))}</div>` : ''}
    ${ended.length ? html`<div class="card"><h2>Encerradas nos últimos 60 dias</h2><ul class="qlist">${ended.map((r) => html`<li class="qrow"><b>${r.product.name}</b>
      <span class="mute">${R(r.promo.promo_cents)} de ${shortDay(r.promo.starts_on)} a ${shortDay(r.promo.ends_on)}</span></li>`)}</ul></div>` : ''}
  </div>
  <aside>${canEdit ? html`<form method="post" action="/ofertas" class="card stackform"><h2>Nova oferta</h2>
      ${products.length ? html`<label>Produto<select name="product_id" required><option value="">Escolha</option>
        ${products.map((p) => html`<option value="${p.id}"${p.id === preset ? ' selected' : ''}>${p.name} (${p.unit})${p.sale_cents != null ? ` · ${R(p.sale_cents)}` : ''}</option>`)}</select></label>
      <label>Preço da oferta (R$)<input name="price" inputmode="decimal" maxlength="12" required></label>
      <div class="two tight"><label>Começa<input type="date" name="starts_on" value="${today}"></label>
        <label>Termina<input type="date" name="ends_on" min="${today}" required></label></div>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="80" placeholder="Ex.: leve 3, pague 2"></label>
      <button class="pri" type="submit">Salvar oferta</button>` : html`<p class="mute">Sua lista de produtos ainda está vazia. Ela se forma com as cotações.</p>`}
    </form>` : readOnly}</aside></div>`;
}

function promoPosters({ rows, shop }) {
  if (!rows.length) {
    return html`<p class="noprint"><a href="/ofertas">← Voltar às ofertas</a></p>
    <div class="card empty"><h2>Nenhum cartaz para imprimir</h2><p class="mute">Só sai cartaz de oferta em andamento ou agendada.</p>
      <a class="btn" href="/ofertas">Ir para as ofertas</a></div>`;
  }
  return html`<p class="noprint"><a href="/ofertas">← Voltar às ofertas</a> <button class="pri" type="button" data-print>Imprimir</button>
    <span class="mute small">${plural(rows.length, 'cartaz', 'cartazes')}</span></p>
  <div class="posters">${rows.map((r) => {
    const [reais, cents] = centsToInput(r.promo.promo_cents).split(',');
    return html`<div class="poster"><span class="ptag">Oferta</span><span class="pname">${r.product.name}</span><span class="punit">${r.product.unit}${perMeasureText(r.product, r.promo.promo_cents) ? ` · ${perMeasureText(r.product, r.promo.promo_cents)}` : ''}</span>
      ${r.normal != null && r.normal > r.promo.promo_cents ? html`<span class="pfrom">De ${R(r.normal)} por</span>` : ''}
      <span class="pprice"><small>R$</small>${reais}<sup>,${cents}</sup></span>
      <span class="pfoot">${r.promo.note ? html`<span>${r.promo.note}</span>` : ''}<span>Válida de ${shortDay(r.promo.starts_on)} a ${brDay(r.promo.ends_on)} ou enquanto durar o estoque · ${shop}</span></span></div>`;
  })}</div>`;
}

// ---------- 2. Caderneta de fiado ----------

function customerLine(c) {
  return html`<li class="qrow"><a href="/fiado/${c.id}"><b>${c.name}</b></a>
    <span class="mute">${c.sum.balance > 0 ? `deve ${R(c.sum.balance)}` : c.sum.balance < 0 ? `tem ${R(-c.sum.balance)} de crédito` : 'em dia'}${c.sum.daysOpen != null ? ` · ${plural(c.sum.daysOpen, 'dia', 'dias')} sem pagar` : ''}${c.limit_cents ? ` · limite ${R(c.limit_cents)}` : ''}</span>
    ${c.sum.overLimit ? html`<span class="badge warn">passou do limite</span>` : c.sum.daysOpen > 30 ? html`<span class="badge warn">mais de 30 dias</span>` : ''}</li>`;
}

function creditPage({ withBalance, settled, archived, canEdit, storeName, saved, error }) {
  const total = withBalance.reduce((s, c) => s + c.sum.balance, 0);
  const late = withBalance.filter((c) => c.sum.overLimit || c.sum.daysOpen > 30).length;
  return html`<div class="top"><div><h1>Caderneta de fiado${storeName ? html` <span class="mute">· ${storeName}</span>` : ''}</h1>
    <p class="mute">O que os clientes levaram para pagar depois e o que já pagaram. Cada cliente mostra quanto deve, há quantos dias está sem pagar e se
      passou do limite. O lembrete para o cliente fica pronto para copiar ou abrir no WhatsApp. Nada é enviado sozinho.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">A receber no fiado</span><b class="big">${R(total)}</b><span class="mute small">de ${plural(withBalance.length, 'cliente', 'clientes')}</span></div>
    <div class="card"><span class="lab">Precisam de atenção</span><b class="big${late ? ' up' : ''}">${late}</b><span class="mute small">acima do limite ou mais de 30 dias sem pagar</span></div>
  </div>
  <div class="grid2"><div>
    <div class="card"><h2>Devendo</h2>${withBalance.length ? html`<ul class="qlist">${withBalance.map(customerLine)}</ul>` : html`<p class="mute">Ninguém devendo na caderneta.</p>`}</div>
    ${settled.length ? html`<div class="card"><h2>Em dia</h2><ul class="qlist">${settled.map(customerLine)}</ul></div>` : ''}
    ${archived.length ? html`<details class="card"><summary>Arquivados (${archived.length})</summary><ul class="qlist">${archived.map(customerLine)}</ul></details>` : ''}
  </div>
  <aside>${canEdit ? html`<form method="post" action="/fiado" class="card stackform"><h2>Novo cliente</h2>
      <label>Nome<input name="name" maxlength="80" required></label>
      <label>Telefone <span class="mute small">(opcional)</span><input name="phone" inputmode="tel" maxlength="30"></label>
      <label>Limite (R$) <span class="mute small">(opcional)</span><input name="limit" inputmode="decimal" maxlength="12"></label>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="200"></label>
      <button class="pri" type="submit">Cadastrar</button></form>` : readOnly}</aside></div>`;
}

function creditCustomerPage({ customer: c, entries, sum, today, canEdit, canDeleteAll, me, text, saved, error }) {
  return html`<div class="top"><div><h1>${c.name}</h1>
    <p class="mute">${c.phone || 'Sem telefone'}${c.limit_cents ? ` · limite ${R(c.limit_cents)}` : ''}${c.archived_at ? ' · arquivado' : ''}${c.note ? ` · ${c.note}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fiado">Caderneta de fiado</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">${sum.balance >= 0 ? 'Deve' : 'Crédito do cliente'}</span><b class="big${sum.overLimit ? ' up' : ''}">${R(Math.abs(sum.balance))}</b>
      <span class="mute small">${sum.overLimit ? 'passou do limite' : c.limit_cents && sum.balance > 0 ? `${R(Math.max(0, c.limit_cents - sum.balance))} até o limite` : ' '}</span></div>
    <div class="card"><span class="lab">Último pagamento</span><b class="big">${sum.lastPayment ? brDay(sum.lastPayment) : '—'}</b>
      <span class="mute small">${sum.daysOpen != null ? `${plural(sum.daysOpen, 'dia', 'dias')} sem pagar` : ' '}</span></div>
  </div>
  ${text ? html`<div class="card"><h2>Lembrete para o cliente</h2><p class="small">${text}</p>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar lembrete</button>
      ${c.phone ? html`<a class="btn sm ghost" href="${waLink(c.phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>` : ''}</div>
    <p class="hint">Nada é enviado sozinho: quem manda é você.</p></div>` : ''}
  <div class="grid2"><div class="card"><h2>Lançamentos</h2>
    ${entries.length ? html`<table class="stack"><thead><tr><th>Dia</th><th>O quê</th><th>Valor</th><th></th></tr></thead><tbody>
      ${entries.map((e) => html`<tr><td data-l="Dia">${brDay(e.day)}</td>
        <td data-l="O quê">${e.kind === 'compra' ? 'Levou' : 'Pagou'}${e.note ? html`<br><span class="mute small">${e.note}</span>` : ''}<br><span class="mute small">por ${e.created_by || 'alguém'}</span></td>
        <td data-l="Valor" class="${e.kind === 'compra' ? 'up' : 'ok'}">${e.kind === 'compra' ? '+' : '−'}${R(e.amount_cents)}</td>
        <td>${canEdit && (canDeleteAll || e.created_by === me.name) ? html`<form method="post" action="/fiado/${c.id}/lancamentos/${e.id}/apagar" class="inline">
          <button class="sm ghost" type="submit" data-confirm="Apagar este lançamento de ${R(e.amount_cents)}?">Apagar</button></form>` : ''}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhum lançamento ainda.</p>`}</div>
  <aside>${canEdit ? html`<form method="post" action="/fiado/${c.id}/lancar" class="card stackform"><h2>Anotar</h2>
      <label>O quê<select name="kind"><option value="compra">Levou (compra no fiado)</option><option value="pagamento">Pagou</option></select></label>
      <label>Valor (R$)<input name="amount" inputmode="decimal" maxlength="12" required></label>
      <label>Dia<input type="date" name="day" value="${today}" max="${today}"></label>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="120" placeholder="Ex.: pão e leite"></label>
      ${c.limit_cents ? html`<label class="check"><input type="checkbox" name="over" value="1"> Anotar mesmo passando do limite</label>` : ''}
      <button class="pri" type="submit">Anotar</button></form>
    <details class="card"><summary>Dados do cliente</summary><form method="post" action="/fiado/${c.id}/dados" class="stackform">
      <label>Nome<input name="name" maxlength="80" required value="${c.name}"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30" value="${c.phone}"></label>
      <label>Limite (R$)<input name="limit" inputmode="decimal" maxlength="12" value="${c.limit_cents ? centsToInput(c.limit_cents) : ''}"></label>
      <label>Observação<input name="note" maxlength="200" value="${c.note}"></label>
      <button class="ghost" type="submit">Salvar dados</button></form>
      <form method="post" action="/fiado/${c.id}/arquivar" class="acts"><button class="sm ghost" type="submit"${c.archived_at ? '' : html` data-confirm="Arquivar ${c.name}? A caderneta fica guardada."`}>${c.archived_at ? 'Voltar para a lista' : 'Arquivar cliente'}</button></form></details>` : readOnly}</aside></div>`;
}

// ---------- 3. Tabelas de preço do fornecedor ----------

function priceListsPage({ lists, best, suppliers, today, canEdit, preset, values = {}, saved, error }) {
  const cheaper = best.filter((b) => b.diffPct != null && b.diffPct < 0);
  return html`<div class="top"><div><h1>Tabelas de preço</h1>
    <p class="mute">Cole a tabela de preços que o fornecedor mandou (da planilha, do WhatsApp ou do PDF). Cada linha é ligada ao produto da sua lista,
      e a tela mostra o menor preço entre as tabelas que ainda valem, comparado com o último preço que você pagou.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="grid2"><div>
    <div class="card"><h2>Menor preço nas tabelas que valem</h2>
      ${best.length ? html`${cheaper.length ? html`<p class="small ok">${plural(cheaper.length, 'produto está', 'produtos estão')} mais barato numa tabela do que na última compra.</p>` : ''}
      <table class="stack"><thead><tr><th>Produto</th><th>Menor preço</th><th>Última compra</th></tr></thead><tbody>
      ${best.slice(0, 150).map((b) => html`<tr><td data-l="Produto"><b>${b.name}</b><br><span class="mute small">${b.unit}${b.offers.length > 1 ? ` · ${b.offers.length} tabelas` : ''}</span></td>
        <td data-l="Menor preço"><b>${R(b.best.price_cents)}</b><br><span class="mute small">${b.best.supplier}${b.best.valid_until ? `, até ${shortDay(b.best.valid_until)}` : ''}</span></td>
        <td data-l="Última compra">${b.lastPaid != null ? html`${R(b.lastPaid)}<br><span class="small${b.diffPct < 0 ? ' ok' : b.diffPct > 0 ? ' up' : ''}">${signPct(b.diffPct)}</span>` : html`<span class="mute">—</span>`}</td></tr>`)}</tbody></table>`
    : html`<p class="mute">Nenhuma tabela que vale hoje tem produto ligado à sua lista.</p>`}</div>
    <div class="card"><h2>Tabelas guardadas</h2>
      ${lists.length ? html`<ul class="qlist">${lists.map((l) => html`<li class="qrow"><a href="/tabelas-preco/${l.id}"><b>${l.supplier}</b></a>
        <span class="mute">de ${brDay(l.received_on)}${l.valid_until ? `, vale até ${brDay(l.valid_until)}` : ''} · ${plural(l.n, 'produto', 'produtos')}, ${l.matched} ${l.matched === 1 ? 'ligado' : 'ligados'}</span>
        ${l.valid_until && l.valid_until < today ? html`<span class="badge">vencida</span>` : ''}</li>`)}</ul>` : html`<p class="mute">Nenhuma tabela ainda.</p>`}</div>
  </div>
  <aside>${canEdit ? (suppliers.length ? html`<form method="post" action="/tabelas-preco/previa" class="card stackform"><h2>Colar tabela</h2>
      <label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>
        ${suppliers.map((s) => html`<option value="${s.id}"${String(s.id) === String(values.supplier_id || preset || '') ? ' selected' : ''}>${s.name}</option>`)}</select></label>
      <div class="two tight"><label>Recebida em<input type="date" name="received_on" max="${today}" value="${values.received_on || today}"></label>
        <label>Vale até <span class="mute small">(opcional)</span><input type="date" name="valid_until" value="${values.valid_until || ''}"></label></div>
      <label>Tabela<textarea name="text" rows="10" required placeholder="Café Pilão 500 g; un; 15,90&#10;Arroz 5 kg 23,50">${values.text || ''}</textarea></label>
      <label>Observação <span class="mute small">(opcional)</span><input name="note" maxlength="120" value="${values.note || ''}"></label>
      <button class="pri" type="submit">Conferir antes de guardar</button>
      <p class="hint">Uma linha por produto, com o preço no fim. Nada é guardado antes de você conferir.</p></form>`
    : html`<div class="card"><p class="mute">Cadastre um fornecedor primeiro.</p></div>`) : readOnly}</aside></div>`;
}

function priceListPreview({ supplier, values, rows, errors, products, lastPaid, max }) {
  return html`<div class="top"><div><h1>Conferir tabela de ${supplier.name}</h1>
    <p class="mute">${plural(rows.length, 'linha lida', 'linhas lidas')}${rows.length >= max ? ` (o máximo é ${max})` : ''}. Confira o produto ligado a cada linha:
      escolha outro, deixe sem ligar ou tire a linha. Só os produtos ligados entram na comparação de preços.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tabelas-preco">Cancelar</a></div></div>
  ${errors.length ? html`<div class="card"><p class="small up"><b>${plural(errors.length, 'linha ficou de fora', 'linhas ficaram de fora')}</b> por não ter produto e preço:</p>
    <ul class="small mute">${errors.slice(0, 20).map((e) => html`<li>Linha ${e.line}: ${e.text}</li>`)}</ul></div>` : ''}
  <form method="post" action="/tabelas-preco" class="card">
    <input type="hidden" name="supplier_id" value="${supplier.id}"><input type="hidden" name="received_on" value="${values.received_on}">
    <input type="hidden" name="valid_until" value="${values.valid_until}"><input type="hidden" name="note" value="${values.note}">
    <table class="stack"><thead><tr><th>Na tabela</th><th>Preço</th><th>Produto da loja</th><th>Tirar</th></tr></thead><tbody>
    ${rows.map((r, i) => {
      const last = r.product ? (lastPaid.get(r.product.item_key) || {}).price_cents : null;
      return html`<tr><td data-l="Na tabela"><input type="hidden" name="n${i}" value="${r.name}"><input type="hidden" name="u${i}" value="${r.unit}">
          <input type="hidden" name="p${i}" value="${centsToInput(r.price_cents)}"><b>${r.name}</b>${r.unit ? html` <span class="mute small">${r.unit}</span>` : ''}</td>
        <td data-l="Preço">${R(r.price_cents)}${last != null ? html`<br><span class="small${r.price_cents < last ? ' ok' : r.price_cents > last ? ' up' : ''}">pagou ${R(last)}</span>` : ''}</td>
        <td data-l="Produto"><select name="m${i}" aria-label="Produto da loja para ${r.name}"><option value="">Não ligar</option>
          ${products.map((p) => html`<option value="${p.id}"${r.product && r.product.id === p.id ? ' selected' : ''}>${p.name} (${p.unit})</option>`)}</select></td>
        <td data-l="Tirar"><input type="checkbox" name="skip${i}" value="1" aria-label="Tirar ${r.name}"></td></tr>`;
    })}</tbody></table>
    <button class="pri" type="submit">Guardar tabela</button></form>`;
}

function priceListPage({ list: l, items, products, lastPaid, canEdit, today, saved }) {
  return html`<div class="top"><div><h1>Tabela de ${l.supplier}</h1>
    <p class="mute">Recebida em ${brDay(l.received_on)}${l.valid_until ? `, vale até ${brDay(l.valid_until)}${l.valid_until < today ? ' (vencida)' : ''}` : ''}${l.created_by ? ` · guardada por ${l.created_by}` : ''}${l.note ? ` · ${l.note}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/tabelas-preco">Tabelas de preço</a>
      ${canEdit ? html`<form method="post" action="/tabelas-preco/${l.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar esta tabela de ${l.supplier}?">Apagar tabela</button></form>` : ''}</div></div>
  ${flash(saved)}
  <div class="card"><table class="stack"><thead><tr><th>Na tabela</th><th>Preço</th><th>Produto da loja</th><th>Última compra</th></tr></thead><tbody>
    ${items.map((it) => {
      const p = it.item_key ? products.get(it.item_key) : null;
      const last = it.item_key ? (lastPaid.get(it.item_key) || {}).price_cents : null;
      return html`<tr><td data-l="Na tabela">${it.name}${it.unit ? html` <span class="mute small">${it.unit}</span>` : ''}</td><td data-l="Preço"><b>${R(it.price_cents)}</b></td>
        <td data-l="Produto">${p ? p.name : html`<span class="mute">não ligado</span>`}</td>
        <td data-l="Última compra">${last != null ? html`${R(last)} <span class="small${it.price_cents < last ? ' ok' : it.price_cents > last ? ' up' : ''}">${signPct(Math.round(((it.price_cents - last) / last) * 1000) / 10)}</span>` : html`<span class="mute">—</span>`}</td></tr>`;
    })}</tbody></table></div>`;
}

// ---------- 4. Fornecedor x fornecedor ----------

function headToHeadPage({ suppliers, a, b, months, result, same }) {
  const sel = (name, cur) => html`<select name="${name}" required><option value="">Escolha</option>
    ${suppliers.map((s) => html`<option value="${s.id}"${cur && cur.id === s.id ? ' selected' : ''}>${s.name}</option>`)}</select>`;
  return html`<div class="top"><div><h1>Fornecedor x fornecedor</h1>
    <p class="mute">Compare dois fornecedores nas cotações em que os dois deram preço para o mesmo produto: quem ganhou mais vezes, a diferença média
      e quanto custaria comprar tudo de um ou do outro.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  <form method="get" action="/fornecedor-x-fornecedor" class="card two tight">
    <label>Fornecedor A${sel('a', a)}</label><label>Fornecedor B${sel('b', b)}</label>
    <label>Período<select name="meses">${[3, 6, 12].map((m) => html`<option value="${m}"${m === months ? ' selected' : ''}>últimos ${m} meses</option>`)}</select></label>
    <button class="pri" type="submit">Comparar</button></form>
  ${same ? errorBox('Escolha dois fornecedores diferentes.') : ''}
  ${result ? (result.count ? html`<div class="kpis">
      <div class="card"><span class="lab">${a.name} mais barato</span><b class="big">${result.aWins}</b><span class="mute small">de ${plural(result.count, 'comparação', 'comparações')}</span></div>
      <div class="card"><span class="lab">${b.name} mais barato</span><b class="big">${result.bWins}</b><span class="mute small">${result.ties ? `${plural(result.ties, 'empate', 'empates')}` : 'sem empates'}</span></div>
      <div class="card"><span class="lab">${b.name} em relação a ${a.name}</span><b class="big${result.avgPct > 0 ? ' up' : result.avgPct < 0 ? ' ok' : ''}">${signPct(result.avgPct)}</b><span class="mute small">em média, por item</span></div>
    </div>
    <div class="card"><p>Comprando tudo isso de <b>${a.name}</b> sairia ${R(result.aTotal)}; de <b>${b.name}</b>, ${R(result.bTotal)}.
      ${result.aTotal !== result.bTotal ? html`A diferença é de <b>${R(Math.abs(result.aTotal - result.bTotal))}</b> a favor de ${result.aTotal < result.bTotal ? a.name : b.name}.` : ''}</p>
      <table class="stack"><thead><tr><th>Produto</th><th>Vezes</th><th>Último ${a.name}</th><th>Último ${b.name}</th></tr></thead><tbody>
      ${result.products.slice(0, 100).map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">${p.unit} · ${shortDay(p.day)}</span></td>
        <td data-l="Vezes">${p.count} <span class="mute small">(${p.aWins} × ${p.bWins})</span></td>
        <td data-l="${a.name}" class="${p.a < p.b ? 'ok' : ''}">${R(p.a)}</td><td data-l="${b.name}" class="${p.b < p.a ? 'ok' : ''}">${R(p.b)}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card"><p class="mute">Nos últimos ${months} meses, ${a.name} e ${b.name} não deram preço para o mesmo produto na mesma cotação.</p></div>`) : ''}`;
}

// ---------- 5. Produtos sem cotar ----------

function staleQuotesPage({ rows, days, canQuote, error }) {
  return html`<div class="top"><div><h1>Produtos sem cotar</h1>
    <p class="mute">Produtos que você comprou nos últimos 6 meses e que não passam por uma cotação com dois ou mais preços há mais de ${days} dias
      (ou nunca passaram). Comprar sempre do mesmo sem cotar pode sair caro. Marque e crie a cotação: nenhum fornecedor é chamado sem você.</p></div>
    <div class="acts end">${[60, 90, 180].map((d) => html`<a class="btn sm${d === days ? '' : ' ghost'}" href="/sem-cotar?dias=${d}"${d === days ? html` aria-current="page"` : ''}>${d} dias</a>`)}</div></div>
  ${error ? errorBox(error) : ''}
  ${rows.length ? html`<form method="post" action="/sem-cotar/cotacao" class="card">
    <table class="stack"><thead><tr><th></th><th>Produto</th><th>Última cotação</th><th>Comprado desde então</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td>${canQuote ? html`<input type="checkbox" name="sel" value="${r.product.id}" aria-label="Cotar ${r.product.name}">` : ''}</td>
      <td data-l="Produto"><b>${r.product.name}</b><br><span class="mute small">${r.product.unit}${r.product.category ? ` · ${r.product.category}` : ''}</span></td>
      <td data-l="Última cotação">${r.lastQuoted ? html`${brDay(r.lastQuoted)}<br><span class="mute small">há ${r.daysSince} dias</span>` : html`<span class="up">nunca</span>`}</td>
      <td data-l="Comprado"><b>${R(r.spent)}</b><br><span class="mute small">${plural(r.purchases, 'compra', 'compras')}, a última de ${r.lastSupplier || 'alguém'} em ${shortDay(r.lastDay)}</span></td></tr>`)}</tbody></table>
    ${canQuote ? html`<button class="pri" type="submit">Criar cotação com os marcados</button>` : html`<p class="hint">Para criar a cotação, escolha uma loja e tenha acesso de edição.</p>`}</form>`
    : html`<div class="card"><p class="mute">Tudo que você comprou nos últimos 6 meses passou por uma cotação nos últimos ${days} dias.</p></div>`}`;
}

// ---------- 6. Previsão de gasto ----------

function forecastPage({ forecast, days, budgets }) {
  return html`<div class="top"><div><h1>Previsão de gasto</h1>
    <p class="mute">Quanto a loja deve gastar nos próximos ${days} dias, pelo consumo médio de cada produto nas suas compras e o último preço pago.
      É uma estimativa: serve para planejar o caixa e conferir o orçamento de cada categoria.</p></div>
    <div class="acts end">${[7, 15, 30].map((d) => html`<a class="btn sm${d === days ? '' : ' ghost'}" href="/previsao-gasto?dias=${d}"${d === days ? html` aria-current="page"` : ''}>${d} dias</a>`)}
      <a class="btn sm ghost" href="/previsao-gasto.csv?dias=${days}">Baixar planilha</a></div></div>
  <div class="kpis">
    <div class="card"><span class="lab">Previsão para ${days} dias</span><b class="big">${R(forecast.total)}</b><span class="mute small">${plural(forecast.items, 'produto', 'produtos')}</span></div>
    <div class="card"><span class="lab">Sem dados para prever</span><b class="big">${forecast.noData}</b><span class="mute small">precisam de 2 compras em dias diferentes</span></div>
  </div>
  ${forecast.categories.length ? forecast.categories.map((c) => {
    const budget = budgets.get(c.name.toLocaleLowerCase('pt-BR'));
    const scaled = budget != null ? Math.round((budget * days) / 30) : null;
    return html`<details class="card"${forecast.categories.length <= 3 ? ' open' : ''}><summary><b>${c.name}</b> · ${R(c.total)}
      ${scaled != null ? html`<span class="small${c.total > scaled ? ' up' : ' ok'}"> · orçamento ${R(scaled)}${days !== 30 ? ` (proporcional a ${days} dias)` : ''}</span>` : ''}</summary>
      <table class="stack"><thead><tr><th>Produto</th><th>Consumo</th><th>Previsão</th></tr></thead><tbody>
      ${c.items.slice(0, 60).map((it) => html`<tr><td data-l="Produto"><b>${it.product.name}</b></td>
        <td data-l="Consumo">${qtyText(it.qty)} ${it.product.unit} em ${days} dias<br><span class="mute small">${qtyText(it.perWeek)} por semana · ${R(it.price)} cada</span></td>
        <td data-l="Previsão">${R(it.total)}</td></tr>`)}</tbody></table></details>`;
  }) : html`<div class="card"><p class="mute">Ainda não há compras suficientes para prever. Cada produto precisa de pelo menos 2 compras em dias diferentes.</p></div>`}`;
}

// ---------- 7. Contatos do fornecedor e tarefas na ficha ----------

function contactLine(c, { canEdit = false, supplierId = null } = {}) {
  return html`<li class="qrow"><b>${c.name}</b>${c.role ? html` <span class="badge">${c.role}</span>` : ''}
    <span class="mute">${[c.phone, c.email, c.note].filter(Boolean).join(' · ')}</span>
    ${c.phone ? html`<a class="small" href="${waLink(c.phone, '')}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
    ${canEdit ? html`<form method="post" action="/fornecedores/${supplierId}/contatos/${c.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar o contato ${c.name}?">Apagar</button></form>` : ''}</li>`;
}

function supplierContacts({ supplier: s, contacts, roles, canEdit, tasks, team, today, contactError, taskError }) {
  return html`<div class="card" id="contatos"><h2>Contatos</h2>
    <p class="mute small">Quem é quem no fornecedor: vendedor, financeiro, entregas.</p>
    ${contactError ? errorBox('Escreva o nome do contato. O e-mail, se tiver, precisa ser válido. Cada fornecedor tem até 20 contatos.') : ''}
    ${contacts.length ? html`<ul class="qlist">${contacts.map((c) => contactLine(c, { canEdit, supplierId: s.id }))}</ul>` : html`<p class="mute">Nenhum contato anotado.</p>`}
    ${canEdit ? html`<details><summary>Anotar contato</summary><form method="post" action="/fornecedores/${s.id}/contatos" class="two tight">
      <label>Nome<input name="name" maxlength="60" required></label>
      <label>Função<select name="role"><option value="">Não informar</option>${roles.map((r) => html`<option>${r}</option>`)}</select></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="30"></label>
      <label>E-mail<input type="email" name="email" maxlength="120"></label>
      <label>Observação<input name="note" maxlength="120" placeholder="Ex.: atende de manhã"></label>
      <button class="ghost" type="submit">Anotar contato</button></form></details>` : ''}
  </div>
  <div class="card" id="tarefas"><h2>Tarefas com este fornecedor</h2>
    ${taskError ? errorBox('Escreva o que precisa ser feito. A data, se tiver, não pode ser antes de hoje.') : ''}
    ${tasks.length ? html`<ul class="qlist">${tasks.map((t) => taskLine(t, { canEdit, today, back: 'ficha', withSupplier: false }))}</ul>` : html`<p class="mute">Nenhuma tarefa aberta.</p>`}
    ${canEdit ? html`<details><summary>Nova tarefa</summary><form method="post" action="/tarefas" class="two tight">
      <input type="hidden" name="supplier_id" value="${s.id}"><input type="hidden" name="volta" value="ficha">
      <label>O que fazer<input name="title" maxlength="160" required placeholder="Ex.: cobrar a troca do lote vencido"></label>
      <label>Para quem<select name="assignee_id"><option value="">Qualquer pessoa</option>${team.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</select></label>
      <label>Até quando<input type="date" name="due_on" min="${today}"></label>
      <button class="ghost" type="submit">Anotar tarefa</button></form></details>` : ''}
  </div>`;
}

function contactsPage({ rows, q, total }) {
  return html`<div class="top"><div><h1>Contatos dos fornecedores</h1>
    <p class="mute">Todos os contatos anotados nas fichas dos fornecedores. Para anotar um contato, abra a ficha do fornecedor.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fornecedores">Fornecedores</a></div></div>
  <form method="get" action="/contatos-fornecedores" class="card two tight"><label>Procurar<input name="q" maxlength="60" value="${q}" placeholder="Nome, fornecedor, função, telefone"></label>
    <button class="ghost" type="submit">Procurar</button></form>
  <div class="card">${rows.length ? html`<ul class="qlist">${rows.map((c) => html`<li class="qrow"><a href="/fornecedores/${c.supplier_id}#contatos"><b>${c.supplier}</b></a> ${contactLine(c)}</li>`)}</ul>`
    : html`<p class="mute">${total ? 'Nenhum contato com essa busca.' : 'Nenhum contato anotado ainda.'}</p>`}</div>`;
}

// ---------- 8. Marcas não aceitas ----------

function brandsPage({ products, canEdit, saved }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Marcas não aceitas</h1>
    <p class="mute">As marcas que a loja não aceita em cada produto, separadas por vírgula. O fornecedor vê o aviso no link da cotação, e na comparação
      o preço com uma dessas marcas na observação fica marcado.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Voltar para Produtos</a></div></div>
  ${flash(saved)}
  ${!products.length ? html`<div class="card"><p class="mute">Sua lista de produtos ainda está vazia. Ela se forma com as cotações.</p></div>`
    : html`<form method="post" action="/produtos/marcas" class="card">
    <table class="stack"><thead><tr><th>Produto</th><th>Marcas não aceitas</th></tr></thead>
      <tbody>${products.map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">${p.unit}${p.category ? ` · ${p.category}` : ''}</span></td>
        <td data-l="Marcas"><input name="marcas[p${p.id}]" maxlength="400" value="${p.rejected_brands || ''}" placeholder="nenhuma" aria-label="Marcas não aceitas em ${p.name}"${dis}></td></tr>`)}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Salvar</button>` : readOnly}
  </form>`}`;
}

function brandCard({ rows }) {
  return html`<div class="card" id="marcas-nao-aceitas"><h2>Marca que a loja não aceita</h2>
    <ul class="qlist">${rows.map((r) => html`<li class="qrow"><b>${r.item.name}</b>
      <span class="mute">${r.offer.name} cotou ${R(r.price)} com “${r.note}”</span>
      <span class="badge warn">${r.brand}${r.chosen ? ' · escolhido' : ''}</span></li>`)}</ul>
    <p class="hint">As marcas não aceitas ficam em <a href="/produtos/marcas">Produtos, marcas não aceitas</a>.</p></div>`;
}

// ---------- 9. Juros e multas pagos ----------

function lateFeeBox(p, { canEdit, daysLate, rate }) {
  if (!p.paid_at || daysLate <= 0) return '';
  if (p.late_fee_cents > 0) {
    return html`<div class="hint">Paga ${plural(daysLate, 'dia', 'dias')} depois do vencimento, com <b>${R(p.late_fee_cents)}</b> de juros e multa
      ${rate ? `(${num(rate.pct)}% da conta${rate.monthly != null ? `, ${num(rate.monthly)}% ao mês` : ''})` : ''}.
      ${canEdit ? html`<form method="post" action="/contas/${p.id}/juros" class="inline"><input type="hidden" name="fee" value=""><button class="sm ghost" type="submit">Tirar</button></form>` : ''}</div>`;
  }
  return canEdit ? html`<details><summary>Paga ${plural(daysLate, 'dia', 'dias')} atrasada: anotar juros e multa</summary>
    <form method="post" action="/contas/${p.id}/juros" class="two tight"><label>Juros e multa pagos (R$)<input name="fee" inputmode="decimal" maxlength="12" required></label>
      <button class="ghost" type="submit">Anotar</button></form></details>` : '';
}

function lateFeesPage({ months, summary, withFee, withoutFee, rateBp }) {
  return html`<div class="top"><div><h1>Juros e multas pagos</h1>
    <p class="mute">Quanto a loja pagou de juros e multa por pagar contas depois do vencimento. Anote o valor na conta paga, em Contas a pagar.
      ${rateBp != null ? `A taxa da conta é ${num(rateBp / 100)}% ao mês, para comparar.` : ''}</p></div>
    <div class="acts end">${[3, 6, 12].map((m) => html`<a class="btn sm${m === months ? '' : ' ghost'}" href="/contas/juros?meses=${m}"${m === months ? html` aria-current="page"` : ''}>${m} meses</a>`)}
      <a class="btn sm ghost" href="/contas">Contas a pagar</a></div></div>
  <div class="kpis">
    <div class="card"><span class="lab">Juros e multas</span><b class="big${summary.total ? ' up' : ''}">${R(summary.total)}</b><span class="mute small">em ${plural(summary.count, 'conta', 'contas')}</span></div>
    <div class="card"><span class="lab">Pagas atrasadas sem valor anotado</span><b class="big">${withoutFee.length}</b><span class="mute small">anote se houve juros</span></div>
  </div>
  <div class="grid2"><div>
    ${summary.suppliers.length ? html`<div class="card"><h2>Por fornecedor</h2><table class="stack"><thead><tr><th>Fornecedor</th><th>Total</th><th>Atraso médio</th></tr></thead><tbody>
      ${summary.suppliers.map((s) => html`<tr><td data-l="Fornecedor"><b>${s.name}</b><br><span class="mute small">${plural(s.count, 'conta', 'contas')}</span></td>
        <td data-l="Total">${R(s.total)}</td><td data-l="Atraso médio">${plural(s.avgDays, 'dia', 'dias')}</td></tr>`)}</tbody></table></div>` : ''}
    <div class="card"><h2>Contas com juros e multa</h2>${withFee.length ? html`<ul class="qlist">${withFee.map((p) => html`<li class="qrow"><b>${p.supplier_name || 'Sem fornecedor'}</b>
      <span class="mute">${R(p.amount_cents)}, vencia ${brDay(p.due_on)}, paga ${brDay(p.paid_on)}</span><span class="badge warn">${R(p.late_fee_cents)}</span></li>`)}</ul>`
    : html`<p class="mute">Nenhum valor de juros ou multa anotado no período.</p>`}</div>
  </div>
  <aside>${summary.months.length ? html`<div class="card"><h2>Por mês</h2><ul class="qlist">${summary.months.map((m) => html`<li class="qrow"><b>${monthName(m.month)}</b>
      <span class="mute">${R(m.total)} em ${plural(m.count, 'conta', 'contas')}</span></li>`)}</ul></div>` : ''}
    ${withoutFee.length ? html`<div class="card"><h2>Pagas atrasadas</h2><p class="mute small">Sem valor de juros anotado.</p><ul class="qlist">${withoutFee.map((p) => html`<li class="qrow">
      <a href="/contas#conta-${p.id}"><b>${p.supplier_name || 'Sem fornecedor'}</b></a><span class="mute">vencia ${shortDay(p.due_on)}, paga ${shortDay(p.paid_on)}</span></li>`)}</ul></div>` : ''}</aside></div>`;
}

// ---------- 10. Tarefas da equipe ----------

function taskLine(t, { canEdit, canDelete = false, today, back = '', withSupplier = true }) {
  const late = !t.done_at && t.due_on && t.due_on < today;
  return html`<li class="qrow${late ? ' late' : ''}" id="tarefa-${t.id}"><b>${t.title}</b>
    <span class="mute">${t.assignee ? `para ${t.assignee}` : 'qualquer pessoa'}${t.due_on ? ` · até ${brDay(t.due_on)}${late ? ' (atrasada)' : t.due_on === today ? ' (hoje)' : ''}` : ''}${withSupplier && t.supplier ? ` · ${t.supplier}` : ''}${t.done_at ? ` · feita por ${t.done_by || 'alguém'} em ${fmtDateTime(t.done_at)}` : ` · anotada por ${t.created_by || 'alguém'}`}</span>
    ${canEdit ? html`<form method="post" action="/tarefas/${t.id}/feita" class="inline">${back ? html`<input type="hidden" name="volta" value="${back}">` : ''}<button class="sm${t.done_at ? ' ghost' : ''}" type="submit">${t.done_at ? 'Reabrir' : 'Feita'}</button></form>` : ''}
    ${canDelete ? html`<form method="post" action="/tarefas/${t.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar a tarefa “${t.title}”?">Apagar</button></form>` : ''}</li>`;
}

function tasksPage({ groups, done, team, suppliers, today, me, mine, canEdit, canDeleteAll, preset, saved, error }) {
  const opts = (t) => ({ canEdit, canDelete: canEdit && (canDeleteAll || t.created_by === me.name), today });
  const list = (items) => html`<ul class="qlist">${items.map((t) => taskLine(t, opts(t)))}</ul>`;
  const open = groups.late.length + groups.today.length + groups.next.length + groups.noDate.length;
  return html`<div class="top"><div><h1>Tarefas da equipe</h1>
    <p class="mute">O que precisa ser feito, para quem e até quando: ligar para um fornecedor, conferir uma entrega, cobrar uma troca. As tarefas
      atrasadas e as de hoje aparecem na tela Hoje.</p></div>
    <div class="acts end"><a class="btn sm${mine ? ' ghost' : ''}" href="/tarefas">Todas</a><a class="btn sm${mine ? '' : ' ghost'}" href="/tarefas?minhas=1">Minhas</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis">
    <div class="card"><span class="lab">Abertas</span><b class="big">${open}</b><span class="mute small">${mine ? 'suas ou de qualquer pessoa' : 'de toda a equipe'}</span></div>
    <div class="card"><span class="lab">Atrasadas</span><b class="big${groups.late.length ? ' up' : ''}">${groups.late.length}</b><span class="mute small">passaram do dia</span></div>
    <div class="card"><span class="lab">Para hoje</span><b class="big">${groups.today.length}</b><span class="mute small"> </span></div>
  </div>
  <div class="grid2"><div>
    ${groups.late.length ? html`<div class="card"><h2>Atrasadas</h2>${list(groups.late)}</div>` : ''}
    ${groups.today.length ? html`<div class="card"><h2>Para hoje</h2>${list(groups.today)}</div>` : ''}
    ${groups.next.length ? html`<div class="card"><h2>Próximas</h2>${list(groups.next)}</div>` : ''}
    ${groups.noDate.length ? html`<div class="card"><h2>Sem data</h2>${list(groups.noDate)}</div>` : ''}
    ${!open ? html`<div class="card"><p class="mute">Nenhuma tarefa aberta.</p></div>` : ''}
    ${done.length ? html`<details class="card"><summary>Feitas por último (${done.length})</summary>${list(done)}</details>` : ''}
  </div>
  <aside>${canEdit ? html`<form method="post" action="/tarefas" class="card stackform"><h2>Nova tarefa</h2>
      <label>O que fazer<input name="title" maxlength="160" required placeholder="Ex.: ligar para o vendedor do leite"></label>
      <label>Para quem<select name="assignee_id"><option value="">Qualquer pessoa</option>${team.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</select></label>
      <label>Até quando <span class="mute small">(opcional)</span><input type="date" name="due_on" min="${today}"></label>
      <label>Fornecedor <span class="mute small">(opcional)</span><select name="supplier_id"><option value="">Nenhum</option>
        ${suppliers.map((s) => html`<option value="${s.id}"${s.id === preset ? ' selected' : ''}>${s.name}</option>`)}</select></label>
      <button class="pri" type="submit">Anotar tarefa</button></form>` : readOnly}</aside></div>`;
}

module.exports = {
  promosPage, promoPosters, creditPage, creditCustomerPage, priceListsPage, priceListPreview, priceListPage, headToHeadPage,
  staleQuotesPage, forecastPage, supplierContacts, contactsPage, brandsPage, brandCard, lateFeeBox, lateFeesPage, tasksPage,
};
