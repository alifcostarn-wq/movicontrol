// ============================================================================
// TESTE DO ESTORNO NO IXC DE VERDADE (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Autorizado pelo administrador em 22/12/2026. Só o servidor chama (token do
// agendador), uma ação por vez, e uma nunca puxa a outra:
//  * preso   UMA tentativa de estornar o título 9467, o do teste da manhã, que
//            ficou preso. Os números são fixos aqui, nada vem no pedido, e só
//            manda se o IXC ainda estiver exatamente como ficou.
//  * ciclo   cria, paga, estorna e exclui um título de R$ 1,00 com as MESMAS
//            funções do envio. Confere o título depois de cada passo e para no
//            primeiro resultado diferente do esperado.
//  * excluir tira do IXC o título do ciclo que parou no meio, se estiver aberto
//            e sem pagamento.
// Cada passo fica gravado em ixc_pagar_testes na hora. Nada entra em
// lançamentos, vínculos, espelho ou envios do MoviOne.
// ============================================================================
import { enviarItem, diaFortaleza, marcaMoviOne, lerTituloIxc, baixasDoTitulo, recusou, msgIxc } from './_ixc_pagar_envio.js';

export const LANC_TESTE = 999999999;
const PRESO = { titulo: 9467, lancamento: 2154, pagamento: '235212', linhas: 'D235210>235209 M235209>235209 P235212>235211' };
const PASSOS = ['criar', 'baixar', 'estornar', 'cancelar'];
const RESERVA_MS = 15e3;                 // tempo que um passo precisa ter pela frente
const n = v => Number(String(v ?? '0').replace(',', '.')) || 0;
const cod = v => String(v ?? '').trim().slice(0, 3).toUpperCase();
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 240);

// como o título está no IXC agora: só códigos, valores e números de linha
export async function foto(io, id, lancamento) {
  const [t, l] = await Promise.all([lerTituloIxc(io, id), baixasDoTitulo(io, id)]);
  const linhas = l.map(b => ({ id: b.id, tipo: b.tipo_lanc, par: b.id_movim_finan, debito: b.debito }));
  if (!t) return { existe: false, linhas };
  return { existe: true, status: cod(t.status), estornado: cod(t.estornado), valor: n(t.valor), aberto: n(t.valor_aberto), pago: n(t.valor_total_pago),
    auditoria: cod(t.status_auditoria), criterio: cod(t.centro_custo_regra_criterio), conta_pagamento: n(t.conta_pagamento) > 0 ? 'preenchida' : 'vazia',
    e_do_teste: String(t.obs || '').includes(marcaMoviOne(lancamento)), linhas };
}
const assinatura = f => f.linhas.map(l => `${l.tipo}${l.id}>${l.par}`).sort().join(' ');
const aberto = f => f.existe && f.status === 'A' && f.aberto === f.valor && f.pago === 0;

export async function estornarPreso(io) {
  const antes = await foto(io, PRESO.titulo, PRESO.lancamento);
  if (!antes.existe || !antes.e_do_teste || antes.status !== 'F' || antes.estornado !== 'S' || antes.valor !== 1 || assinatura(antes) !== PRESO.linhas) {
    return { ok: false, resultado: 'nada enviado', motivo: 'o título não está mais como ficou no teste da manhã', antes };
  }
  let envio;
  try {
    const r = await io.ixcPagarHttp('DELETE', `fn_apagar_baixas/${PRESO.pagamento}`);
    envio = { http: r.status, tipo: (r.d && r.d.type) || null, mensagem: msgIxc(r), aceitou: !recusou(r) };
  } catch (err) { envio = { http: null, tipo: null, mensagem: curto(err), aceitou: false, sem_resposta: true }; }
  let depois = null;
  for (let i = 0; i < 2 && !depois; i++) depois = await foto(io, PRESO.titulo, PRESO.lancamento).catch(() => null);
  // quem decide é o título relido, não a mensagem
  const resultado = !depois ? 'sem releitura'
    : aberto(depois) && !depois.linhas.some(l => l.id === PRESO.pagamento) ? 'reabriu'
      : JSON.stringify(depois) === JSON.stringify(antes) ? `${envio.sem_resposta ? 'sem resposta' : envio.aceitou ? 'aceitou' : 'recusou'}, nada mudou`
        : depois.status === 'F' ? 'mexeu, mas segue pago' : 'outro';
  return { ok: resultado === 'reabriu', resultado, envio, antes, depois };
}

// o que tem de estar no IXC depois de cada passo (devolve o que veio diferente)
const ESPERADO = {
  criar: (f, e) => {
    const m = f.linhas.find(l => l.tipo === 'M'), d = f.linhas.find(l => l.tipo === 'D');
    if (!aberto(f) || !f.e_do_teste) return 'o título não nasceu aberto e sem pagamento';
    if (f.linhas.length !== 2 || !m || !d || d.par !== m.id || m.par !== m.id) return 'as linhas de origem não são um par M + D';
    e.origem = assinatura(f); return null;
  },
  baixar: (f, e) => {
    const novas = f.linhas.filter(l => !e.origem.includes(`${l.tipo}${l.id}>`)), m = novas.find(l => l.tipo === 'M'), p = novas.find(l => l.tipo === 'P');
    if (f.status !== 'F' || f.aberto !== 0 || f.pago !== f.valor) return 'o título não ficou pago';
    return f.linhas.length === 4 && novas.length === 2 && m && p && p.par === m.id ? null : 'a baixa não gerou um par M + P';
  },
  estornar: (f, e) => (!aberto(f) ? 'o título não voltou para aberto' : assinatura(f) !== e.origem ? 'não sobraram só as linhas de origem' : null),
  cancelar: f => (f.existe ? 'o título continua no IXC' : f.linhas.length ? 'ficaram linhas do título no IXC' : null),
};

