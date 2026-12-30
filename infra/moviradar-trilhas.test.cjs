'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {aplicar,painel}=require('../radar/estado');
const {boletins}=require('../radar/fontes.json');
const T=Date.UTC(2030,0,1,15)/1000, PASSO=900, DIA=86400;
const boletim=(ts,situacao='none',extra={})=>({
  consulta:ts,data:ts,situacao,avisos:[],agenda:[],componentes:[['API','operational']],listaAvisos:true,...extra
});
const janela=(...fim)=>[...Array(96-fim.length).fill(null),...fim];

test('Cada boletim tem 96 intervalos, sem criar leituras antes da primeira coleta',()=>{
  const e={};
  const {trilhas}=painel(e,T);
  a.deepEqual(Object.keys(trilhas).sort(),boletins.map(([id])=>id).sort());
  for (const t of Object.values(trilhas)) a.deepEqual(t,janela());
  aplicar(e,{iugu:boletim(T,'major',{data:T-DIA})},T);
  aplicar(e,{asaas:boletim(T+PASSO)},T+PASSO);
  const p=painel(JSON.parse(JSON.stringify(e)),T+5*PASSO);
  a.equal(p.ultima,T+PASSO);
  a.deepEqual(p.trilhas.iugu,janela('major',null));
  a.deepEqual(p.trilhas.asaas,janela('none'));
  a.equal(p.base.iugu.situacao,'major');
  a.ok(p.falhas.includes('iugu'));
});

test('Alinha no quarto de hora, atualiza o mesmo intervalo e mantém as lacunas',()=>{
  const e={};
  const enviar=(t,s)=>aplicar(e,{iugu:boletim(t,s)},t);
  enviar(T-1,'none');
  enviar(T,'minor');
  enviar(T+10,'major');
  enviar(T+10,'none');
  enviar(T+3*PASSO,'critical');
  a.deepEqual(painel(e).trilhas.iugu,janela('none','major',null,null,'critical'));
  enviar(T+95*PASSO,'maintenance');
  const t=painel(e).trilhas.iugu;
  a.equal(t.length,96);
  a.equal(t[0],'major');
  a.deepEqual(t.filter(Boolean),['major','critical','maintenance']);
  enviar(T+95*PASSO+DIA,'none');
  a.deepEqual(e.trilhas.iugu,janela('none'));
});

test('Aviso ativo com indicador normal gera notice e preserva a gravidade oficial quando indicada',()=>{
  const e={};
  const aviso={id:'a1',nome:'Problema no Pix',status:'investigating',inicio:T,fim:null};
  const enviar=(n,s,extra)=>{const t=T+n*PASSO;aplicar(e,{iugu:boletim(t,s,{avisos:[{...aviso,...extra}]})},t)};
  enviar(0,'none');
  enviar(1,'minor',{status:'identified'});
  enviar(2,'none',{status:'monitoring'});
  enviar(3,'none',{status:'resolved'});
  enviar(4,'none',{fim:T+4*PASSO});
  a.deepEqual(painel(e).trilhas.iugu,janela('notice','minor','notice','none','none'));
});

test('Boletins vencidos, sem data ou regressivos não geram pontos',()=>{
  const e={};
  aplicar(e,{iugu:boletim(T,'major',{data:T-2*DIA}),asaas:boletim(T,'none',{data:null})},T);
  aplicar(e,{iugu:boletim(T+PASSO,'major',{data:T-2*DIA})},T+PASSO);
  aplicar(e,{iugu:boletim(T+2*PASSO)},T+2*PASSO);
  aplicar(e,{iugu:boletim(T+3*PASSO,'critical',{data:T})},T+3*PASSO);
  const p=painel(e);
  a.deepEqual(p.trilhas.asaas,janela());
  a.deepEqual(p.trilhas.iugu,janela('major',null,'none',null));
  a.ok(p.falhas.includes('iugu'));
});

test('Estado anterior à atualização aproveita apenas o boletim válido da última rodada',()=>{
  const e={};
  aplicar(e,{asaas:boletim(T)},T);
  aplicar(e,{iugu:boletim(T+PASSO,'minor')},T+PASSO);
  delete e.trilhas;
  const p=painel(e);
  a.deepEqual(p.trilhas.iugu,janela('minor'));
  a.deepEqual(p.trilhas.asaas,janela());
  a.equal(e.trilhas,undefined);
  aplicar(e,{iugu:boletim(T+3*PASSO)},T+3*PASSO);
  a.deepEqual(e.trilhas.iugu,janela('minor',null,'none'));
  a.deepEqual(e.trilhas.asaas,janela());
  e.perfis.iugu='origem anterior';
  a.deepEqual(painel(e).trilhas.iugu,janela());
});
