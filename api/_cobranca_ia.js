// ============================================================================
// TEXTOS DA COBRANÇA ESCRITOS PELA IA (Groq)
// ----------------------------------------------------------------------------
// A IA escreve UMA VEZ os textos de cada modo de cobrança (api/_score.js) e uma
// pessoa aprova na tela. Não escreve a cada mensagem: a conta da Groq tem 100
// pedidos por dia, divididos com o robô do WhatsApp, e a lista do que vai sair
// deixaria de ser o que sai.
//
// Nenhum dado de cliente vai para a IA: só a descrição do modo e os campos
// {primeiro_nome}, {valor}, {vencimento} e {dias}, preenchidos aqui na hora de
// enviar. O que ela devolve passa por conferirTexto antes de virar rascunho.
// ============================================================================
import { groqChat } from './_groq.js';
import { FAIXAS } from './_score.js';

export const CAMPOS = ['primeiro_nome', 'valor', 'vencimento', 'dias'];
export const ASSINATURA = '— MoviOn Internet';
const JA_PAGOU = 'Se já pagou, desconsidere.';

// o que muda de um modo para o outro, em palavras para a IA
const JEITO = {
  1: 'Cliente que PAGA EM DIA. Quase nunca atrasa; quando atrasa, foi esquecimento. Tom leve, de quem confia e agradece. Nunca soe como cobrança. Mensagens bem curtas. Pode usar um emoji simpático por mensagem.',
  2: 'Cliente que ÀS VEZES ESQUECE. Paga, mas passa alguns dias da data. Tom amigável e prático: lembrar e facilitar. Pode usar um emoji por mensagem.',
  3: 'Cliente que COSTUMA ATRASAR cerca de uma semana quase todo mês. Tom direto e educado, sem rodeio: diz a situação, mostra que o Pix resolve em um minuto e que pagar logo evita ficar sem internet. Sem emoji.',
  4: 'Cliente de RISCO ALTO: atrasa muito e às vezes passa de um mês. Tom firme, sério e respeitoso. Frases curtas. Nas mensagens depois do vencimento, convide a responder para combinar uma saída antes de acumular. Sem emoji.',
};
const PASSO = d => (d < 0 ? `${-d} dia(s) ANTES do vencimento` : d === 0 ? 'NO DIA do vencimento' : `${d} dia(s) DEPOIS do vencimento, sem pagar`);

