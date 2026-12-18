'use strict';

// Telas de preços de venda e margem, etiquetas de gôndola, lista de faltas, ofertas extras do fornecedor,
// nota fiscal x pedido, dados de entrega da loja, aparelhos conectados, problemas na entrega e aviso de contas.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput, UNITS } = require('../core/money');
const { plural, fmtDate, fmtDateTime, options, errorBox } = require('./helpers');
const { waLink } = require('../core/whatsapp');
const { describeAgent } = require('../core/devices');
const { perMeasureText } = require('../core/counter');
const { formatDoc } = require('../core/nfe');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const pctText = (n) => (n == null ? '' : `${String(n).replace('.', ',')}%`);

// ---------- Preços de venda ----------

function pricingPage({ rows, defaultPct, categoryPcts, categories, canEdit, saved = null, error = null }) {
  const dis = canEdit ? '' : ' disabled';
  const low = rows.filter((r) => r.low).length;
  const changed = rows.filter((r) => r.costChanged && !r.low).length;
  const row = (r) => {
    const p = r.product;
    const cls = r.belowCost ? ' late' : r.low ? ' warnrow' : '';
    return html`<div class="ckrow pricing${cls}" id="produto-${p.id}">
      <label class="check nm"><input type="checkbox" name="sel" value="${p.id}"${dis}> <b>${p.name}</b>
        <span class="mute small">${p.unit}${p.category ? ` · ${p.category}` : ''}</span></label>
      <span class="small">${r.cost != null ? html`Custo <b>${R(r.cost)}</b>${r.packCost != null && r.packCost !== r.cost ? ` por unidade (embalagem com ${String(r.product.pack_qty).replace('.', ',')} a ${R(r.packCost)})` : ''}${r.supplier ? ` (${r.supplier}, ${fmtDate(r.costAt)})` : ''}` : html`<span class="mute">sem compra no histórico</span>`}<br>
        ${r.suggested != null ? html`Com ${pctText(r.pct)} de acréscimo: <b>${R(r.suggested)}</b>` : ''}
        ${r.sale != null && r.margin != null ? html`<br><span class="${r.low ? 'up' : 'mute'}">Hoje: margem de ${pctText(r.margin)} sobre a venda (acréscimo de ${pctText(r.markup)})</span>` : ''}
        ${r.belowCost ? html`<br><b class="up">Vendendo abaixo do custo.</b>` : r.low ? html`<br><b class="up">Abaixo da margem desejada.</b>` : ''}
        ${r.costChanged ? html`<br><span class="up">O custo mudou depois do último preço salvo.</span>` : ''}</span>
      <label>Preço de venda (R$)<input name="sale[p${p.id}]" inputmode="decimal" value="${centsToInput(p.sale_cents)}"
        placeholder="${r.suggested != null ? centsToInput(r.suggested) : ''}" aria-label="Preço de venda de ${p.name}"${dis}></label>
      ${r.suggested != null && canEdit ? html`<label class="check small"><input type="checkbox" name="use[p${p.id}]" value="1"> usar o sugerido</label>` : ''}
    </div>`;
  };
  return html`<div class="top"><div><h1>Preços de venda</h1>
    <p class="mute">O custo é o último preço pago por cada produto (cotações encerradas e notas fiscais). O sistema sugere o preço de venda com o acréscimo que você escolher e avisa quando o custo subiu e a margem caiu.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Produtos</a><a class="btn sm ghost" href="/margem-categorias">Margem por categoria</a>
      <a class="btn sm ghost" href="/produtos/embalagem">Embalagem e medida</a><a class="btn sm ghost" href="/tabela-clientes">Tabela para clientes</a>
      <a class="btn sm ghost" href="/calculadora-preco">Calculadora de preço</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  ${error ? errorBox(error) : ''}
  ${low || changed ? html`<p class="error">${low ? `${plural(low, 'produto está', 'produtos estão')} abaixo da margem desejada. ` : ''}${changed ? `${plural(changed, 'produto teve', 'produtos tiveram')} o custo mudado depois do último preço.` : ''}</p>` : ''}
  <div class="grid2">
    <div class="card">
      ${rows.length ? html`<form method="post" action="/precos-venda" class="stackform">
        ${rows.map(row)}
        <div class="acts">
          ${canEdit ? html`<button class="pri" type="submit">Salvar preços de venda</button>` : ''}
          <button class="ghost" type="submit" formmethod="get" formaction="/etiquetas" formnovalidate>Imprimir etiquetas dos marcados</button>
        </div>
        <p class="hint">Em branco, o produto fica sem preço de venda. “Usar o sugerido” grava o preço calculado no lugar do que está no campo.
          Margem é quanto da venda sobra depois do custo; acréscimo é quanto você soma ao custo (um acréscimo de 30% dá margem de 23%).</p>
      </form>` : html`<div class="empty"><h2>Nenhum produto com custo ainda</h2>
        <p class="mute">O custo aparece quando você encerra uma cotação ou importa uma nota fiscal de compra.</p>
        <a class="btn" href="/cotacoes">Ir para as cotações</a></div>`}
    </div>
    <aside class="card"><h2>Acréscimo desejado</h2>
      <form method="post" action="/precos-venda/margens" class="stackform">
        <label>Acréscimo padrão sobre o custo (%)<input name="pct" inputmode="numeric" pattern="[0-9]{1,3}" value="${defaultPct}" required${dis}></label>
        ${categories.length ? html`<p class="mute small">Por categoria (em branco usa o padrão):</p>
          ${categories.map((c) => html`<label>${c}<input name="cat[${c}]" inputmode="numeric" pattern="[0-9]{0,3}" value="${categoryPcts.has(c) ? categoryPcts.get(c) : ''}"${dis}></label>`)}` : ''}
        ${canEdit ? html`<button class="ghost" type="submit">Salvar acréscimos</button>` : ''}
      </form>
      <h3>Etiquetas</h3>
      <p class="mute small">Marque os produtos e toque em “Imprimir etiquetas dos marcados”, ou imprima as dos preços que mudaram.</p>
      <p><a class="btn sm ghost" href="/etiquetas?mudados=7">Preços mudados nos últimos 7 dias</a></p>
    </aside>
  </div>`;
}

