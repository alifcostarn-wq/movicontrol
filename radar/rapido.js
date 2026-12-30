// Resumos do MoviRadar. Use apenas o que a fonte publicou, sem inferir a causa.
(function(global){
 'use strict';
 const texto=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const aberto=a=>!a.fim&&!['resolved','postmortem','completed'].includes(a.status);
 const prioridade=a=>a.alcance==='br'?2:a.alcance==='internacional'?0:1;
 const estadoParte={major_outage:2,partial_outage:1,under_maintenance:1,degraded_performance:1,operational:0};

 function sintoma(a){
  const t=texto(a.nome);
  if(/\b(no impact|unaffected|no issues|sem impacto|sem falhas|resolvid[ao]s?|resolved|restored|normalizad[oa])\b/.test(t))return a.nome;
  // Resumos conservadores de títulos conhecidos. O original fica acessível no detalhe.
  if(/\br2\b/.test(t)&&/custom domain/.test(t)&&/error/.test(t))return 'Erros em alguns domínios do R2';
  if(/\bwarp\b/.test(t)&&/incorrect geo.?location/.test(t))return 'Localização incorreta no WARP';
  if(/workers.*not producing event subscription/.test(t))return 'Alterações no Workers sem gerar eventos';
  if(/voice call.*audio quality/.test(t))return 'Áudio ruim em algumas chamadas';
  const grupo=[
   [/\bsms\b/,'na entrega de SMS'],[/\bpix\b/,'no Pix'],[/\b(dns|resolver)\b/,'no DNS'],
   [/voice call|phone call|chamadas?|ligacoes/,'nas chamadas'],
   [/log[ -]?in|sign[ -]?in|authenticat|autenticacao/,'no login'],
   [/transferenc/,'nas transferências'],[/checkout/,'no checkout'],[/payment|pagamento/,'nos pagamentos'],
   [/whatsapp/,'no WhatsApp'],[/instagram/,'no Instagram'],[/messag|mensage/,'nas mensagens'],
   [/webhook/,'nos webhooks'],[/\bapi(s)?\b/,'na API'],[/dashboard|painel/,'no painel'],
   [/\bcdn\b/,'na CDN'],[/upload/,'no envio de arquivos'],[/database|banco de dados/,'no banco de dados']
  ].find(([padrao])=>padrao.test(t));
  if(grupo){
   const tipo=/delay|atraso/.test(t)?'Atrasos':/latenc|slow|lentidao/.test(t)?'Lentidão':
    /fail|falha|error|erro|outage|indisponibil/.test(t)?'Falhas':/degrad|instabil|intermit/.test(t)?'Instabilidade':'Aviso';
   return tipo+' '+grupo[1];
  }
  if(/elevated latency|increased latency|high latency/.test(t))return 'Tempo de resposta acima do normal';
  if(/elevated error rate|increase[d]? error rate/.test(t))return 'Aumento na taxa de erros';
  return a.nome;
 }

 function informar(registro,status,filtro){
  const vazio={nivel:-1,resumo:'',avisos:[],partes:[],status:'old'};
  if(!registro||status==='old')return vazio;
  const relevantes=registro.componentes.filter(([nome])=>!filtro||filtro.test(nome));
  const partes=relevantes.filter(([,s])=>estadoParte[s]>0)
   .sort((a,b)=>estadoParte[b[1]]-estadoParte[a[1]]);
  const avisos=registro.avisos.filter(a=>aberto(a)&&(!filtro||
    a.componentes?.some(k=>filtro.test(k))||(!a.componentes?.length&&filtro.test(a.nome))))
   .sort((a,b)=>prioridade(b)-prioridade(a)||b.alterado-a.alterado);
  if(filtro){
   // O estado geral de uma plataforma não representa cada integração.
   if(!avisos.length&&!partes.length&&!relevantes.some(([,s])=>s==='operational'))return vazio;
   status=partes[0]?.[1]||'none';
  }
  if(status==='notice'&&!avisos.length)status='none';
  if(status==='none')status=avisos.length?'notice':partes[0]?.[1]||'none';
  const nivel=estadoParte[status]??({none:0,notice:1,minor:1,maintenance:1,major:2,critical:2})[status]??-1;
  let resumo='';
  if(avisos.length)resumo=sintoma(avisos[0]);
  else if(partes.length){
   const [nome,fase]=partes[0];
   resumo=({major_outage:'Indisponível',partial_outage:'Queda parcial',under_maintenance:'Manutenção',degraded_performance:'Lentidão'})[fase]+' · '+nome;
  }else if(nivel>0)resumo=status==='maintenance'?'Manutenção informada pelo provedor':'Provedor ainda não detalhou a falha';
  return {nivel,resumo,avisos,partes,status};
 }
 // O favorito só desempata dentro da mesma faixa de impacto.
 function prioridadeFicha(f){
  if(f.nivel<0)return -1;
  if(f.nivel===0)return 0;
  if(f.nivel===2)return f.status==='critical'?6:5;
  if(f.status==='maintenance'||f.status==='under_maintenance')return 1;
  if(f.observacao||f.status==='notice')return 2;
  return 3;
 }
 function comparar(a,b){
  return prioridadeFicha(b)-prioridadeFicha(a)||
   Number(b.nivel>0&&b.local==='Brasil citado')-Number(a.nivel>0&&a.local==='Brasil citado')||
   Number(!!b.favorito)-Number(!!a.favorito);
 }
 // O coletor roda a cada quarto de hora. Aguardar a gravação da rodada,
 // sem pedir o painel a cada minuto enquanto não há dados novos.
 function intervaloConsulta(painel,agora,tentativas=0){
  const ciclo=painel.intervalo||900;
  const alvo=painel.proxima||((Math.floor(agora/ciclo)+1)*ciclo);
  const atraso=painel.coletando||!painel.ultima||painel.ultima<alvo-ciclo;
  // Um relógio adiantado no dispositivo não deve disparar consultas contínuas.
  const espera=alvo<agora?ciclo:Math.min(ciclo+25,alvo+20-agora);
  return atraso?Math.min(espera,[20,45,120,300][Math.min(3,tentativas)]):espera;
 }
 const api=Object.freeze({informar,sintoma,comparar,intervaloConsulta});
 if(typeof module==='object'&&module.exports)module.exports=api;
 else global.RadarRapido=api;
})(globalThis);
