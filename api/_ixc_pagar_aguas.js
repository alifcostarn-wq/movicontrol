// ============================================================================
// AS 6 ÁGUAS DIGITADAS À MÃO NO IXC (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Autorizado pelo administrador em 23/12/2026: no lugar destas 6 compras fica a
// conta única do MoviOne (#1796). Só o servidor chama (token do agendador) e só
// estes 6 números podem sair: nenhum vem do pedido.
//  * ver     lê os 6 no IXC e confere um por um. Não grava nada lá.
//  * apagar  confere todos de novo e só mexe se todos passarem: apaga um por vez,
//            relendo antes e depois, e para no primeiro diferente. Pode ser
//            chamado de novo: o que já saiu não se repete.
// Quem diz que saiu é a releitura, não a resposta do IXC. O andamento fica em
// ixc_pagar_testes (passo "aguas"), e nada entra em ixc_pagar_envios.
// ============================================================================
import { msgIxc } from './_ixc_pagar_envio.js';

export const AGUAS = [
  [9417, 14, '02 AGUAS 04/12'], [9430, 14, '02 AGUAS 08/12'], [9454, 14, '02 AGUAS 11/12'],
  [9455, 14, '02 AGUAS 14/12'], [9456, 14, '02 AGUAS 18/12'], [9457, 7, '01 AGUA 05/12 IGRJ'],
];
const VENCE = '2027-01-12', CONTA_AGUA = '141';
const RESERVA_MS = 14e3;                 // o tempo que um título precisa ter pela frente
const n = v => Math.round((Number(String(v ?? '0').replace(',', '.')) || 0) * 100) / 100;
const cod = v => String(v ?? '').trim().slice(0, 3).toUpperCase();
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
const eDas6 = id => AGUAS.some(a => a[0] === Number(id));

async function ler(io, id) {
  const [t, b] = await Promise.all([
    io.ixcListar('fn_apagar', { qtype: 'fn_apagar.id', query: String(id), oper: '=' }, { paginas: 1, rp: 1 }),
    io.ixcListar('fn_apagar_baixas', { qtype: 'fn_movim_finan.id_pagar', query: String(id), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: 1, rp: 50 }),
  ]);
  if (!t || !b) throw new Error('o IXC não respondeu à leitura');
  return { reg: (t.registros || []).find(r => String(r.id) === String(id)) || null,
    linhas: (b.registros || []).filter(l => String(l.id_pagar) === String(id)).map(l => cod(l.tipo_lanc)) };
}
// o que está diferente do que foi autorizado (null: pode sair)
function diferente({ reg, linhas }, [, valor, obs]) {
  const dif = [], venc = String(reg.data_vencimento || '').slice(0, 10);
  if (cod(reg.status) !== 'A') dif.push(`situação ${cod(reg.status) || 'vazia'}`);
  if (n(reg.valor) !== valor || n(reg.valor_aberto) !== valor) dif.push(`valor ${n(reg.valor)}, em aberto ${n(reg.valor_aberto)}`);
  if (n(reg.valor_total_pago) > 0 || n(reg.valor_pago) > 0) dif.push('tem pagamento');
  if (venc !== VENCE) dif.push(`vence em ${venc}`);
  if (curto(reg.obs) !== obs) dif.push('a observação mudou');
  if (String(reg.id_conta) !== CONTA_AGUA) dif.push(`conta contábil ${reg.id_conta}`);
  if ([...linhas].sort().join('') !== 'DM') dif.push(`movimentos ${linhas.join('+') || 'nenhum'}`);   // só o par de quando o título nasce
  return dif.join('; ') || null;
}
// outros registros do IXC a que o título está preso (compra, contrato...): só o nome do campo e o número
const ligacoes = reg => Object.entries(reg).filter(([k, v]) => /^id_/.test(k) && !['id_fornecedor', 'id_conta', 'id_contas'].includes(k) && /^[1-9]\d*$/.test(String(v ?? '')))
  .map(([k, v]) => `${k}=${v}`).slice(0, 12);
