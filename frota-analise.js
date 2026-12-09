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

  function agenda(veiculos, lancamentos, hoje) {
    const grupos = agrupar(lancamentos, l => l.veiculo_id);
    const limite = deslocarData(hoje, 30);
    const agenda = [];
    for (const veiculo of veiculos.filter(v => v.ativo)) {
      const historico = (grupos.get(veiculo.id) || []).filter(l => l.data <= hoje);
      const km = window.FrotaDados.odometro(veiculo, historico);
      const servicos = new Map();
      const normalizar = texto => String(texto || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
      for (const l of historico.filter(l => l.tipo === 'manutencao').sort(porData)) {
        const categoria = normalizar(l.categoria);
        const servico = normalizar(l.descricao);
        // "Preventiva" e "Corretiva" podem conter várias tarefas independentes.
        const chave = !categoria || ['preventiva', 'corretiva'].includes(categoria) ? servico : categoria;
        servicos.set(chave, l);
      }
      for (const l of servicos.values()) {
        if (!l.proxima_data && l.proximo_km == null) continue;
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

  function consumo(lancamentos, inicio, fim) {
    const abastecimentos = lancamentos.filter(l => l.tipo === 'abastecimento' && l.km != null && Number(l.litros) > 0);
    const resultados = new Map();
    for (const [id, linhas] of agrupar(abastecimentos, l => l.veiculo_id)) {
      let anterior = null, volume = 0, combustivel = '', valido = false;
      let km = 0, litros = 0, ciclos = 0;
      for (const linha of linhas.sort(porData)) {
        const atual = String(linha.combustivel || '').trim().toLocaleLowerCase('pt-BR');
        if (anterior) {
          valido = valido && linha.tanque_cheio != null && combustivel === atual;
          volume += Number(linha.litros);
          if (linha.tanque_cheio === true && valido && linha.km > anterior.km &&
              (!inicio || linha.data >= inicio) && (!fim || linha.data <= fim)) {
            km += linha.km - anterior.km;
            litros += volume;
            ciclos++;
          }
        }
        if (linha.tanque_cheio === true) {
          anterior = linha;
          combustivel = atual;
          volume = 0;
          valido = !!atual;
        }
      }
      if (ciclos) resultados.set(id, { km, litros, ciclos, media: km / litros });
    }
    return resultados;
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

  function csv(cabecalho, linhas) {
    const celula = valor => {
      let s = String(valor ?? '');
      if (typeof valor === 'number') s = s.replace('.', ',');
      if (typeof valor !== 'number' && (/^\s*[=+\-@]/u.test(s) || /^[\t\r\n]/u.test(s))) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    return '\uFEFF' + [cabecalho, ...linhas].map(l => l.map(celula).join(';')).join('\r\n');
  }

  window.FrotaAnalise = { agrupar, agenda, consumo, csv, deslocarData, periodoAnterior, porVeiculo };
})();
