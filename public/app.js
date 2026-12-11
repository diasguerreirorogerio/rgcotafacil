'use strict';
// Pequenas ajudas na tela. Tudo funciona sem JavaScript, menos copiar, imprimir, o total ao vivo e a tela do Pix se atualizar sozinha.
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

  // Arquivos (certificado da Efí, XML da nota fiscal): o navegador lê o arquivo e manda o conteúdo num campo escondido.
  document.querySelectorAll('input[type=file][data-b64]').forEach((input) => {
    const form = input.form;
    input.addEventListener('change', () => {
      const target = form.elements[input.dataset.b64];
      const nameField = form.elements[input.dataset.name];
      target.value = '';
      const file = input.files && input.files[0];
      if (!file) return;
      const max = Number(input.dataset.max) || 64 * 1024;
      if (file.size > max) { window.alert(input.dataset.tooBig || 'Este arquivo é grande demais para ser o certificado .p12 da Efí.'); input.value = ''; return; }
      const reader = new FileReader();
      reader.onload = () => {
        target.value = String(reader.result).replace(/^data:[^,]*,/, '');
        if (nameField) nameField.value = file.name;
      };
      reader.readAsDataURL(file);
    });
  });

  // Troca de loja no topo: muda ao escolher, sem precisar do botão.
  document.querySelectorAll('select[data-autosubmit]').forEach((sel) => {
    const btn = sel.form.querySelector('button');
    if (btn) btn.hidden = true;
    sel.addEventListener('change', () => sel.form.submit());
  });

  // Tela do Pix: contagem regressiva e consulta sozinha do pagamento; quando muda, recarrega.
  const pix = document.querySelector('[data-pix]');
  if (pix) {
    const timer = pix.querySelector('[data-timer]');
    const end = Date.now() + Number(pix.dataset.left || 0) * 1000;
    const two = (n) => String(n).padStart(2, '0');
    const fmt = (sec) => {
      const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const r = sec % 60;
      return h ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
    };
    let busy = false; let stopped = false;
    const ask = () => {
      if (busy || stopped) return;
      busy = true;
      fetch(pix.dataset.pix, { headers: { accept: 'application/json' }, cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d && d.status !== 'pendente') { stopped = true; window.location.reload(); } })
        .catch(() => {})
        .finally(() => { busy = false; });
    };
    const tick = () => {
      const left = Math.max(0, Math.round((end - Date.now()) / 1000));
      timer.textContent = left ? `Expira em ${fmt(left)}` : 'Tempo esgotado';
      timer.classList.toggle('ending', left < 60);
      if (!left) { clearInterval(clockId); setTimeout(ask, 2000); }
    };
    const clockId = setInterval(tick, 1000);
    tick();
    setInterval(ask, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) ask(); });
  }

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
