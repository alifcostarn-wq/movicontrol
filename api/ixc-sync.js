// ============================================================================
// SINCRONIZAÇÃO AUTOMÁTICA COM O IXC  (MoviOne › Clientes › IXC)
// ----------------------------------------------------------------------------
// A cópia do IXC que o MoviOne guarda (clientes, contratos e logins) só andava
// quando alguém abria a aba Clientes: o navegador baixava tudo e gravava. Aqui
// a mesma cópia roda no servidor, sozinha, no intervalo escolhido na tela —
// sem ninguém precisar estar com o MoviOne aberto.
//
// Quem bate aqui:
//   "rodar"  -> o agendador do banco (pg_cron, a cada 5 min) com o
//               x-sync-token da tabela ixc_sync_config. Só roda se a opção
//               estiver ligada e o intervalo tiver vencido.
//   "status" -> configuração (sem o token) e o resultado da última rodada
//   "salvar" -> {ativo, intervalo_min}                (administrador)
//   "agora"  -> roda já, sem esperar o intervalo       (administrador)
//
// A cópia em si (o que lê, o que compara, o que grava) está em
// _ixc_espelho.js, com o mesmo mapeamento do navegador.
// ============================================================================
import { medirCpu, medirEtapas } from './_cpu.js';
import { ativacoesDoIxc, bairroLimpo, nomesDosMotivos, saidasDoIxc } from './_ixc_metricas.js';
// onde o IXC pode guardar os nomes dos motivos de cancelamento (varia por versão/permissão)
const MOTIVOS_CANCELAMENTO_IXC = ['cliente_contrato_motivo_cancelamento', 'motivo_cancelamento', 'fn_motivo_cancelamento', 'cliente_contrato_motivos_cancelamento'];
import crypto from 'crypto';
import { sincronizarTudoDoIxc, sincronizarApoioDoIxc, idValido } from './_ixc_espelho.js';
import { copiarClientesAlterados } from './_ixc_alterados.js';
import { previaOsDoIxc, importarOsDoIxc, linhaFuncionarioDoIxc, processarAcoesIxc, codigosDasOs,
  osDoClienteNaAba, historicoDaOs, acaoOsDoEscritorio, ACOES_DO_ESCRITORIO } from './_ixc_os.js';
import { processarLocalizacoesIxc } from './_ixc_localizacao.js';
import { sondarIxc } from './_ixc_sondagem.js';
import { processarComodatos, rotaComodatoPermitida } from './_ixc_comodato.js';
import { processarProdutosNormais, rotaProdutoPermitida } from './_ixc_produtos.js';
import { lerFaturasAbertas } from './_ixc_faturas.js';
import { sincronizarPagar } from './_ixc_pagar.js';
import { enviarUm, rodarEnvioPagar, diaFortaleza, OPERACOES_SOZINHAS } from './_ixc_pagar_envio.js';
import { sincronizarReceber, lerAntigos } from './_ixc_receber.js';
import { sincronizarTransferencias } from './_ixc_transferencias.js';
import { copiarRedeFibra } from './_ixc_fibra.js';
import { copiarEstoqueDoIxc, copiarProdutosDoIxc, resolverComodatosIxc } from './_ixc_estoque.js';
import { reconciliarFibra, processarVinculosFibra } from './_ixc_fibra_sinc.js';
import { inicioOnu, pendentesOnu, portasDaCaixa, autorizarOnu, continuarOnu, desautorizarOnu, ErroOnu, serialLimpo, noMaximo, BOTAO_LIBERAR, BOTAO_GRAVAR, BOTAO_EXCLUIR } from './_ixc_onu.js';

export const config = { maxDuration: 60 };

const INTERVALOS = [15, 30, 60, 120, 360, 720, 1440];   // minutos (o mesmo check da tabela)
const TRAVA_MS = 3 * 60e3;       // rodada mais velha que isso morreu (a função vive 60 s)
const FOLGA_MS = 2 * 60e3;       // o agendador bate a cada 5 min: 30 min não pode virar 35
const PRAZO_IXC_MS = 40e3;       // para ler o IXC; o resto dos 60 s é para gravar
const APOIO_CADA_MS = 6 * 3600e3;

/* Sincronização completa de noite (21h às 6h, horário do provedor): vale o
   intervalo da noite (intervalo_noite_min; nulo = o mesmo do dia) — em 12/2026,
   1 h de dia e 2 h de noite, para caber no plano gratuito da Vercel. O
   agendador do banco usa a mesma regra (função ixc_sync_intervalo_agora) para
   nem chamar a Vercel antes da hora; esta conta tem de bater com aquela. */
const FUSO_ISP = 'America/Fortaleza';
function ehNoite(agora = new Date()) {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: FUSO_ISP, hour: 'numeric', hourCycle: 'h23' }).format(agora)) % 24;
  return h >= 21 || h < 6;
}
function intervaloAgora(cfg, agora = new Date()) {
  const dia = Number(cfg.intervalo_min) || 60;
  const noite = Number(cfg.intervalo_noite_min) || dia;
  return ehNoite(agora) ? Math.max(dia, noite) : dia;
}

const IXC_URL = (process.env.IXC_URL || 'https://netmaisconnect.com.br').replace(/\/$/, '').replace(/\/adm\.php$/, '');
const sbUrl = () => (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const sbKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || '';

async function sb(caminho, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(`${sbUrl()}/rest/v1/${caminho}`, {
    method,
    headers: {
      apikey: sbKey(), Authorization: `Bearer ${sbKey()}`, 'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${txt.slice(0, 300)}`);
  try { return txt ? JSON.parse(txt) : null; } catch { return null; }
}

async function sbTudo(caminho) {
  const out = [];
  for (let off = 0; off < 200000; off += 1000) {
    const pag = await sb(`${caminho}&limit=1000&offset=${off}`);
    if (!Array.isArray(pag)) break;
    out.push(...pag);
    if (pag.length < 1000) break;
  }
  return out;
}

// upsert em lotes; com `retornar`, devolve id e ixc_id do que foi gravado
async function sbUpsert(tabela, linhas, { retornar = false, conflito = 'ixc_id' } = {}) {
  const volta = [];
  for (let i = 0; i < linhas.length; i += 500) {
    const r = await sb(`${tabela}?on_conflict=${conflito}${retornar ? '&select=id,ixc_id' : ''}`, {
      method: 'POST', body: linhas.slice(i, i + 500),
      prefer: `resolution=merge-duplicates,return=${retornar ? 'representation' : 'minimal'}`,
    });
    if (retornar && Array.isArray(r)) volta.push(...r);
  }
  return volta;
}

/* Lê uma tabela inteira do IXC (id > 0), página a página, até o total que o
   próprio IXC informa — e não pelo tamanho da página: um IXC que limita a
   página a 500 quando pedimos 1000 faria a leitura parar na primeira. */
async function ixcTudo(tabela, prazo) {
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const porId = new Map();
  let total = null, primeiroAnterior = null;
  for (let pagina = 1; pagina <= 40; pagina++) {
    const resta = prazo - Date.now();
    if (resta <= 0) throw new Error(`o IXC demorou demais para entregar ${tabela}`);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), resta);
    let r;
    try {
      r = await fetch(`${IXC_URL}/webservice/v1/${tabela}`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: auth, ixcsoft: 'listar' },
        body: JSON.stringify({ qtype: `${tabela}.id`, query: '0', oper: '>', page: String(pagina), rp: '1000',
          sortname: `${tabela}.id`, sortorder: 'asc' }),
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? `o IXC demorou demais para entregar ${tabela}` : `IXC ${tabela}: ${err.message}`);
    } finally { clearTimeout(timer); }
    if (!r.ok) throw new Error(`IXC ${tabela} HTTP ${r.status}`);
    const d = await r.json().catch(() => null);
    if (!d) throw new Error(`IXC ${tabela}: resposta que não é JSON`);
    if (d.type === 'error') throw new Error(`IXC ${tabela}: ${String(d.message || 'recusado').slice(0, 160)}`);
    const regs = d.registros || [];
    if (total == null) total = parseInt(d.total || '0', 10) || 0;
    // IXC que ignora a página devolveria a mesma lista para sempre
    const primeiro = regs[0] ? String(regs[0].id) : null;
    if (primeiro && primeiro === primeiroAnterior) break;
    primeiroAnterior = primeiro;
    for (const reg of regs) porId.set(String(reg.id), reg);
    if (!regs.length || (total && porId.size >= total)) break;
  }
  // parou antes do total que o próprio IXC informou (página que falhou,
  // IXC que ignora a página): lista pela metade não serve para comparar.
  // A folga cobre registro criado ou apagado durante a leitura.
  if (total && porId.size < total - Math.max(2, Math.floor(total * 0.01))) {
    throw new Error(`IXC ${tabela}: veio ${porId.size} de ${total}`);
  }
  return [...porId.values()];
}

/* Nomes dos motivos de cancelamento/desistência: o que o IXC entregar, e o que
   a equipe nomeou (aba Cancelamentos das Métricas) vale por cima. */
async function nomesDeMotivos(prazo) {
  const lerOpcional = async lista => { for (const t of lista) { try { const r = await ixcTudo(t, Math.min(prazo, Date.now() + 6e3)); if (r.length) return r; } catch { /* recurso indisponível: tenta o próximo */ } } return []; };
  const [mCanc, mDes, mNomeados] = await Promise.all([
    lerOpcional(MOTIVOS_CANCELAMENTO_IXC), lerOpcional(['cliente_contrato_motivo_desistencia']),
    sb('metricas_motivos?select=codigo,nome&limit=500').catch(() => []),
  ]);
  return {
    motivos: { ...nomesDosMotivos(mCanc, mDes), ...Object.fromEntries((mNomeados || []).map(m => [m.codigo, m.nome])) },
    doIxc: Object.keys(nomesDosMotivos(mCanc, [])).length > 0,
  };
}

/* Leitura FILTRADA do IXC (o ixcTudo acima baixa a tabela inteira — para OS,
   que acumulam anos, seria pesado demais). `filtro` = qtype/query/oper e,
   opcional, grid_param e ordem. Com rp: 1 serve para contar (o IXC devolve o
   total do filtro em toda resposta). */
async function ixcListar(tabela, filtro, { paginas = 1, rp = 1000, prazo }) {
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const regs = [];
  let total = null, primeiroAnterior = null;
  for (let pagina = 1; pagina <= paginas; pagina++) {
    const resta = prazo - Date.now();
    if (resta <= 500) throw new Error(`o IXC demorou demais para entregar ${tabela}`);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), resta);
    let r;
    try {
      r = await fetch(`${IXC_URL}/webservice/v1/${tabela}`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: auth, ixcsoft: 'listar' },
        body: JSON.stringify({
          qtype: filtro.qtype, query: String(filtro.query ?? ''), oper: filtro.oper || '=',
          page: String(pagina), rp: String(rp),
          sortname: filtro.sortname || `${tabela}.id`, sortorder: filtro.sortorder || 'desc',
          ...(filtro.grid_param ? { grid_param: filtro.grid_param } : {}),
        }),
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? `o IXC demorou demais para entregar ${tabela}` : `IXC ${tabela}: ${err.message}`);
    } finally { clearTimeout(timer); }
    if (!r.ok) throw new Error(`IXC ${tabela} HTTP ${r.status}`);
    const d = await r.json().catch(() => null);
    if (!d) throw new Error(`IXC ${tabela}: resposta que não é JSON`);
    if (d.type === 'error') throw new Error(`IXC ${tabela}: ${String(d.message || 'recusado').slice(0, 160)}`);
    const lote = Array.isArray(d.registros) ? d.registros : [];
    if (total == null) total = parseInt(d.total || '0', 10) || 0;
    // o fim é pelo total que o IXC informa, não pelo tamanho da página: este
    // IXC pode limitar a página a 500 quando pedimos 1000 (ver ixcTudo)
    const primeiro = lote[0] ? String(lote[0].id) : null;
    if (primeiro && primeiro === primeiroAnterior) break;      // IXC que ignora a página
    primeiroAnterior = primeiro;
    regs.push(...lote);
    if (!lote.length || regs.length >= total) break;
  }
  return { registros: regs, total: total || 0 };
}

