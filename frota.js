/* Tela de veículos do MoviOne. Os dados desta tela pertencem à sessão aberta. */
(function () {
  'use strict';

  const tipos = { abastecimento: 'Abastecimento', manutencao: 'Manutenção', despesa: 'Despesa' };
  const totais = { abastecimento: 'Abastecimentos', manutencao: 'Manutenções', despesa: 'Despesas' };
  const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 });
  const tamanhoPagina = 30;
  let pagina, sessao = 0, veiculos, lancamentos, aba, filtros, limite, modal, anterior, gravando;
  const dados = () => window.FrotaDados;
  const esc = valor => String(valor ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const hoje = () => {
    const d = new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  };
  const dia = iso => iso ? iso.split('-').reverse().join('/') : '';
  const botao = (acao, texto, estilo = '', id = '') =>
    `<button type="button" class="btn ${estilo}" data-facao="${acao}" data-fid="${esc(id)}">${esc(texto)}</button>`;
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
    filtros = { veiculo: '', tipo: '', inicio: '', fim: '' };
    aba = 'historico';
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
    return `<div class="frota-resumo">${[['Total no período', r.total], ...Object.keys(tipos).map(t => [totais[t], r[t]])].map(([titulo, valor]) =>
      `<div class="frota-indicador"><span>${titulo}</span><strong class="val-monetario">${esc(moeda.format(valor))}</strong>
      ${titulo === totais.abastecimento && r.litros > 0 ? `<small>${esc(numero.format(r.litros))} L · <span class="val-monetario">${esc(moeda.format(r.abastecimento / r.litros))}/L</span></small>` : ''}</div>`).join('')}</div>`;
  }

  function historico() {
    const lista = listaFiltrada();
    const opcoes = Object.entries(tipos).map(([k, v]) => opcao(k, v, filtros.tipo)).join('');
    const linhas = lista.slice(0, limite).map(l => {
      const v = deVeiculo(l.veiculo_id);
      return `<tr><td>${esc(dia(l.data))}</td><td>${esc(v ? nome(v) : '—')}</td><td>${esc(tipos[l.tipo])}</td>
        <td>${esc(l.tipo === 'abastecimento' ? l.combustivel + ' · ' + numero.format(l.litros) + ' L' : l.descricao)}</td>
        <td class="frota-num"><span class="val-monetario">${esc(moeda.format(l.valor))}</span></td><td>${linhaAcao('ver-lancamento', 'Detalhes', l.id)}</td></tr>`;
    }).join('');
    return `<div class="frota-filtros">
      <label>Veículo<select data-filtro="veiculo">${opcao('', 'Todos os veículos', filtros.veiculo)}${opcoesVeiculos(veiculos, filtros.veiculo)}</select></label>
      <label>Tipo<select data-filtro="tipo">${opcao('', 'Todos os tipos', filtros.tipo)}${opcoes}</select></label>
      <label>De<input type="date" data-filtro="inicio" value="${esc(filtros.inicio)}" max="${esc(filtros.fim || '9999-12-31')}"></label>
      <label>Até<input type="date" data-filtro="fim" value="${esc(filtros.fim)}" min="${esc(filtros.inicio)}"></label>
      ${Object.values(filtros).some(Boolean) ? botao('limpar', 'Limpar filtros') : ''}
      </div>${resumo(lista)}<section class="frota-painel"><h3>Histórico de lançamentos <small>(${lista.length})</small></h3>
      ${linhas ? tabela(['Data','Veículo','Tipo','Detalhe','Valor','Ações'], linhas) : vazio('Nenhum lançamento para os filtros selecionados.')}
      ${lista.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function tabela(cab, linhas) {
    return `<div class="table-scroll"><table class="t frota-tabela"><thead><tr>${cab.map(t => `<th>${t}</th>`).join('')}</tr></thead><tbody>${linhas}</tbody></table></div>`;
  }

  function listaVeiculos() {
    const linhas = veiculos.slice(0, limite).map(v =>
      `<tr><td><strong>${esc(v.placa)}</strong></td><td>${esc([v.marca, v.modelo].filter(Boolean).join(' '))}</td><td>${esc(v.responsavel || '—')}</td>
      <td>${esc(valorKm(dados().odometro(v, lancamentos)))}</td><td>${v.ativo ? 'Ativo' : 'Inativo'}</td>
      <td>${linhaAcao('ver-veiculo', 'Ficha', v.id)} ${linhaAcao('historico-veiculo', 'Histórico', v.id)}</td></tr>`).join('');
    return `<section class="frota-painel"><h3>Veículos cadastrados <small>(${veiculos.length})</small></h3>
      ${linhas ? tabela(['Placa','Marca e modelo','Responsável','Odômetro','Situação','Ações'], linhas) : vazio('Nenhum veículo cadastrado.')}
      ${veiculos.length > limite ? botao('mais', 'Mostrar mais') : ''}</section>`;
  }

  function renderizar(msg = '') {
    veiculos.sort((a, b) => a.placa.localeCompare(b.placa));
    const editavel = dados().permissoes().editar;
    pagina.innerHTML = `<div class="frota-barra"><div class="frota-abas" role="group" aria-label="Visualização da frota">
      <button type="button" data-facao="historico" aria-pressed="${aba === 'historico'}">Lançamentos</button>
      <button type="button" data-facao="veiculos" aria-pressed="${aba === 'veiculos'}">Veículos</button></div>
      <div class="frota-acoes">${editavel ? botao('novo-veiculo', 'Cadastrar veículo') : ''}
      ${editavel && veiculos.some(v => v.ativo) ? botao('novo-lancamento', 'Registrar lançamento', 'btn-primary') : ''}</div></div>
      <div class="frota-msg" role="status">${esc(msg)}</div><div class="frota-conteudo">${aba === 'historico' ? historico() : listaVeiculos()}</div>`;
  }

  function clicar(e) {
    const el = e.target.closest('[data-facao]');
    if (!el || gravando) return;
    const acao = el.dataset.facao, id = el.dataset.fid;
    switch (acao) {
      case 'atualizar': return abrir();
      case 'historico':
      case 'veiculos': aba = acao; limite = tamanhoPagina; return renderizar();
      case 'limpar': filtros = { veiculo: '', tipo: '', inicio: '', fim: '' }; limite = tamanhoPagina; return renderizar();
      case 'historico-veiculo':
        fecharModal(); filtros = { veiculo: id, tipo: '', inicio: '', fim: '' }; aba = 'historico'; limite = tamanhoPagina; return renderizar();
      case 'mais': limite += tamanhoPagina; return renderizar();
      case 'ver-veiculo': return detalhes('veiculo', deVeiculo(id));
      case 'ver-lancamento': return detalhes('lancamento', deLancamento(id));
      case 'novo-veiculo': return formVeiculo();
      case 'editar-veiculo': return formVeiculo(deVeiculo(id));
      case 'novo-lancamento': return formLancamento();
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
      filtros[filtro] = e.target.value; limite = tamanhoPagina;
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
      ['Marca', r.marca], ['Modelo', r.modelo], ['Ano', r.ano], ['Situação', r.ativo ? 'Ativo' : 'Inativo'],
      ['Odômetro inicial', valorKm(r.km_inicial)], ['Último odômetro', valorKm(dados().odometro(r, lancamentos))], ['Responsável', r.responsavel]
    ] : [
      ['Veículo', v && nome(v)], ['Data', dia(r.data)], ['Valor', moeda.format(r.valor)], ['Odômetro', r.km == null ? null : valorKm(r.km)],
      ['Combustível', r.combustivel], ['Volume', r.litros == null ? null : numero.format(r.litros) + ' L'],
      ['Preço por litro', r.preco_litro == null ? null : 'R$ ' + numero.format(r.preco_litro)], ['Categoria', r.categoria],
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
      campo('Responsável', 'responsavel', v.responsavel) +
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

  function formLancamento(original) {
    const l = original || {};
    const selecionaveis = veiculos.filter(v => v.ativo || v.id === l.veiculo_id);
    if (!selecionaveis.length) return;
    const tipo = l.tipo || filtros.tipo || 'abastecimento';
    const atual = l.veiculo_id || (selecionaveis.some(v => v.id === filtros.veiculo) && filtros.veiculo) ||
      (selecionaveis.length === 1 ? selecionaveis[0].id : '');
    formulario(original ? 'Editar lançamento' : 'Registrar lançamento', 'lancamento', original,
      selecao('Veículo *','veiculo_id',opcao('', 'Selecione o veículo', atual) + opcoesVeiculos(selecionaveis, atual),'required') +
      selecao('Tipo *','tipo',Object.entries(tipos).map(([k,v]) => opcao(k,v,tipo)).join(''), original ? 'disabled' : '') +
      campo('Data *','data',l.data || hoje(),'date','required') + campo('Responsável','responsavel',l.responsavel) +
      `<div class="frota-especificos">${camposTipo(tipo,l)}</div>` + campo('Fornecedor / estabelecimento','fornecedor',l.fornecedor) +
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
      aba = veiculo ? 'veiculos' : 'historico';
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
