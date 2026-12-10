// ============================================================================
// CONTAS A PAGAR: MoviOne → IXC · Etapa 1 (espelho e vínculo, só leitura)
// ----------------------------------------------------------------------------
// O controle do contas a pagar fica no MoviOne e o IXC passa a receber os
// títulos e as baixas (Etapa 2). Aqui o servidor só LÊ o IXC:
//  * os títulos a pagar (fn_apagar) com vencimento desde pagar_desde, gravados
//    em ixc_apagar só quando mudam (hash) — o IXC não tem "última alteração"
//    no fn_apagar, então a leitura é do período inteiro;
//  * de 6 em 6 horas, os nomes que o IXC usa: fornecedor, conta contábil
//    (planejamento analítico, só dos grupos que o pagar usa), grupos e contas
//    de pagamento;
//  * no fim, o banco vincula os títulos que já estão nos dois sistemas
//    (ixc_pagar_conciliar, em infra/ixc-pagar.sql).
// Não vêm do IXC: chave PIX, código de barras, dado bancário, CPF/CNPJ,
// contato, endereço e data de nascimento do fornecedor, e os campos de
// integração das contas (há chave de API guardada lá).
// ============================================================================
import crypto from 'crypto';
import { idValido, ixcData, numIxc } from './_ixc_espelho.js';

export const PAGINAS_PAGAR = 5;                 // até 5 mil títulos no período
export const APOIO_PAGAR_CADA_MS = 6 * 3600e3;

