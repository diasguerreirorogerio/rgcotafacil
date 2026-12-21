'use strict';

// Contas da vigésima primeira rodada, sem banco nem servidor: achados e perdidos, sorteios, reuniões, vagas e candidatos,
// caixa de ideias, procedimentos da loja, vale-transporte e vale-refeição, advertências e elogios, exames ocupacionais e
// reembolsos à equipe.

const toUTC = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
const addDays = (day, n) => new Date(toUTC(day) + n * 86400000).toISOString().slice(0, 10);
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Soma meses a um dia; dia 31 num mês de 30 dias vira o último dia do mês. */
function addMonths(day, months) {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + months;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12 + 1;
  const dd = Math.min(Number(day.slice(8, 10)), lastDay(yy, mm));
  return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

// ---------- 1. Achados e perdidos ----------

/** Situação do objeto: devolvido, doado ou descartado; guardado (com os dias que faltam) ou já passou do prazo de guarda. */
function lostStatus(item, today, keepDays = 30) {
  if (item.returned_on) return { state: 'devolvido', left: null };
  if (item.outcome) return { state: item.outcome, left: null };
  const left = keepDays - daysBetween(item.found_on, today);
  return { state: left < 0 ? 'prazo' : 'guardado', left };
}
const LOST_OUTCOMES = { doado: 'Doado', descartado: 'Descartado', policia: 'Entregue à polícia' };

// ---------- 2. Sorteios e promoções ----------

/** Cupons de uma compra: um a cada perCoupon centavos (sem valor por cupom, um cupom por compra). No máximo 1000. */
function couponsFor(purchaseCents, perCouponCents) {
  if (!perCouponCents) return 1;
  return Math.min(1000, Math.floor((purchaseCents || 0) / perCouponCents));
}

/**
 * Sorteia um cupom entre as participações válidas: cada participação ocupa uma faixa de números do tamanho dos seus cupons.
 * ticket é um número de 0 a total - 1 (vem de crypto.randomInt no servidor). Devolve a participação e o número do cupom (de 1 a total).
 */
function drawWinner(entries, ticket) {
  const valid = entries.filter((e) => !e.canceled_at && e.coupons > 0);
  const total = valid.reduce((s, e) => s + e.coupons, 0);
  if (!total || !Number.isInteger(ticket) || ticket < 0 || ticket >= total) return null;
  let acc = 0;
  for (const e of valid) {
    acc += e.coupons;
    if (ticket < acc) return { entry: e, number: ticket + 1, total };
  }
  return null;
}

/** Faixa de números de cada participação válida, na ordem em que entraram (para conferir o sorteio depois). */
function couponRanges(entries) {
  let from = 1;
  return entries.filter((e) => !e.canceled_at && e.coupons > 0).map((e) => {
    const r = { id: e.id, from, to: from + e.coupons - 1 };
    from = r.to + 1;
    return r;
  });
}

function raffleWinnerText({ shop, customer, prize, title }) {
  return `Olá, ${customer}! Aqui é da ${shop}. Você foi sorteado(a) na promoção "${title}" e ganhou: ${prize}. Venha retirar na loja com um documento com foto.`;
}

// ---------- 3. Reuniões da equipe ----------

/** Tarefas da reunião: atrasadas, para hoje, abertas e feitas. */
function taskState(t, today) {
  if (t.done_on) return 'feita';
  if (!t.due_on) return 'aberta';
  if (t.due_on < today) return 'atrasada';
  return t.due_on === today ? 'hoje' : 'aberta';
}

function meetingText({ shop, meeting, tasks, brDay }) {
  const lines = [`Reunião da ${shop}: ${meeting.title} (${brDay(meeting.held_on)})`];
  if (meeting.attendees) lines.push(`Presentes: ${meeting.attendees}`);
  if (meeting.minutes) lines.push('', meeting.minutes);
  if (tasks.length) {
    lines.push('', 'Tarefas:');
    for (const t of tasks) lines.push(`- ${t.what}${t.who ? ` (${t.who})` : ''}${t.due_on ? `, até ${brDay(t.due_on)}` : ''}${t.done_on ? ' [feita]' : ''}`);
  }
  return lines.join('\n');
}

// ---------- 4. Vagas e candidatos ----------

const JOB_KINDS = { clt: 'Carteira assinada (CLT)', temporario: 'Temporário', estagio: 'Estágio', jovem_aprendiz: 'Jovem aprendiz', freelancer: 'Freelancer / diária' };
const CANDIDATE_STAGES = {
  recebido: 'Currículo recebido', entrevista: 'Entrevista marcada', teste: 'Teste ou experiência', aprovado: 'Aprovado', reprovado: 'Não seguiu', desistiu: 'Desistiu',
};
const CANDIDATE_SOURCES = { indicacao: 'Indicação', loja: 'Deixou na loja', whatsapp: 'WhatsApp', site: 'Site de vagas', redes: 'Redes sociais', outro: 'Outro' };

function stageCounts(candidates) {
  const out = Object.fromEntries(Object.keys(CANDIDATE_STAGES).map((k) => [k, 0]));
  for (const c of candidates) if (out[c.stage] != null) out[c.stage] += 1;
  return out;
}

function jobAdText({ shop, job, brl }) {
  const lines = [`Vaga na ${shop}: ${job.title}`, `Tipo: ${JOB_KINDS[job.kind] || job.kind}`];
  if (job.salary_cents) lines.push(`Salário: ${brl(job.salary_cents)}`);
  if (job.hours) lines.push(`Horário: ${job.hours}`);
  if (job.description) lines.push('', job.description);
  lines.push('', 'Interessados: mande o currículo ou passe na loja.');
  return lines.join('\n');
}

// ---------- 5. Caixa de ideias ----------

const IDEA_STATUS = { nova: 'Nova', avaliando: 'Em avaliação', aprovada: 'Aprovada', feita: 'Feita', descartada: 'Não vai ser feita' };
/** Ordem da lista: as abertas primeiro, as mais votadas no alto, depois as mais novas. */
function sortIdeas(ideas) {
  const open = (s) => (s === 'feita' || s === 'descartada' ? 1 : 0);
  return [...ideas].sort((a, b) => open(a.status) - open(b.status) || (b.votes || 0) - (a.votes || 0) || b.id - a.id);
}

// ---------- 6. Procedimentos da loja ----------

/** Quem já leu a versão atual e quem falta. people: [{ id, name }], reads: [{ user_id, version }]. */
function procedureReaders(people, reads, version) {
  const ok = new Set(reads.filter((r) => r.version === version).map((r) => r.user_id));
  return { read: people.filter((p) => ok.has(p.id)), pending: people.filter((p) => !ok.has(p.id)) };
}
/** Passos numerados a partir do texto: cada linha que não está vazia é um passo (tira "1.", "1)" ou "-" do começo). */
const procedureSteps = (text) => String(text || '').split('\n').map((l) => l.trim().replace(/^(\d{1,3}[.)-]|[-*•])\s*/, '')).filter(Boolean);

