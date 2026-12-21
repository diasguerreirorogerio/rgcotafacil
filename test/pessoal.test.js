'use strict';
// Vigésima primeira rodada, pelo servidor de verdade: achados e perdidos, sorteios, reuniões, vagas e candidatos, caixa de
// ideias, procedimentos, vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e reembolsos. No fim,
// a migração 28 num banco da versão anterior (27) e as telas novas num banco que veio dela.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers');
const { openDb, MIGRATIONS } = require('../src/db');

const signup = async (req, email = 'ana@exemplo.com', shop = 'Mercadinho São Jorge') => {
  const r = await req('/cadastro', { method: 'POST', form: { name: 'Ana', shop_name: shop, email, password: 'senha-forte-1' } });
  await req('/cotacoes');
  return r;
};
const clockAt = (iso) => { const d = new Date(iso); return () => d; };
// 21/12/2026, segunda-feira, meio-dia em Brasília.
const NOW = '2026-12-21T15:00:00Z';
const did = (t, action) => !!t.db.prepare('SELECT 1 FROM activity WHERE action = ?').get(action);
const start = (extra = {}) => startApp({ plansEnabled: false, now: clockAt(NOW), ...extra });
async function teamMember(t, { name, email, role }) {
  let r = await t.req('/equipe/convites', { method: 'POST', form: { name, email, role, store_id: '' } });
  assert.equal(r.location, '/equipe');
  const token = t.db.prepare('SELECT token FROM team_invites WHERE email = ?').get(email).token;
  const b = t.browser();
  r = await b(`/convite/${token}`, { method: 'POST', form: { name, password: 'senha-da-pessoa' } });
  assert.equal(r.location, '/cotacoes');
  return b;
}

test('achados e perdidos: anota, devolve, passa do prazo, dá destino e só leitura não mexe', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await t.req('/achados');
    assert.match(r.text, /Nenhum objeto guardado/);
    for (const form of [{ description: '' }, { description: 'X', found_on: '2026-12-25' }, { description: 'X', found_on: '2026-09-01' }]) {
      r = await t.req('/achados', { method: 'POST', form });
      assert.equal(r.location, '/achados?erro=1', JSON.stringify(form));
    }
    r = await buyer('/achados', { method: 'POST', form: { description: 'Guarda-chuva preto', place: 'Caixa 2', kept_where: 'Gaveta', found_on: '2026-12-15' } });
    assert.equal(r.location, '/achados?ok=salvo');
    await t.req('/achados', { method: 'POST', form: { description: 'Carteira marrom', found_on: '2026-11-10' } });
    r = await reader('/achados', { method: 'POST', form: { description: 'Chave' } });
    assert.equal(r.status, 403);
    const [umbrella, wallet] = t.db.prepare('SELECT id FROM lost_items ORDER BY id').all().map((x) => x.id);
    r = await t.req('/achados');
    assert.match(r.text, /Guarda-chuva preto/);
    assert.match(r.text, /faltam 24 dias/);
    assert.match(r.text, /1 passou do prazo/);
    r = await t.req('/hoje');
    assert.match(r.text, /Achados e perdidos que passaram do prazo de guarda/);
    r = await buyer(`/achados/${umbrella}/devolver`, { method: 'POST', form: { returned_to: '' } });
    assert.equal(r.location, '/achados?erro=devolver');
    r = await buyer(`/achados/${umbrella}/devolver`, { method: 'POST', form: { returned_to: 'Dona Rosa' } });
    assert.equal(r.location, '/achados?ok=devolvido');
    r = await buyer(`/achados/${wallet}/destino`, { method: 'POST', form: { outcome: 'doado' } });
    assert.equal(r.status, 403, 'só quem aprova dá destino');
    r = await t.req(`/achados/${wallet}/destino`, { method: 'POST', form: { outcome: 'xx' } });
    assert.equal(r.location, '/achados?erro=destino');
    r = await t.req(`/achados/${wallet}/destino`, { method: 'POST', form: { outcome: 'policia' } });
    assert.equal(r.location, '/achados?ok=destino');
    r = await t.req(`/achados/${wallet}/devolver`, { method: 'POST', form: { returned_to: 'X' } });
    assert.equal(r.status, 404, 'o que já teve destino não volta');
    r = await t.req('/achados');
    assert.match(r.text, /devolvido para Dona Rosa em 21\/12\/2026/);
    assert.match(r.text, /entregue à polícia em 21\/12\/2026/);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Achados e perdidos que passaram/);
    await t.req(`/achados/${wallet}/apagar`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM lost_items').get().c, 1);
    assert.ok(did(t, 'achado') && did(t, 'achado_devolvido') && did(t, 'achado_destino') && did(t, 'achado_apagado'));
  } finally { await t.close(); }
});

