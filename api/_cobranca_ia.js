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

export const CAMPOS = ['primeiro_nome', 'valor', 'vencimento', 'atraso', 'dias'];
export const ASSINATURA = '— MoviOn Internet';
const JA_PAGOU = 'Se já pagou, desconsidere.', NO_DIA = 'Se já pagou, pode desconsiderar.', MANDE = 'Se já pagou, me mande o comprovante por aqui.';

// o que muda de um modo para o outro, em palavras para a IA
const JEITO = {
  1: { quem: 'PAGA EM DIA. Quase nunca atrasa; quando atrasa, foi esquecimento.', tom: 'leve, de quem confia e agradece. Não pode soar como cobrança, nem depois do vencimento. Mensagens bem curtas. Pode usar um emoji simpático em algumas.',
    ex: ['{primeiro_nome}, a fatura de {valor} passou do dia {vencimento} e ainda está aberta. Deve ter escapado na correria, né?'],
    preso: 'Oi, {primeiro_nome}. Vi que a sua internet está bloqueada e que a fatura de {valor}, que venceu em {vencimento}, ainda está aberta. Quando pagar, me manda o comprovante aqui, tá?' },
  2: { quem: 'ÀS VEZES ESQUECE. Paga, mas deixa passar alguns dias.', tom: 'amigável e prático: lembrar e facilitar. Pode usar um emoji em algumas.',
    ex: ['Oi, {primeiro_nome}! A fatura de {valor} está com {atraso} de atraso. Conseguiu ver o Pix que mandei?'],
    preso: 'A sua internet continua bloqueada, {primeiro_nome}. A fatura de {valor} está com {atraso} de atraso. Quer que eu te ajude a resolver hoje? Depois de pagar, me manda o comprovante.' },
  3: { quem: 'COSTUMA ATRASAR cerca de uma semana quase todo mês.', tom: 'direto e educado, sem rodeio e sem bronca. Sem emoji.',
    ex: ['Oi, {primeiro_nome}. Vi aqui que a fatura de {valor} venceu em {vencimento} e ainda está aberta. Dá para resolver hoje?', 'Conseguiu ver a fatura de {valor}, {primeiro_nome}? Ela venceu há {atraso}. Se aconteceu alguma coisa, me fala aqui.'],
    preso: 'Oi, {primeiro_nome}. A sua internet está bloqueada e a fatura de {valor}, que venceu em {vencimento}, também está aberta. Pagou? Manda o comprovante aqui que a gente confere.' },
  4: { quem: 'RISCO ALTO: atrasa muito e às vezes passa de um mês.', tom: 'firme, sério e respeitoso. Frases curtas. Depois do vencimento, chame para responder e combinar uma saída. Sem emoji.',
    ex: ['{primeiro_nome}, a fatura de {valor} está com {atraso} de atraso. Consegue acertar hoje? Se não der, me responde aqui para a gente ver o que dá para fazer.', 'Oi, {primeiro_nome}. Preciso de um retorno seu sobre a fatura de {valor}, que venceu em {vencimento}. Em que dia você consegue pagar?'],
    preso: '{primeiro_nome}, a internet está bloqueada e a fatura de {valor} continua aberta há {atraso}. Me diz por aqui em que dia você consegue pagar.' },
};
/* Até o dia do vencimento a mensagem é só um LEMBRETE, igual para quem paga em dia
   e para quem atrasa: ninguém está devendo ainda. Cobrar fica para depois. */
const LEMBRETE = ['Oi, {primeiro_nome}! Só um lembrete: a sua fatura de {valor} vence em {vencimento}. O boleto e o Pix estão aqui embaixo, para quando você quiser.',
  'Olá, {primeiro_nome}. Passando só para lembrar que a sua fatura de {valor} vence hoje. O Pix está aqui embaixo.'];
