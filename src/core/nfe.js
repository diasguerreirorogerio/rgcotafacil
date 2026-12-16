'use strict';

// Lê o XML de uma NF-e de compra (modelo 55, também NFC-e 65) sem biblioteca: só o que o Cota Fácil usa.
// Nada no XML é executado nem baixado: são só textos procurados por etiqueta.

const { unitOf } = require('./import');

const MAX_ITEMS = 990;

class NfeError extends Error {}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
  }
  return ENT[e.toLowerCase()];
}).replace(/\s+/g, ' ').trim();

function tag(block, name) {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(block || '');
  return m ? m[1] : null;
}
const text = (block, name) => { const v = tag(block, name); return v == null ? '' : decode(v.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')); };
const num = (block, name) => {
  const v = text(block, name);
  if (!/^-?\d+(\.\d+)?$/.test(v)) return null;
  return Number(v);
};

/** Unidade comercial da nota ("UN", "CX12", "KG") para uma unidade do sistema, ou null. */
function unitFromNfe(u) {
  const s = String(u || '').trim();
  return unitOf(s) || unitOf((/^[A-Za-zÀ-ÿ]+/.exec(s) || [''])[0]) || null;
}

/** Data de emissão: dhEmi (com fuso) ou dEmi (só data, vira meio-dia de São Paulo). */
function issuedAt(ide) {
  const dh = text(ide, 'dhEmi');
  if (dh) {
    const d = new Date(dh);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const de = text(ide, 'dEmi');
  if (/^\d{4}-\d{2}-\d{2}$/.test(de)) return new Date(`${de}T15:00:00Z`);
  return null;
}

/**
 * Devolve { key, number, series, issuedAt, supplier: { name, doc }, totalCents, items: [...] }.
 * Cada item: { code, ean, name, qty, unitRaw, unit, unitCents, totalCents, extraCents, realUnitCents }. O preço por unidade já tira o
 * desconto da linha; realUnitCents soma IPI, ST, frete, seguro e outras despesas da linha. dups: [{ number, dueOn, cents }].
 * Lança NfeError com uma mensagem para mostrar na tela quando o texto não é uma NF-e.
 */
function parseNfe(xml) {
  const src = String(xml || '').replace(/^﻿/, '');
  if (!src.trim()) throw new NfeError('Escolha o arquivo XML da nota ou cole o conteúdo dele.');
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new NfeError('Este XML tem declarações que o Cota Fácil não aceita. Use o XML original da nota.');
  // Tira prefixos de namespace (<nfe:det> vira <det>).
  const doc = src.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, '<$1');
  const infOpen = /<infNFe\b([^>]*)>/.exec(doc);
  const inf = tag(doc, 'infNFe');
  if (!infOpen || inf == null) throw new NfeError('Não achamos uma NF-e neste arquivo. Confira se é o XML da nota (termina em .xml), não o PDF (DANFE).');
  const idAttr = /\bId\s*=\s*["']NFe(\d{44})["']/.exec(infOpen[1]);
  const ide = tag(inf, 'ide');
  const emit = tag(inf, 'emit');
  const items = [];
  const re = /<det\b[^>]*>([\s\S]*?)<\/det>/g;
  let m;
  while ((m = re.exec(inf))) {
    if (items.length >= MAX_ITEMS) break;
    const prod = tag(m[1], 'prod');
    if (!prod) continue;
    const qty = num(prod, 'qCom');
    const vUn = num(prod, 'vUnCom');
    const vProd = num(prod, 'vProd');
    const vDesc = num(prod, 'vDesc') || 0;
    const name = text(prod, 'xProd').slice(0, 120);
    if (!name || !(qty > 0)) continue;
    const gross = vProd != null ? vProd : (vUn || 0) * qty;
    const net = Math.max(gross - vDesc, 0);
    const unitCents = Math.round((vDesc ? net / qty : (vUn != null ? vUn : gross / qty)) * 100);
    const ean = text(prod, 'cEAN');
    // Custo com impostos e despesas da linha: IPI, ICMS-ST e FCP-ST (no bloco de impostos), frete, seguro e outras despesas.
    const tax = tag(m[1], 'imposto') || '';
    const extras = (num(tag(tax, 'IPI') || '', 'vIPI') || 0) + (num(tax, 'vICMSST') || 0) + (num(tax, 'vFCPST') || 0)
      + (num(prod, 'vFrete') || 0) + (num(prod, 'vSeg') || 0) + (num(prod, 'vOutro') || 0);
    items.push({
      code: text(prod, 'cProd').slice(0, 60),
      ean: /^\d{8,14}$/.test(ean) ? ean : '',
      name,
      qty: Math.round(qty * 1000) / 1000,
      unitRaw: text(prod, 'uCom').slice(0, 10),
      unit: unitFromNfe(text(prod, 'uCom')),
      unitCents,
      totalCents: Math.round(net * 100),
      extraCents: Math.round(extras * 100),
      realUnitCents: Math.round(((net + extras) / qty) * 100),
    });
  }
  if (!items.length) throw new NfeError('A nota não tem nenhum produto que dê para ler.');
  const totalNf = num(tag(inf, 'ICMSTot') || '', 'vNF');
  const when = issuedAt(ide);
  if (!when) throw new NfeError('Não achamos a data de emissão da nota.');
  // Duplicatas (parcelas a pagar que a nota traz em <cobr>), na ordem do vencimento.
  const dups = [];
  const cobr = tag(inf, 'cobr') || '';
  const reDup = /<dup\b[^>]*>([\s\S]*?)<\/dup>/g;
  let d;
  while ((d = reDup.exec(cobr)) && dups.length < 60) {
    const dueOn = text(d[1], 'dVenc');
    const value = num(d[1], 'vDup');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || !(value > 0)) continue;
    dups.push({ number: text(d[1], 'nDup').slice(0, 20), dueOn, cents: Math.round(value * 100) });
  }
  dups.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  return {
    key: idAttr ? idAttr[1] : '',
    number: text(ide, 'nNF').slice(0, 20),
    series: text(ide, 'serie').slice(0, 5),
    issuedAt: when,
    supplier: {
      name: (text(emit, 'xFant') || text(emit, 'xNome')).slice(0, 80) || 'Fornecedor da nota',
      doc: (text(emit, 'CNPJ') || text(emit, 'CPF')).replace(/\D/g, '').slice(0, 14),
    },
    totalCents: totalNf != null ? Math.round(totalNf * 100) : items.reduce((a, it) => a + it.totalCents, 0),
    items,
    dups,
  };
}

/** CNPJ com pontos: 12345678000190 -> 12.345.678/0001-90. */
function formatDoc(doc) {
  const d = String(doc || '');
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  return d;
}

module.exports = { parseNfe, unitFromNfe, formatDoc, NfeError };
