// ============================================================================
// COMODATO: o que o técnico lança na OS → comodato do contrato no IXC
// ----------------------------------------------------------------------------
// Tudo o que sai do estoque do técnico numa OS de cliente (material e aparelho)
// vira uma linha no comodato do contrato, como a equipe fazia à mão. Cada linha
// é uma ação da fila ixc_acoes ('comodato'); a devolução é 'comodato_devolver'.
//
// Como o IXC guarda (tabela movimento_produtos, lido em 30/12/2026):
//   · empréstimo = tipo S, quantidade em qtde_saida, situação E (emprestado);
//     quando volta, a situação vira D e id_devolucao aponta a linha da volta;
//   · devolução = outra linha, tipo E, quantidade em quantidade, situação B.
//   · cliente_contrato_comodato é a aba "Comodato" do contrato (lê, inclui,
//     altera e apaga); su_oss_mov_comodato_wiz é a mesma lista vista pela OS (só
//     leitura); su_oss_mov_comodato_wiz_novo INCLUI na OS — não é lista, qualquer
//     chamada tenta incluir.
// Os valores são os que a equipe sempre usou: preço e unidade do cadastro do
// produto, almoxarifado 1, filial 1, classificação tributária 1.
//
// Cuidados: incluir duas vezes criaria dois comodatos. Por isso, antes de cada
// inclusão (e antes de repetir depois de uma demora) o que já existe na OS ou no
// contrato é relido, e só vale o que aparecer na releitura. Devolver e apagar só
// funcionam em lançamento que o MoviOne criou ou já tem ligado.
// Na fila e no resultado ficam só códigos, quantidades e valores: nada de nome,
// telefone, endereço ou CPF.
// Modos (ixc_sync_config.comodato_ixc): 'desligado', 'teste' (só a OS de teste,
// comodato_ixc_teste) e 'ativo'.
// ============================================================================
import { idValido } from './_ixc_espelho.js';
import { dataParaGravar, semDadosPessoais } from './_ixc_localizacao.js';

export const ACOES_COMODATO = ['comodato', 'comodato_devolver', 'comodato_apagar'];
const ALMOX = '1', FILIAL = '1', CLASSIFICACAO = '1';
const TENTATIVAS = 3;
const TRANSITORIO = /demorou|HTTP 5\d\d|ECONNRESET|fetch failed|socket|sem tempo/i;

/* Únicos endereços do IXC que este módulo usa para gravar. */
export function rotaComodatoPermitida(metodo, caminho) {
  const c = String(caminho || '');
  if (metodo === 'POST') return c === 'su_oss_mov_comodato_wiz_novo' || c === 'cliente_contrato_comodato';
  if (metodo === 'PUT' || metodo === 'DELETE') return /^cliente_contrato_comodato\/[1-9]\d{0,9}$/.test(c);
  return false;
}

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
// produto e unidade não mudam no meio da rodada: uma leitura por rodada
function leitorDeProduto(io) {
  const cache = new Map();
  const uma = (k, f) => { if (!cache.has(k)) cache.set(k, f().catch(e => { cache.delete(k); throw e; })); return cache.get(k); };
  return async id => {
    const p = await uma('p' + id, () => um(io, 'produtos', 'produtos.id', id));
    if (!p) return null;
    const u = idValido(p.unidade) ? await uma('u' + p.unidade, () => um(io, 'unidades', 'unidades.id', p.unidade)) : null;
    return { id: String(p.id), descricao: texto(p.descricao).slice(0, 200), tipo: texto(p.tipo).slice(0, 2), ativo: texto(p.ativo).toUpperCase() !== 'N',
      preco: num(p.preco_base) || 0, unidade: idValido(p.unidade), sigla: texto(u && u.sigla).slice(0, 10) };
  };
}

