'use strict';

// Área de quem administra o sistema.

const { monthKey } = require('../core/plans');
const { messages } = require('../mail');
const { registerPrivacidade } = require('../privacidade');
const { logActivity } = require('../activity');
const { pageOf, searchText, matches } = require('../core/paging');
const { toSqlUtc, sqlToDate, spMonthRange, spDay } = require('../core/dates');

function registerAdministracao(app, ctx) {
  const {
    db, cfg, HOUR, settings, mail, ps, billing, wrap, isAdmin, send, forbidden, baseUrl, needUser, needLogin, tokens, notFound,
    checkPassword, v, clean, hooks,
  } = ctx;

  // ---------- Administração (só para quem administra o sistema) ----------

  // Para os outros, a área nem aparece: responde como página que não existe.
  const adminOnly = (req, res, next) => (req.user && req.user.isAdmin ? next() : notFound(req, res));
  const privacy = registerPrivacidade(app, {
    db, cfg, send, needUser, needLogin, adminOnly, notFound, forbidden, clean, logActivity, mail, messages, checkPassword, isAdmin,
  });
  const ADMIN_OK = {
    planos: 'Planos salvos. Já valem para todas as lojas.',
    padrao: 'Planos voltaram aos valores do arquivo .env do servidor.',
    pix: 'Cobrança salva.',
    ambiente: 'Cobrança salva. Como o ambiente mudou, envie o Client ID, o Client Secret e o certificado deste ambiente.',
    apagado: 'Cobrança apagada da tela. Agora vale o que estiver no arquivo .env do servidor.',
    loja: 'Plano da loja alterado.',
    duas_etapas: 'Verificação em duas etapas desligada para essa loja. O dono entra só com a senha e pode ligar de novo em Conta.',
    email: 'E-mail salvo.',
    email_apagado: 'E-mail apagado da tela. Agora vale o que estiver no arquivo .env do servidor.',
    confirmado: 'E-mail da loja marcado como confirmado.',
  };
  const webhookBase = (req) => `${baseUrl(req)}/cobranca/efi`;

  app.get('/admin', needLogin, adminOnly, (req, res) => {
    const conf = ps();
    const owners = db.prepare('SELECT id FROM users WHERE owner_id IS NULL').all();
    const pro = owners.filter((o) => billing.planOf(o.id) === 'pro').length;
    const month = monthKey(cfg.now());
    const quotes = (db.prepare('SELECT SUM(quotes_created) AS n FROM usage WHERE month = ?').get(month) || {}).n || 0;
    const paid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payments
      WHERE status = 'paga' AND paid_at >= ?`).get(spMonthRange(month)[0]);
    // Contas novas por dia nos últimos 30 dias (dia de São Paulo).
    const now = cfg.now();
    const days = [];
    for (let i = 29; i >= 0; i--) days.push({ day: spDay(new Date(now.getTime() - i * 24 * HOUR)), n: 0 });
    const index = new Map(days.map((d, i) => [d.day, i]));
    const recent = db.prepare('SELECT created_at FROM users WHERE owner_id IS NULL AND created_at >= ?')
      .all(toSqlUtc(new Date(now.getTime() - 31 * 24 * HOUR)));
    for (const u of recent) {
      const i = index.get(spDay(sqlToDate(u.created_at)));
      if (i != null) days[i].n++;
    }
    const proShops = db.prepare(`SELECT u.id, u.shop_name, u.email, s.current_period_end FROM users u JOIN subscriptions s ON s.account_id = u.id
      WHERE u.owner_id IS NULL AND s.plan = 'pro' ORDER BY s.current_period_end IS NOT NULL, s.current_period_end`).all()
      .filter((sh) => billing.planOf(sh.id) === 'pro');
    const pixPaid = db.prepare(`SELECT p.amount_cents, p.paid_at, p.days, u.shop_name FROM payments p JOIN users u ON u.id = p.account_id
      WHERE p.status = 'paga' ORDER BY p.paid_at DESC, p.id DESC LIMIT 20`).all();
    const allPaid = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE status = 'paga'`).get();
    const unconfirmed = db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id IS NULL AND email_confirmed_at IS NULL').get().c;
    send(res, {
      title: 'Administração', user: req.user,
      body: v.adminHome({
        conf, shops: owners.length, pro, quotes, paid, efi: settings.efiView(), mail: settings.mailView(),
        days, proShops, pixPaid, allPaid, unconfirmed, backup: cfg.backupStatus ? cfg.backupStatus() : null, extra: hooks.adminBoxes(req),
      }),
    });
  });

  const settingsPage = (req, res, extra = {}, status = 200) => send(res, {
    title: 'Configurações', user: req.user,
    body: v.adminSettings({
      conf: ps(), efi: settings.efiView(), mail: settings.mailView(), adminEmail: req.user.email,
      webhookUrl: webhookBase(req), saved: ADMIN_OK[req.query.ok] || null, ...extra,
    }),
  }, status);

  // E-mail que manda os links de nova senha e de confirmação.
  app.post('/admin/configuracoes/email', needLogin, adminOnly, (req, res) => {
    const r = settings.saveMail(req.body);
    if (r.error) return settingsPage(req, res, { mailError: r.error, mailValues: req.body }, 400);
    res.redirect(303, '/admin/configuracoes?ok=email#email');
  });

  app.post('/admin/configuracoes/email/apagar', needLogin, adminOnly, (req, res) => {
    settings.clearMail();
    res.redirect(303, '/admin/configuracoes?ok=email_apagado#email');
  });

  app.post('/admin/configuracoes/email/testar', needLogin, adminOnly, wrap(async (req, res) => {
    if (!settings.mailConfig()) {
      return settingsPage(req, res, { mailError: 'O envio de e-mail não está ligado. Preencha e salve os dados antes de testar.' }, 409);
    }
    try {
      await mail.send({ to: req.user.email, ...messages.test() });
    } catch (err) {
      return settingsPage(req, res, { mailError: `Não deu para mandar: ${err.message}` }, 502);
    }
    settingsPage(req, res, { mailResult: `E-mail de teste enviado para ${req.user.email}. Confira a caixa de entrada e o spam.` });
  }));

  app.get('/admin/configuracoes', needLogin, adminOnly, (req, res) => settingsPage(req, res));

  app.post('/admin/configuracoes/planos', needLogin, adminOnly, (req, res) => {
    const r = settings.savePlans(req.body);
    if (r.error) return settingsPage(req, res, { planError: r.error, planValues: req.body }, 400);
    res.redirect(303, '/admin/configuracoes?ok=planos');
  });

  app.post('/admin/configuracoes/planos/padrao', needLogin, adminOnly, (req, res) => {
    settings.resetPlans();
    res.redirect(303, '/admin/configuracoes?ok=padrao');
  });

  app.post('/admin/configuracoes/pix', needLogin, adminOnly, (req, res) => {
    const r = settings.saveEfi(req.body);
    // Os segredos digitados não voltam para a tela, nem quando dá erro.
    if (r.error) return settingsPage(req, res, { pixError: r.error }, 400);
    res.redirect(303, `/admin/configuracoes?ok=${r.switched ? 'ambiente' : 'pix'}#cobranca`);
  });

  app.post('/admin/configuracoes/pix/apagar', needLogin, adminOnly, (req, res) => {
    settings.clearEfi();
    res.redirect(303, '/admin/configuracoes?ok=apagado#cobranca');
  });

  // Confere as credenciais na Efí e cadastra o endereço do aviso de pagamento.
  app.post('/admin/configuracoes/pix/testar', needLogin, adminOnly, wrap(async (req, res) => {
    const t = settings.webhookTarget();
    if (!t.provider || typeof t.provider.check !== 'function') {
      return settingsPage(req, res, { pixError: 'A cobrança pela Efí não está ligada. Preencha e salve os dados antes de testar.' }, 409);
    }
    try {
      await t.provider.check();
    } catch (err) {
      return settingsPage(req, res, { pixError: `A Efí não aceitou: ${err.message.replace(/^Efí: /, '')}` }, 502);
    }
    const base = webhookBase(req);
    if (t.source !== 'tela' || !t.hmac) {
      return settingsPage(req, res, { pixResult: 'As credenciais funcionam. O aviso de pagamento destas credenciais do .env se cadastra com npm run efi:webhook.' });
    }
    if (!base.startsWith('https://')) {
      return settingsPage(req, res, { pixResult: 'As credenciais funcionam. O aviso de pagamento só pode ser cadastrado com o sistema em https (preencha PUBLIC_URL).' });
    }
    try {
      await t.provider.registerWebhook(`${base}?hmac=${encodeURIComponent(t.hmac)}&ignorar=`);
    } catch (err) {
      return settingsPage(req, res, { pixError: `As credenciais funcionam, mas a Efí não cadastrou o aviso de pagamento: ${err.message.replace(/^Efí: /, '')}` }, 502);
    }
    settingsPage(req, res, { pixResult: 'Tudo certo: a Efí aceitou as credenciais e o aviso de pagamento foi cadastrado.' });
  }));

  const shopsPage = (req, res, extra = {}) => {
    const month = monthKey(cfg.now());
    const q = searchText(req.query.q);
    const all = db.prepare(`SELECT u.id, u.name, u.shop_name, u.email, u.created_at, u.email_confirmed_at, u.totp_enabled_at, (SELECT delete_on FROM account_deletions d WHERE d.account_id = u.id) AS delete_on,
        (SELECT COUNT(*) FROM users m WHERE m.owner_id = u.id) AS members,
        (SELECT quotes_created FROM usage g WHERE g.account_id = u.id AND g.month = ?) AS quotes
      FROM users u WHERE u.owner_id IS NULL ORDER BY u.id`).all(month).filter((s) => matches(`${s.shop_name} ${s.name} ${s.email}`, q));
    const pager = pageOf(req.query.pagina, all.length, 50);
    const shops = all.slice(pager.offset, pager.offset + pager.size)
      .map((s) => ({ ...s, planId: billing.planOf(s.id), sub: billing.subOf(s.id) }));
    send(res, {
      title: 'Lojas', user: req.user,
      body: v.adminShops({ shops, q, pager, plans: ps().plans, saved: ADMIN_OK[req.query.ok] || null, mailOn: mail.enabled(), ...extra }),
    });
  };

  app.get('/admin/lojas', needLogin, adminOnly, (req, res) => shopsPage(req, res));

  // Link de nova senha para o admin mandar pelo WhatsApp (serve mesmo sem e-mail configurado).
  app.post('/admin/lojas/:id/senha', needLogin, adminOnly, (req, res) => {
    const shop = db.prepare('SELECT id, name, shop_name FROM users WHERE id = ? AND owner_id IS NULL').get(Number(req.params.id));
    if (!shop) return notFound(req, res);
    const token = tokens.create(shop.id, 'senha', '', 24 * HOUR);
    shopsPage(req, res, { resetLink: { shop, link: `${baseUrl(req)}/nova-senha/${token}` } });
  });

  app.post('/admin/lojas/:id/confirmar-email', needLogin, adminOnly, (req, res) => {
    db.prepare(`UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, datetime('now')) WHERE id = ? AND owner_id IS NULL`)
      .run(Number(req.params.id));
    res.redirect(303, '/admin/lojas?ok=confirmado');
  });

  app.post('/admin/lojas/:id/plano', needLogin, adminOnly, (req, res) => {
    const shop = db.prepare('SELECT id FROM users WHERE id = ? AND owner_id IS NULL').get(Number(req.params.id));
    if (!shop) return notFound(req, res);
    const action = String(req.body.acao || '');
    if (action === 'gratis') billing.setManual(shop.id, 'gratis', null);
    else if (action === 'pro_sem_fim') billing.setManual(shop.id, 'pro', null);
    else if (action === 'pro_dias') {
      const days = Number(req.body.dias);
      if (!(Number.isInteger(days) && days > 0 && days <= 3660)) return res.redirect(303, '/admin/lojas');
      billing.addDays(shop.id, 'pro', days);
    }
    res.redirect(303, '/admin/lojas?ok=loja');
  });

  return { adminOnly, privacy };
}

module.exports = { registerAdministracao };
