// ============================================================================
// AS DUAS CÓPIAS DA PROJEÇÃO DA TARIFA NO IXC (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Autorizado pelo administrador em 29/12/2026. A "TARIFA BOLETO" de R$ 130 é só
// uma projeção do MoviOne (#312 e #1893): no IXC a tarifa já sai sozinha, e estas
// duas cópias ficariam em aberto para sempre. Só o servidor chama (token do
// agendador) e só estes 2 números podem sair: nenhum vem do pedido.
//  * ver     lê os 2 no IXC e confere um por um. Não grava nada lá.
//  * apagar  confere os dois de novo e só mexe se os dois passarem: apaga um por
//            vez, relendo antes e depois, e para no primeiro diferente. Pode ser
//            chamado de novo: o que já saiu não se repete.
// Quem diz que saiu é a releitura, não a resposta do IXC. O andamento fica em
// ixc_pagar_testes (passo "tarifa"), e nada entra em ixc_pagar_envios.
// ============================================================================
import { msgIxc } from './_ixc_pagar_envio.js';

export const COPIAS = [
  { id: 9488, valor: 130, vence: '2026-12-30', contas: '22', obs: '[MoviOne #312] TARIFA BOLETO (recorrencia 6/6)' },
  { id: 9124, valor: 130, vence: '2027-01-29', contas: '18', obs: 'TARIFA BOLETO' },
];
const CONTA_TARIFA = '1532';
const RESERVA_MS = 14e3;                 // o tempo que um título precisa ter pela frente
const n = v => Math.round((Number(String(v ?? '0').replace(',', '.')) || 0) * 100) / 100;
const cod = v => String(v ?? '').trim().slice(0, 3).toUpperCase();
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
const dia = v => String(v || '').slice(0, 10);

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
function diferente({ reg, linhas }, a) {
  const dif = [];
  if (cod(reg.status) !== 'A') dif.push(`situação ${cod(reg.status) || 'vazia'}`);
  if (n(reg.valor) !== a.valor || n(reg.valor_aberto) !== a.valor) dif.push(`valor ${n(reg.valor)}, em aberto ${n(reg.valor_aberto)}`);
  if (n(reg.valor_total_pago) > 0 || n(reg.valor_pago) > 0) dif.push('tem pagamento');
  if (dia(reg.data_vencimento) !== a.vence) dif.push(`vence em ${dia(reg.data_vencimento)}`);
  if (curto(reg.obs) !== a.obs) dif.push('a observação mudou');
  if (String(reg.id_conta) !== CONTA_TARIFA) dif.push(`conta contábil ${reg.id_conta}`);
  if (String(reg.id_contas) !== a.contas) dif.push(`conta de pagamento ${reg.id_contas}`);
  if ([...linhas].sort().join('') !== 'DM') dif.push(`movimentos ${linhas.join('+') || 'nenhum'}`);   // só o par de quando o título nasce
  return dif.join('; ') || null;
}
// a que o título está preso (compra, contrato...) e se veio de uma conta que se repete: só o nome do campo e o código
const ligacoes = reg => Object.entries(reg).filter(([k, v]) => (/^id_/.test(k) ? !['id_fornecedor', 'id_conta', 'id_contas'].includes(k) && /^[1-9]\d*$/.test(String(v ?? ''))
  : /recor|parcel|lote|fix|repet|period|grupo|origem|previs/i.test(k) && /^[\w./-]{1,20}$/.test(String(v ?? '')) && !['0', 'N'].includes(String(v)))).map(([k, v]) => `${k}=${v}`).slice(0, 16);
// outra cópia em aberto: não foi autorizada, só avisa
async function outrasCopias(io) {
  const v = await io.ixcListar('fn_apagar', { qtype: 'fn_apagar.obs', query: 'TARIFA BOLETO', oper: 'L', sortname: 'fn_apagar.id', sortorder: 'desc' }, { paginas: 1, rp: 200 });
  if (!v) throw new Error('o IXC não respondeu à leitura das outras cópias');
  return (v.registros || []).filter(r => ['A', 'P'].includes(cod(r.status)) && !COPIAS.some(c => c.id === Number(r.id)))
    .map(r => ({ id: Number(r.id), valor: n(r.valor), vence: dia(r.data_vencimento), nasceu: dia(r.data_emissao) }));
}

async function trabalhar(io, passo, e, salvar, prazo) {
  const fim = async (ok, extra = {}) => { Object.assign(e, extra); await salvar(); return { ok, passo, ...e }; };
  const saiu = async (id, dito) => {
    e.sairam.push({ id, ...dito }); delete e.em_andamento;
    await io.sb(`ixc_apagar?id=eq.${id}`, { method: 'PATCH', prefer: 'return=minimal', body: { removido_no_ixc: true, atualizado_em: new Date().toISOString() } });
    await salvar();
  };
  delete e.motivo; delete e.falta;
  const faltam = COPIAS.filter(c => !e.sairam.some(s => s.id === c.id));
  // 1) as duas, antes de mexer em qualquer uma
  const lidas = await Promise.all(faltam.map(async a => ({ a, f: await ler(io, a.id) })));
  e.vistas = lidas.map(({ a, f }) => ({ id: a.id, existe: !!f.reg, linhas: f.linhas.join('+'),
    ...(f.reg ? { dif: diferente(f, a), nasceu: dia(f.reg.data_emissao), ligacoes: ligacoes(f.reg) } : {}) }));
  e.outras = await outrasCopias(io).catch(err => curto(err));
  const ruins = e.vistas.filter(v => (v.existe ? v.dif : v.linhas));
  if (ruins.length) return fim(false, { motivo: ruins.map(v => `#${v.id}: ${v.dif || 'saiu, mas ficaram movimentos dele'}`).join(' | ') });
  if (passo === 'ver') return fim(true);
  // 2) uma por vez
  for (const a of faltam) {
    const id = a.id;
    if (prazo - Date.now() < RESERVA_MS) return fim(false, { falta: COPIAS.filter(x => !e.sairam.some(s => s.id === x.id)).map(x => x.id) });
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

export async function rodarTarifa({ passo, io, prazo, pegarTrava, soltarTrava }) {
  if (!['ver', 'apagar'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi feito' };
  try {
    const lido = await io.sb('ixc_pagar_testes?passo=eq.tarifa&select=estado');
    let e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (!e) { e = { sairam: [] }; await io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: 'tarifa', estado: e } }); }
    const salvar = () => io.sb('ixc_pagar_testes?passo=eq.tarifa', { method: 'PATCH', prefer: 'return=minimal', body: { estado: e, atualizado_em: new Date().toISOString() } });
    return await trabalhar(io, passo, e, salvar, prazo);
  } finally { await soltarTrava().catch(() => null); }
}
