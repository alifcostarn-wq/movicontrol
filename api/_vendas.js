import {linhaClienteRapida} from './_ixc_espelho.js';
import crypto from 'node:crypto';
const planos={300:'79,90',500:'89,90',600:'99,90'};
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const dia=(n=0)=>new Date(Date.now()-10800000+n*86400000).toISOString().slice(0,10);
function cpfOk(s){
 if(!/^\d{11}$/.test(s)||/^(.)\1+$/.test(s))return false;
 for(let n of [9,10]){
  let soma=0;
  for(let i=0;i<n;i++)soma+=Number(s[i])*(n+1-i);
  if((soma*10%11)%10!==Number(s[n]))return false;
 }
 return true;
}
const opcoes={
 estadoCivil:['Solteiro(a)','Casado(a)','Divorciado(a)','Viúvo(a)','União estável'],
 moradia:['Próprio','Alugado','Cedido','Outro'],
 tipoImovel:['Casa','Apartamento','Outro'],
 pagamento:['Pix','Boleto','Cartão de crédito','Outro']
};
const arquivos=['documento','comprovante'];
function extras(d,p){
 for(const k of ['rg','orgaoEmissor','nomeMae','telefoneAlternativo','referencia','responsavel','observacoes',...Object.keys(opcoes)]){
  if(!d[k])continue;
  if(typeof d[k]!=='string'||d[k].length>(k==='observacoes'?500:150)||/[\x00-\x1f]/.test(d[k]))return false;
  const value=d[k].trim();
  if(opcoes[k]&&!opcoes[k].includes(value))return false;
  if(k==='telefoneAlternativo'&&!/^\d{10,11}$/.test(value))return false;
  p[k]=value;
 }
 if(d.localizacao){
  const {latitude,longitude}=d.localizacao;
  if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return false;
  p.localizacao={latitude,longitude};
 }
 return true;
}
function lerAnexos(d){
 const result={};
 for(const k of arquivos){
  if(!d[k])continue;
  const v=d[k];
  if(typeof v!=='string'||v.length>2000000)throw Error();
  const bytes=Buffer.from(v,'base64');
  if(bytes.toString('base64')!==v||bytes.length<32)throw Error();
  const jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes.at(-2)===255&&bytes.at(-1)===217;
  const pdf=bytes.subarray(0,5).toString()==='%PDF-'&&bytes.subarray(-1024).includes('%%EOF');
  if(!pdf&&!jpg)throw Error();
  result[k]={tipo:jpg?'jpg':'pdf',base64:v};
 }
 return result;
}
function adicionaisIXC(p){
 const campos={ie_identidade:p.rg,rg_orgao_emissor:p.orgaoEmissor,fone:p.telefoneAlternativo,nome_mae:p.nomeMae,referencia:p.referencia};
 if(p.estadoCivil&&p.estadoCivil!=='União estável')campos.estado_civil=p.estadoCivil.replace('(a)','');
 if(p.localizacao){
  campos.latitude=String(p.localizacao.latitude);
  campos.longitude=String(p.localizacao.longitude);
 }
 return Object.fromEntries(Object.entries(campos).filter(([,v])=>v));
}
function observacaoIXC(p){
 return [p.plano+' Mega','vencimento '+p.vencimento,'instalação solicitada '+p.data+' '+p.hora,
 p.estadoCivil==='União estável'&&'União estável',p.moradia,p.tipoImovel,p.pagamento&&'Preferência: '+p.pagamento,
 p.responsavel&&'Recebe a equipe: '+p.responsavel,p.observacoes].filter(Boolean).join(' | ');
}