const PASSO = d => (d < 0 ? `${-d} dia(s) ANTES do vencimento` : d === 0 ? 'NO DIA do vencimento' : `${d} dia(s) DEPOIS do vencimento, sem pagar`);
// cada aviso tem o seu assunto: sem isso todos saem iguais
// ...e o seu começo, na ordem em que as mensagens chegam para a mesma pessoa
const COMECO = {
  antes: ['"Oi, {primeiro_nome}! Só um lembrete"', '"Olá, {primeiro_nome}! Passando para lembrar"', '"Oi, {primeiro_nome}! Lembrando"', '"Olá, {primeiro_nome}! Este é só um lembrete"'],
  depois: ['"{primeiro_nome}, vi aqui que"', '"Oi, {primeiro_nome}. A fatura"', '"Conseguiu ver a fatura de {valor}, {primeiro_nome}?"', '"{primeiro_nome}, preciso te avisar"', '"{primeiro_nome}, vamos conversar"', '"{primeiro_nome}, me diz uma coisa"', '"Olá, {primeiro_nome}. Ainda"', '"Oi, {primeiro_nome}, é da MoviOn"'],
  preso: ['"Oi, {primeiro_nome}. Sua internet"', '"{primeiro_nome}, a internet está bloqueada"', '"A sua internet continua bloqueada, {primeiro_nome}"', '"Olá, {primeiro_nome}. A fatura"', '"Precisa de ajuda para pagar, {primeiro_nome}?"', '"{primeiro_nome}, sua internet"'],
};
function ideia(d) {
  if (d < -1) return 'só lembrar em que dia a fatura vence';
  if (d === -1) return 'só lembrar que vence amanhã';
  if (d === 0) return 'só lembrar que vence hoje';
  if (d <= 2) return 'a data passou; supor que foi esquecimento';
  if (d <= 4) return 'perguntar se aconteceu alguma coisa';
  if (d <= 8) return 'mostrar que dá para resolver em um minuto pelo Pix';
  if (d <= 11) return 'convidar para conversar e combinar';
  if (d <= 14) return 'pedir para a pessoa dizer em que dia consegue pagar';
  if (d <= 20) return 'mostrar que é melhor resolver antes de juntar com a próxima fatura';
  if (d <= 28) return 'perguntar se a pessoa quer continuar com a internet e como a gente pode ajudar';
  return 'já faz bastante tempo; chamar para resolver de vez nesta conversa';
}
function ideiaPreso(d) {
  if (d <= 3) return 'avisar que esta fatura também venceu e chamar para acertar';
  if (d <= 8) return 'dizer o que falta fazer, em uma frase';
  if (d <= 12) return 'perguntar se ficou alguma dúvida ou se precisa de ajuda para pagar';
  if (d <= 18) return 'pedir para a pessoa dizer em que dia consegue pagar';
  return 'perguntar se a pessoa ainda quer a internet e chamar para resolver nesta conversa';
}

/* O pedido. `normais` e `presos` são os avisos a escrever para quem está com a
   internet funcionando e para quem já está bloqueado. `corrigir` são os que a
   conferência recusou, com o motivo: a IA reescreve só esses. */
