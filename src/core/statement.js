'use strict';

// Extrato do banco (OFX ou planilha CSV) para dar baixa nas contas a pagar que batem: mesmo valor, data perto do vencimento.
// Só lê texto: nada do arquivo é executado e nada é guardado depois da conferência.

const MAX_LINES = 3000;

const dayOk = (y, m, d) => {
  const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const dt = new Date(t);
  return dt.getUTCFullYear() === Number(y) && dt.getUTCMonth() === Number(m) - 1 && dt.getUTCDate() === Number(d);
};

/** "-1.234,56", "-1234.56", "R$ -12,00", "12,00-" -> centavos com sinal; null se não for valor. */
function parseAmount(raw) {
  let s = String(raw ?? '').trim().replace(/R\$\s*/i, '').replace(/\s/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(s) || /^\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})*\.\d{1,2}$/.test(s)) s = s.replace(/,/g, '');
  else if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  if (!Number.isFinite(cents)) return null;
  return neg ? -cents : cents;
}

/** "15/12/2026", "15/12/26", "2026-12-15" ou "20261215..." -> "2026-12-15"; null se não for data. */
function parseDay(raw) {
  const s = String(raw ?? '').trim();
  let m = /^(\d{2})\/(\d{2})\/(\d{4}|\d{2})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return dayOk(y, m[2], m[1]) ? `${y}-${m[2]}-${m[1]}` : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return dayOk(m[1], m[2], m[3]) ? s : null;
  m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  if (m) return dayOk(m[1], m[2], m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null;
  return null;
}

const ofxField = (block, name) => {
  const m = new RegExp(`<${name}>\\s*([^<\\r\\n]*)`, 'i').exec(block);
  return m ? m[1].trim() : '';
};

function parseOfx(src) {
  const out = [];
  const re = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi;
  let m;
  while ((m = re.exec(src)) && out.length < MAX_LINES) {
    const block = m[1];
    const cents = parseAmount(ofxField(block, 'TRNAMT'));
    const day = parseDay(ofxField(block, 'DTPOSTED'));
    if (cents == null || !day) continue;
    const memo = [ofxField(block, 'NAME'), ofxField(block, 'MEMO')].filter(Boolean).join(' · ').slice(0, 120);
    out.push({ day, cents, memo, id: ofxField(block, 'FITID').slice(0, 60) });
  }
  return out;
}

function splitCsvLine(line, sep) {
  const cells = [];
  let cur = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; } else if (c === sep && !quoted) { cells.push(cur); cur = ''; } else cur += c;
  }
  cells.push(cur);
  return cells.map((x) => x.trim());
}

function parseCsv(src) {
  const lines = src.split(/\r?\n/).filter((l) => l.trim()).slice(0, MAX_LINES);
  const sample = lines.slice(0, 20).join('\n');
  const sep = sample.includes(';') ? ';' : sample.includes('\t') ? '\t' : ',';
  const out = [];
  for (const line of lines) {
    const cells = splitCsvLine(line, sep);
    const dayIdx = cells.findIndex((c) => parseDay(c));
    if (dayIdx < 0) continue;
    const money = cells.map((c, i) => ({ i, v: i === dayIdx ? null : parseAmount(c) })).filter((x) => x.v != null && /[,.]\d{2}\)?-?$/.test(cells[x.i]));
    if (!money.length) continue;
    // Com dois valores na linha, o último costuma ser o saldo do dia.
    const pick = money.length >= 2 ? money[money.length - 2] : money[0];
    let cents = pick.v;
    const marker = cells.find((c) => /^[DC]$/i.test(c));
    if (marker) cents = /^D$/i.test(marker) ? -Math.abs(cents) : Math.abs(cents);
    const memo = cells.filter((c, i) => i !== dayIdx && i !== pick.i && !parseAmount(c) && !/^[DC]$/i.test(c) && !parseDay(c))
      .sort((a, b) => b.length - a.length)[0] || '';
    out.push({ day: parseDay(cells[dayIdx]), cents, memo: memo.slice(0, 120), id: '' });
  }
  return out;
}

/**
 * Lê o extrato e devolve { format: 'ofx' | 'csv', debits: [{ day, cents (positivo), memo }], credits } (só as saídas importam).
 * allOut: o extrato traz os valores sem sinal e todos são saídas.
 */
function parseStatement(text, { allOut = false } = {}) {
  const src = String(text || '').replace(/^﻿/, '');
  const isOfx = /<OFX>|<STMTTRN>/i.test(src);
  const rows = isOfx ? parseOfx(src) : parseCsv(src);
  const debits = [];
  let credits = 0;
  for (const r of rows) {
    if (r.cents < 0 || (allOut && r.cents > 0)) debits.push({ ...r, cents: Math.abs(r.cents) });
    else if (r.cents > 0) credits++;
  }
  return { format: isOfx ? 'ofx' : 'csv', debits, credits };
}

/** Forma de pagamento pela descrição do extrato ("PIX ENVIADO", "PAGTO BOLETO"...); '' quando não dá para saber. */
function methodFromMemo(memo) {
  const s = String(memo || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  if (/\bPIX\b/.test(s)) return 'Pix';
  if (/BOLETO|PAG(TO)?\.? ?TIT|TITULO|COBRANCA/.test(s)) return 'Boleto';
  if (/\bTED\b|\bDOC\b|TRANSF/.test(s)) return 'Transferência';
  if (/CHEQUE|\bCHQ\b/.test(s)) return 'Cheque';
  if (/DEBITO|CARTAO|\bDEB\b/.test(s)) return 'Cartão de débito';
  return '';
}

const daysBetween = (a, b) => Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86400000);

/**
 * Liga cada saída do extrato a uma conta em aberto de mesmo valor, com o vencimento até `window` dias antes ou depois.
 * Cada conta e cada saída entram uma vez só; ficam primeiro os pares de data mais próxima.
 * payables: [{ id, amount_cents, due_on, supplier_name }]. Devolve { matches: [{ debit, payable, gap }], unmatched: [debit] }.
 */
function matchPayables(debits, payables, { window = 7 } = {}) {
  const pairs = [];
  debits.forEach((d, di) => {
    for (const p of payables) {
      if (p.amount_cents !== d.cents) continue;
      const gap = daysBetween(d.day, p.due_on);
      if (Math.abs(gap) <= window) pairs.push({ di, p, gap });
    }
  });
  pairs.sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap) || a.di - b.di || a.p.due_on.localeCompare(b.p.due_on));
  const usedD = new Set(); const usedP = new Set();
  const matches = [];
  for (const x of pairs) {
    if (usedD.has(x.di) || usedP.has(x.p.id)) continue;
    usedD.add(x.di); usedP.add(x.p.id);
    matches.push({ debit: debits[x.di], payable: x.p, gap: x.gap });
  }
  matches.sort((a, b) => a.debit.day.localeCompare(b.debit.day));
  return { matches, unmatched: debits.filter((_, i) => !usedD.has(i)) };
}

module.exports = { parseStatement, parseAmount, parseDay, methodFromMemo, matchPayables, daysBetween };
