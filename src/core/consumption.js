'use strict';

// Consumo médio de um produto pelas compras recentes, para sugerir quanto comprar para cobrir alguns dias.

const { daysBetween } = require('./stock');

const dayOf = (sql) => String(sql || '').slice(0, 10);

/**
 * bought: compras do produto ({ qty, recorded_at }). today: "AAAA-MM-DD".
 * Usa as compras dos últimos windowDays dias. O que foi comprado na última compra ainda está sendo consumido, então
 * a média é o total comprado antes dela dividido pelos dias entre a primeira e a última compra.
 * Devolve { perDay, perWeek, purchases } ou null quando há menos de 2 compras em dias diferentes.
 */
function averageConsumption(bought, today, { windowDays = 120 } = {}) {
  const byDay = new Map();
  for (const r of bought) {
    const d = dayOf(r.recorded_at);
    if (!d || daysBetween(d, today) > windowDays || daysBetween(d, today) < 0) continue;
    byDay.set(d, (byDay.get(d) || 0) + Number(r.qty || 0));
  }
  const days = [...byDay.keys()].sort();
  if (days.length < 2) return null;
  const span = daysBetween(days[0], days[days.length - 1]);
  if (span < 1) return null;
  const used = days.slice(0, -1).reduce((sum, d) => sum + byDay.get(d), 0);
  if (!(used > 0)) return null;
  const perDay = used / span;
  return { perDay, perWeek: perDay * 7, purchases: days.length };
}

/** Quanto comprar para cobrir coverDays, tirando o estoque que já tem (quando informado). Arredonda para cima. */
function qtyForCover(avg, coverDays, stockQty = null) {
  if (!avg || !(coverDays > 0)) return null;
  const need = avg.perDay * coverDays - (stockQty != null && stockQty > 0 ? stockQty : 0);
  if (need <= 0) return 0;
  return need >= 10 ? Math.ceil(need) : Math.ceil(need * 10) / 10;
}

const fmtQty = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: n >= 10 ? 0 : 1 });

module.exports = { averageConsumption, qtyForCover, fmtQty };
