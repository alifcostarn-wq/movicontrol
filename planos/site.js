'use strict';
const view=document.querySelector('#view'),msg=document.querySelector('#msg'),token=location.hash.slice(1);
let cat,dados={};
const icons={
 gift:'<path d="M3 12v9h18v-9M12 8v13M2 8h20v4H2zM12 8C1 8 5-5 12 8c7-13 11 0 0 0Z"/>',
 wifi:'<path d="M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-3.5 8 0M12 20h.01" stroke-width="2.2"/>',
 bolt:'<path d="M13 2 3 14h8l-1 8 11-13h-9z"/>',
 star:'<path d="m12 1 3.3 7 7.7 1-5.6 5.4 1.4 7.6-6.8-3.7L5.2 22l1.4-7.6L1 9l7.7-1Z"/>',
 arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
 check:'<circle cx="12" cy="12" r="10"/><path d="m7 12 3 3 7-7"/>',
 info:'<circle cx="12" cy="12" r="10"/><path d="M12 11v5M12 7.5h.01"/>'
};
function icon(k){return '<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[k]+'</svg>'}
const dateBR=s=>new Date(s).toLocaleDateString('pt-BR',{timeZone:'America/Fortaleza'});
const dialog=document.querySelector('dialog'),content=document.querySelector('#content');
function modal(title){
 document.querySelector('#dialog-title').textContent=title;
 content.replaceChildren();
 dialog.showModal();
}
document.querySelector('#close').onclick=()=>dialog.close();
dialog.onclick=e=>{const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()};
document.querySelector('#help').onclick=()=>{
 modal('Dúvidas frequentes');
 for(const [q,a] of [
 ['Como faço para contratar?','Abra o link individual enviado pela equipe MoviOn, escolha seu plano e preencha os dados. Você pode revisar tudo antes do envio. O link vale por sete dias e aceita um pedido.'],
 ['Quando posso agendar a instalação?','Escolha uma data a partir do terceiro dia corrido depois do cadastro. A equipe vai verificar a cobertura e confirmar o horário pelo WhatsApp.'],
 ['Posso escolher o vencimento?', 'Sim. Você pode escolher o dia 5, 10, 15, 20 ou 25 para a sua mensalidade.'],
 ['O que faço se o link expirar?', 'Peça um novo link à equipe na mesma conversa do WhatsApp.']
 ]){const item=document.createElement('details');item.innerHTML='<summary>'+q+'</summary><p>'+a+'</p>';content.append(item)}
};
function condicoes(){
 modal('Condições da campanha');
 for(const p of cat.promos){
  const title=document.createElement('h3'),body=document.createElement('p');
  title.textContent=p.titulo;
  body.textContent=p.texto.replace(/[*_]/g,'')+(p.valida_ate?'\nVálida até '+dateBR(p.valida_ate)+'.':'');
  content.append(title,body);
  if(p===campanha()){
   const a=document.createElement('a');a.href='/promo/natal-de-sorrisos-2026.jpg';a.target='_blank';a.rel='noopener';a.textContent='Abrir cartaz original ↗';content.append(a)
  }
 }
}
function campanha(){
 return cat.promos.find(p=>/natal de sorrisos 2026/i.test(p.titulo)&&/5 brinquedos/i.test(p.texto)&&/instalação grátis/i.test(p.texto));
}
async function api(acao){
 const r=await fetch('/api/atendimento',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({acao:'vendas.'+acao,token,versao:cat?.versao,pedido:dados})});
 const j=await r.json();if(!j.ok)throw Error(j.error);return j
}
function etapa(n){
 document.querySelector('nav').innerHTML=['Plano','Seus dados','Instalação','Revisão'].map((x,i)=>
 '<span class="'+(n===i?'on':n>i?'done':'')+'" '+(n===i?'aria-current="step"':'')+'><b>'+(n>i?'✓':i+1)+'</b>'+x+'</span>').join('<i></i>');
 msg.textContent='';window.scrollTo(0,0)
}
function fios(){
 return `<svg class="threads" aria-hidden="true" viewBox="0 0 1440 400" preserveAspectRatio="none">
 <defs><linearGradient id="luz"><stop stop-color="#9daaff" stop-opacity=".3"/><stop offset=".32" stop-color="#a2aeff" stop-opacity="0"/><stop offset=".62" stop-color="#ced7ff"/><stop offset="1" stop-color="#b2bbff" stop-opacity=".7"/></linearGradient></defs>
 ${Array.from({length:27},(_,i)=>`<path stroke="url(#luz)" opacity="${i===0?.65:.22}" stroke-width="${i===0?2:1}" d="M-60 ${185+i*7} C 180 ${490-i*6} 410 ${460+i*7} 950 ${307-i*2} S 1340 ${135+i*9} 1530 ${60+i*4}"/>`).join('')}
 </svg>`;
}
function brilho(){
 return `<svg class="sparkles" viewBox="0 0 620 400" aria-hidden="true">
 ${[[133,105,21],[179,50,8],[56,228,10],[37,316,23],[527,75,17],[585,208,8],[492,324,22],[558,278,7],[6,125,6],[450,33,6],[84,58,5],[505,264,6]].map(([x,y,r],i)=>`<path fill="${i%3?'white':'#ffdd44'}" transform="translate(${x} ${y}) rotate(${i%2?-12:11}) scale(${r/20})" d="M0-22Q2-2 18 0Q2 2 0 22Q-2 2-18 0Q-2-2 0-22"/>`).join('')}
 </svg>`
}
function sinal(i){
 return `<svg viewBox="0 0 56 56" aria-hidden="true"><defs><linearGradient id="s${i}" x2=".85" y2="1"><stop stop-color="#949cff"/><stop offset=".55" stop-color="#505df7"/><stop offset="1" stop-color="#2535c6"/></linearGradient></defs>
 ${[17,27,37,47].map((h,j)=>`<rect x="${7+j*12}" y="${51-h}" width="9" rx="4.5" height="${h}" transform="skewX(-8)" fill="${j<=i+1?'url(#s'+i+')':'#e3e7fe'}"/>`).join('')}</svg>`
}
function speed(n){return '<div class="speed">'+n+'<span>Mega</span></div>'}
function price(n){return '<div class="price">R$ <b>'+cat.planos[n]+'</b><small> /mês</small></div>'}
function inicio(){
 etapa(0);
 const natal=campanha();
 const headline=natal?`Doe 5 brinquedos e<br><span>ganhe instalação <em>grátis<svg viewBox="0 0 151 13" aria-hidden="true"><path d="M1 11Q66-6 148 5Q152 7 146 8Q66 4 3 13Z"/></svg></em></span>`:'Internet fibra para<br><span>toda a sua casa</span>';
 view.innerHTML=`<section class="hero ${natal?'natal':''}">${fios()}<div class="wrap">
 <div class="copy"><div class="offer">${natal?icon('gift')+'Natal de Sorrisos':icon('wifi')+'MoviOn Fibra'}</div>
 <h1>${headline}</h1>
 <p>${natal?'Contrate um plano MoviOn e ajude a fazer o Natal de uma criança mais feliz.':'Escolha seu plano e indique o melhor dia e horário para receber nossa equipe.'}</p>
 ${cat.promos.length?'<button class="promo-btn">'+icon('info')+(natal?'Ver condições da campanha':'Conheça as promoções')+'</button>':''}</div>
 <div class="stage" aria-hidden="true">${brilho()}${natal?'<img src="/planos/sorrisos.webp" fetchpriority="high" alt="">':'<img src="/planos/fibra.webp" fetchpriority="high" alt="">'}</div>
 </div></section>
 <div class="wrap">
 <div class="title"><h2>Escolha seu plano</h2><div class="line">${icon('bolt')}Internet 100% fibra óptica</div></div>
 <div class="grid">${Object.keys(cat.planos).map((n,i)=>`<article class="${i===1?'featured':''}">
 ${i===1?'<span class="badge">'+icon('star')+'Recomendado</span>':''}
 <div class="bar">${sinal(i)}${speed(n)}</div>
 <p>${['Para navegar e assistir a séries','Para trabalhar e jogar online','Para conectar a família toda'][i]}</p>
 <ul class="features"><li>${icon('wifi')}Wi-Fi incluso</li>
 <li>${natal?icon('gift')+'Instalação grátis com a doação':icon('bolt')+'Fibra até sua casa'}</li></ul>
 ${price(n)}<button class="action" data-plano="${n}" aria-label="Escolher plano de ${n} Mega">Escolher plano ${icon('arrow')}</button></article>`).join('')}</div></div>`;
 if(cat.promos.length)view.querySelector('.promo-btn').onclick=condicoes;
 for(const btn of view.querySelectorAll('[data-plano]'))btn.onclick=()=>{dados.plano=btn.dataset.plano;abrirCadastro()};
}
const campos={
 nome:['Nome completo','autocomplete="name" pattern=".* .+"'],
 cpf:['CPF','inputmode="numeric" pattern="[0-9]{11}" placeholder="Somente números"'],
 nascimento:['Data de nascimento','type="date" autocomplete="bday"'],
 telefone:['WhatsApp com DDD','type="tel" pattern="[0-9]{10,11}" placeholder="84999999999"'],
 email:['E-mail','type="email" autocomplete="email"'],
 cep:['CEP','inputmode="numeric" pattern="[0-9]{8}" placeholder="00000000"'],
 rua:['Rua ou avenida'],numero:['Número'],complemento:['Complemento (opcional)'],bairro:['Bairro'],cidade:['Cidade'],
 uf:['Estado (UF)','pattern="[A-Za-z]{2}" maxlength="2" placeholder="RN"'],
 vencimento:['Dia de vencimento'],data:['Data da instalação','type="date"'],hora:['Horário preferido']
};
const op={vencimento:[5,10,15,20,25],hora:['08:00','10:00','14:00','16:00']};
function campo(k,n){
 const [label,attrs='maxlength="150"']=campos[k];
 const full=['nome','vencimento'].includes(k);
 if(n===3)return `<div class="review ${full?'full':''}">${label}<p id="r${k}"></p></div>`;
 const input=op[k]?`<select required name="${k}"><option value="">Escolha</option>${op[k].map(x=>'<option>'+x+'</option>').join('')}</select>`:
 `<input name="${k}" ${k==='complemento'?'':'required'} ${attrs} ${k==='data'?'min="'+cat.min+'"':''}>`;
 return (k==='cep'?'<h3>Endereço de instalação</h3>':'')+`<label class="${full?'full':''}">${label}${input}</label>`;
}
function passo(n){
 etapa(n);
 const lista=Object.keys(campos).slice(...(n===1?[0,12]:n===2?[12]:[0]));
 view.innerHTML=`<div class="wrap checkout"><form>
 <h2>${['','Seus dados','Instalação e vencimento','Confira seu pedido'][n]}</h2>
 ${n===2?'<p>Escolha uma data a partir de '+cat.min.split('-').reverse().join('/')+', com 3 dias corridos de antecedência. A equipe confirmará a cobertura e o horário.</p>':''}
 <div class="fields ${n===3?'revisao':''}">${lista.map(k=>campo(k,n)).join('')}</div>
 ${n===3?'<p>Ao enviar, você solicita a contratação e autoriza a MoviOn a usar seus dados para o cadastro e a instalação. Aguarde a confirmação da equipe.</p>':''}
 ${!cat.valido?'<p>Para enviar um pedido, use o link individual recebido pelo WhatsApp da MoviOn.</p>':''}
 <div class="row"><button type="button" class="action back">Voltar</button><button class="action" ${n===3&&!cat.valido?'disabled':''}>${n===3?'Enviar pedido':'Continuar'} ${icon('arrow')}</button></div></form>
 <aside class="side"><h3>Seu plano MoviOn</h3>${speed(dados.plano)}
 <p>Wi-Fi incluso${campanha()?'<br>Instalação grátis com a doação de 5 brinquedos.':''}</p>
 ${price(dados.plano)}<button>Trocar plano</button></aside></div>`;
 const f=view.querySelector('form');
 for(const k of lista){
  if(n===3)document.getElementById('r'+k).textContent=(['data','nascimento'].includes(k)?dados[k].split('-').reverse().join('/'):dados[k])||'—';
  else f.elements[k].value=dados[k]||'';
 }
 for(const k of ['cpf','telefone','cep']){
  const input=f.elements[k];
  if(input)input.oninput=()=>{input.value=input.value.replace(/\D/g,'')};
 }
 const salvar=()=>Object.assign(dados,Object.fromEntries(new FormData(f)));
 view.querySelector('.side button').onclick=()=>{salvar();inicio()};
 f.querySelector('.back').onclick=()=>{salvar();n===1?inicio():passo(n-1)};
 f.onsubmit=async e=>{
  e.preventDefault();salvar();dados.uf=dados.uf.toUpperCase();
  if(n<3)return passo(n+1);
  const buttons=view.querySelectorAll('button');
  buttons.forEach(b=>b.disabled=true);
  try{await api('enviar');fim()}catch(err){
   msg.textContent=err.message;buttons.forEach(b=>b.disabled=false);msg.scrollIntoView({block:'center'});
  }
 };
}
function fim(){
 etapa(4);dados={};
 view.innerHTML='<section class="received">'+icon('check')+'<h2>Pedido recebido!</h2><p>A equipe MoviOn vai confirmar a cobertura e o horário pelo WhatsApp.</p></section>';
}
async function carregar(){
 try{cat=await api('catalogo');cat.recebido?fim():inicio()}
 catch{view.innerHTML='<section class="received"><p>Não foi possível carregar as ofertas.</p><button class="action" style="margin:16px auto">Tentar novamente</button></section>';view.querySelector('button').onclick=carregar}
}
function abrirCadastro(){
 if(document.body.hasAttribute("data-cadastro"))novoCadastro(0);else passo(1);
}
if(!document.body.hasAttribute("data-cadastro"))carregar();
