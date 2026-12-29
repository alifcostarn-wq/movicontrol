/* O QUE VEIO DENTRO DE UMA MENSAGEM DO WHATSAPP
   ----------------------------------------------------------------------------
   O webhook só conhecia texto, foto, áudio, vídeo, arquivo, figurinha e
   localização. O resto — contato, enquete, mensagem com botões de outra
   empresa, visualização única, conversa com mensagens temporárias — entrava
   com o texto vazio: um balão em branco na conversa (94 até 29/12/2026), e o
   atendente sem saber que o cliente tinha mandado alguma coisa.

   Duas saídas, separadas de propósito:
     • abrirMensagem: a mensagem sem o "envelope". Quem escreve numa conversa
       com mensagens temporárias manda TEXTO dentro de um envelope — é texto do
       cliente, e vale para o robô como qualquer outro (textoDoCliente).
     • descreverMensagem: como mostrar o que NÃO é texto do cliente. Só aparece
       no balão. O robô continua sem responder a contato, enquete ou propaganda
       com botões: dois robôs conversando não acabam nunca.

   Funções puras: não falam com o banco nem com a Evolution. */

const FUSO = 'America/Fortaleza';

// a mensagem de verdade vem dentro de { <envelope>: { message: {...} } }
const ENVELOPES = ['ephemeralMessage', 'documentWithCaptionMessage', 'associatedChildMessage', 'lottieStickerMessage',
  'groupMentionedMessage', 'botInvokeMessage', 'pollCreationMessageV4', 'pollCreationOptionImageMessage', 'eventCoverImage',
  'editedMessage'];
const VER_UMA_VEZ = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];

// avisos internos do WhatsApp: não são mensagem de ninguém
const TECNICAS = new Set(['protocolMessage', 'senderKeyDistributionMessage', 'fastRatchetKeySenderKeyDistributionMessage',
  'pinInChatMessage', 'keepInChatMessage', 'encReactionMessage', 'messageHistoryBundle', 'messageHistoryNotice',
  'scheduledCallEditMessage', 'stickerSyncRmrMessage', 'deviceSentMessage']);

const objeto = v => (v && typeof v === 'object' ? v : null);
const conteudos = msg => Object.keys(objeto(msg) || {}).filter(k => k !== 'messageContextInfo' && msg[k] != null);