/* Gravação no IXC (abrir OS, encaminhar, agendar, executar, fechar): vai sem o
   cabeçalho ixcsoft "listar". Erro do IXC volta como exceção, com a mensagem dele. */
const ENDPOINT_GRAVAVEL = /^su_oss_chamado(_[a-z]+){0,3}$/;       // só as ações da OS (ex.: su_oss_chamado_alterar_setor)
async function ixcGravar(endpoint, corpo, prazo) {
  if (!ENDPOINT_GRAVAVEL.test(String(endpoint || ''))) throw new Error(`endereço do IXC não permitido: ${endpoint}`);
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const resta = prazo - Date.now();
  if (resta <= 1000) throw new Error('sem tempo nesta rodada para gravar no IXC');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.min(resta, 20e3));
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/${endpoint}`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(corpo),
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'o IXC demorou demais para responder' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  const txt = await r.text();
  let d = null; try { d = JSON.parse(txt); } catch { d = null; }
  if (!r.ok) throw new Error(`IXC HTTP ${r.status}${d && d.message ? ': ' + String(d.message).slice(0, 200) : ''}`);
  if (!d) throw new Error('IXC: resposta que não é JSON');
  if (d.type === 'error') throw new Error(`IXC: ${String(d.message || 'recusou').slice(0, 200)}`);
  return d;
}
/* Grade "ONUs não autorizadas" de uma OLT (Provedor › Autorizar ONUs › Consultar
   por OLT): o IXC consulta a OLT na hora. Devolve a resposta crua — "nenhuma ONU
   disponível" vem como type:error e é resposta válida. Só esta grade. */
const GRADES = new Set(['fh_onu_nao_autorizadas']);
async function ixcGrade(tabela, { olt }, prazo, maxMs = 30e3) {
  if (!GRADES.has(tabela)) throw new Error(`grade do IXC não permitida: ${tabela}`);
  if (!/^[1-9]\d{0,8}$/.test(String(olt || ''))) throw new Error('OLT inválida');
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const resta = prazo - Date.now();
  if (resta <= 1000) throw new Error('sem tempo para consultar a OLT');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.min(resta, maxMs));
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/${tabela}`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: auth, ixcsoft: 'listar' },
      body: JSON.stringify({ page: 1, rp: 10000, sortname: '', sortorder: 'asc', query: '', qtype: '', oper: 'L',
        grid_param: JSON.stringify([{ TB: 'id_olt', OP: '=', P: String(olt) }]), grid_param2: false }),
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'a OLT demorou demais para responder ao IXC' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  if (!r.ok) throw new Error(`IXC ${tabela} HTTP ${r.status}`);
  const d = await r.json().catch(() => null);
  if (d == null) throw new Error('IXC: resposta que não é JSON');
  return d;
}
/* Autorização e troca de ONU (ver _ixc_onu.js): criar o cadastro de fibra e os
   três botões do IXC que falam com a OLT (liberar, gravar e excluir do
   dispositivo). Só estes endereços. A resposta volta crua (texto ou JSON): quem
   julga é o _ixc_onu.js. */
const BOTOES_ONU = new Set([BOTAO_LIBERAR, BOTAO_GRAVAR, BOTAO_EXCLUIR]);
async function ixcOnuPost(endpoint, corpo, maxMs) {
  if (endpoint !== 'radpop_radio_cliente_fibra' && !BOTOES_ONU.has(endpoint)) throw new Error(`endereço do IXC não permitido: ${endpoint}`);
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), maxMs);
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/${endpoint}`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(corpo),
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'o IXC demorou demais para responder' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  const txt = await r.text();
  if (!r.ok) throw new Error(`IXC HTTP ${r.status}`);
  try { return JSON.parse(txt); } catch { return txt; }
}
/* Troca de ONU: excluir o cadastro de fibra (a ONU) do login do cliente. Só esta
   tabela e só por id numérico — nenhuma outra exclusão no IXC sai daqui. */
async function ixcOnuExcluirFibra(id, maxMs) {
  if (!/^\d+$/.test(String(id || '')) || String(id) === '0') throw new Error('cadastro de fibra inválido');
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), maxMs);
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/radpop_radio_cliente_fibra/${String(id)}`, {
      method: 'DELETE', signal: ctl.signal, headers: { Authorization: auth, ixcsoft: 'deletar' },
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'o IXC demorou demais para responder' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  const txt = await r.text();
  if (!r.ok) throw new Error(`IXC HTTP ${r.status}`);
  try { return JSON.parse(txt); } catch { return txt; }
}
const ixcFecharOs = (corpo, prazo) => ixcGravar('su_oss_chamado_fechar', corpo, prazo);

/* Edição do cadastro do cliente no IXC — só para a localização da casa (ver
   _ixc_localizacao.js): PUT em cliente/{id} com o cadastro inteiro que a rodada
   acabou de ler. Nenhuma outra tabela do IXC é editável por aqui. */
