'use strict';

// Senhas que qualquer pessoa (ou robô) tenta primeiro. Só barra o óbvio: não obriga número nem símbolo.

const MIN = 8;
const COMMON = new Set([
  'password', 'password1', 'senha123', 'senha1234', 'senha12345', 'senha123456', 'minhasenha', 'mudar123', 'mudar1234', 'trocar123',
  'admin123', 'admin1234', 'administrador', 'qwertyui', 'qwertyuiop', 'qwerty123', 'asdfghjk', 'asdfghjkl', '1q2w3e4r', '1q2w3e4r5t',
  'abcd1234', 'abc12345', 'a1b2c3d4', 'brasil123', 'brasil2026', 'flamengo', 'corinthians', 'palmeiras', 'saopaulo', 'iloveyou',
  'cotafacil', 'cotafacil1', 'cotafacil123', 'mercado123', 'mercadinho', 'fornecedor', '12341234', '123mudar', 'teamo123', 'jesus123',
]);
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** "12345678", "87654321" ou "abcdefgh": cada letra ou número é o vizinho do anterior. */
function isRun(s) {
  for (const step of [1, -1]) {
    let ok = true;
    // O 0 depois do 9 (1234567890) também conta como sequência.
    for (let i = 1; i < s.length && ok; i++) ok = s.charCodeAt(i) - s.charCodeAt(i - 1) === step || (step === 1 && s[i - 1] === '9' && s[i] === '0');
    if (ok) return true;
  }
  return false;
}

/** Por que a senha não serve, ou null. own: e-mail, nome e loja da pessoa. nova: a tela fala em "senha nova". */
function passwordProblem(password, own = [], { nova = false } = {}) {
  const raw = String(password || '');
  if (raw.length < MIN) return `A senha ${nova ? 'nova ' : ''}precisa ter pelo menos ${MIN} caracteres.`;
  const p = plain(raw);
  const mine = own.flatMap((o) => [plain(o), plain(String(o ?? '').split('@')[0])]).filter((o) => o.length >= 4);
  if (new Set(raw).size === 1 || isRun(raw.toLowerCase()) || COMMON.has(p) || mine.includes(p)) {
    return 'Essa senha é fácil de adivinhar. Use outra, como três palavras que só você juntaria.';
  }
  return null;
}

module.exports = { passwordProblem, MIN };
