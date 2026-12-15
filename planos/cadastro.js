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
const choices={
 estadoCivil:['Solteiro(a)','Casado(a)','Divorciado(a)','Viúvo(a)','União estável'],
 moradia:['Próprio','Alugado','Cedido','Outro'],
 tipoImovel:['Casa','Apartamento','Outro'],
 pagamento:['Pix','Boleto','Cartão de crédito','Outro']
};
const additional={
 estadoCivil:['Estado civil'],rg:['RG','Número do documento'],orgaoEmissor:['Órgão expedidor','Ex. SSP/RN'],
 nomeMae:['Nome da mãe','Nome completo da mãe'],telefoneAlternativo:['Telefone alternativo','(00) 00000-0000','phone'],
 documento:['Foto do documento'],referencia:['Ponto de referência','Ex. Ao lado da praça'],
 moradia:['Situação do imóvel'],tipoImovel:['Tipo de imóvel'],localizacao:['Localização da instalação'],
 comprovante:['Comprovante de residência'],pagamento:['Forma de pagamento preferida'],
 responsavel:['Quem vai receber a equipe?','Nome do responsável pela instalação'],
 observacoes:['Observações','Ex. Avisar na portaria ao chegar']
};
Object.assign(controls,additional);
const additions=[['estadoCivil','rg','orgaoEmissor','nomeMae','telefoneAlternativo','documento'],
 ['referencia','moradia','tipoImovel','localizacao','comprovante'],['pagamento','responsavel','observacoes']];
additions.forEach((keys,i)=>groups[i].push(...keys));
const arquivosCadastro=['documento','comprovante'];
function extra(k){
 const title=controls[k][0];
 if(k===additions[0][0]||k===additions[1][0]||k===additions[2][0]){
  const section=['Documentos e contato','Sobre o imóvel','Pagamento e visita'][additions.findIndex(keys=>keys[0]===k)];
  return '<div class="optional"><h3>'+section+'</h3><small>Opcional</small></div>'+optionalField(k,title);
 }
 return optionalField(k,title);
}
function optionalField(k,title){
 if(choices[k])return `<label class="field ${k}">${title}<select name="${k}"><option value="">Selecione</option>${choices[k].map(v=>'<option>'+v+'</option>').join('')}</select></label>`;
 if(arquivosCadastro.includes(k))return `<section class="upload" data-file="${k}"><h4>${title}</h4>
 <label>${icon(k==='documento'?'card':'pin')}<span>Selecionar arquivo</span><input type="file" aria-label="${title}" accept="image/jpeg,image/png,image/webp,application/pdf"></label>
 <button type="button" hidden>Remover</button><small role="status">Foto JPG, PNG ou WebP, ou PDF de até 1,5 MB.</small></section>`;
 if(k==='localizacao')return `<section class="gps"><h4>${title}</h4><button type="button">${icon('pin')} Usar minha localização</button><button hidden type="button">Remover</button><small role="status">Use o GPS somente se estiver no local da instalação.</small></section>`;
 if(k==='observacoes')return `<label class="field">${title}<textarea name="observacoes" maxlength="500" rows="3" placeholder="${controls[k][1]}"></textarea></label>`;
 return field(k);
}
async function prepararArquivo(file){
 let data=file;
 if(file.type!=='application/pdf'){
  if(!['image/jpeg','image/webp','image/png'].includes(file.type)||file.size>20000000)throw Error('Selecione uma foto JPG, PNG ou WebP de até 20 MB.');
  const img=await createImageBitmap(file);
  const canvas=document.createElement('canvas'),scale=Math.min(1,2000/Math.max(img.width,img.height));
  canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,0,0,canvas.width,canvas.height);img.close();
  for(const quality of [.9,.8,.68]){
   data=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
   if(data&&data.size<=1500000)break;
  }
 }
 if(!data||data.size>1500000||data.size<32)throw Error('Escolha um documento válido de até 1,5 MB.');
 if(data.type==='application/pdf'&&((await data.slice(0,5).text())!=='%PDF-'||!(await data.slice(-1024).text()).includes('%%EOF')))throw Error('Confira o arquivo PDF.');
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onerror=()=>reject(Error('Não foi possível ler o arquivo.'));
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.readAsDataURL(data);
 });
}
function ativarExtras(f){
 function atualizarBotoes(){
  const pendente=!!f.querySelector('.upload input:disabled,.gps button:disabled');
  f.querySelectorAll('.buttons button').forEach(btn=>btn.disabled=pendente);
 }
 for(const el of f.querySelectorAll('select,textarea'))el.value=dados[el.name]||'';
 for(const box of f.querySelectorAll('.upload')){
  const k=box.dataset.file,input=box.querySelector('input'),status=box.querySelector('small'),clear=box.querySelector('button');
  const note=status.textContent;
  function render(){
   box.querySelector('span').textContent=dados[k]?'Substituir arquivo':'Selecionar arquivo';
   status.textContent=dados[k]?mostrar(k):note;
   clear.hidden=!dados[k];
  }
  clear.onclick=()=>{delete dados[k];input.value='';input.setCustomValidity('');render()};
  input.onchange=async()=>{
   const file=input.files[0];if(!file)return;
   clear.onclick();input.disabled=true;status.textContent='Preparando arquivo…';
   atualizarBotoes();
   try{dados[k]=await prepararArquivo(file);render()}
   catch(err){status.textContent=err.name==='InvalidStateError'?'Não foi possível abrir a foto. Tente outra.':err.message;input.setCustomValidity('Escolha outro arquivo ou remova este.');clear.hidden=false}
   finally{input.disabled=false;atualizarBotoes()}
  };
  render();
 }
 const gps=f.querySelector('.gps');
 if(!gps)return;
 const [locate,clear]=gps.querySelectorAll('button'),status=gps.querySelector('small'),note=status.textContent;
 function updateGPS(){
  clear.hidden=!dados.localizacao;
  status.textContent=dados.localizacao?mostrar('localizacao'):note;
 }
 clear.onclick=()=>{delete dados.localizacao;updateGPS()};
 locate.onclick=()=>{
  if(!navigator.geolocation){status.textContent='GPS indisponível. Você pode continuar sem localização.';return}
  locate.disabled=true;atualizarBotoes();clear.hidden=true;status.textContent='Aguardando o GPS…';
  navigator.geolocation.getCurrentPosition(({coords})=>{
   if(!gps.isConnected)return;
   dados.localizacao={latitude:+coords.latitude.toFixed(6),longitude:+coords.longitude.toFixed(6)};
   locate.disabled=false;atualizarBotoes();updateGPS();
  },()=>{
   locate.disabled=false;atualizarBotoes();updateGPS();
   if(!dados.localizacao)status.textContent='Localização indisponível. Você pode continuar sem GPS.';
  },{enableHighAccuracy:true,timeout:12000});
 };
 updateGPS();
}

