// ============================================================================
// SONDAGEM DO IXC (só leitura, só estrutura)
// ----------------------------------------------------------------------------
// Para descobrir onde o IXC guarda uma informação sem trazer dado de cliente:
// para cada tabela pedida, o total de registros e os NOMES dos campos do
// primeiro registro; com `contar`, quantos registros têm cada código curto num
// campo técnico (ex.: tipo_produtos_plano = P/C). Campo sensível ou que pode ter
// dado pessoal nunca é contado. O pedido fica em ixc_sync_config.sondagem_pedido
// e o resultado em sondagem_resultado (a rodada das OS atende e limpa o pedido).
// ============================================================================
import { CAMPO_SENSIVEL } from './_ixc_espelho.js';

// mesmos nomes de campo que a localização trata como pessoais
const PESSOAL = /cpf|cnpj|rg|identidade|ie_|inscricao|^im$|fone|telefone|celular|whatsapp|ramal|email|skype|facebook|website|nome|razao|fantasia|contato|responsavel|endereco|numero|bairro|cep|complemento|referencia|bloco|apartamento|cidade|uf|nascimento|pai|mae|conjuge|dependentes|representante|titular|contador|ref_|emp_|profissao|nacionalidade|naturalidade|sexo|estado_civil|moradia|obs|alerta|conta|agencia|deb_|^pis$|foto|idx|indicado|crm|latitude|longitude|login|cif|mensagem|descricao|historico|linha_digitavel|codigo_barras|nosso_numero|pix/i;
const TABELA = /^[a-z][a-z0-9_]{2,40}$/;
// recursos do IXC que EXECUTAM uma ação em qualquer chamada: listar um deles já seria mandar gravar
// (o "comodato na finalização da OS" respondeu com os campos que faltavam para incluir)
export const ACAO_DO_IXC = /(_novo|_fechar|_executar|_reagendar|_reagendamento|_analisar|_alterar_setor|_alterar|_ativar_cliente|_encaminhar|_cancelar|_devolver|_devolucao|_baixar|_estornar|_autorizar|_desautorizar|_transferir|_\d{4,})$|_btn_|^(botao|desbloqueio|desconectar|liberacao|liberar|gerar|get|imprimir|enviar|cancelar|devolver|devolucao|baixar|estornar|ativar|autorizar|limpar|su_transf|requisicao_devolucao)_/;
export const MAX_TABELAS = 6;
const MAX_PAGINAS = 5;                  // 5 mil registros por tabela no máximo

// nomes técnicos que esbarram na lista de pessoais ("onu_numero" tem "numero")
const TECNICOS = new Set(['onu_numero']);
export const podeContar = campo => typeof campo === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(campo) && (TECNICOS.has(campo) || (!PESSOAL.test(campo) && !CAMPO_SENSIVEL.test(campo)));
// só código curto aparece como chave da contagem; o resto vira "(outro)"
const codigo = v => { const s = v == null ? '' : String(v).trim(); return /^[A-Za-z0-9_.,-]{0,12}$/.test(s) ? s : '(outro)'; };
// o formato do valor, sem o valor: letra vira A, dígito vira 9 ("0/1/3" → "9/9/9")
export const formato = v => { const s = v == null ? '' : String(v).trim(); return s.replace(/[A-Za-zÀ-ÿ]/g, 'A').replace(/\d/g, '9').slice(0, 24); };
const maiores = (m, n) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));

/* A grade "ONUs não autorizadas" devolve linhas { id, cell: [...] }: o id é um
   mapa do PHP em base64 (ID da OLT, SLOT, PON, MAC...). Daqui saem só os NOMES
   das chaves e o formato de cada célula. */
