'use strict';

// Contas da vigésima rodada, sem banco: convênios com empresas, cartão de crédito da loja, contratos da loja, obras e
// reformas, treinamentos da equipe, faltas e atrasos, mural de avisos, pesquisa de satisfação, recibos (valor por extenso)
// e agenda de impostos e obrigações.

const { addDays } = require('./payterms');
const { nextBusinessDay } = require('./businessdays');

const two = (n) => String(n).padStart(2, '0');
const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const shiftMonth = (month, k) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}`;
};
const lastDayOf = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
/** Dia do mês, sem passar do último dia (dia 31 em fevereiro vira 28 ou 29). */
const dayIn = (month, day) => `${month}-${two(Math.min(Number(day), lastDayOf(month)))}`;
const pctOf = (part, total) => (total > 0 ? Math.round((part * 1000) / total) / 10 : null);

// ---------- 1. Convênios com empresas ----------

/**
 * Quanto cada pessoa do convênio já usou das compras ainda não fechadas e quanto falta para o limite.
 * Pessoa sem limite (limit_cents nulo) não tem "falta".
 */
function memberUsage(members, purchases) {
  return members.map((m) => {
    const used = purchases.filter((p) => p.member_id === m.id).reduce((t, p) => t + p.amount_cents, 0);
    const left = m.limit_cents == null ? null : m.limit_cents - used;
    return { ...m, used, left, over: left != null && left < 0 };
  });
}

/** O fechamento das compras: total, desconto da empresa (em %) e o que a empresa paga. */
function companyClosing(purchases, discountPct = 0) {
  const total = purchases.reduce((t, p) => t + p.amount_cents, 0);
  const discount = Math.round((total * (Number(discountPct) || 0)) / 100);
  return { total, discount, net: total - discount, count: purchases.length };
}

/** Texto para a loja mandar à empresa (quem manda é a loja, pelo WhatsApp ou e-mail). */
function companyChargeText({ shop, company, closing, period, due, byMember, brl, brDay }) {
  const lines = [`Olá! Aqui é da ${shop}.`, `Fechamento do convênio da ${company} (${brDay(period.start)} a ${brDay(period.end)}):`];
  for (const m of byMember) lines.push(`- ${m.person}: ${brl(m.total)}`);
  lines.push(`Total: ${brl(closing.total)}`);
  if (closing.discount) lines.push(`Desconto do convênio: ${brl(closing.discount)}`);
  lines.push(`A pagar: ${brl(closing.net)}${due ? `, até ${brDay(due)}` : ''}.`);
  return lines.join('\n');
}

/** Compras somadas por pessoa, do maior para o menor. */
function byMemberTotals(purchases, members) {
  const name = new Map(members.map((m) => [m.id, m.person]));
  const map = new Map();
  for (const p of purchases) {
    const k = name.get(p.member_id) || 'Pessoa tirada da lista';
    map.set(k, (map.get(k) || 0) + p.amount_cents);
  }
  return [...map.entries()].map(([person, total]) => ({ person, total })).sort((a, b) => b.total - a.total || a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 2. Cartão de crédito da loja ----------

/**
 * Em que fatura cai a primeira parcela de uma compra, pelo mês do vencimento ("AAAA-MM").
 * Compra até o dia do fechamento entra na fatura que fecha naquele mês; depois dele, na seguinte.
 * Se o vencimento é num dia depois do fechamento, vence no mesmo mês em que fecha; senão, no mês seguinte.
 */
function firstInvoiceMonth(boughtOn, closingDay, dueDay) {
  const month = boughtOn.slice(0, 7);
  const day = Number(boughtOn.slice(8, 10));
  const closeMonth = day <= Math.min(closingDay, lastDayOf(month)) ? month : shiftMonth(month, 1);
  return dueDay > closingDay ? closeMonth : shiftMonth(closeMonth, 1);
}

/** Divide o total em parcelas de centavos iguais; o que sobra da divisão vai na primeira. */
function splitInstallments(total, n) {
  const k = Math.max(1, Number(n) || 1);
  const base = Math.floor(total / k);
  return Array.from({ length: k }, (_, i) => base + (i === 0 ? total - base * k : 0));
}

/** Todas as parcelas das compras: { purchase, n, of, month, cents }. */
function cardInstallments(purchases, card) {
  const out = [];
  for (const p of purchases) {
    const first = firstInvoiceMonth(p.bought_on, card.closing_day, card.due_day);
    splitInstallments(p.amount_cents, p.installments).forEach((cents, i) => {
      out.push({ purchase: p, n: i + 1, of: p.installments, month: shiftMonth(first, i), cents });
    });
  }
  return out;
}

/** A fatura de um mês: parcelas, total e o dia do vencimento. */
function cardInvoice(purchases, card, month) {
  const lines = cardInstallments(purchases, card).filter((l) => l.month === month);
  return { month, due: dayIn(month, card.due_day), lines, total: lines.reduce((t, l) => t + l.cents, 0) };
}

/** A fatura em aberto agora (a primeira que ainda não fechou) e quanto do limite está tomado (dela em diante). */
function cardOpenInfo(purchases, card, today) {
  const open = firstInvoiceMonth(today, card.closing_day, card.due_day);
  const used = cardInstallments(purchases, card).filter((l) => l.month >= open).reduce((t, l) => t + l.cents, 0);
  return { open, used, left: card.limit_cents == null ? null : card.limit_cents - used };
}

// ---------- 3. Contratos da loja ----------

const CONTRACT_KINDS = {
  aluguel: 'Aluguel', internet: 'Internet e telefone', sistema: 'Sistema e programas', seguranca: 'Alarme e segurança', limpeza: 'Limpeza',
  contabilidade: 'Contabilidade', manutencao: 'Manutenção', energia: 'Energia (mercado livre, solar)', outro: 'Outro',
};
const ADJUST_INDEX = { igpm: 'IGP-M', ipca: 'IPCA', inpc: 'INPC', fixo: 'Porcentagem fixa', negociado: 'Negociado', nenhum: 'Sem reajuste' };

/**
 * Situação do contrato: até quando avisar que não quer renovar e quantos dias faltam para acabar.
 * vencido: acabou e não renova sozinho; aviso: já está no prazo do aviso prévio; vence: acaba em até 60 dias;
 * ativo; indeterminado: sem data para acabar.
 */
function contractStatus(c, today) {
  if (!c.ends_on) return { state: 'indeterminado', left: null, noticeBy: null };
  const left = daysBetween(today, c.ends_on);
  const noticeBy = c.notice_days ? addDays(c.ends_on, -c.notice_days) : null;
  if (left < 0) return { state: c.auto_renew ? 'renovado' : 'vencido', left, noticeBy };
  if (noticeBy && today >= noticeBy) return { state: 'aviso', left, noticeBy };
  if (left <= 60) return { state: 'vence', left, noticeBy, noticeLeft: noticeBy ? daysBetween(today, noticeBy) : null };
  return { state: 'ativo', left, noticeBy, noticeLeft: noticeBy ? daysBetween(today, noticeBy) : null };
}

/** Próximo dia de reajuste: no mês do reajuste, no mesmo dia do começo do contrato (hoje conta). */
function nextAdjustment(c, today) {
  if (!c.adjust_month || !c.starts_on) return null;
  const day = Number(c.starts_on.slice(8, 10));
  let year = Number(today.slice(0, 4));
  for (let i = 0; i < 3; i++, year++) {
    const d = dayIn(`${year}-${two(c.adjust_month)}`, day);
    if (d >= today && d > c.starts_on) return d;
  }
  return null;
}

/** Fim de um contrato renovado por mais N meses, no mesmo dia (dia 31 vira o último dia do mês). */
function renewEnd(endsOn, months) {
  return dayIn(shiftMonth(endsOn.slice(0, 7), months), Number(endsOn.slice(8, 10)));
}

/** Porcentagem do reajuste, com uma casa. */
const adjustPct = (oldCents, newCents) => (oldCents > 0 ? Math.round(((newCents - oldCents) * 1000) / oldCents) / 10 : null);

// ---------- 4. Obras e reformas ----------

/** Orçado e gasto por etapa, o total, quanto falta e se passou do orçamento. Gasto em etapa sem orçamento também aparece. */
function projectSummary(project, budgets, costs) {
  const stages = new Map();
  const get = (name) => { const k = name || 'Geral'; if (!stages.has(k)) stages.set(k, { stage: k, budget: null, spent: 0, unpaid: 0, count: 0 }); return stages.get(k); };
  for (const b of budgets) get(b.stage).budget = b.budget_cents;
  for (const c of costs) { const s = get(c.stage); s.spent += c.amount_cents; s.count += 1; if (!c.paid) s.unpaid += c.amount_cents; }
  const list = [...stages.values()].map((s) => ({ ...s, left: s.budget == null ? null : s.budget - s.spent, over: s.budget != null && s.spent > s.budget, pct: s.budget ? pctOf(s.spent, s.budget) : null }));
  const spent = costs.reduce((t, c) => t + c.amount_cents, 0);
  const unpaid = costs.filter((c) => !c.paid).reduce((t, c) => t + c.amount_cents, 0);
  const budget = project.budget_cents;
  return {
    stages: list, spent, unpaid, budget, left: budget == null ? null : budget - spent, over: budget != null && spent > budget, pct: budget ? pctOf(spent, budget) : null,
    stageBudgets: budgets.reduce((t, b) => t + b.budget_cents, 0),
  };
}

// ---------- 5. Treinamentos da equipe ----------

const COURSES = [
  'Boas práticas de manipulação de alimentos', 'Primeiros socorros', 'Brigada de incêndio', 'Uso de extintores', 'NR-35 (trabalho em altura)',
  'NR-12 (máquinas: fatiador, moedor, serra)', 'NR-10 (eletricidade)', 'Operação de empilhadeira', 'Atendimento ao cliente', 'Prevenção de perdas',
];

/** Validade do treinamento: vencido, vence em até 30 dias, válido ou sem validade. */
function trainingStatus(t, today) {
  if (!t.expires_on) return { state: 'sem_validade', left: null };
  const left = daysBetween(today, t.expires_on);
  return { state: left < 0 ? 'vencido' : left <= 30 ? 'vence' : 'valido', left };
}

/** Validade a partir do dia do treinamento e dos meses que vale (dia 31 vira o último dia do mês). */
const trainingExpiry = (doneOn, months) => (months ? dayIn(shiftMonth(doneOn.slice(0, 7), months), Number(doneOn.slice(8, 10))) : null);

/** Por pessoa, só o mais recente de cada curso (um curso refeito substitui o antigo). */
function trainingsByPerson(rows, keyOf = (s) => s.toLowerCase().trim()) {
  const latest = new Map();
  for (const t of rows) {
    const k = `${keyOf(t.person)}|${keyOf(t.course)}`;
    const cur = latest.get(k);
    if (!cur || t.done_on > cur.done_on || (t.done_on === cur.done_on && t.id > cur.id)) latest.set(k, t);
  }
  const people = new Map();
  for (const t of latest.values()) {
    const k = keyOf(t.person);
    if (!people.has(k)) people.set(k, { person: t.person, items: [] });
    people.get(k).items.push(t);
  }
  return [...people.values()].map((p) => ({ ...p, items: p.items.sort((a, b) => a.course.localeCompare(b.course, 'pt-BR')) }))
    .sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 6. Faltas e atrasos ----------

const ABSENCE_KINDS = { falta: 'Falta', atraso: 'Atraso', saida: 'Saiu mais cedo' };
const ABSENCE_JUSTIFY = { nao: 'Sem justificativa', atestado: 'Com atestado ou declaração', combinada: 'Combinada com a loja' };

/** Resumo do mês por pessoa: faltas (sem e com justificativa), atrasos e saídas, com os minutos. */
function absenceSummary(rows, keyOf = (s) => s.toLowerCase().trim()) {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r.person);
    const g = map.get(k) || { person: r.person, faltas: 0, faltasSem: 0, atrasos: 0, saidas: 0, minutes: 0 };
    if (r.kind === 'falta') { g.faltas += 1; if (r.justified === 'nao') g.faltasSem += 1; } else {
      if (r.kind === 'atraso') g.atrasos += 1; else g.saidas += 1;
      g.minutes += r.minutes || 0;
    }
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => b.faltasSem - a.faltasSem || b.faltas - a.faltas || b.minutes - a.minutes || a.person.localeCompare(b.person, 'pt-BR'));
}

/** "1h 20min", "45min". */
function minutesLabel(min) {
  const m = Math.max(0, Math.round(min || 0));
  const h = Math.floor(m / 60);
  return h ? `${h}h${m % 60 ? ` ${m % 60}min` : ''}` : `${m}min`;
}

/** Lê "1:20", "1h20", "80" (minutos) ou "1h". Devolve minutos (1 a 720) ou null. */
function parseMinutes(input) {
  const s = String(input ?? '').trim().toLowerCase().replace(/\s/g, '');
  let m = null;
  let r;
  if ((r = /^(\d{1,2})[:h](\d{1,2})(min)?$/.exec(s))) m = Number(r[1]) * 60 + Number(r[2]);
  else if ((r = /^(\d{1,2})h$/.exec(s))) m = Number(r[1]) * 60;
  else if ((r = /^(\d{1,3})(min)?$/.exec(s))) m = Number(r[1]);
  return m != null && m >= 1 && m <= 720 ? m : null;
}

// ---------- 7. Mural de avisos ----------

/** Quem já leu e quem falta, entre as pessoas que deviam ver o aviso. */
function noticeReaders(people, reads) {
  const readBy = new Map(reads.map((r) => [r.user_id, r.read_at]));
  return {
    read: people.filter((p) => readBy.has(p.id)).map((p) => ({ ...p, read_at: readBy.get(p.id) })),
    pending: people.filter((p) => !readBy.has(p.id)),
  };
}

/** Aviso ainda vale (sem data para sair ou até o dia escolhido). */
const noticeActive = (n, today) => !n.archived_at && (!n.expires_on || n.expires_on >= today);

// ---------- 8. Pesquisa de satisfação ----------

/**
 * Nota de recomendação (NPS): quem dá 9 ou 10 recomenda, 7 e 8 são neutros, 0 a 6 não recomendam.
 * NPS = % dos que recomendam − % dos que não recomendam (de −100 a 100).
 */
function npsSummary(answers) {
  const n = answers.length;
  const promoters = answers.filter((a) => a.score >= 9).length;
  const detractors = answers.filter((a) => a.score <= 6).length;
  const passives = n - promoters - detractors;
  return {
    count: n, promoters, passives, detractors,
    nps: n ? Math.round(((promoters - detractors) * 100) / n) : null,
    average: n ? Math.round((answers.reduce((t, a) => t + a.score, 0) * 10) / n) / 10 : null,
    dist: Array.from({ length: 11 }, (_, i) => answers.filter((a) => a.score === i).length),
  };
}

/** Nota de 0 a 10 vinda do formulário, ou null. */
function parseScore(v) {
  const s = String(v ?? '').trim();
  return /^(10|\d)$/.test(s) ? Number(s) : null;
}

// ---------- 9. Recibos ----------

const UNITS = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze',
  'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

function upTo999(n) {
  if (n === 0) return '';
  if (n === 100) return 'cem';
  const parts = [];
  const h = Math.floor(n / 100); const rest = n % 100;
  if (h) parts.push(HUNDREDS[h]);
  if (rest) {
    if (rest < 20) parts.push(UNITS[rest]);
    else { const t = Math.floor(rest / 10); const u = rest % 10; parts.push(u ? `${TENS[t]} e ${UNITS[u]}` : TENS[t]); }
  }
  return parts.join(' e ');
}

/** Número inteiro por extenso (até 999.999.999.999). */
function integerWords(n) {
  if (n === 0) return 'zero';
  const groups = [];
  let x = n;
  while (x > 0) { groups.push(x % 1000); x = Math.floor(x / 1000); }
  const names = [['', ''], ['mil', 'mil'], ['milhão', 'milhões'], ['bilhão', 'bilhões']];
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (!g) continue;
    let words = i === 1 && g === 1 ? '' : upTo999(g);
    if (i > 0) words = `${words}${words ? ' ' : ''}${g === 1 ? names[i][0] : names[i][1]}`;
    parts.push({ words, g, i });
  }
  // O último grupo leva "e" quando é menor que 100 ou é centena redonda ("mil e cem", "dois mil e cinquenta", "um milhão e duzentos mil").
  return parts.map((p, k) => {
    if (k === 0) return p.words;
    const last = k === parts.length - 1;
    return `${last && (p.g < 100 || p.g % 100 === 0) ? ' e ' : ' '}${p.words}`;
  }).join('');
}

/** Valor em reais por extenso: "cento e vinte e três reais e quarenta e cinco centavos". */
function moneyWords(cents) {
  const c = Math.round(Math.abs(Number(cents) || 0));
  const reais = Math.floor(c / 100); const cs = c % 100;
  const parts = [];
  if (reais) {
    const w = integerWords(reais);
    // "um milhão de reais", "dois milhões de reais": milhão redondo leva "de".
    const de = reais >= 1000000 && reais % 1000000 === 0 ? ' de' : '';
    parts.push(`${w}${de} ${reais === 1 ? 'real' : 'reais'}`);
  }
  if (cs) parts.push(`${integerWords(cs)} ${cs === 1 ? 'centavo' : 'centavos'}`);
  return parts.length ? parts.join(' e ') : 'zero real';
}

const PAY_METHODS = { dinheiro: 'Dinheiro', pix: 'Pix', transferencia: 'Transferência', cheque: 'Cheque', cartao: 'Cartão' };

/** CPF (11 números) ou CNPJ (14) com os dígitos conferidos; devolve só os números, '' quando vazio, ou null quando errado. */
function parseDoc(input) {
  const d = String(input ?? '').replace(/\D/g, '');
  if (!d) return '';
  if (/^(\d)\1+$/.test(d)) return null;
  const check = (digits, weights) => { const s = weights.reduce((t, w, i) => t + Number(digits[i]) * w, 0); const r = s % 11; return r < 2 ? 0 : 11 - r; };
  if (d.length === 11) {
    const w1 = [10, 9, 8, 7, 6, 5, 4, 3, 2]; const w2 = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
    return check(d, w1) === Number(d[9]) && check(d, w2) === Number(d[10]) ? d : null;
  }
  if (d.length === 14) {
    const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]; const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    return check(d, w1) === Number(d[12]) && check(d, w2) === Number(d[13]) ? d : null;
  }
  return null;
}

/** CPF ou CNPJ com pontos. */
function docLabel(d) {
  if (!d) return '';
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return d;
}

// ---------- 10. Agenda de impostos e obrigações ----------

const OBLIGATION_KINDS = { imposto: 'Imposto', trabalhista: 'Folha e encargos', declaracao: 'Declaração', licenca: 'Licença e taxa', outro: 'Outro' };
const OBLIGATION_SHIFT = { adiar: 'Passa para o próximo dia útil', antecipar: 'Antecipa para o dia útil anterior', manter: 'Fica no mesmo dia' };
// Sugestões para começar. As datas mudam com a lei e com a cidade: a loja confere com o contador.
const OBLIGATION_PRESETS = [
  { key: 'das', name: 'DAS do Simples Nacional', kind: 'imposto', frequency: 'mensal', due_day: 20, shift: 'adiar' },
  { key: 'fgts', name: 'FGTS (FGTS Digital)', kind: 'trabalhista', frequency: 'mensal', due_day: 20, shift: 'antecipar' },
  { key: 'inss', name: 'INSS da folha (DCTFWeb)', kind: 'trabalhista', frequency: 'mensal', due_day: 20, shift: 'antecipar' },
  { key: 'salarios', name: 'Pagamento dos salários', kind: 'trabalhista', frequency: 'mensal', due_day: 5, shift: 'antecipar' },
  { key: 'defis', name: 'DEFIS (declaração anual do Simples)', kind: 'declaracao', frequency: 'anual', due_day: 31, due_month: 3, shift: 'manter' },
  { key: 'dasn', name: 'DASN-SIMEI (declaração anual do MEI)', kind: 'declaracao', frequency: 'anual', due_day: 31, due_month: 5, shift: 'manter' },
  { key: 'alvara', name: 'Taxa do alvará de funcionamento', kind: 'licenca', frequency: 'anual', due_day: 30, due_month: 4, shift: 'manter' },
];

/** O período de uma obrigação num dia: "AAAA-MM" (mensal) ou "AAAA" (anual). */
const periodOf = (ob, month) => (ob.frequency === 'anual' ? month.slice(0, 4) : month);

/** Dia útil anterior (ou o próprio dia). */
function previousBusinessDay(day, extra) {
  let d = day;
  for (let i = 0; i < 15; i++) {
    if (nextBusinessDay(d, extra) === d) return d;
    d = addDays(d, -1);
  }
  return d;
}

/** Vencimento de uma obrigação num período, já ajustado para dia útil se a loja escolheu. */
function obligationDue(ob, period, extra = null) {
  const month = ob.frequency === 'anual' ? `${period}-${two(ob.due_month || 1)}` : period;
  const raw = dayIn(month, ob.due_day);
  if (ob.shift === 'adiar') return nextBusinessDay(raw, extra);
  if (ob.shift === 'antecipar') return previousBusinessDay(raw, extra);
  return raw;
}

/**
 * Agenda de uma obrigação: os períodos de 3 meses para trás até 2 meses para a frente (mensal) ou do ano passado ao que vem
 * (anual), cada um com o vencimento e a situação: feito, atrasado, hoje, vence (em até 7 dias) ou futuro.
 */
function obligationAgenda(ob, done, today, extra = null) {
  const month = today.slice(0, 7);
  const periods = ob.frequency === 'anual'
    ? [-1, 0, 1].map((k) => String(Number(today.slice(0, 4)) + k))
    : [-3, -2, -1, 0, 1, 2].map((k) => shiftMonth(month, k));
  const doneBy = new Map(done.map((d) => [d.period, d]));
  const startMonth = (ob.created_at || '').slice(0, 7);
  return periods.map((period) => {
    const due = obligationDue(ob, period, extra);
    const d = doneBy.get(period);
    const left = daysBetween(today, due);
    // O que venceu antes de a obrigação ser cadastrada não conta como atrasado.
    const before = startMonth && due.slice(0, 7) < startMonth;
    const state = d ? 'feito' : left < 0 ? (before ? 'antes' : 'atrasado') : left === 0 ? 'hoje' : left <= 7 ? 'vence' : 'futuro';
    return { period, due, left, state, done: d || null };
  });
}

module.exports = {
  daysBetween, shiftMonth, dayIn,
  memberUsage, companyClosing, companyChargeText, byMemberTotals,
  firstInvoiceMonth, splitInstallments, cardInstallments, cardInvoice, cardOpenInfo,
  CONTRACT_KINDS, ADJUST_INDEX, contractStatus, nextAdjustment, renewEnd, adjustPct,
  projectSummary,
  COURSES, trainingStatus, trainingExpiry, trainingsByPerson,
  ABSENCE_KINDS, ABSENCE_JUSTIFY, absenceSummary, minutesLabel, parseMinutes,
  noticeReaders, noticeActive,
  npsSummary, parseScore,
  integerWords, moneyWords, PAY_METHODS, parseDoc, docLabel,
  OBLIGATION_KINDS, OBLIGATION_SHIFT, OBLIGATION_PRESETS, periodOf, previousBusinessDay, obligationDue, obligationAgenda,
};
