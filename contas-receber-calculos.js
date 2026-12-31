/* Contas do Contas a Receber que não dependem da tela (contas-receber.js): a curva de pagamento
   dos clientes, o que deve entrar em cada dia, o teste com os meses que já passaram e os números
   do mês. Valores em centavos, datas 'AAAA-MM-DD', dias corridos. Sem tela e sem banco: o mesmo
   arquivo roda no navegador (window.ReceberCalculos) e no Node (require), para os testes.

   Como a previsão funciona: para cada dia contado do vencimento (de 90 dias antes a 365 depois),
   mede-se, nos títulos que já passaram por ele, que parte do que ainda estava em aberto foi paga
   naquele dia (pelo valor, com pagamento em parte). Dessas taxas sai a curva de pagamento, uma
   para cada grupo de cliente da Cobrança inteligente; o grupo com pouco histórico se apoia na
   curva geral. Um título em aberto entra na previsão de acordo com o tempo que já tem: quem já
   está 40 dias atrasado segue a curva de quem estava 40 dias atrasado. */
(function (raiz) {
  'use strict';
  const DIA = 864e5, KMIN = -90, KMAX = 365, N = KMAX - KMIN + 1, GERAL = 5, PESO = 3e5;   // PESO: R$ 3 mil de curva geral em cada grupo
  const GRUPOS = ['Sem perfil', 'Paga em dia', 'Às vezes esquece', 'Costuma atrasar', 'Risco alto'];

  const num = d => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / DIA);
  const data = n => new Date(n * DIA).toISOString().slice(0, 10);
  const semanaDe = n => (n + 4) % 7;                                    // 0 = domingo (o dia 0 foi uma quinta)
  const mesMais = (m, k) => { const x = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + k, 1)); return x.toISOString().slice(0, 7); };
  const fimDoMes = m => data(num(mesMais(m, 1) + '-01') - 1);
  // o que uma baixa abateu do título: o recebido sem os juros e com o desconto
  const abate = b => Math.max(0, (b.valor || 0) - (b.acr || 0) + (b.desc || 0));
  const quitadoAte = (t, dia) => Math.min(t.valor, t.baixas.reduce((a, b) => a + (!dia || b.dia <= dia ? abate(b) : 0), 0));
  const emAberto = t => (t.sit === 'A' || t.sit === 'P' ? Math.max(0, t.falta || 0) : 0);
  // cancelado fica de fora; recebido sem baixa no IXC também (não dá para saber quando entrou)
  const conta = t => t.sit !== 'C' && t.valor > 0 && !(t.sit === 'R' && quitadoAte(t) < t.valor / 2);
  // na hora do teste, o título já existia, ou é mensalidade que a previsão pelos contratos teria contado
  const previsivel = (t, A) => num(t.emissao || t.venc) < A || (t.tipo === '1' && !t.prop);

  // o que foi abatido do título antes do dia A, contado em dias desde o vencimento
  function abatido(t, A) {
    const v = num(t.venc), l = []; let resta = t.valor;
    for (const b of t.baixas) {
      const d = num(b.dia); if (d >= A) continue;
      const p = Math.min(resta, abate(b)); if (p <= 0) continue;
      resta -= p; l.push([Math.max(KMIN, d - v), p]);
    }
    return { v, l: l.sort((x, y) => x[0] - y[0]), resta };
  }

  /* A curva de pagamento de cada grupo com o que se sabia antes do dia A (número do dia).
     S[g][i] = parte que ainda estaria em aberto depois do dia KMIN + i - 1 do vencimento.
     Só entram os títulos que venceram a partir de "desde": dos mais antigos, a tela só recebe os
     que ficaram em aberto ou foram pagos tarde, e eles puxariam a curva para baixo. */
  function curvas(titulos, A, grupo, desde) {
    const pago = [], risco = [], ini0 = desde ? num(desde) : -Infinity;
    for (let g = 0; g <= GERAL; g++) { pago.push(new Float64Array(N)); risco.push(new Float64Array(N + 1)); }
    for (const t of titulos) {
      if (!conta(t) || num(t.venc) < ini0) continue;
      const { v, l } = abatido(t, A), fim = Math.min(KMAX, A - 1 - v); if (fim < KMIN) continue;    // só os dias que já acabaram
      const gs = [GERAL, grupo(t)], marca = (a, b, x) => { for (const g of gs) { risco[g][a - KMIN] += x; risco[g][b - KMIN + 1] -= x; } };
      let resta = t.valor, ini = KMIN;
      for (const [k, p] of l) {
        if (k > fim) break;
        if (k >= ini) { marca(ini, k, resta); ini = k + 1; }
        for (const g of gs) pago[g][k - KMIN] += p;
        resta -= p; if (resta <= 0) break;
      }
      if (resta > 0 && ini <= fim) marca(ini, fim, resta);
    }
    const sP = [], sR = [];
    for (let g = 0; g <= GERAL; g++) {
      const r = risco[g], pp = new Float64Array(N + 1), rr = new Float64Array(N + 1);
      for (let i = 1; i < N; i++) r[i] += r[i - 1];
      for (let i = 0; i < N; i++) { pp[i + 1] = pp[i] + pago[g][i]; rr[i + 1] = rr[i] + r[i]; }
      sP.push(pp); sR.push(rr);
    }
    // até 20 dias depois do vencimento, dia a dia; depois, uma média que se alarga (há menos títulos tão atrasados)
    const janela = i => { const k = i + KMIN, w = k <= 20 ? 0 : Math.min(30, Math.round((k - 20) / 4)); return [Math.max(0, i - w), Math.min(N - 1, i + w)]; };
    const parte = (s, g, a, b) => s[g][b + 1] - s[g][a];
    const S = [];
    for (let g = 0; g <= GERAL; g++) {
      const s = new Float64Array(N + 1); s[0] = 1;
      for (let i = 0; i < N; i++) {
        const [a, b] = janela(i), rg = parte(sR, GERAL, a, b), geral = rg > 0 ? parte(sP, GERAL, a, b) / rg : 0;
        const h = g === GERAL ? geral : (parte(sP, g, a, b) + PESO * geral) / (parte(sR, g, a, b) + PESO);
        s[i + 1] = s[i] * (1 - Math.min(1, Math.max(0, h)));
      }
      S.push(s);
    }
    return { A, S, base: sR.map(r => r[N]) };
  }
  const resta = (s, k) => (k < KMIN ? 1 : s[Math.min(k, KMAX) - KMIN + 1]);
  // parte paga até k dias do vencimento, pela curva (para mostrar: 0 = até o vencimento)
  const pagoAte = (c, g, k) => 1 - resta(c.S[g], k);

  // o que estava em aberto no começo do dia A (dívida de mais de 1 ano fica de fora)
  function abertos(titulos, A, grupo, filtro) {
    const l = [];
    for (const t of titulos) {
      if (!conta(t) || (filtro && !filtro(t, A))) continue;
      const x = abatido(t, A); if (x.resta <= 0 || A - x.v > KMAX) continue;
      l.push({ t, v: x.v, valor: x.resta, g: grupo(t) });
    }
    return l;
  }

  // quanto entra em cada dia da semana perto da média, nos 182 dias antes de A
  function semana(titulos, A, n = 182) {
    const soma = new Float64Array(7), vezes = new Float64Array(7);
    for (let d = A - n; d < A; d++) vezes[semanaDe(d)]++;
    for (const t of titulos) for (const b of t.baixas) { const d = num(b.dia); if (d >= A - n && d < A) soma[semanaDe(d)] += abate(b); }
    const media = soma.reduce((a, b) => a + b, 0) / n; if (!media) return null;
    return Array.from(soma, (s, i) => (vezes[i] ? s / vezes[i] / media : 1));
  }

  /* O que deve entrar em cada dia, de A a A+H-1. Cada unidade é { v (vencimento, nº do dia), valor, g }
     e recebe .espera (quanto deve entrar no período) e .chance (essa parte do valor). */
  function prever(c, us, A, H, sem) {
    const dias = new Float64Array(H), vence = new Float64Array(H); let total = 0;
    for (const u of us) {
      const s = c.S[u.g], a = A - u.v, base = resta(s, a - 1); u.espera = 0; u.chance = 0;
      if (u.v >= A && u.v < A + H) vence[u.v - A] += u.valor;
      if (base < 1e-9) continue;
      let antes = base;
      for (let j = 0; j < H; j++) { const x = resta(s, a + j), e = u.valor * (antes - x) / base; antes = x; dias[j] += e; u.espera += e; }
      u.chance = u.espera / u.valor; total += u.espera;
    }
    // o costume de cada dia da semana (no domingo entra menos), sem mudar o total do período
    const fator = new Float64Array(H).fill(1);
    if (sem) {
      let a = 0, b = 0; for (let j = 0; j < H; j++) { a += dias[j]; b += dias[j] * sem[semanaDe(A + j)]; }
      if (a > 0 && b > 0) for (let j = 0; j < H; j++) fator[j] = sem[semanaDe(A + j)] * a / b;
    }
    let somado = 0;
    return { A, H, total, dias: Array.from(dias, (x, j) => { const valor = x * fator[j]; somado += valor; return { data: data(A + j), valor, somado, vence: vence[j], fator: fator[j] }; }) };
  }
  // quem deve pagar no dia j do período (para a lista do dia)
  function doDia(c, us, A, j, fator = 1) {
    const l = [];
    for (const u of us) {
      const s = c.S[u.g], a = A - u.v, base = resta(s, a - 1); if (base < 1e-9) continue;
      const e = u.valor * (resta(s, a + j - 1) - resta(s, a + j)) / base * fator; if (e >= 1) l.push({ u, valor: e, chance: e / u.valor });
    }
    return l.sort((x, y) => y.valor - x.valor);
  }

  /* Refaz a previsão no 1º dia de cada mês que já passou, só com o que se sabia naquele dia, e
     compara com o que entrou. "Novos" é o que entrou de cobrança que não dava para prever
     (venda, taxa, proporcional emitidos depois) e de dívida com mais de 1 ano. */
  function testar(titulos, { hoje, dias: H, grupo, meses = 6, desde }) {
    const fim = num(hoje), ini = num(desde) + 90, l = []; let m = hoje.slice(0, 7);
    for (let i = 0; i < 18 && l.length < meses; i++, m = mesMais(m, -1)) {
      const A = num(m + '-01'); if (A + H > fim) continue; if (A < ini) break;
      const c = curvas(titulos, A, grupo, desde), us = abertos(titulos, A, grupo, previsivel), p = prever(c, us, A, H);
      const dentro = new Map(us.map(u => [u.t, u])); let entrou = 0, novos = 0;
      for (const t of titulos) {
        if (t.sit === 'C') continue;
        let x = 0; for (const b of t.baixas) { const d = num(b.dia); if (d >= A && d < A + H) x += abate(b); }
        if (!x) continue; const u = dentro.get(t);
        if (u) entrou += Math.min(u.valor, x); else novos += x;
      }
      l.push({ de: data(A), ate: data(A + H - 1), previsto: p.total, entrou, novos, titulos: us.length });
    }
    return l;
  }
  // os cenários: o menor e o maior acerto dos testes (com pelo menos 3 testes; antes disso, 10% para cada lado)
  function cenarios(testes) {
    const r = testes.filter(x => x.previsto > 0).map(x => x.entrou / x.previsto);
    if (r.length < 3) return { baixo: .9, alto: 1.1, n: r.length, erro: null };
    const erro = r.reduce((a, x) => a + Math.abs(x - 1), 0) / r.length;
    return { baixo: Math.max(.5, Math.min(1, ...r)), alto: Math.min(1.5, Math.max(1, ...r)), n: r.length, erro };
  }

  /* Os números do mês m (até hoje, se for o mês atual). Recebido em dinheiro (com juros, menos
     desconto); prazo e "pago até o vencimento" pelo que foi abatido de cada título. */
  function indicadores(titulos, m, hoje) {
    const ant = mesMais(m, -1), atual = hoje.slice(0, 7) === m, lim = atual ? hoje.slice(8) : '31';
    const k = { mes: m, recebido: 0, n: 0, juros: 0, desconto: 0, dias: 0, antes: 0, prazo: null, venceu: 0, nVenceu: 0, emDia: 0, nEmDia: 0, ant, antValor: 0, antAberto: 0, antN: 0, antNAberto: 0 };
    const dias = new Set(); let pv = 0, pp = 0;
    for (const t of titulos) {
      if (t.sit === 'C') continue;
      const v = num(t.venc);
      for (const b of t.baixas) {
        if (b.dia.startsWith(m)) {
          k.recebido += b.valor; k.n++; k.juros += b.acr || 0; k.desconto += b.desc || 0; dias.add(b.dia);
          const d = num(b.dia) - v, p = abate(b); if (Math.abs(d) <= KMAX && p) { pv += d * p; pp += p; }
        } else if (b.dia.startsWith(ant) && b.dia.slice(8) <= lim) k.antes += b.valor;
      }
      if (!conta(t)) continue;
      if (t.venc.startsWith(m) && t.venc < hoje) { k.venceu += t.valor; k.nVenceu++; const q = quitadoAte(t, t.venc); k.emDia += q; if (q >= t.valor - 1) k.nEmDia++; }
      if (t.venc.startsWith(ant)) { k.antValor += t.valor; k.antN++; const a = emAberto(t); if (a > 0) { k.antAberto += a; k.antNAberto++; } }
    }
    k.dias = dias.size; k.prazo = pp ? pv / pp : null; k.ateDia = atual ? +lim : +fimDoMes(m).slice(8);
    return k;
  }
  // a carteira de hoje, sem a dívida de mais de 1 ano
  function carteira(titulos, hoje) {
    const H = num(hoje), por = new Map(); let atraso = 0, aVencer = 0, peso = 0, antiga = 0;
    for (const t of titulos) {
      const a = emAberto(t); if (!a || !conta(t)) continue;
      const d = H - num(t.venc);
      if (d <= 0) { aVencer += a; continue; }
      if (d > KMAX) { antiga += a; continue; }
      atraso += a; peso += a * d; por.set(t.cli.id, (por.get(t.cli.id) || 0) + a);
    }
    const maiores = [...por.values()].sort((x, y) => y - x), dez = maiores.slice(0, 10).reduce((x, y) => x + y, 0);
    return { atraso, aVencer, antiga, clientes: por.size, ponderado: atraso ? peso / atraso : 0, parte: atraso + aVencer ? atraso / (atraso + aVencer) : 0, dez, parteDez: atraso ? dez / atraso : 0 };
  }

  // ---------- painel, calendário e extrato (etapa 2) ----------
  /* O plano de contas de cada recebimento, como no Livro Diário (ixc_receber_movimento):
     mensalidade paga num mês depois do mês em que venceu é 3.1.4; o resto segue o tipo. */
  const planoDe = (t, dia) => ((t.tipo || '1') === '1' && t.venc.slice(0, 7) < dia.slice(0, 7) ? '3.1.4' : '3.1.' + (t.tipo || '1'));
  const mediana = l => { if (!l.length) return 0; const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  // recebido em cada um dos n meses que acabam em `ate`; só os meses que a tela guarda inteiros (desde)
  function meses(titulos, ate, n, desde) {
    const l = []; for (let i = n - 1; i >= 0; i--) { const m = mesMais(ate, -i); if (!desde || m >= desde.slice(0, 7)) l.push({ mes: m, valor: 0, n: 0 }); }
    const por = new Map(l.map(x => [x.mes, x]));
    for (const t of titulos) for (const b of t.baixas) { const x = por.get(b.dia.slice(0, 7)); if (x) { x.valor += b.valor; x.n++; } }
    return l;
  }
  // o mês m somado dia a dia, do dia 1 até `ate` (o dia do mês) ou até o fim
  function acumulado(titulos, m, ate) {
    const fim = +fimDoMes(m).slice(8), lim = ate ? Math.min(fim, +ate) : fim, v = new Float64Array(fim + 1);
    for (const t of titulos) for (const b of t.baixas) if (b.dia.startsWith(m)) v[+b.dia.slice(8)] += b.valor;
    const l = []; let s = 0; for (let d = 1; d <= lim; d++) { s += v[d]; l.push({ dia: d, valor: v[d], somado: s }); }
    return l;
  }
  // quem pesa no atraso de hoje (sem a dívida de mais de 1 ano): os n maiores devedores e o bairro com mais atraso
  function concentracao(titulos, hoje, n = 3) {
    const H = num(hoje), cli = new Map(), bai = new Map(); let total = 0;
    for (const t of titulos) {
      const a = emAberto(t); if (!a || !conta(t)) continue;
      const d = H - num(t.venc); if (d <= 0 || d > KMAX) continue;
      total += a; cli.set(t.cli.id, (cli.get(t.cli.id) || 0) + a);
      const nome = (t.cli && t.cli.bairro) || '', x = bai.get(nome) || { nome, valor: 0, clientes: new Set() }; x.valor += a; x.clientes.add(t.cli.id); bai.set(nome, x);
    }
    const top = [...cli.values()].sort((x, y) => y - x).slice(0, n), maiores = top.reduce((x, y) => x + y, 0), b = [...bai.values()].sort((x, y) => y.valor - x.valor)[0];
    return { total, clientes: cli.size, n: top.length, maiores, parte: total ? maiores / total : 0, bairros: bai.size,
      bairro: b ? { nome: b.nome, valor: b.valor, clientes: b.clientes.size, parte: total ? b.valor / total : 0 } : null };
  }

  // ---------- BI (etapa 3) ----------
  // faixas do valor do título, em centavos (o limite de cima fica de fora)
  const FAIXAS_VALOR = [['Até R$ 79,99', 0, 8000], ['R$ 80 a R$ 99,99', 8000, 10000], ['R$ 100 a R$ 149,99', 10000, 15000], ['R$ 150 ou mais', 15000, Infinity]];
  const faixaValor = v => Math.max(0, FAIXAS_VALOR.findIndex(([, a, b]) => v >= a && v < b));
  /* Uma dimensão por mês: o recebido de cada grupo em cada um dos meses ms ('AAAA-MM').
     rec: recebimentos ({ dia, valor }); chave: recebimento → nome do grupo. Grupos do maior para o menor. */
  function matriz(rec, chave, ms) {
    const idx = new Map(ms.map((m, i) => [m, i])), g = new Map(), tot = ms.map(() => 0), qtd = ms.map(() => 0);
    for (const b of rec) {
      const i = idx.get(b.dia.slice(0, 7)); if (i == null) continue;
      const k = chave(b); let x = g.get(k);
      if (!x) { x = { nome: k, total: 0, n: 0, cel: ms.map(() => ({ valor: 0, l: [] })) }; g.set(k, x); }
      x.cel[i].valor += b.valor; x.cel[i].l.push(b); x.total += b.valor; x.n++; tot[i] += b.valor; qtd[i]++;
    }
    return { ms, grupos: [...g.values()].sort((a, b) => b.total - a.total || String(a.nome).localeCompare(String(b.nome))), tot, qtd, total: tot.reduce((a, b) => a + b, 0) };
  }
  /* O que explica a variação entre dois recortes (a: agora, b: antes): a diferença de cada grupo,
     do maior impacto para o menor, e quanto veio da quantidade de recebimentos e do valor médio. */
  function variacao(a, b, chave) {
    const g = new Map(), pega = k => { let x = g.get(k); if (!x) { x = { nome: k, a: 0, b: 0, la: [], lb: [] }; g.set(k, x); } return x; };
    for (const x of a) { const y = pega(chave(x)); y.a += x.valor; y.la.push(x); }
    for (const x of b) { const y = pega(chave(x)); y.b += x.valor; y.lb.push(x); }
    const l = [...g.values()].map(x => ({ ...x, d: x.a - x.b })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || y.a - x.a || String(x.nome).localeCompare(String(y.nome)));
    const A = l.reduce((s, x) => s + x.a, 0), B = l.reduce((s, x) => s + x.b, 0), na = a.length, nb = b.length, ma = na ? A / na : 0, mb = nb ? B / nb : 0;
    // quantidade pelo valor médio de antes; o resto é o valor médio que mudou
    const porQtd = nb ? (na - nb) * mb : A - B;
    return { l, a: A, b: B, d: A - B, na, nb, ma, mb, porQtd, porMedia: A - B - porQtd };
  }
  /* Mapa de calor: o recebido de cada dia, mês a mês (dia que não existe ou ainda não chegou fica null).
     O tom (1 a 5) é o lugar do dia entre os dias com entrada, para um dia muito forte não apagar os outros. */
  function calor(rec, ms, hoje) {
    const idx = new Map(ms.map((m, i) => [m, i])), l = ms.map(m => {
      const fim = +fimDoMes(m).slice(8);
      return { mes: m, total: 0, dias: Array.from({ length: 31 }, (_, d) => (d < fim && (!hoje || `${m}-${String(d + 1).padStart(2, '0')}` <= hoje) ? { dia: `${m}-${String(d + 1).padStart(2, '0')}`, valor: 0, l: [], tom: 0 } : null)) };
    });
    for (const b of rec) { const i = idx.get(b.dia.slice(0, 7)); if (i == null) continue; const c = l[i].dias[+b.dia.slice(8) - 1]; if (!c) continue; c.valor += b.valor; c.l.push(b); l[i].total += b.valor; }
    const vs = l.flatMap(x => x.dias.filter(c => c && c.valor > 0).map(c => c.valor)).sort((a, b) => a - b), n = vs.length;
    const ate = v => { let lo = 0, hi = n; while (lo < hi) { const md = (lo + hi) >> 1; if (vs[md] <= v) lo = md + 1; else hi = md; } return lo; };
    for (const x of l) for (const c of x.dias) if (c && c.valor > 0) c.tom = Math.max(1, Math.ceil(5 * ate(c.valor) / n));
    return { l, maior: n ? vs[n - 1] : 0, dias: n };
  }
  /* Safra dos vencimentos: dos títulos que vencem no mês m, quanto do valor foi pago antes do
     vencimento, no dia, depois (até 5 dias, de 6 a 30 e mais de 30) e quanto falta, já vencido ou
     ainda por vencer. Pelo valor do título, sem juros e multa (como na curva de pagamento). */
  const ETAPAS = ['antes', 'noDia', 'ate5', 'ate30', 'mais30', 'atraso', 'aVencer'];
  function safra(titulos, m, hoje) {
    const s = { mes: m, valor: 0, n: 0, quitados: 0, resto: 0, prazo: null, l: {} }, H = num(hoje); let pd = 0, pp = 0;
    for (const k of ETAPAS) { s[k] = 0; s.l[k] = []; }
    for (const t of titulos) {
      if (!t.venc.startsWith(m) || !conta(t)) continue;
      s.valor += t.valor; s.n++;
      const v = num(t.venc); let pago = 0;
      for (const b of [...t.baixas].sort((x, y) => x.dia.localeCompare(y.dia))) {
        const p = Math.min(t.valor - pago, abate(b)); if (p <= 0) continue; pago += p;
        const d = num(b.dia) - v, k = d < 0 ? 'antes' : !d ? 'noDia' : d <= 5 ? 'ate5' : d <= 30 ? 'ate30' : 'mais30';
        s[k] += p; s.l[k].push({ b, t, parte: p }); pd += d * p; pp += p;
      }
      const a = Math.max(0, Math.min(emAberto(t), t.valor - pago));
      if (a > 0) { const k = v < H ? 'atraso' : 'aVencer'; s[k] += a; s.l[k].push({ t, parte: a }); }
      if (pago >= t.valor - 1) s.quitados++;
      s.resto += Math.max(0, t.valor - pago - a);
    }
    s.depois = s.ate5 + s.ate30 + s.mais30; s.emDia = s.antes + s.noDia; s.pago = s.emDia + s.depois; s.aberto = s.atraso + s.aVencer; s.prazo = pp ? pd / pp : null;
    return s;
  }


  // ---------- relatórios (etapa 4): os modelos e as linhas; colunas, ordem, Excel, CSV e PDF são os do Contas a Pagar ----------
  // base 'venc': o título, pelo vencimento; base 'baixa': cada recebimento, no dia em que entrou. Colunas: s texto, d data, m centavos, n número.
  const CATALOGO = [
    { nome: 'Títulos por vencimento', texto: 'Todos os títulos do período, com o recebido e o que falta', icone: 'ReceiptText', base: 'venc', lado: 0 },
    { nome: 'Em aberto', texto: 'Vencidos e a vencer que ainda não entraram', icone: 'Clock3', base: 'venc', lado: 0, so: 'aberto', saldo: true },
    { nome: 'Somente em atraso', texto: 'O que passou do vencimento, com os dias de atraso', icone: 'CircleAlert', base: 'venc', lado: 0, so: 'atraso', saldo: true },
    { nome: 'Clientes em atraso', texto: 'Quem deve, com o vencimento mais antigo e os dias', icone: 'Users', base: 'venc', lado: 0, grupo: 'devedor', so: 'atraso', saldo: true },
    { nome: 'Tempo de atraso', texto: 'O que falta receber, por faixa de dias', icone: 'CalendarRange', base: 'venc', lado: 0, grupo: 'faixa', so: 'aberto', saldo: true },
    { nome: 'Recebimentos realizados', texto: 'Cada recebimento, no dia em que entrou', icone: 'Banknote', base: 'baixa', lado: 1 },
    { nome: 'Recebidos depois do vencimento', texto: 'O que entrou com atraso, com os dias e os juros', icone: 'CalendarClock', base: 'baixa', lado: 1, so: 'depois' },
    { nome: 'Juros, multa e desconto', texto: 'Recebimentos que vieram com acréscimo ou desconto', icone: 'Percent', base: 'baixa', lado: 1, so: 'ajuste' },
    { nome: 'Por banco', texto: 'Em qual conta o dinheiro entrou', icone: 'Landmark', base: 'baixa', lado: 1, grupo: 'banco' },
    { nome: 'Por forma de pagamento', texto: 'Pix, boleto, dinheiro e cartão', icone: 'CreditCard', base: 'baixa', lado: 1, grupo: 'forma' },
    { nome: 'Por plano de contas', texto: 'Mensalidade, meses anteriores, comodato e vendas', icone: 'Layers', base: 'baixa', lado: 1, grupo: 'plano' },
    { nome: 'Dia a dia', texto: 'Quanto entrou em cada dia', icone: 'CalendarDays', base: 'baixa', lado: 1, grupo: 'dia' },
    { nome: 'Por bairro', texto: 'Títulos, recebido e atraso de cada bairro', icone: 'MapPin', base: 'venc', lado: 2, grupo: 'bairro' },
    { nome: 'Mês a mês', texto: 'Títulos e valores por mês de vencimento', icone: 'ChartSpline', base: 'venc', lado: 2, grupo: 'mes' },
    { nome: 'Comparativo de recebimentos', texto: 'O período contra o anterior ou o ano passado, por forma de pagamento', icone: 'ChartColumn', base: 'baixa', lado: 2, grupo: 'comparar' },
  ];
  const CAMPOS = { banco: 'Banco', forma: 'Forma de pagamento', plano: 'Plano de contas', bairro: 'Bairro', situacao: 'Situação', tipo: 'Tipo de cobrança', internet: 'Internet' };
  const FAIXAS_ATRASO = ['A vencer', '1 a 15 dias', '16 a 30 dias', '31 a 60 dias', 'Mais de 60 dias', 'Mais de 1 ano'];
  const faixaAtraso = (venc, h) => { const d = num(h) - num(venc); return d <= 0 ? 0 : d <= 15 ? 1 : d <= 30 ? 2 : d <= 60 ? 3 : d <= 365 ? 4 : 5; };
  const MES3 = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'], mesCurto = m => MES3[+m.slice(5, 7) - 1] + '/' + m.slice(0, 4);
  const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  // os mesmos textos do motor do Contas a Pagar, para a ordem por coluna entender ('12,5%', 'Novo', '—')
  const pctTxt = (a, b) => (b ? (100 * a / b).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' : '—');
  const variacaoTxt = (v, antes) => (antes ? (v > antes ? '+' : '') + pctTxt(v - antes, antes) : v ? 'Novo' : '—');
  const situacaoDe = (t, h) => (t.sit === 'C' ? 'Cancelado' : t.sit === 'R' ? 'Recebido' : t.venc < h ? 'Em atraso' : t.venc === h ? 'Vence hoje' : t.sit === 'P' ? 'Em parte' : 'A vencer');
  const tipoDe = t => (t.tipo === '1' ? (t.prop ? 'Proporcional' : 'Mensalidade') : t.tipo === '2' ? 'Instalação ou mudança' : 'Venda');
  /* As linhas que os relatórios usam: o título ou o recebimento, já com o nome do banco, da forma e do
     plano (nomes: funções da tela). Cancelado fica de fora. Nos títulos, banco, forma e plano são os do
     último recebimento; os dias de atraso contam até hoje (em aberto) ou até o pagamento. */
  function registros(titulos, base, h, nomes) {
    const out = [];
    for (const t of titulos) {
      if (t.sit === 'C') continue;
      const ult = t.baixas[t.baixas.length - 1], ab = emAberto(t);
      const comum = { t, n: t.n, cliente: t.cli.nome, bairro: t.cli.bairro, internet: t.cli.internet, que: t.que, tipo: tipoDe(t), contrato: t.contrato || '', venc: t.venc, situacao: situacaoDe(t, h) };
      if (base === 'baixa') {
        for (const b of t.baixas) out.push({ ...comum, item: b, data: b.dia, valor: b.valor, acr: b.acr || 0, desc: b.desc || 0, banco: nomes.banco(b.banco), forma: nomes.forma(b), baixa: nomes.baixa(t), plano: nomes.plano(b.plano), atraso: Math.max(0, num(b.dia) - num(t.venc)) });
      } else {
        out.push({ ...comum, item: t, data: t.venc, valor: t.valor, recebido: t.baixas.reduce((a, b) => a + b.valor, 0), aberto: ab, pagoEm: ult ? ult.dia : '',
          banco: ult ? nomes.banco(ult.banco) : '', forma: ult ? nomes.forma(ult) : '', baixa: ult ? nomes.baixa(t) : '', plano: ult ? nomes.plano(ult.plano) : '',
          atraso: ab > 0 ? Math.max(0, num(h) - num(t.venc)) : ult && t.sit === 'R' ? Math.max(0, num(ult.dia) - num(t.venc)) : 0 });
      }
    }
    return out;
  }
  const SO = { aberto: x => x.aberto > 0, atraso: (x, h) => x.aberto > 0 && x.venc < h, depois: x => x.data > x.venc, ajuste: x => x.acr > 0 || x.desc > 0 };
  const CHAVES = { banco: x => x.banco || 'Não informado', forma: x => x.forma || 'Não informada', plano: x => x.plano || 'Não informado', dia: x => x.data, bairro: x => x.bairro || 'Sem bairro',
    mes: x => x.venc.slice(0, 7), faixa: (x, h) => faixaAtraso(x.venc, h), devedor: x => x.t.cli.id, situacao: x => x.situacao, tipo: x => x.tipo, internet: x => x.internet };
  function agrupar(l, chave) { const m = new Map(); for (const x of l) { const k = chave(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return [...m].map(([nome, itens]) => ({ nome, itens })); }
  const somaDe = (l, f) => l.reduce((a, x) => a + f(x), 0);
  // um relatório pronto para a tela: cabeçalho, tipos, linhas (com os títulos ou recebimentos por trás) e rodapé
  function relatorio(i, { regs, faixa, faixaAntes, cortes = {}, busca = '', hoje: h, temForma = true }) {
    const r = CATALOGO[i], cx = r.base === 'baixa', so = r.so && SO[r.so], quer = norm(busca);
    const pega = ([de, ate]) => regs[r.base].filter(x => x.data >= de && x.data <= ate && (!so || so(x, h)) && Object.entries(cortes).every(([k, v]) => String(CHAVES[k] ? CHAVES[k](x, h) : x[k] || '') === v)
      && (!quer || norm([x.cliente, x.bairro, x.n, x.contrato, x.banco, x.forma, x.plano, x.que].join(' ')).includes(quer)));
    const a = pega(faixa).sort((x, y) => x.data.localeCompare(y.data) || x.cliente.localeCompare(y.cliente, 'pt-BR')), antes = r.grupo === 'comparar' ? pega(faixaAntes) : [];
    const total = somaDe(a, x => x.valor), recebido = cx ? total : somaDe(a, x => x.recebido), aberto = cx ? 0 : somaDe(a, x => x.aberto), atraso = cx ? 0 : somaDe(a, x => (x.venc < h ? x.aberto : 0));
    let cab, tipos, linhas, rodape;
    if (r.grupo === 'comparar') {
      const k = temForma ? 'forma' : 'banco', ga = agrupar(a, CHAVES[k]), gb = new Map(agrupar(antes, CHAVES[k]).map(g => [g.nome, g.itens])), tb = somaDe(antes, x => x.valor);
      cab = [CAMPOS[k], 'Recebimentos', 'Agora', 'Antes', 'Diferença', 'Variação', 'Parte do total']; tipos = ['s', 'n', 'm', 'm', 'm', 's', 's'];
      const nomes = [...new Set([...ga.map(g => g.nome), ...gb.keys()])];
      linhas = nomes.map(n => { const la = (ga.find(g => g.nome === n) || { itens: [] }).itens, lb = gb.get(n) || [], va = somaDe(la, x => x.valor), vb = somaDe(lb, x => x.valor);
        return { itens: la.map(x => x.item), antes: lb.map(x => x.item), v: [n, la.length, va, vb, va - vb, variacaoTxt(va, vb), pctTxt(va, total)] }; }).sort((x, y) => y.v[2] - x.v[2] || y.v[3] - x.v[3]);
      rodape = ['Total', a.length, total, tb, total - tb, variacaoTxt(total, tb), total ? '100%' : '—'];
    } else if (r.grupo === 'devedor') {
      cab = ['Cliente', 'Títulos', 'Em atraso', 'Vencimento mais antigo', 'Dias de atraso', 'Bairro', 'Internet', 'Parte do total']; tipos = ['s', 'n', 'm', 'd', 'n', 's', 's', 's'];
      linhas = agrupar(a, CHAVES.devedor).map(g => { const l = g.itens, v = somaDe(l, x => x.aberto), velho = l.reduce((m, x) => (x.venc < m ? x.venc : m), l[0].venc), c = l[0];
        return { itens: l.map(x => x.item), v: [c.cliente, l.length, v, velho, num(h) - num(velho), c.bairro, c.internet, pctTxt(v, aberto)] }; }).sort((x, y) => y.v[2] - x.v[2] || x.v[3].localeCompare(y.v[3]));
      rodape = ['Total', a.length, aberto, '', '', '', '', aberto ? '100%' : '—'];
    } else if (r.grupo) {
      const titulo = { banco: 'Banco', forma: 'Forma de pagamento', plano: 'Plano de contas', dia: 'Dia', bairro: 'Bairro', mes: 'Mês', faixa: 'Atraso' }[r.grupo];
      cab = cx ? [titulo, 'Recebimentos', 'Recebido', 'Parte do total', 'Até o vencimento', 'Depois do vencimento', 'Juros e multa', 'Valor médio'] : [titulo, 'Títulos', 'Valor', 'Recebido', 'Em aberto', 'Em atraso', 'Parte do total'];
      tipos = cx ? [r.grupo === 'dia' ? 'd' : 's', 'n', 'm', 's', 'm', 'm', 'm', 'm'] : ['s', 'n', 'm', 'm', 'm', 'm', 's'];
      const linha = (nome, g) => { const v = somaDe(g, x => x.valor);
        return cx ? [nome, g.length, v, pctTxt(v, total), somaDe(g, x => (x.data <= x.venc ? x.valor : 0)), somaDe(g, x => (x.data > x.venc ? x.valor : 0)), somaDe(g, x => x.acr), g.length ? Math.round(v / g.length) : 0]
          : [nome, g.length, v, somaDe(g, x => x.recebido), somaDe(g, x => x.aberto), somaDe(g, x => (x.venc < h ? x.aberto : 0)), r.saldo ? pctTxt(somaDe(g, x => x.aberto), aberto) : pctTxt(v, total)]; };
      const gs = agrupar(a, x => CHAVES[r.grupo](x, h)), peso = g => somaDe(g.itens, r.saldo ? x => x.aberto : x => x.valor);
      if (['faixa', 'mes', 'dia'].includes(r.grupo)) gs.sort((x, y) => (x.nome < y.nome ? -1 : 1)); else gs.sort((x, y) => peso(y) - peso(x));
      linhas = gs.map(g => ({ itens: g.itens.map(x => x.item), ordem: g.nome, v: linha(r.grupo === 'faixa' ? FAIXAS_ATRASO[g.nome] : r.grupo === 'mes' ? mesCurto(g.nome) : g.nome, g.itens) }));
      rodape = linha('Total', a);
    } else if (cx) {
      cab = ['Cliente', 'Recebido em', 'Valor recebido', 'Juros e multa', 'Desconto', 'Banco', 'Forma', 'Baixa', 'Plano de contas', 'Vencimento', 'Dias de atraso', 'O que é', 'Bairro', 'Nº'];
      tipos = ['s', 'd', 'm', 'm', 'm', 's', 's', 's', 's', 'd', 'n', 's', 's', 'n'];
      linhas = a.map(x => ({ itens: [x.item], v: [x.cliente, x.data, x.valor, x.acr, x.desc, x.banco, x.forma, x.baixa, x.plano, x.venc, x.atraso, x.que, x.bairro, +x.n] }));
      rodape = ['Total', '', total, somaDe(a, x => x.acr), somaDe(a, x => x.desc)];
    } else {
      cab = ['Cliente', 'Vencimento', 'Situação', 'Valor', 'Recebido', 'Em aberto', 'Dias de atraso', 'O que é', 'Bairro', 'Internet', 'Contrato', 'Recebido em', 'Banco', 'Forma', 'Nº'];
      tipos = ['s', 'd', 's', 'm', 'm', 'm', 'n', 's', 's', 's', 's', 'd', 's', 's', 'n'];
      linhas = a.map(x => ({ itens: [x.item], v: [x.cliente, x.venc, x.situacao, x.valor, x.recebido, x.aberto, x.atraso, x.que, x.bairro, x.internet, x.contrato, x.pagoEm, x.banco, x.forma, +x.n] }));
      rodape = ['Total', '', '', total, recebido, aberto];
    }
    return { ...r, i, cab, tipos, linhas, rodape, itens: a, antes, total, recebido, aberto, atraso, cx, totalAntes: somaDe(antes, x => x.valor),
      clientes: new Set(a.map(x => x.t.cli.id)).size, depois: cx ? somaDe(a, x => (x.data > x.venc ? x.valor : 0)) : 0 };
  }

  // ---------- checagens (etapa 4) ----------
  /* Cliente com dois títulos de mensalidade do mesmo contrato vencendo no mesmo mês (sem proporcional):
     pode ser cobrança em dobro. Mais de um título no mês por contratos diferentes, instalação, venda ou
     proporcional é normal e só entra na conta dos "normais". */
  function duplicados(titulos) {
    const v = titulos.filter(t => t.sit !== 'C'), porMes = agrupar(v, t => t.cli.id + '|' + t.venc.slice(0, 7)).filter(g => g.itens.length > 1);
    const casos = [];
    let normais = 0;
    for (const g of porMes) {
      const suspeitos = agrupar(g.itens.filter(t => t.tipo === '1' && !t.prop), t => t.contrato || '').filter(x => x.itens.length > 1);
      if (!suspeitos.length) { normais++; continue; }
      for (const s of suspeitos) {
        const l = [...s.itens].sort((a, b) => a.venc.localeCompare(b.venc) || (a.emissao || '').localeCompare(b.emissao || '') || a.n.localeCompare(b.n));
        const pagos = l.filter(t => t.sit === 'R').length, abertos = l.filter(t => emAberto(t) > 0).length;
        casos.push({ cli: l[0].cli, contrato: s.nome, mes: l[0].venc.slice(0, 7), titulos: l, valor: somaDe(l, t => t.valor), pagos, abertos, todosPagos: pagos === l.length });
      }
    }
    casos.sort((a, b) => b.mes.localeCompare(a.mes) || a.cli.nome.localeCompare(b.cli.nome, 'pt-BR'));
    return { casos, normais };
  }
  /* Recebimento em conta do IXC que não tem banco no MoviOne (banco 0 ou negativo na leitura da tela):
     fica fora do Livro Diário e do saldo dos bancos. Um grupo por conta. */
  function semBanco(baixas) {
    return agrupar(baixas.filter(b => !(b.banco > 0)), b => b.banco).map(g => ({ banco: g.nome, l: g.itens, valor: somaDe(g.itens, b => b.valor),
      de: g.itens.reduce((m, b) => (b.dia < m ? b.dia : m), g.itens[0].dia), ate: g.itens.reduce((m, b) => (b.dia > m ? b.dia : m), g.itens[0].dia) })).sort((a, b) => b.valor - a.valor);
  }
  /* As linhas do IXC no Livro Diário (recebimento e tarifa), por dia: [dia, banco, nome do banco, linhas,
     conciliadas, recebido, tarifa] → um dia com os bancos dele. Hoje ainda não tem extrato: não conta. */
  function conciliacao(linhas, h) {
    const dias = agrupar(linhas.map(([dia, banco, nome, n, conc, rec, tar]) => ({ dia, banco, nome, n, conc, rec, tar })), x => x.dia).map(g => {
      const n = somaDe(g.itens, x => x.n), conc = somaDe(g.itens, x => x.conc);
      return { dia: g.nome, bancos: g.itens.sort((a, b) => a.banco - b.banco), n, conc, rec: somaDe(g.itens, x => x.rec), tar: somaDe(g.itens, x => x.tar), falta: n - conc, hoje: g.nome >= h };
    }).sort((a, b) => b.dia.localeCompare(a.dia));
    return { dias, pendentes: dias.filter(d => d.falta > 0 && !d.hoje), conciliados: dias.filter(d => !d.falta).length };
  }

  const api = { KMIN, KMAX, GERAL, GRUPOS, num, data, mesMais, fimDoMes, semanaDe, abate, quitadoAte, conta, previsivel, curvas, resta, pagoAte, abertos, semana, prever, doDia, testar, cenarios, indicadores, carteira,
    planoDe, mediana, meses, acumulado, concentracao, FAIXAS_VALOR, faixaValor, matriz, variacao, calor, ETAPAS, safra,
    CATALOGO, CAMPOS, CHAVES, FAIXAS_ATRASO, faixaAtraso, registros, relatorio, pctTxt, variacaoTxt, mesCurto, duplicados, semBanco, conciliacao };
  raiz.ReceberCalculos = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
