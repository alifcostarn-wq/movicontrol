// ============================================================================
// A IA QUE ANALISA COMO CADA CLIENTE PAGA (as contas, o pedido e a conferência)
// ----------------------------------------------------------------------------
// Responde uma pergunta: quem precisa do lembrete ANTES do vencimento? Quem paga
// sozinho, antes ou no dia, recebe só o aviso do dia. Ela nunca cria mensagem a
// mais e não mexe em nada depois do vencimento: quem atrasar volta a ser avisado.
//
// A IA recebe só o número da linha e quantos dias antes ou depois do vencimento
// cada fatura foi paga. Nunca nome, telefone, código do cliente nem valor.
//
// E ela não decide sozinha: só fica sem o lembrete quem também passa na conta
// daqui (podePular). Resposta que faltou ou veio errada: o cliente recebe.
//
// Aqui nada é lido nem gravado. Quem tem banco é o api/atendimento.js.
// ============================================================================
import { groqChat } from './_groq.js';
import { diasEntre, diaDaSemana, feriadoDoDia, somaDias } from './_cobranca.js';

export const LOTE = 25, QUANTAS = 10, REFAZ_DIAS = 20, VALE_DIAS = 35;

/* Como a pessoa pagou as últimas faturas: dias entre o vencimento e o pagamento
   (-3 = três dias antes), da mais antiga para a mais nova. Venceu no fim de semana
   ou em feriado e pagou até o próximo dia útil: conta como em dia. `faturas`: as
   de api/_score.js (faturaDaBase), do cliente inteiro. */
export function historicoDe(faturas, { hoje, feriados = [] }) {
  const desde = somaDias(hoje, -400), util = d => ![0, 6].includes(diaDaSemana(d)) && !feriadoDoDia(d, feriados), pagas = []; let vencida = 0, ultimo = '';
  for (const f of faturas || []) {
    if (!f.venc) continue;
    if (f.tipo === 'vencida') vencida = Math.max(vencida, f.diasVencida || 0);
    if ((f.tipo === 'aberta' || f.tipo === 'paga') && f.venc > ultimo) ultimo = f.venc;
    if (f.tipo !== 'paga' || !f.pgto || f.venc < desde) continue;
    let d = diasEntre(f.venc, f.pgto);
    if (d > 0) { let u = f.venc; for (let i = 0; i < 6 && !util(u); i++) u = somaDias(u, 1); if (f.pgto <= u) d = 0; }
    pagas.push([f.venc, Math.max(-60, Math.min(99, d))]);
  }
  pagas.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { dias: pagas.slice(-QUANTAS).map(x => x[1]), vencida, dia: ultimo ? Number(ultimo.slice(8)) : null };
}

const emDia = l => (l.length ? l.filter(d => d <= 0).length / l.length : 0), meio = l => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
/* A conta que confere a IA: as últimas seis em dia, quase todas as outras também,
   e nada vencido hoje. */
export const podePular = h => h.dias.length >= 6 && !h.vencida && h.dias.slice(-6).every(d => d <= 0) && emDia(h.dias) >= 0.8;

/* Paga sempre depois, e sempre nos mesmos dias: outro vencimento resolve. Devolve
   o dia do mês em que a pessoa costuma pagar, ou null. */
export function vencimentoMelhor(h) {
  const l = h.dias.slice(-6); if (l.length < 6 || !h.dia) return null;
  const s = [...l].sort((a, b) => a - b), m = meio(l);
  return s[0] >= 2 && m >= 3 && m <= 20 && s[5] - s[0] <= 8 ? ((h.dia + m - 1) % 30) + 1 : null;
}

/* O jeito de pagar, pelos números. Serve para conferir a frase da IA e para
   escrever uma quando a dela não servir. */