// ---------- 7. Vale-transporte e vale-refeição ----------

/**
 * Custo do mês de uma pessoa. O vale-transporte pode descontar até 6% do salário-base (e nunca mais do que o próprio vale);
 * a loja paga o resto. O vale-refeição é o valor por dia vezes os dias trabalhados, menos o desconto combinado (em %).
 */
function benefitCost({ salary_cents = 0, fare_cents = 0, trips_per_day = 0, meal_day_cents = 0, meal_discount_pct = 0, vt_opt_out = 0 }, days) {
  const vt = vt_opt_out ? 0 : fare_cents * trips_per_day * days;
  const vtDiscount = Math.min(vt, Math.round(salary_cents * 0.06));
  const meal = meal_day_cents * days;
  const mealDiscount = Math.round(meal * (meal_discount_pct || 0) / 100);
  return {
    vt, vtDiscount, vtStore: vt - vtDiscount, meal, mealDiscount, mealStore: meal - mealDiscount,
    store: vt - vtDiscount + meal - mealDiscount, discount: vtDiscount + mealDiscount,
  };
}
/** Dias úteis do mês (segunda a sábado ou segunda a sexta), sem os feriados (Set de 'AAAA-MM-DD' ou 'MM-DD'). */
function workdaysIn(month, saturdays = true, holidays = new Set()) {
  const [y, m] = month.split('-').map(Number);
  let n = 0;
  for (let d = 1; d <= lastDay(y, m); d++) {
    const day = `${month}-${String(d).padStart(2, '0')}`;
    const wd = new Date(toUTC(day)).getUTCDay();
    if (wd === 0 || (wd === 6 && !saturdays)) continue;
    if (holidays.has(day) || holidays.has(day.slice(5))) continue;
    n += 1;
  }
  return n;
}

