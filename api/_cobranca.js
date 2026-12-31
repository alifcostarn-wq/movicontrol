// ============================================================================
// COBRANÇA — quem recebe, em que etapa e por que não (só as regras)
// ----------------------------------------------------------------------------
// A mesma função decide a rodada automática e o ensaio que a tela mostra: o que
// o ensaio diz que vai sair é o que sai. Aqui nada é lido nem gravado: quem
// chama (api/atendimento.js) traz os dados e faz o envio.
//
// Quem é cobrado sai do CONTRATO (clientes_contratos), não do retrato de risco:
// o retrato só é refeito quando alguém abre a tela de Cobrança.
// ============================================================================
import { faixaDoScore } from './_score.js';

const iso = (a, m, d) => new Date(Date.UTC(a, m - 1, d)).toISOString().slice(0, 10);
export const somaDias = (dia, n) => new Date(Date.parse(dia + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const diasEntre = (de, ate) => {
  const a = Date.parse(String(de || '').slice(0, 10) + 'T12:00:00Z'), b = Date.parse(String(ate || '').slice(0, 10) + 'T12:00:00Z');
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 864e5) : null;
};
export const diaDaSemana = dia => new Date(dia + 'T12:00:00Z').getUTCDay();

/* ---------- feriados ---------- */
// domingo de Páscoa (algoritmo de Meeus): dele sai a Sexta-feira Santa
export function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 19 * l) / 433);
  const mes = Math.floor((h + l - 7 * m + 90) / 25), dia = (h + l - 7 * m + 33 * mes + 19) % 32;
  return iso(ano, mes, dia);
}
export function feriadosNacionais(ano) {
  return new Map([
    [iso(ano, 1, 1), 'Ano-Novo'], [somaDias(pascoa(ano), -2), 'Sexta-feira Santa'], [iso(ano, 4, 21), 'Tiradentes'],
    [iso(ano, 5, 1), 'Dia do Trabalho'], [iso(ano, 9, 7), 'Independência'], [iso(ano, 10, 12), 'Nossa Senhora Aparecida'],
    [iso(ano, 11, 2), 'Finados'], [iso(ano, 11, 15), 'Proclamação da República'], [iso(ano, 11, 20), 'Consciência Negra'],
    [iso(ano, 12, 25), 'Natal'],
  ]);
}
// extras: os feriados cadastrados no horário do MoviTalk (municipais, estaduais)
export function feriadoDoDia(dia, extras) {
  const nacional = feriadosNacionais(Number(String(dia).slice(0, 4))).get(dia);
  if (nacional) return nacional;
  const x = (Array.isArray(extras) ? extras : []).find(f => String((f && f.data) ?? f ?? '').slice(0, 10) === dia);
  return x ? String((x && x.nome) || 'feriado') : null;
}

/* ---------- cliente ---------- */
/* A situação vem de TODOS os contratos: com um contrato vivo, o cliente é ativo
   mesmo tendo outros encerrados. "Bloqueado" olha o contrato da fatura (na
   avulsa, todos os vivos). null = a cópia do IXC ainda não tem contrato dele. */
export function situacaoDoCliente(contratos, idContrato) {
  const l = contratos || [];
  if (!l.length) return null;
  const vivos = l.filter(c => c.status_contrato === 'A');
  if (vivos.length) {
    const cortado = c => /^C[AM]$/.test(String(c.status_acesso || ''));
    const dela = idContrato ? vivos.filter(c => String(c.ixc_id) === String(idContrato)) : vivos;
    return (dela.length ? dela : vivos).every(cortado) ? 'bloqueado' : 'ativo';
  }
  return l.some(c => c.status_contrato === 'N') ? 'negativado' : 'cancelado';
}

// "em risco": ainda não deve, mas o histórico diz que tende a atrasar
export function emRisco(p, cfg) {
  if (!p) return false;
  if ((p.seq_em_dia || 0) >= 6 && p.tendencia !== 'piora') return false;
  if (cfg.risco_tendencia !== false && p.tendencia === 'piora') return true;
  if ((p.prob_atraso ?? 0) >= Number(cfg.risco_prob_min ?? 55)) return true;
  if ((p.freq_atraso ?? 0) >= Number(cfg.risco_freq_min ?? 0.35)) return true;
  if ((p.score ?? 100) <= Number(cfg.risco_score_max ?? 55)) return true;
  return false;
}

