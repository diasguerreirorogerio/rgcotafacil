'use strict';

// Lista de fornecedores colada de uma planilha ou do bloco de notas: nome, WhatsApp, vendedor e e-mail.

const { splitLine } = require('./sheet');

const MAX_ROWS = 300;
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const COLUMNS = {
  name: ['fornecedor', 'fornecedores', 'nome', 'empresa', 'nome do fornecedor', 'razao social'],
  phone: ['whatsapp', 'telefone', 'celular', 'fone', 'contato telefone'],
  contact: ['vendedor', 'contato', 'representante'],
  email: ['e mail', 'email'],
};
// Telefone no fim da linha: "Distribuidora Sol (11) 98765-4321".
const PHONE_END = /[\s:,-]*(\+?\(?\d[\d\s().-]{6,}\d)$/;
const cell = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const looksPhone = (s) => /^[+()\d\s.-]+$/.test(s) && s.replace(/\D/g, '').length >= 8;

/** Devolve { rows: [{ name, phone, contact, email }], skipped }. Linha sem nome não entra. */
function parseSupplierSheet(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const rows = [];
  let skipped = 0;
  let map = null;
  lines.forEach((line, i) => {
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : null;
    // O apóstrofo que a planilha põe antes de + ou = não faz parte do texto.
    const cells = (sep ? splitLine(line, sep) : [line.trim()]).map((c) => c.replace(/^'(?=[=+\-@])/, ''));
    if (i === 0) {
      const found = {};
      for (const [field, names] of Object.entries(COLUMNS)) {
        const at = cells.findIndex((c) => names.includes(plain(c)));
        if (at >= 0) found[field] = at;
      }
      if ('name' in found) { map = found; return; }
    }
    let r;
    if (map && sep) {
      const get = (f) => (f in map ? cells[map[f]] : '');
      r = { name: get('name'), phone: get('phone'), contact: get('contact'), email: get('email') };
    } else if (sep) {
      const rest = cells.slice(1);
      const phone = rest.find(looksPhone) || '';
      const email = rest.find((c) => c.includes('@')) || '';
      r = { name: cells[0], phone, email, contact: rest.find((c) => c && c !== phone && c !== email) || '' };
    } else {
      const m = PHONE_END.exec(cells[0]);
      r = { name: m ? cells[0].slice(0, m.index) : cells[0], phone: m ? m[1] : '', contact: '', email: '' };
    }
    const row = { name: cell(r.name, 80), phone: cell(r.phone, 30), contact: cell(r.contact, 80), email: cell(r.email, 120) };
    if (!/\p{L}/u.test(row.name) || rows.length >= MAX_ROWS) { skipped++; return; }
    rows.push(row);
  });
  return { rows, skipped };
}

module.exports = { parseSupplierSheet, MAX_ROWS };
