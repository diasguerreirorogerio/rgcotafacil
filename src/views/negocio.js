'use strict';

// Telas da oitava rodada: bonificação, fornecedor preferido, retorno para quem não ganhou, pedido direto, duplicatas e custo
// com impostos da NF-e, créditos com fornecedores, extrato do banco, indicadores de compras e vasilhames.

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput } = require('../core/money');
const { waLink } = require('../core/whatsapp');
const { plural, errorBox, fmtDate } = require('./helpers');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const pctText = (n) => (n == null ? '—' : `${String(n).replace('.', ',')}%`);
const daysText = (n) => (n == null ? '—' : `${String(n).replace('.', ',')} ${n === 1 ? 'dia' : 'dias'}`);

// ---------- 1. Bonificação, na comparação ----------

function bonusCard({ quoteId, rows, canChoose }) {
  if (!rows.length) return '';
  const changes = rows.filter((r) => r.changes).length;
  return html`<div class="card" id="bonificacao"><h2>Bonificação</h2>
    <p class="mute small">Unidades que o fornecedor manda de graça junto com o pedido. O preço por unidade abaixo divide o que você paga por tudo o que chega.</p>
    <table class="stack"><thead><tr><th>Produto</th><th>Proposta</th><th class="n">Preço</th><th class="n">Por unidade, com a bonificação</th></tr></thead>
      <tbody>${rows.map((r) => r.options.map((op, i) => html`<tr${r.best && r.best.offerId === op.offerId ? html` class="best"` : ''}>
        <td data-l="Produto">${i === 0 ? html`<b>${r.item.name}</b><br><span class="mute small">${formatQty(r.item.qty, r.item.unit)}</span>` : ''}</td>
        <td data-l="Proposta">${op.name}${op.bonus ? html`<br><span class="small">+${formatQtyNumber(op.bonus)} grátis</span>` : ''}${r.choiceId === op.offerId ? html` <span class="badge">escolhido</span>` : ''}</td>
        <td class="n" data-l="Preço">${R(op.price)}</td>
        <td class="n" data-l="Com a bonificação"><b>${R(op.eff)}</b></td></tr>`))}</tbody></table>
    ${changes ? html`<p class="small up">Contando a bonificação, ${plural(changes, 'item fica mais barato', 'itens ficam mais baratos')} com outro fornecedor.</p>
      ${canChoose ? html`<form method="post" action="/cotacoes/${quoteId}/bonificacao"><button class="ghost" type="submit">Escolher pelo preço com bonificação</button></form>` : ''}`
    : html`<p class="hint">As escolhas atuais já são as mais baratas contando a bonificação.</p>`}
  </div>`;
}

// ---------- 2. Fornecedor preferido ----------

function preferredCard({ quoteId, rows, canChoose }) {
  if (!rows.length) return '';
  const canSwitch = rows.filter((r) => r.pref && r.price != null);
  const extra = canSwitch.reduce((a, r) => a + (r.diff || 0), 0);
  return html`<div class="card" id="preferidos"><h2>Fornecedor preferido</h2>
    <p class="mute small">Produtos em que o fornecedor que você prefere não é o escolhido agora.</p>
    <ul class="qlist">${rows.map((r) => html`<li class="qrow"><b>${r.item.name}</b>
      <span class="mute">${!r.invited ? `${r.prefName} não foi convidado para esta cotação`
        : r.price == null ? `${r.prefName} não deu preço para este item`
          : `${r.prefName}: ${R(r.price)}${r.choicePrice != null ? `, contra ${R(r.choicePrice)} de ${r.chosen ? r.chosen.name : 'quem foi escolhido'}` : ''}`}</span>
      ${r.diff != null ? html`<span class="badge${r.diff > 0 ? ' warn' : ''}">${r.diff > 0 ? `${R(r.diff)} a mais` : r.diff < 0 ? `${R(-r.diff)} a menos` : 'mesmo valor'}</span>` : ''}</li>`)}</ul>
    ${canSwitch.length && canChoose ? html`<form method="post" action="/cotacoes/${quoteId}/preferidos">
      <button class="ghost" type="submit">Escolher os preferidos (${plural(canSwitch.length, 'item', 'itens')}${extra > 0 ? `, ${R(extra)} a mais` : ''})</button></form>` : ''}
    <p class="hint">Você marca o fornecedor preferido de cada produto em <a href="/produtos/preferidos">Produtos, fornecedor preferido</a>.</p>
  </div>`;
}

