'use strict';

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput, lineTotal, UNITS } = require('../core/money');
const { waLink, inviteText, orderText } = require('../core/whatsapp');

const PRAZOS = ['Mesmo dia', '1 dia', '2 dias', '3 dias', '5 dias', '7 dias'];
const CONDICOES = ['À vista no Pix', 'Boleto 7 dias', 'Boleto 14 dias', 'Boleto 28 dias', 'Boleto 28/56 dias', 'Cartão'];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const options = (list, value) => list.map((o) => html`<option${o === value ? html` selected` : ''}>${o}</option>`);

// ---------- Entrar e cadastro ----------

function authPage({ mode, error, values = {}, allowSignup }) {
  const signup = mode === 'cadastro';
  return html`<div class="auth card">
    <h1>${signup ? 'Criar conta' : 'Entrar'}</h1>
    <p class="mute">${signup
      ? 'Monte sua lista, mande o link para os fornecedores e compare os preços.'
      : 'Acesse suas cotações.'}</p>
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    <form method="post" action="/${signup ? 'cadastro' : 'entrar'}" class="stackform">
      ${signup ? html`
        <label>Seu nome<input name="name" required maxlength="80" value="${values.name || ''}" autocomplete="name"></label>
        <label>Nome da loja<input name="shop_name" required maxlength="80" value="${values.shop_name || ''}" placeholder="Ex.: Mercadinho São Jorge"></label>` : ''}
      <label>E-mail<input name="email" type="email" required maxlength="120" value="${values.email || ''}" autocomplete="email"></label>
      <label>Senha<input name="password" type="password" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      ${signup ? html`<p class="hint">Pelo menos 8 caracteres.</p>` : ''}
      <button class="pri" type="submit">${signup ? 'Criar conta' : 'Entrar'}</button>
    </form>
    ${signup
      ? html`<p class="hint">Já tem conta? <a href="/entrar">Entrar</a></p>`
      : allowSignup ? html`<p class="hint">Ainda não tem conta? <a href="/cadastro">Criar conta</a></p>` : ''}
  </div>`;
}

// ---------- Lista de cotações ----------

function quotesList({ quotes }) {
  const rows = quotes.map((q) => html`<li class="qrow">
    <a href="/cotacoes/${q.id}"><b>${q.title}</b></a>
    <span class="mute">${plural(q.item_count, 'item', 'itens')} · ${q.responded} de ${q.invited} fornecedores responderam</span>
    <span class="badge${q.status === 'aberta' ? ' ok' : ''}">${q.status === 'aberta' ? 'Aberta' : 'Encerrada'}</span>
  </li>`);
  return html`<div class="top"><div><h1>Cotações</h1><p class="mute">Cada cotação é uma lista de compras que você manda para os fornecedores.</p></div></div>
  <div class="grid2">
    <div class="card">
      ${quotes.length ? html`<ul class="qlist">${rows}</ul>`
        : html`<div class="empty"><h2>Nenhuma cotação ainda</h2><p class="mute">Crie a primeira ao lado.</p></div>`}
    </div>
    <aside class="card">
      <h2>Nova cotação</h2>
      <form method="post" action="/cotacoes" class="stackform">
        <label>Nome da cotação<input name="title" required maxlength="100" placeholder="Ex.: Reposição da semana"></label>
        <button class="pri" type="submit">Criar cotação</button>
      </form>
    </aside>
  </div>`;
}

// ---------- Cabeçalho de uma cotação ----------