export function pedidoParaIa({ faixa, normais = [], presos = [], ordem = null, previsao = null, bloqueiaEm = null, evitar = [], corrigir = null }) {
  const f = ((previsao && previsao.faixas) || []).find(x => x.faixa === faixa), j = JEITO[faixa];
  // um aviso só fala do bloqueio: o último antes do dia em que a internet é bloqueada (sem saber o dia, perto de uma semana; 0 = o bloqueio está desligado nas regras, ninguém fala dele)
  const avisa = Math.max(...normais.map(p => p.dias).filter(d => d > 0 && d < (bloqueiaEm === 0 ? 0 : Number(bloqueiaEm) > 0 ? Number(bloqueiaEm) : 9)));
  const assunto = d => (d === avisa && d > 2 ? 'avisar que, sem pagamento, a internet pode ser bloqueada' : ideia(d));
  // o começo segue a posição do aviso no modo inteiro, mesmo quando só alguns são pedidos; outra versão gira a lista
  const fila = lado => (ordem || normais.concat(presos).map(p => p.dias)).filter((d, i, l) => l.indexOf(d) === i && (lado === 'antes' ? d <= 0 : d > 0)).sort((a, b) => a - b);
  const comeco = (lado, d) => { const l = COMECO[lado]; return ` Comece com ${l[(Math.max(0, fila(lado).indexOf(d)) + (evitar.length ? 3 : 0)) % l.length]}.`; };
  const limpo = t => t.replace(/ (Se já pagou, [^.]*\. )?— MoviOn Internet$/, '');
  const antes = (dias, sit) => { const x = (corrigir || []).find(y => y.dias === dias && y.situacao === sit); return x && x.texto ? ` A anterior foi recusada (${x.motivo}): "${x.texto}"` : ''; };
  return [
    { role: 'system', content: `Você escreve mensagens de WhatsApp para os clientes da MoviOn, um provedor de internet do interior do Rio Grande do Norte. Escreva como uma pessoa da equipe que atende bem, falando em primeira pessoa ("deixei aqui", "me manda", "te ajudo"): português do Brasil simples e natural, sem erro, frases curtas. Leia em voz alta: se parecer robô ou carta de cobrança, escreva de novo.

REGRAS (valem para toda mensagem)
1. De uma a três frases curtas, entre 80 e 260 caracteres.
2. Campos, escritos exatamente assim, com chaves: {primeiro_nome}, {valor} (já vem com "R$"), {vencimento} (a data, como 05/01/2027) e {atraso} (já vem escrito "1 dia" ou "7 dias"; é o atraso DA FATURA).
3. Toda mensagem tem {primeiro_nome} e {valor}. Antes do vencimento e no dia, use também {vencimento}. Depois do vencimento, use {atraso} ou {vencimento}.
4. {atraso} só pode aparecer em "{atraso} de atraso" ou "há {atraso}". Certo: "está com {atraso} de atraso", "venceu há {atraso}". Errado: "está com {atraso}".
5. NÃO escreva nenhum número, nem por extenso, nem data, telefone ou link.
6. NÃO prometa desconto, parcelamento, prazo, nem que a internet volta na hora. NÃO diga que, pagando, a pessoa fica em dia, livre ou sem preocupação: ela pode ter outra fatura aberta. Pode convidar a responder.
7. NÃO ameace e NÃO fale em negativação, SPC, Serasa, protesto, justiça, juros, multa, cancelamento, nem em "piorar" ou "complicar".
8. NÃO fale em bloqueio, a não ser na mensagem em que a ideia pede. Nela, diga que "a internet pode ser bloqueada".
9. NÃO use "bom dia", "boa tarde" nem "boa noite", nem "ontem": a mensagem pode sair em outra hora ou no dia seguinte. "Amanhã" só na mensagem de 1 dia antes.
10. O QR Code e o código do Pix chegam sozinhos logo depois. Fale do Pix em no máximo metade das mensagens, cada vez de um jeito. Só fale em boleto ou PDF quando estiver escrito que ele vai junto.
11. NÃO assine e NÃO escreva "se já pagou, desconsidere": o sistema põe.
12. NÃO use: prezado, identificamos, percebemos, consta, regularizar, débito, pendência, inadimplência, gentilmente, informamos, efetuar, realizar, encaminhar, quitar, alinhar, devido a, contratempos, posição, proceder, aguardo, dificuldade, entre em contato.
13. As mensagens chegam uma depois da outra para a mesma pessoa. Siga o começo e a ideia de cada momento, e não repita frases: varie entre "está com {atraso} de atraso", "venceu há {atraso}", "venceu em {vencimento}" e "ainda está aberta".

Responda SOMENTE com JSON válido, sem comentário.` },
    { role: 'user', content: `PARA QUEM: cliente que ${j.quem}${f && f.d3 != null ? ` (de cada 100 faturas, ${f.d3} passam de 3 dias de atraso.)` : ''}
${normais.some(p => p.dias <= 0) ? `ANTES DO VENCIMENTO E NO DIA: é só um LEMBRETE, gentil e curto, igual ao que se manda para quem sempre paga certo. Diga que é um lembrete, qual é a fatura, quando vence e que o boleto ou o Pix está embaixo. NÃO peça para pagar, NÃO pergunte se a pessoa consegue, NÃO fale em resolver, evitar, separar dinheiro, se organizar, pressa ou atraso.
EXEMPLOS DE LEMBRETE (não copie, só siga o jeito):
${LEMBRETE.map(t => '- ' + t).join('\n')}
` : ''}DEPOIS DO VENCIMENTO, O TOM: ${j.tom}
EXEMPLOS DO JEITO DE ESCREVER (não copie, só siga o jeito):
${j.ex.concat(presos.length ? [j.preso] : []).map(t => '- ' + t).join('\n')}
${corrigir ? '\nEstas são as que faltaram. Leia por que a anterior foi recusada e escreva outra do zero.\n' : ''}${normais.length ? `
Escreva em "mensagens" uma para cada momento:
${normais.map(p => `- "dias": ${p.dias} → ${PASSO(p.dias)}.${comeco(p.dias <= 0 ? 'antes' : 'depois', p.dias)} Ideia: ${assunto(p.dias)}.${p.boleto ? ' (o boleto em PDF vai junto)' : ''}${antes(p.dias, 'normal')}`).join('\n')}
` : ''}${presos.length ? `
Escreva em "bloqueado" uma para cada momento abaixo, para quem JÁ ESTÁ COM A INTERNET BLOQUEADA. O bloqueio pode ser por uma fatura anterior: NUNCA diga que é por causa desta. Diga que a internet está bloqueada E que esta fatura está aberta. Cada uma tem {primeiro_nome}, {valor}, {vencimento} ou {atraso}, a palavra "bloqueada" e o pedido do comprovante aqui depois de pagar. Não diga há quanto tempo está bloqueada (não sabemos), nem "para evitar o bloqueio", nem que volta na hora:
${presos.map(p => `- "dias": ${p.dias} → ${PASSO(p.dias)}.${comeco('preso', p.dias)} Ideia: ${ideiaPreso(p.dias)}.${p.boleto ? ' (o boleto em PDF vai junto)' : ''}${antes(p.dias, 'bloqueado')}`).join('\n')}
` : ''}${evitar.length ? `\nJá existem estes textos. Escreva outros, com ideias e começos diferentes:\n${evitar.slice(0, 14).map(t => '- ' + limpo(t)).join('\n')}\n` : ''}
Formato: {"mensagens":[${normais.length ? `{"dias":${normais[0].dias},"texto":"..."}` : ''}],"bloqueado":[${presos.length ? `{"dias":${presos[0].dias},"texto":"..."}` : ''}]}` },
  ];
}