export function chavesDoIdDaGrade(id) {
  try {
    const txt = Buffer.from(String(id || ''), 'base64').toString('utf8');
    return [...new Set([...txt.matchAll(/s:\d+:"([^"]{1,30})";/g)].map(m => m[1]).filter(k => /^[A-Z_]{2,20}$/.test(k)))].slice(0, 30);
  } catch { return []; }
}
async function sondarPendentes(io, olt) {
  if (!/^[1-9]\d{0,8}$/.test(String(olt || ''))) return { erro: 'OLT inválida' };
  if (typeof io.ixcGrade !== 'function') return { erro: 'leitura da grade indisponível' };
  const d = await io.ixcGrade('fh_onu_nao_autorizadas', { olt: String(olt) });
  const linhas = Array.isArray(d && d.registros) ? d.registros : Array.isArray(d && d.rows) ? d.rows : Array.isArray(d) ? d : [];
  const r = { chaves_da_resposta: d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d).sort() : [], tipo: (d && d.type) || null,
    total: d && d.total != null ? String(d.total).slice(0, 8) : null, linhas: linhas.length,
    mensagem: d && d.message ? String(d.message).replace(/<[^>]+>/g, ' ').replace(/\d{6,}/g, '(número)').slice(0, 160) : null };
  const l = linhas[0];
  if (l && typeof l === 'object') {
    r.campos = Object.keys(l).sort();
    if (Array.isArray(l.cell)) { r.celulas = l.cell.length; r.formato_celulas = l.cell.map(formato); r.chaves_do_id = chavesDoIdDaGrade(l.id); }
    else r.formatos = Object.fromEntries(Object.keys(l).filter(podeContar).slice(0, 30).map(k => [k, formato(l[k])]));
  }
  return r;
}

/* Onde está a localização de uma OS: no próprio chamado, no login dela ou no
   cadastro do cliente, e qual delas o moviTec mostra (a cópia do cadastro, com
   a marca de "fixada pelo técnico"). Sai só a DISTÂNCIA em metros entre os
   pontos, a origem do endereço (código curto) e as horas de atualização:
   nenhuma coordenada, nenhum endereço. */
const coordDe = r => {
  const la = Number(String((r && r.latitude) ?? '').replace(',', '.')), lo = Number(String((r && r.longitude) ?? '').replace(',', '.'));
  return Number.isFinite(la) && Number.isFinite(lo) && la !== 0 && lo !== 0 && Math.abs(la) <= 90 && Math.abs(lo) <= 180 ? { la, lo } : null;
};
const metros = (a, b) => {
  if (!a || !b) return null;
  const t = x => x * Math.PI / 180, dLa = t(b.la - a.la), dLo = t(b.lo - a.lo);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(t(a.la)) * Math.cos(t(b.la)) * Math.sin(dLo / 2) ** 2;
  return Math.round(2 * 6371e3 * Math.asin(Math.sqrt(h)));
};
const horaIxc = r => { const s = String((r && r.ultima_atualizacao) || '').trim(); return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) && !s.startsWith('0000') ? s : null; };
export async function sondarLocalizacaoDaOs(io, osId) {
  const idOk = v => /^[1-9]\d{0,9}$/.test(String(v ?? ''));
  if (!idOk(osId)) return { erro: 'OS inválida' };
  const um = async (t, id) => {
    if (!idOk(id)) return null;
    const v = await io.ixcListar(t, { qtype: `${t}.id`, query: String(id), oper: '=' }, { paginas: 1, rp: 1 });
    return (v && v.registros && v.registros[0]) || null;
  };
  const os = await um('su_oss_chamado', osId);
  if (!os) return { erro: 'OS não encontrada no IXC' };
  const [login, cli] = await Promise.all([um('radusuarios', os.id_login).catch(() => null), um('cliente', os.id_cliente).catch(() => null)]);
  let copia = null;
  if (typeof io.sb === 'function' && idOk(os.id_cliente)) {
    const l = await io.sb(`clientes?ixc_id=eq.${String(os.id_cliente)}&select=latitude,longitude,coord_fixada&limit=1`).catch(() => null);
    copia = (Array.isArray(l) && l[0]) || null;
  }
  const p = { os: coordDe(os), login: coordDe(login), cliente: coordDe(cli), copia: coordDe(copia) };
  return {
    origem_endereco: codigo(os.origem_endereco), status: codigo(os.status),
    tem: { os: !!p.os, login: !!p.login, cliente: !!p.cliente, copia: !!p.copia, login_achado: !!login },
    copia_fixada: copia ? copia.coord_fixada === true : null,
    distancias_m: {
      os_login: metros(p.os, p.login), os_cliente: metros(p.os, p.cliente), login_cliente: metros(p.login, p.cliente),
      copia_os: metros(p.copia, p.os), copia_login: metros(p.copia, p.login), copia_cliente: metros(p.copia, p.cliente),
    },
    atualizado: { os: horaIxc(os), login: horaIxc(login), cliente: horaIxc(cli) },
  };
}

/* O mesmo para um cliente: o ponto do cadastro no IXC, o da cópia (o que o
   moviTec mostra) e o último enviado pelo técnico ao IXC. Só distâncias e
   datas — para saber se uma localização fixada que difere do IXC foi mudada
   lá depois do envio (e quanto). */
export async function sondarLocalizacaoDoCliente(io, ixcId) {
  if (!/^[1-9]\d{0,9}$/.test(String(ixcId ?? ''))) return { erro: 'cliente inválido' };
  const v = await io.ixcListar('cliente', { qtype: 'cliente.id', query: String(ixcId), oper: '=' }, { paginas: 1, rp: 1 });
  const cli = (v && v.registros && v.registros[0]) || null;
  if (!cli) return { erro: 'cliente não encontrado no IXC' };
  let copia = null, envio = null;
  if (typeof io.sb === 'function') {
    const l = await io.sb(`clientes?ixc_id=eq.${String(ixcId)}&select=latitude,longitude,coord_fixada&limit=1`).catch(() => null);
    copia = (Array.isArray(l) && l[0]) || null;
    const a = await io.sb(`ixc_acoes?acao=eq.localizacao&status=eq.feita&ixc_cliente_id=eq.${String(ixcId)}&select=feita_em,resposta&order=id.desc&limit=1`).catch(() => null);
    envio = (Array.isArray(a) && a[0]) || null;
  }
  const ponto = o => (o && o.lat != null ? { latitude: o.lat, longitude: o.lng } : null);
  const r0 = (envio && envio.resposta) || {};
  const p = { ixc: coordDe(cli), copia: coordDe(copia), enviado: coordDe(ponto(r0.depois)), antes: coordDe(ponto(r0.antes)) };
  // os logins do cliente têm ponto próprio no IXC: o envio do técnico só grava no cadastro
  const lg = await io.ixcListar('radusuarios', { qtype: 'radusuarios.id_cliente', query: String(ixcId), oper: '=' }, { paginas: 1, rp: 20 }).catch(() => null);
  const logins = ((lg && lg.registros) || []).map(coordDe).filter(Boolean);
  const menor = (a, lista) => { const d = lista.map(l => metros(a, l)).filter(x => x != null); return d.length ? Math.min(...d) : null; };
  const arred = m => (m == null ? null : Math.round(m * 100) / 100);
  return {
    copia_fixada: copia ? copia.coord_fixada === true : null,
    tem: { ixc: !!p.ixc, copia: !!p.copia, enviado: !!p.enviado, antes_do_envio: !!p.antes, logins_com_ponto: logins.length },
    distancias_m: {
      ixc_copia: arred(metros(p.ixc, p.copia)), ixc_enviado: arred(metros(p.ixc, p.enviado)), copia_enviado: arred(metros(p.copia, p.enviado)),
      // o IXC voltou ao ponto de antes do envio? e o login, ficou com o ponto antigo?
      ixc_antes_do_envio: arred(metros(p.ixc, p.antes)), antes_enviado: arred(metros(p.antes, p.enviado)),
      ixc_login: arred(menor(p.ixc, logins)), enviado_login: arred(menor(p.enviado, logins)), antes_login: arred(menor(p.antes, logins)),
    },
    atualizado_ixc: horaIxc(cli),
    enviado_em: envio && envio.feita_em ? String(envio.feita_em).slice(0, 16) : null,
  };
}

