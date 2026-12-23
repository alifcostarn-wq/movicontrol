// ============================================================================
// NEXOPONTO NO SERVIDOR — resumo do dia, lembretes e importação automática
// ----------------------------------------------------------------------------
// Quem chama é o agendador do banco (ponto_pulso, em infra/ponto-integracao.sql
// [7]), pela rota ponto.rodar de api/atendimento.js. A conta da hora certa fica
// no SQL: sem nada para fazer, nem chama, para não gastar CPU da Vercel.
// Tudo nasce desligado e é ligado em NexoPonto › Configurações › Avisos.
//
// O cálculo é o mesmo da tela (/ponto-nucleo.js) e o envio é o do MoviTalk:
// `a` traz as funções de atendimento.js (sb, waEnviar…).
// Nunca grave no log nome, telefone ou marcação de ninguém.
// ============================================================================
import N from '../ponto-nucleo.js';
import wp from './_webpush.js';

const FUSO = 'America/Fortaleza';
const DIAS_IMPORTAR = 35;            // alcança a batida que subiu atrasada (o moviTec aceita até 7 dias)
const REPETIR_MS = 30 * 60e3;        // aviso que falhou: nova tentativa de meia em meia hora
const PRAZO_ENVIO_MS = 30e3;         // WhatsApp travado não pode segurar a função até ela ser cortada
const ehRepetido = err => /\b409\b|23505|duplicate key/i.test(String((err && err.message) || ''));
const recusa = texto => Object.assign(new Error(texto), { status: 400 });

