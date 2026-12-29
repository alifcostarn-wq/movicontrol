// ============================================================================
// A TRANSFERÊNCIA DE 24/12 NO IXC (temporário: sai do sistema depois)
// ----------------------------------------------------------------------------
// Pedido do administrador em 29/12/2026. A 2734 (Lytex → Itaú) foi digitada no IXC com
// R$ 87,57, o valor do boleto; a Lytex já tinha descontado R$ 1,35 de tarifa e o que
// chegou ao Itaú foram R$ 86,22, como está no MoviOne.
// No IXC a transferência é um lançamento contábil de duas linhas: a saída da Lytex (a
// principal, 235402) e a entrada no Itaú (235403, aba "Lançamentos a débito", que é por
// onde a tela do IXC corrige). Só estas duas linhas podem mudar, e só entre estes dois
// valores: nenhum número vem do pedido.
//  * ver       lê tudo e confere. Não grava nada no IXC.
//  * corrigir  muda a entrada no Itaú e relê; se a saída da Lytex não acompanhar sozinha,
//              muda também e relê. Se não ficar tudo certo, volta ao que era.
//  * desfazer  põe de novo os R$ 87,57 nas duas linhas.
// Quem diz que mudou é a releitura, não a resposta do IXC. O andamento fica em
// ixc_pagar_testes (passo "transferencia"), sem o texto do histórico.
// ============================================================================
import { createHash } from 'node:crypto';
import { msgIxc } from './_ixc_pagar_envio.js';
import { dataParaGravar, camposDiferentes } from './_ixc_localizacao.js';