test('sorteios: cupons por valor, só entra no período, sorteia no dia, não retirou, sorteia outro e entrega', async () => {
  const picks = [3, 0];
  const t = await start({ randomInt: (n) => { const v = picks.shift(); assert.ok(v < n); return v; } });
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    for (const form of [{ title: '', prize: 'x', draw_on: '2026-12-24' }, { title: 'X', prize: '', draw_on: '2026-12-24' }, { title: 'X', prize: 'Y', draw_on: '2026-12-20' },
      { title: 'X', prize: 'Y', draw_on: '2026-12-24', per_coupon: '0' }]) {
      const r = await t.req('/sorteios', { method: 'POST', form });
      assert.equal(r.location, '/sorteios?erro=1', JSON.stringify(form));
    }
    let r = await buyer('/sorteios', { method: 'POST', form: { title: 'X', prize: 'Y', draw_on: '2026-12-24' } });
    assert.equal(r.status, 403);
    // Sorteio de hoje, com início no dia 1: dá para anotar e sortear hoje.
    r = await t.req('/sorteios', { method: 'POST', form: { title: 'Natal premiado', prize: 'Cesta de Natal', per_coupon: '50,00', starts_on: '2026-12-01', draw_on: '2026-12-21', rules: 'Um cupom a cada R$ 50.' } });
    const rid = t.db.prepare('SELECT id FROM raffles').get().id;
    assert.equal(r.location, `/sorteios/${rid}?ok=salvo`);
    r = await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Dona Rosa', phone: '(11) 98888-7777', purchase: '120,00' } });
    assert.equal(r.location, `/sorteios/${rid}?ok=participante`);
    r = await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Seu Zé', purchase: '30,00' } });
    assert.equal(r.location, `/sorteios/${rid}?erro=pouco`);
    r = await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Seu Zé' } });
    assert.equal(r.location, `/sorteios/${rid}?erro=participante`);
    await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Seu Zé', purchase: '150,00' } });
    await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Bia', purchase: '60,00' } });
    const [rosa, ze, bia] = t.db.prepare('SELECT id, coupons FROM raffle_entries ORDER BY id').all();
    assert.deepEqual([rosa.coupons, ze.coupons, bia.coupons], [2, 3, 1]);
    r = await buyer(`/sorteios/participantes/${bia.id}/cancelar`, { method: 'POST', form: {} });
    assert.equal(r.status, 403);
    await t.req(`/sorteios/participantes/${bia.id}/cancelar`, { method: 'POST', form: {} });
    r = await t.req(`/sorteios/${rid}`);
    assert.match(r.text, /<b>2<\/b><span>participantes/);
    assert.match(r.text, /<b>5<\/b><span>cupons/);
    assert.match(r.text, /3 a 5/);
    r = await buyer(`/sorteios/${rid}`);
    assert.doesNotMatch(r.text, /98888-7777/, 'só quem aprova vê o telefone');
    r = await t.req('/hoje');
    assert.match(r.text, /Sorteios no dia ou passados sem ganhador/);
    r = await buyer(`/sorteios/${rid}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.status, 403);
    // Número 3 (de 0 a 4) é o 4º cupom: Seu Zé (cupons 3 a 5).
    r = await t.req(`/sorteios/${rid}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${rid}?ok=sorteado`);
    r = await t.req(`/sorteios/${rid}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${rid}?erro=ja`);
    r = await t.req(`/sorteios/${rid}`);
    assert.match(r.text, /Ganhador: Seu Zé/);
    assert.match(r.text, /Cupom nº <b>4<\/b> de 5/);
    assert.match(r.text, /Olá, Seu Zé! Aqui é da Mercadinho São Jorge/);
    r = await buyer(`/sorteios/${rid}/participantes`, { method: 'POST', form: { customer: 'Atrasado', purchase: '100' } });
    assert.equal(r.location, `/sorteios/${rid}?erro=encerrado`, 'depois do sorteio não entra mais ninguém');
    // Seu Zé não retirou: o novo sorteio é só entre os 2 cupons da Dona Rosa.
    await t.req(`/sorteios/${rid}/nao-retirou`, { method: 'POST', form: {} });
    r = await t.req(`/sorteios/${rid}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${rid}?ok=sorteado`);
    r = await t.req(`/sorteios/${rid}`);
    assert.match(r.text, /Ganhador: Dona Rosa/);
    assert.match(r.text, /https:\/\/wa\.me\/5511988887777\?text=/);
    assert.match(r.text, /Seu Zé · não retirou/);
    r = await t.req(`/sorteios/${rid}/entregue`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${rid}?ok=entregue`);
    r = await t.req(`/sorteios/${rid}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${rid}?erro=encerrado`);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Sorteios no dia ou passados/);
    // Sorteio futuro: ainda não sorteia.
    await t.req('/sorteios', { method: 'POST', form: { title: 'Ano novo', prize: 'Vale-compras', draw_on: '2026-12-31' } });
    const later = t.db.prepare("SELECT id FROM raffles WHERE title = 'Ano novo'").get().id;
    await t.req(`/sorteios/${later}/participantes`, { method: 'POST', form: { customer: 'Rui' } });
    assert.equal(t.db.prepare('SELECT coupons FROM raffle_entries WHERE raffle_id = ?').get(later).coupons, 1, 'sem valor por cupom, um cupom');
    r = await t.req(`/sorteios/${later}/sortear`, { method: 'POST', form: {} });
    assert.equal(r.location, `/sorteios/${later}?erro=cedo`);
    await t.req(`/sorteios/${later}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/sorteios');
    assert.doesNotMatch(r.text, /Ano novo/);
    assert.ok(did(t, 'sorteio_feito') && did(t, 'sorteio_nao_retirou') && did(t, 'sorteio_entregue'));
  } finally { await t.close(); }
});

test('reuniões: anota com ata, tarefas com prazo, atrasada em Hoje, feita, reabre e texto para a equipe', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    let r = await t.req('/reunioes', { method: 'POST', form: { title: '' } });
    assert.equal(r.location, '/reunioes?erro=1');
    r = await reader('/reunioes', { method: 'POST', form: { title: 'X' } });
    assert.equal(r.status, 403);
    r = await t.req('/reunioes', { method: 'POST', form: { title: 'Reunião de dezembro', held_on: '2026-12-18', attendees: 'Ana, Bruno', agenda: 'Natal', minutes: 'Inventário no domingo.' } });
    const mid = t.db.prepare('SELECT id FROM meetings').get().id;
    assert.equal(r.location, `/reunioes/${mid}?ok=salvo`);
    r = await t.req(`/reunioes/${mid}/tarefas`, { method: 'POST', form: { what: '' } });
    assert.equal(r.location, `/reunioes/${mid}?erro=tarefa`);
    await t.req(`/reunioes/${mid}/tarefas`, { method: 'POST', form: { what: 'Comprar etiquetas', who: 'Bruno', due_on: '2026-12-20' } });
    await t.req(`/reunioes/${mid}/tarefas`, { method: 'POST', form: { what: 'Limpar câmara', due_on: '2026-12-28' } });
    const [late] = t.db.prepare('SELECT id FROM meeting_tasks ORDER BY id').all().map((x) => x.id);
    r = await reader('/hoje');
    assert.match(r.text, /Tarefas de reunião atrasadas ou para hoje/);
    r = await t.req('/reunioes');
    assert.match(r.text, /Comprar etiquetas/);
    assert.match(r.text, /atrasada/);
    r = await t.req(`/reunioes/${mid}`);
    assert.match(r.text, /Reunião da Mercadinho São Jorge: Reunião de dezembro \(18\/12\/2026\)/);
    assert.match(r.text, /- Comprar etiquetas \(Bruno\), até 20\/12\/2026/);
    r = await t.req(`/reunioes/tarefas/${late}/feita`, { method: 'POST', form: { back: 'lista' } });
    assert.equal(r.location, '/reunioes?ok=feita');
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Tarefas de reunião atrasadas/);
    r = await t.req(`/reunioes/tarefas/${late}/feita`, { method: 'POST', form: {} });
    assert.equal(r.location, `/reunioes/${mid}?ok=aberta`);
    r = await t.req(`/reunioes/${mid}`, { method: 'POST', form: { title: 'Reunião de dezembro', held_on: '2026-12-18', minutes: 'Inventário no domingo às 7h.' } });
    assert.equal(r.location, `/reunioes/${mid}?ok=ata`);
    assert.equal(t.db.prepare('SELECT minutes FROM meetings').get().minutes, 'Inventário no domingo às 7h.');
    r = await reader(`/reunioes/${mid}`);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /Anotar tarefa/);
    await t.req(`/reunioes/${mid}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/reunioes');
    assert.match(r.text, /Nenhuma reunião anotada/);
    assert.ok(did(t, 'reuniao') && did(t, 'reuniao_tarefa_feita') && did(t, 'reuniao_tarefa_reaberta') && did(t, 'reuniao_arquivada'));
  } finally { await t.close(); }
});

