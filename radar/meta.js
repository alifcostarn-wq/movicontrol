'use strict';

// O painel público da Meta cobre produtos empresariais e integrações.
// Não representa a disponibilidade dos aplicativos de uso pessoal.
const url='https://metastatus.com/data/orgs.json';
const produtos={
  whatsapp:'whatsapp-business-api',messenger:'messenger',
  instagram:'ig-messenger',facebook:'facebook-login'
};
const niveis=new Map([
  ['No known issues',0],['Resolved',0],
  ['Recovering from disruptions',1],['Some disruptions',1],
  ['Low disruptions',1],['Medium disruptions',1],
  ['High disruptions',2],['Major disruptions',2]
]);
const texto=v=>typeof v==='string' && v.trim().length>0 && v.length<=170;

function normalizar(lista) {
  if (!Array.isArray(lista)) return null;
  const dados={};
  for (const [chave,id] of Object.entries(produtos)) {
    const grupo=lista.filter(o=>o?.id===id);
    if (grupo.length!==1) return null;
    const {name,services}=grupo[0];
    if (!texto(name) || !Array.isArray(services) || !services.length) return null;
    const itens=[];
    for (const s of services) {
      if (!texto(s?.name) || !texto(s.status)) return null;
      const inicio=s.time==null ? null : Math.floor(Date.parse(s.time)/1000);
      if (inicio!==null && (!texto(s.time) || !Number.isFinite(inicio))) return null;
      const status=s.status.trim();
      itens.push({nome:s.name.trim(),status,inicio,nivel:niveis.get(status)??-1});
    }
    dados[chave]={nome:name.trim(),itens};
  }
  return dados;
}

async function coletar(signal) {
  try {
    const prazo=AbortSignal.timeout(10500);
    const r=await fetch(url,{
      method:'GET',redirect:'error',credentials:'omit',cache:'no-store',
      signal:signal?AbortSignal.any([signal,prazo]):prazo,
      headers:{Accept:'application/json','User-Agent':'MoviRadar/4.1 (public status reader)'}
    });
    const limite=500000;
    if (!r.ok || Number(r.headers.get('content-length'))>limite) {
      await r.body?.cancel();
      return null;
    }
    const partes=[];
    let tamanho=0;
    for await (const bloco of r.body) {
      tamanho+=bloco.byteLength;
      if (tamanho>limite) return null;
      partes.push(bloco);
    }
    const dados=normalizar(JSON.parse(Buffer.concat(partes).toString('utf8')));
    // A data da consulta não substitui o horário de um incidente.
    return dados ? {consulta:Math.floor(Date.now()/1000),dados} : null;
  } catch {
    return null;
  }
}

module.exports={coletar};
