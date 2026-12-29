// ============================================================================
// OS DOIS PAGAMENTOS REPETIDOS NO IXC (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Autorizado pelo administrador em 29/12/2026. Na noite de 24/12 o envio
// automático pôs no título 9487 [MoviOne #294] dois remendos de pneu que a
// equipe já tinha pago no IXC (9420, R$ 15,00, e 9425, R$ 40,00): saíram duas
// vezes do Itaú. Aqui só podem sair os dois pagamentos do 9487 e o próprio 9487;
// nenhum número vem do pedido, e os dois da equipe são conferidos o tempo todo.
//  * ver       lê tudo e confere. Não grava nada no IXC.
//  * corrigir  estorna um pagamento, relê, estorna o outro, relê, apaga o título
//              e relê. Para no primeiro diferente. Pode ser chamado de novo: o
//              que já saiu não se repete.
// Quem diz que saiu é a releitura, não a resposta do IXC. O andamento fica em
// ixc_pagar_testes (passo "repetida").
// ============================================================================
import { msgIxc } from './_ixc_pagar_envio.js';

export const TITULO = 9487, MARCA = '[MoviOne #294]', VALOR = 100, CONTA = '18';
export const BAIXAS = [{ m: '235414', p: '235415', dia: '2026-12-08', valor: 40 }, { m: '235412', p: '235413', dia: '2026-12-07', valor: 15 }];
export const DA_EQUIPE = [{ id: 9420, valor: 15, dia: '2026-12-07' }, { id: 9425, valor: 40, dia: '2026-12-08' }];
const RESERVA_MS = 15e3;                 // o tempo que cada gravação precisa ter pela frente
const n = v => Math.round((Number(String(v ?? '0').replace(',', '.')) || 0) * 100) / 100;
const cod = v => String(v ?? '').trim().slice(0, 3).toUpperCase();
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
const linha = l => ({ id: String(l.id), par: String(l.id_movim_finan || ''), de: String(l.id_pagar || ''), tipo: cod(l.tipo_lanc), dia: String(l.data || '').slice(0, 10), debito: n(l.debito), conta: String(l.conta_ || '') });

