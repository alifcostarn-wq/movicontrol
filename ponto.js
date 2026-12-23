// Página independente do NexoPonto. A sessão pertence à mesma origem do MoviOne.
// A interface de importação roda isolada: o canal nunca envia credenciais a ela.
(() => {
  'use strict';
  if (window.top !== window.self) {
    document.body.replaceChildren();
    const abrir = document.createElement('a');
    abrir.href = '/nexoponto.html';
    abrir.target = 'ponto';
    abrir.textContent = 'Abrir NexoPonto em outra aba';
    document.body.append(abrir);
    return;
  }
  const area = document.getElementById('ponto-area');
  const status = document.getElementById('ponto-status');
  const voltar = document.getElementById('voltar');
  const conta = document.getElementById('conta');
  const sair = document.getElementById('sair');
  const monitor = window.MoviInatividade;
  let sb, ativo, saindo = false;
  const config = {
    sistema: 'NexoPonto', limiteMs: 7200000, avisoMs: 600000,
    aoSair: async () => {
      saindo = true;
      fechar();
      await sb.auth.signOut({scope:'local'});
    }
  };
  function situacao(texto, alerta=false) {
    status.textContent = texto;
    status.toggleAttribute('data-alerta',alerta);
  }
  function fechar() {
    if(equipe.open)equipe.close();
    el('usuarios').hidden=true;
    ativo?.canal?.close();
    clearInterval(ativo?.check);
    ativo = null;
    area.replaceChildren();
    sair.disabled = false;
  }
  function aviso(msg, tentar=true) {
    fechar();
    situacao('NexoPonto',true);
    const caixa = document.createElement('div');
    caixa.className='aviso';
    caixa.innerHTML='<img src="/nexoponto-icon.svg" alt=""><h1>NexoPonto</h1><p></p>';
    caixa.querySelector('p').textContent = msg;
    const botao = document.createElement('button');
    botao.textContent = tentar ? 'Abrir novamente' : 'Menu MoviOne';
    botao.onclick = tentar ? () => location.reload() : () => voltar.click();
    caixa.append(botao);
    area.replaceChildren(caixa);
  }
  voltar.addEventListener('click', ev => {
    if (ativo?.gravando) { ev.preventDefault(); return; }
    try { sessionStorage.removeItem('movi_hub_visto'); } catch {}
  });
  const el = id => document.getElementById(id);
  const msg = (texto='', ok=false, alvo='login-msg') => {
    el(alvo).textContent = texto;
    el(alvo).hidden = !texto;
    el(alvo).classList.toggle('ok',ok);
    if(texto && alvo==='aviso-equipe')equipe.scrollTop=0;
  };
  const form = el('form-login');
  const email = el('login-email');
  const senha = el('login-senha');
  const equipe = el('equipe');
  let recuperacao=false, inicializando=true, emLogin=false, dono=null, relogio;
  const iniciais = nome => nome.split(/\s+/).slice(0,2).map(v=>v.charAt(0)).join('').toUpperCase();
  function desenharRelogio(){
    const mostrador=el('minutos');
    if (!mostrador.children.length) {
      for (let i=0;i<60;i++){
        const marca=document.createElementNS('http://www.w3.org/2000/svg','path');
        marca.setAttribute('d',i%5?'M210 68v5':'M210 68v13');
        marca.setAttribute('transform','rotate('+i*6+' 210 210)');
        marca.setAttribute('stroke-width',i%5?'1.6':'3.4');
        marca.setAttribute('stroke-linecap','round');
        marca.setAttribute('opacity',i%5?'.45':'1');
        mostrador.append(marca);
      }
    }
    const d=new Date(), h=d.getHours(), m=d.getMinutes(), s=d.getSeconds();
    const rot=(nome,angulo)=>el(nome).setAttribute('transform','rotate('+angulo+' 210 210)');
    rot('hora',(h%12)*30+m/2); rot('minuto',6*m+s/10); rot('segundo',6*s);
    el('agora').textContent=d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
    el('hoje').textContent=d.toLocaleDateString('pt-BR',{weekday:'long',day:'numeric',month:'long'});
  }
  function mostrarEntrada(){
    document.body.classList.add('acesso');
    el('aguarde').hidden=true;
    el('login-painel').hidden=false;
    el('repetir').hidden=true;
    el('identidade').hidden=true;
    form.hidden=true;
    msg();
  }
  function exporSenha(ativa){
    senha.type=ativa?'text':'password';
    el('exibir').setAttribute('aria-label',ativa?'Ocultar senha':'Mostrar senha');
    el('exibir').setAttribute('aria-pressed',String(ativa));
  }
  function formulario(recuperar=false){
    mostrarEntrada();
    recuperacao=recuperar;
    exporSenha(false);
    senha.value='';
    senha.disabled=recuperar;
    form.hidden=false;
    el('senha-grupo').hidden=recuperar;
    el('voltar-login').hidden=!recuperar;
    el('titulo-login').textContent=recuperar?'Recuperar senha':'Entrar no NexoPonto';
    el('sub-login').textContent=recuperar?'Informe o e-mail da sua conta para receber o link de recuperação.':'Use o e-mail e a senha da sua conta MoviOne.';
    el('entrar').querySelector('span').textContent=recuperar?'Enviar link':'Entrar';
  }
  function falhaEntrada(texto){
    mostrarEntrada();
    el('titulo-login').textContent='Acesso indisponível';
    el('sub-login').textContent=texto;
    el('repetir').hidden=false;
  }
  function conectado(usuario,perfil){
    mostrarEntrada();
    const permitido=!!permissao(perfil);
    const nome=perfil?.nome || usuario.email || 'Conta MoviOne';
    el('meu-nome').textContent=nome;
    el('meu-email').textContent=perfil?.nome ? usuario.email : '';
    el('iniciais').textContent=iniciais(nome);
    el('titulo-login').textContent=permitido?'Entrar no NexoPonto':'Acesso não liberado';
    el('sub-login').textContent=permitido?'Continue com sua conta conectada ao MoviOne.':'Peça ao administrador para liberar o NexoPonto para sua conta.';
    el('identidade').hidden=false;
    el('continuar').hidden=!permitido;
  }
  function aguardar(valor){
    emLogin=valor;
    for(const botao of document.querySelectorAll('#login-painel button')) botao.disabled=valor;
    el('login-painel').setAttribute('aria-busy',String(valor));
    el('entrar').querySelector('span').textContent=valor?'Aguarde…':recuperacao?'Enviar link':'Entrar';
    el('continuar').textContent=valor?'Verificando…':'Continuar';
  }
  function login(){
    fechar();
    conta.textContent='';
    sair.hidden=true;
    monitor?.parar();
    document.body.classList.add('acesso');
    location.replace('/nexoponto.html');
  }
  async function encerrar(){
    if (saindo || ativo?.gravando || !confirm('Sair da conta MoviOne em todas as abas deste navegador?')) return;
    saindo=true;
    fechar();
    monitor.parar();
    conta.textContent='';
    sair.hidden=true;
    mostrarEntrada();
    el('titulo-login').textContent='Saindo…';
    el('sub-login').textContent='';
    try {
      const {error}=await sb.auth.signOut({scope:'local'});
      if(error) throw error;
      login();
    } catch {
      saindo=false;
      falhaEntrada('Não foi possível encerrar sua sessão. Confira a conexão e tente sair novamente.');
      el('repetir').textContent='Tentar sair novamente';
      el('repetir').onclick=encerrar;
    }
  }
  sair.onclick=encerrar;
  el('trocar').onclick=encerrar;
  el('repetir').onclick=()=>location.reload();
  el('exibir').onclick=()=>exporSenha(senha.type==='password');
  el('esqueci').onclick=()=>{formulario(true);email.focus();};
  el('voltar-login').onclick=()=>formulario(false);
  el('continuar').onclick=()=>entrar(true);
  form.addEventListener('submit', e=>{e.preventDefault();entrar(false);});
  async function entrar(continuar){
    if (emLogin || inicializando || saindo) return;
    msg();
    aguardar(true);
    try {
      const {data,error}=await sb.auth.getSession();
      if(error) throw error;
      if (continuar) {
        if (!dono || data.session?.user.id!==dono) return login();
        if (monitor.venceu(config.limiteMs)) return monitor.sairAgora(config);
      } else {
        if(data.session) return login();
        const endereco=email.value.trim().toLowerCase();
        if(recuperacao){
          const {error}=await sb.auth.resetPasswordForEmail(endereco,{redirectTo:location.origin+'/'});
          if(error) throw error;
          msg('Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha.',true);
          return;
        }
        const resposta=await sb.auth.signInWithPassword({email:endereco,password:senha.value});
        senha.value='';
        exporSenha(false);
        if(resposta.error || !resposta.data?.user){
          const codigo=resposta.error?.status;
          msg(codigo===429?'Muitas tentativas. Aguarde um pouco antes de tentar novamente.':
            !codigo || codigo>=500?'Não foi possível conectar. Tente novamente.':'E-mail ou senha inválidos. Confira os dados e tente novamente.');
          senha.focus();
          return;
        }
        dono=resposta.data.user.id;
        monitor.iniciar(config);
      }
      await abrir();
    } catch {
      senha.value='';
      if(dono) falhaEntrada('Não foi possível confirmar o acesso. Verifique sua conexão.');
      else msg('Falha ao conectar. Confira sua conexão e tente novamente.');
    } finally {
      aguardar(false);
    }
  }
  async function preparar(){
    desenharRelogio();
    relogio=setInterval(desenharRelogio,1000);
    if (!window.supabase || !monitor) return falhaEntrada('Confira a conexão para carregar o login do NexoPonto.');
    try {
      sb = window.supabase.createClient('https://mgtetsmcswdtvsgewcen.supabase.co', 'sb_publishable_sJbQFk74Yhxw9Mnt6r3Piw_ahaydtFQ',{auth:{detectSessionInUrl:false}});
      sb.auth.onAuthStateChange((evento,sessao)=>{
        if (saindo || inicializando) return;
        if (evento==='SIGNED_OUT' || (sessao && dono && sessao.user.id!==dono) ||
            (evento==='SIGNED_IN' && !dono && !emLogin)) login();
      });
      const {data,error}=await sb.auth.getSession();
      if(error) throw error;
      if(!data.session){
        formulario();
        const motivo=monitor.mensagemDeSaida();
        if(motivo) msg(motivo);
        return;
      }
      dono=data.session.user.id;
      if(monitor.venceu(config.limiteMs)) return monitor.sairAgora(config);
      const validacao=await sb.auth.getUser();
      if(validacao.error || validacao.data?.user?.id!==dono) {
        falhaEntrada('Não foi possível confirmar a sessão da sua conta. Confira sua conexão ou use outra conta.');
        el('login-painel').append(el('trocar'));
        return;
      }
      const perfil=await perfilAtual(dono);
      conectado(validacao.data.user,perfil);
    } catch { falhaEntrada('Não foi possível verificar a sessão do MoviOne. Confira a conexão e tente novamente.'); }
    finally { inicializando=false; }
  }
  async function mesmaSessao(ctx) {
    const {data,error} = await sb.auth.getSession();
    return !error && ctx === ativo && data?.session?.user?.id === ctx.uid;
  }
  function permissao(perfil) {
    if (perfil?.perfil === 'admin') return 'editar';
    if (!['operador','visualizador'].includes(perfil?.perfil) ||
        !Array.isArray(perfil.modulos) || !perfil.modulos.includes('ponto')) return null;
    return perfil.perfil === 'operador' && !perfil.modulos_ver?.includes('ponto') ? 'editar' : 'ver';
  }
  async function perfilAtual(uid) {
    const {data,error} = await sb.from('perfis').select('perfil,nome,modulos,modulos_ver').eq('id',uid).maybeSingle();
    if (error) throw error;
    return data;
  }
  // Somente o administrador da instalação pode abrir os cadastros.
  const cadastro=el('cadastro');
  let autorizados=[];
  function limparEquipe(){
    autorizados=[];
    el('busca').value='';
    el('autorizados').replaceChildren();
    cadastro.reset();
    msg('',false,'aviso-equipe');
  }
  function modoCadastro(novo){
    cadastro.reset();
    cadastro.hidden=!novo;
    el('lista-equipe').hidden=novo;
    el('tit-equipe').textContent=novo?'Novo usuário':'Usuários do NexoPonto';
    msg('',false,'aviso-equipe');
    if(novo) el('nome-novo').focus();
  }
  async function retirar(p,botao){
    const ctx=ativo;
    if(!ctx?.admin || botao.disabled || p.perfil==='admin')return;
    if(!confirm('Retirar o acesso de '+(p.nome||p.email)+' ao NexoPonto? A conta e os registros de ponto serão mantidos.'))return;
    botao.disabled=true;
    try {
      if(!await mesmaSessao(ctx)) return login();
      const {data,error}=await sb.rpc('ponto_revogar_acesso',{p_id:p.id});
      if(ctx!==ativo || !equipe.open)return;
      if(error)throw error;
      await atualizarLista(ctx);
      msg(data?'Acesso ao NexoPonto retirado.':'A permissão já foi alterada. Confira a lista.',true,'aviso-equipe');
    } catch {
      msg('Não foi possível confirmar a alteração. Confira a lista antes de tentar novamente.',false,'aviso-equipe');
    } finally {botao.disabled=false;}
  }
  function listar(){
    const busca=el('busca').value.toLocaleLowerCase().trim();
    const lista=el('autorizados');
    lista.replaceChildren();
    for(const p of autorizados){
      if(![p.nome,p.email].join(' ').toLocaleLowerCase().includes(busca))continue;
      const linha=document.createElement('div');
      linha.className='pessoa';
      linha.innerHTML='<div><b></b><small></small></div><div class="permissoes"><span class="nivel"></span></div>';
      linha.querySelector('b').textContent=p.nome || 'Usuário';
      linha.querySelector('small').textContent=p.email || '';
      linha.querySelector('.nivel').textContent=p.perfil==='admin'?'Administrador':permissao(p)==='editar'?'Ver e editar':'Só ver';
      if(p.perfil!=='admin'){
        const retirarBtn=document.createElement('button');
        retirarBtn.className='link retirar';
        retirarBtn.textContent='Retirar acesso';
        retirarBtn.onclick=()=>retirar(p,retirarBtn);
        linha.querySelector('.permissoes').append(retirarBtn);
      }
      lista.append(linha);
    }
    if(!lista.childElementCount) lista.textContent='Nenhuma conta encontrada.';
  }
  async function atualizarLista(ctx){
    el('autorizados').textContent='Conferindo a lista…';
    try {
      if(!await mesmaSessao(ctx) || (await perfilAtual(ctx.uid))?.perfil!=='admin') return login();
      const {data,error}=await sb.from('perfis').select('id,nome,email,perfil,modulos,modulos_ver')
        .in('perfil',['admin','operador','visualizador']).order('nome');
      if(error) throw error;
      if(!equipe.open || ctx!==ativo)return;
      autorizados=data.filter(p=>permissao(p));
      listar();
    } catch {
      el('autorizados').textContent='Falha ao consultar os usuários. Reabra a janela para tentar novamente.';
    }
  }
  el('usuarios').onclick=()=>{
    if(!ativo?.admin || ativo.gravando)return;
    modoCadastro(false);
    equipe.showModal();
    atualizarLista(ativo);
  };
  el('busca').oninput=listar;
  el('novo').onclick=()=>modoCadastro(true);
  el('cancelar').onclick=()=>modoCadastro(false);
  el('fechar-equipe').onclick=()=>equipe.close();
  equipe.addEventListener('close',limparEquipe);
  equipe.addEventListener('cancel',e=>{if(el('gravar').disabled)e.preventDefault();});
  cadastro.onsubmit=async e=>{
    e.preventDefault();
    const ctx=ativo;
    if(!ctx?.admin || el('gravar').disabled)return;
    const nome=el('nome-novo').value.trim(), email=el('email-novo').value.trim().toLowerCase();
    const senhaNova=el('senha-nova').value, acesso=el('acesso-novo').value;
    const aviso=(texto,ok=false)=>msg(texto,ok,'aviso-equipe');
    if(!nome) return aviso('Preencha o nome.');
    if(Array.from(senhaNova).length<8 || new TextEncoder().encode(senhaNova).length>72)
      return aviso('Informe uma senha com pelo menos 8 caracteres e até 72 bytes.');
    const botoes=[el('gravar'),el('cancelar'),el('fechar-equipe')];
    botoes.forEach(b=>b.disabled=true);
    try {
      if(!await mesmaSessao(ctx))return login();
      const {error}=await sb.rpc('ponto_cadastrar_usuario',{
        p_nome:nome,p_email:email,p_senha:senhaNova,p_acesso:acesso
      });
      if(ctx!==ativo || !equipe.open)return;
      if(error){
        if(error.code==='42501')return login();
        if(error.code==='23505'|| /já existe/i.test(error.message||''))
          return aviso('Este e-mail já está cadastrado. Libere o NexoPonto em Usuários do MoviOne.');
        throw error;
      }
      modoCadastro(false);
      el('busca').value='';
      aviso('Usuário cadastrado com acesso ao NexoPonto.',true);
      await atualizarLista(ctx);
    } catch {
      aviso('Não foi possível confirmar o cadastro. Confira a lista antes de tentar novamente.');
    } finally {
      el('senha-nova').value='';
      botoes.forEach(b=>b.disabled=false);
    }
  };
  async function abrir() {
    const ctx=ativo={uid:dono};
    try {
      const {data,error}=await sb.auth.getUser();
      if(error || !data?.user || data.user.id!==dono)throw Error();
      const perfil=await perfilAtual(ctx.uid);
      if(ativo!==ctx)return;
      const acesso=permissao(perfil);
      if(!acesso){
        fechar();
        conectado(data.user,perfil);
        msg('Somente usuários cadastrados e autorizados podem entrar no NexoPonto.');
        return;
      }
      const editar=acesso==='editar';
      ctx.admin=perfil.perfil==='admin';
      conta.textContent=perfil.nome || data.user.email || 'Conta MoviOne';
      const [arquivo,base] = await Promise.all([
        fetch('/nexoponto-base.html',{cache:'no-cache'}),
        sb.from('ponto_base').select('versao,dados').eq('id',1).single()
      ]);
      if (!arquivo.ok || base.error || !base.data) throw Error();
      const html = await arquivo.text();
      if (!html.includes('nexo-movione-v1')) throw Error();
      if (ativo !== ctx) return;
      if (!await mesmaSessao(ctx)) return login();
      monitor.iniciar(config);
      clearInterval(relogio);
      el('usuarios').hidden=!ctx.admin;
      sair.hidden=false;
      form.reset();
      document.body.classList.remove('acesso');
      let versao = base.data.versao;
      const estado = () => situacao(editar ? 'NexoPonto' : 'NexoPonto · Só ver');
      const frame = document.createElement('iframe');
      frame.title = 'NexoPonto — Controle de ponto';
      frame.setAttribute('sandbox','allow-scripts allow-forms allow-downloads allow-modals');
      const {port1,port2} = new MessageChannel();
      ctx.canal = port1;
      port1.onmessage = async ({data}) => {
        if (ativo !== ctx) return;
        if (data?.tipo==='atividade') {
          // O monitor compartilhado escuta o documento da aba, fora da área isolada.
          document.dispatchEvent(new Event('mousedown'));
          return;
        }
        if (typeof data?.rid === 'string') return pedido(data);
        if (data?.tipo!=='salvar' || ctx.gravando) return;
        if (!editar || typeof data.texto !== 'string')
          return port1.postMessage({erro:'Seu acesso é de consulta.'});
        ctx.gravando = true;
        sair.disabled = true;
        situacao('Salvando…');
        try {
          if (!await mesmaSessao(ctx)) throw Error();
          const r = await sb.from('ponto_base')
            .update({dados:data.texto,versao:versao+1})
            .eq('id',1).eq('versao',versao).select('versao').maybeSingle();
          if (ativo !== ctx) return;
          if (r.error) throw r.error;
          if (!r.data) return aviso('A base foi alterada ou seu acesso mudou. Abra novamente e refaça a última operação.');
          versao = r.data.versao;
          port1.postMessage({ok:true});
          estado();
        } catch {
          if (ativo === ctx) {
            situacao('Gravação não confirmada',true);
            port1.postMessage({erro:'Confira a conexão e abra o módulo novamente para verificar a última alteração.'});
          }
        } finally {
          ctx.gravando=false;
          if (ativo===ctx) sair.disabled=false;
        }
      };
      // Pedidos da área isolada (com rid): batidas e selfies do moviTec e o mapa.
      // Quem consulta é esta página, com a sessão do usuário; a área isolada só recebe o resultado.
      const responder = (rid, corpo) => { if (ativo === ctx) port1.postMessage({...corpo, rid}); };
      const diaOk = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T12:00:00Z'));
      const idOk = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
      const comoImagem = blob => new Promise((ok, falha) => {
        const r = new FileReader();
        r.onload = () => ok('data:image/jpeg;base64,' + String(r.result).split(',')[1]);
        r.onerror = () => falha(r.error);
        r.readAsDataURL(blob);
      });
      async function pedido(d) {
        const rid = d.rid.slice(0, 40);
        try {
          if (d.tipo === 'mapa') {
            const lat = Number(d.lat), lng = Number(d.lng);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
              return responder(rid, {erro:'Local inválido.'});
            window.open('https://www.google.com/maps/search/?api=1&query=' + lat.toFixed(6) + ',' + lng.toFixed(6), '_blank', 'noopener');
            return responder(rid, {ok:true});
          }
          if (!await mesmaSessao(ctx)) return login();
          if (d.tipo === 'movitec') {
            if (!diaOk(d.de) || !diaOk(d.ate) || d.de > d.ate) return responder(rid, {erro:'Período inválido.'});
            const {data, error} = await sb.rpc('ponto_movitec_batidas', {p_de:d.de, p_ate:d.ate});
            if (error) throw error;
            return responder(rid, {dados:data});
          }
          if (d.tipo === 'movitec-fotos') {
            const ids = Array.isArray(d.ids) ? [...new Set(d.ids.filter(idOk))].slice(0, 12) : [];
            if (!ids.length) return responder(rid, {fotos:[]});
            const {data, error} = await sb.rpc('ponto_movitec_detalhes', {p_ids:ids});
            if (error) throw error;
            const fotos = await Promise.all((data || []).map(async b => {
              let foto = null;
              try {
                const r = await sb.storage.from('ponto-selfies').download(b.selfie);
                if (!r.error && r.data && r.data.size <= 1048576) foto = await comoImagem(r.data);
              } catch {}
              const {selfie, ...resto} = b;
              return {...resto, foto};
            }));
            return responder(rid, {fotos});
          }
          responder(rid, {erro:'Pedido desconhecido.'});
        } catch (e) {
          responder(rid, {erro: e?.code === '42501' ? 'Seu acesso não inclui as batidas do moviTec.'
            : e?.code === '22023' ? String(e.message || 'Pedido inválido.') : 'Não foi possível consultar o moviTec. Confira a conexão.'});
        }
      }
      frame.onload = () => {
        if (ctx!==ativo) return;
        frame.onload = null;
        frame.contentWindow.postMessage('nexo-movione-v1','*',[port2]);
        port1.postMessage({texto:base.data.dados,editar});
        estado();
      };
      frame.srcdoc = html;
      area.replaceChildren(frame);
      async function conferir() {
        if (ativo!==ctx || ctx.gravando || ctx.conferindo) return;
        ctx.conferindo=true;
        try {
          if (!await mesmaSessao(ctx)) return login();
          const [perfil,r] = await Promise.all([
            perfilAtual(ctx.uid),sb.from('ponto_base').select('versao').eq('id',1).maybeSingle()
          ]);
          if (ativo!==ctx || ctx.gravando) return;
          if (r.error) throw r.error;
          if (permissao(perfil)!==acesso || (perfil?.perfil==='admin')!==ctx.admin || !r.data) return login();
          else if (r.data.versao>versao) situacao('Alterações em outra aba. Recarregue para atualizar.',true);
          else if (ctx.semRede) {ctx.semRede=false; estado();}
        } catch {
          if (ativo===ctx) {ctx.semRede=true; situacao('Confira a conexão',true);}
        } finally { ctx.conferindo=false; }
      }
      ctx.check = setInterval(conferir,60000);
      document.addEventListener('visibilitychange',()=>{if (!document.hidden) conferir();});
      window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
      window.addEventListener('beforeunload',e=>{if(ctx.gravando) {e.preventDefault(); e.returnValue='';}});
    } catch {
      if (ativo===ctx) { fechar(); falhaEntrada('Confira a conexão e a permissão da sua conta MoviOne.'); }
    }
  }
  preparar();
})();
