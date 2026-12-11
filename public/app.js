'use strict';
// Pequenas ajudas na tela. Tudo funciona sem JavaScript, menos copiar, imprimir e o total ao vivo.
(function () {
  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const parse = (s) => {
    s = String(s || '').trim().replace(/R\$|\s/g, '');
    if (!s) return null;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return Math.round(Number(s) * 100);
  };

  document.querySelectorAll('i[data-w]').forEach((el) => { el.style.width = `${el.dataset.w}%`; });

  document.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      const old = copyBtn.textContent;
      const done = (ok) => {
        copyBtn.textContent = ok ? 'Copiado' : 'Não deu para copiar';
        setTimeout(() => { copyBtn.textContent = old; }, 2000);
      };
      try { navigator.clipboard.writeText(copyBtn.dataset.copy).then(() => done(true), () => done(false)); } catch { done(false); }
      return;
    }
    if (e.target.closest('[data-print]')) window.print();
  });

  document.addEventListener('submit', (e) => {
    const msg = e.target.dataset && e.target.dataset.confirm;
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // Certificado da Efí: o navegador lê o arquivo e manda o conteúdo num campo escondido.
  document.querySelectorAll('input[type=file][data-b64]').forEach((input) => {
    const form = input.form;
    input.addEventListener('change', () => {
      const target = form.elements[input.dataset.b64];
      const nameField = form.elements[input.dataset.name];
      target.value = '';
      const file = input.files && input.files[0];
      if (!file) return;
      if (file.size > 64 * 1024) { window.alert('Este arquivo é grande demais para ser o certificado .p12 da Efí.'); input.value = ''; return; }
      const reader = new FileReader();
      reader.onload = () => {
        target.value = String(reader.result).replace(/^data:[^,]*,/, '');
        if (nameField) nameField.value = file.name;
      };
      reader.readAsDataURL(file);
    });
  });

  // Total ao vivo na tela do fornecedor.
  const form = document.querySelector('form[data-total]');
  if (form) {
    const update = () => {
      let total = 0;
      form.querySelectorAll('input[data-qty]').forEach((input) => {
        const p = parse(input.value);
        const qty = Number(input.dataset.qty);
        const sub = input.closest('.fi').querySelector('[data-sub]');
        if (p != null) { total += Math.round(p * qty); sub.textContent = `${brl.format(Math.round(p * qty) / 100)} no total`; }
        else sub.textContent = 'Deixe em branco se não tiver';
      });
      form.querySelector('[data-tot]').textContent = brl.format(total / 100);
    };
    form.addEventListener('input', update);
  }
})();