const ixcEditarCliente = (id, corpo, prazo) => ixcEditar('cliente', id, corpo, prazo);
// o cadastro de fibra: só caixa, porta e projeto (ver _ixc_fibra_sinc.js)
const ixcEditarFibra = (id, corpo, prazo) => ixcEditar('radpop_radio_cliente_fibra', id, corpo, prazo);
async function ixcEditar(tabela, id, corpo, prazo) {
  if (!['cliente', 'radpop_radio_cliente_fibra'].includes(tabela)) throw new Error(`edição do IXC não permitida: ${tabela}`);
  if (!/^\d+$/.test(String(id || '')) || String(id) === '0') throw new Error('registro do IXC inválido');
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const resta = prazo - Date.now();
  if (resta <= 1000) throw new Error('sem tempo nesta rodada para gravar no IXC');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.min(resta, 20e3));
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/${tabela}/${id}`, {
      method: 'PUT', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify(corpo),
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'o IXC demorou demais para responder' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  const txt = await r.text();
  let d = null; try { d = JSON.parse(txt); } catch { d = null; }
  if (!r.ok) throw new Error(`IXC HTTP ${r.status}${d && d.message ? ': ' + String(d.message).slice(0, 200) : ''}`);
  if (!d) throw new Error('IXC: resposta que não é JSON');
  if (d.type === 'error') throw new Error(`IXC: ${String(d.message || 'recusou').slice(0, 200)}`);
  return d;
}

/* Contas a pagar (Etapa 2, MoviOne → IXC): só estes endereços do pagar do IXC
   — incluir título (POST fn_apagar), editar título (PUT fn_apagar/{id}), baixa
   manual (POST botao_pagar_26409), estorno de baixa (DELETE
   fn_apagar_baixas/{id da linha do pagamento, a do tipo P}) e excluir título
   (DELETE fn_apagar/{id}).
   Sempre por id numérico maior que zero. A resposta volta crua ({ status, d,
   txt }): quem julga é o _ixc_pagar_envio.js. */
export function rotaPagarPermitida(metodo, caminho) {
  const c = String(caminho || '');
  if (metodo === 'POST') return c === 'fn_apagar' || c === 'botao_pagar_26409';
  if (metodo === 'PUT') return /^fn_apagar\/[1-9]\d{0,9}$/.test(c);
  if (metodo === 'DELETE') return /^(fn_apagar|fn_apagar_baixas)\/[1-9]\d{0,9}$/.test(c);
  return false;
}
async function ixcPagarHttp(metodo, caminho, corpo, prazo) {
  if (!rotaPagarPermitida(metodo, caminho)) throw new Error(`endereço do IXC não permitido: ${metodo} ${caminho}`);
  return ixcHttpCru(metodo, caminho, corpo, prazo);
}
// comodato do contrato (_ixc_comodato.js): incluir, alterar e apagar só os endereços dele
async function ixcComodatoHttp(metodo, caminho, corpo, prazo) {
  if (!rotaComodatoPermitida(metodo, caminho)) throw new Error(`endereço do IXC não permitido: ${metodo} ${caminho}`);
  return ixcHttpCru(metodo, caminho, corpo, prazo);
}
// produto de estoque normal (_ixc_produtos.js): só incluir
async function ixcProdutoHttp(metodo, caminho, corpo, prazo) {
  if (!rotaProdutoPermitida(metodo, caminho)) throw new Error('gravação fora do cadastro de produto');
  return ixcHttpCru(metodo, caminho, corpo, prazo);
}
// nunca chamar direto: quem chama confere o endereço antes
async function ixcHttpCru(metodo, caminho, corpo, prazo) {
  const auth = 'Basic ' + Buffer.from(`${process.env.IXC_USER || ''}:${process.env.IXC_TOKEN || ''}`).toString('base64');
  const resta = prazo - Date.now();
  if (resta <= 1500) throw Object.assign(new Error('sem tempo nesta rodada para gravar no IXC'), { nadaFoi: true });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.min(resta, 20e3));
  let r;
  try {
    r = await fetch(`${IXC_URL}/webservice/v1/${caminho}`, {
      method: metodo, signal: ctl.signal,
      headers: metodo === 'DELETE' ? { Authorization: auth, ixcsoft: 'deletar' } : { 'Content-Type': 'application/json', Authorization: auth },
      ...(metodo === 'DELETE' ? {} : { body: JSON.stringify(corpo || {}) }),
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'o IXC demorou demais para responder' : `IXC: ${err.message}`);
  } finally { clearTimeout(timer); }
  const txt = await r.text();
  let d = null; try { d = JSON.parse(txt); } catch { d = null; }
  return { status: r.status, d, txt: String(txt || '').slice(0, 600) };
}

/* OS do IXC (ver _ixc_os.js), pela rodada própria do agendador ("os", a cada
   2 min — a cópia de clientes só chama o servidor de 30 em 30 min).
   'previa': lê, conta e guarda os números (no máximo a cada 15 min);
   'ativo' : traz para a Central as OS de assunto que gera visita. */
const OS_PREVIA_CADA_MS = 15 * 60e3;
const OS_TRAVA_MS = 2 * 60e3;          // rodada das OS mais velha que isso morreu
const ESTOQUE_CADA_MS = 30 * 60e3;           // cópia do estoque do IXC
const FIBRA_CADA_MS = 30 * 60e3;             // cópia das caixas/projetos/vínculos de fibra do IXC (era 10 min; 12/2026: CPU da Vercel)
const FUNCIONARIOS_CADA_MS = 6 * 3600e3;  // lista de colaboradores do IXC (responsável no fechamento)
// o erro do banco traz a linha recusada inteira ("details": nome, telefone,
// endereço do cliente) — o resultado aparece na tela: fica só o código e a regra
// o "details" do banco traz a linha recusada: sai inteiro, mesmo quando a mensagem veio cortada no meio dele
const semDadosDoCliente = m => String(m || '').replace(/"details":"(?:[^"\\]|\\.)*(?:"|\\?$)/g, '"details":"(omitido)"').slice(0, 300);
/* Contas a pagar (MoviOne → IXC). Etapa 1: espelho do pagar do IXC e vínculo
   com os títulos do MoviOne (api/_ixc_pagar.js), lido dentro da rodada das OS
   (a cada 15 min, se sobrar tempo) e pelo botão da tela Contas a Pagar › IXC.
   Etapa 2 (api/_ixc_pagar_envio.js): no modo 'teste' o administrador manda ao
   IXC um título por vez (ação pagar.enviar); no 'ativo', depois de cada
   leitura vai sozinho o que estiver pronto (desde 29/12/2026, também o estorno).
   Trava própria: botão, leitura e envio não se atropelam. */
const PAGAR_CADA_MS = 15 * 60e3;
const PAGAR_TRAVA_MS = 2 * 60e3;
const PAGAR_MODOS_LEITURA = ['previa', 'teste', 'ativo'];
const PAGAR_MODOS_ENVIO = ['teste', 'ativo'];
const ioPagar = prazo => ({ ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), sb, sbTudo,
  sbRpc: (nome, corpo) => sb(`rpc/${nome}`, { method: 'POST', body: corpo }),
  ixcPagarHttp: (m, c, corpo) => ixcPagarHttp(m, c, corpo, prazo) });
const pegarTravaPagar = agora => sb(`ixc_sync_config?id=eq.1&or=(pagar_rodando_desde.is.null,pagar_rodando_desde.lt.${new Date(agora - PAGAR_TRAVA_MS).toISOString()})`, {
  method: 'PATCH', prefer: 'return=representation', body: { pagar_rodando_desde: new Date(agora).toISOString() },
}).then(r => Array.isArray(r) && r.length > 0);
// há algo que iria ao IXC sozinho agora? (uma linha basta)
const temPagarPronto = () => sb(`rpc/ixc_pagar_envio_itens?grupo=eq.pronto&operacao=in.(${OPERACOES_SOZINHAS.join(',')})&select=lancamento_id&limit=1`,
  { method: 'POST', body: {} }).then(r => Array.isArray(r) && r.length > 0).catch(() => false);
async function rodarPagar(cfg, prazo, { manual = null } = {}) {
  const modo = cfg.pagar_modo || 'desligado';
  if (!PAGAR_MODOS_LEITURA.includes(modo)) return { ok: true, modo, pulado: 'desligado' };
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, modo, erro: 'IXC não configurado no servidor' };
  const agora = Date.now();
  if (!(await pegarTravaPagar(agora))) return { ok: true, modo, pulado: 'outra leitura do contas a pagar em andamento' };
  const io = ioPagar(prazo);
  let resultado;
  try {
    resultado = await sincronizarPagar(io, { desde: cfg.pagar_desde || '2026-01-01', agora: new Date(agora), apoioEm: cfg.pagar_apoio_em });
  } catch (err) {
    resultado = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) };
  }
  // modo ativo: depois da leitura automática, vai ao IXC o que estiver pronto
  let envio = null;
  if (modo === 'ativo' && resultado.ok && !manual) {
    try { envio = await rodarEnvioPagar(io, { modo, partes: cfg.pagar_partes === true, lote: cfg.pagar_envio_lote || 10, ate: prazo - 3e3, agora: new Date() }); }
    catch (err) { envio = { ok: false, em: new Date().toISOString(), erro: semDadosDoCliente(err.message || err) }; }
    if (!envio.ok) console.error('[ixc-sync] envio do contas a pagar:', envio.erro);
  }
  const { apoio_em: apoioEm, ...guardar } = resultado;
  Object.assign(guardar, { modo, origem: manual ? `manual por ${manual}` : 'automática' });
  if (envio) guardar.envio = { ok: envio.ok, prontos: envio.prontos, enviados: envio.enviados, erros: envio.erros, erro: envio.erro };
  await sb('ixc_sync_config?id=eq.1', {
    method: 'PATCH', prefer: 'return=minimal',
    body: { pagar_resultado: guardar, pagar_em: new Date(agora).toISOString(), pagar_rodando_desde: null, ...(apoioEm ? { pagar_apoio_em: apoioEm } : {}),
      ...(envio ? { pagar_envio_em: envio.em, pagar_envio_resultado: envio } : {}) },
  }).catch(err => console.error('[ixc-sync] gravar contas a pagar:', err.message));
  if (!guardar.ok) console.error('[ixc-sync] contas a pagar:', guardar.erro);
  return guardar;
}
/* Contas a receber (IXC → MoviOne): o IXC manda e aqui só se lê. Tem agendador
   e trava próprios (a leitura não disputa tempo com as OS nem com o pagar) e o
   botão Atualizar da tela. O banco compara e grava só o que mudou. */
const RECEBER_TRAVA_MS = 2 * 60e3;
async function rodarReceber(cfg, prazo, { manual = null, completa = false } = {}) {
  const modo = cfg.receber_modo || 'desligado';
  if (modo === 'desligado') return { ok: true, modo, pulado: 'desligado' };
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, modo, erro: 'IXC não configurado no servidor' };
  const agora = Date.now();
  const pego = await sb(`ixc_sync_config?id=eq.1&or=(receber_rodando_desde.is.null,receber_rodando_desde.lt.${new Date(agora - RECEBER_TRAVA_MS).toISOString()})`, {
    method: 'PATCH', prefer: 'return=representation', body: { receber_rodando_desde: new Date(agora).toISOString() },
  });
  if (!Array.isArray(pego) || !pego.length) return { ok: true, modo, pulado: 'outra leitura do contas a receber em andamento' };
  const io = { ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), sbRpc: (nome, corpo) => sb(`rpc/${nome}`, { method: 'POST', body: corpo }) };
  let r;
  try { r = await sincronizarReceber(io, { cfg, agora: new Date(agora), completa, ate: prazo }); }
  catch (err) { r = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; console.error('[ixc-sync] contas a receber:', r.erro); }
  // modo ativo: refaz as linhas do Livro Diário (o banco só mexe no que mudou, e nunca antes de 29/12/2026)
  if (r.ok && modo === 'ativo') {
    try { r.diario = await io.sbRpc('ixc_receber_lancar', {}); if (r.diario && r.diario.confere === false) console.error('[ixc-sync] contas a receber: o Livro Diário não bate com o IXC'); }
    catch (err) { r.diario = { erro: semDadosDoCliente(err.message || err) }; console.error('[ixc-sync] contas a receber no Livro Diário:', r.diario.erro); }
    // as transferências entre bancos feitas no IXC; se falharem, os recebimentos já entraram
    try { r.transferencias = await sincronizarTransferencias(io, { ate: prazo - 4e3 }); if (r.transferencias.ok === false) console.error('[ixc-sync] transferências:', r.transferencias.erro); }
    catch (err) { r.transferencias = { ok: false, erro: semDadosDoCliente(err.message || err) }; console.error('[ixc-sync] transferências:', r.transferencias.erro); }
  }
  const { marco, ...guardar } = r;
  Object.assign(guardar, { modo, origem: manual ? `manual por ${manual}` : 'automática' });
  await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal',
    body: { receber_resultado: guardar, receber_rodando_desde: null, ...(r.ok ? { receber_em: r.em } : {}), ...(r.ok && marco ? { receber_marco: marco } : {}),
      // a leitura inteira só vale como feita se veio inteira mesmo
      ...(r.ok && r.inteira && r.titulos_inteiros && r.baixas_inteiras ? { receber_completo_em: r.em } : {}) },
  }).catch(err => console.error('[ixc-sync] gravar contas a receber:', err.message));
  return guardar;
}
/* As faturas pagas de antes do espelho, para o score de 24 meses da Cobrança.
   Uma vez basta: pagamento de 2025 não muda mais. */
async function guardarReceberAntigo(cfg, prazo) {
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, erro: 'IXC não configurado no servidor' };
  const antesDe = String(cfg.receber_desde || '2026-01-01').slice(0, 10), [a, m] = new Date().toISOString().split('-').map(Number);
  try {
    const r = await lerAntigos({ ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }) }, { emissaoDesde: `${a - 2}-${String(m).padStart(2, '0')}-01`, antesDe });
    await sbUpsert('ixc_areceber_antigo', r.linhas, { conflito: 'id' });
    return { ok: true, lidos: r.lidos, inteira: r.inteira, gravados: r.linhas.length };
  } catch (err) { return { ok: false, erro: semDadosDoCliente(err.message || err) }; }
}
/* Só a sondagem pedida (leitura do IXC, sem dado de cliente), sem o resto da
   rodada: a leitura longa não atrasa as OS nem faz o contas a pagar tentar de novo. */
async function rodarSondagem(cfg, prazo) {
  if (!Array.isArray(cfg.sondagem_pedido) || !cfg.sondagem_pedido.length) return { ok: true, pulado: 'nada pedido' };
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, erro: 'IXC não configurado no servidor' };
  let resultado;
  try { resultado = await sondarIxc({ ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), sb }, cfg.sondagem_pedido, { agora: new Date() }); }
  catch (err) { resultado = { em: new Date().toISOString(), erro: semDadosDoCliente(err.message || err) }; }
  await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: { sondagem_resultado: resultado, sondagem_pedido: null } });
  return { ok: !resultado.erro, erro: resultado.erro };
}
/* Só a fila do comodato (o que o técnico lançou na OS → contrato no IXC). */
async function rodarComodatos(cfg, prazo) {
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, erro: 'IXC não configurado no servidor' };
  const io = { ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), ...gravarComodato(prazo), sb };
  // a mesma trava da rodada das OS: dois ao mesmo tempo poderiam mandar o mesmo item duas vezes
  if (!(await pegarTravaOs(Date.now()))) return { ok: true, pulado: 'a rodada das OS está em andamento' };
  try {
    const r = { ok: true, ...(await processarComodatos(io, { agora: new Date(), ...opcoesComodato(cfg), ate: prazo })) };
    const produtos = await processarProdutosNormais(io, { agora: new Date(), ate: prazo });
    return produtos.feitas || produtos.falhas ? { ...r, produtos } : r;
  }
  catch (err) { return { ok: false, erro: semDadosDoCliente(err.message || err) }; }
  finally { await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: { os_rodando_desde: null } }).catch(() => null); }
}
const opcoesComodato = cfg => ({ modo: cfg.comodato_ixc || 'desligado', osTeste: cfg.comodato_ixc_teste });
const gravarComodato = prazo => ({ ixcComodatoHttp: (m, c, corpo) => ixcComodatoHttp(m, c, corpo, prazo), ixcProdutoHttp: (m, c, corpo) => ixcProdutoHttp(m, c, corpo, prazo) });
/* Uma rodada das OS por vez: quem não conseguir marcar a linha não roda. */
async function pegarTravaOs(agora) {
  const pego = await sb(`ixc_sync_config?id=eq.1&or=(os_rodando_desde.is.null,os_rodando_desde.lt.${new Date(agora - OS_TRAVA_MS).toISOString()})`, {
    method: 'PATCH', prefer: 'return=representation', body: { os_rodando_desde: new Date(agora).toISOString() },
  });
  return Array.isArray(pego) && pego.length > 0;
}
async function rodarOs(cfg, prazo) {
  const modo = cfg.os_modo || 'desligado';
  if (modo === 'desligado') return { ok: true, modo };
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return { ok: false, erro: 'IXC não configurado no servidor' };
  const agora = Date.now();
  if (modo === 'previa' && cfg.os_em && agora - Date.parse(cfg.os_em) < OS_PREVIA_CADA_MS) return { ok: true, modo, pulado: 'prévia recente' };
  if (!(await pegarTravaOs(agora))) return { ok: true, modo, pulado: 'outra rodada das OS em andamento' };
  const io = { ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), ixcFecharOs: c => ixcFecharOs(c, prazo),
    ixcGravar: (ep, c) => ixcGravar(ep, c, prazo), ixcEditarCliente: (id, c) => ixcEditarCliente(id, c, prazo),
    ixcEditarFibra: (id, c) => ixcEditarFibra(id, c, prazo), ixcGrade: (t, f) => ixcGrade(t, f, prazo, 12e3), sb, sbTudo,
    ixcPagarHttp: (m, c, corpo) => ixcPagarHttp(m, c, corpo, prazo),
    sbRpc: (nome, corpo) => sb(`rpc/${nome}`, { method: 'POST', body: corpo }) };
  let resultado, extra = {};
  const etapa = medirEtapas('os');          // CPU de cada parte, no medidor (rota "parte")
  try {
    if (modo === 'previa') {
      resultado = { ok: true, ...(await previaOsDoIxc(io, { setores: cfg.os_setores || [], agora: new Date(agora) })) };
    } else {
      // técnicos do moviTec com cadastro no IXC: a OS encaminhada a eles lá vai
      // direto para o celular, e as ações deles saem no nome de quem fez
      const tecnicos = await sb('campo_tecnicos?ixc_funcionario_id=not.is.null&select=id,nome,status,ixc_funcionario_id').catch(() => []) || [];
      // nomes dos assuntos: a OS de retirada entra marcada para não avisar o cliente
      const listaAss = await sb('ixc_assuntos?select=id,assunto&limit=1000').catch(() => []) || [];
      const assuntos = new Map(listaAss.map(x => [String(x.id), x.assunto]));
      etapa('tecnicos_assuntos');
      // cadastros mexidos no IXC (com a localização) → cópia e OS em aberto,
      // ANTES de trazer OS nova: ela já chega ao celular com o dado novo
      let cliAlt;
      try {
        const c = await copiarClientesAlterados(io, { marco: cfg.cli_alt_marco, agora: new Date(agora) });
        cliAlt = c.resumo; extra.cli_alt_marco = c.marco;
      } catch (err) { cliAlt = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
      etapa('clientes_alterados');
      // a cada 10 min: também as OS do técnico abertas antes da janela de 60 dias
      const lerAntigas = new Date(agora).getUTCMinutes() % 10 < 2;
      const r = await importarOsDoIxc(io, { cursor: cfg.os_cursor, campoAtual: cfg.os_campo, tecnicos, agora: new Date(agora), assuntos, lerAntigas });
      resultado = { ok: true, ...r, clientes_alterados: cliAlt };
      Object.assign(extra, { os_cursor: r.cursor || cfg.os_cursor || null, os_campo: r.campo === undefined ? (cfg.os_campo || null) : r.campo });
      etapa('importar_os');
      // colaboradores do IXC (só id, nome, ativo): o IXC exige um responsável para fechar a OS
      if (!cfg.os_funcionarios_em || agora - Date.parse(cfg.os_funcionarios_em) > FUNCIONARIOS_CADA_MS) {
        try {
          const { registros } = await ixcListar('funcionarios', { qtype: 'funcionarios.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 4, prazo });
          const linhas = registros.filter(f => f && f.id).map(f => linhaFuncionarioDoIxc(f, new Date(agora)));
          if (linhas.length) await sbUpsert('ixc_funcionarios', linhas, { conflito: 'id' });
          resultado.funcionarios = linhas.length;
          extra.os_funcionarios_em = new Date(agora).toISOString();
        } catch (err) { resultado.funcionarios_erro = semDadosDoCliente(err.message || err); }
        etapa('funcionarios');
      }
      // códigos que a equipe usa nas OS (filial, origem do endereço): das últimas 50, uma vez por dia
      let codigos = cfg.os_codigos || null;
      if (!codigos || !codigos.em || agora - Date.parse(codigos.em) > 24 * 3600e3) {
        try {
          const { registros } = await ixcListar('su_oss_chamado', { qtype: 'su_oss_chamado.id', query: '0', oper: '>', sortorder: 'desc' }, { paginas: 1, rp: 50, prazo });
          codigos = { ...codigosDasOs(registros), em: new Date(agora).toISOString(), lidas: registros.length };
          extra.os_codigos = codigos;
        } catch (err) { resultado.codigos_erro = semDadosDoCliente(err.message || err); }
        etapa('codigos');
      }
      // o que o técnico lançou nas OS → comodato do contrato, ANTES de fechar a OS:
      // depois de fechada, o IXC não aceita mais comodato por ela (só pelo contrato)
      if (['teste', 'ativo'].includes(cfg.comodato_ixc)) {
        try {
          const rc = await processarComodatos({ ...io, ...gravarComodato(prazo) },
            { agora: new Date(agora), ...opcoesComodato(cfg), ate: Math.min(prazo - 12e3, Date.now() + 25e3) });
          if (rc.feitas || rc.falhas || rc.adiadas || rc.esperando) resultado.comodatos = rc;
        } catch (err) { resultado.comodatos = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
        etapa('comodatos_envio');
      }
      // fila de gravações no IXC (abrir OS, encaminhar, agendar, executar, fechar)
      // (o técnico executa, reagenda, finaliza: o gatilho campo_os_para_ixc põe na fila)
      try {
        resultado.acoes = await processarAcoesIxc(io, { agora: new Date(agora), codigos, tecnicos,
          responsavel: cfg.os_fechar_responsavel, fecharModo: cfg.os_fechar || 'desligado' });
      }
      catch (err) { resultado.acoes = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
      etapa('acoes');
      // localização da casa (GPS do técnico ao finalizar) → cadastro do cliente no IXC
      if (['teste', 'ativo'].includes(cfg.coord_ixc)) {
        try {
          resultado.localizacoes = await processarLocalizacoesIxc(io, { agora: new Date(agora), modo: cfg.coord_ixc, clienteTeste: cfg.coord_ixc_teste, ate: prazo });
        } catch (err) { resultado.localizacoes = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
        etapa('localizacoes');
      }
      // sondagem do IXC (só estrutura: nomes de campos, totais, contagem de códigos), quando pedida
      if (Array.isArray(cfg.sondagem_pedido) && cfg.sondagem_pedido.length) {
        try { extra.sondagem_resultado = await sondarIxc(io, cfg.sondagem_pedido, { agora: new Date(agora) }); }
        catch (err) { extra.sondagem_resultado = { em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; }
        extra.sondagem_pedido = null;
      }
      // rede de fibra do IXC (caixas, projetos, vínculo caixa/porta de cada cliente): a cada 10 min
      if (!cfg.fibra_em || agora - Date.parse(cfg.fibra_em) > FIBRA_CADA_MS) {
        try { extra.fibra_resultado = await copiarRedeFibra(io, { agora: new Date(agora) }); }
        catch (err) { extra.fibra_resultado = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; }
        extra.fibra_em = new Date(agora).toISOString();
        // MoviFiber ↔ IXC: compara o vínculo caixa/porta dos dois lados e decide o que vai para onde
        if (extra.fibra_resultado && extra.fibra_resultado.ok && ['previa', 'ativo'].includes(cfg.fibra_sinc)) {
          try { extra.fibra_sinc_resultado = await reconciliarFibra(io, { modo: cfg.fibra_sinc, agora: new Date(agora) }); }
          catch (err) { extra.fibra_sinc_resultado = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; }
        }
        etapa('fibra');
      }
      // estoque do IXC (produtos, saldo por almoxarifado, patrimônio) e o dono de cada
      // comodato: cópia a cada 30 min, só leitura, para a carga do estoque no MoviOne.
      // Com o estoque do MoviOne em uso (carga feita e movimentação lançada depois),
      // o oficial é o MoviOne: a cópia para.
      if (!cfg.estoque_em || agora - Date.parse(cfg.estoque_em) > ESTOQUE_CADA_MS) {
        let emUso = false;
        try { emUso = (await io.sbRpc('estoque_carga_em_uso', {})) === true; } catch (err) { console.error('[ixc-sync] estoque em uso?', String(err.message || err).slice(0, 120)); }
        if (emUso) {
          // só o cadastro dos produtos continua sendo copiado (a cada 6 h): preço, unidade e produto
          // novo do IXC são o que o comodato usa. Saldo e patrimônio não: o oficial é o MoviOne.
          // (tem item esperando o escritório dizer qual produto é: toda vez, porque pode ser novo no IXC)
          const antes = cfg.estoque_resultado || {}, esperaProduto = ((await sb('ixc_acoes?acao=eq.comodato&status=eq.falhou&or=(erro.ilike.*criou%20o%20produto*,erro.ilike.*estoque%20normal*)&dados->>dispensado=is.null&select=id&limit=1').catch(() => null)) || []).length > 0;
          const venceu = esperaProduto || !antes.produtos_em || agora - Date.parse(antes.produtos_em) > 6 * 3600e3;
          let produtos_em = antes.produtos_em || null;
          if (venceu) { try { await copiarProdutosDoIxc(io, { agora: new Date(agora) }); produtos_em = new Date(agora).toISOString(); } catch (err) { console.error('[ixc-sync] produtos', String(err.message || err).slice(0, 120)); } }
          extra.estoque_resultado = { ok: true, em: new Date(agora).toISOString(), pulado: 'o estoque oficial agora é o do MoviOne', produtos_em };
        } else {
          try { extra.estoque_resultado = await copiarEstoqueDoIxc(io, { agora: new Date(agora) }); }
          catch (err) { extra.estoque_resultado = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; }
          etapa('estoque');
          try {
            const rc = await resolverComodatosIxc(io, { agora: new Date(agora), ate: Math.min(prazo - 15e3, Date.now() + 20e3) });
            if (rc.lidos || rc.pendentes) resultado.comodatos_ixc = rc;
          } catch (err) { resultado.comodatos_ixc = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
          etapa('comodatos');
        }
        extra.estoque_em = new Date(agora).toISOString();
      }
      // vínculos que o MoviFiber mudou → cadastro de fibra no IXC
      if (['teste', 'ativo'].includes(cfg.fibra_gravar)) {
        try { resultado.fibra_vinculos = await processarVinculosFibra(io, { modo: cfg.fibra_gravar, clienteTeste: cfg.fibra_teste, max: 6, agora: new Date(agora), ate: prazo }); }
        catch (err) { resultado.fibra_vinculos = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
        etapa('fibra_vinculos');
      }
      // faturas a receber (fotografia para o levantamento do reajuste), quando pedida
      if (cfg.faturas_pedido) {
        try { extra.faturas_resultado = await lerFaturasAbertas(io, { agora: new Date(agora) }); }
        catch (err) { extra.faturas_resultado = { ok: false, em: new Date(agora).toISOString(), erro: semDadosDoCliente(err.message || err) }; }
        extra.faturas_pedido = null;
      }
    }
  } catch (err) {
    resultado = { ok: false, modo, erro: semDadosDoCliente(err.message || err) };
    console.error('[ixc-sync] OS:', resultado.erro);
  }
  // contas a pagar do IXC: a leitura vem a cada 15 min, se sobrar tempo nesta rodada. No modo
  // ativo, o que a equipe acabou de lançar ou pagar não espera: se há algo pronto, lê e manda já
  const pagarFaz = cfg.pagar_em ? agora - Date.parse(cfg.pagar_em) : Infinity;
  if (PAGAR_MODOS_LEITURA.includes(cfg.pagar_modo) && prazo - Date.now() > 25e3
      && (pagarFaz > PAGAR_CADA_MS || (cfg.pagar_modo === 'ativo' && pagarFaz > 60e3 && await temPagarPronto()))) {
    try {
      const p = await rodarPagar(cfg, prazo);
      resultado.pagar = { ok: p.ok, lidos: p.lidos, novos: p.novos, alterados: p.alterados, pulado: p.pulado, erro: p.erro, ms: p.ms };
    } catch (err) { resultado.pagar = { ok: false, erro: semDadosDoCliente(err.message || err) }; }
    etapa('pagar');
  }
  resultado.ms = Date.now() - agora;
  await sb('ixc_sync_config?id=eq.1', {
    method: 'PATCH', prefer: 'return=minimal',
    body: { os_resultado: resultado, os_em: new Date(agora).toISOString(), os_rodando_desde: null, ...extra },
  }).catch(err => console.error('[ixc-sync] gravar rodada das OS:', err.message));
  const { ok, criados, atualizados, reatribuidas, retiradas, agendadas, lidas, ms } = resultado;
  const a = resultado.acoes || {};
  return { ok, modo, lidas, criados, atualizados, reatribuidas, retiradas, agendadas, acoes_feitas: a.feitas, acoes_falhas: a.falhas, ms };
}

async function lerConfig() {
  const r = await sb('ixc_sync_config?id=eq.1&select=*');
  return (r && r[0]) || null;
}

function tokenConfere(recebido, esperado) {
  const a = Buffer.from(String(recebido || ''));     // compara em bytes: acento muda o tamanho
  const b = Buffer.from(String(esperado || ''));
  return a.length >= 20 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// o técnico do moviTec, pela sessão dele (o crachá é a linha em campo_tecnicos)
async function tecnicoQueChama(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const r = await fetch(`${sbUrl()}/auth/v1/user`, { headers: { apikey: process.env.SUPABASE_ANON_KEY || sbKey(), Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  if (!u || !u.id) return null;
  const t = await sb(`campo_tecnicos?user_id=eq.${encodeURIComponent(u.id)}&select=id,nome,status&limit=1`);
  if (!t || !t[0] || (t[0].status && t[0].status !== 'ativo')) return null;
  return { id: t[0].id, nome: t[0].nome || 'Técnico' };
}

/* Autorização e troca de ONU pelo app do técnico (ver _ixc_onu.js). */
async function acaoOnu(acao, b, req, res) {
  const tec = await tecnicoQueChama(req);
  if (!tec) return res.status(401).json({ erro: 'Sessão expirada: entre de novo no moviTec.' });
  const cfg = ((await sb('ixc_sync_config?id=eq.1&select=onu_modo,onu_teste')) || [])[0] || {};
  if (acao === 'onu.modo') return res.status(200).json({ ok: true, ligado: (cfg.onu_modo || 'desligado') !== 'desligado' });
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return res.status(500).json({ erro: 'IXC não configurado no servidor.' });
  const prazo = Date.now() + 52e3;
  const io = { sb, ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), ixcGrade: (t, f) => ixcGrade(t, f, prazo, 25e3),
    ixcInserirFibra: c => ixcOnuPost('radpop_radio_cliente_fibra', c, 20e3), ixcBotao: (ep, c, ms) => ixcOnuPost(ep, c, Math.min(ms || 30e3, 50e3)),
    ixcExcluirFibra: id => ixcOnuExcluirFibra(id, 25e3) };
  /* O que o técnico viu (tela e lista de pendentes) e o que foi recusado vai
     para ixc_onu_eventos: recusa antes de gravar não deixa rastro em
     ixc_onu_autorizacoes, só na tela do técnico. Só ids, posição na OLT e o
     serial da ONU. Se o registro falhar ou demorar (mais de 3 s), a resposta ao app é a mesma. */
  const registrar = (resultado, mensagem = null, dados = null) => noMaximo(sb('ixc_onu_eventos', { method: 'POST', prefer: 'return=minimal',
    body: { acao, os_id: idValido(b.os_id), tecnico_id: idValido(tec.id), resultado, mensagem: mensagem ? String(mensagem).slice(0, 600) : null, dados } }).catch(() => null), 3e3);
  const pedido = () => (['onu.autorizar', 'onu.desautorizar'].includes(acao)
    ? { login: idValido(b.login), olt: idValido(b.olt), serial: serialLimpo(b.serial) || null, fibra: idValido(b.fibra), caixa: idValido(b.caixa), porta: Number.parseInt(b.porta, 10) || null, perfil: idValido(b.perfil) }
    : acao === 'onu.continuar' ? { autorizacao: idValido(b.id) } : null);
  try {
    if (acao === 'onu.inicio') {
      const r = await inicioOnu(io, { tec, osId: b.os_id, cfg });
      await registrar('ok', null, { simulacao: r.simulacao, logins: r.logins.map(l => ({ id: l.id, da_os: l.da_os, onus_no_login: l.onus_no_login, olt: l.onu_local ? l.onu_local.olt : null })) });
      return res.status(200).json(r);
    }
    if (acao === 'onu.pendentes') {
      const { _diag, ...r } = await pendentesOnu(io, { tec, osId: b.os_id, cfg });
      await registrar('ok', null, { olts: r.olts, falhas: r.falhas.map(f => f.olt), onus: _diag });
      return res.status(200).json(r);
    }
    if (acao === 'onu.portas') return res.status(200).json(await portasDaCaixa(io, { tec, osId: b.os_id, caixa: b.caixa, cfg }));
    if (acao === 'onu.autorizar') return res.status(200).json(await autorizarOnu(io, { tec, osId: b.os_id, cfg, loginId: b.login, olt: b.olt, serial: b.serial, caixaId: b.caixa, porta: b.porta, perfilId: b.perfil }));
    if (acao === 'onu.continuar') return res.status(200).json(await continuarOnu(io, { tec, id: b.id, repetir: b.repetir === true }));
    if (acao === 'onu.desautorizar') return res.status(200).json(await desautorizarOnu(io, { tec, osId: b.os_id, cfg, loginId: b.login, serial: b.serial, fibraId: b.fibra }));
    return res.status(400).json({ erro: 'ação desconhecida' });
  } catch (err) {
    if (err instanceof ErroOnu) {
      const { mensagem_registro, ...porque } = err.dados || {};
      await registrar('recusada', mensagem_registro || err.message, { ...porque, pedido: pedido() });
      return res.status(err.status).json({ erro: err.message });
    }
    const msg = semDadosDoCliente(err.message || err);
    console.error('[ixc-sync] onu:', msg);
    await registrar('erro', msg, { pedido: pedido() });
    return res.status(502).json({ erro: `Não consegui falar com o IXC: ${msg.slice(0, 160)}` });
  }
}

/* ---- Cadastro do cliente › Ordens de serviço ------------------------------
   os.cliente   → as OS do cliente no IXC + o que os formulários precisam
   os.historico → o histórico de uma OS (só se ela for do cliente)
   os.encaminhar | os.agendar | os.fechar → grava no IXC na hora e relê */
const MAX_OS_DO_CLIENTE = 100;
async function listarOsDoCliente(ixcId, prazo) {
  const [lista, diagnosticos] = await Promise.all([
    ixcListar('su_oss_chamado', { qtype: 'su_oss_chamado.id_cliente', query: ixcId, oper: '=', sortname: 'su_oss_chamado.id', sortorder: 'desc' }, { paginas: 1, rp: MAX_OS_DO_CLIENTE, prazo }),
    ixcListar('su_diagnostico', { qtype: 'su_diagnostico.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 1, rp: 200, prazo }).catch(() => ({ registros: [] })),
  ]);
  const regs = lista.registros || [];
  const ids = regs.map(o => idValido(o.id)).filter(Boolean);
  const [funcs, assuntos, setores, tecs, mt, cfg] = await Promise.all([
    sb('ixc_funcionarios?select=id,nome,ativo&order=nome.asc&limit=1000').catch(() => []),
    sb('ixc_assuntos?select=id,assunto&limit=1000').catch(() => []),
    sb('ixc_setores?select=id,setor&order=setor.asc&limit=300').catch(() => []),
    sb('campo_tecnicos?ixc_funcionario_id=not.is.null&select=nome,ixc_funcionario_id').catch(() => []),
    ids.length ? sb(`campo_os?ixc_os_id=in.(${ids.join(',')})&select=id,ixc_os_id,numero,status,tecnico_nome,reagendado_para,reagendado_motivo,solucao,finalizado_em`).catch(() => []) : [],
    sb('ixc_sync_config?id=eq.1&select=os_fechar_responsavel').catch(() => []),
  ]);
  const nomeFunc = new Map((funcs || []).map(f => [String(f.id), f.nome]));
  const aba = osDoClienteNaAba(regs, {
    funcionarios: nomeFunc,
    assuntos: new Map((assuntos || []).map(a => [String(a.id), a.assunto])),
    setores: new Map((setores || []).map(x => [String(x.id), String(x.setor || '').trim()])),
    movitec: new Map((mt || []).map(o => [String(o.ixc_os_id), o])),
  });
  const doMovitec = new Set((tecs || []).map(t => String(t.ixc_funcionario_id)));
  return {
    ok: true, lido_em: new Date().toISOString(), ...aba, limite: regs.length >= MAX_OS_DO_CLIENTE ? MAX_OS_DO_CLIENTE : null,
    opcoes: {
      setores: (setores || []).map(x => ({ id: String(x.id), nome: String(x.setor || '').trim() || `Setor #${x.id}` })),
      // ativos; o técnico do moviTec vem marcado (a OS chega ao celular dele)
      colaboradores: (funcs || []).filter(f => f.ativo !== false).map(f => ({ id: String(f.id), nome: f.nome, movitec: doMovitec.has(String(f.id)) })),
      diagnosticos: (diagnosticos.registros || []).filter(x => idValido(x.id) && !['N', 'n', '0'].includes(String(x.ativo ?? 'S')))
        .map(x => ({ id: String(x.id), nome: String(x.descricao || '').trim() || `Diagnóstico #${x.id}` })),
      responsavel: idValido(((cfg || [])[0] || {}).os_fechar_responsavel),
    },
  };
}