// ---------- Preço-alvo na comparação ----------

function targetCard(check) {
  if (!check.rows.length) return '';
  return html`<div class="card warnbox"><h2>${plural(check.rows.length, 'item passou', 'itens passaram')} do preço-alvo</h2>
    <ul class="plain small">${check.rows.map((r) => html`<li><b>${r.item.name}</b>: escolhido a ${R(r.price)}, alvo ${R(r.target)} (${R(r.over)} a mais no pedido)</li>`)}</ul>
    <p class="hint">Somando, a compra fica ${R(check.over)} acima dos alvos. Você pode pedir desconto ao fornecedor ou trocar a escolha. O alvo de cada produto fica em Produtos.</p></div>`;
}

// ---------- Etiquetas de gôndola ----------

function labelsPage({ products, shop, today, empty = false }) {
  if (empty || !products.length) {
    return html`<p class="noprint"><a href="/precos-venda">← Voltar aos preços de venda</a></p>
    <div class="card empty"><h2>Nenhuma etiqueta para imprimir</h2>
      <p class="mute">Só sai etiqueta de produto com preço de venda. Marque os produtos em Preços de venda.</p>
      <a class="btn" href="/precos-venda">Ir para os preços de venda</a></div>`;
  }
  return html`<p class="noprint"><a href="/precos-venda">← Voltar aos preços de venda</a> <button class="pri" type="button" data-print>Imprimir</button>
    <span class="mute small">${plural(products.length, 'etiqueta', 'etiquetas')}</span></p>
  <div class="labels">${products.map((p) => {
    const [reais, cents] = centsToInput(p.sale_cents).split(',');
    return html`<div class="label"><span class="lname">${p.name}</span>
      <span class="lprice"><small>R$</small>${reais}<sup>,${cents}</sup></span>
      <span class="lfoot"><span>${p.unit}${perMeasureText(p, p.sale_cents) ? ` · ${perMeasureText(p, p.sale_cents)}` : ''}</span>${p.barcode ? html`<span>${p.barcode}</span>` : ''}<span>${shop} · ${today}</span></span></div>`;
  })}</div>`;
}

// ---------- Lista de faltas ----------

