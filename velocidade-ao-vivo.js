/* ═══════════ VELOCIDADE AO VIVO DO CLIENTE ════════════════════════════════

   Quanto o cliente está usando agora, segundo a segundo, por até 5 minutos.
   Um arquivo só para o MoviTalk (aba Conexão), o MoviOne (cliente › Diagnóstico)
   e o moviTec (diagnóstico da OS). A página só chama:

     VelocidadeAoVivo.encaixar(vaga, { sb, login, ixcId, online })

   vaga = o elemento onde o quadro entra; sb = o cliente do banco da página;
   ixcId = o número do login no IXC. O quadro só aparece se a ligação com o
   MikroTik estiver instalada (velocidade_situacao).

   Quem mede é o medidor (medidor/medidor.py), que pergunta ao MikroTik e manda as
   leituras pelo canal sorteado para esta medição (infra/velocidade.sql). Nada é
   guardado. Enquanto a tela está aberta ela avisa "vendo"; sem ninguém olhando, o
   medidor para sozinho.

   A página pode ser redesenhada no meio da medição (o MoviTalk remonta a ficha a
   cada mensagem): o quadro é o mesmo elemento, só muda de lugar. */
(function () {
  'use strict';
  if (window.VelocidadeAoVivo) return;
  const DURA = 300, NS = 'http://www.w3.org/2000/svg';
  const nf = (n, c) => n.toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });
  // sempre em Mbps, para comparar com o plano; abaixo de 0,1 vira kbps e a partir de 1.000, Gbps
  function vel(m) {
    if (m >= 1000) return [nf(m / 1000, 2), 'Gbps'];
    if (m > 0 && m < .1) return [nf(Math.max(1, Math.round(m * 1000)), 0), 'kbps'];
    return [nf(m, m >= 100 ? 0 : 1), 'Mbps'];
  }
  const velTxt = m => vel(m).join(' ');
  const relogio = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const megas = m => (m >= 1000 ? nf(m / 1000, m % 1000 ? 1 : 0) + ' Giga' : nf(m, 0) + ' Mega');
  const topoDe = m => { const u = 10 ** Math.floor(Math.log10(Math.max(1, m))); return [1, 2, 4, 5, 10].map(k => k * u).find(x => x >= m) || 10 * u; };
  const media = l => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : 0);
  const no = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const sv = (tag, at) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); return e; };

  function montar(el, { login = '', plano = 0, online, fonte }) {
    const st = { fase: 'parado', d: [], u: [], para: null, mira: null, obs: null };
    el.classList.add('vav'); el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Velocidade agora' + (login ? ' de ' + login : ''));
    let p = {};

    function cabeca(selo, cls) {
      const t = no('div', 'vav-topo'); t.append(no('b', '', 'Velocidade agora')); p.selo = no('span', 'vav-selo ' + (cls || ''), selo || ''); p.selo.hidden = !selo; t.append(p.selo); return t;
    }
    function botao(texto, cls, f) { const b = no('button', 'vav-bt ' + cls, texto); b.type = 'button'; b.addEventListener('click', f); return b; }

    function parado(erro) {
      soltar(); st.fase = 'parado'; p = {}; el.replaceChildren(cabeca());
      if (erro) { const e = no('p', 'vav-erro', erro); e.setAttribute('role', 'alert'); el.append(e); }
      else el.append(no('p', 'vav-frase', online === false ? 'O IXC mostra este cliente desconectado. Sem conexão não há velocidade para medir.' : 'Mostra quanto o cliente está usando, segundo a segundo, por 5 minutos.'));
      el.append(botao(erro ? 'Tentar de novo' : online === false ? 'Medir mesmo assim' : 'Ver velocidade ao vivo', 'cheio' + (online === false && !erro ? ' claro' : ''), ligar));
    }
    function ligar() {
      soltar(); Object.assign(st, { fase: 'ligando', d: [], u: [], mira: null }); p = {};
      const e = no('div', 'vav-esp'); e.setAttribute('role', 'status'); e.append(no('span', 'vav-gira'), no('span', '', 'Falando com o MikroTik…')); el.replaceChildren(cabeca(), e);
      st.para = fonte.iniciar({
        plano: m => { plano = m; },
        amostras: (d, u) => { if (st.fase === 'ligando') vivo(); if (st.fase !== 'vivo') return; st.d.push(...d); st.u.push(...u); st.d.length = st.u.length = Math.min(DURA, st.d.length); if (st.d.length >= DURA) terminar(); else pintar(); },
        erro: t => parado(t), fim: t => { if (st.fase === 'vivo') terminar(t); else if (st.fase === 'ligando') parado(t || 'A medição terminou antes de começar. Tente de novo.'); },
      });
    }
    function vivo() {
      st.fase = 'vivo'; p = {}; el.replaceChildren(cabeca('ao vivo'));
      const nums = no('div', 'vav-nums');
      for (const [k, nome, cor] of [['d', 'Download', 'var(--vav-d)'], ['u', 'Upload', 'var(--vav-u)']]) {
        const c = no('div'), r = no('span', 'vav-rot'), i = no('i'); i.style.setProperty('--c', cor); r.append(i, nome);
        const v = no('strong', 'vav-val'), n = document.createTextNode(''), un = no('small'); v.append(n, un); const pi = no('span', 'vav-sub'), me = no('span', 'vav-sub'); c.append(r, v, pi, me); nums.append(c); p[k] = { n, un, pi, me };
      }
      el.append(nums);
      if (plano) { const u = no('div', 'vav-uso'), t = no('div', 'vav-trilho'), i = no('i'), s = no('span'); t.append(i); u.append(t, s); el.append(u); p.uso = { i, s }; }
      const g = no('div', 'vav-graf'); p.svg = sv('svg', { 'aria-hidden': 'true' }); p.plot = no('div', 'vav-plot'); p.plot.tabIndex = 0; p.plot.setAttribute('role', 'img'); p.dica = no('div', 'vav-dica'); p.dica.hidden = true;
      g.append(p.svg, p.plot, p.dica); el.append(g); p.graf = g;
      p.plot.addEventListener('pointermove', e => mirar(posDe(e))); p.plot.addEventListener('pointerdown', e => mirar(posDe(e))); p.plot.addEventListener('pointerleave', () => mirar(null)); p.plot.addEventListener('blur', () => mirar(null));
      p.plot.addEventListener('keydown', e => { const passo = { ArrowLeft: -5, ArrowRight: 5, Home: -1e9, End: 1e9 }[e.key]; if (!passo) return; e.preventDefault(); mirar(Math.max(0, Math.min(st.d.length - 1, (st.mira ?? st.d.length - 1) + passo))); });
      p.leit = no('p', 'vav-leit'); p.leit.setAttribute('aria-live', 'polite'); el.append(p.leit);
      const pe = no('div', 'vav-pe'); p.tempo = no('span'); p.acao = botao('Parar', 'claro', () => terminar()); pe.append(p.tempo, p.acao); el.append(pe);
      const det = no('details'), tab = no('div', 'vav-tab'); det.append(no('summary', '', 'Ver em tabela'), tab); el.append(det); p.tab = tab; p.det = det; det.addEventListener('toggle', tabela);
      st.obs = new ResizeObserver(() => desenhar()); st.obs.observe(g);
    }
    function terminar(porque) {
      if (st.fase !== 'vivo') return; pararFonte(); st.fase = 'fim'; st.porque = porque || '';
      p.selo.textContent = 'terminou'; p.selo.classList.add('fim'); const b = botao('Medir de novo', 'claro', ligar); p.acao.replaceWith(b); p.acao = b; pintar();
    }
    function pararFonte() { const f = st.para; st.para = null; if (typeof f === 'function') f(); }
    function soltar() { pararFonte(); if (st.obs) { st.obs.disconnect(); st.obs = null; } }

    // ---------- números ----------
    function leitura() {
      const n = 15, d = media(st.d.slice(-n)), u = media(st.u.slice(-n));
      if (st.d.length < 8) return ['Medindo…', ''];
      if (plano && d >= plano * .85) return ['O cliente está usando quase todo o plano. A lentidão pode ser o uso na própria casa.', 'alto'];
      if (d + u < Math.max(.5, plano * .01)) return ['Quase sem uso agora. Para testar, peça ao cliente para abrir um vídeo.', ''];
      if (plano && d >= plano * .6) return ['Uso alto agora, mas ainda cabe no plano.', ''];
      return ['Uso normal agora' + (plano ? ', com folga no plano.' : '.'), ''];
    }
    function pintar() {
      const fim = st.fase === 'fim', n = st.d.length;
      for (const k of ['d', 'u']) { const [a, un] = vel(fim ? media(st[k]) : media(st[k].slice(-2))); p[k].n.data = a; p[k].un.textContent = un; const pico = 'Pico: ' + velTxt(Math.max(0, ...st[k])); p[k].pi.textContent = fim ? 'em média' : pico; p[k].me.textContent = fim ? pico : 'Média: ' + velTxt(media(st[k])); }
      if (p.uso) { const v = fim ? Math.max(...st.d) : media(st.d.slice(-2)), q = Math.round(100 * v / plano); p.uso.i.style.width = Math.min(100, q) + '%'; p.uso.s.replaceChildren(no('b', '', q + '%'), ` do plano de ${megas(plano)}${fim ? ' no pico' : ''}`); }
      const [t, c] = fim ? [`${st.porque ? st.porque + ' ' : ''}Medido por ${relogio(n)}. O maior uso foi de ${velTxt(Math.max(...st.d))} no download.`, st.porque ? 'alto' : ''] : leitura();
      if (p.leit.textContent !== t) { p.leit.textContent = t; p.leit.className = 'vav-leit ' + c; }
      p.tempo.textContent = fim ? 'Terminou' : 'Termina em ' + relogio(DURA - n);
      p.plot.setAttribute('aria-label', `Gráfico dos últimos ${relogio(n)}: download de ${velTxt(media(st.d.slice(-2)))} e upload de ${velTxt(media(st.u.slice(-2)))}. Use as setas para ver cada momento.`);
      desenhar(); tabela();
    }

    // ---------- gráfico ----------
    let G = null;
    function desenhar() {
      const W = Math.round(p.graf && p.graf.clientWidth); if (!W || !st.d.length) return;
      const H = W < 460 ? 150 : 200, L = 32, R = 15, T = 24, B = 20, pw = W - L - R, ph = H - T - B, topo = topoDe(Math.max(1, ...st.d, ...st.u) * 1.08);
      const X = s => L + s / DURA * pw, Y = v => T + ph - v / topo * ph, passo = Math.max(1, Math.ceil(DURA / (pw / 2)));
      const pontos = l => { const o = []; for (let i = 0; i < l.length; i += passo) o.push([X(Math.min(l.length - 1, i + (passo - 1) / 2)), Y(media(l.slice(i, i + passo)))]); const u = l.length - 1; if (o.length && passo > 1) o[o.length - 1] = [X(u), Y(l[u])]; return o; };
      const linha = q => q.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('');
      const pd = pontos(st.d), pu = pontos(st.u), f = document.createDocumentFragment(), txt = (x, y, t, a) => { const e = sv('text', { x, y, 'text-anchor': a }); e.textContent = t; f.append(e); };
      p.svg.setAttribute('viewBox', `0 0 ${W} ${H}`); p.svg.style.height = H + 'px';
      for (const k of [0, .5, 1]) { const y = Math.round(Y(topo * k)) + .5; f.append(sv('line', { class: 'vav-gr', x1: L, x2: W - R, y1: y, y2: y })); txt(L - 6, y + 4, nf(topo * k, topo < 4 && k === .5 ? 1 : 0), 'end'); }
      txt(0, 9, 'Mbps', 'start');
      for (let m = 0; m <= 5; m++) txt(X(m * 60), H - 4, m === 5 ? '5 min' : m, 'middle');
      if (plano && plano <= topo) { const y = Math.round(Y(plano)) + .5; f.append(sv('line', { class: 'vav-pl', x1: L, x2: W - R, y1: y, y2: y })); txt(W - R, y - 5, 'Plano ' + nf(plano, 0), 'end'); }
      if (pd.length > 1) f.append(sv('path', { class: 'vav-a', d: linha(pd) + `L${pd.at(-1)[0].toFixed(1)} ${Y(0)}L${pd[0][0].toFixed(1)} ${Y(0)}Z` }));
      f.append(sv('path', { class: 'vav-l u', d: linha(pu) }), sv('path', { class: 'vav-l d', d: linha(pd) }));
      const i = st.mira == null ? null : Math.min(st.mira, st.d.length - 1), q = i == null ? st.d.length - 1 : i;
      if (i != null) f.append(sv('line', { class: 'vav-mira', x1: X(i), x2: X(i), y1: T, y2: T + ph }));
      if (i != null || st.fase === 'vivo') f.append(sv('circle', { class: 'vav-p u', r: 4.5, cx: X(q), cy: Y(st.u[q]) }), sv('circle', { class: 'vav-p d', r: 4.5, cx: X(q), cy: Y(st.d[q]) }));
      p.svg.replaceChildren(f); G = { L, pw, W };
      p.dica.hidden = i == null;
      if (i != null) {
        const li = (k, nome) => { const r = no('div', k), c = no('i'), b = no('b', '', velTxt(st[k][i])); r.append(c, b, ' ' + nome); return r; };
        p.dica.replaceChildren(no('small', '', 'aos ' + relogio(i + 1)), li('d', 'download'), li('u', 'upload'));
        const w = p.dica.offsetWidth, x = X(i) + 12; p.dica.style.left = Math.max(0, x + w > W ? X(i) - 12 - w : x) + 'px';
      }
    }
    const posDe = e => { if (!G) return null; const r = p.plot.getBoundingClientRect(), s = Math.round((e.clientX - r.left - G.L) / G.pw * DURA); return Math.max(0, Math.min(st.d.length - 1, s)); };
    function mirar(i) { if (st.mira === i) return; st.mira = i; desenhar(); }
    function tabela() {
      if (!p.det || !p.det.open) return;
      const t = no('table'), h = no('tr'); for (const c of ['Momento', 'Download', 'Upload']) h.append(no('th', '', c)); const cab = no('thead'), corpo = no('tbody'); cab.append(h);
      for (let i = 0; i < st.d.length; i += 15) { const r = no('tr'), a = Math.min(st.d.length, i + 15); r.append(no('td', '', `${relogio(i)} a ${relogio(a)}`), no('td', '', velTxt(media(st.d.slice(i, a)))), no('td', '', velTxt(media(st.u.slice(i, a))))); corpo.prepend(r); }
      t.append(cab, corpo); p.tab.replaceChildren(t);
    }
    parado();
    return {
      ligar, desmontar: soltar, estado: () => st.fase,
      sair: () => { if (st.fase === 'ligando') parado(); else terminar(); },                 // a tela saiu da frente: não mede à toa
      atualizar: on => { if (on !== online) { online = on; if (st.fase === 'parado') parado(); } },
    };
  }

  // ═══════════ de onde vêm os números: o medidor, pelo canal desta medição ═══════════
  const ADM = ' Avise o administrador.';
  const PORQUES = {
    sem_acesso: 'Você não tem acesso à velocidade deste cliente.', login: 'Este cliente não tem login de internet cadastrado.',
    nao_instalado: 'A ligação com o MikroTik ainda não foi instalada.', ocupado: 'Já há 4 medições ao mesmo tempo. Tente de novo daqui a pouco.',
    medidor_desligado: 'O programa que lê o MikroTik está desligado.' + ADM, sem_resposta: 'O programa que lê o MikroTik não respondeu. Tente de novo.',
    cliente_desligado: 'Este cliente não está conectado no MikroTik agora.', porta_fechada: 'O MikroTik não respondeu.' + ADM, porta_incompleta: 'O MikroTik não aceitou a ligação.' + ADM,
    certificado_mudou: 'O MikroTik foi trocado ou reinstalado, e a ligação parou por segurança.' + ADM, senha_recusada: 'O MikroTik recusou o acesso do MoviOne.' + ADM,
    sem_permissao: 'O MikroTik não deixou ler a velocidade.' + ADM, conexao_caiu: 'A ligação com o MikroTik caiu. Tente de novo.', comando_recusado: 'O MikroTik recusou a leitura.' + ADM,
    rede: 'Sem resposta do sistema. Confira a internet e tente de novo.',
  };
  const porque = k => PORQUES[k] || 'Não consegui medir agora. Tente de novo.' + (k ? ' (' + String(k).slice(0, 30) + ')' : '');

  function doBanco(sb, ixcId) {
    let largou = 0;                                          // quando saiu da última medição deste cliente
    return { iniciar(cb) {
      const tela = Math.random().toString(36).slice(2, 10) + Date.now().toString(36), comeco = Date.now();
      let vivo = true, canal = null, dentro = false, id = null, n = 0, ultima = Date.now(), pediu = 0, olhando = false, denovo = false; const relogios = [];
      const mandar = (evento, mais) => { if (canal && dentro) try { canal.send({ type: 'broadcast', event: evento, payload: { tela, ...mais } }); } catch (e) {} };
      const largar = () => { relogios.splice(0).forEach(t => clearInterval(t)); const c = canal; canal = null; dentro = false; if (!c) return; largou = Date.now(); setTimeout(() => { try { sb.removeChannel(c); } catch (e) {} }, 400); };
      const fechar = () => { if (!vivo) return false; vivo = false; largar(); return true; };
      const falhou = k => { if (fechar()) cb.erro(porque(k)); };
      // o fim: se já havia leitura, fica o que foi medido, com o motivo quando não foi o tempo
      const acabou = (motivo, erro) => { if (!vivo) return; if (!n && (erro || motivo === 'cliente_desligado')) return falhou(motivo);
        if (!n && !denovo) { denovo = true; largar(); setTimeout(pedir, 1500); return; }     // entrou numa medição que já estava acabando: pede outra
        fechar();
        cb.fim(motivo === 'cliente_desligado' ? 'O cliente desconectou.' : ['tempo', 'parou', 'sem_ninguem', null, undefined, ''].includes(motivo) ? '' : porque(motivo)); };
      // as leituras chegam em pedaços numerados; se faltou um, pede tudo de novo
      const receber = (i, d, u) => {
        if (!vivo || !Array.isArray(d) || !Array.isArray(u) || !(i >= 0)) return;
        if (i > n) { if (Date.now() - pediu > 2500) { pediu = Date.now(); mandar('vendo', { falta: true }); } return; }
        const num = l => l.slice(n - i).map(x => Math.max(0, Number(x) || 0)), a = num(d), b = num(u);
        ultima = Date.now(); if (!a.length || a.length !== b.length) return;
        n += a.length; cb.amostras(a, b);
      };
      // sem leitura chegando: pergunta ao banco como está
      const conferir = async () => {
        if (!vivo || olhando || !id || Date.now() - ultima < 7000) return;
        olhando = true; let s = null;
        try { const r = await sb.rpc('velocidade_situacao', { p_id: id }); s = r && r.data && r.data.leitura; } catch (e) {}
        olhando = false; if (!vivo || !canal) return;
        if (!dentro && !n && Date.now() - ultima > 14000) return falhou('rede');
        if (s && s.situacao === 'erro') return acabou(s.motivo, true);
        if (s && s.situacao === 'fim') return acabou(s.motivo, false);
        if (s && s.situacao === 'lendo') mandar('vendo', { falta: true });
        if (n ? Date.now() - ultima > 25000 : Date.now() - comeco > 50000) acabou(n ? 'conexao_caiu' : 'sem_resposta', !n);
      };
      async function pedir() {
        if (!vivo) return; let r = null;
        try { const x = await sb.rpc('velocidade_pedir', { p_login: String(ixcId) }); if (x.error) throw x.error; r = x.data; } catch (e) { return falhou('rede'); }
        if (!vivo) return;                                   // desistiu antes da resposta: o medidor para sozinho
        if (!r || !r.ok) return falhou((r && r.erro) || 'rede');
        id = r.id; ultima = Date.now(); if (r.plano > 0) cb.plano(r.plano);
        canal = sb.channel(r.canal, { config: { broadcast: { self: false } } });
        canal.on('broadcast', { event: 'a' }, m => { const p = (m && m.payload) || {}; receber(p.i, p.d, p.u); })
          .on('broadcast', { event: 'tudo' }, m => { const p = (m && m.payload) || {}; if (p.para === tela) receber(0, p.d, p.u); })
          .on('broadcast', { event: 'fim' }, m => { const p = (m && m.payload) || {}; acabou(p.motivo, p.erro === true); })
          .subscribe(s => { if (!vivo) return; if (s === 'SUBSCRIBED') { dentro = true; mandar('vendo', { falta: true }); } else dentro = false; });
        relogios.push(setInterval(() => mandar('vendo'), 8000), setInterval(conferir, 3000));
      }
      setTimeout(pedir, Math.max(0, 2500 - (Date.now() - largou)));     // "Medir de novo" logo depois de "Parar": espera a anterior fechar
      return () => { if (!vivo) return; mandar('parar'); fechar(); };
    } };
  }

  // ═══════════ na página ═══════════
  const quadros = new Map(), FORA = 20;                      // segundos fora da vista até parar
  let ligado = null, ate = 0, vigia = 0;
  // a ligação com o MikroTik está instalada? (pergunta de novo a cada 3 minutos)
  function situacao(sb) {
    if (!ligado || Date.now() > ate) { ate = Date.now() + 180000;
      ligado = Promise.resolve(sb.rpc('velocidade_situacao')).then(r => { if (!r || r.error || !r.data) throw 0; return r.data.instalado === true; }).catch(() => { ate = Date.now() + 20000; return false; }); }
    return ligado;
  }
  function vigiar() {
    for (const [k, q] of quadros) {
      const aqui = q.el.isConnected; q.fora = aqui && q.el.getClientRects().length ? 0 : q.fora + 5;
      if (q.fora < FORA) continue;
      if (aqui) q.w.sair(); else { q.w.desmontar(); quadros.delete(k); }
    }
    if (!quadros.size) { clearInterval(vigia); vigia = 0; }
  }
  function encaixar(vaga, { sb, login = '', ixcId, online } = {}) {
    const k = String(ixcId || ''); if (!vaga || !sb || !/^\d+$/.test(k)) return;
    const q = quadros.get(k);
    if (q) { q.fora = 0; q.w.atualizar(online); vaga.replaceChildren(q.el); return; }
    vaga.dataset.velocidade = k;                             // a vaga pode mudar de dono enquanto a resposta não vem
    situacao(sb).then(sim => {
      if (!sim || !vaga.isConnected || vaga.dataset.velocidade !== k) return;
      if (quadros.has(k)) { vaga.replaceChildren(quadros.get(k).el); return; }
      if (!document.getElementById('css-velocidade')) { const s = document.createElement('style'); s.id = 'css-velocidade'; s.textContent = CSS; document.head.append(s); }
      const el = document.createElement('div'); quadros.set(k, { el, fora: 0, w: montar(el, { login, online, fonte: doBanco(sb, k) }) });
      vaga.replaceChildren(el); if (!vigia) vigia = setInterval(vigiar, 5000);
    });
  }
  window.addEventListener('pagehide', () => { for (const q of quadros.values()) q.w.sair(); });

  const CSS = `
    .vav{--vav-d:#2563eb;--vav-u:#e07a1f;--vav-sup:#fff;--vav-tx:#1e293b;--vav-tx2:#56657b;--vav-linha:#e3e8ee;--vav-trilho:#e8edf3;--vav-ok:#00864a;--vav-okf:#e6f7ef;--vav-av:#92400e;--vav-avf:#fef3e2;--vav-er:#b42318;--vav-erf:#feecec;
      position:relative;box-sizing:border-box;margin-top:10px;padding:12px;border:1px solid var(--vav-linha);border-radius:14px;background:var(--vav-sup);color:var(--vav-tx);font-family:inherit;font-size:12.5px;line-height:1.4;font-variant-numeric:tabular-nums;container:vav/inline-size}
    .dark-mode .vav,.dk .vav,.vav.escuro{--vav-d:#3987e5;--vav-u:#d95926;--vav-sup:#17212b;--vav-tx:#e6ebf0;--vav-tx2:#9fb0c0;--vav-linha:#2b3945;--vav-trilho:#263440;--vav-ok:#4ade80;--vav-okf:#12382a;--vav-av:#fcd34d;--vav-avf:#3a2a12;--vav-er:#fca5a5;--vav-erf:#3b1a22}
    .vav *{box-sizing:border-box}.vav [hidden]{display:none!important}
    .vav-topo{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px}
    .vav-topo b{font-size:13.5px;font-weight:800}
    .vav-selo{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:var(--vav-okf);color:var(--vav-ok);font-size:11px;font-weight:800}
    .vav-selo::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
    .vav-selo.fim{background:var(--vav-trilho);color:var(--vav-tx2)}
    .vav-frase{margin:4px 0 10px;color:var(--vav-tx2)}
    .vav-bt{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 16px;border:0;border-radius:999px;font:inherit;font-size:13px;font-weight:800;cursor:pointer;background:#00864a;color:#fff}
    .vav-bt.claro{min-height:36px;background:transparent;color:var(--vav-tx);border:1px solid var(--vav-linha)}
    .vav-bt.cheio{width:100%}.vav-bt:disabled{opacity:.55;cursor:default}
    .vav-bt:focus-visible,.vav-plot:focus-visible,.vav summary:focus-visible{outline:3px solid #60a5fa;outline-offset:2px}
    .vav-nums{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
    .vav-rot{display:flex;align-items:center;gap:6px;color:var(--vav-tx2);font-size:12px;font-weight:700}
    .vav-rot i{width:14px;height:3px;border-radius:2px;background:var(--c)}
    .vav-val{display:block;margin-top:1px;font-size:25px;font-weight:800;letter-spacing:-.6px;line-height:1.15;white-space:nowrap}
    .vav-val small{margin-left:4px;font-size:12px;font-weight:700;letter-spacing:0;color:var(--vav-tx2)}
    .vav-sub{display:block;color:var(--vav-tx2);font-size:12px}
    .vav-uso{margin-top:10px}.vav-uso span{display:block;margin-top:4px;color:var(--vav-tx2);font-size:12px}
    .vav-uso b{color:var(--vav-tx)}
    .vav-trilho{height:6px;border-radius:3px;background:var(--vav-trilho);overflow:hidden}.vav-trilho i{display:block;height:100%;border-radius:3px;background:var(--vav-d);transition:width .5s}
    .vav-graf{position:relative;margin-top:12px}
    .vav-graf svg{display:block;width:100%;overflow:visible}
    .vav-graf text{fill:var(--vav-tx2);font-size:11px;font-family:inherit}
    .vav-gr{stroke:var(--vav-linha);stroke-width:1}
    .vav-pl{stroke:var(--vav-tx2);stroke-width:1.5;stroke-dasharray:6 4}
    .vav-l{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.vav-l.d{stroke:var(--vav-d)}.vav-l.u{stroke:var(--vav-u)}
    .vav-a{fill:var(--vav-d);opacity:.1}
    .vav-p{stroke:var(--vav-sup);stroke-width:2}.vav-p.d{fill:var(--vav-d)}.vav-p.u{fill:var(--vav-u)}
    .vav-mira{stroke:var(--vav-tx2);stroke-width:1}
    .vav-plot{position:absolute;inset:0;cursor:crosshair;border-radius:6px;touch-action:pan-y}
    .vav-dica{position:absolute;z-index:2;top:0;padding:7px 10px;border-radius:10px;background:#0f1a24;color:#fff;font-size:12px;line-height:1.5;white-space:nowrap;pointer-events:none;box-shadow:0 6px 18px #0004}
    .vav-dica small{display:block;color:#b6c2ce;font-size:11px}.vav-dica i{display:inline-block;width:12px;height:3px;border-radius:2px;margin-right:6px;vertical-align:middle;background:var(--c)}
    .vav-dica .d{--c:#6aa6ff}.vav-dica .u{--c:#f59a4c}
    .vav-leit{margin:10px 0 0;padding:9px 11px;border-radius:11px;background:var(--vav-trilho)}
    .vav-leit.alto{background:var(--vav-avf);color:var(--vav-av)}
    .vav-erro{margin:8px 0 10px;padding:9px 11px;border-radius:11px;background:var(--vav-erf);color:var(--vav-er)}
    .vav-pe{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;color:var(--vav-tx2);font-size:12px}
    .vav details{margin-top:8px}.vav summary{width:max-content;padding:4px 0;color:var(--vav-tx2);font-size:12px;font-weight:700;cursor:pointer}
    .vav-tab{max-height:190px;overflow:auto;margin-top:4px;border:1px solid var(--vav-linha);border-radius:10px}
    .vav table{width:100%;border-collapse:collapse;font-size:12px}.vav th,.vav td{padding:6px 10px;text-align:right;border-top:1px solid var(--vav-linha)}.vav th{position:sticky;top:0;border-top:0;background:var(--vav-sup);color:var(--vav-tx2);font-weight:700}.vav th:first-child,.vav td:first-child{text-align:left}
    .vav-gira{width:16px;height:16px;border:2.5px solid var(--vav-trilho);border-top-color:var(--vav-ok);border-radius:50%;animation:vav-gira .8s linear infinite}
    .vav-esp{display:flex;align-items:center;gap:10px;min-height:40px;margin-top:6px;color:var(--vav-tx2)}
    @keyframes vav-gira{to{transform:rotate(1turn)}}@keyframes vav-pulsa{50%{opacity:.35}}
    .vav-selo:not(.fim)::before{animation:vav-pulsa 1.6s ease-in-out infinite}
    @container vav (min-width:460px){.vav-val{font-size:32px}.vav-nums{grid-template-columns:auto auto 1fr;gap:34px}.vav-uso{margin-top:12px}}
    @media(prefers-reduced-motion:reduce){.vav *,.vav *::before{animation:none!important;transition:none!important}}
  `;
  window.VelocidadeAoVivo = { encaixar, montar, vel, topoDe, DURA };
})();
