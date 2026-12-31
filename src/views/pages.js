'use strict';

const { html } = require('./html');
const { formatBRL: R, formatQty, formatQtyNumber, centsToInput, lineTotal, UNITS } = require('../core/money');
const { waLink, inviteText, reminderText, orderText, discountText, shortageText } = require('../core/whatsapp');
const { spDeadlineText } = require('../core/dates');
const { groupByCategory } = require('../core/categories');
const { itemNotesBox, saveTemplateForm } = require('./compras');
const { describeRule, WEEKDAYS } = require('../core/recurrence');
const { ROLE_LABEL, ROLE_HELP, INVITE_ROLES } = require('../core/roles');
const { ORDER_STATUS } = require('../orders');
const { freightFor } = require('../core/split');
const { phoneLooksWrong } = require('../core/whatsapp');
const { href } = require('../core/paging');
const { plural, fmtDate, fmtDateTime, options, errorBox, pagerNav, searchBar } = require('./helpers');
const { activityList } = require('./advanced');
const { storeDeliveryBox, supplierOffersFields } = require('./loja');

const { wholeSupplierBox, summaryBox } = require('./praticidade');

const PRAZOS = ['Mesmo dia', '1 dia', '2 dias', '3 dias', '5 dias', '7 dias'];
const CONDICOES = ['À vista no Pix', 'Boleto 7 dias', 'Boleto 14 dias', 'Boleto 28 dias', 'Boleto 28/56 dias', 'Cartão'];

const signed = (n) => `${n > 0 ? '+' : ''}${n}%`;
const histLink = (key) => `/historico/produto?k=${encodeURIComponent(key)}`;
const brDay = (day) => (day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '');

// ---------- Entrar e cadastro ----------

function authPitch(signup) {
  return html`<div class="pitch">
    <p class="eyebrow">Cotação de compras</p>
    <h2>${signup ? 'Compre melhor sem planilha e sem ligar para cada fornecedor.' : 'Seus fornecedores respondem, você compara e compra pelo menor preço.'}</h2>
    <p class="mute">Para pequenos comércios que compram de vários fornecedores.</p>
    <ul>
      <li><span>Monte a lista uma vez e mande o link pelo WhatsApp. O fornecedor responde sem criar conta.</span></li>
      <li><span>Os preços aparecem lado a lado, com o menor de cada item marcado.</span></li>
      <li><span>Os pedidos saem prontos para cada fornecedor, e o histórico mostra quando um preço sobe.</span></li>
    </ul>
  </div>`;
}

/**
 * emailCode: tela de entrar pedindo só o e-mail, para receber o código (com o envio de e-mail ligado).
 * mailOn: o envio de e-mail está ligado (mostra o link para trocar entre código e senha).
 */
function authPage({ mode, error, legal = false, values = {}, allowSignup, emailCode = false, mailOn = false }) {
  const signup = mode === 'cadastro';
  const signupLink = signup
    ? html`<p class="hint">Já tem conta? <a href="/entrar">Entrar</a></p>`
    : allowSignup ? html`<p class="hint">Ainda não tem conta? <a href="/cadastro">Criar conta</a></p>` : '';
  if (!signup && emailCode) {
    return html`<div class="authwrap">${authPitch(false)}<div class="auth card">
      <h1>Entrar</h1>
      <p class="mute">Digite seu e-mail. Mandamos um código de 6 números para você entrar.</p>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
      <form method="post" action="/entrar/email" class="stackform">
        <label>E-mail<input name="email" type="email" required maxlength="120" value="${values.email || ''}" autocomplete="email" autofocus></label>
        <button class="pri" type="submit">Receber código por e-mail</button>
      </form>
      <p class="hint"><a href="/entrar?senha=1">Entrar com senha</a></p>
      ${signupLink}
    </div></div>`;
  }
  return html`<div class="authwrap">${authPitch(signup)}<div class="auth card">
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
      ${signup && legal ? html`<p class="hint">Ao criar a conta, você aceita os <a href="/termos" target="_blank" rel="noopener">termos de uso</a> e a <a href="/privacidade" target="_blank" rel="noopener">política de privacidade</a>.</p>` : ''}
      <button class="pri" type="submit">${signup ? 'Criar conta' : 'Entrar'}</button>
    </form>
    ${signup ? '' : html`<p class="hint"><a href="/esqueci-senha">Esqueci minha senha</a>${mailOn ? html` · <a href="/entrar">Entrar com código por e-mail</a>` : ''}</p>`}
    ${signupLink}
  </div></div>`;
}

// ---------- Lista de cotações ----------

function planBanner(account) {
  if (!account || !account.plansEnabled) return '';
  if (account.renew) {
    return html`<p class="flash" role="status">Seu plano ${account.limits.label} vence em ${plural(Math.max(account.daysLeft, 0), 'dia', 'dias')}.
      <a href="/planos">Renovar com Pix</a></p>`;
  }
  const l = account.limits;
  if (l.quotesPerMonth == null) return '';
  const left = Math.max(l.quotesPerMonth - account.used, 0);
  const pro = account.proLabel || 'Pro';
  const upsell = account.planId !== 'pro';
  return html`<p class="${left ? 'hint' : 'error'}">${left
    ? `Plano ${l.label}: ${account.used} de ${l.quotesPerMonth} cotações usadas este mês.`
    : `Você usou as ${l.quotesPerMonth} cotações do plano ${l.label} deste mês.`}
    <a href="/planos">${upsell ? (left ? `Ver o plano ${pro}` : `Assinar o ${pro} para continuar`) : 'Ver planos'}</a></p>`;
}

function quotesList({
  quotes, account, user = null, storeBlocked = false, restock = 0, approvals = 0, deliveries = 0, shortlist = 0, issues = 0,
  pager = null, q = '', situacao = '', archived = false, archivedCount = 0, oldClosed = 0, expiring = 0, ordersToday = 0,
}) {
  const canEdit = !user || !user.perms || user.perms.edit;
  const multi = user && user.allStores && user.allStores.length > 1;
  const rows = quotes.map((q) => html`<li class="qrow">
    <a href="/cotacoes/${q.id}"><b>${q.title}</b></a>
    <span class="mute">${plural(q.item_count, 'item', 'itens')} · ${q.responded} de ${q.invited} fornecedores responderam${q.declined ? ` · ${q.declined} não ${q.declined === 1 ? 'vai' : 'vão'} cotar` : ''}${q.recurrence_id ? ' · recorrente' : ''}${q.open_orders ? ` · ${plural(q.open_orders, 'pedido a conferir', 'pedidos a conferir')}` : ''}</span>
    ${q.unseen ? html`<span class="badge new">${plural(q.unseen, 'resposta nova', 'respostas novas')}</span>` : ''}
    ${q.alerts ? html`<a class="badge warn" href="/cotacoes/${q.id}/comparacao">${q.alerts === 1 ? '1 preço subiu' : `${q.alerts} preços subiram`}</a>` : ''}
    ${q.invited ? html`<span class="meter" aria-hidden="true"><i data-w="${Math.round(q.responded / q.invited * 100)}"></i></span>` : ''}
    <span class="badge${q.status === 'aberta' ? ' ok' : ''}">${q.archived_at ? 'Arquivada' : q.status === 'aberta' ? 'Aberta' : 'Encerrada'}</span>
    ${archived && canEdit ? html`<form method="post" action="/cotacoes/${q.id}/arquivar" class="inline"><input type="hidden" name="voltar" value="lista">
      <button class="sm ghost" type="submit">Desarquivar</button></form>` : ''}
  </li>`);
  return html`<div class="top"><div><h1>Cotações${multi && user.store ? html` <span class="mute">· ${user.store.name}</span>` : ''}</h1><p class="mute">Cada cotação é uma lista de compras que você manda para os fornecedores.</p></div>
    <div class="acts end">
      ${approvals ? html`<a class="btn sm" href="/aprovacoes">${plural(approvals, 'compra para aprovar', 'compras para aprovar')}</a>` : ''}
      <a class="btn sm ghost" href="/entregas">Entregas${deliveries ? html` <em class="dot" aria-label="${deliveries === 1 ? '1 entrega atrasada ou para hoje' : `${deliveries} entregas atrasadas ou para hoje`}">${deliveries}</em>` : ''}</a>
      <a class="btn sm ghost" href="/faltas">Faltas${shortlist ? html` <em class="dot" aria-label="${plural(shortlist, 'falta anotada', 'faltas anotadas')}">${shortlist}</em>` : ''}</a>
      <a class="btn sm ghost" href="/reposicao">Reposição${restock ? html` <em class="dot">${restock}</em>` : ''}</a>
      ${issues ? html`<a class="btn sm ghost" href="/ocorrencias">Problemas na entrega <em class="dot" aria-label="${plural(issues, 'problema aberto', 'problemas abertos')}">${issues}</em></a>` : ''}
      ${expiring ? html`<a class="btn sm ghost" href="/validades">Validades <em class="dot" aria-label="${plural(expiring, 'lote vencido ou vencendo em 7 dias', 'lotes vencidos ou vencendo em 7 dias')}">${expiring}</em></a>` : ''}
      ${ordersToday ? html`<a class="btn sm ghost" href="/agenda-pedidos">Pedidos de hoje <em class="dot" aria-label="${plural(ordersToday, 'fornecedor para pedir hoje', 'fornecedores para pedir hoje')}">${ordersToday}</em></a>` : ''}
      <a class="btn sm ghost" href="/modelos">Modelos</a>
      <a class="btn sm ghost" href="/lembretes">Lembretes</a><a class="btn sm ghost" href="/recorrencias">Recorrentes</a>
      <a class="btn sm ghost" href="/pedido-direto">Pedido direto</a>
      <a class="btn sm ghost" href="/encomendas">Encomendas</a>
      <a class="btn sm ghost" href="/sem-cotar">Sem cotar</a><a class="btn sm ghost" href="/tarefas">Tarefas</a>
      <a class="btn sm ghost" href="/datas-comerciais">Datas comerciais</a></div></div>
  <div class="grid2">
    <div class="card">
      ${archived ? html`<p class="mute">Cotações arquivadas: saem da lista principal, mas continuam no histórico, nos relatórios e na busca. <a href="/cotacoes">Voltar para a lista</a></p>` : ''}
      ${!archived && oldClosed && canEdit ? html`<form method="post" action="/cotacoes/arquivar-antigas" class="inline">
        <span class="mute small">${plural(oldClosed, 'cotação encerrada', 'cotações encerradas')} há mais de 60 dias.</span>
        <button class="sm ghost" type="submit">Arquivar ${oldClosed === 1 ? 'essa' : 'essas'}</button></form>` : ''}
      ${quotes.length > 9 || q || situacao || (pager && pager.page > 1) ? searchBar({
        action: '/cotacoes', q, label: 'Buscar pelo nome', keep: { arquivadas: archived ? '1' : '' }, active: !!(q || situacao),
        extra: archived ? '' : html`<label>Situação<select name="situacao">${[['', 'Todas'], ['abertas', 'Abertas'], ['encerradas', 'Encerradas']]
          .map(([k, t]) => html`<option value="${k}"${k === situacao ? html` selected` : ''}>${t}</option>`)}</select></label>`,
      }) : ''}
      ${quotes.length ? html`<ul class="qlist">${rows}</ul>${pagerNav(pager, (n) => href('/cotacoes', { arquivadas: archived ? 1 : '', q, situacao, pagina: n }), ['Mais recentes', 'Mais antigas'])}`
        : q || situacao ? html`<div class="empty"><h2>Nenhuma cotação encontrada</h2><p class="mute">Tente outra palavra ou outra situação.</p></div>`
        : archived ? html`<div class="empty"><h2>Nenhuma cotação arquivada</h2><a class="btn" href="/cotacoes">Voltar para a lista</a></div>`
        : html`<div class="empty"><h2>Nenhuma cotação ainda</h2><p class="mute">Dê um nome à primeira cotação e siga estes passos.</p>
          <ol class="steps">
            <li><b>Monte a lista</b><span>Digite os produtos, cole uma lista do WhatsApp ou use os produtos que você já cotou.</span></li>
            <li><b>Chame os fornecedores</b><span>Cada um recebe um link pelo WhatsApp e responde os preços sem criar conta.</span></li>
            <li><b>Compare e gere os pedidos</b><span>O menor preço de cada item vem marcado, e os pedidos saem prontos para enviar.</span></li>
          </ol></div>`}
      ${!archived && archivedCount ? html`<p class="small"><a href="/cotacoes?arquivadas=1">Ver ${plural(archivedCount, 'cotação arquivada', 'cotações arquivadas')}</a></p>` : ''}
    </div>
    <aside class="card">
      <h2>Nova cotação</h2>
      ${!canEdit ? html`<p class="mute">Seu acesso é só de leitura: você vê as cotações, mas não cria nem muda.</p>`
        : storeBlocked ? html`<p class="error">Esta loja passou do limite de lojas do plano ${account.limits.label}. As cotações dela ficam para consulta.
          <a href="/planos">Ver planos</a></p>` : planBanner(account)}
      ${canEdit && !storeBlocked && (!account || account.canCreate) ? html`<form method="post" action="/cotacoes" class="stackform">
        <label>Nome da cotação<input name="title" required maxlength="100" placeholder="Ex.: Reposição da semana"></label>
        <button class="pri" type="submit">Criar cotação</button>
      </form>` : ''}
    </aside>
  </div>`;
}

// ---------- Cabeçalho de uma cotação ----------

function deadlineLine(quote, now) {
  if (!quote.deadline_at || quote.status !== 'aberta') return '';
  const passed = new Date(`${quote.deadline_at.replace(' ', 'T')}Z`) <= (now || new Date());
  return passed ? html` · <b>Prazo encerrado</b> (${spDeadlineText(quote.deadline_at)})` : html` · Prazo: ${spDeadlineText(quote.deadline_at)}`;
}