// folga para quem paga sempre com poucos dias de atraso
export function folgaDoHabito(p, cfg) {
  if (cfg.ajustar_por_habito === false || !p || !p.n_pagas) return 0;
  if ((p.score ?? 100) <= Number(cfg.risco_score_max ?? 55)) return 0;
  if ((p.freq_atraso ?? 0) >= 0.7) return 0;
  const h = Math.round(p.mediana_atraso || 0);
  if (h <= 0) return 0;
  return Math.min(Number(cfg.habito_folga_teto ?? 5), h + Number(cfg.habito_folga_dias ?? 1));
}

/* ---------- etapa ---------- */
// soDia: no ensaio dos próximos dias só a semana conta, a hora ainda não chegou
export function janelaAberta(etapa, cfg, { semana, hm }, soDia = false) {
  const ini = etapa.hora_inicio || cfg.hora_inicio || '00:00', fim = etapa.hora_fim || cfg.hora_fim || '23:59';
  const dias = (Array.isArray(etapa.dias_semana) && etapa.dias_semana.length) ? etapa.dias_semana : (cfg.dias_semana || [0, 1, 2, 3, 4, 5, 6]);
  return dias.includes(semana) && (soDia || (hm >= String(ini).slice(0, 5) && hm <= String(fim).slice(0, 5)));
}

export function textoDaEtapa(tpl, nome, fat, dias) {
  const venc = fat.vencimento ? String(fat.vencimento).slice(0, 10).split('-').reverse().join('/') : '—', quem = nome || 'cliente';
  return String(tpl)
    .replace(/{nome}/g, quem)
    .replace(/{primeiro_nome}/g, quem.split(' ')[0])
    .replace(/{valor}/g, 'R$ ' + Number(fat.valor || 0).toFixed(2).replace('.', ','))
    .replace(/{vencimento}/g, venc)
    .replace(/{dias}/g, String(Math.abs(dias)))
    .replace(/{atraso}/g, `${Math.abs(dias)} dia${Math.abs(dias) === 1 ? '' : 's'}`)      // "1 dia", "7 dias"
    .replace(/{contrato}/g, fat.rotulo || '');
}
/* "nº 2151 (30MB)" — o que a mensagem diz quando o cliente tem mais de um. */
export function rotuloContrato(ctr, plano) {
  if (!ctr) return 'avulsa (fora dos contratos)';
  return `nº ${ctr}${plano ? ` (${String(plano).trim()})` : ''}`;
}

/* Dias entre duas mensagens ao mesmo contrato. O "vence hoje" só serve no dia:
   basta 1 dia desde a última. Quando o lembrete caía num domingo ou feriado, ia
   no dia útil seguinte e o intervalo de 3 dias engolia o aviso do vencimento
   (toda fatura que vencia numa quarta-feira). */
export const esperaEntre = (cfg, dias) => { const n = Number(cfg.cooldown_dias ?? 3) || 0; return dias === 0 ? Math.min(1, n) : n; };

/* Em qual trilha a fatura cai hoje. Quem tende a atrasar vai para "risco" antes
   do vencimento SÓ quando essa trilha tem o que mandar; senão recebe o lembrete
   de todo mundo. Sem isso, justamente quem mais atrasa ficava sem lembrete
   (dezembro de 2026: 160 deviam 3 dias antes, 10 receberam, 120 atrasaram).
   lembrete_todos liga essa regra; desligado, vale a antiga. */
export function trilhaDaFatura({ dias, situacao, perfil, cfg, riscoAtivo, elegivelNegativar }) {
  if (situacao === 'negativado') return 'negativacao';
  if (dias > 0) return elegivelNegativar ? 'negativacao' : 'recuperacao';
  if (dias === 0) return 'faturamento';
  if (!emRisco(perfil, cfg)) return 'faturamento';
  return riscoAtivo || cfg.lembrete_todos !== true ? 'risco' : 'faturamento';
}