// água digitada depois da última leitura: não foi autorizada, só avisa
async function outrasAguas(io) {
  const v = await io.ixcListar('fn_apagar', { qtype: 'fn_apagar.data_vencimento', query: VENCE, oper: '=' }, { paginas: 1, rp: 200 });
  return ((v && v.registros) || []).filter(r => String(r.id_conta) === CONTA_AGUA && !eDas6(r.id)).map(r => ({ id: Number(r.id), valor: n(r.valor), obs: curto(r.obs).slice(0, 60) }));
}

async function trabalhar(io, passo, e, salvar, prazo) {
  const fim = async (ok, extra = {}) => { Object.assign(e, extra); await salvar(); return { ok, passo, ...e }; };
  const saiu = async (id, dito) => {
    e.sairam.push({ id, ...dito }); delete e.em_andamento;
    await io.sb(`ixc_apagar?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: { removido_no_ixc: true, atualizado_em: new Date().toISOString() } });
    await salvar();
  };
  delete e.motivo; delete e.falta;
  const faltam = AGUAS.filter(([id]) => !e.sairam.some(s => s.id === id));
  // 1) todas, antes de mexer em qualquer uma
  const lidas = await Promise.all(faltam.map(async a => ({ a, f: await ler(io, a[0]) })));
  e.vistas = lidas.map(({ a, f }) => ({ id: a[0], existe: !!f.reg, linhas: f.linhas.join('+'), ...(f.reg ? { dif: diferente(f, a), ligacoes: ligacoes(f.reg) } : {}) }));
  e.outras = await outrasAguas(io).catch(err => curto(err));
  const ruins = e.vistas.filter(v => (v.existe ? v.dif : v.linhas));
  if (ruins.length) return fim(false, { motivo: ruins.map(v => `#${v.id}: ${v.dif || 'saiu, mas ficaram movimentos dele'}`).join(' | ') });
  if (passo === 'ver') return fim(true);
  // 2) uma por vez
  for (const a of faltam) {
    const id = a[0];
    if (prazo - Date.now() < RESERVA_MS) return fim(false, { falta: AGUAS.filter(x => !e.sairam.some(s => s.id === x[0])).map(x => x[0]) });
    const antes = await ler(io, id);
    if (!antes.reg && !antes.linhas.length) { await saiu(id, { mensagem: 'já não estava no IXC' }); continue; }
    const dif = antes.reg ? diferente(antes, a) : 'ficaram movimentos dele';
    if (dif) return fim(false, { motivo: `#${id}: ${dif}` });
    e.em_andamento = id; await salvar();
    let r;
    try { r = await io.ixcPagarHttp('DELETE', `fn_apagar/${id}`); } catch (err) { r = { status: 0, d: null, txt: curto(err) }; }
    const dito = { http: r.status || null, mensagem: curto(msgIxc(r) || r.txt) };
    const depois = await ler(io, id).catch(() => null);
    if (!depois) return fim(false, { motivo: `#${id}: não deu para reler depois de apagar (${dito.mensagem})` });
    if (depois.reg) return fim(false, { motivo: `#${id}: o título continua no IXC (${dito.mensagem})` });
    if (depois.linhas.length) return fim(false, { motivo: `#${id}: o título saiu, mas ficaram movimentos dele (${depois.linhas.join('+')})` });
    await saiu(id, dito);
  }
  return fim(true, { fim: 'completo' });
}

export async function rodarAguas({ passo, io, prazo, pegarTrava, soltarTrava }) {
  if (!['ver', 'apagar'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi feito' };
  try {
    const lido = await io.sb('ixc_pagar_testes?passo=eq.aguas&select=estado');
    let e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (!e) { e = { sairam: [] }; await io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: 'aguas', estado: e } }); }
    const salvar = () => io.sb('ixc_pagar_testes?passo=eq.aguas', { method: 'PATCH', prefer: 'return=minimal', body: { estado: e, atualizado_em: new Date().toISOString() } });
    return await trabalhar(io, passo, e, salvar, prazo);
  } finally { await soltarTrava().catch(() => null); }
}
