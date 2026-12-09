// Persistência do módulo Veículos pelo cliente autenticado do MoviOne.
(function () {
  'use strict';

  const VEICULOS = 'frota_veiculos';
  const LANCAMENTOS = 'frota_lancamentos';
  const tipos = ['abastecimento', 'manutencao', 'despesa'];

  function permissoes() {
    const usuario = window._usuario;
    const ler = !!usuario && ['admin', 'operador', 'visualizador'].includes(usuario.perfil)
      && podeTela('frota', usuario);
    return {
      ler,
      editar: ler && podeEditarTela('frota', usuario),
      excluir: ler && usuario.perfil === 'admin'
    };
  }

  async function conferirSessao(permissao) {
    if (!permissoes()[permissao]) throw new Error('Seu perfil não tem permissão para esta operação.');
    const usuarioId = window._usuario.id;
    const { data, error } = await sbClient.auth.getSession();
    if (error || !usuarioId || data?.session?.user?.id !== usuarioId || usuarioId !== window._usuario?.id) {
      throw new Error('Sua sessão mudou. Entre novamente no MoviOne.');
    }
    return usuarioId;
  }

  function conferirResposta(erro) {
    if (!erro) return;
    if (['PGRST205', '42P01'].includes(erro.code)) {
      throw new Error('A estrutura de veículos ainda não está disponível. Peça ao administrador para aplicar infra/frota.sql no Supabase.');
    }
    if (erro.code === '42501') throw new Error('Seu usuário não tem permissão para esta operação na frota.');
    if (erro.code === '23505') throw new Error('Esta placa já está cadastrada na frota.');
    if (erro.code === '23503') throw new Error('Confira o veículo vinculado. Veículos com histórico devem ser inativados.');
    if (erro.code === '23514') throw new Error(erro.message?.includes('quilometragem') ? erro.message
      : 'Os dados não atendem às regras da frota. Confira os valores e as quilometragens informadas.');
    throw new Error(erro.message || 'Não foi possível acessar os dados da frota.');
  }

  // A paginação por ID continua mesmo se o projeto configurar um limite menor por resposta.
  async function listar(tabela, usuarioId) {
    const linhas = [];
    let ultimoId = null;
    while (true) {
      if (window._usuario?.id !== usuarioId) throw new Error('Sua sessão mudou. Abra a frota novamente.');
      let consulta = sbClient.from(tabela).select('*').order('id').limit(500);
      if (ultimoId !== null) consulta = consulta.gt('id', ultimoId);
      const { data, error } = await consulta;
      conferirResposta(error);
      if (window._usuario?.id !== usuarioId) throw new Error('Sua sessão mudou. Abra a frota novamente.');
      if (!data.length) return linhas;
      linhas.push(...data);
      ultimoId = data[data.length - 1].id;
    }
  }

  async function carregar() {
    const usuarioId = await conferirSessao('ler');
    const [veiculos, lancamentos] = await Promise.all([listar(VEICULOS, usuarioId), listar(LANCAMENTOS, usuarioId)]);
    return { veiculos, lancamentos };
  }

  function texto(valor, rotulo, limite, obrigatorio = false) {
    const limpo = String(valor ?? '').trim();
    if (obrigatorio && !limpo) throw new Error('Preencha o campo ' + rotulo + '.');
    if (limpo.length > limite) throw new Error('O campo ' + rotulo + ' excede ' + limite + ' caracteres.');
    return limpo || null;
  }

  function numero(valor, rotulo, minimo, maximo, casas, obrigatorio = false) {
    const literal = String(valor ?? '').trim().replace(',', '.');
    if (!literal && !obrigatorio) return null;
    const n = Number(literal);
    const fracao = (literal.split('.')[1] || '').replace(/0+$/, '');
    if (!/^\d+(?:\.\d*)?$/.test(literal) || !Number.isFinite(n) || n < minimo || n > maximo || fracao.length > casas) {
      throw new Error('Confira o campo ' + rotulo + '.');
    }
    return n;
  }

  function dataISO(valor, rotulo, obrigatorio = false) {
    if (!valor && !obrigatorio) return null;
    const s = String(valor ?? '');
    const instante = new Date(s + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith('0000') || !Number.isFinite(instante.getTime())
        || instante.toISOString().slice(0, 10) !== s) throw new Error('Confira o campo ' + rotulo + '.');
    return s;
  }

  // Mantém a mesma multiplicação decimal e arredondamento do PostgreSQL (litros × preço).
  function valorAbastecimento(litros, preco) {
    const l = numero(litros, 'litros', 0, 999999999.999, 3);
    const p = numero(preco, 'preço por litro', 0, 99999999.9999, 4);
    if (l === null || p === null) return 0;
    const milesimos = BigInt(l.toFixed(3).replace('.', ''));
    const precoDecimilesimos = BigInt(p.toFixed(4).replace('.', ''));
    const centavos = (milesimos * precoDecimilesimos + 50000n) / 100000n;
    if (centavos > 99999999999999n) throw new Error('O valor do abastecimento excede o limite.');
    return Number(centavos) / 100;
  }

  function camposVeiculo(campos) {
    const placa = String(campos.placa ?? '').replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(placa)) throw new Error('Informe uma placa brasileira válida.');
    return {
      placa, modelo: texto(campos.modelo, 'modelo', 200, true), marca: texto(campos.marca, 'marca', 200),
      ano: numero(campos.ano, 'ano', 1886, 2100, 0),
      km_inicial: numero(campos.km_inicial, 'quilometragem inicial', 0, 2147483647, 0) ?? 0,
      responsavel: texto(campos.responsavel, 'responsável', 200), ativo: campos.ativo !== false,
      centro_custo: texto(campos.centro_custo, 'centro de custo', 200),
      observacoes: texto(campos.observacoes, 'observações', 2000)
    };
  }

  function camposLancamento(campos) {
    const { tipo, veiculo_id } = campos;
    if (!veiculo_id) throw new Error('Selecione um veículo.');
    if (!tipos.includes(tipo)) throw new Error('Selecione o tipo de lançamento.');
    const abastecimento = tipo === 'abastecimento';
    const manutencao = tipo === 'manutencao';
    const litros = abastecimento ? numero(campos.litros, 'litros', 0.001, 999999999.999, 3, true) : null;
    const preco_litro = abastecimento ? numero(campos.preco_litro, 'preço por litro', 0.0001, 99999999.9999, 4, true) : null;
    const valor = abastecimento ? valorAbastecimento(litros, preco_litro)
      : numero(campos.valor, 'valor', 0, 999999999999.99, 2, true);
    if (abastecimento && valor === 0) throw new Error('O total do abastecimento deve ser pelo menos R$ 0,01.');
    const data = dataISO(campos.data, 'data', true);
    const km = numero(campos.km, 'quilometragem', 0, 2147483647, 0, abastecimento);
    const proxima_data = manutencao ? dataISO(campos.proxima_data, 'próxima manutenção') : null;
    const proximo_km = manutencao ? numero(campos.proximo_km, 'próxima quilometragem', 0, 2147483647, 0) : null;
    if (proxima_data && proxima_data < data) throw new Error('A próxima manutenção deve ocorrer na data do serviço ou depois.');
    if (proximo_km !== null && km !== null && proximo_km < km) throw new Error('A próxima quilometragem deve ser igual ou superior à do serviço.');
    return {
      veiculo_id, tipo, data, km, valor, litros, preco_litro, proxima_data, proximo_km,
      descricao: texto(campos.descricao, 'descrição', 2000, !abastecimento),
      fornecedor: texto(campos.fornecedor, 'fornecedor', 200), responsavel: texto(campos.responsavel, 'responsável', 200),
      forma_pagamento: texto(campos.forma_pagamento, 'forma de pagamento', 200),
      referencia_documento: texto(campos.referencia_documento, 'referência do comprovante', 200),
      tanque_cheio: abastecimento && campos.tanque_cheio ? campos.tanque_cheio === 'true' : null,
      combustivel: abastecimento ? texto(campos.combustivel, 'combustível', 200, true) : null,
      categoria: abastecimento ? null : texto(campos.categoria, 'categoria', 200),
      observacoes: texto(campos.observacoes, 'observações', 2000)
    };
  }

  function limitarAoOriginal(consulta, original) {
    if (!original?.id || !original.atualizado_em) throw new Error('Atualize o histórico antes de alterar este registro.');
    return consulta.eq('id', original.id).eq('atualizado_em', original.atualizado_em);
  }

  async function gravar(tabela, campos, original, idCriacao) {
    const usuarioId = await conferirSessao('editar');
    const origem = sbClient.from(tabela);
    const novosCampos = idCriacao ? { ...campos, id: idCriacao } : campos;
    const mutacao = original ? limitarAoOriginal(origem.update(campos), original) : origem.insert(novosCampos);
    const { data, error } = await mutacao.select('*').maybeSingle();

    // Uma resposta perdida não deve duplicar um lançamento ao reenviar o mesmo formulário.
    if (!original && idCriacao && error?.code === '23505' && usuarioId === window._usuario?.id) {
      const { data: existente, error: erroBusca } = await sbClient.from(tabela)
        .select('*').eq('id', idCriacao).maybeSingle();
      conferirResposta(erroBusca);
      if (existente) {
        const iguais = Object.entries(campos).every(([chave, valor]) =>
          typeof valor === 'number' ? existente[chave] !== null && Number(existente[chave]) === valor : existente[chave] === valor);
        if (iguais) return existente;
        throw new Error('Este cadastro já foi salvo com outros dados. Atualize a frota para editá-lo.');
      }
    }

    conferirResposta(error);
    if (!data) throw new Error('O registro mudou, foi removido ou você perdeu acesso. Atualize a frota antes de tentar novamente.');
    return data;
  }

  async function excluir(tabela, original) {
    await conferirSessao('excluir');
    const { data, error } = await limitarAoOriginal(sbClient.from(tabela).delete(), original).select('id').maybeSingle();
    conferirResposta(error);
    if (!data) throw new Error('O registro mudou, foi removido ou você perdeu acesso. Atualize a frota.');
  }

  function resumir(lancamentos) {
    const centavos = { abastecimento: 0, manutencao: 0, despesa: 0 };
    let milesimos = 0;
    for (const linha of lancamentos) {
      if (!tipos.includes(linha.tipo)) continue;
      centavos[linha.tipo] += Math.round(Number(linha.valor) * 100);
      if (linha.tipo === 'abastecimento') milesimos += Math.round(Number(linha.litros) * 1000);
    }
    return {
      abastecimento: centavos.abastecimento / 100, manutencao: centavos.manutencao / 100, despesa: centavos.despesa / 100,
      total: (centavos.abastecimento + centavos.manutencao + centavos.despesa) / 100, litros: milesimos / 1000
    };
  }

  function odometro(veiculo, lancamentos) {
    return lancamentos.reduce((maior, linha) => linha.veiculo_id === veiculo.id && linha.km !== null
      ? Math.max(maior, Number(linha.km)) : maior, Number(veiculo.km_inicial));
  }

  window.FrotaDados = Object.freeze({
    permissoes, carregar, valorAbastecimento, resumir, odometro,
    salvarVeiculo: async (campos, original = null, idCriacao = null) => gravar(VEICULOS, camposVeiculo(campos), original, idCriacao),
    salvarLancamento: async (campos, original = null, idCriacao = null) => gravar(LANCAMENTOS, camposLancamento(campos), original, idCriacao),
    excluirVeiculo: original => excluir(VEICULOS, original),
    excluirLancamento: original => excluir(LANCAMENTOS, original)
  });
})();
