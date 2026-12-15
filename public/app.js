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
  // Código de barras pela câmera: só aparece onde o navegador sabe ler (Chrome no Android, por exemplo).
  // Sem isso, o campo continua aceitando o código digitado ou de um leitor USB.
  const scanForm = document.querySelector('form[data-scanform]');
  if (scanForm && 'BarcodeDetector' in window && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const btn = scanForm.querySelector('[data-scan]');
    const box = scanForm.querySelector('[data-scanner]');
    const video = box && box.querySelector('video');
    const msg = scanForm.querySelector('[data-scan-msg]');
    const stopBtn = scanForm.querySelector('[data-scan-stop]');
    const field = scanForm.elements.code;
    let stream = null; let timer = null;
    const say = (t) => { if (msg) msg.textContent = t; };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
      stream = null;
      if (box) box.hidden = true;
      if (btn) btn.hidden = false;
    };
    if (btn && box && video && field) {
      btn.hidden = false;
      btn.addEventListener('click', async () => {
        let detector;
        try { detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'itf'] }); } catch { detector = new window.BarcodeDetector(); }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        } catch {
          say('Não deu para abrir a câmera. Libere a câmera para este site ou digite o código.');
          return;
        }
        video.srcObject = stream;
        await video.play().catch(() => {});
        box.hidden = false; btn.hidden = true;
        say('Aponte a câmera para o código de barras.');
        timer = setInterval(async () => {
          try {
            const found = await detector.detect(video);
            const hit = found.map((f) => String(f.rawValue || '').replace(/\D/g, '')).find((c) => c.length >= 8 && c.length <= 14);
            if (hit) {
              stop();
              field.value = hit;
              say(`Código ${hit} lido.`);
              if (navigator.vibrate) navigator.vibrate(80);
              scanForm.requestSubmit ? scanForm.requestSubmit() : scanForm.submit();
            }
          } catch { /* quadro ainda não pronto */ }
        }, 300);
      });
      if (stopBtn) stopBtn.addEventListener('click', () => { stop(); say(''); });
      window.addEventListener('pagehide', stop);
    }
  }

  // App no celular: registra o service worker (guarda só estilo, script e a página sem internet).
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
  }
})();
