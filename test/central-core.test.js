'use strict';
// Contas da décima nona rodada, sem banco nem servidor.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('../src/core/hub');
const { SCREENS } = require('../src/core/screens');

test('maquininha: quanto cai e quando, por tipo, com os prazos da maquininha ou os padrões', () => {
  const m = { debit_pct: 1.5, credit_pct: 3.2, installment_pct: 4, pix_pct: 0.5, debit_days: 1, credit_days: 30, pix_days: null };
  let e = h.cardExpected({ kind: 'debito', gross_cents: 100000, sold_on: '2026-12-20' }, m);
  assert.equal(e.fee_cents, 1500); assert.equal(e.net_cents, 98500); assert.equal(e.last_on, '2026-12-21'); assert.equal(e.parts.length, 1);
  e = h.cardExpected({ kind: 'credito', gross_cents: 10000, sold_on: '2026-12-20' }, m);
  assert.equal(e.net_cents, 9680); assert.equal(e.last_on, '2027-01-19');
  e = h.cardExpected({ kind: 'pix', gross_cents: 10000, sold_on: '2026-12-20' }, m);
  assert.equal(e.net_cents, 9950); assert.equal(e.last_on, '2026-12-20', 'Pix sem prazo anotado: na hora');
  e = h.cardExpected({ kind: 'parcelado', gross_cents: 30001, installments: 3, sold_on: '2026-12-01' }, m);
  assert.equal(e.net_cents, 28801);
  assert.deepEqual(e.parts.map((p) => p.on), ['2026-12-31', '2027-01-30', '2027-03-01']);
  assert.equal(e.parts.reduce((t, p) => t + p.net_cents, 0), 28801, 'as parcelas somam o líquido');
  e = h.cardExpected({ kind: 'debito', gross_cents: 5000, sold_on: '2026-12-20' }, {});
  assert.equal(e.fee_cents, 0); assert.equal(e.last_on, '2026-12-21', 'sem nada anotado: débito em 1 dia');
});

test('maquininha: situação e resumo (a cair, não caiu, caiu certo, com diferença)', () => {
  const e = { net_cents: 10000, fee_cents: 300, last_on: '2026-12-19', parts: [{ on: '2026-12-19', net_cents: 10000 }] };
  assert.equal(h.cardStatus({ received_cents: null }, e, '2026-12-20'), 'atrasada');
  assert.equal(h.cardStatus({ received_cents: null }, { ...e, last_on: '2026-12-20' }, '2026-12-20'), 'a_cair');
  assert.equal(h.cardStatus({ received_cents: 9950 }, e, '2026-12-20'), 'caiu', 'até 1% ou R$ 1 de diferença conta como certo');
  assert.equal(h.cardStatus({ received_cents: 9500 }, e, '2026-12-20'), 'diferenca');
  const s = h.cardSummary([
    { status: 'atrasada', expected: e, received_cents: null },
    { status: 'a_cair', expected: { ...e, last_on: '2026-12-25', parts: [{ on: '2026-12-25', net_cents: 10000 }] }, received_cents: null },
    { status: 'diferenca', expected: e, received_cents: 9500 },
  ], '2026-12-20');
  assert.equal(s.toReceive, 20000); assert.equal(s.lateCents, 10000); assert.equal(s.next7, 10000); assert.equal(s.diffCents, -500); assert.equal(s.feeCents, 900);
});

test('fotos: tipo pelo conteúdo, tamanho máximo e data URL', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c90000000049454e44ae426082', 'hex');
  assert.equal(h.sniffMime(png), 'image/png');
  assert.equal(h.sniffMime(Buffer.from('%PDF-1.4 resto do arquivo')), 'application/pdf');
  assert.equal(h.sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(h.sniffMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null, 'SVG não entra (pode ter script)');
  assert.equal(h.parsePhoto(`data:image/png;base64,${png.toString('base64')}`).mime, 'image/png');
  assert.equal(h.parsePhoto(`data:image/jpeg;base64,${png.toString('base64')}`).mime, 'image/png', 'vale o conteúdo, não o que o navegador diz');
  assert.equal(h.parsePhoto('').error, 'vazio');
  assert.equal(h.parsePhoto(`data:text/html;base64,${Buffer.from('<html><script>x</script></html>').toString('base64')}`).error, 'tipo');
  assert.equal(h.parsePhoto(`data:image/png;base64,${png.toString('base64')}`, 10).error, 'grande');
  assert.equal(h.sizeText(2048), '2 KB'); assert.equal(h.sizeText(1.5 * 1024 * 1024), '1,5 MB');
});

