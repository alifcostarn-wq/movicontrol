// ============================================================================
// COMODATO: o que o técnico lança na OS → comodato do contrato no IXC
// ----------------------------------------------------------------------------
// Tudo o que sai do estoque do técnico numa OS de cliente (material e aparelho)
// vira uma linha no comodato do contrato, como a equipe fazia à mão. Os gatilhos
// do banco (infra/comodato-ixc.sql) põem cada linha na fila ixc_acoes: 'comodato'
// aponta o comodato ou a peça da OS no MoviOne, e 'comodato_devolver', o
// lançamento do IXC. O item é lido na hora de mandar. A rodada das OS atende esta
// fila antes de fechar a OS no IXC.
//
// Como o IXC guarda (tabela movimento_produtos, lido em 30/12/2026):
//   · empréstimo = tipo S, quantidade em qtde_saida, situação E (emprestado);
//     quando volta pela tela do IXC, a situação vira D e id_devolucao aponta a
//     linha da volta (tipo E, situação B).
//   · cliente_contrato_comodato é a aba "Comodato" do contrato (lê, inclui e
//     altera); su_oss_mov_comodato_wiz é a mesma lista vista pela OS (só
//     leitura); su_oss_mov_comodato_wiz_novo INCLUI na OS — não é lista, qualquer
//     chamada tenta incluir.
// Conferido em 29/12 com 1 bucha na OS de teste 20147:
//   · OS já fechada recusa ("não permite alteração"): aí vai pelo contrato;
//   · incluir pelo contrato grava igual à tela, e o saldo do IXC desce (só não
//     aparece dentro da OS do IXC);
//   · incluir uma linha de devolução é recusado: devolver é mudar a situação;
//   · apagar não existe: cada inclusão precisa sair certa de primeira.
// Conferido em 30/12 com 1 ONU com patrimônio, no mesmo contrato (lançamento 66788):
//   · incluir funciona: a linha entra igual à da equipe e o patrimônio passa sozinho de
//     1 (disponível) para 4 (em comodato);
//   · devolver, não: "Alteração não permitida para produtos do tipo PATRIMÔNIO". A volta
//     de item de tipo P é na tela do IXC, e a fila só confere se já voltou.
// Os valores são os que a equipe sempre usou: preço e unidade do cadastro do
// produto, almoxarifado 1, filial 1, classificação tributária 1. Item de tipo P: a
// série do cadastro do patrimônio vai em numero_patrimonial, e numero_serie e mac ficam
// vazios (assim estão os 144 da equipe; sem isso o IXC recusa: "Serial não corresponde
// ao patrimônio"). A série de verdade da ONU fica no MoviOne.
//
// Cuidados: incluir duas vezes criaria dois comodatos, e não dá para apagar.
//   · antes de incluir, o que já existe na OS e no contrato é relido;
//   · a fila guarda, antes de mandar, a data usada e o último lançamento do contrato:
//     se o IXC demorar, na volta tudo o que for mais novo que ele é nosso;
//   · se o IXC já deu um número (ou respondeu que incluiu), nunca mais se inclui aquele
//     item: "tentar de novo" só relê e confere;
//   · só vale o que aparecer na releitura, igual ao que foi mandado;
//   · quando o escritório manda tentar de novo (dados.revisto), antes de tudo se procura o
//     que ele lançou à mão na tela do IXC: achou, só liga.
// Formas (comodato_ixc_formas): item simples e aparelho com patrimônio foram conferidos.
// Item de tipo P sem patrimônio ainda não: o primeiro vai sozinho; entrou certo, a forma fica 'ok' e os
// outros seguem; entrou diferente, fica 'diferente' e os outros são pela tela do IXC;
// entrou certo, mas o patrimônio não ficou como "em comodato", fica 'conferir' e os
// outros esperam. Só quem cuida do sistema tira de 'diferente' ou 'conferir'.
// Devolver só funciona em lançamento que o MoviOne criou ou já tem ligado (e item de tipo
// P espera a tela do IXC; comodato_ixc_patrimonio liga a tentativa pela API, se um dia ele deixar).
// Na fila e no resultado ficam só códigos, quantidades e valores: nada de nome,
// telefone, endereço ou CPF.
// Modos (ixc_sync_config.comodato_ixc): 'desligado', 'teste' (só a OS de teste,
// comodato_ixc_teste) e 'ativo'.
// Caminho (comodato_ixc_pela_os): 'nao' = só pelo contrato, que foi conferido;
// 'um' = o próximo item vai pela OS aberta, uma vez, e volta sozinho para 'nao'
// (é para conferir o resultado antes de usar em todas); 'sim' = pela OS primeiro.
// ============================================================================
import { idValido } from './_ixc_espelho.js';
import { dataParaGravar, semDadosPessoais } from './_ixc_localizacao.js';