/* Caixas e contas do financeiro do IXC (tabela "contas"), para conferir com o
   MoviOne: de cada uma só o que a identifica — nome, se está ativa, tipo e
   banco — e quanto recebeu nos últimos dias (títulos baixados em fn_areceber).
   O registro do IXC traz também agência, número da conta, CNPJ, endereço e a
   credencial de integração do banco: passa só pela memória e é reduzido aqui
   aos campos desta lista. Do título só sai a soma por conta.
   Atenção: em fn_movim_finan o id_conta é a conta do PLANO DE CONTAS (ids na
   casa das centenas/milhares), não o caixa — conferido em 18/11/2026. */
// campos do título que podem apontar o caixa/conta da baixa (o primeiro que bater com um id de "contas" vale)
const CAMPOS_CONTA_DA_BAIXA = ['conta_recebimento', 'id_conta'];
const nomeDaConta = v => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!s) return '';
  return /^[\d\s.\-/xX]+$/.test(s) ? '(número)' : s.replace(/\d{5,}/g, '(número)');   // nome que é número de conta não sai
};
const valor = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const reais = n => Math.round(n * 100) / 100;
export async function sondarContasFinanceiro(io, { dias = 30, agora = new Date() } = {}) {
  const d = Math.min(Math.max(parseInt(dias, 10) || 30, 1), 120);
  const v = await io.ixcListar('contas', { qtype: 'contas.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 1, rp: 200 });
  const regs = (v && v.registros) || [];
  const desde = new Date(agora.getTime() - d * 864e5).toISOString().slice(0, 10);
  const ids = new Set(regs.map(r => String(r.id ?? '').trim()).filter(id => /^\d{1,9}$/.test(id)));
  // títulos baixados no período: a soma vai para o caixa/conta que o título aponta
  let titulos = [], erroRec = null;
  try {
    const m = await io.ixcListar('fn_areceber', { qtype: 'fn_areceber.pagamento_data', query: desde, oper: '>=', sortorder: 'asc' }, { paginas: MAX_PAGINAS, rp: 1000 });
    titulos = (m && m.registros) || [];
  } catch (err) { erroRec = String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 160); }
  const uso = new Map(), campo_da_conta = { nenhum: 0 };
  for (const c of CAMPOS_CONTA_DA_BAIXA) campo_da_conta[c] = 0;
  for (const tt of titulos) {
    if (!['R', 'P'].includes(String(tt.status || '').toUpperCase())) continue;     // recebido ou parcial
    const campo = CAMPOS_CONTA_DA_BAIXA.find(c => ids.has(String(tt[c] ?? '').trim()));
    if (!campo) { campo_da_conta.nenhum++; continue; }
    campo_da_conta[campo]++;
    const id = String(tt[campo]).trim();
    const u = uso.get(id) || { recebimentos: 0, recebido: 0, ultimo: null };
    u.recebimentos++; u.recebido += valor(tt.valor_recebido) || valor(tt.pagamento_valor);
    const dt = String(tt.pagamento_data || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && (!u.ultimo || dt > u.ultimo)) u.ultimo = dt;
    uso.set(id, u);
  }
  const contas = regs.map(r => {
    const id = String(r.id ?? '').trim();
    const u = uso.get(id) || { recebimentos: 0, recebido: 0, ultimo: null };
    const aberta = String(r.data_abertura || '');
    return { id: /^\d{1,9}$/.test(id) ? id : '?', nome: nomeDaConta(r.conta), ativo: String(r.ativo || '').toUpperCase() === 'S',
      tipo_conta: codigo(r.tipo_conta), modalidade: codigo(r.modalidade_conta), cod_banco: codigo(r.cod_banco), banco: nomeDaConta(r.razao_banco),
      filial_padrao: codigo(r.filial_padrao), aberta_em: /^\d{4}-\d{2}-\d{2}/.test(aberta) && !aberta.startsWith('0000') ? aberta.slice(0, 10) : null,
      recebimentos: u.recebimentos, recebido: reais(u.recebido), ultimo_recebimento: u.ultimo };
  }).sort((a, b) => (b.ativo - a.ativo) || (b.recebimentos - a.recebimentos) || (Number(a.id) - Number(b.id)));
  return { total: v && v.total != null ? Number(v.total) || regs.length : regs.length, ativas: contas.filter(c => c.ativo).length,
    recebimentos_desde: desde, titulos_lidos: titulos.length, campo_da_conta, erro_recebimentos: erroRec, contas };
}

/* Recebimentos do IXC somados por dia e por conta, para comparar com o que a
   equipe digita no MoviOne. Saem só somas, contagens e números de conta: nada
   de cliente, título, PIX, boleto ou texto. Do título (fn_areceber) vêm as três
   datas (pagamento, baixa e crédito); da baixa (fn_areceber_baixas, filtrada por
   fn_movim_finan), cada entrada, com acréscimo, desconto e o valor líquido. */
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const diaDe = v => { const d = String(v || '').slice(0, 10); return DIA.test(d) && !d.startsWith('0000') ? d : null; };
const temId = v => /^[1-9]\d*$/.test(String(v ?? '').trim());
const somador = campos => {
  const m = new Map();
  return { por(chave, valores) { const x = m.get(chave) || { n: 0, ...Object.fromEntries(campos.map(c => [c, 0])) }; x.n++; for (const c of campos) x[c] += valores[c] || 0; m.set(chave, x); },
    tudo: () => Object.fromEntries([...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, x]) => [k, { n: x.n, ...Object.fromEntries(campos.map(c => [c, reais(x[c])])) }])) };
};
export async function sondarRecebimentos(io, { desde } = {}) {
  if (!DIA.test(String(desde || ''))) return { erro: 'data inválida' };
  const t = await io.ixcListar('fn_areceber', { qtype: 'fn_areceber.pagamento_data', query: desde, oper: '>=', sortorder: 'asc' }, { paginas: MAX_PAGINAS, rp: 1000 });
  const pagos = ((t && t.registros) || []).filter(r => ['R', 'P'].includes(String(r.status || '').toUpperCase()));
  const porData = { pagamento_data: somador(['v']), baixa_data: somador(['v']), credito_data: somador(['v']) }, tipo = somador(['v']), atraso = { baixa: {}, credito: {} };
  for (const r of pagos) {
    const conta = codigo(r.conta_recebimento), v = valor(r.valor_recebido) || valor(r.pagamento_valor), pg = diaDe(r.pagamento_data), venc = diaDe(r.data_vencimento);
    for (const c of Object.keys(porData)) porData[c].por(`${diaDe(r[c]) || 'sem data'}|${conta}`, { v });
    for (const [k, c] of [['baixa', 'baixa_data'], ['credito', 'credito_data']]) { const d = diaDe(r[c]), n = d && pg ? Math.round((Date.parse(d) - Date.parse(pg)) / 864e5) : 'sem data', q = typeof n === 'number' && Math.abs(n) > 5 ? 'mais de 5' : String(n); atraso[k][q] = (atraso[k][q] || 0) + 1; }
    // o que é: venda (tem saída de produto), avulso (sem contrato) ou mensalidade do mês ou de mês anterior
    const que = temId(r.id_saida) ? 'venda' : temId(r.id_contrato_avulso) || !temId(r.id_contrato) ? 'avulso' : venc && pg && venc.slice(0, 7) < pg.slice(0, 7) ? 'mensalidade de mes anterior' : 'mensalidade do mes ou adiantada';
    tipo.por(`${(pg || '').slice(0, 7)}|${que}`, { v });
  }
  const b = await io.ixcListar('fn_areceber_baixas', { qtype: 'fn_movim_finan.data', query: desde, oper: '>=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: MAX_PAGINAS, rp: 1000 });
  const linhas = ((b && b.registros) || []).filter(r => temId(r.id_receber)), baixas = somador(['credito', 'liquido', 'acrescimo', 'desconto', 'desconto_adicional']);
  for (const r of linhas) baixas.por(`${diaDe(r.data) || 'sem data'}|${codigo(r.conta_)}`, { credito: valor(r.credito), liquido: valor(r.valor_liquido_recebido), acrescimo: valor(r.vacrescimo), desconto: valor(r.vdesconto), desconto_adicional: valor(r.descontos_adicionais) });
  return { desde, titulos: pagos.length, por_pagamento: porData.pagamento_data.tudo(), por_baixa: porData.baixa_data.tudo(), por_credito: porData.credito_data.tudo(), dias_ate: atraso, tipos: tipo.tudo(),
    baixas: { total_no_ixc: Number((b && b.total) || 0), lidas: ((b && b.registros) || []).length, recebimentos: linhas.length, por_dia: baixas.tudo() } };
}
/* O movimento de uma conta do razão do IXC (a do banco): entradas e saídas por
   tipo de lançamento, mês a mês e, desde a data pedida, dia a dia; e o saldo.
   Só somas. Com `linhas`, também cada lançamento desde a data pedida, para achar
   qual falta ou sobra ao comparar com o MoviOne: número, dia, tipo, valores e os
   números do título e da transferência. O histórico (que tem nome) não sai. */
const MAX_LINHAS = 2500;
export async function sondarMovimentoDaConta(io, { razao, desde, linhas } = {}) {
  if (!temId(razao) || !DIA.test(String(desde || ''))) return { erro: 'conta ou data inválida' };
  const v = await io.ixcListar('fn_movim_finan', { qtype: 'fn_movim_finan.id_conta', query: String(razao), oper: '=', sortname: 'fn_movim_finan.id', sortorder: 'asc' }, { paginas: 20, rp: 1000 });
  const numero = x => (temId(x) ? Number(x) : 0), cada = [];
  const regs = (v && v.registros) || [], mes = somador(['credito', 'debito']), dia = somador(['credito', 'debito']), total = { credito: 0, debito: 0 }, antes = { credito: 0, debito: 0 };
  for (const r of regs) {
    const d = diaDe(r.data) || 'sem data', x = { credito: valor(r.credito), debito: valor(r.debito) }, tp = codigo(r.tipo_lanc) + (temId(r.id_fn_tranferencia_caixa) ? ' transferencia' : '');
    total.credito += x.credito; total.debito += x.debito; mes.por(`${d.slice(0, 7)}|${tp}`, x);
    if (d >= desde) dia.por(`${d}|${tp}`, x); else { antes.credito += x.credito; antes.debito += x.debito; }
    if (linhas === true && d >= desde) cada.push([numero(r.id), d, codigo(r.tipo_lanc), reais(x.debito), reais(x.credito), numero(r.id_pagar), numero(r.id_receber), numero(r.id_fn_tranferencia_caixa), numero(r.id_movim_finan)]);
  }
  return { razao: String(razao), total_no_ixc: Number((v && v.total) || 0), lidos: regs.length, saldo: { credito: reais(total.credito), debito: reais(total.debito) }, antes_de_desde: { credito: reais(antes.credito), debito: reais(antes.debito) },
    ...(linhas === true ? { linhas: cada.slice(-MAX_LINHAS), linhas_ao_todo: cada.length } : { por_mes: mes.tudo(), por_dia: dia.tudo() }) };
}

/* De quanto em quanto tempo o IXC atualiza o que cada cliente ligado baixou e
   enviou? Lê duas vezes, com uma espera no meio, os logins ligados (radusuarios)
   e as sessões mais novas do Radius (radacct). Do registro, que tem senha e
   endereço, só entram na conta os contadores, as horas e o concentrador. Saem só
   contagens por faixa: nenhum login, cliente, IP ou número de sessão. */
const horaLocal = v => { const s = String(v || '').trim().replace('T', ' '); return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) && !s.startsWith('0000') ? Date.parse(s.replace(' ', 'T') + '-03:00') : null; };
const FAIXAS_SEG = [[30, 'ate 30 s'], [60, 'ate 1 min'], [120, 'ate 2 min'], [300, 'ate 5 min'], [600, 'ate 10 min'], [900, 'ate 15 min'], [1800, 'ate 30 min'], [3600, 'ate 1 h'], [21600, 'ate 6 h'], [86400, 'ate 1 dia']];
const faixaSeg = n => (!Number.isFinite(n) ? 'sem valor' : n < -120 ? 'no futuro' : (FAIXAS_SEG.find(([t]) => n <= t) || [0, 'mais de 1 dia'])[1]);
const contador = () => { const m = {}; return { soma: k => { m[k] = (m[k] || 0) + 1; }, tudo: () => maiores(m, 15) }; };
const redeDoIp = v => { const s = String(v || '').trim(), p = s.split('.').map(Number); if (p.length !== 4 || p.some(x => !(x >= 0 && x <= 255))) return s ? 'nome' : 'vazio';
  return p[0] === 10 || (p[0] === 172 && p[1] > 15 && p[1] < 32) || (p[0] === 192 && p[1] === 168) ? 'interno' : p[0] === 100 && p[1] > 63 && p[1] < 128 ? 'cgnat' : p[0] === 127 ? 'local' : 'publico'; };
const inteiroDe = v => { const n = Number(String(v ?? '').trim()); return Number.isFinite(n) && n >= 0 ? n : null; };
export async function sondarConsumo(io, { espera = 20e3, agora = () => Date.now(), dormir = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const logins = async () => {
    const t0 = agora(), v = await io.ixcListar('radusuarios', { qtype: 'radusuarios.online', query: 'S', oper: '=', sortname: 'radusuarios.id', sortorder: 'asc' }, { paginas: 2, rp: 500 });
    return { em: agora(), ms: agora() - t0, regs: new Map(((v && v.registros) || []).map(r => [String(r.id), { d: inteiroDe(r.download_atual), u: inteiroDe(r.upload_atual), at: horaLocal(r.ultima_atualizacao), t: formato(r.tempo_conectado),
      conc: `${codigo(r.id_concentrador)}|${String(r.concentrador || '').replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 24)}|${redeDoIp(r.ip_concentrador)}` }])) };
  };
  const sessoes = async () => {
    const t0 = agora(), v = await io.ixcListar('radacct', { qtype: 'radacct.radacctid', query: '0', oper: '>', sortname: 'radacct.radacctid', sortorder: 'desc' }, { paginas: 1, rp: 500 });
    return { em: agora(), ms: agora() - t0, total: (v && v.total) || 0, campos: v && v.registros && v.registros[0] ? Object.keys(v.registros[0]).filter(k => /^acct(update|interval|session|start|stop|in|out)/.test(k)).sort() : [],
      regs: new Map(((v && v.registros) || []).map(r => [String(r.radacctid ?? r.id), { d: inteiroDe(r.acctoutputoctets), u: inteiroDe(r.acctinputoctets), at: horaLocal(r.acctupdatetime), ini: horaLocal(r.acctstarttime), aberta: !horaLocal(r.acctstoptime), dura: inteiroDe(r.acctsessiontime),
        cada: inteiroDe(r.acctinterval), nas: redeDoIp(r.nasipaddress), porta: codigo(r.nasporttype) }])) };
  };
  const tenta = async f => { try { return await f(); } catch (err) { return { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 160) }; } };
  const resumo = (a, b, abertas) => {
    if (a.erro) return { erro: a.erro };
    const idade = contador(), out = { lidos: a.regs.size, ms: a.ms };
    let mudou = 0, vistos = 0; const deltas = [];
    for (const [id, x] of a.regs) {
      if (abertas && !x.aberta) continue;
      idade.soma(x.at == null ? 'sem hora' : faixaSeg((a.em - x.at) / 1000));
      const y = b && !b.erro && b.regs.get(id);
      if (y) { vistos++; if (y.d !== x.d || y.u !== x.u) { mudou++; deltas.push((y.d - x.d) + (y.u - x.u)); } }
    }
    deltas.sort((p, q) => p - q);
    return { ...out, idade_do_contador: idade.tudo(), segunda_leitura: b && !b.erro ? { depois_de_s: Math.round((b.em - a.em) / 1000), vistos, mudaram: mudou, mediana_bytes: deltas.length ? deltas[deltas.length >> 1] : null } : { erro: (b && b.erro) || 'não leu' } };
  };
  const [l1, s1] = [await tenta(logins), await tenta(sessoes)];
  await dormir(espera);
  const [l2, s2] = [await tenta(logins), await tenta(sessoes)];
  const r = { logins: resumo(l1, l2), sessoes: resumo(s1, s2, true) };
  if (!l1.erro) {
    const conc = contador(), tempo = contador(); let com = 0;
    for (const x of l1.regs.values()) { conc.soma(x.conc); tempo.soma(x.t || 'vazio'); if (x.d != null && x.u != null && x.d + x.u > 0) com++; }
    Object.assign(r.logins, { com_contador: com, concentradores: conc.tudo(), formato_do_tempo: tempo.tudo() });
  }
  if (!s1.erro) {
    const cada = contador(), nas = contador(), porta = contador(), abertas = [...s1.regs.values()].filter(x => x.aberta);
    for (const x of abertas) { cada.soma(x.cada == null ? 'vazio' : x.cada === 0 ? 'zero' : faixaSeg(x.cada)); nas.soma(x.nas); porta.soma(x.porta || 'vazio'); }
    Object.assign(r.sessoes, { total_no_ixc: s1.total, abertas: abertas.length, campos: s1.campos, intervalo_entre_leituras: cada.tudo(), nas: nas.tudo(), tipo_de_porta: porta.tudo() });
  }
  return r;
}

/* Que tipo de cobrança é? Conta, num campo de texto, em quantos registros cada
   palavra PEDIDA aparece, e diz por número de registro quais dessas palavras ele
   tem. Do texto não sai nada: só as palavras da lista de quem pede. */
const semAcento = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export async function sondarPalavras(io, { palavras, tabela, textos, filtro, ordem } = {}) {
  const lista = [...new Set((Array.isArray(palavras) ? palavras : []).map(semAcento).filter(p => /^[a-z ]{3,16}$/.test(p)))].slice(0, 40);
  const campos = (Array.isArray(textos) ? textos : []).filter(c => /^[a-z0-9_]{2,40}$/.test(String(c)) && !CAMPO_SENSIVEL.test(c)).slice(0, 6);
  if (!TABELA.test(String(tabela || '')) || !lista.length || !campos.length) return { erro: 'pedido inválido' };
  const f = filtro && /^[a-z0-9_.]{3,80}$/.test(String(filtro.qtype || '')) ? { qtype: filtro.qtype, query: String(filtro.query ?? '').slice(0, 40), oper: ['=', '>', '>=', '<', '<='].includes(filtro.oper) ? filtro.oper : '=' } : { qtype: `${tabela}.id`, query: '0', oper: '>' };
  const v = await io.ixcListar(tabela, { ...f, sortname: /^[a-z0-9_.]{3,80}$/.test(String(ordem || '')) ? ordem : `${tabela}.id`, sortorder: 'desc' }, { paginas: 1, rp: 300 });
  const regs = (v && v.registros) || [], out = { total: v ? v.total : 0, lidos: regs.length, colunas: regs[0] ? Object.keys(regs[0]).sort() : [], campos: {}, por_registro: {} };
  for (const c of campos) {
    const n = Object.fromEntries(lista.map(p => [p, 0])); let cheios = 0, nenhuma = 0;
    for (const r of regs) {
      const x = semAcento(r[c]); if (!x.trim()) continue; cheios++;
      const tem = lista.filter(p => x.includes(p)); for (const p of tem) n[p]++; if (!tem.length) nenhuma++;
      if (tem.length && temId(r.id)) out.por_registro[r.id] = [...new Set([...(out.por_registro[r.id] || []), ...tem])];
    }
    out.campos[c] = { preenchidos: cheios, sem_nenhuma: nenhuma, palavras: Object.fromEntries(Object.entries(n).filter(([, q]) => q)) };
  }
  return out;
}

/* O que foi vendido em cada título avulso: o título aponta para a venda
   (id_saida), e os itens dela estão em movimento_produtos. Sai só o código do
   produto de cada título pedido. */
export async function sondarItensDosTitulos(io, { itens_dos_titulos: pedidos } = {}) {
  const ids = [...new Set((Array.isArray(pedidos) ? pedidos : []).map(x => String(x)).filter(temId))].slice(0, 60), out = { titulos: {}, colunas: [], erros: {} };
  const um = async id => {
    try {
      const v = await io.ixcListar('fn_areceber', { qtype: 'fn_areceber.id', query: id, oper: '=' }, { paginas: 1, rp: 1 }), r = ((v && v.registros) || [])[0];
      if (!r || !temId(r.id_saida)) { out.titulos[id] = null; return; }
      const m = await io.ixcListar('movimento_produtos', { qtype: 'movimento_produtos.id_saida', query: String(r.id_saida), oper: '=', sortname: 'movimento_produtos.id', sortorder: 'asc' }, { paginas: 1, rp: 20 }), l = (m && m.registros) || [];
      if (l[0] && !out.colunas.length) out.colunas = Object.keys(l[0]).sort();
      out.titulos[id] = l.map(x => codigo(x.id_produto));
    } catch (err) { const k = String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 120); out.erros[k] = (out.erros[k] || 0) + 1; }
  };
  for (let i = 0; i < ids.length; i += 4) await Promise.all(ids.slice(i, i + 4).map(um));
  return out;
}

