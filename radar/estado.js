'use strict';

// O servidor controla a transação. O estado contém a última consulta por fonte,
// as médias diárias e o histórico de eventos. As séries antigas ficam em linhas
// separadas por data, lidas pelo coletor somente para as semanas de referência.
const cfg = require('./fontes.json');
const foto = require('./recorte.json');
const { consultas, validarAtualizacao } = require('./coleta.js');
const DIA = 86400, SEMANA = 7 * DIA, FUSO = -10800;
const PASSO = 900, JANELA = DIA / PASSO;
const agora = () => Math.floor(Date.now()/1000);
const inicio = ts => Math.floor((ts + FUSO) / DIA) * DIA - FUSO;
const dia = ts => new Date((ts + FUSO) * 1000).toISOString().slice(0, 10);
const arredondar = n => Math.round(100 * n) / 100;
const mediana4 = valores => {
  const v = valores.sort((a,b) => a-b);
  return (v[1] + v[2]) / 2;
};
const perfil = j => JSON.stringify([j.form,j.tipo,j.nome,j.codigos,j.produto,new URL(j.url).origin]);
const origens = new Map([['bgp','BGP'],['ping-slash24','Sondas'],['overall','Combinado'],['merit-nt','Tráfego de fundo']]);
const fases = new Map([['investigating','Em investigação'],['identified','Causa identificada'],
  ['monitoring','Em monitoramento'],['resolved','Resolvido'],['encerrado','Sinal IODA encerrado'],
  ['boletim_normal','Boletim voltou ao normal']]);
const nomes = new Map([['BR','Brasil'],...Object.entries(cfg.ufs),
  ...cfg.redes.map(([id,n]) => [id,n+' · AS'+id]),...cfg.produtos,...cfg.boletins]);
const rotulo = codigo => nomes.get(codigo) || codigo;
const encerrado = i => !!i.fim || ['encerrado','resolved','boletim_normal','postmortem'].includes(i.status);

function ultimo(e,j) {
  return e.perfis?.[j.id] === perfil(j) ? e.base[j.id] : null;
}
function valido(j,dado,anterior,ts) {
  if (!Number.isInteger(dado?.consulta) || dado.consulta > ts+300 || dado.consulta < (anterior?.consulta || 0)) return false;
  if (j.form==='status') {
    if (!dado.situacao || !Array.isArray(dado.avisos) || !Array.isArray(dado.componentes) || dado.data>dado.consulta+300) return false;
  } else if (!dado.fim || dado.fim>dado.consulta+300 || (j.form==='eventos' && !Array.isArray(dado.eventos))) return false;
  try {validarAtualizacao(j,dado,anterior);return true} catch {return false}
}
function vazio(j) {
  if (j.form==='status') return {consulta:null,data:null,situacao:'unknown',componentes:[],avisos:[],agenda:[],listaAvisos:false};
  if (j.form==='eventos') return {consulta:null,fim:null,eventos:[],limite:false};
  return {consulta:null,fim:null,series:[]};
}
function avisar(e,data,fonte,codigo,tipo,titulo) {
  e.alertas.push({id:++e.sequencia,data,fonte,codigo,tipo,titulo});
}

function estadoBoletim(dado,ts) {
  if (!Number.isInteger(dado.data) || ts-dado.data>2*DIA ||
      !['none','minor','major','critical','maintenance'].includes(dado.situacao)) return null;
  return dado.situacao==='none' && dado.avisos.some(a=>a.status!=='completed'&&!encerrado(a)) ? 'notice' : dado.situacao;
}
// O último intervalo inclui o instante da rodada, não a data publicada pelo
// provedor. Rodadas ausentes deixam lacunas, mesmo com um boletim em cache.
function trilha(e,j,prev,ts) {
  const valores=Array(JANELA).fill(null);
  if (!prev || !Number.isInteger(e.ultima)) return valores;
  const salto=Math.floor(ts/PASSO)-Math.floor(e.ultima/PASSO);
  if (salto<0 || salto>=JANELA) return valores;
  const salva=e.trilhas?.[j.id];
  if (Array.isArray(salva) && salva.length===JANELA) {
    for (let i=salto;i<JANELA;i++) valores[i-salto]=salva[i];
  } else if (!e.falhas?.includes(j.id) && valido(j,prev,null,e.ultima) && e.ultima-prev.consulta<PASSO) {
    // Na migração só há evidência da última coleta bem-sucedida daquela rodada.
    valores[JANELA-1-salto]=estadoBoletim(prev,e.ultima);
  }
  return valores;
}

