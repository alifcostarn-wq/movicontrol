// ============================================================================
// api/atendimento.js — PROXY ISOLADO DO CENTRO DE ATENDIMENTO (Vercel)
// ----------------------------------------------------------------------------
// Isolamento moviOn: arquivo EXCLUSIVO deste módulo. Nada compartilhado com
// ixc-proxy.js, campo-proxy.js, movifiber.js, moviapp.js ou push.js.
//
// RESPONSABILIDADES
//   1. Receber o webhook da Evolution API (mensagem recebida do cliente)
//   2. Interpretar o fluxo do bot (o mesmo JSON que o canvas gera)
//   3. Executar os conectores (fatura, pix, chamado, bloqueio, viabilidade)
//   4. Servir o front-end (conversas, mensagens, fluxo) com auth por setor
//
// ENV VARS (Vercel > Settings > Environment Variables)
//   já existentes:  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//                   IXC_URL, IXC_USER, IXC_TOKEN, GROQ_API_KEY
//   novas:          EVOLUTION_URL       ex: https://wa.seudominio.com.br
//                   EVOLUTION_APIKEY    a AUTHENTICATION_API_KEY da VPS
//                   EVOLUTION_INSTANCE  ex: movion
//                   ATEND_WEBHOOK_SECRET  string aleatória longa
//
// ROTAS (POST /api/atendimento, body {acao:"..."})
//   webhook            <- chamado pela Evolution (autentica por secret)
//   cron               <- agendamentos + limpeza (Vercel Cron)
//   me                 -> perfil do usuário logado no módulo
//   conversas.listar   -> lista filtrada por setor
//   conversas.atualizar-> muda coluna/setor/atendente/tags/notas
//   mensagens.listar   -> thread de uma conversa
//   mensagens.enviar   -> atendente humano responde
//   fluxo.obter        -> fluxo ativo
//   fluxo.salvar       -> grava nodes/edges (só admin)
//   fluxo.simular      -> testa o fluxo sem WhatsApp (dry-run)
//   ia.base.*          -> base de conhecimento da IA (fatos, regras, exemplos)
//   ia.feedback        -> 👍/👎 numa resposta da IA; correção vira exemplo
//   (cron) aprenderComConversas -> atendimento finalizado vira sugestão na base
//   instabilidades.listar -> quedas de regiao marcadas no MoviFiber
//
// INTEGRACAO MOVIFIBER: quedas marcadas la (movifiber_incidentes) viram
//   resposta automatica aqui — ver a secao INSTABILIDADE DE REDE.
// ============================================================================

// A Vercel corta o corpo da requisição em ~4,5 MB e o base64 infla o arquivo em
// 33%. O limite de 2 MB de antes rejeitava anexo e status de imagem que o painel
// já tinha comprimido para caber — a compressão mira ~3 MB.
// maxDuration: a régua de cobrança pausa 8s entre um cliente e o outro (rajada
// queima o número no WhatsApp). Com o padrão de 10s da Vercel dava tempo de UM
// envio e a função morria no meio do laço — desperdiçando a consulta de faturas
// e correndo o risco de mandar de novo o que não chegou a ser registrado.
import { medirCpu, medirEtapas } from './_cpu.js';
import crypto from 'crypto';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { AwsClient } from 'aws4fetch';
import { groqChat, groqTranscrever, groqModelos, groqModelosAudio } from './_groq.js';
import { linhaClienteDoIxc, linhaContratoDoIxc, idValido, ehHoraIxc, linhaClienteRapida, desdeDoMarco, marcoDepois,
  gravarClientesAlterados, ALTERADOS_RP } from './_ixc_espelho.js';
import { desbloquearEmConfianca, pedirPelaCentral } from './_ixc_confianca.js';
import { corpoAbrirOs, osDoClienteNoPainel, textoIxc } from './_ixc_os.js';
import { escolherCobrancas, ensaiarDias, feriadoDoDia, janelaAberta, FALA_DE_BLOQUEIO, MOTIVOS as MOTIVOS_COBRANCA } from './_cobranca.js';
import { escreverTextos, conferirTexto } from './_cobranca_ia.js';
import { analisar, historicoDe, LOTE as ANALISE_LOTE, REFAZ_DIAS, VALE_DIAS } from './_cobranca_analista.js';
import { processosDe, diaDoBloqueio, aplicarRegras, aplicarAutomatico, oQueMudou, filaDosProcessos, cobrancasQueContam, conferirRegras, LEI, CONFERIDO_EM, ORDEM as COB_PROCESSOS } from './_cobranca_regras.js';
import { mudouNaRegua, mudouNoModo, mudouNosTextos, textoNovo, rascunhosDaIa, mudouNoCliente, mudouNoFone, mudouNoNaoPerturbe, mudouNaNegativacao, mudouNoProcesso } from './_cobranca_hist.js';
import { FAIXAS, faturaDaBase, linhaDoIxc, perfilDoCliente, scoreDe, probAtraso, faixaDoScore, conferirComPassado, chanceNaCurva, somaMeses } from './_score.js';
import { abrirMensagem, ehAvisoTecnico, textoDoCliente, tipoDaMensagem, descreverMensagem, nomeDoTipo, edicaoTrancada, abrirEdicao, versaoEmAlta, precisaMandarAberta } from './_wa_conteudo.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } }, maxDuration: 60 };

// Teto do que entra no Storage. O WhatsApp aceita documento de até 100 MB;
// puxar isso para a memória como base64 (que infla 33%) derruba a função antes
// de qualquer coisa. Acima do teto a mensagem é guardada sem o anexo e o
// motivo fica no log, em vez de a conversa inteira falhar.
const MIDIA_TETO_MB = Number(process.env.ATEND_MIDIA_TETO_MB || 30);

// Quanto a cobrança automática pode ocupar de uma execução antes de parar por
// conta própria. Sai bem antes do corte da plataforma: parar sozinha deixa o
// registro consistente, ser morta no meio não.
const COB_ORCAMENTO_MS = Number(process.env.ATEND_COB_ORCAMENTO_MS || 45000);
// contado do começo da execução: depois disto nenhum envio pode estar esperando o
// WhatsApp. Sobram uns 6 s para anotar o que saiu antes do corte dos 60 s
const COB_CORTE_MS = 54e3;
// trava da rodada da régua (todas as instâncias): maior que uma rodada (45 s de
// orçamento + as leituras), menor que o intervalo da varredura (2 min)
const COB_TRAVA_S = 90;
// rodada que não achou nada para enviar: a próxima olhada completa em 10 min
const COB_OCIOSA_S = Number(process.env.ATEND_COB_OCIOSA_S || 600);
// o IXC não está dando os boletos a tempo: a próxima rodada só em 5 min
const COB_LENTO_S = 300;
// a cobrança espera o IXC dar o boleto e o Pix até esta hora (ou até 2 h antes de
// fechar o horário de envio, se for mais cedo); depois vai só o texto
const COB_ESPERA_ATE_MIN = 14 * 60;
// o anexo que faltou é buscado de novo no mesmo dia: quantas vezes e com que espaço
const COB_ANEXO_VEZES = 5, COB_ANEXO_PAUSA_MS = 10 * 60e3;

const MAX_PASSOS_FLUXO = 15;   // trava anti-loop
const MAX_TENTATIVAS   = 3;    // respostas não reconhecidas antes de transbordar

// ============================================================================
// HELPERS BÁSICOS
// ============================================================================
function env() {
  return {
    SUPA_URL:  process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co',
    SRV:       process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    IXC_URL:  (process.env.IXC_URL || 'https://netmaisconnect.com.br').replace(/\/$/, '').replace(/\/adm\.php$/, ''),
    IXC_USER:  process.env.IXC_USER || '',
    IXC_TOKEN: process.env.IXC_TOKEN || '',
    EVO_URL:  (process.env.EVOLUTION_URL || '').replace(/\/$/, ''),
    EVO_KEY:   process.env.EVOLUTION_APIKEY || '',
    EVO_INST:  process.env.EVOLUTION_INSTANCE || '',
    WH_SECRET: process.env.ATEND_WEBHOOK_SECRET || '',
    GROQ:      process.env.GROQ_API_KEY || '',
    // Cloudflare R2 — mesmas variáveis que a assinatura de contratos já usa.
    // Sem elas o armazenamento cai no Storage do Supabase, que é o que existia
    // antes: preferimos guardar em lugar mais caro a não guardar.
    R2_CONTA:  process.env.R2_ACCOUNT_ID || '',
    R2_ID:     process.env.R2_ACCESS_KEY_ID || '',
    R2_CHAVE:  process.env.R2_SECRET_ACCESS_KEY || '',
    R2_BUCKET: process.env.R2_BUCKET || 'movionfotos',
  };
}

function normalizarTxt(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

// "5585988110101@s.whatsapp.net" -> "5585988110101"
function normalizarFone(v) {
  const d = String(v ?? '').split('@')[0].replace(/\D/g, '');
  if (!d) return '';
  return d.startsWith('55') ? d : '55' + d;
}

/* O WhatsApp está trocando o endereço dos contatos por um identificador
   (xxxx@lid) que não é telefone. A Evolution manda o número de verdade ao lado
   (remoteJidAlt / senderPn): é por ele que a conversa é achada e respondida.
   No HISTÓRICO que o celular devolve depois de ler o QR Code vem só o
   identificador: sem o número ao lado, a conversa fica guardada com ele mesmo
   ("xxxx@lid"). Antes ele virava um "telefone" (55 + identificador), que não
   existe, e a resposta do atendente não saía (visto em 26/12/2026). */
function foneDoAviso(d) {
  const key = (d && d.key) || {};
  const jid = String(key.remoteJid || '');
  if (jid.endsWith('@lid')) {
    const alt = key.remoteJidAlt || key.senderPn || (d && d.senderPn) || '';
    if (alt && !String(alt).endsWith('@lid')) return normalizarFone(alt);
    const codigo = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (codigo) return `${codigo}@lid`;
  }
  return normalizarFone(key.remoteJid || (d && (d.from || d.number)) || '');
}

// conversa guardada com o identificador do WhatsApp, por falta do telefone
const semTelefone = fone => /^\d+@lid$/.test(String(fone || ''));
// para onde a mensagem vai: o telefone ou, sem ele, o identificador (chega igual)
const numeroWa = fone => (semTelefone(fone) ? String(fone) : normalizarFone(fone));
const jidWa = fone => (semTelefone(fone) ? String(fone) : `${normalizarFone(fone)}@s.whatsapp.net`);

// O Brasil tem o problema do 9º dígito: gera as duas formas para busca
function variantesFone(fone) {
  if (semTelefone(fone)) return [String(fone)];
  const f = normalizarFone(fone);
  const out = new Set([f]);
  const m = f.match(/^55(\d{2})(\d+)$/);
  if (m) {
    const [, ddd, resto] = m;
    if (resto.length === 9 && resto.startsWith('9')) out.add('55' + ddd + resto.slice(1));
    if (resto.length === 8) out.add('55' + ddd + '9' + resto);
  }
  return [...out];
}

// Acha a conversa do cliente cobrindo as DUAS formas do número.
//
// O WhatsApp entrega de um jeito e o cadastro do IXC guarda de outro: o mesmo
// cliente é "558494215475" para o WhatsApp e "5584994215475" no IXC. Com busca
// exata, o mesmo cliente ganhava DUAS conversas — a do bot, criada pela
// mensagem que ele mandou, e a da notificação de pagamento, criada a partir do
// cadastro — e o atendente via o histórico partido ao meio.
//
// A regra que resolve de vez: quem manda no número é o WHATSAPP. Toda mensagem
// que chega adota o número de quem enviou (`adotarFoneDoWhatsApp` abaixo), e
// todo envio nosso procura por variante e usa o número que a conversa já tem —
// que é, por construção, o que o WhatsApp entrega.
/* Setor INTERNO (ex.: Gerência). Não aparece para o cliente — o bot nunca
   encaminha para ele — e só recebe conversa por transferência de quem já está
   com ela em atendimento: a gerência entra quando o caso pede, não pela porta
   da frente. Lido com select=* para não quebrar se a coluna ainda não existir. */
const nomesInternos = lista => new Set((lista || []).filter(s => s && s.interno === true).map(s => s.nome));
async function setoresInternos(e) {
  return nomesInternos(await sb(e, 'atend_setores?select=*'));
}

async function conversaPorFone(e, fone, select = '*') {
  const lista = variantesFone(fone).map(f => `"${f}"`).join(',');
  if (!lista) return null;
  // a mais antiga primeiro: é a conversa de verdade do cliente, com histórico
  const achadas = await sb(e,
    `atend_conversas?contato_fone=in.(${lista})&deleted_at=is.null&select=${select}&order=id.asc&limit=1`);
  return (achadas && achadas[0]) || null;
}

// Mensagem recebida é a fonte da verdade do número. Se a conversa foi criada a
// partir do cadastro (com o 9º dígito) e o cliente escreve do número sem ele,
// a conversa passa a usar o número dele — e as nossas respostas seguintes saem
// pelo caminho que comprovadamente entrega.
async function adotarFoneDoWhatsApp(e, conversa, fone) {
  if (!conversa || !fone || conversa.contato_fone === fone) return conversa;
  await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
    method: 'PATCH', prefer: 'return=minimal', body: { contato_fone: fone },
  }).catch(err => console.error('[fone] adotar:', err.message));
  conversa.contato_fone = fone;
  return conversa;
}

function fmtMoeda(v) {
  return 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
}

// Substitui {{variavel}} no texto do bloco
function montarTexto(texto, vars) {
  return String(texto || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars?.[k] ?? ''));
}

// ============================================================================
// SUPABASE (REST com service role — sem dependência de pacote)
// ============================================================================
/* NENHUMA PERGUNTA AO BANCO ESPERA PARA SEMPRE
   Em 01/01/2027, às 13h, uma rodada da cobrança passou os 60 s inteiros parada na
   primeira leitura, e a função foi cortada: o pedido nem chegou ao banco (o provável é a
   conexão guardada da vez anterior, que já tinha caído). Cortada assim logo depois de
   uma mensagem sair, sem anotar, a rodada seguinte mandaria a mesma coisa de novo.
   O banco corta qualquer comando em 8 s: sem resposta em 12 s é conexão perdida, não
   consulta demorada. A LEITURA é perguntada mais uma vez, em conexão nova. A gravação,
   nunca: pode ter sido feita e só a resposta se perder. */
const BANCO_PRAZO_MS = 12e3;
async function pedirAoBanco(url, opts = {}) {
  const leitura = !opts.method || opts.method === 'GET';
  for (let vez = 1; ; vez++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(BANCO_PRAZO_MS) });
      return { ok: r.ok, status: r.status, txt: await r.text() };
    } catch (err) {
      const parou = err.name === 'TimeoutError' || err.name === 'AbortError';
      console.error(`[banco] sem resposta (${parou ? 'tempo' : 'conexão'}): ${opts.method || 'GET'} ${String(url).split('?')[0].split('/v1/').pop()}`);
      if (leitura && vez === 1) continue;
      if (!leitura && !parou) throw err;
      throw Object.assign(new Error('O banco de dados não respondeu. Tente de novo.'), { status: 503, semBanco: true });
    }
  }
}

async function sb(e, path, opts = {}) {
  const r = await pedirAoBanco(`${e.SUPA_URL}/rest/v1/${path}`, {
    method: opts.method || 'GET',
    headers: {
      apikey: e.SRV,
      Authorization: `Bearer ${e.SRV}`,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try { data = r.txt ? JSON.parse(r.txt) : null; } catch { data = r.txt; }
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  return data;
}

async function sbUm(e, path, opts) {
  const d = await sb(e, path, opts);
  return Array.isArray(d) ? (d[0] || null) : d;
}

async function logFluxo(e, reg) {
  try { await sb(e, 'atend_fluxo_logs', { method: 'POST', body: reg, prefer: 'return=minimal' }); }
  catch (err) { console.error('[atendimento] falha ao gravar log:', err.message); }
}

// ============================================================================
// EVOLUTION API — envio
// ============================================================================
// `opts.quoted` = { wa_id, texto, fromMe } da mensagem citada. A Evolution
// precisa da key original para o WhatsApp renderizar o balão de resposta.
/* O Baileys derruba a sessão por instantes e a restabelece sozinho. Nesses
   segundos qualquer envio falha com "Connection Closed" / "Timed Out". Repetir
   resolve; não repetir faz o atendente perder a mensagem por um erro que já
   passou. Vale para texto, mídia e áudio. */
function evoFalhaTemporaria(txt) {
  return /connection closed|timed out|not ready|connecting|econnreset|socket hang up/i.test(String(txt || ''));
}

/* Estado real da instância. "Connection Closed" pode ser oscilação de segundos
   OU sessão derrubada de vez (celular desconectado, sessão expirada, WhatsApp
   aberto em outro lugar). Só o connectionState distingue os dois — sem
   consultar, o sistema repete três vezes e culpa o azar quando na verdade o
   número precisa ser reconectado pelo QR. */
async function evoEstado(e) {
  try {
    const r = await fetchComPrazo(`${e.EVO_URL}/instance/connectionState/${e.EVO_INST}`,
      { headers: { apikey: e.EVO_KEY } }, 10000);
    if (r.status === 404) return 'nao_criada';
    const d = await r.json().catch(() => null);
    return d?.instance?.state || d?.state || 'desconhecido';
  } catch { return 'indisponivel'; }
}

/* O que o monitor da conexão registrou (api/whatsapp-monitor.js): estado,
   tempo de resposta da Evolution, último motivo de queda e as mudanças de
   estado. Só códigos e horários — nada de número, token ou nome. */
async function monitorWhatsapp(e) {
  try {
    const [mon, hist] = await Promise.all([
      sbUm(e, 'atend_whatsapp_monitor?id=eq.1&select=estado,desde,checado_em,ms,latencias,diagnostico,alerta'),
      sb(e, 'atend_whatsapp_conexao?select=em,estado,anterior,durou_seg,motivo_codigo,motivo,acao,ms&order=em.desc&limit=15'),
    ]);
    if (!mon || !mon.checado_em) return null;
    const lat = (Array.isArray(mon.latencias) ? mon.latencias : []).map(Number);
    const respondeu = lat.filter(x => x >= 0);
    const d = mon.diagnostico || {};
    return {
      estado: mon.estado, desde: mon.desde, checado_em: mon.checado_em, ms: mon.ms,
      ms_medio: respondeu.length ? Math.round(respondeu.reduce((a, b) => a + b, 0) / respondeu.length) : null,
      lentas: respondeu.filter(x => x > 3000).length, sem_resposta: lat.filter(x => x < 0).length, checagens: lat.length,
      alerta: mon.alerta || null,
      evolution: { versao: d.versao || null, versao_whatsapp_web: d.versao_whatsapp_web || null,
        queda_codigo: d.queda_codigo || null, queda_motivo: d.queda_motivo || null, queda_em: d.queda_em || null },
      historico: (hist || []).map(h => ({ ...h, motivo: h.motivo ? String(h.motivo).slice(0, 200) : null })),
    };
  } catch { return null; }
}

// limite: hora em que tudo tem de ter terminado (a função é cortada aos 60 s); sem ele, só o prazo de cada tentativa
async function evoPost(e, rota, corpo, ms = 30000, tentativas = 3, diagnostico = true, limite = Infinity) {
  let ultimo = null, duvida = false;      // duvida: parou de esperar ou a conexão caiu no meio, e a mensagem pode ter saído
  for (let i = 1; i <= tentativas; i++) {
    try {
      const r = await fetchComPrazo(`${e.EVO_URL}/${rota}/${e.EVO_INST}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
        body: JSON.stringify(corpo),
      }, Math.max(1000, Math.min(ms, limite - Date.now())));
      const txt = await r.text();
      if (r.ok) { try { return JSON.parse(txt); } catch { return { raw: txt }; } }
      ultimo = `Evolution ${r.status}: ${txt.slice(0, 250)}`; duvida = false;
      if (!evoFalhaTemporaria(txt) || i === tentativas) break;
    } catch (err) {
      ultimo = String(err.message); duvida = !evoNaoRecebeu(err);
      if (!evoFalhaTemporaria(ultimo) || i === tentativas) break;
    }
    if (Date.now() + i * 2500 + 3000 > limite) break;    // não cabe outra tentativa
    await new Promise(r2 => setTimeout(r2, i * 2500));   // espera crescente
  }
  if (diagnostico && evoFalhaTemporaria(ultimo) && limite - Date.now() > 10500) {
    // pergunta à Evolution em que pé está a sessão antes de culpar o acaso
    // (até 10 s: o envio extra, com prazo curto, pula esta consulta)
    const estado = await evoEstado(e);
    if (estado === 'open') {
      throw new Error('O WhatsApp está conectado, mas o envio falhou três vezes. '
        + 'Aguarde alguns segundos e tente de novo.');
    }
    if (estado === 'nao_criada') {
      throw new Error('A instância do WhatsApp não existe. Crie e leia o QR Code em '
        + 'Configurações › Integrações.');
    }
    if (estado === 'indisponivel') {
      throw new Error('Não consegui falar com o servidor do WhatsApp (Evolution). '
        + 'Verifique se ele está no ar.');
    }
    throw new Error(`O WhatsApp está DESCONECTADO (estado: ${estado}). `
      + 'Nenhuma mensagem sai enquanto isso. Reconecte lendo o QR Code em '
      + 'Configurações › Integrações.');
  }
  throw Object.assign(new Error(ultimo || 'Falha no envio.'), { duvida });
}

async function waEnviar(e, fone, texto, opts = {}) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
    throw new Error('Evolution API não configurada (EVOLUTION_URL / EVOLUTION_APIKEY / EVOLUTION_INSTANCE).');
  }
  await exigirNaoBloqueado(e, fone);
  const corpo = { number: numeroWa(fone), text: texto };
  if (opts.quoted && opts.quoted.wa_id) {
    corpo.quoted = {
      key: {
        id: opts.quoted.wa_id,
        remoteJid: jidWa(fone),
        fromMe: !!opts.quoted.fromMe,
      },
      message: { conversation: String(opts.quoted.texto || '').slice(0, 500) },
    };
  }
  // Evolution v2. Em v1 o corpo é { number, textMessage: { text } }.
  return evoPost(e, 'message/sendText', corpo, 30000, 3, true, opts.limite);
}

/* Hora em que a mensagem chegou ao WhatsApp (messageTimestamp, em segundos;
   às vezes um Long {low, high}). Hora no futuro ou inválida: null. */
function horaDaMensagemWa(d) {
  let t = d && d.messageTimestamp;
  if (t && typeof t === 'object' && 'low' in t) t = t.low;
  t = Number(t);
  if (!Number.isFinite(t) || t <= 0) return null;
  const ms = t < 1e12 ? t * 1000 : t;
  if (ms > Date.now() + 60000) return null;
  return new Date(ms).toISOString();
}

/* O telefone de quem só veio com o identificador (xxxx@lid). As mensagens que
   essa pessoa mandou AO VIVO guardam o par na Evolution (remoteJid e
   remoteJidAlt, em qualquer ordem); se não houver, o cadastro de números dela
   às vezes sabe. Contato novo, que nunca escreveu ao vivo: null. */
async function telefoneDoIdentificador(e, lid) {
  const jid = String(lid || '');
  if (!semTelefone(jid) || !e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) return null;
  const ehNumero = j => /^\d{10,15}@s\.whatsapp\.net$/.test(String(j || ''));
  const pedir = async (rota, corpo) => {
    const r = await fetchComPrazo(`${e.EVO_URL}/${rota}/${e.EVO_INST}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY }, body: JSON.stringify(corpo),
    }, 15000);
    return r.ok ? await r.json().catch(() => null) : null;
  };
  try {
    const j = await pedir('chat/findMessages', { where: { key: { remoteJid: jid, remoteJidAlt: jid } }, page: 1, offset: 100 });
    for (const x of (Array.isArray(j?.messages?.records) ? j.messages.records : [])) {
      const a = String(x?.key?.remoteJid || ''), b = String(x?.key?.remoteJidAlt || '');
      if (a === jid && ehNumero(b)) return normalizarFone(b);
      if (b === jid && ehNumero(a)) return normalizarFone(a);
    }
  } catch (err) { console.error('[identificador] mensagens:', String(err.message).slice(0, 120)); }
  try {
    const j = await pedir('chat/whatsappNumbers', { numbers: [jid] });
    const n = (Array.isArray(j) ? j : []).find(x => x && String(x.number) === jid && ehNumero(x.jid));
    if (n) return normalizarFone(n.jid);
  } catch (err) { console.error('[identificador] números:', String(err.message).slice(0, 120)); }
  return null;
}

/* Conversas guardadas com o identificador. "55" + 14 dígitos ou mais é a forma
   errada de antes da correção (telefone não passa de 13): entra no conserto. */
const SEM_TELEFONE_NO_BANCO = 'or=(contato_fone.like.*@lid,contato_fone.like.55______________*)&deleted_at=is.null';
const identificadorDe = fone => (semTelefone(fone) ? String(fone) : `${String(fone).replace(/\D/g, '').slice(2)}@lid`);

/* Quem só tinha o identificador escreveu ao vivo, e agora com o telefone: é a
   mesma conversa, não uma nova. Só roda quando nasceria uma conversa. */
async function conversaDoIdentificador(e, fone) {
  try {
    const lista = await sb(e, `atend_conversas?${SEM_TELEFONE_NO_BANCO}&select=*&order=id.desc&limit=10`);
    for (const c of (lista || [])) {
      const f = await telefoneDoIdentificador(e, identificadorDe(c.contato_fone));
      if (f && variantesFone(f).includes(normalizarFone(fone))) return c;
    }
  } catch (err) { console.error('[identificador] conversa:', String(err.message).slice(0, 120)); }
  return null;
}

/* Conserta as conversas sem telefone: acha o número e junta com a conversa que
   a pessoa já tem (as mensagens vão para lá, e ela entra na fila se não está
   com um atendente); se não tem outra, só troca o identificador pelo número.
   Sem achar o número, fica com o identificador certo, que dá para responder.
   Devolve só os números das conversas. Sem aplicar, não muda nada. */
async function consertarSemTelefone(e, aplicar) {
  const feitas = [];
  for (const c of (await sb(e, `atend_conversas?${SEM_TELEFONE_NO_BANCO}&select=*&order=id.asc&limit=20`)) || []) {
    const lid = identificadorDe(c.contato_fone);
    const fone = await telefoneDoIdentificador(e, lid);
    const dona = fone ? await conversaPorFone(e, fone) : null;
    const x = { conversa: c.id, achou_telefone: !!fone, juntar_com: dona ? dona.id : null };
    feitas.push(x);
    if (!aplicar) continue;
    const mudar = (id, body) => sb(e, `atend_conversas?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body });
    const agora = new Date().toISOString();
    if (!dona) {
      const nome = /^\d{10,}$/.test(String(c.contato_nome || '')) ? (fone || 'Contato sem telefone') : c.contato_nome;
      await mudar(c.id, { contato_fone: fone || lid, contato_nome: nome });
      x.feito = fone ? 'telefone trocado' : 'identificador certo';
      continue;
    }
    await sb(e, `atend_mensagens?conversa_id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { conversa_id: dona.id } });
    const comAtendente = dona.coluna === 'atendimento' || (dona.coluna === 'aguardando' && dona.assumido_por);
    const maisNova = c.ultima_msg_em && (!dona.ultima_msg_em || Date.parse(c.ultima_msg_em) > Date.parse(dona.ultima_msg_em));
    await mudar(dona.id, {
      ...(maisNova ? { ultima_msg: c.ultima_msg, ultima_msg_em: c.ultima_msg_em } : {}),
      nao_lidas: (Number(dona.nao_lidas) || 0) + Math.max(1, Number(c.nao_lidas) || 0),
      ...(comAtendente
        ? { coluna: 'atendimento', bot_ativo: false, aguardando_desde: null, aviso_inatividade_em: null }
        : { coluna: 'fila', bot_ativo: false, fila_desde: c.fila_desde || agora, aguardando_desde: null, aviso_inatividade_em: null,
            // atendimento que já tinha acabado: começa outro, sem setor e sem dono
            ...(dona.coluna === 'resolvidos' ? { rating: null, setor: null, atendente_id: null, assumido_em: null, assumido_por: null } : {}) }),
    });
    await mudar(c.id, { deleted_at: agora, nao_lidas: 0, coluna: 'resolvidos' });
    x.feito = 'juntada';
  }
  return feitas;
}

// O histórico que a Evolution guarda entre duas horas: o que chegou e o que saiu. Erro é erro: nunca vira "não há mensagens".
async function historicoDoWhatsapp(e, desde, ate) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) throw new Error('Evolution não configurada.');
  const registros = [];
  for (let pagina = 1; pagina <= 50; pagina++) {
    const r = await fetchComPrazo(`${e.EVO_URL}/chat/findMessages/${e.EVO_INST}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
      body: JSON.stringify({ where: { messageTimestamp: { gte: new Date(desde).toISOString(), lte: new Date(ate).toISOString() } }, page: pagina, offset: 100 }),
    }, 20000);
    if (!r.ok) throw new Error(`Evolution ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const j = await r.json().catch(() => null);
    const lote = Array.isArray(j?.messages?.records) ? j.messages.records : (Array.isArray(j) ? j : null);
    if (!lote) throw new Error('a Evolution respondeu sem a lista de mensagens');
    registros.push(...lote);
    const paginas = Number(j?.messages?.pages) || 0;
    if (lote.length < 100 || (paginas && pagina >= paginas)) break;
  }
  return registros;
}

/* MENSAGENS QUE CHEGARAM COM O SISTEMA FORA DO AR
   Em 06–07/12/2026 a Vercel pausou a conta (plano gratuito estourado) e o
   webhook da Evolution recebeu "402" a noite toda: o que os clientes mandaram
   não entrou no MoviTalk. A Evolution guarda o histórico, então aqui o que faltou
   entra pelo mesmo caminho do webhook, em modo recuperação: com o horário
   original, sem robô e sem nada que fale com o cliente, e a conversa vai para a
   fila humana com um recado. Só mensagens RECEBIDAS de contato (não grupo, não
   status); já existente (mesmo wa_id) é pulada, então pode rodar de novo. */
async function recuperarMensagens(e, { desde, ate, importar = false, prazoAte = Date.now() + 45000 }) {
  const registros = await historicoDoWhatsapp(e, desde, ate);
  const quando = x => Date.parse(horaDaMensagemWa(x) || '') || 0;
  const recebidas = registros.filter(x => x && x.key && x.key.id && !x.key.fromMe
    && /@(s\.whatsapp\.net|lid)$/.test(String(x.key.remoteJid || ''))
    && quando(x) >= desde && quando(x) <= ate);
  const ids = [...new Set(recebidas.map(x => String(x.key.id)))];
  const ja = new Set();
  for (let i = 0; i < ids.length; i += 40) {
    const lista = ids.slice(i, i + 40).map(id => `"${id.replace(/["\\]/g, '')}"`).join(',');
    for (const m of (await sb(e, `atend_mensagens?wa_id=in.(${encodeURIComponent(lista)})&select=wa_id`) || [])) ja.add(m.wa_id);
  }
  const faltando = recebidas.filter(x => !ja.has(String(x.key.id))).sort((a, b) => quando(a) - quando(b));
  const tipos = {};
  for (const x of faltando) { const t = String(x.messageType || 'outro').slice(0, 40); tipos[t] = (tipos[t] || 0) + 1; }
  // o histórico traz só o identificador (xxxx@lid) de alguns contatos: acha o
  // telefone antes, para a mensagem entrar na conversa certa
  const telefones = new Map();
  for (const x of faltando) {
    const jid = foneDoAviso(x);
    if (!semTelefone(jid)) continue;
    if (!telefones.has(jid)) telefones.set(jid, await telefoneDoIdentificador(e, jid));
    if (telefones.get(jid)) x.key.remoteJidAlt = `${telefones.get(jid)}@s.whatsapp.net`;
  }
  const resumo = {
    no_periodo: registros.length, recebidas: recebidas.length, ja_no_movitalk: recebidas.length - faltando.length,
    faltando: faltando.length, conversas: new Set(faltando.map(x => x.key.remoteJid)).size, tipos,
    so_identificador: telefones.size, telefone_achado: [...telefones.values()].filter(Boolean).length,
  };
  if (!importar) return resumo;
  let importadas = 0, puladas = 0, erros = 0;
  const porConversa = new Map();
  for (const x of faltando) {
    if (Date.now() > prazoAte) { resumo.continua = true; break; }
    try {
      const r = await tratarWebhook(e, { event: 'messages.upsert', data: x, recuperacao: true });
      if (r && r.recuperada) { importadas++; porConversa.set(r.conversa_id, (porConversa.get(r.conversa_id) || 0) + 1); }
      else puladas++;
    } catch (err) { erros++; console.error('[recuperar mensagens]', String(err.message).slice(0, 160)); }
  }
  for (const [cid, n] of porConversa) {
    await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal', body: {
      conversa_id: cid, direcao: 'sys', origem: 'recuperacao', tipo: 'texto',
      conteudo: `📥 ${n === 1 ? 'A mensagem acima chegou' : `As ${n} mensagens acima chegaram`} com o sistema fora do ar e ${n === 1 ? 'foi recuperada' : 'foram recuperadas'} agora. O robô não respondeu: responda por aqui.`,
    } }).catch(err => console.error('[recuperar mensagens] recado:', err.message));
  }
  return { ...resumo, importadas, puladas, erros, conversas_importadas: porConversa.size };
}

// no card cabe uma linha: sem quebra e sem os asteriscos do negrito
const resumoDoCard = t => String(t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

/* BALÕES EM BRANCO
   O que chegou antes de o MoviTalk conhecer contato, enquete, mensagem com
   botões etc. ficou gravado sem texto. A Evolution guarda a mensagem inteira:
   aqui cada balão vazio é procurado lá pelo id e ganha o texto que teria hoje.
   Só mexe em balão que continua vazio, não abre conversa, não muda horário e não
   fala com ninguém. Sem aplicar, só conta — e a conta leva o NOME dos tipos,
   nunca o conteúdo. */
async function mensagemNaEvolution(e, waId) {
  const r = await fetchComPrazo(`${e.EVO_URL}/chat/findMessages/${e.EVO_INST}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
    body: JSON.stringify({ where: { key: { id: waId } }, page: 1, offset: 5 }),
  }, 15000);
  if (!r.ok) throw new Error(`Evolution ${r.status}`);
  const j = await r.json().catch(() => null);
  const lista = Array.isArray(j?.messages?.records) ? j.messages.records : (Array.isArray(j) ? j : []);
  return lista.find(x => x && x.key && String(x.key.id) === String(waId)) || null;
}
/* Correção que chega trancada (ver _wa_conteudo.js): busca a mensagem original na
   Evolution, tira dela a chave e abre. { alvo, texto }, ou null se não der. */
async function abrirCorrecao(e, d, trancada, outrosJids = []) {
  try {
    const original = await mensagemNaEvolution(e, trancada.alvo);
    const segredo = original?.message?.messageContextInfo?.messageSecret;
    if (!segredo) return null;
    const de = k => [k?.remoteJid, k?.remoteJidAlt, k?.senderPn, k?.senderLid, k?.participant, k?.participantAlt];
    const texto = abrirEdicao(trancada, segredo, [...de(d?.key), ...de(original.key), d?.senderPn, ...outrosJids]);
    return texto ? { alvo: trancada.alvo, texto } : null;
  } catch (err) { console.error('[correção]', String(err.message).slice(0, 120)); return null; }
}
// a foto em alta repete uma que já entrou? (ver versaoEmAlta)
async function jaTemAFoto(e, bruta) {
  const mae = versaoEmAlta(bruta);
  return !!mae && !!(await sbUm(e, `atend_mensagens?wa_id=eq.${encodeURIComponent(mae)}&select=id&limit=1`).catch(() => null));
}
const EM_BRANCO = 'direcao=eq.in&tipo=eq.texto&midia_url=is.null&excluido_em=is.null&or=(conteudo.is.null,conteudo.eq.)';
async function traduzirEmBranco(e, { aplicar = false, prazoAte = Date.now() + 45000 } = {}) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) throw new Error('Evolution não configurada.');
  const fila = await sb(e, `atend_mensagens?${EM_BRANCO}&wa_id=not.is.null&select=id,conversa_id,wa_id&order=id.desc&limit=300`) || [];
  const r = { em_branco: fila.length, nao_achadas: 0, tipos: {}, viram: {}, arrumadas: 0, erros: 0 };
  const somar = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const doCard = new Map();     // a mais nova de cada conversa: só ela pode estar no card
  for (const l of fila) if (!doCard.has(l.conversa_id)) doCard.set(l.conversa_id, l.id);
  const uma = async l => {
    const x = await mensagemNaEvolution(e, l.wa_id);
    if (!x) { r.nao_achadas++; return; }
    somar(r.tipos, nomeDoTipo(x.message));
    const { msg, umaVez, caminho } = abrirMensagem(x.message);
    const repetida = await jaTemAFoto(e, x.message);
    const tipo = repetida ? 'texto' : tipoDaMensagem(msg), texto = repetida ? '' : textoDoCliente(msg);
    const outro = repetida ? { tipo: 'foto em alta repetida', texto: '🖼️ A mesma foto, em alta.' }
      : tipo === 'texto' && !texto ? descreverMensagem(msg, umaVez, x.messageType) : null;
    // a correção antiga fica no próprio balão: mostra para o que ele mudou, sem
    // mexer agora numa mensagem de semanas atrás
    const trancada = edicaoTrancada(msg), correcao = trancada && await abrirCorrecao(e, x, trancada);
    if (correcao) { outro.tipo = 'correção aberta'; outro.texto = `✏️ *Corrigiu a mensagem para:* ${correcao.texto}`; }
    somar(r.viram, ehAvisoTecnico(msg) ? 'aviso interno' : outro ? outro.tipo : tipo);
    if (!aplicar) return;
    const corpo = { conteudo: texto || (outro ? outro.texto : tipo === 'localizacao' ? rotuloLocalizacao(localizacaoDaMensagem(msg)) : '') };
    if (ehAvisoTecnico(msg)) corpo.conteudo = '⚙️ Aviso interno do WhatsApp, sem mensagem.';
    else if (tipo === 'localizacao') { corpo.tipo = tipo; corpo.localizacao = localizacaoDaMensagem(msg); }
    else if (tipo !== 'texto') {
      corpo.tipo = tipo;
      corpo.conteudo = corpo.conteudo || ROTULO_MIDIA[tipo] || '';
      corpo.midia_url = await guardarMidia(e, l.conversa_id, l.wa_id, await baixarMidia(e, l.wa_id, precisaMandarAberta(caminho) ? msg : null));
    }
    const feito = await sb(e, `atend_mensagens?id=eq.${l.id}&${EM_BRANCO}`, { method: 'PATCH', prefer: 'return=representation', body: corpo });
    if (!Array.isArray(feito) || !feito.length) return;
    r.arrumadas++;
    if (doCard.get(l.conversa_id) === l.id) {
      await sb(e, `atend_conversas?id=eq.${l.conversa_id}&or=(ultima_msg.is.null,ultima_msg.eq.)`, {
        method: 'PATCH', prefer: 'return=minimal', body: { ultima_msg: resumoDoCard(corpo.conteudo) },
      });
    }
  };
  const resto = [...fila];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (resto.length && Date.now() < prazoAte) {
      const l = resto.shift();
      try { await uma(l); } catch (err) { r.erros++; console.error('[em branco]', l.id, String(err.message).slice(0, 120)); }
    }
  }));
  if (resto.length) r.faltou = resto.length;
  return r;
}

/* O texto de uma mensagem do WhatsApp, onde quer que ele venha. */
function textoDaMensagem(msg) {
  msg = abrirMensagem(msg).msg;
  return String(msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption
    || msg.videoMessage?.caption || msg.documentMessage?.caption || '').trim();
}

/* Eco do WhatsApp para uma mensagem que SAIU daqui (send.message, ou upsert
   com fromMe). Se a mensagem já tem o id do WhatsApp, nada a fazer. Se não
   tem, é a que ficou "enviando" (o envio estourou o prazo aqui, mas chegou)
   ou "não enviada": o eco prova que saiu, e ela ganha o id e o risquinho. */
async function confirmarEcoProprio(e, body) {
  const bruto = body.data || body.message || body;
  const d = (Array.isArray(bruto) ? bruto[0] : bruto) || {};
  const key = d.key || {};
  const waId = key.id || null;
  const jid = String(key.remoteJid || '');
  if (!waId || !jid || jid.includes('@g.us') || jid.includes('broadcast')) return { ok: true, ignorado: 'mensagem própria' };
  const ja = await sbUm(e, `atend_mensagens?wa_id=eq.${encodeURIComponent(waId)}&select=id&limit=1`).catch(() => null);
  if (ja) return { ok: true, ignorado: 'mensagem própria' };
  const fone = foneDoAviso(d), texto = textoDaMensagem(d.message);
  if (!fone || !texto) return { ok: true, ignorado: 'mensagem própria' };
  const conversa = await conversaPorFone(e, fone, 'id').catch(() => null);
  if (!conversa) return { ok: true, ignorado: 'mensagem própria' };
  const desde = new Date(Date.now() - 30 * 60000).toISOString();
  const pend = await sb(e, `atend_mensagens?conversa_id=eq.${conversa.id}&direcao=in.(out,bot)&status=in.(enviando,erro)`
    + `&wa_id=is.null&created_at=gt.${encodeURIComponent(desde)}&select=id,conteudo&order=created_at.asc&limit=20`).catch(() => []);
  const iguais = (pend || []).filter(m => String(m.conteudo || '').trim() === texto);
  // duas pendentes com o mesmo texto ("ok", "ok"): não há como saber de qual é
  // o eco. Melhor deixar as duas como estão do que pôr o id na errada — a
  // resposta do próprio envio dá o id certo a cada uma
  if (iguais.length !== 1) return { ok: true, ignorado: 'mensagem própria' };
  const alvo = iguais[0];
  await sb(e, `atend_mensagens?id=eq.${alvo.id}&wa_id=is.null`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { wa_id: waId, status: 'enviado', erro: null, status_em: new Date().toISOString() },
  });
  return { ok: true, confirmada: alvo.id };
}

/* O motivo da recusa em português de atendente: a Evolution devolve JSON cru. */
function motivoDoEnvio(txt) {
  const t = String(txt || '');
  if (/"exists"\s*:\s*false/i.test(t)) return 'Este número não tem WhatsApp (ou está escrito errado).';
  if (/bloqueado no MoviTalk/i.test(t)) return t;
  if (/^Evolution (\d+)/.test(t)) return `O WhatsApp recusou a mensagem (${t.match(/^Evolution (\d+)/)[1]}). Tente de novo; se repetir, confira a conexão em Integrações.`;
  return t.slice(0, 300);
}

/* Manda uma mensagem que JÁ está na conversa (status "enviando").
   - deu certo: ganha o id do WhatsApp e vira "enviado" (se o eco ou o ACK não
     chegaram antes);
   - prazo estourado: não é falha certa — o WhatsApp pode ter recebido e o eco
     confirma depois. Fica "enviando", com o aviso para conferir;
   - recusada (desconectado, número inválido, bloqueado): vira "não enviada",
     com o motivo, e o atendente reenvia com um clique. */
async function enviarMensagemGravada(e, linha, fone, texto, opts = {}) {
  let env = null, falha = null;
  try { env = await waEnviar(e, fone, texto, opts); } catch (err) { falha = err; }
  const agora = new Date().toISOString();
  if (!falha) {
    const waId = idDaEvolution(env);
    const corpo = { wa_id: waId, status: 'enviado', erro: null, status_em: agora };
    const feito = await sb(e, `atend_mensagens?id=eq.${linha.id}&status=in.(enviando,erro)`, { method: 'PATCH', body: corpo })
      .catch(err => { console.error('[envio] confirmar:', err.message); return null; });
    if (feito === null && waId) {
      // o id já está noutra linha (o id do WhatsApp é único no banco): a
      // mensagem saiu, então confirma sem ele — melhor que o relógio eterno
      delete corpo.wa_id;
      await sb(e, `atend_mensagens?id=eq.${linha.id}&status=in.(enviando,erro)`, { method: 'PATCH', prefer: 'return=minimal', body: corpo }).catch(() => {});
    } else if (waId && Array.isArray(feito) && !feito.length) {
      // o eco ou o ACK chegaram antes desta resposta e já avançaram o status
      await sb(e, `atend_mensagens?id=eq.${linha.id}&wa_id=is.null`, { method: 'PATCH', prefer: 'return=minimal', body: { wa_id: waId } }).catch(() => {});
    }
    return { ok: true, waId };
  }
  const bruto = String(falha.message || falha);
  if (/^Tempo esgotado/.test(bruto)) {
    await sb(e, `atend_mensagens?id=eq.${linha.id}&status=eq.enviando`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: { erro: 'O WhatsApp demorou para responder. Confira no celular se chegou antes de reenviar.' },
    }).catch(() => {});
    return { ok: true, pendente: true };
  }
  const motivo = motivoDoEnvio(bruto);
  if (motivo !== bruto) console.error('[envio] recusado:', bruto.slice(0, 300));
  await sb(e, `atend_mensagens?id=eq.${linha.id}&status=in.(enviando,erro)`, {
    method: 'PATCH', prefer: 'return=minimal', body: { status: 'erro', erro: motivo.slice(0, 300), status_em: agora },
  }).catch(() => {});
  return { falhou: true, erro: motivo };
}

// O id que o WhatsApp devolve é o que permite CITAR essa mensagem depois.
function idDaEvolution(resp) {
  return resp?.key?.id || resp?.data?.key?.id || resp?.messageId || resp?.id || null;
}

// ============================================================================
// BLOQUEIO DE CONTATO (spam)
// ----------------------------------------------------------------------------
// Número bloqueado não entra: a mensagem dele não abre card, não acorda o bot,
// não toca bipe e não reabre a conversa — só conta a tentativa. E nada sai
// para ele (resposta do atendente, régua, campanha, aviso) até desbloquear.
// A lista mora em atend_bloqueios, que só o servidor escreve; a conversa ganha
// bloqueado_em para o painel mostrar o estado sem consultar outra tabela.
// Opcionalmente o número é bloqueado também no próprio WhatsApp (Evolution
// chat/updateBlockStatus): aí ele nem consegue mandar a mensagem.
// ============================================================================
async function contatoBloqueado(e, fone) {
  const vs = variantesFone(fone).filter(v => /^\d{10,15}$/.test(v));
  if (!vs.length) return null;
  try {
    return await sbUm(e, `atend_bloqueios?fone=in.(${vs.join(',')})&select=id,fone,tentativas&limit=1`);
  } catch (err) {
    // tabela ausente ou banco lento: o bloqueio nunca pode derrubar o atendimento
    console.error('[bloqueio] consulta:', err.message);
    return null;
  }
}

async function exigirNaoBloqueado(e, fone) {
  if (await contatoBloqueado(e, fone)) {
    throw new Error('Este número está bloqueado no MoviTalk. Desbloqueie o contato para enviar mensagens a ele.');
  }
}

// o que o bloqueado tentou mandar, em uma linha: a lista mostra quem insiste
function previaBloqueada(msg) {
  const t = String(msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption
    || msg.videoMessage?.caption || msg.documentMessage?.caption || '').replace(/\s+/g, ' ').trim();
  if (t) return t.slice(0, 200);
  if (msg.imageMessage) return '[imagem]';
  if (msg.audioMessage) return '[áudio]';
  if (msg.videoMessage) return '[vídeo]';
  if (msg.documentMessage) return '[documento]';
  if (msg.stickerMessage) return '[figurinha]';
  if (msg.reactionMessage) return '[reação]';
  if (msg.locationMessage || msg.liveLocationMessage) return '[localização]';
  return '[mensagem]';
}

async function registrarTentativaBloqueada(e, b, msg) {
  await sb(e, `atend_bloqueios?id=eq.${b.id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { tentativas: (Number(b.tentativas) || 0) + 1, ultima_tentativa: new Date().toISOString(), ultimo_texto: previaBloqueada(msg || {}) },
  }).catch(err => console.error('[bloqueio] tentativa:', err.message));
}

// Bloqueia também no WhatsApp. A Evolution confere se o número existe e acha a
// forma certa dele (com ou sem o 9), então manda-se o número como está.
async function bloqueioNoWhatsApp(e, fone, status) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) return { ok: false, erro: 'Evolution API não configurada' };
  try {
    await evoPost(e, 'chat/updateBlockStatus', { number: normalizarFone(fone), status }, 20000, 2);
    return { ok: true, erro: null };
  } catch (err) {
    return { ok: false, erro: String(err.message || err).slice(0, 300) };
  }
}

async function notaNaConversa(e, ids, user, texto) {
  for (const id of ids.slice(0, 5)) {
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: { conversa_id: id, direcao: 'sys', autor_id: user.id, autor_nome: user.nome || null, conteudo: texto },
    }).catch(err => console.error('[bloqueio] nota:', err.message));
  }
}

/* ===== Nota de fim de atendimento =====
   Quem abria uma conversa resolvida via a despedida — ou nada, quando ela foi
   encerrada em silêncio — e não tinha como saber que o atendimento acabou,
   quem encerrou nem o que o cliente recebeu. A nota fica só no painel:
   direção 'sys' nunca sai para o WhatsApp. A primeira linha é o título da
   faixa e a segunda o detalhe; `origem: 'encerramento'` é o que o painel usa
   para desenhar a faixa de fim de atendimento. Falhar aqui não desfaz nada:
   a conversa já foi encerrada, só fica sem a anotação. Devolve o texto
   gravado (null se não gravou): o painel mostra a faixa na hora, sem esperar
   a thread recarregar. */
async function notaEncerramento(e, conversaId, titulo, detalhe, autor = null) {
  if (!conversaId) return null;
  const conteudo = [titulo, detalhe].filter(Boolean).join('\n').slice(0, 400);
  try {
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: {
        conversa_id: conversaId, direcao: 'sys', origem: 'encerramento',
        autor_id: (autor && autor.id) || null, autor_nome: (autor && autor.nome) || null,
        conteudo,
      },
    });
    return conteudo;
  } catch (err) {
    console.error('[atendimento] nota de encerramento:', err.message);
    return null;
  }
}

// O título diz QUEM finalizou: o atendente pelo nome, o fluxo do bot, a
// inatividade ou o próprio cliente. É a pergunta de quem abre a conversa.
const FIM_FLUXO = '🤖 Atendimento finalizado pelo fluxo';
const FIM_INATIVIDADE = '⏱️ Atendimento finalizado por inatividade';
const fimPorAtendente = user => `✅ Atendimento finalizado por ${(user && user.nome) || 'um atendente'}`;

// "pesquisa enviada", "mensagem do atendente e pesquisa enviadas" — curto de
// propósito: a faixa é para ler de relance. Todos os itens são femininos.
function enviadas(itens) {
  if (!itens.length) return '';
  const lista = itens.length === 1 ? itens[0] : `${itens.slice(0, -1).join(', ')} e ${itens[itens.length - 1]}`;
  return `${lista} ${itens.length === 1 ? 'enviada' : 'enviadas'}`;
}

/* Bloqueia pelo número da conversa (qualquer atendente que veja a conversa)
   ou por um número digitado (só admin: ele fecharia conversas de qualquer
   setor). Fecha as conversas desse número em silêncio, para o bot e cancela o
   que estava agendado — bloqueado não recebe nada. */
async function bloquearContato(e, user, body) {
  let conversa = null, fone = '';
  if (body.conversa_id) {
    const r = await conversaDoUsuario(e, user, body.conversa_id, 'id,setor,contato_fone,contato_nome');
    if (r.erro) return r;
    conversa = r.c;
    if (semTelefone(conversa.contato_fone)) return { erro: 400, msg: 'O WhatsApp ainda não informou o telefone deste contato. Bloqueie pelo celular da empresa.' };
    fone = normalizarFone(conversa.contato_fone);
  } else {
    if (!user.admin) return { erro: 403, msg: 'Só administrador bloqueia um número digitado. Bloqueie pela conversa (menu ⋯).' };
    fone = normalizarFone(body.fone);
  }
  if (!/^\d{12,15}$/.test(fone)) return { erro: 400, msg: 'Telefone inválido — use DDD e número.' };
  const vs = variantesFone(fone);
  if (!conversa) {
    conversa = await sbUm(e, `atend_conversas?contato_fone=in.(${vs.join(',')})&deleted_at=is.null`
      + `&select=id,contato_fone,contato_nome&order=ultima_msg_em.desc.nullslast&limit=1`).catch(() => null);
  }
  const agora = new Date().toISOString();
  const motivo = String(body.motivo || '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const quem = user.nome || user.email || 'atendente';

  // 1) a lista que a entrada de mensagens consulta — vale a partir daqui
  const salvo = await sbUm(e, 'atend_bloqueios?on_conflict=fone', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: {
      fone, contato_nome: (conversa && conversa.contato_nome) || null, conversa_id: (conversa && conversa.id) || null,
      motivo, bloqueado_por: user.id, bloqueado_por_nome: quem, created_at: agora,
      whatsapp_bloqueado: false, whatsapp_erro: null,
    },
  });

  // 2) no próprio WhatsApp (padrão): aí ele nem consegue mandar
  let whatsapp = { pedido: body.whatsapp !== false, ok: false, erro: null };
  if (whatsapp.pedido) {
    whatsapp = { pedido: true, ...(await bloqueioNoWhatsApp(e, fone, 'block')) };
    await sb(e, `atend_bloqueios?fone=eq.${fone}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: { whatsapp_bloqueado: whatsapp.ok, whatsapp_erro: whatsapp.erro },
    }).catch(() => {});
  }

  // 3) as conversas desse número saem da frente, sem mandar nada para ele
  const fechadas = await sb(e, `atend_conversas?contato_fone=in.(${vs.join(',')})&select=id`, {
    method: 'PATCH',
    body: {
      coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0, aguardando_desde: null,
      aviso_inatividade_em: null, bloqueado_em: agora, updated_by: user.id,
    },
  }) || [];
  const ids = fechadas.map(c => c.id);

  // 4) nada sai para ele: bot parado e agendamentos cancelados
  await sb(e, `atend_sessoes?contato_fone=in.(${vs.join(',')})`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
  let agendamentos = 0;
  if (ids.length) {
    const cancelados = await sb(e, `atend_agendamentos?conversa_id=in.(${ids.join(',')})&enviado_em=is.null&select=id`, { method: 'DELETE' }).catch(() => []);
    agendamentos = (cancelados || []).length;
  }

  await notaNaConversa(e, ids, user, `🚫 Contato bloqueado por ${quem}${motivo ? ' — ' + motivo : ''}`
    + (whatsapp.ok ? ' · bloqueado também no WhatsApp' : '')
    + (agendamentos ? ` · ${agendamentos} agendamento(s) cancelado(s)` : ''));
  return { bloqueio: { ...salvo, whatsapp_bloqueado: whatsapp.ok, whatsapp_erro: whatsapp.erro }, whatsapp, conversas: ids, agendamentos };
}

async function desbloquearContato(e, user, body) {
  let fone = '';
  if (body.conversa_id) {
    const r = await conversaDoUsuario(e, user, body.conversa_id, 'id,setor,contato_fone');
    if (r.erro) return r;
    fone = normalizarFone(r.c.contato_fone);
  } else if (body.id) {
    const b = await sbUm(e, `atend_bloqueios?id=eq.${Number(body.id)}&select=fone`);
    if (!b) return { erro: 404, msg: 'Esse bloqueio não existe mais.' };
    fone = b.fone;
  } else {
    fone = normalizarFone(body.fone);
  }
  if (!fone) return { erro: 400, msg: 'Telefone obrigatório.' };
  const vs = variantesFone(fone);
  const removidos = await sb(e, `atend_bloqueios?fone=in.(${vs.join(',')})`, { method: 'DELETE' }) || [];
  // só desfaz no WhatsApp o que foi feito lá
  const lado = removidos.find(b => b.whatsapp_bloqueado);
  const whatsapp = lado ? { pedido: true, ...(await bloqueioNoWhatsApp(e, lado.fone, 'unblock')) } : { pedido: false, ok: false, erro: null };
  const convs = await sb(e, `atend_conversas?contato_fone=in.(${vs.join(',')})&bloqueado_em=not.is.null&select=id`, {
    method: 'PATCH', body: { bloqueado_em: null, updated_by: user.id },
  }) || [];
  const ids = convs.map(c => c.id);
  await notaNaConversa(e, ids, user, `✅ Contato desbloqueado por ${user.nome || user.email || 'atendente'}`
    + (whatsapp.ok ? ' · desbloqueado também no WhatsApp' : ''));
  return { desbloqueado: removidos.length > 0, whatsapp, conversas: ids };
}

// ============================================================================
// IXC — leitura/escrita (mesmo padrão dos outros proxies do moviOn)
// Auth: Basic base64(IXC_USER:IXC_TOKEN) — o token sozinho NÃO funciona.
// ============================================================================
async function ixc(e, endpoint, params = {}, metodo = 'listar', ms = 20000) {
  if (!e.IXC_USER || !e.IXC_TOKEN) throw new Error('IXC não configurado (IXC_USER / IXC_TOKEN).');
  const auth = Buffer.from(`${e.IXC_USER}:${e.IXC_TOKEN}`).toString('base64');
  const r = await fetchComPrazo(`${e.IXC_URL}/webservice/v1/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${auth}`,
      ixcsoft: metodo,
    },
    body: JSON.stringify(params),
  }, ms);
  const txt = await r.text();
  if (!r.ok) throw new Error(`IXC ${r.status}: ${txt.slice(0, 300)}`);
  try { return JSON.parse(txt); } catch { return { raw: txt }; }
}

// O gateway (Sulcredi/IXC) devolve o PIX aninhado em profundidade variável.
// Procura recursivamente qualquer string EMV que comece com "0002".
// Envio de arquivo (boleto em PDF) e imagem (QR do Pix) pela Evolution.
// `media` vai em base64 puro, sem o prefixo data:.
async function waEnviarMidia(e, fone, { base64, tipo = 'document', mimetype, nomeArquivo, legenda }, { ms = 45000, tentativas = 3, diagnostico = true, limite = Infinity } = {}) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) throw new Error('Evolution API não configurada.');
  const limpo = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!limpo) throw new Error('Arquivo vazio.');
  await exigirNaoBloqueado(e, fone);
  return evoPost(e, 'message/sendMedia', {
    number: numeroWa(fone),
    mediatype: tipo,                        // 'document' | 'image' | 'video'
    mimetype: mimetype || (tipo === 'image' ? 'image/png' : 'application/pdf'),
    media: limpo,
    fileName: nomeArquivo || 'arquivo.pdf',
    caption: legenda || '',
  }, ms, tentativas, diagnostico, limite);
}

/* Áudio de voz tem endpoint PRÓPRIO na Evolution. Mandado por sendMedia, ele
   chega como arquivo anexado — o cliente vê um clipe para baixar em vez da
   bolha de voz com onda e velocidade. É a diferença entre "recebi um áudio"
   e "recebi um arquivo .ogg". */
async function waEnviarAudio(e, fone, base64) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) throw new Error('Evolution API não configurada.');
  const limpo = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!limpo) throw new Error('Áudio vazio.');
  await exigirNaoBloqueado(e, fone);

  // a rota aceita apenas number e audio; campo extra é recusado
  return evoPost(e, 'message/sendWhatsAppAudio',
    { number: numeroWa(fone), audio: limpo }, 45000);
}

// O IXC devolve o PDF do boleto em base64, mas a chave muda por versão.
function acharBase64(obj, prof = 0) {
  if (!obj || prof > 8) return null;
  if (typeof obj === 'string') {
    const s = obj.replace(/^data:[^;]+;base64,/, '').trim();
    return s.length > 500 && /^[A-Za-z0-9+/=\r\n]+$/.test(s) ? s : null;
  }
  if (Array.isArray(obj)) {
    for (const it of obj) { const r = acharBase64(it, prof + 1); if (r) return r; }
    return null;
  }
  if (typeof obj === 'object') {
    // dá preferência às chaves mais prováveis antes de varrer o resto
    for (const k of ['arquivo', 'base64', 'pdf', 'boleto', 'file', 'conteudo']) {
      if (obj[k]) { const r = acharBase64(obj[k], prof + 1); if (r) return r; }
    }
    for (const v of Object.values(obj)) { const r = acharBase64(v, prof + 1); if (r) return r; }
  }
  return null;
}

/* O CÓDIGO PIX TEM QUE CHEGAR INTEIRO
   O copia e cola é uma sequência de campos (id de 2 dígitos, tamanho de 2
   dígitos, valor) que termina no campo 63: o CRC16 de tudo o que vem antes. Um
   caractere a menos ou a mais e o banco recusa. Em dez/2026 clientes não
   conseguiam pagar: atendentes colavam códigos cortados (o código vazava do
   balão na tela e a seleção pegava só o pedaço visível) ou com texto junto. */
function crc16Pix(t) {
  let c = 0xFFFF;
  for (let i = 0; i < t.length; i++) {
    c ^= t.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
  }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
export function pixValido(pix) {
  const s = String(pix || '');
  if (!s.startsWith('000201')) return false;
  let p = 0;
  for (let n = 0; n < 40 && p + 4 <= s.length; n++) {
    const id = s.substr(p, 2), tam = s.substr(p + 2, 2);
    if (!/^\d\d$/.test(id) || !/^\d\d$/.test(tam)) return false;
    const L = Number(tam), val = s.substr(p + 4, L);
    if (val.length < L) return false;
    p += 4 + L;
    if (id === '63') return p === s.length && L === 4 && crc16Pix(s.slice(0, p - 4)) === val.toUpperCase();
  }
  return false;
}

function acharPix(obj, prof = 0) {
  if (!obj || prof > 8) return null;
  if (typeof obj === 'string') return /^0002[0-9A-Za-z]/.test(obj.trim()) && obj.length > 60 ? obj.trim() : null;
  if (Array.isArray(obj)) {
    for (const it of obj) { const r = acharPix(it, prof + 1); if (r) return r; }
    return null;
  }
  if (typeof obj === 'object') {
    for (const v of Object.values(obj)) { const r = acharPix(v, prof + 1); if (r) return r; }
  }
  return null;
}

// O código Pix carrega o endereço do banco dentro dele
// (…br.gov.bcb.pix…qrcodes.sulcredi.coop.br/…) e o WhatsApp pinta esse trecho
// de azul, como se fosse site. O cliente tocava, não abria nada e respondia
// "o link não está abrindo". Não dá para esconder o trecho: qualquer caractere
// a mais no código é copiado junto e o banco recusa. Então a explicação vai
// numa mensagem própria, logo ANTES do código, e o código continua sozinho.
const PIX_PASSOS = [
  'O código logo abaixo *não é um link*. Se um pedaço dele aparecer em azul, não toque: ele não abre página nenhuma.',
  '',
  '1️⃣ Toque e segure o código e escolha *Copiar*',
  '2️⃣ No app do seu banco, abra *Pix* › *Pix Copia e Cola*',
  '3️⃣ Cole o código e confirme o pagamento',
  '',
  '✅ A baixa é automática após o pagamento.',
];
export const PIX_ORIENTACAO = ['💠 *Como pagar com Pix copia e cola*', '', ...PIX_PASSOS].join('\n');

/* A IMAGEM DO QR NO ROBÔ, NA RÉGUA E NOS AVISOS
   A explicação vira a LEGENDA da imagem, em vez de uma mensagem a mais: estes
   envios são automáticos, e cada mensagem extra pesa no número da empresa. O
   código continua sozinho na mensagem seguinte. A imagem é um extra: uma
   tentativa, prazo curto e, se não sair, a explicação vai em texto como
   sempre foi — o código nunca depende dela. */
export const PIX_ORIENTACAO_QR = [
  '💠 *QR Code do Pix*',
  'Para pagar com outro aparelho, leia a imagem no app do seu banco.',
  '',
  '*Neste celular, use o Pix copia e cola*',
  ...PIX_PASSOS,
].join('\n');
const QR_EXTRA = Object.freeze({ ms: 10e3, tentativas: 1, diagnostico: false });
const midiaDoQr = img => ({ base64: img.b64, tipo: 'image', mimetype: img.mime, nomeArquivo: 'pix.' + img.ext });

// Para o bot: as duas mensagens na ordem certa. Com o QR, a primeira é a imagem
// com a explicação na legenda; `opcional` diz ao motor o que mandar sem ela.
function mensagensDoPix(pix, qr = null) {
  const img = qr ? imagemDoQr(qr) : null;
  return [
    img ? { texto: PIX_ORIENTACAO_QR, midia: { ...midiaDoQr(img), opcional: true, semMidia: PIX_ORIENTACAO } } : { texto: PIX_ORIENTACAO },
    { texto: pix },
  ];
}

// Para quem manda direto pela Evolution (régua, aviso, painel). A orientação
// falhar não segura o código: sem ela o cliente ainda paga; sem o código, não.
// Devolve o que saiu, com os ids, para o chamador gravar na conversa.
// `qr`: a imagem que o IXC devolveu, para ir junto (o botão "Pix + QR Code" NÃO
// passa: ele já manda a imagem antes). `limite`: hora em que a rodada acaba —
// a imagem só vai se couber no que sobra.
// corte: hora em que tudo tem de ter terminado. O código é o que conta: a imagem e a
// orientação sempre deixam tempo para ele. jaOrientou: a imagem (ou a orientação) já tinha
// ido, e só o código faltou: vai só ele
async function waEnviarPix(e, fone, pix, pausa, { qr = null, corte = Infinity, jaOrientou = false } = {}) {
  const saidas = [];
  const img = qr && !jaOrientou ? imagemDoQr(qr) : null;
  const msQr = Math.min(QR_EXTRA.ms, corte - 6e3 - Date.now());
  if (img && msQr >= 3e3) {
    try {
      const r = await waEnviarMidia(e, fone, { ...midiaDoQr(img), legenda: PIX_ORIENTACAO_QR }, { ...QR_EXTRA, ms: msQr });
      saidas.push({ texto: PIX_ORIENTACAO_QR, wa: idDaEvolution(r), imagem: img });
    } catch (err) { console.error('[pix] imagem do QR:', err.message); }
  }
  if (!saidas.length && !jaOrientou && corte - 6e3 - Date.now() >= 3e3) {
    try {
      const r = await waEnviar(e, fone, PIX_ORIENTACAO, { limite: corte - 6e3 });
      saidas.push({ texto: PIX_ORIENTACAO, wa: idDaEvolution(r) });
    } catch (err) { console.error('[pix] orientação:', err.message); }
  }
  if (saidas.length && pausa) await pausa();
  if (corte - Date.now() < 3e3) return { ok: false, saidas, erro: Object.assign(new Error('sem tempo'), { semTempo: true }) };
  try {
    const r = await waEnviar(e, fone, pix, { limite: corte });
    saidas.push({ texto: pix, wa: idDaEvolution(r) });
    return { ok: true, saidas };
  } catch (err) {
    return { ok: false, saidas, erro: err };
  }
}

// O que saiu, como mensagem da conversa. A imagem guarda a cópia, para o
// atendente ver o QR; é chamada depois do código, para nunca atrasá-lo.
async function mensagemDaSaida(e, conversaId, s) {
  if (!s.imagem) return { conteudo: s.texto, tipo: 'texto', wa_id: s.wa, status: 'enviado', midia_url: null };
  return { conteudo: s.texto, tipo: 'imagem', wa_id: s.wa, status: 'enviado',
    midia_url: await guardarSaida(e, conversaId, s.wa, s.imagem.b64, s.imagem.mime) };
}

// ============================================================================
// MÍDIA — baixa da Evolution e guarda no Storage do Supabase
// O webhook vem com base64:false, então o arquivo precisa ser buscado à parte.
// ============================================================================
// ============================================================================
// COMPRESSÃO DE MÍDIA PARA ARMAZENAMENTO
// ----------------------------------------------------------------------------
// Todo anexo — recebido do cliente ou enviado pelo atendente — acaba no bucket
// `atendimento` do Storage e fica lá para sempre: o histórico da conversa
// precisa dele. Sem passar por aqui, uma foto mandada COMO DOCUMENTO (o
// WhatsApp não recomprime essas) entra com os 5-8 MB originais da câmera, e
// meia dúzia de clientes fazendo isso por dia enche o plano sozinha.
//
// Tudo é puro JavaScript de propósito: a Vercel roda funções sem binário
// nativo, então sharp/ImageMagick estão fora. O custo é gastar CPU no
// redimensionamento (algumas centenas de ms para uma foto de celular), o que
// cabe folgado nos 60s da função.
//
// REGRA DE OURO: comprimir NUNCA pode perder o arquivo. Qualquer falha —
// formato exótico, JPEG CMYK, PDF cifrado, imagem gigante demais — devolve o
// original intacto. E o resultado só é aceito se realmente ficou menor.
// ============================================================================

// 1600px no lado maior é o que o próprio WhatsApp entrega numa foto normal:
// abre nítido no celular e no painel, e não guarda pixel que ninguém olha.
const MIDIA_LADO_MAX  = Number(process.env.ATEND_MIDIA_LADO || 1600);
const MIDIA_QUALIDADE = Number(process.env.ATEND_MIDIA_QUALIDADE || 72);
// acima disto nem tenta decodificar: 40 MP em JS puro é minuto de CPU
const MIDIA_PIXELS_MAX = 40e6;

/* Orientação EXIF do JPEG original.
   jpeg-js entrega os pixels crus e o re-encode joga o EXIF fora. Sem ler a
   orientação aqui, a foto tirada de lado — que o celular mostra em pé por
   causa da tag — voltaria deitada no painel. Leitura mínima: acha o APP1,
   confere "Exif\0\0", lê o TIFF header e procura a tag 0x0112. */
function orientacaoExif(buf) {
  try {
    if (buf[0] !== 0xFF || buf[1] !== 0xD8) return 1;
    let i = 2;
    while (i + 3 < buf.length) {
      if (buf[i] !== 0xFF) break;
      const marcador = buf[i + 1];
      const tam = buf.readUInt16BE(i + 2);
      if (marcador === 0xE1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
        const t = i + 10;                                  // início do TIFF header
        const le = buf.toString('latin1', t, t + 2) === 'II';
        const u16 = p => le ? buf.readUInt16LE(p) : buf.readUInt16BE(p);
        const u32 = p => le ? buf.readUInt32LE(p) : buf.readUInt32BE(p);
        const ifd = t + u32(t + 4);
        const n = u16(ifd);
        for (let k = 0; k < n; k++) {
          const campo = ifd + 2 + k * 12;
          if (u16(campo) === 0x0112) {
            const v = u16(campo + 8);
            return v >= 1 && v <= 8 ? v : 1;
          }
        }
        return 1;
      }
      if (marcador === 0xDA) break;                        // começou a imagem
      i += 2 + tam;
    }
  } catch { /* EXIF quebrado não é motivo para desistir da compressão */ }
  return 1;
}

/* Redução por média de área (box filter). Pegar 1 pixel a cada N seria mais
   rápido, mas serrilha texto — e metade do que chega aqui é foto de conta,
   comprovante e print de tela, onde o que importa é justamente ler o texto. */
function reduzir(px, w, h, nw, nh) {
  const out = Buffer.allocUnsafe(nw * nh * 4);
  const fx = w / nw, fy = h / nh;
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * fy)));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * fx)));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * w + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          r += px[i]; g += px[i + 1]; b += px[i + 2]; a += px[i + 3]; n++;
        }
      }
      const o = (y * nw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return out;
}

/* Aplica a orientação EXIF nos pixels já reduzidos (menos trabalho que girar
   a imagem inteira antes). 1 = normal e é o caso da imensa maioria. */
function girar(px, w, h, orient) {
  if (!orient || orient === 1) return { px, w, h };
  const trocaLados = orient >= 5;
  const nw = trocaLados ? h : w, nh = trocaLados ? w : h;
  const out = Buffer.allocUnsafe(nw * nh * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx, ny;
      switch (orient) {
        case 2: nx = w - 1 - x; ny = y; break;              // espelhado
        case 3: nx = w - 1 - x; ny = h - 1 - y; break;      // 180°
        case 4: nx = x;         ny = h - 1 - y; break;      // espelhado vertical
        case 5: nx = y;         ny = x; break;
        case 6: nx = h - 1 - y; ny = x; break;              // 90° horário
        case 7: nx = h - 1 - y; ny = w - 1 - x; break;
        case 8: nx = y;         ny = w - 1 - x; break;      // 90° anti-horário
        default: nx = x; ny = y;
      }
      const de = (y * w + x) * 4, para = (ny * nw + nx) * 4;
      out[para] = px[de]; out[para + 1] = px[de + 1];
      out[para + 2] = px[de + 2]; out[para + 3] = px[de + 3];
    }
  }
  return { px: out, w: nw, h: nh };
}

const escala = (w, h) => {
  const maior = Math.max(w, h);
  return maior > MIDIA_LADO_MAX ? MIDIA_LADO_MAX / maior : 1;
};

/* PNG com transparência vira JPEG com fundo preto se o alfa for ignorado.
   Print de tela e recibo quase sempre têm fundo branco — achatar contra
   branco é o que preserva a aparência. */
function achatarSobreBranco(px) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255) continue;
    const k = a / 255;
    px[i]     = Math.round(px[i]     * k + 255 * (1 - k));
    px[i + 1] = Math.round(px[i + 1] * k + 255 * (1 - k));
    px[i + 2] = Math.round(px[i + 2] * k + 255 * (1 - k));
    px[i + 3] = 255;
  }
  return px;
}

function comprimirJpeg(bytes) {
  const orient = orientacaoExif(bytes);
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, tolerantDecoding: true });
  if (!img || !img.width || !img.height) return null;
  if (img.width * img.height > MIDIA_PIXELS_MAX) return null;

  const k = escala(img.width, img.height);
  const nw = Math.max(1, Math.round(img.width * k)), nh = Math.max(1, Math.round(img.height * k));
  const menor = k < 1 ? reduzir(Buffer.from(img.data.buffer || img.data), img.width, img.height, nw, nh)
                      : Buffer.from(img.data.buffer || img.data);
  const g = girar(menor, nw, nh, orient);
  const saida = jpeg.encode({ data: g.px, width: g.w, height: g.h }, MIDIA_QUALIDADE);
  return { bytes: Buffer.from(saida.data), mimetype: 'image/jpeg' };
}

function comprimirPng(bytes) {
  const img = PNG.sync.read(bytes);
  if (!img || !img.width || !img.height) return null;
  if (img.width * img.height > MIDIA_PIXELS_MAX) return null;

  const k = escala(img.width, img.height);
  const nw = Math.max(1, Math.round(img.width * k)), nh = Math.max(1, Math.round(img.height * k));
  const px = k < 1 ? reduzir(img.data, img.width, img.height, nw, nh) : Buffer.from(img.data);
  // vira JPEG: PNG guarda cada pixel sem perda, e foto/print em PNG chega a
  // ocupar dez vezes o mesmo conteúdo em JPEG
  const saida = jpeg.encode({ data: achatarSobreBranco(px), width: nw, height: nh }, MIDIA_QUALIDADE);
  return { bytes: Buffer.from(saida.data), mimetype: 'image/jpeg' };
}

/* PDF: reescreve o arquivo com object streams, que é o que junta os objetos
   internos num bloco comprimido. Não mexe nas imagens de dentro — para isso
   seria preciso um rasterizador — mas boleto, contrato e comprovante gerados
   por sistema costumam sair sem essa otimização e encolhem de verdade. */
/* O que dá para comprimir num boleto sem ferramenta externa.
   Medido num boleto só de texto: reescrever com fluxos de objeto sozinho ganha
   0% — a biblioteca já grava assim. O que sobra de verdade é jogar fora os
   metadados que o gerador do banco carimba (título, autor, produtor, palavras-
   chave), o que dá ~7%. Não é muito, e prometer mais seria mentira: pdf-lib não
   recomprime imagem embutida nem faz subconjunto de fonte, que é onde estaria o
   ganho grande. A economia de verdade vem da deduplicação por conteúdo, logo
   abaixo — o mesmo boleto sai no lembrete, no dia do vencimento e na 2ª via, e
   agora ocupa espaço uma vez só. */
/* pdf-lib custa ~120 ms de CPU só para carregar — quase tudo o que o MoviTalk
   gastava para "acordar" a cada instância nova (e a Vercel cobra essa CPU; o
   plano gratuito estourou em 12/2026). Ela só serve aqui: carrega na primeira
   vez que um PDF precisa ser comprimido. */
let _pdfLib = null;
const pdfLib = () => (_pdfLib ||= import('pdf-lib'));
async function comprimirPdf(bytes) {
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false,
  });
  try {
    doc.setTitle(''); doc.setAuthor(''); doc.setSubject('');
    doc.setKeywords([]); doc.setProducer(''); doc.setCreator('');
  } catch { /* PDF que não deixa mexer nos metadados: segue sem essa parte */ }
  const saida = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return { bytes: Buffer.from(saida), mimetype: 'application/pdf' };
}

/* Ponto único por onde passa tudo que vai para o Storage.
   Devolve sempre algo utilizável: no pior caso, o arquivo original. */
async function otimizarMidia(bytes, mimetype) {
  const entrada = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const mime = String(mimetype || '').split(';')[0].trim().toLowerCase();
  const base = { bytes: entrada, mimetype: mimetype || 'application/octet-stream', antes: entrada.length, depois: entrada.length };

  let r = null;
  try {
    if (mime === 'image/jpeg' || mime === 'image/jpg') r = comprimirJpeg(entrada);
    else if (mime === 'image/png') r = comprimirPng(entrada);
    else if (mime === 'application/pdf') r = await comprimirPdf(entrada);
    else return { ...base, motivo: 'formato sem compressão aplicável' };
  } catch (err) {
    // arquivo corrompido, CMYK exótico, PDF cifrado: guarda o original
    return { ...base, motivo: 'falhou: ' + String(err && err.message).slice(0, 120) };
  }

  if (!r || !r.bytes || !r.bytes.length) return { ...base, motivo: 'sem resultado' };
  // só troca se ganhou de verdade: reescrever para economizar 2% não paga o
  // risco de perder qualidade nem o de trocar um arquivo bom por um duvidoso
  if (r.bytes.length >= entrada.length * 0.95) return { ...base, motivo: 'já estava otimizado' };

  return {
    bytes: r.bytes, mimetype: r.mimetype,
    antes: entrada.length, depois: r.bytes.length,
    motivo: 'comprimido',
  };
}

const emKB = n => Math.round(n / 1024) + ' KB';

async function baixarMidia(e, waId, aberta = null) {
  const r = await fetch(`${e.EVO_URL}/chat/getBase64FromMediaMessage/${e.EVO_INST}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
    // `aberta`: a mensagem já sem o envelope, quando é um que a Evolution não abre
    body: JSON.stringify({ message: { key: { id: waId }, ...(aberta ? { message: aberta } : {}) }, convertToMp4: false }),
  });
  if (!r.ok) throw new Error(`Evolution mídia ${r.status}`);
  const d = await r.json();
  const b64 = d?.base64 || d?.media || null;
  if (!b64) throw new Error('Evolution não devolveu o arquivo');
  // base64 ocupa ~4/3 do arquivo: mede aqui, antes de decodificar
  const bytes = Math.floor(b64.length * 3 / 4);
  if (bytes > MIDIA_TETO_MB * 1048576) {
    throw new Error(`arquivo de ${emKB(bytes)} acima do teto de ${MIDIA_TETO_MB} MB`);
  }
  return {
    base64: b64.includes(',') ? b64.split(',').pop() : b64,
    mimetype: d?.mimetype || 'application/octet-stream',
    fileName: d?.fileName || null,
  };
}

const EXT_POR_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/aac': 'aac', 'audio/webm': 'webm', 'audio/ogg; codecs=opus': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/3gpp': '3gp',
  // figurinha do WhatsApp é webp (estática ou animada)
  'application/vnd.ms-excel': 'xls', 'text/plain': 'txt',
};

// ---------------------------------------------------------------------------
// ARMAZENAMENTO — Cloudflare R2, endereçado por conteúdo
// ---------------------------------------------------------------------------
// O R2 não cobra egresso, que é o que pesa aqui: cada anexo aberto no painel é
// uma leitura. As credenciais são as mesmas que a assinatura de contratos já
// usa (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET).
//
// A CHAVE É O HASH DO CONTEÚDO. O mesmo boleto sai três vezes para o mesmo
// cliente — lembrete três dias antes, aviso no dia do vencimento, 2ª via pedida
// no bot — e antes ocuparia três vezes o espaço. Com o conteúdo virando a
// chave, o segundo e o terceiro envio apontam para o arquivo que já está lá.
// Vale entre clientes diferentes também, quando o documento é igual.
//
// O caminho gravado na mensagem leva o prefixo `r2:` para o leitor saber onde
// procurar. Mensagem antiga, sem prefixo, continua sendo lida do Storage do
// Supabase — nada precisa ser migrado para o painel voltar a funcionar.
const R2_PREFIXO = 'r2:';

function r2Ligado(e) { return !!(e.R2_CONTA && e.R2_ID && e.R2_CHAVE); }

function r2Cliente(e) {
  return {
    cli: new AwsClient({ accessKeyId: e.R2_ID, secretAccessKey: e.R2_CHAVE }),
    base: `https://${e.R2_CONTA}.r2.cloudflarestorage.com/${e.R2_BUCKET}`,
  };
}

/* Sobe para o R2 pulando o que já está lá. O HEAD antes do PUT existe por
   dinheiro: no R2 a escrita é operação de classe A e custa cerca de dez vezes
   mais que a leitura. Num dia de cobrança em massa, a maioria dos boletos se
   repete. */
async function r2Guardar(e, chave, bytes, contentType, signal) {
  const { cli, base } = r2Cliente(e);
  const url = `${base}/${chave}`;
  try {
    const ja = await cli.fetch(url, { method: 'HEAD', signal });
    if (ja.ok) return { chave, reaproveitado: true };
  } catch { /* não deu para conferir: segue e grava */ }
  const r = await cli.fetch(url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes, signal });
  if (!r.ok) throw new Error(`R2 ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return { chave, reaproveitado: false };
}

async function r2Assinar(e, chave, segundos = 3600) {
  const { cli, base } = r2Cliente(e);
  const url = new URL(`${base}/${chave}`);
  url.searchParams.set('X-Amz-Expires', String(segundos));
  const assinado = await cli.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
  return assinado.url;
}

// prazoMs: quanto pode demorar para subir (conta só o envio, não a compressão). Sem ele, espera o que for
async function guardarMidia(e, conversaId, waId, arq, prazoMs = 0) {
  // Comprime ANTES de subir. O anexo fica guardado enquanto a conversa
  // existir: o que entra aqui grande fica grande para sempre. Foto mandada
  // como documento (o WhatsApp não recomprime essas) chega com os 5-8 MB da
  // câmera e sai com algumas centenas de KB, sem diferença visível no painel.
  const otim = await otimizarMidia(Buffer.from(arq.base64, 'base64'), arq.mimetype);
  if (otim.motivo === 'comprimido') {
    console.log(`[midia] ${arq.mimetype} ${emKB(otim.antes)} → ${emKB(otim.depois)} (${otim.mimetype})`);
  } else if (otim.motivo && otim.motivo.startsWith('falhou')) {
    console.error(`[midia] ${arq.mimetype}: ${otim.motivo} — guardando o original`);
  }
  if (otim.bytes.length > MIDIA_TETO_MB * 1048576) {
    throw new Error(`arquivo de ${emKB(otim.bytes.length)} acima do teto de ${MIDIA_TETO_MB} MB`);
  }
  const ext = EXT_POR_MIME[otim.mimetype.split(';')[0]] || 'bin';

  if (r2Ligado(e)) {
    const hash = crypto.createHash('sha256').update(otim.bytes).digest('hex');
    // dois níveis de pasta pelo começo do hash: milhares de arquivos num
    // prefixo só deixam qualquer listagem do bucket impraticável
    const chave = `midia/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.${ext}`;
    const r = await r2Guardar(e, chave, otim.bytes, otim.mimetype, prazoMs ? AbortSignal.timeout(prazoMs) : undefined);
    if (r.reaproveitado) console.log(`[midia] já existia no R2, não ocupou espaço novo: ${chave}`);
    return R2_PREFIXO + chave;
  }

  const caminho = `conversas/${conversaId}/${Date.now()}-${(waId || 'sem-id').slice(-12)}.${ext}`;
  const r = await fetch(`${e.SUPA_URL}/storage/v1/object/atendimento/${caminho}`, {
    method: 'POST', signal: prazoMs ? AbortSignal.timeout(prazoMs) : undefined,
    headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': otim.mimetype },
    body: otim.bytes,
  });
  if (!r.ok) throw new Error(`Storage ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return caminho;
}

/* Guarda uma cópia do anexo que NÓS mandamos, para o painel poder mostrá-lo.
   O que o cliente recebe sai daqui em base64 direto para a Evolution; sem esta
   cópia não sobra nada do nosso lado, e a conversa no MoviTalk mostrava só a
   legenda ("Boleto em PDF 📄") como se fosse uma linha de texto solta. O
   atendente ficava sem saber se o boleto tinha ido — e do banco também não dava
   para responder: 142 documentos enviados, nenhum com arquivo guardado, contra
   16 de 16 recebidos do cliente, todos guardados.

   NUNCA derruba o envio: a mensagem já saiu para o cliente quando esta função
   roda. Guardar é conveniência do painel; falhar aqui vira log e nada mais. Nem
   o atrasa: quem chama ainda vai anotar na conversa o que saiu, e é essa anotação
   que impede de mandar de novo. Passou do prazo, fica sem a cópia. */
const COPIA_PRAZO_MS = 8e3;
async function guardarSaida(e, conversaId, waId, base64, mimetype) {
  if (!conversaId || !base64) return null;
  try {
    return await guardarMidia(e, conversaId, waId || 'saida', { base64, mimetype }, COPIA_PRAZO_MS);
  } catch (err) {
    console.error('[midia saida] não consegui guardar a cópia:', err.message);
    return null;
  }
}

// Mídia do status da empresa. Fica fora de `conversas/` porque não pertence a
// nenhuma conversa: é uma publicação da empresa inteira e some do WhatsApp em
// 24h, mas o histórico do painel continua precisando mostrar o que foi ao ar.
async function guardarStatusMidia(e, arq) {
  const otim = await otimizarMidia(Buffer.from(arq.base64, 'base64'), arq.mimetype);
  if (otim.motivo === 'comprimido') {
    console.log(`[midia status] ${arq.mimetype} ${emKB(otim.antes)} → ${emKB(otim.depois)}`);
  }
  // `.bin` faria a Evolution tratar o arquivo como binário genérico. Quando o
  // mime não está na tabela, o subtipo (video/quicktime -> quicktime) ainda é um
  // palpite melhor do que nada.
  const mime = otim.mimetype.split(';')[0];
  const ext = EXT_POR_MIME[mime] || (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin';

  if (r2Ligado(e)) {
    const hash = crypto.createHash('sha256').update(otim.bytes).digest('hex');
    const chave = `status/${hash.slice(0, 2)}/${hash}.${ext}`;
    await r2Guardar(e, chave, otim.bytes, otim.mimetype);
    return R2_PREFIXO + chave;
  }

  const caminho = `status/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const r = await fetch(`${e.SUPA_URL}/storage/v1/object/atendimento/${caminho}`, {
    method: 'POST',
    headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': otim.mimetype },
    body: otim.bytes,
  });
  if (!r.ok) throw new Error(`Storage ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return caminho;
}

// Gera link temporário para o atendente abrir o anexo. O prefixo diz de onde:
// `r2:` é Cloudflare, sem prefixo é o Storage do Supabase — que é onde estão os
// anexos guardados antes desta mudança e que continuam abrindo normalmente.
async function assinarMidia(e, caminho, segundos = 3600) {
  if (String(caminho || '').startsWith(R2_PREFIXO)) {
    if (!r2Ligado(e)) return null;
    return await r2Assinar(e, String(caminho).slice(R2_PREFIXO.length), segundos).catch(() => null);
  }
  const r = await fetch(`${e.SUPA_URL}/storage/v1/object/sign/atendimento/${caminho}`, {
    method: 'POST',
    headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn: segundos }),
  });
  if (!r.ok) return null;
  const d = await r.json();
  return d?.signedURL ? `${e.SUPA_URL}/storage/v1${d.signedURL}` : null;
}

/* Nome do cliente para mostrar na tela e para falar com ele.

   O IXC guarda dois: `razao` ("Razão social/nome") e `fantasia`, que na ficha
   de pessoa física aparece como "Nome Social" — e o sync grava o SEGUNDO em
   `clientes.nome`, para bater campo a campo com o MoviOne. Só que ali entra de
   tudo: apelido ("EMILIA" no lugar de MARIA EMILIA DO NASCIMENTO SANTANA),
   sigla ("AMASR"), o nome de outra pessoa, e em boa parte dos cadastros o
   número do protocolo colado no fim — "FULANO DE TAL (G1021518)". Era esse
   texto que saía nas mensagens e ia parar nos contratos.

   Quem vale é a razão social. A coluna `nome` fica como ela está, porque é
   compartilhada com o MoviOne; o que muda é o que o MoviTalk LÊ dela. */
function nomeCliente(c) {
  if (!c) return null;
  const razao = String(c.razao || '').trim();
  if (razao) return razao;
  return String(c.nome || c.nome_social || '').trim() || null;
}

// Busca o cadastro pelo id do IXC — usado quando o atendente vincula manualmente
async function acharClientePorIxcId(e, ixcId) {
  const cli = await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(ixcId)}&select=ixc_id,nome,razao,nome_social,cnpj,ativo,ixc_status&limit=1`);
  if (!cli) return null;
  let contrato = null;
  try {
    const ctr = await sb(e, `clientes_contratos?select=plano,status_contrato,status_acesso,valor,velocidade_mbps,data_ativacao,pago_ate&ixc_cliente_id=eq.${encodeURIComponent(ixcId)}&order=id.desc&limit=1`);
    contrato = (ctr || [])[0] || null;
  } catch { /* segue sem contrato */ }
  return { cliente: cli, contrato };
}

// ============================================================================
// IDENTIFICAÇÃO DO CLIENTE — por CPF/CNPJ
// Telefone NÃO identifica: o número que manda mensagem pode ser do cônjuge,
// do filho ou de um funcionário. Dado financeiro só sai após o CPF conferir.
// ============================================================================
function soDigitos(v) { return String(v ?? '').replace(/\D/g, ''); }

function cpfValido(cpf) {
  const d = soDigitos(cpf);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  let s = 0;
  for (let i = 0; i < 9; i++) s += parseInt(d[i]) * (10 - i);
  let r = (s * 10) % 11; if (r === 10) r = 0;
  if (r !== parseInt(d[9])) return false;
  s = 0;
  for (let i = 0; i < 10; i++) s += parseInt(d[i]) * (11 - i);
  r = (s * 10) % 11; if (r === 10) r = 0;
  return r === parseInt(d[10]);
}

function cnpjValido(cnpj) {
  const d = soDigitos(cnpj);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (base, pesos) => {
    const s = base.split('').reduce((acc, n, i) => acc + parseInt(n) * pesos[i], 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = calc(d.slice(0, 12), [5,4,3,2,9,8,7,6,5,4,3,2]);
  const d2 = calc(d.slice(0, 13), [6,5,4,3,2,9,8,7,6,5,4,3,2]);
  return d1 === parseInt(d[12]) && d2 === parseInt(d[13]);
}

function documentoValido(v) {
  const d = soDigitos(v);
  if (d.length === 11) return cpfValido(d);
  if (d.length === 14) return cnpjValido(d);
  return false;
}

// Busca na base já sincronizada do IXC, via função no banco que ignora máscara
// dos dois lados (comparar com LIKE não funciona: "01524626430" não é substring
// de "015.246.264-30").
async function acharClientePorDocumento(e, doc) {
  const d = soDigitos(doc);
  const r = await fetch(`${e.SUPA_URL}/rest/v1/rpc/atend_cliente_por_documento`, {
    method: 'POST',
    headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_doc: d }),
  });
  if (!r.ok) throw new Error(`Falha ao consultar cadastro (${r.status})`);
  const linhas = await r.json();
  const c = Array.isArray(linhas) ? linhas[0] : null;
  if (!c) return null;
  return {
    cliente: { ixc_id: c.ixc_id, nome: c.nome, razao: c.razao, cnpj: c.cnpj, ativo: c.ativo, ixc_status: c.ixc_status },
    contrato: c.plano || c.status_contrato ? {
      plano: c.plano, status_contrato: c.status_contrato, status_acesso: c.status_acesso,
      valor: c.valor, velocidade_mbps: c.velocidade_mbps, data_ativacao: c.data_ativacao, pago_ate: c.pago_ate,
    } : null,
  };
}

// ============================================================================
// CONECTORES — o que o bot sabe fazer sozinho
// Cada um recebe { e, conversa, vars, texto } e devolve:
//   { resultado, variaveis, anexoTexto, patchConversa }
// `resultado` é o que escolhe a aresta de saída (ex: 'sim' / 'nao').
// ============================================================================
// ============================================================================
// PAINEL DO CLIENTE — leitura AO VIVO do IXC
// ----------------------------------------------------------------------------
// Por que nada disso entra em cliente_snapshot: o snapshot é tirado UMA vez, no
// momento em que o atendente vincula o cadastro, e nunca mais é atualizado. Ele
// serve para dado estável (nome, CPF, plano). Fatura, bloqueio e sessão PPPoE
// mudam a toda hora — precisam ser lidos na hora em que o painel abre, senão o
// atendente olha para um retrato do passado e informa o cliente errado.
// ============================================================================

// O IXC devolve data ora como 'YYYY-MM-DD', ora com hora junto, ora no formato BR.
function parseDataIXC(v) {
  const s = String(v ?? '').trim();
  if (!s || s.startsWith('0000')) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// O mesmo vale para dinheiro: ora número, ora '69.90', ora '1.234,56'.
function numeroIXC(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  let s = String(v ?? '').trim().replace(/[^\d,.-]/g, '');
  if (!s) return 0;
  // com vírgula, o ponto é separador de milhar: '1.234,56' → 1234.56
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

// dinheiro em ponto flutuante mente na terceira casa: 69.9 + 4.42 dá
// 74.32000000000001, e isso vira mensagem para o cliente
const arredondarMoeda = v => Math.round(Number(v) * 100) / 100;

function ehHoje(d) {
  if (!d) return false;
  const h = new Date();
  return d.getFullYear() === h.getFullYear() && d.getMonth() === h.getMonth() && d.getDate() === h.getDate();
}

function diasCorridos(de, ate) {
  if (!de || !ate) return 0;
  const a = new Date(de.getFullYear(), de.getMonth(), de.getDate());
  const b = new Date(ate.getFullYear(), ate.getMonth(), ate.getDate());
  return Math.round((b - a) / 86400000);
}

// Os nomes de coluna do Radius mudam entre versões do IXC — pega a 1ª que existir
function pick(obj, ...chaves) {
  for (const k of chaves) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return null;
}

const pad2 = n => String(n).padStart(2, '0');
function fmtDataBR(d) { return d ? `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}` : null; }
function fmtHoraBR(d) { return d ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : null; }
function fmtDataHoraBR(d) { return d ? `${fmtDataBR(d)} ${fmtHoraBR(d)}` : null; }

// ---- FINANCEIRO -----------------------------------------------------------
// Lê as faturas de um cliente no IXC.
//
// O IXC devolve no máximo `rp` registros. Todas as consultas daqui pediam em
// ordem CRESCENTE — então, para um cliente antigo com mais faturas que o
// limite, o corte caía nas mais NOVAS. E a fatura em aberto é sempre uma das
// mais novas. O resultado era o pior possível: "nenhuma fatura em aberto"
// justamente para os clientes de casa mais antigos (uma cliente com 108
// faturas e um boleto aberto aparecia como em dia, no painel e no bot).
//
// Agora pedimos as mais RECENTES (desc) e reordenamos aqui para crescente,
// que é a ordem que o resto do código espera: a 2ª via manda a fatura mais
// antiga primeiro, a cobrança começa pela mais atrasada.
async function faturasDoCliente(e, ixcId, rp = 100) {
  const d = await ixc(e, 'fn_areceber', {
    qtype: 'fn_areceber.id_cliente', query: String(ixcId), oper: '=', rp: String(rp),
    sortname: 'fn_areceber.data_vencimento', sortorder: 'desc',
  });
  const regs = d.registros || [];
  const emMs = f => { const v = parseDataIXC(f.data_vencimento); return v ? v.getTime() : 0; };
  return regs.slice().sort((a, b) => emMs(a) - emMs(b));
}

/* ===== NOTA FISCAL DA FATURA =====
   Nomes conferidos no conector oficial do IXC (n8n-nodes-ixcprovedor): a
   fatura (fn_areceber) aponta para a nota emitida em id_nota_gerada — e em
   _opc2.._opc4 quando o contrato emite mais de um documento (ex.: NFCom do
   SCM e NFS-e do SVA) — ou em id_nf_gerada / id_nf_opcional2..4; id_saida é a
   venda que originou o título. A nota é uma venda (vd_saida) com numero_nf, e
   o PDF sai de imprimir_nota { id, base64 }. Venda sem número ou cancelada não
   é nota disponível: muita empresa só emite a nota depois do pagamento. */
const NF_CAMPOS_FATURA = ['id_nota_gerada', 'id_nota_gerada_opc2', 'id_nota_gerada_opc3', 'id_nota_gerada_opc4',
  'id_nf_gerada', 'id_nf_opcional2', 'id_nf_opcional3', 'id_nf_opcional4', 'id_saida'];

function idsNotaDaFatura(f) {
  const ids = [];
  for (const k of NF_CAMPOS_FATURA) {
    const v = String((f && f[k]) ?? '').trim();
    if (/^\d+$/.test(v) && Number(v) > 0 && !ids.includes(v)) ids.push(v);
  }
  return ids;
}

// cancelada = data_cancelamento preenchida. O status da venda não entra: o
// significado das letras dele nesse formulário não está documentado, e ler
// "C" como cancelada esconderia todas as notas se ali ele quiser dizer outra coisa
function notaEmitida(v) {
  const numero = String(v.numero_nf ?? '').trim();
  const cancelada = String(v.data_cancelamento ?? '').trim();
  return !!numero && numero !== '0' && (!cancelada || /^0000/.test(cancelada));
}

function resumoNota(v) {
  return {
    id: String(v.id),
    numero: String(v.numero_nf).trim(),
    serie: String(v.serie ?? '').trim() || null,
    modelo: String(v.modelo_nf ?? '').trim() || null,
    emissao: fmtDataBR(parseDataIXC(v.data_emissao)),
    valor: numeroIXC(v.valor_total),
  };
}

const idIXC = v => { const s = String(v ?? '').trim(); return /^\d+$/.test(s) && Number(s) > 0 ? s : null; };

/* O IXC filtra a listagem por um operador só (=, !=, >, >=, <, <=, L, NL —
   o conector oficial não tem IN). Lista de ids vira uma consulta por id, cinco
   de cada vez, com teto: aqui são sempre poucas (as faturas de um cliente). */
async function ixcPorIds(e, tabela, ids, max = 20) {
  const lista = [...new Set((ids || []).map(String).filter(id => idIXC(id)))].slice(0, max);
  const out = [];
  for (let i = 0; i < lista.length; i += 5) {
    const lote = await Promise.all(lista.slice(i, i + 5).map(id =>
      ixc(e, tabela, { qtype: `${tabela}.id`, query: id, oper: '=', rp: '1' })));
    for (const d of lote) {
      if (d && d.type === 'error') throw new Error(d.message || `o IXC recusou a consulta em ${tabela}`);
      out.push(...((d && d.registros) || []));
    }
  }
  return out;
}

// as vendas (notas) do cliente, as mais novas primeiro
async function vendasDoCliente(e, ixcId, rp = 60) {
  const d = await ixc(e, 'vd_saida', {
    qtype: 'vd_saida.id_cliente', query: String(ixcId), oper: '=', rp: String(rp),
    sortname: 'vd_saida.id', sortorder: 'desc',
  });
  if (d && d.type === 'error') throw new Error(d.message || 'o IXC recusou a consulta das notas');
  return (d && d.registros) || [];
}

// as notas emitidas para o cliente, para o atendente escolher qual mandar
// quando a fatura não aponta para a nota
function notasEmitidasDoCliente(vendas, max = 8) {
  return (vendas || []).filter(notaEmitida)
    .sort((a, b) => Number(b.id) - Number(a.id)).slice(0, max).map(resumoNota);
}

/* As notas disponíveis de várias faturas numa consulta só ao IXC. Primeiro a
   ligação gravada na fatura (id_nota_gerada etc.); sem ela, a nota do cliente
   que nasceu no mesmo lote de geração da fatura (fn_areceber
   id_lote_geracao_financeiro_fatura = vd_saida id_lote_geracao_fatura ou
   id_lote_geracao_financeiro), conferindo o contrato quando os dois têm. O
   erro é o motivo que o IXC deu (ex.: usuário da API sem permissão em
   "Venda"), para a tela dizer o que liberar em vez de fingir que não há nota. */
async function notasDasFaturas(e, faturas, { vendasCliente = null } = {}) {
  const porFatura = new Map();
  const ids = new Map((faturas || []).map(f => [String(f.id), idsNotaDaFatura(f)]));
  const vendas = new Map((vendasCliente || []).map(v => [String(v.id), v]));
  const faltam = [...new Set([...ids.values()].flat())].filter(id => !vendas.has(id));
  try {
    for (const v of await ixcPorIds(e, 'vd_saida', faltam)) vendas.set(String(v.id), v);
  } catch (err) {
    return { porFatura, erro: String(err.message || err).slice(0, 200) };
  }
  const doCliente = vendasCliente || [];
  for (const f of faturas || []) {
    const fid = String(f.id);
    let notas = (ids.get(fid) || []).map(id => vendas.get(id)).filter(v => v && notaEmitida(v));
    const lote = idIXC(f.id_lote_geracao_financeiro_fatura);
    if (!notas.length && lote) {
      const ctr = idIXC(f.id_contrato);
      notas = doCliente.filter(v => notaEmitida(v)
        && (idIXC(v.id_lote_geracao_fatura) === lote || idIXC(v.id_lote_geracao_financeiro) === lote)
        && (!ctr || !idIXC(v.id_contrato) || idIXC(v.id_contrato) === ctr));
    }
    if (notas.length) porFatura.set(fid, notas.map(resumoNota));
  }
  return { porFatura, erro: null };
}

// as notas de UMA fatura, conferindo que ela é do cliente da conversa:
// nota fiscal tem nome, documento e endereço de quem paga
/* Envio manual de fatura (painel do MoviTalk): pede ao IXC o PDF ou o Pix
   dentro do tempo que sobra na função. Em 11/12 o IXC passou de 20 s para gerar
   o boleto/Pix e três envios caíram com "Tempo esgotado após 20s"; o prazo fixo
   de 20 s fica para as outras consultas. Devolve o que o IXC deu e quanto levou,
   ou o motivo de não ter dado (sem nada do cliente: só tipo, mensagem e chaves). */
export function formatoRespostaIxc(r) {
  if (!r || typeof r !== 'object') return typeof r;
  const msg = r.message || r.mensagem || null;
  return [r.type ? `type=${String(r.type).slice(0, 20)}` : null, msg ? `msg=${String(msg).replace(/\s+/g, ' ').slice(0, 120)}` : null,
    `chaves=${Object.keys(r).slice(0, 12).join(',')}`].filter(Boolean).join(' · ');
}
export async function cobrancaDoIxc(e, tipo, faturaId, msMax, chamarIxc = ixc) {
  const t = Date.now();
  const ms = () => Date.now() - t;
  let r;
  try {
    r = tipo === 'pdf'
      ? await chamarIxc(e, 'get_boleto', { boletos: String(faturaId), juros: 'N', multa: 'N', atualiza_boleto: 'N', tipo_boleto: 'arquivo', base64: 'S' }, 'listar', msMax)
      : await chamarIxc(e, 'get_pix', { id_areceber: String(faturaId) }, 'listar', msMax);
  } catch (err) {
    const msg = String((err && err.message) || err);
    return { ok: false, motivo: /Tempo esgotado/i.test(msg) ? 'demorou' : 'erro', erro: msg.slice(0, 200), ms: ms() };
  }
  if (tipo === 'pdf') {
    const b64 = acharBase64(r);
    return b64 ? { ok: true, b64, ms: ms() } : { ok: false, motivo: 'sem_pdf', erro: 'o IXC respondeu sem o PDF · ' + formatoRespostaIxc(r), ms: ms() };
  }
  const pix = acharPix(r);
  if (pix && !pixValido(pix)) return { ok: false, motivo: 'pix_invalido', erro: `o IXC devolveu um código Pix que não confere (${pix.length} caracteres)`, ms: ms() };
  return pix ? { ok: true, pix, qr: acharBase64(r), ms: ms() } : { ok: false, motivo: 'sem_pix', erro: 'o IXC respondeu sem o Pix · ' + formatoRespostaIxc(r), ms: ms() };
}
// por que a cobrança ou o aviso foi sem o Pix (vai para o livro e para a tela)
function motivoSemPix(g, faturaId) {
  if (g.motivo === 'sem_pix') return 'IXC não devolveu o Pix da fatura ' + faturaId;
  if (g.motivo === 'pix_invalido') return `IXC devolveu um código Pix que não confere (fatura ${faturaId})`;
  return 'IXC (get_pix): ' + String(g.erro || '').slice(0, 90);
}
const motivoSemPdf = (g, faturaId) => (g.motivo === 'sem_pdf' ? 'IXC não devolveu o PDF da fatura ' + faturaId : 'IXC (get_boleto): ' + String(g.erro || '').slice(0, 90));

/* O BOLETO E O PIX, PEDIDOS ANTES DE A COBRANÇA SAIR
   Em 12/12 o IXC passou de 20 s para gerar os boletos, e 14 clientes receberam o
   texto sem boleto e sem Pix. Agora os dois são pedidos primeiro.
   Um depois do outro: ao mesmo tempo, os dois pedidos poderiam registrar a mesma
   cobrança duas vezes no banco. `ate` é a hora de parar de esperar; com `todos`,
   se um não vem por demora o outro nem é pedido (a cobrança vai esperar).
     esperar   o IXC demorou ou caiu (responder que não tem não conta)
     semTempo  faltou tempo nesta rodada; não é problema do IXC */
async function buscarAnexos(e, { faturaId, boleto, pix, ate = Infinity, todos = false }) {
  const r = { pdf: null, pix: null, qr: null, falhas: [], esperar: false, semTempo: false };
  if (!/^\d+$/.test(String(faturaId))) return r;
  for (const tipo of [boleto && 'pdf', pix && 'pix'].filter(Boolean)) {
    const ms = Math.min(20e3, ate - Date.now());
    const g = ms < 3e3 ? { ok: false, motivo: 'demorou', erro: 'sem tempo nesta rodada' } : await cobrancaDoIxc(e, tipo, faturaId, ms);
    if (g.ok) { if (tipo === 'pdf') r.pdf = g.b64; else { r.pix = g.pix; r.qr = g.qr; } continue; }
    r.falhas.push(tipo === 'pdf' ? motivoSemPdf(g, faturaId) : motivoSemPix(g, faturaId));
    console.error(`[cobranca] ${tipo === 'pdf' ? 'boleto' : 'pix'}:`, g.motivo, g.erro);
    if (g.motivo !== 'demorou' && g.motivo !== 'erro') continue;
    if (g.motivo === 'demorou' && ms < 20e3) r.semTempo = true; else r.esperar = true;
    if (todos) break;
  }
  return r;
}

/* Manda o boleto e o Pix já buscados. Cada um entra na conversa assim que sai
   (gravar), e `saiu` avisa quem precisa anotar na hora. Devolve o que foi de
   fato, com o id da mensagem de cada um. */
async function mandarAnexos(e, ax, { fone, conversaId, faturaId, gravar, corte = Infinity, saiu = null }) {
  const r = { boleto: false, pix: false, waBoleto: null, waPix: null, anexos: 0, falhas: [] };
  const pausa = () => new Promise(x => setTimeout(x, 700));
  // sem resposta a tempo não é recusa: pode ter chegado, e o robô não manda de novo sozinho
  const falhou = (oque, err) => (err.semTempo ? `Faltou tempo nesta rodada para mandar ${oque}` : err.duvida ? `WhatsApp não confirmou ${oque}: pode ter chegado` : `WhatsApp recusou ${oque}: ${String(err.message).slice(0, 90)}`);
  const ateOPdf = corte - (ax.pix ? 10e3 : 0);         // a imagem e o código do Pix, que vêm depois, também precisam caber
  if (ax.pdf && ateOPdf - Date.now() < 5e3) r.falhas.push(falhou('o PDF', { semTempo: true }));
  else if (ax.pdf) {
    const leg = 'Boleto em PDF 📄';
    try {
      await pausa();
      const env = await waEnviarMidia(e, fone, {
        base64: ax.pdf, tipo: 'document', mimetype: 'application/pdf',
        nomeArquivo: `fatura-${faturaId}.pdf`, legenda: leg,
      }, { limite: ateOPdf });
      r.waBoleto = idDaEvolution(env);
      r.boleto = true;
    } catch (err) {
      r.falhas.push(falhou('o PDF', err));
      console.error('[cobranca] envio pdf:', err.message);
    }
    // FORA do try acima de propósito: aquele catch escreve "WhatsApp recusou o
    // PDF" no livro, e um problema de armazenamento não é uma recusa do
    // WhatsApp. Com a cópia lá dentro, qualquer tropeço ao guardar viraria um
    // diagnóstico errado na tela do atendente.
    if (r.boleto) {
      if (saiu) await saiu({ anexo_boleto: true, wa_boleto: r.waBoleto });
      const guardado = await guardarSaida(e, conversaId, r.waBoleto, ax.pdf, 'application/pdf');
      r.anexos++;
      await gravar({ conteudo: leg, tipo: 'documento', wa_id: r.waBoleto, midia_url: guardado });
    }
  }
  if (ax.pix) {
    await pausa();
    // a imagem do QR é um extra: não ir não é falha da cobrança (o que conta é o código)
    const r2 = await waEnviarPix(e, fone, ax.pix, pausa, { qr: ax.qr, corte, jaOrientou: ax.jaOrientou === true });
    if (r2.ok) {
      r.pix = true;
      r.waPix = (r2.saidas.find(s => s.texto === ax.pix) || {}).wa || null;
      if (saiu) await saiu({ anexo_pix: true, wa_pix: r.waPix });
    } else {
      r.falhas.push(falhou('o Pix', r2.erro));
      console.error('[cobranca] envio pix:', r2.erro.message);
    }
    for (const s of r2.saidas) { r.anexos++; await gravar(await mensagemDaSaida(e, conversaId, s)); }
  }
  return r;
}
// a imagem do QR que o IXC devolve, com o tipo certo. O que não for PDF nem
// SVG vai como PNG — é como o "Pix + QR Code" sempre mandou (e chegou)
export function imagemDoQr(b64) {
  const s = String(b64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!s || /^(JVBER|PHN2|PD94)/.test(s)) return null;      // vazio, PDF ou SVG/XML: não é a imagem do QR
  if (s.startsWith('/9j/')) return { b64: s, mime: 'image/jpeg', ext: 'jpg' };
  if (s.startsWith('R0lGOD')) return { b64: s, mime: 'image/gif', ext: 'gif' };
  if (s.startsWith('UklGR')) return { b64: s, mime: 'image/webp', ext: 'webp' };
  return { b64: s, mime: 'image/png', ext: 'png' };
}
// o que o atendente lê quando o IXC não deu a cobrança (só o fato, sem adivinhar a causa)
export function textoFalhaCobranca(tipo, f) {
  const oque = tipo === 'pdf' ? 'o PDF' : 'o Pix';
  if (f.motivo === 'demorou') return `O IXC não respondeu em ${Math.round(f.ms / 1000)} s ao gerar ${oque} desta fatura. Nada foi enviado ao cliente.`;
  if (f.motivo === 'sem_pdf') return 'O IXC não retornou o PDF do boleto. Verifique se a fatura tem boleto gerado. Nada foi enviado ao cliente.';
  if (f.motivo === 'sem_pix') return 'Não consegui gerar o Pix desta fatura no IXC. Nada foi enviado ao cliente.';
  if (f.motivo === 'pix_invalido') return 'O IXC devolveu um código Pix que não confere (o cliente não conseguiria pagar). Nada foi enviado ao cliente.';
  return `O IXC recusou ${oque}: ${String(f.erro || '').slice(0, 160)}. Nada foi enviado ao cliente.`;
}

async function notasDaFatura(e, faturaId, clienteIxc) {
  if (!clienteIxc) return { notas: [], erro: 'vincule o cadastro do cliente a esta conversa antes' };
  const d = await ixc(e, 'fn_areceber', { qtype: 'fn_areceber.id', query: String(faturaId), oper: '=', rp: '1' });
  const f = ((d && d.registros) || [])[0];
  if (!f) return { notas: [], erro: 'fatura não encontrada no IXC' };
  if (String(f.id_cliente) !== String(clienteIxc)) return { notas: [], erro: 'esta fatura não é do cliente desta conversa' };
  const vendasCliente = await vendasDoCliente(e, clienteIxc).catch(() => null);
  const r = await notasDasFaturas(e, [f], { vendasCliente });
  return { notas: r.porFatura.get(String(f.id)) || [], erro: r.erro };
}

// NFS-e de prefeitura às vezes vem só como link, sem PDF
function acharLinkNota(obj, prof = 0) {
  if (!obj || prof > 6) return null;
  if (typeof obj === 'string') return /^https?:\/\/\S+$/i.test(obj.trim()) ? obj.trim() : null;
  if (Array.isArray(obj)) {
    for (const it of obj) { const r = acharLinkNota(it, prof + 1); if (r) return r; }
    return null;
  }
  if (typeof obj === 'object') {
    for (const v of Object.values(obj)) { const r = acharLinkNota(v, prof + 1); if (r) return r; }
  }
  return null;
}

async function arquivoDaNota(e, nota) {
  const r = await ixc(e, 'imprimir_nota', { id: String(nota.id), base64: 'S' }, 'listar');
  if (r && r.type === 'error') return { erro: String(r.message || 'o IXC recusou a impressão da nota') };
  const b64 = String(acharBase64(r) || '').replace(/\s+/g, '');
  // só sai o que for PDF de verdade: "%PDF" em base64 começa com JVBER
  if (b64.startsWith('JVBER')) return { base64: b64 };
  const link = acharLinkNota(r);
  if (link) return { link };
  return { erro: 'o IXC não devolveu o PDF desta nota' };
}

function rotuloNota(n) {
  return `Nota fiscal nº ${n.numero}${n.serie ? ` (série ${n.serie})` : ''}`;
}

/* Manda as notas da fatura pelo WhatsApp (o PDF; ou o link, quando o IXC só
   tem o link). Devolve o que saiu e o que não deu — nunca derruba o envio da
   cobrança que veio antes. */
async function enviarNotasFiscais(e, conversaId, fone, notas, autorId) {
  const enviadas = [], falhas = [];
  for (const n of notas.slice(0, 4)) {
    try {
      const arq = await arquivoDaNota(e, n);
      if (!arq.base64 && !arq.link) { falhas.push(`nº ${n.numero}: ${arq.erro}`); continue; }
      let env, conteudo, tipo = 'texto', copia = null;
      if (arq.base64) {
        env = await waEnviarMidia(e, fone, {
          base64: arq.base64, tipo: 'document', mimetype: 'application/pdf',
          nomeArquivo: `nota-fiscal-${n.numero}.pdf`, legenda: `${rotuloNota(n)} 🧾`,
        });
        conteudo = `🧾 ${rotuloNota(n)} enviada em PDF`; tipo = 'documento';
        copia = await guardarSaida(e, conversaId, idDaEvolution(env), arq.base64, 'application/pdf');
      } else {
        conteudo = `🧾 ${rotuloNota(n)}:\n${arq.link}`;
        env = await waEnviar(e, fone, conteudo);
      }
      await sb(e, 'atend_mensagens', {
        method: 'POST', prefer: 'return=minimal',
        body: { conversa_id: conversaId, direcao: 'out', conteudo, autor_id: autorId, tipo, wa_id: idDaEvolution(env), status: 'enviado', midia_url: copia },
      });
      enviadas.push(n.numero);
    } catch (err) {
      falhas.push(`nº ${n.numero}: ${String(err.message || err).slice(0, 160)}`);
    }
  }
  return { enviadas, falhas };
}

// Configurações › Integrações: a 2ª via do bot leva a nota junto (padrão: sim)
async function nfComFaturaLigada(e) {
  const cfg = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
  return !cfg || !cfg.dados || cfg.dados.nf_com_fatura !== false;
}

/* Dia de vencimento do cliente, tirado dos boletos: o dia mais comum entre os
   6 mais recentes (cancelado não conta). Mais comum, e não o último, porque
   boleto de fevereiro com vencimento 30 sai dia 28. Com o contrato informado
   e boletos que digam o contrato, conta só os dele. */
function diaVencimentoDosBoletos(regs, ixcContratoId) {
  const validos = (regs || []).filter(f => String(f.status || '').toUpperCase() !== 'C');
  const doCtr = ixcContratoId ? validos.filter(f => String(f.id_contrato || '') === String(ixcContratoId)) : [];
  const dias = (doCtr.length ? doCtr : validos)
    .map(f => String(f.data_vencimento || '').match(/^\d{4}-\d{2}-(\d{2})/))
    .filter(Boolean)
    .map((m, i) => ({ dia: Number(m[1]), ordem: i }));
  const ultimos = dias.slice(-6);   // faturasDoCliente vem em ordem crescente de vencimento
  if (!ultimos.length) return null;
  const conta = new Map();
  ultimos.forEach(({ dia, ordem }) => { const c = conta.get(dia) || { n: 0, ordem }; c.n++; c.ordem = ordem; conta.set(dia, c); });
  return [...conta.entries()].sort((a, b) => (b[1].n - a[1].n) || (b[1].ordem - a[1].ordem))[0][0];
}

// R = recebido/pago, C = cancelado. Qualquer outro status está em aberto.
async function financeiroAoVivo(e, ixcId) {
  const [todas, carteiras] = await Promise.all([faturasDoCliente(e, ixcId, 100), taxasDasCarteiras(e)]);
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);

  const abertas = todas.filter(f => !['R', 'C'].includes(String(f.status || '').toUpperCase()));

  const itens = abertas.map(f => {
    const venc = parseDataIXC(f.data_vencimento);
    const atraso = venc ? Math.max(0, diasCorridos(venc, hoje)) : 0;
    return {
      id: f.id,
      documento: pick(f, 'documento', 'numero_documento'),
      valor: Number(f.valor || 0),
      valor_aberto: valorEmAbertoIXC(f),
      vencimento: fmtDataBR(venc),
      venc_iso: vencIsoIXC(f),
      taxas: taxasDaFatura(f, carteiras),
      taxas_pix: taxasDoPix(carteiras),
      atraso,
      vencida: atraso > 0,
      status: String(f.status || '').toUpperCase(),
      linha_digitavel: pick(f, 'linha_digitavel'),
      link: pick(f, 'gateway_link'),
    };
  });

  const vencidas = itens.filter(i => i.vencida);
  const aVencer = itens.filter(i => !i.vencida);

  const pagas = todas
    .filter(f => String(f.status || '').toUpperCase() === 'R')
    .map(f => ({
      valor: valorPagoIXC(f),
      data: fmtDataBR(parseDataIXC(pick(f, 'pagamento_data', 'baixa_data', 'credito_data',
                                          'data_recebimento', 'data_pagamento', 'data_vencimento'))),
    }))
    .slice(-3).reverse();

  return {
    faturas: itens.length,
    valor_aberto: itens.reduce((s, i) => s + i.valor_aberto, 0),
    vencidas: vencidas.length,
    valor_vencido: vencidas.reduce((s, i) => s + i.valor_aberto, 0),
    atraso: vencidas.reduce((m, i) => Math.max(m, i.atraso), 0),
    proximo_vencimento: (aVencer[0] || vencidas[0] || {}).vencimento || null,
    itens: itens.slice(0, 8),
    ultimos_pagamentos: pagas,
  };
}

// ---- CONTRATOS / BLOQUEIO -------------------------------------------------
// status_internet (guia da API do IXC): A ativo · CM bloqueio manual ·
// CA bloqueio automático · FA financeiro em atraso · D desativado. O CA não
// estava na lista: cliente com bloqueio automático aparecia como liberado.
const IXC_BLOQUEIOS = ['B', 'CM', 'CA', 'FA'];
async function contratosAoVivo(e, ixcId) {
  const d = await ixc(e, 'cliente_contrato', {
    qtype: 'cliente_contrato.id_cliente', query: String(ixcId), oper: '=', rp: '20',
  });
  const regs = d.registros || [];
  const MOTIVO = { B: 'Bloqueio manual', CM: 'Bloqueio manual', CA: 'Bloqueio automático', FA: 'Financeiro em atraso', AA: 'Aguardando assinatura', D: 'Desativado' };
  const bloqueado = regs.some(c => IXC_BLOQUEIOS.includes(String(c.status_internet || '').toUpperCase()));
  return {
    bloqueado,
    itens: regs.map(c => {
      const si = String(c.status_internet || '').toUpperCase();
      return {
        id: c.id,
        descricao: pick(c, 'contrato', 'descricao') || `Contrato #${c.id}`,
        status: String(c.status || '').toUpperCase(),
        status_internet: si,
        motivo: MOTIVO[si] || (si === 'A' ? 'Ativo' : si || '—'),
      };
    }),
  };
}

// ---- CONEXÃO (Radius / PPPoE) --------------------------------------------
async function conexaoAoVivo(e, ixcId) {
  const d = await ixc(e, 'radusuarios', {
    qtype: 'radusuarios.id_cliente', query: String(ixcId), oper: '=', rp: '20',
  });
  const regs = d.registros || [];
  const logins = [];

  for (const r of regs) {
    const login = pick(r, 'login', 'usuario', 'username') || '—';
    const on = String(pick(r, 'online', 'status_online') || '').toUpperCase();
    const item = {
      id: r.id,
      login,
      online: on === 'S' || on === 'SIM' || on === '1',
      ativo: String(pick(r, 'ativo') || 'S').toUpperCase() !== 'N',
      ip: pick(r, 'ip', 'enderecoip', 'ultimo_ip', 'ip_utilizado'),
      mac: pick(r, 'mac', 'mac_address', 'onu_mac'),
      concentrador: pick(r, 'id_concentrador', 'nas', 'nasid'),
      quedas_hoje: null, ultima_queda: null, motivo_ultima_queda: null, online_desde: null,
      accounting_erro: null,
    };
    try {
      Object.assign(item, await sessoesDoDia(e, ixcId, login));
    } catch (err) {
      item.accounting_erro = String(err.message || err).slice(0, 160);
      item.accounting_tentativas = err.tentativas || null;
    }
    logins.push(item);
  }
  return { logins };
}

// Motivos de desconexão do RADIUS (Acct-Terminate-Cause). Traduzir importa mais
// do que parece: o código diz de que LADO está o problema, e é isso que decide
// se o atendente orienta o cliente ou abre chamado para a rede.
//   origem 'cliente' = algo na ponta do assinante
//   origem 'rede'    = algo na infra do provedor (candidato a chamado)
//   origem 'normal'  = encerramento esperado, não é falha
// Pesquisa de satisfação: o mesmo texto para encerramento por bot e por humano
const TEXTO_PESQUISA =
  'Para melhorar nosso serviço, como você avalia nosso atendimento? 😊\n\n' +
  '1️⃣ Muito ruim\n2️⃣ Ruim\n3️⃣ Regular\n4️⃣ Bom\n5️⃣ Excelente\n\n' +
  'Responda com o número de 1 a 5.';
const MIN_INSISTIR_PESQUISA = () => Number(process.env.ATEND_PESQUISA_MIN || 15);

// Mensagem de encerramento para quando a pesquisa está travada. Sem ela o
// cliente ficava sem NENHUM retorno ao atendente finalizar: a pesquisa era a
// própria despedida.
/* O cliente pediu para encerrar? Só pedido explícito: "cancelar" sozinho pode
   ser o contrato, e "já consegui" pode vir antes de um "mas continua…". */
function pedeEncerrar(t) {
  const s = normalizarTxt(t).replace(/[!.,;?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 120) return false;
  return /^(pode(m)? |por favor |pfv |pf )?(encerrar|finalizar|fechar|encerra|finaliza|fecha)( (o|a|esse|essa|meu|minha))?( (atendimento|conversa|chamado|solicitacao|protocolo))?( (por favor|pfv|pf|obrigad[oa]))?$/.test(s)
      || /\b(encerr|finaliz|fech)\w* (o |a |esse |essa |meu |minha )?(atendimento|conversa|chamado|solicitacao)\b/.test(s)
      || /\bcancel\w* (o |a |esse |essa |meu |minha )?(atendimento|conversa|chamado|solicitacao)\b/.test(s)
      || /\bnao (preciso|quero) mais (de )?(atendimento|ajuda|falar)\b/.test(s);
}

const TEXTO_ENCERRAMENTO =
  'Seu atendimento foi encerrado por aqui. 👋\n' +
  'Se precisar de algo, é só mandar outra mensagem. A MoviOn agradece! 💚';

// ----------------------------------------------------------------------------
// TRAVA MENSAL DA PESQUISA DE SATISFAÇÃO
// ----------------------------------------------------------------------------
// Quem fala com a gente três vezes na semana recebia a mesma pergunta três
// vezes. Vira ruído, o cliente para de responder e a nota deixa de medir
// alguma coisa. Agora a pesquisa sai no máximo uma vez por cliente dentro da
// janela (padrão 30 dias corridos — "uma vez por mês" sem o buraco da virada
// de mês, onde dia 31 e dia 1º passariam os dois).
//
// A trava conta o DISPARO, não só a resposta: travar apenas em quem respondeu
// deixaria quem ignora a pesquisa sendo perguntado em todo atendimento — que é
// exatamente o caso mais repetitivo.
const DIAS_PESQUISA_PADRAO = 30;

async function pesquisaJanelaDias(e) {
  try {
    const cfg = await sbUm(e, 'atend_config?id=eq.1&select=dados');
    const d = Number(cfg?.dados?.pesquisa_intervalo_dias);
    return Number.isFinite(d) && d >= 0 ? d : DIAS_PESQUISA_PADRAO;
  } catch { return DIAS_PESQUISA_PADRAO; }
}

/* Data do último disparo dentro da janela, ou null quando pode perguntar.
   Olha as duas formas do número (com e sem o 9º dígito): é o mesmo cliente. */
async function pesquisaRecente(e, fone, dias) {
  if (!dias) return null;                       // 0 = trava desligada
  const lista = variantesFone(fone).map(f => `"${f}"`).join(',');
  if (!lista) return null;
  const corte = new Date(Date.now() - dias * 864e5).toISOString();
  try {
    const r = await sb(e, `atend_pesquisa_envios?contato_fone=in.(${lista})` +
      `&enviado_em=gte.${corte}&select=enviado_em&order=enviado_em.desc&limit=1`);
    return (r && r[0]) ? r[0].enviado_em : null;
  } catch (err) {
    // banco fora do ar não pode calar a pesquisa: no pior caso pergunta demais
    console.error('[pesquisa] trava mensal:', err.message);
    return null;
  }
}

async function registrarPesquisaEnviada(e, { fone, conversaId, origem }) {
  await sb(e, 'atend_pesquisa_envios', {
    method: 'POST', prefer: 'return=minimal',
    body: {
      contato_fone: normalizarFone(fone), conversa_id: conversaId || null,
      origem: origem || null,
    },
  }).catch(err => console.error('[pesquisa] livro:', err.message));
}

// ============================================================================
// HORÁRIO DE FUNCIONAMENTO
// ----------------------------------------------------------------------------
// O bot atende 24h; a EQUIPE não. Quem escreve às 23h ficava sem resposta
// nenhuma até a manhã seguinte, sem saber se a mensagem chegou. O aviso não
// substitui o atendimento: diz que a mensagem foi registrada e quando ela será
// respondida — que é a única informação que falta ao cliente àquela hora.
//
// Tudo é calculado no fuso configurado, não no relógio do servidor: a Vercel
// roda em UTC, e sem isso "18:00" fecharia às 15:00 no Nordeste.
// ============================================================================
const FUSO_PADRAO = 'America/Fortaleza';
const DIAS_NOME = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
                   'quinta-feira', 'sexta-feira', 'sábado'];
const DIAS_CURTO = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

// Este texto sai LOGO DEPOIS do "encaminhando para um atendente" — por isso
// começa confirmando a fila, e não cumprimentando de novo.
const TEXTO_FORA_HORARIO =
  '⚠️ Só um detalhe: neste momento estamos fora do horário de atendimento.\n\n' +
  '🕐 *Nosso horário:* {horarios}\n\n' +
  'Seu atendimento já está na fila e será respondido {volta}. Não precisa mandar de novo. 💚';

// INTERVALO é outra conversa. Quem escreve no meio do almoço de uma terça não
// precisa da grade da semana inteira — precisa de UMA informação: a que horas
// a equipe volta. Despejar "Seg a Sex 08:00–12:00, 14:00–18:00 · Sáb ..." aí é
// mandar o cliente procurar, no meio de seis números, o único que interessa.
const TEXTO_INTERVALO =
  '⚠️ Estamos em intervalo neste momento — voltamos às {hora_volta}.\n\n' +
  'Seu atendimento já está na fila e será respondido assim que retornarmos. ' +
  'Não precisa mandar de novo. 💚';

function hmParaMin(hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

const minParaHm = min =>
  String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');

/* Data/hora do cliente no fuso do provedor. Devolve as partes já prontas para
   comparar com a grade: o dia da semana sai de uma data UTC montada com esses
   mesmos números, então não há risco de virar o dia por causa do fuso. */
function partesNoFuso(data, fuso) {
  let p = null;
  try {
    const f = new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso || FUSO_PADRAO, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
    p = Object.fromEntries(f.formatToParts(data).map(x => [x.type, x.value]));
  } catch {
    // fuso inválido ou runtime sem ICU: cai no horário de Brasília (UTC-3)
    const d = new Date(data.getTime() - 3 * 3600e3);
    p = {
      year: String(d.getUTCFullYear()), month: String(d.getUTCMonth() + 1).padStart(2, '0'),
      day: String(d.getUTCDate()).padStart(2, '0'),
      hour: String(d.getUTCHours()).padStart(2, '0'), minute: String(d.getUTCMinutes()).padStart(2, '0'),
    };
  }
  const ano = Number(p.year), mes = Number(p.month), dia = Number(p.day);
  const hora = Number(p.hour) % 24;                       // en-CA pode devolver 24:00
  return {
    ano, mes, dia,
    minutos: hora * 60 + Number(p.minute),
    iso: `${p.year}-${p.month}-${p.day}`,
    semana: new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay(),
  };
}

/* Faixas válidas de um dia da semana, ordenadas e sem lixo. */
function faixasDoDia(cfg, semana) {
  const bruto = (cfg.dias || {})[String(semana)] || [];
  return (Array.isArray(bruto) ? bruto : [])
    .map(f => ({ ini: hmParaMin(f.de), fim: hmParaMin(f.ate) }))
    .filter(f => f.ini != null && f.fim != null && f.fim > f.ini)
    .sort((a, b) => a.ini - b.ini);
}

function feriadoDe(cfg, iso) {
  const lista = Array.isArray(cfg.feriados) ? cfg.feriados : [];
  return lista.find(f => String(f && (f.data ?? f)).slice(0, 10) === iso) || null;
}

/* "Seg a Sex 08:00–18:00 · Sáb 08:00–12:00" — dias seguidos com a mesma grade
   viram uma faixa só, senão o aviso vira uma tabela de sete linhas. */
function resumoHorarios(cfg) {
  const chave = s => faixasDoDia(cfg, s).map(f => minParaHm(f.ini) + '–' + minParaHm(f.fim)).join(', ');
  // a semana começa na segunda: "Seg a Sex" é como as pessoas leem
  const ordem = [1, 2, 3, 4, 5, 6, 0];
  const blocos = [];
  for (const s of ordem) {
    const k = chave(s);
    if (!k) continue;
    const ult = blocos[blocos.length - 1];
    if (ult && ult.k === k && ordem.indexOf(s) === ordem.indexOf(ult.fim) + 1) ult.fim = s;
    else blocos.push({ k, ini: s, fim: s });
  }
  if (!blocos.length) return 'sob consulta';
  return blocos.map(b => {
    const dias = b.ini === b.fim ? DIAS_CURTO[b.ini]
      : (ordem.indexOf(b.fim) - ordem.indexOf(b.ini) === 1
          ? `${DIAS_CURTO[b.ini]} e ${DIAS_CURTO[b.fim]}`
          : `${DIAS_CURTO[b.ini]} a ${DIAS_CURTO[b.fim]}`);
    return `${dias} ${b.k}`;
  }).join(' · ');
}

/* Situação agora: aberto ou fechado, por que, e quando abre de novo. */
function horarioSituacao(cfg, agora = new Date()) {
  const conf = cfg || {};
  if (conf.ativo !== true) return { ligado: false, aberto: true };

  const hoje = partesNoFuso(agora, conf.fuso);
  const feriadoHoje = feriadoDe(conf, hoje.iso);
  const faixasHoje = feriadoHoje ? [] : faixasDoDia(conf, hoje.semana);
  const aberto = faixasHoje.some(f => hoje.minutos >= f.ini && hoje.minutos < f.fim);

  // próxima abertura: varre até 8 dias à frente pulando feriados e dias fechados
  let proxima = null;
  for (let d = 0; d <= 8 && !proxima; d++) {
    const base = new Date(Date.UTC(hoje.ano, hoje.mes - 1, hoje.dia + d));
    const iso = base.toISOString().slice(0, 10);
    if (feriadoDe(conf, iso)) continue;
    for (const f of faixasDoDia(conf, base.getUTCDay())) {
      if (d === 0 && f.ini <= hoje.minutos) continue;      // já passou hoje
      proxima = { dias: d, hm: minParaHm(f.ini), semana: base.getUTCDay(), iso };
      break;
    }
  }

  const rotulo = !proxima ? 'assim que reabrirmos'
    : proxima.dias === 0 ? `hoje às ${proxima.hm}`
    : proxima.dias === 1 ? `amanhã às ${proxima.hm}`
    : proxima.dias < 7   ? `${DIAS_NOME[proxima.semana]} às ${proxima.hm}`
    : `${proxima.iso.slice(8, 10)}/${proxima.iso.slice(5, 7)} às ${proxima.hm}`;

  // Fechado agora e reabrindo HOJE = intervalo (almoço). É o caso em que a
  // grade da semana não interessa: o cliente só quer saber a que horas volta.
  const intervalo = !aberto && !!proxima && proxima.dias === 0;

  return {
    ligado: true, aberto, feriado: feriadoHoje || null, intervalo,
    proxima, volta: rotulo,
    horaVolta: proxima ? proxima.hm : null,
    horarios: resumoHorarios(conf),
  };
}

/* Três mensagens diferentes, porque são três situações diferentes:
   feriado (o dia todo fechado, por um motivo com nome), intervalo (volta hoje
   mesmo, daqui a pouco) e fora do expediente (volta outro dia). Cada uma cai
   no texto próprio quando ele existe, senão no padrão dela. */
function textoForaHorario(cfg, sit, nome) {
  const proprio = sit.feriado ? cfg.texto_feriado
    : sit.intervalo ? cfg.texto_intervalo
    : cfg.texto;
  const padraoDoCaso = sit.intervalo && !sit.feriado ? TEXTO_INTERVALO : TEXTO_FORA_HORARIO;
  // texto do caso > texto geral > padrão do caso. O texto geral ainda vale
  // para quem escreveu um só e não quer três.
  const padrao = String(proprio || '').trim()
    || (sit.feriado ? String(cfg.texto || '').trim() : '')
    || padraoDoCaso;
  const extra = String(cfg.emergencia || '').trim();
  return padrao
    .replace(/{nome}/g, nome || 'tudo bem')
    .replace(/{primeiro_nome}/g, String(nome || '').split(' ')[0] || 'tudo bem')
    .replace(/{volta}/g, sit.volta)
    .replace(/{hora_volta}/g, sit.horaVolta || 'em breve')
    .replace(/{horarios}/g, sit.horarios)
    .replace(/{feriado}/g, (sit.feriado && (sit.feriado.nome || 'feriado')) || 'feriado')
    + (extra ? '\n\n' + extra : '');
}

async function horarioConfig(e) {
  try {
    const row = await sbUm(e, 'atend_horario_config?id=eq.1&select=dados');
    return (row && row.dados) || {};
  } catch (err) {
    console.error('[horario] config:', err.message);
    return {};
  }
}

/* Avisa que estamos fechados. Chamado SÓ no transbordo para atendente humano:
   quem resolveu com o bot não precisa ouvir que a equipe não está. */
async function avisarForaDoHorario(e, { conversa, fone }) {
  const cfg = await horarioConfig(e);
  const sit = horarioSituacao(cfg, new Date());
  if (!sit.ligado || sit.aberto) return { avisou: false };

  // um aviso por janela: quem manda cinco mensagens seguidas às 23h recebe UM
  const horas = Math.max(0, Number(cfg.repetir_horas ?? 12));
  const ultimo = conversa.aviso_horario_em ? new Date(conversa.aviso_horario_em).getTime() : 0;
  if (horas && ultimo && Date.now() - ultimo < horas * 3600e3) return { avisou: false };

  const texto = textoForaHorario(cfg, sit, conversa.contato_nome);
  if (!texto.trim()) return { avisou: false };

  // CARIMBA ANTES DE ENVIAR: o carimbo é a reivindicação. Duas mensagens do
  // cliente chegando juntas disparam dois webhooks em containers diferentes —
  // sem isso os dois passariam pela checagem e o aviso sairia em dobro.
  const meu = await sb(e, `atend_conversas?id=eq.${conversa.id}` +
    (ultimo ? `&aviso_horario_em=eq.${encodeURIComponent(conversa.aviso_horario_em)}` : '&aviso_horario_em=is.null'), {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: { aviso_horario_em: new Date().toISOString() },
  }).catch(() => null);
  if (!meu || !meu.length) return { avisou: false };

  try {
    const env = await waEnviar(e, fone, texto);
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: { conversa_id: conversa.id, direcao: 'bot', conteudo: texto, wa_id: idDaEvolution(env), status: 'enviado' },
    });
  } catch (err) {
    console.error('[horario] aviso:', err.message);
    return { avisou: false };
  }
  conversa.aviso_horario_em = new Date().toISOString();
  return { avisou: true };
}

/* Cliente escrevendo enquanto espera na fila: "recebi, você já está na fila".
   Fora do horário, diz que a equipe responde quando voltar. Uma vez a cada
   10 min por conversa (a última mensagem com origem 'aviso_fila' é o carimbo). */
const AVISO_FILA_MIN = 10;
async function avisarNaFila(e, { conversa, fone, texto }) {
  const desde = new Date(Date.now() - AVISO_FILA_MIN * 60000).toISOString();
  const recente = await sbUm(e, `atend_mensagens?conversa_id=eq.${conversa.id}&origem=eq.aviso_fila&created_at=gte.${encodeURIComponent(desde)}&select=id&limit=1`);
  if (recente) return { avisou: false };
  // "ok", "obrigado", "👍": o cliente só confirmou que leu — nada a responder
  if (/^(ok(ay)?|blz|beleza|certo|ta|ta bom|ok obrigad[oa]|obrigad[oa]|vlw|valeu|aguardo|sim|👍|🙏)[\s!.,]*$/u.test(normalizarTxt(texto))) return { avisou: false };
  // logo depois de entrar na fila o cliente já leu "encaminhando…": não repete
  if (conversa.fila_desde && Date.now() - new Date(conversa.fila_desde).getTime() < 60000) return { avisou: false };
  const sit = horarioSituacao(await horarioConfig(e), new Date());
  const onde = conversa.setor ? ` do *${conversa.setor}*` : '';
  const nome = primeiroNome(conversa.contato_nome);
  const aviso = (sit.ligado && !sit.aberto
    ? `Recebi sua mensagem${nome ? ', ' + nome : ''}! 😊 Você já está na fila${onde}. Agora estamos fora do horário de atendimento, mas assim que a equipe voltar a gente te responde por aqui.`
    : `Recebi sua mensagem${nome ? ', ' + nome : ''}! 😊 Você já está na fila${onde} e logo alguém da equipe te responde por aqui.`);
  const env = await waEnviar(e, fone, aviso);
  await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
    body: { conversa_id: conversa.id, direcao: 'bot', origem: 'aviso_fila', conteudo: aviso, wa_id: idDaEvolution(env), status: 'enviado' } });
  return { avisou: true };
}

const MOTIVO_QUEDA = {
  'lost-carrier':        ['Perda de sinal', 'O enlace caiu fisicamente: roteador/ONU desligado, falta de energia ou rompimento na fibra. É a causa mais comum.', 'cliente'],
  'user-request':        ['Cliente desconectou', 'O próprio equipamento do cliente encerrou a conexão — normalmente reinício do roteador.', 'cliente'],
  'lost-service':        ['Serviço interrompido', 'O serviço caiu no lado da rede durante a sessão.', 'rede'],
  'idle-timeout':        ['Inatividade', 'A sessão ficou sem tráfego e foi encerrada por tempo ocioso.', 'normal'],
  'session-timeout':     ['Tempo de sessão expirado', 'Renovação normal de sessão PPPoE, feita por política do concentrador.', 'normal'],
  'admin-reset':         ['Reiniciado pela operadora', 'Alguém derrubou a sessão pelo painel — desbloqueio, troca de plano ou suporte.', 'rede'],
  'admin-reboot':        ['Concentrador reiniciado', 'O equipamento da operadora foi reiniciado, derrubando as sessões.', 'rede'],
  'nas-request':         ['Encerrado pelo concentrador', 'O concentrador encerrou a sessão por decisão própria.', 'rede'],
  'nas-reboot':          ['Concentrador reiniciado', 'O concentrador caiu ou foi reiniciado.', 'rede'],
  'nas-error':           ['Falha no concentrador', 'Erro no equipamento da operadora. Se repetir, é problema de rede.', 'rede'],
  'port-error':          ['Erro na porta', 'Falha na porta de acesso do concentrador.', 'rede'],
  'port-suspended':      ['Porta suspensa', 'A porta foi suspensa administrativamente.', 'rede'],
  'port-preempted':      ['Porta reassumida', 'A porta foi tomada por outra sessão.', 'rede'],
  'port-unneeded':       ['Porta liberada', 'Encerramento normal por porta não mais necessária.', 'normal'],
  'service-unavailable': ['Serviço indisponível', 'O serviço não estava disponível no momento da conexão.', 'rede'],
  'user-error':          ['Erro de autenticação', 'Falha nas credenciais PPPoE — senha trocada ou configuração errada no roteador.', 'cliente'],
  'host-request':        ['Encerrado pelo sistema', 'Encerramento solicitado pelo host.', 'normal'],
  'callback':            ['Callback', 'Sessão encerrada para retorno de chamada.', 'normal'],
};

function traduzirMotivoQueda(bruto) {
  const s = String(bruto || '').trim();
  if (!s) return null;
  // aceita 'Lost-Carrier', 'lost_carrier', 'LOST CARRIER' e o código numérico
  const chave = s.toLowerCase().replace(/[\s_]+/g, '-');
  const m = MOTIVO_QUEDA[chave];
  if (m) return { codigo: s, rotulo: m[0], ajuda: m[1], origem: m[2] };
  return { codigo: s, rotulo: s, ajuda: 'Código de desconexão não catalogado.', origem: 'normal' };
}

// Uma "queda" é uma sessão PPPoE que ENCERROU hoje. Sessão sem fim = a atual.
// O accounting é a parte mais instável do webservice do IXC: o nome da tabela E
// o campo de busca mudam entre versões (o FreeRADIUS indexa por username, não
// por id_cliente). Tentamos as combinações e guardamos o erro de cada uma —
// sem isso, "não respondeu" não diz qual das duas coisas está errada.
const TENTATIVAS_ACCT = [
  ['radpop_radaccounting', 'id_cliente'],
  ['radpop_radaccounting', 'login'],
  ['radpop_radaccounting', 'nomeusuario'],
  ['radacct', 'username'],
  ['radacct', 'id_cliente'],
  ['radpop_radacct', 'id_cliente'],
  ['radpop_radacct', 'login'],
  ['radusuarios_online', 'id_cliente'],
];

async function sessoesDoDia(e, ixcId, login) {
  let d = null, usado = null;
  const erros = [];

  for (const [ep, campo] of TENTATIVAS_ACCT) {
    // campos de login precisam do login; os de id, do id do cliente
    const valor = /login|usuario|username/i.test(campo) ? login : String(ixcId);
    if (!valor || valor === '—') continue;
    try {
      const r = await ixc(e, ep, {
        qtype: `${ep}.${campo}`, query: valor, oper: '=', rp: '200',
      });
      if (r && Array.isArray(r.registros)) { d = r; usado = `${ep}.${campo}`; break; }
      erros.push(`${ep}.${campo}: sem lista de registros`);
    } catch (err) {
      erros.push(`${ep}.${campo}: ${String(err.message).slice(0, 90)}`);
    }
  }

  if (!d) {
    const err = new Error('Nenhuma combinação de accounting respondeu.');
    err.tentativas = erros;
    throw err;
  }

  const todos = d.registros || [];
  const regs = todos.filter(r => {
    const u = String(pick(r, 'login', 'nomeusuario', 'username', 'usuario') || '');
    return !u || !login || u === login;
  });

  let quedas = 0, ultima = null, motivo = null, desde = null;
  for (const r of regs) {
    // o IXC inverte nomes (ver pagamento_data): tentamos as duas ordens
    const ini = parseDataIXC(pick(r, 'inicioconexao', 'conexao_data', 'inicio_data',
                                     'acctstarttime', 'start_time', 'data_inicio', 'data_conexao'));
    const fim = parseDataIXC(pick(r, 'fimconexao', 'desconexao_data', 'fim_data',
                                     'acctstoptime', 'stop_time', 'data_fim', 'data_desconexao'));
    if (fim && ehHoje(fim)) {
      quedas++;
      if (!ultima || fim > ultima) {
        ultima = fim;
        motivo = pick(r, 'terminacaocausa', 'acctterminatecause', 'causa_termino', 'motivo_desconexao');
      }
    }
    if (!fim && ini && (!desde || ini > desde)) desde = ini;
  }

  // veio registro mas nenhuma data foi lida: o nome do campo é outro
  const diag = (todos.length && !ultima && !desde)
    ? { endpoint: usado, registros: todos.length, campos: Object.keys(todos[0]) }
    : null;

  return {
    quedas_hoje: quedas,
    ultima_queda: fmtDataHoraBR(ultima),
    motivo_ultima_queda: traduzirMotivoQueda(motivo),
    online_desde: fmtDataHoraBR(desde),
    acct_endpoint: usado,
    acct_registros: todos.length,
    acct_diag: diag,
  };
}

// ---- OS DO CLIENTE — direto do IXC -----------------------------------------
// A OS nasce, é encaminhada e fecha no IXC (aberta aqui, pelo robô ou lá mesmo).
// A aba Suporte lê as últimas do cliente no IXC; quem abriu por aqui sai do
// registro em ixc_acoes, e do moviTec vêm o reagendamento e a solução. OS antiga
// do moviTec (de antes da integração, sem número do IXC) aparece enquanto aberta.
const ETAPA_OS = {
  aberta: 'Aberta', assumida: 'Técnico designado', executando: 'Técnico no local',
  reagendada: 'Reagendada', finalizada: 'Visita concluída',
  concluida: 'Concluída', cancelada: 'Cancelada',
};
const OS_ENCERRADA = ['finalizada', 'concluida', 'cancelada'];

function rotuloEtapa(mapa, st) {
  const k = String(st || '').trim().toLowerCase();
  return mapa[k] || (k ? k.charAt(0).toUpperCase() + k.slice(1) : 'Sem etapa');
}

const listaIn = arr => [...new Set((arr || []).filter(Boolean).map(String))].map(encodeURIComponent).join(',');

async function chamadosAoVivo(e, ixcId) {
  const id = String(ixcId);
  const r = await ixc(e, 'su_oss_chamado', {
    qtype: 'su_oss_chamado.id_cliente', query: id, oper: '=', page: '1', rp: '20',
    sortname: 'su_oss_chamado.id', sortorder: 'desc',
  });
  const regs = Array.isArray(r && r.registros) ? r.registros : [];
  const ids = regs.map(o => idValido(o.id)).filter(Boolean);
  const tecs = regs.map(o => idValido(o.id_tecnico)).filter(Boolean);
  const ass = regs.map(o => idValido(o.id_assunto)).filter(Boolean);
  const [funcs, assuntos, aberturas, mt, cli] = await Promise.all([
    tecs.length ? sb(e, `ixc_funcionarios?id=in.(${listaIn(tecs)})&select=id,nome`).catch(() => []) : [],
    ass.length ? sb(e, `ixc_assuntos?id=in.(${listaIn(ass)})&select=id,assunto`).catch(() => []) : [],
    ids.length ? sb(e, `ixc_acoes?acao=eq.abrir&status=eq.feita&origem=in.(movitalk,bot)&ixc_os_id=in.(${listaIn(ids)})&select=ixc_os_id,origem,dados`).catch(() => []) : [],
    ids.length ? sb(e, `campo_os?ixc_os_id=in.(${listaIn(ids)})&select=ixc_os_id,status,reagendado_para,reagendado_motivo,solucao`).catch(() => []) : [],
    sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(id)}&select=id`).catch(() => null),
  ]);
  const painel = osDoClienteNoPainel(regs, {
    funcionarios: new Map((funcs || []).map(f => [String(f.id), f.nome])),
    assuntos: new Map((assuntos || []).map(a => [String(a.id), a.assunto])),
    aberturas: new Map((aberturas || []).map(a => [String(a.ixc_os_id), { origem: a.origem, autor: (a.dados && a.dados.autor) || null }])),
    movitec: new Map((mt || []).map(o => [String(o.ixc_os_id), o])),
  });
  // OS do moviTec de antes da integração (sem número do IXC), enquanto abertas
  const antigas = cli
    ? await sb(e, `campo_os?cliente_id=eq.${encodeURIComponent(String(cli.id))}&ixc_os_id=is.null&status=not.in.(${OS_ENCERRADA.join(',')})`
        + '&select=id,numero,descricao,status,data,tecnico_nome&order=data.desc&limit=5').catch(() => [])
    : [];
  for (const o of (antigas || []).reverse()) {
    painel.itens.unshift({
      id: String(o.numero || o.id), st: null, legado: true, etapa: rotuloEtapa(ETAPA_OS, o.status),
      assunto: String(o.descricao || '').slice(0, 90) || null, tecnico: o.tecnico_nome || null,
      aberta_em: o.data || null, agenda: null, aberto: true, origem: 'movione', autor: null, reagendado: null, solucao: null,
    });
    painel.abertos++;
  }
  return painel;
}

// Uma consulta lenta ou um endpoint indisponível não pode derrubar o painel
// inteiro: cada bloco falha sozinho e o front mostra o que conseguiu ler.
async function montarPainelCliente(e, ixcId) {
  const [fin, ctr, cx, ch, ins, sco] = await Promise.allSettled([
    financeiroAoVivo(e, ixcId),
    contratosAoVivo(e, ixcId),
    conexaoAoVivo(e, ixcId),
    chamadosAoVivo(e, ixcId),
    instabilidadeDoIxcId(e, ixcId),
    // o score de pagamento, o mesmo da Cobrança (refeito todo dia). Só para a equipe
    /^\d+$/.test(ixcId) ? sbUm(e, `atend_cobranca_perfis?ixc_id=eq.${ixcId}&faixa=not.is.null&select=score,faixa,chance_3,atraso_tipico,freq_atraso,n_pagas,fatores,atualizado_em`) : null,
  ]);
  const ok = r => (r.status === 'fulfilled' ? r.value : null);
  const erro = r => (r.status === 'rejected' ? String(r.reason?.message || r.reason).slice(0, 180) : null);
  return {
    financeiro: ok(fin),
    contratos: ok(ctr),
    conexao: ok(cx),
    chamados: ok(ch),
    // queda que o MoviFiber já marcou para a região dele: o atendente precisa
    // ver isso ANTES de mandar reiniciar o roteador
    instabilidade: ok(ins),
    score: ok(sco) || null,
    erros: { financeiro: erro(fin), contratos: erro(ctr), conexao: erro(cx), chamados: erro(ch) },
    lido_em: new Date().toISOString(),
  };
}

// ============================================================================
// INSTABILIDADE DE REDE — o aviso que o MoviFiber marcou
// ----------------------------------------------------------------------------
// O MoviFiber grava em movifiber_incidentes qual projeto / area / conjunto de
// caixas esta fora do ar, junto com a lista de clientes atingidos. Aqui o bot
// cruza: se QUEM escreveu esta na lista e a mensagem parece reclamacao de
// conexao, ele responde na hora com o aviso, antes de rodar o fluxo.
//
// Duas travas de proposito:
//   1. so responde a quem escreveu (nunca dispara em massa);
//   2. so responde a quem esta na lista do incidente — cliente de outra regiao
//      segue no fluxo normal, sem receber aviso que nao e dele.
// ============================================================================
const INC_CACHE_MS   = 60000;   // incidentes mudam pouco; 1 min evita 1 query por mensagem
const INC_REAVISO_H  = 6;       // depois disso o aviso completo sai de novo
const INC_LEMBRETE_MIN = 10;    // dentro da janela, um lembrete curto no máximo a cada 10 min
let _incCache = { em: 0, dados: [] };

async function incidentesAtivos(e) {
  if (Date.now() - _incCache.em < INC_CACHE_MS) return _incCache.dados;
  let dados = [];
  try {
    dados = await sb(e, 'movifiber_incidentes?status=eq.ativo&select=*&order=criado_em.desc&limit=50') || [];
  } catch (err) {
    // tabela ainda nao criada ou Supabase fora: o atendimento nao pode parar por isso
    if (!/PGRST205|does not exist|404/i.test(err.message)) console.error('[atendimento] incidentes:', err.message);
    dados = [];
  }
  _incCache = { em: Date.now(), dados };
  return dados;
}

/* O cliente esta reclamando de conexao?
   Vale ser generoso: o aviso so sai se ele TAMBEM estiver dentro de um
   incidente ativo, entao um falso positivo apenas informa quem ja estava
   mesmo sem internet. O caro seria o contrario — nao reconhecer e deixar o
   cliente esperando na fila por uma queda que a operacao ja conhece. */
const RX_QUEIXA_CONEXAO = [
  /\b(sem|nao tenho|acabou|falta|faltando) (internet|net|conexao|sinal|rede|link|wifi|fibra)\b/,
  /\b(internet|net|conexao|sinal|rede|link|wifi|fibra)\b[^.!?]{0,30}\b(caiu|caindo|parou|sumiu|off|offline|fora|ruim|lenta|lento|oscilando|instavel|travando|nao (funciona|vai|pega|conecta|navega))\b/,
  /\b(caiu|caindo|parou|sumiu)\b[^.!?]{0,25}\b(internet|net|conexao|sinal|rede|link|wifi|fibra)\b/,
  /\b(esta|ta|to|estou|tou) sem (internet|net|conexao|sinal|rede|nada)\b/,
  /\bfora do ar\b/, /\bsem conexao\b/, /\bsem acesso\b/,
  /\b(internet|net|conexao|sinal|rede)\b[^.!?]{0,20}\b(instabilidade|instavel|intermitente|oscilacao)\b/,
  /\bluz vermelha\b/, /\bl ?o ?s\b.{0,12}\b(onu|ont|caixinha|aparelho|modem|roteador)\b/,
  /\b(onu|ont|modem|roteador|caixinha)\b[^.!?]{0,20}\b(vermelh[ao]|piscando|apagad[ao]|sem luz)\b/,
  /\b(rompimento|rompeu|fibra rompida|cabo rompido)\b/,
  /\b(problema|defeito|falha|instabilidade)\b[^.!?]{0,25}\b(internet|net|conexao|sinal|rede|link|regiao|bairro|area|aqui)\b/,
  /\b(minha|nossa|a)? ?(regiao|bairro|rua|area|cidade)\b[^.!?]{0,25}\b(sem|fora|caiu|problema|instabilidade)\b/,
  /\bnao (esta|ta) (funcionando|pegando|navegando|conectando)\b/,
  /\bnao (navega|conecta|carrega|abre nada)\b/,
  /\b(internet|net|wifi)\b[^.!?]{0,15}\b(zero|pessima|horrivel|nao presta)\b/,
];
function pareceQueixaConexao(texto) {
  const t = normalizarTxt(texto);
  if (t.length < 3) return false;
  return RX_QUEIXA_CONEXAO.some(rx => rx.test(t));
}

/* Descobre o cadastro de quem escreveu — só para saber em que região a pessoa
   mora. Nenhum dado financeiro depende disto; a identificação por CPF do
   fluxo continua sendo a única porta para fatura, contrato e bloqueio.
   Ordem de confiança:
     1. vínculo permanente da conversa (o atendente amarrou o cadastro);
     2. sugestão gravada quando o cliente digitou um CPF válido no bot;
     3. telefone — último recurso, e só quando os dígitos conferem de fato. */
// 'whatsapp' primeiro porque e a unica que existe hoje na tabela `clientes`;
// as demais ficam como rede de seguranca se o espelho do IXC mudar. Cada
// coluna inexistente custa uma requisicao que volta 400 antes de ser pulada.
const COLS_FONE_CLIENTE = ['whatsapp', 'telefone_celular', 'celular', 'fone', 'telefone'];

async function clientePorIxcIdLeve(e, ixcId, nomeFallback) {
  const c = await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(ixcId)}&select=id,ixc_id,razao,nome&limit=1`)
    .catch(() => null);
  if (c) return { id: c.id, ixc_id: String(c.ixc_id), nome: nomeCliente(c) };
  // o cadastro pode não estar espelhado no Supabase; o ixc_id ainda serve para casar
  return { id: null, ixc_id: String(ixcId), nome: nomeFallback || null };
}

/* O telefone no cadastro vem mascarado ("(84) 99999-0001"), então o filtro do
   PostgREST é só uma PENEIRA: quem decide é a comparação dígito a dígito aqui,
   feita depois. Sem essa conferência, um curinga largo casaria com o número de
   outra pessoa — e o aviso sairia com o primeiro nome de um terceiro. */
async function clientePorFone(e, fone) {
  const locais = variantesFone(fone)
    .map(f => f.replace(/^55/, ''))
    .filter(v => v.length >= 10);                 // DDD + 8 ou 9 dígitos
  if (!locais.length) return null;
  const confere = valor => {
    const d = soDigitos(valor).replace(/^55/, '');
    if (d.length < 10) return false;
    return locais.some(v => d === v || d.endsWith(v.slice(-8)) && d.startsWith(v.slice(0, 2)));
  };
  for (const col of COLS_FONE_CLIENTE) {
    for (const v of locais) {
      const ddd = v.slice(0, 2), meio = v.slice(-8, -4), fim = v.slice(-4);
      const padrao = `*${ddd}*${meio}*${fim}*`;
      let linhas;
      try {
        linhas = await sb(e, `clientes?${col}=ilike.${encodeURIComponent(padrao)}`
          + `&select=id,ixc_id,razao,nome,${col}&limit=5`);
      } catch { linhas = null; break; }           // coluna inexistente nesta base
      for (const c of (linhas || [])) {
        if (confere(c[col])) {
          return { id: c.id, ixc_id: c.ixc_id == null ? null : String(c.ixc_id), nome: nomeCliente(c) };
        }
      }
    }
  }
  return null;
}

async function clienteDeQuemEscreveu(e, conversa, fone) {
  if (conversa && conversa.cliente_ixc_id) {
    return await clientePorIxcIdLeve(e, conversa.cliente_ixc_id, conversa.contato_nome);
  }
  if (conversa && conversa.cliente_sugerido_id) {
    return await clientePorIxcIdLeve(e, conversa.cliente_sugerido_id, conversa.cliente_sugerido_nome);
  }
  return await clientePorFone(e, fone);
}

function incidenteDoCliente(incidentes, cliente) {
  if (!cliente) return null;
  const id = cliente.id == null ? null : String(cliente.id);
  const ixc = cliente.ixc_id == null ? null : String(cliente.ixc_id);
  return incidentes.find(i => {
    const ids = Array.isArray(i.clientes_ids) ? i.clientes_ids.map(String) : [];
    const ixcs = Array.isArray(i.clientes_ixc) ? i.clientes_ixc.map(String) : [];
    return (id && ids.includes(id)) || (ixc && ixcs.includes(ixc));
  }) || null;
}

/* A previsão vai para o cliente, então tem de sair no fuso DELE.
   fmtDataHoraBR usa a hora da máquina, e a function roda em UTC — o cliente
   leria "21:30" para uma previsão das 18:30. */
const TZ_ISP = process.env.TZ_ISP || 'America/Fortaleza';
function fmtDataHoraLocal(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return d.toLocaleString('pt-BR', {
    timeZone: TZ_ISP, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).replace(',', '');
}

function textoDoIncidente(inc, cliente) {
  const previsao = inc.previsao
    ? fmtDataHoraLocal(inc.previsao)
    : 'sem previsão fechada ainda';
  const desde = inc.criado_em ? fmtDataHoraLocal(inc.criado_em) : '';
  const primeiroNome = String(cliente?.nome || '').trim().split(/\s+/)[0] || '';
  return montarTexto(inc.mensagem, {
    cliente: primeiroNome,
    regiao: inc.area_nome || inc.projeto_nome || 'sua região',
    projeto: inc.projeto_nome || '',
    previsao, desde,
    protocolo: inc.protocolo || '',
    titulo: inc.titulo || '',
  });
}

/* Ja avisamos esta pessoa sobre este incidente ha pouco tempo?
   Sem isto, quem manda tres mensagens seguidas ("oi", "sem internet", "alo")
   recebe o mesmo aviso tres vezes. */
async function jaAvisou(e, incidenteId, fone, horas = INC_REAVISO_H) {
  try {
    const desde = new Date(Date.now() - horas * 3600e3).toISOString();
    const r = await sbUm(e,
      `movifiber_incidente_avisos?incidente_id=eq.${encodeURIComponent(incidenteId)}`
      + `&contato_fone=eq.${encodeURIComponent(fone)}&enviado_em=gte.${desde}&select=id&limit=1`);
    return !!r;
  } catch { return false; }
}

/* ═══════════ AVISO EM MASSA DE UMA INSTABILIDADE ═══════════════════════════

   Até aqui o aviso de queda era só RESPOSTA: o cliente reclamava e o bot
   devolvia o protocolo e a previsão. Era de propósito — uma marcação errada
   não vira centenas de mensagens indevidas.

   Mas quem opera rede sabe que a ligação evitada vale mais: avisar a região
   ANTES de o telefone tocar é metade do suporte de uma queda. Então o disparo
   existe, MANUAL e com freios:

   • só administrador dispara;
   • só instabilidade ATIVA, e uma vez por instabilidade (repetir exige forçar);
   • o operador vê antes quantos vão receber, quantos têm telefone e quantos
     já foram avisados pelo bot;
   • quem já recebeu pelo bot não recebe de novo, e quem pediu para não receber
     campanha continua de fora;
   • o envio anda pela fila de campanhas — ritmo, prazo, freio automático se a
     falha passar de 15% — porque mandar 300 mensagens de uma vez derruba o
     número do atendimento, e aí ninguém mais é avisado de nada.

   Cada mensagem entra na conversa do cliente e no livro de avisos: quando ele
   responder "continua fora", o atendente vê o que foi dito, e o bot não repete
   o mesmo aviso. */
async function alvosDoIncidente(e, inc) {
  const ids = (Array.isArray(inc.clientes_ids) ? inc.clientes_ids : [])
    .map(x => String(x ?? '').trim()).filter(x => /^\d+$/.test(x));
  const fora = { semFone: 0, jaAvisados: 0, optout: 0, semContrato: 0 };
  if (!ids.length) return { alvos: [], ...fora, naArea: 0 };

  // em lotes: um IN com mil ids estoura o tamanho da URL
  const linhas = [];
  for (let i = 0; i < ids.length; i += 200) {
    const lote = ids.slice(i, i + 200).join(',');
    const r = await sb(e, `clientes?id=in.(${lote})&select=id,nome,razao,tel1,tel2,ixc_id,bairro,ativo`).catch(() => []);
    linhas.push(...(r || []));
  }

  /* SÓ QUEM TEM CONTRATO ATIVO

     A área do incidente é geográfica: o polígono e o vínculo com a caixa
     continuam valendo para quem cancelou e nunca foi retirado do mapa. No
     primeiro disparo real, 13 dos 22 clientes da área estavam cancelados — e
     o primeiro a receber "sua região está fora do ar" tinha cancelado o
     contrato. Mensagem em nome da empresa para ex-cliente é constrangedor e
     não tem como voltar atrás.

     Duas provas, medidas na base: `clientes.ativo` (a mesma regra que as
     campanhas comuns já usam) e, quando existem linhas de contrato, pelo
     menos uma com status 'A'. Nenhuma das duas sozinha resolve — 11 clientes
     ativos não têm linha de contrato nenhuma (falha de sincronismo) e 5
     marcados como ativos não têm contrato ativo. Juntas, as duas cobrem os
     dois buracos. */
  const ixcIds = linhas.map(c => String(c.ixc_id || '').trim()).filter(Boolean);
  const contratos = new Map();
  for (let i = 0; i < ixcIds.length; i += 200) {
    const lote = ixcIds.slice(i, i + 200).map(x => `"${x}"`).join(',');
    const r = await sb(e,
      `clientes_contratos?ixc_cliente_id=in.(${lote})&select=ixc_cliente_id,status_contrato`).catch(() => []);
    for (const k of (r || [])) {
      const cli = String(k.ixc_cliente_id);
      contratos.set(cli, (contratos.get(cli) || false) || String(k.status_contrato || '').toUpperCase() === 'A');
    }
  }
  const temContratoAtivo = c => {
    if (c.ativo !== true) return false;
    const cli = String(c.ixc_id || '').trim();
    if (!cli || !contratos.has(cli)) return true;   // sem linha de contrato: manda o cadastro
    return contratos.get(cli) === true;
  };

  const naoPerturbe = new Set(((await sb(e, 'atend_campanha_optout?select=fone&limit=5000').catch(() => [])) || [])
    .map(x => normalizarFone(x.fone)).filter(Boolean));
  const jaAvisado = new Set(((await sb(e,
    `movifiber_incidente_avisos?incidente_id=eq.${encodeURIComponent(inc.id)}&select=contato_fone&limit=5000`)
    .catch(() => [])) || []).map(x => normalizarFone(x.contato_fone)).filter(Boolean));

  const porFone = new Map();
  for (const c of linhas) {
    if (!temContratoAtivo(c)) { fora.semContrato++; continue; }
    const fone = normalizarFone(pick(c, 'tel1', 'tel2') || '');
    if (!fone || fone.length < 12) { fora.semFone++; continue; }
    if (jaAvisado.has(fone)) { fora.jaAvisados++; continue; }
    if (naoPerturbe.has(fone)) { fora.optout++; continue; }
    if (porFone.has(fone)) continue;      // dois cadastros, um telefone
    porFone.set(fone, {
      cliente_ixc_id: c.ixc_id ? String(c.ixc_id) : null,
      nome: nomeCliente(c) || '', fone, bairro: c.bairro || null,
    });
  }
  return { alvos: [...porFone.values()], ...fora, naArea: linhas.length };
}

/* O texto que vai para todo mundo. O nome de cada um entra na hora do envio,
   pelo campVariar da campanha — por isso o {primeiro_nome} entra aqui no lugar
   do nome, em vez de montar 300 textos diferentes. */
function textoDoDisparo(inc) {
  return textoDoIncidente(inc, { nome: '{primeiro_nome}' });
}

async function incidentePorId(e, id) {
  if (!id) return null;
  return await sbUm(e, `movifiber_incidentes?id=eq.${encodeURIComponent(String(id))}&select=*`).catch(() => null);
}

/* O lembrete de quem já recebeu o aviso completo. Repetir o texto inteiro a
   cada "bom dia" seria maçante; sumir com ele é pior — foi o que jogava o
   cliente no menu de novo, no meio de uma queda. */
function lembreteDoIncidente(inc) {
  const estado = {
    queda: 'segue fora do ar', lentidao: 'segue instável',
    manutencao: 'segue em manutenção', rompimento: 'segue com a fibra rompida',
  }[inc.tipo] || 'segue em manutenção';
  const previsao = inc.previsao ? fmtDataHoraLocal(inc.previsao) : 'sem previsão fechada ainda';
  return `⚠️ A região *${inc.area_nome || inc.projeto_nome || 'em que você está'}* ${estado} — `
    + `é o mesmo problema que já te avisamos.\n\n`
    + `⏱️ Previsão de normalização: *${previsao}*\n`
    + `📄 Protocolo: *${inc.protocolo || ''}*\n\n`
    + `Assim que o serviço voltar, sua conexão normaliza sozinha. `
    + `Não precisa abrir chamado nem reiniciar os equipamentos. 💚`;
}

/* Responde o aviso de instabilidade, se for o caso.
   Devolve null quando nao ha nada a fazer (o fluxo normal segue). */
async function avisarInstabilidade(e, { conversa, fone, texto }) {
  const incidentes = await incidentesAtivos(e);
  if (!incidentes.length) return null;

  // se todo incidente ativo espera reclamacao, o teste de texto vem primeiro:
  // e barato e evita consultar cadastro a cada "bom dia".
  const algumSemGatilho = incidentes.some(i => i.gatilho === 'qualquer');
  const queixa = pareceQueixaConexao(texto);
  if (!queixa && !algumSemGatilho) return null;

  const cliente = await clienteDeQuemEscreveu(e, conversa, fone);
  if (!cliente) return null;

  const inc = incidenteDoCliente(incidentes, cliente);
  if (!inc) return null;
  if (inc.gatilho !== 'qualquer' && !queixa) return null;

  /* ENQUANTO A REGIÃO ESTÁ FORA, A CONVERSA FICA TRAVADA NO AVISO

     O que acontecia: a cliente recebeu o aviso às 11:32 e escreveu "Boa tarde"
     às 13:43. Dentro da janela de 6 horas o aviso era PULADO — e, sem ele, a
     mensagem seguia para o fluxo normal: menu, "vou te encaminhar para um
     atendente" e "estamos em intervalo, voltamos às 14:00". Ela respondeu
     "Meu Deus". Três respostas automáticas para quem já sabia que a região
     estava fora, e nenhuma delas falando do problema dela.

     Agora, enquanto o incidente estiver ATIVO, qualquer mensagem de quem está
     na área para por aqui: o cliente recebe o aviso (completo na primeira vez,
     um lembrete curto depois) e o bot não roda mais nada — sem menu, sem fila,
     sem horário de intervalo. Quem destrava é a normalização da instabilidade,
     no MoviFiber.

     Duas exceções, e só duas:
     • conversa com atendente humano: quem está falando é gente, e o bot não
       interrompe — nem com lembrete;
     • rajada: no máximo um lembrete a cada 10 minutos. Cliente que manda cinco
       mensagens seguidas não leva cinco vezes o mesmo texto. */
  const comHumano = conversa.bot_ativo === false;
  const recebeuCompleto = await jaAvisou(e, inc.id, fone);

  let corpo = null;
  if (!recebeuCompleto) corpo = textoDoIncidente(inc, cliente);
  else if (!comHumano && !(await jaAvisou(e, inc.id, fone, INC_LEMBRETE_MIN / 60))) {
    corpo = lembreteDoIncidente(inc);
  }
  // nada a dizer agora (humano atendendo, ou lembrete recente): ainda assim a
  // conversa continua travada — é isso que impede o menu de aparecer
  if (!corpo || !corpo.trim()) return { incidente: inc, encerrou: false, travou: !comHumano };

  let envio = null;
  try {
    envio = await waEnviar(e, fone, corpo);
  } catch (err) {
    console.error('[atendimento] aviso de instabilidade:', err.message);
    return null;   // nao conseguiu falar: deixa o fluxo normal atender
  }
  await sb(e, 'atend_mensagens', {
    method: 'POST', prefer: 'return=minimal',
    body: {
      conversa_id: conversa.id, direcao: 'bot', conteudo: corpo,
      wa_id: idDaEvolution(envio), status: 'enviado',
    },
  }).catch(err => console.error('[atendimento] aviso/mensagem:', err.message));

  await sb(e, 'movifiber_incidente_avisos', {
    method: 'POST', prefer: 'return=minimal',
    body: {
      incidente_id: inc.id, conversa_id: conversa.id,
      contato_fone: fone, cliente_ixc_id: cliente.ixc_id || null,
    },
  }).catch(err => console.error('[atendimento] aviso/registro:', err.message));

  const patch = {
    ultima_msg: corpo.slice(0, 200),
    ultima_msg_em: new Date().toISOString(),
  };
  // a etiqueta e o que faz o atendente enxergar, no Kanban, que aquela fila
  // toda e da mesma queda — sem ela cada card parece um problema isolado
  const tags = Array.isArray(conversa.tags) ? conversa.tags : [];
  const etiqueta = 'Instabilidade';
  if (!tags.includes(etiqueta)) patch.tags = [...tags, etiqueta];
  // "encerrar" só vale para conversa que ainda está com o bot. Se um atendente
  // assumiu, tirar o card dele e devolver ao bot no meio do atendimento seria
  // pior que o problema: o aviso sai, a conversa continua onde está.
  if (inc.encerrar && !comHumano) {
    // aviso resolve sozinho: nao ocupa atendente com uma queda ja conhecida
    patch.coluna = 'aguardando';
    patch.bot_ativo = true;
  }
  await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
    method: 'PATCH', prefer: 'return=minimal', body: patch,
  }).catch(err => console.error('[atendimento] aviso/conversa:', err.message));
  Object.assign(conversa, patch);

  await logFluxo(e, {
    conversa_id: conversa.id, contato_fone: fone,
    node_tipo: 'instabilidade', resultado: inc.protocolo || inc.id, entrada: texto,
  });

  return { incidente: inc, encerrou: !!inc.encerrar && !comHumano, travou: !comHumano };
}

/* Instabilidade ativa de um cliente, para o painel do atendente. */
async function instabilidadeDoIxcId(e, ixcId) {
  const incidentes = await incidentesAtivos(e);
  if (!incidentes.length) return null;
  const cli = await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(ixcId)}&select=id,ixc_id&limit=1`).catch(() => null);
  const inc = incidenteDoCliente(incidentes, { id: cli ? cli.id : null, ixc_id: ixcId });
  if (!inc) return null;
  return {
    id: inc.id, protocolo: inc.protocolo || null, titulo: inc.titulo,
    tipo: inc.tipo, regiao: inc.area_nome || inc.projeto_nome || null,
    previsao: inc.previsao || null, desde: inc.criado_em || null,
    afetados: inc.afetados || 0,
  };
}

// ============================================================================
// MONITOR DE CTO — a resposta do dono ao alerta
// ----------------------------------------------------------------------------
// O MoviFiber (api/movifiber.js, a cada 3 min pelo pg_cron) manda um WhatsApp
// quando todos os clientes online de uma caixa caem juntos. A resposta chega
// aqui, pelo webhook:
//   "1" / "sim" / "ativar"  -> cria a instabilidade (igual à marcação manual
//                              no MoviFiber) para os clientes da caixa;
//   "1 2h"                  -> idem, com previsão de 2 horas;
//   "1 C17"                 -> só o alerta C17 (quando vieram várias caixas);
//   "2" / "não" / "ignorar" -> ignora;
//   "status"                -> o que está em alerta agora.
// Só vale para os números cadastrados no monitor, e "1"/"2" só são comando
// quando há alerta pendente (ou quando a mensagem cita o alerta) — fora disso
// o número segue falando com o atendimento normalmente.
// ============================================================================
const MON_CFG_MS = 30000;
const MON_JANELA_H = 6;
let _monCfgCache = { em: 0, cfg: null };

async function monitorCtoConfig(e) {
  if (Date.now() - _monCfgCache.em < MON_CFG_MS) return _monCfgCache.cfg;
  let cfg = null;
  try { cfg = await sbUm(e, 'monitor_cto_config?id=eq.1&select=ativo,fones,previsao_horas,gatilho,encerrar,retorno_pct,auto_normalizar'); }
  catch { cfg = null; }
  _monCfgCache = { em: Date.now(), cfg };
  return cfg;
}

function comandoMonitorCto(texto) {
  const t = normalizarTxt(texto).replace(/[!.?]+$/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > 40) return null;
  let m;
  if ((m = t.match(/^(1|sim|s|ativar|ativa|ativo|ative|confirmo|confirmar|pode ativar)(?:\s+(.*))?$/))) return { acao: 'ativar', resto: m[2] || '' };
  if ((m = t.match(/^(2|nao|n|ignorar|ignora|ignore)(?:\s+(.*))?$/))) return { acao: 'ignorar', resto: m[2] || '' };
  if (/^(status|ctos?|monitor|alertas?)$/.test(t)) return { acao: 'status', resto: '' };
  return null;
}

// "2h", "2 horas", "90min" -> horas; "c17" -> código do alerta
function lerRestoMonitor(resto) {
  const r = { horas: null, codigo: null };
  const cod = String(resto || '').match(/\bc\s?(\d{1,9})\b/i);
  if (cod) r.codigo = 'C' + cod[1];
  const h = String(resto || '').match(/\b(\d{1,2})(?:[.,](\d))?\s*(h|hs|hr|hrs|hora|horas)\b/i);
  const mi = String(resto || '').match(/\b(\d{2,3})\s*(min|minutos?)\b/i);
  if (h) r.horas = Number(h[1]) + (h[2] ? Number(h[2]) / 10 : 0);
  else if (mi) r.horas = Number(mi[1]) / 60;
  return r;
}

const MODELO_AVISO_QUEDA =
  'Olá {{cliente}}! 👋\n\n'
  + 'Identificamos uma *instabilidade na nossa rede* que afeta a região *{{regiao}}*. '
  + 'Nossa equipe técnica já está no local trabalhando na correção.\n\n'
  + '⏱️ Previsão de normalização: *{{previsao}}*\n'
  + '📄 Protocolo: *{{protocolo}}*\n\n'
  + 'Não é preciso abrir chamado nem reiniciar seus equipamentos — assim que o serviço for '
  + 'restabelecido, sua conexão volta sozinha.\n\nObrigado pela compreensão! 💚';

function protocoloIncidente() {
  return 'INC-' + Date.now().toString(36).toUpperCase().slice(-5)
    + Math.random().toString(36).slice(2, 4).toUpperCase();
}

/* Cria a instabilidade de UMA caixa a partir do alerta — os mesmos campos que
   a marcação manual do MoviFiber grava, para o bot do MoviTalk tratar igual. */
async function ativarAlertaCto(e, alerta, cfg, { horas, fone }) {
  const clientes = Array.isArray(alerta.clientes) ? alerta.clientes : [];
  const ids = [...new Set(clientes.map(c => c.id).filter(v => v != null && /^\d+$/.test(String(v))).map(Number))];
  const ixc = [...new Set(clientes.map(c => c.cli_ixc).filter(Boolean).map(String))];
  const bairros = (Array.isArray(alerta.bairros) ? alerta.bairros : []).map(b => b.nome).filter(Boolean);
  const regiao = bairros.slice(0, 2).join(' e ') || alerta.caixa_nome || 'sua região';
  const h = horas != null ? horas : Number(cfg.previsao_horas || 0);
  const agora = new Date();
  const row = {
    protocolo: protocoloIncidente(),
    titulo: `Queda na ${alerta.caixa_nome || 'caixa'} (monitor)`,
    tipo: 'queda', escopo: 'caixas',
    projeto_id: null, projeto_nome: alerta.projeto_nome || null,
    area_nome: regiao, poligono: [],
    caixas: [{ id: alerta.caixa_chave, nome: alerta.caixa_nome || alerta.caixa_chave }],
    mensagem: MODELO_AVISO_QUEDA,
    gatilho: cfg.gatilho === 'reclamacao' ? 'reclamacao' : 'qualquer',
    encerrar: cfg.encerrar !== false,
    previsao: h > 0 ? new Date(agora.getTime() + h * 3600e3).toISOString() : null,
    status: 'ativo',
    clientes_ids: ids, clientes_ixc: ixc, afetados: Math.max(ids.length, ixc.length),
    criado_em: agora.toISOString(), atualizado_em: agora.toISOString(),
    criado_por: `Monitor de CTO (WhatsApp ${fone})`,
    origem: 'monitor', monitor_alerta_id: alerta.id,
  };
  // reserva o alerta ANTES de criar a instabilidade: duas respostas quase juntas
  // (ou a Evolution repetindo a entrega) não podem abrir duas instabilidades
  const reservado = await sb(e, `monitor_cto_alertas?id=eq.${alerta.id}&status=eq.pendente`, {
    method: 'PATCH',
    body: { status: 'ativado', respondido_em: agora.toISOString(), respondido_por: fone },
  });
  if (!Array.isArray(reservado) || !reservado.length) throw new Error('alerta já respondido');
  let inc;
  try {
    inc = await sbUm(e, 'movifiber_incidentes', { method: 'POST', body: row });
  } catch (err) {
    await sb(e, `monitor_cto_alertas?id=eq.${alerta.id}`, {
      method: 'PATCH', prefer: 'return=minimal', body: { status: 'pendente', respondido_em: null, respondido_por: null },
    }).catch(() => {});
    throw err;
  }
  await sb(e, `monitor_cto_alertas?id=eq.${alerta.id}`, {
    method: 'PATCH', prefer: 'return=minimal', body: { incidente_id: inc.id },
  }).catch(err => console.error('[monitor-cto] vínculo do incidente:', err.message));
  return { inc, regiao, previsao: row.previsao };
}

async function respostaMonitorCto(e, { fone, texto, waId, citado }) {
  const cmd = comandoMonitorCto(texto);
  if (!cmd) return null;
  const cfg = await monitorCtoConfig(e);
  if (!cfg || !Array.isArray(cfg.fones) || !cfg.fones.length) return null;
  const meus = new Set(variantesFone(fone));
  const doDono = cfg.fones.some(f => variantesFone(f).some(v => meus.has(v)));
  if (!doDono) return null;

  // a Evolution às vezes entrega a mesma mensagem duas vezes
  if (waId) {
    const ja = await sbUm(e, `monitor_cto_alertas?resposta_wa_id=eq.${encodeURIComponent(waId)}&select=id&limit=1`).catch(() => null);
    if (ja) return { ignorado: 'resposta repetida' };
  }

  if (cmd.acao === 'status') {
    const vivos = await sb(e, 'monitor_cto_alertas?status=in.(pendente,ativado)&select=codigo,caixa_nome,caidos,status,detectado_em&order=detectado_em.desc&limit=15').catch(() => []) || [];
    const corpo = vivos.length
      ? '📡 *Monitor de CTO — agora*\n\n' + vivos.map(a => `${a.status === 'ativado' ? '🔴 aviso ativo' : '⏳ aguardando resposta'} · *${a.caixa_nome}* (${a.caidos} caídos) _${a.codigo}_`).join('\n')
      : `📡 *Monitor de CTO*\n\nNenhuma caixa em alerta agora. ✅${cfg.ativo ? '' : '\n⚠️ O monitor está DESLIGADO no MoviFiber.'}`;
    await waEnviar(e, fone, corpo).catch(err => console.error('[monitor-cto] status:', err.message));
    return { acao: 'status', alertas: vivos.length };
  }

  const resto = lerRestoMonitor(cmd.resto);
  const desde = new Date(Date.now() - MON_JANELA_H * 3600e3).toISOString();
  let pendentes = await sb(e, `monitor_cto_alertas?status=eq.pendente&detectado_em=gte.${desde}&select=*&order=detectado_em.desc&limit=50`).catch(() => []) || [];
  // 1) citou o alerta: vale o alerta citado
  if (citado) {
    const doCitado = pendentes.filter(a => (a.wa_msg_ids || []).includes(citado));
    if (doCitado.length) pendentes = doCitado;
    else {
      const tratado = await sbUm(e, `monitor_cto_alertas?wa_msg_ids=cs.${encodeURIComponent(JSON.stringify([citado]))}&select=codigo,status&limit=1`).catch(() => null);
      if (!tratado) return null;     // citou outra coisa: conversa normal
      await waEnviar(e, fone, `ℹ️ O alerta ${tratado.codigo} já foi tratado (${tratado.status}).`).catch(() => {});
      return { acao: cmd.acao, ignorado: 'alerta já tratado' };
    }
  } else if (resto.codigo) {
    pendentes = pendentes.filter(a => String(a.codigo).toUpperCase() === resto.codigo.toUpperCase());
  } else if (pendentes.length) {
    // 2) sem citar: o último lote enviado
    const lote = pendentes[0].lote;
    pendentes = pendentes.filter(a => a.lote === lote);
  }
  if (!pendentes.length) return null;   // "1" sem alerta pendente: é conversa normal

  const agora = new Date().toISOString();
  if (cmd.acao === 'ignorar') {
    const ids = pendentes.map(a => a.id).join(',');
    await sb(e, `monitor_cto_alertas?id=in.(${ids})&status=eq.pendente`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: { status: 'ignorado', respondido_em: agora, respondido_por: fone, resposta_wa_id: waId },
    });
    await waEnviar(e, fone, `👍 Ok, ignorei: ${pendentes.map(a => `*${a.caixa_nome}*`).join(', ')}. `
      + 'Nenhum aviso foi ativado para os clientes.').catch(() => {});
    return { acao: 'ignorar', alertas: pendentes.map(a => a.codigo) };
  }

  // ativar
  const feitos = [], falhas = [];
  for (const a of pendentes) {
    try { feitos.push({ a, ...(await ativarAlertaCto(e, a, cfg, { horas: resto.horas, fone })) }); }
    catch (err) { falhas.push(`${a.caixa_nome}: ${err.message}`); console.error('[monitor-cto] ativar:', err.message); }
  }
  if (feitos.length) {
    await sb(e, `monitor_cto_alertas?id=eq.${feitos[0].a.id}`, {
      method: 'PATCH', prefer: 'return=minimal', body: { resposta_wa_id: waId },
    }).catch(() => {});
    _incCache = { em: 0, dados: [] };    // o bot passa a enxergar a queda na hora
  }
  const linhas = feitos.map(f => `🔴 *${f.a.caixa_nome}* — ${f.regiao}\n`
    + `   👥 ${f.inc.afetados} clientes · 📄 ${f.inc.protocolo}`
    + (f.previsao ? ` · ⏱️ previsão ${fmtDataHoraLocal(f.previsao)}` : ''));
  const corpo = (feitos.length
    ? `✅ *Aviso de região off-line ativado*\n\n${linhas.join('\n\n')}\n\n`
      + `${cfg.gatilho === 'reclamacao' ? 'Quem reclamar da conexão' : 'Quem dessas caixas escrever'} no WhatsApp recebe o aviso na hora.`
      + (cfg.auto_normalizar !== false ? ` Encerro sozinho quando ${cfg.retorno_pct || 80}% voltarem.` : '')
      + '\nPara mudar a previsão ou encerrar antes: MoviFiber › Instabilidades.'
    : '⚠️ Não consegui ativar o aviso.')
    + (falhas.length ? `\n\n⚠️ Falhou: ${falhas.join(' | ')}` : '');
  await waEnviar(e, fone, corpo).catch(err => console.error('[monitor-cto] confirmação:', err.message));
  return { acao: 'ativar', ativados: feitos.map(f => f.inc.protocolo), falhas };
}

/* ===== OS no IXC aberta pelo MoviTalk (atendente e robô) =====
   Vai direto para o IXC e volta com o número na hora: o IXC é o lugar da OS
   (encaminhar, agendar, executar e fechar acontecem lá ou pelo moviTec). Com
   técnico, ela já nasce encaminhada e cai no moviTec dele na rodada seguinte.
   A senha do cliente nunca é lida. */
const PRIORIDADES_CHAMADO = ['baixa', 'media', 'alta'];

// POST sem o cabeçalho "ixcsoft" é gravação no IXC (com "listar" é leitura)
async function ixcInserirOs(e, corpo) {
  if (!e.IXC_USER || !e.IXC_TOKEN) throw new Error('IXC não configurado (IXC_USER / IXC_TOKEN).');
  const auth = Buffer.from(`${e.IXC_USER}:${e.IXC_TOKEN}`).toString('base64');
  const r = await fetchComPrazo(`${e.IXC_URL}/webservice/v1/su_oss_chamado`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
    body: JSON.stringify(corpo),
  }, 25000);
  const txt = await r.text();
  if (!r.ok) throw new Error(`IXC ${r.status}`);
  let d = null;
  try { d = JSON.parse(txt); } catch { throw new Error('o IXC respondeu fora do formato esperado'); }
  if (d && String(d.type || '').toLowerCase() === 'error') {
    // a mensagem do IXC vem com um link para a tela dele ("Clique aqui"): fica só o texto
    const err = new Error(textoIxc(String(d.message || 'o IXC recusou a OS').replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, '')).slice(0, 300));
    err.recusa = true;
    throw err;
  }
  return d || {};
}

// o assunto escolhido, com o setor e o prazo decididos na configuração
async function assuntoParaOs(e, assuntoId) {
  const aid = String(assuntoId ?? '').trim();
  if (!/^\d{1,9}$/.test(aid)) return null;
  const a = await sbUm(e, `central_assuntos_efetivo?assunto_id=eq.${aid}&na_central=is.true&select=assunto_id,assunto,setor_id,prazo_horas`);
  return a ? { id: String(a.assunto_id), nome: a.assunto, setor_id: a.setor_id ? String(a.setor_id) : null,
    prazo_horas: a.prazo_horas == null ? null : Number(a.prazo_horas) } : null;
}

async function abrirOsNoIxc(e, { ixcId, assunto, prioridade = 'media', descricao = '', tecnico = null, origem = 'movitalk', autor = null, conversaId = null }) {
  const id = encodeURIComponent(String(ixcId));
  const [logins, contratos, cfg] = await Promise.all([
    sb(e, `clientes_logins?ixc_cliente_id=eq.${id}&select=ixc_id,ixc_contrato_id,ativo&order=ativo.desc.nullslast&limit=5`).catch(() => []),
    sb(e, `clientes_contratos?ixc_cliente_id=eq.${id}&select=ixc_id,status_contrato&limit=10`).catch(() => []),
    sbUm(e, 'ixc_sync_config?id=eq.1&select=os_codigos').catch(() => null),
  ]);
  const login = (Array.isArray(logins) ? logins : []).find(l => idValido(l.ixc_id)) || null;
  const ctrs = Array.isArray(contratos) ? contratos : [];
  const contrato = (login && idValido(login.ixc_contrato_id))
    || idValido((ctrs.find(c => String(c.status_contrato || '').toUpperCase() === 'A') || ctrs[0] || {}).ixc_id);
  const rodape = origem === 'bot' ? 'Aberta pelo robô do WhatsApp (MoviTalk).' : `Aberta pelo MoviTalk${autor ? ' — ' + autor : ''}.`;
  const corpo = corpoAbrirOs({ ixcId, assunto, prioridade, descricao, tecnicoIxc: tecnico ? tecnico.ixc_funcionario_id : null,
    login: login ? login.ixc_id : null, contrato, codigos: cfg ? cfg.os_codigos : null, rodape });
  const d = await ixcInserirOs(e, corpo);
  const osId = idValido(d.id || d.id_chamado || d.registro);
  if (!osId) throw new Error('o IXC respondeu sem o número da OS');
  // relê: a OS existe, com o status pedido (EN = já encaminhada ao técnico)
  let rel = null;
  try {
    const v = await ixc(e, 'su_oss_chamado', { qtype: 'su_oss_chamado.id', query: osId, oper: '=', page: '1', rp: '1' });
    rel = (v && v.registros && v.registros[0]) || null;
  } catch (err) { console.error('[os no ixc] reler:', err.message); }
  const status = rel ? String(rel.status || '').trim().toUpperCase() || corpo.status : corpo.status;
  // quem abriu: a aba Suporte mostra "aberta aqui pelo MoviTalk / pelo robô"
  await sb(e, 'ixc_acoes', {
    method: 'POST', prefer: 'return=minimal',
    body: {
      acao: 'abrir', ixc_os_id: osId, status: 'feita', tentativas: 1, origem, feita_em: new Date().toISOString(),
      dados: { conversa_id: conversaId || null, autor: autor || null },
      resposta: { id: osId, tipo: d.type || null, status, id_tecnico: rel ? idValido(rel.id_tecnico) : null, setor: rel ? idValido(rel.setor) : null },
    },
  }).catch(err => console.error('[os no ixc] registro:', err.message));
  return {
    id: osId, status, encaminhada: status === 'EN',
    com_login: !!login, com_contrato: !!contrato,
    prazo_em: assunto.prazo_horas > 0 ? new Date(Date.now() + assunto.prazo_horas * 36e5).toISOString() : null,
  };
}

/* O que o cliente escreveu ao robô, para a OS não chegar ao técnico só com "2"
   (a opção do menu). Fica de fora o que parece documento, telefone ou senha. */
const TEXTO_SENSIVEL = /senha|password|\bpass\b|\bpin\b|cpf|cnpj|cart[aã]o/i;
async function descricaoDoRobo(e, conversaId, ultima) {
  let frases = [];
  try {
    const l = await sb(e, `atend_mensagens?conversa_id=eq.${Number(conversaId)}&direcao=eq.in&select=conteudo,tipo&order=created_at.desc&limit=12`);
    frases = (Array.isArray(l) ? l : [])
      .filter(m => !m.tipo || m.tipo === 'texto')
      .map(m => String(m.conteudo || '').replace(/\s+/g, ' ').trim())
      .filter(t => (t.match(/[A-Za-zÀ-ÿ]{3,}/g) || []).length >= 2 && !TEXTO_SENSIVEL.test(t))
      .map(t => t.replace(/\d[\d.\-/ ]{5,}\d/g, '…'))
      .reverse();
  } catch { /* segue com o texto padrão */ }
  const visto = new Set();
  const texto = frases.filter(t => !visto.has(t) && visto.add(t)).slice(-3).join(' / ').slice(0, 400);
  if (texto) return `Cliente pelo WhatsApp: ${texto}`;
  const u = String(ultima || '').trim();
  return (u.match(/[A-Za-zÀ-ÿ]{3,}/g) || []).length >= 2 && !TEXTO_SENSIVEL.test(u)
    ? `Cliente pelo WhatsApp: ${u.slice(0, 200)}` : 'Cliente pediu atendimento técnico pelo WhatsApp.';
}

// Assuntos que a equipe pode escolher ao abrir chamado (Central de Chamados):
// os do IXC com o setor, o prazo e a prioridade decididos no MoviOne.
async function assuntosDaCentral(e) {
  const [ass, setores] = await Promise.all([
    sb(e, 'central_assuntos_efetivo?na_central=is.true&select=assunto_id,assunto,setor_id,gera_os,prazo_horas,prioridade&order=assunto.asc&limit=300'),
    sb(e, 'ixc_setores?select=id,setor&limit=300'),
  ]);
  const nomeSetor = new Map((setores || []).map(s => [String(s.id), String(s.setor || '').trim()]));
  return (ass || []).map(a => ({
    id: String(a.assunto_id), nome: a.assunto, setor_id: a.setor_id || null,
    setor: a.setor_id ? nomeSetor.get(String(a.setor_id)) || null : null,
    gera_os: !!a.gera_os, prazo_horas: a.prazo_horas == null ? null : Number(a.prazo_horas),
    prioridade: PRIORIDADES_CHAMADO.includes(a.prioridade) ? a.prioridade : 'media',
  }));
}

const CONECTORES = {

  // PORTEIRO: se o número JÁ está vinculado a um cadastro (vínculo feito à mão
  // por um atendente), nem pergunta — o bot já sabe quem é. Senão, pede o CPF,
  // que vale só para este atendimento e fica como SUGESTÃO de vínculo.
  async identificar_cpf({ e, conversa, vars, texto }) {
    // vínculo permanente: segue direto
    if (conversa.cliente_ixc_id) {
      return { resultado: 'ok', variaveis: { cliente_id: conversa.cliente_ixc_id } };
    }
    // já identificou nesta mesma conversa: não repete a pergunta
    if (vars.cliente_id) return { resultado: 'ok', variaveis: { cliente_id: vars.cliente_id } };

    const doc = soDigitos(texto);
    if (doc.length < 11) return { resultado: 'aguardando' };
    if (!documentoValido(doc)) {
      return { resultado: 'invalido', anexoTexto: 'Esse CPF não parece válido. Confira os números e envie novamente. 🔢' };
    }
    const achado = await acharClientePorDocumento(e, doc);
    if (!achado) {
      return { resultado: 'nao_encontrado', anexoTexto: 'Não localizei nenhum cadastro com esse CPF. Vou te encaminhar para um atendente conferir. 👤' };
    }
    const { cliente, contrato } = achado;
    const primeiro = String(nomeCliente(cliente) || '').split(/\s+/)[0];
    return {
      resultado: 'ok',
      variaveis: {
        cliente_id: cliente.ixc_id,       // vale só nesta sessão do fluxo
        cliente_nome: primeiro,
        plano: contrato?.plano || '',
      },
      // NÃO grava cliente_ixc_id: vínculo é ato manual do atendente.
      // Grava só a sugestão, para o painel oferecer "vincular com um clique".
      patchConversa: { cliente_sugerido_id: String(cliente.ixc_id), cliente_sugerido_nome: nomeCliente(cliente) },
      anexoTexto: `Tudo certo, ${primeiro}! ✅`,
    };
  },

  async consultar_bloqueio({ e, conversa, vars }) {
    const id = vars.cliente_id || conversa.cliente_ixc_id;
    if (!id) return { resultado: 'sem_cliente' };
    // status de acesso é crítico e muda a toda hora: consulta o IXC ao vivo
    const d = await ixc(e, 'cliente_contrato', {
      qtype: 'cliente_contrato.id_cliente', query: String(id), oper: '=', rp: '20',
    });
    const contratos = d.registros || [];
    // status_internet: A ativo · CM/CA/FA bloqueios · D desativado
    const bloqueado = contratos.some(c => IXC_BLOQUEIOS.includes(String(c.status_internet || '').toUpperCase()));
    return {
      resultado: bloqueado ? 'sim' : 'nao',
      variaveis: { bloqueado: bloqueado ? 'sim' : 'nao' },
      patchConversa: { cliente_snapshot: { ...(conversa.cliente_snapshot || {}), bloqueado } },
    };
  },

  // 2ª via completa: PDF + Pix + código de barras, cada um em SUA mensagem.
  // Separado de propósito: no celular o cliente precisa segurar o balão para
  // copiar, e se Pix e código de barras vierem juntos ele copia os dois e o
  // app do banco não reconhece. Antes só saía a linha digitável no meio de um
  // texto — inútil para quem paga pelo aplicativo.
  async enviar_fatura({ e, conversa, vars, texto }) {
    const id = vars.cliente_id || conversa.cliente_ixc_id;
    if (!id) return { resultado: 'sem_cliente' };
    // R=recebido/pago, C=cancelado — qualquer outro está em aberto
    const abertas = (await faturasDoCliente(e, id, 100))
      .filter(f => !['R', 'C'].includes(String(f.status || '').toUpperCase()));
    if (!abertas.length) return { resultado: 'sem_debito', anexoTexto: 'Não encontrei faturas em aberto. Está tudo em dia! ✅' };

    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const rotulo = (x, i) => {
      const v = parseDataIXC(x.data_vencimento);
      const at = v ? Math.max(0, diasCorridos(v, hoje)) : 0;
      return `${i + 1}️⃣ ${fmtMoeda(valorEmAbertoIXC(x))} — vence ${fmtDataBR(v) || x.data_vencimento}`
           + (at > 0 ? ` (${at}d em atraso)` : '');
    };

    let f = null;
    if (abertas.length === 1) {
      f = abertas[0];
    } else if (Array.isArray(vars.faturas_opcoes) && vars.faturas_opcoes.length) {
      // reexecução: a mensagem que chegou agora é a escolha do cliente
      const n = parseInt(String(texto || '').replace(/\D/g, ''), 10);
      if (!(n >= 1 && n <= vars.faturas_opcoes.length)) {
        return {
          resultado: 'invalido',
          anexoTexto: `Responda com o número da fatura, de 1 a ${vars.faturas_opcoes.length}. 🔢`,
        };
      }
      f = abertas.find(x => String(x.id) === String(vars.faturas_opcoes[n - 1])) || null;
      if (!f) {
        // pagou entre a listagem e a escolha: relista em vez de mandar boleto pago
        return {
          resultado: 'aguardando',
          variaveis: { faturas_opcoes: abertas.map(x => String(x.id)) },
          mensagens: [{ texto: 'Essa fatura não está mais em aberto. Escolha uma das atuais:\n\n'
            + abertas.map(rotulo).join('\n') + '\n\nResponda com o número.' }],
        };
      }
    } else {
      // primeira passagem com mais de uma fatura: o cliente escolhe qual pagar
      const lista = abertas.slice(0, 8);
      return {
        resultado: 'aguardando',
        variaveis: { faturas_opcoes: lista.map(x => String(x.id)) },
        mensagens: [{
          texto: `Você tem ${abertas.length} faturas em aberto. Qual você quer pagar?\n\n`
            + lista.map(rotulo).join('\n')
            + (abertas.length > lista.length ? `\n\n(mostrando as ${lista.length} mais antigas)` : '')
            + '\n\nResponda com o número.',
        }],
      };
    }

    const venc = parseDataIXC(f.data_vencimento);
    const atraso = venc ? Math.max(0, diasCorridos(venc, hoje)) : 0;
    const mensagens = [];

    // 1) resumo — situa o cliente antes dos códigos. Título com baixa ou
    // cancelamento parcial mostra o que FALTA pagar, e diz de onde veio
    const aberto = valorEmAbertoIXC(f);
    const face = numeroIXC(f.valor);
    const resumo = [
      aberto < face
        ? `Valor em aberto: ${fmtMoeda(aberto)} (fatura original de ${fmtMoeda(face)})`
        : `Fatura de ${fmtMoeda(face)}`,
      `Vencimento: ${fmtDataBR(venc) || f.data_vencimento}${atraso > 0 ? ` (${atraso} dia${atraso > 1 ? 's' : ''} em atraso)` : ''}`,
      abertas.length > 1 ? `(você tem ${abertas.length} faturas em aberto)` : '',
      f.gateway_link ? `\nPagar pelo site:\n${f.gateway_link}` : '',
    ].filter(Boolean).join('\n');
    mensagens.push({ texto: resumo });

    // 2) PDF do boleto
    try {
      const b = await ixc(e, 'get_boleto', {
        boletos: String(f.id), juros: 'N', multa: 'N', atualiza_boleto: 'N',
        tipo_boleto: 'arquivo', base64: 'S',
      }, 'listar');
      const b64 = acharBase64(b);
      if (b64) {
        mensagens.push({
          texto: 'Boleto em PDF 📄',
          rotulo: '📄 Boleto em PDF',
          midia: { base64: b64, tipo: 'document', mimetype: 'application/pdf', nomeArquivo: `fatura-${f.id}.pdf` },
        });
      }
    } catch (err) { console.error('[atendimento] boleto pdf:', err.message); }

    // 3) Pix — a imagem do QR com a orientação e, sozinho na mensagem seguinte, o
    // código (conferido: código que não fecha não vai, o cliente não pagaria)
    const g = await cobrancaDoIxc(e, 'pix', f.id, 20e3);
    if (g.ok) mensagens.push(...mensagensDoPix(g.pix, g.qr));
    const aviso = g.ok ? null : 'foi sem o Pix: ' + motivoSemPix(g, f.id);

    // 4) código de barras — também isolado
    if (f.linha_digitavel) {
      mensagens.push({ texto: 'Código de barras 🧾' });
      mensagens.push({ texto: String(f.linha_digitavel) });
    }

    // 5) a nota fiscal desta fatura, quando já emitida no IXC
    if (await nfComFaturaLigada(e)) {
      try {
        const vendasCliente = await vendasDoCliente(e, id).catch(() => null);
        const nf = await notasDasFaturas(e, [f], { vendasCliente });
        for (const n of (nf.porFatura.get(String(f.id)) || []).slice(0, 4)) {
          const arq = await arquivoDaNota(e, n);
          if (arq.base64) {
            mensagens.push({
              texto: `${rotuloNota(n)} 🧾`, rotulo: `🧾 ${rotuloNota(n)}`,
              midia: { base64: arq.base64, tipo: 'document', mimetype: 'application/pdf', nomeArquivo: `nota-fiscal-${n.numero}.pdf` },
            });
          } else if (arq.link) {
            mensagens.push({ texto: `🧾 ${rotuloNota(n)}:\n${arq.link}` });
          }
        }
      } catch (err) { console.error('[atendimento] nota fiscal:', err.message); }
    }


    return {
      resultado: 'ok',
      variaveis: {
        fatura_id: f.id, fatura_valor: fmtMoeda(aberto),
        fatura_venc: fmtDataBR(venc) || f.data_vencimento,
        faturas_abertas: abertas.length,
        faturas_opcoes: null,   // zera: nova 2ª via nesta sessão pergunta de novo
      },
      mensagens,
      aviso,
    };
  },

  async enviar_pix({ e, conversa, vars }) {
    const id = vars.cliente_id || conversa.cliente_ixc_id;
    if (!id) return { resultado: 'sem_cliente' };
    let faturaId = vars.fatura_id;
    if (!faturaId) {
      const ab = (await faturasDoCliente(e, id, 100))
        .filter(f => !['R', 'C'].includes(String(f.status || '').toUpperCase()));
      if (!ab.length) return { resultado: 'sem_debito', anexoTexto: 'Você não tem faturas em aberto. ✅' };
      faturaId = ab[0].id;
    }
    const g = await cobrancaDoIxc(e, 'pix', faturaId, 20e3);
    // IXC fora do ar segue como falha do bloco (o motor decide a saída); Pix que
    // não veio ou não confere vai para o Financeiro
    if (!g.ok && ['erro', 'demorou'].includes(g.motivo)) throw new Error(g.erro);
    if (!g.ok) return { resultado: 'erro', aviso: motivoSemPix(g, faturaId), anexoTexto: 'Não consegui gerar o Pix agora. Vou te encaminhar para o Financeiro.' };
    // o código vai SOZINHO: colado ao texto do nó, o cliente copiava a frase
    // junto e o app do banco recusava. A orientação vem na mensagem de antes,
    // na legenda da imagem do QR.
    return { resultado: 'ok', variaveis: { pix: g.pix }, mensagens: mensagensDoPix(g.pix, g.qr) };
  },

  // Abre a OS direto no IXC (assunto do robô escolhido nas Configurações do
  // MoviTalk), sem técnico: o escritório encaminha lá. Se não der (conversa sem
  // cadastro do IXC, assunto não escolhido, IXC fora), o erro SOBE: o texto do
  // bloco ("já registrei...") não pode chegar ao cliente sem OS nenhuma — o
  // motor avisa o cliente e entrega a conversa a um atendente.
  async abrir_chamado({ e, conversa, vars }) {
    const ixcId = idValido(vars.cliente_id || conversa.cliente_ixc_id);
    if (!ixcId) throw new Error('conversa sem cadastro do IXC: a OS precisa de um cliente');
    const cfg = await sbUm(e, 'ixc_sync_config?id=eq.1&select=os_bot_assunto').catch(() => null);
    const assunto = await assuntoParaOs(e, cfg && cfg.os_bot_assunto);
    if (!assunto) throw new Error('assunto das OS do robô não escolhido (MoviTalk › Configurações › OS no IXC)');
    const criado = await abrirOsNoIxc(e, {
      ixcId, assunto, prioridade: 'media', origem: 'bot', conversaId: conversa.id,
      descricao: await descricaoDoRobo(e, conversa.id, vars.ultima_msg),
    });
    return {
      resultado: 'ok',
      variaveis: { chamado_id: criado.id },
      patchConversa: { chamado_id: String(criado.id) },
      anexoTexto: `Protocolo: OS ${criado.id}`,
    };
  },

  async consultar_viabilidade({ e, vars, texto }) {
    const endereco = (texto || '').trim();
    if (endereco.length < 8) {
      return { resultado: 'aguardando', anexoTexto: '' };
    }
    try {
      const termo = encodeURIComponent(normalizarTxt(endereco).split(/[,\-]/)[0].slice(0, 40));
      const ctos = await sb(e, `ftth_cliente_instalacao?select=caixa_nome&limit=1&caixa_nome=ilike.*${termo}*`);
      const tem = Array.isArray(ctos) && ctos.length > 0;
      return {
        resultado: tem ? 'sim' : 'nao',
        variaveis: { endereco },
        anexoTexto: tem
          ? 'Boa notícia: temos cobertura na sua região! 🎉'
          : 'Não identifiquei cobertura confirmada nesse endereço. Um consultor vai verificar manualmente.',
      };
    } catch {
      return { resultado: 'nao', variaveis: { endereco } };
    }
  },

  async enviar_contrato({ e, conversa, vars }) {
    const id = vars.cliente_id || conversa.cliente_ixc_id;
    if (!id) return { resultado: 'sem_cliente' };
    return { resultado: 'ok', anexoTexto: `${e.IXC_URL}/contrato/${id}` };
  },

  /* Desbloqueio de confiança de verdade (antes só passava para o Financeiro, e o
     texto do bloco dizia "liberei" sem ter liberado). Pede ao IXC, pela API e,
     se preciso, pela Central do Assinante, e só confirma relendo o contrato —
     ver _ixc_confianca.js. O que o IXC não permite (bloqueio manual, recurso
     desabilitado, restrição) vai para o Financeiro com o motivo. */
  async desbloqueio_confianca({ e, conversa, vars }) {
    const id = idValido(vars.cliente_id || conversa.cliente_ixc_id);
    if (!id) return { resultado: 'manual', anexoTexto: 'Para liberar seu acesso preciso confirmar seu cadastro. Vou te passar para o Financeiro. 👤' };
    const cad = await sbUm(e, `clientes?ixc_id=eq.${id}&select=id,cnpj&limit=1`).catch(() => null);
    const central = (process.env.CENTRAL_ASSINANTE_URL || '').replace(/\/$/, '');
    const auth = 'Basic ' + Buffer.from(`${e.IXC_USER}:${e.IXC_TOKEN}`).toString('base64');
    const io = {
      contratosDoCliente: async cli => (await ixc(e, 'cliente_contrato', { qtype: 'cliente_contrato.id_cliente', query: String(cli), oper: '=', rp: '20' })).registros || [],
      contrato: async cid => ((await ixc(e, 'cliente_contrato', { qtype: 'cliente_contrato.id', query: String(cid), oper: '=', rp: '1' })).registros || [])[0] || null,
      // ação do IXC (sem o cabeçalho de listagem)
      pedirPelaApi: async cid => {
        const r = await fetchComPrazo(`${e.IXC_URL}/webservice/v1/desbloqueio_confianca`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify({ id: String(cid) }) });
        const txt = await r.text();
        try { return JSON.parse(txt); } catch { return txt.slice(0, 300); }
      },
      pedirPelaCentral: central ? (cid, cpf) => pedirPelaCentral(central, cid, cpf, (u, o) => fetchComPrazo(u, o)) : null,
    };
    const r = await desbloquearEmConfianca(io, { clienteIxc: id, cpf: cad && cad.cnpj, padraoGlobal: process.env.IXC_DESBLOQUEIO_CONFIANCA_PADRAO || 'S' });
    // auditoria: mesmo registro do aplicativo do cliente (só códigos e a resposta do IXC)
    if (r.contrato && r.resultado !== 'nao_bloqueado') {
      await sb(e, 'desbloqueios_confianca_log', { method: 'POST', prefer: 'return=minimal', body: {
        cliente_id: cad ? cad.id : null, ixc_contrato_id: String(r.contrato), sucesso: r.resultado === 'ok',
        motivo: r.resultado === 'ok' ? `robô do MoviTalk (${r.via})` : `robô do MoviTalk: ${r.resultado === 'ja_ativo' ? 'já ativo' : r.motivo || 'não liberado'}`,
        resposta_ixc: r.respostas || null } }).catch(err => console.error('[confianca] registro:', err.message));
    }
    if (r.resultado === 'ok') return { resultado: 'ok', variaveis: { bloqueado: 'nao' },
      anexoTexto: 'Pronto! Liberei sua conexão em confiança. ✅\nA internet volta em alguns minutos — se não voltar, desligue o equipamento da tomada por 10 segundos e ligue de novo.\nRegularize o pagamento para evitar um novo bloqueio.' };
    if (r.resultado === 'nao_bloqueado') return { resultado: 'nao_bloqueado', anexoTexto: 'Verifiquei aqui e seu acesso não está bloqueado. ✅' };
    if (r.resultado === 'ja_ativo') return { resultado: 'ja_ativo', anexoTexto: 'O desbloqueio de confiança do seu contrato já está em uso. Para manter o acesso, é preciso regularizar o pagamento. 💳' };
    return { resultado: 'manual', anexoTexto: 'Não consegui liberar seu acesso automaticamente. Vou te passar para o Financeiro, que resolve com você. 👤' };
  },
};

// Rede de segurança para quando a IA prometer o atendente sem escrever a marca
// [ENCAMINHAR:…] — ela não obedece à instrução toda vez. A promessa em prosa
// não movia nada: a IA dizia "vou te encaminhar", a conversa ficava com o bot
// e, meia hora depois, o encerramento por inatividade se despedia "como não
// tivemos retorno" — de um retorno que era NOSSO. Uma promessa detectada aqui
// vale o mesmo que a marca: encaminha de verdade.
function pedeAtendente(t) {
  const s = String(t || '');
  return /\bencaminh\w*[^.!?\n]{0,60}\b(atendente|humano|especialista|equipe|setor|colaborador|respons[aá]vel)\b/i.test(s)
      || /\b(transferir|transfiro|passar|repassar|repasso|encaminho)\b[^.!?\n]{0,60}\b(atendente|humano|equipe|setor)\b/i.test(s)
      || /\bfalar com (um |uma )?(atendente|humano|pessoa|especialista|consultor)\b/i.test(s);
}

// ============================================================================
// IA DO ATENDIMENTO (nó "IA" do fluxo)
// ============================================================================
/* A IA antiga respondia uma mensagem solta, sem saber o que o cliente disse
   antes nem o que a MoviOn oferece — e inventava: planos de 50, 100 e 300
   Mbps, pagamento por cartão, um "portal". Esta conversa: recebe o histórico
   recente, conhece só o que está escrito no próprio fluxo do bot (planos,
   preços, passos de suporte), a Base da IA aprovada e os setores, e diz quando
   e para onde passar a conversa. Liga/desliga em Configurações › IA
   (atend_config.dados.ia_ativa). */
const IA_MAX_TURNOS = 16;
const IA_MARCA_RE = /\[(ENCAMINHAR|IGNORAR|ENCERRAR)(?::([^\]\n]*))?\]/i;

/* O que o bot já diz ao cliente é o que a IA pode afirmar: os textos dos
   blocos de mensagem e de menu do fluxo ativo. Mudou no editor, muda aqui. */
function baseDaIA(fluxo) {
  const linhas = [];
  for (const n of (fluxo && fluxo.nodes) || []) {
    if (!['mensagem', 'menu', 'acao'].includes(n.tipo)) continue;
    let t = String(n.texto || '').trim();
    if (n.tipo === 'menu') {
      // "1️⃣ Suporte técnico / 2️⃣ Financeiro" vira "Suporte técnico; Financeiro": a
      // IA copiava a lista numerada para o cliente, e na conversa com ela digitar
      // um número não escolhe opção nenhuma
      const ops = t.split('\n').map(l => l.replace(/^\s*(\d+\uFE0F?\u20E3|\d+\s*[-.)·]|[•\-–])\s*/u, '').trim()).filter(Boolean);
      t = ops.length > 1 ? `${ops[0]} Opções: ${ops.slice(1).join('; ')}.` : ops.join(' ');
    }
    if (!t || t.length < 12) continue;
    linhas.push(`• ${String(n.titulo || n.tipo).trim()}: ${t.replace(/\n+/g, ' / ')}`);
  }
  return linhas.join('\n').slice(0, 6000);
}

/* A ORDEM IMPORTA: a Groq reaproveita (cache) o começo do pedido que se repete
   igualzinho de um cliente para outro — e o que vem do cache não conta no
   limite de tokens e custa metade. Por isso tudo o que é igual em toda
   conversa (regras, fluxo, informações da equipe, setores, formato) vem
   primeiro, e só no fim o que muda: os exemplos escolhidos para esta
   conversa e o nome do cliente. */
function promptDaIA({ base, setores, instrucoes, extra, exemplos, nome }) {
  return [
    'Você é a assistente virtual da MoviOn, provedora de internet por fibra em Mossoró/RN, e conversa com os clientes pelo WhatsApp.',
    'JEITO DE FALAR: como uma pessoa simpática da equipe conversando no WhatsApp — natural, calorosa e direta. Português do Brasil do dia a dia, simples e correto (pode usar "pra", "tá", "beleza"), tratando o cliente por "você".',
    '- Mensagens curtas: no máximo 3 frases curtas. Responda primeiro o que o cliente perguntou, e faça uma pergunta por vez.',
    '- Nada de frase robótica ou de empresa: não use "Prezado(a)", "Informamos que", "Sua solicitação foi registrada", "Agradecemos o contato", "Estou à disposição", "Como posso ajudá-lo hoje?".',
    '- Varie o começo das mensagens (não comece toda resposta com "Olá", "Ótimo" ou "Entendi") e não repita o que já disse.',
    '- Mostre empatia de verdade quando o cliente tiver um problema (ex.: "Poxa, que chato ficar sem internet!") e acompanhe o tom dele: mais leve com quem está descontraído, mais objetiva com quem está com pressa ou chateado.',
    '- Pode usar *negrito* do WhatsApp (um asterisco de cada lado) no que importa. Emoji é tempero: a maioria das mensagens vai sem, e no máximo 1 quando combinar.',
    '- Se perguntarem se você é robô ou pessoa, diga com naturalidade que é a assistente virtual da MoviOn e que chama alguém da equipe se o cliente preferir.',
    'Lembre do que o cliente já disse nesta conversa e não peça de novo.',
    '',
    'O QUE VOCÊ SABE (use SOMENTE isto como fato sobre a MoviOn):',
    base || '(nada cadastrado)',
    '',
    'REGRAS:',
    '- Nunca invente planos, velocidades, preços, prazos, formas de pagamento, links, aplicativos, endereços ou políticas que não estejam acima. Se não souber, diga que vai passar para a equipe certa.',
    '- Você não faz nada no sistema: não registra chamado, não envia 2ª via nem Pix, não desbloqueia, não negocia, não consulta cobertura nem o cadastro do cliente. As frases do menu que fazem isso ("Já registrei um chamado", "Estou te enviando a 2ª via", "me informe o CPF", "me envie seu endereço") são etapas automáticas do menu, não suas. Quando o cliente precisar de uma dessas coisas, diga que vai passar para o setor que resolve e encaminhe (chamado técnico e visita: Suporte; 2ª via, Pix, desbloqueio, negociação e cancelamento: Financeiro; contratação, cobertura e mudança de plano: Vendas, se existir).',
    '- Nunca peça CPF, endereço, número de contrato ou outro dado de cadastro (quem pede é a equipe, depois que você encaminhar), nem senha, dados de cartão ou código de verificação.',
    '- Problema de conexão: pode orientar os passos básicos que estão acima; se não resolver, encaminhe para o Suporte.',
    '- Se o cliente pedir uma pessoa/atendente, encaminhe na hora.',
    '- Contratação/assinatura: primeiro tire as dúvidas (planos, preços, instalação, como funciona). Só encaminhe para o setor de vendas quando o cliente CONFIRMAR que quer contratar ou pedir um consultor.',
    '- Só encaminhe quando precisar mesmo de uma pessoa. Quando encaminhar, diga que está passando para a equipe e NÃO faça pergunta na mesma mensagem: depois de encaminhar, quem responde é a equipe. Se ainda precisa perguntar algo ao cliente, pergunte e não encaminhe.',
    '- Saudação sozinha ("oi", "bom dia"): cumprimente e pergunte como pode ajudar, citando em uma frase o que você resolve. Não encaminhe.',
    '- Propaganda, oferta de outra empresa ou mensagem automática que não é de cliente: não responda e não encaminhe.',
    '- Converse em texto corrido: não mande listas numeradas de opções nem peça para o cliente digitar números.',
    '- Quando o cliente pedir para encerrar, disser que já resolveu ou se despedir ("obrigado, era só isso", "tchau"), despeça-se em uma frase e termine com [ENCERRAR].',
    instrucoes ? `- Instruções da empresa: ${String(instrucoes).slice(0, 1500)}` : '',
    '',
    extra || '',
    `SETORES para onde você pode passar a conversa: ${setores.join(', ')}.`,
    'FORMATO: escreva só a mensagem para o cliente. Quando a conversa precisar ir para uma pessoa, termine com uma linha',
    '[ENCAMINHAR:<setor>|<motivo em poucas palavras para o atendente>]',
    'Para propaganda/mensagem automática, responda apenas [IGNORAR]. Para encerrar o atendimento, termine com [ENCERRAR]. O cliente nunca vê essas marcas.',
    // ↓ daqui para baixo muda de conversa para conversa (fica fora do cache)
    exemplos ? '\n' + exemplos : '',
    nome ? `O cliente se chama ${nome}: pode chamá-lo pelo nome de vez em quando, sem exagero.` : '',
  ].filter(x => x !== '').join('\n');
}

/* BASE DE CONHECIMENTO (atend_ia_base): o que a equipe ensina à IA — fatos,
   regras e exemplos de resposta aprovados. Melhoria contínua: cada correção
   feita na sala de teste (ou a partir de uma conversa real) vira exemplo, e a
   IA passa a usar nas conversas seguintes. Não é treino do modelo: é o que vai
   no prompt, escolhido pelo que tem a ver com a conversa, dentro de um limite
   de tamanho (prompt grande custa tempo e dinheiro e dilui as regras). */
const IA_PARADAS = new Set(('que nao sim para por com uma uns umas dos das nos nas pelo pela meu minha seu sua voce voces '
  + 'esta estou estao isso essa esse aqui ali tem ter tenho quero queria pode posso como qual quais quando onde mais muito '
  + 'bom boa dia tarde noite obrigado obrigada ola oi favor pra pro').split(' '));
function palavrasIA(t) {
  return new Set(normalizarTxt(t).split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !IA_PARADAS.has(w))
    .map(w => (w.length > 4 ? w.replace(/s$/, '') : w)));
}
function relevanciaIA(chave, texto) {
  let n = 0;
  for (const w of palavrasIA(texto)) if (chave.has(w)) n++;
  return n;
}
const IA_LIMITE = { regra: 2500, fato: 4000, exemplo: 3000, exemplos: 6 };

/* Promoções no ar (Configurações › Promoção): ligadas e dentro da validade.
   O bloco "promocao" do fluxo manda cada uma ao cliente, e a IA só oferece
   estas — antes a promoção morava no texto de um bloco de mensagem e, quando
   acabava, alguém tinha de lembrar de tirá-la de lá (e da IA). */
const LEGENDA_MAX = 1000;   // legenda de imagem no WhatsApp (o limite real é ~1024)
/* A arte da promoção: link público https de uma imagem JPG ou PNG (WEBP o
   WhatsApp mostra como figurinha). Baixada na hora do envio; sem conseguir,
   a promoção vai só com o texto. */
export async function baixarArtePromocao(url, { buscar = fetch, maxBytes = 5e6, prazoMs = 10e3 } = {}) {
  let u;
  try { u = new URL(String(url || '')); } catch { throw new Error('link da imagem inválido'); }
  if (u.protocol !== 'https:') throw new Error('o link da imagem precisa ser https');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), prazoMs);
  try {
    const r = await buscar(u.toString(), { signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`imagem respondeu ${r.status}`);
    const mime = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!['image/jpeg', 'image/png'].includes(mime)) throw new Error(`a imagem precisa ser JPG ou PNG (veio ${mime || 'sem tipo'})`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length) throw new Error('imagem vazia');
    if (buf.length > maxBytes) throw new Error('imagem grande demais');
    return { base64: buf.toString('base64'), mime, nomeArquivo: 'promocao.' + (mime === 'image/png' ? 'png' : 'jpg') };
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'a imagem demorou demais para baixar' : err.message);
  } finally { clearTimeout(t); }
}
async function lerPromocoesNoAr(e) {
  // a validade é conferida aqui, não na consulta: são poucas linhas, e um filtro
  // de data malformado no PostgREST viraria "nenhuma promoção" sem aviso
  const l = await sb(e, 'atend_promocoes?ativa=is.true&select=id,titulo,texto,valida_ate,imagem_url&order=id.asc&limit=20');
  const agora = Date.now();
  return (Array.isArray(l) ? l : []).filter(p => !p.valida_ate || new Date(p.valida_ate).getTime() > agora).slice(0, 10);
}

async function baseExtraDaIA(e, conversaTexto) {
  // só o aprovado: sugestão aprendida sozinha espera um admin
  const [linhasLidas, promocoes] = await Promise.all([
    sb(e, 'atend_ia_base?ativo=is.true&status=eq.aprovado&select=id,tipo,titulo,conteudo,setor&order=id.desc&limit=500').catch(() => null),
    // null = não deu para ler (não afirma nada); [] = não há promoção no ar
    lerPromocoesNoAr(e).catch(() => null),
  ]);
  const linhas = linhasLidas || [];
  const chave = palavrasIA(conversaTexto);
  const ordenar = lista => lista.map(x => ({ x, r: relevanciaIA(chave, `${x.titulo || ''} ${x.conteudo}`) }))
    .sort((a, b) => b.r - a.r || b.x.id - a.x.id);
  const caber = (lista, limite, max = 1e9) => {
    const out = []; let tam = 0;
    for (const { x } of lista) {
      const t = `${x.titulo || ''} ${x.conteudo}`.length + 20;
      if (out.length >= max || tam + t > limite) continue;
      out.push(x); tam += t;
    }
    return out;
  };
  // regras valem sempre (as mais novas primeiro); fatos e exemplos, os que
  // têm a ver com a conversa primeiro
  // regras e fatos saem em ordem fixa (por id): quando cabem todos, o texto é
  // o mesmo em toda conversa e entra no cache da Groq
  const porId = (a, b) => a.id - b.id;
  const regras = caber(linhas.filter(x => x.tipo === 'regra').map(x => ({ x })), IA_LIMITE.regra).sort(porId);
  const fatos = caber(ordenar(linhas.filter(x => x.tipo === 'fato')), IA_LIMITE.fato).sort(porId);
  const exemplos = caber(ordenar(linhas.filter(x => x.tipo === 'exemplo')), IA_LIMITE.exemplo, IA_LIMITE.exemplos);
  return { regras, fatos, exemplos, promocoes };
}

/* Devolve { fixo, exemplos }: o fixo (informações e regras da equipe) vai no
   meio do pedido; os exemplos, escolhidos pela conversa, vão no fim. */
function textoBaseExtra({ regras, fatos, exemplos, promocoes }) {
  const partes = [];
  if (fatos.length) partes.push('INFORMAÇÕES CADASTRADAS PELA EQUIPE (também são fatos da MoviOn):\n'
    + fatos.map(x => `• ${x.titulo ? x.titulo.trim() + ': ' : ''}${x.conteudo.trim().replace(/\n+/g, ' / ')}`).join('\n'));
  if (regras.length) partes.push('REGRAS DA EQUIPE (siga sempre; valem mais que as regras gerais):\n'
    + regras.map(x => `- ${x.conteudo.trim().replace(/\n+/g, ' ')}`).join('\n'));
  // promoção válida é só a da aba Promoção: a que a IA aprendeu num atendimento
  // da época (ou que ficou num exemplo) continuava sendo oferecida depois do fim
  if (Array.isArray(promocoes)) partes.push(promocoes.length
    ? 'PROMOÇÕES NO AR AGORA (cadastradas pela equipe; são as ÚNICAS válidas — ofereça e confirme só estas, com exatamente estas condições):\n'
      + promocoes.map(p => `• ${String(p.titulo || '').trim()}: ${String(p.texto || '').trim().replace(/\n+/g, ' / ')}`).join('\n')
    : 'PROMOÇÕES: no momento não há nenhuma promoção no ar. Não ofereça nem confirme promoção, nem as que aparecerem em exemplos ou informações antigas.');
  const ex = exemplos.length ? 'EXEMPLOS DE RESPOSTAS APROVADAS PELA EQUIPE (quando a situação for parecida, use a mesma informação e a mesma decisão de encaminhar ou não, falando do seu jeito):\n'
    + exemplos.map(x => `Cliente: ${String(x.titulo || '').trim()}\nResposta: ${x.conteudo.trim()}${x.setor ? `\n[ENCAMINHAR:${x.setor}]` : ''}`).join('\n---\n') : '';
  return { fixo: partes.join('\n\n'), exemplos: ex };
}

/* ---------------------------------------------------------------------------
   APRENDER COM OS ATENDIMENTOS — sozinha, sem aprovação manual. Cada
   atendimento finalizado em que um atendente falou com o cliente é lido pela
   IA, que tira dele o que vale para qualquer cliente, com a frase do
   atendente que prova (o que não foi dito por ele não entra). O item entra
   "em análise" (status 'sugerido') e a curadoria (curarBaseIA, abaixo)
   decide sozinha se fica ou sai. Os dados pessoais saem antes de o texto ir
   para a Groq. Roda no ciclo do cron, uma conversa por vez, só se sobrar
   tempo no ciclo. Cada atendimento lido também conta para os itens da base
   cujo assunto apareceu nele: é isso que mantém um item vivo.
   --------------------------------------------------------------------------- */
const IA_APRENDER = { conversasPorCiclo: 1, examinadas: 8, diasAtras: 3, tempoMaxCicloMs: 25000, prazoGroqMs: 15000 };

function mascararDados(t, nome) {
  let s = String(t || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[e-mail]')
    .replace(/\b000201\S{20,}/g, '[código Pix]')        // Pix copia e cola (padrão EMV)
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[CNPJ]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]')
    .replace(/(\+?55\s?)?\(?\b\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, '[telefone]')
    .replace(/\b\d{6,}\b/g, '[número]');
  for (const p of String(nome || '').split(/\s+/)) {
    if (p.length < 3 || /\d/.test(p)) continue;
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`(?<![\\p{L}])${esc}(?![\\p{L}])`, 'giu'), '[nome]');
  }
  return s;
}

function semelhancaIA(a, b) {
  const A = palavrasIA(a), B = palavrasIA(b);
  if (!A.size || !B.size) return 0;
  let comum = 0;
  for (const w of A) if (B.has(w)) comum++;
  return comum / (A.size + B.size - comum);
}

/* Palavra longa vale pelas 5 primeiras letras: "cancelar" e "cancelamento",
   "fatura" e "faturas" contam como a mesma. Errar para o lado de achar que
   o assunto apareceu só segura um item por mais tempo na base. */
function raizesIA(t) {
  return new Set([...palavrasIA(t)].map(w => (w.length >= 6 ? w.slice(0, 5) : w)));
}
function semelhancaRaiz(a, b) {
  const A = raizesIA(a), B = raizesIA(b);
  if (!A.size || !B.size) return 0;
  let comum = 0;
  for (const w of A) if (B.has(w)) comum++;
  return comum / (A.size + B.size - comum);
}

/* O assunto do item apareceu na conversa? Pelo título (no exemplo, a
   pergunta do cliente; no fato, o assunto): metade das palavras dele, no
   mínimo duas. Sem título que sirva, pelo texto todo, com régua mais alta. */
function assuntoApareceu(item, raizes) {
  const tit = raizesIA(item.titulo || '');
  const alvo = tit.size >= 2 ? tit : raizesIA(`${item.titulo || ''} ${item.conteudo || ''}`);
  if (alvo.size < 2) return false;
  let n = 0;
  for (const w of alvo) if (raizes.has(w)) n++;
  return n >= 2 && n / alvo.size >= (alvo === tit ? 0.5 : 0.35);
}

/* A frase que a IA diz ter tirado da fala do atendente está mesmo lá? (ela
   pode vir com outras palavras: basta a maior parte bater) */
function provaConfere(prova, falaAtendente) {
  const p = raizesIA(prova);
  if (p.size < 2) return false;
  const f = raizesIA(falaAtendente);
  let n = 0;
  for (const w of p) if (f.has(w)) n++;
  return n / p.size >= 0.6;
}

/* Lê o JSON que a IA devolveu (às vezes vem com texto em volta) e fica só
   com o que serve: tipo certo, tamanho razoável e nada que ainda carregue um
   dado mascarado — sinal de que era coisa daquele cliente. */
function itensAprendidos(bruto, setores) {
  const m = String(bruto || '').match(/\{[\s\S]*\}/);
  if (!m) return [];
  let j; try { j = JSON.parse(m[0]); } catch { return []; }
  const lista = Array.isArray(j && j.itens) ? j.itens : [];
  const out = [];
  for (const it of lista.slice(0, 3)) {
    const tipo = it && it.tipo;
    if (tipo !== 'fato' && tipo !== 'exemplo') continue;
    const titulo = String(it.titulo || '').trim().slice(0, 300);
    const conteudo = String(it.conteudo || '').trim().slice(0, 1000);
    if (conteudo.length < 15 || (tipo === 'exemplo' && titulo.length < 4)) continue;
    if (/\[(nome|cpf|cnpj|telefone|e-mail|número|código pix)\]/i.test(titulo + ' ' + conteudo)) continue;
    const setor = tipo === 'exemplo' && it.setor
      ? setores.find(x => x.toLowerCase() === String(it.setor).trim().toLowerCase()) || null : null;
    out.push({ tipo, titulo: titulo || null, conteudo, setor, prova: String(it.prova || '').trim().slice(0, 600) });
  }
  return out;
}

async function aprenderComConversas(e, cfg, inicioCiclo = Date.now()) {
  if (cfg && cfg.ia_aprender_ativo === false) return { desligado: true };
  if (!e.GROQ) return { sem_chave: true };
  if (Date.now() - inicioCiclo > IA_APRENDER.tempoMaxCicloMs) return { sem_tempo: true };
  const desde = new Date(Date.now() - IA_APRENDER.diasAtras * 864e5).toISOString();
  const cands = (await sb(e, `atend_conversas?coluna=eq.resolvidos&deleted_at=is.null&updated_at=gte.${encodeURIComponent(desde)}`
    + `&select=id,contato_nome&order=updated_at.desc&limit=25`)) || [];
  if (!cands.length) return { lidas: 0, novos: 0 };
  const lidos = new Map(((await sb(e, `atend_ia_aprendizado?conversa_id=in.(${cands.map(c => c.id).join(',')})&select=conversa_id,ultima_msg_id`)) || [])
    .map(x => [Number(x.conversa_id), Number(x.ultima_msg_id)]));
  let base = null, setores = null, lidas = 0, novos = 0, examinadas = 0, reforcos = 0, voltaram = 0, semProva = 0, usos = 0;
  const ultimas = await ultimasPorConversa(e, cands.map(c => c.id));
  for (const c of cands) {
    if (lidas >= IA_APRENDER.conversasPorCiclo || examinadas >= IA_APRENDER.examinadas) break;
    if (Date.now() - inicioCiclo > IA_APRENDER.tempoMaxCicloMs) break;
    // nota interna (fim de atendimento, bloqueio) não é conversa nova: sem o
    // filtro, a nota gravada logo depois de uma leitura faria reler a conversa
    // e marcá-la como "pulada", por cima do registro do que se aprendeu nela
    const ultId = ultimas ? (ultimas.get(Number(c.id)) || {}).ultimo_id : undefined;
    const ult = ultimas
      ? (ultId != null ? { id: Number(ultId) } : null)
      : await sbUm(e, `atend_mensagens?conversa_id=eq.${c.id}&direcao=neq.sys&select=id&order=id.desc&limit=1`);
    if (!ult) continue;
    const antes = lidos.has(c.id) ? lidos.get(c.id) : null;
    if (antes !== null && ult.id <= antes) continue;
    examinadas++;
    // reivindica a conversa: dois ciclos ao mesmo tempo não leem a mesma
    const marca = { ultima_msg_id: ult.id, processado_em: new Date().toISOString(), itens: 0, erro: null, pulada: false };
    const pego = antes === null
      ? await sb(e, 'atend_ia_aprendizado', { method: 'POST', prefer: 'return=representation,resolution=ignore-duplicates', body: { conversa_id: c.id, ...marca } })
      : await sb(e, `atend_ia_aprendizado?conversa_id=eq.${c.id}&ultima_msg_id=eq.${antes}`, { method: 'PATCH', body: marca });
    if (!Array.isArray(pego) || !pego.length) continue;
    // só a parte nova (se reabriu e foi finalizada de novo)
    const msgs = (await sb(e, `atend_mensagens?conversa_id=eq.${c.id}&id=gt.${antes || 0}&id=lte.${ult.id}&excluido_em=is.null&tipo=neq.reacao`
      + `&select=id,direcao,conteudo,transcricao,tipo,autor_id&order=id.asc&limit=120`)) || [];
    if (!base) {
      base = (await sb(e, 'atend_ia_base?select=id,tipo,titulo,conteudo,setor,status,ativo,vezes,revisado_por&order=id.desc&limit=1000')) || [];
      setores = ((await sb(e, 'atend_setores?ativo=is.true&select=*')) || []).filter(x => x.interno !== true).map(x => x.nome);
    }
    // o que a base já sabe e apareceu neste atendimento conta como usado
    // (até no atendimento só do bot: o cliente perguntou, o assunto é do dia a dia)
    usos += await marcarUsoDaBase(e, base, msgs);
    const humano = msgs.some(m => m.direcao === 'out' && m.autor_id);
    if (!humano || !msgs.some(m => m.direcao === 'in')) {            // só bot, ou sem cliente: nada a aprender
      await sb(e, `atend_ia_aprendizado?conversa_id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { pulada: true } }).catch(() => {});
      continue;
    }
    const quem = { in: 'Cliente', out: 'Atendente', bot: 'Bot' };
    const linhas = msgs.filter(m => quem[m.direcao])
      .map(m => ({ m, txt: mascararDados(m.transcricao || m.conteudo || '', c.contato_nome).replace(/\s+/g, ' ').slice(0, 400) }));
    const transcricao = linhas.map(({ m, txt }) => `${quem[m.direcao]}: ${txt}`).join('\n').slice(-6000);
    // o que o atendente disse, mascarado do mesmo jeito: é onde a prova tem de estar
    const falaAtendente = linhas.filter(({ m }) => m.direcao === 'out' && m.autor_id).map(({ txt }) => txt).join(' ');
    // só os títulos: assim cabe a base inteira (com o conteúdo, só as 40 mais novas cabiam)
    const jaNaBase = base.filter(x => x.status !== 'descartado').slice(0, 150)
      .map(x => `- ${(x.titulo || x.conteudo).replace(/\s+/g, ' ').slice(0, 90)}`).join('\n');
    let itens = [];
    try {
      const r = await groqChat({ chave: e.GROQ, maxTokens: 900, temperature: 0.2, prazoMs: IA_APRENDER.prazoGroqMs, origem: 'aprendizado', messages: [
        { role: 'system', content: [
          'Você analisa um atendimento JÁ FINALIZADO da MoviOn (provedor de internet por fibra em Mossoró/RN) para ensinar o atendente virtual.',
          'Extraia SOMENTE conhecimento que vale para QUALQUER cliente e que foi dito ou confirmado pelo ATENDENTE (nunca o que só o cliente ou o bot disse).',
          'Ignore: dados pessoais; valores, datas e vencimentos de um cliente específico; protocolos; endereços; combinados só daquele caso; o que a equipe fez naquele atendimento ("verificamos sua conexão", "já corrigimos", "segue sua fatura"); saudações, despedidas e avisos de transferência; e o que já está em "JÁ NA BASE".',
          'Tipos: "fato" = informação geral da empresa (ex.: prazo de liberação depois do pagamento, formas de pagamento aceitas, horário de atendimento).',
          '"exemplo" = pergunta comum de cliente (titulo) e, em conteudo, a RESPOSTA PRONTA PARA MANDAR ao cliente, falando com ele ("você"), do jeito que o atendente respondeu mas servindo a qualquer cliente, em tom natural e simpático de WhatsApp (nada de "Informamos que", "Prezado") — nunca uma descrição como "o atendente envia…"; "setor" = o setor que cuida disso quando depende de uma pessoa, senão null.',
          'Não aprenda promoções (preço promocional, desconto por tempo limitado, "assine X e leve Y"): a equipe cadastra cada promoção na aba Promoção, e ela sai do ar quando acaba.',
          'Em "prova", copie a frase do ATENDENTE, como está na conversa, que mostra isso. Sem uma frase do atendente que prove, não inclua o item.',
          `SETORES: ${setores.join(', ')}.`,
          'No máximo 3 itens. Se não houver nada geral para aprender, devolva {"itens": []}.',
          'Responda APENAS com JSON: {"itens":[{"tipo":"fato","titulo":"...","conteudo":"...","prova":"..."},{"tipo":"exemplo","titulo":"...","conteudo":"...","setor":null,"prova":"..."}]}',
          jaNaBase ? `JÁ NA BASE:\n${jaNaBase}` : '',
        ].filter(Boolean).join('\n') },
        { role: 'user', content: transcricao },
      ] });
      itens = itensAprendidos(r.texto, setores);
    } catch (err) {
      await sb(e, `atend_ia_aprendizado?conversa_id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { erro: String(err.message).slice(0, 300) } }).catch(() => {});
      lidas++;
      continue;
    }
    // sem a frase do atendente que prove, não entra: é invenção da IA ou fala do cliente
    const comProva = itens.filter(it => provaConfere(it.prova, falaAtendente));
    semProva += itens.length - comProva.length;
    let novosAqui = 0;
    const desteAtendimento = new Set();   // dois itens parecidos na MESMA leitura não são "visto em 2 atendimentos"
    for (const { prova, ...it } of comProva) {
      // já existe parecido? o que vale ou está em análise ganha +1; o que saiu
      // por falta de uso volta; o que a IA ou um admin descartou não volta
      let melhor = null, nota = 0;
      for (const x of base) {
        if (x.tipo !== it.tipo) continue;
        // pelo texto todo ou só pelo título: "Como pagar a fatura usando Pix
        // copia e cola?" e "Como pagar a fatura via Pix copia e cola" são o mesmo
        // item escrito de outro jeito
        const n = Math.max(semelhancaIA(`${x.titulo || ''} ${x.conteudo}`, `${it.titulo || ''} ${it.conteudo}`),
          x.titulo && it.titulo ? semelhancaIA(x.titulo, it.titulo) : 0);
        if (n > nota) { nota = n; melhor = x; }
      }
      if (melhor && nota >= 0.55) {
        if (desteAtendimento.has(melhor.id)) continue;
        desteAtendimento.add(melhor.id);
        const agora = new Date().toISOString();
        if (melhor.status === 'sugerido' || melhor.status === 'aprovado') {
          melhor.vezes = (melhor.vezes || 1) + 1; reforcos++;
          await sb(e, `atend_ia_base?id=eq.${melhor.id}`, { method: 'PATCH', prefer: 'return=minimal',
            body: { vezes: melhor.vezes, ...(melhor.status === 'aprovado' ? { usado_em: agora } : {}) } });
        } else if (melhor.revisado_por === 'uso') {
          melhor.vezes = (melhor.vezes || 1) + 1; melhor.status = 'aprovado'; voltaram++;
          await sb(e, `atend_ia_base?id=eq.${melhor.id}`, { method: 'PATCH', prefer: 'return=minimal', body: {
            status: 'aprovado', vezes: melhor.vezes, usado_em: agora, revisado_em: agora, revisado_por: 'ia', decisao: 'voltou',
            motivo: 'voltou a aparecer nos atendimentos', updated_at: agora } });
        }
        continue;
      }
      const novo = await sbUm(e, 'atend_ia_base', { method: 'POST', body: {
        ...it, status: 'sugerido', origem: 'automatico', conversa_id: c.id, ativo: true } });
      if (novo) { base.unshift(novo); novosAqui++; desteAtendimento.add(novo.id); }
    }
    await sb(e, `atend_ia_aprendizado?conversa_id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { itens: novosAqui } });
    lidas++; novos += novosAqui;
  }
  return { lidas, novos, reforcos, voltaram, sem_prova: semProva, usos };
}

/* Os itens da base cujo assunto apareceu no atendimento (no que o cliente e
   o atendente escreveram; o texto pronto do bot não conta) ganham +1 uso. */
async function marcarUsoDaBase(e, base, msgs) {
  const falado = msgs.filter(m => m.direcao === 'in' || (m.direcao === 'out' && m.autor_id))
    .map(m => m.transcricao || m.conteudo || '').join(' ');
  const raizes = raizesIA(falado);
  if (raizes.size < 2) return 0;
  const ids = base.filter(x => x.status === 'aprovado' && x.ativo !== false && assuntoApareceu(x, raizes)).map(x => x.id);
  if (!ids.length) return 0;
  try { await sb(e, 'rpc/ia_base_marcar_uso', { method: 'POST', prefer: 'return=minimal', body: { p_ids: ids } }); }
  catch (err) { console.error('[ia uso]', err.message); return 0; }
  return ids.length;
}

/* ---------------------------------------------------------------------------
   CURADORIA AUTOMÁTICA: a própria IA decide o que fica na base. O que foi
   aprendido entra em análise e, num ciclo seguinte, vai em lote para a Groq
   junto com o que a base já tem de parecido, o fluxo do bot e as regras da
   equipe. Para cada item: manter (passa a valer), repetido (a base já diz
   isso: o item que já existe soma os atendimentos) ou descartar (dado de um
   cliente, combinado de um caso só, saudação, trabalho interno, coisa vaga,
   errada ou que o fluxo já diz). O que já estava aprovado antes disso passa
   uma vez pela mesma revisão, para limpar os repetidos. E o que não aparece
   em nenhum atendimento por muito tempo sai sozinho (ia_base_podar) — e volta
   se reaparecer. O admin pode desfazer qualquer decisão; o que ele mexe fica
   fixo e a IA não descarta mais. Uma chamada à Groq por ciclo, no máximo.
   --------------------------------------------------------------------------- */
const IA_CURADORIA = { porLote: 6, esperaMin: 30, vizinhos: 4, maxVizinhos: 20, reservaMin: 15, tentativas: 3, prazoGroqMs: 20000, podarDias: 45, podarMinLidos: 150 };

const PROMPT_CURADORIA = [
  'Você cuida da base de conhecimento do atendente virtual da MoviOn (provedor de internet por fibra em Mossoró/RN). O atendente virtual responde clientes no WhatsApp usando só o fluxo do bot e essa base. O que entra na base vira resposta para QUALQUER cliente: só pode ficar o que é correto, geral e útil.',
  'O atendente virtual NÃO faz nada no sistema: não consulta cadastro nem conexão, não envia fatura, boleto nem Pix, não abre chamado, não desbloqueia, não corrige a rede. Quando o cliente precisa disso, ele passa para o setor certo.',
  'Para cada item de PARA DECIDIR, responda três perguntas (true ou false) e depois decida:',
  '- "de_um_cliente": traz algo de UM cliente ou de UM atendimento? (valor ou vencimento de uma fatura, "seu pagamento", "verificamos sua conexão e já corrigimos", protocolo, data, nome, endereço, combinado daquele caso)',
  '- "para_o_atendente": descreve só o trabalho interno da equipe ("o setor X informa…", "o atendente registra…", "você pode pedir ao cliente…"), sem nada que ajude o atendente virtual a responder o cliente ou a saber para qual setor passar? Em "exemplo", é true também quando o conteúdo não é uma mensagem pronta falando com o cliente.',
  '- "promete_o_que_nao_faz": faz o atendente virtual prometer ou fazer o que ele não faz (enviar fatura, verificar a conexão, abrir chamado, corrigir a rede), ou ensina um passo técnico que a equipe não passa aos clientes (ex.: entrar na configuração do roteador)?',
  'Decisão:',
  '- "manter": as três respostas são false e a base e o fluxo ainda não têm isso.',
  '- "repetido": outro item do MESMO tipo (de NA BASE ou da própria lista PARA DECIDIR) já diz tudo o que importa deste, mesmo com outras palavras. Em "de", o id desse outro item. Se dois itens da lista dizem a mesma coisa, mantenha o mais completo e marque o outro como repetido dele.',
  '- "descartar": alguma resposta é true; ou o item é vago, não ajuda no dia a dia, contradiz o fluxo, as regras ou a base; ou o fluxo do bot já diz isso.',
  'Responda APENAS com JSON, um objeto para cada id de PARA DECIDIR: {"decisoes":[{"id":1,"de_um_cliente":false,"para_o_atendente":false,"promete_o_que_nao_faz":false,"decisao":"manter"},{"id":2,"de_um_cliente":false,"para_o_atendente":false,"promete_o_que_nao_faz":false,"decisao":"repetido","de":7},{"id":3,"de_um_cliente":true,"para_o_atendente":false,"promete_o_que_nao_faz":false,"decisao":"descartar","motivo":"valor da fatura de um cliente"}]}',
  'O motivo é curto (até 8 palavras), em português.',
].join('\n');

/* As três perguntas valem mais que a decisão: se a IA viu o problema e mesmo
   assim mandou manter, o item sai (com o motivo da pergunta). */
const CURADORIA_CHECAGENS = {
  de_um_cliente: 'é de um cliente ou de um atendimento só',
  para_o_atendente: 'é trabalho interno, não resposta ao cliente',
  promete_o_que_nao_faz: 'promete o que o atendente virtual não faz',
};

const textoCurto = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
function linhaCuradoria(x, max) {
  return x.tipo === 'exemplo'
    ? `#${x.id} [exemplo] Cliente: "${textoCurto(x.titulo, 140)}" → Resposta: "${textoCurto(x.conteudo, max)}"${x.setor ? ` (→ ${x.setor})` : ''}`
    : `#${x.id} [${x.tipo}] ${x.titulo ? textoCurto(x.titulo, 140) + ': ' : ''}${textoCurto(x.conteudo, max)}`;
}

/* Lê o JSON da curadoria. null = não deu para ler (a chamada conta como falha). */
function decisoesDaCuradoria(bruto) {
  const m = String(bruto || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch { return null; }
  if (!Array.isArray(j && j.decisoes)) return null;
  return j.decisoes.map(d => {
    const r = { id: Number(d && d.id), decisao: String((d && d.decisao) || '').toLowerCase().trim(), de: Number(d && d.de) || null,
      motivo: textoCurto(d && d.motivo, 120) || null };
    const problema = Object.keys(CURADORIA_CHECAGENS).find(k => d && (d[k] === true || d[k] === 'true'));
    if (problema && r.decisao !== 'descartar') { r.decisao = 'descartar'; r.motivo = CURADORIA_CHECAGENS[problema]; }
    else if (problema && !r.motivo) r.motivo = CURADORIA_CHECAGENS[problema];
    return r;
  }).filter(d => d.id && ['manter', 'repetido', 'descartar'].includes(d.decisao));
}

/* O lote da vez: primeiro o que acabou de ser aprendido; sem nada novo, o que
   já estava aprovado e a IA ainda não revisou. O aprendido espera juntar um
   lote cheio (ou até meia hora): uma chamada para 6 itens gasta bem menos da
   cota diária da Groq que 6 chamadas de um. A reserva (revisado_em) evita
   que dois ciclos ao mesmo tempo decidam os mesmos itens; se o ciclo cair no
   meio, ela vence em alguns minutos e o lote volta. */
async function reservarLoteCuradoria(e) {
  const limite = new Date(Date.now() - IA_CURADORIA.reservaMin * 60000).toISOString();
  const livre = x => !x.revisado_em || Date.parse(x.revisado_em) < Date.parse(limite);
  const espera = Date.now() - IA_CURADORIA.esperaMin * 60000;
  for (const [q, junta] of [
    ['atend_ia_base?status=eq.sugerido&revisado_por=is.null&ativo=is.true&select=*&order=id.asc&limit=40', true],
    ['atend_ia_base?status=eq.aprovado&origem=eq.automatico&revisado_por=is.null&fixo=is.false&ativo=is.true&select=*&order=id.asc&limit=40', false],
  ]) {
    const cands = ((await sb(e, q)) || []).filter(livre).slice(0, IA_CURADORIA.porLote);
    if (!cands.length) continue;
    if (junta && cands.length < IA_CURADORIA.porLote && !cands.some(x => Date.parse(x.created_at) < espera)) continue;
    const agora = new Date().toISOString();
    const nulos = cands.filter(x => !x.revisado_em).map(x => x.id), velhos = cands.filter(x => x.revisado_em).map(x => x.id);
    const pegos = [
      ...(nulos.length ? (await sb(e, `atend_ia_base?id=in.(${nulos.join(',')})&revisado_por=is.null&revisado_em=is.null`,
        { method: 'PATCH', body: { revisado_em: agora } })) || [] : []),
      ...(velhos.length ? (await sb(e, `atend_ia_base?id=in.(${velhos.join(',')})&revisado_por=is.null&revisado_em=lt.${encodeURIComponent(limite)}`,
        { method: 'PATCH', body: { revisado_em: agora } })) || [] : []),
    ];
    if (pegos.length) return pegos;
  }
  return [];
}

async function curarBaseIA(e, cfg, inicioCiclo = Date.now(), { jaChamouGroq = false } = {}) {
  if (cfg && cfg.ia_aprender_ativo === false) return { desligado: true };
  const out = { podados: 0 };
  // sai o que não aparece mais nos atendimentos (sem IA: é só a conta)
  try {
    const p = await sb(e, 'rpc/ia_base_podar', { method: 'POST', body: { p_dias: IA_CURADORIA.podarDias, p_min_lidos: IA_CURADORIA.podarMinLidos } });
    out.podados = Array.isArray(p) ? p.length : 0;
  } catch (err) { console.error('[ia curadoria] poda:', err.message); }
  if (!e.GROQ) return { ...out, sem_chave: true };
  if (jaChamouGroq) return { ...out, depois: true };     // o aprendizado já usou a Groq neste ciclo
  if (Date.now() - inicioCiclo > IA_APRENDER.tempoMaxCicloMs) return { ...out, sem_tempo: true };
  const reservado = await reservarLoteCuradoria(e);
  if (!reservado.length) return out;
  const agora = new Date().toISOString();
  const res = { lote: reservado.length, aprendidos: 0, mantidos: 0, repetidos: 0, descartados: 0 };
  const salvar = (id, body) => sb(e, `atend_ia_base?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal',
    body: { revisado_por: 'ia', revisado_em: agora, updated_at: agora, ...body } });
  const manter = async (it, motivo = null) => {
    if (it.status === 'sugerido') { await salvar(it.id, { status: 'aprovado', decisao: 'aprendido', motivo, usado_em: agora }); res.aprendidos++; }
    else { await salvar(it.id, { decisao: 'mantido', motivo }); res.mantidos++; }
  };
  // quem já falhou demais fica (a régua do uso tira depois, se não servir):
  // a Groq não gasta para sempre com o mesmo item
  const lote = [];
  for (const it of reservado) {
    if ((it.tentativas || 0) >= IA_CURADORIA.tentativas) await manter(it, 'a IA não conseguiu analisar: fica até a régua do uso decidir');
    else lote.push(it);
  }
  if (!lote.length) return { ...out, ...res };

  const [ativos, fluxo] = await Promise.all([
    sb(e, 'atend_ia_base?status=eq.aprovado&ativo=is.true&select=id,tipo,titulo,conteudo,setor,vezes,usos&order=id.asc&limit=1000'),
    sbUm(e, 'atend_fluxos?ativo=is.true&select=nodes&limit=1').catch(() => null),
  ]);
  const doLote = new Map(lote.map(x => [x.id, x]));
  const outros = (ativos || []).filter(x => !doLote.has(x.id));
  // o que a base tem de mais parecido com cada item do lote
  const viz = new Map();
  for (const it of lote) {
    const txt = `${it.titulo || ''} ${it.conteudo}`;
    outros.filter(x => x.tipo !== 'regra')
      .map(x => ({ x, n: Math.max(semelhancaRaiz(`${x.titulo || ''} ${x.conteudo}`, txt), x.titulo && it.titulo ? semelhancaRaiz(x.titulo, it.titulo) : 0) }))
      .filter(v => v.n >= 0.08).sort((a, b) => b.n - a.n).slice(0, IA_CURADORIA.vizinhos)
      .forEach(v => { if (!viz.has(v.x.id) || viz.get(v.x.id).n < v.n) viz.set(v.x.id, v); });
  }
  const vizinhos = [...viz.values()].sort((a, b) => b.n - a.n).slice(0, IA_CURADORIA.maxVizinhos).map(v => v.x).sort((a, b) => a.id - b.id);
  const regras = outros.filter(x => x.tipo === 'regra').map(x => `- ${textoCurto(x.conteudo, 300)}`).join('\n').slice(0, 1500);
  const doFluxo = fluxo ? baseDaIA(fluxo).slice(0, 2500) : '';

  let decisoes = null;
  try {
    const r = await groqChat({ chave: e.GROQ, maxTokens: 700, temperature: 0.1, raciocinio: 'medium', prazoMs: IA_CURADORIA.prazoGroqMs, origem: 'aprendizado', messages: [
      { role: 'system', content: PROMPT_CURADORIA },
      { role: 'user', content: [
        doFluxo ? `FLUXO DO BOT (o que ele já diz):\n${doFluxo}` : '',
        regras ? `REGRAS DA EQUIPE:\n${regras}` : '',
        `NA BASE (parecidos com os itens a decidir):\n${vizinhos.map(x => linhaCuradoria(x, 240)).join('\n') || '(nada parecido)'}`,
        `PARA DECIDIR:\n${lote.map(x => linhaCuradoria(x, 450)).join('\n')}`,
      ].filter(Boolean).join('\n\n') },
    ] });
    decisoes = decisoesDaCuradoria(r.texto);
    if (!decisoes || !decisoes.length) throw new Error('a IA não devolveu as decisões');
  } catch (err) {
    // o lote fica reservado e volta daqui a pouco; cada falha conta
    console.error('[ia curadoria]', err.message);
    for (const it of lote) {
      await sb(e, `atend_ia_base?id=eq.${it.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { tentativas: (it.tentativas || 0) + 1 } }).catch(() => {});
    }
    return { ...out, ...res, erro: String(err.message).slice(0, 200) };
  }

  const dec = new Map();
  for (const d of decisoes) if (doLote.has(d.id) && !dec.has(d.id)) dec.set(d.id, d);
  const porId = new Map([...vizinhos, ...lote].map(x => [x.id, x]));
  const final = new Map();       // id do lote → 'aprovado' | 'descartado'
  const trocadoPor = new Map();  // id do repetido → id do item que ficou no lugar
  for (const d of dec.values()) {
    if (d.decisao !== 'manter') continue;
    await manter(doLote.get(d.id)); final.set(d.id, 'aprovado');
  }
  for (const d of dec.values()) {
    if (d.decisao !== 'descartar') continue;
    await salvar(d.id, { status: 'descartado', decisao: 'descartado', motivo: d.motivo || 'não ajuda no atendimento' });
    final.set(d.id, 'descartado'); res.descartados++;
  }
  // repetido: o outro pode ser da base ou do próprio lote (decidido acima)
  for (let volta = 0; volta < 3; volta++) {
    for (const d of dec.values()) {
      if (d.decisao !== 'repetido' || final.has(d.id) || !d.de) continue;
      let alvo = d.de;
      for (let i = 0; i < 6 && trocadoPor.has(alvo); i++) alvo = trocadoPor.get(alvo);
      const x = porId.get(alvo);
      if (!x || alvo === d.id || (doLote.has(alvo) && !final.has(alvo))) continue;
      if (final.get(alvo) === 'descartado') {
        await salvar(d.id, { status: 'descartado', decisao: 'descartado', motivo: 'repete um item que também saiu' });
        final.set(d.id, 'descartado'); res.descartados++;
        continue;
      }
      // fica o que já estava, com a conta dos atendimentos dos dois
      const it = doLote.get(d.id);
      x.vezes = (x.vezes || 1) + (it.vezes || 1);
      x.usos = (x.usos || 0) + (it.usos || 0);
      await sb(e, `atend_ia_base?id=eq.${x.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { vezes: x.vezes, usos: x.usos, usado_em: agora } });
      await salvar(d.id, { status: 'descartado', decisao: 'repetido', motivo: `a base já tem: ${textoCurto(x.titulo || x.conteudo, 80)}` });
      final.set(d.id, 'descartado'); trocadoPor.set(d.id, x.id); res.repetidos++;
    }
  }
  // repetido de um item que não está na lista: a IA achou que é repetido,
  // então sai (melhor que deixar um repetido valendo)
  for (const d of dec.values()) {
    if (d.decisao !== 'repetido' || final.has(d.id)) continue;
    const alvo = porId.get(d.de);
    if (alvo && doLote.has(alvo.id) && !final.has(alvo.id)) continue;   // o outro ficou sem decisão: decide junto, na próxima
    await salvar(d.id, { status: 'descartado', decisao: 'repetido', motivo: 'repete outro item da base' });
    final.set(d.id, 'descartado'); res.repetidos++;
  }
  // a IA pulou o item: conta como uma tentativa dele e volta no próximo lote
  // (depois de 3, fica, e a régua do uso tira se não servir)
  for (const it of lote) {
    if (final.has(it.id)) continue;
    await sb(e, `atend_ia_base?id=eq.${it.id}`, { method: 'PATCH', prefer: 'return=minimal',
      body: { tentativas: (it.tentativas || 0) + 1, revisado_em: new Date(Date.now() - IA_CURADORIA.reservaMin * 60000).toISOString() } }).catch(() => {});
    res.sem_decisao = (res.sem_decisao || 0) + 1;
  }
  return { ...out, ...res };
}

/* Lê a marca do fim da resposta. Setor fora da lista vira "sem setor" (a fila
   geral vê): melhor que inventar um setor que ninguém atende. */
function lerMarcaIA(bruto, setores) {
  const m = String(bruto || '').match(IA_MARCA_RE);
  const texto = String(bruto || '').replace(new RegExp(IA_MARCA_RE.source, 'gi'), ' ').replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
  if (!m) return { texto, acao: pedeAtendente(texto) ? 'encaminhar' : 'responder', setor: null, motivo: null };
  if (m[1].toUpperCase() === 'IGNORAR') return { texto: '', acao: 'ignorar', setor: null, motivo: null };
  if (m[1].toUpperCase() === 'ENCERRAR') return { texto, acao: 'encerrar', setor: null, motivo: null };
  const [s0, ...resto] = String(m[2] || '').split('|');
  const pedido = s0.trim().toLowerCase();
  const setor = setores.find(x => x.toLowerCase() === pedido) || null;
  return { texto, acao: 'encaminhar', setor, motivo: resto.join('|').trim().slice(0, 200) || null };
}

/* A IA respondendo um cliente de verdade. Devolve { texto, acao, setor,
   motivo }: acao 'responder' (a conversa continua com ela), 'encaminhar'
   (vai para a fila do setor) ou 'ignorar' (propaganda: sem resposta). Falha
   da Groq nunca deixa o cliente sem retorno: vira encaminhar. */
const IA_HISTORICO_HORAS = 12;
const IA_CONVERSA = { raciocinio: 'high', prazoMs: 10000, prazoRapidoMs: 7000 };

/* MONITOR DO GROQ (Configurações › IA). Limites do plano grátis, por modelo,
   como a Groq publica (docs/rate-limits). Valem até a própria Groq informar
   os da conta: pedidos/dia e tokens/minuto chegam nos cabeçalhos de toda
   resposta, tokens/dia na mensagem do erro 429 (tabela groq_limites). */
const GROQ_LIMITES_GRATIS = {
  'openai/gpt-oss-120b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'openai/gpt-oss-20b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'whisper-large-v3-turbo': { rpm: 20, rpd: 2000, ash: 7200, asd: 28800 },
  'whisper-large-v3': { rpm: 20, rpd: 2000, ash: 7200, asd: 28800 },
};
const diaEmMossoro = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/* Junta as linhas de groq_uso (dia × modelo × origem) no que o painel mostra.
   "tokens" é o que conta no limite: entrada − cache + saída (o que veio do
   cache não conta, segundo a Groq). */
function resumoUsoGroq(linhas, limites, { hoje, dias, chat, audio }) {
  const contados = x => Math.max(0, Number(x.tokens_entrada || 0) - Number(x.tokens_cache || 0)) + Number(x.tokens_saida || 0);
  const papeis = new Map([[chat[0], 'principal'], [chat[1], 'reserva'], [audio[0], 'audio'], [audio[1], 'audio_reserva']]);
  const vistos = new Set([...papeis.keys(), ...linhas.map(x => x.modelo)].filter(Boolean));
  const lim = new Map(limites.map(x => [x.modelo, x]));
  const pago = limites.some(x => /gpt-oss/.test(x.modelo) && Number(x.rpd_limite) > 1000);
  const deHoje = linhas.filter(x => x.dia === hoje);
  const modelos = [...vistos].map(modelo => {
    const l = lim.get(modelo) || {}, padrao = GROQ_LIMITES_GRATIS[modelo] || {};
    const rows = deHoje.filter(x => x.modelo === modelo);
    const soma = k => rows.reduce((n, x) => n + Number(x[k] || 0), 0);
    return {
      modelo, papel: papeis.get(modelo) || 'outro',
      requisicoes: soma('requisicoes'), tokens: rows.reduce((n, x) => n + contados(x), 0),
      entrada: soma('tokens_entrada'), cache: soma('tokens_cache'), saida: soma('tokens_saida'),
      audio_segundos: Math.round(soma('audio_segundos')), limitados: soma('limitados'),
      limites: {
        rpd: l.rpd_limite || padrao.rpd || null, tpm: l.tpm_limite || padrao.tpm || null,
        tpd: l.tpd_limite || (pago ? null : padrao.tpd || null), asd: padrao.asd || null, rpm: padrao.rpm || null,
      },
      rpd_restante: l.rpd_restante ?? null, limites_vistos_em: l.atualizado_em || null,
      ultimo_limite_em: l.ultimo_limite_em || null, ultimo_limite_tipo: l.ultimo_limite_tipo || null,
    };
  }).sort((a, b) => ['principal', 'reserva', 'audio', 'audio_reserva', 'outro'].indexOf(a.papel) - ['principal', 'reserva', 'audio', 'audio_reserva', 'outro'].indexOf(b.papel));
  const porOrigem = new Map();
  for (const x of deHoje) {
    const o = porOrigem.get(x.origem) || { origem: x.origem, tokens: 0, requisicoes: 0, audio_segundos: 0, limitados: 0 };
    o.tokens += contados(x); o.requisicoes += Number(x.requisicoes || 0);
    o.audio_segundos += Number(x.audio_segundos || 0); o.limitados += Number(x.limitados || 0);
    porOrigem.set(x.origem, o);
  }
  const chatHoje = deHoje.filter(x => !/whisper/.test(x.modelo));
  const entrada = chatHoje.reduce((n, x) => n + Number(x.tokens_entrada || 0), 0);
  const cache = chatHoje.reduce((n, x) => n + Number(x.tokens_cache || 0), 0);
  return {
    hoje, plano: pago ? 'pago' : 'gratis', modelos,
    origens: [...porOrigem.values()].map(o => ({ ...o, audio_segundos: Math.round(o.audio_segundos) })).sort((a, b) => b.tokens - a.tokens || b.audio_segundos - a.audio_segundos),
    cache_pct: entrada ? Math.round(cache * 100 / entrada) : null,
    dias: dias.map(dia => {
      const rows = linhas.filter(x => x.dia === dia);
      const tok = m => rows.filter(x => x.modelo === m).reduce((n, x) => n + contados(x), 0);
      return { dia, principal: tok(chat[0]), reserva: tok(chat[1]), requisicoes: rows.reduce((n, x) => n + Number(x.requisicoes || 0), 0),
        limitados: rows.reduce((n, x) => n + Number(x.limitados || 0), 0), audio_segundos: Math.round(rows.reduce((n, x) => n + Number(x.audio_segundos || 0), 0)) };
    }),
  };
}

/* O WhatsApp não é Markdown: **negrito** aparece com os asteriscos sobrando
   e "### título" aparece com as cerquilhas. */
function paraWhatsApp(t) {
  return String(t || '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '*$1*')
    .replace(/__([^_\n]+?)__/g, '_$1_')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

// "me envia o CPF do titular?", "qual o seu CPF?": pedido de dado de cadastro
function pedeDadoCadastro(t) {
  const s = normalizarTxt(t);
  return /\b(cpf|cnpj)\b[^.!\n]*\?/.test(s)
    || /\b(envi|mand|inform|pass|digit|diz|diga|fala|confirm)\w*\s+(me\s+)?(o\s+|seu\s+|teu\s+)?(numero\s+do\s+)?(cpf|cnpj)\b/.test(s);
}

/* "MARIA IRANILDE DE OLIVEIRA" → "Maria". Nome do WhatsApp que não parece
   nome de gente (emoji, número, "Loja do Zé") não é usado. */
const NAO_E_NOME = new Set('loja mercado mercadinho oficina empresa farmacia salao studio clinica restaurante distribuidora comercial igreja escola movion cliente'.split(' '));
function primeiroNome(nome) {
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  if (!/^\p{L}{2,20}$/u.test(p) || NAO_E_NOME.has(normalizarTxt(p))) return null;
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

async function conversarIA(e, { conversa, texto, fluxo }) {
  const socorro = { texto: 'Vou chamar alguém da nossa equipe pra continuar com você, só um instante. 👤', acao: 'encaminhar', setor: null, motivo: 'a IA não conseguiu responder' };
  if (!e.GROQ) return socorro;
  try {
    // o que já foi dito nesta conversa nas últimas horas (a mensagem que
    // acabou de chegar já está gravada: ela vai separada, no fim)
    let hist = [];
    if (conversa && conversa.id) {
      const desde = new Date(Date.now() - IA_HISTORICO_HORAS * 3600e3).toISOString();
      const ms = (await sb(e, `atend_mensagens?conversa_id=eq.${conversa.id}&created_at=gte.${encodeURIComponent(desde)}`
        + `&excluido_em=is.null&direcao=in.(in,out,bot)&tipo=neq.reacao&select=id,direcao,conteudo,transcricao&order=id.desc&limit=${IA_MAX_TURNOS + 1}`)) || [];
      hist = ms.reverse()
        .map(m => ({ role: m.direcao === 'in' ? 'user' : 'assistant', content: String(m.transcricao || m.conteudo || '').slice(0, 800) }))
        .filter(m => m.content.trim());
      const ult = hist[hist.length - 1];
      if (ult && ult.role === 'user' && normalizarTxt(ult.content) === normalizarTxt(texto)) hist.pop();
      hist = hist.slice(-IA_MAX_TURNOS);
    }
    const setores = ((await sb(e, 'atend_setores?ativo=is.true&select=*&order=ordem')) || []).filter(x => x.interno !== true).map(x => x.nome);
    const extra = await baseExtraDaIA(e, [...hist.map(h => h.content), texto].join(' '));
    const daEquipe = textoBaseExtra(extra);
    const sistema = promptDaIA({ base: baseDaIA(fluxo), setores, extra: daEquipe.fixo, exemplos: daEquipe.exemplos, nome: primeiroNome(conversa && conversa.contato_nome) });
    const messages = [{ role: 'system', content: sistema }, ...hist, { role: 'user', content: String(texto || '').slice(0, 800) }];
    // pensa bastante antes de responder (decide melhor quando encaminhar, o
    // que perguntar). Se passar do prazo, responde rápido em vez de deixar o
    // cliente esperando: a próxima mensagem do mesmo número só espera 12s.
    // O mesmo se a Groq recusar o tamanho do pedido (limite por minuto) ou o
    // raciocínio gastar a reserva toda e a resposta vier vazia.
    let r;
    try {
      r = await groqChat({ chave: e.GROQ, maxTokens: 350, temperature: 0.7, raciocinio: IA_CONVERSA.raciocinio, prazoMs: IA_CONVERSA.prazoMs, messages, origem: 'conversa' });
    } catch (err) {
      if (!/demorou demais|grande demais|resposta vazia/.test(err.message)) throw err;
      r = await groqChat({ chave: e.GROQ, maxTokens: 350, temperature: 0.7, raciocinio: 'low', prazoMs: IA_CONVERSA.prazoRapidoMs, messages, origem: 'conversa' });
    }
    const lida = lerMarcaIA(r.texto, setores);
    lida.texto = paraWhatsApp(lida.texto);
    if (lida.acao === 'responder' && !lida.texto) return socorro;
    /* Pediu CPF/CNPJ do cliente: a IA não tem onde usar — quem usa é a
       equipe. A conversa vai para a pessoa, que já recebe o dado. */
    if (pedeDadoCadastro(lida.texto) && lida.acao !== 'encerrar' && lida.acao !== 'ignorar') {
      return { ...lida, acao: 'encaminhar', motivo: lida.motivo || 'A IA pediu o CPF: precisa consultar o cadastro', modelo: r.modelo };
    }
    /* Perguntou E encaminhou na mesma mensagem ("…quer falar com um consultor?"
       + fila): o cliente responde e ninguém lê — o bot fica quieto na fila e
       parece travado. Pergunta feita = a conversa continua com a IA; o setor
       fica guardado para quando ela encaminhar de fato. Só não vale quando o
       próprio cliente pediu uma pessoa. */
    if (lida.acao === 'encaminhar' && /\?[\s\p{Extended_Pictographic}\uFE0F*_~]*$/u.test(lida.texto) && !pedeAtendente(texto)
        && !/\b(atendente|pessoa|humano|consultor)\b/i.test(normalizarTxt(texto))) {
      return { ...lida, acao: 'responder', segurou: true, setorGuardado: lida.setor, modelo: r.modelo };
    }
    if (lida.acao === 'encaminhar' && !lida.texto) lida.texto = 'Vou te passar pra nossa equipe, já já alguém continua com você. 👤';
    return { ...lida, modelo: r.modelo, base_usada: [...extra.regras, ...extra.fatos, ...extra.exemplos].map(x => x.id) };
  } catch (err) {
    console.error('[atendimento] IA:', err.message);
    return socorro;
  }
}

// ============================================================================
// INTERPRETADOR DE FLUXO
// ============================================================================
function indexarFluxo(fluxo) {
  const nodes = new Map((fluxo.nodes || []).map(n => [Number(n.id), n]));
  const saidas = new Map();
  for (const ed of (fluxo.edges || [])) {
    const k = Number(ed.from);
    if (!saidas.has(k)) saidas.set(k, []);
    saidas.get(k).push(ed);
  }
  return { nodes, saidas };
}

function numeroDaLabel(label) {
  const m = normalizarTxt(label).match(/^(\d+)/);
  return m ? m[1] : null;
}

function labelSemNumero(label) {
  return normalizarTxt(label).replace(/^\d+\s*[·.\-)]*\s*/, '').trim();
}

/* Áudio mais longo que isto não é transcrito na chegada: o webhook espera a
   Groq, e um áudio de vários minutos atrasaria a resposta do bot. O
   atendente ainda pode pedir a transcrição pelo painel. */
const AUDIO_TRANSCREVER_MAX_S = 180;
/* Quanto o webhook espera a Groq. Enquanto isso ele segura a vez do número, e
   a mensagem seguinte do mesmo cliente só espera BOT_TRAVA_ESPERA_MS (12s)
   antes de seguir sem a trava: a transcrição tem de caber ali com folga.
   Normalmente leva 1 a 2 segundos. Se estourar, o áudio entra sem o texto e o
   botão "Transcrever áudio" fica no painel. */
const AUDIO_TRANSCREVER_PRAZO_MS = 8000;

/* Alerta de cliente esperando na fila (o painel de cada um avisa): primeiro
   quem atende o setor, depois quem supervisiona. */
const FILA_ALERTA_MIN = 10;
const FILA_ALERTA_SUPER_MIN = 30;

// Configurações › Integrações desliga a transcrição (o áudio vai para a Groq)
async function transcricaoLigada(e) {
  const cfg = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
  return !cfg || !cfg.dados || cfg.dados.transcrever_audio !== false;
}

/* Resposta de menu dita em voz alta: "um", "opção dois", "a terceira",
   "número 4". Vira o dígito que o menu espera. Qualquer coisa além do número
   ("segunda via do boleto") fica como foi dita, para o casamento por texto. */
const NUMEROS_FALADOS = {
  zero: 0, um: 1, uma: 1, primeiro: 1, primeira: 1, dois: 2, duas: 2, segundo: 2, segunda: 2,
  tres: 3, terceiro: 3, terceira: 3, quatro: 4, quarto: 4, quarta: 4, cinco: 5, quinto: 5, quinta: 5,
  seis: 6, sexto: 6, sexta: 6, sete: 7, setimo: 7, setima: 7, oito: 8, oitavo: 8, oitava: 8,
  nove: 9, nono: 9, nona: 9, dez: 10, decimo: 10, decima: 10,
};
function respostaFalada(transcricao) {
  const palavras = normalizarTxt(transcricao).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
    .filter(p => !['opcao', 'numero', 'a', 'o', 'e', 'eh', 'quero', 'escolho', 'na', 'no', 'nota'].includes(p));
  if (palavras.length !== 1) return transcricao;
  const p = palavras[0];
  if (/^\d{1,2}$/.test(p)) return p;
  return NUMEROS_FALADOS[p] !== undefined ? String(NUMEROS_FALADOS[p]) : transcricao;
}

// Qual aresta o cliente escolheu no menu?
function casarOpcao(arestas, texto) {
  const t = normalizarTxt(texto);
  if (!t) return null;
  const digitos = t.replace(/\D/g, '');
  if (digitos) {
    const porNum = arestas.find(a => numeroDaLabel(a.label) === digitos);
    if (porNum) return porNum;
  }
  if (t.length >= 3) {
    const porTexto = arestas.find(a => {
      const l = labelSemNumero(a.label);
      return l.length >= 3 && (l.includes(t) || t.includes(l));
    });
    if (porTexto) return porTexto;
  }
  return null;
}

// Qual aresta seguir depois de uma ação/condição?
function escolherAresta(arestas, resultado) {
  if (!arestas.length) return null;
  if (resultado) {
    const casada = arestas.find(a => {
      const l = labelSemNumero(a.label);
      return l && (l.includes(normalizarTxt(resultado)) || normalizarTxt(resultado).includes(l));
    });
    if (casada) return casada;
  }
  // saída neutra (sem rótulo) é continuação natural do fluxo: pode seguir
  const semLabel = arestas.find(a => !String(a.label || '').trim());
  if (semLabel) return semLabel;
  // Nenhuma saída casa e TODAS são rotuladas: o motor não sabe para onde ir.
  // Antes ele devolvia arestas[0] — um chute pela ordem de gravação no banco,
  // que foi o que desviou um atendimento de Suporte para o Financeiro.
  // Sem certeza, é melhor parar e entregar a um humano.
  return null;
}

function arestaFallback(arestas) {
  return arestas.find(a => /nao reconhec|fallback|\bia\b/.test(normalizarTxt(a.label))) || null;
}

/**
 * Setores que existem neste fluxo (tirados dos próprios blocos "setor").
 * Evita depender de lista fixa no código: se o cliente criar outro setor no
 * editor, ele passa a ser reconhecido automaticamente.
 */
function setoresDoFluxo(nodes) {
  const s = new Set();
  for (const n of nodes.values()) if (n.tipo === 'setor' && n.setor) s.add(n.setor);
  return [...s];
}

/**
 * Descobre a qual setor pertence o caminho que o CLIENTE escolheu.
 * A intenção dele é a fonte de verdade: quem clicou em "Suporte técnico" tem
 * que terminar no Suporte, mesmo que um conector falhe no meio do caminho.
 */
function inferirSetorEscolhido(aresta, noDestino, setores) {
  if (!setores.length) return null;
  // destino é um bloco de setor: informação explícita, melhor que adivinhar
  if (noDestino && noDestino.tipo === 'setor' && noDestino.setor) return noDestino.setor;
  const textos = [aresta && aresta.label, noDestino && noDestino.titulo].filter(Boolean).map(normalizarTxt);
  for (const s of setores) {
    const alvo = normalizarTxt(s);
    if (textos.some(t => t.includes(alvo))) return s;
  }
  return null;
}

/**
 * Roda o fluxo a partir do estado atual.
 * Não toca no banco nem envia WhatsApp — devolve o que precisa acontecer.
 *
 * `pesquisaLiberada` é uma função assíncrona opcional que responde se este
 * cliente pode receber a pesquisa agora (trava mensal). `foraDoHorario` é o
 * mesmo desenho: responde se a equipe está fora do expediente. Ambas vêm de
 * fora, e não são lidas daqui, para o fluxo continuar sem banco: quem simula
 * um fluxo no editor não consulta nada, e o custo da consulta só aparece
 * quando o nó que precisa dela é realmente alcançado.
 */
async function rodarFluxo(e, { fluxo, sessao, conversa, texto, pesquisaLiberada, foraDoHorario, iaAtiva, promocoesAtivas }) {
  // sem quem pergunte (simulação do editor), a IA vale como ligada
  const iaLigada = async () => !iaAtiva || await iaAtiva();
  const { nodes, saidas } = indexarFluxo(fluxo);
  const out = { enviar: [], logs: [], patch: {}, sessao: null, limparSessao: false };
  const vars = { ...(sessao?.variaveis || {}), ultima_msg: texto };
  const setores = setoresDoFluxo(nodes);

  // ---- 1. Ponto de partida -------------------------------------------------
  let noId = null;
  let retomando = null;   // nó de ação sendo reexecutado: não repete o texto do prompt

  const noSessao = sessao?.node_atual ? nodes.get(Number(sessao.node_atual)) : null;
  if (noSessao && noSessao.tipo === 'ia' && sessao.aguardando === 'ia') {
    // conversando com a IA: a próxima mensagem volta para ela, com a memória.
    // Desligaram a IA no meio da conversa? Recomeça pelo menu.
    if (await iaLigada()) noId = noSessao.id;
    else {
      const inicio = [...nodes.values()].find(n => n.tipo === 'inicio');
      if (!inicio) throw new Error('Fluxo sem bloco de início.');
      noId = inicio.id;
    }
  } else if (sessao?.node_atual && nodes.has(Number(sessao.node_atual))) {
    const noMenu = nodes.get(Number(sessao.node_atual));
    const arestas = saidas.get(noMenu.id) || [];
    // Quando um CONECTOR pediu um dado (CPF, número da fatura, endereço), a
    // resposta é dele — não pode ser confundida com opção de menu. Sem esta
    // guarda, "2" para escolher a 2ª fatura poderia casar com uma aresta
    // rotulada "2 · ..." e pular o conector inteiro.
    const aguardandoConector = sessao.aguardando === 'texto_livre';
    const escolhida = aguardandoConector ? null : casarOpcao(arestas, texto);

    if (escolhida) {
      // menu com `captura` guarda a resposta do cliente (ex.: nota de 1 a 5)
      if (noMenu.captura) {
        const bruto = String(texto || '').trim();
        vars[noMenu.captura] = bruto;
        if (noMenu.captura === 'rating') {
          const n = parseInt(bruto.replace(/\D/g, ''), 10);
          if (n >= 1 && n <= 5) out.patch.rating = n;
        }
      }
      noId = Number(escolhida.to);
      // guarda o setor do caminho escolhido pelo cliente. É esta variável que
      // manda em qualquer transbordo daqui pra frente — sem ela, uma falha de
      // rede no meio do fluxo jogava o cliente num setor pela ordem em que as
      // arestas estavam salvas no banco (foi o que mandou Suporte pro Financeiro).
      {
        const alvo = inferirSetorEscolhido(escolhida, nodes.get(Number(escolhida.to)), setores);
        if (alvo) vars.setor_intencao = alvo;
      }
    } else if (noMenu.tipo === 'acao' || sessao.aguardando === 'texto_livre') {
      // o bloco pediu texto livre (ex.: endereço) — reexecuta com o que chegou
      noId = noMenu.id;
      retomando = noMenu.id;
    } else {
      const tentativas = Number(sessao.tentativas || 0) + 1;
      let fb = arestaFallback(arestas);
      // IA desligada: a saída "não reconhecido" que leva à IA não vale — o
      // cliente ouve o menu de novo e, na 3ª vez, vai para um atendente
      if (fb && (nodes.get(Number(fb.to)) || {}).tipo === 'ia' && !(await iaLigada())) fb = null;
      if (fb) {
        noId = Number(fb.to);
      } else if (tentativas >= MAX_TENTATIVAS) {
        out.enviar.push({ texto: 'Não consegui entender. Vou te passar para um atendente. 👤' });
        out.patch = {
          // respeita o que o cliente pediu; só cai na fila geral se ele nunca
          // chegou a escolher um caminho
          coluna: 'fila', bot_ativo: false,
          setor: vars.setor_intencao || conversa.setor || null,
          atendente_id: null, fila_desde: new Date().toISOString(),
          assumido_em: null, assumido_por: null,
        };
        out.limparSessao = true;
        return out;
      } else {
        out.enviar.push({ texto: 'Não entendi essa opção. ' + montarTexto(noMenu.texto, vars), node: noMenu.id });
        out.sessao = { node_atual: noMenu.id, aguardando: sessao.aguardando || 'opcao', variaveis: vars, tentativas };
        return out;
      }
    }
  } else {
    const inicio = [...nodes.values()].find(n => n.tipo === 'inicio');
    if (!inicio) throw new Error('Fluxo sem bloco de início.');
    noId = inicio.id;
  }

  // ---- 2. Percorre o fluxo até uma parada ---------------------------------
  for (let passo = 0; passo < MAX_PASSOS_FLUXO; passo++) {
    const no = nodes.get(Number(noId));
    if (!no) break;
    const arestas = saidas.get(no.id) || [];
    let resultado = null;

    switch (no.tipo) {

      case 'inicio':
        break;

      case 'mensagem': {
        const t = montarTexto(no.texto, vars);
        if (t.trim()) out.enviar.push({ texto: t, node: no.id });
        break;
      }

      // promoções ligadas em Configurações › Promoção: cada uma vira uma
      // mensagem. Sem nenhuma no ar, o bloco não diz nada e segue direto.
      case 'promocao': {
        const lista = promocoesAtivas ? await promocoesAtivas() : [];
        for (const p of lista) {
          const t = montarTexto(p.texto, vars);
          // com arte: vai a imagem com a mensagem de legenda (baixada na hora do envio,
          // em aplicarResultado). Legenda do WhatsApp tem limite: texto longo vai separado.
          if (p.imagem_url) {
            if (t.length > LEGENDA_MAX) { out.enviar.push({ texto: '', imagem_url: p.imagem_url, node: no.id }); out.enviar.push({ texto: t, node: no.id }); }
            else out.enviar.push({ texto: t, imagem_url: p.imagem_url, node: no.id });
          } else if (t.trim()) out.enviar.push({ texto: t, node: no.id });
        }
        break;
      }

      case 'acao': {
        const t0 = Date.now();
        const fn = CONECTORES[no.conector];
        if (!fn) {
          out.logs.push({ node_id: no.id, node_tipo: 'acao', conector: no.conector, erro: 'conector desconhecido' });
          break;
        }
        try {
          const r = await fn({ e, conversa: { ...conversa, ...out.patch }, vars, texto });
          resultado = r.resultado || null;
          Object.assign(vars, r.variaveis || {});
          Object.assign(out.patch, r.patchConversa || {});
          const prompt = (no.id === retomando) ? '' : montarTexto(no.texto, vars);
          const corpo = [prompt, r.anexoTexto].filter(x => x && String(x).trim()).join('\n');
          if (corpo.trim()) out.enviar.push({ texto: corpo, node: no.id });
          // conector que devolve várias mensagens (ex.: 2ª via = PDF + Pix +
          // código de barras). Cada uma vai separada para o cliente conseguir
          // copiar o código certo sem levar texto junto.
          for (const m of (r.mensagens || [])) out.enviar.push({ ...m, node: no.id });
          // `aviso`: o bloco seguiu, mas algo não foi (ex.: 2ª via sem o Pix)
          out.logs.push({ node_id: no.id, node_tipo: 'acao', conector: no.conector, entrada: texto, resultado, ms: Date.now() - t0,
            ...(r.aviso ? { erro: String(r.aviso).slice(0, 300) } : {}) });

          // conector pediu um dado do cliente: para e espera a resposta.
          // 'invalido' também espera (ex.: CPF com dígito errado), mas conta
          // tentativas para não prender o cliente num vai-e-vem infinito.
          if (resultado === 'aguardando' || resultado === 'invalido') {
            const tent = resultado === 'invalido' ? Number(sessao?.tentativas || 0) + 1 : 0;
            if (tent >= MAX_TENTATIVAS) {
              out.enviar.push({ texto: 'Não consegui confirmar seus dados. Vou te passar para um atendente. 👤' });
              // se o bloco tem uma saída "não encontrado", usa o setor dela —
              // assim quem travou no Financeiro cai no Financeiro, não no Suporte
              const saidaNE = arestas.find(a => /nao encontrado|nao_encontrado/.test(normalizarTxt(a.label)));
              const destino = saidaNE ? nodes.get(Number(saidaNE.to)) : null;
              out.patch.coluna = 'fila';
              out.patch.bot_ativo = false;
              out.patch.atendente_id = null;
              out.patch.fila_desde = new Date().toISOString();
              out.patch.assumido_em = null;
              out.patch.assumido_por = null;
              out.patch.setor = (destino && destino.tipo === 'setor' && destino.setor)
                || vars.setor_intencao || out.patch.setor || conversa.setor || null;
              out.limparSessao = true;
              return out;
            }
            out.sessao = { node_atual: no.id, aguardando: 'texto_livre', variaveis: vars, tentativas: tent };
            return out;
          }
        } catch (err) {
          out.logs.push({ node_id: no.id, node_tipo: 'acao', conector: no.conector, erro: err.message, ms: Date.now() - t0 });
          resultado = 'erro';

          // O cliente NUNCA pode ficar em silêncio quando um conector falha —
          // isso foi o que causou o "roteamento aleatório": sem mensagem, o
          // atendente via o bot pular direto pra um setor sem explicação
          // nenhuma. Se existir uma aresta dedicada a erro no fluxo, ela é
          // respeitada; senão, escala direto pra humano, sem depender da
          // ORDEM das arestas no banco (antes caía em arestas[0] por acaso).
          out.enviar.push({
            texto: 'Tive uma instabilidade para consultar seu cadastro agora. Vou te encaminhar para um atendente humano continuar. 👤',
            node: no.id,
          });
          const saidaErro = arestas.find(a => /\berro\b|falha|instabilidade/.test(normalizarTxt(a.label)));
          if (!saidaErro) {
            out.patch.coluna = 'fila';
            out.patch.bot_ativo = false;
            out.patch.atendente_id = null;
            out.patch.fila_desde = new Date().toISOString();
            out.patch.assumido_em = null;
            out.patch.assumido_por = null;
            out.patch.setor = vars.setor_intencao || out.patch.setor || conversa.setor || null;
            out.limparSessao = true;
            return out;
          }
        }
        break;
      }

      case 'condicao':
        resultado = normalizarTxt(vars[no.variavel] || vars.bloqueado || '');
        break;

      case 'ia': {
        const paraFila = setor => {
          out.patch.setor = setor;
          out.patch.coluna = 'fila';
          out.patch.bot_ativo = false;
          out.patch.atendente_id = null;
          out.patch.fila_desde = new Date().toISOString();
          out.patch.assumido_em = null;
          out.patch.assumido_por = null;
          out.limparSessao = true;
        };
        // desligada em Configurações › IA: quem chegou aqui vai para uma pessoa
        if (!(await iaLigada())) {
          out.enviar.push({ texto: 'Vou te passar para um atendente. 👤', node: no.id });
          out.logs.push({ node_id: no.id, node_tipo: 'ia', entrada: texto, resultado: 'desligada' });
          paraFila(vars.setor_intencao || no.setor || conversa.setor || null);
          return out;
        }
        const r = await conversarIA(e, { conversa, texto, fluxo: { nodes: [...nodes.values()] } });
        // segurar o encaminhamento (pergunta + fila) vale UMA vez por conversa:
        // se a IA insiste, o cliente vai para a fila — nunca fica preso no bot
        if (r.segurou) {
          if (vars.ia_segurou) { r.acao = 'encaminhar'; r.setor = r.setorGuardado || null; }
          else vars.ia_segurou = true;
        }
        out.logs.push({
          node_id: no.id, node_tipo: 'ia', entrada: texto,
          resultado: ({ encaminhar: 'encaminhado', ignorar: 'ignorado', encerrar: 'encerrado' })[r.acao] || 'respondido',
        });
        if (r.acao === 'encerrar') {
          // o cliente se despediu ou pediu para encerrar: tchau e conversa resolvida
          out.enviar.push({ texto: r.texto || TEXTO_ENCERRAMENTO, node: no.id });
          out.patch.coluna = 'resolvidos';
          out.patch.bot_ativo = true;
          out.patch.nao_lidas = 0;
          out.limparSessao = true;
          out.encerramento = { titulo: FIM_FLUXO, motivo: 'cliente se despediu', enviado: ['despedida'] };
          return out;
        }
        if (r.acao === 'ignorar') {
          // propaganda ou mensagem automática: sem resposta e sem ocupar a fila
          out.patch.coluna = 'resolvidos';
          out.patch.bot_ativo = true;
          out.limparSessao = true;
          out.encerramento = { titulo: FIM_FLUXO, motivo: 'propaganda ou mensagem automática', enviado: [] };
          return out;
        }
        out.enviar.push({ texto: r.texto, node: no.id });
        if (r.acao === 'encaminhar') {
          // encaminha DE VERDADE, com o mesmo patch do nó "setor": dizer que vai
          // passar e deixar com o bot é pior que não dizer nada
          paraFila(r.setor || vars.setor_intencao || no.setor || conversa.setor || null);
          // o motivo vira recado para quem pegar a conversa
          if (r.motivo) out.recado = r.motivo;
        } else {
          // a IA pensou num setor mas ainda está perguntando: fica guardado para depois
          if (r.segurou && r.setorGuardado) vars.setor_intencao = r.setorGuardado;
          out.sessao = { node_atual: no.id, aguardando: 'ia', variaveis: vars, tentativas: 0 };
        }
        return out;
      }

      case 'menu': {
        out.enviar.push({ texto: montarTexto(no.texto, vars), node: no.id });
        out.sessao = { node_atual: no.id, aguardando: 'opcao', variaveis: vars, tentativas: 0 };
        return out;
      }

      case 'setor': {
        // no.setor vazio = nó "falar com atendente": deixa sem setor de propósito
        out.patch.setor = no.setor || conversa.setor || null;
        // vai para a FILA, não para "em atendimento": ninguém assumiu ainda.
        // O relógio de espera começa aqui e só para quando um humano assume.
        out.patch.coluna = 'fila';
        out.patch.bot_ativo = false;
        out.patch.atendente_id = null;
        out.patch.fila_desde = new Date().toISOString();
        out.patch.assumido_em = null;
        out.patch.assumido_por = null;
        // "em instantes" às 23h é promessa que não se cumpre. Fora do
        // expediente o encaminhamento é anunciado seco, e o aviso de horário
        // — mandado logo depois, pelo webhook — é quem diz quando a equipe volta.
        const fechado = foraDoHorario ? await foraDoHorario() : false;
        out.enviar.push({
          texto: fechado
            ? (out.patch.setor
                ? `Encaminhando para o setor ${out.patch.setor}. 👤`
                : 'Encaminhando para um atendente. 👤')
            : (out.patch.setor
                ? `Encaminhando para o setor ${out.patch.setor}. Um atendente continua com você em instantes. 👤`
                : 'Encaminhando para um atendente. Já já alguém continua com você. 👤'),
          node: no.id,
        });
        out.logs.push({ node_id: no.id, node_tipo: 'setor', resultado: out.patch.setor });
        out.limparSessao = true;
        return out;
      }

      case 'fim': {
        const t = montarTexto(no.texto, vars);
        if (t.trim()) out.enviar.push({ texto: t, node: no.id });
        out.patch.coluna = 'resolvidos';
        out.patch.bot_ativo = true;
        out.logs.push({ node_id: no.id, node_tipo: 'fim' });

        // Todo atendimento concluído é avaliado — a pesquisa mede ESTE
        // atendimento. Só encerramento por inatividade fica de fora (o cliente
        // sumiu, não houve atendimento a avaliar). Para pular num nó específico,
        // basta marcar pesquisa:false nele no editor de fluxo.
        // `conversa.rating` é o valor lido no INÍCIO da execução. Se o cliente
        // acabou de dar a nota num nó de captura deste mesmo passo, ela está em
        // out.patch e ainda não foi gravada — olhar só o primeiro fazia o fluxo
        // pedir a nota DE NOVO logo depois de recebê-la: o cliente avaliava,
        // era agradecido, e a pesquisa saía outra vez na sequência.
        const jaAvaliou = conversa.rating || out.patch.rating;
        // trava mensal: uma pesquisa por cliente por janela (padrão 30 dias)
        const naJanela = (no.pesquisa !== false && !jaAvaliou && pesquisaLiberada)
          ? await pesquisaLiberada() : true;
        const vaiPesquisa = no.pesquisa !== false && !jaAvaliou && naJanela;
        if (vaiPesquisa) {
          out.enviar.push({ texto: TEXTO_PESQUISA, node: no.id });
          out.sessao = {
            node_atual: null,
            aguardando: 'rating_humano',
            variaveis: {
              origem: 'fim_bot',
              insistir_ate: new Date(Date.now() + MIN_INSISTIR_PESQUISA() * 60000).toISOString(),
            },
            tentativas: 0,
          };
          out.limparSessao = false;
        } else {
          out.limparSessao = true;
        }
        out.encerramento = { titulo: FIM_FLUXO, motivo: '',
          enviado: [...(t.trim() ? ['mensagem de encerramento'] : []), ...(vaiPesquisa ? ['pesquisa'] : [])] };
        return out;
      }

      default:
        break;
    }

    const prox = escolherAresta(arestas, resultado);
    if (!prox) {
      // fim de ramo legítimo (nó sem saídas) x indecisão do motor
      if (arestas.length) {
        out.enviar.push({
          texto: 'Não consegui concluir esse passo automaticamente. Vou te encaminhar para um atendente. 👤',
          node: no.id,
        });
        out.logs.push({ node_id: no.id, node_tipo: no.tipo, resultado, erro: 'sem aresta compatível' });
        out.patch.coluna = 'fila';
        out.patch.bot_ativo = false;
        out.patch.atendente_id = null;
        out.patch.fila_desde = new Date().toISOString();
        out.patch.assumido_em = null;
        out.patch.assumido_por = null;
        out.patch.setor = vars.setor_intencao || out.patch.setor || conversa.setor || null;
        out.limparSessao = true;
      }
      break;
    }
    noId = Number(prox.to);
  }

  return out;
}

// ============================================================================
// APLICA O RESULTADO: grava no banco e dispara no WhatsApp
// ============================================================================
async function aplicarResultado(e, conversa, out) {
  let falhas = 0;   // para a nota de fim de atendimento não dizer "enviada" do que não saiu
  // 1. mensagens
  for (let i = 0; i < out.enviar.length; i++) {
    const m = out.enviar[i];
    let erro = null, env = null;
    // arte da promoção: vira mídia agora; sem conseguir baixar, segue só o texto
    if (m.imagem_url && !m.midia) {
      try { const a = await baixarArtePromocao(m.imagem_url); m.midia = { base64: a.base64, tipo: 'image', mimetype: a.mime, nomeArquivo: a.nomeArquivo }; }
      catch (err) {
        await logFluxo(e, { conversa_id: conversa.id, contato_fone: conversa.contato_fone, node_id: m.node || null, erro: `arte da promoção não foi: ${err.message}` });
        if (!String(m.texto || '').trim()) continue;      // era só a imagem (o texto vai na mensagem seguinte)
      }
    }
    try {
      // item com mídia (PDF do boleto, QR do Pix). Sem isto o bot só sabia
      // mandar texto — era por isso que a 2ª via saía como linha digitável solta.
      if (m.midia) {
        try {
          env = await waEnviarMidia(e, conversa.contato_fone, {
            base64: m.midia.base64, tipo: m.midia.tipo || 'document',
            mimetype: m.midia.mimetype, nomeArquivo: m.midia.nomeArquivo, legenda: m.texto || '',
          }, m.midia.opcional ? QR_EXTRA : undefined);
        } catch (err) {
          // imagem que é só um extra (QR do Pix): sem ela, vai o texto
          if (!m.midia.opcional) throw err;
          console.error('[atendimento] imagem extra não foi:', err.message);
          m.texto = m.midia.semMidia || m.texto; m.midia = null;
        }
      }
      if (!m.midia) env = await waEnviar(e, conversa.contato_fone, m.texto);
    } catch (err) { erro = err.message; falhas++; console.error('[atendimento] envio falhou:', err.message); }
    // cópia do anexo para o painel poder mostrar o que o bot mandou — só quando
    // o envio deu certo, para não guardar arquivo de mensagem que não saiu
    const copia = (m.midia && !erro)
      ? await guardarSaida(e, conversa.id, env ? idDaEvolution(env) : null,
                           m.midia.base64, m.midia.mimetype || 'application/pdf')
      : null;
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: {
        conversa_id: conversa.id, direcao: 'bot',
        conteudo: m.texto || m.rotulo || '', node_id: m.node || null,
        tipo: m.midia ? (m.midia.tipo === 'image' ? 'imagem' : 'documento') : 'texto',
        wa_id: env ? idDaEvolution(env) : null,
        status: erro ? 'erro' : 'enviado',
        midia_url: copia,
      },
    });
    if (erro) await logFluxo(e, { conversa_id: conversa.id, contato_fone: conversa.contato_fone, node_id: m.node || null, erro });
    // pausa entre mensagens: envios no mesmo instante chegam fora de ordem no
    // aparelho e parecem spam. Não espera depois da última — cada 100ms conta
    // no limite de execução da function.
    if (i < out.enviar.length - 1) await new Promise(r => setTimeout(r, 600));
  }

  // 2. patch da conversa
  if (Object.keys(out.patch).length) {
    const patch = { ...out.patch };
    // setor interno não é destino do bot: o editor não oferece, e um fluxo
    // antigo apontando para ele encaminha sem setor (a fila geral vê)
    if (patch.setor && (await setoresInternos(e)).has(patch.setor)) {
      await logFluxo(e, { conversa_id: conversa.id, contato_fone: conversa.contato_fone,
        erro: `fluxo tentou encaminhar para o setor interno ${patch.setor}: ficou sem setor` });
      patch.setor = null;
    }
    if (out.enviar.length) {
      const ult = out.enviar[out.enviar.length - 1];
      patch.ultima_msg = String(ult.texto || ult.rotulo || '').slice(0, 200);
      patch.ultima_msg_em = new Date().toISOString();
    }
    await sb(e, `atend_conversas?id=eq.${conversa.id}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
  }

  // recado da IA para quem pegar a conversa (fica só no painel)
  if (out.recado && conversa.id) {
    await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal', body: {
      conversa_id: conversa.id, direcao: 'sys', origem: 'recado', autor_nome: 'IA',
      conteudo: String(out.recado).slice(0, 300) } }).catch(err => console.error('[atendimento] recado da IA:', err.message));
  }

  // fim de atendimento pelo bot: a nota fecha a conversa no painel, depois do
  // que o cliente recebeu (ver notaEncerramento)
  if (out.encerramento && conversa.id) {
    const f = out.encerramento;
    const envio = falhas ? '⚠ envio ao cliente falhou'
      : (f.enviado && f.enviado.length) ? enviadas(f.enviado)
      : !out.enviar.length ? 'nada enviado' : '';
    await notaEncerramento(e, conversa.id, f.titulo, [f.motivo, envio].filter(Boolean).join(' · '));
  }

  // 3. sessão
  if (out.limparSessao) {
    await sb(e, `atend_sessoes?contato_fone=eq.${conversa.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
  } else if (out.sessao) {
    await sb(e, 'atend_sessoes?on_conflict=contato_fone', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: {
        contato_fone: conversa.contato_fone,
        conversa_id: conversa.id,
        node_atual: out.sessao.node_atual,
        aguardando: out.sessao.aguardando,
        variaveis: out.sessao.variaveis,
        tentativas: out.sessao.tentativas,
        expira_em: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
  }

  // 4. logs
  for (const l of out.logs) {
    await logFluxo(e, { ...l, conversa_id: conversa.id, contato_fone: conversa.contato_fone });
  }
}

// Fetch com prazo. Sem isto, uma API externa lenta segura a function até o
// limite de execução da Vercel — o usuário vê "carregando" para sempre e não
// há erro nenhum no log. Melhor falhar rápido e dizer o que houve.
async function fetchComPrazo(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`Tempo esgotado após ${Math.round(ms / 1000)}s`);
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// Foto de perfil do WhatsApp. Nem todo contato tem — e quem restringe a foto
// nas configurações de privacidade simplesmente não devolve nada, o que é um
// resultado válido (não é erro) e vira o avatar de iniciais de sempre.
async function waFotoPerfil(e, fone) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) return null;
  const numero = numeroWa(fone);
  try {
    const r = await fetchComPrazo(`${e.EVO_URL}/chat/fetchProfilePictureUrl/${e.EVO_INST}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
      body: JSON.stringify({ number: numero }),
    });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const url = j?.profilePictureUrl || j?.profilePicUrl || j?.url || null;
    return (typeof url === 'string' && /^https?:\/\//.test(url)) ? url : null;
  } catch (err) {
    console.error('[atendimento] foto perfil:', err.message);
    return null;
  }
}

// Pergunta à Evolution como está cada mensagem de uma conversa. É a rede de
// segurança dos risquinhos: o webhook `messages.update` pode estar desligado na
// instância, pode ter caído enquanto a function dormia ou o ACK pode ter chegado
// antes de a mensagem ser gravada aqui. Sem isto o painel fica preso em
// "enviado" para sempre, sem nenhum erro visível.
// O formato da resposta mudou entre as versões da Evolution, então varremos o
// que vier atrás de pares (key.id, status) em vez de apostar num caminho fixo.
async function waStatusDoChat(e, fone, limite = 60) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) return { achados: [], erro: 'Evolution não configurada.' };
  const jid = jidWa(fone);
  let dados = null, erro = null;

  // A rota mudou de assinatura entre as versões da Evolution. Tentamos as duas
  // formas conhecidas e guardamos o motivo da falha: a primeira versão disto
  // devolvia lista vazia em silêncio, então quando não funcionava não havia
  // absolutamente nada para investigar.
  const tentativas = [
    { where: { key: { remoteJid: jid } }, page: 1, offset: limite },
    { where: { remoteJid: jid }, limit: limite },
  ];
  for (const corpo of tentativas) {
    try {
      const r = await fetchComPrazo(`${e.EVO_URL}/chat/findMessages/${e.EVO_INST}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
        body: JSON.stringify(corpo),
      }, 15000);
      if (!r.ok) {
        erro = `Evolution ${r.status}: ${(await r.text()).slice(0, 160)}`;
        console.error('[atendimento] findMessages', erro);
        continue;
      }
      dados = await r.json().catch(() => null);
      erro = null;
      break;
    } catch (err) {
      erro = String(err.message).slice(0, 160);
      console.error('[atendimento] findMessages:', erro);
    }
  }
  if (!dados) return { achados: [], erro: erro || 'A Evolution não devolveu mensagens.' };

  const achados = [];
  const visto = new Set();
  const varrer = (o, prof = 0) => {
    if (!o || prof > 6 || achados.length > 400) return;
    if (Array.isArray(o)) { for (const x of o) varrer(x, prof + 1); return; }
    if (typeof o !== 'object') return;
    const waId = idDoAck(o);
    const st = normalizarAck(statusDoAck(o));
    if (waId && st && !visto.has(waId)) { visto.add(waId); achados.push({ waId, status: st }); }
    for (const v of Object.values(o)) varrer(v, prof + 1);
  };
  varrer(dados);
  // Nesta versão da Evolution as mensagens podem vir sem o campo de status —
  // aí o histórico não serve para nada e o webhook é o único caminho. Dizer
  // isso é melhor do que devolver "0 atualizados" e parecer que está tudo bem.
  return {
    achados,
    erro: achados.length ? null : 'Esta Evolution devolveu as mensagens sem o status de entrega.',
  };
}

// ============================================================================
// ACK — confirmação de entrega/leitura vinda do WhatsApp
// ----------------------------------------------------------------------------
// A Evolution manda o status ora como número (Baileys: 2=entregue, 3=lido,
// 4=tocado), ora como string ('DELIVERY_ACK', 'READ'). Tratamos os dois.
// Só avançamos o status: um ACK atrasado de "entregue" não pode rebaixar uma
// mensagem que já está marcada como lida.
// ============================================================================
const PESO_STATUS = { pendente: 0, enviando: 0, enviado: 1, entregue: 2, lido: 3, erro: 9 };

function normalizarAck(v) {
  const s = String(v ?? '').toUpperCase();
  if (s === '4' || s === '3' || s.includes('READ') || s.includes('PLAYED')) return 'lido';
  if (s === '2' || s.includes('DELIVERY') || s.includes('DELIVERED')) return 'entregue';
  if (s === '1' || s.includes('SENT') || s.includes('SERVER')) return 'enviado';
  if (s.includes('ERROR') || s.includes('FAIL')) return 'erro';
  return null;
}

// O id da mensagem muda de nome conforme a versão da Evolution: ora vem dentro
// de `key`, ora solto como `keyId`/`messageId`. Sem cobrir todos, o ACK chega e
// é descartado em silêncio — que é exatamente o que fazia o risquinho nunca sair
// de "enviado".
function idDoAck(d) {
  return d?.key?.id || d?.keyId || d?.messageId || d?.message_id || d?.id || null;
}

function statusDoAck(d) {
  return d?.status ?? d?.update?.status ?? d?.ack ?? d?.receipt?.status ?? null;
}

// Aplica um status a uma mensagem já gravada, sem deixar retroceder: um ACK de
// "entregue" que chega atrasado não pode apagar o "lido" que já apareceu.
// Numa ida só ao banco (rpc atend_aplicar_status, mesma regra de baixo): chegam
// milhares de confirmações por dia, e ler antes de gravar dobrava o custo de
// cada uma. Se a função falhar, segue pelo caminho antigo.
// Devolve true (mudou), false (já estava assim ou é do cliente) ou null (a
// mensagem não está aqui, ou ainda não).
async function aplicarStatus(e, waId, novo) {
  try {
    const r = await sb(e, 'rpc/atend_status_da_mensagem', { method: 'POST', body: { p_wa_id: String(waId), p_novo: novo } });
    return r === 1 ? true : r === -1 ? null : false;
  } catch (err) {
    console.error('[ack] rpc:', String(err.message).slice(0, 160));
    return aplicarStatusDuasIdas(e, waId, novo);
  }
}
async function aplicarStatusDuasIdas(e, waId, novo) {
  const msg = await sbUm(e, `atend_mensagens?wa_id=eq.${encodeURIComponent(waId)}&select=id,status,direcao`);
  if (!msg) return null;                                      // mensagem não é nossa
  // o WhatsApp também confirma a leitura do que o CLIENTE mandou (feita por nós);
  // risquinho só faz sentido no que saiu daqui
  if (msg.direcao === 'in') return false;
  // marcada como "não enviada" mas o WhatsApp confirmou: ela saiu, sim
  const corrigeFalha = msg.status === 'erro' && ['enviado', 'entregue', 'lido'].includes(novo);
  if (!corrigeFalha && PESO_STATUS[novo] <= PESO_STATUS[msg.status || 'pendente']) return false;
  await sb(e, `atend_mensagens?id=eq.${msg.id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { status: novo, status_em: new Date().toISOString(), ...(corrigeFalha ? { erro: null } : {}) },
  });
  return true;
}

const ACK_ESPERA_MS = 4000;
async function tratarAckMensagem(e, body) {
  // o payload varia: pode vir um objeto, um array de updates ou um objeto com
  // a lista dentro de `updates`/`messages`
  const bruto = body.data || body.message || body;
  const itens = Array.isArray(bruto) ? bruto
    : Array.isArray(bruto?.updates) ? bruto.updates
    : Array.isArray(bruto?.messages) ? bruto.messages
    : [bruto];

  // o mesmo lote pode trazer "entregue" e "lido" da mesma mensagem: fica só o
  // mais avançado, para não gastar duas idas ao banco e não depender da ordem
  const melhor = new Map(), deFora = new Set();   // deFora: grupo, status ou mensagem do cliente (não vale esperar)
  for (const d of itens) {
    const waId = idDoAck(d);
    const novo = normalizarAck(statusDoAck(d));
    if (!waId || !novo) continue;
    if (/@g\.us|broadcast|@newsletter/.test(String((d.key && d.key.remoteJid) || d.remoteJid || '')) || (d.key ? d.key.fromMe : d.fromMe) === false) deFora.add(waId);
    const atual = melhor.get(waId);
    if (!atual || PESO_STATUS[novo] > PESO_STATUS[atual]) melhor.set(waId, novo);
  }

  let aplicados = 0;
  const cedo = [];
  for (const [waId, novo] of melhor) {
    const r = await aplicarStatus(e, waId, novo);
    if (r) aplicados++;
    else if (r === null && novo !== 'enviado' && !deFora.has(waId)) cedo.push([waId, novo]);
  }
  // O celular do cliente às vezes confirma antes de a mensagem estar gravada aqui (o
  // boleto e o QR só entram depois de guardar a cópia). A confirmação era perdida e
  // a mensagem ficava em "enviado" para sempre. Uma segunda tentativa resolve.
  if (cedo.length) {
    await new Promise(r => setTimeout(r, ACK_ESPERA_MS));
    for (const [waId, novo] of cedo) if (await aplicarStatus(e, waId, novo)) aplicados++;
  }
  return { ok: true, acks: aplicados, vistos: melhor.size };
}

// ============================================================================
// REAÇÃO COM EMOJI
// ----------------------------------------------------------------------------
// Vira uma mensagem própria do tipo `reacao`, citando a mensagem reagida — o
// painel já sabe desenhar citação, então a reação aparece amarrada ao que ela
// responde em vez de solta no meio da conversa.
// Reação NÃO é uma demanda nova: não conta como não lida, não reabre conversa
// resolvida e não aciona o bot. É só um sinal de que a pessoa viu e reagiu.
// ============================================================================
async function tratarReacao(e, { fone, waId, emoji, alvoWaId }) {
  if (!alvoWaId) return { ok: true, ignorado: 'reação sem mensagem alvo' };

  const conversa = await conversaPorFone(e, fone, 'id,contato_fone');
  if (!conversa) return { ok: true, ignorado: 'reação sem conversa' };

  const alvo = await sbUm(e,
    `atend_mensagens?wa_id=eq.${encodeURIComponent(alvoWaId)}&conversa_id=eq.${conversa.id}` +
    `&select=id,conteudo,direcao&limit=1`);
  if (!alvo) return { ok: true, ignorado: 'mensagem reagida não está no histórico' };

  // texto vazio = o cliente REMOVEU a reação; some do painel também. Fica
  // marcada como removida em vez de apagada: a marca chega aos painéis abertos
  // pelo tempo real (apagar não chegava, e o selo ficava lá até recarregar)
  const tirarAnteriores = () => sb(e,
    `atend_mensagens?conversa_id=eq.${conversa.id}&tipo=eq.reacao&direcao=eq.in&responde_a=eq.${alvo.id}&excluido_em=is.null`,
    { method: 'PATCH', prefer: 'return=minimal', body: { excluido_em: new Date().toISOString() } });
  if (!emoji) {
    await tirarAnteriores();
    return { ok: true, reacao: 'removida' };
  }

  if (waId) {
    const jaTem = await sbUm(e, `atend_mensagens?wa_id=eq.${encodeURIComponent(waId)}&select=id&limit=1`);
    if (jaTem) return { ok: true, ignorado: 'duplicada' };
  }

  // uma reação por mensagem: trocar o emoji substitui, não empilha
  await tirarAnteriores();

  await sb(e, 'atend_mensagens', {
    method: 'POST', prefer: 'return=minimal',
    body: {
      conversa_id: conversa.id, direcao: 'in', tipo: 'reacao',
      conteudo: emoji.slice(0, 16), wa_id: waId,
      responde_a: alvo.id,
      quote_texto: String(alvo.conteudo || '').slice(0, 200),
      quote_direcao: alvo.direcao,
    },
  });

  await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { ultima_msg: `Reagiu com ${emoji}`.slice(0, 200), ultima_msg_em: new Date().toISOString() },
  });

  return { ok: true, reacao: emoji };
}

/* Quanto tempo o WhatsApp permite editar uma mensagem já enviada. Não é
   escolha nossa: passados 15 minutos ele recusa a edição, e o painel tem de
   saber disso ANTES de deixar o atendente reescrever um texto que não vai
   chegar a lugar nenhum. */
const EDICAO_JANELA_MS = 15 * 60 * 1000;

/* ═══════════ EDIÇÃO DE MENSAGEM VINDA DO WHATSAPP ═══════════════════════════
   Quando alguém edita uma mensagem, o WhatsApp não manda uma mensagem nova:
   manda um `protocolMessage` do tipo MESSAGE_EDIT apontando para a chave da
   original, com o texto que passou a valer.

   Isso vale para o cliente e para nós — editar pelo celular da empresa também
   chega por aqui. Sem tratar, o painel ficaria mostrando o texto velho de uma
   mensagem que já mudou no celular do cliente, e o atendente responderia a um
   valor ou endereço que não existe mais. É um erro calado, do pior tipo.

   O formato varia entre versões da Evolution (o protocolMessage às vezes vem
   dentro de `editedMessage`), então procuramos nos dois lugares. */
/* Localização que o cliente manda pelo WhatsApp ("Enviar localização").
   O WhatsApp manda as coordenadas no próprio corpo da mensagem — não há
   arquivo para baixar. Antes só o rótulo "📍 Localização" era gravado e as
   coordenadas se perdiam; para uma instalação na zona rural, eram justamente
   a informação que importava. A "localização em tempo real" vem como
   liveLocationMessage: guardamos a posição do momento em que ela chegou. */
function localizacaoDaMensagem(msg) {
  const l = msg && (msg.locationMessage || msg.liveLocationMessage);
  if (!l) return null;
  const lat = Number(l.degreesLatitude), lng = Number(l.degreesLongitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;      // GPS sem sinal manda 0,0
  const txt = (v, max) => { const t = String(v ?? '').trim(); return t ? t.slice(0, max) : null; };
  const url = txt(l.url, 300);
  return {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    nome: txt(l.name, 200),
    endereco: txt(l.address, 300),
    url: url && /^https?:\/\//i.test(url) ? url : null,
    comentario: txt(l.comment || l.caption, 500),
    ao_vivo: !!msg.liveLocationMessage,
    precisao_m: Number.isFinite(Number(l.accuracyInMeters)) && Number(l.accuracyInMeters) > 0 ? Number(l.accuracyInMeters) : null,
  };
}

const ROTULO_MIDIA = { imagem: '📷 Imagem', audio: '🎤 Áudio', video: '🎬 Vídeo', documento: '📎 Documento' };

function rotuloLocalizacao(loc) {
  const base = loc && loc.ao_vivo ? '📍 Localização em tempo real' : '📍 Localização';
  const qual = loc && (loc.nome || loc.endereco);
  return qual ? `${base} — ${qual}` : base;
}

/* Recupera da Evolution as coordenadas de uma localização que já tinha
   chegado (as de antes desta correção foram gravadas sem elas). Procura pelo
   id da mensagem e, se a versão da Evolution não filtrar por id, varre o
   histórico do contato. */
async function localizacaoNaEvolution(e, waId, fone) {
  if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) throw new Error('Evolution não configurada.');
  const jid = jidWa(fone);
  const tentativas = [
    { where: { key: { id: waId } } },
    { where: { key: { remoteJid: jid } }, page: 1, offset: 300 },
    { where: { remoteJid: jid }, limit: 300 },
  ];
  let ultimoErro = null;
  for (const corpo of tentativas) {
    let dados;
    try {
      const r = await fetchComPrazo(`${e.EVO_URL}/chat/findMessages/${e.EVO_INST}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
        body: JSON.stringify(corpo),
      }, 15000);
      if (!r.ok) { ultimoErro = `Evolution ${r.status}`; continue; }
      dados = await r.json().catch(() => null);
    } catch (err) { ultimoErro = String(err.message).slice(0, 120); continue; }
    let achou = null;
    const varrer = (o, prof = 0) => {
      if (achou || !o || prof > 7 || typeof o !== 'object') return;
      if (Array.isArray(o)) { for (const x of o) varrer(x, prof + 1); return; }
      if (o.key && o.key.id === waId && o.message) { achou = localizacaoDaMensagem(o.message); if (achou) return; }
      for (const v of Object.values(o)) varrer(v, prof + 1);
    };
    varrer(dados);
    if (achou) return achou;
  }
  if (ultimoErro) throw new Error(ultimoErro);
  return null;
}

function edicaoDaMensagem(d) {
  const msg = d?.message || {};
  const pm = msg.protocolMessage
          || msg.editedMessage?.message?.protocolMessage
          || d?.protocolMessage
          || null;
  if (!pm) return null;
  const tipo = String(pm.type ?? '');
  if (tipo !== 'MESSAGE_EDIT' && tipo !== '14') return null;
  const novo = pm.editedMessage || {};
  const texto = String(
    novo.conversation || novo.extendedTextMessage?.text || ''
  ).trim();
  const alvo = pm.key?.id || null;
  if (!alvo || !texto) return null;
  return { alvo, texto };
}

async function tratarEdicaoRecebida(e, ed) {
  const m = await sbUm(e,
    `atend_mensagens?wa_id=eq.${encodeURIComponent(ed.alvo)}` +
    `&select=id,conversa_id,conteudo,conteudo_original,excluido_em&limit=1`);
  if (!m) return { ok: true, ignorado: 'edição de mensagem que não temos' };
  // mensagem apagada não volta a ter texto por causa de uma edição atrasada
  if (m.excluido_em) return { ok: true, ignorado: 'mensagem apagada' };
  if (String(m.conteudo || '') === ed.texto) return { ok: true, ignorado: 'edição já aplicada' };

  const antes = String(m.conteudo || '');
  await sb(e, `atend_mensagens?id=eq.${m.id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: {
      conteudo: ed.texto,
      editado_em: new Date().toISOString(),
      // só na primeira edição: guardar a versão anterior de novo apagaria o
      // texto que foi realmente enviado lá atrás
      ...(m.conteudo_original ? {} : { conteudo_original: antes }),
    },
  });
  // a prévia da lista guarda uma cópia do texto
  const conv = await sbUm(e, `atend_conversas?id=eq.${m.conversa_id}&select=id,ultima_msg`);
  if (conv && String(conv.ultima_msg || '') === antes.slice(0, 200)) {
    await sb(e, `atend_conversas?id=eq.${conv.id}`, {
      method: 'PATCH', prefer: 'return=minimal', body: { ultima_msg: ed.texto.slice(0, 200) },
    });
  }
  return { ok: true, editada: m.id };
}

/* ═══════════ CONTRATO ESPERANDO ASSINATURA ══════════════════════════════════
   Quando o link de assinatura é gerado e o cliente não assina, o contrato fica
   parado sem que ninguém veja: a assinatura só aparecia DENTRO da conversa, e
   só depois de abri-la. Quem cobra é o atendente — e ele precisa saber disso
   ao bater o olho na lista, não depois de abrir uma por uma.

   Uma consulta para a lista inteira, não uma por conversa. O link expirado
   entra também: continua sendo um contrato não assinado, e é ainda mais
   urgente, porque agora precisa ser reenviado.

   Falha aqui não derruba a lista de conversas: sem a marca o painel volta a
   ser o que era, com a lista inteira; sem a lista não há atendimento. */
// ============================================================================
// ASSINATURA CONCLUÍDA → aviso à equipe e ao cliente
// ----------------------------------------------------------------------------
// Quando o cliente assinava (link do WhatsApp ou MoviApp), a assinatura era
// gravada e mais nada: ninguém na equipe ficava sabendo, e o cliente ficava sem
// a via dele. Agora, na conversa mais recente do cliente no MoviTalk:
//   1. uma linha do sistema "✍️ Contrato assinado pelo cliente…" — a conversa
//      sobe na lista e ganha 1 não lida (uma vez só: aviso_equipe_em);
//   2. o cliente recebe pelo WhatsApp a confirmação e a via assinada em PDF
//      (aviso_enviado_em). O PDF na conversa aponta para o mesmo arquivo do R2.
// Um lote é reservado antes do envio (aviso_reservado_em): a chamada da própria
// assinatura e a do monitor do WhatsApp nunca avisam o mesmo lote duas vezes.
// Falhou o WhatsApp: a reserva cai e o monitor tenta de novo, até 5 vezes, só
// para assinaturas dos últimos 2 dias. Assinatura marcada pela equipe (gov.br,
// papel) não gera aviso.
// ============================================================================
export const AVISO_ASSINATURA_TENTATIVAS = 5;
const AVISO_RESERVA_MS = 3 * 60e3;
const ORIGEM_ASSINATURA = { link_whatsapp: 'pelo link do WhatsApp', moviapp: 'pelo MoviApp' };
function primeiroNomeCliente(...nomes) {
  const n = nomes.map(x => String(x || '').trim()).find(Boolean) || '';
  const p = n.split(/\s+/)[0] || '';
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
}
function nomeArquivoAssinado(nome) {
  const base = String(nome || 'documento').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'documento';
  return base + '_assinado.pdf';
}
async function r2Ler(e, chave) {
  const { cli, base } = r2Cliente(e);
  const r = await cli.fetch(`${base}/${chave}`, { method: 'GET' });
  if (!r.ok) throw new Error(`não achei a via assinada no armazenamento (R2 ${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}
export function textoAvisoAssinatura({ primeiro, docs, codigo }) {
  const lista = docs.map(d => `• ${d.documento_nome || 'Documento'}`).join('\n');
  const varios = docs.length > 1;
  return `✅ *Assinatura recebida!*\n\n${primeiro ? `Obrigado, ${primeiro}! ` : 'Obrigado! '}Recebemos a sua assinatura ${varios ? 'dos documentos' : 'do documento'}:\n${lista}`
    + `${codigo ? `\n\nCódigo de verificação: *${codigo}*` : ''}\n\n${varios ? 'Seguem as suas vias assinadas' : 'Segue a sua via assinada'}. Guarde para consultar quando quiser. 💚`;
}
async function avisarUmaAssinatura(e, l, agora) {
  const origem = (l.dados_confirmados && l.dados_confirmados.origem) || null;
  const [cli, docs] = await Promise.all([
    sbUm(e, `clientes?id=eq.${Number(l.cliente_id)}&select=ixc_id,nome,razao,nome_social`),
    sb(e, `contratos_assinatura?lote_id=eq.${Number(l.id)}&select=id,documento_nome,documento_assinado_url&order=id.asc`),
  ]);
  const ixc = cli && cli.ixc_id ? String(cli.ixc_id) : '';
  const conversa = ixc ? await sbUm(e, `atend_conversas?cliente_ixc_id=eq.${encodeURIComponent(ixc)}&deleted_at=is.null`
    + '&select=id,contato_fone,contato_nome,nao_lidas&order=ultima_msg_em.desc.nullslast&limit=1') : null;
  if (!conversa) return { conversa: null, enviado: false, motivo: 'cliente sem conversa no MoviTalk' };
  const lista = (docs || []);
  const nomes = lista.map(d => d.documento_nome || 'Documento').join(', ') || 'contrato';
  const quando = new Date(l.assinado_em || agora).toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  // 1) a equipe: linha do sistema na conversa, uma vez só
  if (!l.aviso_equipe_em) {
    const txt = `✍️ Contrato assinado pelo cliente: ${nomes} · ${quando} · ${ORIGEM_ASSINATURA[origem] || 'pelo sistema de assinatura'}`
      + (l.codigo_verificacao ? ` · código ${l.codigo_verificacao}` : '');
    await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
      body: { conversa_id: conversa.id, direcao: 'sys', origem: 'assinatura', autor_nome: 'Assinatura', conteudo: txt } });
    await sb(e, `atend_conversas?id=eq.${conversa.id}`, { method: 'PATCH', prefer: 'return=minimal',
      body: { ultima_msg: ('✍️ Contrato assinado: ' + nomes).slice(0, 200), ultima_msg_em: agora.toISOString(), nao_lidas: (Number(conversa.nao_lidas) || 0) + 1 } });
    await sb(e, `assinatura_lotes?id=eq.${Number(l.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { aviso_equipe_em: agora.toISOString() } });
  }

  // 2) o cliente: confirmação + via(s) assinada(s) pelo WhatsApp
  const fone = conversa.contato_fone;
  if (!fone) throw new Error('a conversa do cliente não tem telefone');
  const texto = textoAvisoAssinatura({ primeiro: primeiroNomeCliente(cli && cli.nome_social, cli && cli.nome, cli && cli.razao, conversa.contato_nome), docs: lista, codigo: l.codigo_verificacao });
  const r1 = await waEnviar(e, fone, texto);
  await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
    body: { conversa_id: conversa.id, direcao: 'bot', origem: 'assinatura', tipo: 'texto', conteudo: texto, wa_id: idDaEvolution(r1), status: 'enviado' } });
  let pdfs = 0;
  for (const d of lista) {
    if (!d.documento_assinado_url) continue;
    const bytes = await r2Ler(e, d.documento_assinado_url);
    const leg = `${d.documento_nome || 'Documento'} (assinado)`;
    await new Promise(r => setTimeout(r, 700));
    const r2 = await waEnviarMidia(e, fone, { base64: bytes.toString('base64'), tipo: 'document', mimetype: 'application/pdf',
      nomeArquivo: nomeArquivoAssinado(d.documento_nome), legenda: leg });
    await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
      body: { conversa_id: conversa.id, direcao: 'bot', origem: 'assinatura', tipo: 'documento', conteudo: leg,
        wa_id: idDaEvolution(r2), status: 'enviado', midia_url: R2_PREFIXO + d.documento_assinado_url } });
    pdfs++;
  }
  return { conversa: conversa.id, enviado: true, pdfs };
}
/* loteId: avisa só esse (chamada logo depois da assinatura). Sem loteId: as
   assinaturas recentes que ainda não foram avisadas (monitor do WhatsApp). */
export async function avisarAssinaturas({ loteId = null, limite = 3, agora = new Date() } = {}) {
  const e = env();
  if (!e.SRV) return [];
  const ts = agora.toISOString();
  const desde = new Date(agora.getTime() - 2 * 864e5).toISOString();
  const livre = new Date(agora.getTime() - AVISO_RESERVA_MS).toISOString();
  const filtro = loteId ? `id=eq.${Number(loteId)}` : `assinado_em=gte.${encodeURIComponent(desde)}&aviso_tentativas=lt.${AVISO_ASSINATURA_TENTATIVAS}`;
  const lotes = await sb(e, `assinatura_lotes?status=eq.assinado&aviso_enviado_em=is.null&${filtro}`
    + `&select=id,cliente_id,assinado_em,codigo_verificacao,dados_confirmados,aviso_equipe_em,aviso_tentativas&order=assinado_em.asc&limit=${loteId ? 1 : Math.max(1, Math.min(10, limite))}`) || [];
  const feitos = [];
  for (const l of lotes) {
    if (l.dados_confirmados && l.dados_confirmados.origem === 'externa') {
      await sb(e, `assinatura_lotes?id=eq.${l.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { aviso_enviado_em: ts, aviso_erro: 'marcada pela equipe: sem aviso' } });
      continue;
    }
    // reserva: só quem conseguir marcar o lote segue
    const res = await sb(e, `assinatura_lotes?id=eq.${l.id}&aviso_enviado_em=is.null&or=(aviso_reservado_em.is.null,aviso_reservado_em.lt.${encodeURIComponent(livre)})`,
      { method: 'PATCH', prefer: 'return=representation', body: { aviso_reservado_em: ts } });
    if (!Array.isArray(res) || !res.length) continue;
    try {
      const r = await avisarUmaAssinatura(e, l, agora);
      await sb(e, `assinatura_lotes?id=eq.${l.id}`, { method: 'PATCH', prefer: 'return=minimal',
        body: { aviso_enviado_em: new Date().toISOString(), aviso_reservado_em: null, aviso_erro: r.enviado ? null : r.motivo || null } });
      feitos.push({ lote: l.id, ...r });
    } catch (err) {
      const tent = (Number(l.aviso_tentativas) || 0) + 1;
      const msg = String((err && err.message) || err).slice(0, 300);
      await sb(e, `assinatura_lotes?id=eq.${l.id}`, { method: 'PATCH', prefer: 'return=minimal',
        body: { aviso_reservado_em: null, aviso_tentativas: tent, aviso_erro: msg } }).catch(() => {});
      // última tentativa: a equipe fica sabendo que a via não foi ao cliente
      if (tent >= AVISO_ASSINATURA_TENTATIVAS) {
        try {
          const cli = await sbUm(e, `clientes?id=eq.${Number(l.cliente_id)}&select=ixc_id`);
          const conv = cli && cli.ixc_id ? await sbUm(e, `atend_conversas?cliente_ixc_id=eq.${encodeURIComponent(String(cli.ixc_id))}&deleted_at=is.null&select=id&order=ultima_msg_em.desc.nullslast&limit=1`) : null;
          if (conv) await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: conv.id, direcao: 'sys', origem: 'assinatura', autor_nome: 'Assinatura', conteudo: `⚠️ Não consegui mandar ao cliente a via assinada pelo WhatsApp (${msg.slice(0, 120)}). Envie pelo painel de assinaturas da conversa.` } });
        } catch { /* só aviso */ }
      }
      feitos.push({ lote: l.id, erro: msg });
    }
  }
  return feitos;
}

async function marcarAssinaturaPendente(e, conversas) {
  const comCliente = (conversas || []).filter(c => c && c.cliente_ixc_id);
  if (!comCliente.length) return conversas;
  let lotes = [];
  try {
    lotes = await sb(e,
      'assinatura_lotes?status=eq.pendente&link_token=not.is.null' +
      '&select=id,clientes(ixc_id)&limit=500');
  } catch (err) {
    console.error('[atendimento] assinaturas pendentes:', err.message);
    return conversas;
  }
  const esperando = new Set(
    (lotes || []).map(l => String(l.clientes?.ixc_id ?? '')).filter(Boolean));
  if (!esperando.size) return conversas;
  for (const c of comCliente) {
    if (esperando.has(String(c.cliente_ixc_id))) c.asn_pendente = true;
  }
  return conversas;
}

// ============================================================================
// WEBHOOK — mensagem recebida da Evolution API
// ============================================================================
/* ═══════════ UMA RESPOSTA DE CADA VEZ, POR NÚMERO ═════════════════════════

   O cliente manda "Oi" e, meio segundo depois, "Bom dia". Cada mensagem chega
   num webhook próprio e a Vercel executa os dois EM PARALELO. Os dois leem
   "este número não tem sessão", os dois rodam o fluxo desde o início, e o
   cliente recebe a saudação e o menu DUAS VEZES — com ids diferentes no
   WhatsApp, porque são dois envios mesmo, não um eco.

   Aconteceu hoje às 10:35 na conversa 260: "Oi" às 13:35:51.885 e "Bomdia" às
   13:35:52.427; saudação às 13:35:54.6 e 13:35:55.1; menu às 13:35:56.0 e
   13:35:56.6.

   A trava é a mesma ideia do resto do sistema: reivindicar antes de agir. A
   chave primária é o telefone — quem consegue inserir a linha está respondendo
   aquele número, quem não consegue espera a vez.

   Se a espera estourar, segue SEM a trava: responder duas vezes é ruim, não
   responder é pior. */
const BOT_TRAVA_MS = 45000;          // acima disso, a trava é de invocação morta
const BOT_TRAVA_ESPERA_MS = 12000;   // quanto a segunda mensagem espera a vez
const BOT_TRAVA_PAUSA_MS = 350;

async function travarBot(e, fone) {
  const ate = Date.now() + BOT_TRAVA_ESPERA_MS;
  for (let tentativa = 0; tentativa < 40; tentativa++) {
    try {
      await sb(e, 'atend_bot_trava', {
        method: 'POST', prefer: 'return=minimal', body: { contato_fone: fone },
      });
      return true;
    } catch {
      // 409: outra invocação está respondendo este número agora
      const dono = await sbUm(e,
        `atend_bot_trava?contato_fone=eq.${encodeURIComponent(fone)}&select=criado_em`).catch(() => null);
      if (!dono) continue;                       // acabou de soltar: tenta de novo
      // dono que morreu no meio (timeout, deploy) não pode prender o número
      // para sempre: passado o prazo, a trava é roubada
      if (Date.now() - new Date(dono.criado_em).getTime() > BOT_TRAVA_MS) {
        await sb(e, `atend_bot_trava?contato_fone=eq.${encodeURIComponent(fone)}`,
          { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
        continue;
      }
      if (Date.now() > ate) return false;
      await new Promise(r => setTimeout(r, BOT_TRAVA_PAUSA_MS));
    }
  }
  return false;
}

async function destravarBot(e, fone) {
  await sb(e, `atend_bot_trava?contato_fone=eq.${encodeURIComponent(fone)}`,
    { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
}

/* A segunda mensagem da rajada já foi respondida?

   Com a trava, ela só chega aqui DEPOIS que a primeira terminou. Se o bot já
   falou alguma coisa depois que ela chegou, ela fazia parte da mesma rajada e
   já foi atendida — repetir o menu (ou responder "não entendi essa opção" a um
   "bom dia") é pior do que ficar quieto.

   O corte é o instante em que a mensagem ENTROU, não o relógio de agora: o que
   o cliente escrever depois de ver o menu é sempre processado. */
async function jaRespondidoDepois(e, conversaId, quando) {
  if (!quando) return false;
  const r = await sb(e,
    `atend_mensagens?conversa_id=eq.${conversaId}&direcao=in.(bot,out)` +
    `&created_at=gt.${encodeURIComponent(quando)}&select=id&limit=1`).catch(() => null);
  return Array.isArray(r) && r.length > 0;
}

/* Porta de entrada do webhook: pega a trava do número e passa adiante.

   ACK de entrega/leitura e edição não disputam nada — não respondem ao
   cliente — então passam direto: travar ali só somaria espera. */
async function tratarWebhook(e, body) {
  const evento = String(body.event || body.type || '').toLowerCase();
  const ehMensagemNova = !evento || evento.includes('messages.upsert') || evento.includes('messages_upsert');
  const d = body.data || body.message || body;
  const fone = foneDoAviso(d);

  if (!fone || !ehMensagemNova) return await tratarWebhookInterno(e, body);

  const travou = await travarBot(e, fone);
  try {
    return await tratarWebhookInterno(e, body);
  } finally {
    if (travou) await destravarBot(e, fone);
  }
}

async function tratarWebhookInterno(e, body) {
  const evento = String(body.event || body.type || '').toLowerCase();

  // ACK do WhatsApp: entregue / lido. Chega como messages.update, que antes
  // era descartado pelo filtro abaixo — é o que alimenta os risquinhos.
  if (evento.includes('messages.update') || evento.includes('messages_update')) {
    // a edição pode chegar como update ou como upsert, conforme a versão da
    // Evolution: procuramos nos dois em vez de apostar numa
    const bruto = body.data || body.message || body;
    for (const d of (Array.isArray(bruto) ? bruto : [bruto])) {
      const ed = edicaoDaMensagem(d);
      if (ed) return await tratarEdicaoRecebida(e, ed);
    }
    return await tratarAckMensagem(e, body);
  }

  if (evento.includes('send.message') || evento.includes('send_message')) {
    return await confirmarEcoProprio(e, body);
  }
  if (evento && !evento.includes('messages.upsert') && !evento.includes('messages_upsert')) {
    return { ok: true, ignorado: `evento ${evento}` };
  }

  const d = body.data || body.message || body;
  const key = d.key || {};
  // mensagem que chegou com o sistema fora do ar (ver mensagens.recuperar): entra
  // com o horário original, vai para a fila humana e NADA fala com o cliente
  const recuperacao = body.recuperacao === true;
  const quandoOriginal = recuperacao ? horaDaMensagemWa(d) : null;

  // edição chega antes do filtro de "mensagem própria": editar pelo celular da
  // empresa também precisa aparecer aqui
  const edicao = edicaoDaMensagem(d);
  if (edicao) return await tratarEdicaoRecebida(e, edicao);

  // eco do que saiu daqui: confirma a mensagem que ficou "enviando"
  if (key.fromMe) return await confirmarEcoProprio(e, body);

  const fone = foneDoAviso(d);
  if (!fone || String(key.remoteJid || '').includes('@g.us')) {
    return { ok: true, ignorado: 'grupo ou remetente inválido' };
  }

  // ---- contato bloqueado (spam) ------------------------------------------
  // Antes de tudo que abre card, acorda o bot, toca bipe ou responde: a
  // mensagem nem é guardada, só conta a tentativa para a lista de bloqueados.
  const bloqueio = await contatoBloqueado(e, fone);
  if (bloqueio) {
    await registrarTentativaBloqueada(e, bloqueio, abrirMensagem(d.message).msg);
    return { ok: true, ignorado: 'contato bloqueado' };
  }

  // sem o envelope (mensagem temporária, visualização única…): ver _wa_conteudo.js
  const { msg, umaVez, caminho } = abrirMensagem(d.message);
  // aviso interno do WhatsApp (fixou uma mensagem, trocou a chave da conversa):
  // não é mensagem de ninguém. Antes reabria a conversa com um balão em branco
  if (ehAvisoTecnico(msg)) return { ok: true, ignorado: 'aviso interno do WhatsApp' };
  // o cliente corrigiu uma mensagem: vale como a edição de sempre (muda o balão
  // dela). Se não abrir, segue adiante e entra um balão dizendo que ele corrigiu
  const trancada = edicaoTrancada(msg);
  const correcao = trancada && await abrirCorrecao(e, d, trancada);
  if (correcao) return await tratarEdicaoRecebida(e, correcao);
  if (await jaTemAFoto(e, d.message)) return { ok: true, ignorado: 'versão em alta de uma foto que já está na conversa' };

  // ---- reação com emoji ------------------------------------------------
  // Chega como messages.upsert normal, mas com reactionMessage no lugar do
  // texto. Antes caía no fluxo comum com conteúdo vazio: não aparecia na
  // conversa e ainda cutucava o bot com uma mensagem em branco.
  if (msg.reactionMessage) {
    return await tratarReacao(e, {
      fone,
      waId: key.id || null,
      emoji: String(msg.reactionMessage.text || '').trim(),
      alvoWaId: msg.reactionMessage.key?.id || null,
    });
  }

  let texto = textoDoCliente(msg) || String(d.text || '').trim();
  const tipo = tipoDaMensagem(msg);
  const local = localizacaoDaMensagem(msg);
  // contato, enquete, mensagem com botões, visualização única…: vai escrito no
  // balão o que chegou. É só para quem atende — o robô não responde a isso
  const outro = tipo === 'texto' && !texto ? descreverMensagem(msg, umaVez, d.messageType) : null;
  if (outro && outro.tipo === 'desconhecida') await marcarEvento(e, `mensagem sem tradução: ${outro.nome}`);

  // dedupe por wa_id
  const waId = key.id || null;
  if (waId) {
    const jaTem = await sbUm(e, `atend_mensagens?wa_id=eq.${encodeURIComponent(waId)}&select=id&limit=1`);
    if (jaTem) return { ok: true, ignorado: 'duplicada' };
  }

  // ---- resposta do dono a um alerta do MONITOR DE CTO (MoviFiber) ----
  // Vem antes da conversa de propósito: "1" do dono é comando, não atendimento,
  // e não pode abrir card no Kanban nem rodar o menu do bot.
  // (recuperada horas depois não vale como comando: o alerta já passou)
  if (tipo === 'texto' && texto && !recuperacao) {
    try {
      const citado = msg.extendedTextMessage?.contextInfo?.stanzaId || null;
      const mon = await respostaMonitorCto(e, { fone, texto, waId, citado });
      if (mon) return { ok: true, monitor_cto: mon };
    } catch (err) {
      console.error('[monitor-cto] resposta:', err.message);
    }
  }

  // acha ou cria a conversa. Uma por telefone, para sempre — igual ao Evotrix:
  // se já resolveu antes, REABRE a mesma conversa e mantém todo o histórico.
  // Nunca cria um card novo pra quem já é conhecido pelo número.
  let conversa = await conversaPorFone(e, fone);
  if (!conversa && !semTelefone(fone)) conversa = await conversaDoIdentificador(e, fone);
  // setor e dono que a conversa tinha antes de ser reaberta por esta mensagem
  let atendimentoAnterior = null;
  // o número de quem escreveu passa a ser o número da conversa
  if (conversa) conversa = await adotarFoneDoWhatsApp(e, conversa, fone);

  if (!conversa) {
    conversa = await sbUm(e, 'atend_conversas', {
      method: 'POST',
      body: {
        contato_fone: fone,
        // sem o nome, a Evolution repete ali o próprio identificador
        contato_nome: semTelefone(fone) && !/\D/.test(String(d.pushName || '')) ? 'Contato sem telefone' : (d.pushName || body.pushName || fone),
        coluna: 'novos',
        ultima_msg: texto.slice(0, 200),
        ultima_msg_em: quandoOriginal || new Date().toISOString(),
        nao_lidas: 1,
      },
    });
  } else if (conversa.coluna === 'resolvidos') {
    // reabre: volta pra fila, sem perder tags/notas/histórico.
    // rating volta a null porque começa um atendimento NOVO — a nota antiga já
    // está preservada em atend_avaliacoes e não deve bloquear a próxima pesquisa
    /* Atendimento novo começa SEM setor e sem dono. O setor e o atendente do
       atendimento anterior ficavam grudados na conversa: um comprovante
       mandado meses depois de um atendimento no Suporte reabria já "no
       Suporte" — e uma imagem sem legenda nem passa pelo menu, então ninguém
       corrigia. Quem define o setor agora é o menu do bot ou quem assumir.
       Se a mensagem for só a nota da pesquisa, o atendimento anterior é
       devolvido mais abaixo (a nota é dele). */
    atendimentoAnterior = {
      setor: conversa.setor || null, atendente_id: conversa.atendente_id || null,
      assumido_em: conversa.assumido_em || null, assumido_por: conversa.assumido_por || null,
    };
    const reabre = {
      coluna: 'novos', bot_ativo: true, rating: null,
      setor: null, atendente_id: null, assumido_em: null, assumido_por: null,
    };
    await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: reabre,
    });
    Object.assign(conversa, reabre);
  } else if (conversa.coluna === 'aguardando') {
    // O cliente voltou: devolve para "Em atendimento" com o MESMO atendente.
    // Sem isto a conversa ficava presa em "Aguardando cliente" mesmo com
    // resposta nova — a coluna virava um buraco de onde nada saía sozinho.
    const cfgRow = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
    const retomar = !cfgRow || cfgRow.dados?.retomar_ativo !== false;
    if (retomar && conversa.assumido_por) {
      await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: {
          coluna: 'atendimento', bot_ativo: false,
          aguardando_desde: null, aviso_inatividade_em: null,
        },
      });
      conversa.coluna = 'atendimento';
      conversa.bot_ativo = false;
    } else {
      // ninguém tinha assumido: entra na fila para quem estiver livre pegar
      await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: {
          coluna: 'fila', fila_desde: new Date().toISOString(),
          aguardando_desde: null, aviso_inatividade_em: null,
        },
      });
      conversa.coluna = 'fila';
    }
  }

  // anexo (comprovante, foto do equipamento, PDF): baixa e guarda
  let caminhoMidia = null, arqMidia = null;
  // localização não tem arquivo: as coordenadas vêm no corpo da mensagem
  if (tipo !== 'texto' && tipo !== 'localizacao' && waId) {
    try {
      arqMidia = await baixarMidia(e, waId, precisaMandarAberta(caminho) ? msg : null);
      caminhoMidia = await guardarMidia(e, conversa.id, waId, arqMidia);
    } catch (err) {
      console.error('[atendimento] falha ao guardar mídia:', err.message);
      await logFluxo(e, { conversa_id: conversa.id, contato_fone: fone, erro: 'midia: ' + err.message });
    }
  }

  // áudio do cliente vira texto: aparece escrito no balão e o bot entende.
  // Falha aqui não pode custar a mensagem: ela entra como antes, sem o texto,
  // e o atendente ainda pode pedir a transcrição pelo painel.
  let transcricao = null;
  if (tipo === 'audio' && arqMidia && e.GROQ && await transcricaoLigada(e)) {
    const segundos = Number(msg.audioMessage?.seconds) || 0;
    if (segundos <= AUDIO_TRANSCREVER_MAX_S) {
      try {
        const t = await groqTranscrever({ audio: arqMidia.base64, mimetype: arqMidia.mimetype, chave: e.GROQ, prazoMs: AUDIO_TRANSCREVER_PRAZO_MS });
        transcricao = t.texto;          // '' = áudio sem fala reconhecível
      } catch (err) {
        console.error('[transcricao]', err.message);
        await logFluxo(e, { conversa_id: conversa.id, contato_fone: fone, erro: 'transcricao: ' + err.message });
      }
    }
  }

  // grava a mensagem recebida
  const rotulo = outro ? outro.texto : tipo === 'localizacao' ? rotuloLocalizacao(local) : ROTULO_MIDIA[tipo] || '';
  // guarda o instante em que ela ENTROU (relógio do banco, o mesmo que carimba
  // as respostas): é o corte que separa a rajada do que veio depois do menu
  const linhaMsg = {
    conversa_id: conversa.id, direcao: 'in',
    conteudo: texto || rotulo, tipo, wa_id: waId, midia_url: caminhoMidia,
    ...(quandoOriginal ? { created_at: quandoOriginal } : {}),
    ...(local ? { localizacao: local } : {}),
    ...(transcricao !== null ? { transcricao } : {}),
  };
  // banco sem a coluna da transcrição (código publicado antes da migração):
  // a mensagem do cliente entra assim mesmo, só sem o texto do áudio
  const gravada = await sb(e, 'atend_mensagens', { method: 'POST', body: linhaMsg }).catch(err => {
    if (!('transcricao' in linhaMsg) || !/transcricao/.test(err.message)) throw err;
    console.error('[transcricao] coluna ausente no banco — gravando sem o texto');
    const { transcricao: _, ...semTexto } = linhaMsg;
    return sb(e, 'atend_mensagens', { method: 'POST', body: semTexto });
  });
  const chegouEm = (Array.isArray(gravada) ? gravada[0] : gravada)?.created_at || null;
  // recuperada não passa à frente de uma mensagem mais nova no card
  const ultimaEm = quandoOriginal || new Date().toISOString();
  const passaAFrente = !recuperacao || !conversa.ultima_msg_em || String(conversa.ultima_msg_em) <= ultimaEm;
  await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: {
      // com a transcrição, o card mostra o que o cliente disse, não só "Áudio"
      ...(passaAFrente ? { ultima_msg: (texto || (transcricao ? '🎤 ' + transcricao : outro ? resumoDoCard(rotulo) : rotulo)).slice(0, 200), ultima_msg_em: ultimaEm } : {}),
      nao_lidas: (conversa.nao_lidas || 0) + 1,
    },
  });

  // Recuperada: para aqui. Nada de robô, aviso de fila, instabilidade ou
  // pesquisa horas depois — a conversa vai para a fila humana (se não está com
  // um atendente) e quem atender responde.
  if (recuperacao) {
    if (conversa.bot_ativo !== false) {
      await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { coluna: 'fila', bot_ativo: false, fila_desde: new Date().toISOString() },
      });
    }
    return { ok: true, recuperada: true, conversa_id: conversa.id };
  }

  // daqui para baixo (instabilidade, pesquisa, fluxo) o áudio conta como o que
  // foi dito; "opção dois" falado vira o "2" que o menu espera
  if (!texto && transcricao) texto = respostaFalada(transcricao);

  /* Rajada: "Oi" e "Bom dia" com meio segundo entre um e outro.

     A trava fez esta segunda mensagem esperar a primeira terminar. Se o bot já
     respondeu alguma coisa depois que ela chegou, ela é parte da mesma rajada
     e já foi atendida: ela fica registrada na conversa, mas não roda o fluxo
     outra vez. O que o cliente escrever DEPOIS de ver o menu tem carimbo mais
     novo e segue o caminho normal. */
  if (await jaRespondidoDepois(e, conversa.id, chegouEm)) {
    return { ok: true, conversa_id: conversa.id, ignorado: 'rajada — já respondida' };
  }

  const sessao = await sbUm(e, `atend_sessoes?contato_fone=eq.${fone}&select=*&limit=1`);
  let sessaoValida = sessao && new Date(sessao.expira_em) > new Date() ? sessao : null;

  // ---- Instabilidade já conhecida na região deste cliente (marcada no MoviFiber) ----
  // Vem ANTES do fluxo de propósito: quem está numa queda que a operação já
  // conhece não deveria percorrer um menu inteiro para ouvir isso. Fica de fora
  // só quem está no meio da pesquisa de satisfação — ali a próxima mensagem que
  // interessa é a nota. Qualquer falha aqui é silenciosa: o atendimento normal
  // continua, um aviso que não saiu não pode derrubar a conversa.
  //
  // E vem ANTES do corte do "humano assumiu", de propósito. O aviso de queda
  // não é o bot conversando: é informação da operação, e justamente numa queda
  // grande a maioria das conversas já está com um atendente. Com o corte antes
  // daqui, o aviso parava de sair conforme a equipe ia assumindo os cards —
  // some exatamente quando mais precisa aparecer. Quem está com atendente
  // recebe o aviso e NADA mais muda: a conversa não é encerrada nem devolvida
  // ao bot (isso é decidido dentro de avisarInstabilidade).
  if (!(sessaoValida && sessaoValida.aguardando === 'rating_humano')) {
    try {
      const aviso = await avisarInstabilidade(e, { conversa, fone, texto });
      // `travou`: a região está fora e quem escreveu está nela. O bot para
      // aqui — nada de menu, fila ou aviso de intervalo por cima de uma queda.
      if (aviso && (aviso.encerrou || aviso.travou)) {
        return {
          ok: true, conversa_id: conversa.id,
          instabilidade: aviso.incidente.protocolo || aviso.incidente.id,
          travado: !!aviso.travou,
        };
      }
    } catch (err) {
      console.error('[atendimento] instabilidade:', err.message);
    }
  }

  /* Pediu para encerrar enquanto espera na fila (ninguém assumiu ainda) ou
     enquanto fala com o bot: encerra na hora. Na fila, o bot fica quieto — o
     "encerrar atendimento" ficava lá parado até alguém assumir só para fechar.
     Com um atendente já na conversa, quem encerra é ele. */
  if (texto && pedeEncerrar(texto) && !conversa.atendente_id
      && (conversa.coluna === 'fila' || conversa.coluna === 'novos')
      && !(sessaoValida && sessaoValida.aguardando === 'rating_humano')) {
    let despediu = false;
    try {
      const env = await waEnviar(e, fone, TEXTO_ENCERRAMENTO);
      despediu = true;
      await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal',
        body: { conversa_id: conversa.id, direcao: 'bot', conteudo: TEXTO_ENCERRAMENTO, wa_id: idDaEvolution(env), status: 'enviado' } });
    } catch (err) { console.error('[atendimento] encerrar a pedido:', err.message); }
    await notaEncerramento(e, conversa.id, '🙋 Atendimento finalizado a pedido do cliente',
      (conversa.coluna === 'fila' ? 'pediu na fila' : 'pediu ao bot')
      + (despediu ? ' · despedida enviada' : ' · ⚠ despedida não saiu'));
    await sb(e, `atend_conversas?id=eq.${conversa.id}`, { method: 'PATCH', prefer: 'return=minimal',
      body: { coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0, ultima_msg: TEXTO_ENCERRAMENTO.slice(0, 200), ultima_msg_em: new Date().toISOString() } });
    await sb(e, `atend_sessoes?contato_fone=eq.${fone}`, { method: 'DELETE', prefer: 'return=minimal' });
    return { ok: true, conversa_id: conversa.id, encerrado_a_pedido: true };
  }

  /* Na fila, ninguém assumiu ainda e o cliente escreve de novo ("oi, alguém
     aí?"): o bot ficava mudo e parecia travado. Responde que recebeu e que ele
     já está na fila — no máximo uma vez a cada 10 minutos, para não virar eco. */
  if (texto && conversa.coluna === 'fila' && !conversa.atendente_id && conversa.bot_ativo === false
      && !(sessaoValida && sessaoValida.aguardando === 'rating_humano')) {
    try { await avisarNaFila(e, { conversa, fone, texto }); }
    catch (err) { console.error('[atendimento] aviso na fila:', err.message); }
  }

  // humano assumiu → bot fica quieto
  if (conversa.bot_ativo === false) return { ok: true, bot: 'inativo', conversa_id: conversa.id };

  // Anexo sem legenda não tem o que interpretar: fica guardado e visível no
  // painel para o atendente abrir e decidir. O bot NÃO é desligado — se o
  // cliente voltar a escrever, o fluxo continua de onde parou.
  if (!texto) return { ok: true, bot: 'anexo recebido, aguardando texto', conversa_id: conversa.id };

  const fluxo = await sbUm(e, 'atend_fluxos?ativo=is.true&select=*&limit=1');
  if (!fluxo) return { ok: true, bot: 'nenhum fluxo ativo', conversa_id: conversa.id };

  // ---- Pesquisa de satisfação pendente ----
  // Dois relógios diferentes:
  //  • insistir_ate (15 min): dentro dele, qualquer outra mensagem recebe um
  //    lembrete e NÃO cai no bot — a conversa fica presa na pesquisa.
  //  • expira_em (24h): mesmo depois dos 15 min, se o cliente mandar SÓ a nota
  //    (viu a mensagem mais tarde), ela ainda é registrada. Qualquer outra
  //    coisa aí já é demanda nova e vai direto para o bot.
  if (sessaoValida && sessaoValida.aguardando === 'rating_humano') {
    // "caiu 5 vezes hoje" não pode virar nota 5: só aceita a mensagem que é o
    // número em si, tolerando pontuação e emoji de estrela.
    const limpo = String(texto).trim().toLowerCase()
      .replace(/^(nota|voto|avaliacao|avaliação)\s*:?\s*/i, '')
      .replace(/[\s.!,;:⭐️🌟*_-]/g, '');
    const ehNota = /^[1-5]$/.test(limpo);
    const vars = sessaoValida.variaveis || {};
    const insistirAte = vars.insistir_ate ? new Date(vars.insistir_ate) : null;
    const aindaInsistindo = insistirAte && new Date() < insistirAte;

    if (ehNota) {
      const n = Number(limpo);
      await sb(e, `atend_sessoes?contato_fone=eq.${fone}`, { method: 'DELETE', prefer: 'return=minimal' });
      sessaoValida = null;
      // garantirConversa() reabriu a conversa ao receber a mensagem; como isto
      // é só a nota, ela volta para resolvidos em vez de poluir o Kanban.
      // a nota é do atendimento que acabou de fechar: ele volta inteiro, com
      // o setor e o atendente que a reabertura tinha tirado
      const avaliado = atendimentoAnterior || conversa;
      await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { rating: n, coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0, ...(atendimentoAnterior || {}) },
      });
      // série histórica: sobrevive à reabertura da conversa
      await sb(e, 'atend_avaliacoes', {
        method: 'POST', prefer: 'return=minimal',
        body: {
          conversa_id: conversa.id, contato_fone: fone, rating: n,
          origem: vars.origem || 'finalizacao_humana',
          atendente_id: avaliado.atendente_id || null, setor: avaliado.setor || null,
        },
      }).catch(err => console.error('[atendimento] avaliacao:', err.message));
      // fecha o disparo no livro da trava mensal — é o que separa
      // "perguntamos e ele respondeu" de "perguntamos e ele ignorou"
      {
        const lista = variantesFone(fone).map(f => `"${f}"`).join(',');
        if (lista) {
          await sb(e, `atend_pesquisa_envios?contato_fone=in.(${lista})&respondido_em=is.null`, {
            method: 'PATCH', prefer: 'return=minimal',
            body: { respondido_em: new Date().toISOString(), rating: n },
          }).catch(err => console.error('[pesquisa] livro (resposta):', err.message));
        }
      }
      const agrade = (n >= 4
        ? 'Obrigado pela avaliação! 💚 Ficamos felizes em ajudar.'
        : 'Obrigado pela avaliação. Vamos usar seu retorno para melhorar. 🙏')
        + '\n\nSeu atendimento foi encerrado. Se precisar de algo, é só mandar uma mensagem que começamos de novo. 👋';
      try {
        const env = await waEnviar(e, fone, agrade);
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: { conversa_id: conversa.id, direcao: 'bot', conteudo: agrade, wa_id: idDaEvolution(env), status: 'enviado' },
        });
      } catch (err) { console.error('[atendimento]', err.message); }
      return { ok: true, rating: n, conversa_id: conversa.id };
    }

    if (aindaInsistindo) {
      const lembretes = Number(sessaoValida.tentativas || 0);
      // no máximo 2 lembretes: além disso vira insistência chata
      if (lembretes < 2) {
        const aviso = 'Por favor, responda nossa pesquisa de satisfação com um número de 1 a 5. 🙏\n\n'
          + '1️⃣ Muito ruim  2️⃣ Ruim  3️⃣ Regular  4️⃣ Bom  5️⃣ Excelente';
        try {
          const env = await waEnviar(e, fone, aviso);
          await sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: conversa.id, direcao: 'bot', conteudo: aviso, wa_id: idDaEvolution(env), status: 'enviado' },
          });
        } catch (err) { console.error('[atendimento]', err.message); }
      }
      await sb(e, `atend_sessoes?contato_fone=eq.${fone}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { tentativas: lembretes + 1, updated_at: new Date().toISOString() },
      });
      // conversa segue resolvida: pesquisa pendente não é atendimento aberto
      // (e segue sendo do setor e do atendente que a resolveram)
      await sb(e, `atend_conversas?id=eq.${conversa.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0, ...(atendimentoAnterior || {}) },
      });
      return { ok: true, pesquisa_pendente: true, conversa_id: conversa.id };
    }

    // passou dos 15 min e não é nota: encerra a pesquisa e libera o bot
    await sb(e, `atend_sessoes?contato_fone=eq.${fone}`, { method: 'DELETE', prefer: 'return=minimal' });
    sessaoValida = null;
  }

  // consultadas só se o fluxo chegar no nó que precisa delas, e uma vez por mensagem
  let travaLida;
  const pesquisaLiberada = async () => {
    if (travaLida === undefined) {
      travaLida = !(await pesquisaRecente(e, fone, await pesquisaJanelaDias(e)));
    }
    return travaLida;
  };
  let fechadoLido;
  const foraDoHorario = async () => {
    if (fechadoLido === undefined) {
      const sit = horarioSituacao(await horarioConfig(e), new Date());
      fechadoLido = sit.ligado && !sit.aberto;
    }
    return fechadoLido;
  };
  let iaLida;
  const iaAtiva = async () => {
    if (iaLida === undefined) {
      const c = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
      iaLida = !(c && c.dados && c.dados.ia_ativa === false);
    }
    return iaLida;
  };
  // promoções no ar: lidas só se o caminho do cliente passar pelo bloco delas
  let promosLidas;
  const promocoesAtivas = async () => {
    if (promosLidas === undefined) promosLidas = await lerPromocoesNoAr(e).catch(() => []);
    return promosLidas;
  };
  const out = await rodarFluxo(e, {
    fluxo, sessao: sessaoValida, conversa, texto, pesquisaLiberada, foraDoHorario, iaAtiva, promocoesAtivas,
  });
  await aplicarResultado(e, conversa, out);

  // ---- Fora do horário de funcionamento ----
  // Sai SÓ no transbordo para atendente humano — quando o fluxo põe a conversa
  // na fila. Quem está resolvendo com o bot (2ª via, Pix, desbloqueio) não
  // precisa ouvir que a equipe não está: o bot está, e resolveu. O aviso
  // interessa exatamente a quem acabou de pedir uma pessoa.
  if (out.patch && out.patch.coluna === 'fila') {
    try {
      conversa.coluna = 'fila';
      await avisarForaDoHorario(e, { conversa, fone });
    } catch (err) { console.error('[atendimento] horário:', err.message); }
  }

  // o fluxo armou a espera da nota: registra o disparo para a trava mensal
  if (out.sessao && out.sessao.aguardando === 'rating_humano') {
    await registrarPesquisaEnviada(e, { fone, conversaId: conversa.id, origem: 'fim_bot' });
  }

  return { ok: true, conversa_id: conversa.id, enviadas: out.enviar.length, patch: out.patch };
}


// ============================================================================
// COBRANÇA AUTOMÁTICA — executada pelo cron
// ----------------------------------------------------------------------------
// Só entrega o que a régua e a configuração autorizam. Cada trava aqui existe
// porque, sem operador olhando, um erro de configuração vira dezenas de
// mensagens indevidas antes de alguém perceber.
// ============================================================================

/* Entrega de uma cobrança: conversa, envio, anexos, thread e log.
   Compartilhada entre o clique do operador e o cron — duas implementações
   divergiriam, e a do cron é a que ninguém está olhando. */
async function entregarCobranca(e, o) {
  const nome = o.nome || o.fone;
  // Primeiro o boleto e o Pix. Se o IXC não der a tempo, nada sai e nada fica
  // registrado: o automático tenta na próxima rodada, e a pessoa decide na tela
  // (o.soTexto) se manda assim mesmo.
  const querAnexo = !o.somenteRegistrar && !!(o.anexarBoleto || o.anexarPix);
  let ax = { pdf: null, pix: null, qr: null, falhas: [] };
  if (querAnexo && o.soTexto) ax.falhas.push('Mandado só o texto, a pedido');
  else if (querAnexo) {
    ax = await buscarAnexos(e, { faturaId: o.faturaId, boleto: o.anexarBoleto, pix: o.anexarPix, ate: o.anexoAte, todos: o.esperarAnexo === true });
    if (o.esperarAnexo && (ax.esperar || ax.semTempo)) {
      return { conversaId: null, anexos: 0, semAnexo: true, semTempo: ax.semTempo && !ax.esperar, anexoErro: ax.falhas.join(' | ') };
    }
  }
  // não cabe mais nesta execução: antes de reservar e de mandar, para nada ficar pela metade
  if (o.corte && !o.somenteRegistrar && o.corte - Date.now() < 12e3) return { conversaId: null, anexos: 0, semAnexo: true, semTempo: true, anexoErro: 'Faltou tempo nesta rodada' };
  let c = await conversaPorFone(e, o.fone);
  // conversa achada manda no número: é o que o WhatsApp entrega de fato
  if (c && c.contato_fone) o.fone = c.contato_fone;
  if (!c) {
    // Nasce em "Resolvidos" DE PROPÓSITO — mesma regra da confirmação de
    // pagamento: cobrança é notificação, não atendimento aberto. Nascendo em
    // "Aguardando cliente" o card entrava na fila da equipe e, pior, no ciclo
    // de inatividade: quem só recebeu o boleto e não respondeu levava o
    // "continua por aí? vou encerrar" e depois o "encerrei este atendimento",
    // sem nunca ter falado com ninguém.
    // Em "Resolvidos" a conversa fica inerte. Se o cliente responder, o
    // webhook reabre em "Novos" com o bot ativo — é aí, e só aí, que o
    // atendimento começa.
    const nova = await sb(e, 'atend_conversas', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: {
        contato_fone: o.fone, contato_nome: nome, coluna: 'resolvidos',
        setor: 'Financeiro', bot_ativo: true, cliente_ixc_id: o.ixcId || null,
        created_by: o.userId || null,
      },
    });
    c = Array.isArray(nova) ? nova[0] : nova;
  }

  // RESERVA ANTES DE ENVIAR. O índice uq_cobranca_envio_ok(fatura_id, etapa_id)
  // WHERE status='enviado' é o mutex. Gravar o livro DEPOIS do envio deixava
  // duas execuções simultâneas — normal aqui: o mesmo gatilho de cron/painel
  // roda em containers diferentes — mandarem o MESMO boleto duas vezes pro
  // cliente; o segundo insert falhava, mas o WhatsApp já tinha saído.
  // Se o envio falhar, a linha vira 'erro' logo abaixo e a trava se abre
  // sozinha para a próxima tentativa.
  const registro = {
    fatura_id: String(o.faturaId), etapa_id: String(o.etapaId), etapa_nome: o.etapaNome || null,
    cliente_ixc_id: o.ixcId || null, cliente_nome: nome, contato_fone: o.fone,
    // '' = fatura avulsa (sem contrato); null = não informado
    contrato_ixc_id: o.contratoId != null ? String(o.contratoId) : null,
    conversa_id: c ? c.id : null,
    canal: o.somenteRegistrar ? (o.canal || 'manual') : (o.canal || 'whatsapp'),
    valor: o.valor != null ? Number(o.valor) : null, vencimento: o.vencimento || null,
    texto: o.texto, status: 'enviado', enviado_por: o.userId || null,
    // em que modo por score e com qual texto saiu (para comparar o resultado de cada um)
    ...(o.faixa ? { faixa: o.faixa, texto_id: o.textoId || null } : {}),
    // DESCONHECIDO até o fecho. Antes a reserva já gravava `false` quando a
    // etapa pedia anexo, e isso ficava indistinguível de uma falha real: uma
    // execução interrompida deixava a linha dizendo "pediu o boleto e não
    // conseguiu" — quando na verdade nem o texto tinha saído. Quem olhava o
    // livro via um problema de anexo onde o problema era outro.
    anexo_boleto: null,
    anexo_pix: null,
  };
  let livro = null, jaTinha = false;
  try {
    const linha = await sb(e, 'atend_cobranca_envios', {
      method: 'POST', headers: { Prefer: 'return=representation' }, body: registro,
    });
    livro = Array.isArray(linha) ? linha[0] : linha;
  } catch { jaTinha = true; }          // 409 do índice: outra execução pegou esta etapa
  if (jaTinha && !o.forcar) return { conversaId: c ? c.id : null, anexos: 0, duplicado: true };

  let env = null, erro = null, erroBruto = '', anexos = 0, incerto = false;
  // Cada mensagem entra na conversa ASSIM QUE SAI: é a prova do que o cliente
  // recebeu (ver RESERVAS ÓRFÃS). Gravadas só no fim, uma rodada cortada no meio
  // dos anexos parecia "nada saiu" e o cliente era cobrado de novo. A que falhar
  // ao gravar é repetida lá embaixo.
  const porGravar = [];
  const inserir = msg => sb(e, 'atend_mensagens', {
    method: 'POST', prefer: 'return=minimal',
    body: { conversa_id: c.id, direcao: 'out', autor_id: o.userId || null, status: 'enviado', ...msg },
  });
  const gravar = async msg => {
    if (!c) return;
    try { await inserir(msg); }
    catch (err) { console.error('[cobranca] mensagem:', err.message); porGravar.push(msg); }
  };
  // O que a etapa PEDIU e o que de fato saiu. null = a etapa nem pedia.
  // Sem isto o livro dizia "enviado" sem dizer o quê, e a pergunta "o boleto
  // foi?" só tinha resposta abrindo a conversa do cliente, uma a uma.
  let okBoleto = o.anexarBoleto ? false : null;
  let okPix = o.anexarPix ? false : null;
  let waBoleto = null, waPix = null;
  const falhas = [...ax.falhas];
  if (!o.somenteRegistrar) {
    try { env = await waEnviar(e, o.fone, o.texto, { limite: o.corte }); }
    catch (err) {
      erroBruto = String(err.message);
      // Sem resposta a tempo não é recusa: a mensagem pode ter chegado. Dar por
      // perdida liberaria a etapa, e o cliente leria a mesma cobrança duas vezes.
      // Fica na conversa como "enviando": o eco do WhatsApp confirma.
      if (err.duvida) { incerto = true; falhas.push('O WhatsApp demorou para responder: a mensagem pode ter chegado'); console.error('[cobranca] texto sem confirmação:', erroBruto); }
      else erro = erroBruto.slice(0, 250);
    }
    if (!erro) await gravar(incerto ? { conteudo: o.texto, status: 'enviando', erro: 'O WhatsApp demorou para responder. Confira no celular se chegou antes de reenviar.' } : { conteudo: o.texto, wa_id: idDaEvolution(env) });

    if (!erro && !incerto && (ax.pdf || ax.pix)) {
      const m = await mandarAnexos(e, ax, { fone: o.fone, conversaId: c && c.id, faturaId: o.faturaId, gravar, corte: o.corte });
      if (m.boleto) { okBoleto = true; waBoleto = m.waBoleto; }
      if (m.pix) { okPix = true; waPix = m.waPix; }
      anexos = m.anexos; falhas.push(...m.falhas);
    }
  }

  // Daqui em diante a mensagem JÁ SAIU: uma falha do banco vira log, e o registro é
  // fechado mesmo assim (é o id da mensagem nele que impede de cobrar de novo).
  if (!erro && !o.somenteRegistrar && c) {
    for (const msg of porGravar) await inserir(msg).catch(err => { if (!/\b409\b|23505/.test(err.message)) console.error('[cobranca] mensagem, 2ª tentativa:', err.message); });
    const patch = {
      ultima_msg: 'Cobrança: ' + o.texto.slice(0, 160),
      ultima_msg_em: new Date().toISOString(), updated_by: o.userId || null,
    };
    // NÃO mexe na coluna nem no bot_ativo: notificação não muda o estado do
    // atendimento. Conversa resolvida continua resolvida (fora da fila e fora
    // do ciclo de inatividade), conversa em andamento continua com quem está
    // atendendo. Só o resumo da lista é atualizado.
    if (!c.cliente_ixc_id && o.ixcId) patch.cliente_ixc_id = o.ixcId;
    await sb(e, `atend_conversas?id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: patch }).catch(err => console.error('[cobranca] conversa:', err.message));
  }

  // O anexo que era para ir e não foi vira ERRO VISÍVEL, não silêncio. Foi
  // exatamente assim que "o boleto não está indo" ficou sem resposta: o livro
  // dizia 'enviado' porque o TEXTO tinha saído.
  if (!erro && (okBoleto === false || okPix === false)) {
    console.error(`[cobranca] fatura ${o.faturaId}: anexo faltou —`, falhas.join(' | '));
  }

  // Número que não existe no WhatsApp é falha PERMANENTE: sem isto a régua
  // tentava o mesmo cliente a cada rodada, para sempre — 20 tentativas por
  // hora, 20 linhas de erro no livro e nenhuma chance de dar certo. Entra na
  // lista de dispensa, com o motivo, e some da fila até alguém corrigir o
  // cadastro e tirar de lá pelo painel.
  const semWhats = /"exists"\s*:\s*false/.test(erroBruto);
  if (semWhats) {
    const dispensa = {
      contato_fone: o.fone, cliente_ixc_id: o.ixcId || null,
      motivo: `Número sem WhatsApp (recusado em ${new Date().toISOString().slice(0, 10)}). Corrija o cadastro no IXC e remova desta lista.`,
    };
    const dispensar = () => sb(e, 'atend_cobranca_optout?on_conflict=contato_fone', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: dispensa,
    });
    // fica no histórico como as outras mudanças. Já dispensado antes: só a data mudaria
    const tinha = await sbUm(e, `atend_cobranca_optout?contato_fone=eq.${encodeURIComponent(o.fone)}&select=motivo,criado_em`).catch(() => null);
    // quem pediu para não receber já está na lista com o motivo dele: não se troca por este
    const repetida = !!tinha && /^Número sem WhatsApp/.test(String(tinha.motivo || ''));
    if (!tinha || repetida) await mudarCobranca(e, { id: null, nome: 'Sistema' }, repetida ? [] : mudouNoNaoPerturbe(o.fone, tinha, dispensa), dispensar, { urgente: true })
      .catch(err => console.error('[cobranca] dispensa:', err.message));
    console.error(`[cobranca] o número do cliente ${o.ixcId || '?'} não tem WhatsApp — retirado da régua até corrigirem o cadastro`);
  }

  // fecha a reserva com o resultado real do envio
  const fecho = {
    conversa_id: c ? c.id : null, contato_fone: o.fone,
    wa_id: env ? idDaEvolution(env) : null,
    status: erro ? (semWhats ? 'sem_whatsapp' : 'erro') : 'enviado', erro,
    anexo_boleto: okBoleto, anexo_pix: okPix, wa_boleto: waBoleto, wa_pix: waPix,
    anexo_erro: falhas.length ? falhas.join(' | ').slice(0, 400) : null,
  };
  if (livro) {
    await sb(e, `atend_cobranca_envios?id=eq.${livro.id}`,
      { method: 'PATCH', prefer: 'return=minimal', body: fecho })
      .catch(err => console.error('[cobranca] livro:', err.message));
  } else if (!erro) {
    // reenvio forçado pelo atendente: atualiza a linha que já existia em vez de
    // criar uma segunda, que o índice recusaria e derrubaria um envio bem-sucedido.
    // Se o reenvio falhar não mexe em nada: o registro do envio que deu certo
    // antes continua valendo.
    await sb(e, `atend_cobranca_envios?fatura_id=eq.${encodeURIComponent(String(o.faturaId))}` +
      `&etapa_id=eq.${encodeURIComponent(String(o.etapaId))}&status=eq.enviado`,
      { method: 'PATCH', prefer: 'return=minimal',
        body: { ...fecho, texto: o.texto, enviado_em: new Date().toISOString(), enviado_por: o.userId || null } })
      .catch(err => console.error('[cobranca] livro (reenvio):', err.message));
  }

  if (erro) throw new Error(erro);
  return {
    conversaId: c ? c.id : null, anexos,
    boleto: okBoleto, pix: okPix, incerto,
    anexoErro: falhas.length ? falhas.join(' | ') : null,
  };
}

// ============================================================================
// AVISO DE PAGAMENTO CONFIRMADO
// ----------------------------------------------------------------------------
// Hoje o IXC manda essa confirmação por SMS, através de um gateway cadastrado
// lá como tipo "Gammu" cujo campo Usuário guarda
// 67127520ecb37a364cc5e36d — o mesmo id de canal da Evotrix que o proxy usava
// antes de todo o envio passar para cá. Ou seja: o IXC acha que fala com um
// gateway de modem SMS, mas por trás disso algo converte para a Evotrix.
// Decifrar o protocolo que o IXC fala com esse tipo de gateway é arriscado —
// não é HTTP simples e documentado, e o mesmo gateway provavelmente atende
// outros tipos de SMS (senha, aviso de bloqueio) que não dá pra enumerar
// daqui. Em vez de interceptar, o MoviTalk pergunta ao IXC quem pagou
// recentemente e avisa pela conversa — o mesmo caminho que a régua de
// cobrança já usa do lado da inadimplência.
//
// Combinado: este aviso SUBSTITUI o SMS. A troca do lado do IXC (desligar ou
// reapontar o tipo de notificação que hoje usa o gateway Gammu) é manual, no
// próprio cadastro de SMS do IXC — não dá pra fazer daqui.
// ============================================================================
/* QUANTO O CLIENTE REALMENTE PAGOU

   `valor`, no fn_areceber, é o valor de FACE do título: o que foi emitido.
   Quem paga depois do vencimento paga mais — o banco aplica os juros e a multa
   registrados nas instruções do boleto — e o retorno bancário devolve esse
   valor maior para o IXC, em outro campo.

   Mandar o valor de face para quem pagou em atraso é dizer ao cliente um
   número que não bate com o comprovante dele. Das 129 confirmações já enviadas
   por aqui, 26 eram de faturas pagas em atraso (média de 5,7 dias, máximo de
   23) — todas anunciando o valor da fatura, não o valor pago.

   A cadeia de nomes é a mesma que o extrato do cliente e o painel financeiro
   já usam nesta instalação. Só entram campos que dizem VALOR no nome: `juros`
   e `multa` sozinhos, no IXC, são os percentuais da carteira de cobrança, não
   reais — somá-los daria um número inventado. Sem nenhuma informação de
   recebimento, volta o valor de face: o comportamento de hoje, nunca pior. */
function valorPagoIXC(f) {
  const face = numeroIXC(f?.valor);

  /* `pagamento_valor` é o que entrou. Confirmado no IXC de vocês, fatura
     10088184 (ANTONIA ALICE, vencida em 15/09 e paga em 17/09):

        valor 89,90 · valor_juros 0,30 · valor_multas 1,80
        valor_recebido 89,90 · pagamento_valor 92,00

     Repare no `valor_recebido`: apesar do nome, ele repete o valor de FACE —
     é o quanto foi BAIXADO do título, a coluna "Valor baixado" da tela do
     IXC. Quem carrega o dinheiro que o cliente pagou é `pagamento_valor`, a
     coluna "Valor recebido" da mesma tela. Os nomes estão trocados em relação
     ao que a tela mostra, e foi isso que fez a primeira versão desta função
     anunciar 89,90 para quem tinha pagado 92,00. */
  const pago = numeroIXC(pick(f || {}, 'pagamento_valor', 'valor_pago', 'valor_baixado'));
  if (pago > 0) return pago;

  /* Sem esse campo, a conta fecha pelos acréscimos — e fecha exata:
     89,90 + 0,30 + 1,80 = 92,00. `valor_multas` é PLURAL nesta instalação.
     Só entram campos com VALOR no nome: `juros` e `multa` sozinhos, no IXC,
     são os percentuais da carteira de cobrança. */
  const acrescimos = numeroIXC(pick(f || {}, 'valor_juros', 'juros_valor'))
                   + numeroIXC(pick(f || {}, 'valor_multas', 'valor_multa', 'multa_valor'));
  const desconto = numeroIXC(pick(f || {}, 'valor_desconto', 'desconto_valor'));
  if (acrescimos || desconto) return Math.max(0, arredondarMoeda(face + acrescimos - desconto));

  // último recurso antes do valor de face: instalação onde `valor_recebido`
  // signifique mesmo o recebido
  const recebido = numeroIXC(pick(f || {}, 'valor_recebido'));
  if (recebido > 0) return recebido;

  return face;
}

/* QUANTO AINDA FALTA PAGAR NESTE TÍTULO

   `valor` no fn_areceber é o valor de FACE e não muda quando o título recebe
   uma baixa parcial ou um cancelamento parcial: o IXC marca o título como
   'P' (parcial) e guarda o que sobrou em `valor_aberto`. A régua anunciava o
   face — a ANDREA RICHELLE recebeu "sua fatura de R$ 300,00 vence HOJE"
   (fatura 10088549, 28/09) devendo só a parte proporcional.

   Ordem: `valor_aberto`, quando o IXC informa um número entre zero e o face;
   senão o face menos o que foi cancelado e, no título parcial, o que já foi
   baixado; senão o face — o comportamento de antes, nunca pior.
   `valor_aberto` zerado num título que continua aberto é lido como "não
   informado", não como "nada a pagar": se o campo não vier preenchido, a
   régua inteira não pode emudecer por causa disso. */
function valorEmAbertoIXC(f) {
  const face = numeroIXC(f?.valor);
  const aberto = numeroIXC(pick(f || {}, 'valor_aberto'));
  if (aberto > 0 && aberto <= face) return arredondarMoeda(aberto);
  const cancelado = numeroIXC(pick(f || {}, 'valor_cancelado'));
  // no título parcial, `valor_recebido` é o que já foi BAIXADO (ver valorPagoIXC)
  const parcial = String(f?.status || '').toUpperCase() === 'P';
  const baixado = parcial ? numeroIXC(pick(f || {}, 'valor_recebido', 'valor_baixado')) : 0;
  const resto = arredondarMoeda(face - cancelado - baixado);
  if (resto > 0 && resto < face) return resto;
  return face;
}

/* MULTA E JUROS DA FATURA VENCIDA (calculadora do MoviTalk)
   A carteira de cobrança do IXC guarda a multa (multap, % uma vez) e os juros
   (jurop, % ao dia; jurop_mes, % ao mês), copiados para ixc_carteiras pela
   sincronização. O banco cobra valor + arred(valor × multa%) + arred(valor ×
   juros% ao dia × dias). No IXC há duas carteiras ativas com juros diferentes:
   a da fatura (boleto, no gateway) com 2% + 0,033% ao dia e a carteira Pix com
   2% + 0,33% ao dia. Nos 298 pagamentos em atraso de set–dez/2026, 50% bateram
   no centavo com 0,33% e 12% com 0,033% (mais 8% perto disso); um terço não
   bateu com nenhuma. Qual forma de pagamento usa qual taxa não deu para provar
   (poucos casos), por isso a tela mostra os dois valores como estimativa. Sem
   carteira com taxas, vale 2% + 0,33% ao dia (o mais comum). */
const TAXAS_PADRAO = Object.freeze({ multa_pct: 2, juros_dia_pct: 0.33, origem: 'padrao' });
async function taxasDasCarteiras(e) {
  try {
    const l = await sb(e, 'ixc_carteiras?select=id,tipo_recebimento,ativo,multa_pct,juros_dia_pct,juros_mes_pct&limit=300');
    return new Map((Array.isArray(l) ? l : []).map(c => [String(c.id), c]));
  } catch { return new Map(); }
}
const temTaxas = c => !!c && (c.multa_pct != null || c.juros_dia_pct != null || c.juros_mes_pct != null);
function taxasDeCarteira(c, origem) {
  const multa = c.multa_pct == null ? TAXAS_PADRAO.multa_pct : Number(c.multa_pct);
  const jd = Number(c.juros_dia_pct) > 0 ? Number(c.juros_dia_pct) : Number(c.juros_mes_pct) > 0 ? Number(c.juros_mes_pct) / 30 : 0;
  return { multa_pct: multa, juros_dia_pct: Math.round(jd * 1e6) / 1e6, origem };
}
// as taxas da carteira da própria fatura (o boleto)
export function taxasDaFatura(f, carteiras) {
  const c = carteiras && carteiras.get(String((f && f.id_carteira_cobranca) || ''));
  return temTaxas(c) ? taxasDeCarteira(c, 'carteira') : { ...TAXAS_PADRAO };
}
// as taxas de quem paga pelo Pix: a carteira ativa do tipo Pix (se houver uma só)
export function taxasDoPix(carteiras) {
  const pix = [...((carteiras && carteiras.values()) || [])]
    .filter(c => c.ativo !== false && /pix/i.test(String(c.tipo_recebimento || '')) && temTaxas(c));
  return pix.length === 1 ? taxasDeCarteira(pix[0], 'pix') : null;
}
// o vencimento como aaaa-mm-dd (a tela calcula os dias sem depender do formato dd/mm/aaaa)
export const vencIsoIXC = f => { const m = String((f && f.data_vencimento) || '').match(/^(\d{4}-\d{2}-\d{2})/); return m ? m[1] : null; };

// os campos de dinheiro de um título, para o log de diagnóstico
function camposDeValorIXC(f) {
  return Object.keys(f || {})
    .filter(k => /valor|juros|multa|desconto|acresc/i.test(k))
    .reduce((o, k) => { o[k] = f[k]; return o; }, {});
}

/* {valor} é o TOTAL que o cliente pagou — já com juros e multa, quando pagou
   em atraso. A mensagem não abre a conta: quem quiser a composição vê na
   fatura. O valor de face fica só no livro, para conferência interna. */
function pagTexto(tpl, { nome, valor, vencimento }) {
  const venc = vencimento ? String(vencimento).slice(0, 10).split('-').reverse().join('/') : '—';
  return String(tpl)
    .replace(/{nome}/g, nome || 'cliente')
    .replace(/{primeiro_nome}/g, (nome || 'cliente').split(' ')[0])
    .replace(/{valor}/g, fmtMoeda(numeroIXC(valor)))
    .replace(/{vencimento}/g, venc);
}

// o nome do campo de data de baixa muda entre instalações do IXC — é por
// isso que existe a ação `ixc.diagnostico`. Resolve pela mesma cadeia de
// nomes candidatos que o resto do código já usa para esta informação.
function dataBaixaIXC(f) {
  return parseDataIXC(pick(f, 'pagamento_data', 'baixa_data', 'credito_data',
                            'data_recebimento', 'data_pagamento'));
}

async function avisarPagamentosConfirmados(e) {
  const cfgRow = await sbUm(e, 'atend_pagamento_config?id=eq.1&select=dados').catch(() => null);
  const cfg = (cfgRow && cfgRow.dados) || {};
  if (cfg.ativo === false) return { pagamento: 'desligado' };

  let d;
  try {
    // mesma forma de chamada que cobrancaAutomatica já usa em produção
    // (qtype/query/oper), só que filtrando por status em vez de por cliente
    d = await ixc(e, 'fn_areceber', {
      qtype: 'fn_areceber.status', query: 'R', oper: '=',
      sortname: 'fn_areceber.data_vencimento', sortorder: 'desc', rp: '200',
    });
  } catch (err) {
    console.error('[pagamento confirmado]', err.message);
    return { pagamento: 'erro ao consultar IXC', erro: err.message };
  }
  const regs = (d.registros || []).filter(f => /^\d+$/.test(String(f.id)));

  // 1ª execução: o ledger está vazio, "novo" não tem referência nenhuma —
  // sem isto, toda fatura já paga há meses viraria uma confirmação de
  // pagamento hoje e sairia pra base inteira de uma vez. Mesma cautela que a
  // régua de cobrança já tomou no bootstrap dela (ifCobCarregar, index.html):
  // registra o que já existe como visto, sem avisar ninguém, e passa a
  // avisar só do próximo pagamento em diante.
  const jaTemLedger = await sbUm(e, 'atend_pagamento_avisos?select=id&limit=1');
  if (!jaTemLedger) {
    const linhas = regs.map(f => ({
      fatura_id: String(f.id), cliente_ixc_id: f.id_cliente ? String(f.id_cliente) : null,
      valor: f.valor != null ? valorPagoIXC(f) : null,
      valor_original: f.valor != null ? numeroIXC(f.valor) : null,
      data_pagamento: dataBaixaIXC(f) ? dataBaixaIXC(f).toISOString().slice(0, 10) : null,
      status: 'backfill',
    }));
    if (linhas.length) {
      try { await sb(e, 'atend_pagamento_avisos', { method: 'POST', prefer: 'return=minimal', body: linhas }); }
      catch (err) { console.error('[pagamento confirmado] backfill:', err.message); }
    }
    return { pagamento: 'backfill', registros: linhas.length };
  }

  // janela de 3 dias: cobre fim de semana sem execução e uma eventual
  // reprocessagem do lado do IXC. O dedupe por fatura_id é quem garante que
  // nenhum cliente recebe a mesma confirmação duas vezes, não a janela.
  const corte = Date.now() - 3 * 864e5;
  const candidatos = regs.filter(f => { const dt = dataBaixaIXC(f); return dt && dt.getTime() >= corte; });
  if (!candidatos.length) return { pagamento: 'sem pagamentos recentes' };

  const tpl = String(cfg.texto ||
    'Recebemos a confirmação do seu pagamento de {valor}, referente à fatura de {vencimento}. Muito obrigado! 💚 — MoviOn');

  let enviados = 0, semTelefone = 0, falhas = 0, jaAvisadas = 0;
  let emAtraso = 0, semAcrescimo = 0;
  // As já avisadas, numa consulta só. Antes cada uma era descoberta tentando
  // gravar de novo e levando o 409: dezenas de gravações recusadas a cada 2
  // minutos, o dia inteiro. A gravação abaixo continua sendo a trava contra
  // aviso em dobro; isto só poupa a tentativa que já se sabe perdida.
  let jaNoLivro = new Set();
  try {
    const r = await sb(e, `atend_pagamento_avisos?fatura_id=in.(${candidatos.map(f => String(f.id)).join(',')})&select=fatura_id`);
    jaNoLivro = new Set((r || []).map(x => String(x.fatura_id)));
  } catch (err) { console.error('[pagamento confirmado] livro:', err.message); }
  for (const f of candidatos) {
    const faturaId = String(f.id);
    if (jaNoLivro.has(faturaId)) { jaAvisadas++; continue; }
    const ixcId = f.id_cliente ? String(f.id_cliente) : null;
    // o que o cliente pagou — com juros e multa, quando pagou em atraso. O
    // valor de face vai junto só para o livro: é ele que deixa conferir depois
    // quanto de acréscimo entrou em cada fatura.
    const valorOriginal = f.valor != null ? numeroIXC(f.valor) : null;
    const pago = valorPagoIXC(f);
    const valor = pago > 0 ? pago : valorOriginal;
    const dt = dataBaixaIXC(f);
    const dataPagamento = dt ? dt.toISOString().slice(0, 10) : null;

    // REIVINDICA ANTES DE ENVIAR: unique(fatura_id) na tabela é o mutex. Sem
    // isto, duas execuções do ciclo rodando em paralelo — é normal aqui, o
    // mesmo gatilho de webhook/painel dispara em vários containers ao mesmo
    // tempo — podiam mandar a MESMA confirmação de pagamento duas vezes pro
    // cliente.
    let claim;
    try {
      claim = await sb(e, 'atend_pagamento_avisos', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          fatura_id: faturaId, cliente_ixc_id: ixcId,
          valor, valor_original: valorOriginal, data_pagamento: dataPagamento,
        },
      });
      claim = Array.isArray(claim) ? claim[0] : claim;
    } catch (err) {
      /* 409 (unique violado) é a reivindicação perdida: outra execução pegou
         esta fatura primeiro. É assim que o mutex funciona, e contar como
         "já avisada" está certo.

         Qualquer OUTRO erro aqui — coluna que não existe, RLS, rede fora —
         significa que o cliente não vai ser avisado. Engolir isso no mesmo
         balde esconderia a falha para sempre, sem uma linha no log: foi
         exatamente assim que o aviso do técnico ficou três semanas morto. */
      const msg = String(err.message || '');
      if (/\b409\b|23505|duplicate key/i.test(msg)) { jaAvisadas++; continue; }
      falhas++;
      console.error('[pagamento confirmado] não consegui reivindicar a fatura',
        faturaId, '—', msg.slice(0, 200));
      continue;
    }

    // Fatura paga em atraso que chegou aqui sem acréscimo nenhum: ou o
    // provedor perdoou os juros, ou o campo do valor recebido tem outro nome
    // nesta instalação do IXC. Uma amostra por ciclo no log tira a dúvida sem
    // depender de alguém abrir o diagnóstico no painel.
    const venc = parseDataIXC(f.data_vencimento);
    if (venc && dt && diasCorridos(venc, dt) > 0) {
      emAtraso++;
      if (!(valor > (valorOriginal || 0))) {
        semAcrescimo++;
        if (semAcrescimo === 1) {
          console.log('[pagamento confirmado] fatura', faturaId,
            'paga em atraso sem acréscimo — campos de valor:', JSON.stringify(camposDeValorIXC(f)));
        }
      }
    }

    let cli = null;
    if (ixcId) {
      try { cli = await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(ixcId)}&select=nome,tel1,tel2&limit=1`); }
      catch { /* segue sem nome/telefone do cadastro */ }
    }
    const nome = (cli && cli.nome) || null;
    const fone = normalizarFone(pick(cli || {}, 'tel1', 'tel2') || '');

    if (!fone) {
      semTelefone++;
      await sb(e, `atend_pagamento_avisos?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { cliente_nome: nome, status: 'sem_telefone' },
      }).catch(() => {});
      continue;
    }

    const texto = pagTexto(tpl, { nome, valor, vencimento: f.data_vencimento });

    // Acha ou cria a conversa. Nasce em "Resolvidos" DE PROPÓSITO: isto é um
    // recibo, não um atendimento aberto. Quando nascia em "Aguardando cliente",
    // o card aparecia no quadro da equipe, alguém clicava "Assumir" e depois
    // "Finalizar" — e quem tinha acabado de pagar a fatura recebia quatro
    // mensagens em vez de uma: o recibo, o "assumimos seu atendimento", a
    // pesquisa de satisfação e o "não recebemos sua avaliação".
    // Em "Resolvidos" a conversa fica inerte: fora da fila da equipe e fora do
    // ciclo de inatividade. Se o cliente responder, o webhook reabre em "Novos"
    // com o bot ativo — que é exatamente o comportamento desejado.
    let c = await conversaPorFone(e, fone, 'id,coluna,contato_fone');
    // conversa achada manda no número: o cadastro do IXC guarda com o 9º dígito,
    // o WhatsApp entrega sem ele. Mandar pelo número da conversa é o que evita
    // o recibo abrir um bate-papo paralelo ao do bot.
    const foneEnvio = (c && c.contato_fone) || fone;
    if (!c) {
      const nova = await sb(e, 'atend_conversas', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          contato_fone: fone, contato_nome: nome || fone, coluna: 'resolvidos',
          setor: 'Financeiro', bot_ativo: true, cliente_ixc_id: ixcId,
        },
      });
      c = Array.isArray(nova) ? nova[0] : nova;
    }

    let env = null, erro = null;
    try { env = await waEnviar(e, foneEnvio, texto); }
    catch (err) { erro = String(err.message).slice(0, 250); falhas++; }

    if (!erro && c) {
      await sb(e, 'atend_mensagens', {
        method: 'POST', prefer: 'return=minimal',
        body: { conversa_id: c.id, direcao: 'bot', conteudo: texto, wa_id: idDaEvolution(env), status: 'enviado' },
      });
      // NÃO mexe na coluna: um recibo não muda o estado do atendimento. Conversa
      // resolvida continua resolvida, conversa em andamento continua com quem
      // está atendendo. Só o resumo da lista é atualizado.
      await sb(e, `atend_conversas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: {
          ultima_msg: 'Pagamento confirmado: ' + texto.slice(0, 160),
          ultima_msg_em: new Date().toISOString(),
        },
      });
      enviados++;
    }

    await sb(e, `atend_pagamento_avisos?id=eq.${claim.id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: {
        contato_fone: foneEnvio, cliente_nome: nome, conversa_id: c ? c.id : null,
        wa_id: env ? idDaEvolution(env) : null, status: erro ? 'erro' : 'enviado', erro,
      },
    }).catch(err => console.error('[pagamento confirmado] ledger:', err.message));
  }

  return { pagamento: 'ok', enviados, sem_telefone: semTelefone, falhas, ja_avisadas: jaAvisadas,
           em_atraso: emAtraso, sem_acrescimo: semAcrescimo };
}

/* ═══════════ PARABÉNS DE ANIVERSÁRIO ════════════════════════════════════════
   Hoje quem manda é o IXC, por SMS. SMS custa por mensagem, chega numa caixa
   que ninguém abre e não deixa o cliente responder — um "obrigado!" dele morre
   no vazio. Pelo WhatsApp a mensagem chega no mesmo lugar onde ele já fala com
   a empresa, e a resposta cai no atendimento.

   O volume é pequeno e previsível: na base de vocês são 284 clientes ativos
   com data de nascimento, média de 1,4 aniversariante por dia e no máximo 5.
   Por isso o envio é direto no ciclo, sem fila nem controle de ritmo — o
   motivo de existir a fila (centenas de mensagens iguais saindo juntas) não
   se aplica aqui.

   Três travas:
   • Só cliente ATIVO. Ex-cliente que recebe "feliz aniversário" da empresa que
     ele cancelou marca como spam, e denúncia derruba o número do atendimento.
   • A lista de não perturbe do envio manual vale aqui também.
   • Uma linha por cliente por ano, criada ANTES de enviar. O ciclo roda a cada
     3 minutos enquanto alguém tem o painel aberto: sem a trava, o
     aniversariante receberia a mesma mensagem dezenas de vezes no mesmo dia. */
const ANIV_TEXTO_PADRAO =
  '🎉 Feliz aniversário, %nomecliente%! Toda a equipe da MoviOn deseja um dia muito especial para você. '
  + 'Obrigado por estar com a gente! 💚';

function aniversarioTexto(tpl, nome) {
  const primeiro = String(nome || '').trim().split(/\s+/)[0] || 'cliente';
  return String(tpl || ANIV_TEXTO_PADRAO)
    .replace(/%nomecliente%/gi, primeiro)
    .replace(/\{nome\}/gi, primeiro);
}

/* Quem faz aniversário HOJE no fuso do provedor. A data vem do cadastro como
   'AAAA-MM-DD'; comparar só o mês e o dia é o que faz a regra valer todo ano. */
async function aniversariantesDeHoje(e, fuso) {
  const hoje = partesNoFuso(new Date(), fuso);
  const mmdd = `${String(hoje.mes).padStart(2, '0')}-${String(hoje.dia).padStart(2, '0')}`;
  const base = await sb(e,
    'clientes?ativo=is.true&data_nasc=not.is.null' +
    '&select=ixc_id,nome,razao,whatsapp,tel1,data_nasc&limit=3000');
  const lista = (base || [])
    .filter(c => c.ixc_id && String(c.data_nasc || '').slice(5, 10) === mmdd)
    .map(c => ({
      ixc_id: String(c.ixc_id),
      nome: nomeCliente(c),
      fone: normalizarFone(pick(c, 'whatsapp', 'tel1') || ''),
      data_nasc: c.data_nasc,
    }));
  return { hoje, mmdd, lista };
}

async function enviarParabens(e) {
  const cfgRow = await sbUm(e, 'atend_aniversario_config?id=eq.1&select=dados').catch(() => null);
  const cfg = (cfgRow && cfgRow.dados) || {};
  if (cfg.ativo !== true) return { aniversario: 'desligado' };

  // a hora é do fuso do provedor, não do servidor: em UTC, "09:00" sairia às
  // 6 da manhã na casa do cliente. Conferida ANTES de ler a base: antes da hora
  // não há o que fazer, e a lista inteira de clientes era lida a cada 2
  // minutos só para concluir isso.
  const [hc, mc] = String(cfg.hora || '09:00').split(':').map(Number);
  const alvo = (Number.isFinite(hc) ? hc : 9) * 60 + (Number.isFinite(mc) ? mc : 0);
  if (partesNoFuso(new Date(), cfg.fuso).minutos < alvo) {
    return { aniversario: 'antes da hora', hora: cfg.hora || '09:00' };
  }
  // depois da hora, uma olhada a cada 15 min (todas as instâncias) basta: são
  // de 1 a 5 aniversariantes por dia, e a trava por cliente e ano continua
  // impedindo parabéns repetido
  if (!(await pegarTrava(e, 'aniversario', 900))) return { aniversario: 'aguardando a próxima rodada' };

  const { hoje, lista } = await aniversariantesDeHoje(e, cfg.fuso);
  if (!lista.length) return { aniversario: 'ninguém faz aniversário hoje' };

  let optout = [];
  try { optout = await sb(e, 'atend_campanha_optout?select=fone&limit=2000'); } catch {}
  const naoPerturbe = new Set((optout || []).map(x => normalizarFone(x.fone || '')).filter(Boolean));

  const tpl = String(cfg.texto || ANIV_TEXTO_PADRAO);
  let enviados = 0, falhas = 0, semTelefone = 0, jaEnviados = 0, dispensados = 0;

  // quem já tem a linha deste ano (enviado, sem telefone ou erro), numa
  // consulta só, em vez de uma gravação recusada por aniversariante a cada rodada
  let jaFeitos = new Set();
  const idsHoje = lista.map(c => c.ixc_id).filter(x => /^\d+$/.test(x));
  if (idsHoje.length) {
    try {
      const r = await sb(e, `atend_aniversario_envios?ano=eq.${hoje.ano}&cliente_ixc_id=in.(${idsHoje.join(',')})&select=cliente_ixc_id`);
      jaFeitos = new Set((r || []).map(x => String(x.cliente_ixc_id)));
    } catch (err) { console.error('[aniversario] já enviados:', err.message); }
  }

  for (const cli of lista) {
    if (jaFeitos.has(cli.ixc_id)) { jaEnviados++; continue; }
    if (cli.fone && naoPerturbe.has(cli.fone)) { dispensados++; continue; }

    // REIVINDICA ANTES DE ENVIAR: unique(cliente_ixc_id, ano) é o mutex
    let claim;
    try {
      claim = await sb(e, 'atend_aniversario_envios', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          cliente_ixc_id: cli.ixc_id, ano: hoje.ano, nome: cli.nome,
          fone: cli.fone || null, status: 'enviando', tentativas: 1,
        },
      });
      claim = Array.isArray(claim) ? claim[0] : claim;
    } catch {
      jaEnviados++;                 // 409: outra execução já cuidou deste
      continue;
    }

    if (!cli.fone) {
      semTelefone++;
      await sb(e, `atend_aniversario_envios?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'sem_telefone' },
      }).catch(() => {});
      continue;
    }

    const texto = aniversarioTexto(tpl, cli.nome);

    // mesma escolha do aviso de pagamento: a conversa nasce em "Resolvidos".
    // Parabéns não é atendimento aberto — no quadro da equipe ele viraria um
    // card para alguém assumir e finalizar, e o aniversariante receberia três
    // mensagens em vez de uma.
    let c = await conversaPorFone(e, cli.fone, 'id,contato_fone');
    const foneEnvio = (c && c.contato_fone) || cli.fone;
    if (!c) {
      const nova = await sb(e, 'atend_conversas', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          contato_fone: cli.fone, contato_nome: cli.nome || cli.fone, coluna: 'resolvidos',
          bot_ativo: true, cliente_ixc_id: cli.ixc_id,
        },
      }).catch(() => null);
      c = Array.isArray(nova) ? nova[0] : nova;
    }

    let env = null, erro = null;
    try { env = await waEnviar(e, foneEnvio, texto); }
    catch (err) { erro = String(err.message).slice(0, 250); falhas++; }

    if (!erro && c) {
      await sb(e, 'atend_mensagens', {
        method: 'POST', prefer: 'return=minimal',
        body: { conversa_id: c.id, direcao: 'bot', conteudo: texto, wa_id: idDaEvolution(env), status: 'enviado' },
      }).catch(() => {});
      await sb(e, `atend_conversas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { ultima_msg: texto.slice(0, 200), ultima_msg_em: new Date().toISOString() },
      }).catch(() => {});
    }
    if (!erro) enviados++;

    await sb(e, `atend_aniversario_envios?id=eq.${claim.id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: {
        status: erro ? 'erro' : 'enviado', erro, conversa_id: c ? c.id : null,
        fone: foneEnvio, enviado_em: erro ? null : new Date().toISOString(),
      },
    }).catch(err => console.error('[aniversario] registro:', err.message));
  }

  return { aniversario: 'ok', aniversariantes: lista.length, enviados, falhas,
           sem_telefone: semTelefone, ja_enviados: jaEnviados, dispensados };
}

// ============================================================================
// LEMBRETE DE CONTAS A PAGAR — o financeiro no WhatsApp do dono
// ----------------------------------------------------------------------------
// O MoviOne já mostra tudo: A Pagar, Atrasados, aging, o título por título.
// Só que mostrar exige alguém abrir a tela — e conta esquecida não avisa. Hoje
// há 21 títulos vencidos na base, o mais velho de 20/07. Nenhum deles tem
// defeito de cadastro: passaram porque ninguém olhou no dia certo.
//
// Então a informação vai atrás de quem decide, uma vez por dia, no WhatsApp.
//
// Por que aqui e não no MoviOne: no navegador, o aviso só sairia se alguém
// tivesse a tela aberta às 8 da manhã — que é justamente a hipótese que falha.
// Aqui roda no mesmo cron da régua de cobrança, que a Vercel bate sozinha.
//
// A tabela lida é `lancamentos`, a mesma que o MoviOne grava: o número da
// mensagem e o número da tela são o mesmo número, sem cópia e sem cache.
//
// Uma trava só, e é a que importa: unique(dia, destino). Duas passadas do cron
// no mesmo minuto não mandam o resumo duas vezes.
// ============================================================================
const FIN_DIAS_PADRAO  = 7;    // janela à frente
const FIN_MAX_ITENS    = 3;    // quantas vencidas são nomeadas, além das faixas

function finCfgPadrao() {
  return {
    ativo: false, hora: '08:00', fuso: FUSO_PADRAO,
    dias: FIN_DIAS_PADRAO, max_itens: FIN_MAX_ITENS,
    dias_semana: [0, 1, 2, 3, 4, 5, 6],
    destinatarios: [], avisar_sem_contas: false,
    eventos_ativo: false,      // baixa / cancelamento / estorno, na hora
    frota_ativo: true,         // vencimentos da frota junto com o lembrete diário
  };
}

async function finCfg(e) {
  const row = await sbUm(e, 'atend_financeiro_config?id=eq.1&select=dados').catch(() => null);
  return Object.assign(finCfgPadrao(), (row && row.dados) || {});
}

/* fmtMoeda não separa milhar: "R$ 7092,98" num resumo financeiro faz o dono
   ler 709 mil por um instante. Aqui o ponto entra. */
function finDinheiro(v) {
  const n = Math.abs(Number(v) || 0);
  const [i, d] = n.toFixed(2).split('.');
  return 'R$ ' + i.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + d;
}

function finDiaMes(iso) {
  const p = String(iso || '').slice(0, 10).split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}` : String(iso || '');
}

function finDiasEntre(isoA, isoB) {
  const a = Date.parse(String(isoA).slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(isoB).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/* O histórico vem com a marca da recorrência colada: "SISTEMA IXC (recorrência
   3/6)". Num resumo de oito linhas isso come metade do espaço e não diz nada
   que "3/6" no fim já não diga. */
function finDescricao(l) {
  let t = String(l.historico || '').trim();
  if (!t) t = String(l.plano || '').replace(/^[\d.]+\s*/, '').trim();
  t = t.replace(/\s*\(recorr[êe]ncia\s*(\d+\/\d+)\)\s*/i, ' $1 ')
       .replace(/\s*\[ESTORNADO[^\]]*\]\s*/i, ' (estornado)')
       .replace(/\s+/g, ' ').trim();
  if (l.parcial) t += ' (parcial)';
  return t || 'Sem descrição';
}

/* Os títulos em aberto, separados como quem paga precisa ver: o que já passou,
   o que vence hoje e o que vence na janela.

   O mesmo recorte da tela: status "A Pagar", fora os deletados e cancelados.
   Estornado NÃO sai — estorno devolve o título para aberto, e ele é dívida de
   novo; o MoviOne conta, aqui conta igual. Valor é `a_pagar`, que num título
   parcial já é o saldo restante. */
async function contasAPagar(e, { hojeISO, dias }) {
  const limite = new Date(Date.parse(hojeISO + 'T00:00:00Z') + (dias || 0) * 86400000)
    .toISOString().slice(0, 10);
  const linhas = await sb(e,
    'lancamentos?status=eq.' + encodeURIComponent('A Pagar')
    + `&data=lte.${limite}`
    + '&select=id,data,historico,plano,conta,a_pagar,parcial,valor_total_titulo,deletado,cancelado'
    + '&order=data.asc&limit=1000') || [];

  const item = l => ({
    id: l.id, data: String(l.data || '').slice(0, 10),
    valor: Number(l.a_pagar) || 0, descricao: finDescricao(l),
    conta: l.conta || '', parcial: !!l.parcial,
  });
  const abertos = linhas
    .filter(l => !l.deletado && !l.cancelado && l.data && (Number(l.a_pagar) || 0) > 0)
    .map(item);

  const vencidas = abertos.filter(x => x.data < hojeISO)
    .map(x => ({ ...x, atraso: finDiasEntre(x.data, hojeISO) }));
  const hoje     = abertos.filter(x => x.data === hojeISO);
  const proximas = abertos.filter(x => x.data > hojeISO);
  const soma = a => a.reduce((s, x) => s + x.valor, 0);

  return {
    vencidas, hoje, proximas, limite,
    total: { vencidas: soma(vencidas), hoje: soma(hoje), proximas: soma(proximas) },
  };
}

const FIN_DIA_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const FIN_SEMANA_CURTA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/* As mesmas faixas de atraso do "Aging — A Pagar" do MoviOne. São as mesmas
   de propósito: quem lê a mensagem às 8 da manhã e abre a tela às 9 tem de
   ver a mesma divisão, com os mesmos números. */
const FIN_FAIXAS = [
  { rotulo: '1 a 15 dias',  min: 1,  max: 15 },
  { rotulo: '16 a 30 dias', min: 16, max: 30 },
  { rotulo: '31 a 60 dias', min: 31, max: 60 },
  { rotulo: 'mais de 60 dias', min: 61, max: 999999 },
];

/* Abaixo disto a lista inteira cabe e vale mais que qualquer resumo: com
   três títulos vencidos, dividir em faixas seria três faixas de um. */
const FIN_DETALHAR_ATE = 4;

/* O texto.

   A primeira versão listava título a título: 21 vencidas viravam 8 linhas
   longas mais "+13 outras", e o resultado era uma parede de texto que ninguém
   lê no celular às 8 da manhã. O problema não era o tamanho da fonte, era a
   falta de divisão.

   Agora cada bloco é dividido pelo que a pergunta pede:

   • VENCIDO responde "qual o tamanho do estrago e o que é mais urgente" —
     então vai por faixa de atraso (as mesmas do aging da tela) e só as
     maiores são nomeadas. Três linhas de faixa dizem mais sobre 21 títulos
     que oito linhas de título;
   • O QUE VEM responde "o que tenho de pagar esta semana" — é agenda, então
     vai por dia, um dia por linha, com o dia da semana na frente. Dia com um
     título só ganha o nome dele de graça;
   • lista curta não é resumida: até quatro títulos, cada um aparece inteiro.

   A ordenação é feita aqui, não confiada ao `order=` da consulta: o texto que
   o dono lê não pode depender de o banco ter devolvido na ordem certa. */
function finTexto(dados, { hojeISO, semana, dias, maxItens }) {
  const porValor = (a, b) => b.valor - a.valor || (a.data < b.data ? -1 : a.data > b.data ? 1 : 0);
  const porData  = (a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0) || b.valor - a.valor;
  const quantos = n => `${n} ${n === 1 ? 'título' : 'títulos'}`;
  const nomeada = x => `${finDinheiro(x.valor)} · ${x.descricao}`;

  const venc = [...dados.vencidas].sort(porValor);
  const hoje = [...dados.hoje].sort(porValor);
  const prox = [...dados.proximas].sort(porData);
  const cabecalho = `💰 *Contas a pagar* · ${FIN_SEMANA_CURTA[semana]} ${finDiaMes(hojeISO)}`;

  if (!venc.length && !hoje.length && !prox.length) {
    return `${cabecalho}

✅ Nada vencido e nada a vencer nos próximos ${dias} dias.`;
  }

  const partes = [cabecalho];

  if (venc.length) {
    const linhas = [`
🔴 *Vencidas* — *${finDinheiro(dados.total.vencidas)}* _(${quantos(venc.length)})_`];
    if (venc.length <= FIN_DETALHAR_ATE) {
      linhas.push(...venc.map(x => `• ${nomeada(x)} _(${x.atraso}d)_`));
    } else {
      // o tamanho do estrago, por faixa
      for (const f of FIN_FAIXAS) {
        const naFaixa = venc.filter(x => x.atraso >= f.min && x.atraso <= f.max);
        if (!naFaixa.length) continue;
        linhas.push(`• ${f.rotulo} — ${finDinheiro(naFaixa.reduce((s, x) => s + x.valor, 0))}`
          + ` _(${naFaixa.length})_`);
      }
      // e o que é mais urgente, pelo nome
      const n = Number(maxItens);
      const top = Number.isFinite(n) && n >= 0 ? Math.floor(n) : FIN_MAX_ITENS;
      if (top) {
        linhas.push(`_maiores_`, ...venc.slice(0, top).map(x => `▸ ${nomeada(x)} _(${x.atraso}d)_`));
      }
    }
    partes.push(linhas.join('\n'));
  }

  if (hoje.length) {
    const linhas = [`
🟠 *Vence hoje* — *${finDinheiro(dados.total.hoje)}* _(${quantos(hoje.length)})_`];
    linhas.push(...hoje.slice(0, FIN_DETALHAR_ATE).map(x => `• ${nomeada(x)}`));
    const resto = hoje.slice(FIN_DETALHAR_ATE);
    if (resto.length) linhas.push(`_e mais ${quantos(resto.length)}_`);
    partes.push(linhas.join('\n'));
  }

  if (prox.length) {
    const linhas = [`
🗓️ *Próximos ${dias} dias* — *${finDinheiro(dados.total.proximas)}*`
      + ` _(${quantos(prox.length)})_`];
    // agenda: um dia por linha. Dia com um título só leva o nome dele.
    const porDia = new Map();
    for (const x of prox) {
      if (!porDia.has(x.data)) porDia.set(x.data, []);
      porDia.get(x.data).push(x);
    }
    for (const [data, itens] of porDia) {
      const soma = itens.reduce((s, x) => s + x.valor, 0);
      const dia = new Date(Date.parse(data + 'T00:00:00Z')).getUTCDay();
      linhas.push(`• ${FIN_SEMANA_CURTA[dia]} ${finDiaMes(data)} — ${finDinheiro(soma)}`
        + (itens.length === 1 ? ` · ${itens[0].descricao}` : ` _(${itens.length})_`));
    }
    partes.push(linhas.join('\n'));
  }

  const total = dados.total.vencidas + dados.total.hoje + dados.total.proximas;
  partes.push(`
*Total: ${finDinheiro(total)}*`
    + `
_Detalhe no MoviOne › Contas a Pagar._`);
  return partes.join('\n');
}

/* ═══════════ MOVIMENTO DE CONTA A PAGAR, NA HORA ═════════════════════════

   O lembrete diário responde "o que devo hoje". Este responde outra coisa:
   "o que mexeram no meu financeiro agora". Baixa, cancelamento e estorno são
   as três operações que tiram ou devolvem dinheiro sem o dono estar junto.

   Quem enfileira NÃO é este código, e sim um gatilho na tabela lancamentos
   (atend_fin_evento). A razão é que o MoviOne muda um título por vários
   caminhos — baixa total, baixa parcial que cria uma linha nova apontando
   para o pai, estorno que ainda ajusta o saldo do pai — e qualquer caminho
   esquecido aqui seria um movimento que ninguém vê. No banco existe um lugar
   só por onde todos passam.

   O gatilho engole os próprios erros de propósito: um aviso que não deu para
   enfileirar não pode derrubar o pagamento de ninguém. */
const FIN_EV_LOTE = 25;   // por passada; o resto fica para a próxima

const FIN_EV_ROTULO = {
  pago:      { icone: '✅', titulo: 'Baixa',       verbo: 'baixado' },
  cancelado: { icone: '🚫', titulo: 'Cancelamento', verbo: 'cancelado' },
  estornado: { icone: '↩️', titulo: 'Estorno',     verbo: 'estornado' },
};

/* O histórico guarda HTML de verdade: o cancelamento grava
   `[CANCELADO 25/08/2026 — era <span class="val-monetario">R$ 100,00</span>]`.
   No WhatsApp isso sairia com as tags à mostra. */
function finSemHtml(t) {
  return String(t || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/* A baixa parcial escreve a conta inteira no histórico:
   "COMBUSTIVEL (recorrência 3/6) — Baixa parcial R$ 30,00 de R$ 160,00 (X)".
   O valor já vai no cabeçalho da linha; aqui fica só a identidade do título. */
function finDescricaoEvento(ev) {
  let t = finSemHtml(ev.descricao);
  t = t.replace(/\s*\[(CANCELADO|ESTORNADO)[^\]]*\]\s*/gi, ' ')
       .replace(/\s*—\s*Baixa parcial[^(]*/i, ' ')
       .replace(/\s*\(recorr[êe]ncia\s*(\d+\/\d+)\)\s*/i, ' $1 ')
       .replace(/\s+/g, ' ').trim();
  return t || 'Sem descrição';
}

/* Quem fez. Cancelamento e estorno gravam o e-mail na própria linha; a baixa
   não grava ninguém, mas a auditoria do MoviOne grava — é de lá que sai. */
async function finAutores(e, eventos) {
  const emails = new Set(eventos.map(x => x.autor_email).filter(Boolean));
  const semAutor = eventos.filter(x => !x.autor_email && x.lancamento_id);

  if (semAutor.length) {
    const ids = [...new Set(semAutor.map(x => String(x.lancamento_id)))];
    const desde = new Date(Math.min(...semAutor.map(x => Date.parse(x.ocorrido_em) || Date.now())) - 300e3);
    const aud = await sb(e,
      'auditoria?registro_tabela=eq.lancamentos'
      + `&registro_id=in.(${ids.map(encodeURIComponent).join(',')})`
      + `&created_at=gte.${desde.toISOString()}`
      + '&select=registro_id,usuario_nome,usuario_email,acao,created_at&order=created_at.desc&limit=200')
      .catch(() => []);
    const porId = new Map();
    for (const a of aud || []) if (!porId.has(String(a.registro_id))) porId.set(String(a.registro_id), a);
    for (const ev of semAutor) {
      const a = porId.get(String(ev.lancamento_id));
      if (a) { ev._autorNome = a.usuario_nome || null; ev.autor_email = a.usuario_email || null; }
      if (ev.autor_email) emails.add(ev.autor_email);
    }
  }

  if (emails.size) {
    const perfis = await sb(e,
      `perfis?email=in.(${[...emails].map(encodeURIComponent).join(',')})&select=email,nome&limit=50`)
      .catch(() => []);
    const porEmail = new Map((perfis || []).map(p => [String(p.email || '').toLowerCase(), p.nome]));
    for (const ev of eventos) {
      if (ev._autorNome) continue;
      const n = porEmail.get(String(ev.autor_email || '').toLowerCase());
      // sem cadastro, o começo do e-mail já diz quem é melhor que nada
      ev._autorNome = n || (ev.autor_email ? String(ev.autor_email).split('@')[0] : null);
    }
  }
  return eventos;
}

function finHoraCurta(iso, fuso) {
  const p = partesNoFuso(new Date(iso || Date.now()), fuso);
  return `${String(Math.floor(p.minutos / 60)).padStart(2, '0')}:${String(p.minutos % 60).padStart(2, '0')}`;
}

/* Um movimento só: cabe detalhe. Vários: cabe uma linha cada. */
function finTextoEventos(eventos, { fuso }) {
  const nomes = [...new Set(eventos.map(x => x._autorNome).filter(Boolean))];

  if (eventos.length === 1) {
    const ev = eventos[0];
    const r = FIN_EV_ROTULO[ev.evento] || FIN_EV_ROTULO.pago;
    const linhas = [
      `${r.icone} *${r.titulo}${ev.parcial ? ' parcial' : ''} · ${finDinheiro(ev.valor)}*`,
      finDescricaoEvento(ev),
    ];
    const pe = [];
    if (ev.conta) pe.push(`🏦 ${ev.conta}`);
    if (ev.vencimento) pe.push(`🗓️ venc. ${finDiaMes(ev.vencimento)}`);
    if (pe.length) linhas.push(pe.join(' · '));
    linhas.push(`👤 ${nomes[0] || 'sistema'} · ${finHoraCurta(ev.ocorrido_em, fuso)}`);
    return linhas.join('\n');
  }

  const linhas = [`📌 *Contas a pagar · ${eventos.length} movimentos*`];
  for (const ev of eventos) {
    const r = FIN_EV_ROTULO[ev.evento] || FIN_EV_ROTULO.pago;
    linhas.push(`${r.icone} ${r.titulo}${ev.parcial ? ' parcial' : ''} *${finDinheiro(ev.valor)}*`
      + ` · ${finDescricaoEvento(ev)}`
      + (ev.conta ? ` _(${ev.conta})_` : ''));
  }
  linhas.push(`_${nomes.length ? nomes.join(', ') : 'sistema'} · `
    + `${finHoraCurta(eventos[eventos.length - 1].ocorrido_em, fuso)}_`);
  return linhas.join('\n');
}

/* Esvazia a fila. Roda no mesmo cron do resto: com o painel aberto isso é a
   cada 3 minutos, o que na prática é "na hora". */
async function avisarMovimentosContas(e) {
  const pendentes = await sb(e,
    'atend_financeiro_eventos?status=eq.pendente&select=*'
    + `&order=ocorrido_em.asc&limit=${FIN_EV_LOTE}`).catch(() => []);
  if (!pendentes || !pendentes.length) return { movimentos: 'nada na fila' };

  const cfg = await finCfg(e);
  const destinos = [...new Set((Array.isArray(cfg.destinatarios) ? cfg.destinatarios : [])
    .map(d => normalizarFone(typeof d === 'string' ? d : (d && d.telefone) || ''))
    .filter(f => f && f.length >= 12))];

  const descartar = async (motivo) => {
    const ids = pendentes.map(x => x.id).join(',');
    await sb(e, `atend_financeiro_eventos?id=in.(${ids})`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: { status: 'pulado', erro: motivo, enviado_em: new Date().toISOString() },
    }).catch(err => console.error('[movimentos] descarte:', err.message));
  };
  // desligado não acumula: senão, ligar um mês depois despejaria o mês inteiro
  if (cfg.eventos_ativo !== true) { await descartar('aviso de movimento desligado'); return { movimentos: 'desligado', descartados: pendentes.length }; }
  if (!destinos.length)           { await descartar('sem destinatário'); return { movimentos: 'sem destinatário', descartados: pendentes.length }; }

  await finAutores(e, pendentes);
  const texto = finTextoEventos(pendentes, { fuso: cfg.fuso });
  const ids = pendentes.map(x => x.id).join(',');

  // MARCA ANTES DE ENVIAR: duas passadas do cron ao mesmo tempo pegariam a
  // mesma fila e o dono receberia o movimento duas vezes
  let reservados = [];
  try {
    reservados = await sb(e, `atend_financeiro_eventos?id=in.(${ids})&status=eq.pendente`, {
      method: 'PATCH', prefer: 'return=representation', body: { status: 'enviando' },
    });
  } catch (err) {
    console.error('[movimentos] reserva:', err.message);
    return { movimentos: 'erro', erro: err.message };
  }
  if (!reservados || !reservados.length) return { movimentos: 'outra passada já pegou' };

  let enviados = 0, falhas = 0, waId = null, erro = null;
  for (const fone of destinos) {
    try { const env = await waEnviar(e, fone, texto); enviados++; waId = waId || idDaEvolution(env); }
    catch (err) { falhas++; erro = err.message; console.error('[movimentos] envio:', err.message); }
  }

  await sb(e, `atend_financeiro_eventos?id=in.(${reservados.map(x => x.id).join(',')})`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: enviados
      ? { status: 'enviado', enviado_em: new Date().toISOString(), wa_id: waId }
      // ninguém recebeu: volta para a fila e a próxima passada tenta de novo
      : { status: 'pendente', erro: String(erro || '').slice(0, 300) },
  }).catch(err => console.error('[movimentos] baixa:', err.message));

  return { movimentos: enviados ? 'ok' : 'falhou', eventos: reservados.length, enviados, falhas };
}

/* LEMBRETE × WHATSAPP FORA DO AR
   Cada lembrete sai uma vez por dia e por número (a linha do dia é a trava).
   Em 25 e 26/12/2026 o WhatsApp estava desconectado às 8h: a tentativa falhou,
   a linha ficou como "erro" e segurou o resto do dia — em 26/12 ele voltou às
   8h47 e o lembrete não saiu mais. Agora:
     • com o WhatsApp fora do ar, nem tenta: espera voltar (nada é gravado);
     • se falhar mesmo assim, por causa dele, a MESMA linha é retomada;
     • passou das 21h, fica para o dia seguinte: lembrete não acorda ninguém. */
const AVISO_ATE = 21 * 60;
const passouDaHora = (minutos, alvo) => minutos > Math.max(AVISO_ATE, alvo + 60);

/* O WhatsApp responde? Consultar um número passa pela mesma conexão do envio e não
   manda nada a ninguém. */
async function whatsappResponde(e, fone) {
  try {
    const r = await fetchComPrazo(`${e.EVO_URL}/chat/whatsappNumbers/${e.EVO_INST}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY }, body: JSON.stringify({ numbers: [numeroWa(fone)] }) }, 8000);
    return r.status < 500;
  } catch (err) { console.error('[cobranca auto] WhatsApp sem responder:', err.message); return false; }
}
/* Quem sabe é o monitor (uma linha no banco), não custa uma ida à Evolution.
   Se ele não olhou há pouco, não vale como resposta: segue e tenta. */
async function whatsappForaDoAr(e) {
  const m = await sbUm(e, 'atend_whatsapp_monitor?id=eq.1&select=estado,checado_em').catch(() => null);
  return !!m && !!m.estado && m.estado !== 'open' && Date.now() - Date.parse(m.checado_em || 0) < 15 * 60000;
}

/* Falhou por causa da conexão (e não do número, nem por demora — aí pode ter
   chegado): vale tentar de novo. */
const falhaDaConexao = erro => /DESCONECTADO|instância do WhatsApp não existe|servidor do WhatsApp|está conectado, mas o envio falhou|^fetch failed|^Evolution 5\d\d/i.test(String(erro || ''));
function faltaAvisar(linhasDoDia, destino) {
  const dele = (linhasDoDia || []).filter(x => String(x.destino) === destino);
  return !dele.length || (dele.every(x => x.status === 'erro') && dele.some(x => falhaDaConexao(x.erro)));
}
/* Pega a linha que falhou. `status=eq.erro` é a trava: duas rodadas ao mesmo
   tempo, e só uma leva. */
async function retomarAviso(e, tabela, linha, filtro = '') {
  const { dia, destino, ...resto } = linha;
  const r = await sb(e, `${tabela}?dia=eq.${dia}&destino=eq.${encodeURIComponent(destino)}&status=eq.erro${filtro}`, {
    method: 'PATCH', prefer: 'return=representation', body: { ...resto, erro: null, wa_id: null, criado_em: new Date().toISOString() },
  }).catch(err => { console.error('[lembrete] retomar:', err.message); return null; });
  return Array.isArray(r) && r.length ? r[0] : null;
}

/* A rotina diária. Chamada pelo cron; também pelo botão "Enviar agora" da
   tela, aí com `forcar` — o operador que aperta o botão quer a mensagem agora,
   mesmo que a do dia já tenha saído. */
async function avisarContasAPagar(e, { forcar = false } = {}) {
  const cfg = await finCfg(e);
  if (!forcar && cfg.ativo !== true) return { contas: 'desligado' };

  const destinos = [...new Set((Array.isArray(cfg.destinatarios) ? cfg.destinatarios : [])
    .map(d => normalizarFone(typeof d === 'string' ? d : (d && d.telefone) || ''))
    .filter(f => f && f.length >= 12))];
  if (!destinos.length) return { contas: 'sem destinatário' };

  const agora = partesNoFuso(new Date(), cfg.fuso);
  let jaHoje = null;

  if (!forcar) {
    const diasOk = Array.isArray(cfg.dias_semana) && cfg.dias_semana.length
      ? cfg.dias_semana : [0, 1, 2, 3, 4, 5, 6];
    if (!diasOk.includes(agora.semana)) return { contas: 'hoje não é dia de enviar' };

    // a hora é do fuso do provedor: em UTC, "08:00" sairia às 5 da manhã
    const [hc, mc] = String(cfg.hora || '08:00').split(':').map(Number);
    const alvo = (Number.isFinite(hc) ? hc : 8) * 60 + (Number.isFinite(mc) ? mc : 0);
    if (agora.minutos < alvo) return { contas: 'antes da hora', hora: cfg.hora || '08:00' };
    if (passouDaHora(agora.minutos, alvo)) return { contas: 'passou da hora: fica para amanhã' };

    // o resumo do dia já saiu para todos: não relê os lançamentos (eram até
    // 1.000 linhas a cada 2 minutos, o dia todo, só para levar o 409 da trava
    // de dia + destino)
    jaHoje = await sb(e, `atend_financeiro_envios?dia=eq.${agora.iso}&select=destino,status,erro`).catch(() => null);
    if (Array.isArray(jaHoje) && !destinos.some(d => faltaAvisar(jaHoje, d))) return { contas: 'já enviado hoje' };
    if (await whatsappForaDoAr(e)) return { contas: 'WhatsApp fora do ar: sai quando ele voltar' };
    // dia sem nada a avisar: olha de novo a cada 15 min (todas as instâncias)
    if (!(await pegarTrava(e, 'contas_a_pagar', 900))) return { contas: 'aguardando a próxima rodada' };
  }

  const dias = Math.max(0, Number(cfg.dias) || FIN_DIAS_PADRAO);
  const dados = await contasAPagar(e, { hojeISO: agora.iso, dias });
  const nada = !dados.vencidas.length && !dados.hoje.length && !dados.proximas.length;
  // silêncio quando não há nada é de propósito: aviso diário que não traz
  // notícia vira aviso que ninguém abre — e aí o dia que importa passa batido
  if (nada && !forcar && cfg.avisar_sem_contas !== true) return { contas: 'nada a avisar' };

  const texto = finTexto(dados, {
    hojeISO: agora.iso, semana: agora.semana, dias, maxItens: cfg.max_itens,
  });

  let enviados = 0, falhas = 0, jaEnviados = 0;
  for (const fone of destinos) {
    if (Array.isArray(jaHoje) && !faltaAvisar(jaHoje, fone)) { jaEnviados++; continue; }
    // REIVINDICA ANTES DE ENVIAR: unique(dia, destino) é o mutex
    const linha = {
      dia: agora.iso, destino: fone, status: 'enviando', manual: !!forcar,
      vencidas: dados.vencidas.length, vencidas_valor: dados.total.vencidas,
      vence_hoje: dados.hoje.length, hoje_valor: dados.total.hoje,
      proximas: dados.proximas.length, proximas_valor: dados.total.proximas,
    };
    let claim = null;
    try {
      claim = await sbUm(e, 'atend_financeiro_envios', { method: 'POST', prefer: 'return=representation', body: linha });
    } catch (err) {
      if (!/\b409\b|23505|duplicate key/i.test(err.message || '')) {
        console.error('[contas a pagar] claim:', err.message);
        falhas++; continue;
      }
      claim = await retomarAviso(e, 'atend_financeiro_envios', linha, '&manual=is.false');
      if (!claim) { jaEnviados++; continue; }
    }
    if (!claim) { falhas++; continue; }

    try {
      const envio = await waEnviar(e, fone, texto);
      enviados++;
      await sb(e, `atend_financeiro_envios?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'enviado', enviado_em: new Date().toISOString(), wa_id: idDaEvolution(envio) },
      }).catch(() => {});
    } catch (err) {
      falhas++;
      console.error('[contas a pagar] envio:', err.message);
      await sb(e, `atend_financeiro_envios?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'erro', erro: String(err.message || '').slice(0, 300) },
      }).catch(() => {});
    }
  }

  return {
    contas: 'ok', enviados, falhas, ja_enviados: jaEnviados,
    vencidas: dados.vencidas.length, vencidas_valor: dados.total.vencidas,
    vence_hoje: dados.hoje.length, proximas: dados.proximas.length,
  };
}

// ============================================================================
// FROTA — documentos (IPVA, licenciamento, seguro, CNH...) e manutenções vencidos
// ou perto de vencer. Mesmos números, dias e hora do lembrete de contas a pagar,
// numa mensagem separada e só quando há o que avisar. A regra é a do banco
// (frota_pendencias), a mesma do contador do menu Veículos no MoviOne.
// ============================================================================
const FROTA_DIAS = 30;          // manutenção por data: avisa 30 dias antes (por km: 500 km)
const FROTA_MAX_ITENS = 8;      // linhas nomeadas na mensagem; o resto vira "e mais N"

async function frotaPendencias(e, hojeISO) {
  const r = await sb(e, 'rpc/frota_pendencias', { method: 'POST', body: { p_hoje: hojeISO, p_dias: FROTA_DIAS } });
  return Array.isArray(r) ? r : [];
}

function frotaKm(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' km';
}

function frotaLinha(p, hojeISO) {
  const desc = String(p.descricao || '').trim();
  // CNH já traz o nome do condutor na descrição; os demais levam a placa na frente
  const quem = p.placa && !desc.includes(p.placa) ? `${p.placa} · ` : '';
  const prazo = [];
  if (p.vencimento) {
    const dias = Math.round((Date.parse(p.vencimento + 'T00:00:00Z') - Date.parse(hojeISO + 'T00:00:00Z')) / 86400000);
    prazo.push(dias < 0 ? `venceu ${finDiaMes(p.vencimento)} _(${-dias}d)_` : dias === 0 ? 'vence *hoje*'
      : `${finDiaMes(p.vencimento)} _(em ${dias}d)_`);
  }
  if (p.km_previsto != null) prazo.push(`${frotaKm(p.km_previsto)} _(atual ${frotaKm(p.km_atual)})_`);
  return `• ${quem}${desc}${prazo.length ? ' — ' + prazo.join(' ou ') : ''}`;
}

function frotaTexto(linhas, { iso, semana }) {
  const ordem = (a, b) => String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999'))
    || String(a.placa || '').localeCompare(String(b.placa || ''));
  const venc = linhas.filter(p => p.situacao === 'vencido').sort(ordem);
  const prox = linhas.filter(p => p.situacao !== 'vencido').sort(ordem);
  const partes = [`🚗 *Frota* · ${FIN_SEMANA_CURTA[semana]} ${finDiaMes(iso)}`];
  let vagas = FROTA_MAX_ITENS;
  const bloco = (titulo, itens) => {
    if (!itens.length) return;
    const nomeados = itens.slice(0, Math.max(vagas, 1));
    vagas -= nomeados.length;
    const resto = itens.length - nomeados.length;
    partes.push([`\n${titulo} _(${itens.length})_`, ...nomeados.map(p => frotaLinha(p, iso)),
      ...(resto > 0 ? [`_e mais ${resto}_`] : [])].join('\n'));
  };
  bloco('🔴 *Vencidos*', venc);
  bloco('🟡 *Perto de vencer*', prox);
  partes.push('\n_Detalhes e baixa em MoviOne › Veículos._');
  return partes.join('\n');
}

async function avisarFrota(e, { forcar = false } = {}) {
  const cfg = await finCfg(e);
  if (cfg.frota_ativo === false) return { frota: 'desligado' };
  if (!forcar && cfg.ativo !== true) return { frota: 'lembrete desligado' };

  const destinos = [...new Set((Array.isArray(cfg.destinatarios) ? cfg.destinatarios : [])
    .map(d => normalizarFone(typeof d === 'string' ? d : (d && d.telefone) || ''))
    .filter(f => f && f.length >= 12))];
  if (!destinos.length) return { frota: 'sem destinatário' };

  const agora = partesNoFuso(new Date(), cfg.fuso);
  let jaHoje = null;
  if (!forcar) {
    const diasOk = Array.isArray(cfg.dias_semana) && cfg.dias_semana.length ? cfg.dias_semana : [0, 1, 2, 3, 4, 5, 6];
    if (!diasOk.includes(agora.semana)) return { frota: 'hoje não é dia de enviar' };
    const [hc, mc] = String(cfg.hora || '08:00').split(':').map(Number);
    const alvo = (Number.isFinite(hc) ? hc : 8) * 60 + (Number.isFinite(mc) ? mc : 0);
    if (agora.minutos < alvo) return { frota: 'antes da hora' };
    if (passouDaHora(agora.minutos, alvo)) return { frota: 'passou da hora: fica para amanhã' };
    jaHoje = await sb(e, `frota_avisos_envios?dia=eq.${agora.iso}&select=destino,status,erro`).catch(() => null);
    if (Array.isArray(jaHoje) && !destinos.some(d => faltaAvisar(jaHoje, d))) return { frota: 'já enviado hoje' };
    // WhatsApp fora do ar: espera voltar (ver o lembrete de contas a pagar)
    if (await whatsappForaDoAr(e)) return { frota: 'WhatsApp fora do ar: sai quando ele voltar' };
    if (!(await pegarTrava(e, 'frota_aviso', 900))) return { frota: 'aguardando a próxima rodada' };
  }

  let linhas;
  try { linhas = await frotaPendencias(e, agora.iso); }
  catch (err) {
    // banco sem a estrutura da frota (infra/frota-v2.sql): não é erro do lembrete
    if (/frota_pendencias|PGRST202|42883|PGRST205|42P01/.test(err.message || '')) return { frota: 'sem a estrutura da frota' };
    throw err;
  }
  if (!linhas.length) return { frota: 'nada a avisar' };
  const vencidos = linhas.filter(p => p.situacao === 'vencido').length;
  const texto = frotaTexto(linhas, agora);

  let enviados = 0, falhas = 0, jaEnviados = 0;
  for (const fone of destinos) {
    if (Array.isArray(jaHoje) && !faltaAvisar(jaHoje, fone)) { jaEnviados++; continue; }
    // unique(dia, destino) é a trava: duas passadas do cron não mandam duas vezes
    const linha = { dia: agora.iso, destino: fone, status: 'enviando', manual: !!forcar, vencidos, proximos: linhas.length - vencidos };
    let claim = null;
    try {
      claim = await sbUm(e, 'frota_avisos_envios', { method: 'POST', prefer: 'return=representation', body: linha });
    } catch (err) {
      if (!/\b409\b|23505|duplicate key/i.test(err.message || '')) {
        console.error('[frota] claim:', err.message);
        falhas++; continue;
      }
      claim = await retomarAviso(e, 'frota_avisos_envios', linha);
      if (!claim) { jaEnviados++; continue; }
    }
    if (!claim) { falhas++; continue; }
    try {
      const envio = await waEnviar(e, fone, texto);
      enviados++;
      await sb(e, `frota_avisos_envios?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'enviado', enviado_em: new Date().toISOString(), wa_id: idDaEvolution(envio) },
      }).catch(() => {});
    } catch (err) {
      falhas++;
      console.error('[frota] envio:', err.message);
      await sb(e, `frota_avisos_envios?id=eq.${claim.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'erro', erro: String(err.message || '').slice(0, 300) },
      }).catch(() => {});
    }
  }
  return { frota: 'ok', enviados, falhas, ja_enviados: jaEnviados, vencidos, proximos: linhas.length - vencidos };
}

/* QUE HORAS SÃO PARA QUEM VAI RECEBER

   O servidor da Vercel roda em UTC. `new Date().getHours()` lá devolve 08
   quando no Rio Grande do Norte são 05 da manhã — e a janela de cobrança,
   configurada como 08:00 às 20:00, virava 05:00 às 17:00 na casa do cliente.
   Medido na base: das 209 cobranças dos últimos 14 dias, 62 saíram às 05h e
   nenhuma depois das 09h. O cliente acordava com a cobrança.

   Quem lê a janela na tela está no navegador, no fuso certo, e por isso o
   erro nunca apareceu para quem configurou: só existia do lado do servidor.

   Toda decisão de horário passa por aqui. */
function janelaAgoraISP(agora) {
  const p = partesNoFuso(agora || new Date(), TZ_ISP);
  return {
    semana: p.semana,
    hora: Math.floor(p.minutos / 60),
    hm: String(Math.floor(p.minutos / 60)).padStart(2, '0') + ':'
      + String(p.minutos % 60).padStart(2, '0'),
  };
}
// o "agora" das regras de cobrança (api/_cobranca.js), no fuso de quem recebe
function agoraDaCobranca(quando) {
  const d = quando || new Date(), p = partesNoFuso(d, TZ_ISP);
  return { iso: p.iso, semana: p.semana, hm: minParaHm(p.minutos), ms: d.getTime() };
}
const inicioDoDiaISP = iso => new Date(iso + 'T00:00:00-03:00').toISOString();

/* Fatura → contrato do IXC ('' = avulsa, fora de contrato). */
const contratoDaFatura = f => { const c = String((f && f.id_contrato) || '').trim(); return c && c !== '0' ? c : ''; };

const COB_TRILHAS_AUTO = ['faturamento', 'risco', 'recuperacao'];
async function configDaCobranca(e) {
  const [linha, horario] = await Promise.all([
    sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados'),
    // feriados municipais e estaduais: os mesmos cadastrados no horário do MoviTalk
    sbUm(e, 'atend_horario_config?id=eq.1&select=dados').catch(() => null),
  ]);
  return { cfg: (linha && linha.dados) || {}, feriados: (horario && horario.dados && horario.dados.feriados) || [] };
}

/* OS TÍTULOS EM ABERTO
   Vêm do espelho do IXC (ixc_areceber, atualizado a cada 15 min): escolher quem
   recebe não custa uma ida ao IXC com milhares de faturas. Se o espelho parou,
   lê direto do IXC. Nos dois casos cada fatura é reconferida no IXC na hora de
   mandar (conferirFatura): quem pagou há 5 minutos não é cobrado. */
const ESPELHO_VELHO_MS = 3 * 3600e3;
async function faturasEmAberto(e, inicio, fim, { direto = false } = {}) {      // direto: só a conferência pede, para comparar o IXC com a cópia
  const c = await sbUm(e, 'ixc_sync_config?select=receber_em&limit=1').catch(() => null);
  const lida = Date.parse((c && c.receber_em) || '');
  if (!direto && Number.isFinite(lida) && Date.now() - lida < ESPELHO_VELHO_MS) {
    const l = [];
    for (let de = 0; ; de += 1000) {          // o banco devolve no máximo 1.000 por vez
      const parte = await sb(e, `ixc_areceber?status=in.(A,P)&removido=is.false&aberto=gt.0&vencimento=gte.${inicio}&vencimento=lte.${fim}`
        + `&select=id,ixc_cliente_id,ixc_contrato_id,vencimento,valor,aberto&order=vencimento.asc,id.asc&limit=1000&offset=${de}`) || [];
      l.push(...parte); if (parte.length < 1000) break;
    }
    return { origem: 'espelho', lido_em: c.receber_em, faturas: l.map(f => ({ id: String(f.id), cliente: String(f.ixc_cliente_id || ''),
      contrato: String(f.ixc_contrato_id || ''), vencimento: f.vencimento, valor: Number(f.valor), aberto: Number(f.aberto) })) };
  }
  return { origem: 'ixc', lido_em: new Date().toISOString(), faturas: emAbertoDoIxc(await faturasDoIxc(e, 'fn_areceber.data_vencimento', inicio, '>='), fim) };
}
// resposta sem a lista é erro do IXC, e não "ninguém deve"
function faturasDaResposta(d) {
  if (Array.isArray(d && d.registros)) return d.registros;
  if (d && String(d.total) === '0') return [];
  throw new Error(`O IXC não devolveu as faturas${d && d.message ? `: ${String(d.message).slice(0, 120)}` : ''}.`);
}
const emAbertoDoIxc = (l, fim) => l.filter(f => /^\d+$/.test(String(f.id)) && !['R', 'C'].includes(String(f.status || '').toUpperCase()) && String(f.data_vencimento || '').slice(0, 10) <= fim)
  .map(f => ({ id: String(f.id), cliente: String(f.id_cliente || ''), contrato: contratoDaFatura(f), vencimento: String(f.data_vencimento).slice(0, 10), valor: numeroIXC(f.valor), aberto: valorEmAbertoIXC(f) }))
  .filter(f => f.aberto > 0);
/* Página por página até o total que o IXC informa, em ordem de id (pela data, as do mesmo
   dia trocam de lugar entre uma página e outra). Se não vier tudo, é erro: lista pela
   metade não serve para cobrar nem para bloquear. */
async function faturasDoIxc(e, qtype, query, oper) {
  const l = new Map(); let primeira = null;
  for (let pagina = 1; ; pagina++) {
    const d = await ixc(e, 'fn_areceber', { qtype, query, oper, page: String(pagina), rp: '1000', sortname: 'fn_areceber.id', sortorder: 'asc' });
    const r = faturasDaResposta(d), total = Number(d.total) || 0; r.forEach(f => l.set(String(f.id), f));
    if (l.size >= total) return [...l.values()];
    if (!r.length || String(r[0].id) === primeira || pagina >= 10) throw new Error(`O IXC entregou ${l.size} de ${total} faturas.`);
    primeira = String(r[0].id);
  }
}
/* TODAS as vencidas, direto no IXC: só as em aberto (A) e as pagas em parte (P). Pedir
   "vencimento desde 2010" trazia só as mais antigas: as de hoje ficavam de fora, e quem
   devia aparecia em "Religar". */
async function vencidasNoIxc(e, fim) {
  const [a, p] = await Promise.all(['A', 'P'].map(x => faturasDoIxc(e, 'fn_areceber.status', x, '=')));
  return { origem: 'ixc', lido_em: new Date().toISOString(), faturas: emAbertoDoIxc(a.concat(p), fim) };
}

/* DE QUEM É O TELEFONE
   Quando o mesmo número está no cadastro de dois clientes ativos com CPF diferente,
   a cobrança de um pode chegar ao outro, com nome e valor. Ela espera a equipe
   confirmar de quem é (fone_confirmado; trocou o número no cadastro, confirma de novo). */
async function telefonesRepetidos(e) {
  const [rep, conf] = await Promise.all([sb(e, 'rpc/cobranca_fones_repetidos', { method: 'POST', body: {} }),
    sb(e, 'atend_cobranca_clientes?fone_confirmado=not.is.null&select=cliente_ixc_id,fone_confirmado&limit=1000')]);
  const outros = new Map((rep || []).map(x => [String(x.ixc_id), x.outros || []])), certo = new Map((conf || []).map(x => [String(x.cliente_ixc_id), variantesFone(x.fone_confirmado)]));
  const confirmado = (cli, fone) => variantesFone(fone).some(v => (certo.get(String(cli)) || []).includes(v));
  return { outros, confirmado, semDono: (cli, fone) => outros.has(String(cli)) && !confirmado(cli, fone) };
}
// para a tela: cada cliente nessa situação, os outros donos e se já foi confirmado
async function telefonesDeMaisDeUm(e) {
  const rep = await telefonesRepetidos(e), ids = [...rep.outros.keys()].filter(x => /^\d+$/.test(x));
  if (!ids.length) return [];
  const l = await sb(e, `clientes?ixc_id=in.(${ids.join(',')})&select=ixc_id,whatsapp,tel1&limit=1000`);
  return (l || []).map(c => ({ cliente: String(c.ixc_id), outros: rep.outros.get(String(c.ixc_id)), final: foneDaCobranca(c).slice(-4), confirmado: rep.confirmado(c.ixc_id, foneDaCobranca(c)) }));
}
// a cobrança usa este número (o mesmo da função do banco)
const foneDaCobranca = c => normalizarFone((c && (c.whatsapp || c.tel1)) || '');

/* Antes de mandar pela tela: quem pediu para não receber não recebe, e o telefone
   tem de ser o do cadastro daquele cliente, e só dele (ou já confirmado). */
async function impedeEnvio(e, { fone, cliente }) {
  const formas = variantesFone(fone);
  const [linha, nao, c] = await Promise.all([sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados'),
    sbUm(e, `atend_cobranca_optout?contato_fone=in.(${formas.join(',')})&select=motivo&limit=1`),
    cliente ? sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(cliente)}&select=whatsapp,tel1,tel2&limit=1`) : null]);
  const semWhats = !!nao && /^Número sem WhatsApp/.test(String(nao.motivo || ''));
  if (semWhats) return { nao_perturbe: true, error: 'Este número não tem WhatsApp. Corrija o telefone no IXC. Nada foi enviado.' };
  if (nao && !(linha && linha.dados && linha.dados.respeitar_optout === false)) return { nao_perturbe: true, error: 'Este cliente está na lista "não perturbe". Nada foi enviado.' };
  if (!c) return null;
  const dele = [c.whatsapp, c.tel1, c.tel2].filter(Boolean).flatMap(variantesFone);
  if (!formas.some(f => dele.includes(f))) return { outro_fone: true, error: 'O telefone deste cliente mudou no cadastro. Atualize a tela. Nada foi enviado.' };
  const rep = await telefonesRepetidos(e);
  if (!rep.semDono(cliente, fone)) return null;
  const quem = rep.outros.get(String(cliente)).map(x => x.nome);
  return { fone_repetido: true, outros: quem, error: `Este telefone também está no cadastro de ${quem.join(' e ')}. Confirme de quem é antes de cobrar. Nada foi enviado.` };
}

/* Tudo o que as regras precisam, só dos clientes com fatura na janela. Pedir a
   base inteira não serve: a API devolve no máximo 1.000 linhas por vez, e o
   cliente que ficava depois delas não tinha telefone e era pulado calado. */
async function dadosDaCobranca(e, { cfg, regua, agora, feriados = [], ate = 0, comAnalise = cfg.ia_lembrete === true, direto = false }) {
  // os modos por score e os textos aprovados deles (só valem com cfg.modo_score)
  const porScore = cfg.modo_score === true;
  const [modos, textos] = porScore ? await Promise.all([sb(e, 'atend_cobranca_modos?select=faixa,passos,intervalo_dias,max_mes&order=faixa.asc'),
    sb(e, 'atend_cobranca_textos?status=eq.aprovado&select=id,faixa,dias,situacao,texto&order=id.asc&limit=1000')]) : [null, null];
  const diasRegua = regua.map(x => Number(x.dias) || 0).concat((modos || []).flatMap(m => (m.passos || []).map(x => Number(x.dias) || 0)));
  const folga = Number(cfg.habito_folga_teto ?? 5) + Number(cfg.habito_folga_dias ?? 1);
  const diaMais = n => new Date(Date.parse(agora.iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const janela = [diaMais(-(Math.max(0, ...diasRegua) + folga + 2)), diaMais(1 - Math.min(0, ...diasRegua) + ate)];
  const { faturas, origem, lido_em } = await faturasEmAberto(e, janela[0], janela[1], { direto });
  const ids = [...new Set(faturas.map(f => f.cliente))].filter(x => /^\d+$/.test(x));
  const por = async (n, caminho) => {
    const lotes = []; for (let i = 0; i < ids.length; i += n) lotes.push(ids.slice(i, i + n).join(','));
    return (await Promise.all(lotes.map(l => sb(e, caminho(l))))).flat().filter(Boolean);
  };
  const desde90 = new Date(agora.ms - 90 * 864e5).toISOString();
  const [contratos, clientes, perfis, envios, optout, abertas, combinados, repetidos, analises] = await Promise.all([
    por(150, l => `clientes_contratos?ixc_cliente_id=in.(${l})&select=ixc_id,ixc_cliente_id,status_contrato,status_acesso,plano&limit=1000`),
    por(150, l => `clientes?ixc_id=in.(${l})&select=ixc_id,nome,razao,nome_social,whatsapp,tel1&limit=1000`),
    por(150, l => `atend_cobranca_perfis?ixc_id=in.(${l})&select=*&limit=1000`),
    por(50, l => `atend_cobranca_envios?cliente_ixc_id=in.(${l})&status=eq.enviado&enviado_em=gte.${desde90}&select=fatura_id,etapa_id,cliente_ixc_id,contrato_ixc_id,contato_fone,enviado_em,faixa&order=enviado_em.desc&limit=1000`),
    sb(e, 'atend_cobranca_optout?select=contato_fone'),
    // com alguém da equipe na conversa, a cobrança espera
    sb(e, 'atend_conversas?coluna=in.(fila,atendimento)&deleted_at=is.null&select=contato_fone,cliente_ixc_id&limit=1000'),
    // o que a equipe combinou com cada um: outro modo, sem automático, ou "paga até dia X"
    sb(e, 'atend_cobranca_clientes?select=cliente_ixc_id,modo,combinado_ate&limit=1000'),
    telefonesRepetidos(e),
    // quem a IA viu que paga sozinho; sem a lista, todos recebem
    comAnalise ? sb(e, `atend_cobranca_analises?analisado_em=gte.${new Date(agora.ms - VALE_DIAS * 864e5).toISOString()}&select=cliente_ixc_id,pular&limit=1000`).catch(err => { console.error('[cobrança] análise da IA:', err.message); return []; }) : [],
  ]);
  // nas DUAS formas do número: o envio troca para o número da conversa (sem o
  // 9º dígito, como o WhatsApp entrega) e é esse que vai para o bloqueio — o
  // cadastro tem o 9
  const formas = l => new Set((l || []).flatMap(x => variantesFone(x.contato_fone)).filter(Boolean));
  const fora = formas(optout), falando = formas(abertas), falandoId = new Set((abertas || []).map(x => String(x.cliente_ixc_id || '')).filter(Boolean));
  return {
    origem, lido_em, janela, analisados: (analises || []).length,
    base: {
      faturas, contratos, regua, cfg, agora, envios, modos, textos, feriados, bloqueiaEm: diaDoBloqueio(cfg), semLembrete: new Set((analises || []).filter(x => x.pular === true).map(x => String(x.cliente_ixc_id))),
      tratos: new Map((combinados || []).map(x => [String(x.cliente_ixc_id), x])),
      cadastros: new Map(clientes.map(c => [String(c.ixc_id), { nome: nomeCliente(c), fone: normalizarFone(c.whatsapp || c.tel1 || '') }])),
      perfis: new Map(perfis.map(p => [String(p.ixc_id), { ...p, fone: normalizarFone(p.fone || '') }])),
      bloqueado: fone => variantesFone(fone).some(v => fora.has(v)),
      repetido: repetidos.semDono, outrosDonos: repetidos.outros,
      atendendo: (cli, fone) => falandoId.has(cli) || variantesFone(fone).some(v => falando.has(v)),
    },
  };
}

/* A fatura AGORA, no IXC: ainda está em aberto, quanto falta e quando vence.
   Vale para qualquer envio (automático, em lote ou um a um): a tela pode estar
   aberta desde cedo e o cliente ter pago no caminho. */
async function conferirFatura(e, id, ms = 12000) {
  const d = await ixc(e, 'fn_areceber', { qtype: 'fn_areceber.id', query: String(id), oper: '=', rp: '1' }, 'listar', ms);
  const f = ((d && d.registros) || [])[0];
  if (!f) { if (d && d.registros === undefined && d.total === undefined) throw new Error('resposta do IXC sem a fatura'); return { aberta: false, motivo: 'nao_encontrada' }; }
  const st = String(f.status || '').toUpperCase();
  if (st === 'R') return { aberta: false, motivo: 'paga', em: String(f.pagamento_data || '').slice(0, 10) || null };
  if (st !== 'A' && st !== 'P') return { aberta: false, motivo: 'cancelada' };
  return { aberta: true, aberto: valorEmAbertoIXC(f), face: numeroIXC(f.valor), vencimento: String(f.data_vencimento || '').slice(0, 10), cliente: String(f.id_cliente || '') };
}

/* RESERVAS ÓRFÃS
   A linha nasce 'enviado' porque o índice único uq_cobranca_envio_ok
   (fatura_id, etapa_id) WHERE status='enviado' é o mutex contra envio duplo.
   O preço é este: se a execução morrer entre a reserva e o envio — a função
   tem 60 segundos e a régua pausa 8 entre clientes —, sobra uma linha dizendo
   "enviado" sem wa_id e sem mensagem nenhuma na conversa. E a trava então
   impede PARA SEMPRE que aquela fatura seja cobrada de novo: o cliente nunca
   recebe o lembrete nem o boleto, e o livro jura que recebeu. Três clientes
   ficaram exatamente assim.
   Uma execução dura menos de um minuto; passados 15, quem não tem wa_id não
   está em voo — morreu. Vira erro explícito, o que abre a trava para a próxima
   rodada tentar de novo.
   Só as automáticas: um registro manual ("já cobrei por telefone") é gravado
   de propósito sem wa_id e não pode ser reaberto.
   A ausência de wa_id sozinha não basta como prova. Se um dia a resposta da
   Evolution mudar de formato e idDaEvolution passar a devolver vazio, TODA
   linha viraria "órfã" e a régua recobraria a base inteira. A prova que vale é
   a conversa: envio que aconteceu deixou lá o texto dele (ou, se o texto não
   pôde ser gravado, o boleto ou o Pix). O que é de outra cobrança do mesmo
   cliente não conta: com dois contratos, a mensagem de um valia pela do outro. */
const ehCodigoPix = t => /^000201/.test(String(t || ''));
/* As mensagens que o robô mandou nesta conversa e que não são de outra cobrança.
   Cada envio guarda o id das suas (wa_id, wa_boleto, wa_pix). deTodos: também as da
   equipe e as do robô do atendimento (o cliente pode ter pedido a 2ª via por lá). */
async function mensagensDoEnvio(e, x, { ate = null, deTodos = false } = {}) {
  const de = new Date(Date.parse(x.enviado_em) - 5000).toISOString(), limite = ate ? `&created_at=lte.${new Date(ate).toISOString()}` : '';
  const [msgs, outros] = await Promise.all([
    sb(e, `atend_mensagens?conversa_id=eq.${x.conversa_id}&direcao=${deTodos ? 'in.(out,bot)' : 'eq.out'}&created_at=gte.${de}${limite}&select=wa_id,tipo,conteudo,autor_id,created_at&order=id.asc&limit=100`),
    sb(e, `atend_cobranca_envios?conversa_id=eq.${x.conversa_id}&id=neq.${x.id}&enviado_em=gte.${new Date(Date.parse(x.enviado_em) - 864e5).toISOString()}&select=wa_id,wa_boleto,wa_pix&limit=60`)]);
  const alheias = new Set((outros || []).flatMap(o => [o.wa_id, o.wa_boleto, o.wa_pix]).filter(Boolean));
  // a imagem do QR (ou a orientação) que ficou sem o código: cada código é da última que
  // saiu antes dele. Com dois contratos, a imagem de um não vale pela do outro
  const soltas = new Set(); let solta = null;
  for (const m of [...(msgs || [])].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    if ([PIX_ORIENTACAO_QR, PIX_ORIENTACAO].includes(String(m.conteudo || '').trim())) { soltas.add(m); solta = m; }
    else if (ehCodigoPix(m.conteudo)) { soltas.delete(solta); solta = null; }
  }
  return (msgs || []).filter(m => !(m.wa_id && alheias.has(m.wa_id)) && (deTodos || !m.autor_id)).map(m => (soltas.has(m) ? { ...m, semCodigo: true } : m));
}
// o que cada aviso pede: a etapa da régua, ou o aviso do modo por score ("m-3", "m7")
function anexosDoAviso(x, regua, modos) {
  const m = /^m(-?\d+)$/.exec(String(x.etapa_id));
  if (!m) { const et = (regua || []).find(r => String(r.etapa_id) === String(x.etapa_id)) || {}; return { boleto: et.anexar_boleto === true, pix: et.anexar_pix === true }; }
  const modo = (modos || []).find(y => Number(y.faixa) === Number(x.faixa)), p = ((modo && modo.passos) || []).find(y => Number(y.dias) === Number(m[1])) || {};
  return { boleto: p.boleto === true, pix: p.pix === true };
}
/* O QUE SAIU DE VERDADE, CONFERIDO NO WHATSAPP
   Uma cobrança pode sair sem ninguém anotar: o banco parou logo depois do envio, ou a
   função foi cortada. Para a régua parecia "nada saiu", e o cliente recebia a mesma
   coisa de novo. Antes de repetir, o robô olha o histórico do WhatsApp na hora daquele
   envio (quando) e acha as mensagens DESTA cobrança: o texto dela, o boleto com o número
   da fatura e o Pix, na conversa daquele número. */
async function saidasDaCobranca(e, x, quando) {
  const lista = (await historicoDoWhatsapp(e, quando - 60e3, quando + 5 * 60e3)).filter(m => m && m.key && m.key.id && m.key.fromMe);
  const pdf = `fatura-${x.fatura_id}.pdf`, texto = String(x.texto || '').trim(), numeros = variantesFone(x.contato_fone);
  const tipo = m => {
    const t = textoDaMensagem(m.message), { msg } = abrirMensagem(m.message);
    if (msg.documentMessage) return String(msg.documentMessage.fileName || '') === pdf ? 'documento' : null;
    if (msg.imageMessage) return t === PIX_ORIENTACAO_QR ? 'imagem' : null;
    return t && (t === texto || t === PIX_ORIENTACAO || ehCodigoPix(t)) ? 'texto' : null;
  };
  // contato que o WhatsApp só mostra pelo identificador: a conversa é a que tem o texto ou o boleto desta cobrança
  const conversas = new Set(lista.filter(m => semTelefone(foneDoAviso(m)) && (textoDaMensagem(m.message) === texto || tipo(m) === 'documento')).map(m => m.key.remoteJid));
  const dele = m => { const f = foneDoAviso(m); return semTelefone(f) ? conversas.has(m.key.remoteJid) : numeros.includes(f); };
  return lista.filter(m => dele(m) && tipo(m)).map(m => ({ wa_id: String(m.key.id), tipo: tipo(m), conteudo: textoDaMensagem(m.message), ms: Date.parse(horaDaMensagemWa(m) || '') || quando }));
}
/* O que a conversa não tem entra nela, na hora em que saiu: é a prova que a régua lê, e o
   atendente passa a ver o que o cliente recebeu. Se o WhatsApp ou o banco não responde, dá
   erro: sem a prova, quem chama não manda de novo. Mas não para sempre: se o histórico
   seguir falhando por 2 horas, vale a regra de antes (o que a conversa do MoviTalk mostra),
   senão uma cobrança que nunca saiu ficaria presa, e o anexo que faltou também. */
const HISTORICO_ESPERA_MS = 2 * 3600e3;
async function trazerDoWhatsapp(e, x, quando) {
  const saidas = await saidasDaCobranca(e, x, quando);
  if (!saidas.length) return 0;
  const ja = new Set((await sb(e, `atend_mensagens?wa_id=in.(${encodeURIComponent(saidas.map(m => `"${m.wa_id.replace(/["\\]/g, '')}"`).join(','))})&select=wa_id`) || []).map(m => String(m.wa_id)));
  const faltam = saidas.filter(m => !ja.has(m.wa_id)).sort((a, b) => a.ms - b.ms);
  for (const m of faltam) {
    await sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal', body: {
      conversa_id: x.conversa_id, direcao: 'out', autor_id: null, status: 'enviado', tipo: m.tipo, conteudo: m.conteudo, wa_id: m.wa_id,
      created_at: new Date(Math.min(Math.max(m.ms, quando), quando + 100e3)).toISOString(),
    } }).catch(err => { if (!/\b409\b|23505/.test(err.message)) throw err; });
  }
  if (faltam.length) console.error(`[cobranca auto] envio ${x.id}: ${faltam.length} mensagem(ns) tinham saído sem anotação; o WhatsApp confirmou`);
  return faltam.length;
}
async function liberarReservasOrfas(e, regua, ateQuando = Infinity) {
  const corteOrfa = new Date(Date.now() - 15 * 60000).toISOString();
  const suspeitas = await sb(e,
    `atend_cobranca_envios?status=eq.enviado&canal=eq.automatico&wa_id=is.null&anexo_erro=is.null` +
    `&enviado_em=lt.${corteOrfa}&select=id,fatura_id,contato_fone,conversa_id,enviado_em,etapa_id,faixa,texto&limit=50`);
  if (!suspeitas || !suspeitas.length) return 0;
  const modos = suspeitas.some(x => /^m-?\d+$/.test(String(x.etapa_id))) ? await sb(e, 'atend_cobranca_modos?select=faixa,passos') : [];
  const orfas = [];
  for (const x of suspeitas) {
    if (!x.conversa_id) { orfas.push(x.id); continue; }   // nem conversa houve
    if (Date.now() > ateQuando) break;                    // as outras ficam para a próxima rodada
    // o que saiu e ninguém anotou. Sem a resposta do WhatsApp, espera: não se cobra de novo no escuro
    try { await trazerDoWhatsapp(e, x, Date.parse(x.enviado_em)); }
    catch (err) {
      console.error(`[cobranca auto] envio ${x.id}: não deu para conferir no WhatsApp —`, err.message);
      if (Date.now() - Date.parse(x.enviado_em) < HISTORICO_ESPERA_MS) continue;
    }
    const msgs = (await mensagensDoEnvio(e, x, { ate: Date.parse(x.enviado_em) + 120000 })).filter(m => m.conteudo === x.texto || m.tipo === 'documento' || ehCodigoPix(m.conteudo));
    if (!msgs.length) { orfas.push(x.id); continue; }
    // A cobrança saiu e a rodada morreu antes de fechar o livro. Não se cobra
    // de novo; o livro passa a dizer o que a conversa prova, e o que faltou vai
    // depois, sozinho, no mesmo dia (completarAnexos).
    const pede = anexosDoAviso(x, regua, modos), doc = msgs.find(m => m.tipo === 'documento'), cod = msgs.find(m => ehCodigoPix(m.conteudo));
    const boleto = pede.boleto ? !!doc : null, pix = pede.pix ? !!cod : null;
    const faltou = [boleto === false && 'boleto', pix === false && 'Pix'].filter(Boolean).join(' e ');
    await sb(e, `atend_cobranca_envios?id=eq.${x.id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: {
        wa_id: (msgs.find(m => m.conteudo === x.texto) || msgs[0]).wa_id || null, anexo_boleto: boleto, anexo_pix: pix,
        wa_boleto: (doc && doc.wa_id) || null, wa_pix: (cod && cod.wa_id) || null,
        anexo_erro: faltou ? `Rodada interrompida no meio: ${faltou} sem confirmação de envio.` : null,
      },
    });
    if (faltou) console.error(`[cobranca auto] envio ${x.id} interrompido no meio: ${faltou} sem confirmação`);
  }
  if (!orfas.length) return 0;
  await sb(e, `atend_cobranca_envios?id=in.(${orfas.join(',')})`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: {
      status: 'erro',
      erro: 'Execução interrompida antes do envio: a cobrança foi reservada e nada saiu. Liberada para nova tentativa.',
    },
  });
  console.error(`[cobranca auto] ${orfas.length} reserva(s) órfã(s) liberada(s) para nova tentativa`);
  return orfas.length;
}

// o texto, o PDF ou o Pix que o WhatsApp não confirmou (a anotação fica em anexo_erro)
const FICOU_EM_DUVIDA = /pode ter chegado/;

/* SÓ O ANEXO QUE FALTOU
   O texto saiu, e o boleto ou o Pix não (o IXC não deu, ou a rodada foi cortada).
   No mesmo dia, o robô busca de novo e manda só o que faltou, com a legenda de
   sempre. O de um dia anterior, nunca. Não vai para quem pagou no caminho, para
   quem está sendo atendido ou não quer receber, nem se o boleto ou o código já
   apareceu na conversa depois do texto (a equipe mandou, o cliente pediu a 2ª via, ou
   a tentativa anterior foi cortada logo depois de mandar), nem se o WhatsApp só não
   confirmou a tempo: esse pode ter chegado. */
async function completarAnexos(e, { agora, prazo, corte, bloqueado, atendendo }) {
  const r = { completados: 0, lento: false, semResposta: false };
  const faltando = await sb(e, `atend_cobranca_envios?status=eq.enviado&canal=eq.automatico&enviado_em=gte.${inicioDoDiaISP(agora.iso)}&or=(anexo_boleto.is.false,anexo_pix.is.false)`
    + `&anexo_tentativas=lt.${COB_ANEXO_VEZES}&select=id,fatura_id,cliente_ixc_id,contato_fone,conversa_id,enviado_em,wa_id,texto,anexo_boleto,anexo_pix,anexo_erro,anexo_tentativas,anexo_tentado_em&order=anexo_tentativas.asc,id.asc&limit=50`) || [];
  for (const x of faltando) {
    if (Date.now() > prazo - 25e3) break;               // precisa caber: conferir, buscar e mandar
    let duvida = String(x.anexo_erro || '').split(' | ').filter(y => FICOU_EM_DUVIDA.test(y)); const incerto = oque => duvida.some(y => y.includes(`não confirmou ${oque}`));
    const quer = { boleto: x.anexo_boleto === false && !incerto('o PDF'), pix: x.anexo_pix === false && !incerto('o Pix') };
    if (!x.conversa_id || !(quer.boleto || quer.pix) || Date.now() - Date.parse(x.anexo_tentado_em || x.enviado_em) < COB_ANEXO_PAUSA_MS) continue;
    if (bloqueado(x.contato_fone) || atendendo(String(x.cliente_ixc_id || ''), x.contato_fone)) continue;
    // já tentou antes: aquela vez pode ter saído sem ninguém anotar
    if (Number(x.anexo_tentativas) > 0) {
      try { await trazerDoWhatsapp(e, x, Date.parse(x.anexo_tentado_em)); }
      catch (err) {
        console.error(`[cobranca auto] anexo da fatura ${x.fatura_id}: não deu para conferir no WhatsApp —`, err.message);
        if (Date.now() - Date.parse(x.anexo_tentado_em) < HISTORICO_ESPERA_MS) continue;
      }
    }
    // toma a vez: só uma execução muda este número
    const vez = Number(x.anexo_tentativas) + 1, qual = `atend_cobranca_envios?id=eq.${x.id}`;
    const minha = await sb(e, `${qual}&anexo_tentativas=eq.${x.anexo_tentativas}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { anexo_tentativas: vez, anexo_tentado_em: new Date().toISOString() } });
    if (!Array.isArray(minha) || !minha.length) continue;
    // a dúvida sobre o outro anexo fica anotada, senão ele iria de novo na próxima vez
    const anotar = corpo => sb(e, qual, { method: 'PATCH', prefer: 'return=minimal', body: corpo.anexo_erro ? { ...corpo, anexo_erro: duvida.filter(y => !corpo.anexo_erro.includes(y)).concat(corpo.anexo_erro).join(' | ').slice(0, 400) } : corpo });
    const hora = `às ${agoraDaCobranca().hm.replace(':', 'h')}`, quais = b => [b.boleto && 'o boleto', b.pix && 'o Pix'].filter(Boolean).join(' e ');

    const depois = (await mensagensDoEnvio(e, x, { deTodos: true })).filter(m => Date.parse(m.created_at) >= Date.parse(x.enviado_em));
    // o WhatsApp confirmou o texto depois: a cobrança ganha o id dele (é por ele que a tela mostra "entregue" e "lido")
    const txt = !x.wa_id && depois.find(m => m.wa_id && String(m.conteudo || '').trim() === String(x.texto || '').trim());
    if (txt) { duvida = duvida.filter(y => !/a mensagem pode ter chegado/.test(y)); await anotar({ wa_id: txt.wa_id }); }
    const doc = quer.boleto && depois.find(m => m.tipo === 'documento'), cod = quer.pix && depois.find(m => ehCodigoPix(m.conteudo));
    if (doc || cod) {
      if (doc) quer.boleto = false;
      if (cod) quer.pix = false;
      await anotar({ ...(doc ? { anexo_boleto: true, wa_boleto: doc.wa_id || null } : {}), ...(cod ? { anexo_pix: true, wa_pix: cod.wa_id || null } : {}),
        ...(!quer.boleto && !quer.pix ? { anexo_erro: `Já está na conversa, depois do texto: ${quais({ boleto: !!doc, pix: !!cod })}` } : {}) });
      if (!quer.boleto && !quer.pix) continue;
    }

    let f; try { f = await conferirFatura(e, x.fatura_id, Math.min(12e3, Math.max(3e3, prazo - Date.now()))); }
    catch (err) { console.error(`[cobranca auto] anexo da fatura ${x.fatura_id}:`, err.message); r.lento = true; break; }
    if (!f.aberta) { await anotar({ anexo_tentativas: COB_ANEXO_VEZES, anexo_erro: `${x.anexo_erro || 'O anexo não saiu'} | A fatura foi ${f.motivo === 'paga' ? 'paga' : 'cancelada'} antes: não precisou mandar ${quais(quer)}`.slice(0, 400) }); continue; }

    const ax = await buscarAnexos(e, { faturaId: x.fatura_id, ...quer, ate: Math.min(Date.now() + 20e3, corte - 15e3) });
    if (!ax.pdf && !ax.pix) { if (ax.esperar || ax.semTempo) { r.lento = ax.esperar; break; } continue; }
    ax.jaOrientou = depois.some(m => m.semCodigo);
    const gravar = msg => sb(e, 'atend_mensagens', { method: 'POST', prefer: 'return=minimal', body: { conversa_id: x.conversa_id, direcao: 'out', autor_id: null, status: 'enviado', ...msg } })
      .catch(err => console.error('[cobranca] mensagem:', err.message));
    const m = await mandarAnexos(e, ax, { fone: x.contato_fone, conversaId: x.conversa_id, faturaId: x.fatura_id, gravar, corte, saiu: anotar });
    const foi = { boleto: m.boleto, pix: m.pix }, falta = { boleto: quer.boleto && !m.boleto, pix: quer.pix && !m.pix };
    if (foi.boleto || foi.pix) {
      r.completados++;
      const nota = `Foi depois do texto, ${hora}: ${quais(foi)}`;
      await anotar({ anexo_erro: falta.boleto || falta.pix ? `${nota}. Ainda falta ${quais(falta)} | ${ax.falhas.concat(m.falhas).join(' | ')}` : nota });
      console.log(`[cobranca auto] fatura ${x.fatura_id}: ${nota}`);
    } else if (m.falhas.length) await anotar({ anexo_erro: m.falhas.join(' | ') });
    if (FICOU_EM_DUVIDA.test(m.falhas.join(' | '))) { r.semResposta = true; break; }
    await new Promise(ok => setTimeout(ok, 3000));      // não emenda um cliente no outro
  }
  return r;
}

/* Até que horas a cobrança espera o IXC: 14h, ou 2 h antes de fechar o horário de
   envio. Depois disso o texto vai com o que houver. */
const minutosDe = hm => { const [h, m] = String(hm || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; };
const esperaOIxc = (cfg, etapa, agora) => minutosDe(agora.hm) < Math.min(COB_ESPERA_ATE_MIN, (minutosDe(etapa.hora_fim || cfg.hora_fim) ?? 1440) - 120);

/* A RODADA AUTOMÁTICA
   Quem recebe, em que etapa e com que texto sai de escolherCobrancas (a mesma
   função do ensaio que a tela mostra). Aqui fica o que é da entrega: horário,
   feriado, teto do dia, ritmo, reconferir o pagamento e registrar. */
async function cobrancaAutomatica(e, { forcar = false, desde = Date.now() } = {}) {
  const { cfg, feriados } = await configDaCobranca(e);
  const trilhas = COB_TRILHAS_AUTO.filter(k => cfg['auto_' + k] === true);
  if (!trilhas.length) return { ok: true, auto: 'desligado' };
  if (cfg.pausar_tudo) return { ok: true, auto: 'pausado' };

  const agora = agoraDaCobranca();
  const feriado = cfg.feriados_pausa === false ? null : feriadoDoDia(agora.iso, feriados);
  if (feriado) return { ok: true, auto: 'feriado', feriado };

  const regua = (await sb(e, 'atend_cobranca_regua?ativo=eq.true&select=*&order=dias.asc')) || [];
  if (!regua.length) return { ok: true, auto: 'sem régua' };
  // Fora do horário de TODAS as etapas nada sairia. Antes, chegava-se a essa
  // conclusão depois de baixar a base inteira — a cada 2 minutos, a noite toda.
  if (!regua.some(et => janelaAberta(et, cfg, agora))) return { ok: true, auto: 'fora do horário' };

  // Retrato velho = classificação de risco desatualizada. Isso derruba a trilha
  // de RISCO, que é a única que decide por score; as outras dependem só da data
  // de vencimento.
  const maisNovo = await sbUm(e, 'atend_cobranca_perfis?select=atualizado_em&order=atualizado_em.desc&limit=1');
  const idadeDias = maisNovo ? (Date.now() - new Date(maisNovo.atualizado_em).getTime()) / 86400000 : 999;
  const retratoVelho = idadeDias > Number(cfg.auto_max_dias_perfil ?? 7);
  const trilhasAtivas = retratoVelho ? trilhas.filter(t => t !== 'risco') : trilhas;
  if (!trilhasAtivas.length) {
    return { ok: true, auto: 'só a trilha de risco está ligada e o retrato está velho', idade_dias: Math.round(idadeDias) };
  }

  // teto diário conta o que JÁ saiu hoje, por qualquer via (lote ou manual)
  const hojeEnv = await sb(e, `atend_cobranca_envios?status=eq.enviado&enviado_em=gte.${inicioDoDiaISP(agora.iso)}&select=id&limit=1000`);
  let restanteHoje = Number(cfg.limite_diario ?? 150) - ((hojeEnv || []).length);
  if (restanteHoje <= 0) return { ok: true, auto: 'limite diário atingido' };

  // Uma rodada por vez, contando todas as instâncias. Rodada que não achou nada
  // para enviar espera COB_OCIOSA_S para olhar de novo (lá no fim); com
  // trabalho na fila, a próxima vem na varredura seguinte. O botão "executar
  // agora" (forcar) passa direto.
  if (!forcar && !(await pegarTrava(e, 'cobranca', COB_TRAVA_S))) return { ok: true, auto: 'aguardando a próxima rodada' };
  const descansar = async () => { if (!forcar) await definirTrava(e, 'cobranca', COB_OCIOSA_S); };
  // sem WhatsApp cada tentativa viraria uma linha de erro, para cada cliente, a cada rodada
  if (await whatsappForaDoAr(e)) { await descansar(); return { ok: true, auto: 'WhatsApp fora do ar' }; }
  // ele deixou alguém em dúvida nas últimas 2 horas: antes de arriscar outro cliente, vê se voltou
  const emDuvida = (await sb(e, `atend_cobranca_envios?status=eq.enviado&canal=eq.automatico&anexo_erro=not.is.null&enviado_em=gte.${new Date(Date.now() - 2 * 3600e3).toISOString()}&select=contato_fone,anexo_erro&limit=100`)
    .catch(() => null) || []).filter(x => FICOU_EM_DUVIDA.test(String(x.anexo_erro || '')));
  if (emDuvida.length && !(await whatsappResponde(e, emDuvida[0].contato_fone))) { await descansar(); return { ok: true, auto: 'WhatsApp sem responder', em_duvida: emDuvida.length }; }

  let orfasLiberadas = 0;
  try { orfasLiberadas = await liberarReservasOrfas(e, regua, desde + 20e3); }
  catch (err) { console.error('[cobranca auto] órfãs:', err.message); }

  let d;
  try { d = await dadosDaCobranca(e, { cfg, regua, agora, feriados }); }
  catch (err) {
    console.error('[cobranca auto] faturas:', err.message);
    return { ok: true, auto: 'erro ao ler as faturas', erro: err.message };
  }
  const { enviar, segurar, clientes, contratos } = escolherCobrancas({ ...d.base, trilhas: trilhasAtivas });

  const enviados = [], parciais = [], mudaram = [];   // parciais: cobradas pelo saldo, não pelo face
  let duplicados = 0, semIxc = 0, semWhats = 0;
  const pausa = ms => new Promise(r => setTimeout(r, ms));
  const intervalo = Math.max(1, Number(cfg.intervalo_segundos ?? 8)) * 1000;
  // a função é cortada aos 60 s: o que já foi gasto antes desta linha também conta
  const prazo = Math.min(Date.now() + COB_ORCAMENTO_MS, desde + COB_ORCAMENTO_MS + 3e3);
  // nenhum envio passa desta hora: sobra tempo para anotar o que saiu e o que ficou em dúvida
  const corte = desde + COB_CORTE_MS;
  let faltouTempo = false, maiorEntrega = 0, comecou = false, semAnexo = 0, seguidas = 0, ixcLento = false, semResposta = false;
  // Com o IXC lento, cada rodada começa por um cliente diferente. Sempre do começo,
  // duas faturas que nunca dão boleto segurariam todas as outras.
  const lento = enviar.length > 2 && await sbUm(e, `api_travas?chave=eq.cobranca_anexo&ate=gt.${new Date().toISOString()}&select=chave`).catch(() => null);
  const gira = lento ? Math.floor(Date.now() / (COB_LENTO_S * 1000)) % enviar.length : 0, fila = enviar.slice(gira).concat(enviar.slice(0, gira));

  for (const x of fila) {
    if (restanteHoje <= 0) break;
    // acabou o tempo desta execução: para limpo e continua na próxima. As
    // travas de repetição (fatura+etapa, intervalo, teto do dia) garantem que
    // recomeçar do início não cobra ninguém duas vezes.
    // O primeiro envio da rodada sempre passa: se a pausa entrasse na conta já
    // na largada, um orçamento menor que o intervalo travaria a régua em zero
    // envio por rodada, para sempre. Do segundo em diante, só continua se
    // couber a pausa — que é o que impede a rajada de queimar o número.
    // E só se couber uma entrega como a mais demorada desta rodada: com PDF, QR e
    // código, uma entrega passa dos 8 s da pausa, e começar a última em cima do
    // prazo deixava o cliente com a cobrança pela metade.
    if (Date.now() + (comecou ? Math.max(intervalo, maiorEntrega, 14e3) : 0) > prazo) { faltouTempo = true; break; }
    comecou = true;
    const inicioEntrega = Date.now();
    let agoraNoIxc;
    try { agoraNoIxc = await conferirFatura(e, x.fatura); }
    catch (err) {
      // sem resposta do IXC não dá para saber se foi paga: não manda. Duas
      // seguidas é o IXC fora: para e volta na próxima rodada
      console.error(`[cobranca auto] conferir a fatura ${x.fatura}:`, err.message);
      if (++semIxc >= 2) break;
      continue;
    }
    if (!agoraNoIxc.aberta || agoraNoIxc.vencimento !== x.vencimento || !(agoraNoIxc.aberto > 0)) {
      mudaram.push({ fatura: x.fatura, motivo: agoraNoIxc.motivo || 'vencimento mudou' });
      continue;                          // o espelho alcança em até 15 min
    }
    const aberto = agoraNoIxc.aberto;
    if (aberto < agoraNoIxc.face) {
      parciais.push({ fatura: x.fatura, cliente: x.nome, face: agoraNoIxc.face, aberto });
      console.log(`[cobranca auto] fatura ${x.fatura}: face ${fmtMoeda(agoraNoIxc.face)}, em aberto ${fmtMoeda(aberto)} — cobrando o em aberto`);
    }
    try {
      // de manhã a cobrança espera o IXC dar o boleto e o Pix; de tarde vai com o que houver
      const espera = esperaOIxc(cfg, x.etapa, agora);
      const rc = await entregarCobranca(e, {
        fone: x.fone, texto: x.montar(aberto), faturaId: x.fatura, etapaId: x.etapa.etapa_id, etapaNome: x.etapa.nome,
        ixcId: x.cliente, contratoId: x.contrato, nome: x.nome, valor: aberto, vencimento: x.vencimento,
        anexarBoleto: x.etapa.anexar_boleto === true, anexarPix: x.etapa.anexar_pix === true,
        canal: 'automatico', userId: null, faixa: x.faixa, textoId: x.texto_id,
        esperarAnexo: espera, anexoAte: espera ? corte - 18e3 : Math.min(Date.now() + 20e3, corte - 18e3), corte,
      });
      if (rc && rc.semAnexo) {
        // nada saiu. Faltou tempo nesta rodada: ela continua na próxima. O IXC demorou:
        // tenta outro cliente, e na segunda seguida para e volta em 5 minutos
        if (rc.semTempo && enviados.length) { faltouTempo = true; break; }
        semAnexo++;
        console.error(`[cobranca auto] fatura ${x.fatura}: esperando o IXC dar o anexo — ${rc.anexoErro}`);
        if (++seguidas >= 2) { ixcLento = true; break; }
        continue;
      }
      seguidas = 0;
      maiorEntrega = Math.max(maiorEntrega, Date.now() - inicioEntrega);
      // outra execução já tinha reservado esta etapa: nada saiu daqui, então
      // não gasta cota do dia nem a pausa entre mensagens
      if (rc && rc.duplicado) { duplicados++; continue; }
      enviados.push({ cliente: x.nome, contrato: x.contrato || null, etapa: x.etapa.nome, trilha: x.trilha });
      restanteHoje--; semWhats = 0;
      // o WhatsApp não confirmou: insistir deixaria um cliente em dúvida atrás do outro
      if (rc && (rc.incerto || FICOU_EM_DUVIDA.test(String(rc.anexoErro || '')))) { semResposta = true; break; }
      // o registro do envio já foi gravado por entregarCobranca: se a função
      // morrer durante esta espera, ninguém é cobrado de novo
      await pausa(intervalo);            // ritmo humano: rajada queima o número
    } catch (err) {
      console.error('[cobranca auto]', err.message);
      // número sem WhatsApp é problema daquele cliente; o resto é da conexão
      if (!/"exists"\s*:\s*false/.test(String(err.message)) && ++semWhats >= 2) break;
    }
  }
  // nada para enviar agora: a próxima olhada completa fica para daqui a
  // COB_OCIOSA_S. O que muda nesse meio-tempo (prazo entre mensagens que vence,
  // fatura nova) espera no máximo isso.
  let completados = 0;
  if (!ixcLento && !semResposta && semIxc < 2) {
    try { const c = await completarAnexos(e, { agora, prazo, corte, ...d.base }); completados = c.completados; semResposta = c.semResposta; }
    catch (err) { console.error('[cobranca auto] anexos que faltaram:', err.message); }
  }
  if (semResposta) {
    // volta em 10 minutos; se ele travar de novo, em 20, 30… até 1 hora
    if (!forcar) await definirTrava(e, 'cobranca', Math.min(6, emDuvida.length + 1) * 600);
  } else if (ixcLento) {
    await definirTrava(e, 'cobranca_anexo', 1800);       // a tela avisa, e a próxima começa por outro
    if (!forcar) await definirTrava(e, 'cobranca', COB_LENTO_S);
  } else if (!enviados.length && !faltouTempo && !duplicados) await descansar();
  const porMotivo = {}; segurar.forEach(s => { porMotivo[s.motivo] = (porMotivo[s.motivo] || 0) + 1; });
  return { ok: true, auto: 'ok', enviados: enviados.length, detalhe: enviados.slice(0, 20), segurados: porMotivo, mudaram: mudaram.slice(0, 20),
           cobradas_pelo_saldo: parciais.slice(0, 20), orfas_liberadas: orfasLiberadas, sem_ixc: semIxc,
           sem_anexo: semAnexo, ixc_lento: ixcLento, anexos_completados: completados, whatsapp_sem_resposta: semResposta,
           duplicados, clientes_na_janela: clientes, contratos_na_janela: contratos, faturas_de: d.origem, retrato_dias: Math.round(idadeDias),
           retrato_velho: retratoVelho, continua: faltouTempo };
}

/* O RETRATO DE CADA CLIENTE: score (o mesmo da Inteligência Financeira), modo de
   cobrança e chance de atrasar. O servidor refaz uma vez por dia, a partir do
   espelho do IXC; antes só mudava quando alguém abria a tela de Cobrança. */
const faturasPorCliente = (titulos, hoje) => {
  const m = new Map();
  for (const l of titulos) { const f = faturaDaBase(l, hoje); if (!f.cliente || !f.venc) continue; if (!m.has(f.cliente)) m.set(f.cliente, []); m.get(f.cliente).push(f); }
  return m;
};
let _diaDoScore = '';
async function atualizarPerfisDeCobranca(e, { forcar = false } = {}) {
  const { iso: hoje, hm } = agoraDaCobranca();
  if (!forcar) {
    if (_diaDoScore === hoje || hm < '05:00') return { pulado: 'já feito hoje' };
    const c = await sbUm(e, 'atend_cobranca_config?id=eq.1&select=previsao_em');
    if (c && c.previsao_em && agoraDaCobranca(new Date(c.previsao_em)).iso === hoje) { _diaDoScore = hoje; return { pulado: 'já feito hoje' }; }
    if (!(await pegarTrava(e, 'cobranca_perfis', 900, false))) return { pulado: 'outra rodada está fazendo' };
  }
  const [base, contratos] = await Promise.all([sb(e, 'rpc/cobranca_base', { method: 'POST', body: {} }),
    sb(e, 'clientes_contratos?status_contrato=eq.A&select=ixc_cliente_id,status_acesso&order=ixc_id.asc&limit=1000')]);
  if (!base || !Array.isArray(base.titulos) || !base.titulos.length) throw new Error('a base da cobrança veio vazia');
  const porCliente = faturasPorCliente(base.titulos, hoje), vivos = new Map();
  for (const c of contratos || []) { const k = String(c.ixc_cliente_id || ''); if (k) vivos.set(k, (vivos.get(k) || []).concat(String(c.status_acesso || ''))); }
  const previsao = { ...conferirComPassado(porCliente, { hoje, meses: 12 }), em: new Date().toISOString(), base_desde: base.desde };
  const ids = [...vivos.keys()].filter(x => /^\d+$/.test(x)), cadastro = new Map();
  for (let i = 0; i < ids.length; i += 150) for (const c of await sb(e, `clientes?ixc_id=in.(${ids.slice(i, i + 150).join(',')})&select=ixc_id,nome,razao,nome_social,whatsapp,tel1&limit=1000`) || []) cadastro.set(String(c.ixc_id), c);
  const agora = new Date().toISOString(), mediana = f => (previsao.faixas[f - 1] || {}).mediana || 0;
  const linhas = ids.map(id => {
    const p = perfilDoCliente(porCliente.get(id) || [], { hoje }), { score, fatores } = scoreDe(p), faixa = faixaDoScore(score), c = cadastro.get(id), acessos = vivos.get(id);
    return { ixc_id: id, nome: c ? nomeCliente(c) : null, fone: c ? normalizarFone(c.whatsapp || c.tel1 || '') || null : null,
      grupo: acessos.every(a => /^C[AM]$/.test(a)) ? 'bloqueado' : acessos.includes('FA') ? 'atraso' : 'ativo',
      score, faixa, prob_atraso: probAtraso(p), chance_3: chanceNaCurva(previsao.curvas.d3, score), chance_7: chanceNaCurva(previsao.curvas.d7, score), chance_15: chanceNaCurva(previsao.curvas.d15, score),
      atraso_tipico: p.medianaAtraso || mediana(faixa), freq_atraso: Math.round(p.freqAtraso * 1000) / 1000, mediana_atraso: p.medianaAtraso, seq_em_dia: p.seqEmDia, n_pagas: p.nPagas, tendencia: p.tendencia,
      fatores, valor_medio: Math.round(p.valorMedio * 100) / 100, vencido: Math.round(p.valorVencido * 100) / 100, meses: p.mesesHistorico, atualizado_em: agora };
  });
  for (let i = 0; i < linhas.length; i += 500) await sb(e, 'atend_cobranca_perfis?on_conflict=ixc_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: linhas.slice(i, i + 500) });
  await sb(e, 'atend_cobranca_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: { previsao, previsao_em: agora } });
  const porFaixa = {}; linhas.forEach(l => { porFaixa[l.faixa] = (porFaixa[l.faixa] || 0) + 1; });
  return { ok: true, clientes: linhas.length, por_faixa: porFaixa, titulos: base.titulos.length, previsao };
}
/* A IA olha como paga cada cliente com fatura vencendo nos próximos dias. Um lote
   por chamada (o banco chama de manhã cedo, até acabar); cada cliente é visto uma
   vez por mês, uma semana antes de vencer. Só grava a análise: não manda nada. */
async function analisarClientes(e, { dias = 9, desde = null } = {}) {
  if (!(await pegarTrava(e, 'cobranca_analise', 100, false))) return { ok: true, pulado: 'outra rodada está fazendo' };
  const { feriados } = await configDaCobranca(e), hoje = agoraDaCobranca().iso, ate = new Date(Date.parse(hoje + 'T12:00:00Z') + dias * 864e5).toISOString().slice(0, 10);
  const [base, contratos, feitas] = await Promise.all([sb(e, 'rpc/cobranca_base', { method: 'POST', body: {} }), sb(e, 'clientes_contratos?status_contrato=eq.A&select=ixc_cliente_id&limit=1000'),
    sb(e, `atend_cobranca_analises?analisado_em=gte.${new Date(Math.max(Date.now() - REFAZ_DIAS * 864e5, Date.parse(desde) || 0)).toISOString()}&select=cliente_ixc_id&limit=1000`)]);
  if (!base || !Array.isArray(base.titulos) || !base.titulos.length) throw new Error('a base da cobrança veio vazia');
  const porCliente = faturasPorCliente(base.titulos, hoje), novas = new Set((feitas || []).map(x => String(x.cliente_ixc_id)));
  const fila = [...new Set((contratos || []).map(c => String(c.ixc_cliente_id)))].filter(id => !novas.has(id))
    .map(id => [id, (porCliente.get(id) || []).filter(f => f.tipo === 'aberta' && f.venc > hoje && f.venc <= ate).map(f => f.venc).sort()[0]]).filter(x => x[1]).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : Number(a[0]) - Number(b[0])));
  const lote = fila.slice(0, ANALISE_LOTE).map(([id]) => ({ id, h: historicoDe(porCliente.get(id), { hoje, feriados }) }));
  if (!lote.length) { await definirTrava(e, 'cobranca_analise', 3600); return { ok: true, analisados: 0, faltam: 0 }; }
  // com a IA fora do ar ou no limite, espera uma hora: a cota é a mesma do robô do atendimento
  const r = await analisar(lote, { chave: e.GROQ }).catch(async err => { await definirTrava(e, 'cobranca_analise', 3600); throw err; }), agora = new Date().toISOString();
  await sb(e, 'atend_cobranca_analises?on_conflict=cliente_ixc_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: r.map(({ cliente, ...x }) => ({ cliente_ixc_id: cliente, ...x, analisado_em: agora })) });
  return { ok: true, analisados: r.length, sem_lembrete: r.filter(x => x.pular).length, ia_disse_sem: r.filter(x => x.ia === true).length, sem_resposta: r.filter(x => x.ia === null).length, faltam: fila.length - lote.length };
}
/* Só números: o score do espelho é o mesmo que sairia das faturas lidas agora do IXC? */
async function conferirScoreComIxc(e) {
  const { iso: hoje } = agoraDaCobranca(), corte = somaMeses(hoje.slice(0, 7), -24) + '-01';
  const [base, contratos] = await Promise.all([sb(e, 'rpc/cobranca_base', { method: 'POST', body: {} }), sb(e, 'clientes_contratos?status_contrato=eq.A&select=ixc_cliente_id&limit=1000')]);
  const doIxc = []; let total = 0;
  for (let pag = 1; pag <= 12; pag++) {
    const d = await ixc(e, 'fn_areceber', { qtype: 'fn_areceber.data_emissao', query: corte, oper: '>=', page: String(pag), rp: '1000', sortname: 'fn_areceber.id', sortorder: 'asc' });
    const l = (d && d.registros) || []; total = parseInt(d && d.total, 10) || 0; doIxc.push(...l.map(linhaDoIxc));
    if (!l.length || doIxc.length >= total) break;
  }
  const a = faturasPorCliente(base.titulos, hoje), b = faturasPorCliente(doIxc, hoje), ano = somaMeses(hoje.slice(0, 7), -12) + '-01', r = { clientes: 0, iguais: 0, ate_2: 0, mais: 0, outro_modo: 0, modo_12_meses: 0, titulos_banco: base.titulos.length, titulos_ixc: doIxc.length, total_ixc: total, difs: {} };
  for (const id of new Set((contratos || []).map(c => String(c.ixc_cliente_id)))) {
    const s = f => scoreDe(perfilDoCliente(f || [], { hoje })).score, x = s(a.get(id)), y = s(b.get(id)), z = s((a.get(id) || []).filter(f => f.venc >= ano)), d = Math.abs(x - y);
    r.clientes++; if (!d) r.iguais++; else if (d <= 2) r.ate_2++; else r.mais++;
    if (faixaDoScore(x) !== faixaDoScore(y)) r.outro_modo++; if (faixaDoScore(x) !== faixaDoScore(z)) r.modo_12_meses++; if (d) r.difs[d] = (r.difs[d] || 0) + 1;
  }
  return r;
}

// as regras como estão valendo, e o que não combina entre elas e os textos aprovados
/* TODA MUDANÇA NA COBRANÇA FICA REGISTRADA: quem, quando, como estava e como ficou
   (a lista no fim da aba Configuração). O registro entra ANTES da mudança: se ele não
   entrar, nada muda, e a tela diz. Se der erro ao gravar, o registro fica, com o aviso:
   a mudança pode ter valido e só a resposta se perdeu.
   urgente: pausar tudo e dispensar número sem WhatsApp não esperam pelo registro.
   As contas do que mudou: oQueMudou (api/_cobranca_regras.js) e api/_cobranca_hist.js. */
async function mudarCobranca(e, user, mudancas, gravar, { urgente = false } = {}) {
  if (!mudancas || !mudancas.length) return gravar();
  let linha;
  try { linha = await sbUm(e, 'atend_cobranca_regras_hist', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { quem: (user && user.id) || null, quem_nome: (user && user.nome) || null, mudancas } }); }
  catch (err) { console.error('[cobrança] histórico:', err.message); if (!urgente) throw new Error('Não consegui registrar a mudança no histórico, então nada foi alterado. Tente de novo em instantes.'); }
  try { return await gravar(); }
  catch (err) {
    if (linha && linha.id) await sb(e, `atend_cobranca_regras_hist?id=eq.${linha.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { mudancas: [...mudancas, ['Deu erro ao gravar', null, 'confira se esta mudança valeu']] } }).catch(x => console.error('[cobrança] histórico:', x.message));
    throw err;
  }
}

async function regrasDaCobranca(e) {
  const [{ cfg }, modos, textos] = await Promise.all([configDaCobranca(e), sb(e, 'atend_cobranca_modos?select=faixa,passos&order=faixa.asc').catch(() => []),
    sb(e, 'atend_cobranca_textos?status=eq.aprovado&select=faixa,dias,situacao,texto&limit=1000').catch(() => [])]);
  return { processos: processosDe(cfg), config: cfg, avisos: conferirRegras(cfg, { textos: textos || [], modos: modos || [] }) };
}

/* Quem chegou ao prazo de cada processo da aba Configuração. Lê a cópia do IXC
   (contratos a cada 5 min, títulos a cada 15 min) e não muda nada em lugar nenhum. */
async function processosDaCobranca(e, { direto = false } = {}) {
  const { cfg, feriados } = await configDaCobranca(e), hoje = agoraDaCobranca().iso, ontem = new Date(Date.parse(hoje + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
  const [contratos, espelho, tratos, marcados, negativados] = await Promise.all([
    sb(e, 'clientes_contratos?status_contrato=eq.A&select=ixc_id,ixc_cliente_id,status_contrato,status_acesso,plano&order=ixc_id.asc&limit=1000'), sbUm(e, 'ixc_sync_config?select=receber_em&limit=1').catch(() => null),
    sb(e, 'atend_cobranca_clientes?combinado_ate=not.is.null&select=cliente_ixc_id,combinado_ate&limit=1000'), sb(e, 'atend_cobranca_andamentos?select=processo,contrato_ixc_id,fatura_id,feito_em,feito_por_nome&order=feito_em.desc&limit=1000'),
    sb(e, 'atend_cobranca_negativacao?status=in.(negativado,baixado,descartado)&select=cliente_ixc_id,status,faturas&limit=1000')]);
  const cortados = (contratos || []).filter(c => /^C[AM]$/.test(String(c.status_acesso || ''))), presos = cortados.map(c => String(c.ixc_cliente_id)), vivos = new Set((contratos || []).map(c => String(c.ixc_cliente_id)));
  const emLotes = (l, n) => { const r = []; for (let i = 0; i < l.length; i += n) r.push(l.slice(i, i + n).join(',')); return r; };
  // só quem tem contrato ativo: a dívida antiga de ex-cliente passa de mil linhas, o máximo que a API devolve
  const lidaEm = (espelho && espelho.receber_em) || null, fresco = !direto && Date.now() - Date.parse(lidaEm || 0) < ESPELHO_VELHO_MS;
  const daCopia = async () => ({ origem: 'espelho', lido_em: lidaEm,
    faturas: (await Promise.all(emLotes([...vivos].filter(x => /^\d+$/.test(x)), 150).map(l => sb(e, `ixc_areceber?ixc_cliente_id=in.(${l})&status=in.(A,P)&removido=is.false&aberto=gt.0&vencimento=lte.${ontem}&select=id,ixc_cliente_id,ixc_contrato_id,vencimento,aberto&order=vencimento.asc,id.asc&limit=1000`))))
      .flat().filter(Boolean).map(f => ({ id: String(f.id), cliente: String(f.ixc_cliente_id || ''), contrato: String(f.ixc_contrato_id || ''), vencimento: f.vencimento, aberto: Number(f.aberto) })) });
  // cópia de mais de 3 horas (de madrugada ela descansa): lê o IXC. Sem ele, vale a cópia, e a tela avisa
  const { faturas, origem, lido_em, velha } = fresco ? await daCopia() : await vencidasNoIxc(e, ontem).then(x => ({ ...x, faturas: x.faturas.filter(f => vivos.has(f.cliente)) }))
    .catch(async err => { console.error('[cobranca] processos, ler o IXC:', err.message); if (!lidaEm) throw err; return { ...(await daCopia()), velha: true }; });
  const ids = [...new Set(faturas.map(f => String(f.cliente)).concat(presos))].filter(x => /^\d+$/.test(x) && vivos.has(x)), lotes = n => emLotes(ids, n);
  const [clientes, envios] = await Promise.all([Promise.all(lotes(150).map(l => sb(e, `clientes?ixc_id=in.(${l})&select=ixc_id,nome,razao,nome_social,cidade,bairro&limit=1000`))),
    Promise.all(lotes(50).map(l => sb(e, `atend_cobranca_envios?cliente_ixc_id=in.(${l})&status=eq.enviado&select=fatura_id,etapa_id,cliente_ixc_id,enviado_em,texto&order=enviado_em.asc&limit=1000`)))]).then(r => r.map(x => x.flat().filter(Boolean)));
  // os bloqueados: quando foi o último pagamento e o último cancelamento de cada contrato
  const nCtr = new Map(); for (const c of contratos || []) { const k = String(c.ixc_cliente_id); nCtr.set(k, (nCtr.get(k) || []).concat(String(c.ixc_id))); }
  const mexidas = (await Promise.all(emLotes([...new Set(presos)].filter(x => /^\d+$/.test(x)), 25).map(l => sb(e, `ixc_areceber?ixc_cliente_id=in.(${l})&removido=is.false&status=in.(R,P,C)&vencimento=gte.${new Date(Date.parse(hoje + 'T12:00:00Z') - 400 * 864e5).toISOString().slice(0, 10)}&select=ixc_cliente_id,ixc_contrato_id,status,pago_em,cancelado_em&order=vencimento.desc,id.desc&limit=1000`)))).flat().filter(Boolean);
  const movimento = new Map();
  for (const x of mexidas) {
    const so = nCtr.get(String(x.ixc_cliente_id)) || [], k = x.ixc_contrato_id ? String(x.ixc_contrato_id) : so.length === 1 ? so[0] : null; if (!k) continue;
    const m = movimento.get(k) || movimento.set(k, { pagou: null, cancelou: null }).get(k), maior = (a, b) => (b && (!a || b > a) ? b : a);
    if (x.status === 'C') m.cancelou = maior(m.cancelou, String(x.cancelado_em || '').slice(0, 10)); else m.pagou = maior(m.pagou, String(x.pago_em || '').slice(0, 10));
  }
  /* Desde quando cada um está bloqueado: a última vez que a cópia viu o contrato passar
     de liberado para bloqueado (registro do banco, a partir de 31/12/2026). */
  const desde = new Map(), corte = a => /^C[AM]$/.test(String(a || ''));
  for (const l of emLotes(cortados.map(c => String(c.ixc_id)).filter(x => /^\d+$/.test(x)), 100)) {
    const h = await sb(e, `contratos_situacao_hist?ixc_contrato_id=in.(${l})&acesso_para=in.(CM,CA)&select=ixc_contrato_id,quando,acesso_de&order=quando.desc&limit=1000`).catch(err => { console.error('[cobranca] bloqueado desde:', err.message); return []; });
    for (const x of h || []) if (!corte(x.acesso_de) && !desde.has(String(x.ixc_contrato_id))) desde.set(String(x.ixc_contrato_id), agoraDaCobranca(new Date(x.quando)).iso);
  }
  const presoCtr = new Set(cortados.map(c => String(c.ixc_id)));
  const avisados = new Map(), cobrancas = new Map();
  const vencidas = new Map(faturas.map(f => [String(f.id), f.vencimento]));
  for (const x of cobrancasQueContam(envios, vencidas, y => agoraDaCobranca(new Date(y.enviado_em)).iso)) { const c = String(x.cliente_ixc_id); cobrancas.set(c, (cobrancas.get(c) || 0) + 1); }
  for (const x of envios) { if (FALA_DE_BLOQUEIO.test(String(x.texto || ''))) avisados.set(String(x.fatura_id), x.enviado_em); }
  const r = filaDosProcessos({ contratos: contratos || [], vencidas: faturas, nomes: new Map(clientes.map(c => [String(c.ixc_id), nomeCliente(c)])), avisados, cobrancas, movimento, feriados, hoje, cfg,
    feitos: new Map((marcados || []).map(m => [`${m.processo}|${m.contrato_ixc_id}|${m.fatura_id}`, m])), tratos: new Map((tratos || []).map(t => [String(t.cliente_ixc_id), t])), negativados: new Set((negativados || []).filter(n => n.status === 'negativado').map(n => String(n.cliente_ixc_id))),
    // baixada ou descartada: não volta para a lista pela MESMA dívida; uma dívida nova conta do zero
    tratadas: (negativados || []).filter(n => n.status !== 'negativado').reduce((m, n) => { const k = String(n.cliente_ixc_id), s = m.get(k) || new Set(); (n.faturas || []).forEach(f => s.add(String(f))); return m.set(k, s); }, new Map()) });
  /* Quem paga as outras e tem uma antiga em aberto pode ser só baixa que faltou no IXC:
     a lista diz, para ninguém bloquear nem negativar por uma fatura já paga. */
  const noPrazo = ['bloqueio', 'reducao', 'carta', 'rescisao', 'negativacao'].flatMap(k => r.hoje[k] || []), pagas = new Map();
  for (const l of emLotes([...new Set(noPrazo.map(x => x.contrato))].filter(x => /^\d+$/.test(x)), 100)) {
    const p = await sb(e, `ixc_areceber?ixc_contrato_id=in.(${l})&removido=is.false&status=eq.R&pago_em=not.is.null&vencimento=gt.${noPrazo.map(x => x.vencimento).sort()[0]}&select=ixc_contrato_id,vencimento,pago_em&order=pago_em.desc&limit=1000`).catch(err => { console.error('[cobranca] pagou depois:', err.message); return []; });
    for (const x of p || []) { const k = String(x.ixc_contrato_id); pagas.set(k, (pagas.get(k) || []).concat(x)); }
  }
  for (const x of noPrazo) x.pagou_depois = (pagas.get(x.contrato) || []).filter(y => y.vencimento > x.vencimento).map(y => String(y.pago_em).slice(0, 10)).sort().pop() || null;
  const onde = new Map(clientes.map(c => [String(c.ixc_id), { cidade: c.cidade || null, bairro: c.bairro || null }])), poe = x => ({ ...x, ...(onde.get(x.cliente) || {}), ...(presoCtr.has(x.contrato) ? { bloqueado: true, bloqueado_desde: desde.get(x.contrato) || null } : {}) });
  return { dia: hoje, processos: processosDe(cfg), origem, lido_em, velha: velha === true, hoje: Object.fromEntries(Object.entries(r.hoje).map(([k, l]) => [k, l.map(poe)])), proximos: r.proximos.map(poe), antigas: r.antigas };
}

/* A situação de cada fatura, na cópia do IXC (as pagas há mais tempo ficam em
   ixc_areceber_antigo). A que não está em nenhuma das duas fica de fora do Map. */
async function situacaoDasFaturas(e, ids) {
  const l = [...new Set((ids || []).map(String))].filter(x => /^\d+$/.test(x)), por = new Map(), lotes = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n).join(','));
  const atual = (await Promise.all(lotes(l, 150).map(x => sb(e, `ixc_areceber?id=in.(${x})&removido=is.false&select=id,status,aberto,pago_em,cancelado_em,valor,recebido&limit=1000`)))).flat().filter(Boolean);
  for (const f of atual) por.set(String(f.id), { aberta: ['A', 'P'].includes(f.status) && Number(f.aberto) > 0, paga: f.status === 'R' || (f.status === 'P' && !(Number(f.aberto) > 0)), em: String(f.pago_em || f.cancelado_em || '').slice(0, 10) || null, aberto: Number(f.aberto) || 0, recebido: Number(f.recebido) || 0 });
  const antigo = (await Promise.all(lotes(l.filter(x => !por.has(x)), 150).map(x => sb(e, `ixc_areceber_antigo?id=in.(${x})&select=id,pago_em,recebido&limit=1000`)))).flat().filter(Boolean);
  for (const f of antigo) por.set(String(f.id), { aberta: false, paga: true, em: String(f.pago_em || '').slice(0, 10) || null, aberto: 0, recebido: Number(f.recebido) || 0 });
  return por;
}
/* A dívida do registro está resolvida quando nenhuma das faturas continua em aberto. */
function dividaDoRegistro(x, situacao) {
  const ids = (x.faturas || []).map(String), l = ids.map(id => situacao.get(id)), achadas = l.filter(Boolean), pagas = achadas.filter(f => f.paga);
  return { faturas: ids.length, abertas: achadas.filter(f => f.aberta).length, pagas: pagas.length, sem_dado: ids.length - achadas.length,
    resolvida: ids.length > 0 && achadas.length === ids.length && !achadas.some(f => f.aberta), resolvida_em: achadas.map(f => f.em).filter(Boolean).sort().pop() || null, recebido: Math.round(pagas.reduce((s, f) => s + f.recebido, 0) * 100) / 100 };
}

/* Os textos de um modo, escritos pela IA: entram como rascunho. Só o que uma
   pessoa aprovar na tela vai para cliente. */
async function criarTextosDoModo(e, faixa, user) {
  const [modo, c, ja] = await Promise.all([sbUm(e, `atend_cobranca_modos?faixa=eq.${Number(faixa) || 0}&select=faixa,passos`), sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados,previsao'),
    sb(e, `atend_cobranca_textos?faixa=eq.${Number(faixa) || 0}&status=neq.recusado&select=dias,situacao,texto&order=id.desc&limit=80`)]);
  if (!modo || !(modo.passos || []).length) throw new Error('Este modo não tem avisos.');
  // primeiro o que ainda não tem texto nenhum; com tudo escrito, faz outra versão de todos
  const falta = sit => modo.passos.filter(p => (sit === 'normal' || p.dias > 0) && !(ja || []).some(t => Number(t.dias) === Number(p.dias) && t.situacao === sit));
  const normais = falta('normal'), presos = falta('bloqueado'), so = normais.length + presos.length > 0;
  const r = await escreverTextos({ faixa: Number(modo.faixa), passos: modo.passos, ...(so ? { normais, presos } : {}), previsao: c && c.previsao, bloqueiaEm: diaDoBloqueio((c && c.dados) || {}) || 0, evitar: (ja || []).map(x => x.texto), chave: e.GROQ });
  const criados = r.certos.length ? await mudarCobranca(e, user, rascunhosDaIa(Number(modo.faixa), r.certos.length), () => sb(e, 'atend_cobranca_textos', { method: 'POST', headers: { Prefer: 'return=representation' }, body: r.certos.map(t => ({ ...t, origem: 'ia', status: 'rascunho', criado_por: (user && user.id) || null })) })) : [];
  return { criados: criados || [], recusados: r.recusados };
}

/* O ENSAIO: o que sairia nos próximos dias se ninguém pagasse até lá, e o que
   fica de fora hoje e por quê. Nada é enviado nem gravado. `ajustes` responde
   "e se eu ligar?" sem mexer na configuração. */
const COB_AJUSTES = ['auto_faturamento', 'auto_risco', 'auto_recuperacao', 'lembrete_todos', 'recuperacao_desde', 'ajustar_por_habito', 'modo_score', 'ia_lembrete'];
async function ensaioCobranca(e, { dias = 7, ajustes = {}, direto = false } = {}) {
  const { cfg: atual, feriados } = await configDaCobranca(e), cfg = { ...atual };
  for (const k of COB_AJUSTES) if (ajustes && k in ajustes) cfg[k] = ajustes[k];
  const n = Math.min(Math.max(Number(dias) || 7, 1), 14), agora = agoraDaCobranca();
  const regua = (await sb(e, 'atend_cobranca_regua?ativo=eq.true&select=*&order=dias.asc')) || [];
  if (!regua.length) return { hoje: agora.iso, dias: [], segurar: [] };
  const [d, hojeEnv, lento] = await Promise.all([dadosDaCobranca(e, { cfg, regua, agora, feriados, ate: n, comAnalise: true, direto }),
    sb(e, `atend_cobranca_envios?status=eq.enviado&enviado_em=gte.${inicioDoDiaISP(agora.iso)}&select=id&limit=1000`),
    sbUm(e, `api_travas?chave=eq.cobranca_anexo&ate=gt.${new Date().toISOString()}&select=ate`).catch(() => null)]);
  const conta = c => ensaiarDias({ ...d.base, cfg: c, trilhas: COB_TRILHAS_AUTO.filter(k => c['auto_' + k] === true), enviadasHoje: (hojeEnv || []).length }, { dias: n, feriados });
  const r = conta(cfg), quantas = x => x.dias.reduce((s, y) => s + y.enviar.length, 0), pulam = d.base.semLembrete.size;
  const ia = { analisados: d.analisados, sem_lembrete: pulam, a_menos: cfg.ia_lembrete === true || !pulam ? 0 : quantas(r) - quantas(conta({ ...cfg, ia_lembrete: true })) };
  const linha = y => ({ fatura: y.fatura, cliente: y.cliente, contrato: y.contrato || null, nome: y.nome, trilha: y.trilha,
    dias: y.dias, etapa: y.etapa.etapa_id, etapa_nome: y.etapa.nome, faixa: y.faixa, boleto: y.etapa.anexar_boleto === true, pix: y.etapa.anexar_pix === true, valor: y.valor, vencimento: y.vencimento, bloqueado: y.bloqueado, texto: y.montar(y.valor) });
  const motivo = x => MOTIVOS_COBRANCA[x.motivo] || x.motivo;
  return {
    hoje: agora.iso, hora: agora.hm, enviadas_hoje: (hojeEnv || []).length, faturas_de: d.origem, lido_em: d.lido_em, pausado: cfg.pausar_tudo === true, ia,
    // o IXC demorou nas últimas tentativas: as cobranças de hoje esperam o boleto e o Pix
    ixc_lento: !!lento,
    dias: r.dias.map(x => ({ ...x, enviar: x.enviar.map(linha) })),
    // prontas para hoje e paradas (feriado, hora, limite): só a fila manual usa
    presas: r.presas ? r.presas.map(x => ({ ...linha(x), motivo: x.motivo, motivo_texto: motivo(x) })) : [],
    segurar: r.segurar.map(x => ({ ...x, motivo_texto: motivo(x), ...(x.motivo === 'telefone_repetido' ? { outros: (d.base.outrosDonos.get(x.cliente) || []).map(y => y.nome) } : {}) })),
  };
}

// ============================================================================
// CRON — agendamentos vencidos + limpeza de sessões
// ============================================================================
// ============================================================================
// GATILHO DO CICLO DE INATIVIDADE
// ----------------------------------------------------------------------------
// O ciclo de espera (mover → avisar → encerrar) estava escrito e configurado,
// mas NADA o chamava: não havia cron na Vercel, nem agendador externo. Ficou
// parado desde sempre — nenhuma conversa jamais foi avisada.
//
// Cron da Vercel não resolve neste plano: no Hobby o agendador roda no máximo
// uma vez por dia, e o primeiro estágio é de 10 minutos. Então o ciclo passa a
// pegar carona no tráfego que o painel já produz — mensagem que chega pelo
// webhook, painel abrindo, e um relógio do próprio painel enquanto ele fica
// aberto. Nenhuma configuração externa, nada para o cliente manter.
//
// A trava de frequência aqui é só economia: quem garante que ninguém avisa o
// cliente duas vezes são as reivindicações atômicas lá dentro do ciclo.
// ============================================================================
// A trava é só economia — quem impede aviso repetido são as reivindicações
// atômicas dentro do ciclo. Por isso ela mora na memória do container e NÃO no
// banco: `atendconfig.salvar` substitui o JSON de configuração inteiro, então
// gravar um carimbo lá poderia reverter, em silêncio, um ajuste que o admin
// acabou de salvar. Alguns containers varrendo em paralelo custa algumas
// consultas leves; reverter configuração do cliente não tem preço de volta.
// (Desde 12/2026 a vez também é disputada em api_travas — tabela só dela, sem
// esse risco —, porque "algumas consultas leves" em cada container, a cada 2
// minutos, somadas, estouraram a CPU do plano gratuito da Vercel.)

// ============================================================================
// ESPELHO DO IXC — quem foi ativado agora precisa aparecer aqui
//
// A busca de clientes do MoviTalk lê a tabela `clientes`, que é uma CÓPIA do
// IXC. Até hoje essa cópia só era atualizada quando alguém abria a aba de
// clientes do MoviOne no navegador: ativar um contrato no IXC e ir procurar o
// cliente no MoviTalk no minuto seguinte dava "não encontrado", e a atendente
// não tinha como saber por quê.
//
// Aqui a cópia se atualiza sozinha. Não é a sincronização completa do
// MoviOne (aquela relê a base inteira): esta pergunta ao IXC só o que é NOVO
// — cliente e contrato com id acima do último que já temos — e o cadastro que
// MUDOU desde a última conferência (cliente.ultima_atualizacao, que o IXC
// carimba a cada gravação). Por isso é barata o bastante para rodar de carona
// no tráfego que o painel já faz.
//
// O "que mudou" entrou em 24/11/2026 pelo caso da Rayane: cadastro antigo do
// IXC (de 2013) reativado com contrato novo. Id antigo não passa no "acima do
// último", então a cópia rápida nunca via a alteração e ela só apareceu no
// MoviTalk depois da cópia completa.
// ============================================================================
const SYNC_IXC_CADA_MS = Number(process.env.ATEND_SYNC_IXC_MIN || 10) * 60 * 1000;
const SYNC_IXC_BUSCA_MS = 30 * 1000;   // piso entre duas conferências puxadas pela busca
const SYNC_IXC_RP = 200;      // registros por página pedidos ao IXC
const SYNC_IXC_PAGINAS = 5;   // teto: 1000 novos por rodada já é muita coisa
// a busca espera a conferência no máximo isto; IXC lento não trava a tela
const SYNC_IXC_BUSCA_PRAZO_MS = Number(process.env.ATEND_SYNC_BUSCA_PRAZO_MS || 7000);

/* Hora do IXC, linha do cadastro sem a senha, "mudou mesmo?" e a gravação dos
   alterados moram em _ixc_espelho.js: a rodada de 2 min das OS usa o mesmo
   código (lá com a localização, que daqui não se grava). */

/* Espera a promessa até `ms`; passou disso, segue com `seAtrasar`. A promessa
   continua sozinha, sem ninguém esperando por ela. */
function esperarNoMaximo(promessa, ms, seAtrasar) {
  let timer;
  const prazo = new Promise(r => { timer = setTimeout(() => r(seAtrasar), ms); });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(timer));
}

/* "Recente" pode ser duas coisas: a conferência acabou há instantes, ou OUTRA
   busca está no meio dela (reservou a janela e ainda não gravou). No segundo
   caso, procurar já seria procurar na cópia de antes, e dizer "conferimos e
   ele também não tem" seria falso. É o caso comum: a busca automática pelo
   telefone, ao abrir "Selecionar Cliente", reserva e confere (uns 2 s), e a
   atendente digita o nome nesse meio-tempo. Então espera a outra terminar,
   dentro do prazo; não terminou, diz que está em andamento. Reserva antiga
   sem resultado (rodada que morreu no meio) não segura ninguém. */
const SYNC_IXC_RESERVA_MORTA_MS = 25 * 1000;
async function esperarConferenciaEmCurso(e, prazoMs) {
  const fim = Date.now() + Math.max(0, prazoMs);
  for (;;) {
    const s = await sbUm(e, 'atend_sync_ixc?id=eq.1&select=ultima_em,ultimo_resultado');
    const reservou = Date.parse(s?.ultima_em || '') || 0;
    const r = s?.ultimo_resultado || {};
    if ((Date.parse(r.em || '') || 0) >= reservou) {
      // terminou: o que deu errado nela vale para esta busca também
      if (r.erro) return { sincronizado: false, erro: r.erro };
      return { sincronizado: false, recente: true, ...(r.alterados?.erro ? { erro_alterados: r.alterados.erro } : {}) };
    }
    if (Date.now() - reservou > SYNC_IXC_RESERVA_MORTA_MS || Date.now() >= fim) return { sincronizado: false, em_andamento: true };
    await new Promise(ok => setTimeout(ok, 300));
  }
}

/* O mapeamento campo a campo (cliente e contrato) é o mesmo da cópia
   completa que roda no servidor e no navegador: mora em _ixc_espelho.js. */

/* Consulta `in.(...)` vira URL, e URL tem tamanho máximo. Numa primeira
   rodada grande seriam centenas de ids numa linha só — o PostgREST recusaria
   e a cópia falharia inteira. Em lotes, não. */
function emLotes(lista, tamanho) {
  const saida = [];
  for (let i = 0; i < lista.length; i += tamanho) saida.push(lista.slice(i, i + tamanho));
  return saida;
}

async function clientesLocaisPorIxc(e, ids) {
  const mapa = new Map();
  for (const lote of emLotes(ids, 100)) {
    if (!lote.length) continue;
    const achados = await sb(e,
      `clientes?ixc_id=in.(${lote.map(encodeURIComponent).join(',')})&select=id,ixc_id`);
    for (const c of (achados || [])) mapa.set(String(c.ixc_id), c.id);
  }
  return mapa;
}

/* Pede ao IXC as linhas com id acima de um marco. É o mesmo filtro
   (qtype/query/oper) que o MoviFiber já usa em produção. */
async function ixcAcima(e, tabela, campoId, marco) {
  const saida = [];
  for (let pagina = 1; pagina <= SYNC_IXC_PAGINAS; pagina++) {
    const resp = await ixc(e, tabela, {
      qtype: `${tabela}.${campoId}`,
      query: String(marco || 0),
      oper: '>',
      page: String(pagina),
      rp: String(SYNC_IXC_RP),
      sortname: `${tabela}.${campoId}`,
      sortorder: 'asc',
    }, 'listar');
    const regs = resp?.registros || [];
    saida.push(...regs);
    if (regs.length < SYNC_IXC_RP) break;
  }
  return saida;
}

/* Cadastros que MUDARAM no IXC desde uma hora (dele). Os mais novos primeiro
   e numa página só: numa alteração em massa, o que fica de fora é o mais
   antigo, e esse a cópia completa (de 30 em 30 min) traz. O que a atendente
   procura é o que acabou de ser mexido. */
async function ixcAlteradosDesde(e, tabela, desde) {
  const resp = await ixc(e, tabela, {
    qtype: `${tabela}.ultima_atualizacao`, query: desde, oper: '>=',
    page: '1', rp: String(ALTERADOS_RP),
    sortname: `${tabela}.ultima_atualizacao`, sortorder: 'desc',
  }, 'listar');
  if (resp && resp.type === 'error') throw new Error(`IXC ${tabela}: ${String(resp.message || 'recusou a consulta').slice(0, 160)}`);
  return resp?.registros || [];
}

/* Traz do IXC o que entrou depois da última cópia e o cadastro que mudou.

   Sobe cliente antes de contrato de propósito: o contrato guarda o id LOCAL
   do cliente, que só existe depois do upsert. E o contrato de um cliente que
   ainda não temos puxa esse cliente junto — é o caso de quem já estava
   cadastrado no IXC há tempos e só agora teve o contrato ativado.

   `marcoAlteracao` é até onde os alterados já foram lidos (hora do IXC). A
   rodada devolve o novo em `marco_alteracao`; quem chama só o grava se a
   rodada terminou bem. Contrato alterado fica com a cópia completa: aqui ele
   passaria sem a tabela de planos e trocaria o nome do plano pelo número. */
async function sincronizarNovosDoIxc(e, marcoAlteracao) {
  const marcos = await sb(e, 'rpc/atend_ixc_marcos', { method: 'POST', body: {} });
  const m = (Array.isArray(marcos) ? marcos[0] : marcos) || {};
  const marcoCli = Number(m.maior_cliente || 0);
  const marcoCtr = Number(m.maior_contrato || 0);

  // de onde perguntar o que mudou: do marco da última rodada boa, com folga
  // para gravação que chegou atrasada; sem marco, das últimas 24 h
  const temMarco = ehHoraIxc(marcoAlteracao);
  const desde = desdeDoMarco(marcoAlteracao);

  let erroAlterados = null;
  const [novosCli, novosCtr, alteradosCli] = await Promise.all([
    ixcAcima(e, 'cliente', 'id', marcoCli),
    ixcAcima(e, 'cliente_contrato', 'id', marcoCtr).catch(err => {
      console.error('[sync-ixc] contratos:', err.message);
      return [];
    }),
    // falha aqui não segura os novos: só o marco não anda
    ixcAlteradosDesde(e, 'cliente', desde).catch(err => {
      console.error('[sync-ixc] alterados:', err.message);
      erroAlterados = String(err.message || err).slice(0, 200);
      return null;
    }),
  ]);

  // contrato novo de cliente que ainda não temos: busca o cadastro dele
  const idsCli = new Set(novosCli.map(r => String(r.id)));
  const faltando = [...new Set(novosCtr.map(r => String(r.id_cliente || '')).filter(Boolean))]
    .filter(id => !idsCli.has(id));
  if (faltando.length) {
    const jaTem = await clientesLocaisPorIxc(e, faltando);
    for (const id of faltando) {
      if (jaTem.has(id)) continue;
      try {
        const r = await ixc(e, 'cliente', { qtype: 'cliente.id', query: id, oper: '=', rp: '1' }, 'listar');
        const reg = (r?.registros || [])[0];
        if (reg) novosCli.push(reg);
      } catch (err) { console.error('[sync-ixc] cliente', id, err.message); }
    }
  }

  let clientes = 0, contratos = 0;
  const linhasNovas = novosCli.map(linhaClienteRapida).filter(l => l.ixc_id);
  for (const lote of emLotes(linhasNovas, 200)) {
    await sb(e, 'clientes?on_conflict=ixc_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: lote,
    });
  }

  // Cadastros alterados: só vai para o banco o que difere da cópia (a folga
  // antes do marco relê os mesmos registros a cada rodada). A localização
  // daqui não se grava: quem a leva é a rodada de 2 min das OS.
  const alt = alteradosCli
    ? await gravarClientesAlterados({ sb: (p, o) => sb(e, p, o) }, alteradosCli, { pular: new Set(novosCli.map(r => String(r.id || ''))) })
    : null;
  clientes = linhasNovas.length + (alt ? alt.gravados : 0);

  if (novosCtr.length) {
    // o id local do cliente só existe depois do upsert acima
    const ids = [...new Set(novosCtr.map(r => String(r.id_cliente || '')).filter(Boolean))];
    const mapa = await clientesLocaisPorIxc(e, ids);
    const linhas = novosCtr
      .map(r => linhaContratoDoIxc(r, mapa.get(String(r.id_cliente || ''))))
      .filter(l => l.ixc_id);
    for (const lote of emLotes(linhas, 200)) {
      await sb(e, 'clientes_contratos?on_conflict=ixc_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: lote,
      });
    }
    contratos = linhas.length;
  }

  // O novo marco sai da hora do próprio IXC: a maior ultima_atualizacao lida.
  // Hora muito no futuro (relógio errado, dado torto) não conta: um marco em
  // 2099 calaria a conferência para sempre. Sem nada lido, fica o que havia
  // (ou o começo da janela, na primeira rodada). Se a consulta falhou, o
  // marco não anda e a próxima rodada pergunta de novo.
  const marcoNovo = alteradosCli
    ? marcoDepois(alteradosCli, { marco: temMarco ? marcoAlteracao : null, desde })
    : (temMarco ? marcoAlteracao : null);

  return {
    clientes, contratos, marco_cliente: marcoCli, marco_contrato: marcoCtr,
    // ids (do IXC) dos alterados lidos: é por eles que se confere, depois,
    // se um cadastro mexido entrou na conta. Id não é dado pessoal.
    alterados: alt
      ? {
        desde, lidos: alteradosCli.length, gravados: alt.gravados,
        ...(alteradosCli.length >= ALTERADOS_RP ? { cortado: true } : {}),
        ids: alt.ids,
      }
      : { desde, erro: erroAlterados },
    marco_alteracao: marcoNovo,
  };
}

/* De carona no tráfego do painel, como a varredura de inatividade.

   A janela é reservada com um PATCH filtrado: quem conseguir mudar a linha
   leva a rodada, os outros seguem sem sincronizar. Sem isso, dois atendentes
   com o painel aberto disparariam duas cópias ao mesmo tempo — e a de trás
   pediria ao IXC a mesma faixa que a da frente ainda está gravando. */
async function talvezSincronizarIxc(e, janelaMs) {
  if (!e.IXC_USER || !e.IXC_TOKEN) return { sincronizado: false, motivo: 'IXC não configurado' };
  // A busca sem resultado pede uma janela curta: ali vale conferir quase na
  // hora. Mas não pode ser "sempre" — atendente digitando nome errado três
  // vezes seguidas viraria três varreduras no IXC por nada.
  const janela = Number(janelaMs) > 0 ? Number(janelaMs) : SYNC_IXC_CADA_MS;
  const corte = new Date(Date.now() - janela).toISOString();
  const claim = await sb(e, `atend_sync_ixc?id=eq.1&or=(ultima_em.is.null,ultima_em.lt.${corte})`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: { ultima_em: new Date().toISOString() },
  });
  // ninguém levou a janela: ou outro processo está copiando agora, ou a
  // cópia acabou de rodar e não há o que trazer
  if (!Array.isArray(claim) || !claim.length) return { sincronizado: false, recente: true };

  try {
    // antes de gravar cadastro novo, garantir a tradução de cidade. Sem ela o
    // cliente entra com "1161" no lugar da cidade e isso vira contrato.
    try { await sincronizarCidadesIxc(e); }
    catch (err) { console.error('[cidades]', err.message); }
    // o PATCH que reservou a janela já devolve a linha: o marco vem nela
    const r = await sincronizarNovosDoIxc(e, claim[0].marco_alteracao);
    await sb(e, 'atend_sync_ixc?id=eq.1', {
      method: 'PATCH', prefer: 'return=minimal',
      body: {
        ultimo_resultado: { ...r, em: new Date().toISOString() },
        // só rodada que terminou bem move o marco; falha (abaixo) não mexe nele
        ...(r.marco_alteracao ? { marco_alteracao: r.marco_alteracao } : {}),
      },
    });
    return { sincronizado: true, ...r };
  } catch (err) {
    // falha de sincronização nunca pode derrubar a ação que a chamou
    console.error('[sync-ixc]', err.message);
    await sb(e, 'atend_sync_ixc?id=eq.1', {
      method: 'PATCH', prefer: 'return=minimal',
      body: { ultimo_resultado: { erro: String(err.message).slice(0, 300), em: new Date().toISOString() } },
    }).catch(() => {});
    return { sincronizado: false, erro: err.message };
  }
}

/* Um cliente só, pelo id do IXC. É o atalho de quando a atendente já sabe
   quem quer vincular e a cópia ainda não o alcançou — não vale esperar a
   rodada geral para destravar uma conversa. */
async function importarClienteDoIxc(e, ixcId) {
  const id = String(ixcId || '').replace(/\D/g, '');
  if (!id) return null;
  const r = await ixc(e, 'cliente', { qtype: 'cliente.id', query: id, oper: '=', rp: '1' }, 'listar');
  const reg = (r?.registros || [])[0];
  if (!reg) return null;
  await sb(e, 'clientes?on_conflict=ixc_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: [linhaClienteDoIxc(reg)],
  });
  try {
    const ctr = await ixc(e, 'cliente_contrato',
      { qtype: 'cliente_contrato.id_cliente', query: id, oper: '=', rp: '20' }, 'listar');
    const regs = ctr?.registros || [];
    if (regs.length) {
      const local = await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(id)}&select=id`);
      await sb(e, 'clientes_contratos?on_conflict=ixc_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: regs.map(x => linhaContratoDoIxc(x, local?.id)),
      });
    }
  } catch (err) { console.error('[sync-ixc] contratos de', id, err.message); }
  return await acharClientePorIxcId(e, id);
}


// ============================================================================
// CIDADES DO IXC — o número que virava contrato
//
// O IXC devolve cidade e UF como id ("1161", "25") e a importação gravava o
// número cru. Isso ia parar dentro do contrato que o cliente assina:
// "Cidade: 1161". A tradução em si mora no banco (gatilho em `clientes`), para
// valer para os dois importadores; aqui é só quem vai buscar a tabela.
//
// Os nomes dos campos do IXC são lidos com tolerância de propósito: se a
// instalação chamar a coluna de outro jeito, a rotina acha assim mesmo em vez
// de gravar vazio.
// ============================================================================
const CIDADES_VALIDADE_DIAS = 30;

// só serve como UF o que É uma sigla. Se o IXC devolver o id do estado, é
// melhor não gravar nada do que trocar um número por outro
function siglaUf(v) {
  const s = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : null;
}

async function baixarCidadesIxc(e) {
  const linhas = [];
  for (const tabela of ['cidade', 'cidades']) {
    try {
      for (let pagina = 1; pagina <= 20; pagina++) {
        const r = await ixc(e, tabela, {
          page: String(pagina), rp: '1000',
          sortname: `${tabela}.id`, sortorder: 'asc',
        }, 'listar');
        const regs = r?.registros || [];
        linhas.push(...regs);
        if (regs.length < 1000) break;
      }
      if (linhas.length) return linhas;
    } catch (err) {
      console.error(`[cidades] ${tabela}:`, err.message);
    }
  }
  return linhas;
}

/* A tabela de estados. A de cidades guarda o ID do estado, não a sigla —
   sem esta, o cadastro fica com "25" no lugar de "RN", e isso entra no
   contrato do mesmo jeito que a cidade entrava. */
async function sincronizarUfsIxc(e) {
  const linhas = [];
  for (const tabela of ['uf', 'estado', 'estados', 'ufs']) {
    let regs = [];
    try {
      const r = await ixc(e, tabela, { page: '1', rp: '200', sortname: `${tabela}.id`, sortorder: 'asc' }, 'listar');
      regs = r?.registros || [];
    } catch (err) { console.error(`[ufs] ${tabela}:`, err.message); continue; }
    for (const r of regs) {
      const id = String(pick(r, 'id', 'id_uf', 'id_estado') ?? '').trim();
      const sigla = siglaUf(pick(r, 'uf', 'sigla', 'sigla_uf', 'estado'));
      if (!id || !sigla) continue;
      linhas.push({ ixc_id: id, sigla, nome: pick(r, 'nome', 'descricao') || null,
                    atualizado_em: new Date().toISOString() });
    }
    if (linhas.length) break;
  }
  if (!linhas.length) return { ok: false, motivo: 'o IXC não devolveu a tabela de estados' };

  for (const lote of emLotes(linhas, 200)) {
    await sb(e, 'ixc_ufs?on_conflict=ixc_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: lote,
    });
  }
  const corrigidos = await sb(e, 'rpc/corrigir_ufs_ixc', { method: 'POST', body: {} });
  return { ok: true, ufs: linhas.length, cadastros_uf_corrigidos: Number(corrigidos) || 0 };
}

/* Quais ids de estado ainda estão em cadastro sem tradução — e, junto, o
   nome dos campos que a tabela de cidades do IXC realmente tem. Adivinhar
   grafia duas vezes seguidas não é método: se faltar de novo, que a resposta
   diga exatamente onde procurar. */
async function ufsSemTraducao(e) {
  const linhas = await sb(e, 'clientes?select=uf&uf=not.is.null&limit=5000');
  const ids = [...new Set((linhas || []).map(c => String(c.uf || '')).filter(v => /^\d+$/.test(v)))];
  if (!ids.length) return [];
  const achados = await sb(e, `ixc_ufs?ixc_id=in.(${ids.join(',')})&select=ixc_id`);
  const tem = new Set((achados || []).map(c => String(c.ixc_id)));
  return ids.filter(id => !tem.has(id));
}

async function sincronizarCidadesIxc(e, forcar) {
  if (!e.IXC_USER || !e.IXC_TOKEN) return { ok: false, motivo: 'IXC não configurado' };

  if (!forcar) {
    const corte = new Date(Date.now() - CIDADES_VALIDADE_DIAS * 86400000).toISOString();
    const recente = await sbUm(e, `ixc_cidades?atualizado_em=gte.${corte}&select=ixc_id&limit=1`);
    if (recente) return { ok: true, pulou: true };
  }

  const regs = await baixarCidadesIxc(e);
  if (!regs.length) return { ok: false, motivo: 'o IXC não devolveu a tabela de cidades' };

  const linhas = [];
  for (const r of regs) {
    const id = String(pick(r, 'id', 'id_cidade') ?? '').trim();
    const nome = pick(r, 'nome', 'cidade', 'municipio', 'descricao');
    if (!id || !nome) continue;
    // a sigla, se vier. Se o campo trouxer NÚMERO é o id do estado — guarda
    // separado, porque é ele que a tabela de UFs traduz depois
    const bruto = pick(r, 'uf', 'sigla_uf', 'uf_sigla', 'estado', 'sigla');
    const idUf = pick(r, 'id_uf', 'uf_id', 'id_estado', 'estado_id');
    linhas.push({
      ixc_id: id,
      nome: String(nome).trim(),
      uf: siglaUf(bruto),
      uf_id: String(idUf ?? (/^\d+$/.test(String(bruto ?? '')) ? bruto : '') ?? '').trim() || null,
      atualizado_em: new Date().toISOString(),
    });
  }
  if (!linhas.length) return { ok: false, motivo: 'a tabela de cidades veio sem id/nome reconhecíveis' };

  for (const lote of emLotes(linhas, 500)) {
    await sb(e, 'ixc_cidades?on_conflict=ixc_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: lote,
    });
  }

  // com a tradução na mão, conserta o que já está gravado
  const corrigidos = await sb(e, 'rpc/corrigir_cidades_ixc', { method: 'POST', body: {} });

  // a cidade guarda o ID do estado, não a sigla: sem a tabela de UFs o
  // cadastro fica com "25" onde deveria estar "RN"
  let ufs = null;
  try { ufs = await sincronizarUfsIxc(e); }
  catch (err) { console.error('[ufs]', err.message); ufs = { ok: false, motivo: err.message }; }

  return { ok: true, cidades: linhas.length, com_uf: linhas.filter(l => l.uf).length,
           cadastros_corrigidos: Number(corrigidos) || 0,
           ufs: ufs?.ufs || 0, cadastros_uf_corrigidos: ufs?.cadastros_uf_corrigidos || 0,
           uf_motivo: ufs?.ok ? null : (ufs?.motivo || null),
           // se faltar tradução de novo, mostrar os campos que a tabela do IXC
           // tem de verdade, em vez de pedir um terceiro chute
           campos_cidade: Object.keys(regs[0] || {}).slice(0, 40) };
}

/* Quais ids de cidade ainda aparecem em cadastro sem tradução. É o que diz se
   a tabela do IXC cobriu tudo — e, se não cobriu, exatamente o que falta. */
async function cidadesSemTraducao(e) {
  const linhas = await sb(e, 'clientes?select=cidade&cidade=not.is.null&limit=5000');
  const ids = [...new Set((linhas || [])
    .map(c => String(c.cidade || ''))
    .filter(v => /^\d+$/.test(v)))];
  if (!ids.length) return [];
  const achados = await sb(e, `ixc_cidades?ixc_id=in.(${ids.join(',')})&select=ixc_id`);
  const tem = new Set((achados || []).map(c => String(c.ixc_id)));
  return ids.filter(id => !tem.has(id));
}

const VARRER_CADA_MS = 2 * 60 * 1000;
let _ultimaVarredura = 0;

/* A última mensagem de várias conversas numa ida só (rpc
   atend_ultimas_por_conversa): direção da última sem reação e sem nota interna
   (por data) e o id da última sem nota interna. A varredura perguntava conversa
   por conversa — até 40 consultas a cada 2 minutos só no ciclo de espera.
   null = a função falhou: quem chama volta para a consulta uma a uma. */
async function ultimasPorConversa(e, ids) {
  const lista = [...new Set((ids || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
  if (!lista.length) return new Map();
  try {
    const r = await sb(e, 'rpc/atend_ultimas_por_conversa', { method: 'POST', body: { p_ids: lista } });
    if (!Array.isArray(r)) throw new Error('resposta inesperada');
    return new Map(r.map(x => [Number(x.conversa_id), x]));
  } catch (err) { console.error('[ultimas]', String(err.message).slice(0, 160)); return null; }
}

/* TRAVA COMPARTILHADA ENTRE AS INSTÂNCIAS (tabela api_travas)
   A trava na memória só vale para a instância em que roda — e a Vercel mantém
   várias vivas ao mesmo tempo: cada uma fazia a varredura inteira por conta
   própria. Em 12/2026 isso ajudou a estourar as 4 h de CPU do plano gratuito.
   Aqui é uma linha no banco, "a próxima vez é depois de X", e só uma chamada
   leva a vez. Se o banco falhar, segue como antes (seFalhar): economia nenhuma
   vale uma rotina parada. */
async function pegarTrava(e, chave, segundos, seFalhar = true) {
  try {
    const r = await sb(e, 'rpc/api_trava_pegar', { method: 'POST', body: { p_chave: chave, p_segundos: segundos } });
    return r === true;
  } catch (err) { console.error('[trava]', chave, err.message); return seFalhar; }
}
async function definirTrava(e, chave, segundos) {
  try { await sb(e, 'rpc/api_trava_definir', { method: 'POST', prefer: 'return=minimal', body: { p_chave: chave, p_segundos: segundos } }); }
  catch (err) { console.error('[trava]', chave, err.message); }
}

async function talvezVarrer(e, forcar) {
  const agora = Date.now();
  if (!forcar && agora - _ultimaVarredura < VARRER_CADA_MS) return { varrido: false };
  _ultimaVarredura = agora;
  // a mesma janela de 2 min, agora contando TODAS as instâncias (10 s a menos,
  // para a varredura seguinte não escorregar para 4 min)
  if (!forcar && !(await pegarTrava(e, 'varredura', VARRER_CADA_MS / 1000 - 10))) return { varrido: false, outra_instancia: true };
  const r = await tratarCron(e);
  return { varrido: true, ...r };
}

async function tratarCron(e) {
  const inicioCiclo = Date.now();
  const etapa = medirEtapas('varredura');   // CPU de cada parte, no medidor (rota "parte")
  // vídeos de status com mais de 10 dias. Esta rotina também roda de carona na
  // varredura de inatividade (a cada ~2 min): por isso a versão com trava de 1 h
  await talvezLimparVideosStatus(e);
  etapa('videos_status');
  const agora = new Date().toISOString();
  const pend = await sb(e,
    `atend_agendamentos?enviado_em=is.null&quando=lte.${agora}&select=id,texto,conversa_id&limit=50`);
  let enviados = 0, falhas = 0;

  for (const ag of (pend || [])) {
    const c = await sbUm(e, `atend_conversas?id=eq.${ag.conversa_id}&select=id,contato_fone`);
    if (!c) continue;
    try {
      const env = await waEnviar(e, c.contato_fone, ag.texto);
      await sb(e, 'atend_mensagens', {
        method: 'POST', prefer: 'return=minimal',
        body: { conversa_id: c.id, direcao: 'out', conteudo: ag.texto, wa_id: idDaEvolution(env), status: 'enviado' },
      });
      await sb(e, `atend_agendamentos?id=eq.${ag.id}`, {
        method: 'PATCH', prefer: 'return=minimal', body: { enviado_em: new Date().toISOString(), erro: null },
      });
      enviados++;
    } catch (err) {
      falhas++;
      await sb(e, `atend_agendamentos?id=eq.${ag.id}`, {
        method: 'PATCH', prefer: 'return=minimal', body: { erro: err.message.slice(0, 300) },
      });
    }
  }

  // ==========================================================================
  // CICLO DE ESPERA DO ATENDIMENTO HUMANO
  // Três estágios, todos configuráveis: mover para "Aguardando cliente",
  // avisar que vai encerrar, e encerrar. Antes disso, conversa assumida por
  // humano ficava parada indefinidamente — o relógio só corria para o bot.
  // ==========================================================================
  etapa('agendamentos');
  const cfgRow = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
  const cfgAt = (cfgRow && cfgRow.dados) || {};
  const agoraMs = Date.now();
  let movidas = 0, avisadas = 0, encerradasHumano = 0;

  // Atendimento ENCERRADO esperando a nota não é atendimento parado. O relógio
  // de inatividade não pode correr para ele: o cliente já foi convidado a
  // responder a pesquisa, e "continua por aí? vou encerrar" logo depois de
  // "como você avalia?" contradiz a mensagem anterior e atrapalha a resposta.
  // Quem cuida de pesquisa sem resposta é o bloco da pesquisa, mais abaixo,
  // que tem o próprio relógio.
  const naPesquisa = new Set();
  const naPesquisaFone = new Set();
  try {
    const sess = await sb(e, 'atend_sessoes?aguardando=eq.rating_humano&select=conversa_id,contato_fone');
    for (const sx of (sess || [])) {
      if (sx.conversa_id != null) naPesquisa.add(String(sx.conversa_id));
      if (sx.contato_fone) naPesquisaFone.add(String(sx.contato_fone));
    }
  } catch (err) { console.error('[inatividade] pesquisa pendente:', err.message); }
  const esperandoNota = c => naPesquisa.has(String(c.id)) || naPesquisaFone.has(String(c.contato_fone));

  // 1) sem resposta do cliente → move para "Aguardando cliente"
  // Só move se a ÚLTIMA mensagem foi nossa: se o cliente falou por último,
  // quem está devendo resposta é o atendente, não ele.
  if (cfgAt.aguardar_ativo !== false) {
    const min = Math.max(1, Number(cfgAt.aguardar_min ?? 10));
    const corte = new Date(agoraMs - min * 60000).toISOString();
    // `assumido_em` entra no filtro como TRAVA DE SEGURANÇA: quem acabou de
    // assumir não pode ser varrido, mesmo que algum caminho futuro esqueça de
    // zerar o ultima_msg_em. Foi assim que uma conversa parada desde ontem
    // voltou para "Aguardando cliente" quatro segundos depois de o atendente
    // pegá-la — o relógio media desde a última mensagem, não desde a assunção.
    const alvos = await sb(e,
      `atend_conversas?coluna=eq.atendimento&bot_ativo=is.false&deleted_at=is.null` +
      `&ultima_msg_em=lt.${corte}&or=(assumido_em.is.null,assumido_em.lt.${corte})` +
      `&select=id,contato_fone&limit=40`);
    const ultimas = await ultimasPorConversa(e, (alvos || []).filter(c => !esperandoNota(c)).map(c => c.id));
    for (const c of (alvos || [])) {
      if (esperandoNota(c)) continue;
      // nota interna (transferência, fim de atendimento) não é a última
      // palavra de ninguém: só a equipe vê. Contá-la fazia o cliente que
      // falou por último parecer ter ficado sem responder
      // (a consulta é a de ultimasPorConversa; uma a uma só se ela falhar)
      const ult = ultimas
        ? { direcao: (ultimas.get(Number(c.id)) || {}).ultima_direcao || null }
        : await sbUm(e,
          `atend_mensagens?conversa_id=eq.${c.id}&tipo=neq.reacao&direcao=neq.sys&select=direcao&order=created_at.desc&limit=1`);
      if (!ult || !ult.direcao || ult.direcao === 'in') continue;   // bola está com a gente
      await sb(e, `atend_conversas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { coluna: 'aguardando', aguardando_desde: new Date().toISOString(), aviso_inatividade_em: null },
      });
      movidas++;
    }
  }

  // 2) parado em "Aguardando cliente" → avisa uma vez que vai encerrar
  if (cfgAt.aviso_ativo !== false) {
    const min = Math.max(1, Number(cfgAt.aviso_min ?? 60));
    const corte = new Date(agoraMs - min * 60000).toISOString();
    const alvos = await sb(e,
      `atend_conversas?coluna=eq.aguardando&deleted_at=is.null&aviso_inatividade_em=is.null` +
      `&ultima_msg_em=lt.${corte}&or=(aguardando_desde.is.null,aguardando_desde.lt.${corte})` +
      `&select=id,contato_fone&limit=30`);
    const txt = String(cfgAt.aviso_texto || 'Continua por aí? Se não tivermos retorno, vou encerrar este atendimento em breve. 🙂');
    for (const c of (alvos || [])) {
      if (esperandoNota(c)) continue;
      // CARIMBA ANTES DE ENVIAR, e só segue se o carimbo foi nosso. O filtro
      // `aviso_inatividade_em=is.null` dentro do próprio UPDATE faz do carimbo
      // uma reivindicação atômica: se duas varreduras rodarem ao mesmo tempo,
      // uma volta de mãos vazias e o cliente não recebe o aviso duas vezes.
      // Carimbar antes também evita repetir o aviso quando o envio falha.
      const meu = await sb(e, `atend_conversas?id=eq.${c.id}&aviso_inatividade_em=is.null`, {
        method: 'PATCH', prefer: 'return=representation',
        body: { aviso_inatividade_em: new Date().toISOString() },
      });
      if (!meu || !meu.length) continue;                  // outra rodada pegou antes
      try {
        const env = await waEnviar(e, c.contato_fone, txt);
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: { conversa_id: c.id, direcao: 'bot', conteudo: txt, wa_id: idDaEvolution(env), status: 'enviado' },
        });
      } catch (err) { console.error('[inatividade aviso]', err.message); }
      avisadas++;
    }
  }

  // 3) avisado e ainda sem resposta → encerra
  if (cfgAt.encerrar_ativo !== false) {
    const min = Math.max(1, Number(cfgAt.encerrar_min ?? 30));
    const corte = new Date(agoraMs - min * 60000).toISOString();
    const alvos = await sb(e,
      `atend_conversas?coluna=eq.aguardando&deleted_at=is.null` +
      `&aviso_inatividade_em=lt.${corte}&ultima_msg_em=lt.${corte}&select=id,contato_fone&limit=30`);
    const txt = String(cfgAt.encerrar_texto || 'Como não tivemos retorno, encerrei este atendimento. É só mandar outra mensagem quando precisar. 💚');
    for (const c of (alvos || [])) {
      if (esperandoNota(c)) continue;
      // mesma ideia do aviso: mover a coluna É a reivindicação. Quem conseguir
      // tirar de "aguardando" é quem manda a despedida — nunca as duas rodadas.
      const meu = await sb(e, `atend_conversas?id=eq.${c.id}&coluna=eq.aguardando`, {
        method: 'PATCH', prefer: 'return=representation',
        body: {
          coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0,
          aguardando_desde: null, aviso_inatividade_em: null,
        },
      });
      if (!meu || !meu.length) continue;
      let despediu = false;
      try {
        const env = await waEnviar(e, c.contato_fone, txt);
        despediu = true;
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: { conversa_id: c.id, direcao: 'bot', conteudo: txt, wa_id: idDaEvolution(env), status: 'enviado' },
        });
      } catch (err) { console.error('[inatividade encerra]', err.message); }
      await notaEncerramento(e, c.id, FIM_INATIVIDADE,
        `sem resposta ao aviso em ${min} min` + (despediu ? ' · despedida enviada' : ' · ⚠ despedida não saiu'));
      await sb(e, `atend_sessoes?contato_fone=eq.${encodeURIComponent(c.contato_fone)}`,
        { method: 'DELETE', prefer: 'return=minimal' });
      encerradasHumano++;
    }
  }

  etapa('espera_humano');
  // ---- encerra conversas paradas com o BOT em espera ----
  // Só mexe em conversa onde o bot está no comando: se um humano assumiu,
  // ele decide quando encerrar, não o relógio.
  //
  // "Como não tivemos retorno" é uma cobrança: diz ao cliente que a bola estava
  // com ele. Por muito tempo esta varredura mandou isso para qualquer conversa
  // parada, sem olhar de quem era a bola — 19 das 32 despedidas do histórico
  // foram indevidas. Duas travas resolvem, e são as mesmas do estágio 1 do
  // ciclo humano, que já acertava:
  //   • cliente falou por último → a bola é NOSSA. Vai para a fila, não para a
  //     despedida. Eram os nove casos em que alguém mandou um documento ou uma
  //     foto que o bot não soube ler e foi encerrado como se tivesse sumido.
  //   • ninguém perguntou nada (sem sessão aberta) → encerra calado. Eram os
  //     seis casos do recibo de pagamento: o cliente pagava, recebia o "muito
  //     obrigado", e meia hora depois levava um "não tivemos retorno" de uma
  //     pergunta que nunca foi feita.
  const minutos = Number(cfgAt.bot_inatividade_min ?? process.env.ATEND_INATIVIDADE_MIN ?? 30);
  const limite = new Date(Date.now() - minutos * 60000).toISOString();
  const paradas = await sb(e,
    `atend_conversas?bot_ativo=is.true&coluna=in.(novos,atendimento)&deleted_at=is.null` +
    `&ultima_msg_em=lt.${limite}&select=id,contato_fone&limit=40`);
  let encerradas = 0, enfileiradas = 0, encerradasMudas = 0;

  // Sessão aberta é a única prova de que o bot ficou esperando uma resposta.
  // A da pesquisa não conta: ela tem relógio próprio no bloco mais abaixo.
  const comSessao = new Set();
  try {
    const abertas = await sb(e, 'atend_sessoes?select=contato_fone,aguardando&limit=200');
    for (const sx of (abertas || [])) {
      if (sx.aguardando === 'rating_humano') continue;
      if (sx.contato_fone) comSessao.add(String(sx.contato_fone));
    }
  } catch (err) { console.error('[inatividade bot] sessões:', err.message); }

  for (const c of (paradas || [])) {
    if (esperandoNota(c)) continue;
    const ult = await sbUm(e,
      `atend_mensagens?conversa_id=eq.${c.id}&tipo=neq.reacao&direcao=neq.sys&select=direcao&order=created_at.desc&limit=1`);

    // A última palavra foi do cliente: quem está devendo resposta somos nós.
    // Encerrar aqui seria mandar embora quem está esperando. Vai para a fila,
    // onde uma pessoa enxerga o que o bot não soube responder.
    if (ult && ult.direcao === 'in') {
      const meu = await sb(e, `atend_conversas?id=eq.${c.id}&coluna=in.(novos,atendimento)&bot_ativo=is.true`, {
        method: 'PATCH', prefer: 'return=representation',
        body: {
          coluna: 'fila', bot_ativo: false, atendente_id: null,
          fila_desde: new Date().toISOString(), assumido_em: null, assumido_por: null,
        },
      }).catch(err => { console.error('[inatividade bot] fila:', err.message); return null; });
      if (!meu || !meu.length) continue;
      await sb(e, `atend_sessoes?contato_fone=eq.${encodeURIComponent(c.contato_fone)}`,
        { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
      enfileiradas++;
      continue;
    }

    // tirar da coluna é a reivindicação: só quem conseguir manda a despedida
    const meu = await sb(e, `atend_conversas?id=eq.${c.id}&coluna=in.(novos,atendimento)`, {
      method: 'PATCH', prefer: 'return=representation',
      body: { coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0 },
    });
    if (!meu || !meu.length) continue;

    // Nada estava pendente: arquiva sem dizer nada. Silêncio é melhor que uma
    // despedida que não corresponde a conversa nenhuma.
    if (!comSessao.has(String(c.contato_fone))) {
      await notaEncerramento(e, c.id, FIM_INATIVIDADE, `parada no bot há ${minutos} min, sem pendência · nada enviado`);
      encerradasMudas++;
      continue;
    }

    const despedida = 'Como não tivemos retorno, vou encerrar este atendimento por aqui. 👋\n' +
      'Se precisar, é só mandar outra mensagem que começamos de novo. A MoviOn agradece! 💚';
    let despediu = false;
    try { await waEnviar(e, c.contato_fone, despedida); despediu = true; } catch (err) { console.error('[atendimento]', err.message); }
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: { conversa_id: c.id, direcao: 'bot', conteudo: despedida },
    });
    await notaEncerramento(e, c.id, FIM_INATIVIDADE,
      `sem resposta ao bot em ${minutos} min` + (despediu ? ' · despedida enviada' : ' · ⚠ despedida não saiu'));
    await sb(e, `atend_sessoes?contato_fone=eq.${encodeURIComponent(c.contato_fone)}`,
      { method: 'DELETE', prefer: 'return=minimal' });
    encerradas++;
  }

  etapa('bot_parado');
  // ---- pesquisa de satisfação sem resposta ----
  // A conversa já está em "resolvidos", então o encerramento por inatividade
  // acima não a alcança. Passada a janela de insistência, avisa o cliente que
  // encerrou e libera o bot — senão ele ficaria preso na pesquisa até 24h.
  let pesquisasEncerradas = 0;
  try {
    const pend2 = await sb(e,
      `atend_sessoes?aguardando=eq.rating_humano&select=contato_fone,conversa_id,variaveis&limit=60`);
    const agoraMs = Date.now();
    for (const sx of (pend2 || [])) {
      const ate = sx.variaveis && sx.variaveis.insistir_ate ? new Date(sx.variaveis.insistir_ate).getTime() : 0;
      if (!ate || agoraMs < ate) continue;                  // ainda dentro da janela
      // APAGA A SESSÃO ANTES DE ENVIAR: o DELETE com retorno é a reivindicação.
      // Apagando depois, duas varreduras simultâneas liam a mesma sessão e o
      // cliente recebia "Não recebemos sua avaliação" duas vezes seguidas.
      const minha = await sb(e, `atend_sessoes?contato_fone=eq.${encodeURIComponent(sx.contato_fone)}`,
        { method: 'DELETE', headers: { Prefer: 'return=representation' } });
      if (!minha || !minha.length) continue;                // outra rodada pegou antes
      const msg = 'Não recebemos sua avaliação, tudo bem. 🙂\n'
        + 'Seu atendimento foi encerrado. Se precisar de algo, é só mandar uma mensagem. A MoviOn agradece! 💚';
      try {
        const env = await waEnviar(e, sx.contato_fone, msg);
        if (sx.conversa_id) {
          await sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: sx.conversa_id, direcao: 'bot', conteudo: msg, wa_id: idDaEvolution(env), status: 'enviado' },
          });
        }
      } catch (err) { console.error('[atendimento]', err.message); }
      pesquisasEncerradas++;
    }
  } catch (err) { console.error('[atendimento] pesquisa cron:', err.message); }

  etapa('pesquisa');
  let sessoes = 0;
  try {
    const r = await fetch(`${e.SUPA_URL}/rest/v1/rpc/atend_limpar_sessoes`, {
      method: 'POST',
      headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    sessoes = await r.json();
  } catch { /* não crítico */ }

  etapa('sessoes');
  // cobrança automática: só age nas trilhas ligadas e dentro da janela
  let auto = null;
  // antes da rodada: o score e o modo de cada cliente, uma vez por dia
  try { await atualizarPerfisDeCobranca(e); } catch (err) { console.error('[cobranca] score do dia:', err.message); }
  try { auto = await cobrancaAutomatica(e, { desde: inicioCiclo }); }
  catch (err) { console.error('[cobranca auto]', err.message); auto = { erro: err.message }; }
  etapa('cobranca');

  // campanhas em massa: a fila anda aqui, respeitando prazo e ritmo
  let campanhas = null;
  try { campanhas = await processarCampanhas(e, { ate: inicioCiclo + 45000 }); }
  catch (err) { console.error('[campanhas]', err.message); campanhas = { erro: err.message }; }
  etapa('campanhas');

  // ---- chat interno: arquivos com mais de 90 dias (programadas e lembretes saem pelo banco) ----
  let interno = null;
  try { interno = await limparArquivosDoChat(e); }
  catch (err) { console.error('[chat interno] arquivos:', err.message); interno = { erro: err.message }; }
  etapa('chat_arquivos');

  // ---- chat interno: cliente esperando demais na fila ----
  let filaChat = null;
  try { filaChat = await avisarFilaNoChat(e, cfgAt); }
  catch (err) { console.error('[fila] chat interno:', err.message); filaChat = { erro: err.message }; }
  etapa('fila_chat');

  // pagamento confirmado: substitui o SMS que o IXC manda hoje pelo gateway
  // Gammu/Evotrix — ver o comentário grande na função para o porquê
  let pagamento = null;
  try { pagamento = await avisarPagamentosConfirmados(e); }
  catch (err) { console.error('[pagamento confirmado]', err.message); pagamento = { erro: err.message }; }
  etapa('pagamento');

  // parabéns de aniversário: o mesmo que o IXC manda por SMS hoje, pelo canal
  // em que o cliente pode responder
  let aniversario = null;
  try { aniversario = await enviarParabens(e); }
  catch (err) { console.error('[aniversario]', err.message); aniversario = { erro: err.message }; }
  etapa('aniversario');

  // contas a pagar: o financeiro do dia no WhatsApp de quem paga as contas
  let contas = null;
  try { contas = await avisarContasAPagar(e); }
  catch (err) { console.error('[contas a pagar]', err.message); contas = { erro: err.message }; }
  etapa('contas');

  // e os movimentos: baixa, cancelamento e estorno, assim que acontecem
  let movimentos = null;
  try { movimentos = await avisarMovimentosContas(e); }
  catch (err) { console.error('[movimentos]', err.message); movimentos = { erro: err.message }; }
  etapa('movimentos');

  // frota: documentos e manutenções vencidos ou perto de vencer, na hora do lembrete
  let frota = null;
  try { frota = await avisarFrota(e); }
  catch (err) { console.error('[frota]', err.message); frota = { erro: err.message }; }
  etapa('frota');

  // a IA aprende com os atendimentos finalizados e cuida sozinha da base:
  // guarda o que vale para todos, descarta o repetido e o que não serve, e
  // tira o que não aparece mais. Por último e com orçamento de tempo: é o que
  // menos pode atrasar o resto.
  // Aprender e cuidar da base não tem pressa (ninguém espera por isso na tela):
  // a cada 6 min, contando todas as instâncias, em vez de a cada 2.
  let iaAprendeu = null, iaCuradoria = null;
  if (cfgAt.ia_aprender_ativo === false) iaAprendeu = iaCuradoria = { desligado: true };
  else if (await pegarTrava(e, 'ia_aprender', 360, false)) {
    try { iaAprendeu = await aprenderComConversas(e, cfgAt, inicioCiclo); }
    catch (err) { console.error('[ia aprende]', err.message); iaAprendeu = { erro: err.message }; }
    try { iaCuradoria = await curarBaseIA(e, cfgAt, inicioCiclo, { jaChamouGroq: !!(iaAprendeu && iaAprendeu.lidas) }); }
    catch (err) { console.error('[ia curadoria]', err.message); iaCuradoria = { erro: err.message }; }
  } else iaAprendeu = { aguardando: true };
  etapa('ia');

  return { ok: true, enviados, falhas, encerradas_por_inatividade: encerradas, ia_aprendeu: iaAprendeu, ia_curadoria: iaCuradoria,
           bot_parado: { despedidas: encerradas, para_fila: enfileiradas, caladas: encerradasMudas },
           espera: { movidas, avisadas, encerradas: encerradasHumano },
           pesquisas_encerradas: pesquisasEncerradas, sessoes_expiradas: sessoes,
           cobranca: auto, campanhas, pagamento, interno, fila_chat: filaChat, aniversario, contas, movimentos, frota };
}

// ============================================================================
// CHAT INTERNO — arquivos antigos
// ----------------------------------------------------------------------------
// As mensagens programadas, os lembretes e o prazo das tarefas são entregues
// pelo próprio banco, a cada minuto (atend_chat_entregar, em
// infra/chat-interno-2.sql). Aqui só fica o que o banco não faz: apagar do
// armazenamento os arquivos com mais de 90 dias e os que subiram e não viraram
// mensagem. A mensagem continua, dizendo que o arquivo saiu.
// ============================================================================
const CHAT_ARQUIVO_DIAS = 90;
async function limparArquivosDoChat(e) {
  if (!(await pegarTrava(e, 'chat_arquivos', 6 * 3600, false))) return null;     // 4 vezes por dia, contando todas as instâncias
  const velhos = (await sb(e, 'rpc/chat_anexos_velhos', { method: 'POST', body: { p_dias: CHAT_ARQUIVO_DIAS } })) || [];
  const nomes = velhos.map(String).filter(Boolean);
  if (!nomes.length) return { apagados: 0 };
  const r = await fetch(`${e.SUPA_URL}/storage/v1/object/chat-interno`, {
    method: 'DELETE', headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: nomes }),
  });
  if (!r.ok) throw new Error(`Storage ${r.status} ao apagar`);
  await sb(e, 'rpc/chat_anexos_apagados', { method: 'POST', body: { p_paths: nomes } });
  return { apagados: nomes.length };
}

// ============================================================================
// CHAT INTERNO — destino de uma mensagem
// ----------------------------------------------------------------------------
// O painel fala em "chave": 'canal:<nome>', 'dm:<id do colega>', 'grupo:<id>'
// ou 'os:<id da OS>'. A conversa consigo mesmo ('dm:<meu id>') são as anotações
// e os lembretes. Abas abertas antes desta versão ainda mandam canal/dm_para
// soltos, e continuam valendo.
// ============================================================================
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function destinoDoChat(body) {
  const ch = String(body.chave || '');
  if (ch.startsWith('canal:')) return { canal: ch.slice(6) };
  if (ch.startsWith('dm:')) return { dm_para: ch.slice(3) };
  if (ch.startsWith('grupo:')) return { grupo_id: Number(ch.slice(6)) };
  if (ch.startsWith('os:')) return { os_id: Number(ch.slice(3)) };       // conversa da OS com o técnico (moviTec)
  if (body.grupo_id) return { grupo_id: Number(body.grupo_id) };
  if (body.canal) return { canal: String(body.canal) };
  if (body.dm_para) return { dm_para: String(body.dm_para) };
  return null;
}

// a mensagem citada numa resposta é da mesma conversa em que a resposta vai?
// (sem isto daria para "citar" a mensagem de uma conversa que a pessoa nem vê)
export function mesmaConversaDoChat(o, d, eu) {
  if (!o || !d) return false;
  if (d.os_id != null) return o.os_id != null && Number(o.os_id) === Number(d.os_id);
  if (o.os_id != null) return false;
  if (d.canal != null) return o.canal === d.canal && o.grupo_id == null;
  if (d.grupo_id != null) return o.grupo_id != null && Number(o.grupo_id) === Number(d.grupo_id);
  if (d.dm_para != null) return !o.canal && o.grupo_id == null &&
    ((o.autor_id === eu && o.dm_para === d.dm_para) || (o.autor_id === d.dm_para && o.dm_para === eu));
  return false;
}

// devolve o motivo da recusa, ou null quando a pessoa pode mandar ali
async function destinoRecusado(e, user, d) {
  if (!d) return 'Escolha para quem vai a mensagem.';
  if (d.canal != null) {
    const c = String(d.canal).trim();
    return c && c.length <= 60 ? null : 'Canal inválido.';
  }
  if (d.dm_para != null) {
    if (!UUID_RE.test(d.dm_para)) return 'Colega inválido.';
    if (d.dm_para === user.id) return null;                              // anotações e lembretes
    const p = await sbUm(e, `perfis?id=eq.${d.dm_para}&atendimento=is.true&select=id`);
    return p ? null : 'Esse colega não está mais na equipe do atendimento.';
  }
  if (d.grupo_id != null) {
    if (!Number.isInteger(d.grupo_id) || d.grupo_id <= 0) return 'Grupo inválido.';
    const m = await sbUm(e, `atend_chat_grupo_membros?grupo_id=eq.${d.grupo_id}&user_id=eq.${user.id}&select=grupo_id`)
      .catch(() => null);
    return m ? null : 'Você não participa deste grupo.';
  }
  if (d.os_id != null) {
    if (!Number.isInteger(d.os_id) || d.os_id <= 0) return 'OS inválida.';
    const o = await sbUm(e, `campo_os?id=eq.${d.os_id}&select=id,tecnico_id`);
    return !o ? 'Esta OS não existe mais.' : o.tecnico_id ? null : 'Esta OS está sem técnico: escolha um técnico antes de conversar.';
  }
  return 'Escolha para quem vai a mensagem.';
}
// as colunas de destino de uma linha de atend_chat_interno
const colunasDoDestino = d => ({
  canal: d.canal ?? null, dm_para: d.dm_para ?? null,
  ...(d.grupo_id != null ? { grupo_id: d.grupo_id } : {}),
  ...(d.os_id != null ? { os_id: d.os_id } : {}),
});

// aviso de grupo (criou, entrou, saiu): mensagem do tipo "sistema", que o
// painel mostra no meio da conversa e não conta como não lida
async function avisoNoGrupo(e, grupoId, autorId, texto) {
  await sb(e, 'atend_chat_interno', {
    method: 'POST', prefer: 'return=minimal',
    body: { grupo_id: grupoId, autor_id: autorId, tipo: 'sistema', texto },
  }).catch(err => console.error('[chat] aviso do grupo:', err.message));
}

// membros válidos: só quem está na equipe do atendimento
async function membrosValidos(e, ids) {
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(x => UUID_RE.test(x)))];
  if (!lista.length) return [];
  const ok = await sb(e, `perfis?id=in.(${lista.join(',')})&atendimento=is.true&select=id,nome`);
  return ok || [];
}

// ============================================================================
// CHAT INTERNO — cliente esperando demais na fila
// ----------------------------------------------------------------------------
// O painel de cada um já toca e mostra o aviso no canto; aqui fica o registro
// no canal do setor da conversa (no Geral, sem setor), que a equipe toda vê:
// aos fila_alerta_min minutos para quem atende o setor, aos
// fila_alerta_super_min chamando a supervisão. Uma vez por nível e por entrada
// na fila: a chave de atend_fila_alertas é a reivindicação, como o carimbo das
// programadas, e duas varreduras juntas não postam em dobro.
//
// Com o expediente fechado não posta. Quem escreveu de madrugada aparece na
// abertura, e várias conversas que passam do tempo na mesma varredura viram
// uma mensagem só por setor, para não lotar o chat. Desde 12/2026 o chat
// interno não tem mais canal por setor: tudo vai para o #Geral, com o setor
// escrito no aviso.
//
// Mensagem do sistema: sem autor (o painel mostra "MoviTalk") e com a
// conversa, para o botão "Abrir conversa".
// ============================================================================
function esperaLegivel(min) {
  min = Math.floor(min);
  if (min < 60) return min + ' min';
  const h = Math.floor(min / 60), r = min % 60;
  return h + 'h' + (r ? String(r).padStart(2, '0') : '');
}

async function avisarFilaNoChat(e, cfg) {
  if (cfg.fila_alerta_ativo === false) return { postadas: 0 };
  if (!horarioSituacao(await horarioConfig(e), new Date()).aberto) return { postadas: 0, fechado: true };
  const min = Number(cfg.fila_alerta_min) || FILA_ALERTA_MIN;
  const superMin = Math.max(min, Number(cfg.fila_alerta_super_min) || FILA_ALERTA_SUPER_MIN);
  const agora = Date.now();
  const corte = new Date(agora - min * 60000).toISOString();
  const fila = await sb(e,
    `atend_conversas?coluna=eq.fila&deleted_at=is.null&fila_desde=lte.${encodeURIComponent(corte)}` +
    `&select=id,contato_nome,contato_fone,setor,fila_desde&order=fila_desde.asc&limit=100`);
  if (!fila || !fila.length) return { postadas: 0 };
  // o nome do setor só entra no aviso se ele existe e está ativo
  const setores = new Set(((await sb(e, 'atend_setores?ativo=is.true&select=nome')) || []).map(x => x.nome));

  const grupos = new Map();
  for (const c of fila) {
    const minutos = (agora - new Date(c.fila_desde).getTime()) / 60000;
    // já passou dos dois tempos (varredura atrasada, madrugada): só o nível de cima
    const nivel = minutos >= superMin ? 'super' : 'setor';
    const meu = await sb(e, 'atend_fila_alertas', {
      method: 'POST', prefer: 'return=representation,resolution=ignore-duplicates',
      body: { conversa_id: c.id, fila_desde: c.fila_desde, nivel },
    }).catch(err => { console.error('[fila] reivindicar:', err.message); return null; });
    if (!meu || !meu.length) continue;
    const setor = c.setor && setores.has(c.setor) ? c.setor : null;
    const k = (setor || '') + '|' + nivel;
    if (!grupos.has(k)) grupos.set(k, { setor, nivel, itens: [] });
    grupos.get(k).itens.push({ c, minutos });
  }

  let postadas = 0;
  for (const g of grupos.values()) {
    const sup = g.nivel === 'super';
    const nome = c => String(c.contato_nome || '').trim() || c.contato_fone || 'Cliente sem nome';
    const de = g.setor ? `${g.setor}: ` : '';
    let texto;
    if (g.itens.length === 1) {
      const { c, minutos } = g.itens[0];
      texto = `${sup ? '🚨' : '⏱'} ${de}${nome(c)} está esperando na fila há ${esperaLegivel(minutos)}.`;
    } else {
      const lista = g.itens.slice(0, 6).map(({ c, minutos }) => `${nome(c)} (${esperaLegivel(minutos)})`);
      const resto = g.itens.length - lista.length;
      const juntos = resto > 0 ? lista.join(', ') + ` e mais ${resto}`
        : lista.slice(0, -1).join(', ') + ' e ' + lista[lista.length - 1];
      texto = `${sup ? '🚨' : '⏱'} ${de}${g.itens.length} clientes esperando na fila há mais de ${sup ? superMin : min} min: ${juntos}.`;
    }
    if (sup) texto += ' Supervisão avisada.';
    try {
      await sb(e, 'atend_chat_interno', {
        method: 'POST', prefer: 'return=minimal',
        body: {
          canal: 'Geral', dm_para: null, autor_id: null, tipo: sup ? 'fila_super' : 'fila',
          conversa_id: g.itens.length === 1 ? g.itens[0].c.id : null, texto,
        },
      });
      postadas++;
    } catch (err) {
      console.error('[fila] postar:', err.message);
      // devolve a reivindicação: a próxima varredura tenta de novo
      for (const { c } of g.itens) {
        await sb(e, `atend_fila_alertas?conversa_id=eq.${c.id}&nivel=eq.${g.nivel}` +
          `&fila_desde=eq.${encodeURIComponent(c.fila_desde)}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
      }
    }
  }
  return { postadas };
}

// ============================================================================
// AUTENTICAÇÃO — valida o token do usuário e devolve o perfil do módulo
// ============================================================================
// Telas financeiras do MoviOne: a MESMA lista de index.html (TELAS_FINANCEIRAS)
// e da função do banco telas_do_grupo('financeiro'). Um teste compara as três.
export const TELAS_FINANCEIRAS = ['painel', 'diario', 'fluxo', 'pagar', 'contas', 'compras', 'tesouraria', 'caixa', 'simulador',
  'governanca', 'planejamento', 'intel', 'analises', 'bancos', 'plano', 'fornecedores'];

async function autenticar(e, req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) { const err = new Error('Token ausente.'); err.status = 401; throw err; }

  let userId = null;
  try {
    const r = await pedirAoBanco(`${e.SUPA_URL}/auth/v1/user`, {
      headers: { apikey: e.SRV, Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error('sessão inválida');
    userId = JSON.parse(r.txt).id;
  } catch (falha) {
    if (falha.semBanco) throw falha;          // não é a sessão que venceu: o 401 tiraria a pessoa da tela
    const err = new Error('Sessão inválida ou expirada.'); err.status = 401; throw err;
  }

  const p = await sbUm(e, `perfis?id=eq.${userId}&select=id,nome,email,perfil,modulos,modulos_ver,atendimento,atend_setor,atend_setores,atend_admin,atend_pode_editar,atend_pode_apagar,atend_so_proprias`);
  if (!p) { const err = new Error('Perfil não encontrado.'); err.status = 403; throw err; }
  if (!p.atendimento) { const err = new Error('Seu usuário não tem acesso ao Centro de Atendimento.'); err.status = 403; throw err; }

  return {
    id: p.id,
    nome: p.nome,
    email: p.email,
    // setores que a pessoa atende (Equipe e setores › Setor). Vazio = vê tudo.
    // `setor` é o principal: o padrão ao abrir um atendimento.
    setores: (Array.isArray(p.atend_setores) && p.atend_setores.length
      ? [...new Set(p.atend_setores.filter(Boolean).map(String))]
      : (p.atend_setor ? [p.atend_setor] : [])),
    setor: p.atend_setor || (Array.isArray(p.atend_setores) && p.atend_setores[0]) || null,
    // Admin do ATENDIMENTO é decidido pelo atend_admin, não pelo perfil do
    // MoviOn. 'operador' ali significa acesso ao financeiro/estoque — herdar
    // isso como admin do atendimento anulava o filtro de setor: quem fosse
    // operador via todas as conversas, mesmo com setor definido.
    admin: !!p.atend_admin || p.perfil === 'admin',
    // "Vê só as próprias conversas" (Equipe e setores): a fila do setor e as
    // finalizadas continuam; a conversa em andamento com outro atendente, não.
    // Administrador sempre vê tudo.
    soProprias: !!p.atend_so_proprias && !(!!p.atend_admin || p.perfil === 'admin'),
    // administrador do MoviOne: o único que mexe na conta (e-mail/senha) de quem também usa o MoviOne
    adminMoviOne: p.perfil === 'admin',
    // Editar e apagar mensagem enviada: o admin sempre pode; os demais só com
    // a permissão liberada na tela Equipe e setores. Nasce desligado — era o
    // comportamento de antes (só admin), e liberar é decisão por pessoa.
    podeEditar: !!p.atend_admin || p.perfil === 'admin' || !!p.atend_pode_editar,
    podeApagar: !!p.atend_admin || p.perfil === 'admin' || !!p.atend_pode_apagar,
    // Dados financeiros do MoviOne (lembrete de contas a pagar): a mesma regra
    // do banco, pode_modulo('financeiro'). Administrador e quem não tem lista
    // própria de telas: sim; com lista, só se ela tiver alguma tela financeira.
    financeiro: p.perfil === 'admin' || !Array.isArray(p.modulos)
      || p.modulos.some(t => TELAS_FINANCEIRAS.includes(t)),
    // e pode ALTERAR (pode_modulo_editar): alguma tela financeira da lista sem "só ver"
    financeiroEditar: p.perfil === 'admin' || !Array.isArray(p.modulos)
      || p.modulos.some(t => TELAS_FINANCEIRAS.includes(t) && !(Array.isArray(p.modulos_ver) && p.modulos_ver.includes(t))),
    // Cobrança "só ver" no MoviOne (a mesma regra de soVerBarra('cobranca')): pode ler, não envia nem altera
    cobranca: p.perfil === 'admin' || !Array.isArray(p.modulos) || p.modulos.some(t => t === 'cobranca' || t === 'intel'),
    cobrancaSoVer: p.perfil !== 'admin' && Array.isArray(p.modulos) && Array.isArray(p.modulos_ver) && p.modulos_ver.includes('cobranca'),
  };
}

// filtro PostgREST de setor conforme o papel
// Conversa SEM setor (cliente não escolheu, ou pediu atendente direto) fica
// visível para todo mundo: quem assumir é que define o setor. Por isso o filtro
// é "meu setor OU nenhum setor", não só o meu.
/* O atendente só enxerga clientes de conversas do seu setor. Sem isto, saber
   o id do IXC bastava para ler fatura, endereço e conexão de qualquer cliente
   — inclusive de conversa que ele não pode abrir. Admin e usuário sem setor
   definido continuam vendo tudo. */
async function podeVerCliente(e, user, ixcId) {
  if (user.admin || (!user.setores.length && !user.soProprias)) return true;
  const id = String(ixcId || '').trim();
  if (!id) return false;
  // conversa dele que eu posso ver: do meu setor (ou sem setor) e, para quem vê
  // só as próprias, na fila, finalizada ou comigo
  const achou = await sbUm(e,
    `atend_conversas?cliente_ixc_id=eq.${encodeURIComponent(id)}&deleted_at=is.null` +
    `${filtroSetor(user)}&select=id&limit=1`);
  if (achou) return true;

  // Cliente que ainda não tem conversa NENHUMA não pertence a setor nenhum —
  // não há o que proteger. A regra acima derivava a permissão das conversas
  // existentes, o que é circular: sem conversa, ninguém podia começar nada.
  // Era o que barrava a cobrança de mandar aviso para quem nunca escreveu.
  const alguma = await sbUm(e,
    `atend_conversas?cliente_ixc_id=eq.${encodeURIComponent(id)}&deleted_at=is.null&select=id&limit=1`);
  return !alguma;
}

/* Nome e e-mail de uma conta criada/editada pelo MoviTalk. O nome aparece em
   telas do MoviOne (Usuários): sem < > " ` \ — nada que vire HTML ou feche um
   atributo. O e-mail: só o formato comum, sem aspas nem sinais. */
const nomeContaValido = n => n.length >= 2 && n.length <= 80 && !/[<>"`\\]/.test(n);
const emailContaValido = m => m.length <= 120 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(m) && !/@moviapp\.local$/i.test(m);
/* Conta SÓ do MoviTalk: perfil 'user', nenhuma tela do MoviOne, sem MoviFiber
   nem roteadores. Mexer no e-mail ou na senha é ser dono da conta: o
   administrador do MoviOne mexe em qualquer uma; o administrador só do MoviTalk,
   na própria e nas que são só do MoviTalk. A regra sai do cadastro da pessoa. */
function contaSoMoviTalk(p) {
  return !!p && p.perfil === 'user' && Array.isArray(p.modulos) && p.modulos.length === 0 && !p.movifiber && !p.roteadores;
}
function podeEditarConta(user, p) {
  return !!user && !!p && user.admin && (user.adminMoviOne || p.id === user.id || contaSoMoviTalk(p));
}

/* Quem pode ver e mexer numa conversa — a regra única de todas as ações.
   Setor, como sempre: o meu ou nenhum. E, para quem está marcado "Vê só as
   próprias conversas", o dono: a conversa em ANDAMENTO com outro atendente
   fica de fora. A fila (sem dono) continua visível ao setor, senão ninguém
   assume, e as finalizadas também — foi o combinado: finalizada, todos veem
   normalmente. Linha sem as colunas do dono nega (falha fechado). A mesma
   regra está no banco (atend_ve_conversa), para o tempo real e a leitura direta. */
const SEM_ACESSO_DONO = 'Esta conversa está com outro atendente.';
function motivoSemAcesso(user, c) {
  if (!c) return 'Conversa não encontrada.';
  if (user.admin) return null;
  if (user.setores.length && c.setor && !user.setores.includes(c.setor)) return 'Conversa de outro setor.';
  if (user.soProprias) {
    if (c.atendente_id === undefined || c.coluna === undefined) return SEM_ACESSO_DONO;
    if (c.coluna !== 'resolvidos' && c.atendente_id && c.atendente_id !== user.id) return SEM_ACESSO_DONO;
  }
  return null;
}
async function podeVerConversa(user, c) {
  return !!c && !motivoSemAcesso(user, c);
}

// a mesma regra nas listas: fila (sem dono), finalizadas e as minhas
function donoExpr(user) {
  if (user.admin || !user.soProprias) return '';
  return `or(coluna.eq.resolvidos,atendente_id.is.null,atendente_id.eq.${pgQ(user.id)})`;
}
function filtroSetor(user) {
  if (user.admin) return '';
  const dono = donoExpr(user);
  // sem a opção: o filtro de sempre (com um setor só, igual byte a byte ao de antes)
  if (!dono) {
    const l = user.setores;
    if (!l.length) return '';
    return l.length === 1
      ? `&or=(setor.eq.${encodeURIComponent(l[0])},setor.is.null)`
      : `&or=(setor.in.(${l.map(x => encodeURIComponent(pgQ(x))).join(',')}),setor.is.null)`;
  }
  return '&and=' + encodeURIComponent(`(${[setorExpr(user), dono].filter(Boolean).join(',')})`);
}

/* ===== LISTAGENS PAGINADAS (conversas e mensagens) =========================

   Conversas. O painel recebia as 300 mais recentes no bootstrap e só 200 a
   cada atualização em tempo real; com 330 conversas, ~130 sumiam da tela
   "Conversas" e da busca. Pior: com um limite único pelas mais recentes, uma
   conversa EM ANDAMENTO parada há semanas cairia para fora e sumiria do
   quadro. Agora a lista do painel traz todas as abertas (qualquer idade) e as
   resolvidas mais recentes; o resto do histórico vem em páginas, por cursor.

   Os filtros combinados (setor + cursor/busca) vão num and=(...) só: dois
   or= na mesma consulta não se combinam no PostgREST. Valores com : . , ou
   espaço entram entre aspas dentro das expressões lógicas. */
const CONV_PAGINA = 300;
const CONV_ORDEM = 'order=ultima_msg_em.desc.nullslast,id.desc';
const pgQ = v => '"' + String(v).replace(/["\\]/g, '') + '"';
function setorExpr(user) {
  if (user.admin || !user.setores.length) return '';
  const l = user.setores;
  return l.length === 1 ? `or(setor.eq.${pgQ(l[0])},setor.is.null)` : `or(setor.in.(${l.map(pgQ).join(',')}),setor.is.null)`;
}
function filtroLogico(user, expr) {
  return '&and=' + encodeURIComponent(`(${[setorExpr(user), donoExpr(user), expr].filter(Boolean).join(',')})`);
}
// ordem do painel: mais recente primeiro, sem data por último, desempate pelo id
function ordemConversa(a, b) {
  const x = a.ultima_msg_em ? Date.parse(a.ultima_msg_em) : -Infinity;
  const y = b.ultima_msg_em ? Date.parse(b.ultima_msg_em) : -Infinity;
  return y - x || (b.id - a.id);
}
const cursorDe = c => (c ? { em: c.ultima_msg_em || null, id: c.id } : null);
function limiteConversas(v) { return Math.min(Math.max(Number(v) || CONV_PAGINA, 1), 500); }

async function listarConversasPainel(e, user, limite) {
  const n = limiteConversas(limite);
  const [abertas, resolvidas] = await Promise.all([
    sb(e, `atend_conversas?select=*&deleted_at=is.null&coluna=neq.resolvidos${filtroSetor(user)}&${CONV_ORDEM}&limit=1000`),
    sb(e, `atend_conversas?select=*&deleted_at=is.null&coluna=eq.resolvidos${filtroSetor(user)}&${CONV_ORDEM}&limit=${n + 1}`),
  ]);
  const res = resolvidas || [];
  const mais = res.length > n;
  const pagina = res.slice(0, n);
  return { conversas: [...(abertas || []), ...pagina].sort(ordemConversa), mais_antigas: mais, cursor: mais ? cursorDe(pagina[pagina.length - 1]) : null };
}

// resolvidas mais antigas que o cursor (as abertas já vêm todas na primeira)
async function conversasAntigas(e, user, cursor, limite) {
  const n = limiteConversas(limite);
  const id = Number(cursor && cursor.id) || 0;
  const expr = cursor && cursor.em
    ? `or(ultima_msg_em.lt.${pgQ(cursor.em)},and(ultima_msg_em.eq.${pgQ(cursor.em)},id.lt.${id}),ultima_msg_em.is.null)`
    : `and(ultima_msg_em.is.null,id.lt.${id})`;
  const lista = await sb(e, `atend_conversas?select=*&deleted_at=is.null&coluna=eq.resolvidos${filtroLogico(user, expr)}&${CONV_ORDEM}&limit=${n + 1}`) || [];
  const mais = lista.length > n;
  const pagina = lista.slice(0, n);
  return { conversas: pagina, mais_antigas: mais, cursor: mais ? cursorDe(pagina[pagina.length - 1]) : null };
}

// ============================================================================
// HANDLER
// ============================================================================
// ============================================================================
// CAMPANHAS — notificação manual em massa (fila + prazo + anti-bloqueio)
// ============================================================================
/* Intervalo humano: nunca o mesmo valor duas vezes seguidas. */
function campIntervalo(base) {
  // piso de 6s: abaixo disso o padrão fica evidente para o antispam, por mais
  // urgente que seja o aviso
  const b = Math.max(6, Number(base) || 25);
  return Math.round(b * (0.6 + Math.random() * 0.8)) * 1000;   // ±40%
}

/* Pequenas variações no texto para as mensagens não saírem idênticas.
   Não muda o sentido — só evita 600 cópias byte a byte iguais. */
function campVariar(texto, nome) {
  let t = String(texto || '');
  const primeiro = String(nome || '').trim().split(/\s+/)[0] || '';
  t = t.replace(/%nomecliente%/gi, primeiro)
       .replace(/\{nome\}/gi, primeiro)
       .replace(/\{primeiro_nome\}/gi, primeiro);
  // saudação conforme a hora DE QUEM RECEBE: em UTC, 9 da manhã no Nordeste
  // é meio-dia, e o cliente ouvia "Boa tarde" com o café na mão
  const h = janelaAgoraISP().hora;
  const saud = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  t = t.replace(/^(bom dia|boa tarde|boa noite)/i, saud);
  return t;
}

function campJanelaOk(c, agora) {
  const dias = Array.isArray(c.dias_semana) && c.dias_semana.length ? c.dias_semana : [1,2,3,4,5,6];
  const { semana, hm } = janelaAgoraISP(agora);
  if (!dias.includes(semana)) return false;
  return hm >= String(c.janela_ini).slice(0,5) && hm <= String(c.janela_fim).slice(0,5);
}

/* Processa a fila de campanhas. Chamada pelo cron e pelo pulso do agendador
   do banco (acao campanha.pulso, a cada minuto). `ate` é a hora-limite desta
   chamada: a função da Vercel vive 60 s, e um lote com pausas de 25 s não cabe
   nisso — o que não couber fica para o próximo pulso. */
async function processarCampanhas(e, { ate = Date.now() + 40000 } = {}) {
  const ativas = await sb(e,
    'atend_campanhas?status=in.(enfileirada,enviando)&select=*&order=criado_em.asc&limit=3');
  if (!ativas || !ativas.length) return { ok: true, campanhas: 0 };

  const agora = new Date();
  const hojeISO = agora.toISOString().slice(0, 10);
  const resumo = [];

  for (const c of ativas) {
    // PRAZO VENCIDO: encerra e marca quem não recebeu. Sem isto a fila
    // continuaria amanhã, avisando de manutenção que já passou.
    if (c.expira_em && new Date(c.expira_em) <= agora) {
      const pend = await sb(e, `atend_campanha_alvos?campanha_id=eq.${c.id}&status=eq.pendente&select=id`);
      const qtd = (pend || []).length;
      if (qtd) {
        await sb(e, `atend_campanha_alvos?campanha_id=eq.${c.id}&status=eq.pendente`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { status: 'expirado', motivo: 'prazo da notificação encerrado' },
        });
      }
      await sb(e, `atend_campanhas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: {
          status: qtd ? 'expirada' : 'concluida', nao_enviados: qtd,
          concluido_em: new Date().toISOString(),
          erro: qtd ? `${qtd} cliente(s) não receberam: o prazo venceu antes.` : null,
        },
      });
      resumo.push({ id: c.id, expirada: true, nao_enviados: qtd });
      continue;
    }

    // envio programado: só começa na hora marcada
    if (c.inicia_em && new Date(c.inicia_em) > agora) { resumo.push({ id: c.id, pulou: 'programada' }); continue; }
    if (!campJanelaOk(c, agora)) { resumo.push({ id: c.id, pulou: 'fora da janela' }); continue; }

    // O lote acompanha o tempo que RESTA: prazo apertado manda mais por
    // rodada; com folga, mantém o ritmo calmo que protege o número.
    let lote = 8;
    const pend = await sb(e, `atend_campanha_alvos?campanha_id=eq.${c.id}&status=eq.pendente&select=id`);
    const faltam = (pend || []).length;
    if (c.expira_em && faltam) {
      const minRestantes = Math.max(1, (new Date(c.expira_em) - agora) / 60000);
      const porRodada = Math.ceil((faltam / minRestantes) * 2);   // cron a cada ~2min
      lote = Math.max(4, Math.min(20, porRodada));
    }
    const alvos = await sb(e,
      `atend_campanha_alvos?campanha_id=eq.${c.id}&status=eq.pendente&select=*&order=id.asc&limit=${lote}`);
    if (!alvos || !alvos.length) {
      await sb(e, `atend_campanhas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'concluida', concluido_em: new Date().toISOString() },
      });
      resumo.push({ id: c.id, concluida: true });
      continue;
    }

    if (c.status !== 'enviando') {
      await sb(e, `atend_campanhas?id=eq.${c.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status: 'enviando', iniciado_em: c.iniciado_em || new Date().toISOString() },
      });
    }

    let ok = 0, erro = 0;
    const registrar = !!c.incidente_id || !!(c.filtros && c.filtros.registrar_conversa);
    for (const a of alvos) {
      if (Date.now() > ate - 12000) break;            // sem tempo para mais um envio nesta chamada
      // reivindica o alvo: duas rodadas ao mesmo tempo não mandam a mesma mensagem duas vezes
      const meu = await sb(e, `atend_campanha_alvos?id=eq.${a.id}&status=eq.pendente&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { status: 'enviando' },
      }).catch(() => null);
      if (!Array.isArray(meu) || !meu.length) continue;
      try {
        // cada alvo pode ter o seu texto (ex.: reajuste por faixa); sem ele, o da campanha
        const texto = campVariar(a.texto || c.texto, a.nome);
        let env;
        if (c.midia_url) {
          env = await waEnviarMidia(e, a.fone, {
            base64: c.midia_url, tipo: c.midia_tipo || 'image',
            nomeArquivo: c.midia_nome || 'arquivo', legenda: texto,
          });
        } else {
          env = await waEnviar(e, a.fone, texto);
        }
        /* Campanha de instabilidade deixa rastro: a mensagem entra na conversa
           do cliente — ele vai responder "continua fora" e o atendente precisa
           ver o que foi dito — e o livro de avisos evita o bot repetir o mesmo
           aviso para quem já recebeu. Campanha comum segue sem isso. */
        let convId = null;
        if (registrar) {
          try {
            let conv = await conversaPorFone(e, a.fone, 'id,contato_fone');
            if (!conv) {
              const nv = await sb(e, 'atend_conversas', {
                method: 'POST', headers: { Prefer: 'return=representation' },
                body: {
                  contato_fone: a.fone, contato_nome: a.nome || a.fone, coluna: 'resolvidos',
                  setor: (c.filtros && c.filtros.setor) || 'Suporte', bot_ativo: true, cliente_ixc_id: a.cliente_ixc_id || null,
                },
              });
              conv = Array.isArray(nv) ? nv[0] : nv;
            }
            convId = conv ? conv.id : null;
            if (convId) {
              await sb(e, 'atend_mensagens', {
                method: 'POST', prefer: 'return=minimal',
                body: { conversa_id: convId, direcao: 'bot', conteudo: texto, wa_id: idDaEvolution(env), status: 'enviado' },
              });
              await sb(e, `atend_conversas?id=eq.${convId}`, {
                method: 'PATCH', prefer: 'return=minimal',
                body: { ultima_msg: c.incidente_id ? 'Aviso de instabilidade enviado' : 'Aviso enviado: ' + String(c.nome || '').slice(0, 80), ultima_msg_em: new Date().toISOString() },
              });
            }
            if (c.incidente_id) await sb(e, 'movifiber_incidente_avisos', {
              method: 'POST', prefer: 'return=minimal',
              body: {
                incidente_id: c.incidente_id, conversa_id: convId,
                contato_fone: a.fone, cliente_ixc_id: a.cliente_ixc_id || null,
              },
            });
          } catch (err) { console.error('[campanha/registro]', err.message); }
        }
        await sb(e, `atend_campanha_alvos?id=eq.${a.id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { status: 'enviado', wa_id: idDaEvolution(env), conversa_id: convId, enviado_em: new Date().toISOString() },
        });
        ok++;
      } catch (err) {
        await sb(e, `atend_campanha_alvos?id=eq.${a.id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { status: 'erro', motivo: String(err.message).slice(0, 200) },
        });
        erro++;
      }
      // pausa entre uma mensagem e outra — só se ainda couber mais um envio depois dela
      const pausa = campIntervalo(c.intervalo_seg);
      if (Date.now() + pausa > ate - 12000) break;
      await new Promise(r => setTimeout(r, pausa));
    }

    const tot = await sb(e, `atend_campanha_alvos?campanha_id=eq.${c.id}&select=status`);
    const env = (tot || []).filter(x => x.status === 'enviado').length;
    const fal = (tot || []).filter(x => x.status === 'erro').length;

    // FREIO: falha acima de 15% com volume relevante é sinal de que o número
    // está sendo limitado. Continuar piora a situação.
    const patch = { enviados: env, falhas: fal };
    if (env + fal >= 20 && fal / (env + fal) > 0.15) {
      patch.status = 'pausada';
      patch.erro = `Pausada automaticamente: ${Math.round(fal/(env+fal)*100)}% de falha. Verifique a conexão do WhatsApp antes de retomar.`;
    }
    await sb(e, `atend_campanhas?id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: patch });
    resumo.push({ id: c.id, enviados: ok, falhas: erro, pausada: patch.status === 'pausada' });
  }
  return { ok: true, campanhas: resumo.length, detalhe: resumo };
}

/* ═══════════ MOVITEC → MOVITALK ═══════════════════════════════════════════

   O aviso que o técnico manda ("estou a caminho", "cheguei", "concluído")
   passa a sair pelo WhatsApp DA EMPRESA — o mesmo número em que o cliente já
   fala com o atendimento — e entra na conversa dele, no painel.

   Antes ia por outro gateway, com outro número. Três consequências:

   • A mensagem terminava em "responda esta mensagem", e a resposta caía num
     número que ninguém lê. O cliente falava sozinho.
   • O atendente não via que o técnico já tinha avisado: ligava para dizer a
     mesma coisa, ou não sabia responder quando o cliente perguntava do
     técnico na conversa aberta.
   • E desde 3 de setembro de 2026 NADA chegava: o canal de lá sumiu
     ("Nenhum canal encontrado"), 17 tentativas seguidas, todas perdidas em
     silêncio — o técnico via "enviado" na tela e o cliente não recebia nada.

   Quem chama é o app dos técnicos, com o login do PRÓPRIO técnico. Não entra
   pelo autenticar() do painel: técnico não tem (nem deve ter) acesso ao
   Centro de Atendimento — o crachá dele é a linha em campo_tecnicos. */
async function tecnicoDoToken(e, req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) { const err = new Error('Token ausente.'); err.status = 401; throw err; }

  let userId = null;
  try {
    const r = await pedirAoBanco(`${e.SUPA_URL}/auth/v1/user`, {
      headers: { apikey: e.SRV, Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error('sessão inválida');
    userId = JSON.parse(r.txt).id;
  } catch (falha) {
    if (falha.semBanco) throw falha;          // não é a sessão que venceu: o 401 tiraria a pessoa da tela
    const err = new Error('Sessão inválida ou expirada.'); err.status = 401; throw err;
  }

  const t = await sbUm(e, `campo_tecnicos?user_id=eq.${userId}&select=id,nome,status&limit=1`);
  if (!t) { const err = new Error('Este canal é do aplicativo dos técnicos.'); err.status = 403; throw err; }
  if (t.status && t.status !== 'ativo') {
    const err = new Error('Técnico inativo.'); err.status = 403; throw err;
  }
  return { id: t.id, nome: t.nome || 'Técnico', user_id: userId };
}

/* NexoPonto (api/_ponto.js): o agendador do banco manda rodar os avisos com o
   token do monitor, e o administrador do MoviOne manda um teste. Nenhum dos
   dois passa pelo autenticar() do painel, que exige o MoviTalk liberado. */
const ajudaDoPonto = e => ({ e, sb, sbUm, waEnviar, idDaEvolution, normalizarFone, partesNoFuso, pegarTrava });
async function tokenDoMonitorConfere(e, req) {
  const cfgM = await sbUm(e, 'atend_whatsapp_monitor?id=eq.1&select=token').catch(() => null);
  const veio = Buffer.from(String(req.headers['x-monitor-token'] || ''));
  const certo = Buffer.from(String((cfgM && cfgM.token) || ''));
  return certo.length >= 32 && veio.length === certo.length && crypto.timingSafeEqual(veio, certo);
}
async function exigirAdminMoviOne(e, req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const r = token && await fetch(`${e.SUPA_URL}/auth/v1/user`, { headers: { apikey: e.SRV, Authorization: `Bearer ${token}` } }).catch(() => null);
  const id = r && r.ok ? (await r.json()).id : null;
  if (!id) { const err = new Error('Sessão inválida ou expirada.'); err.status = 401; throw err; }
  const p = await sbUm(e, `perfis?id=eq.${id}&select=perfil`);
  if (!p || p.perfil !== 'admin') { const err = new Error('Só o administrador envia o teste.'); err.status = 403; throw err; }
}

/* Manda o aviso e deixa o rastro na conversa.

   A conversa nova nasce em "Resolvidos", como o aviso de pagamento e o
   parabéns: avisar que o técnico está a caminho não é atendimento aberto, e
   um card novo no quadro faria alguém assumir e finalizar uma conversa que
   não começou. Se o cliente responder, o caminho normal da mensagem recebida
   traz a conversa para a fila — aí sim há alguém para atender. */
async function avisoDoTecnico(e, tec, body) {
  const texto = String(body.texto || '').trim();
  const fone = normalizarFone(body.fone || '');
  if (!texto) { const err = new Error('Mensagem vazia.'); err.status = 400; throw err; }
  if (fone.length < 12) { const err = new Error('Telefone inválido (precisa do DDD).'); err.status = 400; throw err; }

  // OS de retirada de equipamento: o cliente não é avisado (para não saber da visita e sair
  // de casa). O app já não manda; esta conferência vale para app antigo ou envio manual.
  const osId = Number(body.os_id);
  let semAviso = false;
  if (Number.isInteger(osId) && osId > 0) {
    const os = await sbUm(e, `campo_os?id=eq.${osId}&select=sem_aviso`).catch(() => null);
    semAviso = !!(os && os.sem_aviso);
  }
  if (!semAviso) {
    // sem o número da OS: qualquer retirada em aberto deste técnico para o mesmo telefone
    const abertas = await sb(e, `campo_os?tecnico_id=eq.${Number(tec.id)}&sem_aviso=is.true&status=not.in.(finalizada,concluida,cancelada)&select=telefone&limit=50`).catch(() => []);
    const fim = fone.slice(-8);
    semAviso = (abertas || []).some(o => String(o.telefone || '').replace(/\D/g, '').slice(-8) === fim);
  }
  if (semAviso) { const err = new Error('OS de retirada: o cliente não é avisado.'); err.status = 409; throw err; }

  // o id do IXC vem da OS; nem toda OS tem um que case com o cadastro espelhado
  const ixcId = String(body.cliente_ixc_id || '').trim();
  const cad = ixcId
    ? await sbUm(e, `clientes?ixc_id=eq.${encodeURIComponent(ixcId)}&select=ixc_id,nome,razao&limit=1`).catch(() => null)
    : null;

  let c = await conversaPorFone(e, fone, 'id,contato_fone');
  // o número que o cliente usa de verdade ganha do número do cadastro: é por
  // ele que as mensagens comprovadamente chegam
  const foneEnvio = (c && c.contato_fone) || fone;
  if (!c) {
    const nova = await sb(e, 'atend_conversas', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: {
        contato_fone: fone,
        contato_nome: nomeCliente(cad) || String(body.cliente_nome || '').trim() || fone,
        coluna: 'resolvidos', bot_ativo: true,
        cliente_ixc_id: cad ? String(cad.ixc_id) : null,
      },
    }).catch(err => { console.error('[movitec] conversa:', err.message); return null; });
    c = Array.isArray(nova) ? nova[0] : nova;
  }

  // O envio é o que importa: se o WhatsApp recusar, o erro sobe e o técnico vê
  // na tela dele. Gravar o rastro é o que pode falhar sem estragar o aviso.
  const env = await waEnviar(e, foneEnvio, texto);
  const waId = idDaEvolution(env);

  if (c) {
    await sb(e, 'atend_mensagens', {
      method: 'POST', prefer: 'return=minimal',
      body: {
        conversa_id: c.id, direcao: 'out', conteudo: texto, wa_id: waId, status: 'enviado',
        autor_id: tec.user_id, autor_nome: tec.nome, origem: 'movitec',
      },
    }).catch(err => console.error('[movitec] mensagem:', err.message));
    await sb(e, `atend_conversas?id=eq.${c.id}`, {
      method: 'PATCH', prefer: 'return=minimal',
      body: { ultima_msg: texto.slice(0, 200), ultima_msg_em: new Date().toISOString() },
    }).catch(() => {});
  }

  return { ok: true, conversa_id: c ? c.id : null, wa_id: waId, fone: foneEnvio, tecnico: tec.nome };
}

// ============================================================================
// STATUS DO WHATSAPP — publicação e confirmação
// ============================================================================
/* A Evolution publica o status em LOTES DE 10 contatos: o primeiro lote sai
   sozinho, os outros todos em paralelo, e ela só responde quando o último
   termina. Com "todos os contatos" isso passa fácil de meio minuto. O painel
   desistia aos 25s e gravava "falhou: Tempo esgotado" — com o status no ar
   desde o primeiro lote. Os seis status de imagem publicados até 29/09 ficaram
   exatamente assim: todos no ar, todos marcados como falha, nenhum com o id do
   WhatsApp (e sem o id, "excluir" não apagava nada no celular de ninguém).

   Agora o status nasce "publicando" e só vira falha se a Evolution disser que
   falhou. A confirmação vem do que chegar primeiro:
   - a resposta da Evolution, quando sai dentro do prazo da função;
   - o aviso que ela manda ao webhook: um messages.upsert a cada lote enviado
     (o primeiro chega em segundos) e um send.message no fim. Esses chegam
     mesmo quando a entrega leva minutos. */
/* VÍDEO DE STATUS ENVIADO DIRETO AO ARMAZENAMENTO
   Ia em base64 dentro da chamada ao servidor, e a função da Vercel recusa corpo
   acima de ~4,5 MB: por isso o painel limitava o vídeo a 2,6 MB, e vídeo de
   celular quase nunca cabia. Agora o servidor dá ao painel uma autorização de
   envio (vale 2h, só para um caminho que ELE escolheu, no bucket privado
   `atendimento`), o navegador sobe o arquivo direto para o Storage do Supabase
   com barra de progresso, e o status.publicar confere no Storage o tamanho e o
   tipo reais antes de passar o link à Evolution. O WhatsApp aceita vídeo de até
   64 MB e status de até 90 segundos; o teto aqui é o do bucket. */
const STATUS_VIDEO_MAX_MB = 50;
const STATUS_VIDEO_EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/3gpp': '3gp', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/x-m4v': 'm4v' };
const STATUS_ENVIO_RE = /^status\/envio\/\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/;

// Tamanho e tipo do arquivo como o Storage gravou (não como o painel disse).
async function infoArquivoStatus(e, caminho) {
  const i = caminho.lastIndexOf('/');
  const pasta = caminho.slice(0, i), nome = caminho.slice(i + 1);
  const r = await fetch(`${e.SUPA_URL}/storage/v1/object/list/atendimento`, {
    method: 'POST',
    headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: pasta, search: nome, limit: 5, offset: 0 }),
  });
  if (!r.ok) throw new Error(`Storage ${r.status}`);
  const lista = await r.json().catch(() => []);
  const o = (Array.isArray(lista) ? lista : []).find(x => x && x.name === nome);
  if (!o) return null;
  return { tamanho: Number((o.metadata && o.metadata.size) || 0), mimetype: String((o.metadata && o.metadata.mimetype) || '').toLowerCase() };
}

/* LIMPEZA DOS VÍDEOS DE STATUS — 10 dias
   No WhatsApp o status some em 24h; o vídeo guardado aqui só serve para a
   miniatura do histórico. Pedido do cliente (05/12/2026): apagar com 10 dias.
   Apaga TUDO em status/envio/ com mais de 10 dias — publicado ou não (envio
   cancelado ou que falhou também ocupa espaço) — e marca no histórico que o
   arquivo foi apagado (o registro continua). Imagem de status não entra: é
   pequena e mora no R2. Roda de carona no pulso do agendador do banco (a cada
   minuto, no máximo 1x por hora por container), na rotina diária e ao abrir o
   Status. Apagar de novo o que já foi apagado não faz mal. */
const STATUS_VIDEO_DIAS = 10;
const LIMPEZA_STATUS_CADA_MS = 60 * 60 * 1000;
let ultimaLimpezaStatus = 0;

async function limparVideosStatus(e, agoraMs = Date.now()) {
  const corte = agoraMs - STATUS_VIDEO_DIAS * 864e5;
  const H = { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' };
  const listar = async prefix => {
    const tudo = [];
    for (let offset = 0; offset < 20000; offset += 1000) {
      const r = await fetch(`${e.SUPA_URL}/storage/v1/object/list/atendimento`, {
        method: 'POST', headers: H,
        body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
      });
      if (!r.ok) throw new Error(`Storage ${r.status} ao listar ${prefix}`);
      const l = await r.json().catch(() => []);
      const pagina = Array.isArray(l) ? l : [];
      tudo.push(...pagina);
      if (pagina.length < 1000) break;
    }
    return tudo;
  };
  // pastas por mês (status/envio/AAAA-MM): mês que começou depois do corte nem é aberto
  const mesCorte = new Date(corte).toISOString().slice(0, 7);
  const meses = (await listar('status/envio'))
    .filter(x => x && !x.id && /^\d{4}-\d{2}$/.test(x.name) && x.name <= mesCorte).map(x => x.name);
  const apagar = [];
  for (const m of meses) {
    for (const o of await listar(`status/envio/${m}`)) {
      if (!o || !o.id) continue;                       // subpasta
      const quando = Date.parse(o.created_at || o.updated_at || '') || 0;
      if (quando && quando < corte) apagar.push(`status/envio/${m}/${o.name}`);
    }
  }
  let apagados = 0;
  for (let i = 0; i < apagar.length; i += 100) {
    const lote = apagar.slice(i, i + 100);
    const r = await fetch(`${e.SUPA_URL}/storage/v1/object/atendimento`, {
      method: 'DELETE', headers: H, body: JSON.stringify({ prefixes: lote }),
    });
    if (!r.ok) throw new Error(`Storage ${r.status} ao apagar`);
    apagados += lote.length;
  }
  // publicado antes do corte = enviado antes do corte: o arquivo já foi
  await sb(e, `atend_status?tipo=eq.video&midia_apagada_em=is.null&conteudo=like.status/envio/*&publicado_em=lt.${new Date(corte).toISOString()}`, {
    method: 'PATCH', prefer: 'return=minimal', body: { midia_apagada_em: new Date(agoraMs).toISOString() },
  });
  if (apagados) console.log(`[status] limpeza de ${STATUS_VIDEO_DIAS} dias: ${apagados} vídeo(s) apagado(s)`);
  return { apagados };
}

// No máximo uma vez por hora por container; nunca derruba quem chamou.
async function talvezLimparVideosStatus(e) {
  if (Date.now() - ultimaLimpezaStatus < LIMPEZA_STATUS_CADA_MS) return null;
  ultimaLimpezaStatus = Date.now();
  try { return await limparVideosStatus(e); }
  catch (err) { console.error('[status] limpeza:', err.message); return { erro: err.message }; }
}

const STATUS_PRAZO_MS = 55000;           // a função tem 60s na Vercel
const STATUS_ESPERA_PAINEL_MS = 8000;    // o painel espera isto; o resto segue sozinho
const STATUS_SEM_CONFIRMACAO_MIN = 15;   // publicando há mais que isto: sem confirmação

/* Mantém a função viva depois de responder ao painel — é exatamente o que o
   waitUntil do @vercel/functions faz, sem trazer a dependência. Fora da Vercel
   (teste, local) não há contexto: devolve false e quem chama espera. */
function emSegundoPlano(promessa) {
  try {
    const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
    if (ctx && typeof ctx.waitUntil === 'function') { ctx.waitUntil(promessa); return true; }
  } catch { /* sem contexto da Vercel */ }
  return false;
}

// O pedido nem chegou à Evolution (fora do ar, endereço errado): falha de
// verdade. Qualquer outra queda no meio do caminho é ambígua — ela pode ter
// recebido e estar publicando —, então quem decide é a confirmação.
function evoNaoRecebeu(err) {
  const cod = String(err?.cause?.code || err?.code || '');
  return /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ERR_INVALID_URL|UND_ERR_CONNECT_TIMEOUT)$/.test(cod)
    || /certificate|self.signed/i.test(String(err?.cause?.message || err?.message || ''));
}

async function publicarStatusNaEvolution(e, statusId, payload, prazoMs) {
  let situacao = 'publicando', erro = null, waId = null;
  try {
    const r = await fetchComPrazo(`${e.EVO_URL}/message/sendStatus/${e.EVO_INST}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
      body: JSON.stringify(payload),
    }, prazoMs);
    const txt = await r.text();
    if (!r.ok) {
      situacao = 'erro';
      erro = `Evolution ${r.status}: ${txt.slice(0, 250)}`;
    } else {
      situacao = 'no_ar';
      try { waId = idDaEvolution(JSON.parse(txt)); } catch { /* o webhook traz o id */ }
    }
  } catch (err) {
    // prazo estourado NÃO é falha: a Evolution recebeu e segue lote a lote
    if (!/^Tempo esgotado/.test(String(err.message)) && evoNaoRecebeu(err)) {
      situacao = 'erro';
      erro = String(err.message).slice(0, 250);
    }
  }

  if (statusId && situacao !== 'publicando') {
    const patch = situacao === 'no_ar'
      ? { situacao, confirmado_em: new Date().toISOString(), erro: null, ...(waId ? { wa_id: waId } : {}) }
      : { situacao, erro };
    // só mexe em quem ainda espera: o webhook pode ter confirmado primeiro
    await sb(e, `atend_status?id=eq.${statusId}&situacao=in.(publicando,sem_confirmacao)`, {
      method: 'PATCH', prefer: 'return=minimal', body: patch,
    }).catch(err => console.error('[status] gravar resultado:', err.message));
  }
  return { situacao, erro, wa_id: waId };
}

// O webhook trouxe algo do status@broadcast? (o da empresa ou o de contatos)
function statusDoWebhook(body) {
  const bruto = body && (body.data || body.message || body);
  const d = Array.isArray(bruto) ? bruto[0] : bruto;
  const key = (d && d.key) || {};
  if (key.remoteJid !== 'status@broadcast') return null;
  return { fromMe: !!key.fromMe, waId: key.id || null, msg: (d && d.message) || {} };
}

async function confirmarStatusPublicado(e, st) {
  // status de contato não é conversa com ninguém: nada a fazer aqui
  if (!st.fromMe || !st.waId) return { ok: true, ignorado: 'status de contato' };

  // O mesmo id chega uma vez por lote e mais uma no fim. Depois do primeiro,
  // cada aviso custa uma leitura e mais nada.
  const ja = await sbUm(e, `atend_status?wa_id=eq.${encodeURIComponent(st.waId)}&select=id,situacao`);
  if (ja) {
    if (ja.situacao !== 'no_ar') {
      await sb(e, `atend_status?id=eq.${ja.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { situacao: 'no_ar', confirmado_em: new Date().toISOString(), erro: null },
      });
    }
    return { ok: true, status_confirmado: ja.id };
  }

  // Primeiro aviso deste status: é o mais antigo esperando, do mesmo tipo,
  // publicado há pouco. Status postado direto no celular não acha ninguém
  // esperando — e fica de fora, como deve.
  const m = st.msg;
  const tipo = m.imageMessage ? 'image' : m.videoMessage ? 'video' : 'text';
  const desde = new Date(Date.now() - 2 * 3600e3).toISOString();
  const alvo = await sbUm(e,
    `atend_status?wa_id=is.null&excluido_em=is.null&tipo=eq.${tipo}` +
    `&situacao=in.(publicando,sem_confirmacao)&publicado_em=gte.${desde}` +
    `&select=id&order=publicado_em.asc&limit=1`);
  if (!alvo) return { ok: true, ignorado: 'status sem publicação pendente' };

  // wa_id=is.null na condição: dois avisos simultâneos não gravam duas vezes
  await sb(e, `atend_status?id=eq.${alvo.id}&wa_id=is.null`, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { situacao: 'no_ar', wa_id: st.waId, confirmado_em: new Date().toISOString(), erro: null },
  });
  return { ok: true, status_confirmado: alvo.id };
}

/* O webhook e o cron são as duas portas sem login: quem passa por elas injeta
   mensagem "do cliente" no painel ou dispara a régua de cobrança. A checagem
   era `if (segredo configurado && diferente)` — sem a variável na Vercel, a
   porta ficava ABERTA para qualquer um. Agora, sem segredo, fica fechada: um
   webhook parado aparece na hora; um aberto, só depois do estrago.
   A comparação é de tempo constante, para o segredo não vazar pela demora. */
function segredoConfere(e, req, body) {
  if (!e.WH_SECRET) {
    console.error('[seguranca] ATEND_WEBHOOK_SECRET não configurada: webhook e cron recusados');
    return false;
  }
  const veio = Buffer.from(String(req.headers['x-atend-secret'] || (body && body.secret) || ''));
  const certo = Buffer.from(String(e.WH_SECRET));
  return veio.length === certo.length && crypto.timingSafeEqual(veio, certo);
}

/* Carrega a conversa e confere se o usuário pode mexer nela (setor). Várias
   ações recebiam só o número da conversa e confiavam no painel, que esconde
   as de outro setor — mas quem chama a API direto escolhe o número que quiser. */
async function conversaDoUsuario(e, user, id, select = 'id,setor,contato_fone') {
  // a regra precisa do setor e do dono: entram sempre na consulta
  const cols = select.split(',');
  if (!cols.includes('*')) for (const k of ['setor', 'atendente_id', 'coluna']) if (!cols.includes(k)) cols.push(k);
  const c = await sbUm(e, `atend_conversas?id=eq.${Number(id)}&select=${cols.join(',')}`);
  if (!c) return { erro: 404, msg: 'Conversa não encontrada.' };
  const sem = motivoSemAcesso(user, c);
  if (sem) return { erro: 403, msg: sem };
  return { c };
}

/* Raio-x do webhook: que tipo de aviso a Evolution mandou e o que fizemos com
   ele. Guarda o último de cada tipo e a contagem (atend_whatsapp_eventos) —
   nunca o texto da mensagem, o número de ninguém ou a apikey que vem no corpo.
   É o que responde "o WhatsApp está mandando as mensagens para cá?". */
function raioXWebhook(body) {
  const evento = String(body.event || body.type || '').toLowerCase() || 'sem_evento';
  const bruto = body.data || body.message || body;
  const d = (Array.isArray(bruto) ? bruto[0] : bruto) || {};
  const key = d.key || {};
  const jid = String(key.remoteJid || d.remoteJid || '');
  const tipoJid = jid.endsWith('@lid') ? 'lid' : jid.endsWith('@g.us') ? 'grupo'
    : jid.includes('broadcast') ? 'broadcast' : jid.endsWith('@s.whatsapp.net') ? 'numero' : (jid ? 'outro' : 'sem_jid');
  const msg = d.message && typeof d.message === 'object' ? d.message : {};
  const st = d.status || (d.update && d.update.status) || null;
  return {
    tipo: `${evento}:${tipoJid}${key.fromMe ? ':meu' : ''}`,
    detalhe: {
      evento, jid: tipoJid, fromMe: !!key.fromMe,
      conteudo: Object.keys(msg).filter(k => k !== 'messageContextInfo').slice(0, 4),
      alt: !!(key.remoteJidAlt || key.senderPn || d.senderPn || key.participantAlt),
      status: st == null ? null : String(st).slice(0, 20), lote: Array.isArray(bruto) ? bruto.length : 1,
    },
  };
}
// Raio-x dos eventos que chegam aos milhares — confirmação de entrega e de
// leitura, o eco do que nós mesmos enviamos, presença, contato, status — no
// máximo um registro por minuto de cada tipo, por instância. A tabela responde
// "a Evolution está mandando os avisos para cá?": para isso, o último de cada
// tipo basta; duas gravações por evento só gastavam CPU. Mensagem de cliente e
// erro continuam registrados todos.
const EVENTOS_FREQUENTES = /^(messages[._]update|send[._]message|presence[._]update|chats[._](update|upsert|set)|contacts[._](update|upsert|set)|messages[._]set)$/i;
const _ultimoRaioX = new Map();
function raioXDaVez(rx, agora = Date.now()) {
  if (!EVENTOS_FREQUENTES.test(rx.detalhe.evento) && rx.detalhe.jid !== 'broadcast') return true;
  if (agora - (_ultimoRaioX.get(rx.tipo) || 0) < 60000) return false;
  _ultimoRaioX.set(rx.tipo, agora);
  return true;
}
async function marcarEvento(e, tipo, detalhe = null) {
  try { await sb(e, 'rpc/atend_marcar_evento', { method: 'POST', prefer: 'return=minimal', body: { p_tipo: tipo, p_detalhe: detalhe } }); }
  catch (err) { console.error('[raio-x]', err.message); }
}

// o robô roda os conectores dentro do fluxo; os testes chamam direto
export { CONECTORES as conectoresDoRobo };
// o motor do fluxo, para os testes de bloco (sem WhatsApp e sem banco nos blocos simples)
export { rodarFluxo as rodarFluxoDoRobo };
// a entrega do que o fluxo decidiu (WhatsApp e conversa), para os testes
export { aplicarResultado as entregarDoRobo };

async function handler(req, res) {
  const inicioReq = Date.now();   // o prazo da Vercel conta daqui
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-atend-secret');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método não permitido' });

  const e = env();
  if (!e.SRV) return res.status(500).json({ ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY não configurada na Vercel.' });

  const body = req.body || {};
  const acao = body.acao || (body.event || body.data ? 'webhook' : '');

  try {
    // ---- rotas sem login de usuário -------------------------------------
    if (acao === 'webhook') {
      const rx = raioXWebhook(body);
      if (!segredoConfere(e, req, body)) {
        await marcarEvento(e, 'secret_invalido', { evento: rx.detalhe.evento });
        return res.status(401).json({ ok: false, error: 'Secret do webhook inválido.' });
      }
      const registrar = raioXDaVez(rx);
      if (registrar) console.log('[webhook]', rx.tipo, JSON.stringify(rx.detalhe));
      // status (da empresa ou de contatos) não é conversa: não passa pelo bot
      // nem pega carona na varredura — chegam dezenas por publicação
      const st = statusDoWebhook(body);
      if (st) { if (registrar) await marcarEvento(e, rx.tipo, rx.detalhe); return res.status(200).json(await confirmarStatusPublicado(e, st)); }
      let r;
      try { r = await tratarWebhook(e, body); }
      catch (err) { await marcarEvento(e, 'erro:' + rx.tipo, { ...rx.detalhe, erro: String(err.message).slice(0, 200) }); throw err; }
      if (registrar) {
        await Promise.all([
          marcarEvento(e, rx.tipo, rx.detalhe),
          marcarEvento(e, 'resultado:' + String((r && (r.ignorado || r.motivo)) || 'processado').slice(0, 50), { evento: rx.detalhe.evento, jid: rx.detalhe.jid }),
        ]);
      }
      // carona no tráfego real: cada mensagem que chega também faz o ciclo de
      // inatividade andar. Nunca deixa a entrada de mensagem quebrar por isso.
      try { await talvezVarrer(e); } catch (err) { console.error('[inatividade]', err.message); }
      return res.status(200).json(r);
    }

    /* Pulso das campanhas: o agendador do banco chama a cada minuto, com o
       token de atend_whatsapp_monitor. Só faz a fila das campanhas andar —
       sem isso ela dependeria de alguém estar com o painel aberto. */
    if (acao === 'campanha.pulso') {
      const cfgM = await sbUm(e, 'atend_whatsapp_monitor?id=eq.1&select=token').catch(() => null);
      const veio = Buffer.from(String(req.headers['x-monitor-token'] || ''));
      const certo = Buffer.from(String((cfgM && cfgM.token) || ''));
      if (certo.length < 32 || veio.length !== certo.length || !crypto.timingSafeEqual(veio, certo)) {
        return res.status(401).json({ ok: false });
      }
      const r = await processarCampanhas(e, { ate: inicioReq + 50000 });
      // de carona: vídeos de status com mais de 10 dias (no máximo 1x por hora)
      const limpeza = await esperarNoMaximo(talvezLimparVideosStatus(e), 8000, null);
      return res.status(200).json({ ok: true, campanhas: r.campanhas || 0, ...(limpeza ? { status_videos_apagados: limpeza.apagados || 0 } : {}) });
    }

    /* Recuperar mensagens que chegaram com o sistema fora do ar (ver
       recuperarMensagens). Chamada pelo banco com o token do monitor, como o
       pulso. Sem importar: true, só conta (nada muda). */
    if (acao === 'mensagens.recuperar') {
      const cfgM = await sbUm(e, 'atend_whatsapp_monitor?id=eq.1&select=token').catch(() => null);
      const veio = Buffer.from(String(req.headers['x-monitor-token'] || ''));
      const certo = Buffer.from(String((cfgM && cfgM.token) || ''));
      if (certo.length < 32 || veio.length !== certo.length || !crypto.timingSafeEqual(veio, certo)) {
        return res.status(401).json({ ok: false });
      }
      const desde = Date.parse(String(body.desde || '')), ate = Date.parse(String(body.ate || ''));
      if (!desde || !ate || ate <= desde || ate - desde > 3 * 864e5) {
        return res.status(400).json({ ok: false, error: 'Janela inválida (desde/ate, até 3 dias).' });
      }
      try {
        const r = await recuperarMensagens(e, { desde, ate, importar: body.importar === true, prazoAte: inicioReq + 45000 });
        // conversas que nasceram com o identificador no lugar do telefone
        if (body.sem_telefone) r.sem_telefone = await consertarSemTelefone(e, body.sem_telefone === 'consertar');
        return res.status(200).json({ ok: true, ...r });
      } catch (err) {
        return res.status(200).json({ ok: false, error: String(err.message).slice(0, 200) });
      }
    }

    /* Balões em branco (ver traduzirEmBranco). Chamada pelo banco com o token do
       monitor. Sem aplicar: true, só conta (nada muda). */
    if (acao === 'mensagens.brancas') {
      if (!(await tokenDoMonitorConfere(e, req))) return res.status(401).json({ ok: false });
      try {
        return res.status(200).json({ ok: true, ...(await traduzirEmBranco(e, { aplicar: body.aplicar === true, prazoAte: inicioReq + 45000 })) });
      } catch (err) {
        return res.status(200).json({ ok: false, error: String(err.message).slice(0, 200) });
      }
    }

    /* Ensaio da cobrança pelo banco, com o token do monitor: só códigos, etapas e
       motivos (sem nome, telefone nem texto). Nada é enviado. */
    if (acao === 'cobranca.conferir') {
      if (!(await tokenDoMonitorConfere(e, req))) return res.status(401).json({ ok: false });
      if (body.score === 'ixc') return res.status(200).json({ ok: true, ...(await conferirScoreComIxc(e)) });
      if (body.score === 'refazer') return res.status(200).json(await atualizarPerfisDeCobranca(e, { forcar: true }));
      // rascunhos da IA: ficam esperando uma pessoa aprovar na tela
      if (body.textos_do_modo) { const t = await criarTextosDoModo(e, Number(body.textos_do_modo), { id: null, nome: 'Sistema' }); return res.status(200).json({ ok: true, criados: t.criados.length, recusados: t.recusados }); }
      // quem está no prazo de cada processo e o que a Configuração avisa
      if (body.processos) {
        const [p, g] = await Promise.all([processosDaCobranca(e, { direto: body.direto === true }), regrasDaCobranca(e)]);
        return res.status(200).json({ ok: true, dia: p.dia, origem: p.origem, lido_em: p.lido_em, velha: p.velha, avisos: g.avisos, antigas: p.antigas.map(x => [x.contrato, x.vencimento, x.n]), proximos: p.proximos.map(x => [x.dia, x.processo, x.contrato, x.dias]),
          hoje: Object.fromEntries(Object.entries(p.hoje).map(([k, l]) => [k, l.map(x => [x.contrato, x.dias, x.n, x.avisado ? 1 : 0, x.pagou_depois ? 1 : 0])])) });
      }
      // a pergunta que a rodada faz ao WhatsApp antes de voltar (não manda nada a ninguém)
      if (body.whatsapp) {
        const ult = await sbUm(e, 'atend_cobranca_envios?status=eq.enviado&select=contato_fone&order=id.desc&limit=1'), t0 = Date.now(), responde = !!ult && await whatsappResponde(e, ult.contato_fone);
        return res.status(200).json({ ok: true, responde, ms: Date.now() - t0 });
      }
      // o histórico do WhatsApp mostra o que saiu? Compara com as últimas cobranças anotadas:
      // [envio, texto achado, boleto achado, Pix achado, mensagens dela]
      if (body.saidas) {
        const ult = await sb(e, `atend_cobranca_envios?status=eq.enviado&canal=eq.automatico&wa_id=not.is.null&select=id,fatura_id,contato_fone,enviado_em,texto,wa_id,wa_boleto,wa_pix&order=id.desc&limit=${Math.min(Math.max(Number(body.saidas) || 5, 1), 12)}`) || [], l = [];
        for (const x of ult) {
          try { const ids = new Set((await saidasDaCobranca(e, x, Date.parse(x.enviado_em))).map(m => m.wa_id)), tem = id => (id ? (ids.has(id) ? 1 : 0) : null); l.push([x.id, tem(x.wa_id), tem(x.wa_boleto), tem(x.wa_pix), ids.size]); }
          catch (err) { l.push([x.id, String(err.message).slice(0, 80)]); }
        }
        return res.status(200).json({ ok: true, saidas: l });
      }
      const r = await ensaioCobranca(e, { dias: body.dias, ajustes: body.ajustes, direto: body.direto === true });
      const motivos = {}; r.segurar.forEach(x => { motivos[x.motivo] = (motivos[x.motivo] || 0) + 1; });
      // ixc: n → o que o IXC responde agora sobre as n primeiras (a consulta feita antes de cada envio)
      const ixcAgora = [];
      for (const y of r.dias.flatMap(x => x.enviar).slice(0, Math.min(Math.max(Number(body.ixc) || 0, 0), 10))) {
        const t0 = Date.now(), c = await conferirFatura(e, y.fatura).catch(() => ({ motivo: 'sem resposta' }));
        ixcAgora.push([y.fatura, !c.aberta ? c.motivo : c.vencimento !== y.vencimento ? 'vencimento mudou' : c.aberto === y.valor ? 'em aberto' : 'outro valor', Date.now() - t0]);
      }
      return res.status(200).json({ ok: true, hoje: r.hoje, enviadas_hoje: r.enviadas_hoje, faturas_de: r.faturas_de, lido_em: r.lido_em, ia: r.ia, segurar: motivos, ixc: ixcAgora,
        dias: r.dias.map(x => ({ dia: x.dia, feriado: x.feriado, sem_expediente: x.sem_expediente, encerrado: x.encerrado, passam: x.passam_do_limite, enviar: x.enviar.map(y => [y.fatura, y.etapa, y.dias, y.bloqueado ? 1 : 0, y.faixa || 0]) })) });
    }

    /* A IA analisa como os clientes pagam (cobranca_analise_pulso, em
       infra/cobranca-analista.sql). Não envia nada. */
    if (acao === 'cobranca.analisar') {
      if (!(await tokenDoMonitorConfere(e, req))) return res.status(401).json({ ok: false });
      return res.status(200).json(await analisarClientes(e, { dias: Math.min(Math.max(Number(body.dias) || 9, 1), 31), desde: body.desde || null }));
    }

    /* A rodada da cobrança, chamada pelo banco a cada 2 minutos dentro do horário de
       envio (cobranca_pulso, em infra/cobranca-pulso.sql). Antes ela só andava de
       carona: com o MoviTalk fechado e nenhuma mensagem chegando, nada saía. As
       travas são as mesmas (uma rodada por vez, etapa única, limite do dia). */
    if (acao === 'cobranca.rodada') {
      if (!(await tokenDoMonitorConfere(e, req))) return res.status(401).json({ ok: false });
      const r = await cobrancaAutomatica(e, { desde: inicioReq });      // só números na resposta: o banco guarda por algumas horas
      // feriado ou limite do dia: perguntar de novo em 2 minutos não muda nada
      if (r.auto === 'feriado' || r.auto === 'limite diário atingido') await definirTrava(e, 'cobranca', COB_OCIOSA_S);
      return res.status(200).json({ ok: true, auto: r.auto, enviados: r.enviados || 0, duplicados: r.duplicados || 0, sem_ixc: r.sem_ixc || 0, sem_anexo: r.sem_anexo || 0, completados: r.anexos_completados || 0, sem_resposta: r.whatsapp_sem_resposta ? 1 : 0, continua: r.continua === true });
    }

    /* Ponto (NexoPonto): a batida do moviTec que entra no ponto, o resumo do dia e
       os lembretes. O banco chama a cada batida e, para os avisos, só quando há o
       que mandar (ponto_pulso). O código do ponto só é carregado nessa hora. */
    if (acao === 'ponto.rodar') {
      if (!(await tokenDoMonitorConfere(e, req))) return res.status(401).json({ ok: false });
      const { rodarPonto } = await import('./_ponto.js');
      return res.status(200).json({ ok: true, ...(await rodarPonto(ajudaDoPonto(e), body.tarefas, inicioReq + 25000)) });
    }
    if (acao === 'ponto.testar') {
      await exigirAdminMoviOne(e, req);
      const { testarPonto } = await import('./_ponto.js');
      return res.status(200).json({ ok: true, ...(await testarPonto(ajudaDoPonto(e))) });
    }

    if (acao === 'cron') {
      if (!segredoConfere(e, req, body)) {
        return res.status(401).json({ ok: false, error: 'Secret inválido.' });
      }
      return res.status(200).json(await tratarCron(e));   // agendador externo: sempre roda
    }

    /* MoviTec: o aviso do técnico ao cliente. Autenticado, mas por outro
       crachá — quem manda é técnico, não atendente, e nenhum dos dois deve
       herdar o acesso do outro. */
    if (acao === 'os.notificar') {
      const tec = await tecnicoDoToken(e, req);
      return res.status(200).json(await avisoDoTecnico(e, tec, body));
    }

    // ---- daqui pra baixo exige usuário logado ---------------------------
    const user = await autenticar(e, req);

    // a Cobrança é um módulo do MoviOne: quem não tem o módulo não lê nem muda nada por aqui
    if (String(acao).startsWith('cobranca.') && !user.cobranca) return res.status(403).json({ ok: false, error: 'Seu usuário não tem o módulo Cobrança.' });

    switch (acao) {

      case 'me':
        return res.status(200).json({ ok: true, user });

      // Cartão do MoviTalk no menu inicial do MoviOne: só contagens, nenhum
      // dado de cliente. Fila e atendimentos são os do setor de quem pergunta
      // (a mesma regra do quadro); o movimento dos dias é o da empresa toda.
      case 'resumo': {
        const [abertas, mov, fora] = await Promise.all([
          sb(e, `atend_conversas?select=coluna,fila_desde&deleted_at=is.null&coluna=neq.resolvidos${filtroSetor(user)}&limit=1000`),
          sb(e, 'rpc/atend_movimento_menu', { method: 'POST', body: { p_dias: 14 } })
            .catch(err => { console.error('[resumo] movimento:', err.message); return null; }),
          whatsappForaDoAr(e),
        ]);
        const lista = abertas || [];
        const na = coluna => lista.filter(c => c.coluna === coluna);
        const fila = na('fila');
        const desde = fila.map(c => Date.parse(c.fila_desde || '')).filter(Number.isFinite);
        return res.status(200).json({
          ok: true,
          fila: fila.length,
          espera_min: desde.length ? Math.max(0, Math.floor((Date.now() - Math.min(...desde)) / 60000)) : null,
          atendimento: na('atendimento').length,
          aguardando: na('aguardando').length,
          robo: na('novos').length,
          finalizados_hoje: mov ? mov.finalizados_hoje : null,
          dias: (mov && mov.dias) || [],
          whatsapp_fora: fora,
        });
      }

      // O painel chama de tempos em tempos enquanto está aberto. É o gatilho
      // que cobre o caso mais importante do ciclo: o atendente falou por último
      // e o cliente NÃO respondeu — não chega webhook nenhum, então sem isto o
      // primeiro estágio nunca dispararia numa conversa silenciosa.
      case 'inatividade.varrer': {
        const r = await talvezVarrer(e);
        // De carona no mesmo pulso: a cópia do IXC se atualiza sozinha
        // enquanto alguém está atendendo. Nunca derruba a varredura.
        let sync = null;
        try { sync = await talvezSincronizarIxc(e); }
        catch (err) { console.error('[sync-ixc] pulso:', err.message); }
        return res.status(200).json({ ok: true, ...r, sync_ixc: sync });
      }

      // tudo que o app precisa para abrir, numa chamada só
      case 'bootstrap': {
        const [setores, etiquetas, atalhos, regras, equipe, fluxo, listaPainel, cfgAtend] = await Promise.all([
          sb(e, 'atend_setores?select=*&ativo=is.true&order=ordem'),
          sb(e, 'atend_etiquetas?select=id,nome,cor&order=id'),
          sb(e, 'atend_atalhos?select=id,titulo,mensagem,setor&order=id'),
          sb(e, 'atend_regras?select=id,palavra,acao&ativa=is.true&order=id'),
          sb(e, 'perfis?select=id,nome,atend_setor,atend_setores,atend_admin&atendimento=is.true&order=nome'),
          sbUm(e, 'atend_fluxos?ativo=is.true&select=*&limit=1'),
          listarConversasPainel(e, user, CONV_PAGINA),
          sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null),
        ]);
        const conversas = listaPainel.conversas;
        const cfgA = (cfgAtend && cfgAtend.dados) || {};
        await marcarAssinaturaPendente(e, conversas);
        // média de satisfação vem do HISTÓRICO: conversas.rating guarda só a nota
        // do atendimento atual e é zerada a cada reabertura, então sozinho ele
        // subestimaria a média (contaria só quem nunca voltou a falar conosco)
        let avaliacoes = { media: null, total: 0 };
        try {
          const notas = await sb(e,
            'atend_avaliacoes?select=rating&order=created_at.desc&limit=1000');
          if (Array.isArray(notas) && notas.length) {
            const soma = notas.reduce((a, x) => a + Number(x.rating || 0), 0);
            avaliacoes = { media: soma / notas.length, total: notas.length };
          }
        } catch (err) { console.error('[atendimento] avaliacoes:', err.message); }

        let agendamentos = await sb(e,
          // `erro` vem junto: quando o envio falha, o cron grava o motivo aqui e
          // tenta de novo na próxima passada. Sem esse campo na tela, um
          // agendamento que falha todo dia fica idêntico a um que só não chegou
          // a hora — e ninguém descobre até o cliente cobrar.
          `atend_agendamentos?select=id,conversa_id,texto,quando,enviado_em,erro&enviado_em=is.null&order=quando&limit=200`) || [];
        // só os das conversas que a pessoa pode abrir: o texto agendado é
        // conversa também (vinha de todos os setores e de todos os atendentes)
        if (!user.admin && (user.setores.length || user.soProprias) && agendamentos.length) {
          const ids = [...new Set(agendamentos.map(a => Number(a.conversa_id)).filter(Boolean))];
          const vis = ids.length ? (await sb(e, `atend_conversas?select=id&deleted_at=is.null&id=in.(${ids.join(',')})${filtroSetor(user)}`) || []) : [];
          const pode = new Set(vis.map(c => Number(c.id)));
          agendamentos = agendamentos.filter(a => pode.has(Number(a.conversa_id)));
        }
        // estado do WhatsApp junto do bootstrap: descobrir que a conexão caiu
        // só ao tentar enviar significa perder a mensagem e o tempo do cliente
        let wa = 'desconhecido';
        try { wa = await evoEstado(e); } catch {}
        return res.status(200).json({ ok: true, user, setores, etiquetas, atalhos, regras, equipe, fluxo, conversas, agendamentos, avaliacoes, whatsapp: wa,
          conversas_mais_antigas: listaPainel.mais_antigas, conversas_cursor: listaPainel.cursor,
          // o alerta de fila roda no painel de cada um: ele precisa dos tempos
          alerta_fila: {
            ativo: cfgA.fila_alerta_ativo !== false,
            min: Number(cfgA.fila_alerta_min) || FILA_ALERTA_MIN,
            super_min: Number(cfgA.fila_alerta_super_min) || FILA_ALERTA_SUPER_MIN,
          },
        });
      }

      case 'agendamentos.criar': {
        const conversa_id = Number(body.conversa_id);
        const texto = String(body.texto || '').trim();
        const quando = body.quando;
        if (!conversa_id || !texto || !quando) {
          return res.status(400).json({ ok: false, error: 'conversa_id, texto e quando são obrigatórios.' });
        }
        if (isNaN(Date.parse(quando))) return res.status(400).json({ ok: false, error: 'Data/hora inválida.' });
        // agendar é mandar mensagem ao cliente mais tarde: mesma regra de setor
        // de mandar agora
        const acesso = await conversaDoUsuario(e, user, conversa_id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        const r = await sbUm(e, 'atend_agendamentos', {
          method: 'POST',
          body: { conversa_id, texto, quando: new Date(quando).toISOString(), created_by: user.id },
        });
        return res.status(200).json({ ok: true, agendamento: r });
      }

      case 'agendamentos.cancelar': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const ag = await sbUm(e, `atend_agendamentos?id=eq.${id}&select=conversa_id`);
        if (!ag) return res.status(404).json({ ok: false, error: 'Agendamento não encontrado.' });
        const acesso = await conversaDoUsuario(e, user, ag.conversa_id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        await sb(e, `atend_agendamentos?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      case 'chat.listar': {
        const [linhas, perfis] = await Promise.all([
          // as 500 mais recentes (em ordem crescente eram as 500 PRIMEIRAS: a
          // partir da 501ª, mensagem nova não aparecia mais)
          sb(e, 'atend_chat_interno?select=*&order=created_at.desc,id.desc&limit=500'),
          sb(e, 'perfis?select=id,nome&atendimento=is.true'),
        ]);
        const nomeDe = Object.fromEntries((perfis || []).map(p => [p.id, p.nome]));
        const canais = {}, dm = {};
        for (const l of (linhas || []).reverse()) {
          // mensagem de grupo: esta lista antiga não sabe quem participa, e a
          // chave de serviço enxerga tudo. O painel novo lê os grupos pela RLS.
          if (l.grupo_id || l.os_id) continue;
          const item = {
            // sem autor = mensagem do sistema (aviso de fila)
            de: l.autor_id ? (nomeDe[l.autor_id] || 'Usuário') : 'MoviTalk',
            x: l.texto,
            tipo: l.tipo || 'texto',
            h: new Date(l.created_at).toTimeString().slice(0, 5),
            ...(l.conversa_id ? { conv: l.conversa_id } : {}),
          };
          if (l.canal) {
            (canais[l.canal] ||= []).push(item);
          } else if (l.dm_para === user.id || l.autor_id === user.id) {
            const outro = l.autor_id === user.id ? l.dm_para : l.autor_id;
            (dm[nomeDe[outro] || 'Usuário'] ||= []).push(item);
          }
        }
        return res.status(200).json({ ok: true, canais, dm, equipe: perfis });
      }

      // ---- "chamar atenção" (o zumbido do MSN) ----
      // Vira uma mensagem normal com tipo diferente: entra no histórico e no
      // realtime que já existem. O cooldown NÃO é detalhe — sem ele o recurso
      // deixa de ser um chamado e vira ferramenta de importunar colega.
      case 'chat.zumbido': {
        const dz = destinoDoChat(body);
        const recusaZ = await destinoRecusado(e, user, dz);
        if (recusaZ) return res.status(400).json({ ok: false, error: recusaZ });
        const destino = dz.canal != null
          ? `canal=eq.${encodeURIComponent(dz.canal)}`
          : dz.grupo_id != null
            ? `grupo_id=eq.${dz.grupo_id}`
            : dz.os_id != null ? `os_id=eq.${dz.os_id}`
              : `dm_para=eq.${encodeURIComponent(String(dz.dm_para))}`;
        const ultimo = await sbUm(e,
          `atend_chat_interno?autor_id=eq.${user.id}&tipo=eq.zumbido&${destino}` +
          `&select=created_at&order=created_at.desc&limit=1`);
        const ESPERA = 15000;
        if (ultimo) {
          const falta = ESPERA - (Date.now() - new Date(ultimo.created_at).getTime());
          if (falta > 0) {
            return res.status(200).json({
              ok: false, espere: Math.ceil(falta / 1000),
              error: `Aguarde ${Math.ceil(falta / 1000)}s para chamar a atenção de novo.`,
            });
          }
        }
        await sb(e, 'atend_chat_interno', {
          method: 'POST', prefer: 'return=minimal',
          body: { ...colunasDoDestino(dz), autor_id: user.id, tipo: 'zumbido', texto: 'chamou sua atenção' },
        });
        return res.status(200).json({ ok: true });
      }

      // ---- mensagem programada do chat interno ----
      case 'chat.agendar': {
        const texto = String(body.texto || '').trim();
        const quando = String(body.quando || '').trim();
        if (!texto) return res.status(400).json({ ok: false, error: 'texto obrigatório' });
        const da = destinoDoChat(body);
        const recusaA = da && da.os_id != null ? 'Na conversa da OS não dá para programar mensagem.' : await destinoRecusado(e, user, da);
        if (recusaA) return res.status(400).json({ ok: false, error: recusaA });
        const dt = new Date(quando);
        if (isNaN(dt.getTime())) return res.status(400).json({ ok: false, error: 'Data e hora inválidas.' });
        if (dt.getTime() < Date.now() - 60000) {
          return res.status(400).json({ ok: false, error: 'Escolha um horário no futuro.' });
        }
        await sb(e, 'atend_chat_agendado', {
          method: 'POST', prefer: 'return=minimal',
          body: {
            canal: da.canal ?? null, dm_para: da.dm_para ?? null,
            ...(da.grupo_id != null ? { grupo_id: da.grupo_id } : {}),
            autor_id: user.id, texto, quando: dt.toISOString(),
          },
        });
        return res.status(200).json({ ok: true });
      }

      case 'chat.agendados': {
        // só os meus: quem agendou é quem cancela
        const itens = await sb(e,
          `atend_chat_agendado?autor_id=eq.${user.id}&enviado_em=is.null&select=*&order=quando.asc&limit=100`);
        return res.status(200).json({ ok: true, agendados: itens || [] });
      }

      case 'chat.agendado.cancelar': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const ag = await sbUm(e, `atend_chat_agendado?id=eq.${id}&select=autor_id,enviado_em`);
        if (!ag) return res.status(404).json({ ok: false, error: 'Agendamento não encontrado.' });
        if (ag.enviado_em) return res.status(400).json({ ok: false, error: 'Esta mensagem já foi enviada.' });
        if (ag.autor_id !== user.id && !user.admin) {
          return res.status(403).json({ ok: false, error: 'Só quem agendou pode cancelar.' });
        }
        await sb(e, `atend_chat_agendado?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      // ---- tarefas da equipe ----
      case 'tarefas.listar': {
        // atendente vê as suas; admin vê tudo, que é o ponto de acompanhar
        const filtro = user.admin ? '' : `&responsavel_id=eq.${user.id}`;
        const [itens, equipe] = await Promise.all([
          sb(e, `atend_tarefas?select=*${filtro}&order=status.asc,prazo.asc.nullslast,created_at.desc&limit=300`),
          sb(e, 'perfis?select=id,nome&atendimento=is.true'),
        ]);
        return res.status(200).json({ ok: true, tarefas: itens || [], equipe: equipe || [] });
      }

      case 'tarefas.criar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores criam tarefas.' });
        const titulo = String(body.titulo || '').trim();
        const responsavel = String(body.responsavel_id || '').trim();
        if (!titulo) return res.status(400).json({ ok: false, error: 'Informe o que precisa ser feito.' });
        if (!responsavel) return res.status(400).json({ ok: false, error: 'Escolha o responsável.' });
        let prazo = null;
        if (body.prazo) {
          const dt = new Date(body.prazo);
          if (isNaN(dt.getTime())) return res.status(400).json({ ok: false, error: 'Prazo inválido.' });
          prazo = dt.toISOString();
        }
        const criada = await sbUm(e, 'atend_tarefas', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: {
            titulo: titulo.slice(0, 200), descricao: String(body.descricao || '').trim().slice(0, 2000) || null,
            responsavel_id: responsavel, criado_por: user.id, prazo,
          },
        });
        // avisa no chat interno: tarefa que ninguém vê não é tarefa
        const aviso = `📋 Nova tarefa: ${titulo}` + (prazo ? `\nPrazo: ${fmtDataHoraBR(new Date(prazo))}` : '');
        await sb(e, 'atend_chat_interno', {
          method: 'POST', prefer: 'return=minimal',
          body: { canal: null, dm_para: responsavel, autor_id: user.id, texto: aviso },
        }).catch(err => console.error('[tarefas] aviso:', err.message));
        return res.status(200).json({ ok: true, tarefa: criada });
      }

      case 'tarefas.concluir': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const t = await sbUm(e, `atend_tarefas?id=eq.${id}&select=*`);
        if (!t) return res.status(404).json({ ok: false, error: 'Tarefa não encontrada.' });
        if (t.responsavel_id !== user.id && !user.admin) {
          return res.status(403).json({ ok: false, error: 'Só o responsável conclui a tarefa.' });
        }
        const voltar = body.reabrir === true;
        await sb(e, `atend_tarefas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: voltar
            ? { status: 'pendente', concluida_em: null, concluida_por: null }
            : { status: 'concluida', concluida_em: new Date().toISOString(), concluida_por: user.id },
        });
        return res.status(200).json({ ok: true });
      }

      case 'tarefas.excluir': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const t = await sbUm(e, `atend_tarefas?id=eq.${id}&select=criado_por`);
        if (!t) return res.status(404).json({ ok: false, error: 'Tarefa não encontrada.' });
        if (!user.admin && t.criado_por !== user.id) {
          return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        }
        await sb(e, `atend_tarefas?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      case 'chat.enviar': {
        const texto = String(body.texto || '').trim();
        if (!texto && !body.anexo) return res.status(400).json({ ok: false, error: 'texto obrigatório' });
        if (texto.length > 4000) return res.status(400).json({ ok: false, error: 'Mensagem longa demais (máximo 4.000 caracteres).' });
        const d = destinoDoChat(body);
        const recusa = await destinoRecusado(e, user, d);
        if (recusa) return res.status(400).json({ ok: false, error: recusa });
        // o arquivo já subiu pelo navegador (bucket privado chat-interno): o banco confere se é
        // mesmo de quem envia e devolve só os dados conhecidos
        let anexo = null;
        if (body.anexo) {
          anexo = await sb(e, 'rpc/chat_anexo_limpar', { method: 'POST', body: { p_uid: user.id, p: body.anexo } });
          if (!anexo || !anexo.path) return res.status(400).json({ ok: false, error: 'O arquivo não chegou inteiro. Envie de novo.' });
        }
        // responder citando: só vale uma mensagem desta mesma conversa; se não
        // for (ou não der para conferir), a resposta vai sem a citação
        let respondeA = null;
        const rid = Number(body.responde_a);
        if (Number.isInteger(rid) && rid > 0) {
          const o = await sbUm(e, `atend_chat_interno?id=eq.${rid}&select=id,canal,dm_para,autor_id,grupo_id,os_id`).catch(() => null);
          if (mesmaConversaDoChat(o, d, user.id)) respondeA = rid;
        }
        // volta a linha gravada: o painel troca a bolha "enviando" pela de
        // verdade (com o id), sem esperar o tempo real
        const msg = await sbUm(e, 'atend_chat_interno', {
          method: 'POST',
          body: {
            ...colunasDoDestino(d), autor_id: user.id, texto,
            ...(anexo ? { anexo } : {}),
            ...(respondeA ? { responde_a: respondeA } : {}),
          },
        });
        return res.status(200).json({ ok: true, msg });
      }

      // ---- grupos do chat interno ----
      // Qualquer pessoa da equipe cria um grupo e entra nele. Quem criou e os
      // administradores renomeiam, mudam os participantes e excluem; qualquer
      // participante sai quando quiser.
      case 'chat.grupo.criar': {
        const nome = String(body.nome || '').trim().replace(/\s+/g, ' ');
        if (!nome) return res.status(400).json({ ok: false, error: 'Dê um nome ao grupo.' });
        if (nome.length > 60) return res.status(400).json({ ok: false, error: 'Nome longo demais (máximo 60 letras).' });
        const outros = (await membrosValidos(e, body.membros)).filter(p => p.id !== user.id);
        if (!outros.length) return res.status(400).json({ ok: false, error: 'Escolha pelo menos um colega para o grupo.' });
        let grupo;
        try {
          grupo = await sbUm(e, 'atend_chat_grupos', { method: 'POST', body: { nome, criado_por: user.id } });
        } catch (err) {
          if (/atend_chat_grupos/.test(err.message) && /(404|42P01|PGRST205)/.test(err.message)) {
            return res.status(400).json({ ok: false, error: 'Os grupos ainda não estão ativos: falta rodar infra/chat-equipe.sql no Supabase.' });
          }
          throw err;
        }
        await sb(e, 'atend_chat_grupo_membros', {
          method: 'POST', prefer: 'return=minimal',
          body: [user.id, ...outros.map(p => p.id)].map(id => ({ grupo_id: grupo.id, user_id: id })),
        });
        const nomes = outros.map(p => p.nome || 'colega');
        await avisoNoGrupo(e, grupo.id, user.id,
          `${user.nome || 'Alguém'} criou o grupo “${nome}” com ${nomes.length > 1 ? nomes.slice(0, -1).join(', ') + ' e ' + nomes[nomes.length - 1] : nomes[0]}`);
        return res.status(200).json({ ok: true, grupo });
      }

      case 'chat.grupo.salvar': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const g = await sbUm(e, `atend_chat_grupos?id=eq.${id}&select=id,nome,criado_por`);
        if (!g) return res.status(404).json({ ok: false, error: 'Grupo não encontrado.' });
        if (g.criado_por !== user.id && !user.admin) {
          return res.status(403).json({ ok: false, error: 'Só quem criou o grupo (ou um administrador) muda o grupo.' });
        }
        const quem = user.nome || 'Alguém';
        if (body.nome != null) {
          const nome = String(body.nome || '').trim().replace(/\s+/g, ' ');
          if (!nome || nome.length > 60) return res.status(400).json({ ok: false, error: 'Nome do grupo inválido (1 a 60 letras).' });
          if (nome !== g.nome) {
            await sb(e, `atend_chat_grupos?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: { nome } });
            await avisoNoGrupo(e, id, user.id, `${quem} renomeou o grupo para “${nome}”`);
          }
        }
        if (Array.isArray(body.membros)) {
          const atuais = ((await sb(e, `atend_chat_grupo_membros?grupo_id=eq.${id}&select=user_id`)) || []).map(m => m.user_id);
          const validos = await membrosValidos(e, body.membros);
          const quer = new Set(validos.map(p => p.id));
          // quem edita fica: para sair existe o "Sair do grupo"
          if (atuais.includes(user.id)) quer.add(user.id);
          if (quer.size < 2) return res.status(400).json({ ok: false, error: 'O grupo precisa de pelo menos duas pessoas.' });
          const entram = [...quer].filter(x => !atuais.includes(x));
          const saem = atuais.filter(x => !quer.has(x));
          const perfis = entram.length || saem.length
            ? ((await sb(e, `perfis?id=in.(${[...entram, ...saem].join(',')})&select=id,nome`)) || []) : [];
          const nomeDe = x => (perfis.find(p => p.id === x) || {}).nome || 'colega';
          if (entram.length) {
            await sb(e, 'atend_chat_grupo_membros', {
              method: 'POST', prefer: 'return=minimal,resolution=ignore-duplicates',
              body: entram.map(u => ({ grupo_id: id, user_id: u })),
            });
            await avisoNoGrupo(e, id, user.id, `${quem} adicionou ${entram.map(nomeDe).join(', ')}`);
          }
          if (saem.length) {
            await sb(e, `atend_chat_grupo_membros?grupo_id=eq.${id}&user_id=in.(${saem.join(',')})`, { method: 'DELETE', prefer: 'return=minimal' });
            await avisoNoGrupo(e, id, user.id, `${quem} removeu ${saem.map(nomeDe).join(', ')}`);
          }
        }
        return res.status(200).json({ ok: true });
      }

      case 'chat.grupo.sair': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const eraMembro = await sb(e, `atend_chat_grupo_membros?grupo_id=eq.${id}&user_id=eq.${user.id}`, { method: 'DELETE' });
        if (!eraMembro || !eraMembro.length) return res.status(404).json({ ok: false, error: 'Você não participa deste grupo.' });
        const sobram = (await sb(e, `atend_chat_grupo_membros?grupo_id=eq.${id}&select=user_id`)) || [];
        // grupo sem ninguém não serve para nada: sai junto com as mensagens
        if (!sobram.length) await sb(e, `atend_chat_grupos?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        else await avisoNoGrupo(e, id, user.id, `${user.nome || 'Alguém'} saiu do grupo`);
        return res.status(200).json({ ok: true });
      }

      case 'chat.grupo.excluir': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const g = await sbUm(e, `atend_chat_grupos?id=eq.${id}&select=criado_por`);
        if (!g) return res.status(404).json({ ok: false, error: 'Grupo não encontrado.' });
        if (g.criado_por !== user.id && !user.admin) {
          return res.status(403).json({ ok: false, error: 'Só quem criou o grupo (ou um administrador) exclui.' });
        }
        await sb(e, `atend_chat_grupos?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      case 'catalogo.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const tabelas = { etiquetas: 'atend_etiquetas', atalhos: 'atend_atalhos', regras: 'atend_regras' };
        const tab = tabelas[body.tipo];
        if (!tab) return res.status(400).json({ ok: false, error: 'tipo inválido (etiquetas|atalhos|regras)' });
        if (body.remover) {
          await sb(e, `${tab}?id=eq.${Number(body.remover)}`, { method: 'DELETE', prefer: 'return=minimal' });
          return res.status(200).json({ ok: true });
        }
        const r = await sbUm(e, tab, { method: 'POST', body: body.registro || {} });
        return res.status(200).json({ ok: true, registro: r });
      }

      case 'conversas.listar': {
        // `antes`: a próxima página do histórico (resolvidas mais antigas)
        if (body.antes) {
          const r = await conversasAntigas(e, user, body.antes, body.limite);
          await marcarAssinaturaPendente(e, r.conversas);
          return res.status(200).json({ ok: true, ...r });
        }
        // `coluna`: uma etapa só, como antes
        if (body.coluna) {
          const lista = await sb(e,
            `atend_conversas?select=*&deleted_at=is.null${filtroSetor(user)}&coluna=eq.${encodeURIComponent(String(body.coluna))}` +
            `&${CONV_ORDEM}&limit=${limiteConversas(body.limite)}`);
          await marcarAssinaturaPendente(e, lista);
          return res.status(200).json({ ok: true, conversas: lista });
        }
        // sem nada: a mesma lista do bootstrap (todas as abertas + resolvidas recentes)
        const r = await listarConversasPainel(e, user, body.limite);
        await marcarAssinaturaPendente(e, r.conversas);
        return res.status(200).json({ ok: true, ...r });
      }

      /* Busca no histórico inteiro: nome, telefone, última mensagem e o texto de
         qualquer mensagem (as apagadas ficam de fora). A tela "Conversas" só
         enxerga o que está carregado; esta é a busca que vai além. */
      case 'conversas.buscar': {
        const termo = String(body.termo || '').trim().slice(0, 60);
        const limpo = termo.replace(/[,()"'*%\\:;]/g, ' ').replace(/\s+/g, ' ').trim();
        const digitos = termo.replace(/\D/g, '');
        if (limpo.length < 2 && digitos.length < 4) return res.status(200).json({ ok: true, conversas: [] });
        const conds = [];
        if (limpo.length >= 2) conds.push(`contato_nome.ilike.${pgQ('*' + limpo + '*')}`, `ultima_msg.ilike.${pgQ('*' + limpo + '*')}`);
        if (digitos.length >= 4) conds.push(`contato_fone.like.${pgQ('*' + digitos + '*')}`);
        if (limpo.length >= 3) {
          // o texto das mensagens e o que foi dito nos áudios (transcrição)
          const ms = await sb(e, `atend_mensagens?select=conversa_id&excluido_em=is.null` +
            `&or=${encodeURIComponent(`(conteudo.ilike.${pgQ('*' + limpo + '*')},transcricao.ilike.${pgQ('*' + limpo + '*')})`)}` +
            `&order=created_at.desc&limit=400`) || [];
          const ids = [...new Set(ms.map(m => m.conversa_id))].slice(0, 120);
          if (ids.length) conds.push(`id.in.(${ids.join(',')})`);
        }
        const lista = await sb(e,
          `atend_conversas?select=*&deleted_at=is.null${filtroLogico(user, `or(${conds.join(',')})`)}&${CONV_ORDEM}&limit=60`) || [];
        await marcarAssinaturaPendente(e, lista);
        return res.status(200).json({ ok: true, conversas: lista });
      }

      case 'conversas.atualizar': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const atual = await sbUm(e, `atend_conversas?id=eq.${id}&select=setor,coluna,atendente_id`);
        if (!atual) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, atual); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        if (body.setor && body.setor !== atual.setor && (await setoresInternos(e)).has(body.setor)) {
          return res.status(400).json({ ok: false, error: `${body.setor} é um setor interno: use "Transferir" com a conversa em atendimento.` });
        }
        const permitido = ['coluna', 'setor', 'atendente_id', 'tags', 'notas', 'nao_lidas', 'bot_ativo', 'rating', 'contato_nome'];
        const patch = { updated_by: user.id };
        for (const k of permitido) if (k in body) patch[k] = body[k];
        // voltar para a Fila (ou para o bot) é ficar SEM dono, como na varredura
        // de inatividade: com o dono antigo grudado, o card ficava na fila mas
        // invisível para quem vê só as próprias — ninguém o assumiria
        if ((patch.coluna === 'fila' || patch.coluna === 'novos') && atual.coluna !== patch.coluna && !('atendente_id' in body)) {
          Object.assign(patch, { atendente_id: null, assumido_em: null, assumido_por: null });
          if (patch.coluna === 'fila') patch.fila_desde = new Date().toISOString();
        }
        const r = await sbUm(e, `atend_conversas?id=eq.${id}`, { method: 'PATCH', body: patch });
        // mover para Resolvidos pela etapa (o seletor do celular) também
        // encerra: fica a mesma nota do "Finalizar atendimento"
        if (patch.coluna === 'resolvidos' && atual.coluna !== 'resolvidos') {
          await notaEncerramento(e, id, fimPorAtendente(user), 'movido para Resolvidos · nada enviado', user);
        }
        return res.status(200).json({ ok: true, conversa: r });
      }

      case 'conversas.criar': {
        const fone = normalizarFone(body.fone);
        const texto = String(body.texto || '').trim();
        if (!fone || fone.length < 12) return res.status(400).json({ ok: false, error: 'Telefone inválido. Use DDD + número.' });

        // O setor é DIGITADO pelo painel: validar aqui é o que impede um
        // "suporte" minúsculo ou um "Suport" de criar um setor fantasma, com a
        // conversa sumindo do quadro de todo mundo.
        const linhasSetor = (await sb(e, 'atend_setores?ativo=is.true&select=*')) || [];
        const setoresOk = linhasSetor.map(x => x.nome);
        const pedido = String(body.setor || '').trim();
        const setorEscolhido = setoresOk.find(x => x.toLowerCase() === pedido.toLowerCase()) || null;
        if (pedido && !setorEscolhido) {
          return res.status(400).json({ ok: false, error: `Setor "${pedido}" não existe. Use: ${setoresOk.join(', ')}.` });
        }
        // setor interno: só quem é dele (ou admin) abre atendimento direto nele;
        // os demais chegam lá transferindo uma conversa em atendimento
        if (setorEscolhido && nomesInternos(linhasSetor).has(setorEscolhido) && !user.admin && !user.setores.includes(setorEscolhido)) {
          return res.status(400).json({ ok: false, error: `${setorEscolhido} é um setor interno: abra o atendimento no seu setor e transfira depois.` });
        }
        // Quem abre a conversa manda no setor; o do usuário é só o padrão.
        // Sem nenhum dos dois a conversa nasce SEM SETOR, visível na fila geral
        // — antes caía em setoresOk[0], que é o Suporte, e o painel do admin
        // (que não tem setor próprio) carimbava Suporte em tudo que abria.
        // Um card sem dono é um problema à vista; um card com o setor errado
        // é um problema escondido na fila da equipe errada.
        const setorFinal = setorEscolhido || user.setor || null;

        // já existe conversa com esse número (mesmo resolvida)? reaproveita — nunca duplica
        const existente = await conversaPorFone(e, fone);
        // quem vê só as próprias não toma, por aqui, a conversa em andamento
        // com um colega: pede a transferência (sem ver o conteúdo)
        if (existente && user.soProprias && existente.coluna !== 'resolvidos'
            && existente.atendente_id && existente.atendente_id !== user.id) {
          const dono = await sbUm(e, `perfis?id=eq.${encodeURIComponent(existente.atendente_id)}&select=nome`).catch(() => null);
          return res.status(409).json({ ok: false, error:
            `Este número já está em atendimento com ${(dono && dono.nome) || 'outro atendente'}. Peça a transferência para você ou fale com um administrador.` });
        }
        if (existente) {
          // O SETOR ESCOLHIDO VENCE o que estava lá. Antes o setor antigo tinha
          // prioridade, e como quase todo número já tem conversa do bot — que
          // encaminha a maioria para Suporte — abrir um atendimento pelo painel
          // caía em Suporte não importa o que o atendente escolhesse.
          // atendimento novo numa conversa resolvida não herda o setor do
          // anterior (mesma regra de quando o cliente volta a escrever) — e
          // assim não cai na Gerência porque o último caso foi parar lá
          const patch = { setor: setorEscolhido || (existente.coluna === 'resolvidos' ? setorFinal : (existente.setor || setorFinal)) };
          if (existente.coluna === 'resolvidos') {
            patch.coluna = 'atendimento';
            patch.bot_ativo = false;
            patch.atendente_id = user.id;
            patch.assumido_em = new Date().toISOString();
            patch.assumido_por = user.id;
            // reabrir é atividade: sem zerar o relógio, a varredura de
            // inatividade acha uma conversa "parada" desde o mês passado
            patch.ultima_msg_em = new Date().toISOString();
            patch.aguardando_desde = null;
            patch.aviso_inatividade_em = null;
          }
          await sb(e, `atend_conversas?id=eq.${existente.id}`, {
            method: 'PATCH', prefer: 'return=minimal', body: patch,
          });
          Object.assign(existente, patch);   // o painel precisa ver o setor NOVO
          if (texto) {
            const env = await waEnviar(e, fone, texto);
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: existente.id, direcao: 'out', conteudo: texto, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
            await sb(e, `atend_conversas?id=eq.${existente.id}`, {
              method: 'PATCH', prefer: 'return=minimal',
              body: { ultima_msg: 'Você: ' + texto.slice(0, 180), ultima_msg_em: new Date().toISOString() },
            });
          }
          return res.status(200).json({ ok: true, conversa: existente, reaproveitada: true });
        }

        const c = await sbUm(e, 'atend_conversas', {
          method: 'POST',
          body: {
            contato_fone: fone,
            contato_nome: String(body.nome || '').trim() || fone,
            coluna: 'atendimento',
            setor: setorFinal,
            atendente_id: user.id,
            bot_ativo: false,             // iniciado por humano: o bot não interfere
            // já nasce assumida: quem abriu é o responsável, sem tempo de fila
            assumido_em: new Date().toISOString(),
            assumido_por: user.id,
            created_by: user.id,
            ultima_msg_em: new Date().toISOString(),
          },
        });

        if (texto) {
          const env = await waEnviar(e, fone, texto);
          await sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: c.id, direcao: 'out', conteudo: texto, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
          });
          await sb(e, `atend_conversas?id=eq.${c.id}`, {
            method: 'PATCH', prefer: 'return=minimal',
            body: { ultima_msg: 'Você: ' + texto.slice(0, 180), ultima_msg_em: new Date().toISOString() },
          });
        }
        return res.status(200).json({ ok: true, conversa: c });
      }

      // ===== Vínculo manual número ↔ cadastro do cliente =====
      // ===== Painel 360 do cliente — dados ao vivo do IXC =====
      // ===== OS NO IXC pela aba Suporte do painel =====
      // O atendente abre a OS sem sair da conversa: vai direto para o IXC.
      // Técnico só os que têm cadastro de colaborador no IXC (os outros não
      // recebem OS de lá).
      // ===== Configurações › OS no IXC (só administrador do atendimento) =====
      // O que antes ficava na Central do MoviOne: a integração das OS com o IXC
      // (importar para o moviTec, mandar as ações do técnico, colaborador
      // responsável), o assunto das OS do robô e os assuntos liberados aqui.
      case 'osixc.config': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const desde = new Date(Date.now() - 7 * 864e5).toISOString();
        const [cfg, assuntos, setores, funcs, tecs, falhas, locs] = await Promise.all([
          sbUm(e, 'ixc_sync_config?id=eq.1&select=os_modo,os_fechar,os_fechar_responsavel,os_bot_assunto,os_em,os_resultado,atualizado_em,atualizado_por,coord_ixc,coord_ixc_teste,coord_ixc_alerta'),
          sb(e, 'central_assuntos_efetivo?ativo_ixc=is.true&select=assunto_id,assunto,setor_id,setor_id_ixc,gera_os,prazo_horas,prazo_horas_ixc,prioridade,na_central,setor_proprio,prazo_proprio,atualizado_por&order=assunto.asc&limit=500'),
          sb(e, 'ixc_setores?ativo=is.true&select=id,setor&order=setor.asc&limit=300'),
          sb(e, 'ixc_funcionarios?ativo=eq.true&select=id,nome&order=nome.asc&limit=500'),
          sb(e, 'campo_tecnicos?status=eq.ativo&select=nome,ixc_funcionario_id&order=nome.asc&limit=200'),
          sb(e, `ixc_acoes?status=eq.falhou&criado_em=gte.${encodeURIComponent(desde)}&select=id,acao,ixc_os_id,ixc_cliente_id,erro,origem,criado_em&order=id.desc&limit=12`),
          // localização da casa → cadastro no IXC: só a contagem da semana
          sb(e, `ixc_acoes?acao=eq.localizacao&criado_em=gte.${encodeURIComponent(desde)}&select=status&limit=2000`).catch(() => []),
        ]);
        const r = (cfg && cfg.os_resultado) || {};
        const teste = cfg ? idValido(cfg.coord_ixc_teste) : null;
        const cliTeste = teste ? await sbUm(e, `clientes?ixc_id=eq.${teste}&select=nome`).catch(() => null) : null;
        const contar = st => (locs || []).filter(x => x.status === st).length;
        const alerta = cfg && cfg.coord_ixc_alerta && typeof cfg.coord_ixc_alerta === 'object' ? cfg.coord_ixc_alerta : null;
        return res.status(200).json({
          ok: true,
          config: cfg ? { os_modo: cfg.os_modo, os_fechar: cfg.os_fechar, os_fechar_responsavel: cfg.os_fechar_responsavel, os_bot_assunto: cfg.os_bot_assunto,
            os_em: cfg.os_em, atualizado_em: cfg.atualizado_em, atualizado_por: cfg.atualizado_por,
            ultima: { ok: r.ok !== false, erro: r.ok === false ? String(r.erro || '').slice(0, 200) : null, lidas: r.lidas || 0 },
            coord_ixc: cfg.coord_ixc || 'desligado', coord_ixc_teste: teste, coord_ixc_teste_nome: cliTeste ? cliTeste.nome : null,
            // o alerta só tem nomes de campos, nunca valores do cadastro
            coord_ixc_alerta: alerta ? { em: alerta.em || null, cliente: idValido(alerta.cliente), motivo: String(alerta.motivo || '').slice(0, 200),
              campos: Array.isArray(alerta.campos) ? alerta.campos.map(c => String(c).slice(0, 60)).slice(0, 30) : [] } : null } : null,
          localizacoes: { pendentes: contar('pendente'), feitas: contar('feita'), falhas: contar('falhou') },
          assuntos: (assuntos || []).map(x => ({ ...x, assunto_id: String(x.assunto_id), setor_id: x.setor_id ? String(x.setor_id) : null, setor_id_ixc: x.setor_id_ixc ? String(x.setor_id_ixc) : null,
            prazo_horas: x.prazo_horas == null ? null : Number(x.prazo_horas), prazo_horas_ixc: x.prazo_horas_ixc == null ? null : Number(x.prazo_horas_ixc) })),
          setores: (setores || []).map(x => ({ id: String(x.id), setor: x.setor })),
          funcionarios: (funcs || []).map(f => ({ id: String(f.id), nome: f.nome })),
          tecnicos: (tecs || []).map(t => ({ nome: t.nome, ixc: t.ixc_funcionario_id ? String(t.ixc_funcionario_id) : null })),
          falhas: (falhas || []).map(f => ({ ...f, erro: String(f.erro || '').slice(0, 200) })),
        });
      }

      case 'osixc.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const corpo = { atualizado_em: new Date().toISOString(), atualizado_por: user.nome || user.email || null };
        if (body.os_modo !== undefined) {
          if (!['desligado', 'ativo'].includes(body.os_modo)) return res.status(400).json({ ok: false, error: 'Modo inválido.' });
          corpo.os_modo = body.os_modo; corpo.os_em = null;
        }
        if (body.os_fechar !== undefined) {
          if (!['desligado', 'teste', 'ativo'].includes(body.os_fechar)) return res.status(400).json({ ok: false, error: 'Opção inválida.' });
          corpo.os_fechar = body.os_fechar;
        }
        if (body.coord_ixc !== undefined) {
          if (!['desligado', 'teste', 'ativo'].includes(body.coord_ixc)) return res.status(400).json({ ok: false, error: 'Opção inválida.' });
          corpo.coord_ixc = body.coord_ixc;
          // religar é dizer que o cadastro do alerta foi conferido
          if (body.coord_ixc !== 'desligado') corpo.coord_ixc_alerta = null;
        }
        if (body.os_fechar_responsavel !== undefined) {
          const resp = idValido(body.os_fechar_responsavel);
          if (body.os_fechar_responsavel && !resp) return res.status(400).json({ ok: false, error: 'Colaborador inválido.' });
          if (resp && !await sbUm(e, `ixc_funcionarios?id=eq.${resp}&ativo=eq.true&select=id`)) return res.status(400).json({ ok: false, error: 'Colaborador não encontrado no IXC.' });
          corpo.os_fechar_responsavel = resp;
        }
        if (body.os_bot_assunto !== undefined) {
          const ass = await assuntoParaOs(e, body.os_bot_assunto);
          if (!ass) return res.status(400).json({ ok: false, error: 'Assunto não encontrado ou não liberado para o MoviTalk.' });
          corpo.os_bot_assunto = ass.id;
        }
        const r = await sb(e, 'ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=representation', body: corpo });
        if (corpo.os_fechar_responsavel) {
          // o que esperava na fila só por falta do responsável sai na próxima rodada
          await sb(e, `ixc_acoes?status=eq.pendente&erro=like.${encodeURIComponent('Falta escolher o colaborador*')}`, {
            method: 'PATCH', prefer: 'return=minimal', body: { erro: null },
          }).catch(err => console.error('[osixc.salvar] fila:', err.message));
        }
        return res.status(200).json({ ok: true, salvo: Array.isArray(r) && r.length > 0 });
      }

      case 'osixc.assunto': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const aid = String(body.assunto_id ?? '').trim();
        if (!/^\d{1,9}$/.test(aid)) return res.status(400).json({ ok: false, error: 'Assunto inválido.' });
        if (!await sbUm(e, `ixc_assuntos?id=eq.${aid}&select=id`)) return res.status(404).json({ ok: false, error: 'Assunto não encontrado no IXC.' });
        const setor = body.setor_id ? idValido(body.setor_id) : null;
        if (body.setor_id && !setor) return res.status(400).json({ ok: false, error: 'Setor inválido.' });
        if (setor && !await sbUm(e, `ixc_setores?id=eq.${setor}&select=id`)) return res.status(400).json({ ok: false, error: 'Setor não encontrado no IXC.' });
        let prazo = null;
        if (body.prazo_horas != null && body.prazo_horas !== '') {
          prazo = Math.round(Number(body.prazo_horas) * 10) / 10;
          if (!(prazo >= 0.5 && prazo <= 2160)) return res.status(400).json({ ok: false, error: 'Prazo em horas entre 0,5 e 2160 (90 dias).' });
        }
        const linha = {
          assunto_id: aid, setor_id: setor, prazo_horas: prazo,
          prioridade: PRIORIDADES_CHAMADO.includes(body.prioridade) ? body.prioridade : 'media',
          gera_os: body.gera_os === true, na_central: body.na_central === true,
          atualizado_em: new Date().toISOString(), atualizado_por: user.nome || user.email || null,
        };
        await sb(e, 'central_assuntos?on_conflict=assunto_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: linha });
        const atual = await sbUm(e, `central_assuntos_efetivo?assunto_id=eq.${aid}&select=assunto_id,assunto,setor_id,setor_id_ixc,gera_os,prazo_horas,prazo_horas_ixc,prioridade,na_central,setor_proprio,prazo_proprio,atualizado_por`);
        return res.status(200).json({ ok: true, assunto: atual ? { ...atual, assunto_id: String(atual.assunto_id), setor_id: atual.setor_id ? String(atual.setor_id) : null,
          setor_id_ixc: atual.setor_id_ixc ? String(atual.setor_id_ixc) : null, prazo_horas: atual.prazo_horas == null ? null : Number(atual.prazo_horas),
          prazo_horas_ixc: atual.prazo_horas_ixc == null ? null : Number(atual.prazo_horas_ixc) } : null });
      }

      case 'chamados.tecnicos': {
        const [tecs, assuntos] = await Promise.all([
          sb(e, 'campo_tecnicos?status=eq.ativo&ixc_funcionario_id=not.is.null&select=id,nome&order=nome.asc&limit=200'),
          assuntosDaCentral(e).catch(err => { console.error('[chamados.tecnicos] assuntos:', err.message); return []; }),
        ]);
        return res.status(200).json({ ok: true, tecnicos: (tecs || []).map(t => ({ id: t.id, nome: t.nome })), assuntos });
      }

      case 'chamados.abrir': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório.' });
        const acesso = await conversaDoUsuario(e, user, id, 'id,setor,contato_fone,contato_nome,cliente_ixc_id,cliente_snapshot');
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        const c = acesso.c;
        if (!idValido(c.cliente_ixc_id)) return res.status(400).json({ ok: false, error: 'Associe a conversa a um cadastro do IXC antes de abrir a OS.' });
        const descricao = String(body.descricao || '').trim();
        if (descricao.length < 5) return res.status(400).json({ ok: false, error: 'Descreva o problema do cliente.' });
        const prioridade = PRIORIDADES_CHAMADO.includes(body.prioridade) ? body.prioridade : 'media';
        const assunto = await assuntoParaOs(e, body.assunto_id);
        if (!assunto) return res.status(400).json({ ok: false, error: 'Escolha o assunto da OS.' });
        let tecnico = null;
        if (body.tecnico_id) {
          tecnico = await sbUm(e, `campo_tecnicos?id=eq.${Number(body.tecnico_id)}&status=eq.ativo&ixc_funcionario_id=not.is.null&select=id,nome,ixc_funcionario_id`);
          if (!tecnico) return res.status(400).json({ ok: false, error: 'Técnico não encontrado, inativo ou sem cadastro no IXC. Escolha outro.' });
        }
        let criado = null;
        try {
          criado = await abrirOsNoIxc(e, { ixcId: c.cliente_ixc_id, assunto, prioridade, descricao: descricao.slice(0, 1000), tecnico,
            origem: 'movitalk', autor: user.nome || user.email || null, conversaId: id });
        } catch (err) {
          console.error('[chamados.abrir]', err.message);
          if (err.recusa) return res.status(422).json({ ok: false, error: `O IXC recusou a OS: ${err.message}` });
          return res.status(502).json({ ok: false, error: 'O IXC não respondeu. Confira na lista abaixo se a OS apareceu antes de tentar de novo.' });
        }
        // a conversa fica ligada à OS, e a equipe vê na conversa quem abriu
        const rotPrio = { baixa: 'baixa', media: 'média', alta: 'alta' }[prioridade];
        await Promise.all([
          sb(e, `atend_conversas?id=eq.${id}`, {
            method: 'PATCH', prefer: 'return=minimal', body: { chamado_id: String(criado.id), updated_by: user.id },
          }).catch(err => console.error('[chamados.abrir] conversa:', err.message)),
          sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: {
              conversa_id: id, direcao: 'sys', autor_id: user.id, autor_nome: user.nome || null,
              conteudo: `🛠️ ${user.nome || 'Atendente'} abriu a OS ${criado.id} no IXC · ${assunto.nome} · prioridade ${rotPrio} · `
                + (tecnico ? `encaminhada ao técnico ${tecnico.nome}` : 'sem técnico, para o escritório encaminhar'),
            },
          }).catch(err => console.error('[chamados.abrir] nota:', err.message)),
        ]);
        return res.status(200).json({
          ok: true,
          os: { id: criado.id, status: criado.status, encaminhada: criado.encaminhada, prioridade, assunto: assunto.nome,
            tecnico_nome: tecnico ? tecnico.nome : null, prazo_em: criado.prazo_em, com_login: criado.com_login, com_contrato: criado.com_contrato },
        });
      }

      case 'cliente.painel': {
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        // Sem esta checagem, qualquer atendente logado lia fatura, endereço e
        // conexão de QUALQUER cliente só informando o id do IXC — mesmo de
        // conversa que ele não pode abrir.
        if (!await podeVerCliente(e, user, ixcId)) {
          return res.status(403).json({ ok: false, error: 'Cliente fora do seu setor.' });
        }
        const painel = await montarPainelCliente(e, ixcId);
        return res.status(200).json({ ok: true, ...painel });
      }

      // Descobre os nomes reais das colunas nesta instalação do IXC.
      // Os campos do Radius mudam entre versões; em vez de adivinhar, o admin
      // roda isto uma vez e confere o retorno cru de um registro.
      case 'ixc.diagnostico': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const endpoint = String(body.endpoint || 'radusuarios').replace(/[^a-z0-9_]/gi, '');
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        try {
          const d = await ixc(e, endpoint, {
            qtype: `${endpoint}.id_cliente`, query: String(ixcId), oper: '=', rp: '30',
          });
          const regs = d.registros || [];
          // filtro opcional: ex. { campo:'status', valor:'R' } para achar uma
          // fatura JÁ PAGA e descobrir como o IXC nomeia a data de baixa
          const campo = String(body.filtro_campo || '').trim();
          const valor = String(body.filtro_valor || '').trim().toUpperCase();
          const alvo = campo
            ? regs.find(r => String(r[campo] ?? '').toUpperCase() === valor)
            : regs[0];
          if (!alvo) {
            return res.status(200).json({
              ok: true, endpoint, total: d.total ?? null,
              aviso: campo ? `Nenhum registro com ${campo}=${valor} nos ${regs.length} lidos.` : 'Sem registros.',
              campos: regs[0] ? Object.keys(regs[0]) : [],
            });
          }
          // destaca as chaves que parecem data/valor: encurta a caça ao nome certo
          const chaves = Object.keys(alvo);
          return res.status(200).json({
            ok: true, endpoint,
            total: d.total ?? null,
            campos: chaves,
            datas_preenchidas: chaves.filter(k => /data|dt_|venc|baixa|pag|receb|liquid/i.test(k))
              .reduce((o, k) => { o[k] = alvo[k]; return o; }, {}),
            valores: chaves.filter(k => /valor|vlr/i.test(k))
              .reduce((o, k) => { o[k] = alvo[k]; return o; }, {}),
            exemplo: alvo,
          });
        } catch (err) {
          return res.status(200).json({ ok: true, endpoint, erro: err.message });
        }
      }

      // ===== AÇÕES RÁPIDAS: faturas, contrato, extrato =====

      // lista as faturas em aberto para o atendente escolher qual enviar
      case 'cliente.faturas': {
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        if (!await podeVerCliente(e, user, ixcId)) {
          return res.status(403).json({ ok: false, error: 'Cliente fora do seu setor.' });
        }
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        const [todas, carteiras] = await Promise.all([faturasDoCliente(e, ixcId, 100), taxasDasCarteiras(e)]);
        const emAberto = todas.filter(f => !['R', 'C'].includes(String(f.status || '').toUpperCase()));
        // a nota é uma consulta a mais no IXC: só o painel de envio pede
        let nf = null, vendasCli = null, erroVendas = null;
        if (body.com_notas === true) {
          try { vendasCli = await vendasDoCliente(e, ixcId); } catch (err) { erroVendas = String(err.message || err).slice(0, 200); }
          nf = await notasDasFaturas(e, emAberto, { vendasCliente: vendasCli });
          if (!nf.erro && erroVendas) nf.erro = erroVendas;
        }
        const itens = emAberto
          .map(f => {
            const venc = parseDataIXC(f.data_vencimento);
            const atraso = venc ? Math.max(0, diasCorridos(venc, hoje)) : 0;
            return {
              id: f.id,
              documento: pick(f, 'documento', 'numero_documento'),
              valor: valorEmAbertoIXC(f),
              vencimento: fmtDataBR(venc),
              venc_iso: vencIsoIXC(f),
              taxas: taxasDaFatura(f, carteiras),
              taxas_pix: taxasDoPix(carteiras),
              atraso, vencida: atraso > 0,
              tem_linha: !!pick(f, 'linha_digitavel'),
              linha_digitavel: pick(f, 'linha_digitavel'),
              link: pick(f, 'gateway_link'),
              ...(nf ? { notas: nf.porFatura.get(String(f.id)) || [] } : {}),
            };
          });
        // o Termo de Adesão usa: dia de vencimento pelos boletos (pagos também)
        const ctrId = String(body.ixc_contrato_id || '').replace(/\D/g, '');
        return res.status(200).json({ ok: true, faturas: itens, dia_vencimento: diaVencimentoDosBoletos(todas, ctrId || null),
          ...(nf ? { notas_erro: nf.erro, notas_cliente: notasEmitidasDoCliente(vendasCli) } : {}) });
      }

      // envia a cobrança escolhida ao cliente: PDF, Pix ou código de barras
      case 'fatura.enviar': {
        const t0 = inicioReq;   // o prazo da Vercel conta do começo da requisição (login e leituras incluídos)
        const id = Number(body.conversa_id);
        const faturaId = String(body.fatura_id || '').trim();
        const tipo = String(body.tipo || '').trim();          // pdf | pix | qr | barras | nota
        if (!id || !faturaId) return res.status(400).json({ ok: false, error: 'conversa_id e fatura_id obrigatórios.' });
        if (!['pdf', 'pix', 'qr', 'barras', 'nota'].includes(tipo)) return res.status(400).json({ ok: false, error: 'tipo inválido.' });

        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        // wa_id: o id da mensagem no WhatsApp — é por ele que chegam o "entregue" e o
        // "lido"; midia_url: a cópia do arquivo, que o atendente abre na conversa.
        // Sem os dois, o PDF e o QR do botão ficavam só como texto e sem confirmação.
        const registrar = async (conteudo, tipoMsg = 'texto', extra = {}) => {
          await sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: id, direcao: 'out', conteudo, autor_id: user.id, tipo: tipoMsg, status: 'enviado',
              ...(extra.wa_id ? { wa_id: extra.wa_id } : {}), ...(extra.midia_url ? { midia_url: extra.midia_url } : {}) },
          });
        };
        // a cópia só se ainda houver folga no prazo da função: guardar nunca segura o envio
        const copiaDoEnvio = (waId, b64, mime) => resta() > 8e3 ? guardarSaida(e, id, waId, b64, mime) : Promise.resolve(null);

        /* Tempo: a função tem 60 s e o IXC às vezes passa de 20 s para gerar o PDF
           ou o Pix. O item principal (PDF, Pix, código de barras) sai primeiro, com o
           tempo que sobra; a nota fiscal que vai junto (com_nota) vem depois, se
           ainda houver tempo. Cada tentativa fica em atend_fluxo_logs (node_tipo
           'envio_manual'): o tempo do IXC e, na falha, o motivo. */
        const PRAZO_MS = 54e3;
        const resta = (reserva = 0) => Math.max(3e3, PRAZO_MS - (Date.now() - t0) - reserva);
        const tentativa = (resultado, erro, extra = {}) => logFluxo(e, { conversa_id: id, node_tipo: 'envio_manual', conector: 'fatura.' + tipo,
          entrada: faturaId, resultado, erro: erro ? String(erro).slice(0, 300) : null, ms: Date.now() - t0, ...extra });

        // a nota fiscal sozinha (tipo "nota"): é o item principal
        let nfDaFatura = null;
        if (tipo === 'nota') {
          try { nfDaFatura = await notasDaFatura(e, faturaId, c.cliente_ixc_id); }
          catch (err) { nfDaFatura = { notas: [], erro: String(err.message || err).slice(0, 200) }; }
          if (!nfDaFatura.notas.length) {
            await tentativa('sem_nota', nfDaFatura.erro || 'sem nota emitida');
            return res.status(200).json({ ok: false, error: nfDaFatura.erro
              ? 'Não consegui a nota fiscal no IXC: ' + nfDaFatura.erro
              : 'Esta fatura ainda não tem nota fiscal emitida no IXC.' });
          }
        }

        if (tipo === 'pdf') {
          // reserva ~10 s para o WhatsApp receber o arquivo
          const g = await cobrancaDoIxc(e, 'pdf', faturaId, resta(10e3));
          if (!g.ok) {
            await tentativa(g.motivo, g.erro, { resultado: `${g.motivo} · IXC ${Math.round(g.ms / 1000)} s` });
            return res.status(200).json({ ok: false, error: textoFalhaCobranca('pdf', g) });
          }
          const legenda = String(body.legenda || '').trim() || 'Segue sua fatura em PDF. 📄';
          let waDoc = null;
          try {
            waDoc = idDaEvolution(await waEnviarMidia(e, c.contato_fone, {
              base64: g.b64, tipo: 'document', mimetype: 'application/pdf',
              nomeArquivo: `fatura-${faturaId}.pdf`, legenda,
            }, { ms: resta(1e3), tentativas: resta() > 30e3 ? 2 : 1 }));
          } catch (err) {
            await tentativa('whatsapp', 'WhatsApp: ' + err.message, { resultado: `whatsapp · IXC ${Math.round(g.ms / 1000)} s` });
            throw err;
          }
          await registrar(`📄 Fatura #${faturaId} enviada em PDF`, 'documento',
            { wa_id: waDoc, midia_url: await copiaDoEnvio(waDoc, g.b64, 'application/pdf') });
          await tentativa('ok', null, { resultado: `ok · IXC ${Math.round(g.ms / 1000)} s` });
        }

        if (tipo === 'pix') {
          const gp = await cobrancaDoIxc(e, 'pix', faturaId, resta(10e3));
          if (!gp.ok) {
            await tentativa(gp.motivo, gp.erro, { resultado: `${gp.motivo} · IXC ${Math.round(gp.ms / 1000)} s` });
            return res.status(200).json({ ok: false, error: textoFalhaCobranca('pix', gp) });
          }
          const pix = gp.pix;
          // se o IXC devolver a imagem do QR junto, manda também
          const qr = gp.qr;
          if (qr) {
            try {
              const waQr = idDaEvolution(await waEnviarMidia(e, c.contato_fone, {
                base64: qr, tipo: 'image', mimetype: 'image/png',
                nomeArquivo: 'pix.png', legenda: 'QR Code para pagamento via Pix 💠',
              }));
              await registrar('💠 QR Code do Pix enviado', 'imagem', { wa_id: waQr, midia_url: await copiaDoEnvio(waQr, qr, 'image/png') });
            } catch (err) { console.error('[atendimento] qr pix:', err.message); }
          }
          // O código ia colado ao título ("Pix copia e cola 💠…" + código):
          // quem segurava a mensagem e copiava levava o título junto e o banco
          // recusava. Agora vai sozinho, com a orientação na mensagem de antes.
          const r = await waEnviarPix(e, c.contato_fone, pix, () => new Promise(ok => setTimeout(ok, 700)));
          for (const s of r.saidas) {
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: s.texto, autor_id: user.id, wa_id: s.wa, status: 'enviado' },
            });
          }
          if (!r.ok) { await tentativa('whatsapp', 'WhatsApp: ' + String((r.erro && r.erro.message) || r.erro), { resultado: `whatsapp · IXC ${Math.round(gp.ms / 1000)} s` }); throw r.erro; }
          await tentativa('ok', null, { resultado: `ok · IXC ${Math.round(gp.ms / 1000)} s` });
        }

        // só a imagem do QR Code do Pix: sem o copia e cola e sem a nota fiscal.
        // Aqui a imagem é a entrega inteira: sem ela (ou se o WhatsApp recusar), nada sai.
        if (tipo === 'qr') {
          const gq = await cobrancaDoIxc(e, 'pix', faturaId, resta(10e3));
          if (!gq.ok) {
            await tentativa(gq.motivo, gq.erro, { resultado: `${gq.motivo} · IXC ${Math.round(gq.ms / 1000)} s` });
            return res.status(200).json({ ok: false, error: textoFalhaCobranca('pix', gq) });
          }
          const img = imagemDoQr(gq.qr);
          if (!img) {
            await tentativa('sem_qr', 'o IXC gerou o Pix sem a imagem do QR', { resultado: `sem_qr · IXC ${Math.round(gq.ms / 1000)} s` });
            return res.status(200).json({ ok: false, error: 'O IXC gerou o Pix desta fatura, mas não devolveu a imagem do QR Code. Nada foi enviado ao cliente: use "Pix + QR Code" para mandar o código copia e cola.' });
          }
          let waQr = null;
          try {
            waQr = idDaEvolution(await waEnviarMidia(e, c.contato_fone, {
              base64: img.b64, tipo: 'image', mimetype: img.mime, nomeArquivo: 'pix.' + img.ext,
              legenda: String(body.legenda || '').trim() || 'QR Code para pagamento via Pix 💠',
            }, { ms: resta(1e3), tentativas: resta() > 30e3 ? 2 : 1 }));
          } catch (err) {
            await tentativa('whatsapp', 'WhatsApp: ' + err.message, { resultado: `whatsapp · IXC ${Math.round(gq.ms / 1000)} s` });
            return res.status(200).json({ ok: false, error: 'O WhatsApp não aceitou a imagem do QR Code agora. Nada foi enviado ao cliente: tente de novo.' });
          }
          await registrar('💠 QR Code do Pix enviado', 'imagem', { wa_id: waQr, midia_url: await copiaDoEnvio(waQr, img.b64, img.mime) });
          await tentativa('ok', null, { resultado: `ok · IXC ${Math.round(gq.ms / 1000)} s` });
        }

        if (tipo === 'barras') {
          const linha = String(body.linha_digitavel || '').trim();
          if (!linha) return res.status(200).json({ ok: false, error: 'Esta fatura não tem linha digitável no IXC.' });
          const texto = 'Código de barras da sua fatura 🧾\n\n' + linha;
          const env = await waEnviar(e, c.contato_fone, texto);
          await sb(e, 'atend_mensagens', {
            method: 'POST', prefer: 'return=minimal',
            body: { conversa_id: id, direcao: 'out', conteudo: texto, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
          });
        }

        // a nota fiscal junto da cobrança (com_nota): depois do item principal, se ainda houver tempo;
        // falha ao achar a nota nunca segura a cobrança que já foi
        if (tipo !== 'nota' && tipo !== 'qr' && body.com_nota === true) {
          if (resta() < 15e3) nfDaFatura = { notas: [], erro: 'faltou tempo para buscar a nota agora: envie pelo botão "Só a nota fiscal"' };
          else {
            try { nfDaFatura = await notasDaFatura(e, faturaId, c.cliente_ixc_id); }
            catch (err) { nfDaFatura = { notas: [], erro: String(err.message || err).slice(0, 200) }; }
          }
        }
        let nota = null;
        if (nfDaFatura) {
          const semTempo = tipo !== 'nota' && nfDaFatura.notas.length && resta() < 12e3;
          nota = nfDaFatura.notas.length && !semTempo
            ? await enviarNotasFiscais(e, id, c.contato_fone, nfDaFatura.notas, user.id)
            : { enviadas: [], falhas: [], motivo: semTempo ? 'faltou tempo para mandar a nota agora: envie pelo botão "Só a nota fiscal"' : (nfDaFatura.erro || 'sem nota emitida') };
          if (tipo === 'nota' && !nota.enviadas.length) {
            return res.status(200).json({ ok: false, error: 'A nota fiscal não saiu: ' + nota.falhas.join(' | ') });
          }
        }

        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            ultima_msg: tipo === 'nota' ? 'Você: nota fiscal enviada' : 'Você: cobrança enviada', ultima_msg_em: new Date().toISOString(),
            bot_ativo: false, atendente_id: c.atendente_id || user.id,
            assumido_em: c.assumido_em || new Date().toISOString(),
            assumido_por: c.assumido_por || user.id,
            setor: c.setor || user.setor || null,
            coluna: (c.coluna === 'novos' || c.coluna === 'fila') ? 'atendimento' : c.coluna,
            updated_by: user.id,
          },
        });
        return res.status(200).json({ ok: true, nota });
      }

      // só o código Pix da fatura, para o atendente COPIAR: nada vai ao cliente
      case 'fatura.pix': {
        const t0 = inicioReq;
        const ixcId = String(body.cliente_ixc_id || '').trim();
        const faturaId = String(body.fatura_id || '').trim();
        if (!ixcId || !faturaId || !/^\d+$/.test(faturaId)) return res.status(400).json({ ok: false, error: 'cliente_ixc_id e fatura_id obrigatórios.' });
        if (!await podeVerCliente(e, user, ixcId)) return res.status(403).json({ ok: false, error: 'Cliente fora do seu setor.' });
        // a fatura tem que ser deste cliente
        const d = await ixc(e, 'fn_areceber', { qtype: 'fn_areceber.id', query: faturaId, oper: '=', rp: '1' });
        const f = ((d && d.registros) || [])[0];
        if (!f || String(f.id_cliente) !== ixcId) return res.status(404).json({ ok: false, error: 'Esta fatura não é deste cliente.' });
        const g = await cobrancaDoIxc(e, 'pix', faturaId, Math.max(3e3, 54e3 - (Date.now() - t0)));
        const conversaLog = Number(body.conversa_id) || null;
        if (conversaLog) await logFluxo(e, { conversa_id: conversaLog, node_tipo: 'envio_manual', conector: 'fatura.pix_copiar', entrada: faturaId,
          resultado: g.ok ? 'ok' : g.motivo, erro: g.ok ? null : String(g.erro || '').slice(0, 300), ms: Date.now() - t0 }).catch(() => {});
        if (!g.ok) return res.status(200).json({ ok: false, error: textoFalhaCobranca('pix', g).replace(/ Nada foi enviado ao cliente\.$/, '') });
        return res.status(200).json({ ok: true, pix: g.pix, tamanho: g.pix.length });
      }

      // manda uma nota escolhida na lista de notas do cliente (vd_saida)
      case 'nota.enviar': {
        const id = Number(body.conversa_id);
        const notaId = idIXC(body.nota_id);
        if (!id || !notaId) return res.status(400).json({ ok: false, error: 'conversa_id e nota_id obrigatórios.' });
        const acesso = await conversaDoUsuario(e, user, id, 'id,setor,contato_fone,cliente_ixc_id,atendente_id,assumido_em,assumido_por,coluna');
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        const c = acesso.c;
        if (!c.cliente_ixc_id) return res.status(200).json({ ok: false, error: 'Vincule o cadastro do cliente a esta conversa antes.' });
        const d = await ixc(e, 'vd_saida', { qtype: 'vd_saida.id', query: notaId, oper: '=', rp: '1' });
        const v = ((d && d.registros) || [])[0];
        if (!v || String(v.id_cliente) !== String(c.cliente_ixc_id)) {
          return res.status(200).json({ ok: false, error: 'Esta nota não é do cliente desta conversa.' });
        }
        if (!notaEmitida(v)) return res.status(200).json({ ok: false, error: 'Esta venda não tem nota fiscal emitida (ou a nota foi cancelada).' });
        const r = await enviarNotasFiscais(e, id, c.contato_fone, [resumoNota(v)], user.id);
        if (!r.enviadas.length) return res.status(200).json({ ok: false, error: 'A nota fiscal não saiu: ' + r.falhas.join(' | ') });
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            ultima_msg: 'Você: nota fiscal enviada', ultima_msg_em: new Date().toISOString(),
            bot_ativo: false, atendente_id: c.atendente_id || user.id,
            assumido_em: c.assumido_em || new Date().toISOString(), assumido_por: c.assumido_por || user.id,
            setor: c.setor || user.setor || null,
            coluna: (c.coluna === 'novos' || c.coluna === 'fila') ? 'atendimento' : c.coluna,
            updated_by: user.id,
          },
        });
        return res.status(200).json({ ok: true, nota: r });
      }

      // resumo estratégico do contrato — só para o atendente ver, não envia nada
      case 'cliente.contrato': {
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        if (!await podeVerCliente(e, user, ixcId)) {
          return res.status(403).json({ ok: false, error: 'Cliente fora do seu setor.' });
        }

        const [cli, ctr] = await Promise.all([
          ixc(e, 'cliente', { qtype: 'cliente.id', query: ixcId, oper: '=', rp: '1' }).catch(() => null),
          ixc(e, 'cliente_contrato', { qtype: 'cliente_contrato.id_cliente', query: ixcId, oper: '=', rp: '20' }),
        ]);
        const c0 = cli && cli.registros ? cli.registros[0] : null;
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);

        const contratos = (ctr.registros || []).map(k => {
          const ativ = parseDataIXC(pick(k, 'data_ativacao', 'data_ativacao_contrato'));
          const renov = parseDataIXC(pick(k, 'data_renovacao', 'data_renovacao_contrato'));
          const fim = parseDataIXC(pick(k, 'data_cancelamento', 'data_encerramento'));
          const meses = Number(pick(k, 'tempo_contrato', 'meses_contrato', 'fidelidade') || 0);
          // fidelidade: conta a partir da renovação se houver, senão da ativação
          const base = renov || ativ;
          let fimFidelidade = null, emFidelidade = null;
          if (base && meses > 0) {
            fimFidelidade = new Date(base); fimFidelidade.setMonth(fimFidelidade.getMonth() + meses);
            emFidelidade = fimFidelidade > hoje;
          }
          return {
            id: k.id,
            descricao: pick(k, 'contrato', 'descricao') || `Contrato #${k.id}`,
            plano: pick(k, 'contrato', 'plano', 'descricao_aux'),
            status: String(pick(k, 'status') || '').toUpperCase(),
            status_internet: String(pick(k, 'status_internet') || '').toUpperCase(),
            ativacao: fmtDataBR(ativ),
            renovacao: fmtDataBR(renov),
            encerramento: fmtDataBR(fim),
            dia_vencimento: pick(k, 'dia_vencimento', 'vencimento'),
            valor: Number(pick(k, 'valor', 'valor_contrato') || 0) || null,
            meses_fidelidade: meses || null,
            fim_fidelidade: fmtDataBR(fimFidelidade),
            em_fidelidade: emFidelidade,
            dias_para_fim_fidelidade: fimFidelidade ? diasCorridos(hoje, fimFidelidade) : null,
            tempo_casa_meses: ativ ? Math.floor(diasCorridos(ativ, hoje) / 30) : null,
          };
        });

        return res.status(200).json({
          ok: true,
          cliente: c0 ? {
            nome: pick(c0, 'razao', 'nome'),
            documento: pick(c0, 'cnpj_cpf', 'cnpj'),
            cadastro: fmtDataBR(parseDataIXC(pick(c0, 'data_cadastro', 'data_criacao'))),
            email: pick(c0, 'email'),
            telefone: pick(c0, 'telefone_celular', 'whatsapp', 'fone'),
            cidade: pick(c0, 'cidade_nome', 'cidade'),
          } : null,
          contratos,
        });
      }

      // extrato: histórico de faturas já pagas
      case 'cliente.extrato': {
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        if (!await podeVerCliente(e, user, ixcId)) {
          return res.status(403).json({ ok: false, error: 'Cliente fora do seu setor.' });
        }
        const d = await ixc(e, 'fn_areceber', {
          qtype: 'fn_areceber.id_cliente', query: ixcId, oper: '=', rp: '200',
          sortname: 'fn_areceber.data_vencimento', sortorder: 'desc',
        });
        const brutos = d.registros || [];
        const pagasBrutas = brutos.filter(f => String(f.status || '').toUpperCase() === 'R').slice(0, 24);
        let nf = null, vendasCli = null, erroVendas = null;
        if (body.com_notas === true) {
          try { vendasCli = await vendasDoCliente(e, ixcId); } catch (err) { erroVendas = String(err.message || err).slice(0, 200); }
          nf = await notasDasFaturas(e, pagasBrutas, { vendasCliente: vendasCli });
          if (!nf.erro && erroVendas) nf.erro = erroVendas;
        }
        const pagas = pagasBrutas
          .map(f => {
            const venc = parseDataIXC(f.data_vencimento);
            // nomes confirmados nesta instalação: o IXC inverte a ordem
            // (pagamento_data / baixa_data / credito_data)
            const pag = parseDataIXC(pick(f, 'pagamento_data', 'baixa_data', 'credito_data',
                                          'data_recebimento', 'data_pagamento'));
            const emi = parseDataIXC(pick(f, 'data_emissao', 'data_criacao'));
            return {
              id: f.id,
              documento: pick(f, 'documento'),
              emissao: fmtDataBR(emi),
              vencimento: fmtDataBR(venc),
              pagamento: fmtDataBR(pag),
              valor: Number(f.valor || 0),
              valor_pago: valorPagoIXC(f),
              // atraso real: só conta se pagou depois do vencimento
              atraso: (venc && pag) ? Math.max(0, diasCorridos(venc, pag)) : null,
              forma: pick(f, 'tipo_recebimento', 'forma_recebimento'),
              ...(nf ? { notas: nf.porFatura.get(String(f.id)) || [] } : {}),
            };
          });

        const comAtraso = pagas.filter(p => p.atraso !== null);
        // Se NENHUM pagamento teve data reconhecida, o nome do campo nesta
        // instalação é outro. Em vez de mostrar "—" para sempre, devolvemos as
        // chaves que parecem data para o admin ver e ajustarmos na hora.
        let diagnostico = null;
        if (pagas.length && pagas.every(p => !p.pagamento)) {
          const amostra = brutos.find(f => String(f.status || '').toUpperCase() === 'R') || brutos[0];
          if (amostra) {
            diagnostico = {
              motivo: 'Nenhuma data de pagamento reconhecida',
              candidatos: Object.keys(amostra)
                .filter(k => /data|dt_|pag|baixa|receb|credit|liquid/i.test(k))
                .reduce((o, k) => { o[k] = amostra[k]; return o; }, {}),
              todos_os_campos: Object.keys(amostra),
            };
          }
        }
        return res.status(200).json({
          ok: true,
          pagamentos: pagas,
          ...(nf ? { notas_erro: nf.erro, notas_cliente: notasEmitidasDoCliente(vendasCli) } : {}),
          diagnostico,
          resumo: {
            total_pago: pagas.reduce((s, p) => s + p.valor_pago, 0),
            quantidade: pagas.length,
            em_atraso: comAtraso.filter(p => p.atraso > 0).length,
            atraso_medio: comAtraso.length
              ? Math.round(comAtraso.reduce((s, p) => s + p.atraso, 0) / comAtraso.length)
              : 0,
          },
        });
      }

      // busca/revalida a foto de perfil do WhatsApp de uma conversa
      case 'conversa.avatar': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório.' });
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=id,contato_fone,avatar_url,avatar_em,setor,atendente_id,coluna`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        // O link do CDN da Meta expira; revalidamos a cada 12h para não ficar
        // batendo na Evolution a cada abertura de conversa.
        const HORAS = 12;
        const fresco = c.avatar_em && (Date.now() - new Date(c.avatar_em).getTime()) < HORAS * 3600 * 1000;
        if (fresco && !body.forcar) {
          return res.status(200).json({ ok: true, avatar_url: c.avatar_url, cache: true });
        }
        const url = await waFotoPerfil(e, c.contato_fone);
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { avatar_url: url, avatar_em: new Date().toISOString() },
        });
        return res.status(200).json({ ok: true, avatar_url: url, cache: false });
      }

      // ===== STATUS DO WHATSAPP DA EMPRESA =====
      // instabilidades ativas marcadas no MoviFiber (banner/consulta do atendente)
      case 'instabilidades.listar': {
        const itens = await incidentesAtivos(e);
        return res.status(200).json({
          ok: true,
          instabilidades: itens.map(i => ({
            id: i.id, protocolo: i.protocolo || null, titulo: i.titulo, tipo: i.tipo,
            regiao: i.area_nome || i.projeto_nome || null, previsao: i.previsao || null,
            desde: i.criado_em || null, afetados: i.afetados || 0,
          })),
        });
      }

      /* Quem vai receber o aviso da região, ANTES de disparar. */
      case 'instabilidade.avisar_previa': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const inc = await incidentePorId(e, body.incidente_id);
        if (!inc) return res.status(404).json({ ok: false, error: 'Instabilidade não encontrada.' });
        const r = await alvosDoIncidente(e, inc);
        const prazoMin = Math.max(5, Number(body.prazo_min) || 60);
        const total = r.alvos.length;
        // mesma conta da prévia de campanha: o operador escolhe o PRAZO e o
        // sistema diz se o ritmo necessário é seguro para o número
        const ivNecessario = total ? Math.floor((prazoMin * 60) / total) : 0;
        const iv = Math.max(6, ivNecessario);
        return res.status(200).json({
          ok: true,
          incidente: {
            id: inc.id, protocolo: inc.protocolo, titulo: inc.titulo, status: inc.status,
            regiao: inc.area_nome || inc.projeto_nome || null,
            aviso_em: inc.aviso_em || null, aviso_total: inc.aviso_total || 0,
          },
          na_area: inc.afetados || r.naArea, vao_receber: total,
          sem_contrato: r.semContrato,
          sem_telefone: r.semFone, ja_avisados: r.jaAvisados, nao_perturbe: r.optout,
          intervalo: iv, cabe: ivNecessario >= 6,
          minutos: Math.ceil(total * iv / 60),
          risco: ivNecessario >= 20 ? 'baixo' : ivNecessario >= 12 ? 'medio' : 'alto',
          texto: textoDoDisparo(inc),
          amostra: r.alvos.slice(0, 8).map(a => ({ nome: a.nome, bairro: a.bairro })),
        });
      }

      /* Dispara. Não envia nada aqui: enfileira na campanha e volta. */
      case 'instabilidade.avisar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const inc = await incidentePorId(e, body.incidente_id);
        if (!inc) return res.status(404).json({ ok: false, error: 'Instabilidade não encontrada.' });
        if (inc.status !== 'ativo') {
          return res.status(400).json({ ok: false, error: 'Esta instabilidade já foi normalizada — não faz sentido avisar agora.' });
        }
        if (inc.aviso_campanha_id && body.forcar !== true) {
          return res.status(409).json({
            ok: false, ja_avisado: true,
            error: `Esta região já foi avisada em ${fmtDataHoraLocal(inc.aviso_em)} (${inc.aviso_total || 0} clientes). Confirme de novo para avisar mesmo assim.`,
          });
        }
        const r = await alvosDoIncidente(e, inc);
        if (!r.alvos.length) {
          return res.status(400).json({ ok: false, error:
            `Ninguém para avisar: ${r.naArea} cliente(s) na área, ${r.semContrato} sem contrato ativo, `
            + `${r.semFone} sem telefone, ${r.jaAvisados} já avisados, ${r.optout} em não perturbe.` });
        }

        const prazoMin = Math.max(5, Number(body.prazo_min) || 60);
        const intervalo = Math.max(6, Math.floor((prazoMin * 60) / r.alvos.length));
        const nova = await sb(e, 'atend_campanhas', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: {
            nome: `🔴 ${inc.titulo || 'Instabilidade'}${inc.protocolo ? ' · ' + inc.protocolo : ''}`,
            texto: textoDoDisparo(inc),
            incidente_id: inc.id,
            filtros: { instabilidade: inc.protocolo || inc.id, regiao: inc.area_nome || inc.projeto_nome || null },
            total: r.alvos.length, intervalo_seg: intervalo,
            expira_em: new Date(Date.now() + prazoMin * 60000).toISOString(),
            limite_dia: 5000,
            // queda não espera horário comercial: quem está sem internet às 6h
            // da manhã precisa saber às 6h da manhã
            janela_ini: '00:00', janela_fim: '23:59', dias_semana: [0, 1, 2, 3, 4, 5, 6],
            status: 'enfileirada', criado_por: user.id,
          },
        });
        const camp = Array.isArray(nova) ? nova[0] : nova;

        for (let i = 0; i < r.alvos.length; i += 400) {
          await sb(e, 'atend_campanha_alvos', {
            method: 'POST', prefer: 'return=minimal',
            body: r.alvos.slice(i, i + 400).map(a => ({ campanha_id: camp.id, ...a })),
          });
        }
        await sb(e, `movifiber_incidentes?id=eq.${encodeURIComponent(inc.id)}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { aviso_em: new Date().toISOString(), aviso_campanha_id: camp.id, aviso_total: r.alvos.length },
        }).catch(err => console.error('[instabilidade] marcar aviso:', err.message));

        return res.status(200).json({
          ok: true, campanha_id: camp.id, total: r.alvos.length,
          sem_contrato: r.semContrato,
          sem_telefone: r.semFone, ja_avisados: r.jaAvisados, nao_perturbe: r.optout,
          minutos: Math.ceil(r.alvos.length * intervalo / 60),
        });
      }

      /* Situação do disparo e o botão de parar.

         Um aviso em massa é a única coisa no sistema que continua acontecendo
         depois que a pessoa fecha a tela. Quem disparou precisa conseguir
         parar — e ver quanto já saiu — do mesmo lugar onde disparou. */
      case 'instabilidade.aviso': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const inc = await incidentePorId(e, body.incidente_id);
        if (!inc) return res.status(404).json({ ok: false, error: 'Instabilidade não encontrada.' });
        if (!inc.aviso_campanha_id) return res.status(200).json({ ok: true, disparo: null });

        const mudanca = { pausar: 'pausada', retomar: 'enfileirada', cancelar: 'cancelada' }[String(body.acao || '')];
        if (mudanca) {
          const patch = { status: mudanca, erro: null };
          if (mudanca === 'cancelada') patch.concluido_em = new Date().toISOString();
          await sb(e, `atend_campanhas?id=eq.${inc.aviso_campanha_id}`, {
            method: 'PATCH', prefer: 'return=minimal', body: patch,
          });
          // cancelar não deixa ninguém pendurado na fila esperando a vez
          if (mudanca === 'cancelada') {
            // 'pulado' é o que a tabela aceita para "não vai receber"
            await sb(e, `atend_campanha_alvos?campanha_id=eq.${inc.aviso_campanha_id}&status=eq.pendente`, {
              method: 'PATCH', prefer: 'return=minimal',
              body: { status: 'pulado', motivo: 'disparo cancelado pelo operador' },
            }).catch(() => {});
          }
        }

        const camp = await sbUm(e, `atend_campanhas?id=eq.${inc.aviso_campanha_id}&select=*`).catch(() => null);
        if (!camp) return res.status(200).json({ ok: true, disparo: null });
        const alvos = await sb(e,
          `atend_campanha_alvos?campanha_id=eq.${inc.aviso_campanha_id}&select=status&limit=5000`).catch(() => []);
        const conta = {};
        for (const a of (alvos || [])) conta[a.status] = (conta[a.status] || 0) + 1;
        return res.status(200).json({
          ok: true,
          disparo: {
            campanha_id: camp.id, status: camp.status, nome: camp.nome,
            total: camp.total || (alvos || []).length,
            enviados: conta.enviado || 0, falhas: conta.erro || 0,
            pendentes: conta.pendente || 0, cancelados: conta.pulado || 0,
            expirados: conta.expirado || 0,
            criado_em: camp.criado_em, expira_em: camp.expira_em, erro: camp.erro || null,
          },
        });
      }

      case 'status.listar': {
        // "publicando" há tempo demais sem nenhum aviso da Evolution: foi
        // entregue a ela, mas ninguém confirmou. Não é falha — é "confira no
        // celular". Um aviso atrasado ainda promove para "no ar".
        const corte = new Date(Date.now() - STATUS_SEM_CONFIRMACAO_MIN * 60000).toISOString();
        await sb(e, `atend_status?situacao=eq.publicando&publicado_em=lt.${corte}`, {
          method: 'PATCH', prefer: 'return=minimal', body: { situacao: 'sem_confirmacao' },
        }).catch(err => console.error('[status] sem confirmação:', err.message));
        await esperarNoMaximo(talvezLimparVideosStatus(e), 5000, null);
        const itens = await sb(e, 'atend_status?excluido_em=is.null&select=*&order=publicado_em.desc&limit=30');
        // status de imagem/vídeo guarda o CAMINHO no storage (o link assinado
        // expira em horas, o histórico vive para sempre). Assina na hora de
        // listar para a miniatura abrir no painel.
        for (const x of (itens || [])) {
          if (x.midia_apagada_em) { x.midia_link = null; continue; }   // limpeza de 10 dias
          if (x.tipo && x.tipo !== 'text' && x.conteudo && !/^https?:\/\//.test(x.conteudo)) {
            x.midia_link = await assinarMidia(e, x.conteudo).catch(() => null);
          } else if (x.tipo && x.tipo !== 'text') {
            x.midia_link = x.conteudo;
          }
        }
        return res.status(200).json({ ok: true, status: itens || [] });
      }

      /* Autorização para o painel subir o vídeo do status direto ao Storage
         (ver STATUS_VIDEO_MAX_MB). O caminho é escolhido aqui; o painel só
         recebe o link de envio daquele caminho, que vale 2h. */
      case 'status.preparar_envio': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores publicam status.' });
        const mimetype = String(body.mimetype || '').split(';')[0].trim().toLowerCase();
        if (!/^video\/[a-z0-9.+-]+$/.test(mimetype)) return res.status(400).json({ ok: false, error: 'O arquivo não é um vídeo.' });
        const tamanho = Number(body.tamanho) || 0;
        if (!(tamanho > 0)) return res.status(400).json({ ok: false, error: 'Arquivo vazio.' });
        if (tamanho > STATUS_VIDEO_MAX_MB * 1048576) {
          return res.status(400).json({ ok: false, error: `Vídeo acima de ${STATUS_VIDEO_MAX_MB} MB.` });
        }
        const ext = STATUS_VIDEO_EXT[mimetype] || 'mp4';
        const caminho = `status/envio/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
        let token = null;
        try {
          const r = await fetch(`${e.SUPA_URL}/storage/v1/object/upload/sign/atendimento/${caminho}`, {
            method: 'POST',
            headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
            body: '{}',
          });
          if (!r.ok) return res.status(502).json({ ok: false, error: `Não consegui preparar o envio do vídeo (armazenamento ${r.status}).` });
          const d = await r.json().catch(() => ({}));
          token = new URL(`${e.SUPA_URL}/storage/v1${String(d.url || '')}`).searchParams.get('token');
        } catch (err) {
          return res.status(502).json({ ok: false, error: 'Não consegui falar com o armazenamento. Tente de novo.' });
        }
        if (!token) return res.status(502).json({ ok: false, error: 'O armazenamento não autorizou o envio. Tente de novo.' });
        return res.status(200).json({
          ok: true, caminho, max_mb: STATUS_VIDEO_MAX_MB,
          upload_url: `${e.SUPA_URL}/storage/v1/object/upload/sign/atendimento/${caminho}?token=${encodeURIComponent(token)}`,
        });
      }

      case 'status.publicar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores publicam status.' });
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
          return res.status(400).json({ ok: false, error: 'Evolution API não configurada.' });
        }
        const tipo = ['text', 'image', 'video'].includes(body.tipo) ? body.tipo : 'text';
        const legenda = String(body.legenda || '').trim().slice(0, 700);

        // `conteudo` é o que fica gravado no histórico; `envio` é o que vai para
        // a Evolution. Para texto os dois são iguais. Para imagem/vídeo enviados
        // do painel, o histórico guarda o caminho no storage (permanente) e a
        // Evolution recebe um link assinado (temporário, mas público — é assim
        // que o WhatsApp consegue baixar o arquivo).
        let conteudo = String(body.conteudo || '').trim();
        let envio = conteudo;

        if (tipo === 'text') {
          if (!conteudo) return res.status(400).json({ ok: false, error: 'Conteúdo obrigatório.' });
          if (conteudo.length > 700) {
            return res.status(400).json({ ok: false, error: 'Status de texto suporta até 700 caracteres.' });
          }
        } else {
          const bruto = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '');
          const enviado = String(body.caminho || '');
          if (enviado) {
            // só um caminho que o status.preparar_envio poderia ter dado
            if (tipo !== 'video' || !STATUS_ENVIO_RE.test(enviado)) {
              return res.status(400).json({ ok: false, error: 'Envio de vídeo inválido. Escolha o arquivo de novo.' });
            }
            let info;
            try { info = await infoArquivoStatus(e, enviado); }
            catch (err) { return res.status(502).json({ ok: false, error: 'Não consegui conferir o vídeo no armazenamento. Tente de novo.' }); }
            if (!info) return res.status(400).json({ ok: false, error: 'O vídeo não chegou ao armazenamento. Envie de novo.' });
            if (!info.mimetype.startsWith('video/')) return res.status(400).json({ ok: false, error: 'O arquivo enviado não é um vídeo.' });
            if (!(info.tamanho > 0)) return res.status(400).json({ ok: false, error: 'O vídeo chegou vazio. Envie de novo.' });
            if (info.tamanho > STATUS_VIDEO_MAX_MB * 1048576) {
              return res.status(400).json({ ok: false, error: `Vídeo acima de ${STATUS_VIDEO_MAX_MB} MB.` });
            }
            conteudo = enviado;
            envio = await assinarMidia(e, conteudo, 24 * 3600);
            if (!envio) return res.status(500).json({ ok: false, error: 'Não consegui gerar o link do vídeo no armazenamento.' });
          } else if (bruto) {
            const mimetype = String(body.mimetype || '').split(';')[0].toLowerCase();
            const familia = tipo === 'image' ? 'image/' : 'video/';
            if (!mimetype.startsWith(familia)) {
              return res.status(400).json({ ok: false, error: `Arquivo não é ${tipo === 'image' ? 'uma imagem' : 'um vídeo'}.` });
            }
            const bytes = Buffer.from(bruto, 'base64');
            if (!bytes.length) return res.status(400).json({ ok: false, error: 'Arquivo vazio ou corrompido.' });
            if (bytes.length > 16 * 1024 * 1024) {
              return res.status(400).json({ ok: false, error: 'Arquivo acima de 16 MB — o WhatsApp não aceita.' });
            }
            conteudo = await guardarStatusMidia(e, { base64: bruto, mimetype });
            // 24h: é quanto tempo o status fica no ar. O WhatsApp baixa o
            // arquivo na hora da publicação, mas um link curto demais quebraria
            // uma retentativa da Evolution.
            envio = await assinarMidia(e, conteudo, 24 * 3600);
            if (!envio) {
              return res.status(500).json({ ok: false, error: 'Não consegui gerar o link do arquivo no storage.' });
            }
          } else if (!/^https?:\/\//.test(conteudo)) {
            return res.status(400).json({ ok: false, error: 'Escolha um arquivo ou informe uma URL pública.' });
          }
        }

        const lista = Array.isArray(body.destinatarios) ? body.destinatarios.filter(Boolean) : [];
        const paraTodos = !lista.length;

        const payload = {
          type: tipo,
          content: envio,
          allContacts: paraTodos,
        };
        if (tipo === 'text') {
          payload.backgroundColor = body.cor_fundo || '#00A859';
          payload.font = Number.isFinite(+body.fonte) ? Number(body.fonte) : 1;
        } else if (legenda) {
          payload.caption = legenda;
        }
        if (!paraTodos) {
          payload.statusJidList = lista.map(n => {
            const f = normalizarFone(n);
            return f.includes('@') ? f : `${f}@s.whatsapp.net`;
          });
        }

        // Nasce "publicando" ANTES de chamar a Evolution: é o registro que o
        // webhook vai confirmar, mesmo que a entrega termine só daqui a minutos.
        const reg = await sbUm(e, 'atend_status', {
          method: 'POST',
          body: {
            tipo, conteudo, legenda: legenda || null,
            cor_fundo: payload.backgroundColor || null, fonte: payload.font ?? null,
            destino: paraTodos ? 'todos' : 'lista',
            destinatarios: paraTodos ? null : lista,
            publicado_por: user.id, situacao: 'publicando',
          },
        });
        const statusId = reg && reg.id;

        // Espera a Evolution até perto do limite da função — em segundo plano,
        // depois de já ter respondido ao painel. Sem o segundo plano (fora da
        // Vercel), espera aqui mesmo, como antes.
        const prazo = Math.max(5000, STATUS_PRAZO_MS - (Date.now() - inicioReq));
        const publicacao = publicarStatusNaEvolution(e, statusId, payload, prazo);
        const segue = emSegundoPlano(publicacao);
        // O painel espera só o bastante para uma recusa rápida aparecer na
        // hora (instância desconectada, arquivo que o WhatsApp não aceita).
        const res1 = await Promise.race([
          publicacao,
          new Promise(ok => setTimeout(() => ok(null), segue ? STATUS_ESPERA_PAINEL_MS : prazo + 1000)),
        ]);
        if (res1 && res1.situacao === 'erro') {
          return res.status(200).json({ ok: false, error: res1.erro, status_id: statusId });
        }
        return res.status(200).json({ ok: true, status_id: statusId, situacao: res1 ? res1.situacao : 'publicando' });
      }

      case 'status.excluir': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const sid = Number(body.status_id);
        if (!sid) return res.status(400).json({ ok: false, error: 'status_id obrigatório.' });
        const st = await sbUm(e, `atend_status?id=eq.${sid}&select=*`);
        if (!st) return res.status(404).json({ ok: false, error: 'Status não encontrado.' });

        let aviso = null;
        if (st.wa_id) {
          try {
            const r = await fetchComPrazo(`${e.EVO_URL}/chat/deleteMessageForEveryone/${e.EVO_INST}`, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
              body: JSON.stringify({
                id: st.wa_id, remoteJid: 'status@broadcast', fromMe: true,
              }),
            }, 15000);
            if (!r.ok) {
              const t = await r.text();
              aviso = `O WhatsApp não aceitou apagar (${r.status}). Removido só do histórico. ${t.slice(0, 120)}`;
            }
          } catch (err) {
            aviso = `Falha ao apagar no WhatsApp: ${String(err.message).slice(0, 120)}. Removido só do histórico.`;
          }
        } else {
          aviso = 'Este status foi publicado sem id do WhatsApp, então só foi removido do histórico.';
        }

        await sb(e, `atend_status?id=eq.${sid}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { excluido_em: new Date().toISOString() },
        });
        return res.status(200).json({ ok: true, aviso });
      }

      // atendente envia arquivo/imagem/vídeo para o cliente
      case 'mensagens.enviar_midia': {
        const id = Number(body.conversa_id);
        const bruto = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '');
        const mimetype = String(body.mimetype || 'application/octet-stream').split(';')[0];
        const nome = String(body.nome || 'arquivo').slice(0, 120);
        const legenda = String(body.legenda || '').trim();
        if (!id || !bruto) return res.status(400).json({ ok: false, error: 'conversa_id e arquivo obrigatórios.' });

        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        const bytes = Buffer.from(bruto, 'base64');
        if (!bytes.length) return res.status(400).json({ ok: false, error: 'Arquivo vazio ou corrompido.' });
        if (bytes.length > 16 * 1024 * 1024) {
          return res.status(400).json({ ok: false, error: 'Arquivo acima de 16 MB — o WhatsApp não aceita.' });
        }

        const tipo = mimetype.startsWith('image/') ? (mimetype === 'image/webp' ? 'figurinha' : 'imagem')
                   : mimetype.startsWith('video/') ? 'video'
                   : mimetype.startsWith('audio/') ? 'audio' : 'documento';
        const evoTipo = tipo === 'imagem' || tipo === 'figurinha' ? 'image'
                      : tipo === 'video' ? 'video'
                      : tipo === 'audio' ? 'audio' : 'document';

        // envia primeiro: se o WhatsApp recusar, não deixa arquivo órfão no storage
        const env = await waEnviarMidia(e, c.contato_fone, {
          base64: bruto, tipo: evoTipo, mimetype, nomeArquivo: nome, legenda,
        });

        // guarda no storage para o painel conseguir exibir depois
        let caminho = null;
        try {
          caminho = await guardarMidia(e, id, idDaEvolution(env) || `out-${Date.now()}`, { base64: bruto, mimetype });
        } catch (err) { console.error('[atendimento] storage midia:', err.message); }

        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: {
            conversa_id: id, direcao: 'out', autor_id: user.id,
            conteudo: legenda || nome, tipo, midia_url: caminho,
            wa_id: idDaEvolution(env), status: 'enviado',
          },
        });

        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            ultima_msg: 'Você: ' + (legenda || `📎 ${nome}`).slice(0, 180),
            ultima_msg_em: new Date().toISOString(),
            bot_ativo: false,
            atendente_id: c.atendente_id || user.id,
            setor: c.setor || user.setor || null,
            assumido_em: c.assumido_em || new Date().toISOString(),
            assumido_por: c.assumido_por || user.id,
            coluna: (c.coluna === 'novos' || c.coluna === 'fila') ? 'atendimento' : c.coluna,
            nao_lidas: 0, updated_by: user.id,
          },
        });
        return res.status(200).json({ ok: true, tipo });
      }

      // ===== INTEGRAÇÃO COM A INTELIGÊNCIA FINANCEIRA (MoviOn) =====
      // O MoviOn é dono da régua e decide QUEM cobrar e COM QUE TEXTO.
      // O MoviTalk é o canal: entrega, registra na conversa e guarda o histórico.

      case 'cobranca.regua.listar': {
        const itens = await sb(e, 'atend_cobranca_regua?select=*&order=dias.asc');
        return res.status(200).json({ ok: true, regua: itens || [] });
      }

      case 'cobranca.regua.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores editam a régua.' });
        const etapas = Array.isArray(body.regua) ? body.regua : null;
        if (!etapas) return res.status(400).json({ ok: false, error: 'regua deve ser uma lista.' });
        for (const et of etapas) {
          if (!et.etapa_id || !et.nome || !et.tpl) {
            return res.status(400).json({ ok: false, error: 'Cada etapa precisa de etapa_id, nome e tpl.' });
          }
        }
        // remove só o que saiu; não apaga tudo antes, para não deixar a régua
        // vazia se o insert falhar no meio
        const atuais = await sb(e, 'atend_cobranca_regua?select=*');
        // Campo que a tela NÃO mandou fica como está no banco. Uma tela que só
        // conhecia dias, nome e texto gravava o resto no padrão: o lembrete e o
        // "vence hoje" virariam cobrança de vencido, sem boleto e sem Pix.
        const antes = new Map((atuais || []).map(a => [String(a.etapa_id), a]));
        const campo = (x, k, padrao) => (k in x ? x[k] : (antes.get(String(x.etapa_id)) || {})[k] ?? padrao);
        const numero = v => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
        const lista = v => (Array.isArray(v) && v.length ? v : null);
        const mantidos = new Set(etapas.map(x => String(x.etapa_id)));
        const novas = etapas.map((x, i) => ({
          etapa_id: String(x.etapa_id), dias: Number(x.dias) || 0,
          nome: String(x.nome), tpl: String(x.tpl),
          cor: x.cor || null, ativo: x.ativo !== false,
          tpl_bloqueado: String(campo(x, 'tpl_bloqueado', '') || '').trim() || null,
          canal: campo(x, 'canal', null) || 'whatsapp',
          valor_min: numero(campo(x, 'valor_min', null)), valor_max: numero(campo(x, 'valor_max', null)),
          grupos: lista(campo(x, 'grupos', null)),
          risco_min: numero(campo(x, 'risco_min', null)), risco_max: numero(campo(x, 'risco_max', null)),
          hora_inicio: campo(x, 'hora_inicio', null) || null, hora_fim: campo(x, 'hora_fim', null) || null,
          dias_semana: lista(campo(x, 'dias_semana', null)),
          observacao: campo(x, 'observacao', null) || null, ordem: i,
          anexar_boleto: campo(x, 'anexar_boleto', false) === true, anexar_pix: campo(x, 'anexar_pix', false) === true,
          trilha: ['faturamento', 'risco', 'recuperacao', 'negativacao'].includes(campo(x, 'trilha', null)) ? campo(x, 'trilha', null) : 'recuperacao',
          updated_at: new Date().toISOString(), updated_by: user.id,
        }));
        await mudarCobranca(e, user, mudouNaRegua(atuais, novas), async () => {
          for (const a of (atuais || [])) {
            if (!mantidos.has(String(a.etapa_id))) {
              await sb(e, `atend_cobranca_regua?etapa_id=eq.${encodeURIComponent(a.etapa_id)}`,
                { method: 'DELETE', prefer: 'return=minimal' });
            }
          }
          await sb(e, 'atend_cobranca_regua?on_conflict=etapa_id', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: novas,
          });
        });
        return res.status(200).json({ ok: true, total: etapas.length });
      }

      // o retrato de cada cliente agora é feito aqui no servidor, todo dia (atualizarPerfisDeCobranca);
      // uma tela antiga aberta ainda manda o dela, que não vale mais
      case 'cobranca.perfis.salvar':
        return res.status(200).json({ ok: true, total: 0, do_servidor: true });

      /* Cada registro vem com a situação de TODAS as faturas dele, lida da cópia do
         IXC: quem quitou precisa sair do órgão, mesmo que o contrato já tenha sido
         cancelado ou a fatura seja antiga (a tela só conhece 24 meses). */
      case 'cobranca.negativacao.listar': {
        const itens = await sb(e, 'atend_cobranca_negativacao?select=*&order=criado_em.desc&limit=500') || [];
        const situacao = await situacaoDasFaturas(e, itens.filter(x => ['elegivel', 'avisado', 'negativado'].includes(x.status)).flatMap(x => x.faturas || []));
        return res.status(200).json({ ok: true, itens: itens.map(x => ({ ...x, divida: ['elegivel', 'avisado', 'negativado'].includes(x.status) ? dividaDoRegistro(x, situacao) : null })) });
      }

      case 'cobranca.negativacao.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const ixcId = String(body.cliente_ixc_id || '').trim();
        const status = String(body.status || 'elegivel');
        if (!ixcId) return res.status(400).json({ ok: false, error: 'cliente_ixc_id obrigatório.' });
        if (!['elegivel','avisado','negativado','baixado','descartado'].includes(status)) {
          return res.status(400).json({ ok: false, error: 'status inválido.' });
        }
        const agora = new Date().toISOString();
        const [existente, linhaCfg] = await Promise.all([sbUm(e,
          `atend_cobranca_negativacao?cliente_ixc_id=eq.${encodeURIComponent(ixcId)}` +
          `&status=in.(elegivel,avisado,negativado)&select=*`), sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados')]);
        // o que já aconteceu não volta atrás por uma tela aberta desde antes
        if (existente && existente.status === 'negativado' && !['negativado', 'baixado'].includes(status)) {
          return res.status(400).json({ ok: false, error: 'Este cliente já está marcado como negativado. Atualize a tela.' });
        }
        if (!existente && status === 'baixado') return res.status(400).json({ ok: false, error: 'Este cliente não está marcado como negativado. Atualize a tela.' });
        /* O aviso vale para a dívida que ele citou. Se ela foi resolvida e agora é outra,
           o registro antigo se encerra e começa um novo: a data do aviso velho não serve. */
        const outraDivida = !!existente && existente.status !== 'negativado' && !!body.fatura_geradora && (existente.faturas || []).length > 0 && !existente.faturas.map(String).includes(String(body.fatura_geradora));
        const vale = outraDivida ? null : existente;
        if (status === 'negativado' && vale && vale.avisado_em) {
          const prazo = Number(((linhaCfg && linhaCfg.dados) || {}).neg_aviso_dias ?? 10), avisado = agoraDaCobranca(new Date(vale.avisado_em)).iso, pode = new Date(Date.parse(avisado + 'T12:00:00Z') + prazo * 864e5).toISOString().slice(0, 10);
          if (pode > agoraDaCobranca().iso) return res.status(400).json({ ok: false, error: `O prazo do aviso termina em ${pode.split('-').reverse().join('/')}. Antes disso não dá para negativar.` });
        }
        // só o que a tela mandou: campo que não veio fica como está (a baixa apagava o
        // órgão, as faturas e o valor, que são a prova)
        const corpo = { status, atualizado_em: agora };
        const poe = (veio, campo, valor) => { if (veio in body && body[veio] !== undefined) corpo[campo] = valor(body[veio]); };
        const txt = v => (v == null || v === '' ? null : String(v)), num = v => (v == null || v === '' ? null : Number(v));
        poe('cliente_nome', 'cliente_nome', txt); poe('fone', 'contato_fone', v => (v ? normalizarFone(v) : null));
        poe('valor', 'valor_total', num); poe('dias', 'dias_atraso', num); poe('faturas', 'faturas', v => (Array.isArray(v) ? v.map(String) : null));
        poe('observacao', 'observacao', txt); poe('fatura_geradora', 'fatura_geradora', txt); poe('venc_geradora', 'venc_geradora', txt); poe('valor_geradora', 'valor_geradora', num);
        poe('em_fidelidade', 'em_fidelidade', v => v === true); poe('multa_estimada', 'multa_estimada', num); poe('pago_em', 'pago_em', txt);
        if (body.orgao) corpo.orgao = String(body.orgao);
        if (body.carta) corpo.carta_gerada_em = agora;
        // carimba a data de cada passo UMA vez: é a prova de que houve aviso antes da
        // inclusão no órgão. Avisar de novo não empurra a data do primeiro aviso
        if (status === 'avisado' && !(vale && vale.avisado_em)) corpo.avisado_em = agora;
        if (status === 'negativado' && !(vale && vale.negativado_em)) corpo.negativado_em = agora;
        if (status === 'baixado' && !(vale && vale.baixado_em)) corpo.baixado_em = agora;

        const novo = { cliente_ixc_id: ixcId, ...corpo }, fim = { status: 'descartado', observacao: 'A dívida avisada foi resolvida antes de negativar', atualizado_em: agora };
        const mudancas = outraDivida ? [...mudouNaNegativacao(existente, { cliente_ixc_id: ixcId, cliente_nome: existente.cliente_nome, ...fim }), ...mudouNaNegativacao(null, novo)] : mudouNaNegativacao(vale, { ...novo, cliente_nome: novo.cliente_nome || (vale && vale.cliente_nome) });
        await mudarCobranca(e, user, mudancas, async () => {
          if (outraDivida) await sb(e, `atend_cobranca_negativacao?id=eq.${existente.id}`, { method: 'PATCH', prefer: 'return=minimal', body: fim });
          return vale ? sb(e, `atend_cobranca_negativacao?id=eq.${vale.id}`, { method: 'PATCH', prefer: 'return=minimal', body: corpo })
            : sb(e, 'atend_cobranca_negativacao', { method: 'POST', prefer: 'return=minimal', body: { ...novo, criado_por: user.id } });
        });
        return res.status(200).json({ ok: true });
      }

      case 'cobranca.config.obter': {
        const cfg = await sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados');
        const opt = await sb(e, 'atend_cobranca_optout?select=*&order=criado_em.desc&limit=500');
        // o combinado com cada cliente: a fila manual da tela também respeita
        const [tratos, fones] = await Promise.all([sb(e, 'atend_cobranca_clientes?or=(modo.not.is.null,combinado_ate.not.is.null)&select=cliente_ixc_id,modo,combinado_ate&limit=1000').catch(() => []),
          telefonesDeMaisDeUm(e).catch(err => { console.error('[cobranca] telefones repetidos:', err.message); return []; })]);
        return res.status(200).json({ ok: true, config: (cfg && cfg.dados) || {}, optout: opt || [], tratos: tratos || [], fones });
      }

      case 'cobranca.config.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const dados = body.config && typeof body.config === 'object' ? body.config : null;
        if (!dados) return res.status(400).json({ ok: false, error: 'config inválida.' });
        // junta com o que está gravado: uma tela aberta desde antes não apaga o que não conhece.
        // A conferência é a mesma da aba Configuração, e a data de corte só muda com a confirmação da tela
        const linha = await sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados'), atual = (linha && linha.dados) || {};
        const r = aplicarAutomatico(atual, dados, { hoje: agoraDaCobranca().iso, confirmou: body.confirmou === true });
        if (r.erros) return res.status(400).json({ ok: false, error: r.erros.join(' '), erros: r.erros });
        const mudancas = oQueMudou(atual, r.dados);
        await mudarCobranca(e, user, mudancas, () => sb(e, 'atend_cobranca_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: r.dados, updated_at: new Date().toISOString(), updated_by: user.id },
        }), { urgente: mudancas.length === 1 && r.dados.pausar_tudo === true && atual.pausar_tudo !== true });
        return res.status(200).json({ ok: true, config: r.dados });
      }

      /* AS REGRAS DO MÓDULO (aba Configuração): processos, prazos, envio e o que a
         lei diz de cada um. As contas ficam em api/_cobranca_regras.js. */
      case 'cobranca.regras': {
        const [r, hist] = await Promise.all([regrasDaCobranca(e), sb(e, 'atend_cobranca_regras_hist?select=quando,quem_nome,mudancas&order=quando.desc,id.desc&limit=200').catch(err => { console.error('[cobrança] ler o histórico:', err.message); return null; })]);
        return res.status(200).json({ ok: true, ...r, lei: LEI, conferido_em: CONFERIDO_EM, historico: hist });   // null: não deu para ler (a tela diz, em vez de "nenhuma mudança")
      }
      case 'cobranca.regras.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const linha = await sbUm(e, 'atend_cobranca_config?id=eq.1&select=dados'), atual = (linha && linha.dados) || {};
        const r = aplicarRegras(atual, { processos: body.processos && typeof body.processos === 'object' ? body.processos : null, envio: body.envio && typeof body.envio === 'object' ? body.envio : null });
        if (r.erros) return res.status(400).json({ ok: false, error: r.erros.join(' '), erros: r.erros });
        const mudancas = oQueMudou(atual, r.dados);
        await mudarCobranca(e, user, mudancas, () => sb(e, 'atend_cobranca_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: { dados: r.dados, updated_at: new Date().toISOString(), updated_by: user.id } }));
        return res.status(200).json({ ok: true, processos: processosDe(r.dados), mudancas });
      }

      /* QUEM ESTÁ NO PRAZO DE CADA PROCESSO. Só mostra: quem reduz, bloqueia e religa
         é a equipe, no IXC. Quando a situação muda lá, o cliente sai da lista. */
      case 'cobranca.processos':
        return res.status(200).json({ ok: true, ...(await processosDaCobranca(e)) });
      case 'cobranca.processo.marcar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const processo = String(body.processo || ''), contrato = String(body.contrato || ''), fatura = String(body.fatura || ''), cliente = String(body.cliente || '');
        if (!COB_PROCESSOS.includes(processo) || ![contrato, fatura, cliente].every(x => /^\d+$/.test(x))) return res.status(400).json({ ok: false, error: 'Escolha inválida.' });
        const qual = `atend_cobranca_andamentos?processo=eq.${processo}&contrato_ixc_id=eq.${contrato}&fatura_id=eq.${fatura}`;
        const tinha = await sbUm(e, `${qual}&select=feito_em,feito_por_nome`);
        await mudarCobranca(e, user, mudouNoProcesso({ processo, contrato, fatura }, tinha, !body.desfazer), () => (body.desfazer ? sb(e, qual, { method: 'DELETE', prefer: 'return=minimal' })
          : sb(e, 'atend_cobranca_andamentos?on_conflict=processo,contrato_ixc_id,fatura_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { processo, contrato_ixc_id: contrato, cliente_ixc_id: cliente, fatura_id: fatura, feito_em: new Date().toISOString(), feito_por: user.id, feito_por_nome: user.nome || null } })));
        return res.status(200).json({ ok: true });
      }

      case 'cobranca.optout': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const fone = normalizarFone(String(body.fone || ''));
        if (!fone) return res.status(400).json({ ok: false, error: 'fone obrigatório.' });
        const tinha = await sbUm(e, `atend_cobranca_optout?contato_fone=eq.${fone}&select=motivo,criado_em`);
        if (body.remover) {
          await mudarCobranca(e, user, mudouNoNaoPerturbe(fone, tinha, null), () => sb(e, `atend_cobranca_optout?contato_fone=eq.${fone}`, { method: 'DELETE', prefer: 'return=minimal' }));
          return res.status(200).json({ ok: true, removido: true });
        }
        const novo = {
          contato_fone: fone,
          cliente_ixc_id: body.cliente_ixc_id ? String(body.cliente_ixc_id) : null,
          motivo: body.motivo || null, criado_por: user.id,
        };
        await mudarCobranca(e, user, mudouNoNaoPerturbe(fone, tinha, novo), () => sb(e, 'atend_cobranca_optout?on_conflict=contato_fone', {
          method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: novo,
        }));
        return res.status(200).json({ ok: true });
      }

      case 'cobranca.envios.listar': {
        const desde = String(body.desde || '').trim();
        const filtro = desde ? `&enviado_em=gte.${encodeURIComponent(desde)}` : '';
        // De 1.000 em 1.000 (o máximo que o banco devolve por vez), sem o texto, que
        // a tela não usa, e sem as tentativas a números sem WhatsApp: estão em "Não perturbe".
        const limite = Math.min(Math.max(Number(body.limite) || 2000, 1), 6000), itens = [];
        for (let de = 0; de < limite; de += 1000) {
          const l = await sb(e, 'atend_cobranca_envios?select=id,fatura_id,etapa_id,etapa_nome,cliente_nome,cliente_ixc_id,contrato_ixc_id,contato_fone,canal,enviado_em,valor,status,erro,anexo_boleto,anexo_pix,anexo_erro'
            + `&status=neq.sem_whatsapp${filtro}&order=enviado_em.desc,id.desc&limit=${Math.min(1000, limite - de)}&offset=${de}`) || [];
          itens.push(...l);
          if (l.length < 1000) break;
        }
        // número sem WhatsApp: uma linha por telefone, com quantas vezes foi tentado
        const sem = await sb(e, `atend_cobranca_envios?select=id,fatura_id,etapa_id,etapa_nome,cliente_nome,cliente_ixc_id,contrato_ixc_id,contato_fone,canal,enviado_em,valor,status&status=eq.sem_whatsapp${filtro}&order=enviado_em.desc,id.desc&limit=1000`) || [], porFone = new Map();
        for (const x of sem) { const a = porFone.get(x.contato_fone); if (a) a.vezes++; else porFone.set(x.contato_fone, { ...x, vezes: 1 }); }
        return res.status(200).json({ ok: true, envios: itens, sem_whatsapp: [...porFone.values()] });
      }

      // toda a dívida vencida, por situação do cliente e idade (só totais)
      case 'cobranca.carteira':
        return res.status(200).json({ ok: true, ...(await sb(e, 'rpc/cobranca_carteira', { method: 'POST', body: {} })) });

      // até onde chegou cada cobrança: [texto, boleto, Pix], cada um enviado, entregue ou lido
      case 'cobranca.envios.entrega': {
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Number.isInteger))].slice(0, 300);
        const lotes = (l, n) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));
        const linhas = (await Promise.all(lotes(ids, 100).map(l => sb(e, `atend_cobranca_envios?id=in.(${l.join(',')})&select=id,wa_id,wa_boleto,wa_pix&limit=100`)))).flat().filter(Boolean);
        const was = [...new Set(linhas.flatMap(x => [x.wa_id, x.wa_boleto, x.wa_pix]).filter(Boolean))];
        const msgs = (await Promise.all(lotes(was, 80).map(l => sb(e, `atend_mensagens?wa_id=in.(${l.map(w => encodeURIComponent(`"${w}"`)).join(',')})&select=wa_id,status&limit=100`)))).flat().filter(Boolean);
        const st = new Map(msgs.map(m => [m.wa_id, m.status]));
        return res.status(200).json({ ok: true, entrega: Object.fromEntries(linhas.map(x => [x.id, [x.wa_id, x.wa_boleto, x.wa_pix].map(w => st.get(w) || null)])) });
      }

      // Entrega de uma cobrança já decidida pelo MoviOn
      case 'cobranca.enviar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const fone = normalizarFone(String(body.fone || ''));
        const texto = String(body.texto || '').trim();
        const faturaId = String(body.fatura_id || '').trim();
        const etapaId = String(body.etapa_id || '').trim();
        if (!fone || !texto || !faturaId || !etapaId) {
          return res.status(400).json({ ok: false, error: 'fone, texto, fatura_id e etapa_id são obrigatórios.' });
        }
        // Trava de duplicidade no servidor: o MoviOn pode estar aberto em duas
        // máquinas e a mesma linha ser clicada ao mesmo tempo.
        const jaFoi = await sbUm(e,
          `atend_cobranca_envios?fatura_id=eq.${encodeURIComponent(faturaId)}` +
          `&etapa_id=eq.${encodeURIComponent(etapaId)}&status=eq.enviado&select=id,enviado_em`);
        if (jaFoi && !body.forcar) {
          return res.status(200).json({ ok: true, duplicado: true, enviado_em: jaFoi.enviado_em });
        }
        const cliente = body.cliente_ixc_id ? String(body.cliente_ixc_id) : null;
        if (body.somente_registrar !== true) {
          const nao = await impedeEnvio(e, { fone, cliente });
          if (nao) return res.status(200).json({ ok: false, ...nao });
        }
        // A tela pode estar aberta desde cedo: quem pagou no caminho não é cobrado.
        // (registro do que já foi mandado por fora e reenvio pedido de propósito passam)
        if (body.somente_registrar !== true && body.forcar !== true && /^\d+$/.test(faturaId)) {
          let c;
          try { c = await conferirFatura(e, faturaId); }
          catch (err) {
            console.error('[cobranca] conferir a fatura:', err.message);
            return res.status(200).json({ ok: false, sem_conferencia: true, error: 'O IXC não respondeu, e sem ele não dá para saber se a fatura já foi paga. Nada foi enviado. Tente de novo em instantes.' });
          }
          if (!c.aberta) {
            const quando = c.em ? ` em ${c.em.split('-').reverse().join('/')}` : '';
            return res.status(200).json({ ok: false, fechada: true, motivo: c.motivo,
              error: c.motivo === 'paga' ? `Esta fatura já foi paga${quando}. Nada foi enviado.` : 'Esta fatura não está mais em aberto no IXC. Nada foi enviado.' });
          }
          if (cliente && c.cliente && c.cliente !== cliente) return res.status(200).json({ ok: false, outro_cliente: true, error: 'Esta fatura é de outro cliente no IXC. Atualize a tela. Nada foi enviado.' });
        }
        try {
          const r = await entregarCobranca(e, {
            fone, texto, faturaId, etapaId, etapaNome: body.etapa_nome,
            ixcId: body.cliente_ixc_id ? String(body.cliente_ixc_id) : null,
            contratoId: body.contrato_ixc_id != null ? String(body.contrato_ixc_id) : null,
            nome: String(body.cliente_nome || '').trim(),
            valor: body.valor, vencimento: body.vencimento, canal: body.canal,
            anexarBoleto: body.anexar_boleto === true, anexarPix: body.anexar_pix === true,
            somenteRegistrar: body.somente_registrar === true, userId: user.id,
            forcar: body.forcar === true, faixa: [1, 2, 3, 4].includes(Number(body.faixa)) ? Number(body.faixa) : null,
            // sem o boleto ou o Pix nada sai: a pessoa decide se manda só o texto
            esperarAnexo: true, soTexto: body.so_texto === true, anexoAte: inicioReq + 36e3, corte: inicioReq + COB_CORTE_MS,
          });
          if (r.semAnexo) {
            return res.status(200).json({ ok: false, sem_anexo: true, anexo_erro: r.anexoErro,
              error: `O IXC está demorando para dar ${[body.anexar_boleto === true && 'o boleto', body.anexar_pix === true && 'o Pix'].filter(Boolean).join(' e ')} desta fatura. Nada foi enviado.` });
          }
          return res.status(200).json({
            ok: true, conversa_id: r.conversaId, anexos: r.anexos,
            duplicado: r.duplicado === true,
            // o atendente precisa saber que o texto saiu mas o boleto não —
            // antes isto voltava como sucesso liso e ninguém ficava sabendo
            boleto: r.boleto ?? null, pix: r.pix ?? null, anexo_erro: r.anexoErro || null,
            incerto: r.incerto === true,       // o WhatsApp não respondeu a tempo: pode ter chegado
          });
        } catch (err) {
          return res.status(200).json({ ok: false, error: String(err.message).slice(0, 250) });
        }
      }

      // ---- cobrança inteligente: clientes com score, modos e textos ----
      case 'cobranca.clientes': {
        const [clientes, c, tratos, analises] = await Promise.all([
          sb(e, 'atend_cobranca_perfis?faixa=not.is.null&select=ixc_id,nome,fone,grupo,score,faixa,chance_3,chance_7,chance_15,atraso_tipico,freq_atraso,seq_em_dia,n_pagas,tendencia,fatores,valor_medio,vencido,meses,atualizado_em&order=ixc_id.asc&limit=1000'),
          sbUm(e, 'atend_cobranca_config?id=eq.1&select=previsao,previsao_em'),
          sb(e, 'atend_cobranca_clientes?select=cliente_ixc_id,modo,combinado_ate,obs,atualizado_em&limit=1000'),
          sb(e, 'atend_cobranca_analises?select=cliente_ixc_id,pular,ia,leitura,dias,vencida,dia_sugerido,analisado_em&limit=1000').catch(() => [])]);
        // retrato de quem não é mais cliente fica parado na data antiga: não aparece
        const ultimo = (clientes || []).reduce((m, x) => (x.atualizado_em > m ? x.atualizado_em : m), '');
        return res.status(200).json({ ok: true, clientes: (clientes || []).filter(x => Date.parse(ultimo) - Date.parse(x.atualizado_em) < 36e5), previsao: c && c.previsao, previsao_em: c && c.previsao_em, tratos: tratos || [], analises: analises || [], faixas: FAIXAS });
      }
      case 'cobranca.cliente.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const id = String(body.cliente_ixc_id || '').trim(); if (!/^\d+$/.test(id)) return res.status(400).json({ ok: false, error: 'cliente inválido.' });
        const modo = body.modo === '' || body.modo == null ? null : Number(body.modo), ate = String(body.combinado_ate || '').slice(0, 10) || null, obs = String(body.obs || '').trim().slice(0, 300) || null;
        if (modo !== null && ![0, 1, 2, 3, 4].includes(modo)) return res.status(400).json({ ok: false, error: 'modo inválido.' });
        if (ate && !/^\d{4}-\d{2}-\d{2}$/.test(ate)) return res.status(400).json({ ok: false, error: 'data inválida.' });
        if (ate && Date.parse(ate + 'T12:00:00Z') > Date.now() + 90 * 864e5) return res.status(400).json({ ok: false, error: 'A data combinada pode ser no máximo daqui a 90 dias.' });
        const [era, quem] = await Promise.all([sbUm(e, `atend_cobranca_clientes?cliente_ixc_id=eq.${id}&select=modo,combinado_ate,obs`), sbUm(e, `atend_cobranca_perfis?ixc_id=eq.${id}&select=nome`).catch(() => null)]);
        const novo = { cliente_ixc_id: id, modo, combinado_ate: ate, obs };
        await mudarCobranca(e, user, mudouNoCliente(era, novo, quem && quem.nome), () => sb(e, 'atend_cobranca_clientes?on_conflict=cliente_ixc_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: { ...novo, atualizado_em: new Date().toISOString(), atualizado_por: user.id } }));
        return res.status(200).json({ ok: true });
      }
      // a equipe conferiu: o telefone que também está em outro cadastro é deste cliente
      case 'cobranca.fone.confirmar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        const id = String(body.cliente_ixc_id || '').trim(); if (!/^\d+$/.test(id)) return res.status(400).json({ ok: false, error: 'cliente inválido.' });
        const [c, era] = await Promise.all([sbUm(e, `clientes?ixc_id=eq.${id}&select=nome,razao,nome_social,whatsapp,tel1&limit=1`), sbUm(e, `atend_cobranca_clientes?cliente_ixc_id=eq.${id}&select=fone_confirmado`)]);
        const fone = foneDaCobranca(c), fica = !body.desfazer;
        if (fica && !fone) return res.status(400).json({ ok: false, error: 'Este cliente está sem telefone no cadastro.' });
        const estava = !!(era && era.fone_confirmado) && variantesFone(era.fone_confirmado).includes(fone);
        await mudarCobranca(e, user, mudouNoFone(id, nomeCliente(c), estava, fica), () => sb(e, 'atend_cobranca_clientes?on_conflict=cliente_ixc_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: { cliente_ixc_id: id, fone_confirmado: fica ? fone : null, atualizado_em: new Date().toISOString(), atualizado_por: user.id } }));
        return res.status(200).json({ ok: true, confirmado: fica });
      }
      case 'cobranca.modos': {
        const [modos, textos, c] = await Promise.all([sb(e, 'atend_cobranca_modos?select=faixa,passos,intervalo_dias,max_mes,tom&order=faixa.asc'),
          sb(e, 'atend_cobranca_textos?status=neq.recusado&select=id,faixa,dias,situacao,texto,origem,status,criado_em&order=faixa.asc,dias.asc,id.asc&limit=1000'),
          sbUm(e, 'atend_cobranca_config?id=eq.1&select=previsao')]);
        return res.status(200).json({ ok: true, modos: modos || [], textos: textos || [], previsao: c && c.previsao, faixas: FAIXAS });
      }
      case 'cobranca.modo.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const faixa = Number(body.faixa), passos = (Array.isArray(body.passos) ? body.passos : []).map(p => ({ dias: Number(p && p.dias), boleto: (p && p.boleto) === true, pix: (p && p.pix) !== false })).sort((a, b) => a.dias - b.dias);
        if (![1, 2, 3, 4].includes(faixa)) return res.status(400).json({ ok: false, error: 'modo inválido.' });
        if (!passos.length || passos.length > 20 || passos.some(p => !Number.isInteger(p.dias) || p.dias < -15 || p.dias > 90) || new Set(passos.map(p => p.dias)).size !== passos.length)
          return res.status(400).json({ ok: false, error: 'Os avisos vão de 15 dias antes a 90 dias depois, no máximo 20, sem repetir o dia.' });
        if (passos.filter(p => p.dias < 0).length > 1) return res.status(400).json({ ok: false, error: 'Antes do vencimento, no máximo um lembrete. Tire um dos dias de antes.' });
        const intervalo = Math.min(Math.max(Math.round(Number(body.intervalo_dias)) || 1, 1), 15), max = Math.min(Math.max(Math.round(Number(body.max_mes)) || 6, 1), 20);
        const era = await sbUm(e, `atend_cobranca_modos?faixa=eq.${faixa}&select=passos,intervalo_dias,max_mes`), novo = { faixa, passos, intervalo_dias: intervalo, max_mes: max };
        await mudarCobranca(e, user, mudouNoModo(era, novo), () => sb(e, 'atend_cobranca_modos?on_conflict=faixa', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { ...novo, updated_at: new Date().toISOString(), updated_by: user.id } }));
        return res.status(200).json({ ok: true });
      }
      case 'cobranca.textos.criar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        try { return res.status(200).json({ ok: true, ...(await criarTextosDoModo(e, Number(body.faixa), user)) }); }
        catch (err) { return res.status(200).json({ ok: false, error: 'A IA não conseguiu agora: ' + String(err.message).slice(0, 160) }); }
      }
      // aprovar, recusar ou mudar textos (de um em um ou vários de uma vez)
      case 'cobranca.textos.salvar': {
        if (user.cobrancaSoVer) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver a Cobrança, sem alterar.' });
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const agora = new Date().toISOString(), quem = { decidido_em: agora, decidido_por: user.id };
        if (Array.isArray(body.ids)) {
          const ids = body.ids.map(Number).filter(Number.isInteger).slice(0, 200); if (!ids.length || !['aprovado', 'recusado', 'rascunho'].includes(body.status)) return res.status(400).json({ ok: false, error: 'escolha inválida.' });
          const eram = await sb(e, `atend_cobranca_textos?id=in.(${ids.join(',')})&select=id,faixa,dias,situacao,texto,status&order=id.asc`);
          await mudarCobranca(e, user, mudouNosTextos(eram, { status: body.status }), () => sb(e, `atend_cobranca_textos?id=in.(${ids.join(',')})`, { method: 'PATCH', prefer: 'return=minimal', body: { status: body.status, ...quem } }));
          return res.status(200).json({ ok: true, total: ids.length });
        }
        const texto = String(body.texto || '').trim(), faixa = Number(body.faixa), dias = Number(body.dias), situacao = body.situacao === 'bloqueado' ? 'bloqueado' : 'normal';
        if (![1, 2, 3, 4].includes(faixa) || !Number.isInteger(dias)) return res.status(400).json({ ok: false, error: 'aviso inválido.' });
        // texto escrito por pessoa: só o que faria a mensagem sair errada é barrado
        const erros = conferirTexto(texto.replace(/\s*—\s*MoviOn Internet\s*$/, ''), { dias, situacao }).filter(x => /campo que não existe|chave solta|sem o nome|sem o valor|curto|comprido|antes de vencer|antes do dia/.test(x));
        if (erros.length) return res.status(400).json({ ok: false, error: 'Este texto não pode ir assim: ' + erros.join(', ') + '.' });
        const linha = { faixa, dias, situacao, texto, origem: 'pessoa', status: 'aprovado', ...quem };
        const era = Number(body.id) ? await sbUm(e, `atend_cobranca_textos?id=eq.${Number(body.id)}&select=id,faixa,dias,situacao,texto,status`) : null;
        const r = await mudarCobranca(e, user, era ? mudouNosTextos([era], linha) : Number(body.id) ? [] : textoNovo(linha), () => (Number(body.id) ? sb(e, `atend_cobranca_textos?id=eq.${Number(body.id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: linha })
          : sb(e, 'atend_cobranca_textos', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { ...linha, criado_por: user.id } })));
        return res.status(200).json({ ok: true, texto: Array.isArray(r) ? r[0] : r });
      }

      // o que sairia nos próximos dias, sem enviar nada
      case 'cobranca.ensaio':
        return res.status(200).json({ ok: true, ...(await ensaioCobranca(e, { dias: body.dias, ajustes: body.ajustes })) });

      // dispara a cobrança automática sob demanda (ou pelo cron)
      case 'cobranca.auto.executar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const r = await cobrancaAutomatica(e, { forcar: true, desde: inicioReq });
        return res.status(200).json(r);
      }

      // Migração única do que já existe em localStorage
      case 'cobranca.importar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        let regua = 0, envios = 0;
        if (Array.isArray(body.regua) && body.regua.length) {
          const atual = await sb(e, 'atend_cobranca_regua?select=etapa_id&limit=1');
          if (!atual || !atual.length) {           // só importa se estiver vazia
            const novas = body.regua.map(x => ({
              etapa_id: String(x.etapa_id ?? x.id), dias: Number(x.dias) || 0,
              nome: String(x.nome || 'Etapa'), tpl: String(x.tpl || ''),
              cor: x.cor || null, ativo: x.ativo !== false, updated_by: user.id,
            }));
            await mudarCobranca(e, user, mudouNaRegua([], novas), () => sb(e, 'atend_cobranca_regua?on_conflict=etapa_id', {
              method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: novas,
            }));
            regua = body.regua.length;
          }
        }
        if (Array.isArray(body.log) && body.log.length) {
          for (const l of body.log.slice(0, 5000)) {
            try {
              await sb(e, 'atend_cobranca_envios', {
                method: 'POST', prefer: 'return=minimal',
                body: {
                  fatura_id: String(l.fatId), etapa_id: String(l.etapaId),
                  etapa_nome: l.etapaNome || null, cliente_nome: l.cliente || null,
                  canal: l.canal || 'whatsapp', status: 'enviado',
                  texto: l.texto || null, enviado_em: l.quando || new Date().toISOString(),
                  enviado_por: user.id,
                },
              });
              envios++;
            } catch { /* duplicado: já estava no banco */ }
          }
        }
        return res.status(200).json({ ok: true, regua, envios });
      }

      case 'campanha.filtros': {
        const bairros = await sb(e, 'rpc/camp_bairros', { method: 'POST', body: {} });
        return res.status(200).json({ ok: true, bairros: bairros || [] });
      }

      // prévia: quantos e quem, ANTES de enfileirar
      case 'campanha.previa': {
        const f = body.filtros || {};
        const alvos = await sb(e, 'rpc/camp_publico', {
          method: 'POST',
          body: { p_bairros: f.bairros || null, p_cidades: f.cidades || null, p_busca: f.busca || null },
        });
        const lista = alvos || [];
        // O operador escolhe o PRAZO; o sistema calcula o ritmo necessário e
        // diz se ele é seguro. Escolher segundos entre mensagens é abstrato —
        // "preciso avisar em 30 min" é a decisão real de quem está no aviso.
        const prazoMin = Math.max(5, Number(body.prazo_min) || 120);
        const total = lista.length;
        const ivNecessario = total ? Math.floor((prazoMin * 60) / total) : 0;
        const iv = Math.max(6, ivNecessario);
        const cabe = ivNecessario >= 6;
        const risco = ivNecessario >= 20 ? 'baixo'
                    : ivNecessario >= 12 ? 'medio'
                    : 'alto';
        return res.status(200).json({
          ok: true, total, amostra: lista.slice(0, 10),
          intervalo: iv, risco, cabe,
          // com ritmo no piso, quantos ficam de fora do prazo
          nao_cabem: cabe ? 0 : Math.max(0, total - Math.floor((prazoMin * 60) / 6)),
          minutos: Math.ceil(total * iv / 60),
        });
      }

      case 'campanha.criar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const texto = String(body.texto || '').trim();
        const nome = String(body.nome || '').trim() || 'Campanha';
        if (!texto) return res.status(400).json({ ok: false, error: 'Escreva a mensagem.' });

        const f = body.filtros || {};
        const alvos = await sb(e, 'rpc/camp_publico', {
          method: 'POST',
          body: { p_bairros: f.bairros || null, p_cidades: f.cidades || null, p_busca: f.busca || null },
        });
        if (!alvos || !alvos.length) {
          return res.status(400).json({ ok: false, error: 'Nenhum cliente com contrato ativo nos filtros escolhidos.' });
        }

        const nova = await sb(e, 'atend_campanhas', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: {
            nome, texto, filtros: f, total: alvos.length,
            midia_url: body.midia_base64 || null, midia_tipo: body.midia_tipo || null,
            midia_nome: body.midia_nome || null,
            intervalo_seg: Math.max(6, Number(body.intervalo_seg) || 25),
            // a notificação morre no prazo: nada atravessa para o dia seguinte
            expira_em: new Date(Date.now() + Math.max(5, Number(body.prazo_min) || 120) * 60000).toISOString(),
            limite_dia: 5000,
            janela_ini: body.janela_ini || '08:00', janela_fim: body.janela_fim || '20:00',
            dias_semana: Array.isArray(body.dias_semana) && body.dias_semana.length ? body.dias_semana : [1,2,3,4,5,6],
            status: body.enfileirar ? 'enfileirada' : 'rascunho',
            criado_por: user.id,
          },
        });
        const camp = Array.isArray(nova) ? nova[0] : nova;

        // grava os alvos em lotes: 600 linhas num POST só estoura o limite
        for (let i = 0; i < alvos.length; i += 400) {
          await sb(e, 'atend_campanha_alvos', {
            method: 'POST', prefer: 'return=minimal',
            body: alvos.slice(i, i + 400).map(a => ({
              campanha_id: camp.id, cliente_ixc_id: a.cliente_ixc_id,
              nome: a.nome, fone: a.fone, bairro: a.bairro,
            })),
          });
        }
        return res.status(200).json({ ok: true, campanha: camp, total: alvos.length });
      }

      case 'campanha.listar': {
        const itens = await sb(e, 'atend_campanhas?select=*&order=criado_em.desc&limit=50');
        return res.status(200).json({ ok: true, campanhas: itens || [] });
      }

      case 'campanha.detalhe': {
        // devolve até mil telefones de clientes; campanha é coisa de admin
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        const c = await sbUm(e, `atend_campanhas?id=eq.${id}&select=*`);
        const alvos = await sb(e, `atend_campanha_alvos?campanha_id=eq.${id}&select=*&order=id.asc&limit=1000`);
        return res.status(200).json({ ok: true, campanha: c, alvos: alvos || [] });
      }

      case 'campanha.status': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        const novo = String(body.status || '');
        if (!['enfileirada','pausada','cancelada'].includes(novo)) {
          return res.status(400).json({ ok: false, error: 'status inválido.' });
        }
        await sb(e, `atend_campanhas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal', body: { status: novo, erro: null },
        });
        return res.status(200).json({ ok: true });
      }

      case 'campanha.executar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const r = await processarCampanhas(e);
        return res.status(200).json(r);
      }

      case 'campanha.optout': {
        const fone = normalizarFone(String(body.fone || ''));
        if (!fone) return res.status(400).json({ ok: false, error: 'Telefone obrigatório.' });
        if (body.remover) {
          await sb(e, `atend_campanha_optout?fone=eq.${fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        } else {
          await sb(e, 'atend_campanha_optout?on_conflict=fone', {
            method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { fone, motivo: body.motivo || null },
          });
        }
        return res.status(200).json({ ok: true });
      }

      // atendente grava e envia áudio como nota de voz
      case 'mensagens.enviar_audio': {
        const id = Number(body.conversa_id);
        const bruto = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!id || !bruto) return res.status(400).json({ ok: false, error: 'conversa_id e áudio obrigatórios.' });

        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        const bytes = Buffer.from(bruto, 'base64');
        if (!bytes.length) return res.status(400).json({ ok: false, error: 'Áudio vazio ou corrompido.' });
        if (bytes.length > 16 * 1024 * 1024) {
          return res.status(400).json({ ok: false, error: 'Áudio acima de 16 MB — o WhatsApp não aceita.' });
        }

        // envia primeiro: se o WhatsApp recusar, não deixa arquivo órfão
        const env = await waEnviarAudio(e, c.contato_fone, bruto);

        let caminho = null;
        try {
          caminho = await guardarMidia(e, id, idDaEvolution(env) || `voz-${Date.now()}`, {
            base64: bruto, mimetype: body.mimetype || 'audio/ogg',
          });
        } catch (err) { console.error('[atendimento] storage audio:', err.message); }

        const seg = Number(body.duracao) || null;
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: {
            conversa_id: id, direcao: 'out', autor_id: user.id,
            conteudo: seg ? `🎤 Áudio (${seg}s)` : '🎤 Áudio',
            tipo: 'audio', midia_url: caminho,
            wa_id: idDaEvolution(env), status: 'enviado',
          },
        });

        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            ultima_msg: 'Você: 🎤 Áudio', ultima_msg_em: new Date().toISOString(),
            bot_ativo: false,
            atendente_id: c.atendente_id || user.id,
            setor: c.setor || user.setor || null,
            assumido_em: c.assumido_em || new Date().toISOString(),
            assumido_por: c.assumido_por || user.id,
            coluna: (c.coluna === 'novos' || c.coluna === 'fila') ? 'atendimento' : c.coluna,
            nao_lidas: 0, updated_by: user.id,
          },
        });
        return res.status(200).json({ ok: true });
      }

      // ===== PARABÉNS DE ANIVERSÁRIO =====
      case 'aniversario.obter': {
        const c = await sbUm(e, 'atend_aniversario_config?id=eq.1&select=dados').catch(() => null);
        const cfg = (c && c.dados) || {};
        const { hoje, lista } = await aniversariantesDeHoje(e, cfg.fuso).catch(() => ({ hoje: null, lista: [] }));
        // quem já recebeu hoje, para a tela não prometer um envio que já saiu
        let jaHoje = [];
        if (hoje) {
          jaHoje = await sb(e,
            `atend_aniversario_envios?ano=eq.${hoje.ano}&select=cliente_ixc_id,status,erro,enviado_em&limit=500`
          ).catch(() => []);
        }
        const porCliente = new Map((jaHoje || []).map(x => [String(x.cliente_ixc_id), x]));
        const ultimos = await sb(e,
          'atend_aniversario_envios?select=id,nome,fone,status,erro,enviado_em,criado_em' +
          '&order=criado_em.desc&limit=40').catch(() => []);
        return res.status(200).json({
          ok: true,
          config: cfg,
          padrao: { texto: ANIV_TEXTO_PADRAO, hora: '09:00' },
          hoje: lista.map(x => ({
            nome: x.nome, fone: x.fone || null, ixc_id: x.ixc_id,
            envio: porCliente.get(x.ixc_id) || null,
          })),
          ultimos: ultimos || [],
        });
      }

      case 'aniversario.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const d = body.config && typeof body.config === 'object' ? body.config : null;
        if (!d) return res.status(400).json({ ok: false, error: 'config inválida.' });
        if (d.hora && !/^\d{2}:\d{2}$/.test(String(d.hora))) {
          return res.status(400).json({ ok: false, error: 'Hora inválida. Use HH:MM.' });
        }
        /* TEXTO EM BRANCO NÃO É ERRO — É O PADRÃO

           A tela diz, com essas palavras: "Em branco, vale o texto padrão".
           O envio faz exatamente isso (`cfg.texto || ANIV_TEXTO_PADRAO`).
           Só esta guarda discordava, e recusava o salvamento com "Escreva a
           mensagem antes de ligar o envio".

           O resultado estava na base: atend_aniversario_config com `{}` e
           atend_aniversario_envios VAZIA. Quem seguiu a instrução da tela,
           marcou "ligado" e clicou em Salvar levou um erro, e o recurso
           nunca chegou a funcionar.

           Em vez de recusar, grava o padrão — assim a tela passa a mostrar o
           texto que vai sair de verdade, em vez de um campo vazio que o
           operador não sabe o que significa. */
        const cfgAniv = Object.assign({}, d, {
          texto: String(d.texto || '').trim() || ANIV_TEXTO_PADRAO,
          hora: String(d.hora || '09:00').slice(0, 5),
          ativo: d.ativo === true,
        });
        await sb(e, 'atend_aniversario_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: cfgAniv, updated_at: new Date().toISOString(), updated_by: user.id },
        });
        return res.status(200).json({ ok: true, config: cfgAniv });
      }


      // ===== LEMBRETE DE CONTAS A PAGAR =====
      // Só administrador: a lista de contas a pagar da empresa não é assunto
      // de quem está no atendimento.
      case 'financeiro.obter': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (!user.financeiro) return res.status(403).json({ ok: false, error: 'Seu usuário não tem acesso ao financeiro.' });
        const cfg = await finCfg(e);
        const agora = partesNoFuso(new Date(), cfg.fuso);
        const dias = Math.max(0, Number(cfg.dias) || FIN_DIAS_PADRAO);
        const dados = await contasAPagar(e, { hojeISO: agora.iso, dias });
        const envios = await sb(e,
          'atend_financeiro_envios?select=dia,destino,status,erro,manual,vencidas,vencidas_valor,enviado_em,criado_em'
          + '&order=criado_em.desc&limit=20').catch(() => []);
        // Na primeira abertura não há para quem mandar. O número existe: está
        // no resumo mensal da Governança, ligado desde julho e que nenhuma
        // rotina envia. Vai como SUGESTÃO — aparece no campo, mas só passa a
        // valer quando o dono conferir e salvar.
        let sugestao = [];
        if (!cfg.destinatarios.length) {
          const w = await sbUm(e, 'sf_config_whatsapp_mensal?select=destinatarios&limit=1').catch(() => null);
          sugestao = ((w && w.destinatarios) || [])
            .map(x => normalizarFone(typeof x === 'string' ? x : (x && x.telefone) || ''))
            .filter(f => f && f.length >= 12);
        }
        const movimentos = await sb(e,
          'atend_financeiro_eventos?select=id,evento,parcial,descricao,valor,conta,autor_email,'
          + 'ocorrido_em,status,erro&order=ocorrido_em.desc&limit=8').catch(() => []);
        let frotaPrevia = null;
        if (cfg.frota_ativo !== false) {
          const fl = await frotaPendencias(e, agora.iso).catch(() => null);
          if (fl) frotaPrevia = fl.length ? frotaTexto(fl, agora) : '🚗 *Frota*\n\n✅ Nada vencido nem perto de vencer hoje. Nesses dias a mensagem da frota não sai.';
        }
        return res.status(200).json({
          ok: true, config: cfg, hoje: agora.iso, sugestao, frota_previa: frotaPrevia,
          movimentos: (movimentos || []).map(m => ({ ...m, descricao: finDescricaoEvento(m) })),
          previa: finTexto(dados, { hojeISO: agora.iso, semana: agora.semana, dias, maxItens: cfg.max_itens }),
          resumo: {
            vencidas: dados.vencidas.length, vencidas_valor: dados.total.vencidas,
            vence_hoje: dados.hoje.length, hoje_valor: dados.total.hoje,
            proximas: dados.proximas.length, proximas_valor: dados.total.proximas,
            ate: dados.limite,
          },
          envios: envios || [],
        });
      }

      case 'financeiro.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (!user.financeiro) return res.status(403).json({ ok: false, error: 'Seu usuário não tem acesso ao financeiro.' });
        if (!user.financeiroEditar) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver o financeiro, sem alterar.' });
        const d = body.config && typeof body.config === 'object' ? body.config : null;
        if (!d) return res.status(400).json({ ok: false, error: 'config inválida.' });
        if (d.hora && !/^\d{2}:\d{2}$/.test(String(d.hora))) {
          return res.status(400).json({ ok: false, error: 'Hora inválida. Use HH:MM.' });
        }
        const fones = (Array.isArray(d.destinatarios) ? d.destinatarios : [])
          .map(x => normalizarFone(typeof x === 'string' ? x : (x && x.telefone) || ''))
          .filter(Boolean);
        // ligar sem para quem enviar é o jeito silencioso de não enviar nada
        if (d.ativo === true && !fones.length) {
          return res.status(400).json({ ok: false, error: 'Informe ao menos um WhatsApp antes de ligar o lembrete.' });
        }
        const curto = fones.find(f => f.length < 12);
        if (curto) return res.status(400).json({ ok: false, error: `Número incompleto: ${curto}. Use DDD + número.` });

        if (d.eventos_ativo === true && !fones.length) {
          return res.status(400).json({ ok: false, error: 'Informe ao menos um WhatsApp antes de ligar o aviso de movimento.' });
        }
        const limpo = Object.assign(finCfgPadrao(), d, {
          eventos_ativo: d.eventos_ativo === true,
          frota_ativo: d.frota_ativo !== false,
          destinatarios: [...new Set(fones)],
          dias: Math.min(90, Math.max(0, Number(d.dias) || FIN_DIAS_PADRAO)),
          // 0 é uma escolha válida: só as faixas, sem nomear título nenhum
          max_itens: Number.isFinite(Number(d.max_itens))
            ? Math.min(10, Math.max(0, Math.floor(Number(d.max_itens)))) : FIN_MAX_ITENS,
        });
        await sb(e, 'atend_financeiro_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: limpo, updated_at: new Date().toISOString(), updated_by: user.id },
        });
        return res.status(200).json({ ok: true, config: limpo });
      }

      case 'financeiro.enviar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (!user.financeiro) return res.status(403).json({ ok: false, error: 'Seu usuário não tem acesso ao financeiro.' });
        if (!user.financeiroEditar) return res.status(403).json({ ok: false, error: 'Seu usuário só pode ver o financeiro, sem alterar.' });
        const r = await avisarContasAPagar(e, { forcar: true });
        if (r.contas === 'sem destinatário') {
          return res.status(400).json({ ok: false, error: 'Nenhum WhatsApp configurado.' });
        }
        // a frota vai junto (se houver o que avisar e ainda não tiver saído hoje)
        const frota = await avisarFrota(e, { forcar: true }).catch(err => ({ frota: 'erro', erro: err.message }));
        return res.status(200).json({ ok: true, ...r, frota });
      }

      // ===== PARÂMETROS DO ATENDIMENTO =====
      case 'atendconfig.obter': {
        const c = await sbUm(e, 'atend_config?id=eq.1&select=dados');
        return res.status(200).json({ ok: true, config: (c && c.dados) || {} });
      }

      case 'atendconfig.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const d = body.config && typeof body.config === 'object' ? body.config : null;
        if (!d) return res.status(400).json({ ok: false, error: 'config inválida.' });
        // soma ao que já existe: cada tela salva só as chaves dela. Substituir
        // o JSON inteiro fazia "Salvar tempos" apagar o que outra tela guardou
        const atual = await sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null);
        await sb(e, 'atend_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: { ...((atual && atual.dados) || {}), ...d }, updated_at: new Date().toISOString(), updated_by: user.id },
        });
        return res.status(200).json({ ok: true });
      }

      // Aviso de pagamento confirmado — tabela própria (atend_pagamento_config),
      // fora de atend_config: aquele save acima SUBSTITUI o JSON inteiro, e
      // salvar "Tempos do atendimento" apagaria estas chaves em silêncio se
      // elas morassem lá.
      // ---- Horário de funcionamento (tabela própria, ver a migração) ----
      case 'horario.config.obter': {
        const c = await sbUm(e, 'atend_horario_config?id=eq.1&select=dados');
        const dados = (c && c.dados) || {};
        return res.status(200).json({
          ok: true, config: dados,
          padrao: { texto: TEXTO_FORA_HORARIO, texto_intervalo: TEXTO_INTERVALO, fuso: FUSO_PADRAO },
          agora: horarioSituacao(dados, new Date()),
        });
      }

      case 'horario.config.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const dh = body.config && typeof body.config === 'object' ? body.config : null;
        if (!dh) return res.status(400).json({ ok: false, error: 'config inválida.' });
        // valida a grade aqui também: horário quebrado salvo em silêncio vira
        // "fechado o dia inteiro" sem ninguém entender por quê
        for (const [semana, faixas] of Object.entries(dh.dias || {})) {
          for (const f of (Array.isArray(faixas) ? faixas : [])) {
            const ini = hmParaMin(f.de), fim = hmParaMin(f.ate);
            if (ini == null || fim == null) {
              return res.status(400).json({ ok: false, error: `Horário inválido em ${DIAS_NOME[semana] || semana}: use HH:MM.` });
            }
            if (fim <= ini) {
              return res.status(400).json({ ok: false, error: `Em ${DIAS_NOME[semana] || semana}, o fim (${f.ate}) precisa ser depois do início (${f.de}).` });
            }
          }
        }
        await sb(e, 'atend_horario_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: dh, updated_at: new Date().toISOString(), updated_by: user.id },
        });
        return res.status(200).json({ ok: true, agora: horarioSituacao(dh, new Date()) });
      }

      case 'pagamento.config.obter': {
        const c = await sbUm(e, 'atend_pagamento_config?id=eq.1&select=dados');
        return res.status(200).json({ ok: true, config: (c && c.dados) || {} });
      }

      case 'pagamento.config.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const dp = body.config && typeof body.config === 'object' ? body.config : null;
        if (!dp) return res.status(400).json({ ok: false, error: 'config inválida.' });
        await sb(e, 'atend_pagamento_config?id=eq.1', {
          method: 'PATCH', prefer: 'return=minimal',
          body: { dados: dp, updated_at: new Date().toISOString(), updated_by: user.id },
        });
        return res.status(200).json({ ok: true });
      }

      // atendente marca manualmente que está esperando o cliente
      case 'conversas.aguardar': {
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório.' });
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            coluna: 'aguardando', bot_ativo: false,
            aguardando_desde: new Date().toISOString(),
            aviso_inatividade_em: null, updated_by: user.id,
          },
        });
        return res.status(200).json({ ok: true });
      }

      // ===== EQUIPE E SETORES =====
      case 'equipe.listar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const pessoas = await sb(e,
          'perfis?atendimento=is.true&select=id,nome,email,perfil,atend_setor,atend_setores,atend_admin,'
          + 'atend_pode_editar,atend_pode_apagar,atend_so_proprias,modulos,movifiber,roteadores&order=nome.asc');
        const setores = await sb(e, 'atend_setores?select=*&order=nome.asc');
        // quantas conversas abertas cada setor tem: ajuda a decidir a lotação
        const carga = await sb(e,
          'atend_conversas?deleted_at=is.null&coluna=in.(novos,fila,atendimento,aguardando)&select=setor');
        const porSetor = {};
        (carga || []).forEach(c => { const k = c.setor || '(sem setor)'; porSetor[k] = (porSetor[k] || 0) + 1; });
        const lista = (pessoas || []).map(({ modulos, movifiber, roteadores, ...pe }) =>
          ({ ...pe, pode_editar_conta: podeEditarConta(user, { ...pe, modulos, movifiber, roteadores }) }));
        return res.status(200).json({ ok: true, pessoas: lista, setores: setores || [], carga: porSetor });
      }

      /* Novo usuário do MoviTalk (administrador do atendimento). O login é criado
         pelo servidor (Auth do Supabase, como o cadastro de técnico): não mexe
         na sessão de quem cria. O perfil sai SÓ com o MoviTalk, escrito aqui e
         conferido: perfil 'user' (as leituras do cadastro de clientes, contratos
         e financeiro pedem admin/operador/visualizador) e nenhuma tela do MoviOne
         — modulos [] de verdade: o gatilho do banco cria a linha com modulos
         nulo, e nulo libera TODAS as telas. Se o perfil não conferir, o login é
         desfeito. Perfil, admin e telas do pedido são ignorados. A senha só
         passa por aqui a caminho do Auth: não é guardada nem volta na resposta. */
      case 'equipe.criar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const nome = String(body.nome || '').trim().replace(/\s+/g, ' ');
        const email = String(body.email || '').trim().toLowerCase();
        const senha = typeof body.senha === 'string' ? body.senha : '';
        if (!nomeContaValido(nome)) return res.status(400).json({ ok: false, error: 'Informe o nome (de 2 a 80 letras, sem < > " ` \\).' });
        if (!emailContaValido(email)) return res.status(400).json({ ok: false, error: 'E-mail inválido.' });
        if (senha.length < 8 || senha.length > 72) return res.status(400).json({ ok: false, error: 'A senha precisa ter de 8 a 72 caracteres.' });
        let setor = null;
        if (body.setor) {
          const nomes = ((await sb(e, 'atend_setores?select=nome')) || []).map(x => x.nome);
          setor = nomes.find(n => n === String(body.setor)) || null;
          if (!setor) return res.status(400).json({ ok: false, error: 'Esse setor não existe.' });
        }
        // e-mail de alguém que já existe: no MoviTalk, avisa; só no MoviOne, oferece liberar
        const ja = await sbUm(e, `perfis?email=eq.${encodeURIComponent(email)}&select=id,nome,atendimento`);
        if (ja) {
          if (ja.atendimento) return res.status(409).json({ ok: false, error: `${ja.nome || email} já está na equipe do MoviTalk.` });
          return res.status(409).json({ ok: false, error: `Este e-mail já é de um usuário do MoviOne (${ja.nome || email}).`,
            existente: { id: ja.id, nome: ja.nome || email } });
        }
        const hAuth = { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' };
        let novoId = null;
        try {
          const ru = await fetch(`${e.SUPA_URL}/auth/v1/admin/users`, {
            method: 'POST', headers: hAuth,
            body: JSON.stringify({ email, password: senha, email_confirm: true, user_metadata: { nome } }),
          });
          const du = await ru.json().catch(() => ({}));
          if (!ru.ok) {
            const msg = String(du.msg || du.message || du.error_description || du.error || '');
            if (/already|exist|registered|duplicate/i.test(msg)) return res.status(409).json({ ok: false, error: 'Este e-mail já está em uso por outra conta.' });
            if (/password|weak|senha/i.test(msg)) return res.status(400).json({ ok: false, error: 'O sistema de login recusou essa senha. Use uma mais forte, com letras e números.' });
            return res.status(502).json({ ok: false, error: `Não consegui criar o login (HTTP ${ru.status}).` });
          }
          novoId = du.id || (du.user && du.user.id) || null;
        } catch (err) {
          return res.status(502).json({ ok: false, error: 'Não consegui falar com o sistema de login. Tente de novo.' });
        }
        if (!/^[0-9a-f-]{36}$/i.test(String(novoId || ''))) return res.status(502).json({ ok: false, error: 'O login foi criado sem identificação. Avise o suporte.' });
        const linha = { id: novoId, nome, email, perfil: 'user', atendimento: true, atend_setor: setor, atend_setores: setor ? [setor] : [], atend_admin: false,
          atend_so_proprias: body.so_proprias === true, atend_pode_editar: false, atend_pode_apagar: false, modulos: [], modulos_ver: [] };
        let conferido = false;
        try {
          await sb(e, 'perfis?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: linha });
          const p = await sbUm(e, `perfis?id=eq.${novoId}&select=perfil,atendimento,atend_admin,atend_setor,modulos,modulos_ver`);
          conferido = !!p && p.perfil === 'user' && p.atendimento === true && p.atend_admin === false && (p.atend_setor || null) === setor
            && Array.isArray(p.modulos) && p.modulos.length === 0 && Array.isArray(p.modulos_ver) && p.modulos_ver.length === 0;
        } catch { conferido = false; }
        if (!conferido) {
          // login sem o perfil certo não pode ficar no ar (com modulos nulo ele abriria o MoviOne inteiro)
          let desfeito = false;
          try { const rd = await fetch(`${e.SUPA_URL}/auth/v1/admin/users/${novoId}`, { method: 'DELETE', headers: hAuth }); desfeito = rd.ok; } catch { desfeito = false; }
          return res.status(502).json({ ok: false, error: desfeito
            ? 'Não consegui preparar o acesso e o login foi desfeito. Tente de novo.'
            : `Não consegui preparar o acesso nem desfazer o login de ${email}. Peça a um administrador do MoviOne para excluir esse usuário.` });
        }
        return res.status(200).json({ ok: true, pessoa: { id: novoId, nome, email, atend_setor: setor, atend_so_proprias: linha.atend_so_proprias } });
      }

      /* Editar nome, e-mail e senha de quem atende (Equipe e setores › Editar).
         Quem pode: podeEditarConta (acima). Só o que mudou vai para o login (Auth
         do Supabase, pelo servidor), depois para o cadastro. Senha em branco não
         muda nada; a nova não volta na resposta e vale no próximo login (o login
         do Supabase pode encerrar as sessões abertas da pessoa). */
      case 'equipe.editar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const alvo = String(body.id || '').trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(alvo)) {
          return res.status(400).json({ ok: false, error: 'id obrigatório.' });
        }
        const p = await sbUm(e, `perfis?id=eq.${alvo}&select=id,nome,email,perfil,modulos,movifiber,roteadores`);
        if (!p) return res.status(404).json({ ok: false, error: 'Pessoa não encontrada.' });
        if (!podeEditarConta(user, p)) {
          return res.status(403).json({ ok: false, error:
            'Esta pessoa também usa o MoviOne: nome, e-mail e senha dela se mudam no MoviOne › Usuários, por um administrador de lá.' });
        }
        const mudar = {};
        // só o que mudou é conferido: um nome antigo (do MoviOne) com aspas não impede trocar só a senha
        if ('nome' in body) {
          const nome = String(body.nome || '').trim().replace(/\s+/g, ' ');
          if (nome !== (p.nome || '')) {
            if (!nomeContaValido(nome)) return res.status(400).json({ ok: false, error: 'Informe o nome (de 2 a 80 letras, sem < > " ` \\).' });
            mudar.nome = nome;
          }
        }
        if ('email' in body) {
          const email = String(body.email || '').trim().toLowerCase();
          if (email !== String(p.email || '').toLowerCase()) {
            if (!emailContaValido(email)) return res.status(400).json({ ok: false, error: 'E-mail inválido.' });
            mudar.email = email;
          }
        }
        if (typeof body.senha === 'string' && body.senha !== '') {
          if (body.senha.length < 8 || body.senha.length > 72) return res.status(400).json({ ok: false, error: 'A senha precisa ter de 8 a 72 caracteres.' });
          mudar.senha = body.senha;
        }
        if (!Object.keys(mudar).length) return res.status(400).json({ ok: false, error: 'Nada mudou.' });
        if (mudar.email) {
          const outro = await sbUm(e, `perfis?email=eq.${encodeURIComponent(mudar.email)}&id=neq.${alvo}&select=id`);
          if (outro) return res.status(409).json({ ok: false, error: 'Já existe outro usuário com este e-mail.' });
        }
        // 1) login: só o que mudou (nunca uma senha vazia)
        const corpoAuth = {};
        if (mudar.email) { corpoAuth.email = mudar.email; corpoAuth.email_confirm = true; }
        if (mudar.senha) corpoAuth.password = mudar.senha;
        if (mudar.nome) corpoAuth.user_metadata = { nome: mudar.nome };
        try {
          const ru = await fetch(`${e.SUPA_URL}/auth/v1/admin/users/${alvo}`, {
            method: 'PUT', headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(corpoAuth),
          });
          if (!ru.ok) {
            const du = await ru.json().catch(() => ({}));
            // o código do erro decide; o texto só quando não vier código (versões antigas do login)
            const cod = String(du.error_code || '');
            const msg = String(du.msg || du.message || du.error_description || du.error || '');
            if (cod === 'email_exists' || (!cod && /already|registered|duplicate/i.test(msg))) return res.status(409).json({ ok: false, error: 'Já existe outra conta com este e-mail.' });
            if (cod === 'same_password' || (!cod && /different from the old/i.test(msg))) return res.status(400).json({ ok: false, error: 'A senha nova é igual à atual.' });
            if (cod === 'weak_password' || (!cod && /password|weak/i.test(msg))) return res.status(400).json({ ok: false, error: 'O sistema de login recusou essa senha. Use uma mais forte, com letras e números.' });
            return res.status(502).json({ ok: false, error: `Não consegui atualizar o login (HTTP ${ru.status}).` });
          }
        } catch (err) {
          return res.status(502).json({ ok: false, error: 'Não consegui falar com o sistema de login. Tente de novo.' });
        }
        // 2) cadastro
        const pp = {};
        if (mudar.nome) pp.nome = mudar.nome;
        if (mudar.email) pp.email = mudar.email;
        if (Object.keys(pp).length) {
          try { await sb(e, `perfis?id=eq.${alvo}`, { method: 'PATCH', prefer: 'return=minimal', body: pp }); }
          catch { return res.status(502).json({ ok: false, error: 'O login foi atualizado, mas o cadastro não. Tente salvar de novo.' }); }
        }
        return res.status(200).json({ ok: true, pessoa: { id: alvo, nome: mudar.nome || p.nome, email: mudar.email || p.email },
          mudou: Object.keys(mudar) });
      }

      case 'equipe.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const alvo = String(body.id || '').trim();
        // vai direto no filtro do PATCH: só um uuid de verdade entra
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(alvo)) {
          return res.status(400).json({ ok: false, error: 'id obrigatório.' });
        }

        const patch = {};
        if ('setor' in body) patch.atend_setor = body.setor || null;   // null = vê todos
        // vários setores: só os que existem, sem repetir, na ordem da tela; o
        // primeiro vira o principal (o gatilho do banco mantém as duas colunas juntas)
        if ('setores' in body) {
          if (!Array.isArray(body.setores)) return res.status(400).json({ ok: false, error: 'setores deve ser uma lista.' });
          const existem = new Set(((await sb(e, 'atend_setores?select=nome')) || []).map(x => x.nome));
          const lista = [...new Set(body.setores.map(x => String(x || '').trim()).filter(Boolean))];
          const falta = lista.find(x => !existem.has(x));
          if (falta) return res.status(400).json({ ok: false, error: `Setor "${falta}" não existe.` });
          patch.atend_setores = lista;
          // o principal (padrão ao abrir atendimento) não muda só porque ganhou
          // outro setor: fica o atual se continuar marcado; senão, o primeiro
          const atualP = await sbUm(e, `perfis?id=eq.${alvo}&select=atend_setor`);
          patch.atend_setor = (atualP && atualP.atend_setor && lista.includes(atualP.atend_setor)) ? atualP.atend_setor : (lista[0] || null);
        }
        if ('admin' in body) patch.atend_admin = !!body.admin;
        if ('atendimento' in body) patch.atendimento = !!body.atendimento;
        if ('pode_editar' in body) patch.atend_pode_editar = !!body.pode_editar;
        if ('pode_apagar' in body) patch.atend_pode_apagar = !!body.pode_apagar;
        if ('so_proprias' in body) patch.atend_so_proprias = !!body.so_proprias;
        if (!Object.keys(patch).length) return res.status(400).json({ ok: false, error: 'Nada a alterar.' });

        // Não deixa o último admin se rebaixar: sem admin ninguém consegue
        // mais definir setor de ninguém, e a recuperação só via banco.
        if (patch.atend_admin === false || patch.atendimento === false) {
          const admins = await sb(e, 'perfis?atendimento=is.true&atend_admin=is.true&select=id');
          const lista = (admins || []).map(x => x.id);
          if (lista.length <= 1 && lista.includes(alvo)) {
            return res.status(400).json({ ok: false, error: 'Este é o último administrador do atendimento.' });
          }
        }
        await sb(e, `perfis?id=eq.${alvo}`, { method: 'PATCH', prefer: 'return=minimal', body: patch });
        return res.status(200).json({ ok: true });
      }

      case 'setores.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (body.remover) {
          const nome = String(body.remover);
          // conversa órfã fica invisível para todos exceto admin — antes de
          // apagar, devolve para "sem setor", que a fila geral enxerga
          await sb(e, `atend_conversas?setor=eq.${encodeURIComponent(nome)}`,
            { method: 'PATCH', prefer: 'return=minimal', body: { setor: null } });
          // sai da lista de setores de cada pessoa (o principal é refeito pelo gatilho do banco)
          const pessoas = (await sb(e, 'perfis?select=id,atend_setor,atend_setores')) || [];
          for (const pe of pessoas) {
            const lista = Array.isArray(pe.atend_setores) ? pe.atend_setores : [];
            if (!lista.includes(nome) && pe.atend_setor !== nome) continue;
            await sb(e, `perfis?id=eq.${encodeURIComponent(pe.id)}`, { method: 'PATCH', prefer: 'return=minimal',
              body: { atend_setores: lista.filter(x => x !== nome), atend_setor: pe.atend_setor === nome ? null : pe.atend_setor } });
          }
          await sb(e, `atend_setores?nome=eq.${encodeURIComponent(nome)}`,
            { method: 'DELETE', prefer: 'return=minimal' });
          return res.status(200).json({ ok: true, removido: nome });
        }
        const nome = String(body.nome || '').trim();
        if (!nome) return res.status(400).json({ ok: false, error: 'Nome do setor obrigatório.' });
        // só liga/desliga "interno" de um setor que já existe: não mexe na cor
        if ('interno' in body && !('cor' in body)) {
          await sb(e, `atend_setores?nome=eq.${encodeURIComponent(nome)}`, {
            method: 'PATCH', prefer: 'return=minimal', body: { interno: !!body.interno },
          });
          return res.status(200).json({ ok: true });
        }
        await sb(e, 'atend_setores?on_conflict=nome', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: { nome, cor: body.cor || '#3b82f6', ...('interno' in body ? { interno: !!body.interno } : {}) },
        });
        return res.status(200).json({ ok: true });
      }

      // ===== RELATÓRIOS =====
      // Agregação vem do banco: calcular no navegador limitaria o relatório às
      // conversas carregadas na tela, e o número ficaria errado justamente
      // quando o volume crescesse.
      case 'relatorio.painel': {
        const de = String(body.de || '').slice(0, 10);
        const ate = String(body.ate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
          return res.status(400).json({ ok: false, error: 'Período inválido.' });
        }
        const arg = { p_de: de, p_ate: ate };
        const chamarRpc = fn => sb(e, 'rpc/' + fn, { method: 'POST', body: arg })
          .catch(err => { console.error('[relatorio]', fn, err.message); return null; });

        // em paralelo: seis consultas em série deixariam a tela lenta
        const [resumo, porDia, atendentes, setores, horarios, bot] = await Promise.all([
          chamarRpc('rel_resumo'), chamarRpc('rel_por_dia'), chamarRpc('rel_atendentes'),
          chamarRpc('rel_setores'), chamarRpc('rel_horarios'), chamarRpc('rel_bot'),
        ]);
        return res.status(200).json({
          ok: true, periodo: { de, ate },
          resumo: (resumo && resumo[0]) || null,
          por_dia: porDia || [], atendentes: atendentes || [],
          setores: setores || [], horarios: horarios || [], bot: bot || [],
        });
      }

      // exportação em CSV para quem quer cruzar no Excel
      case 'relatorio.exportar': {
        const de = String(body.de || '').slice(0, 10);
        const ate = String(body.ate || '').slice(0, 10);
        const linhas = await sb(e,
          `atend_conversas?deleted_at=is.null&created_at=gte.${de}&created_at=lt.${ate}${user.soProprias ? filtroSetor(user) : ''}` +
          `&select=id,contato_nome,contato_fone,setor,coluna,rating,created_at,fila_desde,assumido_em,ultima_msg_em` +
          `&order=created_at.desc&limit=5000`);
        return res.status(200).json({ ok: true, linhas: linhas || [] });
      }

      // ===== AVISO AVULSO =====
      // Cobrança manual, aviso de agendamento, recado pontual: o atendente
      // manda UMA mensagem e pronto. Antes disso só existia "Novo atendimento",
      // que abre a conversa em "Em atendimento", assumida, no quadro da equipe
      // — e ao finalizar ainda pedia nota. Para quem manda vinte avisos por dia
      // isso enchia o painel de atendimentos que nunca existiram.
      //
      // A regra é a mesma da confirmação de pagamento e da régua de cobrança:
      // a conversa nasce (ou continua) em REPOUSO. Nada de coluna, nada de bot,
      // nada de pesquisa. Se o cliente responder, o webhook reabre em "Novos"
      // com o bot ativo — é aí que o atendimento de verdade começa.
      case 'aviso.enviar': {
        const foneBruto = normalizarFone(body.fone);
        const texto = String(body.texto || '').trim();
        if (!foneBruto || foneBruto.length < 12) {
          return res.status(400).json({ ok: false, error: 'Telefone inválido. Use DDD + número.' });
        }
        if (!texto) return res.status(400).json({ ok: false, error: 'Escreva a mensagem do aviso.' });
        const ixcId = String(body.cliente_ixc_id || '').trim() || null;
        // SEM trava de setor aqui, de propósito. Mandar um aviso não é LER o
        // cadastro de ninguém: é enviar um texto que o próprio atendente
        // escreveu. A conversa nasce no setor dele e, se já existir uma, ela
        // não muda de dono nem de coluna — a mensagem aparece na thread, à
        // vista de quem estiver atendendo. A trava de setor aqui só conseguia
        // impedir a cobrança de avisar quem nunca tinha escrito, que é
        // exatamente para quem o aviso serve.

        let c = await conversaPorFone(e, foneBruto);
        // conversa achada manda no número: o cadastro guarda com o 9º dígito e
        // o WhatsApp entrega sem ele — mandar pelo número da conversa é o que
        // evita abrir um bate-papo paralelo ao que o cliente já usa
        const fone = (c && c.contato_fone) || foneBruto;
        if (!c) {
          const nova = await sb(e, 'atend_conversas', {
            method: 'POST', headers: { Prefer: 'return=representation' },
            body: {
              contato_fone: fone, contato_nome: String(body.nome || '').trim() || fone,
              coluna: 'resolvidos', bot_ativo: true,
              setor: user.setor || null, cliente_ixc_id: ixcId, created_by: user.id,
            },
          });
          c = Array.isArray(nova) ? nova[0] : nova;
        }

        // anexos opcionais da fatura — mesma máquina da régua de cobrança
        const faturaId = String(body.fatura_id || '').trim();
        const querBoleto = body.anexar_boleto === true && /^\d+$/.test(faturaId);
        const querPix = body.anexar_pix === true && /^\d+$/.test(faturaId);
        let okBoleto = querBoleto ? false : null, okPix = querPix ? false : null;
        const falhas = [];

        let env = null;
        try { env = await waEnviar(e, fone, texto); }
        catch (err) {
          return res.status(200).json({ ok: false, error: String(err.message).slice(0, 250) });
        }
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: { conversa_id: c.id, direcao: 'out', conteudo: texto, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
        });

        if (querBoleto || querPix) {
          let pdf = null, pix = null, qr = null;
          if (querBoleto) {
            try {
              const bl = await ixc(e, 'get_boleto', {
                boletos: faturaId, juros: 'N', multa: 'N',
                atualiza_boleto: 'N', tipo_boleto: 'arquivo', base64: 'S',
              }, 'listar');
              pdf = acharBase64(bl);
              if (!pdf) falhas.push('o IXC não devolveu o PDF desta fatura');
            } catch (err) { falhas.push('IXC (boleto): ' + String(err.message).slice(0, 80)); }
          }
          if (querPix) {
            const g = await cobrancaDoIxc(e, 'pix', faturaId, 20e3);
            if (g.ok) { pix = g.pix; qr = g.qr; }
            else falhas.push(motivoSemPix(g, faturaId));
          }
          const pausa = () => new Promise(r => setTimeout(r, 700));
          if (pdf) {
            const leg = 'Boleto em PDF 📄';
            let idDoc = null;
            try {
              await pausa();
              const r1 = await waEnviarMidia(e, fone, {
                base64: pdf, tipo: 'document', mimetype: 'application/pdf',
                nomeArquivo: `fatura-${faturaId}.pdf`, legenda: leg,
              });
              idDoc = idDaEvolution(r1);
              okBoleto = true;
            } catch (err) { falhas.push('o WhatsApp recusou o PDF'); console.error('[aviso] pdf:', err.message); }
            // a cópia fica fora do try: guardar é do painel, recusar é do
            // WhatsApp, e misturar os dois dá diagnóstico errado
            if (okBoleto) {
              const guardado = await guardarSaida(e, c.id, idDoc, pdf, 'application/pdf');
              await sb(e, 'atend_mensagens', {
                method: 'POST', prefer: 'return=minimal',
                body: { conversa_id: c.id, direcao: 'out', conteudo: leg, autor_id: user.id, tipo: 'documento', wa_id: idDoc, status: 'enviado', midia_url: guardado },
              });
            }
          }
          if (pix) {
            await pausa();
            const r2 = await waEnviarPix(e, fone, pix, pausa, { qr });
            for (const s of r2.saidas) {
              await sb(e, 'atend_mensagens', {
                method: 'POST', prefer: 'return=minimal',
                body: { conversa_id: c.id, direcao: 'out', autor_id: user.id, ...(await mensagemDaSaida(e, c.id, s)) },
              });
            }
            if (r2.ok) okPix = true;
            else { falhas.push('o WhatsApp recusou o Pix'); console.error('[aviso] pix:', r2.erro.message); }
          }
        }

        /* PDF avulso: o contrato que o MoviOne manda para o cliente — para ler
           antes de assinar, ou a cópia assinada. Chega pronto do navegador;
           quem leu o arquivo do R2 foi a API de assinatura, que confere quem
           pode ver o contrato. Aqui só se confere que é PDF de verdade: o
           cliente recebe exatamente o que está escrito na legenda. */
        let okPdf = null;
        const anexo = body.anexo_pdf && typeof body.anexo_pdf === 'object' ? body.anexo_pdf : null;
        if (anexo) {
          okPdf = false;
          const b64 = String(anexo.base64 || '').replace(/^data:[^;]+;base64,/, '');
          let nomeArq = String(anexo.nome || 'documento.pdf').replace(/[^\w .()-]/g, '_').replace(/_+/g, '_').slice(0, 120).trim() || 'documento.pdf';
          if (!/\.pdf$/i.test(nomeArq)) nomeArq += '.pdf';
          const leg = String(anexo.legenda || '').trim().slice(0, 500);
          const bytes = b64 ? Buffer.from(b64, 'base64') : null;
          if (!bytes || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
            falhas.push('o anexo não é um PDF');
          } else {
            let idDoc = null;
            try {
              await new Promise(r => setTimeout(r, 700));
              const r1 = await waEnviarMidia(e, fone, {
                base64: b64, tipo: 'document', mimetype: 'application/pdf', nomeArquivo: nomeArq, legenda: leg,
              });
              idDoc = idDaEvolution(r1);
              okPdf = true;
            } catch (err) { falhas.push('o WhatsApp recusou o PDF'); console.error('[aviso] anexo pdf:', err.message); }
            if (okPdf) {
              const guardado = await guardarSaida(e, c.id, idDoc, b64, 'application/pdf');
              await sb(e, 'atend_mensagens', {
                method: 'POST', prefer: 'return=minimal',
                body: { conversa_id: c.id, direcao: 'out', conteudo: leg || nomeArq, autor_id: user.id, tipo: 'documento', wa_id: idDoc, status: 'enviado', midia_url: guardado },
              });
            }
          }
        }

        // SÓ o resumo da lista. Coluna e bot_ativo ficam como estavam: aviso
        // não abre atendimento, e conversa em andamento com outro atendente
        // continua com ele.
        const patch = {
          ultima_msg: 'Você: ' + texto.slice(0, 180),
          ultima_msg_em: new Date().toISOString(), updated_by: user.id,
        };
        if (!c.cliente_ixc_id && ixcId) patch.cliente_ixc_id = ixcId;
        await sb(e, `atend_conversas?id=eq.${c.id}`, { method: 'PATCH', prefer: 'return=minimal', body: patch });

        return res.status(200).json({
          ok: true, conversa_id: c.id, contato_fone: fone,
          boleto: okBoleto, pix: okPix, pdf: okPdf,
          anexo_erro: falhas.length ? falhas.join(' | ') : null,
        });
      }

      /* Traduz cidade e UF do IXC e conserta o que já está gravado.

         Existe como ação própria porque é o tipo de coisa que precisa ser
         conferida com o olho depois de rodar: devolve quantos cadastros
         mudaram e QUAIS ids ficaram sem tradução, em vez de só "pronto". */
      case 'clientes.corrigir_cidades': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Só administrador.' });
        let r;
        try { r = await sincronizarCidadesIxc(e, true); }
        catch (err) { return res.status(200).json({ ok: false, error: err.message }); }
        let faltando = [], faltandoUf = [];
        try { faltando = await cidadesSemTraducao(e); } catch { /* segue */ }
        try { faltandoUf = await ufsSemTraducao(e); } catch { /* segue */ }
        // `motivo` vira `error` porque é por ele que o painel mostra a falha:
        // sem isso a tela dizia só "Erro 200" e escondia o que aconteceu
        if (!r.ok) return res.status(200).json({ ok: false, error: r.motivo || 'falha ao traduzir cidades' });
        return res.status(200).json({ ok: true, ...r, sem_traducao: faltando, sem_traducao_uf: faltandoUf });
      }

      case 'clientes.buscar': {
        const termo = String(body.termo || '').trim();
        if (termo.length < 2 && !body.fone) return res.status(200).json({ ok: true, clientes: [] });

        // Busca pelo TELEFONE da conversa. O nome que aparece no painel é o
        // do perfil do WhatsApp — "NP LANCHE", "Neidinha🎀", "Mnv🥷🤠" — e
        // quase nunca é o nome do cadastro. Procurar por ele é adivinhação;
        // o número, não: é o mesmo dos dois lados.
        //
        // Vão os 8 últimos dígitos de propósito. O WhatsApp entrega
        // 558498439613 e o IXC guarda (84) 99843-9613: com o número inteiro
        // a RPC trataria como CPF (11+ dígitos) e não acharia nada. O miolo
        // de 8 casa com as duas formas, com e sem o nono dígito.
        const soFone = String(body.fone || '').replace(/\D/g, '');
        const termoBusca = soFone.length >= 8 ? soFone.slice(-8) : termo;

        const procurar = async () => {
          const r = await fetch(`${e.SUPA_URL}/rest/v1/rpc/atend_buscar_clientes`, {
            method: 'POST',
            headers: { apikey: e.SRV, Authorization: `Bearer ${e.SRV}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ p_termo: termoBusca, p_limite: 20 }),
          });
          if (!r.ok) throw new Error('Falha na busca de clientes.');
          return await r.json();
        };

        // ANTES de procurar, a cópia confere com o IXC o que entrou e o que
        // mudou lá desde a última conferência (no máximo uma vez a cada 30 s,
        // somando todos os atendentes). Cliente cadastrado ou reativado há
        // dez minutos é justamente o que a atendente está procurando.
        //
        // Caso da Rayane (24/11): cadastro antigo do IXC reativado com
        // contrato novo. A conferência rodou, mas só perguntava por id novo,
        // e ela só apareceu depois da cópia completa do MoviOne (por isso a
        // conferência agora traz também o alterado). E ela só rodava quando a
        // busca vinha vazia: com outros nomes parecidos na cópia, nem rodaria.
        let sincronizou = null;
        const inicioBusca = Date.now();
        try {
          sincronizou = await esperarNoMaximo(talvezSincronizarIxc(e, SYNC_IXC_BUSCA_MS),
            SYNC_IXC_BUSCA_PRAZO_MS, { sincronizado: false, demorou: true });
          // outra busca está no meio da conferência: espera ela gravar
          if (sincronizou && sincronizou.recente) {
            sincronizou = await esperarConferenciaEmCurso(e, SYNC_IXC_BUSCA_PRAZO_MS - (Date.now() - inicioBusca));
          }
        } catch (err) {
          console.error('[clientes.buscar] sync:', err.message);
          sincronizou = { sincronizado: false, erro: err.message };
        }

        let clientes;
        try { clientes = await procurar(); }
        catch (err) { return res.status(500).json({ ok: false, error: err.message }); }

        // Para a tela só vai o que ela usa para explicar uma lista vazia. Se a
        // parte dos alterados falhou, a tela não pode dizer que conferiu.
        const s = sincronizou || {};
        const erroAlt = (s.alterados && s.alterados.erro) || s.erro_alterados || null;
        return res.status(200).json({
          ok: true, clientes, por_fone: !!soFone,
          sincronizou: {
            sincronizado: !!s.sincronizado && !erroAlt, recente: !!s.recente && !erroAlt,
            demorou: !!s.demorou, em_andamento: !!s.em_andamento,
            erro: s.erro ? String(s.erro).slice(0, 160) : erroAlt ? ('cadastros alterados: ' + erroAlt).slice(0, 160) : null,
            motivo: s.motivo || null,
          },
        });
      }

      case 'conversas.vincular': {
        const id = Number(body.conversa_id);
        const ixcId = String(body.cliente_ixc_id || '').trim();
        if (!id || !ixcId) return res.status(400).json({ ok: false, error: 'conversa_id e cliente_ixc_id obrigatórios.' });
        const acesso = await conversaDoUsuario(e, user, id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });

        let dados = await acharClientePorIxcId(e, ixcId);
        // ainda não copiado do IXC: traz esse cliente agora, em vez de
        // devolver "não encontrado" para alguém que já sabe quem quer
        if (!dados) {
          try { dados = await importarClienteDoIxc(e, ixcId); }
          catch (err) { console.error('[vincular] importar', ixcId, err.message); }
        }
        if (!dados) return res.status(404).json({ ok: false, error: 'Cliente não encontrado no cadastro nem no IXC.' });

        // o mesmo número não pode ficar preso a dois cadastros
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=contato_fone`);
        const cli = dados.cliente, ctr = dados.contrato;
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            cliente_ixc_id: ixcId,
            cliente_sugerido_id: null,
            cliente_sugerido_nome: null,
            contato_nome: nomeCliente(cli),
            vinculado_em: new Date().toISOString(),
            vinculado_por: user.id,
            cliente_snapshot: {
              id: cli.ixc_id, nome: nomeCliente(cli), cpf: cli.cnpj, ativo: cli.ativo,
              // o apelido segue junto: é por ele que o atendente reconhece a
              // pessoa no WhatsApp, mesmo com a razão social no lugar certo
              nome_social: (cli.nome_social || cli.nome || '') !== nomeCliente(cli)
                ? (cli.nome_social || cli.nome || null) : null,
              plano: ctr?.plano || null, velocidade: ctr?.velocidade_mbps || null,
              contrato: ctr?.status_contrato || null, acesso: ctr?.status_acesso || null,
              valor: ctr?.valor || null, desde: ctr?.data_ativacao || null, pago_ate: ctr?.pago_ate || null,
            },
            updated_by: user.id,
          },
        });
        // a partir daqui o bot já sabe quem é: sessão antiga não vale mais
        if (c) await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true, cliente: cli });
      }

      case 'conversas.desvincular': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório.' });
        const acesso = await conversaDoUsuario(e, user, id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        const c = acesso.c;
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { cliente_ixc_id: null, cliente_snapshot: null, vinculado_em: null, vinculado_por: null, updated_by: user.id },
        });
        if (c) await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      case 'mensagens.listar': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório' });
        // o painel só lista conversas do setor, mas a API recebia qualquer
        // número: bastava trocar o id para ler histórico e anexos de outro setor
        const acesso = await conversaDoUsuario(e, user, id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        /* As N MAIS RECENTES. A consulta ia em ordem crescente com limite e
           devolvia as N mais antigas: como cada número reaproveita a mesma
           conversa, numa conversa longa as mensagens novas sumiriam do painel.
           Agora vem de trás para frente e é virada; `antes` (a mensagem mais
           antiga que já está na tela) traz a página anterior. */
        const n = Math.min(Number(body.limite) || 300, 1000);
        const a = body.antes || null;
        const corte = a && a.id
          ? (a.em
            ? '&or=' + encodeURIComponent(`(created_at.lt.${pgQ(a.em)},and(created_at.eq.${pgQ(a.em)},id.lt.${Number(a.id)}))`)
            : `&id=lt.${Number(a.id)}`)
          : '';
        const desc = await sb(e,
          `atend_mensagens?conversa_id=eq.${id}&select=*${corte}&order=created_at.desc,id.desc&limit=${n + 1}`) || [];
        const mais_antigas = desc.length > n;
        // reação tirada (pelo cliente ou por alguém da equipe) não é "mensagem
        // apagada": simplesmente some
        const msgs = desc.slice(0, n).reverse().filter(m => !(m.tipo === 'reacao' && m.excluido_em));
        // assina os anexos para o atendente conseguir abrir
        for (const m of (msgs || [])) {
          // mensagem apagada não viaja com o conteúdo: ela saiu do WhatsApp do
          // cliente e sai do painel também. O registro de que existiu fica no
          // banco, que é onde uma auditoria vai procurar — não numa resposta
          // de API que qualquer aba aberta consegue ler.
          if (m.excluido_em) {
            m.conteudo = null; m.conteudo_original = null; m.midia_url = null; m.localizacao = null; m.transcricao = null; m.tipo = 'texto'; continue;
          }
          if (m.midia_url) m.midia_link = await assinarMidia(e, m.midia_url).catch(() => null);
        }
        return res.status(200).json({ ok: true, mensagens: msgs, mais_antigas });
      }

      /* Transcrição pedida pelo atendente: áudio que chegou antes da
         transcrição existir, mais longo que o limite da chegada, ou que
         falhou na hora. O resultado fica gravado para todo mundo. */
      case 'mensagens.transcrever': {
        const mid = Number(body.mensagem_id);
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório' });
        const m = await sbUm(e, `atend_mensagens?id=eq.${mid}&select=id,conversa_id,tipo,midia_url,excluido_em,transcricao`);
        if (!m) return res.status(404).json({ ok: false, error: 'Mensagem não encontrada.' });
        const acesso = await conversaDoUsuario(e, user, m.conversa_id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        if (m.tipo !== 'audio' || !m.midia_url || m.excluido_em) {
          return res.status(400).json({ ok: false, error: 'Só dá para transcrever áudio guardado.' });
        }
        if (m.transcricao != null && !body.refazer) return res.status(200).json({ ok: true, transcricao: m.transcricao });
        if (!e.GROQ) return res.status(400).json({ ok: false, error: 'A IA (GROQ_API_KEY) não está configurada na Vercel.' });
        const url = await assinarMidia(e, m.midia_url, 300);
        if (!url) return res.status(502).json({ ok: false, error: 'Não consegui abrir o arquivo do áudio.' });
        const arq = await fetch(url);
        if (!arq.ok) return res.status(502).json({ ok: false, error: `Não consegui baixar o áudio (${arq.status}).` });
        const buf = Buffer.from(await arq.arrayBuffer());
        const t = await groqTranscrever({ audio: buf, mimetype: arq.headers.get('content-type') || 'audio/ogg', chave: e.GROQ, prazoMs: 25000 });
        await sb(e, `atend_mensagens?id=eq.${mid}`, { method: 'PATCH', prefer: 'return=minimal', body: { transcricao: t.texto } });
        return res.status(200).json({ ok: true, transcricao: t.texto });
      }

      /* Apagar no WhatsApp uma mensagem que NÓS enviamos.
         ------------------------------------------------------------------
         Três regras, e nenhuma delas é escolha nossa:

         • Só o que saiu daqui (atendente ou bot). O WhatsApp não deixa
           ninguém apagar para todos a mensagem do outro — a do cliente está
           no celular dele e continua lá. Prometer o contrário seria mentir
           para quem clica.
         • Só dentro do prazo do WhatsApp (cerca de dois dias). Passado isso
           ele recusa, e aí NADA é marcado como apagado: o painel não pode
           dizer que sumiu do celular do cliente quando não sumiu.
         • Só mensagem com id do WhatsApp. As mais antigas foram gravadas sem
           ele e não há o que endereçar lá fora.

         A linha não sai do banco: ganha a marca de quem apagou e quando.
         Conversa de provedor é prova — em reclamação no Procon, em cobrança
         contestada, em dúvida sobre prazo prometido. Um "apagar" que apaga
         o registro apaga a defesa do provedor junto. */
      // Localização que chegou antes desta correção (gravada sem coordenadas):
      // busca na Evolution e guarda. O painel chama ao abrir a conversa.
      case 'mensagens.localizacao': {
        const mid = Number(body.mensagem_id);
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório.' });
        const m = await sbUm(e, `atend_mensagens?id=eq.${mid}&select=id,conversa_id,tipo,wa_id,localizacao,excluido_em`);
        if (!m || m.tipo !== 'localizacao' || m.excluido_em) return res.status(404).json({ ok: false, error: 'Localização não encontrada.' });
        const acesso = await conversaDoUsuario(e, user, m.conversa_id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        if (m.localizacao) return res.status(200).json({ ok: true, localizacao: m.localizacao });
        if (!m.wa_id) return res.status(200).json({ ok: true, localizacao: null });
        let loc = null;
        try { loc = await localizacaoNaEvolution(e, m.wa_id, acesso.c.contato_fone); }
        catch (err) { return res.status(200).json({ ok: true, localizacao: null, erro: err.message }); }
        if (!loc) return res.status(200).json({ ok: true, localizacao: null });
        await sb(e, `atend_mensagens?id=eq.${mid}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { localizacao: loc, conteudo: rotuloLocalizacao(loc) },
        });
        return res.status(200).json({ ok: true, localizacao: loc });
      }

      /* Reagir com emoji a uma mensagem, como no WhatsApp. Vai pela Evolution
         (sendReaction) e fica gravada como a reação do cliente: uma linha
         `reacao` presa à mensagem (responde_a), que o painel desenha como selo
         na bolha. O número da empresa tem UMA reação por mensagem: outro emoji
         substitui, o mesmo emoji de novo (ou vazio) tira. Reação não é
         resposta: não assume a conversa, não mexe na fila nem na prévia. */
      case 'mensagens.reagir': {
        const mid = Number(body.mensagem_id);
        const emoji = String(body.emoji || '').trim();
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório.' });
        if (emoji && (emoji.length > 16 || !/\p{Extended_Pictographic}/u.test(emoji)
            || !/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]+$/u.test(emoji))) {
          return res.status(400).json({ ok: false, error: 'Reação inválida: escolha um emoji.' });
        }
        const m = await sbUm(e, `atend_mensagens?id=eq.${mid}&select=id,conversa_id,direcao,tipo,wa_id,conteudo,excluido_em`);
        if (!m) return res.status(404).json({ ok: false, error: 'Mensagem não encontrada.' });
        const acesso = await conversaDoUsuario(e, user, m.conversa_id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        if (m.excluido_em) return res.status(400).json({ ok: false, error: 'Esta mensagem foi apagada.' });
        if (m.direcao === 'sys' || m.tipo === 'reacao') return res.status(400).json({ ok: false, error: 'Não dá para reagir a isto.' });
        if (!m.wa_id) {
          return res.status(400).json({ ok: false, error:
            'Esta mensagem foi registrada sem o id do WhatsApp (acontece nas mais antigas), então não há como reagir a ela.' });
        }
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) return res.status(400).json({ ok: false, error: 'Evolution API não configurada.' });
        const minhas = (await sb(e, `atend_mensagens?conversa_id=eq.${m.conversa_id}&tipo=eq.reacao&direcao=eq.out`
          + `&responde_a=eq.${m.id}&excluido_em=is.null&select=id,conteudo`)) || [];
        const atual = minhas.length ? String(minhas[minhas.length - 1].conteudo || '') : '';
        const novo = emoji && emoji !== atual ? emoji : '';
        if (!novo && !minhas.length) return res.status(200).json({ ok: true, reacao: null, sem_mudanca: true });

        await exigirNaoBloqueado(e, acesso.c.contato_fone);
        const key = { remoteJid: jidWa(acesso.c.contato_fone), fromMe: m.direcao !== 'in', id: m.wa_id };
        let resp;
        try {
          resp = await evoPost(e, 'message/sendReaction', { key, reaction: novo }, 15000, 2);
        } catch (err) {
          // Evolution antiga: o corpo vinha dentro de reactionMessage
          if (/reactionMessage/i.test(err.message)) {
            try { resp = await evoPost(e, 'message/sendReaction', { reactionMessage: { key, reaction: novo } }, 15000, 1); }
            catch (err2) { err = err2; }
          }
          if (!resp) return res.status(502).json({ ok: false, error:
            `O WhatsApp não aceitou a reação: ${String(err.message).slice(0, 160)}. Nada foi alterado.` });
        }
        const agora = new Date().toISOString();
        if (minhas.length) {
          await sb(e, `atend_mensagens?id=in.(${minhas.map(x => x.id).join(',')})`, { method: 'PATCH', prefer: 'return=minimal',
            body: { excluido_em: agora, excluido_por: user.id, excluido_por_nome: user.nome || null } });
        }
        let linha = null;
        if (novo) {
          linha = await sbUm(e, 'atend_mensagens', { method: 'POST', body: {
            conversa_id: m.conversa_id, direcao: 'out', tipo: 'reacao', conteudo: novo, wa_id: idDaEvolution(resp),
            responde_a: m.id, quote_texto: String(m.conteudo || '').slice(0, 200), quote_direcao: m.direcao,
            autor_id: user.id, autor_nome: user.nome || null, status: 'enviado' } });
        }
        return res.status(200).json({ ok: true, reacao: novo || null, id: linha ? linha.id : null,
          autor_nome: user.nome || null, criado_em: linha ? linha.created_at : agora });
      }

      case 'mensagens.excluir': {
        if (!(user.admin || user.podeApagar)) {
          return res.status(403).json({ ok: false, error:
            'Seu usuário não tem permissão para apagar mensagens. Um administrador pode liberar em Configurações › Equipe e setores.' });
        }
        const mid = Number(body.mensagem_id);
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório.' });

        const m = await sbUm(e,
          `atend_mensagens?id=eq.${mid}&select=id,conversa_id,direcao,tipo,wa_id,conteudo,excluido_em`);
        if (!m) return res.status(404).json({ ok: false, error: 'Mensagem não encontrada.' });
        if (m.excluido_em) return res.status(200).json({ ok: true, ja_apagada: true });
        if (m.direcao === 'in') {
          return res.status(400).json({ ok: false, error:
            'O WhatsApp não permite apagar para todos a mensagem do cliente — ela fica no celular dele.' });
        }
        if (m.direcao === 'sys') {
          return res.status(400).json({ ok: false, error: 'Isto é uma anotação do sistema, não uma mensagem enviada.' });
        }
        if (!m.wa_id) {
          return res.status(400).json({ ok: false, error:
            'Esta mensagem foi registrada sem o id do WhatsApp (acontece nas mais antigas), então não há como apagá-la lá.' });
        }

        const conv = await sbUm(e, `atend_conversas?id=eq.${m.conversa_id}&select=id,contato_fone,ultima_msg,setor,atendente_id,coluna`);
        if (!conv) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, conv); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
          return res.status(400).json({ ok: false, error: 'Evolution API não configurada.' });
        }

        let r;
        try {
          r = await fetchComPrazo(`${e.EVO_URL}/chat/deleteMessageForEveryone/${e.EVO_INST}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
            body: JSON.stringify({
              id: m.wa_id,
              remoteJid: jidWa(conv.contato_fone),
              fromMe: true,
            }),
          }, 15000);
        } catch (err) {
          return res.status(502).json({ ok: false, error:
            `Não deu para falar com o WhatsApp: ${String(err.message).slice(0, 140)}. Nada foi apagado.` });
        }
        if (!r.ok) {
          const detalhe = (await r.text().catch(() => '')).slice(0, 160);
          return res.status(502).json({ ok: false, error: r.status === 400
            ? `O WhatsApp recusou apagar esta mensagem — quase sempre é o prazo, que é de uns dois dias. Nada foi apagado. ${detalhe}`
            : `O WhatsApp respondeu ${r.status} e nada foi apagado. ${detalhe}` });
        }

        const agora = new Date().toISOString();
        await sb(e, `atend_mensagens?id=eq.${mid}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { excluido_em: agora, excluido_por: user.id, excluido_por_nome: user.nome || null },
        });
        // a prévia na lista de conversas guarda uma cópia do texto: sem isto,
        // a mensagem apagada continuaria legível na coluna da esquerda
        if (conv.ultima_msg && m.conteudo
            && String(conv.ultima_msg) === String(m.conteudo).slice(0, 200)) {
          await sb(e, `atend_conversas?id=eq.${conv.id}`, {
            method: 'PATCH', prefer: 'return=minimal', body: { ultima_msg: 'Mensagem apagada' },
          });
        }
        return res.status(200).json({ ok: true, excluido_em: agora, excluido_por_nome: user.nome || null });
      }

      /* Editar no WhatsApp uma mensagem que NÓS enviamos.
         ------------------------------------------------------------------
         O WhatsApp aceita editar por 15 minutos depois do envio, e só texto —
         legenda de imagem, PDF e áudio não entram. Conferimos aqui antes de
         chamar a Evolution: recusar na hora certa é melhor do que deixar o
         atendente reescrever a frase inteira para só então descobrir.

         Como no apagar, se a Evolution recusar, NADA é gravado: o painel não
         pode mostrar um texto que o cliente não recebeu. E o texto anterior
         fica em `conteudo_original` — o WhatsApp não guarda versão antiga,
         aqui guarda. */
      case 'mensagens.editar': {
        if (!(user.admin || user.podeEditar)) {
          return res.status(403).json({ ok: false, error:
            'Seu usuário não tem permissão para editar mensagens. Um administrador pode liberar em Configurações › Equipe e setores.' });
        }
        const mid = Number(body.mensagem_id);
        const texto = String(body.texto || '').trim();
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório.' });
        if (!texto) return res.status(400).json({ ok: false, error: 'O texto novo não pode ficar vazio. Para tirar a mensagem, use o apagar.' });
        if (texto.length > 4096) return res.status(400).json({ ok: false, error: 'Texto longo demais para uma mensagem do WhatsApp.' });

        const m = await sbUm(e,
          `atend_mensagens?id=eq.${mid}&select=id,conversa_id,direcao,tipo,wa_id,conteudo,conteudo_original,created_at,excluido_em`);
        if (!m) return res.status(404).json({ ok: false, error: 'Mensagem não encontrada.' });
        if (m.excluido_em) return res.status(400).json({ ok: false, error: 'Esta mensagem foi apagada.' });
        if (m.direcao === 'in') {
          return res.status(400).json({ ok: false, error: 'Só dá para editar o que saiu daqui — a mensagem do cliente é dele.' });
        }
        if (m.direcao === 'sys') {
          return res.status(400).json({ ok: false, error: 'Isto é uma anotação do sistema, não uma mensagem enviada.' });
        }
        if (m.tipo && m.tipo !== 'texto') {
          return res.status(400).json({ ok: false, error: 'O WhatsApp só deixa editar mensagem de texto — legenda de imagem, PDF e áudio não.' });
        }
        if (!m.wa_id) {
          return res.status(400).json({ ok: false, error: 'Esta mensagem foi registrada sem o id do WhatsApp, então não há como editá-la lá.' });
        }
        if (String(m.conteudo || '') === texto) {
          return res.status(200).json({ ok: true, sem_mudanca: true });
        }
        const idade = Date.now() - Date.parse(m.created_at);
        if (!(idade >= 0) || idade > EDICAO_JANELA_MS) {
          return res.status(400).json({ ok: false, error:
            'Passou dos 15 minutos que o WhatsApp dá para editar. Nesse caso o caminho é apagar a mensagem e enviar a correta.' });
        }

        const conv = await sbUm(e, `atend_conversas?id=eq.${m.conversa_id}&select=id,contato_fone,ultima_msg,setor,atendente_id,coluna`);
        if (!conv) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, conv); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
          return res.status(400).json({ ok: false, error: 'Evolution API não configurada.' });
        }

        const pedido = (metodo) => fetchComPrazo(`${e.EVO_URL}/chat/updateMessage/${e.EVO_INST}`, {
          method: metodo,
          headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
          body: JSON.stringify({
            number: numeroWa(conv.contato_fone),
            text: texto,
            key: { id: m.wa_id, remoteJid: jidWa(conv.contato_fone), fromMe: true },
          }),
        }, 15000);
        let r;
        try {
          // a rota é POST na Evolution atual, mas a documentação de versões
          // anteriores registra PUT. Em vez de apostar na versão que está na
          // VPS, tentamos a segunda quando a primeira diz "verbo errado".
          r = await pedido('POST');
          if (r.status === 405 || r.status === 404) r = await pedido('PUT');
        } catch (err) {
          return res.status(502).json({ ok: false, error:
            `Não deu para falar com o WhatsApp: ${String(err.message).slice(0, 140)}. Nada foi alterado.` });
        }
        if (!r.ok) {
          const detalhe = (await r.text().catch(() => '')).slice(0, 160);
          return res.status(502).json({ ok: false, error: r.status === 404
            ? `Esta Evolution não tem a rota de editar mensagem (respondeu 404). Nada foi alterado. ${detalhe}`
            : `O WhatsApp não aceitou a edição (${r.status}) e nada foi alterado. ${detalhe}` });
        }

        const agora = new Date().toISOString();
        const antes = String(m.conteudo || '');
        await sb(e, `atend_mensagens?id=eq.${mid}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            conteudo: texto, editado_em: agora,
            editado_por: user.id, editado_por_nome: user.nome || null,
            ...(m.conteudo_original ? {} : { conteudo_original: antes }),
          },
        });
        if (conv.ultima_msg && String(conv.ultima_msg) === antes.slice(0, 200)) {
          await sb(e, `atend_conversas?id=eq.${conv.id}`, {
            method: 'PATCH', prefer: 'return=minimal', body: { ultima_msg: texto.slice(0, 200) },
          });
        }
        return res.status(200).json({
          ok: true, texto, editado_em: agora, editado_por_nome: user.nome || null,
          conteudo_original: m.conteudo_original || antes,
        });
      }

      // Recarrega os risquinhos direto da Evolution. O painel chama ao abrir a
      // conversa, para não depender de o webhook `messages.update` ter chegado.
      case 'mensagens.sincronizar_status': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório' });
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=id,contato_fone,setor,atendente_id,coluna`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        const { achados, erro: erroEvo } = await waStatusDoChat(e, c.contato_fone);
        if (!achados.length) {
          return res.status(200).json({ ok: true, atualizados: 0, consultados: 0, aviso: erroEvo });
        }

        // só mexe no que é desta conversa e ainda não está no status final
        const nossas = await sb(e,
          `atend_mensagens?conversa_id=eq.${id}&direcao=neq.in&wa_id=not.is.null&select=id,wa_id,status&order=created_at.desc&limit=300`);
        const porWaId = new Map((nossas || []).map(m => [m.wa_id, m]));

        // Na primeira sincronização de uma conversa antiga dezenas de mensagens
        // mudam de uma vez. Um PATCH por mensagem estouraria o tempo da function,
        // então agrupamos por status: no máximo um PATCH por estado.
        const mudou = {};
        const porStatus = new Map();
        for (const { waId, status } of achados) {
          const m = porWaId.get(waId);
          if (!m) continue;
          if (PESO_STATUS[status] <= PESO_STATUS[m.status || 'pendente']) continue;
          if (!porStatus.has(status)) porStatus.set(status, []);
          porStatus.get(status).push(m.id);
          mudou[m.id] = status;
        }
        for (const [status, ids] of porStatus) {
          await sb(e, `atend_mensagens?id=in.(${ids.join(',')})`, {
            method: 'PATCH', prefer: 'return=minimal',
            body: { status, status_em: new Date().toISOString() },
          });
        }
        return res.status(200).json({
          ok: true, atualizados: Object.keys(mudou).length, consultados: achados.length, status: mudou,
        });
      }

      // atendente assume a conversa mesmo com o bot no comando
      case 'conversas.assumir': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório' });
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            bot_ativo: false,
            atendente_id: user.id,
            // conversa da fila geral (sem setor): quem assume traz para o seu setor,
            // e a partir daí ela some da visão dos outros setores
            setor: c.setor || user.setor || null,
            coluna: 'atendimento',
            // marca a assunção só na primeira vez: se outro atendente reassume
            // depois, o tempo de espera original do cliente não pode ser apagado
            assumido_em: c.assumido_em || new Date().toISOString(),
            assumido_por: c.assumido_por || user.id,
            nao_lidas: 0,
            // ZERA O RELÓGIO DA INATIVIDADE. Assumir é atividade: a conversa
            // acabou de sair das mãos do bot para as de uma pessoa. Sem isto,
            // uma conversa parada desde ontem entrava em "Em atendimento"
            // carregando o ultima_msg_em de ontem, e a varredura seguinte —
            // que roda segundos depois — a tratava como 15 horas abandonada:
            // devolvia para "Aguardando cliente" e disparava o "continua por
            // aí? vou encerrar" um minuto depois de o atendente assumir.
            ultima_msg_em: new Date().toISOString(),
            aguardando_desde: null,
            aviso_inatividade_em: null,
            updated_by: user.id,
          },
        });
        // o bot para onde estava: sessão apagada para não retomar sozinho
        await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        if (body.avisar_cliente) {
          // O cliente fala com o SETOR, não com a pessoa. Expor o nome do
          // atendente cria vínculo pessoal indevido e vira cobrança direta
          // quando outro colega assume depois.
          const setorAtual = c.setor || user.setor || null;
          const aviso = setorAtual
            ? `Olá! Aqui é o setor ${setorAtual} da MoviOn. Assumimos seu atendimento e já vamos te ajudar. 👋`
            : `Olá! Aqui é a MoviOn. Assumimos seu atendimento e já vamos te ajudar. 👋`;
          try {
            const env = await waEnviar(e, c.contato_fone, aviso);
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: aviso, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
          } catch (err) { console.error('[atendimento]', err.message); }
        }
        return res.status(200).json({ ok: true });
      }

      // encerra manualmente, com despedida opcional
      case 'conversas.finalizar': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório' });
        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        // TERCEIRO MODO: encerrar EM SILÊNCIO. Nada sai para o cliente — nem
        // pesquisa, nem despedida, nem a mensagem do atendente. Existe porque
        // as duas opções anteriores sempre mandavam alguma coisa, e há
        // conversa que não comporta mensagem nenhuma no fim: o assunto já foi
        // resolvido por telefone, o número era engano, a conversa é interna,
        // ou o cliente pediu para não receber mais nada. Nesses casos um
        // "obrigado pelo contato" automático é ruído, não cortesia.
        const silencioso = body.silencioso === true;
        // o que realmente saiu para o cliente, para a nota interna do fim
        let mensagemEnviada = false, despedidaEnviada = false;

        if (!silencioso && body.mensagem) {
          try {
            const env = await waEnviar(e, c.contato_fone, String(body.mensagem));
            mensagemEnviada = true;
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: String(body.mensagem), autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
          } catch (err) { console.error('[atendimento]', err.message); }
        }

        // Pesquisa de satisfação: antes só existia no fim do fluxo do bot, então
        // atendimento encerrado por humano nunca era avaliado — justamente o que
        // mais importa medir. Só não repergunta se o cliente já deu nota.
        // Fecha a conversa ANTES de pedir a nota. Na ordem antiga a pesquisa
        // saía primeiro e a conversa seguia alguns instantes na coluna antiga,
        // com o relógio de inatividade ainda correndo — deu tempo de o ciclo
        // mandar "continua por aí? vou encerrar" 2 segundos depois da pesquisa.
        // Mexer em ultima_msg_em junto zera esse relógio de qualquer forma.
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            coluna: 'resolvidos', bot_ativo: true, nao_lidas: 0, updated_by: user.id,
            aguardando_desde: null, aviso_inatividade_em: null,
            ultima_msg_em: new Date().toISOString(),
          },
        });

        // trava mensal: se este cliente já foi perguntado dentro da janela,
        // encerra sem repetir a pesquisa — mas ainda se despede, senão o
        // cliente ficaria sem retorno nenhum (a pesquisa era a despedida)
        // no modo silencioso nem se pergunta: a resposta não mudaria nada
        const travadaAte = silencioso
          ? null
          : await pesquisaRecente(e, c.contato_fone, await pesquisaJanelaDias(e));

        let pesquisaEnviada = false;
        if (!silencioso && body.pesquisa !== false && !c.rating && !travadaAte) {
          // mensagem única: já encerra e pede a nota, sem um "atendimento
          // encerrado" separado antes
          const texto = String(body.texto_pesquisa || '').trim() || TEXTO_PESQUISA;
          try {
            const env = await waEnviar(e, c.contato_fone, texto);
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: texto, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
            // dois relógios: 15 min de insistência, 24h para aceitar a nota
            const minInsistir = MIN_INSISTIR_PESQUISA();
            await sb(e, 'atend_sessoes?on_conflict=contato_fone', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
              body: {
                contato_fone: c.contato_fone,
                conversa_id: id,
                node_atual: null,
                aguardando: 'rating_humano',
                variaveis: {
                  origem: 'finalizacao_humana',
                  insistir_ate: new Date(Date.now() + minInsistir * 60000).toISOString(),
                },
                tentativas: 0,
                expira_em: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
                updated_at: new Date().toISOString(),
              },
            });
            pesquisaEnviada = true;
            await registrarPesquisaEnviada(e, {
              fone: c.contato_fone, conversaId: id, origem: 'finalizacao_humana',
            });
          } catch (err) { console.error('[atendimento]', err.message); }
        }

        // Despedida sempre que a pesquisa não sai — seja porque a trava mensal
        // segurou, seja porque o atendente escolheu encerrar sem perguntar. A
        // pesquisa ERA a mensagem de encerramento; sem nada no lugar o cliente
        // ficava sem retorno nenhum, com a conversa fechada do lado de cá.
        // Duas exceções: quem já deu a nota nesta conversa acabou de ser
        // agradecido e despedido, e quem recebeu a mensagem própria do
        // atendente já ouviu o que tinha para ouvir.
        const despedir = !silencioso && !c.rating && !String(body.mensagem || '').trim();
        if (!pesquisaEnviada && despedir) {
          try {
            const env = await waEnviar(e, c.contato_fone, TEXTO_ENCERRAMENTO);
            despedidaEnviada = true;
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: TEXTO_ENCERRAMENTO, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
          } catch (err) { console.error('[atendimento]', err.message); }
        }

        // nota interna depois das mensagens de saída: no painel ela fecha a
        // conversa, logo abaixo do que o cliente recebeu
        let nota = null;
        {
          const itens = [];
          if (mensagemEnviada) itens.push('mensagem do atendente');
          if (pesquisaEnviada) itens.push('pesquisa');
          if (despedidaEnviada) itens.push('despedida');
          let detalhe;
          if (silencioso) detalhe = 'em silêncio, nada enviado';
          else if (itens.length) detalhe = enviadas(itens);
          else if (c.rating && !String(body.mensagem || '').trim()) detalhe = 'nada enviado: cliente já tinha avaliado';
          else detalhe = '⚠ envio ao cliente falhou';
          if (!silencioso && !pesquisaEnviada) {
            if (travadaAte) {
              const d = new Date(travadaAte);
              detalhe += ` · pesquisa não repetida (perguntado${isNaN(d) ? ' neste mês' : ' em ' + d.toLocaleDateString('pt-BR', { timeZone: TZ_ISP })})`;
            } else if (body.pesquisa === false && !c.rating) {
              detalhe += ' · sem pesquisa';
            }
          }
          nota = await notaEncerramento(e, id, fimPorAtendente(user), detalhe, user);
        }

        // se estamos esperando a nota, a sessão precisa sobreviver
        if (!pesquisaEnviada) {
          await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        }
        return res.status(200).json({
          ok: true, pesquisa: pesquisaEnviada, silencioso,
          pesquisa_travada: !pesquisaEnviada && !!travadaAte, pesquisa_ultima: travadaAte || null,
          nota,
        });
      }

      // ===== Bloqueio de contato (spam) =====
      case 'contatos.bloqueados': {
        let lista;
        try { lista = await sb(e, 'atend_bloqueios?select=*&order=created_at.desc&limit=500'); }
        catch (err) {
          if (/atend_bloqueios/.test(err.message) && /exist|42P01|PGRST205/i.test(err.message)) {
            return res.status(500).json({ ok: false, error: 'Falta criar a tabela atend_bloqueios no banco.' });
          }
          throw err;
        }
        return res.status(200).json({ ok: true, bloqueados: lista || [], pode_bloquear_numero: !!user.admin });
      }

      case 'contatos.bloquear': {
        const r = await bloquearContato(e, user, body);
        if (r.erro) return res.status(r.erro).json({ ok: false, error: r.msg });
        return res.status(200).json({ ok: true, ...r });
      }

      case 'contatos.desbloquear': {
        const r = await desbloquearContato(e, user, body);
        if (r.erro) return res.status(r.erro).json({ ok: false, error: r.msg });
        return res.status(200).json({ ok: true, ...r });
      }

      // devolve o controle para o bot
      case 'conversas.devolver_bot': {
        const id = Number(body.conversa_id);
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório' });
        const acesso = await conversaDoUsuario(e, user, id);
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal', body: { bot_ativo: true, updated_by: user.id },
        });
        return res.status(200).json({ ok: true });
      }

      // ===== Transferência de setor e/ou atendente (com aviso opcional ao cliente) =====
      /* Sem atendente: como sempre, a conversa vai para a FILA do setor de
         destino e alguém de lá assume. Com atendente: ela já chega "Em
         atendimento" com a pessoa escolhida — pode ser outro setor ou um
         colega do mesmo setor (aí o setor não muda). */
      case 'conversas.transferir': {
        const id = Number(body.conversa_id);
        const paraId = body.atendente_id ? String(body.atendente_id).trim() : null;
        if (!id) return res.status(400).json({ ok: false, error: 'conversa_id obrigatório.' });

        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }
        // só com atendente o setor pode ficar o mesmo (colega do mesmo setor)
        const destino = String(body.setor || (paraId ? c.setor || '' : '')).trim();
        if (!destino) return res.status(400).json({ ok: false, error: 'conversa_id e setor obrigatórios.' });
        const setores = await sb(e, 'atend_setores?select=*');
        const validos = (setores || []).map(s => s.nome);
        if (validos.length && !validos.includes(destino)) {
          return res.status(400).json({ ok: false, error: `Setor inválido. Disponíveis: ${validos.join(', ')}` });
        }
        const mudaSetor = destino !== c.setor;
        if (!mudaSetor && !paraId) return res.status(400).json({ ok: false, error: 'A conversa já está nesse setor.' });

        // o atendente escolhido precisa existir, ter o MoviTalk e atender o setor
        let para = null;
        if (paraId) {
          para = await sbUm(e, `perfis?id=eq.${encodeURIComponent(paraId)}&atendimento=is.true&select=id,nome,perfil,atend_setor,atend_setores,atend_admin`);
          if (!para) return res.status(400).json({ ok: false, error: 'Atendente não encontrado (ou sem acesso ao MoviTalk).' });
          const setoresPara = (Array.isArray(para.atend_setores) && para.atend_setores.length)
            ? para.atend_setores.map(String) : (para.atend_setor ? [para.atend_setor] : []);
          const adminPara = !!para.atend_admin || para.perfil === 'admin';
          if (!adminPara && setoresPara.length && !setoresPara.includes(destino)) {
            return res.status(400).json({ ok: false, error: `${para.nome || 'Esse atendente'} não atende o setor ${destino}.` });
          }
          if (!mudaSetor && c.atendente_id === para.id && c.coluna === 'atendimento') {
            return res.status(400).json({ ok: false, error: `A conversa já está com ${para.nome || 'esse atendente'}.` });
          }
        }

        // setor interno (Gerência): só a partir de um atendimento em aberto, e
        // por quem está com ele — não pega conversa da fila nem do bot. Vale
        // também para passar a um colega dentro do próprio setor interno.
        if (nomesInternos(setores).has(destino)) {
          const emAtendimento = (c.coluna === 'atendimento' || c.coluna === 'aguardando') && c.atendente_id;
          if (!emAtendimento) {
            return res.status(400).json({ ok: false, error: `${destino} só recebe conversa que já está em atendimento. Assuma a conversa e transfira depois.` });
          }
          if (!user.admin && c.atendente_id !== user.id) {
            return res.status(403).json({ ok: false, error: `Só quem está atendendo esta conversa pode transferi-la para ${destino}.` });
          }
        }

        const agora = new Date().toISOString();
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            setor: destino,
            bot_ativo: false,
            ...(para ? {
              // direto para a pessoa: já chega em atendimento com ela. O
              // primeiro "assumido" fica como estava: o tempo de espera
              // original do cliente não pode ser apagado
              atendente_id: para.id,
              coluna: 'atendimento',
              assumido_em: c.assumido_em || agora,
              assumido_por: c.assumido_por || para.id,
            } : {
              // quem transfere solta a conversa: ela volta para a FILA e o novo
              // setor precisa assumir — o relógio de espera reinicia para eles
              atendente_id: null,
              coluna: 'fila',
              fila_desde: agora,
              assumido_em: null,
              assumido_por: null,
            }),
            // o setor novo começa do zero: carimbo de aviso velho faria a
            // conversa pular direto para o encerramento se ela voltasse para
            // "Aguardando cliente" depois
            ultima_msg_em: agora,
            aguardando_desde: null,
            aviso_inatividade_em: null,
            updated_by: user.id,
          },
        });

        if (body.avisar_cliente) {
          // o cliente fala com o SETOR, não com a pessoa (ver "assumir"): o
          // nome do atendente não vai para o WhatsApp
          const aviso = mudaSetor
            ? `Estou transferindo seu atendimento para o setor ${destino}. Em instantes alguém continua com você. 🔄`
            : `Estou transferindo seu atendimento para outro atendente do setor ${destino}. Em instantes alguém continua com você. 🔄`;
          try {
            const env = await waEnviar(e, c.contato_fone, aviso);
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: { conversa_id: id, direcao: 'out', conteudo: aviso, autor_id: user.id, wa_id: idDaEvolution(env), status: 'enviado' },
            });
          } catch (err) { console.error('[atendimento]', err.message); }
        }
        // trilha interna: quem transferiu, de onde, para onde (e para quem)
        const quem = user.nome || 'Atendente';
        const trilha = !para
          ? `${quem} transferiu de ${c.setor || '—'} para ${destino}`
          : mudaSetor
            ? `${quem} transferiu de ${c.setor || '—'} para ${destino} · atendente ${para.nome || '—'}`
            : `${quem} transferiu para ${para.nome || '—'} (${destino})`;
        await sb(e, 'atend_mensagens', {
          method: 'POST', prefer: 'return=minimal',
          body: { conversa_id: id, direcao: 'sys', autor_id: user.id, conteudo: trilha },
        });

        /* Recado para quem receber.

           O que quem transfere sabe — "já mandou reiniciar o roteador", "o
           cliente é o irmão do titular", "prometi retorno até as 16h" — ia por
           fora: no grupo do WhatsApp, no corredor, ou não ia. Quem pegava a
           conversa começava do zero e perguntava de novo o que o cliente já
           tinha respondido.

           Fica na própria conversa, que é onde o próximo atendente vai estar,
           como mensagem de sistema: ela nunca sai para o WhatsApp — é conversa
           entre a equipe, e o cliente não pode receber isso por engano. */
        const recado = String(body.recado || '').trim().slice(0, 1000);
        let recadoGravado = null;
        if (recado) {
          recadoGravado = true;
          try {
            await sb(e, 'atend_mensagens', {
              method: 'POST', prefer: 'return=minimal',
              body: {
                conversa_id: id, direcao: 'sys', autor_id: user.id,
                autor_nome: user.nome || null, origem: 'recado', conteudo: recado,
              },
            });
          } catch (err) {
            // a transferência já aconteceu; perder o recado em silêncio é que
            // não pode — quem transferiu precisa saber para repassar de outro
            // jeito
            recadoGravado = false;
            console.error('[transferir] recado:', err.message);
          }
        }

        await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true, setor: destino, atendente_id: para ? para.id : null, atendente_nome: para ? para.nome : null, recado_gravado: recadoGravado });
      }

      case 'mensagens.enviar': {
        const id = Number(body.conversa_id);
        const texto = String(body.texto || '').trim();
        if (!id || !texto) return res.status(400).json({ ok: false, error: 'conversa_id e texto obrigatórios' });

        const c = await sbUm(e, `atend_conversas?id=eq.${id}&select=*`);
        if (!c) return res.status(404).json({ ok: false, error: 'Conversa não encontrada.' });
        { const sem = motivoSemAcesso(user, c); if (sem) return res.status(403).json({ ok: false, error: sem }); }

        // responder citando: busca a mensagem original para pegar o wa_id
        let citada = null;
        if (body.responde_a) {
          citada = await sbUm(e,
            `atend_mensagens?id=eq.${Number(body.responde_a)}&conversa_id=eq.${id}&select=id,wa_id,conteudo,direcao`);
        }

        // a mensagem entra na conversa ANTES de ir para o WhatsApp: se o envio
        // falhar ou demorar, ela fica marcada ("não enviada"/"enviando") em
        // vez de sumir da tela — e o atendente sabe que precisa agir
        const linha = await sbUm(e, 'atend_mensagens', {
          method: 'POST',
          body: {
            conversa_id: id, direcao: 'out', conteudo: texto, autor_id: user.id, status: 'enviando',
            responde_a: citada ? citada.id : null,
            quote_texto: citada ? String(citada.conteudo || '').slice(0, 300) : null,
            quote_direcao: citada ? citada.direcao : null,
          },
        });
        const envio = await enviarMensagemGravada(e, linha, c.contato_fone, texto, citada ? {
          quoted: { wa_id: citada.wa_id, texto: citada.conteudo, fromMe: citada.direcao !== 'in' },
        } : {});
        if (envio.falhou) return res.status(502).json({ ok: false, error: envio.erro, mensagem_id: linha.id });
        // atendente humano assumiu: o bot para de responder nesta conversa
        // responder é assumir na prática — registra a assunção se ainda não houve
        const eraFila = c.coluna === 'novos' || c.coluna === 'fila';
        await sb(e, `atend_conversas?id=eq.${id}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            bot_ativo: false,
            coluna: eraFila ? 'atendimento' : c.coluna,
            atendente_id: c.atendente_id || user.id,
            setor: c.setor || user.setor || null,
            assumido_em: c.assumido_em || new Date().toISOString(),
            assumido_por: c.assumido_por || user.id,
            ultima_msg: 'Você: ' + texto.slice(0, 180),
            ultima_msg_em: new Date().toISOString(),
            nao_lidas: 0,
            updated_by: user.id,
          },
        });
        await sb(e, `atend_sessoes?contato_fone=eq.${c.contato_fone}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true, mensagem_id: linha.id, pendente: !!envio.pendente });
      }

      // reenvia uma mensagem que ficou "não enviada" (ou "enviando" há tempo demais)
      case 'mensagens.reenviar': {
        const mid = Number(body.mensagem_id);
        if (!mid) return res.status(400).json({ ok: false, error: 'mensagem_id obrigatório.' });
        const m = await sbUm(e, `atend_mensagens?id=eq.${mid}&select=id,conversa_id,direcao,conteudo,status,erro,status_em,tipo,wa_id,responde_a,created_at`);
        if (!m || m.direcao !== 'out') return res.status(404).json({ ok: false, error: 'Mensagem não encontrada.' });
        const acesso = await conversaDoUsuario(e, user, m.conversa_id, 'id,setor,contato_fone');
        if (acesso.erro) return res.status(acesso.erro).json({ ok: false, error: acesso.msg });
        if (m.wa_id || !['erro', 'enviando'].includes(m.status)) return res.status(400).json({ ok: false, error: 'Esta mensagem já saiu pelo WhatsApp.' });
        // "enviando" sem aviso é envio ainda em curso; com o aviso de demora, o
        // envio daqui já terminou e o atendente pode tentar de novo
        if (m.status === 'enviando' && !m.erro && Date.now() - Date.parse(m.created_at) < 90000) {
          return res.status(400).json({ ok: false, error: 'Ainda está enviando. Espere um pouco antes de reenviar.' });
        }
        if ((m.tipo || 'texto') !== 'texto' || !String(m.conteudo || '').trim()) {
          return res.status(400).json({ ok: false, error: 'Só dá para reenviar mensagem de texto por aqui.' });
        }
        // trava contra dois atendentes no mesmo botão: o status_em lido serve de
        // versão — o primeiro reenvio o troca e o segundo não acha mais a linha
        const versao = m.status_em ? `status_em=eq.${encodeURIComponent(m.status_em)}` : 'status_em=is.null';
        const pegou = await sb(e, `atend_mensagens?id=eq.${mid}&wa_id=is.null&status=eq.${m.status}&${versao}`, {
          method: 'PATCH', body: { status: 'enviando', erro: null, status_em: new Date().toISOString() },
        });
        if (!Array.isArray(pegou) || !pegou.length) return res.status(409).json({ ok: false, error: 'Outra pessoa já está reenviando esta mensagem.' });
        let citada = null;
        if (m.responde_a) citada = await sbUm(e, `atend_mensagens?id=eq.${m.responde_a}&select=wa_id,conteudo,direcao`).catch(() => null);
        const envio = await enviarMensagemGravada(e, m, acesso.c.contato_fone, String(m.conteudo).trim(), citada && citada.wa_id ? {
          quoted: { wa_id: citada.wa_id, texto: citada.conteudo, fromMe: citada.direcao !== 'in' },
        } : {});
        if (envio.falhou) return res.status(502).json({ ok: false, error: envio.erro });
        return res.status(200).json({ ok: true, pendente: !!envio.pendente });
      }

      /* Saúde do WhatsApp: mensagens que saíram e não tiveram NENHUMA
         confirmação de entrega nas últimas 2 horas. Foi o sinal da queda de
         05–06/11: a sessão parou de receber (clientes e "entregue/lido") e
         ninguém percebeu por 16 horas. */
      case 'whatsapp.saude': {
        const agora = Date.now();
        const desde = new Date(agora - 2 * 3600e3).toISOString(), ate = new Date(agora - 4 * 60e3).toISOString();
        const lista = await sb(e, `atend_mensagens?direcao=in.(out,bot)&wa_id=not.is.null`
          + `&created_at=gt.${encodeURIComponent(desde)}&created_at=lt.${encodeURIComponent(ate)}`
          + `&select=status,created_at,conversa_id&order=created_at.asc&limit=400`).catch(() => []) || [];
        const sem = lista.filter(m => m.status === 'enviado' || m.status === 'enviando');
        const confirmadas = lista.filter(m => m.status === 'entregue' || m.status === 'lido').length;
        const conversas = new Set(sem.map(m => m.conversa_id)).size;
        const alerta = sem.length >= 4 && conversas >= 3 && confirmadas === 0;
        return res.status(200).json({ ok: true, alerta, sem_confirmacao: sem.length, conversas, confirmadas,
          desde: alerta ? sem[0].created_at : null });
      }

      // ---- Promoções (Configurações › Promoção) ----
      // Ligada (e dentro da validade) entra sozinha no robô, pelo bloco
      // "promocao" do fluxo, e na IA; desligada sai dos dois na hora.
      case 'promocoes.listar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const [lista, fluxo] = await Promise.all([
          sb(e, 'atend_promocoes?select=*&order=id.desc&limit=200'),
          sbUm(e, 'atend_fluxos?ativo=is.true&select=nome,nodes&limit=1').catch(() => null),
        ]);
        return res.status(200).json({
          ok: true, promocoes: lista || [], agora: new Date().toISOString(),
          // sem o bloco no bot em produção, ligar a promoção não muda nada no robô
          fluxo: fluxo ? { nome: fluxo.nome, tem_bloco: (fluxo.nodes || []).some(n => n.tipo === 'promocao') } : null,
        });
      }

      case 'promocoes.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const titulo = String(body.titulo || '').trim().slice(0, 120);
        const texto = String(body.texto || '').trim().slice(0, 2000);
        if (!titulo) return res.status(400).json({ ok: false, error: 'Dê um nome para a promoção.' });
        if (!texto) return res.status(400).json({ ok: false, error: 'Escreva a mensagem que o robô vai mandar.' });
        let validaAte = null;
        if (body.valida_ate) {
          const d = new Date(body.valida_ate);
          if (isNaN(d.getTime())) return res.status(400).json({ ok: false, error: 'Data de validade inválida.' });
          validaAte = d.toISOString();
        }
        const agora = new Date().toISOString();
        const ligar = body.ativa === true;
        if (ligar && validaAte && validaAte <= agora) {
          return res.status(400).json({ ok: false, error: 'A validade já passou: escolha uma data futura para colocar no ar.' });
        }
        // arte (opcional): link público https de JPG/PNG; vazio ou null tira; sem o campo, não mexe
        let imagem;
        if (body.imagem_url !== undefined) {
          const u = String(body.imagem_url || '').trim();
          if (!u) imagem = null;
          else {
            let ok = false; try { const x = new URL(u); ok = x.protocol === 'https:' && u.length <= 500; } catch { ok = false; }
            if (!ok) return res.status(400).json({ ok: false, error: 'O link da imagem precisa começar com https:// (até 500 caracteres).' });
            imagem = u;
          }
        }
        const id = Number(body.id) || 0;
        const linha = { titulo, texto, valida_ate: validaAte, atualizado_em: agora, atualizado_por: user.id,
          ...(imagem !== undefined ? { imagem_url: imagem } : {}),
          ...(typeof body.ativa === 'boolean' ? { ativa: ligar } : {}) };
        const r = id
          ? await sbUm(e, `atend_promocoes?id=eq.${id}`, { method: 'PATCH', body: linha })
          : await sbUm(e, 'atend_promocoes', { method: 'POST', body: { ...linha, ativa: ligar, criado_por: user.id } });
        if (!r) return res.status(404).json({ ok: false, error: 'Promoção não encontrada.' });
        return res.status(200).json({ ok: true, promocao: r });
      }

      case 'promocoes.ativar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const ligar = body.ativa !== false;
        const atual = await sbUm(e, `atend_promocoes?id=eq.${id}&select=id,valida_ate`);
        if (!atual) return res.status(404).json({ ok: false, error: 'Promoção não encontrada.' });
        if (ligar && atual.valida_ate && new Date(atual.valida_ate).getTime() <= Date.now()) {
          return res.status(400).json({ ok: false, error: 'A validade dessa promoção já passou: mude a data em Editar antes de colocar no ar.' });
        }
        const r = await sbUm(e, `atend_promocoes?id=eq.${id}`, { method: 'PATCH',
          body: { ativa: ligar, atualizado_em: new Date().toISOString(), atualizado_por: user.id } });
        return res.status(200).json({ ok: true, promocao: r });
      }

      case 'promocoes.excluir': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        await sb(e, `atend_promocoes?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      // lista todos os bots (rascunhos + o que está em produção)
      case 'fluxo.listar': {
        const lista = await sb(e, 'atend_fluxos?select=id,nome,ativo,versao,updated_at,nodes&order=ativo.desc,updated_at.desc');
        return res.status(200).json({
          ok: true,
          fluxos: (lista || []).map(f => ({ id: f.id, nome: f.nome, ativo: f.ativo, versao: f.versao, updated_at: f.updated_at, blocos: (f.nodes || []).length })),
        });
      }

      // conteúdo de um bot específico (ou o ativo, se não passar id — mantém o app funcionando)
      case 'fluxo.obter': {
        const f = body.id
          ? await sbUm(e, `atend_fluxos?id=eq.${Number(body.id)}&select=*`)
          : await sbUm(e, 'atend_fluxos?ativo=is.true&select=*&limit=1');
        return res.status(200).json({ ok: true, fluxo: f });
      }

      // cria um bot novo (rascunho, não entra em produção sozinho)
      case 'fluxo.criar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores criam bots.' });
        const nome = String(body.nome || '').trim() || 'Novo bot';
        let nodes = [{ id: 1, tipo: 'inicio', titulo: 'Cliente inicia conversa', texto: '', x: 40, y: 200 }];
        let edges = [];
        if (Array.isArray(body.nodes) && body.nodes.length) {
          nodes = body.nodes; edges = Array.isArray(body.edges) ? body.edges : [];
        } else if (body.duplicar_de) {
          const origem = await sbUm(e, `atend_fluxos?id=eq.${Number(body.duplicar_de)}&select=nodes,edges`);
          if (origem) { nodes = origem.nodes; edges = origem.edges; }
        }
        const f = await sbUm(e, 'atend_fluxos', {
          method: 'POST', body: { nome, nodes, edges, ativo: false, updated_by: user.id },
        });
        return res.status(200).json({ ok: true, fluxo: f });
      }

      // salva o CONTEÚDO (nodes/edges) — nunca mexe em quem está em produção
      case 'fluxo.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores editam bots.' });
        const id = Number(body.id);
        const { nodes, edges } = body;
        if (!id) return res.status(400).json({ ok: false, error: 'id do bot é obrigatório.' });
        if (!Array.isArray(nodes) || !Array.isArray(edges)) {
          return res.status(400).json({ ok: false, error: 'nodes e edges obrigatórios.' });
        }
        if (!nodes.some(n => n.tipo === 'inicio')) {
          return res.status(400).json({ ok: false, error: 'O bot precisa de um bloco de início.' });
        }
        // a tela manda a versão que carregou. Se o bot mudou depois (outra aba,
        // outra pessoa, ou um bloco posto direto no banco), salvar por cima
        // apagaria essa mudança em silêncio — uma aba aberta desde antes da
        // retirada da Black a teria trazido de volta
        const atual = await sbUm(e, `atend_fluxos?id=eq.${id}&select=versao`);
        if (!atual) return res.status(404).json({ ok: false, error: 'Bot não encontrado.' });
        const versaoAtual = Number(atual.versao) || 1;
        if (body.versao != null && Number(body.versao) !== versaoAtual) {
          return res.status(409).json({ ok: false, error: 'Este bot foi alterado em outra tela depois que você o abriu. Recarregue a página (F5) antes de salvar — senão a outra alteração seria apagada.' });
        }
        const f = await sbUm(e, `atend_fluxos?id=eq.${id}`, {
          method: 'PATCH',
          body: { nodes, edges, updated_by: user.id, updated_at: new Date().toISOString(), versao: versaoAtual + 1 },
        });
        return res.status(200).json({ ok: true, fluxo: f });
      }

      case 'fluxo.renomear': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        const nome = String(body.nome || '').trim();
        if (!id || !nome) return res.status(400).json({ ok: false, error: 'id e nome são obrigatórios.' });
        const f = await sbUm(e, `atend_fluxos?id=eq.${id}`, { method: 'PATCH', body: { nome } });
        return res.status(200).json({ ok: true, fluxo: f });
      }

      // publica em produção: só este passa a valer no canal, os demais viram rascunho
      case 'fluxo.ativar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores publicam bots.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id é obrigatório.' });
        const alvo = await sbUm(e, `atend_fluxos?id=eq.${id}&select=nodes`);
        if (!alvo) return res.status(404).json({ ok: false, error: 'Bot não encontrado.' });
        if (!(alvo.nodes || []).some(n => n.tipo === 'inicio')) {
          return res.status(400).json({ ok: false, error: 'Esse bot não tem bloco de início — não pode ser publicado assim.' });
        }
        await sb(e, 'atend_fluxos?ativo=is.true', { method: 'PATCH', body: { ativo: false }, prefer: 'return=minimal' });
        const f = await sbUm(e, `atend_fluxos?id=eq.${id}`, { method: 'PATCH', body: { ativo: true } });
        return res.status(200).json({ ok: true, fluxo: f });
      }

      case 'fluxo.excluir': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id é obrigatório.' });
        const alvo = await sbUm(e, `atend_fluxos?id=eq.${id}&select=ativo`);
        if (alvo && alvo.ativo) {
          return res.status(400).json({ ok: false, error: 'Este bot está em produção — ative outro antes de excluir este.' });
        }
        await sb(e, `atend_fluxos?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      // ===== Integração WhatsApp (Evolution API) — tudo dentro do app, sem terminal =====
      case 'whatsapp.status': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        // o que o monitor (api/whatsapp-monitor.js, a cada 2 min) registrou: quedas, motivo, tempo de resposta
        const monitor = await monitorWhatsapp(e);
        try {
          const r = await fetch(`${e.EVO_URL}/instance/connectionState/${e.EVO_INST}`, { headers: { apikey: e.EVO_KEY } });
          const d = await r.json();
          if (r.status === 404) return res.status(200).json({ ok: true, existe: false, status: 'nao_criada', monitor });
          return res.status(200).json({ ok: true, existe: true, status: d?.instance?.state || d?.state || 'desconhecido', monitor });
        } catch (err) {
          return res.status(200).json({ ok: true, existe: false, status: 'erro', detalhe: err.message, monitor });
        }
      }

      case 'whatsapp.criar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const r0 = await fetch(`${e.EVO_URL}/instance/connectionState/${e.EVO_INST}`, { headers: { apikey: e.EVO_KEY } });
        if (r0.status !== 404) return res.status(200).json({ ok: true, ja_existia: true });
        const r = await fetch(`${e.EVO_URL}/instance/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
          body: JSON.stringify({ instanceName: e.EVO_INST, integration: 'WHATSAPP-BAILEYS', qrcode: true }),
        });
        const d = await r.json();
        if (!r.ok) return res.status(500).json({ ok: false, error: d?.response?.message?.[0] || d?.message || 'Falha ao criar instância.' });
        return res.status(200).json({ ok: true, criada: true });
      }

      case 'whatsapp.qrcode': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const r = await fetch(`${e.EVO_URL}/instance/connect/${e.EVO_INST}`, { headers: { apikey: e.EVO_KEY } });
        const d = await r.json();
        if (!r.ok) return res.status(500).json({ ok: false, error: d?.response?.message?.[0] || d?.message || 'Falha ao gerar QR Code.' });
        const base64bruto = d?.base64 || d?.qrcode?.base64 || null;
        if (!base64bruto) return res.status(200).json({ ok: true, conectado: true }); // já conectado, sem QR novo
        const base64 = base64bruto.includes(',') ? base64bruto.split(',').pop() : base64bruto;
        return res.status(200).json({ ok: true, base64 });
      }

      // Diagnóstico dos vistos: o risquinho de "entregue/lido" só existe se a
      // instância mandar o evento MESSAGES_UPDATE para cá. Como o webhook é
      // configurado fora do app, o sintoma "não mostra que chegou" quase sempre
      // é este evento desmarcado — aqui dá para ver e corrigir sem terminal.
      case 'whatsapp.webhook': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
          return res.status(200).json({ ok: false, error: 'Evolution API não configurada nas variáveis da Vercel.' });
        }
        let cfg = null;
        try {
          const r = await fetchComPrazo(`${e.EVO_URL}/webhook/find/${e.EVO_INST}`,
            { headers: { apikey: e.EVO_KEY } }, 12000);
          if (r.ok) cfg = await r.json().catch(() => null);
        } catch { /* sem config: o painel mostra "não configurado" */ }

        const dados = cfg?.webhook || cfg || {};
        const eventos = (dados.events || dados.Events || []).map(x => String(x).toUpperCase());
        return res.status(200).json({
          ok: true,
          configurado: !!dados.url,
          ativo: dados.enabled !== false && !!dados.url,
          url: dados.url || null,
          eventos,
          recebe_mensagens: eventos.some(x => x.includes('MESSAGES_UPSERT')),
          recebe_vistos: eventos.some(x => x.includes('MESSAGES_UPDATE')),
          tem_secret: !!e.WH_SECRET,
        });
      }

      case 'whatsapp.webhook_salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        if (!e.EVO_URL || !e.EVO_KEY || !e.EVO_INST) {
          return res.status(400).json({ ok: false, error: 'Evolution API não configurada nas variáveis da Vercel.' });
        }
        // preserva a URL que já está lá; a do painel é só o palpite inicial
        let atual = null;
        try {
          const r = await fetchComPrazo(`${e.EVO_URL}/webhook/find/${e.EVO_INST}`,
            { headers: { apikey: e.EVO_KEY } }, 12000);
          if (r.ok) atual = await r.json().catch(() => null);
        } catch { /* segue com a URL informada */ }

        const dados = atual?.webhook || atual || {};
        const url = String(dados.url || body.url || '').trim();
        if (!/^https?:\/\//.test(url)) {
          return res.status(400).json({ ok: false, error: 'URL do webhook inválida.' });
        }

        // mantém o que já estava marcado e garante os três que o MoviTalk usa
        const EVENTOS = ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'SEND_MESSAGE'];
        const eventos = Array.from(new Set([
          ...(dados.events || []).map(x => String(x).toUpperCase()),
          ...EVENTOS,
        ]));

        const headers = { ...(dados.headers || {}) };
        if (e.WH_SECRET) headers['x-atend-secret'] = e.WH_SECRET;

        const corpo = {
          enabled: true, url, headers,
          webhookByEvents: false, byEvents: false,
          webhookBase64: false, base64: false,
          events: eventos,
        };
        // a Evolution mudou o formato entre versões: o corpo aninhado é o atual,
        // o plano é o antigo. Tenta os dois antes de dizer que falhou.
        let erro = null;
        for (const payload of [{ webhook: corpo }, corpo]) {
          try {
            const r = await fetchComPrazo(`${e.EVO_URL}/webhook/set/${e.EVO_INST}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', apikey: e.EVO_KEY },
              body: JSON.stringify(payload),
            }, 15000);
            if (r.ok) { erro = null; break; }
            erro = `Evolution ${r.status}: ${(await r.text()).slice(0, 200)}`;
          } catch (err) {
            erro = String(err.message).slice(0, 200);
          }
        }
        if (erro) return res.status(200).json({ ok: false, error: erro });
        return res.status(200).json({ ok: true, url, eventos });
      }

      case 'whatsapp.desconectar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        await fetch(`${e.EVO_URL}/instance/logout/${e.EVO_INST}`, { method: 'DELETE', headers: { apikey: e.EVO_KEY } });
        return res.status(200).json({ ok: true });
      }

      // ===== Base de conhecimento da IA (só admin) =====
      case 'ia.base.listar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const desde = new Date(Date.now() - 30 * 864e5).toISOString();
        const semana = new Date(Date.now() - 7 * 864e5).toISOString();
        const [itens, emAnalise, decisoes, notas, negativos, lidas, cfgRow] = await Promise.all([
          sb(e, 'atend_ia_base?status=eq.aprovado&select=*&order=tipo.asc,id.desc&limit=1000'),
          sb(e, 'atend_ia_base?status=eq.sugerido&select=*&order=id.asc&limit=200'),
          // o que a IA decidiu sozinha na semana (e o que um admin desfez)
          sb(e, `atend_ia_base?origem=eq.automatico&revisado_em=gte.${encodeURIComponent(semana)}&decisao=neq.mantido`
            + '&select=id,tipo,titulo,conteudo,setor,status,decisao,motivo,revisado_em,vezes,usos,conversa_id,fixo,ativo&order=revisado_em.desc&limit=200').catch(() => []),
          sb(e, `atend_ia_feedback?created_at=gte.${encodeURIComponent(desde)}&select=nota`),
          sb(e, 'atend_ia_feedback?nota=eq.-1&correcao_id=is.null&select=id,mensagem,resposta,acao,setor,comentario,created_at&order=created_at.desc&limit=20'),
          sb(e, `atend_ia_aprendizado?processado_em=gte.${encodeURIComponent(semana)}&pulada=is.false&select=conversa_id`).catch(() => []),
          sbUm(e, 'atend_config?id=eq.1&select=dados').catch(() => null),
        ]);
        const pos = (notas || []).filter(x => x.nota > 0).length, neg = (notas || []).filter(x => x.nota < 0).length;
        const dec = decisoes || [], conta = (...ks) => dec.filter(x => ks.includes(x.decisao)).length;
        return res.status(200).json({ ok: true, itens: itens || [], resumo: { positivas: pos, negativas: neg }, negativos: negativos || [],
          // "sugestoes" fica para a tela antiga (aberta antes da atualização)
          sugestoes: emAnalise || [], decisoes: dec.slice(0, 60),
          ia_ativa: !(cfgRow && cfgRow.dados && cfgRow.dados.ia_ativa === false),
          aprendizado: { ativo: !(cfgRow && cfgRow.dados && cfgRow.dados.ia_aprender_ativo === false), lidas: (lidas || []).length,
            em_analise: (emAnalise || []).length, aprendidos: conta('aprendido', 'voltou'), descartados: conta('repetido', 'descartado'),
            sem_uso: conta('sem_uso'), dias_sem_uso: IA_CURADORIA.podarDias } });
      }

      case 'ia.base.salvar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const tipo = String(body.tipo || '');
        if (!['fato', 'regra', 'exemplo'].includes(tipo)) return res.status(400).json({ ok: false, error: 'Tipo inválido (fato, regra ou exemplo).' });
        const conteudo = String(body.conteudo || '').trim().slice(0, 2000);
        const titulo = String(body.titulo || '').trim().slice(0, 500) || null;
        if (!conteudo) return res.status(400).json({ ok: false, error: tipo === 'exemplo' ? 'Escreva a resposta ideal.' : 'Escreva o conteúdo.' });
        if (tipo === 'exemplo' && !titulo) return res.status(400).json({ ok: false, error: 'Escreva a mensagem do cliente do exemplo.' });
        // setor só faz sentido no exemplo, e tem de ser um setor do cliente
        let setor = null;
        if (tipo === 'exemplo' && body.setor) {
          const ok = ((await sb(e, 'atend_setores?ativo=is.true&select=*')) || []).filter(x => x.interno !== true).map(x => x.nome);
          setor = ok.find(x => x.toLowerCase() === String(body.setor).trim().toLowerCase()) || null;
          if (!setor) return res.status(400).json({ ok: false, error: `Setor "${body.setor}" não existe. Use: ${ok.join(', ')}.` });
        }
        const origem = ['manual', 'teste', 'conversa'].includes(body.origem) ? body.origem : 'manual';
        const linha = { tipo, titulo, conteudo, setor, ativo: body.ativo !== false, updated_by: user.id, updated_at: new Date().toISOString() };
        const id = Number(body.id) || 0;
        // o que o admin edita fica fixo: a curadoria automática não descarta mais
        const r = id
          ? await sbUm(e, `atend_ia_base?id=eq.${id}`, { method: 'PATCH', body: { ...linha, fixo: true } })
          : await sbUm(e, 'atend_ia_base', { method: 'POST', body: { ...linha, status: 'aprovado', origem, created_by: user.id } });
        if (!r) return res.status(404).json({ ok: false, error: 'Item não encontrado.' });
        return res.status(200).json({ ok: true, item: r });
      }

      /* O admin desfaz uma decisão da IA: restaurar (volta a valer, podendo
         vir editado) ou descartar (não volta a ser aprendido). O que ele
         decide fica fixo: a curadoria automática não mexe mais. */
      case 'ia.base.revisar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        const atual = await sbUm(e, `atend_ia_base?id=eq.${id}&select=*`);
        if (!atual) return res.status(404).json({ ok: false, error: 'Item não encontrado.' });
        const agora = new Date().toISOString();
        const patch = { status: body.aprovar ? 'aprovado' : 'descartado', ativo: true, fixo: !!body.aprovar, decisao: 'admin',
          revisado_por: 'admin', revisado_em: agora, motivo: null, ...(body.aprovar ? { usado_em: agora } : {}),
          updated_by: user.id, updated_at: agora };
        if (body.aprovar) {
          if ('conteudo' in body) {
            const c = String(body.conteudo || '').trim().slice(0, 2000);
            if (!c) return res.status(400).json({ ok: false, error: 'O conteúdo não pode ficar vazio.' });
            patch.conteudo = c;
          }
          if ('titulo' in body) patch.titulo = String(body.titulo || '').trim().slice(0, 500) || null;
          if ('setor' in body && atual.tipo === 'exemplo') {
            if (!body.setor) patch.setor = null;
            else {
              const ok = ((await sb(e, 'atend_setores?ativo=is.true&select=*')) || []).filter(x => x.interno !== true).map(x => x.nome);
              patch.setor = ok.find(x => x.toLowerCase() === String(body.setor).trim().toLowerCase()) || null;
            }
          }
        }
        await sb(e, `atend_ia_base?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: patch });
        return res.status(200).json({ ok: true, status: patch.status });
      }

      case 'ia.uso': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const agora = Date.now();
        const dias = Array.from({ length: 7 }, (_, i) => diaEmMossoro(new Date(agora - (6 - i) * 864e5)));
        const [linhas, limites] = await Promise.all([
          sb(e, `groq_uso?dia=gte.${dias[0]}&select=*&order=dia.asc&limit=2000`),
          sb(e, 'groq_limites?select=*'),
        ]);
        return res.status(200).json({ ok: true, ...resumoUsoGroq(linhas || [], limites || [],
          { hoje: dias[6], dias, chat: groqModelos(process.env), audio: groqModelosAudio(process.env) }) });
      }

      case 'ia.base.ativar': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        await sb(e, `atend_ia_base?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal',
          body: { ativo: body.ativo !== false, fixo: true, updated_by: user.id, updated_at: new Date().toISOString() } });
        return res.status(200).json({ ok: true });
      }

      case 'ia.base.remover': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const id = Number(body.id);
        if (!id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
        await sb(e, `atend_ia_base?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
        return res.status(200).json({ ok: true });
      }

      /* 👍/👎 numa resposta da IA. Com `correcao`, a resposta certa vira um
         exemplo da base — é ela que a IA vai seguir da próxima vez. */
      case 'ia.feedback': {
        if (!user.admin) return res.status(403).json({ ok: false, error: 'Apenas administradores.' });
        const nota = Number(body.nota) > 0 ? 1 : -1;
        const mensagem = String(body.mensagem || '').trim().slice(0, 800);
        if (!mensagem) return res.status(400).json({ ok: false, error: 'Falta a mensagem do cliente.' });
        let correcaoId = null;
        const corr = body.correcao;
        if (corr && String(corr.conteudo || '').trim()) {
          let setor = null;
          if (corr.setor) {
            const ok = ((await sb(e, 'atend_setores?ativo=is.true&select=*')) || []).filter(x => x.interno !== true).map(x => x.nome);
            setor = ok.find(x => x.toLowerCase() === String(corr.setor).trim().toLowerCase()) || null;
          }
          const ex = await sbUm(e, 'atend_ia_base', { method: 'POST', body: {
            tipo: 'exemplo', titulo: mensagem, conteudo: String(corr.conteudo).trim().slice(0, 2000), setor,
            origem: 'teste', created_by: user.id, updated_by: user.id } });
          correcaoId = ex ? ex.id : null;
        }
        // corrigindo um 👎 que já estava na lista "para revisar": só liga a
        // correção a ele, sem contar uma nota nova
        if (Number(body.feedback_id)) {
          if (correcaoId) await sb(e, `atend_ia_feedback?id=eq.${Number(body.feedback_id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { correcao_id: correcaoId } });
          return res.status(200).json({ ok: true, correcao_id: correcaoId });
        }
        await sb(e, 'atend_ia_feedback', { method: 'POST', prefer: 'return=minimal', body: {
          mensagem, resposta: String(body.resposta || '').slice(0, 2000) || null,
          // "decisao", não "acao": no corpo do pedido, "acao" é o nome da ação da API
          acao: ['responder', 'encaminhar', 'ignorar'].includes(body.decisao) ? body.decisao : null,
          setor: body.setor ? String(body.setor).slice(0, 60) : null,
          nota, comentario: String(body.comentario || '').trim().slice(0, 1000) || null,
          correcao_id: correcaoId, origem: 'teste', created_by: user.id } });
        return res.status(200).json({ ok: true, correcao_id: correcaoId });
      }

      // dry-run: testa o fluxo sem WhatsApp e sem gravar nada
      case 'fluxo.simular': {
        const fluxo = body.fluxo || await sbUm(e, 'atend_fluxos?ativo=is.true&select=*&limit=1');
        if (!fluxo) return res.status(400).json({ ok: false, error: 'Nenhum fluxo ativo.' });
        const conversaFake = { id: 0, contato_fone: '5500000000000', contato_nome: 'Teste', setor: null, cliente_ixc_id: body.cliente_ixc_id || null };
        const out = await rodarFluxo(e, {
          fluxo,
          sessao: body.sessao || null,
          conversa: conversaFake,
          texto: String(body.texto || ''),
          // o teste mostra as promoções que estão no ar de verdade (só leitura)
          promocoesAtivas: () => lerPromocoesNoAr(e).catch(() => []),
        });
        return res.status(200).json({ ok: true, respostas: out.enviar, sessao: out.sessao, patch: out.patch, logs: out.logs });
      }

      default:
        return res.status(400).json({ ok: false, error: `Ação desconhecida: ${acao || '(vazia)'}` });
    }

  } catch (err) {
    console.error('[atendimento]', err);
    return res.status(err.status || 500).json({ ok: false, error: err.message });
  }
}

// mede a CPU desta rota (api/_cpu.js) — para o plano da Vercel não estourar
export default medirCpu('atendimento', handler);