const PROIBIDAS = /\b(spc|serasa|negativa\w*|protest\w*|judicia\w*|justi[çc]a|advogad\w*|processo|cart[óo]rio|pol[íi]cia|calote\w*|devedor\w*|inadimpl\w*|juros|multa|cancela\w*|desconto\w*|gr[áa]tis|parcel\w*|promo[çc]\w*|garant\w*|pior\w*|complic\w*)\b/i;
const DE_ROBO = /\b(prezad\w*|identificamos|percebemos|verificamos|constam?|regulariz\w*|d[ée]bitos?|pend[êe]nci\w*|gentil\w*|informamos|efetu\w*|realiz\w*|encaminh\w*|quitar|quita[çc]\w*|alinhar\w*|continuidade|contratempo\w*|sua posi[çc][ãa]o|procede\w*|aguard\w*|devido (?=(?:a|à|ao|às|aos)\s)|entre em contato)/i;
const POR_EXTENSO = /\b(um|uma|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta)\s+(dias?|semanas?|m[êe]s|meses|horas?|reais)\b/i;
/* O texto pode ir para um cliente? Devolve a lista do que está errado (vazia = pode). */
// pagar esta fatura não deixa em dia quem tem outra mais antiga aberta
const PROMETE = /\b(?:fi(?:ca|que|car)|deix|volt|segu|continu|est[áa])\p{L}*[^.!?]{0,30}\bem dia\b|\blivre\b|n[ãa]o (?:vai )?precisa\p{L}* (?:mais )?se preocupar|\bsem (?:se )?preocup|\b(?:fi(?:ca|que|car)|deix|est[áa])\p{L}* (?:com )?tudo (?:certo|resolvido|em ordem|pago)|\bnada (?:pendente|em aberto)/iu;
// o que transforma um lembrete em cobrança
const COBRANDO = /(?<!\p{L})(?:consegu\p{L}*|resolv\p{L}*|acert(?:ar|e|a)|pague|evit\p{L}*|correria|separ(?:ar|ad\p{L}*|e|a)|organiz\p{L}*|juntar|n[ãa]o (?:deixe|esque[çc]a)|falta(?:m)? (?:s[óo]|pouco|poucos|apenas)|[úu]ltim\p{L}* (?:dia|chance)|prazo|atras\p{L}*|em aberto|cobran\p{L}*|r[áa]pid\p{L}*|rapidinho|minut\p{L}*)|[ée] s[óo] (?:copiar|pagar)|(?:para|pode|quer|d[áa] para) (?:j[áa] )?pagar|pagar (?:agora|logo|antes|j[áa]|at[ée])/iu;
export function conferirTexto(texto, { dias, situacao = 'normal', boleto = null }) {
  const t = String(texto || '').trim(), erros = [], tem = c => t.includes(`{${c}}`), semCampos = t.replace(/\{[^{}]*\}/g, '');
  if (t.length < 60) erros.push('curto demais'); if (t.length > 420) erros.push('comprido demais');
  const estranhos = (t.match(/\{[^{}]*\}/g) || []).filter(c => !CAMPOS.includes(c.slice(1, -1))); if (estranhos.length) erros.push('campo que não existe: ' + estranhos[0]);
  if (/[{}]/.test(semCampos)) erros.push('chave solta');
  if (!tem('primeiro_nome')) erros.push('sem o nome'); if (!tem('valor')) erros.push('sem o valor');
  // "vence hoje" e "vence amanhã" já dizem a data
  if (dias <= 0 && !tem('vencimento') && !(dias === 0 && /\bhoje\b/i.test(semCampos)) && !(dias === -1 && /amanh[ãa]/i.test(semCampos))) erros.push('sem o vencimento'); if (dias > 0 && !tem('dias') && !tem('atraso') && !tem('vencimento')) erros.push('sem o atraso nem o vencimento');
  if (dias <= 0 && (tem('dias') || tem('atraso'))) erros.push('dias de atraso antes de vencer');
  // "está com 7 dias" não diz nada: tem de ser "7 dias de atraso" ou "há 7 dias"
  if (/\{atraso\}/.test(t.replace(/\{atraso\} (de atraso|em aberto)|(h[áa]|faz|mais de|passaram|passou) \{atraso\}/gi, ''))) erros.push('{atraso} solto na frase');
  if (/h[áa] \{atraso\} de atraso/i.test(t)) erros.push('"há" junto com "de atraso"');
  if (/\d/.test(semCampos.replace(/[\u20e3\ufe0f]/g, ''))) erros.push('número escrito à mão');
  if (/https?:|www\.|\.com\b|@/i.test(t)) erros.push('link ou e-mail');
  const p = t.match(PROIBIDAS); if (p) erros.push('palavra que não pode: ' + p[0].toLowerCase());
  const r = t.match(DE_ROBO); if (r) erros.push('palavra de robô: ' + r[0].toLowerCase());
  if (POR_EXTENSO.test(semCampos)) erros.push('número por extenso');
  if (PROMETE.test(t)) erros.push('promete que a pessoa fica em dia pagando só esta fatura');
  if (boleto === false && /\b(boleto|pdf)\b/i.test(t)) erros.push('fala do boleto em PDF, que não vai junto nesse dia');
  if (/\b(bom dia|boa tarde|boa noite|ontem)\b/i.test(t)) erros.push('hora do dia ou "ontem"');
  if (dias !== -1 && /amanh[ãa]/i.test(t)) erros.push('diz "amanhã" fora do dia');
  if (/bloquead\w*\s+(h[áa]|faz|desde)\s/i.test(t)) erros.push('diz há quanto tempo está bloqueada');
  if (dias < 0 && /venceu|atras|em aberto h[áa]|vencida/i.test(semCampos)) erros.push('fala em atraso antes de vencer');
  if (dias <= 0) { if (!/lembr/i.test(semCampos)) erros.push('não diz que é um lembrete'); const k = semCampos.match(COBRANDO); if (k) erros.push('lembrete com cara de cobrança: ' + k[0].toLowerCase()); }
  if (dias < 0 && /\bhoje\b/i.test(semCampos)) erros.push('diz "hoje" antes do dia');
  if (dias === 0 && !/\bhoje\b/i.test(semCampos)) erros.push('não diz que vence hoje');
  if (dias > 0 && /vence (hoje|amanh)/i.test(semCampos)) erros.push('diz que ainda vai vencer');
  if (situacao === 'bloqueado') { if (!/bloquead/i.test(t)) erros.push('não diz que está bloqueada'); if (/por causa d|porque a|pela fatura|pelo atraso|devido/i.test(t)) erros.push('põe o bloqueio na conta desta fatura'); if (/evit\w* (o|que|um|ficar)[^.!?]*bloque|pode ser bloquead|para n[ãa]o (ser )?bloque/i.test(t)) erros.push('fala em evitar o bloqueio'); }
  else if (dias < 3 && /bloque/i.test(t)) erros.push('fala em bloqueio cedo demais');
  else if (/bloque/i.test(t) && !/(internet|conex[ãa]o)[^.!?]*bloque/i.test(t)) erros.push('não diz que o que bloqueia é a internet');
  if (/[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{5,}/.test(semCampos.replace(/MoviO[nN]|MOVION/g, ''))) erros.push('palavra gritada em maiúsculas');
  return erros;
}
// como vai para o cliente: com o "se já pagou" e a assinatura. Quem está bloqueado e
// já pagou não pode "desconsiderar": precisa mandar o comprovante para a internet voltar
export function acabamento(texto, dias, situacao = 'normal') {
  const t = String(texto || '').replace(/\s+/g, ' ').replace(/\s*[—–-]\s*(a\s+)?(equipe\s+)?MoviOn( Internet)?\.?\s*$/i, '').replace(/se j[áa] (pagou|efetuou)[^.!]*[.!]\s*/ig, '').trim();
  const fim = dias < 0 ? '' : dias === 0 ? NO_DIA + ' ' : situacao !== 'bloqueado' ? JA_PAGOU + ' ' : /comprovante/i.test(t) ? '' : MANDE + ' ';
  return `${/[.!?…]$|\p{Extended_Pictographic}\uFE0F?$/u.test(t) ? t : t + '.'} ${fim}${ASSINATURA}`;
}
// as primeiras palavras, sem o nome: a mesma pessoa não pode ler o mesmo começo toda vez
export const comecoDe = t => String(t || '').toLowerCase().replace(/\{primeiro_nome\}|[^\p{L}{}_ ]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
/* Lê a resposta. Se o JSON veio cortado (resposta comprida demais) ou com uma
   vírgula fora do lugar, aproveita cada mensagem que chegou inteira. */
export function lerResposta(bruto) {
  const s = String(bruto || ''), i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0) return null;
  const limpa = l => (Array.isArray(l) ? l : []).filter(m => m && Number.isInteger(Number(m.dias)) && typeof m.texto === 'string').map(m => ({ dias: Number(m.dias), texto: m.texto.trim() }));
  try { const d = JSON.parse(s.slice(i, j + 1)); return { normal: limpa(d.mensagens), bloqueado: limpa(d.bloqueado) }; } catch { /* tenta uma a uma */ }
  const corte = s.search(/"bloqueado"\s*:/), pega = t => limpa([...t.matchAll(/\{\s*"dias"\s*:\s*"?(-?\d+)"?\s*,\s*"texto"\s*:\s*("(?:[^"\\]|\\.)*")\s*\}/g)].map(m => { try { return { dias: m[1], texto: JSON.parse(m[2]) }; } catch { return null; } }));
  const d = { normal: pega(corte < 0 ? s : s.slice(0, corte)), bloqueado: corte < 0 ? [] : pega(s.slice(corte)) };
  return d.normal.length + d.bloqueado.length ? d : null;
}

/* Escreve os textos de um modo e devolve os que podem ser usados e o que foi
   recusado, com o motivo. Não grava nada. O que a conferência recusa volta para a
   IA uma vez, com o motivo, para ela reescrever só aquilo.
     normais, presos: os avisos a escrever (sem dizer, todos os de `passos`) */
export async function escreverTextos({ faixa, passos, normais, presos, previsao, bloqueiaEm, evitar = [], chave, pedir = groqChat }) {
  if (!FAIXAS.some(f => f.faixa === faixa)) throw new Error('modo que não existe');
  const ordem = l => [...l].sort((a, b) => a.dias - b.dias), inicio = Date.now(), certos = [], vistos = new Set(evitar.map(t => t.toLowerCase()));
  const todos = ordem(passos || []); let modelo = null;
  const rodada = async ({ normais, presos, corrigir = null }) => {
    const n = normais.length + presos.length;
    const r = await pedir({ messages: pedidoParaIa({ faixa, normais, presos, ordem: todos.map(p => p.dias), previsao, bloqueiaEm, evitar: corrigir ? [] : evitar, corrigir }), chave, origem: 'cobranca', temperature: 1,
      maxTokens: Math.min(2600, 300 + n * 130), raciocinio: corrigir ? 'low' : 'medium', prazoMs: Math.max(5000, 54000 - (Date.now() - inicio)), esperaMs: Math.max(0, 30000 - (Date.now() - inicio)) });
    const d = lerResposta(r && r.texto);
    if (!d) { console.error('[cobrança] textos: resposta que não deu para ler, ' + String((r && r.texto) || '').length + ' letras'); throw new Error('a IA não devolveu os textos no formato certo. Tente de novo.'); }
    modelo = r.modelo; const recusados = [];
    for (const [situacao, lista, l] of [['normal', normais, d.normal], ['bloqueado', presos, d.bloqueado]]) for (const p of lista) {
      const m = l.find(x => x.dias === p.dias);
      if (!m) { recusados.push({ dias: p.dias, situacao, motivo: 'a IA não escreveu' }); continue; }
      const erros = conferirTexto(m.texto, { dias: p.dias, situacao, boleto: p.boleto === true }), texto = acabamento(m.texto, p.dias, situacao);
      if (vistos.has(texto.toLowerCase())) erros.push('repetido');
      else if (certos.filter(c => c.situacao === situacao && comecoDe(c.texto) === comecoDe(m.texto)).length > 1) erros.push('começa igual às outras');
      if (erros.length) recusados.push({ dias: p.dias, situacao, motivo: erros.join(', '), texto: m.texto.slice(0, 300) });
      else { vistos.add(texto.toLowerCase()); certos.push({ faixa, dias: p.dias, situacao, texto }); }
    }
    return recusados;
  };
  const pedido = { normais: ordem(normais || todos), presos: ordem((presos || todos).filter(p => p.dias > 0)) };
  // muita mensagem num pedido só vem cortada: os de quem está bloqueado vão num segundo pedido
  const duas = pedido.normais.length > 0 && pedido.presos.length > 0 && pedido.normais.length + pedido.presos.length > 12;
  let recusados = await rodada(duas ? { normais: pedido.normais, presos: [] } : pedido);
  if (duas) recusados = recusados.concat(await rodada({ normais: [], presos: pedido.presos }).catch(err => { console.error('[cobrança] textos de bloqueado: ' + err.message); return pedido.presos.map(p => ({ dias: p.dias, situacao: 'bloqueado', motivo: 'a IA não escreveu' })); }));
  // a volta que conserta é um extra: se a IA estiver no limite, fica o que já deu certo
  if (recusados.length && Date.now() - inicio < 38000) {
    const de = sit => recusados.filter(x => x.situacao === sit).map(x => (sit === 'normal' ? pedido.normais : pedido.presos).find(p => p.dias === x.dias));
    try { recusados = await rodada({ normais: de('normal'), presos: de('bloqueado'), corrigir: recusados }); }
    catch (err) { console.error('[cobrança] textos, segunda volta: ' + err.message); }
  }
  return { certos: certos.sort((a, b) => a.dias - b.dias), recusados, modelo };
}
