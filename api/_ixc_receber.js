// ============================================================================
// CONTAS A RECEBER: IXC → MoviOne (o IXC manda, o MoviOne só recebe)
// ----------------------------------------------------------------------------
// Lê do IXC, e só lê:
//  * os títulos (fn_areceber) que mudaram desde a última leitura; uma vez por
//    dia, os do período inteiro e os que estão em aberto de qualquer data;
//  * os recebimentos (fn_areceber_baixas) do mês passado e deste, inteiros a
//    cada rodada: baixa corrigida ou desfeita no IXC se acerta sozinha aqui,
//    sem depender de como o IXC marca o estorno;
//  * a tarifa que o IXC lança sozinho na conta do gateway a cada boleto;
//  * nas cobranças avulsas, o item vendido (separa instalação e venda da
//    mensalidade no plano de contas).
// Tudo vai de uma vez para ixc_receber_gravar (infra/ixc-receber.sql), que
// compara no próprio banco e só grava o que mudou.
// Não vêm do IXC: nome, observação, histórico, linha digitável e PIX.
// ============================================================================
import { idValido, ixcData, ixcHora, numIxc } from './_ixc_espelho.js';

export const PAGINAS_TITULOS = 10;              // até 10 mil títulos no período
export const PAGINAS_BAIXAS = 25;               // o razão do receber: ~1.200 linhas por mês
export const COMPLETA_CADA_MS = 20 * 3600e3;    // a leitura inteira: de madrugada, uma vez por dia
const COMPLETA_ATRASADA_MS = 30 * 3600e3;       // a madrugada falhou: faz na próxima rodada
const FOLGA_MARCO_MS = 5 * 60e3;                // relê o que mudou nos 5 minutos antes do marco
const TITULOS_POR_VEZ = 1500;
const BUSCAR_POR_RODADA = 80;                   // títulos procurados um a um
const FUSO = 'America/Fortaleza';
/* contas do IXC em que ele mesmo lança a tarifa do boleto: a conta de
   recebimento (contas.id) e a conta do razão dela (contas.id_planejamento) */
export const CONTAS_COM_TARIFA = [{ banco: 22, razao: 2643 }];     // Lytex

