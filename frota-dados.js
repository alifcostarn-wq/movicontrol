// Persistência do módulo Veículos pelo cliente autenticado do MoviOne.
(function () {
  'use strict';

  const VEICULOS = 'frota_veiculos';
  const LANCAMENTOS = 'frota_lancamentos';
  const VENCIMENTOS = 'frota_vencimentos';
  const PLANOS = 'frota_planos';
  const tiposVeiculo = { carro: 'Carro', utilitario: 'Utilitário', moto: 'Moto', caminhao: 'Caminhão', outro: 'Outro' };
  const situacoesMulta = { a_pagar: 'A pagar', paga: 'Paga', recurso: 'Em recurso', indicado: 'Condutor indicado' };
  const tipos = ['abastecimento', 'manutencao', 'despesa'];
  // Documentos com prazo: rótulo, categoria da despesa e de quantos em quantos anos renova.
  const documentos = {
    ipva: { rotulo: 'IPVA', categoria: 'IPVA', anos: 1 },
    licenciamento: { rotulo: 'Licenciamento', categoria: 'Licenciamento', anos: 1 },
    seguro: { rotulo: 'Seguro', categoria: 'Seguro', anos: 1 },
    cnh: { rotulo: 'CNH', categoria: 'CNH', anos: 5 },
    vistoria: { rotulo: 'Vistoria', categoria: 'Vistoria', anos: 1 },
    tacografo: { rotulo: 'Tacógrafo', categoria: 'Tacógrafo', anos: 2 },
    outro: { rotulo: 'Outro documento', categoria: 'Documentação', anos: 0 }
  };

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
    // As regras próprias (gatilhos) já explicam o problema em português; as do PostgreSQL não.
    if (erro.code === '23514') throw new Error(erro.message && !/check constraint/i.test(erro.message) ? erro.message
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

  // A baixa de previsões depende de colunas novas (infra/frota-previsoes.sql). Enquanto o banco não
  // as tiver, a frota funciona como antes: sem dispensar e sem gravar o vínculo com a previsão.
  let baixa = null;
  async function conferirBaixa(lancamentos) {
    if (lancamentos.length) return 'atende_previsao_id' in lancamentos[0] && 'previsao_dispensada_em' in lancamentos[0];
    const { error } = await sbClient.from(LANCAMENTOS).select('atende_previsao_id,previsao_dispensada_em').limit(1);
    if (!error) return true;
    if (['42703', 'PGRST204'].includes(error.code)) return false;
    conferirResposta(error);
    return false;
  }

  // Vencimentos de documentos (infra/frota-v2.sql). Sem a tabela, a frota abre sem a aba de documentos.
  let docs = null;
  async function listarVencimentos(usuarioId) {
    try {
      const linhas = await listar(VENCIMENTOS, usuarioId);
      docs = true;
      return linhas;
    } catch (erro) {
      if (!/infra\/frota\.sql/.test(erro.message)) throw erro;
      docs = false;
      return [];
    }
  }

  // Plano de manutenção por veículo (frota_planos). Sem a tabela, a ficha abre sem o plano.
  let planosOk = null;
  async function listarPlanos(usuarioId) {
    try {
      const linhas = await listar(PLANOS, usuarioId);
      planosOk = true;
      return linhas;
    } catch (erro) {
      if (!/infra\/frota\.sql/.test(erro.message)) throw erro;
      planosOk = false;
      return [];
    }
  }

  // Técnicos do moviTec (para o "técnico que usa o veículo"). Quem não pode ver a lista fica sem ela.
  async function listarTecnicos() {
    const { data, error } = await sbClient.from('campo_tecnicos').select('id,nome,status').order('nome').limit(500);
    return error || !Array.isArray(data) ? [] : data;
  }

  async function carregar() {
    const usuarioId = await conferirSessao('ler');
    const [veiculos, lancamentos, vencimentos, planos, tecnicos] = await Promise.all([listar(VEICULOS, usuarioId), listar(LANCAMENTOS, usuarioId),
      listarVencimentos(usuarioId), listarPlanos(usuarioId), listarTecnicos().catch(() => [])]);
    baixa = await conferirBaixa(lancamentos);
    return { veiculos, lancamentos, vencimentos, planos, tecnicos };
  }

  // Pendências do menu e do aviso: a mesma regra no banco (frota_pendencias) para todos.
  async function pendencias(hojeISO) {
    if (!permissoes().ler) return [];
    const { data, error } = await sbClient.rpc('frota_pendencias', { p_hoje: hojeISO || null, p_dias: 30 });
    if (error && ['PGRST202', '42883'].includes(error.code)) return [];
    conferirResposta(error);
    return Array.isArray(data) ? data : [];
  }

  function texto(valor, rotulo, limite, obrigatorio = false) {
    const limpo = String(valor ?? '').trim();
    if (obrigatorio && !limpo) throw new Error('Preencha o campo ' + rotulo + '.');
    if (limpo.length > limite) throw new Error('O campo ' + rotulo + ' excede ' + limite + ' caracteres.');
    return limpo || null;
  }

  // Aceita "1.234,56", "1234,56" e "1234.56": com vírgula, o ponto é separador de milhar.
  function decimal(valor) {
    const s = String(valor ?? '').trim().replace(/\s/g, '');
    return s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  }

  function numero(valor, rotulo, minimo, maximo, casas, obrigatorio = false) {
    const literal = decimal(valor);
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

  // Litros × preço por litro arredondado em centavos, como o banco confere. Com dois dos três
  // valores (litros, preço, total pago) acha o terceiro; o total digitado é respeitado sempre que
  // existir um valor com as casas do banco que reproduza esse total.
  const escala = (n, casas) => BigInt(n.toFixed(casas).replace('.', ''));
  const centavosDe = (milesimos, decimilesimos) => (milesimos * decimilesimos + 50000n) / 100000n;
  const dividir = (numerador, denominador) => (numerador * 2n + denominador) / (denominador * 2n);
  function procurar(base, confere) {
    for (let passo = 0n; passo <= 500n; passo++) {
      if (base + passo > 0n && confere(base + passo)) return base + passo;
      if (passo && base - passo > 0n && confere(base - passo)) return base - passo;
    }
    return null;
  }

  function completarAbastecimento(campos, calcular) {
    const ler = (chave, rotulo, maximo, casas) => calcular === chave ? null : numero(campos[chave], rotulo, 0, maximo, casas);
    const litros = ler('litros', 'litros', 999999999.999, 3);
    const preco = ler('preco_litro', 'preço por litro', 99999999.9999, 4);
    const total = ler('total', 'total pago', 999999999999.99, 2);
    if (calcular === 'total') return litros && preco ? { litros, preco_litro: preco, total: valorAbastecimento(litros, preco), ajustado: false } : null;
    if (!total) return null;
    const centavos = escala(total, 2);
    if (calcular === 'litros') {
      if (!preco) return null;
      const dec = escala(preco, 4);
      const base = dividir(centavos * 100000n, dec);
      const achado = procurar(base, mil => centavosDe(mil, dec) === centavos);
      const mil = achado ?? base;
      if (mil <= 0n || mil > 999999999999n) return null;
      return { litros: Number(mil) / 1000, preco_litro: preco, total: Number(centavosDe(mil, dec)) / 100, ajustado: achado === null };
    }
    if (calcular !== 'preco_litro' || !litros) return null;
    const mil = escala(litros, 3);
    const base = dividir(centavos * 100000n, mil);
    const achado = procurar(base, dec => centavosDe(mil, dec) === centavos);
    const dec = achado ?? base;
    if (dec <= 0n || dec > 999999999999n) return null;
    return { litros, preco_litro: Number(dec) / 10000, total: Number(centavosDe(mil, dec)) / 100, ajustado: achado === null };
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
      observacoes: texto(campos.observacoes, 'observações', 2000),
      ...fichaVeiculo(campos)
    };
  }

  // Ficha completa: tipo, combustível padrão, tanque, documentação e técnico que usa o veículo.
  function fichaVeiculo(campos) {
    const tipo = campos.tipo ? String(campos.tipo) : null;
    if (tipo && !tiposVeiculo[tipo]) throw new Error('Confira o tipo do veículo.');
    const renavam = String(campos.renavam ?? '').replace(/\D/g, '');
    if (renavam && (renavam.length < 9 || renavam.length > 11)) throw new Error('O RENAVAM tem de 9 a 11 números.');
    const chassi = String(campos.chassi ?? '').replace(/[\s.-]/g, '').toUpperCase();
    if (chassi && !/^[A-HJ-NPR-Z0-9]{17}$/.test(chassi)) throw new Error('O chassi tem 17 letras e números (sem I, O e Q).');
    const tecnico = campos.tecnico_id ? Number(campos.tecnico_id) : null;
    if (tecnico !== null && (!Number.isInteger(tecnico) || tecnico <= 0)) throw new Error('Confira o técnico do veículo.');
    return {
      tipo, combustivel_padrao: texto(campos.combustivel_padrao, 'combustível padrão', 200),
      tanque_litros: numero(campos.tanque_litros, 'capacidade do tanque', 0.01, 2000, 2),
      renavam: renavam || null, chassi: chassi || null, cor: texto(campos.cor, 'cor', 60), tecnico_id: tecnico
    };
  }

  function camposPlano(campos) {
    if (!campos.veiculo_id) throw new Error('Selecione o veículo do plano.');
    const intervalo_km = numero(campos.intervalo_km, 'intervalo em km', 1, 1000000, 0);
    const intervalo_dias = numero(campos.intervalo_dias, 'intervalo em dias', 1, 3650, 0);
    if (intervalo_km === null && intervalo_dias === null) throw new Error('Informe o intervalo em km, em dias ou os dois.');
    return {
      veiculo_id: campos.veiculo_id, servico: texto(campos.servico, 'serviço', 200, true), categoria: texto(campos.categoria, 'categoria', 200),
      intervalo_km, intervalo_dias, ativo: campos.ativo !== false && campos.ativo !== 'false', observacoes: texto(campos.observacoes, 'observações', 2000)
    };
  }

  async function salvarPlano(campos, original = null, idCriacao = null) {
    try {
      return await gravar(PLANOS, camposPlano(campos), original, idCriacao);
    } catch (erro) {
      if (/placa já está cadastrada/.test(erro.message)) throw new Error('Este serviço já está no plano deste veículo.');
      throw erro;
    }
  }

  // Multa: dados do auto e situação, só em despesa de categoria multa.
  const ehMulta = campos => campos.tipo === 'despesa' && /multa|infra[cç][aã]o/i.test(String(campos.categoria || ''));
  function camposMulta(campos) {
    if (!ehMulta(campos)) return { multa_auto: null, multa_pontos: null, multa_vencimento: null, multa_situacao: null };
    const situacao = campos.multa_situacao ? String(campos.multa_situacao) : null;
    if (situacao && !situacoesMulta[situacao]) throw new Error('Confira a situação da multa.');
    return {
      multa_auto: texto(campos.multa_auto, 'auto de infração', 60), multa_pontos: numero(campos.multa_pontos, 'pontos', 0, 99, 0),
      multa_vencimento: dataISO(campos.multa_vencimento, 'vencimento da multa'), multa_situacao: situacao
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
    const registro = {
      veiculo_id, tipo, data, km, valor, litros, preco_litro, proxima_data, proximo_km,
      descricao: texto(campos.descricao, 'descrição', 2000, !abastecimento),
      fornecedor: texto(campos.fornecedor, 'fornecedor', 200), responsavel: texto(campos.responsavel, 'responsável', 200),
      forma_pagamento: texto(campos.forma_pagamento, 'forma de pagamento', 200),
      referencia_documento: texto(campos.referencia_documento, 'referência do comprovante', 200),
      tanque_cheio: abastecimento && campos.tanque_cheio ? campos.tanque_cheio === 'true' : null,
      combustivel: abastecimento ? texto(campos.combustivel, 'combustível', 200, true) : null,
      categoria: abastecimento ? null : texto(campos.categoria, 'categoria', 200),
      atende_previsao_id: manutencao && campos.atende_previsao_id ? String(campos.atende_previsao_id) : null,
      observacoes: texto(campos.observacoes, 'observações', 2000),
      condutor: texto(campos.condutor, 'condutor', 200),
      ...camposMulta(campos)
    };
    if (baixa !== true) delete registro.atende_previsao_id;
    if ('anexos' in campos) registro.anexos = anexosValidos(campos.anexos);
    return registro;
  }

  function camposVencimento(campos) {
    const tipo = String(campos.tipo || '');
    if (!documentos[tipo]) throw new Error('Selecione o tipo de documento.');
    const cnh = tipo === 'cnh';
    const veiculo_id = cnh ? null : (campos.veiculo_id || null);
    if (!cnh && !veiculo_id) throw new Error('Selecione o veículo do documento.');
    const condutor = cnh ? texto(campos.condutor, 'condutor', 200, true) : null;
    const antecedencia = numero(campos.antecedencia_dias, 'avisar com antecedência', 0, 365, 0);
    const registro = {
      tipo, veiculo_id, condutor,
      descricao: texto(campos.descricao, 'descrição', 200, tipo === 'outro'),
      vencimento: dataISO(campos.vencimento, 'vencimento', true),
      valor: numero(campos.valor, 'valor', 0, 999999999999.99, 2),
      antecedencia_dias: antecedencia ?? 30,
      observacoes: texto(campos.observacoes, 'observações', 2000)
    };
    if ('anexos' in campos) registro.anexos = anexosValidos(campos.anexos);
    return registro;
  }

  // Mesmo dia e mês N anos depois (29/02 vira 28/02 quando o ano não é bissexto).
  function somarAnos(iso, anos) {
    const [a, m, d] = iso.split('-').map(Number);
    const fim = new Date(Date.UTC(a + anos, m, 0)).getUTCDate();
    return [a + anos, String(m).padStart(2, '0'), String(Math.min(d, fim)).padStart(2, '0')].join('-');
  }

  function situacaoVencimento(d, hojeISO) {
    if (d.concluido_em) return 'concluido';
    if (d.vencimento < hojeISO) return 'vencido';
    const limite = new Date(hojeISO + 'T00:00:00Z');
    limite.setUTCDate(limite.getUTCDate() + Number(d.antecedencia_dias ?? 30));
    return d.vencimento <= limite.toISOString().slice(0, 10) ? 'proximo' : 'em_dia';
  }

  // Baixa de um documento: lança a despesa (opcional), cadastra o próximo vencimento (opcional)
  // e por último marca este como concluído. Cada passo tem id fixo; repetir não duplica nada.
  async function concluirVencimento(original, campos, ids) {
    if (!original?.id) throw new Error('Atualize a frota antes de concluir este documento.');
    if (original.concluido_em) throw new Error('Este documento já foi concluído.');
    const concluido_em = dataISO(campos.concluido_em, 'data da conclusão', true);
    const doc = documentos[original.tipo] || documentos.outro;
    const lancar = campos.lancar === 'true';
    if (lancar && !original.veiculo_id) throw new Error('A despesa da frota precisa de um veículo. Desmarque o lançamento da despesa.');
    let proximo = null;
    if (campos.proximo === 'true') {
      // "IPVA 2026" renovado para o ano seguinte vira "IPVA 2027".
      const anos = Number(String(campos.proximo_vencimento || '').slice(0, 4)) - Number(original.vencimento.slice(0, 4));
      const descricao = original.descricao && anos > 0 ? original.descricao.replace(/\b(?:19|20)\d{2}\b/g, a => String(Number(a) + anos)) : original.descricao;
      proximo = camposVencimento({ ...original, descricao, vencimento: campos.proximo_vencimento, valor: original.valor ?? '', anexos: [] });
      if (proximo.vencimento <= original.vencimento) throw new Error('O próximo vencimento deve ser depois do atual.');
    }
    const despesa = lancar ? camposLancamento({
      tipo: 'despesa', veiculo_id: original.veiculo_id, data: concluido_em, valor: campos.valor,
      descricao: [doc.rotulo, original.descricao, 'vencimento ' + original.vencimento.split('-').reverse().join('/')].filter(Boolean).join(' · '),
      categoria: doc.categoria, forma_pagamento: campos.forma_pagamento, fornecedor: campos.fornecedor
    }) : null;
    const noFinanceiro = lancar && campos.financeiro === 'true';
    if (noFinanceiro && !financeiro()?.pode()) throw new Error('Seu usuário não pode lançar no Contas a Pagar. Desmarque essa opção.');
    let lancamento = despesa ? await gravar(LANCAMENTOS, despesa, null, ids.lancamento) : null;
    if (noFinanceiro && !lancamento.financeiro_id) {
      lancamento = await lancarNoFinanceiro(lancamento, { vencimento: concluido_em, plano: campos.fin_plano || planoSugerido(lancamento), placa: ids.placa });
    }
    const novo = proximo ? await gravar(VENCIMENTOS, proximo, null, ids.proximo) : null;
    const salvo = await gravar(VENCIMENTOS, { concluido_em, lancamento_id: lancamento?.id ?? original.lancamento_id ?? null }, original);
    return { salvo, lancamento, novo };
  }

  // ---- Contas a Pagar: o lançamento da frota vira um título "A Pagar" no financeiro ----
  const financeiro = () => window.FinanceiroExterno;
  const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // Conta do plano pelo tipo e pela categoria (Despesas com Veículos no plano padrão).
  function planoSugerido(l) {
    const planos = financeiro()?.planos() || [];
    const contas = planos.flatMap(g => g.contas);
    const texto = semAcento([l.categoria, l.descricao].join(' '));
    const codigo = l.tipo === 'abastecimento' ? '5.5.1' : l.tipo === 'manutencao' ? '5.5.2'
      : /ipva|licenciamento|despachante|documenta|vistoria|tacografo|cnh|detran/.test(texto) ? '5.5.3'
      : /pedagio|estacionamento/.test(texto) ? '5.5.4' : '5.5.99';
    return contas.find(c => c.startsWith(codigo + ' ')) || contas.find(c => /veicul/.test(semAcento(c))) || '';
  }

  function historicoFinanceiro(l, placa) {
    const corpo = l.tipo === 'abastecimento'
      ? ['Abastecimento', l.litros != null ? String(Number(l.litros)).replace('.', ',') + ' L' : '', l.combustivel].filter(Boolean).join(' ')
      : (l.tipo === 'manutencao' ? 'Manutenção: ' : '') + (l.descricao || l.categoria || 'Despesa');
    return ['Frota', placa, corpo].filter(Boolean).join(' · ');
  }

  async function lancarNoFinanceiro(original, { vencimento, plano, placa }) {
    await conferirSessao('editar');
    const fin = financeiro();
    if (!fin?.pode()) throw new Error('Seu usuário não pode lançar no Contas a Pagar.');
    if (!original?.id) throw new Error('Salve o lançamento antes de mandar para o Contas a Pagar.');
    if (original.financeiro_id) throw new Error('Este lançamento já está no Contas a Pagar.');
    const id = await fin.criarPagar({ data: dataISO(vencimento, 'vencimento do título', true), valor: Number(original.valor),
      plano: texto(plano, 'plano de contas', 300, true), fornecedor: original.fornecedor, historico: historicoFinanceiro(original, placa) });
    try {
      return await gravar(LANCAMENTOS, { financeiro_id: id }, original);
    } catch (erro) {
      // sem o vínculo o título ficaria órfão no financeiro: desfaz e avisa
      await fin.excluirAberto(id).catch(() => {});
      throw erro;
    }
  }

  // Depois de editar um lançamento vinculado: o título em aberto acompanha valor, histórico e fornecedor.
  async function acompanharFinanceiro(salvo, placa) {
    const fin = financeiro();
    if (!salvo?.financeiro_id || !fin) return null;
    const t = fin.titulo(salvo.financeiro_id);
    if (!t) return null;
    const igual = Math.round(t.valor * 100) === Math.round(Number(salvo.valor) * 100);
    if (!t.aberto) return igual ? null : 'efetivado';
    if (!fin.pode()) return igual ? null : 'sem permissão';
    return fin.atualizarAberto(salvo.financeiro_id, { valor: Number(salvo.valor), historico: historicoFinanceiro(salvo, placa), fornecedor: salvo.fornecedor });
  }

  // Histórico de alterações (auditoria gravada pelo banco a cada criação, alteração ou exclusão).
  async function historico(registroId = null, limite = 30) {
    await conferirSessao('ler');
    const { data, error } = await sbClient.rpc('frota_historico', { p_registro: registroId, p_limite: limite });
    if (error && ['PGRST202', '42883'].includes(error.code)) return [];
    conferirResposta(error);
    return Array.isArray(data) ? data : [];
  }

  // Fotos do comprovante guardadas no R2 (prefixo frota/), enviadas pelo MoviOne ou pelo moviTec.
  const CHAVE_ANEXO = /^frota\/[0-9]{4}\/[0-9]{2}\/[A-Za-z0-9_-]+\.(jpg|png|webp)$/;
  function anexosValidos(valor) {
    let lista = valor;
    if (typeof valor === 'string') {
      try { lista = valor ? JSON.parse(valor) : []; } catch { throw new Error('Os comprovantes estão inválidos. Abra o lançamento de novo.'); }
    }
    if (!Array.isArray(lista)) lista = [];
    if (lista.length > 10) throw new Error('Use no máximo 10 comprovantes por lançamento.');
    return lista.map(a => {
      if (!a || !CHAVE_ANEXO.test(String(a.chave))) throw new Error('Comprovante inválido. Remova e envie a foto de novo.');
      return { chave: a.chave, nome: String(a.nome || a.chave.split('/').pop()).slice(0, 120), tipo: String(a.tipo || 'image/jpeg').slice(0, 40),
        tamanho: Number.isFinite(Number(a.tamanho)) && a.tamanho !== null ? Number(a.tamanho) : null, enviado_em: a.enviado_em || new Date().toISOString() };
    });
  }

  async function chamarAnexos(alvo, corpo) {
    const { data } = await sbClient.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) throw new Error('Sua sessão expirou. Entre novamente.');
    let resposta;
    try {
      resposta = await fetch('/api/ixc-proxy', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-target': alvo, Authorization: 'Bearer ' + token }, body: JSON.stringify(corpo) });
    } catch { throw new Error('Sem conexão para enviar ou abrir os comprovantes.'); }
    const j = await resposta.json().catch(() => ({}));
    if (!resposta.ok) throw new Error(j.error || 'Falha ao acessar os comprovantes.');
    return j;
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
          typeof valor === 'number' ? existente[chave] !== null && Number(existente[chave]) === valor
          : Array.isArray(valor) ? JSON.stringify((existente[chave] || []).map(a => a.chave)) === JSON.stringify(valor.map(a => a.chave))
          : existente[chave] === valor);
        if (iguais) return existente;
        throw new Error('Este cadastro já foi salvo com outros dados. Atualize a frota para editá-lo.');
      }
    }

    conferirResposta(error);
    if (!data) throw new Error('O registro mudou, foi removido ou você perdeu acesso. Atualize a frota antes de tentar novamente.');
    return data;
  }

  // Dispensa (motivo em texto) ou reabre (motivo null) a previsão de uma manutenção.
  async function marcarPrevisao(original, motivo) {
    await conferirSessao('editar');
    if (baixa !== true) throw new Error('A baixa de previsões ainda não foi liberada no banco. Atualize a frota mais tarde.');
    if (original?.tipo !== 'manutencao') throw new Error('Só manutenções têm previsão.');
    const campos = motivo === null ? { previsao_dispensada_em: null, previsao_dispensada_motivo: null }
      : { previsao_dispensada_em: new Date().toISOString(), previsao_dispensada_motivo: texto(motivo, 'motivo', 500) };
    const { data, error } = await limitarAoOriginal(sbClient.from(LANCAMENTOS).update(campos), original).select('*').maybeSingle();
    conferirResposta(error);
    if (!data) throw new Error('O registro mudou, foi removido ou você perdeu acesso. Atualize a frota.');
    return data;
  }

  async function marcarConferido(original) {
    await conferirSessao('editar');
    const { data, error } = await limitarAoOriginal(sbClient.from(LANCAMENTOS).update({ conferir_motivo: null }), original).select('*').maybeSingle();
    conferirResposta(error);
    if (!data) throw new Error('O registro mudou, foi removido ou você perdeu acesso. Atualize a frota.');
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

  // Odômetro atual = a leitura mais recente (no mesmo dia, a maior). Uma leitura antiga digitada
  // errado não fica valendo para sempre, como acontecia com o maior número já lançado.
  function odometro(veiculo, lancamentos) {
    let ultima = null;
    for (const linha of lancamentos) {
      if (linha.veiculo_id !== veiculo.id || linha.km == null) continue;
      if (!ultima || linha.data > ultima.data || (linha.data === ultima.data && Number(linha.km) > Number(ultima.km))) ultima = linha;
    }
    return ultima ? Number(ultima.km) : Number(veiculo.km_inicial);
  }

  window.FrotaDados = Object.freeze({
    permissoes, carregar, pendencias, valorAbastecimento, documentos, somarAnos, situacaoVencimento,
    documentosDisponivel: () => docs === true, planosDisponivel: () => planosOk === true, tiposVeiculo, situacoesMulta, ehMulta,
    salvarPlano, excluirPlano: original => excluir(PLANOS, original),
    financeiroDisponivel: () => !!financeiro()?.pode(), planosFinanceiro: () => financeiro()?.planos() || [],
    tituloFinanceiro: id => financeiro()?.titulo(id) || null, planoSugerido, lancarNoFinanceiro, acompanharFinanceiro, historico,
    excluirNoFinanceiro: async id => financeiro() ? financeiro().excluirAberto(id) : 'sem título', completarAbastecimento, resumir, odometro, baixaDisponivel: () => baixa === true,
    dispensarPrevisao: (original, motivo) => marcarPrevisao(original, String(motivo ?? '')),
    reabrirPrevisao: original => marcarPrevisao(original, null),
    marcarConferido,
    enviarAnexo: async (dataUrl, nome) => {
      await conferirSessao('editar');
      const j = await chamarAnexos('frota-anexo', { foto_base64: dataUrl });
      return { chave: j.chave, nome: String(nome || j.chave.split('/').pop()).slice(0, 120), tipo: j.tipo, tamanho: j.tamanho, enviado_em: new Date().toISOString() };
    },
    linksAnexos: async chaves => chaves.length ? (await chamarAnexos('frota-anexo-url', { chaves })).fotos || [] : [],
    salvarVeiculo: async (campos, original = null, idCriacao = null) => gravar(VEICULOS, camposVeiculo(campos), original, idCriacao),
    salvarLancamento: async (campos, original = null, idCriacao = null) => gravar(LANCAMENTOS, camposLancamento(campos), original, idCriacao),
    salvarVencimento: async (campos, original = null, idCriacao = null) => gravar(VENCIMENTOS, camposVencimento(campos), original, idCriacao),
    concluirVencimento,
    reabrirVencimento: async original => gravar(VENCIMENTOS, { concluido_em: null }, original),
    excluirVencimento: original => excluir(VENCIMENTOS, original),
    excluirVeiculo: original => excluir(VEICULOS, original),
    excluirLancamento: original => excluir(LANCAMENTOS, original)
  });
})();