// ---------- corpos ----------
export function corpoInclusao({ os, contrato, login, produto, qtd, patrimonio, serial, mac, data }) {
  const casas = Math.min(6, Math.max(2, (String(produto.preco).split('.')[1] || '').length));
  return {
    id_oss_mensagem: '', id_saida: '', id_oss_chamado: os || '', id_contrato: String(contrato), id_login: login || '',
    id_patrimonio: patrimonio || '', id_produto: String(produto.id), descricao: produto.descricao, data,
    id_unidade: produto.unidade || '1', unidade_sigla: produto.sigla || 'UND', id_almox: ALMOX, filial_id: FILIAL,
    qtde_saida: String(qtd), valor_unitario: virgula(produto.preco, casas), pcomissao: '0.00', pdesconto: '', vdesconto: '',
    valor_total: virgula(produto.preco * qtd), valor_total2: virgula(produto.preco * qtd),
    patrimonio: '', numero_serie: texto(serial).slice(0, 25), numero_patrimonial: '', mac: texto(mac).slice(0, 100),
    garantia_oss: 'N', id_terceiro_oss: '', id_su_oss_kit_equipamento: '', id_classificacao_tributaria: CLASSIFICACAO,
    tipo: 'S', estoque: 'S', fator_conversao: '1.000000000', tipo_produto: produto.tipo, status_comodato: 'E',
  };
}
/* A linha da volta: a mesma do empréstimo, com a quantidade na entrada. */
export function corpoDevolucao(emp, { almox, data }) {
  const c = {};
  for (const k of ['id_contrato', 'id_login', 'id_patrimonio', 'id_produto', 'descricao', 'id_unidade', 'unidade_sigla', 'filial_id', 'fator_conversao', 'tipo_produto', 'mac', 'numero_serie']) {
    c[k] = emp[k] == null || texto(emp[k]) === '0' ? '' : texto(emp[k]);
  }
  return { ...c, valor_unitario: decimalBr(emp.valor_unitario), valor_total: decimalBr(emp.valor_total), data, id_almox: String(almox || emp.id_almox || ALMOX),
    qtde_saida: '0', quantidade: decimalBr(emp.qtde_saida), tipo: 'E', estoque: 'S', status_comodato: 'B',
    id_classificacao_tributaria: CLASSIFICACAO, pdesconto: '', vdesconto: '', pcomissao: '0.00' };
}
/* O empréstimo como veio (a edição do IXC valida o registro inteiro), só com a situação e a ligação novas. */
export function corpoBaixa(emp, idVolta) {
  const c = {};
  for (const [k, v] of Object.entries(emp)) if (k !== 'id') c[k] = CAMPOS_NUMERO.includes(k) ? decimalBr(v) : dataParaGravar(v == null ? '' : v);
  return { ...c, status_comodato: 'D', id_devolucao: String(idVolta) };
}

// ---------- gravação ----------
const respostaDe = r => ({ http: r.status, tipo: (r.d && r.d.type) || null, mensagem: semDadosPessoais((r.d && (r.d.message || r.d.mensagem)) || (r.d ? '' : r.txt)) || null });
async function gravar(io, metodo, caminho, corpo) {
  const r = await io.ixcComodatoHttp(metodo, caminho, corpo);
  const x = respostaDe(r);
  if (r.status >= 500) throw new Error(`IXC HTTP ${r.status}`);
  if (r.status >= 400 || !r.d || String(r.d.type || '').toLowerCase() === 'error') throw Object.assign(new Error(x.mensagem || `IXC HTTP ${r.status}`), { recusou: true, resposta: x });
  return { ...x, id: idValido(r.d.id ?? r.d.ret ?? r.d.registro) };
}
const mesmoItem = (m, { produto, qtd, patrimonio }) => texto(m.tipo).toUpperCase() === 'S' && String(m.id_produto) === String(produto)
  && num(m.qtde_saida) === Number(qtd) && (idValido(m.id_patrimonio) || null) === (idValido(patrimonio) || null);

const pelaOs = item => !!item.os && item.via !== 'contrato';
// OS fechada no IXC não aceita mais comodato por ela (conferido em 29/12 na OS 20147): vai pelo contrato
const OS_FECHADA = /j[áa] finalizada|n[ãa]o permite altera/i;

/* Já está lá? Procura na OS (ou, sem OS, no contrato, na mesma data) um empréstimo
   igual que ainda não esteja ligado a outra linha do MoviOne. */
