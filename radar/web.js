'use strict';
// Sonda HTTPS da página pública, sem sessão, cookies ou redirecionamentos.
// O tempo até os cabeçalhos inclui DNS, TLS e resposta do servidor.
const sites=Object.freeze({
  facebook:'www.facebook.com',meta:'www.meta.com',whatsapp:'www.whatsapp.com',
  instagram:'www.instagram.com',tiktok:'www.tiktok.com',messenger:'www.messenger.com',
  threads:'www.threads.com',x:'x.com',telegram:'telegram.org',
  linkedin:'www.linkedin.com',snapchat:'www.snapchat.com',netflix:'www.netflix.com',
  spotify:'www.spotify.com',nubank:'nubank.com.br',caixa:'www.caixa.gov.br',
  bradesco:'banco.bradesco',itau:'www.itau.com.br',c6:'www.c6bank.com.br',
  govbr:'www.gov.br',ifood:'www.ifood.com.br',amazon:'www.amazon.com.br',
  steam:'store.steampowered.com',playstation:'www.playstation.com'
});
const agora=()=>Math.floor(Date.now()/1000);
const intervalo=900;
function classificar(http){
  if(http>=200&&http<300)return 'ok';
  if(http>=300&&http<400)return 'redirecionado';
  if([401,403,429].includes(http))return 'restrito';
  if(http>=500&&http<600)return 'erro';
  return 'inconclusivo';
}
async function medir(id,prazo){
  const t=agora(),inicio=performance.now(),limite=AbortSignal.timeout(6000);
  try{
    // Alguns portais recusam HEAD. Cancelar o GET ao receber os cabeçalhos.
    const resposta=await fetch('https://'+sites[id]+'/',{
      method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',
      signal:AbortSignal.any([prazo,limite]),
      headers:{Accept:'text/html','User-Agent':'MoviRadar/4.1 (public availability monitor)'}
    });
    const ms=Math.round(performance.now()-inicio),http=resposta.status;
    await resposta.body?.cancel().catch(()=>{});
    return {t,ms,http,estado:classificar(http)};
  }catch(e){
    if(prazo.aborted)return null; // Limite da rodada não é falha do serviço.
    const timeout=limite.aborted||e.name==='TimeoutError'||e.cause?.code==='UND_ERR_CONNECT_TIMEOUT';
    return {t,ms:null,http:null,estado:timeout?'timeout':'inconclusivo'};
  }
}
function painelWeb(web,ts=agora()){
  const resultado={};
  for(const [id,host] of Object.entries(sites)){
    const anterior=web?.[id];
    const historico=anterior?.host===host&&Array.isArray(anterior.amostras)?anterior.amostras:[];
    const amostras=historico.filter(a=>a.t>ts-86400&&a.t<=ts).slice(-96);
    resultado[id]={host,amostras};
  }
  return resultado;
}
async function coletarWeb(anterior,prazo){
  const web=painelWeb(anterior),fila=Object.keys(sites);
  async function ler(){
    while(fila.length&&!prazo.aborted){
      const id=fila.shift(),item=await medir(id,prazo);
      if(!item)continue;
      const {amostras}=web[id],ultima=amostras.at(-1);
      // Uma eventual repetição do agendamento não confirma uma falha isolada.
      if(ultima&&Math.floor(ultima.t/intervalo)===Math.floor(item.t/intervalo))amostras.pop();
      amostras.push(item);
    }
  }
  await Promise.all([ler(),ler(),ler()]);
  return painelWeb(web);
}
module.exports={coletarWeb,painelWeb};
