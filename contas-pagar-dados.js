/* Contas a Pagar: as regras e os números, sem tela. Nada aqui grava.
   Lê os lançamentos como o MoviOne guarda (um título e, quando ele é pago em partes,
   uma linha por pagamento apontando para ele em parcialDe) e monta cada título com os
   seus pagamentos. Tudo em centavos inteiros:
   valor do título = pagamentos que valem + saldo em aberto. */
(function (raiz) {
  'use strict';

  // ---------- datas (texto aaaa-mm-dd; as contas são feitas ao meio-dia UTC) ----------
  const pad = n => String(n).padStart(2, '0');
  const meioDia = d => new Date(d + 'T12:00:00Z');
  const iso = d => d.toISOString().slice(0, 10);
  const somar = (d, n) => iso(new Date(+meioDia(d) + n * 864e5));
  const dif = (a, b) => Math.round((meioDia(a) - meioDia(b)) / 864e5);
  const mesMais = (m, n) => { const a = meioDia(m + '-01'); a.setUTCMonth(a.getUTCMonth() + n); return iso(a).slice(0, 7); };
  const fimDoMes = m => somar(mesMais(m, 1) + '-01', -1);
  const MESES = 'Janeiro Fevereiro Março Abril Maio Junho Julho Agosto Setembro Outubro Novembro Dezembro'.split(' ');
  const rotuloMes = m => MESES[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4);
  const mesCurto = d => MESES[+d.slice(5, 7) - 1].slice(0, 3) + '/' + d.slice(2, 4);
  const dataBr = d => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—');
  const umAnoAntes = d => { const m = mesMais(d.slice(0, 7), -12); return m + '-' + pad(Math.min(+fimDoMes(m).slice(8), +d.slice(8))); };

  // ---------- dinheiro ----------
  const cent = v => Math.round((Number(v) || 0) * 100);
  const reais = c => 'R$ ' + (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const semRS = c => (c / 100).toFixed(2).replace('.', ',');
  const soma = (lista, f = x => x.valor) => lista.reduce((s, x) => s + f(x), 0);
  const pct = (n, d) => (d ? (100 * n / d).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' : '—');
  const variacao = (v, antes) => (antes ? (v > antes ? '+' : '') + pct(v - antes, antes) : v ? 'Novo' : '—');
  // "1.250,90", "1250,9", "1250.90" → centavos (NaN se não der para entender)
  function lerValor(s, negativo = false) {
    let t = String(s ?? '').trim(), sinal = 1;
    if (negativo && t.startsWith('-')) { sinal = -1; t = t.slice(1).trim(); }
    t = t.replace(/^R\$\s*/i, '');
    if (/^\d{1,9}\.\d{1,2}$/.test(t)) return Math.round(Number(t) * 100) * sinal;
    if (!/^(\d{1,9}|\d{1,3}(\.\d{3}){1,2})(,\d{1,2})?$/.test(t)) return NaN;
    return Math.round(Number(t.replace(/\./g, '').replace(',', '.')) * 100) * sinal;
  }

  // ---------- o que cada conta é ----------
  const CATEGORIAS = ['Infraestrutura', 'Pessoal', 'Operação', 'Administrativo', 'Impostos e financeiro'];
  // o plano de contas em cinco grupos, só para os gráficos. Vale a primeira regra que servir
  const REGRAS = [['5.5.5', 3], ['5.5.1', 3], ['5.5.2', 3], ['5.5.3', 3], ['5.2.14', 0], ['4.3.1', 1], ['4.2', 0], ['5.6', 0], ['6.5', 0], ['5.3', 1],
    ['4.4', 2], ['4.3', 2], ['5.5', 2], ['5.2', 3], ['5.4', 3], ['5.8', 3], ['6', 3], ['3', 4], ['4.1', 4], ['5.1', 4], ['7', 4]];
  const codigoPlano = plano => (/^(\d+(?:\.\d+)*)/.exec(String(plano || '').trim()) || [])[1] || '';
  const nomePlano = plano => String(plano || '').trim().replace(/^\d+(\.\d+)*\.?\s*/, '') || 'Sem plano de contas';
  function categoria(plano) {
    const c = codigoPlano(plano), r = REGRAS.find(([p]) => c === p || c.startsWith(p + '.'));
    return CATEGORIAS[r ? r[1] : 3];
  }
  const SIGLAS = new Set('IXC ONU OLT CTO PON FO VT VR INSS FGTS DAS TI IPTU IPVA SVA SPC WI-FI NF PIX TV SMS IA RN'.split(' '));
  const LIGACAO = new Set('de da do das dos e a o em com para por'.split(' '));
  // tudo em maiúsculas cansa a leitura: "LINK DE INTERNET" → "Link de Internet" (só na tela)
  function caixaBoa(t) {
    if (!/[A-ZÀ-Ý]{4}/.test(t) || /[a-zà-ý]/.test(t)) return t;
    return t.split(/(\s+|\/)/).map((p, i) => (SIGLAS.has(p) || /\d/.test(p) ? p : i && LIGACAO.has(p.toLowerCase()) ? p.toLowerCase() : p.charAt(0) + p.slice(1).toLowerCase())).join('');
  }
  // o nome da conta sem as marcas que o sistema põe no histórico
  function nomeDaConta(historico) {
    const t = String(historico || '').replace(/<[^>]*>/g, '').replace(/\s*\[(CANCELADO|ESTORNADO)[^\]]*\]/gi, '')
      .replace(/\s*\((recorr[eê]ncia|parcela)\s+\d+\s*\/\s*\d+\)/gi, '').split(' — ')[0].replace(/\s+/g, ' ').trim();
    return caixaBoa(/^\d+(\.\d+)+\s+\S/.test(t) ? t.replace(/^\d+(\.\d+)+\s+/, '') : t);
  }
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

  // ---------- lançamentos → títulos ----------
  const cancelada = l => !!(l.cancelado || l.status === 'Cancelado');
  const pagou = l => l.status === 'Pago' && !cancelada(l);
  const ehPagar = l => (l.tipo === 'pagar' || l.tipo === 'receber' ? l.tipo === 'pagar' : !!(l.aPagar || l.pago || l.status === 'A Pagar' || l.status === 'Pago'));

  // a conta que a equipe deixa por mês só para ter noção da tarifa da Lytex: a tarifa que vem do IXC
  // vai abatendo dela, do mês da virada em diante (a mesma regra de ixc_receber_eh_projecao, em infra/ixc-receber.sql)
  const ehProjecao = l => l.origem !== 'ixc' && l.parcialDe == null && codigoPlano(l.plano) === '4.1.2' && /lytex/i.test(l.conta || '') && String(l.data || '') >= '2026-12-01';

  function montar(lancamentos, hoje) {
    const linhas = [];
    (lancamentos || []).forEach((l, idx) => { if (l && !l.deletado && ehPagar(l)) linhas.push({ l, idx }); });
    const donos = new Set(linhas.filter(x => x.l.parcialDe == null && x.l.id != null).map(x => +x.l.id)), partes = new Map();
    for (const x of linhas) {
      if (x.l.parcialDe == null || !pagou(x.l)) continue;
      const k = +x.l.parcialDe; if (!partes.has(k)) partes.set(k, []);
      partes.get(k).push(x);
    }
    const pagamento = ({ l, idx }, ultimo) => ({ valor: cent(l.pago), data: String(l.dataEfetivacao || l.data || '').slice(0, 10), semData: !l.dataEfetivacao, conta: l.conta || 'Sem conta', forma: l.formaPagamento || '', id: l.id ?? null, idx, ultimo, ixc: l.origem === 'ixc' });
    const titulos = [];
    for (const x of linhas) {
      const { l, idx } = x, solta = l.parcialDe != null && !donos.has(+l.parcialDe);
      if (l.parcialDe != null && !(solta && pagou(l))) continue;           // a parte aparece dentro do título dela
      const pagamentos = (l.parcialDe == null ? partes.get(+l.id) || [] : []).map(p => pagamento(p, false));
      if (pagou(l)) pagamentos.push(pagamento(x, true));
      pagamentos.sort((a, b) => a.data.localeCompare(b.data) || a.ultimo - b.ultimo || (a.id || 0) - (b.id || 0));
      const pago = soma(pagamentos), aberto = !cancelada(l) && l.status === 'A Pagar' ? cent(l.aPagar) : 0;
      const era = /era R\$\s*([\d.]+,\d{2})/i.exec(String(l.historico || '').replace(/<[^>]*>/g, ''));
      const ixc = l.origem === 'ixc';                                       // a tarifa dos boletos vem do IXC, uma linha por dia: aqui só se consulta
      const projecao = ehProjecao(l);
      const nome = nomeDaConta(l.historico), quem = ixc ? 'Tarifa dos boletos' : String(l.fornecedor || '').trim() || nome || nomePlano(l.plano);
      const serie = l.parcGroupId || l.parcTotal ? { tipo: 'parcela', n: l.parcNum, de: l.parcTotal, grupo: l.parcGroupId || '' } : l.recGroupId ? { tipo: 'recorrência', n: l.recNum, de: l.recTotal, grupo: l.recGroupId } : null;
      titulos.push({
        id: l.id ?? null, idx, quem, chaveQuem: norm(quem), detalhe: (l.fornecedor || ixc) && nome ? nome : nomePlano(l.plano), nome, ixc, projecao,
        plano: String(l.plano || '').trim() || 'Sem plano de contas', codigo: codigoPlano(l.plano), cat: categoria(l.plano),
        conta: l.conta || 'Sem conta', forma: l.formaPagamento || '', doc: l.documento || '', venc: String(l.data || '').slice(0, 10), emissao: String(l.dataOriginal || l.data || '').slice(0, 10),
        agenda: aberto ? String(l.agendadoPara || '').slice(0, 10) : '', aprovada: l.aprovacao !== 'pendente', pagamentos, pago, aberto, valor: pago + aberto,
        cancelada: cancelada(l) && !pago, restoCancelado: cancelada(l) && pago ? Math.max(0, cent(l.valorTotalTitulo) - pago) || (era ? lerValor(era[1]) : 0) : 0,
        era: era ? lerValor(era[1]) : 0, estornada: !!l.estornado && l.status === 'A Pagar', quitada: pagou(l), cheque: l.cheque || '', serie, historico: String(l.historico || '').replace(/<[^>]*>/g, ''),
      });
    }
    for (const t of titulos) t.situacao = situacao(t, hoje);
    return titulos.filter(t => t.venc);
  }

  const aberta = t => !t.cancelada && t.aberto > 0;
  const vencida = (t, hoje) => aberta(t) && t.venc < hoje;
  const quando = t => t.agenda || t.venc;                                   // o dia em que o dinheiro sai
  function situacao(t, hoje) {
    if (t.cancelada) return 'Cancelada';
    if (!aberta(t)) return 'Paga';
    if (t.venc < hoje) return 'Vencida';
    if (t.venc === hoje) return 'Vence hoje';
    if (t.agenda) return 'Agendada';
    if (!t.aprovada) return 'Em aprovação';
    return t.pago ? 'Parcial' : 'A vencer';
  }
  const FILTROS = {
    'Todas': () => true, 'Em aberto': aberta, 'Vencidas': (t, h) => vencida(t, h), 'Vencem hoje': (t, h) => aberta(t) && t.venc === h,
    'Próximos 7 dias': (t, h) => aberta(t) && dif(t.venc, h) >= 0 && dif(t.venc, h) <= 6, 'A vencer': (t, h) => aberta(t) && t.venc > h,
    'Em aprovação': t => aberta(t) && !t.aprovada, 'A agendar': t => aberta(t) && t.aprovada && !t.agenda, 'Agendadas': t => aberta(t) && !!t.agenda,
    'Pagas em parte': t => aberta(t) && t.pago > 0, 'Pagas': t => !t.cancelada && !aberta(t), 'Com pagamento': t => t.pago > 0, 'Canceladas': t => t.cancelada || !!t.restoCancelado,
  };
  const casa = (t, filtro, hoje) => (FILTROS[filtro] || FILTROS.Todas)(t, hoje);
  const doMes = (titulos, mes) => titulos.filter(t => t.venc.startsWith(mes)).sort((a, b) => a.venc.localeCompare(b.venc) || b.valor - a.valor);
  const ativas = lista => lista.filter(t => !t.cancelada);

  // ---------- recortes e grupos ----------
  const CAMPOS = { cat: 'Categoria', plano: 'Plano de contas', quem: 'Quem recebe', conta: 'Conta de saída', forma: 'Forma de pagamento', situacao: 'Situação' };
  const PERIODOS = ['Mês selecionado', 'Últimos 3 meses', 'Últimos 6 meses', 'Últimos 12 meses', 'Ano até o mês', 'Escolher datas'];
  function intervalo(mes, modo, datas) {
    if (modo === 5 && datas) return datas;
    return [mesMais(mes, 1 - [1, 3, 6, 12, +mes.slice(5)][modo]) + '-01', fimDoMes(mes)];
  }
  function anterior(faixa, modo, anoAntes) {
    if (anoAntes) return faixa.map(umAnoAntes);
    if (modo === 5) return [somar(faixa[0], -dif(faixa[1], faixa[0]) - 1), somar(faixa[0], -1)];
    const n = (+faixa[1].slice(0, 4) - +faixa[0].slice(0, 4)) * 12 + (+faixa[1].slice(5, 7) - +faixa[0].slice(5, 7)) + 1;
    return [mesMais(faixa[0].slice(0, 7), -n) + '-01', somar(faixa[0], -1)];
  }
  const baixa = (t, p) => ({ ...t, valor: p.valor, data: p.data, conta: p.conta, forma: p.forma, ehBaixa: true, titulo: t, pagamento: p });
  // base: 'venc' (o título, no vencimento), 'baixa' (cada pagamento, no dia dele) ou 'agenda'
  function recorte(titulos, [de, ate], base = 'venc', cortes = {}) {
    const out = [];
    for (const t of titulos) {
      if (t.cancelada) continue;
      for (const x of base === 'baixa' ? t.pagamentos.map(p => baixa(t, p)) : [t]) {
        const d = base === 'baixa' ? x.data : base === 'agenda' ? t.agenda : t.venc;
        if (!d || d < de || d > ate) continue;
        if (Object.entries(cortes).some(([k, v]) => (x[k] || 'Não informado') !== v)) continue;
        out.push(x);
      }
    }
    const dia = x => (base === 'baixa' ? x.data : base === 'agenda' ? x.agenda : x.venc);
    return out.sort((a, b) => dia(a).localeCompare(dia(b)));
  }
  // as contas com algum pagamento entre as duas datas, seja qual for o vencimento. O que foi pago nelas fica em "per"
  function pagasEntre(titulos, [de, ate], conta = '') {
    const out = [];
    for (const t of titulos) {
      const p = t.cancelada ? [] : t.pagamentos.filter(x => x.data >= de && x.data <= ate && (!conta || x.conta === conta));
      if (p.length) out.push({ ...t, per: { valor: soma(p), n: p.length, ultimo: p.at(-1) } });
    }
    return out;
  }
  function grupos(lista, chave, f = x => x.valor) {
    const m = new Map();
    for (const x of lista) {
      const nome = typeof chave === 'function' ? chave(x) : x[chave] || 'Não informado', k = chave === 'quem' ? x.chaveQuem : nome;
      if (!m.has(k)) m.set(k, { nome, itens: [] });
      m.get(k).itens.push(x);
    }
    return [...m.values()].map(g => ({ ...g, valor: soma(g.itens, f) })).sort((a, b) => b.valor - a.valor);
  }
  function enxugar(lista, n = 5) {
    if (lista.length <= n) return lista;
    const resto = lista.slice(n - 1);
    return [...lista.slice(0, n - 1), { nome: 'Outros', valor: soma(resto), itens: resto.flatMap(g => g.itens) }];
  }
  const FAIXAS = ['Em dia', '1 a 7 dias', '8 a 15 dias', '16 a 30 dias', '31 a 60 dias', 'Mais de 60 dias'];
  const faixaDe = (t, hoje) => { const n = dif(hoje, t.venc); return n <= 0 ? 0 : n <= 7 ? 1 : n <= 15 ? 2 : n <= 30 ? 3 : n <= 60 ? 4 : 5; };
  const noPrazo = t => !aberta(t) && !!t.pagamentos.length && t.pagamentos.at(-1).data <= t.venc;
  // comparação de dois períodos, com a curva ABC quando pedida (A até 80% do gasto, B até 95%)
  function comparar(agora, antes, chave, f = x => x.valor) {
    const g = grupos(agora, chave, f), a = grupos(antes, chave, f), id = x => (chave === 'quem' ? norm(x.nome) : x.nome), velho = new Map(a.map(x => [id(x), x])), tem = new Set(g.map(id)), total = soma(g);
    let corre = 0;
    return [...g, ...a.filter(x => !tem.has(id(x))).map(x => ({ nome: x.nome, itens: [], valor: 0 }))].map(x => {
      const v = velho.get(id(x)), classe = !x.valor ? '—' : corre / total < .8 ? 'A' : corre / total < .95 ? 'B' : 'C'; corre += x.valor;
      return { nome: x.nome, itens: x.itens, antes: v ? v.itens : [], valor: x.valor, valorAntes: v ? v.valor : 0, parte: pct(x.valor, total), acumulado: pct(corre, total), classe };
    });
  }

  // ---------- projeção do caixa, dia a dia ----------
  // O que venceu (ou estava agendado) antes do primeiro dia entra no primeiro dia.
  function projecao(titulos, { hoje, dias = 30, porAgenda = true, cenario = null, comEntradas = true }) {
    const ate = somar(hoje, dias - 1), pontos = Array.from({ length: dias }, (_, i) => ({ data: somar(hoje, i), itens: [], saida: 0, previsto: 0, entrada: 0 }));
    const sai = t => (porAgenda ? quando(t) : t.venc), todas = titulos.filter(aberta);
    for (const t of todas) { const d = sai(t); if (d > ate) continue; const p = pontos[Math.max(0, dif(d, hoje))]; p.itens.push(t); p.saida += t.aberto; }
    for (const e of (cenario && cenario.entradas) || []) if (e.data >= hoje && e.data <= ate) pontos[dif(e.data, hoje)].previsto += e.valor;
    let saldo = cenario ? cenario.saldo : 0, acumulado = 0, entrou = 0;
    for (const p of pontos) {
      entrou += p.previsto; p.entrada = comEntradas ? p.previsto : 0; acumulado += p.saida; saldo += p.entrada - p.saida;
      p.saldo = saldo; p.outro = saldo + (comEntradas ? -entrou : entrou); p.acumulado = acumulado; p.itens.sort((a, b) => b.aberto - a.aberto);
    }
    const itens = pontos.flatMap(p => p.itens), pior = pontos.reduce((m, p) => (p.saldo < m.saldo ? p : m));
    return { de: hoje, ate, pontos, itens, saida: acumulado, entradas: entrou, final: saldo, pior, maior: pontos.reduce((m, p) => (p.saida > m.saida ? p : m)),
      vencidas: itens.filter(t => t.venc < hoje), semAgenda: itens.filter(t => !t.agenda), abaixo: cenario ? pontos.find(p => p.saldo < cenario.reserva) : undefined,
      negativo: pontos.find(p => p.saldo < 0), outroNegativo: pontos.find(p => p.outro < 0), falta: cenario ? Math.max(0, cenario.reserva - pior.saldo) : 0,
      depois: todas.filter(t => t.venc <= ate && sai(t) > ate), atrasoMarcado: itens.filter(t => t.agenda && t.agenda > t.venc), cenario, porAgenda, comEntradas };
  }

  // ---------- os indicadores do mês ----------
  function indicadores(lista, hoje) {
    const a = ativas(lista), o = a.filter(aberta), v = o.filter(t => t.venc < hoje), pagas = a.filter(t => !aberta(t) && t.pagamentos.length), emDia = pagas.filter(noPrazo), ag = o.filter(t => t.agenda), prox = o.filter(t => casa(t, 'Próximos 7 dias', hoje)), ab = x => x.aberto;
    return { pagas: pagas.length, emDia: emDia.length, vencido: soma(v, ab), aberto: soma(o, ab), agendado: soma(ag, ab), pago: soma(a, x => x.pago), total: soma(a), nVencidas: v.length,
      atraso: v.length ? v.reduce((s, t) => s + dif(hoje, t.venc), 0) / v.length : 0, proximos: soma(prox, ab), nProximos: prox.length };
  }

  // ---------- relatórios ----------
  // tipos de coluna: s texto, d data, m dinheiro (centavos), n número
  const CATALOGO = [
    { nome: 'Contas por vencimento', texto: 'Todas as contas do período, com o pago e o que falta', icone: 'ReceiptText', base: 'venc', lado: 0 },
    { nome: 'Pagamentos realizados', texto: 'Cada pagamento, inclusive em partes, no dia em que saiu', icone: 'Banknote', base: 'baixa', lado: 1 },
    { nome: 'Em aberto', texto: 'Vencidas e a vencer que ainda não foram pagas', icone: 'Clock3', base: 'venc', lado: 0, so: aberta, saldo: true },
    { nome: 'Somente vencidas', texto: 'O que passou do prazo, com os dias de atraso', icone: 'CircleAlert', base: 'venc', lado: 0, so: (t, h) => vencida(t, h), saldo: true },
    { nome: 'Pagas em parte', texto: 'Contas com parte paga e resto em aberto', icone: 'ListChecks', base: 'venc', lado: 0, so: t => aberta(t) && t.pago > 0, saldo: true },
    { nome: 'Pagamentos agendados', texto: 'O que está marcado, pela data do agendamento', icone: 'CalendarClock', base: 'agenda', lado: 0, so: aberta, saldo: true },
    { nome: 'Sem agendamento', texto: 'Contas em aberto que ainda não têm dia marcado', icone: 'CalendarPlus', base: 'venc', lado: 0, so: t => aberta(t) && !t.agenda, saldo: true },
    { nome: 'Pagamentos em atraso', texto: 'O que foi pago depois do vencimento', icone: 'FileClock', base: 'baixa', lado: 1, so: x => x.data > x.venc },
    { nome: 'Por conta de saída', texto: 'De qual banco ou caixa o dinheiro saiu', icone: 'Landmark', base: 'baixa', lado: 1, grupo: 'conta' },
    { nome: 'Por forma de pagamento', texto: 'Pix, boleto, dinheiro e outras formas', icone: 'CreditCard', base: 'baixa', lado: 1, grupo: 'forma' },
    { nome: 'Por categoria', texto: 'Infraestrutura, pessoal, operação e outras', icone: 'ChartPie', base: 'venc', lado: 2, grupo: 'cat' },
    { nome: 'Por plano de contas', texto: 'Cada item do plano de contas', icone: 'Layers', base: 'venc', lado: 2, grupo: 'plano' },
    { nome: 'Por quem recebe', texto: 'Fornecedor ou, sem ele, o nome da conta', icone: 'Building2', base: 'venc', lado: 2, grupo: 'quem' },
    { nome: 'Dia a dia', texto: 'Quanto falta pagar em cada vencimento', icone: 'CalendarDays', base: 'venc', lado: 0, grupo: 'dia', so: aberta, saldo: true },
    { nome: 'Tempo de atraso', texto: 'Saldo em dia e vencido, por faixa de dias', icone: 'CalendarRange', base: 'venc', lado: 2, grupo: 'faixa', so: aberta, saldo: true },
    { nome: 'Mês a mês', texto: 'Contas e valores por mês de vencimento', icone: 'ChartSpline', base: 'venc', lado: 2, grupo: 'mes' },
    { nome: 'Comparativo de despesas', texto: 'O período contra o anterior ou o ano passado', icone: 'ChartColumn', base: 'venc', lado: 2, grupo: 'comparar' },
  ];
  function relatorio(i, { titulos, faixa, faixaAntes, cortes = {}, busca = '', hoje }) {
    const r = CATALOGO[i], quer = norm(busca), base = r.base;
    const pega = f => recorte(titulos, f, base, cortes).filter(x => (!r.so || r.so(x, hoje)) && (!quer || norm([x.quem, x.nome, x.detalhe, x.plano, x.cat, x.conta, x.forma, x.doc, x.id].join(' ')).includes(quer)));
    const a = pega(faixa), antes = r.grupo === 'comparar' ? pega(faixaAntes) : [], cx = base === 'baixa', total = soma(a), pago = cx ? total : soma(a, x => x.pago), ab = cx ? 0 : soma(a, x => x.aberto);
    let cab, tipos, linhas, rodape;
    if (r.grupo === 'comparar') {
      cab = ['Categoria', 'Contas', 'Agora', 'Antes', 'Variação', 'Parte do total']; tipos = ['s', 'n', 'm', 'm', 's', 's'];
      linhas = comparar(a, antes, 'cat').map(g => ({ itens: g.itens, antes: g.antes, v: [g.nome, g.itens.length, g.valor, g.valorAntes, variacao(g.valor, g.valorAntes), g.parte] }));
      rodape = ['Total', a.length, total, soma(antes), variacao(total, soma(antes)), total ? '100%' : '—'];
    } else if (r.grupo) {
      const chave = { faixa: t => faixaDe(t, hoje), mes: t => t.venc.slice(0, 7), dia: t => t.venc }[r.grupo] || r.grupo, titulo = CAMPOS[r.grupo] || { faixa: 'Atraso', mes: 'Mês', dia: 'Vencimento' }[r.grupo];
      cab = cx ? [titulo, 'Pagamentos', 'Pago', 'Parte do total', 'No prazo', 'Em atraso', 'Valor médio'] : [titulo, 'Contas', 'Valor', 'Pago', 'Em aberto', 'Vencido', 'Parte do total'];
      tipos = cx ? ['s', 'n', 'm', 's', 'm', 'm', 'm'] : [r.grupo === 'dia' ? 'd' : 's', 'n', 'm', 'm', 'm', 'm', 's'];
      const linha = (nome, g) => (cx ? [nome, g.length, soma(g), pct(soma(g), total), soma(g.filter(x => x.data <= x.venc)), soma(g.filter(x => x.data > x.venc)), g.length ? Math.round(soma(g) / g.length) : 0]
        : [nome, g.length, soma(g), soma(g, x => x.pago), soma(g, x => x.aberto), soma(g, x => (x.venc < hoje ? x.aberto : 0)), r.saldo ? pct(soma(g, x => x.aberto), ab) : pct(soma(g), total)]);
      const gs = grupos(a, chave); if (['faixa', 'mes', 'dia'].includes(r.grupo)) gs.sort((x, y) => (x.nome < y.nome ? -1 : 1));
      linhas = gs.map(g => ({ itens: g.itens, ordem: g.nome, v: linha(r.grupo === 'faixa' ? FAIXAS[g.nome] : r.grupo === 'mes' ? mesCurto(g.nome) : g.nome, g.itens) }));
      rodape = linha('Total', a);
    } else if (cx) {
      cab = ['Quem recebe', 'Pago em', 'Valor pago', 'Conta de saída', 'Forma', 'Vencimento', 'Atraso (dias)', 'Categoria', 'Plano de contas', 'Documento', 'Nº'];
      tipos = ['s', 'd', 'm', 's', 's', 'd', 'n', 's', 's', 's', 'n'];
      linhas = a.map(x => ({ itens: [x], v: [x.quem, x.data, x.valor, x.conta, x.forma, x.venc, Math.max(0, dif(x.data, x.venc)), x.cat, x.plano, x.doc, x.id] }));
      rodape = ['Total', '', total];
    } else {
      cab = ['Quem recebe', 'Vencimento', 'Situação', 'Valor', 'Pago', 'Em aberto', 'Categoria', 'Agendada para', 'Atraso (dias)', 'Plano de contas', 'Conta', 'Forma', 'Documento', 'Nº'];
      tipos = ['s', 'd', 's', 'm', 'm', 'm', 's', 'd', 'n', 's', 's', 's', 's', 'n'];
      linhas = a.map(x => ({ itens: [x], v: [x.quem, x.venc, x.situacao, x.valor, x.pago, x.aberto, x.cat, x.agenda, vencida(x, hoje) ? dif(hoje, x.venc) : 0, x.plano, x.conta, x.forma, x.doc, x.id] }));
      rodape = ['Total', '', '', total, pago, ab];
    }
    return { ...r, i, cab, tipos, linhas, rodape, itens: a, antes, total, pago, aberto: ab, cx };
  }
  const NUMERO = { 'Parte do total': 1, 'Variação': 1 };
  function ordenar(linhas, coluna, desce, titulo) {
    const peso = l => { const v = l.v[coluna]; if (['Mês', 'Atraso'].includes(titulo) && l.ordem !== undefined) return l.ordem;
      if (NUMERO[titulo] && typeof v === 'string') return v === 'Novo' ? Infinity : v === '—' ? -Infinity : parseFloat(v.replace(/\./g, '').replace(',', '.')); return v ?? ''; };
    return [...linhas].sort((a, b) => { const x = peso(a), y = peso(b); return x === y ? 0 : (desce ? -1 : 1) * (typeof x === 'number' && typeof y === 'number' ? (x < y ? -1 : 1) : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })); });
  }

  // ---------- saída em CSV e Excel ----------
  const texto = (v, t) => (v === '' || v == null ? '' : t === 'm' ? semRS(v) : t === 'd' ? dataBr(v) : v);
  // quem abre a planilha não pode rodar fórmula escondida num nome
  const csv = (cab, linhas) => '\ufeff' + [cab, ...linhas].map(l => l.map(v => { const s = String(v ?? ''); return '"' + (/^\s*[=+@-]/.test(s) && !/^-?\d+(,\d+)?$/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"'; }).join(';')).join('\r\n');
  const TABELA_CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c >>> 0; });
  function zip(arquivos) {
    const enc = new TextEncoder(), locais = [], central = [], num = (...l) => { const b = []; for (const [v, n] of l) for (let i = 0; i < n; i++) b.push((v >>> (8 * i)) & 255); return Uint8Array.from(b); };
    let pos = 0, tam = 0;
    for (const [nome, conteudo] of Object.entries(arquivos)) {
      const n = enc.encode(nome), b = enc.encode(conteudo); let crc = -1; for (const x of b) crc = (crc >>> 8) ^ TABELA_CRC[(crc ^ x) & 255];
      const meta = [[20, 2], [0x800, 2], [0, 2], [0, 2], [33, 2], [~crc, 4], [b.length, 4], [b.length, 4], [n.length, 2], [0, 2]], l = num([0x04034b50, 4], ...meta), c = num([0x02014b50, 4], [20, 2], ...meta, [0, 2], [0, 2], [0, 2], [0, 4], [pos, 4]);
      locais.push(l, n, b); central.push(c, n); pos += l.length + n.length + b.length; tam += c.length + n.length;
    }
    const q = Object.keys(arquivos).length, partes = [...locais, ...central, num([0x06054b50, 4], [0, 4], [q, 2], [q, 2], [tam, 4], [pos, 4], [0, 2])], tudo = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of partes) { tudo.set(p, o); o += p.length; }
    return tudo;
  }
  function planilha({ titulo, descricao = '', cab, tipos, linhas, rodape = [], aba = 'Contas a pagar' }) {
    const x = s => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]), col = i => (i > 25 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26);
    const M = 'http://schemas.openxmlformats.org/', S = M + 'spreadsheetml/2006/main', R = M + 'officeDocument/2006/relationships', P = M + 'package/2006/', T = 'application/vnd.openxmlformats-officedocument.spreadsheetml.', ult = linhas.length + 4, fim = col(cab.length - 1);
    const corpo = [[titulo], [descricao], cab, ...linhas, cab.map((_, i) => rodape[i] ?? '')].map((l, k) => {
      const topo = k < 3, pe = k === ult - 1;
      return `<row r="${k + 1}">` + l.map((v, i) => {
        if (v === '' || v == null) return '';
        const ref = col(i) + (k + 1), t = topo || (pe && i === 0) ? 's' : tipos[i];
        if (t !== 's' && typeof (t === 'd' ? dif(v, '1899-12-30') : v) === 'number') return `<c r="${ref}" s="${t === 'd' ? 3 : t === 'm' ? (pe ? 5 : 2) : pe ? 4 : 0}"><v>${t === 'd' ? dif(v, '1899-12-30') : t === 'm' ? v / 100 : v}</v></c>`;
        return `<c r="${ref}" t="inlineStr" s="${k === 0 || k === 2 ? 1 : pe ? 4 : 0}"><is><t>${x(v)}</t></is></c>`;
      }).join('') + '</row>';
    }).join('');
    const larg = cab.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(54, Math.max(h.length + 6, tipos[i] === 's' ? Math.max(14, ...linhas.map(l => String(l[i] ?? '').length + 4)) : 17))}" customWidth="1"/>`).join('');
    const est = [[0, 0, 0], [0, 1, 2], [164, 0, 0], [165, 0, 0], [0, 2, 0], [164, 2, 0]].map(([n, f, g]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${g}" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyFill="1"/>`).join('');
    const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    return zip({
      '[Content_Types].xml': `${H}<Types xmlns="${P}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${T}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${T}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}styles+xml"/></Types>`,
      '_rels/.rels': `${H}<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${H}<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="${x(aba)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `${H}<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': `${H}<styleSheet xmlns="${S}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF403CA0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6">${est}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      'xl/worksheets/sheet1.xml': `${H}<worksheet xmlns="${S}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${larg}</cols><sheetData>${corpo}</sheetData><autoFilter ref="A3:${fim}${linhas.length + 3}"/>${cab.length > 1 ? `<mergeCells count="2"><mergeCell ref="A1:${fim}1"/><mergeCell ref="A2:${fim}2"/></mergeCells>` : ''}</worksheet>`,
    });
  }

  raiz.ContasPagarDados = { pad, somar, dif, mesMais, fimDoMes, rotuloMes, mesCurto, dataBr, cent, reais, semRS, soma, pct, variacao, lerValor, CATEGORIAS, categoria, codigoPlano, nomePlano, nomeDaConta, caixaBoa, norm,
    montar, aberta, vencida, quando, FILTROS, casa, doMes, ativas, CAMPOS, PERIODOS, intervalo, anterior, recorte, pagasEntre, grupos, enxugar, FAIXAS, faixaDe, noPrazo, comparar, projecao, indicadores, CATALOGO, relatorio, ordenar, texto, csv, planilha };
})(typeof window !== 'undefined' ? window : globalThis);