/* Comodatos com patrimônio: o que a tela do IXC copia do cadastro do patrimônio para o
   lançamento (série, MAC, número), e como fica a situação do patrimônio em cada caso.
   Só leitura e só contagem: nenhuma série, MAC ou cliente sai daqui. */
export async function sondarComodatosComPatrimonio(io) {
  const [mv, pv] = await Promise.all([
    io.ixcListar('cliente_contrato_comodato', { qtype: 'movimento_produtos.id_patrimonio', query: '0', oper: '>', sortname: 'movimento_produtos.id', sortorder: 'asc' }, { paginas: 5, rp: 1000 }),
    io.ixcListar('patrimonio', { qtype: 'patrimonio.id', query: '0', oper: '>', sortorder: 'asc' }, { paginas: 5, rp: 1000 })]);
  const movs = (mv && mv.registros) || [], pats = new Map(((pv && pv.registros) || []).map(p => [String(p.id), p]));
  const limpo = v => String(v ?? '').trim().toUpperCase(), vazio = v => !limpo(v) || /^0+$/.test(limpo(v));
  const pares = [['numero_patrimonial', 'serial'], ['numero_serie', 'serial'], ['numero_serie', 'serial_fornecedor'], ['mac', 'id_mac'], ['mac', 'serial'], ['numero_patrimonial', 'nro_patrimonio'], ['numero_patrimonial', 'cod_patrimonio'], ['numero_patrimonial', 'id'], ['patrimonio', 'id'], ['patrimonio', 'serial'], ['patrimonio', 'descricao']];
  const conta = {}, situacoes = {}, soma = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const emprestimos = movs.filter(m => limpo(m.tipo) === 'S');
  for (const m of emprestimos) {
    const p = pats.get(String(m.id_patrimonio));
    for (const [a, b] of pares) soma(conta[`${a} x ${b}`] = conta[`${a} x ${b}`] || {}, !p ? 'sem cadastro' : vazio(m[a]) && vazio(p[b]) ? 'os dois vazios' : vazio(m[a]) ? 'vazio no comodato' : vazio(p[b]) ? 'vazio no patrimônio' : limpo(m[a]) === limpo(p[b]) ? 'igual' : 'diferente');
    soma(situacoes, `comodato ${codigo(m.status_comodato)} | patrimônio ${codigo(p && p.situacao)} | qtd ${Number(m.qtde_saida) || 0} | produto ${codigo(m.tipo_produto)}`);
  }
  return { lancamentos: movs.length, emprestimos: emprestimos.length, patrimonios: pats.size, conta, situacoes,
    campos_patrimonio: pats.size ? Object.keys([...pats.values()][0]).sort() : [], campos_comodato: movs[0] ? Object.keys(movs[0]).sort() : [] };
}

