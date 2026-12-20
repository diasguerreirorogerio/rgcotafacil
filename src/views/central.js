'use strict';

// Telas da décima nona rodada: conciliação das maquininhas, fotos e comprovantes, avisos no celular, catálogo para clientes,
// lote e recall, reciclagem e descarte, cheques recebidos de clientes, resultado do mês, conexão com o sistema da loja (API)
// e menu sob medida com primeiros passos.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { addDays } = require('../core/payterms');
const {
  CARD_KINDS, CARD_STATUS, PHOTO_KINDS, PUSH_KINDS, RECALL_SOURCES, RECALL_ACTIONS, MATERIALS, RCHEQUE_STATUS, RETURN_REASONS,
  API_SCOPES, HIDEABLE_NAV, MAX_SHORTCUTS, sizeText, normLot,
} = require('../core/hub');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const monthShort = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3)}/${m.slice(2, 4)}`;
const shiftM = (month, k) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const pct = (n) => `${Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const pickStore = html`<p class="hint">Escolha uma loja no alto da tela para lançar aqui.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${typeof v === 'object' ? v.label : v}</option>`);
const namesList = (id, names) => html`<datalist id="${id}">${names.map((n) => html`<option value="${n}">`)}</datalist>`;
const monthNav = (path, month, current) => html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, -1)}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, 1)}">Mês seguinte</a>` : ''}`;
const del = (action, question, label = 'Apagar') => html`<form method="post" action="${action}" class="inline tight" data-confirm="${question}"><button class="sm ghost" type="submit">${label}</button></form>`;
const cents = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));

// ---------- 1. Conciliação das maquininhas ----------

const CARD_ERR = { venda: 'Confira a maquininha, o tipo, o valor e o dia da venda (parcelado: de 2 a 18 vezes).', caiu: 'Confira o valor e o dia em que caiu (não pode ser antes da venda).', prazos: 'Confira os prazos: dias de 0 a 120.' };
const statusBadge = (st) => html`<span class="badge${st === 'caiu' ? ' ok' : st === 'a_cair' ? '' : ' warn'}">${CARD_STATUS[st]}</span>`;

function cardRow(r, { canEdit, canApprove, today }) {
  const e = r.expected;
  return html`<tr><td data-l="Venda">${shortDay(r.sold_on)}<br><span class="mute small">${r.machine_name}</span></td>
    <td data-l="Tipo">${CARD_KINDS[r.kind]}${r.kind === 'parcelado' ? ` em ${r.installments}x` : ''}<br><span class="mute small">taxa ${pct(r.fee_pct)}</span></td>
    <td data-l="Bruto">${R(r.gross_cents)}</td>
    <td data-l="Deve cair">${R(e.net_cents)}<br><span class="mute small">${e.parts.length > 1 ? `${e.parts.length} parcelas, a última em ${brDay(e.last_on)}` : `em ${brDay(e.last_on)}`}</span></td>
    <td data-l="Situação">${statusBadge(r.status)}${r.received_cents != null ? html`<br><span class="small">${R(r.received_cents)} em ${shortDay(r.received_on)}</span>` : ''}
      ${r.status === 'diferenca' ? html`<br><span class="small up">${R(r.received_cents - e.net_cents)}</span>` : ''}</td>
    <td>${canEdit && r.received_cents == null ? html`<form method="post" action="/conciliacao/${r.id}/caiu" class="inline tight">
        <label class="sr" for="rc${r.id}">Valor que caiu</label><input id="rc${r.id}" name="received" inputmode="decimal" size="7" placeholder="${cents(e.net_cents)}">
        <label class="sr" for="rd${r.id}">Dia</label><input id="rd${r.id}" type="date" name="received_on" value="${today}" max="${today}" min="${r.sold_on}">
        <button class="sm" type="submit">Caiu</button></form>` : ''}
      ${canEdit && r.received_cents != null ? html`<form method="post" action="/conciliacao/${r.id}/desfazer" class="inline tight"><button class="sm ghost" type="submit">Desfazer</button></form>` : ''}
      ${canApprove ? del(`/conciliacao/${r.id}/apagar`, 'Apagar esta venda no cartão?') : ''}</td></tr>`;
}

