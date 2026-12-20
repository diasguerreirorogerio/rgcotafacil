'use strict';

// Contas da décima nona rodada, sem banco: conciliação das maquininhas, fotos e comprovantes, avisos no celular (Web Push),
// catálogo para clientes, lote e recall, reciclagem e descarte, cheques recebidos de clientes, resultado do mês,
// conexão com o sistema da loja (API) e menu sob medida com primeiros passos.

const crypto = require('crypto');
const { addDays } = require('./payterms');

const dayNum = (day) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86400000);
const daysBetween = (from, to) => dayNum(to) - dayNum(from);
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// ---------- 1. Conciliação das maquininhas ----------

const CARD_KINDS = { debito: 'Débito', credito: 'Crédito à vista', parcelado: 'Crédito parcelado', pix: 'Pix na maquininha' };
// Prazo padrão quando a maquininha não tem prazo anotado: débito no dia útil seguinte, crédito em 30 dias, Pix na hora.
const DEFAULT_DAYS = { debito: 1, credito: 30, parcelado: 30, pix: 0 };
const FEE_FIELD = { debito: 'debit_pct', credito: 'credit_pct', parcelado: 'installment_pct', pix: 'pix_pct' };
const DAYS_FIELD = { debito: 'debit_days', credito: 'credit_days', parcelado: 'credit_days', pix: 'pix_days' };

/**
 * O que a maquininha deve depositar por uma venda: parcelas (dia e valor líquido), taxa e o dia da última parcela.
 * Parcelado: uma parcela a cada "prazo do crédito" (30, 60, 90 dias...), a taxa do parcelado sobre o total.
 */
function cardExpected(sale, machine = {}) {
  const kind = CARD_KINDS[sale.kind] ? sale.kind : 'credito';
  const pct = Number(machine[FEE_FIELD[kind]]) || 0;
  const rawDays = machine[DAYS_FIELD[kind]];
  const days = rawDays == null || rawDays === '' ? DEFAULT_DAYS[kind] : Number(rawDays);
  const gross = Math.max(0, Math.round(Number(sale.gross_cents) || 0));
  const fee = Math.round(gross * pct / 100);
  const net = gross - fee;
  const n = kind === 'parcelado' ? Math.min(Math.max(Math.round(Number(sale.installments) || 2), 2), 18) : 1;
  const step = Math.max(days, kind === 'parcelado' ? 1 : 0);
  const parts = [];
  for (let k = 1; k <= n; k++) {
    const amount = k < n ? Math.floor(net / n) : net - Math.floor(net / n) * (n - 1);
    parts.push({ k, on: addDays(sale.sold_on, kind === 'parcelado' ? step * k : days), net_cents: amount });
  }
  return { kind, pct, fee_cents: fee, net_cents: net, parts, last_on: parts[parts.length - 1].on, first_on: parts[0].on };
}

/**
 * Situação da venda no cartão. Tolerância de 1% (ou R$ 1) para arredondamento da maquininha.
 * a_cair: ainda não chegou o dia; atrasada: passou o dia e nada caiu; caiu: o valor bate; diferenca: caiu valor diferente.
 */
function cardStatus(sale, expected, today) {
  const tol = Math.max(100, Math.round(expected.net_cents * 0.01));
  if (sale.received_cents != null) {
    return Math.abs(sale.received_cents - expected.net_cents) <= tol ? 'caiu' : 'diferenca';
  }
  return expected.last_on < today ? 'atrasada' : 'a_cair';
}

const CARD_STATUS = { a_cair: 'A cair', atrasada: 'Não caiu', caiu: 'Caiu certo', diferenca: 'Caiu com diferença' };

function cardSummary(rows, today) {
  const out = { a_cair: 0, atrasada: 0, caiu: 0, diferenca: 0, toReceive: 0, lateCents: 0, diffCents: 0, feeCents: 0, next7: 0 };
  for (const r of rows) {
    out[r.status] += 1;
    out.feeCents += r.expected.fee_cents;
    if (r.status === 'a_cair' || r.status === 'atrasada') {
      out.toReceive += r.expected.net_cents;
      if (r.status === 'atrasada') out.lateCents += r.expected.net_cents;
      for (const p of r.expected.parts) if (p.on >= today && p.on <= addDays(today, 7)) out.next7 += p.net_cents;
    }
    if (r.status === 'diferenca') out.diffCents += r.received_cents - r.expected.net_cents;
  }
  return out;
}

