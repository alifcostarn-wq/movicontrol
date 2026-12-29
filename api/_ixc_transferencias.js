// ============================================================================
// TRANSFERÊNCIAS ENTRE BANCOS: IXC → MoviOne (só leitura do IXC)
// ----------------------------------------------------------------------------
// No razão do IXC cada transferência são duas linhas com o mesmo número
// (id_fn_tranferencia_caixa): o crédito na conta de onde saiu e o débito na que
// recebeu. Uma consulta traz as mais novas; o banco (infra/ixc-transferencias.sql)
// compara, grava só o que mudou e deixa as movimentações do MoviOne iguais.
// Vão só número, dia, valor e as duas contas: o histórico fica no IXC.
// ============================================================================
import { idValido, ixcData, numIxc } from './_ixc_espelho.js';

export const LINHAS = 300;                      // as 150 transferências mais novas (uns 2 meses)
const idNum = v => { const s = idValido(v); return s ? Number(s) : null; };
const dinheiro = v => Math.round(numIxc(v) * 100) / 100;

/* Junta as duas pontas. Fica de fora a que veio pela metade (a outra linha ficou
   além do que foi lido) e a que não fecha: valores diferentes ou a mesma conta. */
export function juntarTransferencias(regs) {
  const m = new Map();
  for (const r of regs || []) {
    const id = idNum(r && r.id_fn_tranferencia_caixa), conta = idNum(r && r.id_conta), dia = ixcData(r && r.data), saiu = dinheiro(r && r.credito), entrou = dinheiro(r && r.debito);
    if (!id || !conta || !dia || !(saiu > 0) === !(entrou > 0)) continue;
    const t = m.get(id) || { id, pontas: 0 }; t.pontas++;
    if (saiu > 0) Object.assign(t, { dia, valor: saiu, de: conta }); else Object.assign(t, { entrou, para: conta });
    m.set(id, t);
  }
  const boas = [], fora = [];
  for (const t of m.values()) (t.pontas === 2 && t.de && t.para && t.de !== t.para && t.valor === t.entrou ? boas : fora).push(t);
  return { transferencias: boas.map(({ id, dia, valor, de, para }) => ({ id, dia, valor, de, para })), fora: fora.map(t => t.id) };
}
const pedir = (io, filtro, rp) => io.ixcListar('fn_movim_finan', { ...filtro, sortname: 'fn_movim_finan.id', sortorder: 'desc' }, { paginas: 1, rp });

/* Uma leitura. `io` = { ixcListar, sbRpc }. Volta só contagens. */
export async function sincronizarTransferencias(io, { ate = Date.now() + 15e3 } = {}) {
  const v = await pedir(io, { qtype: 'fn_movim_finan.id_fn_tranferencia_caixa', query: '0', oper: '>' }, LINHAS);
  const regs = (v && v.registros) || [];
  if (!regs.length) return { ok: false, erro: 'o IXC não devolveu nenhuma transferência' };
  const { transferencias, fora } = juntarTransferencias(regs);
  const inteira = regs.length >= (v.total || 0);
  const gravar = p => io.sbRpc('ixc_transferencias_gravar', { p });
  const g = (await gravar({ transferencias, desde_id: inteira ? null : idNum(regs.at(-1).id_fn_tranferencia_caixa) })) || {};
  // a que devia ter vindo e não veio só sai depois de procurada pelo número no IXC
  const removidas = [];
  for (const id of g.faltam || []) {
    if (Date.now() > ate - 5e3) break;
    const x = await pedir(io, { qtype: 'fn_movim_finan.id_fn_tranferencia_caixa', query: String(id), oper: '=' }, 10);
    if (x && Array.isArray(x.registros) && !x.registros.length && !Number(x.total)) removidas.push(id);
  }
  const apagadas = removidas.length ? ((await gravar({ removidas })) || {}).apagadas || 0 : 0;
  const l = (await io.sbRpc('ixc_transferencias_lancar', {})) || {};
  return { ok: true, lidas: transferencias.length, ...(fora.length ? { incompletas: fora.length } : {}), no_ixc: { novas: g.novas || 0, mudadas: g.mudadas || 0, apagadas }, ...l };
}