const idNum = v => { const s = idValido(v); return s ? Number(s) : null; };
const dinheiro = v => Math.round(numIxc(v) * 100) / 100;
const letra = v => { const s = String(v ?? '').trim(); return s ? s[0].toUpperCase() : null; };
const curto = (v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const sim = v => String(v ?? '').trim().toUpperCase() === 'S';

export function linhaTitulo(r) {
  const id = idNum(r && r.id);
  if (!id) return null;
  return {
    id, status: letra(r.status) || 'A', cliente: idValido(r.id_cliente), contrato: idValido(r.id_contrato), avulso: idValido(r.id_contrato_avulso),
    conta: idNum(r.id_conta), carteira: idNum(r.id_carteira_cobranca), emissao: ixcData(r.data_emissao), vencimento: ixcData(r.data_vencimento),
    valor: dinheiro(r.valor), aberto: dinheiro(r.valor_aberto), recebido: dinheiro(r.valor_recebido) || dinheiro(r.pagamento_valor), cancelado: dinheiro(r.valor_cancelado),
    pago_em: ixcData(r.pagamento_data), baixado_em: ixcData(r.baixa_data), creditado_em: ixcData(r.credito_data), cancelado_em: ixcData(r.data_cancelamento),
    banco: idNum(r.conta_recebimento), tipo: curto(r.tipo_recebimento, 30), forma: letra(r.forma_recebimento), parcela: curto(r.nparcela, 12),
    proporcional: sim(r.parcela_proporcional), renegociado: sim(r.titulo_renegociado), estornado: sim(r.estornado), mudou: ixcHora(r.ultima_atualizacao), saida: idValido(r.id_saida),
  };
}
// a lista traz também a contrapartida de cada lançamento: recebimento é a linha com o título (id_receber)
export function linhaBaixa(r) {
  const id = idNum(r && r.id), titulo = idNum(r && r.id_receber), dia = ixcData(r && r.data);
  if (!id || !titulo || !dia) return null;
  return { id, titulo, dia, banco: idNum(r.conta_), valor: dinheiro(r.valor_liquido_recebido), principal: dinheiro(r.credito),
    acrescimo: dinheiro(r.vacrescimo), desconto: Math.round((dinheiro(r.vdesconto) + dinheiro(r.descontos_adicionais)) * 100) / 100, tipo: curto(r.tipo_recebimento, 30) };
}
// na conta do gateway: entrada é boleto recebido, saída é transferência para o banco ou tarifa
export function linhaTarifa(r, banco) {
  const id = idNum(r && r.id), dia = ixcData(r && r.data), valor = dinheiro(r && r.credito);
  if (!id || !dia || !(valor > 0) || idValido(r.id_fn_tranferencia_caixa) || !/tarifa|taxa/i.test(String(r.historico || ''))) return null;
  return { id, dia, banco, valor };
}

const diaLocal = d => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const horaLocal = d => Number(new Intl.DateTimeFormat('en-US', { timeZone: FUSO, hour: 'numeric', hourCycle: 'h23' }).format(d)) % 24;
export function mesAnterior(agora) {
  const [a, m] = diaLocal(agora).split('-').map(Number);
  return m === 1 ? `${a - 1}-12-01` : `${a}-${String(m - 1).padStart(2, '0')}-01`;
}
// o marco é a hora do servidor do IXC ("aaaa-mm-dd hh:mm:ss"): conta como texto, sem fuso
export function antesDoMarco(marco, ms = FOLGA_MARCO_MS) {
  const t = Date.parse(String(marco || '').replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? new Date(t - ms).toISOString().slice(0, 19).replace('T', ' ') : null;
}
export function precisaCompleta(cfg, agora) {
  const faz = cfg.receber_completo_em ? agora.getTime() - Date.parse(cfg.receber_completo_em) : Infinity;
  if (!cfg.receber_marco || !(faz < COMPLETA_ATRASADA_MS)) return true;
  const h = horaLocal(agora);
  return faz > COMPLETA_CADA_MS && h >= 1 && h < 6;
}

const unicos = linhas => [...new Map(linhas.filter(Boolean).map(l => [l.id, l])).values()];
async function lerTitulos(io, filtro, paginas = PAGINAS_TITULOS) {
  const v = await io.ixcListar('fn_areceber', { ...filtro, sortname: 'fn_areceber.id', sortorder: 'asc' }, { paginas, rp: 1000 });
  const linhas = unicos(((v && v.registros) || []).map(linhaTitulo));
  return { linhas, inteira: !!v && linhas.length >= (v.total || 0) };
}
// de 4 em 4: o que não achar vem em `sem`
async function umPorUm(ids, ate, ler) {
  const achados = [], sem = [];
  for (let i = 0; i < ids.length && Date.now() < ate; i += 4) {
    const lote = ids.slice(i, i + 4), r = await Promise.all(lote.map(id => ler(id)));
    lote.forEach((id, k) => (r[k] ? achados.push(r[k]) : sem.push(id)));
  }
  return { achados, sem };
}
const tituloPorId = io => async id => {
  const v = await io.ixcListar('fn_areceber', { qtype: 'fn_areceber.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 });
  const l = linhaTitulo(((v && v.registros) || [])[0]);
  return l && l.id === Number(id) ? l : null;
};

// o item da venda que gerou a cobrança; com mais de um, o de maior valor (0 = venda sem item)
const itemDaVenda = io => async ({ id, saida }) => {
  const v = await io.ixcListar('movimento_produtos', { qtype: 'movimento_produtos.id_saida', query: String(saida), oper: '=', sortname: 'movimento_produtos.id', sortorder: 'asc' }, { paginas: 1, rp: 20 });
  const l = ((v && v.registros) || []).filter(r => idNum(r.id_produto)).sort((a, b) => numIxc(b.valor_total) - numIxc(a.valor_total));
  return { id, item: l.length ? idNum(l[0].id_produto) : 0 };
};

/* Faturas pagas que venceram ANTES do período do espelho. O score do cliente
   (api/_score.js) olha 24 meses e o espelho começa em 2026. Vão para uma tabela
   à parte (ixc_areceber_antigo), fora do contas a receber. Só lê. */
export async function lerAntigos(io, { emissaoDesde, antesDe, paginas = 12 }) {
  const { linhas, inteira } = await lerTitulos(io, { qtype: 'fn_areceber.data_emissao', query: emissaoDesde, oper: '>=' }, paginas);
  return { inteira, lidos: linhas.length, linhas: linhas.filter(t => t.status === 'R' && t.cliente && t.vencimento && t.vencimento < antesDe)
    .map(t => ({ id: t.id, ixc_cliente_id: t.cliente, ixc_contrato_id: t.contrato, emissao: t.emissao, vencimento: t.vencimento, pago_em: t.pago_em, valor: t.valor, recebido: t.recebido, lido_em: new Date().toISOString() })) };
}

/* Uma leitura. `io` = { ixcListar, sbRpc }. Volta só contagens. */
export async function sincronizarReceber(io, { cfg = {}, agora = new Date(), completa = false, ate = Date.now() + 40e3 } = {}) {
  const ini = Date.now(), desde = String(cfg.receber_desde || '2026-01-01').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) throw new Error('data inicial do contas a receber inválida');
  const inteira = completa || precisaCompleta(cfg, agora);
  const res = { ok: true, em: agora.toISOString(), inteira };
  const gravar = p => io.sbRpc('ixc_receber_gravar', { p });
  const avisos = r => { if (r && r.suspeita) res.suspeita = r.suspeita; return r || {}; };
  const somar = (r, k) => { if (r && r[k]) { res[k] = res[k] || {}; for (const [c, n] of Object.entries(r[k])) res[k][c] = (res[k][c] || 0) + n; } };

  // 1) títulos
  let titulos;
  if (inteira) {
    const periodo = await lerTitulos(io, { qtype: 'fn_areceber.data_vencimento', query: desde, oper: '>=' });
    const abertos = await lerTitulos(io, { qtype: 'fn_areceber.status', query: 'A', oper: '=' });
    const partes = await lerTitulos(io, { qtype: 'fn_areceber.status', query: 'P', oper: '=' });
    titulos = unicos([...periodo.linhas, ...abertos.linhas, ...partes.linhas]);
    res.titulos_inteiros = periodo.inteira;
    for (let i = 0; i < titulos.length; i += TITULOS_POR_VEZ) somar(avisos(await gravar({ titulos: titulos.slice(i, i + TITULOS_POR_VEZ) })), 'titulos');
    if (periodo.inteira) {
      const r = avisos(await gravar({ titulos_desde: desde, titulos_vistos: periodo.linhas.filter(t => t.vencimento >= desde).map(t => t.id) }));
      res.titulos_removidos = r.titulos_removidos || 0;
    }
  } else {
    titulos = (await lerTitulos(io, { qtype: 'fn_areceber.ultima_atualizacao', query: antesDoMarco(cfg.receber_marco) || cfg.receber_marco, oper: '>=' })).linhas;
    if (titulos.length) somar(avisos(await gravar({ titulos })), 'titulos');
  }
  const marco = titulos.reduce((m, t) => (t.mudou && t.mudou > m ? t.mudou : m), String(cfg.receber_marco || ''));
  if (marco) res.marco = marco;

  // 2) recebimentos: o período inteiro, sempre (é o que acerta sozinho a baixa mudada ou desfeita)
  const baixasDesde = inteira ? desde : [mesAnterior(agora), desde].sort().at(-1);
  const b = await io.ixcListar('fn_areceber_baixas', { qtype: 'fn_movim_finan.data', query: baixasDesde, oper: '>=', sortname: 'fn_movim_finan.id', sortorder: 'asc' },
    { paginas: PAGINAS_BAIXAS, rp: 1000 });
  const lidas = ((b && b.registros) || []);
  const baixas = unicos(lidas.map(linhaBaixa)).filter(x => x.dia >= baixasDesde);
  const baixasInteiras = !!b && new Set(lidas.map(r => String(r.id))).size >= (b.total || 0);

  // 3) tarifas do gateway, das mais novas para trás
  const tarifas = []; let tarifasDesde = baixasDesde;
  for (const c of CONTAS_COM_TARIFA) {
    const t = await io.ixcListar('fn_movim_finan', { qtype: 'fn_movim_finan.id_conta', query: String(c.razao), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'desc' },
      { paginas: inteira ? 3 : 1, rp: inteira ? 1000 : 300 });
    const regs = (t && t.registros) || [];
    for (const r of regs) { const l = linhaTarifa(r, c.banco); if (l && l.dia >= baixasDesde) tarifas.push(l); }
    // sem chegar ao fim, só vale como inteiro o que é mais novo que a linha mais antiga lida
    if (regs.length < ((t && t.total) || 0)) { const ult = ixcData(regs.at(-1) && regs.at(-1).data); if (ult && ult >= tarifasDesde) tarifasDesde = new Date(Date.parse(ult) + 864e5).toISOString().slice(0, 10); }
  }
  const g = avisos(await gravar({ baixas, baixas_desde: baixasDesde, baixas_tudo: baixasInteiras, tarifas: unicos(tarifas), tarifas_desde: tarifasDesde }));
  somar(g, 'baixas'); somar(g, 'tarifas');
  res.baixas_desde = baixasDesde; res.baixas_inteiras = baixasInteiras;

  // 4) o que faltou: título pago que não veio nas leituras (vencimento antigo), item das avulsas e nome de conta contábil
  let falta = g;
  const faltam = (g.faltam_titulos || []).slice(0, BUSCAR_POR_RODADA);
  if (faltam.length) {
    const { achados, sem } = await umPorUm(faltam, ate - 10e3, tituloPorId(io));
    if (achados.length || sem.length) { falta = avisos(await gravar({ titulos: achados, removidos: sem })); somar(falta, 'titulos'); }
    res.faltam_titulos = (falta.faltam_titulos || []).length;
  }
  const semItem = falta.faltam_itens || [];
  if (semItem.length && Date.now() < ate - 9e3) {
    const { achados } = await umPorUm(semItem, ate - 8e3, itemDaVenda(io));
    if (achados.length) await gravar({ itens: achados });
    res.itens = achados.length;
  }
  const semNome = (falta.faltam_contas || []).slice(0, 20);
  if (semNome.length && Date.now() < ate - 5e3) {
    const { achados } = await umPorUm(semNome, ate - 4e3, async id => {
      const v = await io.ixcListar('planejamento_analitico', { qtype: 'planejamento_analitico.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 });
      const r = ((v && v.registros) || [])[0];
      return r && Number(r.id) === Number(id) ? { id: Number(id), nome: curto(r.planejamento_analitico, 120) } : null;
    });
    if (achados.length) await gravar({ contas: achados });
  }
  res.ms = Date.now() - ini;
  return res;
}