function registrar(e,id,atual,emitir,novo) {
  const item = e.incidentes[id];
  const antes = item?.atual;
  const {nome,fonte,codigo,status,observado} = atual;
  if (antes && ['status','nome','fim','inicio','alcance'].every(k=>antes[k]===atual[k]) &&
      JSON.stringify(antes.componentes)===JSON.stringify(atual.componentes)) {
    antes.observado = observado;
    return;
  }
  // Histórico preserva a primeira observação de cada etapa. A tela principal
  // vê também a confirmação mais recente, sem repetir a notificação.
  const anteriores = item?.anteriores || [];
  if (antes && item.desde!==observado) anteriores.push({...antes,observado:item.desde});
  e.incidentes[id] = {atual,desde:observado,anteriores};
  if (!emitir || (!antes && (!novo || encerrado(atual))) ||
      (antes && encerrado(antes) && encerrado(atual))) return;
  const tipo = encerrado(atual) ? 'normalizacao' : antes ? 'mudanca' : 'abertura';
  const rede = fonte.startsWith('eventos-');
  const etapa = fases.get(status) || (rede ? 'Novo sinal IODA' : 'Aviso oficial');
  avisar(e,observado,fonte,codigo,tipo,rede ? nome+' · '+etapa : rotulo(codigo)+' · '+etapa+' · '+nome);
}

function boletim(e,j,dado,prev) {
  const observado = dado.consulta, codigo = j.id;
  const recente = prev && dado.data && observado-dado.data<=2*DIA;
  for (const a of dado.avisos) {
    const id = JSON.stringify([codigo,a.id || [a.inicio,a.nome]]);
    registrar(e,id,{fonte:j.id,codigo,nome:a.nome,inicio:a.inicio,fim:a.fim,status:a.status,observado,
      alcance:a.alcance || 'desconhecido',componentes:a.componentes || []},recente,
      !!a.inicio && a.inicio>=Math.max((prev?.consulta || 0)-3600,observado-21600) && a.inicio<=observado);
  }
  // A ausência da lista ou de um aviso não encerra um incidente por si só.
  if (recente && dado.listaAvisos!==false && dado.situacao==='none' && dado.data>prev.data &&
      !dado.avisos.length && dado.componentes.length && dado.componentes.every(([,s])=>s==='operational')) {
    for (const [id,{atual:i}] of Object.entries(e.incidentes)) {
      if (i.fonte===j.id && !encerrado(i) && i.observado===prev.consulta)
        registrar(e,id,{...i,status:'boletim_normal',observado},true,false);
    }
  }
}
function eventos(e,j,dado,prev) {
  for (const [codigo,inicio,ate,origem] of dado.eventos) {
    const id = JSON.stringify([j.id,codigo,inicio,origem]);
    // Um intervalo que toca o limite consultado ainda pode estar em curso.
    const fim = ate < dado.fim ? ate : null;
    registrar(e,id,{fonte:j.id,codigo,nome:rotulo(codigo)+' · '+(origens.get(origem)||origem),inicio,fim,
      status:fim?'encerrado':'sem_fim_confirmado',observado:dado.consulta,alcance:'br',componentes:[]},
      prev && dado.consulta-dado.fim<3600,inicio>=Math.max((prev?.fim || 0)-3600,dado.fim-21600));
  }
}