// O servidor roda em UTC: a conta do ponto usa a data e a hora de Fortaleza.
function acertarRelogio({ partesNoFuso }) {
  const agora = () => {
    const p = partesNoFuso(new Date(), FUSO);
    return new Date(p.ano, p.mes - 1, p.dia, Math.floor(p.minutos / 60), p.minutos % 60);
  };
  N.usarRelogio(agora);
  return N.today();
}
const lerConfig = async ({ e, sbUm }) => {
  const g = (await sbUm(e, 'ponto_config?id=eq.1&select=dados,resumo_dia,importado_dia')) || {};
  return { ...g, resumo: {}, lembrete: {}, ...(g.dados || {}) };
};
const marcarConfig = ({ e, sb }, campos) =>
  sb(e, 'ponto_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: campos });
async function lerRecente({ e, sb }, de) {
  const r = await sb(e, 'rpc/ponto_recente', { method: 'POST', body: { p_de: de } });
  return { batidas: r.batidas || [], empresas: (r.empresas || []).filter(x => x.partes && x.partes.cadastro && !x.partes.cadastro.demo) };
}

/* Um aviso por dia, tipo e destino: a linha é gravada antes do envio (a tabela não aceita repetida),
   então duas rodadas nunca mandam o mesmo aviso. O que deu erro pode ser tentado de novo depois. */
async function reservar({ e, sbUm }, linha) {
  try {
    return await sbUm(e, 'ponto_avisos', { method: 'POST', body: { ...linha, status: 'enviando' } });
  } catch (err) {
    if (!ehRepetido(err)) throw err;
    const antes = encodeURIComponent(new Date(Date.now() - REPETIR_MS).toISOString());
    return sbUm(e, `ponto_avisos?dia=eq.${linha.dia}&tipo=eq.${linha.tipo}&destino=eq.${encodeURIComponent(linha.destino)}&status=eq.erro&criado_em=lt.${antes}`,
      { method: 'PATCH', body: { status: 'enviando', erro: null, criado_em: new Date().toISOString() } });
  }
}
const concluir = ({ e, sb }, id, campos) =>
  sb(e, `ponto_avisos?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: campos })
    .catch(err => console.error('[ponto] aviso sem baixa:', err.message));
async function porWhatsApp(a, id, fone, texto) {
  let relogio;
  const demorou = new Promise((_, nao) => { relogio = setTimeout(() => nao(new Error('O WhatsApp não respondeu.')), PRAZO_ENVIO_MS); });
  try {
    const envio = await Promise.race([a.waEnviar(a.e, fone, texto), demorou]);
    await concluir(a, id, { status: 'enviado', canal: 'whatsapp', enviado_em: new Date().toISOString(), wa_id: a.idDaEvolution(envio) });
    return true;
  } catch (err) {
    const erro = String((err && err.message) || 'falhou').slice(0, 300);
    await concluir(a, id, { status: 'erro', canal: 'whatsapp', erro });
    return false;
  } finally { clearTimeout(relogio); }
}

// ---- importação automática -------------------------------------------------
// Entram as batidas dos dias anteriores com a hora do servidor. Ficam para uma pessoa conferir na tela:
// a feita sem internet, a de técnico sem vínculo e a que o cálculo recusa (dia ajustado, mês fechado…).
async function importar(a, cfg, hoje) {
  const { e, sb } = a;
  if (!cfg.importar) return { desligado: true };
  if (cfg.importado_dia === hoje) return { ja_feito: true };
  const de = N.plus(hoje, -DIAS_IMPORTAR), recente = await lerRecente(a, de);
  const semInternet = new Set(((await sb(e, `ponto_batidas?offline=is.true&em=gte.${de}&select=id`)) || []).map(b => b.id));
  const batidas = recente.batidas.filter(b => b.data < hoje && !semInternet.has(b.id));
  let importadas = 0, conflitos = 0;
  for (const x of batidas.length ? recente.empresas : []) {
    const so = N.lerMovitec(N.juntarEmpresa(x.partes), batidas).r.added;
    if (!so.length) continue;
    // as marcações originais desses dias: sem elas não dá para saber se o horário já entrou por outro arquivo
    const dias = [...new Set(batidas.flatMap(b => [b.data, N.plus(b.data, -1)]))].map(d => `"orig:${d}"`).join(',');
    const orig = (await sb(e, `ponto_partes?empresa=eq.${encodeURIComponent(x.id)}&chave=in.(${encodeURIComponent(dias)})&dados=not.is.null&select=chave,dados`)) || [];
    const c = N.juntarEmpresa({ ...x.partes, ...Object.fromEntries(orig.map(p => [p.chave, p.dados])) });
    const antes = N.partirEmpresa(c), { r } = N.lerMovitec(c, batidas);
    if (!r.added.length) continue;
    const lote = N.commitClock(c, r, ['moviTec'], 'moviTec · importação automática');
    const g = await sb(e, 'rpc/ponto_gravar', { method: 'POST', body: { p_origem: 'automatica', p_mudancas: [{
      empresa: x.id, versao: x.versao, nome: x.nome, partes: N.partesMudadas(antes, N.partirEmpresa(c)),
      textos: [`Importação automática · ${lote.count === 1 ? '1 batida' : lote.count + ' batidas'} do moviTec`],
    }] } });
    if (g && g.ok) importadas += lote.count; else conflitos++;          // alguém gravou no meio: a próxima rodada refaz
  }
  if (!conflitos) await marcarConfig(a, { importado_dia: hoje });
  return { importadas, conflitos };
}

// ---- resumo do dia para o escritório ----------------------------------------
async function textoDoResumo(a, hoje, dias) {
  const { de, ate } = N.periodoResumo(hoje, dias), mes = ate.slice(0, 7) + '-01';
  // um dia antes do período: o descanso de 11 h compara com a jornada da véspera
  const recente = await lerRecente(a, N.plus(de < mes ? de : mes, -1));
  return N.textoResumo(recente.empresas.map(x => N.juntarEmpresa(x.partes)), recente.batidas, de, ate);
}
async function resumo(a, cfg, hoje, ate) {
  const { e, sb } = a, g = cfg.resumo, destinos = g.destinos || [];
  if (!g.ativo || !destinos.length) return { desligado: true };
  if (cfg.resumo_dia === hoje) return { ja_feito: true };
  const feitos = (await sb(e, `ponto_avisos?dia=eq.${hoje}&tipo=eq.resumo&manual=is.false&select=destino,status,criado_em`)) || [];
  const comErro = new Set(feitos.filter(f => f.status === 'erro').map(f => f.destino));
  const falta = destinos.filter(d => {
    const f = feitos.find(x => x.destino === d);
    return !f || (f.status === 'erro' && Date.parse(f.criado_em) < Date.now() - REPETIR_MS);
  });
  let enviados = 0;
  if (falta.length) {
    const texto = await textoDoResumo(a, hoje, g.dias || []);
    if (!texto) comErro.clear();                                         // nada para tratar: não incomoda ninguém
    else for (const fone of falta) {
      if (Date.now() > ate) return { enviados, continua: true };
      const linha = await reservar(a, { dia: hoje, tipo: 'resumo', destino: fone });
      if (!linha) continue;
      if (await porWhatsApp(a, linha.id, fone, texto)) { enviados++; comErro.delete(fone); } else comErro.add(fone);
    }
  }
  if (!destinos.some(d => comErro.has(d))) await marcarConfig(a, { resumo_dia: hoje });
  return { enviados, com_erro: comErro.size };
}

// ---- lembrete para o técnico -------------------------------------------------
async function noCelular(a, aparelhos, dados) {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv || !aparelhos.length) return false;
  const contato = process.env.VAPID_EMAIL || 'mailto:contato@movion.com.br';
  // o lembrete perde a graça depois de uma hora: o serviço de push descarta
  const st = await Promise.all(aparelhos.map(s => wp.enviar(s, dados, { pub, priv, contato, ttl: 3600, prazoMs: 6000 }).catch(() => -1)));
  const mortos = aparelhos.filter((_, i) => st[i] === 404 || st[i] === 410).map(s => s.id);
  if (mortos.length) await a.sb(a.e, `campo_push_tec?id=in.(${mortos.join(',')})`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
  return st.some(s => s >= 200 && s < 300);
}
async function lembrar(a, cfg, hoje, ate) {
  const { e, sb } = a, g = cfg.lembrete;
  if (!g.ativo) return { desligado: true };
  const recente = await lerRecente(a, N.plus(hoje, -2));
  const lista = recente.empresas.flatMap(x => N.lembretes(N.comBatidas(N.juntarEmpresa(x.partes), recente.batidas), Number(g.minutos) || 30));
  if (!lista.length) return { enviados: 0 };
  const ids = [...new Set(lista.map(x => x.tecnico_id))].join(',');
  const [tecnicos, aparelhos] = await Promise.all([
    sb(e, `campo_tecnicos?id=in.(${ids})&status=eq.ativo&select=id,telefone`),
    sb(e, `campo_push_tec?tecnico_id=in.(${ids})&select=id,tecnico_id,endpoint,p256dh,auth`),
  ]);
  let enviados = 0, falhas = 0;
  for (const x of lista) {
    if (Date.now() > ate) break;
    const tec = (tecnicos || []).find(t => Number(t.id) === x.tecnico_id);
    if (!tec) continue;
    const linha = await reservar(a, { dia: x.d, tipo: x.tipo, destino: 'tec:' + x.tecnico_id, canal: 'celular' });
    if (!linha) continue;
    const texto = x.tipo === 'entrada'
      ? `A entrada era às ${x.hora} e ainda não tem batida sua. Abra o moviTec e bata o ponto.`
      : `A saída era às ${x.hora} e o seu ponto continua aberto. Se já terminou, abra o moviTec e bata a saída.`;
    const dados = { titulo: x.tipo === 'entrada' ? 'Bata a entrada' : 'Bata a saída', texto, tag: 'ponto-' + x.tipo, url: '/campo.html' };
    const fone = g.whatsapp ? a.normalizarFone(tec.telefone) : '';
    let ok = await noCelular(a, (aparelhos || []).filter(s => Number(s.tecnico_id) === x.tecnico_id), dados);
    if (ok) await concluir(a, linha.id, { status: 'enviado', enviado_em: new Date().toISOString() });
    else if (fone.length >= 12) ok = await porWhatsApp(a, linha.id, fone, `Oi, ${x.p.name.split(' ')[0]}! ${texto}\n\nSe hoje você não trabalha, avise o escritório.`);
    else await concluir(a, linha.id, { status: 'erro', erro: 'O celular não recebe as notificações do moviTec.' });
    if (ok) enviados++; else falhas++;
  }
  return { enviados, falhas };
}

/* `tarefas` vem do banco: importar, resumo e lembrete. Uma que falha não impede as outras. */
export async function rodarPonto(a, tarefas, ate) {
  const hoje = acertarRelogio(a), cfg = await lerConfig(a), feito = {};
  for (const [nome, fn] of [['importar', importar], ['resumo', resumo], ['lembrete', lembrar]]) {
    if (!Array.isArray(tarefas) || !tarefas.includes(nome)) continue;
    try { feito[nome] = await fn(a, cfg, hoje, ate); }
    catch (err) {
      console.error('[ponto]', nome, String((err && err.message) || err).slice(0, 200));
      feito[nome] = { falhou: true };
    }
  }
  return feito;
}

/* "Enviar um teste agora", na tela de avisos: manda o resumo de verdade para quem está na lista. */
export async function testarPonto(a) {
  const hoje = acertarRelogio(a), cfg = await lerConfig(a), destinos = cfg.resumo.destinos || [];
  if (!destinos.length) throw recusa('Informe ao menos um WhatsApp de quem recebe e salve antes de testar.');
  if (!(await a.pegarTrava(a.e, 'ponto_teste', 20))) throw recusa('Espere alguns segundos para enviar outro teste.');
  const texto = '🧪 *Teste do NexoPonto*\n\n'
    + ((await textoDoResumo(a, hoje, cfg.resumo.dias || [])) || 'Os avisos estão funcionando. No último dia de trabalho não houve nada para tratar no ponto.');
  const certos = await Promise.all(destinos.map(async fone => {
    const linha = await a.sbUm(a.e, 'ponto_avisos', { method: 'POST', body: { dia: hoje, tipo: 'resumo', destino: `teste-${Date.now()}-${fone}`, status: 'enviando', manual: true } });
    return porWhatsApp(a, linha.id, fone, texto);
  }));
  const n = certos.filter(Boolean).length;
  if (!n) throw recusa('O WhatsApp não enviou o teste. Veja o motivo em Últimos avisos e confira a conexão no MoviTalk.');
  return { texto: n < certos.length ? `Teste enviado para ${n} de ${certos.length} números.` : n === 1 ? 'Teste enviado para 1 número.' : `Teste enviado para ${n} números.` };
}
