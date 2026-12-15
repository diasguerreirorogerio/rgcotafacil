'use strict';

// Aparelhos conectados: nome amigável do navegador e uma referência da sessão que não revela o cookie.

const crypto = require('node:crypto');

/** Referência curta da sessão para a tela e os formulários. O id de verdade é o cookie e nunca vai para a página. */
const sessionRef = (id) => crypto.createHash('sha256').update(`aparelho:${id}`).digest('hex').slice(0, 20);

/** "Chrome no Android", "Safari no iPhone", "Edge no Windows"... */
function describeAgent(ua) {
  const s = String(ua || '');
  if (!s) return 'Aparelho desconhecido';
  let browser = 'Navegador';
  if (/Edg\//.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(s)) browser = 'Opera';
  else if (/SamsungBrowser/.test(s)) browser = 'Samsung Internet';
  else if (/Firefox\/|FxiOS/.test(s)) browser = 'Firefox';
  else if (/Chrome\/|CriOS/.test(s)) browser = 'Chrome';
  else if (/Safari\//.test(s)) browser = 'Safari';
  else if (/node|undici|curl/i.test(s)) browser = 'Programa';
  let os = '';
  if (/iPhone/.test(s)) os = 'iPhone';
  else if (/iPad/.test(s)) os = 'iPad';
  else if (/Android/.test(s)) os = 'Android';
  else if (/Windows/.test(s)) os = 'Windows';
  else if (/Mac OS X|Macintosh/.test(s)) os = 'Mac';
  else if (/CrOS/.test(s)) os = 'Chromebook';
  else if (/Linux/.test(s)) os = 'Linux';
  return os ? `${browser} no ${os}` : browser;
}

module.exports = { sessionRef, describeAgent };
