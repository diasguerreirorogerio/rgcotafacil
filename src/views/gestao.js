'use strict';

// Telas da ficha do fornecedor, agenda de entregas, orçamento por categoria e busca.

const { html } = require('./html');
const { formatBRL: R, centsToInput } = require('../core/money');
const { plural, fmtDate, errorBox } = require('./helpers');
const { ORDER_STATUS } = require('../orders');
const { ratingText, brDay } = require('./pages');

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthLabel = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;

/** CNPJ ou CPF com pontos e barra. */
function formatDoc(doc) {
  const d = String(doc || '');
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  return d;
}

const orderLink = (o) => `/cotacoes/${o.quote_id}/pedidos#pedido-${o.invite_id}`;

// ---------- Ficha do fornecedor ----------

function supplierCard({ supplier: s, rating, invites, orders, bought, orderCount, products, canEdit, error, extra = '' }) {
  const rate = ratingText(rating);
  const answered = invites.answered || 0;
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>${s.name}</h1>
    <p class="mute">${s.archived_at ? html`<span class="badge warn">Arquivado</span> ` : ''}<a href="/fornecedores">Voltar aos fornecedores</a></p></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      <h2>Ficha</h2>
      <form method="post" action="/fornecedores/${s.id}/ficha" class="stackform supform">
        <label>Nome<input name="name" value="${s.name}" required maxlength="80"${dis}></label>
        <label>WhatsApp<input name="phone" value="${s.phone}" inputmode="tel" maxlength="30"${dis}></label>
        <label>CNPJ ou CPF (opcional)<input name="doc" value="${formatDoc(s.doc)}" inputmode="numeric" maxlength="20"${dis}></label>
        <label>E-mail (opcional)<input name="email" type="email" value="${s.email}" maxlength="120"${dis}></label>
        <label>Vendedor ou contato (opcional)<input name="contact" value="${s.contact}" maxlength="80"${dis}></label>
        <label>Dias de entrega e pedido (opcional)<input name="schedule" value="${s.schedule}" maxlength="120" placeholder="Entrega terça e sexta, pedido até 16h"${dis}></label>
        <label>Observações (opcional)<textarea name="notes" maxlength="1000" rows="3"${dis}>${s.notes}</textarea></label>
        ${canEdit ? html`<button class="pri" type="submit">Salvar ficha</button>` : ''}
      </form>
      ${canEdit ? html`<form method="post" action="/fornecedores/${s.id}/arquivar" class="acts">
        <button class="sm ghost" type="submit">${s.archived_at ? 'Trazer de volta para a lista' : 'Arquivar fornecedor'}</button>
        <span class="hint">${s.archived_at ? 'Ele volta a aparecer para chamar nas cotações.' : 'Arquivado, ele some da lista para chamar e das sugestões. O que já respondeu continua guardado.'}</span>
      </form>` : ''}
      ${extra}
    </div>
    <aside class="card">
      <h2>Com você</h2>
      <ul class="facts">
        <li><b>${plural(invites.n || 0, 'cotação', 'cotações')}</b> em que foi chamado, ${plural(answered, 'resposta', 'respostas')}</li>
        <li><b>${plural(orderCount, 'pedido', 'pedidos')}</b>${orderCount ? html`, ${R(bought)} no total` : ''}</li>
        <li><b>${plural(products, 'produto', 'produtos')}</b> com preço no histórico</li>
        ${rate ? html`<li>Avaliação: ${rate}</li>` : ''}
      </ul>
      ${orders.length ? html`<h3>Últimos pedidos</h3><ul class="qlist">${orders.map((o) => html`<li class="qrow">
        <a href="${orderLink(o)}"><b>${o.title}</b></a>
        <span class="mute small">${fmtDate(o.sent_at)} · ${R(o.total_cents + (o.freight_cents || 0))}</span>
        <span class="badge">${ORDER_STATUS[o.status] || o.status}</span></li>`)}</ul>` : html`<p class="mute">Nenhum pedido ainda.</p>`}
    </aside>
  </div>`;
}

// ---------- Agenda de entregas ----------

function deliveryRow(o, today, storeName) {
  const late = o.status === 'enviado' && o.due_on && o.due_on < today;
  return html`<li class="qrow delivery${late ? ' late' : ''}">
    <a href="${orderLink(o)}"><b>${o.supplier_name}</b></a>
    <span class="mute small">${o.title}${storeName ? ` · ${storeName(o.store_id)}` : ''} · ${R(o.total_cents + (o.freight_cents || 0))}${o.delivery ? ` · ${o.delivery}` : ''}</span>
    <span class="badge${late ? ' warn' : ''}">${o.status === 'entregue' ? `chegou em ${fmtDate(o.delivered_at)}` : o.due_on ? `${late ? 'era para ' : ''}${brDay(o.due_on)}` : 'sem data'}</span>
  </li>`;
}

function deliveriesPage({ groups, today, storeName = null }) {
  const section = (title, list, hint = '') => (list.length ? html`<div class="card"><h2>${title} (${list.length})</h2>
    ${hint ? html`<p class="hint">${hint}</p>` : ''}
    <ul class="qlist">${list.map((o) => deliveryRow(o, today, storeName))}</ul></div>` : '');
  const total = Object.values(groups).reduce((a, l) => a + l.length, 0);
  return html`<div class="top"><div><h1>Entregas</h1>
    <p class="mute">Os pedidos enviados que ainda não chegaram, pela data de entrega combinada, e os que chegaram e falta conferir.</p></div></div>
  ${total ? html`${section('Atrasadas', groups.late, 'Passou do dia combinado. Vale falar com o fornecedor.')}
    ${section('Para hoje', groups.today)}
    ${section('Próximos 7 dias', groups.week)}
    ${section('Depois', groups.later)}
    ${section('Sem data combinada', groups.nodate, 'A data vem do prazo de entrega que o fornecedor escreveu na resposta, quando dá para entender o dia.')}
    ${section('Chegaram, falta conferir', groups.toCheck, 'Confira o que chegou para registrar faltas e abater do que falta pagar.')}`
    : html`<div class="card"><div class="empty"><h2>Nenhuma entrega esperada</h2>
      <p class="mute">Os pedidos aparecem aqui quando você manda pelo WhatsApp na tela de pedidos da cotação.</p>
      <a class="btn" href="/cotacoes">Ir para as cotações</a></div></div>`}`;
}

// ---------- Orçamento ----------

function meter(r) {
  const pct = Math.min(100, r.pct ?? 0);
  return html`<span class="meter bud ${r.level}" role="img" aria-label="${r.pct}% do orçamento"><i data-w="${pct}"></i></span>`;
}

function budgetRow(r) {
  return html`<div class="budrow ${r.level}">
    <div class="t"><b>${r.category}</b><span>${R(r.spent)} de ${R(r.amount)}</span></div>
    ${meter(r)}
    <span class="small${r.level === 'passou' ? ' up' : ''}">${r.level === 'passou' ? `Passou ${R(-r.left)} do orçamento.` : `Sobram ${R(r.left)} (${r.pct}% usado).`}</span>
  </div>`;
}

function budgetPage({ month, prev, next, rows, unbudgeted, budgets, categories, canEdit, error }) {
  const lines = [...budgets, { category: '', amount_cents: null }, { category: '', amount_cents: null }];
  return html`<div class="top"><div><h1>Orçamento por categoria</h1>
    <p class="mute">Quanto você quer gastar por mês em cada categoria. Conta o que foi comprado nas cotações, os pedidos já enviados e as notas fiscais importadas.</p></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card">
      <div class="monthnav"><a class="btn sm ghost" href="/orcamento?mes=${prev}">‹ Anterior</a>
        <h2>${monthLabel(month)}</h2>
        ${next ? html`<a class="btn sm ghost" href="/orcamento?mes=${next}">Próximo ›</a>` : html`<span></span>`}</div>
      ${rows.length ? rows.map(budgetRow) : html`<p class="mute">Nenhum orçamento ainda. Coloque um valor por categoria ao lado.</p>`}
      ${unbudgeted.length ? html`<h3>Sem orçamento</h3><ul class="facts">${unbudgeted.map((u) => html`<li>${u.name}: ${R(u.total)}</li>`)}</ul>` : ''}
      <p class="hint">A categoria vem do produto (em Produtos). O que não tem categoria entra em "Sem categoria".</p>
    </div>
    <aside class="card"><h2>Valores por mês</h2>
      ${canEdit ? html`<form method="post" action="/orcamento" class="stackform">
        <datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist>
        ${lines.map((b, i) => html`<div class="row budedit">
          <input name="cat" list="cats" value="${b.category}" maxlength="40" placeholder="Categoria" aria-label="Categoria ${i + 1}">
          <input name="amount" inputmode="decimal" value="${b.amount_cents ? centsToInput(b.amount_cents) : ''}" placeholder="R$ por mês" aria-label="Valor por mês ${i + 1}">
        </div>`)}
        <button class="pri" type="submit">Salvar orçamento</button>
        <p class="hint">Deixe o valor em branco para tirar o orçamento da categoria. Na comparação de preços aparece um aviso quando a compra passa do orçamento.</p>
      </form>` : html`<ul class="facts">${budgets.map((b) => html`<li>${b.category}: ${R(b.amount_cents)}</li>`)}</ul>
        <p class="hint">Só o dono da conta e quem aprova compras mudam o orçamento.</p>`}
    </aside>
  </div>`;
}

// ---------- Busca ----------

function searchPage({ q, words, found }) {
  const count = Object.values(found).reduce((a, l) => a + l.length, 0);
  const block = (title, list, row) => (list.length ? html`<div class="card"><h2>${title} (${list.length}${list.length === 20 ? '+' : ''})</h2>
    <ul class="qlist">${list.map(row)}</ul></div>` : '');
  return html`<div class="top"><div><h1>Busca</h1></div></div>
  <form method="get" action="/busca" class="card row searchrow" role="search">
    <input name="q" value="${q}" maxlength="80" placeholder="Produto, fornecedor, conta ou tela" aria-label="Buscar" autofocus>
    <button class="pri" type="submit">Buscar</button>
  </form>
  ${!q ? html`<p class="mute">Procure em cotações, produtos, fornecedores, contas a pagar, notas fiscais e nas telas do sistema de uma vez.</p>`
    : !words.length ? html`<p class="mute">Escreva pelo menos 2 letras.</p>`
    : !count ? html`<div class="card"><div class="empty"><h2>Nada encontrado para "${q}"</h2><p class="mute">Tente outra palavra ou só parte do nome.</p></div></div>`
    : html`${block('Telas do sistema', found.screens, (s) => html`<li class="qrow"><a href="${s.href}"><b>${s.label}</b></a></li>`)}
      ${block('Cotações', found.quotes, (x) => html`<li class="qrow"><a href="/cotacoes/${x.id}"><b>${x.title}</b></a>
        <span class="mute small">${fmtDate(x.created_at)}${x.items.length ? ` · ${x.items.slice(0, 3).join(', ')}${x.items.length > 3 ? '…' : ''}` : ''}</span>
        <span class="badge">${x.status === 'aberta' ? 'Aberta' : 'Encerrada'}</span></li>`)}
      ${block('Produtos', found.products, (p) => html`<li class="qrow"><a href="${p.hasHistory ? `/historico/produto?k=${encodeURIComponent(p.item_key)}` : '/produtos'}"><b>${p.name}</b></a>
        <span class="mute small">${[p.unit, p.category, p.barcode && `código ${p.barcode}`].filter(Boolean).join(' · ')}</span></li>`)}
      ${block('Fornecedores', found.suppliers, (s) => html`<li class="qrow"><a href="/fornecedores/${s.id}"><b>${s.name}</b></a>
        <span class="mute small">${[s.phone, s.contact, s.doc && formatDoc(s.doc)].filter(Boolean).join(' · ')}</span>
        ${s.archived_at ? html`<span class="badge">Arquivado</span>` : ''}</li>`)}
      ${block('Contas a pagar', found.payables, (p) => html`<li class="qrow"><a href="/contas#conta-${p.id}"><b>${p.supplier_name || 'Sem fornecedor'}</b></a>
        <span class="mute small">${p.description ? `${p.description} · ` : ''}${R(p.amount_cents)} · vence ${brDay(p.due_on)}</span>
        <span class="badge${p.paid_at ? '' : ' warn'}">${p.paid_at ? 'Paga' : 'A pagar'}</span></li>`)}
      ${block('Notas fiscais', found.notes, (n) => html`<li class="qrow"><a href="/notas/${n.id}"><b>Nota ${n.number || 'sem número'}</b></a>
        <span class="mute small">${n.supplier_name} · ${R(n.total_cents)}</span>
        <span class="badge">${n.status === 'importada' ? 'Importada' : 'Rascunho'}</span></li>`)}
      ${block('Ajuda', found.help, (i) => html`<li class="qrow"><a href="/ajuda?q=${encodeURIComponent(i.q)}"><b>${i.q}</b></a></li>`)}`}`;
}

module.exports = { supplierCard, deliveriesPage, budgetPage, searchPage, formatDoc };
