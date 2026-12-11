'use strict';
// Sobe o app com banco em memória e um "navegador" simples que guarda o cookie.
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function startApp(config = {}) {
  const db = openDb(':memory:');
  const app = createApp(db, config);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = () => {
    let cookie = '';
    return async (path, { method = 'GET', form, json, headers = {}, auth = true } = {}) => {
      const res = await fetch(base + path, {
        method,
        redirect: 'manual',
        headers: {
          ...(auth && cookie ? { cookie } : {}),
          ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          ...(json ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: form ? new URLSearchParams(form).toString() : json ? JSON.stringify(json) : undefined,
      });
      const set = res.headers.get('set-cookie');
      if (set && auth) cookie = set.split(';')[0];
      const text = (await res.text()).replace(/ /g, ' ');
      return { status: res.status, location: res.headers.get('location'), text };
    };
  };
  return { app, db, server, base, browser, req: browser(), close: () => new Promise((r) => server.close(r)) };
}

/** Cria conta, cotação com itens e fornecedores, e faz os fornecedores responderem. Devolve o caminho da cotação. */
async function quoteWithAnswers(t, req, { title = 'Cotação', items, answers }) {
  const r = await req('/cotacoes', { method: 'POST', form: { title } });
  const qPath = r.location;
  if (!/^\/cotacoes\/\d+$/.test(qPath || '')) return { qPath, blocked: r };
  for (const [name, qty, unit] of items) await req(`${qPath}/itens/novo`, { method: 'POST', form: { name, qty, unit } });
  const quoteId = Number(qPath.split('/').pop());
  for (const a of answers) await req(`${qPath}/convites`, { method: 'POST', form: { name: a.supplier, phone: '' } });
  const ids = t.db.prepare('SELECT id FROM items WHERE quote_id = ? ORDER BY id').all(quoteId).map((x) => x.id);
  const invites = t.db.prepare('SELECT token FROM invites WHERE quote_id = ? ORDER BY id').all(quoteId);
  for (let i = 0; i < answers.length; i++) {
    const form = { delivery: '1 dia', payment: 'Pix' };
    answers[i].prices.forEach((p, k) => { if (p != null) form[`price[i${ids[k]}]`] = p; });
    await req(`/c/${invites[i].token}`, { method: 'POST', auth: false, form });
  }
  return { qPath, quoteId, ids };
}

module.exports = { startApp, quoteWithAnswers };