async function procurar(io, item, usados) {
  const movs = pelaOs(item) ? await movsDaOs(io, item.os) : (await movsDoContrato(io, item.contrato)).filter(m => dataParaGravar(texto(m.data)) === item.data);
  const cand = movs.filter(m => mesmoItem(m, item) && texto(m.status_comodato).toUpperCase() !== 'D').map(m => String(m.id));
  if (!cand.length) return { id: null, movs: movs.length };
  const livres = await usados(cand);
  return { id: cand.find(id => !livres.has(id)) || null, movs: movs.length };
}

/* Inclui um item e só considera feito o que a releitura confirmar. */
export async function incluirNoIxc(io, item, { produtoDe, usados }) {
  const produto = await produtoDe(item.produto);
  if (!produto) throw Object.assign(new Error('o produto não existe no IXC'), { recusou: true });
  const antes = await procurar(io, item, usados);
  let id = antes.id, resp = null;
  if (!id) {
    const via = pelaOs(item) ? 'su_oss_mov_comodato_wiz_novo' : 'cliente_contrato_comodato';
    try { resp = await gravar(io, 'POST', via, corpoInclusao({ ...item, produto })); }
    catch (err) {
      if (!pelaOs(item) || !err.recusou || !OS_FECHADA.test(msg(err))) throw err;
      return incluirNoIxc(io, { ...item, via: 'contrato' }, { produtoDe, usados });
    }
    id = resp.id || (await procurar(io, item, usados)).id;
    resp = { via, ...resp };
    if (!id) throw Object.assign(new Error('o IXC respondeu, mas o comodato não apareceu'), { recusou: true, resposta: resp });
  }
  const m = await lerMov(io, id);
  if (!m) throw Object.assign(new Error('o IXC respondeu, mas o comodato não apareceu no contrato'), { recusou: true, resposta: { ...resp, id } });
  const dif = [];
  if (!mesmoItem(m, item)) dif.push('produto, quantidade ou patrimônio');
  if (String(m.id_contrato) !== String(item.contrato)) dif.push('contrato');
  if (texto(m.status_comodato).toUpperCase() !== 'E') dif.push('situação');
  const resposta = { ...resp, id: String(id), ja_estava: !!antes.id, mov: resumoMov(m) };
  if (dif.length) throw Object.assign(new Error(`o comodato entrou diferente no IXC (${dif.join(', ')}): confira o contrato`), { recusou: true, resposta });
  return resposta;
}

/* Devolve um empréstimo: cria a linha da volta e marca o empréstimo. */
export async function devolverNoIxc(io, { mov, almox, data, passo }) {
  const emp = await lerMov(io, mov);
  if (!emp) throw Object.assign(new Error('o lançamento não existe mais no IXC'), { recusou: true });
  if (texto(emp.tipo).toUpperCase() !== 'S') throw Object.assign(new Error('o lançamento não é um empréstimo'), { recusou: true });
  const resposta = { id: String(mov), antes: resumoMov(emp) };
  if (texto(emp.status_comodato).toUpperCase() === 'D') return { ...resposta, ja_estava: true, id_entrada: idValido(emp.id_devolucao) };
  // a volta pode ter entrado numa tentativa anterior que demorou
  const doContrato = await movsDoContrato(io, emp.id_contrato);
  const volta = doContrato.find(m => texto(m.tipo).toUpperCase() === 'E' && Number(m.id) > Number(mov) && String(m.id_produto) === String(emp.id_produto)
    && num(m.quantidade) === num(emp.qtde_saida) && (idValido(m.id_patrimonio) || null) === (idValido(emp.id_patrimonio) || null)
    && !doContrato.some(s => String(s.id_devolucao || '') === String(m.id)));
  let entrada = volta ? String(volta.id) : null;
  if (!entrada && passo !== 'marca') {
    const r = await gravar(io, 'POST', 'cliente_contrato_comodato', corpoDevolucao(emp, { almox, data }));
    entrada = r.id; resposta.inclusao = r;
  }
  if (entrada) { resposta.id_entrada = entrada; resposta.entrada = resumoMov(await lerMov(io, entrada)); }
  if (passo === 'entrada') { resposta.depois = resumoMov(await lerMov(io, mov)); return resposta; }
  if (!entrada) throw Object.assign(new Error('não achei a linha da devolução para ligar'), { recusou: true, resposta });
  let depois = await lerMov(io, mov);
  if (texto(depois && depois.status_comodato).toUpperCase() !== 'D') {
    resposta.baixa = await gravar(io, 'PUT', `cliente_contrato_comodato/${mov}`, corpoBaixa(emp, entrada));
    depois = await lerMov(io, mov);
  }
  resposta.depois = resumoMov(depois);
  if (texto(depois && depois.status_comodato).toUpperCase() !== 'D') throw Object.assign(new Error('a volta entrou, mas o empréstimo continua em aberto no IXC'), { recusou: true, resposta });
  return resposta;
}