export function jeitoDe(h) {
  const d = h.dias, u = d.slice(-3), a = d.slice(0, -3);
  if (d.length < 4) return 'novo';
  if (h.vencida > 15) return 'devendo';
  if (a.length >= 3 && meio(u) - meio(a) >= 4 && meio(u) >= 3) return 'piorou';
  if (a.length >= 3 && emDia(a) < 0.5 && u.every(x => x <= 0)) return 'melhorou';
  if (emDia(d) >= 0.8) return meio(d) <= -2 ? 'adianta' : 'no_dia';
  if (emDia(d) >= 0.5) return 'esquece';
  return meio(d.slice(-6)) <= 10 && Math.max(...d.slice(-6)) <= 25 ? 'atrasa_pouco' : 'atrasa_muito';
}
const FRASE = { novo: 'Ainda tem pouco histórico. Vale lembrar antes até conhecer o jeito de pagar.', devendo: 'Está com fatura vencida há mais tempo. Vale um contato da equipe.', piorou: 'Vinha pagando melhor e passou a atrasar mais nas últimas faturas.',
  melhorou: 'Atrasava antes e vem pagando em dia nas últimas faturas.', adianta: 'Costuma pagar antes do vencimento, sem precisar de lembrete.', no_dia: 'Costuma pagar no dia ou bem perto, de forma constante.',
  esquece: 'Paga em dia na maioria das vezes, mas às vezes passa do vencimento.', atrasa_pouco: 'Costuma pagar alguns dias depois do vencimento.', atrasa_muito: 'Costuma demorar bastante depois do vencimento para pagar.' };

const PROIBIDA = /\b(caloteir\w*|inadimpl\w*|devedor\w*|mau pagador|m[áa] pagador\w*|irrespons\w*|enrol\w*|desonest\w*|spc|serasa|processo|justi[çc]a|desconto\w*|cancel\w*|bloque\w*|negativ\w*)\b/i;
/* A frase da IA serve? Sem número (os números vêm da conta), sem julgar a pessoa
   e sem dizer o contrário do que os pagamentos mostram. */
export function leituraServe(t, h) {
  const s = String(t || '').replace(/\s+/g, ' ').trim(), ult = h.dias.slice(-6);
  if (s.length < 20 || s.length > 160 || /[\d{}[\]<>]/.test(s) || PROIBIDA.test(s)) return false;
  const bom = /sempre (?:paga |pagou )?(?:em dia|no dia|antes|adiant)|(?:pontual|adiantad[oa]|nunca atras|sem atras|n[ãa]o atras)/i.test(s), mau = /(?<!n[ãa]o |nunca |sem |sem nenhum |raramente |deixou de )atras(?!ava|ou antes)|depois do vencimento|esquec|demor/i.test(s);
  if (bom && emDia(ult) < 0.6) return false;
  if (mau && !bom && ult.length >= 4 && emDia(h.dias) === 1) return false;
  // as últimas mandam: não dizer que atrasa quem acertou o passo, nem que melhorou quem piorou
  const agora = h.dias.slice(-3), bemAgora = h.dias.length >= 4 && h.dias.slice(-4).every(x => x <= 0), malAgora = agora.filter(x => x > 0).length >= 2, deTempos = /[àa]s vezes|de vez em quando|algum|um atraso|uma vez|nem sempre/i.test(s), virou = /melhor|atrasava|j[áa] atras|voltou a pagar|agora paga|deixou de|parou de/i.test(s);
  if (bemAgora && (mau || /tarde|tardio/i.test(s)) && !bom && !virou && !deTempos) return false;
  if (h.dias.slice(-4).filter(x => x > 0).length < 2 && /(?:recent|[úu]ltim|come[çc]ou a|passou a)[^.]*(?:atras|depois|tard)/i.test(s) && !virou) return false;
  if (malAgora && /melhor(?!ar|a a|ia a)|agora paga em dia/i.test(s)) return false;
  if (agora.every(x => x <= 0) && /pior/i.test(s)) return false;
  return !/pr[ée].{0,2}vencimento|recorrente|refor[çc]ar comunica/i.test(s);
}

