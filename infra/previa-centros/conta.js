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
