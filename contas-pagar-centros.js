/* Centros de custo do Contas a Pagar: quanto custam cada bairro, cada projeto de rede e os
   chamados. Uma regra diz para onde o gasto vai (empresa, assinantes, OS, fibra, um bairro ou um
   projeto) e a conta é repartida na hora, em centavos inteiros: a soma das partes é sempre o
   valor da conta. Aqui nenhuma conta muda e nada vai ao IXC. */
(function (raiz) {
  'use strict';
  const D = raiz.ContasPagarDados;
  if (!D) return;

  // ---------- a conta, sem tela ----------
  const CEM = 10000, OUTRAS = 0;                                            // 100% em pontos-base; a área de quem não está em nenhuma
  const TIPOS = ['Rede', 'Expansão', 'Chamados', 'Despesa local', 'Empresa', 'A classificar'];
  const [REDE, EXPANSAO, CHAMADOS, LOCAL, EMPRESA, SOLTO] = TIPOS.keys();
  const FASES = ['Estudo', 'Em implantação', 'Em ativação', 'Concluído'];
  const JEITOS = { c: 'Custo da empresa', assinantes: 'Dividido pelos assinantes', os: 'Dividido pelas OS', fibra: 'Dividido pela fibra', u: 'A classificar' };
  const DE_REDE = ['4.2', '5.4.4', '5.6', '6.5'];                            // planos que são da rede; o resto, num bairro, é despesa local
  const dentroDe = (codigo, plano) => codigo === plano || codigo.startsWith(plano + '.');
  const { soma } = D, mesDe = t => t.venc.slice(0, 7);
  const pega = (mapa, k, novo) => { if (!mapa.has(k)) mapa.set(k, novo()); return mapa.get(k); };

  // Reparte valor e pago na proporção dos pesos. O resto do arredondamento segue para o próximo,
  // então as somas fecham e nenhuma parte fica com mais pago do que valor.
  function repartir(valor, pago, pesos) {
    let v = valor, p = pago, base = pesos.reduce((s, w) => s + w, 0);
    return pesos.map(w => { const a = base ? Math.round(v * w / base) : 0, b = v ? Math.round(p * a / v) : 0; v -= a; p -= b; base -= w; return { valor: a, pago: b }; });
  }

  // Junta o que veio do banco: a base (só contagens), as áreas, os projetos e as regras.
  function preparar({ base, areas = [], projetos = [], regras = [] }) {
    const ativas = areas.filter(a => a.ativa).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), porBairro = new Map(), porProjeto = new Map();
    for (const a of ativas) { for (const b of a.bairros || []) if (!porBairro.has(b)) porBairro.set(b, a.id); if (a.projeto_ixc && !porProjeto.has(a.projeto_ixc)) porProjeto.set(a.projeto_ixc, a.id); }
    // endereço de cobrança em outra cidade: vale a rede de fibra em que o cliente está ligado
    const areaDe = (bairro, projeto) => porBairro.get(bairro) || (projeto && porProjeto.get(projeto)) || OUTRAS;
    const gente = new Map(), os = new Map(), bairros = new Map(), linhasOs = [];
    for (const x of base.assinantes) { const q = pega(pega(gente, x.m, () => new Map()), areaDe(x.b, x.p), () => ({ n: 0, v: 0 })); q.n += +x.n; q.v += D.cent(x.v); }
    for (const x of base.os) { const area = areaDe(x.b, x.p), q = pega(os, x.m, () => new Map()); q.set(area, (q.get(area) || 0) + +x.n); linhasOs.push({ m: x.m, area, assunto: x.a, n: +x.n }); }
    const fotos = [...gente.keys()].sort(), foto = m => (gente.has(m) ? m : fotos.filter(x => x < m).at(-1) || fotos[0]), ultima = fotos.at(-1);
    for (const x of base.assinantes) if (x.m === ultima) { const q = pega(bairros, x.b, () => ({ nome: x.b, n: 0, area: porBairro.get(x.b) || OUTRAS, conta: areaDe(x.b, x.p) })); q.n += +x.n; }
    const usaOutras = [...gente.values(), ...os.values()].some(q => q.has(OUTRAS)), lista = usaOutras ? [...ativas, { id: OUTRAS, nome: 'Outras localidades', regiao: '', bairros: [] }] : ativas;
    const fibra = new Map(base.fibra.map(x => [x.id, x])), caixas = new Map(base.caixas.map(x => [x.id, x]));
    const ctx = {
      inicio: base.inicio, fotos, lista, area: new Map(lista.map(a => [a.id, a])), projetos: projetos.filter(p => p.ativo), projeto: new Map(projetos.filter(p => p.ativo).map(p => [p.id, p])),
      regras: new Map(regras.map(r => [r.chave, r])), linhasOs, bairros: [...bairros.values()].sort((a, b) => b.n - a.n), redes: base.fibra, projetosIxc: base.caixas,
      assinantesDe: m => gente.get(foto(m)) || new Map(), osDe: m => os.get(m) || new Map(),
      metrosDe: a => (a && a.fibra_id && fibra.has(a.fibra_id) ? +fibra.get(a.fibra_id).metros : 0), redeDe: a => fibra.get(a.fibra_id) || null, caixasDe: a => caixas.get(a.projeto_ixc) || null,
    };
    // quanto cabe a cada área. Mês sem OS e rede sem metros caem na divisão pelos assinantes
    ctx.pesos = (jeito, m) => {
      const os = jeito === 'os' ? [...ctx.osDe(m)] : [], fi = jeito === 'fibra' ? lista.map(a => [a.id, ctx.metrosDe(a)]).filter(x => x[1] > 0) : [];
      return os.length ? { usou: 'os', itens: os } : fi.length ? { usou: 'fibra', itens: fi } : { usou: 'assinantes', itens: [...ctx.assinantesDe(m)].map(([id, q]) => [id, q.n]) };
    };
    return ctx;
  }

  // A regra que vale para a conta: a dela, a da recorrência, a do nome e, por fim, a do plano de
  // contas (a mais específica: 4.2.1 antes de 4.2).
  const SEM_REGRA = { chave: '', destinos: [{ d: 'u', p: CEM }] };
  const chavesDa = t => ['conta:' + t.id, t.serie && t.serie.grupo ? 'serie:' + t.serie.grupo : '', t.nome ? 'nome:' + D.norm(t.nome).slice(0, 160) : ''];
  function regraDoPlano(codigo, regras) {
    for (let c = codigo; c; c = c.includes('.') ? c.slice(0, c.lastIndexOf('.')) : '') if (regras.has('plano:' + c)) return regras.get('plano:' + c);
    return SEM_REGRA;
  }
  function regraDe(t, regras) {
    for (const k of chavesDa(t)) if (k && regras.has(k)) return regras.get(k);
    return regraDoPlano(t.codigo, regras);
  }

  // Uma conta → as partes dela. `cheio` divide também o custo da empresa pelos assinantes.
  function partir(t, ctx, cheio) {
    const regra = regraDe(t, ctx.regras), perto = DE_REDE.some(p => dentroDe(t.codigo, p)) ? REDE : LOCAL, saida = [];
    const poe = (k, area, q, d, usou = '', projeto = null) => { if (q.valor) saida.push({ t, regra, k, area, projeto, d, usou, valor: q.valor, pago: q.pago, aberto: q.valor - q.pago }); };
    repartir(t.valor, t.pago, regra.destinos.map(x => x.p)).forEach((q, i) => {
      const d = regra.destinos[i].d, id = +d.slice(2);
      if (d.startsWith('p:')) { const p = ctx.projeto.get(id); return p ? poe(EXPANSAO, ctx.area.has(p.area_id) ? p.area_id : null, q, d, '', id) : poe(SOLTO, null, q, d); }
      if (d.startsWith('a:')) return ctx.area.has(id) ? poe(perto, id, q, d) : poe(SOLTO, null, q, d);       // área que saiu do cadastro
      if (d === 'u' || (d === 'c' && !cheio)) return poe(d === 'u' ? SOLTO : EMPRESA, null, q, d);
      const w = ctx.pesos(d === 'c' ? 'assinantes' : d, mesDe(t)); if (!w.itens.length) return poe(SOLTO, null, q, d);
      repartir(q.valor, q.pago, w.itens.map(x => x[1])).forEach((z, j) => poe(d === 'c' ? EMPRESA : d === 'os' ? CHAMADOS : perto, w.itens[j][0], z, d, w.usou));
    });
    return saida;
  }
  const mesesDe = (ate, n, inicio) => Array.from({ length: n }, (_, i) => D.mesMais(ate, i + 1 - n)).filter(m => m >= inicio);

  // O período inteiro, pelo vencimento: total, por tipo e por área.
  function calcular(titulos, ctx, { meses, cheio = false, area = '' }) {
    const dentro = new Set(meses), todas = [], so = area === '' ? null : +area;
    for (const t of titulos) if (!t.cancelada && dentro.has(mesDe(t))) for (const p of partir(t, ctx, cheio)) if (so === null || p.area === so) todas.push(p);
    const porTipo = TIPOS.map((nome, k) => { const partes = todas.filter(p => p.k === k); return { nome, k, partes, valor: soma(partes) }; });
    const locais = ctx.lista.filter(a => so === null || a.id === so).map(a => {
      const partes = todas.filter(p => p.area === a.id), tipos = TIPOS.map((_, k) => soma(partes.filter(p => p.k === k))), total = soma(partes), operacao = total - tipos[EXPANSAO];
      const gente = meses.reduce((s, m) => s + ((ctx.assinantesDe(m).get(a.id) || {}).n || 0), 0), os = meses.reduce((s, m) => s + (ctx.osDe(m).get(a.id) || 0), 0), hoje = ctx.assinantesDe(meses.at(-1) || ctx.inicio).get(a.id) || { n: 0, v: 0 };
      return { ...a, partes, tipos, total, operacao, os, assinantes: hoje.n, mensalidades: hoje.v, porAssinante: gente ? Math.round(operacao / gente) : null, gente };
    }).sort((x, y) => y.total - x.total || y.assinantes - x.assinantes);
    return { partes: todas, total: soma(todas), porTipo, locais, os: soma(locais, l => l.os), fora: todas.filter(p => p.area == null), contas: new Set(todas.map(p => p.t)).size,
      // meses em que ainda não há OS: o que seria delas foi dividido pelos assinantes
      semOs: meses.filter(m => todas.some(p => p.d === 'os' && p.usou === 'assinantes' && mesDe(p.t) === m)), semFibra: todas.some(p => p.d === 'fibra' && p.usou === 'assinantes') };
  }

  // Chamados por assunto: o custo do mês repartido igual entre as OS finalizadas nele.
  function chamados(r, ctx, meses) {
    const tipos = new Map(), ids = new Set(r.locais.map(l => l.id)); let resto = 0;
    for (const m of meses) {
      const linhas = ctx.linhasOs.filter(x => x.m === m && ids.has(x.area)), valor = soma(r.porTipo[CHAMADOS].partes.filter(p => mesDe(p.t) === m));
      if (!linhas.length) { resto += valor; continue; }
      repartir(valor, 0, linhas.map(x => x.n)).forEach((q, i) => { const g = pega(tipos, linhas[i].assunto, () => ({ nome: linhas[i].assunto, n: 0, valor: 0 })); g.n += linhas[i].n; g.valor += q.valor; });
    }
    const l = [...tipos.values()].sort((a, b) => b.n - a.n);
    return { tipos: l, os: soma(l, x => x.n), valor: soma(l), resto };
  }
  // tudo o que já foi para um projeto, de qualquer mês até o escolhido
  const acumulado = (id, titulos, ctx, mes) => titulos.filter(t => !t.cancelada && mesDe(t) <= mes && regraDe(t, ctx.regras).destinos.some(x => x.d === 'p:' + id)).flatMap(t => partir(t, ctx, false)).filter(p => p.projeto === id);

  // Vale a pena entrar numa área nova? Conta simples, com a base cheia desde o começo.
  function economia({ capital, imoveis, adesao, mensalidade, porCliente, fixo }) {
    const clientes = Math.floor(imoveis * adesao / CEM), margem = mensalidade - porCliente, sobra = clientes * margem - fixo;
    return { clientes, receita: clientes * mensalidade, sobra, equilibrio: margem > 0 ? Math.ceil(fixo / margem) : null, meses: sobra > 0 ? Math.ceil(capital / sobra) : null };
  }
  const nomeDo = (d, ctx) => JEITOS[d] || (d.startsWith('p:') ? (ctx.projeto.has(+d.slice(2)) ? 'Projeto ' + ctx.projeto.get(+d.slice(2)).nome : 'Projeto que saiu do cadastro') : ctx.area.has(+d.slice(2)) ? ctx.area.get(+d.slice(2)).nome : 'Área que saiu do cadastro');
  const pc = p => (p / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%';
  const dizer = (destinos, ctx) => (destinos.length === 1 ? nomeDo(destinos[0].d, ctx) : destinos.map(x => pc(x.p) + ' ' + nomeDo(x.d, ctx)).join(' · '));
  // o que impede uma divisão feita à mão (texto vazio: pode gravar)
  function impede(destinos, contas = []) {
    if (!destinos.length || destinos.some(x => !Number.isInteger(x.p) || x.p <= 0)) return 'Confira as porcentagens: cada parte precisa ser maior que zero.';
    if (destinos.reduce((s, x) => s + x.p, 0) !== CEM) return 'As partes precisam somar 100%.';
    if (new Set(destinos.map(x => x.d)).size !== destinos.length) return 'O mesmo destino aparece duas vezes. Junte as partes dele.';
    if (contas.some(t => !t.cancelada && repartir(t.valor, t.pago, destinos.map(x => x.p)).some(q => !q.valor))) return 'Com esse valor, alguma parte fica com menos de um centavo.';
    return '';
  }
  const CENTROS = raiz.ContasPagarCentros = { CEM, OUTRAS, TIPOS, REDE, EXPANSAO, CHAMADOS, LOCAL, EMPRESA, SOLTO, FASES, JEITOS, repartir, preparar, regraDe, regraDoPlano, chavesDa, partir, mesesDe, calcular, chamados, acumulado, economia, dizer, impede, pc };

  // ---------- a tela (recebe as peças do Contas a Pagar) ----------
  CENTROS.tela = function (P) {
    const { E, ic, din, bt, bi, elo, opcoes, sel, procura, caixa, selo, vazio, nota, bola, segmentos, rosca, esc, contas, icone, tomCat, janela, janelaAberta, fechar, campo, escolhe, formulario, erro, avisa, titulos, acha, podeMudar, baixar, nomeArq, EXCEL } = P;
    // na ordem dos tipos, para nenhuma cor vizinha se confundir (nem para quem tem daltonismo)
    const CORES = ['#6059ed', '#1eb8a4', '#ffb455', '#589cf9', '#5f6b86', '#ef7098'], EMPILHA = [REDE, EXPANSAO, CHAMADOS, LOCAL, EMPRESA];
    const VISOES = ['Visão geral', 'Redes', 'Expansão', 'Chamados', 'Rateios'], [GERAL, REDES, PROJETOS, OS, RATEIOS] = VISOES.keys();
    Object.assign(E, { ctVisao: GERAL, ctArea: '', ctSpan: 1, ctCheio: false, ctTipo: '', ctBusca: '', ctMais: false, ctGrupos: {}, ctLinhas: 30 });
    let ctx = null, lendo = null, falha = '', lidoEm = 0, r = null, meses = [], grupos = [];

    // ---------- ler ----------
    async function inteira(tabela, ordem) {
      let l = [];
      for (let i = 0; ; i += 1000) { const { data, error } = await sbClient.from(tabela).select('*').order(ordem).range(i, i + 999); if (error) throw error; l = l.concat(data || []); if (!data || data.length < 1000) return l; }
    }
    function carregar() {
      if (lendo) return lendo;
      lendo = (async () => {
        try {
          const [base, areas, projetos, regras] = await Promise.all([sbClient.rpc('centros_base'), inteira('centros_areas', 'id'), inteira('centros_projetos', 'id'), inteira('centros_regras', 'chave')]);
          if (base.error || !base.data) throw base.error || new Error('sem a base');
          ctx = preparar({ base: base.data, areas, projetos, regras }); falha = '';
        } catch (e) { console.warn('[centros de custo]', e); falha = 'Não deu para ler os centros de custo agora.'; }
        lidoEm = Date.now(); lendo = null; P.leu();
      })();
      return lendo;
    }

    // ---------- peças ----------
    const n1 = v => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }), km = m => n1(m / 1000) + ' km', um = (n, a, b) => `${n} ${n === 1 ? a : b}`, gente = n => um(n, 'assinante', 'assinantes');
    const abre = (nome, partes, miolo, cls = '', extra = '') => (partes.length ? bt('ctPartes', grupos.push({ nome, partes }) - 1, miolo, cls, extra) : `<span class="cpg-b cpg-parado ${cls}">${miolo}</span>`);
    const medida = (t, v, s, partes, i, tom) => abre(t, partes, `<span class="cpg-cart-t">${bola(i, tom)}${t}</span><strong>${v}</strong><small>${s}</small>`, 'cpg-med');
    const mini = l => `<div class="cpg-mini4">${l.map(([t, v]) => `<div><small>${t}</small><b>${v}</b></div>`).join('')}</div>`;
    const medidor = (parte, total, cor = '') => `<div class="cpg-medidor"><i style="width:${total ? Math.min(100, 100 * parte / total) : 0}%;${cor}"></i></div>`;
    const cada = (v, n) => (n ? din(Math.round(v / n)) : '—');
    const mesesTxt = () => (meses.length > 1 ? `${D.mesCurto(meses[0] + '-01')} a ${D.mesCurto(meses.at(-1) + '-01')}` : D.rotuloMes(meses[0]));
    const daRegra = c => (!c ? 'Sem regra para este plano' : c.startsWith('conta:') ? 'Só desta conta' : c.startsWith('serie:') ? 'Desta recorrência ou parcelamento' : c.startsWith('nome:') ? 'De toda conta com este nome' : 'Regra do plano de contas');
    const nomeBairro = b => D.caixaBoa(b).split(' ').map((p, i) => (i && /^(DAS|D[AEO]S?|E)$/i.test(p) ? p.toLowerCase() : /^[B-DF-HJ-NP-TV-Z]{2,3}$/i.test(p) ? p.toUpperCase() : p)).join(' ');

    // ---------- moldura ----------
    function desenhar() {
      if (!ctx) {
        if (!falha) carregar();
        return caixa('Centros de custo', falha ? vazio(falha, 'TriangleAlert') + `<div class="cpg-centro">${bt('ctDeNovo', '', 'Tentar de novo', 'cpg-claro')}</div>` : '<div class="cpg-vazio"><span>Lendo os assinantes e as OS…</span></div>');
      }
      if (!janelaAberta()) grupos = [];
      if (Date.now() - lidoEm > 3e5) carregar();
      if (E.ctArea !== '' && !ctx.area.has(+E.ctArea)) E.ctArea = '';
      meses = mesesDe(E.mes, E.ctSpan, ctx.inicio);
      const topo = `<div class="cpg-tit cpg-ct-v">${segmentos('ctVisao', VISOES, E.ctVisao)}<div class="cpg-lado">${meses.length ? bt('ctExcel', '', ic('FileSpreadsheet', 16) + 'Excel', 'cpg-claro') : ''}${podeMudar() ? bt('ctCadastrar', '', ic('Plus', 17) + 'Cadastrar', 'cpg-forte') : ''}</div></div>`;
      if (!meses.length) return topo + caixa(`Os centros de custo começam em ${D.rotuloMes(ctx.inicio).toLowerCase()}`, nota('Foi quando o MoviOne passou a guardar, mês a mês, quantos assinantes há em cada bairro. Sem isso, os meses de antes sairiam errados.') + `<div class="cpg-centro">${bt('mesVaiCt', ctx.inicio, 'Ver ' + D.rotuloMes(ctx.inicio).toLowerCase(), 'cpg-claro')}</div>`);
      r = calcular(titulos(), ctx, { meses, cheio: E.ctCheio, area: E.ctArea });
      const cortado = E.ctSpan > meses.length;
      return `${topo}<div class="cpg-cond cpg-ct-f">${sel('ctArea', [['', 'Todos os bairros'], ...ctx.lista.map(a => [a.id, a.nome])], E.ctArea, 'Bairro')}${sel('ctSpan', [[1, 'Só o mês'], [3, '3 meses'], [6, '6 meses'], [12, '12 meses']], E.ctSpan, 'Período')}${sel('ctCheio', [['', 'Só a operação'], ['1', 'Com a parte da empresa']], E.ctCheio ? '1' : '', 'O que entra no custo dos bairros')}<small>Pelo vencimento · ${mesesTxt()}${cortado ? ` (os centros de custo começam em ${D.mesCurto(ctx.inicio + '-01')})` : ''}</small></div>
        ${cartoes()}${[geral, redes, expansao, osDoMes, rateios][E.ctVisao]()}`;
    }
    function cartoes() {
      const t = r.porTipo, fora = soma(r.fora), nRedes = r.locais.filter(a => ctx.metrosDe(a)).length, nProj = new Set(t[EXPANSAO].partes.map(p => p.projeto)).size;
      return `<div class="cpg-g4">${medida(E.ctArea === '' ? 'Total lançado' : 'Total do bairro', din(r.total), fora ? din(fora) + ' fora dos bairros' : contas(r.contas), r.partes, 'Wallet', 'roxo')}${medida('Rede em operação', din(t[REDE].valor), nRedes ? um(nRedes, 'rede de fibra', 'redes de fibra') : 'Sem rede de fibra', t[REDE].partes, 'RadioTower', 'azul')}${medida('Chamados', din(t[CHAMADOS].valor), r.os ? `${cada(t[CHAMADOS].valor, r.os)} por OS · ${r.os} OS` : 'Nenhuma OS finalizada', t[CHAMADOS].partes, 'Wrench', 'lar')}${medida('Expansão', din(t[EXPANSAO].valor), nProj ? um(nProj, 'projeto com gasto', 'projetos com gastos') : 'Nenhum projeto com gasto', t[EXPANSAO].partes, 'Cable', 'verde')}</div>`;
    }

    // ---------- visão geral ----------
    const temAlgo = a => a.total || a.assinantes || a.os;
    function pilhas() {
      const l = r.locais.filter(a => a.total), maior = Math.max(1, ...l.map(a => a.total)), usa = EMPILHA.filter(k => l.some(a => a.tipos[k])); if (!l.length) return vazio('Nenhum gasto foi para os bairros neste período.', 'MapPin');
      return `<div class="cpg-chave cpg-ct-chave">${usa.map(k => `<span style="--c:${CORES[k]}">${TIPOS[k]}</span>`).join('')}</div><div class="cpg-pilhas">${l.slice(0, 8).map(a => abre(a.nome, a.partes, `<span>${esc(a.nome)}<small>${gente(a.assinantes)}</small></span><b>${din(a.total)}</b><em>${usa.map(k => (a.tipos[k] ? `<i style="width:${100 * a.tipos[k] / maior}%;background:${CORES[k]}"></i>` : '')).join('')}</em>`, 'cpg-pilha', `title="${esc(usa.filter(k => a.tipos[k]).map(k => TIPOS[k]).join(', '))}"`)).join('')}</div>${l.length > 8 ? nota('Os oito maiores. A tabela abaixo traz todos.') : ''}`;
    }
    // o bairro mais caro por assinante e o que pesa nele, contra a média de todos
    function dica() {
      const todos = E.ctArea === '' ? r : calcular(titulos(), ctx, { meses, cheio: E.ctCheio }), base = soma(todos.locais, a => a.gente), media = base ? Math.round(soma(todos.locais, a => a.operacao) / base) : 0; if (!media) return '';
      const l = r.locais.filter(a => a.id !== OUTRAS && a.porAssinante), grandes = l.filter(a => a.assinantes >= 5), a = (grandes.length ? grandes : l).sort((x, y) => y.porAssinante - x.porAssinante)[0]; if (!a) return '';
      const peso = [REDE, CHAMADOS, LOCAL].map(k => [k, a.tipos[k] / a.gente - soma(todos.locais, x => x.tipos[k]) / base]).sort((x, y) => y[1] - x[1])[0], porque = peso[1] < 50 ? '' : peso[0] === CHAMADOS ? ` O que pesa ali são os chamados: ${a.os} OS para ${gente(a.assinantes)}.` : peso[0] === REDE ? ' O que pesa ali é a rede, para poucos assinantes.' : ' O que pesa ali são as despesas do próprio local.';
      return `<div class="cpg-aviso">${ic('Lightbulb', 22)}<span>${E.ctArea === '' ? `<b>${esc(a.nome)}</b> tem o maior custo por assinante: ${din(a.porAssinante)} por mês.` : `<b>${esc(a.nome)}</b> custa ${din(a.porAssinante)} por assinante, por mês.`} A média geral é ${din(media)}.${porque}</span>${E.ctArea === '' ? elo('ctVaiArea', a.id, 'Ver o bairro') : ''}</div>`;
    }
    function tabelaLocais() {
      const l = r.locais.filter(temAlgo), exp = l.some(a => a.tipos[EXPANSAO]), s = f => soma(l, f), g = s(a => a.gente), titulo = E.ctCheio ? 'Custo' : 'Operação¹';
      return `<div class="cpg-rola"><table class="cpg-tab cpg-rel cpg-locais"><thead><tr><th>Bairro</th><th class="n">Assinantes</th><th class="n">Mensalidades/mês</th><th class="n">${titulo}</th><th class="n">Por assinante/mês</th><th class="n">OS</th>${exp ? '<th class="n">Expansão</th><th class="n">Total</th>' : ''}</tr></thead><tbody>${l.map(a => `<tr><td class="c-nome">${bt('ctVaiArea', a.id, esc(a.nome), 'cpg-elo')}${a.regiao ? `<small>${esc(a.regiao)}</small>` : ''}</td><td class="n c-gente" data-n="Assinantes">${a.assinantes}</td><td class="n c-mens" data-n="Mensalidades">${din(a.mensalidades)}</td><td class="n c-oper" data-n="${titulo.replace('¹', '')}">${abre(a.nome, a.partes.filter(p => p.k !== EXPANSAO), din(a.operacao), 'cpg-elo')}</td><td class="n c-cada" data-n="Por assinante"><b>${a.porAssinante === null ? '—' : din(a.porAssinante)}</b></td><td class="n c-os" data-n="OS">${a.os}</td>${exp ? `<td class="n c-exp ${a.tipos[EXPANSAO] ? '' : 'c-zero'}" data-n="Expansão">${din(a.tipos[EXPANSAO])}</td><td class="n c-total ${a.tipos[EXPANSAO] ? '' : 'c-zero'}" data-n="Total"><b>${din(a.total)}</b></td>` : ''}</tr>`).join('')}</tbody>${l.length > 1 ? `<tfoot><tr><td class="c-nome">Todos</td><td class="n c-gente" data-n="Assinantes">${s(a => a.assinantes)}</td><td class="n c-mens" data-n="Mensalidades">${din(s(a => a.mensalidades))}</td><td class="n c-oper" data-n="${titulo.replace('¹', '')}">${din(s(a => a.operacao))}</td><td class="n c-cada" data-n="Por assinante">${cada(s(a => a.operacao), g)}</td><td class="n c-os" data-n="OS">${s(a => a.os)}</td>${exp ? `<td class="n c-exp" data-n="Expansão">${din(s(a => a.tipos[EXPANSAO]))}</td><td class="n c-total" data-n="Total">${din(s(a => a.total))}</td>` : ''}</tr></tfoot>` : ''}</table></div>${nota(E.ctCheio ? 'Cada bairro leva a rede, os chamados, as despesas do local e a parte dele nos custos da empresa, dividida pelos assinantes.' : '¹ Rede, chamados e despesas do local. Os custos da empresa ficam de fora: para ver com eles, escolha “Com a parte da empresa”.')}`;
    }
    function semBairro() {
      const e = r.fora.filter(p => p.k === EMPRESA), u = r.fora.filter(p => p.k === SOLTO), linha = (partes, i, tom, nome, texto, botao) => (partes.length ? `<div class="cpg-pagto">${bola(i, tom)}<span><b>${nome} · ${din(soma(partes))}</b><small>${texto}</small></span>${botao}</div>` : '');
      if (!e.length && !u.length) return '';
      return caixa('Fora dos bairros', `<div class="cpg-fora">${linha(e, 'Building2', 'cinza', 'Empresa', 'Pró-labore, salários, sistema, contador e o que mais é de todos', abre('Empresa', e, 'Ver contas', 'cpg-elo'))}${linha(u, 'CircleAlert', 'verm', 'A classificar', 'Ainda sem destino. Entra no total, mas não no custo dos bairros', elo('ctSoltas', '', podeMudar() ? 'Escolher o destino' : 'Ver contas'))}</div>`);
    }
    function avisos() {
      const l = [];
      if (r.semOs.length) l.push(`${r.semOs.map(m => D.rotuloMes(m)).join(', ')} ainda não ${r.semOs.length === 1 ? 'tem' : 'têm'} OS finalizada: o que seria dividido pelas OS foi dividido pelos assinantes.`);
      if (meses.some(m => !ctx.fotos.includes(m))) l.push(`Os assinantes de ${D.rotuloMes(meses.at(-1)).toLowerCase()} ainda não foram contados: valem os de ${D.rotuloMes(ctx.fotos.filter(m => m < meses.at(-1)).at(-1) || ctx.fotos[0]).toLowerCase()}.`);
      if (r.semFibra) l.push('Nenhuma rede tem metros de fibra: a divisão pela fibra foi feita pelos assinantes.');
      return l.length ? nota(l.join(' ')) : '';
    }
    function geral() {
      return `<div class="cpg-g2">${caixa(E.ctArea === '' ? 'Custo por bairro' : 'Custo do bairro', pilhas())}${caixa('Distribuição dos custos', rosca(r.porTipo.map(g => ({ nome: g.nome, itens: g.partes, valor: g.valor, cor: CORES[g.k] })), 'Total', false, abre))}</div>${dica()}${caixa('Bairro a bairro', tabelaLocais(), E.ctArea === '' ? elo('ctVisao', REDES, 'Ver as redes') : elo('ctVaiArea', '', 'Ver todos'))}${semBairro()}${avisos()}`;
    }

    // ---------- redes ----------
    function redes() {
      const l = r.locais.filter(a => a.id !== OUTRAS), ligadas = new Set([...ctx.lista, ...ctx.projetos].map(a => a.fibra_id)), soltas = ctx.redes.filter(x => +x.metros > 0 && !ligadas.has(x.id)), muda = podeMudar(); if (!l.length) return caixa('Redes', vazio('Nenhum bairro cadastrado.', 'MapPin'));
      return `<div class="cpg-fichas">${l.map(a => {
        const rede = ctx.redeDe(a), cx = ctx.caixasDe(a), m = ctx.metrosDe(a), n = meses.length;
        return `<article class="cpg-cx cpg-rede"><div class="cpg-tit"><div>${a.regiao ? `<small>${esc(a.regiao)}</small>` : ''}<h2>${esc(a.nome)}</h2></div>${muda ? bi('ctArea', a.id, 'Pencil', 'Editar ' + a.nome, 'cpg-claro') : ''}</div>
          <div class="cpg-trilha"><div>${bola('RadioTower', 'roxo')}<small>${rede ? esc(rede.nome) : 'Sem rede de fibra'}</small></div><div>${bola('Router', 'azul')}<small>${cx && cx.caixas ? um(+cx.caixas, 'CTO', 'CTOs') : 'Nenhuma CTO'}</small></div><div>${bola('Users', 'verde')}<small>${gente(a.assinantes)}</small></div></div>
          ${cx && +cx.portas ? `<div class="cpg-uso"><b>Portas em uso · ${D.pct(+cx.uso, +cx.portas)}</b><small>${cx.uso} de ${cx.portas}</small></div>${medidor(+cx.uso, +cx.portas)}` : ''}${a.imoveis ? `<div class="cpg-uso"><b>Adesão · ${D.pct(a.assinantes, a.imoveis)}</b><small>${a.assinantes} de ${um(a.imoveis, 'imóvel coberto', 'imóveis cobertos')}</small></div>${medidor(a.assinantes, a.imoveis, 'background:#1eb8a4')}` : ''}
          ${mini([['Custo da rede', din(a.tipos[REDE])], ['Fibra instalada', m ? km(m) : '—'], ['Rede por km/mês', m ? cada(a.tipos[REDE] * 1000, m * n) : '—'], ['Por assinante/mês', a.porAssinante === null ? '—' : din(a.porAssinante)]])}
          <div class="cpg-ficha-p">${abre(a.nome, a.partes, 'Ver despesas', 'cpg-elo')}${muda ? bt('ctLigar', 'a:' + a.id, 'Ligar contas', 'cpg-elo') : ''}${bt('ctOsDe', a.id, um(a.os, 'OS', 'OS'), 'cpg-elo')}</div></article>`;
      }).join('')}</div>${nota(`Fibra: cabos já implantados no MoviFiber, com a folga e sem o drop.${soltas.length ? ` Fora dos bairros: ${soltas.map(x => esc(x.nome) + ' (' + km(+x.metros) + ')').join(', ')}.` : ''} Portas em uso: clientes ligados à rede, pelo IXC.`)}`;
    }

    // ---------- expansão ----------
    function expansao() {
      const l = ctx.projetos.filter(p => E.ctArea === '' || p.area_id === +E.ctArea), muda = podeMudar(), soltas = titulos().filter(t => !t.cancelada && meses.includes(t.venc.slice(0, 7)) && t.codigo.startsWith('6.5') && regraDe(t, ctx.regras).destinos.some(x => x.d === 'u'));
      const topo = `<div class="cpg-tit"><p class="cpg-nota">O gasto de cada projeto soma tudo o que foi ligado a ele até ${D.rotuloMes(E.mes).toLowerCase()}, pago ou não.</p>${bt('ctSimular', '', ic('Calculator', 17) + 'Simular uma área nova', 'cpg-claro')}</div>`;
      const aviso = soltas.length ? `<div class="cpg-aviso">${ic('Lightbulb', 22)}<span><b>${din(soma(soltas))}</b> em investimentos ainda sem projeto (${contas(soltas.length)}).${l.length ? '' : ' Cadastre um projeto e ligue as contas a ele.'}</span>${elo('ctSoltas', '', 'Ver contas')}</div>` : '';
      if (!l.length) return topo + aviso + caixa('Projetos de expansão', vazio(E.ctArea === '' ? 'Nenhum projeto cadastrado ainda.' : 'Nenhum projeto neste bairro.', 'Cable') + (muda ? `<div class="cpg-centro">${bt('ctProjeto', '', ic('Plus', 17) + 'Cadastrar projeto', 'cpg-claro')}</div>` : ''));
      return `${topo}${aviso}<div class="cpg-fichas">${l.map(p => {
        const partes = acumulado(p.id, titulos(), ctx, E.mes), total = soma(partes), orc = D.cent(p.orcamento), falta = orc - total, noPeriodo = soma(r.partes.filter(x => x.projeto === p.id)), m = metrosDo(p), a = ctx.area.get(p.area_id);
        return `<article class="cpg-cx cpg-rede"><div class="cpg-tit"><div><small>${esc(a ? a.nome : 'Área que saiu do cadastro')}</small><h2>${esc(p.nome)}</h2></div>${muda ? bi('ctProjeto', p.id, 'Pencil', 'Editar ' + p.nome, 'cpg-claro') : ''}</div>
          <div class="cpg-uso">${selo(p.fase, ['cinza', 'roxo', 'verde', 'azul'][FASES.indexOf(p.fase)])}<small>Início em ${D.mesCurto(p.inicio)}</small></div>
          <div class="cpg-uso"><b>${din(total)} de ${din(orc)}</b><b class="${falta < 0 ? 'cpg-perigo' : ''}">${D.pct(total, orc)}</b></div>${medidor(total, orc, falta < 0 ? 'background:#d9536c' : '')}
          ${mini([['No período', din(noPeriodo)], [falta < 0 ? 'Passou do orçamento' : 'Ainda pode gastar', din(Math.abs(falta))], ['Fibra implantada', m ? km(m) : '—'], ['Imóveis cobertos', p.imoveis + (p.meta_imoveis ? ' de ' + p.meta_imoveis : '')], ['Custo por km', m ? cada(total * 1000, m) : '—'], ['Custo por imóvel', p.imoveis ? cada(total, p.imoveis) : '—']])}
          <div class="cpg-ficha-p">${abre(p.nome + ' · tudo até aqui', partes, 'Ver contas', 'cpg-elo')}${muda ? bt('ctLigar', 'p:' + p.id, 'Ligar contas', 'cpg-elo') : ''}${bt('ctSimular', p.id, 'Simular', 'cpg-elo')}</div></article>`;
      }).join('')}</div>`;
    }
    const metrosDo = p => { const x = p.fibra_id && ctx.redes.find(f => f.id === p.fibra_id); return x ? +x.metros : p.metros; };

    // ---------- chamados ----------
    function osDoMes() {
      const c = chamados(r, ctx, meses), l = r.locais.filter(a => a.os || a.tipos[CHAMADOS]).sort((a, b) => b.os - a.os || b.tipos[CHAMADOS] - a.tipos[CHAMADOS]), tabela = (cab, linhas, pe) => `<div class="cpg-rola"><table class="cpg-tab cpg-rel cpg-oss"><thead><tr>${cab.map((t, i) => `<th class="${i ? 'n' : ''}">${t}</th>`).join('')}</tr></thead><tbody>${linhas.map(x => `<tr>${x.map((v, i) => `<td class="${i ? 'n' : ''}">${v}</td>`).join('')}</tr>`).join('')}</tbody><tfoot><tr>${pe.map((v, i) => `<td class="${i ? 'n' : ''}">${v}</td>`).join('')}</tr></tfoot></table></div>`;
      if (!c.os && !l.length) return caixa('Chamados', vazio('Nenhuma OS finalizada neste período.', 'Wrench')) + avisos();
      const gentes = soma(l, a => a.assinantes), custo = soma(l, a => a.tipos[CHAMADOS]);
      return `<div class="cpg-g2">${c.os ? caixa('Por tipo de OS', tabela(['Tipo', 'OS', 'Parte', 'Custo¹'], c.tipos.map(t => [esc(D.caixaBoa(t.nome)), t.n, D.pct(t.n, c.os), din(t.valor)]), ['Todas', c.os, '100%', din(c.valor)]) + nota('¹ Combustível, veículo, material e ferramentas do mês, divididos igualmente entre as OS finalizadas nele. É uma média: quando as peças forem lançadas em cada OS, dá para ter o custo de uma por uma.')) : ''}
        ${caixa('Por bairro', tabela(['Bairro', 'OS', 'A cada 100', 'Custo'], l.map(a => [bt('ctVaiArea', a.id, esc(a.nome), 'cpg-elo'), a.os, a.assinantes ? n1(100 * a.os / a.assinantes) : '—', abre(a.nome + ' · Chamados', a.partes.filter(p => p.k === CHAMADOS), din(a.tipos[CHAMADOS]), 'cpg-elo')]), ['Todos', soma(l, a => a.os), gentes ? n1(100 * soma(l, a => a.os) / gentes) : '—', din(custo)]) + nota('“A cada 100” é o número de OS para cada 100 assinantes: mostra onde a rede dá mais trabalho, sem depender do tamanho do bairro.'))}</div>${avisos()}`;
    }

    // ---------- rateios ----------
    function rateios() {
      const T = titulos().filter(t => !t.cancelada && meses.includes(t.venc.slice(0, 7))), propria = t => !/^(plano:|$)/.test(regraDe(t, ctx.regras).chave), minhas = T.filter(propria), planos = D.grupos(T.filter(t => !propria(t)), 'plano'), muda = podeMudar(), proprias = [...ctx.regras.values()].filter(x => !x.chave.startsWith('plano:'));
      const alcance = x => { const v = x.chave.slice(x.chave.indexOf(':') + 1), t = titulos(), a = x.chave.startsWith('conta:') ? acha(v) : x.chave.startsWith('serie:') ? t.find(y => y.serie && y.serie.grupo === v) : null; return x.chave.startsWith('conta:') ? (a ? `${esc(a.quem)}<small>Só a conta de ${D.dataBr(a.venc)}</small>` : `Conta #${esc(v)}<small>Saiu dos lançamentos</small>`) : x.chave.startsWith('serie:') ? (a ? `${esc(a.quem)}<small>As ${t.filter(y => y.serie && y.serie.grupo === v).length} contas da ${a.serie.tipo === 'parcela' ? 'compra parcelada' : 'recorrência'}</small>` : 'Recorrência<small>Saiu dos lançamentos</small>') : `${esc(D.caixaBoa(v.toUpperCase()))}<small>Toda conta com este nome</small>`; };
      // os planos do período, juntos pelo destino: primeiro o que é dividido, por último o que fica na empresa
      const destinos = D.grupos(planos.map(g => ({ ...g, codigo: g.itens[0].codigo, regra: regraDoPlano(g.itens[0].codigo, ctx.regras) })), g => dizer(g.regra.destinos, ctx)), ordem = g => (g.nome === JEITOS.c ? 2 : g.nome === JEITOS.u ? 1 : 0); destinos.sort((a, b) => ordem(a) - ordem(b) || b.valor - a.valor);
      const grupo = g => {
        const fechado = E.ctGrupos[g.nome] ?? (g.nome === JEITOS.c && g.itens.length > 6), tom = { [JEITOS.c]: 'cinza', [JEITOS.u]: 'verm', [JEITOS.os]: 'lar' }[g.nome] || 'roxo';
        return `<section class="cpg-gr">${bt('ctGrupo', g.nome, `${ic(fechado ? 'ChevronRight' : 'ChevronDown', 17)}${selo(g.nome, tom)}<small>${um(g.itens.length, 'plano', 'planos')}</small><b>${din(g.valor)}</b>`, 'cpg-gr-t', `aria-expanded="${!fechado}"`)}${fechado ? '' : g.itens.map(p => { const outras = minhas.filter(t => t.plano === p.nome).length; return `<div class="cpg-gr-l"><span>${esc(p.nome)}<small>${contas(p.itens.length)}${outras ? ` · mais ${outras} com regra própria` : ''}</small></span><b>${din(p.valor)}</b>${muda && p.codigo ? bt('ctMudaPlano', p.nome, 'Mudar', 'cpg-claro cpg-mini') : ''}</div>`; }).join('')}</section>`;
      };
      const contaPorConta = caixa(E.ctArea === '' ? 'Conta por conta' : 'O que foi para ' + esc(ctx.area.get(+E.ctArea).nome), `<div class="cpg-filtros">${procura('ctBusca', E.ctBusca, 'Nome, plano de contas ou nº')}${sel('ctTipo', [['', 'Todos os destinos'], ...TIPOS.map((t, k) => [k, t])], E.ctTipo, 'Destino')}</div><div id="cpg-ct-lista">${listaContas()}</div>`, E.ctArea === '' ? '' : elo('ctSemArea', '', 'Ver as regras de todos'));
      if (E.ctArea !== '') return contaPorConta;
      return `${caixa('Como cada gasto é dividido', nota('A regra vale para todas as contas do plano. Se uma conta precisar de outra divisão, abra a conta e mude só nela.') + (planos.length ? destinos.map(grupo).join('') : vazio(T.length ? 'Todas as contas do período têm regra própria.' : 'Nenhuma conta neste período.')))}
        ${proprias.length ? caixa('Contas com regra própria', `${minhas.length ? nota(`${contas(minhas.length)} do período ${minhas.length === 1 ? 'segue' : 'seguem'} uma destas regras, em vez da regra do plano: ${din(soma(minhas))}.`) : ''}<div class="cpg-rola"><table class="cpg-tab cpg-regras"><thead><tr><th>Vale para</th><th>Para onde vai</th><th></th></tr></thead><tbody>${proprias.slice(0, E.ctMais ? 500 : 12).map(x => `<tr><td class="c-plano">${alcance(x)}</td><td class="c-destino">${selo(dizer(x.destinos, ctx), 'roxo')}${x.motivo ? `<small>${esc(x.motivo)}</small>` : ''}</td><td class="cpg-ac">${muda ? bi('ctTira', x.chave, 'X', 'Tirar esta regra') : ''}</td></tr>`).join('')}</tbody></table></div>${proprias.length > 12 && !E.ctMais ? `<div class="cpg-centro">${elo('ctMais', '', `Ver as ${proprias.length}`)}</div>` : ''}`) : ''}
        ${contaPorConta}`;
    }
    function listaContas() {
      const q = D.norm(E.ctBusca), por = new Map(), muda = podeMudar(); for (const p of r.partes) if (E.ctTipo === '' || p.k === +E.ctTipo) pega(por, p.t, () => []).push(p);
      const l = [...por].filter(([t]) => !q || D.norm([t.quem, t.nome, t.detalhe, t.plano, t.doc, t.id].join(' ')).includes(q)).sort((a, b) => soma(b[1]) - soma(a[1])); if (!l.length) return vazio('Nenhuma conta com esses filtros.', 'Search');
      return `<div class="cpg-rola"><table class="cpg-tab cpg-regras"><thead><tr><th>Conta</th><th class="n">Valor</th><th>Para onde vai</th><th></th></tr></thead><tbody>${l.slice(0, E.ctLinhas).map(([t, ps]) => { const x = regraDe(t, ctx.regras), areas = new Set(ps.map(p => p.area)).size; return `<tr><td class="c-plano">${bt('conta', t.id, esc(t.quem), 'cpg-elo')}<small>${esc(t.plano)} · ${D.dataBr(t.venc)}</small></td><td class="n c-valor">${din(soma(ps))}${soma(ps) !== t.valor ? `<small>de ${din(t.valor)}</small>` : ''}</td><td class="c-destino">${esc(dizer(x.destinos, ctx))}<small>${[areas > 1 ? um(areas, 'bairro', 'bairros') : '', x.chave.startsWith('plano:') ? '' : esc(daRegra(x.chave))].filter(Boolean).join(' · ')}</small></td><td class="cpg-ac">${muda ? bt('ctMuda', t.id, 'Mudar', 'cpg-claro cpg-mini') : ''}</td></tr>`; }).join('')}</tbody></table></div>${l.length > E.ctLinhas ? `<div class="cpg-centro">${elo('ctMaisLinhas', '', `Mostrar mais (${l.length - E.ctLinhas})`)}</div>` : ''}`;
    }

    // ---------- janelas ----------
    // o que compõe um número: uma linha por conta, com a parte dela
    const porConta = partes => { const m = new Map(); for (const p of partes) { const q = pega(m, p.t, () => ({ t: p.t, valor: 0, pago: 0 })); q.valor += p.valor; q.pago += p.pago; } return [...m.values()].sort((a, b) => b.valor - a.valor); };
    const parteDe = q => (q.valor === q.t.valor ? '' : ` · ${q.valor / q.t.valor < .001 ? 'menos de 0,1%' : D.pct(q.valor, q.t.valor)} de ${din(q.t.valor)}`);
    function verPartes(i) {
      const g = grupos[i]; if (!g) return; const l = porConta(g.partes), v = soma(l), pago = soma(l, x => x.pago);
      janela(esc(g.nome), `<div class="cpg-tit"><b>${contas(l.length)} · ${din(v)}</b>${bt('ctCsv', i, ic('Download', 16) + 'CSV', 'cpg-claro')}</div><p class="cpg-nota">${esc(mesesTxt())} · Pago ${din(pago)} · Em aberto ${din(v - pago)}</p><div class="cpg-dia-l">${l.slice(0, 200).map(q => bt('conta', q.t.id, `${bola(icone(q.t), tomCat(q.t), 16)}<span>${esc(q.t.quem)}<small>Vence em ${D.dataBr(q.t.venc)}${parteDe(q)}</small></span><b>${din(q.valor)}</b>`, 'cpg-item')).join('')}</div>`, true);
    }
    // o quadro dentro da janela da conta
    function naConta(t) {
      if (t.cancelada) return '';
      return `<h3 class="cpg-sub">Centro de custo</h3><div id="cpg-ct-conta">${ctx ? miolo(t) : nota(falha || 'Lendo…')}</div>`;
    }
    function miolo(t) {
      const x = regraDe(t, ctx.regras), l = porArea(partir(t, ctx, false)), cabe = l.length > 1 && t.venc.slice(0, 7) >= ctx.inicio;
      return `<div class="cpg-pagto">${bola('Layers', 'roxo', 16)}<span><b>${esc(dizer(x.destinos, ctx))}</b><small>${esc(daRegra(x.chave))}${cabe ? ' · ' + resumoDe(l) : ''}</small></span>${podeMudar() ? elo('ctMuda', t.id, 'Mudar') : ''}</div>`;
    }
    const porArea = partes => { const m = new Map(); for (const p of partes) { const k = p.projeto ? 'p' + p.projeto : p.area == null ? 'k' + p.k : 'a' + p.area, q = pega(m, k, () => ({ nome: p.projeto ? ctx.projeto.get(p.projeto).nome : p.area == null ? TIPOS[p.k] : ctx.area.get(p.area).nome, valor: 0 })); q.valor += p.valor; } return [...m.values()].sort((a, b) => b.valor - a.valor); };
    const resumoDe = l => l.slice(0, 3).map(q => `${esc(q.nome)} ${din(q.valor)}`).join(', ') + (l.length > 3 ? ` e mais ${l.length - 3}` : '');

    // para onde vai: uma conta, várias marcadas ou um plano inteiro
    let alvo = null;
    const contasDoAlvo = () => (alvo.ids ? alvo.ids.map(acha).filter(Boolean) : []);
    function destinosPara(v) {
      const op = (a, t) => `<option value="${a}"${a === v ? ' selected' : ''}>${esc(t)}</option>`;
      return op('c', 'Empresa') + op('assinantes', 'Pelos assinantes') + op('os', 'Pelas OS do mês') + op('fibra', 'Pela fibra') + `<optgroup label="Bairros">${ctx.lista.map(a => op('a:' + a.id, a.nome)).join('')}</optgroup>` + (ctx.projetos.length ? `<optgroup label="Projetos">${ctx.projetos.map(p => op('p:' + p.id, p.nome)).join('')}</optgroup>` : '');
    }
    const linhaParte = (d, p) => `<div class="cpg-parte"><select class="cpg-campo" name="pd" aria-label="Destino" data-cpm="ctParte">${destinosPara(d)}</select><input class="cpg-campo" name="pp" inputmode="decimal" aria-label="Porcentagem" value="${esc((p / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }))}" data-cpi="ctParte"><span>%</span>${bi('ctParteTira', '', 'X', 'Tirar esta parte')}</div>`;
    const fatias = (jeito, m) => { const w = ctx.pesos(jeito, m), base = w.itens.reduce((s, x) => s + x[1], 0); return base && w.usou === jeito ? [...w.itens].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${esc(ctx.area.get(id).nome)} ${Math.round(100 * n / base)}%`).join(', ') + (w.itens.length > 3 ? '…' : '') : ''; };
    function mudar(a) {
      alvo = a; const l = contasDoAlvo(), t = l.length === 1 ? l[0] : null; if (a.ids && !l.length) return avisa('Conta não encontrada. Atualize a tela.', true);
      const x = t ? regraDe(t, ctx.regras) : a.plano ? regraDoPlano(D.codigoPlano(a.plano), ctx.regras) : { chave: '', destinos: [] }, d0 = x.destinos, jeito = !d0.length ? '' : d0.length > 1 ? 'partes' : d0[0].d.slice(0, 2) === 'a:' ? 'a' : d0[0].d.slice(0, 2) === 'p:' ? 'p' : d0[0].d, um1 = d0.length === 1 ? d0[0].d : '', m = t ? t.venc.slice(0, 7) : meses.at(-1) || E.mes;
      const op = (v, nome, texto, extra = '') => `<label class="cpg-op"><input type="radio" name="jeito" value="${v}" ${v === jeito ? 'checked' : ''} data-cpm="ctJeito"><span>${nome}${texto ? `<small>${texto}</small>` : ''}</span>${extra}</label>`, quais = (nome, l, v) => `<select class="cpg-campo" name="${nome}" data-cpm="ctJeito" aria-label="Qual">${l.map(o => `<option value="${o[0]}"${o[0] === v ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
      const g = t && t.serie && t.serie.grupo ? titulos().filter(y => y.serie && y.serie.grupo === t.serie.grupo).length : 0, vale = t ? [['conta', 'Só esta conta'], ...(g > 1 ? [['serie', `As ${g} contas desta ${t.serie.tipo === 'parcela' ? 'compra parcelada' : 'recorrência'}`]] : []), ...(t.nome ? [['nome', `Toda conta com o nome “${t.nome}”`]] : []), ...(t.codigo ? [['plano', `Todo o plano ${t.plano}`]] : [])] : [];
      const atual = x.chave.split(':')[0], valeAtual = vale.some(v => v[0] === atual) && atual !== 'plano' ? atual : g > 1 ? 'serie' : 'conta';
      janela('Centro de custo', `<h3>${t ? `${esc(t.quem)} · ${din(t.valor)}` : a.plano ? esc(a.plano) : `${contas(l.length)} · ${din(soma(l))}`}</h3>${nota(a.plano ? 'Vale para todas as contas deste plano, menos as que têm regra própria.' : 'Diz só para onde vai o custo. A conta, o pagamento e o IXC não mudam.')}<form data-cps="ctRegra">
        <div class="cpg-ops">${op('c', JEITOS.c, 'Pró-labore, contador, sistema: não é de um bairro')}${op('assinantes', 'Dividir pelos assinantes', fatias('assinantes', m) || 'Pelo número de clientes de cada bairro')}${op('os', 'Dividir pelas OS do mês', fatias('os', m) || 'Pelo número de OS finalizadas em cada bairro')}${ctx.pesos('fibra', m).usou === 'fibra' ? op('fibra', 'Dividir pela fibra', fatias('fibra', m)) : ''}${op('a', 'Um bairro só', '', quais('a', ctx.lista.map(y => ['a:' + y.id, y.nome]), um1))}${ctx.projetos.length ? op('p', 'Um projeto de expansão', '', quais('p', ctx.projetos.map(y => ['p:' + y.id, y.nome]), um1)) : ''}${op('partes', 'Em partes', 'Você escolhe quanto vai para cada lugar')}</div>
        <div id="cpg-partes" ${jeito === 'partes' ? '' : 'hidden'}><div class="cpg-partes-l">${(d0.length > 1 ? d0 : [{ d: um1 && um1 !== 'u' ? um1 : 'c', p: 5000 }, { d: um1 === 'os' ? 'c' : 'os', p: 5000 }]).map(y => linhaParte(y.d, y.p)).join('')}</div><div class="cpg-lado">${elo('ctParteMais', '', 'Adicionar', 'Plus')}${elo('ctParteIgual', '', 'Dividir igualmente')}<b id="cpg-partes-t"></b></div></div>
        <div class="cpg-form">${vale.length ? `<label class="cpg-l cpg-todo"><span>Vale para</span><select class="cpg-campo" name="vale">${opcoes(vale, valeAtual)}</select></label>` : ''}<label class="cpg-l cpg-todo"><span>Motivo ou critério</span><input class="cpg-campo" name="motivo" maxlength="200" value="${esc(x.motivo || '')}" placeholder="Obrigatório só na divisão em partes"></label></div>
        <p class="cpg-nota" id="cpg-previa" aria-live="polite"></p><p class="cpg-erro" role="alert"></p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}<button class="cpg-b cpg-forte" type="submit">Gravar</button></div></form>`, true);
      previa();
    }
    const formNaTela = () => document.querySelector('#cpg-janela form[data-cps="ctRegra"]');
    function lerDestinos(f) {
      const d = new FormData(f), j = d.get('jeito'); if (!j) return []; if (j === 'a' || j === 'p') return [{ d: d.get(j), p: CEM }]; if (j !== 'partes') return [{ d: j, p: CEM }];
      const p = d.getAll('pp'); return d.getAll('pd').map((x, i) => ({ d: x, p: D.lerValor(p[i]) }));
    }
    function previa() {
      const f = formNaTela(); if (!f) return; const j = new FormData(f).get('jeito'), l = lerDestinos(f), partes = f.querySelector('#cpg-partes'), tot = l.reduce((s, x) => s + (x.p || 0), 0), alvoUm = contasDoAlvo(), t = alvoUm.length === 1 ? alvoUm[0] : null; partes.hidden = j !== 'partes';
      f.querySelector('#cpg-partes-t').textContent = pc(tot) + ' de 100%'; f.querySelector('#cpg-partes-t').className = tot === CEM ? '' : 'cpg-perigo'; erro('');
      f.querySelector('#cpg-previa').innerHTML = t && !impede(l) ? 'Como fica: ' + resumoDe(porArea(partir(t, { ...ctx, regras: new Map([['conta:' + t.id, { chave: '', destinos: l }]]) }, false))) : '';
    }

    // ligar contas a um bairro ou a um projeto, várias de uma vez
    let ligadas = new Set();
    function ligar(d) {
      ligadas = new Set(); const nome = dizer([{ d, p: CEM }], ctx);
      janela('Ligar contas', `<h3>${esc(nome)}</h3>${nota('Marque as contas que são deste lugar. Procurar pelo nome vale para todos os meses.')}<form data-cps="ctLiga" data-d="${esc(d)}">${procura('ctLiga', '', 'Nome, plano de contas ou nº')}<div id="cpg-liga">${linhasLiga('', d)}</div><p class="cpg-erro" role="alert"></p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}<button class="cpg-b cpg-forte" type="submit">Ligar</button></div></form>`, true);
    }
    function linhasLiga(busca, d) {
      const q = D.norm(busca), peso = t => (regraDe(t, ctx.regras).destinos.some(x => x.d === 'u') ? 0 : 1), l = titulos().filter(t => !t.cancelada && !(regraDe(t, ctx.regras).destinos.length === 1 && regraDe(t, ctx.regras).destinos[0].d === d) && (q ? D.norm([t.quem, t.nome, t.plano, t.doc, t.id].join(' ')).includes(q) : t.venc.startsWith(E.mes))).sort((a, b) => peso(a) - peso(b) || b.venc.localeCompare(a.venc) || b.valor - a.valor);
      return `<div class="cpg-dia-l cpg-ligar">${l.slice(0, 60).map(t => `<label class="cpg-item"><input type="checkbox" class="cpg-ck" value="${esc(t.id)}" data-cpm="ctMarca" ${ligadas.has(String(t.id)) ? 'checked' : ''}><span>${esc(t.quem)}<small>${D.dataBr(t.venc)} · ${esc(dizer(regraDe(t, ctx.regras).destinos, ctx))}</small></span><b>${din(t.valor)}</b></label>`).join('') || vazio('Nenhuma conta.', 'Search')}</div>${l.length > 60 ? nota(`Mostrando 60 de ${l.length}. Escreva o nome para achar as outras.`) : ''}`;
    }

    // cadastros
    const cadastrar = () => janela('Cadastrar', `<div class="cpg-cat">${bt('ctArea', '', `${bola('MapPin', 'azul')}<span>Bairro ou área<small>Junta os bairros do cadastro e a rede de fibra deles</small></span>`)}${bt('ctProjeto', '', `${bola('Cable', 'verde')}<span>Projeto de expansão<small>Orçamento, fibra e imóveis de uma rede nova</small></span>`)}${bt('ctSimular', '', `${bola('Calculator', 'roxo')}<span>Simular uma área nova<small>Quantos clientes pagam a conta. Não grava nada</small></span>`)}</div>`);
    const semR = c => D.reais(c).slice(3), num = (rot, nome, v, extra = '') => campo(rot, nome, v ?? '', 'number', `min="0" max="9999999" step="1" inputmode="numeric" ${extra}`);
    function janArea(id) {
      const a = id ? ctx.area.get(+id) : null, meu = new Set(a ? a.bairros : []), todos = [...ctx.bairros, ...[...meu].filter(b => !ctx.bairros.some(x => x.nome === b)).map(nome => ({ nome, n: 0, area: a.id }))], lugar = b => (meu.has(b.nome) ? 0 : b.area ? 2 : 1), nomes = todos.sort((x, y) => lugar(x) - lugar(y) || y.n - x.n);
      janela(a ? 'Editar ' + esc(a.nome) : 'Novo bairro ou área', formulario('ctArea', campo('Nome', 'nome', a ? a.nome : '', 'text', 'maxlength="60" required placeholder="Ex.: Maisa"') + campo('Região (opcional)', 'regiao', a ? a.regiao : '', 'text', 'maxlength="60"') + escolhe('Rede no MoviFiber', 'fibra_id', [['', 'Sem rede de fibra'], ...ctx.redes.map(x => [x.id, x.nome])], a ? a.fibra_id || '' : '') + escolhe('Projeto de fibra no IXC', 'projeto_ixc', [['', 'Nenhum'], ...ctx.projetosIxc.map(x => [x.id, x.nome])], a ? a.projeto_ixc || '' : '') + num('Imóveis cobertos (opcional)', 'imoveis', a ? a.imoveis : '') + `<div class="cpg-todo"><h3>Bairros do cadastro dos clientes</h3><div class="cpg-cols2 cpg-bairros">${nomes.map(b => { const outra = b.area && b.area !== (a ? a.id : -1) ? ctx.area.get(b.area) : null; return `<label><input type="checkbox" name="bairros" value="${esc(b.nome)}" ${meu.has(b.nome) ? 'checked' : ''} ${outra ? 'disabled' : ''}><span>${esc(nomeBairro(b.nome))}<small>${outra ? 'Já está em ' + esc(outra.nome) : gente(b.n) + (!b.area && b.conta ? ', conta em ' + esc(ctx.area.get(b.conta).nome) + ' pela rede de fibra' : '')}</small></span></label>`; }).join('')}</div></div>`, a ? 'Salvar' : 'Cadastrar', `data-id="${a ? a.id : ''}"`) + (a ? `<div class="cpg-centro">${elo('ctAreaTira', a.id, 'Tirar do cadastro')}</div>` : ''), true);
    }
    function janProjeto(id) {
      const p = id ? ctx.projeto.get(+id) : null, areas = ctx.lista.filter(a => a.id !== OUTRAS); if (!areas.length) return avisa('Cadastre primeiro o bairro ou a área.', true);
      janela(p ? 'Editar ' + esc(p.nome) : 'Novo projeto de expansão', formulario('ctProjeto', campo('Nome do projeto', 'nome', p ? p.nome : '', 'text', 'maxlength="80" required') + escolhe('Bairro ou área', 'area_id', areas.map(a => [a.id, a.nome]), p ? p.area_id : E.ctArea) + escolhe('Fase', 'fase', FASES, p ? p.fase : FASES[0]) + campo('Início', 'inicio', p ? p.inicio.slice(0, 7) : E.mes, 'month', 'min="2020-01" max="2099-12" required') + campo('Orçamento (R$)', 'orcamento', p ? semR(D.cent(p.orcamento)) : '', 'text', 'inputmode="decimal" required placeholder="0,00"') + num('Meta de imóveis (opcional)', 'meta_imoveis', p ? p.meta_imoveis : '') + num('Imóveis já cobertos', 'imoveis', p ? p.imoveis : 0) + escolhe('Fibra: rede no MoviFiber', 'fibra_id', [['', 'Não ligar: escrevo os metros'], ...ctx.redes.map(x => [x.id, `${x.nome} · ${km(+x.metros)}`])], p ? p.fibra_id || '' : '') + num('Metros de fibra (se não ligar)', 'metros', p ? p.metros : 0), p ? 'Salvar' : 'Cadastrar', `data-id="${p ? p.id : ''}"`) + (p ? `<div class="cpg-centro">${elo('ctProjetoTira', p.id, 'Tirar do cadastro')}</div>` : ''), true);
    }
    // os números de partida são os de hoje: mensalidade média e custo da operação por assinante
    function simular(id) {
      const p = id ? ctx.projeto.get(+id) : null, m = E.mes < ctx.inicio ? ctx.inicio : E.mes, t = calcular(titulos(), ctx, { meses: [m] }), g = soma(t.locais, a => a.assinantes), media = g ? Math.round(soma(t.locais, a => a.mensalidades) / g) : 0, por = g ? Math.round(soma(t.locais, a => a.operacao) / g) : 0;
      janela('Simular uma área nova', `<h3>${p ? esc(p.nome) : 'Vale a pena entrar?'}</h3>${nota(`A mensalidade e o custo por cliente começam com a média de ${D.rotuloMes(m).toLowerCase()}. Mude o que quiser: nada é gravado.`)}<form data-cps="ctSim" id="cpg-sim"><div class="cpg-form">${campo('Investimento (R$)', 'capital', p ? semR(D.cent(p.orcamento)) : '15.000,00', 'text', 'inputmode="decimal" data-cpi="ctSim"')}${campo('Imóveis na área', 'imoveis', p && p.meta_imoveis ? p.meta_imoveis : 100, 'number', 'min="1" max="999999" data-cpi="ctSim"')}${campo('Quantos viram clientes (%)', 'adesao', '40', 'text', 'inputmode="decimal" data-cpi="ctSim"')}${campo('Mensalidade média (R$)', 'mensalidade', semR(media), 'text', 'inputmode="decimal" data-cpi="ctSim"')}${campo('Custo por cliente no mês (R$)', 'porCliente', semR(por), 'text', 'inputmode="decimal" data-cpi="ctSim"')}${campo('Custo fixo da área no mês (R$)', 'fixo', '0,00', 'text', 'inputmode="decimal" data-cpi="ctSim"')}</div></form><div id="cpg-sim-r" aria-live="polite"></div>${nota('Conta simples: todos os clientes desde o primeiro mês, sem impostos, atrasos ou cancelamentos.')}`, true);
      resultadoSim();
    }
    function resultadoSim() {
      const f = document.getElementById('cpg-sim'), el = document.getElementById('cpg-sim-r'); if (!f || !el) return; const d = new FormData(f), o = Object.fromEntries([...d].map(([k, v]) => [k, k === 'imoveis' ? Math.trunc(+v) : D.lerValor(v)]));
      if (Object.values(o).some(v => !Number.isSafeInteger(v) || v < 0) || !o.capital || !o.imoveis || o.adesao > CEM) { el.innerHTML = nota('Confira os números. A parte que vira cliente vai de 0 a 100%.'); return; }
      const x = economia(o); el.innerHTML = mini([['Clientes', x.clientes], ['Investimento por imóvel', cada(o.capital, o.imoveis)], ['Entra por mês', din(x.receita)], ['Sobra por mês', din(x.sobra)], ['Empata com', x.equilibrio === null ? 'Sem margem' : !o.fixo ? 'Sem custo fixo' : x.equilibrio > o.imoveis ? `${gente(x.equilibrio)}: não cabe na área` : gente(x.equilibrio)], ['O investimento volta em', x.meses ? um(x.meses, 'mês', 'meses') : 'Não volta assim']]);
    }

    // ---------- gravar ----------
    let gravando = false;
    const reler = async () => { if (lendo) await lendo; return carregar(); };      // uma leitura que já ia no meio pode ser de antes da gravação
    async function banco(pedido) { try { const { error } = await pedido(); return error || null; } catch (e) { return e; } }
    async function gravar(passos, pronto) {
      if (gravando || (typeof soVerBarra === 'function' && soVerBarra())) return false; gravando = true;
      const b = document.querySelector('#cpg-janela button[type=submit]'); if (b) b.disabled = true;
      let e = null; for (const p of passos) { e = await banco(p); if (e) break; }
      gravando = false; if (b) b.disabled = false;
      if (e) { console.warn('[centros de custo]', e); erro(e.code === '23505' ? 'Já existe um cadastro com esse nome.' : e.code === '42501' ? 'Seu usuário não pode mudar os centros de custo.' : 'Não deu para gravar. Confira a internet e tente de novo.'); if (!document.querySelector('#cpg-janela[open] .cpg-erro')) avisa('Não deu para gravar agora.', true); await reler(); return false; }
      fechar(); await reler(); avisa(pronto); return true;
    }
    const anota = (chave, detalhe) => { const c = chave.startsWith('conta:'); registrarAuditoria('centro_custo', 'Contas a Pagar', c ? 'lancamentos' : 'centros_regras', c ? chave.slice(6) : chave, detalhe); };
    const nomeChave = k => { const v = k.slice(k.indexOf(':') + 1), t = k.startsWith('conta:') ? acha(v) : k.startsWith('serie:') ? titulos().find(x => x.serie && x.serie.grupo === v) : null; return k.startsWith('plano:') ? 'Plano ' + v : k.startsWith('nome:') ? `Nome “${v}”` : (k.startsWith('serie:') ? 'Recorrência de ' : '') + (t ? t.quem : 'conta ' + v); };
    async function gravaRegra(chaves, destinos, motivo, tirar = []) {
      const antes = new Map([...chaves, ...tirar].map(k => { const t = k.startsWith('conta:') ? acha(k.slice(6)) : null, x = ctx.regras.get(k) || (t ? regraDe(t, ctx.regras) : k.startsWith('plano:') ? regraDoPlano(k.slice(6), ctx.regras) : null); return [k, x ? dizer(x.destinos, ctx) : 'regra do plano']; })), nomes = new Map([...chaves, ...tirar].map(k => [k, nomeChave(k)])), depois = dizer(destinos, ctx);
      const ok = await gravar([() => sbClient.from('centros_regras').upsert(chaves.map(chave => ({ chave, destinos, motivo: motivo || null })), { onConflict: 'chave' }), ...tirar.map(k => () => sbClient.from('centros_regras').delete().eq('chave', k))], 'Centro de custo gravado.');
      if (ok) { for (const k of chaves) anota(k, `${nomes.get(k)}: ${antes.get(k)} → ${depois}${motivo ? ' · ' + motivo : ''}`); for (const k of tirar) anota(k, `${nomes.get(k)}: saiu a regra ${antes.get(k)}`); }
      return ok;
    }

    // ---------- o que cada botão faz ----------
    const muda = campos => { Object.assign(E, campos); P.desenhar(); }, comCtx = f => async (...a) => { if (!ctx) await carregar(); if (!ctx) return avisa(falha, true); f(...a); };
    const ACOES = {
      ctVisao: v => muda({ ctVisao: +v }), ctDeNovo: () => { falha = ''; P.desenhar(); }, mesVaiCt: v => muda({ mes: v }), ctPartes: v => verPartes(+v), ctVaiArea: v => { muda({ ctArea: v, ctVisao: GERAL }); window.scrollTo(0, 0); }, ctSemArea: () => muda({ ctArea: '' }), ctOsDe: v => { muda({ ctArea: v, ctVisao: OS }); window.scrollTo(0, 0); },
      ctSoltas: () => { muda({ ctVisao: RATEIOS, ctTipo: SOLTO, ctBusca: '', ctArea: '', ctLinhas: 30 }); document.getElementById('cpg-ct-lista')?.closest('.cpg-cx').scrollIntoView({ block: 'start', behavior: 'smooth' }); }, ctMais: () => muda({ ctMais: true }), ctMaisLinhas: () => { E.ctLinhas += 60; document.getElementById('cpg-ct-lista').innerHTML = listaContas(); }, ctGrupo: (v, b) => { E.ctGrupos[v] = b.getAttribute('aria-expanded') === 'true'; P.desenhar(); },
      ctMuda: comCtx(id => mudar({ ids: [id] })), ctMudaPlano: v => mudar({ plano: v }), ctVarias: comCtx(ids => mudar({ ids })), ctLigar: ligar, ctCadastrar: cadastrar, ctArea: janArea, ctProjeto: janProjeto, ctSimular: simular,
      ctParteMais: () => { formNaTela().querySelector('.cpg-partes-l').insertAdjacentHTML('beforeend', linhaParte('c', 0)); previa(); }, ctParteTira: (_, b) => { if (formNaTela().querySelectorAll('.cpg-parte').length > 1) b.closest('.cpg-parte').remove(); previa(); },
      ctParteIgual: () => { const l = [...formNaTela().querySelectorAll('[name=pp]')]; l.forEach((c, i) => { c.value = ((Math.floor(CEM / l.length) + (i < CEM % l.length ? 1 : 0)) / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }); }); previa(); },
      ctTira: async k => { const x = ctx.regras.get(k); if (!x || !confirm(`Tirar a regra de ${nomeChave(k)}?\n\nVolta a valer a regra do plano de contas.`)) return; const nome = nomeChave(k), era = dizer(x.destinos, ctx); if (await gravar([() => sbClient.from('centros_regras').delete().eq('chave', k)], 'Regra tirada.')) anota(k, `${nome}: saiu a regra ${era}`); },
      ctAreaTira: async id => { const a = ctx.area.get(+id), usa = [...ctx.regras.values()].filter(x => x.destinos.some(y => y.d === 'a:' + id)).length, pr = ctx.projetos.filter(p => p.area_id === +id).length; if (pr) return erro(`Há ${um(pr, 'projeto', 'projetos')} neste bairro. Mude o bairro ${pr === 1 ? 'dele' : 'deles'} antes.`); if (!confirm(`Tirar ${a.nome} dos centros de custo?\n\nOs clientes dele passam a contar em “Outras localidades”.${usa ? `\n${um(usa, 'regra fica', 'regras ficam')} sem destino, em “A classificar”.` : ''}`)) return; if (await gravar([() => sbClient.from('centros_areas').update({ ativa: false }).eq('id', +id)], 'Bairro tirado do cadastro.')) registrarAuditoria('centro_custo', 'Contas a Pagar', 'centros_areas', id, `Área ${a.nome}: saiu do cadastro`); },
      ctProjetoTira: async id => { const p = ctx.projeto.get(+id); if (!confirm(`Tirar o projeto ${p.nome}?\n\nAs contas ligadas a ele ficam em “A classificar”.`)) return; if (await gravar([() => sbClient.from('centros_projetos').update({ ativo: false }).eq('id', +id)], 'Projeto tirado do cadastro.')) registrarAuditoria('centro_custo', 'Contas a Pagar', 'centros_projetos', id, `Projeto ${p.nome}: saiu do cadastro`); },
      ctCsv: v => { const g = grupos[+v]; if (g) P.salvaCsv(['Nº', 'Quem recebe', 'Plano de contas', 'Vencimento', 'Valor da conta', 'Parte aqui', 'Pago', 'Em aberto'], porConta(g.partes).map(q => [q.t.id, q.t.quem, q.t.plano, D.dataBr(q.t.venc), D.semRS(q.t.valor), D.semRS(q.valor), D.semRS(q.pago), D.semRS(q.valor - q.pago)]), nomeArq(g.nome)); },
      ctExcel: () => {
        const l = r.partes; if (!l.length) return avisa('Não há linhas para exportar.', true);
        baixar(D.planilha({ titulo: 'Centros de custo', descricao: `${mesesTxt()} · Pelo vencimento · ${E.ctArea === '' ? 'Todos os bairros' : ctx.area.get(+E.ctArea).nome} · ${E.ctCheio ? 'Com a parte da empresa' : 'Só a operação'}`, aba: 'Centros de custo', cab: ['Quem recebe', 'Vencimento', 'Plano de contas', 'Destino', 'Bairro', 'Projeto', 'Parte (%)', 'Valor', 'Pago', 'Em aberto', 'Como foi dividido', 'Regra', 'Nº'], tipos: ['s', 'd', 's', 's', 's', 's', 'n', 'm', 'm', 'm', 's', 's', 'n'],
          linhas: l.map(p => [p.t.quem, p.t.venc, p.t.plano, TIPOS[p.k], p.area == null ? '' : ctx.area.get(p.area).nome, p.projeto ? ctx.projeto.get(p.projeto).nome : '', Math.round(1e4 * p.valor / p.t.valor) / 100, p.valor, p.pago, p.aberto, dizer([{ d: p.d, p: CEM }], ctx), daRegra(p.regra.chave), p.t.id]), rodape: ['Total', '', '', '', '', '', '', r.total, soma(l, p => p.pago), soma(l, p => p.aberto)] }), nomeArq('centros de custo') + '.xlsx', EXCEL);
      },
    };
    const MUDA = { ctArea: v => muda({ ctArea: v }), ctSpan: v => muda({ ctSpan: +v }), ctCheio: v => muda({ ctCheio: !!v }), ctTipo: v => { Object.assign(E, { ctTipo: v, ctLinhas: 30 }); document.getElementById('cpg-ct-lista').innerHTML = listaContas(); }, ctParte: previa, ctMarca: v => { if (!ligadas.delete(v)) ligadas.add(v); },
      ctJeito: v => { if (/^[ap]:/.test(v)) formNaTela().querySelector(`[name=jeito][value=${v[0]}]`).checked = true; previa(); } };
    const DIGITA = { ctBusca: v => { Object.assign(E, { ctBusca: v, ctLinhas: 30 }); document.getElementById('cpg-ct-lista').innerHTML = listaContas(); }, ctParte: previa, ctSim: resultadoSim, ctLiga: v => { document.getElementById('cpg-liga').innerHTML = linhasLiga(v, document.querySelector('#cpg-janela form').dataset.d); } };
    const inteiro = v => (String(v || '').trim() === '' ? null : Math.trunc(+v));
    const ENVIA = {
      ctSim: resultadoSim,
      ctRegra: async (f, d) => {
        const destinos = lerDestinos(f), l = contasDoAlvo(), t = l.length === 1 ? l[0] : null, motivo = String(d.get('motivo') || '').trim(), partes = d.get('jeito') === 'partes'; if (!destinos.length) return erro('Escolha para onde vai.');
        const ruim = impede(destinos, l); if (ruim) return erro(ruim); if (partes && !motivo) return erro('Escreva o critério da divisão, por exemplo “metros de cabo usados em cada bairro”.');
        if (!t) return gravaRegra(alvo.plano ? ['plano:' + D.codigoPlano(alvo.plano)] : l.map(x => 'conta:' + x.id), destinos, motivo);
        // valer para mais contas só funciona nesta se a regra só dela sair do caminho
        const [conta, serie, nome] = chavesDa(t), k = { conta, serie, nome, plano: 'plano:' + t.codigo }[d.get('vale')], ordem = [conta, serie, nome], tirar = ordem.slice(0, ordem.includes(k) ? ordem.indexOf(k) : 3).filter(x => x && ctx.regras.has(x));
        return gravaRegra([k], destinos, motivo, tirar);
      },
      ctLiga: f => { const ids = [...ligadas]; if (!ids.length) return erro('Marque pelo menos uma conta.'); return gravaRegra(ids.map(x => 'conta:' + x), [{ d: f.dataset.d, p: CEM }], ''); },
      ctArea: async (f, d) => {
        const id = +f.dataset.id || null, nome = String(d.get('nome')).trim(), linha = { nome, regiao: String(d.get('regiao')).trim(), bairros: d.getAll('bairros'), fibra_id: d.get('fibra_id') || null, projeto_ixc: d.get('projeto_ixc') || null, imoveis: inteiro(d.get('imoveis')) || null }; if (!nome) return erro('Dê um nome.');
        if (ctx.lista.some(a => a.id !== id && D.norm(a.nome) === D.norm(nome))) return erro('Já existe um bairro com esse nome.'); const era = id ? ctx.area.get(id) : null;
        if (await gravar([() => (id ? sbClient.from('centros_areas').update(linha).eq('id', id) : sbClient.from('centros_areas').insert({ ...linha, ativa: true }))], id ? 'Bairro atualizado.' : 'Bairro cadastrado.')) registrarAuditoria('centro_custo', 'Contas a Pagar', 'centros_areas', id, `Área ${nome}: ${id ? 'mudou o cadastro' + (era && era.nome !== nome ? ', era ' + era.nome : '') : 'cadastrada'} · ${linha.bairros.length ? linha.bairros.join(', ') : 'nenhum bairro'}`);
      },
      ctProjeto: async (f, d) => {
        const id = +f.dataset.id || null, nome = String(d.get('nome')).trim(), orc = D.lerValor(d.get('orcamento')), meta = inteiro(d.get('meta_imoveis')) || null, imoveis = inteiro(d.get('imoveis')) || 0; if (!nome) return erro('Dê um nome.'); if (!(orc > 0)) return erro('Escreva o orçamento, por exemplo 15.000,00.'); if (meta && imoveis > meta) return erro('Os imóveis já cobertos passam da meta. Confira os dois números.'); if (ctx.projetos.some(p => p.id !== id && D.norm(p.nome) === D.norm(nome))) return erro('Já existe um projeto com esse nome.');
        const linha = { nome, area_id: +d.get('area_id'), fase: d.get('fase'), inicio: d.get('inicio') + '-01', orcamento: orc / 100, meta_imoveis: meta, imoveis, metros: inteiro(d.get('metros')) || 0, fibra_id: d.get('fibra_id') || null };
        if (await gravar([() => (id ? sbClient.from('centros_projetos').update(linha).eq('id', id) : sbClient.from('centros_projetos').insert({ ...linha, ativo: true }))], id ? 'Projeto atualizado.' : 'Projeto cadastrado. Agora ligue as contas a ele.')) { registrarAuditoria('centro_custo', 'Contas a Pagar', 'centros_projetos', id, `Projeto ${nome}: ${id ? 'mudou o cadastro' : 'cadastrado'} · orçamento ${D.reais(orc)}, ${linha.fase}`); if (!id) muda({ ctVisao: PROJETOS }); }
      },
    };
    // chamada pelo Contas a Pagar quando a leitura termina com uma conta aberta
    const encheConta = t => { const el = document.getElementById('cpg-ct-conta'); if (el && t) el.innerHTML = ctx ? miolo(t) : nota(falha); };
    return { desenhar, carregar, naConta, encheConta, pronto: () => !!ctx, vencer: () => { lidoEm = 0; }, ACOES, MUDA, DIGITA, ENVIA };
  };
})(typeof window !== 'undefined' ? window : globalThis);
