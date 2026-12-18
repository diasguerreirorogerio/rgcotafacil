'use strict';

// Contas da décima sétima rodada, sem banco: cartão fidelidade, adiantamentos da equipe, comissão dos vendedores, férias
// da equipe, veículo da loja, entregas para clientes, orçamentos para clientes, divisão das gorjetas, uniformes e EPIs e
// pagamento da equipe.

const { addDays } = require('./payterms');

const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const personKey = (s) => String(s || '').trim().toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

/** Divide centavos por pesos (maior resto): a soma das partes é sempre o total. */
function splitCents(total, weights) {
  const sum = weights.reduce((t, w) => t + (w > 0 ? w : 0), 0);
  if (!(sum > 0) || !(total >= 0)) return weights.map(() => 0);
  const raw = weights.map((w) => (w > 0 ? (total * w) / sum : 0));
  const parts = raw.map(Math.floor);
  let left = total - parts.reduce((t, p) => t + p, 0);
  const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length; k++, left--) parts[order[k].i] += 1;
  return parts;
}

/** Lê "DD/MM" ou "AAAA-MM-DD" e devolve "MM-DD" do aniversário. null quando vazio, NaN quando não dá para ler. */
function parseBirthday(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/);
  let d; let mo;
  if (m) { d = Number(m[1]); mo = Number(m[2]); } else {
    m = s.match(/^\d{4}-(\d{2})-(\d{2})$/);
    if (!m) return NaN;
    mo = Number(m[1]); d = Number(m[2]);
  }
  const max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (!max || d < 1 || d > max) return NaN;
  return `${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// ---------- 1. Cartão fidelidade ----------

const LOYALTY_DEFAULT = { cents_per_point: 1000, points_goal: 10, reward: 'Um prêmio da loja' };

/** Pontos de uma compra: um ponto a cada "centsPerPoint" gastos, sem arredondar para cima. */
const pointsFor = (amountCents, centsPerPoint) => (amountCents > 0 && centsPerPoint > 0 ? Math.floor(amountCents / centsPerPoint) : 0);

/** Saldo e resumo de um cliente a partir dos lançamentos. */
function loyaltyBalance(entries, goal) {
  const points = entries.reduce((t, e) => t + e.points, 0);
  const spent = entries.filter((e) => e.kind === 'compra').reduce((t, e) => t + (e.amount_cents || 0), 0);
  const rewards = entries.filter((e) => e.kind === 'resgate').length;
  const last = entries.filter((e) => e.kind === 'compra').map((e) => e.created_at).sort().pop() || null;
  return { points, spent, rewards, last, ready: goal > 0 && points >= goal, missing: goal > 0 ? Math.max(0, goal - points) : null };
}

/** Clientes que fazem aniversário nos próximos "days" dias (contando hoje), do mais próximo ao mais longe. */
function upcomingBirthdays(customers, today, days = 30) {
  const out = [];
  for (const c of customers) {
    if (!c.birthday) continue;
    for (let k = 0; k < days; k++) {
      const d = addDays(today, k);
      if (d.slice(5) === c.birthday || (c.birthday === '02-29' && d.slice(5) === '02-28' && Number(d.slice(0, 4)) % 4 !== 0)) { out.push({ c, day: d, inDays: k }); break; }
    }
  }
  return out.sort((a, b) => a.inDays - b.inDays || a.c.name.localeCompare(b.c.name, 'pt-BR'));
}

// ---------- 2. Adiantamentos da equipe ----------

/** Adiantamentos por pessoa: em aberto (ainda não descontados) e o total do mês. */
function advancesByPerson(rows, month) {
  const map = new Map();
  for (const r of rows) {
    const k = personKey(r.person);
    if (!map.has(k)) map.set(k, { person: r.person, open: 0, openCount: 0, month: 0 });
    const p = map.get(k);
    if (!r.settled_on) { p.open += r.amount_cents; p.openCount += 1; }
    if (r.given_on.slice(0, 7) === month) p.month += r.amount_cents;
  }
  return [...map.values()].filter((p) => p.open || p.month).sort((a, b) => b.open - a.open || a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 3. Comissão dos vendedores ----------

const commissionOf = (amountCents, pct) => Math.round((amountCents * pct) / 100);

/** Vendas e comissão do mês por vendedor, do que mais vendeu ao que menos vendeu. */
function commissionReport(sales) {
  const map = new Map();
  for (const s of sales) {
    const k = personKey(s.person);
    if (!map.has(k)) map.set(k, { person: s.person, sold: 0, commission: 0, count: 0 });
    const p = map.get(k);
    p.sold += s.amount_cents; p.commission += commissionOf(s.amount_cents, s.pct); p.count += 1;
  }
  const rows = [...map.values()].sort((a, b) => b.sold - a.sold || a.person.localeCompare(b.person, 'pt-BR'));
  return { rows, sold: rows.reduce((t, r) => t + r.sold, 0), commission: rows.reduce((t, r) => t + r.commission, 0) };
}

// ---------- 4. Férias da equipe ----------

const VACATION_MAX_DAYS = 60;
const vacationDays = (v) => daysBetween(v.starts_on, v.ends_on) + 1;

/** Situação das férias em relação a hoje e quem sai junto no mesmo período. */
function vacationPlan(vacations, today) {
  const rows = vacations.map((v) => ({
    v, days: vacationDays(v),
    status: v.ends_on < today ? 'passou' : v.starts_on <= today ? 'agora' : 'vai',
    startsIn: v.starts_on > today ? daysBetween(today, v.starts_on) : 0,
    overlaps: [],
  }));
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i].v; const b = rows[j].v;
      if (personKey(a.person) === personKey(b.person)) continue;
      if ((a.store_id || null) !== (b.store_id || null) && a.store_id && b.store_id) continue;
      if (a.starts_on <= b.ends_on && b.starts_on <= a.ends_on) { rows[i].overlaps.push(b.person); rows[j].overlaps.push(a.person); }
    }
  }
  rows.sort((x, y) => x.v.starts_on.localeCompare(y.v.starts_on) || x.v.person.localeCompare(y.v.person, 'pt-BR'));
  return { away: rows.filter((r) => r.status === 'agora'), next: rows.filter((r) => r.status === 'vai'), past: rows.filter((r) => r.status === 'passou').reverse() };
}

/** Dias de um ano (AAAA) que caem dentro das férias, por pessoa. */
function vacationDaysInYear(vacations, year) {
  const map = new Map();
  const from = `${year}-01-01`; const to = `${year}-12-31`;
  for (const v of vacations) {
    const s = v.starts_on > from ? v.starts_on : from;
    const e = v.ends_on < to ? v.ends_on : to;
    if (s > e) continue;
    const k = personKey(v.person);
    if (!map.has(k)) map.set(k, { person: v.person, days: 0 });
    map.get(k).days += daysBetween(s, e) + 1;
  }
  return [...map.values()].sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 5. Veículo da loja ----------

const VEHICLE_KINDS = { abastecimento: 'Abastecimento', manutencao: 'Manutenção', documento: 'IPVA, seguro e licenciamento', multa: 'Multa', outro: 'Outro' };

/**
 * Números do veículo: consumo (km/l) entre abastecimentos de tanque cheio, custo por km no período e gasto por tipo.
 * logs: [{ kind, day, odometer, liters, amount_cents, full_tank }].
 */
function vehicleStats(logs, today, days = 90) {
  const since = addDays(today, -(days - 1));
  const recent = logs.filter((l) => l.day >= since && l.day <= today);
  const byKind = Object.keys(VEHICLE_KINDS).map((k) => ({ kind: k, label: VEHICLE_KINDS[k], cents: recent.filter((l) => l.kind === k).reduce((t, l) => t + l.amount_cents, 0) }))
    .filter((x) => x.cents > 0);
  const spent = recent.reduce((t, l) => t + l.amount_cents, 0);
  const odo = logs.filter((l) => l.odometer != null).sort((a, b) => a.day.localeCompare(b.day) || a.odometer - b.odometer || a.id - b.id);
  const odoRecent = odo.filter((l) => l.day >= since);
  const km = odoRecent.length >= 2 ? odoRecent[odoRecent.length - 1].odometer - odoRecent[0].odometer : null;
  // Custo por km: o que foi gasto depois da primeira leitura do período, dividido pelos km rodados.
  const costAfterFirst = odoRecent.length >= 2 ? recent.filter((l) => l.day > odoRecent[0].day || (l.day === odoRecent[0].day && l.id > odoRecent[0].id)).reduce((t, l) => t + l.amount_cents, 0) : null;
  const perKm = km > 0 ? Math.round(costAfterFirst / km) : null;
  // Consumo: do tanque cheio anterior até o tanque cheio seguinte, somando os litros postos no meio.
  const fuels = logs.filter((l) => l.kind === 'abastecimento' && l.odometer != null && l.liters > 0)
    .sort((a, b) => a.day.localeCompare(b.day) || a.odometer - b.odometer || a.id - b.id);
  const fills = [];
  let start = null; let liters = 0;
  for (const f of fuels) {
    if (start) liters += f.liters;
    if (f.full_tank) {
      if (start && f.odometer > start.odometer && liters > 0) fills.push({ day: f.day, km: f.odometer - start.odometer, liters: round2(liters), kml: round1((f.odometer - start.odometer) / liters) });
      start = f; liters = 0;
    }
  }
  const lastFills = fills.slice(-5);
  const kml = lastFills.length ? round1(lastFills.reduce((t, f) => t + f.km, 0) / lastFills.reduce((t, f) => t + f.liters, 0)) : null;
  const fuelRecent = recent.filter((l) => l.kind === 'abastecimento' && l.liters > 0);
  const litersRecent = fuelRecent.reduce((t, l) => t + l.liters, 0);
  const pricePerLiter = litersRecent > 0 ? Math.round(fuelRecent.reduce((t, l) => t + l.amount_cents, 0) / litersRecent) : null;
  const lastOdo = odo.length ? odo[odo.length - 1].odometer : null;
  // Uma queda de consumo de mais de 15% no último trecho costuma ser pneu, filtro ou motor pedindo revisão.
  const drop = fills.length >= 3 && kml ? round1(((kml - fills[fills.length - 1].kml) / kml) * 100) : null;
  return { days, spent, byKind, km, perKm, kml, fills: lastFills, pricePerLiter, lastOdo, consumptionDrop: drop != null && drop > 15 ? drop : null };
}

/** Confere se a quilometragem cabe entre as leituras de antes e de depois. */
function odometerFits(logs, day, odometer) {
  for (const l of logs) {
    if (l.odometer == null) continue;
    if (l.day < day && l.odometer > odometer) return false;
    if (l.day > day && l.odometer < odometer) return false;
  }
  return true;
}

// ---------- 6. Entregas para clientes ----------

const DELIVERY_STATUS = { separando: 'Separando', saiu: 'Saiu para entrega', entregue: 'Entregue', cancelada: 'Cancelada' };
const DELIVERY_NEXT = { separando: 'saiu', saiu: 'entregue' };
const DELIVERY_PAY = { pago: 'Já pago', dinheiro: 'Dinheiro na entrega', cartao: 'Cartão na entrega', pix: 'Pix na entrega', fiado: 'Fiado' };

/** Total a cobrar na porta e o troco que o entregador leva. */
function deliveryCharge(d) {
  const total = (d.order_cents || 0) + (d.fee_cents || 0);
  const collect = d.payment === 'pago' || d.payment === 'fiado' ? 0 : total;
  const change = d.payment === 'dinheiro' && d.change_for_cents > total ? d.change_for_cents - total : 0;
  return { total, collect, change };
}

/** Resumo do dia por entregador: entregas feitas, taxas e o dinheiro que ele tem que devolver ao caixa. */
function courierSummary(deliveries) {
  const map = new Map();
  for (const d of deliveries) {
    if (d.status === 'cancelada') continue;
    const name = d.courier || 'Sem entregador';
    const k = personKey(name);
    if (!map.has(k)) map.set(k, { courier: name, count: 0, done: 0, fees: 0, cash: 0 });
    const c = map.get(k);
    c.count += 1;
    if (d.status === 'entregue') {
      c.done += 1; c.fees += d.fee_cents || 0;
      if (d.payment === 'dinheiro') c.cash += deliveryCharge(d).total;
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.courier.localeCompare(b.courier, 'pt-BR'));
}

// ---------- 7. Orçamentos para clientes ----------

const CQ_STATUS = { aberto: 'Em aberto', aceito: 'Aceito', recusado: 'Recusado' };

/** Total de um orçamento: soma dos itens menos o desconto (nunca abaixo de zero). */
function customerQuoteTotal(items, discountCents = 0) {
  const sub = items.reduce((t, i) => t + Math.round(i.qty * i.unit_cents), 0);
  const discount = Math.min(sub, Math.max(0, discountCents || 0));
  return { sub, discount, total: sub - discount, discountPct: sub > 0 && discount > 0 ? round1((discount / sub) * 100) : null };
}

/** Situação de um orçamento com a validade: em aberto e vencido conta como vencido. */
const quoteState = (q, today) => (q.status === 'aberto' && q.valid_until < today ? 'vencido' : q.status);

/** Quantos orçamentos dos últimos "days" dias viraram venda. */
function quoteConversion(quotes, today, days = 90) {
  const since = addDays(today, -(days - 1));
  const recent = quotes.filter((q) => q.created_at.slice(0, 10) >= since);
  const decided = recent.filter((q) => q.status !== 'aberto' || q.valid_until < today);
  const won = recent.filter((q) => q.status === 'aceito');
  const wonCents = won.reduce((t, q) => t + (q.total_cents || 0), 0);
  return { count: recent.length, decided: decided.length, won: won.length, wonCents, pct: decided.length ? round1((won.length / decided.length) * 100) : null };
}

// ---------- 8. Divisão das gorjetas ----------

const TIP_METHODS = { igual: 'Partes iguais', horas: 'Pelas horas trabalhadas' };

/**
 * Lê a lista de quem divide: uma pessoa por linha (ou separadas por vírgula), com as horas depois, como "Ana 8" ou "Bruno; 6,5".
 * Devolve [{ person, hours }] ou null quando uma linha não dá para ler.
 */
function parseTipPeople(text) {
  let parts = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  // Numa linha só e sem horas, aceita os nomes separados por vírgula ("Ana, Bruno, Carla").
  if (parts.length === 1 && !/\d/.test(parts[0])) parts = parts[0].split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length || parts.length > 40) return null;
  const out = []; const seen = new Set();
  for (const p of parts) {
    const m = p.match(/^(.+?)(?:(?:\s*[;:]\s*|\s+)(\d{1,2}(?:[.,]\d{1,2})?)\s*h?)?$/i);
    if (!m) return null;
    const person = m[1].trim().slice(0, 60);
    if (/\d/.test(person)) return null;
    const hours = m[2] ? Number(m[2].replace(',', '.')) : null;
    if (!person || (hours != null && (hours <= 0 || hours > 24))) return null;
    const k = personKey(person);
    if (seen.has(k)) return null;
    seen.add(k);
    out.push({ person, hours });
  }
  return out;
}

/** Divide a gorjeta. Pelas horas, todo mundo precisa ter horas; partes iguais ignora as horas. */
function splitTips(amountCents, people, method) {
  if (!people.length || !(amountCents > 0)) return null;
  if (method === 'horas' && people.some((p) => !(p.hours > 0))) return null;
  const weights = people.map((p) => (method === 'horas' ? p.hours : 1));
  const cents = splitCents(amountCents, weights);
  return people.map((p, i) => ({ person: p.person, hours: p.hours, cents: cents[i] }));
}

/** Total de gorjeta por pessoa num conjunto de divisões. */
function tipsByPerson(pools) {
  const map = new Map();
  for (const pool of pools) {
    for (const s of pool.shares) {
      const k = personKey(s.person);
      if (!map.has(k)) map.set(k, { person: s.person, cents: 0, days: 0 });
      const p = map.get(k); p.cents += s.cents; p.days += 1;
    }
  }
  return [...map.values()].sort((a, b) => b.cents - a.cents || a.person.localeCompare(b.person, 'pt-BR'));
}

// ---------- 9. Uniformes e EPIs ----------

const GEAR_KINDS = { uniforme: 'Uniforme', epi: 'EPI', outro: 'Outro' };
const GEAR_SUGGESTIONS = ['Camiseta', 'Avental', 'Touca', 'Boné', 'Calça', 'Sapato de segurança', 'Bota de borracha', 'Luva térmica', 'Luva de malha de aço', 'Japona para câmara fria', 'Protetor auricular', 'Máscara'];

/** Situação de uma entrega: devolvida, trocar (venceu o prazo de troca), trocar logo (em até 15 dias) ou em uso. */
function gearStatus(g, today) {
  if (g.returned_on) return { state: 'devolvido', replaceOn: null };
  if (!g.replace_days) return { state: 'uso', replaceOn: null };
  const replaceOn = addDays(g.given_on, g.replace_days);
  const inDays = daysBetween(today, replaceOn);
  return { state: inDays < 0 ? 'vencido' : inDays <= 15 ? 'logo' : 'uso', replaceOn, inDays };
}

// ---------- 10. Pagamento da equipe ----------

/**
 * Junta o mês de cada pessoa: salário combinado, comissão, gorjetas, menos os adiantamentos em aberto até o fim do mês.
 * Devolve [{ person, salary, commission, tips, advances, advanceIds, net, closing }].
 */
function payMonth({ salaries, commissions, tips, advances, closings, month }) {
  const end = `${month}-31`;
  const map = new Map();
  const row = (name) => {
    const k = personKey(name);
    if (!map.has(k)) map.set(k, { person: String(name).trim(), salary: 0, commission: 0, tips: 0, advances: 0, advanceIds: [], closing: null });
    return map.get(k);
  };
  for (const s of salaries) row(s.person).salary = s.salary_cents;
  for (const c of commissions) row(c.person).commission += c.commission;
  for (const t of tips) row(t.person).tips += t.cents;
  for (const a of advances) {
    if (a.settled_on || a.given_on > end) continue;
    const r = row(a.person); r.advances += a.amount_cents; r.advanceIds.push(a.id);
  }
  for (const c of closings) { const r = row(c.person); r.closing = c; }
  return [...map.values()]
    .map((r) => ({ ...r, net: r.closing ? r.closing.net_cents : r.salary + r.commission + r.tips - r.advances }))
    .sort((a, b) => a.person.localeCompare(b.person, 'pt-BR'));
}

module.exports = {
  daysBetween, personKey, splitCents, parseBirthday,
  LOYALTY_DEFAULT, pointsFor, loyaltyBalance, upcomingBirthdays,
  advancesByPerson,
  commissionOf, commissionReport,
  VACATION_MAX_DAYS, vacationDays, vacationPlan, vacationDaysInYear,
  VEHICLE_KINDS, vehicleStats, odometerFits,
  DELIVERY_STATUS, DELIVERY_NEXT, DELIVERY_PAY, deliveryCharge, courierSummary,
  CQ_STATUS, customerQuoteTotal, quoteState, quoteConversion,
  TIP_METHODS, parseTipPeople, splitTips, tipsByPerson,
  GEAR_KINDS, GEAR_SUGGESTIONS, gearStatus,
  payMonth,
};
