/* ============================================================================
   SAÍDA POR INATIVIDADE — MoviTalk, MoviFiber e moviTec
   ----------------------------------------------------------------------------
   O MoviOne tem a dele (index.html, 2 horas) e usa a mesma chave: a última
   atividade fica no localStorage ('movi_ultima_atividade') e vale para todas as
   abas e sistemas deste navegador (a sessão do Supabase é a mesma). Cada sistema
   tem o seu limite:
     MoviOne 2 h · MoviFiber 2 h · MoviTalk 4 h · moviTec 1 dia
   Com dois sistemas abertos no mesmo navegador, o de limite menor encerra a
   sessão primeiro — e a sessão é uma só.
   A conta é pelo relógio, não por "ticks": numa aba escondida o navegador segura
   os timers e com o computador dormindo eles param. Quem volta depois do limite
   sai antes de o primeiro movimento renovar a sessão.
   O aviso aparece um tempo antes (10 min), com "Continuar conectado".
   Quando QUALQUER aba encerra a sessão (por inatividade ou no "Sair"), as outras
   vão para o login na hora: antes ficavam mostrando os dados até o servidor
   recusar a próxima chamada.

   Uso:
     ao abrir já conectado (sessão salva):  if(MoviInatividade.venceu(limite)) → MoviInatividade.sairAgora(cfg)
       (ficou parado além do limite: sai antes de mostrar qualquer dado)
     depois de entrar:                      MoviInatividade.iniciar(cfg)   (entrar conta como atividade)
     cfg = { sistema:'MoviTalk', limiteMs, avisoMs, aoSair }
   aoSair(): registra o acesso e encerra a sessão DESTE navegador (scope 'local');
   depois disso a página recarrega sozinha e cai no login.
   Na tela de login: MoviInatividade.mensagemDeSaida() devolve o texto a mostrar
   (ou null) quando a sessão acabou por inatividade há pouco.
   ========================================================================== */
