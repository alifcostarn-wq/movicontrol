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

// só o cadastro (preço, unidade, produto novo): continua mesmo com o estoque do MoviOne em uso
export const copiarProdutosDoIxc = (io, { agora = new Date() } = {}) => copiar(io, 'produtos', 'ixc_produtos', linhaProduto, agora.toISOString());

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
// O IXC guarda o comodato no recurso cliente_contrato_comodato (o que a aba
// "Comodato" do contrato mostra), que filtra e ordena por "movimento_produtos.*".
// Cada linha é um empréstimo (tipo S) ou uma devolução (tipo E), com o
// patrimônio, o contrato e a situação: E = emprestado, D = devolvido, B = baixa
// (a linha da devolução). O patrimônio aponta só a nota de ENTRADA dele, por
// isso o caminho é este. Uma leitura traz todos os empréstimos com patrimônio;
// de cada um ficam só ids, data e situação (produto, MAC e série já estão na
// cópia do patrimônio). O cliente sai do contrato, pela cópia de contratos do
// MoviOne (clientes_contratos), no banco. Refeito a cada 30 min.
// ============================================================================
const COMODATO_RELER_MS = 30 * 60e3;
const erroCurto = err => String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 160);
export async function resolverComodatosIxc(io, { agora = new Date(), ate = Date.now() + 20e3 } = {}) {
  const [pats, feitos] = await Promise.all([
    io.sb('ixc_patrimonio?situacao=eq.4&select=id&limit=5000'),
    io.sb('ixc_patrimonio_comodato?select=patrimonio_id,status,lido_em&limit=5000'),
  ]);
  const ids = [...new Set((pats || []).map(x => idValido(x.id)).filter(Boolean))];
  const ja = new Map((feitos || []).map(x => [String(x.patrimonio_id), x]));
  const limite = agora.getTime() - COMODATO_RELER_MS;
  // falta quem não tem linha, quem veio do caminho antigo (status de antes) ou foi lido há mais de 30 min
  const faltam = ids.filter(id => { const f = ja.get(id); return !f || !['ok', 'sem_comodato'].includes(f.status) || !(Date.parse(f.lido_em) > limite); });
  const r = { pendentes: faltam.length, lidos: 0, emprestados: 0, ok: 0, sem_comodato: 0, erros: 0 };
  if (!faltam.length || Date.now() > ate) return r;
  let regs;
  try {
    const v = await io.ixcListar('cliente_contrato_comodato',
      { qtype: 'movimento_produtos.id_patrimonio', query: '0', oper: '>', sortname: 'movimento_produtos.id', sortorder: 'asc' },
      { paginas: 10, rp: 1000 });
    regs = (v && v.registros) || [];
  } catch (err) {
    // nada é gravado: a próxima rodada tenta de novo
    return { ...r, erros: faltam.length, erro: erroCurto(err) };
  }
  r.lidos = regs.length;
  // o empréstimo em aberto mais recente de cada patrimônio
  const emprestado = new Map();
  for (const c of regs) {
    const pid = idValido(c.id_patrimonio);
    if (!pid || String(c.tipo || '').toUpperCase() !== 'S' || String(c.status_comodato || '').toUpperCase() !== 'E') continue;
    const atual = emprestado.get(pid);
    if (!atual || Number(c.id) > Number(atual.id)) emprestado.set(pid, c);
  }
  r.emprestados = emprestado.size;
  const quando = agora.toISOString();
  const linhas = ids.map(id => {
    const c = emprestado.get(id);
    const contrato = c ? idValido(c.id_contrato) : null;
    const d = c ? String(c.data || '').slice(0, 10) : '';
    return { patrimonio_id: id, id_movimento: c ? idValido(c.id) : null, id_saida: null, id_cliente: null, id_contrato: contrato,
      data_saida: /^\d{4}-\d{2}-\d{2}$/.test(d) && d !== '0000-00-00' ? d : null,
      status: contrato ? 'ok' : 'sem_comodato', erro: null, lido_em: quando };
  });
  for (let i = 0; i < linhas.length; i += 500) {
    await io.sb('ixc_patrimonio_comodato?on_conflict=patrimonio_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: linhas.slice(i, i + 500) });
  }
  // patrimônio que voltou do comodato não fica com o dono antigo
  if (ids.length) await io.sb(`ixc_patrimonio_comodato?patrimonio_id=not.in.(${ids.join(',')})`, { method: 'DELETE', prefer: 'return=minimal' });
  r.ok = linhas.filter(l => l.status === 'ok').length;
  r.sem_comodato = linhas.length - r.ok;
  r.pendentes = 0;
  return r;
}