// ---------- 2. Fotos e comprovantes ----------

const PHOTO_KINDS = {
  conta: 'Conta paga (comprovante)', problema: 'Problema na entrega', reclamacao: 'Reclamação de cliente',
  documento: 'Documento da loja', recebimento: 'Recebimento de mercadoria', outro: 'Outro',
};
const PHOTO_MAX_BYTES = 1500 * 1024;
const PHOTO_MIMES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** Tipo do arquivo pelos primeiros bytes (não confia no que o navegador diz). */
function sniffMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/** "data:image/jpeg;base64,..." vira { mime, buf } ou { error }. */
function parsePhoto(dataUrl, max = PHOTO_MAX_BYTES) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) return { error: 'vazio' };
  const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (!buf.length) return { error: 'vazio' };
  if (buf.length > max) return { error: 'grande' };
  const mime = sniffMime(buf);
  if (!mime) return { error: 'tipo' };
  return { mime, buf };
}

const sizeText = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// ---------- 3. Avisos no celular (Web Push) ----------

// Só os serviços de aviso dos navegadores. Qualquer outro endereço é recusado (o servidor não chama endereços quaisquer).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^android\.googleapis\.com$/];

function pushEndpointOk(endpoint) {
  try {
    const u = new URL(String(endpoint || ''));
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
    return PUSH_HOSTS.some((re) => re.test(u.hostname)) && String(endpoint).length <= 1000;
  } catch { return false; }
}

/** Confere a assinatura que o navegador manda: endpoint de serviço conhecido, chave P-256 (65 bytes) e segredo (16 bytes). */
function parseSubscription(body) {
  const b = body && typeof body === 'object' ? body : {};
  const keys = b.keys && typeof b.keys === 'object' ? b.keys : {};
  if (!pushEndpointOk(b.endpoint)) return null;
  const p256dh = fromB64u(keys.p256dh);
  const auth = fromB64u(keys.auth);
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  return { endpoint: String(b.endpoint), p256dh: b64u(p256dh), auth: b64u(auth) };
}

/** Par de chaves VAPID (P-256). O público vai para o navegador; o privado fica guardado cifrado no banco. */
function generateVapid() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { d: jwk.d, x: jwk.x, y: jwk.y };
}
const vapidPublic = (keys) => b64u(Buffer.concat([Buffer.from([4]), fromB64u(keys.x), fromB64u(keys.y)]));