(function(){
  'use strict';
  var CHAVE = 'movi_ultima_atividade';           // a mesma do MoviOne
  var SAIU  = 'movi_inatividade_saida';           // {t, sistema, limite} da última saída por inatividade
  var EVENTOS = ['mousemove','mousedown','keydown','wheel','touchstart'];
  var cfg = null, relogio = null, avisoAberto = false, saindo = false, gravou = 0, el = null;

  function ultima(){ try{ return +localStorage.getItem(CHAVE) || 0; }catch(e){ return 0; } }
  function gravar(t){ gravou = t; try{ localStorage.setItem(CHAVE, String(t)); }catch(e){} }
  function textoTempo(ms){
    var h = Math.round(ms / 3600000);
    if(h >= 24 && h % 24 === 0) return (h / 24) === 1 ? '1 dia' : (h / 24) + ' dias';
    if(h >= 1) return h === 1 ? '1 hora' : h + ' horas';
    var m = Math.round(ms / 60000); return m === 1 ? '1 minuto' : m + ' minutos';
  }

  // ---- o aviso (montado na primeira vez; estilo próprio, igual em todos os sistemas)
  function montar(){
    if(el) return el;
    var st = document.createElement('style');
    st.textContent =
      '.mvi-ov{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;justify-content:center;background:rgba(15,15,20,.62);padding:16px}' +
      '.mvi-ov.on{display:flex}' +
      '.mvi-box{background:#fff;color:#1a1916;border-radius:16px;width:380px;max-width:100%;box-shadow:0 24px 64px rgba(0,0,0,.3);padding:22px 22px 18px;text-align:center;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      '.mvi-ico{font-size:30px;line-height:1;margin-bottom:8px}' +
      '.mvi-tit{font-size:16px;font-weight:700;margin-bottom:6px}' +
      '.mvi-sub{font-size:13px;color:#55524c;line-height:1.5}' +
      '.mvi-cont{font:700 34px/1.2 ui-monospace,Menlo,Consolas,monospace;color:#b45309;padding:14px 0 10px;letter-spacing:2px}' +
      '.mvi-cont.urg{color:#c42b27}' +
      '.mvi-bts{display:flex;gap:8px}' +
      '.mvi-bts button{flex:1;min-height:44px;border-radius:10px;font:600 14px system-ui,sans-serif;cursor:pointer;border:1px solid #d6d3cd;background:#f4f2ee;color:#1a1916}' +
      '.mvi-bts .mvi-fica{background:#1d7a4a;border-color:#1d7a4a;color:#fff}';
    document.head.appendChild(st);
    el = document.createElement('div');
    el.className = 'mvi-ov';
    el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'mvi-tit');
    el.innerHTML = '<div class="mvi-box"><div class="mvi-ico" aria-hidden="true">⏱️</div>' +
      '<div class="mvi-tit" id="mvi-tit">Sessão prestes a expirar</div>' +
      '<div class="mvi-sub" id="mvi-sub"></div>' +
      '<div class="mvi-cont" id="mvi-cont" aria-live="polite">10:00</div>' +
      '<div class="mvi-bts"><button type="button" class="mvi-sai">Sair agora</button><button type="button" class="mvi-fica">Continuar conectado</button></div></div>';
    document.body.appendChild(el);
    el.querySelector('.mvi-fica').onclick = continuar;
    el.querySelector('.mvi-sai').onclick = function(){ sair(); };
    return el;
  }
  function mostrarAviso(restaS){
    var o = montar();
    if(!avisoAberto){
      avisoAberto = true;
      o.querySelector('#mvi-sub').innerHTML = 'Você está sem usar o ' + cfg.sistema + ' há quase ' + textoTempo(cfg.limiteMs) + '.<br>A sessão será encerrada automaticamente em:';
      o.classList.add('on');
      try{ o.querySelector('.mvi-fica').focus(); }catch(e){}
    }
    var s = Math.max(0, restaS), c = o.querySelector('#mvi-cont');
    c.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    c.classList.toggle('urg', s <= 60);
  }
  function esconderAviso(){ avisoAberto = false; if(el) el.classList.remove('on'); }
  function continuar(){ esconderAviso(); gravar(Date.now()); }

  // ---- atividade e conferência pelo relógio
  function marcar(){
    if(!cfg || avisoAberto || saindo) return;      // com o aviso aberto, só "Continuar conectado" renova
    var u = ultima();
    if(u && Date.now() - u >= cfg.limiteMs){ sair(); return; }
    var t = Date.now();
    if(t - gravou < 15000) return;
    gravar(t);
  }
  function conferir(){
    if(!cfg || saindo) return;
    var u = ultima();
    if(!u){ gravar(Date.now()); return; }
    var parado = Date.now() - u;
    if(parado >= cfg.limiteMs){ sair(); return; }
    if(parado >= cfg.limiteMs - cfg.avisoMs) mostrarAviso(Math.ceil((cfg.limiteMs - parado) / 1000));
    else if(avisoAberto) esconderAviso();          // houve atividade em outra aba ou sistema
  }

  async function sair(){
    if(saindo || !cfg) return;
    saindo = true;
    parar();
    esconderAviso();
    document.body.style.visibility = 'hidden';     // tira os dados da tela na hora
    try{ localStorage.setItem(SAIU, JSON.stringify({ t: Date.now(), sistema: cfg.sistema, limite: cfg.limiteMs })); }catch(e){}
    try{ await cfg.aoSair(); }catch(e){}
    // sem internet o Supabase não apaga a sessão salva: sai daqui mesmo assim
    try{ Object.keys(localStorage).filter(function(k){ return /^sb-.+-auth-token$/.test(k); }).forEach(function(k){ localStorage.removeItem(k); }); }catch(e){}
    location.reload();
  }

  function config(c){ return { sistema: c.sistema || 'sistema', limiteMs: +c.limiteMs || 7200000, avisoMs: +c.avisoMs || 600000, aoSair: c.aoSair || function(){} }; }
  // a sessão salva ficou parada além do limite (navegador fechado, computador dormindo)?
  function venceu(limiteMs){ var u = ultima(); return !!u && Date.now() - u >= limiteMs; }
  function sairAgora(c){ parar(); cfg = config(c); saindo = false; return sair(); }
  function iniciar(c){
    parar();
    cfg = config(c);
    saindo = false;
    gravar(Date.now());                             // acabou de entrar: conta como atividade
    EVENTOS.forEach(function(ev){ document.addEventListener(ev, marcar, { passive: true, capture: true }); });
    document.addEventListener('visibilitychange', conferir);
    window.addEventListener('focus', conferir);
    window.addEventListener('pageshow', conferir);
    relogio = setInterval(conferir, 1000);
  }
  function parar(){
    clearInterval(relogio); relogio = null;
    EVENTOS.forEach(function(ev){ document.removeEventListener(ev, marcar, { capture: true }); });
    document.removeEventListener('visibilitychange', conferir);
    window.removeEventListener('focus', conferir);
    window.removeEventListener('pageshow', conferir);
  }

  // outra aba (deste ou de outro sistema) encerrou a sessão: esta vai para o login também
  window.addEventListener('storage', function(ev){
    if(!cfg || saindo || !ev.key || ev.newValue !== null || !/^sb-.+-auth-token$/.test(ev.key)) return;
    saindo = true; parar(); esconderAviso();
    document.body.style.visibility = 'hidden';
    location.reload();
  });

  // na tela de login: a sessão acabou por inatividade há pouco (nesta ou em outra aba)?
  function mensagemDeSaida(){
    try{
      var s = JSON.parse(localStorage.getItem(SAIU) || 'null');
      if(!s || !s.t || Date.now() - s.t > 10 * 60000) return null;
      return 'Sua sessão foi encerrada por inatividade (' + textoTempo(s.limite) + ' sem uso' + (s.sistema ? ' no ' + s.sistema : '') + '). Entre de novo para continuar.';
    }catch(e){ return null; }
  }

  window.MoviInatividade = { iniciar: iniciar, parar: parar, venceu: venceu, sairAgora: sairAgora, mensagemDeSaida: mensagemDeSaida, ultima: ultima };
})();