/* ---------- os modos por score ---------- */
/* Cada cliente segue o modo da faixa dele (api/_score.js): quem paga em dia
   recebe poucos avisos, quem tem risco alto recebe mais, com outro texto. Liga
   com cfg.modo_score; desligado, vale a régua única.
     modos:  [{faixa, passos: [{dias, boleto, pix}], intervalo_dias, max_mes}]
     textos: só os aprovados: [{id, faixa, dias, situacao, texto}]
   O passo sem texto aprovado usa o texto da régua única mais próximo do mesmo
   lado do vencimento: nenhum cliente recebe texto que ninguém aprovou. */
export const rotuloDoPasso = d => (d === 0 ? 'No dia do vencimento' : `${Math.abs(d)} dia${Math.abs(d) === 1 ? '' : 's'} ${d < 0 ? 'antes' : 'depois'}`);
export const idDoPasso = d => 'm' + d;
function textoReserva(etapas, d) {
  const lado = etapas.filter(e => (d === 0 ? e.dias === 0 : d < 0 ? e.dias < 0 : e.dias > 0) && ['faturamento', 'recuperacao'].includes(e.trilha || 'recuperacao'));
  if (d > 0) return lado.filter(e => e.dias <= d).pop() || lado[0] || null;
  return lado.sort((a, b) => Math.abs(a.dias - d) - Math.abs(b.dias - d))[0] || null;
}
function prepararModos(modos, textos, etapas) {
  const m = new Map();
  for (const x of modos || []) {
    const faixa = Number(x.faixa), de = (d, sit) => (textos || []).filter(t => Number(t.faixa) === faixa && Number(t.dias) === d && (t.situacao || 'normal') === sit);
    m.set(faixa, { faixa, intervalo: Number(x.intervalo_dias ?? 3), max: Number(x.max_mes ?? 6),
      etapas: (x.passos || []).map(p => ({ dias: Number(p.dias), boleto: p.boleto === true, pix: p.pix === true })).filter(p => Number.isInteger(p.dias)).sort((a, b) => a.dias - b.dias)
        .map(p => { const r = textoReserva(etapas, p.dias) || {};
          return { etapa_id: idDoPasso(p.dias), dias: p.dias, nome: rotuloDoPasso(p.dias), trilha: p.dias > 0 ? 'recuperacao' : 'faturamento', anexar_boleto: p.boleto, anexar_pix: p.pix,
            normais: de(p.dias, 'normal'), bloqueados: de(p.dias, 'bloqueado'), tpl: r.tpl || '', tpl_bloqueado: r.tpl_bloqueado || '' }; }) });
  }
  return m;
}
// com mais de um texto aprovado para o mesmo aviso, cada fatura cai sempre no mesmo
const sortear = (l, fatura, dias) => l[(Number(String(fatura).replace(/\D/g, '').slice(-6)) + Math.abs(dias)) % l.length];

/* ---------- a escolha ---------- */
export const MOTIVOS = {
  sem_telefone: 'Cliente sem telefone no cadastro',
  nao_perturbe: 'Está na lista "não perturbe"',
  telefone_repetido: 'O telefone também está no cadastro de outro cliente: confirme de quem é',
  muitas_no_dia: 'Três ou mais faturas para o mesmo telefone hoje: fale de todas de uma vez',
  sem_contrato: 'Não tem contrato ativo (ex-cliente)',
  negativado: 'Contrato negativado no IXC',
  em_atendimento: 'Está sendo atendido no MoviTalk agora',
  intervalo: 'Recebeu mensagem há poucos dias',
  limite_mes: 'Chegou ao limite de mensagens em 30 dias',
  valor: 'Valor fora da faixa da etapa',
  perfil: 'A etapa não se aplica a este cliente',
  antes_do_inicio: 'Venceu antes da data de início',
  ja_bloqueado: 'Já está bloqueado, e a etapa não tem texto para isso',
  regra_bloqueio: 'O texto avisa de um bloqueio que não está nas regras (aba Configuração)',
  sem_etapa_risco: 'Costuma atrasar, e o lembrete para esse grupo está desligado',
  desligado: 'Este tipo de aviso está desligado',
  fim_da_regua: 'Passou da última etapa',
  combinado: 'Combinou pagar, e a data ainda não chegou',
  sem_automatico: 'Avisos automáticos desligados para este cliente',
  ia_sem_lembrete: 'Paga sozinho, pela análise da IA: recebe só o aviso do dia',
  feriado: 'Hoje é feriado',
  fora_da_hora: 'Fora do dia ou da hora de enviar',
  limite_dia: 'O limite de envios do dia já foi atingido',
};

