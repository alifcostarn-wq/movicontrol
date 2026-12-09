/* ============================================================================
   LEITOR DE CÓDIGO DE BARRAS PELA CÂMERA (MoviOne; depois o moviTec)
   ----------------------------------------------------------------------------
   Usa o leitor do próprio navegador (BarcodeDetector: Chrome no Android) e, se
   não houver ou falhar, um leitor reserva (zxing-wasm) baixado só quando a
   câmera abre. Lê apenas código de barras de uma linha (Code 128/39/93): QR e
   Data Matrix ficam de fora (etiqueta de roteador traz a senha do Wi-Fi em QR).
   A imagem da câmera não sai do aparelho; nada do que é lido vai para o console.

   LeitorCodigo.abrir({
     titulo, dica,
     aoLer(valores) -> { ok: true|false|null, msg, usados: [valores] }
         valores: códigos novos vistos nesta imagem. "usados" são os que não
         devem contar de novo enquanto continuarem na frente da câmera.
     resumo() -> texto (ex.: "3 de 10 unidades"),
     desfazer() -> mensagem (opcional: mostra o botão "Desfazer"),
     aoFechar()
   })
   ========================================================================== */
(function () {
  'use strict';
  if (window.LeitorCodigo) return;

  const FORMATOS = ['code_128', 'code_39', 'code_93'];
  const RESERVA_URL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.4/dist/iife/ponyfill.min.js';
  const REPETE_MS = 2500;      // o mesmo código parado na frente da câmera não conta de novo
  let st = null;               // sessão aberta
  let reservaProm = null;

  function el(id) { return document.getElementById(id); }

  function montar() {
    if (el('lc-ov')) return;
    const css = document.createElement('style');
    css.id = 'lc-css';
    css.textContent = `
#lc-ov{position:fixed;inset:0;z-index:600;background:#000;display:none;flex-direction:column;font-family:inherit;color:#fff}
#lc-ov.open{display:flex}
#lc-ov .lc-topo{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:calc(env(safe-area-inset-top,0px) + 10px) 14px 10px;background:rgba(0,0,0,.55)}
#lc-ov .lc-tit{font-weight:700;font-size:15px}
#lc-ov .lc-ico{min-width:42px;height:42px;border-radius:11px;border:none;background:rgba(255,255,255,.18);color:#fff;font-size:18px;cursor:pointer}
#lc-ov .lc-ico[aria-pressed="true"]{background:#f5c518;color:#000}
#lc-ov .lc-cena{position:relative;flex:1;min-height:0;overflow:hidden}
#lc-ov video{width:100%;height:100%;object-fit:cover;background:#000;display:block}
#lc-ov .lc-mira{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(86%,520px);height:min(30%,180px);border:3px solid rgba(255,255,255,.9);border-radius:14px;box-shadow:0 0 0 9999px rgba(0,0,0,.38);transition:border-color .15s}
#lc-ov .lc-mira.ok{border-color:#2ecc71}
#lc-ov .lc-mira.erro{border-color:#ff5a4f}
#lc-ov .lc-dica{position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:13px;padding:0 20px;text-shadow:0 1px 3px rgba(0,0,0,.8)}
#lc-ov .lc-painel{background:#15151f;padding:12px 14px calc(env(safe-area-inset-bottom,0px) + 12px);display:flex;flex-direction:column;gap:8px}
#lc-ov .lc-msg{font-size:14px;font-weight:600;min-height:20px;word-break:break-word}
#lc-ov .lc-msg.ok{color:#5be08d}
#lc-ov .lc-msg.erro{color:#ff8a80}
#lc-ov .lc-resumo{font-size:12.5px;color:#c9c6d6;min-height:16px}
#lc-ov .lc-botoes{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
#lc-ov .lc-btn{padding:11px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.25);background:transparent;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit}
#lc-ov .lc-btn.prim{background:#2e9e44;border-color:#2e9e44}
#lc-ov .lc-btn[hidden]{display:none}`;
    document.head.appendChild(css);
    const ov = document.createElement('div');
    ov.id = 'lc-ov';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = `
  <div class="lc-topo">
    <div class="lc-tit" id="lc-tit">📷 Ler código de barras</div>
    <div style="display:flex;gap:8px">
      <button type="button" class="lc-ico" id="lc-luz" title="Lanterna" aria-pressed="false" hidden>🔦</button>
      <button type="button" class="lc-ico" id="lc-x" title="Fechar">✕</button>
    </div>
  </div>
  <div class="lc-cena">
    <video id="lc-video" playsinline muted autoplay></video>
    <div class="lc-mira" id="lc-mira"></div>
    <div class="lc-dica" id="lc-dica"></div>
  </div>
  <div class="lc-painel">
    <div class="lc-msg" id="lc-msg" aria-live="polite"></div>
    <div class="lc-resumo" id="lc-resumo"></div>
    <div class="lc-botoes">
      <button type="button" class="lc-btn" id="lc-desfazer" hidden>↩ Desfazer a última</button>
      <button type="button" class="lc-btn prim" id="lc-ok">Concluir</button>
    </div>
  </div>`;
    document.body.appendChild(ov);
    el('lc-x').onclick = fechar;
    el('lc-ok').onclick = fechar;
    el('lc-luz').onclick = lanterna;
    el('lc-desfazer').onclick = () => {
      if (!st || !st.op.desfazer) return;
      const m = st.op.desfazer();
      mensagem(m || 'Desfeito.', null);
      atualizarResumo();
    };
  }

  function mensagem(txt, ok) {
    const m = el('lc-msg');
    if (!m) return;
    m.textContent = txt || '';
    m.className = 'lc-msg' + (ok === true ? ' ok' : ok === false ? ' erro' : '');
  }
  function atualizarResumo() {
    if (!st) return;
    let r = '';
    try { r = st.op.resumo ? st.op.resumo() || '' : ''; } catch (_) { r = ''; }
    el('lc-resumo').textContent = r;
  }

  // ---------- retorno ao usuário: som curto, vibração e cor da mira ----------
  function bip(ok) {
    try {
      if (!st || !st.audio) return;
      const ctx = st.audio, o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = ok ? 1046 : 330;
      g.gain.value = 0.08;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + (ok ? 0.09 : 0.18));
    } catch (_) {}
  }
  function sinal(ok) {
    const mira = el('lc-mira');
    if (mira) {
      mira.classList.remove('ok', 'erro');
      if (ok !== null) mira.classList.add(ok ? 'ok' : 'erro');
      clearTimeout(st && st.tMira);
      if (st) st.tMira = setTimeout(() => mira.classList.remove('ok', 'erro'), 700);
    }
    if (ok === null) return;
    try { navigator.vibrate && navigator.vibrate(ok ? 60 : [40, 60, 40]); } catch (_) {}
    bip(ok);
  }

  // ---------- leitor: o do navegador, ou o reserva ----------
  function carregarReserva() {
    if (!reservaProm) {
      reservaProm = new Promise((ok, falha) => {
        if (window.BarcodeDetectionAPI && window.BarcodeDetectionAPI.BarcodeDetector) return ok();
        const s = document.createElement('script');
        s.src = RESERVA_URL;
        s.async = true;
        const t = setTimeout(() => falha(new Error('tempo')), 30000);
        s.onload = () => { clearTimeout(t); ok(); };
        s.onerror = () => { clearTimeout(t); falha(new Error('rede')); };
        document.head.appendChild(s);
      }).then(async () => {
        const api = window.BarcodeDetectionAPI;
        if (!api || !api.BarcodeDetector) throw new Error('leitor reserva indisponível');
        // baixa o .wasm já (≈ 1 MB) em vez de esperar a primeira imagem
        try { if (api.prepareZXingModule) await api.prepareZXingModule({ fireImmediately: true }); } catch (_) {}
        return new api.BarcodeDetector({ formats: FORMATOS });
      }).catch(e => { reservaProm = null; throw e; });
    }
    return reservaProm;
  }
  async function escolherLeitor() {
    if ('BarcodeDetector' in window && typeof window.BarcodeDetector.getSupportedFormats === 'function') {
      try {
        const sup = await window.BarcodeDetector.getSupportedFormats();
        const fm = FORMATOS.filter(f => (sup || []).includes(f));
        if (fm.includes('code_128')) return { det: new window.BarcodeDetector({ formats: fm }), tipo: 'nativo' };
      } catch (_) {}
    }
    return { det: await carregarReserva(), tipo: 'reserva' };
  }

  // ---------- câmera ----------
  async function abrirCamera() {
    const pedidos = [
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
      { audio: false, video: { facingMode: { ideal: 'environment' } } },
      { audio: false, video: true },
    ];
    let ultimo;
    for (const c of pedidos) {
      try { return await navigator.mediaDevices.getUserMedia(c); }
      catch (e) {
        ultimo = e;
        // sem permissão ou câmera ocupada: tentar outro formato não adianta
        if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'NotReadableError')) break;
      }
    }
    throw ultimo || new Error('sem câmera');
  }
  function erroDaCamera(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Sem permissão para usar a câmera. Libere a câmera para este site nas configurações do navegador e tente de novo.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Nenhuma câmera encontrada neste aparelho.';
    if (n === 'NotReadableError') return 'A câmera está sendo usada por outro aplicativo. Feche-o e tente de novo.';
    return 'Não foi possível abrir a câmera. Digite o número à mão.';
  }
  function ajustarFoco(track) {
    try {
      const cap = track.getCapabilities ? track.getCapabilities() : {};
      if (cap.focusMode && cap.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      const luz = el('lc-luz');
      if (luz) luz.hidden = !cap.torch;
    } catch (_) {}
  }
  async function lanterna() {
    if (!st || !st.track) return;
    const b = el('lc-luz'), liga = b.getAttribute('aria-pressed') !== 'true';
    try { await st.track.applyConstraints({ advanced: [{ torch: liga }] }); b.setAttribute('aria-pressed', liga ? 'true' : 'false'); }
    catch (_) { mensagem('A lanterna não funciona neste aparelho.', false); }
  }

  // ---------- leitura contínua ----------
  function tratar(lista) {
    const agora = Date.now();
    const vistos = [...new Set((lista || []).map(b => String((b && b.rawValue) || '').trim()).filter(Boolean))];
    if (!vistos.length) return;
    // código que já contou e continua na frente da câmera: renova e ignora
    const novos = vistos.filter(v => !(st.usados.get(v) > agora - REPETE_MS));
    vistos.forEach(v => { if (st.usados.has(v)) st.usados.set(v, agora); });
    if (!novos.length) return;
    let r;
    try { r = st.op.aoLer(novos) || {}; } catch (_) { r = { ok: false, msg: 'Não deu para usar esta leitura.' }; }
    (r.usados || []).forEach(v => st.usados.set(String(v).trim(), agora));
    if (r.msg) {
      // a mesma mensagem não se repete (nem apita) a cada imagem
      const repetida = r.msg === st.ultMsg && agora - st.ultMsgEm < 1500;
      st.ultMsg = r.msg; st.ultMsgEm = agora;
      mensagem(r.msg, r.ok === undefined ? null : r.ok);
      if (!repetida) sinal(r.ok === undefined ? null : r.ok);
    }
    atualizarResumo();
  }
  async function laco(sessao) {
    if (!st || st !== sessao) return;
    const v = st.video;
    if (v.readyState >= 2 && v.videoWidth > 0) {
      try {
        const r = await st.det.detect(v);
        if (st !== sessao) return;
        st.falhas = 0;
        if (st.preparando) { st.preparando = false; mensagem(st.op.dica || 'Aponte para o código de barras.', null); }
        tratar(r);
      } catch (e) {
        if (st !== sessao) return;
        st.falhas++;
        // o leitor do navegador falhou seguidas vezes: passa para o reserva
        if (st.tipo === 'nativo' && st.falhas >= 3) {
          try { st.det = await carregarReserva(); st.tipo = 'reserva'; st.falhas = 0; }
          catch (_) { mensagem('Não deu para usar o leitor. Digite o número à mão.', false); }
        } else if (st.falhas === 20) {
          mensagem('O leitor não está conseguindo ler. Digite o número à mão.', false);
        }
      }
    }
    if (st === sessao) st.timer = setTimeout(() => laco(sessao), st.tipo === 'nativo' ? 110 : 200);
  }

  async function abrir(op) {
    montar();
    if (st) fechar();
    op = op || {};
    const sessao = { op, usados: new Map(), falhas: 0, preparando: true, ultMsg: '', ultMsgEm: 0 };
    st = sessao;
    try { const AC = window.AudioContext || window.webkitAudioContext; if (AC) { st.audio = new AC(); st.audio.resume && st.audio.resume(); } } catch (_) {}
    el('lc-tit').textContent = op.titulo || '📷 Ler código de barras';
    el('lc-dica').textContent = op.dica || 'Mire no código de barras, a uns 10 a 20 cm.';
    el('lc-desfazer').hidden = typeof op.desfazer !== 'function';
    el('lc-luz').hidden = true;
    el('lc-luz').setAttribute('aria-pressed', 'false');
    el('lc-ov').classList.add('open');
    mensagem('Abrindo a câmera…', null);
    atualizarResumo();
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      mensagem(!window.isSecureContext ? 'A câmera só funciona no endereço com https.' : 'Este navegador não dá acesso à câmera. Digite o número à mão.', false);
      return false;
    }
    let stream;
    try { stream = await abrirCamera(); }
    catch (e) { if (st === sessao) mensagem(erroDaCamera(e), false); return false; }
    if (st !== sessao) { stream.getTracks().forEach(t => t.stop()); return false; }
    st.stream = stream;
    st.track = stream.getVideoTracks()[0] || null;
    st.video = el('lc-video');
    st.video.srcObject = stream;
    try { await st.video.play(); } catch (_) {}
    if (st.track) ajustarFoco(st.track);
    mensagem('Preparando o leitor…', null);
    try {
      const l = await escolherLeitor();
      if (st !== sessao) return false;
      st.det = l.det; st.tipo = l.tipo;
    } catch (_) {
      if (st === sessao) mensagem('Não deu para carregar o leitor (internet fraca?). Digite o número à mão.', false);
      return false;
    }
    laco(sessao);
    return true;
  }

  function fechar() {
    const s = st;
    st = null;
    const ov = el('lc-ov');
    if (ov) ov.classList.remove('open');
    if (!s) return;
    clearTimeout(s.timer);
    clearTimeout(s.tMira);
    try { s.stream && s.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
    try { const v = el('lc-video'); if (v) v.srcObject = null; } catch (_) {}
    try { s.audio && s.audio.close && s.audio.close(); } catch (_) {}
    try { s.op.aoFechar && s.op.aoFechar(); } catch (_) {}
  }

  window.LeitorCodigo = { abrir, fechar, aberto: () => !!st, tipo: () => (st && st.tipo) || null, FORMATOS };
})();