/* Pedido: [{ tabela, contar?: [campos], filtro?: { qtype, query, oper }, ordem? }]
   ou { contas_financeiro: true, dias? } para os caixas e contas do financeiro,
   { recebimentos_desde: 'aaaa-mm-dd' } para os recebimentos somados por dia e conta,
   { movimento_razao: id, desde: 'aaaa-mm-dd', linhas?: true } para o movimento de uma conta do razão,
   { consumo: true } para o ritmo com que o IXC atualiza o consumo dos clientes ligados. */
/* O usuário da API pode INCLUIR no contas a pagar do IXC? Teste sem criar
   nada: um POST em fn_apagar SEM NENHUM CAMPO. Com permissão, o IXC recusa
   pelos campos obrigatórios (fornecedor, valor, vencimento...); sem permissão,
   recusa pela permissão ("não está disponível", "sem permissão"). Se, contra
   tudo, aceitar e devolver um id, o título vazio é apagado na hora por esse id.
   Sai só o status, o tipo e a mensagem do IXC (sem números longos). */
const limparMsgIxc = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\d{6,}/g, '(número)').trim().slice(0, 200);
const msgIxc = r => limparMsgIxc((r.d && (r.d.message || r.d.valor || r.d.mensagem)) || (r.d ? '' : r.txt));
export async function sondarPermissaoPagar(io) {
  if (typeof io.ixcPagarHttp !== 'function') return { erro: 'gravação do pagar indisponível nesta rodada' };
  const r = await io.ixcPagarHttp('POST', 'fn_apagar', {});
  const d = r.d || {};
  const id = Number(d.id ?? d.ret);
  const out = { http: r.status, tipo: d.type ? String(d.type).slice(0, 20) : null, mensagem: msgIxc(r) };
  if (String(d.type || '').toLowerCase() === 'success' || (Number.isInteger(id) && id > 0)) {
    out.criou_titulo_vazio = true;
    if (Number.isInteger(id) && id > 0) {
      const x = await io.ixcPagarHttp('DELETE', `fn_apagar/${id}`);
      out.apagado = { http: x.status, tipo: (x.d && x.d.type) || null, mensagem: msgIxc(x) };
    }
    out.conclusao = 'grava: o IXC aceitou até um título vazio (apagado em seguida)';
  } else if (/permiss|autoriza|negad|dispon[ií]vel|bloque|acesso/i.test(out.mensagem)) {
    out.conclusao = 'sem permissão para incluir no contas a pagar';
  } else if (!r.d || r.status >= 500) {
    out.conclusao = 'resposta inesperada do IXC (ver mensagem)';
  } else {
    out.conclusao = 'pode incluir: o IXC recusou só pelos campos obrigatórios';
  }
  return out;
}