/* O ciclo, retomável: `e` é o que está gravado. Um passo que começou e não
   terminou (a função caiu no meio) nunca é refeito sozinho. */
export async function cicloPagar(io, e, { agora = new Date(), ate, salvar }) {
  const envios = [], dia = diaFortaleza(agora);
  const sb = async (url, o = {}) => {
    const ler = !o.method || o.method === 'GET';
    if (url === 'ixc_pagar_envios') { envios.push(...(o.body || [])); return null; }
    if (url.startsWith('ixc_pagar_envios?')) return e.baixa ? [{ resposta: e.baixa }] : [];
    return ler && /^(ixc_fornecedores|ixc_contas_bancarias)\?/.test(url) ? io.sb(url) : [];
  };
  const teste = { ixcListar: io.ixcListar, ixcPagarHttp: io.ixcPagarHttp, sb }, ctx = { modo: 'teste', quem: 'teste automático', agora, ate };
  const item = op => ({ operacao: op, grupo: 'pronto', lancamento_id: LANC_TESTE, ixc_apagar_id: e.titulo, data: dia, status: 'A Pagar', valor: 1, pago: 1,
    data_efetivacao: dia, historico: 'TESTE AUTOMATICO DO MOVIONE (pode excluir)', criado_em: agora.toISOString(),
    ixc_fornecedor_id: 13, ixc_conta_id: 1442, ixc_contas_id: 18, ixc_contas_razao: 2465, ixc_contas_caixa: false, tipo_pagamento: 'Cartão' });
  const parar = async motivo => { e.fim = 'parou'; e.motivo = motivo; await salvar(e); return e; };

  e.passos = e.passos || []; delete e.falta;
  if (e.fim) return e;
  if (e.em_andamento) return parar(`o passo "${e.em_andamento}" não terminou na vez anterior: conferir no IXC antes de qualquer coisa`);
  for (const op of PASSOS.slice(e.passos.length)) {
    if (ate - Date.now() < RESERVA_MS) { e.falta = op; await salvar(e); return e; }
    e.em_andamento = op; await salvar(e);
    let r, f = null, erroFoto;
    try { r = await enviarItem(teste, item(op), ctx); } catch (err) { r = { ok: false, erro: curto(err) }; }
    if (op === 'criar' && r.ixc) e.titulo = r.ixc;
    if (op === 'baixar') e.baixa = (envios.find(x => x.operacao === 'baixar' && x.situacao === 'enviado') || {}).resposta || null;
    if (e.titulo) try { f = await foto(io, e.titulo, LANC_TESTE); } catch (err) { erroFoto = curto(err); }
    const motivo = !r.ok ? r.erro || 'não deu certo' : r.operacao !== op ? 'o IXC já tinha um título deste teste'
      : r.aviso ? r.aviso : !f ? `não deu para reler o título (${erroFoto})` : ESPERADO[op](f, e);
    e.passos.push({ passo: op, ok: !motivo, motivo: motivo || undefined, ixc: (envios.filter(x => x.resposta).slice(-1)[0] || {}).resposta || null, depois: f });
    delete e.em_andamento;
    if (motivo) return parar(`${op}: ${motivo}`);
    await salvar(e);
  }
  e.fim = 'completo'; await salvar(e); return e;
}

export async function rodarTestePagar({ passo, io, prazo, pegarTrava, soltarTrava, agora = new Date() }) {
  if (!['preso', 'ciclo', 'excluir'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi enviado' };
  const chave = passo === 'preso' ? 'preso' : 'ciclo';
  const salvar = estado => io.sb(`ixc_pagar_testes?passo=eq.${chave}`, { method: 'PATCH', prefer: 'return=minimal', body: { estado, atualizado_em: new Date().toISOString() } });
  const abrir = estado => io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: chave, estado } });
  try {
    if (passo === 'preso') {
      // uma vez na vida: a chave é única no banco, a segunda chamada não passa daqui
      try { await abrir({ resultado: 'começou' }); }
      catch { return { ok: false, erro: 'esta tentativa já foi feita: nada foi enviado' }; }
      let r;
      try { r = await estornarPreso(io); } catch (err) { r = { ok: false, resultado: 'nada enviado', motivo: `não deu para ler o título antes: ${curto(err)}` }; }
      await salvar(r);
      return r;
    }
    const lido = await io.sb('ixc_pagar_testes?passo=eq.ciclo&select=estado');
    const e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (passo === 'excluir') {
      if (!e || e.fim !== 'parou' || !e.titulo) return { ok: false, erro: 'não há título de teste parado para excluir' };
      const so = { ixcListar: io.ixcListar, ixcPagarHttp: io.ixcPagarHttp, sb: async () => [] };
      let r;
      try { r = await enviarItem(so, { operacao: 'cancelar', grupo: 'pronto', lancamento_id: LANC_TESTE, ixc_apagar_id: e.titulo }, { modo: 'teste', quem: 'teste automático', agora, ate: prazo }); }
      catch (err) { r = { ok: false, erro: curto(err) }; }
      e.limpeza = { ...r, depois: await foto(io, e.titulo, LANC_TESTE).catch(() => null) };
      await salvar(e);
      return e.limpeza;
    }
    if (!e) await abrir({ passos: [] });
    const fim = await cicloPagar(io, e || {}, { agora, ate: prazo, salvar });
    return { ok: fim.fim === 'completo', ...fim };
  } finally { await soltarTrava().catch(() => null); }
}