function shortListPage({ notes, used, products, canEdit, storeName = null, error = null, saved = null }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Lista de faltas${storeName ? html` <span class="mute">· ${storeName}</span>` : ''}</h1>
    <p class="mute">Anote aqui o que acabou ou está acabando, na hora em que perceber. Depois, marque o que quer comprar e crie a cotação de uma vez.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/reposicao">Reposição</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      ${notes.length ? html`<form method="post" action="/faltas/cotacao" class="stackform">
        ${notes.map((n) => html`<div class="ckrow">
          <label class="check nm"><input type="checkbox" name="sel" value="${n.id}" checked${dis}> <b>${n.name}</b></label>
          <span class="mute small">${n.qty != null ? formatQty(n.qty, n.unit) : `quantidade de costume (${n.unit})`}${n.note ? ` · ${n.note}` : ''}<br>anotado por ${n.added_by || 'alguém da equipe'} em ${fmtDateTime(n.created_at)}</span>
          ${canEdit ? html`<button class="sm ghost" type="submit" formaction="/faltas/${n.id}/apagar" formnovalidate aria-label="Tirar ${n.name} da lista">Tirar</button>` : ''}
        </div>`)}
        ${canEdit ? html`<label>Nome da cotação<input name="title" maxlength="100" placeholder="Faltas"></label>
          <button class="pri" type="submit">Criar cotação com os marcados</button>
          <p class="hint">A cotação nova fica pronta na lista, e os itens marcados saem daqui. Nada é mandado aos fornecedores até você chamar.</p>` : ''}
      </form>` : html`<div class="empty"><h2>Nada anotado</h2><p class="mute">Quando alguém da equipe anotar uma falta, ela aparece aqui.</p></div>`}
      ${used.length ? html`<h3>Já viraram cotação</h3><ul class="plain small">${used.map((n) => html`<li>${n.name}${n.quote_id ? html` · <a href="/cotacoes/${n.quote_id}">ver a cotação</a>` : ''} · ${fmtDate(n.used_at)}</li>`)}</ul>` : ''}
    </div>
    <aside class="card"><h2>Anotar falta</h2>
      ${canEdit ? html`<form method="post" action="/faltas" class="stackform">
        <label>Produto<input name="name" required maxlength="120" list="prods" placeholder="Ex.: Açúcar 1 kg"></label>
        <div class="two">
          <label>Quantidade (opcional)<input name="qty" inputmode="decimal" placeholder="a de costume"></label>
          <label>Unidade<select name="unit">${options(UNITS, 'unidade')}</select></label>
        </div>
        <label>Observação (opcional)<input name="note" maxlength="200" placeholder="Ex.: só tem 2 na prateleira"></label>
        <button class="pri" type="submit">Anotar</button>
      </form>
      <datalist id="prods">${products.map((p) => html`<option value="${p.name}">`)}</datalist>
      <p class="hint">Produto que já está em Produtos usa a unidade e a categoria de lá.</p>`
        : html`<p class="mute">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>`;
}

// ---------- Ofertas extras do fornecedor ----------

/** Campos do link do fornecedor para oferecer produtos fora da lista. */
function supplierOffersFields(offers, open) {
  const dis = open ? '' : ' disabled';
  const rows = [...offers, ...Array.from({ length: Math.max(0, Math.min(3, 5 - offers.length)) }, () => null)];
  return html`<details class="terms"${offers.length ? html` open` : ''}><summary>Oferecer outros produtos (opcional)</summary>
    <p class="hint">Tem uma promoção ou um produto que a loja não pediu? Ofereça aqui. A loja decide se põe na cotação.</p>
    ${rows.map((o, k) => html`<fieldset class="offer">
      <label>Produto<input name="extra[${k}][name]" maxlength="120" value="${o ? o.name : ''}"${dis}></label>
      <label>Unidade<select name="extra[${k}][unit]"${dis}>${options(UNITS, o ? o.unit : 'unidade')}</select></label>
      <label>Preço (R$)<input name="extra[${k}][price]" inputmode="decimal" value="${o ? centsToInput(o.price_cents) : ''}"${dis}></label>
      <label>Observação<input name="extra[${k}][note]" maxlength="120" value="${o ? o.note : ''}" placeholder="Ex.: leve 12, pague 10"${dis}></label>
    </fieldset>`)}
  </details>`;
}

/** Ofertas extras na comparação, para a loja pôr na cotação ou dispensar. */
function offersCard(quote, offers, { canEdit }) {
  if (!offers.length) return '';
  return html`<div class="card" id="ofertas"><h2>Ofertas extras dos fornecedores</h2>
    <p class="mute">Produtos que os fornecedores ofereceram fora da sua lista.</p>
    ${offers.map((o) => html`<div class="ckrow">
      <span class="nm"><b>${o.name}</b><br><span class="mute small">${o.supplier_name} · ${R(o.price_cents)} por ${o.unit}${o.note ? ` · ${o.note}` : ''}</span></span>
      ${canEdit ? html`<form method="post" action="/cotacoes/${quote.id}/ofertas/${o.id}/aceitar" class="inline tight">
          <label>Quantidade (${o.unit})<input name="qty" inputmode="decimal" value="1" required aria-label="Quantidade de ${o.name}"></label>
          <button class="sm" type="submit">Pôr na cotação</button></form>
        <form method="post" action="/cotacoes/${quote.id}/ofertas/${o.id}/dispensar"><button class="sm ghost" type="submit">Dispensar</button></form>` : ''}
    </div>`)}
    <p class="hint">Pôr na cotação acrescenta o produto à lista com o preço desse fornecedor. Os outros fornecedores podem cotar também enquanto a cotação estiver aberta.</p>
  </div>`;
}

// ---------- Nota fiscal x pedido ----------

const KIND_TEXT = {
  ok: 'confere', preco_maior: 'preço acima do pedido', preco_menor: 'preço abaixo do pedido', qtd_maior: 'quantidade a mais',
  qtd_menor: 'quantidade a menos', embalagem: 'outra unidade, total confere', diferente: 'quantidade e valor diferentes',
};
const BAD = new Set(['preco_maior', 'qtd_maior', 'qtd_menor', 'diferente']);

/** Texto para cobrar o fornecedor pelas diferenças entre a nota e o pedido. */
function invoiceText({ shop, supplierName, number, title, check }) {
  const qty = (q, u) => `${formatQtyNumber(q)} ${u}`;
  const lines = [
    ...check.rows.filter((r) => BAD.has(r.kind)).map((r) => `• ${r.line.name}: pedido ${formatQty(r.line.qty, r.line.unit)} a ${R(r.line.price_cents)}; na nota ${qty(r.note.qty, r.note.unitRaw || r.note.unit)} a ${R(r.note.unitCents)}`),
    ...check.extra.map((n) => `• ${n.name}: veio na nota (${qty(n.qty, n.unitRaw || n.unit)} a ${R(n.unitCents)}), mas não estava no pedido`),
    ...check.missing.map((l) => `• ${l.name}: estava no pedido (${formatQty(l.qty, l.unit)}), mas não veio na nota`),
  ];
  return `Olá, ${supplierName}! Aqui é do ${shop}. Conferimos a nota fiscal nº ${number} com o pedido da cotação “${title}” e encontramos diferenças:\n\n`
    + `${lines.join('\n')}\n\n`
    + (check.chargedMore > 0 ? `A nota cobra ${R(check.chargedMore)} a mais do que o combinado.\n` : '')
    + 'Pode verificar e corrigir, ou dar o crédito no próximo pedido?';
}

function invoiceCheckCard({ imp, candidates, order, check, text, phone }) {
  const choose = html`<form method="post" action="/notas/${imp.id}/pedido" class="inline">
    <label class="grow">Pedido para comparar<select name="order_id">
      <option value="">Nenhum</option>
      ${candidates.map((c) => html`<option value="${c.id}"${order && order.id === c.id ? html` selected` : ''}>${c.title} · ${c.supplier_name} · enviado em ${fmtDate(c.sent_at)} · ${R(c.total_cents)}</option>`)}
    </select></label><button class="ghost keep" type="submit">Comparar</button></form>`;
  if (!order || !check) {
    return html`<div class="card" id="pedido"><h2>Conferir com o pedido</h2>
      <p class="mute">${candidates.length ? 'Escolha o pedido desta compra para ver se a nota cobrou o que foi combinado.' : 'Não achamos pedido enviado deste fornecedor nos 90 dias antes da nota.'}</p>
      ${candidates.length ? choose : ''}</div>`;
  }
  const bad = check.rows.filter((r) => BAD.has(r.kind));
  return html`<div class="card" id="pedido"><h2>${check.ok ? 'A nota confere com o pedido' : 'A nota tem diferenças com o pedido'}</h2>
    <p class="mute">Pedido “${order.title}”, enviado em ${fmtDate(order.sent_at)}. Nota: ${R(check.noteTotal)} em produtos · pedido: ${R(check.orderTotal)}.
      ${check.chargedMore > 0 ? html` <b class="up">A nota cobra ${R(check.chargedMore)} a mais nos itens do pedido.</b>` : ''}</p>
    ${choose}
    <div class="scroll"><table class="stack"><thead><tr><th>Produto</th><th class="n">Pedido</th><th class="n">Nota</th><th>Situação</th></tr></thead><tbody>
      ${check.rows.map((r) => html`<tr${BAD.has(r.kind) ? html` class="warnrow"` : ''}>
        <td data-l="Produto">${r.line.name}<br><span class="mute small">na nota: ${r.note.name}</span></td>
        <td class="n" data-l="Pedido">${formatQty(r.line.qty, r.line.unit)} a ${R(r.line.price_cents)}</td>
        <td class="n" data-l="Nota">${formatQtyNumber(r.note.qty)} ${r.note.unitRaw || r.note.unit} a ${R(r.note.unitCents)}</td>
        <td data-l="Situação"><span class="${BAD.has(r.kind) ? 'up' : 'down'}">${KIND_TEXT[r.kind]}</span></td></tr>`)}
      ${check.extra.map((n) => html`<tr class="warnrow"><td data-l="Produto">${n.name}</td><td class="n" data-l="Pedido">não pedido</td>
        <td class="n" data-l="Nota">${formatQtyNumber(n.qty)} ${n.unitRaw || n.unit} a ${R(n.unitCents)}</td><td data-l="Situação"><span class="up">fora do pedido</span></td></tr>`)}
      ${check.missing.map((l) => html`<tr class="warnrow"><td data-l="Produto">${l.name}</td><td class="n" data-l="Pedido">${formatQty(l.qty, l.unit)} a ${R(l.price_cents)}</td>
        <td class="n" data-l="Nota">não veio</td><td data-l="Situação"><span class="up">não está na nota</span></td></tr>`)}
    </tbody></table></div>
    ${text && (bad.length || check.extra.length || check.missing.length) ? html`<details><summary>Texto para cobrar o fornecedor</summary><pre>${text}</pre>
      <div class="acts"><button class="sm" type="button" data-copy="${text}">Copiar texto</button>
        <a class="btn sm ghost" href="${waLink(phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a></div></details>` : ''}
    <p class="hint">A ligação entre a nota e o pedido é pelo nome do produto (e pelo código de barras, quando o produto tem). Confira as linhas antes de cobrar. Nada é mandado sozinho.</p>
  </div>`;
}

// ---------- Dados de entrega da loja ----------

function storeDeliveryForm(st, { error = null } = {}) {
  return html`<details class="storeinfo"${error ? html` open` : ''}><summary>Dados de entrega${st.address ? '' : ' (não preenchidos)'}</summary>
    ${error ? errorBox(error) : ''}
    <form method="post" action="/lojas/${st.id}/entrega" class="stackform">
      <label>CNPJ ou CPF (opcional)<input name="doc" value="${formatDoc(st.doc)}" inputmode="numeric" maxlength="20"></label>
      <label>Endereço de entrega<input name="address" value="${st.address}" maxlength="200" placeholder="Rua, número, bairro, cidade"></label>
      <label>Telefone para a entrega (opcional)<input name="phone" value="${st.phone}" inputmode="tel" maxlength="30"></label>
      <label>Horário de recebimento (opcional)<input name="hours" value="${st.hours}" maxlength="120" placeholder="Seg a sex, 7h às 11h"></label>
      <label>Recado para o entregador (opcional)<input name="delivery_note" value="${st.delivery_note}" maxlength="200" placeholder="Descarga pela rua de trás"></label>
      <button class="ghost" type="submit">Salvar dados de entrega</button>
    </form>
    <p class="hint">Estes dados vão no link do fornecedor e no texto e na impressão dos pedidos desta loja.</p>
  </details>`;
}

/** Quadro "Entregar em" para o link do fornecedor e a impressão do pedido. */
function storeDeliveryBox(st) {
  if (!st || !(st.address || st.hours || st.delivery_note || st.doc)) return '';
  return html`<div class="deliv small"><b>Entregar em:</b> ${st.address || 'endereço não informado'}
    ${st.hours ? html`<br><b>Recebimento:</b> ${st.hours}` : ''}${st.phone ? html`<br><b>Telefone:</b> ${st.phone}` : ''}
    ${st.delivery_note ? html`<br><b>Recado:</b> ${st.delivery_note}` : ''}${st.doc ? html`<br><b>CNPJ/CPF:</b> ${formatDoc(st.doc)}` : ''}</div>`;
}

// ---------- Aparelhos conectados ----------

function devicesPage({ sessions, saved = null }) {
  return html`<div class="top"><div><h1>Aparelhos conectados</h1>
    <p class="mute">Onde a sua conta está aberta agora. Se não reconhecer um aparelho, desconecte e troque a senha.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/conta">Conta</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  <div class="card"><ul class="plain">${sessions.map((s) => html`<li class="devrow">
    <div><b>${describeAgent(s.user_agent)}</b>${s.current ? html` <span class="badge ok">este aparelho</span>` : ''}
      <br><span class="mute small">${s.created_at ? `Entrou em ${fmtDateTime(new Date(s.created_at).toISOString().slice(0, 19).replace('T', ' '))}` : 'Entrou antes desta versão'}${s.last_seen_at ? ` · último uso ${fmtDateTime(new Date(s.last_seen_at).toISOString().slice(0, 19).replace('T', ' '))}` : ''}${s.ip ? ` · IP ${s.ip}` : ''}</span></div>
    ${s.current ? '' : html`<form method="post" action="/conta/seguranca/aparelhos/sair"><input type="hidden" name="ref" value="${s.ref}"><button class="sm ghost" type="submit">Desconectar</button></form>`}
  </li>`)}</ul>
  ${sessions.length > 1 ? html`<form method="post" action="/conta/seguranca/aparelhos/sair-outros" data-confirm="Desconectar todos os outros aparelhos?"><button class="ghost" type="submit">Desconectar todos os outros</button></form>` : ''}
  <p class="hint">O último uso é atualizado a cada 10 minutos, mais ou menos. Se desconfiar de alguém, desconecte os outros aparelhos e crie uma senha nova por “Esqueci minha senha”, na tela de entrar.</p></div>`;
}

