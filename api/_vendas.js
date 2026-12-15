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
export async function vendas({e,body:b,res,user,sbUm,lerPromocoesNoAr,motivoSemAcesso,ixc,fetchComPrazo}){
 const erro=error=>res.status(400).json({ok:false,error});
 const ok=o=>res.status(200).json({ok:true,...o});
 const db=(path,opt)=>sbUm(e,'atend_vendas'+path,opt);
 res.setHeader('Cache-Control','no-store');
 try{
 if(user){
  const id=Number(b.conversa_id);
  if(!Number.isSafeInteger(id))return erro('Conversa inválida.');
  const c=await sbUm(e,'atend_conversas?id=eq.'+id+'&select=*');
  if(!c||motivoSemAcesso(user,c))return erro('Sem acesso.');
  if(b.acao==='vendas.pedido')return ok({venda:await db('?conversa_id=eq.'+id+'&recebido_em=not.is.null&select=pedido,situacao,ixc_id&order=recebido_em.desc&limit=1')});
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
 const salvo=await db(filtro+'&recebido_em=is.null',{method:'PATCH',body:{pedido:p,recebido_em:new Date().toISOString(),situacao:'pendente IXC'}});
 if(!salvo)return erro('Link utilizado ou expirado.');
 // Sem repetição automática após timeout de inclusão.
 if(process.env.IXC_VENDAS_PADRAO){
  try{
   const base=JSON.parse(process.env.IXC_VENDAS_PADRAO);
   const buscar=async(t,k,v)=>{
    const r=await ixc(e,t,{qtype:t+'.'+k,query:v,oper:'=',page:'1',rp:'2'});
    if(r.total==null||Number(r.total)>1||Number(r.total)!==(r.registros||[]).length)throw Error();
    return r.registros?.[0];
   };
   const cpf=p.cpf.replace(/(...)(...)(...)(..)/,'$1.$2.$3-$4');
   const atual=await buscar('cliente','cnpj_cpf',cpf);
   let id=atual?.id;
   if(!id){
    const cidade=await buscar('cidade','nome',p.cidade);
    if(!cidade?.id||!base.filial_id||base.uf!==p.uf)throw Error();
    const {uf,...defaults}=base;
    const r=await fetchComPrazo(e.IXC_URL+'/webservice/v1/cliente',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(e.IXC_USER+':'+e.IXC_TOKEN).toString('base64')},body:JSON.stringify({...defaults,tipo_pessoa:'F',razao:p.nome,cnpj_cpf:cpf,data_nascimento:p.nascimento.split('-').reverse().join('/'),telefone_celular:p.telefone,email:p.email,cep:p.cep.replace(/(.....)(...)/,'$1-$2'),endereco:p.rua,numero:p.numero,bairro:p.bairro,cidade:cidade.id,complemento:p.complemento,obs: p.plano+' Mega | vencimento '+p.vencimento+' | instalação solicitada '+p.data+' '+p.hora})},15000);
    const j=await r.json();if(!r.ok||j.type!=='success')throw Error();id=j.id;
   }
   if(Number(id)>0)await db(filtro,{method:'PATCH',body:{ixc_id:id,situacao:atual?'CPF já cadastrado, revisar':'cadastrado no IXC'}});
  }catch{ /* preserva pedido na fila para conferência */ }
 }
 return ok({recebido:true});
 }catch{return res.status(503).json({ok:false,error:'Serviço indisponível. Tente novamente.'})}
}
