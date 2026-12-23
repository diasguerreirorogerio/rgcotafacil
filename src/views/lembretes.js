'use strict';

const { html } = require('./html');
const { fmtDateTime, plural } = require('./helpers');
const { phoneLooksWrong } = require('../core/whatsapp');

function remindersPage({ hoje, amanha, semPrazo, feitos, waitDays, notice }) {
  const todo = hoje.length + amanha.length + semPrazo.length;
  const row = (r, again) => html`<li class="qrow"><b>${r.name}</b>
    <span class="mute"><a href="/cotacoes/${r.quote_id}">${r.title}</a>${r.store ? ` · ${r.store}` : ''}${r.deadline ? ` · fecha ${r.deadline}` : ''}
      <br>${r.opened_at ? `Abriu o link em ${fmtDateTime(r.opened_at)}` : 'Ainda não abriu o link'}${r.reminded_at ? ` · lembrado em ${fmtDateTime(r.reminded_at)}${r.reminded_by ? ` por ${r.reminded_by}` : ''}` : ''}
      ${!r.phone ? html`<br>Sem WhatsApp no cadastro: você escolhe o contato.` : phoneLooksWrong(r.phone) ? html`<br><span class="up">Confira o número: parece faltar o DDD ou algum dígito.</span>` : ''}</span>
    <a class="btn sm${again ? ' ghost' : ''}" href="/lembretes/${r.id}/whatsapp" target="_blank" rel="noopener" data-remind aria-label="Lembrar ${r.name} pelo WhatsApp">${again ? 'Lembrar de novo' : 'Lembrar'}</a></li>`;
  const card = (title, rows, again = false) => (rows.length ? html`<div class="card"><h2>${title}</h2><ul class="qlist">${rows.map((r) => row(r, again))}</ul></div>` : '');
  return html`<div class="top"><div><a class="lab" href="/cotacoes">← Cotações</a><h1>Lembretes do dia</h1>
    <p class="mute">Quem ainda não respondeu e está com o prazo acabando. Cada toque abre o WhatsApp com o texto pronto; quem envia é você.</p></div></div>
  ${notice ? html`<p class="flash" role="status">${notice}</p>` : ''}
  ${todo ? html`<p><b>${plural(todo, 'fornecedor para lembrar', 'fornecedores para lembrar')}</b></p>`
    : html`<div class="card"><div class="empty"><h2>Ninguém para lembrar agora</h2>
      <p class="mute">Aqui aparecem os fornecedores sem resposta quando o prazo termina hoje ou amanhã, ou depois de ${waitDays} dias, se a cotação não tem prazo.</p></div></div>`}
  ${card('O prazo termina hoje', hoje)}${card('O prazo termina amanhã', amanha)}
  ${card(`Sem prazo, esperando há ${waitDays} dias ou mais`, semPrazo)}${card('Já lembrados hoje', feitos, true)}`;
}

module.exports = { remindersPage };