// Índice por horário de Brasília, não por ordem de chegada. Evita inflar as
// médias quando a fonte repete uma amostra ou corrige o mesmo intervalo.
function amostra(dias,chave,t,valor) {
  const d = dia(t), offset = t-inicio(t), passo = chave.endsWith(':trafego') ? 1800 : 600;
  const extra = offset%passo!==0;
  const campo = extra ? chave+':extra' : chave;
  const indice = extra ? offset : offset/passo;
  if (valor===undefined) return dias[d]?.[campo]?.[indice];
  const destino = dias[d] ??= {};
  (destino[campo] ??= extra ? {} : [])[indice] = valor;
}
function medias(e,dias,d) {
  const r = {dia:d,amostras:0};
  let total = 0;
  for (const metrica of ['ping','p90','semResposta']) {
    const k = 'BR:'+metrica;
    const valores = [...(dias[d][k] || []),...Object.values(dias[d][k+':extra'] || {})].filter(Number.isFinite);
    r[metrica] = valores.length ? arredondar(valores.reduce((a,b)=>a+b,0)/valores.length) : null;
    total += valores.length;
    if (metrica==='ping') r.amostras=valores.length;
  }
  if (total) e.medias[d]=r;
}
function analisar(e,dias,j,codigo,metrica,t,step,consulta) {
  if (consulta-t > (metrica==='trafego' ? 10800 : 3600)) return;
  const k = codigo+':'+metrica;
  function avaliar(hora) {
    const valor = amostra(dias,k,hora);
    const valores = [1,2,3,4].map(n=>amostra(dias,k,hora-n*SEMANA));
    if (!Number.isFinite(valor) || !valores.every(Number.isFinite)) return;
    const referencia = mediana4(valores);
    const mad = mediana4(valores.map(v=>Math.abs(v-referencia)));
    const delta = metrica==='trafego' ? referencia-valor : valor-referencia;
    const piso = metrica==='ping' ? Math.max(20,referencia*0.3) : metrica==='semResposta' ? 5 : referencia*0.3;
    return {valor,referencia:arredondar(referencia),fora:delta>Math.max(piso,3*mad)};
  }
  const a = avaliar(t), b = avaliar(t-step);
  if (!a || !b || a.fora!==b.fora) return;
  const anterior = e.desvios[k];
  if (a.fora) e.desvios[k] = {codigo,metrica,data:t,valor:a.valor,referencia:a.referencia};
  else delete e.desvios[k];
  if (!!anterior===a.fora) return;
  const nome = {ping:'Ping',semResposta:'Sondas sem resposta',trafego:'Tráfego'}[metrica];
  avisar(e,consulta,j.id,codigo,a.fora?'desvio':'retorno',
    rotulo(codigo)+' · '+nome+(a.fora?' fora do padrão':' voltou ao padrão'));
}
function series(e,dias,j,dado,desde) {
  const metrica = j.produto ? 'trafego' : j.nome==='ping-slash24-loss' ? 'semResposta' : 'ping';
  for (const s of dado.series) {
    const codigo = j.produto || s.code;
    let ultimo = null;
    s.values.forEach((v,i)=>{
      const t=s.de+i*s.step;
      if (v==null || t>=dado.fim || t<Math.max(desde,dado.fim-2*DIA)) return;
      ultimo=t;
      if (metrica==='ping') {
        amostra(dias,codigo+':ping',t,v[0]);
        if (v[1]!=null) amostra(dias,codigo+':p90',t,v[1]);
      } else amostra(dias,codigo+':'+metrica,t,v);
    });
    if (ultimo!=null) analisar(e,dias,j,codigo,metrica,ultimo,s.step,dado.consulta);
  }
}
function aplicar(e,novos,ts=agora(),dias={}) {
  if (ts<=e.ultima) return e.falhas || [];
  e.base ??= {};
  e.perfis ??= {};
  e.medias ??= {};
  e.ciclos ??= {};
  e.incidentes ??= {};
  e.desvios ??= {};
  e.alertas ??= [];
  e.sequencia ??= 0;
  const jobs = consultas(cfg,ts), falhas=[], trilhas={};
  const hoje = inicio(ts);
  for (const j of jobs) {
    const dado = novos[j.id], prev = ultimo(e,j);
    const anterior = prev || (foto[j.id]?.consulta<=ts ? foto[j.id] : null);
    if (j.form==='status') trilhas[j.id]=trilha(e,j,prev,ts);
    if (!valido(j,dado,anterior,ts)) {falhas.push(j.id);continue}
    if (j.form==='status') {
      trilhas[j.id][JANELA-1]=estadoBoletim(dado,ts);
      boletim(e,j,dado,prev);
    }
    else if (j.form==='eventos') eventos(e,j,dado,prev);
    else series(e,dias,j,dado,hoje-2*DIA);
    e.base[j.id]=dado;
    e.perfis[j.id]=perfil(j);
  }
  for (let n=0;n<=2;n++) {
    const d=dia(hoje-n*DIA);
    if (dias[d]) medias(e,dias,d);
  }
  e.ultima=ts;
  e.falhas=falhas;
  e.trilhas=trilhas;
  const ciclo=e.ciclos[dia(ts)] ??= {desde:null,coletas:0,tentativas:0};
  ciclo.tentativas++;
  if (falhas.length<jobs.length) {
    ciclo.desde ??= ts;
    ciclo.coletas++;
  }
  const corte = hoje-89*DIA, limite=dia(corte);
  for (const mapa of [e.ciclos,e.medias,dias]) {
    for (const d of Object.keys(mapa)) if (d<limite) delete mapa[d];
  }
  for (const [id,i] of Object.entries(e.incidentes)) {
    if (i.atual.observado<corte) delete e.incidentes[id];
    else i.anteriores=i.anteriores.filter(x=>x.observado>=corte);
  }
  for (const [k,d] of Object.entries(e.desvios)) if (d.data<corte) delete e.desvios[k];
  e.alertas=e.alertas.filter(a=>a.data>=corte);
  return falhas;
}
function desvios(e,ts) {
  return Object.values(e.desvios || {}).filter(d=>ts-d.data<=(d.metrica==='trafego'?10800:3600)).sort((a,b)=>b.data-a.data);
}
function painel(e,ts=agora()) {
  const base={}, recorte=[], trilhas={};
  for (const j of consultas(cfg,ts)) {
    const dado=ultimo(e,j);
    if (j.form==='status') trilhas[j.id]=trilha(e,j,dado,e.ultima);
    if (!dado) recorte.push(j.id);
    base[j.id]=dado || foto[j.id] || vazio(j);
  }
  return {base,recorte,trilhas,ultima:e.ultima??null,falhas:e.falhas || [],desvios:desvios(e,ts),
    alertas:(e.alertas || []).slice(-50).reverse()};
}

