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
  sair.onclick = async () => {
    if (ativo?.gravando || !confirm('Sair do NexoPonto e dos outros sistemas do MoviOne neste navegador?')) return;
    saindo = true;
    fechar();
    monitor.parar();
    conta.textContent = '';
    sair.hidden = true;
    situacao('Encerrando sessão…');
    try {
      const {error} = await sb.auth.signOut({scope:'local'});
      if (error) throw error;
      location.replace('/');
    } catch {
      aviso('Não foi possível confirmar a saída. Verifique a conexão e tente sair novamente.');
    }
  };
  function login() {
    fechar();
    monitor.parar();
    conta.textContent = '';
    sair.hidden = true;
    location.replace('/?abrir=nexoponto');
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
  async function abrir() {
    if (!window.supabase || !monitor) return aviso('Falha ao carregar o acesso do MoviOne. Confira a conexão.');
    const ctx = ativo = {};
    try {
      sb = window.supabase.createClient('https://mgtetsmcswdtvsgewcen.supabase.co', 'sb_publishable_sJbQFk74Yhxw9Mnt6r3Piw_ahaydtFQ');
      sb.auth.onAuthStateChange((evento,sessao) => {
        if (!saindo && (evento==='SIGNED_OUT' || (ctx.uid && sessao && sessao.user.id!==ctx.uid))) login();
      });
      const {data,error} = await sb.auth.getSession();
      if (error) throw error;
      if (!data.session) return login();
      ctx.uid = data.session.user.id;
      if (monitor.venceu(config.limiteMs)) return monitor.sairAgora(config);
      const perfil = await perfilAtual(ctx.uid);
      if (ativo !== ctx) return;
      conta.textContent = perfil?.nome || 'Conta MoviOne';
      sair.hidden = false;
      const acesso = permissao(perfil);
      if (!acesso) return aviso('Seu perfil não tem acesso ao NexoPonto. Peça a liberação em Usuários › Módulos › Outros sistemas.',false);
      const editar = acesso==='editar';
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
          if (permissao(perfil)!==acesso || !r.data) aviso('Seu acesso ao ponto mudou. Abra novamente.');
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
      if (ativo===ctx) aviso('Confira a conexão e a permissão da sua conta MoviOne.');
    }
  }
  abrir();
})();
