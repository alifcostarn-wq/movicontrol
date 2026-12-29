// ============================================================================
// CONTAS A PAGAR: MoviOne → IXC · Etapa 2 (gravação no IXC)
// ----------------------------------------------------------------------------
// O que mandar sai do banco (ixc_pagar_envio_itens, em infra/ixc-pagar-envio.sql):
// só vai o item do grupo "pronto". Aqui se monta o corpo de cada chamada, se
// confere o título no IXC antes (pode ter mudado lá desde a última leitura),
// se manda, se relê o título depois (a resposta do IXC não basta) e se registra
// tudo em ixc_pagar_envios. O erro registrado diz o que fazer com ele: nao_foi
// (nada chegou a ser mandado: tenta de novo) ou parar (o IXC pode ter gravado, ou
// gravou diferente: não repete sozinho, para não pagar duas vezes). O banco tira
// da fila automática o que tem "parar" ou três erros seguidos (grupo "falhou").
//  * criar    POST fn_apagar. A observação começa com a marca "[MoviOne #id]";
//             antes de criar, procura no IXC um título com ela: envio
//             repetido vincula, não duplica.
//  * baixar   POST botao_pagar_26409 (baixa manual; valores com vírgula; o
//             id_conta é a conta do razão da conta de pagamento). O título pago
//             em partes vai um pagamento por vez, do mais antigo para o mais novo;
//             se o valor do título lá não é o daqui, ele é acertado antes da primeira
//             baixa (depois dela o IXC não deixa: provado em 23/12/2026).
//  * editar   PUT fn_apagar/{id}: o valor ou o vencimento mudou no MoviOne.
//             (partes, acerto de valor e editar: com ixc_sync_config.pagar_partes. Provados
//             no IXC de verdade em 23/12/2026 com um título de R$ 1,00: mudar valor e
//             vencimento, três pagamentos, três estornos um por um e excluir)
//  * estornar desfaz no IXC a baixa que o MoviOne fez (pela linha do pagamento).
//             Provado no IXC de verdade em 22/12/2026 com um título de R$ 1,00
//             (tabela ixc_pagar_testes). Vai sozinho desde 29/12/2026; o que não
//             der certo uma vez fica à mão, sem insistir.
//  * cancelar tira do IXC o título que o MoviOne criou, se ninguém pagou.
// Texto livre (observação, histórico) vai sem acento, por garantia: houve IXC
// que gravou o UTF-8 como Latin-1. A forma de pagamento vai com o rótulo exato
// do IXC ("Cartão"): a sondagem de 10/12 mostrou que este IXC entende o UTF-8
// da API, e a releitura do título confere o que ficou gravado.
// ============================================================================
import { linhaTituloPagar } from './_ixc_pagar.js';
import { dataParaGravar, camposDiferentes } from './_ixc_localizacao.js';

export const OPERACOES_QUE_VAO = ['criar', 'baixar', 'estornar', 'cancelar', 'editar'];
// no modo ativo, o que vai sem ninguém clicar: tudo, também o estorno. Até 29/12/2026 ele
// esperava o administrador no botão, e o pagamento estornado aqui seguia valendo no IXC.
export const OPERACOES_SOZINHAS = ['criar', 'baixar', 'estornar', 'cancelar', 'editar'];
const FOLGA_POR_ITEM_MS = 9e3;          // o que um envio leva no pior caso (3 chamadas ao IXC)
const FOLGA_COM_ACERTO_MS = 15e3;       // a baixa que antes acerta o valor do título (mais 2 chamadas)

export const semAcento = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
export const dataBr = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const centavos = v => Math.round(Number(v || 0) * 100) / 100;
const num = v => Number(String(v ?? '0').replace(',', '.')) || 0;
const iguais = (a, b) => Math.abs(num(a) - num(b)) <= 0.01;
const emReais = v => 'R$ ' + num(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const valorPonto = v => centavos(v).toFixed(2);
export const valorVirgula = v => valorPonto(v).replace('.', ',');
export const marcaMoviOne = id => `[MoviOne #${id}]`;
export const diaFortaleza = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza' }).format(d);
const idOk = v => /^[1-9]\d{0,12}$/.test(String(v ?? ''));
const limparMsg = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
export const msgIxc = r => limparMsg((r && r.d && (r.d.message || r.d.valor || r.d.mensagem)) || (r && !r.d ? r.txt : ''));
export const recusou = r => !r || r.status >= 400 || !r.d || String(r.d.type || '').toLowerCase() === 'error';
export const idDaResposta = d => { const n = Number(d && (d.id ?? d.ret)); return Number.isInteger(n) && n > 0 ? n : null; };

/* A forma de pagamento da baixa, no código do IXC: D dinheiro, T
   transferência, X pix. O título guarda o rótulo ("Cartão", "Dinheiro"). Sem
   rótulo conhecido, decide a conta: caixa é dinheiro, banco é transferência. */
export function codigoBaixa(rotulo, ehCaixa) {
  const t = semAcento(rotulo).toLowerCase();
  if (/pix/.test(t)) return 'X';
  if (/dinheiro|especie/.test(t)) return 'D';
  if (/transfer|ted|doc|deposito|boleto|debito|cartao/.test(t)) return 'T';
  return ehCaixa ? 'D' : 'T';
}

// título novo no IXC (POST fn_apagar), do jeito que a tela do IXC grava nesta base
export function corpoCriar(it, { agora = new Date() } = {}) {
  const criado = it.criado_em ? diaFortaleza(new Date(it.criado_em)) : diaFortaleza(agora);
  // emissão nunca depois do vencimento nem do pagamento (título lançado já pago)
  const emissao = [criado, it.data, it.status === 'Pago' ? it.data_efetivacao : null].filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))).sort()[0];
  const texto = semAcento(it.historico || it.plano || 'Conta a pagar').slice(0, 200) || 'Conta a pagar';
  return {
    id_fornecedor: String(it.ixc_fornecedor_id),
    data_emissao: dataBr(emissao),
    data_vencimento: dataBr(it.data),
    valor: valorPonto(it.valor),
    id_contas: String(it.ixc_contas_id),                 // conta de pagamento
    tipo_pagamento: String(it.tipo_pagamento || '').trim().slice(0, 30) || (it.ixc_contas_caixa ? 'Dinheiro' : 'Transferencia'),
    id_conta: String(it.ixc_conta_id),                   // conta contábil (planejamento analítico)
    filial_id: '1',
    previsao: 'N',                                       // todos os títulos desta base estão em N
    liberado: 'S',
    status_auditoria: 'N',                               // "Não auditado", o padrão da tela do IXC
    centro_custo_regra_criterio: 'CE',                   // "Centro de custos", idem
    estornado: 'N',                                      // idem (sem isto, fica em branco)
    comunicado: 'N',
    eh_despesa_veiculo: 'N',
    documento: '',
    numero_nota: '',
    codigo_barras: '',
    chave_pix: '',
    obs: `${marcaMoviOne(it.lancamento_id)} ${texto}`,
  };
}