function preferredPage({ products, suppliers, last, canEdit }) {
  const dis = canEdit ? '' : ' disabled';
  return html`<div class="top"><div><h1>Fornecedor preferido</h1>
    <p class="mute">O fornecedor que você prefere para cada produto, pela qualidade, pela marca ou pela confiança. Na comparação, os itens em que ele
      não é o escolhido aparecem num quadro, com quanto custa ficar com ele.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/produtos">Voltar para Produtos</a></div></div>
  ${!products.length ? html`<div class="card"><p class="mute">Sua lista de produtos ainda está vazia. Ela se forma com as cotações.</p></div>`
    : !suppliers.length ? html`<div class="card"><p class="mute">Cadastre seus fornecedores primeiro.</p></div>`
      : html`<form method="post" action="/produtos/preferidos" class="card">
    <table class="stack"><thead><tr><th>Produto</th><th>Fornecedor preferido</th></tr></thead>
      <tbody>${products.map((p) => html`<tr><td data-l="Produto"><b>${p.name}</b><br><span class="mute small">${p.unit}${last.get(p.item_key) ? ` · comprou por último de ${last.get(p.item_key)}` : ''}</span></td>
        <td data-l="Preferido"><label class="sr" for="pref-${p.id}">Fornecedor preferido de ${p.name}</label>
          <select id="pref-${p.id}" name="pref[p${p.id}]"${dis}><option value="">Nenhum</option>
            ${suppliers.map((s) => html`<option value="${s.id}"${s.id === p.preferred_supplier_id ? html` selected` : ''}>${s.name}</option>`)}</select></td></tr>`)}</tbody></table>
    ${canEdit ? html`<button class="pri" type="submit">Salvar</button>` : html`<p class="hint">Seu acesso é só de leitura.</p>`}
  </form>`}`;
}

// ---------- 3. Retorno para quem não ganhou ----------

function feedbackCard({ rows }) {
  if (!rows.length) return '';
  return html`<details class="card" id="retorno"><summary><h2>Retorno para os fornecedores</h2></summary>
    <p class="mute small">Uma mensagem educada para quem não ganhou (ou ganhou só parte), dizendo em quais itens o preço ficou acima e quanto, em porcentagem.
      Ela não diz quem ganhou nem o preço do outro fornecedor. Nada é enviado sozinho: você copia ou abre no WhatsApp.</p>
    ${rows.map((f) => html`<div class="feedback"><h3>${f.offer.name} <span class="mute small">· ${f.all ? 'não ganhou nenhum item' : `ganhou ${plural(f.won, 'item', 'itens')}`}</span></h3>
      <textarea readonly rows="5" aria-label="Mensagem para ${f.offer.name}">${f.text}</textarea>
      <div class="acts"><button class="sm" type="button" data-copy="${f.text}">Copiar a mensagem</button>
        ${f.offer.phone ? html`<a class="btn sm ghost" href="${waLink(f.offer.phone, f.text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>` : ''}</div></div>`)}
  </details>`;
}

// ---------- 4. Pedido direto ----------