// ---------- Problemas na entrega ----------

const ISSUE_KINDS = { avariado: 'Avariado ou quebrado', vencido: 'Vencido ou perto de vencer', errado: 'Produto errado', qualidade: 'Qualidade ruim', outro: 'Outro problema' };
const ISSUE_STATUS = { aberta: 'Aberta', trocado: 'Trocado', creditado: 'Creditado', sem_solucao: 'Sem solução' };

function issueText({ shop, title, supplierName, issues }) {
  const body = issues.map((i) => `• ${i.item_name}: ${formatQty(i.qty, i.unit)}, ${ISSUE_KINDS[i.kind].toLowerCase()}${i.note ? ` (${i.note})` : ''}`).join('\n');
  const value = issues.reduce((a, i) => a + i.value_cents, 0);
  return `Olá, ${supplierName}! Aqui é do ${shop}. Na entrega do pedido da cotação “${title}” tivemos problema com:\n\n${body}\n\n`
    + (value ? `Valor desses itens: ${R(value)}.\n` : '')
    + 'Pode trocar na próxima entrega ou dar o crédito?';
}

function issuesBox(quote, o, g, issues, { shop, canEdit }) {
  if (!o || o.status === 'enviado') return '';
  const open = issues.filter((i) => i.status === 'aberta');
  const text = open.length ? issueText({ shop, title: quote.title, supplierName: g.offer.name, issues: open }) : '';
  return html`<div class="issues noprint">
    ${issues.length ? html`<p class="small"><b>Problemas na entrega:</b></p><ul class="plain small">${issues.map((i) => html`<li>
      ${i.item_name}: ${formatQty(i.qty, i.unit)}, ${ISSUE_KINDS[i.kind].toLowerCase()}${i.note ? ` (${i.note})` : ''}${i.value_cents ? ` · ${R(i.value_cents)}` : ''}
      · <span class="${i.status === 'aberta' ? 'up' : 'down'}">${ISSUE_STATUS[i.status]}</span></li>`)}</ul>` : ''}
    ${text ? html`<div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar pedido de troca</button>
      <a class="btn sm ghost" href="${waLink(g.offer.phone, text)}" target="_blank" rel="noopener">Pedir troca pelo WhatsApp</a>
      <a class="btn sm ghost" href="/ocorrencias">Resolver</a></div>` : ''}
    ${canEdit ? html`<details><summary>Registrar problema na entrega</summary>
      <form method="post" action="/cotacoes/${quote.id}/pedidos/${o.id}/problemas" class="stackform">
        <label>Produto<select name="line_id">${o.lines.map((l) => html`<option value="${l.id}">${l.name} (${formatQty(l.qty, l.unit)})</option>`)}</select></label>
        <div class="two tight">
          <label>Quantidade com problema<input name="qty" inputmode="decimal" required></label>
          <label>O que houve<select name="kind">${Object.entries(ISSUE_KINDS).map(([k, label]) => html`<option value="${k}">${label}</option>`)}</select></label>
        </div>
        <label>Observação (opcional)<input name="note" maxlength="200" placeholder="Ex.: validade 20/12"></label>
        <button class="ghost" type="submit">Registrar</button>
      </form></details>` : ''}
  </div>`;
}