/* Apaga um lançamento que o MoviOne criou e confere que saiu. */
export async function apagarNoIxc(io, { mov }) {
  const m = await lerMov(io, mov);
  const resposta = { id: String(mov), antes: resumoMov(m) };
  if (!m) return { ...resposta, ja_estava: true };
  resposta.exclusao = await gravar(io, 'DELETE', `cliente_contrato_comodato/${mov}`);
  const sobrou = await lerMov(io, mov);
  if (sobrou) throw Object.assign(new Error('o IXC respondeu, mas o lançamento continua lá'), { recusou: true, resposta: { ...resposta, depois: resumoMov(sobrou) } });
  return resposta;
}

// ---------- de onde vêm os dados ----------
/* Contrato, login e data da OS, pelo cadastro do MoviOne. */
export async function contextoDaOs(io, osId) {
  const o = ((await io.sb(`campo_os?id=eq.${Number(osId)}&select=id,ixc_os_id,cliente_id,login_cliente,finalizado_em&limit=1`)) || [])[0];
  if (!o) return { erro: 'a OS não existe mais no MoviOne' };
  const cli = idValido(texto(o.cliente_id));
  if (!cli) return { erro: 'a OS não tem cliente' };
  const lg = texto(o.login_cliente).toLowerCase();
  const logins = (await io.sb(`clientes_logins?cliente_id=eq.${cli}&select=ixc_id,ixc_contrato_id,login&limit=50`)) || [];
  const l = lg ? logins.find(x => texto(x.login).toLowerCase() === lg) : null;
  let contrato = l ? idValido(l.ixc_contrato_id) : null, login = l ? idValido(l.ixc_id) : null;
  if (!contrato) {
    const ativos = (await io.sb(`clientes_contratos?cliente_id=eq.${cli}&status_contrato=eq.A&select=ixc_id&limit=5`)) || [];
    if (ativos.length === 1) contrato = idValido(ativos[0].ixc_id);
    else return { erro: ativos.length ? 'o cliente tem mais de um contrato ativo: escolha qual recebe o comodato' : 'o cliente não tem contrato ativo' };
    const doContrato = logins.filter(x => String(x.ixc_contrato_id) === contrato);
    if (!login && doContrato.length === 1) login = idValido(doContrato[0].ixc_id);
  }
  return { os: idValido(o.ixc_os_id), contrato, login, fim: Date.parse(o.finalizado_em || '') || null };
}
/* Quais destes lançamentos do IXC já estão ligados a alguma linha do MoviOne. */
async function jaLigados(io, ids) {
  const q = ids.map(x => idValido(x)).filter(Boolean).slice(0, 100).join(',');
  if (!q) return new Set();
  const [a, b, c] = await Promise.all([
    io.sb(`campo_comodato?ixc_mov_id=in.(${q})&select=ixc_mov_id`),
    io.sb(`campo_os_pecas?ixc_mov_id=in.(${q})&select=ixc_mov_id`),
    io.sb(`ixc_acoes?acao=eq.comodato&status=eq.feita&resposta->>id=in.(${q})&select=id,resposta`),
  ]);
  return new Set([...(a || []).map(x => String(x.ixc_mov_id)), ...(b || []).map(x => String(x.ixc_mov_id)), ...(c || []).map(x => String(x.resposta && x.resposta.id))]);
}