// ---------- 8. Advertências e elogios ----------

const STAFF_NOTE_KINDS = { elogio: 'Elogio', verbal: 'Advertência verbal', escrita: 'Advertência por escrito', suspensao: 'Suspensão' };
/** Contagem por pessoa nos últimos 12 meses até hoje. */
function staffNoteSummary(rows, today, keyOf = (s) => s.toLowerCase().trim()) {
  const since = addMonths(today, -12);
  const people = new Map();
  for (const r of rows) {
    if (r.day < since || r.day > today) continue;
    const k = keyOf(r.person);
    if (!people.has(k)) people.set(k, { person: r.person, elogio: 0, verbal: 0, escrita: 0, suspensao: 0, last: r.day });
    const p = people.get(k);
    if (p[r.kind] != null) p[r.kind] += 1;
    if (r.day > p.last) p.last = r.day;
  }
  return [...people.values()].sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 9. Exames ocupacionais ----------

const EXAM_KINDS = { admissional: 'Admissional', periodico: 'Periódico', retorno: 'Retorno ao trabalho', mudanca: 'Mudança de função', demissional: 'Demissional' };
const EXAM_RESULTS = { apto: 'Apto', inapto: 'Inapto' };
/** Validade: o demissional não vence; os outros valem os meses dados (12 se não disser). */
const examExpiry = (exam) => (exam.kind === 'demissional' ? null : addMonths(exam.done_on, exam.valid_months || 12));
function examStatus(exam, today) {
  if (exam.kind === 'demissional') return { state: 'desligado', left: null };
  if (!exam.expires_on) return { state: 'valido', left: null };
  const left = daysBetween(today, exam.expires_on);
  return { state: left < 0 ? 'vencido' : left <= 30 ? 'vence' : 'valido', left };
}
/** O exame mais recente de cada pessoa (o que vale para saber se está em dia). */
function latestExams(rows, keyOf = (s) => s.toLowerCase().trim()) {
  const latest = new Map();
  for (const e of rows) {
    const k = keyOf(e.person);
    const cur = latest.get(k);
    if (!cur || e.done_on > cur.done_on || (e.done_on === cur.done_on && e.id > cur.id)) latest.set(k, e);
  }
  return [...latest.values()].sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 10. Reembolsos à equipe ----------

const REFUND_STATUS = { pedido: 'Esperando aprovação', aprovado: 'Aprovado, a pagar', recusado: 'Recusado', pago: 'Pago' };
function refundTotals(rows) {
  const out = { pedido: 0, aprovado: 0, pago: 0, recusado: 0, count: { pedido: 0, aprovado: 0, pago: 0, recusado: 0 } };
  for (const r of rows) {
    if (out[r.status] == null) continue;
    out[r.status] += r.amount_cents;
    out.count[r.status] += 1;
  }
  return out;
}

module.exports = {
  daysBetween, addDays, addMonths,
  lostStatus, LOST_OUTCOMES,
  couponsFor, drawWinner, couponRanges, raffleWinnerText,
  taskState, meetingText,
  JOB_KINDS, CANDIDATE_STAGES, CANDIDATE_SOURCES, stageCounts, jobAdText,
  IDEA_STATUS, sortIdeas,
  procedureReaders, procedureSteps,
  benefitCost, workdaysIn,
  STAFF_NOTE_KINDS, staffNoteSummary,
  EXAM_KINDS, EXAM_RESULTS, examExpiry, examStatus, latestExams,
  REFUND_STATUS, refundTotals,
};