/* Baixa manual (POST botao_pagar_26409): o mesmo corpo que a tela do IXC manda. A baixa
   que fecha o título é "total" (tipo_p T); a de uma parte é "parcial" (P): o valor da
   parcela é o que está em aberto, e o débito, o que foi pago agora. */
export function corpoBaixa(it, titulo, { fornecedor = '', conta = '', parte = false } = {}) {
  const valor = valorVirgula(it.pago);
  const id = Number(it.ixc_apagar_id);
  return {
    id_pagar: id, id_pagar_label: String(id),
    filial: 1, filial_id: 1, filial_label: '',
    conta_: Number(it.ixc_contas_id), conta__label: semAcento(conta),
    id_conta: Number(it.ixc_contas_razao),               // conta do razão da conta de pagamento
    // saiu do caixa é dinheiro, mesmo que o título tenha nascido com outra forma
    tipo_pagamento: it.ixc_contas_caixa ? 'D' : codigoBaixa((titulo && titulo.tipo_pagamento) || it.tipo_pagamento, false),
    chave_pix: '', cheque_banco: '', cheque_numero: '', cheque_nome: '', cheque_predatado: '',
    id_conta_class_finan_a: '', id_conta_class_finan_a_label: '',
    data: dataBr(it.data_efetivacao),
    documento: String(id),
    pdesconto: '', vdesconto: '', pacrescimo: '', vacrescimo: '',
    valor_parcela: parte ? valorVirgula(num(titulo.valor_aberto)) : valor, debito: valor, valor_total_pago: valor,
    historico: `${semAcento(fornecedor) ? `Pag. ${semAcento(fornecedor)}` : 'Pag.'} - doc.: ${id}`.slice(0, 200),
    tipo_p: parte ? 'P' : 'T', tipo_lanc: 'P', id_operador: '',
  };
}