const camposPedido='id,conversa_id,recebido_em,situacao,detalhe,ixc_id,em_processamento';
const idValido=v=>/^[1-9]\d{0,8}$/.test(String(v));
const soCPF=v=>String(v||'').replace(/\D/g,'');
const normalizar=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const config=async(e,sbUm)=>sbUm(e,'atend_vendas_config?id=eq.1&select=filial_id,id_tipo_cliente,automatico');
async function codigosIXC(e,ixc){
 // Apenas códigos para a tela administrativa. Nenhum dado de assinante sai daqui.
 const r=await ixc(e,'cliente',{qtype:'cliente.tipo_pessoa',query:'F',oper:'=',page:'1',rp:'80',sortname:'cliente.id',sortorder:'desc'});
 if(!Array.isArray(r.registros)||!r.registros.length)throw Error();
 const pares=new Map();
 for(const c of r.registros){
  if(c.tipo_pessoa!=='F'||!idValido(c.filial_id)||!idValido(c.id_tipo_cliente))continue;
  const key=c.filial_id+'-'+c.id_tipo_cliente;
  pares.set(key,{filial_id:Number(c.filial_id),id_tipo_cliente:Number(c.id_tipo_cliente)});
 }
 return [...pares.values()];
}
async function consultar(e,ixc,chave,valor){
 const r=await ixc(e,'cliente',{qtype:'cliente.'+chave,query:valor,oper:'=',page:'1',rp:'2'},'listar',9000);
 if(r.type==='error'||!/^\d+$/.test(String(r.total))||Number(r.total)!==(r.registros||[]).length||Number(r.total)>1)throw Error();
 const cli=r.registros?.[0];
 if(cli&&(!idValido(cli.id)||soCPF(cli[chave])!==soCPF(valor)))throw Error();
 return cli;
}
async function codigoCidade(e,sb,sbUm,p){
 const estado=await sbUm(e,'ixc_ufs?sigla=eq.'+p.uf+'&select=ixc_id');
 if(!idValido(estado?.ixc_id))return null;
 const cidades=await sb(e,'ixc_cidades?uf_id=eq.'+estado.ixc_id+'&select=ixc_id,nome&order=ixc_id.asc&limit=1000');
 const lista=cidades.filter(c=>normalizar(c.nome)===normalizar(p.cidade));
 return lista.length===1&&idValido(lista[0].ixc_id)?{cidade:String(lista[0].ixc_id),uf:String(estado.ixc_id)}:null;
}
async function integrar(io,v,cfg){
 const {e,sb,sbUm,ixc,fetchComPrazo}=io;
 const p=v.pedido;
 const caminho='atend_vendas?id=eq.'+v.id;
 const patch=(body,where='')=>sbUm(e,caminho+where+'&select='+camposPedido,{method:'PATCH',body});
 const estado=(situacao,detalhe,extra={})=>patch({situacao,detalhe,...extra});
 const incerto=['incluindo no IXC','verificar inclusão no IXC'].includes(v.situacao);
 const emCurso=['incluindo no IXC','consultando IXC'].includes(v.situacao);
 if(v.situacao==='cadastrado no IXC'||(emCurso&&Date.now()-Date.parse(v.em_processamento)<120000))return v;
 const pendente='pendente IXC';
 const confirmar='verificar inclusão no IXC';
 async function espelhar(id,registro){
  try{
   const cli=registro||await consultar(e,ixc,'id',String(id));
   if(!cli||soCPF(cli.cnpj_cpf)!==p.cpf||!cli.razao)throw Error();
   const linha=linhaClienteRapida(cli);
   linha.ie=cli.ie_identidade||linha.ie;
   linha.rg_emissor=cli.rg_orgao_emissor||linha.rg_emissor;
   linha.tel2=cli.fone||linha.tel2;
   // O cadastro já existente permanece sob responsabilidade da rotina regular do espelho.
   await sb(e,'clientes?on_conflict=ixc_id',{method:'POST',prefer:'resolution=ignore-duplicates,return=minimal',body:linha});
   return await estado('cadastrado no IXC','Ficha disponível no MoviOne. A instalação ainda precisa ser confirmada.',{ixc_id:id});
  }catch{
   return estado('aguardando espelho','IXC confirmado. Reconsultar para importar a ficha no MoviOne.',{ixc_id:id});
  }
 }
 if(v.situacao==='aguardando espelho'&&v.ixc_id)return espelhar(v.ixc_id);
 if(v.ixc_id)return v;
 if(!incerto){
  try{
   const claim=await patch({situacao:'consultando IXC',em_processamento:new Date().toISOString(),detalhe:null},
    '&situacao=eq.'+encodeURIComponent(v.situacao)+'&em_processamento='+(v.em_processamento?'eq.'+encodeURIComponent(v.em_processamento):'is.null'));
   if(!claim)return v;
  }catch(err){
   if(!String(err.message).includes('23505'))throw err;
   return patch({situacao:'revisar CPF',detalhe:'Já há um pedido deste CPF em processamento ou integrado.'},'&situacao=eq.'+encodeURIComponent(v.situacao));
  }
 }
 let tentou=incerto;
 try{
  const cpf=p.cpf.replace(/(...)(...)(...)(..)/,'$1.$2.$3-$4');
  const atual=await consultar(e,ixc,'cnpj_cpf',cpf)||await consultar(e,ixc,'cnpj_cpf',p.cpf);
  if(atual){
   if(incerto&&String(atual.obs||'').includes('MoviOn '+v.id))return espelhar(atual.id,atual);
   return estado('CPF já cadastrado, revisar','Não foi criado nem alterado outro cliente. Confira a titularidade.',{ixc_id:atual.id});
  }
  if(incerto)return estado(confirmar,'Resposta de inclusão inconclusiva. Confira o IXC antes de qualquer nova inclusão.');
  const local=await sbUm(e,'clientes?or=(cnpj.eq.'+cpf+',cnpj.eq.'+p.cpf+')&select=id&limit=1');
  if(local)return estado('revisar CPF','CPF localizado no MoviOne. Verifique o cadastro antes de prosseguir.');
  const cidade=await codigoCidade(e,sb,sbUm,p);
  if(!cidade)return estado(pendente,'Confira o nome da cidade e a UF no cadastro de cidades do IXC.');
  const body={filial_id:String(cfg.filial_id),id_tipo_cliente:String(cfg.id_tipo_cliente),...cidade,
   tipo_pessoa:'F',razao:p.nome,cnpj_cpf:cpf,data_nascimento:p.nascimento.split('-').reverse().join('/'),
   telefone_celular:p.telefone,email:p.email,cep:p.cep.replace(/(.....)(...)/,'$1-$2'),
   endereco:p.rua,numero:p.numero,bairro:p.bairro,complemento:p.complemento,
   ...adicionaisIXC(p),obs:'MoviOn '+v.id+' | '+observacaoIXC(p)};
  const gravando=await patch({situacao:'incluindo no IXC',em_processamento:new Date().toISOString()},'&situacao=eq.consultando%20IXC');
  if(!gravando)return v;
  tentou=true;
  const r=await fetchComPrazo(e.IXC_URL+'/webservice/v1/cliente',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(e.IXC_USER+':'+e.IXC_TOKEN).toString('base64')},body:JSON.stringify(body)},15000);
  const j=await r.json();
  if(j.type==='error'){
   const campo=Object.keys(body).find(k=>String(j.message||'').toLowerCase().includes(k)&&k.length>3);
   return estado(pendente,'Inclusão recusada pelo IXC. Confira '+(campo?'o campo '+campo:'os campos obrigatórios e a permissão de inclusão')+'.');
  }
  if(!r.ok||j.type!=='success'||!idValido(j.id))throw Error();
  await estado('aguardando espelho','Aguardando confirmação da ficha.',{ixc_id:j.id});
  return espelhar(j.id);
 }catch{
  return estado(tentou?confirmar:pendente,tentou?'Retorno incerto. A próxima consulta só verifica o IXC, sem nova inclusão.':'Consulta indisponível. Verifique o acesso ao IXC e tente novamente.');
 }
}