export const ACOES_COMODATO = ['comodato', 'comodato_devolver'];
const ALMOX = '1', FILIAL = '1', CLASSIFICACAO = '1';
const TENTATIVAS = 3;
const VERIFICAR_CADA_MS = 30 * 60e3;             // devolução que espera a tela do IXC: olha de novo depois disso
const PRODUTO_VALE_MS = 3 * 24 * 3600e3;         // cópia do cadastro do produto mais velha que isso: lê no IXC
const PATRIMONIO_EMPRESTADO = '4';               // situação do patrimônio em comodato (os 85 ligados estavam assim em 30/12); 1 = disponível
const PELA_TELA = 'lance pela tela do IXC (contrato, aba Comodato)';
const ESPERA_TELA = 'devolva pela tela do IXC (contrato, aba Comodato): este aparelho tem patrimônio';
const TRANSITORIO = /demorou|HTTP 5\d\d|ECONNRESET|fetch failed|socket|sem tempo|não dá para ler/i;

/* Únicos endereços do IXC que este módulo usa para gravar. */
export function rotaComodatoPermitida(metodo, caminho) {
  const c = String(caminho || '');
  if (metodo === 'POST') return c === 'su_oss_mov_comodato_wiz_novo' || c === 'cliente_contrato_comodato';
  if (metodo === 'PUT') return /^cliente_contrato_comodato\/[1-9]\d{0,9}$/.test(c);
  return false;
}