// ---------- leitura no IXC ----------
async function lerTituloIxc(io, id) {
  if (!idOk(id)) return null;
  const v = await io.ixcListar('fn_apagar', { qtype: 'fn_apagar.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 });
  const r = v && v.registros && v.registros[0];
  return r && String(r.id) === String(id) ? r : null;
}
// título com a marca do MoviOne na observação (envio repetido não duplica)
export async function procurarPelaMarca(io, lancId) {
  const marca = marcaMoviOne(lancId);
  const v = await io.ixcListar('fn_apagar', { qtype: 'fn_apagar.obs', query: marca, oper: 'L', sortname: 'fn_apagar.id', sortorder: 'asc' },
    { paginas: 1, rp: 20 });
  return ((v && v.registros) || []).filter(r => idOk(r && r.id) && String(r.obs || '').includes(marca));
}
/* Linhas de baixa do título no IXC (fn_apagar_baixas, filtrado por
   fn_movim_finan.id_pagar: o filtro pelo próprio fn_apagar_baixas não funciona).
   O IXC lança em partida dobrada (fn_movim_finan), sempre em par: a principal
   (tipo M, o crédito, com id = id_movim_finan) e a contrapartida em débito, com o
   id_movim_finan dela: D quando o título nasce, P quando é pago. Esta lista não
   traz a coluna do crédito: a principal aparece com débito 0.00, mas vale o valor
   cheio. Sem o histórico (traz o nome de quem recebeu). */
async function baixasDoTitulo(io, id) {
  const v = await io.ixcListar('fn_apagar_baixas', { qtype: 'fn_movim_finan.id_pagar', query: String(id), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' },
    { paginas: 5, rp: 200 });                             // duas linhas por pagamento: o título pago em muitas partes passa de 50
  return ((v && v.registros) || []).filter(b => String(b.id_pagar) === String(id)).map(linhaBaixa);
}
const linhaBaixa = b => ({
  id: String(b.id), id_movim_finan: String(b.id_movim_finan || ''), id_pagar: String(b.id_pagar || ''),
  tipo_lanc: String(b.tipo_lanc || '').slice(0, 2), data: String(b.data || '').slice(0, 10),
  debito: String(b.debito || ''), conta: String(b.conta_ || ''),
});
// todas as linhas do IXC com este id_movim_finan (o grupo inteiro, de qualquer título)
async function linhasDoGrupo(io, grupo) {
  const v = await io.ixcListar('fn_apagar_baixas', { qtype: 'fn_movim_finan.id_movim_finan', query: String(grupo), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' },
    { paginas: 1, rp: 50 });
  return { total: Number((v && v.total) || 0), linhas: ((v && v.registros) || []).map(linhaBaixa) };
}

// a gravação no IXC. Quando a resposta não vem, não se sabe se ele gravou: quem
// chama relê o título e decide. "nadaFoi" é o erro de antes de mandar (sem tempo)
async function mandar(io, metodo, caminho, corpo) {
  try { return await io.ixcPagarHttp(metodo, caminho, corpo); }
  catch (err) { return { status: 0, d: null, txt: limparMsg(err.message), semResposta: !err.nadaFoi, nadaFoi: !!err.nadaFoi }; }
}

// ---------- gravação no MoviOne ----------
async function espelhar(io, titulo, agora) {
  const iso = agora.toISOString();
  const l = { ...linhaTituloPagar(titulo), removido_no_ixc: false, lido_em: iso, atualizado_em: iso };
  await io.sb('ixc_apagar?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: [l] });
  return l;
}
async function vincular(io, ixcId, lancId, quem, agora) {
  try {
    await io.sb('ixc_apagar_vinculos?on_conflict=ixc_apagar_id,lancamento_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: [{ ixc_apagar_id: Number(ixcId), lancamento_id: Number(lancId), tipo: 'par', situacao: 'confirmado', regra: 'criado pelo MoviOne',
        dias: 0, decidido_em: agora.toISOString(), decidido_por: quem }] });
    return null;
  } catch (err) {
    return `criado no IXC, mas o vínculo não foi gravado (${limparMsg(err.message).slice(0, 120)})`;
  }
}
async function registrar(io, e) {
  try {
    await io.sb('ixc_pagar_envios', { method: 'POST', prefer: 'return=minimal', body: [{
      lancamento_id: Number(e.lancamento_id), operacao: e.operacao, ixc_apagar_id: e.ixc_apagar_id ? Number(e.ixc_apagar_id) : null,
      situacao: e.situacao, modo: e.modo || null, pedido: e.pedido || null, resposta: e.resposta || null,
      erro: e.erro ? limparMsg(e.erro) : null, feito_por: e.feito_por || null }] });
  } catch (err) { console.error('[pagar-envio] registrar:', err.message); }
}
// o que voltou do IXC difere do que foi mandado? (ex.: acento estragado)
function conferir(corpo, titulo) {
  const dif = [];
  const n = v => Number(String(v ?? '').replace(',', '.'));
  if (Math.abs(n(titulo.valor) - n(corpo.valor)) > 0.009) dif.push('valor');
  if (String(titulo.id_fornecedor) !== String(corpo.id_fornecedor)) dif.push('fornecedor');
  if (String(titulo.id_conta) !== String(corpo.id_conta)) dif.push('conta contábil');
  if (String(titulo.id_contas) !== String(corpo.id_contas)) dif.push('conta de pagamento');
  if (String(titulo.tipo_pagamento || '').trim() !== String(corpo.tipo_pagamento || '').trim()) dif.push(`forma de pagamento gravada como "${limparMsg(titulo.tipo_pagamento).slice(0, 30)}"`);
  const venc = String(titulo.data_vencimento || '').slice(0, 10);
  if (venc && dataBr(venc) !== corpo.data_vencimento && venc !== corpo.data_vencimento) dif.push('vencimento');
  return dif;
}

/* Muda o valor e/ou o vencimento de um título (PUT fn_apagar/{id}). A edição do IXC regrava
   o registro inteiro: vai tudo como veio, com as datas em dd/mm/aaaa (em aaaa-mm-dd o IXC grava
   vazio), e só o pedido muda. Depois relê e confere: o que se pediu tem de estar lá, o aberto
   tem de ser o valor menos o já pago, e nenhum outro campo pode ter mudado.
   Volta { ok, titulo } ou { ok: false, erro, resposta } (nao_foi e parar como no registro). */
const MUDAM_NA_EDICAO = new Set(['valor', 'valor_aberto', 'data_vencimento']);
async function mudarTitulo(io, antes, { valor = null, vencimento = null }, ctx) {
  const pago = num(antes.valor_total_pago), novo = valor == null ? num(antes.valor) : centavos(valor);
  const corpo = Object.fromEntries(Object.entries(antes).map(([k, v]) => [k, v == null ? '' : dataParaGravar(v)]));
  corpo.valor = valorPonto(novo);
  corpo.valor_aberto = valorPonto(novo - pago);
  if (vencimento) corpo.data_vencimento = dataBr(vencimento);
  const r = await mandar(io, 'PUT', `fn_apagar/${Number(antes.id)}`, corpo);
  if (r.nadaFoi) return { ok: false, erro: r.txt, resposta: { nao_foi: true } };
  const dito = { http: r.status || null, tipo: (r.d && r.d.type) || null, mensagem: msgIxc(r) || r.txt || '' };
  const depois = await lerTituloIxc(io, antes.id).catch(() => null);
  if (!depois) return { ok: false, erro: 'não deu para reler o título depois de mudar no IXC: confira lá', resposta: { ...dito, parar: true } };
  await espelhar(io, depois, ctx.agora);
  const dia = t => String(t.data_vencimento || '').slice(0, 10);
  const mudou = !iguais(depois.valor, antes.valor) || !iguais(depois.valor_aberto, antes.valor_aberto) || dia(depois) !== dia(antes);
  const certo = iguais(depois.valor, novo) && iguais(depois.valor_aberto, novo - pago) && (!vencimento || dia(depois) === vencimento);
  const outros = camposDiferentes(antes, depois).filter(k => !MUDAM_NA_EDICAO.has(k));
  if (certo && !outros.length) return { ok: true, titulo: depois, resposta: dito };
  if (!mudou && !outros.length) {
    // nada mudou lá: a recusa (ou a falta de resposta) pode ser tentada de novo
    const recusa = r.semResposta || recusou(r);
    return { ok: false, resposta: { ...dito, ...(recusa ? {} : { parar: true }) },
      erro: r.semResposta ? `o IXC não respondeu à mudança (${r.txt})` : recusa ? `o IXC recusou a mudança: ${msgIxc(r) || `HTTP ${r.status}`}` : 'o IXC respondeu, mas o título não mudou lá' };
  }
  return { ok: false, resposta: { ...dito, parar: true, ...(outros.length ? { outros_campos: outros.slice(0, 20) } : {}) },
    erro: outros.length ? `o IXC mudou também outros campos do título (${outros.slice(0, 6).join(', ')}): confira lá`
      : `o título não ficou como devia no IXC (valor ${emReais(depois.valor)}, em aberto ${emReais(depois.valor_aberto)}): confira lá` };
}

// ---------- as operações ----------
async function criarNoIxc(io, it, ctx) {
  const base = { lancamento_id: it.lancamento_id, modo: ctx.modo, feito_por: ctx.quem };
  // 1) já está lá? (um envio anterior que deu certo e cuja resposta se perdeu)
  let achados;
  try { achados = await procurarPelaMarca(io, it.lancamento_id); }
  catch (err) {
    const erro = `não deu para conferir no IXC se o título já existe: ${limparMsg(err.message)}`;
    await registrar(io, { ...base, operacao: 'criar', situacao: 'erro', resposta: { nao_foi: true }, erro });
    return { ok: false, erro };
  }
  if (achados.length) {
    const t = achados[0];
    await espelhar(io, t, ctx.agora);
    const aviso = await vincular(io, t.id, it.lancamento_id, ctx.quem, ctx.agora);
    await registrar(io, { ...base, operacao: 'vincular', ixc_apagar_id: t.id, situacao: 'enviado',
      resposta: { aviso: aviso || 'já estava no IXC com a marca do MoviOne: vinculado, sem criar de novo', achados: achados.length } });
    return { ok: true, operacao: 'vincular', ixc: Number(t.id) };
  }
  // 2) cria
  const corpo = corpoCriar(it, ctx);
  const r = await mandar(io, 'POST', 'fn_apagar', corpo);
  if (r.nadaFoi) {
    await registrar(io, { ...base, operacao: 'criar', situacao: 'erro', resposta: { nao_foi: true }, erro: r.txt });
    return { ok: false, erro: r.txt };
  }
  // sem resposta: a busca pela marca, logo abaixo e na próxima vez, diz se ele criou
  if (!r.semResposta && recusou(r)) {
    const erro = `o IXC recusou: ${msgIxc(r) || `HTTP ${r.status}`}`;
    await registrar(io, { ...base, operacao: 'criar', situacao: 'erro', pedido: corpo, resposta: { http: r.status, tipo: r.d && r.d.type, mensagem: msgIxc(r) }, erro });
    return { ok: false, erro };
  }
  let id = idDaResposta(r.d);
  if (!id) { const a = await procurarPelaMarca(io, it.lancamento_id).catch(() => []); id = a.length ? Number(a[0].id) : null; }
  const titulo = id ? await lerTituloIxc(io, id).catch(() => null) : null;
  if (!titulo) {
    const erro = r.semResposta ? `o IXC não respondeu ao criar o título (${r.txt}) e ele ainda não apareceu lá`
      : 'o IXC respondeu, mas o título novo não foi achado lá: confira antes de mandar de novo';
    await registrar(io, { ...base, operacao: 'criar', ixc_apagar_id: id, situacao: 'erro', pedido: corpo,
      resposta: { http: r.status, tipo: r.d && r.d.type, mensagem: msgIxc(r) || r.txt, id, ...(r.semResposta ? {} : { parar: true }) }, erro });
    return { ok: false, erro };
  }
  await espelhar(io, titulo, ctx.agora);
  const avisos = [];
  const semVinculo = await vincular(io, titulo.id, it.lancamento_id, ctx.quem, ctx.agora);
  if (semVinculo) avisos.push(semVinculo);
  const dif = conferir(corpo, titulo);
  if (dif.length) avisos.push(`no IXC ficou diferente: ${dif.join(', ')}`);
  await registrar(io, { ...base, operacao: 'criar', ixc_apagar_id: titulo.id, situacao: 'enviado', pedido: corpo,
    resposta: { http: r.status, tipo: r.d && r.d.type, mensagem: msgIxc(r), id: Number(titulo.id), ...(avisos.length ? { aviso: avisos.join('; ') } : {}) } });
  const out = { ok: true, operacao: 'criar', ixc: Number(titulo.id), aviso: avisos.join('; ') || undefined };
  // título já pago no MoviOne: dá a baixa em seguida, se ela estiver pronta
  if (it.status === 'Pago' && !semVinculo) { out.baixas = await mandarBaixas(io, it.lancamento_id, ctx); out.baixa = out.baixas.at(-1); }
  return out;
}

// os itens da fila de um título (o número pode ser de uma parte paga dele)
const filaDoTitulo = async (io, lancId) => { const l = await io.sbRpc('ixc_pagar_envio_itens', { p_lancamento: Number(lancId) }).catch(() => []); return Array.isArray(l) ? l : []; };
const folgaDe = it => (it.operacao === 'editar' || (it.operacao === 'baixar' && it.ixc_aberto != null && !iguais(it.ixc_aberto, it.pago)) ? FOLGA_COM_ACERTO_MS : FOLGA_POR_ITEM_MS);
const temTempo = (ctx, it) => !ctx.ate || ctx.ate - Date.now() > folgaDe(it);

/* As baixas prontas de um título, uma depois da outra: a fila mostra um pagamento por vez,
   do mais antigo para o mais novo. Para no primeiro que não der certo, e o mesmo pagamento
   nunca vai duas vezes na mesma passada. */
async function mandarBaixas(io, lancId, ctx, jaFoi = []) {
  const feitos = [], vistos = new Set(jaFoi.map(String));
  while (typeof io.sbRpc === 'function' && feitos.length < 12) {
    const prox = (await filaDoTitulo(io, lancId)).find(x => x.operacao === 'baixar' && x.grupo === 'pronto');
    if (!prox || vistos.has(String(prox.lancamento_id)) || !temTempo(ctx, prox)) break;
    vistos.add(String(prox.lancamento_id));
    const r = await baixarNoIxc(io, prox, ctx).catch(err => ({ ok: false, erro: limparMsg(err.message) }));   // o IXC caiu antes de mandar
    feitos.push({ ...r, lancamento_id: Number(prox.lancamento_id) });
    if (!r.ok) break;
  }
  return feitos;
}

async function baixarNoIxc(io, it, ctx) {
  const base = { lancamento_id: it.lancamento_id, ixc_apagar_id: it.ixc_apagar_id, modo: ctx.modo, feito_por: ctx.quem };
  const falhou = async (erro, resposta, extra = {}) => { await registrar(io, { ...base, operacao: 'baixar', situacao: 'erro', ...(resposta ? { resposta } : {}), erro, ...extra }); return { ok: false, erro }; };
  let antes = await lerTituloIxc(io, it.ixc_apagar_id);
  if (!antes) return falhou('o título não foi achado no IXC');
  // "Pago" na fila: este pagamento fecha o título; senão é uma parte, e o resto segue em aberto
  const fecha = it.status === 'Pago', pago = centavos(it.pago);
  const naFila = { valor: it.ixc_valor ?? antes.valor, aberto: it.ixc_aberto ?? it.pago };
  if (!['A', 'P'].includes(codigoStatus(antes.status)) || !iguais(antes.valor_aberto, naFila.aberto) || !iguais(antes.valor, naFila.valor)) {
    await espelhar(io, antes, ctx.agora);
    return falhou('o título mudou no IXC desde a última leitura (já pago ou com outro valor em aberto): nada foi enviado');
  }
  // o valor do título no IXC tem de ser o daqui: na baixa de uma vez, o que foi pago; na
  // primeira parte, o valor do título. Com parte já paga, o IXC não deixa mais mudar
  const semParte = num(antes.valor_total_pago) <= 0.01;
  if (!semParte && (fecha ? !iguais(pago, antes.valor_aberto) : pago > num(antes.valor_aberto) - 0.005)) {
    return falhou(`no IXC está em aberto ${emReais(antes.valor_aberto)}, e ele não deixa mudar o valor de título já pago em parte: dê esta baixa lá`, { parar: true });
  }
  const alvo = !semParte ? null : fecha ? pago : centavos(it.valor);
  let acerto = null;
  if (!ctx.partes && (!fecha || (alvo != null && !iguais(alvo, antes.valor)))) return falhou('pagamento em partes ou com outro valor ainda está desligado: dê a baixa no IXC', { nao_foi: true });
  if (alvo != null && !iguais(alvo, antes.valor)) {
    const de = antes.valor, m = await mudarTitulo(io, antes, { valor: alvo }, ctx);
    if (!m.ok) return falhou(`antes da baixa, o valor do título no IXC tinha de passar de ${emReais(de)} para ${emReais(alvo)}: ${m.erro}`, m.resposta);
    antes = m.titulo; acerto = { de: valorPonto(de), para: valorPonto(alvo) };
    // fica anotado no título (a linha pode ser de uma parte): é o último valor que o MoviOne mandou
    const pai = fecha ? null : await io.sb(`lancamentos?id=eq.${Number(it.lancamento_id)}&select=parcial_de`).catch(() => null);
    await registrar(io, { ...base, lancamento_id: (Array.isArray(pai) && pai[0] && pai[0].parcial_de) || it.lancamento_id, operacao: 'editar', situacao: 'enviado',
      pedido: { valor: acerto.para, data_vencimento: dataBr(antes.data_vencimento) }, resposta: { ...m.resposta, aviso: `valor de ${emReais(de)} para ${emReais(alvo)}, para caber a baixa` } });
  }
  const abertoAntes = num(antes.valor_aberto), pagoAntes = num(antes.valor_total_pago);
  if (!fecha && pago > abertoAntes - 0.005) return falhou('esta parte cobre tudo o que está em aberto no IXC, mas aqui o título segue em aberto: confira os valores', { parar: true });
  // as linhas de antes: a diferença depois da baixa é o que o estorno desfaz
  let linhasAntes;
  try { linhasAntes = await baixasDoTitulo(io, it.ixc_apagar_id); }
  catch (err) { return falhou(`não deu para ler as baixas do título no IXC: ${limparMsg(err.message)}`, { nao_foi: true }); }
  const [forn, conta] = await Promise.all([
    idOk(antes.id_fornecedor) ? io.sb(`ixc_fornecedores?id=eq.${antes.id_fornecedor}&select=razao,fantasia`).catch(() => null) : null,
    idOk(it.ixc_contas_id) ? io.sb(`ixc_contas_bancarias?id=eq.${it.ixc_contas_id}&select=descricao`).catch(() => null) : null,
  ]);
  const f = (Array.isArray(forn) && forn[0]) || {};
  const corpo = corpoBaixa(it, antes, { fornecedor: f.fantasia || f.razao || '', conta: ((Array.isArray(conta) && conta[0]) || {}).descricao || '', parte: !fecha });
  const r = await mandar(io, 'POST', 'botao_pagar_26409', corpo);
  if (r.nadaFoi) return falhou(r.txt, { nao_foi: true });
  const pedido = { ...corpo, historico: '(Pag. fornecedor - doc.)' };       // o nome do fornecedor não fica guardado aqui
  // quem diz se pagou é o título relido, não a resposta (ela pode se perder ou estar errada)
  const depois = await lerTituloIxc(io, it.ixc_apagar_id).catch(() => null);
  if (depois) await espelhar(io, depois, ctx.agora);
  const jaHavia = new Set(linhasAntes.map(b => b.id));
  const linhas = await baixasDoTitulo(io, it.ixc_apagar_id).catch(() => null);
  const baixas = (linhas || []).filter(b => !jaHavia.has(b.id));
  const dito = { http: r.status || null, tipo: (r.d && r.d.type) || null, mensagem: msgIxc(r) || r.txt || '', ...(acerto ? { acerto } : {}) };
  const situacao = depois ? codigoStatus(depois.status) : '', entrou = depois ? centavos(num(depois.valor_total_pago) - pagoAntes) : 0;
  if (!depois || !['F', 'P'].includes(situacao) || !iguais(entrou, pago)) {
    // recusou e o título segue igual, sem linha nova: nada aconteceu lá, dá para tentar de novo
    const intacto = depois && linhas && !baixas.length && iguais(depois.valor_aberto, abertoAntes) && iguais(entrou, 0);
    const recusa = intacto && !r.semResposta && recusou(r);
    return falhou(!depois ? 'não deu para reler o título depois da baixa: confira no IXC'
      : recusa ? `o IXC recusou: ${msgIxc(r) || `HTTP ${r.status}`}`
        : intacto && r.semResposta ? `o IXC não respondeu à baixa (${r.txt}): confira lá antes de mandar de novo`
          : iguais(entrou, 0) ? 'o IXC respondeu, mas o título não ficou pago lá: confira no IXC'
            : `o IXC baixou ${emReais(entrou)} em vez de ${emReais(pago)}: confira lá`,
    { ...dito, baixas, ...(recusa ? {} : { parar: true }) }, { pedido });
  }
  const avisos = [];
  if (r.semResposta || recusou(r)) avisos.push(`o IXC ${r.semResposta ? 'não respondeu' : `respondeu "${dito.mensagem}"`}, mas o título ficou pago`);
  if (fecha && situacao === 'P') avisos.push('o IXC deixou o título como pago em parte');
  if (!fecha && (situacao === 'F' || !iguais(depois.valor_aberto, abertoAntes - pago))) avisos.push(`depois desta parte, o título ficou no IXC com ${emReais(depois.valor_aberto)} em aberto (o certo era ${emReais(abertoAntes - pago)}): confira lá`);
  if (!baixas.length) avisos.push('as linhas da baixa não apareceram no IXC: um estorno depois terá de ser feito lá');
  await registrar(io, { ...base, operacao: 'baixar', situacao: 'enviado', pedido,
    resposta: { ...dito, baixas, ...(avisos.length ? { aviso: avisos.join('; ') } : {}) } });
  return { ok: true, operacao: 'baixar', ixc: Number(it.ixc_apagar_id), aviso: avisos.join('; ') || undefined };
}

/* Estorno: o mesmo que o botão "Estornar" da aba Pagamentos do IXC, que exclui a
   baixa pela linha do PAGAMENTO (tipo P, a única que a aba mostra).
   NUNCA pela principal (tipo M): no teste de 22/12/2026 (título 9467) isso tirou
   só a metade do crédito, marcou o título como estornado e deixou o pagamento
   preso, sem que nem a tela do IXC conseguisse desfazer.
   Uma chamada só, com o par inteiro conferido antes e o título relido depois.
   Qualquer coisa fora do esperado vira erro, e a fila passa o título para "à mão
   no IXC". Só quem nem conseguiu ler o IXC (de_novo) pode tentar outra vez. */
async function estornarNoIxc(io, it, ctx) {
  const base = { lancamento_id: it.lancamento_id, ixc_apagar_id: it.ixc_apagar_id, modo: ctx.modo, feito_por: ctx.quem };
  const falhou = async (erro, extra = {}) => { await registrar(io, { ...base, operacao: 'estornar', situacao: 'erro', erro, ...extra }); return { ok: false, erro }; };
  const env = await io.sb(`ixc_pagar_envios?lancamento_id=eq.${Number(it.lancamento_id)}&operacao=eq.baixar&situacao=eq.enviado&order=criado_em.desc&limit=1&select=resposta`).catch(() => null);
  const nossas = ((((Array.isArray(env) && env[0]) || {}).resposta || {}).baixas || []).filter(b => b && idOk(b.id) && idOk(b.id_movim_finan));
  const pagamentos = nossas.filter(b => b.tipo_lanc === 'P');
  if (pagamentos.length !== 1) return falhou('não há registro de um único pagamento na baixa que o MoviOne mandou: estorne no IXC');
  const pag = pagamentos[0], par = new Set([String(pag.id_movim_finan), String(pag.id)]);

  let titulo, agora;
  try { [titulo, agora] = await Promise.all([lerTituloIxc(io, it.ixc_apagar_id), baixasDoTitulo(io, it.ixc_apagar_id)]); }
  catch (err) { return falhou(`não deu para ler o título e as baixas no IXC: ${limparMsg(err.message)}`, { resposta: { de_novo: true } }); }
  if (!titulo) return falhou('o título não foi achado no IXC');
  const situacao = String(titulo.status || '').toUpperCase();
  const naTela = new Map(agora.map(b => [String(b.id), b]));
  const linha = naTela.get(String(pag.id)), principal = naTela.get(String(pag.id_movim_finan));

  // já estornado à mão no IXC: nada a mandar, só reconhecer (com outras partes pagas, fica em P)
  if (!linha && !principal && ['A', 'P'].includes(situacao)) {
    await espelhar(io, titulo, ctx.agora);
    await registrar(io, { ...base, operacao: 'estornar', situacao: 'enviado', resposta: { aviso: 'já estava estornado no IXC: só reconhecido' } });
    return { ok: true, operacao: 'estornar', ixc: Number(it.ixc_apagar_id), aviso: 'já estava estornado no IXC' };
  }
  if (!linha || !principal || principal.tipo_lanc !== 'M') return falhou('a baixa está incompleta no IXC (falta uma das duas linhas): nada foi enviado, resolva no IXC', { resposta: { baixas: agora } });
  if (!['F', 'P'].includes(situacao)) return falhou('o título não está pago no IXC: nada foi enviado');
  if (linha.debito !== pag.debito || linha.data !== pag.data || linha.conta !== pag.conta) return falhou('o pagamento foi alterado no IXC depois da baixa do MoviOne: estorne no IXC', { resposta: { baixas: agora } });
  let grupo;
  try { grupo = await linhasDoGrupo(io, pag.id_movim_finan); }
  catch (err) { return falhou(`não deu para conferir as linhas da baixa no IXC: ${limparMsg(err.message)}`, { resposta: { de_novo: true } }); }
  if (grupo.total !== 2 || grupo.linhas.length !== 2 || grupo.linhas.some(b => b.id_pagar !== String(it.ixc_apagar_id) || !par.has(b.id))) {
    return falhou('há outras linhas junto dessa baixa no IXC: estorne no IXC', { resposta: { grupo: String(pag.id_movim_finan), linhas: grupo.total } });
  }

  // uma chamada só. Quem diz se deu certo é o título relido, não a resposta: o IXC já
  // respondeu "sucesso" deixando a baixa pela metade, e a resposta também pode se perder
  let r = null, dito = '';
  try { r = await io.ixcPagarHttp('DELETE', `fn_apagar_baixas/${pag.id}`); dito = msgIxc(r) || `HTTP ${r.status}`; }
  catch (err) { dito = limparMsg(err.message) || 'sem resposta'; }
  const aceitou = !recusou(r);
  const feito = { linha: String(pag.id), http: r ? r.status : null, tipo: (r && r.d && r.d.type) || null, mensagem: dito };
  let depois = null, resto = null;
  try { [depois, resto] = await Promise.all([lerTituloIxc(io, it.ixc_apagar_id), baixasDoTitulo(io, it.ixc_apagar_id)]); } catch { /* confere abaixo */ }
  if (depois) await espelhar(io, depois, ctx.agora);
  if (!depois || !resto) {
    return falhou(aceitou ? 'o IXC aceitou o estorno, mas não deu para reler o título: confira no IXC'
      : `o IXC não confirmou o estorno (${dito}) e não deu para reler o título: confira no IXC`, { resposta: feito });
  }
  const sobrou = resto.filter(b => par.has(String(b.id))).map(b => String(b.id));
  // o que tem de sobrar pago: as outras partes (nenhuma, se a baixa era de uma vez)
  const restoPago = Math.max(0, centavos(num(titulo.valor_total_pago) - num(linha.debito)));
  const reabriu = codigoStatus(depois.status) === (restoPago > 0.01 ? 'P' : 'A') && iguais(depois.valor_total_pago, restoPago) && iguais(depois.valor_aberto, num(depois.valor) - restoPago);
  if (reabriu && !sobrou.length) {
    const aviso = aceitou ? undefined : `o IXC respondeu "${dito}", mas o título reabriu`;
    await registrar(io, { ...base, operacao: 'estornar', situacao: 'enviado', resposta: { ...feito, ...(aviso ? { aviso } : {}) } });
    return { ok: true, operacao: 'estornar', ixc: Number(it.ixc_apagar_id), aviso };
  }
  const erro = reabriu ? 'o título reabriu, mas ficou uma linha da baixa no IXC: confira lá'
    : sobrou.length < 2 ? `o IXC mexeu na baixa, mas o título não voltou para ${restoPago > 0.01 ? `${emReais(num(titulo.valor) - restoPago)} em ` : ''}aberto: confira no IXC`
      : aceitou ? 'o IXC disse que estornou, mas nada mudou lá: confira no IXC'
        : r ? `o IXC recusou o estorno: ${dito}` : `o IXC não respondeu e nada mudou lá: ${dito}`;
  return falhou(erro, { resposta: { ...feito, sobrou, status: codigoStatus(depois.status) } });
}
const codigoStatus = s => String(s || '').trim().slice(0, 2).toUpperCase();

async function cancelarNoIxc(io, it, ctx) {
  const base = { lancamento_id: it.lancamento_id, ixc_apagar_id: it.ixc_apagar_id, modo: ctx.modo, feito_por: ctx.quem };
  const t = await lerTituloIxc(io, it.ixc_apagar_id);
  const pagoIxc = t ? Number(String(t.valor_total_pago ?? t.valor_pago ?? '0').replace(',', '.')) : 0;
  // só sai do IXC o título aberto, sem pagamento, que tem a marca deste lançamento
  if (!t || String(t.status || '').toUpperCase() !== 'A' || pagoIxc > 0 || !String(t.obs || '').includes(marcaMoviOne(it.lancamento_id))) {
    if (t) await espelhar(io, t, ctx.agora);
    const erro = !t ? 'o título não foi achado no IXC' : 'o título no IXC não está aberto sem pagamento com a marca do MoviOne: cancele lá';
    await registrar(io, { ...base, operacao: 'cancelar', situacao: 'erro', erro });
    return { ok: false, erro };
  }
  const r = await mandar(io, 'DELETE', `fn_apagar/${Number(it.ixc_apagar_id)}`);
  if (r.nadaFoi) {
    await registrar(io, { ...base, operacao: 'cancelar', situacao: 'erro', resposta: { nao_foi: true }, erro: r.txt });
    return { ok: false, erro: r.txt };
  }
  if (!r.semResposta && recusou(r)) {
    const erro = `o IXC recusou: ${msgIxc(r) || `HTTP ${r.status}`}`;
    await registrar(io, { ...base, operacao: 'cancelar', situacao: 'erro', resposta: { http: r.status, tipo: r.d && r.d.type, mensagem: msgIxc(r) }, erro });
    return { ok: false, erro };
  }
  const ainda = await lerTituloIxc(io, it.ixc_apagar_id).catch(() => t);
  let aviso;
  if (!ainda) {
    await io.sb(`ixc_apagar?id=eq.${Number(it.ixc_apagar_id)}`, { method: 'PATCH', prefer: 'return=minimal',
      body: { removido_no_ixc: true, atualizado_em: ctx.agora.toISOString() } }).catch(() => null);
    // a provisão (grupo M+D) que o IXC grava quando o título nasce tem de sair junto
    const sobra = await baixasDoTitulo(io, it.ixc_apagar_id).catch(() => null);
    if (sobra && sobra.length) aviso = `o título saiu do IXC, mas ficaram ${sobra.length} lançamento(s) contábil(eis) dele: confira lá`;
  }
  await registrar(io, { ...base, operacao: 'cancelar', situacao: ainda ? 'erro' : 'enviado',
    resposta: { http: r.status, tipo: r.d && r.d.type, mensagem: msgIxc(r), ...(aviso ? { aviso } : {}) },
    erro: ainda ? 'o IXC respondeu, mas o título continua lá: confira no IXC' : null });
  return ainda ? { ok: false, erro: 'o título continua no IXC' } : { ok: true, operacao: 'cancelar', ixc: Number(it.ixc_apagar_id), aviso };
}

/* O valor ou o vencimento mudou no MoviOne depois de criado no IXC. Só no título que o
   MoviOne criou (a marca na observação) e que ainda não tem parte paga (o IXC recusa:
   "Parcela já está paga ou cancelada!"). No que a equipe lançou lá à mão, só se devolve o
   valor que o próprio MoviOne tinha mudado (a baixa com outro valor, depois estornada). */
async function ultimoValorNosso(io, ixcId) {
  const e = await io.sb(`ixc_pagar_envios?ixc_apagar_id=eq.${Number(ixcId)}&operacao=eq.editar&situacao=eq.enviado&order=criado_em.desc,id.desc&limit=1&select=pedido`).catch(() => null);
  const v = Array.isArray(e) && e[0] && e[0].pedido ? e[0].pedido.valor : null;
  return v == null ? null : centavos(v);
}
async function editarNoIxc(io, it, ctx) {
  const base = { lancamento_id: it.lancamento_id, ixc_apagar_id: it.ixc_apagar_id, modo: ctx.modo, feito_por: ctx.quem };
  const falhou = async (erro, resposta, extra = {}) => { await registrar(io, { ...base, operacao: 'editar', situacao: 'erro', ...(resposta ? { resposta } : {}), erro, ...extra }); return { ok: false, erro }; };
  if (!ctx.partes) return falhou('a mudança de valor ou vencimento ainda está desligada: ajuste no IXC', { nao_foi: true });
  const antes = await lerTituloIxc(io, it.ixc_apagar_id);
  if (!antes) return falhou('o título não foi achado no IXC');
  const vencIxc = String(antes.data_vencimento || '').slice(0, 10), valor = centavos(it.valor);
  const daEquipe = !String(antes.obs || '').includes(marcaMoviOne(it.lancamento_id));
  if (daEquipe && !iguais(await ultimoValorNosso(io, antes.id) ?? -1, antes.valor)) return falhou('o título no IXC não tem a marca do MoviOne: ajuste lá', { parar: true });
  if (codigoStatus(antes.status) !== 'A' || !iguais(antes.valor, it.ixc_valor ?? antes.valor) || (it.ixc_vencimento && it.ixc_vencimento !== vencIxc)) {
    await espelhar(io, antes, ctx.agora);
    return falhou('o título mudou no IXC desde a última leitura: nada foi enviado');
  }
  if (valor < 0.01) return falhou('o valor novo é zero: ajuste no IXC', { parar: true });
  const pedido = { valor: valorPonto(valor), data_vencimento: dataBr(daEquipe ? vencIxc : it.data) };
  const m = await mudarTitulo(io, antes, { valor, vencimento: daEquipe ? null : it.data }, ctx);
  if (!m.ok) return falhou(m.erro, m.resposta, { pedido });
  await registrar(io, { ...base, operacao: 'editar', situacao: 'enviado', pedido, resposta: m.resposta });
  return { ok: true, operacao: 'editar', ixc: Number(it.ixc_apagar_id) };
}

export async function enviarItem(io, it, ctx) {
  // o que falhou antes só vai pelo botão, com a pessoa conferindo
  if (!it || !(it.grupo === 'pronto' || (it.grupo === 'falhou' && ctx && ctx.clique))) throw new Error((it && it.motivo) || 'este item não está pronto para ir ao IXC');
  if (it.operacao === 'criar') return criarNoIxc(io, it, ctx);
  if (it.operacao === 'baixar') return baixarNoIxc(io, it, ctx);
  if (it.operacao === 'estornar') return estornarNoIxc(io, it, ctx);
  if (it.operacao === 'cancelar') return cancelarNoIxc(io, it, ctx);
  if (it.operacao === 'editar') return editarNoIxc(io, it, ctx);
  throw new Error('esta operação ainda é feita à mão no IXC');
}

// o botão da tela: um item, recalculado na hora (o que estava na tela pode ter mudado)
export async function enviarUm(io, { lancamento_id, operacao }, ctx) {
  if (!idOk(lancamento_id) || !OPERACOES_QUE_VAO.includes(operacao)) throw new Error('pedido inválido');
  const itens = await io.sbRpc('ixc_pagar_envio_itens', { p_lancamento: Number(lancamento_id) });
  // no título pago em partes a linha é da parte: só vai a que a pessoa clicou
  const it = (Array.isArray(itens) ? itens : []).find(x => x.operacao === operacao && Number(x.lancamento_id) === Number(lancamento_id));
  if (!it) throw new Error('não há mais o que mandar deste título (a fila mudou): atualize a tela');
  return enviarItem(io, it, { ...ctx, clique: true });
}

// modo ativo: o que estiver pronto vai sozinho, até o lote e o tempo da rodada
export async function rodarEnvioPagar(io, { modo, partes = false, lote = 10, ate, agora = new Date(), quem = 'automático' }) {
  const ini = Date.now();
  const itens = await io.sbRpc('ixc_pagar_envio_itens?grupo=eq.pronto', {});
  // a mudança de valor ou vencimento vai na frente: depois da primeira parte paga, o IXC não deixa mais
  const prontos = (Array.isArray(itens) ? itens : []).filter(x => x.grupo === 'pronto' && OPERACOES_SOZINHAS.includes(x.operacao))
    .sort((a, b) => (b.operacao === 'editar') - (a.operacao === 'editar'));
  const res = { ok: true, em: agora.toISOString(), prontos: prontos.length, enviados: 0, erros: 0, ficou_para_depois: 0, detalhes: [] };
  const ctx = { modo, partes, quem, agora, ate }, mexidos = new Set();
  const contar = (it, r) => {
    if (r.ok) res.enviados++; else res.erros++;
    if (res.detalhes.length < 15) res.detalhes.push({ lanc: Number(it.lancamento_id), op: it.operacao, ok: !!r.ok, erro: r.erro || undefined });
  };
  for (const daFila of prontos.slice(0, Math.max(1, Math.min(50, Number(lote) || 10)))) {
    let it = daFila;
    if (!temTempo(ctx, it)) { res.ficou_para_depois++; continue; }
    // outro envio desta rodada já mexeu neste título: a linha da lista ficou velha, pega a de agora
    if (it.ixc_apagar_id && mexidos.has(String(it.ixc_apagar_id))) {
      it = (await filaDoTitulo(io, it.lancamento_id)).find(x => x.grupo === 'pronto' && x.operacao === daFila.operacao && Number(x.lancamento_id) === Number(daFila.lancamento_id));
      if (!it) continue;
    }
    let r;
    try { r = await enviarItem(io, it, ctx); }
    catch (err) { r = { ok: false, erro: limparMsg(err.message) }; }
    contar(it, r);
    for (const b of r.baixas || []) contar({ lancamento_id: b.lancamento_id, operacao: 'baixar' }, b);
    if (it.ixc_apagar_id) mexidos.add(String(it.ixc_apagar_id));
    // pago em partes: as outras partes deste título vão em seguida
    if (r.ok && it.operacao === 'baixar' && it.status !== 'Pago') {
      for (const b of await mandarBaixas(io, it.lancamento_id, ctx, [it.lancamento_id])) contar({ lancamento_id: b.lancamento_id, operacao: 'baixar' }, b);
    }
  }
  res.ficou_para_depois += Math.max(0, prontos.length - Math.max(1, Math.min(50, Number(lote) || 10)));
  res.ms = Date.now() - ini;
  return res;
}