export async function sondarIxc(io, pedido, { agora = new Date() } = {}) {
  const itens = (Array.isArray(pedido) ? pedido : []).slice(0, MAX_TABELAS);
  const tabelas = {};
  for (const it of itens) {
    if (it && it.permissao_pagar === true) {
      try { tabelas.permissao_pagar = await sondarPermissaoPagar(io); }
      catch (err) { tabelas.permissao_pagar = { erro: limparMsgIxc((err && err.message) || err) }; }
      continue;
    }
    if (it && it.contas_financeiro === true) {
      try { tabelas.contas_financeiro = await sondarContasFinanceiro(io, { dias: it.dias, agora }); }
      catch (err) { tabelas.contas_financeiro = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && (it.recebimentos_desde != null || it.movimento_razao != null)) {
      const k = it.recebimentos_desde != null ? 'recebimentos' : `movimento_${String(it.movimento_razao).replace(/\D/g, '').slice(0, 9)}`;
      try { tabelas[k] = it.recebimentos_desde != null ? await sondarRecebimentos(io, { desde: it.recebimentos_desde }) : await sondarMovimentoDaConta(io, { razao: it.movimento_razao, desde: it.desde, linhas: it.linhas }); }
      catch (err) { tabelas[k] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && it.consumo === true) {
      try { tabelas.consumo = await sondarConsumo(io); }
      catch (err) { tabelas.consumo = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && it.comodatos_patrimonio === true) {
      try { tabelas.comodatos_patrimonio = await sondarComodatosComPatrimonio(io); }
      catch (err) { tabelas.comodatos_patrimonio = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && Array.isArray(it.itens_dos_titulos)) {
      try { tabelas.itens_dos_titulos = await sondarItensDosTitulos(io, it); }
      catch (err) { tabelas.itens_dos_titulos = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && Array.isArray(it.palavras)) {
      const k = `palavras_${String(it.tabela || '').slice(0, 40)}`;
      try { tabelas[k] = await sondarPalavras(io, it); }
      catch (err) { tabelas[k] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && it.localizacao_cliente != null) {
      const k = `localizacao_cliente_${String(it.localizacao_cliente).replace(/\D/g, '').slice(0, 10)}`;
      try { tabelas[k] = await sondarLocalizacaoDoCliente(io, it.localizacao_cliente); }
      catch (err) { tabelas[k] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && it.localizacao_os != null) {
      const k = `localizacao_os_${String(it.localizacao_os).replace(/\D/g, '').slice(0, 10)}`;
      try { tabelas[k] = await sondarLocalizacaoDaOs(io, it.localizacao_os); }
      catch (err) { tabelas[k] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    if (it && it.pendentes_olt != null) {
      try { tabelas[`onus_pendentes_olt_${String(it.pendentes_olt).slice(0, 9)}`] = await sondarPendentes(io, it.pendentes_olt); }
      catch (err) { tabelas[`onus_pendentes_olt_${String(it.pendentes_olt).slice(0, 9)}`] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) }; }
      continue;
    }
    const t = String((it && it.tabela) || '');
    if (!TABELA.test(t)) { tabelas[t || '?'] = { erro: 'nome de tabela inválido' }; continue; }
    if (ACAO_DO_IXC.test(t)) { tabelas[t] = { erro: 'é uma ação do IXC, não uma lista: não consulto' }; continue; }
    const f = it.filtro && typeof it.filtro === 'object' ? it.filtro : null;
    const filtro = f && /^[a-z0-9_.]{3,80}$/.test(String(f.qtype || '')) && ['=', '>', '<', '>=', '<=', '!=', 'L'].includes(f.oper || '=')
      ? { qtype: String(f.qtype), query: String(f.query ?? '').slice(0, 40), oper: f.oper || '=' }
      : { qtype: `${t}.id`, query: '0', oper: '>' };
    // a ordem vai pela tabela do filtro: há recurso cujo SQL usa outro nome
    // (cliente_contrato_comodato filtra e ordena por "movimento_produtos.*")
    const ordem = it.ordem && /^[a-z0-9_.]{3,80}$/.test(String(it.ordem)) ? String(it.ordem) : `${filtro.qtype.split('.')[0]}.id`;
    const contar = (Array.isArray(it.contar) ? it.contar : []).filter(podeContar).slice(0, 10);
    // combinações de campos técnicos (ex.: OLT × perfil × VLAN) e formato dos valores
    const cruzar = (Array.isArray(it.cruzar) ? it.cruzar : []).map(g => (Array.isArray(g) ? g : []).filter(podeContar).slice(0, 5)).filter(g => g.length >= 2).slice(0, 4);
    const formatos = (Array.isArray(it.formatos) ? it.formatos : []).filter(podeContar).slice(0, 10);
    const tudo = contar.length || cruzar.length || formatos.length || it.preenchidos === true;
    try {
      const v = await io.ixcListar(t, { ...filtro, sortname: ordem, sortorder: 'asc' }, { paginas: tudo ? MAX_PAGINAS : 1, rp: tudo ? 1000 : 1 });
      const regs = (v && v.registros) || [];
      const r = { total: v ? v.total : 0, lidos: regs.length, campos: regs[0] ? Object.keys(regs[0]).sort() : [] };
      if (contar.length) {
        r.contagem = {};
        for (const c of contar) {
          const m = {};
          for (const reg of regs) { const k = codigo(reg[c]); m[k] = (m[k] || 0) + 1; }
          r.contagem[c] = m;
        }
        const ignorados = (Array.isArray(it.contar) ? it.contar : []).filter(c => !podeContar(c));
        if (ignorados.length) r.nao_contados = ignorados.map(String).slice(0, 10);
      }
      if (cruzar.length) {
        r.cruzado = {};
        for (const g of cruzar) {
          const m = {};
          for (const reg of regs) { const k = g.map(c => codigo(reg[c])).join(' | '); m[k] = (m[k] || 0) + 1; }
          r.cruzado[g.join(' | ')] = maiores(m, 60);
        }
      }
      if (formatos.length) {
        r.formatos = {};
        for (const c of formatos) {
          const m = {};
          for (const reg of regs) { const k = formato(reg[c]); m[k] = (m[k] || 0) + 1; }
          r.formatos[c] = maiores(m, 12);
        }
      }
      // em quantos registros cada campo vem preenchido (só o nome do campo e a conta)
      if (it.preenchidos === true) {
        r.preenchidos = {};
        for (const c of r.campos) r.preenchidos[c] = regs.filter(reg => reg[c] != null && String(reg[c]).trim() !== '' && String(reg[c]).trim() !== '0').length;
      }
      tabelas[tabelas[t] ? `${t}#${Object.keys(tabelas).length}` : t] = r;
    } catch (err) {
      tabelas[tabelas[t] ? `${t}#${Object.keys(tabelas).length}` : t] = { erro: String((err && err.message) || err).replace(/\d{6,}/g, '(número)').slice(0, 200) };
    }
  }
  return { em: agora.toISOString(), tabelas };
}
