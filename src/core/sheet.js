'use strict';

// Lista de produtos colada de uma planilha (Excel, Google Planilhas ou CSV): acha as colunas pelo cabeçalho e lê cada linha.

const { parseMoney, parseQty, UNITS } = require('./money');
const { cleanCategory } = require('./categories');

const MAX_ROWS = 500;
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Nomes aceitos no cabeçalho de cada coluna (sem acento e minúsculos).
const COLUMNS = {
  name: ['produto', 'nome', 'descricao', 'nome do produto', 'item'],
  unit: ['unidade', 'un', 'und', 'unid', 'medida'],
  category: ['categoria', 'grupo', 'secao', 'departamento'],
  barcode: ['codigo de barras', 'cod barras', 'codigo', 'ean', 'gtin', 'barras'],
  stock: ['estoque', 'estoque atual', 'quantidade em estoque', 'saldo'],
  min: ['estoque minimo', 'minimo', 'min'],
  target: ['preco alvo', 'preco alvo de compra', 'alvo', 'custo alvo'],
  sale: ['preco de venda', 'venda', 'preco venda', 'preco'],
  qty: ['quantidade de costume', 'qtd de costume', 'qtd', 'quantidade', 'qtde'],
};

// Jeitos comuns de escrever a unidade.
const UNIT_ALIASES = {
  un: 'unidade', und: 'unidade', unid: 'unidade', unidades: 'unidade', u: 'unidade', pc: 'pacote', pct: 'pacote', pacotes: 'pacote',
  cx: 'caixa', caixas: 'caixa', fd: 'fardo', fardos: 'fardo', quilo: 'kg', quilos: 'kg', kilo: 'kg', kgs: 'kg', l: 'litro', lt: 'litro',
  litros: 'litro', sc: 'saco', sacos: 'saco', dz: 'duzia', duzias: 'duzia', m: 'metro', metros: 'metro', gl: 'galao', galoes: 'galao',
};

/** Unidade da lista do sistema, ou null se não der para entender. Em branco vira "unidade". */
function normalizeUnit(text) {
  const p = plain(text);
  if (!p) return 'unidade';
  const alias = UNIT_ALIASES[p] || p;
  return UNITS.find((u) => plain(u) === alias) || null;
}

/** Separador mais provável: tabulação (colado do Excel), ponto e vírgula ou vírgula. */
function detectSeparator(line) {
  if (line.includes('\t')) return '\t';
  if (line.includes(';')) return ';';
  return ',';
}

/** Divide uma linha respeitando aspas ("Café, 500 g"). */
function splitLine(line, sep) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"' && !cur.trim()) quoted = true;
    else if (ch === sep) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Coluna de cada campo pelo cabeçalho. Sem cabeçalho reconhecido: a primeira coluna é o produto e a segunda a unidade. */
function mapHeader(cells) {
  const map = {};
  const used = new Set();
  // Os nomes mais compridos primeiro ("estoque minimo" antes de "estoque", "preco de venda" antes de "preco").
  const wanted = Object.entries(COLUMNS).flatMap(([field, names]) => names.map((n) => ({ field, n })))
    .sort((a, b) => b.n.length - a.n.length);
  for (const { field, n } of wanted) {
    if (field in map) continue;
    const idx = cells.findIndex((c, i) => !used.has(i) && plain(c) === n);
    if (idx >= 0) { map[field] = idx; used.add(idx); }
  }
  return 'name' in map ? map : null;
}

/** Quantidade que aceita zero (estoque zerado). Em branco: undefined. Inválida: null. */
function parseStock(v) {
  const t = String(v ?? '').trim();
  if (!t) return undefined;
  if (/^0+([.,]0*)?$/.test(t)) return 0;
  return parseQty(t);
}

/**
 * Lê o texto colado. Devolve { rows, header, skipped } com cada linha { line, name, unit, category, barcode, stock, min,
 * target, sale, qty, errors }. Campos em branco ficam undefined (não mudam o que já existe).
 */
function parseProductSheet(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  if (!lines.length) return { rows: [], header: false, skipped: 0 };
  const sep = detectSeparator(lines[0]);
  const first = splitLine(lines[0], sep);
  const header = mapHeader(first);
  const map = header || { name: 0, unit: 1 };
  const body = header ? lines.slice(1) : lines;
  const rows = [];
  body.slice(0, MAX_ROWS).forEach((raw, i) => {
    const c = splitLine(raw, sep);
    const get = (f) => (f in map ? String(c[map[f]] ?? '').trim() : '');
    const errors = [];
    const name = get('name').replace(/\s+/g, ' ').slice(0, 120);
    if (!name) return;
    const unitText = get('unit');
    const unit = normalizeUnit(unitText);
    if (!unit) errors.push(`unidade "${unitText}" não conhecida`);
    const row = { line: i + (header ? 2 : 1), name, unit: unit || 'unidade', errors };
    const cat = get('category');
    if (cat) row.category = cleanCategory(cat);
    const code = get('barcode').replace(/\D/g, '');
    if (get('barcode')) {
      if (/^\d{8,14}$/.test(code)) row.barcode = code; else errors.push('código de barras precisa ter de 8 a 14 números');
    }
    for (const f of ['stock', 'min']) {
      const t = get(f);
      if (!t) continue;
      const n = parseStock(t);
      if (n == null) errors.push(`confira o ${f === 'stock' ? 'estoque' : 'estoque mínimo'}`); else row[f] = n;
    }
    for (const f of ['target', 'sale']) {
      const t = get(f);
      if (!t) continue;
      const n = parseMoney(t);
      if (!(n > 0)) errors.push(`confira o ${f === 'target' ? 'preço-alvo' : 'preço de venda'}`); else row[f] = n;
    }
    const q = get('qty');
    if (q) { const n = parseQty(q); if (n == null) errors.push('confira a quantidade de costume'); else row.qty = n; }
    rows.push(row);
  });
  return { rows, header: !!header, skipped: Math.max(0, body.length - MAX_ROWS) };
}

module.exports = { parseProductSheet, normalizeUnit, splitLine, MAX_ROWS };