/* Recebe tudo pronto e devolve o que enviar e o que ficou de fora, com o motivo.
   No máximo uma mensagem por contrato a cada rodada, da fatura mais antiga para
   a mais nova.
     faturas:    [{id, cliente, contrato, vencimento, valor, aberto}] em aberto
     contratos:  linhas de clientes_contratos dos clientes acima
     cadastros:  Map cliente → {nome, fone}
     perfis:     Map cliente → retrato de risco (atend_cobranca_perfis)
     envios:     o que já saiu (90 dias)
     bloqueado:  fone → está no "não perturbe"?
     repetido:   (cliente, fone) → o telefone também é de outro cliente e ninguém confirmou?
     atendendo:  (cliente, fone) → está sendo atendido agora?
     agora:      {iso, semana, hm, ms} no fuso de quem recebe
     soDia:      ensaio: não olha a hora, só o dia da semana
     modos, textos: os modos por score (acima)
     tratos:     Map cliente → {modo, combinado_ate}: o que a equipe combinou com ele
     semLembrete: Set dos clientes que a IA analisou e pagam sozinhos (só com cfg.ia_lembrete)
     feriados:   os cadastrados no horário do MoviTalk (os nacionais já estão aqui)
     bloqueiaEm: o dia de atraso em que a internet é bloqueada, pela aba Configuração
                 (null = bloqueio desligado; sem dizer, não olha) */