function quoteHeader({ quote, items, invites, offers }, cmp, tab) {
  const tabs = [['lista', 'Lista e fornecedores', ''], ['comparacao', 'Comparação', '/comparacao'], ['pedidos', 'Pedidos', '/pedidos']];
  let read;
  if (!offers.length || !items.length) {
    read = html`<span class="lab">Seu pedido</span><span class="big">Aguardando respostas</span>`;
  } else {
    const sv = cmp.single && cmp.savings > 0
      ? html`<span class="save">${R(cmp.savings)} a menos que comprar tudo na ${cmp.single.offer.name}</span>`
      : cmp.single ? html`<span class="mute">Comprando tudo na ${cmp.single.offer.name}</span>`
        : html`<span class="mute">Nenhum fornecedor cotou todos os itens</span>`;
    read = html`<span class="lab">Seu pedido${cmp.missing ? ` (falta preço de ${plural(cmp.missing, 'item', 'itens')})` : ''}</span>
      <span class="big">${R(cmp.split)}</span> ${sv}`;
  }
  return html`<div class="top">
    <div>
      <a class="lab" href="/cotacoes">← Cotações</a>
      <h1>${quote.title}</h1>
      <p class="mute">${plural(items.length, 'item', 'itens')} · ${offers.length} de ${invites.length} fornecedores responderam
        ${quote.status === 'encerrada' ? html` · <b>Encerrada</b>` : ''}</p>
    </div>
    <div class="read">${read}</div>
  </div>
  <nav class="tabs" aria-label="Etapas da cotação">
    ${tabs.map(([k, label, path]) => html`<a href="/cotacoes/${quote.id}${path}"${k === tab ? html` aria-current="page"` : ''}>${label}</a>`)}
  </nav>`;
}

// ---------- Lista de compras e fornecedores ----------

