'use strict';
// Vigésima quinta rodada: lembretes do dia.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, quoteWithAnswers } = require('./helpers');

const signup = (req, email = 'ana@exemplo.com') => req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: 'Mercadinho', email, password: 'senha-boa-1' } });
const section = (text, title) => (text.split(`<h2>${title}</h2>`)[1] || '').split('</ul>')[0];

test('lembretes do dia: separa por prazo, abre o WhatsApp, anota quem foi lembrado e volta no dia seguinte', async () => {
  // Meio-dia em São Paulo.
  let now = new Date('2026-03-10T15:00:00Z');
  const t = await startApp({ plansEnabled: false, now: () => now });
  try {
    const { db, req } = t;
    await signup(req);
    const make = async (title, deadline, created = '2026-03-10 10:00:00') => {
      const { quoteId } = await quoteWithAnswers(t, req, { title, items: [['Café', '2', 'pacote']], answers: [{ supplier: `F ${title}`, prices: ['5'] }] });
      db.prepare('UPDATE invites SET responded_at = NULL WHERE quote_id = ?').run(quoteId);
      db.prepare('UPDATE quotes SET deadline_at = ?, created_at = ? WHERE id = ?').run(deadline, created, quoteId);
      return db.prepare('SELECT id FROM invites WHERE quote_id = ?').get(quoteId).id;
    };
    // 02:00 UTC do dia 11 ainda é dia 10 em São Paulo.
    const hoje = await make('Hoje', '2026-03-11 02:00:00');
    await make('Amanha', '2026-03-11 21:00:00');
    await make('Longe', '2026-03-20 21:00:00');
    await make('Vencida', '2026-03-10 14:00:00');
    await make('Nova', null);
    await make('Antiga', null, '2026-03-08 10:00:00');
    const respondeu = await make('Respondeu', '2026-03-10 21:00:00');
    db.prepare("UPDATE invites SET responded_at = datetime('now'), seen_at = datetime('now') WHERE id = ?").run(respondeu);
    const recusou = await make('Recusou', '2026-03-10 21:00:00');
    db.prepare("UPDATE invites SET declined_at = datetime('now') WHERE id = ?").run(recusou);
    db.prepare("UPDATE suppliers SET phone = '(11) 98765-4321' WHERE name = 'F Hoje'").run();

    let page = (await req('/lembretes')).text;
    assert.match(page, /3 fornecedores para lembrar/);
    assert.match(section(page, 'O prazo termina hoje'), /F Hoje/);
    assert.match(section(page, 'O prazo termina amanhã'), /F Amanha/);
    assert.match(section(page, 'Sem prazo, esperando há 2 dias ou mais'), /F Antiga/);
    for (const no of ['F Longe', 'F Vencida', 'F Nova', 'F Respondeu', 'F Recusou']) assert.ok(!page.includes(no), no);
    assert.match((await req('/hoje')).text, /Fornecedores para lembrar<\/b><\/a><span class="badge">3</);

    const count = () => db.prepare('SELECT COUNT(*) AS c FROM invite_reminders').get().c;
    const go = (id, r = req) => r(`/lembretes/${id}/whatsapp`);
    const { location } = await go(hoje);
    assert.match(location, /^https:\/\/wa\.me\/5511987654321\?text=/);
    const text = decodeURIComponent(location.split('text=')[1]);
    assert.match(text, /Olá, F Hoje! Passando para lembrar da cotação “Hoje” do Mercadinho/);
    assert.ok(text.includes(`/c/${db.prepare('SELECT token FROM invites WHERE id = ?').get(hoje).token}`));
    await go(hoje);
    assert.equal(count(), 1, 'dois toques seguidos contam como um');
    page = (await req('/lembretes')).text;
    assert.match(page, /2 fornecedores para lembrar/);
    assert.match(section(page, 'Já lembrados hoje'), /F Hoje[\s\S]*por Ana[\s\S]*Lembrar de novo/);
    assert.match((await req(`/cotacoes/${db.prepare("SELECT id FROM quotes WHERE title = 'Hoje'").get().id}`)).text, /Lembrado em 10\/03\/2026/);

    assert.equal((await go(respondeu)).location, '/lembretes?ok=fechado');
    assert.equal((await go(9999)).status, 404);
    // Outra loja não alcança; quem só lê abre o WhatsApp, mas não anota.
    const other = t.browser();
    await signup(other, 'bia@exemplo.com');
    assert.equal((await go(hoje, other)).status, 404);
    db.prepare("UPDATE users SET owner_id = 1, role = 'leitura' WHERE email = 'bia@exemplo.com'").run();
    now = new Date('2026-03-10T16:00:00Z');
    assert.match((await go(hoje, other)).location, /wa\.me/);
    assert.equal(count(), 1);

    // No dia seguinte, quem foi lembrado e não respondeu volta para a lista, se o prazo ainda vale.
    db.prepare("UPDATE quotes SET deadline_at = '2026-03-11 21:00:00' WHERE title = 'Hoje'").run();
    now = new Date('2026-03-11T12:00:00Z');
    page = (await req('/lembretes')).text;
    assert.match(section(page, 'O prazo termina hoje'), /F Hoje[\s\S]*lembrado em 10\/03\/2026/);
    assert.doesNotMatch(page, /Já lembrados hoje/);
  } finally { await t.close(); }
});
