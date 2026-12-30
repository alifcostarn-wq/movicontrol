// ════════════════════════════════════════════════════════════════
// moviTec — notificações no celular do técnico (chamado por api/push.js)
//
//   tec_config  → a chave pública (para o aparelho se inscrever) e se o
//                 servidor consegue enviar (só sim/não)
//   tec_enviar  → só o banco chama (token da tabela campo_notif_config):
//                 pega a fila campo_notif, confere cada aviso com a OS como
//                 ela está AGORA, junta por técnico e envia uma notificação.
//
// A notificação leva só o número da OS (nada do cliente na tela bloqueada).
// ════════════════════════════════════════════════════════════════
const crypto = require('crypto');
const wp = require('./_webpush.js');

const ABERTAS = ['aberta', 'assumida', 'executando', 'andamento'];
const hojeAqui = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);   // Fortaleza, UTC-3
const num = os => '#' + String((os && (os.numero || os.id)) || '?').padStart(4, '0');
const diaMes = d => (/^\d{4}-\d{2}-\d{2}/.test(String(d || '')) ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}` : 'outro dia');

function tokenConfere(recebido, esperado) {
  const a = Buffer.from(String(recebido || '')), b = Buffer.from(String(esperado || ''));
  return a.length >= 20 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// o aviso ainda vale? (a OS pode ter mudado de novo antes do envio)
function aindaVale(ev, os, hoje) {
  const T = String(ev.tecnico_id);
  const doTec = os && String(os.tecnico_id) === T, aberta = os && ABERTAS.includes(os.status);
  const hojeOuAntes = os && (!os.data || os.data <= hoje);
  switch (ev.tipo) {
    case 'teste': return true;
    case 'nova': return doTec && aberta && hojeOuAntes;
    case 'saiu': return !os || !doTec;
    case 'cancelada': return !os || !doTec || !aberta;
    case 'reagendada': return !!os && os.status === 'reagendada';
    case 'adiada': return doTec && aberta && !!os.data && os.data > hoje;
    case 'urgente': return doTec && aberta && hojeOuAntes && os.prioridade === 'alta';
    case 'lembrete': return doTec && ['executando', 'andamento'].includes(os.status);
    case 'mensagem': return !!doTec;                    // recado da central (lido no app, o banco já tira da fila)
    default: return false;
  }
}

const SAI = ['saiu', 'cancelada', 'reagendada', 'adiada'];
const ORDEM = ['nova', 'cancelada', 'saiu', 'reagendada', 'adiada', 'urgente', 'lembrete'];
// um aviso por OS: "nova" e "saiu" da mesma OS no mesmo lote se anulam (o técnico nem chegou a ver);
// das que sobram, o aviso mais importante que ainda vale
function porOs(avisos, vale) {
  const grupos = new Map();
  for (const a of avisos) { const k = String(a.os_id); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(a); }
  const fica = [];
  for (const g of grupos.values()) {
    const tipos = new Set(g.map(a => a.tipo));
    if (tipos.has('nova') && SAI.some(t => tipos.has(t))) continue;
    const bons = g.filter(vale).sort((x, y) => ORDEM.indexOf(x.tipo) - ORDEM.indexOf(y.tipo));
    if (bons.length) fica.push(bons[0]);
  }
  return fica;
}

const ROTULO = {
  nova: ['nova', 'novas'], cancelada: ['retirada', 'retiradas'], saiu: ['passou para outro técnico', 'passaram para outro técnico'],
  reagendada: ['reagendada pelo escritório', 'reagendadas pelo escritório'], adiada: ['mudou de dia', 'mudaram de dia'],
  urgente: ['agora com prioridade alta', 'agora com prioridade alta'], lembrete: ['em execução há muito tempo', 'em execução há muito tempo'],
};
// a notificação de um técnico (só número da OS, nada do cliente)
function mensagem(itens, horasLembrete) {
  if (!itens.length) return null;
  const reais = itens.filter(i => i.tipo !== 'teste');
  if (!reais.length) return { titulo: 'moviTec', texto: '🔔 Teste: as notificações do moviTec estão funcionando neste aparelho.', tag: 'movitec-teste' };
  if (reais.length === 1) {
    const { tipo, os } = reais[0], n = num(os), tag = `movitec-os-${os ? os.id : 'x'}`;
    switch (tipo) {
      case 'nova': return { titulo: 'Nova OS para hoje', texto: `OS ${n}${os && os.prioridade === 'alta' ? ' · prioridade alta' : ''}. Toque para abrir o moviTec.`, tag };
      case 'saiu': return { titulo: 'OS saiu da sua rota', texto: `A OS ${n} passou para outro técnico.`, tag };
      case 'cancelada': return { titulo: 'OS retirada', texto: `A OS ${n} foi retirada da sua rota pelo escritório.`, tag };
      case 'reagendada': return { titulo: 'OS reagendada', texto: `O escritório reagendou a OS ${n}. Ela saiu da rota de hoje.`, tag };
      case 'adiada': return { titulo: 'OS mudou de dia', texto: `A OS ${n} foi passada para ${diaMes(os && os.data)}.`, tag };
      case 'urgente': return { titulo: 'OS com prioridade alta', texto: `A OS ${n} agora é prioridade alta.`, tag };
      case 'lembrete': return { titulo: `OS em execução há mais de ${horasLembrete} h`, texto: `A OS ${n} continua em execução. Se você já finalizou sem sinal, abra o moviTec com internet para enviar.`, tag };
    }
  }
  const partes = [];
  for (const tipo of ORDEM) {
    const d = reais.filter(i => i.tipo === tipo);
    if (!d.length) continue;
    const nums = d.slice(0, 3).map(i => num(i.os)).join(', ') + (d.length > 3 ? ', …' : '');
    partes.push(`${d.length} ${ROTULO[tipo][d.length === 1 ? 0 : 1]} (${nums})`);
  }
  return { titulo: `${reais.length} mudanças nas suas OS`, texto: partes.join(' · '), tag: `movitec-lote-${Date.now()}` };
}

// recados da central: uma notificação só deles (o texto do recado não sai na tela bloqueada)
function recado(itens) {
  const oss = [...new Map(itens.map(i => [String(i.os_id), i.os])).values()].filter(Boolean);
  if (!oss.length) return null;
  if (oss.length === 1) return { titulo: 'Mensagem da central', texto: `Tem mensagem para você na OS ${num(oss[0])}. Toque para ler.`, tag: `movitec-msg-${oss[0].id}`, conversa: oss[0].id };
  return { titulo: 'Mensagens da central', texto: `Tem mensagem para você nas OS ${oss.slice(0, 4).map(num).join(', ')}${oss.length > 4 ? '…' : ''}.`, tag: 'movitec-msg', conversa: null };
}

// a chave privada de envio é mesmo o par da pública? (só sim/não; nada da chave sai daqui)
function chavesCombinam(pub, priv) {
  try {
    const e = crypto.createECDH('prime256v1');
    e.setPrivateKey(wp.deB64u(priv));
    return e.getPublicKey().equals(wp.deB64u(pub));
  } catch { return false; }
}

module.exports = async function movitecPush(req, res, { action, SUPA_URL, srvH, VAPID_PUB, VAPID_PRIV, VAPID_MAIL }) {
  res.setHeader('Cache-Control', 'no-store');
  if (action === 'tec_config') return res.status(200).json({ ok: true, key: VAPID_PUB, envio: !!(VAPID_PUB && VAPID_PRIV) && chavesCombinam(VAPID_PUB, VAPID_PRIV) });

  // ---- tec_enviar: só o banco (token da tabela) ----
  const sb = async (caminho, op = {}) => {
    const r = await fetch(`${SUPA_URL}/rest/v1/${caminho}`, { method: op.method || 'GET', headers: { ...srvH, ...(op.prefer ? { Prefer: op.prefer } : {}) }, body: op.body ? JSON.stringify(op.body) : undefined });
    if (!r.ok) throw new Error(`supabase ${r.status}`);
    return r.status === 204 ? null : r.json().catch(() => null);
  };
  let cfg;
  try { cfg = ((await sb('campo_notif_config?id=eq.1&select=token,ativo,lembrete_execucao')) || [])[0]; } catch { cfg = null; }
  if (!cfg || !tokenConfere(req.headers['x-notif-token'], cfg.token)) return res.status(401).json({ error: 'token inválido' });
  if (!cfg.ativo) return res.status(200).json({ ok: true, desligado: true });
  const horas = Math.max(1, parseInt(String(cfg.lembrete_execucao || '3').split(':')[0], 10) || 3);

  // pega os avisos pendentes (um UPDATE só: duas chamadas juntas não pegam o mesmo aviso)
  const b = req.body || {};
  const limite = new Date(Date.now() - 12 * 3600e3).toISOString();
  let filtro = `campo_notif?enviado_em=is.null&criado_em=gt.${encodeURIComponent(limite)}`;
  if (b.so_teste) filtro += '&tipo=eq.teste';
  let pegos = [];
  try { pegos = (await sb(`${filtro}&select=id,tecnico_id,os_id,tipo`, { method: 'PATCH', prefer: 'return=representation', body: { enviado_em: new Date().toISOString(), resultado: 'enviando' } })) || []; }
  catch { return res.status(502).json({ error: 'fila indisponível' }); }
  if (!pegos.length) return res.status(200).json({ ok: true, avisos: 0 });

  const resultado = new Map();                        // id do aviso → resultado
  const marcar = (lista, txt) => lista.forEach(a => resultado.set(a.id, txt));
  const fim = async () => {
    const porTxt = new Map();
    for (const [id, txt] of resultado) { if (!porTxt.has(txt)) porTxt.set(txt, []); porTxt.get(txt).push(id); }
    await Promise.all([...porTxt].map(([txt, ids]) => sb(`campo_notif?id=in.(${ids.join(',')})`, { method: 'PATCH', prefer: 'return=minimal', body: { resultado: txt } }).catch(() => {})));
  };

  if (!VAPID_PUB || !VAPID_PRIV) { marcar(pegos, 'sem chave de envio'); await fim(); return res.status(200).json({ ok: false, avisos: pegos.length, erro: 'sem chave de envio' }); }

  const idsOs = [...new Set(pegos.map(a => a.os_id).filter(x => x != null))];
  const idsTec = [...new Set(pegos.map(a => a.tecnico_id))];
  let oss = [], subs = [], fora = [];
  try {
    [oss, subs, fora] = await Promise.all([
      idsOs.length ? sb(`campo_os?id=in.(${idsOs.map(Number).join(',')})&select=id,numero,status,tecnico_id,data,prioridade`) : [],
      sb(`campo_push_tec?tecnico_id=in.(${idsTec.map(Number).join(',')})&select=id,tecnico_id,endpoint,p256dh,auth`),
      sb(`campo_tecnicos?id=in.(${idsTec.map(Number).join(',')})&status=eq.inativo&select=id`),
    ]);
  } catch { marcar(pegos, 'erro ao ler'); await fim(); return res.status(502).json({ error: 'leitura falhou' }); }
  const osPor = new Map((oss || []).map(o => [String(o.id), o]));
  const inativos = new Set((fora || []).map(t => String(t.id)));      // sem acesso ao moviTec, sem aviso de OS
  const hoje = hojeAqui();

  let enviados = 0;
  const mortos = [];
  await Promise.all(idsTec.map(async tec => {
    const deles = pegos.filter(a => String(a.tecnico_id) === String(tec));
    if (inativos.has(String(tec))) { marcar(deles, 'técnico inativo'); return; }
    const vale = a => aindaVale(a, a.os_id != null ? osPor.get(String(a.os_id)) : null, hoje);
    const comOs = a => ({ ...a, os: osPor.get(String(a.os_id)) });
    const mudancas = deles.filter(a => a.tipo !== 'teste' && a.tipo !== 'mensagem');
    const escolhidos = porOs(mudancas, vale).concat(deles.filter(a => a.tipo === 'teste').slice(0, 1));
    const recados = deles.filter(a => a.tipo === 'mensagem' && vale(a));
    const lotes = [[escolhidos, mensagem(escolhidos.map(comOs), horas)], [recados, recado(recados.map(comOs))]].filter(([, m]) => m);
    if (!lotes.length) { marcar(deles, 'nada a avisar'); return; }
    const aparelhos = (subs || []).filter(s => String(s.tecnico_id) === String(tec));
    if (!aparelhos.length) { marcar(deles, 'sem aparelho'); return; }
    marcar(deles, 'mudou antes do envio ou repetido');
    for (const [avisos, msg] of lotes) {
      const dados = { titulo: msg.titulo, texto: msg.texto, tag: msg.tag, url: '/campo.html', ...(msg.conversa ? { conversa: msg.conversa } : {}) };
      const st = await Promise.all(aparelhos.map(s => wp.enviar(s, dados, { pub: VAPID_PUB, priv: VAPID_PRIV, contato: VAPID_MAIL, ttl: 6 * 3600, prazoMs: 6000 }).catch(() => -1)));
      st.forEach((s, i) => { if ((s === 404 || s === 410) && !mortos.includes(aparelhos[i].id)) mortos.push(aparelhos[i].id); });
      const okN = st.filter(s => s >= 200 && s < 300).length;
      enviados += okN;
      marcar(avisos, okN ? `enviado ${okN}/${aparelhos.length}` : `falhou (${[...new Set(st)].join(',')})`);
    }
  }));
  if (mortos.length) await sb(`campo_push_tec?id=in.(${mortos.join(',')})`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
  await fim();
  return res.status(200).json({ ok: true, avisos: pegos.length, enviados, aparelhos_removidos: mortos.length });
};

module.exports._teste = { aindaVale, porOs, mensagem, recado, tokenConfere, chavesCombinam };
