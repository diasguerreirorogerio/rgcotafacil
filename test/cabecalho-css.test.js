'use strict';
// O cabeçalho das telas (.top) não pode deixar a coluna dos botões crescer sem limite:
// com "auto", uma tela com muitos botões espremia o título e o texto numa palavra por linha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');

test('cabeçalho: a coluna dos botões tem largura máxima no computador', () => {
  const rules = [...css.matchAll(/\.top\s*\{[^}]*grid-template-columns:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(rules.length >= 2, 'regras do .top encontradas');
  for (const cols of rules) {
    assert.doesNotMatch(cols, /\bauto\s*$/, `coluna sem limite em: ${cols}`);
  }
  assert.ok(rules.some((c) => /fit-content\(/.test(c)), 'a coluna dos botões usa fit-content');
});

test('cabeçalho: com muitos botões, o texto fica em cima e os botões embaixo', () => {
  assert.match(css, /\.top:has\(> \.acts > :nth-child\(7\)\)\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test('cabeçalho do site: a .bar dos gráficos não tira a margem do logo e do botão Sair', () => {
  assert.match(css, /header\.site \.bar \{[^}]*padding: 0 12px;/);
  assert.match(css, /\.wrap, header\.site \.bar \{ padding-inline: 20px; \}/);
});