function issuesPage({ open, closed, canEdit, saved = null }) {
  const row = (i) => html`<li class="sup" id="problema-${i.id}"><div class="t"><div><b>${i.item_name}</b> · ${formatQty(i.qty, i.unit)}
      <div class="mute small">${ISSUE_KINDS[i.kind]}${i.note ? ` · ${i.note}` : ''} · ${i.supplier_name || 'Fornecedor'} · <a href="/cotacoes/${i.quote_id}/pedidos#pedido-${i.invite_id}">${i.title}</a>
        · registrado por ${i.created_by || 'alguém'} em ${fmtDate(i.created_at)}${i.resolved_at ? ` · ${ISSUE_STATUS[i.status].toLowerCase()} em ${fmtDate(i.resolved_at)}${i.resolved_by ? ` por ${i.resolved_by}` : ''}` : ''}${i.resolution_note ? ` · ${i.resolution_note}` : ''}</div></div>
      <div class="r">${i.value_cents ? html`<b>${R(i.value_cents)}</b>` : ''}</div></div>
    ${i.status === 'aberta' && canEdit ? html`<form method="post" action="/ocorrencias/${i.id}/resolver" class="inline tight">
      <label>Como ficou<select name="status"><option value="trocado">Trocado</option><option value="creditado">Creditado</option><option value="sem_solucao">Sem solução</option></select></label>
      <label class="grow">Observação (opcional)<input name="note" maxlength="200"></label>
      <button class="sm" type="submit">Resolver</button></form>` : ''}
  </li>`;
  const value = open.reduce((a, i) => a + i.value_cents, 0);
  return html`<div class="top"><div><h1>Problemas na entrega</h1>
    <p class="mute">Produtos que chegaram avariados, vencidos, errados ou com qualidade ruim, até o fornecedor trocar ou dar o crédito.</p></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  <div class="card"><h2>${open.length ? `${plural(open.length, 'problema aberto', 'problemas abertos')}${value ? `, ${R(value)}` : ''}` : 'Nenhum problema aberto'}</h2>
    ${open.length ? html`<ul class="plain">${open.map(row)}</ul>` : html`<p class="mute">Para registrar, abra o pedido entregue e use “Registrar problema na entrega”.</p>`}</div>
  ${closed.length ? html`<div class="card"><h2>Resolvidos</h2><ul class="plain">${closed.map(row)}</ul></div>` : ''}`;
}

module.exports = {
  pricingPage, targetCard, labelsPage, shortListPage, invoiceText, supplierOffersFields, offersCard, invoiceCheckCard, storeDeliveryForm, storeDeliveryBox,
  devicesPage, issuesBox, issuesPage, issueText, ISSUE_KINDS, KIND_TEXT, brDay,
};