function directPage({ suppliers, supplier, products, terms, error, values, canEdit }) {
  const vl = values.l && typeof values.l === 'object' ? values.l : {};
  const priceOf = (p) => (p.agreed != null ? p.agreed : p.lastMine != null ? p.lastMine : p.lastAny);
  return html`<div class="top"><div><h1>Pedido direto</h1>
    <p class="mute">Para o fornecedor de sempre, quando não vale a pena cotar: escolha os produtos, confira o preço e gere o pedido. Ele entra em Pedidos,
      A pagar e no histórico de preços como qualquer outro. Nada é enviado ao fornecedor sem você mandar.</p></div></div>
  ${error ? errorBox(error) : ''}
  <form method="get" action="/pedido-direto" class="card inline tight">
    <label class="grow">Fornecedor<select name="f">${suppliers.length ? '' : html`<option value="">Cadastre um fornecedor primeiro</option>`}
      ${supplier ? '' : html`<option value="">Escolha</option>`}
      ${suppliers.map((s) => html`<option value="${s.id}"${supplier && s.id === supplier.id ? html` selected` : ''}>${s.name}</option>`)}</select></label>
    <button class="ghost" type="submit">${supplier ? 'Trocar' : 'Continuar'}</button></form>
  ${supplier ? (!products.length ? html`<div class="card"><p class="mute">Sua lista de produtos ainda está vazia. Ela se forma com as cotações.</p></div>`
    : html`<form method="post" action="/pedido-direto" class="card">
    <input type="hidden" name="supplier_id" value="${supplier.id}">
    <label>Nome do pedido<input name="title" maxlength="100" value="${values.title || `Pedido direto: ${supplier.name}`}"></label>
    <table class="stack"><thead><tr><th>Pedir</th><th>Produto</th><th>Quantidade</th><th>Preço por unidade (R$)</th></tr></thead>
      <tbody>${products.map((p) => {
        const v = vl[`p${p.id}`] || {};
        const price = v.preco != null ? v.preco : centsToInput(priceOf(p));
        return html`<tr>
        <td data-l="Pedir"><input type="checkbox" name="l[p${p.id}][on]" aria-label="Pedir ${p.name}"${v.on === 'on' ? html` checked` : ''}></td>
        <td data-l="Produto"><b>${p.name}</b>${p.preferred ? html` <span class="badge">preferido</span>` : ''}<br><span class="mute small">${p.agreed != null ? `preço combinado com ${supplier.name}: ${R(p.agreed)}`
          : p.lastMine != null ? `último preço com ${supplier.name}: ${R(p.lastMine)}`
          : p.lastAny != null ? `nunca comprou dele; último preço pago: ${R(p.lastAny)}` : 'sem preço anterior'}</span></td>
        <td data-l="Quantidade"><input name="l[p${p.id}][qty]" inputmode="decimal" maxlength="9" value="${v.qty != null ? v.qty : formatQtyNumber(p.qty)}" aria-label="Quantidade de ${p.name} (${p.unit})"> <span class="mute small">${p.unit}</span></td>
        <td data-l="Preço (R$)"><input name="l[p${p.id}][preco]" inputmode="decimal" maxlength="12" value="${price}" aria-label="Preço por unidade de ${p.name}"></td></tr>`;
      })}</tbody></table>
    <label>Condição de pagamento<input name="payment" maxlength="120" value="${values.payment != null ? values.payment : terms.payment || ''}" placeholder="Ex.: 28 dias, boleto"></label>
    <label>Prazo de entrega<input name="delivery" maxlength="120" value="${values.delivery != null ? values.delivery : terms.delivery || ''}" placeholder="Ex.: amanhã"></label>
    ${canEdit ? html`<button class="pri" type="submit">Gerar o pedido</button>` : html`<p class="hint">Escolha uma loja e tenha acesso de edição para gerar o pedido.</p>`}
    <p class="hint">O preço vem do último que você pagou para este fornecedor. Depois de gerar, você envia o pedido pelo WhatsApp na tela de pedidos, como sempre.</p>
  </form>`) : ''}`;
}

// ---------- 5 e 6. NF-e: custo com impostos e duplicatas ----------

function noteCostCard({ imp, real, dups }) {
  const items = imp.items || [];
  const withExtra = items.filter((l) => l.extraCents > 0);
  const dupList = dups.length ? html`<p class="small">A nota traz ${plural(dups.length, 'duplicata', 'duplicatas')} (${dups.map((d) => `${brDay(d.dueOn)}: ${R(d.cents)}`).join(', ')}).
    Depois de gravar a nota, você lança em A pagar com um toque.</p>` : '';
  if (!withExtra.length) return dupList ? html`<div class="card">${dupList}</div>` : '';
  const extraTotal = withExtra.reduce((a, l) => a + l.extraCents, 0);
  return html`<div class="card" id="custo-real"><h2>Custo com impostos e despesas</h2>
    <p class="mute small">Esta nota tem ${R(extraTotal)} de IPI, ICMS-ST, frete, seguro ou outras despesas por fora do preço dos itens. Com eles, o custo de verdade de cada unidade é:</p>
    <table class="stack"><thead><tr><th>Item</th><th class="n">Preço na nota</th><th class="n">Impostos e despesas</th><th class="n">Custo por unidade</th></tr></thead>
      <tbody>${withExtra.slice(0, 40).map((l) => html`<tr><td data-l="Item">${l.name}</td><td class="n" data-l="Preço">${R(l.unitCents)}</td>
        <td class="n" data-l="Impostos e despesas">${R(l.extraCents)}</td><td class="n" data-l="Custo"><b>${R(l.realUnitCents)}</b></td></tr>`)}</tbody></table>
    ${real ? html`<p class="flash">Os preços abaixo já estão com impostos e despesas. É esse o valor que vai para o histórico e a margem.</p>
      <p><a href="/notas/${imp.id}">Voltar ao preço da nota, sem impostos</a></p>`
    : html`<p><a class="btn sm ghost" href="/notas/${imp.id}?custo=real">Gravar com impostos e despesas no preço</a></p>
      <p class="hint">Para quem não recupera esses impostos, o custo com eles é o que vale para a margem e para comparar com as cotações.</p>`}
    ${dupList}</div>`;
}

