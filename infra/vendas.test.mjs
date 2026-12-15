import test from 'node:test';
import assert from 'node:assert/strict';
import {vendas} from '../api/_vendas.js';

const admin={adminMoviOne:true,verClientes:true,id:'admin'};
const id='56b994dd-94cf-4ecd-ac31-bb10906ad322';
const par={filial_id:1,id_tipo_cliente:3};
function simular(modo='sucesso'){
 const state={v:{conversa_id:21,id},notes:[],posts:0};
 const auth=async(acao,user,params={})=>{
  let result;
  const res={setHeader(){},status(){return this},json(j){result=j}};
  const sb=async(e,path,o)=>{
   if(path==='atend_mensagens')state.notes.push(o.body);
   if(path.startsWith('ixc_cidades?'))return [{ixc_id:'1161',nome:'Mossoró'}];
   if(path.startsWith('atend_vendas_config?'))state.config=o.body;
   if(path.startsWith('clientes?on_conflict='))state.cliente=o.body;
   if(path.startsWith('atend_vendas?'))return [state.v];
   if(path.startsWith('atend_conversas?'))return [{id:21}];
  };
  const sbUm=async(e,path,o)=>{
   if(path.startsWith('atend_conversas?'))return {id:21};
   if(path.startsWith('atend_vendas_config?'))return state.config;
   if(path.startsWith('ixc_ufs?'))return {ixc_id:'25'};
   if(path.startsWith('clientes?'))return null;
   if(path.startsWith('atend_vendas')){
    if(o){
     if(path.includes('recebido_em=is.null')&&state.v.recebido_em)return null;
     if(modo==='simultaneo'&&o.body.situacao==='consultando IXC')throw Error('23505');
     Object.assign(state.v,o.body);
    }
    return {...state.v};
   }
   throw Error(path);
  };
  const ixc=async(e,t,q)=>{
   if(q.qtype==='cliente.tipo_pessoa')return {registros:[{...par,tipo_pessoa:'F',razao:'Privado'}]};
   if(state.payload||modo==='existente')return {total:'1',registros:[{id:99,...(state.payload||{cnpj_cpf:'529.982.247-25'})}]};
   return {total:'0',registros:[]};
  };
  const fetchComPrazo=async(url,o)=>{
   state.posts++;
   if(modo==='timeout')throw Error('timeout');
   state.payload=JSON.parse(o.body);
   return {ok:true,json:async()=>({id:99,type:'success'})};
  };
  await vendas({res,e:{},sb,sbUm,user,ixc,fetchComPrazo,motivoSemAcesso:u=>u.negado,lerPromocoesNoAr:async()=>[],body:{acao:'vendas.'+acao,conversa_id:21,id,...params}});
  return result;
 };
 async function pedido(){
  const {token}=await auth('link',admin);
  const {min,versao}=await auth('catalogo',null,{token});
  const pedido={nome:'Cliente Fictício',cpf:'52998224725',rg:'123456',telefoneAlternativo:'84999999998',telefone:'84999999999',email:'teste@example.org',cep:'59600000',nascimento:'1990-01-01',rua:'Rua',numero:'10',bairro:'Centro',cidade:'Mossoro',uf:'RN',plano:'500',vencimento:'10',data:min,hora:'10:00'};
  return auth('enviar',null,{token,versao,pedido});
 }
 return {state,auth,pedido};
}
test('convite, nota interna, acesso e envio manual',async()=>{
 const {state,auth,pedido}=simular();
 assert.deepEqual((await auth('config',admin)).pares,[par]);
 assert.equal((await auth('configurar',admin,{...par,automatico:false})).ok,true);
 assert((await pedido()).recebido);
 assert.equal(state.notes[0].direcao,'sys');
 assert.equal(state.posts,0);
 assert.equal((await auth('fila',{...admin,negado:true})).itens.length,0);
 assert.equal((await auth('integrar',{verClientes:true})).ok,false);
 assert.equal((await auth('integrar',admin)).venda.situacao,'cadastrado no IXC');
 assert.equal(state.cliente.ie,'123456');
 assert.equal(state.cliente.tel2,'84999999998');
 assert.equal(state.payload.cidade,'1161');
 assert.equal(state.payload.uf,'25');
 await auth('integrar',admin);
 assert.equal(state.posts,1);
});
for(const modo of ['sucesso','existente','simultaneo','timeout']){
 test('envio automático · '+modo,async()=>{
  const {state,auth,pedido}=simular(modo);
  await auth('configurar',admin,{...par,automatico:true});
  assert((await pedido()).recebido);
  assert.equal(state.v.situacao,{sucesso:'cadastrado no IXC',existente:'CPF já cadastrado, revisar',simultaneo:'revisar CPF',timeout:'verificar inclusão no IXC'}[modo]);
  await auth('integrar',admin);
  assert.equal(state.posts,['sucesso','timeout'].includes(modo)?1:0);
 });
}
