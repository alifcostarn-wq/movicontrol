// Mesma sessão do MoviOne. Cada leitura é autorizada de novo no servidor.
(() => {
 'use strict';
 const el=id=>document.getElementById(id);
 const formulario=el('login-radar'), aviso=el('aviso-radar'), repetir=el('repetir-radar');
 const area=el('sistema-radar'), entrada=el('entrada-radar'), sairBtn=el('sair-entrada');
 const monitor=window.MoviInatividade;
 let sb,dono='',ativo=false,encerrando=false,abertura=false;
 function mensagem(txt,erro=false){aviso.textContent=txt;aviso.classList.toggle('erro',erro)}
 function retirar(){
   area.hidden=true;entrada.hidden=false;
   document.body.className='em-entrada';
   el('dialog').close();
 }
 function reiniciar(){
   if(encerrando)return;
   encerrando=true;retirar();document.body.style.visibility='hidden';location.replace('/moviradar.html');
 }
 async function sair(){
   if(encerrando)return;
   encerrando=true;retirar();monitor?.parar();mensagem('Encerrando sessão…');
   try{await sb.auth.signOut({scope:'local'})}finally{location.replace('/moviradar.html')}
 }
 const cfg={sistema:'MoviRadar',limiteMs:7200000,avisoMs:600000,aoSair:async()=>{
   encerrando=true;retirar();await sb.auth.signOut({scope:'local'});
 }};
 function login(txt){
   formulario.hidden=false;repetir.hidden=true;sairBtn.hidden=true;
   mensagem(txt||'Use o e-mail e a senha da sua conta MoviOne.');
 }
 function semAcesso(){
   if(ativo)return reiniciar();
   retirar();formulario.hidden=true;sairBtn.hidden=false;repetir.hidden=false;
   mensagem('Acesso restrito. Peça a um administrador para liberar MoviRadar em Usuários › Módulos.',true);
 }
 async function consulta(path){
   const {data:{session}}=await sb.auth.getSession();
   if(!session||session.user.id!==dono){reiniciar();throw Error()}
   const [rota,args]=path.split('?'),q=new URLSearchParams(args||'');
   q.set('acao',rota.split('/').pop());
   const r=await fetch('/api/moviradar?'+q,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',
     headers:{Authorization:'Bearer '+session.access_token},signal:AbortSignal.timeout(23000)});
   if(r.status===403){semAcesso();throw Error('permissao')}
   if(r.status===401){
     if(ativo)reiniciar();
     else{formulario.hidden=true;repetir.hidden=false;sairBtn.hidden=false;mensagem('A sessão expirou. Saia desta conta e entre novamente.',true)}
     throw Error('permissao');
   }
   if(!r.ok)throw Error('servidor');
   const obj=await r.json();
   if(encerrando||obj.usuario&&obj.usuario!==dono)throw Error('sessao');
   return obj;
 }
 async function abrir(session,novo=false){
   if(abertura||encerrando||ativo)return;
   abertura=true;formulario.hidden=true;repetir.hidden=true;
   try{
     if(!session){login(monitor.mensagemDeSaida());return}
     if(!novo&&monitor.venceu(cfg.limiteMs))return monitor.sairAgora(cfg);
     dono=session.user.id;mensagem('Consultando o painel de serviços…');
     const inicial=await consulta('/api/painel');
     if(encerrando)return;
     if(!inicial.base||!inicial.usuario)throw Error('Formato inválido');
     if(!inicial.ultima||!Object.values(inicial.base).some(b=>b.consulta)){
       mensagem('Aguardando a primeira coleta das fontes externas. O painel tentará novamente em 30 segundos.');
       repetir.hidden=false;sairBtn.hidden=false;setTimeout(()=>{if(!ativo&&!encerrando)abrir(session)},30000);
       return;
     }
     if(!window.iniciarRadar){
       await new Promise((resolve,reject)=>{
         const script=document.createElement('script');
         script.src='/radar/tela.js?v=4.1';script.onload=resolve;script.onerror=reject;
         document.head.append(script);
       });
     }
     if(encerrando)return;
     entrada.hidden=true;area.hidden=false;document.body.classList.remove('em-entrada');
     window.iniciarRadar(inicial,consulta,dono);
     ativo=true;monitor.iniciar(cfg);
     document.addEventListener('visibilitychange',()=>{if(!document.hidden&&ativo)window.atualizarRadar?.()});
     window.addEventListener('pageshow',e=>{if(e.persisted)reiniciar()});
   }catch(e){
     if(!encerrando&&e.message!=='permissao'){
       retirar();repetir.hidden=false;sairBtn.hidden=false;
       mensagem('Não foi possível abrir o monitoramento. Tente novamente em instantes.',true);
     }
   }finally{abertura=false}
 }
 document.addEventListener('click',e=>{
   if(e.target.closest('[data-hub]'))try{sessionStorage.removeItem('movi_hub_visto')}catch{}
   if(e.target.closest('[data-sair]'))sair();
 });
 sairBtn.onclick=sair;repetir.onclick=()=>location.reload();
 formulario.onsubmit=async e=>{
   e.preventDefault();const btn=el('btn-entrar');if(btn.disabled)return;
   btn.disabled=true;mensagem('Validando a conta…');
   try{
     const {data,error}=await sb.auth.signInWithPassword({email:el('email-radar').value.trim(),password:el('senha-radar').value});
     el('senha-radar').value='';
     if(error||!data.session){mensagem(error?.status===429?'Aguarde um pouco e tente novamente.':'Confira o e-mail e a senha da conta MoviOne.',true);return}
     await abrir(data.session,true);
   }catch{mensagem('Não foi possível entrar. Tente novamente.',true)}
   finally{btn.disabled=false}
 };
 async function iniciar(){
   if(window.top!==window.self){document.body.replaceChildren();return}
   try{
     if(!monitor||!window.supabase)throw Error();
     sb=window.supabase.createClient('https://mgtetsmcswdtvsgewcen.supabase.co','sb_publishable_sJbQFk74Yhxw9Mnt6r3Piw_ahaydtFQ',{auth:{detectSessionInUrl:false}});
     sb.auth.onAuthStateChange((evento,sessao)=>{
       if(encerrando)return;
       if(dono&&(evento==='SIGNED_OUT'||sessao?.user?.id!==dono)){reiniciar();return}
       if(evento==='SIGNED_IN'&&!dono&&!el('btn-entrar').disabled&&sessao)setTimeout(()=>abrir(sessao),0);
     });
     const {data,error}=await sb.auth.getSession();
     if(error)throw error;
     await abrir(data.session);
   }catch{mensagem('Não foi possível iniciar o acesso do MoviOne. Recarregue a página.',true);repetir.hidden=false}
 }
 iniciar();
})();
