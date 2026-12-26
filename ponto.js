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
    if (ativo?.gravando || (ativo?.pendente && !confirm('A última alteração do ponto ainda não foi salva. Sair mesmo assim?'))) { ev.preventDefault(); return; }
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
  let autorizados=[], empresas=[], acessos={};
  function limparEquipe(){
    autorizados=[];empresas=[];acessos={};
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
  // Acesso por empresa: sem escolha, o usuário alcança todas (inclusive as que forem criadas depois).
  function textoEmpresas(p){
    const lista=acessos[p.id];
    if(!lista)return 'Todas as empresas';
    const nomes=empresas.filter(e=>lista[e.id]).map(e=>e.nome);
    return nomes.length===1?nomes[0]:nomes.length+' empresas';
  }
  function escolherEmpresas(p,linha,botao){
    const aberta=linha.querySelector('.empresas');
    botao.setAttribute('aria-expanded',String(!aberta));
    if(aberta)return aberta.remove();
    const soVer=permissao(p)!=='editar', atual=acessos[p.id];
    const caixa=document.createElement('form');
    caixa.className='empresas';
    const opcoes=soVer?[['','Sem acesso'],['ver','Só ver']]:[['','Sem acesso'],['ver','Só ver'],['editar','Ver e editar']];
    const linhas=empresas.map(e=>{
      const rotulo=document.createElement('label'), nome=document.createElement('span'), sel=document.createElement('select');
      nome.textContent=e.nome;
      for(const [v,t] of opcoes)sel.append(new Option(t,v));
      const nivel=atual?atual[e.id]||'':(soVer?'ver':'editar');
      sel.value=soVer&&nivel==='editar'?'ver':nivel;
      sel.dataset.id=e.id;
      rotulo.append(nome,sel);
      return rotulo;
    });
    const todas=document.createElement('label'), marca=document.createElement('input'), texto=document.createElement('span');
    marca.type='checkbox';marca.checked=!atual;todas.className='todas';
    texto.textContent='Todas as empresas, inclusive as que forem criadas';
    todas.append(marca,texto);
    const mostrar=()=>linhas.forEach(l=>{l.hidden=marca.checked;});
    marca.onchange=mostrar;mostrar();
    const salvar=document.createElement('button');
    salvar.className='primaria';salvar.type='submit';salvar.textContent='Salvar empresas';
    caixa.append(todas,...linhas,salvar);
    caixa.onsubmit=async e=>{
      e.preventDefault();
      const ctx=ativo;
      if(!ctx?.admin || salvar.disabled)return;
      const escolha={};
      for(const sel of caixa.querySelectorAll('select'))if(sel.value)escolha[sel.dataset.id]=sel.value;
      if(!marca.checked && !Object.keys(escolha).length)
        return msg('Escolha ao menos uma empresa ou use Retirar acesso.',false,'aviso-equipe');
      salvar.disabled=true;
      try{
        if(!await mesmaSessao(ctx))return login();
        const {error}=await sb.rpc('ponto_acessos_definir',{p_usuario:p.id,p_empresas:marca.checked?null:escolha});
        if(ctx!==ativo || !equipe.open)return;
        if(error)throw error;
        await atualizarLista(ctx);
        msg('Empresas de '+(p.nome||p.email)+' atualizadas.',true,'aviso-equipe');
      }catch(erro){
        msg(erro?.code==='22023'?erro.message:'Não foi possível salvar. Confira a lista antes de tentar novamente.',false,'aviso-equipe');
      }finally{salvar.disabled=false;}
    };
    linha.append(caixa);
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
      if(p.perfil!=='admin' && (empresas.length>1 || acessos[p.id])){
        const abrirBtn=document.createElement('button');
        abrirBtn.className='link';
        abrirBtn.textContent=textoEmpresas(p);
        abrirBtn.setAttribute('aria-expanded','false');
        abrirBtn.onclick=()=>escolherEmpresas(p,linha,abrirBtn);
        linha.querySelector('.permissoes').append(abrirBtn);
      }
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
      const [{data,error},porEmpresa]=await Promise.all([
        sb.from('perfis').select('id,nome,email,perfil,modulos,modulos_ver')
          .in('perfil',['admin','operador','visualizador']).order('nome'),
        sb.rpc('ponto_acessos_lista')
      ]);
      if(error || porEmpresa.error) throw error || porEmpresa.error;
      if(!equipe.open || ctx!==ativo)return;
      empresas=porEmpresa.data.empresas;
      acessos=porEmpresa.data.acessos;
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
  // Recusas do banco já vêm explicadas em português. O resto é falha de conexão: a área isolada tenta de novo.
  const RECUSAS = new Set(['42501','22023','22008','23503','23505','23514','54000','P0001']);
  function explicar(e) {
    const texto = String(e?.message || '');
    if (!RECUSAS.has(e?.code)) return {erro:'Não foi possível falar com o MoviOne. Confira a conexão.', rede:true};
    if (/^(permission denied|duplicate key|new row|null value|insert or update)/i.test(texto))
      return {erro:e.code === '42501' ? 'Seu acesso não permite isto. Entre novamente ou fale com o administrador.' : 'O banco recusou o pedido.'};
    return {erro:texto || 'Pedido recusado.'};
  }
  // A página isolada só executa dois scripts: o cálculo (ponto-nucleo.js) e o do aplicativo. A regra de
  // segurança dela recebe o hash exato dos dois, calculado aqui a cada abertura.
  async function montarPagina(html, nucleo) {
    const linhas = t => t.replace(/\r\n?/g, '\n');
    const p = /^([\s\S]*?)<script>([\s\S]*)<\/script>([\s\S]*)$/.exec(linhas(html));
    const regra = "script-src 'none'", conta = linhas(nucleo);
    if (!p || p[1].split(regra).length !== 2 || !conta.includes('PontoNucleo') || /<\/script/i.test(conta)) throw Error('Página do ponto incompleta');
    const hash = async t => {
      const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
      return "'sha256-" + btoa(String.fromCharCode(...b)) + "'";
    };
    const hashes = await Promise.all([conta, p[2]].map(hash));
    return p[1].replace(regra, () => 'script-src ' + hashes.join(' ')) +
      '<script>' + conta + '<\/script><script>' + p[2] + '<\/script>' + p[3];
  }
  const texto = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  // Pedidos que a área isolada pode fazer ao banco. Nada fora desta lista sai daqui.
  const BANCO = {
    abrir: d => ['ponto_abrir', {p_conhecidas: d.conhecidas || {}}],
    gravar: d => ['ponto_gravar', {p_mudancas: d.mudancas, p_origem: d.origem === 'backup' ? 'backup' : 'edicao'}],
    historico: d => ['ponto_historico', {p_empresa: d.empresa, p_antes: d.antes || null, p_limite: d.limite || 60}],
    restaurar: d => ['ponto_restaurar', {p_empresa: d.empresa, p_para: d.para, p_de: d.de}],
    equipe: () => ['ponto_equipe', {}],
    tecnicos: () => ['ponto_tecnicos', {}],
    'tecnico-acesso': d => ['ponto_tecnico_acesso', {p_tecnico: d.id, p_liberar: d.liberar}],
    os: d => ['ponto_os_periodo', {p_de: d.de, p_ate: d.ate}],
    conferencias: d => ['ponto_conferencias_mes', {p_empresa: d.empresa, p_mes: d.mes}],
    config: () => ['ponto_config_ler', {}],
    'config-gravar': d => ['ponto_config_gravar', {p_dados: d.dados}],
    custo: d => ['ponto_custo_ver', {p_empresa: d.empresa, p_mes: d.mes}],
    'custo-lancar': d => ['ponto_custo_lancar', {p_empresa: d.empresa, p_mes: d.mes, p_valor: d.valor,
      p_vencimento: d.vencimento, p_plano: d.plano, p_historico: d.historico}],
  };
  // Alteram dados: não deixam sair da página no meio.
  const GRAVAM = new Set(['gravar','restaurar','config-gravar','custo-lancar','tecnico-acesso']);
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
      const [arquivo,calculo,base] = await Promise.all([
        fetch('/nexoponto-base.html',{cache:'no-cache'}),
        fetch('/ponto-nucleo.js',{cache:'no-cache'}),
        sb.rpc('ponto_abrir',{p_conhecidas:{}})
      ]);
      if (!arquivo.ok || !calculo.ok || base.error || !base.data) throw Error();
      const pagina = await arquivo.text();
      if (!pagina.includes('nexo-movione-v2')) throw Error();
      const html = await montarPagina(pagina, await calculo.text());
      if (ativo !== ctx) return;
      if (!await mesmaSessao(ctx)) return login();
      monitor.iniciar(config);
      clearInterval(relogio);
      el('usuarios').hidden=!ctx.admin;
      sair.hidden=false;
      form.reset();
      document.body.classList.remove('acesso');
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
        if (data?.tipo==='empresa' && texto(data.id, 80)) {
          try { localStorage.setItem('nexoponto_empresa', data.id); } catch {}
          return;
        }
        // Alteração na tela que ainda não chegou ao banco (sem internet).
        if (data?.tipo==='pendente') {
          ctx.pendente = !!data.valor;
          if (ctx.pendente) situacao('Alteração não salva', true); else estado();
        }
      };
      // Pedidos da área isolada (com rid): a base do ponto, as batidas e selfies do moviTec e o mapa.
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
          if (Object.hasOwn(BANCO, d.tipo)) {
            if (d.tipo === 'gravar' && !editar) return responder(rid, {erro:'Seu acesso é de consulta.'});
            const grava = GRAVAM.has(d.tipo);
            if (grava) { ctx.gravando = true; sair.disabled = true; situacao('Salvando…'); }
            try {
              const {data, error} = await sb.rpc(...BANCO[d.tipo](d));
              if (ativo !== ctx) return;
              if (error?.code === 'PGRST301' || error?.code === 'PGRST303') return login();
              if (error) { if (grava) situacao('Gravação não confirmada', true); return responder(rid, explicar(error)); }
              if (grava) { ctx.semRede = false; estado(); }
              return responder(rid, {dados:data});
            } finally {
              if (grava) { ctx.gravando = false; if (ativo === ctx) sair.disabled = false; }
            }
          }
          if (d.tipo === 'config-testar') {
            const {data:s} = await sb.auth.getSession();
            const r = await fetch('/api/atendimento', {method:'POST',
              headers:{'Content-Type':'application/json', Authorization:'Bearer ' + s.session.access_token},
              body:JSON.stringify({acao:'ponto.testar'})});
            const j = await r.json().catch(() => null);
            return responder(rid, r.ok && j?.ok ? {dados:j} : {erro:j?.error || 'Não foi possível enviar o teste.'});
          }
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
          responder(rid, explicar(e));
        }
      }
      frame.onload = () => {
        if (ctx!==ativo) return;
        frame.onload = null;
        frame.contentWindow.postMessage('nexo-movione-v2','*',[port2]);
        let ultima = null;
        try { ultima = localStorage.getItem('nexoponto_empresa'); } catch {}
        port1.postMessage({tipo:'inicio',dados:base.data,admin:ctx.admin,ultima});
        estado();
      };
      frame.srcdoc = html;
      area.replaceChildren(frame);
      async function conferir() {
        if (ativo!==ctx || ctx.gravando || ctx.conferindo) return;
        ctx.conferindo=true;
        try {
          if (!await mesmaSessao(ctx)) return login();
          const [perfil,r] = await Promise.all([perfilAtual(ctx.uid),sb.rpc('ponto_versoes_atuais')]);
          if (ativo!==ctx || ctx.gravando) return;
          if (permissao(perfil)!==acesso || (perfil?.perfil==='admin')!==ctx.admin) return login();
          if (r.error) throw r.error;
          // A área isolada compara com o que tem e busca sozinha o que os outros salvaram.
          port1.postMessage({tipo:'versoes',versoes:r.data});
          if (ctx.semRede) {ctx.semRede=false; estado();}
        } catch {
          if (ativo===ctx) {ctx.semRede=true; situacao('Confira a conexão',true);}
        } finally { ctx.conferindo=false; }
      }
      // Rápido para a batida do técnico aparecer logo; com a aba escondida não consulta nada.
      ctx.check = setInterval(()=>{if (!document.hidden) conferir();},20000);
      document.addEventListener('visibilitychange',()=>{if (!document.hidden) conferir();});
      window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
      window.addEventListener('beforeunload',e=>{if(ativo===ctx && (ctx.gravando || ctx.pendente)) {e.preventDefault(); e.returnValue='';}});
    } catch {
      if (ativo===ctx) { fechar(); falhaEntrada('Confira a conexão e a permissão da sua conta MoviOne.'); }
    }
  }
  preparar();
})();
