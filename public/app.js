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
    // Abriu o WhatsApp para lembrar alguém: na volta, a lista de lembretes mostra quem já foi.
    if (e.target.closest('[data-remind]') && location.pathname === '/lembretes') {
      document.addEventListener('visibilitychange', () => { if (!document.hidden) location.reload(); });
    }
  });

  // Mudanças ainda não salvas (lista de itens, produtos e fornecedores): avisa antes de sair da tela.
  const dirty = new Set();
  let leaving = false;
  document.addEventListener('input', (e) => { const f = e.target.form; if (f && f.hasAttribute('data-guard')) dirty.add(f); });
  window.addEventListener('beforeunload', (e) => { if (dirty.size && !leaving) { e.preventDefault(); e.returnValue = ''; } });

  // Sem internet: avisa e segura o envio, para não perder o que foi digitado.
  let offlineBox = null;
  const showOffline = (on) => {
    if (!offlineBox) {
      if (!on) return;
      offlineBox = document.createElement('p');
      offlineBox.className = 'offline';
      offlineBox.setAttribute('role', 'alert');
      document.body.appendChild(offlineBox);
    }
    offlineBox.textContent = 'Sem internet. O que você digitou continua na tela: envie quando a conexão voltar.';
    offlineBox.hidden = !on;
  };
  window.addEventListener('offline', () => showOffline(true));
  window.addEventListener('online', () => showOffline(false));
  if (navigator.onLine === false) showOffline(true);

  // Tecla "/" vai para a busca.
  document.addEventListener('keydown', (e) => {
    const search = document.getElementById('busca-geral');
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || !search || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    e.preventDefault();
    search.focus();
  });

  // Mostrar a senha: um botão por formulário. No envio ela volta a ficar escondida.
  document.querySelectorAll('form').forEach((f) => {
    const list = [...f.querySelectorAll('input[type=password][autocomplete$="-password"]')];
    if (!list.length) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sm ghost';
    const set = (show) => {
      list.forEach((i) => { i.type = show ? 'text' : 'password'; });
      b.textContent = `${show ? 'Esconder' : 'Mostrar'} ${list.length === 1 ? 'a senha' : 'as senhas'}`;
      b.setAttribute('aria-pressed', String(show));
    };
    set(false);
    b.addEventListener('click', () => set(list[0].type === 'password'));
    f.addEventListener('submit', () => set(false));
    list[list.length - 1].closest('label').after(b);
  });

  // Compartilhar pelo menu do celular (WhatsApp, SMS, e-mail...), onde o navegador permite.
  if (navigator.share) {
    document.querySelectorAll('[data-share]').forEach((b) => {
      b.hidden = false;
      b.addEventListener('click', () => { navigator.share({ text: b.dataset.share }).catch(() => {}); });
    });
  }
  document.querySelectorAll('[data-js]').forEach((el) => { el.hidden = false; });

  document.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    // A pergunta pode estar no formulário ou só no botão tocado (um formulário com Salvar e Apagar, por exemplo).
    const msg = (e.submitter && e.submitter.dataset.confirm) || e.target.dataset.confirm;
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    // Dois toques seguidos não mandam o formulário duas vezes. Os botões desligam só depois que o navegador montou o envio.
    const f = e.target;
    const how = (e.submitter && e.submitter.getAttribute('formmethod')) || f.getAttribute('method') || 'get';
    if (how.toLowerCase() !== 'post' || f.getAttribute('target')) return;
    if (f.dataset.sending) { e.preventDefault(); return; }
    if (navigator.onLine === false) { e.preventDefault(); showOffline(true); return; }
    // Item sem preço: confere antes, para o fornecedor não esquecer nenhum.
    if (f.matches('form[data-total]')) {
      const prices = [...f.querySelectorAll('input[data-qty]')];
      const blank = prices.filter((i) => !i.value.trim()).length;
      if (blank && blank < prices.length && !window.confirm(`${blank === 1 ? '1 item está' : `${blank} itens estão`} sem preço. Enviar assim mesmo?`)) { e.preventDefault(); return; }
    }
    // Mudanças em outro formulário desta tela, ou num botão que não salva (Remover), se perderiam.
    const saves = !(e.submitter && e.submitter.hasAttribute('formaction'));
    if ([...dirty].some((d) => d.isConnected && !(d === f && saves)) && !window.confirm('Você mudou dados nesta tela e ainda não salvou. Continuar e perder essas mudanças?')) { e.preventDefault(); return; }
    leaving = true;
    f.dataset.sending = '1';
    const buttons = [...f.querySelectorAll('button')].filter((b) => !b.disabled);
    const free = () => { leaving = false; delete f.dataset.sending; buttons.forEach((b) => { b.disabled = false; }); };
    setTimeout(() => buttons.forEach((b) => { b.disabled = true; }), 0);
    // Se a internet falhar ou a pessoa voltar para a tela, dá para mandar de novo.
    setTimeout(free, 10000);
    window.addEventListener('pageshow', free, { once: true });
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

  // A pagar: quantas contas estão marcadas e quanto somam.
  const payAll = document.querySelector('form[data-payall]');
  if (payAll) {
    const note = payAll.querySelector('[data-payall-sum]');
    const first = note.textContent;
    const count = () => {
      const on = [...payAll.elements].filter((el) => el.name === 'conta' && el.checked);
      const sum = on.reduce((n, el) => n + Number(el.dataset.cents), 0);
      note.textContent = on.length ? `${on.length} ${on.length === 1 ? 'conta marcada' : 'contas marcadas'}: ${brl.format(sum / 100)}` : first;
    };
    document.addEventListener('change', (e) => { if (e.target.form === payAll) count(); });
    window.addEventListener('pageshow', count);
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
      const prices = [...form.querySelectorAll('input[data-qty]')];
      const filled = form.querySelector('[data-filled]');
      if (filled) filled.textContent = `${prices.filter((i) => parse(i.value) != null).length} de ${prices.length} ${prices.length === 1 ? 'item' : 'itens'} com preço`;
    };
    form.addEventListener('input', update);
    update();
    // Preços da última vez: preenche só o que está em branco. O fornecedor confere antes de enviar.
    const useLast = form.querySelector('[data-use-last]');
    if (useLast) {
      useLast.addEventListener('click', () => {
        form.querySelectorAll('input[data-last]').forEach((i) => { if (!i.value.trim()) i.value = i.dataset.last; });
        form.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    // Enter passa para o próximo preço (ou campo) em vez de enviar a cotação pela metade.
    form.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      const all = [...form.querySelectorAll('input, select, textarea, button[type=submit]')].filter((el) => !el.disabled && el.offsetParent);
      const after = all.slice(all.indexOf(e.target) + 1);
      const next = (e.target.dataset.qty && after.find((el) => el.dataset.qty)) || after.find((el) => !e.target.dataset.qty || !el.classList.contains('obs')) || after[0];
      if (next) next.focus();
    });

    // Rascunho da resposta: o que o fornecedor digita fica neste aparelho até enviar, para não perder se a tela fechar.
    const box = form.querySelector('[data-draft-box]');
    if (form.dataset.draft && box) {
      const key = `cf-rascunho:${form.dataset.draft}`;
      const store = {
        get() { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
        set(v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* sem espaço ou bloqueado */ } },
        drop() { try { localStorage.removeItem(key); } catch { /* bloqueado */ } },
      };
      const fields = () => [...form.elements].filter((el) => el.name && el.type !== 'hidden');
      const read = () => fields().map((el) => [el.name, el.value]);
      const params = new URLSearchParams(window.location.search);
      if (params.has('ok')) {
        store.drop();
        // Sem o "ok" no endereço, recarregar a tela não apaga um rascunho novo.
        window.history.replaceState(null, '', window.location.pathname);
      }
      const old = store.get();
      const fresh = old && Array.isArray(old.v) && Date.now() - old.t < 7 * 24 * 60 * 60 * 1000;
      if (old && !fresh) store.drop();
      if (fresh && JSON.stringify(old.v) !== JSON.stringify(read())) box.hidden = false;
      let wait = null;
      const save = () => { clearTimeout(wait); wait = null; store.set({ t: Date.now(), v: read() }); };
      form.addEventListener('input', () => { box.hidden = true; clearTimeout(wait); wait = setTimeout(save, 400); });
      window.addEventListener('pagehide', () => { if (wait) save(); });
      box.querySelector('[data-draft-use]').addEventListener('click', () => {
        // Campos com o mesmo nome (as ofertas extras) voltam na mesma ordem.
        const left = old.v.slice();
        fields().forEach((el) => {
          const i = left.findIndex(([n]) => n === el.name);
          if (i >= 0) el.value = left.splice(i, 1)[0][1];
        });
        box.hidden = true;
        update();
      });
      box.querySelector('[data-draft-drop]').addEventListener('click', () => { store.drop(); box.hidden = true; });
    }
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

  // Fotos e comprovantes: mostra só a lista do tipo escolhido e diminui a foto no próprio aparelho antes de mandar.
  const photoForm = document.querySelector('[data-photo-form]');
  if (photoForm) {
    const kindSel = photoForm.querySelector('[data-photo-kind]');
    const showRef = () => photoForm.querySelectorAll('[data-photo-ref]').forEach((el) => { el.hidden = el.dataset.photoRef !== kindSel.value; });
    kindSel.addEventListener('change', showRef);
    showRef();
    const input = photoForm.querySelector('input[data-photo]');
    const target = photoForm.elements[input.dataset.photo];
    const msg = photoForm.querySelector('[data-photo-msg]');
    const MAX = 1500 * 1024;
    let busy = false;
    input.addEventListener('change', () => {
      target.value = '';
      const file = input.files && input.files[0];
      if (!file) return;
      const done = (url) => {
        busy = false;
        if (url.length * 0.75 > MAX) { msg.textContent = 'O arquivo passou de 1,5 MB. Tire a foto de novo ou mande um PDF menor.'; input.value = ''; return; }
        target.value = url;
        msg.textContent = 'Pronto para guardar.';
      };
      busy = true;
      msg.textContent = 'Preparando o arquivo...';
      const reader = new FileReader();
      if (file.type === 'application/pdf' || !/^image\//.test(file.type)) { reader.onload = () => done(String(reader.result)); reader.readAsDataURL(file); return; }
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          done(c.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = () => { busy = false; msg.textContent = 'Não deu para abrir esta foto. Tente outra.'; input.value = ''; };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
    photoForm.addEventListener('submit', (e) => {
      if (busy || !target.value) { e.preventDefault(); msg.textContent = busy ? 'Espere o arquivo ficar pronto.' : 'Escolha a foto ou o PDF antes de guardar.'; }
    });
  }

  // Avisos no celular: pede permissão, assina no serviço do navegador e manda a assinatura para o Cota Fácil.
  const pushBox = document.querySelector('[data-push]');
  if (pushBox) {
    const btn = pushBox.querySelector('[data-push-on]');
    const msg = pushBox.querySelector('[data-push-msg]');
    const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
    if (!ok) { btn.hidden = true; msg.textContent = 'Este navegador não recebe avisos. No iPhone, abra o Cota Fácil pela tela de início.'; }
    const key = () => {
      const b = pushBox.dataset.push.replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
      return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { msg.textContent = 'As notificações estão bloqueadas. Libere nas configurações do site e tente de novo.'; return; }
        const reg = await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key() });
        const r = await fetch('/conta/celular/assinar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub), credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { msg.textContent = j.erro || 'Não deu para ligar os avisos.'; return; }
        window.location.href = '/conta/celular?ok=tipos';
      } catch (err) { msg.textContent = 'Não deu para ligar os avisos neste aparelho.'; } finally { btn.disabled = false; }
    });
  }

  // Catálogo: total do pedido enquanto o cliente escolhe as quantidades.
  const cart = document.querySelector('[data-cart]');
  if (cart) {
    const out = cart.querySelector('[data-cart-total]');
    const sum = () => {
      let total = 0; let n = 0;
      cart.querySelectorAll('input[data-price]').forEach((el) => {
        const q = Number(String(el.value || '').replace(',', '.'));
        if (q > 0) { n += 1; if (el.dataset.price) total += Math.round(q * Number(el.dataset.price)); }
      });
      if (out) out.textContent = n ? `${n} ${n === 1 ? 'item' : 'itens'}, total estimado ${brl.format(total / 100)}` : '';
    };
    cart.addEventListener('input', sum);
    sum();
  }

  // Busca dentro de uma lista (menu sob medida).
  document.querySelectorAll('input[data-filter]').forEach((input) => {
    const list = document.getElementById(input.dataset.filter);
    if (!list) return;
    const norm = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    input.addEventListener('input', () => {
      const q = norm(input.value.trim());
      list.querySelectorAll('li, [data-item]').forEach((el) => {
        // Na linha que se edita, o texto está nos campos.
        const text = `${el.textContent} ${[...el.querySelectorAll('input:not([type=hidden])')].map((i) => i.value).join(' ')}`;
        el.hidden = !!q && !norm(text).includes(q);
      });
    });
  });
})();
