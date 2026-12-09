/* Tela de veículos do MoviOne. Os dados desta tela pertencem à sessão aberta. */
(function () {
  'use strict';

  const tipos = { abastecimento: 'Abastecimento', manutencao: 'Manutenção', despesa: 'Despesa' };
  const totais = { abastecimento: 'Abastecimentos', manutencao: 'Manutenções', despesa: 'Despesas' };
  const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 });
  const tamanhoPagina = 30;
  let pagina, sessao = 0, veiculos, lancamentos, vencimentos = [], planos = [], tecnicos = [], filtroDocs, aba, filtros, limite, relatorio, filtroAgenda, buscaVeiculos, modoVeiculos, statusVeiculos, modal, anterior, gravando;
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
  const formatarMedia = (media, aproximado = false) => `${aproximado ? '≈ ' : ''}${numero.format(Math.round(media * 10) / 10)} km/L`;
  const consumoTexto = c => c ? formatarMedia(c.media, c.aproximado) : '—';
  const decimalBR = valor => valor == null || valor === '' ? '' : String(Number(valor)).replace('.', ',');
  const dataCurta = iso => iso ? new Date(iso).toLocaleDateString('pt-BR') : '';
  const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const temPrevisao = l => l.tipo === 'manutencao' && (!!l.proxima_data || l.proximo_km != null);
  const dataHora = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const autoria = (nomeAutor, quando, origem) => nomeAutor || origem === 'movitec'
    ? [nomeAutor || 'Técnico', origem === 'movitec' ? 'pelo moviTec' : '', quando ? 'em ' + dataHora(quando) : ''].filter(Boolean).join(' ') : null;
  const selos = l => (l.origem === 'movitec' ? '<span class="frota-selo">moviTec</span>' : '') +
    (l.conferir_motivo ? '<span class="frota-selo frota-selo--alerta">Conferir</span>' : '') +
    ((l.anexos || []).length ? `<span class="frota-selo" title="Comprovantes anexados">${(l.anexos || []).length} foto${l.anexos.length > 1 ? 's' : ''}</span>` : '');
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  const juntar = lista => lista.length > 1 ? lista.slice(0, -1).join(', ') + ' e ' + lista.at(-1) : lista.join('');
  const placaDe = l => deVeiculo(l?.veiculo_id)?.placa || '';

  // ---- Ficha do veículo, plano de manutenção e multas ----
  const nomeTecnico = id => id == null ? null : (tecnicos.find(t => Number(t.id) === Number(id))?.nome || 'Técnico nº ' + id);
  const situacoesPlano = ['Vencido', 'Próximo', 'Em dia', 'Sem registro', 'Inativo'];
  const corPlano = [0, 1, 2, 3, 3];
  const ehMultaL = l => !!(l.multa_auto || l.multa_situacao || l.multa_pontos != null || dados().ehMulta(l));
  const recentes = (a, b) => b.data.localeCompare(a.data) || String(b.criado_em || '').localeCompare(String(a.criado_em || ''));
  function textoPlano(s) {
    const p = s.plano;
    const intervalo = [p.intervalo_km ? 'a cada ' + valorKm(p.intervalo_km) : '', p.intervalo_dias ? (p.intervalo_km ? 'ou ' : 'a cada ') + plural(p.intervalo_dias, 'dia', 'dias') : '']
      .filter(Boolean).join(' ');
    const proximo = [s.proximaData ? dia(s.proximaData) : '', s.proximoKm != null ? valorKm(s.proximoKm) : ''].filter(Boolean).join(' ou ');
    const ultimo = s.ultimo ? `Último: ${dia(s.ultimo.data)}${s.ultimo.km != null ? ' · ' + valorKm(s.ultimo.km) : ''}` : 'Ainda sem registro deste serviço';
    return { intervalo, proximo, ultimo };
  }
  function cartasPlano(lista, editar = false) {
    if (!lista.length) return vazio('Nenhum serviço no plano deste veículo.');
    const p = dados().permissoes();
    return `<ul class="frota-alertas">${lista.map(s => {
      const t = textoPlano(s);
      return `<li><div><b>${esc(s.plano.servico)}</b><small>${esc(t.intervalo)}</small><small>${esc(t.ultimo)}</small></div>
        <div><span class="frota-status frota-status-${corPlano[s.ordem]}">${situacoesPlano[s.ordem]}</span>${t.proximo ? `<small>Próximo: ${esc(t.proximo)}</small>` : ''}</div>
        <div class="frota-alerta-acoes">${editar && p.editar ? botao('editar-plano', 'Editar', '', s.plano.id) : ''}${editar && p.excluir ? botao('excluir-plano', 'Excluir', 'frota-perigo', s.plano.id) : ''}</div></li>`;
    }).join('')}</ul>`;
  }
  // Intervalo do plano para o serviço que está sendo lançado (preenche a próxima manutenção).
  function planoDoForm(form) {
    const f = form.elements;
    const tipo = f.tipo?.value || (form.querySelector('input[name="atende_previsao_id"]') ? 'manutencao' : '');
    if (tipo !== 'manutencao' || !f.veiculo_id?.value) return null;
    const alvo = { tipo: 'manutencao', categoria: f.categoria?.value, descricao: f.descricao?.value };
    return planos.find(p => p.ativo && p.veiculo_id === f.veiculo_id.value && analise().atendePlano(p, alvo)) || null;
  }
  // Multa: o bloco aparece na despesa de categoria multa e traz o condutor para perto do auto.
  function ajustarMulta(form) {
    const f = form.elements, geral = form.querySelector('[data-condutor-geral]');
    if (!geral) return;
    const bloco = form.querySelector('[data-bloco-multa]');
    const multa = !!bloco && dados().ehMulta({ tipo: f.tipo?.value, categoria: f.categoria?.value });
    const doBloco = bloco?.querySelector('[data-condutor-multa]');
    if (doBloco) {
      if (multa && !geral.disabled) doBloco.value = doBloco.value || geral.value;
      if (!multa && !doBloco.disabled) geral.value = geral.value || doBloco.value;
      bloco.hidden = !multa;
      for (const el of bloco.querySelectorAll('input, select')) el.disabled = !multa;
    }
    geral.disabled = multa; geral.closest('label').hidden = multa;
  }

  // Abastecimento com mais litros do que cabe no tanque cadastrado (5% de folga): provável erro de digitação.
  function avisoTanque(campos) {
    const v = deVeiculo(campos.veiculo_id), texto = String(campos.litros ?? '').replace(/\s/g, '');
    const qtd = Number(texto.includes(',') ? texto.replace(/\./g, '').replace(',', '.') : texto);
    if (campos.tipo !== 'abastecimento' || !v?.tanque_litros || !Number.isFinite(qtd) || qtd <= Number(v.tanque_litros) * 1.05) return [];
    return [`${litros(qtd)} é mais do que cabe no tanque do ${v.placa} (${litros(Number(v.tanque_litros))}).`];
  }

  // ---- Contas a Pagar ----
  function opcoesPlano(atual) {
    return dados().planosFinanceiro().map(g => `<optgroup label="${esc(g.grupo)}">${g.contas.map(c => opcao(c, c, atual)).join('')}</optgroup>`).join('');
  }
  function situacaoTitulo(l) {
    if (!l?.financeiro_id) return null;
    const t = dados().tituloFinanceiro(l.financeiro_id);
    if (!t) return 'Lançado (título nº ' + l.financeiro_id + ')';
    return t.aberto ? `A pagar · vence ${dia(t.data)} · ${moeda.format(t.valor)}`
      : `${t.status}${t.dataEfetivacao ? ' em ' + dia(t.dataEfetivacao) : ''} · ${moeda.format(t.valor)}${t.conta ? ' · ' + t.conta : ''}`;
  }
  function blocoFinanceiro(l, dataPadrao, marcado) {
    if (!dados().financeiroDisponivel()) return '';
    return `<fieldset class="frota-chips frota-largo"><legend>Financeiro</legend>
      <label class="frota-chip"><input type="checkbox" name="financeiro" value="true"${marcado ? ' checked' : ''}><span>Lançar no Contas a Pagar</span></label>
      <small class="frota-dica">Entra como "A Pagar" no plano de contas escolhido. A baixa (conta e data do pagamento) é feita no Contas a Pagar.</small></fieldset>
      <div class="frota-form frota-largo" data-bloco-financeiro>
        ${campo('Vencimento do título *', 'fin_vencimento', dataPadrao, 'date')}
        ${selecao('Plano de contas *', 'fin_plano', opcoesPlano(dados().planoSugerido(l)))}</div>`;
  }
  function ajustarFinanceiro(form) {
    const f = form.elements;
    if (!f.financeiro) return;
    const ligado = f.financeiro.checked && !f.financeiro.disabled;
    form.querySelector('[data-bloco-financeiro]').hidden = !ligado;
    for (const nomeCampo of ['fin_vencimento', 'fin_plano']) { f[nomeCampo].required = ligado; f[nomeCampo].disabled = !ligado; }
  }
  // Tipo ou categoria mudou: o plano acompanha, a não ser que a pessoa tenha escolhido outro.
  function sugerirPlano(form) {
    const f = form.elements;
    if (!f.fin_plano || f.fin_plano.dataset.escolhido) return;
    const sugestao = dados().planoSugerido({ tipo: f.tipo?.value, categoria: f.categoria?.value, descricao: f.descricao?.value });
    if (sugestao) f.fin_plano.value = sugestao;
  }
  const preferenciaFinanceiro = () => { try { return localStorage.getItem('frota-financeiro') === '1'; } catch { return false; } };

  // ---- Histórico de alterações (auditoria do banco) ----
  const nomesCampos = { placa: 'placa', modelo: 'modelo', marca: 'marca', ano: 'ano', km_inicial: 'odômetro inicial', responsavel: 'responsável',
    ativo: 'situação', centro_custo: 'centro de custo', observacoes: 'observações', tipo: 'tipo', data: 'data', km: 'odômetro', valor: 'valor',
    litros: 'litros', preco_litro: 'preço por litro', combustivel: 'combustível', tanque_cheio: 'tanque cheio', descricao: 'descrição',
    fornecedor: 'fornecedor', categoria: 'categoria', forma_pagamento: 'forma de pagamento', referencia_documento: 'comprovante',
    proxima_data: 'próxima data', proximo_km: 'próximo km', anexos: 'fotos', conferir_motivo: 'conferência', financeiro_id: 'Contas a Pagar',
    condutor: 'condutor', veiculo_id: 'veículo', atende_previsao_id: 'previsão atendida', previsao_dispensada_em: 'dispensa da previsão',
    previsao_dispensada_motivo: 'motivo da dispensa', vencimento: 'vencimento', concluido_em: 'conclusão', lancamento_id: 'despesa',
    antecedencia_dias: 'aviso', tecnico_id: 'técnico', renavam: 'RENAVAM', chassi: 'chassi', cor: 'cor', tanque_litros: 'tanque',
    combustivel_padrao: 'combustível padrão', multa_auto: 'auto de infração', multa_pontos: 'pontos', multa_vencimento: 'vencimento da multa',
    multa_situacao: 'situação da multa', servico: 'serviço', intervalo_km: 'intervalo em km', intervalo_dias: 'intervalo em dias' };
  const acoesAud = { criacao: 'criou', alteracao: 'alterou', exclusao: 'excluiu' };
  const tabelasAud = { frota_veiculos: 'Veículo', frota_lancamentos: 'Lançamento', frota_vencimentos: 'Documento', frota_planos: 'Plano de manutenção' };
  function linhaAuditoria(a, comResumo) {
    const [resumo, mudou] = String(a.detalhe || '').split(' · mudou: ');
    const campos = mudou ? mudou.split(', ').map(c => nomesCampos[c] || c.replace(/_/g, ' ')) : [];
    const oque = a.acao === 'alteracao' && campos.length ? 'alterou ' + juntar(campos) : acoesAud[a.acao] || a.acao;
    return `<li><div><b>${esc(a.usuario_nome || 'Sistema')}</b> ${esc(oque)}${comResumo ? `<small>${esc(tabelasAud[a.registro_tabela] || 'Registro')} · ${esc(resumo)}</small>` : ''}</div>
      <div><small>${esc(dataHora(a.created_at))}</small></div></li>`;
  }
  async function carregarHistorico(el, registroId, comResumo = false, limite = 30) {
    if (!el || el.dataset.carregado) return;
    el.dataset.carregado = '1';
    const versao = sessao;
    try {
      const linhas = await dados().historico(registroId, limite);
      if (versao !== sessao || !el.isConnected) return;
      el.innerHTML = linhas.length ? `<ul class="frota-alertas frota-linha-tempo">${linhas.map(a => linhaAuditoria(a, comResumo)).join('')}</ul>`
        : vazio('Nenhuma alteração registrada ainda.');
    } catch (erro) {
      delete el.dataset.carregado;
      if (el.isConnected) el.textContent = erro.message || 'Não foi possível carregar o histórico.';
    }
  }
  const blocoHistorico = id => `<details class="frota-mais frota-historico"><summary data-facao="ver-historico" data-fid="${esc(id)}">Histórico de alterações <small>quem criou, alterou ou excluiu</small></summary>
    <div class="frota-historico-corpo" data-historico>Carregando…</div></details>`;
  const realizadaPor = l => lancamentos.find(x => x.atende_previsao_id === l.id);

  // Documentos com prazo (IPVA, licenciamento, seguro, CNH...).
  const deVencimento = id => vencimentos.find(d => d.id === id);
  const situacoesDoc = { vencido: 'Vencido', proximo: 'A vencer', em_dia: 'Em dia', concluido: 'Concluído' };
  const corDoc = { vencido: 0, proximo: 1, em_dia: 2, concluido: 3 };
  const situacaoDoc = d => dados().situacaoVencimento(d, hoje());
  const rotuloDoc = d => [dados().documentos[d.tipo]?.rotulo || 'Documento', d.descricao].filter(Boolean).join(' · ');
  const alvoDoc = d => d.tipo === 'cnh' ? 'Condutor: ' + (d.condutor || '—') : (deVeiculo(d.veiculo_id) ? nome(deVeiculo(d.veiculo_id)) : '—');
  const docAtivo = d => d.tipo === 'cnh' || !d.veiculo_id || deVeiculo(d.veiculo_id)?.ativo !== false;
  function prazoDoc(d, sit = situacaoDoc(d)) {
    if (sit === 'concluido') return 'Concluído em ' + dia(d.concluido_em);
    const n = diasEntre(hoje(), d.vencimento);
    if (n < 0) return `Venceu há ${-n} dia${n === -1 ? '' : 's'}`;
    return n === 0 ? 'Vence hoje' : `Vence em ${n} dia${n === 1 ? '' : 's'}`;
  }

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
    relatorio = 'veiculo'; filtroAgenda = ''; filtroDocs = ''; buscaVeiculos = ''; modoVeiculos = 'cartoes'; statusVeiculos = '';
    aba = 'painel';
    limite = tamanhoPagina;
    veiculos = []; lancamentos = []; vencimentos = [];
    const versao = sessao;
    pagina.innerHTML = '<p class="frota-vazio" role="status">Carregando a frota…</p>';
    try {
      const lista = await dados().carregar();
      if (versao !== sessao) return;
      veiculos = lista.veiculos;
      lancamentos = lista.lancamentos;
      vencimentos = lista.vencimentos || [];
      planos = lista.planos || []; tecnicos = lista.tecnicos || [];
      renderizar();
      contador();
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
    veiculos = []; lancamentos = []; vencimentos = []; planos = []; tecnicos = [];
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
    const tanques = analise().consumoPorAbastecimento(lancamentos);
    const linhas = lista.slice(0, limite).map(l => {
      const v = deVeiculo(l.veiculo_id);
      const registro = l.tipo === 'abastecimento' ? l.combustivel + ' · ' + litros(l.litros) : l.descricao;
      const tanque = tanques.get(l.id);
      const meta = [l.fornecedor, l.km == null ? '' : valorKm(l.km), tanque ? formatarMedia(tanque.media) : ''].filter(Boolean).join(' · ');
      return `<tr><td>${esc(dia(l.data))}</td><td class="frota-placa-tabela"><strong>${esc(v?.placa || '—')}</strong>
        ${v ? `<small>${esc(v.modelo)}</small>` : ''}</td>
        <td><span class="frota-tipo frota-tipo--${l.tipo}">${esc(tipos[l.tipo])}</span></td>
        <td class="frota-registro"><strong>${esc(registro)}</strong>${selos(l)}${meta ? `<small>${esc(meta)}</small>` : ''}</td>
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
  const todasAbas = { painel: 'Visão geral', veiculos: 'Veículos', historico: 'Lançamentos', agenda: 'Manutenções', documentos: 'Documentos', relatorios: 'Relatórios' };
  const abasVisiveis = () => Object.fromEntries(Object.entries(todasAbas).filter(([id]) => id !== 'documentos' || dados().documentosDisponivel()));
  const tiposRelatorio = { veiculo: 'Por veículo', mes: 'Por mês', combustivel: 'Por combustível', categoria: 'Por categoria', condutor: 'Multas por condutor' };

  const icones = {
    painel: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/>',
    veiculos: '<rect x="3" y="4" width="18" height="15" rx="3"/><path d="M3 9h18m-13 5h2m4 0h2"/>',
    historico: '<path d="M6 3h12a2 2 0 0 1 2 2v16l-4-2-4 2-4-2-4 2V5a2 2 0 0 1 2-2Zm2 5h8m-8 4h8m-8 4h4"/>',
    agenda: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-12 5 2 2 4-4"/>',
    relatorios: '<path d="M4 4v16h17M9 16v-4m5 4V7m5 9v-6"/>',
    documentos: '<path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5M9 13h6m-6 4h4"/>',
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
      documentos: 'IPVA, licenciamento, seguro, CNH e outros prazos, com aviso antes de vencer.',
      relatorios: 'Analise os custos da frota e exporte os dados da sua seleção.'
    };
    return `<div class="frota-cabecalho-pagina"><div><h2>${todasAbas[aba]}</h2><p>${textos[aba]}</p></div>${acoesPagina()}</div>`;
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
    const geral = analise().consumoGeral(analise().consumo(lancamentos.filter(l => !filtros.veiculo || l.veiculo_id === filtros.veiculo),
      filtros.inicio, filtros.fim));
    const anterior = analise().periodoAnterior(filtros.inicio, filtros.fim);
    const valorAnterior = anterior && dados().resumir(lancamentos.filter(l =>
      (!filtros.veiculo || l.veiculo_id === filtros.veiculo) && l.data >= anterior.inicio && l.data <= anterior.fim)).total;
    const variacao = valorAnterior > 0 ? (r.total / valorAnterior - 1) * 100 : null;
    const variacaoRotulo = variacao == null ? `${lista.length} lançamentos` :
      `<span class="val-monetario">${esc(variacao > 0 ? '+' : '')}${esc(numero.format(Math.round(variacao * 10) / 10))}%</span> ante o período anterior`;
    const conferir = lancamentos.filter(l => l.conferir_motivo && (!filtros.veiculo || l.veiculo_id === filtros.veiculo))
      .sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)));
    const blocoConferir = !conferir.length ? '' : `<section class="frota-painel frota-painel-conferir">
      ${tituloCard('Lançamentos do moviTec para conferir', `${conferir.length} com odômetro ou litros fora do esperado`, 'alerta')}
      <ul class="frota-alertas">${conferir.slice(0, 5).map(l => `<li><div><b>${esc(nome(deVeiculo(l.veiculo_id)) || '—')}</b>
        <small>${esc(dia(l.data))} · ${esc(l.criado_por_nome || l.responsavel || 'Técnico')}</small><small>${esc(l.conferir_motivo)}</small></div>
        <div><span class="frota-status frota-status-0">Conferir</span><small>${dinheiro(l.valor)}</small></div>
        <div class="frota-alerta-acoes">${linhaAcao('ver-lancamento', 'Conferir', l.id)}</div></li>`).join('')}</ul></section>`;
    const docsAtencao = vencimentos.filter(d => docAtivo(d) && (!filtros.veiculo || d.veiculo_id === filtros.veiculo) && ['vencido', 'proximo'].includes(situacaoDoc(d)))
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
    const blocoDocs = !docsAtencao.length ? '' : `<section class="frota-painel frota-painel-docs">
      ${tituloCard('Documentos que pedem atenção', plural(docsAtencao.filter(d => situacaoDoc(d) === 'vencido').length, 'vencido', 'vencidos') + ' · ' + docsAtencao.filter(d => situacaoDoc(d) === 'proximo').length + ' a vencer',
        'documentos', botao('documentos', 'Abrir documentos'))}${cartasDocs(docsAtencao.slice(0, 4))}</section>`;
    return `${filtrosPeriodo()}${blocoConferir}${blocoDocs}<div class="frota-resumo frota-indicadores-painel">
      ${cartao('custo', 'custo', 'Custo no período', dinheiro(r.total), variacaoRotulo)}
      ${cartao('veiculos', 'veiculos', 'Veículos ativos', esc(escopo.filter(v => v.ativo).length), `${escopo.length} cadastrados na seleção`)}
      ${cartao('combustivel', 'combustivel', 'Abastecimento', esc(litros(r.litros)),
        r.litros ? `${dinheiro(r.abastecimento / r.litros)} / L${geral ? ' · ' + esc(formatarMedia(geral.media, geral.aproximado)) : ' em média'}` : 'Sem volume registrado')}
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

  // Na agenda completa cada previsão pode ser baixada: realizada (lança o serviço) ou dispensada.
  function cartasAgenda(linhas, completo = false) {
    if (!linhas.length) return vazio('Nenhuma manutenção nesta seleção.');
    const editar = completo && dados().permissoes().editar;
    return `<ul class="frota-alertas">${linhas.map(l => `<li><div><b>${esc(l.descricao)}</b>
      <small>${esc(nome(l.veiculo))}</small>${motivoAgenda(l) ? `<small>${esc(motivoAgenda(l))}</small>` : ''}</div><div><span class="frota-status frota-status-${l.ordem}">${situacoes[l.ordem]}</span>
      <small>${esc([dia(l.proxima_data), l.proximo_km == null ? '' : valorKm(l.proximo_km)].filter(Boolean).join(' · '))}</small></div>
      <div class="frota-alerta-acoes">${editar ? botao('realizar-previsao', 'Registrar realização', 'frota-link', l.id, 'mais') +
        (dados().baixaDisponivel() ? botao('dispensar-previsao', 'Dispensar', '', l.id) : '') + botao('ver-lancamento', 'Detalhes', '', l.id) : linhaAcao('ver-lancamento', 'Detalhes', l.id)}</div></li>`).join('')}</ul>`;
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
      ${tituloCard('Agenda preventiva', 'Próximas em até 30 dias ou 500 km. Ao registrar a realização ou dispensar, a previsão sai da agenda.', 'agenda',
        dados().permissoes().editar && veiculos.some(v => v.ativo) ? botao('registrar-manutencao', 'Registrar manutenção', '', '', 'mais') : '')}
            ${cartasAgenda(filtrada.slice(0, limite), true)}
      ${filtrada.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function cartasDocs(linhas, completo = false) {
    if (!linhas.length) return vazio(completo ? 'Nenhum documento nesta seleção.' : 'Nenhum documento pedindo atenção.');
    const p = dados().permissoes();
    return `<ul class="frota-alertas">${linhas.map(d => {
      const sit = situacaoDoc(d);
      const acoes = completo && p.editar ? (sit === 'concluido' ? '' : botao('concluir-vencimento', 'Concluir', 'frota-link', d.id, 'mais')) +
        botao('ver-vencimento', 'Detalhes', '', d.id) : linhaAcao('ver-vencimento', 'Detalhes', d.id);
      return `<li><div><b>${esc(rotuloDoc(d))}</b><small>${esc(alvoDoc(d))}${docAtivo(d) ? '' : ' (inativo)'}</small><small>${esc(prazoDoc(d, sit))}</small></div>
        <div><span class="frota-status frota-status-${corDoc[sit]}">${situacoesDoc[sit]}</span>
        <small>${esc(dia(d.vencimento))}${d.valor != null ? ' · ' + esc(moeda.format(d.valor)) : ''}</small></div>
        <div class="frota-alerta-acoes">${acoes}</div></li>`;
    }).join('')}</ul>`;
  }

  function abaDocumentos() {
    const escopo = vencimentos.filter(d => !filtros.veiculo || d.veiculo_id === filtros.veiculo);
    const contagem = sit => escopo.filter(d => situacaoDoc(d) === sit && (sit === 'concluido' || docAtivo(d))).length;
    // Sem filtro: só os abertos. Concluídos aparecem ao escolher "Concluídos".
    const lista = escopo.filter(d => filtroDocs ? situacaoDoc(d) === filtroDocs : situacaoDoc(d) !== 'concluido')
      .sort((a, b) => filtroDocs === 'concluido' ? String(b.concluido_em).localeCompare(String(a.concluido_em)) : a.vencimento.localeCompare(b.vencimento));
    const podeCriar = dados().permissoes().editar;
    return `<div class="frota-filtros">${filtroVeiculo()}<label>Situação<select data-filtro="docs">${opcao('', 'Em aberto', filtroDocs)}
      ${Object.entries(situacoesDoc).map(([k, v]) => opcao(k, v, filtroDocs)).join('')}</select></label></div>
      <div class="frota-resumo frota-docs-resumo">
        ${cartao('vencido', 'alerta', 'Vencidos', contagem('vencido'))}${cartao('alertas', 'agenda', 'A vencer', contagem('proximo'), 'dentro do aviso de cada um')}
        ${cartao('emdia', 'documentos', 'Em dia', contagem('em_dia'))}${cartao('veiculos', 'historico', 'Concluídos', contagem('concluido'))}
      </div>
      <section class="frota-painel">
      ${tituloCard('Vencimentos', 'Cada documento entra no aviso conforme a antecedência dele (padrão de 30 dias). Ao concluir, dá para lançar a despesa e já cadastrar o próximo.',
        'documentos', podeCriar ? botao('novo-vencimento', 'Cadastrar vencimento', '', '', 'mais') : '')}
      ${cartasDocs(lista.slice(0, limite), true)}
      ${lista.length > limite ? botao('mais', 'Mostrar mais') : ''}
      <p class="frota-nota">O contador no menu Veículos soma documentos e manutenções vencidos ou próximos. O aviso diário no WhatsApp sai junto com o lembrete de contas a pagar (Contas › 🔔 Lembrete).</p></section>`;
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
    if (relatorio === 'condutor') return [...analise().agrupar(lista.filter(ehMultaL), l => l.condutor || 'Sem condutor informado')]
      .map(([c, grupo]) => ({ ...custo(c, grupo), pontos: grupo.reduce((soma, l) => soma + Number(l.multa_pontos || 0), 0),
        abertas: grupo.filter(l => !['paga', 'indicado'].includes(l.multa_situacao)).length }))
      .sort((a, b) => b.pontos - a.pontos || b.total - a.total);
    if (relatorio === 'combustivel') return [...analise().agrupar(lista.filter(l => l.tipo === 'abastecimento'), l => l.combustivel)]
      .map(([c, grupo]) => custo(c, grupo)).sort((a, b) => b.total - a.total);
    return [...analise().agrupar(lista.filter(l => l.tipo !== 'abastecimento'), l => tipos[l.tipo] + ' · ' + (l.categoria || 'Sem categoria'))]
      .map(([c, grupo]) => custo(c, grupo)).sort((a, b) => b.total - a.total);
  }

  function colunasRelatorio() {
    const col = (titulo, extrair, formato = esc) => ({ titulo, extrair, formato });
    if (relatorio === 'condutor') return [col('Condutor', r => r.titulo), col('Multas', r => r.quantidade), col('Pontos', r => r.pontos),
      col('Em aberto', r => r.abertas), col('Total', r => r.total, dinheiro)];
    const inicio = [col(tiposRelatorio[relatorio].replace(/^Por /, '').replace(/^./, c => c.toUpperCase()), r => r.titulo), col('Lançamentos', r => r.quantidade)];
    if (relatorio === 'combustivel') return [...inicio, col('Litros', r => r.litros, litros),
      col('Preço médio / L', r => r.litros ? Math.round(r.total / r.litros * 100) / 100 : null, moedaOuVazio), col('Total', r => r.total, dinheiro)];
    if (relatorio === 'categoria') return [...inicio, col('Total', r => r.total, dinheiro)];
    const comum = [...inicio, ...Object.keys(totais).map(t => col(totais[t], r => r[t], dinheiro)), col('Total', r => r.total, dinheiro)];
    if (relatorio === 'mes') return comum;
    return [...comum, col('Km registrados', r => r.km || null, valorKm),
      col('Custo / km', r => r.km ? Math.round(r.total / r.km * 100) / 100 : null, moedaOuVazio),
      col('Consumo (km/L)', r => r.consumo ? Math.round(r.consumo.media * 10) / 10 : null, (v, r) => v == null ? '—' : esc(consumoTexto(r.consumo)))];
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
      ${tituloCard(relatorio === 'condutor' ? 'Multas por condutor' : `Custos ${esc(tiposRelatorio[relatorio].toLowerCase())}`,
        relatorio === 'condutor' ? 'Despesas de categoria multa no período, com pontos e quantas ainda estão em aberto.' : '', 'relatorios')}
      <div class="frota-titulo-secao"><label>Agrupar relatório<select data-filtro="relatorio">${sel}</select></label>
      <div class="frota-acoes">${botao('pdf-frota', 'Relatório PDF')}${botao('csv-resumo', 'Exportar resumo CSV')}${botao('csv-detalhes', 'Exportar lançamentos CSV', 'btn-primary')}</div></div>
      ${relatorio === 'veiculo' ? '<p class="frota-nota">Custo por km usa a distância entre a primeira e a última leitura do período. Consumo usa os ciclos de tanque cheio fechados no período; o sinal ≈ indica uma estimativa pela média dos abastecimentos, quando ainda não há ciclo completo.</p>' : ''}
      ${linhas.length ? tabela(colunas.map(c => esc(c.titulo)), linhas.slice(0, limite).map(r => '<tr>' +
        colunas.map(c => '<td>' + c.formato(c.extrair(r), r) + '</td>').join('') + '</tr>').join('')) : vazio('Nenhum dado nesta seleção.')}
      ${linhas.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>
      <section class="frota-painel">${tituloCard('Registro de alterações', 'As últimas 50 criações, alterações e exclusões na frota, com quem fez e quando.', 'historico')}
      <div data-auditoria>Carregando…</div></section>`;
  }

  function exportar(resumo) {
    const colunas = colunasRelatorio();
    const cabecalho = resumo ? colunas.map(c => c.titulo) : ['Data','Placa','Modelo','Centro de custo','Tipo','Categoria','Descrição',
      'Fornecedor','Responsável','Odômetro (km)','Valor (R$)','Combustível','Litros','Preço por litro','Tanque cheio',
      'Forma de pagamento','Referência do comprovante','Próxima manutenção','Odômetro da próxima manutenção','Observações',
      'Condutor','Auto de infração','Pontos','Vencimento da multa','Situação da multa'];
    const linhas = resumo ? dadosRelatorio().map(r => colunas.map(c => c.extrair(r))) : listaPeriodo()
      .sort((a, b) => b.data.localeCompare(a.data)).map(l => {
        const v = deVeiculo(l.veiculo_id);
        return [l.data, v?.placa, v?.modelo, v?.centro_custo, tipos[l.tipo], l.categoria, l.descricao, l.fornecedor,
          l.responsavel, l.km, Number(l.valor), l.combustivel, l.litros == null ? null : Number(l.litros),
          l.preco_litro == null ? null : Number(l.preco_litro), l.tanque_cheio == null ? '' : l.tanque_cheio ? 'Sim' : 'Não',
          l.forma_pagamento, l.referencia_documento, l.proxima_data, l.proximo_km, l.observacoes,
          l.condutor, l.multa_auto, l.multa_pontos, l.multa_vencimento, dados().situacoesMulta[l.multa_situacao] || ''];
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
    return `<div class="frota-veiculos-grid">${fichas.map(({v, km, custo, consumo}) => `
      <article class="frota-veiculo-card">
        <div class="frota-veiculo-topo"><span class="frota-veiculo-placa">${esc(v.placa)}</span>${situacaoVeiculo(v)}</div>
        <h3>${esc([v.marca, v.modelo].filter(Boolean).join(' '))}</h3>
        <p>${esc([v.ano, v.centro_custo].filter(Boolean).join(' · ') || 'Sem centro de custo')}</p>
        <dl class="frota-veiculo-metricas">
          <div><dt>Odômetro</dt><dd>${esc(km)}</dd></div>
          <div><dt>Custo no período</dt><dd>${dinheiro(custo)}</dd></div>
          <div><dt>Consumo médio</dt><dd>${esc(consumo)}</dd></div>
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
    const consumos = analise().consumo(lancamentos, filtros.inicio, filtros.fim);
    const fichas = todos.slice(0, limite).map(v => ({
      v,
      km: valorKm(dados().odometro(v, grupos.get(v.id) || [])),
      custo: dados().resumir(custos.get(v.id) || []).total,
      consumo: consumoTexto(consumos.get(v.id))
    }));
    const linhas = modoVeiculos === 'lista' ? fichas.map(({v, km, custo, consumo}) => `<tr>
      <td><strong>${esc(v.placa)}</strong></td><td>${esc([v.marca, v.modelo].filter(Boolean).join(' '))}</td>
      <td>${esc(v.responsavel || '—')}</td><td>${esc(v.centro_custo || '—')}</td>
      <td>${esc(km)}</td><td>${esc(consumo)}</td><td>${dinheiro(custo)}</td><td>${situacaoVeiculo(v)}</td>
      <td>${linhaAcao('ver-veiculo', 'Ficha', v.id)} ${linhaAcao('historico-veiculo', 'Histórico', v.id)}</td></tr>`).join('') : '';
    const modos = `<div class="frota-modos" role="group" aria-label="Visualização dos veículos">
      <button type="button" class="btn" data-facao="modo-veiculos" data-fid="cartoes" aria-pressed="${modoVeiculos === 'cartoes'}">${icone('grade')} Cartões</button>
      <button type="button" class="btn" data-facao="modo-veiculos" data-fid="lista" aria-pressed="${modoVeiculos === 'lista'}">${icone('lista')} Lista</button></div>`;
    return `<div class="frota-filtros"><label>Buscar veículo<input type="search" data-filtro="busca" value="${esc(buscaVeiculos)}"
      placeholder="Placa, modelo ou centro de custo"></label><label>Situação<select data-filtro="statusVeiculos">
      ${opcao('', 'Todos', statusVeiculos)}${opcao('true', 'Ativos', statusVeiculos)}${opcao('false', 'Inativos', statusVeiculos)}</select></label>${filtroData()}</div>
      <section class="frota-painel">${tituloCard('Veículos cadastrados', `${todos.length} veículos na seleção`, 'veiculos', modos)}
      ${!fichas.length ? vazio('Nenhum veículo localizado.') : modoVeiculos === 'cartoes' ? cartoesVeiculos(fichas) :
        tabela(['Placa','Marca e modelo','Responsável','Centro de custo','Odômetro','Consumo','Custo no período','Situação','Ações'], linhas)}
      ${todos.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function renderizar(msg = '') {
    veiculos.sort((a, b) => a.placa.localeCompare(b.placa));
    if (aba === 'documentos' && !dados().documentosDisponivel()) aba = 'painel';
    const conteudo = ({ painel, historico, veiculos: listaVeiculos, agenda: agendaManutencoes, documentos: abaDocumentos, relatorios })[aba]();
    pagina.innerHTML = `<div class="frota-shell">${cabecalhoPagina()}<div class="frota-barra">
      <nav class="frota-abas" aria-label="Seções da frota">
        ${Object.entries(abasVisiveis()).map(([id, rotulo]) => `<button type="button" data-facao="${id}" aria-pressed="${aba === id}">${icone(id)}<span>${rotulo}</span></button>`).join('')}
      </nav></div>
      <div class="frota-msg" role="status">${esc(msg)}</div><div class="frota-conteudo">${conteudo}</div></div>`;
    window.FrotaGraficos.montar(pagina);
    if (aba === 'relatorios') carregarHistorico(pagina.querySelector('[data-auditoria]'), null, true, 50);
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
      case 'documentos':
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
      case 'ver-veiculo': return fichaVeiculo(deVeiculo(id));
      case 'plano-veiculo': return dialogoPlano(deVeiculo(id));
      case 'voltar-ficha': return fichaVeiculo(deVeiculo(id));
      case 'novo-plano': return formPlano(null, id);
      case 'editar-plano': return formPlano(planos.find(x => x.id === id));
      case 'excluir-plano': {
        const item = planos.find(x => x.id === id);
        confirmarExclusao('plano', item);
        if (modal && item) modal.dataset.voltarPlano = item.veiculo_id;
        return;
      }
      case 'sugerir-plano': return sugerirPlanoPadrao(deVeiculo(id));
      case 'pdf-veiculo': return pdf(() => pdfVeiculo(deVeiculo(id)));
      case 'pdf-frota': return pdf(pdfFrota);
      case 'ver-lancamento': return detalhes('lancamento', deLancamento(id));
      case 'novo-veiculo': return formVeiculo();
      case 'editar-veiculo': return formVeiculo(deVeiculo(id));
      case 'novo-lancamento': return formLancamento();
      case 'registrar-manutencao': return formLancamento(null, { tipo: 'manutencao' });
      case 'editar-lancamento': return formLancamento(deLancamento(id));
      case 'realizar-previsao': return formLancamento(null, { previsao: deLancamento(id) });
      case 'dispensar-previsao': return formDispensa(deLancamento(id));
      case 'reabrir-previsao': return formReabrir(deLancamento(id));
      case 'confirmar-envio': {
        const form = el.closest('form');
        form.dataset.confirmado = form.dataset.chave;
        return form.requestSubmit(form.querySelector(`button[type="submit"][value="${form.dataset.acao}"]`));
      }
      case 'corrigir-km': {
        const form = el.closest('form');
        form.querySelector('.frota-confirmar').textContent = '';
        return (form.elements.km || form.elements.data)?.focus();
      }
      case 'excluir-veiculo': return confirmarExclusao('veiculo', deVeiculo(id));
      case 'excluir-lancamento': return confirmarExclusao('lancamento', deLancamento(id));
      case 'marcar-conferido': return marcarConferido(deLancamento(id));
      case 'novo-vencimento': return formVencimento();
      case 'lancar-financeiro': return formFinanceiro(deLancamento(id));
      case 'ver-historico': return carregarHistorico(el.closest('details')?.querySelector('[data-historico]'), id);
      case 'editar-vencimento': return formVencimento(deVencimento(id));
      case 'ver-vencimento': return detalhesVencimento(deVencimento(id));
      case 'concluir-vencimento': return formConcluir(deVencimento(id));
      case 'reabrir-vencimento': return formReabrirDoc(deVencimento(id));
      case 'excluir-vencimento': return confirmarExclusao('vencimento', deVencimento(id));
      case 'remover-anexo': return el.closest('form') && removerAnexo(el.closest('form'), id);
      case 'cancelar': {
        // Do formulário do plano, Cancelar volta para a lista de serviços do veículo.
        const volta = modal?.dataset.voltarPlano;
        return volta && !gravando && deVeiculo(volta) ? dialogoPlano(deVeiculo(volta)) : fecharModal();
      }
    }
  }

  function alterar(e) {
    const filtro = e.target.dataset.filtro;
    if (filtro) {
      if (!e.target.reportValidity()) return;
      if (filtro === 'agenda') filtroAgenda = e.target.value;
      else if (filtro === 'docs') filtroDocs = e.target.value;
      else if (filtro === 'relatorio') relatorio = e.target.value;
      else if (filtro === 'busca') buscaVeiculos = e.target.value;
      else if (filtro === 'statusVeiculos') statusVeiculos = e.target.value;
      else filtros[filtro] = e.target.value;
      limite = tamanhoPagina;
      renderizar();
      pagina.querySelector(`[data-filtro="${filtro}"]`).focus();
    } else if (modal && e.target.matches('[data-anexo-arquivo]')) {
      adicionarAnexos(e.target.closest('form'), e.target.files);
      e.target.value = '';
    } else if (modal && e.target.name === 'financeiro') {
      if (e.target.form.dataset.fentidade === 'concluir') ajustarConclusao(e.target.form); else ajustarFinanceiro(e.target.form);
    } else if (modal && e.target.name === 'fin_plano') {
      e.target.dataset.escolhido = '1';
    } else if (modal && e.target.form?.dataset.fentidade === 'vencimento') {
      if (e.target.name === 'tipo') ajustarVencimento(e.target.form);
    } else if (modal && e.target.form?.dataset.fentidade === 'concluir') {
      ajustarConclusao(e.target.form);
    } else if (modal && e.target.form && !['veiculo', 'plano'].includes(e.target.form.dataset.fentidade)) {
      const form = e.target.form, campoNome = e.target.name;
      if (campoNome === 'tipo') trocarTipo(form, e.target.value);
      if (['veiculo_id', 'tipo'].includes(campoNome)) preencherPorVeiculo(form);
      if (['veiculo_id', 'data', 'tipo'].includes(campoNome)) { atualizarDicas(form); proximasPrevistas(form); }
      if (campoNome === 'tipo' || campoNome === 'categoria') { sugerirPlano(form); ajustarMulta(form); }
      if (campoNome === 'data' && form.elements.fin_vencimento) sugerir(form.elements.fin_vencimento, e.target.value);
    }
  }

  function digitar(e) {
    const form = e.target.form;
    if (!modal || !form) return;
    const campoNome = e.target.name;
    delete e.target.dataset.auto;   // digitou: deixa de ser sugestão
    if (['veiculo', 'plano'].includes(form.dataset.fentidade)) return;
    if (trio.includes(campoNome)) calcularTrio(form, campoNome);
    if (campoNome === 'km' || campoNome === 'data') proximasPrevistas(form);
    if (['responsavel', 'forma_pagamento', 'referencia_documento'].includes(campoNome)) resumoMais(form);
    if (campoNome === 'categoria' || campoNome === 'descricao') { sugerirPlano(form); proximasPrevistas(form); }
    if (campoNome === 'categoria') ajustarMulta(form);
  }

  // Litros, preço e total: os dois últimos digitados definem o terceiro.
  const trio = ['litros', 'preco_litro', 'total'];
  function calcularTrio(form, editado) {
    const f = form.elements, dica = form.querySelector('[data-dica-trio]');
    if (!f.litros || !dica) return;
    let ordem = (form.dataset.ordemTrio || '').split(',').filter(Boolean);
    if (editado) {
      f[editado].classList.remove('frota-calculado');
      ordem = ordem.filter(n => n !== editado);
      if (f[editado].value.trim()) ordem.push(editado);
      form.dataset.ordemTrio = ordem.join(',');
    }
    dica.classList.remove('frota-dica--ajuste');
    const base = ordem.slice(-2);
    if (base.length < 2) { dica.textContent = 'Preencha dois valores e o terceiro é calculado.'; return; }
    const alvo = trio.find(n => !base.includes(n));
    let r = null;
    try {
      r = dados().completarAbastecimento({ litros: f.litros.value, preco_litro: f.preco_litro.value, total: f.total.value }, alvo);
    } catch {
      r = null;   // valor ainda incompleto
    }
    if (!r) {
      if (f[alvo].classList.contains('frota-calculado') || !f[alvo].value) f[alvo].value = '';
      dica.textContent = 'Confira os valores digitados.';
      return;
    }
    const texto = { litros: String(r.litros), preco_litro: r.preco_litro.toFixed(4).replace(/0{1,2}$/, ''), total: r.total.toFixed(2) };
    f[alvo].value = texto[alvo].replace('.', ',');
    f[alvo].classList.add('frota-calculado');
    const explica = { litros: 'Litros calculados: total ÷ preço.', preco_litro: 'Preço por litro calculado: total ÷ litros.', total: 'Total calculado: litros × preço.' };
    dica.textContent = r.ajustado ? `Não há valor exato para esse total; o lançamento fica com ${moeda.format(r.total)} (litros × preço).` : explica[alvo];
    dica.classList.toggle('frota-dica--ajuste', r.ajustado);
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
    const realizada = !veiculo && temPrevisao(r) ? realizadaPor(r) : null;
    if (!veiculo && r.tipo === 'abastecimento') {
      const c = analise().consumoPorAbastecimento(lancamentos).get(r.id);
      pares.push(['Consumo deste tanque', c ? `${formatarMedia(c.media)} · ${valorKm(c.km)} com ${litros(c.litros)}`
        : r.tanque_cheio ? 'Falta um tanque cheio anterior para comparar' : 'Calculado quando o tanque é completado']);
    }
    if (!veiculo && r.tipo === 'manutencao') {
      const origem = r.atende_previsao_id && deLancamento(r.atende_previsao_id);
      if (origem) pares.push(['Realiza a previsão de', `${origem.descricao} (lançada em ${dia(origem.data)})`]);
      if (temPrevisao(r)) {
        pares.push(['Situação da previsão', realizada ? `Realizada em ${dia(realizada.data)}: ${realizada.descricao}`
          : r.previsao_dispensada_em ? `Dispensada em ${dataCurta(r.previsao_dispensada_em)}${r.previsao_dispensada_motivo ? ': ' + r.previsao_dispensada_motivo : ''}`
          : 'Em aberto']);
      }
    }
    if (!veiculo) pares.push(['Condutor', r.condutor], ['Conferência', r.conferir_motivo], ['Contas a Pagar', situacaoTitulo(r)]);
    pares.push(['Observações', r.observacoes], ['Lançado por', autoria(r.criado_por_nome, r.criado_em, r.origem)],
      ['Última alteração', r.atualizado_por_nome && r.atualizado_em !== r.criado_em ? autoria(r.atualizado_por_nome, r.atualizado_em) : null]);
    const permissoes = dados().permissoes();
    const podeExcluir = permissoes.excluir && (!veiculo || (!lancamentos.some(l => l.veiculo_id === r.id) && !vencimentos.some(d => d.veiculo_id === r.id)));
    const acoesPrevisao = !veiculo && permissoes.editar && temPrevisao(r) && !realizada
      ? (r.previsao_dispensada_em ? botao('reabrir-previsao', 'Reabrir previsão', '', r.id)
        : (dados().baixaDisponivel() ? botao('dispensar-previsao', 'Dispensar previsão', '', r.id) : '') + botao('realizar-previsao', 'Registrar realização', '', r.id)) : '';
    const anexos = !veiculo ? r.anexos || [] : [];
    const acaoConferir = (!veiculo && r.conferir_motivo && permissoes.editar ? botao('marcar-conferido', 'Marcar como conferido', '', r.id) : '') +
      (!veiculo && !r.financeiro_id && permissoes.editar && dados().financeiroDisponivel() ? botao('lancar-financeiro', 'Lançar no Contas a Pagar', '', r.id) : '');
    dialogo(veiculo ? nome(r) : tipos[r.tipo], `<dl class="frota-detalhes">${pares.filter(([,val]) => val != null && val !== '').map(([rotulo, val]) =>
      `<div><dt>${esc(rotulo)}</dt><dd class="${['Valor', 'Preço por litro'].includes(rotulo) ? 'val-monetario' : ''}${rotulo === 'Conferência' ? ' frota-conferir-texto' : ''}">${esc(val)}</dd></div>`).join('')}</dl>
      ${anexos.length ? `<div class="frota-comprovantes"><span class="frota-rotulo">Comprovantes</span><div class="frota-anexos" data-miniaturas>Carregando ${anexos.length} foto${anexos.length > 1 ? 's' : ''}…</div></div>` : ''}
      ${blocoHistorico(r.id)}
      <div class="frota-rodape">
      ${podeExcluir ? botao('excluir-' + entidade, 'Excluir', 'frota-perigo', r.id) : ''}${acoesPrevisao}${acaoConferir}
      ${permissoes.editar ? botao('editar-' + entidade, 'Editar', 'btn-primary', r.id) : botao('cancelar', 'Fechar')}</div>`);
    if (anexos.length) miniaturas(modal.querySelector('[data-miniaturas]'), anexos);
  }

  // Miniaturas por link assinado (10 min): o R2 não é público.
  async function miniaturas(el, anexos, remover = false) {
    if (!el) return;
    const versao = sessao;
    try {
      const links = new Map((await dados().linksAnexos(anexos.map(a => a.chave))).map(f => [f.chave, f.url]));
      if (versao !== sessao || !el.isConnected) return;
      el.innerHTML = anexos.map((a, i) => {
        const url = links.get(a.chave);
        return `<figure class="frota-anexo">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener" title="Abrir em tamanho real"><img src="${esc(url)}" alt="Comprovante ${i + 1}" loading="lazy"></a>`
          : '<span class="frota-anexo-falta">Sem prévia</span>'}${remover ? botao('remover-anexo', '×', 'frota-anexo-remover', a.chave) : ''}</figure>`;
      }).join('');
    } catch (erro) {
      if (el.isConnected) el.textContent = erro.message || 'Não foi possível abrir os comprovantes.';
    }
  }

  async function marcarConferido(l) {
    if (!l || gravando) return;
    gravando = true;
    const versao = sessao;
    try {
      const salvo = await dados().marcarConferido(l);
      if (versao !== sessao) return;
      lancamentos = lancamentos.map(x => x.id === salvo.id ? salvo : x);
      fecharModal();
      renderizar('Lançamento marcado como conferido.');
    } catch (erro) {
      if (versao !== sessao) return;
      gravando = false;
      const aviso = modal?.querySelector('.frota-rodape');
      if (aviso) aviso.insertAdjacentHTML('beforebegin', `<p class="frota-erro" role="alert">${esc(erro.message || 'Falha ao marcar.')}</p>`);
    }
  }

  // Comprovantes no formulário: os que já existem (campo oculto) e as fotos novas, enviadas ao salvar.
  function blocoAnexos(anexos, rotulo = 'Comprovantes', apoio = 'fotos do cupom ou da nota, até 10') {
    return `<div class="frota-largo frota-comprovantes" data-comprovantes><span class="frota-rotulo">${esc(rotulo)} <small>${esc(apoio)}</small></span>
      <input type="hidden" name="anexos" value="${esc(JSON.stringify(anexos || []))}">
      <div class="frota-anexos" data-anexos-lista></div>
      <label class="btn frota-anexo-btn">${icone('mais')}Adicionar foto<input type="file" accept="image/*" multiple data-anexo-arquivo hidden></label></div>`;
  }
  const anexosForm = form => { try { return JSON.parse(form.elements.anexos?.value || '[]'); } catch { return []; } };
  function desenharAnexos(form) {
    const el = form.querySelector('[data-anexos-lista]');
    if (!el) return;
    const existentes = anexosForm(form), novos = form._anexosNovos || [];
    el.innerHTML = existentes.map(a => `<figure class="frota-anexo" data-chave="${esc(a.chave)}"><span class="frota-anexo-falta">Foto</span>${botao('remover-anexo', '×', 'frota-anexo-remover', a.chave)}</figure>`).join('') +
      novos.map(n => `<figure class="frota-anexo"><img src="${esc(n.dataUrl)}" alt="${esc(n.nome)}">${botao('remover-anexo', '×', 'frota-anexo-remover', n.id)}<figcaption>${n.enviado ? 'Enviada' : 'Nova'}</figcaption></figure>`).join('');
    const total = existentes.length + novos.length;
    form.querySelector('.frota-anexo-btn').hidden = total >= 10;
    if (existentes.length) miniaturasForm(form, existentes);
  }
  async function miniaturasForm(form, existentes) {
    try {
      const links = new Map((await dados().linksAnexos(existentes.map(a => a.chave))).map(f => [f.chave, f.url]));
      for (const fig of form.querySelectorAll('figure[data-chave]')) {
        const url = links.get(fig.dataset.chave);
        if (url && fig.querySelector('.frota-anexo-falta')) fig.querySelector('.frota-anexo-falta').outerHTML = `<img src="${esc(url)}" alt="Comprovante">`;
      }
    } catch { /* sem prévia: o comprovante continua salvo */ }
  }
  function comprimirFoto(arquivo) {
    return new Promise((resolve, reject) => {
      const leitor = new FileReader();
      leitor.onerror = () => reject(new Error('Não foi possível ler a foto.'));
      leitor.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Esse arquivo não é uma foto.'));
        img.onload = () => {
          const max = 1600, escalaFoto = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * escalaFoto); c.height = Math.round(img.height * escalaFoto);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.72));
        };
        img.src = leitor.result;
      };
      leitor.readAsDataURL(arquivo);
    });
  }
  async function adicionarAnexos(form, arquivos) {
    form._anexosNovos ||= [];
    const vagas = 10 - anexosForm(form).length - form._anexosNovos.length;
    for (const arquivo of [...arquivos].slice(0, Math.max(0, vagas))) {
      try {
        form._anexosNovos.push({ id: crypto.randomUUID(), nome: arquivo.name, dataUrl: await comprimirFoto(arquivo), enviado: null });
      } catch (erro) { form.querySelector('.frota-erro').textContent = erro.message; }
    }
    desenharAnexos(form);
  }
  function removerAnexo(form, id) {
    const existentes = anexosForm(form);
    if (existentes.some(a => a.chave === id)) form.elements.anexos.value = JSON.stringify(existentes.filter(a => a.chave !== id));
    form._anexosNovos = (form._anexosNovos || []).filter(n => n.id !== id);
    desenharAnexos(form);
  }
  async function prepararAnexos(form) {
    const novos = form._anexosNovos || [];
    for (const n of novos) if (!n.enviado) n.enviado = await dados().enviarAnexo(n.dataUrl, n.nome);
    return [...anexosForm(form), ...novos.map(n => n.enviado)];
  }

  function campo(rotulo, nomeCampo, valor, tipo = 'text', atributos = '', apoio = '') {
    const max = tipo === 'text' && !atributos.includes('maxlength') ? 'maxlength="200"' : '';
    return `<label>${rotulo}<input name="${nomeCampo}" type="${tipo}" value="${esc(valor)}" ${max} ${atributos}>${apoio}</label>`;
  }

  function selecao(rotulo, nomeCampo, opcoes, atributos = '') {
    return `<label>${rotulo}<select name="${nomeCampo}" ${atributos}>${opcoes}</select></label>`;
  }

  function area(rotulo, nomeCampo, valor, obrigatorio = false, maximo = 2000) {
    return `<label class="frota-largo">${rotulo}<textarea name="${nomeCampo}" rows="2" maxlength="${maximo}" ${obrigatorio ? 'required' : ''}>${esc(valor)}</textarea></label>`;
  }

  // Campo de valor com vírgula: no celular abre o teclado numérico com separador decimal.
  function campoDecimal(rotulo, nomeCampo, valor, obrigatorio = true) {
    return campo(rotulo, nomeCampo, decimalBR(valor), 'text',
      `inputmode="decimal" autocomplete="off" maxlength="20" pattern="[0-9.,]+" title="Use apenas números e vírgula" ${obrigatorio ? 'required' : ''}`);
  }

  const lista = (id, valores) => `<datalist id="${id}">${valores.map(v => `<option value="${esc(v)}"></option>`).join('')}</datalist>`;

  // Valores já usados na frota (os mais frequentes primeiro) seguidos das sugestões padrão.
  function sugestoes(campoNome, padrao, filtro = () => true) {
    const contagem = new Map();
    for (const l of lancamentos) {
      const valor = String(l[campoNome] || '').trim();
      if (valor && filtro(l)) contagem.set(valor, (contagem.get(valor) || 0) + 1);
    }
    const usados = [...contagem].sort((a, b) => b[1] - a[1]).map(([valor]) => valor);
    const vistos = new Set(usados.map(v => v.toLocaleLowerCase('pt-BR')));
    return [...usados, ...padrao.filter(v => !vistos.has(v.toLocaleLowerCase('pt-BR')))].slice(0, 40);
  }

  function formulario(titulo, entidade, original, campos, opcoes = {}) {
    const { excluir = false, rotulo = '', outro = false } = opcoes;
    if (!dados().permissoes()[excluir ? 'excluir' : 'editar']) return;
    dialogo(titulo, `<form data-fentidade="${entidade}" data-fid="${esc(original?.id)}" data-excluir="${excluir}" data-criacao="${original ? '' : crypto.randomUUID()}">
      <div class="frota-form">${campos}</div><div class="frota-confirmar" role="alert"></div><p class="frota-erro" role="alert"></p>
      <div class="frota-rodape">${botao('cancelar','Cancelar')}
      ${outro ? '<button type="submit" class="btn" value="outro">Salvar e lançar outro</button>' : ''}
      <button type="submit" class="btn ${excluir ? 'frota-perigo' : 'btn-primary'}" value="salvar">${esc(rotulo || (excluir ? 'Confirmar exclusão' : 'Salvar'))}</button></div></form>`);
  }

  const kmAttrs = 'min="0" max="2147483647" step="1" inputmode="numeric"';
  function formVeiculo(original) {
    const v = original || {};
    formulario(original ? 'Editar veículo' : 'Cadastrar veículo', 'veiculo', original,
      campo('Placa *', 'placa', v.placa, 'text', 'required maxlength="8" pattern="[A-Za-z]{3}-?[0-9][A-Za-z0-9][0-9]{2}" title="Informe uma placa no formato ABC1234 ou ABC1D23." placeholder="ABC1D23"') +
      campo('Modelo *', 'modelo', v.modelo, 'text', 'required') + campo('Marca', 'marca', v.marca) +
      campo('Ano', 'ano', v.ano, 'number', 'min="1886" max="2100" step="1"') + campo('Odômetro inicial (km) *', 'km_inicial', v.km_inicial ?? 0, 'number', 'required ' + kmAttrs) +
      campo('Responsável', 'responsavel', v.responsavel) + campo('Centro de custo', 'centro_custo', v.centro_custo) +
      selecao('Situação', 'ativo', opcao('true', 'Ativo', v.ativo ?? true) + opcao('false', 'Inativo', v.ativo ?? true)) +
      `<details class="frota-mais frota-largo"${original && [v.tipo, v.combustivel_padrao, v.tanque_litros, v.renavam, v.chassi, v.cor, v.tecnico_id].some(x => x != null && x !== '') ? ' open' : ''}>
        <summary>Ficha completa <small>tipo, combustível, tanque, RENAVAM, chassi, cor e técnico</small></summary><div class="frota-form">
        ${selecao('Tipo', 'tipo', opcao('', 'Não informado', v.tipo || '') + Object.entries(dados().tiposVeiculo).map(([k, r]) => opcao(k, r, v.tipo || '')).join(''))}
        ${campo('Combustível padrão', 'combustivel_padrao', v.combustivel_padrao, 'text', 'list="frota-combustiveis-veiculo" autocomplete="off"')}
        ${lista('frota-combustiveis-veiculo', ['Gasolina comum', 'Gasolina aditivada', 'Etanol', 'Flex', 'Diesel S10', 'Diesel S500', 'GNV'])}
        ${campoDecimal('Tanque (litros)', 'tanque_litros', v.tanque_litros, false)}
        ${campo('Cor', 'cor', v.cor, 'text', 'maxlength="60"')}
        ${campo('RENAVAM', 'renavam', v.renavam, 'text', 'inputmode="numeric" maxlength="11" pattern="[0-9]{9,11}" title="De 9 a 11 números"')}
        ${campo('Chassi', 'chassi', v.chassi, 'text', 'maxlength="17" style="text-transform:uppercase" title="17 letras e números"')}
        ${selecao('Técnico que usa (moviTec)', 'tecnico_id', opcao('', tecnicos.length ? 'Nenhum' : 'Lista de técnicos indisponível', v.tecnico_id ?? '') +
          tecnicos.filter(t => t.status !== 'inativo' || Number(t.id) === Number(v.tecnico_id)).map(t => opcao(t.id, t.nome, v.tecnico_id ?? '')).join(''))}
        <p class="frota-dica frota-largo">O técnico vê este veículo primeiro ao lançar abastecimento no moviTec. O tanque ajuda a conferir litros fora do esperado.</p>
        </div></details>` +
      area('Observações', 'observacoes', v.observacoes));
  }

  // Ficha do veículo: indicadores de todo o histórico, plano, documentos, multas e últimos lançamentos.
  function fichaVeiculo(v) {
    if (!v) return;
    const ind = analise().indicadoresVeiculo(v, lancamentos);
    const agendaV = analise().agenda([v], lancamentos, hoje());
    const plano = dados().planosDisponivel() ? analise().situacaoPlano(v, planos, lancamentos, hoje()) : null;
    const docsV = vencimentos.filter(d => d.veiculo_id === v.id && !d.concluido_em).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
    const multas = lancamentos.filter(l => l.veiculo_id === v.id && ehMultaL(l)).sort(recentes);
    const ultimos = lancamentos.filter(l => l.veiculo_id === v.id).sort(recentes).slice(0, 6);
    const p = dados().permissoes();
    const proxima = agendaV[0];
    const kpi = (rotulo, valor, apoio = '', alerta = false) => `<div class="frota-ficha-kpi${alerta ? ' frota-ficha-kpi--alerta' : ''}"><span>${rotulo}</span><strong>${valor}</strong>${apoio ? `<small>${apoio}</small>` : ''}</div>`;
    const pares = [['Tipo', dados().tiposVeiculo[v.tipo]], ['Marca', v.marca], ['Modelo', v.modelo], ['Ano', v.ano], ['Cor', v.cor],
      ['Combustível padrão', v.combustivel_padrao], ['Tanque', v.tanque_litros ? litros(v.tanque_litros) : null], ['RENAVAM', v.renavam], ['Chassi', v.chassi],
      ['Centro de custo', v.centro_custo], ['Responsável', v.responsavel], ['Técnico (moviTec)', nomeTecnico(v.tecnico_id)],
      ['Odômetro inicial', valorKm(v.km_inicial)], ['Observações', v.observacoes], ['Cadastrado por', autoria(v.criado_por_nome, v.criado_em)]];
    const pontos = multas.reduce((s, l) => s + Number(l.multa_pontos || 0), 0);
    const podeExcluir = p.excluir && !lancamentos.some(l => l.veiculo_id === v.id) && !vencimentos.some(d => d.veiculo_id === v.id);
    dialogo(nome(v), `<div class="frota-ficha">
      <div class="frota-ficha-topo"><span class="frota-veiculo-placa">${esc(v.placa)}</span>${situacaoVeiculo(v)}
        <span class="frota-ficha-sub">${esc([dados().tiposVeiculo[v.tipo], v.marca, v.modelo, v.ano].filter(Boolean).join(' · '))}</span></div>
      <div class="frota-ficha-kpis">
        ${kpi('Odômetro', esc(valorKm(ind.kmAtual)), ind.km ? esc(valorKm(ind.km)) + ' rodados' : '')}
        ${kpi('Custo total', dinheiro(ind.total), ind.custoKm != null ? `${dinheiro(ind.custoKm)} por km` : `${ind.quantidade} lançamentos`)}
        ${kpi('Consumo médio', esc(consumoTexto(ind.consumo)), ind.litros ? esc(litros(ind.litros)) + ' abastecidos' : '')}
        ${kpi('Próxima manutenção', proxima ? esc(proxima.descricao) : '—', proxima ? esc([dia(proxima.proxima_data), proxima.proximo_km == null ? '' : valorKm(proxima.proximo_km)].filter(Boolean).join(' ou ')) : 'Nada programado', proxima?.ordem === 0)}
      </div>
      <section class="frota-ficha-secao"><h4>Dados do veículo</h4><dl class="frota-detalhes">${pares.filter(([, val]) => val != null && val !== '').map(([r, val]) =>
        `<div><dt>${esc(r)}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl></section>
      ${plano ? `<section class="frota-ficha-secao"><h4>Plano de manutenção ${p.editar ? botao('plano-veiculo', 'Gerenciar plano', 'frota-link', v.id) : ''}</h4>${cartasPlano(plano)}</section>` : ''}
      ${dados().documentosDisponivel() ? `<section class="frota-ficha-secao"><h4>Documentos em aberto</h4>${docsV.length ? cartasDocs(docsV) : vazio('Nenhum documento em aberto.')}</section>` : ''}
      <section class="frota-ficha-secao"><h4>Multas ${multas.length ? `<small>${plural(multas.length, 'multa', 'multas')} · ${plural(pontos, 'ponto', 'pontos')}</small>` : ''}</h4>
        ${multas.length ? tabela(['Data', 'Auto', 'Condutor', 'Pontos', 'Valor', 'Situação'], multas.slice(0, 8).map(l => `<tr><td>${esc(dia(l.data))}</td>
          <td>${esc(l.multa_auto || '—')}</td><td>${esc(l.condutor || '—')}</td><td>${esc(l.multa_pontos ?? '—')}</td><td>${dinheiro(l.valor)}</td>
          <td>${esc(dados().situacoesMulta[l.multa_situacao] || '—')}${l.multa_vencimento ? `<small> · vence ${esc(dia(l.multa_vencimento))}</small>` : ''}</td></tr>`).join('')) : vazio('Nenhuma multa registrada.')}</section>
      <section class="frota-ficha-secao"><h4>Últimos lançamentos ${botao('historico-veiculo', 'Ver todos', 'frota-link', v.id)}</h4>
        ${ultimos.length ? tabela(['Data', 'Tipo', 'Detalhe', 'Valor', ''], ultimos.map(l => `<tr><td>${esc(dia(l.data))}</td>
          <td><span class="frota-tipo frota-tipo--${l.tipo}">${esc(tipos[l.tipo])}</span></td>
          <td>${esc(l.tipo === 'abastecimento' ? [l.combustivel, litros(l.litros)].join(' · ') : l.descricao)}</td><td class="frota-num">${dinheiro(l.valor)}</td>
          <td>${linhaAcao('ver-lancamento', 'Detalhes', l.id)}</td></tr>`).join('')) : vazio('Nenhum lançamento ainda.')}</section>
      ${blocoHistorico(v.id)}
      </div>
      <div class="frota-rodape">${podeExcluir ? botao('excluir-veiculo', 'Excluir', 'frota-perigo', v.id) : ''}
        ${botao('pdf-veiculo', 'Relatório PDF', '', v.id)}
        ${p.editar ? botao('editar-veiculo', 'Editar', 'btn-primary', v.id) : botao('cancelar', 'Fechar')}</div>`);
    modal.classList.add('frota-dialogo--largo');
  }

  function dialogoPlano(v) {
    if (!v) return;
    const lista = analise().situacaoPlano(v, planos, lancamentos, hoje());
    const ja = new Set(lista.map(s => s.plano.servico.toLocaleLowerCase('pt-BR')));
    const faltam = analise().planoPadrao(v.tipo).filter(x => !ja.has(x.servico.toLocaleLowerCase('pt-BR')));
    const p = dados().permissoes();
    dialogo('Plano de manutenção · ' + v.placa, `<p class="frota-nota">Serviços com intervalo em km, em dias ou os dois. Ao registrar a manutenção de um serviço do plano,
      a próxima já fica programada na agenda, no contador do menu e no aviso diário.</p>${cartasPlano(lista, true)}
      <div class="frota-rodape">${botao('voltar-ficha', 'Voltar à ficha', '', v.id)}
        ${p.editar && faltam.length ? botao('sugerir-plano', `Sugerir plano padrão (${faltam.length})`, '', v.id) : ''}
        ${p.editar ? botao('novo-plano', 'Adicionar serviço', 'btn-primary', v.id, 'mais') : ''}</div>`);
    modal.classList.add('frota-dialogo--largo');
  }

  function formPlano(original, veiculoId) {
    const pl = original || { veiculo_id: veiculoId, ativo: true };
    const v = deVeiculo(pl.veiculo_id);
    if (!v) return;
    formulario(original ? 'Editar serviço do plano' : 'Adicionar serviço ao plano', 'plano', original,
      `<input type="hidden" name="veiculo_id" value="${esc(v.id)}"><p class="frota-largo frota-dica">${esc(nome(v))}</p>` +
      campo('Serviço *', 'servico', pl.servico, 'text', 'required list="frota-servicos" autocomplete="off" placeholder="Ex.: Troca de óleo"') +
      lista('frota-servicos', sugestoes('categoria', ['Troca de óleo', 'Revisão', 'Alinhamento e balanceamento', 'Pneus', 'Freios', 'Bateria', 'Kit relação', 'Filtro de ar'], x => x.tipo === 'manutencao')) +
      campo('Categoria', 'categoria', pl.categoria, 'text', 'list="frota-servicos" autocomplete="off"', '<small class="frota-dica">Use a mesma categoria dos lançamentos para o sistema reconhecer o serviço.</small>') +
      campo('A cada (km)', 'intervalo_km', pl.intervalo_km, 'number', 'min="1" max="1000000" step="1" inputmode="numeric"') +
      campo('A cada (dias)', 'intervalo_dias', pl.intervalo_dias, 'number', 'min="1" max="3650" step="1" inputmode="numeric"') +
      selecao('Situação', 'ativo', opcao('true', 'Ativo', pl.ativo ?? true) + opcao('false', 'Inativo', pl.ativo ?? true)) +
      area('Observações', 'observacoes', pl.observacoes));
    if (modal) modal.dataset.voltarPlano = v.id;
  }

  async function sugerirPlanoPadrao(v) {
    if (!v || gravando) return;
    const ja = new Set(planos.filter(x => x.veiculo_id === v.id).map(x => x.servico.toLocaleLowerCase('pt-BR')));
    const faltam = analise().planoPadrao(v.tipo).filter(x => !ja.has(x.servico.toLocaleLowerCase('pt-BR')));
    gravando = true;
    const versao = sessao;
    try {
      for (const item of faltam) {
        const salvo = await dados().salvarPlano({ ...item, veiculo_id: v.id }, null, crypto.randomUUID());
        if (versao !== sessao) return;
        planos = [...planos.filter(x => x.id !== salvo.id), salvo];
      }
      gravando = false;
      // renderizar refaz a página (e a janela aberta): a lista do plano abre depois.
      renderizar(`${plural(faltam.length, 'serviço adicionado', 'serviços adicionados')} ao plano do ${v.placa}.`);
      dialogoPlano(v);
    } catch (erro) {
      if (versao !== sessao) return;
      gravando = false;
      renderizar();
      dialogoPlano(v);
      modal.querySelector('.frota-rodape').insertAdjacentHTML('beforebegin', `<p class="frota-erro" role="alert">${esc(erro.message)}</p>`);
    }
  }

  // ---- PDF ----
  function pdf(gerar) {
    try { gerar(); } catch (erro) {
      const alvo = modal?.querySelector('.frota-rodape');
      if (alvo) alvo.insertAdjacentHTML('beforebegin', `<p class="frota-erro" role="alert">${esc(erro.message)}</p>`);
      else renderizar(erro.message || 'Não foi possível gerar o PDF.');
    }
  }
  const txtMoeda = valor => moeda.format(Number(valor) || 0);
  function pdfVeiculo(v) {
    if (!v) return;
    const ind = analise().indicadoresVeiculo(v, lancamentos);
    const proxima = analise().agenda([v], lancamentos, hoje())[0];
    const plano = dados().planosDisponivel() ? analise().situacaoPlano(v, planos, lancamentos, hoje()) : [];
    const docsV = vencimentos.filter(d => d.veiculo_id === v.id && !d.concluido_em).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
    const multas = lancamentos.filter(l => l.veiculo_id === v.id && ehMultaL(l)).sort(recentes);
    const ultimos = lancamentos.filter(l => l.veiculo_id === v.id).sort(recentes).slice(0, 20);
    window.FrotaPDF.gerar({
      titulo: nome(v), subtitulo: [dados().tiposVeiculo[v.tipo], v.marca, v.ano, v.centro_custo, v.ativo ? 'Ativo' : 'Inativo'].filter(Boolean).join(' · '),
      kpis: [['Odômetro', valorKm(ind.kmAtual), ind.km ? valorKm(ind.km) + ' rodados' : ''],
        ['Custo total', txtMoeda(ind.total), ind.custoKm != null ? txtMoeda(ind.custoKm) + ' por km' : ''],
        ['Consumo médio', consumoTexto(ind.consumo), ind.litros ? litros(ind.litros) + ' abastecidos' : ''],
        ['Próxima manutenção', proxima ? proxima.descricao : 'Nada programado', proxima ? [dia(proxima.proxima_data), proxima.proximo_km == null ? '' : valorKm(proxima.proximo_km)].filter(Boolean).join(' ou ') : '']],
      secoes: [
        { titulo: 'Dados do veículo', pares: [['Placa', v.placa], ['Modelo', v.modelo], ['Marca', v.marca], ['Ano', v.ano], ['Tipo', dados().tiposVeiculo[v.tipo]], ['Cor', v.cor],
          ['Combustível padrão', v.combustivel_padrao], ['Tanque', v.tanque_litros ? litros(v.tanque_litros) : null], ['RENAVAM', v.renavam], ['Chassi', v.chassi],
          ['Centro de custo', v.centro_custo], ['Responsável', v.responsavel], ['Técnico (moviTec)', nomeTecnico(v.tecnico_id)], ['Odômetro inicial', valorKm(v.km_inicial)]] },
        { titulo: 'Custos (todo o histórico)', pares: [['Abastecimentos', txtMoeda(ind.abastecimento)], ['Manutenções', txtMoeda(ind.manutencao)],
          ['Despesas', txtMoeda(ind.despesa)], ['Total', txtMoeda(ind.total)], ['Lançamentos', String(ind.quantidade)], ['Custo por km', ind.custoKm != null ? txtMoeda(ind.custoKm) : '—']] },
        plano.length ? { titulo: 'Plano de manutenção', tabela: { cab: ['Serviço', 'Intervalo', 'Último', 'Próximo', 'Situação'], larguras: [3, 3, 3, 3, 2],
          linhas: plano.map(s => { const t = textoPlano(s); return [s.plano.servico, t.intervalo, s.ultimo ? t.ultimo.replace('Último: ', '') : '—', t.proximo || '—', situacoesPlano[s.ordem]]; }) } } : null,
        docsV.length ? { titulo: 'Documentos em aberto', tabela: { cab: ['Documento', 'Vencimento', 'Situação', 'Valor'], larguras: [4, 2, 3, 2], alinhar: [, , , 'direita'],
          linhas: docsV.map(d => [rotuloDoc(d), dia(d.vencimento), situacoesDoc[situacaoDoc(d)] + ' · ' + prazoDoc(d), d.valor == null ? '—' : txtMoeda(d.valor)]) } } : null,
        multas.length ? { titulo: 'Multas', tabela: { cab: ['Data', 'Auto', 'Condutor', 'Pontos', 'Situação', 'Valor'], larguras: [2, 2.4, 3, 1.4, 2.4, 2], alinhar: [, , , , , 'direita'],
          linhas: multas.map(l => [dia(l.data), l.multa_auto || '—', l.condutor || '—', l.multa_pontos ?? '—', dados().situacoesMulta[l.multa_situacao] || '—', txtMoeda(l.valor)]) } } : null,
        { titulo: 'Últimos lançamentos', vazio: 'Nenhum lançamento ainda.', tabela: { cab: ['Data', 'Tipo', 'Detalhe', 'Odômetro', 'Valor'], larguras: [2, 2.2, 5, 2.2, 2.2], alinhar: [, , , 'direita', 'direita'],
          linhas: ultimos.map(l => [dia(l.data), tipos[l.tipo], l.tipo === 'abastecimento' ? [l.combustivel, litros(l.litros)].join(' · ') : l.descricao, l.km == null ? '—' : valorKm(l.km), txtMoeda(l.valor)]) } }
      ],
      arquivo: `frota-${v.placa}-${hoje()}.pdf`
    });
  }
  function pdfFrota() {
    const lista = listaPeriodo();
    const escopo = emEscopo();
    const r = dados().resumir(lista);
    const consumos = analise().consumo(lancamentos, filtros.inicio, filtros.fim);
    const geral = analise().consumoGeral(analise().consumo(lancamentos.filter(l => !filtros.veiculo || l.veiculo_id === filtros.veiculo), filtros.inicio, filtros.fim));
    const porV = analise().porVeiculo(escopo, lista, consumos);
    const meses = [...analise().agrupar(lista, l => l.data.slice(0, 7))].sort(([a], [b]) => b.localeCompare(a));
    const atencao = analise().agenda(escopo, lancamentos, hoje()).filter(l => l.ordem < 2);
    const docsAt = vencimentos.filter(d => docAtivo(d) && (!filtros.veiculo || d.veiculo_id === filtros.veiculo) && ['vencido', 'proximo'].includes(situacaoDoc(d)))
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
    const pontosDe = g => g.reduce((s, l) => s + Number(l.multa_pontos || 0), 0);
    const multas = [...analise().agrupar(lista.filter(ehMultaL), l => l.condutor || 'Sem condutor informado')]
      .sort(([, a], [, b]) => pontosDe(b) - pontosDe(a) || dados().resumir(b).total - dados().resumir(a).total);
    const periodo = filtros.inicio || filtros.fim ? `Período: ${dia(filtros.inicio) || 'início'} a ${dia(filtros.fim) || 'hoje'}` : 'Todo o histórico';
    const total = porV.reduce((s, x) => s + x.total, 0);
    const linhaTotal = ['Total', String(lista.length), txtMoeda(r.abastecimento), txtMoeda(r.manutencao), txtMoeda(r.despesa), txtMoeda(total), '', '', ''];
    linhaTotal.negrito = true;
    window.FrotaPDF.gerar({
      titulo: 'Relatório da frota', subtitulo: [periodo, filtros.veiculo ? 'Veículo: ' + nome(deVeiculo(filtros.veiculo)) : `${escopo.filter(v => v.ativo).length} veículos ativos`].join(' · '),
      kpis: [['Custo no período', txtMoeda(r.total), `${lista.length} lançamentos`], ['Combustível', litros(r.litros), r.litros ? txtMoeda(r.abastecimento / r.litros) + ' por litro' : ''],
        ['Consumo médio', geral ? formatarMedia(geral.media, geral.aproximado) : '—', ''], ['Pendências', String(atencao.length + docsAt.length),
          `${atencao.filter(l => l.ordem === 0).length + docsAt.filter(d => situacaoDoc(d) === 'vencido').length} vencidas`]],
      secoes: [
        { titulo: 'Custos por veículo', vazio: 'Nenhum veículo nesta seleção.', tabela: { cab: ['Veículo', 'Lanç.', 'Combustível', 'Manutenção', 'Despesas', 'Total', 'Km', 'R$/km', 'km/L'],
          larguras: [4, 1.2, 2.4, 2.4, 2.2, 2.4, 1.8, 1.6, 1.6], alinhar: [, 'direita', 'direita', 'direita', 'direita', 'direita', 'direita', 'direita', 'direita'],
          linhas: [...porV.map(x => [nome(x.veiculo), String(x.quantidade), txtMoeda(x.abastecimento), txtMoeda(x.manutencao), txtMoeda(x.despesa), txtMoeda(x.total),
            x.km ? numero.format(x.km) : '—', x.km ? txtMoeda(x.total / x.km) : '—', x.consumo ? consumoTexto(x.consumo).replace(' km/L', '') : '—']), linhaTotal] } },
        meses.length ? { titulo: 'Custos por mês', tabela: { cab: ['Mês', 'Lançamentos', 'Combustível', 'Manutenção', 'Despesas', 'Total'], alinhar: [, 'direita', 'direita', 'direita', 'direita', 'direita'],
          linhas: meses.map(([m, g]) => { const x = dados().resumir(g); return [formatarMes(m), String(g.length), txtMoeda(x.abastecimento), txtMoeda(x.manutencao), txtMoeda(x.despesa), txtMoeda(x.total)]; }) } } : null,
        { titulo: 'Manutenções que pedem atenção', vazio: 'Nenhuma manutenção vencida ou próxima.', tabela: { cab: ['Veículo', 'Serviço', 'Situação', 'Prazo'], larguras: [3, 4, 2, 3],
          linhas: atencao.map(l => [nome(l.veiculo), l.descricao, situacoes[l.ordem], [dia(l.proxima_data), l.proximo_km == null ? '' : valorKm(l.proximo_km)].filter(Boolean).join(' ou ')]) } },
        dados().documentosDisponivel() ? { titulo: 'Documentos a vencer', vazio: 'Nenhum documento vencido ou a vencer.', tabela: { cab: ['Documento', 'Veículo / condutor', 'Vencimento', 'Situação'], larguras: [3, 4, 2, 3],
          linhas: docsAt.map(d => [rotuloDoc(d), alvoDoc(d), dia(d.vencimento), situacoesDoc[situacaoDoc(d)] + ' · ' + prazoDoc(d)]) } } : null,
        multas.length ? { titulo: 'Multas por condutor', tabela: { cab: ['Condutor', 'Multas', 'Pontos', 'Total'], larguras: [5, 2, 2, 3], alinhar: [, 'direita', 'direita', 'direita'],
          linhas: multas.map(([c, g]) => [c, String(g.length), String(pontosDe(g)), txtMoeda(dados().resumir(g).total)]) } } : null
      ],
      arquivo: `frota-relatorio-${hoje()}.pdf`
    });
  }

  function campoKm(l, obrigatorio) {
    return campo(`Odômetro (km)${obrigatorio ? ' *' : ''}`, 'km', l.km, 'number', (obrigatorio ? 'required ' : '') + kmAttrs,
      '<small class="frota-dica" data-dica-km></small>');
  }

  const iconeTipo = { abastecimento: 'combustivel', manutencao: 'manutencao', despesa: 'custo' };
  function chipsTipo(atual, bloqueado) {
    return `<fieldset class="frota-chips frota-largo"${bloqueado ? ' disabled' : ''}><legend>Tipo de lançamento</legend>
      ${Object.entries(tipos).map(([k, rotulo]) => `<label class="frota-chip"><input type="radio" name="tipo" value="${k}"${k === atual ? ' checked' : ''}>
        ${icone(iconeTipo[k])}<span>${rotulo}</span></label>`).join('')}</fieldset>`;
  }

  function camposTipo(tipo, l, novo) {
    if (tipo === 'abastecimento') {
      const tanque = l.tanque_cheio == null ? (novo ? 'true' : '') : String(l.tanque_cheio);
      return campoKm(l, true) +
        campo('Combustível *', 'combustivel', l.combustivel, 'text', 'required list="frota-combustiveis" autocomplete="off"') +
        lista('frota-combustiveis', sugestoes('combustivel', ['Gasolina comum', 'Gasolina aditivada', 'Etanol', 'Diesel S10', 'Diesel S500', 'GNV'])) +
        `<div class="frota-trio frota-largo">${campoDecimal('Litros *', 'litros', l.litros)}${campoDecimal('R$ por litro *', 'preco_litro', l.preco_litro)}
          ${campoDecimal('Total pago (R$) *', 'total', l.valor)}
          <p class="frota-dica frota-largo" data-dica-trio aria-live="polite">Preencha dois valores e o terceiro é calculado.</p></div>` +
        `<fieldset class="frota-chips frota-chips--tanque"><legend>Completou o tanque?</legend>
          <label class="frota-chip"><input type="radio" name="tanque_cheio" value="true"${tanque === 'true' ? ' checked' : ''}><span>Sim, tanque cheio</span></label>
          <label class="frota-chip"><input type="radio" name="tanque_cheio" value="false"${tanque === 'false' ? ' checked' : ''}><span>Não, parcial</span></label>
          <small class="frota-dica">Com o tanque cheio o sistema calcula o km/L.</small></fieldset>` +
        campo('Posto', 'fornecedor', l.fornecedor, 'text', 'list="frota-postos" autocomplete="off"') +
        lista('frota-postos', sugestoes('fornecedor', [], x => x.tipo === 'abastecimento'));
    }
    const manutencao = tipo === 'manutencao';
    const padrao = manutencao ? ['Preventiva', 'Corretiva', 'Revisão', 'Troca de óleo', 'Pneus', 'Freios', 'Bateria', 'Alinhamento e balanceamento']
      : ['Pedágio', 'Estacionamento', 'Seguro', 'IPVA', 'Licenciamento', 'Multa', 'Lavagem', 'Documentação'];
    return area(manutencao ? 'Serviço realizado *' : 'Descrição da despesa *', 'descricao', l.descricao, true) +
      campoDecimal('Valor (R$) *', 'valor', l.valor) +
      campo('Categoria', 'categoria', l.categoria, 'text', 'list="frota-categorias" autocomplete="off"') +
      lista('frota-categorias', sugestoes('categoria', padrao, x => x.tipo === tipo)) +
      campo(manutencao ? 'Oficina / fornecedor' : 'Fornecedor', 'fornecedor', l.fornecedor, 'text', 'list="frota-fornecedores" autocomplete="off"') +
      lista('frota-fornecedores', sugestoes('fornecedor', [], x => x.tipo !== 'abastecimento')) +
      campoKm(l, false) +
      (manutencao ? campo('Próxima manutenção (data)', 'proxima_data', l.proxima_data, 'date') +
        campo('Próxima manutenção (km)', 'proximo_km', l.proximo_km, 'number', kmAttrs) +
        '<p class="frota-dica frota-largo" data-dica-plano aria-live="polite"></p>' : '') +
      (tipo === 'despesa' ? `<div class="frota-form frota-largo frota-bloco-multa" data-bloco-multa hidden>
        <p class="frota-rotulo frota-largo">Dados da multa</p>
        ${campo('Condutor (quem dirigia)', 'condutor', l.condutor, 'text', 'list="frota-condutores" autocomplete="off" data-condutor-multa disabled')}
        ${campo('Auto de infração', 'multa_auto', l.multa_auto, 'text', 'maxlength="60" disabled')}
        ${campo('Pontos na CNH', 'multa_pontos', l.multa_pontos, 'number', 'min="0" max="99" step="1" inputmode="numeric" disabled')}
        ${campo('Vencimento da multa', 'multa_vencimento', l.multa_vencimento, 'date', 'disabled')}
        ${selecao('Situação', 'multa_situacao', opcao('', 'Não informada', l.multa_situacao || '') + Object.entries(dados().situacoesMulta).map(([k, r]) => opcao(k, r, l.multa_situacao || '')).join(''), 'disabled')}
        </div>` : '');
  }

  function formLancamento(original, opcoes = {}) {
    const previsao = opcoes.previsao || null;
    const l = original || (previsao ? { veiculo_id: previsao.veiculo_id, descricao: previsao.descricao,
      categoria: previsao.categoria, fornecedor: previsao.fornecedor } : {});
    const selecionaveis = previsao ? veiculos.filter(v => v.id === previsao.veiculo_id) : veiculos.filter(v => v.ativo || v.id === l.veiculo_id);
    if (!selecionaveis.length) return;
    const tipo = l.tipo || (previsao ? 'manutencao' : opcoes.tipo) || filtros.tipo || 'abastecimento';
    const atual = l.veiculo_id || (selecionaveis.some(v => v.id === filtros.veiculo) && filtros.veiculo) ||
      (selecionaveis.length === 1 ? selecionaveis[0].id : '');
    let topo = '';
    if (previsao) {
      const prazo = [dia(previsao.proxima_data), previsao.proximo_km == null ? '' : valorKm(previsao.proximo_km)].filter(Boolean).join(' ou ');
      topo = `<div class="frota-banner frota-largo">Realização de <strong>${esc(previsao.descricao)}</strong>, prevista para ${esc(prazo)}.
        ${dados().baixaDisponivel() ? 'Ao salvar, a previsão sai da agenda e a próxima já fica programada.'
          : 'Mantenha a mesma descrição: ao salvar, esta manutenção toma o lugar da previsão na agenda e a próxima já fica programada.'}</div>
        <input type="hidden" name="tipo" value="manutencao"><input type="hidden" name="atende_previsao_id" value="${esc(previsao.id)}">`;
    } else if (original?.atende_previsao_id) {
      topo = `<input type="hidden" name="atende_previsao_id" value="${esc(original.atende_previsao_id)}">`;
    }
    const extras = [l.responsavel, l.forma_pagamento, l.referencia_documento, l.observacoes, l.condutor].some(Boolean) || (l.anexos || []).length > 0;
    const pessoas = sugestoes('responsavel', [...new Set(veiculos.map(v => v.responsavel).filter(Boolean))]);
    formulario(original ? 'Editar lançamento' : previsao ? 'Registrar realização' : 'Registrar lançamento', 'lancamento', original,
      topo + (previsao ? '' : chipsTipo(tipo, !!original)) +
      selecao('Veículo *', 'veiculo_id', (selecionaveis.length > 1 ? opcao('', 'Selecione o veículo', atual) : '') + opcoesVeiculos(selecionaveis, atual), 'required') +
      campo('Data *', 'data', l.data || opcoes.data || hoje(), 'date', 'required') +
      `<div class="frota-especificos">${camposTipo(tipo, l, !original)}</div>` +
      (original?.financeiro_id ? `<div class="frota-banner frota-largo">No Contas a Pagar: <strong>${esc(situacaoTitulo(original))}</strong>.
        ${dados().tituloFinanceiro(original.financeiro_id)?.aberto ? 'Valor, fornecedor e descrição do título acompanham esta edição.' : 'Mudanças de valor depois da baixa são feitas no financeiro.'}</div>`
        : blocoFinanceiro({ tipo, categoria: l.categoria, descricao: l.descricao }, l.data || opcoes.data || hoje(), !original && preferenciaFinanceiro())) +
      `<details class="frota-mais frota-largo"${original && extras ? ' open' : ''}><summary>Mais informações <small data-resumo-mais></small></summary>
        <div class="frota-form">
        ${campo('Responsável', 'responsavel', l.responsavel, 'text', 'list="frota-pessoas" autocomplete="off"')}${lista('frota-pessoas', pessoas)}
        ${campo('Condutor', 'condutor', l.condutor, 'text', 'list="frota-condutores" autocomplete="off" data-condutor-geral')}
        ${lista('frota-condutores', [...new Set([...lancamentos.map(x => x.condutor), ...tecnicos.map(t => t.nome), ...veiculos.map(v => v.responsavel)].filter(Boolean))].slice(0, 60))}
        ${campo('Forma de pagamento', 'forma_pagamento', l.forma_pagamento, 'text', 'list="frota-pagamentos" autocomplete="off"')}
        ${lista('frota-pagamentos', sugestoes('forma_pagamento', ['Pix', 'Cartão de crédito', 'Cartão de débito', 'Cartão combustível', 'Boleto', 'Dinheiro']))}
        ${campo('Referência do comprovante', 'referencia_documento', l.referencia_documento, 'text', 'placeholder="Nº do cupom ou da nota"')}
        ${area('Observações', 'observacoes', l.observacoes)}${blocoAnexos(l.anexos)}</div></details>`,
      { outro: !original && !previsao });
    const form = modal?.querySelector('form');
    if (!form) return;
    if (previsao) {
      const dias = previsao.proxima_data ? diasEntre(previsao.data, previsao.proxima_data) : 0;
      const intervaloKm = previsao.proximo_km != null && previsao.km != null ? previsao.proximo_km - previsao.km : 0;
      if (dias > 0) form.dataset.intervaloDias = dias;
      if (intervaloKm > 0) form.dataset.intervaloKm = intervaloKm;
    }
    if (original?.tipo === 'abastecimento') {
      form.dataset.ordemTrio = 'litros,preco_litro';
      form.elements.total.classList.add('frota-calculado');
    }
    preencherPorVeiculo(form);
    atualizarDicas(form);
    proximasPrevistas(form);
    resumoMais(form);
    desenharAnexos(form);
    if (form.elements.fin_vencimento) form.elements.fin_vencimento.dataset.auto = '1';
    ajustarFinanceiro(form);
    ajustarMulta(form);
  }

  // Lança no Contas a Pagar um lançamento que já existe (ex.: abastecimento do moviTec).
  function formFinanceiro(l) {
    if (!l || l.financeiro_id || !dados().financeiroDisponivel()) return;
    formulario('Lançar no Contas a Pagar', 'financeiro', l,
      `<p class="frota-largo">${esc(tipos[l.tipo])} de <strong>${esc(dia(l.data))}</strong> · ${esc(deVeiculo(l.veiculo_id) ? nome(deVeiculo(l.veiculo_id)) : '—')} ·
        <strong>${esc(moeda.format(l.valor))}</strong>${l.fornecedor ? ' · ' + esc(l.fornecedor) : ''}. O título entra como "A Pagar"; a baixa é feita no Contas a Pagar.</p>` +
      campo('Vencimento do título *', 'fin_vencimento', l.data, 'date', 'required') +
      selecao('Plano de contas *', 'fin_plano', opcoesPlano(dados().planoSugerido(l)), 'required'), { rotulo: 'Lançar no Contas a Pagar' });
  }

  // Sugestão: só ocupa campo vazio ou outra sugestão; o que a pessoa digitou fica.
  function sugerir(el, valor) {
    if (!el || (el.value && el.dataset.auto !== '1')) return;
    el.value = valor ?? '';
    if (valor) el.dataset.auto = '1'; else delete el.dataset.auto;
  }

  // Em lançamento novo, repete do mesmo veículo o combustível, o posto, a forma de pagamento e o responsável.
  function preencherPorVeiculo(form) {
    const f = form.elements, v = deVeiculo(f.veiculo_id?.value);
    if (!v || form.dataset.fid) return;
    const tipo = f.tipo?.value;
    const recentes = lancamentos.filter(l => l.veiculo_id === v.id)
      .sort((a, b) => b.data.localeCompare(a.data) || String(b.criado_em || '').localeCompare(String(a.criado_em || '')));
    const doTipo = recentes.find(l => l.tipo === tipo);
    const abastecimento = recentes.find(l => l.tipo === 'abastecimento');
    sugerir(f.combustivel, abastecimento?.combustivel);
    if (tipo === 'abastecimento') sugerir(f.fornecedor, abastecimento?.fornecedor);
    sugerir(f.forma_pagamento, doTipo?.forma_pagamento);
    sugerir(f.responsavel, v.responsavel || doTipo?.responsavel);
    if (f.preco_litro) f.preco_litro.placeholder = abastecimento?.preco_litro ? 'Último: ' + decimalBR(abastecimento.preco_litro) : '';
    resumoMais(form);
  }

  function atualizarDicas(form) {
    const f = form.elements, alvo = form.querySelector('[data-dica-km]');
    if (!alvo) return;
    const v = deVeiculo(f.veiculo_id?.value);
    if (!v) { alvo.textContent = ''; return; }
    const u = analise().ultimaLeitura(v, lancamentos, f.data?.value, form.dataset.fid || undefined);
    alvo.textContent = u.inicial ? `Sem leitura anterior. Cadastro: ${valorKm(u.km)}.` : `Última leitura: ${valorKm(u.km)} em ${dia(u.data)}.`;
  }

  // Na realização de uma previsão, a próxima repete o mesmo intervalo (dias e km) a partir de agora.
  // Sem previsão em realização, usa o intervalo do plano de manutenção do veículo para o serviço digitado.
  function proximasPrevistas(form) {
    const f = form.elements;
    if (!f.proxima_data || !f.proximo_km) return;
    let dias = Number(form.dataset.intervaloDias), intervalo = Number(form.dataset.intervaloKm);
    const dica = form.querySelector('[data-dica-plano]');
    if (!dias && !intervalo && !form.dataset.fid) {
      const p = planoDoForm(form);
      dias = p?.intervalo_dias || 0; intervalo = p?.intervalo_km || 0;
      if (dica) dica.textContent = p ? `Pelo plano de manutenção (${p.servico}): ${textoPlano({ plano: p }).intervalo}.` : '';
      sugerir(f.proxima_data, dias && f.data.value ? analise().deslocarData(f.data.value, dias) : '');
      sugerir(f.proximo_km, intervalo && f.km.value !== '' && Number.isFinite(Number(f.km.value)) ? String(Number(f.km.value) + intervalo) : '');
      return;
    }
    if (dias && f.data.value) sugerir(f.proxima_data, analise().deslocarData(f.data.value, dias));
    if (intervalo && f.km.value !== '' && Number.isFinite(Number(f.km.value))) sugerir(f.proximo_km, String(Number(f.km.value) + intervalo));
  }

  function resumoMais(form) {
    const f = form.elements, alvo = form.querySelector('[data-resumo-mais]');
    if (alvo) alvo.textContent = [f.responsavel?.value, f.forma_pagamento?.value, f.referencia_documento?.value].filter(Boolean).join(' · ');
  }

  function trocarTipo(form, tipo) {
    const f = form.elements;
    const manter = { km: f.km?.value, fornecedor: f.fornecedor?.dataset.auto ? '' : f.fornecedor?.value };
    const condutorMulta = form.querySelector('[data-condutor-multa]:not(:disabled)'), geral = form.querySelector('[data-condutor-geral]');
    if (condutorMulta && geral && !geral.value) geral.value = condutorMulta.value;
    form.querySelector('.frota-especificos').innerHTML = camposTipo(tipo, manter, true);
    delete form.dataset.ordemTrio;
    ajustarMulta(form);
    form.querySelector('.frota-confirmar').textContent = '';
  }

  function formDispensa(l) {
    if (!l) return;
    const v = deVeiculo(l.veiculo_id);
    formulario('Dispensar previsão', 'dispensa', l, `<p class="frota-largo">A previsão de <strong>${esc(l.descricao)}</strong>${v ? ' do ' + esc(nome(v)) : ''}
      sai da agenda sem registrar um serviço novo. Use quando o serviço não vai mais ser feito ou já foi lançado de outro jeito.</p>` +
      area('Motivo (opcional)', 'motivo', '', false, 500), { rotulo: 'Dispensar previsão' });
  }

  function formReabrir(l) {
    if (!l) return;
    formulario('Reabrir previsão', 'reabrir', l,
      `<p class="frota-largo">A previsão de <strong>${esc(l.descricao)}</strong> volta para a agenda de manutenções.</p>`, { rotulo: 'Reabrir previsão' });
  }

  // ---- Documentos: cadastro, detalhes, conclusão e reabertura ----
  const tiposDoc = () => Object.entries(dados().documentos);
  function formVencimento(original) {
    const d = original || { tipo: 'ipva', antecedencia_dias: 30, veiculo_id: filtros.veiculo || (veiculos.filter(v => v.ativo).length === 1 ? veiculos.find(v => v.ativo).id : '') };
    const selecionaveis = veiculos.filter(v => v.ativo || v.id === d.veiculo_id);
    const condutores = [...new Set([...veiculos.map(v => v.responsavel), ...lancamentos.map(l => l.condutor), ...vencimentos.map(x => x.condutor)].filter(Boolean))];
    formulario(original ? 'Editar vencimento' : 'Cadastrar vencimento', 'vencimento', original,
      `<fieldset class="frota-chips frota-largo"><legend>Documento</legend>${tiposDoc().map(([k, t]) =>
        `<label class="frota-chip"><input type="radio" name="tipo" value="${k}"${k === d.tipo ? ' checked' : ''}><span>${esc(t.rotulo)}</span></label>`).join('')}</fieldset>` +
      `<div data-doc-veiculo class="frota-largo">${selecao('Veículo *', 'veiculo_id', opcao('', 'Selecione o veículo', d.veiculo_id) + opcoesVeiculos(selecionaveis, d.veiculo_id))}</div>` +
      `<div data-doc-condutor class="frota-largo">${campo('Condutor *', 'condutor', d.condutor, 'text', 'list="frota-condutores" autocomplete="off"')}${lista('frota-condutores', condutores)}</div>` +
      campo('Descrição', 'descricao', d.descricao, 'text', 'placeholder="Ex.: IPVA 2027, apólice 12345"') +
      campo('Vencimento *', 'vencimento', d.vencimento, 'date', 'required') +
      campoDecimal('Valor (R$)', 'valor', d.valor, false) +
      campo('Avisar com antecedência (dias)', 'antecedencia_dias', d.antecedencia_dias ?? 30, 'number', 'min="0" max="365" step="1" inputmode="numeric"',
        '<small class="frota-dica">Entra no contador e no aviso diário a partir desse número de dias antes.</small>') +
      area('Observações', 'observacoes', d.observacoes) + blocoAnexos(d.anexos, 'Documento', 'foto ou print do documento, até 10'));
    const form = modal?.querySelector('form');
    if (!form) return;
    ajustarVencimento(form);
    desenharAnexos(form);
  }

  // CNH é da pessoa (condutor); os outros documentos são do veículo. "Outro" pede a descrição.
  function ajustarVencimento(form) {
    const tipo = form.querySelector('input[name="tipo"]:checked')?.value;
    const cnh = tipo === 'cnh';
    const blocoV = form.querySelector('[data-doc-veiculo]'), blocoC = form.querySelector('[data-doc-condutor]');
    blocoV.hidden = cnh; blocoC.hidden = !cnh;
    form.elements.veiculo_id.required = !cnh; form.elements.veiculo_id.disabled = cnh;
    form.elements.condutor.required = cnh; form.elements.condutor.disabled = !cnh;
    form.elements.descricao.required = tipo === 'outro';
    form.elements.descricao.closest('label').firstChild.textContent = tipo === 'outro' ? 'Descrição *' : 'Descrição';
  }

  function detalhesVencimento(d) {
    if (!d) return;
    const sit = situacaoDoc(d);
    const lanc = d.lancamento_id && deLancamento(d.lancamento_id);
    const pares = [
      ['Documento', rotuloDoc(d)], [d.tipo === 'cnh' ? 'Condutor' : 'Veículo', d.tipo === 'cnh' ? d.condutor : (deVeiculo(d.veiculo_id) ? nome(deVeiculo(d.veiculo_id)) : '—')],
      ['Vencimento', dia(d.vencimento)], ['Situação', situacoesDoc[sit] + ' · ' + prazoDoc(d, sit)],
      ['Valor', d.valor == null ? null : moeda.format(d.valor)], ['Aviso', `${d.antecedencia_dias ?? 30} dias antes`],
      ['Despesa lançada', lanc ? `${dia(lanc.data)} · ${moeda.format(lanc.valor)}` : null],
      ['Observações', d.observacoes], ['Cadastrado por', autoria(d.criado_por_nome, d.criado_em)],
      ['Última alteração', d.atualizado_por_nome && d.atualizado_em !== d.criado_em ? autoria(d.atualizado_por_nome, d.atualizado_em) : null]
    ];
    const p = dados().permissoes();
    const anexos = d.anexos || [];
    dialogo(rotuloDoc(d), `<dl class="frota-detalhes">${pares.filter(([, v]) => v != null && v !== '').map(([r, v]) =>
      `<div><dt>${esc(r)}</dt><dd${r === 'Valor' ? ' class="val-monetario"' : ''}>${esc(v)}</dd></div>`).join('')}</dl>
      ${anexos.length ? `<div class="frota-comprovantes"><span class="frota-rotulo">Documento</span><div class="frota-anexos" data-miniaturas>Carregando ${anexos.length} foto${anexos.length > 1 ? 's' : ''}…</div></div>` : ''}
      ${blocoHistorico(d.id)}
      <div class="frota-rodape">${p.excluir ? botao('excluir-vencimento', 'Excluir', 'frota-perigo', d.id) : ''}
      ${p.editar && lanc ? botao('ver-lancamento', 'Ver despesa', '', lanc.id) : ''}
      ${p.editar ? (sit === 'concluido' ? botao('reabrir-vencimento', 'Reabrir', '', d.id) : botao('concluir-vencimento', 'Concluir', '', d.id)) : ''}
      ${p.editar ? botao('editar-vencimento', 'Editar', 'btn-primary', d.id) : botao('cancelar', 'Fechar')}</div>`);
    if (anexos.length) miniaturas(modal.querySelector('[data-miniaturas]'), anexos);
  }

  function formConcluir(d) {
    if (!d || d.concluido_em) return;
    const doc = dados().documentos[d.tipo] || dados().documentos.outro;
    const temVeiculo = !!d.veiculo_id;
    const proximaData = doc.anos ? dados().somarAnos(d.vencimento, doc.anos) : '';
    formulario('Concluir ' + doc.rotulo, 'concluir', d,
      `<p class="frota-largo">${esc(rotuloDoc(d))} · ${esc(alvoDoc(d))}, com vencimento em <strong>${esc(dia(d.vencimento))}</strong>.
        Ao concluir, ele sai do contador e do aviso diário.</p>` +
      campo('Pago ou renovado em *', 'concluido_em', hoje(), 'date', 'required') +
      `<fieldset class="frota-chips frota-largo"${temVeiculo ? '' : ' hidden'}><legend>Despesa</legend>
        <label class="frota-chip"><input type="checkbox" name="lancar" value="true"${temVeiculo && d.valor != null ? ' checked' : ''}${temVeiculo ? '' : ' disabled'}><span>Lançar a despesa na frota</span></label></fieldset>` +
      `<div class="frota-form frota-largo" data-bloco-despesa>${campoDecimal('Valor pago (R$) *', 'valor', d.valor)}
        ${campo('Forma de pagamento', 'forma_pagamento', '', 'text', 'list="frota-pagamentos" autocomplete="off"')}
        ${lista('frota-pagamentos', sugestoes('forma_pagamento', ['Pix', 'Boleto', 'Cartão de crédito', 'Cartão de débito', 'Dinheiro']))}
        ${campo('Fornecedor', 'fornecedor', '', 'text', 'placeholder="Ex.: Detran, seguradora, despachante"')}
        ${dados().financeiroDisponivel() ? `<fieldset class="frota-chips frota-largo"><label class="frota-chip"><input type="checkbox" name="financeiro" value="true"${preferenciaFinanceiro() ? ' checked' : ''}><span>Também lançar no Contas a Pagar</span></label></fieldset>
          <div class="frota-largo" data-bloco-financeiro>${selecao('Plano de contas *', 'fin_plano', opcoesPlano(dados().planoSugerido({ tipo: 'despesa', categoria: doc.categoria })))}</div>` : ''}</div>` +
      `<fieldset class="frota-chips frota-largo"><legend>Próximo vencimento</legend>
        <label class="frota-chip"><input type="checkbox" name="proximo" value="true"${doc.anos ? ' checked' : ''}><span>Cadastrar o próximo</span></label></fieldset>` +
      `<div class="frota-form frota-largo" data-bloco-proximo>${campo('Próximo vencimento *', 'proximo_vencimento', proximaData, 'date', `min="${esc(dados().somarAnos(d.vencimento, 0))}"`,
        doc.anos ? `<small class="frota-dica">Sugestão: ${doc.anos === 1 ? 'um ano' : doc.anos + ' anos'} depois. Ajuste se precisar.</small>` : '')}</div>`,
      { rotulo: 'Concluir' });
    const form = modal?.querySelector('form');
    if (!form) return;
    form.dataset.lancamento = crypto.randomUUID();
    form.dataset.proximo = crypto.randomUUID();
    ajustarConclusao(form);
  }

  function ajustarConclusao(form) {
    const f = form.elements;
    const lancar = !!f.lancar?.checked && !f.lancar.disabled, proximo = !!f.proximo?.checked;
    form.querySelector('[data-bloco-despesa]').hidden = !lancar;
    f.valor.required = lancar; f.valor.disabled = !lancar;
    form.querySelector('[data-bloco-proximo]').hidden = !proximo;
    f.proximo_vencimento.required = proximo; f.proximo_vencimento.disabled = !proximo;
    if (f.financeiro) {
      const fin = lancar && f.financeiro.checked;
      form.querySelector('[data-bloco-financeiro]').hidden = !fin;
      f.fin_plano.required = fin; f.fin_plano.disabled = !fin;
    }
  }

  function formReabrirDoc(d) {
    if (!d) return;
    formulario('Reabrir documento', 'reabrir-doc', d, `<p class="frota-largo"><strong>${esc(rotuloDoc(d))}</strong> volta a ficar em aberto e entra de novo no contador.
      A despesa já lançada continua no histórico.</p>`, { rotulo: 'Reabrir' });
  }

  // Contador do menu Veículos e aviso do dia (uma vez por dia por usuário), pela mesma regra do banco.
  let timerContador = null;
  async function contador({ aviso = false } = {}) {
    const nb = document.getElementById('nb-frota');
    if (!nb) return;
    const api = dados();
    if (!api || !window._usuario || !api.permissoes().ler) { nb.style.display = 'none'; return; }
    let lista;
    try { lista = await api.pendencias(hoje()); } catch { return; }
    const vencidos = lista.filter(p => p.situacao === 'vencido').length, proximos = lista.length - vencidos;
    nb.textContent = vencidos ? `${vencidos} ⚠` : String(lista.length);
    nb.style.display = lista.length ? '' : 'none';
    nb.style.background = vencidos ? 'rgba(194,59,42,0.7)' : '';
    nb.title = `Frota: ${vencidos} vencido${vencidos === 1 ? '' : 's'} e ${proximos} a vencer (documentos e manutenções)`;
    if (typeof window.navAlerta === 'function') window.navAlerta(nb, vencidos > 0);
    if (!aviso || !lista.length) return;
    const chave = 'frota-aviso-dia:' + window._usuario.id;
    try {
      if (localStorage.getItem(chave) === hoje()) return;
      localStorage.setItem(chave, hoje());
    } catch { /* sem armazenamento local: avisa mesmo assim */ }
    const partes = [vencidos ? `${vencidos} vencido${vencidos === 1 ? '' : 's'}` : '', proximos ? `${proximos} a vencer` : ''].filter(Boolean).join(' e ');
    if (typeof window.showToast === 'function') window.showToast(`🚗 Frota: ${partes}. Veja em Veículos.`);
  }
  function iniciarContador() {
    contador({ aviso: true });
    if (!timerContador) timerContador = setInterval(() => contador(), 10 * 60 * 1000);
  }

  function confirmarExclusao(entidade, original) {
    if (!original) return;
    const rotulo = entidade === 'veiculo' ? nome(original) : entidade === 'vencimento' ? rotuloDoc(original) + ' · ' + dia(original.vencimento)
      : entidade === 'plano' ? original.servico + ' do plano do ' + (deVeiculo(original.veiculo_id)?.placa || 'veículo')
      : tipos[original.tipo] + ' de ' + dia(original.data) + ' · ' + (deVeiculo(original.veiculo_id)?.placa || '');
    const titulo = entidade === 'lancamento' && original.financeiro_id ? dados().tituloFinanceiro(original.financeiro_id) : null;
    const notaFin = !original.financeiro_id || entidade !== 'lancamento' ? ''
      : titulo?.aberto ? '<p class="frota-largo frota-dica">O título em aberto no Contas a Pagar também será excluído (fica no histórico do financeiro).</p>'
      : '<p class="frota-largo frota-dica">O título no Contas a Pagar já foi baixado ou não está visível para você: ele continua lá.</p>';
    formulario('Excluir ' + entidade.replace('veiculo', 'veículo').replace('lancamento', 'lançamento').replace('plano', 'serviço do plano'), entidade, original,
      `<p class="frota-largo">Excluir permanentemente <strong>${esc(rotulo)}</strong>?</p>${notaFin}`, { excluir: true });
  }

  function mensagemLancamento(salvo) {
    if (salvo.tipo === 'manutencao') return salvo.atende_previsao_id ? 'Manutenção salva. A previsão anterior saiu da agenda.' : 'Lançamento salvo.';
    if (salvo.tipo !== 'abastecimento') return 'Lançamento salvo.';
    const c = analise().consumoPorAbastecimento(lancamentos).get(salvo.id);
    return c ? `Abastecimento salvo. Consumo deste tanque: ${formatarMedia(c.media)} (${valorKm(c.km)}).` : 'Abastecimento salvo.';
  }

  async function submeter(e) {
    if (!e.target.matches('form[data-fentidade]')) return;
    e.preventDefault();
    if (gravando) return;
    const form = e.target, entidade = form.dataset.fentidade, excluir = form.dataset.excluir === 'true';
    const veiculo = entidade === 'veiculo';
    const doc = ['vencimento', 'concluir', 'reabrir-doc'].includes(entidade);
    const ehPlano = entidade === 'plano';
    const original = veiculo ? deVeiculo(form.dataset.fid) : doc ? deVencimento(form.dataset.fid) : ehPlano ? planos.find(x => x.id === form.dataset.fid) : deLancamento(form.dataset.fid);
    const planoVeiculo = ehPlano ? (original?.veiculo_id || form.elements.veiculo_id?.value) : null;
    const outro = e.submitter?.value === 'outro';
    const versao = sessao;
    const aviso = form.querySelector('.frota-erro'), caixa = form.querySelector('.frota-confirmar');
    const botoes = [...form.querySelectorAll('button[type="submit"]')];
    aviso.textContent = '';
    const campos = Object.fromEntries(new FormData(form));
    if (entidade === 'lancamento' && !excluir) {
      if (original) campos.tipo = original.tipo;
      // Leitura estranha do odômetro (ou data futura) pede uma confirmação antes de gravar.
      const chave = [campos.veiculo_id, campos.data, campos.km ?? '', campos.litros ?? ''].join('|');
      const avisos = [...analise().conferirOdometro(deVeiculo(campos.veiculo_id), lancamentos,
        { id: original?.id, data: campos.data, km: campos.km }, hoje()), ...avisoTanque(campos)];
      if (avisos.length && form.dataset.confirmado !== chave) {
        form.dataset.chave = chave;
        form.dataset.acao = outro ? 'outro' : 'salvar';
        caixa.innerHTML = `<strong>Confira antes de salvar</strong><ul>${avisos.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
          <div class="frota-acoes">${botao('corrigir-km', 'Corrigir')}${botao('confirmar-envio', 'Está correto, salvar', 'btn-primary')}</div>`;
        caixa.querySelector('[data-facao="confirmar-envio"]').focus();
        return;
      }
    }
    caixa.textContent = '';
    gravando = true;
    botoes.forEach(b => { b.disabled = true; });
    try {
      const api = dados();
      if (!api.permissoes()[excluir ? 'excluir' : 'editar']) throw new Error('Seu perfil não permite essa alteração.');
      let mensagem, salvo = null;
      if (ehPlano) {
        if (excluir) await api.excluirPlano(original);
        else campos.ativo = campos.ativo !== 'false';
        const salvoPlano = excluir ? null : await api.salvarPlano(campos, original, form.dataset.criacao);
        if (versao !== sessao) return;
        planos = excluir ? planos.filter(x => x.id !== original.id) : [...planos.filter(x => x.id !== salvoPlano.id), salvoPlano];
        mensagem = excluir ? 'Serviço removido do plano.' : 'Plano de manutenção salvo.';
      } else if (excluir) {
        if (veiculo) await api.excluirVeiculo(original);
        else if (doc) await api.excluirVencimento(original);
        else await api.excluirLancamento(original);
        if (versao !== sessao) return;
        if (veiculo) veiculos = veiculos.filter(v => v.id !== original.id);
        else if (doc) vencimentos = vencimentos.filter(d => d.id !== original.id);
        else {
          lancamentos = lancamentos.filter(l => l.id !== original.id);
          vencimentos = vencimentos.map(d => d.lancamento_id === original.id ? { ...d, lancamento_id: null } : d);
        }
        mensagem = veiculo ? 'Veículo excluído.' : doc ? 'Vencimento excluído.' : 'Lançamento excluído.';
        if (!veiculo && !doc && original.financeiro_id) {
          const r = await api.excluirNoFinanceiro(original.financeiro_id).catch(erro => 'erro: ' + erro.message);
          mensagem += r === 'ok' ? ' O título em aberto no Contas a Pagar também foi excluído.'
            : r === 'efetivado' ? ' O título no Contas a Pagar já foi baixado e continua lá.'
            : String(r).startsWith('erro') ? ' O título no Contas a Pagar não foi excluído (' + String(r).slice(6) + '); exclua por lá.' : '';
        }
      } else if (entidade === 'financeiro') {
        const salvoFin = await api.lancarNoFinanceiro(original, { vencimento: campos.fin_vencimento, plano: campos.fin_plano, placa: placaDe(original) });
        if (versao !== sessao) return;
        lancamentos = lancamentos.map(l => l.id === salvoFin.id ? salvoFin : l);
        mensagem = 'Título lançado no Contas a Pagar.';
      } else if (doc) {
        const trocar = item => { if (item) vencimentos = [...vencimentos.filter(d => d.id !== item.id), item]; };
        if (entidade === 'concluir') {
          const r = await api.concluirVencimento(original, campos, { lancamento: form.dataset.lancamento, proximo: form.dataset.proximo, placa: placaDe(original) });
          if (versao !== sessao) return;
          trocar(r.salvo); trocar(r.novo);
          if (r.lancamento) lancamentos = [...lancamentos.filter(l => l.id !== r.lancamento.id), r.lancamento];
          mensagem = ['Documento concluído.', r.lancamento ? (r.lancamento.financeiro_id ? 'Despesa lançada (também no Contas a Pagar).' : 'Despesa lançada.') : '', r.novo ? `Próximo vencimento em ${dia(r.novo.vencimento)}.` : ''].filter(Boolean).join(' ');
        } else if (entidade === 'reabrir-doc') {
          trocar(await api.reabrirVencimento(original));
          if (versao !== sessao) return;
          mensagem = 'Documento reaberto.';
        } else {
          if (form.elements.anexos) campos.anexos = JSON.stringify(await prepararAnexos(form));
          if (versao !== sessao) return;
          const salvo = await api.salvarVencimento(campos, original, form.dataset.criacao);
          if (versao !== sessao) return;
          trocar(salvo);
          mensagem = 'Vencimento salvo.';
        }
      } else if (entidade === 'dispensa' || entidade === 'reabrir') {
        salvo = entidade === 'dispensa' ? await api.dispensarPrevisao(original, campos.motivo) : await api.reabrirPrevisao(original);
        if (versao !== sessao) return;
        lancamentos = lancamentos.map(l => l.id === salvo.id ? salvo : l);
        salvo = null;
        mensagem = entidade === 'dispensa' ? 'Previsão dispensada: ela saiu da agenda.' : 'Previsão reaberta: ela voltou para a agenda.';
      } else {
        if (veiculo) campos.ativo = campos.ativo === 'true';
        else if (form.elements.anexos) campos.anexos = JSON.stringify(await prepararAnexos(form));
        if (versao !== sessao) return;
        salvo = veiculo ? await api.salvarVeiculo(campos, original, form.dataset.criacao) : await api.salvarLancamento(campos, original, form.dataset.criacao);
        if (versao !== sessao) return;
        let notaFin = '';
        if (!veiculo && campos.financeiro === 'true' && !salvo.financeiro_id) {
          try { salvo = await api.lancarNoFinanceiro(salvo, { vencimento: campos.fin_vencimento, plano: campos.fin_plano, placa: placaDe(salvo) }); notaFin = ' Título lançado no Contas a Pagar.'; }
          catch (erro) { notaFin = ` Não entrou no Contas a Pagar: ${erro.message} Use "Lançar no Contas a Pagar" nos detalhes.`; }
        } else if (!veiculo && original && salvo.financeiro_id) {
          const r = await api.acompanharFinanceiro(salvo, placaDe(salvo)).catch(erro => 'erro: ' + erro.message);
          notaFin = r === 'ok' ? ' Título do Contas a Pagar atualizado.' : r === 'efetivado' ? ' O título no Contas a Pagar já foi baixado: o valor lá não mudou.'
            : r === 'sem permissão' ? ' Seu usuário não altera o Contas a Pagar: o título lá não mudou.' : String(r || '').startsWith('erro') ? ' O título no Contas a Pagar não foi atualizado (' + String(r).slice(6) + ').' : '';
        }
        if (!veiculo && !original && form.elements.financeiro) { try { localStorage.setItem('frota-financeiro', campos.financeiro === 'true' ? '1' : '0'); } catch { /* sem armazenamento */ } }
        if (versao !== sessao) return;
        if (veiculo) veiculos = [...veiculos.filter(v => v.id !== salvo.id), salvo];
        else lancamentos = [...lancamentos.filter(l => l.id !== salvo.id), salvo];
        mensagem = veiculo ? 'Veículo salvo.' : mensagemLancamento(salvo) + notaFin;
      }
      fecharModal();
      renderizar(mensagem);
      contador();
      if (ehPlano && deVeiculo(planoVeiculo)) dialogoPlano(deVeiculo(planoVeiculo));
      if (outro && salvo && !veiculo) formLancamento(null, { tipo: salvo.tipo, data: salvo.data });
    } catch (erro) {
      if (versao !== sessao) return;
      aviso.textContent = erro.message || 'Falha ao salvar. Confira os dados e tente novamente.';
    } finally {
      if (versao === sessao && modal?.contains(form)) {
        gravando = false;
        botoes.forEach(b => { b.disabled = false; });
      }
    }
  }

  window.Frota = { abrir, fechar, contador, iniciarContador };
})();