function quoteHeader({ quote, items, invites, offers }, cmp, tab, { now, store = null } = {}) {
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
      <p class="mute">${store ? `${store} · ` : ''}${plural(items.length, 'item', 'itens')} · ${offers.length} de ${invites.length} fornecedores responderam
        ${quote.status === 'encerrada' ? html` · <b>Encerrada</b>` : ''}${deadlineLine(quote, now)}${quote.need_by ? html` · Receber até ${quote.need_by.slice(8, 10)}/${quote.need_by.slice(5, 7)}` : ''}${quote.approval_requested_at ? html` · <b>Aprovação pedida</b>` : ''}</p>
    </div>
    <div class="read">${read}</div>
  </div>
  <nav class="tabs" aria-label="Etapas da cotação">
    ${tabs.map(([k, label, path]) => html`<a href="/cotacoes/${quote.id}${path}"${k === tab ? html` aria-current="page"` : ''}>${label}</a>`)}
  </nav>`;
}

// ---------- Lista de compras e fornecedores ----------

function productPicker(quote, products) {
  if (!products.length) return '';
  return html`<details class="pick" id="produtos"><summary>Adicionar da sua lista de produtos (${products.length})</summary>
    <form method="post" action="/cotacoes/${quote.id}/itens/da-lista">
      <div class="plist">${products.map((p) => html`<label class="prow">
        <input type="checkbox" name="pick" value="${p.id}"><span class="nm">${p.name}</span>
        <input name="qty[p${p.id}]" inputmode="decimal" value="${formatQtyNumber(p.qty)}" aria-label="Quantidade de ${p.name}"><span class="mute small">${p.unit}</span>
      </label>`)}</div>
      <div class="acts"><button class="pri" type="submit">Adicionar marcados</button><a class="btn sm ghost" href="/produtos">Ver a lista de produtos</a></div>
    </form></details>`;
}

function pasteForm(quote) {
  return html`<details class="pick" id="colar"><summary>Colar uma lista</summary>
    <form method="post" action="/cotacoes/${quote.id}/itens/colar" class="stackform">
      <label>Um produto por linha. Pode copiar do bloco de notas, do WhatsApp ou de uma planilha (produto, quantidade e unidade).
        <textarea name="lista" rows="6" maxlength="50000" required placeholder="${'20 pacotes de Café 500 g\n10 fd Arroz 5 kg\nÓleo de soja; 12; caixa\nSabão em pó'}"></textarea></label>
      <p class="hint">Sem quantidade, entra 1. Sem unidade conhecida, entra "unidade". Depois dá para corrigir na lista.</p>
      <div class="acts"><button class="pri" type="submit">Adicionar à lista</button></div>
    </form></details>`;
}

function deadlineBox(quote, deadline) {
  if (quote.status !== 'aberta') return '';
  return html`<div class="status-box" id="prazo">
    <p class="mute">${deadline.text
      ? (deadline.passed ? html`O prazo terminou ${deadline.text}. Os links não aceitam mais respostas. Mude o prazo para reabrir.`
        : html`Os fornecedores podem responder até <b>${deadline.text}</b>. Depois disso, o link fecha sozinho.`)
      : 'Sem prazo: os fornecedores respondem enquanto a cotação estiver aberta. Com prazo, o link fecha sozinho na hora marcada.'}</p>
    <form method="post" action="/cotacoes/${quote.id}/prazo" class="inline">
      <label class="grow">Prazo para responder<input type="datetime-local" name="deadline" value="${deadline.input}" required></label>
      <button class="ghost" type="submit">${deadline.text ? 'Mudar prazo' : 'Marcar prazo'}</button>
    </form>
    ${(deadline.quick || []).length ? html`<form method="post" action="/cotacoes/${quote.id}/prazo" class="acts" aria-label="Prazos prontos">
      ${deadline.quick.map((d) => html`<button class="sm ghost" type="submit" name="atalho" value="${d.id}">${d.label}</button>`)}</form>` : ''}
    ${deadline.text ? html`<form method="post" action="/cotacoes/${quote.id}/prazo"><input type="hidden" name="acao" value="tirar"><button class="sm ghost" type="submit">Tirar prazo</button></form>` : ''}
  </div>`;
}

function recurrenceBox(quote, recurrence, hasItems) {
  if (!hasItems && !recurrence) return '';
  const freq = recurrence ? recurrence.frequency : 'semanal';
  const wd = recurrence && recurrence.frequency === 'semanal' ? recurrence.day : 1;
  const md = recurrence && recurrence.frequency === 'mensal' ? recurrence.day : 1;
  return html`<details class="pick" id="repetir"${recurrence ? html` open` : ''}>
    <summary>${recurrence ? `Repete ${describeRule(recurrence)}` : 'Repetir automaticamente'}</summary>
    <p class="mute">No dia marcado, uma cotação nova com esta lista aparece pronta nas suas cotações, com os links dos fornecedores.
      Nada é mandado sozinho: você confere e envia os convites pelo WhatsApp.</p>
    ${recurrence && recurrence.next_run_at ? html`<p class="hint">Próxima cotação: <b>${fmtDateTime(recurrence.next_run_at)}</b>.</p>` : ''}
    <form method="post" action="/cotacoes/${quote.id}/recorrencia" class="stackform">
      <div class="two tight">
        <label>Frequência<select name="frequencia">
          <option value="semanal"${freq === 'semanal' ? html` selected` : ''}>Toda semana</option>
          <option value="mensal"${freq === 'mensal' ? html` selected` : ''}>Todo mês</option></select></label>
        <label>Dia da semana (se semanal)<select name="dia_semana">${WEEKDAYS.map((d, i) => html`<option value="${i}"${i === wd ? html` selected` : ''}>${d}</option>`)}</select></label>
        <label>Dia do mês (se mensal)<select name="dia_mes">${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => html`<option value="${d}"${d === md ? html` selected` : ''}>${d}</option>`)}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="fornecedores"${!recurrence || recurrence.with_suppliers ? html` checked` : ''}> Chamar os mesmos fornecedores</label>
      <div class="acts"><button class="ghost" type="submit">${recurrence ? 'Salvar repetição' : 'Ligar repetição'}</button></div>
    </form>
    ${recurrence ? html`<form method="post" action="/cotacoes/${quote.id}/recorrencia"><input type="hidden" name="acao" value="desligar">
      <button class="sm ghost" type="submit">Desligar repetição</button></form>` : ''}
    <p class="hint"><a href="/recorrencias">Ver todas as cotações recorrentes</a></p>
  </details>`;
}

// Adicionar pelo código de barras: leitor USB/Bluetooth no campo, ou a câmera do celular.
function barcodeBox(quote, scanCode) {
  return html`<details class="pick" id="codigo"${scanCode ? html` open` : ''}><summary>Adicionar pelo código de barras</summary>
    <form method="post" action="/cotacoes/${quote.id}/itens/codigo" class="stackform" data-scanform>
      ${scanCode ? html`<p class="flash" role="status">O código ${scanCode} ainda não está na sua lista de produtos. Diga qual é o produto e ele fica guardado com o código.</p>` : ''}
      <div class="two">
        <label>Código de barras<input name="code" inputmode="numeric" pattern="[0-9]{8,14}" maxlength="14" value="${scanCode || ''}" required autocomplete="off"></label>
        <label>Quantidade<input name="qty" inputmode="decimal" placeholder="a de costume"></label>
      </div>
      ${scanCode ? html`<div class="two">
        <label>Produto<input name="name" required maxlength="120" placeholder="Ex.: Café 500 g"></label>
        <label>Unidade<select name="unit">${options(UNITS, 'unidade')}</select></label>
      </div>
      <label>Categoria (opcional)<input name="category" list="cats" maxlength="40"></label>` : ''}
      <div class="acts"><button class="pri" type="submit">Adicionar</button>
        <button class="ghost" type="button" data-scan hidden>Ler com a câmera</button></div>
      <div class="scanner" data-scanner hidden><video playsinline muted aria-label="Câmera lendo o código de barras"></video>
        <button class="sm ghost" type="button" data-scan-stop>Fechar a câmera</button></div>
      <p class="hint" data-scan-msg aria-live="polite"></p>
      <p class="hint">Com um leitor de código de barras, é só ler com o cursor no campo. No celular, toque em “Ler com a câmera” (o navegador pede permissão).</p>
    </form></details>`;
}

function quoteEdit(data, {
  baseUrl, book, shop, products = [], categories = [], perms = null, recurrence = null, activity = null,
  deadline = { input: '', text: '', passed: false }, scanCode = null, suggestions = [], ratings = new Map(), comments = null, me = null,
  extraBox = '', statusExtra = '', afterDeadline = '', inviteExtra = null, beforeItems = '',
}) {
  const { quote, items, invites } = data;
  const open = quote.status === 'aberta';
  const canAnswer = open && !deadline.passed;
  const canApprove = !perms || perms.approve;
  const itemRow = (it) => html`<div class="row withcat">
    <input class="nm" name="items[i${it.id}][name]" aria-label="Produto" value="${it.name}" required maxlength="120">
    <input class="cat" name="items[i${it.id}][category]" aria-label="Categoria de ${it.name}" value="${it.category || ''}" list="cats" maxlength="40" placeholder="Categoria">
    <input name="items[i${it.id}][qty]" inputmode="decimal" aria-label="Quantidade de ${it.name}" value="${formatQtyNumber(it.qty)}" required>
    <select name="items[i${it.id}][unit]" aria-label="Unidade de ${it.name}">${options(UNITS, it.unit)}</select>
    <button class="x" type="submit" formaction="/cotacoes/${quote.id}/itens/${it.id}/remover" formnovalidate aria-label="Remover ${it.name}">×</button>
  </div>`;
  const groups = groupByCategory(items);
  const rows = groups.map((g) => html`${g.label ? html`<p class="grp">${g.label}</p>` : ''}${g.rows.map(itemRow)}`);

  const invited = new Set(invites.map((i) => i.supplier_id));
  const available = book.filter((s) => !invited.has(s.id));
  const sups = invites.map((inv) => {
    const link = `${baseUrl}/c/${inv.token}`;
    const dl = deadline.passed ? '' : deadline.text;
    const text = inviteText({ shop, title: quote.title, supplierName: inv.name, link, deadline: dl, needBy: quote.need_by });
    const remind = !inv.responded_at && !inv.declined_at && canAnswer ? reminderText({ shop, title: quote.title, supplierName: inv.name, link, deadline: dl, needBy: quote.need_by }) : null;
    return html`<div class="sup">
      <div class="t"><div><b>${inv.name}</b><div class="mute small">${inv.phone || 'sem WhatsApp'}</div>${phoneLooksWrong(inv.phone) ? html`<div class="small up">Confira o número: parece faltar o DDD ou algum dígito.</div>` : ''}</div>
        <span class="badge${inv.responded_at ? ' ok' : ''}">${inv.responded_at ? (inv.entered_by ? 'Anotada' : 'Respondeu') : inv.declined_at ? 'Não vai cotar' : inv.opened_at ? 'Abriu o link' : 'Aguardando'}</span></div>
      ${inv.responded_at ? '' : inv.declined_at ? html`<p class="hint">Avisou em ${fmtDateTime(inv.declined_at)}${inv.decline_reason ? `: “${inv.decline_reason}”` : ''}.</p>`
        : inv.opened_at ? html`<p class="hint">Abriu o link em ${fmtDateTime(inv.opened_at)} e ainda não respondeu.</p>` : ''}
      ${remind && inv.reminded_at ? html`<p class="hint">Lembrado em ${fmtDateTime(inv.reminded_at)}.</p>` : ''}
      ${inv.responded_at && inv.entered_by ? html`<p class="hint">Resposta anotada por ${inv.entered_by}.</p>` : ''}
      <div class="link"><a href="${link}" target="_blank" rel="noopener">${link}</a></div>
      <div class="acts">
        <button class="sm ghost" type="button" data-copy="${text}">Copiar convite</button>
        <button class="sm ghost" type="button" data-share="${text}" hidden>Compartilhar</button>
        <a class="btn sm" href="${waLink(inv.phone, text)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
        ${remind ? html`<a class="btn sm ghost" href="/lembretes/${inv.id}/whatsapp" target="_blank" rel="noopener" data-remind>Lembrar pelo WhatsApp</a>
          <button class="sm ghost" type="button" data-copy="${remind}">Copiar lembrete</button>` : ''}
        ${inviteExtra ? inviteExtra(inv) : ''}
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
    ${beforeItems}
    ${items.length ? html`<form method="post" action="/cotacoes/${quote.id}/itens" data-guard>
      <div class="rhd withcat"><span>Produto</span><span>Categoria</span><span>Quantidade</span><span>Unidade</span><span></span></div>
      ${rows}
      <div class="acts end"><button class="ghost" type="submit">Salvar alterações</button></div>
    </form>` : html`<p class="mute">A lista está vazia. Adicione o primeiro item abaixo.</p>`}
    <form method="post" action="/cotacoes/${quote.id}/itens/novo" class="row add withcat">
      <input class="nm" name="name" placeholder="Novo produto, ex.: Sabão em pó 1 kg" aria-label="Novo produto" required maxlength="120"${products.length ? html` list="produtos-salvos"` : ''}>
      <input class="cat" name="category" placeholder="Categoria (opcional)" aria-label="Categoria do novo produto" list="cats" maxlength="40">
      <input name="qty" inputmode="decimal" placeholder="Qtd" aria-label="Quantidade do novo produto" required>
      <select name="unit" aria-label="Unidade do novo produto">${options(UNITS, 'unidade')}</select>
      <button class="pri" type="submit">Adicionar</button>
    </form>
    ${products.length ? html`<datalist id="produtos-salvos">${products.map((p) => html`<option value="${p.name}">`)}</datalist>` : ''}
    <datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist>
    <p class="hint">A categoria agrupa a lista e a comparação. Produto que já tem categoria na sua lista de produtos entra com ela.</p>
    ${productPicker(quote, products)}
    ${barcodeBox(quote, scanCode)}
    ${pasteForm(quote)}
    ${itemNotesBox(quote, items, { canEdit: !perms || perms.edit })}
    ${deadlineBox(quote, deadline)}
    ${afterDeadline}
    <div class="status-box">
      ${open
        ? html`<p class="mute">Enquanto a cotação estiver aberta, os fornecedores podem responder e mudar os preços.
            Ao encerrar, os preços escolhidos entram no histórico como o que você pagou.</p>
          ${canApprove ? html`<form method="post" action="/cotacoes/${quote.id}/status"><input type="hidden" name="status" value="encerrada"><button class="ghost" type="submit">Encerrar cotação</button></form>`
            : html`<p class="hint">Quem aprova compras encerra a cotação.</p>`}`
        : html`<p class="mute">Cotação encerrada: os links dos fornecedores não aceitam mais respostas, e os preços escolhidos estão no <a href="/historico">histórico</a>.
            Reabrir tira esta cotação do histórico até encerrar de novo.</p>
          ${canApprove ? html`<form method="post" action="/cotacoes/${quote.id}/status"><input type="hidden" name="status" value="aberta"><button class="ghost" type="submit">Reabrir cotação</button></form>` : ''}`}
      ${items.length ? html`<form method="post" action="/cotacoes/${quote.id}/repetir" class="acts">
        <label class="check"><input type="checkbox" name="fornecedores" checked> Chamar os mesmos fornecedores</label>
        <button class="ghost" type="submit">Repetir cotação</button></form>` : ''}
      ${!perms || perms.edit ? saveTemplateForm(quote, items) : ''}
      ${statusExtra}
      ${canApprove ? html`<form method="post" action="/cotacoes/${quote.id}/excluir" data-confirm="Excluir a cotação “${quote.title}” e todas as respostas?">
        <button class="ghost danger" type="submit">Excluir cotação</button></form>` : ''}
    </div>
    ${recurrenceBox(quote, recurrence, items.length > 0)}
    ${activity ? html`<details class="pick"><summary>Atividade desta cotação (${activity.length})</summary>${activityList(activity, { showQuote: false })}</details>` : ''}
  </div>
  <aside class="card">
    <h2>Fornecedores</h2>
    <p class="mute">Cada fornecedor recebe um link pelo WhatsApp e responde sem criar conta.</p>
    ${open && deadline.passed ? html`<p class="error">O prazo terminou: os links não aceitam mais respostas.</p>` : ''}
    ${sups.length ? sups : html`<p class="mute">Nenhum fornecedor nesta cotação ainda.</p>`}
    ${available.length ? html`<form method="post" action="/cotacoes/${quote.id}/convites" class="addsup">
      <label class="full">Chamar fornecedor já cadastrado<select name="supplier_id">${available.map((s) => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
      <button class="ghost full" type="submit">Chamar para esta cotação</button>
    </form>` : ''}
    ${extraBox}
    ${suggestionsBox(quote, suggestions, ratings, items.length)}
    <form method="post" action="/cotacoes/${quote.id}/convites" class="addsup">
      <input name="name" placeholder="Nome do novo fornecedor" aria-label="Nome do fornecedor" required maxlength="80">
      <input name="phone" inputmode="tel" placeholder="WhatsApp, ex.: (11) 98765-4321" aria-label="WhatsApp do fornecedor" maxlength="30">
      <button class="ghost full" type="submit">Adicionar fornecedor</button>
    </form>
  </aside></div>
  ${comments ? commentsCard(quote, comments, { me, canWrite: !perms || perms.edit }) : ''}`;
}

// Quem já cotou ou vendeu os produtos desta lista e ainda não foi chamado.
function suggestionsBox(quote, suggestions, ratings, total) {
  if (!suggestions.length) return '';
  return html`<div class="suggest"><h3 class="h3">Quem já vendeu estes produtos</h3>
    <p class="hint">Pelo histórico de preços: quantos produtos desta lista cada fornecedor já cotou para você.</p>
    ${suggestions.map((s) => {
      const rt = ratingText(ratings.get(s.supplier_id));
      return html`<form method="post" action="/cotacoes/${quote.id}/convites" class="sugrow">
        <input type="hidden" name="supplier_id" value="${s.supplier_id}">
        <span><b>${s.name}</b><span class="mute small">cotou ${s.quoted} de ${plural(total, 'produto', 'produtos')}${s.bought ? `, você comprou ${s.bought}` : ''}${rt ? ` · ${rt}` : ''}</span></span>
        <button class="sm ghost" type="submit">Chamar</button></form>`;
    })}</div>`;
}

// Conversa da equipe sobre a cotação (só a loja vê; o fornecedor não).
function commentsCard(quote, comments, { me = null, canWrite = true } = {}) {
  return html`<div class="card" id="conversa"><h2>Conversa da equipe</h2>
    <p class="mute">Recados entre quem cuida desta compra. Só a equipe da loja vê, os fornecedores não.</p>
    ${comments.length ? html`<ul class="comments">${comments.map((c) => html`<li><b>${c.user_name || 'Alguém da equipe'}</b> <span class="mute small">${fmtDateTime(c.created_at)}</span>
      <p>${c.body}</p>${canWrite && me && (c.user_id === me.id || !me.owner_id) ? html`<form method="post" action="/cotacoes/${quote.id}/comentarios/${c.id}/apagar" data-confirm="Apagar este recado?"><button class="sm ghost" type="submit">Apagar</button></form>` : ''}</li>`)}</ul>`
      : html`<p class="mute">Nenhum recado ainda.</p>`}
    ${canWrite ? html`<form method="post" action="/cotacoes/${quote.id}/comentarios" class="stackform">
      <label>Novo recado<textarea name="body" rows="2" maxlength="1000" required placeholder="Ex.: o arroz da Santa Rita veio quebrado da última vez"></textarea></label>
      <button class="ghost" type="submit">Mandar recado</button></form>` : ''}
  </div>`;
}

// ---------- Comparação ----------

function alertsCard(alerts, pct) {
  if (!alerts.length) return '';
  return html`<div class="card alerts" role="status">
    <h2>${alerts.length === 1 ? 'Um preço subiu' : `${alerts.length} preços subiram`} mais de ${pct}% desde a última compra</h2>
    <ul>${alerts.map((a) => html`<li><b>${a.item.name}</b>: ${a.offer.name} cotou ${R(a.price)}, <span class="up">${signed(a.change)}</span>
      sobre os ${R(a.last.price_cents)} pagos em ${fmtDate(a.last.recorded_at)} (${a.last.supplier_name}).
      <a href="${histLink(a.last.item_key)}">Ver histórico</a></li>`)}</ul>
    <p class="hint">O limite do alerta fica em <a href="/conta">Conta</a>.</p>
  </div>`;
}

// Resumo curto da avaliação do fornecedor (pedidos conferidos), para a comparação e a lista de fornecedores.
function ratingText(r) {
  if (!r || !r.orders) return '';
  const parts = [];
  if (r.avgScore != null) parts.push(`nota ${String(r.avgScore).replace('.', ',')} de 5`);
  if (r.onTimePct != null) parts.push(`${r.onTimePct}% no prazo`);
  if (r.checked) parts.push(r.missingItems ? `${plural(r.missingItems, 'item faltou', 'itens faltaram')}` : 'sem faltas');
  return parts.length ? parts.join(' · ') : plural(r.orders, 'pedido', 'pedidos');
}

function counterBox(quote, o, total, c, { baseUrl, shop, canAsk }) {
  const link = `${baseUrl}/c/${o.token}`;
  let state = '';
  if (c && !c.answer) {
    const text = discountText({ shop, title: quote.title, supplierName: o.name, total: c.prev_total_cents, message: c.message, target: c.target_cents, link });
    state = html`<p class="mute small">Pedido em ${fmtDateTime(c.created_at)}${c.target_cents ? `, esperando chegar em ${R(c.target_cents)}` : ''}. Aguardando resposta.</p>
      <div class="acts">
        <button class="sm" type="button" data-copy="${text}">Copiar pedido</button>
        <a class="btn sm ghost" href="${waLink(o.phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>
        <form method="post" action="/cotacoes/${quote.id}/convites/${o.id}/desconto/cancelar"><button class="sm ghost" type="submit">Cancelar pedido</button></form>
      </div>`;
  } else if (c && c.answer === 'novo_preco') {
    const diff = c.prev_total_cents - c.new_total_cents;
    state = html`<p class="small">Respondeu em ${fmtDateTime(c.answered_at)}: ${diff > 0 ? html`baixou de ${R(c.prev_total_cents)} para <b>${R(c.new_total_cents)}</b> (<span class="down">${R(diff)} a menos</span>).` : html`mandou preços novos, total ${R(c.new_total_cents)}.`}
      ${c.answer_note ? html`<br><span class="mute">“${c.answer_note}”</span>` : ''}</p>`;
  } else if (c && c.answer === 'mantido') {
    state = html`<p class="small">Respondeu em ${fmtDateTime(c.answered_at)}: manteve os preços.${c.answer_note ? html` <span class="mute">“${c.answer_note}”</span>` : ''}</p>`;
  }
  const form = canAsk && !(c && !c.answer) ? html`<details><summary>${c ? 'Pedir desconto de novo' : 'Pedir desconto'}</summary>
    <form method="post" action="/cotacoes/${quote.id}/convites/${o.id}/desconto" class="stackform">
      <label>Total que você espera (opcional)<input name="target" inputmode="decimal" placeholder="Ex.: ${centsToInput(Math.round(total * 0.95))}"></label>
      <label>Mensagem (opcional)<textarea name="message" rows="2" maxlength="300" placeholder="Ex.: A Distribuidora X fez o arroz por menos. Consegue melhorar?"></textarea></label>
      <button class="ghost" type="submit">Preparar pedido de desconto</button>
      <p class="hint">Nada é mandado sozinho. O texto fica pronto para você copiar ou abrir no WhatsApp, e o fornecedor responde pelo mesmo link.</p>
    </form></details>` : '';
  if (!state && !form) return '';
  return html`<div class="sup" id="desconto-${o.id}"><div class="t"><b>${o.name}</b><span class="mute small">${R(total)}</span></div>${state}${form}</div>`;
}

// Frete e pedido mínimo informados pelo fornecedor, em texto curto.
function termsText(o) {
  const parts = [];
  if (o.freight_cents != null) parts.push(o.freight_cents ? `frete ${R(o.freight_cents)}` : 'frete grátis');
  if (o.free_freight_cents != null && o.freight_cents) parts.push(`grátis acima de ${R(o.free_freight_cents)}`);
  if (o.min_order_cents) parts.push(`mínimo ${R(o.min_order_cents)}`);
  return parts.join(' · ');
}

function freightForm(quote, o) {
  return html`<form method="post" action="/cotacoes/${quote.id}/convites/${o.id}/frete" class="freightrow">
    <b class="nm">${o.name}</b>
    <label>Frete (R$)<input name="freight" inputmode="decimal" value="${centsToInput(o.freight_cents)}" placeholder="não informado"></label>
    <label>Pedido mínimo (R$)<input name="min_order" inputmode="decimal" value="${centsToInput(o.min_order_cents)}" placeholder="sem mínimo"></label>
    <label>Frete grátis a partir de (R$)<input name="free_freight" inputmode="decimal" value="${centsToInput(o.free_freight_cents)}" placeholder="não tem"></label>
    <button class="sm ghost" type="submit">Salvar</button>
  </form>`;
}

// Divisão da compra contando frete e pedido mínimo.
function planCard(quote, plan, offers, { canEdit = true } = {}) {
  const { current, best } = plan;
  const shortText = current.short.map((g) => `${g.offer.name} (faltam ${R(g.short)} para o mínimo de ${R(g.offer.min_order_cents)})`);
  let head;
  if (!plan.terms) {
    head = html`<h2>Frete e pedido mínimo</h2><p class="mute">Nenhum fornecedor informou frete ou pedido mínimo. Se você souber, anote abaixo e o Cota Fácil calcula a melhor divisão com eles.</p>`;
  } else if (!best) {
    head = html`<h2>Nenhuma divisão atende todos os pedidos mínimos</h2><p class="mute">Com os preços de agora, não dá para comprar respeitando o mínimo de cada fornecedor. Confira os valores abaixo ou fale com os fornecedores.</p>`;
  } else if (plan.same || plan.savings <= 0) {
    head = html`<h2>A divisão escolhida já é a melhor com o frete</h2>
      <p>Produtos ${R(current.goods)}${current.freight ? html` + frete ${R(current.freight)}` : ''} = <b>${R(current.total)}</b>.</p>`;
  } else {
    head = html`<h2>Outra divisão sai ${R(plan.savings)} mais barata com o frete</h2>
      <p>Hoje: produtos ${R(current.goods)} + frete ${R(current.freight)} = ${R(current.total)}${current.short.length ? ', com pedido abaixo do mínimo' : ''}.</p>
      <p>Melhor divisão: produtos ${R(best.goods)} + frete ${R(best.freight)} = <b>${R(best.total)}</b>.</p>
      <ul class="plain small">${best.groups.map((g) => html`<li><b>${g.offer.name}</b>: ${plural(g.lines.length, 'item', 'itens')}, ${R(g.subtotal)}${g.freight ? ` + frete ${R(g.freight)}` : ''}</li>`)}</ul>
      ${canEdit ? html`<form method="post" action="/cotacoes/${quote.id}/divisao"><button class="pri" type="submit">Usar esta divisão</button></form>` : ''}`;
  }
  return html`<div class="card" id="frete">${head}
    ${shortText.length ? html`<p class="error">Abaixo do pedido mínimo: ${shortText.join(', ')}.</p>` : ''}
    ${canEdit ? html`<details${plan.terms ? '' : html` open`}><summary>Frete e pedido mínimo de cada fornecedor</summary>
      <p class="hint">O fornecedor também pode informar pelo link da cotação. Deixe em branco o que não souber.</p>
      ${offers.map((o) => freightForm(quote, o))}</details>` : ''}
  </div>`;
}

// A proposta do fornecedor tem validade? Devolve o texto e se já venceu (today: "AAAA-MM-DD").
function validityText(o, today) {
  if (!o.valid_until) return null;
  const expired = !!today && o.valid_until < today;
  return { expired, text: expired ? `proposta vencida em ${brDay(o.valid_until)}` : `preços valem até ${brDay(o.valid_until)}` };
}

// Orçamento por categoria que esta compra deixa perto do limite ou estoura.
function budgetCard(rows) {
  const hit = rows.filter((r) => r.extra > 0 && r.level !== 'ok');
  if (!hit.length) return '';
  return html`<div class="card warnbox" role="status"><h2>${hit.some((r) => r.level === 'passou') ? 'Esta compra passa do orçamento do mês' : 'Esta compra deixa o orçamento do mês perto do limite'}</h2>
    <ul class="plain small">${hit.map((r) => html`<li><b>${r.category}</b>: ${R(r.spent)} já gastos + ${R(r.extra)} desta compra = <b>${R(r.total)}</b> de ${R(r.amount)} (${r.pct}%).</li>`)}</ul>
    <p class="hint"><a href="/orcamento">Ver o orçamento por categoria</a></p></div>`;
}

function comparison(data, cmp, {
  alerts = [], pct = 0, ratings = new Map(), counters = new Map(), baseUrl = '', shop = '', canAsk = false, plan = null, canEdit = true,
  canRemind = false, today = null, budget = [], targets = new Map(), before = '', after = '',
} = {}) {
  const { quote, items, invites, offers } = data;
  const alertAt = new Map(alerts.map((a) => [`${a.item.id}:${a.offer.id}`, a]));
  if (!offers.length) {
    return html`<div class="card empty"><h2>Nenhuma resposta ainda</h2><p class="mute">Quando um fornecedor responder, os preços aparecem aqui lado a lado.</p>
      <a class="btn" href="/cotacoes/${quote.id}">Ver fornecedores e links</a></div>`;
  }
  if (!items.length) {
    return html`<div class="card empty"><h2>A lista está vazia</h2><a class="btn" href="/cotacoes/${quote.id}">Montar a lista</a></div>`;
  }
  const head = offers.map((o) => {
    const rt = ratingText(ratings.get(o.supplier_id));
    const c = counters.get(o.id);
    const tt = termsText(o);
    const vt = validityText(o, today);
    return html`<th class="s n"><b>${o.name}</b>${[o.delivery, o.payment].filter(Boolean).join(' · ')}${tt ? html`<span class="rate">${tt}</span>` : ''}
      ${vt ? html`<span class="rate${vt.expired ? ' up' : ''}">${vt.text}</span>` : ''}
      ${rt ? html`<span class="rate">${rt}</span>` : ''}${c && !c.answer ? html`<span class="rate">desconto pedido</span>` : ''}</th>`;
  });
  const groups = groupByCategory(cmp.perItem, (r) => r.item.category);
  const itemRow = (row) => html`<tr>
    <td><b>${row.item.name}</b><br><span class="mute small">${formatQty(row.item.qty, row.item.unit)}</span>${targets.has(row.item.id) ? html`<br><span class="small${row.choice && row.choice.price > targets.get(row.item.id) ? ' up' : ' mute'}">alvo ${R(targets.get(row.item.id))}</span>` : ''}</td>
    ${offers.map((o) => {
      const p = row.prices[o.id];
      if (p == null) return html`<td><span class="na">sem preço</span></td>`;
      const isBest = row.best && row.best.price === p;
      const on = row.choice && row.choice.offerId === o.id;
      const al = alertAt.get(`${row.item.id}:${o.id}`);
      const note = (o.notes || {})[row.item.id];
      return html`<td><form method="post" action="/cotacoes/${quote.id}/escolha">
        <input type="hidden" name="item_id" value="${row.item.id}"><input type="hidden" name="invite_id" value="${o.id}">
        <button type="submit" class="pc${isBest ? ' best' : ''}" aria-pressed="${on ? 'true' : 'false'}"
          aria-label="${row.item.name}: ${o.name}, ${R(p)}${isBest ? ', menor preço' : ''}${al ? `, ${al.change}% acima do último preço pago` : ''}"><span>${R(p)}</span><small>${R(lineTotal(p, row.item.qty))}</small>${note ? html`<small class="brand">${note}</small>` : ''}${al ? html`<em class="up">▲ ${signed(al.change)}</em>` : ''}</button>
      </form></td>`;
    })}
  </tr>`;
  const body = groups.map((g) => html`${g.label ? html`<tr class="grp"><th colspan="${offers.length + 1}" scope="rowgroup">${g.label}</th></tr>` : ''}${g.rows.map(itemRow)}`);
  const totals = new Map(cmp.perSupplier.map((sp) => [sp.offer.id, sp.total]));
  const counterRows = offers.map((o) => counterBox(quote, o, totals.get(o.id) || 0, counters.get(o.id), { baseUrl, shop, canAsk })).filter(Boolean);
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
  const pending = invites.filter((i) => !i.responded_at && !i.declined_at);
  const declined = invites.filter((i) => !i.responded_at && i.declined_at);
  const expired = offers.filter((o) => (validityText(o, today) || {}).expired);

  return html`${alertsCard(alerts, pct)}${budgetCard(budget)}${before}${expired.length ? html`<p class="error">A proposta de ${expired.map((o) => o.name).join(', ')} já venceu. Confirme os preços antes de fazer o pedido.</p>` : ''}<div class="card"><div class="scroll"><table class="cmp"><thead><tr><th>Produto</th>${head}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>
    <p class="hint">O menor preço de cada item vem marcado. Toque em outro preço para comprar aquele item de outro fornecedor.${cmp.missing ? ` ${cmp.missing === 1 ? '1 item está' : `${cmp.missing} itens estão`} sem nenhuma oferta.` : ''}</p>
    ${pending.length ? html`<p class="hint">${pending.map((p) => p.name).join(', ')} ainda não ${pending.length === 1 ? 'respondeu' : 'responderam'}.</p>
      ${canRemind ? html`<div class="acts remindacts">${pending.map((p) => html`<a class="btn sm ghost" href="/lembretes/${p.id}/whatsapp" target="_blank" rel="noopener">Lembrar ${p.name} pelo WhatsApp</a>`)}</div>` : ''}` : ''}
    ${declined.length ? html`<p class="hint">Não ${declined.length === 1 ? 'vai' : 'vão'} cotar desta vez: ${declined.map((p) => p.name).join(', ')}.</p>` : ''}
    <p class="hint"><a href="/cotacoes/${quote.id}/comparacao.csv">Baixar a comparação em planilha (CSV)</a></p>
    ${Object.keys(data.picks).length ? html`<form method="post" action="/cotacoes/${quote.id}/escolha/limpar"><button class="sm ghost" type="submit">Voltar para os menores preços</button></form>` : ''}
    ${canEdit ? wholeSupplierBox({ quote, cmp, total: items.length }) : ''}
  </div>
  ${counterRows.length ? html`<div class="card"><h2>Pedir desconto</h2>
    <p class="mute">Peça um preço melhor pelo mesmo link. O fornecedor pode baixar os preços ou manter, e a comparação se atualiza sozinha.</p>${counterRows}</div>` : ''}
  ${plan ? planCard(quote, plan, offers, { canEdit }) : ''}
  ${after}
  <div class="card split">${split}<div class="bars">${bars}</div>
    ${cmp.orders.length > 1 ? html`<p class="mute">Você recebe em ${cmp.orders.length} entregas: ${cmp.orders.map((g) => `${g.offer.name}${g.offer.delivery ? ` em ${g.offer.delivery.toLowerCase()}` : ''}`).join(', ')}.</p>` : ''}
    <a class="btn pri" href="/cotacoes/${quote.id}/pedidos">Gerar pedidos</a></div>`;
}

// ---------- Pedidos ----------

function orderCard(quote, g, shop, today, { printLink = true, status = '', id = '', store = null } = {}) {
  const freight = g.freight ?? freightFor(g.offer, g.total);
  // Marca ou observação que o fornecedor deu em cada item vai junto no pedido.
  const notes = g.offer.notes || {};
  const lines = g.lines.map((l) => ({ ...l, note: l.note ?? (l.item.id != null ? notes[l.item.id] : '') ?? '' }));
  const text = orderText({
    shop, title: quote.title, supplierName: g.offer.name, lines,
    total: g.total, delivery: g.offer.delivery, payment: g.offer.payment, freight, store, needBy: quote.need_by,
  });
  return html`<article class="card order"${id ? html` id="${id}"` : ''}>
    <header><div><span class="lab">Pedido de compra</span><h3>${g.offer.name}</h3><span class="mute small">${g.offer.phone || ''}</span></div>
      <div class="r">${shop}<br>${today}</div></header>
    <table class="stack"><thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Preço</th><th class="n">Subtotal</th></tr></thead>
      <tbody>${lines.map((l) => html`<tr><td data-l="Produto">${l.item.name}${l.note ? html`<br><span class="mute small">${l.note}</span>` : ''}${l.item.note ? html`<br><span class="small">Obs.: ${l.item.note}</span>` : ''}</td><td class="n" data-l="Qtd">${formatQty(l.item.qty, l.item.unit)}</td><td class="n" data-l="Preço">${R(l.price)}</td><td class="n" data-l="Subtotal">${R(l.subtotal)}</td></tr>`)}</tbody></table>
    <div class="meta">${freight ? html`<span>Produtos <b>${R(g.total)}</b></span><span>Frete <b>${R(freight)}</b></span><span>Total com frete <b>${R(g.total + freight)}</b></span>` : html`<span>Total <b>${R(g.total)}</b></span>`}${g.offer.delivery ? html`<span>Entrega <b>${g.offer.delivery}</b></span>` : ''}${g.offer.payment ? html`<span>Pagamento <b>${g.offer.payment}</b></span>` : ''}${quote.need_by ? html`<span>Receber até <b>${quote.need_by.slice(8, 10)}/${quote.need_by.slice(5, 7)}</b></span>` : ''}</div>
    ${g.offer.note ? html`<p class="mute small">Observação do fornecedor: ${g.offer.note}</p>` : ''}
    ${storeDeliveryBox(store)}
    <details${status ? '' : html` open`} class="noprint"><summary>Texto para WhatsApp</summary><pre>${text}</pre>
      <div class="acts">
        <button class="sm" type="button" data-copy="${text}">Copiar texto</button>
        <button class="sm ghost" type="button" data-share="${text}" hidden>Compartilhar</button>
        <a class="btn sm ghost" href="${waLink(g.offer.phone, text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a>
        ${printLink ? html`<a class="btn sm ghost" href="/cotacoes/${quote.id}/pedidos/${g.offer.id}/imprimir">Versão para imprimir</a>` : ''}
      </div></details>
    ${status}
  </article>`;
}

// Pedido já enviado: mostra as linhas guardadas no envio (não mudam se a escolha mudar depois).
function savedGroup(o, invites) {
  const inv = invites.find((i) => i.id === o.invite_id) || {};
  return {
    offer: { id: o.invite_id, name: inv.name || 'Fornecedor', phone: inv.phone || '', delivery: o.delivery, payment: o.payment || inv.payment || '', note: inv.note || '' },
    lines: o.lines.map((l) => ({ item: { name: l.name, qty: l.qty, unit: l.unit, note: l.item_note || '' }, price: l.price_cents, subtotal: lineTotal(l.price_cents, l.qty), note: l.supplier_note || '' })),
    total: o.total_cents,
    freight: o.freight_cents || 0,
  };
}

function checkForm(quote, o) {
  return html`<form method="post" action="/cotacoes/${quote.id}/pedidos/${o.id}/conferir" class="check-form" data-guard>
    <p class="mute small">Confira o que chegou. Deixe a quantidade como está se veio tudo.</p>
    ${o.lines.map((l) => html`<div class="ckrow"><span class="nm">${l.name}<br><span class="mute small">pedido: ${formatQty(l.qty, l.unit)}</span></span>
      <label>Recebido<input name="l[l${l.id}][qty]" inputmode="decimal" value="${formatQtyNumber(l.qty_received ?? l.qty)}" aria-label="Quantidade recebida de ${l.name}"></label>
      <label>Observação<input name="l[l${l.id}][note]" maxlength="200" value="${l.note || ''}" placeholder="Ex.: veio amassado" aria-label="Observação sobre ${l.name}"></label></div>`)}
    <div class="two tight">
      <label>Nota para o fornecedor<select name="score"><option value="">Sem nota</option>
        ${[5, 4, 3, 2, 1].map((n) => html`<option value="${n}"${o.score === n ? html` selected` : ''}>${n} ${n === 1 ? 'estrela' : 'estrelas'}</option>`)}</select></label>
      <label>Comentário<input name="note" maxlength="500" value="${o.note || ''}"></label>
    </div>
    <button class="pri" type="submit">Salvar conferência</button>
  </form>`;
}

// canSend(total): a pessoa pode marcar como enviado um pedido deste valor (aprovação por valor).
function shortageBox(quote, g, o, shop) {
  if (!o.shortage_cents) return '';
  const missing = o.lines.filter((l) => l.qty_received != null && l.qty_received < l.qty)
    .map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, received: l.qty_received }));
  const text = shortageText({ shop, title: quote.title, supplierName: g.offer.name, missing, value: o.shortage_cents, abated: o.abated_cents });
  const rest = o.shortage_cents - o.abated_cents;
  return html`<div class="shortage"><p class="small"><b>O que faltou vale ${R(o.shortage_cents)}.</b>
    ${o.abated_cents ? html` ${R(o.abated_cents)} já foi descontado das parcelas em <a href="/contas?pedido=${o.id}">A pagar</a>.` : ''}
    ${rest > 0 ? html` ${R(rest)} já estava pago: peça o crédito ou a reposição ao fornecedor.` : ''}</p>
    <div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar aviso da falta</button>
      <a class="btn sm ghost" href="${waLink(g.offer.phone, text)}" target="_blank" rel="noopener">Avisar a falta pelo WhatsApp</a></div></div>`;
}

function orderStatus(quote, g, o, perms, { canSend = null, limit = null, shop = '', expired = false, gate = null } = {}) {
  const canApprove = !perms || perms.approve;
  if (!o) {
    const full = g.total + (g.freight ?? freightFor(g.offer, g.total));
    const may = canSend ? canSend(full) : canApprove;
    if (may && gate && gate.block) {
      return html`<div class="ostatus noprint"><span class="badge">Rascunho</span>${gate.box}</div>`;
    }
    return html`<div class="ostatus noprint"><span class="badge">Rascunho</span>
      ${expired ? html`<p class="error small">A proposta deste fornecedor venceu em ${brDay(g.offer.valid_until)}. Confirme os preços com ele antes de mandar.</p>` : ''}
      ${may ? html`<form method="post" action="/cotacoes/${quote.id}/pedidos/${g.offer.id}/enviar">
          ${gate ? html`${gate.box}${gate.field}` : ''}
          <button class="pri" type="submit">${canApprove ? 'Aprovar e marcar como enviado' : 'Marcar como enviado'}</button></form>
        <p class="hint">Marque depois de mandar o pedido ao fornecedor. A data de entrega prometida passa a contar para a avaliação dele, e as parcelas entram em Contas a pagar.</p>`
        : html`<p class="hint">${limit != null ? `Pedidos acima de ${R(limit)} esperam quem aprova compras.` : 'Quem aprova compras marca este pedido como enviado.'}</p>`}</div>`;
  }
  const missing = o.lines.filter((l) => l.qty_received != null && l.qty_received < l.qty);
  const info = html`<p class="mute small">Enviado em ${fmtDateTime(o.sent_at)}${o.sent_by ? ` por ${o.sent_by}` : ''}${o.approved_by && o.approved_by !== o.sent_by ? `, aprovado por ${o.approved_by}` : ''}${o.due_on ? html` · entrega prevista até <b>${fmtDate(`${o.due_on} 12:00:00`)}</b>` : ''}
    ${o.delivered_at ? html` · entregue em ${fmtDateTime(o.delivered_at)}` : ''}
    ${o.supplier_confirmed_at ? html` · <span class="down">fornecedor confirmou em ${fmtDateTime(o.supplier_confirmed_at)}</span>` : ''}
    · <a href="/contas?pedido=${o.id}">contas a pagar</a></p>`;
  if (o.status === 'conferido') {
    return html`<div class="ostatus noprint"><span class="badge ok">${ORDER_STATUS.conferido}</span>${info}
      <p class="small">${missing.length ? html`<b class="up">${plural(missing.length, 'item veio faltando', 'itens vieram faltando')}:</b> ${missing.map((l) => `${l.name} (${formatQtyNumber(l.qty_received)} de ${formatQty(l.qty, l.unit)})`).join(', ')}.`
        : 'Tudo chegou certo.'}${o.score ? ` Nota ${o.score} de 5.` : ''}${o.checked_by ? ` Conferido por ${o.checked_by}.` : ''}</p>
      ${shortageBox(quote, g, o, shop)}
      ${o.note ? html`<p class="mute small">“${o.note}”</p>` : ''}
      <details><summary>Corrigir a conferência</summary>${checkForm(quote, o)}</details></div>`;
  }
  return html`<div class="ostatus noprint"><span class="badge ok">${ORDER_STATUS[o.status]}</span>${info}
    <div class="acts">
      ${o.status === 'enviado' ? html`<form method="post" action="/cotacoes/${quote.id}/pedidos/${o.id}/entregue"><button class="ghost" type="submit">Marcar como entregue</button></form>` : ''}
      <form method="post" action="/cotacoes/${quote.id}/pedidos/${o.id}/tudo-certo" data-confirm="Confirmar que chegou tudo de ${g.offer.name}, nas quantidades do pedido?"><button class="ghost" type="submit">Chegou tudo certo</button></form>
      ${o.status === 'enviado' && canApprove ? html`<form method="post" action="/cotacoes/${quote.id}/pedidos/${o.id}/desfazer" data-confirm="Desfazer o envio do pedido para ${g.offer.name}?"><button class="sm ghost" type="submit">Desfazer envio</button></form>` : ''}
    </div>
    <details${o.status === 'entregue' ? html` open` : ''}><summary>Conferir entrega item a item</summary>${checkForm(quote, o)}</details></div>`;
}

function orders(data, cmp, { shop, today, saved = [], perms = null, canSend = null, limit = null, day = null, store = null, extraFor = null, gateFor = null }) {
  const { quote, invites } = data;
  const byInvite = new Map(saved.map((o) => [o.invite_id, o]));
  const current = new Set(cmp.orders.map((g) => g.offer.id));
  const cards = [
    ...cmp.orders.map((g) => {
      const o = byInvite.get(g.offer.id);
      const shown = o ? savedGroup(o, invites) : g;
      const expired = !o && !!day && !!g.offer.valid_until && g.offer.valid_until < day;
      const gate = !o && gateFor ? gateFor(g) : null;
      const status = html`${orderStatus(quote, shown, o, perms, { canSend, limit, shop, expired, gate })}${extraFor ? extraFor(o, shown) : ''}`;
      return orderCard(quote, shown, shop, today, { status, id: `pedido-${g.offer.id}`, store });
    }),
    ...saved.filter((o) => !current.has(o.invite_id)).map((o) => {
      const g = savedGroup(o, invites);
      const status = html`${orderStatus(quote, g, o, perms, { shop })}${extraFor ? extraFor(o, g) : ''}`;
      return orderCard(quote, g, shop, today, { printLink: false, status, id: `pedido-${o.invite_id}`, store });
    }),
  ];
  if (!cards.length) {
    return html`<div class="card empty"><h2>Ainda não há pedido</h2><p class="mute">Os pedidos aparecem quando houver preços para comparar.</p>
      <a class="btn" href="/cotacoes/${quote.id}/comparacao">Ir para a comparação</a></div>`;
  }
  const unsent = cmp.orders.filter((g) => !byInvite.has(g.offer.id));
  const canApprove = !perms || perms.approve;
  // Quem compra só precisa pedir aprovação dos pedidos acima do limite.
  const needsApproval = unsent.filter((g) => !(canSend ? canSend(g.total + freightFor(g.offer, g.total)) : canApprove));
  let approval = '';
  if (unsent.length && quote.approval_requested_at) {
    approval = html`<p class="${canApprove ? 'flash' : 'hint'} noprint" role="status">${quote.approval_requested_by || 'Alguém da equipe'} pediu aprovação desta compra em ${fmtDateTime(quote.approval_requested_at)}.
      ${canApprove ? 'Confira os pedidos e marque como enviado os que aprovar.' : 'Aguardando quem aprova.'}</p>`;
  } else if (needsApproval.length && !canApprove) {
    approval = html`<form method="post" action="/cotacoes/${quote.id}/aprovacao" class="acts noprint"><button class="pri" type="submit">Pedir aprovação da compra</button>
      <span class="hint">Quem aprova vê o aviso aqui nos pedidos.</span></form>`;
  }
  return html`${approval}<div class="orders">${cards}</div>
  <p class="note">Nada é enviado por aqui. Você copia o texto ou abre o WhatsApp e confere antes de mandar. Depois, marque o pedido como enviado para acompanhar a entrega.</p>
  <div class="done noprint"><button class="ghost" type="button" data-print>Imprimir todos</button><span class="mute">Total geral: ${R(cmp.split)}${freightSum(cmp) ? ` + frete ${R(freightSum(cmp))}` : ''}</span></div>`;
}

const freightSum = (cmp) => cmp.orders.reduce((a, g) => a + freightFor(g.offer, g.total), 0);

function printOrder(data, g, { shop, today, store = null }) {
  return html`<p class="noprint"><a href="/cotacoes/${data.quote.id}/pedidos">← Voltar aos pedidos</a> <button class="pri" type="button" data-print>Imprimir</button></p>
  ${orderCard(data.quote, g, shop, today, { printLink: false, store })}`;
}

// ---------- Tela do fornecedor (sem login) ----------

function supplierForm({ invite, items: rawItems, prices, notes = {}, bonus = {} }, { saved, error, closed = null, deadline = '', counter = null, store = null, offers = [], staff = null, minShelf = null, last = {}, message = '' }) {
  const items = minShelf ? minShelf(rawItems) : rawItems;
  const open = !closed;
  const needBy = invite.need_by ? `${invite.need_by.slice(8, 10)}/${invite.need_by.slice(5, 7)}/${invite.need_by.slice(0, 4)}` : '';
  const itemRow = (it) => {
    const p = prices[it.id];
    const old = open ? last[it.id] : null;
    return html`<div class="fi">
      <div><b>${it.name}</b><small>${formatQty(it.qty, it.unit)}</small>${it.note ? html`<small class="itnote">A loja pede: ${it.note}</small>` : ''}${it.min_shelf_days ? html`<small class="itnote">Validade mínima na entrega: ${plural(it.min_shelf_days, 'dia', 'dias')}</small>` : ''}${it.rejected_brands && it.rejected_brands.length ? html`<small class="itnote">A loja não aceita: ${it.rejected_brands.join(', ')}</small>` : ''}</div>
      <label class="pin"><span>R$</span><input name="price[i${it.id}]" inputmode="decimal" enterkeyhint="next" placeholder="não tenho" data-qty="${it.qty}"${old ? html` data-last="${centsToInput(old.cents)}"` : ''}
        aria-label="Preço por ${it.unit} de ${it.name}" value="${centsToInput(p)}"${open ? '' : ' disabled'}></label>
      <div class="sub" data-sub>${p != null ? `${R(lineTotal(p, it.qty))} no total` : 'Deixe em branco se não tiver'}</div>
      ${old ? html`<div class="sub">Da última vez, em ${brDay(old.day)}: ${R(old.cents)}</div>` : ''}
      <input class="obs" name="obs[i${it.id}]" maxlength="80" value="${notes[it.id] || ''}" placeholder="Marca ou observação (opcional)"
        aria-label="Marca ou observação de ${it.name}"${open ? '' : ' disabled'}>
      <input class="obs bonus" name="bonus[i${it.id}]" inputmode="decimal" maxlength="9" value="${bonus[it.id] ? String(bonus[it.id]).replace('.', ',') : ''}"
        placeholder="Bonificação: quantos vão grátis (opcional)" aria-label="Bonificação de ${it.name}: quantos ${it.unit} vão de graça"${open ? '' : ' disabled'}>
    </div>`;
  };
  const rows = groupByCategory(items).map((g) => html`${g.label ? html`<p class="grp">${g.label}</p>` : ''}${g.rows.map(itemRow)}`);
  const total = items.reduce((a, it) => a + (prices[it.id] != null ? lineTotal(prices[it.id], it.qty) : 0), 0);
  return html`<div class="phone">
    ${staff ? html`<a class="lab" href="${staff.back}">← Voltar para a cotação</a>
    <h1 class="h2">Anotar a resposta de ${invite.name}</h1>
    <p class="mute">“${invite.title}” · ${plural(items.length, 'item', 'itens')}. Anote os preços que o fornecedor passou por telefone, mensagem ou papel,
      por unidade de compra. A resposta fica marcada como anotada por ${staff.by}.${invite.entered_by && invite.entered_by !== staff.by ? ` Da última vez, quem anotou foi ${invite.entered_by}.` : ''}</p>`
    : html`<h1 class="h2">${invite.shop_name} pede sua cotação</h1>
    <p class="mute">“${invite.title}” · ${plural(items.length, 'item', 'itens')}. Você responde como <b>${invite.name}</b>, sem cadastro.
      Informe o preço por unidade de compra.</p>`}
    ${needBy ? html`<p class="flash">${staff ? 'A loja precisa receber' : 'Precisamos receber'} até <b>${needBy}</b>.</p>` : ''}
    ${staff ? '' : storeDeliveryBox(store)}
    ${message ? html`<p class="flash shopnote"><b>${staff ? 'Recado para os fornecedores' : 'Recado da loja'}:</b> ${message}</p>` : ''}
    ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    ${closed === 'encerrada' ? html`<p class="error">Esta cotação foi encerrada e não aceita mais respostas.</p>` : ''}
    ${closed === 'prazo' ? html`<p class="error">O prazo para responder terminou ${deadline}. Fale com a loja se ainda quiser mandar preços.</p>` : ''}
    ${open && deadline && closed !== 'prazo' && !counter ? html`<p class="flash">Responda até ${deadline}.</p>` : ''}
    ${counter && open && !staff ? html`<div class="counter" role="status"><h2 class="h3">${invite.shop_name} pede um preço melhor</h2>
      <p>Sua cotação deu ${R(counter.prev_total_cents)}.${counter.target_cents ? html` Para fechar, a loja precisaria chegar em <b>${R(counter.target_cents)}</b>.` : ''}</p>
      ${counter.message ? html`<p class="mute">“${counter.message}”</p>` : ''}
      <p class="mute small">Se puder melhorar, mude os preços abaixo e toque em “Atualizar cotação”. Se não, avise que mantém os preços.</p>
      <form method="post" action="/c/${invite.token}/manter" class="stackform">
        <label>Recado para a loja (opcional)<input name="note" maxlength="300" placeholder="Ex.: esse já é o melhor preço"></label>
        <button class="ghost" type="submit">Manter os preços</button></form></div>` : ''}
    <form method="post" data-total${staff ? html` action="${staff.action}"` : open ? html` data-draft="${invite.token}"` : ''}>
      ${staff || !open ? '' : html`<div class="counter" data-draft-box role="status" hidden><p>Você digitou preços neste aparelho e ainda não enviou.</p>
        <div class="acts"><button class="sm pri" type="button" data-draft-use>Usar o que digitei</button>
          <button class="sm ghost" type="button" data-draft-drop>Descartar</button></div></div>`}
      ${Object.keys(last).length && open ? html`<div class="acts uselast" data-js hidden><button class="sm ghost" type="button" data-use-last>Preencher com os preços da última vez</button></div>` : ''}
      ${rows}
      <datalist id="prazos">${PRAZOS.map((p) => html`<option value="${p}">`)}</datalist>
      <datalist id="condicoes">${CONDICOES.map((p) => html`<option value="${p}">`)}</datalist>
      <div class="two">
        <label>Prazo de entrega<input name="delivery" list="prazos" maxlength="60" value="${invite.delivery}"${open ? '' : ' disabled'}></label>
        <label>Pagamento<input name="payment" list="condicoes" maxlength="60" value="${invite.payment}"${open ? '' : ' disabled'}></label>
      </div>
      <label>Preços válidos até (opcional)<input type="date" name="valid_until" value="${invite.valid_until || ''}"${open ? '' : ' disabled'}></label>
      <details class="terms"${invite.freight_cents != null || invite.min_order_cents != null ? html` open` : ''}><summary>Frete e pedido mínimo (opcional)</summary>
        <div class="three">
          <label>Frete (R$)<input name="freight" inputmode="decimal" value="${centsToInput(invite.freight_cents)}" placeholder="0,00 se for grátis"${open ? '' : ' disabled'}></label>
          <label>Pedido mínimo (R$)<input name="min_order" inputmode="decimal" value="${centsToInput(invite.min_order_cents)}" placeholder="sem mínimo"${open ? '' : ' disabled'}></label>
          <label>Frete grátis a partir de (R$)<input name="free_freight" inputmode="decimal" value="${centsToInput(invite.free_freight_cents)}"${open ? '' : ' disabled'}></label>
        </div>
        <p class="hint">Com isso a loja calcula a melhor divisão da compra contando o seu frete.</p>
      </details>
      ${supplierOffersFields(offers, open)}
      <label>Observação (opcional)<textarea name="note" maxlength="500" rows="2"${open ? '' : ' disabled'}>${invite.note}</textarea></label>
      ${open ? html`<p class="hint" data-filled aria-live="polite"></p>` : ''}
      <div class="tot"><span>Total da sua cotação</span><b data-tot>${R(total)}</b></div>
      ${open ? html`<button class="pri wide" type="submit">${staff ? 'Salvar a resposta' : invite.responded_at ? 'Atualizar cotação' : 'Enviar cotação'}</button>` : ''}
    </form>
    ${!staff && !error && invite.responded_at && Object.keys(prices).length ? summaryBox({ invite, items, prices, lineTotal }) : ''}
    ${open && !staff && !invite.responded_at ? (invite.declined_at ? html`<p class="hint">Você avisou que não vai cotar desta vez. Se mudar de ideia, é só preencher os preços e enviar.</p>`
      : html`<details class="terms"><summary>Não vou cotar desta vez</summary>
      <form method="post" action="/c/${invite.token}/recusar" class="stackform">
        <label>Motivo (opcional)<input name="reason" maxlength="120" list="motivos" placeholder="Ex.: sem estoque"></label>
        <datalist id="motivos">${['Sem estoque', 'Não trabalho com esses produtos', 'Não entrego nessa região', 'Prazo curto demais'].map((m) => html`<option value="${m}">`)}</datalist>
        <button class="ghost" type="submit">Avisar a loja</button></form></details>`) : ''}
  </div>`;
}

// ---------- Fornecedores cadastrados ----------

function portalBox(s, baseUrl, shop) {
  if (!s.portal_token) {
    return html`<form method="post" action="/fornecedores/${s.id}/portal" class="portal"><button class="sm ghost" type="submit">Criar link do portal</button></form>`;
  }
  const link = `${baseUrl}/f/${s.portal_token}`;
  const text = `Olá, ${s.name}! Aqui é do ${shop}. Neste link você vê todas as cotações e pedidos que mandamos para vocês: ${link}`;
  return html`<div class="portal"><span class="small">Portal: <a href="${link}" target="_blank" rel="noopener">${link}</a></span>
    <div class="acts">
      <button class="sm ghost" type="button" data-copy="${text}">Copiar mensagem</button>
      <a class="btn sm ghost" href="${waLink(s.phone, text)}" target="_blank" rel="noopener">Mandar pelo WhatsApp</a>
      <form method="post" action="/fornecedores/${s.id}/portal" data-confirm="Trocar o link do portal de ${s.name}? O link antigo para de funcionar."><input type="hidden" name="acao" value="novo"><button class="sm ghost" type="submit">Trocar link</button></form>
      <form method="post" action="/fornecedores/${s.id}/portal/desligar" data-confirm="Desligar o portal de ${s.name}?"><button class="sm ghost" type="submit">Desligar</button></form>
    </div></div>`;
}

function supplierRow(s, ratings, { baseUrl, shop, canEdit }) {
  const info = [s.contact && `vendedor: ${s.contact}`, s.schedule, s.doc && `${s.doc.length === 11 ? 'CPF' : 'CNPJ'} ${s.doc}`].filter(Boolean).join(' · ');
  return html`<div data-item><form method="post" action="/fornecedores/${s.id}" data-guard class="row suprow" id="fornecedor-${s.id}">
        <input class="nm" name="name" value="${s.name}" aria-label="Nome" required maxlength="80">
        <input name="phone" value="${s.phone}" aria-label="WhatsApp de ${s.name}" inputmode="tel" maxlength="30">
        <button class="sm ghost" type="submit">Salvar</button>
        ${s.uses ? html`<span class="mute small">em ${plural(s.uses, 'cotação', 'cotações')}</span>`
          : html`<button class="sm ghost" type="submit" formaction="/fornecedores/${s.id}/excluir" formnovalidate data-confirm="Excluir ${s.name}?">Excluir</button>`}
        ${ratingText(ratings.get(s.id)) ? html`<span class="rate">Avaliação: ${ratingText(ratings.get(s.id))}</span>` : ''}
        ${phoneLooksWrong(s.phone) ? html`<span class="rate up">Confira o WhatsApp: parece faltar o DDD ou algum dígito.</span>` : ''}
        <span class="rate">${info ? `${info} · ` : ''}<a href="/fornecedores/${s.id}">Ver ficha completa</a></span>
      </form>${canEdit && !s.archived_at ? portalBox(s, baseUrl, shop) : ''}</div>`;
}

function suppliersBook({ suppliers, ratings = new Map(), baseUrl = '', shop = '', canEdit = true }) {
  const active = suppliers.filter((s) => !s.archived_at);
  const archived = suppliers.filter((s) => s.archived_at);
  return html`<div class="top"><div><h1>Fornecedores</h1><p class="mute">Os fornecedores que você já chamou ficam aqui para as próximas cotações.
    A avaliação vem dos pedidos que você conferiu: nota, entrega no prazo e itens que faltaram.</p></div>
    <div class="acts end">${canEdit ? html`<a class="btn sm ghost" href="/importar-fornecedores">Importar lista</a>` : ''}<a class="btn sm ghost" href="/fornecedores.csv">Baixar em planilha (CSV)</a>
      <a class="btn sm ghost" href="/repetidos/fornecedores">Repetidos</a><a class="btn sm ghost" href="/grupos">Grupos</a><a class="btn sm ghost" href="/agenda-pedidos">Agenda de pedidos</a>
      <a class="btn sm ghost" href="/desempenho">Desempenho</a><a class="btn sm ghost" href="/vasilhames">Vasilhames</a>
      <a class="btn sm ghost" href="/acordos">Preço combinado</a><a class="btn sm ghost" href="/documentos-fornecedores">Documentos</a>
      <a class="btn sm ghost" href="/creditos">Créditos</a><a class="btn sm ghost" href="/visitas">Visitas</a>
      <a class="btn sm ghost" href="/metas">Metas</a><a class="btn sm ghost" href="/tempo-resposta">Tempo de resposta</a>
      <a class="btn sm ghost" href="/tabelas-preco">Tabelas de preço</a><a class="btn sm ghost" href="/fornecedor-x-fornecedor">Fornecedor x fornecedor</a>
      <a class="btn sm ghost" href="/contatos-fornecedores">Contatos</a><a class="btn sm ghost" href="/comodato">Comodato</a>
      <a class="btn sm ghost" href="/amostras">Amostras</a><a class="btn sm ghost" href="/reajuste-fornecedores">Reajuste</a></div></div>
  <div class="grid2">
    <div class="card">
      ${active.length > 5 ? html`<label data-js hidden>Buscar fornecedor<input type="search" data-filter="lista-fornecedores" maxlength="80" autocomplete="off"></label>` : ''}
      <div id="lista-fornecedores">${active.length ? active.map((s) => supplierRow(s, ratings, { baseUrl, shop, canEdit })) : html`<p class="mute">Nenhum fornecedor ainda.</p>`}</div>
      ${archived.length ? html`<details class="pick"><summary>Arquivados (${archived.length})</summary>
        <p class="hint">Fornecedor arquivado não aparece para chamar nas cotações nem nas sugestões. O que ele já respondeu continua guardado.</p>
        ${archived.map((s) => supplierRow(s, ratings, { baseUrl, shop, canEdit }))}</details>` : ''}
      <p class="hint">No portal, o fornecedor vê todas as cotações e pedidos que você mandou para ele, sem senha, e pode confirmar os pedidos. Quem tiver o link entra: mande só para o fornecedor.</p>
    </div>
    <aside class="card"><h2>Novo fornecedor</h2>
      <form method="post" action="/fornecedores" class="stackform">
        <label>Nome<input name="name" required maxlength="80"></label>
        <label>WhatsApp<input name="phone" inputmode="tel" maxlength="30" placeholder="(11) 98765-4321"></label>
        <button class="pri" type="submit">Adicionar</button>
      </form></aside>
  </div>`;
}

// ---------- Histórico de preços ----------

function historyIndex({ products, total = products.length, q = '', pager = null }) {
  const head = html`<div class="top"><div><h1>Histórico de preços</h1>
    <p class="mute">O que você pagou por cada produto, cotação a cotação. Um produto entra aqui quando você encerra uma cotação ou importa uma nota fiscal.</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/notas">Importar nota fiscal (XML)</a></div></div>`;
  if (!total) {
    return html`${head}<div class="card empty"><h2>Nada no histórico ainda</h2>
      <p class="mute">Encerre uma cotação para guardar os preços escolhidos.</p><a class="btn" href="/cotacoes">Ir para as cotações</a></div>`;
  }
  return html`${head}<div class="card">${total > 10 || q ? searchBar({ action: '/historico', q, label: 'Buscar produto ou fornecedor' }) : ''}
    ${products.length ? '' : html`<p class="mute">Nenhum produto encontrado.</p>`}
    <div class="scroll"><table class="stack hist">
    <thead><tr><th>Produto</th><th class="n">Último preço pago</th><th>Fornecedor</th><th>Data</th><th class="n">Variação</th></tr></thead>
    <tbody>${products.map((p) => html`<tr>
      <td data-l="Produto"><a href="${histLink(p.key)}"><b>${p.name}</b></a><br><span class="mute small">por ${p.unit} · ${plural(p.purchases, 'compra', 'compras')}</span></td>
      <td class="n" data-l="Último pago">${p.last ? R(p.last.price_cents) : html`<span class="mute">só cotado</span>`}</td>
      <td data-l="Fornecedor">${p.last ? p.last.supplier_name : ''}</td>
      <td data-l="Data">${p.last ? fmtDate(p.last.recorded_at) : ''}</td>
      <td class="n" data-l="Variação">${p.change == null ? html`<span class="mute">primeira compra</span>`
        : html`<span class="${p.change > 0 ? 'up' : p.change < 0 ? 'down' : ''}">${signed(p.change)}</span>`}</td>
    </tr>`)}</tbody></table></div>
    ${pagerNav(pager, (n) => href('/historico', { q, pagina: n }))}
    <p class="hint">A variação compara a última compra com a anterior. Produtos com o mesmo nome e a mesma unidade são tratados como um só.</p>
    <p class="hint"><a href="/historico.csv">Baixar o histórico em planilha (CSV)</a> · <a href="/economia">Ver quanto você economizou</a></p></div>`;
}

