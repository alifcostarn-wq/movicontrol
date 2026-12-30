// Leitura de dados já publicados. Nenhum tempo de requisição é usado como indicador.
function consultas(cfg, fim) {
 const inicioSemana=fim-7*86400;
 const l=Object.keys(cfg.ufs),asn=cfg.redes.map(r=>r[0]).join(',');
 const jobs=[];
 function serie(tipo,codigos,nome,produto=''){
   const suffix=produto?'&sourceParams='+produto:'';
   const limite=produto?Math.floor(fim/1800)*1800:fim;
   jobs.push({id:tipo+'-'+nome+'-'+codigos[0]+produto,form:'serie',tipo,codigos,nome,produto,url:cfg.ioda+'signals/raw/'+tipo+'/'+codigos.join(',')+'?from='+(limite-86400)+'&until='+limite+'&datasource='+nome+'&maxPoints=144'+suffix});
 }
 for(const nome of ['ping-slash24-latency','ping-slash24-loss']){
  serie('country',['BR'],nome);
  serie('asn',cfg.redes.map(x=>x[0]),nome);
  for(let j=0;j<l.length;j+=14)serie('region',l.slice(j,j+14),nome);
 }
 for(const [p] of cfg.produtos)serie('country',['BR'],'gtr',p);
 for(const tipo of ['region','asn']){
  const key=tipo==='region'?'relatedTo=country/BR':'entityCode='+asn;
  jobs.push({id:'eventos-'+tipo,form:'eventos',tipo,url:cfg.ioda+'outages/events?entityType='+tipo+'&'+key+'&from='+inicioSemana+'&until='+fim+'&limit=500&format=ioda&overall=true'});
 }
 for(const [id,,host] of cfg.boletins)jobs.push({id,form:'status',url:'https://'+host+'/api/v2/summary.json'});
 return jobs;
}
// Evidência geográfica explícita no título ou nos componentes afetados.
// Não inferir país pela língua do texto, pela sede do provedor ou por siglas.
function classificarAlcance(nome,componentes=[]){
 const t=[nome,...componentes].join(' | ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 if(/\bbra[sz]il\b/.test(t)){
  // Se houver uma negação ou exceção, deixar a interpretação para revisão.
  if(/\b(exceto|salvo|menos|fora|excluindo|except|outside|excluding|exclude[ds]?|excluyendo|excepto|sin|sem|not|no impact|nao|unaffected|nenhum|livre de)\b/.test(t))return 'desconhecido';
  return 'br';
 }
 const outro=/\b(argentina|mexico|uruguai|uruguay|paraguai|paraguay|colombia|bolivia|peru|chile|equador|ecuador|venezuela|costa rica|puerto rico|porto rico|panama|canada|united states|estados unidos|franca|france|italia|italy|spain|espanha|espana|portugal|alemanha|germany|united kingdom|reino unido|bulgaria|australia|japan|japao|india|singapore|singapura|israel|oman|south africa|africa do sul|new zealand|thailand|philippines|indonesia|netherlands|taiwan|turkey|turkiye|china|egypt|poland|polonia|nigeria|pakistan|iraq|vietnam|hong kong|ireland|saudi arabia)\b/;
 return outro.test(t)?'internacional':'desconhecido';
}
function normalizar(cfg,job,raw,fim){
 const num=(x,lim=1e10)=>Number.isFinite(x)&&x>=0&&x<=lim?Math.round(x*100)/100:null;
 const data=s=>Number.isFinite(Date.parse(s))?Math.floor(Date.parse(s)/1000):null;
 const str=v=>typeof v==='string'?v.trim().slice(0,170):'';
 if(job.form==='status'){
  const situacao=str(raw?.status?.indicator);
  if(!raw?.page||raw.error||!Array.isArray(raw.components)||!['none','minor','major','critical','maintenance'].includes(situacao))throw Error('Boletim inválido');
  const grupos=new Map(raw.components.filter(c=>c?.id&&c.group).map(c=>[c.id,str(c.name)]));
  function componente(c){
   const nome=str(c?.name),grupo=grupos.get(c?.group_id);
   return grupo&&nome&&grupo!==nome?grupo+' · '+nome:nome;
  }
  function itens(lista,field){
   if(lista==null)return [];
   if(!Array.isArray(lista)||lista.some(x=>!str(x?.name)))throw Error('Lista de avisos inválida');
   return lista.slice(0,100).map(x=>{
    const nome=str(x.name);
    const componentes=Array.isArray(x.components)?[...new Set(x.components.map(componente).filter(Boolean))].slice(0,1200):[];
    return {
     id:str(x.id),nome,inicio:data(x[field]),fim:data(x.scheduled_until||x.resolved_at),
     status:str(x.status),alterado:data(x.updated_at),componentes,alcance:classificarAlcance(nome,componentes)
    };
   });
  }
  const partes=raw.components.filter(x=>str(x?.name)&&!x.group).slice(0,1200);
  if(!partes.length)throw Error('Boletim sem componentes');
  return {
   data:data(raw.page.updated_at),situacao,componentes:partes.map(x=>[componente(x),str(x.status)]),
   avisos:itens(raw.incidents,'created_at'),agenda:itens(raw.scheduled_maintenances,'scheduled_for'),
   listaAvisos:Array.isArray(raw.incidents)&&raw.incidents.length<=100
  };
 }
 if(raw?.error||!Array.isArray(raw.data))throw Error('Fonte indisponível');
 if(job.form==='eventos'){
  const permitidos=job.tipo==='region'?Object.keys(cfg.ufs):cfg.redes.map(x=>x[0]);
  if(raw.type!=='outages.events')throw Error('Eventos inválidos');
  const eventos=raw.data.filter(x=>x?.entity?.type===job.tipo&&permitidos.includes(String(x.entity.code))&&Number.isInteger(x.from)&&Number.isInteger(x.until)&&x.until>x.from&&x.until>fim-604800&&x.from<fim).map(x=>[String(x.entity.code),x.from,x.until,str(x.datasource)]);
  return {fim,eventos,limite:raw.data.length>=500};
 }
 const series=[];
 for(const s of raw.data.flat()){
  if(s?.datasource!==job.nome||s.entityType!==job.tipo||!job.codigos.includes(String(s.entityCode))||(job.produto&&s.subtype!==job.produto))continue;
  if(!Number.isInteger(s.from)||!Number.isInteger(s.step)||s.step<60||!Array.isArray(s.values)||s.values.length>1500)continue;
  const values=s.values.map(v=>{
   if(job.produto)return num(v,1e16);
   const obj=Array.isArray(v)?(v.find(x=>x?.team==='team-2')||v[0])?.agg_values:null;
   if(!obj)return null;
   if(job.nome==='ping-slash24-loss')return num(obj.loss_pct,100);
   const p50=num(obj.median_latency),p90=num(obj.p90_latency);
   return p50!=null?[p50,p90]:null;
  });
  if(values.some(x=>x!=null))series.push({code:String(s.entityCode),de:s.from,step:s.step,values});
 }
 if(!series.length)throw Error('Série sem amostras');
 return {fim:job.produto?Math.floor(fim/1800)*1800:fim,series};
}
// Uma atualização inválida não deve descartar a última leitura útil do grupo.
function validarAtualizacao(job,valor,anterior){
 if(job.form==='status'){
  if(anterior?.data && (!valor.data || valor.data<anterior.data))throw Error('Boletim anterior ao salvo');
  return valor;
 }
 if(valor.fim<anterior?.fim)throw Error('Janela anterior à salva');
 if(job.form==='serie'){
  const atual=new Map(valor.series.map(s=>[s.code,s]));
  if(atual.size!==job.codigos.length||valor.series.length!==atual.size)throw Error('Séries incompletas ou duplicadas');
  const ultima=(s,fim)=>{
   if(!s)return -Infinity;
   const i=s.values.findLastIndex((v,i)=>v!=null && s.de+i*s.step<fim);
   return i<0?-Infinity:s.de+s.step*i;
  };
  for(const code of job.codigos){
   const t=ultima(atual.get(code),valor.fim);
   const salvo=anterior?.series?.find(s=>s.code===code);
   if(t<valor.fim-6*3600 || t<ultima(salvo,anterior?.fim))throw Error('Amostra anterior à salva ou muito atrasada');
  }
 }
 return valor;
}
if(typeof module==='object'&&module.exports)module.exports={consultas,normalizar,classificarAlcance,validarAtualizacao};