// o mesmo telefone, com ou sem o 55 e o 9º dígito: DDD + os 8 últimos
const chaveFone = f => { const d = String(f || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''); return d.length >= 10 ? d.slice(0, 2) + d.slice(-8) : d; };
export const FALA_DE_BLOQUEIO = /pode ser bloquead|poder[áa] ser bloquead|vai ser bloquead|ser[áa] bloquead/i;
export function escolherCobrancas({ faturas, contratos, cadastros, perfis, envios, bloqueado, repetido = null, atendendo, regua, cfg, trilhas, agora, soDia = false, modos = null, textos = null, tratos = null, semLembrete = null, feriados = [], bloqueiaEm = undefined }) {
  const hoje = agora.iso, ligadas = new Set(trilhas), etapas = [...(regua || [])].filter(e => e.ativo !== false).sort((a, b) => a.dias - b.dias);
  const daTrilha = t => etapas.filter(e => (e.trilha || 'recuperacao') === t);
  const riscoAtivo = ligadas.has('risco') && daTrilha('risco').length > 0;
  const porModo = cfg.modo_score === true && Array.isArray(modos) && modos.length ? prepararModos(modos, textos, etapas) : null;
  const ultimaEtapa = Math.max(0, ...etapas.map(e => Number(e.dias) || 0), ...(porModo ? [...porModo.values()].flatMap(m => m.etapas.map(e => e.dias)) : [])) + Number(cfg.habito_folga_teto ?? 5) + Number(cfg.habito_folga_dias ?? 1) + 2;
  const fuso = Math.round((Date.parse(`${hoje}T${agora.hm}:00Z`) - agora.ms) / 6e4) * 6e4, diaDaqui = t => new Date(t + fuso).toISOString().slice(0, 10);
  const inicio = /^\d{4}-\d{2}-\d{2}$/.test(String(cfg.recuperacao_desde || '')) ? cfg.recuperacao_desde : null;

  const ctrs = new Map();
  for (const c of contratos || []) { const k = String(c.ixc_cliente_id); if (!ctrs.has(k)) ctrs.set(k, []); ctrs.get(k).push(c); }
  const planoDe = new Map((contratos || []).map(c => [String(c.ixc_id), c.plano]));

  // por contrato: cliente com 2 contratos tem 2 faturas, e cada uma segue a régua dela
  const lista = [...(faturas || [])].sort((a, b) => String(a.vencimento).localeCompare(String(b.vencimento)) || Number(a.id) - Number(b.id));
  const grupos = new Map(), doCliente = new Map();
  for (const f of lista) {
    if (!f.cliente || !f.vencimento) continue;
    const k = f.cliente + '#' + (f.contrato || '');
    if (!grupos.has(k)) { grupos.set(k, []); doCliente.set(f.cliente, (doCliente.get(f.cliente) || []).concat(k)); }
    grupos.get(k).push(f);
  }

  // o que já saiu: não repete a etapa, respeita o intervalo e o limite do mês POR CONTRATO.
  // De qual contrato era o envio: o registro diz; nos antigos, a fatura ainda aberta diz;
  // cliente de um contrato só, é dele. Sem como saber, não trava contrato nenhum.
  const feitas = new Set(), ult = {}, noMes = {}, nCob = {}, ctrDaFatura = new Map(lista.map(f => [String(f.id), f.contrato || '']));
  const daFatura = new Map();               // fatura → a última mensagem dela e o modo em que saiu
  const foneHoje = new Map();               // telefone → quantas cobranças já recebeu hoje
  const vencDe = new Map(lista.map(f => [String(f.id), String(f.vencimento).slice(0, 10)]));
  for (const x of envios || []) {
    if (x.contato_fone && diaDaqui(Date.parse(x.enviado_em)) === hoje) { const k = chaveFone(x.contato_fone); foneHoje.set(k, (foneHoje.get(k) || 0) + 1); }
    feitas.add(x.fatura_id + '|' + x.etapa_id);
    const t = Date.parse(x.enviado_em), a = daFatura.get(String(x.fatura_id));
    if (!a || t >= a.t) daFatura.set(String(x.fatura_id), { t, faixa: x.faixa ?? (a && a.faixa) ?? null, modo: /^m-?\d+$/.test(String(x.etapa_id)) });
    const cli = String(x.cliente_ixc_id || ''); if (!cli) continue;
    // antes de negativar só conta a cobrança feita depois do vencimento de uma fatura ainda em aberto
    if (vencDe.has(String(x.fatura_id)) && diaDaqui(t) > vencDe.get(String(x.fatura_id))) nCob[cli] = (nCob[cli] || 0) + 1;
    const um = doCliente.get(cli), ctr = x.contrato_ixc_id != null ? String(x.contrato_ixc_id)
      : ctrDaFatura.has(String(x.fatura_id)) ? ctrDaFatura.get(String(x.fatura_id)) : um && um.length === 1 ? um[0].split('#')[1] : undefined;
    if (ctr === undefined) continue;
    const k = cli + '#' + ctr, q = Date.parse(x.enviado_em);
    if (!(ult[k] >= q)) ult[k] = q;
    if (q >= agora.ms - 30 * 864e5) noMes[k] = (noMes[k] || 0) + 1;
  }

  const usaRotulo = etapas.some(e => /{contrato}/.test(String(e.tpl || '')));
  const temEnvio = v => { const d = String(v).slice(0, 10); return (cfg.dias_semana || [0, 1, 2, 3, 4, 5, 6]).includes(diaDaSemana(d)) && (cfg.feriados_pausa === false || !feriadoDoDia(d, feriados)); };
  const enviar = [], segurar = [], adiadas = [], devendo = new Set(lista.filter(f => f.aberto > 0 && diasEntre(f.vencimento, hoje) > 0).map(f => f.cliente));
  for (const [chave, abertas] of grupos) {
    const cli = abertas[0].cliente, ctr = abertas[0].contrato || '';
    const p = perfis.get(cli) || null, cad = cadastros.get(cli) || {}, sit = situacaoDoCliente(ctrs.get(cli), ctr);
    const nome = (p && p.nome) || cad.nome || 'cliente', fone = cad.fone || (p && p.fone) || '', trato = (tratos && tratos.get(cli)) || {};
    // mais de um contrato com fatura: a mensagem diz de qual é (senão o cliente
    // recebe duas parecidas e acha que é repetida)
    const varios = (doCliente.get(cli) || []).length > 1, rotulo = varios || usaRotulo ? rotuloContrato(ctr, planoDe.get(ctr)) : '';
    const escrever = (tpl, f, dias, valor) => {
      const t = textoDaEtapa(tpl, nome, { valor, vencimento: f.vencimento, rotulo }, dias);
      return varios && !/{contrato}/.test(String(tpl)) ? `${t}\n\n📄 ${ctr ? 'Contrato ' : 'Fatura '}${rotulo}` : t;
    };
    // o texto que cabe: o do modo, senão o da régua única; quem está bloqueado tem o seu
    const textoPara = (etapa, f, dias, modo) => {
      const preso = sit === 'bloqueado' && dias > 0;
      // "pode ser bloqueada" só vale antes do dia do bloqueio que está nas regras
      const vale = t => bloqueiaEm === undefined || preso || dias <= 0 || !FALA_DE_BLOQUEIO.test(String(t)) || (bloqueiaEm > 0 && dias < bloqueiaEm);
      const normais = (etapa.normais || []).filter(t => vale(t.texto));
      const daIa = modo && etapa.normais ? (preso && etapa.bloqueados.length ? sortear(etapa.bloqueados, f.id, etapa.dias) : normais.length ? sortear(normais, f.id, etapa.dias) : null) : null;
      const proprio = preso && (daIa ? daIa.situacao === 'bloqueado' : String(etapa.tpl_bloqueado || '').trim());
      const tpl = daIa ? daIa.texto : proprio ? etapa.tpl_bloqueado : etapa.tpl;
      return { daIa, tpl, errado: preso && !proprio && /bloque/i.test(String(tpl)) ? 'ja_bloqueado' : !vale(tpl) ? 'regra_bloqueio' : null };
    };
    let daVez = null;                        // o modo que vale para a fatura em análise
    const fora = (f, etapa, dias, trilha, motivo) => segurar.push({ faixa: daVez ? daVez.faixa : null, texto: daVez && etapa && motivo !== 'ja_bloqueado' ? escrever(textoPara(etapa, f, dias, daVez).tpl, f, dias, f.aberto) : undefined, fatura: String(f.id), cliente: cli, contrato: ctr || null, nome, etapa: etapa ? etapa.etapa_id : null, etapa_nome: etapa ? etapa.nome : null, trilha, dias, valor: f.aberto, vencimento: f.vencimento, motivo });

    for (const f of abertas) {
      const dias = diasEntre(f.vencimento, hoje);
      if (dias === null || !(f.aberto > 0) || dias > ultimaEtapa) continue;
      const vencido = dias > 0 ? abertas.concat((doCliente.get(cli) || []).filter(k => k !== chave).flatMap(k => grupos.get(k)))
        .filter(x => diasEntre(x.vencimento, hoje) > 0).reduce((s, x) => s + Number(x.aberto || 0), 0) : 0;
      const elegivelNegativar = !(cfg.processos && cfg.processos.negativacao && cfg.processos.negativacao.ativo === false) && dias >= Number(cfg.neg_dias_min ?? 60) && vencido >= Number(cfg.neg_valor_min ?? 50) && (nCob[cli] || 0) >= Number(cfg.neg_min_cobrancas ?? 3);
      const ultima = daFatura.get(String(f.id)) || null;
      /* o modo do cliente. A fatura fica no modo em que começou: o score cai no dia
         em que ela vence sem pagar, e trocar no meio misturaria duas sequências */
      const modo = porModo && (porModo.get(Number(trato.modo) || Number(ultima && ultima.faixa) || Number(p && p.faixa) || faixaDoScore(p && p.score)) || porModo.get(2)) || null; daVez = modo;
      const trilha = trilhaDaFatura({ dias, situacao: sit, perfil: modo ? null : p, cfg, riscoAtivo, elegivelNegativar });

      // a etapa que cabe hoje: a mais avançada já alcançada (sem as da frente)
      const alvo = trilha === 'risco' && !riscoAtivo ? 'faturamento' : sit === 'negativado' ? (dias > 0 ? 'recuperacao' : 'faturamento') : trilha;
      const efetivo = dias - (trilha === 'recuperacao' && !modo ? folgaDoHabito(p, cfg) : 0);
      const etapa = (modo && ['faturamento', 'recuperacao'].includes(alvo) ? modo.etapas.filter(e => e.trilha === alvo) : daTrilha(alvo)).filter(e => efetivo >= e.dias).pop();
      if (!etapa || feitas.has(f.id + '|' + etapa.etapa_id)) continue;
      // trocou de sequência com a fatura aberta (modo ligado, desligado ou mudado): o que
      // já foi avisado nesta data ou depois não se repete com outro nome
      if (ultima && (modo || ultima.modo) && diaDaqui(ultima.t) >= somaDias(String(f.vencimento).slice(0, 10), Number(etapa.dias))) continue;
      // antes do vencimento, no máximo UM lembrete por fatura, mude a sequência o que mudar
      if (dias < 0 && ultima) continue;

      if (sit === 'cancelado') { fora(f, etapa, dias, trilha, 'sem_contrato'); continue; }
      if (sit === 'negativado') { fora(f, etapa, dias, trilha, 'negativado'); continue; }
      if (trilha === 'risco' && !riscoAtivo) { fora(f, etapa, dias, trilha, 'sem_etapa_risco'); continue; }
      // sem contrato na cópia (cadastro novo): recebe lembrete, mas não cobrança
      if (!sit && dias > 0) { fora(f, etapa, dias, trilha, 'sem_contrato'); continue; }
      if (trilha === 'recuperacao' && inicio && String(f.vencimento).slice(0, 10) < inicio) { fora(f, etapa, dias, trilha, 'antes_do_inicio'); continue; }
      if (!ligadas.has(trilha)) { fora(f, etapa, dias, trilha, 'desligado'); continue; }
      if (trato.modo === 0) { fora(f, etapa, dias, trilha, 'sem_automatico'); continue; }
      // quem paga sozinho não recebe o lembrete antes; com fatura vencida, ou com o modo escolhido pela equipe, recebe.
      // Vence num dia sem envio (domingo, feriado): o aviso do dia não sairia, então vai o de antes
      if (dias < 0 && cfg.ia_lembrete === true && semLembrete && semLembrete.has(cli) && !devendo.has(cli) && trato.modo == null && temEnvio(f.vencimento)) { fora(f, etapa, dias, trilha, 'ia_sem_lembrete'); continue; }
      if (dias > 0 && trato.combinado_ate && String(trato.combinado_ate).slice(0, 10) >= hoje) { fora(f, etapa, dias, trilha, 'combinado'); continue; }
      if (f.aberto < Number(etapa.valor_min ?? cfg.valor_minimo ?? 0) || (etapa.valor_max != null && f.aberto > Number(etapa.valor_max))) { fora(f, etapa, dias, trilha, 'valor'); continue; }
      const score = (p && p.score) ?? 0, grupo = sit === 'bloqueado' ? 'bloqueado' : (p && p.grupo) || sit;
      if ((Array.isArray(etapa.grupos) && etapa.grupos.length && !etapa.grupos.includes(grupo))
        || (etapa.risco_min != null && score < Number(etapa.risco_min)) || (etapa.risco_max != null && score > Number(etapa.risco_max))) { fora(f, etapa, dias, trilha, 'perfil'); continue; }

      // quem já está bloqueado não pode ler "para evitar o bloqueio"
      const { daIa, tpl, errado } = textoPara(etapa, f, dias, modo);
      if (errado) { fora(f, etapa, dias, trilha, errado); continue; }
      if (dias !== -1 && /vence\s+amanh/i.test(String(tpl))) continue;      // o aviso da véspera não serve no dia
      const intervalo = modo ? { cooldown_dias: modo.intervalo } : cfg, maximo = modo ? modo.max : Number(cfg.max_por_cliente_mes ?? 6);

      // daqui para baixo o impedimento é do cliente (ou do contrato), não da fatura
      if (!fone) { fora(f, etapa, dias, trilha, 'sem_telefone'); break; }
      if (cfg.respeitar_optout !== false && bloqueado(fone)) { fora(f, etapa, dias, trilha, 'nao_perturbe'); break; }
      // a mensagem diz o nome e o valor: não vai para um número que pode ser de outra pessoa
      if (repetido && repetido(cli, fone)) { fora(f, etapa, dias, trilha, 'telefone_repetido'); break; }
      if (ult[chave] && (agora.ms - ult[chave]) / 864e5 < esperaEntre(intervalo, dias)) { fora(f, etapa, dias, trilha, 'intervalo'); continue; }
      if (maximo > 0 && (noMes[chave] || 0) >= maximo) { fora(f, etapa, dias, trilha, 'limite_mes'); break; }
      if (atendendo(cli, fone)) { fora(f, etapa, dias, trilha, 'em_atendimento'); break; }
      // fora do dia ou da hora de enviar: fica pronta, mas não sai agora
      (janelaAberta(etapa, cfg, agora, soDia) ? enviar : adiadas).push({ fatura: String(f.id), cliente: cli, contrato: ctr, nome, fone, trilha, dias, situacao: sit, bloqueado: sit === 'bloqueado',
        etapa, valor: f.aberto, face: f.valor, vencimento: String(f.vencimento).slice(0, 10), montar: valor => escrever(tpl, f, dias, valor), chave, faixa: modo ? modo.faixa : null, texto_id: daIa ? daIa.id ?? null : null });
      break;                                   // uma por contrato a cada rodada
    }
  }
  /* No máximo duas cobranças por dia no mesmo telefone (quem tem dois contratos recebe
     uma de cada, e cada uma diz de qual é). Com três ou mais, nenhuma sai: melhor a
     equipe falar de todas de uma vez do que uma fila de mensagens. */
  const porFone = new Map(); enviar.forEach(x => { const k = chaveFone(x.fone); porFone.set(k, (porFone.get(k) || 0) + 1); });
  const demais = x => { const k = chaveFone(x.fone); return (foneHoje.get(k) || 0) + porFone.get(k) > 2; };
  const sai = [];
  for (const x of enviar) {
    if (demais(x)) segurar.push({ faixa: x.faixa, texto: x.montar(x.valor), fatura: x.fatura, cliente: x.cliente, contrato: x.contrato || null, nome: x.nome, etapa: x.etapa.etapa_id, etapa_nome: x.etapa.nome, trilha: x.trilha, dias: x.dias, valor: x.valor, vencimento: x.vencimento, motivo: 'muitas_no_dia' });
    else sai.push(x);
  }
  return { enviar: sai, segurar, adiadas, clientes: doCliente.size, contratos: grupos.size };
}