test('avisos no celular: só serviços conhecidos, assinatura conferida, aviso cifrado que só o aparelho lê e VAPID assinado', () => {
  assert.ok(h.pushEndpointOk('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(h.pushEndpointOk('https://web.push.apple.com/QOabc'));
  assert.ok(h.pushEndpointOk('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'https://evil.com/fcm.googleapis.com', 'nada']) {
    assert.equal(h.pushEndpointOk(bad), false, bad);
  }
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = h.parseSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x1', keys: { p256dh: h.b64u(ua.getPublicKey()), auth: h.b64u(auth) } });
  assert.ok(sub);
  assert.equal(h.parseSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x1', keys: { p256dh: h.b64u(Buffer.alloc(10)), auth: h.b64u(auth) } }), null);
  assert.equal(h.parseSubscription({ endpoint: 'https://evil.com/x', keys: { p256dh: h.b64u(ua.getPublicKey()), auth: h.b64u(auth) } }), null);
  const body = h.encryptPush(sub, '{"title":"Oi"}');
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(h.decryptPush(body, ua, sub.auth), '{"title":"Oi"}');
  const other = crypto.createECDH('prime256v1'); other.generateKeys();
  assert.throws(() => h.decryptPush(body, other, sub.auth), 'outro aparelho não lê');

  const keys = h.generateVapid();
  const pub = h.vapidPublic(keys);
  assert.equal(h.fromB64u(pub).length, 65);
  const header = h.vapidAuth('https://fcm.googleapis.com/fcm/send/x1', keys, 'https://cota.exemplo.com', 1800000000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(m);
  assert.equal(m[4], pub);
  const claims = JSON.parse(h.fromB64u(m[2]).toString());
  assert.deepEqual(claims, { aud: 'https://fcm.googleapis.com', exp: 1800000000 + 12 * 3600, sub: 'https://cota.exemplo.com' });
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.x, y: keys.y }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, h.fromB64u(m[3])));
});

test('catálogo: carrinho só com produtos do catálogo, quantidade conferida e texto do WhatsApp', () => {
  const products = [{ id: 1, name: 'Pão francês', unit: 'kg', sale_cents: 1690 }, { id: 2, name: 'Bolo de fubá', unit: 'unidade', sale_cents: null }];
  const c = h.parseCart({ p1: '1,5', p2: '1', p9: '3', p3: '' }, products);
  assert.equal(c.items.length, 2);
  assert.equal(c.total, 2535);
  assert.equal(c.unpriced, 1);
  assert.equal(h.parseCart({ p1: 'abc' }, products).error, 'qtd');
  assert.equal(h.parseCart({ p1: '0' }, products).error, 'vazio');
  assert.equal(h.parseCart({}, products).error, 'vazio');
  const text = h.catalogOrderText('Padaria Pão Quente', c, { customer: 'Maria', note: 'Bem assado' });
  assert.match(text, /^Olá, Padaria Pão Quente! Quero fazer um pedido:/);
  assert.match(text, /- 1,5 kg Pão francês \(R\$ 25,35\)/);
  assert.match(text, /- 1 unidade Bolo de fubá\n/);
  assert.match(text, /Total estimado: R\$ 25,35/);
  assert.match(text, /Nome: Maria\nObs\.: Bem assado$/);
});

test('recall: código do lote normalizado e lotes que batem pelo produto ou pelo nome', () => {
  assert.equal(h.normLot(' l 23-045. '), 'L23045');
  const lots = [
    { id: 1, product_id: 7, name: 'Leite UHT integral 1 L', lot_code: 'L23045' },
    { id: 2, product_id: 8, name: 'Leite UHT desnatado 1 L', lot_code: 'l-23045' },
    { id: 3, product_id: 7, name: 'Leite UHT integral 1 L', lot_code: 'L99999' },
  ];
  assert.deepEqual(h.recallMatches({ lot_code: 'L 23045', product_id: 7 }, lots).map((l) => l.id), [1]);
  assert.deepEqual(h.recallMatches({ lot_code: 'L23045', product_name: 'desnatado' }, lots).map((l) => l.id), [2]);
  assert.deepEqual(h.recallMatches({ lot_code: 'L23045' }, lots).map((l) => l.id), [1, 2]);
  assert.deepEqual(h.recallMatches({ lot_code: '---' }, lots), []);
});

test('reciclagem, cheques recebidos e resultado do mês', () => {
  const rep = h.recyclingReport([{ material: 'papelao', qty: 100, total_cents: 4500 }, { material: 'papelao', qty: 50, total_cents: 2250 }, { material: 'oleo', qty: 20, total_cents: 0 }]);
  assert.equal(rep.total, 6750);
  assert.deepEqual(rep.groups.map((g) => [g.label, g.qty, g.unit]), [['Papelão', 150, 'kg'], ['Óleo de cozinha usado', 20, 'L']]);

  const b = h.chequeBuckets([
    { status: 'carteira', good_on: '2026-12-25', amount_cents: 100 }, { status: 'carteira', good_on: '2026-12-20', amount_cents: 200 },
    { status: 'devolvido', good_on: '2026-12-01', amount_cents: 300 }, { status: 'depositado', good_on: '2026-12-10', amount_cents: 400 },
  ], '2026-12-20');
  assert.equal(b.toDeposit.length, 1); assert.equal(b.waiting.length, 1); assert.equal(b.drawerCents, 300); assert.equal(b.returnedCents, 300); assert.equal(b.done.length, 1);
  assert.ok(h.RETURN_REASONS[11] && h.RETURN_REASONS[21]);

  const r = h.monthResult({ sales: 1000000, salesDays: 20, recycling: 5000, funds: 10000, purchases: 700000, bills: 150000, cash: 20000, staff: 50000, cardFees: 15000 });
  assert.equal(r.revenue, 1015000); assert.equal(r.gross, 315000); assert.equal(r.expenses, 235000); assert.equal(r.result, 80000);
  assert.equal(r.marginPct, 8); assert.equal(r.purchasesPct, 70);
  assert.equal(h.monthResult({}).marginPct, null);
});

test('API: chave, vendas, preços e estoque conferidos, e limite por minuto', () => {
  const t = h.newApiToken();
  assert.match(t, /^cf_[A-Za-z0-9_-]{32}$/);
  assert.equal(h.hashToken(t).length, 64);
  assert.deepEqual(h.parseApiSales([{ dia: '2026-12-19', valor: 4380.5 }, { dia: '2026-12-20', valor: '1.200,00'.replace('.', '') }], '2026-12-20').rows,
    [{ day: '2026-12-19', cents: 438050 }, { day: '2026-12-20', cents: 120000 }]);
  assert.deepEqual(h.parseApiSales({ dia: '2026-12-20', valor: 10 }, '2026-12-20').rows, [{ day: '2026-12-20', cents: 1000 }]);
  assert.match(h.parseApiSales([{ dia: '2026-12-21', valor: 1 }], '2026-12-20').error, /Linha 1/);
  assert.match(h.parseApiSales([{ dia: '2026-12-20', valor: -1 }], '2026-12-20').error, /valor/);
  assert.match(h.parseApiSales([], '2026-12-20').error, /1 a 400/);
  assert.deepEqual(h.parseApiItems([{ codigo: '7891000100103', preco: 9.9 }], 'preco').rows, [{ code: '7891000100103', value: 990 }]);
  assert.deepEqual(h.parseApiItems({ itens: [{ ean: '789', estoque: '12,5' }] }, 'estoque').rows, [{ code: '789', value: 12.5 }]);
  assert.match(h.parseApiItems([{ codigo: 'x y', preco: 1 }], 'preco').error, /código/);
  assert.match(h.parseApiItems([{ codigo: '789', estoque: -1 }], 'estoque').error, /estoque/);
  const store = new Map();
  const now = 1800000000000;
  for (let i = 0; i < 3; i++) assert.ok(h.rateWindow(store, 'k', now, 3));
  assert.equal(h.rateWindow(store, 'k', now, 3), false);
  assert.ok(h.rateWindow(store, 'k', now + 60000, 3), 'minuto novo, conta nova');
});

test('menu sob medida e primeiros passos', () => {
  assert.ok(SCREENS.length > 100);
  assert.equal(new Set(SCREENS.map((s) => s.href)).size, SCREENS.length, 'sem tela repetida');
  for (const href of ['/conciliacao', '/fotos', '/catalogo', '/recall', '/reciclagem', '/cheques-recebidos', '/resultado', '/conta/api', '/conta/menu']) {
    assert.ok(SCREENS.some((s) => s.href === href), href);
  }
  const m = h.cleanMenu({ shortcuts: ['/fotos', '/fotos', 'https://evil.com', '/nao-existe', '/recall'], hidden: ['economia', 'hoje', 'conta', 'xyz'] }, SCREENS);
  assert.deepEqual(m, { shortcuts: ['/fotos', '/recall'], hidden: ['economia'] });
  assert.equal(h.cleanMenu({ shortcuts: SCREENS.map((s) => s.href) }, SCREENS).shortcuts.length, 12);
  const g = h.guideProgress({ loja: true, fornecedor: true, produto: true, cotacao: true, convite: true, pedido: true, seguranca: true });
  assert.equal(g.complete, true, 'equipe e celular são opcionais');
  assert.equal(g.done, 7);
  assert.equal(h.guideProgress({}).complete, false);
});
