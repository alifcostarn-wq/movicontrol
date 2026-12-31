// ============================================================================
// AS REGRAS DA COBRANÇA: processos, prazos e o que a lei diz (só as contas)
// ----------------------------------------------------------------------------
// É a base do módulo. A aba Configuração grava aqui e o resto obedece: o aviso
// de bloqueio que vai ao cliente, os textos da IA, a lista de quem está no prazo
// de cada processo, a negativação e a carta.
//
// O sistema NÃO bloqueia, não reduz e não religa ninguém no IXC: ele diz quem
// chegou ao prazo, e a equipe faz. Quando a situação muda no IXC, o cliente sai
// da lista sozinho.
//
// Aqui nada é lido nem gravado. Quem tem banco é o api/atendimento.js.
// ============================================================================
import { diasEntre, somaDias, diaDaSemana, feriadoDoDia, FALA_DE_BLOQUEIO } from './_cobranca.js';

export const ORDEM = ['reducao', 'bloqueio', 'carta', 'rescisao', 'negativacao'];
export const NOMES = { reducao: 'Redução de velocidade', bloqueio: 'Bloqueio da internet', carta: 'Carta de cobrança', rescisao: 'Encerrar o contrato', negativacao: 'Negativação (SPC e Serasa)' };

const inteiro = (v, min, max) => { if (v === '' || v == null) return null; const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
/* O aviso que a equipe manda pelo WhatsApp antes de negativar. Só sai quando alguém
   clica em "Enviar aviso prévio" e confirma, com o texto na frente. */
export const AVISO_NEGATIVAR = '{nome}, este é um aviso antes de negativar. A MoviOn tem {total} em aberto no seu nome, e a fatura mais antiga venceu em {vencimento}, há {dias} dias. Se não for pago em {prazo} dias, seu nome pode ir para o cadastro de devedores ({orgao}). Já pagou? Mande o comprovante por aqui. Quer combinar um jeito de pagar? É só responder. — MoviOn Internet';
const CAMPOS_AVISO = ['nome', 'primeiro_nome', 'total', 'valor', 'vencimento', 'dias', 'prazo', 'orgao'];

export const dataBr = v => { const s = String(v ?? '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : ''; };
const reais = v => { if (v === '' || v == null) return null; const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && n >= 0 && n <= 100000 ? n : null; };

/* Os processos como estão na configuração. O que ainda não foi decidido fica
   desligado e sem prazo: nenhum número é inventado aqui. O bloqueio e a
   negativação aproveitam o que já existia antes desta aba. */
export function processosDe(cfg = {}) {
  const p = (cfg && cfg.processos) || {}, um = k => p[k] || {}, tem = k => !!p[k];
  const bl = um('bloqueio'), ng = um('negativacao'), antigo = inteiro(cfg.bloqueia_em, 1, 365);
  return {
    reducao: { ativo: um('reducao').ativo === true, dias: inteiro(um('reducao').dias, 1, 365) },
    bloqueio: { ativo: tem('bloqueio') ? bl.ativo === true : antigo != null, dias: tem('bloqueio') ? inteiro(bl.dias, 1, 365) : antigo, avisar: inteiro(bl.avisar, 1, 30) ?? 2, poupar: bl.poupar === true },
    carta: { ativo: um('carta').ativo === true, dias: inteiro(um('carta').dias, 1, 365), prazo: inteiro(um('carta').prazo, 1, 60) ?? inteiro(cfg.neg_aviso_dias, 1, 60) ?? 10 },
    rescisao: { ativo: um('rescisao').ativo === true, dias: inteiro(um('rescisao').dias, 1, 730) },
    negativacao: { ativo: tem('negativacao') ? ng.ativo === true : true, dias: inteiro(tem('negativacao') ? ng.dias : cfg.neg_dias_min, 1, 1825) ?? 60, valor: reais(tem('negativacao') ? ng.valor : cfg.neg_valor_min) ?? 50,
      cobrancas: inteiro(tem('negativacao') ? ng.cobrancas : cfg.neg_min_cobrancas, 0, 50) ?? 3, aviso: inteiro(tem('negativacao') ? ng.aviso : cfg.neg_aviso_dias, 0, 60) ?? 10,
      orgao: String((tem('negativacao') ? ng.orgao : cfg.neg_orgao_padrao) || 'Serasa').slice(0, 40), texto: String(ng.texto || '').trim() || AVISO_NEGATIVAR },
  };
}
// o dia do bloqueio que vale para as mensagens: sem bloqueio ligado, ninguém é avisado de bloqueio
export const diaDoBloqueio = cfg => { const b = processosDe(cfg).bloqueio; return b.ativo && b.dias ? b.dias : null; };

/* As regras de envio que a aba também cuida, com os limites de cada uma. */
const ENVIO = {
  hora_inicio: v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : undefined), hora_fim: v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : undefined),
  dias_semana: v => { const l = [...new Set((Array.isArray(v) ? v : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort(); return l.length ? l : undefined; },
  cooldown_dias: v => inteiro(v, 0, 30) ?? undefined, max_por_cliente_mes: v => inteiro(v, 1, 30) ?? undefined, valor_minimo: v => reais(v) ?? undefined,
  limite_diario: v => inteiro(v, 1, 2000) ?? undefined, intervalo_segundos: v => inteiro(v, 1, 120) ?? undefined,
  respeitar_optout: v => v === true, pausar_tudo: v => v === true, ajustar_por_habito: v => v === true, feriados_pausa: v => v === true,
  meta_ativa: v => v === true, meta_tipo: v => (v === 'percentual' ? 'percentual' : 'valor'), meta_valor: v => reais(v) ?? undefined, meta_percentual: v => inteiro(v, 1, 100) ?? undefined,
  empresa_razao: v => String(v ?? '').trim().slice(0, 120), empresa_cnpj: v => String(v ?? '').trim().slice(0, 20), empresa_endereco: v => String(v ?? '').trim().slice(0, 200),
};
const NOME_ENVIO = { hora_inicio: 'a hora de começar', hora_fim: 'a hora de parar', dias_semana: 'os dias da semana', cooldown_dias: 'o intervalo entre mensagens', max_por_cliente_mes: 'o máximo de mensagens por mês', valor_minimo: 'o valor mínimo', limite_diario: 'o limite por dia', intervalo_segundos: 'o intervalo entre envios', meta_valor: 'a meta', meta_percentual: 'a meta em porcentagem' };

/* Recebe o que a tela mandou e a configuração atual. Devolve { erros } ou a
   configuração inteira já atualizada. Só mexe no que conhece: o que outra tela
   gravou (automático ligado, data de início) continua como estava. As chaves
   antigas acompanham, porque outras partes do módulo ainda leem por elas. */
export function aplicarRegras(atual = {}, novo = {}) {
  const erros = [], dados = { ...atual };
  if (novo.processos) {
    // processo que não veio fica como está
    const agora = processosDe(atual), cru = k => novo.processos[k] || agora[k], lido = processosDe({ processos: Object.fromEntries(ORDEM.map(k => [k, cru(k)])) });
    for (const k of ORDEM) {
      if (lido[k].ativo && !lido[k].dias) erros.push(`${NOMES[k]}: diga com quantos dias de atraso.`);
      else if (cru(k).dias !== '' && cru(k).dias != null && lido[k].dias == null) erros.push(`${NOMES[k]}: o número de dias não vale.`);
    }
    const n = lido.negativacao; if (cru('negativacao').dias === '' || cru('negativacao').dias == null) n.dias = agora.negativacao.dias;
    const estranho = (n.texto.match(/\{[^{}]*\}/g) || []).find(c => !CAMPOS_AVISO.includes(c.slice(1, -1)));
    if (estranho) erros.push(`Negativação: o campo ${estranho} não existe. Use ${CAMPOS_AVISO.map(c => `{${c}}`).join(', ')}.`);
    if (!/\{(total|valor)\}/.test(n.texto)) erros.push('Negativação: o aviso precisa dizer o valor. Inclua {total}.');
    if (n.texto.length > 900) erros.push('Negativação: o texto do aviso está comprido demais.');
    const b = lido.bloqueio; if (b.ativo && b.dias && b.avisar >= b.dias) erros.push('Bloqueio: o aviso precisa sair depois do vencimento. Diminua os dias de aviso ou aumente o prazo do bloqueio.');
    // a ordem natural: reduzir antes de bloquear; encerrar e negativar só depois do bloqueio
    const antes = (a, z, frase) => { if (lido[a].ativo && lido[z].ativo && lido[a].dias && lido[z].dias && lido[a].dias >= lido[z].dias) erros.push(frase); };
    antes('reducao', 'bloqueio', 'A redução de velocidade precisa vir antes do bloqueio.'); antes('bloqueio', 'rescisao', 'O contrato só pode ser encerrado depois do bloqueio.');
    dados.processos = lido;
    Object.assign(dados, { bloqueia_em: b.ativo ? b.dias : null, neg_dias_min: n.dias, neg_valor_min: n.valor, neg_min_cobrancas: n.cobrancas, neg_aviso_dias: n.aviso, neg_orgao_padrao: n.orgao });
  }
  for (const [k, f] of Object.entries(ENVIO)) if (novo.envio && k in novo.envio) { const v = f(novo.envio[k]); if (v === undefined) erros.push(`Confira ${NOME_ENVIO[k] || k}.`); else dados[k] = v; }
  if (dados.hora_inicio && dados.hora_fim && dados.hora_inicio >= dados.hora_fim) erros.push('A hora de começar precisa ser antes da hora de parar.');
  return erros.length ? { erros } : { dados };
}

/* O AUTOMÁTICO: ligar, desligar e a data de corte passam pela mesma conferência.
   A tela manda só o que mudou; a que ficou aberta desde antes manda a configuração
   inteira, e dela só conta o que está diferente do que está gravado. As regras de
   envio passam pelos limites de aplicarRegras; o resto só muda na aba Configuração.
   A data de corte decide quem começa a ser cobrado: só vale completa, a até um ano
   de hoje, e quando a tela diz que a pessoa confirmou. */
export const AUTOMATICO = { auto_faturamento: 'Automático: antes de vencer e no dia', auto_recuperacao: 'Automático: depois de vencer', auto_risco: 'Automático: quem tende a atrasar', lembrete_todos: 'Automático: lembrete para quem costuma atrasar',
  modo_score: 'Automático: um jeito para cada score', ia_lembrete: 'Automático: a IA decide quem recebe antes de vencer', auto_negativacao: 'Automático: negativação' };
// dia que existe no calendário (31/02 e ano 0202, de quem ainda está digitando, não)
const diaReal = v => { const s = String(v ?? ''), t = /^20\d{2}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00Z') : null; return !!t && !isNaN(t) && t.toISOString().slice(0, 10) === s; };
export const dataDeCorte = (v, hoje) => diaReal(v) && Math.abs(diasEntre(v, hoje)) <= 366;
export function aplicarAutomatico(atual = {}, novo = {}, { hoje, confirmou = false } = {}) {
  const erros = [], dados = { ...atual }, envio = {}, mudou = Object.entries(novo).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(atual[k] ?? null));
  for (const [k, v] of mudou) {
    if (k === 'recuperacao_desde') {
      if (!confirmou) erros.push('A data de início não mudou: a página está desatualizada. Recarregue (F5) e tente de novo.');
      else if (!dataDeCorte(v, hoje)) erros.push('A data de início precisa ser um dia completo, a até um ano de hoje.');
      else dados[k] = v;
    } else if (k in AUTOMATICO || k === 'pausar_tudo' || k === 'ajustar_por_habito') { if (typeof v === 'boolean') dados[k] = v; else erros.push(`${AUTOMATICO[k] || k}: só pode ficar ligado ou desligado.`); }
    else if (k in ENVIO) envio[k] = v;
    else if (k in atual || k === 'processos' || k === 'bloqueia_em') erros.push('Prazos e processos mudam na aba Configuração.');
    // o que sobra é chave que o banco nunca teve (um padrão da tela antiga): não entra
  }
  // sem data de corte, ligar a cobrança depois do vencimento iria atrás de toda fatura antiga
  if (dados.auto_recuperacao === true && atual.auto_recuperacao !== true && !diaReal(dados.recuperacao_desde)) erros.push('Diga a partir de que vencimento cobrar.');
  if (erros.length) return { erros: [...new Set(erros)] };
  return Object.keys(envio).length ? aplicarRegras(dados, { envio }) : { dados };
}

/* O que mudou, em palavras, para o histórico: [["Bloqueio da internet", "10 dias", "12 dias"], …] */
const sn = v => (v ? 'ligado' : 'desligado'), dd = v => (v == null ? 'sem prazo' : `${v} dia${v === 1 ? '' : 's'}`);
const SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export function oQueMudou(antes = {}, depois = {}) {
  const a = processosDe(antes), d = processosDe(depois), saida = [], poe = (nome, x, y) => { if (String(x) !== String(y)) saida.push([nome, String(x), String(y)]); };
  for (const [k, nome] of Object.entries(AUTOMATICO)) poe(nome, sn(antes[k]), sn(depois[k]));
  poe('Automático: só faturas que vencem a partir de', dataBr(antes.recuperacao_desde) || 'sem data', dataBr(depois.recuperacao_desde) || 'sem data');
  for (const k of ORDEM) { poe(NOMES[k], sn(a[k].ativo), sn(d[k].ativo)); poe(`${NOMES[k]}: prazo`, dd(a[k].dias), dd(d[k].dias)); }
  poe('Bloqueio: avisar antes', dd(a.bloqueio.avisar), dd(d.bloqueio.avisar)); poe('Bloqueio: poupar fim de semana e feriado', sn(a.bloqueio.poupar), sn(d.bloqueio.poupar)); poe('Carta: prazo para pagar', dd(a.carta.prazo), dd(d.carta.prazo));
  poe('Negativação: valor mínimo', 'R$ ' + a.negativacao.valor, 'R$ ' + d.negativacao.valor); poe('Negativação: cobranças antes', a.negativacao.cobrancas, d.negativacao.cobrancas); poe('Negativação: aviso antes', dd(a.negativacao.aviso), dd(d.negativacao.aviso)); poe('Negativação: órgão', a.negativacao.orgao, d.negativacao.orgao);
  poe('Negativação: texto do aviso', a.negativacao.texto, d.negativacao.texto);
  const E = [['hora_inicio', 'Envio: começa'], ['hora_fim', 'Envio: para'], ['cooldown_dias', 'Envio: dias entre mensagens'], ['max_por_cliente_mes', 'Envio: máximo por mês'], ['valor_minimo', 'Envio: valor mínimo'], ['limite_diario', 'Envio: limite por dia'], ['intervalo_segundos', 'Envio: segundos entre mensagens'], ['empresa_razao', 'Empresa: nome'], ['empresa_cnpj', 'Empresa: CNPJ'], ['meta_tipo', 'Meta: em valor ou em porcentagem'], ['meta_valor', 'Meta: valor'], ['meta_percentual', 'Meta: porcentagem'], ['empresa_endereco', 'Empresa: endereço'], ['meta_valor', 'Meta em reais'], ['meta_percentual', 'Meta em %'], ['meta_tipo', 'Tipo de meta']];
  for (const [k, nome] of E) poe(nome, antes[k] ?? '', depois[k] ?? '');
  for (const [k, nome] of [['respeitar_optout', 'Respeitar "não perturbe"'], ['pausar_tudo', 'Tudo pausado'], ['ajustar_por_habito', 'Esperar quem sempre atrasa pouco'], ['feriados_pausa', 'Não enviar em feriado'], ['meta_ativa', 'Acompanhar meta']]) poe(nome, sn(antes[k]), sn(depois[k]));
  const sem = l => (l || []).map(x => SEM[x]).join(', '); poe('Envio: dias da semana', sem(antes.dias_semana), sem(depois.dias_semana));
  return saida;
}

/* Dá para bloquear neste dia? Com "poupar" ligado, não na sexta, no fim de
   semana, no feriado nem na véspera: quem paga nesse dia ficaria sem internet
   até o próximo dia útil. */
export function podeBloquear(iso, poupar, feriados = []) {
  if (!poupar) return true;
  return ![0, 5, 6].includes(diaDaSemana(iso)) && !feriadoDoDia(iso, feriados) && !feriadoDoDia(somaDias(iso, 1), feriados);
}
export function diaDeBloquear(vencimento, p, feriados = []) {
  let d = somaDias(vencimento, p.bloqueio.dias);
  for (let i = 0; i < 15 && !podeBloquear(d, p.bloqueio.poupar, feriados); i++) d = somaDias(d, 1);
  return d;
}

/* QUEM ESTÁ NO PRAZO DE CADA PROCESSO
     contratos:  linhas de clientes_contratos (só os ativos entram)
     vencidas:   títulos em aberto que já venceram [{id, cliente, contrato, vencimento, aberto}]
     nomes:      Map cliente → nome
     avisados:   Map fatura → quando saiu o aviso que fala de bloqueio (ou a carta)
     feitos:     Map "processo|contrato|fatura" → registro do que a equipe marcou
     tratos:     Map cliente → {combinado_ate}
   Cada contrato aparece uma vez, no processo mais adiantado que já venceu, pela
   fatura mais antiga. "religar": quem está bloqueado sem nenhuma fatura vencida.
   Ficam de fora de tudo: a dívida menor que o valor mínimo da cobrança (ninguém é
   bloqueado por centavos) e a fatura com mais de 5 anos, que nem pode ir para o
   SPC ou a Serasa (CDC, art. 43, § 1º). Essas saem em "antigas", só para saber. */
export const cincoAnosAntes = iso => `${Number(iso.slice(0, 4)) - 5}${iso.slice(4).replace('-02-29', '-02-28')}`;
/* O QUE CONTA COMO COBRANÇA ANTES DE NEGATIVAR
   Só mensagem mandada DEPOIS do vencimento de uma fatura que continua em aberto. O
   lembrete de antes não é cobrança, e a cobrança de uma fatura que já foi paga não
   prova nada sobre a de agora. Sem isto, quem só tinha recebido lembretes aparecia
   para negativar.
     vencidas: Map fatura → vencimento (as em aberto) · dia: envio → o dia dele aqui */
export function cobrancasQueContam(envios, vencidas, dia) {
  return (envios || []).filter(x => { const v = vencidas.get(String(x.fatura_id)); return !!v && !/_negativacao$/.test(String(x.etapa_id || '')) && dia(x) > String(v).slice(0, 10); });
}
export function filaDosProcessos({ contratos, vencidas, nomes, avisados, feitos, tratos, cfg, feriados = [], hoje, cobrancas = new Map(), negativados = new Set(), tratadas = null, movimento = null, dias = 7 }) {
  const p = processosDe(cfg), porCtr = new Map(), ativos = (contratos || []).filter(c => c.status_contrato === 'A');
  const minimo = Number(cfg.valor_minimo ?? 0) || 0, limite = cincoAnosAntes(hoje), velhas = new Map(), somaDe = l => Math.round(l.reduce((s, x) => s + Number(x.aberto), 0) * 100) / 100;
  const doCliente = new Map(); for (const c of ativos) { const k = String(c.ixc_cliente_id); doCliente.set(k, (doCliente.get(k) || 0) + 1); }
  for (const f of vencidas || []) {
    // título sem contrato vai para o contrato do cliente, se ele só tem um
    let k = String(f.contrato || ''); if (!k) { const l = ativos.filter(c => String(c.ixc_cliente_id) === String(f.cliente)); if (l.length === 1) k = String(l[0].ixc_id); }
    if (!k || !(f.aberto > 0) || !(diasEntre(f.vencimento, hoje) > 0)) continue;
    const m = f.vencimento < limite ? velhas : porCtr; if (!m.has(k)) m.set(k, []); m.get(k).push(f);
  }
  /* Bloqueado e sem dívida para cobrar: ou pagou há pouco (e falta religar), ou o contrato
     está parado (nunca teve fatura, ou a equipe cancelou as faturas). movimento: contrato →
     { pagou, cancelou }, as últimas datas. Sem saber, fica em religar, como sempre foi. */
  const pagouHaPouco = id => { const m = movimento.get(id) || {}; return !!m.pagou && diasEntre(m.pagou, hoje) <= 60 && !(m.cancelou && m.cancelou > m.pagou); };
  const hojeL = { religar: [], parado: [], reducao: [], bloqueio: [], carta: [], rescisao: [], negativacao: [] }, proximos = [], antigas = [];
  for (const c of ativos) {
    const id = String(c.ixc_id), cli = String(c.ixc_cliente_id), l = (porCtr.get(id) || []).sort((a, b) => (a.vencimento < b.vencimento ? -1 : 1)), acesso = String(c.status_acesso || '');
    const bloqueado = /^C[AM]$/.test(acesso), reduzido = acesso === 'FA', trato = (tratos && tratos.get(cli)) || {}, base = { contrato: id, cliente: cli, nome: (nomes && nomes.get(cli)) || 'cliente', plano: c.plano || null, varios: doCliente.get(cli) > 1 };
    const total = somaDe(l), v = velhas.get(id); if (v) antigas.push({ ...base, dias: null, fatura: null, vencimento: v.map(x => x.vencimento).sort()[0], total: somaDe(v), n: v.length });
    if (!l.length || total < minimo) { if (bloqueado) hojeL[!movimento || pagouHaPouco(id) ? 'religar' : 'parado'].push({ ...base, dias: null, fatura: null, vencimento: null, total, n: l.length, antiga: !!v, pagou: (movimento && (movimento.get(id) || {}).pagou) || null }); continue; }
    const f = l[0], atraso = diasEntre(f.vencimento, hoje), item = { ...base, fatura: String(f.id), vencimento: f.vencimento, dias: atraso, total, n: l.length, faturas: l.map(x => ({ id: String(x.id), vencimento: x.vencimento, aberto: Number(x.aberto) })) };
    const combinou = trato.combinado_ate && String(trato.combinado_ate).slice(0, 10) >= hoje ? String(trato.combinado_ate).slice(0, 10) : null;
    const feito = k => !!(feitos && feitos.get(`${k}|${id}|${f.id}`)), chegou = k => p[k].ativo && p[k].dias && atraso >= p[k].dias;
    if (combinou) continue;                                   // combinou pagar: nenhum processo anda até a data
    const avisado = (avisados && avisados.get(String(f.id))) || null;
    // negativação e encerramento andam junto com o resto; a carta também
    if (chegou('negativacao') && total >= p.negativacao.valor && (cobrancas.get(cli) || 0) >= p.negativacao.cobrancas && !negativados.has(cli) && !(tratadas && (tratadas.get(cli) || new Set()).has(String(f.id)))) hojeL.negativacao.push(item);
    if (chegou('carta') && !feito('carta')) hojeL.carta.push(item);
    if (chegou('rescisao') && !feito('rescisao')) hojeL.rescisao.push({ ...item, bloqueado });
    if (p.bloqueio.ativo && p.bloqueio.dias && !bloqueado) {
      const dia = diaDeBloquear(f.vencimento, p, feriados);
      if (dia <= hoje) { if (podeBloquear(hoje, p.bloqueio.poupar, feriados)) hojeL.bloqueio.push({ ...item, avisado }); else proximos.push({ ...item, processo: 'bloqueio', dia: proximoLivre(hoje, p, feriados), avisado }); continue; }
      if (diasEntre(hoje, dia) <= dias) proximos.push({ ...item, processo: 'bloqueio', dia, avisado });
    }
    if (chegou('reducao') && !bloqueado && !reduzido) hojeL.reducao.push(item);
    else if (p.reducao.ativo && p.reducao.dias && !bloqueado && !reduzido && p.reducao.dias - atraso > 0 && p.reducao.dias - atraso <= dias) proximos.push({ ...item, processo: 'reducao', dia: somaDias(f.vencimento, p.reducao.dias) });
  }
  const ordem = (a, b) => (b.dias || 0) - (a.dias || 0) || a.nome.localeCompare(b.nome);
  for (const k of Object.keys(hojeL)) hojeL[k].sort(ordem); proximos.sort((a, b) => (a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : ordem(a, b)));
  return { hoje: hojeL, proximos, antigas: antigas.sort((a, b) => a.nome.localeCompare(b.nome)) };
}
function proximoLivre(iso, p, feriados) { let d = somaDias(iso, 1); for (let i = 0; i < 15 && !podeBloquear(d, p.bloqueio.poupar, feriados); i++) d = somaDias(d, 1); return d; }

/* A configuração confere com o resto? Devolve avisos: { nivel: 'ruim'|'atencao'|'ok', processo, texto }.
     textos: os aprovados [{faixa, dias, situacao, texto}] · modos: [{faixa, passos}] */
export const GRUPO = { 1: 'Paga em dia', 2: 'Às vezes esquece', 3: 'Costuma atrasar', 4: 'Risco alto' };
export function conferirRegras(cfg, { textos = [], modos = [] } = {}) {
  const p = processosDe(cfg), avisos = [], diz = (nivel, processo, texto) => avisos.push({ nivel, processo, texto });
  if (p.bloqueio.ativo && p.bloqueio.dias) {
    const semAviso = [], tarde = [], quando = [];
    for (const m of modos) {
      const passos = new Set((m.passos || []).map(x => Number(x.dias))), dias = textos.filter(t => Number(t.faixa) === Number(m.faixa) && t.situacao !== 'bloqueado' && passos.has(Number(t.dias)) && FALA_DE_BLOQUEIO.test(t.texto)).map(t => Number(t.dias));
      if (!dias.length) { semAviso.push(GRUPO[m.faixa]); continue; }
      const d = Math.max(...dias); quando.push(d); if (d > p.bloqueio.dias - p.bloqueio.avisar) tarde.push(`${GRUPO[m.faixa]} (${d}º dia)`);
    }
    if (cfg.modo_score === true && semAviso.length) diz('ruim', 'bloqueio', `Nenhuma mensagem avisa do bloqueio para: ${semAviso.join(', ')}.`);
    if (tarde.length) diz('atencao', 'bloqueio', `O aviso de bloqueio sai tarde para: ${tarde.join(', ')}. Com o bloqueio no ${p.bloqueio.dias}º dia, ele devia sair até o ${p.bloqueio.dias - p.bloqueio.avisar}º.`);
    else if (quando.length && !semAviso.length) { const a = Math.min(...quando), z = Math.max(...quando); diz('ok', 'bloqueio', `O aviso de bloqueio sai no ${a}º ${a === z ? '' : `ou no ${z}º `}dia de atraso, antes do bloqueio no ${p.bloqueio.dias}º.`); }
  }
  const falta = [['empresa_razao', 'o nome da empresa'], ['empresa_cnpj', 'o CNPJ'], ['empresa_endereco', 'o endereço']].filter(([k]) => !String(cfg[k] || '').trim()).map(x => x[1]);
  if (falta.length && (p.carta.ativo || p.negativacao.ativo)) diz('atencao', 'empresa', `Falta preencher ${falta.join(', ').replace(/, ([^,]*)$/, ' e $1')}. Sem isso a carta não é gerada.`);
  // reduzir sem avisar pega o cliente de surpresa
  if (p.reducao.ativo && p.reducao.dias && !textos.some(t => t.situacao !== 'bloqueado' && Number(t.dias) > 0 && Number(t.dias) < p.reducao.dias && /velocidade|mais lenta|reduzid/i.test(t.texto))) diz('atencao', 'reducao', `Nenhuma mensagem avisa, antes do ${p.reducao.dias}º dia, que a velocidade vai ser reduzida. Escreva uma na aba Régua.`);
  if (p.negativacao.ativo && p.rescisao.ativo && p.rescisao.dias && p.negativacao.dias < p.rescisao.dias) diz('atencao', 'negativacao', 'A negativação está antes do encerramento do contrato. Veja o que a Anatel diz sobre a ordem.');
  if (p.negativacao.ativo && p.negativacao.cobrancas < 1) diz('ruim', 'negativacao', 'Negativar sem nenhuma cobrança antes deixa a empresa sem prova de que avisou.');
  return avisos;
}

/* O QUE A LEI DIZ, por processo. Texto simples, com a fonte e o dia em que foi
   conferida. `vale`: 'sempre' (vale para a MoviOn), 'referencia' (obrigatório só
   para quem tem mais de 5 mil acessos), 'cuidado' (não cita internet ou ainda
   não foi conferido na fonte oficial). */
const RGC = 'https://informacoes.anatel.gov.br/legislacao/resolucoes/2023/1900-resolucao-765', CDC = 'https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm', RN = 'https://www.normasbrasil.com.br/norma/lei-10844-2021-rn_408285.html',
  T1315 = 'https://processo.stj.jus.br/repetitivos/temas_repetitivos/pesquisa.jsp?novaConsulta=true&tipo_pesquisa=T&cod_tema_inicial=1315&cod_tema_final=1315', SUM = 'https://scon.stj.jus.br/SCON/sumstj/doc.jsp?livre=%22359%22.num.&b=SUMU';
const ANATEL = n => `Anatel, Resolução 765/2023, ${n}`, DEFESA = n => `Código de Defesa do Consumidor, ${n}`;
export const CONFERIDO_EM = '30/12/2026';
export const LEI = {
  geral: [
    { vale: 'sempre', fonte: ANATEL('art. 90, § 5º'), url: RGC, texto: 'Provedor com até 5 mil acessos não é obrigado a seguir os prazos de suspensão da Anatel. Vale o prazo escrito no contrato do cliente e o Código de Defesa do Consumidor.' },
    { vale: 'sempre', fonte: DEFESA('art. 42'), url: CDC, texto: 'Na cobrança, o cliente não pode ser exposto ao ridículo nem sofrer constrangimento ou ameaça. A lei não fixa horário para cobrar, mas a cobrança não pode atrapalhar o trabalho, o descanso ou o lazer (art. 71).' },
    { vale: 'sempre', fonte: DEFESA('art. 52, § 1º'), url: CDC, texto: 'A multa por atraso é de no máximo 2% da fatura.' },
    { vale: 'referencia', fonte: ANATEL('art. 78, § 1º'), url: RGC, texto: 'Os juros por atraso são de no máximo 1% ao mês, contados por dia, mais a correção.' },
  ],
  reducao: [
    { vale: 'referencia', fonte: ANATEL('art. 72'), url: RGC, texto: 'Para internet, reduzir a velocidade antes não é obrigatório: o serviço pode ser suspenso de uma vez, depois do aviso.' },
  ],
  bloqueio: [
    { vale: 'referencia', fonte: ANATEL('art. 70'), url: RGC, texto: 'Quem tem mais de 5 mil acessos só pode suspender 15 dias depois de avisar do débito.' },
    { vale: 'referencia', fonte: ANATEL('art. 71'), url: RGC, texto: 'O aviso completo diz: o motivo, o valor e o mês da fatura, os prazos de bloqueio e de encerramento, que o débito pode ir para SPC ou Serasa, e em quanto tempo a internet volta depois do pagamento.' },
    { vale: 'referencia', fonte: ANATEL('art. 78'), url: RGC, texto: 'Pagou, a internet volta em até 1 dia, sem cobrar pela religação.' },
    { vale: 'cuidado', fonte: 'Lei estadual do RN 10.844/2021', url: RN, texto: 'Proíbe cortar água, luz, gás e telefone da sexta às 16h até domingo, em feriado e na véspera a partir das 16h. Não cita internet. Seguir mesmo assim é o caminho mais seguro.' },
  ],
  carta: [
    { vale: 'sempre', fonte: DEFESA('art. 42-A'), url: CDC, texto: 'Todo documento de cobrança precisa ter o nome, o endereço e o CNPJ da empresa.' },
  ],
  rescisao: [
    { vale: 'referencia', fonte: ANATEL('art. 73'), url: RGC, texto: 'O contrato pode ser encerrado depois de 60 dias de suspensão, com outro aviso antes.' },
    { vale: 'referencia', fonte: ANATEL('art. 76'), url: RGC, texto: 'Encerrou, o comprovante vai para o cliente em até 7 dias.' },
  ],
  negativacao: [
    { vale: 'sempre', fonte: DEFESA('art. 43, § 2º'), url: CDC, texto: 'O cliente tem de ser avisado por escrito antes de o nome entrar no cadastro.' },
    { vale: 'sempre', fonte: 'STJ, Tema 1.315', url: T1315, texto: 'O aviso pode ser eletrônico, desde que dê para provar que foi enviado e entregue.' },
    { vale: 'sempre', fonte: 'STJ, Súmula 359', url: SUM, texto: 'Quem manda esse aviso é o SPC ou a Serasa. A carta da MoviOn vem antes e serve de prova de que a empresa cobrou.' },
    { vale: 'referencia', fonte: ANATEL('arts. 71 e 76'), url: RGC, texto: 'O registro no SPC ou na Serasa vem depois do encerramento do contrato.' },
    { vale: 'referencia', fonte: ANATEL('art. 79'), url: RGC, texto: 'Pagou, a empresa pede a baixa do nome em até 5 dias, mesmo que o cliente não peça.' },
    { vale: 'sempre', fonte: DEFESA('art. 43, § 1º'), url: CDC, texto: 'O nome pode ficar no cadastro por no máximo 5 anos. Fatura mais velha que isso não entra na lista.' },
  ],
};