export async function vendas({e,body:b,res,user,sb,sbUm,lerPromocoesNoAr,motivoSemAcesso,ixc,fetchComPrazo}){
 const erro=error=>res.status(400).json({ok:false,error});
 const ok=o=>res.status(200).json({ok:true,...o});
 const db=(path,opt)=>sbUm(e,'atend_vendas'+path,opt);
 res.setHeader('Cache-Control','no-store');
 try{
 const io={e,sb,sbUm,ixc,fetchComPrazo};
 if(user){
  if(['vendas.config','vendas.configurar'].includes(b.acao)){
   if(!user.adminMoviOne)return erro('Apenas administradores do MoviOne.');
   const pares=await codigosIXC(e,ixc).catch(()=>null);
   if(b.acao==='vendas.config')return ok({pares,config:await config(e,sbUm)});
   const atual=await config(e,sbUm);
   const par=pares?.find(x=>x.filial_id===b.filial_id&&x.id_tipo_cliente===b.id_tipo_cliente);
   if(!par&&!(atual&&b.automatico===false))return erro('Selecione uma combinação válida do IXC.');
   await sb(e,'atend_vendas_config?on_conflict=id',{method:'POST',prefer:'resolution=merge-duplicates,return=minimal',body:{id:1,...(par||atual),automatico:b.automatico===true,alterado_por:user.id,alterado_em:new Date().toISOString()}});
   return ok({});
  }
  if(b.acao==='vendas.fila'){
   if(!user.verClientes)return erro('É necessário acesso à tela de clientes.');
   const offset=Number(b.offset||0);
   if(!Number.isSafeInteger(offset)||offset<0)return erro('Página inválida.');
   const lotes=await sb(e,'atend_vendas?recebido_em=not.is.null&select='+camposPedido+',nome:pedido->>nome,plano:pedido->>plano,data:pedido->>data,hora:pedido->>hora&order=recebido_em.desc,id.desc&limit=41&offset='+offset);
   const ids=lotes.slice(0,40).map(v=>v.conversa_id);
   const conv=ids.length?await sb(e,'atend_conversas?deleted_at=is.null&select=id,setor,atendente_id,coluna&id=in.('+ids.join(',')+')'):[];
   const liberar=new Set(conv.filter(c=>!motivoSemAcesso(user,c)).map(c=>c.id));
   const cfg=await config(e,sbUm);
   return ok({itens:lotes.slice(0,40).filter(v=>liberar.has(v.conversa_id)),mais:lotes.length>40,admin:user.adminMoviOne,configurado:!!cfg,automatico:!!cfg?.automatico});
  }

  const id=Number(b.conversa_id);
  if(!Number.isSafeInteger(id))return erro('Conversa inválida.');
  const c=await sbUm(e,'atend_conversas?id=eq.'+id+'&select=*');
  if(!c||c.deleted_at||motivoSemAcesso(user,c))return erro('Sem acesso.');
  if(b.acao==='vendas.integrar'||b.acao==='vendas.detalhe'){
   if(!user.verClientes||!/^[a-f0-9-]{36}$/.test(b.id))return erro('Pedido inválido.');
   const v=await db('?conversa_id=eq.'+id+'&id=eq.'+b.id+'&recebido_em=not.is.null&select='+camposPedido+',pedido');
   if(!v)return erro('Pedido indisponível.');
   if(b.acao==='vendas.detalhe')return ok({venda:v});
   if(!user.adminMoviOne)return erro('Apenas administradores do MoviOne podem enviar ao IXC.');
   const cfg=await config(e,sbUm);
   if(!cfg)return erro('Configure o IXC na fila de pedidos.');
   return ok({venda:await integrar(io,v,cfg)});
  }
  if(b.acao==='vendas.anexo'){
   if(!arquivos.includes(b.tipo)||typeof b.recebido!=='string'||!Number.isFinite(Date.parse(b.recebido)))return erro('Documento inválido.');
   const r=await db('?conversa_id=eq.'+id+'&recebido_em=eq.'+encodeURIComponent(b.recebido)+'&select=arquivo:anexos->'+b.tipo+'&limit=1');
   if(!r?.arquivo)return erro('Documento indisponível.');
   return ok({arquivo:r.arquivo});
  }
  if(b.acao==='vendas.pedido')return ok({venda:await db('?conversa_id=eq.'+id+'&recebido_em=not.is.null&select=pedido,situacao,ixc_id,recebido_em,detalhe&order=recebido_em.desc&limit=1')});
  const token=crypto.randomBytes(32).toString('hex');
  await db('',{method:'POST',body:{token_hash:hash(token),conversa_id:id}});
  return ok({token});
 }
 const token=String(b.token||'');
 const filtro='?token_hash=eq.'+hash(token)+'&criado_em=gt.'+new Date(Date.now()-7*86400000).toISOString();
 const convite=/^[a-f0-9]{64}$/.test(token)?await db(filtro+'&select=conversa_id,recebido_em'):null;
 if(convite?.recebido_em)return ok({recebido:true});
 const promos=(await lerPromocoesNoAr(e)).map(({titulo,texto,valida_ate})=>({titulo,texto,valida_ate}));
 const versao=hash(JSON.stringify({planos,promos}));
 if(b.acao==='vendas.catalogo')return ok({planos,promos,versao,min:dia(3),valido:!!convite});
 if(!convite)return erro('Solicite um novo link pelo MoviTalk.');
 if(versao!==b.versao)return erro('A oferta mudou. Atualize a página para continuar.');
 const p={};
 for(const k of 'nome cpf nascimento telefone email cep rua numero bairro cidade uf complemento plano vencimento data hora'.split(' ')){
  p[k]=String(b.pedido?.[k]??'').trim();
  if((!p[k]&&k!=='complemento')||p[k].length>150||/[\x00-\x1f]/.test(p[k]))return erro('Confira o campo '+k+'.');
 }
 const data=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s);
 if(!cpfOk(p.cpf))return erro('Confira o CPF.');
 if(!data(p.nascimento)||p.nascimento>=dia()||!/^\d{10,11}$/.test(p.telefone)||!/^\d{8}$/.test(p.cep)||!/^\S+@\S+\.\S+$/.test(p.email)||!/^([A-Z]){2}$/.test(p.uf)||!p.nome.includes(' '))return erro('Confira seus dados pessoais e endereço.');
 if(!Object.hasOwn(planos,p.plano)||!['5','10','15','20','25'].includes(p.vencimento)||!data(p.data)||p.data<dia(3)||!['08:00','10:00','14:00','16:00'].includes(p.hora))return erro('Confira o plano e escolha uma data com pelo menos 3 dias de antecedência.');
 p.mensalidade=planos[p.plano];p.promocoes=promos;
 if(!extras(b.pedido,p))return erro('Confira os dados adicionais e a localização.');
 let anexos;
 try{anexos=lerAnexos(b.pedido)}catch{return erro('Confira os documentos. Envie fotos ou PDFs de até 1,5 MB cada.')}
 if(Object.keys(anexos).length)p.documentos=Object.keys(anexos);
 const salvo=await db(filtro+'&recebido_em=is.null&select='+camposPedido,{method:'PATCH',body:{anexos,pedido:p,recebido_em:new Date().toISOString(),situacao:'pendente IXC'}});
 if(!salvo)return erro('Link utilizado ou expirado.');
 // O pré-cadastro já está confirmado, mesmo se o IXC estiver indisponível.
 await sb(e,'atend_mensagens',{method:'POST',prefer:'return=minimal',body:{
  conversa_id:convite.conversa_id,direcao:'sys',autor_nome:'MoviOn',
  conteudo:'Pedido recebido · '+p.plano+' Mega · instalação solicitada para '+p.data.split('-').reverse().join('/')+' às '+p.hora+'. Veja a ficha em Atendimento → Planos MoviOn.'
 }}).catch(()=>{});
 const cfg=await config(e,sbUm).catch(()=>null);
 if(cfg?.automatico)await integrar(io,{...salvo,pedido:p},cfg).catch(()=>{});
 return ok({recebido:true});
 }catch{return res.status(503).json({ok:false,error:'Serviço indisponível. Tente novamente.'})}
}
