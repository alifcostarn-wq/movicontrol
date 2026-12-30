'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const {aplicar,painel,historico,evolucao,alertas,dia} = require('../radar/estado');
const cfg = require('../radar/fontes.json');
const {consultas} = require('../radar/coleta');
const T = Date.UTC(2030,0,1,15)/1000, DIA=86400;
const jobs = consultas(cfg,T);
const ping = jobs.find(j=>j.nome==='ping-slash24-latency' && j.tipo==='country').id;
const rede = jobs.find(j=>j.id==='eventos-region').id;
const alarme = {id:'a1',nome:'Instabilidade de API',alcance:'br',inicio:T+30,fim:null,status:'investigating',componentes:['API']};
function boletim(ts,avisos=[],outros={}) {
  return {consulta:ts,data:ts,situacao:avisos.length?'minor':'none',avisos,agenda:[],componentes:[['API','operational']],listaAvisos:true,...outros};
}
function amostras(fim,valores) {
  return {consulta:fim,fim,series:[{code:'BR',de:fim-valores.length*600,step:600,values:valores.map(v=>v==null?null:[v,v+10])}]};
}
const serializar = obj => JSON.parse(JSON.stringify(obj));

test('Sem reserva, as consultas ausentes têm formato válido e não produzem histórico',()=>{
  const e={}, p=painel(e,T);
  a.equal(p.recorte.length,jobs.length);
  a.deepEqual(Object.keys(p.base).sort(),jobs.map(j=>j.id).sort());
  a.deepEqual(p.base[ping].series,[]);
  a.deepEqual(p.base[rede].eventos,[]);
  a.deepEqual(p.base.iugu.avisos,[]);
  a.equal(p.ultima,null);
  a.equal(aplicar(e,{},T,{}).length,jobs.length);
  a.deepEqual(alertas(e,0),{alertas:[],proximo:0});
  a.deepEqual(historico(e,90,T).diarios,[]);
  a.deepEqual(evolucao(e,'__proto__'),{mudancas:[]});
});

test('Falha em um lote preserva só sua série anterior, sem bloquear as outras sete',()=>{
  const e={}, dias={};
  const grupos=jobs.filter(j=>j.form==='serie' && !j.produto);
  const falha=grupos.find(j=>j.id==='region-ping-slash24-loss-491').id;
  const gerar=t=>Object.fromEntries(grupos.map(j=>[j.id,{consulta:t,fim:t,series:j.codigos.map(code=>({
    code,step:600,de:t-600,values:j.nome.endsWith('loss')?[0]:[[90,105]]
  }))}]));
  aplicar(e,gerar(T),T,dias);
  const novos=gerar(T+600);delete novos[falha];
  aplicar(e,novos,T+600,dias);
  const p=painel(serializar(e),T+600);
  for (const j of grupos) a.equal(p.base[j.id].fim,j.id===falha?T:T+600);
  a.deepEqual(p.falhas.filter(x=>x.includes('ping-')),[falha]);
  a.equal(historico(e,30,T+600).diarios[0].semResposta,0);
});

test('Repetição, correção e janelas regressivas não duplicam amostras nem ciclos',()=>{
  const e={}, d={};
  aplicar(e,{[ping]:amostras(T,[80,110])},T,d);
  aplicar(e,{[ping]:amostras(T+600,[120,130])},T+600,d);
  aplicar(e,{[ping]:amostras(T+600,[120,130])},T+600,d);
  const falhas=aplicar(e,{[ping]:amostras(T+1200,[120,null,null])},T+1200,d);
  a.ok(falhas.includes(ping));
  const h=historico(e,30,T+1200);
  a.equal(h.coletas,2);a.equal(h.tentativas,3);
  a.equal(h.diarios[0].amostras,3);a.equal(h.diarios[0].ping,110);
  a.equal(h.diarios[0].p90,120);
  a.equal(painel(e,T+1200).base[ping].fim,T+600);
  a.ok(!JSON.stringify(e).includes('BR:ping'));
});

