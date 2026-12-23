'use strict';

// Acha cadastros que parecem o mesmo produto ou o mesmo fornecedor. Só sugere: quem junta é a pessoa.

const { itemKey } = require('./history');
const { normalizePhoneBR } = require('./whatsapp');

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'para', 'em', 'e']);
const COMPANY = new Set(['ltda', 'me', 'epp', 'eireli', 'sa', 'cia', 'distribuidora', 'distribuidor', 'comercial', 'comercio', 'atacado', 'atacadista', 'fornecedor']);

const plain = (name) => itemKey(name, '').replace(/\|$/, '');
/** Palavras do nome; "500 g" e "500g" viram a mesma. Letra sozinha conta: "Fralda P" não é "Fralda M". */
const tokens = (name) => plain(name).replace(/(\d+)\s+(kg|g|mg|ml|l|lt|un|m|cm)\b/g, '$1$2').replace(/(\d)lt\b/g, '$1l').split(' ').filter((w) => w && !STOP.has(w));

/** Uma letra a mais, a menos ou trocada. */
function oneTypo(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (s, n) => s.slice(i + n);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1);
}

/** Mesmas palavras em qualquer ordem, ou uma palavra comprida com uma letra de diferença. Número diferente nunca é o mesmo. */
function sameName(ta, tb) {
  if (ta.join('') === tb.join('')) return true;
  if (ta.length !== tb.length) return false;
  const a = [...ta].sort(); const b = [...tb].sort();
  const onlyA = a.filter((w) => !b.includes(w)); const onlyB = b.filter((w) => !a.includes(w));
  if (!onlyA.length && !onlyB.length) return true;
  return onlyA.length === 1 && onlyB.length === 1 && onlyA[0].length >= 5 && onlyB[0].length >= 5
    && !/\d/.test(onlyA[0] + onlyB[0]) && oneTypo(onlyA[0], onlyB[0]);
}

/** Pares [{ a, b, why }] entre as linhas do mesmo grupo (bucket), por nome ou por um código em comum (codes(row) -> { rótulo: valor }). */
function pairs(rows, { bucket, words, codes, limit = 100 }) {
  const out = [];
  const groups = new Map();
  const prepared = rows.map((r) => ({ r, t: words(r), c: codes(r) }));
  for (const p of prepared) {
    const k = bucket(p.r, p.t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const seen = new Set();
  const add = (x, y, why) => {
    const id = [x.r.id, y.r.id].sort((m, n) => m - n).join(':');
    if (seen.has(id) || out.length >= limit) return;
    seen.add(id);
    out.push({ a: x.r, b: y.r, why });
  };
  const byCode = new Map();
  for (const p of prepared) {
    for (const [label, value] of Object.entries(p.c)) {
      if (!value) continue;
      const k = `${label}:${value}`;
      if (byCode.has(k)) add(byCode.get(k), p, label); else byCode.set(k, p);
    }
  }
  for (const g of groups.values()) {
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (g[i].t.length && sameName(g[i].t, g[j].t)) add(g[i], g[j], 'nome parecido');
  }
  return out;
}

/** Produtos: só compara os que têm a mesma unidade e os mesmos números no nome. */
const repeatedProducts = (products) => pairs(products, {
  bucket: (p, t) => `${p.unit}|${t.join('').replace(/\D+/g, ' ').trim()}`,
  words: (p) => tokens(p.name),
  codes: () => ({}),
});

const repeatedSuppliers = (suppliers) => pairs(suppliers, {
  bucket: () => '',
  words: (s) => { const t = tokens(s.name); const core = t.filter((w) => !COMPANY.has(w)); return core.length ? core : t; },
  codes: (s) => ({ 'mesmo WhatsApp': normalizePhoneBR(s.phone), 'mesmo CNPJ ou CPF': String(s.doc || '').replace(/\D/g, '') }),
});

module.exports = { repeatedProducts, repeatedSuppliers, sameName, tokens };
