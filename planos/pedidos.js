// MoviOne > Clientes > Pedidos online. A autorização é conferida no servidor.
(()=>{
 const host=document.createElement('dialog');
 host.id='pedidos-online';
 host.setAttribute('aria-label','Pedidos online');
 document.body.append(host);
 const el=(tag,txt,cls)=>{
  const node=document.createElement(tag);
  if(txt!=null)node.textContent=txt;
  if(cls)node.className=cls;
  return node;
 };
 function botao(titulo,fn,cls=''){
  const btn=el('button',titulo,cls);
  btn.type='button';
  btn.onclick=async()=>{
   btn.disabled=true;
   try{await fn()}catch(e){aviso.textContent=e.message||'Não foi possível concluir a operação.'}
   finally{btn.disabled=false}
  };
  return btn;
 }
 const titulo=el('h2'),aviso=el('div',null,'po-aviso'),corpo=el('div');
 aviso.setAttribute('role','alert');
 let estado=null,offset=0,geracao=0;
 function iniciar(t){
  const topo=el('div',null,'po-linha');
  titulo.textContent=t;aviso.textContent='';
  topo.append(titulo,botao('Fechar',()=>host.close()));
  corpo.replaceChildren(el('p','Carregando…'));
  host.replaceChildren(topo,aviso,corpo);
  host.scrollTop=0;
  return ++geracao;
 }
 host.onclose=()=>{geracao++;host.replaceChildren();corpo.replaceChildren();estado=null};
 async function api(nome,dados){
  const res=await ifCobAPI('vendas.'+nome,dados);
  if(!res.ok)throw Error('Erro de comunicação com o MoviTalk.');
  return res;
 }
 async function fila(){
  const g=iniciar('Pedidos online');
  const r=await api('fila',{offset});
  if(g!==geracao)return;
  estado=r;
  const acoes=el('div',null,'po-linha');
  acoes.append(el('strong',r.automatico?'Envio automático ao IXC':'Envio manual ao IXC'),
   botao('Atualizar',fila));
  if(r.admin)acoes.append(botao('Configurar IXC',ajustes));
  corpo.replaceChildren(acoes);
  if(!r.configurado)corpo.append(el('p','Os pedidos ficam no MoviOne até a configuração do IXC.'));
  if(!r.itens.length)corpo.append(el('p','Nenhum pedido visível nesta página.'));
  for(const item of r.itens){
   const linha=el('div',null,'po-item');
   const cliente=el('div');
   cliente.append(el('strong',item.nome),el('p',item.plano+' Mega · '+item.data.split('-').reverse().join('/')+' às '+item.hora));
   linha.append(cliente,el('span',item.situacao),botao('Ver pedido',()=>detalhe(item)));
   corpo.append(linha);
  }
  const paginas=el('div',null,'po-linha');
  if(offset)paginas.append(botao('Anterior',()=>{offset-=40;return fila()}));
  if(r.mais)paginas.append(botao('Próxima',()=>{offset+=40;return fila()}));
  corpo.append(paginas);
 }
 async function ajustes(){
  const g=iniciar('Integração com o IXC');
  const r=await api('config');
  if(g!==geracao)return;
  corpo.replaceChildren(botao('Voltar aos pedidos',fila));
  if(r.config)corpo.append(el('p','Configuração atual · Filial '+r.config.filial_id+' · Tipo de cliente '+r.config.id_tipo_cliente+' · '+(r.config.automatico?'Automático':'Manual')));
  if(!r.pares?.length){
   corpo.append(el('p','Não foi possível consultar os códigos de pessoa física. Verifique a permissão de leitura no IXC.'));
  }else{
   corpo.append(el('p','Escolha uma combinação encontrada nos cadastros de pessoa física do IXC. Comece pelo envio manual e confira a primeira ficha.'));
   const select=el('select');
   select.setAttribute('aria-label','Filial e tipo de cliente');
   select.add(new Option('Selecionar filial e tipo de cliente',''));
   for(const [i,p] of r.pares.entries()){
    const atual=p.filial_id===r.config?.filial_id&&p.id_tipo_cliente===r.config?.id_tipo_cliente;
    select.add(new Option('Filial '+p.filial_id+' · Tipo de cliente '+p.id_tipo_cliente,String(i),false,atual));
   }
   const opt=el('label'),auto=el('input');auto.type='checkbox';auto.checked=!!r.config?.automatico;
   opt.append(auto,' Enviar novos cadastros automaticamente ao IXC');
   corpo.append(select,opt,el('p','O envio cria a ficha do cliente. Contrato, cobrança e ordem de instalação ficam para a equipe.'),
    botao('Salvar configuração',async()=>{
     if(!select.value)throw Error('Escolha a filial e o tipo de cliente.');
     if(auto.checked&&!confirm('Ativar a inclusão de novos clientes no IXC para os próximos pedidos?'))return;
     await api('configurar',{...r.pares[select.value],automatico:auto.checked});
     await fila();
    },'po-ok'));
  }
  if(r.config?.automatico)corpo.append(botao('Desativar envio automático',async()=>{await api('configurar',{automatico:false});await fila()}));
 }
 const rotulos={nome:'Titular',cpf:'CPF',nascimento:'Nascimento',rg:'RG',orgaoEmissor:'Órgão expedidor',nomeMae:'Nome da mãe',estadoCivil:'Estado civil',telefone:'WhatsApp',telefoneAlternativo:'Telefone alternativo',email:'E-mail',cep:'CEP',rua:'Rua',numero:'Número',complemento:'Complemento',bairro:'Bairro',cidade:'Cidade',uf:'UF',referencia:'Referência',moradia:'Imóvel',tipoImovel:'Tipo de imóvel',localizacao:'GPS',plano:'Plano (Mega)',mensalidade:'Mensalidade (R$)',pagamento:'Preferência de pagamento',vencimento:'Dia de vencimento',data:'Data solicitada',hora:'Horário solicitado',responsavel:'Quem recebe a equipe',observacoes:'Observações'};
 async function detalhe(item){
  const g=iniciar('Pedido de instalação');
  const chave={id:item.id,conversa_id:item.conversa_id};
  const {venda:v}=await api('detalhe',chave);
  if(g!==geracao)return;
  const p=v.pedido;
  const linha=el('div',null,'po-linha');
  linha.append(botao('Voltar aos pedidos',fila),botao('Atualizar',()=>detalhe(item)));
  corpo.replaceChildren(linha,el('h3',v.situacao+(v.ixc_id?' · IXC '+v.ixc_id:'')));
  corpo.append(el('p','Recebido em '+new Date(v.recebido_em).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'})+' · Conversa '+v.conversa_id));
  if(v.detalhe)corpo.append(el('p',v.detalhe));
  if(estado.admin&&estado.configurado&&(!v.ixc_id||v.situacao==='aguardando espelho')){
   const consulta=['incluindo no IXC','verificar inclusão no IXC','aguardando espelho'].includes(v.situacao);
   corpo.append(botao(consulta?'Verificar no IXC':'Enviar cadastro ao IXC',async()=>{
    if(!consulta&&!confirm('Incluir o cadastro de '+p.nome+' no IXC? Confira o CPF e o endereço antes de continuar.'))return;
    await api('integrar',chave);
    await detalhe(item);
   },'po-ok'));
  }
  const lista=el('dl');
  for(const [k,nome] of Object.entries(rotulos)){
   if(!p[k])continue;
   const valor=k==='localizacao'?p[k].latitude+', '+p[k].longitude:['nascimento','data'].includes(k)?p[k].split('-').reverse().join('/'):p[k];
   lista.append(el('dt',nome),el('dd',valor));
  }
  corpo.append(lista);
  for(const promo of p.promocoes||[])corpo.append(el('p','Campanha · '+promo.titulo));
  for(const tipo of p.documentos||[])corpo.append(botao(tipo==='documento'?'Baixar documento':'Baixar comprovante',async()=>{
   const {arquivo}=await api('anexo',{conversa_id:v.conversa_id,recebido:v.recebido_em,tipo});
   const a=el('a');
   a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(arquivo.base64),c=>c.charCodeAt(0))],{type:'application/octet-stream'}));
   a.download=tipo+'.'+arquivo.tipo;a.click();
   setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }));
 }
 document.getElementById('abrir-pedidos-online').onclick=async()=>{
  offset=0;host.showModal();
  try{await fila()}catch(e){corpo.replaceChildren();aviso.textContent=e.message}
 };
})();
