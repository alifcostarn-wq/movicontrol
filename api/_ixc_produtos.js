// ============================================================================
// PRODUTO DE ESTOQUE NORMAL NO IXC, para cada item do MoviOne que vai em comodato
// ----------------------------------------------------------------------------
// Decisão do usuário (30/12/2026): nada de patrimônio no IXC. Lá a ONU fica como
// estoque normal, igual aos roteadores; número de série e de patrimônio são do
// MoviOne. Só que as ONUs e antenas já estavam lá com o tipo "Patrimônio", e o IXC:
//   · não deixa devolver pela integração produto desse tipo ("Alteração não permitida
//     para produtos do tipo PATRIMÔNIO");
//   · não deixa trocar o tipo de produto que já teve movimento ("Não é possível alterar
//     o tipo do produto! Existem movimentações relacionadas a ele!").
// Então cada item desses ganha no IXC um produto novo, de consumo, com o mesmo nome e
// " - COMODATO" no fim; o antigo fica para os comodatos antigos. Item que só existe no
// MoviOne ganha um com o nome dele. É criado uma vez só, na primeira vez que for usado,
// e o número fica em campo_estoque.ixc_produto_comodato.
//
// Antes de criar, procura pelo nome (e na volta de uma demora também): achou, só liga.
// O modelo é um roteador que a equipe cadastrou; do produto antigo vêm preço, unidade,
// grupo, NCM e classificação fiscal.
// ============================================================================
import { idValido } from './_ixc_espelho.js';
import { linhaProduto } from './_ixc_estoque.js';