// Gráfico simples em SVG: uma linha por fornecedor, com os preços em ordem de data.
function priceChart(rows) {
  const W = 640; const H = 220; const P = { l: 64, r: 12, t: 12, b: 28 };
  const dates = [...new Set(rows.map((r) => r.recorded_at.slice(0, 10)))].sort();
  if (dates.length < 2) return '';
  const prices = rows.map((r) => r.price_cents);
  let lo = Math.min(...prices); let hi = Math.max(...prices);
  if (lo === hi) { lo = Math.floor(lo * 0.9); hi = Math.ceil(hi * 1.1); }
  const x = (d) => P.l + (dates.indexOf(d) / (dates.length - 1)) * (W - P.l - P.r);
  const y = (c) => P.t + (1 - (c - lo) / (hi - lo)) * (H - P.t - P.b);
  const sups = [...new Set(rows.map((r) => r.supplier_name))].slice(0, 6);
  const lines = sups.map((name, i) => {
    // Um ponto por dia por fornecedor (o último do dia).
    const byDay = new Map();
    for (const r of rows) if (r.supplier_name === name) byDay.set(r.recorded_at.slice(0, 10), r);
    const pts = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
    const d = pts.map(([day, r]) => `${x(day).toFixed(1)},${y(r.price_cents).toFixed(1)}`).join(' ');
    return html`<g class="l${i}"><polyline points="${d}" fill="none" stroke-width="2.5"/>
      ${pts.map(([day, r]) => html`<circle cx="${x(day).toFixed(1)}" cy="${y(r.price_cents).toFixed(1)}" r="${r.bought ? 5 : 3.5}"${r.bought ? html` class="paid"` : ''}><title>${name}: ${R(r.price_cents)} em ${fmtDate(r.recorded_at)}${r.bought ? ' (comprado)' : ''}</title></circle>`)}</g>`;
  });
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Preço por fornecedor ao longo do tempo">
    <line class="axis" x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}"/>
    <text class="tick" x="${P.l - 8}" y="${y(hi) + 4}" text-anchor="end">${R(hi)}</text>
    <text class="tick" x="${P.l - 8}" y="${y(lo) + 4}" text-anchor="end">${R(lo)}</text>
    <text class="tick" x="${P.l}" y="${H - 8}">${fmtDate(rows[0].recorded_at)}</text>
    <text class="tick" x="${W - P.r}" y="${H - 8}" text-anchor="end">${fmtDate(rows[rows.length - 1].recorded_at)}</text>
    ${lines}</svg>
    <figcaption>${sups.map((n, i) => html`<span class="lg l${i}"><i></i>${n}</span>`)} <span class="mute small">Ponto maior: comprado.</span></figcaption></figure>`;
}

function historyItem({ rows, stats }) {
  const last = rows[rows.length - 1];
  return html`<div class="top"><div><a class="lab" href="/historico">← Histórico</a><h1>${last.item_name}</h1>
    <p class="mute">Preço por ${last.unit}, em ${plural(new Set(rows.map((r) => r.quote_id ?? r.quote_title)).size, 'cotação', 'cotações')}.</p></div></div>
  <div class="card">${priceChart(rows)}
    <h2>Por fornecedor</h2>
    <div class="scroll"><table class="stack"><thead><tr><th>Fornecedor</th><th class="n">Último preço</th><th class="n">Menor</th><th class="n">Maior</th><th class="n">Comprado</th></tr></thead>
      <tbody>${stats.map((s) => html`<tr><td data-l="Fornecedor"><b>${s.supplier}</b><br><span class="mute small">em ${fmtDate(s.last.recorded_at)}</span></td>
        <td class="n" data-l="Último">${R(s.last.price_cents)}</td><td class="n" data-l="Menor">${R(s.min)}</td><td class="n" data-l="Maior">${R(s.max)}</td>
        <td class="n" data-l="Comprado">${plural(s.bought, 'vez', 'vezes')}</td></tr>`)}</tbody></table></div>
  </div>
  <div class="card"><h2>Todas as cotações</h2>
    <div class="scroll"><table class="stack"><thead><tr><th>Data</th><th>Cotação</th><th>Fornecedor</th><th class="n">Preço</th><th></th></tr></thead>
      <tbody>${[...rows].reverse().map((r) => html`<tr${r.bought ? html` class="paid"` : ''}>
        <td data-l="Data">${fmtDate(r.recorded_at)}</td>
        <td data-l="Cotação">${r.quote_id ? html`<a href="/cotacoes/${r.quote_id}/comparacao">${r.quote_title}</a>` : r.nfe_id ? html`<a href="/notas/${r.nfe_id}">${r.quote_title}</a>` : r.quote_title}</td>
        <td data-l="Fornecedor">${r.supplier_name}</td><td class="n" data-l="Preço">${R(r.price_cents)}</td>
        <td data-l="">${r.bought ? html`<span class="badge ok">Comprado</span>` : html`<span class="mute small">cotado</span>`}</td></tr>`)}</tbody></table></div>
  </div>`;
}

// ---------- Conta, planos e equipe ----------

function planName(account) {
  if (!account.plansEnabled) return 'Sem limites';
  return account.limits.label;
}

const quotesText = (n) => (n == null ? 'Cotações sem limite' : `${plural(n, 'cotação', 'cotações')} por mês`);

function accountPage({ user, account, saved, mailOn = false, error = null }) {
  const canApproveAll = user.perms ? user.perms.approve : !user.owner_id;
  const owner = !user.owner_id;
  const perms = user.perms || { owner, seeLog: owner };
  return html`<div class="top"><div><h1>Conta</h1><p class="mute">${user.shop_name} · ${user.name} (${user.email})</p></div>
    <div class="acts end"><a class="btn sm ghost" href="/conta/dados">Meus dados</a><a class="btn sm ghost" href="/conta/letra">Tamanho da letra</a><a class="btn sm ghost" href="/ajuda">Ajuda</a></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  ${error ? errorBox(error) : ''}
  <div class="grid2">
    <div class="card"><h2>Alerta de aumento de preço</h2>
      <p class="mute">Na comparação, um preço fica marcado quando passa do último valor que você pagou pelo produto mais esta porcentagem.</p>
      <form method="post" action="/conta/alerta" class="inline">
        <label class="grow">Avisar quando subir mais de (%)<input name="pct" inputmode="numeric" value="${user.price_alert_pct}" required pattern="[0-9]{1,3}"></label>
        <button class="ghost" type="submit">Salvar</button>
      </form>
      <p class="hint">Use 0 para desligar o alerta. O padrão é 10%.</p>
      <h2>Aviso de resposta</h2>
      <p class="mute">Quando um fornecedor responde, o menu mostra quantas respostas novas há em Cotações.${mailOn ? ' Você também pode receber um e-mail.' : ''}</p>
      ${mailOn ? html`<form method="post" action="/conta/avisos" class="inline">
        <label class="check grow"><input type="checkbox" name="notify"${user.notify_email ? html` checked` : ''}> Mandar e-mail para ${user.email} quando um fornecedor responder</label>
        <button class="ghost keep" type="submit">Salvar</button></form>
        <p class="hint">No máximo um e-mail a cada 30 minutos por fornecedor.</p>`
        : html`<p class="hint">O envio de e-mail não está configurado neste servidor.</p>`}
      ${canApproveAll ? html`<h2>Resumo semanal</h2>
        <p class="mute">Toda segunda-feira de manhã: gasto da semana, economia, cotações abertas, entregas e contas a vencer.</p>
        ${mailOn ? html`<form method="post" action="/conta/resumo" class="inline">
          <label class="check grow"><input type="checkbox" name="weekly"${user.weekly_email ? html` checked` : ''}> Mandar o resumo semanal para ${user.email}</label>
          <button class="ghost keep" type="submit">Salvar</button></form>`
          : html`<p class="hint">O resumo vai por e-mail, e o envio de e-mail não está configurado neste servidor. Quem administra liga em Admin, Configurações.</p>`}
        <p class="hint"><a href="/conta/resumo">Ver como fica o resumo desta semana</a></p>` : ''}
      ${owner ? html`<h2>Aprovação por valor</h2>
        <p class="mute">Quem compra pode marcar como enviado um pedido até este valor. Acima dele, o pedido espera o dono ou um aprovador.</p>
        <form method="post" action="/conta/aprovacao" class="inline">
          <label class="grow">Limite por pedido, com frete (R$)<input name="limit" inputmode="decimal" value="${centsToInput(user.approval_limit_cents)}" placeholder="sem limite: tudo espera aprovação"></label>
          <button class="ghost" type="submit">Salvar</button></form>
        <p class="hint">Em branco, todo pedido de quem compra espera aprovação, como antes.</p>` : ''}
      <h2>Verificação em duas etapas</h2>
      <p class="mute">${user.totp_enabled_at ? 'Ligada: para entrar, além da senha, você digita o código do aplicativo autenticador.' : 'Desligada. Com ela, além da senha, você digita um código do aplicativo autenticador do celular.'}</p>
      <p><a class="btn ghost" href="/conta/seguranca">${user.totp_enabled_at ? 'Ver ou desligar' : 'Ligar a verificação em duas etapas'}</a>
        <a class="btn ghost" href="/conta/seguranca/aparelhos">Aparelhos conectados</a>
        <a class="btn ghost" href="/conta/seguranca/senha">Trocar senha</a></p>
      ${user.perms && (user.perms.approve || !user.owner_id) ? html`<h2>Aviso de contas a vencer</h2>
        ${mailOn ? html`<form method="post" action="/conta/contas-aviso" class="inline">
          <label class="check grow"><input type="checkbox" name="bills"${user.bills_email ? html` checked` : ''}> Mandar e-mail de manhã quando houver conta atrasada ou vencendo em até 2 dias</label>
          <button class="ghost keep" type="submit">Salvar</button></form>`
          : html`<p class="hint">O aviso vai por e-mail, e o envio de e-mail não está configurado neste servidor. O número de contas atrasadas ou de hoje aparece em “A pagar”, no menu.</p>`}` : ''}
    </div>
    <aside class="card"><h2>Plano: ${planName(account)}</h2>
      ${account.planId === 'pro' && account.daysLeft != null ? html`<p class="mute">Vale até ${fmtDate(account.sub.current_period_end)} (${plural(Math.max(account.daysLeft, 0), 'dia', 'dias')}).</p>` : ''}
      ${account.limits.quotesPerMonth != null ? html`<p class="mute">${account.used} de ${account.limits.quotesPerMonth} cotações usadas este mês.</p>` : ''}
      <div class="acts"><a class="btn" href="/planos">Ver planos</a>${owner ? html`<a class="btn ghost" href="/equipe">Equipe</a><a class="btn ghost" href="/lojas">Lojas</a>` : ''}</div>
      ${user.perms ? html`<p class="hint">Seu papel: <b>${ROLE_LABEL[user.perms.role]}</b>${user.restrict_store_id && user.store ? `, só na loja ${user.store.name}` : ''}.</p>` : ''}
      <h3>Mais</h3>
      <ul class="plain">
        <li><a href="/relatorios">Relatórios de gasto</a></li>
        <li><a href="/recorrencias">Cotações recorrentes</a></li>
        <li><a href="/notas">Notas fiscais de compra</a></li>
        <li><a href="/contas">Contas a pagar</a></li>
        <li><a href="/reposicao">Reposição de estoque</a></li>
        <li><a href="/entregas">Agenda de entregas</a></li>
        <li><a href="/orcamento">Orçamento por categoria</a></li>
        <li><a href="/inflacao">Inflação da loja</a> · <a href="/curva-abc">Curva ABC</a></li>
        <li><a href="/perdas">Perdas e quebras</a> · <a href="/contagem">Contagem de estoque</a></li>
        <li><a href="/indicadores">Indicadores de compras</a> · <a href="/pedido-direto">Pedido direto</a></li>
        <li><a href="/creditos">Créditos com fornecedores</a> · <a href="/vasilhames">Vasilhames</a></li>
        <li><a href="/regras-compra">Regras de compra</a> · <a href="/acima-do-menor">Compras acima do menor preço</a></li>
        <li><a href="/acordos">Preço combinado com fornecedor</a> · <a href="/concorrencia">Preço da concorrência</a></li>
        <li><a href="/vendas">Vendas do dia</a> · <a href="/fluxo-caixa">Fluxo de caixa</a> · <a href="/compras-vendas">Compras sobre vendas</a></li>
        <li><a href="/produtos/validade-minima">Validade mínima no recebimento</a> · <a href="/documentos-fornecedores">Documentos dos fornecedores</a></li>
        <li><a href="/encomendas">Encomendas de clientes</a> · <a href="/recebimentos">Recebimento de mercadorias</a></li>
        <li><a href="/visitas">Visitas de vendedores</a> · <a href="/metas">Metas com fornecedores</a> · <a href="/tempo-resposta">Tempo de resposta</a></li>
        <li><a href="/sazonalidade">Sazonalidade</a> · <a href="/valor-estoque">Valor do estoque</a> · <a href="/antes-do-aumento">Comprar antes do aumento</a></li>
        <li><a href="/contas/antecipar">Desconto por pagar antes</a>${canApproveAll ? html` · <a href="/compras-equipe">Compras por pessoa</a>` : ''}</li>
        <li><a href="/ofertas">Ofertas da loja</a> · <a href="/fiado">Caderneta de fiado</a> · <a href="/tarefas">Tarefas da equipe</a></li>
        <li><a href="/tabelas-preco">Tabelas de preço</a> · <a href="/fornecedor-x-fornecedor">Fornecedor x fornecedor</a> · <a href="/contatos-fornecedores">Contatos dos fornecedores</a></li>
        <li><a href="/sem-cotar">Produtos sem cotar</a> · <a href="/previsao-gasto">Previsão de gasto</a> · <a href="/produtos/marcas">Marcas não aceitas</a> · <a href="/contas/juros">Juros e multas pagos</a></li>
        <li><a href="/cheques">Cheques emitidos</a> · <a href="/comodato">Equipamentos em comodato</a> · <a href="/datas-comerciais">Datas comerciais</a> · <a href="/fichas">Fichas técnicas</a></li>
        <li><a href="/produtos/embalagem">Embalagem e medida</a> · <a href="/cobertura">Cobertura do estoque</a> · <a href="/minimo-sugerido">Estoque mínimo sugerido</a></li>
        <li><a href="/tabela-clientes">Tabela de preços para clientes</a> · <a href="/margem-categorias">Margem por categoria</a></li>
        <li><a href="/producao">Compra pela produção</a> · <a href="/equipamentos">Equipamentos da loja</a> · <a href="/ponto-equilibrio">Ponto de equilíbrio</a> · <a href="/calculadora-preco">Calculadora de preço</a></li>
        <li><a href="/amostras">Amostras de produtos</a> · <a href="/procuras">Procura sem estoque</a> · <a href="/compras-lojas">Compras por loja</a> · <a href="/perdas/fornecedores">Perdas por fornecedor</a></li>
        <li><a href="/reajuste-fornecedores">Reajuste por fornecedor</a> · <a href="/produtos/substitutos">Produtos substitutos</a></li>
        <li><a href="/despesas">Despesas do caixa</a> · <a href="/rebaixa">Rebaixa por vencimento</a> · <a href="/produtos/enderecos">Endereço dos produtos</a></li>
        <li><a href="/kits">Cestas e kits</a> · <a href="/contas/repetidas">Contas repetidas</a> · <a href="/contagem-rotativa">Contagem rotativa</a></li>
        <li><a href="/desconto-quantidade">Desconto por quantidade</a> · <a href="/fornecedores-suspensos">Fornecedores suspensos</a> · <a href="/fornecedores-parados">Fornecedores parados</a></li>
        <li><a href="/trocas">Trocas com fornecedor</a> · <a href="/consignado">Mercadoria consignada</a> · <a href="/reclamacoes">Reclamações de clientes</a> · <a href="/vales">Vale-presente</a></li>
        <li><a href="/conferencia-precos">Conferência de preço na gôndola</a> · <a href="/documentos-loja">Documentos da loja</a> · <a href="/consumo">Contas de consumo</a></li>
        <li><a href="/orcamentos-servico">Orçamentos de serviço</a> · <a href="/precos-venda/reajuste">Reajuste de preços em lote</a> · <a href="/fechamento-caixa">Fechamento do caixa</a></li>
        <li><a href="/temperaturas">Temperatura das geladeiras</a> · <a href="/fracionados">Etiquetas de fracionados</a> · <a href="/checklist">Checklist de abertura e fechamento</a></li>
        <li><a href="/escala">Escala da equipe</a> · <a href="/maquininhas">Taxas das maquininhas</a> · <a href="/consumo-interno">Consumo interno</a> · <a href="/meta-vendas">Meta de vendas</a></li>
        ${canApproveAll ? html`<li><a href="/emprestimos">Empréstimos</a> · <a href="/retiradas">Retiradas do dono</a> · <a href="/rateio">Rateio entre lojas</a></li>` : ''}
        <li><a href="/fidelidade">Cartão fidelidade</a> · <a href="/entregas-clientes">Entregas para clientes</a> · <a href="/orcamentos-clientes">Orçamentos para clientes</a></li>
        <li><a href="/ferias">Férias da equipe</a> · <a href="/veiculo">Veículo da loja</a> · <a href="/gorjetas">Divisão das gorjetas</a> · <a href="/uniformes">Uniformes e EPIs</a></li>
        ${canApproveAll ? html`<li><a href="/pagamento-equipe">Pagamento da equipe</a> · <a href="/adiantamentos">Adiantamentos</a> · <a href="/comissoes">Comissão dos vendedores</a></li>` : ''}
        <li><a href="/doacoes">Doações</a> · <a href="/verbas">Verbas de fornecedor</a> · <a href="/rendimento">Rendimento de carnes e hortifrúti</a> · <a href="/transferencias">Transferências entre lojas</a></li>
        <li><a href="/banco-horas">Banco de horas</a> · <a href="/energia">Relógio de luz</a> · <a href="/seguros">Seguros da loja</a> · <a href="/chaves">Chaves da loja</a></li>
        ${canApproveAll ? html`<li><a href="/simples">Faturamento e Simples Nacional</a> · <a href="/provisoes">Provisão de 13º e férias</a></li>` : ''}
        <li><a href="/conciliacao">Conciliação das maquininhas</a> · <a href="/fotos">Fotos e comprovantes</a> · <a href="/catalogo">Catálogo para clientes</a></li>
        <li><a href="/recall">Lote e recall</a> · <a href="/reciclagem">Reciclagem e descarte</a> · <a href="/cheques-recebidos">Cheques recebidos</a>${canApproveAll ? html` · <a href="/resultado">Resultado do mês</a>` : ''}</li>
        <li><a href="/conta/celular">Avisos no celular</a> · <a href="/conta/menu">Menu sob medida</a> · <a href="/primeiros-passos">Primeiros passos</a>${owner ? html` · <a href="/conta/api">Conexão com o sistema da loja</a>` : ''}</li>
        <li><a href="/mural">Mural de avisos</a> · <a href="/convenios">Convênios com empresas</a> · <a href="/contratos">Contratos da loja</a> · <a href="/obras">Obras e reformas</a></li>
        <li><a href="/treinamentos">Treinamentos da equipe</a> · <a href="/pesquisa">Pesquisa de satisfação</a></li>
        ${canApproveAll ? html`<li><a href="/cartoes">Cartão de crédito da loja</a> · <a href="/ausencias">Faltas e atrasos</a> · <a href="/recibos">Recibos de pagamento</a> · <a href="/obrigacoes">Impostos e obrigações</a></li>` : ''}
        <li><a href="/achados">Achados e perdidos</a> · <a href="/sorteios">Sorteios e promoções</a> · <a href="/reunioes">Reuniões da equipe</a> · <a href="/ideias">Caixa de ideias</a></li>
        <li><a href="/procedimentos">Procedimentos da loja</a> · <a href="/reembolsos">Reembolsos à equipe</a></li>
        ${canApproveAll ? html`<li><a href="/vagas">Vagas e candidatos</a> · <a href="/beneficios">Vale-transporte e vale-refeição</a> · <a href="/advertencias">Advertências e elogios</a> · <a href="/exames">Exames ocupacionais</a></li>` : ''}
        ${perms.seeLog ? html`<li><a href="/atividade">Registro de atividade</a></li>` : ''}
        ${owner ? html`<li><a href="/conta/exportar">Baixar todos os dados da conta (JSON)</a></li>` : ''}
      </ul>
    </aside>
  </div>`;
}

function plansPage({ account, plans, isOwner, billing, payments, limitHit, storesHit = false, stores = 1, error }) {
  const free = plans.gratis; const pro = plans.pro;
  const isPro = account.planId === 'pro';
  const users = (n) => (n === 1 ? 'Só o seu acesso' : `Até ${n} acessos, contando o seu`);
  const storesLine = (n) => (n === undefined || n === 1 ? 'Uma loja' : n == null ? 'Lojas sem limite' : `Até ${n} lojas (filiais)`);
  const pending = payments.find((p) => p.status === 'pendente');
  let action;
  if (!account.plansEnabled) action = html`<p class="mute">Os limites dos planos estão desligados neste servidor.</p>`;
  else if (!isOwner) action = html`<p class="mute">Só o dono da conta pode assinar ou renovar.</p>`;
  else {
    action = html`<form method="post" action="/planos/assinar"><button class="pri wide" type="submit">${isPro ? 'Renovar' : 'Assinar'} com Pix: ${R(pro.priceCents)}</button></form>
      <p class="hint">${isPro ? `Renovar soma mais ${pro.days} dias ao vencimento atual.` : `Cada pagamento libera ${pro.days} dias. Não há cobrança automática: perto do vencimento, aparece o aviso para renovar.`}</p>`;
  }
  return html`<div class="top"><div><h1>Planos</h1><p class="mute">Seu plano agora: <b>${planName(account)}</b>${isPro && account.daysLeft != null ? `, até ${fmtDate(account.sub.current_period_end)}` : ''}.</p></div></div>
  ${limitHit ? html`<p class="error" role="alert">Você usou as ${account.limits.quotesPerMonth} cotações do plano ${account.limits.label} deste mês. ${isPro ? 'Espere o mês que vem para criar mais.' : `Assine o ${pro.label} para criar mais, ou espere o mês que vem.`}</p>` : ''}
  ${storesHit ? html`<p class="error" role="alert">Esta loja passou do limite de lojas do plano ${account.limits.label}${stores > 1 ? ` (você tem ${stores})` : ''}. ${isPro ? 'Exclua uma loja sem cotações para liberar.' : `Assine o ${pro.label} para criar cotações em mais lojas.`}</p>` : ''}
  ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
  ${pending ? html`<p class="flash" role="status">Há um Pix gerado e ainda não pago. <a href="/planos/pagamento/${pending.id}">Ver o Pix</a></p>` : ''}
  <div class="plans">
    <div class="card plan${isPro ? '' : ' on'}"><h2>${free.label}</h2><p class="price">${R(0)}</p>
      <ul><li>${quotesText(free.quotesPerMonth)}</li><li>${users(free.users)}</li><li>${storesLine(free.stores)}</li><li>Histórico de preços e alerta de aumento</li></ul>
      ${!isPro && account.plansEnabled && free.quotesPerMonth != null ? html`<p class="mute">${account.used} de ${free.quotesPerMonth} usadas este mês.</p>` : ''}</div>
    <div class="card plan${isPro ? ' on' : ''}"><h2>${pro.label}</h2><p class="price">${R(pro.priceCents)} <small>por ${pro.days} dias</small></p>
      <ul><li>${quotesText(pro.quotesPerMonth)}</li><li>${users(pro.users)}</li><li>${storesLine(pro.stores)}</li><li>Histórico de preços e alerta de aumento</li></ul>
      ${isPro && account.plansEnabled && pro.quotesPerMonth != null ? html`<p class="mute">${account.used} de ${pro.quotesPerMonth} usadas este mês.</p>` : ''}
      ${action}
      ${billing ? html`<p class="hint">Pagamento por Pix (${billing}).</p>` : ''}</div>
  </div>
  ${payments.length ? html`<div class="card"><h2>Pagamentos</h2><div class="scroll"><table class="stack"><thead><tr><th>Data</th><th class="n">Valor</th><th>Situação</th></tr></thead>
    <tbody>${payments.map((p) => html`<tr><td data-l="Data"><a href="/planos/pagamento/${p.id}">${fmtDateTime(p.created_at)}</a></td><td class="n" data-l="Valor">${R(p.amount_cents)}</td>
      <td data-l="Situação">${{ pendente: 'Aguardando pagamento', paga: `Pago em ${fmtDateTime(p.paid_at)}`, expirada: 'Venceu sem pagamento' }[p.status]}</td></tr>`)}</tbody></table></div></div>` : ''}`;
}

function paymentPage({ payment: p, plan, account, secondsLeft = 0 }) {
  const head = html`<div class="top"><div><a class="lab" href="/planos">← Planos</a><h1>Pagar com Pix</h1>
    <p class="mute">Plano ${plan ? plan.label : p.plan} por ${p.days} dias: <b>${R(p.amount_cents)}</b></p></div></div>`;
  if (p.status === 'paga') {
    return html`${head}<div class="card empty"><h2>Pagamento recebido</h2>
      <p class="mute">Seu plano ${account.limits.label} vale até ${account.sub ? fmtDate(account.sub.current_period_end) : ''}.</p><a class="btn pri" href="/cotacoes">Voltar às cotações</a></div>`;
  }
  if (p.status === 'expirada') {
    return html`${head}<div class="card empty"><h2>Este Pix venceu</h2><p class="mute">Gere um novo para assinar.</p>
      <form method="post" action="/planos/assinar"><button class="pri" type="submit">Gerar novo Pix</button></form></div>`;
  }
  return html`${head}<div class="card pix" data-pix="/planos/pagamento/${p.id}/situacao" data-left="${secondsLeft}">
    ${p.qr_image ? html`<img class="qr" src="${p.qr_image}" alt="QR Code do Pix" width="240" height="240">` : ''}
    <div>
      <p class="timer" role="timer" aria-live="off" data-timer>Expira em ${clock(secondsLeft)}</p>
      <p>Abra o app do seu banco, escolha <b>Pix › Ler QR Code</b> ou <b>Pix copia e cola</b>.</p>
      <pre class="code">${p.copia_e_cola}</pre>
      <div class="acts"><button class="pri" type="button" data-copy="${p.copia_e_cola}">Copiar código Pix</button></div>
      <p class="wait" role="status" aria-live="polite"><span class="pulse" aria-hidden="true"></span> Aguardando a confirmação do banco…</p>
      <p class="hint">O plano libera sozinho assim que o banco confirma, e esta tela se atualiza. Não precisa fazer mais nada.</p>
      <noscript><p class="hint">Depois de pagar, recarregue esta página.</p></noscript>
    </div></div>`;
}

/** Segundos em "mm:ss" (ou "h:mm:ss" acima de uma hora). */
function clock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}

function roleSelect(name, value, { owner = false } = {}) {
  return html`<select name="${name}">${INVITE_ROLES.map((r) => html`<option value="${r}"${r === value ? html` selected` : ''}>${ROLE_LABEL[r]}</option>`)}${owner ? '' : ''}</select>`;
}
function storeSelect(name, value, stores) {
  return html`<select name="${name}"><option value="">Todas as lojas</option>${stores.map((st) => html`<option value="${st.id}"${st.id === value ? html` selected` : ''}>${st.name}</option>`)}</select>`;
}

function teamPage({ account, members, invites, baseUrl, shop, error, values = {}, stores = [], saved = null }) {
  const seats = account.limits.users;
  const multi = stores.length > 1;
  const storeName = (id) => (stores.find((st) => st.id === id) || {}).name;
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Equipe</h1>
    <p class="mute">Outras pessoas da loja entram com o próprio e-mail e senha. O papel define o que cada uma pode fazer.
    ${Number.isFinite(seats) ? `O plano ${planName(account)} permite ${plural(seats, 'acesso', 'acessos')}, contando o seu.` : ''}</p></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  <div class="grid2">
    <div class="card"><h2>Pessoas com acesso</h2>
      ${members.length ? members.map((m) => html`<div class="sup"><div class="t"><div><b>${m.name}</b><div class="mute small">${m.email}</div>
          <div class="small">${ROLE_LABEL[m.role] || m.role}${multi ? ` · ${m.store_id ? `só ${storeName(m.store_id) || 'uma loja'}` : 'todas as lojas'}` : ''}${m.totp_enabled_at ? ' · verificação em duas etapas ligada' : ''}</div></div>
        <form method="post" action="/equipe/${m.id}/remover" data-confirm="Tirar o acesso de ${m.name}?"><button class="sm ghost" type="submit">Remover</button></form></div>
        <details><summary>Mudar papel${multi ? ' ou loja' : ''}</summary>
          <form method="post" action="/equipe/${m.id}/papel" class="two tight">
            <label>Papel${roleSelect('role', m.role)}</label>
            ${multi ? html`<label>Loja${storeSelect('store_id', m.store_id, stores)}</label>` : ''}
            <button class="ghost" type="submit">Salvar</button>
          </form>
          <form method="post" action="/equipe/${m.id}/desconectar" data-confirm="Desconectar ${m.name} de todos os aparelhos? A pessoa precisa entrar de novo com a senha.">
            <button class="sm ghost" type="submit">Desconectar de todos os aparelhos</button></form>
          ${m.totp_enabled_at ? html`<form method="post" action="/equipe/${m.id}/duas-etapas" data-confirm="Desligar a verificação em duas etapas de ${m.name}? Use só se a pessoa perdeu o celular e os códigos de recuperação.">
            <button class="sm ghost" type="submit">Desligar a verificação em duas etapas</button></form>` : ''}</details></div>`)
        : html`<p class="mute">Só você por enquanto.</p>`}
      ${invites.length ? html`<h3>Convites esperando resposta</h3>${invites.map((i) => {
        const link = `${baseUrl}/convite/${i.token}`;
        const text = `Oi, ${i.name}! Criei um acesso para você no Cota Fácil da ${shop}. Entre por este link e crie sua senha: ${link}`;
        return html`<div class="sup"><div class="t"><div><b>${i.name}</b><div class="mute small">${i.email} · ${ROLE_LABEL[i.role] || 'Comprador'}${multi && i.store_id ? ` · só ${storeName(i.store_id) || 'uma loja'}` : ''}</div></div></div>
          <div class="link">${link}</div>
          <div class="acts"><button class="sm ghost" type="button" data-copy="${text}">Copiar convite</button>
            <form method="post" action="/equipe/convites/${i.id}/cancelar"><button class="sm ghost" type="submit">Cancelar</button></form></div></div>`;
      })}` : ''}
      <h3>O que cada papel faz</h3>
      <ul class="plain small">${INVITE_ROLES.map((r) => html`<li><b>${ROLE_LABEL[r]}:</b> ${ROLE_HELP[r]}</li>`)}
        <li><b>Dono:</b> tudo, mais equipe, lojas e plano.</li></ul>
    </div>
    <aside class="card"><h2>Chamar alguém</h2>
      ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
      <form method="post" action="/equipe/convites" class="stackform">
        <label>Nome<input name="name" required maxlength="80" value="${values.name || ''}"></label>
        <label>E-mail<input name="email" type="email" required maxlength="120" value="${values.email || ''}"></label>
        <label>Papel${roleSelect('role', values.role || 'comprador')}</label>
        ${multi ? html`<label>Loja${storeSelect('store_id', Number(values.store_id) || null, stores)}</label>` : ''}
        <button class="pri" type="submit">Gerar convite</button>
      </form>
      <p class="hint">O sistema gera um link para você mandar. Nada é enviado por aqui. O link vale 7 dias.</p>
      ${account.planId !== 'pro' && account.plansEnabled ? html`<p class="hint"><a href="/planos">Ver o plano ${account.proLabel || 'Pro'}</a> para ter mais acessos.</p>` : ''}
    </aside>
  </div>`;
}