function quoteEdit(data, { baseUrl, book, shop }) {
  const { quote, items, invites } = data;
  const open = quote.status === 'aberta';
  const rows = items.map((it) => html`<div class="row">
    <input class="nm" name="items[i${it.id}][name]" aria-label="Produto" value="${it.name}" required maxlength="120">
    <input name="items[i${it.id}][qty]" inputmode="decimal" aria-label="Quantidade de ${it.name}" value="${formatQtyNumber(it.qty)}" required>
    <select name="items[i${it.id}][unit]" aria-label="Unidade de ${it.name}">${options(UNITS, it.unit)}</select>
    <button class="x" type="submit" formaction="/cotacoes/${quote.id}/itens/${it.id}/remover" formnovalidate aria-label="Remover ${it.name}">×</button>
  </div>`);

  const invited = new Set(invites.map((i) => i.supplier_id));
  const available = book.filter((s) => !invited.has(s.id));
  const sups = invites.map((inv) => {
    const link = `${baseUrl}/c/${inv.token}`;
    const text = inviteText({ shop, title: quote.title, supplierName: inv.name, link });
    return html`<div class="sup">
      <div class="t"><div><b>${inv.name}</b><div class="mute small">${inv.phone || 'sem WhatsApp'}</div></div>
        <span class="badge${inv.responded_at ? ' ok' : ''}">${inv.responded_at ? 'Respondeu' : 'Aguardando'}</span></div>
      <div class="link"><a href="${link}" target="_blank" rel="noopener">${link}</a></div>
      <div class="acts">
        <button class="sm ghost" type="button" data-copy="${text}">Copiar convite</button>
        <a class="btn sm" href="${waLink(inv.phone, text)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
        <form method="post" action="/cotacoes/${quote.id}/convites/${inv.id}/remover" data-confirm="Tirar ${inv.name} desta cotação? As respostas dele somem.">
          <button class="sm ghost" type="submit">Remover</button></form>
      </div>
    </div>`;
  });

  return html`<div class="grid2">
  <div class="card">
    <form method="post" action="/cotacoes/${quote.id}/titulo" class="inline">
      <label class="grow">Nome da cotação<input name="title" value="${quote.title}" required maxlength="100"></label>
      <button class="ghost" type="submit">Renomear</button>
    </form>
    <h2>Itens para cotar</h2>
    ${items.length ? html`<form method="post" action="/cotacoes/${quote.id}/itens">
      <div class="rhd"><span>Produto</span><span>Quantidade</span><span>Unidade</span><span></span></div>
      ${rows}
      <div class="acts end"><button class="ghost" type="submit">Salvar alterações</button></div>
    </form>` : html`<p class="mute">A lista está vazia. Adicione o primeiro item abaixo.</p>`}
    <form method="post" action="/cotacoes/${quote.id}/itens/novo" class="row add">
      <input class="nm" name="name" placeholder="Novo produto, ex.: Sabão em pó 1 kg" aria-label="Novo produto" required maxlength="120">
      <input name="qty" inputmode="decimal" placeholder="Qtd" aria-label="Quantidade do novo produto" required>
      <select name="unit" aria-label="Unidade do novo produto">${options(UNITS, 'unidade')}</select>
      <button class="pri" type="submit">Adicionar</button>
    </form>
    <div class="status-box">
      ${open
        ? html`<p class="mute">Enquanto a cotação estiver aberta, os fornecedores podem responder e mudar os preços.</p>
          <form method="post" action="/cotacoes/${quote.id}/status"><input type="hidden" name="status" value="encerrada"><button class="ghost" type="submit">Encerrar cotação</button></form>`
        : html`<p class="mute">Cotação encerrada: os links dos fornecedores não aceitam mais respostas.</p>
          <form method="post" action="/cotacoes/${quote.id}/status"><input type="hidden" name="status" value="aberta"><button class="ghost" type="submit">Reabrir cotação</button></form>`}
      <form method="post" action="/cotacoes/${quote.id}/excluir" data-confirm="Excluir a cotação “${quote.title}” e todas as respostas?">
        <button class="ghost danger" type="submit">Excluir cotação</button></form>
    </div>
  </div>
  <aside class="card">
    <h2>Fornecedores</h2>
    <p class="mute">Cada fornecedor recebe um link pelo WhatsApp e responde sem criar conta.</p>
    ${sups.length ? sups : html`<p class="mute">Nenhum fornecedor nesta cotação ainda.</p>`}
    ${available.length ? html`<form method="post" action="/cotacoes/${quote.id}/convites" class="addsup">
      <label class="full">Chamar fornecedor já cadastrado<select name="supplier_id">${available.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
      <button class="ghost full" type="submit">Chamar para esta cotação</button>
    </form>` : ''}
    <form method="post" action="/cotacoes/${quote.id}/convites" class="addsup">
      <input name="name" placeholder="Nome do novo fornecedor" aria-label="Nome do fornecedor" required maxlength="80">
      <input name="phone" inputmode="tel" placeholder="WhatsApp, ex.: (11) 98765-4321" aria-label="WhatsApp do fornecedor" maxlength="30">
      <button class="ghost full" type="submit">Adicionar fornecedor</button>
    </form>
  </aside></div>`;
}

// ---------- Comparação ----------

function comparison(data, cmp) {
  const { quote, items, invites, offers } = data;
  if (!offers.length) {
    return html`<div class="card empty"><h2>Nenhuma resposta ainda</h2><p class="mute">Quando um fornecedor responder, os preços aparecem aqui lado a lado.</p>
      <a class="btn" href="/cotacoes/${quote.id}">Ver fornecedores e links</a></div>`;
  }
  if (!items.length) {
    return html`<div class="card empty"><h2>A lista está vazia</h2><a class="btn" href="/cotacoes/${quote.id}">Montar a lista</a></div>`;
  }
  const head = offers.map((o) => html`<th class="s n"><b>${o.name}</b>${[o.delivery, o.payment].filter(Boolean).join(' · ')}</th>`);
  const body = cmp.perItem.map((row) => html`<tr>
    <td><b>${row.item.name}</b><br><span class="mute small">${formatQty(row.item.qty, row.item.unit)}</span></td>
    ${offers.map((o) => {
      const p = row.prices[o.id];
      if (p == null) return html`<td><span class="na">sem preço</span></td>`;
      const isBest = row.best && row.best.price === p;
      const on = row.choice && row.choice.offerId === o.id;
      return html`<td><form method="post" action="/cotacoes/${quote.id}/escolha">
        <input type="hidden" name="item_id" value="${row.item.id}"><input type="hidden" name="invite_id" value="${o.id}">
        <button type="submit" class="pc${isBest ? ' best' : ''}" aria-pressed="${on ? 'true' : 'false'}"
          aria-label="${row.item.name}: ${o.name}, ${R(p)}${isBest ? ', menor preço' : ''}"><span>${R(p)}</span><small>${R(lineTotal(p, row.item.qty))}</small></button>
      </form></td>`;
    })}
  </tr>`);
  const foot = html`<tr><td>Total cotado</td>${cmp.perSupplier.map((s) => html`<td class="n">${R(s.total)}${s.full ? '' : html`<br><span class="mute small">${s.count} de ${items.length} itens</span>`}</td>`)}</tr>`;

  const sg = cmp.suggestion;
  let split;
  if (sg.kind === 'dividir') {
    split = html`<h3>Dividir o pedido economiza ${R(sg.savings)}</h3><p>Comprando cada item de quem foi escolhido na tabela, o pedido sai por <b>${R(cmp.split)}</b>. Num fornecedor só, o melhor total é da ${cmp.single.offer.name}: ${R(cmp.single.total)}.</p>`;
  } else if (sg.kind === 'um_fornecedor') {
    const o = offers.find((x) => x.id === sg.offerId);
    split = html`<h3>Um fornecedor só resolve</h3><p>Todos os itens escolhidos ficam com a ${o ? o.name : ''}, por ${R(cmp.split)}.</p>`;
  } else if (sg.kind === 'dividir_nao_compensa') {
    split = html`<h3>Dividir quase não compensa</h3><p>A diferença é de ${R(sg.savings)}. Comprar tudo na ${cmp.single.offer.name} (${R(cmp.single.total)}) evita mais de uma entrega.</p>`;
  } else {
    split = html`<h3>Pedido dividido: ${R(cmp.split)}</h3><p>Nenhum fornecedor cotou todos os itens, então o pedido precisa ser dividido.</p>`;
  }
  const max = Math.max(cmp.split, cmp.single ? cmp.single.total : 0, 1);
  const bars = [
    ...cmp.orders.map((g) => html`<div class="bar me"><span>${g.offer.name}, ${plural(g.lines.length, 'item', 'itens')}</span><i data-w="${(g.total / max * 100).toFixed(1)}"></i><b>${R(g.total)}</b></div>`),
    cmp.single ? html`<div class="bar"><span>Tudo na ${cmp.single.offer.name}</span><i data-w="${(cmp.single.total / max * 100).toFixed(1)}"></i><b>${R(cmp.single.total)}</b></div>` : '',
  ];
  const pending = invites.filter((i) => !i.responded_at);

  return html`<div class="card"><div class="scroll"><table class="cmp"><thead><tr><th>Produto</th>${head}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>
    <p class="hint">O menor preço de cada item vem marcado. Toque em outro preço para comprar aquele item de outro fornecedor.${cmp.missing ? ` ${cmp.missing === 1 ? '1 item está' : `${cmp.missing} itens estão`} sem nenhuma oferta.` : ''}</p>
    ${pending.length ? html`<p class="hint">${pending.map((p) => p.name).join(', ')} ainda não ${pending.length === 1 ? 'respondeu' : 'responderam'}.</p>` : ''}
    ${Object.keys(data.picks).length ? html`<form method="post" action="/cotacoes/${quote.id}/escolha/limpar"><button class="sm ghost" type="submit">Voltar para os menores preços</button></form>` : ''}
  </div>
  <div class="card split">${split}<div class="bars">${bars}</div>
    ${cmp.orders.length > 1 ? html`<p class="mute">Você recebe em ${cmp.orders.length} entregas: ${cmp.orders.map((g) => `${g.offer.name}${g.offer.delivery ? ` em ${g.offer.delivery.toLowerCase()}` : ''}`).join(', ')}.</p>` : ''}
    <a class="btn pri" href="/cotacoes/${quote.id}/pedidos">Gerar pedidos</a></div>`;
}

// ---------- Pedidos ----------

function orderCard(quote, g, shop, today, { printLink = true } = {}) {
  const text = orderText({
    shop, title: quote.title, supplierName: g.offer.name, lines: g.lines,
    total: g.total, delivery: g.offer.delivery, payment: g.offer.payment,
  });
  return html`<article class="card order">
    <header><div><span class="lab">Pedido de compra</span><h3>${g.offer.name}</h3><span class="mute small">${g.offer.phone || ''}</span></div>
      <div class="r">${shop}<br>${today}</div></header>
    <table class="stack"><thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Preço</th><th class="n">Subtotal</th></tr></thead>
      <tbody>${g.lines.map((l) => html`<tr><td data-l="Produto">${l.item.name}</td><td class="n" data-l="Qtd">${formatQty(l.item.qty, l.item.unit)}</td><td class="n" data-l="Preço">${R(l.price)}</td><td class="n" data-l="Subtotal">${R(l.subtotal)}</td></tr>`)}</tbody></table>
    <div class="meta"><span>Total <b>${R(g.total)}</b></span>${g.offer.delivery ? html`<span>Entrega <b>${g.offer.delivery}</b></span>` : ''}${g.offer.payment ? html`<span>Pagamento <b>${g.offer.payment}</b></span>` : ''}</div>
    ${g.offer.note ? html`<p class="mute small">Observação do fornecedor: ${g.offer.note}</p>` : ''}
    <details open class="noprint"><summary>Texto para WhatsApp</summary><pre>${text}</pre>
      <div class="acts">
        <button class="sm" type="button" data-copy="${text}">Copiar texto</button>
        <a class="btn sm ghost" href="${waLink(g.offer.phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>
        ${printLink ? html`<a class="btn sm ghost" href="/cotacoes/${quote.id}/pedidos/${g.offer.id}/imprimir">Versão para imprimir</a>` : ''}
      </div></details>
  </article>`;
}

function orders(data, cmp, { shop, today }) {
  const { quote } = data;
  if (!cmp.orders.length) {
    return html`<div class="card empty"><h2>Ainda não há pedido</h2><p class="mute">Os pedidos aparecem quando houver preços para comparar.</p>
      <a class="btn" href="/cotacoes/${quote.id}/comparacao">Ir para a comparação</a></div>`;
  }
  return html`<div class="orders">${cmp.orders.map((g) => orderCard(quote, g, shop, today))}</div>
  <p class="note">Nada é enviado por aqui. Você copia o texto ou abre o WhatsApp e confere antes de mandar.</p>
  <div class="done noprint"><button class="ghost" type="button" data-print>Imprimir todos</button><span class="mute">Total geral: ${R(cmp.split)}</span></div>`;
}

function printOrder(data, g, { shop, today }) {
  return html`<p class="noprint"><a href="/cotacoes/${data.quote.id}/pedidos">← Voltar aos pedidos</a> <button class="pri" type="button" data-print>Imprimir</button></p>
  ${orderCard(data.quote, g, shop, today, { printLink: false })}`;
}

// ---------- Tela do fornecedor (sem login) ----------

function supplierForm({ invite, items, prices }, { saved, error }) {
  const open = invite.status === 'aberta';
  const rows = items.map((it) => {
    const p = prices[it.id];
    return html`<div class="fi">
      <div><b>${it.name}</b><small>${formatQty(it.qty, it.unit)}</small></div>
      <label class="pin"><span>R$</span><input name="price[i${it.id}]" inputmode="decimal" placeholder="não tenho" data-qty="${it.qty}"
        aria-label="Preço por ${it.unit} de ${it.name}" value="${centsToInput(p)}"${open ? '' : ' disabled'}></label>
      <div class="sub" data-sub>${p != null ? `${R(lineTotal(p, it.qty))} no total` : 'Deixe em branco se não tiver'}</div>
    </div>`;
  });
  const total = items.reduce((a, it) => a + (prices[it.id] != null ? lineTotal(prices[it.id], it.qty) : 0), 0);
  return html`<div class="phone">
    <h1 class="h2">${invite.shop_name} pede sua cotação</h1>
    <p class="mute">“${invite.title}” · ${plural(items.length, 'item', 'itens')}. Você responde como <b>${invite.name}</b>, sem cadastro.
      Informe o preço por unidade de compra.</p>
    ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    ${!open ? html`<p class="error">Esta cotação foi encerrada e não aceita mais respostas.</p>` : ''}
    <form method="post" data-total>
      ${rows}
      <datalist id="prazos">${PRAZOS.map((p) => html`<option value="${p}">`)}</datalist>
      <datalist id="condicoes">${CONDICOES.map((p) => html`<option value="${p}">`)}</datalist>
      <div class="two">
        <label>Prazo de entrega<input name="delivery" list="prazos" maxlength="60" value="${invite.delivery}"${open ? '' : ' disabled'}></label>
        <label>Pagamento<input name="payment" list="condicoes" maxlength="60" value="${invite.payment}"${open ? '' : ' disabled'}></label>
      </div>
      <label>Observação (opcional)<textarea name="note" maxlength="500" rows="2"${open ? '' : ' disabled'}>${invite.note}</textarea></label>
      <div class="tot"><span>Total da sua cotação</span><b data-tot>${R(total)}</b></div>
      ${open ? html`<button class="pri wide" type="submit">${invite.responded_at ? 'Atualizar cotação' : 'Enviar cotação'}</button>` : ''}
    </form>
  </div>`;
}

// ---------- Fornecedores cadastrados ----------

function suppliersBook({ suppliers }) {
  return html`<div class="top"><div><h1>Fornecedores</h1><p class="mute">Os fornecedores que você já chamou ficam aqui para as próximas cotações.</p></div></div>
  <div class="grid2">
    <div class="card">
      ${suppliers.length ? suppliers.map((s) => html`<form method="post" action="/fornecedores/${s.id}" class="row suprow">
        <input class="nm" name="name" value="${s.name}" aria-label="Nome" required maxlength="80">
        <input name="phone" value="${s.phone}" aria-label="WhatsApp de ${s.name}" inputmode="tel" maxlength="30">
        <button class="sm ghost" type="submit">Salvar</button>
        ${s.uses ? html`<span class="mute small">em ${plural(s.uses, 'cotação', 'cotações')}</span>`
          : html`<button class="sm ghost" type="submit" formaction="/fornecedores/${s.id}/excluir" formnovalidate>Excluir</button>`}
      </form>`) : html`<p class="mute">Nenhum fornecedor ainda.</p>`}
    </div>
    <aside class="card"><h2>Novo fornecedor</h2>
      <form method="post" action="/fornecedores" class="stackform">
        <label>Nome<input name="name" required maxlength="80"></label>
        <label>WhatsApp<input name="phone" inputmode="tel" maxlength="30" placeholder="(11) 98765-4321"></label>
        <button class="pri" type="submit">Adicionar</button>
      </form></aside>
  </div>`;
}

function notFound() {
  return html`<div class="card empty"><h1>Página não encontrada</h1><p class="mute">O link pode estar errado ou a cotação foi excluída.</p></div>`;
}

module.exports = {
  authPage, quotesList, quoteHeader, quoteEdit, comparison, orders, printOrder, supplierForm, suppliersBook, notFound,
};