// a conta das três últimas vai pronta: com ela a frase não diz que atrasa quem acertou o passo
const ultimas = d => (d.length < 4 ? '' : ` últimas três: ${['todas em dia', 'uma atrasada', 'duas atrasadas', 'todas atrasadas'][d.slice(-3).filter(x => x > 0).length]}`);
export function pedido(linhas) {
  return [
    { role: 'system', content: `Você analisa como os clientes de um provedor de internet pagam a fatura. Todos já recebem um aviso no dia do vencimento. Decida quem precisa de MAIS UM lembrete, uns dias antes.

Cada linha tem um número e, entre colchetes, quando a pessoa pagou cada fatura, da mais antiga para a mais nova: -3 é três dias antes do vencimento, 0 é no dia, 5 é cinco dias depois. Do lado vai como foram as três últimas. "vencida 12" quer dizer que hoje ela tem uma fatura vencida há 12 dias.

"lembrete": false para quem paga sozinho, antes ou no dia, de forma constante. Para essa pessoa o lembrete a mais só incomoda.
"lembrete": true para quem esquece, atrasa, mudou de jeito nas últimas faturas, tem pouco histórico ou tem fatura vencida. Na dúvida, true.
"leitura": uma ou duas frases curtas para a equipe de cobrança, de 40 a 120 letras no total. Olhe primeiro as TRÊS ÚLTIMAS faturas da linha: elas mostram como a pessoa está agora. Depois diga o padrão e, se ajudar, o que fazer. Fale simples, como quem conta para um colega: nada de palavra de relatório ("recorrente", "consistente", "adicional", "reforçar comunicação"). NÃO escreva números, nem por extenso. NÃO julgue a pessoa e NÃO fale em bloqueio, negativação ou desconto. Varie as frases.

EXEMPLOS DO JEITO DE ESCREVER (não copie, só siga o jeito):
- Paga sempre antes ou no dia. Não precisa de mais aviso.
- Vinha pagando em dia e começou a atrasar nas últimas. Vale ficar de olho.
- Atrasava, mas acertou o passo: as últimas foram todas em dia.
- Paga sempre uns dias depois, perto da mesma data. Vale oferecer outro vencimento.
- Cada mês paga de um jeito. O lembrete ajuda.

Responda SOMENTE com JSON válido, um item para cada linha: {"r":[{"n":1,"lembrete":false,"leitura":"..."}]}` },
    { role: 'user', content: linhas.map((h, i) => `${i + 1} [${h.dias.join(',')}]${ultimas(h.dias)}${h.vencida ? ` vencida ${Math.min(h.vencida, 99)}` : ''}`).join('\n') },
  ];
}
/* Lê a resposta; se o JSON veio cortado, aproveita os itens que chegaram inteiros. */
export function lerResposta(bruto) {
  const s = String(bruto || ''), limpa = l => (Array.isArray(l) ? l : []).filter(x => x && Number.isInteger(Number(x.n)) && typeof x.lembrete === 'boolean').map(x => ({ n: Number(x.n), lembrete: x.lembrete, leitura: typeof x.leitura === 'string' ? x.leitura : '' }));
  const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0) return [];
  try { const d = JSON.parse(s.slice(i, j + 1)); if (d && Array.isArray(d.r)) return limpa(d.r); } catch { /* tenta um a um */ }
  return limpa([...s.matchAll(/\{[^{}]*"n"[^{}]*\}/g)].map(m => { try { return JSON.parse(m[0]); } catch { return null; } }));
}

/* Analisa um lote: [{ id, h }] → uma linha para cada um, na ordem. O `id` fica
   aqui: a IA só vê o número da linha. `ia`: ela disse que a pessoa não precisa
   (null = não respondeu); `pular`: o que vale, depois da conta. */
export async function analisar(clientes, { chave, pedir = groqChat } = {}) {
  if (!clientes.length) return [];
  const r = await pedir({ messages: pedido(clientes.map(c => c.h)), chave, origem: 'cobranca', temperature: 0.4, raciocinio: 'low', maxTokens: Math.min(2600, 300 + clientes.length * 75), prazoMs: 40000, esperaMs: 12000 });
  const respostas = new Map(); for (const x of lerResposta(r && r.texto)) if (x.n >= 1 && x.n <= clientes.length && !respostas.has(x.n)) respostas.set(x.n, x);
  if (!respostas.size) throw new Error('a IA não devolveu a análise no formato certo');
  return clientes.map(({ id, h }, i) => {
    const x = respostas.get(i + 1) || null, serve = !!x && leituraServe(x.leitura, h);
    return { cliente: id, pular: !!x && x.lembrete === false && podePular(h), ia: x ? !x.lembrete : null, leitura: serve ? x.leitura.replace(/\s+/g, ' ').trim() : FRASE[jeitoDe(h)], da_ia: serve, jeito: jeitoDe(h), dias: h.dias, vencida: h.vencida, dia_sugerido: vencimentoMelhor(h) };
  });
}
