// O cliente do MoviOne mantém a sessão. A tela isolada recebe só a base de ponto.
(() => {
  const area = document.getElementById('ponto-area');
  const status = document.getElementById('ponto-status');
  const voltar = document.getElementById('ponto-voltar');
  let ativo;
  function fechar() {
    if (!ativo) return;
    ativo.canal?.close();
    clearInterval(ativo.check);
    ativo = null;
    area.replaceChildren();
    voltar.disabled = false;
    status.textContent = '';
  }
  function aviso(msg) {
    fechar();
    const aviso = document.createElement('p');
    aviso.textContent = msg;
    const refazer = document.createElement('button');
    refazer.className = 'btn';
    refazer.textContent = 'Abrir novamente';
    refazer.onclick = abrir;
    aviso.append(' ', refazer);
    area.replaceChildren(aviso);
  }
  const sessao = async ctx => {
    const { data, error } = await sbClient.auth.getSession();
    return !error && ctx === ativo && window._usuario?.id === ctx.uid &&
      data?.session?.user?.id === ctx.uid && podeTela('ponto');
  };
  async function abrir() {
    fechar();
    if (!window._usuario || !podeTela('ponto')) return aviso('Sem permissão para o NexoPonto.');
    const ctx = ativo = { uid: window._usuario.id };
    status.textContent = 'Abrindo NexoPonto…';
    area.replaceChildren();
    try {
      if (!await sessao(ctx)) throw Error();
      const [arquivo, base] = await Promise.all([
        fetch('/nexoponto.html', {cache:'no-cache'}),
        sbClient.from('ponto_base').select('versao,dados').eq('id',1).single()
      ]);
      if (base.error || !base.data || !arquivo.ok) throw Error();
      const html = await arquivo.text();
      if (!html.includes('nexo-movione-v1')) throw Error();
      if (ativo !== ctx) return;
      let versao = base.data.versao;
      const editar = podeEditarTela('ponto');
      const estado = () => status.textContent = editar ? 'NexoPonto · Base compartilhada' : 'NexoPonto · Só ver';
      const frame = document.createElement('iframe');
      frame.title = 'NexoPonto — Controle de ponto';
      frame.setAttribute('sandbox','allow-scripts allow-forms allow-downloads allow-modals');
      const { port1, port2 } = new MessageChannel();
      ctx.canal = port1;
      port1.onmessage = async ({data}) => {
        if (ativo !== ctx) return;
        if (data?.tipo === 'atividade') return resetarInatividade();
        if (data?.tipo !== 'salvar' || ctx.gravando) return;
        if (!editar || !podeEditarTela('ponto') || typeof data.texto !== 'string')
          return port1.postMessage({erro:'Seu acesso é de consulta.'});
        ctx.gravando = true;
        voltar.disabled = true;
        status.textContent = 'Salvando…';
        try {
          if (!await sessao(ctx)) throw Error();
          const r = await sbClient.from('ponto_base')
            .update({dados:data.texto, versao:versao+1})
            .eq('id',1).eq('versao',versao).select('versao').maybeSingle();
          if (ativo !== ctx) return;
          if (r.error) throw Error();
          if (!r.data) return aviso('A base foi alterada ou seu acesso mudou. Abra novamente e refaça a última operação.');
          versao = r.data.versao;
          port1.postMessage({ok:true});
          estado();
        } catch {
          if (ativo === ctx) {
            status.textContent = 'Gravação não confirmada';
            port1.postMessage({erro:'Confira a conexão e abra o módulo novamente para verificar a última alteração.'});
          }
        } finally {
          ctx.gravando = false;
          if (ativo === ctx) voltar.disabled = false;
        }
      };
      frame.onload = () => {
        if (ctx !== ativo) return;
        frame.onload = null;
        // O srcdoc tem origem opaca e recebe o canal uma única vez.
        frame.contentWindow.postMessage('nexo-movione-v1','*',[port2]);
        port1.postMessage({texto:base.data.dados, editar});
        estado();
      };
      frame.srcdoc = html;
      area.replaceChildren(frame);
      ctx.check = setInterval(async () => {
        if (ativo !== ctx || ctx.gravando) return;
        try {
          const r = await sbClient.from('ponto_base').select('versao').eq('id',1).maybeSingle();
          if (ativo !== ctx || ctx.gravando || r.error) return;
          if (!r.data) aviso('Acesso ao ponto encerrado.');
          else if (r.data.versao > versao) status.textContent = 'Há alterações. Reabra o módulo para atualizar.';
        } catch { /* A gravação sempre verifica a versão no banco. */ }
      },60000);
    } catch {
      if (ativo === ctx) aviso('Confira a conexão e sua permissão de acesso ao ponto.');
    }
  }
  sbClient.auth.onAuthStateChange((ev,s) => {
    if (ativo && (ev === 'SIGNED_OUT' || (s && s.user.id !== ativo.uid))) fechar();
  });
  window.MoviPonto = { abrir, fechar };
})();