// O agregado usa o período inteiro. Se a lista de detalhes for excepcionalmente
// grande, os registros mais recentes têm prioridade na resposta HTTP.
function limitar(resposta,campo) {
  const lista=resposta[campo];
  const encoder=new TextEncoder();
  let saldo=2000000-encoder.encode(JSON.stringify({...resposta,[campo]:[]})).length;
  for (let n=0;n<lista.length;n++) {
    saldo-=encoder.encode(JSON.stringify(lista[n])).length+1;
    if (saldo<0) return {...resposta,[campo]:lista.slice(0,n),parcial:true,total:lista.length};
  }
  return resposta;
}
function historico(e,n,ts=agora()) {
  const corte=inicio(ts)-(n-1)*DIA, limite=dia(corte);
  const h={dias:n,desde:null,ultima:e.ultima>=corte?e.ultima:null,tentativas:0,coletas:0};
  const porDia={};
  for (const [d,c] of Object.entries(e.ciclos || {})) {
    if (d<limite) continue;
    h.tentativas+=c.tentativas;
    h.coletas+=c.coletas;
    if (c.desde!=null && (h.desde==null || c.desde<h.desde)) h.desde=c.desde;
  }
  for (const [d,m] of Object.entries(e.medias || {})) if (d>=limite) porDia[d]={...m,novos:0,encerrados:0};
  const linha = t => porDia[dia(t)] ??= {dia:dia(t),ping:null,p90:null,semResposta:null,amostras:0,novos:0,encerrados:0};
  const incidentes=[];
  for (const [id,{atual:i}] of Object.entries(e.incidentes || {})) {
    if ((i.fim ?? i.observado)<corte) continue;
    if (i.inicio>=corte && i.inicio<=ts) linha(i.inicio).novos++;
    if (i.fim>=corte && i.fim<=ts) linha(i.fim).encerrados++;
    incidentes.push({id,...i});
  }
  incidentes.sort((a,b)=>b.observado-a.observado || b.inicio-a.inicio);
  return limitar({...h,diarios:Object.values(porDia).sort((a,b)=>a.dia.localeCompare(b.dia)),incidentes,
    alertas:(e.alertas || []).filter(a=>a.data>=corte).slice(-500).reverse(),desvios:desvios(e,ts)},'incidentes');
}
function evolucao(e,id) {
  if (!Object.hasOwn(e.incidentes || {},id)) return {mudancas:[]};
  const {atual,desde,anteriores} = e.incidentes[id];
  const mudancas=[{...atual,observado:desde},...anteriores.slice().reverse()].map(i=>({id,...i}));
  return limitar({mudancas},'mudancas');
}
function alertas(e,apos=0) {
  const lista=(e.alertas || []).filter(a=>a.id>apos).slice(0,100);
  return {alertas:lista,proximo:lista.at(-1)?.id??apos};
}
module.exports={aplicar,painel,historico,evolucao,alertas,dia};