function noteDupsCard({ imp, launched, open, canEdit, saved }) {
  if (!imp.dups.length && !launched.length) return '';
  return html`<div class="card" id="duplicatas"><h2>Duplicatas da nota</h2>
    ${saved ? html`<p class="flash" role="status">${plural(saved, 'parcela lançada', 'parcelas lançadas')} em A pagar.</p>` : ''}
    <ul class="qlist">${imp.dups.map((d) => html`<li class="qrow"><b>${d.number || 'Parcela'}</b><span class="mute">vence ${brDay(d.dueOn)}</span><span class="badge">${R(d.cents)}</span></li>`)}</ul>
    ${launched.length ? html`<p class="small">Já estão em <a href="/contas">A pagar</a>: ${plural(launched.length, 'parcela', 'parcelas')}, ${R(launched.reduce((a, p) => a + p.amount_cents, 0))}.</p>`
    : canEdit ? html`<form method="post" action="/notas/${imp.id}/duplicatas" class="stackform">
      ${open.n ? html`<label class="check"><input type="checkbox" name="tirar_pedido" checked> Tirar as ${plural(open.n, 'parcela', 'parcelas')} em aberto do pedido ligado a esta nota (${R(open.total)}), para não pagar duas vezes</label>` : ''}
      <button class="ghost" type="submit">Lançar as duplicatas em A pagar</button></form>`
      : html`<p class="hint">Quem tem acesso de edição lança as duplicatas em A pagar.</p>`}
  </div>`;
}

// ---------- 7. Créditos com fornecedores ----------

