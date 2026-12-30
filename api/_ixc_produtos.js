// ============================================================================
// TIPO DO PRODUTO NO IXC: "Patrimônio" → "Consumo" (estoque normal)
// ----------------------------------------------------------------------------
// Decisão do usuário (30/12/2026): nada de patrimônio no IXC. Lá a ONU fica como
// estoque normal, igual aos roteadores, e número de série e de patrimônio são do
// MoviOne. Com o produto de tipo P o IXC exige o patrimônio no comodato e não
// deixa devolver pela integração; de tipo O (consumo), entra e volta como a bucha.
//
// Só muda o campo `tipo`. A edição do IXC pede o registro inteiro: ele é lido,
// devolvido como veio (datas dd/mm/aaaa, decimais com vírgula) e relido; se mais
// algum campo mudar, isso aparece no resultado. A fila é a ixc_acoes, com a acao
// 'produto_tipo' e dados { produto, de, para, previa? }; o registro de antes fica
// guardado na resposta, para dar para voltar.
// ============================================================================
import { idValido } from './_ixc_espelho.js';
import { dataParaGravar } from './_ixc_localizacao.js';

const TIPOS = new Set(['P', 'O', 'C']);
const texto = v => String(v ?? '').trim();
const DECIMAL = /^-?\d+\.\d+$/;
// "130.000000000" → "130" e "0.500000000" → "0,5": com ponto o IXC pode ler milhar
const decimalBr = v => String(Math.round(Number(v) * 1e6) / 1e6).replace('.', ',');
// o que o IXC calcula sozinho ou muda a cada gravação
const NAO_COMPARA = new Set(['ultima_atualizacao']);
const igual = (a, b) => { const x = texto(a), y = texto(b); if (x === y) return true; const vazio = s => !s || /^0000-00-00/.test(s); if (vazio(x) && vazio(y)) return true; return /^-?\d+(\.\d+)?$/.test(x) && /^-?\d+(\.\d+)?$/.test(y) && Number(x) === Number(y); };
const recusa = (m, resposta) => Object.assign(new Error(m), { recusou: true, ...(resposta ? { resposta } : {}) });

/* Único endereço do IXC que este módulo usa para gravar. */
export const rotaProdutoPermitida = (metodo, caminho) => metodo === 'PUT' && /^produtos\/[1-9]\d{0,9}$/.test(String(caminho || ''));

export const corpoDoProduto = (antes, para) => {
  const c = {};
  for (const [k, v] of Object.entries(antes)) if (k !== 'id') c[k] = typeof v === 'string' && DECIMAL.test(v.trim()) ? decimalBr(v) : dataParaGravar(v == null ? '' : v);
  return { ...c, tipo: para };
};
export const camposQueMudaram = (antes, depois) => [...new Set([...Object.keys(antes), ...Object.keys(depois)])].filter(k => !NAO_COMPARA.has(k) && !igual(antes[k], depois[k]));

const ler = async (io, id) => {
  const v = await io.ixcListar('produtos', { qtype: 'produtos.id', query: String(id), oper: '=', sortname: 'produtos.id', sortorder: 'desc' }, { paginas: 1, rp: 5 });
  return ((v && v.registros) || []).find(x => String(x.id) === String(id)) || null;
};

export async function mudarTipoDoProduto(io, { produto, de, para, previa = false }) {
  const id = idValido(produto);
  if (!id || !TIPOS.has(de) || !TIPOS.has(para)) throw recusa('pedido inválido');
  const antes = await ler(io, id);
  if (!antes) throw recusa('o produto não existe no IXC');
  if (texto(antes.tipo) === para) return { ja_estava: true, tipo: para };
  if (texto(antes.tipo) !== de) throw recusa(`no IXC o produto está como ${texto(antes.tipo) || '(vazio)'}, e não ${de}`);
  const corpo = corpoDoProduto(antes, para);
  if (previa) return { previa: true, antes, convertidos: Object.fromEntries(Object.keys(corpo).filter(k => k !== 'tipo' && String(corpo[k]) !== String(antes[k] ?? '')).map(k => [k, [antes[k], corpo[k]]])) };
  const r = await io.ixcProdutoHttp('PUT', `produtos/${id}`, corpo);
  const mensagem = texto(r.d && (r.d.message || r.d.mensagem)).replace(/<[^>]+>/g, ' ').slice(0, 200) || null, resposta = { http: r.status, tipo_resposta: (r.d && r.d.type) || null, mensagem, antes };
  const depois = await ler(io, id);
  const mudou = depois ? camposQueMudaram(antes, depois) : null;
  Object.assign(resposta, { mudou, outros: mudou ? Object.fromEntries(mudou.filter(k => k !== 'tipo').map(k => [k, [antes[k] ?? null, depois[k] ?? null]])) : null });
  if (!depois || texto(depois.tipo) !== para) throw recusa(mensagem ? `o IXC não trocou o tipo: ${mensagem}` : 'o IXC não trocou o tipo do produto', resposta);
  return { ...resposta, tipo: para };
}

/* A fila (poucos por vez: cada produto são 3 chamadas ao IXC). Para no primeiro que
   mexer em outro campo além do tipo. */
export async function processarTiposDeProduto(io, { agora = new Date(), max = 6, ate = Infinity } = {}) {
  const fila = await io.sb(`ixc_acoes?status=eq.pendente&acao=eq.produto_tipo&select=id,dados,tentativas&order=id.asc&limit=${max}`) || [];
  const r = { feitas: 0, falhas: 0 };
  for (const a of fila) {
    if (Date.now() > ate - 8e3) break;
    const marcar = body => io.sb(`ixc_acoes?id=eq.${Number(a.id)}&status=eq.pendente`, { method: 'PATCH', prefer: 'return=minimal', body: { tentativas: (a.tentativas || 0) + 1, ...body } });
    try {
      const resposta = await mudarTipoDoProduto(io, a.dados || {});
      if (!resposta.previa) await io.sb(`ixc_produtos?id=eq.${idValido(a.dados.produto)}`, { method: 'PATCH', prefer: 'return=minimal', body: { tipo: resposta.tipo } }).catch(() => null);
      await marcar({ status: 'feita', erro: null, resposta, feita_em: agora.toISOString() });
      r.feitas++;
      if (resposta.outros && Object.keys(resposta.outros).length) { r.parou = 'mudou outro campo além do tipo'; break; }
    } catch (err) {
      await marcar({ status: 'falhou', erro: String((err && err.message) || err).slice(0, 300), ...(err.resposta ? { resposta: err.resposta } : {}) });
      r.falhas++; r.ultimo_erro = String((err && err.message) || err).slice(0, 200);
      break;
    }
  }
  return r;
}
