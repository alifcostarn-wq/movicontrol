// ============================================================================
// ESTOQUE DO IXC → cópia no banco (produtos, saldo por almoxarifado, patrimônio)
// ----------------------------------------------------------------------------
// Primeira parte da integração do estoque: o que o IXC tem, só leitura.
//   · ixc_produtos          — cadastro (produtos, serviços e planos; `tipo` separa)
//   · ixc_estoque_saldos    — saldo de cada produto em cada almoxarifado
//                             (estoque_produtos_almox_filial: já traz o nome do
//                             almoxarifado, que a API não lista em separado)
//   · ixc_patrimonio        — itens com número de série (ONU, roteador...) e onde estão
// Nada é gravado no IXC por aqui.
// ============================================================================
import { idValido, numIxc } from './_ixc_espelho.js';

const texto = v => String(v ?? '').trim();
const numero = v => { const n = numIxc(v); return n == null || !Number.isFinite(Number(n)) ? null : Number(n); };

export const linhaProduto = (p, em) => ({ id: String(p.id), descricao: texto(p.descricao).slice(0, 200) || null, tipo: texto(p.tipo).slice(0, 4) || null, ativo: texto(p.ativo).toUpperCase() !== 'N',
  controla_estoque: texto(p.controla_estoque).toUpperCase() === 'S', unidade: texto(p.unidade).slice(0, 10) || null, id_sub_grupo: idValido(p.id_sub_grupo),
  saldo: numero(p.saldo), qtde_min: numero(p.qtde_min), custo_medio: numero(p.custo_medio), valor_custo: numero(p.valor_custo), preco_base: numero(p.preco_base), lido_em: em });
export const linhaSaldo = (s, em) => ({ id: String(s.id), id_produto: idValido(s.id_produto), id_almox: idValido(s.id_almox), almox_nome: texto(s.almox_descricao).slice(0, 120) || null,
  almox_ativo: texto(s.almox_ativo).toUpperCase() !== 'N', saldo: numero(s.saldo) ?? 0, lido_em: em });
export const linhaPatrimonio = (p, em) => ({ id: String(p.id), id_produto: idValido(p.id_produto), descricao: texto(p.descricao).slice(0, 200) || null, serial: texto(p.serial).slice(0, 60) || null,
  situacao: texto(p.situacao).slice(0, 4) || null, estado: texto(p.estado).slice(0, 4) || null, id_almox: idValido(p.id_almoxarifado),
  aguardando_instalacao: texto(p.aguardando_instalacao).toUpperCase() === 'S', em_laboratorio: texto(p.em_laboratorio).toUpperCase() === 'S',
  id_movimento_produto: idValido(p.id_movimento_produto), lido_em: em });

async function copiar(io, tabelaIxc, tabela, linha, em, paginas = 6) {
  const v = await io.ixcListar(tabelaIxc, { qtype: `${tabelaIxc}.id`, query: '0', oper: '>', sortorder: 'asc' }, { paginas, rp: 1000 });
  const regs = ((v && v.registros) || []).filter(r => idValido(r && r.id));
  const linhas = regs.map(r => linha(r, em));
  for (let i = 0; i < linhas.length; i += 500) {
    await io.sb(`${tabela}?on_conflict=id`, { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: linhas.slice(i, i + 500) });
  }
  const completo = !!v && regs.length >= (v.total || 0);
  if (completo) await io.sb(`${tabela}?lido_em=lt.${encodeURIComponent(em)}`, { method: 'DELETE', prefer: 'return=minimal' });
  return { lidos: linhas.length, completo };
}

export async function copiarEstoqueDoIxc(io, { agora = new Date() } = {}) {
  const em = agora.toISOString(), ini = Date.now(), r = { ok: true, em };
  for (const [ixc, tab, fn] of [['produtos', 'ixc_produtos', linhaProduto], ['estoque_produtos_almox_filial', 'ixc_estoque_saldos', linhaSaldo], ['patrimonio', 'ixc_patrimonio', linhaPatrimonio]]) {
    try { r[tab] = await copiar(io, ixc, tab, fn, em); }
    catch (err) { r[tab] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; r.ok = false; }
  }
  r.ms = Date.now() - ini;
  return r;
}

// ============================================================================
// DE QUEM É CADA COMODATO NO IXC (para a carga do estoque no MoviOne)
// ----------------------------------------------------------------------------
// O IXC não expõe o comodato como recurso da API: para ele, comodato é uma
// SAÍDA de estoque presa ao contrato. O caminho é o patrimônio em comodato
// (situação 4) → o movimento que o levou (id_movimento_produto) → a saída
// desse movimento (vd_saida) → cliente e contrato. Da saída só ficam os ids e
// a data: o resto do registro (nome, endereço, documento) nunca é guardado.
// Poucos por rodada, até acabar; patrimônio que mudou de movimento é relido.
// ============================================================================
export async function resolverComodatosIxc(io, { agora = new Date(), max = 12, ate = Date.now() + 20e3 } = {}) {
  const [pats, feitos] = await Promise.all([
    io.sb('ixc_patrimonio?situacao=eq.4&select=id,id_movimento_produto&limit=5000'),
    io.sb('ixc_patrimonio_comodato?select=patrimonio_id,id_movimento&limit=5000'),
  ]);
  const ja = new Map((feitos || []).map(x => [String(x.patrimonio_id), String(x.id_movimento || '')]));
  const pend = (pats || []).filter(x => ja.get(String(x.id)) !== String(x.id_movimento_produto || ''));
  const r = { pendentes: pend.length, lidos: 0, ok: 0, sem_saida: 0, sem_movimento: 0, erros: 0 };
  for (const x of pend.slice(0, max)) {
    if (Date.now() > ate) break;
    const linha = { patrimonio_id: String(x.id), id_movimento: idValido(x.id_movimento_produto), id_saida: null, id_cliente: null,
      id_contrato: null, data_saida: null, status: 'sem_movimento', erro: null, lido_em: agora.toISOString() };
    try {
      if (linha.id_movimento) {
        const mv = await io.ixcListar('movimento_produtos', { qtype: 'movimento_produtos.id', query: linha.id_movimento, oper: '=' }, { paginas: 1, rp: 1 });
        const m = ((mv && mv.registros) || [])[0];
        if (m) {
          linha.id_saida = idValido(m.id_saida);
          linha.status = 'sem_saida';
          if (linha.id_saida) {
            const sd = await io.ixcListar('vd_saida', { qtype: 'vd_saida.id', query: linha.id_saida, oper: '=' }, { paginas: 1, rp: 1 });
            const v = ((sd && sd.registros) || [])[0];
            if (v) {
              linha.id_cliente = idValido(v.id_cliente);
              linha.id_contrato = idValido(v.id_contrato);
              const d = String(v.data_saida || v.data_emissao || '').slice(0, 10);
              linha.data_saida = /^\d{4}-\d{2}-\d{2}$/.test(d) && d !== '0000-00-00' ? d : null;
              linha.status = linha.id_cliente ? 'ok' : 'sem_saida';
            }
          }
        }
      }
    } catch (err) {
      linha.status = 'erro';
      linha.erro = String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 160);
    }
    await io.sb('ixc_patrimonio_comodato?on_conflict=patrimonio_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: [linha] });
    r.lidos++;
    if (linha.status === 'ok') r.ok++; else if (linha.status === 'sem_saida') r.sem_saida++; else if (linha.status === 'sem_movimento') r.sem_movimento++; else r.erros++;
  }
  r.pendentes -= r.lidos;
  return r;
}