async function linhasPor(io, qtype, query) {
  const v = await io.ixcListar('fn_apagar_baixas', { qtype, query: String(query), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: 1, rp: 50 });
  if (!v) throw new Error('o IXC não respondeu à leitura');
  return (v.registros || []).map(linha);
}
async function ler(io, id) {
  const [t, l] = await Promise.all([io.ixcListar('fn_apagar', { qtype: 'fn_apagar.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 }), linhasPor(io, 'fn_movim_finan.id_pagar', id)]);
  if (!t) throw new Error('o IXC não respondeu à leitura');
  return { reg: (t.registros || []).find(r => String(r.id) === String(id)) || null, linhas: l.filter(x => x.de === String(id)) };
}
const assinatura = l => l.map(x => `${x.tipo}${x.id}>${x.par}=${x.debito}@${x.dia}/${x.conta}`).join(' ');

/* Tudo como tem de estar com estes pagamentos ainda no título? Volta o que está diferente (null: tudo certo). */
export function diferente(foto, restam, antes) {
  const dif = [], { titulo, equipe, grupos } = foto, pago = n(restam.reduce((s, b) => s + b.valor, 0));
  if (!titulo.reg) dif.push('o título não está no IXC');
  else {
    const r = titulo.reg;
    if (!String(r.obs || '').includes(MARCA)) dif.push('o título perdeu a marca do MoviOne');
    if (n(r.valor) !== VALOR) dif.push(`valor ${n(r.valor)}`);
    if (cod(r.status) !== (pago ? 'P' : 'A')) dif.push(`situação ${cod(r.status) || 'vazia'}`);
    if (n(r.valor_total_pago) !== pago || n(r.valor_aberto) !== n(VALOR - pago)) dif.push(`pago ${n(r.valor_total_pago)}, em aberto ${n(r.valor_aberto)}`);
    const nasceu = titulo.linhas.filter(l => l.tipo !== 'P' && !restam.some(b => b.m === l.id));
    if (nasceu.map(l => l.tipo).sort().join('') !== 'DM' || new Set(nasceu.map(l => l.par)).size !== 1) dif.push(`movimentos do nascimento: ${nasceu.map(l => l.tipo).join('+') || 'nenhum'}`);
    if (titulo.linhas.length !== 2 + restam.length * 2) dif.push(`${titulo.linhas.length} movimentos no título`);
    for (const b of restam) {
      const p = titulo.linhas.find(l => l.id === b.p), m = titulo.linhas.find(l => l.id === b.m), g = grupos[b.m] || [];
      if (!p || !m || m.tipo !== 'M' || p.tipo !== 'P' || p.par !== b.m || m.par !== b.m || p.debito !== b.valor || p.dia !== b.dia || p.conta !== CONTA) dif.push(`o pagamento de ${b.valor} mudou`);
      if (g.length !== 2 || g.some(l => l.de !== String(TITULO) || ![b.m, b.p].includes(l.id))) dif.push(`há outras linhas junto do pagamento de ${b.valor}`);
    }
  }
  for (const o of DA_EQUIPE) {
    const f = equipe[o.id];
    if (!f || !f.reg) { dif.push(`o título ${o.id} da equipe não está no IXC`); continue; }
    if (cod(f.reg.status) !== 'F' || n(f.reg.valor) !== o.valor || n(f.reg.valor_total_pago) !== o.valor || String(f.reg.data_pagamento || '').slice(0, 10) !== o.dia) dif.push(`o título ${o.id} da equipe está diferente`);
    if (antes && antes[o.id] !== assinatura(f.linhas)) dif.push(`os movimentos do título ${o.id} da equipe mudaram`);
  }
  return dif.join('; ') || null;
}
async function fotografar(io, restam) {
  const [titulo, eq, gr] = await Promise.all([ler(io, TITULO), Promise.all(DA_EQUIPE.map(o => ler(io, o.id))), Promise.all(restam.map(b => linhasPor(io, 'fn_movim_finan.id_movim_finan', b.m)))]);
  return { titulo, equipe: Object.fromEntries(DA_EQUIPE.map((o, i) => [o.id, eq[i]])), grupos: Object.fromEntries(restam.map((b, i) => [b.m, gr[i]])) };
}

async function trabalhar(io, passo, e, salvar, prazo) {
  const fim = async (ok, extra = {}) => { Object.assign(e, extra); await salvar(); return { ok, passo, ...e }; };
  // a releitura final: o título saiu inteiro e os da equipe continuam iguais
  const terminar = async dito => {
    const f = await fotografar(io, []).catch(() => null);
    if (!f) return fim(false, { motivo: `não deu para reler depois de apagar o título (${dito.mensagem})` });
    if (f.titulo.reg || f.titulo.linhas.length) return fim(false, { motivo: `${f.titulo.reg ? 'o título continua no IXC' : 'o título saiu, mas ficaram movimentos dele'} (${dito.mensagem})` });
    const dEq = DA_EQUIPE.filter(o => !f.equipe[o.id].reg || cod(f.equipe[o.id].reg.status) !== 'F' || assinatura(f.equipe[o.id].linhas) !== e.equipe[o.id]).map(o => o.id);
    if (dEq.length) return fim(false, { motivo: `o título saiu, mas confira os da equipe: ${dEq.join(', ')}` });
    await io.sb(`ixc_apagar?id=eq.${TITULO}`, { method: 'PATCH', prefer: 'return=minimal', body: { removido_no_ixc: true, atualizado_em: new Date().toISOString() } });
    delete e.em_andamento;
    return fim(true, { titulo: dito, fim: 'completo' });
  };
  delete e.motivo; delete e.falta;
  if (e.fim === 'completo') return { ok: true, passo, ...e };
  const restam = () => BAIXAS.filter(b => !e.estornados.some(x => x.p === b.p));
  const apagar = async caminho => {
    let r; try { r = await io.ixcPagarHttp('DELETE', caminho); } catch (err) { r = { status: 0, d: null, txt: curto(err) }; }
    return { http: r.status || null, tipo: (r.d && r.d.type) || null, mensagem: curto(msgIxc(r) || r.txt) };
  };
  // 0) a chamada de antes parou no meio? O que ela mandou pode ter saído: só vale se todo o resto estiver certo
  if (passo === 'corrigir' && e.em_andamento && e.equipe) {
    const b = restam().find(x => e.em_andamento === `pagamento ${x.p}`);
    if (b) {
      const sobram = restam().filter(x => x.p !== b.p), [f, resto] = await Promise.all([fotografar(io, sobram), linhasPor(io, 'fn_movim_finan.id_movim_finan', b.m)]);
      if (!resto.length && !diferente(f, sobram, e.equipe)) e.estornados.push({ p: b.p, valor: b.valor, mensagem: 'saiu na chamada anterior' });
    } else if (e.em_andamento === `título ${TITULO}` && !restam().length) {
      const f = await ler(io, TITULO);
      if (!f.reg && !f.linhas.length) return await terminar({ mensagem: 'saiu na chamada anterior' });
    }
    delete e.em_andamento; await salvar();
  }
  // 1) tudo como deve estar, antes de mexer
  const f0 = await fotografar(io, restam());
  if (!e.equipe) e.equipe = Object.fromEntries(DA_EQUIPE.map(o => [o.id, assinatura(f0.equipe[o.id].linhas)]));
  e.visto = { situacao: f0.titulo.reg ? cod(f0.titulo.reg.status) : null, linhas: assinatura(f0.titulo.linhas) };
  const d0 = diferente(f0, restam(), e.equipe);
  if (d0) return fim(false, { motivo: d0 });
  if (passo === 'ver') return fim(true);
  // 2) um pagamento por vez
  for (const b of restam()) {
    if (prazo - Date.now() < RESERVA_MS) return fim(false, { falta: 'tempo' });
    e.em_andamento = `pagamento ${b.p}`; await salvar();
    const dito = await apagar(`fn_apagar_baixas/${b.p}`);
    const sobram = restam().filter(x => x.p !== b.p);
    const f = await fotografar(io, sobram).catch(() => null);
    if (!f) return fim(false, { motivo: `pagamento de ${b.valor}: não deu para reler depois do estorno (${dito.mensagem})` });
    const resto = await linhasPor(io, 'fn_movim_finan.id_movim_finan', b.m).catch(() => null);
    const d = diferente(f, sobram, e.equipe) || (!resto ? 'não deu para reler as linhas do pagamento' : resto.length ? 'ficou linha do pagamento' : null);
    if (d) return fim(false, { motivo: `depois de estornar ${b.valor}: ${d} (${dito.mensagem})` });
    e.estornados.push({ p: b.p, valor: b.valor, ...dito }); delete e.em_andamento; await salvar();
  }
  // 3) o título, agora aberto e sem pagamento
  if (prazo - Date.now() < RESERVA_MS) return fim(false, { falta: 'tempo' });
  e.em_andamento = `título ${TITULO}`; await salvar();
  return terminar(await apagar(`fn_apagar/${TITULO}`));
}

export async function rodarRepetida({ passo, io, prazo, pegarTrava, soltarTrava }) {
  if (!['ver', 'corrigir'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi feito' };
  try {
    const lido = await io.sb('ixc_pagar_testes?passo=eq.repetida&select=estado');
    let e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (!e) { e = { estornados: [] }; await io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: 'repetida', estado: e } }); }
    const salvar = () => io.sb('ixc_pagar_testes?passo=eq.repetida', { method: 'PATCH', prefer: 'return=minimal', body: { estado: e, atualizado_em: new Date().toISOString() } });
    return await trabalhar(io, passo, e, salvar, prazo);
  } finally { await soltarTrava().catch(() => null); }
}