test('O boletim normalizado mantém as etapas e não inventa um horário de recuperação',()=>{
  let e={};
  function ciclo(t,avisos) {
    aplicar(e,{iugu:boletim(T+t,avisos)},T+t,{});
    e=serializar(e);
  }
  ciclo(0,[]);ciclo(60,[alarme]);ciclo(120,[alarme]);
  ciclo(180,[{...alarme,status:'monitoring'}]);
  aplicar(e,{},T+240,{});
  ciclo(300,[]);ciclo(360,[]);
  const h=historico(e,30,T+360);
  a.equal(h.incidentes.length,1);
  const [i]=h.incidentes;
  a.equal(i.fim,null);a.equal(i.status,'boletim_normal');a.equal(i.alcance,'br');
  a.equal(h.diarios[0].novos,1);a.equal(h.diarios[0].encerrados,0);
  a.deepEqual(evolucao(e,i.id).mudancas.map(x=>x.observado),[T+300,T+180,T+60]);
  a.deepEqual(alertas(e,0).alertas.map(x=>x.tipo),['abertura','mudanca','normalizacao']);
  a.equal(alertas(e,2).proximo,3);a.deepEqual(alertas(e,3).alertas,[]);
});

test('Primeira coleta e boletim incompleto não disparam alertas retroativos',()=>{
  const e={};
  aplicar(e,{iugu:boletim(T+60,[alarme])},T+60,{});
  aplicar(e,{iugu:boletim(T+120,[],{listaAvisos:false})},T+120,{});
  aplicar(e,{iugu:boletim(T+180,[],{situacao:'major'})},T+180,{});
  a.deepEqual(painel(e,T+180).alertas,[]);
  a.equal(historico(e,30,T+180).incidentes[0].status,'investigating');
});

test('IODA na borda da janela fica sem fim até encontrar o término explícito',()=>{
  const e={};
  const ciclo=(t,fim)=>aplicar(e,{[rede]:{consulta:t,fim:t,eventos:fim?[['478',T+20,fim,'bgp']]:[]}},t,{});
  ciclo(T);ciclo(T+120,T+120);ciclo(T+240,T+240);
  a.equal(historico(e,30,T+240).incidentes[0].fim,null);
  ciclo(T+360,T+300);
  const h=historico(e,30,T+360);
  a.equal(h.diarios[0].encerrados,1);
  a.equal(h.incidentes[0].fim,T+300);
  a.deepEqual(h.alertas.map(x=>x.tipo),['normalizacao','abertura']);
});

test('Modelo semanal usa dados serializados, exige dois desvios e não supõe retorno na lacuna',()=>{
  const e={};let dias={};
  function enviar(t,valores) {
    aplicar(e,{[ping]:amostras(t,valores)},t,dias);
    dias=serializar(dias);
  }
  for (let n=4;n>=1;n--) enviar(T-n*7*DIA,[80,80,80,80,80,80]);
  enviar(T-2400,[80,140]);
  a.equal(painel(e,T-2400).desvios.length,0);
  enviar(T-1800,[140,140]);
  const [d]=painel(e,T-1800).desvios;
  a.equal(d.valor,140);a.equal(d.referencia,80);a.equal(d.codigo,'BR');
  enviar(T-1200,[140,null]);enviar(T-600,[80]);
  a.equal(alertas(e,0).alertas.length,1);
  enviar(T,[80,80]);
  a.equal(painel(e,T).desvios.length,0);
  a.deepEqual(alertas(e,0).alertas.map(x=>x.tipo),['desvio','retorno']);
});

test('Meia-noite em Brasília e retenção de 30, 60 e 90 dias depois de reabrir o JSON',()=>{
  const e={}, d={}, meiaNoite=T-12*3600;
  a.equal(dia(meiaNoite),'2030-01-01');a.equal(dia(meiaNoite-1),'2029-12-31');
  for (const n of [91,70,45]) {
    const t=T-n*DIA;
    aplicar(e,{[ping]:amostras(t,[n])},t,d);
  }
  aplicar(e,{[ping]:amostras(meiaNoite+605,[90,100,110])},meiaNoite+605,d);
  const salvo=serializar(e);
  a.deepEqual([30,60,90].map(n=>historico(salvo,n,T).coletas),[1,2,3]);
  a.equal(Object.keys(d).length,4);
  a.deepEqual(historico(salvo,30,T).diarios.map(x=>x.amostras),[2,1]);
});

test('Histórico volumoso limita os detalhes sem reduzir os contadores',()=>{
  const e={};
  const grande={...alarme,componentes:Array(100).fill('Monitor de teste · '.repeat(20))};
  const avisos=Array.from({length:60},(_,i)=>({...grande,id:'a'+i}));
  aplicar(e,{iugu:boletim(T+60,avisos)},T+60,{});
  const h=historico(e,30,T+60);
  a.equal(h.total,60);a.equal(h.parcial,true);a.equal(h.diarios[0].novos,60);
  a.ok(Buffer.byteLength(JSON.stringify(h))<2000100);
});
