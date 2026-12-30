'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {coletar}=require('../radar/meta');

function boletim() {
  return [
    ['whatsapp-business-api','WhatsApp Business Platform','Cloud API'],
    ['messenger','Messenger Platform','Platform Status'],
    ['ig-messenger','Messenger API for Instagram','Platform Status'],
    ['facebook-login','Facebook Login','Platform Status'],
    ['ads-manager','Ads Manager','Ads Creation']
  ].map(([id,name,servico])=>({id,name,services:[{name:servico,status:'No known issues',time:null}]}));
}

test('Um GET público da Meta retorna somente os quatro produtos e mantém o escopo oficial',async t=>{
  const urls=[];
  t.mock.method(global,'fetch',async (url,op)=>{
    urls.push([url,op.method,op.redirect,op.credentials]);
    return Response.json(boletim());
  });
  const antes=Math.floor(Date.now()/1000);
  const {consulta,dados}=await coletar(AbortSignal.timeout(5000));
  a.deepEqual(urls,[['https://metastatus.com/data/orgs.json','GET','error','omit']]);
  a.ok(Number.isInteger(consulta)&&consulta>=antes&&consulta<=Math.floor(Date.now()/1000));
  a.deepEqual(Object.keys(dados).sort(),['facebook','instagram','messenger','whatsapp']);
  a.equal(dados.instagram.nome,'Messenger API for Instagram');
  a.equal(dados.messenger.nome,'Messenger Platform');
  a.equal(dados.facebook.nome,'Facebook Login');
  a.deepEqual(dados.whatsapp,{nome:'WhatsApp Business Platform',
    itens:[{nome:'Cloud API',status:'No known issues',inicio:null,nivel:0}]});
});

test('O horário do serviço é preservado e um estado desconhecido não vira normal',async t=>{
  const dados=boletim();
  const estados=['Resolved','Recovering from disruptions','Low disruptions','Some disruptions',
    'Medium disruptions','High disruptions','Major disruptions','Unknown','Novo estado'];
  dados[0].services=estados.map((status,i)=>({name:'Componente '+i,status,time:'2026-12-14T05:00:00.983Z'}));
  t.mock.method(global,'fetch',async()=>Response.json(dados));
  const {itens}=(await coletar()).dados.whatsapp;
  a.deepEqual(itens.map(s=>s.status),estados);
  a.deepEqual(itens.map(s=>s.nivel),[0,1,1,1,1,2,2,-1,-1]);
  a.equal(itens[0].inicio,Date.UTC(2026,11,14,5)/1000);
});

test('Produto ausente, duplicado ou serviço inválido não gera leitura',async t=>{
  let lista;
  t.mock.method(global,'fetch',async()=>Response.json(lista));
  for (const entradas of [null,{},[],boletim().slice(1),[...boletim(),boletim()[0]]]) {
    lista=entradas;
    a.equal(await coletar(),null);
  }
  for (const services of [null,[],[{}],[{name:'SMS',status:''}],[{name:'API',status:'Resolved',time:'inválido'}]]) {
    lista=boletim();
    lista[1].services=services;
    a.equal(await coletar(),null);
  }
});

test('Erros HTTP, respostas inválidas ou grandes e cancelamentos deixam a leitura indisponível',async t=>{
  const respostas=[new Response(null,{status:503}),new Response('<html>'),
    Response.json(boletim(),{headers:{'content-length':'2000000'}}),new Response(' '.repeat(500001))];
  let cancelado=false;
  t.mock.method(global,'fetch',async (_,op)=>{
    cancelado=op.signal.aborted;
    op.signal.throwIfAborted();
    return respostas.shift();
  });
  while (respostas.length) a.equal(await coletar(),null);
  a.equal(await coletar(AbortSignal.abort()),null);
  a.equal(cancelado,true);
});
