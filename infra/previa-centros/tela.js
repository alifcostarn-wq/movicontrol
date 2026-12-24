
  // ---------- a tela (recebe as peças do Contas a Pagar) ----------
  CENTROS.tela = function (P) {
    const { E, ic, din, bt, bi, elo, opcoes, sel, procura, caixa, selo, vazio, nota, bola, segmentos, rosca, esc, contas, icone, tomCat, janela, janelaAberta, fechar, campo, escolhe, formulario, erro, avisa, titulos, acha, podeMudar, baixar, nomeArq, EXCEL } = P;
    const CORES = ['#6059ed', '#1eb8a4', '#ffb455', '#589cf9', '#97a2bf', '#ef7098'], EMPILHA = [REDE, CHAMADOS, LOCAL, EMPRESA, EXPANSAO];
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