function vapidAuth(endpoint, keys, subject, nowSec) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.d, x: keys.x, y: keys.y }, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapidPublic(keys)}`;
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** Cifra o aviso como pede o padrão (RFC 8291, aes128gcm), para só o celular da pessoa conseguir ler. */
function encryptPush({ p256dh, auth }, payload, { salt = crypto.randomBytes(16), ecdh = null } = {}) {
  const ua = fromB64u(p256dh);
  const secret = fromB64u(auth);
  const as = ecdh || crypto.createECDH('prime256v1');
  if (!ecdh) as.generateKeys();
  const asPub = as.getPublicKey();
  const shared = as.computeSecret(ua);
  const prkKey = hmac(secret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).slice(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).slice(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, data]);
}

/** O contrário, como o celular faz. Serve para os testes conferirem o que sai. */
function decryptPush(body, uaEcdh, auth) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const data = body.slice(21 + idlen);
  const ua = uaEcdh.getPublicKey();
  const shared = uaEcdh.computeSecret(asPub);
  const prkKey = hmac(fromB64u(auth), shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).slice(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).slice(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.slice(-16));
  const plain = Buffer.concat([d.update(data.slice(0, -16)), d.final()]);
  return plain.slice(0, plain.lastIndexOf(2)).toString('utf8');
}

const PUSH_KINDS = { resposta: 'Fornecedor respondeu a cotação', contas: 'Contas atrasadas ou vencendo em até 2 dias', entregas: 'Entregas atrasadas' };

// ---------- 4. Catálogo para clientes ----------

/** Lê o carrinho do catálogo: { pID: qtd }. Só produtos do catálogo, quantidade de 0,001 a 999. */
function parseCart(raw, products) {
  const q = raw && typeof raw === 'object' ? raw : {};
  const byId = new Map(products.map((p) => [`p${p.id}`, p]));
  const items = [];
  for (const [k, v] of Object.entries(q)) {
    const p = byId.get(k);
    const s = String(v ?? '').trim().replace(',', '.');
    if (!p || !s) continue;
    if (!/^\d{1,3}(\.\d{1,3})?$/.test(s)) return { error: 'qtd' };
    const qty = Number(s);
    if (!(qty > 0)) continue;
    items.push({ product: p, qty, cents: p.sale_cents == null ? null : Math.round(qty * p.sale_cents) });
    if (items.length > 60) return { error: 'muitos' };
  }
  if (!items.length) return { error: 'vazio' };
  return { items, total: items.reduce((t, i) => t + (i.cents || 0), 0), unpriced: items.filter((i) => i.cents == null).length };
}

const qtyBr = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const brl = (c) => `R$ ${(c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

/** Texto do pedido que o cliente manda pelo WhatsApp para a loja. */
function catalogOrderText(shop, cart, { customer = '', note = '' } = {}) {
  const lines = cart.items.map((i) => `- ${qtyBr(i.qty)} ${i.product.unit} ${i.product.name}${i.cents != null ? ` (${brl(i.cents)})` : ''}`);
  return [`Olá, ${shop}! Quero fazer um pedido:`, ...lines, cart.total ? `Total estimado: ${brl(cart.total)}` : '',
    customer ? `Nome: ${customer}` : '', note ? `Obs.: ${note}` : ''].filter(Boolean).join('\n');
}

// ---------- 5. Lote e recall ----------

/** Código do lote sem espaços, pontos e traços, em maiúsculas: "L 23-045" e "l23045" são o mesmo lote. */
const normLot = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);

const RECALL_SOURCES = { fornecedor: 'Fornecedor', fabricante: 'Fabricante', anvisa: 'Anvisa ou Vigilância Sanitária', mapa: 'Ministério da Agricultura', outro: 'Outro' };
const RECALL_ACTIONS = { retirado: 'Retirado da venda', trocado: 'Devolvido ou trocado com o fornecedor', descartado: 'Descartado', vendido: 'Já tinha sido vendido' };

/**
 * Lotes recebidos que batem com o recall: mesmo código (normalizado) e, se o recall diz o produto, o mesmo produto.
 * Sem produto no recall, vale o código do lote com o nome parecido (o nome do recall dentro do nome do lote, ou o contrário).
 */
function recallMatches(recall, lots) {
  const code = normLot(recall.lot_code);
  if (!code) return [];
  const name = String(recall.product_name || '').toLowerCase().trim();
  return lots.filter((l) => {
    if (normLot(l.lot_code) !== code) return false;
    if (recall.product_id) return l.product_id === recall.product_id;
    if (!name) return true;
    const ln = String(l.name || '').toLowerCase();
    return ln.includes(name) || name.includes(ln);
  });
}

// ---------- 6. Reciclagem e descarte ----------

const MATERIALS = {
  papelao: { label: 'Papelão', unit: 'kg' }, plastico: { label: 'Plástico', unit: 'kg' }, oleo: { label: 'Óleo de cozinha usado', unit: 'L' },
  metal: { label: 'Latinha e metal', unit: 'kg' }, vidro: { label: 'Vidro', unit: 'kg' }, organico: { label: 'Orgânico (compostagem, ração)', unit: 'kg' },
  outro: { label: 'Outro', unit: 'kg' },
};

function recyclingReport(rows) {
  const by = new Map();
  for (const r of rows) {
    const g = by.get(r.material) || { material: r.material, label: (MATERIALS[r.material] || MATERIALS.outro).label, unit: (MATERIALS[r.material] || MATERIALS.outro).unit, qty: 0, cents: 0, count: 0 };
    g.qty += Number(r.qty); g.cents += r.total_cents; g.count += 1;
    by.set(r.material, g);
  }
  const groups = [...by.values()].sort((a, b) => b.cents - a.cents || b.qty - a.qty);
  return { groups, total: groups.reduce((t, g) => t + g.cents, 0), count: rows.length };
}

// ---------- 7. Cheques recebidos de clientes ----------

const RCHEQUE_STATUS = { carteira: 'Na gaveta', depositado: 'Depositado', compensado: 'Compensado', devolvido: 'Devolvido', repassado: 'Repassado a fornecedor' };
// Motivos de devolução mais comuns (alíneas do Banco Central).
const RETURN_REASONS = {
  11: '11: sem fundos (1ª apresentação)', 12: '12: sem fundos (2ª apresentação)', 13: '13: conta encerrada', 14: '14: prática espúria',
  20: '20: sustado por roubo ou furto', 21: '21: sustado pelo cliente', 22: '22: divergência ou falta de assinatura', 25: '25: cancelado pelo banco',
  28: '28: sustado por fraude', 31: '31: erro no preenchimento', 35: '35: fraudado', 44: '44: prescrito', 99: 'Outro motivo',
};

function chequeBuckets(rows, today) {
  const out = { toDeposit: [], waiting: [], returned: [], done: [], drawerCents: 0, returnedCents: 0, depositedCents: 0 };
  for (const c of rows) {
    if (c.status === 'carteira') {
      out.drawerCents += c.amount_cents;
      if (c.good_on <= today) out.toDeposit.push(c); else out.waiting.push(c);
    } else if (c.status === 'devolvido') { out.returned.push(c); out.returnedCents += c.amount_cents; }
    else { out.done.push(c); if (c.status === 'depositado') out.depositedCents += c.amount_cents; }
  }
  out.toDeposit.sort((a, b) => a.good_on.localeCompare(b.good_on));
  out.waiting.sort((a, b) => a.good_on.localeCompare(b.good_on));
  return out;
}

// ---------- 8. Resultado do mês ----------

/**
 * Resultado simples do mês: vendas + outras receitas − mercadoria comprada − despesas = sobra.
 * Despesas: contas pagas que não são de mercadoria (sem pedido e sem nota de compra), despesas do caixa e pagamento da equipe
 * que não foi lançado em A pagar (o que foi lançado já está nas contas pagas).
 */
function monthResult({ sales = 0, salesDays = 0, recycling = 0, funds = 0, purchases = 0, bills = 0, cash = 0, staff = 0, cardFees = 0 }) {
  const revenue = sales + recycling + funds;
  const expenses = bills + cash + staff + cardFees;
  const gross = revenue - purchases;
  const result = gross - expenses;
  return {
    sales, salesDays, recycling, funds, revenue, purchases, gross, bills, cash, staff, cardFees, expenses, result,
    marginPct: sales > 0 ? Math.round(result / sales * 1000) / 10 : null,
    purchasesPct: sales > 0 ? Math.round(purchases / sales * 1000) / 10 : null,
  };
}

// ---------- 9. Conexão com o sistema da loja (API) ----------

const API_SCOPES = { vendas: 'Mandar as vendas do dia', precos: 'Mandar os preços de venda', estoque: 'Mandar o estoque', produtos: 'Ler a lista de produtos' };
const newApiToken = () => `cf_${crypto.randomBytes(24).toString('base64url')}`;
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** Linhas de vendas: [{ dia: '2026-12-20', valor: 1234.56 }] ou { dia, valor }. Valor em reais (número ou texto com vírgula). */
function parseApiSales(body, today) {
  const list = Array.isArray(body) ? body : Array.isArray(body && body.vendas) ? body.vendas : body && typeof body === 'object' ? [body] : [];
  if (!list.length || list.length > 400) return { error: 'Mande de 1 a 400 dias por vez.' };
  const out = [];
  for (const [i, r] of list.entries()) {
    const day = String((r && (r.dia || r.day)) || '');
    const cents = apiMoney(r && (r.valor ?? r.total ?? r.amount));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day < addDays(today, -400)) return { error: `Linha ${i + 1}: confira o dia (AAAA-MM-DD, até hoje).` };
    if (cents == null) return { error: `Linha ${i + 1}: confira o valor.` };
    out.push({ day, cents });
  }
  return { rows: out };
}