function txt(v, max = 1500) {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}
// número que pode vir como 12, "12" ou { low, high }
function num(v) {
  if (v && typeof v === 'object' && 'low' in v) v = (Number(v.high) || 0) * 4294967296 + (Number(v.low) >>> 0);
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function dinheiro(mil, moeda) {
  const n = num(mil) / 1000;
  if (!(n > 0)) return '';
  try { return n.toLocaleString('pt-BR', { style: 'currency', currency: moeda || 'BRL' }); }
  catch { return `R$ ${n.toFixed(2).replace('.', ',')}`; }
}
function quando(v) {
  let ms = num(v);
  if (!(ms > 0)) return '';
  if (ms < 1e12) ms *= 1000;
  return new Date(ms).toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(', ', ' às ');
}
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const linhas = (...partes) => partes.flat(3).filter(Boolean).join('\n');

/* Tira o envelope. Devolve { msg, umaVez, caminho }: `umaVez` diz o que era
   (foto, vídeo ou áudio) quando é visualização única — e aí `msg` vem vazia de
   propósito, para a foto que o cliente mandou para ser vista uma vez não virar
   uma foto comum guardada aqui. */
export function abrirMensagem(bruta) {
  let msg = objeto(bruta) || {}, unica = false;
  const caminho = [];
  for (let i = 0; i < 6; i++) {
    const k = [...ENVELOPES, ...VER_UMA_VEZ].find(x => objeto(msg[x]) && objeto(msg[x].message));
    if (!k) break;
    caminho.push(k);
    if (VER_UMA_VEZ.includes(k)) unica = true;
    msg = msg[k].message;
  }
  const midia = !unica ? null : msg.imageMessage ? 'foto' : msg.videoMessage || msg.ptvMessage ? 'vídeo' : msg.audioMessage ? 'áudio' : null;
  return midia ? { msg: {}, umaVez: midia, caminho } : { msg, umaVez: null, caminho };
}

/* Só aviso interno (fixou uma mensagem, trocou a chave da conversa…): não é
   mensagem, então não abre conversa nem vira balão. */
export function ehAvisoTecnico(msg) {
  const ks = conteudos(msg);
  return ks.length > 0 && ks.every(k => TECNICAS.has(k));
}

/* O que o cliente ESCREVEU ou ESCOLHEU: vale para o robô. */
export function textoDoCliente(msg) {
  const m = objeto(msg) || {};
  return String(
    m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.ptvMessage?.caption
    || m.buttonsResponseMessage?.selectedDisplayText
    || m.templateButtonReplyMessage?.selectedDisplayText
    || m.listResponseMessage?.title
    || m.interactiveResponseMessage?.body?.text
    || ''
  ).trim();
}

/* Que tipo de arquivo é ('texto' quando não é arquivo). */
export function tipoDaMensagem(msg) {
  const m = objeto(msg) || {};
  if (m.locationMessage || m.liveLocationMessage) return 'localizacao';
  if (m.stickerMessage) return 'figurinha';
  if (m.imageMessage) return 'imagem';
  if (m.audioMessage) return 'audio';
  // o WhatsApp manda GIF como vídeo com gifPlayback: sem isso vira vídeo comum
  if (m.videoMessage) return m.videoMessage.gifPlayback ? 'gif' : 'video';
  if (m.ptvMessage) return 'video';               // o recado em vídeo redondo
  if (m.documentMessage) return 'documento';
  return 'texto';
}

// ---- contato compartilhado -------------------------------------------------
function contato(c) {
  const vcard = String(c?.vcard || '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  const campos = vcard.split('\n');
  const fn = (campos.find(l => /^FN[;:]/i.test(l)) || '').replace(/^FN[^:]*:/i, '');
  const nome = txt(c?.displayName || fn, 120) || 'sem nome';
  const fones = [...new Set(campos.filter(l => /^(item\d+\.)?TEL[;:]/i.test(l)).map(l => txt(l.slice(l.indexOf(':') + 1), 30)).filter(Boolean))];
  return linhas(`👤 *Contato:* ${nome}`, fones.slice(0, 4));
}

// ---- enquete ---------------------------------------------------------------
function enquete(p) {
  const opcoes = (Array.isArray(p?.options) ? p.options : []).map(o => txt(o?.optionName, 120)).filter(Boolean);
  return linhas(`📊 *Enquete:* ${txt(p?.name, 400) || 'sem título'}`, opcoes.slice(0, 12).map(o => `▫️ ${o}`));
}

// ---- mensagem com botões (outra empresa, banco, robô) ------------------------
const botao = (nome, extra) => { const n = txt(nome, 80); return n ? `🔘 ${n}${extra ? `: ${txt(extra, 300)}` : ''}` : ''; };
function dados(json) { try { return objeto(JSON.parse(String(json || ''))) || {}; } catch { return {}; } }

/* O botão "Pix" do WhatsApp (mandar a chave Pix) chega como mensagem com botões. */
function chavePix(p) {
  const lista = Array.isArray(p.payment_settings) ? p.payment_settings : [];
  for (const s of lista) {
    const fixa = objeto(s?.pix_static_code), dinamica = objeto(s?.pix_dynamic_code);
    if (fixa?.key) return linhas(`💠 *Pix* de ${txt(fixa.merchant_name, 120) || 'sem nome'}`, `Chave: ${txt(fixa.key, 120)}`);
    if (dinamica?.code) return linhas(`💠 *Pix copia e cola*${dinamica.merchant_name ? ` de ${txt(dinamica.merchant_name, 120)}` : ''}`, txt(dinamica.code, 600));
  }
  return '';
}
function botoesNativos(nf) {
  return (Array.isArray(nf?.buttons) ? nf.buttons : []).slice(0, 12).map(b => {
    const p = dados(b?.buttonParamsJson);
    return chavePix(p) || botao(p.display_text || p.title || p.flow_cta, p.url || p.phone_number || p.copy_code);
  });
}
function comBotoes(i) {
  const cabeca = objeto(i?.header) || {};
  const cartoes = (Array.isArray(i?.carouselMessage?.cards) ? i.carouselMessage.cards : []).slice(0, 10).map(c => comBotoes(c));
  return linhas(cabeca.title && `*${txt(cabeca.title, 200)}*`, txt(cabeca.subtitle, 200), txt(i?.body?.text), txt(i?.footer?.text, 300),
    botoesNativos(i?.nativeFlowMessage), cartoes);
}
function modelo(t) {
  if (t?.interactiveMessageTemplate) return comBotoes(t.interactiveMessageTemplate);
  const h = objeto(t?.hydratedTemplate) || objeto(t?.hydratedFourRowTemplate) || {};
  return linhas(h.hydratedTitleText && `*${txt(h.hydratedTitleText, 200)}*`, txt(h.hydratedContentText), txt(h.hydratedFooterText, 300),
    (Array.isArray(h.hydratedButtons) ? h.hydratedButtons : []).slice(0, 12).map(b =>
      botao(b?.quickReplyButton?.displayText) || botao(b?.urlButton?.displayText, b?.urlButton?.url) || botao(b?.callButton?.displayText, b?.callButton?.phoneNumber)));
}
function lista(l) {
  const itens = (Array.isArray(l?.sections) ? l.sections : []).flatMap(s => (Array.isArray(s?.rows) ? s.rows : []).map(r => botao(r?.title)));
  return linhas(l?.title && `*${txt(l.title, 200)}*`, txt(l?.description), txt(l?.footerText, 300), itens.slice(0, 15));
}
function botoesAntigos(b) {
  return linhas(b?.text && `*${txt(b.text, 200)}*`, txt(b?.contentText), txt(b?.footerText, 300),
    (Array.isArray(b?.buttons) ? b.buttons : []).slice(0, 12).map(x => botao(x?.buttonText?.displayText)));
}
const nota = n => txt(textoDoCliente(n?.message || n), 400);

// ---- o que aparece para cada tipo --------------------------------------------
const COMO_MOSTRAR = {
  contactMessage: m => contato(m),
  contactsArrayMessage: m => linhas((Array.isArray(m.contacts) ? m.contacts : []).slice(0, 10).map(contato)) || '👤 *Contatos*',
  pollCreationMessage: enquete, pollCreationMessageV2: enquete, pollCreationMessageV3: enquete, pollCreationMessageV5: enquete, pollCreationMessageV6: enquete,
  pollUpdateMessage: m => {
    const votos = (Array.isArray(m.vote?.selectedOptions) ? m.vote.selectedOptions : []).filter(x => typeof x === 'string').map(x => txt(x, 120)).filter(Boolean);
    return votos.length ? `🗳️ *Votou na enquete:* ${votos.join(', ')}` : '🗳️ Respondeu a uma enquete.';
  },
  pollResultSnapshotMessage: m => `📊 *Resultado da enquete:* ${txt(m.name, 400) || 'sem título'}`,
  interactiveMessage: m => comBotoes(m) || '🔘 Mensagem com botões.',
  templateMessage: m => modelo(m) || '🔘 Mensagem automática de uma empresa.',
  highlyStructuredMessage: m => modelo(m.hydratedHsm) || '🔘 Mensagem automática de uma empresa.',
  buttonsMessage: m => botoesAntigos(m) || '🔘 Mensagem com botões.',
  listMessage: m => lista(m) || '🔘 Mensagem com lista de opções.',
  albumMessage: m => {
    const f = num(m.expectedImageCount), v = num(m.expectedVideoCount);
    const quais = [f > 0 && plural(f, 'foto', 'fotos'), v > 0 && plural(v, 'vídeo', 'vídeos')].filter(Boolean).join(' e ');
    return `🖼️ Álbum${quais ? ` com ${quais}` : ' de fotos'}`;
  },
  groupInviteMessage: m => linhas(`👥 *Convite para o grupo:* ${txt(m.groupName, 120) || 'sem nome'}`, txt(m.caption, 400)),
  newsletterAdminInviteMessage: m => linhas(`📢 *Convite para o canal:* ${txt(m.newsletterName, 120) || 'sem nome'}`, txt(m.caption, 400)),
  newsletterFollowerInviteMessageV2: m => linhas(`📢 *Convite para o canal:* ${txt(m.newsletterName, 120) || 'sem nome'}`, txt(m.caption, 400)),
  eventMessage: m => linhas(`📅 *Evento${m.isCanceled ? ' cancelado' : ''}:* ${txt(m.name, 200) || 'sem nome'}`, quando(m.startTime),
    txt(m.location?.name || m.location?.address, 200), txt(m.description, 600)),
  encEventResponseMessage: () => '📅 Respondeu a um evento.',
  orderMessage: m => linhas(`🛒 *Pedido pelo catálogo*${num(m.itemCount) > 0 ? `: ${plural(num(m.itemCount), 'item', 'itens')}` : ''}`,
    dinheiro(m.totalAmount1000, m.totalCurrencyCode), txt(m.message, 600)),
  productMessage: m => linhas(`🛍️ *Produto:* ${txt(m.product?.title, 200) || 'sem nome'}`, dinheiro(m.product?.priceAmount1000, m.product?.currencyCode), txt(m.body || m.product?.description, 600)),
  requestPaymentMessage: m => linhas(`💰 *Pedido de pagamento*${dinheiro(m.amount1000, m.currencyCodeIso4217) ? `: ${dinheiro(m.amount1000, m.currencyCodeIso4217)}` : ''}`, nota(m.noteMessage)),
  sendPaymentMessage: m => linhas('💰 *Pagamento pelo WhatsApp*', nota(m.noteMessage)),
  declinePaymentRequestMessage: () => '💰 Recusou o pedido de pagamento.',
  cancelPaymentRequestMessage: () => '💰 Cancelou o pedido de pagamento.',
  paymentInviteMessage: () => '💰 Convite para pagar pelo WhatsApp.',
  invoiceMessage: m => linhas('🧾 *Cobrança*', txt(m.note, 600)),
  scheduledCallCreationMessage: m => linhas(`📞 *Ligação marcada:* ${txt(m.title, 200) || 'sem título'}`, quando(m.scheduledTimestampMs)),
  // o nome tem três "s" no próprio WhatsApp
  callLogMesssage: m => `📞 Ligação de ${m.isVideo ? 'vídeo' : 'voz'}`,
  callLogMessage: m => `📞 Ligação de ${m.isVideo ? 'vídeo' : 'voz'}`,
  stickerPackMessage: m => `🎨 *Pacote de figurinhas:* ${txt(m.name, 120) || 'sem nome'}`,
  secretEncryptedMessage: () => '✏️ Mudou uma mensagem que já tinha mandado. Veja no celular da empresa.',
  placeholderMessage: () => '🔒 Mensagem que só abre no celular da empresa.',
};
const DESCONHECIDA = '⚠️ Mensagem de um tipo que o MoviTalk ainda não mostra. Veja no celular da empresa.';

/* Como mostrar o que não é texto nem arquivo. Nunca devolve vazio.
   `tipo` é o nome interno, para contar o que ainda não sabemos mostrar. */
export function descreverMensagem(msg, umaVez = null) {
  if (umaVez) return { tipo: 'visualizacao_unica', texto: `👁️ ${umaVez[0].toUpperCase()}${umaVez.slice(1)} de visualização única. Só abre no celular da empresa.` };
  const m = objeto(msg) || {};
  const k = conteudos(m).find(x => Object.hasOwn(COMO_MOSTRAR, x));
  if (k) {
    let texto = '';
    try { texto = txt(COMO_MOSTRAR[k](objeto(m[k]) || {}), 3000); } catch { /* formato inesperado: cai no aviso */ }
    if (texto) return { tipo: k, texto };
  }
  // apagou ou mandou só espaço: existe a mensagem, não existe o que ler
  if (!conteudos(m).length || ('conversation' in m) || m.extendedTextMessage) return { tipo: 'vazia', texto: '(mensagem sem texto)' };
  return { tipo: 'desconhecida', nome: conteudos(m)[0].slice(0, 60), texto: DESCONHECIDA };
}

/* O nome do tipo, sem conteúdo: para as contagens. */
export function nomeDoTipo(bruta) {
  const { msg, umaVez, caminho } = abrirMensagem(bruta);
  const fim = umaVez || conteudos(msg).join('+') || 'vazia';
  return [...caminho, fim].join('>').slice(0, 120);
}
