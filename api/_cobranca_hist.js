// ============================================================================
// O HISTÓRICO DA COBRANÇA: o que mudou, como estava e como ficou (só as contas)
// ----------------------------------------------------------------------------
// Cada função compara o que está gravado com o que vai ser gravado e devolve
// [[nome, antes, depois], …] em palavras, para a lista no fim da aba Configuração
// (antes = null: é só um aviso, sem "de … para …"). Nada mudou: lista vazia. As
// regras e o Automático ficam no oQueMudou de api/_cobranca_regras.js.
//
// Aqui nada é lido nem gravado. Quem grava é o api/atendimento.js, sempre por
// mudarCobranca: o registro entra antes da mudança, e sem ele nada muda.
// ============================================================================
import { rotuloDoPasso } from './_cobranca.js';
import { GRUPO, NOMES, dataBr } from './_cobranca_regras.js';

const SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const vazio = v => v == null || v === '' || (Array.isArray(v) && !v.length);
const txt = v => (vazio(v) ? '' : String(v)), num = v => (vazio(v) ? '' : String(Number(v)));
const dinheiro = v => (vazio(v) ? '' : 'R$ ' + Number(v).toFixed(2).replace('.', ',')), sn = v => (v === true ? 'sim' : 'não');
const lista = v => (vazio(v) ? '' : [...v].map(String).join(', ')), hm = v => txt(v).slice(0, 5);
// data e hora no relógio daqui: "30/12/2026 às 17:46"
const quando = v => { const d = new Date(v); return vazio(v) || isNaN(d) ? '' : d.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' às'); };
const passo = d => rotuloDoPasso(Number(d) || 0).replace(/^No/, 'no');
/* Compara campo a campo pelo que a pessoa lê: 9:00 e 09:00:00 são a mesma hora. */
const comparar = (campos, a, d, nome) => campos.map(([k, rot, f]) => [`${nome}${rot ? `: ${rot}` : ''}`, f(a[k]), f(d[k])]).filter(([, x, y]) => x !== y);

/* ---------- a régua única ---------- */
const TRILHA = { faturamento: 'Faturamento', risco: 'Risco', recuperacao: 'Recuperação', negativacao: 'Negativação' };
const REGUA = [['ativo', '', v => (v === false ? 'desligada' : 'ligada')], ['nome', 'nome', txt], ['dias', 'dia', passo], ['trilha', 'parte da cobrança', v => TRILHA[v] || 'Recuperação'],
  ['tpl', 'texto', txt], ['tpl_bloqueado', 'texto para quem está bloqueado', txt], ['anexar_boleto', 'manda o boleto', sn], ['anexar_pix', 'manda o Pix', sn],
  ['valor_min', 'valor mínimo', dinheiro], ['valor_max', 'valor máximo', dinheiro], ['grupos', 'só para', lista], ['risco_min', 'score mínimo', num], ['risco_max', 'score máximo', num],
  ['hora_inicio', 'começa', hm], ['hora_fim', 'para', hm], ['dias_semana', 'dias da semana', v => (vazio(v) ? '' : v.map(x => SEM[x]).join(', '))], ['canal', 'canal', v => txt(v) || 'whatsapp'],
  ['cor', 'cor', v => txt(v).toLowerCase()], ['observacao', 'observação', txt]];
const etapaToda = e => `${passo(e.dias)}, ${e.ativo === false ? 'desligada' : 'ligada'}. Texto: ${txt(e.tpl)}${txt(e.tpl_bloqueado) ? ` Texto para quem está bloqueado: ${e.tpl_bloqueado}` : ''}`;
export function mudouNaRegua(antes, depois) {
  const era = new Map((antes || []).map(e => [String(e.etapa_id), e])), fica = new Set(depois.map(e => String(e.etapa_id)));
  return [
    ...(antes || []).filter(e => !fica.has(String(e.etapa_id))).map(e => [`Régua, etapa "${e.nome}"`, etapaToda(e), 'apagada']),
    ...depois.flatMap(e => { const a = era.get(String(e.etapa_id)); return a ? comparar(REGUA, a, e, `Régua, etapa "${a.nome}"`) : [[`Régua, etapa "${e.nome}"`, 'não existia', etapaToda(e)]]; }),
  ];
}

/* ---------- os modos por score e os textos deles ---------- */
const avisos = l => (l || []).map(x => `${passo(x.dias)}${x.boleto ? ' com boleto' : ''}${x.pix === false ? ' sem Pix' : ''}`).join('; ') || 'nenhum';
export const mudouNoModo = (antes, depois) => comparar([['passos', 'quando avisa', avisos], ['intervalo_dias', 'dias entre mensagens', num], ['max_mes', 'máximo de mensagens em 30 dias', num]], antes || {}, depois, `Grupo "${GRUPO[depois.faixa]}"`);