function apiMoney(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v < 1e9 ? Math.round(v * 100) : null;
  const s = String(v ?? '').trim();
  if (!/^\d{1,9}([.,]\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s.replace(',', '.')) * 100);
}

function apiQty(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v < 1e7 ? v : null;
  const s = String(v ?? '').trim();
  if (!/^-?\d{1,7}([.,]\d{1,3})?$/.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return n >= 0 ? n : null;
}

/** Itens de preço ou estoque: [{ codigo: '789...', preco: 9.9 }] ou [{ codigo, estoque: 12 }]. */
function parseApiItems(body, field) {
  const list = Array.isArray(body) ? body : Array.isArray(body && body.itens) ? body.itens : [];
  if (!list.length || list.length > 2000) return { error: 'Mande de 1 a 2000 itens por vez.' };
  const out = [];
  for (const [i, r] of list.entries()) {
    const code = String((r && (r.codigo ?? r.barcode ?? r.ean)) ?? '').trim();
    const value = field === 'preco' ? apiMoney(r && (r.preco ?? r.price)) : apiQty(r && (r.estoque ?? r.stock ?? r.quantidade));
    if (!/^[0-9A-Za-z.-]{3,40}$/.test(code)) return { error: `Item ${i + 1}: confira o código de barras.` };
    if (value == null) return { error: `Item ${i + 1}: confira o ${field === 'preco' ? 'preço' : 'estoque'}.` };
    out.push({ code, value });
  }
  return { rows: out };
}

/** Limite simples por chave: até `max` chamadas por minuto. */
function rateWindow(store, key, now, max = 60) {
  const minute = Math.floor(now / 60000);
  const hit = store.get(key);
  if (!hit || hit.minute !== minute) { store.set(key, { minute, n: 1 }); return true; }
  hit.n += 1;
  return hit.n <= max;
}

// ---------- 10. Menu sob medida e primeiros passos ----------

const MAX_SHORTCUTS = 12;
// Itens do menu principal que a pessoa pode esconder (Hoje e Conta ficam sempre).
const HIDEABLE_NAV = { cotacoes: 'Cotações', produtos: 'Produtos', fornecedores: 'Fornecedores', historico: 'Histórico', economia: 'Economia', relatorios: 'Relatórios', contas: 'A pagar' };

function cleanMenu(raw, screens) {
  const known = new Map(screens.map((s) => [s.href, s]));
  const pinned = (Array.isArray(raw.shortcuts) ? raw.shortcuts : [raw.shortcuts]).filter((h) => known.has(h));
  const shortcuts = [...new Set(pinned)].slice(0, MAX_SHORTCUTS);
  const hidden = (Array.isArray(raw.hidden) ? raw.hidden : [raw.hidden]).filter((k) => Object.prototype.hasOwnProperty.call(HIDEABLE_NAV, k));
  return { shortcuts, hidden: [...new Set(hidden)] };
}

const GUIDE_STEPS = [
  { key: 'loja', label: 'Conferir o nome e o endereço da loja', href: '/lojas' },
  { key: 'fornecedor', label: 'Cadastrar os fornecedores', href: '/fornecedores' },
  { key: 'produto', label: 'Montar a lista de produtos', href: '/produtos' },
  { key: 'cotacao', label: 'Criar a primeira cotação', href: '/cotacoes' },
  { key: 'convite', label: 'Mandar a cotação para os fornecedores', href: '/cotacoes' },
  { key: 'pedido', label: 'Fechar o primeiro pedido', href: '/cotacoes' },
  { key: 'equipe', label: 'Chamar quem compra com você (opcional)', href: '/equipe', optional: true },
  { key: 'seguranca', label: 'Ligar a verificação em duas etapas', href: '/conta/seguranca' },
  { key: 'celular', label: 'Ligar os avisos no celular', href: '/conta/celular', optional: true },
];

function guideProgress(done) {
  const steps = GUIDE_STEPS.map((s) => ({ ...s, done: !!done[s.key] }));
  const needed = steps.filter((s) => !s.optional);
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length, complete: needed.every((s) => s.done) };
}

module.exports = {
  daysBetween, b64u, fromB64u,
  CARD_KINDS, DEFAULT_DAYS, cardExpected, cardStatus, CARD_STATUS, cardSummary,
  PHOTO_KINDS, PHOTO_MAX_BYTES, PHOTO_MIMES, sniffMime, parsePhoto, sizeText,
  pushEndpointOk, parseSubscription, generateVapid, vapidPublic, vapidAuth, encryptPush, decryptPush, PUSH_KINDS,
  parseCart, catalogOrderText,
  normLot, RECALL_SOURCES, RECALL_ACTIONS, recallMatches,
  MATERIALS, recyclingReport,
  RCHEQUE_STATUS, RETURN_REASONS, chequeBuckets,
  monthResult,
  API_SCOPES, newApiToken, hashToken, parseApiSales, parseApiItems, apiMoney, apiQty, rateWindow,
  MAX_SHORTCUTS, HIDEABLE_NAV, cleanMenu, GUIDE_STEPS, guideProgress,
};
