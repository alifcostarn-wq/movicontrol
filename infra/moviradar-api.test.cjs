'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const handler=require('../api/moviradar.js');
const uid='00000000-0000-4000-8000-000000000001';
const token='Bearer usuario-simulado';
async function executar({method='GET',headers={},query={}}={}){
 let code;
 const res={setHeader(){},status(n){code=n;return res},json(body){return {code,body}}};
 return handler({method,headers,query},res);
}
test('Controle de acesso, coleta isolada e histórico do MoviRadar em servidor',async t=>{
 process.env.SUPABASE_URL='https://backend.invalid';
 process.env.SUPABASE_SERVICE_ROLE_KEY='simulada';
 let estado={},dias={},perfil={perfil:'operador',modulos:['ponto']};
 const fila=new Set([uid]);
 let leituras=0,externas=0,sites=0;
 t.mock.method(global,'fetch',async(input,opt)=>{
   const u=new URL(input);
   if(u.hostname==='backend.invalid'){
    if(u.pathname==='/auth/v1/user')return opt.headers.authorization===token?Response.json({id:uid}):Response.json({},{status:401});
    if(u.pathname==='/rest/v1/perfis')return Response.json([perfil]);
    const args=JSON.parse(opt.body);
    switch(u.pathname.split('/').pop()){
      case 'moviradar_reservar':return Response.json(fila.delete(args.p_bilhete)?{estado,dias,reserva:uid}:null);
      case 'moviradar_gravar':estado=args.p_estado;dias=args.p_dias;return Response.json(args.p_reserva===uid);
      case 'moviradar_painel':leituras++;return Response.json({estado,revisao:1,ultima:estado.ultima,coletando:false});
      case 'moviradar_ler':leituras++;return Response.json({estado,revisao:1,coletando:false});
    }
   }
   if(opt.redirect==='manual'){sites++;return new Response('',{status:200})}
   if(u.hostname==='metastatus.com')return Response.json(['whatsapp-business-api','messenger','ig-messenger','facebook-login'].map(id=>({id,name:id,services:[{name:'Login',status:'No known issues',time:null}]})));
   externas++;
   if(u.hostname==='status.asaas.com')return Response.json({page:{updated_at:new Date().toISOString()},status:{indicator:'none'},components:[{name:'Serviço',status:'operational'}],incidents:[]});
   return Response.json({},{status:503});
 });
 const ler=(acao,extra={})=>executar({headers:{authorization:token},query:{acao,...extra}});
 assert.equal((await executar()).code,401);
 assert.equal((await ler('painel')).code,403);
 perfil={perfil:'operador',modulos:null};
 assert.equal((await ler('historico',{dias:'90'})).code,403);
 perfil={perfil:'tecnico',modulos:['moviradar']};
 assert.equal((await ler('painel')).code,403);
 assert.equal(leituras,0);
 assert.equal((await executar({method:'POST',headers:{authorization:token}})).code,403);
 const coletar=()=>executar({method:'POST',headers:{'x-moviradar-coleta':uid}});
 assert.equal(externas,0);assert.equal(sites,0);
 const {code,body}=await coletar();
 assert.equal(code,200);assert.equal(body.validas,1);assert.equal(body.total,39);
 assert.equal((await coletar()).code,403);
 assert.equal(externas,39);assert.equal(sites,23);
 perfil={perfil:'visualizador',modulos:['moviradar']};
 const p=await ler('painel');
 assert.equal(p.code,200);assert.equal(p.body.usuario,uid);
 assert.equal(Object.keys(p.body.web).length,23);
 assert.equal(p.body.web.facebook.amostras.at(-1).http,200);
 assert.equal(p.body.web.tiktok.amostras.at(-1).estado,'ok');
 assert.equal(p.body.meta.dados.facebook.itens[0].nivel,0);
 assert.equal(p.body.falhas.length,38);assert.equal(p.body.base.asaas.situacao,'none');
 assert.equal((await ler('historico',{dias:'90'})).body.coletas,1);
 assert.equal((await ler('historico',{dias:'100'})).code,400);
 assert.equal((await ler('alertas')).body.alertas.length,0);
 perfil={perfil:'admin'};
 assert.equal((await ler('painel')).code,200);
 assert.equal(externas,39);assert.equal(sites,23);
});

test('Uma revisão igual evita transferir o estado e ainda exige sessão e módulo ativos',async t=>{
 process.env.SUPABASE_URL='https://backend.invalid';
 process.env.SUPABASE_SERVICE_ROLE_KEY='simulada';
 const ts=1800000000;
 t.mock.method(Date,'now',()=>ts*1000);
 let estado={ultima:ts-45},revisao=7,acesso=true,status=200,legado=0;
 const consultas=[];
 t.mock.method(global,'fetch',async(input,opt)=>{
   const u=new URL(input);
   if(u.pathname==='/auth/v1/user')return opt.headers.authorization===token?Response.json({id:uid}):Response.json({},{status:401});
   if(u.pathname==='/rest/v1/perfis')return Response.json([{perfil:'operador',modulos:acesso?['moviradar']:[]}]);
   if(u.pathname==='/rest/v1/rpc/moviradar_painel'){
     const args=JSON.parse(opt.body);
     consultas.push(args);
     if(status!==200)return Response.json({},{status});
     return Response.json({revisao,coletando:true,ultima:estado?.ultima??null,
       estado:args.p_revisao===revisao?null:estado});
   }
   if(u.pathname==='/rest/v1/rpc/moviradar_ler'){
     legado++;
     return Response.json({estado,revisao,coletando:false});
   }
   throw Error('Consulta inesperada');
 });
 const ler=(rev,authorization=token)=>executar({headers:{authorization},query:{acao:'painel',revisao:rev}});
 assert.equal((await ler('7','Bearer sessao-expirada')).code,401);
 acesso=false;
 assert.equal((await ler('7')).code,403);
 assert.equal(consultas.length,0);
 acesso=true;
 const curta=await ler('7');
 assert.deepEqual(consultas,[{p_revisao:7}]);
 assert.deepEqual(curta,{code:200,body:{usuario:uid,revisao:7,semMudanca:true,ultima:ts-45,
   intervalo:900,proxima:ts+900,erro:false,coletando:true}});
 assert.ok(JSON.stringify(curta.body).length<250);
 revisao=8;
 const nova=await ler('7');
 assert.equal(nova.code,200);
 assert.equal(nova.body.revisao,8);
 assert.ok(nova.body.base&&nova.body.trilhas&&nova.body.web);
 assert.equal(nova.body.semMudanca,undefined);
 for(const valor of [undefined,'','-1','8.0','8e0','8abc',' 8',['8'],'9007199254740992']){
   const r=await ler(valor);
   assert.deepEqual(consultas.at(-1),{p_revisao:null});
   assert.ok(r.body.base);
 }
 estado.ultima=ts-2401;
 assert.equal((await ler('8')).body.erro,true);
 status=503;
 assert.equal((await ler('8')).code,503);
 status=403;
 assert.equal((await ler('8')).code,503);
 assert.equal(legado,0);
 status=404;
 const compat=await ler('8');
 assert.equal(compat.body.semMudanca,true);
 assert.equal(compat.body.ultima,estado.ultima);
 assert.equal(compat.body.coletando,false);
 assert.ok((await ler('7')).body.base);
 assert.equal(legado,2);
 status=200;
 estado=null;
 assert.equal((await ler('7')).code,503);
});
