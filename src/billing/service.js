'use strict';

// Assinatura do plano Pro paga por Pix: cada pagamento soma `days` dias ao vencimento.
// Não há cobrança automática: perto do vencimento a tela oferece renovar, e depois de vencer
// a loja volta sozinha para o plano Grátis.

const crypto = require('node:crypto');
const { toSql, fromSql, effectivePlan, extendPeriod } = require('../core/plans');

const TXID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** txid do padrão do Pix: 26 a 35 letras e números. Usamos 32. */
function newTxid() {
  const bytes = crypto.randomBytes(32);
  let s = '';
  for (const b of bytes) s += TXID_CHARS[b % TXID_CHARS.length];
  return s;
}

class BillingUnavailable extends Error {}

/**
 * provider, plans e chargeMinutes podem ser valores ou funções: com funções, uma mudança feita na
 * área de administração vale na hora, sem reiniciar.
 */
function billingService(db, { provider: providerOpt = null, plans: plansOpt, now = () => new Date(), chargeMinutes: minutesOpt = 60, checkGapMs = 10000 } = {}) {
  const value = (v) => (typeof v === 'function' ? v() : v);
  const getProvider = () => value(providerOpt) || null;
  const getPlans = () => value(plansOpt);
  const q = {
    sub: db.prepare('SELECT * FROM subscriptions WHERE account_id = ?'),
    upsertSub: db.prepare(`INSERT INTO subscriptions (account_id, plan, current_period_end, source, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(account_id) DO UPDATE SET plan = excluded.plan, current_period_end = excluded.current_period_end,
        source = excluded.source, updated_at = excluded.updated_at`),
    payment: db.prepare('SELECT * FROM payments WHERE id = ? AND account_id = ?'),
    byTxid: db.prepare('SELECT * FROM payments WHERE txid = ?'),
    openPayment: db.prepare(`SELECT * FROM payments WHERE account_id = ? AND plan = ? AND status = 'pendente'
      AND expires_at > ? ORDER BY id DESC LIMIT 1`),
    recent: db.prepare('SELECT * FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT ?'),
    pending: db.prepare(`SELECT * FROM payments WHERE status = 'pendente'`),
  };

  const subOf = (accountId) => q.sub.get(accountId) || null;
  const planOf = (accountId) => effectivePlan(subOf(accountId), now());

  /** Cria (ou reaproveita, se ainda vale) a cobrança Pix do plano. Devolve a linha de payments. */
  async function startCharge(accountId, planId = 'pro') {
    const provider = getProvider();
    const plans = getPlans();
    const chargeMinutes = value(minutesOpt);
    if (!provider) throw new BillingUnavailable('A cobrança ainda não está ligada a um meio de pagamento.');
    const plan = plans[planId];
    if (!plan || !(plan.priceCents > 0)) throw new Error('Plano sem preço.');
    // Uma cobrança aberta com mais de 5 minutos de validade é reaproveitada, para não gerar várias.
    const open = q.openPayment.get(accountId, planId, toSql(now().getTime() + 5 * 60 * 1000));
    if (open && open.amount_cents === plan.priceCents) return open;

    const txid = newTxid();
    const expiresAt = toSql(now().getTime() + chargeMinutes * 60 * 1000);
    const id = db.prepare(`INSERT INTO payments (account_id, provider, txid, plan, days, amount_cents, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(accountId, provider.name, txid, planId, plan.days, plan.priceCents, expiresAt).lastInsertRowid;
    try {
      const charge = await provider.createCharge({
        txid, amountCents: plan.priceCents, expiresSeconds: chargeMinutes * 60,
        description: `Cota Fácil, plano ${plan.label} por ${plan.days} dias`,
      });
      db.prepare('UPDATE payments SET copia_e_cola = ?, qr_image = ? WHERE id = ?').run(charge.copiaECola, charge.qrImage || '', id);
    } catch (err) {
      db.prepare('DELETE FROM payments WHERE id = ?').run(id);
      throw err;
    }
    return q.payment.get(id, accountId);
  }

  /**
   * Marca como paga e soma os dias. Só vale uma vez por cobrança e só se o valor pago cobre o preço.
   * Devolve true quando ativou agora.
   */
  function confirmPaid(txid, { amountCents, endToEndId }) {
    return db.transaction(() => {
      const p = q.byTxid.get(txid);
      if (!p || p.status !== 'pendente') return false;
      if (!(amountCents >= p.amount_cents)) return false;
      const t = now();
      db.prepare(`UPDATE payments SET status = 'paga', paid_at = ?, end_to_end_id = ? WHERE id = ? AND status = 'pendente'`)
        .run(toSql(t), endToEndId || null, p.id);
      const sub = subOf(p.account_id);
      const currentEnd = sub && sub.plan === p.plan ? sub.current_period_end : null;
      q.upsertSub.run(p.account_id, p.plan, extendPeriod(currentEnd, t, p.days), 'pix');
      return true;
    })();
  }

  /** Consulta na Efí uma cobrança pendente; ativa se foi paga, encerra se venceu. Devolve a linha atualizada. */
  async function refresh(payment) {
    const provider = getProvider();
    if (!payment || payment.status !== 'pendente' || !provider) return payment;
    const c = await provider.getCharge(payment.txid);
    if (c.state === 'paga') confirmPaid(payment.txid, c);
    else if (c.state === 'expirada' || fromSql(payment.expires_at) <= now()) {
      db.prepare(`UPDATE payments SET status = 'expirada' WHERE id = ? AND status = 'pendente'`).run(payment.id);
    }
    return q.byTxid.get(payment.txid);
  }

  // Última consulta à Efí de cada cobrança, para a tela que confere sozinha não consultar a cada segundo.
  const lastCheck = new Map();

  /**
   * Consulta usada pela tela do Pix enquanto espera o pagamento: no máximo uma ida à Efí a cada
   * `checkGapMs` por cobrança. Erro na consulta não derruba a tela: devolve a linha como está.
   */
  async function check(payment) {
    if (!payment || payment.status !== 'pendente') return payment;
    const t = Date.now();
    if (t - (lastCheck.get(payment.id) || 0) < checkGapMs) return payment;
    lastCheck.set(payment.id, t);
    try { return (await refresh(payment)) || payment; } catch (err) { console.error(err); return payment; }
  }

  /** Confere todas as cobranças pendentes, caso um aviso de pagamento da Efí tenha se perdido. */
  async function reconcile() {
    let changed = 0;
    for (const p of q.pending.all()) {
      try {
        const after = await refresh(p);
        if (after && after.status !== 'pendente') { changed++; lastCheck.delete(p.id); }
      } catch (err) { console.error(err); }
    }
    return changed;
  }

  /**
   * Aviso de Pix recebido. O corpo do aviso só diz qual cobrança olhar: a confirmação
   * vem de uma consulta à própria Efí, para um aviso falso não ativar plano.
   */
  async function handleWebhook(items) {
    const provider = getProvider();
    let activated = 0;
    for (const it of items) {
      const p = q.byTxid.get(it.txid);
      if (!p || p.status !== 'pendente') continue;
      const c = await provider.getCharge(p.txid);
      if (c.state === 'paga' && confirmPaid(p.txid, c)) activated++;
    }
    return activated;
  }

  /** Para uso manual (script de linha de comando): dá ou tira o Pro sem pagamento. */
  function setManual(accountId, planId, days) {
    const end = planId === 'pro' && days ? extendPeriod(null, now(), days) : null;
    q.upsertSub.run(accountId, planId, end, 'manual');
  }

  /** Soma dias de cortesia ao plano (a partir do vencimento atual, ou de agora se já venceu). */
  function addDays(accountId, planId, days) {
    const sub = subOf(accountId);
    const currentEnd = sub && sub.plan === planId ? sub.current_period_end : null;
    q.upsertSub.run(accountId, planId, extendPeriod(currentEnd, now(), days), 'manual');
  }

  return {
    get provider() { return getProvider(); },
    subOf, planOf, startCharge, confirmPaid, refresh, check, reconcile, handleWebhook, setManual, addDays,
    payment: (id, accountId) => q.payment.get(id, accountId),
    recentPayments: (accountId, n = 5) => q.recent.all(accountId, n),
  };
}

module.exports = { billingService, BillingUnavailable, newTxid };
