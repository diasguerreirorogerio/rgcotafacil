'use strict';

// Planos e pagamento por Pix.

const { fromSql } = require('../core/plans');
const { BillingUnavailable } = require('../billing/service');
const { storesOf } = require('../stores');

function registerPlanos(app, ctx) {
  const { db, cfg, ps, billing, wrap, accountInfo, send, ownerOnly, needLogin, notFound, v } = ctx;

  // ---------- Planos e pagamento ----------

  const plansPage = (req, res, extra = {}, status = 200) => {
    const account = accountInfo(req.user.account_id);
    send(res, {
      title: 'Planos', user: req.user,
      body: v.plansPage({
        account, plans: ps().plans, isOwner: !req.user.owner_id, billing: billing.provider ? billing.provider.label : null,
        payments: billing.recentPayments(req.user.account_id), limitHit: req.query.motivo === 'limite', storesHit: req.query.motivo === 'lojas',
        stores: storesOf(db, req.user.account_id).length, ...extra,
      }),
    }, status);
  };

  app.get('/planos', needLogin, (req, res) => plansPage(req, res));

  app.post('/planos/assinar', needLogin, ownerOnly, wrap(async (req, res) => {
    if (!ps().plansEnabled) return res.redirect('/planos');
    try {
      const p = await billing.startCharge(req.user.account_id, 'pro');
      res.redirect(303, `/planos/pagamento/${p.id}`);
    } catch (err) {
      if (!(err instanceof BillingUnavailable)) console.error(err);
      const msg = err instanceof BillingUnavailable
        ? 'A assinatura ainda não está disponível: o pagamento por Pix não foi configurado neste servidor.'
        : 'Não deu para gerar o Pix agora. Tente de novo em alguns minutos.';
      plansPage(req, res, { error: msg }, err instanceof BillingUnavailable ? 503 : 502);
    }
  }));

  const loadPayment = (req, res, next) => {
    const p = billing.payment(Number(req.params.pid), req.user.account_id);
    if (!p) return notFound(req, res);
    req.payment = p;
    next();
  };

  const secondsLeft = (p) => Math.max(0, Math.floor((fromSql(p.expires_at).getTime() - cfg.now().getTime()) / 1000));

  // Abrir a tela também confere na Efí, então quem está sem JavaScript vê o pagamento ao recarregar.
  app.get('/planos/pagamento/:pid', needLogin, loadPayment, wrap(async (req, res) => {
    const payment = await billing.check(req.payment);
    send(res, {
      title: 'Pagar com Pix', user: req.user,
      body: v.paymentPage({ payment, plan: ps().plans[payment.plan], account: accountInfo(req.user.account_id), secondsLeft: secondsLeft(payment) }),
    });
  }));

  // A tela do Pix pergunta aqui a cada poucos segundos e se atualiza sozinha quando o pagamento chega.
  app.get('/planos/pagamento/:pid/situacao', needLogin, loadPayment, wrap(async (req, res) => {
    const p = await billing.check(req.payment);
    res.set('Cache-Control', 'no-store');
    res.json({ status: p.status, segundos: p.status === 'pendente' ? secondsLeft(p) : 0 });
  }));

  app.reconcilePayments = () => billing.reconcile();
}

module.exports = { registerPlanos };