const txt = (v, max) => { const s = v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const letra = v => { const s = txt(v, 1); return s ? s.toUpperCase() : null; };
const idNum = v => { const s = idValido(v); return s ? Number(s) : null; };
const dinheiro = v => Math.round(numIxc(v) * 100) / 100;

// título do IXC → linha de ixc_apagar (o hash cobre só o que vem do IXC)
export function linhaTituloPagar(r) {
  const linha = {
    id: idNum(r.id),
    status: letra(r.status),
    valor: dinheiro(r.valor),
    valor_aberto: dinheiro(r.valor_aberto),
    valor_pago: dinheiro(r.valor_pago),
    valor_total_pago: dinheiro(r.valor_total_pago),
    valor_cancelado: dinheiro(r.valor_cancelado),
    data_emissao: ixcData(r.data_emissao),
    data_vencimento: ixcData(r.data_vencimento),
    data_pagamento: ixcData(r.data_pagamento),
    data_cancelamento: ixcData(r.data_cancelamento),
    ixc_fornecedor_id: idNum(r.id_fornecedor),
    ixc_conta_id: idNum(r.id_conta),
    ixc_contas_id: idNum(r.id_contas),
    tipo_pagamento: txt(r.tipo_pagamento, 30),
    liberado: letra(r.liberado),
    previsao: letra(r.previsao),
    filial_id: idNum(r.filial_id),
    obs: txt(r.obs, 300),
  };
  linha.hash = crypto.createHash('sha1').update(JSON.stringify(linha)).digest('hex').slice(0, 24);
  return linha;
}

export const linhaFornecedorPagar = (r, lidoEm) => ({
  id: idNum(r.id), razao: txt(r.razao, 120), fantasia: txt(r.fantasia, 120), ativo: letra(r.ativo),
  tipo_pessoa: letra(r.tipo_pessoa), ixc_conta_id: idNum(r.id_conta), lido_em: lidoEm,
});
// id_planejamento = a conta do razão desta conta de pagamento (vai no id_conta da baixa)
export const linhaContaPagamento = (r, lidoEm) => ({
  id: idNum(r.id), descricao: txt(r.conta, 80), tipo_conta: txt(r.tipo_conta, 10), ativo: letra(r.ativo),
  id_planejamento: idNum(r.id_planejamento), lido_em: lidoEm,
});

/* Contas contábeis: o planejamento analítico do IXC tem milhares de contas
   (no modo contábil há conta para cada cliente). Ficam só as dos grupos que
   o pagar usa (o grupo da conta de algum título ou de algum fornecedor) e,
   de grupo grande demais (o de clientes, por exemplo), só as usadas. */
export const MAX_CONTAS_GRUPO = 300;
export function contasContabeisDoPagar(analiticas, grupos, titulos, fornecedores, lidoEm) {
  const usadas = new Set([...titulos.map(t => t.ixc_conta_id), ...fornecedores.map(f => f.ixc_conta_id)].filter(Boolean).map(String));
  const tamanho = new Map();
  for (const a of analiticas) tamanho.set(String(a.id_planejamento), (tamanho.get(String(a.id_planejamento)) || 0) + 1);
  const gruposUsados = new Set(analiticas.filter(a => usadas.has(String(a.id))).map(a => String(a.id_planejamento))
    .filter(g => (tamanho.get(g) || 0) <= MAX_CONTAS_GRUPO));
  const porGrupo = new Map(grupos.map(g => [String(g.id), g]));
  return analiticas
    .filter(a => idValido(a && a.id) && (gruposUsados.has(String(a.id_planejamento)) || usadas.has(String(a.id))))
    .map(a => {
      const g = porGrupo.get(String(a.id_planejamento)) || {};
      return { id: idNum(a.id), descricao: txt(a.planejamento_analitico, 120), ixc_grupo_id: idNum(a.id_planejamento),
        grupo: txt(g.planejamento, 120), grupo_codigo: txt(g.cod_planejamento, 30), tipo: txt(a.tipo, 10), ativo: letra(a.ativo), lido_em: lidoEm };
    });
}

async function gravarEmLotes(io, tabela, linhas) {
  for (let i = 0; i < linhas.length; i += 500) {
    await io.sb(`${tabela}?on_conflict=id`, { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: linhas.slice(i, i + 500) });
  }
}

const listarTudo = (io, tabela, paginas) => io.ixcListar(tabela, { qtype: `${tabela}.id`, query: '0', oper: '>', sortorder: 'asc' }, { paginas, rp: 1000 });

// nomes que o IXC usa (fornecedor, conta contábil, grupo, conta de pagamento)
export async function copiarApoioPagar(io, { titulos, lidoEm }) {
  const [forn, analit, grupos, contas] = await Promise.all([
    listarTudo(io, 'fornecedor', 3), listarTudo(io, 'planejamento_analitico', 10),
    listarTudo(io, 'planejamento', 1), listarTudo(io, 'contas', 1),
  ]);
  const fornecedores = (forn.registros || []).filter(f => idValido(f && f.id)).map(f => linhaFornecedorPagar(f, lidoEm));
  const contasContabeis = contasContabeisDoPagar(analit.registros || [], grupos.registros || [], titulos, fornecedores, lidoEm);
  const contasPag = (contas.registros || []).filter(c => idValido(c && c.id)).map(c => linhaContaPagamento(c, lidoEm));
  await gravarEmLotes(io, 'ixc_fornecedores', fornecedores);
  await gravarEmLotes(io, 'ixc_plano_contas', contasContabeis);
  await gravarEmLotes(io, 'ixc_contas_bancarias', contasPag);
  return { ok: true, fornecedores: fornecedores.length, contas_contabeis: contasContabeis.length,
    contas_contabeis_no_ixc: analit.total || 0, contas_pagamento: contasPag.length };
}

/* Lê o pagar do IXC desde `desde`, grava o que mudou, marca o que sumiu (só
   com leitura completa) e pede ao banco a conciliação com o MoviOne. */
export async function sincronizarPagar(io, { desde = '2026-01-01', agora = new Date(), apoioEm = null } = {}) {
  const ini = Date.now();
  const lidoEm = agora.toISOString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(desde))) throw new Error('data inicial do contas a pagar inválida');
  const v = await io.ixcListar('fn_apagar', { qtype: 'fn_apagar.data_vencimento', query: desde, oper: '>=', sortname: 'fn_apagar.id', sortorder: 'asc' },
    { paginas: PAGINAS_PAGAR, rp: 1000 });
  const regs = (v && v.registros) || [];
  const vistos = new Set(), linhas = [];
  for (const r of regs) {
    if (!idValido(r && r.id)) continue;
    const l = linhaTituloPagar(r);
    if (!l.data_vencimento || l.data_vencimento < desde || vistos.has(l.id)) continue;   // IXC que ignorou o filtro
    vistos.add(l.id);
    linhas.push(l);
  }
  const completo = !!v && regs.length >= (v.total || 0);

  // só o novo ou mudado vai para o banco
  const atuais = await io.sbTudo(`ixc_apagar?select=id,hash,removido_no_ixc&data_vencimento=gte.${desde}&order=id.asc`);
  const porId = new Map((atuais || []).map(a => [Number(a.id), a]));
  const mudar = linhas.filter(l => { const a = porId.get(l.id); return !a || a.hash !== l.hash || a.removido_no_ixc; })
    .map(l => ({ ...l, removido_no_ixc: false, lido_em: lidoEm, atualizado_em: lidoEm }));
  await gravarEmLotes(io, 'ixc_apagar', mudar);
  const novos = mudar.filter(l => !porId.has(l.id)).length;

  // sumiu da leitura completa (apagado no IXC, ou o vencimento foi para antes de "desde"): marca, não apaga
  const sumiram = completo ? (atuais || []).filter(a => !a.removido_no_ixc && !vistos.has(Number(a.id))).map(a => Number(a.id)) : [];
  for (let i = 0; i < sumiram.length; i += 200) {
    await io.sb(`ixc_apagar?id=in.(${sumiram.slice(i, i + 200).join(',')})`, { method: 'PATCH', prefer: 'return=minimal',
      body: { removido_no_ixc: true, atualizado_em: lidoEm } });
  }
  const res = { ok: true, em: lidoEm, desde, total: v ? v.total || 0 : 0, lidos: linhas.length, completo,
    novos, alterados: mudar.length - novos, removidos: sumiram.length };

  // nomes do IXC: de 6 em 6 horas (e na primeira vez)
  if (!apoioEm || agora.getTime() - Date.parse(apoioEm) > APOIO_PAGAR_CADA_MS) {
    try { res.apoio = await copiarApoioPagar(io, { titulos: linhas, lidoEm }); res.apoio_em = lidoEm; }
    catch (err) { res.apoio = { ok: false, erro: String(err.message || err).slice(0, 200) }; }
  }
  res.conciliacao = await io.sbRpc('ixc_pagar_conciliar', {});
  res.ms = Date.now() - ini;
  return res;
}
