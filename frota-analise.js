/* Indicadores e exportação do módulo de frota. */
(function () {
  'use strict';

  function agrupar(linhas, chave) {
    const grupos = new Map();
    for (const linha of linhas) {
      const nome = chave(linha);
      if (!grupos.has(nome)) grupos.set(nome, []);
      grupos.get(nome).push(linha);
    }
    return grupos;
  }

  function porData(a, b) {
    return a.data.localeCompare(b.data) || String(a.criado_em || '').localeCompare(String(b.criado_em || ''));
  }

  // Leituras do mesmo dia seguem a ordem do odômetro, não a da digitação.
  function porLeitura(a, b) {
    return a.data.localeCompare(b.data) || (Number(a.km ?? 0) - Number(b.km ?? 0)) ||
      String(a.criado_em || '').localeCompare(String(b.criado_em || ''));
  }

  const km = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  const dia = iso => iso ? iso.split('-').reverse().join('/') : '';
  const normalizar = texto => String(texto || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');

  function deslocarData(data, dias) {
    const d = new Date(data + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
  }

  function periodoAnterior(inicio, fim) {
    if (!inicio || !fim || fim < inicio) return null;
    const dias = (Date.parse(fim) - Date.parse(inicio)) / 86400000 + 1;
    return { inicio: deslocarData(inicio, -dias), fim: deslocarData(inicio, -1) };
  }

  // Previsão com baixa: realizada por outra manutenção (atende_previsao_id) ou dispensada.
  function previsoesBaixadas(lancamentos) {
    const realizadas = new Map();
    for (const l of lancamentos) if (l.atende_previsao_id) realizadas.set(l.atende_previsao_id, l);
    return realizadas;
  }

  function agenda(veiculos, lancamentos, hoje) {
    const grupos = agrupar(lancamentos, l => l.veiculo_id);
    const realizadas = previsoesBaixadas(lancamentos);
    const limite = deslocarData(hoje, 30);
    const agenda = [];
    for (const veiculo of veiculos.filter(v => v.ativo)) {
      const historico = (grupos.get(veiculo.id) || []).filter(l => l.data <= hoje);
      const km = window.FrotaDados.odometro(veiculo, historico);
      const servicos = new Map();
      for (const l of historico.filter(l => l.tipo === 'manutencao').sort(porData)) {
        const categoria = normalizar(l.categoria);
        const servico = normalizar(l.descricao);
        // "Preventiva" e "Corretiva" podem conter várias tarefas independentes.
        const chave = !categoria || ['preventiva', 'corretiva'].includes(categoria) ? servico : categoria;
        servicos.set(chave, l);
      }
      // A baixa é conferida depois de escolher o serviço mais recente: dispensar a última troca de
      // óleo não pode fazer a troca anterior voltar para a agenda.
      for (const l of servicos.values()) {
        if (!l.proxima_data && l.proximo_km == null) continue;
        if (l.previsao_dispensada_em || realizadas.has(l.id)) continue;
        const distancia = l.proximo_km == null ? Infinity : l.proximo_km - km;
        const venceu = (l.proxima_data && l.proxima_data <= hoje) || distancia <= 0;
        const perto = (l.proxima_data && l.proxima_data <= limite) || distancia <= 500;
        agenda.push({ ...l, veiculo, kmAtual: km, ordem: venceu ? 0 : perto ? 1 : 2 });
      }
    }
    return agenda.sort((a, b) => a.ordem - b.ordem || (a.proxima_data || '9999').localeCompare(b.proxima_data || '9999') ||
      (a.proximo_km == null ? Infinity : a.proximo_km - a.kmAtual) - (b.proximo_km == null ? Infinity : b.proximo_km - b.kmAtual) ||
      a.veiculo.placa.localeCompare(b.veiculo.placa));
  }

  function abastecimentosComLeitura(lancamentos) {
    return lancamentos.filter(l => l.tipo === 'abastecimento' && l.km != null && Number(l.litros) > 0);
  }

  // Ciclo de tanque: de um tanque cheio ao seguinte, somando os parciais no meio, com o mesmo
  // combustível e sem abastecimento "não informado" no caminho.
  function ciclosTanque(linhas) {
    const ciclos = [];
    let anterior = null, volume = 0, combustivel = '', valido = false;
    for (const linha of linhas.slice().sort(porLeitura)) {
      const atual = normalizar(linha.combustivel);
      if (anterior) {
        valido = valido && linha.tanque_cheio != null && combustivel === atual;
        volume += Number(linha.litros);
        if (linha.tanque_cheio === true && valido && linha.km > anterior.km) {
          ciclos.push({ linha, km: linha.km - anterior.km, litros: volume });
        }
      }
      if (linha.tanque_cheio === true) {
        anterior = linha;
        combustivel = atual;
        volume = 0;
        valido = !!atual;
      }
    }
    return ciclos;
  }

  // Média do período por veículo. Sem ciclo completo, estima pela distância entre o primeiro e o
  // último abastecimento dividida pelos litros colocados depois do primeiro (marcada como aproximada).
  function consumo(lancamentos, inicio, fim) {
    const resultados = new Map();
    const noPeriodo = l => (!inicio || l.data >= inicio) && (!fim || l.data <= fim);
    for (const [id, linhas] of agrupar(abastecimentosComLeitura(lancamentos), l => l.veiculo_id)) {
      const ciclos = ciclosTanque(linhas).filter(c => noPeriodo(c.linha));
      if (ciclos.length) {
        const distancia = ciclos.reduce((s, c) => s + c.km, 0);
        const litros = ciclos.reduce((s, c) => s + c.litros, 0);
        resultados.set(id, { km: distancia, litros, ciclos: ciclos.length, media: distancia / litros, aproximado: false });
        continue;
      }
      const periodo = linhas.filter(noPeriodo).sort(porLeitura);
      if (periodo.length < 3) continue;
      const distancia = periodo.at(-1).km - periodo[0].km;
      const litros = periodo.slice(1).reduce((s, l) => s + Number(l.litros), 0);
      if (distancia > 0 && litros > 0) resultados.set(id, { km: distancia, litros, ciclos: 0, media: distancia / litros, aproximado: true });
    }
    return resultados;
  }

  // Consumo de cada tanque cheio que fecha um ciclo (para mostrar no lançamento).
  function consumoPorAbastecimento(lancamentos) {
    const resultado = new Map();
    for (const linhas of agrupar(abastecimentosComLeitura(lancamentos), l => l.veiculo_id).values()) {
      for (const c of ciclosTanque(linhas)) resultado.set(c.linha.id, { km: c.km, litros: c.litros, media: c.km / c.litros });
    }
    return resultado;
  }

  // Média da frota: soma das distâncias ÷ soma dos litros dos veículos com consumo.
  function consumoGeral(consumos) {
    const lista = [...consumos.values()];
    const distancia = lista.reduce((s, c) => s + c.km, 0), litros = lista.reduce((s, c) => s + c.litros, 0);
    return litros > 0 ? { media: distancia / litros, aproximado: lista.some(c => c.aproximado) } : null;
  }

  function ultimaLeitura(veiculo, lancamentos, data, ignorarId) {
    const leituras = lancamentos.filter(l => l.veiculo_id === veiculo.id && l.km != null && l.id !== ignorarId &&
      (!data || l.data <= data)).sort(porLeitura);
    const ultima = leituras.at(-1);
    return ultima ? { km: Number(ultima.km), data: ultima.data } : { km: Number(veiculo.km_inicial), inicial: true };
  }

  // Avisos sobre uma leitura de odômetro antes de gravar. Nada aqui bloqueia: quem lança confirma.
  function conferirOdometro(veiculo, lancamentos, novo, hoje) {
    const avisos = [];
    if (hoje && novo.data && novo.data > hoje) avisos.push(`A data ${dia(novo.data)} ainda não chegou.`);
    const valor = novo.km === '' || novo.km == null ? NaN : Number(novo.km);
    if (!veiculo || !Number.isFinite(valor) || !novo.data) return avisos;
    const leituras = lancamentos.filter(l => l.veiculo_id === veiculo.id && l.km != null && l.id !== novo.id);
    const antes = leituras.filter(l => l.data < novo.data).sort((a, b) => Number(a.km) - Number(b.km)).at(-1);
    const depois = leituras.filter(l => l.data > novo.data).sort((a, b) => Number(a.km) - Number(b.km))[0];
    if (antes && valor < Number(antes.km)) {
      avisos.push(`${km.format(valor)} km é menos que a leitura de ${dia(antes.data)} (${km.format(antes.km)} km). O odômetro não volta.`);
    }
    if (depois && valor > Number(depois.km)) {
      avisos.push(`${km.format(valor)} km é mais que a leitura de ${dia(depois.data)} (${km.format(depois.km)} km), que é posterior.`);
    }
    if (!antes && !leituras.some(l => l.data === novo.data) && valor < Number(veiculo.km_inicial)) {
      avisos.push(`${km.format(valor)} km é menos que o odômetro inicial do cadastro (${km.format(veiculo.km_inicial)} km).`);
    }
    const anterior = leituras.filter(l => l.data <= novo.data).sort(porLeitura).at(-1);
    const base = anterior ? { km: Number(anterior.km), data: anterior.data }
      : { km: Number(veiculo.km_inicial), data: String(veiculo.criado_em || novo.data).slice(0, 10) };
    const dias = Math.max(1, Math.round((Date.parse(novo.data) - Date.parse(base.data)) / 86400000));
    const salto = valor - base.km;
    if (salto > Math.max(1500, 600 * dias)) {
      avisos.push(`São ${km.format(salto)} km a mais que a ${anterior ? 'última leitura' : 'quilometragem do cadastro'} ` +
        `(${km.format(base.km)} km em ${dia(base.data)}), em ${dias} ${dias === 1 ? 'dia' : 'dias'}. Confira se não sobrou um dígito.`);
    }
    return avisos;
  }

  function porVeiculo(veiculos, lancamentos, consumos) {
    const grupos = agrupar(lancamentos, l => l.veiculo_id);
    return veiculos.map(veiculo => {
      const linhas = grupos.get(veiculo.id) || [];
      const leituras = linhas.filter(l => l.km != null).sort(porData);
      const primeira = leituras[0], ultima = leituras.at(-1);
      const km = leituras.length > 1 && ultima.km > primeira.km ? ultima.km - primeira.km : 0;
      return { veiculo, quantidade: linhas.length, km, consumo: consumos.get(veiculo.id), ...window.FrotaDados.resumir(linhas) };
    }).sort((a, b) => b.total - a.total || a.veiculo.placa.localeCompare(b.veiculo.placa));
  }

  // Plano de manutenção: uma manutenção atende o item quando a categoria ou a descrição
  // trazem o serviço do plano ("Troca de óleo" atende "Troca de óleo e filtro").
  const simples = texto => normalizar(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  function atendePlano(plano, l) {
    if (l.tipo !== 'manutencao') return false;
    const alvos = [plano.categoria, plano.servico].map(simples).filter(Boolean);
    const categoria = simples(l.categoria), descricao = simples(l.descricao);
    return alvos.some(a => categoria === a || descricao === a || descricao.includes(a));
  }

  // Situação de cada item: último serviço, próximo por data e km e o que falta.
  // ordem: 0 vencido, 1 próximo (30 dias ou 500 km), 2 em dia, 3 sem registro, 4 inativo.
  function situacaoPlano(veiculo, planos, lancamentos, hoje) {
    const historico = lancamentos.filter(l => l.veiculo_id === veiculo.id && l.data <= hoje);
    const kmAtual = window.FrotaDados.odometro(veiculo, historico);
    const limite = deslocarData(hoje, 30);
    return planos.filter(p => p.veiculo_id === veiculo.id).map(p => {
      const ultimo = historico.filter(l => atendePlano(p, l)).sort(porLeitura).at(-1) || null;
      const proximaData = ultimo && p.intervalo_dias ? deslocarData(ultimo.data, p.intervalo_dias) : null;
      const proximoKm = ultimo && ultimo.km != null && p.intervalo_km ? Number(ultimo.km) + p.intervalo_km : null;
      let ordem = 2;
      if (!p.ativo) ordem = 4;
      else if (!ultimo) ordem = 3;
      else if ((proximaData && proximaData <= hoje) || (proximoKm != null && proximoKm <= kmAtual)) ordem = 0;
      else if ((proximaData && proximaData <= limite) || (proximoKm != null && proximoKm - kmAtual <= 500)) ordem = 1;
      return { plano: p, ultimo, proximaData, proximoKm, kmAtual, ordem };
    }).sort((a, b) => a.ordem - b.ordem || a.plano.servico.localeCompare(b.plano.servico, 'pt-BR'));
  }

  // Planos sugeridos por tipo de veículo (intervalos comuns; ajustáveis depois).
  const planosPadrao = {
    moto: [['Troca de óleo', 'Troca de óleo', 3000, 90], ['Kit relação', 'Kit relação', 15000, null], ['Revisão', 'Revisão', 6000, 180],
      ['Pneus', 'Pneus', 15000, null]],
    carro: [['Troca de óleo', 'Troca de óleo', 10000, 180], ['Revisão', 'Revisão', 10000, 365], ['Alinhamento e balanceamento', 'Alinhamento e balanceamento', 10000, null],
      ['Pneus', 'Pneus', 40000, null], ['Freios', 'Freios', 20000, null]]
  };
  planosPadrao.utilitario = planosPadrao.carro;
  planosPadrao.caminhao = [['Troca de óleo', 'Troca de óleo', 15000, 180], ['Revisão', 'Revisão', 20000, 365], ['Pneus', 'Pneus', 60000, null], ['Freios', 'Freios', 30000, null]];
  planosPadrao.outro = planosPadrao.carro;
  const planoPadrao = tipo => (planosPadrao[tipo] || planosPadrao.carro).map(([servico, categoria, intervalo_km, intervalo_dias]) =>
    ({ servico, categoria, intervalo_km, intervalo_dias }));

  // Indicadores de todo o histórico de um veículo: custo, km rodados, custo por km e consumo.
  function indicadoresVeiculo(veiculo, lancamentos) {
    const linhas = lancamentos.filter(l => l.veiculo_id === veiculo.id);
    const leituras = linhas.filter(l => l.km != null).sort(porLeitura);
    const inicio = Number(veiculo.km_inicial ?? leituras[0]?.km ?? 0);
    const atual = window.FrotaDados.odometro(veiculo, linhas);
    const km = Math.max(0, atual - inicio);
    const resumo = window.FrotaDados.resumir(linhas);
    const c = consumo(lancamentos.filter(l => l.veiculo_id === veiculo.id), '', '').get(veiculo.id) || null;
    return { ...resumo, quantidade: linhas.length, kmAtual: atual, km, custoKm: km ? resumo.total / km : null, consumo: c };
  }

  function csv(cabecalho, linhas) {
    const celula = valor => {
      let s = String(valor ?? '');
      if (typeof valor === 'number') s = s.replace('.', ',');
      if (typeof valor !== 'number' && (/^\s*[=+\-@]/u.test(s) || /^[\t\r\n]/u.test(s))) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    return '\uFEFF' + [cabecalho, ...linhas].map(l => l.map(celula).join(';')).join('\r\n');
  }

  window.FrotaAnalise = {
    agrupar, agenda, consumo, consumoGeral, consumoPorAbastecimento, conferirOdometro, csv, deslocarData,
    periodoAnterior, porVeiculo, previsoesBaixadas, ultimaLeitura, atendePlano, situacaoPlano, planoPadrao, indicadoresVeiculo
  };
})();