export function pedidoParaIa({ faixa, passos, previsao = null, bloqueiaEm = null, evitar = [] }) {
  const f = ((previsao && previsao.faixas) || []).find(x => x.faixa === faixa), depois = passos.filter(p => p.dias > 0);
  const bloqueio = Number(bloqueiaEm) > 0
    ? `A internet costuma ser bloqueada com ${bloqueiaEm} dias de atraso. Só fale em bloqueio nas mensagens a partir de ${Math.max(1, bloqueiaEm - 3)} dias depois do vencimento, sem dizer em quantos dias.`
    : 'Só fale em bloqueio da internet nas mensagens a partir de 5 dias depois do vencimento, sempre como possibilidade ("pode ser bloqueada"), sem dizer data.';
  return [
    { role: 'system', content: `Você escreve mensagens de WhatsApp para os clientes da MoviOn, um provedor de internet do interior do Rio Grande do Norte. Escreve em português do Brasil simples, como uma pessoa da empresa falaria: frases curtas, sem palavra difícil, sem parecer robô.

REGRAS (todas valem para toda mensagem)
1. De uma a três frases, entre 80 e 300 caracteres.
2. Use os campos exatamente assim, com chaves: {primeiro_nome}, {valor}, {vencimento}, {dias}. {valor} já vem com "R$". {vencimento} é a data. {dias} é só o número de dias de atraso.
3. Toda mensagem tem {primeiro_nome} e {valor}. Antes do vencimento e no dia, use também {vencimento}. Depois do vencimento, use {dias} ou {vencimento}.
4. NÃO escreva nenhum número, data, valor, telefone ou link por conta própria.
5. NÃO prometa desconto, parcelamento, prazo, perdão nem desbloqueio. Pode convidar a responder para conversar.
6. NÃO ameace e NÃO fale em negativação, SPC, Serasa, protesto, justiça, advogado, juros, multa nem cancelamento.
7. ${bloqueio}
8. Logo depois de cada mensagem o sistema envia sozinho o QR Code e o código do Pix. Pode dizer que o Pix vem em seguida. Não peça para o cliente pedir o código.
9. NÃO assine e NÃO escreva "se já pagou, desconsidere": o sistema acrescenta.
10. Evite: "prezado", "identificamos", "regularize", "débito", "inadimplência", "pendência financeira", "gentilmente", "informamos".
11. Cada mensagem é diferente das outras: comece de outro jeito, use outra ideia. Elas chegam uma depois da outra para a mesma pessoa.

Responda SOMENTE com JSON válido, sem comentário.` },
    { role: 'user', content: `PERFIL: ${JEITO[faixa]}${f && f.d3 != null ? `\nNo histórico, de cada 100 faturas deste perfil, ${f.d3} passaram de 3 dias de atraso e ${f.d7} passaram de 7.` : ''}

Escreva uma mensagem para cada momento:
${passos.map(p => `- "dias": ${p.dias} → ${PASSO(p.dias)}${p.boleto ? ' (vai junto o boleto em PDF)' : ''}`).join('\n')}
${depois.length ? `
E, para quem JÁ ESTÁ COM A INTERNET BLOQUEADA por falta de pagamento, escreva outra para cada um destes momentos. Nela diga que a internet está bloqueada (use a palavra "bloqueada") e que pagar é o caminho para voltar; nunca diga "para evitar o bloqueio":
${depois.map(p => `- "dias": ${p.dias} → ${PASSO(p.dias)}`).join('\n')}
` : ''}${evitar.length ? `\nJá existem estes textos. Escreva outros, com ideias diferentes:\n${evitar.slice(0, 14).map(t => '- ' + t).join('\n')}\n` : ''}
Formato: {"mensagens":[{"dias":${passos[0].dias},"texto":"..."}],"bloqueado":[{"dias":${depois.length ? depois[0].dias : 0},"texto":"..."}]}` },
  ];
}