/* Os próximos dias, supondo que ninguém pague até lá: é o máximo que pode sair.
   Cada dia conta com o que os anteriores já teriam mandado. */
export function ensaiarDias(base, { dias = 7, feriados = [] } = {}) {
  const { cfg } = base, saida = [], envios = [...(base.envios || [])], etapas = (base.regua || []).filter(e => e.ativo !== false);
  const teto = Number(cfg.limite_diario ?? 150); let segurar = [], presas = [];
  for (let i = 0; i < dias; i++) {
    const dia = somaDias(base.agora.iso, i), semana = diaDaSemana(dia);
    const agora = { iso: dia, semana, hm: i ? '12:00' : base.agora.hm, ms: base.agora.ms + i * 864e5 };
    const feriado = cfg.feriados_pausa === false ? null : feriadoDoDia(dia, feriados);
    const semExpediente = !etapas.some(e => janelaAberta(e, cfg, agora, true));
    // a janela de hoje já fechou: o que faltou fica para o próximo dia
    const encerrado = !i && !semExpediente && etapas.every(e => base.agora.hm > String(e.hora_fim || cfg.hora_fim || '23:59').slice(0, 5));
    const r = escolherCobrancas({ ...base, envios, agora, soDia: true, atendendo: i ? () => false : base.atendendo });
    if (!i) segurar = r.segurar;
    const cabe = feriado || encerrado ? [] : r.enviar.slice(0, Math.max(0, i ? teto : teto - (base.enviadasHoje || 0)));
    // as de hoje que estão prontas e não saem: feriado, fora da hora ou limite do dia
    if (!i) presas = r.enviar.slice(cabe.length).map(x => ({ ...x, motivo: feriado ? 'feriado' : encerrado ? 'fora_da_hora' : 'limite_dia' })).concat(r.adiadas.map(x => ({ ...x, motivo: 'fora_da_hora' })));
    cabe.forEach(x => envios.push({ fatura_id: x.fatura, etapa_id: x.etapa.etapa_id, cliente_ixc_id: x.cliente, contrato_ixc_id: x.contrato, contato_fone: x.fone, enviado_em: new Date(agora.ms).toISOString(), faixa: x.faixa }));
    saida.push({ dia, semana, feriado, sem_expediente: semExpediente, encerrado, enviar: cabe, passam_do_limite: feriado || encerrado ? 0 : r.enviar.length - cabe.length });
  }
  return { dias: saida, segurar, presas };
}
