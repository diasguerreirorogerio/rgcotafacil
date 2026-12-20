'use strict';

// Telas da décima oitava rodada: doações, verbas de fornecedor, rendimento de carnes e hortifrúti, transferências entre
// lojas, faturamento e Simples Nacional, provisão de 13º e férias, banco de horas, leitura do relógio de luz, seguros da
// loja e chaves da loja.

const { html } = require('./html');
const { formatBRL: R } = require('../core/money');
const { plural, errorBox } = require('./helpers');
const { addDays } = require('../core/payterms');
const {
  lineCents, DONATION_REASONS, FUND_KINDS, FUND_FORMS, TRANSFER_STATUS, SIMPLES_LIMIT, SIMPLES_SUBLIMIT, MEI_LIMIT, HOUR_KINDS, BANK_DAYS,
  minutesText, POLICY_KINDS, CLAIM_STATUS,
} = require('../core/office');

const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');
const shortDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : '');
const FULL_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthFull = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const monthShort = (m) => `${FULL_MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3)}/${m.slice(2, 4)}`;
const shiftM = (month, k) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const num = (n) => String(n).replace('.', ',');
const qtyText = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const pct = (n) => `${Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
const moneyInput = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
const flash = (msg) => (msg ? html`<p class="flash" role="status">${msg}</p>` : '');
const readOnly = html`<p class="hint">Seu acesso é só de leitura.</p>`;
const approveOnly = html`<p class="hint">Só o dono da conta ou quem aprova compras lança aqui.</p>`;
const pickStore = html`<p class="hint">Escolha uma loja no alto da tela para lançar aqui.</p>`;
const opts = (map, value) => Object.entries(map).map(([k, v]) => html`<option value="${k}"${k === value ? html` selected` : ''}>${v}</option>`);
const namesList = (id, names) => html`<datalist id="${id}">${names.map((n) => html`<option value="${n}">`)}</datalist>`;
const monthNav = (path, month, current) => html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, -1)}">Mês anterior</a>${month < current ? html`<a class="btn sm ghost" href="${path}?mes=${shiftM(month, 1)}">Mês seguinte</a>` : ''}`;
const del = (action, question, label = 'Apagar') => html`<form method="post" action="${action}" class="inline tight" data-confirm="${question}"><button class="sm ghost" type="submit">${label}</button></form>`;
const productSelect = (name, products, label = 'Produto da lista') => html`<label>${label}<select name="${name}"><option value="">Escolha, ou escreva ao lado</option>
  ${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></label>`;

// ---------- 1. Doações ----------