function cardPage({ month, current, today, rows, pending, summary, machines, canEdit, canApprove, hasStore, saved, error }) {
  const table = (list) => html`<table class="stack"><thead><tr><th>Venda</th><th>Tipo</th><th>Bruto</th><th>Deve cair</th><th>Situação</th><th></th></tr></thead><tbody>
    ${list.map((r) => cardRow(r, { canEdit, canApprove, today }))}</tbody></table>`;
  return html`<div class="top"><div><h1>Conciliação das maquininhas · ${monthFull(month)}</h1>
    <p class="mute">Anote as vendas no cartão do dia (o total por maquininha e tipo, como sai no relatório dela). O app usa a taxa e o prazo de cada maquininha para
      dizer quanto deve cair na conta e em que dia, e mostra o que não caiu ou caiu com valor diferente.</p></div>
    <div class="acts end">${monthNav('/conciliacao', month, current)}<a class="btn sm ghost" href="/maquininhas">Taxas das maquininhas</a></div></div>
  ${flash(saved)}${error && CARD_ERR[error] ? errorBox(CARD_ERR[error]) : ''}
  <div class="kpis"><div><b>${R(summary.toReceive)}</b><span>ainda para cair</span></div><div><b>${R(summary.next7)}</b><span>cai nos próximos 7 dias</span></div>
    <div><b class="${summary.atrasada ? 'up' : ''}">${summary.atrasada}</b><span>${summary.atrasada === 1 ? 'venda não caiu no dia' : 'vendas não caíram no dia'} (${R(summary.lateCents)})</span></div>
    <div><b>${R(summary.feeCents)}</b><span>de taxas nas vendas da lista</span></div></div>
  ${!machines.length ? html`<div class="card"><p>Cadastre as maquininhas com as taxas em <a href="/maquininhas">Taxas das maquininhas</a> para começar.</p></div>`
    : canEdit ? html`<form method="post" action="/conciliacao" class="card stackform"><h2>Anotar venda no cartão</h2><div class="grid2">
      <label>Maquininha<select name="machine_id" required>${machines.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</select></label>
      <label>Tipo<select name="kind">${opts(CARD_KINDS, 'debito')}</select></label>
      <label>Valor vendido (R$)<input name="gross" inputmode="decimal" maxlength="12" required placeholder="1.250,00"></label>
      <label>Parcelas (só no parcelado)<input name="installments" inputmode="numeric" maxlength="2" placeholder="3"></label>
      <label>Dia da venda<input type="date" name="sold_on" value="${today}" max="${today}" min="${addDays(today, -400)}"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Total do dia no relatório da maquininha"></label></div>
      <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : pickStore}
  ${pending.length ? html`<div class="card"><h2>De meses anteriores, ainda sem cair</h2>${table(pending)}</div>` : ''}
  ${rows.length ? html`<div class="card"><h2>Vendas de ${monthFull(month)}</h2>${table(rows)}
    <p class="hint">“Caiu certo” aceita diferença de até 1% (ou R$ 1,00) por arredondamento da maquininha. Prazos em dias corridos.</p></div>`
    : html`<div class="card empty"><p class="mute">Nenhuma venda no cartão anotada neste mês.</p></div>`}
  ${machines.length && canApprove ? html`<form method="post" action="/conciliacao/prazos" class="card stackform"><h2>Prazo de cada maquininha</h2>
    <p class="mute small">Em quantos dias o dinheiro cai na conta. Em branco: débito em 1 dia, crédito em 30 dias e Pix na hora. No parcelado, cada parcela cai a cada “prazo do crédito”.
      Mudar o prazo vale para as próximas vendas.</p>
    <table class="stack"><thead><tr><th>Maquininha</th><th>Débito (dias)</th><th>Crédito (dias)</th><th>Pix (dias)</th></tr></thead><tbody>
    ${machines.map((m) => html`<tr><td data-l="Maquininha"><b>${m.name}</b></td>
      <td data-l="Débito"><input name="debit_days[m${m.id}]" inputmode="numeric" size="4" value="${m.debit_days ?? ''}" aria-label="Débito, ${m.name}"></td>
      <td data-l="Crédito"><input name="credit_days[m${m.id}]" inputmode="numeric" size="4" value="${m.credit_days ?? ''}" aria-label="Crédito, ${m.name}"></td>
      <td data-l="Pix"><input name="pix_days[m${m.id}]" inputmode="numeric" size="4" value="${m.pix_days ?? ''}" aria-label="Pix, ${m.name}"></td></tr>`)}</tbody></table>
    <button class="ghost" type="submit">Salvar prazos</button></form>` : ''}`;
}

// ---------- 2. Fotos e comprovantes ----------

function photosPage({ rows, kind, ref, sources, canEdit, hasStore, canApprove, me, saved, error }) {
  return html`<div class="top"><div><h1>Fotos e comprovantes</h1>
    <p class="mute">Guarde a foto do comprovante de uma conta paga, da mercadoria avariada, da reclamação de um cliente, de um documento da loja ou da nota no recebimento.
      As fotos ficam no banco do Cota Fácil e entram na cópia de segurança dele.</p></div>
    <div class="acts end">${kind ? html`<a class="btn sm ghost" href="/fotos">Ver todas</a>` : ''}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canEdit ? html`<form method="post" action="/fotos" class="card stackform" data-photo-form><h2>Guardar foto ou PDF</h2><div class="grid2">
      <label>De quê<select name="kind" data-photo-kind>${opts(PHOTO_KINDS, kind || 'conta')}</select></label>
      ${Object.entries(sources).filter(([k]) => k !== 'outro').map(([k, list]) => html`<label data-photo-ref="${k}">${PHOTO_KINDS[k]}<select name="ref_${k}">
        <option value="">Escolha</option>${list.map((x) => html`<option value="${x.id}"${kind === k && ref === x.id ? html` selected` : ''}>${x.label}</option>`)}</select></label>`)}
      <label class="grow">Arquivo<input type="file" accept="image/*,application/pdf" capture="environment" data-photo="photo" required></label>
      <label class="grow">Legenda<input name="caption" maxlength="140" placeholder="Comprovante do Pix"></label></div>
      <input type="hidden" name="photo">
      <p class="hint" data-photo-msg>A foto é diminuída no próprio celular antes de mandar (até 1,5 MB). PDF vai como está. Precisa do JavaScript ligado no navegador.</p>
      <button class="pri" type="submit">Guardar</button></form>` : hasStore ? readOnly : pickStore}
  ${rows.length ? html`<div class="card"><h2>${kind ? PHOTO_KINDS[kind] : 'Arquivos guardados'}</h2><ul class="photos">
    ${rows.map((p) => html`<li><a href="/fotos/${p.id}/arquivo" target="_blank" rel="noopener">${p.mime === 'application/pdf'
      ? html`<span class="pdf">PDF</span>` : html`<img src="/fotos/${p.id}/arquivo" alt="${p.caption || PHOTO_KINDS[p.kind]}" loading="lazy">`}</a>
      <div><b>${p.caption || PHOTO_KINDS[p.kind]}</b><br><span class="mute small">${PHOTO_KINDS[p.kind]}${p.refLabel ? html` · ${p.refHref ? html`<a href="${p.refHref}">${p.refLabel}</a>` : p.refLabel}` : ''}</span>
        <br><span class="mute small">${sizeText(p.size)} · ${p.created_by} · ${brDay(p.created_at.slice(0, 10))}</span>
        ${p.ref_id ? html`<br><a class="small" href="/fotos?tipo=${p.kind}&ref=${p.ref_id}">Só deste item</a>` : ''}
        ${canApprove || p.created_by === me ? del(`/fotos/${p.id}/apagar`, 'Apagar este arquivo?') : ''}</div></li>`)}</ul></div>`
    : html`<div class="card empty"><p class="mute">Nenhum arquivo guardado${kind ? ' deste tipo' : ''}.</p></div>`}`;
}

// ---------- 3. Avisos no celular ----------

function pushPage({ subs, publicKey, kinds, canBills, saved }) {
  return html`<div class="top"><div><h1>Avisos no celular</h1>
    <p class="mute">O celular mostra um aviso quando um fornecedor responde, quando há conta atrasada ou vencendo em até 2 dias e quando uma entrega passou do dia.
      Funciona sem o e-mail. Ligue em cada aparelho que você usa.</p></div></div>
  ${flash(saved)}
  <div class="card" data-push="${publicKey}"><h2>Este aparelho</h2>
    <p data-push-msg class="mute">Para receber os avisos, toque em ligar e permita as notificações quando o navegador perguntar.</p>
    <p><button class="pri" type="button" data-push-on>Ligar os avisos neste aparelho</button></p>
    <p class="hint">No iPhone, os avisos só funcionam com o Cota Fácil na tela de início: no Safari, toque em Compartilhar e depois em “Adicionar à Tela de Início”, abra por lá e ligue aqui.
      Se o navegador bloqueou as notificações, libere nas configurações do site.</p></div>
  ${subs.length ? html`<form method="post" action="/conta/celular/tipos" class="card stackform"><h2>Quais avisos</h2>
      ${Object.entries(PUSH_KINDS).filter(([k]) => k !== 'contas' || canBills).map(([k, label]) => html`<label class="check"><input type="checkbox" name="kinds" value="${k}"${kinds.includes(k) ? html` checked` : ''}> ${label}</label>`)}
      <p class="hint">No máximo um aviso de contas e um de entregas por dia, a partir das 8h. Resposta de fornecedor: no máximo um a cada 30 minutos por fornecedor.</p>
      <button class="ghost" type="submit">Salvar</button></form>
    <div class="card"><h2>Aparelhos com aviso ligado</h2><table class="stack"><thead><tr><th>Aparelho</th><th>Ligado em</th><th>Último aviso</th><th></th></tr></thead><tbody>
      ${subs.map((s) => html`<tr><td data-l="Aparelho">${s.device || 'Navegador'}</td><td data-l="Ligado em">${brDay(s.created_at.slice(0, 10))}</td>
        <td data-l="Último aviso">${s.last_ok_at ? brDay(s.last_ok_at.slice(0, 10)) : html`<span class="mute">nenhum ainda</span>`}</td>
        <td>${del(`/conta/celular/${s.id}/remover`, 'Parar os avisos neste aparelho?', 'Tirar')}</td></tr>`)}</tbody></table>
      <form method="post" action="/conta/celular/testar" class="inline"><button class="ghost" type="submit">Mandar um aviso de teste</button></form></div>`
    : html`<div class="card empty"><p class="mute">Nenhum aparelho seu está com os avisos ligados.</p></div>`}`;
}

// ---------- 4. Catálogo para clientes ----------

const CAT_HINT = 'Só aparecem produtos com preço de venda. Ponha o preço em Preços de venda, ou deixe sem preço para o cliente perguntar.';

function catalogSetup({ catalog: c, url, products, chosen, orders, shop, canEdit, saved, error }) {
  const groups = new Map();
  for (const p of products) { const k = p.category || 'Sem categoria'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  return html`<div class="top"><div><h1>Catálogo para clientes</h1>
    <p class="mute">Uma página com os produtos e preços que você escolher, para mandar o link aos clientes. O cliente escolhe as quantidades e faz o pedido:
      ele entra em Encomendas de clientes e o cliente pode avisar a loja pelo WhatsApp com o pedido pronto. O catálogo não mostra estoque, custo nem nada da conta.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/encomendas">Encomendas de clientes</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${c && c.enabled ? html`<div class="card"><h2>Link do catálogo</h2><p><a href="${url}" target="_blank" rel="noopener">${url}</a>
      <button class="sm ghost" type="button" data-copy="${url}">Copiar</button></p>
      ${canEdit ? html`<form method="post" action="/catalogo/novo-link" class="inline" data-confirm="Criar um link novo? O link antigo para de funcionar."><button class="sm ghost" type="submit">Trocar o link</button></form>` : ''}</div>` : ''}
  ${canEdit ? html`<form method="post" action="/catalogo" class="card stackform"><h2>Como o catálogo aparece</h2><div class="grid2">
      <label>Nome no catálogo<input name="title" maxlength="80" value="${c ? c.title : shop}" required></label>
      <label>WhatsApp da loja<input name="whatsapp" inputmode="tel" maxlength="30" value="${c ? c.whatsapp : ''}" placeholder="(62) 99999-0000"></label>
      <label class="grow">Recado no alto<input name="note" maxlength="300" value="${c ? c.note : ''}" placeholder="Entregamos no bairro. Pedido até as 16h sai no mesmo dia."></label></div>
      <label class="check"><input type="checkbox" name="take_orders"${!c || c.take_orders ? html` checked` : ''}> Aceitar pedido pelo catálogo (cai em Encomendas de clientes)</label>
      <label class="check"><input type="checkbox" name="enabled"${c && c.enabled ? html` checked` : ''}> Catálogo ligado (quem tem o link consegue abrir)</label>
      <button class="pri" type="submit">Salvar</button></form>`
    : html`<p class="hint">Só o dono da conta ou quem aprova compras mexe no catálogo.</p>`}
  ${c && canEdit ? html`<form method="post" action="/catalogo/produtos" class="card stackform"><h2>Produtos no catálogo</h2><p class="hint">${CAT_HINT}</p>
      ${products.length ? [...groups.entries()].map(([g, list]) => html`<fieldset><legend>${g}</legend>${list.map((p) => html`<label class="check"><input type="checkbox" name="product_id" value="${p.id}"${chosen.has(p.id) ? html` checked` : ''}>
        ${p.name} <span class="mute small">${p.sale_cents != null ? `${R(p.sale_cents)}/${p.unit}` : 'sem preço de venda'}</span></label>`)}</fieldset>`)
        : html`<p class="mute">Nenhum produto na lista ainda.</p>`}
      <button class="pri" type="submit">Salvar produtos</button></form>` : ''}
  ${orders.length ? html`<div class="card"><h2>Pedidos recebidos pelo catálogo</h2><table class="stack"><thead><tr><th>Nº</th><th>Cliente</th><th>Itens</th><th>Total</th><th>Quando</th></tr></thead><tbody>
    ${orders.map((o) => html`<tr><td data-l="Nº">${o.id}</td><td data-l="Cliente">${o.customer}${o.phone ? html`<br><span class="mute small">${o.phone}</span>` : ''}</td>
      <td data-l="Itens">${o.lines}</td><td data-l="Total">${R(o.total_cents)}</td><td data-l="Quando">${brDay(o.created_at.slice(0, 10))} ${o.created_at.slice(11, 16)} (UTC)</td></tr>`)}</tbody></table>
    <p class="hint">Os itens estão em <a href="/encomendas">Encomendas de clientes</a>, com o número do pedido na observação.</p></div>` : ''}`;
}