export const SUFIXO = ' - COMODATO';
const MODELO = '188';                            // ROTEADOR INTELBRAS AC FAST: consumo, estoque normal
const texto = v => String(v ?? '').trim();
const numero = v => { const n = Number(texto(v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const decimalBr = v => String(Math.round(numero(v) * 1e4) / 1e4).replace('.', ',');
const recusa = (m, resposta) => Object.assign(new Error(m), { recusou: true, ...(resposta ? { resposta } : {}) });
export const eNormal = p => !!p && !['P', 'S'].includes(texto(p.tipo).toUpperCase());

/* Único endereço do IXC que este módulo usa para gravar: incluir produto. */
export const rotaProdutoPermitida = (metodo, caminho) => metodo === 'POST' && caminho === 'produtos';

const lista = async (io, qtype, query) => {
  const v = await io.ixcListar('produtos', { qtype, query: String(query), oper: '=', sortname: 'produtos.id', sortorder: 'asc' }, { paginas: 1, rp: 20 });
  return (v && v.registros) || [];
};
const porId = async (io, id) => (await lista(io, 'produtos.id', id)).find(p => String(p.id) === String(id)) || null;

export const nomeNormal = (item, antigo) => (antigo ? texto(antigo.descricao).slice(0, 180) + SUFIXO : texto(item.nome).replace(/\s+/g, ' ').toUpperCase().slice(0, 190));

/* O registro do modelo, só com o que é do item trocado. O que o IXC calcula vai vazio. */
export function corpoDoProduto(modelo, item, antigo) {
  const c = {};
  for (const [k, v] of Object.entries(modelo)) if (k !== 'id') c[k] = v == null || /^0000-00-00/.test(String(v)) ? '' : /^-?\d+\.\d+$/.test(String(v).trim()) ? decimalBr(v) : v;
  // aparelho: o valor que a equipe já usa no comodato; material: o custo do MoviOne (lá havia adaptador a R$ 180)
  const custo = numero(item.valor_unitario), doIxc = numero(antigo && antigo.preco_base), preco = (item.equipamento ? doIxc || custo : custo || doIxc) || 1;
  return { ...c, descricao: nomeNormal(item, antigo), tipo: 'O', ativo: 'S', controla_estoque: 'S', movimentacao: 'A', preco_base: decimalBr(preco),
    unidade: idValido(antigo && antigo.unidade) || (/^m(etro|t)?s?\b/i.test(texto(item.unidade)) ? '2' : '1'),
    id_sub_grupo: idValido(antigo && antigo.id_sub_grupo) || idValido(modelo.id_sub_grupo) || '4', id_class_fiscal: idValido(antigo && antigo.id_class_fiscal) || idValido(modelo.id_class_fiscal) || '1',
    ncm: texto(antigo && antigo.ncm), codigo: '', codigo_barras: '', descricao_alt: '', descricao_completa: '', id_categoria_patrimonio: '', qtde_max: '', qtde_min: '', margem_lucro: '0',
    saldo: '', valor: '', valor_custo: '', custo_medio: '', custo_medio_total: '', ultima_atualizacao: '' };
}

/* O produto normal deste item no IXC: o que já está ligado, um com o mesmo nome, ou um
   novo. `item`: { id, nome, unidade, valor_unitario, equipamento, ixc_produto_comodato,
   ixc_produto_id, sku }. Devolve { id, criado, nome }. */
export async function garantirProdutoNormal(io, item, { agora = new Date() } = {}) {
  if (!item) throw recusa('o item não existe mais no estoque do MoviOne');
  const ligar = async (p, criado) => {
    const em = agora.toISOString();
    await io.sb('ixc_produtos?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: [linhaProduto(p, em)] });
    await io.sb(`campo_estoque?id=eq.${Number(item.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { ixc_produto_comodato: String(p.id) } });
    return { id: String(p.id), criado, nome: texto(p.descricao) };
  };
  const ligado = idValido(item.ixc_produto_comodato), deOrigem = idValido(item.ixc_produto_id) || idValido((texto(item.sku).match(/^IXC-(\d+)$/) || [])[1]);
  for (const id of [ligado, deOrigem].filter(Boolean)) { const p = await porId(io, id); if (eNormal(p)) return id === ligado ? { id, criado: false, nome: texto(p.descricao) } : ligar(p, false); }
  const antigo = deOrigem ? await porId(io, deOrigem) : null, nome = nomeNormal(item, antigo);
  if (!nome) throw recusa('o item não tem nome');
  const achar = async () => (await lista(io, 'produtos.descricao', nome)).find(p => texto(p.descricao).toUpperCase() === nome.toUpperCase() && eNormal(p) && texto(p.ativo).toUpperCase() !== 'N') || null;
  const existe = await achar();
  if (existe) return ligar(existe, false);
  const modelo = await porId(io, MODELO);
  if (!modelo) throw recusa('o IXC não criou o produto: falta o modelo');
  const r = await io.ixcProdutoHttp('POST', 'produtos', corpoDoProduto(modelo, item, antigo));
  if (r.status >= 500 || (r.status < 400 && !r.d)) throw new Error(r.status >= 500 ? `IXC HTTP ${r.status}` : 'o IXC deu uma resposta que não dá para ler');
  const mensagem = texto(r.d && (r.d.message || r.d.mensagem)).replace(/<[^>]+>/g, ' ').slice(0, 200);
  if (r.status >= 400 || texto(r.d.type).toLowerCase() === 'error') throw recusa(`o IXC não criou o produto: ${mensagem || 'HTTP ' + r.status}`);
  const novo = idValido(r.d.id) ? await porId(io, r.d.id) : await achar();
  if (!novo) throw recusa('o IXC não criou o produto: respondeu que sim, mas ele não aparece');
  if (!eNormal(novo) || texto(novo.descricao).toUpperCase() !== nome.toUpperCase()) throw recusa(`o IXC criou o produto ${novo.id} diferente do pedido: confira o cadastro`, { produto: String(novo.id), tipo: texto(novo.tipo) });
  return ligar(novo, true);
}

export const lerItem = async (io, id) => {
  const e = ((await io.sb(`campo_estoque?id=eq.${Number(id)}&select=id,nome,categoria,unidade,valor_unitario,ixc_produto_id,ixc_produto_comodato,sku&limit=1`)) || [])[0] || null;
  return e && { ...e, equipamento: /onu|ont|roteador|router|antena|r[aá]dio|conversor|equipamento/i.test(`${e.nome} ${e.categoria}`) };
};

/* Criar antes da hora (acao 'produto_tipo', dados { peca_id }): o item já fica pronto. */
export async function processarProdutosNormais(io, { agora = new Date(), max = 6, ate = Infinity } = {}) {
  const fila = await io.sb(`ixc_acoes?status=eq.pendente&acao=eq.produto_tipo&select=id,dados,tentativas&order=id.asc&limit=${max}`) || [];
  const r = { feitas: 0, falhas: 0 };
  for (const a of fila) {
    if (Date.now() > ate - 9e3) break;
    const marcar = body => io.sb(`ixc_acoes?id=eq.${Number(a.id)}&status=eq.pendente`, { method: 'PATCH', prefer: 'return=minimal', body: { tentativas: (a.tentativas || 0) + 1, ...body } });
    try { const resposta = await garantirProdutoNormal(io, await lerItem(io, (a.dados || {}).peca_id), { agora }); await marcar({ status: 'feita', erro: null, resposta, feita_em: agora.toISOString() }); r.feitas++; }
    catch (err) { r.ultimo_erro = texto((err && err.message) || err).slice(0, 200); await marcar({ status: 'falhou', erro: r.ultimo_erro, ...(err.resposta ? { resposta: err.resposta } : {}) }); r.falhas++; }
  }
  return r;
}