function donationsPage({ rows, report, yearTotal, month, current, today, products, institutions, canEdit, hasStore, saved, error }) {
  return html`<div class="top"><div><h1>Doações · ${monthFull(month)}</h1>
    <p class="mute">O que a loja doa em vez de jogar fora: pão do dia, fruta madura, produto perto do vencimento. Fica anotado para quem recebeu, com o valor
      pelo custo, e dá para imprimir um termo para a instituição assinar. Converse com o contador sobre como lançar as doações na contabilidade.</p></div>
    <div class="acts end">${monthNav('/doacoes', month, current)}<a class="btn sm ghost" href="/perdas">Perdas e quebras</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(report.total)}</b><span>doado no mês, pelo custo</span></div><div><b>${report.count}</b><span>${report.count === 1 ? 'lançamento' : 'lançamentos'} no mês</span></div>
    <div><b>${R(yearTotal)}</b><span>doado em ${month.slice(0, 4)}</span></div><div><b>${report.byInstitution.length}</b><span>${report.byInstitution.length === 1 ? 'instituição' : 'instituições'} no mês</span></div></div>
  ${canEdit ? html`<form method="post" action="/doacoes" class="card stackform"><h2>Anotar doação</h2><div class="grid2">
      <label>Para quem<input name="institution" maxlength="80" required list="instituicoes" placeholder="Lar São Vicente"></label>
      ${productSelect('product_id', products)}
      <label>Ou escreva o produto<input name="name" maxlength="80" placeholder="Pão francês"></label>
      <label>Quantidade<input name="qty" inputmode="decimal" maxlength="10" required placeholder="5"></label>
      <label>Unidade (se escreveu o produto)<input name="unit" maxlength="20" placeholder="kg"></label>
      <label>Custo de cada um (R$)<input name="unit_price" inputmode="decimal" maxlength="12" placeholder="em branco: último preço pago"></label>
      <label>Motivo<select name="reason">${opts(DONATION_REASONS, 'vencimento')}</select></label>
      <label>Dia<input type="date" name="donated_on" value="${today}" max="${today}" min="${addDays(today, -60)}"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Retirado pela Irmã Lúcia"></label></div>
      ${namesList('instituicoes', institutions)}
      <button class="pri" type="submit">Anotar</button></form>` : hasStore ? readOnly : pickStore}
  ${report.byInstitution.length ? html`<div class="card"><h2>Por instituição</h2><table class="stack"><thead><tr><th>Instituição</th><th>Lançamentos</th><th>Valor pelo custo</th><th></th></tr></thead><tbody>
    ${report.byInstitution.map((g) => html`<tr><td data-l="Instituição"><b>${g.name}</b></td><td data-l="Lançamentos">${g.count}</td><td data-l="Valor">${R(g.total)}</td>
      <td><a class="btn sm ghost" href="/doacoes/termo?mes=${month}&instituicao=${encodeURIComponent(g.name)}">Termo para assinar</a></td></tr>`)}
    </tbody></table>
    <p class="small mute">Por motivo: ${report.byReason.map((g, i) => html`${i ? ' · ' : ''}${g.name} ${R(g.total)}`)}</p>
    ${report.noValue ? html`<p class="hint">${plural(report.noValue, 'lançamento está', 'lançamentos estão')} sem custo (o produto ainda não teve preço pago) e ${report.noValue === 1 ? 'conta' : 'contam'} zero no total.</p>` : ''}</div>` : ''}
  ${rows.length ? html`<div class="card"><h2>Lançamentos do mês</h2><table class="stack"><thead><tr><th>Dia</th><th>Produto</th><th>Para quem</th><th>Valor</th><th></th></tr></thead><tbody>
    ${rows.map((d) => html`<tr><td data-l="Dia">${shortDay(d.donated_on)}</td><td data-l="Produto">${qtyText(d.qty)} ${d.unit} de ${d.name}<br><span class="mute small">${DONATION_REASONS[d.reason]}${d.note ? ` · ${d.note}` : ''}</span></td>
      <td data-l="Para quem">${d.institution}</td><td data-l="Valor">${d.unit_cents == null ? html`<span class="mute">sem custo</span>` : R(lineCents(d.qty, d.unit_cents))}</td>
      <td>${canEdit ? del(`/doacoes/${d.id}/apagar`, 'Apagar esta doação?') : ''}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card empty"><p class="mute">Nenhuma doação anotada neste mês.</p></div>`}`;
}

function donationTerm({ rows, report, month, shop }) {
  const inst = rows[0].institution;
  return html`<div class="folha"><h1>Termo de recebimento de doação</h1>
    <p>Doador: <b>${shop}</b></p><p>Instituição: <b>${inst}</b></p><p>Período: ${monthFull(month)}</p>
    <table class="sheet"><thead><tr><th>Data</th><th>Produto</th><th class="n">Quantidade</th><th class="n">Valor pelo custo</th></tr></thead><tbody>
      ${rows.map((d) => html`<tr><td>${brDay(d.donated_on)}</td><td>${d.name}</td><td class="n">${qtyText(d.qty)} ${d.unit}</td><td class="n">${d.unit_cents == null ? '' : R(lineCents(d.qty, d.unit_cents))}</td></tr>`)}
      <tr class="grp"><td colspan="3"><b>Total</b></td><td class="n"><b>${R(report.total)}</b></td></tr>
    </tbody></table>
    <p class="small">A instituição acima declara que recebeu os produtos listados, sem nenhum pagamento, em condições de consumo.</p>
    <p>_______________________________________<br>Nome e assinatura de quem recebeu, por ${inst}</p></div>
  <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/doacoes?mes=${month}">Voltar</a></p>`;
}

// ---------- 2. Verbas de fornecedor ----------

const FUND_BADGE = { aberta: html`<span class="badge">a receber</span>`, parcial: html`<span class="badge warn">recebida em parte</span>`, atrasada: html`<span class="badge new">prazo vencido</span>`,
  recebida: html`<span class="badge ok">recebida</span>`, cancelada: html`<span class="badge">cancelada</span>` };

function fundRow({ f, receipts, s }, { today, canEdit, canCancel }) {
  return html`<li class="card"><div class="acts" style="justify-content:space-between"><div><b>${f.supplier_name}</b> · ${FUND_KINDS[f.kind]} ${FUND_BADGE[s.state]}</div><b>${R(f.promised_cents)}</b></div>
    <p class="small mute">${FUND_FORMS[f.form]} · combinada em ${brDay(f.agreed_on)}${f.due_on ? ` · prazo ${brDay(f.due_on)}` : ''}${s.lateDays ? ` (${plural(s.lateDays, 'dia', 'dias')} atrás)` : ''}${f.contact ? ` · com ${f.contact}` : ''}${f.note ? ` · ${f.note}` : ''}</p>
    ${receipts.length ? html`<ul class="plain small">${receipts.map((r) => html`<li>Recebido ${R(r.amount_cents)} em ${brDay(r.received_on)}${r.note ? ` (${r.note})` : ''}
      ${canCancel ? del(`/verbas/recebimentos/${r.id}/apagar`, 'Apagar este recebimento?') : ''}</li>`)}</ul>` : ''}
    ${s.left && canEdit ? html`<details><summary class="small">Lançar recebimento (falta ${R(s.left)})</summary><form method="post" action="/verbas/${f.id}/receber" class="inline">
      <label>Valor<input name="amount" inputmode="decimal" maxlength="12" placeholder="${moneyInput(s.left)}"></label>
      <label>Dia<input type="date" name="received_on" value="${today}" max="${today}"></label>
      <label class="grow">Como veio<input name="note" maxlength="120" placeholder="Desconto no boleto 1234"></label><button class="sm" type="submit">Lançar</button></form></details>` : ''}
    ${s.left && canCancel ? html`<div class="acts end">${del(`/verbas/${f.id}/cancelar`, `Cancelar a verba de ${f.supplier_name}? Ela sai da lista de a receber.`, 'Cancelar verba')}</div>` : ''}</li>`;
}

function fundsPage({ open, done, suppliers, today, year, totals, bySupplier, canEdit, canCancel, saved, error }) {
  return html`<div class="top"><div><h1>Verbas de fornecedor</h1>
    <p class="mute">O dinheiro que o fornecedor promete fora do preço: verba de aniversário da loja, de inauguração, enxoval de produto novo, ponta de gôndola,
      encarte. Promessa de vendedor costuma ser esquecida; aqui fica o valor, como vai ser pago e até quando, para cobrar na próxima visita.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/acordos">Preço combinado</a><a class="btn sm ghost" href="/creditos">Créditos com fornecedores</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(totals.open)}</b><span>a receber</span></div><div><b>${R(totals.late)}</b><span>com o prazo vencido</span></div>
    <div><b>${R(totals.year)}</b><span>recebido em ${year}</span></div></div>
  ${canEdit ? html`<details class="card"${open.length ? '' : html` open`}><summary><b>Anotar verba combinada</b></summary><form method="post" action="/verbas" class="stackform"><div class="grid2">
      <label>Fornecedor da lista<select name="supplier_id"><option value="">Escolha, ou escreva ao lado</option>${suppliers.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
      <label>Ou escreva o fornecedor<input name="supplier_name" maxlength="80" placeholder="Laticínios Serra"></label>
      <label>Tipo de verba<select name="kind">${opts(FUND_KINDS, 'aniversario')}</select></label>
      <label>Como vai pagar<select name="form">${opts(FUND_FORMS, 'desconto')}</select></label>
      <label>Valor combinado (R$)<input name="promised" inputmode="decimal" maxlength="12" required placeholder="500,00"></label>
      <label>Combinado em<input type="date" name="agreed_on" value="${today}" max="${today}"></label>
      <label>Prazo para receber<input type="date" name="due_on" min="${addDays(today, -730)}"></label>
      <label>Com quem combinou<input name="contact" maxlength="80" placeholder="Carlos, vendedor"></label>
      <label class="grow">Observação<input name="note" maxlength="200" placeholder="Em troca de ponta de gôndola em janeiro"></label></div>
      <button class="pri" type="submit">Anotar</button></form></details>` : readOnly}
  <h2>A receber</h2>
  ${open.length ? html`<ul class="plain">${open.map((r) => fundRow(r, { today, canEdit, canCancel }))}</ul>` : html`<div class="card empty"><p class="mute">Nenhuma verba a receber.</p></div>`}
  ${bySupplier.length ? html`<div class="card"><h2>Recebido em ${year} por fornecedor</h2><ul class="plain">${bySupplier.map((s) => html`<li>${s.name}: <b>${R(s.total)}</b></li>`)}</ul></div>` : ''}
  ${done.length ? html`<details class="card"><summary><b>Recebidas e canceladas</b></summary><ul class="plain">${done.map((r) => fundRow(r, { today, canEdit: false, canCancel }))}</ul></details>` : ''}`;
}

// ---------- 3. Rendimento de carnes e hortifrúti ----------

function yieldPage({ summary, tests, calcOf, products, markup, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Rendimento de carnes e hortifrúti</h1>
    <p class="mute">Quem compra a peça inteira ou a caixa de verdura vende menos do que pagou: sai osso, sebo, aparas, folha feia. Pese o que comprou e o que ficou
      bom para vender, e o app mostra o custo de verdade de cada quilo vendido, com o preço de venda sugerido pela sua margem (${pct(markup)} sobre o custo).</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/fichas">Fichas técnicas</a><a class="btn sm ghost" href="/precos-venda">Preços de venda</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canEdit ? html`<form method="post" action="/rendimento" class="card stackform"><h2>Anotar teste de rendimento</h2><div class="grid2">
      ${productSelect('product_id', products)}
      <label>Ou escreva o produto<input name="name" maxlength="80" placeholder="Alcatra com maminha"></label>
      <label>Unidade<input name="unit" maxlength="20" value="kg"></label>
      <label>Quanto comprou<input name="bought_qty" inputmode="decimal" maxlength="10" required placeholder="10,4"></label>
      <label>Quanto pagou no total (R$)<input name="bought_total" inputmode="decimal" maxlength="12" required placeholder="395,20"></label>
      <label>Quanto ficou para vender<input name="usable_qty" inputmode="decimal" maxlength="10" required placeholder="8,1"></label>
      <label>O que vendeu do resto (R$)<input name="byproduct" inputmode="decimal" maxlength="12" placeholder="Osso e sebo, se vendeu"></label>
      <label>Dia do teste<input type="date" name="tested_on" value="${today}" max="${today}" min="${addDays(today, -365)}"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Fornecedor Frigorífico Boa Carne"></label></div>
      <button class="pri" type="submit">Calcular e anotar</button></form>` : readOnly}
  ${summary.length ? html`<div class="card"><h2>Custo de verdade por produto</h2><table class="stack"><thead><tr><th>Produto</th><th>Rendimento</th><th>Custo pago</th><th>Custo de verdade</th><th>Preço</th></tr></thead><tbody>
    ${summary.map((g) => html`<tr><td data-l="Produto"><b>${g.name}</b><br><span class="mute small">${plural(g.tests.length, 'teste', 'testes')}${g.spread >= 5 ? html` · <span class="badge warn">varia ${num(g.spread)} pontos</span>` : ''}</span></td>
      <td data-l="Rendimento">${num(g.avgPct)}%<br><span class="mute small">último ${num(g.calc.pct)}%</span></td>
      <td data-l="Custo pago">${R(g.calc.nominal)}/${g.unit}</td>
      <td data-l="Custo de verdade"><b>${R(g.calc.real)}/${g.unit}</b><br><span class="mute small">${g.calc.extraPct >= 0 ? '+' : ''}${num(g.calc.extraPct)}% sobre o pago</span></td>
      <td data-l="Preço">${g.sale ? html`${R(g.sale)} hoje<br><span class="${g.margin != null && g.margin < 15 ? 'badge new' : 'mute small'}">margem ${g.margin == null ? '—' : `${num(g.margin)}%`}</span>` : html`<span class="mute small">sem preço salvo</span>`}
        <br><span class="small">sugerido ${R(g.suggested)}</span></td></tr>`)}
    </tbody></table>
    <p class="hint">O custo de verdade é o que pagou, menos o que vendeu do resto, dividido pelo que ficou para vender. Quando o rendimento varia muito de um teste para outro, vale conferir o fornecedor ou o corte.</p></div>` : ''}
  ${tests.length ? html`<div class="card"><h2>Testes anotados</h2><table class="stack"><thead><tr><th>Dia</th><th>Produto</th><th>Comprou</th><th>Ficou</th><th></th></tr></thead><tbody>
    ${tests.map((t) => { const c = calcOf(t); return html`<tr><td data-l="Dia">${shortDay(t.tested_on)}</td><td data-l="Produto">${t.name}${t.note ? html`<br><span class="mute small">${t.note}</span>` : ''}</td>
      <td data-l="Comprou">${qtyText(t.bought_qty)} ${t.unit} por ${R(t.bought_cents)}</td><td data-l="Ficou">${qtyText(t.usable_qty)} ${t.unit} (${num(c.pct)}%)</td>
      <td>${canEdit ? del(`/rendimento/${t.id}/apagar`, 'Apagar este teste?') : ''}</td></tr>`; })}
  </tbody></table></div>` : html`<div class="card empty"><p class="mute">Nenhum teste anotado ainda. Comece pela carne que mais vende.</p></div>`}`;
}

// ---------- 4. Transferências entre lojas ----------

const TR_BADGE = { enviada: 'badge warn', recebida: 'badge ok', cancelada: 'badge' };

function transfersPage({ list, balance, month, current, storeName, here, others, multi, products, lines, today, hereId, canEdit, saved, error }) {
  if (!multi) {
    return html`<div class="top"><div><h1>Transferências entre lojas</h1></div></div>
      <div class="card empty"><p class="mute">Esta parte serve para quem tem mais de uma loja na conta: anotar a mercadoria que sai de uma e chega na outra.
        Cadastre a segunda loja em <a href="/lojas">Lojas</a> para usar.</p></div>`;
  }
  const waiting = list.filter((t) => t.status === 'enviada');
  const monthList = list.filter((t) => t.sent_on.startsWith(month) && t.status !== 'enviada');
  const row = (t) => html`<tr><td data-l="Dia">${shortDay(t.sent_on)}</td><td data-l="De → para"><a href="/transferencias/${t.id}">${storeName(t.from_store_id)} → ${storeName(t.to_store_id)}</a></td>
    <td data-l="Itens">${plural(t.items.length, 'item', 'itens')}${t.tot.diffs.length ? html`<br><span class="badge new">${plural(t.tot.diffs.length, 'diferença', 'diferenças')}</span>` : ''}</td>
    <td data-l="Valor">${R(t.total_received ?? t.total_sent)}</td>
    <td><span class="${TR_BADGE[t.status]}">${TRANSFER_STATUS[t.status]}</span>${t.status === 'enviada' && hereId === t.to_store_id ? html` <a class="btn sm" href="/transferencias/${t.id}">Conferir</a>` : ''}</td></tr>`;
  return html`<div class="top"><div><h1>Transferências entre lojas · ${monthFull(month)}</h1>
    <p class="mute">A mercadoria que sai de uma loja para outra da conta: quem manda anota, quem recebe confere as quantidades. O valor vai pelo último preço pago,
      e no fim do mês dá para ver quanto cada loja mandou e recebeu. Não mexe na contagem de estoque.</p></div>
    <div class="acts end">${monthNav('/transferencias', month, current)}</div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canEdit ? html`<details class="card"${waiting.length ? '' : html` open`}><summary><b>Mandar mercadoria de ${here.name}</b></summary><form method="post" action="/transferencias" class="stackform">
      <div class="grid2"><label>Para a loja<select name="to_store_id" required><option value="">Escolha</option>${others.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
        <label>Dia<input type="date" name="sent_on" value="${today}" max="${today}" min="${addDays(today, -30)}"></label></div>
      <table class="stack"><thead><tr><th>Produto da lista</th><th>Ou escreva</th><th>Quantidade</th><th>Custo de cada (R$)</th></tr></thead><tbody>
        ${Array.from({ length: lines }, (_, i) => html`<tr><td data-l="Produto"><select name="product_${i}" aria-label="Produto ${i + 1}"><option value=""></option>${products.map((p) => html`<option value="${p.id}">${p.name} (${p.unit})</option>`)}</select></td>
          <td data-l="Ou escreva"><input name="name_${i}" maxlength="80" aria-label="Nome do produto ${i + 1}"></td><td data-l="Quantidade"><input name="qty_${i}" inputmode="decimal" maxlength="10" aria-label="Quantidade ${i + 1}"></td>
          <td data-l="Custo"><input name="price_${i}" inputmode="decimal" maxlength="12" placeholder="último pago" aria-label="Custo ${i + 1}"></td></tr>`)}
      </tbody></table>
      <label>Observação<input name="note" maxlength="200" placeholder="Levado pelo João no carro da loja"></label>
      <button class="pri" type="submit">Anotar a transferência</button></form></details>` : !here ? pickStore : readOnly}
  ${waiting.length ? html`<div class="card"><h2>A caminho</h2><table class="stack"><thead><tr><th>Dia</th><th>De → para</th><th>Itens</th><th>Valor</th><th></th></tr></thead><tbody>${waiting.map(row)}</tbody></table></div>` : ''}
  ${balance.length ? html`<div class="card"><h2>Saldo do mês (recebidas)</h2><table class="stack"><thead><tr><th>Loja</th><th>Mandou</th><th>Recebeu</th><th>Diferença</th></tr></thead><tbody>
    ${balance.map((b) => html`<tr><td data-l="Loja"><b>${b.name}</b></td><td data-l="Mandou">${R(b.sent)}</td><td data-l="Recebeu">${R(b.received)}</td>
      <td data-l="Diferença">${b.received - b.sent >= 0 ? '+' : '−'} ${R(Math.abs(b.received - b.sent))}</td></tr>`)}</tbody></table></div>` : ''}
  ${monthList.length ? html`<div class="card"><h2>No mês</h2><table class="stack"><thead><tr><th>Dia</th><th>De → para</th><th>Itens</th><th>Valor</th><th></th></tr></thead><tbody>${monthList.map(row)}</tbody></table></div>`
    : waiting.length ? '' : html`<div class="card empty"><p class="mute">Nenhuma transferência neste mês.</p></div>`}`;
}

function transferPage({ t, storeName, printing, canReceive, receiveHint, canCancel, saved, error }) {
  const head = html`<h1>Transferência: ${storeName(t.from_store_id)} → ${storeName(t.to_store_id)}</h1>
    <p>Mandada em ${brDay(t.sent_on)} por ${t.created_by}${t.received_on ? ` · recebida em ${brDay(t.received_on)} por ${t.received_by}` : ''}${t.note ? ` · ${t.note}` : ''}</p>`;
  if (printing) {
    return html`<div class="folha">${head}<table class="sheet"><thead><tr><th>Produto</th><th class="n">Mandado</th><th class="n">Recebido</th></tr></thead><tbody>
      ${t.items.map((i) => html`<tr><td>${i.name}</td><td class="n">${qtyText(i.qty)} ${i.unit}</td><td class="${i.received_qty == null ? 'blank' : 'n'}">${i.received_qty == null ? '' : `${qtyText(i.received_qty)} ${i.unit}`}</td></tr>`)}
      </tbody></table><p>_______________________________________<br>Quem conferiu na loja ${storeName(t.to_store_id)}</p></div>
      <p class="noprint"><button class="pri" type="button" data-print>Imprimir</button> <a class="btn ghost" href="/transferencias/${t.id}">Voltar</a></p>`;
  }
  return html`<div class="top"><div>${head}<p><span class="${TR_BADGE[t.status]}">${TRANSFER_STATUS[t.status]}</span></p></div>
    <div class="acts end"><a class="btn sm ghost" href="/transferencias/${t.id}?imprimir=1">Imprimir para levar</a><a class="btn sm ghost" href="/transferencias">Voltar</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${receiveHint ? html`<p class="hint notice">Para conferir o que chegou, escolha a loja ${storeName(t.to_store_id)} no alto da tela.</p>` : ''}
  ${canReceive ? html`<form method="post" action="/transferencias/${t.id}/receber" class="card stackform"><h2>Conferir o que chegou</h2>
      <p class="mute small">Deixe em branco o que chegou certo. Escreva a quantidade que chegou quando for diferente (0 se não veio).</p>
      <table class="stack"><thead><tr><th>Produto</th><th>Mandado</th><th>Chegou</th></tr></thead><tbody>
      ${t.items.map((i) => html`<tr><td data-l="Produto">${i.name}</td><td data-l="Mandado">${qtyText(i.qty)} ${i.unit}</td>
        <td data-l="Chegou"><input name="got_${i.id}" inputmode="decimal" maxlength="10" placeholder="${num(i.qty)}" aria-label="Chegou de ${i.name}"></td></tr>`)}
      </tbody></table><button class="pri" type="submit">Confirmar recebimento</button></form>` : html`<div class="card"><table class="stack"><thead><tr><th>Produto</th><th>Mandado</th><th>Chegou</th><th>Custo</th></tr></thead><tbody>
      ${t.items.map((i) => html`<tr><td data-l="Produto">${i.name}</td><td data-l="Mandado">${qtyText(i.qty)} ${i.unit}</td>
        <td data-l="Chegou">${i.received_qty == null ? '—' : html`${qtyText(i.received_qty)} ${i.unit}${Math.abs(i.received_qty - i.qty) > 0.0005 ? html` <span class="badge new">diferente</span>` : ''}`}</td>
        <td data-l="Custo">${i.unit_cents == null ? html`<span class="mute">sem custo</span>` : R(lineCents(i.received_qty ?? i.qty, i.unit_cents))}</td></tr>`)}
      </tbody></table><p><b>Total: ${R(t.total_received ?? t.total_sent)}</b></p></div>`}
  ${canCancel ? html`<div class="acts end">${del(`/transferencias/${t.id}/cancelar`, 'Cancelar esta transferência? A outra loja não vai mais precisar conferir.', 'Cancelar transferência')}</div>` : ''}`;
}

// ---------- 5. Faturamento e Simples Nacional ----------

function simplesPage({ set, tables, month, rows, ytd, prevYear, canFill, saved, error }) {
  const mei = set.regime === 'mei';
  const cur = rows[0];
  const meiPct = Math.round((ytd / MEI_LIMIT) * 100);
  const rbtNote = (r) => (r.rule === 'primeiro' ? 'primeiro mês: receita do mês × 12' : r.rule === 'proporcional' ? 'empresa nova: média dos meses × 12' : r.missing ? `faltam ${plural(r.missing, 'mês', 'meses')} anteriores` : '');
  return html`<div class="top"><div><h1>Faturamento e Simples Nacional</h1>
    <p class="mute">Anote o faturamento de cada mês e o app mostra a receita dos últimos 12 meses, a faixa e a alíquota efetiva do Simples, uma estimativa do DAS
      e quanto falta para os limites. É uma conta de apoio: o valor que vale é o que o contador calcula e o PGDAS-D gera. Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/vendas">Vendas do dia</a><a class="btn sm ghost" href="/fluxo-caixa">Fluxo de caixa</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${set.unset ? html`<p class="hint notice">Confira os dados da empresa abaixo antes de usar a conta: o app começou com Simples Nacional, Anexo I (comércio).</p>` : ''}
  ${mei ? html`<div class="kpis"><div><b>${R(ytd)}</b><span>faturado em ${month.slice(0, 4)}</span></div><div><b>${meiPct}%</b><span>do limite do MEI (${R(MEI_LIMIT)} no ano)</span></div>
      <div><b>${R(Math.max(0, MEI_LIMIT - ytd))}</b><span>ainda cabe no ano</span></div></div>
    ${ytd > MEI_LIMIT ? html`<p class="error" role="alert">O faturamento do ano passou do limite do MEI. Fale com o contador logo: passar até 20% muda a forma de pagar, e mais que isso
      faz a empresa sair do MEI desde o começo do ano.</p>` : meiPct >= 80 ? html`<p class="hint notice">O faturamento do ano já passou de 80% do limite do MEI. Vale conversar com o contador sobre a mudança para o Simples.</p>` : ''}`
  : html`<div class="kpis"><div><b>${R(cur.rbt12.total)}</b><span>receita dos 12 meses antes de ${monthFull(month)}</span></div>
      <div><b>${cur.rate.effective == null ? '—' : pct(cur.rate.effective)}</b><span>alíquota efetiva ${cur.rate.band ? `(faixa ${cur.rate.band}, nominal ${pct(cur.rate.nominal)})` : ''}</span></div>
      <div><b>${R(ytd)}</b><span>faturado em ${month.slice(0, 4)}</span></div><div><b>${R(prevYear)}</b><span>faturado em ${Number(month.slice(0, 4)) - 1}</span></div></div>
    ${ytd > SIMPLES_LIMIT || cur.rbt12.total > SIMPLES_LIMIT ? html`<p class="error" role="alert">A receita passou de ${R(SIMPLES_LIMIT)}, o limite do Simples Nacional. Fale com o contador.</p>`
      : ytd > SIMPLES_SUBLIMIT ? html`<p class="hint notice">O faturamento do ano passou de ${R(SIMPLES_SUBLIMIT)}: acima disso o ICMS deixa de ser pago dentro do DAS. Converse com o contador.</p>` : ''}`}
  <div class="card"><h2>Faturamento por mês</h2>
    ${canFill ? html`<form method="post" action="/simples/usar-vendas" class="inline"><p class="small grow">Há meses vazios com vendas do dia anotadas. Dá para preencher com a soma delas (o que já foi escrito não muda).</p>
      <button class="sm ghost" type="submit">Usar as vendas do dia</button></form>` : ''}
    <table class="stack"><thead><tr><th>Mês</th><th>Faturamento</th>${mei ? '' : html`<th>Receita 12 meses</th><th>Alíquota</th><th>DAS estimado</th>`}</tr></thead><tbody>
    ${rows.map((r) => html`<tr><td data-l="Mês">${monthShort(r.month)}${r.month === month ? html` <span class="mute small">(em andamento)</span>` : ''}</td>
      <td data-l="Faturamento"><form method="post" action="/simples/mes" class="inline tight"><input type="hidden" name="month" value="${r.month}">
        <input name="amount" inputmode="decimal" maxlength="15" value="${moneyInput(r.amount)}" placeholder="${r.sales != null ? `vendas: ${moneyInput(r.sales)}` : ''}" aria-label="Faturamento de ${monthFull(r.month)}">
        <button class="sm ghost" type="submit">Salvar</button></form></td>
      ${mei ? '' : html`<td data-l="Receita 12 meses">${R(r.rbt12.total)}${rbtNote(r.rbt12) ? html`<br><span class="mute small">${rbtNote(r.rbt12)}</span>` : ''}</td>
        <td data-l="Alíquota">${r.rate.effective == null ? '—' : pct(r.rate.effective)}</td><td data-l="DAS estimado">${r.das == null ? '—' : R(r.das)}</td>`}</tr>`)}
    </tbody></table>
    <p class="hint">Faturamento é a receita bruta do mês (o que vendeu, antes de tirar custos). Deixe o campo em branco e salve para apagar o mês.</p></div>
  <details class="card"${set.unset ? html` open` : ''}><summary><b>Dados da empresa</b></summary><form method="post" action="/simples/empresa" class="stackform"><div class="grid2">
      <label>Regime<select name="regime"><option value="simples"${mei ? '' : html` selected`}>Simples Nacional</option><option value="mei"${mei ? html` selected` : ''}>MEI</option></select></label>
      <label>Anexo do Simples<select name="anexo">${Object.entries(tables).map(([k, t]) => html`<option value="${k}"${k === set.anexo ? html` selected` : ''}>${t.label}</option>`)}</select></label>
      <label>Mês de abertura (se tem menos de 1 ano)<input type="month" name="opened_month" value="${set.opened_month || ''}" max="${month}"></label></div>
      <p class="hint">Padaria que vende o que produz pode ter parte da receita no Anexo II. Na dúvida, o contador sabe dizer o anexo de cada receita.</p>
      <button class="sm" type="submit">Salvar</button></form></details>`;
}

// ---------- 6. Provisão de 13º e férias ----------

function provisionsPage({ people, deposits, saved, month, today, monthly, owed, saved_msg, error }) {
  const diff = saved - owed;
  return html`<div class="top"><div><h1>Provisão de 13º e férias</h1>
    <p class="mute">Todo mês um pedaço do 13º e das férias da equipe vai se juntando, e a conta chega de uma vez em novembro, dezembro e nas férias. Aqui o app
      mostra quanto separar por mês e quanto já devia estar guardado, pelo salário salvo em <a href="/pagamento-equipe">Pagamento da equipe</a>. Só quem aprova compras vê esta tela.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/ferias">Férias da equipe</a></div></div>
  ${flash(saved_msg)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${R(monthly)}</b><span>separar por mês</span></div><div><b>${R(owed)}</b><span>devia estar guardado em ${monthFull(month)}</span></div>
    <div><b>${R(saved)}</b><span>guardado (anotado abaixo)</span></div><div><b>${diff >= 0 ? '' : '− '}${R(Math.abs(diff))}</b><span>${diff >= 0 ? 'de folga' : 'faltando guardar'}</span></div></div>
  <div class="card"><h2>Por pessoa</h2>
    ${people.length ? html`<table class="stack"><thead><tr><th>Pessoa</th><th>Salário</th><th>13º por mês</th><th>Férias por mês</th><th>FGTS</th><th>Já juntou</th></tr></thead><tbody>
      ${people.map((p) => html`<tr><td data-l="Pessoa"><b>${p.s.person}</b><br><span class="mute small">${p.hired ? `desde ${brDay(p.hired)}` : 'sem data de contratação'}</span></td>
        <td data-l="Salário">${R(p.s.salary_cents)}</td><td data-l="13º por mês">${R(p.prov.thirteenth)}</td><td data-l="Férias por mês">${R(p.prov.vacation)}</td><td data-l="FGTS">${R(p.prov.fgts)}</td>
        <td data-l="Já juntou"><b>${R(p.owed)}</b><br><span class="mute small">${plural(p.m13, 'mês', 'meses')} de 13º · ${plural(p.mVac, 'mês', 'meses')} de férias</span></td></tr>`)}
    </tbody></table>
    <form method="post" action="/provisoes/contratacao" class="inline"><label class="grow">Pessoa<select name="person">${people.map((p) => html`<option>${p.s.person}</option>`)}</select></label>
      <label>Contratada em<input type="date" name="hired_on" max="${today}"></label><button class="sm" type="submit">Salvar data</button></form>
    <p class="hint">Férias por mês = 1/12 do salário mais o terço constitucional. O FGTS (8%) entra sobre os dois. O INSS da empresa não entra porque, no Simples
      (Anexos I e II), já vem dentro do DAS. Sem data de contratação, o app conta desde janeiro. Hora extra, comissão e adicionais também entram na conta do
      contador e não estão aqui.</p>`
    : html`<p class="mute">Ninguém com salário salvo. Salve o salário de cada pessoa em <a href="/pagamento-equipe">Pagamento da equipe</a>.</p>`}</div>
  <div class="card"><h2>Quanto já guardou</h2>
    <form method="post" action="/provisoes/guardado" class="inline"><label>Valor<input name="amount" inputmode="decimal" maxlength="14" required placeholder="800,00 ou -2.500,00"></label>
      <label>Dia<input type="date" name="deposited_on" value="${today}" max="${today}"></label><label class="grow">Onde<input name="note" maxlength="120" placeholder="Poupança da loja"></label>
      <button class="sm" type="submit">Anotar</button></form>
    <p class="hint">Anote o que separou (por exemplo, numa conta só para isso) e, com o sinal de menos, o que tirou para pagar 13º ou férias.</p>
    ${deposits.length ? html`<ul class="plain">${deposits.map((d) => html`<li>${brDay(d.deposited_on)}: <b>${d.amount_cents < 0 ? '− ' : ''}${R(Math.abs(d.amount_cents))}</b>${d.note ? ` · ${d.note}` : ''}
      ${del(`/provisoes/guardado/${d.id}/apagar`, 'Apagar este lançamento?')}</li>`)}</ul>` : ''}</div>`;
}

// ---------- 7. Banco de horas ----------

function bankLine(b) {
  return html`<b>${minutesText(b.balance)}</b>${b.expired ? html` <span class="badge new">${minutesText(b.expired)} passaram de ${BANK_DAYS} dias</span>` : ''}${b.soon ? html` <span class="badge warn">${minutesText(b.soon)} vencem até ${brDay(b.soonDay)}</span>` : ''}`;
}

function hourBankPage({ people, focus, recent, names, today, canEdit, saved, error }) {
  const list = focus ? focus.entries : recent;
  return html`<div class="top"><div><h1>Banco de horas${focus ? ` · ${focus.person}` : ''}</h1>
    <p class="mute">As horas a mais que cada pessoa fez e as folgas que tirou para compensar. O app junta o saldo e avisa quando hora a mais está perto dos ${BANK_DAYS} dias,
      que é o prazo para compensar no banco de horas por acordo individual escrito (o acordo coletivo do sindicato pode dar outro prazo).</p></div>
    <div class="acts end">${focus ? html`<a class="btn sm ghost" href="/banco-horas">Todas as pessoas</a>` : ''}<a class="btn sm ghost" href="/escala">Escala da equipe</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${canEdit ? html`<form method="post" action="/banco-horas" class="card stackform"><h2>Lançar horas</h2><div class="grid2">
      <label>Pessoa<input name="person" maxlength="80" required list="equipe-banco" value="${focus ? focus.person : ''}"></label>
      <label>O que foi<select name="kind">${opts(HOUR_KINDS, 'extra')}</select></label>
      <label>Horas<input name="hours" maxlength="8" required placeholder="2:30, 2h ou 1,5"></label>
      <label>Dia<input type="date" name="day" value="${today}" max="${today}" min="${addDays(today, -180)}"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Ficou para o inventário"></label></div>
      ${namesList('equipe-banco', names)}<button class="pri" type="submit">Lançar</button></form>` : approveOnly}
  ${!focus && people.length ? html`<div class="card"><h2>Saldo de cada pessoa</h2><ul class="plain">
    ${people.map((g) => html`<li><a href="/banco-horas?pessoa=${encodeURIComponent(g.person)}">${g.person}</a>: ${bankLine(g.bank)}</li>`)}</ul></div>` : ''}
  ${focus ? html`<div class="card"><h2>Saldo: ${bankLine(focus.bank)}</h2><p class="hint">As horas a mais são compensadas na ordem em que foram feitas: a folga usa primeiro a hora mais antiga.</p></div>` : ''}
  ${list.length ? html`<div class="card"><h2>${focus ? 'Lançamentos' : 'Últimos lançamentos'}</h2><table class="stack"><thead><tr><th>Dia</th>${focus ? '' : html`<th>Pessoa</th>`}<th>O que foi</th><th>Horas</th><th></th></tr></thead><tbody>
    ${list.map((e) => html`<tr><td data-l="Dia">${shortDay(e.day)}</td>${focus ? '' : html`<td data-l="Pessoa">${e.person}</td>`}<td data-l="O que foi">${HOUR_KINDS[e.kind]}${e.note ? html`<br><span class="mute small">${e.note}</span>` : ''}</td>
      <td data-l="Horas">${e.minutes > 0 ? '+' : ''}${minutesText(e.minutes)}</td><td>${canEdit ? del(`/banco-horas/${e.id}/apagar`, 'Apagar este lançamento?') : ''}</td></tr>`)}
  </tbody></table></div>` : html`<div class="card empty"><p class="mute">Nenhuma hora lançada ainda.</p></div>`}`;
}

// ---------- 8. Leitura do relógio de luz ----------

function energyPage({ meters, today, canEdit, canSetup, saved, error }) {
  return html`<div class="top"><div><h1>Leitura do relógio de luz</h1>
    <p class="mute">Anote o número do relógio de luz uma vez por dia ou por semana, sempre no mesmo horário. O app mostra quanto a loja gasta por dia, estima a conta do mês
      e avisa quando o gasto sobe de repente, que costuma ser geladeira com porta mal fechada, borracha gasta ou motor com defeito. Antes de a conta chegar.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/temperaturas">Temperatura das geladeiras</a><a class="btn sm ghost" href="/consumo">Contas de consumo</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${meters.map(({ m, readings, stats, last }) => html`<div class="card"><h2>${m.name}</h2>
    ${stats.high ? html`<p class="error" role="alert">O gasto subiu ${stats.upPct}% na última leitura: ${num(stats.last.perDay)} kWh por dia, quando o normal tem sido ${num(stats.usual)}. Vale olhar geladeiras, freezers e ar-condicionado.</p>` : ''}
    <div class="kpis"><div><b>${stats.perDay == null ? '—' : `${num(stats.perDay)} kWh`}</b><span>por dia (últimas leituras)</span></div>
      <div><b>${stats.monthKwh == null ? '—' : `${stats.monthKwh} kWh`}</b><span>estimado em 30 dias</span></div>
      <div><b>${stats.monthCents == null ? '—' : R(stats.monthCents)}</b><span>${m.tariff ? `conta estimada (R$ ${num(m.tariff)} por kWh)` : 'salve a tarifa para estimar a conta'}</span></div></div>
    ${canEdit ? html`<form method="post" action="/energia/${m.id}/leitura" class="inline"><label class="grow">Número do relógio<input name="reading" inputmode="decimal" maxlength="12" required placeholder="${last ? `última: ${num(last.reading)}` : '12345'}"></label>
      <label>Dia<input type="date" name="day" value="${today}" max="${today}" min="${addDays(today, -30)}"></label><button class="sm" type="submit">Anotar</button></form>` : ''}
    ${stats.intervals.length ? html`<table class="stack"><thead><tr><th>Período</th><th>Gasto</th><th>Por dia</th></tr></thead><tbody>
      ${stats.intervals.slice(0, 8).map((x) => html`<tr><td data-l="Período">${shortDay(x.from)} a ${shortDay(x.to)}</td><td data-l="Gasto">${num(x.kwh)} kWh em ${plural(x.days, 'dia', 'dias')}</td><td data-l="Por dia">${num(x.perDay)} kWh</td></tr>`)}
    </tbody></table>` : html`<p class="mute small">Com duas leituras o app já mostra o gasto por dia.</p>`}
    ${readings.length ? html`<details><summary class="small">Leituras anotadas</summary><ul class="plain small">${readings.map((r) => html`<li>${brDay(r.day)}: ${num(r.reading)} ${canEdit ? del(`/energia/leituras/${r.id}/apagar`, 'Apagar esta leitura?') : ''}</li>`)}</ul></details>` : ''}
    ${canSetup ? html`<details><summary class="small">Tarifa e relógio</summary><form method="post" action="/energia/${m.id}/tarifa" class="inline">
      <label class="grow">Tarifa com impostos (R$ por kWh)<input name="tariff" inputmode="decimal" maxlength="8" value="${m.tariff ? num(m.tariff) : ''}" placeholder="0,95"></label><button class="sm" type="submit">Salvar tarifa</button></form>
      <p class="hint">A tarifa está na conta de luz: divida o valor total pelos kWh do mês. Quando o relógio for trocado, tire este da lista e cadastre o novo.</p>
      <div class="acts">${del(`/energia/${m.id}/arquivar`, `Tirar ${m.name} da lista? As leituras continuam guardadas.`, 'Tirar da lista')}</div></details>` : ''}</div>`)}
  ${canSetup ? html`<form method="post" action="/energia/relogios" class="card stackform"><h2>${meters.length ? 'Cadastrar outro relógio' : 'Cadastrar o relógio da loja'}</h2><div class="grid2">
      <label>Nome<input name="name" maxlength="60" required placeholder="Relógio da loja"></label>
      <label>Tarifa (R$ por kWh, opcional)<input name="tariff" inputmode="decimal" maxlength="8" placeholder="0,95"></label></div>
      <button class="pri" type="submit">Cadastrar</button></form>` : meters.length ? '' : html`<div class="card empty"><p class="mute">Nenhum relógio cadastrado. Quem aprova compras cadastra.</p></div>`}`;
}

// ---------- 9. Seguros da loja ----------

const POLICY_BADGE = { vencido: html`<span class="badge new">vencido</span>`, vence: html`<span class="badge warn">vence logo</span>`, ok: html`<span class="badge ok">em dia</span>`, futuro: html`<span class="badge">começa depois</span>` };

function insurancePage({ rows, renew, renewDates, premiumsYear, openClaims, today, canEdit, saved, error }) {
  const r = renew || {};
  return html`<div class="top"><div><h1>Seguros da loja</h1>
    <p class="mute">As apólices da loja num lugar só: o que cobrem, quanto custam, quando vencem e o telefone do corretor para a hora do aperto. O app avisa 45 dias
      antes do vencimento, com tempo para pedir cotação a outras seguradoras. Os sinistros (incêndio, roubo, queima de equipamento) ficam anotados com o que foi pago.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/documentos-loja">Documentos da loja</a><a class="btn sm ghost" href="/equipamentos">Equipamentos</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  <div class="kpis"><div><b>${rows.length}</b><span>${rows.length === 1 ? 'apólice na lista' : 'apólices na lista'}</span></div><div><b>${R(premiumsYear)}</b><span>em prêmios das apólices que começaram este ano</span></div>
    <div><b>${openClaims}</b><span>${openClaims === 1 ? 'sinistro em análise' : 'sinistros em análise'}</span></div></div>
  ${rows.map(({ p, s, claims }) => html`<div class="card"><div class="acts" style="justify-content:space-between"><h2>${p.insurer} · ${POLICY_KINDS[p.kind]}</h2>${POLICY_BADGE[s.state]}</div>
    <p class="small">Vigência de ${brDay(p.starts_on)} a ${brDay(p.ends_on)}${s.state !== 'vencido' ? ` (${plural(s.left, 'dia', 'dias')} para vencer)` : ''}${p.policy_number ? ` · apólice ${p.policy_number}` : ''}</p>
    <p class="small mute">${p.coverage_cents != null ? `Cobertura de ${R(p.coverage_cents)}` : 'Cobertura não anotada'}${p.premium_cents != null ? ` · prêmio de ${R(p.premium_cents)}${p.installments > 1 ? ` em ${p.installments}x de ${R(Math.round(p.premium_cents / p.installments))}` : ''}` : ''}
      ${p.broker ? ` · corretor ${p.broker}` : ''}${p.broker_phone ? html` · <a href="tel:${p.broker_phone.replace(/[^\d+]/g, '')}">${p.broker_phone}</a>` : ''}${p.note ? ` · ${p.note}` : ''}</p>
    ${claims.length ? html`<ul class="plain small">${claims.map((c) => html`<li>${brDay(c.happened_on)}: ${c.description}${c.claimed_cents != null ? ` · pedido ${R(c.claimed_cents)}` : ''} ·
      <b>${CLAIM_STATUS[c.status]}</b>${c.paid_cents != null ? ` ${R(c.paid_cents)}` : ''}
      ${canEdit && c.status === 'aberto' ? html`<details><summary class="small">Atualizar</summary><form method="post" action="/seguros/sinistros/${c.id}/fechar" class="inline">
        <label>Situação<select name="status"><option value="pago">Pago</option><option value="negado">Negado</option></select></label>
        <label>Valor pago<input name="paid" inputmode="decimal" maxlength="12"></label><button class="sm" type="submit">Salvar</button></form></details>` : ''}</li>`)}</ul>` : ''}
    ${canEdit ? html`<div class="acts"><a class="btn sm ghost" href="/seguros?renovar=${p.id}#nova">Renovar</a>
      <details><summary class="small">Anotar sinistro</summary><form method="post" action="/seguros/${p.id}/sinistros" class="inline">
        <label class="grow">O que aconteceu<input name="description" maxlength="200" required placeholder="Queima do compressor da câmara fria"></label>
        <label>Dia<input type="date" name="happened_on" value="${today}" max="${today}"></label><label>Valor pedido<input name="claimed" inputmode="decimal" maxlength="12"></label>
        <button class="sm" type="submit">Anotar</button></form></details>
      ${del(`/seguros/${p.id}/arquivar`, `Tirar a apólice da ${p.insurer} da lista? Os dados continuam guardados.`, 'Tirar da lista')}</div>` : ''}</div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhuma apólice anotada.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/seguros" class="card stackform" id="nova"><h2>${renew ? `Renovar a apólice da ${renew.insurer}` : 'Anotar apólice'}</h2>
      ${renew ? html`<input type="hidden" name="renewed_from" value="${renew.id}"><p class="hint">Confira os valores da renovação. Ao salvar, a apólice antiga sai da lista.</p>` : ''}<div class="grid2">
      <label>Seguradora<input name="insurer" maxlength="80" required value="${r.insurer || ''}" placeholder="Porto, Tokio, Bradesco…"></label>
      <label>Tipo<select name="kind">${opts(POLICY_KINDS, r.kind || 'empresarial')}</select></label>
      <label>Número da apólice<input name="policy_number" maxlength="40"></label>
      <label>Começa em<input type="date" name="starts_on" required value="${renewDates ? renewDates.starts : today}"></label>
      <label>Termina em<input type="date" name="ends_on" required value="${renewDates ? renewDates.ends : ''}"></label>
      <label>Cobertura total (R$)<input name="coverage" inputmode="decimal" maxlength="15" value="${moneyInput(r.coverage_cents)}"></label>
      <label>Prêmio (R$, o total do ano)<input name="premium" inputmode="decimal" maxlength="12" value="${moneyInput(r.premium_cents)}"></label>
      <label>Parcelas<input name="installments" inputmode="numeric" maxlength="2" value="${r.installments || 1}"></label>
      <label>Corretor<input name="broker" maxlength="80" value="${r.broker || ''}"></label>
      <label>Telefone do corretor<input name="broker_phone" inputmode="tel" maxlength="30" value="${r.broker_phone || ''}"></label>
      <label class="grow">Observação<input name="note" maxlength="200" value="${r.note || ''}" placeholder="Cobre queima de equipamento por raio"></label></div>
      <button class="pri" type="submit">Salvar</button></form>` : approveOnly}`;
}

// ---------- 10. Chaves da loja ----------

function keysPage({ rows, byPerson, names, today, canEdit, saved, error }) {
  return html`<div class="top"><div><h1>Chaves da loja</h1>
    <p class="mute">Quem está com cada chave, controle de portão ou cartão de acesso da loja. Quando alguém sai da equipe, o app mostra o que pedir de volta.
      Não anote aqui a senha do alarme nem do cofre: só quem tem.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/equipe">Equipe</a><a class="btn sm ghost" href="/checklist">Checklist de abertura</a></div></div>
  ${flash(saved)}${error ? errorBox(error) : ''}
  ${byPerson.length ? html`<div class="card"><h2>Com quem estão</h2><ul class="plain">${byPerson.map((g) => html`<li><b>${g.person}</b>: ${g.keys.map((k, i) => html`${i ? ', ' : ''}${k.label} (desde ${shortDay(k.since)})`)}</li>`)}</ul></div>` : ''}
  ${rows.map(({ k, st, history }) => html`<div class="card"><div class="acts" style="justify-content:space-between"><h2>${k.label}</h2>
      <span class="${st.missing ? 'badge new' : 'badge'}">${plural(k.copies, 'cópia', 'cópias')} · ${st.missing ? `${st.out} entregues, mais que as cópias` : `${st.inShop} na loja`}</span></div>
    ${k.note ? html`<p class="small mute">${k.note}</p>` : ''}
    ${st.holders.length ? html`<ul class="plain">${st.holders.map((h) => html`<li>Com <b>${h.person}</b> desde ${brDay(h.given_on)}${h.note ? ` · ${h.note}` : ''}
      ${canEdit ? html`<form method="post" action="/chaves/entregas/${h.id}/devolver" class="inline tight"><button class="sm ghost" type="submit">Devolveu</button></form>` : ''}</li>`)}</ul>` : html`<p class="mute small">Todas as cópias na loja.</p>`}
    ${history.length ? html`<p class="small mute">Antes: ${history.map((h, i) => html`${i ? ' · ' : ''}${h.person} (${shortDay(h.given_on)} a ${shortDay(h.returned_on)})`)}</p>` : ''}
    ${canEdit ? html`<details><summary class="small">Entregar uma cópia</summary><form method="post" action="/chaves/${k.id}/entregar" class="inline">
        <label class="grow">Com quem<input name="person" maxlength="80" required list="equipe-chaves"></label><label>Dia<input type="date" name="given_on" value="${today}" max="${today}"></label>
        <label>Observação<input name="note" maxlength="120" placeholder="Abre a loja aos sábados"></label><button class="sm" type="submit">Anotar</button></form></details>
      <details><summary class="small">Cópias e lista</summary><form method="post" action="/chaves/${k.id}/copias" class="inline"><label>Cópias<input name="copies" inputmode="numeric" maxlength="2" value="${k.copies}"></label>
        <button class="sm" type="submit">Salvar</button></form><div class="acts">${del(`/chaves/${k.id}/arquivar`, `Tirar ${k.label} da lista?`, 'Tirar da lista')}</div></details>` : ''}</div>`)}
  ${!rows.length ? html`<div class="card empty"><p class="mute">Nenhuma chave cadastrada.</p></div>` : ''}
  ${canEdit ? html`<form method="post" action="/chaves" class="card stackform"><h2>Cadastrar chave</h2><div class="grid2">
      <label>Nome<input name="label" maxlength="60" required placeholder="Porta da frente"></label><label>Cópias<input name="copies" inputmode="numeric" maxlength="2" value="1"></label>
      <label class="grow">Observação<input name="note" maxlength="120" placeholder="Cadeado do depósito, chave amarela"></label></div>
      <button class="pri" type="submit">Cadastrar</button></form>${namesList('equipe-chaves', names)}` : approveOnly}`;
}

module.exports = {
  donationsPage, donationTerm, fundsPage, yieldPage, transfersPage, transferPage, simplesPage, provisionsPage, hourBankPage, energyPage, insurancePage, keysPage,
};
