'use strict';
// MoviRadar • consultas públicas centralizadas. Nunca mede a conexão do assinante.
const cfg=require('../radar/fontes.json');
const {consultas,normalizar}=require('../radar/coleta.js');
const {aplicar,painel,historico,evolucao,alertas,dia}=require('../radar/estado.js');
const {coletar:coletarMeta}=require("../radar/meta.js");
const {coletarWeb,painelWeb}=require('../radar/web.js');
const agora=()=>Math.floor(Date.now()/1000);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const falha=(status,mensagem)=>Object.assign(new Error(mensagem),{status});
function ambiente(){
  const url=(process.env.SUPABASE_URL||'').replace(/\/+$/,'');
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url.startsWith('https://')||!key)throw falha(503,'O servidor de dados não foi configurado.');
  return {url,key};
}
async function banco(caminho,body){
  const {url,key}=ambiente();
  const r=await fetch(url+'/rest/v1/'+caminho,{
    method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(13500),
    headers:{apikey:key,authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined
  });
  // Compatibilidade durante a publicação da nova função no banco.
  if(r.status===404&&caminho==='rpc/moviradar_painel'){
    await r.body?.cancel();
    return banco('rpc/moviradar_ler',{});
  }
  if(!r.ok)throw falha(503,'Não foi possível consultar o acervo.');
  return r.json();
}
async function autorizar(req){
  const token=req.headers.authorization;
  if(!/^Bearer [^\s]{10,7000}$/.test(token||''))throw falha(401,'Entre com a sua conta MoviOne.');
  const {url,key}=ambiente();
  const r=await fetch(url+'/auth/v1/user',{headers:{apikey:process.env.SUPABASE_ANON_KEY||process.env.SUPABASE_PUBLISHABLE_KEY||key,authorization:token},
    signal:AbortSignal.timeout(9000),redirect:'error'});
  if(r.status===401||r.status===403)throw falha(401,'Sessão expirada.');
  if(!r.ok)throw falha(503,'Falha ao validar a sessão.');
  const u=await r.json();
  if(!uuid.test(u.id))throw falha(401,'Conta inválida.');
  const [p]=await banco('perfis?select=perfil,modulos&id=eq.'+u.id+'&limit=1');
  if(!p||!(p.perfil==='admin'||(['operador','visualizador'].includes(p.perfil)&&Array.isArray(p.modulos)&&p.modulos.includes('moviradar')))){
    throw falha(403,'MoviRadar não liberado para esta conta.');
  }
  return u.id;
}
async function lerPainel(usuario,valor){
  const n=typeof valor==='string'&&/^\d{1,16}$/.test(valor)?Number(valor):NaN;
  const anterior=Number.isSafeInteger(n)?n:null;
  const dados=await banco('rpc/moviradar_painel',{p_revisao:anterior});
  const {estado,coletando,revisao}=dados;
  const ultima=dados.ultima??estado?.ultima??null;
  const ts=agora(),intervalo=900;
  const resumo={usuario,revisao,ultima,intervalo,coletando,
    proxima:(Math.floor(ts/intervalo)+1)*intervalo,erro:!ultima||ts-ultima>2400};
  if(anterior!==null&&anterior===revisao)return {...resumo,semMudanca:true};
  if(!estado)throw falha(503,'Não foi possível consultar o acervo.');
  return {...painel(estado,ts),...resumo,meta:estado.meta||null,web:painelWeb(estado.web,ts),offline:false};
}
async function baixar(j,fim,global){
  // Somente origens do catálogo compilado. O cliente não define destinos.
  const url=new URL(j.url);
  if(url.protocol!=='https:'||url.username||url.password)throw Error();
  const r=await fetch(url,{method:'GET',redirect:'error',credentials:'omit',
    signal:AbortSignal.any([global,AbortSignal.timeout(10500)]),
    headers:{Accept:'application/json','User-Agent':'MoviRadar/4.1 (public status reader)'}});
  if(!r.ok||Number(r.headers.get('content-length'))>5000000){await r.body?.cancel();throw Error()}
  const partes=[];let n=0;
  for await(const bloco of r.body){n+=bloco.byteLength;if(n>5000000)throw Error();partes.push(bloco)}
  const bruto=JSON.parse(Buffer.concat(partes).toString('utf8'));
  return {...normalizar(cfg,j,bruto,fim),consulta:agora()};
}
async function coletar(req){
  const bilhete=req.headers['x-moviradar-coleta'];
  if(!uuid.test(bilhete||''))throw falha(403,'Agendador não autorizado.');
  const lote=await banco('rpc/moviradar_reservar',{p_bilhete:bilhete});
  if(!lote)throw falha(403,'Agendamento inválido ou expirado.');
  if(lote.ocupado)throw falha(409,'Já existe uma coleta em andamento.');
  const fim=Math.floor(agora()/600)*600, jobs=consultas(cfg,fim), novos={}, total=jobs.length;
  const prazo=AbortSignal.timeout(79000);
  // Evita que falhas numa origem impeçam a atualização das demais.
  const ioda=jobs.filter(x=>x.form!=='status'), boletins=jobs.filter(x=>x.form==='status');
  async function ler(fila){
    while(fila.length&&!prazo.aborted){
      const j=fila.shift();
      try{novos[j.id]=await baixar(j,fim,prazo)}catch{/* Mantém a última amostra válida. */}
    }
  }
  const [web,meta]=await Promise.all([
    coletarWeb(lote.estado.web,prazo),coletarMeta(prazo),
    ler(ioda),ler(ioda),ler(ioda),ler(boletins),ler(boletins),ler(boletins)
  ]);
  const {estado,dias,reserva}=lote,ts=agora();
  estado.web=web;
  estado.meta=meta;
  const falhas=aplicar(estado,novos,ts,dias);
  const diasAtuais={};
  for(let n=0;n<=3;n++){
    const k=dia(ts-86400*n);
    if(dias[k])diasAtuais[k]=dias[k];
  }
  const gravou=await banco('rpc/moviradar_gravar',{p_reserva:reserva,p_estado:estado,p_dias:diasAtuais});
  if(!gravou)throw falha(409,'Reserva expirada.');
  return {ultima:ts,total,validas:total-falhas.length,falhas:falhas.length};
}
module.exports=async function radar(req,res){
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Vary','Authorization');
  try{
    if(req.method==='POST')return res.status(200).json(await coletar(req));
    if(req.method!=='GET')return res.status(405).json({erro:'Método indisponível.'});
    const id=await autorizar(req);
    const q=req.query||{},acao=q.acao||'painel';
    if(acao==='painel')return res.status(200).json(await lerPainel(id,q.revisao));
    const {estado}=await banco('rpc/moviradar_ler',{});
    const ts=agora();
    if(acao==='historico'&&['30','60','90'].includes(q.dias))return res.status(200).json(historico(estado,Number(q.dias),ts));
    if(acao==='evolucao'&&typeof q.id==='string'&&q.id.length<=2048)return res.status(200).json(evolucao(estado,q.id));
    if(acao==='alertas'&&/^\d{1,12}$/.test(q.apos||'0'))return res.status(200).json(alertas(estado,Number(q.apos||'0')));
    return res.status(400).json({erro:'Parâmetros inválidos.'});
  }catch(e){
    const esperado=[400,401,403,409,503].includes(e.status);
    if(!esperado)console.error('MoviRadar: falha interna',e.name);
    return res.status(esperado?e.status:503).json({erro:esperado?e.message:'Serviço temporariamente indisponível.'});
  }
};