function joinPage({ invite, error, name }) {
  return html`<div class="auth card"><h1>Entrar na equipe</h1>
    <p class="mute">${invite.shop_name} chamou você para usar o Cota Fácil${invite.role ? html` como <b>${ROLE_LABEL[invite.role] || invite.role}</b>` : ''}. Crie sua senha para entrar.</p>
    ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
    <form method="post" class="stackform">
      <label>Seu nome<input name="name" required maxlength="80" value="${name || invite.name}" autocomplete="name"></label>
      <label>E-mail<input value="${invite.email}" disabled></label>
      <label>Senha<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <p class="hint">Pelo menos 8 caracteres.</p>
      <button class="pri" type="submit">Criar acesso</button>
    </form></div>`;
}

function notFound() {
  return html`<div class="card empty"><h1>Página não encontrada</h1><p class="mute">O link pode estar errado ou a cotação foi excluída.</p></div>`;
}

/** Erro com código, para a pessoa informar e quem cuida do servidor achar no registro. */
function errorPage({ title, text, code = null }) {
  return html`<div class="card empty"><h1>${title}</h1><p class="mute">${text}</p>
    ${code ? html`<p>Código: <b>${code}</b></p>` : ''}<a class="btn" href="/">Ir para o início</a></div>`;
}

function profilePage({ user, error = null, saved = null, mailOn = false, waiting = null, newEmail = '' }) {
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Meus dados</h1></div></div>
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}${error ? errorBox(error) : ''}
  <div class="grid2"><div class="card"><h2>${user.owner_id ? 'Nome' : 'Nome e loja'}</h2>
    <form method="post" action="/conta/dados" class="stackform">
      <label>Seu nome<input name="name" required maxlength="80" value="${user.name}" autocomplete="name"></label>
      ${user.owner_id ? '' : html`<label>Nome da loja<input name="shop_name" required maxlength="80" value="${user.shop_name}"></label>
        <p class="hint">O nome da loja aparece no convite e no link dos fornecedores. Com mais de uma loja, vale o nome de cada uma, em <a href="/lojas">Lojas</a>.</p>`}
      <button class="pri" type="submit">Salvar</button></form></div>
  <aside class="card"><h2>E-mail</h2><p class="mute">Hoje você entra com <b>${user.email}</b>.</p>
    ${waiting ? html`<p class="flash">Esperando você abrir o link que mandamos para <b>${waiting}</b>.</p>` : ''}
    <form method="post" action="/conta/dados/email" class="stackform">
      <label>E-mail novo<input name="email" type="email" required maxlength="120" value="${newEmail}" autocomplete="email"></label>
      <label>Sua senha<input name="current" type="password" required autocomplete="current-password"></label>
      <button class="ghost" type="submit">Trocar e-mail</button></form>
    <p class="hint">${mailOn ? 'Mandamos um link para o e-mail novo. A troca só vale depois que você abrir o link.' : 'Confira bem o endereço: a troca vale na hora.'}</p>
    ${user.owner_id ? '' : html`<h2>Excluir a conta</h2><p class="mute">Apaga a loja e todos os dados, com 15 dias para desistir.</p><a class="btn sm ghost" href="/conta/excluir">Excluir a conta</a>`}</aside></div>`;
}

function passwordPage({ error = null, mailOn = false }) {
  return html`<div class="top"><div><a class="lab" href="/conta">← Conta</a><h1>Trocar senha</h1>
    <p class="mute">Os outros aparelhos onde você entrou serão desconectados.</p></div></div>
  <div class="card">${error ? errorBox(error) : ''}
    <form method="post" action="/conta/seguranca/senha" class="stackform">
      <label>Senha atual<input name="current" type="password" required autocomplete="current-password"></label>
      <label>Senha nova (pelo menos 8 caracteres)<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <label>Repita a senha nova<input name="password2" type="password" required minlength="8" autocomplete="new-password"></label>
      <button class="pri" type="submit">Trocar senha</button>
    </form>
    <p class="hint">Não lembra a senha atual? ${mailOn ? html`<a href="/esqueci-senha">Receba um link por e-mail</a> para criar outra.` : 'Peça para quem administra o Cota Fácil um link de nova senha.'}</p></div>`;
}

// ---------- Administração ----------

function backupStatus(b) {
  if (!b.enabled) return html`<span class="badge">Desligado</span> <span class="mute">BACKUP_KEEP está em 0 no servidor.</span>`;
  const last = b.last ? html`Última cópia: <b>${b.last.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}</b>
    (${(b.last.size / 1048576).toFixed(1).replace('.', ',')} MB). ${plural(b.count, 'cópia guardada', 'cópias guardadas')}, no máximo ${b.keep}.`
    : 'Nenhuma cópia ainda. A primeira sai um minuto depois de o sistema ligar.';
  return html`${b.error ? html`<span class="error">A última tentativa falhou: ${b.error}</span> ` : b.late ? html`<span class="error">A cópia diária está atrasada.</span> ` : ''}${last}`;
}

// Cópia fora do servidor: desligada, com erro ou com a data da última enviada.
function offsiteStatus(o) {
  if (!o) return html`<p class="hint">As cópias ficam só neste servidor. Para mandar uma cifrada para fora todo dia, preencha as variáveis BACKUP_S3_ no servidor.</p>`;
  const when = o.last ? html`Última cópia fora do servidor: <b>${o.last.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}</b>.`
    : 'Nenhuma cópia fora do servidor ainda.';
  return html`<p>${o.error ? html`<span class="error">Cópia fora do servidor com problema: ${o.error}</span> ` : o.late ? html`<span class="error">A cópia fora do servidor está atrasada.</span> ` : ''}${when}</p>`;
}

function adminNav(tab) {
  const t = (id, href, label) => html`<a href="${href}"${tab === id ? html` aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="tabs" aria-label="Administração">${t('inicio', '/admin', 'Início')}${t('lojas', '/admin/lojas', 'Lojas')}${t('config', '/admin/configuracoes', 'Configurações')}${t('legal', '/admin/privacidade', 'Privacidade')}</nav>`;
}