/* A fila. `ate`: hora-limite da rodada. No modo de teste só anda a OS de teste. */
export async function processarComodatos(io, { agora = new Date(), modo = 'desligado', osTeste = null, max = 8, ate = Infinity } = {}) {
  const r = { modo, feitas: 0, falhas: 0, adiadas: 0 };
  if (!['teste', 'ativo'].includes(modo)) return r;
  const teste = idValido(osTeste);
  if (modo === 'teste' && !teste) return r;
  const fila = await io.sb(`ixc_acoes?status=eq.pendente&acao=in.(${ACOES_COMODATO.join(',')})${modo === 'teste' ? `&os_id=eq.${teste}` : ''}`
    + `&select=id,acao,os_id,origem,dados,tentativas&order=id.asc&limit=${max}`) || [];
  const produtoDe = leitorDeProduto(io), contextos = new Map(), usados = ids => jaLigados(io, ids);
  for (const a of fila) {
    if (Date.now() > ate - 20e3) break;                  // pouco tempo: fica para a próxima rodada
    const tentativas = (a.tentativas || 0) + 1, d = a.dados || {};
    const marcar = body => io.sb(`ixc_acoes?id=eq.${Number(a.id)}&status=eq.pendente`, { method: 'PATCH', prefer: 'return=minimal', body });
    try {
      let resposta;
      if (a.acao === 'comodato') {
        if (!contextos.has(a.os_id)) contextos.set(a.os_id, contextoDaOs(io, a.os_id));
        const ctx = await contextos.get(a.os_id);
        if (ctx.erro) throw Object.assign(new Error(ctx.erro), { recusou: true });
        const produto = idValido(d.produto), qtd = Number(d.qtd);
        if (!produto) throw Object.assign(new Error('o item não está ligado a um produto do IXC'), { recusou: true });
        if (!(qtd > 0)) throw Object.assign(new Error('quantidade inválida'), { recusou: true });
        const item = { ...ctx, produto, qtd, patrimonio: idValido(d.patrimonio), serial: d.serial, mac: d.mac, via: d.via, data: dataBr(ctx.fim || agora.getTime()) };
        const saldoAntes = d.medir ? await saldoNoIxc(io, produto) : undefined;
        resposta = await incluirNoIxc(io, item, { produtoDe, usados });
        if (d.medir) Object.assign(resposta, { saldo_antes: saldoAntes, saldo_depois: await saldoNoIxc(io, produto), na_os: item.os ? (await movsDaOs(io, item.os)).some(m => String(m.id) === resposta.id) : null });
      } else {
        const mov = idValido(d.mov);
        if (!mov) throw Object.assign(new Error('falta o número do lançamento do IXC'), { recusou: true });
        // devolver e apagar: só o que o MoviOne criou ou já tem ligado
        const nosso = await jaLigados(io, [mov]);
        const daVolta = a.acao === 'comodato_apagar' ? (await io.sb(`ixc_acoes?acao=eq.comodato_devolver&resposta->>id_entrada=eq.${mov}&select=id&limit=1`)) || [] : [];
        if (!nosso.has(mov) && !daVolta.length) throw Object.assign(new Error('este lançamento não foi criado pelo MoviOne'), { recusou: true });
        if (a.acao === 'comodato_apagar' && a.origem !== 'teste') throw Object.assign(new Error('apagar comodato no IXC só no teste'), { recusou: true });
        const p = d.medir ? await lerMov(io, mov) : null, saldoAntes = p ? await saldoNoIxc(io, p.id_produto) : undefined;
        resposta = a.acao === 'comodato_devolver' ? await devolverNoIxc(io, { mov, almox: idValido(d.almox), data: dataBr(agora.getTime()), passo: d.passo }) : await apagarNoIxc(io, { mov });
        if (p) Object.assign(resposta, { saldo_antes: saldoAntes, saldo_depois: await saldoNoIxc(io, p.id_produto) });
      }
      await marcar({ status: 'feita', tentativas, erro: null, resposta, feita_em: agora.toISOString() });
      r.feitas++;
    } catch (err) {
      const erro = semDadosPessoais(msg(err)) || 'erro sem mensagem';
      if (!err.recusou && TRANSITORIO.test(msg(err)) && tentativas < TENTATIVAS) { await marcar({ tentativas, erro }); r.adiadas++; continue; }
      await marcar({ status: 'falhou', tentativas, erro, ...(err.resposta ? { resposta: err.resposta } : {}) });
      r.falhas++; r.ultimo_erro = erro;
    }
  }
  return r;
}
