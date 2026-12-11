'use strict';

// Lê uma lista colada (bloco de notas, WhatsApp ou planilha) e transforma em itens.

const { UNITS } = require('./money');

const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\.$/, '');

// Como as pessoas escrevem cada unidade.
const UNIT_WORDS = {
  unidade: ['un', 'und', 'unid', 'unidade', 'unidades', 'u'],
  pacote: ['pct', 'pc', 'pac', 'pacote', 'pacotes'],
  caixa: ['cx', 'caixa', 'caixas'],
  fardo: ['fd', 'fardo', 'fardos'],
  kg: ['kg', 'kgs', 'quilo', 'quilos', 'kilo', 'kilos'],
  litro: ['l', 'lt', 'lts', 'litro', 'litros'],
  saco: ['sc', 'saco', 'sacos'],
  'dúzia': ['dz', 'duzia', 'duzias'],
  metro: ['m', 'mt', 'metro', 'metros'],
  'galão': ['gl', 'gal', 'galao', 'galoes'],
};
const UNIT_OF = new Map();
for (const [unit, words] of Object.entries(UNIT_WORDS)) for (const w of words) UNIT_OF.set(w, unit);

const unitOf = (word) => UNIT_OF.get(strip(String(word || '').trim())) || null;
const NUM = '(\\d+(?:[.,]\\d+)?)';
const toQty = (s) => {
  const n = Math.round(Number(String(s).replace(/\./g, (m, i, all) => (all.includes(',') ? '' : '.')).replace(',', '.')) * 1000) / 1000;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const HEADER = new Set(['produto', 'produtos', 'item', 'itens', 'descricao', 'nome', 'mercadoria']);

/** Uma linha em colunas (tabulação da planilha ou ponto e vírgula). */
function fromColumns(cols) {
  let qty = null; let unit = null; const rest = [];
  for (const c of cols) {
    const t = c.trim();
    if (!t) continue;
    if (qty == null && new RegExp(`^${NUM}$`).test(t)) { qty = toQty(t); continue; }
    if (!unit && unitOf(t)) { unit = unitOf(t); continue; }
    const m = new RegExp(`^${NUM}\\s*([a-zA-ZÀ-ú]+\\.?)$`).exec(t);
    if (qty == null && m && unitOf(m[2])) { qty = toQty(m[1]); unit = unitOf(m[2]); continue; }
    rest.push(t);
  }
  return { name: rest.join(' '), qty, unit };
}

/** Uma linha de texto livre: "20 pacotes de café", "2x Arroz 5 kg", "Café 500 g - 24 pct". */
function fromText(line) {
  let m = new RegExp(`^${NUM}\\s*(?:x\\s+|x(?=\\S)|\\*\\s*)?(?:([a-zA-ZÀ-ú]+\\.?)\\s+)?(?:de\\s+|do\\s+|da\\s+)?(.+)$`, 'i').exec(line);
  if (m) {
    const qty = toQty(m[1]);
    const unit = m[2] ? unitOf(m[2]) : null;
    // "5 kg de arroz": unidade reconhecida. "5 Arroz": a palavra faz parte do nome.
    const name = unit ? m[3] : `${m[2] ? `${m[2]} ` : ''}${m[3]}`.replace(/^(de|do|da)\s+/i, '');
    if (qty != null && name.trim()) return { name: name.trim(), qty, unit };
  }
  m = new RegExp(`^(.+?)\\s*(?:[-–:=]|\\s[xX])\\s*${NUM}\\s*([a-zA-ZÀ-ú]+\\.?)?$`).exec(line);
  if (m && (!m[3] || unitOf(m[3]))) return { name: m[1].trim(), qty: toQty(m[2]), unit: m[3] ? unitOf(m[3]) : null };
  return { name: line, qty: null, unit: null };
}

/**
 * Devolve { items: [{ name, qty, unit }], skipped } a partir do texto colado.
 * Sem quantidade, fica 1. Sem unidade reconhecida, fica "unidade". No máximo `max` itens.
 */
function parsePastedList(text, { max = 200 } = {}) {
  const items = [];
  let skipped = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.replace(/ /g, ' ').trim()
      .replace(/^[-•*·–]\s*/, '') // marcador de lista
      .replace(/^\d{1,3}[)]\s+/, '') // "1) " numeração
      .replace(/^\[\s?[xX ]?\s?\]\s*/, ''); // caixinha de lista de tarefas
    if (!line) continue;
    const cols = line.includes('\t') ? line.split('\t') : line.includes(';') ? line.split(';') : null;
    if (cols && HEADER.has(strip(cols[0].trim()))) continue;
    if (!cols && HEADER.has(strip(line))) continue;
    line = line.replace(/\s+/g, ' ');
    const it = cols ? fromColumns(cols) : fromText(line);
    const name = it.name.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) { skipped++; continue; }
    if (items.length >= max) { skipped++; continue; }
    items.push({ name, qty: it.qty ?? 1, unit: it.unit && UNITS.includes(it.unit) ? it.unit : 'unidade' });
  }
  return { items, skipped };
}

module.exports = { parsePastedList, unitOf };