const limitText = (n) => (n == null ? 'sem limite' : plural(n, 'cotação', 'cotações'));

function billingStatus(efi) {
  if (efi.active) return html`<span class="badge ok">Ligada</span> ${efi.label}${efi.source === 'env' ? ' (pelo arquivo .env)' : ''}`;
  return html`<span class="badge">Desligada</span>${efi.error ? html` <span class="mute">${efi.error}</span>` : ''}`;
}

// Colunas com as contas novas de cada dia.
function signupChart(days) {
  const W = 640; const H = 160; const P = { l: 28, r: 8, t: 10, b: 24 };
  const max = Math.max(1, ...days.map((d) => d.n));
  const bw = (W - P.l - P.r) / days.length;
  const y = (n) => P.t + (1 - n / max) * (H - P.t - P.b);
  const label = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Contas novas por dia nos últimos 30 dias">
    <line class="axis" x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}"/>
    <text class="tick" x="${P.l - 6}" y="${y(max) + 4}" text-anchor="end">${max}</text>
    <text class="tick" x="${P.l - 6}" y="${H - P.b + 4}" text-anchor="end">0</text>
    ${days.map((d, i) => html`<rect class="col" x="${(P.l + i * bw + 2).toFixed(1)}" y="${y(d.n).toFixed(1)}" width="${Math.max(bw - 4, 1).toFixed(1)}" height="${(H - P.b - y(d.n)).toFixed(1)}"><title>${label(d.day)}: ${plural(d.n, 'conta nova', 'contas novas')}</title></rect>`)}
    <text class="tick" x="${P.l}" y="${H - 6}">${label(days[0].day)}</text>
    <text class="tick" x="${W - P.r}" y="${H - 6}" text-anchor="end">${label(days[days.length - 1].day)}</text>
  </svg></figure>`;
}

function mailStatus(mail) {
  if (mail.active) return html`<b>Ligado</b>, mandando como ${mail.from}${mail.source === 'env' ? ' (pelo arquivo .env)' : ''}.`;
  if (mail.error) return html`<b>Desligado:</b> ${mail.error}`;
  return html`<b>Desligado.</b> Sem e-mail, ninguém recebe link de nova senha nem confirma o e-mail no cadastro.`;
}

function adminHome({ conf, shops, pro, quotes, paid, efi, mail, days = [], proShops = [], pixPaid = [], allPaid = { n: 0, total: 0 }, unconfirmed = 0, backup = null, extra = '' }) {
  const { gratis: g, pro: p } = conf.plans;
  const newIn30 = days.reduce((a, d) => a + d.n, 0);
  return html`<div class="top"><div><h1>Administração</h1><p class="mute">Visão geral do Cota Fácil neste servidor.</p></div></div>
  ${adminNav('inicio')}
  <div class="kpis">
    <div class="card"><span class="lab">Lojas</span><b class="big">${shops}</b></div>
    <div class="card"><span class="lab">No plano ${p.label}</span><b class="big">${pro}</b></div>
    <div class="card"><span class="lab">Cotações criadas no mês</span><b class="big">${quotes}</b></div>
    <div class="card"><span class="lab">Recebido no mês</span><b class="big">${R(paid.total)}</b><span class="mute small">${plural(paid.n, 'pagamento', 'pagamentos')}</span></div>
  </div>
  <div class="grid2">
    <div class="card"><h2>Planos</h2>
      ${conf.plansEnabled ? '' : html`<p class="error">Os limites estão desligados: todas as lojas usam sem limite.</p>`}
      <ul class="plain">
        <li><b>${g.label}</b>: grátis, ${limitText(g.quotesPerMonth)} por mês, ${plural(g.users, 'acesso', 'acessos')}</li>
        <li><b>${p.label}</b>: ${R(p.priceCents)} a cada ${plural(p.days, 'dia', 'dias')}, ${limitText(p.quotesPerMonth)} por mês, ${plural(p.users, 'acesso', 'acessos')}</li>
      </ul>
      <a class="btn ghost" href="/admin/configuracoes">Mudar planos</a>
    </div>
    <aside class="card"><h2>Cobrança por Pix</h2><p>${billingStatus(efi)}</p>
      <a class="btn ghost" href="/admin/configuracoes#cobranca">Configurar</a>
      <h2>E-mail</h2><p>${mailStatus(mail)}</p>
      ${mail.active && unconfirmed ? html`<p class="mute">${plural(unconfirmed, 'loja ainda não confirmou', 'lojas ainda não confirmaram')} o e-mail.</p>` : ''}
      <a class="btn ghost" href="/admin/configuracoes#email">Configurar</a>
      ${backup ? html`<h2>Cópia de segurança</h2><p>${backupStatus(backup)}</p>
        ${offsiteStatus(backup.offsite)}` : ''}</aside>
  </div>
  ${extra}
  ${days.length ? html`<div class="card"><h2>Contas novas por dia</h2>
    <p class="mute">${plural(newIn30, 'loja nova', 'lojas novas')} nos últimos 30 dias.</p>${signupChart(days)}</div>` : ''}
  <div class="grid2">
    <div class="card"><h2>Pix recebidos</h2>
      <p class="mute">${plural(allPaid.n, 'pagamento', 'pagamentos')} desde o começo, somando ${R(allPaid.total)}.</p>
      ${pixPaid.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Data</th><th>Loja</th><th class="n">Valor</th></tr></thead>
        <tbody>${pixPaid.map((x) => html`<tr><td data-l="Data">${fmtDateTime(x.paid_at)}</td><td data-l="Loja">${x.shop_name}</td><td class="n" data-l="Valor">${R(x.amount_cents)}</td></tr>`)}</tbody></table></div>
        <p class="hint">Os 20 mais recentes.</p>` : html`<p class="mute">Nenhum Pix recebido ainda.</p>`}
    </div>
    <aside class="card"><h2>Lojas no ${p.label}</h2>
      ${proShops.length ? html`<ul class="plain">${proShops.map((x) => html`<li><b>${x.shop_name}</b> <span class="mute small">${x.current_period_end ? `até ${fmtDate(x.current_period_end)}` : 'sem vencimento'}</span></li>`)}</ul>`
        : html`<p class="mute">Nenhuma loja no ${p.label} agora.</p>`}
      <a class="btn ghost" href="/admin/lojas">Ver todas as lojas</a></aside>
  </div>`;
}

