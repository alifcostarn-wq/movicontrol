'use strict';
Object.assign(icons,{
 user:'<circle cx="12" cy="7.5" r="4"/><path d="M4 21v-1a8 6 0 0 1 16 0v1"/>',
 card:'<rect x="2" y="4" width="20" height="16" rx="3"/><circle cx="8" cy="10" r="2"/><path d="M5 16q3-5 6 0m3-6h5m-5 4h4"/>',
 calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M8 14h.1m4 0h.1m4 0h.1M8 17h.1m4 0h.1"/>',
 mail:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 9 7 9-7"/>',
 phone:'<path d="M7 3H4q-2 0-2 3c1 8 8 15 16 16q3 0 3-2v-4l-5-2-2 2q-5-2-6-6l2-2Z"/>',
 pin:'<path d="M20 10q0 5-8 12Q4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3"/>',
 pencil:'<path d="m4 15 12-12q1-1 2 0l3 3q1 1 0 2L9 20l-6 1Zm10-10 5 5"/>'
});
const steps=['Dados pessoais','Endereço','Instalação','Revisão'];
const headings=['Seus dados','Onde vamos instalar?','Agende a instalação','Confira seu pedido'];
const intro=['Informe os dados do titular da assinatura.','Informe o endereço onde você vai usar a internet.','Escolha o vencimento e sua preferência de visita. A equipe vai confirmar o horário.','Revise os dados antes de solicitar a instalação.'];
const groups=[['nome','cpf','nascimento','telefone','email'],['cep','cidade','uf','rua','numero','bairro','complemento'],['vencimento','data','hora']];
const controls={
 nome:['Nome completo','Como aparece no seu documento','user','name'],
 cpf:['CPF','000.000.000-00','card'],
 nascimento:['Data de nascimento','DD/MM/AAAA','calendar','bday'],
 telefone:['WhatsApp com DDD','(00) 00000-0000','phone','tel'],
 email:['E-mail','voce@exemplo.com','mail','email'],
 cep:['CEP','00000-000','pin','postal-code'],cidade:['Cidade','Sua cidade',null,'address-level2'],
 uf:['UF','RN',null,'address-level1'],rua:['Rua ou avenida','Nome da rua'],numero:['Número','Nº'],
 bairro:['Bairro','Nome do bairro'],complemento:['Complemento (opcional)','Bloco, apartamento ou referência'],
 vencimento:['Vencimento da fatura'],data:['Data de instalação'],hora:['Horário preferido']
};
const digits=s=>s.replace(/\D/g,'');
function formatar(k,s){
 if(!['cpf','telefone','nascimento','cep'].includes(k))return s;
 let v=digits(s);
 if(k==='telefone'&&v.startsWith('55')&&v.length>11)v=v.slice(2);
 const mask={cpf:'###.###.###-##',telefone:v.length<=10?'(##) ####-####':'(##) #####-####',nascimento:'##/##/####',cep:'#####-###'}[k];
 let result='',i=0;
 for(const c of mask){if(i>=v.length)break;result+=c==='#'?v[i++]:c}
 return result;
}
function nomeData(s){return s.split('-').reverse().join('/')}
function mostrar(k){
 const v=dados[k]||'';
 if(k==='data'||k==='nascimento')return nomeData(v);
 return k==='vencimento'?'Dia '+v:formatar(k,v);
}
function field(k){
 const [label,placeholder,symbol,complete]=controls[k];
 const tipo=k==='email'?'email':k==='telefone'?'tel':'text';
 const numerico=['cpf','nascimento','telefone','cep'].includes(k);
 return `<label class="field ${k}">${label}<span class="entry">${symbol?icon(symbol):''}
 <input type="${tipo}" name="${k}" ${k==='complemento'?'':'required'} maxlength="${k==='uf'?2:150}" placeholder="${placeholder}" autocomplete="${complete||'off'}" ${numerico?'inputmode="numeric"':''}></span></label>`;
}
function radios(k,items){
 return `<fieldset><legend>${controls[k][0]}</legend><div class="opts">${items.map(v=>`<label><input type="radio" name="${k}" required value="${v}" ${String(v)===dados[k]?'checked':''}><span>${v}</span></label>`).join('')}</div></fieldset>`;
}
function agenda(){
 return radios('vencimento',op.vencimento)+`<label class="field data">Data de instalação<span class="entry">${icon('calendar')}<input type="date" name="data" min="${cat.min}" required></span>
 <small>A partir de ${nomeData(cat.min)}, com 3 dias corridos de antecedência.</small></label>`+radios('hora',op.hora);
}
function revisar(){
 return groups.map((keys,i)=>`<section class="summary"><div><h3>${steps[i]}</h3><button type="button" data-edit="${i}">Editar</button></div>${keys.filter(k=>dados[k]).map(k=>`<p><span>${controls[k][0]}</span><b data-field="${k}"></b></p>`).join('')}</section>`).join('')+
 '<p class="terms">Ao enviar, você solicita a contratação e autoriza o uso dos dados pela MoviOn para o cadastro e a instalação. A equipe vai confirmar a cobertura e o horário.</p>'+
 (cat.valido?'':'<p class="notice">Para concluir, abra o link individual enviado pela MoviOn no WhatsApp.</p>');
}
function painel(){
 const natal=campanha();
 return `<aside class="selection">
 <div class="brandline"><img src="/planos/movion.svg" alt="MoviOn"><button type="button" id="trocar">${icon('pencil')}Trocar plano</button></div>
 <div class="choice"><div class="fiber">${icon('wifi')} Seu plano fibra</div>
 <div class="mega">${dados.plano} <span>Mega</span></div>
 <div class="monthly">R$ ${cat.planos[dados.plano]} <span>/ mês</span></div></div>
 <div class="special">${natal?`<h3>${icon('gift')} Natal de Sorrisos</h3><p>Doe 5 brinquedos e ganhe <strong>instalação grátis.</strong></p>`:`<h3>${icon('bolt')} 100% fibra óptica</h3><p>Wi-Fi incluso no seu plano MoviOn.</p>`}
 ${cat.promos.length?'<button type="button" id="oferta">'+(natal?'Ver condições':'Conferir promoções')+'</button>':''}</div>
 <div class="illustration">${fios()}${brilho()}<img alt="" src="/planos/${natal?'sorrisos':'fibra'}.webp"></div>
 </aside>`;
}
function alterarPlano(){
 modal('Escolha seu plano');
 for(const n of Object.keys(cat.planos)){
  const choice=document.createElement('button');
  choice.className='altplan';
  choice.setAttribute('aria-pressed',n===dados.plano);
  choice.innerHTML='<b>'+n+' Mega</b> R$ '+cat.planos[n]+'/mês '+(n===dados.plano?icon('check'):icon('arrow'));
  choice.onclick=()=>{
   dados.plano=n;
   view.querySelector('.mega').innerHTML=n+' <span>Mega</span>';
   view.querySelector('.monthly').innerHTML='R$ '+cat.planos[n]+' <span>/ mês</span>';
   const url=new URL(location.href);url.searchParams.set('plano',n);history.replaceState(null,'',url);
   dialog.close();
  };
  content.append(choice);
 }
}
function cpfValido(v){
 if(!/^\d{11}$/.test(v)||/^(.)\1+$/.test(v))return false;
 return [9,10].every(n=>Array.from(v.slice(0,n)).reduce((s,d,i)=>s+Number(d)*(n+1-i),0)*10%11%10===Number(v[n]));
}
function conferir(k,c){
 const value=c.value.trim();
 if(!value)return;
 const n=digits(value);
 const erros={nome:!/^\S+\s+\S+/.test(value)&&'Informe o nome e o sobrenome.',cpf:!cpfValido(n)&&'Confira os números do CPF.',telefone:!/^\d{10,11}$/.test(n)&&'Informe o número com DDD.',cep:n.length!==8&&'Informe os 8 números do CEP.',uf:!/^[a-z]{2}$/i.test(value)&&'Use duas letras para o estado.'};
 if(k==='nascimento'){
  const s=value.split('/').reverse().join('-');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s||s>=new Date().toISOString().slice(0,10))return 'Confira a data de nascimento.';
 }
 return erros[k]||'';
}
function novoCadastro(i){
 document.body.classList.add('novo');
 msg.textContent='';
 view.innerHTML=`<div class="journey">${painel()}
 <section class="right"><div class="sheet">
 <div class="topline"><span>Etapa ${i+1} de 4</span><button type="button" id="ajuda">${icon('info')}Dúvidas</button></div>
 <ol class="steps">${steps.map((s,j)=>`<li ${i===j?'aria-current="step"':''} class="${j<=i?'active':''}">${s}</li>`).join('')}</ol>
 <h1 tabindex="-1">${headings[i]}</h1><p class="intro">${intro[i]}</p>
 <form><div class="inputs phase${i}">${i===3?revisar():i===2?agenda():groups[i].map(field).join('')}</div>
 <div class="warning" role="alert"></div>
 <div class="buttons">${i?'<button type="button" class="anterior">Voltar</button>':''}<button class="next" ${i===3&&!cat.valido?'disabled':''}>${i===3?'Enviar pedido':'Continuar'}${icon('arrow')}</button></div>
 </form>
 <div class="privacy">${icon('lock')}<a href="/privacidade.html" target="_blank" rel="noopener">Política de privacidade</a></div>
 </div></section></div>`;
 const f=view.querySelector('form');
 view.querySelector('#trocar').onclick=alterarPlano;
 view.querySelector('#ajuda').onclick=()=>document.querySelector('#help').click();
 if(cat.promos.length)view.querySelector('#oferta').onclick=condicoes;
 for(const b of view.querySelectorAll('[data-field]'))b.textContent=mostrar(b.dataset.field);
 for(const b of view.querySelectorAll('[data-edit]'))b.onclick=()=>novoCadastro(Number(b.dataset.edit));
 for(const input of f.querySelectorAll('input:not([type=radio])')){
  const k=input.name;
  input.value=k==='data'?(dados.data||''):mostrar(k);
  input.oninput=()=>{
   input.setCustomValidity('');
   const pos=input.selectionStart,raw=input.value;
   const formatted=k==='uf'?raw.toUpperCase():formatar(k,raw);
   if(formatted!==raw){
    input.value=formatted;
    if(pos!==null&&pos<raw.length)input.setSelectionRange(pos,pos);
   }
  };
 }
 function salvar(){
  for(const [k,raw] of new FormData(f)){
   const v=raw.trim();
   dados[k]=k==='nascimento'?v.split('/').reverse().join('-'):['telefone','cpf','cep'].includes(k)?digits(v):v;
  }
 }
 if(i)f.querySelector('.anterior').onclick=()=>{salvar();novoCadastro(i-1)};
 f.onsubmit=async e=>{
  e.preventDefault();
  for(const input of f.querySelectorAll('input:not([type=radio])')){
   input.setCustomValidity(conferir(input.name,input)||'');
   if(!input.reportValidity())return;
  }
  salvar();
  if(i<3)return novoCadastro(i+1);
  if(!cat.valido)return;
  const buttons=view.querySelectorAll('button');
  buttons.forEach(b=>b.disabled=true);
  try{
   await api('enviar');document.body.classList.remove('novo');fim();
  }catch(error){
   f.querySelector('.warning').textContent=error.message;buttons.forEach(b=>b.disabled=false);
  }
 };
 window.scrollTo(0,0);
 view.querySelector('h1').focus({preventScroll:true});
}
async function abrirModelo(){
 try{
  cat=await api('catalogo');
  if(cat.recebido)return fim();
  const n=new URLSearchParams(location.search).get('plano');
  if(!Object.hasOwn(cat.planos,n))return inicio();
  dados.plano=n;novoCadastro(0);
 }catch{
  view.innerHTML='<section class="received"><p>Não foi possível carregar o cadastro.</p><button type="button">Tentar novamente</button></section>';
  view.querySelector('button').onclick=abrirModelo;
 }
}
abrirModelo();
