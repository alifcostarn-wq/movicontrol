/* Tela de veículos do MoviOne. Os dados desta tela pertencem à sessão aberta. */
(function () {
  'use strict';

  const tipos = { abastecimento: 'Abastecimento', manutencao: 'Manutenção', despesa: 'Despesa' };
  const totais = { abastecimento: 'Abastecimentos', manutencao: 'Manutenções', despesa: 'Despesas' };
  const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 });
  const tamanhoPagina = 30;
  let pagina, sessao = 0, veiculos, lancamentos, aba, filtros, limite, relatorio, filtroAgenda, buscaVeiculos, modoVeiculos, statusVeiculos, modal, anterior, gravando;
  const dados = () => window.FrotaDados;
  const esc = valor => String(valor ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const hoje = () => {
    const d = new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  };
  const dia = iso => iso ? iso.split('-').reverse().join('/') : '';
  const botao = (acao, texto, estilo = '', id = '', simbolo = '') =>
    `<button type="button" class="btn ${estilo}" data-facao="${acao}" data-fid="${esc(id)}">${simbolo ? icone(simbolo) : ''}${esc(texto)}</button>`;
  const opcao = (valor, rotulo, atual) =>
    `<option value="${esc(valor)}"${String(valor) === String(atual) ? ' selected' : ''}>${esc(rotulo)}</option>`;
  const nome = v => [v.placa, v.modelo].join(' · ');
  const deVeiculo = id => veiculos.find(v => v.id === id);
  const deLancamento = id => lancamentos.find(l => l.id === id);
  const opcoesVeiculos = (lista, atual) => lista.map(v => opcao(v.id, nome(v), atual)).join('');
  const vazio = texto => `<p class="frota-vazio">${esc(texto)}</p>`;
  const valorKm = km => km == null ? '—' : numero.format(km) + ' km';

  let botaoMenu, fundoMenu;
  function mostrarMenu(aberto) {
    document.body.classList.toggle('frota-menu-aberto', aberto);
    botaoMenu?.setAttribute('aria-expanded', String(aberto));
    if (aberto) document.querySelector('#sidebar .nav-item[data-page="frota"]')?.focus();
    else botaoMenu?.focus();
  }

  function teclaMenu(e) {
    if (e.key === 'Escape' && document.body.classList.contains('frota-menu-aberto')) mostrarMenu(false);
  }

  function montarMenuMovel() {
    const barra = document.querySelector('.main .topbar');
    if (!barra || !document.getElementById('sidebar')) return;
    botaoMenu = document.createElement('button');
    botaoMenu.type = 'button';
    botaoMenu.className = 'btn frota-menu-movel';
    botaoMenu.textContent = 'Menu';
    botaoMenu.setAttribute('aria-controls', 'sidebar');
    botaoMenu.setAttribute('aria-expanded', 'false');
    botaoMenu.addEventListener('click', () => mostrarMenu(true));
    barra.prepend(botaoMenu);
    fundoMenu = document.createElement('button');
    fundoMenu.type = 'button';
    fundoMenu.className = 'frota-fundo-menu';
    fundoMenu.setAttribute('aria-label', 'Fechar menu de navegação');
    fundoMenu.addEventListener('click', () => mostrarMenu(false));
    document.body.appendChild(fundoMenu);
    document.addEventListener('keydown', teclaMenu);
  }

  async function abrir() {
    fechar();
    pagina = document.getElementById('page-frota');
    if (!pagina) return;
    montarMenuMovel();
    pagina.addEventListener('click', clicar);
    pagina.addEventListener('change', alterar);
    pagina.addEventListener('input', digitar);
    pagina.addEventListener('submit', submeter);
    filtros = { veiculo: '', tipo: '', inicio: analise().deslocarData(hoje(), -89), fim: hoje() };
    relatorio = 'veiculo'; filtroAgenda = ''; buscaVeiculos = ''; modoVeiculos = 'cartoes'; statusVeiculos = '';
    aba = 'painel';
    limite = tamanhoPagina;
    veiculos = []; lancamentos = [];
    const versao = sessao;
    pagina.innerHTML = '<p class="frota-vazio" role="status">Carregando a frota…</p>';
    try {
      const lista = await dados().carregar();
      if (versao !== sessao) return;
      veiculos = lista.veiculos;
      lancamentos = lista.lancamentos;
      renderizar();
    } catch (erro) {
      if (versao !== sessao) return;
      pagina.innerHTML = `<div class="frota-aviso" role="alert">${esc(erro.message || 'Falha ao carregar a frota.')} ${botao('atualizar', 'Tentar novamente')}</div>`;
    }
  }

  function fechar() {
    sessao++;
    if (!pagina) return;
    fecharModal();
    botaoMenu?.remove(); fundoMenu?.remove();
    botaoMenu = fundoMenu = null;
    document.body.classList.remove('frota-menu-aberto');
    document.removeEventListener('keydown', teclaMenu);
    pagina.removeEventListener('click', clicar);
    pagina.removeEventListener('change', alterar);
    pagina.removeEventListener('input', digitar);
    pagina.removeEventListener('submit', submeter);
    pagina.replaceChildren();
    pagina = null;
    veiculos = []; lancamentos = [];
  }

  function linhaAcao(acao, titulo, id) {
    return botao(acao, titulo, 'frota-link', id);
  }

  function listaFiltrada() {
    return lancamentos.filter(l => (!filtros.veiculo || l.veiculo_id === filtros.veiculo) &&
      (!filtros.tipo || l.tipo === filtros.tipo) && (!filtros.inicio || l.data >= filtros.inicio) &&
      (!filtros.fim || l.data <= filtros.fim)).sort((a, b) =>
      b.data.localeCompare(a.data) || String(b.criado_em || '').localeCompare(String(a.criado_em || '')));
  }

  function resumo(lista) {
    const r = dados().resumir(lista);
    return `<div class="frota-resumo">
      ${cartao('custo', 'custo', 'Total no período', dinheiro(r.total), `${lista.length} lançamentos`)}
      ${cartao('combustivel', 'combustivel', 'Abastecimentos', dinheiro(r.abastecimento), r.litros > 0 ? `${esc(litros(r.litros))} · ${dinheiro(r.abastecimento / r.litros)}/L` : '')}
      ${cartao('veiculos', 'manutencao', 'Manutenções', dinheiro(r.manutencao))}
      ${cartao('alertas', 'historico', 'Despesas', dinheiro(r.despesa))}
      </div>`;
  }

  function historico() {
    const lista = listaFiltrada();
    const opcoes = Object.entries(tipos).map(([k, v]) => opcao(k, v, filtros.tipo)).join('');
    const linhas = lista.slice(0, limite).map(l => {
      const v = deVeiculo(l.veiculo_id);
      const registro = l.tipo === 'abastecimento' ? l.combustivel + ' · ' + litros(l.litros) : l.descricao;
      const meta = [l.fornecedor, l.km == null ? '' : valorKm(l.km)].filter(Boolean).join(' · ');
      return `<tr><td>${esc(dia(l.data))}</td><td class="frota-placa-tabela"><strong>${esc(v?.placa || '—')}</strong>
        ${v ? `<small>${esc(v.modelo)}</small>` : ''}</td>
        <td><span class="frota-tipo frota-tipo--${l.tipo}">${esc(tipos[l.tipo])}</span></td>
        <td class="frota-registro"><strong>${esc(registro)}</strong>${meta ? `<small>${esc(meta)}</small>` : ''}</td>
        <td class="frota-num">${dinheiro(l.valor)}</td><td>${linhaAcao('ver-lancamento', 'Detalhes', l.id)}</td></tr>`;
    }).join('');
    return `<div class="frota-filtros">
      ${filtroVeiculo()}
      <label>Tipo<select data-filtro="tipo">${opcao('', 'Todos os tipos', filtros.tipo)}${opcoes}</select></label>
      ${filtroData()}
      ${Object.values(filtros).some(Boolean) ? botao('limpar', 'Limpar filtros') : ''}
      </div>${resumo(lista)}<section class="frota-painel">
      ${tituloCard('Histórico de lançamentos', `${lista.length} registros na seleção`, 'historico')}
      ${linhas ? tabela(['Data','Veículo','Tipo','Detalhe','Valor','Ações'], linhas) : vazio('Nenhum lançamento para os filtros selecionados.')}
      ${lista.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  const analise = () => window.FrotaAnalise;
  const dinheiro = valor => `<span class="val-monetario">${esc(moeda.format(valor))}</span>`;
  const litros = quantidade => numero.format(quantidade) + ' L';
  const mes = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const formatarMes = chave => mes.format(new Date(chave + '-01T12:00:00Z')).replace('.', '');
  const situacoes = ['Vencida', 'Próxima', 'Programada'];
  const abas = { painel: 'Visão geral', veiculos: 'Veículos', historico: 'Lançamentos', agenda: 'Manutenções', relatorios: 'Relatórios' };
  const tiposRelatorio = { veiculo: 'Por veículo', mes: 'Por mês', combustivel: 'Por combustível', categoria: 'Por categoria' };

  const icones = {
    painel: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/>',
    veiculos: '<rect x="3" y="4" width="18" height="15" rx="3"/><path d="M3 9h18m-13 5h2m4 0h2"/>',
    historico: '<path d="M6 3h12a2 2 0 0 1 2 2v16l-4-2-4 2-4-2-4 2V5a2 2 0 0 1 2-2Zm2 5h8m-8 4h8m-8 4h4"/>',
    agenda: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-12 5 2 2 4-4"/>',
    relatorios: '<path d="M4 4v16h17M9 16v-4m5 4V7m5 9v-6"/>',
    custo: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 9h18m-14 6h4"/>',
    combustivel: '<path d="M12 3c2 4 6 8 6 12a6 6 0 1 1-12 0c0-4 4-8 6-12Zm-3 13a3 3 0 0 0 3 2"/>',
    alerta: '<path d="M10.3 4.2a2 2 0 0 1 3.4 0l7.2 12.4a2 2 0 0 1-1.7 3H4.8a2 2 0 0 1-1.7-3L10.3 4.2ZM12 9v4m0 3v.1"/>',
    composicao: '<path d="M11 3a9 9 0 1 0 10 10H11V3Zm3 0v7h7a9 9 0 0 0-7-7Z"/>',
    mais: '<path d="M12 5v14M5 12h14"/>',
    seta: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    grade: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    lista: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1m-1 6h1m-1 6h1"/>',
    manutencao: '<path d="M14 6a5 5 0 0 0-6 6L3 17l4 4 5-5a5 5 0 0 0 6-6l-3 3-4-4 3-3Z"/>'
  };

  function icone(nome) {
    return `<i class="frota-icone" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icones[nome]}</svg></i>`;
  }

  function cartao(tom, simbolo, titulo, valor, apoio = '') {
    return `<div class="frota-kpi frota-kpi--${tom}"><div class="frota-kpi-icone">${icone(simbolo)}</div>
      <div class="frota-kpi-texto">${titulo}</div><strong class="frota-kpi-valor">${valor}</strong>
      ${apoio ? `<div class="frota-kpi-rodape">${apoio}</div>` : ''}</div>`;
  }

  function tituloCard(titulo, subtitulo, simbolo, acao = '') {
    return `<div class="frota-cabecalho-card"><div>${icone(simbolo)}<div><h3>${titulo}</h3>
      ${subtitulo ? `<p>${subtitulo}</p>` : ''}</div></div>${acao}</div>`;
  }

  function acoesPagina() {
    if (!dados().permissoes().editar) return '';
    return `<div class="frota-acoes">${botao('novo-veiculo', 'Cadastrar veículo')}
      ${veiculos.some(v => v.ativo) ? botao('novo-lancamento', 'Registrar lançamento', 'btn-primary', '', 'mais') : ''}</div>`;
  }

  function cabecalhoPagina() {
    if (aba === 'painel') {
      return `<section class="frota-hero" aria-labelledby="frota-titulo"><div class="frota-hero-fundo" aria-hidden="true"></div>
        <div class="frota-hero-texto"><h2 id="frota-titulo">Gestão de frota</h2>
          <p>Acompanhe os custos, o consumo de combustível e os prazos de manutenção.</p></div>
        <div class="frota-hero-acoes">${acoesPagina()}</div></section>`;
    }
    const textos = {
      veiculos: 'Consulte a ficha, o odômetro e o custo de cada veículo.',
      historico: 'Acompanhe os registros de abastecimento, manutenção e despesas.',
      agenda: 'Acompanhe os serviços previstos por data ou quilometragem.',
      relatorios: 'Analise os custos da frota e exporte os dados da sua seleção.'
    };
    return `<div class="frota-cabecalho-pagina"><div><h2>${abas[aba]}</h2><p>${textos[aba]}</p></div>${acoesPagina()}</div>`;
  }

  function filtroData() {
    return `<label>De<input aria-label="De" type="date" data-filtro="inicio" value="${esc(filtros.inicio)}" max="${esc(filtros.fim || '9999-12-31')}"></label>
      <label>Até<input aria-label="Até" type="date" data-filtro="fim" value="${esc(filtros.fim)}" min="${esc(filtros.inicio)}"></label>`;
  }

  function filtroVeiculo() {
    return `<label>Veículo<select data-filtro="veiculo">${opcao('', 'Todos os veículos', filtros.veiculo)}${opcoesVeiculos(veiculos, filtros.veiculo)}</select></label>`;
  }

  function filtrosPeriodo() {
    const fim = hoje();
    const atalho = (acao, titulo, inicio, dataFim = fim) =>
      `<button type="button" class="btn" data-facao="${acao}"
        aria-pressed="${filtros.inicio === inicio && filtros.fim === dataFim}">${titulo}</button>`;
    return `<div class="frota-filtros frota-filtros-periodo">${filtroVeiculo()}${filtroData()}
      <div class="frota-atalhos-periodo" role="group" aria-label="Períodos rápidos">
        ${atalho('este-mes', 'Este mês', fim.slice(0, 7) + '-01')}
        ${atalho('ultimos-90-dias', '90 dias', analise().deslocarData(fim, -89))}
        ${atalho('todo-periodo', 'Todo o histórico', '', '')}
      </div></div>`;
  }

  function emEscopo() {
    return veiculos.filter(v => !filtros.veiculo || v.id === filtros.veiculo);
  }

  function listaPeriodo() {
    return lancamentos.filter(l => (!filtros.veiculo || l.veiculo_id === filtros.veiculo) &&
      (!filtros.inicio || l.data >= filtros.inicio) && (!filtros.fim || l.data <= filtros.fim));
  }

  function painel() {
    const lista = listaPeriodo();
    const escopo = emEscopo();
    const planeadas = analise().agenda(escopo, lancamentos, hoje());
    const r = dados().resumir(lista);
    const anterior = analise().periodoAnterior(filtros.inicio, filtros.fim);
    const valorAnterior = anterior && dados().resumir(lancamentos.filter(l =>
      (!filtros.veiculo || l.veiculo_id === filtros.veiculo) && l.data >= anterior.inicio && l.data <= anterior.fim)).total;
    const variacao = valorAnterior > 0 ? (r.total / valorAnterior - 1) * 100 : null;
    const variacaoRotulo = variacao == null ? `${lista.length} lançamentos` :
      `<span class="val-monetario">${esc(variacao > 0 ? '+' : '')}${esc(numero.format(Math.round(variacao * 10) / 10))}%</span> ante o período anterior`;
    return `${filtrosPeriodo()}<div class="frota-resumo frota-indicadores-painel">
      ${cartao('custo', 'custo', 'Custo no período', dinheiro(r.total), variacaoRotulo)}
      ${cartao('veiculos', 'veiculos', 'Veículos ativos', esc(escopo.filter(v => v.ativo).length), `${escopo.length} cadastrados na seleção`)}
      ${cartao('combustivel', 'combustivel', 'Abastecimento', esc(litros(r.litros)),
        r.litros ? `${dinheiro(r.abastecimento / r.litros)} / L em média` : 'Sem volume registrado')}
      ${cartao('alertas', 'alerta', 'Manutenções vencidas', esc(planeadas.filter(l => l.ordem === 0).length),
        `${planeadas.filter(l => l.ordem === 1).length} próximas`)}
      </div>
      <div class="frota-grade-painel">
        <section class="frota-painel">${tituloCard('Evolução de custos', 'Totais mensais · até 6 meses da seleção', 'relatorios')}${evolucao(lista)}</section>
        <section class="frota-painel">${tituloCard('Composição dos custos', '', 'composicao')}${window.FrotaGraficos.composicao(r)}</section>
      </div>
      <div class="frota-grade-painel frota-grade-inferior">
        <section class="frota-painel">${tituloCard('Manutenções que pedem atenção', '', 'agenda', botao('agenda', 'Abrir agenda'))}
        ${cartasAgenda(planeadas.filter(l => l.ordem < 2).slice(0, 4))}</section>
        <section class="frota-painel">${tituloCard('Maiores custos por veículo', '', 'relatorios', botao('relatorios', 'Ver relatório'))}
        ${ranking(analise().porVeiculo(escopo, lista, new Map()).filter(v => v.total).slice(0, 5))}</section>
      </div>`;
  }

  function evolucao(lista) {
    const grupos = analise().agrupar(lista, l => l.data.slice(0, 7));
    const ultimo = (filtros.fim || [...grupos.keys()].sort().at(-1) || hoje()).slice(0, 7);
    const minimo = filtros.inicio?.slice(0, 7);
    const [ano, mesFinal] = ultimo.split('-').map(Number);
    const meses = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(ano, mesFinal - 6 + i, 1)).toISOString().slice(0, 7))
      .filter(m => !minimo || m >= minimo);
    const dadosMes = meses.map(m => [formatarMes(m), dados().resumir(grupos.get(m) || [])]);
    return window.FrotaGraficos.evolucao(dadosMes);
  }

  function ranking(linhas) {
    if (!linhas.length) return vazio('Nenhum custo no período selecionado.');
    return `<ul class="frota-ranking">${linhas.map((r, i) => `<li><span class="frota-posicao">${i + 1}</span><div><b>${esc(r.veiculo.placa)}</b><small>${esc(r.veiculo.modelo)}</small></div>
      <strong>${dinheiro(r.total)}</strong></li>`).join('')}</ul>`;
  }

  function motivoAgenda(l) {
    if (l.proximo_km != null && l.proximo_km <= l.kmAtual) return 'Limite de km atingido';
    if (l.proxima_data && l.proxima_data <= hoje()) return 'Prazo atingido';
    if (l.proximo_km != null && l.proximo_km - l.kmAtual <= 500) {
      return 'Faltam ' + valorKm(l.proximo_km - l.kmAtual);
    }
    return '';
  }

  function cartasAgenda(linhas) {
    if (!linhas.length) return vazio('Nenhuma manutenção nesta seleção.');
    return `<ul class="frota-alertas">${linhas.map(l => `<li><div><b>${esc(l.descricao)}</b>
      <small>${esc(nome(l.veiculo))}</small>${motivoAgenda(l) ? `<small>${esc(motivoAgenda(l))}</small>` : ''}</div><div><span class="frota-status frota-status-${l.ordem}">${situacoes[l.ordem]}</span>
      <small>${esc([dia(l.proxima_data), l.proximo_km == null ? '' : valorKm(l.proximo_km)].filter(Boolean).join(' · '))}</small></div>
      ${linhaAcao('ver-lancamento', 'Detalhes', l.id)}</li>`).join('')}</ul>`;
  }

  function agendaManutencoes() {
    const lista = analise().agenda(emEscopo(), lancamentos, hoje());
    const filtrada = lista.filter(l => filtroAgenda === '' || String(l.ordem) === filtroAgenda);
    return `<div class="frota-filtros">${filtroVeiculo()}<label>Situação<select data-filtro="agenda">${opcao('', 'Todas', filtroAgenda)}
      ${situacoes.map((s, i) => opcao(i, s, filtroAgenda)).join('')}</select></label></div>
      <div class="frota-resumo frota-agenda-resumo">
        ${situacoes.map((rotulo, i) => cartao(['alertas', 'custo', 'agendado'][i], ['alerta', 'agenda', 'manutencao'][i],
          rotulo, lista.filter(l => l.ordem === i).length)).join('')}
      </div>
      <section class="frota-painel">
      ${tituloCard('Agenda preventiva', 'Próximas em até 30 dias ou 500 km.', 'agenda',
        dados().permissoes().editar && veiculos.some(v => v.ativo) ? botao('registrar-manutencao', 'Registrar manutenção', '', '', 'mais') : '')}
            ${cartasAgenda(filtrada.slice(0, limite))}
      ${filtrada.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function dadosRelatorio() {
    const lista = listaPeriodo();
    const custo = (titulo, grupo) => ({ titulo, quantidade: grupo.length, ...dados().resumir(grupo) });
    if (relatorio === 'veiculo') {
      const consumos = analise().consumo(lancamentos, filtros.inicio, filtros.fim);
      return analise().porVeiculo(emEscopo(), lista, consumos).map(r => ({ ...r, titulo: nome(r.veiculo) }));
    }
    if (relatorio === 'mes') return [...analise().agrupar(lista, l => l.data.slice(0, 7))]
      .sort(([a], [b]) => b.localeCompare(a)).map(([m, grupo]) => custo(formatarMes(m), grupo));
    if (relatorio === 'combustivel') return [...analise().agrupar(lista.filter(l => l.tipo === 'abastecimento'), l => l.combustivel)]
      .map(([c, grupo]) => custo(c, grupo)).sort((a, b) => b.total - a.total);
    return [...analise().agrupar(lista.filter(l => l.tipo !== 'abastecimento'), l => tipos[l.tipo] + ' · ' + (l.categoria || 'Sem categoria'))]
      .map(([c, grupo]) => custo(c, grupo)).sort((a, b) => b.total - a.total);
  }

  function colunasRelatorio() {
    const col = (titulo, extrair, formato = esc) => ({ titulo, extrair, formato });
    const inicio = [col(tiposRelatorio[relatorio].replace(/^Por /, '').replace(/^./, c => c.toUpperCase()), r => r.titulo), col('Lançamentos', r => r.quantidade)];
    if (relatorio === 'combustivel') return [...inicio, col('Litros', r => r.litros, litros),
      col('Preço médio / L', r => r.litros ? Math.round(r.total / r.litros * 100) / 100 : null, moedaOuVazio), col('Total', r => r.total, dinheiro)];
    if (relatorio === 'categoria') return [...inicio, col('Total', r => r.total, dinheiro)];
    const comum = [...inicio, ...Object.keys(totais).map(t => col(totais[t], r => r[t], dinheiro)), col('Total', r => r.total, dinheiro)];
    if (relatorio === 'mes') return comum;
    return [...comum, col('Km registrados', r => r.km || null, valorKm),
      col('Custo / km', r => r.km ? Math.round(r.total / r.km * 100) / 100 : null, moedaOuVazio),
      col('Consumo', r => r.consumo ? Math.round(r.consumo.media * 10) / 10 : null, v => v == null ? '—' : numero.format(v) + ' km/L')];
  }

  function moedaOuVazio(valor) {
    return valor == null ? '—' : dinheiro(valor);
  }

  function relatorios() {
    const linhas = dadosRelatorio(), colunas = colunasRelatorio();
    const sel = Object.entries(tiposRelatorio).map(([id, rotulo]) => opcao(id, rotulo, relatorio)).join('');
    const quantidade = linhas.reduce((soma, r) => soma + r.quantidade, 0);
    const total = linhas.reduce((centavos, r) => centavos + Math.round(r.total * 100), 0) / 100;
    return `${filtrosPeriodo()}
      <div class="frota-resumo frota-resumo-relatorio">
        ${cartao('custo', 'custo', 'Custo na seleção', dinheiro(total))}
        ${cartao('veiculos', 'historico', 'Lançamentos', quantidade)}
        ${cartao('combustivel', 'relatorios', 'Grupos no relatório', linhas.length)}
      </div>
      <section class="frota-painel">
      ${tituloCard(`Custos ${esc(tiposRelatorio[relatorio].toLowerCase())}`, '', 'relatorios')}
      <div class="frota-titulo-secao"><label>Agrupar relatório<select data-filtro="relatorio">${sel}</select></label>
      <div class="frota-acoes">${botao('csv-resumo', 'Exportar resumo CSV')}${botao('csv-detalhes', 'Exportar lançamentos CSV', 'btn-primary')}</div></div>
      ${relatorio === 'veiculo' ? '<p class="frota-nota">Custo por km usa a distância entre a primeira e a última leitura do período. Consumo usa ciclos completos de tanque, fechados no período.</p>' : ''}
      ${linhas.length ? tabela(colunas.map(c => esc(c.titulo)), linhas.slice(0, limite).map(r => '<tr>' +
        colunas.map(c => '<td>' + c.formato(c.extrair(r)) + '</td>').join('') + '</tr>').join('')) : vazio('Nenhum dado nesta seleção.')}
      ${linhas.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function exportar(resumo) {
    const colunas = colunasRelatorio();
    const cabecalho = resumo ? colunas.map(c => c.titulo) : ['Data','Placa','Modelo','Centro de custo','Tipo','Categoria','Descrição',
      'Fornecedor','Responsável','Odômetro (km)','Valor (R$)','Combustível','Litros','Preço por litro','Tanque cheio',
      'Forma de pagamento','Referência do comprovante','Próxima manutenção','Odômetro da próxima manutenção','Observações'];
    const linhas = resumo ? dadosRelatorio().map(r => colunas.map(c => c.extrair(r))) : listaPeriodo()
      .sort((a, b) => b.data.localeCompare(a.data)).map(l => {
        const v = deVeiculo(l.veiculo_id);
        return [l.data, v?.placa, v?.modelo, v?.centro_custo, tipos[l.tipo], l.categoria, l.descricao, l.fornecedor,
          l.responsavel, l.km, Number(l.valor), l.combustivel, l.litros == null ? null : Number(l.litros),
          l.preco_litro == null ? null : Number(l.preco_litro), l.tanque_cheio == null ? '' : l.tanque_cheio ? 'Sim' : 'Não',
          l.forma_pagamento, l.referencia_documento, l.proxima_data, l.proximo_km, l.observacoes];
      });
    const url = URL.createObjectURL(new Blob([analise().csv(cabecalho, linhas)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `frota-${resumo ? relatorio : 'lancamentos'}-${hoje()}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function tabela(cab, linhas) {
    return `<div class="table-scroll"><table class="t frota-tabela"><thead><tr>${cab.map(t => `<th>${t}</th>`).join('')}</tr></thead><tbody>${linhas}</tbody></table></div>`;
  }

  function situacaoVeiculo(v) {
    return `<span class="frota-status frota-status-${v.ativo ? 2 : 3}">${v.ativo ? 'Ativo' : 'Inativo'}</span>`;
  }

  function cartoesVeiculos(fichas) {
    return `<div class="frota-veiculos-grid">${fichas.map(({v, km, custo}) => `
      <article class="frota-veiculo-card">
        <div class="frota-veiculo-topo"><span class="frota-veiculo-placa">${esc(v.placa)}</span>${situacaoVeiculo(v)}</div>
        <h3>${esc([v.marca, v.modelo].filter(Boolean).join(' '))}</h3>
        <p>${esc([v.ano, v.centro_custo].filter(Boolean).join(' · ') || 'Sem centro de custo')}</p>
        <dl class="frota-veiculo-metricas">
          <div><dt>Odômetro</dt><dd>${esc(km)}</dd></div>
          <div><dt>Custo no período</dt><dd>${dinheiro(custo)}</dd></div>
          <div><dt>Responsável</dt><dd>${esc(v.responsavel || '—')}</dd></div>
        </dl>
        <div class="frota-veiculo-acoes">${botao('ver-veiculo', 'Ver ficha', '', v.id)}
          ${botao('historico-veiculo', 'Histórico', 'frota-link', v.id, 'seta')}</div>
      </article>`).join('')}</div>`;
  }

  function listaVeiculos() {
    const busca = buscaVeiculos.toLocaleLowerCase('pt-BR').trim();
    const todos = veiculos.filter(v => (statusVeiculos === '' || String(v.ativo) === statusVeiculos) &&
      [v.placa, v.marca, v.modelo, v.responsavel, v.centro_custo].some(
        texto => String(texto || '').toLocaleLowerCase('pt-BR').includes(busca)));
    const grupos = analise().agrupar(lancamentos, l => l.veiculo_id);
    const custos = analise().agrupar(lancamentos.filter(l => (!filtros.inicio || l.data >= filtros.inicio) &&
      (!filtros.fim || l.data <= filtros.fim)), l => l.veiculo_id);
    const fichas = todos.slice(0, limite).map(v => ({
      v,
      km: valorKm(dados().odometro(v, grupos.get(v.id) || [])),
      custo: dados().resumir(custos.get(v.id) || []).total
    }));
    const linhas = modoVeiculos === 'lista' ? fichas.map(({v, km, custo}) => `<tr>
      <td><strong>${esc(v.placa)}</strong></td><td>${esc([v.marca, v.modelo].filter(Boolean).join(' '))}</td>
      <td>${esc(v.responsavel || '—')}</td><td>${esc(v.centro_custo || '—')}</td>
      <td>${esc(km)}</td><td>${dinheiro(custo)}</td><td>${situacaoVeiculo(v)}</td>
      <td>${linhaAcao('ver-veiculo', 'Ficha', v.id)} ${linhaAcao('historico-veiculo', 'Histórico', v.id)}</td></tr>`).join('') : '';
    const modos = `<div class="frota-modos" role="group" aria-label="Visualização dos veículos">
      <button type="button" class="btn" data-facao="modo-veiculos" data-fid="cartoes" aria-pressed="${modoVeiculos === 'cartoes'}">${icone('grade')} Cartões</button>
      <button type="button" class="btn" data-facao="modo-veiculos" data-fid="lista" aria-pressed="${modoVeiculos === 'lista'}">${icone('lista')} Lista</button></div>`;
    return `<div class="frota-filtros"><label>Buscar veículo<input type="search" data-filtro="busca" value="${esc(buscaVeiculos)}"
      placeholder="Placa, modelo ou centro de custo"></label><label>Situação<select data-filtro="statusVeiculos">
      ${opcao('', 'Todos', statusVeiculos)}${opcao('true', 'Ativos', statusVeiculos)}${opcao('false', 'Inativos', statusVeiculos)}</select></label>${filtroData()}</div>
      <section class="frota-painel">${tituloCard('Veículos cadastrados', `${todos.length} veículos na seleção`, 'veiculos', modos)}
      ${!fichas.length ? vazio('Nenhum veículo localizado.') : modoVeiculos === 'cartoes' ? cartoesVeiculos(fichas) :
        tabela(['Placa','Marca e modelo','Responsável','Centro de custo','Odômetro','Custo no período','Situação','Ações'], linhas)}
      ${todos.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function renderizar(msg = '') {
    veiculos.sort((a, b) => a.placa.localeCompare(b.placa));
    const conteudo = ({ painel, historico, veiculos: listaVeiculos, agenda: agendaManutencoes, relatorios })[aba]();
    pagina.innerHTML = `<div class="frota-shell">${cabecalhoPagina()}<div class="frota-barra">
      <nav class="frota-abas" aria-label="Seções da frota">
        ${Object.entries(abas).map(([id, rotulo]) => `<button type="button" data-facao="${id}" aria-pressed="${aba === id}">${icone(id)}<span>${rotulo}</span></button>`).join('')}
      </nav></div>
      <div class="frota-msg" role="status">${esc(msg)}</div><div class="frota-conteudo">${conteudo}</div></div>`;
    window.FrotaGraficos.montar(pagina);
  }

  function clicar(e) {
    const el = e.target.closest('[data-facao]');
    if (!el || gravando) return;
    const acao = el.dataset.facao, id = el.dataset.fid;
    switch (acao) {
      case 'atualizar': return abrir();
      case 'painel':
      case 'agenda':
      case 'relatorios':
      case 'historico':
      case 'veiculos': aba = acao; limite = tamanhoPagina; renderizar(); return pagina.querySelector(`.frota-abas [data-facao="${acao}"]`).focus();
      case 'este-mes':
        filtros.inicio = hoje().slice(0, 7) + '-01'; filtros.fim = hoje();
        limite = tamanhoPagina; return renderizar();
      case 'ultimos-90-dias':
        filtros.inicio = analise().deslocarData(hoje(), -89); filtros.fim = hoje();
        limite = tamanhoPagina; return renderizar();
      case 'todo-periodo': filtros.inicio = ''; filtros.fim = ''; limite = tamanhoPagina; return renderizar();
      case 'modo-veiculos':
        modoVeiculos = id; renderizar(); return pagina.querySelector(`[data-facao="modo-veiculos"][data-fid="${id}"]`).focus();
      case 'csv-resumo': return exportar(true);
      case 'csv-detalhes': return exportar(false);
      case 'limpar': filtros = { veiculo: '', tipo: '', inicio: '', fim: '' }; limite = tamanhoPagina; return renderizar();
      case 'historico-veiculo':
        fecharModal(); filtros = { veiculo: id, tipo: '', inicio: '', fim: '' }; aba = 'historico'; limite = tamanhoPagina; return renderizar();
      case 'mais': limite += tamanhoPagina; return renderizar();
      case 'ver-veiculo': return detalhes('veiculo', deVeiculo(id));
      case 'ver-lancamento': return detalhes('lancamento', deLancamento(id));
      case 'novo-veiculo': return formVeiculo();
      case 'editar-veiculo': return formVeiculo(deVeiculo(id));
      case 'novo-lancamento': return formLancamento();
      case 'registrar-manutencao': return formLancamento(null, 'manutencao');
      case 'editar-lancamento': return formLancamento(deLancamento(id));
      case 'excluir-veiculo': return confirmarExclusao('veiculo', deVeiculo(id));
      case 'excluir-lancamento': return confirmarExclusao('lancamento', deLancamento(id));
      case 'cancelar': return fecharModal();
    }
  }

  function alterar(e) {
    const filtro = e.target.dataset.filtro;
    if (filtro) {
      if (!e.target.reportValidity()) return;
      if (filtro === 'agenda') filtroAgenda = e.target.value;
      else if (filtro === 'relatorio') relatorio = e.target.value;
      else if (filtro === 'busca') buscaVeiculos = e.target.value;
      else if (filtro === 'statusVeiculos') statusVeiculos = e.target.value;
      else filtros[filtro] = e.target.value;
      limite = tamanhoPagina;
      renderizar();
      pagina.querySelector(`[data-filtro="${filtro}"]`).focus();
    } else if (e.target.name === 'tipo' && modal) {
      modal.querySelector('.frota-especificos').innerHTML = camposTipo(e.target.value, {});
    }
  }

  function digitar(e) {
    if (!modal || !['litros','preco_litro'].includes(e.target.name)) return;
    const f = e.target.form.elements;
    f.total.textContent = '—';
    if (!f.litros.validity.valid || !f.preco_litro.validity.valid) return;
    try {
      f.total.textContent = moeda.format(dados().valorAbastecimento(f.litros.value, f.preco_litro.value));
    } catch {
      // O valor parcial ainda não cabe nos limites de um lançamento.
    }
  }

  function fecharModal() {
    if (modal) {
      modal.close();
      modal.remove();
      modal = null;
      if (anterior?.isConnected) anterior.focus();
    }
    anterior = null;
    gravando = false;
  }

  function dialogo(titulo, conteudo) {
    const origem = anterior || document.activeElement;
    fecharModal();
    anterior = origem;
    modal = document.createElement('dialog');
    modal.className = 'frota-dialogo';
    modal.setAttribute('aria-labelledby', 'frota-modal-titulo');
    modal.innerHTML = `<div class="frota-dialogo-cab"><h3 id="frota-modal-titulo">${esc(titulo)}</h3>
      <button type="button" class="frota-fechar" data-facao="cancelar" aria-label="Fechar">×</button></div>${conteudo}`;
    modal.addEventListener('cancel', e => { e.preventDefault(); if (!gravando) fecharModal(); });
    pagina.appendChild(modal);
    modal.showModal();
  }

  function detalhes(entidade, r) {
    if (!r) return;
    const veiculo = entidade === 'veiculo';
    const v = veiculo ? r : deVeiculo(r.veiculo_id);
    const pares = veiculo ? [
      ['Marca', r.marca], ['Modelo', r.modelo], ['Ano', r.ano], ['Centro de custo', r.centro_custo], ['Situação', r.ativo ? 'Ativo' : 'Inativo'],
      ['Odômetro inicial', valorKm(r.km_inicial)], ['Último odômetro', valorKm(dados().odometro(r, lancamentos))], ['Responsável', r.responsavel]
    ] : [
      ['Veículo', v && nome(v)], ['Data', dia(r.data)], ['Valor', moeda.format(r.valor)], ['Odômetro', r.km == null ? null : valorKm(r.km)],
      ['Combustível', r.combustivel], ['Volume', r.litros == null ? null : numero.format(r.litros) + ' L'],
      ['Preço por litro', r.preco_litro == null ? null : 'R$ ' + numero.format(r.preco_litro)], ['Categoria', r.categoria],
      ['Tanque cheio', r.tanque_cheio == null ? null : r.tanque_cheio ? 'Sim' : 'Não'],
      ['Forma de pagamento', r.forma_pagamento], ['Referência do comprovante', r.referencia_documento],
      ['Descrição', r.descricao], ['Fornecedor', r.fornecedor], ['Responsável', r.responsavel],
      ['Próxima manutenção', dia(r.proxima_data)], ['Odômetro da próxima manutenção', r.proximo_km == null ? null : valorKm(r.proximo_km)]
    ];
    pares.push(['Observações', r.observacoes]);
    const permissoes = dados().permissoes();
    const podeExcluir = permissoes.excluir && (!veiculo || !lancamentos.some(l => l.veiculo_id === r.id));
    dialogo(veiculo ? nome(r) : tipos[r.tipo], `<dl class="frota-detalhes">${pares.filter(([,val]) => val != null && val !== '').map(([rotulo, val]) =>
      `<div><dt>${esc(rotulo)}</dt><dd class="${['Valor', 'Preço por litro'].includes(rotulo) ? 'val-monetario' : ''}">${esc(val)}</dd></div>`).join('')}</dl><div class="frota-rodape">
      ${podeExcluir ? botao('excluir-' + entidade, 'Excluir', 'frota-perigo', r.id) : ''}
      ${permissoes.editar ? botao('editar-' + entidade, 'Editar', 'btn-primary', r.id) : botao('cancelar', 'Fechar')}</div>`);
  }

  function campo(rotulo, nomeCampo, valor, tipo = 'text', atributos = '') {
    const max = tipo === 'text' && !atributos.includes('maxlength') ? 'maxlength="200"' : '';
    return `<label>${rotulo}<input name="${nomeCampo}" type="${tipo}" value="${esc(valor)}" ${max} ${atributos}></label>`;
  }

  function selecao(rotulo, nomeCampo, opcoes, atributos = '') {
    return `<label>${rotulo}<select name="${nomeCampo}" ${atributos}>${opcoes}</select></label>`;
  }

  function area(rotulo, nomeCampo, valor, obrigatorio = false) {
    return `<label class="frota-largo">${rotulo}<textarea name="${nomeCampo}" rows="2" maxlength="2000" ${obrigatorio ? 'required' : ''}>${esc(valor)}</textarea></label>`;
  }

  function formulario(titulo, entidade, original, campos, excluir = false) {
    if (!dados().permissoes()[excluir ? 'excluir' : 'editar']) return;
    dialogo(titulo, `<form data-fentidade="${entidade}" data-fid="${esc(original?.id)}" data-excluir="${excluir}" data-criacao="${original ? '' : crypto.randomUUID()}">
      <div class="frota-form">${campos}</div><p class="frota-erro" role="alert"></p>
      <div class="frota-rodape">${botao('cancelar','Cancelar')}
      <button type="submit" class="btn ${excluir ? 'frota-perigo' : 'btn-primary'}">${excluir ? 'Confirmar exclusão' : 'Salvar'}</button></div></form>`);
  }

  const kmAttrs = 'min="0" max="2147483647" step="1"';
  function formVeiculo(original) {
    const v = original || {};
    formulario(original ? 'Editar veículo' : 'Cadastrar veículo', 'veiculo', original,
      campo('Placa *', 'placa', v.placa, 'text', 'required maxlength="8" pattern="[A-Za-z]{3}-?[0-9][A-Za-z0-9][0-9]{2}" title="Informe uma placa no formato ABC1234 ou ABC1D23." placeholder="ABC1D23"') +
      campo('Modelo *', 'modelo', v.modelo, 'text', 'required') + campo('Marca', 'marca', v.marca) +
      campo('Ano', 'ano', v.ano, 'number', 'min="1886" max="2100" step="1"') + campo('Odômetro inicial (km) *', 'km_inicial', v.km_inicial ?? 0, 'number', 'required ' + kmAttrs) +
      campo('Responsável', 'responsavel', v.responsavel) + campo('Centro de custo', 'centro_custo', v.centro_custo) +
      selecao('Situação', 'ativo', opcao('true', 'Ativo', v.ativo ?? true) + opcao('false', 'Inativo', v.ativo ?? true)) +
      area('Observações', 'observacoes', v.observacoes));
  }

  function camposTipo(tipo, l) {
    if (tipo === 'abastecimento') {
      return campo('Odômetro (km) *','km',l.km,'number','required ' + kmAttrs) +
        campo('Combustível *','combustivel',l.combustivel,'text','required list="frota-combustiveis"') +
        '<datalist id="frota-combustiveis"><option>Gasolina comum</option><option>Gasolina aditivada</option><option>Etanol</option><option>Diesel S10</option><option>Diesel S500</option></datalist>' +
        campo('Litros *','litros',l.litros,'number','required min="0.001" step="0.001"') +
        campo('Preço por litro (R$) *','preco_litro',l.preco_litro,'number','required min="0.0001" step="0.0001"') +
        selecao('Tanque cheio', 'tanque_cheio', opcao('', 'Não informado', l.tanque_cheio ?? '') +
          opcao('true', 'Sim', l.tanque_cheio) + opcao('false', 'Não', l.tanque_cheio)) +
        `<div class="frota-calculo">Total do abastecimento<output name="total" class="val-monetario">${l.valor == null ? '—' : esc(moeda.format(l.valor))}</output></div>`;
    }
    const manutencao = tipo === 'manutencao';
    const sugestoes = manutencao ? ['Preventiva','Corretiva','Revisão','Troca de óleo','Pneus'] : ['Pedágio','Estacionamento','Seguro','Licenciamento','Multa','Lavagem'];
    return campo('Odômetro (km)','km',l.km,'number',kmAttrs) + campo('Valor (R$) *','valor',l.valor,'number','required min="0" step="0.01"') +
      campo('Categoria','categoria',l.categoria,'text','list="frota-categorias"') +
      `<datalist id="frota-categorias">${sugestoes.map(s => `<option>${s}</option>`).join('')}</datalist>` +
      (manutencao ? campo('Próxima manutenção (data)','proxima_data',l.proxima_data,'date') +
        campo('Próxima manutenção (km)','proximo_km',l.proximo_km,'number',kmAttrs) : '') +
      area(manutencao ? 'Serviço realizado *' : 'Descrição da despesa *','descricao',l.descricao,true);
  }

  function formLancamento(original, tipoInicial) {
    const l = original || {};
    const selecionaveis = veiculos.filter(v => v.ativo || v.id === l.veiculo_id);
    if (!selecionaveis.length) return;
    const tipo = l.tipo || tipoInicial || filtros.tipo || 'abastecimento';
    const atual = l.veiculo_id || (selecionaveis.some(v => v.id === filtros.veiculo) && filtros.veiculo) ||
      (selecionaveis.length === 1 ? selecionaveis[0].id : '');
    formulario(original ? 'Editar lançamento' : 'Registrar lançamento', 'lancamento', original,
      selecao('Veículo *','veiculo_id',opcao('', 'Selecione o veículo', atual) + opcoesVeiculos(selecionaveis, atual),'required') +
      selecao('Tipo *','tipo',Object.entries(tipos).map(([k,v]) => opcao(k,v,tipo)).join(''), original ? 'disabled' : '') +
      campo('Data *','data',l.data || hoje(),'date','required') + campo('Responsável','responsavel',l.responsavel) +
      `<div class="frota-especificos">${camposTipo(tipo,l)}</div>` + campo('Fornecedor / estabelecimento','fornecedor',l.fornecedor) +
      campo('Forma de pagamento','forma_pagamento',l.forma_pagamento,'text','list="frota-pagamentos"') +
      '<datalist id="frota-pagamentos"><option>Pix</option><option>Cartão de crédito</option><option>Cartão de débito</option><option>Boleto</option><option>Dinheiro</option></datalist>' +
      campo('Referência do comprovante','referencia_documento',l.referencia_documento) +
      area('Observações','observacoes',l.observacoes));
  }

  function confirmarExclusao(entidade, original) {
    const rotulo = entidade === 'veiculo' ? nome(original) : tipos[original.tipo] + ' de ' + dia(original.data) + ' · ' + (deVeiculo(original.veiculo_id)?.placa || '');
    formulario('Excluir ' + entidade.replace('veiculo', 'veículo').replace('lancamento', 'lançamento'), entidade, original,
      `<p class="frota-largo">Excluir permanentemente <strong>${esc(rotulo)}</strong>?</p>`, true);
  }

  async function submeter(e) {
    if (!e.target.matches('form[data-fentidade]')) return;
    e.preventDefault();
    if (gravando) return;
    const form = e.target, veiculo = form.dataset.fentidade === 'veiculo', excluir = form.dataset.excluir === 'true';
    const original = veiculo ? deVeiculo(form.dataset.fid) : deLancamento(form.dataset.fid);
    const versao = sessao;
    const aviso = form.querySelector('.frota-erro');
    const submit = form.querySelector('button[type="submit"]');
    gravando = true;
    submit.disabled = true;
    aviso.textContent = '';
    try {
      const api = dados();
      if (!api.permissoes()[excluir ? 'excluir' : 'editar']) throw new Error('Seu perfil não permite essa alteração.');
      if (excluir) {
        if (veiculo) await api.excluirVeiculo(original);
        else await api.excluirLancamento(original);
        if (versao !== sessao) return;
        if (veiculo) veiculos = veiculos.filter(v => v.id !== original.id);
        else lancamentos = lancamentos.filter(l => l.id !== original.id);
      } else {
        const campos = Object.fromEntries(new FormData(form));
        if (veiculo) campos.ativo = campos.ativo === 'true';
        if (!veiculo && original) campos.tipo = original.tipo;
        const salvo = veiculo ? await api.salvarVeiculo(campos, original, form.dataset.criacao) : await api.salvarLancamento(campos, original, form.dataset.criacao);
        if (versao !== sessao) return;
        if (veiculo) veiculos = [...veiculos.filter(v => v.id !== salvo.id), salvo];
        else lancamentos = [...lancamentos.filter(l => l.id !== salvo.id), salvo];
      }
      const mensagem = veiculo ? (excluir ? 'Veículo excluído.' : 'Veículo salvo.') : (excluir ? 'Lançamento excluído.' : 'Lançamento salvo.');
      fecharModal();
      renderizar(mensagem);
    } catch (erro) {
      if (versao !== sessao) return;
      aviso.textContent = erro.message || 'Falha ao salvar. Confira os dados e tente novamente.';
    } finally {
      if (versao === sessao) {
        gravando = false;
        submit.disabled = false;
      }
    }
  }

  window.Frota = { abrir, fechar };
})();