const digits=s=>s.replace(/\D/g,'');
function formatar(k,s){
 if(k==='telefoneAlternativo')k='telefone';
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
 if(k==='localizacao'&&v)return v.latitude+', '+v.longitude;
 if(arquivosCadastro.includes(k)&&v)return v.startsWith('JVBER')?'PDF anexado':'Foto anexada';
 if(k==='data'||k==='nascimento')return nomeData(v);
 return k==='vencimento'?'Dia '+v:formatar(k,v);
}
function field(k){
 const [label,placeholder,symbol,complete]=controls[k];
 const tipo=k==='email'?'email':k.startsWith('telefone')?'tel':'text';
 const numerico=['cpf','nascimento','telefone','telefoneAlternativo','cep'].includes(k);
 return `<label class="field ${k}">${label}<span class="entry">${symbol?icon(symbol):''}
 <input type="${tipo}" name="${k}" ${k==='complemento'||additional[k]?'':'required'} maxlength="${k==='uf'?2:150}" placeholder="${placeholder}" autocomplete="${complete||'off'}" ${numerico?'inputmode="numeric"':''}></span></label>`;
}
function radios(k,items){
 return `<fieldset><legend>${controls[k][0]}</legend><div class="opts">${items.map(v=>`<label><input type="radio" name="${k}" required value="${v}" ${String(v)===dados[k]?'checked':''}><span>${v}</span></label>`).join('')}</div></fieldset>`;
}
function agenda(){
 return radios('vencimento',op.vencimento)+`<label class="field data">Data de instalação<span class="entry">${icon('calendar')}<input type="date" name="data" min="${cat.min}" required></span>
 <small>A partir de ${nomeData(cat.min)}, com 3 dias corridos de antecedência.</small></label>`+radios('hora',op.hora)+additions[2].map(extra).join('');
}
function revisar(){
 return groups.map((keys,i)=>`<section class="summary"><div><h3>${steps[i]}</h3><button type="button" data-edit="${i}">Editar</button></div>${keys.filter(k=>dados[k]).map(k=>`<p><span>${controls[k][0]}</span><b data-field="${k}"></b></p>`).join('')}</section>`).join('')+
 '<p class="terms">Ao enviar, você solicita a contratação e autoriza a MoviOn a usar os dados, documentos e localização que você informou para o cadastro e a instalação. A equipe vai confirmar a cobertura e o horário.</p>'+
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
 if(k==='telefoneAlternativo')k='telefone';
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
 <form><div class="inputs phase${i}">${i===3?revisar():i===2?agenda():groups[i].map(k=>additional[k]?extra(k):field(k)).join('')}</div>
 <div class="warning" role="alert"></div>
 <div class="buttons">${i?'<button type="button" class="anterior">Voltar</button>':''}<button class="next" ${i===3&&!cat.valido?'disabled':''}>${i===3?'Enviar pedido':'Continuar'}${icon('arrow')}</button></div>
 </form>
 <div class="privacy">${icon('lock')}<a href="/privacidade.html" target="_blank" rel="noopener">Política de privacidade</a></div>
 </div></section></div>`;
 const f=view.querySelector('form');
 ativarExtras(f);
 view.querySelector('#trocar').onclick=alterarPlano;
 view.querySelector('#ajuda').onclick=()=>document.querySelector('#help').click();
 if(cat.promos.length)view.querySelector('#oferta').onclick=condicoes;
 for(const b of view.querySelectorAll('[data-field]'))b.textContent=mostrar(b.dataset.field);
 for(const b of view.querySelectorAll('[data-edit]'))b.onclick=()=>novoCadastro(Number(b.dataset.edit));
 for(const input of f.querySelectorAll('input:not([type=radio]):not([type=file])')){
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
   const v=raw.trim().replace(/[\r\n\t]+/g,' ');
   dados[k]=k==='nascimento'?v.split('/').reverse().join('-'):['telefone','telefoneAlternativo','cpf','cep'].includes(k)?digits(v):v;
  }
 }
 if(i)f.querySelector('.anterior').onclick=()=>{salvar();novoCadastro(i-1)};
 f.onsubmit=async e=>{
  e.preventDefault();
  for(const input of f.querySelectorAll('input:not([type=radio]):not([type=file])')){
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