function catalogPublic({ c, shop, store, products, token, error, values }) {
  const groups = new Map();
  for (const p of products) { const k = p.category || 'Produtos'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const q = values.qty || {};
  return html`<div class="vitrine"><h1>${shop}</h1>
    ${store && (store.address || store.hours) ? html`<p class="mute">${store.address}${store.address && store.hours ? ' · ' : ''}${store.hours}</p>` : ''}
    ${c.note ? html`<p>${c.note}</p>` : ''}
    ${error ? errorBox(error) : ''}
    ${!products.length ? html`<div class="card empty"><p class="mute">A loja ainda não pôs produtos no catálogo.</p></div>` : html`
    <form method="post" action="/v/${token}/pedido" class="stackform" data-cart>
      ${[...groups.entries()].map(([g, list]) => html`<div class="card"><h2>${g}</h2><table class="stack"><tbody>
        ${list.map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b></td><td data-l="Preço">${p.sale_cents != null ? html`${R(p.sale_cents)}<span class="mute small"> / ${p.unit}</span>` : html`<span class="mute">consulte</span>`}</td>
          <td data-l="Quantidade"><label class="sr" for="q${p.id}">Quantidade de ${p.name}</label><input id="q${p.id}" name="qtd[p${p.id}]" inputmode="decimal" size="5" maxlength="7"
            value="${q[`p${p.id}`] || ''}" placeholder="0" data-price="${p.sale_cents ?? ''}"> ${p.unit}</td></tr>`)}</tbody></table></div>`)}
      ${c.take_orders ? html`<div class="card"><h2>Seu pedido</h2><p data-cart-total class="big"></p><div class="grid2">
        <label>Seu nome<input name="customer" maxlength="60" required value="${values.customer || ''}" autocomplete="name"></label>
        <label>Telefone (opcional)<input name="phone" inputmode="tel" maxlength="20" value="${values.phone || ''}" autocomplete="tel"></label>
        <label class="grow">Observação<input name="note" maxlength="300" value="${values.note || ''}" placeholder="Entregar à tarde, pão bem assado..."></label></div>
        <p class="hint">Os preços podem mudar e a loja confirma o pedido com você. Seu nome e telefone vão só para a loja.</p>
        <button class="pri" type="submit">Fazer o pedido</button></div>` : html`<p class="hint">Para pedir, chame a loja${c.whatsapp ? ' no WhatsApp' : ''}.</p>`}
    </form>`}
    <p class="small mute">Catálogo feito no Cota Fácil.</p></div>`;
}

const catalogGone = () => html`<div class="vitrine"><h1>Catálogo fora do ar</h1><p class="mute">Este link não está funcionando. Peça o link novo para a loja.</p></div>`;

function catalogDone({ shop, orderId, cart, wa }) {
  return html`<div class="vitrine"><h1>Pedido nº ${orderId} anotado</h1>
    <p>${shop} recebeu seu pedido com ${plural(cart.items.length, 'item', 'itens')}${cart.total ? html`, total estimado de <b>${R(cart.total)}</b>` : ''}.</p>
    <ul>${cart.items.map((i) => html`<li>${qtyText(i.qty)} ${i.product.unit} ${i.product.name}${i.cents != null ? ` · ${R(i.cents)}` : ''}</li>`)}</ul>
    ${wa ? html`<p><a class="btn pri" href="${wa}" target="_blank" rel="noopener">Avisar a loja no WhatsApp</a></p>
      <p class="hint">Abre o WhatsApp com o pedido já escrito. É só mandar.</p>` : html`<p class="hint">A loja vai entrar em contato para confirmar.</p>`}</div>`;
}

// ---------- 5. Lote e recall ----------

function recallList({ recalls, lots, lotCount, products, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Lote e recall</h1>
    <p class="mute">Quando o fornecedor, o fabricante ou a Anvisa recolhe um lote, anote aqui: o app procura nos recebimentos se a loja recebeu esse lote, de quem,
      quando e se ainda tem na loja. Para funcionar, anote o lote no recebimento, junto com a validade (no pedido entregue ou em Validades).</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/validades">Validades</a></div></div>
  ${flash(saved)}${error ? errorBox('Confira o código do lote e a data do aviso.') : ''}
  <div class="kpis"><div><b>${lotCount}</b><span>${lotCount === 1 ? 'recebimento com lote anotado' : 'recebimentos com lote anotado'}</span></div>
    <div><b>${recalls.filter((r) => !r.closed_at).length}</b><span>recalls em aberto</span></div></div>
  ${canEdit ? html`<form method="post" action="/recall" class="card stackform"><h2>Anotar recall</h2><div class="grid2">
      <label>Produto da lista<select name="product_id"><option value="">Qualquer produto com esse lote</option>${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>
      <label>Ou o nome do produto<input name="product_name" maxlength="120" placeholder="Leite UHT integral 1 L"></label>
      <label>Código do lote<input name="lot_code" maxlength="40" required placeholder="L23045"></label>
      <label>Quem avisou<select name="source">${opts(RECALL_SOURCES, 'fornecedor')}</select></label>
      <label>Dia do aviso<input type="date" name="announced_on" value="${today}" max="${today}"></label>
      <label class="grow">Motivo<input name="reason" maxlength="300" placeholder="Risco de contaminação"></label></div>
      <button class="pri" type="submit">Anotar e procurar</button></form>` : readOnly}
  ${recalls.length ? html`<div class="card"><h2>Recalls</h2><table class="stack"><thead><tr><th>Produto e lote</th><th>Aviso</th><th>Na loja</th><th></th></tr></thead><tbody>
    ${recalls.map((r) => html`<tr><td data-l="Produto"><b>${r.product_name || 'Produto não informado'}</b><br><span class="mute small">lote ${r.lot_code}</span></td>
      <td data-l="Aviso">${brDay(r.announced_on)}<br><span class="mute small">${RECALL_SOURCES[r.source]}</span></td>
      <td data-l="Na loja">${r.matches ? html`<span class="badge warn">${plural(r.matches, 'recebimento', 'recebimentos')}</span>` : html`<span class="mute">não achado</span>`}${r.closed_at ? html` <span class="badge ok">encerrado</span>` : ''}</td>
      <td><a class="btn sm ghost" href="/recall/${r.id}">Abrir</a></td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nenhum recall anotado.</p></div>`}
  ${lots.length ? html`<div class="card"><h2>Últimos lotes anotados</h2><table class="stack"><tbody>
    ${lots.map((l) => html`<tr><td data-l="Produto">${l.name}</td><td data-l="Lote"><b>${l.lot_code}</b></td><td data-l="Validade">${brDay(l.expires_on)}</td><td data-l="De">${l.supplier || ''}</td></tr>`)}
    </tbody></table></div>` : ''}`;
}

function recallPage({ recall: r, matches, actions, canEdit, canApprove, saved, error }) {
  const byLot = new Map();
  for (const a of actions) { const k = a.lot_id || 0; if (!byLot.has(k)) byLot.set(k, []); byLot.get(k).push(a); }
  const actionForm = (lot) => html`<form method="post" action="/recall/${r.id}/acoes" class="inline tight">${lot ? html`<input type="hidden" name="lot_id" value="${lot.id}">` : ''}
    <label class="sr" for="ac${lot ? lot.id : 0}">Providência</label><select id="ac${lot ? lot.id : 0}" name="action">${opts(RECALL_ACTIONS, 'retirado')}</select>
    <label class="sr" for="aq${lot ? lot.id : 0}">Quantidade</label><input id="aq${lot ? lot.id : 0}" name="qty" inputmode="decimal" size="5" placeholder="qtd">
    <label class="sr" for="an${lot ? lot.id : 0}">Observação</label><input id="an${lot ? lot.id : 0}" name="note" maxlength="200" size="14" placeholder="observação">
    <button class="sm" type="submit">Anotar</button></form>`;
  const acts = (list) => (list && list.length ? html`<ul class="plain small">${list.map((a) => html`<li>${RECALL_ACTIONS[a.action]}${a.qty != null ? `, ${qtyText(a.qty)}` : ''}${a.note ? ` · ${a.note}` : ''} <span class="mute">(${a.created_by}, ${brDay(a.created_at.slice(0, 10))})</span></li>`)}</ul>` : '');
  return html`<div class="top"><div><h1>Recall: ${r.product_name || 'produto não informado'}</h1>
    <p class="mute">Lote <b>${r.lot_code}</b> · aviso de ${brDay(r.announced_on)} por ${RECALL_SOURCES[r.source]}${r.reason ? ` · ${r.reason}` : ''}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/recall">Todos os recalls</a></div></div>
  ${flash(saved)}${error ? errorBox('Confira a providência e a quantidade.') : ''}
  ${matches.length ? html`<div class="card notice"><h2>A loja recebeu este lote</h2><p>${plural(matches, 'recebimento bate', 'recebimentos batem')} com o lote ${r.lot_code}.
      Tire da venda o que ainda tem, separe e combine a troca com o fornecedor.</p></div>`
    : html`<div class="card"><h2>Nenhum recebimento com este lote</h2><p class="mute">O app não achou o lote ${r.lot_code} nos recebimentos com lote anotado${r.product_name ? ` de ${r.product_name}` : ''}.
      Se a loja não anota o lote no recebimento, confira na gôndola e no estoque.</p></div>`}
  ${matches.length ? html`<div class="card"><h2>Onde está</h2><table class="stack"><thead><tr><th>Produto</th><th>Recebido</th><th>Na loja</th><th>Providências</th></tr></thead><tbody>
    ${matches.map((l) => html`<tr><td data-l="Produto"><b>${l.name}</b><br><span class="mute small">lote ${l.lot_code} · vence ${brDay(l.expires_on)}</span></td>
      <td data-l="Recebido">${brDay(l.created_at.slice(0, 10))}${l.supplier ? html`<br><span class="mute small">de ${l.supplier}</span>` : ''}${l.quote_id ? html`<br><a class="small" href="/cotacoes/${l.quote_id}/pedidos">ver pedido</a>` : ''}</td>
      <td data-l="Na loja">${l.closed_at ? html`<span class="mute">baixado (${l.closed_reason === 'perda' ? 'perda' : 'acabou'})</span>` : html`<b>${qtyText(l.qty)} ${l.unit}</b>`}</td>
      <td data-l="Providências">${acts(byLot.get(l.id))}${canEdit ? actionForm(l) : ''}</td></tr>`)}</tbody></table></div>` : ''}
  ${byLot.get(0) || (canEdit && !matches.length) ? html`<div class="card"><h2>Providências gerais</h2>${acts(byLot.get(0))}${canEdit ? actionForm(null) : ''}</div>` : ''}
  ${canEdit ? html`<div class="card acts">
    <form method="post" action="/recall/${r.id}/tarefa" class="inline"><button class="ghost" type="submit">Criar tarefa para a equipe tirar da venda</button></form>
    <form method="post" action="/recall/${r.id}/encerrar" class="inline"><button class="ghost" type="submit">${r.closed_at ? 'Reabrir o recall' : 'Encerrar o recall'}</button></form>
    ${canApprove ? del(`/recall/${r.id}/apagar`, 'Apagar este recall e as providências?') : ''}
    <a class="btn ghost" href="/trocas">Trocas com fornecedor</a></div>` : ''}`;
}

// ---------- 6. Reciclagem e descarte ----------

function recyclingPage({ rows, report, year, month, current, today, buyers, canEdit, hasStore, canApprove, saved, error }) {
  return html`<div class="top"><div><h1>Reciclagem e descarte · ${monthFull(month)}</h1>
    <p class="mute">Papelão, plástico, óleo de fritura e latinha vendidos para o reciclador: quanto saiu, por quanto e quem buscou. O valor entra como receita em Resultado do mês.
      Guarde aqui também o número do comprovante de descarte do óleo.</p></div>
    <div class="acts end">${monthNav('/reciclagem', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox('Confira o material, a quantidade, o valor e o dia.') : ''}
  <div class="kpis"><div><b>${R(report.total)}</b><span>recebido no mês</span></div><div><b>${report.count}</b><span>${report.count === 1 ? 'venda no mês' : 'vendas no mês'}</span></div>
    <div><b>${R(year.total)}</b><span>recebido em ${month.slice(0, 4)}</span></div></div>
  ${canEdit ? html`<form method="post" action="/reciclagem" class="card stackform"><h2>Anotar venda ou descarte</h2><div class="grid2">
      <label>Material<select name="material">${opts(MATERIALS, 'papelao')}</select></label>
      <label>Quantidade (kg ou litros)<input name="qty" inputmode="decimal" maxlength="10" required placeholder="120"></label>
      <label>Preço por kg ou litro (R$)<input name="unit_price" inputmode="decimal" maxlength="10" placeholder="0,45"></label>
      <label>Ou o total recebido (R$)<input name="total" inputmode="decimal" maxlength="12" placeholder="54,00"></label>
      <label>Quem buscou<input name="buyer" maxlength="80" list="recicladores" placeholder="Cooperativa Recicla Bem"></label>
      <label>Comprovante<input name="document" maxlength="60" placeholder="Recibo 1234"></label>
      <label>Dia<input type="date" name="sold_on" value="${today}" max="${today}" min="${addDays(today, -400)}"></label>
      <label class="grow">Observação<input name="note" maxlength="200"></label></div>
      ${namesList('recicladores', buyers)}
      <p class="hint">Descarte sem pagamento (óleo levado pela coleta, por exemplo): deixe o preço em branco.</p>
      <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : pickStore}
  ${report.groups.length ? html`<div class="card"><h2>Por material</h2><table class="stack"><thead><tr><th>Material</th><th>Quantidade</th><th>Recebido</th><th>Média</th></tr></thead><tbody>
    ${report.groups.map((g) => html`<tr><td data-l="Material"><b>${g.label}</b></td><td data-l="Quantidade">${qtyText(g.qty)} ${g.unit}</td><td data-l="Recebido">${R(g.cents)}</td>
      <td data-l="Média">${g.qty ? `${R(Math.round(g.cents / g.qty))}/${g.unit}` : ''}</td></tr>`)}</tbody></table></div>` : ''}
  ${rows.length ? html`<div class="card"><h2>Lançamentos do mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Material</th><th>Valor</th><th>Quem buscou</th><th></th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Dia">${shortDay(r.sold_on)}</td><td data-l="Material">${qtyText(r.qty)} ${(MATERIALS[r.material] || MATERIALS.outro).unit} de ${(MATERIALS[r.material] || MATERIALS.outro).label}${r.note ? html`<br><span class="mute small">${r.note}</span>` : ''}</td>
      <td data-l="Valor">${R(r.total_cents)}</td><td data-l="Quem buscou">${r.buyer}${r.document ? html`<br><span class="mute small">${r.document}</span>` : ''}</td>
      <td>${canApprove ? del(`/reciclagem/${r.id}/apagar`, 'Apagar este lançamento?') : ''}</td></tr>`)}</tbody></table></div>`
    : html`<div class="card empty"><p class="mute">Nada anotado neste mês.</p></div>`}`;
}

// ---------- 7. Cheques recebidos de clientes ----------

function chequeActions(c, { suppliers, today }) {
  const next = c.status === 'carteira' ? ['depositado', 'repassado', 'devolvido'] : c.status === 'depositado' ? ['compensado', 'devolvido']
    : c.status === 'devolvido' ? ['carteira', 'compensado'] : [];
  if (!next.length) return '';
  return html`<details><summary class="small">Mudar situação</summary><form method="post" action="/cheques-recebidos/${c.id}/situacao" class="stackform">
    <label>Situação<select name="status">${next.map((s) => html`<option value="${s}">${s === 'carteira' ? 'Voltou para a gaveta (reapresentar)' : s === 'compensado' && c.status === 'devolvido' ? 'Cliente pagou' : RCHEQUE_STATUS[s]}</option>`)}</select></label>
    <label>Dia<input type="date" name="status_on" value="${today}" max="${today}"></label>
    ${next.includes('devolvido') ? html`<label>Motivo da devolução<select name="reason"><option value="">Só se devolvido</option>${Object.entries(RETURN_REASONS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>` : ''}
    ${next.includes('repassado') ? html`<label>Repassado para (fornecedor)<select name="supplier_id"><option value="">Só se repassado</option>${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
      <label>Ou para quem<input name="passed_to" maxlength="80"></label>` : ''}
    <button class="sm" type="submit">Salvar</button></form></details>`;
}

function receivedChequesPage({ buckets: b, today, customers, suppliers, canEdit, hasStore, canApprove, saved, error }) {
  const row = (c) => html`<tr><td data-l="Cliente"><b>${c.customer}</b>${c.phone ? html`<br><span class="mute small">${c.phone}</span>` : ''}</td>
    <td data-l="Cheque">${R(c.amount_cents)}<br><span class="mute small">${[c.bank, c.number && `nº ${c.number}`].filter(Boolean).join(' · ')}</span></td>
    <td data-l="Bom para">${brDay(c.good_on)}${c.status === 'carteira' && c.good_on <= today ? html` <span class="badge warn">depositar</span>` : ''}</td>
    <td data-l="Situação">${RCHEQUE_STATUS[c.status]}${c.status_on ? html`<br><span class="mute small">${brDay(c.status_on)}</span>` : ''}
      ${c.return_reason ? html`<br><span class="small up">${RETURN_REASONS[c.return_reason] || c.return_reason}</span>` : ''}${c.passed_to ? html`<br><span class="small">para ${c.passed_to}</span>` : ''}</td>
    <td>${canEdit ? chequeActions(c, { suppliers, today }) : ''}${canApprove ? del(`/cheques-recebidos/${c.id}/apagar`, 'Apagar este cheque?') : ''}</td></tr>`;
  const table = (title, list) => (list.length ? html`<div class="card"><h2>${title}</h2><table class="stack"><thead><tr><th>Cliente</th><th>Cheque</th><th>Bom para</th><th>Situação</th><th></th></tr></thead><tbody>
    ${list.map(row)}</tbody></table></div>` : '');
  return html`<div class="top"><div><h1>Cheques recebidos de clientes</h1>
    <p class="mute">Cheques pré-datados que a loja recebeu: o dia de depositar, os que voltaram e os que foram repassados a fornecedor. Os cheques que a loja emite ficam em
      <a href="/cheques">Cheques emitidos</a>.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(b.drawerCents)}</b><span>na gaveta</span></div><div><b class="${b.toDeposit.length ? 'up' : ''}">${b.toDeposit.length}</b><span>para depositar</span></div>
    <div><b class="${b.returned.length ? 'up' : ''}">${R(b.returnedCents)}</b><span>em cheques devolvidos</span></div></div>
  ${canEdit ? html`<form method="post" action="/cheques-recebidos" class="card stackform"><h2>Anotar cheque</h2><div class="grid2">
      <label>Cliente<input name="customer" maxlength="80" required list="clientes-cheque"></label>
      <label>Telefone<input name="phone" inputmode="tel" maxlength="20"></label>
      <label>Valor (R$)<input name="amount" inputmode="decimal" maxlength="12" required placeholder="350,00"></label>
      <label>Banco<input name="bank" maxlength="40" placeholder="Caixa"></label>
      <label>Número do cheque<input name="number" maxlength="20"></label>
      <label>Recebido em<input type="date" name="received_on" value="${today}" max="${today}"></label>
      <label>Bom para<input type="date" name="good_on" min="${addDays(today, -400)}" placeholder="em branco: à vista"></label>
      <label class="grow">Observação<input name="note" maxlength="200" placeholder="Compra de material de festa"></label></div>
      ${namesList('clientes-cheque', customers)}
      <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : pickStore}
  ${table('Para depositar', b.toDeposit)}${table('Devolvidos', b.returned)}${table('Esperando a data', b.waiting)}${table('Depositados, compensados e repassados (90 dias)', b.done)}
  ${!b.toDeposit.length && !b.returned.length && !b.waiting.length && !b.done.length ? html`<div class="card empty"><p class="mute">Nenhum cheque de cliente anotado.</p></div>` : ''}`;
}

// ---------- 8. Resultado do mês ----------

function resultPage({ month, current, result: r, history, storeName }) {
  const line = (label, value, { sign = '', strong = false, hint = '' } = {}) => html`<tr><td>${strong ? html`<b>${label}</b>` : label}${hint ? html`<br><span class="mute small">${hint}</span>` : ''}</td>
    <td class="n">${strong ? html`<b class="${value < 0 ? 'up' : ''}">${sign}${R(value)}</b>` : html`${sign}${R(value)}`}</td></tr>`;
  return html`<div class="top"><div><h1>Resultado do mês · ${monthFull(month)}</h1>
    <p class="mute">Uma conta simples de quanto sobrou: vendas e outras receitas, menos a mercadoria comprada e as despesas pagas no mês${storeName ? `, em ${storeName}` : ''}.
      Não é a contabilidade da empresa: serve para acompanhar o mês. Retiradas do dono não entram.</p></div>
    <div class="acts end">${monthNav('/resultado', month, current)}</div></div>
  <div class="kpis"><div><b class="${r.result < 0 ? 'up' : 'ok'}">${R(r.result)}</b><span>${r.result < 0 ? 'faltou no mês' : 'sobrou no mês'}</span></div>
    <div><b>${r.marginPct == null ? '—' : pct(r.marginPct)}</b><span>da venda que sobrou</span></div>
    <div><b>${r.purchasesPct == null ? '—' : pct(r.purchasesPct)}</b><span>da venda foi para mercadoria</span></div></div>
  ${!r.sales ? html`<p class="hint notice">Sem vendas anotadas neste mês. Anote em <a href="/vendas">Vendas do dia</a> (ou mande pelo sistema da loja em Conexão com o sistema da loja).</p>` : ''}
  <div class="card"><table><tbody>
    ${line('Vendas', r.sales, { hint: `${plural(r.salesDays, 'dia anotado', 'dias anotados')} em Vendas do dia` })}
    ${r.recycling ? line('Reciclagem', r.recycling, { sign: '+ ' }) : ''}
    ${r.funds ? line('Verbas de fornecedor recebidas em dinheiro', r.funds, { sign: '+ ' }) : ''}
    ${line('Mercadoria comprada', r.purchases, { sign: '− ', hint: 'pedidos fechados no mês (o mesmo de Compras sobre vendas)' })}
    ${line('Sobra depois da mercadoria', r.gross, { strong: true })}
    ${line('Contas pagas que não são mercadoria', r.bills, { sign: '− ', hint: 'aluguel, luz, impostos, salários lançados em A pagar...' })}
    ${line('Despesas do caixa', r.cash, { sign: '− ' })}
    ${r.staff ? line('Pagamento da equipe fora de A pagar', r.staff, { sign: '− ', hint: 'fechamentos não lançados em A pagar e adiantamentos' }) : ''}
    ${r.cardFees ? line('Taxas das maquininhas', r.cardFees, { sign: '− ', hint: 'das vendas anotadas na conciliação' }) : ''}
    ${line('Resultado do mês', r.result, { strong: true })}
  </tbody></table></div>
  <div class="card"><h2>Últimos 6 meses</h2><table class="stack"><thead><tr><th>Mês</th><th>Vendas</th><th>Mercadoria</th><th>Despesas</th><th>Resultado</th></tr></thead><tbody>
    ${history.map((h) => html`<tr><td data-l="Mês"><a href="/resultado?mes=${h.month}">${monthShort(h.month)}</a></td><td data-l="Vendas">${R(h.revenue)}</td><td data-l="Mercadoria">${R(h.purchases)}</td>
      <td data-l="Despesas">${R(h.expenses)}</td><td data-l="Resultado"><b class="${h.result < 0 ? 'up' : ''}">${R(h.result)}</b></td></tr>`)}</tbody></table>
    <p class="hint">Mercadoria conta no mês em que o pedido foi fechado, não no mês em que foi paga. Contas pagas de pedido ou de nota de compra não entram nas despesas, para não contar duas vezes.</p></div>`;
}

// ---------- 9. Conexão com o sistema da loja (API) ----------

function apiPage({ keys, stores, token, base, error, saved }) {
  const active = keys.filter((k) => !k.revoked_at);
  return html`<div class="top"><div><h1>Conexão com o sistema da loja</h1>
    <p class="mute">Para o sistema do caixa ou o ERP mandar sozinho as vendas do dia, os preços de venda e o estoque, sem ninguém digitar. Crie uma chave e passe para quem cuida do sistema.
      A chave só faz o que você marcar, só na loja escolhida, e pode ser desligada a qualquer hora.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${token ? html`<div class="card notice"><h2>Chave criada</h2><p>Copie agora: ela não aparece de novo.</p><p><code>${token}</code> <button class="sm ghost" type="button" data-copy="${token}">Copiar</button></p>
    <p class="hint">Guarde como uma senha. Quem tiver a chave consegue mandar dados para a loja.</p></div>` : ''}
  <form method="post" action="/conta/api" class="card stackform"><h2>Criar chave</h2><div class="grid2">
    <label>Nome<input name="name" maxlength="60" required placeholder="Sistema do caixa"></label>
    <label>Loja<select name="store_id">${stores.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label></div>
    ${Object.entries(API_SCOPES).map(([k, v]) => html`<label class="check"><input type="checkbox" name="scopes" value="${k}"${k === 'vendas' ? html` checked` : ''}> ${v}</label>`)}
    <button class="pri" type="submit">Criar chave</button></form>
  ${keys.length ? html`<div class="card"><h2>Chaves</h2><table class="stack"><thead><tr><th>Nome</th><th>Pode</th><th>Uso</th><th></th></tr></thead><tbody>
    ${keys.map((k) => html`<tr><td data-l="Nome"><b>${k.name}</b><br><span class="mute small">${k.prefix}… · ${(stores.find((s) => s.id === k.store_id) || {}).name || 'loja apagada'}</span></td>
      <td data-l="Pode">${k.scopes.split(',').map((s) => API_SCOPES[s]).filter(Boolean).join(', ')}</td>
      <td data-l="Uso">${plural(k.calls, 'chamada', 'chamadas')}${k.last_used_at ? html`<br><span class="mute small">última em ${brDay(k.last_used_at.slice(0, 10))}</span>` : ''}</td>
      <td>${k.revoked_at ? html`<span class="mute">desligada</span>` : del(`/conta/api/${k.id}/revogar`, 'Desligar esta chave? O sistema que usa ela para de mandar dados.', 'Desligar')}</td></tr>`)}</tbody></table>
    <p class="hint">${plural(active.length, 'chave ligada', 'chaves ligadas')} de no máximo 10.</p></div>` : ''}
  <div class="card"><h2>Para quem cuida do sistema</h2>
    <p class="small">Todas as chamadas levam o cabeçalho <code>Authorization: Bearer SUA_CHAVE</code> e mandam JSON. Até 120 chamadas por minuto por chave. Valores em reais, dias como AAAA-MM-DD.</p>
    <ul class="plain small">
      <li><code>POST ${base}/api/v1/vendas</code> com <code>[{"dia": "2026-12-20", "valor": 4380.50}]</code>: grava (ou troca) o total vendido no dia, em Vendas do dia.</li>
      <li><code>POST ${base}/api/v1/precos</code> com <code>[{"codigo": "7891000100103", "preco": 9.90}]</code>: troca o preço de venda do produto com esse código de barras.</li>
      <li><code>POST ${base}/api/v1/estoque</code> com <code>[{"codigo": "7891000100103", "estoque": 24}]</code>: troca o estoque do produto.</li>
      <li><code>GET ${base}/api/v1/produtos</code>: lista os produtos (nome, unidade, código, categoria, preço de venda e estoque).</li></ul>
    <p class="small mute">A resposta diz quantos foram gravados e quais códigos não têm produto cadastrado. Erro vem com o campo <code>erro</code> explicando.</p></div>`;
}

// ---------- 10. Menu sob medida e primeiros passos ----------

function menuPage({ screens, shortcuts, hidden, saved, error }) {
  const set = new Set(shortcuts);
  return html`<div class="top"><div><h1>Menu sob medida</h1>
    <p class="mute">Escolha até ${MAX_SHORTCUTS} telas que você usa sempre: elas viram atalhos logo abaixo do menu. E esconda do menu o que você não usa. Vale só para você.</p></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <form method="post" action="/conta/menu" class="stackform">
    <div class="card"><h2>Esconder do menu</h2>
      ${Object.entries(HIDEABLE_NAV).map(([k, v]) => html`<label class="check"><input type="checkbox" name="hidden" value="${k}"${hidden.includes(k) ? html` checked` : ''}> ${v}</label>`)}
      <p class="hint">Hoje e Conta ficam sempre. O que você esconde continua funcionando, pelos atalhos ou pela busca.</p></div>
    <div class="card"><h2>Atalhos</h2>
      <label class="grow">Procurar<input type="search" data-filter="atalhos" placeholder="Digite parte do nome"></label>
      <ul class="plain cols" id="atalhos">${screens.map((s) => html`<li><label class="check"><input type="checkbox" name="shortcuts" value="${s.href}"${set.has(s.href) ? html` checked` : ''}> ${s.label}</label></li>`)}</ul></div>
    <p><button class="pri" type="submit">Salvar menu</button></p></form>`;
}

function guidePage({ guide, hidden, owner }) {
  return html`<div class="top"><div><h1>Primeiros passos</h1>
    <p class="mute">O caminho para a loja começar a cotar com os fornecedores. Cada passo é marcado sozinho quando você faz.</p></div></div>
  <div class="kpis"><div><b>${guide.done} de ${guide.total}</b><span>passos feitos</span></div></div>
  <div class="card"><ol class="guide">${guide.steps.map((s) => html`<li class="${s.done ? 'done' : ''}">${s.done ? html`<span class="badge ok">feito</span>` : html`<span class="badge">a fazer</span>`}
    <a href="${s.href}">${s.label}</a></li>`)}</ol>
    ${guide.complete ? html`<p class="flash">Tudo pronto. Bom trabalho!</p>` : ''}</div>
  ${owner ? html`<form method="post" action="/primeiros-passos/esconder" class="inline">${hidden ? html`<input type="hidden" name="mostrar" value="1"><button class="ghost" type="submit">Voltar a mostrar em Hoje</button>`
    : html`<button class="ghost" type="submit">Não mostrar mais em Hoje</button>`}</form>` : ''}`;
}

module.exports = {
  cardPage, photosPage, pushPage, catalogSetup, catalogPublic, catalogGone, catalogDone, recallList, recallPage, recyclingPage,
  receivedChequesPage, resultPage, apiPage, menuPage, guidePage, normLot,
};
