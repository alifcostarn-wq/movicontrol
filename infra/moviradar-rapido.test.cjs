'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {comparar,intervaloConsulta}=require('../radar/rapido');

test('A gravidade vem antes do favorito e há desempate por Brasil',()=>{
 const itens=[
  {id:'normal',nivel:0,favorito:true},
  {id:'pico',nivel:1,observacao:true,favorito:true},
  {id:'oscilacao',nivel:1},
  {id:'aviso',nivel:1,status:'notice',local:'Brasil citado'},
  {id:'antigo',nivel:-1,favorito:true},
  {id:'maior',nivel:2,status:'major'},
  {id:'critico',nivel:2,status:'critical'},
  {id:'local',nivel:1,local:'Brasil citado'},
  {id:'manutencao',nivel:1,status:'maintenance'}
 ];
 const ordem=()=>itens.sort(comparar).map(x=>x.id);
 assert.deepEqual(ordem(),['critico','maior','local','oscilacao','aviso','pico','manutencao','normal','antigo']);
 Object.assign(itens.find(x=>x.id==='critico'),{nivel:0,status:'none'});
 Object.assign(itens.find(x=>x.id==='antigo'),{nivel:2,status:'critical'});
 assert.equal(ordem()[0],'antigo');
 assert.ok(ordem().indexOf('critico')>ordem().indexOf('oscilacao'));
});

test('Serviço normalizado desce mesmo favoritado e o novo problema sobe',()=>{
 const a={nivel:1,favorito:true},b={nivel:0};
 assert.ok(comparar(a,b)<0);
 a.nivel=0;b.nivel=1;
 assert.ok(comparar(a,b)>0);
});

test('Consulta após a próxima rodada, sem sondagens intermediárias no ciclo normal',()=>{
 const painel={ultima:9012,intervalo:900,proxima:9900};
 assert.equal(intervaloConsulta(painel,9015),905);
 assert.equal(intervaloConsulta(painel,9850),70);
 assert.equal(intervaloConsulta(painel,9899),21);
 assert.equal(intervaloConsulta(painel,14000),900);
});
test('Espera progressiva na coleta atrasada e recuperação no próximo ciclo',()=>{
 const painel={ultima:9012,intervalo:900,proxima:10800,coletando:true};
 assert.deepEqual([0,1,2,3,7].map(i=>intervaloConsulta(painel,9930,i)),[20,45,120,300,300]);
 painel.coletando=false;
 assert.equal(intervaloConsulta(painel,9950,1),45);
 painel.ultima=9948;
 assert.equal(intervaloConsulta(painel,9950,2),870);
});