const PROIBIDAS = /\b(spc|serasa|negativa\w*|protest\w*|judicia\w*|justi[çc]a|advogad\w*|processo|cart[óo]rio|pol[íi]cia|calote\w*|devedor\w*|inadimpl\w*|juros|multa|cancela\w*|desconto\w*|gr[áa]tis|parcel\w*|promo[çc]\w*|garant\w*)\b/i;
/* O texto pode ir para um cliente? Devolve a lista do que está errado (vazia = pode). */
export function conferirTexto(texto, { dias, situacao = 'normal' }) {
  const t = String(texto || '').trim(), erros = [], tem = c => t.includes(`{${c}}`), semCampos = t.replace(/\{[^{}]*\}/g, '');
  if (t.length < 60) erros.push('curto demais'); if (t.length > 420) erros.push('comprido demais');
  const estranhos = (t.match(/\{[^{}]*\}/g) || []).filter(c => !CAMPOS.includes(c.slice(1, -1))); if (estranhos.length) erros.push('campo que não existe: ' + estranhos[0]);
  if (/[{}]/.test(semCampos)) erros.push('chave solta');
  if (!tem('primeiro_nome')) erros.push('sem o nome'); if (!tem('valor')) erros.push('sem o valor');
  if (dias <= 0 && !tem('vencimento')) erros.push('sem o vencimento'); if (dias > 0 && !tem('dias') && !tem('vencimento')) erros.push('sem os dias nem o vencimento');
  if (dias <= 0 && tem('dias')) erros.push('dias de atraso antes de vencer');
  if (/\d/.test(semCampos.replace(/[\u20e3\ufe0f]/g, ''))) erros.push('número escrito à mão');
  if (/https?:|www\.|\.com\b|@/i.test(t)) erros.push('link ou e-mail');
  const p = t.match(PROIBIDAS); if (p) erros.push('palavra que não pode: ' + p[0].toLowerCase());
  if (dias < 0 && /venceu|atras|em aberto h[áa]|vencida/i.test(semCampos)) erros.push('fala em atraso antes de vencer');
  if (dias < 0 && /\bhoje\b/i.test(semCampos)) erros.push('diz "hoje" antes do dia');
  if (dias === 0 && !/\bhoje\b/i.test(semCampos)) erros.push('não diz que vence hoje');
  if (dias > 0 && /vence (hoje|amanh)/i.test(semCampos)) erros.push('diz que ainda vai vencer');
  if (situacao === 'bloqueado') { if (!/bloquead/i.test(t)) erros.push('não diz que está bloqueada'); if (/evit\w* (o|que|um|ficar)[^.!?]*bloque|pode ser bloquead|para n[ãa]o (ser )?bloque/i.test(t)) erros.push('fala em evitar o bloqueio'); }
  else if (dias <= 0 && /bloque/i.test(t)) erros.push('fala em bloqueio cedo demais');
  if (/[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{5,}/.test(semCampos.replace(/MoviO[nN]|MOVION/g, ''))) erros.push('palavra gritada em maiúsculas');
  return erros;
}
// como vai para o cliente: com o "se já pagou" e a assinatura
export function acabamento(texto, dias) {
  const t = String(texto || '').replace(/\s+/g, ' ').replace(/\s*[—–-]\s*(a\s+)?(equipe\s+)?MoviOn( Internet)?\.?\s*$/i, '').replace(/se j[áa] (pagou|efetuou)[^.!]*[.!]\s*/ig, '').trim();
  return `${/[.!?…]$|\p{Extended_Pictographic}\uFE0F?$/u.test(t) ? t : t + '.'} ${dias > 0 ? JA_PAGOU + ' ' : ''}${ASSINATURA}`;
}
export function lerResposta(bruto) {
  const s = String(bruto || ''), i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i) return null;
  try { const d = JSON.parse(s.slice(i, j + 1)); const l = x => (Array.isArray(x) ? x : []).filter(m => m && Number.isInteger(Number(m.dias)) && typeof m.texto === 'string').map(m => ({ dias: Number(m.dias), texto: m.texto.trim() })); return { normal: l(d.mensagens), bloqueado: l(d.bloqueado) }; } catch { return null; }
}

/* Escreve os textos de um modo. Volta os que podem ser usados e o que foi
   recusado, com o motivo. Não grava nada. */
export async function escreverTextos({ faixa, passos, previsao, bloqueiaEm, evitar = [], chave, pedir = groqChat }) {
  if (!FAIXAS.some(f => f.faixa === faixa)) throw new Error('modo que não existe');
  const lista = [...passos].sort((a, b) => a.dias - b.dias), certos = [], recusados = [];
  const r = await pedir({ messages: pedidoParaIa({ faixa, passos: lista, previsao, bloqueiaEm, evitar }), chave, maxTokens: 2600, temperature: 0.8, raciocinio: 'low', prazoMs: 45000, origem: 'cobranca' });
  const d = lerResposta(r && r.texto);
  if (!d) throw new Error('a IA não devolveu os textos no formato certo. Tente de novo.');
  const vistos = new Set(evitar.map(t => t.toLowerCase()));
  for (const situacao of ['normal', 'bloqueado']) for (const p of lista.filter(x => situacao === 'normal' || x.dias > 0)) {
    const m = d[situacao].find(x => x.dias === p.dias);
    if (!m) { recusados.push({ dias: p.dias, situacao, motivo: 'a IA não escreveu' }); continue; }
    const erros = conferirTexto(m.texto, { dias: p.dias, situacao }), texto = acabamento(m.texto, p.dias);
    if (vistos.has(texto.toLowerCase())) erros.push('repetido');
    if (erros.length) recusados.push({ dias: p.dias, situacao, motivo: erros.join(', '), texto: m.texto.slice(0, 300) });
    else { vistos.add(texto.toLowerCase()); certos.push({ faixa, dias: p.dias, situacao, texto }); }
  }
  return { certos, recusados, modelo: r.modelo, usage: r.usage };
}