const SITUACAO = { aprovado: 'em uso', recusado: 'recusado', rascunho: 'rascunho' };
const qualTexto = t => `Texto${t.id ? ' ' + t.id : ''} do grupo "${GRUPO[t.faixa]}", ${passo(t.dias)}${t.situacao === 'bloqueado' ? ', para quem está bloqueado' : ''}`;
// antes: as linhas gravadas; muda: o que vai mudar em cada uma
export const mudouNosTextos = (antes, muda) => (antes || []).flatMap(t => { const d = { ...t, ...muda };
  return comparar([['status', '', v => SITUACAO[v] || 'não existia'], ['texto', 'o que diz', txt], ['dias', 'dia', passo], ['faixa', 'grupo', v => GRUPO[v] || ''], ['situacao', 'para quem', v => (v === 'bloqueado' ? 'quem está bloqueado' : 'todos')]], t, d, qualTexto(t)); });
export const textoNovo = t => [[qualTexto(t), 'não existia', txt(t.texto)]];
export const rascunhosDaIa = (faixa, n) => (n ? [[`Textos do grupo "${GRUPO[faixa]}"`, null, `a IA escreveu ${n} rascunho${n === 1 ? '' : 's'}, esperando o seu ok`]] : []);

/* ---------- o que foi combinado com um cliente ---------- */
const COMO = v => (vazio(v) ? 'conforme o score' : Number(v) === 0 ? 'sem aviso automático' : `como "${GRUPO[v]}"`);
export const mudouNoCliente = (antes, depois, nome) => comparar([['modo', 'como cobrar', COMO], ['combinado_ate', 'combinou pagar até', dataBr], ['obs', 'observação', txt]], antes || {}, depois, `Cliente ${nome ? `${nome} ` : ''}(código ${depois.cliente_ixc_id})`);

// o telefone que também está em outro cadastro: a equipe disse de quem é
export const mudouNoFone = (id, nome, era, fica) => (era === fica ? [] : [[`Cliente ${nome ? `${nome} ` : ''}(código ${id}): telefone que também está em outro cadastro`, era ? 'confirmado como dele' : 'sem confirmar', fica ? 'confirmado como dele' : 'sem confirmar']]);

/* ---------- "não perturbe" ---------- */
export function mudouNoNaoPerturbe(fone, antes, depois) {
  if (antes && depois && txt(antes.motivo) === txt(depois.motivo)) return [];
  const diz = o => (!o ? 'fora da lista' : `na lista${o.criado_em ? ` desde ${quando(o.criado_em)}` : ''}${txt(o.motivo) ? `, motivo: ${o.motivo}` : ', sem motivo escrito'}`);
  return antes || depois ? [[`Não perturbe, número ${fone}`, diz(antes), diz(depois)]] : [];
}

/* ---------- negativação e processos ---------- */
const NEG = { elegivel: 'candidato', avisado: 'avisado', negativado: 'negativado', baixado: 'nome retirado do órgão', descartado: 'descartado' };
const CAMPOS_NEG = [['status', 'situação', v => NEG[v] || txt(v)], ['orgao', 'órgão', txt], ['avisado_em', 'avisado em', quando], ['negativado_em', 'negativado em', quando], ['baixado_em', 'nome retirado em', quando], ['carta_gerada_em', 'carta gerada em', quando],
  ['valor_total', 'valor', dinheiro], ['dias_atraso', 'dias de atraso', num], ['faturas', 'faturas', lista], ['fatura_geradora', 'fatura que gerou', txt], ['venc_geradora', 'vencimento dela', dataBr], ['valor_geradora', 'valor dela', dinheiro],
  ['em_fidelidade', 'em fidelidade', sn], ['multa_estimada', 'multa estimada', dinheiro], ['pago_em', 'pago em', dataBr], ['contato_fone', 'telefone', txt], ['observacao', 'observação', txt]];
export function mudouNaNegativacao(antes, depois) {
  const nome = `Negativação de ${txt(depois.cliente_nome) || 'cliente'} (código ${depois.cliente_ixc_id})`;
  // `depois` só traz o que vai ser gravado: o que não vem fica como estava
  if (antes) return comparar(CAMPOS_NEG, antes, { ...antes, ...depois }, nome);
  return [[nome, 'sem registro', `${NEG[depois.status] || depois.status}. Valor: ${dinheiro(depois.valor_total) || 'não informado'}. Faturas: ${lista(depois.faturas) || 'não informadas'}`]];
}
export const mudouNoProcesso = ({ processo, contrato, fatura }, antes, feito) => (!!antes === feito ? []
  : [[`${NOMES[processo]}, contrato ${contrato}, fatura ${fatura}`, antes ? `feito em ${quando(antes.feito_em)}${antes.feito_por_nome ? ` por ${antes.feito_por_nome}` : ''}` : 'por fazer', feito ? 'feito' : 'por fazer']]);