export const TRANSF = '2734', DIA = '2026-12-24', ERRADO = 87.57, CERTO = 86.22;
export const SAIDA = { id: '235402', conta: '2643', campo: 'credito', outro: 'debito', tipo: 'M' };     // Lytex
export const ENTRADA = { id: '235403', conta: '2465', campo: 'debito', outro: 'credito', tipo: 'D' };   // Itaú
// por onde cada linha pode ser gravada, na ordem de tentar. A entrada vai só pela aba dela; o formulário do
// lançamento, que tem todos os campos, só entra para voltar ao que era
export const ROTAS = { [ENTRADA.id]: ['fn_movim_finan_debito', 'fn_movim_finan'], [SAIDA.id]: ['fn_movim_finan', 'fn_movim_finan_credito'] };
const RESERVA_MS = 14e3;                 // o tempo que cada gravação precisa ter pela frente (ela e a volta)
const n = v => Math.round((Number(String(v ?? '0').replace(',', '.')) || 0) * 100) / 100;
const curto = v => String((v && v.message) || v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
const marca = v => createHash('sha256').update(String(v ?? '')).digest('hex').slice(0, 12);
// o que pode mudar numa linha: o valor e quem/quando atualizou
const MUDAM = new Set(['debito', 'credito', 'ultima_atualizacao', 'atualizado_por']);

async function buscar(io, tabela, qtype, query) {
  const v = await io.ixcListar(tabela, { qtype, query: String(query), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: 1, rp: 20 });
  if (!v) throw new Error('o IXC não respondeu à leitura');
  return v.registros || [];
}
/* As linhas da transferência, achadas pelos dois lados: pelo número dela e pelo lançamento. */
async function fotografar(io) {
  const [pelaTransf, peloLanc] = await Promise.all([buscar(io, 'fn_movim_finan', 'fn_movim_finan.id_fn_tranferencia_caixa', TRANSF), buscar(io, 'fn_movim_finan', 'fn_movim_finan.id_movim_finan', SAIDA.id)]);
  const de = id => pelaTransf.find(r => String(r.id) === id) || peloLanc.find(r => String(r.id) === id) || null;
  return { saida: de(SAIDA.id), entrada: de(ENTRADA.id), ids: [pelaTransf, peloLanc].map(l => l.map(r => String(r.id)).sort().join('+')) };
}
const resumo = f => ({ saida: f.saida && n(f.saida.credito), entrada: f.entrada && n(f.entrada.debito) });

/* Tudo como tem de estar com estes valores? Volta o que está diferente (null: tudo certo). */
export function diferente(foto, saida, entrada, antes) {
  const dif = [], todas = [SAIDA.id, ENTRADA.id].sort().join('+');
  if (foto.ids.some(x => x !== todas)) dif.push(`linhas da transferência: ${foto.ids.join(' / ') || 'nenhuma'}`);
  for (const [nome, l, r, valor] of [['a saída da Lytex', SAIDA, foto.saida, saida], ['a entrada no Itaú', ENTRADA, foto.entrada, entrada]]) {
    if (!r) { dif.push(`${nome} não está no IXC`); continue; }
    if (n(r[l.campo]) !== valor) dif.push(`${nome} está com ${n(r[l.campo])}`);
    if (n(r[l.outro]) !== 0) dif.push(`${nome} tem valor dos dois lados`);
    if (String(r.id_conta) !== l.conta) dif.push(`${nome} está em outra conta`);
    if (String(r.data || '').slice(0, 10) !== DIA) dif.push(`${nome} está com outra data`);
    if (String(r.tipo_lanc || '').trim().toUpperCase() !== l.tipo || String(r.id_movim_finan) !== SAIDA.id || String(r.id_fn_tranferencia_caixa) !== TRANSF) dif.push(`${nome} mudou de lançamento`);
    const outros = antes ? camposDiferentes(antes[l.id], r).filter(k => !MUDAM.has(k)) : [];
    if (outros.length) dif.push(`${nome} mudou também em ${outros.slice(0, 6).join(', ')}`);
  }
  return dif.join('; ') || null;
}

/* Uma gravação: a linha inteira como estava antes de mexer (datas em dd/mm/aaaa, senão o IXC grava vazio), só com o valor trocado. */
async function gravar(io, l, rota, valor, antes, e) {
  const regs = await buscar(io, rota, 'fn_movim_finan.id', l.id), atual = regs.find(r => String(r.id) === l.id);
  if (!atual) { e.gravacoes.push({ linha: l.id, rota, valor, mensagem: 'a linha não apareceu neste formulário: nada foi mandado' }); return; }
  const corpo = Object.fromEntries(Object.keys(atual).map(k => { const v = k in antes ? antes[k] : atual[k]; return [k, v == null ? '' : dataParaGravar(v)]; }));
  corpo.data = dataParaGravar(DIA); corpo[l.campo] = valor.toFixed(2);
  let r; try { r = await io.ixcPagarHttp('PUT', `${rota}/${l.id}`, corpo); } catch (err) { r = { status: 0, d: null, txt: curto(err) }; }
  e.gravacoes.push({ linha: l.id, rota, valor, http: r.status || null, tipo: (r.d && r.d.type) || null, mensagem: curto(msgIxc(r) || r.txt) });
}

async function trabalhar(io, passo, e, salvar, prazo) {
  const fim = async (ok, extra = {}) => { Object.assign(e, extra); await salvar(); return { ok, passo, ...e }; };
  delete e.motivo; delete e.falta;
  const f0 = await fotografar(io), antes = { [SAIDA.id]: f0.saida, [ENTRADA.id]: f0.entrada };
  e.visto = resumo(f0);
  const de = passo === 'desfazer' ? CERTO : ERRADO, para = passo === 'desfazer' ? ERRADO : CERTO;
  if (!diferente(f0, para, para)) { delete e.em_andamento; return fim(true, { fim: passo === 'desfazer' ? 'desfeito' : 'completo', nada_a_fazer: true }); }
  // 1) só mexe se estiver tudo como deve estar antes, ou se foi este passo que parou no meio
  const meio = e.em_andamento && [ERRADO, CERTO].includes(e.visto.saida) && [ERRADO, CERTO].includes(e.visto.entrada);
  const d0 = meio ? diferente(f0, e.visto.saida, e.visto.entrada) : diferente(f0, de, de);
  if (d0) return fim(false, { motivo: d0 });
  e.antes = { saida: marca(f0.saida.historico), entrada: marca(f0.entrada.historico), valor: de };
  if (passo === 'ver') return fim(true);
  if (prazo - Date.now() < 2 * RESERVA_MS) return fim(false, { falta: 'tempo' });
  e.em_andamento = `${de} → ${para}`; await salvar();

  // põe este valor nas duas linhas e volta null (certo) ou o que ficou diferente
  const levar = async (valor, volta) => {
    const certa = (l, r) => r && n(r[l.campo]) === valor && !camposDiferentes(antes[l.id], r).some(k => !MUDAM.has(k));
    for (const l of [ENTRADA, SAIDA]) {
      const da = f => (l === SAIDA ? f.saida : f.entrada);
      let ok = certa(l, da(await fotografar(io)));               // a principal pode já ter acompanhado sozinha
      for (const rota of l === ENTRADA && !volta ? ROTAS[l.id].slice(0, 1) : ROTAS[l.id]) {
        if (ok || prazo - Date.now() < 5e3) break;
        await gravar(io, l, rota, valor, antes[l.id], e); await salvar();
        ok = certa(l, da(await fotografar(io)));
      }
      if (!ok && !volta) break;                                  // a primeira não mudou: não encosta na outra
    }
    const f = await fotografar(io); e.visto = resumo(f);
    return diferente(f, valor, valor, antes);
  };
  let falta; try { falta = await levar(para, false); } catch (err) { falta = `não deu para reler (${curto(err)})`; }
  if (!falta) { delete e.em_andamento; return fim(true, { fim: passo === 'desfazer' ? 'desfeito' : 'completo' }); }
  // 2) não ficou certo: volta ao que era
  let sobra; try { sobra = await levar(de, true); } catch (err) { sobra = `não deu para reler (${curto(err)})`; }
  if (!sobra) delete e.em_andamento;
  return fim(false, { motivo: falta, voltou: !sobra, ...(sobra ? { confira_no_ixc: sobra } : {}) });
}

export async function rodarTransf({ passo, io, prazo, pegarTrava, soltarTrava }) {
  if (!['ver', 'corrigir', 'desfazer'].includes(passo)) return { ok: false, erro: 'passo inválido' };
  if (!(await pegarTrava())) return { ok: false, erro: 'há uma leitura ou um envio do contas a pagar em andamento: nada foi feito' };
  try {
    const lido = await io.sb('ixc_pagar_testes?passo=eq.transferencia&select=estado');
    let e = (Array.isArray(lido) && lido[0] && lido[0].estado) || null;
    if (!e) { e = { gravacoes: [] }; await io.sb('ixc_pagar_testes', { method: 'POST', prefer: 'return=minimal', body: { passo: 'transferencia', estado: e } }); }
    delete e.nada_a_fazer; delete e.voltou; delete e.confira_no_ixc;
    const salvar = () => io.sb('ixc_pagar_testes?passo=eq.transferencia', { method: 'PATCH', prefer: 'return=minimal', body: { estado: e, atualizado_em: new Date().toISOString() } });
    return await trabalhar(io, passo, e, salvar, prazo);
  } finally { await soltarTrava().catch(() => null); }
}