function planFields(conf, values) {
  // Com erro, o formulário volta com o que foi digitado; sem erro, com o que está valendo.
  const g = values ? (values.gratis || {}) : null;
  const p = values ? (values.pro || {}) : null;
  const cg = conf.plans.gratis; const cp = conf.plans.pro;
  const val = (raw, cur) => (values ? String(raw ?? '') : cur);
  const q = (n) => (n == null ? '' : String(n));
  const enabled = values ? (values.plans_enabled === 'on' || values.plans_enabled === 'true') : conf.plansEnabled;
  return html`
    <div class="plans">
      <fieldset class="card plan"><legend>Plano grátis</legend>
        <div class="stackform">
          <label>Nome<input name="gratis[label]" required maxlength="30" value="${val(g && g.label, cg.label)}"></label>
          <label>Cotações por mês<input name="gratis[quotes]" inputmode="numeric" pattern="[0-9]*" value="${val(g && g.quotes, q(cg.quotesPerMonth))}" placeholder="Sem limite"></label>
          <label>Acessos (contando o dono)<input name="gratis[users]" inputmode="numeric" pattern="[0-9]*" required value="${val(g && g.users, String(cg.users))}"></label>
          <label>Lojas (filiais)<input name="gratis[stores]" inputmode="numeric" pattern="[0-9]*" value="${val(g && g.stores, q(cg.stores))}" placeholder="Sem limite"></label>
        </div>
      </fieldset>
      <fieldset class="card plan"><legend>Plano pago</legend>
        <div class="stackform">
          <label>Nome<input name="pro[label]" required maxlength="30" value="${val(p && p.label, cp.label)}"></label>
          <div class="two">
            <label>Preço (R$)<input name="pro[price]" inputmode="decimal" required value="${val(p && p.price, centsToInput(cp.priceCents))}"></label>
            <label>Cada pagamento libera (dias)<input name="pro[days]" inputmode="numeric" pattern="[0-9]*" required value="${val(p && p.days, String(cp.days))}"></label>
          </div>
          <label>Cotações por mês<input name="pro[quotes]" inputmode="numeric" pattern="[0-9]*" value="${val(p && p.quotes, q(cp.quotesPerMonth))}" placeholder="Sem limite"></label>
          <label>Acessos (contando o dono)<input name="pro[users]" inputmode="numeric" pattern="[0-9]*" required value="${val(p && p.users, String(cp.users))}"></label>
          <label>Lojas (filiais)<input name="pro[stores]" inputmode="numeric" pattern="[0-9]*" value="${val(p && p.stores, q(cp.stores))}" placeholder="Sem limite"></label>
        </div>
      </fieldset>
    </div>
    <div class="two">
      <label>Avisar para renovar quantos dias antes<input name="renew_days" inputmode="numeric" pattern="[0-9]*" required value="${val(values && values.renew_days, String(conf.renewWindowDays))}"></label>
      <label>Validade do Pix gerado (minutos)<input name="charge_minutes" inputmode="numeric" pattern="[0-9]*" required value="${val(values && values.charge_minutes, String(conf.chargeMinutes))}"></label>
    </div>
    <label class="check"><input type="checkbox" name="plans_enabled"${enabled ? html` checked` : ''}> Aplicar os limites dos planos (desmarcado, todas as lojas usam sem limite)</label>`;
}

