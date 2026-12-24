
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
      janela(a ? 'Editar ' + esc(a.nome) : 'Novo bairro ou área', formulario('ctArea', campo('Nome', 'nome', a ? a.nome : '', 'text', 'maxlength="60" required placeholder="Ex.: Maisa"') + campo('Região (opcional)', 'regiao', a ? a.regiao : '', 'text', 'maxlength="60"') + escolhe('Rede no MoviFiber', 'fibra_id', [['', 'Sem rede de fibra'], ...ctx.redes.map(x => [x.id, x.nome])], a ? a.fibra_id || '' : '') + escolhe('Projeto de fibra no IXC', 'projeto_ixc', [['', 'Nenhum'], ...ctx.projetosIxc.map(x => [x.id, x.nome])], a ? a.projeto_ixc || '' : '') + num('Imóveis cobertos (opcional)', 'imoveis', a ? a.imoveis : '') + `<div class="cpg-todo"><h3>Bairros do cadastro dos clientes</h3><div class="cpg-cols2 cpg-bairros">${nomes.map(b => { const outra = b.area && b.area !== (a ? a.id : -1) ? ctx.area.get(b.area) : null; return `<label><input type="checkbox" name="bairros" value="${esc(b.nome)}" ${meu.has(b.nome) ? 'checked' : ''} ${outra ? 'disabled' : ''}><span>${esc(nomeBairro(b.nome))}<small>${outra ? 'Já está em ' + esc(outra.nome) : gente(b.n)}</small></span></label>`; }).join('')}</div></div>`, a ? 'Salvar' : 'Cadastrar', `data-id="${a ? a.id : ''}"`) + (a ? `<div class="cpg-centro">${elo('ctAreaTira', a.id, 'Tirar do cadastro')}</div>` : ''), true);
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
