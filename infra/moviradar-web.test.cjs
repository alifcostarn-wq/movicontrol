'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {coletarWeb,painelWeb}=require('../radar/web');
const T=Date.UTC(2026,10,1,15)/1000;
const prazo=()=>new AbortController().signal;

test('Sonda pública limita destinos e concorrência, descarta o corpo e separa falhas',async t=>{
  t.mock.method(Date,'now',()=>T*1000);
  const codigos={
    facebook:[200,'ok'],meta:[302,'redirecionado'],whatsapp:[403,'restrito'],
    instagram:[429,'restrito'],tiktok:[503,'erro'],messenger:[401,'restrito'],
    threads:[404,'inconclusivo'],x:[500,'erro'],telegram:[204,'ok']
  };
  const tabela=painelWeb(),chamadas=[];
  const porHost=Object.fromEntries(Object.entries(tabela).map(([id,x])=>[x.host,id]));
  let ativos=0,pico=0,descartes=0;
  t.mock.method(global,'fetch',async(url,opt)=>{
    chamadas.push({url,opt});
    const id=porHost[new URL(url).host];
    pico=Math.max(pico,++ativos);
    await new Promise(r=>setImmediate(r));
    ativos--;
    if(id==='linkedin')throw new DOMException('Sem resposta','TimeoutError');
    if(id==='snapchat')throw Error('Falha de rede');
    return {status:codigos[id]?.[0]??200,body:{async cancel(){descartes++}}};
  });
  const antiga={host:'invalido.invalid',amostras:[{t:T-900,http:500,ms:3,estado:'erro'}]};
  const resultado=await coletarWeb({facebook:antiga,outro:antiga},prazo());
  a.equal(chamadas.length,23);
  a.equal(pico,3);a.equal(descartes,21);
  a.deepEqual(chamadas.map(c=>c.url).sort(),Object.keys(porHost).map(h=>'https://'+h+'/').sort());
  for(const {opt} of chamadas){
    a.equal(opt.redirect,'manual');a.equal(opt.credentials,'omit');
    a.equal(opt.cache,'no-store');a.ok(opt.signal instanceof AbortSignal);
    a.deepEqual(Object.keys(opt.headers).sort(),['Accept','User-Agent']);
  }
  a.equal(resultado.facebook.host,'www.facebook.com');
  a.equal(resultado.facebook.amostras.length,1);
  a.equal(resultado.outro,undefined);
  for(const [id,[http,estado]] of Object.entries(codigos)){
    const item=resultado[id].amostras[0];
    a.equal(item.t,T);a.equal(item.http,http);a.equal(item.estado,estado);
    a.ok(Number.isInteger(item.ms)&&item.ms>=0);
    a.deepEqual(Object.keys(item).sort(),['estado','http','ms','t']);
  }
  a.deepEqual(resultado.linkedin.amostras,[{t:T,ms:null,http:null,estado:'timeout'}]);
  a.deepEqual(resultado.snapchat.amostras,[{t:T,ms:null,http:null,estado:'inconclusivo'}]);
});

test('Histórico web preserva lacunas e descarta duplicatas ou leituras com 24h',async t=>{
  let instante=T;
  t.mock.method(Date,'now',()=>instante*1000);
  t.mock.method(global,'fetch',async()=>({status:503}));
  const horas=painelWeb();
  horas.c6.amostras=Array.from({length:96},(_,i)=>({t:T-86400+i*900,ms:15,http:200,estado:'ok'}));
  const primeira=await coletarWeb(horas,prazo());
  a.equal(primeira.c6.amostras.length,96);
  a.equal(primeira.c6.amostras[0].t,T-86400+900);
  instante+=15;
  const repetida=await coletarWeb(primeira,prazo());
  a.equal(repetida.c6.amostras.length,96);
  a.equal(repetida.c6.amostras.at(-2).t,T-900);
  a.equal(repetida.c6.amostras.at(-1).t,instante);
  instante+=2700;
  const final=await coletarWeb(repetida,prazo());
  a.deepEqual(final.tiktok.amostras.map(x=>x.t),[T+15,instante]);
  a.equal(painelWeb(final,instante+86400).tiktok.amostras.length,0);
});

test('O vencimento do prazo central não gera falha artificial nos sites',async t=>{
  const controle=new AbortController();
  let total=0;
  t.mock.method(global,'fetch',async()=>{
    total++;
    controle.abort();
    throw new DOMException('Prazo da rodada','TimeoutError');
  });
  const web=await coletarWeb({},controle.signal);
  a.equal(total,1);
  a.ok(Object.values(web).every(item=>!item.amostras.length));
});