function mailSection({ mail, adminEmail, mailError, mailResult, mailValues }) {
  const val = (k, d) => (mailValues && mailValues[k] != null ? mailValues[k] : d);
  const sec = val('security', mail.security);
  const mode = val('mode', mail.mode);
  return html`<section class="card" id="email"><h2>E-mail</h2>
    <p>${mailStatus(mail)}</p>
    <p class="mute">O sistema usa este e-mail para mandar o link de nova senha e o link de confirmação de quem cria conta.
      Funciona com qualquer serviço que ofereça SMTP: o Gmail (com uma senha de app), o Outlook, o e-mail do seu domínio ou serviços como Brevo e Amazon SES.</p>
    ${mail.source === 'env' ? html`<p class="mute">Hoje o e-mail vem do arquivo .env do servidor. Se salvar aqui, passa a valer o que estiver nesta tela.</p>` : ''}
    ${mailError ? html`<p class="error" role="alert">${mailError}</p>` : ''}
    ${mailResult ? html`<p class="flash" role="status">${mailResult}</p>` : ''}
    <form method="post" action="/admin/configuracoes/email" class="stackform" autocomplete="off">
      <div class="two">
        <label>Envio de e-mail<select name="mode">
          <option value="nenhum"${mode !== 'smtp' ? html` selected` : ''}>Desligado</option>
          <option value="smtp"${mode === 'smtp' ? html` selected` : ''}>Ligado (SMTP)</option></select></label>
        <label>Remetente<input name="from" maxlength="200" value="${val('from', mail.from)}" placeholder="Cota Fácil &lt;nao-responda@seudominio.com.br&gt;" spellcheck="false"></label>
      </div>
      <div class="two">
        <label>Servidor SMTP<input name="host" maxlength="200" value="${val('host', mail.host)}" placeholder="smtp.gmail.com" spellcheck="false"></label>
        <div class="two tight">
          <label>Segurança<select name="security">
            <option value="ssl"${sec === 'ssl' ? html` selected` : ''}>SSL (porta 465)</option>
            <option value="starttls"${sec === 'starttls' ? html` selected` : ''}>STARTTLS (porta 587)</option>
            <option value="nenhuma"${sec === 'nenhuma' ? html` selected` : ''}>Nenhuma</option></select></label>
          <label>Porta<input name="port" inputmode="numeric" maxlength="5" value="${val('port', mail.port)}"></label>
        </div>
      </div>
      <div class="two">
        <label>Usuário<input name="user" maxlength="200" value="${val('user', mail.user)}" autocomplete="off" spellcheck="false"></label>
        <label>Senha<input name="pass" type="password" autocomplete="new-password" placeholder="${mail.hasPass ? '•••••• (gravada; deixe em branco para manter)' : ''}"></label>
      </div>
      <p class="hint">No Gmail, use smtp.gmail.com, SSL na porta 465, o seu e-mail como usuário e uma senha de app (não a senha normal da conta).
        A senha fica guardada cifrada e nunca aparece de volta nesta tela.</p>
      <div class="acts"><button class="pri" type="submit">Salvar e-mail</button></div>
    </form>
    <div class="acts end">
      <form method="post" action="/admin/configuracoes/email/testar"><button class="ghost" type="submit">Mandar um e-mail de teste para ${adminEmail}</button></form>
      ${mail.saved ? html`<form method="post" action="/admin/configuracoes/email/apagar" data-confirm="Apagar o e-mail gravado por esta tela?"><button class="sm ghost danger" type="submit">Apagar e-mail</button></form>` : ''}
    </div>
  </section>`;
}

