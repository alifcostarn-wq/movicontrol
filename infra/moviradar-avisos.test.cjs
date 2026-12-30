'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {informar}=require('../radar/rapido');
const T=Date.UTC(2030,0,1,15)/1000;
const pix=/\bpix\b/i;
function boletim(situacao,componentes=[['API','operational']],avisos=[]) {
  return {consulta:T,data:T,situacao,componentes,avisos,agenda:[],listaAvisos:true};
}
function aviso(id,componente,extra={}) {
  return {id,nome:'Instabilidade em '+componente,inicio:T-600,fim:null,status:'investigating',
    alcance:'desconhecido',componentes:[componente],...extra};
}

test('A gravidade oficial gera um resumo mesmo quando o provedor não detalha a causa',()=>{
  for (const [status,nivel] of [['none',0],['minor',1],['major',2],['critical',2],['maintenance',1]]) {
    const info=informar(boletim(status),status);
    a.equal(info.nivel,nivel,status);
    a.equal(typeof info.resumo,'string');
    a.equal(!!info.resumo.trim(),nivel>0,status);
    a.deepEqual(info.partes,[]);
    a.deepEqual(info.avisos,[]);
  }
});

test('Uma leitura antiga não transforma um incidente histórico em alerta atual',()=>{
  const antigo=boletim('critical',[['SMS','major_outage']],[aviso('1','SMS')]);
  const info=informar(antigo,'old');
  a.equal(info.nivel,-1);
  a.doesNotMatch(info.resumo,/sms/i);
  a.deepEqual(info.avisos,[]);
  a.deepEqual(info.partes,[]);
  a.equal(informar(undefined,'major').nivel,-1);
});

test('Prioriza avisos ativos do Brasil e descarta encerrados mesmo sem horário de resolução',()=>{
  const registro=boletim('none',[['SMS','operational'],['Pix','operational']],[
    aviso('fora','SMS',{alcance:'internacional'}),
    aviso('resolvido','Pix',{status:'resolved',alcance:'br'}),
    aviso('fim','Pix',{fim:T-120,alcance:'br'}),
    aviso('br','Pix',{status:'monitoring',alcance:'br'}),
    aviso('analise','Pix',{status:'postmortem',alcance:'br'})
  ]);
  const copia=structuredClone(registro);
  const info=informar(registro,'notice');
  a.equal(info.nivel,1);
  a.deepEqual(info.avisos.map(x=>x.id),['br','fora']);
  a.match(info.resumo,pix);
  a.deepEqual(registro,copia);
});

test('A descrição aponta o componente afetado e omite os operacionais',()=>{
  const info=informar(boletim('minor',[['Pix','operational'],['SMS','degraded_performance']]),'minor');
  a.equal(info.nivel,1);
  a.equal(info.partes.length,1);
  a.match(info.resumo,/sms/i);
  a.doesNotMatch(info.resumo,pix);
});

test('O filtro de integração separa o incidente de Pix dos avisos de SMS',()=>{
  const registro=boletim('major',[['SMS','major_outage'],['Pagamentos · Pix','partial_outage']],[
    aviso('sms','SMS',{alcance:'br'}),aviso('pix','Pagamentos · Pix')
  ]);
  const info=informar(registro,'major',pix);
  a.equal(info.nivel,1);
  a.equal(info.partes.length,1);
  a.deepEqual(info.avisos.map(x=>x.id),['pix']);
  a.match(info.resumo,pix);
  a.doesNotMatch(info.resumo,/sms/i);
});

test('Uma falha somente em SMS não dispara alerta para o Pix operacional',()=>{
  const registro=boletim('critical',[['SMS','major_outage'],['Pix','operational']],[aviso('1','SMS')]);
  const info=informar(registro,'critical',pix);
  a.equal(info.nivel,0);
  a.deepEqual(info.partes,[]);
  a.deepEqual(info.avisos,[]);
  a.doesNotMatch(info.resumo,/sms/i);
});

test('Ausência de cobertura do Pix não equivale a uma leitura normal',()=>{
  const registro=boletim('none',[['SMS','operational']]);
  a.equal(informar(registro,'none',pix).nivel,-1);
  registro.avisos.push(aviso('1','Pix',{componentes:[]}));
  const info=informar(registro,'none',pix);
  a.equal(info.nivel,1);
  a.match(info.resumo,pix);
});

test('Avisos já concluídos não deixam alerta residual',()=>{
  const avisos=['completed','resolved','postmortem'].map(status=>aviso(status,'SMS',{status}));
  const info=informar(boletim('none',[['SMS','operational']],avisos),'notice');
  a.equal(info.nivel,0);
  a.deepEqual(info.avisos,[]);
  a.equal(info.resumo,'');
});

test('Em boletim normal com componentes em falha, destaca o mais afetado',()=>{
  const registro=boletim('none',[['SMS','degraded_performance'],['Pix','major_outage']]);
  const info=informar(registro,'none');
  a.equal(info.nivel,2);
  a.equal(info.partes.length,2);
  a.match(info.resumo,pix);
});