test('vagas: abre, anota candidatos, muda a etapa, texto da vaga, apaga os dados e fecha; só quem aprova', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await buyer('/vagas');
    assert.equal(r.status, 403);
    r = await t.req('/vagas', { method: 'POST', form: { title: '' } });
    assert.equal(r.location, '/vagas?erro=1');
    r = await t.req('/vagas', { method: 'POST', form: { title: 'Operador de caixa', kind: 'clt', salary: '1.800,00', hours: '7h às 15h20', description: 'Experiência com caixa.' } });
    const jid = t.db.prepare('SELECT id FROM job_openings').get().id;
    assert.equal(r.location, `/vagas/${jid}?ok=salvo`);
    r = await t.req(`/vagas/${jid}/candidatos`, { method: 'POST', form: { name: '', phone: '1' } });
    assert.equal(r.location, `/vagas/${jid}?erro=candidato`);
    await t.req(`/vagas/${jid}/candidatos`, { method: 'POST', form: { name: 'Davi', phone: '(11) 97777-6666', source: 'indicacao' } });
    await t.req(`/vagas/${jid}/candidatos`, { method: 'POST', form: { name: 'Eva', source: 'loja' } });
    const [davi, eva] = t.db.prepare('SELECT id FROM candidates ORDER BY id').all().map((x) => x.id);
    r = await t.req(`/vagas/candidatos/${davi}`, { method: 'POST', form: { stage: 'entrevista', interview_on: '2026-12-23', rating: '9' } });
    assert.equal(r.location, `/vagas/${jid}?erro=etapa`);
    r = await t.req(`/vagas/candidatos/${davi}`, { method: 'POST', form: { stage: 'entrevista', interview_on: '2026-12-23', rating: '4', note: 'Boa conversa' } });
    assert.equal(r.location, `/vagas/${jid}?ok=etapa`);
    r = await t.req(`/vagas/${jid}`);
    assert.match(r.text, /Vaga na Mercadinho São Jorge: Operador de caixa/);
    assert.match(r.text, /Salário: R\$ 1\.800,00/);
    assert.match(r.text, /Entrevista marcada/);
    assert.match(r.text, /nota 4 de 5/);
    r = await t.req('/vagas');
    assert.match(r.text, /1 para entrevista/);
    await t.req(`/vagas/candidatos/${eva}/apagar`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM candidates').get().c, 1);
    r = await t.req(`/vagas/${jid}/fechar`, { method: 'POST', form: {} });
    assert.equal(r.location, `/vagas/${jid}?ok=fechada`);
    r = await t.req(`/vagas/${jid}/fechar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    r = await t.req(`/vagas/${jid}/reabrir`, { method: 'POST', form: {} });
    assert.equal(r.location, `/vagas/${jid}?ok=reaberta`);
    assert.ok(did(t, 'vaga') && did(t, 'vaga_candidato_etapa') && did(t, 'vaga_candidato_apagado') && did(t, 'vaga_fechada'));
  } finally { await t.close(); }
});

test('ideias: até só leitura manda e vota, sem nome não mostra quem foi, resposta e limite por dia', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await reader('/ideias', { method: 'POST', form: { title: '' } });
    assert.equal(r.location, '/ideias?erro=1');
    r = await reader('/ideias', { method: 'POST', form: { title: 'Pão perto da entrada às 17h', body: 'Vende mais.' } });
    assert.equal(r.location, '/ideias?ok=salvo');
    await buyer('/ideias', { method: 'POST', form: { title: 'Trocar a música do som', anonymous: '1' } });
    const [pao, musica] = t.db.prepare('SELECT id FROM ideas ORDER BY id').all().map((x) => x.id);
    r = await buyer(`/ideias/${pao}/voto`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ideias?ok=voto');
    await t.req(`/ideias/${pao}/voto`, { method: 'POST', form: {} });
    r = await reader(`/ideias/${musica}/voto`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ideias?ok=voto');
    r = await reader(`/ideias/${musica}/voto`, { method: 'POST', form: {} });
    assert.equal(r.location, '/ideias?ok=sem_voto', 'votar de novo tira o voto');
    r = await t.req('/ideias');
    assert.match(r.text, /Votar · 2|Votei · 2/);
    assert.ok(r.text.indexOf('Pão perto') < r.text.indexOf('Trocar a música'), 'a mais votada vem antes');
    assert.match(r.text, /Lia · 21\/12\/2026/);
    assert.doesNotMatch(r.text, /Caio · 21\/12\/2026/, 'a ideia sem nome não mostra quem mandou');
    assert.doesNotMatch(t.db.prepare("SELECT detail, user_name FROM activity WHERE action = 'ideia' ORDER BY id DESC").get().user_name, /Caio/);
    r = await buyer(`/ideias/${pao}/status`, { method: 'POST', form: { status: 'aprovada' } });
    assert.equal(r.status, 403);
    r = await t.req(`/ideias/${pao}/status`, { method: 'POST', form: { status: 'feita', answer: 'Começa amanhã.' } });
    assert.equal(r.location, '/ideias?ok=status');
    r = await reader('/ideias');
    assert.match(r.text, /Resposta de Ana:<\/b> Começa amanhã\./);
    r = await reader(`/ideias/${pao}/voto`, { method: 'POST', form: {} });
    assert.equal(r.status, 404, 'ideia feita não recebe voto');
    for (let i = 0; i < 9; i++) await reader('/ideias', { method: 'POST', form: { title: `Ideia ${i}` } });
    r = await reader('/ideias', { method: 'POST', form: { title: 'A décima primeira' } });
    assert.equal(r.location, '/ideias?erro=muitas');
    await t.req(`/ideias/${musica}/apagar`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM idea_votes WHERE idea_id = ?').get(musica).c, 0);
  } finally { await t.close(); }
});

test('procedimentos: cadastra, cada um lê (até só leitura), versão nova pede nova leitura e aviso em Hoje', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await t.req('/procedimentos', { method: 'POST', form: { title: 'Fechamento do caixa', steps: '  \n ' } });
    assert.equal(r.location, '/procedimentos?erro=1');
    r = await buyer('/procedimentos', { method: 'POST', form: { title: 'X', steps: 'a' } });
    assert.equal(r.status, 403);
    r = await t.req('/procedimentos', { method: 'POST', form: { title: 'Fechamento do caixa', area: 'Caixa', steps: '1. Contar o dinheiro\n2. Tirar a sangria\n3. Guardar no cofre' } });
    const pid = t.db.prepare('SELECT id FROM procedures').get().id;
    assert.equal(r.location, `/procedimentos/${pid}?ok=salvo`);
    r = await t.req(`/procedimentos/${pid}`);
    assert.match(r.text, /<li>Contar o dinheiro<\/li><li>Tirar a sangria<\/li><li>Guardar no cofre<\/li>/);
    assert.match(r.text, /Falta ler: <b>(Caio, Lia|Lia, Caio)<\/b>/);
    r = await reader('/hoje');
    assert.match(r.text, /Procedimentos novos ou mudados que você ainda não leu/);
    r = await reader(`/procedimentos/${pid}/li`, { method: 'POST', form: {} });
    assert.equal(r.location, `/procedimentos/${pid}?ok=lido`);
    r = await reader('/hoje');
    assert.doesNotMatch(r.text, /Procedimentos novos ou mudados/);
    r = await reader(`/procedimentos/${pid}`);
    assert.match(r.text, /você leu esta versão/);
    assert.doesNotMatch(r.text, /Falta ler/, 'só quem aprova vê quem leu');
    // Só mudar o setor não cria versão nova; mudar os passos cria.
    r = await t.req(`/procedimentos/${pid}`, { method: 'POST', form: { title: 'Fechamento do caixa', area: 'Frente de loja', steps: '1. Contar o dinheiro\n2. Tirar a sangria\n3. Guardar no cofre' } });
    assert.equal(t.db.prepare('SELECT version FROM procedures').get().version, 1);
    r = await t.req(`/procedimentos/${pid}`, { method: 'POST', form: { title: 'Fechamento do caixa', area: 'Frente de loja', steps: '1. Contar o dinheiro\n2. Tirar a sangria\n3. Guardar no cofre\n4. Assinar o livro' } });
    assert.equal(r.location, `/procedimentos/${pid}?ok=mudado`);
    assert.equal(t.db.prepare('SELECT version FROM procedures').get().version, 2);
    r = await reader('/hoje');
    assert.match(r.text, /Procedimentos novos ou mudados que você ainda não leu/);
    r = await t.req('/procedimentos');
    assert.match(r.text, /versão 2/);
    assert.match(r.text, /falta 2/);
    await t.req(`/procedimentos/${pid}/arquivar`, { method: 'POST', form: {} });
    r = await reader(`/procedimentos/${pid}/li`, { method: 'POST', form: {} });
    assert.equal(r.status, 404);
    assert.ok(did(t, 'procedimento') && did(t, 'procedimento_mudado') && did(t, 'procedimento_arquivado'));
  } finally { await t.close(); }
});

test('vales: custo do mês por pessoa, desconto de 6%, feriado da loja, mesmo nome atualiza e só quem aprova', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await buyer('/beneficios');
    assert.equal(r.status, 403);
    for (const form of [{ person: '' }, { person: 'X', trips_per_day: '9' }, { person: 'X', meal_discount_pct: '30' }, { person: 'X', salary: 'abc' }]) {
      r = await t.req('/beneficios', { method: 'POST', form });
      assert.equal(r.location, '/beneficios?erro=1', JSON.stringify(form));
    }
    r = await t.req('/beneficios', { method: 'POST', form: { person: 'Bruno', salary: '1.800,00', fare: '5,00', trips_per_day: '2', meal_day: '20,00', saturdays: '1' } });
    assert.equal(r.location, '/beneficios?ok=salvo');
    // Dezembro de 2026 com sábados: 27 dias úteis menos o Natal = 26. VT 2 × 5 × 26 = R$ 260, desconto R$ 108, loja R$ 152; VR R$ 520.
    r = await t.req('/beneficios?mes=2026-12');
    assert.match(r.text, /R\$ 260,00/);
    assert.match(r.text, /R\$ 108,00/);
    assert.match(r.text, /R\$ 672,00/);
    r = await t.req('/beneficios?mes=2026-12&dias=22');
    assert.match(r.text, /R\$ 220,00/);
    // Mesmo nome (com outra caixa) atualiza a mesma linha.
    await t.req('/beneficios', { method: 'POST', form: { person: 'bruno', salary: '1800', vt_opt_out: '1', meal_day: '20' } });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM staff_benefits').get().c, 1);
    r = await t.req('/beneficios?mes=2026-12');
    assert.match(r.text, /não quer VT/);
    const bid = t.db.prepare('SELECT id FROM staff_benefits').get().id;
    r = await t.req(`/beneficios?mes=2026-12&editar=${bid}`);
    assert.match(r.text, /Mudar os vales de bruno/);
    await t.req(`/beneficios/${bid}/arquivar`, { method: 'POST', form: {} });
    r = await t.req('/beneficios');
    assert.match(r.text, /Ninguém na lista de vales/);
    assert.ok(did(t, 'beneficio') && did(t, 'beneficio_arquivado'));
  } finally { await t.close(); }
});

test('advertências e elogios: anota, suspensão pede os dias, folha para imprimir, histórico e só quem aprova', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await buyer('/advertencias');
    assert.equal(r.status, 403);
    for (const form of [{ person: 'Bruno', kind: 'verbal', reason: '' }, { person: 'Bruno', kind: 'suspensao', reason: 'x' }, { person: 'Bruno', kind: 'suspensao', reason: 'x', days: '31' },
      { person: 'Bruno', kind: 'xx', reason: 'x' }, { person: 'Bruno', kind: 'verbal', reason: 'x', day: '2026-12-25' }]) {
      r = await t.req('/advertencias', { method: 'POST', form });
      assert.equal(r.location, '/advertencias?erro=1', JSON.stringify(form));
    }
    r = await t.req('/advertencias', { method: 'POST', form: { person: 'Carla', kind: 'elogio', reason: 'Atendeu muito bem um cliente difícil.' } });
    assert.equal(r.location, '/advertencias?ok=salvo&pessoa=Carla');
    await t.req('/advertencias', { method: 'POST', form: { person: 'Bruno', kind: 'verbal', reason: 'Atraso sem avisar.', day: '2026-12-01' } });
    r = await t.req('/advertencias', { method: 'POST', form: { person: 'Bruno', kind: 'escrita', reason: 'Deixou o caixa aberto sozinho.', witness: 'Carla' } });
    const written = t.db.prepare("SELECT id FROM staff_notes WHERE kind = 'escrita'").get().id;
    assert.equal(r.location, `/advertencias/${written}`, 'a advertência por escrito abre a folha para imprimir');
    r = await t.req(r.location);
    assert.match(r.text, /Advertência por escrito/);
    assert.match(r.text, /Ciente: Bruno/);
    assert.match(r.text, /Testemunha: Carla/);
    await t.req('/advertencias', { method: 'POST', form: { person: 'Bruno', kind: 'suspensao', days: '2', reason: 'Repetiu.' } });
    const susp = t.db.prepare("SELECT id FROM staff_notes WHERE kind = 'suspensao'").get().id;
    r = await t.req(`/advertencias/${susp}`);
    assert.match(r.text, /suspenso\(a\) por <b>2 dias<\/b>/);
    r = await t.req('/advertencias');
    assert.match(r.text, /<b>Bruno<\/b><\/a><\/td><td data-l="Elogios" class="n">0<\/td><td data-l="Verbais" class="n">1<\/td>\s*<td data-l="Por escrito" class="n">1<\/td><td data-l="Suspensões" class="n">1<\/td>/);
    r = await t.req('/advertencias?pessoa=bruno');
    assert.match(r.text, /Deixou o caixa aberto sozinho/);
    assert.doesNotMatch(r.text, /Atendeu muito bem/);
    await t.req(`/advertencias/${susp}/apagar`, { method: 'POST', form: {} });
    assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM staff_notes').get().c, 3);
    assert.ok(did(t, 'advertencia') && did(t, 'advertencia_apagada'));
  } finally { await t.close(); }
});

test('exames ocupacionais: validade, vencido e vencendo em Hoje, o mais novo vale e demissional não vence', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    let r = await buyer('/exames');
    assert.equal(r.status, 403);
    for (const form of [{ person: '', kind: 'periodico' }, { person: 'X', kind: 'xx' }, { person: 'X', kind: 'periodico', valid_months: '99' }, { person: 'X', kind: 'periodico', done_on: '2024-01-01' }]) {
      r = await t.req('/exames', { method: 'POST', form });
      assert.equal(r.location, '/exames?erro=1', JSON.stringify(form));
    }
    await t.req('/exames', { method: 'POST', form: { person: 'Bruno', kind: 'admissional', done_on: '2025-12-10', clinic: 'Clínica Vida' } });
    await t.req('/exames', { method: 'POST', form: { person: 'Carla', kind: 'periodico', done_on: '2026-01-05' } });
    await t.req('/exames', { method: 'POST', form: { person: 'Davi', kind: 'periodico', done_on: '2026-06-01' } });
    assert.equal(t.db.prepare("SELECT expires_on FROM health_exams WHERE person = 'Bruno'").get().expires_on, '2026-12-10');
    r = await t.req('/exames');
    assert.match(r.text, /Para marcar/);
    assert.match(r.text, /venceu em 10\/12\/2026/);
    assert.match(r.text, /vence em 05\/01\/2027 \(15 dias\)/);
    r = await t.req('/hoje');
    assert.match(r.text, /Exames ocupacionais vencidos ou vencendo em 30 dias/);
    // Exame novo do Bruno substitui o vencido; o demissional da Carla não vence.
    await t.req('/exames', { method: 'POST', form: { person: 'bruno', kind: 'periodico', done_on: '2026-12-21' } });
    await t.req('/exames', { method: 'POST', form: { person: 'Carla', kind: 'demissional', done_on: '2026-12-21', valid_months: '12' } });
    assert.equal(t.db.prepare("SELECT expires_on FROM health_exams WHERE kind = 'demissional'").get().expires_on, null);
    r = await t.req('/exames');
    assert.doesNotMatch(r.text, /Para marcar/);
    assert.match(r.text, /desligado/);
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Exames ocupacionais vencidos/);
    const eid = t.db.prepare('SELECT id FROM health_exams ORDER BY id DESC').get().id;
    await t.req(`/exames/${eid}/apagar`, { method: 'POST', form: {} });
    assert.ok(did(t, 'exame') && did(t, 'exame_apagado'));
  } finally { await t.close(); }
});

test('reembolsos: quem compra pede para si, quem aprova aprova, recusa e paga; Hoje avisa o que espera', async () => {
  const t = await start();
  try {
    await signup(t.req);
    const buyer = await teamMember(t, { name: 'Caio', email: 'caio@exemplo.com', role: 'comprador' });
    const reader = await teamMember(t, { name: 'Lia', email: 'lia@exemplo.com', role: 'leitura' });
    for (const form of [{ description: '', amount: '10' }, { description: 'Gás', amount: '0' }, { description: 'Gás', amount: '10', spent_on: '2026-08-01' }]) {
      const r = await buyer('/reembolsos', { method: 'POST', form });
      assert.equal(r.location, '/reembolsos?erro=1', JSON.stringify(form));
    }
    let r = await reader('/reembolsos', { method: 'POST', form: { description: 'Gás', amount: '10' } });
    assert.equal(r.status, 403);
    r = await buyer('/reembolsos', { method: 'POST', form: { description: 'Botijão de gás', amount: '120,00', person: 'Outra pessoa' } });
    assert.equal(r.location, '/reembolsos?ok=salvo');
    assert.equal(t.db.prepare('SELECT person FROM reimbursements').get().person, 'Caio', 'quem não aprova pede só para si');
    await buyer('/reembolsos', { method: 'POST', form: { description: 'Lâmpada', amount: '25,00' } });
    await t.req('/reembolsos', { method: 'POST', form: { description: 'Material de limpeza', amount: '40', person: 'Bruno' } });
    const [gas, lamp, limpeza] = t.db.prepare('SELECT id FROM reimbursements ORDER BY id').all().map((x) => x.id);
    r = await buyer('/reembolsos');
    assert.match(r.text, /Botijão de gás/);
    assert.doesNotMatch(r.text, /Material de limpeza/, 'quem não aprova vê só os seus');
    r = await t.req('/hoje');
    assert.match(r.text, /Reembolsos esperando aprovação/);
    r = await buyer(`/reembolsos/${gas}/aprovar`, { method: 'POST', form: {} });
    assert.equal(r.status, 403);
    r = await buyer(`/reembolsos/${limpeza}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.status, 404, 'não mexe no pedido dos outros');
    r = await t.req(`/reembolsos/${gas}/pago`, { method: 'POST', form: { method: 'pix' } });
    assert.equal(r.location, '/reembolsos?erro=estado', 'só paga o que foi aprovado');
    await t.req(`/reembolsos/${gas}/aprovar`, { method: 'POST', form: {} });
    r = await buyer(`/reembolsos/${gas}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/reembolsos?erro=estado', 'quem pediu não apaga depois de aprovado');
    r = await t.req(`/reembolsos/${gas}/pago`, { method: 'POST', form: { method: 'xx' } });
    assert.equal(r.location, '/reembolsos?erro=pagar');
    r = await t.req(`/reembolsos/${gas}/pago`, { method: 'POST', form: { method: 'pix', paid_on: '2026-12-21' } });
    assert.equal(r.location, '/reembolsos?ok=pago');
    r = await t.req(`/reembolsos/${lamp}/recusar`, { method: 'POST', form: { reason: '' } });
    assert.equal(r.location, '/reembolsos?erro=recusar');
    await t.req(`/reembolsos/${lamp}/recusar`, { method: 'POST', form: { reason: 'Sem nota fiscal' } });
    r = await buyer('/reembolsos');
    assert.match(r.text, /Motivo: Sem nota fiscal/);
    assert.match(r.text, /R\$ 120,00<\/b><span>pago em dezembro de 2026/);
    await buyer('/reembolsos', { method: 'POST', form: { description: 'Errado', amount: '5' } });
    const wrong = t.db.prepare("SELECT id FROM reimbursements WHERE description = 'Errado'").get().id;
    r = await buyer(`/reembolsos/${wrong}/apagar`, { method: 'POST', form: {} });
    assert.equal(r.location, '/reembolsos?ok=apagado');
    await t.req(`/reembolsos/${limpeza}/aprovar`, { method: 'POST', form: {} });
    r = await t.req('/hoje');
    assert.doesNotMatch(r.text, /Reembolsos esperando aprovação/);
    assert.ok(did(t, 'reembolso_aprovado') && did(t, 'reembolso_recusado') && did(t, 'reembolso_pago') && did(t, 'reembolso_apagado'));
  } finally { await t.close(); }
});

test('outra conta não vê nem mexe nos dados da vigésima primeira rodada, e a exportação leva tudo', async () => {
  const t = await start();
  try {
    await signup(t.req);
    await t.req('/achados', { method: 'POST', form: { description: 'Chave' } });
    await t.req('/sorteios', { method: 'POST', form: { title: 'Natal', prize: 'Cesta', draw_on: '2026-12-24' } });
    await t.req('/reunioes', { method: 'POST', form: { title: 'Reunião secreta' } });
    await t.req('/vagas', { method: 'POST', form: { title: 'Caixa' } });
    await t.req('/ideias', { method: 'POST', form: { title: 'Ideia secreta', anonymous: '1' } });
    await t.req('/procedimentos', { method: 'POST', form: { title: 'Abrir a loja', steps: 'Desligar o alarme' } });
    await t.req('/beneficios', { method: 'POST', form: { person: 'Bruno', fare: '5' } });
    await t.req('/advertencias', { method: 'POST', form: { person: 'Bruno', kind: 'elogio', reason: 'x' } });
    await t.req('/exames', { method: 'POST', form: { person: 'Bruno', kind: 'periodico' } });
    await t.req('/reembolsos', { method: 'POST', form: { description: 'Gás', amount: '10' } });
    const id = (table) => t.db.prepare(`SELECT id FROM ${table}`).get().id;
    const ids = {
      achado: id('lost_items'), sorteio: id('raffles'), reuniao: id('meetings'), vaga: id('job_openings'), ideia: id('ideas'), procedimento: id('procedures'),
      vale: id('staff_benefits'), adv: id('staff_notes'), exame: id('health_exams'), reembolso: id('reimbursements'),
    };
    let r = await t.req('/conta/exportar');
    const data = JSON.parse(r.text);
    for (const k of ['achados_e_perdidos', 'sorteios', 'reunioes', 'vagas', 'ideias', 'procedimentos', 'vale_transporte_e_refeicao', 'advertencias_e_elogios', 'exames_ocupacionais', 'reembolsos']) assert.ok(k in data, k);
    assert.equal(data.ideias[0].author_name, '', 'a ideia sem nome sai sem nome');
    assert.equal(data.ideias[0].author_id, undefined);
    const other = t.browser();
    await signup(other, 'bia@exemplo.com', 'Padaria Bia');
    for (const p of [`/sorteios/${ids.sorteio}`, `/reunioes/${ids.reuniao}`, `/vagas/${ids.vaga}`, `/procedimentos/${ids.procedimento}`, `/advertencias/${ids.adv}`]) {
      r = await other(p);
      assert.equal(r.status, 404, p);
    }
    for (const p of [`/achados/${ids.achado}/devolver`, `/sorteios/${ids.sorteio}/sortear`, `/reunioes/${ids.reuniao}/arquivar`, `/vagas/${ids.vaga}/fechar`, `/ideias/${ids.ideia}/voto`,
      `/procedimentos/${ids.procedimento}/li`, `/beneficios/${ids.vale}/arquivar`, `/advertencias/${ids.adv}/apagar`, `/exames/${ids.exame}/apagar`, `/reembolsos/${ids.reembolso}/aprovar`]) {
      r = await other(p, { method: 'POST', form: { returned_to: 'x' } });
      assert.equal(r.status, 404, p);
    }
    for (const [p, secret] of [['/reunioes', /Reunião secreta/], ['/ideias', /Ideia secreta/], ['/procedimentos', /Abrir a loja/], ['/reembolsos', /Gás/], ['/achados', /Chave/]]) {
      r = await other(p);
      assert.doesNotMatch(r.text, secret, p);
    }
    for (const p of ['/achados', '/sorteios', '/reunioes', '/vagas', '/ideias', '/procedimentos', '/beneficios', '/advertencias', '/exames', '/reembolsos', '/conta']) {
      r = await t.req(p);
      assert.equal(r.status, 200, p);
    }
    r = await t.req('/conta');
    assert.match(r.text, /href="\/reembolsos"/);
    assert.match(r.text, /href="\/exames"/);
  } finally { await t.close(); }
});

const buildAt = (file, version) => {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  for (let v = 0; v < version; v++) {
    const m = MIGRATIONS[v];
    if (typeof m === 'function') m(db); else db.exec(m);
    db.pragma(`user_version = ${v + 1}`);
  }
  return db;
};

test('migração 28: um banco da versão 27 passa para a 28 sem perder nada, e as tabelas novas começam vazias', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig28-'));
  const file = path.join(dir, 'v27.db');
  try {
    const old = buildAt(file, 27);
    const acc = old.prepare("INSERT INTO users (name, shop_name, email, password_hash) VALUES ('Ana', 'Mercadinho', 'ana@x.com', 'x')").run().lastInsertRowid;
    const st = old.prepare("INSERT INTO stores (account_id, name) VALUES (?, 'Mercadinho')").run(acc).lastInsertRowid;
    old.prepare("INSERT INTO payables (account_id, store_id, supplier_name, due_on, amount_cents) VALUES (?, ?, 'Luz', '2026-12-20', 5000)").run(acc, st);
    old.prepare("INSERT INTO notices (account_id, store_id, title) VALUES (?, ?, 'Aviso')").run(acc, st);
    old.prepare("INSERT INTO trainings (account_id, store_id, person, course, done_on) VALUES (?, ?, 'Bruno', 'Primeiros socorros', '2026-01-01')").run(acc, st);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => x.name);
    const before = new Map(tables.map((n) => [n, old.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all()]));
    old.close();

    const db = openDb(file);
    assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 28);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    for (const [name, rows] of before) {
      const after = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
      assert.equal(after.length, rows.length, `${name}: mesmo número de linhas`);
      rows.forEach((r, i) => { for (const col of Object.keys(r)) assert.deepEqual(after[i][col], r[col], `${name}.${col} não mudou`); });
    }
    for (const n of ['lost_items', 'raffles', 'raffle_entries', 'raffle_draws', 'meetings', 'meeting_tasks', 'job_openings', 'candidates', 'ideas', 'idea_votes',
      'procedures', 'procedure_reads', 'staff_benefits', 'staff_notes', 'health_exams', 'reimbursements']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c, 0, n);
    }
    db.close();
    const again = openDb(file);
    assert.equal(again.pragma('user_version', { simple: true }), MIGRATIONS.length);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('banco migrado da versão anterior (27) funciona nas telas da vigésima primeira rodada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cota-mig28b-'));
  const file = path.join(dir, 'v27.db');
  try {
    buildAt(file, 27).close();
    const { createApp } = require('../src/app');
    const db = openDb(file);
    const app = createApp(db, { plansEnabled: false, now: clockAt(NOW) });
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      let cookie = '';
      const go = async (p, form) => {
        const res = await fetch(base + p, {
          method: form ? 'POST' : 'GET', redirect: 'manual',
          headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
          body: form ? new URLSearchParams(form).toString() : undefined,
        });
        const set = res.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        return { status: res.status, location: res.headers.get('location'), text: await res.text() };
      };
      await go('/cadastro', { name: 'Ana', shop_name: 'Mercadinho', email: 'ana@x.com', password: 'senha-forte-1' });
      await go('/achados', { description: 'Chave' });
      await go('/sorteios', { title: 'Natal', prize: 'Cesta', draw_on: '2026-12-21' });
      await go('/sorteios/1/participantes', { customer: 'Rosa' });
      await go('/sorteios/1/sortear', {});
      await go('/reunioes', { title: 'Reunião' });
      await go('/reunioes/1/tarefas', { what: 'Etiquetas', due_on: '2026-12-22' });
      await go('/vagas', { title: 'Caixa' });
      await go('/vagas/1/candidatos', { name: 'Davi' });
      await go('/ideias', { title: 'Ideia' });
      await go('/procedimentos', { title: 'Abrir a loja', steps: 'Desligar o alarme' });
      await go('/beneficios', { person: 'Bruno', fare: '5', salary: '1800' });
      await go('/advertencias', { person: 'Bruno', kind: 'escrita', reason: 'x' });
      await go('/exames', { person: 'Bruno', kind: 'periodico' });
      await go('/reembolsos', { description: 'Gás', amount: '10' });
      for (const p of ['/achados', '/sorteios', '/sorteios/1', '/reunioes', '/reunioes/1', '/vagas', '/vagas/1', '/ideias', '/procedimentos', '/procedimentos/1', '/beneficios',
        '/advertencias', '/advertencias/1', '/exames', '/reembolsos', '/hoje', '/conta', '/conta/exportar', '/conta/menu', '/cotacoes']) {
        const r = await go(p);
        assert.equal(r.status, 200, p);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM raffle_draws').get().c, 1, 'o sorteio de verdade funcionou');
    } finally {
      await new Promise((r) => server.close(r));
      db.close();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