function creditsPage({ open, used, issues, shortages, suppliers, error, payablesFor, canEdit, canDelete }) {
  const total = open.reduce((a, c) => a + c.amount_cents, 0);
  const suggestForm = (label, fields, name, amount, reason) => (canEdit ? html`<form method="post" action="/creditos" class="inline tight">
      ${fields}<input type="hidden" name="supplier_name" value="${name}"><input type="hidden" name="amount" value="${centsToInput(amount)}">
      <input type="hidden" name="reason" value="${reason}"><button class="sm ghost" type="submit">${label}</button></form>` : '');
  return html`<div class="top"><div><h1>Créditos com fornecedores</h1>
    <p class="mute">Valores que o fornecedor ficou devendo para a loja: mercadoria avariada creditada, falta numa entrega já paga, devolução, bonificação em dinheiro.
      O crédito aparece em A pagar, na conta do mesmo fornecedor, para abater na hora de pagar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">A pagar</a></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Em aberto${open.length ? html` <span class="mute">· ${R(total)}</span>` : ''}</h2>
      ${open.length ? html`<ul class="qlist">${open.map((c) => {
        const pays = payablesFor(c);
        return html`<li class="qrow" id="credito-${c.id}"><b>${c.supplier_name}</b>
          <span class="mute">${c.reason || 'crédito'} · anotado em ${fmtDate(c.created_at)}${c.created_by ? ` por ${c.created_by}` : ''}</span>
          <span class="badge">${R(c.amount_cents)}</span>
          ${canEdit && pays.length ? html`<form method="post" action="/creditos/${c.id}/usar" class="inline tight">
            <label class="grow">Abater na conta<select name="payable_id">${pays.map((p) => html`<option value="${p.id}">${brDay(p.due_on)} · ${R(p.amount_cents)}${p.description ? ` · ${p.description}` : ''}</option>`)}</select></label>
            <button class="sm" type="submit">Usar</button></form>` : html`<span class="hint">${pays.length ? '' : 'Sem conta em aberto deste fornecedor agora.'}</span>`}
          ${canDelete ? html`<form method="post" action="/creditos/${c.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar este crédito?">Apagar</button></form>` : ''}</li>`;
      })}</ul>` : html`<p class="mute">Nenhum crédito em aberto.</p>`}
    </div>
    <aside class="card" id="lancar"><h2>Anotar crédito</h2>
      ${canEdit ? html`<form method="post" action="/creditos" class="stackform">
        <label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
        <label>Valor (R$)<input name="amount" inputmode="decimal" maxlength="12" required></label>
        <label>Motivo<input name="reason" maxlength="120" placeholder="Ex.: 3 caixas avariadas, devolução"></label>
        <button class="pri" type="submit">Anotar</button></form>` : html`<p class="hint">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>
  ${issues.length || shortages.length ? html`<div class="card"><h2>Pode virar crédito</h2>
    <p class="mute small">Problemas de entrega marcados como creditados e faltas em pedidos conferidos que não foram abatidas.</p>
    <ul class="qlist">${issues.map((d) => html`<li class="qrow"><b>${d.supplier_name || 'Fornecedor'}</b>
        <span class="mute">${d.item_name}: ${d.kind}${d.note ? `, ${d.note}` : ''}</span><span class="badge">${R(d.value_cents)}</span>
        ${d.value_cents > 0 ? suggestForm('Anotar crédito', html`<input type="hidden" name="issue_id" value="${d.id}"><input type="hidden" name="supplier_id" value="${d.supplier_id || ''}">`,
          d.supplier_name || 'Fornecedor', d.value_cents, `${d.item_name} (${d.kind})`) : html`<span class="hint">sem valor anotado</span>`}</li>`)}
      ${shortages.map((o) => html`<li class="qrow"><b>${o.supplier_name || 'Fornecedor'}</b><span class="mute">faltou no pedido de ${o.title}</span><span class="badge">${R(o.rest)}</span>
        ${suggestForm('Anotar crédito', html`<input type="hidden" name="order_id" value="${o.id}"><input type="hidden" name="supplier_id" value="${o.supplier_id || ''}">`,
          o.supplier_name || 'Fornecedor', o.rest, `falta no pedido ${o.title}`)}</li>`)}</ul></div>` : ''}
  ${used.length ? html`<div class="card"><h2>Usados nos últimos meses</h2><ul class="qlist">${used.map((c) => html`<li class="qrow"><b>${c.supplier_name}</b>
    <span class="mute">${c.reason || 'crédito'} · usado em ${fmtDate(c.used_at)}${c.payable_due ? ` na conta de ${brDay(c.payable_due)}` : ''}${c.used_by ? ` por ${c.used_by}` : ''}</span>
    <span class="badge">${R(c.amount_cents)}</span></li>`)}</ul></div>` : ''}`;
}

/** Na conta a pagar: crédito do mesmo fornecedor disponível. */
function payCreditBox(p, credits, { canEdit }) {
  const total = credits.reduce((a, c) => a + c.amount_cents, 0);
  return html`<div class="boleto"><span class="lab">Crédito com este fornecedor: ${R(total)}</span>
    ${canEdit ? html`<div class="acts">${credits.slice(0, 3).map((c) => html`<form method="post" action="/creditos/${c.id}/usar">
      <input type="hidden" name="payable_id" value="${p.id}"><input type="hidden" name="voltar" value="contas">
      <button class="sm ghost" type="submit">Abater ${R(Math.min(c.amount_cents, p.amount_cents))}${c.reason ? ` (${c.reason})` : ''}</button></form>`)}</div>` : ''}</div>`;
}

// ---------- 8. Extrato do banco ----------

function statementForm({ error = null }) {
  return html`<div class="top"><div><h1>Conferir extrato do banco</h1>
    <p class="mute">Baixe o extrato no site ou no aplicativo do banco, em OFX (também chamado de Money) ou em planilha CSV, e mande aqui. O sistema procura,
      para cada saída de dinheiro, a conta em aberto de mesmo valor com vencimento perto, e você confirma quais marcar como pagas.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas">Voltar para A pagar</a></div></div>
  ${error ? errorBox(error) : ''}
  <form method="post" action="/contas/extrato" class="card stackform">
    <label>Arquivo do extrato (OFX ou CSV)<input type="file" accept=".ofx,.csv,.txt,text/csv,text/plain" data-b64="arquivo_b64" data-max="2000000"
      data-too-big="Este arquivo é grande demais. Baixe o extrato de um período menor."></label>
    <input type="hidden" name="arquivo_b64">
    <details><summary>Ou colar o conteúdo do extrato</summary><label class="sr">Conteúdo do extrato<textarea name="texto" rows="6" maxlength="2000000"></textarea></label></details>
    <label class="check"><input type="checkbox" name="sem_sinal"> O extrato só tem saídas, sem o sinal de menos (por exemplo, a lista de pagamentos)</label>
    <button class="pri" type="submit">Conferir</button>
    <p class="hint">O arquivo não fica guardado: ele só serve para achar as contas. Nada é pago nem enviado ao banco.</p>
  </form>`;
}

function statementReview({ format, total, matches, unmatched }) {
  const gapText = (g) => (g === 0 ? 'no dia do vencimento' : g > 0 ? `${plural(g, 'dia', 'dias')} depois do vencimento` : `${plural(-g, 'dia', 'dias')} antes do vencimento`);
  return html`<div class="top"><div><h1>Conferir extrato do banco</h1>
    <p class="mute">Extrato em ${format === 'ofx' ? 'OFX' : 'CSV'} com ${plural(total, 'saída de dinheiro', 'saídas de dinheiro')}.
      ${matches.length ? `Achei ${plural(matches.length, 'conta em aberto', 'contas em aberto')} com o mesmo valor.` : 'Nenhuma conta em aberto bateu com o extrato.'}</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/contas/extrato">Outro extrato</a></div></div>
  ${matches.length ? html`<form method="post" action="/contas/extrato/baixar" class="card">
    <table class="stack"><thead><tr><th>Marcar</th><th>No extrato</th><th>Conta a pagar</th><th class="n">Valor</th></tr></thead>
      <tbody>${matches.map((m) => html`<tr>
        <td data-l="Marcar"><input type="checkbox" name="m" value="${m.payable.id}|${m.debit.day}|${m.method}" aria-label="Marcar a conta de ${m.payable.supplier_name || 'sem fornecedor'} como paga"${Math.abs(m.gap) <= 3 ? html` checked` : ''}></td>
        <td data-l="No extrato">${brDay(m.debit.day)}${m.debit.memo ? html`<br><span class="mute small">${m.debit.memo}</span>` : ''}</td>
        <td data-l="Conta">${m.payable.supplier_name || 'Sem fornecedor'}${m.payable.description ? html`<br><span class="mute small">${m.payable.description}</span>` : ''}
          <br><span class="small${Math.abs(m.gap) > 3 ? ' up' : ''}">vence ${brDay(m.payable.due_on)}, pago ${gapText(m.gap)}</span></td>
        <td class="n" data-l="Valor"><b>${R(m.payable.amount_cents)}</b>${m.method ? html`<br><span class="mute small">${m.method}</span>` : ''}</td></tr>`)}</tbody></table>
    <button class="pri" type="submit">Marcar as escolhidas como pagas</button>
    <p class="hint">Cada conta fica paga no dia que aparece no extrato. As que ficaram a mais de 3 dias do vencimento vêm desmarcadas: confira antes.</p>
  </form>` : ''}
  ${unmatched.length ? html`<details class="card"><summary><h2>Saídas sem conta igual (${unmatched.length})</h2></summary>
    <p class="mute small">Podem ser contas que não estão em A pagar, pagamentos com juros ou desconto, ou gastos que não são de fornecedor.</p>
    <ul class="qlist">${unmatched.slice(0, 100).map((d) => html`<li class="qrow"><b>${brDay(d.day)}</b><span class="mute">${d.memo || ''}</span><span class="badge">${R(d.cents)}</span></li>`)}</ul></details>` : ''}`;
}

// ---------- 9. Indicadores ----------

function indicatorsPage({ months, ind }) {
  const kpi = (label, value, sub = '') => html`<div class="card"><span class="lab">${label}</span><b class="big">${value}</b>${sub ? html`<span class="mute small">${sub}</span>` : ''}</div>`;
  return html`<div class="top"><div><h1>Indicadores de compras</h1>
    <p class="mute">Como a loja está comprando: quanto, de quantos fornecedores, com que prazo e se as entregas chegam no dia. Conta os pedidos enviados no período.</p></div>
    <div class="acts end">${[3, 6, 12].map((m) => html`<a class="btn sm${m === months ? '' : ' ghost'}" href="/indicadores?meses=${m}"${m === months ? html` aria-current="page"` : ''}>${m} meses</a>`)}</div></div>
  ${!ind.count ? html`<div class="card"><p class="mute">Nenhum pedido enviado nos últimos ${months} meses.</p></div>` : html`
  <div class="kpis">
    ${kpi('Total comprado', R(ind.total), plural(ind.count, 'pedido', 'pedidos'))}
    ${kpi('Valor médio do pedido', R(ind.ticket))}
    ${kpi('Prazo médio de pagamento', daysText(ind.payDays), 'do pedido ao vencimento')}
    ${kpi('Entrega no prazo', pctText(ind.onTimePct), ind.onTimeBase ? `de ${plural(ind.onTimeBase, 'pedido', 'pedidos')} com data prometida` : 'sem datas prometidas')}
  </div>
  <div class="kpis">
    ${kpi('Tempo médio de entrega', daysText(ind.deliveryDays))}
    ${kpi('Compras com 2 ou mais propostas', pctText(ind.competitivePct), ind.directCount ? `${plural(ind.directCount, 'pedido direto', 'pedidos diretos')} fora da conta` : '')}
    ${kpi('Fornecedores usados', String(ind.suppliers), ind.top3Share != null ? `os 3 maiores levam ${pctText(ind.top3Share)}` : '')}
    ${kpi('Faltas nas entregas', R(ind.shortage), ind.shortagePct ? `${pctText(ind.shortagePct)} do comprado` : '')}
  </div>
  ${ind.topShare != null && ind.topShare >= 50 && ind.suppliers > 1 ? html`<p class="flash">Um só fornecedor leva ${pctText(ind.topShare)} das compras. Vale cotar com outros para não depender dele.</p>` : ''}
  <div class="card"><h2>Maiores fornecedores</h2>
    <table class="stack"><thead><tr><th>Fornecedor</th><th class="n">Pedidos</th><th class="n">Comprado</th><th class="n">Parte</th></tr></thead>
      <tbody>${ind.ranking.map((r) => html`<tr><td data-l="Fornecedor">${r.name}</td><td class="n" data-l="Pedidos">${r.orders}</td>
        <td class="n" data-l="Comprado">${R(r.total)}</td><td class="n" data-l="Parte">${pctText(r.share)}</td></tr>`)}</tbody></table>
    <p class="hint">Mais detalhes por fornecedor em <a href="/desempenho">Desempenho dos fornecedores</a>.</p></div>`}`;
}

// ---------- 10. Vasilhames ----------

function balanceText(b) {
  return b.balance > 0 ? `${formatQtyNumber(b.balance)} com a loja` : `${formatQtyNumber(-b.balance)} devolvidos a mais`;
}

function containersPage({ balances, moves, kinds, suppliers, today, me, canEdit, canDeleteAll, preset, error }) {
  const owed = balances.filter((b) => b.balance > 0 && b.unit_cents != null).reduce((a, b) => a + b.balance * b.unit_cents, 0);
  return html`<div class="top"><div><h1>Vasilhames</h1>
    <p class="mute">Engradados, garrafões, botijões, paletes e caixas que o fornecedor deixa na loja e leva de volta. Anote o que chegou e o que voltou
      para saber quanto está com você e não pagar por vasilhame perdido.</p></div></div>
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Com a loja agora</h2>
      ${balances.length ? html`<ul class="qlist">${balances.map((b) => html`<li class="qrow"><a href="/fornecedores/${b.supplier_id}#vasilhames"><b>${b.supplier}</b></a>
        <span class="mute">${b.kind}</span><span class="badge${b.balance < 0 ? ' warn' : ''}">${balanceText(b)}</span></li>`)}</ul>
        ${owed ? html`<p class="small">Pelo valor anotado, o que está com a loja vale ${R(owed)}.</p>` : ''}` : html`<p class="mute">Nenhum vasilhame com a loja.</p>`}
    </div>
    <aside class="card"><h2>Anotar</h2>
      ${canEdit ? html`<form method="post" action="/vasilhames" class="stackform">
        <label>Fornecedor<select name="supplier_id" required><option value="">Escolha</option>${suppliers.map((s) => html`<option value="${s.id}"${s.id === preset ? html` selected` : ''}>${s.name}</option>`)}</select></label>
        <fieldset class="days"><legend>O que aconteceu</legend>
          <label class="check"><input type="radio" name="dir" value="recebi" checked> Chegou na loja</label>
          <label class="check"><input type="radio" name="dir" value="devolvi"> Voltou para o fornecedor</label></fieldset>
        <label>O que é<input name="kind" maxlength="60" required list="vasilhame-tipos" placeholder="Ex.: engradado de cerveja, botijão P13"></label>
        <datalist id="vasilhame-tipos">${kinds.map((k) => html`<option value="${k}">`)}</datalist>
        <label>Quantidade<input name="qty" inputmode="numeric" maxlength="6" required></label>
        <label>Dia<input type="date" name="day" value="${today}" max="${today}"></label>
        <label>Valor de cada um (R$, opcional)<input name="unit_value" inputmode="decimal" maxlength="10" placeholder="o que cobram se não voltar"></label>
        <label>Observação<input name="note" maxlength="120"></label>
        <button class="pri" type="submit">Anotar</button></form>` : html`<p class="hint">Seu acesso é só de leitura.</p>`}
    </aside>
  </div>
  ${moves.length ? html`<div class="card"><h2>Últimos registros</h2><ul class="qlist">${moves.map((m) => html`<li class="qrow"><b>${m.supplier}</b>
    <span class="mute">${brDay(m.day)} · ${m.qty > 0 ? 'chegaram' : 'voltaram'} ${formatQtyNumber(Math.abs(m.qty))} ${m.kind}${m.note ? ` · ${m.note}` : ''}${m.created_by ? ` · ${m.created_by}` : ''}</span>
    ${canEdit && (canDeleteAll || m.created_by === me.name) ? html`<form method="post" action="/vasilhames/${m.id}/apagar" class="inline"><button class="sm ghost" type="submit" data-confirm="Apagar este registro?">Apagar</button></form>` : ''}</li>`)}</ul></div>` : ''}`;
}

function supplierContainers({ supplier: s, balances, canEdit, today }) {
  return html`<h2 id="vasilhames">Vasilhames</h2>
    ${balances.length ? html`<ul class="qlist">${balances.map((b) => html`<li class="qrow"><b>${b.kind}</b><span class="badge${b.balance < 0 ? ' warn' : ''}">${balanceText(b)}</span></li>`)}</ul>`
    : html`<p class="mute small">Nenhum vasilhame deste fornecedor com a loja.</p>`}
    ${canEdit ? html`<details class="pick"><summary>Anotar vasilhame</summary><form method="post" action="/vasilhames" class="stackform">
      <input type="hidden" name="supplier_id" value="${s.id}"><input type="hidden" name="voltar" value="fornecedor"><input type="hidden" name="day" value="${today}">
      <fieldset class="days"><legend>O que aconteceu</legend>
        <label class="check"><input type="radio" name="dir" value="recebi" checked> Chegou na loja</label>
        <label class="check"><input type="radio" name="dir" value="devolvi"> Voltou para o fornecedor</label></fieldset>
      <label>O que é<input name="kind" maxlength="60" required placeholder="Ex.: engradado"></label>
      <label>Quantidade<input name="qty" inputmode="numeric" maxlength="6" required></label>
      <button class="ghost" type="submit">Anotar</button></form></details>` : ''}
    <p class="hint"><a href="/vasilhames">Todos os vasilhames</a></p>`;
}

module.exports = {
  bonusCard, preferredCard, preferredPage, feedbackCard, directPage, noteCostCard, noteDupsCard, creditsPage, payCreditBox,
  statementForm, statementReview, indicatorsPage, containersPage, supplierContainers,
};
