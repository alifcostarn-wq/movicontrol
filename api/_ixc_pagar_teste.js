// ============================================================================
// TESTE DO PAGAMENTO EM PARTES NO IXC DE VERDADE (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Só o servidor chama (token do agendador). Com as MESMAS funções do envio, num
// título de teste de R$ 1,00: cria, muda o valor e o vencimento, paga em partes,
// fecha com outro valor, estorna um pagamento por vez e exclui. Relê o título
// depois de cada passo e para no primeiro resultado diferente do esperado.
//  * partes  o ciclo, retomável (um passo que começou e não terminou nunca é refeito)
//  * limpar  estorna o que o teste pagou e exclui o título de um ciclo que parou
// Cada passo fica gravado em ixc_pagar_testes na hora. Nada entra em
// lançamentos, vínculos, espelho ou envios do MoviOne.
// ============================================================================
import { enviarItem, diaFortaleza, marcaMoviOne } from './_ixc_pagar_envio.js';
import { camposDiferentes } from './_ixc_localizacao.js';

const TITULO = 999999991, PARTE1 = 999999992, PARTE2 = 999999993;
const RESERVA_MS = 16e3;                 // tempo que um passo precisa ter pela frente
const n = v => Math.round((Number(String(v ?? '0').replace(',', '.')) || 0) * 100) / 100;
const cod = v => String(v ?? '').trim().slice(0, 3).toUpperCase();
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 300);
const maisDias = (dia, d) => new Date(Date.parse(`${dia}T12:00:00Z`) + d * 864e5).toISOString().slice(0, 10);

// `espera`: situação, valor, em aberto, pago e quantas linhas de movimento têm de estar no IXC depois
export const PASSOS = [
  { nome: 'criar', op: 'criar', valor: 1, dias: 7, espera: ['A', 1, 1, 0, 2] },
  { nome: 'mudar valor e vencimento', op: 'editar', valor: 1.2, dias: 8, espera: ['A', 1.2, 1.2, 0, 2] },
  { nome: 'pagar a 1ª parte', op: 'baixar', lanc: PARTE1, valor: 1.2, dias: 8, pago: 0.3, espera: ['P', 1.2, 0.9, 0.3, 4] },
  // o IXC recusou em 23/12 (título 9480): "Parcela já está paga ou cancelada!". O passo fica só como registro
  { nome: 'mudar valor com parte paga', recusado: true },
  { nome: 'pagar a 2ª parte', op: 'baixar', lanc: PARTE2, valor: 1.2, dias: 8, pago: 0.4, espera: ['P', 1.2, 0.5, 0.7, 6] },
  { nome: 'último pagamento', op: 'baixar', fecha: true, valor: 1.2, dias: 8, pago: 0.5, espera: ['F', 1.2, 0, 1.2, 8] },
  { nome: 'estornar o último', op: 'estornar', dias: 8, espera: ['P', 1.2, 0.5, 0.7, 6] },
  { nome: 'estornar a 1ª parte', op: 'estornar', lanc: PARTE1, dias: 8, espera: ['P', 1.2, 0.8, 0.4, 4] },
  { nome: 'estornar a 2ª parte', op: 'estornar', lanc: PARTE2, dias: 8, espera: ['A', 1.2, 1.2, 0, 2] },
  { nome: 'excluir', op: 'cancelar', dias: 8, espera: null },
];