async function acaoOsDoCliente(acao, b, quem, res) {
  if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return res.status(500).json({ erro: 'IXC não configurado no servidor (IXC_USER / IXC_TOKEN na Vercel)' });
  const ixcId = idValido(b.ixc_id);
  if (!ixcId) return res.status(400).json({ erro: 'este cliente não está vinculado ao IXC' });
  const prazo = Date.now() + 40e3;
  try {
    if (acao === 'os.cliente') return res.status(200).json(await listarOsDoCliente(ixcId, prazo));
    if (acao === 'os.historico') {
      const osId = idValido(b.ixc_os_id);
      if (!osId) return res.status(400).json({ erro: 'falta o número da OS' });
      const v = await ixcListar('su_oss_chamado', { qtype: 'su_oss_chamado.id', query: osId, oper: '=' }, { paginas: 1, rp: 1, prazo });
      const os = (v.registros || [])[0];
      if (!os || idValido(os.id_cliente) !== ixcId) return res.status(404).json({ erro: 'esta OS não é deste cliente' });
      const [msgs, eventos, funcs] = await Promise.all([
        ixcListar('su_oss_chamado_mensagem', { qtype: 'su_oss_chamado_mensagem.id_chamado', query: osId, oper: '=', sortname: 'su_oss_chamado_mensagem.id', sortorder: 'asc' }, { paginas: 1, rp: 200, prazo }),
        ixcListar('su_oss_evento', { qtype: 'su_oss_evento.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 1, rp: 100, prazo }).catch(() => ({ registros: [] })),
        sb('ixc_funcionarios?select=id,nome&limit=1000').catch(() => []),
      ]);
      return res.status(200).json({ ok: true, historico: historicoDaOs(msgs.registros || [], {
        eventos: new Map((eventos.registros || []).map(e => [String(e.id), String(e.descricao || '').trim()])),
        funcionarios: new Map((funcs || []).map(f => [String(f.id), f.nome])),
      }) });
    }
    const qual = acao.slice(3);
    if (!ACOES_DO_ESCRITORIO.includes(qual)) return res.status(400).json({ erro: 'ação desconhecida' });
    const cfg = await sb('ixc_sync_config?id=eq.1&select=os_fechar_responsavel').then(l => (l || [])[0] || {}).catch(() => ({}));
    const io = { ixcListar: (t, f, o = {}) => ixcListar(t, f, { ...o, prazo }), ixcGravar: (ep, c) => ixcGravar(ep, c, prazo), sb };
    const r = await acaoOsDoEscritorio(io, { acao: qual, ixcOsId: b.ixc_os_id, ixcClienteId: ixcId, dados: b.dados && typeof b.dados === 'object' ? b.dados : {},
      autor: quem.nome, responsavel: cfg.os_fechar_responsavel });
    if (!r.ok) return res.status(422).json({ erro: r.erro });
    // devolve a lista já relida: a tela atualiza sem outra viagem
    const lista = await listarOsDoCliente(ixcId, Math.max(prazo, Date.now() + 15e3)).catch(() => null);
    return res.status(200).json({ ok: true, feito: { acao: qual, ixc_os_id: String(b.ixc_os_id), status: r.status }, ...(lista || {}) });
  } catch (err) {
    console.error('[ixc-sync os]', acao, String(err.message || err).slice(0, 200));
    return res.status(502).json({ erro: semDadosDoCliente(err.message || err) });
  }
}

// quem está chamando, pela sessão do MoviOne
async function quemChama(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const r = await fetch(`${sbUrl()}/auth/v1/user`, {
    headers: { apikey: process.env.SUPABASE_ANON_KEY || sbKey(), Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  if (!u || !u.id) return null;
  const p = await sb(`perfis?id=eq.${encodeURIComponent(u.id)}&select=nome,perfil,modulos,modulos_ver`);
  if (!p || !p[0]) return null;
  return { id: u.id, nome: p[0].nome || u.email || 'usuário', perfil: p[0].perfil, modulos: p[0].modulos, modulos_ver: p[0].modulos_ver };
}

// Usuários › Módulos: esta tela é "só ver" para quem chama? (a mesma regra de soVerBarra(dono) no MoviOne)
export const soVe = (quem, tela) => !!quem && quem.perfil !== 'admin'
  && Array.isArray(quem.modulos) && Array.isArray(quem.modulos_ver) && quem.modulos_ver.includes(tela);
// ler o receber do IXC não muda nada lá nem aqui: basta ter uma das telas que usam
export const veReceber = quem => !!quem && (quem.perfil === 'admin' || (quem.perfil === 'operador'
  && (!Array.isArray(quem.modulos) || ['contas', 'caixa', 'diario'].some(t => quem.modulos.includes(t)))));
// pode alterar o Contas a Pagar (a mesma regra da tela: Usuários › Módulos, sem "só ver")
export const podeContas = quem => !!quem && (quem.perfil === 'admin' || (quem.perfil === 'operador'
  && (!Array.isArray(quem.modulos) || quem.modulos.includes('pagar')) && !soVe(quem, 'pagar')));

async function rodar(cfg, { manual = null } = {}) {
  const agora = Date.now();
  if (!manual && !cfg.ativo) return { ok: true, desligado: true };
  // reserva a rodada: ninguém rodando (ou a anterior morreu) e, no
  // agendador, o intervalo vencido. Quem não conseguir mudar a linha não roda.
  const conds = [`or(rodando_desde.is.null,rodando_desde.lt.${new Date(agora - TRAVA_MS).toISOString()})`];
  if (!manual) conds.push(`or(ultima_execucao.is.null,ultima_execucao.lt.${new Date(agora - intervaloAgora(cfg, new Date(agora)) * 60e3 + FOLGA_MS).toISOString()})`);
  const pego = await sb(`ixc_sync_config?id=eq.1&and=(${conds.join(',')})`, {
    method: 'PATCH', prefer: 'return=representation',
    body: { rodando_desde: new Date(agora).toISOString(), ultima_execucao: new Date(agora).toISOString() },
  });
  if (!Array.isArray(pego) || !pego.length) {
    return { ok: true, pulado: manual ? 'já tem uma sincronização em andamento' : 'ainda não deu o intervalo ou já está rodando' };
  }

  let resultado, apoioEm = null;
  try {
    if (!process.env.IXC_USER || !process.env.IXC_TOKEN) throw new Error('IXC não configurado no servidor (IXC_USER / IXC_TOKEN na Vercel)');
    const prazo = agora + PRAZO_IXC_MS;
    const io = { ixcTudo: t => ixcTudo(t, prazo), sbTudo, sbUpsert, sbRpc: (nome, corpo) => sb(`rpc/${nome}`, { method: 'POST', body: corpo }) };
    resultado = { ok: true, ...(await sincronizarTudoDoIxc(io)) };
    // grupos de velocidade e carteiras (Termo de Adesão): mudam pouco
    const apoioVelho = !cfg.apoio_em || agora - new Date(cfg.apoio_em).getTime() > APOIO_CADA_MS;
    if (apoioVelho && Date.now() - agora < 35e3) {
      try {
        resultado.apoio = await sincronizarApoioDoIxc({ ...io, ixcTudo: t => ixcTudo(t, Date.now() + 8e3) });
        apoioEm = new Date().toISOString();
      } catch (err) { resultado.avisos.push('grupos/carteiras: ' + String(err.message || err).slice(0, 160)); }
    }
  } catch (err) {
    resultado = { ok: false, erro: String(err.message || err).slice(0, 300) };
  }
  resultado.em = new Date(agora).toISOString();
  resultado.origem = manual ? `manual por ${manual}` : 'automática';
  await sb('ixc_sync_config?id=eq.1', {
    method: 'PATCH', prefer: 'return=minimal',
    body: { rodando_desde: null, ultimo_resultado: resultado, ...(apoioEm ? { apoio_em: apoioEm } : {}) },
  }).catch(err => console.error('[ixc-sync] gravar resultado:', err.message));
  if (!resultado.ok) console.error('[ixc-sync]', resultado.erro);
  return resultado;
}

function statusDe(cfg, quem) {
  const { token, ...resto } = cfg;                                   // o token nunca sai daqui
  const rodando = !!cfg.rodando_desde && Date.now() - new Date(cfg.rodando_desde).getTime() < TRAVA_MS;
  let proxima = null;
  if (cfg.ativo) {
    const base = cfg.ultima_execucao ? new Date(cfg.ultima_execucao).getTime() + intervaloAgora(cfg) * 60e3 : Date.now();
    proxima = new Date(Math.max(base, Date.now()) + (cfg.ultima_execucao ? 0 : 5 * 60e3)).toISOString();
  }
  return { ok: true, config: { ...resto, rodando, intervalo_agora_min: intervaloAgora(cfg) }, proxima, intervalos: INTERVALOS, admin: quem.perfil === 'admin' };
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ erro: 'use POST' });
  const b = req.body || {};
  const acao = String(b.acao || '');
  try {
    // ---- o agendador do banco: sem pessoa, com o token da tabela ----
    if (acao === 'rodar' || acao === 'os' || acao === 'sondar' || acao === 'receber' || acao === 'receber_antigos' || acao === 'comodato') {
      let cfg = null;
      try { cfg = await lerConfig(); } catch { cfg = null; }
      if (!cfg || !tokenConfere(req.headers['x-sync-token'], cfg.token)) return res.status(401).json({ erro: 'token do agendador inválido' });
      if (acao === 'os') return res.status(200).json(await rodarOs(cfg, Date.now() + 50e3));
      if (acao === 'sondar') return res.status(200).json(await rodarSondagem(cfg, Date.now() + 50e3));
      if (acao === 'comodato') return res.status(200).json(await rodarComodatos(cfg, Date.now() + 50e3));
      if (acao === 'receber') return res.status(200).json(await rodarReceber(cfg, Date.now() + 50e3, { completa: b.completa === true }));
      if (acao === 'receber_antigos') return res.status(200).json(await guardarReceberAntigo(cfg, Date.now() + 50e3));
      return res.status(200).json(await rodar(cfg));
    }

    // ---- o app do técnico: autorizar ONU ----
    if (acao.startsWith('onu.')) return await acaoOnu(acao, b, req, res);

    // ---- a tela do MoviOne ----
    const quem = await quemChama(req);
    if (!quem) return res.status(401).json({ erro: 'sessão expirada: entre de novo no MoviOne' });
    if (!['admin', 'operador'].includes(quem.perfil)) return res.status(403).json({ erro: 'sem acesso à integração com o IXC' });
    // ---- cadastro do cliente › Ordens de serviço: lidas e gravadas direto no IXC ----
    if (acao.startsWith('os.')) return await acaoOsDoCliente(acao, b, quem, res);
    // ---- Métricas recorrentes: lido direto do IXC, na hora ----
    if (acao === 'metricas.ativacoes') {
      const prazo = Date.now() + 45e3;
      const [contratos, planos, clientes, produtos, descontos, acrescimos] = await Promise.all(
        ['cliente_contrato', 'vd_contratos', 'cliente', 'vd_contratos_produtos', 'cliente_contrato_descontos', 'cliente_contrato_acrescimos'].map(t => ixcTudo(t, prazo)));
      // bairros que a equipe juntou ("AGROVILA POMAR" conta como "POMAR"): quem aplica é a tela
      const juntos = await sb('metricas_bairro_alias?select=de,para&limit=1000').catch(() => []);
      const { motivos, doIxc } = await nomesDeMotivos(prazo);
      return res.status(200).json({ ok: true, lido_em: new Date().toISOString(), contratos: contratos.length,
        bairros_juntos: Object.fromEntries((juntos || []).map(j => [j.de, j.para])), motivos,
        motivos_do_ixc: doIxc,
        linhas: ativacoesDoIxc({ contratos, planos, clientes, produtos, descontos, acrescimos }) });
    }
    /* Inteligência Financeira › Crescimento: data e motivo da saída de cada
       contrato que deixou de ser ativo, por cliente. */
    if (acao === 'inteligencia.saidas') {
      const prazo = Date.now() + 45e3;
      const [contratos, nomes] = await Promise.all([ixcTudo('cliente_contrato', prazo), nomesDeMotivos(prazo)]);
      return res.status(200).json({ ok: true, lido_em: new Date().toISOString(), motivos: nomes.motivos, saidas: saidasDoIxc(contratos) });
    }
    /* Juntar bairros: { de, para } grava; para vazio desfaz. O destino nunca é
       um bairro que já conta como outro, e quem apontava para `de` passa a
       apontar para o novo destino — a regra fica sempre de um nível só. */
    /* Nomear um código de motivo de cancelamento (nome vazio apaga). */
    if ((acao === 'metricas.motivo_nomear' || acao === 'metricas.bairro_juntar') && soVe(quem, 'metricas')) {
      return res.status(403).json({ erro: 'Seu usuário só pode ver as Métricas, sem alterar.' });
    }
    if (acao === 'metricas.motivo_nomear') {
      const codigo = String(b.codigo || '').trim();
      const nome = String(b.nome || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!/^d?[0-9]{1,9}$/.test(codigo)) return res.status(400).json({ erro: 'código inválido' });
      if (!nome) await sb(`metricas_motivos?codigo=eq.${codigo}`, { method: 'DELETE', prefer: 'return=minimal' });
      else await sb('metricas_motivos?on_conflict=codigo', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
        body: { codigo, nome, atualizado_por: quem.nome, atualizado_em: new Date().toISOString() } });
      const nomeados = await sb('metricas_motivos?select=codigo,nome&limit=500');
      return res.status(200).json({ ok: true, nomeados: Object.fromEntries((nomeados || []).map(m => [m.codigo, m.nome])) });
    }
    if (acao === 'metricas.bairro_juntar') {
      const de = bairroLimpo(b.de), para = bairroLimpo(b.para);
      if (!de || de.length > 80 || (para && para.length > 80)) return res.status(400).json({ erro: 'bairro inválido' });
      if (!para || para === de) {
        await sb(`metricas_bairro_alias?de=eq.${encodeURIComponent(de)}`, { method: 'DELETE', prefer: 'return=minimal' });
      } else {
        const atuais = await sb('metricas_bairro_alias?select=de,para&limit=1000');
        const destino = ((atuais || []).find(j => j.de === para) || {}).para || para;
        if (destino === de) return res.status(400).json({ erro: `${para} já conta como ${de}: desfaça essa junção antes` });
        const agora = new Date().toISOString();
        await sb('metricas_bairro_alias?on_conflict=de', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
          body: { de, para: destino, atualizado_por: quem.nome, atualizado_em: agora } });
        await sb(`metricas_bairro_alias?para=eq.${encodeURIComponent(de)}`, { method: 'PATCH', prefer: 'return=minimal',
          body: { para: destino, atualizado_por: quem.nome, atualizado_em: agora } });
      }
      const juntos = await sb('metricas_bairro_alias?select=de,para&limit=1000');
      return res.status(200).json({ ok: true, bairros_juntos: Object.fromEntries((juntos || []).map(j => [j.de, j.para])) });
    }
    const cfg = await lerConfig();
    if (!cfg) return res.status(500).json({ erro: 'falta criar a tabela ixc_sync_config no banco' });
    const comFuncionarios = async st => {
      const [funcionarios, tecs] = await Promise.all([
        sb('ixc_funcionarios?ativo=eq.true&select=id,nome&order=nome.asc&limit=500').catch(() => []),
        sb('campo_tecnicos?select=nome,status,ixc_funcionario_id&order=nome.asc').catch(() => []),
      ]);
      const nomeIxc = new Map((funcionarios || []).map(f => [String(f.id), f.nome]));
      // últimas ONUs autorizadas ou trocadas pelos técnicos: só serial, técnico e resultado
      const onus = await sb(`ixc_onu_autorizacoes?select=id,tipo,criado_em,tecnico_nome,serial,status,erro&order=id.desc&limit=8`).catch(() => []);
      return { ...st, onus: (onus || []).map(o => ({ em: o.criado_em, tipo: o.tipo === 'desautorizar' ? 'desautorizar' : 'autorizar', tecnico: o.tecnico_nome || null, serial: String(o.serial || '').slice(0, 32), status: o.status, erro: o.erro ? String(o.erro).slice(0, 200) : null })),
        funcionarios: funcionarios || [],
        tecnicos_ixc: (tecs || []).filter(t => t.status !== 'inativo').map(t => ({ nome: t.nome, ixc: t.ixc_funcionario_id ? (nomeIxc.get(String(t.ixc_funcionario_id)) || `#${t.ixc_funcionario_id}`) : null })) };
    };
    if (acao === 'status') return res.status(200).json(await comFuncionarios(statusDe(cfg, quem)));
    // ---- Contas a Pagar › IXC: ler o pagar do IXC agora (Etapa 1, só leitura no IXC) ----
    if (acao === 'pagar.sincronizar') {
      if (!podeContas(quem)) return res.status(403).json({ erro: 'Seu usuário só pode ver o Contas a Pagar, sem alterar.' });
      if (!PAGAR_MODOS_LEITURA.includes(cfg.pagar_modo)) return res.status(400).json({ erro: 'A leitura do contas a pagar do IXC está desligada.' });
      return res.status(200).json(await rodarPagar(cfg, Date.now() + 45e3, { manual: quem.nome }));
    }
    // ---- Contas a Receber e Fechamento de Caixa: ler os recebimentos do IXC agora (só leitura no IXC) ----
    if (acao === 'receber.sincronizar') {
      if (!veReceber(quem)) return res.status(403).json({ erro: 'Seu usuário não tem o Contas a Receber.' });
      return res.status(200).json(await rodarReceber(cfg, Date.now() + 45e3, { manual: quem.nome }));
    }
    if (quem.perfil !== 'admin') return res.status(403).json({ erro: 'só o administrador muda a sincronização automática' });
    // contas a pagar: manda ao IXC um item da fila, recalculado na hora (modo teste ou ativo)
    if (acao === 'pagar.enviar') {
      if (!PAGAR_MODOS_ENVIO.includes(cfg.pagar_modo)) return res.status(400).json({ erro: 'Ligue o modo teste do contas a pagar para mandar ao IXC.' });
      if (!process.env.IXC_USER || !process.env.IXC_TOKEN) return res.status(500).json({ erro: 'IXC não configurado no servidor' });
      const agora = Date.now();
      if (!(await pegarTravaPagar(agora))) return res.status(409).json({ erro: 'Há uma leitura ou um envio do contas a pagar em andamento. Tente de novo em instantes.' });
      const prazo = agora + 45e3;
      let r, erro = null;
      try {
        // antes de criar, relê o IXC: alguém pode ter lançado a mesma conta lá há poucos minutos
        // (a leitura liga o par igual, e o item deixa de estar pronto)
        if (String(b.operacao || '') === 'criar') {
          const lido = await sincronizarPagar(ioPagar(prazo), { desde: cfg.pagar_desde || '2026-01-01', agora: new Date(agora), apoioEm: cfg.pagar_apoio_em });
          if (!lido || !lido.ok) throw new Error('não deu para ler o contas a pagar do IXC agora: nada foi enviado');
        }
        r = await enviarUm(ioPagar(prazo), { lancamento_id: b.lancamento_id, operacao: String(b.operacao || '') },
          { modo: cfg.pagar_modo, partes: cfg.pagar_partes === true, quem: quem.nome, agora: new Date(agora), ate: prazo });
      } catch (err) { erro = semDadosDoCliente(err.message || err); }
      // solta a trava antes de responder (a função pode ser congelada logo depois da resposta)
      await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: { pagar_rodando_desde: null } }).catch(() => null);
      return erro ? res.status(400).json({ erro }) : res.status(200).json(r);
    }
    // contas a pagar do IXC: desligado / prévia (só lê) / teste (lê; o administrador manda
    // um por um) / ativo (manda sozinho; pede confirmação e marca o início do envio)
    if (acao === 'pagar_salvar') {
      const modo = String(b.pagar_modo || '');
      if (!['desligado', 'previa', 'teste', 'ativo'].includes(modo)) return res.status(400).json({ erro: 'modo inválido' });
      if (modo === 'ativo' && cfg.pagar_modo !== 'ativo' && b.confirmo !== true) return res.status(400).json({ erro: 'confirme o modo ativo: ele grava no IXC sozinho' });
      const mudar = { pagar_modo: modo, atualizado_em: new Date().toISOString(), atualizado_por: quem.nome };
      if (modo !== cfg.pagar_modo) mudar.pagar_em = null;
      // no ativo, o que foi lançado antes de hoje não vai sozinho (a equipe manda, se quiser)
      if (modo === 'ativo' && !cfg.pagar_envio_desde) mudar.pagar_envio_desde = new Date(`${diaFortaleza()}T00:00:00-03:00`).toISOString();
      const novo = await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=representation', body: mudar });
      const c = (novo && novo[0]) || cfg;
      return res.status(200).json({ ok: true, pagar_modo: c.pagar_modo, pagar_envio_desde: c.pagar_envio_desde || null });
    }

    if (acao === 'salvar') {
      const intervalo = Number(b.intervalo_min);
      if (!INTERVALOS.includes(intervalo)) return res.status(400).json({ erro: 'intervalo inválido' });
      const novo = await sb('ixc_sync_config?id=eq.1', {
        method: 'PATCH', prefer: 'return=representation',
        body: { ativo: b.ativo === true, intervalo_min: intervalo, atualizado_em: new Date().toISOString(), atualizado_por: quem.nome },
      });
      return res.status(200).json(statusDe((novo && novo[0]) || cfg, quem));
    }
    // OS do IXC → Central: desligado / só contar (prévia) / trazendo (ativo)
    if (acao === 'os_salvar') {
      const body = { atualizado_em: new Date().toISOString(), atualizado_por: quem.nome };
      if (b.os_modo !== undefined) {
        const modo = String(b.os_modo || '');
        if (!['desligado', 'previa', 'ativo'].includes(modo)) return res.status(400).json({ erro: 'modo inválido' });
        // ao trocar de modo a próxima rodada já vale (sem esperar a prévia de 15 min);
        // ligar a importação marca o "a partir de agora" (OS abertas antes ficam de fora)
        Object.assign(body, { os_modo: modo, os_em: null, ...(modo === 'ativo' && cfg.os_modo !== 'ativo' ? { os_desde: new Date().toISOString() } : {}) });
      }
      if (b.os_fechar_responsavel !== undefined) {
        const resp = b.os_fechar_responsavel == null || b.os_fechar_responsavel === '' ? null : String(b.os_fechar_responsavel);
        if (resp) {
          const existe = await sb(`ixc_funcionarios?id=eq.${encodeURIComponent(resp)}&ativo=eq.true&select=id`).catch(() => []);
          if (!Array.isArray(existe) || !existe.length) return res.status(400).json({ erro: 'colaborador não encontrado no IXC' });
        }
        body.os_fechar_responsavel = resp;
      }
      const novo = await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=representation', body });
      if (b.os_fechar_responsavel) {
        // o que esperava na fila só por falta do responsável sai já na próxima rodada
        await sb(`ixc_acoes?status=eq.pendente&erro=like.${encodeURIComponent('Falta escolher o colaborador*')}`, {
          method: 'PATCH', prefer: 'return=minimal', body: { erro: null },
        }).catch(() => {});
      }
      return res.status(200).json(await comFuncionarios(statusDe((novo && novo[0]) || cfg, quem)));
    }
    // autorização de ONU pelo técnico (moviTec): desligado / só cliente de teste / ligado
    if (acao === 'onu_salvar') {
      const modo = String(b.onu_modo || '');
      if (!['desligado', 'teste', 'ativo'].includes(modo)) return res.status(400).json({ erro: 'opção inválida' });
      const novo = await sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=representation',
        body: { onu_modo: modo, atualizado_em: new Date().toISOString(), atualizado_por: quem.nome } });
      return res.status(200).json(await comFuncionarios(statusDe((novo && novo[0]) || cfg, quem)));
    }
    if (acao === 'agora') {
      const r = await rodar(cfg, { manual: quem.nome });
      const depois = await lerConfig().catch(() => null);
      return res.status(200).json({ ...r, status: depois ? statusDe(depois, quem) : null });
    }
    return res.status(400).json({ erro: 'ação desconhecida' });
  } catch (err) {
    console.error('[ixc-sync]', err);
    return res.status(500).json({ erro: String(err.message || err).slice(0, 300) });
  }
}

// mede a CPU desta rota (api/_cpu.js) — para o plano da Vercel não estourar
export default medirCpu('ixc-sync', handler);