const recusa = (m, resposta) => Object.assign(new Error(m), { recusou: true, ...(resposta ? { resposta } : {}) });
const msg = err => String((err && err.message) || err || '');
const num = v => { const s = String(v ?? '').trim().replace(',', '.'); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const texto = v => String(v ?? '').trim();
const virgula = (n, casas = 2) => Number(n).toFixed(casas).replace('.', ',');
// "0.080000000" → "0,08" e "4.000000000" → "4": como a tela do IXC manda (com ponto, ele poderia ler milhar)
const decimalBr = v => { const n = num(v); return n == null ? '' : String(Math.round(n * 1e6) / 1e6).replace('.', ','); };
const CAMPOS_NUMERO = ['qtde_saida', 'quantidade', 'valor_unitario', 'valor_total', 'pdesconto', 'vdesconto', 'pcomissao'];
// dd/mm/aaaa no horário do provedor (UTC-3)
export const dataBr = ms => { const s = new Date(ms - 3 * 3600e3).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };

/* Só códigos, quantidades e valores do lançamento (nunca a descrição). */
const TECNICOS = ['id', 'tipo', 'status_comodato', 'id_produto', 'tipo_produto', 'qtde_saida', 'quantidade', 'valor_unitario', 'valor_total', 'id_almox', 'id_unidade', 'unidade_sigla',
  'estoque', 'id_contrato', 'id_login', 'id_patrimonio', 'id_devolucao', 'id_oss_chamado', 'data', 'id_classificacao_tributaria'];
export const resumoMov = r => (r ? Object.fromEntries(TECNICOS.filter(k => r[k] != null && texto(r[k]) !== '').map(k => [k, texto(r[k]).slice(0, 24)])) : null);

// ---------- leituras ----------
const um = async (io, tabela, qtype, id) => {
  const v = await io.ixcListar(tabela, { qtype, query: String(id), oper: '=', sortname: qtype, sortorder: 'desc' }, { paginas: 1, rp: 5 });
  return ((v && v.registros) || []).find(x => String(x && x.id) === String(id)) || null;
};
export const lerMov = (io, id) => um(io, 'cliente_contrato_comodato', 'movimento_produtos.id', id);
const lista = async (io, tabela, qtype, valor) => {
  const v = await io.ixcListar(tabela, { qtype, query: String(valor), oper: '=', sortname: 'movimento_produtos.id', sortorder: 'desc' }, { paginas: 1, rp: 500 });
  return (v && v.registros) || [];
};
export const movsDaOs = (io, os) => lista(io, 'su_oss_mov_comodato_wiz', 'movimento_produtos.id_oss_chamado', os);
export const movsDoContrato = (io, contrato) => lista(io, 'cliente_contrato_comodato', 'movimento_produtos.id_contrato', contrato);
export async function saldoNoIxc(io, produto, almox = ALMOX) {
  const v = await io.ixcListar('estoque_produtos_almox_filial', { qtype: 'estoque_produtos_almox_filial.id_produto', query: String(produto), oper: '=' }, { paginas: 1, rp: 50 });
  const r = ((v && v.registros) || []).find(x => String(x.id_almox) === String(almox));
  return r ? num(r.saldo) : null;
}
const patrimonioNoIxc = async (io, id) => { if (!idValido(id)) return undefined; const p = await um(io, 'patrimonio', 'patrimonio.id', id); return p ? { situacao: texto(p.situacao).slice(0, 4), id_almoxarifado: idValido(p.id_almoxarifado) } : null; };
// produto e unidade não mudam no meio da rodada: uma leitura por rodada, da cópia do banco se for recente
function leitorDeProduto(io, agora) {
  const cache = new Map();
  const uma = (k, f) => { if (!cache.has(k)) cache.set(k, f().catch(e => { cache.delete(k); throw e; })); return cache.get(k); };
  const siglas = () => uma('unidades', async () => { const v = await io.ixcListar('unidades', { qtype: 'unidades.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 1, rp: 200 }); return new Map(((v && v.registros) || []).map(u => [String(u.id), texto(u.sigla).slice(0, 10)])); });
  return id => uma('p' + id, async () => {
    const desde = new Date(agora.getTime() - PRODUTO_VALE_MS).toISOString();
    let p = ((await io.sb(`ixc_produtos?id=eq.${id}&lido_em=gt.${encodeURIComponent(desde)}&select=id,descricao,tipo,ativo,unidade,preco_base&limit=1`).catch(() => null)) || [])[0] || null;
    if (!p || !idValido(p.unidade) || !texto(p.descricao)) p = await um(io, 'produtos', 'produtos.id', id);
    if (!p) return null;
    return { id: String(p.id), descricao: texto(p.descricao).slice(0, 200), tipo: texto(p.tipo).slice(0, 2), preco: num(p.preco_base) || 0, unidade: idValido(p.unidade), sigla: (idValido(p.unidade) && (await siglas()).get(String(p.unidade))) || '' };
  });
}

// ---------- corpos ----------
export function corpoInclusao({ os, contrato, login, produto, qtd, patrimonio, codigoPatrimonio, serial, mac, data }) {
  const p = produto.tipo === 'P';
  const casas = Math.min(6, Math.max(2, (String(produto.preco).split('.')[1] || '').length));
  return {
    id_oss_mensagem: '', id_saida: '', id_oss_chamado: os || '', id_contrato: String(contrato), id_login: login || '',
    id_patrimonio: patrimonio || '', id_produto: String(produto.id), descricao: produto.descricao, data,
    id_unidade: produto.unidade || '1', unidade_sigla: produto.sigla || 'UND', id_almox: ALMOX, filial_id: FILIAL,
    qtde_saida: String(qtd), valor_unitario: virgula(produto.preco, casas), pcomissao: '0.00', pdesconto: '', vdesconto: '',
    valor_total: virgula(produto.preco * qtd), valor_total2: virgula(produto.preco * qtd),
    patrimonio: '', numero_serie: p ? '' : texto(serial).slice(0, 25), numero_patrimonial: patrimonio ? texto(codigoPatrimonio).slice(0, 25) : '', mac: p ? '' : texto(mac).slice(0, 100),
    garantia_oss: 'N', id_terceiro_oss: '', id_su_oss_kit_equipamento: '', id_classificacao_tributaria: CLASSIFICACAO,
    tipo: 'S', estoque: 'S', fator_conversao: '1.000000000', tipo_produto: produto.tipo, status_comodato: 'E',
  };
}
/* O empréstimo como veio (a edição do IXC valida o registro inteiro), só com a situação nova. */
export function corpoBaixa(emp) {
  const c = {};
  for (const [k, v] of Object.entries(emp)) if (k !== 'id') c[k] = CAMPOS_NUMERO.includes(k) ? decimalBr(v) : dataParaGravar(v == null ? '' : v);
  return { ...c, status_comodato: 'D' };
}

// ---------- gravação ----------
const respostaDe = r => ({ http: r.status, tipo: (r.d && r.d.type) || null, mensagem: semDadosPessoais((r.d && (r.d.message || r.d.mensagem)) || (r.d ? '' : r.txt)) || null });
async function gravar(io, metodo, caminho, corpo) {
  const r = await io.ixcComodatoHttp(metodo, caminho, corpo);
  const x = respostaDe(r);
  if (r.status >= 500) throw new Error(`IXC HTTP ${r.status}`);
  if (r.status < 400 && !r.d) throw new Error('o IXC deu uma resposta que não dá para ler');      // pode ter gravado: na volta, procura antes
  if (r.status >= 400 || !r.d || String(r.d.type || '').toLowerCase() === 'error') throw recusa(x.mensagem || `IXC HTTP ${r.status}`, { ...x, recusado: true });
  return { ...x, id: idValido(r.d.id ?? r.d.ret ?? r.d.registro) };
}
// o que o IXC gravou é o que foi mandado? devolve os nomes do que mudou
const diferencas = (m, { produto, qtd, patrimonio }) => [
  texto(m.tipo).toUpperCase() !== 'S' && 'tipo', String(m.id_produto) !== String(produto) && 'produto', num(m.qtde_saida) !== Number(qtd) && 'quantidade',
  (idValido(m.id_patrimonio) || null) !== (idValido(patrimonio) || null) && 'patrimônio'].filter(Boolean);
const mesmoItem = (m, item) => !diferencas(m, item).length;
/* Item simples, com patrimônio, ou de tipo P sem patrimônio: cada forma é conferida no primeiro que vai. */
const formaDe = (item, produto) => (produto.tipo !== 'P' ? 'simples' : idValido(item.patrimonio) ? 'patrimonio' : 'sem_patrimonio');

const pelaOs = item => !!item.os && item.via !== 'contrato';
const emAberto = m => texto(m.tipo).toUpperCase() === 'S' && texto(m.status_comodato).toUpperCase() === 'E';
// para não repetir, vale qualquer situação menos devolvido (e se vier outra, a conferência avisa)
const naoDevolvido = m => texto(m.tipo).toUpperCase() === 'S' && texto(m.status_comodato).toUpperCase() !== 'D';
// a lista da OS ou do contrato é lida uma vez por rodada; o que a rodada inclui entra nela
const guardada = (cache, chave, f) => { if (!cache.has(chave)) cache.set(chave, f().catch(e => { cache.delete(chave); throw e; })); return cache.get(chave); };

/* Já está lá? Aparelho com patrimônio: o mesmo patrimônio em aberto neste contrato é
   este empréstimo. Sem patrimônio: um igual na OS, ou no contrato com a mesma data,
   que ainda não esteja ligado a outra linha do MoviOne. */
async function procurar(io, item, { usados, cache }) {
  let cand;
  if (idValido(item.patrimonio)) {
    const l = (await lista(io, 'cliente_contrato_comodato', 'movimento_produtos.id_patrimonio', item.patrimonio)).filter(emAberto);
    cand = l.filter(m => String(m.id_contrato) === String(item.contrato)).map(m => String(m.id));
    if (l.length && !cand.length) throw recusa('o patrimônio deste aparelho está em comodato com outro contrato no IXC');
  } else {
    const daOs = item.os ? await guardada(cache, 'os' + item.os, () => movsDaOs(io, item.os)) : [];
    const doContrato = pelaOs(item) ? [] : (await guardada(cache, 'ct' + item.contrato, () => movsDoContrato(io, item.contrato))).filter(m => dataParaGravar(texto(m.data)) === item.data);
    cand = [...new Set([...daOs, ...doContrato].filter(m => naoDevolvido(m) && mesmoItem(m, item)).map(m => String(m.id)))];
  }
  if (!cand.length) return null;
  const ligados = await usados(cand);
  return cand.find(id => !ligados.has(id)) || null;
}

/* A tentativa anterior ficou sem resposta: um lançamento deste produto, mais novo que o
   último que existia antes dela e que não é de outra linha do MoviOne, é o dela. Se a forma
   do item já foi conferida, só vale o igual; se não, vale também o que entrou diferente (mas
   com outro patrimônio não: esse alguém lançou à mão). */
async function daTentativa(io, item, tentou, { usados, cache }) {
  const [doContrato, daOs] = [await guardada(cache, 'ct' + item.contrato, () => movsDoContrato(io, item.contrato)), item.os ? await guardada(cache, 'os' + item.os, () => movsDaOs(io, item.os)) : []];
  const novos = [...new Map([...doContrato, ...daOs].map(m => [String(m.id), m])).values()]
    .filter(m => Number(m.id) > Number(tentou.ultimo) && texto(m.tipo).toUpperCase() === 'S' && String(m.id_produto) === String(item.produto));
  if (!novos.length) return null;
  const ligados = await usados(novos.map(m => String(m.id))), livres = novos.filter(m => !ligados.has(String(m.id)));
  const m = livres.find(x => mesmoItem(x, item)) || (item.conferida ? null : livres.find(x => !idValido(x.id_patrimonio) || idValido(x.id_patrimonio) === idValido(item.patrimonio)));
  return m ? String(m.id) : null;
}
/* O escritório lançou pela tela do IXC? Um empréstimo em aberto deste produto e desta
   quantidade, sem ligação e mais novo que `ultimo` (ou, se nunca foi mandado, com data do
   dia da OS em diante). O patrimônio pode ser outro (à mão se escolhe da lista do IXC); o
   número do lançamento é o que vale daí em diante. */
async function feitoAMao(io, item, ultimo, { usados, cache }) {
  const dia = item.data.split('/').reverse().join('-');
  const l = (await guardada(cache, 'ct' + item.contrato, () => movsDoContrato(io, item.contrato)))
    .filter(m => (ultimo != null ? Number(m.id) > Number(ultimo) : texto(m.data).slice(0, 10) >= dia) && emAberto(m) && String(m.id_produto) === String(item.produto) && num(m.qtde_saida) === Number(item.qtd));
  if (!l.length) return null;
  const ligados = await usados(l.map(m => String(m.id))), m = l.find(x => !ligados.has(String(x.id)));
  return m ? { id: String(m.id), ja_estava: true, a_mao: true, mov: resumoMov(m) } : null;
}
const ultimoMov = l => l.reduce((x, m) => Math.max(x, Number(m.id) || 0), 0);

/* O lançamento que já existe é o item pedido? Se não for, fala o que mudou e guarda o número. */
async function conferir(io, id, item, resposta) {
  const m = await lerMov(io, id);
  if (!m) throw recusa('o IXC respondeu, mas o comodato não apareceu no contrato: confira lá', { ...resposta, id: String(id) });
  const dif = diferencas(m, item);
  if (String(m.id_contrato) !== String(item.contrato)) dif.push('contrato');
  if (texto(m.status_comodato).toUpperCase() !== 'E') dif.push('situação');
  const r = { ...resposta, id: String(id), mov: resumoMov(m) };
  if (dif.length) throw Object.assign(recusa(`o comodato entrou diferente no IXC (${dif.join(', ')}): acerte no contrato e tente de novo`, r), { diferente: true });
  return { r, m };
}

/* Inclui um item e só considera feito o que a releitura confirmar. `ctx.anotar`: guarda na
   fila, antes de mandar, a data e o último lançamento do contrato. */
export async function incluirNoIxc(io, item, ctx) {
  const produto = item.cadastro || await ctx.produtoDe(item.produto);
  if (!produto) throw recusa('o produto não existe no IXC');
  const antes = (item.tentou ? await daTentativa(io, item, item.tentou, ctx) : null) || await procurar(io, item, ctx);
  let id = antes, resp = null;
  if (!id) {
    const via = pelaOs(item) ? 'su_oss_mov_comodato_wiz_novo' : 'cliente_contrato_comodato';
    if (idValido(item.patrimonio) && item.codigoPatrimonio === undefined) {
      const p = await um(io, 'patrimonio', 'patrimonio.id', item.patrimonio);
      if (!p) throw recusa('o patrimônio deste aparelho não existe no IXC');
      item.codigoPatrimonio = texto(p.serial);
    }
    if (ctx.anotar && !item.tentou) { item.tentou = { data: item.data, contrato: String(item.contrato), ultimo: ultimoMov(await guardada(ctx.cache, 'ct' + item.contrato, () => movsDoContrato(io, item.contrato))) }; await ctx.anotar(item.tentou); }
    try { resp = { via, ...(await gravar(io, 'POST', via, corpoInclusao({ ...item, produto }))) }; }
    catch (err) {
      // pela OS não deu (fechada no IXC, por exemplo): vai pelo contrato, que vale do mesmo jeito
      if (pelaOs(item) && err.recusou) return { ...(await incluirNoIxc(io, { ...item, via: 'contrato' }, ctx)), pela_os: semDadosPessoais(msg(err)) };
      ctx.cache.clear();                                  // demorou: o que já foi lido pode estar velho
      throw err;
    }
    id = resp.id;
    if (!id) { ctx.cache.clear(); id = (item.tentou && await daTentativa(io, item, item.tentou, ctx)) || await procurar(io, item, ctx); }
    if (!id) throw recusa('o IXC respondeu que incluiu, mas o comodato não apareceu no contrato: confira lá', resp);
  }
  let r, m;
  try { ({ r, m } = await conferir(io, id, item, { ...resp, ja_estava: !!antes })); }
  catch (err) { if (!antes && !err.resposta) err.resposta = { ...resp, id: String(id) }; throw err; }      // o número não se perde, mesmo se a releitura demorar
  if (!antes) for (const k of ['os' + item.os, 'ct' + item.contrato]) if (ctx.cache.has(k)) (await ctx.cache.get(k)).push(m);
  return r;
}

/* Devolve um empréstimo: muda a situação para D (devolvido). A tela do IXC também
   cria uma linha de entrada, mas a API recusa incluir devolução (conferido em
   29/12: "a quantidade deve ser um valor acima de zero"). */
export async function devolverNoIxc(io, { mov, emp }) {
  if (!emp) throw recusa('o lançamento não existe mais no IXC');
  if (texto(emp.tipo).toUpperCase() !== 'S') throw recusa('o lançamento não é um empréstimo');
  const resposta = { id: String(mov), antes: resumoMov(emp) };
  if (texto(emp.status_comodato).toUpperCase() === 'D') return { ...resposta, ja_estava: true };
  resposta.baixa = await gravar(io, 'PUT', `cliente_contrato_comodato/${mov}`, corpoBaixa(emp));
  const depois = await lerMov(io, mov);
  resposta.depois = resumoMov(depois);
  if (texto(depois && depois.status_comodato).toUpperCase() !== 'D') throw recusa('o IXC respondeu, mas o comodato continua como emprestado', resposta);
  return resposta;
}

// ---------- de onde vêm os dados ----------
const primeiro = async (io, cam) => ((await io.sb(cam)) || [])[0] || null;

/* Contrato e login do cliente no IXC: os do login da OS; sem ele, o único contrato ativo. */
async function contratoDoCliente(io, cliente, loginTexto) {
  const lg = texto(loginTexto).toLowerCase();
  const logins = (await io.sb(`clientes_logins?cliente_id=eq.${cliente}&select=ixc_id,ixc_contrato_id,login&limit=50`)) || [];
  const l = lg ? logins.find(x => texto(x.login).toLowerCase() === lg) : null;
  if (l && idValido(l.ixc_contrato_id)) return { contrato: idValido(l.ixc_contrato_id), login: idValido(l.ixc_id), logins };
  const ativos = (await io.sb(`clientes_contratos?cliente_id=eq.${cliente}&status_contrato=eq.A&select=ixc_id&limit=5`)) || [];
  if (ativos.length !== 1) return { erro: ativos.length ? 'o cliente tem mais de um contrato ativo: escolha qual recebe o comodato' : 'o cliente não tem contrato ativo', logins };
  return { contrato: idValido(ativos[0].ixc_id), login: null, logins };
}
/* Onde o item vai: OS no IXC, contrato, login e data. `contrato`: o que o escritório escolheu. */
export async function destino(io, { osId, cliente, contrato }) {
  const o = osId ? await primeiro(io, `campo_os?id=eq.${Number(osId)}&select=id,ixc_os_id,cliente_id,login_cliente,finalizado_em&limit=1`) : null;
  if (osId && !o) return { erro: 'a OS não existe mais no MoviOne' };
  const cli = idValido(cliente) || idValido(texto(o && o.cliente_id));
  if (!cli) return { erro: 'a OS não tem cliente' };
  let c = await contratoDoCliente(io, cli, o && o.login_cliente);
  if (idValido(contrato)) c = { ...c, erro: null, contrato: idValido(contrato), login: idValido(contrato) === c.contrato ? c.login : null };
  if (c.erro) return { erro: c.erro };
  const doContrato = c.logins.filter(x => String(x.ixc_contrato_id) === c.contrato);
  return { os: idValido(o && o.ixc_os_id), contrato: c.contrato, login: c.login || (doContrato.length === 1 ? idValido(doContrato[0].ixc_id) : null), fim: Date.parse((o && o.finalizado_em) || '') || null };
}
/* O item da fila, lido agora do MoviOne. */
async function itemDaFila(io, a) {
  const d = a.dados || {};
  if (a.origem === 'teste' && idValido(d.produto)) return { produto: idValido(d.produto), qtd: Number(d.qtd), patrimonio: idValido(d.patrimonio), serial: d.serial, mac: d.mac, via: d.via, osId: a.os_id };
  const tabela = idValido(d.comodato_id) ? 'campo_comodato' : idValido(d.os_peca_id) ? 'campo_os_pecas' : null;
  if (!tabela) throw recusa('a fila não diz qual é o item');
  const l = await primeiro(io, `${tabela}?id=eq.${idValido(d.comodato_id) || idValido(d.os_peca_id)}&select=*&limit=1`);
  if (!l) return { cancelada: 'o item não existe mais no MoviOne' };
  if (idValido(l.ixc_mov_id)) return { cancelada: 'já estava no IXC', id: String(l.ixc_mov_id) };
  const devolvido = tabela === 'campo_comodato' && l.status !== 'ativo';
  if (devolvido && !(d.tentou && !d.tentou.nao_foi)) return { cancelada: 'devolvido antes de ir para o IXC' };
  const e = await primeiro(io, `campo_estoque?id=eq.${Number(l.peca_id)}&select=ixc_produto_id,sku&limit=1`);
  const produto = idValido(e && e.ixc_produto_id) || idValido((texto(e && e.sku).match(/^IXC-(\d+)$/) || [])[1]);
  if (!produto) throw recusa('o item não está ligado a um produto do IXC');
  return { tabela, devolvido, linha: Number(l.id), produto, qtd: Number(l.qtd), patrimonio: idValido(l.ixc_patrimonio_id), serial: l.serial, mac: l.mac, osId: l.os_id || a.os_id || null, cliente: l.cliente_id || null, quando: Date.parse(l.created_at || '') || null };
}
/* Quais destes lançamentos do IXC já têm dono no MoviOne (uma linha, ou um item da fila,
   mesmo o que entrou diferente e ainda espera alguém). */
async function jaLigados(io, ids) {
  const q = ids.map(x => idValido(x)).filter(Boolean).slice(0, 100).join(',');
  if (!q) return new Set();
  const [a, b, c] = await Promise.all([
    io.sb(`campo_comodato?ixc_mov_id=in.(${q})&select=ixc_mov_id`),
    io.sb(`campo_os_pecas?ixc_mov_id=in.(${q})&select=ixc_mov_id`),
    io.sb(`ixc_acoes?acao=eq.comodato&resposta->>id=in.(${q})&select=id,resposta`),
  ]);
  return new Set([...(a || []).map(x => String(x.ixc_mov_id)), ...(b || []).map(x => String(x.ixc_mov_id)), ...(c || []).map(x => String(x.resposta && x.resposta.id))]);
}

/* A fila. `ate`: hora-limite. No modo de teste só anda a OS de teste. `comPatrimonio`:
   tentar devolver pela API item de tipo P (o IXC recusa; a volta deles é pela tela do
   IXC, e aqui só se confere se já voltou). `caminhoOs`: 'nao', 'um' ou 'sim'.
   `formas`: o que já foi conferido ({ simples: 'ok', patrimonio: 'ok' | 'diferente' | 'conferir' | ausente }). */
export async function processarComodatos(io, { agora = new Date(), modo = 'desligado', osTeste = null, comPatrimonio = false, caminhoOs = 'nao', formas = {}, max = 12, ate = Infinity } = {}) {
  const r = { modo, feitas: 0, falhas: 0, adiadas: 0, esperando: 0 };
  if (!['teste', 'ativo'].includes(modo)) return r;
  const teste = idValido(osTeste);
  if (modo === 'teste' && !teste) return r;
  const agoraIso = agora.toISOString().slice(0, 19) + 'Z';
  const fila = await io.sb(`ixc_acoes?status=eq.pendente&acao=in.(${ACOES_COMODATO.join(',')})${modo === 'teste' ? `&os_id=eq.${teste}` : ''}`
    + `&or=(dados->>verificar_apos.is.null,dados->>verificar_apos.lt.%22${encodeURIComponent(agoraIso)}%22)&select=id,acao,os_id,origem,dados,tentativas,resposta&order=id.asc&limit=${max}`) || [];
  if (!fila.length) return r;
  const destinos = new Map(), ctx = { produtoDe: leitorDeProduto(io, agora), usados: ids => jaLigados(io, ids), cache: new Map() };
  let porOs = caminhoOs;
  // 'um': gasta a vez ANTES de tentar (se cair no meio, não tenta com outro item) e devolve se a OS recusar
  const guardar = body => io.sb('ixc_sync_config?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body });
  const guardarCaminho = async v => { await guardar({ comodato_ixc_pela_os: v }); porOs = v; };
  const conferidas = { simples: 'ok', ...(formas || {}) }, emDuvida = new Set();
  const guardarForma = async (forma, v) => { if (conferidas[forma]) return; conferidas[forma] = v; await guardar({ comodato_ixc_formas: conferidas }); };
  for (const a of fila) {
    if (Date.now() > ate - 9e3) break;                   // pouco tempo: fica para a próxima rodada
    const tentativas = (a.tentativas || 0) + 1, d = a.dados || {};
    const marcar = body => io.sb(`ixc_acoes?id=eq.${Number(a.id)}&status=eq.pendente`, { method: 'PATCH', prefer: 'return=minimal', body });
    let forma = null;
    try {
      let resposta;
      if (a.acao === 'comodato') {
        const it = await itemDaFila(io, a);
        if (it.cancelada) { await marcar({ status: 'feita', tentativas, erro: null, resposta: { cancelada: it.cancelada, ...(it.id ? { id: it.id } : {}) }, feita_em: agora.toISOString() }); r.feitas++; continue; }
        if (!(it.qtd > 0)) throw recusa('quantidade inválida');
        const chave = [it.osId, it.cliente, d.contrato].join('|');
        const para = await guardada(destinos, chave, () => destino(io, { osId: it.osId, cliente: it.cliente, contrato: d.contrato }));
        if (para.erro) throw recusa(para.erro);
        const cadastro = await ctx.produtoDe(it.produto);
        if (!cadastro) throw recusa('o produto não existe no IXC');
        const antes = a.resposta || {}, numero = idValido(antes.id), incluiu = numero || String(antes.tipo || '').toLowerCase() === 'success';
        const tentou = d.tentou && String(d.tentou.contrato) === String(para.contrato) ? d.tentou : null;
        // a última tentativa não criou nada: o IXC recusou, ou o item nem chegou a ser mandado
        const naoFoi = !incluiu && (antes.recusado === true || String(antes.tipo || '').toLowerCase() === 'error' || !!(tentou && tentou.nao_foi));
        const item = { ...it, ...para, cadastro, tentou: naoFoi ? null : tentou, data: (tentou && !naoFoi && tentou.data) || dataBr(para.fim || it.quando || agora.getTime()) };
        const nova = formaDe(item, cadastro), certa = item.conferida = conferidas[nova] === 'ok';
        // o escritório mandou tentar de novo: vale até a procura terminar sem achar nada
        const aMao = async ultimo => {
          if (!d.revisto) return null;
          const h = await feitoAMao(io, item, ultimo, ctx);
          if (!h) { delete d.revisto; await marcar({ dados: d }); }
          return h;
        };
        if (incluiu) {
          // o IXC já deu o número deste item (ou disse que incluiu): nunca inclui de novo, só relê e confere
          const id = numero || (tentou && await daTentativa(io, item, tentou, ctx));
          try {
            if (!id) throw recusa('o IXC respondeu que incluiu, mas o comodato não apareceu no contrato: confira lá', antes);
            resposta = (await conferir(io, id, item, { ...antes, ja_estava: true })).r;
          } catch (err) {
            resposta = err.recusou && await aMao(id || (tentou && tentou.ultimo));      // alguém refez à mão: vale o novo
            if (!resposta) throw err;
          }
        } else if (it.devolvido) {
          // devolvido no MoviOne com a tentativa sem resposta: se entrou, liga (o gatilho pede a devolução); se não, acabou
          const id = item.tentou && await daTentativa(io, item, item.tentou, ctx);
          if (!id) { await marcar({ status: 'feita', tentativas, erro: null, resposta: { cancelada: 'devolvido antes de ir para o IXC' }, feita_em: agora.toISOString() }); r.feitas++; continue; }
          resposta = { id, ja_estava: true, mov: resumoMov(await lerMov(io, id)) };
        } else resposta = await aMao(tentou && tentou.ultimo);
        if (!resposta) {
          if (conferidas[nova] === 'diferente' || (item.patrimonio && it.qtd > 1)) {
            // não manda; mas o que já estiver lá (o mesmo item, lançado à mão) serve
            const id = await procurar(io, { ...item, via: 'contrato' }, ctx);
            if (!id) {
              if (!tentou) { d.tentou = { data: item.data, contrato: String(item.contrato), ultimo: ultimoMov(await guardada(ctx.cache, 'ct' + item.contrato, () => movsDoContrato(io, item.contrato))), nao_foi: true }; await marcar({ dados: d }); }
              throw recusa(conferidas[nova] === 'diferente' ? `o IXC ainda não grava este tipo de item direito pela integração: ${PELA_TELA}` : `são ${it.qtd} aparelhos com patrimônio num comodato só: ${PELA_TELA}, um por vez`);
            }
            resposta = (await conferir(io, id, item, { ja_estava: true })).r;
          } else if (conferidas[nova] === 'conferir' || (!certa && emDuvida.has(nova))) {
            r.esperando++; continue;                         // o primeiro desta forma ainda está sendo conferido
          } else {
            forma = nova;
            const umaVez = porOs === 'um' && certa && !!item.os && it.via !== 'contrato', medir = d.medir || umaVez || !certa;
            if ((porOs === 'nao' || !certa) && it.via !== 'os') item.via = 'contrato';
            if (umaVez) await guardarCaminho('nao');
            const saldoAntes = medir ? await saldoNoIxc(io, it.produto).catch(() => null) : undefined;
            resposta = await incluirNoIxc(io, item, { ...ctx, anotar: t => { d.tentou = t; return marcar({ dados: d, resposta: null }); } });
            if (umaVez && (resposta.pela_os || resposta.ja_estava)) await guardarCaminho('um');
            if (medir) Object.assign(resposta, { saldo_antes: saldoAntes, saldo_depois: await saldoNoIxc(io, it.produto).catch(() => null), na_os: item.os ? await movsDaOs(io, item.os).then(l => l.some(m => String(m.id) === resposta.id), () => null) : null });
          }
        }
        // como o IXC deixou o patrimônio: a tela dele muda para "em comodato"; pela API, é o primeiro que diz
        if (item.patrimonio && !resposta.a_mao) resposta.patrimonio = await patrimonioNoIxc(io, item.patrimonio).catch(() => undefined);
        if (forma && !resposta.ja_estava) {
          const s = resposta.patrimonio && resposta.patrimonio.situacao;
          if (nova !== 'patrimonio') await guardarForma(nova, 'ok').catch(() => null);
          else if (s) await guardarForma(nova, s === PATRIMONIO_EMPRESTADO ? 'ok' : 'conferir').catch(() => null);
        }
        // a linha do MoviOne passa a saber o número dela no IXC (a fila também guarda: sem isto não repete)
        if (it.tabela) await io.sb(`${it.tabela}?id=eq.${it.linha}&ixc_mov_id=is.null`, { method: 'PATCH', prefer: 'return=minimal', body: { ixc_mov_id: resposta.id } })
          .catch(err => { resposta.sem_ligacao = true; console.error('[comodato] ligar', it.tabela, it.linha, msg(err).slice(0, 120)); });
      } else {
        const mov = idValido(d.mov);
        if (!mov) throw recusa('falta o número do lançamento do IXC');
        // devolver: só o que o MoviOne criou ou já tem ligado
        if (!(await jaLigados(io, [mov])).has(mov)) throw recusa('este lançamento não foi criado pelo MoviOne');
        const emp = await lerMov(io, mov);
        if (emp && (idValido(emp.id_patrimonio) || texto(emp.tipo_produto).toUpperCase() === 'P') && emAberto(emp) && !comPatrimonio && a.origem !== 'teste') {
          await marcar({ erro: ESPERA_TELA, dados: { ...d, contrato: idValido(emp.id_contrato) || undefined, verificar_apos: new Date(agora.getTime() + VERIFICAR_CADA_MS).toISOString().slice(0, 19) + 'Z' } });
          r.esperando++; continue;
        }
        const saldoAntes = d.medir && emp ? await saldoNoIxc(io, emp.id_produto) : undefined;
        resposta = await devolverNoIxc(io, { mov, emp });
        if (d.medir && emp) Object.assign(resposta, { saldo_antes: saldoAntes, saldo_depois: await saldoNoIxc(io, emp.id_produto) });
        if (emp && idValido(emp.id_patrimonio)) resposta.patrimonio = await patrimonioNoIxc(io, emp.id_patrimonio).catch(() => undefined);
      }
      await marcar({ status: 'feita', tentativas, erro: null, resposta, feita_em: agora.toISOString() });
      r.feitas++;
    } catch (err) {
      const erro = semDadosPessoais(msg(err)) || 'erro sem mensagem';
      // a forma ainda não conferida: entrou diferente, para tudo; ficou sem resposta, os outros esperam
      if (forma && err.diferente) await guardarForma(forma, 'diferente').catch(() => null);
      if (forma && !err.recusou) emDuvida.add(forma);
      if (!err.recusou && TRANSITORIO.test(msg(err)) && tentativas < TENTATIVAS) { await marcar({ tentativas, erro, ...(err.resposta ? { resposta: err.resposta } : {}) }); r.adiadas++; continue; }
      await marcar({ status: 'falhou', tentativas, erro, ...(err.resposta ? { resposta: err.resposta } : {}) });
      r.falhas++; r.ultimo_erro = erro;
    }
  }
  return r;
}