function adminSettings({
  conf, efi, webhookUrl, saved, planError, planValues, pixError, pixResult, mail, adminEmail, mailError, mailResult, mailValues,
}) {
  const secretField = (name, label, has, type = 'password') => html`<label>${label}
    <input name="${name}" type="${type}" autocomplete="off" spellcheck="false" placeholder="${has ? '•••••• (gravado; deixe em branco para manter)' : ''}"></label>`;
  return html`<div class="top"><div><h1>Configurações</h1><p class="mute">O que mudar aqui vale na hora, sem reiniciar o servidor.</p></div></div>
  ${adminNav('config')}
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}

  <section class="card" id="planos"><h2>Planos</h2>
    <p class="mute">${conf.savedAt ? `Salvos aqui em ${fmtDateTime(conf.savedAt)}.` : 'Ainda valem os valores do arquivo .env do servidor. Ao salvar, passam a valer os desta tela.'}
      Cotações por mês em branco quer dizer sem limite. Quem já pagou mantém os dias que comprou; o novo preço vale para os próximos pagamentos.</p>
    ${planError ? html`<p class="error" role="alert">${planError}</p>` : ''}
    <form method="post" action="/admin/configuracoes/planos" class="stackform">
      ${planFields(conf, planValues)}
      <div class="acts"><button class="pri" type="submit">Salvar planos</button></div>
    </form>
    ${conf.savedAt ? html`<form method="post" action="/admin/configuracoes/planos/padrao" data-confirm="Voltar os planos aos valores do arquivo .env?" class="acts end">
      <button class="sm ghost" type="submit">Voltar aos valores do .env</button></form>` : ''}
  </section>

  <section class="card" id="cobranca"><h2>Cobrança por Pix (Efí)</h2>
    <p>${billingStatus(efi)}</p>
    ${efi.source === 'env' ? html`<p class="mute">Hoje a cobrança vem do arquivo .env do servidor. Se salvar aqui, passa a valer o que estiver nesta tela.</p>` : ''}
    ${pixError ? html`<p class="error" role="alert">${pixError}</p>` : ''}
    ${pixResult ? html`<p class="flash" role="status">${pixResult}</p>` : ''}
    <form method="post" action="/admin/configuracoes/pix" class="stackform" autocomplete="off">
      <div class="two">
        <label>Cobrança<select name="mode">
          <option value="nenhum"${efi.mode !== 'efi' ? html` selected` : ''}>Desligada</option>
          <option value="efi"${efi.mode === 'efi' ? html` selected` : ''}>Pix pela Efí</option></select></label>
        <label>Ambiente<select name="ambiente">
          <option value="homologacao"${efi.sandbox ? html` selected` : ''}>Homologação (testes, sem dinheiro de verdade)</option>
          <option value="producao"${efi.sandbox ? '' : html` selected`}>Produção</option></select></label>
      </div>
      <p class="hint">Credenciais e certificado são diferentes em cada ambiente. Ao trocar de ambiente, os gravados são apagados.</p>
      <div class="two">
        ${secretField('client_id', 'Client ID', efi.has.clientId)}
        ${secretField('client_secret', 'Client Secret', efi.has.clientSecret)}
      </div>
      <div class="two">
        <label>Certificado .p12
          <input type="file" accept=".p12,.pfx" data-b64="cert" data-name="cert_name">
          <input type="hidden" name="cert"><input type="hidden" name="cert_name">
          <small class="mute">${efi.has.cert ? `Já enviado${efi.certName ? `: ${efi.certName}` : ''}. Escolha outro só para trocar.` : 'Baixe na Efí, em API > Aplicações, e escolha o arquivo aqui.'}</small>
        </label>
        ${secretField('cert_password', 'Senha do certificado (se tiver)', efi.has.certPassword)}
      </div>
      <div class="two">
        <label>Chave Pix que recebe<input name="pix_key" maxlength="77" value="${efi.pixKey}" spellcheck="false"></label>
        <label>Só aceitar aviso destes IPs (opcional)<input name="webhook_ips" value="${efi.webhookIps}" placeholder="34.193.116.226"></label>
      </div>
      <p class="hint">Endereço do aviso de pagamento: <code>${webhookUrl}</code>. O botão Testar cadastra esse endereço na Efí com a senha de segurança, que o sistema gera e guarda sozinho.</p>
      <p class="hint">Os segredos ficam guardados cifrados e nunca aparecem de volta nesta tela.</p>
      <div class="acts"><button class="pri" type="submit">Salvar cobrança</button></div>
    </form>
    <div class="acts end">
      <form method="post" action="/admin/configuracoes/pix/testar"><button class="ghost" type="submit">Testar na Efí e cadastrar o aviso</button></form>
      ${efi.saved ? html`<form method="post" action="/admin/configuracoes/pix/apagar" data-confirm="Apagar as credenciais da Efí gravadas por esta tela?"><button class="sm ghost danger" type="submit">Apagar credenciais</button></form>` : ''}
    </div>
  </section>
  ${mail ? mailSection({ mail, adminEmail, mailError, mailResult, mailValues }) : ''}`;
}

function resetLinkBox({ shop, link }) {
  const text = `Olá, ${shop.name}! Para criar uma nova senha no Cota Fácil, abra este link (vale 24 horas): ${link}`;
  return html`<div class="card" role="status"><h2>Link de nova senha para ${shop.shop_name}</h2>
    <p class="link">${link}</p>
    <div class="acts"><button class="sm" type="button" data-copy="${text}">Copiar mensagem</button>
      <a class="btn sm ghost" href="${waLink('', text)}" target="_blank" rel="noopener">Abrir no WhatsApp</a></div>
    <p class="hint">O link vale 24 horas e só pode ser usado uma vez. Nada é enviado por aqui: você manda a mensagem.</p></div>`;
}

function adminShops({ shops, q = '', pager = null, plans, saved, mailOn = false, resetLink = null }) {
  const rows = shops.map((s) => {
    const label = plans[s.planId] ? plans[s.planId].label : s.planId;
    const until = s.planId === 'pro' && s.sub ? (s.sub.current_period_end ? `até ${fmtDate(s.sub.current_period_end)}` : 'sem vencimento') : '';
    return html`<tr>
      <td data-l="Loja"><b>${s.shop_name}</b><br><span class="mute small">${s.name} · ${s.email}</span>
        ${s.email_confirmed_at ? '' : html`<br><span class="badge">e-mail não confirmado</span>`}
        ${s.totp_enabled_at ? html`<br><span class="badge ok">duas etapas</span>` : ''}${s.delete_on ? html`<br><span class="badge warn">exclusão em ${fmtDate(s.delete_on)}</span>` : ''}
        <div class="acts">
          <form method="post" action="/admin/lojas/${s.id}/senha"><button class="sm ghost" type="submit">Link de nova senha</button></form>
          ${s.email_confirmed_at ? '' : html`<form method="post" action="/admin/lojas/${s.id}/confirmar-email"><button class="sm ghost" type="submit">Marcar e-mail como confirmado</button></form>`}
          ${s.totp_enabled_at ? html`<form method="post" action="/admin/lojas/${s.id}/duas-etapas" data-confirm="Desligar a verificação em duas etapas de ${s.shop_name}? Confirme antes que é mesmo o dono quem está pedindo."><button class="sm ghost" type="submit">Desligar duas etapas</button></form>` : ''}
        </div></td>
      <td data-l="Plano">${label} <span class="mute small">${until}</span></td>
      <td class="n" data-l="Cotações no mês">${s.quotes || 0}</td>
      <td class="n" data-l="Acessos">${s.members + 1}</td>
      <td data-l="Mudar plano"><div class="acts">
        <form method="post" action="/admin/lojas/${s.id}/plano" class="acts"><input type="hidden" name="acao" value="pro_dias">
          <input name="dias" inputmode="numeric" pattern="[0-9]*" value="30" class="days" aria-label="Dias de ${plans.pro.label} para ${s.shop_name}">
          <button class="sm" type="submit">Dar dias de ${plans.pro.label}</button></form>
        <form method="post" action="/admin/lojas/${s.id}/plano"><input type="hidden" name="acao" value="pro_sem_fim"><button class="sm ghost" type="submit">${plans.pro.label} sem vencimento</button></form>
        <form method="post" action="/admin/lojas/${s.id}/plano" data-confirm="Voltar ${s.shop_name} para o plano ${plans.gratis.label}?"><input type="hidden" name="acao" value="gratis"><button class="sm ghost" type="submit">Voltar ao ${plans.gratis.label}</button></form>
      </div></td></tr>`;
  });
  return html`<div class="top"><div><h1>Lojas</h1><p class="mute">Mude o plano de uma loja na mão, sem pagamento (cortesia, teste ou acerto).</p></div></div>
  ${adminNav('lojas')}
  ${saved ? html`<p class="flash" role="status">${saved}</p>` : ''}
  ${resetLink ? resetLinkBox(resetLink) : ''}
  ${mailOn ? '' : html`<p class="hint">O envio de e-mail está desligado. Quem esqueceu a senha pede ajuda a você, e você manda o link de nova senha.</p>`}
  <div class="card">${searchBar({ action: '/admin/lojas', q, label: 'Buscar loja, pessoa ou e-mail' })}
    ${shops.length ? '' : html`<p class="mute">Nenhuma loja encontrada.</p>`}
    <div class="scroll"><table class="stack"><thead><tr><th>Loja</th><th>Plano</th><th class="n">Cotações no mês</th><th class="n">Acessos</th><th>Mudar plano</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    ${pagerNav(pager, (n) => href('/admin/lojas', { q, pagina: n }))}
    <p class="hint">Dar dias soma ao vencimento atual (ou conta de hoje, se já venceu).</p></div>`;
}

module.exports = {
  ratingText, brDay,
  ...require('./account'),
  ...require('./products'),
  errorBox,
  authPage, quotesList, quoteHeader, quoteEdit, comparison, orders, printOrder, supplierForm, suppliersBook, notFound, errorPage, passwordPage, profilePage,
  historyIndex, historyItem, accountPage, plansPage, paymentPage, teamPage, joinPage, adminHome, adminSettings, adminShops,
};