async function ler(io, id) {
  const [t, b] = await Promise.all([
    io.ixcListar('fn_apagar', { qtype: 'fn_apagar.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 }),
    io.ixcListar('fn_apagar_baixas', { qtype: 'fn_movim_finan.id_pagar', query: String(id), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: 1, rp: 50 }),
  ]);
  const reg = ((t && t.registros) || []).find(r => String(r.id) === String(id)) || null;
  const linhas = ((b && b.registros) || []).filter(l => String(l.id_pagar) === String(id))
    .map(l => ({ id: String(l.id), tipo: cod(l.tipo_lanc), par: String(l.id_movim_finan || ''), debito: n(l.debito) }));
  return { reg, linhas };
}
// como o título está: só códigos, valores, vencimento e linhas; e o NOME dos campos que mudaram
const foto = ({ reg, linhas }, antes) => (!reg ? { existe: false, linhas } : { existe: true, status: cod(reg.status), estornado: cod(reg.estornado), valor: n(reg.valor), aberto: n(reg.valor_aberto), pago: n(reg.valor_total_pago),
  venc: String(reg.data_vencimento || '').slice(0, 10), linhas, ...(antes ? { mudaram: camposDiferentes(antes, reg).slice(0, 25) } : {}) });
function confere(f, p, dia) {
  if (!p.espera) return f.existe ? 'o título continua no IXC' : f.linhas.length ? 'ficaram linhas do título no IXC' : null;
  if (!f.existe) return 'o título não foi achado no IXC';
  const [st, valor, aberto, pago, linhas] = p.espera, dif = [];
  if (f.status !== st) dif.push(`situação ${f.status} em vez de ${st}`);
  if (f.valor !== valor) dif.push(`valor ${f.valor} em vez de ${valor}`);
  if (f.aberto !== aberto) dif.push(`aberto ${f.aberto} em vez de ${aberto}`);
  if (f.pago !== pago) dif.push(`pago ${f.pago} em vez de ${pago}`);
  if (f.venc !== maisDias(dia, p.dias)) dif.push(`vencimento ${f.venc} em vez de ${maisDias(dia, p.dias)}`);
  if (f.linhas.length !== linhas) dif.push(`${f.linhas.length} linhas em vez de ${linhas}`);
  return dif.length ? dif.join('; ') : null;
}

function bancada(io, e, agora, ate) {
  const envios = [];
  e.baixas = e.baixas || {};
  const sb = async (url, o = {}) => {
    const ler = !o.method || o.method === 'GET', l = (/(?:lancamento_id|id)=eq\.(\d+)/.exec(url) || [])[1];
    if (url === 'ixc_pagar_envios') {
      for (const x of o.body || []) { envios.push(x); if (x.operacao === 'baixar' && ((x.resposta || {}).baixas || []).length) e.baixas[x.lancamento_id] = x.resposta; }   // a que saiu torta também, para a limpeza
      return null;
    }
    if (url.startsWith('ixc_pagar_envios?')) return e.baixas[l] ? [{ resposta: e.baixas[l] }] : [];
    if (url.startsWith('lancamentos?')) return [{ parcial_de: Number(l) === TITULO ? null : TITULO }];
    return ler && /^(ixc_fornecedores|ixc_contas_bancarias)\?/.test(url) ? io.sb(url) : [];
  };
  return { envios, io: { ixcListar: io.ixcListar, ixcPagarHttp: io.ixcPagarHttp, sb }, ctx: { modo: 'teste', partes: true, quem: 'teste automático', agora, ate } };
}
// o item como a fila monta: o que há aqui e como o título está no IXC agora
const item = (p, e, reg) => ({ operacao: p.op, grupo: 'pronto', lancamento_id: p.lanc || TITULO, ixc_apagar_id: e.titulo || null, data: maisDias(e.dia, p.dias), status: p.fecha ? 'Pago' : 'A Pagar',
  valor: p.valor ?? n(reg && reg.valor), pago: p.pago || 0, data_efetivacao: e.dia, historico: 'TESTE AUTOMATICO DO MOVIONE (pode excluir)', criado_em: e.inicio,
  ixc_fornecedor_id: 13, ixc_conta_id: 1442, ixc_contas_id: 18, ixc_contas_razao: 2465, ixc_contas_caixa: false, tipo_pagamento: 'Cartão',
  ...(reg ? { ixc_status: cod(reg.status), ixc_valor: n(reg.valor), ixc_aberto: n(reg.valor_aberto), ixc_vencimento: String(reg.data_vencimento || '').slice(0, 10) } : {}) });

export async function cicloPartes(io, e, { agora = new Date(), ate, salvar }) {
  e.passos = e.passos || []; e.dia = e.dia || diaFortaleza(agora); e.inicio = e.inicio || agora.toISOString(); delete e.falta;
  const b = bancada(io, e, agora, ate);
  const parar = async motivo => { e.fim = 'parou'; e.motivo = motivo; await salvar(e); return e; };
  // continua o ciclo que parou só porque o IXC não deixa mudar o valor de título com parte paga
  if (e.fim === 'parou' && e.passos.length === 4 && /Parcela já está paga/.test(e.motivo || '')) { delete e.fim; e.regra_do_ixc = e.motivo; delete e.motivo; await salvar(e); }
  if (e.fim) return e;
  if (e.em_andamento) return parar(`o passo "${e.em_andamento}" não terminou na vez anterior: conferir no IXC antes de qualquer coisa`);
  let atual = e.titulo ? await ler(io, e.titulo) : { reg: null, linhas: [] };
  for (const p of PASSOS.slice(e.passos.length)) {
    if (p.recusado) { e.passos.push({ passo: p.nome, ok: true, motivo: 'pulado: o IXC não deixa' }); continue; }
    if (ate - Date.now() < RESERVA_MS) { e.falta = p.nome; await salvar(e); return e; }
    e.em_andamento = p.nome; await salvar(e);
    const antes = atual.reg, jaTinha = b.envios.length;
    let r, f = null, erroFoto;
    try { r = await enviarItem(b.io, item(p, e, antes), b.ctx); } catch (err) { r = { ok: false, erro: curto(err) }; }
    if (p.op === 'criar' && r.ixc) e.titulo = r.ixc;
    if (e.titulo) try { atual = await ler(io, e.titulo); f = foto(atual, antes); } catch (err) { erroFoto = curto(err); }
    const motivo = !r.ok ? r.erro || 'não deu certo' : r.operacao !== p.op ? 'o IXC já tinha um título deste teste' : r.aviso ? r.aviso
      : !f ? `não deu para reler o título (${erroFoto})` : confere(f, p, e.dia) || (p.op === 'criar' && !String(atual.reg.obs || '').includes(marcaMoviOne(TITULO)) ? 'a marca do teste não está na observação' : null);
    e.passos.push({ passo: p.nome, ok: !motivo, motivo: motivo || undefined, ixc: b.envios.slice(jaTinha).map(x => ({ op: x.operacao, sit: x.situacao, erro: x.erro || undefined, resposta: x.resposta })), depois: f });
    delete e.em_andamento;
    if (motivo) return parar(`${p.nome}: ${motivo}`);
    await salvar(e);
  }
  e.fim = 'completo'; await salvar(e); return e;
}

// desfaz o que um ciclo parado deixou no IXC: estorna do último para o primeiro e exclui
export async function limparPartes(io, e, { agora = new Date(), ate, salvar }) {
  const b = bancada(io, e, agora, ate), feitos = [];
  const fim = async (ok, motivo) => { e.limpeza = { ok, motivo, feitos, depois: foto(await ler(io, e.titulo).catch(() => ({ reg: null, linhas: [] }))) }; await salvar(e); return e.limpeza; };
  for (const lanc of [TITULO, PARTE2, PARTE1].filter(l => e.baixas[l])) {
    const { reg, linhas } = await ler(io, e.titulo), p = ((e.baixas[lanc].baixas || []).find(x => x.tipo_lanc === 'P') || {}).id;
    if (!reg || !linhas.some(l => l.id === String(p))) continue;                      // já estornado
    const r = await enviarItem(b.io, item({ op: 'estornar', lanc, dias: 8 }, e, reg), b.ctx).catch(err => ({ ok: false, erro: curto(err) }));
    feitos.push({ estornar: lanc, ok: r.ok, erro: r.erro });
    if (!r.ok) return fim(false, r.erro);
  }
  const { reg } = await ler(io, e.titulo);
  if (!reg) return fim(true);
  const r = await enviarItem(b.io, item({ op: 'cancelar', dias: 8 }, e, reg), b.ctx).catch(err => ({ ok: false, erro: curto(err) }));
  feitos.push({ excluir: e.titulo, ok: r.ok, erro: r.erro || r.aviso });
  return fim(!!r.ok, r.erro);
}

export async function rodarTestePagar({ passo, io, prazo, pegarTrava, soltarTrava, agora = new Date() }) {
  if (!['partes', 'limpar'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi enviado' };
  const salvar = estado => io.sb('ixc_pagar_testes?passo=eq.partes', { method: 'PATCH', prefer: 'return=minimal', body: { estado, atualizado_em: new Date().toISOString() } });
  try {
    const lido = await io.sb('ixc_pagar_testes?passo=eq.partes&select=estado');
    let e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (passo === 'limpar') {
      if (!e || e.fim !== 'parou' || !e.titulo) return { ok: false, erro: 'não há teste parado para limpar' };
      return await limparPartes(io, e, { agora, ate: prazo, salvar });
    }
    if (!e) { e = {}; await io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: 'partes', estado: e } }); }
    const r = await cicloPartes(io, e, { agora, ate: prazo, salvar });
    return { ok: r.fim === 'completo', ...r };
  } finally { await soltarTrava().catch(() => null); }
}
